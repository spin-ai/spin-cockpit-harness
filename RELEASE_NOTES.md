# Cockpit Harness v0.4.0

0.3.0 之后的累计变更。Cockpit Harness 是一个多 Agent 编排工作台：**Chat 分派任务 → project 下开 Terminal → Agent 执行 → 看板看状态 → 确认后进 TODO LIST**。

> ⚠️ Alpha：数据库结构、IPC 与 UI 仍可能调整。升级前请备份本地数据。

## 下载

在下方 Assets 中选择对应平台：

- **macOS（Apple Silicon / arm64）**：`Cockpit.Harness-0.4.0-arm64.dmg`
- **Windows（x64）**：`Cockpit.Harness.Setup.0.4.0.exe`
- **Linux（x86_64）**：`Cockpit.Harness-0.4.0.AppImage`

安装前请确认平台；`SHA256SUMS.txt` 可用于校验。

### 安装提示

- **macOS**：构建未签名/未公证。首次打开如被拦截，右键 App → 打开，或执行：
  ```sh
  xattr -dr com.apple.quarantine "/Applications/Cockpit Harness.app"
  ```
- **Windows**：未签名，SmartScreen 可能提示；选择「更多信息 → 仍要运行」。
- **Linux**：
  ```sh
  chmod +x "Cockpit.Harness-0.4.0.AppImage"
  ./Cockpit.Harness-0.4.0.AppImage
  ```

## 这版包含

- **知识检索多了 Rust SAG2 内核（可选）**：`sagd` sidecar 随包，设置 → 数据里可把「检索内核」切成 `rust`；SAG2 多跳 + 拒答闸门 + 决策缓存，失败自动回退 Node 单轮检索。默认仍是 `node`（零回归）；49 题闸门 R@10 0.7642 / 多跳 +13.8% / 负样本 100% / p50 ≈8ms
- **快捷键有了唯一来源**：46 条定义集中在 `src/shortcuts.ts`，设置页清单由表生成、键帽按平台显示；补齐 `⌘⇧T` 重开标签、`⌘B` / `⌘⇧E` 窗格开合、`⌘⇧↵` 最大化窗格、预览 `⌘F` / `⌘[` `⌘]`、`⌘K` 面板可直接跳文件
- **密钥不再进登录钥匙串**：模型密钥 / IM token / 插件 secret 用 AES-256-GCM 存在本机 `secret.key`（0600），重装不再每次输入登录密码；老数据启动时一次性迁移
- **演示文稿**：几何门禁（越界 / 溢出 / 压字 / 栅格）+ DeckCraft 实渲染校验，10 种版式换成 token 驱动
- **插件面板**：插件可在工作台右侧开 panel / page；GridCraft（选中单元格 → Chat）、DeckCraft 接入
- **需求管理 M0**：RR → IR → SR → US 四层、追溯矩阵、验收与状态闸门；支持按项目裁掉中间层
- **群聊与审批**：会话内查找、回合轨、逐成员停止；审批前告知执行体的审批档，无人值守时按拒绝收尾
- **小龙（全局助手）**：任意页面可拉开，模型可切换，改设置要先确认再应用
- **文档与设计规范**：需求 / 架构收敛为单一事实源，`npm run verify:design` / `verify:docs` / `verify:shortcuts` 可查

## 已知限制

- SAG2 内核默认关闭；远程决策模型未启用（需显式开启且过校准闸门），`kb.db` 的写权仍在 Node
- macOS 仅提供 Apple Silicon 构建；Linux 为 x86_64
- 未做 Developer ID 签名与公证、自动更新；本机开发可用 `npm run sign:setup` 建稳定自签身份

## 反馈

- Bug / 功能建议：[Issues](https://github.com/spin-ai/spin-cockpit-harness/issues)
- 安全问题：请按 [SECURITY.md](https://github.com/spin-ai/spin-cockpit-harness/blob/main/SECURITY.md) 私下报告

## License

MIT。第三方依赖与 dsh 运行时许可见 [THIRD_PARTY_NOTICES.md](https://github.com/spin-ai/spin-cockpit-harness/blob/main/THIRD_PARTY_NOTICES.md)。
