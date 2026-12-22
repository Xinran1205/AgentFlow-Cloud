# 两个空闲 Worker 来了，谁能拿到最后一项任务？

[工程案例](README.md) · [领取与版本匹配](../docs/worker-dispatch.md)

本机有两个 Python 执行进程 A 和 B。业务方提交一份升级报告请求，任务编号简写成 **R17**。两边几乎同时空闲，都想拿到 R17 的输入。

**先猜一个结果。** 如果查询显示 R17 已经是 `running`，能断定 Python 至少调用过一次写报告的方法吗？记住你的判断，读到第三张图再核对。

## 1. 从 Java 线程池走到两个进程

单机程序里，可以让线程从同一个 `BlockingQueue` 取工作。现在 A 和 B 各有自己的进程内存，给其中一个进程加互斥锁管不到另一个。把请求都交给同一个 Java 进程也有局限，启动第二个服务实例时，两个实例里的锁仍互不相识。

这次把共享的判断放到 PostgreSQL。平台本来就在库里保存任务和结论，选择任务、更新执行者、登记尝试可以共享一次提交。引入独立消息队列也可行，但还需解决数据库已受理而消息未投递、消息重投后怎样核对执行权等问题。当前方案的代价是维护等待索引和处理空轮询。

```mermaid
flowchart LR
    C["业务调用方"] -->|提交和按编号查询| R
    A["Python 进程 A"] -->|自动领取或按编号领取| R
    B["Python 进程 B"] -->|领取或显式交接| R
    subgraph J["Java 控制服务"]
        R["Runs 路由"] -->|认证密钥| K["Access 身份与允许版本"]
        K -->|服务端认定的身份和范围| S["RunStore 事务方法"]
    end
    subgraph D["PostgreSQL 运行库"]
        U["af_run 当前状态和结果"]
        T["af_attempt 每次授权记录"]
    end
    S -->|匹配并更新一行| U
    S -->|同一事务追加授权| T
    R -->|提交成功后才返回输入和凭据| W["本次获权的进程"]
    W -->|执行后带尝试号和凭据上报| R
```

图中的获权进程就是 A 或 B。沿 [Runs.claimNext](../control/src/main/java/cloud/agentflow/Runs.java) 读代码时注意，路由先调用 [Access.worker](../control/src/main/java/cloud/agentflow/Access.java)，再把得到的 Worker 身份传给存储层。普通调用者只能提交和查询。Worker 不能自报“我也会第 2 版”来扩大授权。

**为什么版本要在执行前检查？** [旧版复现](../openspec/changes/claim-compatible-runs/proposal.md)中，只会 `fixed/1` 的进程拿到了 `fixed/2` 的输入，把任务报成失败。这样就算真正支持第 2 版的进程稍后上线，任务也已经结束。现在指定编号错领返回 409，自动领取会略过错版项。两种方式都让它保留在 `waiting/0`，等待合适的执行者。

## 2. 把领取事务拆成三步

打开 [RunStore.java](../control/src/main/java/cloud/agentflow/RunStore.java)，从 `claimNext` 跟进 `assign`。自动领取的第一步是这条查询。

```sql
SELECT id FROM af_run
WHERE state='waiting' AND attempt=0
  AND agent COLLATE "C" = ? AND version COLLATE "C" = ?
ORDER BY accepted_at ASC NULLS FIRST, id
LIMIT 1 FOR UPDATE SKIP LOCKED
```

1. **选谁。** 两个参数取自已认证身份。按原字符串比较，`01` 和 `1` 不相等。[等待索引](../control/src/main/resources/worker-dispatch.sql)对应名称、版本、时间和编号。老任务没有时间，先按编号取这一批。新任务按写入语句开始时间排序，同一时间再按编号区分。
2. **谁能改。** 选中的行锁到本次事务结束。另一个自动请求遇到行锁会跳过去。按编号领取直接走条件更新，指定的行必须仍符合状态、尝试号和版本条件。首次领取要求等待中且尝试号为零。接手则额外要求交接授权和正确的当前尝试号。
3. **怎样一起生效。** `assign` 修改当前行，再写入绑定执行者和授权凭据的尝试记录。Spring 在两个公开领取方法的 `@Transactional` 边界管理提交与回滚。私有方法在调用者的事务里执行。应用仍要写对条件和更新逻辑。测试特意让第二条写入失败，重查发现第一条更新也回滚了。

