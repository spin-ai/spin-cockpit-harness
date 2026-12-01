> 层：指南 · 状态：已落地 · 核对：2026-11-30 · 覆盖：本地密钥存储与签名：为什么重装不再要钥匙串密码，以及为什么单靠签名做不到

# 重装不再输钥匙串密码

## 1. 现象

重装 / 换渲染层后第一次启动，macOS 弹：

> Cockpit Harness 想要使用你储存在钥匙串的 “spin-cockpit-harness Safe Storage” 中的机密信息。若要给予许可，请输入“登录”钥匙串的密码。

点「始终允许」也没用，下次重装照样弹。

## 2. 原因

| 环节 | 事实 |
|---|---|
| 密钥存在哪（旧） | Electron `safeStorage`（= Chromium OSCrypt）把加密密钥放进登录钥匙串，条目 `<app 名> Safe Storage` |
| 钥匙串认谁 | 条目 ACL 认**应用签名身份**。本地构建要么 ad-hoc（身份 = 本次构建的 CDHash），要么自签名证书 |
| 为什么签名救不了 | 实测（2026-11-30）：自签名证书签的包，即使先点了「始终允许」并重新签名安装，钥匙串**仍然**再问一次（`codesign -d -r-` 显示的是稳定的 `identifier "ai.cockpit.harness" and certificate leaf = …`，但 macOS 不拿它做 ACL 基准）。ad-hoc 更不可能稳定。只有 Apple 签发的证书（带 Team ID）才谈得上「记住这个应用」 |

所以只要应用每次重装都去摸钥匙串，这个问题就没有廉价解。

## 3. 现在的做法：不碰钥匙串

| 改动 | 位置 |
|---|---|
| 密钥改存 `userData/secret.key`（AES-256-GCM，目录 0700 / 文件 0600） | `electron/secret-store.mjs` |
| 设置里的密钥（`dshEnv` / IM token）、插件 secret、知识库引擎密钥都走它 | `electron/main.mjs` 的 `encSecret` / `decSecret` / `engineSeal` / `engineOpen`、`PluginHost({ seal, open })` |
| 启动时带 `use-mock-keychain`：Chromium 的 OSCrypt（cookie / safeStorage）一初始化就会问钥匙串，干脆让它用固定 mock key | `electron/main.mjs` 顶部 |
| 老的 `enc:`（钥匙串加密）**一次性迁移**成 `enc2:`（本机密钥），迁完这条路径不再出现 | `migrateLegacySecrets()` |

**迁移只发生一次**：升级后第一次启动还会弹一次钥匙串密码（要解老值），点「允许」即可；之后把 `enc:` 全部改写成 `enc2:`，重启/重装都不再问。
如果那次点了「拒绝」：老密钥读出来是空，日志会写「还有 N 条旧密钥没迁移」，在设置里重填即可；其余功能不受影响。

### 想继续用钥匙串

```bash
COCKPIT_SECRET_STORE=keychain npm start     # 回到 safeStorage（会重新开始每次重装问密码）
```

注意：这条路径下不会带 `use-mock-keychain`，否则 `safeStorage` 也会变成 mock key。

## 4. 签名还要不要

**要，但目的不是省密码**：

- `install-mac.mjs` / `install-renderer.mjs` 必须重签（换 `app.asar` 会破坏外层签名；不重签 macOS 会每次重新验完整性，启动变慢）；
- 用**稳定的自签身份**比 ad-hoc 好：`npm run sign:setup` 建一次「Cockpit Local Dev」并加入代码签名信任设置，`security find-identity -v -p codesigning` 能看到 valid identity；
- 它是将来真要上 Developer ID / 公证的前提演练，也避免「签名无效」被 Gatekeeper 报错。

```bash
npm run sign:setup     # 一次性：建证书 + 加信任（find-identity -v 能看到才算成功）
npm run sign:local     # 给已装的 /Applications 包补签（先退出应用）
```

## 5. 取舍（写清楚，别当没发生）

- `secret.key` 保护的是「**别人**」：其他用户、从别处拷走的备份读不出密钥。**同一用户下的其他进程可以读**（文件是 0600，进程以你的身份跑就能读）。
- 钥匙串能挡住后者，但代价是每次重装一次密码 —— 这是这次换掉它的全部理由。这不是「更安全」，是「安全边界换了个位置」。
- `use-mock-keychain` 让 Chromium 自己的 cookie 加密用固定 key：预览站点的登录态会失效一次，同用户进程也能解。预览 cookie 属于低价值数据，可以接受；模型密钥 / IM token 用的是我们自己的 AES 密钥，不受它影响。
- 发布包仍应走 Developer ID + 公证，自签只服务本机。

## 6. 回归判据

```bash
npm test -- secret-store     # 往返 / 0600 / 跨实例 / 篡改 / 老 enc: 迁移
ls -l ~/Library/Application\ Support/spin-cockpit-harness/secret.key   # -rw-------（0600）
```

1. 连续两次 `npm run build && node scripts/install-renderer.mjs`：**都不再**弹钥匙串密码；
2. 重装后设置里的模型密钥仍然可用（`enc2:` 解出来还是原来的 key）；
3. `log show --last 5m --predicate 'process == "securityd" AND eventMessage CONTAINS "displaying keychain prompt"'` 没有新记录；
4. `npm run pack && node scripts/install-mac.mjs` 之后 `codesign --verify --deep --strict` 通过。
