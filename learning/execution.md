# 执行与恢复

[工程案例](README.md) · [显式交接时序](README.md#谁有权交卷)

## 任务、锁与结果

[RunStore](../control/src/main/java/cloud/agentflow/RunStore.java) 在领取事务里登记尝试并释放行锁，随后 Python 才开始执行。发布时，`complete` 重新检查历史授权和当前执行权。假设 A 的结果请求正在等待 B 的交接事务释放行锁，结果取决于 B 如何结束事务。

| 条件 | A 能得到什么 | 如何核对 |
| --- | --- | --- |
| B 提交交接 | A 的尝试号已经过期，迟报被拒绝 | [行锁实验](../docs/experiments/2026-12-20-run-ownership.md) |
| B 回滚，A 仍为当前执行者且授权有效 | A 可以发布 | [执行权和终态](../docs/run-tracking.md#执行权和终态) |
| A 早已发布，只丢了确认 | 同一尝试原样重发取回原收据，改动来源则冲突 | [HTTP 契约测试](../tools/control-test.mjs) |

**为什么提交报告要换尝试号，发邮件却要保留相同的幂等键？** 尝试号让平台拒绝旧进程，稳定的业务键让支持去重的邮件服务识别同一次发送。若两次尝试都能覆盖同一个文件，旧进程仍可能改写用户下载的内容。可按尝试隔离产物，只发布获准版本的引用。

## 等待行锁时到期

假设 A 还剩两秒租期就发出了报告。没有 B 接手，数据库却让 A 等了三秒才拿到锁。A 的凭据、尝试号和执行者都匹配，为什么还会收到 409？

看 [RunStore.lockAttempt](../control/src/main/java/cloud/agentflow/RunStore.java) 的两条语句。第一条锁定 Run，第二条读该尝试的期限与数据库时间。如果把取时提前到第一条语句开始，就会把排队的三秒漏掉。反过来，如果排在前面的是一次有效续约，拿锁后也要看到它提交的新期限。

还有一个容易误判的情况。原报告已经发布，只是返回途中丢了收据。这时 `complete` 核对原身份、尝试和内容，允许取回同一份收据。可以对照[受阻请求与重放测试](../tools/lease-test.mjs)，看哪些情形会改变行版本。

## 线程与容量

<details>
<summary>Worker 最多同时跑两个 Run。A、B 都异步等待云端模型，空闲线程能直接领取排队的 C 吗？</summary>

可以让等待中的 Agent 先让出线程，等答复到达再继续。Java 的 `sendAsync()` 返回 `CompletableFuture`。在它上面注册后续处理，当前任务就可以返回，让线程去做其他已获准的工作。

如果 A、B 仍占两个 Run 名额，C 就得等。线程是否空闲、平台是否允许新 Run 开始、模型请求是否已完成，是三个不同的问题。

[Java HttpClient](https://docs.oracle.com/en/java/javase/21/docs/api/java.net.http/java/net/http/HttpClient.html) · [Agent Server 并发限制](https://docs.langchain.com/langsmith/agent-server-scale#request-vs-run-concurrency)

</details>

<details>
<summary>100 份模型答复同时返回，10 个线程先处理 10 份，剩下 90 份要等。队列会一直变长吗？</summary>

假设每份后处理独占一个线程 1 秒，队列能容纳全部答复。只来这一批，最后 10 份等 9 秒开始，第 10 秒全部完成。若每秒持续返回 15 份，最多只能处理 10 份，每秒就多积压 5 份。

让下游的处理能力限制上游发新请求，叫作**背压（Backpressure）**。一种做法是提前少发，连已发出、尚未返回的请求也算进去。

假设要把从发出请求到本地处理完的工作限制在 20 份。发出前占一个名额，等待模型时可让出线程，名额仍保留到本地处理结束。若答复一到就归还名额，本地队列仍可能越积越多。

</details>

## 保存什么才能继续

以下是接入业务 Agent 时的设计推演。样例 Worker 从入口执行，平台交接本身不会恢复业务步骤。

| 中断点 | 接手者需要核对什么 |
| --- | --- |
| 检索完成，正在写报告 | 检索结果是否持久化，检查点是否已推进。异步保存可能落后于执行 |
| 草稿等待审批 | 目标、草稿版本、审批状态和恢复位置。恢复时可能重新进入节点，避免在暂停前重复写入 |
| 已发通知，没有回执 | 先用稳定标识核实外部结果，缺少回执无法证明发送失败 |

## 换框架后谁负责恢复

- [LangGraph 检查点](https://docs.langchain.com/oss/python/langgraph/checkpointers)需要兼容代码、持久化状态和对应的 `thread_id`。遇到[人工暂停](https://docs.langchain.com/oss/python/langgraph/interrupts)还要传回审批结果。
- [Temporal](../docs/research.md#temporal-能替团队管到哪一步) 能否复用检索结果，取决于 Activity 边界和已记录的历史。
- [Dapr](https://docs.dapr.io/developing-applications/building-blocks/workflow/workflow-architecture/) 恢复工作流还需要在线的应用处理器。[AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-sessions.html) 恢复文件后，应用仍需决定从哪一步重新启动。
