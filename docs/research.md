# 技术证据与替换条件

**证据范围**。2026-12-19 至 2026-12-20 查阅文档、论文与标注版本的源码。均未做本地故障或性能实测。涉及版本、许可或部署时重新核对上游。当前选型见[技术架构](architecture.md)，验证目标见[场景矩阵](mvp.md)。

## 复用判断

[Anthropic 的生产复盘](https://www.anthropic.com/research/multi-agent-research-system)记录了多轮检索、引用核对和中断后全量重算的成本。首轮以两个 Worker、一份只读报告、一次失联对照，不能从该案例推断客户愿意新增一套平台。

| 路径 | 直接得到什么 | 仍要解决什么，何时选 |
| --- | --- | --- |
| 直接后台调用和结果表 | 最低接入代价 | 能接受人工重跑、不需要交接证据时优先保留 |
| [Agent Server 自托管](https://docs.langchain.com/langsmith/deploy-standalone-server) | 图、后台 Run、检查点和重派 | 全用 LangGraph 且已具备 PostgreSQL、Redis 和相应许可时优先试用。需验证[旧尝试迟到](#worker-失联后谁来接手)和产物引用 |
| [Temporal](#temporal-能替团队管到哪一步) | 历史、超时重试和普通 Activity 任务令牌校验 | 需要长流程、人工审批和分步恢复时首选。需封装 Workflow、Activity、查询和外部产物。开发服务可用[本地持久文件](https://docs.temporal.io/cli/command-reference/server)，不能据此估算生产运维 |
| [DBOS 队列](https://docs.dbos.dev/python/tutorials/queue-tutorial)与[恢复](https://docs.dbos.dev/production/workflow-recovery) | 步骤记录、进程内及全局并发控制 | 对能改成 Python 工作流的团队很有吸引力。无 Conductor 时要区分原执行者重启和永久消失后的接管安排 |
| [Hatchet Worker](https://docs.hatchet.run/v1/workers) 和[分组并发](https://docs.hatchet.run/v1/concurrency) | 槽位、按键轮转、[退避重试](https://docs.hatchet.run/v1/retry-policies) | 若需求集中在工作流队列与公平分发，优先对照它。组内公平不能直接换算成模型 Token 公平 |
| [Celery](https://docs.celeryq.dev/en/stable/userguide/tasks.html) | 任务投递与确认 | 已有消息代理时可复用。迟确认仍有子进程终止等例外，重新投递无法单独保证旧结果失效 |
| [Dapr Agents](https://github.com/dapr/dapr-agents/releases/tag/v1.3.0) | [Executor](https://docs.dapr.io/developing-ai/dapr-agents/dapr-agents-executors/) 可包装一个已有 Agent，框架内置[持久执行](https://docs.dapr.io/developing-ai/dapr-agents/dapr-agents-core-concepts/) | 已有 [sidecar 与状态设施](https://docs.dapr.io/developing-applications/building-blocks/workflow/workflow-architecture/)时评估。[Diagrid 节点适配器](https://github.com/diagridio/python-ai/tree/main/examples/langgraph)属社区集成，需验证重做边界 |
| [AgentCore Runtime](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agents-tools-runtime.html) | microVM 会话与[异步任务](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-long-run.html) | 接受云端托管时评估。[Python SDK v1.30.0](https://github.com/aws/bedrock-agentcore-sdk-python/blob/v1.30.0/src/bedrock_agentcore/runtime/app.py#L535-L624)进程内登记活动任务。会话仍可用或[目录保留](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-filesystem-configurations.html)不能证明报告已恢复 |
| Ray Core / Serve 2.61.0 | [Task 与 Actor](https://docs.ray.io/en/latest/core/key-concepts.html)分派计算，[Serve](https://docs.ray.io/en/latest/serve/architecture.html)管理服务副本 | 解析 CPU 或模型共享成为瓶颈时评估。需另存成品，[ObjectRef](https://docs.ray.io/en/latest/core/fault-tolerance/objects.html)依赖拥有进程。[异步推理](https://docs.ray.io/en/latest/serve/asynchronous-inference.html)有额外队列与重试语义 |

同时记录接入改动、常驻依赖、重复调用和维护成本。若成熟方案以相当或更低代价通过相同验收，优先复用执行层，仅保留必要的交付解释和诊断。

## Worker 失联后谁来接手

| 环节 | 直接调用 LangGraph | 部署到 Agent Server |
| --- | --- | --- |
| 提交与重连 | 应用记录受理情况，提供后台执行和查询入口 | [后台提交](https://docs.langchain.com/langsmith/background-run)返回 `run_id`，重连用 `thread_id` 和 `run_id` [查原 Run](https://docs.langchain.com/langsmith/agent-server-api/thread-runs/get-run) |
| 发现失联 | 进程退出后由外部发现 | [Worker 领取租约](https://docs.langchain.com/langsmith/agent-server#run-execution-lifecycle)并报告心跳。服务端默认每 2 分钟扫描一次，实际接手时间还取决于心跳何时过期和 Worker 何时空闲 |
| 重新执行 | 应用安排 B 再次调用图 | [后台扫描任务](https://docs.langchain.com/langsmith/scalability-and-resilience)将过期的 Run 重新入队，空闲 Worker 领取。[可重试失败](https://docs.langchain.com/langsmith/env-var-self-hosted#bg_job_max_retries)默认最多尝试 3 次，含首次 |
| 恢复进度 | B 用相同 `thread_id`、兼容代码和共享[检查点](https://docs.langchain.com/oss/python/langgraph/checkpointers)调用 `invoke(None, config)` | 在 PostgreSQL、LangGraph ≥ 1.2.15 且启用[检查点交接](https://docs.langchain.com/langsmith/agent-server-revisions#resume-drained-runs-from-a-checkpoint)的配置下，若最新检查点属于该 Run，B 可复用来源。未保存的起草工作可能重做 |
| 结果归属 | 应用决定采纳谁的输出 | 能查 Run 状态。要核对当前尝试和答复版本，不能只看会话最新内容。两条路径的[外部写入](https://docs.langchain.com/oss/python/langgraph/fault-tolerance#retry-boundaries-and-idempotency)都需防重或核对 |

**还缺哪条证据**。官方把队列的 exactly-once 描述放在一次尝试的领取上。同一 Run 可以有多次尝试。[运行跟踪草案](../openspec/changes/track-agent-run/specs/run-tracking/spec.md)还要求 B 接手后，即使 A 先返回，查询也应显示 B 仍在执行。

核对了 [`langgraph-api 0.20.4` 发布包](https://pypi.org/project/langgraph-api/0.20.4/#files)中的 Python 实现。文件均在 `langgraph_api/` 下。

- `worker_runtime.py` 的 `run_resumes_from_checkpoint` 核对检查点的 `run_id`。`api/runs.py` 的 `join_run` 在缺少流结果时可回退到 Thread 当前值。
- `grpc/ops/runs.py` 的 `requeue` 注释明确说明，交接和重试写回 `pending` 时没有防止旧尝试影响新领取者的校验。成功提交走 `worker.py` 的 `Threads.set_joint_status`，这段注释无法证明旧结果会被接受或拒绝。

**未验证**。固定一个 Thread 只运行一个有状态 Run。来源保存后暂停 A，确认 B 接手后让 A 先交卷。若未观察到 A 的上报或不能识别当前尝试，标记证据不足。不能据重排队注释断言存在漏洞。

## Temporal 能替团队管到哪一步

| 接法 | 写答复时进程退出，重试时会怎样 |
| --- | --- |
| 整个 Agent 包成一个 Activity | 改动少。Temporal 只能重试整个调用，内部从哪里继续取决于 Agent 自身的恢复能力 |
| 检索、起草分成两个 Activity | 需要改造调用边界。检索成功已写入[事件历史](https://docs.temporal.io/workflow-definition)后，恢复流程可复用来源，只重试起草 |

**核对[运行跟踪草案](../openspec/changes/track-agent-run/specs/run-tracking/spec.md)**。以下仅针对同一 Workflow 内的普通远程 Activity，使用 Worker 原任务令牌上报。

- A 的起草尝试超时，B 已开始第二次尝试。即使 A 先返回，Temporal Server v1.33.0 会因尝试号不符拒绝旧令牌。[校验条件](https://github.com/temporalio/temporal/blob/v1.33.0/service/history/api/activity_util.go#L53-L65) · [完成处理](https://github.com/temporalio/temporal/blob/v1.33.0/service/history/api/respondactivitytaskcompleted/api.go#L60-L104)。按 Activity ID 完成使用不同路径。A 已写到外部的文件仍需隔离或防重。
- 运行中通过 [PendingActivityInfo](https://github.com/temporalio/api/blob/master/temporal/api/workflow/v1/message.proto#L264-L276) 看状态、尝试号和最近的 Worker。结束后核对[流程历史](https://docs.temporal.io/workflow-execution/event)和返回结果。历史不会逐次列出中间重试。Activity 尝试号只属于这一步，[Temporal Run ID](https://docs.temporal.io/workflow-execution/workflowid-runid) 也可能随整个 Workflow 重试而改变。

可用[本地开发服务](https://docs.temporal.io/cli/command-reference/server#start-dev)对照普通远程 Activity 的第一次尝试超时、第二次开始、旧令牌先上报的顺序。复用引擎前核验调用方能否查清尝试归属。

## Open Deep Research 接入

**源码对照（2026-12-20，未实测）**。以 LangChain 的 Open Deep Research `1b7d2e8` 为例。[主图](https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L699-L719)把调研与写报告分成相邻两步。[写作节点](https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L607-L660)从图状态读取 `notes`。因此可以保留这两步的业务逻辑。笔记能用于重写报告，不能据此保证每份原文都已存档。

| 接法 | 团队要改什么 | 写报告途中进程退出 |
| --- | --- | --- |
| 整体调用 | 包装现有入口，记录输入和最终输出 | 直接调用示例默认编译的图，未配置持久检查点。若只有原问题可重交，检索也可能重跑 |
| 复用 LangGraph 检查点 | 直接运行时，在组装图时接入共享持久存储，记录任务与 `thread_id` 的对应关系。接手时用兼容的图和原线程续跑，不重发问题 | 若已确认检查点含本次笔记且下一步是写报告，可重做写作，未保存的半篇草稿和已经发出的模型调用不能保证复用 |

**建议**。通用接入只承诺能调用。需要续跑时，优先利用框架已有的进度。直接调用可用 [同步持久化](https://docs.langchain.com/oss/python/langgraph/checkpointers)确保写入后才开始下一步，代价是等待存储。已部署 [Agent Server](https://docs.langchain.com/oss/python/langgraph/persistence) 时由服务管理检查点，无需再接一套存储。示例的 [锁文件](https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/uv.lock#L2239-L2241)固定 LangGraph 1.2.9。若沿用该版本，不满足服务端[计划停机交接](https://docs.langchain.com/langsmith/agent-server-revisions#resume-drained-runs-from-a-checkpoint)要求的 1.2.15 下限。意外退出后重新入队与恢复到哪一步仍需分别核验。

**最小验证（未测）**。本机固定检索结果并给笔记加标记，模拟写作调用。先记录正常检索次数，再让进程在写作中退出。换进程后核对写作输入仍有原标记、检索次数未增加且报告可读。另测写作返回错误的情况，该示例[会把部分异常写入报告字段后正常返回](https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L661-L697)。

## 程序返回了，报告生成了吗

Open Deep Research 的写作节点可以在异常分支写入错误文字、清空当前笔记字段，然后正常结束。按“有字符串就算报告”验收，会把错误当成果。按“包含 Error 就失败”验收，又会误杀一份分析 Java Error 的正常报告。

| 现成做法 | 借鉴与边界 |
| --- | --- |
| [Temporal Python](https://docs.temporal.io/develop/python/best-practices/error-handling) 用 ApplicationError 表达失败并标记能否重试 | 接入方应显式区分失败与正常返回。一个含报错的普通字符串没有这种语义 |
| [A2A](https://a2a-protocol.org/latest/specification/) 将任务状态、消息与产物分开。[MCP](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) 可在工具结果中标记 isError | 工具失败后 Agent 可能改走其他路径。只让 Agent 或适配器声明最终交付，首版不用实现两套协议 |
| [LangGraph 事件流](https://docs.langchain.com/oss/python/langgraph/streaming)可提供节点更新和自定义事件 | 进度传给时间线，最终结果单独校验。网络断开、事件不全、流程结束均不能证明内容正确 |

## 推理与资源调度

| 层次 | 可见信号与控制手段 | 对本项目的决定 |
| --- | --- | --- |
| 远程 API | 以 [Anthropic](https://platform.claude.com/docs/en/api/rate-limits) 为例，请求、输入及输出 Token 均可能有限额。短时突发也可能触发 429，支出上限触发的 429 可能没有重试提示 | 记录供应商、模型别名、状态、可用限额提示、首响应与耗时。先区分额度耗尽与临时限流。单凭慢不能推断 GPU 忙 |
| 模型入口 | [LiteLLM](https://docs.litellm.ai/docs/routing) 可做跨部署路由和用量跟踪，多实例共享计数可能用 Redis。[重试与切换](https://docs.litellm.ai/docs/proxy/reliability)会增加实际调用 | 首版允许直连。多供应商或统一额度有需求再接网关，SDK、网关和平台约定唯一调用重试方。绕过入口的请求不能计入强制承诺 |
| 单个推理实例 | [Orca](https://www.usenix.org/conference/osdi22/presentation/yu) 在迭代间调整批次，[PagedAttention](https://arxiv.org/abs/2309.06180) 按块管理 KV。[vLLM 分块预填充](https://docs.vllm.ai/en/stable/configuration/optimization/)把长输入拆开，和生成中的请求共享批次 | 读[引擎指标](https://docs.vllm.ai/en/stable/usage/metrics/)核对等待请求数、队列时间、首 Token 延迟、KV 占用。实例直方图只能辅助归因，不能还原某个 Run 的精确等待 |
| 同一实例重复读资料 | [前缀缓存](https://docs.vllm.ai/en/stable/features/automatic_prefix_caching/)可复用相同前缀的计算，主要节省预填充，不能缩短后续所有生成步骤 | 单卡即可比较。相同资料放在不同前缀后未必命中。缓存随引擎变化，不能当作 Agent 检查点 |
| 多实例路由 | [vLLM Production Stack](https://docs.vllm.ai/projects/production-stack/en/latest/use_cases/loadaware-routing.html) 权衡前缀命中与相对负载。[Dynamo](https://docs.nvidia.com/dynamo/knowledge-base/modular-components/router/router-design) 使用缓存事件、待预填充和解码负载。[llm-d](https://llm-d.ai/docs/architecture/router/scheduling) 对候选端点过滤、加权打分和选择 | 至少两个可替代实例、可靠缓存信号和受控入口才有真实路由选择。信号过期退回健康实例最少在途请求。当前只做设计，不部署多套路由器 |
| 容量与放置 | [Dynamo Planner](https://docs.nvidia.com/dynamo/v1.2.1/components/planner/planner-guide) 可按反应式或预测式策略调容量。[Kueue](https://kueue.sigs.k8s.io/docs/overview/) 管作业配额，[Kubernetes](https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/) 给 Pod 选节点 | 单机固定容量。多机后一个资源池只交给一个扩缩容控制器，AgentFlow 只分派已准入的 Run |

[公平调度论文 VTC](https://arxiv.org/abs/2401.00588)考虑连续批处理中的服务量。远程入口只能发送前估算与事后校正，不能逐 Token 抢占或直接套用论文的公平性界限。见[实验设计](experiments.md#推理与调度的验证顺序)。

## 隔离与可观测性

- **执行环境**。首版只运行维护者预装的可信代码，固定资料目录只读。[E2B](https://docs.e2b.dev/sandbox/persistence) 可暂停并恢复沙箱内存和文件，销毁后不能依赖原环境。[OpenSandbox](https://github.com/opensandbox-group/OpenSandbox) 提供本地 Docker、Kubernetes、出站控制和可选隔离运行时。将来允许模型执行任意代码前，先验证按尝试隔离、无宿主密钥、默认拒绝外联、超时回收和销毁前导出。暂停不能撤销外部操作。
- **排障**。已有 [Langfuse](https://langfuse.com/docs/observability/overview) 时可链接到现有追踪。按 [OpenTelemetry](https://opentelemetry.io/docs/concepts/signals/traces/) 的父子跨度组织调用，字段参考 [GenAI 语义约定](https://github.com/open-telemetry/semantic-conventions-genai)。首版只存必要事件，不部署整套观测服务。Run ID 用于明细查询，避免作为高基数指标标签。遵循[数据最小化](https://opentelemetry.io/docs/security/handling-sensitive-data/)，默认不采集对话和密钥。
- **本机部署**。用 [Compose 健康检查](https://docs.docker.com/compose/how-tos/startup-order/)配合数据库持久卷，服务只[绑定回环地址](https://docs.docker.com/engine/network/port-publishing/)。按 [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html) 逐请求授权。
