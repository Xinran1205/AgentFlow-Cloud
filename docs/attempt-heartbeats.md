# 按任务编号核对心跳

[运行指南](run-tracking.md)中的 `running` 表示已授予执行权。对同一个编号单独查询心跳，可以看到当前尝试最近一次联系控制服务的时间。业务入口可以暂停而心跳继续。心跳不会续约、回收或触发重新执行。

## 升级与回退

先按[原升级步骤](run-tracking.md#升级与回退)备份数据库并暂停写入，升级控制服务，再升级 Worker。启动时在等待索引之后执行[心跳脚本](../control/src/main/resources/attempt-heartbeat.sql)，为尝试表增加可空的 `last_heartbeat_at`。老数据和新授权都从 NULL 开始。默认无期限时旧 Worker 仍可上报结果。启用过[执行租约](attempt-leases.md#配置与升级)时先按租约指南处理在途任务。回退时先停用新版心跳发送端，再恢复旧服务，保留新增列。旧服务不能提供心跳查询。

## 业务查询

在持有业务密钥的 PowerShell 终端中，用[提交时](run-tracking.md#手动调用)保存的 `$run.id` 查询。

```powershell
$api = 'http://127.0.0.1:8080'
$headers = @{ Authorization = "Bearer $env:AF_CLIENT_KEY" }
Invoke-RestMethod -Uri "$api/runs/$($run.id)/heartbeat" -Headers $headers
```

`GET /runs/{id}/heartbeat` 返回任务编号 `id`、当前尝试号 `attempt`、状态 `status`、最近心跳 `lastHeartbeatAt`、数据库观察时间 `observedAt` 和窗口秒数 `windowSeconds`。时间使用 UTC。Worker 凭据查询返回 403，业务方查询不存在的编号返回 404。与普通查询对照时，先核对尝试号，防止两次查询之间发生交接。

| status | 判断条件 | 核对方法 |
| --- | --- | --- |
| inactive | 等待中或已有终态 | 心跳时间为空，用原查询看结果或排队状态 |
| unobserved | 执行中，当前尝试从未上报 | 检查授权响应是否送达、Worker 版本和网络。经过再久也不会凭空变为 stale |
| recent | 有上报，年龄小于窗口 | 只说明最近收到联系，具体业务步骤未知 |
| stale | 有上报，年龄达到或超过窗口 | 保留原时间，先核对进程和网络。同一有效尝试再次上报可恢复 recent |

服务端 `AF_HEARTBEAT_WINDOW_SECONDS` 默认 20，必须为正整数。窗口只影响读时判断。原查询和结果收据不包含观察时间，重放时内容保持稳定。

## Worker 上报

`POST /worker/runs/{id}/heartbeat` 使用领取时同一 Worker 的 Bearer 密钥，JSON 只传该次授权的 `attempt` 与 `grantId`。下例在[手动领取演示](worker-dispatch.md#自动领取接口)获得 `$grant` 后、提交结果之前运行。不要打印密钥或完整的授权对象。

```powershell
$workerHeaders = @{ Authorization = "Bearer $env:AF_WORKER_KEY" }
$beat = @{ attempt = $grant.attempt; grantId = $grant.grantId } | ConvertTo-Json
$url = "http://127.0.0.1:8080/worker/runs/$($grant.id)/heartbeat"
(Invoke-WebRequest -Uri $url -Method Post -Headers $workerHeaders -ContentType 'application/json' -Body $beat).StatusCode
```

| HTTP | 含义 |
| --- | --- |
| 204 空体 | 服务端已记录当前尝试的心跳 |
| 400 | 缺失或非法字段，包括自行指定时间 |
| 403 | 业务身份、错误 Worker 或借用其他任务的授权 |
| 409 | 能核对到历史授权，当前尝试已切换、任务已终结或[租约](attempt-leases.md)已到期 |

[事务实现](../control/src/main/java/cloud/agentflow/RunStore.java)先核对历史授权，再对同一 Run 加行锁并核对当前尝试。只有通过后才按数据库时钟写对应尝试。交接后新尝试从空时间开始，旧心跳留在历史记录里。

## 并发验收

2026-12-21，在本机临时 PostgreSQL 17.12 上运行[心跳契约测试](../tools/heartbeat-test.mjs)。用第三方事务先锁住同一条 Run，再按顺序发起两条 HTTP 请求。独立观察连接确认两条 SQL 均受阻后释放行锁。每个顺序各验证一次。

| 放行顺序 | 预期与实际观测 |
| --- | --- |
| A 心跳先于 B 接手 | 204，A 历史记录有时间，B 初始无心跳 |
| B 接手先于 A 心跳 | A 收到 409，A、B 均未写心跳 |
| A 心跳先于发布 | 204，历史时间保留，当前查询为 inactive |
| 发布先于 A 心跳 | 409，历史时间为空，当前查询为 inactive |

两种发布顺序都重放相同结果，返回原收据。拒绝迟到心跳时，Run 和尝试记录的行版本均未变化。

## 本机观察步骤

准备一个独立数据库，按[本机指南](run-tracking.md#手动调用)启动服务，另开 Worker 终端，仅注入 `AF_WORKER_KEY`。以下命令二选一。轮询会消费匹配的等待任务，按编号方式需将占位符替换为实际编号。

```powershell
python worker/fixed_worker.py --poll --pause
python worker/fixed_worker.py '<Run-ID>' --pause
```

1. 使用 `fixed/1` 提交测试任务。按编号方式先提交再启动。看到 `execute` 后暂不按回车，在调用端重复查询心跳。默认每次上报后等待 5 秒，执行暂停期间仍可看到时间前移。
2. 按回车放行。完成后查询心跳应为 inactive，原查询可取回报告。轮询模式会继续领取，空闲时可以 Ctrl+C 退出。
3. 另用一条可安全重复的测试任务，在收到心跳后中止执行进程。经过默认 20 秒窗口后应看到 stale，原查询仍为 running。先确认进程已停止，再按[交接指南](run-tracking.md#手动调用)显式接手。

`--heartbeat-interval` 接受正整数秒，演示时建议小于服务端窗口并留出网络余量。单次心跳连接超时设为 1 秒。通信故障记录错误类型并在下一周期重试，403 或 409 停止该次尝试的心跳。执行入口退出时通知线程停止并有界等待。结果发布仍由控制服务独立核验，缺少心跳不会自行剥夺提交权。

```mermaid
sequenceDiagram
    participant P as Python 业务入口
    participant H as 心跳线程
    participant J as Java 控制服务
    participant C as 查询方
    P->>J: 领取
    J-->>P: 返回授权
    P->>H: 校验通过后启动
    P->>P: 暂停等待回车
    H->>J: 以当前尝试上报
    J-->>H: 204
    H--xJ: 模拟心跳超时
    C->>J: 窗口到期后查询
    J-->>C: stale，原尝试仍有效
    H->>J: 通信恢复，继续上报
    J-->>H: 204
    C->>J: 再查
    J-->>C: recent，仍是同一尝试
    P->>H: 执行返回，停止心跳
    P->>J: 提交结果
    J-->>P: 发布收据
```

## 故障与兼容性实测

2026-12-21，Windows x64，Java 21.0.11、Python 3.14.9、临时 PostgreSQL 17.12。按[一键验收](run-tracking.md#一键验收)执行，分别以 Node.js 24.15.0、24.22.3 作为驱动，最后两次完整运行均以 0 退出。每次运行使用新库与合成输入，不连接外部模型。以下为各场景的功能断言，不能推算线上可用率或恢复时限。

| 条件与预期 | 观察结果 |
| --- | --- |
| 升级前有历史收据，重启两次不应伪造联系 | 原记录逐字段一致，心跳仍为 NULL。新库按原编号查询心跳不会改变 Run 或 Attempt 的行版本 |
| 默认 20 秒窗口边界 | [固定时间单测](../control/src/test/java/cloud/agentflow/HeartbeatViewTest.java)在到期前 1 微秒为 recent，恰好到期和晚 1 微秒均为 stale。另测无记录与非运行中任务 |
| 授权响应被切断或替换为无效数据 | 零执行、零心跳。断连后等待超过测试窗口仍为 unobserved，原尝试可显式交接 |
| 轮询进程先启动，首项暂停 | 心跳时间前移，第二项仍 waiting/0。第二项开始后，首项停止发心跳，最终各执行一次 |
| 暂停按编号执行，只让心跳请求超时 | 代理观察到连接超时关闭。recent → stale → recent，原时间在断连时保持不变。恢复后原尝试只进入一次执行入口，能正常发布 |
| 停止暂停中的 Python 进程 | 最近时间不再前移，状态为 stale。任务仍 running/1，其他自动请求返回 204，显式接手后 B 完成 |
| B 接手时 A 还在运行 | A 收到心跳 409，随后超过一个测试间隔没有再发心跳。B 首次上报前为 unobserved。放行 A 后提交结果仍为 409，B 可发布 |
| 心跳已入库，重启 Java 服务 | 第 2 次尝试与最近时间不变，持原凭据仍可完成。既有幂等提交、交接、轮询和终态重放用例通过 |

[轮询测试](../tools/polling-test.mjs)用回环代理选择性中断请求，Python 进程与 Java 控制服务实际运行。该组用独立 schema，发送间隔 1 秒、窗口 2 秒，进程上限 20 秒。模拟的网络故障只涉及本机连接，未覆盖整机断电或跨机分区。

**测试进程异常与清理。** 加固前曾有两次测试进程中途退出，后一次捕获到 Windows 退出码 `-1073740791`。未确定根因。已核对实例目录和进程并停库清理。[临时库工具](../tools/temporary-postgres.mjs)现在由父进程持有数据库生命周期，HTTP 测试在子进程执行，上限 180 秒。额外用已连接临时库的子进程主动退出 37 验证父进程报告失败并回收本次实例。最终核对测试进程与临时实例目录均为零。该措施只覆盖父进程仍能正常清理的情况。