下面画一种可能的时序，假设 B 先拿到行锁。实验能证明同时有两个请求在途，具体哪一条数据库指令先执行会变化。

```mermaid
sequenceDiagram
    participant A as 进程 A
    participant J as Java 的两个请求线程
    participant D as PostgreSQL
    participant B as 进程 B
    B->>J: 自动领取一项
    A->>J: 自动领取一项
    J->>D: 为 B 选中并锁定任务 R17
    J->>D: 为 A 查找可领取任务
    D-->>J: 跳过被锁的 R17，没有其他候选
    J-->>A: 204 空响应
    J->>D: R17 改为执行中，登记 B 的第 1 次尝试
    D-->>J: 提交并释放锁
    J-->>B: 200 输入和授权
    B->>B: 执行固定入口
    B->>J: 带第 1 次尝试和凭据上报
    J->>D: 再核对当前尝试并发布
    J-->>B: 成功收据
```

行锁在 Python 开始执行前就释放了。以后谁可以发布，由 `complete` 检查历史凭据和当前尝试。若 B 执行期间发生显式交接，B 仍可能继续计算，但不能再改写结论。可以接着读[任务、锁与结果](execution.md#任务锁与结果)。

**204 能证明的事情很少。** 本次没有可领项，可能还有错版的任务，也可能暂时拿不到行锁。按[PostgreSQL 17 的锁定子句说明](https://www.postgresql.org/docs/17/sql-select.html#SQL-FOR-UPDATE-SHARE)，跳过行锁适合多个消费者取工作，不能依靠这份视图统计全局积压。表级锁仍可能阻塞查询。下面的实验正好分别用到了这两类锁。

## 3. 收到授权和拿到收据之间

[Python 样例](../worker/fixed_worker.py)的 `main` 管循环，`run_once` 只处理一轮，`execute` 才是业务入口。沿箭头找出哪些分支会再次领取。

```mermaid
flowchart TD
    P["空闲进程请求领取"] -->|查看响应| Q{"领取结果"}
    Q -->|204 空响应| I["等待半秒"]
    I -->|到时| P
    Q -->|拒绝或断连| X["进程报错退出，按编号核对"]
    Q -->|200| V{"编号、尝试号、凭据和入口匹配吗"}
    V -->|无效| X
    V -->|有效| E["执行固定入口"]
    E -->|带原授权上报| R{"收到匹配的成功收据吗"}
    R -->|是| P
    R -->|否| X
```

开头那道题的答案是**不能断定**。本机代理等 Java 返回 200，立刻断开到 Python 的连接。数据库已经记下第 1 次授权，Python 没收到输入和凭据，进入 `execute` 的次数为零。尝试数统计的是授予执行权的次数。

| 丢的是哪份响应 | 数据库里可能已经发生什么 | 本机怎样核对 |
| --- | --- | --- |
| 提交响应 | 任务已受理，调用者还没拿到编号 | 带原提交键和相同内容重发，[找回原编号](submission.md) |
| 领取响应 | 执行权已授予，进程可能连编号都不知道 | 从提交端保留的编号查当前尝试。确认安全后显式交接，自动领取会跳过运行中记录 |
| 上报响应 | 结果可能已经发布 | 先重查原编号和发布记录。测试中进程退出，下一项仍在等待 |

## 4. 复现实验

对照 [verifyQueue](../tools/dispatch-test.mjs) 的两种锁。表锁让两次请求都到达数据库再放行，方便观察谁赢得同一项任务。只锁第一行则能观察后来的任务能否先被领取。前者看有没有重复授权，后者看队头被锁时还能否前进。

[复现步骤](../docs/run-tracking.md#一键验收) · [竞争、轮询与回滚实测](../docs/worker-dispatch.md#本机验收记录)

<details>
<summary>换个条件。B 锁住唯一任务，A 自动领取得到 204。随后 B 登记尝试失败，事务回滚。A 下次能领到它吗？尝试号是多少？</summary>

可以，前提是仍然兼容且没有其他进程抢先。上一次 204 没有写入任务。B 的更新与登记在同一事务中，回滚后仍为等待、零尝试。A 下次成功得到第 1 次尝试。如果 B 已经提交，只是授权响应丢失，A 的自动领取仍会跳过它。

</details>
