# AgentFlow Cloud 协作约定

使用简体中文，保留 API、命令与关键英文术语。先给判断，每轮聚焦一个问题。用户确定目标、范围与约束，AI 主导调研、推荐、实现和验证。重要选型给出依据、备选及代价。优先复用成熟能力。

## 接续与证据

1. 先读 [HANDOFF.md](HANDOFF.md)，运行 `git status -sb`，保护现有改动和未跟踪文件。用户说“继续”时从交接的下一步开始，不重做访谈。
2. 查看 `openspec list` 和 `openspec list --specs`。无全局命令时用[仓库工具](docs/workflow.md)。按[工程索引](docs/README.md)只读任务相关材料。
3. [产品范围](docs/product.md)说明目标，[现行规格](openspec/specs/)定义现行契约，[变更](openspec/changes/)描述拟议差异。实际行为看代码与测试。发现不一致先标明缺口，不能把讨论、方案、任务勾选或工具校验当成交付证据。
4. 阶段、决定、下一步变化时更新交接，只保留最新状态与指向原文的链接。开发上下文不依赖 `learning/`。仅教学、复习或维护学习资料时读取该目录。

## 按任务选工具

- 探索用 `$openspec-explore`。创建或调整正式变更用 `$openspec-propose`、`$openspec-update-change`。简单问答和小修无需额外流程。
- 明确要求实施时用 `$openspec-apply-change`。按可验证行为推进，检查正常路径、失败恢复和兼容性。验收或归档前用 `$agentflow-spec-review`。同步、归档分别用对应 OpenSpec Skill。官方生成的 Skills 不手改。
- 重要选型、失联、执行权或调度分层用 `$agentflow-architecture`。模型可能改变容量、并发或优先级时才用 `$agentflow-ai-control`，核对权限、信号时效、降级和人工覆盖。
- 容量、算法、故障注入与性能结论用 `$agentflow-experiment`。区分平台交付与业务达标、模拟与实测。真实集群、付费模型、破坏性实验先明确授权、预算及停止条件。凭据和用户数据不入库。
- 完成一段开发后用 `$agentflow-teach` 复盘。新机制的回忆题只写入[个人学习区](learning/README.md)，已有题就地精炼。个人笔记不能改变需求或发布范围。
- 官网先读[视觉方向](docs/design/website.md)和[参数](docs/design/website.tokens.json)，配合 `$frontend-design`。沿用已认可风格，原创滚动叙事。控制台优先核验结果、排障和可访问性，单独设计。界面审查用 `$web-design-guidelines`。

## 完成前

执行与改动匹配的[检查](docs/workflow.md#检查与维护)。说明修改范围、实际执行的验证、结果和未验证部分。无业务代码时不虚构运行情况。
