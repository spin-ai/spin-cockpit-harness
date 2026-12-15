---
name: deskdive
description: "DeskDive 桌面操控：看屏幕（desktop_observe）、点击/输入/滚动（desktop_act）、在画面上标注（overlay_annotate）、急停与暂停恢复。触发：deskdive / 帮我看一下当前屏幕 / 帮我点一下 / 桌面操作 / 操控我的电脑。"
---

# DeskDive 桌面操控

DeskDive 是原生 Rust 的桌面操控代理，通过本地 stdio MCP 提供工具。Cockpit 插件 `ai.cockpit.deskdive` 会自动把 `deskdive mcp` 注册给 pi；除非用户明确要求，**不要修改任何宿主的 MCP 配置文件**。

## 工具（直接用扁平工具，不要拼 MCP 原始 JSON）

插件已经把这些简单工具直接注册给当前会话（原始 `mcp__deskdive__*` 已隐藏，不需要也不应该自己传 envelope）：

- `deskdive_observe`：抓当前屏幕，返回 PNG + 几何信息；可选 `maxWidth` / `maxHeight`。
- `deskdive_open`：`{ url }` 打开网址（默认浏览器）、`{ app }` 启动应用、`{ window }` 聚焦窗口；三选一。
- `deskdive_click`：`{ x, y, button?, count? }`，坐标是相对抓屏的 **0..1**。
- `deskdive_type`：`{ text }` 输入文字。
- `deskdive_key`：`{ chord: ["CMD", "SPACE"] }` 按键组合（大写）。
- `deskdive_scroll`：`{ x, y, delta }` 滚动。
- `deskdive_status` / `deskdive_stop`：查看状态 / 急停。

典型用法：

- 打开 Bing 搜索：`deskdive_open({ url: "https://www.bing.com/search?q=..." })`，**一步完成**，不要用 osascript、不要用 bash `open`。
- 要点某个位置：先 `deskdive_observe()` 看屏幕，再用 `deskdive_click({ x, y })`（x/y 用像素除以图片宽高得到 0..1）。
- 需要输入：`deskdive_key({ chord: ["CMD", "L"] })` → `deskdive_type({ text: "..." })` → `deskdive_key({ chord: ["ENTER"] })`。

### 报错时怎么处理

- 看到 `CGPreflightScreenCaptureAccess`：Cockpit Harness.app 缺 **屏幕录制** 权限。
- 看到 `CGPreflightPostEventAccess`：Cockpit Harness.app 缺 **辅助功能** 权限（输入注入）。

这两种情况只提醒用户在「系统设置 → 隐私与安全性」授权并**重启应用**，然后停止本轮，不要反复重试。

**不要用 bash / python 自己启 `deskdive mcp`、写临时 MCP 客户端、或者用 `osascript` / `screencapture` 绕路**：工具报权限错就把原文发给用户。

## 安全规则

- **破坏性动作**（删除、提交、清空、发送等）会停在本地 `Confirm action?`，必须由用户在桌面点确认；**不要尝试绕过、重复提交或改用其它工具代做**。
- 用户移动鼠标 / 按键即可接管；连按两次 `Escape` 或点 HUD `Stop` 会停止。agent 自己停用 `session_stop`。
- 抓屏可能包含密码、聊天记录、Token；不要把整张截图无必要地贴进聊天或报告，只摘取完成任务所需的区域/文本。
- 没看到画面就不猜坐标：先 `desktop_observe`，再根据返回几何和目标位置操作。

## 安装与体检

插件命令「安装 / 更新 DeskDive」会从 GitHub Release 下载平台二进制并校验 SHA256，安装到 `~/.local/bin/deskdive`（Windows：`%LOCALAPPDATA%\DeskDive\bin\deskdive.exe`）。

排查环境：

```sh
deskdive doctor --json
# 或 Cockpit 命令「DeskDive 环境体检」
```

模型配置放在 `~/.config/deskdive/env`（`DEEPSEEK_API_KEY` / `GEMINI_API_KEY`，权限 600）或 `--config deskdive.example.toml`；不要把密钥写进项目或 git。

## 直接命令行（可选）

```sh
deskdive run --text-only --prompt "Describe the active window."
deskdive mcp --print-config
```

原项目：https://github.com/lymvista/DeskDive （MIT OR Apache-2.0）
