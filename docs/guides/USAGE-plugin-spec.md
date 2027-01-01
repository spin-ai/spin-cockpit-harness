> 层：指南 · 状态：已落地 · 核对：2027-01-01 · 覆盖：插件 manifest / 路由 / slash / 卡片 / pi 资源 / CLI / 权限 / 验证

# 插件规范（Cockpit Harness Plugin Spec）

> 唯一实现：`electron/plugins/spec.mjs`（manifest 校验）+ `electron/plugins/router.mjs`（路由分配）。
> 运行时模块与字段设计见 [`../arch/ARCH-plugins.md`](../arch/ARCH-plugins.md)。
> 插件仓库侧公开目录：`../spin-cockpit-harness-plugin/plugin-public/`（`spec/plugin-spec.md`、`guides/development.md`、`skills/`、`runtime/`、`chartkit/`），与本页同步维护。
> 本规范适用于内置插件（`ai.cockpit.*`）与社区插件（反向域名）；提交插件到 `spin-cockpit-harness-plugin` 时按本页自检。

## 1. 包结构

```text
my-plugin/
  plugin.json              # 必需；manifest（唯一入口声明）
  main.mjs                 # 必需；utilityProcess 里的 ESM 入口
  skills/<name>/SKILL.md   # 可选；pi skill（frontmatter name 用 kebab-case）
  extensions/<name>.ts     # 可选；pi extension（导出 default function(pi)）
  bin/<name>               # 可选；原生 / Rust CLI（会生成 cockpit-<route>-<name> shim）
  ui/index.html            # 可选；workbench.panel / workbench.page 的 iframe 入口
  icon.svg                 # 可选；manifest.icon 指向包内相对路径
```

- 插件代码是**受信代码**：不是 OS 沙箱；安装即授权在用户权限下运行。
- 所有路径必须是包内相对路径；`..`、绝对路径、symlink 逃逸一律拒绝。
- 不提交 `node_modules/`、`data/`、`logs/`、`rust/target/` 与打包产物。

## 2. 命名红线

| 字段 | 规则 | 例子 |
|---|---|---|
| `id` | 反向域名（至少两段，小写字母数字和 `-`） | `ai.cockpit.stdf` / `com.artcraft.board-view-craft` |
| `slug` | kebab-case；**社区插件不得以 `cockpit` 开头** | `cockpit-analytics`（内置）/ `board-view-craft`（社区） |
| `route` | 插件路由 namespace：`^[a-z][a-z0-9_-]{1,31}$`，建议显式声明 | `stdf` / `wiki` / `bvc` / `gridcraft` |
| `name` | 展示名；社区插件写插件名 | `STDF 分析` / `BoardViewCraft` |
| `version` | semver | `0.1.0` |
| `main` | 包内 ESM 入口，必须真实存在 | `main.mjs` |
| `icon` | 包内相对文件（`svg/png/...`，必须存在）或图标名 | `icon.svg` / `layers` |

- **route 分配**：显式 `manifest.route` 优先；缺省时宿主从 commands 公共前缀（`stdf.* → stdf`）、`slug`（剥掉 `cockpit-`）、id 尾段推导。discovered 插件按 id 排序去重，撞名自动加 `-2`，禁用插件也参与，避免启停导致其他插件路由漂移。
- 新插件必须写 `route` 和 `slug`；老插件缺 `route` 仍可运行，但 `npm run verify:plugins` 要求仓库内插件显式声明。

## 3. manifest 字段

