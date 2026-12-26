> 层：需求 · 状态：记录 · 核对：2026-12-21 · 覆盖：与 third-part/spin-cockpit-harness-main（上游 v0.4.0 快照）的仓库级对比：品牌工程 / 执行引擎 / 插件 / 分析 / IM 与 UI

# 仓库对照 · 本仓（Semi Harness）vs 上游快照（spin-cockpit-harness-main）

## 0. 基线

- 对比对象：`third-part/spin-cockpit-harness-main` —— 上游 **spin-cockpit-harness v0.4.0** 快照
- 本仓：已改名 **Semi Harness v0.4.1**
- 规模：**共享文件 296 个有变更**；**本仓独有 535 项**
  - `electron/` 87 vs 46 · 组件 87 vs 75 · 测试 170 vs 51

---

## 1. 品牌、工程与发布体系

- 改名 Cockpit Harness → Semi Harness，安装/数据目录与图标整套重做。
- 新增 `agents/` 规则路由、`ci/`、`npm run gate`、`ship`、`release:tag`、dev 隔离预览与 `verify:*` 门禁；`docs:pull/push` 文档库；Landing 站点与 plugin-public 发布/校验。
- 新增可观测性：Sentry / Loki / OTel、同意门、脱敏、日志包导出、插件遥测桥；自动更新器（含华为根 CA）。
- 打包链重做：Windows 直出、sidecar 构建校验、asar/包内容/冒烟校验、渲染层移出 asar。

## 2. 执行引擎与会话

- 内置 **pi agent 取代 dsh**；新增 pi-rpc / pi-run / pi-providers / pi-model-setup / model-catalog / model-preflight、acp-pool / acp-warm、stdio-guard、goal-loop、run-claim / run-prep。
- 新增对话/线程模型、远程主机探测与只读远程项目、Git URL 克隆、hosts 统计、会话自愈。
- **CHAT**：知识库引用图/悬停预览、输入框粘贴图片、产物卡/图片内嵌灯箱、YmfigChatChart、文件链接解析、插件标准卡片与动作、流式与预览体验修复、运行中每秒计时、切项目会话跟随、预览只开右栏（PreviewDock）。
- 未提交增量：`NativeDeckCraft.tsx`、`deck-open.ts`、`plugins/semi-insight/`。

## 3. 插件与内置能力

- 新插件宿主：manifest 校验、市场/离线目录与远端索引、plugin-public 打包规范、chat-card、iframe 隔离、插件面板。
- 内置插件：algocraft（算法库/DECTS/图表草稿）、analysiscraft（从 Algocraft 拆出的日志分析）、atepilot-phx、atepilot-smt8（WeKnora 专属知识库）、semi-knowledge、vnccraft（合并两版 VNC，含拾取/铺满）、projects/scenes；另有 `@testpilot` 知识/向量 MCP 桥。
- 相对地，快照中的 **analytics / notes / pptx / stdf / zhulong / deskdive / agentdesktop** 插件、**飞书 IM**、**TUI / rust crate**、**WADE 流程**与 `ymfig.py` **未并入本仓**（部分能力以 analysiscraft / chartkit 等形式重做）。

## 4. 分析与图表

- 内嵌 **DuckDB 列式引擎** + Rust `analysisd` sidecar：聚合下推、分页/筛选/排序/搜索下推、大表分析。
- STDF / 宽表流式解码与列窗口浏览（内存与耗时大幅下降）、SpreadGrid 统一撤销栈、SheetTable / DataTable 编辑能力。
- 公共 `src/chartkit` 图库、RecipeChart / ChartKitSurface、ChartKit 引擎与图表规格/写回/截图、harness-kit 组件包。

## 5. 机器人、IM、账号与 UI

- **BOT**：工具扩展 + MCP、微信/WeLink 窄通道、审批档、群聊路由、工作区交接、Routine / 邮件 / GitHub / Linear / VNC / 远程桌面。
- **IM**：WeLink 网关/协议/会话存储/文件/卡片/二维码配对；新增 Keycloak/IDaaS 登录（auth-gate、codeagent-auth、头像）、ASR 语音输入。
- **UI**：设计系统 token 与 `verify:scale/design`、rail / compact / topbar 三套外壳、右栏 dock、统一右键/⋯ 菜单、主题化图表色板与窗口控件、快捷键单一来源、首次启动选风格。

---

## 附：修改点明细（上一轮未展开的部分）

### 1. 业务模块（新增或重写）

