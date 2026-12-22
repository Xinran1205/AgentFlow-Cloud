# 执行租约与显式恢复

[运行跟踪](run-tracking.md)的 Run 仍用原编号查询。单独查租约判断当前尝试能否写入，查[心跳](attempt-heartbeats.md)了解最近联系。即使刚收到心跳，租约也可能已经到期。

## 配置与升级

控制服务读取 `AF_ATTEMPT_LEASE_SECONDS`，默认 0，按正整数秒开启，负值会阻止启动。按编号领取、自动领取和显式接手都在授予时确定本次租期。无期限授权保持原字段，限时授权额外返回 `leaseSeconds` 和 UTC 的 `expiresAt`。

1. 按[升级步骤](run-tracking.md#升级与回退)备份、暂停写入，保持开关关闭，升级所有控制服务和 Worker。[迁移脚本](../control/src/main/resources/attempt-lease.sql)在心跳脚本后增加成对可空的列，旧记录不回填。先核对无期限流程，再在隔离库启用。
2. 重启和配置变化只影响此后授予的尝试。回退时先关闭新租约，用仍支持租约的版本处理所有在途限时尝试，包括已到期的 running。核对下面的查询不再返回记录后才可回退到旧服务，保留新增列。旧服务无法拦截过期写入。

```sql
SELECT r.id, r.attempt, a.expires_at
FROM af_run r JOIN af_attempt a ON a.run_id=r.id AND a.attempt=r.attempt
WHERE r.state='running' AND a.lease_seconds IS NOT NULL;
```

## 查询和续约

业务方沿用[手动调用](run-tracking.md#手动调用)的变量。Worker 凭据读取返回 403，业务方查询未知编号返回 404。

```powershell
Invoke-RestMethod -Uri "$api/runs/$($run.id)/lease" -Headers $headers
Invoke-RestMethod -Uri "$api/runs/$($run.id)/heartbeat" -Headers $headers
```

按 `id` 和 `attempt` 对照两次查询。租约的 `observedAt` 来自数据库。等待和终态为 `inactive`，无期限运行中为 `unbounded`，这两类的 `expiresAt` 均为空。有限授权在到期前为 `active`，达到期限即为 `expired`。领取响应丢失也会到期，此时心跳可一直为 `unobserved`。Run 保持 running，不自动重派。先核对旧执行者和外部操作，再按[显式交接](run-tracking.md#执行权和终态)接手。

Worker 调用 `POST /worker/runs/{id}/renew`，携带自己的 Bearer 密钥，JSON 只传授权中的 `attempt` 和 `grantId`。200 返回 `id`、`attempt`、`expiresAt`。续约不刷新心跳，心跳不延长期限。自报时间或租期返回 400，错误身份、跨任务凭据返回 403。无期限、已交接、已到期或终态续约返回 409。

[控制服务](../control/src/main/java/cloud/agentflow/RunStore.java)先核对历史授权，再锁定对应 Run，在下一条语句读取期限和数据库时间。续约用这一时刻加本次存储的租期，响应丢失后在有效期内重试，仍按本次裁定时间计算，不累加剩余租期。到期后拒绝续约、心跳和首次发布，返回 409。已发布的成功或失败仍可凭原授权和相同内容取回原收据，改内容返回 409。

## 运行固定样例

在为服务注入数据库和密钥的终端启用 20 秒租期。另开业务终端提交任务，按上文查询。

```powershell
$env:AF_ATTEMPT_LEASE_SECONDS = '20'
java -jar control/target/control.jar
```

在已配置 `AF_WORKER_KEY` 的终端任选一种方式启动。将占位符替换为实际编号。暂停超过 20 秒，观察同次尝试的到期时间前移，再按回车提交。

```powershell
python worker/fixed_worker.py '<Run-ID>' --pause
python worker/fixed_worker.py --poll --pause
```

```mermaid
flowchart TD
    G["按编号或轮询领取"] --> L{"有限租期？"}
    L -->|否| E["启动心跳并进入固定样例"]
    L -->|是| R{"首次续约确认有效？"}
    R -->|否| X["停止发送，非零退出，核对原编号"]
    R -->|是| M["启动独立续约线程"]
    M --> E
    M -->|失权或预算耗尽| X
    E -->|限时授权收到拒绝| X
    E -->|正常返回| C["停止发送线程，核对预算并提交"]
    C -->|收据有效且为轮询模式| G
```

[固定样例](../worker/fixed_worker.py)每隔租期的三分之一发起续约，最多一个在途。以请求发出时的本机单调时间加租期作为保守界限，确认来得太晚就停。首次确认失败不执行，后续通信超时只在上次确认的预算内间隔重试。失权时暂停中的样例也会退出。服务端独立复核，假设数据库时钟稳定。这个机制无法强制停止外部操作。

## 本机验收记录

按[一键验收](run-tracking.md#一键验收)复现。Windows 回环 HTTP，Java 21、PostgreSQL 17、Python 固定样例。隔离库最多 10 个连接，不接模型或真实 Agent。每轮各场景一次，断言失败或超时即停止，回收测试进程和临时库。只验证协议，不估计吞吐或恢复时限。

[升级测试](../tools/submission-test.mjs)与[租约测试](../tools/lease-test.mjs)覆盖旧库、空库与重复启动，默认关闭 → 20 秒 → 关闭 → 3 秒。原无期限记录保持无期限，20 秒授权在关闭后仍按 20 秒续约。查询四态、授权隔离、丢弃授权与续约响应、重复续约和交接均经 HTTP 核对。[固定时刻](../control/src/test/java/cloud/agentflow/LeaseViewTest.java)核对到期前后 1 微秒和恰好到期。

- 反例是按请求到达时间判定。测试连接先锁 Run，独立连接用 `pg_blocking_pids` 确认续约、心跳、首次成功和首次失败四个请求全部阻塞。首轮此时还剩 2.875316 秒，按数据库时钟等到到期才放锁。四个请求均返回 409，Run 和 Attempt 行版本不变，仍能显式交接。
- 对照组在有效期内先续约，再发心跳，越过旧期限仍能成功发布。另两组先发布成功或失败，排在其后的续约均返回 409。过期后原内容可重放，换结论返回 409，换身份返回 403，行版本与收据不变。

[Worker 测试](../tools/lease-worker-test.mjs)通过[回环代理](../tools/worker-relay.mjs)注入故障。采用 3 秒租期，心跳间隔 1 秒，单个样例进程上限 20 秒。

| 条件 | 实测行为 |
| --- | --- |
| 领取断连，或首次续约断连、409、尝试号错误、返回旧期限 | 均非零退出，零执行、零心跳，无预取。领取响应丢失后租约仍到期 |
| 按编号暂停，单次续约超时 | 上次确认仍有剩余时间，重试成功。跨越最初期限后放行，执行一次并成功发布 |
| 轮询暂停，跨越最初期限 | 保持续约，放行后发布。另一组改为 B 显式接手，A 收到 409 后自行退出，B 成功发布 |
| 持续续约超时或明确拒绝 | 无需按回车，旧进程自行退出，心跳与续约停止，未提交、未再领取 |
| 终止 Worker，关闭新租期并重启控制服务 | 原心跳、期限与行版本保留，过期仍为原尝试，自动领取返回 204，显式交接成功 |
| 默认关闭 | [原轮询回归](../tools/polling-test.mjs)中代理未收到续约请求 |

2026-12-22，Java 21.0.11、Python 3.14.9、临时 PostgreSQL 17.12。首轮服务验证和接入 Worker 后的完整回归均在 Node.js 24.15.0 下通过。加测旧期限响应后一次复跑在旧库检查后异常退出，Windows 退出码 `3221226505`，与[历史故障](attempt-heartbeats.md#故障与兼容性实测)相同。根因未明。最终代码在 Node.js 24.22.3 下整套契约测试通过，含旧期限响应、原有心跳、双 JVM 提交与交接竞争。异常退出和最终复跑后均核对到临时实例目录及相关测试进程为零。