```json
{
  "id": "com.example.analyzer",
  "name": "Analyzer",
  "slug": "analyzer",
  "route": "analyzer",
  "version": "0.1.0",
  "apiVersion": 1,
  "engines": { "cockpit": ">=0.4.0" },
  "main": "main.mjs",
  "defaultEnabled": false,
  "icon": "icon.svg",
  "description": "一句话说明插件做什么、在 Chat / 面板里怎么被用到",
  "activation": ["onStartup", "onView:analyzer", "onCommand:analyzer.open"],
  "permissions": ["ui:view", "ui:context", "fs:project"],
  "contributes": {
    "views": [{ "id": "analyzer", "title": "Analyzer", "location": "workbench.panel", "entry": "ui/index.html", "icon": "table" }],
    "commands": [{ "id": "analyzer.open", "title": "打开 Analyzer", "description": "打开面板并载入文件" }],
    "skills": [{ "path": "skills/analyzer" }],
    "extensions": [{ "path": "extensions/analyzer-tools.ts" }],
    "cli": [{ "name": "analyzer-cli", "path": "bin/analyzer-cli" }],
    "events": ["run.completed"],
    "settings": [{ "key": "endpoint", "type": "string", "title": "服务地址" }]
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` / `name` / `version` / `main` | 是 | 身份与入口；见命名红线 |
| `apiVersion` | 是 | 当前只能为 `1`；不兼容直接拒绝 |
| `engines.cockpit` | 建议 | semver 范围（如 `>=0.4.0`） |
| `slug` / `route` | 是（仓库门禁） | 社区 slug 不带 `cockpit`；route 是全局路由命名空间 |
| `description` | 建议 | ≤2000 字；写清触发场景与边界，不写营销文案 |
| `defaultEnabled` | 否 | 默认 `false`（内置插件按 manifest 决定；高风险能力默认关闭） |
| `icon` | 否 | 包内文件必须存在；没写才回落到图标名 / 按 id 猜 |
| `activation` | 否 | `onStartup` / `onCommand:<id>` / `onView:<id>` / `onRun:<name>` / `onEvent:<name>`；引用的命令/视图必须已声明 |
| `permissions` | 否 | 只能用已知权限 key（见 §5）；未声明的高风险 API 运行时拒绝 |
| `contributes.commands` | 否 | **id 必须以 `<route>.` 开头**（如 `stdf.open`）；同插件内唯一 |
| `contributes.views` | 否 | `location` ∈ `main / sidebar / settings.section / workbench.panel / workbench.page`；`workbench.panel|page` 要么给包内存在的 `entry`，要么标 `native: true` |
| `contributes.skills` | 否 | 包内 skill 目录（含 `SKILL.md`）；名称 kebab-case，重名由路由层自动生成 `<route>-name` 副本 |
| `contributes.extensions` | 否 | 包内 pi extension 文件；tool 名用 `snake_case`，重名由 route 自动前缀 |
| `contributes.cli` | 否 | `[{ name, path }]` 或字符串；包内可执行文件；未声明时自动识别 `bin/*` |
| `contributes.events` | 否 | `app.* / todo.* / run.* / mission.* / message.* / chat.* / plugin.*` |
| `contributes.settings` | 否 | key 唯一；type ∈ `string / number / boolean / enum / secret / directory`；enum 必须有 `options`；secret 不回读明文 |

### 校验时机

`validateManifest()` 在发现、安装、启用前都会跑；不合法 manifest 不会进入 `state.plugins`（日志里打印 `[plugins] invalid ...`）。
`npm run verify:plugins` 用同一实现做仓库门禁，并额外检查：显式 route/slug、命令 id 归属、tool 蛇形命名、skill/frontmatter、view 入口文件、路由后全局唯一性、catalog 条目。

## 4. 路由规范（所有贡献物唯一入口）

插件不能依赖“全局裸 id”；一切经 `electron/plugins/router.mjs` 解析：

| 贡献物 | 路由规则 | 分发 |
|---|---|---|
| **slash command** | `/route.local`；旧 id 只在全局唯一时保留兼容别名 | `state.pluginCommands[].route`；`pluginRunCommand({ route })` / `botPluginRun({ route })` |
| **plugin card** | `meta.pluginId + pluginRoute`；卡片动作默认归属卡片插件，`command` / `openView` / `pickFile` / `paste` 带 canonical `route` | `PluginChatCardView` → Host `resolveCommand` / `resolveView`；白名单动作：`command`、`openView`、`pickFile`、`paste`、`openSettings` |
| **view** | `<route>.<viewId>` | `plugin-open-view` 优先按 route，其次 `pluginId + viewId`；裸 viewId 有歧义不猜 |
| **pi tool / extension command / MCP server** | 唯一名保持原样；重名后到者自动加 `<route>__` / `<route>:` / `<route>_` | `materializePluginRouter()` 生成 wrapper extension 再交给 pi |
| **skill** | 唯一名保持原样；重名生成 `<route>-name` 副本 | wrapper 目录 `userData/plugin-router/skills/` |
| **CLI（含 Rust）** | 一律暴露为 `cockpit-<route>-<name>` | shim 落 `userData/plugin-router/bin/` 并进 pi PATH 最前；不暴露裸二进制名 |

### 4.1 对话卡片契约

- 用 `ctx.chat.insert` / 命令返回值带 `card`（或顶层 `title/body/summary/actions/files/preview`）落卡；不要自己拼 HTML。
- 动作必须在白名单内；需要跨插件调用时显式写 `command.pluginId`（路由仍会带 owner）。
- 卡片状态 / 进度用 `ctx.chat.updateCard(cardId, patch)`；不要靠重复插入新卡表达进度。
- 卡片动作与正文只描述结果与下一步，不放配置说明长篇；配置入口用 `openSettings`。

### 4.2 上下文契约

- 选中项 / 图表点用 `ctx.chat.context.set({ viewId, label, text, payload, source, screenshot })` 或 iframe `ui.context.set`；上下文按 `threadId + pluginId/viewId` 分槽，不同插件互不覆盖。
- 清掉只清自己来源：`ctx.chat.context.clear()`；不要清空其他插件或 DOM 拾取的上下文。

### 4.3 pi extension / tool 契约

- extension 只导出 `default function (pi: ExtensionAPI)`；只注册工具 / 命令 / MCP，不修改其他插件。
- 工具名 `snake_case`；尽量带业务前缀（`stdf_open`、`wiki_search`）；重名由路由层兜底但会改名，模型可能找不到旧文档里的裸名，**新插件不要依赖重名**。
- 提示词（`description` / `promptSnippet` / `promptGuidelines`）写“什么时候调用、返回什么”，不要写“请让用户手动点菜单”这类反向引导。
- extension 走本机 TUI socket（`COCKPIT_HARNESS_SOCKET`）或 `ctx` 回调，不直接读写宿主 SQLite / 不猜内部路径。