- **需求管理**：RR → IR → SR → US 四层、追溯矩阵、验收/状态闸门、按项目裁掉中间层（`electron/requirements`、`src/components/Requirements.tsx`、`src/selectors/tasks.mjs`）。
- **人物画像 / 记忆 / 助手 / 会议**：`electron/persona`、`electron/memory`、`electron/assistant.mjs`（小龙）、`meeting.mjs`、MeetingPane、`reports/{timeline,weekly}`、SettingsProposal、Guide。
- **知识 / Wiki / 检索**：LLM Wiki 与 Wiki 站点、publish-wiki、wiki-mcp-bridge、引用解析（`src/lib/knowledge-citations.mjs`）、SAG2 Rust 内核（sagd / sag-decision / harness-cli 及 fixtures 调整）、Zhulong / ZhulongOverlay。
- **场景与办公室**：carrier-scene / warroom-scene（航母、发射指挥）、OfficeInspector、SceneConfigPanel、SceneGallery / SceneWorkspace，场景与实况舞台重做。
- **审批与群聊**：ApprovalDock + `bot/approval`；无人值守按拒绝收尾、审批档可见；BOT 的 active / group / items / look / mail / routine / skills / templates / tidy / workspace / worktree / peer-note / quiet / reasoning 全面改造；群聊 @ 选择器、回合轨、逐成员停止、回答复制/引用。

### 2. 执行、工具与安全

- **MCP / 工具面**：新增 browser-mcp-bridge、browser-tools、deck-mcp-bridge、harness-mcp-bridge、vector-mcp-bridge、knowledge-mcp-bridge、semi-knowledge-bridge、mcp-bridge；工具参数与格式统一（browser-tool-args、tool-format、tool-family）。
- **Agent 循环**：agent-commands、agent-loop、prompt-shape、agent-cli、chat-stream、thread-patch，以及 `/` 快捷命令（`src/lib/slash-commands`）。
- **密钥与安全**：secret-store 用本地 AES-256-GCM `secret.key` 替代系统钥匙串；redact、preview-permissions、plugin-html-rewrite、隐私门禁；登录体系 auth-gate / keycloak-auth / codeagent-auth。
- **纯函数库 + 单测**：`src/lib/` 下 chat-prep / row / scroll / search / transcript / usage / visible、composer-history、env-keys、inline-preview、preview-file / edit-script、plugin-market / url、layout-collapse、settings-sync、thread-scope、vad / wav 等。

### 3. 终端、预览、文件与 UI

- **终端 / 预览**：TerminalPanel、TerminalQuickCommands、PreviewDock、PreviewSurface、PreviewTunnel（远程预览）、RemoteExplorer / RemotePreviewSurface、PdfViewer、CodeEditor、FileHoverPreview、InlinePreview、DataGridView。
- **文件能力**：file-kinds、doc-preview、xlsx-html（表格转 HTML）、FileVisual、FileChip、files-rel。
- **界面细节**：CommandPalette、UndoBar、ConfirmHost、CollapsedPane、Splitter、Tabs、ListContextMenu / RowMenu / contextMenuModel、AccountAvatar、ConsentGate、RenderErrorBoundary、StylePick / StyleSidebars、WorkbenchSidebar、ProjectHome / ProjectAddDialog、ImQuickSetup、PiModelSetupDialog、useChartHeight。
- **主题与国际化**：design-system.css / styles.css / focus.css / stack.css / zcode-dock.css 统一 token；13 套主题、i18n 报告脚本、audit-ui-scale / audit-chartkit-css。
- **图表数据**：analytics-duckdb.mjs、chart-spec / write / shot、ChartOverview、图表缩略图/截图/样例表、ChartKitSurface 与 `src/chartkit` 全量图库。

### 4. 打包、站点与工程

- site/landing 独立站点、docs-library pull/push、release:tag、plugin-public / runtime、pack-plugin / plugin-export、DeckCraft / GridCraft CLI+Web 插件模板与构建脚本。
- after-pack、asar-syntax-check、check-asar-imports、build-win / dist-win-slim、smoke-packaged、install-native-deps、Windows 签名与图标重做。
- 文档大规模重写：`docs/DESIGN-SYSTEM.md`、ARCH-*（新增 40+ 篇，含 chartkit / algocraft / conversation / ddat-auth / pptx / deckcraft 等）、`agents/`、`ci/`、`intent/`、`evals/`、codehub-ci.yml、hooks、MR 合入说明校验。
- 未提交改动：DeckCraft 原生面板（NativeDeckCraft.tsx）、pi 工具 deck-open.ts、per-thread deck token + 自动在右栏打开 deck、插件面板 payload 传递；`plugins/semi-insight/` 方案与原型；以及 ui-telemetry、transcript、i18n、styles 的配套修改。

### 5. 反向差异（快照有、本仓删除/未并入）

- 飞书 IM（feishu*.mjs、pairing / pair-tunnel）、agent-session、agent-command-runtime、tui-api + cockpit-harness-tui、wiki-curate、Divina 校准。
- 插件 analytics / notes / pptx / stdf / zhulong / deskdive / agentdesktop（本仓以 analysiscraft、algocraft、semi-knowledge 等形态重做）。
- 前端 Analytics / Knowledge / Notes / NotesEditor / PluginWorkbench / ZChatSidebar / ComposerModelPicker / ComposerPlusMenu / ShellTopNav / shell / Hogwarts3D、WADE 流程（`.wade.yml`、verify-wade）、ymfig.py，以及 macOS 安装/签名脚本（install-mac、dev-signing、dist:mac）。
