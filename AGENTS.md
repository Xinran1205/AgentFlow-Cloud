# AgentFlow Cloud 协作约定

使用简体中文，保留 API、命令与关键英文术语。先给判断，每轮聚焦一个问题。用户确定目标、范围与约束，AI 主导调研、推荐、实现和验证。重要选型给出依据、备选及代价。优先复用成熟能力。

## 接续与证据

1. 先读 [HANDOFF.md](HANDOFF.md) 并运行 `git status -sb`，保护已有修改和未跟踪文件。「继续」优先接续当前对话，无上下文时按交接定位，不重开技术访谈。讲解或评审不自动启动实施。
2. 查看 `openspec list` 和 `openspec list --specs`。没有全局命令时用[仓库工具](docs/workflow.md#查看当前状态)。按[工程索引](docs/README.md)只取相关材料。
3. [产品范围](docs/product.md)确定目标，[现行规格](openspec/specs/)定义契约，[变更](openspec/changes/)描述拟议差异。实际行为核对代码和测试。发现不一致标明缺口，讨论、勾选和结构检查不能证明已交付。
4. 阶段、决定或下一步变化时更新交接，只保留最新状态和原文链接。工程开发不依赖 `learning/`。仅讲解、复盘或维护案例时按需读取。

## 按任务选工具

- 探索用 `$openspec-explore`，创建或调整正式变更用 `$openspec-propose`、`$openspec-update-change`。明确要求实施变更时用 `$openspec-apply-change`。简单问答与小修直接处理。
- 验收或归档前用 `$agentflow-spec-review`，核对正常路径、失败恢复与兼容性。同步用 `$openspec-sync-specs`，归档用 `$openspec-archive-change`。官方生成的 Skills 不手改。
- 重要选型、失联、执行权和调度分层用 `$agentflow-architecture`。模型可改变容量、并发或优先级时加用 `$agentflow-ai-control`。
- 容量、算法、故障注入和性能结论用 `$agentflow-experiment`。真实集群、付费模型和破坏性实验先明确授权、预算及停止条件。凭据和用户数据不入库。
- 开发收尾和技术讲解用 `$agentflow-teach`。本仓库只维护[工程案例](learning/README.md)。个人课程、笔记和复习由 Codex「学习」项目维护，不改变工程需求或发布范围。
- 官网先读[视觉方向](docs/design/website.md)和[参数](docs/design/website.tokens.json)，配合 `$frontend-design`。沿用已认可风格，原创滚动叙事。控制台优先核验结果、排障和可访问性，单独设计。界面审查用 `$web-design-guidelines`。

## 完成前

执行与改动匹配的[检查](docs/workflow.md#检查与维护)。说明修改范围、实际执行的验证、结果和未验证部分。
