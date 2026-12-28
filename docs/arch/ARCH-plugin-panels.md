> 层：架构 · 状态：部分落地 · 核对：2026-12-24 · 覆盖：可安装插件面板与整页、下载与更新、工作台分栏、通用元素上下文、插件详情、DeckCraft 引擎

# 架构 · 插件面板与工作台（Plugin Panels）

**一句话**：把插件 UI 从「整页视图」扩成「可安装的面板」，工作台负责把面板放在 Chat 右侧；Chat、任务、元素上下文留在 App，插件只贡献工具面。

## 插件详情（2026-12-24，对标 ZCode PluginStoreDetailView）

- 插件市场（插件页）点击插件行（或 Enter/Space）进入内联详情（`src/components/PluginDetail.tsx`）；设置 → 插件 → 行内「详情」复用同一组件，不另造弹窗。
- Hero：图标 / 名称 / slug / 版本 / 内置或社区 / 启用状态 / 描述 / 来源（publisher、平台、包大小）；动作：打开视图、配置（带 `pluginId` 跳到设置并聚焦）、启用开关、卸载（社区插件，确认后 `pluginRemove`）；未安装目录项显示安装。
- 能力清单：视图（位置 / 原生标记 / 打开）、对话命令（`/id` + 标题 + 说明）、Agent 技能与扩展路径、订阅事件、可配置项。
- 权限：逐条显示权限 key + 人话说明；信息区：插件 ID / 版本 / 引擎要求 / API 版本 / 来源 / 下载地址 / 安装位置 / 安装时间 / 最近运行 / 激活时机；`lastError` 以错误条展示。
- 单一面 + hairline 分隔，不叠卡片；未安装社区条目也能先看权限与描述再安装。

## 0. 结论

- **可做**，分三层：插件包（装）/ 工作台面板（放）/ Host 桥（连）。
- **Chat 不放进插件**：`TaskChat` 是 App 的，插件拿不到，也不需要拿。截图里的「左 Chat、右工具」是工作台布局。
- **DeckCraft 只是第一个消费者**，不是特例：面板能力对所有插件开放；DeckCraft 的 35MB wasm 由 App 托管，不塞进插件包。
- **MVP 4–6 周**：P0 面板运行时 + 本地 zip 安装，P1 工作台分栏，P2 上下文 + 文件桥 + DeckCraft 面板，P3 远程下载/签名，P4 Chat 改稿。

## 1. 目标与非目标

### 目标

1. 插件从插件市场/本地 `.cockpit-plugin` 安装、启用、禁用、卸载、更新。
2. 插件的 `workbench.panel` 视图出现在工作台右侧，和 Chat、任务栏同屏。
3. 面板可以选中 deck 元素，把 `ElementContext` 带进 Chat；Chat 能用 MCP 工具改这份 deck。
4. 面板崩溃、权限被拒、插件被卸载时，工作台不受影响。
5. 中文预览由我们自己的渲染层负责；DeckCraft 只做无头编辑引擎。

### 非目标（v1 不做）

- 把 DeckCraft 的完整 ribbon 编辑器嵌进面板（web 构建没有简体中文字体，中文会显示成方框）；GridCraft 的 ZCode MCP Apps 面板已作为独立社区插件落地。
- 把 Chat 嵌进插件 iframe。
- 插件直接拿 Node / 文件系统 / 任意进程。
- 远程市场自动更新（P3 才做，且默认手动确认）。
- 任意第三方插件直接上 rail；插件视图仍从插件市场进入。

## 2. 现状与差距

| 能力 | 现状 | 差距 |
|---|---|---|
| 插件 UI | 只有 first-party React 整页；第三方 iframe 是 P2 | 没有 `plugin://`、iframe host、RPC |
| 视图位置 | `contributes.views.location = main` | 没有 `workbench.panel` / sidebar |
| 安装 | `installFromZip` / `installFromFolder`（本地） | 没有 URL 下载、签名、原子升级/回滚 |
| Chat | `TaskChat` 在 App 内；插件只有 `chat.draft` | 插件不能拥有 Chat，也不需要 |
| 元素上下文 | `ElementContext` 只描述 DOM 元素 | 需要通用 `PluginElementContext`（§3.5） |
| 文件 | `fs.readProjectFile` 只读文本；`writeProjectBinary` 可写 | 缺 `fs.readProjectBinary` |
| 工作台 | `TerminalPanel` 是单面标签，Chat 是一个 tab | P1 已用 `PluginWorkbench` 覆盖：Chat 常驻 + 右侧 panel；终端面板保持挂载 |
| Deck 编辑 | DeckCraft web 可无头跑 `file.openBytes / slide.inspect / text.set / file.saveBytes` | 没有 App 侧引擎服务与 MCP 桥 |

