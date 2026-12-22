# 运行跟踪本机指南

[运行跟踪](../openspec/changes/track-agent-run/proposal.md)与[幂等受理](../openspec/changes/deduplicate-run-submissions/proposal.md)的本机实现。单个可信调用方和两个 Worker 身份使用独立密钥。Python 只运行固定样例。本轮不含真实 Agent、自动重派、结果清理或控制台。

## 一键验收

Windows x64，在仓库根目录使用 Java 21、Maven、Node.js 24、npm 和 Python 3.10+。下面的依赖只供测试使用。Python Worker 使用标准库。

```powershell
npm install --prefix .local/pg-proof --ignore-scripts --no-audit --no-fund @embedded-postgres/windows-x64@17.12.0-beta.19 pg@8.23.1
mvn -B -ntp -f control/pom.xml package
node tools/control-test.mjs
```

[契约测试](../tools/control-test.mjs)自动初始化临时 PostgreSQL 17，启动真实 Java 进程和 Python 样例，通过回环 HTTP 请求验收，退出时清理服务和本轮数据。Maven 打包本身不运行这套测试。

## 升级与回退

控制服务启动时依次执行[原建表脚本](../control/src/main/resources/schema.sql)、[提交键升级脚本](../control/src/main/resources/run-submission.sql)、[等待索引脚本](../control/src/main/resources/worker-dispatch.sql)、[心跳脚本](../control/src/main/resources/attempt-heartbeat.sql)和[租约脚本](../control/src/main/resources/attempt-lease.sql)。首次升级前备份数据库，暂停写入并停掉旧服务，用表所有者或具备相应建表、改表、建索引权限的账号启动新版。启动失败时先处理权限或脚本错误，不要继续接受请求。历史 Run 归入唯一逻辑调用方 `local`，提交键为 NULL，不能用新键找回旧任务。原编号、尝试和收据仍有效。

