# DeskDive 插件

把 [lymvista/DeskDive](https://github.com/lymvista/DeskDive)（MIT OR Apache-2.0）接入 Cockpit Harness：

- `contributes.skills`：`skills/deskdive`（桌面操控用法与安全约束）；
- `contributes.extensions`：`extensions/deskdive-mcp.ts`，给 pi 注册扁平的 `deskdive_*` 工具（observe / open / click / type / key / scroll / status / stop）；
- `main.mjs`：持有唯一一条共享的 `deskdive mcp` 子进程，通过本机回环 HTTP 桥（`~/.config/deskdive/cockpit-bridge.json`，0600）供所有 pi 会话共用（DeskDive 的 mcp 在本机不能多开）；还负责安装 / 更新二进制（GitHub Release + SHA256 校验）和 `deskdive doctor --json` 体检；
- 命令：「安装 / 更新 DeskDive」「DeskDive 环境体检」。

## 使用

1. 在插件市场确认内置插件 **DeskDive** 已启用。
2. 运行命令「安装 / 更新 DeskDive」（安装到 `~/.local/bin/deskdive`；Windows 为 `%LOCALAPPDATA%\DeskDive\bin\deskdive.exe`）。
3. 新开一条 Chat 会话，pi 会自动注册 `mcp__deskdive__*` 工具。
4. 需要模型 key 时按 DeskDive 文档写到 `~/.config/deskdive/env`，或在 `deskdive --config` 里配置。

## macOS 权限

从 Cockpit Harness 里调用 `deskdive` 时，屏幕抓取和输入注入沿用 **Cockpit Harness.app** 的系统权限：需要在「系统设置 → 隐私与安全性」里给它打开 **屏幕录制** 和 **辅助功能**（以及必要时 **输入监控**），然后重启应用。缺前者会报 `CGPreflightScreenCaptureAccess`，缺后者会报 `CGPreflightPostEventAccess`。终端单独跑 `deskdive run` 时则给终端应用开这些权限。

## 说明

- 二进制不写进仓库 / 安装包，按平台在插件命令里下载并校验。
- 抓屏 / 点击 / 人工确认门都在 DeskDive 自身进程；插件只负责安装与 MCP 接线。
- 上游协议与第三方声明见 `skills/deskdive/NOTICE`、`LICENSE-MIT`、`LICENSE-APACHE`。
