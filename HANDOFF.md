# AgentFlow Cloud 项目交接

2026-12-22 · **本机固定样例已验收，尚未接入真实 Agent。** [产品范围](docs/product.md)和[技术选型](docs/architecture.md)已确认，既定范围内可成批推进。可靠执行与等待诊断优先，主动推理调度待独立实验。

## 当前基线

五项变更已实施，尚未同步规格或归档。当前无现行规格。[核对 OpenSpec 进度](docs/workflow.md#查看当前状态)。

- [运行跟踪与幂等受理](docs/run-tracking.md#本机验收记录)覆盖断线重查、显式交接、终态重放、双 JVM 重试与旧库升级。另有[提交快照实验](docs/experiments/2026-12-21-submission-snapshot.md)。
- [按版本领取](docs/worker-dispatch.md#本机验收记录)覆盖并发竞争与轮询断连。
- [当前尝试心跳](docs/attempt-heartbeats.md#故障与兼容性实测)只记录联系，过时不收回执行权。
- [执行租约](docs/attempt-leases.md#本机验收记录)默认关闭。已验证锁等待跨期拒写、原收据重放、Worker 失权退出和旧库兼容。Node.js 测试子进程异常退出曾复现，根因未明，见验收记录。

## 下一步

[失联恢复](openspec/changes/recover-expired-runs/proposal.md)已提案，尚未实施。下一次收到实施指令后按[任务清单](openspec/changes/recover-expired-runs/tasks.md)推进。重点核对[恢复条件和兼容性](openspec/changes/recover-expired-runs/design.md)，包括 waiting/1、零次领取超时、锁后总期限和平台失败收据。当前运行代码仍仅支持显式交接。容量准入另行界定。
