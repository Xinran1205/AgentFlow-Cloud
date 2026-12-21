# 请求超时了，能再点一次提交吗？

[学习地图](README.md) · [本机运行指南](../docs/run-tracking.md) · [行为契约](../openspec/changes/deduplicate-run-submissions/specs/run-submission/spec.md)

想象你在 Java 后端写了一行 `client.submit(job)`，等了十秒却收到超时异常。现在有两种可能。

- 请求没有到达服务端，数据库里什么都没有。
- PostgreSQL 已经提交了任务，返回编号的响应在路上丢了。

客户端只看超时异常，分不清是哪种。要让两种情况都能安全恢复，调用方需要在**发请求之前**记下这次操作的标识。

## 1. 一次提交，四种标识

例子沿用升级报告。把调用方生成的键简写成 K17，服务端生成的任务编号简写成 R17，最终结果的发布编号简写成 P17。实际使用时可分别使用独立 UUID（通用唯一标识符）。

```mermaid
flowchart LR
    C["业务后端<br/>保存 K17 和提交内容"] -->|"首次或重试 POST /runs"| J["Java 控制服务<br/>识别调用方 local"]
    J -->|"按 local 和 K17 唯一受理"| R[("Run R17<br/>任务和发布结果")]
    C -->|"拿到 R17 后 GET 查询"| J
    A["Python 进程 A"] -->|"领取 R17"| J
    B["Python 进程 B"] -->|"显式接手 R17"| J
    R -->|"第一次授予执行权"| T1["尝试 1 / A"]
    R -->|"交接生效后"| T2["尝试 2 / B"]
    T2 -->|"有效上报经 Java 发布"| P["发布编号 P17<br/>报告乙和来源乙"]
```

| 发生的事 | 应该拿什么来处理 | 由谁生成 |
| --- | --- | --- |
| 提交响应丢了，连任务编号都没有 | 用原提交键 K17 和原内容重发 | 业务后端，在首次提交之前 |
| 客户端重连，想知道进度 | 按 Run ID 即 R17 查询 | 控制服务，受理时确定 |
| A、B 都在计算，谁有提交权 | 尝试号和私有凭据 grantId，另核验 Worker 身份 | 控制服务，每次授予执行权时 |
| B 没收到结果发布确认 | 原尝试重发同一份结果，核对 publicationId 即 P17 | 控制服务，首次发布时确定 |

**一个容易写错的重试循环**。如果把生成 K17 的代码写在循环体里，每轮都会得到不同的键。数据库会把每轮都当成新任务。若业务后端还要抵抗自身重启，就要在首次发送前把键和内容写进自己的持久化记录。

## 2. 从超时走回原任务

```mermaid
sequenceDiagram
    participant C as 业务后端
    participant J as Java 控制服务
    participant D as PostgreSQL
    C->>C: 保存提交键 K17 与输入
    C->>J: POST /runs，携带 K17
    J->>D: 写入 K17 与候选编号 R17
    D-->>J: 写入成功并提交
    J--xC: 202 携带 R17，客户端没有收到
    C->>J: 携带 K17 重发原内容
    J->>D: 尝试插入另一个候选编号
    D-->>J: 唯一键冲突，没有插入
    J->>D: 用新语句读取原编号和原始内容
    D-->>J: 返回 R17 和三个原始字段
    alt 三个字段相同
        J-->>C: 202，仍为 R17
        C->>J: GET /runs/R17
        J-->>C: 原任务的当前进度或最终结论
    else 复用同一键却改了内容
        J-->>C: 409，原任务不变
    end
```

如果第一次请求根本没有到达，重试就是第一次成功写入。两条路径对调用方都只留下一个可查编号。收到 202 只说明受理成功，报告是否生成还要查询。

## 3. 顺着代码看三个判断

1. [Runs.submit](../control/src/main/java/cloud/agentflow/Runs.java) 先核验调用身份，再读请求头。没有键时兼容旧客户端，空键或重复头返回 400。调用者不能通过请求体自报身份。
2. [唯一索引](../control/src/main/resources/run-submission.sql) 约束 `(caller_id, submission_key)`。同一个调用方可以用两个不同的键生成两份内容相同的报告。无键存为 NULL，旧任务也保留原状。
3. [RunStore.create](../control/src/main/java/cloud/agentflow/RunStore.java) 尝试插入。冲突时把原字段构造成 Java 的 `Submit` 记录，使用 `equals` 比较。键回答“是不是同一次意图”，内容比较防止调用方拿错键覆盖任务。

把 JSON 对象中的字段对调，不改变解析后的内容。把输入中的一个空格改成两个，字符串就不同。若将来新增影响执行的字段，例如模型版本，保存、回读、比较和测试必须一起更新。

这里有个实际踩过的坑。修复前，给 `input` 传一个孤立的 Unicode 代理码元 `\ud800`，第一次得到 202，再发同一份请求却得到 409。它无法按原值往返 UTF-8 存储。现在 [SubmissionText](../control/src/main/java/cloud/agentflow/SubmissionText.java) 会在写入前拒绝这种值、空字符和非字符串。合法的中文和 emoji 仍可原样往返。

## 4. 两个 Java 线程同时看到“还没有任务”

先想一个常见写法。两个线程都先查 K17，发现没有任务，再各自插入。如果数据库没有唯一约束，两次插入都能成功。给 Java 方法加 `synchronized` 可以让同一个实例的调用排队，但另一个 Java 进程不共享这把锁。

