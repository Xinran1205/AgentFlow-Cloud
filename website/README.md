# Keplith 官网

[英文首页](https://xinran1205.github.io/AgentFlow-Cloud/) · [简体中文](https://xinran1205.github.io/AgentFlow-Cloud/zh/) · [推理路由演示](https://xinran1205.github.io/AgentFlow-Cloud/#inference) · [中文入门指南](https://xinran1205.github.io/AgentFlow-Cloud/zh/docs/)

## 本机运行

在仓库根目录使用 Node.js 24（至少 24.15.0）和 npm。无需运行 Java、数据库、模型或 Worker。

```shell
npm ci --prefix website
npm run dev --prefix website
```

打开终端显示的本机地址。根路径为英文，`/zh/` 为简体中文。入门指南分别在 `/docs/` 和 `/zh/docs/`。

```shell
npm run check --prefix website
npm run build --prefix website
npm test --prefix website
npm run preview --prefix website
```

静态文件输出到 `website/dist/`。本地默认从根路径提供，GitHub Pages 使用仓库子路径。切勿把仓库根目录作为站点发布。

测试使用本机安装的 Chrome，在回环地址的 4336 端口启动独立的生产预览。可设置环境变量 `BROWSER_CHANNEL=msedge` 改用已安装的 Edge。无障碍扫描只覆盖部分可自动判定的规则。示例命令的实际验证步骤见[本机指南](../docs/run-tracking.md)。

## 公网发布

向 `main` 推送 `website/` 或[官网工作流](../.github/workflows/website.yml)的改动时，GitHub Actions 从 Pages 读取站点地址，用 Node.js 24 安装锁定依赖、检查类型、构建 Astro 并运行浏览器测试。全部通过后只发布 `website/dist/`。在[发布记录](https://github.com/Xinran1205/AgentFlow-Cloud/actions/workflows/website.yml)查看结果或手动运行主分支工作流。若新版本有问题，回退相应的官网改动再推送。

本机复现项目子路径时，在构建和测试前设置 `SITE_BASE_PATH=/AgentFlow-Cloud/`。也可在仓库根目录用 PowerShell 直接测试公网版本，地址末尾要保留斜杠。

```powershell
$env:PLAYWRIGHT_BASE_URL = 'https://xinran1205.github.io/AgentFlow-Cloud/'
try { npm test --prefix website } finally { Remove-Item Env:PLAYWRIGHT_BASE_URL }
```

发布后在未登录的浏览器中打开首页，切换语言并刷新，进入对应指南。直接访问[推理路由](https://xinran1205.github.io/AgentFlow-Cloud/zh/#inference)，切换负载后应能看到选择从 GPU 01 变为 GPU 02。核对线上部署来源与目标版本，避免把仓库检查通过当作网站已更新。

## 演示和资源

方块位置和颜色由[投影与波形](src/illustration/field.ts)生成，供动态画布和静态 SVG 共用。图例按同一份模拟数据计数。

首页用智能调度串联集群、资源分配与交付。所有推演在构建时用[相同的输入计算不同策略](src/illustration/decisions.ts)，浏览器只切换结果。没有生产遥测、模型调用或真实的策略变更。三个 API 示例使用示意名称，调用前应换成已注册的 Agent 名称和版本。

- [集群图](src/components/Fleet.astro)与状态数量共用[方块数据](src/illustration/fleet.ts)，每个方块表示一次任务。
- [执行顺序](src/components/Platform.astro)比较两次模型调用的顺序。向下滚动会展示考虑依赖后的结果，手选后优先保留选择。脚本不可用时可展开原生说明。
- [推理路由](src/components/Inference.astro)用排队和预填充时间之和估计首 Token 等待，忽略两条路径相同的开销。图中亮色表示选中或可复用的计算块。
- [运维策略](src/components/Intelligence.astro)使用一分钟的合成流量，每秒先排入索引，再排入对话。单次一秒，总并发八。按先来先服务与预留三个对话名额分别运行到队列清空。按各组请求从到达到获准执行的整秒数，取排序后第 ⌈0.95 × 样本数⌉ 项。回放展示两组的代价，不能作为线上改善数据。
- [交付追踪](src/components/Delivery.astro)使用可重跑的示例。详细的交接步骤与本机入口保留在入门指南。

字体来自 Fontsource 的 Geist 和 Geist Mono 变量字体包，随站分发[许可声明](public/geist-license.txt)。当前 SVGO 依赖树通过 npm overrides 固定 css-what 8.1.0，升级 Astro 时复核该覆盖是否仍需要。

导航与页脚由 [Shell](src/components/Shell.astro) 提供，品牌标志在 [keplith.svg](public/keplith.svg)。配色与字号见[基础样式](src/styles/base.css)和[视觉约束](../docs/design/website.md)。
