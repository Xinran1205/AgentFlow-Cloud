# AgentFlow Cloud 项目交接

2026-12-21 · **运行跟踪、幂等受理、按版本领取已通过本机验收。当前尝试心跳处于提案阶段。** 未同步规格或归档。

## 当前基线

- 已确定[首版范围方向](docs/product.md)与[技术选型](docs/architecture.md)。可靠执行和等待诊断优先，主动推理调度待独立实验。无需重新选 A/B/C 或重开技术访谈。
- 已实施 [track-agent-run](openspec/changes/track-agent-run/proposal.md)、[deduplicate-run-submissions](openspec/changes/deduplicate-run-submissions/proposal.md) 和 [claim-compatible-runs](openspec/changes/claim-compatible-runs/proposal.md)。当前无现行规格。任务进度用 [OpenSpec 命令](docs/workflow.md#查看当前状态)核对。
- [本机指南与验收记录](docs/run-tracking.md)覆盖两个 JVM 的带键重试、客户端中止、旧库升级、双 Python Worker 显式交接、终态重放和 Java 重启。使用固定输出和临时 PostgreSQL，未接真实 Agent 或自动恢复。[提交快照实验](docs/experiments/2026-12-21-submission-snapshot.md)可独立复现。运行时测试与仓库检查分开执行。

## 下一步

用户委托 AI 成批完成既定范围内的技术工作。开发中同步沉淀 Markdown 实现思路、Mermaid 架构与流程图、代码入口、可复现实验和边界。教学复盘遵循[协作约定](AGENTS.md)，无需用户逐项参与。

[并发与断连实测](docs/worker-dispatch.md#本机验收记录)发现授权已提交时，进程可能一次也没进入执行入口。收到实施指令后，使用 `openspec-apply-change observe-attempt-heartbeats` 按[任务清单](openspec/changes/observe-attempt-heartbeats/tasks.md)实施[当前尝试心跳](openspec/changes/observe-attempt-heartbeats/proposal.md)。心跳仅作最近联系证据，保持显式交接。租约、自动重派和容量准入另行界定。
