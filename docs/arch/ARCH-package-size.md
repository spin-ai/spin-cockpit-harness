> 层：架构 · 状态：已落地 · 核对：2026-11-29 · 覆盖：打包体积与瘦身（实测快照 v0.2.0-alpha.2，未随版本重测）

> **2026-12-14 更新**：打包不再内置 dsh（311MB），改为内置 pi agent 运行时 `Resources/pi`（约 14MB，`scripts/bundle-pi.mjs`）。
> 下文 309M 的 dsh 数字是 v0.2.0-alpha.2 的历史快照，留作「体积下限曾经在哪」的参考；当前安装包约 456MB（Electron + asar + pi）。

# 打包体积与瘦身

> 目标：**不改变功能与设计**，只去掉打包时的冗余。

## 1. 实测快照（macOS arm64, v0.2.0-alpha.2）

> 本节数字**只在 v0.2.0-alpha.2 量过一次**，未随 0.2.0-alpha.3 / 0.3.0 重测。判断「体积下限在哪、什么可以裁」仍适用；具体 MB 数不要直接引用，用时重新跑一次 `npm run pack` 并 `du -sh`。

| 产物 | 体积 | 说明 |
|---|---|---|
| `Cockpit Harness.app/Contents/Resources/dsh` | **309M** | 内置执行引擎（`dsh` 297M + `dsh-rg` 4.3M + helper）——这是体积下限，不可裁 |
| `app.asar` | 11M（原 93M） | 应用代码 + 主进程依赖 |
| `Contents/Frameworks` | 253M | Electron 45 本体（压缩后 dmg 约 100M） |
| dmg（内置 dsh） | **189M**（原 233M） | |
| dmg（瘦身，不带 dsh） | **112M** | `npm run dist:mac:slim` |

## 2. 做了什么

### 2.1 渲染层依赖移入 devDependencies（最大收益：asar −45M）

渲染进程的依赖由 Vite 打进 `dist/`，运行时**不需要** `node_modules` 里的原件：

```
react, react-dom, marked, dompurify, turndown, turndown-plugin-gfm,
@tiptap/*, @codemirror/*, @lezer/*, @xterm/*, grapesjs, codemirror,
@fontsource-variable/geist(-mono)
```

主进程真正需要的只有两项，保留在 `dependencies`：

| 包 | 用途 |
|---|---|
| `node-pty` | 终端 pty |
| `adm-zip` | `electron/plugins/host.mjs` 安装插件包 |

`harness.db` 已从 `sql.js`（WASM）换成内置 `node:sqlite`：不再随包发 `sql-wasm.js` + `sql-wasm.wasm`。
`sql.js` 现在只在 `devDependencies`，供 `npm run db:bench` 做落盘基准对比。

### 2.2 打包排除清单（`build.files`）

```
!**/*.map            // 17M 的 sourcemap
!**/*.d.ts / .d.mts / .d.cts
!**/*.md
!**/{test,tests,__tests__,__mocks__,spec,specs,example,examples,bench,benchmark,benchmarks,docs,doc}/**
```

sql.js 已不随包发布，相关裁剪规则与 `asarUnpack` 的 wasm 条目一起移除。

### 2.3 electron-builder 配置

- `compression: "maximum"`（asar/zip 阶段）
- `electronLanguages: ["en", "zh_CN"]`（裁掉其它语言资源）
- dmg 用默认 UDZO；试过 `ULFO`（lzfse）反而更大（205M vs 189M），已回退

## 3. 瘦身版（不带 dsh）

`resources/dsh` 会被 `extraResources` 无条件带入，所以瘦身脚本在构建期间把它临时挪走：

```bash
npm run dist:mac:slim   # → release-slim/Cockpit Harness-0.2.0-alpha.2-arm64.dmg（112M）
npm run dist:slim       # 只出未压缩 app
```

前提：目标机 PATH 里有 `dsh`（或设置里指定可执行文件）。

## 4. 还试过但没采用的

| 方案 | 原因 |
|---|---|
| dmg 用 lzfse (ULFO) | 实测反而大 16M |
| 运行期解压 dsh | 改变启动路径与首启行为，违背「不改变设计」 |
| 去掉 `LICENSES.chromium.html` | 合规要求，5.3M 保留 |
| 把 dsh 换成 PyPI wheel 动态下载 | 需要联网与校验流程，属功能变更 |