先核对[租约升级和回退限制](attempt-leases.md#配置与升级)，再核对[Worker 版本配置与轮询命令](worker-dispatch.md)和[心跳升级与回退](attempt-heartbeats.md#升级与回退)。下文的按编号演示请单独运行，避免其他轮询进程先领走任务。

回退前停用所有带键提交，避免旧版本忽略请求头导致重复创建。保留新增列与索引，旧客户端仍可无键使用。再次升级后先用既有键和内容核对编号，再恢复带键流量。不要混用新旧版本接收带键提交。

## 手动调用

手动保留数据时，使用独立的空 PostgreSQL 数据库。通过环境变量提供 `AF_DB_URL`（形如 `jdbc:postgresql://127.0.0.1:5432/agentflow`）、`AF_DB_USER` 和 `AF_DB_PASSWORD`。服务启动时使用[初始化脚本](../control/src/main/resources/schema.sql)建表，账号需有建表权限。

在本机生成四个独立的随机密钥，每个至少 24 个可见 ASCII 字符。将 `AF_CLIENT_KEY`、`AF_WORKER_A_KEY`、`AF_WORKER_B_KEY` 和 `AF_HANDOFF_KEY` 提供给控制服务，执行 `java -jar control/target/control.jar`。默认只监听 `127.0.0.1:8080`。业务调用方只拿调用密钥，普通 Worker 只拿对应的 Worker 密钥，均无需数据库凭据。

调用端在 PowerShell 中执行下列请求，保存返回的编号。这里演示旧客户端不带提交键的行为，每次 POST 都会新建 Run。

```powershell
$api = 'http://127.0.0.1:8080'
$headers = @{Authorization = "Bearer $env:AF_CLIENT_KEY"}
$body = @{agent = 'fixed'; version = '1'; input = 'demo'} | ConvertTo-Json
$run = Invoke-RestMethod -Method Post -Uri "$api/runs" -Headers $headers -ContentType 'application/json' -Body $body
$run.id
Invoke-RestMethod -Uri "$api/runs/$($run.id)" -Headers $headers
```

保存编号后可以关闭调用端。另一个终端将 Worker A 的密钥作为 `AF_WORKER_KEY` 注入，将下方的占位符替换为保存的编号。

```powershell
python worker/fixed_worker.py '<Run-ID>' --pause
```

Worker 输出 `execute` 后暂停。重新打开调用端，恢复调用密钥，用以下命令反复查同一编号。按回车放行 Worker，再执行同一查询。

```powershell
$id = '<Run-ID>'
Invoke-RestMethod -Uri "http://127.0.0.1:8080/runs/$id" -Headers @{Authorization = "Bearer $env:AF_CLIENT_KEY"}
```

依次可见 `waiting`、`running` 和 `succeeded`。首次领取的结果是报告甲和来源 `fixture-1`。查询不会触发执行。

## 提交响应丢失时找回编号

在首次发送前保存一份请求内容和一个新键。以下 PowerShell 例子把两者保存在当前会话，主动丢弃第一次响应。业务后端若需要跨进程重试，应把这两个值持久保存，重启后读取原值。

```powershell
$api = 'http://127.0.0.1:8080'
$key = [guid]::NewGuid().ToString()
$body = @{agent = 'fixed'; version = '1'; input = 'demo'} | ConvertTo-Json
$headers = @{Authorization = "Bearer $env:AF_CLIENT_KEY"; 'Idempotency-Key' = $key}
$null = Invoke-RestMethod -Method Post -Uri "$api/runs" -Headers $headers -ContentType 'application/json' -Body $body
$recovered = Invoke-RestMethod -Method Post -Uri "$api/runs" -Headers $headers -ContentType 'application/json' -Body $body
Invoke-RestMethod -Uri "$api/runs/$($recovered.id)" -Headers @{Authorization = $headers.Authorization}
```

| 调用方意图 | 请求 | 结果 |
| --- | --- | --- |
| 找回已受理工作 | 同一逻辑调用方、同一键、同一内容 | 202，原编号。任务即便已结束也不会重新排队 |
| 更改内容 | 同一键，改变 agent、version 或 input | 409，保留原工作，先核对业务请求 |
| 有意再做一次 | 换新键或省略键 | 202，新编号 |
| 键格式不合法 | 显式空键、过长、非法字符、多个同名头 | 400，不创建任务 |

头名不区分大小写。键值区分大小写，只允许 1 到 128 个 ASCII 字母、数字、点、下划线和短横线。三个字段按 JSON 解析后的字符串比较，字段顺序不影响结果，输入中的空格会保留。不得把凭据或业务内容当作键。保证只在记录保留期间生效。首次没带键且未拿到编号时，事后补键无法找回原任务。

## 执行权和终态

| HTTP 入口 | 输入 | 成功响应 |
| --- | --- | --- |
| `POST /runs` | 调用方提交非空字符串 agent、version、input，可带 Idempotency-Key 头 | 202，返回 id |
| `GET /runs/{id}` | 调用方提供原编号 | 200，返回状态、尝试号、Worker、发布编号、结果或失败原因 |
| `POST /worker/runs/{id}/claim` | Worker 提交 expectedAttempt，首次为 0，接手时为原尝试号并加 X-Handoff-Key | 200，返回递增的 attempt、私有 grantId 和执行输入 |
| `POST /worker/runs/{id}/complete` | 同一 Worker 提交 attempt、grantId 和 result 或 failure，二选一 | 200，返回和查询一致的收据 |

所有请求使用各自的 `Authorization: Bearer <密钥>`。结果包含非空 body 和非空字符串数组 sources。失败使用非空原因字符串。输入格式错误返回 400，凭据不匹配返回 403，查询未知编号返回 404，交接或提交冲突返回 409。授权凭证不得写入 URL、任务输入或日志。

默认无期限模式下，手动交接时保持 A 暂停，让 B 以自己的 `AF_WORKER_KEY` 和额外的 `AF_HANDOFF_KEY` 运行 `python worker/fixed_worker.py <Run-ID> --after 1 --pause`。放行 A 应收到 409，此时查询为 B 执行中。再放行 B 才能取回报告乙和来源 `fixture-2`。交接密钥仅供可信操作者在本机演示使用。

启用[执行租约](attempt-leases.md)后，过期尝试的首次提交返回 409。交接后暂停中的旧样例也可能在放行前因失权退出。

成功和失败都分配唯一的 publicationId。原尝试重发完全相同的内容会取回原收据，换内容或失效尝试上报均被拒绝。一个可见结论不能保证外部邮件、计费等副作用只发生一次。样例不调用外部工具，内容正确性仍需独立核对。

## 本机验收记录

2026-12-21，Windows x64，Java 21.0.11，Spring Boot 3.5.14，PostgreSQL 17.12，Python 3.14.9，Node.js 24.15.0。按上述契约测试执行。并发部分由测试连接先锁定目标行，再从不同 HTTP 连接按顺序发起请求。独立观察连接确认两个写事务都已阻塞后才释放锁。下表按单次完整运行计。

| 条件 | 预期 | 实际观测 |
| --- | --- | --- |
| 相同版本两项独立任务，关闭连接后交替查询 | R1 执行中、R2 等待，查询不创建尝试 | 两个编号不同，五次重查状态匹配。尝试数分别为 1 和 0，Python 执行入口仅一次 |
| 发布后重启控制服务，保留数据库 | 仍能取回原结论 | 按原编号重查，整份返回与重启前相同 |
| B 接手后 A 抢先返回 | A 失败，B 仍持权 | 409，B 第 2 次尝试执行中，结果和发布编号为空 |
| 交接先排队，A 成功提交后排队 | 交接胜出 | 200 和 409。仍为 B 执行中，随后可发布报告乙 |
| A 成功提交先排队，交接后排队 | 成功提交胜出 | 200 和 409。仍为 A 第 1 次尝试成功，正文和来源均为甲 |
| 两个 Python 进程按 A 领取、B 接手、A 先返回的顺序运行 | A 被拒绝，B 能正常完成 | A 收到 409。B 完成前暂无结果，完成后只取回报告乙和来源 fixture-2 |
| B 成功，丢弃首次响应后重发，A 迟报失败，B 又改来源或正文 | 重发取回原收据，冲突拒绝 | 同内容 200，冲突 409。每次重查结果一致，数据库行版本未变 |
| A 最终失败，重复失败，再上报成功或改失败原因 | 原因不变，不能取回成功结果 | 同内容 200，冲突 409。原因为“输出缺少来源”，结果为空，数据库行版本未变 |

重发由测试调用方模拟丢弃响应。并发和重放请求通过真实 HTTP 发出，未模拟整机宕机或网络分区。这里的重启只涉及 Java 控制服务。无吞吐、恢复时间或真实模型质量结论。

### 幂等受理实测

同一环境下执行[提交测试](../tools/submission-test.mjs)，由上述契约测试统一启动。每次使用临时数据库，合成请求，不使用付费模型。以下是 2026-12-21 的本机功能验证，每行独立判断，不累计为性能样本。

| 场景 | 预期 | 观测 |
| --- | --- | --- |
| 旧表预置一次成功与一次尝试，连续启动两次 | 保留历史记录 | 逐字段一致，原编号仍可读取报告和来源，键为 NULL |
| 旧版与新版都对键一顺序提交两次、键二并发提交四次 | 新版每键一行 | 旧版 2 + 4 行，新版 1 + 1 行 |
| 任务已领取、已成功或已失败，Java 重启前后再提交 | 不改已有记录 | 三种状态原编号、收据、尝试数与 Run 行版本均不变 |
| 四个同内容请求同时首次受理 | 只创建一次 | 观察到 4 个插入会话受阻，放行后 4 个 202，编号相同 |
| 两个不同内容同时争用同一键 | 只有一方成功 | 观察到 2 个会话受阻，放行后一个 202 和一个 409，胜方内容未改变 |
| 预先写入同键但暂不提交，分别提交或回滚 | 只返回持久化编号 | 两组都观察到等待，提交组读回原编号，回滚组接受等待方的新编号 |
| 服务写入受阻时中止客户端请求 | 已提交的工作仍可找回 | 客户端收到 AbortError，放行后观察到一条 Run，再提交返回相同编号 |

并发、事务提交与回滚、断线共五组，合计增加五条 Run。两组并发提交分别经过两个本机 JVM，它们使用不同密钥映射到同一逻辑调用方。断线组从一个进程提交，在另一个进程重试。测试通过独立连接查询 `pg_blocking_pids` 确认等待。表锁只用于让多个请求同时到达写入点，业务受理依靠唯一索引。未在生产环境施加锁或模拟跨机故障。

额外检查了请求格式。数字和布尔值不能代替字符串，含 NUL 或孤立 Unicode 代理码元的输入返回 400，不占用键。中文与 emoji 可重发。测试还覆盖空键、重复头、大小写、1 和 128 字符边界、越权请求、无键客户端、不同键及同键不同内容。