## 3. 架构

```
.cockpit-plugin (zip)
  manifest.json + main.mjs + ui/
        │ 安装 / 校验 / 解压
        ▼
userData/plugins/<id>@<version>/
        │ plugin://<id>/ui/index.html
        ▼
工作台（App 级，React）
  TaskPane 320 │ Chat 400 │ PluginPanel 1fr
                              │ postMessage RPC
                              ▼
                     Host（main）
                     ├─ ui.context.set / clear
                     ├─ fs.readProjectBinary / writeProjectBinary
                     └─ deck.open / inspect / apply / save
                              │
                              ▼
                     Deck engine（App 托管，隐藏）
                     DeckCraft web + 35MB wasm
```

### 3.1 插件包

```
com.example.deckcraft/
  manifest.json
  main.mjs              # 可选：命令 / API / 后台任务
  ui/
    index.html
    app.js
    style.css
    assets/…            # 若插件自带引擎才需要
```

- `main.mjs` 仍跑在 utilityProcess；UI 跑在 `plugin://<id>/` iframe。
- UI 不能读 Node / 文件系统；所有数据走 Host RPC。
- 插件包只信任 manifest 声明的入口；`ui/entry` 必须在包内，禁止 `../`。
- 内置插件走 `extraResources`；用户安装走 `userData/plugins`，同名以用户版优先（沿用现有发现规则）。

最小 manifest：

```json
{
  "id": "com.artcraft.deckcraft",
  "slug": "deckcraft",
  "name": "DeckCraft",
  "version": "0.19.1",
  "apiVersion": 1,
  "engines": { "cockpit": ">=0.4.0" },
  "main": "main.mjs",
  "permissions": ["ui:panel", "ui:context", "fs:project", "deck:engine"],
  "contributes": {
    "views": [{
      "id": "deckcraft.panel",
      "title": "DeckCraft",
      "location": "workbench.panel",
      "entry": "ui/index.html",
      "icon": "deck"
    }]
  }
}
```

整页工具把 `location` 换成 `workbench.page`（例如 Jupyter / Typst / CAD），同一 manifest 也可以放两个 view。

### 3.2 工作台面板

- `contributes.views[]` 增加 `location`，两种：
  - **`workbench.panel`**：Chat 右侧，适合预览 / 轻改（DeckCraft、Excalidraw）。
  - **`workbench.page`**：整页 tab（Jupyter、Typst、CAD），不挤进 600px 右栏；Chat 从原工作台 tab 使用，或由任务页打开。
- 同一插件可以同时提供 panel + page 两个 view（例如 DeckCraft 预览 panel + 完整编辑器 page）。
- 打开方式：插件市场「打开面板 / 打开页面」、插件命令、任务产物旁的「编辑」、`ui.openPanel` / `ui.openPage`。
- 布局：
  ```
  rail 56 │ TaskPane 320 │ Chat 400 │ splitter │ PluginPanel
  ```
  Chat 始终可见；面板可关闭、可多 tab、可拖宽、可最大化。没有面板时保持现有工作台单面布局。
  `workbench.page` 走工作台的整页 tab（和终端 / 预览同级），不占右栏；重工具优先用 page。
- 状态：`workbenchPanels: { pluginId, viewId, kind: panel|page, taskId?, width }`；按项目/任务持久化。切换任务时默认保留面板（同一文档），用户手动关闭。
- 生命周期：首次打开懒加载 iframe；切走用 `display:none` 保活；关闭即销毁；崩溃只挂面板，显示重载。
- 主题：Host 通过 RPC 推送 `data-theme` 与 CSS 变量；插件自己写样式，不 import App CSS。
- 键盘：面板获得焦点时，⌘S / ⌘W / Esc 先给面板；Host 只处理面板没消费的快捷键。

### 3.3 Host RPC

