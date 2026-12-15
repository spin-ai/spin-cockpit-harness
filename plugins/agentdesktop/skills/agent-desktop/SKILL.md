---
name: agent-desktop
description: "Agent Desktop 桌面应用操作：通过系统可访问性树（AX/UIA/AT-SPI）headless 读取和操作窗口，snapshot 拿 @ref 后 click / type / set_value / select / toggle / press。触发：agent-desktop / 操作桌面应用 / 点击界面元素 / 填表单 / 看窗口控件。"
---

# Agent Desktop 桌面操作

Agent Desktop 读取系统可访问性树，不靠截图。默认 **headless**：按元素 ref 操作，不移动鼠标、不抢焦点。Cockpit 插件已经把它包成扁平工具，直接调用即可，不要用 bash 自己启 `agent-desktop mcp`。

## 标准循环

1. 不知道窗口时先 `agentdesktop_list_windows`（同名应用用 `windowId` 限定）。
2. `agentdesktop_snapshot({ app | windowId })` 拿可访问性树，每个可交互元素带 `@<snapshot>:eN` ref。
3. 对 ref 操作：`agentdesktop_click` / `agentdesktop_type` / `agentdesktop_set_value` / `agentdesktop_select` / `agentdesktop_toggle`。
4. 操作后重新 `agentdesktop_snapshot`（或 `agentdesktop_find`）验证结果；UI 变了旧 ref 会 `STALE_REF`。

常用工具：

- `agentdesktop_list_windows`：`{ app? }`
- `agentdesktop_snapshot`：`{ app?, windowId?, interactiveOnly?, compact?, skeleton?, maxDepth? }`
- `agentdesktop_find`：`{ app?, windowId?, role?, name?, text?, exact?, limit? }`
- `agentdesktop_click`：`{ ref }`
- `agentdesktop_type`：`{ ref, text }`
- `agentdesktop_set_value`：`{ ref, value }`
- `agentdesktop_select`：`{ ref, value }`
- `agentdesktop_toggle`：`{ ref }`
- `agentdesktop_press`：`{ combo, app?, windowId?, force? }`
- `agentdesktop_focus_window`：`{ app?, title?, windowId? }`
- `agentdesktop_launch`：`{ app, activate? }`
- `agentdesktop_wait`：`{ ms }`
- `agentdesktop_status`：权限与平台状态

## 纪律

- **ref 只属于那一次 snapshot**；页面/菜单变化后重新 snapshot，不要拿旧 ref 硬点。
- 默认 headless；只有用户明确允许物理输入时才用 `--headed`（插件的 `press`/`click` 默认不会用 headed）。
- `agentdesktop_*` 只操作可访问性树；画布 / 游戏 / 自绘界面读不到节点时，改用 DeskDive 的视觉工具。
- 快照可能包含密码、聊天记录等隐私；只摘取任务需要的部分，不要外传或写进提交信息。
- 报权限错误时提醒用户到「系统设置 → 隐私与安全性 → 辅助功能」给 Cockpit Harness 授权并重启应用；不要用 bash 绕路。
