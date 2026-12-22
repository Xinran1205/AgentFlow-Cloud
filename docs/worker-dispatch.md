# Worker 领取与版本匹配

先按[运行跟踪指南](run-tracking.md)准备独立数据库和四把不同的密钥。以下变量由 Java 控制服务在启动时读取，每个身份只授权一个组合。

| Worker 身份 | 认证密钥 | 名称配置 | 版本配置 | 默认组合 |
| --- | --- | --- | --- | --- |
| A | `AF_WORKER_A_KEY` | `AF_WORKER_A_AGENT` | `AF_WORKER_A_VERSION` | `fixed/1` |
| B | `AF_WORKER_B_KEY` | `AF_WORKER_B_AGENT` | `AF_WORKER_B_VERSION` | `fixed/1` |

[Access](../control/src/main/java/cloud/agentflow/Access.java) 根据 Bearer 凭据确定范围。名称和版本分别精确比较，大小写、前导零都有意义。业务凭据领取返回 403。请求头自报版本无效，JSON 多余字段返回 400。示例 Python 只会执行 `fixed/1`，调整服务端授权前要确认实际部署的入口也支持该版本。

原按编号命令继续可用。首次领取传 `expectedAttempt=0`，接手运行中的任务还需当前尝试号和独立的 `X-Handoff-Key`。两条路径遇到版本错配都会返回 409，不交出输入或凭据。首次拒绝仍是 `waiting/0`，交接拒绝后仍有效的原尝试可继续上报。旧版曾让 A 领走 `fixed/2` 再报 `unsupported_agent_version`，已发生的终态不会被迁移脚本改写。

## 自动领取接口

`POST /worker/claim` 在 Java 服务上直接消费一项任务。用以下命令演示时单独准备一条测试任务。命中后请保存返回对象并上报结果，避免遗留运行中的任务。正常使用时由下文的 Python 进程完成这两步。

```powershell
$headers = @{ Authorization = "Bearer $env:AF_WORKER_KEY" }
$api = 'http://127.0.0.1:8080/worker'
$response = Invoke-WebRequest -Method Post -Uri "$api/claim" -Headers $headers -ContentType 'application/json' -Body '{}'
if ($response.StatusCode -eq 200) {
    $grant = $response.Content | ConvertFrom-Json
    $report = @{ attempt = $grant.attempt; grantId = $grant.grantId
                 result = @{ body = '本机演示'; sources = @('fixture') } } | ConvertTo-Json -Depth 4
    Invoke-RestMethod -Method Post -Uri "$api/runs/$($grant.id)/complete" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $report
}
```

200 返回 `id、attempt、grantId、agent、version、input`，只供获权者使用。启用[执行租约](attempt-leases.md)时还返回租期和到期时间，固定样例先完成续约再执行。204 响应体为空，表示本次没有可领取的记录。检查时仍可能有错版、运行中或暂时被锁的记录。自动领取不会接手运行中的任务。

[升级脚本](../control/src/main/resources/worker-dispatch.sql)为新行记录插入语句开始时间，历史行保留 NULL 并优先按 UUID 排序。其余按时间再按 UUID 排序。等待索引只收录 `waiting/0`。行锁冲突会跳过该行，不承诺严格先到先服务。

## 启动空闲 Worker