当前实现直接把竞争交给所有写入者共用的 PostgreSQL。下面是 [RunStore.create](../control/src/main/java/cloud/agentflow/RunStore.java) 中两条语句的骨架。问号由 Spring JDBC 依次绑定。

```sql
INSERT INTO af_run(id, caller_id, submission_key, agent, version, input)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (caller_id, submission_key) DO NOTHING
RETURNING id;

-- 只有上面的语句没有插入行，才继续执行
SELECT id, agent, version, input
FROM af_run
WHERE caller_id = ? AND submission_key = ?;
```

为什么第二条语句要单独执行？把同一提交的两个请求记为 T1、T2。它们是**两个受理事务**，此时 Python 还没开始执行。

```mermaid
sequenceDiagram
    participant T1 as 首次请求 T1
    participant D as PostgreSQL
    participant T2 as 重试请求 T2
    T1->>D: 插入 K17 和 R17，暂不提交
    T2->>D: 插入同一个 K17，候选编号 R18
    Note over D,T2: T2 开始语句时看不到 R17，唯一索引等待 T1
    alt T1 提交
        T1->>D: COMMIT
        D-->>T2: 键已占用，插入零行
        T2->>D: 下一条 SELECT 取得新快照
        D-->>T2: 读到 R17，比较原内容
    else T1 回滚
        T1->>D: ROLLBACK
        D-->>T2: 插入成功，返回 R18
        T2->>D: 提交 R18
    end
```

**唯一索引决定能不能写，语句快照决定能读到什么。** 在 Read Committed 下，T2 的插入可以因为 T1 提交而放弃，但同一条语句里的普通查询仍可能看不到 R17。下一条 SELECT 能使用新的快照。这里保持同一个短事务，不需要重开数据库连接。[PostgreSQL 17 的事务隔离说明](https://www.postgresql.org/docs/17/transaction-iso.html)

另一个选择是冲突时执行 `DO UPDATE`，即使原值不变也写一次来拿编号。这会引入本来可以避免的写入。当前设计接受重试路径多一次查询，换来不改写正在执行或已经结束的任务。[INSERT 与 RETURNING](https://www.postgresql.org/docs/17/sql-insert.html) · [唯一索引与 NULL](https://www.postgresql.org/docs/17/indexes-unique.html)

## 5. 动手复现一次

按[本机指南](../docs/run-tracking.md#一键验收)安装隔离数据库依赖。先在根目录运行下方第一条命令观察快照，再构建服务，运行完整的 HTTP 测试。

```powershell
node tools/experiments/submission-snapshot.mjs
mvn -B -ntp -f control/pom.xml package
node tools/control-test.mjs
```

| 看哪段测试 | 自己先预测什么 | 实际观察 |
| --- | --- | --- |
| [快照对照](../tools/experiments/submission-snapshot.mjs) | 同一条 SQL 能否既去重又总是读回编号 | 受控顺序下合并语句 5 次都返回空，分开后 5 次都返回 17。两组都只存一行 |
| [verifyConcurrency](../tools/submission-test.mjs) | 同一键同时传甲和乙，谁应得到 409 | 不预设胜者。按持久化的输入核对两份响应，只有一方拿到编号 |
| [verifyLifecycle](../tools/submission-test.mjs) | 已经失败的任务再提交能否变成排队中 | 仍是原失败。控制服务重启后，原编号、尝试数、行版本和查询内容也没变 |

实验在本机 PostgreSQL 17.12 上用三个连接控制等待顺序。观察者通过 `pg_blocking_pids` 看到等待才允许 T1 提交。这里验证的是一个可复现的边界条件，不能从五次结果推算线上故障率。完整的对照和样本见[实验记录](../docs/experiments/2026-12-21-submission-snapshot.md)。

再往外一层，[双进程测试](../tools/control-test.mjs)启动两个 Java 虚拟机（JVM），各自配置不同的密钥，指向同一逻辑调用方和同一数据库。测试在第一个进程等待写入时主动中止客户端请求，放行提交后再向第二个进程重试。第二个进程没有第一次请求的内存状态，仍能返回原编号。这也是为什么密钥只负责认证，稳定身份才参与索引。

## 6. 下次排查时先看哪一步

```mermaid
flowchart TD
    Q["没有拿到报告"] -->|"先查客户端记录"| Has{"已有 Run ID？"}
    Has -->|"有"| Read["GET 查询原任务"]
    Has -->|"没有"| Key{"首次请求保存了提交键和内容？"}
    Key -->|"没有"| Audit["先核对受理记录，避免盲目新建"]
    Key -->|"有"| Retry["用原键和原内容重发"]
    Retry -->|"202"| Read
    Retry -->|"409"| Conflict["核对业务请求与提交键是否配错"]
    Read -->|"等待或执行中"| Observe["观察原任务，不重新提交"]
    Read -->|"最终失败"| Inspect["查看失败原因，核对外部操作"]
    Read -->|"成功"| Result["核对有效尝试、报告和来源"]
```

<details>
<summary>有一道报告任务已经失败。把原输入换个提交键再发一次，会多一个 Run，还是只多一次 Attempt？</summary>

会多一个 Run。服务把新键视为有意创建另一项工作，原失败记录保留。若要给同一 Run 增加一次 Attempt，需要在它终结前走执行权交接。发邮件、扣费等外部操作还得由对应业务系统单独去重。

</details>