UI → Host（`postMessage`，request id + 超时）：

| 方法 | 参数 | 返回 | 权限 |
|---|---|---|---|
| `panel.ready` | `{ viewId }` | `{ theme, locale }` | `ui:panel` |
| `ui.context.set` | `PluginElementContext` | `{ ok }` | `ui:context` |
| `ui.context.clear` | `{}` | `{ ok }` | `ui:context` |
| `fs.readProjectBinary` | `{ rel }` | `{ base64 }` | `fs:project` |
| `fs.writeProjectBinary` | `{ rel, base64 }` | `{ ok }` | `fs:project` |
| `deck.open` | `{ rel }` | `{ slideCount, missingFonts, lostSlides, warnings }` | `deck:engine` |
| `deck.inspect` | `{ slide? }` | `{ slides, shapes, notes }` | `deck:engine` |
| `deck.apply` | `{ command, params }` | `{ result }` | `deck:engine` |
| `deck.save` | `{ rel }` | `{ bytes }` | `deck:engine` |
| `panel.close` | `{}` | — | `ui:panel` |

Host → UI：

| 事件 | 时机 |
|---|---|
| `theme` | 界面亮暗变化 |
| `document.changed` | 插件文档保存 / Chat 改稿后（DeckCraft 也可发 `deck.changed`） |
| `panel.activate` | 切到该 tab |
| `panel.resize` | 拖宽结束（可选） |

约束：

- Host 校验 `event.source === iframe.contentWindow`，只接受已注册面板。
- 方法白名单、参数 schema、超时、限流；未知方法直接拒绝。
- 文件路径必须落在项目根内；二进制 ≤64MB；`deck.*` 只能访问当前面板打开的 deck。
- UI 不接收任意 HTML/脚本注入；所有回传文本按纯文本处理。

### 3.4 Deck 引擎

**当前决策（2026-11-29）：插件自带**，App 不打包 35MB。

插件市场/下载安装负责把 `deckcraft-web`（或原生 CLI）放进插件包；`plugin://` 只服务该插件目录。App 托管保留为备选（CJK 预览、多面板共享引擎时再切）。

插件自带时的约束：

- 插件 iframe 需要 `allow-same-origin` 才能让包装页访问同源的嵌套 DeckCraft；`plugin://` 是独立 origin，父页面仍是 App 的 origin。
- DeckCraft web UI 没有简体中文字体，中文会显示成方框；要么插件包带 CJK 字体的重编 wasm，要么用原生 CLI/桌面版。
- 文件打开/保存由插件包装页通过 `postMessage` 和 DeckCraft 的 `?host=parent` / `window.deckcraft` 完成；App 只提供 `fs.readProjectBinary` / `writeProjectBinary`。

App 托管（备选）：

- 隐藏 `BrowserWindow`（或 App 内的隐藏 iframe）加载 `deckcraft-web`；启动约 2–3s，35MB wasm；用一个实例服务所有面板。
- 只走命令 API：`file.openBytes → slide.inspect → text.set / text.replace / edit.select → file.saveBytes`，不打开 DeckCraft 的 ribbon UI。
- 中文：DeckCraft web UI 没有 CJK 字体，**不渲染它的 UI**；预览用我们自己的 SVG / 缩略图 + `slide.inspect` 的 box；文字数据是 Unicode，改和存不受字体影响。
- 退出：面板关闭不立刻销毁引擎（下次打开更快）；App 退出 / 空闲 10 分钟销毁。
- 失败：引擎起不来 → 面板降级为只读预览 + 提示；不影响 Chat。

替代方案（不推荐 v1）：

- 插件自带引擎：插件包 12MB / 解压 35MB+，且 iframe sandbox 不给 `allow-same-origin` 时，嵌套 DeckCraft 拿不到 `window.deckcraft`；要放宽沙箱或再写桥。
- 原生 CLI sidecar：184MB/平台，三平台打包签名重；中文和渲染正常，适合“在 DeckCraft 中打开”，不作为默认。

### 3.5 Chat 元素上下文（通用）

不要为每个插件新增一种 context；统一成一份：

