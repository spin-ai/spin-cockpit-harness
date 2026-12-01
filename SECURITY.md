# Security Policy

## Supported versions

当前仅维护最新的 **Alpha** 版本。旧版本不保证安全更新。

| Version | Supported |
|---|---|
| `0.2.0-alpha.x` | ✅ |
| 更早版本 | ❌ |

## Reporting a vulnerability

**请不要在公开 Issue 中报告安全问题。**

请通过 GitHub 的私密漏洞报告：

<https://github.com/spin-ai/spin-cockpit-harness/security/advisories/new>

报告时请尽量包含：

- 影响版本 / 平台
- 复现步骤或 PoC
- 影响范围（本地文件、IPC、预览 webview、Agent 执行等）
- 是否能在无用户交互下触发

维护者会尽力在 72 小时内确认，并在修复后与你协调披露时间。

## 本机密钥存储

模型密钥、IM token、插件 secret 用 AES-256-GCM 加密存在 `userData/secret.key`（目录 0700、文件 0600），`electron/secret-store.mjs`。

- 保护「其他用户」和「拷走的备份」；**同一用户下的其他进程可以解密**。
- 为什么不用 macOS 钥匙串（`COCKPIT_SECRET_STORE=keychain` 可切回）：钥匙串 ACL 按应用签名身份认人，本地构建每重装一次签名就变，于是每次都弹登录密码 —— 取舍见 `docs/guides/USAGE-local-signing.md`。
- 不要把 `secret.key` 一起备份 / 同步到别的机器后继续用；换机请重新填密钥。

## Scope

Cockpit Harness 是本地优先的 Electron 应用，重点关注：

- 渲染进程 / preload / IPC 的权限边界
- 文件操作是否被限制在项目根目录内
- 预览 webview 的 sandbox / nodeIntegration / preload 隔离
- Agent 输出被当作 HTML/Markdown 渲染时的注入风险
- 本地 SQLite / 用户数据目录的读写

## 不在 scope 内

- 第三方 Agent CLI（`dsh` 等）本身的安全问题，请向对应项目报告
- 用户主动粘贴/执行的命令造成的本机影响
- 未签名开发构建在 macOS/Windows 上的系统警告
