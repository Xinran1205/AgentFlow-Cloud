# 执行与恢复

[返回学习地图](README.md) · 先沿一次 Run 看状态，再讨论框架能恢复到哪一步。已验证本机显式交接，失联检测和自动恢复仍在设计中。

## 任务、锁与结果

<details>
<summary>Worker A 领到任务后，Java 服务要一直锁着这行，等 Python 把报告写完吗？</summary>

不用。[RunStore.claim](../control/src/main/java/cloud/agentflow/RunStore.java) 在短事务里写入尝试号和凭据，提交后才把输入交给 Python。等报告写好，`complete` 会重新核对尝试凭据、当前尝试号、Worker 和执行状态。租约有效期和批量队列领取尚未接入。

如果 A 提交时，B 正在接手并锁住这一行，A 等到锁释放就能写吗？[本机数据库实验](../docs/experiments/2026-12-20-run-ownership.md)里，B 提交交接后，A 的尝试号不再匹配，更新零行。若 B 回滚且 A 仍有效，A 就能写。把两个写入排好顺序靠数据库，写清轮到自己时还要满足什么条件靠应用。

再换一个条件。B 已经成功，没拿到确认又发一次，更新零行时也要拒绝吗？[HTTP 契约测试](../tools/control-test.mjs)中，原尝试重发完全相同的结果拿到同一张收据。只改来源再报则返回 409。两次都没有改写已经发布的那一行。

