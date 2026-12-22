# Worker 还有心跳，为什么报告一直没写完？

[工程案例](README.md) · [心跳查询与故障实测](../docs/attempt-heartbeats.md)

在[领取实验](dispatch.md)里，Java 已经提交授权，Python 却可能根本没拿到输入。现在把条件换一下。Python 拿到了输入，查询接口持续显示最近有心跳，报告却一直没有发布。**只根据心跳，能断定写报告的方法还在往前走吗？**

可以先在本机得到一个反例。按[本机观察步骤](../docs/attempt-heartbeats.md#本机观察步骤)启动带 `--pause` 的 Worker。打印 `execute` 后不按回车，间隔几秒重复查询。观察 `lastHeartbeatAt` 是否前移，再看普通查询中的 `result`。

## 1. 一个进程里，两条执行路径

从 Java 来理解，可以想象一个线程在处理任务，另一个线程定时发送请求。两个线程同属一个进程，但各自在等不同的事情。默认无期限模式下，Python 主线程停在 `input()` 等回车，心跳线程仍可以完成网络请求。

```mermaid
flowchart LR
    subgraph W["Python 样例进程"]
        G["run_once 校验授权"] -->|启动| H["心跳线程"]
        G -->|执行| E["主线程 execute"]
        E -->|返回或抛错时通知停止| H
    end
    subgraph J["Java 控制服务"]
        P["心跳上报接口"]
        F["结果发布接口"]
        Q["心跳查询接口"]
    end
    H -->|带尝试号和授权凭据| P
    E -->|成功返回后上报报告| F
    P -->|锁定并核对当前尝试| R["任务表 af_run"]
    P -->|只更新本次联系时间| A["尝试表 af_attempt"]
    F -->|核对执行权后发布| R
    R -->|提供当前尝试号| Q
    A -->|提供对应联系时间| Q
    Q -->|返回观察结果| C["业务调用方"]
```

顺着 [fixed_worker.py](../worker/fixed_worker.py) 读三个位置。

1. `run_once` 先验证任务号、尝试号、授权凭据和入口。授权响应丢失，程序在创建心跳线程之前就退出。
2. `send_heartbeats` 用独立连接上报，再通过 `Event.wait` 等待下一轮。主线程一旦设置停止事件，等待就能提前结束。网络超时后下周期再试，收到 403 或 409 后停止心跳。
3. `execute` 只负责业务入口。返回或抛错都会经过 `finally` 通知心跳线程退出。主线程只做有时限的等待。已经发出的请求仍有可能迟到，所以 Java 还要复核执行权。

这样可以观察一个等待输入的进程。若以后要隔离长时间阻塞的真实 Agent，可以考虑将业务执行移到独立子进程，同时需要处理子进程退出、超时和回收。这里尚未引入这层机制。

## 2. 为什么把时间写在尝试表

假设任务编号简写为 R17。A 第一次领取后上报心跳，随后 B 显式接手。如果只按任务编号保存一个时间，A 的最后一次联系很容易被错读为 B 的联系。

| 事件 | 当前尝试 | A 的记录 | B 的记录 | 查询 R17 心跳 |
| --- | --- | --- | --- | --- |
| A 得到授权 | 第 1 次 | 空 | 尚未创建 | unobserved |
| A 首次上报 | 第 1 次 | 时间甲 | 尚未创建 | recent |
| B 接手 | 第 2 次 | 时间甲 | 空 | unobserved |
| A 的旧请求迟到 | 第 2 次 | 时间甲，不变 | 空 | unobserved |
| B 上报 | 第 2 次 | 时间甲 | 时间乙 | recent |

[RunStore.heartbeat](../control/src/main/java/cloud/agentflow/RunStore.java) 在一条查询里用任务编号和当前尝试号共同关联。只按编号取最新一条心跳，会在第三行把历史信号算给新进程。分两次查询也有问题，两次读取之间可能发生交接。

写操作还要解决另一个问题。A 能出示真的凭据，却已经不再持有当前执行权。

```mermaid
sequenceDiagram
    participant A as 旧执行者 A
    participant J as Java 控制服务
    participant D as PostgreSQL
    participant B as 新执行者 B
    A->>J: 第 1 次尝试心跳
    J->>D: 核实 A 确实持有第 1 次授权
    D-->>J: 历史授权匹配
    B->>J: 申请显式接手
    J->>D: B 先取得任务行锁，提交第 2 次尝试
    D-->>J: 交接成功
    J-->>B: 返回新授权
    J->>D: 为 A 锁定仍处于第 1 次尝试的运行中任务
    D-->>J: 没有符合条件的行
    J-->>A: 409，停止旧心跳
```

上图是可能的交错顺序。实测通过数据库锁控制两条请求排队，检查谁先成功以及两条尝试各自保存了什么。[RunStore.recordHeartbeat](../control/src/main/java/cloud/agentflow/RunStore.java) 的事务将复核和写入放在一起。Spring 管理事务边界，项目代码负责选对要锁的行、检查当前权限并写到正确的尝试上。

## 3. 时间过去了，谁把 recent 改成 stale？

没有后台线程定时把状态改成过时。数据库只保存最后收到心跳的时刻。每次调用 [HeartbeatView.observe](../control/src/main/java/cloud/agentflow/HeartbeatView.java) 时，服务用这次查询取到的数据库时间计算。

```mermaid
flowchart TD
    Q["查询当前任务的联系证据"] -->|看任务状态| S{"正在执行吗"}
    S -->|否| I["inactive 无运行中尝试"]
    S -->|是| H{"本次尝试收到过心跳吗"}
    H -->|否| U["unobserved 从未收到"]
    H -->|是| T{"距上次联系是否小于窗口"}
    T -->|是| R["recent 近期收到"]
    T -->|否| L["stale 已过时"]
```

例如最后一次联系在 12:00:00，窗口为 20 秒。12:00:19.999999 仍在窗口内，12:00:20.000000 已到边界。这个例子用固定时间解释规则。[单元测试](../control/src/test/java/cloud/agentflow/HeartbeatViewTest.java) 直接传入三个时间点，避免让操作系统刚好在临界点唤醒线程。

## 4. 两个相同的 stale，后续却不同

在 [Python 进程测试](../tools/polling-test.mjs) 中对比 `timeout` 和 `killed`。前者只阻断心跳，网络恢复后原尝试可以重新上报。后者终止进程，恢复网络也没有发送者。两次查询都能看到 `stale`，因此单靠这个值无法决定是否安全重跑。

再想一步。即使进程已退出，也需要核对它是否留下外部副作用。参见[故障与兼容性实测](../docs/attempt-heartbeats.md#故障与兼容性实测)。

<details>
<summary>换个条件。A 的心跳过时，随后网络恢复。在 A 再次上报前，B 已显式接手但还没发过心跳。A 的请求会返回什么？当前查询是什么状态？</summary>

A 的历史凭据合法，但当前尝试号已经改变，因此返回 409。当前查询显示 B 的新尝试和 unobserved。只有 B 自己上报后才会出现它的最近联系时间。若没有发生交接或发布且[授权仍有效](../docs/attempt-leases.md)，A 仍可在同一次尝试上恢复 recent。

</details>
