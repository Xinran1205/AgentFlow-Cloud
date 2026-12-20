# AgentFlow Cloud

面向已有 Agent 团队的自托管分布式执行平台。开发者提交长任务后可以断开客户端，再用原编号查询进度、定位等待并核对最终结果。

**当前为设计仓库。** 首版优先可靠执行与运行诊断。已确定 Java 控制服务、Python Worker 与 PostgreSQL 的技术方向。尚无可部署的业务服务或性能实测。

## 阅读入口

| 目标 | 入口 |
| --- | --- |
| 继续开发或交接 | [协作规则](AGENTS.md) → [当前状态与下一步](HANDOFF.md) |
| 核对产品、架构与证据 | [工程文档索引](docs/README.md) |
| 查看行为约定 | [现行规格](openspec/specs/) · [进行中的变更](openspec/changes/) |
| 个人学习 | [从功能图和架构图开始](learning/README.md) |

## 仓库检查

在仓库根目录使用 Node.js 24 和 npm。无需启动数据库、容器或模型。

```shell
npm ci --prefix tools/quality --ignore-scripts
npm run check --prefix tools/quality
```

检查覆盖 OpenSpec 结构、Markdown 格式、本地链接和文档依赖边界。行为验收与性能结论需要独立证据。详见[工程指南](docs/workflow.md)。
