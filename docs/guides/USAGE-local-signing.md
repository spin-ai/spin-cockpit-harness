> 层：指南 · 状态：已落地 · 核对：2026-11-29 · 覆盖：本地自签名，让钥匙串密码只问一次（safeStorage 与 ad-hoc 签名身份）

# 本地签名：为什么每次重装都要输一次登录密码

## 1. 现象

重装 / 更新渲染层后第一次启动，macOS 弹：

> Cockpit Harness 想要使用你储存在钥匙串的 “spin-cockpit-harness Safe Storage” 中的机密信息。若要给予许可，请输入“登录”钥匙串的密码。

点「始终允许」也没用——下次重装照样弹。

## 2. 原因（三段，缺一不可）

| 环节 | 事实 | 锚点 |
|---|---|---|
| 密钥存在哪 | Electron `safeStorage` 把加密密钥存进登录钥匙串，条目名 `<app 名> Safe Storage`；模型密钥、插件 secret 都用它加解密 | `electron/main.mjs` 的 `seal` / `open` / `engineSeal` / `PluginHost({ seal, open })` |
| 钥匙串认谁 | 条目 ACL 认的是**应用签名身份**：正规签名 = 证书 + bundle id；ad-hoc 签名 = 本次构建的 CDHash | macOS Keychain |
| 我们签了什么 | `build.mac.identity` 是 `null`，`install-mac.mjs` 每次装完补一次 `codesign --sign -`（ad-hoc）；`install-renderer.mjs` 换完 `app.asar` 干脆没重签 | `package.json` → `build.mac`、`scripts/install-mac.mjs`、`scripts/install-renderer.mjs` |

所以每换一次包，钥匙串眼里都是「一个新应用」，只能再问你一次密码。`--deep` 也好、清 quarantine 也好，都改变不了这一点。

## 3. 解法：用一张**稳定**的自签名证书签本地构建

```bash
npm run sign:setup     # 一次性：在登录钥匙串里建「Cockpit Local Dev」证书
```

之后 `node scripts/install-mac.mjs` 和 `node scripts/install-renderer.mjs` 都会自动用它重签（`scripts/dev-signing.mjs` → `signWithFallback`），签名身份从「本次构建的 CDHash」变成：

```
designated => identifier "ai.cockpit.harness" and certificate leaf = H"9fc7d698…"
```

证书和 bundle id 不变，身份就不变 —— 钥匙串**允许一次就够了**。

### 预期的最后两次弹窗

1. 从 ad-hoc 换成证书签名时，身份变了 → 还会弹一次；
2. 在那次弹窗里点**始终允许**（不是「允许」）。

之后（只要不换证书名、不换 bundle id）重装 / 换渲染层都不会再问。

### 已经装好的应用想立刻生效

```bash
osascript -e 'tell application "Cockpit Harness" to quit'   # 先退出，签名要在不运行时做
npm run sign:local                                          # 签 /Applications/Cockpit Harness.app
```

（更省事的做法：下次 `npm run dist:mac` 或 `npm run install:renderer` 时它自己就签了。）

## 4. 边界与坑

- **只给本机开发包用**：自签不能公证，发布包该走 Developer ID + notarization，不要拿它顶替。
- **换证书名 = 换身份**：`COCKPIT_SIGN_IDENTITY` 或脚本里的默认名 `Cockpit Local Dev` 一改，钥匙串会再问一次。
- **改了 `appId` 也会再问一次**（identifier 变了）。
- **p12 的口令不是你的登录密码**：`dev-signing.mjs` 导出 p12 时用的是固定口令 `cockpit-local-dev`，只活在临时目录里，导入钥匙串后立刻删除；`security import` 不接受空口令（会报 `MAC verification failed`），所以不能省。
- **不要在 CI / 无钥匙串环境用 `--use-mock-keychain`**：那等于把 `safeStorage` 降级成可预测口令，只适合一次性调试，不进产品。
- 签名在 `codesign --verify --deep --strict` 通过后才算成功；失败会回落 ad-hoc 并提示「下次重装还会再问一次」，不会阻断安装。

## 5. 回归判据

```bash
npm run sign:setup                                        # 第二次跑应输出「已有签名身份」
codesign -d -r- "/Applications/Cockpit Harness.app" 2>&1 | grep designated
# 期望：identifier "ai.cockpit.harness" and certificate leaf = H"…"
```

1. 连续两次 `npm run build && node scripts/install-renderer.mjs`：第二次启动**不再**弹钥匙串密码；
2. 设置里的模型密钥在重装后仍然可用（`safeStorage` 解的是同一条钥匙串条目）；
3. `npm run dist:mac` 之后 `codesign --verify --deep --strict` 仍然通过。
