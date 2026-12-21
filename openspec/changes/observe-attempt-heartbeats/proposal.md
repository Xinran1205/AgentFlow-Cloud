# Proposal

## Why

[领取断连实测](../../../docs/worker-dispatch.md#本机验收记录)中，控制服务已经授予第 1 次执行权，Python 却没有进入执行入口。此时和进程仍在写报告时查询到的都是 `running`。持有任务编号的业务开发者需要知道，当前尝试是否曾主动联系平台，最后一次联系在何时。

## What Changes

- 提供按 Run 编号单独读取当前尝试心跳的入口，保留现有查询和收据。区分无运行中尝试、尚未收到心跳、最近收到心跳和心跳已超过观察窗口。
- 只接受持有效尝试凭据的 Worker 上报。使用服务端时间，切换执行者时不能继承前一尝试的信号。
- 让 Python 固定样例在获得可验证的授权后独立于业务入口定期上报。用本机多进程验证暂停、断连、交接与控制服务重启。
- 心跳仅用于观察。不延长或撤销执行权，不自动重派，不判断业务进度，不引入租约、控制台或外部监控系统。观察窗口是否适合真实部署尚未验证。

## Capabilities

### New Capabilities

- `attempt-heartbeat` — 查询当前尝试的最近联系证据，隔离失效尝试和未确认授权。

### Modified Capabilities

无。沿用[运行跟踪](../track-agent-run/specs/run-tracking/spec.md)和[按版本领取](../claim-compatible-runs/specs/worker-dispatch/spec.md)中的授权和发布边界。

## Impact

涉及 Java 路由及鉴权、PostgreSQL 尝试记录、Python 样例、HTTP 契约测试和本机指南。新接口独立于原有读写路径。旧 Worker 可继续提交结果，缺少心跳时只说明没有收到信号。
