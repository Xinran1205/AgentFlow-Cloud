# AgentFlow Cloud

面向已有 Agent 团队的自托管分布式执行平台。目标是让开发者提交长任务后可以断开客户端，再用原编号查询进度、定位等待并核对最终结果。

**已有可运行的本机样例。** Java 控制服务、Python Worker 与 PostgreSQL 支持带键重试、断线重查、[按版本自动领取](docs/worker-dispatch.md)、[按尝试查询心跳](docs/attempt-heartbeats.md)、[可选执行租约](docs/attempt-leases.md)、显式交接和唯一终态。样例使用固定返回值。自动重派、业务阶段诊断和真实 Agent 接入仍待实现。

按[运行跟踪本机指南](docs/run-tracking.md)构建服务、运行隔离契约测试或手动调用。测试在 Windows x64 上使用临时 PostgreSQL，无需容器或模型密钥。

## 阅读入口

| 目标 | 入口 |
| --- | --- |
| 继续开发或交接 | [协作规则](AGENTS.md) → [当前状态与下一步](HANDOFF.md) |
| 核对产品、架构与证据 | [工程文档索引](docs/README.md) |
| 查看行为约定 | [现行规格](openspec/specs/) · [进行中的变更](openspec/changes/) |
| 工程案例 | [沿一份报告查收据、并发领取、心跳与交接](learning/README.md) |

## 仓库检查

在仓库根目录使用 Node.js 24 和 npm。无需启动数据库、容器或模型。

```shell
npm ci --prefix tools/quality --ignore-scripts
npm run check --prefix tools/quality
```

检查覆盖 OpenSpec 结构、Markdown 格式、本地链接、Skill 入口和文档依赖边界。行为验收与性能结论需要独立证据。详见[工程指南](docs/workflow.md)。