```ts
export interface PluginElementContext {
  kind: "plugin-element";
  pluginId: string;
  viewId: string;
  label: string;              // “第 4 页 · 标题” / “画布 · 矩形 1” / “Cell 2 · Code”
  text: string;
  box?: { x: number; y: number; width: number; height: number };
  payload?: Record<string, unknown>; // Deck: { deck, slide, shapeId }；CAD: { layer, id }；Jupyter: { cell }
  source?: { file: string; line?: number };
}
```

- 面板点选元素 → `ui.context.set` → Host 只接受当前插件 / view 的 payload；`App.tsx` 写 `pendingContext`。
- `TaskChat` chip：`元素 · DeckCraft · 第 4 页 · 标题`；画布是 `元素 · Excalidraw · 矩形 1`；Jupyter 是 `元素 · Jupyter · Cell 2`。
- `electron/ui-context.mjs` 统一输出 `<plugin-context plugin="..." view="..." label="...">`，结构化字段用一行 JSON；payload 截断到固定长度，不塞整页 HTML。
- 发送后清 composer 的 context，但面板里的选中态保留。
- 用户点空处 / Esc / 关闭面板 → `ui.context.clear`。
- 各插件在自己的 prompt 段里解释 payload；Chat 不需要知道 Deck / 画布 / notebook 的内部模型。

### 3.6 安装、更新与权限

- **本地安装**：`installFromZip(file)` 已有；补 manifest `ui/entry` 校验、大小限制、版本比较、原子替换。
- **下载安装**（P3）：`installFromUrl(url)`：
  1. HTTPS 下载到临时文件（≤64MB）；
  2. 校验 SHA256 + ed25519 签名（公钥随 App）；
  3. 解压到 `userData/plugins/.staging/<id>@<ver>`；
  4. 校验 manifest、`ui/entry`、权限；
  5. 原子 rename 到 `userData/plugins/<id>@<ver>`；保留上一版；
  6. 重启/重载插件，失败回滚。
- **权限**：`ui:panel`、`ui:context`、`fs:project`、`deck:engine`、`net`；安装时逐项确认，禁用后撤回。
- **更新**：默认手动；显示版本与变更；不自动覆盖用户禁用的插件。
- **卸载**：删目录、清 panel 状态；如果面板正打开，先关面板再删。

## 4. 工作台布局与交互

```
┌ rail ─┬ TaskPane ─┬ Chat ─────────┬ splitter ┬ PluginPanel ──────────┐
│       │ 任务/项目  │ 消息 · 工具行  │          │ tab / 页面 / 选中信息  │
│       │ 插件市场   │ composer+ctx  │          │ slide + filmstrip     │
└───────┴───────────┴───────────────┴──────────┴───────────────────────┘
```

- 默认宽度：TaskPane 320 / Chat 400 / 面板吃剩余；拖 splitter 改 Chat 宽度，范围 320–560。
- 面板 tab 一行 chrome：插件名 + 状态 + 页面导航 + 保存 + `⋯`；不再叠工具栏。
- 没有安装：面板区显示空态「从插件市场安装 DeckCraft」；Chat 保持可用。
- 面板崩溃：面板区显示内联错误 + 「重载面板 / 查看日志」；工作台与 Chat 不动。
- 插件禁用：面板区显示「插件已停用」+ 去设置。
- 选中：slide 内元素 hover 虚线、选中实线 + 标签；底部一行写 `第 4 页 · 标题 · 24pt`。
- 保存：`⌘S` 或面板 primary；写回 `deck.pptx` 前检测 mtime，冲突时提示另存。

## 5. 数据流

```
安装 zip/URL
  → 校验/解压/权限确认
  → 插件市场「打开面板」
  → panel.ready → fs.readProjectBinary(deck)
  → deck.open(bytes) → deck.inspect
  → 用户点 shape → ui.context.set
  → Chat composer chip → 发送（带 context）
  → Agent 调 deck MCP 工具
  → deck.apply(text.set / text.replace)
  → deck.save(bytes) → fs.writeProjectBinary
  → panel 收到 document.changed → 重绘预览
```

没有 `deck` MCP 工具时，Chat 只能讨论选中元素；面板内的保存/编辑仍可用。P4 再接 Chat 改稿。

## 6. 安全

