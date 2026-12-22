# Proposal

## Why

[心跳实验](../../../docs/attempt-heartbeats.md#故障与兼容性实测)中，网络中断和进程退出都会让心跳过时，当前授权则一直有效。若授权响应丢失，连第一次心跳都不会出现。平台维护者需要一条独立的时间边界，能按原编号核对某次执行权是否仍允许写入，即使尚未有新进程接手。

## What Changes

- 由服务端显式开启限时授权，默认保持原行为。按编号、自动领取和显式接手在授予时记录本次期限，历史授权不追溯生效。
- 增加按编号查询租约和 Worker 主动续约的独立接口。仅在当前授权仍有效时允许续约、写心跳和首次发布。普通心跳不会延长租约。
- Python 固定样例在确认限时授权后续约，收到明确失权信号后停止本次续约和心跳。结果已发布但收据丢失时，保留按原授权重放相同内容的能力。
- **BREAKING** 在显式启用的环境中，新授权会到期。升级并确认所有领取进程支持新协议后才能打开此模式。到期后仍可核对并显式交接，原任务不自动重新排队。
- 不增加自动重派、总截止时间、容量策略或外部副作用去重。本机租期与续约间隔能否适应真实负载尚未验证。

## Capabilities

### New Capabilities

- `attempt-lease` — 按执行尝试授予、查看、延长并强制执行写入期限。

### Modified Capabilities

无。当前没有已同步的现行规格。兼容性按[运行跟踪](../track-agent-run/specs/run-tracking/spec.md)、[自动领取](../claim-compatible-runs/specs/worker-dispatch/spec.md)和[心跳](../observe-attempt-heartbeats/specs/attempt-heartbeat/spec.md)的已有行为验证。

## Impact

涉及 Java 授权和结果发布事务、PostgreSQL 尝试记录、Python 固定样例、本机故障测试及升级说明。保留原 Run 查询和最终收据的字段。
