# AgentFlow Cloud 工程案例

**一份升级报告已经发布。我们能证明谁交了它，还是也能证明它读过项目？**

按现象查案例。复现步骤见[本机指南](../docs/run-tracking.md#一键验收)，技术选型见[研究记录](../docs/research.md)。

| 想解释的现象 | 沿代码看 | 验证或边界 |
| --- | --- | --- |
| 收到了报告和来源，但找不到任何文件读取 | [收据能证明什么](#收据能证明什么) | [Worker 的 execute](../worker/fixed_worker.py) |
| 提交超时，没有拿到任务编号 | [幂等提交](submission.md) | [并发快照对照](../docs/experiments/2026-12-21-submission-snapshot.md) |
| 两个进程同时领取，或平台已授权但进程没有开工 | [竞争与断连](dispatch.md) | [领取验收](../docs/worker-dispatch.md#本机验收记录) |
| 心跳在更新，任务仍无结果 | [主线程与心跳线程](heartbeat.md) | [暂停、断连与恢复](../docs/attempt-heartbeats.md#故障与兼容性实测) |
| 明明到期前发了请求，服务却拒绝发布 | [等待行锁时到期](execution.md#等待行锁时到期) | [租约实测](../docs/attempt-leases.md#本机验收记录) |
| 旧进程先交了报告，却被拒绝 | [交接时序](#谁有权交卷) · [任务、锁与结果](execution.md#任务锁与结果) | [行锁与回滚实验](../docs/experiments/2026-12-20-run-ownership.md) |
| 线程空闲还要排队，或换机器后无法续跑 | [线程与容量](execution.md#线程与容量) · [检查点](execution.md#保存什么才能继续) | 条件推演，需按具体部署验证 |

## 一次任务怎样经过三个组件

调研任务的编号（Run ID）简写为 **R17**。箭头从请求发起方指向接收方。一个 Run 可以有多次获得授权的执行尝试（Attempt）。执行进程（Worker）通过 HTTP 找 Java 控制服务。

```mermaid
flowchart TD
    Client["业务调用方"] -->|"提交任务、按 R17 查询"| Server["Java 控制服务"]
    Worker["Python Worker"] -->|"领取、上报结果"| Server
    Server -->|"短事务读写"| DB[("PostgreSQL<br/>af_run 和 af_attempt")]
    Worker -->|"run_once 校验授权后调用"| E["execute 返回固定报告"]
    Worker -->|"另一个线程"| H["send_heartbeats"]
    H -->|"携带本次授权"| Server
```

提交成功后，关掉页面再用 R17 查询即可。若看到 `running` 却没有任何执行记录，先查[授权响应有没有送达](dispatch.md#3-收到授权和拿到收据之间)。

## 收据能证明什么

设想输入要求读取 [control/pom.xml](../control/pom.xml)，找出 Spring Boot 父项目版本。即便看到 `succeeded` 和 `sources`，也要分三步追查。

1. **执行**　[fixed_worker.py](../worker/fixed_worker.py) 的 `execute` 按尝试号返回“报告甲”或“报告乙”和样例来源。顺着调用找不到打开项目文件或调用模型的动作。
2. **发布**　[Runs.complete](../control/src/main/java/cloud/agentflow/Runs.java) 校验提交结构，[RunStore.complete](../control/src/main/java/cloud/agentflow/RunStore.java) 核对授权与当前尝试，成功后保留发布编号。`run_once` 再核对收据与本次上报是否一致。
3. **核实内容**　若要确认这份报告引用正确，还要有实际读取的文件版本、对应片段与可复核的结论。找父项目版本时，根项目和父项目下各有一个 `version`，仅匹配同名字段会混淆。

<details>
<summary>换个条件。模型答对了版本号，但工具日志缺失，应该怎样描述结果？</summary>

可以独立核对版本号是否正确。仅凭这个答案无法判断模型有没有调用工具。还需要核对读取事件、输入内容和本次尝试的关联。若只求一个结构明确的字段，也可以直接用 XML 解析器读取。

</details>

## 谁有权交卷

假设 R17 是可安全重跑的只读任务。A 的心跳过时，操作者确认允许 B 接手。下面画的是**显式交接**，参见[本机双进程记录](../docs/run-tracking.md#本机验收记录)。

```mermaid
sequenceDiagram
    participant A as Worker A
    participant J as Java 控制服务
    participant B as Worker B
    A->>J: 领取 R17
    J-->>A: 第 1 次尝试
    Note over A,J: 心跳过时，当前尝试仍为 1
    B->>J: 带交接授权，指定预期尝试号 1
    J-->>B: 交接提交，授予第 2 次尝试
    A->>J: 迟到的第 1 次报告
    J-->>A: HTTP 409
    B->>J: 第 2 次报告
    J-->>B: 返回发布收据
```

改变一个顺序。若 A 已经成功发布，B 就无法接手已结束的任务。控制服务可以拒绝旧尝试写入，已经发生的外部操作仍需单独核对。心跳只能提供联系证据，执行期限与自动重派是两个独立问题。

选读 · [推理与调度](inference.md) · [隔离与其他研究方向](extensions.md)