### 4.4 ChartKit（插件 UI 图表 / 表格）

- 公开入口：`plugin-public/chartkit/`（主程序 `scripts/export-plugin-public.mjs` 自动打包/生成）。
- 组件：`RecipeChart` / `DataTable` / `SheetTable` / `PivotTable` / `GraphicalTable` / `WaferLegend` / `ContextMenuHost`；配方 22 种（`RECIPE_SCHEMAS` / `makeRecipe`）；工具 `normalizeRecipeTable` / `chartImageToDataUrl` 等。
- 用法：根容器加 `.analytics`；引入 `chartkit/tokens.css` + `chartkit/dist/cockpit-chartkit.css`；应用根节点挂 `<ContextMenuHost />`；`dist/cockpit-chartkit.js` 为 ESM bundle，`react` / `react-dom` 为 peer external。
- 不要复制 `src/analytics/chartkit` 源码进插件；改主程序 chartkit 后跑 `node scripts/export-plugin-public.mjs` 同步公开 bundle。

### 4.5 CLI / Rust 二进制契约

- 可在 `contributes.cli` 声明，或把可执行文件放包内 `bin/`（自动识别，POSIX 需可执行位）。
- 插件内部需要调用自己的二进制时用插件目录路径，不要依赖它在全局 PATH；给 Agent / bash 用时只暴露 `cockpit-<route>-<name>`。
- 插件 utilityProcess 环境里有 `COCKPIT_PLUGIN_ID` / `COCKPIT_PLUGIN_DIR` / `COCKPIT_PLUGIN_ROUTE` / `COCKPIT_PLUGIN_BIN_DIR`；自身 `bin/` 在它自己的 PATH 里，避免和其他插件的同名 Rust CLI 抢。

## 5. 权限与安全

已知权限（manifest 只能用这些 key；运行时逐次检查）：

| 权限 | 含义 |
|---|---|
| `state:read` | 读任务 / 运行 /  Missions 视图 |
| `tasks:write` | 创建 / 修改任务 |
| `runs:dispatch` | 启动 / 停止运行 |
| `fs:project` | 读写当前项目内文件 |
| `fs:vault` | 读写用户选择的 vault |
| `storage:sqlite` | 插件私有 SQLite |
| `net` | HTTP(S) 请求 |
| `spawn` / `process:spawn` | 启动子进程 |
| `secrets:read` | 读取插件自己的 secret |
| `notify` | 发通知 |
| `ui:view` / `ui:context` / `ui:panel` | 注册视图 / 带入上下文 / 开关面板 |
| `chat:read` / `chat:write` | 订阅对话事件 / 插入或更新卡片 |
| `agent:tools` | 向 Agent 贡献工具 / skill |
| `knowledge:search` | 仅内置 Wiki 可访问统一知识索引 |

安全红线：不在 renderer 主树注入插件代码；不执行插件 HTML/JS 到主 UI；不读宿主 DB / 其他插件 storage / secrets；不自动更新插件；不修改 `third-part/`；不用 `window.prompt`。

## 6. 插件卡片 / 面板 UI 规范

- iframe 面板入口 `ui/index.html`；sandbox 不含 `allow-same-origin`（需要 wasm 的社区面板按现有例外）；通过 `plugin.invoke` / `ui.context.set` / `ui.openView` 通信。
- 原生面板（`native: true`）只给 first-party，在 `src/components/pluginViews.ts` 登记；第三方用 iframe。
- 面板与 Chat 并排，不把 Chat 塞进插件；关闭 / 崩溃只影响面板自身。
- 面板里的按钮走宿主 `.btn` 或自己的品牌样式，但不要覆盖全局 CSS；不要把设置页内容塞进对话卡片。

## 7. 提交前自检

```bash
npm run verify:plugins              # manifest spec + 路由唯一 + extension/skill/view/CLI 路径 + catalog
npm test -- plugin-router plugin-spec plugin-pi-resources plugin-chat-context
npm run typecheck && npm run build
```

必须确认：

- [ ] `id` 反向域名、`slug` 不带 `cockpit`（社区）、`route` 显式声明；
- [ ] `commands` 全部 `<route>.*`，`activation` 引用的命令 / 视图存在；
- [ ] tool 名 `snake_case`、skill 名 kebab-case、`SKILL.md` frontmatter 有 `name`；
- [ ] `contributes.cli` / `bin/` 路径在包内且可执行，不依赖裸二进制名；
- [ ] 卡片动作只用白名单动作，跨插件调用显式带 `pluginId`；
- [ ] 不新增全局裸 id、全局 PATH 裸命令、未声明权限、未声明事件；
- [ ] 改 UI 走 `DESIGN-SYSTEM.md`，不新增一次性颜色 / 圆角 / 卡片体系。
