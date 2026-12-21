# Proposal

## Why

当前 Python Worker 需要人工传入 Run ID，控制服务授予执行权后才由 Worker 判断版本。2026-12-21 本机复现中，只支持 `fixed/1` 的 Worker A 领取 `fixed/2`，任务从等待变成最终失败 `unsupported_agent_version`，消耗了一次尝试。

## What Changes

- 让空闲样例 Worker 无需预知编号即可拉取一条匹配名称和版本的等待任务，拿到执行权后沿用原有上报接口。
- **BREAKING** 现有按编号首次领取和显式接手也必须匹配服务端允许的版本。不匹配的请求不再取得输入和凭据，不新增尝试。支持的名称与版本保持原行为。
- 保留按编号演示，新增自动轮询模式。一次处理一个任务，空队列延迟再查。版本不匹配的 Run 等待合适 Worker。
- 不自动重派、撤权或判定超时，不引入租约、全局容量控制、模型调用、严格先来先服务或跨机部署。

## Capabilities

### New Capabilities

- `worker-dispatch` — 按服务端允许的 Agent 名称与版本匹配并互斥领取任务。

### Modified Capabilities

## Impact

影响 Java 授权、领取事务、等待队列索引和样例 Worker 启动方式。复用现有 PostgreSQL 和 HTTP 测试环境。假设本机可信部署为每个进程提供正确身份和对应入口。自动领取的互斥性、空闲行为和显式交接兼容性待实测。
