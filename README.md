<h1 align="center">
  <a href="https://spin-ai.github.io/spin-cockpit-harness/"><img src="resources/icon.png" alt="Cockpit Harness" width="64" valign="middle" /></a> Cockpit Harness
</h1>

<p align="center">
  <a href="https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml"><img src="https://github.com/spin-ai/spin-cockpit-harness/actions/workflows/build.yml/badge.svg" alt="build" /></a>
  <a href="https://github.com/spin-ai/spin-cockpit-harness/releases"><img src="https://img.shields.io/github/v/release/spin-ai/spin-cockpit-harness?include_prereleases&amp;label=release" alt="release" /></a>
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" />
  <img src="https://img.shields.io/badge/status-alpha-orange" alt="status: alpha" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat" alt="platforms" />
</p>

<h2 align="center">先聊，需要时再变成任务。</h2>

<p align="center">
  <b>本地优先的多 Agent 工作台。</b>会主动开口的机器人、纯聊天、真实终端、任务与 Mission、知识库与记忆——
  <br />
  都在一个本地应用里。模型和项目是你自己的，数据留在本机。
</p>

<p align="center">
  <a href="https://spin-ai.github.io/spin-cockpit-harness/"><ins>文档</ins></a> &nbsp;·&nbsp; <a href="https://github.com/spin-ai/spin-cockpit-harness/releases"><ins>下载</ins></a> &nbsp;·&nbsp; <a href="https://github.com/spin-ai/spin-cockpit-harness/wiki"><ins>Wiki</ins></a>
</p>

当前版本：`v0.4.0`（公开 Alpha）—— Alpha 阶段数据库结构、IPC 与 UI 仍可能变化，升级前请备份本地数据。

<p align="center">
  <img src="docs/assets/readme/bots-light.png" alt="Cockpit Harness · 机器人控制台：对话、工具调用、提问卡与监督台账" width="100%" />
</p>

## 特性

<table>
<tr>
<td width="50%" valign="top">

### 机器人 (Bots)

会主动开口的同事：人格卡、职责、口吻、记忆与日程。支持 1:1 会话、群聊 @ 接力、工作区交接，以及按时 / 按事件自己冒泡。

</td>
<td width="50%" valign="top">

### 对话或终端

同一个窗格的两面（`⌘J`）。纯聊天走内置 pi RPC：流式、可打断、模型与思考档按会话选；需要动手时切到终端面或转为任务。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 任务与 Mission

一句话变成任务：独立 worktree、排队与并发、审批与纠偏回执，完成后等你确认。Mission 由主管先出计划，人批准后再拆子任务。

</td>
<td width="50%" valign="top">

### 任何 Agent CLI

`dsh` / `pi` / `claude` / `codex` / `opencode`——能跑在终端就能接进来。发行版内置 pi 运行时，纯聊天开箱即用。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 场景 (Stage Pack)

五套舞台把真实运行状态投影出来：办公室、发射指挥、航母、ATE 测试机、霍格沃茨。只读现有状态，不反过来驱动调度。

</td>
<td width="50%" valign="top">

### 知识 · 记忆 · 人物

可审核的 LLM Wiki（Source → Page → Citation → Review）、统一检索、四层记忆 + Dream、人物画像（证据门控、双时态、热衰减）。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 插件

内置 Wiki、图表分析、演示文稿、视觉解析、DeskDive 五个插件；插件市场可装 DeckCraft、GridCraft 或你自己的 `.cockpit-plugin`。

</td>
<td width="50%" valign="top">

### 三套外壳 · 15 套主题

Rail / Compact / Topbar 只换外壳：栏宽、导航位置与行密度；深浅主题跟随终端和编辑器，支持中 / 英界面。

</td>
</tr>
</table>

**还有：**