- iframe：`sandbox="allow-scripts allow-forms"`；不默认给 `allow-same-origin`。若插件确实需要嵌套自己的引擎，必须单独评审（`plugin://` 是独立 origin，仍要 CSP/白名单）。
- CSP：只允许 `plugin://<id>` 自身资源；禁止远程脚本、`eval`、top navigation。
- RPC：`event.source` + 方法白名单 + schema + 超时；面板 ID 与 plugin ID 绑定。
- 文件：路径必须落在项目根；二进制读写 ≤64MB；不暴露任意绝对路径。
- 引擎：App 托管，插件只能通过 `deck.*` 命令；不把 wasm 暴露给任意插件。
- 安装：签名/HASH；权限确认；失败回滚；插件不能静默升级。
- 崩溃：iframe `onerror` / 无响应 → 面板级降级；不阻塞主窗口。
- 审计：安装、权限变更、面板崩溃写插件日志（沿用 `userData/plugins/<id>/logs`）。

## 7. 中文与格式保真

- **DeckCraft web UI 没有简体中文字体**（源码 `theme.rs` 在 wasm 下不加载 CJK；`uifonts.rs` web 只用内嵌 face）。所以 v1 不嵌它的 UI，只做无头命令；预览用我们自己的 SVG/缩略图。
- 中文文字数据、保存、形状/备注都正常（已实测：6/6 页、shape 数一致、备注保留）。
- 任意外部 pptx：DeckCraft 宽松导入，未知 part 跳过、未建模元素尽量 kept；`lostSlides / importWarnings / damagedMedia` 要显示；保存默认另存副本。
- 已知缺口（DeckCraft 0.19.1）：媒体播放选项、SVG 图片、公式、VBA、加密、SmartArt 部分、PDF 位图。承诺“任意 pptx 可编辑”前必须用真实语料验收。

### 7.1 插件适配矩阵（截图里的应用插件）

| 类型 | 截图里的 | 放哪 | 通用能力够不够 | 还要做什么 |
|---|---|---|---|---|
| 文件预览 | PDF / Word / 电子表格 / 演示文稿 | 工作台预览 tab | 现有 LibreOffice / PDF / officeparser 已覆盖 | 不需要插件；演示文稿的编辑走 DeckCraft panel |
| Web 画布 / 设计 | Excalidraw / PhotoCraft / DesignCraft / VectorCraft / CADCraft | panel（CAD 用 page） | iframe + `fs` + `ui.context` | 各插件自己的画布 / 文件格式 / 字体；CAD 要整页 |
| 文档编辑器 | WordCraft / GridCraft / PdfCraft | panel | `fs` + context + MCP | 各自 OOXML / PDF 引擎、撤销、保存；CJK 字体 |
| 本地服务 | Jupyter / Zotero | page | localhost / WebSocket / process 权限 | 内核或本地 API、端口、进程生命周期 |
| WASM 工具 | Typst / SoundCraft | page / panel | iframe + `fs` | 编译器 / 音频、导出 |
| Deck | DeckCraft | panel | App 托管 Deck 引擎 + `deck.*` | 已详述 |

结论：**壳是通用的，文档引擎是各自的**。面板/页面的安装、开关、上下文、崩溃隔离可以共用；每个插件仍要单独接文件、选区、保存和（可选的）MCP 工具。

## 8. 里程碑

| 阶段 | 内容 | 产出 | 工时 |
|---|---|---|---|
| P0 | `plugin://` + iframe host + RPC + 本地 zip 安装 + `workbench.panel` | 一个 Hello panel 可装/开/关 | 1.5–2 周 |
| P1 | 工作台 Chat 常驻 + `workbench.panel` + `workbench.page` + splitter/多 tab/持久化/崩溃隔离 | 面板与整页工具都能开 | 1.5–2 周 |
| P2 | DeckCraft 原生 CLI 插件（macOS）：预览 / 选中 / 改字 / 写回；插件自带引擎 | 面板可编辑，不依赖 web/wasm | 1–1.5 周（macOS） |
| P3 | `installFromUrl` + SHA256（已完成）；ed25519 签名 + 更新/回滚 | 市场下载安装 | 3–5 天剩余 |
| P4 | `deck-mcp-bridge` + Chat 改稿（已完成） | Chat 能跑 deck 命令 | 0 |

可运行 MVP（P0–P2）：**4–5 周**；完整（P0–P4）：**6–8 周**。  
先做 first-party 版本（不做插件运行时）可缩到 2–3 周，但拿不到“用户自己安装/升级”。

