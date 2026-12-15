# Cockpit Harness

[![build](https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml/badge.svg)](https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml)
[![release](https://img.shields.io/github/v/release/spin-ai/spin-cockpit-harness?include_prereleases&label=release)](https://github.com/spin-ai/spin-cockpit-harness/releases)
[![wiki](https://img.shields.io/badge/wiki-GitHub%20Wiki-blue)](https://github.com/spin-ai/spin-cockpit-harness/wiki)
[![docs](https://img.shields.io/badge/docs-GitHub%20Pages-blue)](https://spin-ai.github.io/spin-cockpit-harness/)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![status](https://img.shields.io/badge/status-alpha-orange)

Cockpit Harness · **多智能体工作台 / Super Agent / LLM Wiki**：Chat 说一句话 → 纯聊天走内置 pi RPC，派活走 dsh ACP 或终端 pty → 在真实项目里执行 → 看板看状态 → 确认后进 TODO LIST；Mission 编排、场景舞台、可审核知识库与四层记忆共用同一套本地数据。
Electron 桌面应用，本地 SQLite；仓库名 `spin-cockpit-harness`。

在线文档（GitHub Pages）：<https://spin-ai.github.io/spin-cockpit-harness/>

> **当前版本：`v0.4.0`（公开 Alpha）**
> Alpha 阶段数据库结构、IPC 与 UI 仍可能变化；升级前请备份本地数据。

## 下载

构建产物在 [GitHub Releases](https://github.com/spin-ai/spin-cockpit-harness/releases)：

| 平台 | 产物 |
|---|---|
| macOS（Apple Silicon / arm64） | `Cockpit.Harness-<version>-arm64.dmg` |
| Windows（x64） | `Cockpit.Harness.Setup.<version>.exe` |
| Linux（x86_64） | `Cockpit.Harness-<version>.AppImage` |

- 发行版内置 **pi 运行时**（`Contents/Resources/pi`，约 14MB）：纯聊天开箱即用，不需要机器上装 pi 或 Node。
- `dsh`（任务 / Mission 的 ACP 执行引擎）不再内置：装 `dsh` 或在 `设置 → 执行 → dsh 可执行文件` 指路径；也可手动 `npm run bundle:dsh` 放进 `resources/dsh`。
- 未做代码签名/公证：macOS 可能被 Gatekeeper 拦截，Windows 可能触发 SmartScreen；Linux AppImage 需 `chmod +x`。
- 校验和见 Release 的 `SHA256SUMS.txt`。

## 运行

```sh
npm install
npm run dev                 # Vite + Electron
npm run docs:dev            # 文档站（GitHub Pages 同款，http://localhost:5198）
# 或
npm run build && npm start
npm run dist                # macOS dmg → release/，并自动同步到 /Applications（SKIP_LOCAL_INSTALL=1 可跳过）
npm run install:mac         # 只把最新构建装到本机（--open 装完顺手启动）
npm run bundle:pi          # 把 @earendil-works/pi-coding-agent 的 RPC 运行时放进 resources/pi（dist* 会自动跑）
npm run dist:mac:slim      # 瘦身版：不带内置 pi（用系统 PATH 的 pi / dsh）→ release-slim/
npm run dist:slim          # 同上，只出未压缩 app
npm run docs:build          # → dist-pages/（GitHub Pages）
```

前置：本机至少有一个可用 Agent CLI（启动时自动探测 `dsh / pi / claude / codex / opencode`）并配好模型。纯聊天走内置 pi，不需要 dsh；`dsh` 只在任务 / Mission 的 ACP 执行时需要。

命名：仓库名 `spin-cockpit-harness`，产品名 **Cockpit Harness**（窗口标题 / 安装包 / ACP 客户端标识统一）；
需要多实例或跑冒烟测试时用 `COCKPIT_USER_DATA=/tmp/xxx` 指定独立的 userData 目录。
`npm run docs:build` 的产物由 `.github/workflows/pages.yml` 部署到 GitHub Pages（仓库 Settings → Pages → Source 选 GitHub Actions）。

发行版默认把 pi 的 RPC 运行时打进 App（`Contents/Resources/pi`，`scripts/bundle-pi.mjs`），主进程用 `ELECTRON_RUN_AS_NODE=1` 直接跑它（不依赖 PATH 里的 pi / Node）；没有内置包时回退系统 `pi`。需要轻量包时用 `npm run dist:system`。

## 界面（三套外壳）

设置 → 外观 → 界面风格可切三套外壳：**Rail**（默认，左侧图标栏）/ **ORCA**（更宽的栏、更紧的行，布局取自参考实现实测值）/ **ZCode**（顶部导航 · 会话优先：左栏会话列表 + 对话主面 + 右侧浮层抽屉）。只换外壳（栏宽、导航位置、行密度），页面内容与数据不变，规则见 [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md)。

```
导航（Rail） | 会话 / 任务 | 对话 · 终端（同一窗格两面） | 资源管理器 / 会话历史 / Git / 插件面板
机器人 · 工作台 · 项目 │ 场景 │ 记忆 · 知识库 · 人物 │ 插件市场 … 小龙 / 说明 / 设置
```

- **导航**：机器人 / 工作台 / 项目 / 场景 / 记忆 / 知识库 / 人物 / 插件市场（底部：小龙、说明、设置；设置页 `⌘,` 左分区导航 + 右行式表单 + 搜索 `⌘F`）
- **机器人**：机器人库；每个机器人有档案（职责 / 语气 / 档位 / 执行体）、会话、工作区交接（项目 / worktree / 终端）、群聊与记忆
- **TODO LIST**：工作台左栏的一条任务列表，按状态分组；支持搜索（标题/编号/描述/标签）、筛选（全部/进行中/待确认/已确认）、分组折叠、悬停或键盘聚焦显示快捷操作
- **项目**：本地目录即项目；支持添加 / 切换 / 管理 / 在 Finder 中显示，任务、终端、文件树跟随当前项目
- **Chat**：工作台里对话是终端窗格的一「面」（⌘J 在对话 / 终端之间切，标签栏只留终端）。**对话面默认纯聊天、不派活**：没有绑定任务时发一句话只是继续对话（默认引擎是内置 **pi RPC**，常驻进程、流式出字、运行中再说话就是 `steer`），composer 只留「模型 + 思考档」两个选项（来自 pi RPC `get_available_models` / `get_available_thinking_levels`，按会话生效）；绑定了任务时仍是同一条 run 的纠偏（带投递回执），任务会话里才有 Agent 下拉。要自己敲命令就切到终端面继续。会话（thread）模型不变：未派活的对话是全局的（切项目不消失），可随时「转为任务」
- **Super Agent / Mission**：在 Chat 里选择 `✦ 主管` 或点「＋ 主管」创建 supervisor；一句话先出计划（Mission Plan Card，可退回修改），人工批准后自动创建 child Todo + Delegation + worker run；worker 在独立 worktree 执行，Mission 面板汇总子任务、可取消/恢复/确认；supervisor 通过受控 MCP 工具读写 Mission，不直接改代码（见 [docs/arch/ARCH-super-agent.md](docs/arch/ARCH-super-agent.md)）
- **Terminal**：任务绑定项目的真实 pty（node-pty + xterm），可多标签、可直接输入；**资源管理器里的文件也在终端区按标签预览**；多标签切换（⌃Tab / ⌘⇧[ ] / ⌘⇧1…9）、**终端窗格任意拆分**（⌘D 右拆 / ⇧⌘D 下拆，递归嵌套 + 拖拽分隔条 + ⌘⌥方向键切焦点）、标签重命名与中键关闭、⌘F 查找、右键菜单（复制 / 粘贴 / 清屏 / 重启）、⌘+/- 字号缩放、链接点击打开、进程退出后可重启；挂载前的输出会回放，不会丢 banner；**预览默认复用同一个标签**：打开 HTML/文本文件就切成文件模式（渲染 / 源码），点地址栏「URL」或终端识别到的 `打开预览 :PORT` 就切成地址模式；需要并排时点工具栏「＋ 新建 → 新建预览页」显式新建，最多 6 个，后台 webview 不卸载
- **UI 上下文**：预览页里点中元素 → Chat 输入框出现元素 chip（selector / 源文件 / 截图）→ 随消息注入当前会话（运行中即 steer）
- **插件**：内置 first-party 插件无需安装 —— **Notes**（LLM Wiki：Source / Page / Citation / Review、Memory 顶层索引 / 注入、CodeMirror 编辑、多 tab、可拖拽左右分屏、搜索、Graph、任务 / Chat 联动，也支持打开本地 Markdown 目录）、**演示文稿 pptx**（几何门禁 + DeckCraft 校验）、**视觉解析 zhulong**、**图表分析 analytics**（dock 面板与对话并排：CSV / 表格 → 18 种图，点选类目 / 行组 `plugin-element` chip 带入 Chat，`.ymfig` 导入导出）。插件市场 / 设置 → 插件可安装社区包（`plugins/catalog.json`：DeckCraft / GridCraft）或从文件选 `.cockpit-plugin`，启停；插件图标优先用 manifest 顶层 `icon`（`plugin://` 取包内文件），缺省才回落图标名（见 [docs/arch/ARCH-plugins.md](docs/arch/ARCH-plugins.md)、[docs/arch/PLUGIN-notes.md](docs/arch/PLUGIN-notes.md)、[docs/arch/PLUGIN-analytics.md](docs/arch/PLUGIN-analytics.md)）
- **右侧栏**：资源管理器 / 会话历史 / Git 三个标签（打开图表分析等插件面板时右栏换成插件面板，Chat 在左并排）
  - **资源管理器**：树形展开 / 折叠、文件类型标识、名称筛选（默认隐藏点文件）、全部折叠；**右键菜单**（新建文件/文件夹、在终端打开、Finder 显示、复制路径/相对路径、重命名 F2、复制副本、删除 ⌫）、工具栏新建、行内重命名、自动刷新（窗口重新聚焦时）
  - **会话历史**：按今天 / 昨天 / 更早分组；每行显示标题、状态、Agent、项目、消息数、最近一条消息；点行回到对应 Chat 会话，可展开最近消息
  - **会话历史**之外不再挤一个预览 tab：点击文件 / 右键「预览」会在**终端区默认预览标签**里打开（Markdown 富文本用 TipTap/ProseMirror 内核：格式工具栏 + 输入规则 + `/` 块菜单 + 表格 + ⌘⇧M 切源码 + 目录；HTML 预览/可视化/源码三段，可视化是 **GrapesJS 画布**（拖组件、改文字、调样式，保存回写完整 HTML，懒加载）；源码编辑同样 ⌘S 保存）（再次点别的文件是替换，不会堆一排预览标签）（文本 / 图片 / Markdown / HTML；Markdown 和 HTML 支持「渲染 / 源码」切换；HTML 渲染里可直接**拾取元素**并把 selector / 源码位置注入 Chat；Markdown 相对文档链接可直接跳转；HTML 标签切换 / 源码渲染 / 刷新都不会重载 webContents；可 Finder 显示、复制路径、刷新、关闭）
- **可拖拽布局**：左栏（会话 / 任务）/ 中栏（对话 · 终端同一窗格两面）/ 右栏（资源管理器 · 会话历史 · Git · 插件面板）之间的分隔条可拖动；尺寸自动记住，`⌘K → 重置面板宽度 / 高度` 可恢复默认
- **可收起面板**：左栏 / 中栏 / 右栏都能收起成窄条，点击窄条展开；状态自动记住
- 状态分组就是看板：纵向排列在 TODO 列里
- 资源管理器带 Git 装饰：修改 / 新增 / 已暂存 / 删除各自着色并带状态字母，被 `.gitignore` 忽略的文件与目录淡色斜体，目录内有改动时显示状态点
- Wiki / 笔记：一键「整理 Wiki」自动改标题（正文 H1 / slug 美化，旧 `[[链接]]` 一起改写）+ 统一页面大纲（要点 / 原文摘录 / 相关）+ 页面互链 + 重建「Wiki 索引」，幂等；支持从磁盘导入文档（md/txt/json/csv/yml/html… 可多选，自动跳过二进制与重复项）；资料可删除（连带清引用）、页面可删除、审核列表可直接接受/退回、搜索 Esc 清空；打开本地 Markdown 目录 → 「全部导入为资料」→ 「生成 Wiki」（每份资料生成一个草稿页面 + citation，确定性生成、不依赖模型）→ 编辑 / 审核；图谱包含页面 / 资料 / 本地文件三类节点
- 右侧栏新增 **Git** 标签（资源管理器 / 会话历史旁边）：分支、暂存/取消暂存、全部暂存、提交框（⌘Enter）、拉取/推送、一键「全屏」看 diff
- Git（Source Control）：分支 / 上游 / ahead-behind、文件暂存与丢弃、Diff 查看（+N -M）、提交框（⌘Enter）、推送/拉取、分支切换与新建、最近提交；非仓库可一键 `git init`（见 [docs/arch/ARCH-git.md](docs/arch/ARCH-git.md)）
- Git → 项目 Wiki：内置项目介绍 / 工作流 / 界面与流程 / 架构 / Agent / Super Agent / LLM Wiki / 设计取舍 / 终端 / 主题 / 插件 / 构建 / 版本记录；支持搜索（⌘F）、目录、页间链接、图片灯箱、代码复制和可播放的流程 Demo，带 Git 分支 / HEAD 标识；内容来自 `resources/wiki/*.md` + `CHANGELOG.md`，随仓库版本发布；`npm run wiki:publish` 可同步到 GitHub Wiki（独立 `.wiki.git` 仓库）
- 主机页：本机 + SSH 主机卡片，一次往返探测 CLI / 版本 / git / 远端目录（`caps`），页面可见时 60s 心跳（连续 2 次失败才标离线），每主机并发上限（失焦提交），SSH 主机可编辑地址/用户/端口/远端 cwd，Agent 运行位置切换有确认；主机离线时 Chat 顶部提示并可一键改用本机（见 [docs/arch/ARCH-hosts-stats.md](docs/arch/ARCH-hosts-stats.md)）
- 统计页：**全部项目 / 单项目范围切换** + 成功率 / 中位耗时 / 排队 p50 / Token（未上报就显示未上报，不写 0）+ 每日趋势（图例 + 空态）+ 4 类失败分类 + 按 Agent/项目/主机分组 + 失败下钻 + CSV 导出；不估算费用
- 主机只显示机器与可用 CLI；Agent 在项目 Terminal 里启动，带项目内唯一 `@别名`

## 已实现

- Electron + SQLite（Todo/Run/Message/Artifact/Event/Project/项目路径）
- 多项目：一个本地目录 = 一个项目，在项目页 / 工作台左栏切换，任务按项目隔离
- Chat 分派 → 立即创建任务并起 run
- 会话（thread）模型：消息宿主是会话而非任务，派活是会话的一条消息；单一 `send` 路径
- 纠偏投递回执：`投递中 / 已注入 / 投递失败·重发`，run 结束未回执一律标失败
- Chat 内按 run 分组展示；agent 可切换，项目在派活前选择（派活后锁定）
- 纯聊天默认走 **pi RPC** 常驻进程：`prompt` 秒回、`text_delta` 流式追加、`tool_execution_*` 落工具行、运行中再说话 = `steer`、`abort` 停止；模型 / 思考档按会话选；pi 会话文件丢了会自愈重建
- Chat 的 Agent 有两种执行方式：`dsh` 走 ACP（结构化流 / 审批 / 纠偏回执）；`pi / claude / codex / opencode` 走真实 pty（Chat 派活后自动开终端标签、在 worktree 里启动 CLI；后续消息直接写入同一个 pty）
- Chat 派活前可先看**分配建议**（项目 / Agent / runtime / worktree / 理由），确认后才创建任务；支持不建可见任务的「只聊」会话，可随时转为 TODO
- Chat / TODO 有**全局进展**：当前会话 / 当前项目 / 所有项目；未绑定任务的终端 Agent 也会出现在进展和办公室
- **图表分析插件**（`ai.cockpit.analytics`，first-party）：dock 面板与 Chat 并排；26 个 chartkit 组件（18 种配方图 + 晶圆图 / 散点矩阵 / 平行坐标 / 透视表 / 仪表 / 构成条）；数据筛选 + Color By；点选带入对话（PNG + 口径）；`.ymfig` 导入导出 + `scripts/ymfig.py`
- **机器人**：多 bot 档案 / 群聊路由 / 工作区交接 / 终端窄通道 / IM 飞书网关 / 记忆与画像（见 `docs/arch/ARCH-bot*.md`）
- **需求管理**：项目内 RR → IR → SR → US 需求树、详情、状态闸门、追溯矩阵
- **统一检索**：`knowledge_ask` 一次 SAG2 跨 doc / page / source 检索（`engine=rust` 时走 Rust sidecar，否则 Node 回落）
- **界面外壳**：Rail / ORCA / ZCode 三套（设置 → 外观 → 界面风格），图标形状、栏宽、字号阶梯与主导航位置随外壳切换
- **场景 → 实况**：5 套舞台模板（`src/office/templates.ts`）—— 办公室 `office`（2.5D 工位）、发射指挥 `warroom`（3D）、航母 · 电磁弹射 `carrier`（3D）、ATE 测试机 `ate`（3D）、霍格沃茨 · 魔法课 `hogwarts`（3D：教授 = 主执行体、学生 = 机器人、咒语粒子流 = 正在跑的回合；点学生 / 教授魔杖放出**呼神护卫**，舞台工具 `⋯` 有「演一遍呼神护卫」+「镜头跟随呼神护卫」）；把 Agent / run / 审批 / 验收 / 终端 / 茶歇 / 会议角按真实状态投影成舞台；Inspector 抽屉提供打开任务 / 会话 / 终端 / 停止 / 重试 / 审批；「配置」可编辑本地阵容 / 座位 / 呈现与机位；「场景库」和「执行配置」在同一页（见 [docs/arch/ARCH-office.md](docs/arch/ARCH-office.md)）
- Chat 里可以无终端纳管 dsh，也可以用「＋ Agent」创建 pi 等终端 Agent
- Mission 模式：`agents.role=supervisor`、计划审批、child Todo/Run/Delegation、worktree 并行、取消级联、重启恢复、Mission 级待处理/统计；Mission child 也支持 terminal Agent（自动开终端，退出后回写 delegation）；supervisor 会话禁用 dsh 原生 subagent/team/workflow，避免双调度
- dsh ACP 真实执行：`session/new → prompt → session/update` 流式落库
- 执行引擎来源可见：设置页显示 pi / dsh 当前走 内置 / 自定义 / 系统 PATH（内置 pi 随包分发，dsh 走系统或自定义路径，不再打进包）
- worktree 隔离（`auto`：git 才建；`always`：强制 git；`never`：原地；项目场景可覆盖）
- 队列 / 每 agent 并发；停止 / 重试
- 状态分组 + 确认 → 就地进入「已确认」
- 终端（真实 pty）、项目文件树；文件预览与网页预览统一在终端标签区
- 终端易用性：多标签快捷键、**窗格拆分**（二进制布局 / 拖拽比例 / 方向键切焦点）、**预览标签拖入拆分的另一半**（或终端右键「在右侧打开预览」）、查找高亮、右键菜单、链接打开、字号缩放、标签重命名 / 运行中提示点、退出重启、挂载前输出回放（见 [docs/arch/ARCH-terminal-ux.md](docs/arch/ARCH-terminal-ux.md)）
- 前端预览 + 元素拾取（CDP）：预览作为终端标签页（与 pty 标签并列，⌘W / 中键关闭），终端打印的 dev server 地址自动识别；拾取元素 → 结构化 `<ui-context>` 注入 Agent；源码位置优先 `data-ym-src` / React `_debugSource`；截图落 `userData/ui-context`，不污染 worktree
- Chat 终端模式：派活时准备 worktree、打开终端标签、启动 CLI 并写入任务；运行中消息直接写回 pty；pty 退出后 run 进入待确认
- 审批弹窗（ACP `session/request_permission`）：按 ACP 选项渲染（允许一次 / 总是允许 / 拒绝），支持多审批队列提示、焦点陷阱/aria；可在设置里改为自动批准 / 自动拒绝
- 设置页（通用 / 外观 / 执行 / 终端 / 预览与元素 / 数据 / 快捷键 / 关于）：SQLite 持久化、即时生效；含分区说明/行内 hint、15 套主题（跟随系统 + 浅色系 7 套 + 深色系 7 套，终端配色与编辑器一起跟随）、**界面风格**（Rail / ORCA / ZCode）、默认 Agent、全局并发、dsh 路径/ACP 模型、**pi 会话权限说明**、小龙模型（Ark）、终端字号与回滚、预览地址、备份导出与重置
- 每日模板、产物预览
- macOS dmg 打包（未签名）

## 未实现

- 终端模式的 ACP 级审批 / 结构化事件 / 精确完成回写（目前以 pty 退出为完成信号）
- dsh 的交互式 TUI profile（当前 dsh 只走 ACP；终端模式需要 pi/claude/codex/opencode 这类 CLI）
- 非 React 项目的元素→源文件仍需手写 `data-ym-src`；截图只传路径，未作为图片附件给 Agent
- D4 Agent 主动提问 → 等待输入（目前只有 ACP 审批会进入该状态）
- Super Agent：远程 supervisor（MCP over SSH）、团队/小队、Native 模式 UI（当前 Mission supervisor 只支持本地；远程 worker 可用）
- pi / claude / codex / opencode 的 ACP 执行适配器（目前 Chat 走终端 pty，不走 ACP）
- Chat 多选广播 UI（后端 `broadcast` 已在，界面仍为单 Agent）
- 长会话的完整虚拟化（现在是冻结历史 + 尾段增量渲染）
- 远端 worktree（远端直接用绝对 cwd）、断线重连、守护进程纳管
- 签名 / 公证 / 自动更新、Windows/Linux 构建验证
- 未确认任务的“当前运行”聚合视图（看板之外）

## Agent 选择与执行方式

Chat 的“Agent”是执行目标，按 CLI 自动选择执行方式：

| CLI | Chat 执行 | 说明 |
|---|---|---|
| 纯聊天（不绑任务） | ✅ pi RPC（内置运行时） | 常驻进程、流式、steer、按会话选模型 / 思考档；不需要 dsh |
| `dsh` | ✅ ACP | `--profile acp`（任务 / Mission）；结构化流、审批、纠偏回执 |
| `pi` / `claude` / `codex` / `opencode` | ✅ 终端 pty | Chat 派活后开终端标签、在 worktree 里启动 CLI；steer 直接写 pty |

- 新装环境 Chat 里没有 Agent 时，点「＋ dsh」即可纳管一个 ACP Agent
- 输入框下方「＋ Agent」可以创建 pi / claude / codex / opencode 终端 Agent
- `@别名` 同样遵守执行方式
- 设置 → 执行 → 「Chat 执行方式」可以看到矩阵

终端模式没有 ACP 的 `session/update`、审批队列和精确完成回执：Chat 负责派活/纠偏，实际输出在终端标签里；pty 退出即结束本轮 run。supervisor 强制使用 ACP；Mission child 可以是 ACP，也可以是 terminal Agent。pi 会话不逐条审批（工具以本机用户权限执行，和 CLI 里一样），这条写在设置 → 执行里。

## 内置 pi 运行时（默认）

`npm run dist` / `npm run pack` 会先跑 `npm run bundle:pi`：把 `@earendil-works/pi-coding-agent` 的 RPC 运行时（`dist/bundle` 纯 JS + `package.json` + `jiti` / `photon-node` 两个动态依赖，合计约 14MB）放进 `resources/pi`，再打进 `Contents/Resources/pi`。跨平台同一份，不需要目标机器装 pi 或 Node。

```sh
npm run bundle:pi        # 当前平台；把 pi RPC 运行时放进 resources/pi
npm test                 # 后端用例（临时目录，不碰 userData）
npm run verify:plugins   # 插件 manifest / 入口语法 / catalog
npm run dist             # 当前平台原生包（mac dmg / win nsis / linux AppImage）
```

运行时优先级（纯聊天）：

```text
设置里的「pi 路径」 > Contents/Resources/pi > 系统 PATH 的 pi
```

`dsh` 不再内置：任务 / Mission 的 ACP 执行在设置 → 执行 → 「dsh 可执行文件」指路径，或使用系统 PATH 里的 `dsh`。需要把 dsh 塞回包里时仍可手动跑 `npm run bundle:dsh`（从 PyPI `deepseek-harness-runtime-bin` 平台 wheel 取单文件运行时到 `resources/dsh`）并 `npm run smoke:dsh` 冒烟。

按平台/架构指定：

```sh
npm run dist:mac
npm run dist:win                    # Windows x64 (nsis)
npm run dist:linux                  # 当前架构 AppImage
npm run dist:linux:x64
npm run dist:linux:arm64
```

离线 / 固定版本：

```sh
DSH_WHEEL_DIR=/path/to/wheels npm run bundle:dsh
DSH_VERSION=0.2.1rc2 npm run bundle:dsh
DSH_WHEEL=/path/to/runtime.whl npm run bundle:dsh
```

`dsh` 仍支持源码构建产物：`DSH_EXE_DIR=/path/to/dist-exe` 或 `DSH_BIN=/path/to/dsh`；运行时优先级：

```
设置里的「可执行文件」 > Contents/Resources/dsh/dsh（手动 bundle:dsh 才有） > 系统 PATH
```

不需要内置 pi 时：

```sh
npm run dist:system   # 轻量包，依赖目标机器的 dsh
npm run pack:system
```

`resources/dsh` 里的二进制被 gitignore，只提交 `.gitignore`；构建机需要能访问 PyPI 或提供 wheel。注意：

- 单文件运行时是平台/架构相关的（约 260–306MB，App 约 350–600MB）。
- 模型配置/凭据没有打包，仍走 `DSH_HOME` 或用户默认配置。
- SSH 远端 run 仍使用远端自己的 dsh。
- Windows / Linux 产物由 CI 在原生 runner 上构建 + `smoke:dsh` 验证（见 `.github/workflows/build.yml`）；本地 macOS 可以交叉准备 dsh 资源并打 Windows 包，但 Linux 的 node-pty 必须在 Linux 上重建。
- 正式分发需要签名/公证，内置的 `dsh`、`dsh-rg`、`dsh-spawn-helper` 也要一起签。

发布构建目标（CI 会在原生 runner 上构建并做 dsh smoke）：

| 平台 | 产物 | 验证 |
|---|---|---|
| macOS arm64 | `Cockpit.Harness-<version>-arm64.dmg` | CI `macos-14`；内置 pi 运行时、PTY 与 `app.asar` 结构 |
| Linux x86_64 | `Cockpit.Harness-<version>.AppImage` | CI `ubuntu-24.04`；node-pty（ELF）与 Electron 启动通过 |
| Windows x64 | `Cockpit.Harness.Setup.<version>.exe` | CI `windows-2022`；内置 pi 运行时 / PTY 与 `app.asar` 结构通过 |

## 开源与参与

- **License**：[MIT](LICENSE) · 版权归 spin-ai
- **贡献指南**：[CONTRIBUTING.md](CONTRIBUTING.md)
- **行为准则**：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **安全报告**：[SECURITY.md](SECURITY.md)（请走私密漏洞报告，不要开公开 Issue）
- **第三方许可**：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（含内置 pi 运行时及其依赖的许可）
- **变更记录**：[CHANGELOG.md](CHANGELOG.md) · [Release Notes](RELEASE_NOTES.md)
- 本项目是本地优先工具，不包含遥测；Agent CLI 自身的数据发送取决于对应服务的配置。

## 文档

文档地图：[`docs/README.md`](docs/README.md) —— 四层结构、三条阅读路径、全量状态一览。**先看这个，再看具体某篇。**

- **需求**（为什么做 / 差什么）：[`docs/product/`](docs/product/) —— `REQ-*` / `GAP-*` / `TEST-*`
- **架构**（怎么做 / 边界在哪）：[`docs/arch/`](docs/arch/) —— 一个子系统一篇，总图看 [`ARCH-multi-agent-workspace.md`](docs/arch/ARCH-multi-agent-workspace.md)
- **指南**（怎么用 / 硬规则）：[`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md) · [`docs/WADE.md`](docs/WADE.md) · [`docs/guides/USAGE-super-agent.md`](docs/guides/USAGE-super-agent.md)
- **叙事**（对外文章，事实以 `arch/` 为准）：[`docs/articles/`](docs/articles/)
- 文档校验：`npm run verify:docs`（状态头 / 链接 / 索引登记）
