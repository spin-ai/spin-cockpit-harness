# Cockpit Harness

[![build](https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml/badge.svg)](https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml)
[![release](https://img.shields.io/github/v/release/spin-ai/spin-cockpit-harness?include_prereleases&label=release)](https://github.com/spin-ai/spin-cockpit-harness/releases)
[![wiki](https://img.shields.io/badge/wiki-GitHub%20Wiki-blue)](https://github.com/spin-ai/spin-cockpit-harness/wiki)
[![docs](https://img.shields.io/badge/docs-GitHub%20Pages-blue)](https://spin-ai.github.io/spin-cockpit-harness/)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![status](https://img.shields.io/badge/status-alpha-orange)

**本地优先的多 Agent 工作台**：先和机器人 / Agent 聊，需要时再把一句话变成任务，让它在你的真实项目里跑。

Electron 桌面应用 · 本地 SQLite · 数据都在本机（模型请求发往你配置的服务）· 仓库名 `spin-cockpit-harness`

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
- `dsh`（任务 / Mission 的 ACP 执行引擎）不再内置：装到系统 PATH，或在 `设置 → 执行 → dsh 可执行文件` 指路径；也可手动 `npm run bundle:dsh` 放进 `resources/dsh`。
- 未做代码签名 / 公证：macOS 可能被 Gatekeeper 拦截，Windows 可能触发 SmartScreen；Linux AppImage 需 `chmod +x`。
- 校验和见 Release 的 `SHA256SUMS.txt`。

## 运行

```sh
npm install
npm run dev                 # Vite + Electron
npm run docs:dev            # 文档站（GitHub Pages 同款，http://localhost:5198）
# 或
npm run build && npm start
npm run bundle:pi           # 把 @earendil-works/pi-coding-agent 的 RPC 运行时放进 resources/pi（dist* 会自动跑）
npm run dist                # 当前平台原生包 → release/，并自动同步到 /Applications（SKIP_LOCAL_INSTALL=1 可跳过）
npm run install:mac         # 只把最新构建装到本机（--open 装完顺手启动）
npm run dist:mac:slim       # 瘦身版：不带内置 pi（用系统 PATH 的 pi / dsh）→ release-slim/
npm run docs:build          # → dist-pages/（GitHub Pages）
```

前置：至少有一个可用的 Agent CLI（启动时自动探测 `dsh / pi / claude / codex / opencode`）并配好模型。纯聊天走内置 pi，不需要 dsh；机器人 / 小龙 / 知识库读 `ARK_API_KEY`（设置 → 执行 → 模型密钥 / 环境变量，或环境变量 / `~/.pi/models.json`）。

命名：产品名 **Cockpit Harness**（窗口标题 / 安装包 / ACP 客户端标识统一）；需要多实例或跑冒烟测试时用 `COCKPIT_USER_DATA=/tmp/xxx` 指定独立的 userData 目录。

## 怎么用

默认打开的是「机器人」——一个会主动开口的同事；它有自己的职责、口吻、记忆和日程。

1. **聊** —— 在「机器人」里挑一个（或新建）机器人，直接把事情说清楚：流式回答、工具调用、记忆注入、会话可按话题分开，也可以拉几个机器人开会（群聊）。工作台的会话面同理：默认**纯聊天**，发送不会替你建任务；模型 / 思考档在输入框右下角选，按会话生效。
2. **干** —— 需要它在项目里真的动手时，把对话「转为任务」，或新建任务派给 Agent。任务走 `dsh --profile acp`（结构化流、审批、纠偏回执）或终端 CLI（pty，输出在真实终端里），在独立 worktree 里跑，完成后进入「待确认」等你点确认。要组织多个任务就开 Mission：主管先出计划，人批准后再拆子任务。
3. **看** —— 切到「场景」，五个舞台（办公室 / 发射指挥 / 航母 / ATE 测试机 / 霍格沃茨）按真实状态投影谁在哪里做什么。
4. **沉淀** —— 资料和页面进「知识库」（Source → Page → Citation → Review），记忆在「记忆」，对人的认识在「人物」。

> 「派活」不是入口，是可选的下一步：先聊清楚，再决定要不要变成任务。

## 页面

| 页面 | 做什么 |
|---|---|
| **机器人** | 机器人控制台：1:1 会话、群聊、轨迹；在机器人库改档案（人设 / 职责 / 记忆 / 日程 / 规则 / 模型）。会主动开口（60s tick + 三道闸），支持定时日程、提问卡、工作区交接（项目 / worktree / 终端）、终端窄通道 |
| **工作台** | 会话与终端是同一窗格的两面（`⌘J` 切换）：纯聊天 / 任务纠偏 / 终端 pty / 文件预览与元素拾取 / 文件树 / 会话历史 / Git / 插件面板；左栏会话或任务列表（ZCode 外壳为会话优先） |
| **项目** | 本地目录即项目；项目页含需求树（RR → IR → SR → US）、追溯矩阵与项目 Wiki；多项目切换跟随当前项目 |
| **场景** | 场景库 + 实况舞台（5 套模板）+ 时间轴 + 检查器 + 执行配置；舞台只读真实状态，不反过来驱动调度 |
| **记忆** | 四层记忆 + Dream（只提建议，人确认才落）；注入预算可查 |
| **知识库** | LLM Wiki（Notes 插件）：资料只读、页面可审核、引用可追溯；统一检索 `knowledge_ask` 一次跨 doc / page / source |
| **人物** | 给人建模：观察 / 关系 / 性格，带证据门控、双时态与热衰减 |
| **插件市场** | 启用内置插件（Wiki / 图表分析 / 演示文稿 / 视觉解析）、安装社区插件（DeckCraft / GridCraft）；插件定义的面板 / 视图在这里打开 |
| **小龙 · 说明 · 设置** | 小龙：设置助手（查询 / 提议修改，先预览再应用，可撤销）；说明：内置项目 Wiki（`resources/wiki/`）；设置 `⌘,` |

## 执行引擎

| 用什么 | 走哪个引擎 |
|---|---|
| 纯聊天（工作台会话面）/ 机器人对话 | 会话面：内置 **pi RPC**（常驻进程、流式、`steer`、模型 + 思考档按会话选）；机器人：Ark 模型（`deepseek-v4-flash` / `doubao-seed-2.1-turbo` 等，模型属于 bot 档案） |
| 任务 / Mission | `dsh --profile acp`：结构化事件流、审批队列、纠偏回执；supervisor 通过受控 MCP 工具读写 Mission |
| 任务派给其他 CLI | `pi / claude / codex / opencode` 走真实 pty：自动开终端标签、在 worktree 里启动 CLI，后续消息直接写进同一个 pty |

- **内置 pi 运行时**：`scripts/bundle-pi.mjs` 把 pi 的 RPC 运行时放进 `resources/pi`，主进程用 `ELECTRON_RUN_AS_NODE=1` 直接跑（不依赖 PATH 里的 pi / Node）；没有内置包时回退系统 `pi`。
- **dsh 不再内置**：任务 / Mission 的 ACP 需要本机 `dsh`（系统 PATH 或设置里指定路径）；`npm run bundle:dsh` 可手动放回 `resources/dsh`。
- 审批策略（询问 / 自动批准 / 自动拒绝，可按 Agent 覆盖）、每 Agent / 全局并发、同 cwd 串行、worktree 隔离（`auto` / `always` / `never`）。

## 界面

- **三套外壳**（设置 → 外观 → 界面风格）：**Rail**（默认，左侧图标栏）/ **ORCA**（更宽的栏、更紧的行）/ **ZCode**（顶部导航 · 会话优先：左栏会话列表 + 对话主面 + 右侧浮层抽屉）。只换外壳（栏宽、导航位置、行密度、图标形状），页面内容与数据不变。
- **15 套主题**（跟随系统 + 浅色系 7 套 + 深色系 7 套），终端配色与编辑器一起跟随；支持界面语言中 / 英（英文为预览：导航 / 标题 / 页签 / 页头按钮）。
- 可拖拽列宽、面板可收起成窄条、尺寸自动记住（`⌘K → 重置面板宽度 / 高度`）；`⌘K` 命令面板；快捷键表只有一张（`src/shortcuts.ts`）。

## 插件

内置 first-party 插件无需安装、默认启用：

- **Wiki / Notes**（`ai.cockpit.notes`）：Source / Page / Citation / Review、Memory 顶层索引 / 注入、CodeMirror 编辑、多 tab、可拖拽分屏、Graph；也支持打开本地 Markdown 目录
- **图表分析**（`ai.cockpit.analytics`）：dock 面板与对话并排；CSV / 表格 → 18 种图（chartkit 26 个组件），筛选 + Color By，点选类目 / 行组代入对话（`plugin-element` chip），`.ymfig` 导入导出 + `scripts/ymfig.py`
- **演示文稿**（`ai.cockpit.pptx`）：几何门禁 + DeckCraft 校验
- **视觉解析**（`ai.cockpit.zhulong`）

社区插件登记在 `plugins/catalog.json`：**DeckCraft**（演示文稿）、**GridCraft**（表格）。插件市场 / 设置 → 插件可装 `.cockpit-plugin` 或选包安装；manifest 顶层 `icon` 走 `plugin://` 取包内图标。

## 场景

5 套舞台模板（`src/office/templates.ts`），共用一份 `OfficeModel`，不新增状态字段：

| 模板 | 表现 |
|---|---|
| 办公室 `office` | 2.5D 工位 / 审批台 / 验收架 / 机房 / 茶歇 / 协调台 |
| 发射指挥 `warroom` | 3D 指挥大厅：大屏、阶梯控制台、发射闸门；「演一遍发射」 |
| 航母 · 电磁弹射 `carrier` | 3D 甲板：弹射位 = 并发 run，着舰道 = review / approval；「演一遍弹射 / 着舰」 |
| ATE 测试机 `ate` | 3D 调试台：测试头 / 探针 / 机械手 / 分选槽 = PASS / FAIL / 复判 |
| 霍格沃茨 · 魔法课 `hogwarts` | 3D 大礼堂：教授 = 主执行体，学生 = 机器人，咒语 = 正在跑的回合；点学生 / 教授魔杖放出**呼神护卫**，舞台工具 `⋯` 有「演一遍呼神护卫」+「镜头跟随呼神护卫」 |

3D 舞台支持机位预设、拖动环绕、双击回总览；`reduced-motion` / 动效关闭时只做静态呈现。

## 现状与未做

各子系统的准确边界以对应 ARCH 的「明确未做」为准（[`docs/README.md`](docs/README.md) 有索引）。几条常见的：

- 任务派给非 dsh CLI 仍走终端 pty（没有 ACP 适配器）；终端模式以 pty 退出为完成信号，没有 ACP 级审批 / 结构化事件
- Agent 主动提问 → 等待输入：目前只有 ACP 审批会进入 `waiting_input`
- Super Agent：远程 supervisor（MCP over SSH）、团队 / 小队与 Native 模式 UI 未做（远程 worker 可用）
- 元素 → 源文件：非 React 项目需手写 `data-ym-src`；截图只传路径，未作为图片附件给 Agent
- 需求管理已落 M0（需求树 / 详情 / 状态闸门 / 追溯矩阵）；群聊、飞书 IM 网关按各 ARCH 为部分落地
- 远端 worktree（远端直接用绝对 cwd）、断线重连、守护进程纳管未做；长会话完整虚拟化未做（现在是冻结历史 + 尾段增量渲染）
- 签名 / 公证 / 自动更新未做；Windows / Linux 由 CI 原生 runner 验证

## 开源与参与

- **License**：[MIT](LICENSE) · 版权归 spin-ai
- **贡献指南**：[CONTRIBUTING.md](CONTRIBUTING.md)
- **行为准则**：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **安全报告**：[SECURITY.md](SECURITY.md)（请走私密漏洞报告，不要开公开 Issue）
- **第三方许可**：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（含内置 pi 运行时及其依赖的许可）
- **变更记录**：[CHANGELOG.md](CHANGELOG.md) · [Release Notes](RELEASE_NOTES.md)
- 本项目是本地优先工具，不包含遥测；Agent CLI 自身的数据发送取决于对应服务的配置。

## 文档

文档地图：[`docs/README.md`](docs/README.md) —— 四层结构、阅读路径、全量状态一览。

- **需求**（为什么做 / 差什么）：[`docs/product/`](docs/product/) —— `REQ-*` / `GAP-*` / `TEST-*`
- **架构**（怎么做 / 边界在哪）：[`docs/arch/`](docs/arch/) —— 一个子系统一篇，总图看 [`ARCH-multi-agent-workspace.md`](docs/arch/ARCH-multi-agent-workspace.md)
- **指南**（怎么用 / 硬规则）：[`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md) · [`docs/WADE.md`](docs/WADE.md) · [`docs/guides/`](docs/guides/)
- **叙事**（对外文章，事实以 `arch/` 为准）：[`docs/articles/`](docs/articles/)
- **内置 Wiki**：`resources/wiki/*.md`（App 内「说明」页 / Git → 项目 Wiki / GitHub Wiki 同源）
- 文档校验：`npm run verify:docs`（状态头 / 链接 / 索引登记）
