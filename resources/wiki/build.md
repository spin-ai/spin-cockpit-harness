# 构建与发布

## 开发

```sh
npm install
npm run dev          # Vite + Electron
npm run docs:dev     # 文档站（GitHub Pages 同款，:5198）
# 或
npm run build && npm start
```

前置：本机至少有一个可用的 Agent CLI（启动时会自动探测 `dsh / pi / claude / codex / opencode`）并配好模型。纯聊天走内置 pi，不需要 dsh；`dsh` 只在任务 / Mission 的 ACP 执行时需要。

## 打包

```sh
npm run dist         # 当前平台的原生产物（先跑 bundle:pi 带上内置 pi 运行时）
npm run pack         # 只打目录，便于调试
npm run dist:system  # 不内置 pi，依赖目标机器安装
```

产物在 `release/`。macOS 默认 dmg，Windows 默认 NSIS，Linux 默认 AppImage。

## 内置 pi 运行时

![打包结构](./wiki/packaging.png)

*图：renderer / main / 运行时 / plugins 在发行包里的位置（图中旧标注的 dsh runtime 现在对应 pi 运行时）。*

`npm run bundle:pi` 把 `@earendil-works/pi-coding-agent` 的 RPC 运行时（`dist/bundle` 纯 JS + `package.json` + 动态依赖 `jiti` / `@silvia-odwyer/photon-node`，合计约 14MB）复制到 `resources/pi`，打包后进 `Contents/Resources/pi`。跨平台同一份，不需要目标机器装 pi 或 Node。主进程用 `ELECTRON_RUN_AS_NODE=1` 直接跑 `Resources/pi/dist/bundle/cli.js`。

纯聊天运行时优先级：

```text
设置里的 pi 路径 > 内置 pi（Contents/Resources/pi） > 系统 PATH 的 pi
```

**dsh 不再内置**：任务 / Mission 的 ACP 执行在 设置 → 执行 → 「dsh 可执行文件」指路径，或使用系统 PATH 里的 `dsh`。需要把 dsh 塞回包里时仍可手动：

```sh
npm run bundle:dsh   # PyPI wheel → resources/dsh
npm run smoke:dsh    # --version + ACP initialize + session/new
```

运行时优先级（dsh）：`设置里的可执行文件 > resources/dsh（手动 bundle 才有） > 系统 PATH`。

模型配置与凭据不打包；SSH 远端 run 使用远端自己的 dsh。

### 本地源码版 dsh

如果 PATH 里的 `dsh` 指向源码 checkout（例如 `~/.local/bin/dsh` → `deepseek-harness/apps/cli`），`~/.dsh/profiles` 会通过符号链接加载该 checkout 的包。只 install、不 build 时会出现：

```text
dsh exited 1
failed to import loader entry ... Cannot find module '.../lib/index.js'
```

修复：

```sh
cd /path/to/deepseek-harness
pnpm install
pnpm run build:artifacts
```

然后验证：

```sh
dsh --profile acp </dev/null
```

## 跨平台

```sh
npm run dist:mac
npm run dist:win            # x64 NSIS
npm run dist:linux          # 当前架构 AppImage
npm run dist:linux:x64
npm run dist:linux:arm64
```

- Windows 可以在 macOS 交叉打包（node-pty 使用 win 预编译）。
- Linux 的 node-pty 必须在 Linux 上重建；CI 使用原生 runner。
- macOS 产物需要签名 / 公证后才能正式分发。

## CI

`.github/workflows/build.yml` 在原生 runner 上执行：

```text
macos-14 / ubuntu-24.04 / windows-2022
  npm ci
  npx tsc --noEmit
  npm run bundle:dsh
  npm run smoke:dsh
  npm run dist        # 内部会跑 bundle:pi
  upload artifacts
```

`.github/workflows/pages.yml` 单独负责文档站：`resources/wiki/**`、`src/wiki/**`、`site/**`、`public/video/**` 或 `CHANGELOG.md` 有改动时触发，跑 `npm run docs:build` 并把 `dist-pages/` 部署到 GitHub Pages。

## 常用命令

```sh
npm run bundle:pi     # 内置 pi RPC 运行时 → resources/pi
npm run smoke:dsh     # dsh 冒烟（CI 仍会跑，手动 bundle:dsh 后可用）
npm run typecheck     # tsc --noEmit
npm run docs:build    # GitHub Pages → dist-pages/
npm run wiki:publish  # resources/wiki/*.md → GitHub Wiki
npm run verify:privacy # 真实账号 / 手机号 / 邮箱 / 本机路径 / 密钥
npm run test:e2e -- --suite=smoke  # UI 冒烟（需要调试端口）
```