先备份并按[升级与回退](run-tracking.md#升级与回退)更新控制服务。检查身份配置后，在单独的终端给进程注入对应的 `AF_WORKER_KEY`，无需交接密钥。使用独立数据库，进程会领取其中任何符合条件的等待任务。

```powershell
python worker/fixed_worker.py --poll --pause
```

1. 暂无匹配任务时，每次收到 204 后等 0.5 秒再查。此时从调用端按[手动调用](run-tracking.md#手动调用)连续提交两项 `fixed/1`，保存各自编号。
2. 看到第一行 `execute` 时分别查询。第一项应为 `running/1`，第二项为 `waiting/0`。按回车放行，确认先出现 `succeeded` 和发布编号，再出现第二次 `execute`。再次回车后两项都能取回报告。
3. 演示结束，等最后一份收据出现且没有新工作时用 Ctrl+C 停止。去掉 `--pause` 即正常轮询。每个进程同时执行一项，同一密钥启动多个进程不受全局槽位限制。

```mermaid
sequenceDiagram
    participant W as Python 样例
    participant J as Java 控制服务
    participant C as 业务调用方
    W->>J: 空闲时领取
    J-->>W: 204 空响应
    C->>J: 分别提交两项任务
    W->>J: 等半秒后再领
    J-->>W: 200 第一项授权
    W->>W: 执行入口暂停
    C->>J: 查询第二项
    J-->>C: 等待中，零尝试
    W->>J: 放行并上报第一项
    J-->>W: 返回成功收据
    W->>J: 再次领取
    J-->>W: 200 第二项授权
```

回退前先停止轮询，按编号核对所有在途任务并[处置限时授权](attempt-leases.md#配置与升级)，保留新增列和索引。旧版服务缺少版本保护，恢复按编号领取时只派发人工确认兼容的任务。

## 断连后怎样核对

执行中可[查询当前尝试心跳](attempt-heartbeats.md)，核对最近联系时间。即使信号过时也不能直接断定旧进程已停止。

| 现象 | 核对动作 |
| --- | --- |
| 403 或按编号领取 409 | 确认密钥角色、服务端名称与版本、当前状态和尝试号。不要通过改请求头声明新版本 |
| 轮询长期 204 | 按提交端保存的编号查询，核对等待版本和执行者。本轮没有全局积压查询或等待原因诊断 |
| 领取响应丢失或无效 | 进程非零退出。用提交端记录核对候选编号、状态和当前尝试。没有获权响应时 Worker 可能不知道具体编号，禁止猜一个编号执行 |
| 上报响应丢失 | 先按执行日志中的编号查询状态、结果和发布编号。终态已存在时不要重新执行 |

如仍为 `running`，先确认旧进程已停止，并核实业务可安全重跑。仅在本机固定样例中，可按[手动交接](run-tracking.md#手动调用)持当前尝试号显式接手。自动领取不会回收旧尝试，平台尚不能证明外部副作用没有发生。

## 本机验收记录

2026-12-21 在 Windows x64 按[一键验收](run-tracking.md#一键验收)执行。Java 21 控制服务、Python 固定样例与临时 PostgreSQL 17.12 均为本机进程。以下取一次完整运行，使用合成输入。[领取测试](../tools/dispatch-test.mjs)检查 HTTP、查询结果和尝试表，[轮询测试](../tools/polling-test.mjs)用回环代理观测请求，并在上游返回成功后模拟下游断连。

| 条件与预期 | 实际观测 |
| --- | --- |
| 旧库两次启动，历史行始终优先 | 历史受理时间仍为 NULL，索引存在。两个历史编号按升序领取后才领到新项，旧成功收据不变 |
| 拒绝不匹配的身份或请求 | 业务密钥 403，伪造 JSON 字段 400，名称、大小写或版本不符 409。错领没有输入或授权，仍为零尝试。持密钥的错版接手也被拒绝，原尝试可完成 |
| 队首不匹配，跳过正在执行及终态 | 只返回匹配项的输入与授权。空队列及剩余无可领项时均为 204 空体 |
| 两个请求竞争一项，只授予一次 | 先用表锁阻塞，第三个连接确认两个会话均已等待。放行后自动与自动为 204、200，自动与按编号为 200、409。每组只有一次尝试，原编号可取回胜者结果 |
| 锁住匹配首项，第二项仍可用 | 第二项先完成，此时再取为 204，首项零尝试。解锁后首项可完成 |
| 在临时库拒绝新增尝试，任务应回滚 | 500，状态为 waiting，执行者为空，零尝试。撤去测试约束后正常领取 |
| 进程先启动，首项暂停时不能预取 | 首两次空查间隔 532 毫秒。暂停 650 毫秒未发新请求，第二项 waiting/0。放行后按顺序完成两项并恢复轮询 |
| 未确认领取时禁止执行 | 403、授权响应被切断、200 内容被替换成 JSON null，三者均退出码 1，零次进入执行入口。后两者库中为 running/1，自动领取 204，显式接手后由 B 完成第 2 次尝试 |
| 上报成功后断开响应，禁止继续拉取 | 仅执行一次，进程退出码 1。原编号已成功，下一项仍为零尝试 |

[测试入口](../tools/control-test.mjs)还回归带键重试、原有按编号路径、显式交接和终态保护。轮询测试中的 Python 子进程有 20 秒上限，退出时关闭代理并等待进程回收。本轮结束后核对未遗留测试服务、Worker 或临时实例目录。并发胜者可以变化，计时只用于检查空闲等待。未验证集群、吞吐、自动失联恢复或真实模型质量。
