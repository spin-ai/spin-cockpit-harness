# Agent Desktop 插件

把 [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)（Apache-2.0）作为 Cockpit 内置插件接入。默认关闭，避免无感读取窗口内容。

## 它做什么

- 通过系统可访问性树（macOS AX / Windows UI Automation / Linux AT-SPI）读写桌面控件
- 默认 headless：按 ref 点击 / 输入，不移动真实鼠标、不抢焦点
- 插件给 pi 会话暴露扁平的 `agentdesktop_*` 工具（snapshot / find / click / type / set_value / select / toggle / press / launch / focus_window / wait / status）
- 插件启用后，本地 ACP run 的 `session/new` 也会挂载 `agent_desktop` MCP；旧的 `agentDesktopEnabled` 设置项已下线，统一由插件启停控制

## 使用

1. 插件市场 → 内置 → **Agent Desktop** → 启用
2. 命令面板运行「Agent Desktop 状态体检」或「安装 Agent Desktop CLI」
3. macOS 需要给 Cockpit Harness 打开「辅助功能」权限（通过命令「打开 Agent Desktop 权限引导」）
4. 新开会话后使用 `agentdesktop_snapshot` → `agentdesktop_click` 等工具

## 说明

- CLI 走外部安装（`npm install -g agent-desktop` / `brew install agent-desktop`），也可以直接用插件命令安装；不打包进安装包
- 快照可能包含私人内容：不要外传或写进提交信息
- 无界面节点/画布类应用可能没有可访问性树，这类场景用 DeskDive 的视觉/坐标能力
- 上游许可与声明：`skills/agent-desktop/LICENSE`