### 8.1 P0–P4 已落地（部分，2026-11-29）

- `electron/main.mjs`：`plugin://<id>/<entry>` 协议；MIME / CSP / 路径锁在插件目录
- `electron/plugins/host.mjs`：`uiAsset()`；`views()` 带 `entry`
- `src/components/PluginPanel.tsx`：iframe + postMessage；`PluginPage` 整页
- `src/components/PluginWorkbench.tsx`：Chat 常驻左栏 + panel 右侧 + 拖宽 / 多 tab / 关闭
- `src/App.tsx`：`pluginPanels` / `activePluginPanel` / `pluginPage`；插件市场「打开」
- `scripts/verify-plugins.mjs`：校验 view 的 `location` / `entry` 在插件目录内
- 实测：`plugin://` iframe 加载、选中回传 Chat chip、整页打开、Chat/面板拖宽 420→500、两 tab 切换/关闭、关闭最后一块后终端与 Chat 恢复
- **P3 下载安装（2026-11-29）**：`PluginHost.installFromUrl()`（HTTPS / 本机 127.0.0.1、≤128MB、SHA256 校验）+ Settings「从 URL 安装」；`scripts/pack-plugin.mjs`、`scripts/build-deckcraft-plugin.mjs` 可打 `.cockpit-plugin`
- **DeckCraft 原生 CLI 包（P2）**：`scripts/templates/deckcraft-cli` + `scripts/build-deckcraft-cli-plugin.mjs` 打出 macOS 92MB 包；插件自带 `bin/deckcraft-cli`，面板用原生 CLI render 的 PNG + `slide.inspect` 覆盖层；实测打开样本 deck、预览、选中回传 Chat、改标题写回（`.bak` 备份）。中文正常，不依赖 35MB web/wasm
- **DeckCraft web 包（备选）**：12.4MB web release 也可打包打开，但中文豆腐块，只适合英文/完整 ribbon 逃生口
- **插件市场（2026-11-29）**：内置 / 社区分区；`plugins/catalog.json` 社区目录；DeckCraft 条目可本地包安装；slug `cockpit-wiki / cockpit-vision / cockpit-pptx`（ID 仍 reverse-DNS）
- **P4 MCP（2026-11-29）**：`electron/deck-mcp-bridge.mjs` + main 的 `cockpit_deck` MCP server；工具 `deck_open / deck_inspect / deck_page / deck_set_text / deck_replace / deck_save`，只在 DeckCraft 插件启用时注入到 run；Agent 可直接改稿
- **GridCraft MCP Apps 面板（2026-11-29）**：`com.artcraft.gridcraft` 用 ZCode GridCraft panel（wasm）+ `engine/server.mjs` MCP 引擎；`ui/index.html` 是 MCP Apps 宿主桥，实现 `ui/initialize` / `resources/read` / `tools/call`。选中单元格在 `pointerup` / 方向键后调用一次 `inspect_workbook`，回传 `ui.context.set`，不轮询（避免把编辑器的自动化队列堵住）。构建：`scripts/build-gridcraft-mcp-plugin.mjs --dist <zcode-gridcraft-dist> --out release/plugins/gridcraft.cockpit-plugin`
- `plugin://` 的 CSP 给 `script-src` 加 `blob:`：ZCode panel 会把 wasm app 包成 Blob URL 再 `import()`；不加会报 `Failed to fetch dynamically imported module: blob:plugin://...`
- **P2 原生 CLI 包（2026-11-29）**：macOS 92MB 包；插件 main spawn `deckcraft-cli`，面板显示原生 render 的 PNG + `slide.inspect` 覆盖层；实测选中回传、改标题写回；中文正常
- **通用 `PluginElementContext`（2026-11-29）**：`kind="plugin-element"` + `pluginId / viewId / label / payload`；`ui-context.mjs` 输出 `<plugin-context>`；DeckCraft/画布/notebook 共用
- 仍待：Windows/Linux CLI 包、ed25519 签名/更新（P3 收尾）；P4 还缺一次真实 Chat run 的 `deck_*` 端到端验收

## 9. 验收