[PostgreSQL 行锁](https://www.postgresql.org/docs/17/sql-select.html) · [MySQL 锁定读](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)

</details>

<details>
<summary>A 失联后 B 接手，为什么发邮件的幂等键要相同，提交报告的版本号却要不同？</summary>

心跳超时只能怀疑故障，其他 Worker 探测可以补充线索。接手时递增版本，数据库原子地校验当前版本并提交，拒绝旧 A 的迟到写入。同一次发信则沿用稳定的幂等键，让支持去重的邮件服务认出重试。

如果 A 和 B 都能覆盖同一个 `report.md`，数据库记着 B 成功，用户仍可能读到 A 的内容。可让每次尝试分别保存不可覆盖的正文和引用，校验通过后一起发布对应的版本引用。验证时要实际下载再核对。

</details>

<details>
<summary>函数把异常变成“生成失败”返回，控制台能标绿吗？</summary>

正常返回只说明程序走完了。转换器明确报错时显示交付失败。只有字符串时保留“交付未确认”，别猜关键词。即使交付成功，引用是否支持结论还要单独核验。

[Open Deep Research 的例子](../docs/research.md#程序返回了报告生成了吗)

</details>

<details>
<summary>队列空了，研究 Agent 就可以交报告了吗？</summary>

最后一个 Worker 可能还在读论文，读完又派生出核查任务。队列空只说明暂时没活可领。等相关任务都返回后，Agent 根据证据决定补查还是收尾。预算耗尽时标明未核实的结论。

</details>

## 线程与容量

<details>
<summary>Worker 最多同时跑两个 Run。A、B 都异步等待云端模型，空闲线程能直接领取排队的 C 吗？</summary>

你的想法是让等待中的 Agent 先让出线程，等答复到达再继续。Java 的 `sendAsync()` 返回 `CompletableFuture`。在它上面注册后续处理，当前任务就可以返回，让线程去做其他已获准的工作。

如果 A、B 仍占两个 Run 名额，C 就得等。线程是否空闲、平台是否允许新 Run 开始、模型请求是否已完成，是三个不同的问题。

[Java HttpClient](https://docs.oracle.com/en/java/javase/21/docs/api/java.net.http/java/net/http/HttpClient.html) · [Agent Server 并发限制](https://docs.langchain.com/langsmith/agent-server-scale#request-vs-run-concurrency)

</details>

<details>
<summary>100 份模型答复同时返回，10 个线程先处理 10 份，剩下 90 份要等。队列会一直变长吗？</summary>

假设每份后处理独占一个线程 1 秒，队列能容纳全部答复。只来这一批，最后 10 份等 9 秒开始，第 10 秒全部完成。若每秒持续返回 15 份，最多只能处理 10 份，每秒就多积压 5 份。

让下游的处理能力限制上游发新请求，叫作**背压（Backpressure）**。你的思路是提前少发，连已发出、尚未返回的请求也算进去。

假设要把从发出请求到本地处理完的工作限制在 20 份。发出前占一个名额，等待模型时可让出线程，名额仍保留到本地处理结束。若答复一到就归还名额，本地队列仍可能越积越多。

</details>

## 保存什么才能继续

<details>
<summary>昨晚 Agent 写好报告等你审批，夜里服务重启，今天怎样接着做？</summary>

用持久化检查点（Checkpoint）保存流程进度和草稿引用。恢复时，LangGraph 用同一个 `thread_id` 找回状态，从触发暂停的节点开头重新执行，把审批结果交给 `interrupt()`。

把写草稿、等审批、发送拆成独立步骤。暂停前的同节点代码可能再跑一次，外部写入要能防重或核对。

[LangGraph 暂停与恢复](https://docs.langchain.com/oss/python/langgraph/interrupts)

</details>

<details>
<summary>换一台空白机器接手，除了对话记录，还需要什么？</summary>

从下一步倒推。审批报告需要任务目标、当前步骤、待审稿的固定版本和审批状态。大文件可放持久存储，检查点保存引用。模型的 KV Cache 可以重算。

若发送请求后失联，检查点里缺少回执只说明结果未知。用稳定的操作标识向外部系统核对，防止重发。

</details>

<details>
<summary>A 已经开始写报告了，换 B 接手就一定不用再查资料吗？</summary>

看 B 能否读到本次检索笔记，且检查点显示下一步是写报告。异步保存时，A 可能已开始写作，笔记仍未落盘。同步保存会等写入完成再继续，但每步要多等一次。

B 要有兼容的代码和相同的 `thread_id`。直接调用 Python 图时，用 `invoke(None, config)` 或异步的 `ainvoke(None, config)` 继续未完成的工作。重发原问题可能开启新一轮执行。

[LangGraph 检查点](https://docs.langchain.com/oss/python/langgraph/checkpointers)

</details>

<details>
<summary>Agent Server 默认每两分钟扫描一次，为什么 A 失联两分钟后，B 可能还没开始写答复？</summary>

扫描任务（Sweeper）只把心跳已过期的 Run 放回队列。刚扫描完才过期，就要等下一轮。重新入队后，还要等空闲 Worker 领取。

检查点决定 B 从哪一步继续。即使 B 已接手，还要单独核实 A 的迟到答复能否生效。

[Agent Server 故障恢复](https://docs.langchain.com/langsmith/scalability-and-resilience#resilience)

</details>

## 换框架后谁负责恢复

<details>
<summary>用 Temporal 跑资料查询，检索成功后写答复失败，还要查一遍资料吗？</summary>

看任务怎么拆。检索是独立的 Activity，且结果已记入历史，Workflow 恢复时就能直接复用。若整个 Agent 只包装成一个 Activity，Temporal 只能重试这次调用，能否跳过检索取决于 Agent 自己保存的进度。

[Temporal 工作流与重放](https://docs.temporal.io/workflow-definition)

</details>

<details>
<summary>把已有 Agent 接入 Dapr，为什么只重启 sidecar 还不能继续查资料？</summary>

Sidecar 是在应用旁运行的独立进程。它里面的工作流引擎配合状态存储记录进度，检索和起草代码仍由应用进程执行。要继续工作，还得有注册了相应处理逻辑的应用实例在线。

[Dapr Workflow 架构](https://docs.dapr.io/developing-applications/building-blocks/workflow/workflow-architecture/)

</details>

<details>
<summary>AgentCore 用同一个会话 ID 重新打开了资料目录，为什么报告还停在一半？</summary>

同一会话可以换一台新 microVM。持久目录能找回已保存的文件，原进程的内存和后台任务不会跟着回来。要接着写，应用或框架需要知道是哪份报告、哪一步已经完成，以及谁来重新启动它。

[AWS 会话生命周期](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-sessions.html)

</details>