- **元素拾取**：预览里点元素，把 selector、源码位置和截图带进对话
- **终端**：多标签、任意拆分、查找、右键菜单、字号缩放；关标签只 detach，进程不杀
- **文件与预览**：Markdown / HTML / 图片 / PDF 预览，HTML 可视化编辑，资源管理器带 Git 装饰
- **Git**：分支、暂存、diff、提交、推送；项目 Wiki 与 `说明` 页同源
- **需求管理**：项目内 RR → IR → SR → US 需求树、追溯矩阵
- **小龙**：设置助手——查询设置、提议修改，先预览再应用，可撤销
- **可拖拽布局**：列宽 / 面板尺寸自动记住，面板可收起成窄条；`⌘K` 命令面板

## 截图

<table>
<tr>
<td width="50%" valign="top"><img src="docs/assets/readme/scene-hogwarts.jpg" alt="霍格沃茨舞台：魔杖放出呼神护卫" width="100%" /><br /><sub><b>场景 · 霍格沃茨</b>　教授与学生是真实的 Agent / 机器人，点一下，魔杖放出呼神护卫</sub></td>
<td width="50%" valign="top"><img src="docs/assets/readme/scene-warroom.jpg" alt="发射指挥舞台：倒计时与发射演示" width="100%" /><br /><sub><b>场景 · 发射指挥</b>　大屏、阶梯控制台与发射闸门，拉响倒计时</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/assets/readme/scene-carrier.jpg" alt="航母舞台：电磁弹射演示" width="100%" /><br /><sub><b>场景 · 航母</b>　弹射位 = 并发 run，着舰道 = review / approval</sub></td>
<td width="50%" valign="top"><img src="docs/assets/readme/bots-dark.png" alt="机器人控制台（暗色）" width="100%" /><br /><sub><b>机器人 · 暗色</b>　对话、工具调用、提问卡与监督台账</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/assets/readme/analytics.png" alt="图表分析 dock 面板" width="100%" /><br /><sub><b>图表分析</b>　CSV / 表格 → 18 种图，点选带着口径进对话</sub></td>
<td width="50%" valign="top"><img src="docs/assets/readme/appearance.png" alt="设置 → 外观：三套外壳与 15 套主题" width="100%" /><br /><sub><b>外观</b>　Rail / Compact / Topbar 三套外壳与 15 套主题</sub></td>
</tr>
</table>

---

## 支持的 Agent

<p>
  <kbd>DeepSeek Harness (dsh)</kbd> &nbsp;
  <kbd>Pi</kbd> &nbsp;
  <kbd>Claude Code</kbd> &nbsp;
  <kbd>Codex</kbd> &nbsp;
  <kbd>OpenCode</kbd> &nbsp;
  <kbd>+ 任何 CLI agent</kbd>
</p>

| 用什么 | 走哪个引擎 |
|---|---|
| 纯聊天（工作台会话面） | 内置 **pi RPC** 常驻进程：流式、`steer`、模型 + 思考档按会话选 |
| 机器人对话 | Ark 模型（`deepseek-v4-flash` / `doubao-seed-2.1-turbo` 等），模型属于 bot 档案 |
| 任务 / Mission | `dsh --profile acp`：结构化事件流、审批队列、纠偏回执；supervisor 通过受控 MCP 工具读写 Mission |
| 任务派给其他 CLI | `pi / claude / codex / opencode` 走真实 pty：自动开终端标签、在 worktree 里启动 CLI |

---

## 下载

| 平台 | 产物 |
|---|---|
| macOS（Apple Silicon / arm64） | `Cockpit.Harness-<version>-arm64.dmg` |
| Windows（x64） | `Cockpit.Harness.Setup.<version>.exe` |
| Linux（x86_64） | `Cockpit.Harness-<version>.AppImage` |