- [ ] 从设置 → 插件安装 `.cockpit-plugin`；插件市场出现「演示文稿」，可启用/禁用/卸载。
- [ ] 点「打开面板」→ 工作台右侧出现 DeckCraft tab；左侧 Chat 和任务栏仍在。
- [ ] 点「打开页面」→ Jupyter/Typst 作为整页 tab 打开，不占右栏；Chat 仍可从原 tab 使用。
- [ ] 面板里点标题 / 指标卡 → composer 出现 `元素 · DeckCraft · 第 4 页 · 标题` chip；发送后 Agent 能看到该上下文。
- [ ] GridCraft 面板里点单元格 / 按方向键 → composer 出现 `元素 · GridCraft · Sheet1!B3` chip；不轮询、不阻塞编辑器。
- [ ] 切到 Excalidraw panel / Jupyter page，选中元素 → chip 变成对应插件；Chat 仍可用；切 tab 时选区清空。
- [ ] Chat 调 `deck.set_text` → 预览更新；`deck.save` 写回 `deck.pptx`；重新打开面板内容一致。
- [ ] 拔掉插件目录 / 面板崩溃 → 工作台与 Chat 不崩；面板可重载。
- [ ] 拒绝 `fs:project` 权限 → 面板仍能显示示例稿，但读写被拒且有提示。
- [ ] 中文预览正常；DeckCraft 引擎的 `missingFonts/lostSlides` 在面板里可见。
- [ ] 暗色 / 亮色、1280 / 1440 / 1600 宽可用；splitter 拖动后刷新保持宽度。

## 10. 决策记录 / 开放问题

1. **引擎放哪**：v1 App 托管；插件自带引擎留到有独立升级需求时再评审。
2. **panel 命名**：`workbench.panel`（本文）还是 `sidebar`；建议前者，语义是“工作台工具面”。
3. **Chat 是否可被插件替换**：不；插件只能 `chat.draft` / `ui.context`。
4. **远程市场**：先本地 zip；P3 做 URL + 签名，不做自动更新。
5. **DeckCraft ribbon**：中文需 fork web 加 CJK 字体重编 wasm，或走原生；v1 不做。
6. **面板 / 页面边界**：哪些工具用 panel、哪些用 page；建议重工具（Jupyter / Typst / CAD）用 page。
7. **面板宽度持久化**：按项目还是按任务；建议按项目，任务切换保留。
8. **是否允许插件 `spawn`**：DeckCraft 默认不需要；Jupyter / Zotero 这类本地服务需要单独权限。

## 11. 改动地图

| 文件 | 改动 |
|---|---|
| `electron/plugins/host.mjs` | `plugin://` 注册、UI 资源解析、`installFromUrl`、版本/回滚、panel view、RPC 分发 |
| `electron/plugins/runtime.mjs` | 插件后台 API 不变；补 panel 相关命令/事件 |
| `electron/preload.cjs` | renderer ↔ main 的 panel RPC、context 事件 |
| `electron/main.mjs` | `plugin://` scheme、panel IPC、`fs.readProjectBinary`、Deck engine 生命周期、MCP 桥 |
| `src/types.ts` | `PluginView.location`、`WorkbenchPanel` / `WorkbenchPage`、`PluginElementContext` |
| `src/App.tsx` | `pluginPanels` / `activePluginPanel` / `pluginPage`；工作台 overlay；打开插件时收起文件栏；接收 `pendingContext` |
| `src/components/PluginPanel.tsx` | 新建：iframe + RPC + 主题 + 重载；`PluginPage` 整页 |
| `src/components/PluginWorkbench.tsx` | 新建：Chat 常驻 + panel 右侧 + 拖宽 + 多 tab + 关闭 |
| `src/components/PluginMarket.tsx` | 安装/更新/打开面板；不再只映射整页 |
| `scripts/verify-plugins.mjs` | manifest `location/entry/权限` |
| `docs/DESIGN-SYSTEM.md` | 补「插件面板」一行 chrome 与宽度规范 |

## 12. 相关

- [ARCH-plugins](ARCH-plugins.md)：宿主 / manifest / Host API 现状
- [ARCH-ui-context](ARCH-ui-context.md)：预览拾取 → Agent 上下文
- [ARCH-workbench-execution](ARCH-workbench-execution.md)：任务 / run / 终端的工作台模型
- [DESIGN-SYSTEM](../DESIGN-SYSTEM.md)：页面外壳、一行 chrome、控件尺寸
