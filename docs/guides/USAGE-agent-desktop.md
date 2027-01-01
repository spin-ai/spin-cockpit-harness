> 层：指南 · 状态：已落地 · 核对：2026-12-15 · 覆盖：Agent Desktop 插件（agent-desktop）的安装、权限、工具与隐私边界

# 用 Agent Desktop 让 Agent 操作桌面

> 上游：<https://github.com/vercel-labs/agent-desktop>（Apache-2.0，Rust + npm 包）。
> 它读的是**系统可访问性树**（macOS AX / Windows UIA / Linux AT-SPI），不是截图匹配；CLI 本身没有模型，循环在 Agent 里。

## 1. 现在是一个内置插件

- 插件 id：`ai.cockpit.agentdesktop`（`plugins/cockpit-agent-desktop`）
- **默认关闭**：开启后 Agent 才能读取窗口可访问性内容并点按控件
- 唯一开关：插件市场 → 内置 → **Agent Desktop**（旧的 `agentDesktopEnabled` 设置项已下线）
- 启用后同时生效：
  - **pi Chat**：`contributes.extensions` 注册扁平的 `agentdesktop_*` 工具（见下）
  - **本地 ACP run**：`session/new` 挂载 `agent_desktop` MCP（`electron/main.mjs` 的 `desktopMcpServers`）
- CLI 仍不打包进安装包：用插件命令「安装 Agent Desktop CLI」（`npm install -g agent-desktop`），或手动 `npm i -g agent-desktop` / `brew install agent-desktop`

## 2. 它提供什么

- `desktop_snapshot`：把一个窗口的可访问性树返回成 JSON，每个可交互元素带 `@<snapshot>:<ref>` 引用
- `desktop_click / type / set-value / select / toggle / scroll / press …`：对 ref 执行动作，**默认 headless**（不动鼠标、不抢焦点）
- `desktop_mcp`：把全部命令作为 MCP 工具挂给 Agent

插件在 pi Chat 里不直接暴露 75 个原始工具，而是收成常用的扁平工具，并把原始 MCP 声明隐藏：

- `agentdesktop_list_windows`
- `agentdesktop_snapshot`
- `agentdesktop_find`
- `agentdesktop_click`
- `agentdesktop_type`
- `agentdesktop_set_value`
- `agentdesktop_select`
- `agentdesktop_toggle`
- `agentdesktop_press`
- `agentdesktop_focus_window`
- `agentdesktop_launch`
- `agentdesktop_wait`
- `agentdesktop_status`

## 3. 权限

macOS：

- **辅助功能**（必须）：命令面板运行「打开 Agent Desktop 权限引导」，或在「系统设置 → 隐私与安全性 → 辅助功能」给 Cockpit Harness 打开
- **屏幕录制**（可选）：只有截图需要；本集成只用可访问性树，不需要截图

Windows / Linux：

- Windows 10 1809+（x64 / ARM64），依赖 UI Automation
- Linux Ubuntu 24.04+（x86_64 / aarch64），依赖 AT-SPI（X11 / Wayland）

## 4. 执行层纪律

- 先 `agentdesktop_snapshot` 拿 `@snapshot:ref`，再 `agentdesktop_click` / `agentdesktop_type`；**ref 只属于那次快照**，UI 变了必须重拍
- 默认 headless（不动鼠标、不抢焦点）；不需要截图，读可访问性树
- 拿不到窗口先 `agentdesktop_list_windows`，用 `windowId` 限定（同名 Electron 应用尤其需要）
- 快照可能含私人内容：不贴日志、不外传、不写进提交信息
- 画布 / 游戏 / 自绘界面没有可访问性树时，改用 DeskDive 的视觉工具

## 5. 验证

```bash
agent-desktop status                     # accessibility 应为 granted
agent-desktop list-windows               # 找目标窗口 id（只打印 app_name，不打印标题）
agent-desktop snapshot --window-id <id> -i --compact | head -c 300
```

或在 Cockpit 命令面板运行「Agent Desktop 状态体检」。

## 6. 明确未做

- 不把 CLI 二进制打进 Electron 安装包（体积 + 原生二进制 + 权限提示）
- 不默认开启；读取任意窗口属于敏感能力
- 不提供单独的桌面操作面板；Agent 通过 `agentdesktop_*` / MCP 工具调用
- 不做跨主机（远端 run 不挂载）
