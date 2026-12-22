# Proposal

## Why

[执行租约](../../../docs/attempt-leases.md)已经能拦住过期写入，但领取响应丢失或 Worker 退出后，任务仍可能一直停在 running。调用方需要用原编号等到一次安全的恢复，或得到可以据此核对外部操作的失败原因。

## What Changes

- 增加默认关闭的恢复策略。新 Run 受理时确定总截止时间、租期、可信的可重跑声明和尝试上限。历史任务、未启用时受理的任务和幂等重发保留原约定。
- 仅当服务端明确登记为可安全重跑的只读版本失去租约，且仍有时间和次数，才把原 Run 放回等待队列。下一个兼容 Worker 从头执行，使用新尝试号和凭据。心跳过时和业务失败均不触发自动重跑。
- 即使没有 Worker 轮询也要处理到期。无法安全重跑、次数耗尽、超过总期限时发布可区分的平台失败，保留原尝试记录。平台失败不能被旧执行者当作自己的收据重放。
- **BREAKING** 仅对启用恢复策略后新受理的 Run，等待状态可能已有历史尝试，零次领取也可能失败。显式交接受同一预算约束，过期任务可能已被回收。接入前升级控制服务、Worker 和读取端。
- 保留固定样例，不引入容量准入、真实 Agent、检查点续跑、外部副作用补偿或进程强杀。

## Capabilities

### New Capabilities

- `run-recovery` — 在原编号上按受理时的安全声明、次数和期限恢复失联工作或发布失败。

### Modified Capabilities

无。当前没有已同步的现行规格。对照[运行跟踪](../track-agent-run/specs/run-tracking/spec.md)、[幂等受理](../deduplicate-run-submissions/specs/run-submission/spec.md)、[领取](../claim-compatible-runs/specs/worker-dispatch/spec.md)、[心跳](../observe-attempt-heartbeats/specs/attempt-heartbeat/spec.md)和[租约](../enforce-attempt-leases/specs/attempt-lease/spec.md)验证默认行为。

## Impact

涉及 PostgreSQL 状态约束与索引、Java 控制服务的受理、领取、写入和定时恢复、Python 固定样例及本机验收工具。继续使用现有数据库与 HTTP 入口。重复执行可能消耗两次资源，外部效果仍需业务方核对。