构建产物在 [GitHub Releases](https://github.com/spin-ai/spin-cockpit-harness/releases)，校验和见 Release 的 `SHA256SUMS.txt`。

- **内置 pi 运行时**（`Contents/Resources/pi`，约 14MB）：纯聊天开箱即用，不需要机器上装 pi 或 Node。
- **dsh 不再内置**：装到系统 PATH，或在 `设置 → 执行 → dsh 可执行文件` 指路径；也可手动 `npm run bundle:dsh` 放进 `resources/dsh`。
- 未做代码签名 / 公证：macOS 可能被 Gatekeeper 拦截，Windows 可能触发 SmartScreen；Linux AppImage 需 `chmod +x`。

---

## 从源码运行

```sh
npm install
npm run dev                 # Vite + Electron
npm run docs:dev            # 文档站（GitHub Pages 同款，http://localhost:5198）
# 或
npm run build && npm start
npm run dist                # 当前平台原生包 → release/，并自动同步到 /Applications
npm run bundle:pi           # 把 pi RPC 运行时放进 resources/pi（dist* 会自动跑）
```

前置：至少有一个可用的 Agent CLI（启动时自动探测 `dsh / pi / claude / codex / opencode`）并配好模型。纯聊天走内置 pi，不需要 dsh；机器人 / 小龙 / 知识库读 `ARK_API_KEY`（设置 → 执行 → 模型密钥 / 环境变量）。

需要多实例或跑冒烟测试时用 `COCKPIT_USER_DATA=/tmp/xxx` 指定独立的 userData 目录。

---

## 现状与未做

各子系统的准确边界以对应 ARCH 的「明确未做」为准（[`docs/README.md`](docs/README.md) 有索引）。几条常见的：

- 任务派给非 dsh CLI 仍走终端 pty（没有 ACP 适配器）；终端模式以 pty 退出为完成信号，没有 ACP 级审批 / 结构化事件
- Agent 主动提问 → 等待输入：目前只有 ACP 审批会进入 `waiting_input`
- Super Agent：远程 supervisor（MCP over SSH）、团队 / 小队与 Native 模式 UI 未做（远程 worker 可用）
- 元素 → 源文件：非 React 项目需手写 `data-ym-src`；截图只传路径，未作为图片附件给 Agent
- 需求管理已落 M0；群聊、飞书 IM 网关按各 ARCH 为部分落地
- 远端 worktree、断线重连、守护进程纳管未做；长会话完整虚拟化未做（现在是冻结历史 + 尾段增量渲染）
- 签名 / 公证 / 自动更新未做；Windows / Linux 由 CI 原生 runner 验证

---

## 开发与文档

- **贡献指南**：[CONTRIBUTING.md](CONTRIBUTING.md) · **行为准则**：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · **安全报告**：[SECURITY.md](SECURITY.md)（请走私密漏洞报告，不要开公开 Issue）
- **第三方许可**：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（含内置 pi 运行时及其依赖的许可）
- **变更记录**：[CHANGELOG.md](CHANGELOG.md) · [Release Notes](RELEASE_NOTES.md)

文档地图：[`docs/README.md`](docs/README.md) —— 四层结构、阅读路径、全量状态一览。

- **需求**（为什么做 / 差什么）：[`docs/product/`](docs/product/) —— `REQ-*` / `GAP-*` / `TEST-*`
- **架构**（怎么做 / 边界在哪）：[`docs/arch/`](docs/arch/) —— 一个子系统一篇，总图看 [`ARCH-multi-agent-workspace.md`](docs/arch/ARCH-multi-agent-workspace.md)
- **指南**（怎么用 / 硬规则）：[`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md) · [`docs/WADE.md`](docs/WADE.md) · [`docs/guides/`](docs/guides/)
- **内置 Wiki**：`resources/wiki/*.md`（App 内「说明」页 / Git → 项目 Wiki / GitHub Wiki 同源）
- 文档校验：`npm run verify:docs`

本项目是本地优先工具，不包含遥测；Agent CLI 自身的数据发送取决于对应服务的配置。

## License

Cockpit Harness is free and open source under the [MIT License](LICENSE). © spin-ai
