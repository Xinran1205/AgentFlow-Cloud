# 工程指南

## 查看当前状态

在根目录按 [README](../README.md) 安装工具。本地依赖用锁文件固定，仓库检查无需 Docker、Kubernetes 或模型密钥。使用 Codex 时从仓库根目录打开项目，项目指令见 [AGENTS.md](../AGENTS.md)。

```powershell
npm run openspec --prefix tools/quality -- --version
npm run openspec --prefix tools/quality -- list
npm run openspec --prefix tools/quality -- list --specs
```

查看单个变更时，把 `npm run openspec --prefix tools/quality -- status --change <id>` 中的 `<id>` 换成列表中的变更名。上述 npm 入口无需全局安装。若项目 Skills 需要直接调用 `openspec`，可在当前 PowerShell 会话执行以下命令，优先使用锁文件对应版本。

```powershell
$env:Path = "$(Resolve-Path 'tools/quality/node_modules/.bin');$env:Path"
openspec --version
```

## 怎样读 OpenSpec

[现行规格](../openspec/specs/)记录当前行为约定。[进行中变更](../openspec/changes/)按变更名分目录，依次读取以下材料。

| 文件 | 回答的问题 |
| --- | --- |
| `proposal.md` | 谁遇到了什么问题，本次范围到哪里？ |
| `specs/<capability>/spec.md` | 外部可观察的行为有什么变化？ |
| `design.md` | 为什么这样设计，哪些风险由项目承担？ |
| `tasks.md` | 哪些实现和检查仍未完成？ |

`status` 显示的是规划工件进度，`list` 显示任务进度。交付结论还要核对实现和验证证据。归档通常会同步规格，单独同步会提前改变现行描述。

## 检查与维护

- 修改运行跟踪服务或 Worker 后，按[本机指南](run-tracking.md#一键验收)执行 Maven 单元测试、打包和 HTTP 契约测试，覆盖[并发领取和轮询断连](worker-dispatch.md#本机验收记录)、[心跳超时与恢复](attempt-heartbeats.md)及[执行租约](attempt-leases.md)。本机测试独立于下方文档和规格检查，尚未接入 CI。
- 本地和 CI 共用 `npm run check --prefix tools/quality`。单跑可选 `check:spec`、`check:docs`、`check:links`。最后一项检查本地链接、图片、标题锚点和 `AGENTS.md` 中的 `$技能名` 是否对应本地 Skill。交接、工程文档与 OpenSpec 不得依赖工程案例目录。
- [Markdown 范围](../.markdownlint-cli2.jsonc)跳过历史归档、第三方与 CLI 生成的 Skills。文档归属见[工程索引](README.md#维护规则)。
- 发生结构错误先核实工作目录和 CLI 版本，再检查 `openspec doctor`、`openspec status --change <id>` 与 `openspec validate <id> --strict`。更新前先看 `openspec update --dry-run`。自定义工具规则留在 `.agents/skills/agentflow-*/`，入口由 [AGENTS.md](../AGENTS.md) 管理。
- 提交前检查 `git status -sb` 和 `git diff --check`。新文件需单独核对。凭据、模型私有输入、集群配置和原始追踪不入库，参见[忽略清单](../.gitignore)。

设计技能来源为 [Anthropic frontend-design](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design) 与 [Vercel web-design-guidelines](https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/web-design-guidelines)。
