> 层：架构 · 状态：部分落地 · 核对：2026-12-23 · 覆盖：插件宿主 / manifest / Host API / Chat 插件交互框架

# Arch · Plugins / 插件宿主（提案）

> **状态：P0 已实现，P1/P2 持续中。**
> 已落地：manifest 发现、utilityProcess 加载、命令、事件、插件私有 storage、**contributes.settings → 设置页渲染（secret 不回读且用 safeStorage 加密落盘，启动时把历史明文迁成 `enc:`）**、**contributes.views → state.pluginViews**、**插件市场一级页面（rail「插件」）——本机插件目录 + 可打开的视图，插件视图不再各自占 rail（视觉解析从 rail 移入）**、**contributes.skills / contributes.extensions → pi `--skill` / `--extension`（`electron/plugins/pi-resources.mjs` + `PluginHost.piResourceArgs()` + `piEnsureClient`）**、**长任务取消通道（主进程 cancel → 插件 abort）**、Settings → 插件、内置 Notes（first-party）、zip/folder 安装/启用/禁用/卸载。
> 尚未落地：Executor 注册、Agent tools/MCP 直接注册（pi skill/extension 已可通过插件包提供）、sandbox UI view（第三方视图仍需在 renderer 里注册组件，登记点 `src/components/PluginMarket.tsx` 的 `VIEW_TARGETS`）、签名/远程市场。
> first-party 插件（`plugins/`）：[`PLUGIN-notes.md`](PLUGIN-notes.md)（Notes）、[`ARCH-pptx-generation.md`](ARCH-pptx-generation.md)（演示文稿）、[`ARCH-zhulong-integration.md`](ARCH-zhulong-integration.md)（视觉解析）、[`PLUGIN-analytics.md`](PLUGIN-analytics.md)（图表分析）、`plugins/cockpit-deskdive`（DeskDive 桌面操控 skill + 共享 MCP 桥 + 扁平工具 + 二进制安装命令）、`plugins/cockpit-agent-desktop`（Agent Desktop 可访问性树工具 + ACP MCP + CLI 状态/安装命令，默认关闭）。社区插件目录在 `plugins/catalog.json`（DeckCraft / GridCraft），插件市场按它展示；manifest 顶层 `icon` 优先（`plugin://` 取包内文件），`plugin://` 协议在窗口加载前注册。

---

> **2026-11-29 复核**：`electron/plugins/host.mjs` 的 utilityProcess 加载、`cancel()` 通道、zip / folder 安装（`PluginHost.installFromUrl` 已有签名与大小上限）；`src/components/PluginMarket.tsx` 的 `VIEW_TARGETS` 仍是第三方视图的唯一登记点；Executor 注册 / Agent tools / sandbox UI / 远程市场未做。插件面板（panel / page）与工作台分栏另见 [`ARCH-plugin-panels.md`](ARCH-plugin-panels.md)。
>
> **2026-12-15 补充**：`contributes.skills` / `contributes.extensions` 已可由已启用插件贡献给 pi（`--skill` / `--extension`）；插件启停后空闲会话在下一条消息换新参数，正在跑的一轮保留旧进程。消费者：`plugins/cockpit-deskdive`（`main.mjs` 持有共享 `deskdive mcp` 桥，`extensions/deskdive-mcp.ts` 暴露扁平 `deskdive_*` 工具）与 `plugins/cockpit-agent-desktop`（默认关闭，`extensions/agentdesktop-tools.ts` 把 `agent-desktop mcp` 的 75 个原始工具收成 `agentdesktop_*`，并通过 `prepareLoadout` 隐藏原始声明；插件启用同时控制 ACP run 的 `desktopMcpServers`）。
>
> **2026-12-23 Chat 插件交互框架（P0/P1 骨架）**：统一 Context / Command Outcome / PluginChatCard / Chat 事件四层契约，详见下节。
>
> **2027-01-01 插件规范**：manifest 校验统一收口到 `electron/plugins/spec.mjs`；插件作者规范（命名 / route / slash / 卡片 / pi 资源 / CLI / 权限 / 提交自检）见 [`USAGE-plugin-spec.md`](../guides/USAGE-plugin-spec.md)；插件仓库公开目录 `../spin-cockpit-harness-plugin/plugin-public/` 承载 spec / 开发指南 / skills / 自动提取的 runtime / ChartKit 公开组件包（`scripts/export-plugin-public.mjs` 生成，`verify:plugins` 校验无漂移）。

### 插件路由（2027-01-01）

多个插件都会往 Chat / pi / PATH 里贡献东西（plugin card、slash command、tool / skill / extension、Rust CLI），全局注册会撞车。统一由 `electron/plugins/router.mjs` 分配 **插件 namespace（route）** 并生成路由表；`PluginHost` 是唯一分发口，渲染层和 pi 不再按裸 id 猜归属：

- **namespace**：`manifest.route` 优先；没写时从 commands 公共前缀（`stdf.*` → `stdf`、`wiki.*` → `wiki`、`bvc.*` → `bvc`）→ `slug`（去掉 `cockpit-`）→ id 尾段推导。discovered 插件按 id 排序去重，撞名自动加 `-2`（含禁用插件也参与，启停不会让其他插件的 route 漂移）。
- **slash command**：canonical `/route.local`（现有 `wiki.open` / `stdf.open` 保持原样；两个插件都声明 `open` 会变成 `alpha.open` / `beta.open`），旧 id 只在全局唯一时保留为兼容别名。`state.pluginCommands` 带 `route`；Chat / 机器人 / 命令面板 / 设置都按 `route` 找命令，`pluginRunCommand` / `botPluginRun` 收 `route` 并在 Host 解析，不再按裸 `id` 找第一个。
- **plugin card / view**：卡片和动作落库时带 `pluginId + pluginRoute`，动作的 `command/openView/pickFile/paste` 默认归属卡片的插件并带 canonical `route`；`plugin-open-view` 优先按 `route` / `pluginId + viewId` 解析，裸 `viewId` 有歧义时不猜。卡片里的命令仍由 Host 校验插件已启用；不同插件的上下文按 `threadId + plugin/view` 分槽，互不覆盖。
- **pi 资源**：`materializePluginRouter()` 在 `userData/plugin-router/` 落盘：每个 extension 包一层 wrapper，把重名 tool / extension command / MCP server 映射成 `<route>__name` / `<route>:name` / `<route>_name`（唯一名保持原样，现有 skill 文案不被打断）；重名 skill 复制成 `<route>-name` 副本；扩展本身只允许在插件目录内。
- **CLI（含 Rust 二进制）**：`contributes.cli: [{ name, path }]` 或包内 `bin/*` 可执行文件统一生成 `cockpit-<route>-<name>` shim 到 `userData/plugin-router/bin/`，并把该目录放到 pi 的 `PATH` 最前；不再把裸二进制名暴露到全局 PATH，两个插件的 `analyze` 不会互相抢。插件 utilityProcess 另带 `COCKPIT_PLUGIN_ROUTE` / `COCKPIT_PLUGIN_BIN_DIR`，自身 `bin/` 与路由 bin 目录在它自己的 PATH 里。
- **验证**：`verify:plugins` 用同一份路由表检查 route / command / tool / skill / cli / view 的最终名字都唯一；`tests/plugin-router.test.mjs` 锁住撞名路由、wrapper 内容、skill 副本与 CLI shim。

### Chat 插件交互框架（2026-12-23）

- **上下文**：`ctx.chat.context.set / clear`（`ui:context`）或面板 postMessage `ui.context.set` 统一成 `ElementContext { kind: "plugin-element", pluginId, viewId, label, text, payload, source }`；composer 显示 chip，主进程 `electron/ui-context.mjs` 序列化为 `<plugin-context …>`。
- **命令 / 结果**：插件的 `contributes.commands` 进入 Chat `/` 菜单（`/<commandId>`，分组显示插件名），调用 `PluginHost.executeCommand(pluginId, commandId, { threadId, todoId, projectId, text, context, chatCommand })`。返回值可直接带 `chat` outcome 或顶层字段：`card/message`（插入卡片）、`draft`、`context`、`openView/panel`、`toast`；未声明 outcome 的 `/` 命令自动生成通用结果卡片，命令面板保留旧返回值行为（`vaultPath/path` 等）。
- **卡片**：`role=plugin / kind=plugin-card` 消息写入 `messages.meta.pluginCard`；`src/components/PluginChatCard.tsx` 通用渲染标题 / 摘要 / 进度 / Markdown 正文 / 动作（白名单，只允许 `command` 或 `openView`）；`ctx.chat.updateCard(cardId, patch)` 可更新进度/状态（`chat:write`）。
- **事件**：`ctx.chat.on("message.sent" | "turn.started" | "turn.completed", handler)`；主进程在 pi RPC / ACP / 任务对话开始与结束时调用 `PluginHost.emitChat`，只推给声明 `chat:read` 权限（或 `contributes.events` 列出 `chat.*`）的已启用插件。
- **Host API / action**：`ctx.chat.insert / updateCard / context.set/clear / openPanel / on`；主进程 action `pluginChatInsert / pluginChatUpdateCard / pluginChatRemoveCard / pluginRunCommand`；渲染层 IPC `harness:plugin-chat-effect / harness:plugin-context / harness:plugin-open-view`。
- **权限**：`chat:read`、`chat:write`、`ui:context`、`ui:panel`（或已有 `ui:view`），Host 在 API 层强制校验。

## 1. 边界：Harness 插件 ≠ dsh 插件

| | dsh 插件 | Harness 插件（本文） |
|---|---|---|
| 运行位置 | dsh 进程内 | Electron 主进程 + utilityProcess |
| 依赖 | Cordis profile / plugin bundle | Harness manifest / Host API |
| 能做什么 | Agent 工具、skill、模型路由、工作流 | 任务导入、命令、事件 hook、执行器、面板、通知 |
| 能否加 UI | 不能直接影响 Harness UI | 可以（P2 sandbox view） |
| 版本 | 跟 dsh 绑定 | 跟 Cockpit API 绑定 |

**原则：**

1. dsh 继续只当执行层，不把 Cordis 插件树搬进 Harness；
2. Harness 插件不能修改 dsh 内部；
3. 给 Agent 加工具优先通过 **MCP**，而不是让插件直接进入 dsh；
4. 两套插件的安装、权限、升级、审计分开。

---

## 2. 目标与非目标

### 目标

- 插件能注册 **命令**，出现在命令面板；
- 插件能监听 **只读事件**（run/todo/mission）；
- 插件能注册 **Executor**（claude / codex / 自定义 ACP）；
- 插件能通过受控 API 读写任务、项目文件、HTTP、secret；
- 插件能提供 **UI view**（P2，sandbox）；
- 插件崩溃不影响主窗口；
- 安装/启用/禁用/卸载可管理；
- 权限可见、可审计；
- 有稳定的 `apiVersion` 与插件 SDK 类型。

### 非目标

- 第一版不做插件市场；
- 第一版不做任意 Obsidian/Cordis 插件兼容；
- 不把插件代码加载进 renderer 主 React 树；
- 不允许插件直接访问 SQLite / Electron API / `store.state`；
- 不支持插件热更新到正在运行的 run 中间。

---

## 3. 插件类型

| 类型 | 能力 | 阶段 |
|---|---|---|
| **Command / Integration** | 命令、事件、HTTP、项目文件、通知、任务导入 | P0 |
| **Executor** | 注册新的 Agent CLI / ACP 适配器 | P1 |
| **UI View** | 全页或 side panel；当前为**原生视图**（renderer 注册组件 + manifest 开关），sandbox iframe 属 P2 | P0（原生）/ P2（sandbox） |

一个插件可以同时是多种类型；manifest 的 `contributes` 决定。

---

## 4. 运行时架构

```text
┌──────────────── Renderer ────────────────┐
│ Settings → 插件                           │
│ PluginView (iframe sandbox, P2)           │
└──────────────────┬───────────────────────┘
                   │ IPC
┌──────────────────▼───────────────────────┐
│ Electron Main                             │
│  PluginHost                               │
│   ├─ manifest 校验 / 版本 / 权限           │
│   ├─ enable / disable / install / remove   │
│   ├─ CommandRegistry                      │
│   ├─ EventBus                             │
│   ├─ ExecutorRegistry                     │
│   └─ RPC / utilityProcess 管理             │
│                                           │
│  Services                                  │
│   todos / runs / missions / agents / events│
│  SQLite / plugin_kv / plugin_secrets       │
└──────────────────┬───────────────────────┘
                   │ MessagePort / RPC
┌──────────────────▼───────────────────────┐
│ Plugin Runtime（每个插件一个 utilityProcess）│
│  activate(ctx)                            │
│   ctx.commands / events / todos / runs     │
│   ctx.fs / net / storage / settings        │
│   ctx.executors / tools / notify / log     │
└──────────────────────────────────────────┘
```

### 为什么用 utilityProcess

- 插件崩溃/死循环不拖垮主窗口；
- 插件可以随时 disable/kill；
- 后续可加超时、内存限制、日志隔离；
- 比 `vm` 更接近真实插件运行环境，又比独立 app 轻。

> 注意：Node 插件仍是**受信代码**。权限系统主要防误用和审计，不是完整 OS 沙箱。安装时必须明确提示。

---

## 5. 插件目录

```text
userData/plugins/
  ai.cockpit.notes/
    plugin.json
    dist/main.mjs
    dist/ui/index.html       # 可选
    data/                    # 插件私有数据
    logs/
resources/plugins/           # 内置插件，只读
  ai.cockpit.notes/
```

优先级：

1. userData 插件覆盖同名内置插件；
2. 内置插件不可卸载，只能禁用；
3. dev 模式可额外扫描仓库 `plugins-dev/`。

---

## 6. Manifest

```json
{
  "id": "com.example.run-notifier",
  "name": "Run Notifier",
  "version": "0.1.0",
  "apiVersion": 1,
  "engines": { "cockpit": ">=0.2.0" },
  "main": "dist/main.mjs",
  "activation": ["onStartup", "onCommand:notifier.test", "onRun:completed"],
  "permissions": ["state:read", "notify", "net"],
  "contributes": {
    "commands": [
      { "id": "notifier.test", "title": "发送测试通知" }
    ],
    "events": ["run.completed", "run.failed"],
    "settings": [
      { "key": "webhook", "type": "string", "title": "Webhook URL" }
    ],
    "executors": [],
    "views": [],
    "cli": [{ "name": "my-cli", "path": "bin/my-cli" }],
    "skills": [{ "path": "skills/deskdive" }],
    "extensions": [{ "path": "extensions/deskdive-mcp.ts" }]
  }
}
```

### 字段规则

| 字段 | 说明 |
|---|---|
| `id` | reverse-DNS，全局唯一 |
| `slug` | kebab-case；社区插件不得以 `cockpit` 开头 |
| `route` | 插件路由 namespace；显式声明优先，缺省按 commands 前缀 / slug / id 尾段推导并去重 |
| `apiVersion` | Host API 主版本；不兼容直接拒绝 |
| `engines.cockpit` | semver 范围 |
| `main` | 插件入口（ESM） |
| `activation` | 懒激活事件；`onStartup` 表示应用启动即加载 |
| `permissions` | 安装/启用时展示并强制 |
| `contributes.commands` | 命令面板 |
| `contributes.events` | 允许订阅的事件 |
| `contributes.executors` | 执行器声明（P1） |
| `contributes.views` | UI view（P2） |
| `contributes.skills` | 包内 pi skill 路径（`[{ path: "skills/..." }]` 或字符串），宿主转成 `pi --skill <abs>` |
| `contributes.extensions` | 包内 pi extension 文件/目录路径，宿主转成 `pi --extension <abs>` |
| `contributes.cli` | 包内原生 / Rust CLI 路径（`[{ name, path }]` 或字符串）；宿主生成 `cockpit-<route>-<name>` shim，未声明时自动识别 `bin/*` |

### 校验

- manifest JSON schema（`electron/plugins/spec.mjs`：反向域名 id、semver、route/slug 格式、commands/views/settings/cli 结构）；
- 不得包含 `..`、绝对路径、symlink 逃逸；`main` / `icon` / view `entry` / `cli` 必须在包内且存在；
- `activation` 引用的 command / view 必须已声明；
- 未声明的事件不能订阅；未声明的权限（或未知权限 key）不能出现 / 调用；
- 不兼容的 `apiVersion` 不允许启用；
- 规范细节与提交自检见 [`../guides/USAGE-plugin-spec.md`](../guides/USAGE-plugin-spec.md)。

---

## 7. 生命周期

```text
discovered → validated → installed(disabled) → enabled → activated
                                                  │
                                                  ├─ deactivate
                                                  └─ crash → disabled / backoff
```

### 激活

- `onStartup`：应用启动后加载；
- `onCommand:<id>`：第一次执行命令时加载；
- `onRun:completed` / `onEvent:<name>`：第一次事件命中时加载；
- `onView:<id>`：打开插件 view 时加载。

### 失败处理

- activate 抛错 → 插件标记 failed，记录日志，不自动反复重启；
- 运行中崩溃 → 重启最多 N 次，指数退避；
- 连续失败 → 自动禁用并在插件页提示；
- RPC 超时 → 拒绝本次调用，不阻塞主进程；
- deactivate 超时 → 强制 kill。

### 日志

- 每个插件独立 `logs/runtime.log`；
- 主进程只记录生命周期、权限拒绝、崩溃摘要；
- 插件日志按大小轮转；
- 插件页可打开日志目录。

---

## 8. Host API

第一版只给受控服务，不给原始 store / DB。

```ts
export interface PluginContext {
  manifest: PluginManifest;
  log: PluginLogger;

  commands: {
    register(id: string, handler: (args?: unknown) => Promise<unknown>): () => void;
  };

  events: {
    on(event: PluginEventName, handler: (payload: unknown) => void): () => void;
  };

  settings: {
    get<T = unknown>(key: string): Promise<T>;
    set(key: string, value: unknown): Promise<void>;
  };

  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    /** 插件私有 SQLite（data/ 下），用于 FTS/索引等结构化数据 */
    openSqlite(name: string): Promise<PluginSqlite>;
  };

  todos: {
    list(filter?: TodoFilter): Promise<TodoView[]>;
    get(id: string): Promise<TodoView | null>;
    create(input: CreateTodoInput): Promise<TodoView>;
    update(id: string, patch: UpdateTodoInput): Promise<TodoView>;
  };

  runs: {
    list(filter?: RunFilter): Promise<RunView[]>;
    get(id: string): Promise<RunView | null>;
    stop(runId: string): Promise<void>;
  };

  missions: {
    list(filter?: MissionFilter): Promise<MissionView[]>;
    get(id: string): Promise<MissionView | null>;
    finish(id: string, summary: string): Promise<void>;
  };

  fs: {
    readProjectFile(rel: string): Promise<string>;
    writeProjectFile(rel: string, text: string): Promise<void>;
    /** 用户显式选择的 vault；与项目根分开授权 */
    vault: {
      root(): Promise<string>;
      read(rel: string): Promise<string>;
      write(rel: string, text: string): Promise<void>;
      list(rel: string): Promise<FsEntry[]>;
    };
  };

  net: {
    fetchJson(url: string, init?: RequestInit): Promise<unknown>;
  };

  executors: {
    register(adapter: ExecutorAdapter): () => void;
  };

  ui: {
    registerView(view: PluginViewContribution): () => void;
  };

  tools: {
    register(tool: AgentTool): () => void;   // 通过 MCP 暴露给 Agent
  };

  chat: {
    draft(input: { text: string; context?: PluginContextBlock }): Promise<void>;
  };

  links: {
    attach(todoId: string, link: ExternalLink): Promise<void>;
    list(todoId: string): Promise<ExternalLink[]>;
  };

  secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };

  notify(message: string, options?: { level?: "info" | "warn" | "error" }): void;
}

export interface PluginViewContribution {
  id: string;
  title: string;
  location: "main" | "settings" | "sidebar";
  entry: string;
  icon?: string;
}

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export interface ExternalLink {
  kind: string;
  ref: string;
  title?: string;
}

export interface PluginSqlite {
  exec(sql: string, params?: unknown[]): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export interface ExecutorAdapter {
  id: string;
  label: string;
  kind: "acp" | "native";
  probe(): Promise<{ available: boolean; version?: string }>;
  start(input: RunInput): Promise<RunHandle>;
  steer?(handle: RunHandle, text: string): Promise<void>;
  cancel(handle: RunHandle): Promise<void>;
}
```

### 能力边界

- `todos/runs/missions` 返回 **detached view**，不是可变 store 对象；
- 写操作必须经过 Host service，写事件、审计、broadcast；
- `fs` 只接受项目相对路径，`realpath` 后必须在项目根内；
- `net` 必须声明 `permissions: ["net"]` 才能用（`ctx.api.net.fetchJson` 运行时检查）；当前不做 host 白名单 / 协议限制，需要时再加；
- `secrets` 用 Electron `safeStorage` 加密；
- 插件不能访问其他插件 storage/secrets；
- Node utilityProcess 仍然可以 `require` 原生模块；因此权限是 **API 层的受信边界**，不是完整 OS 沙箱。安装插件即表示信任它。

---

## 9. 权限

```text
state:read          读取 todos / runs / missions
tasks:write         创建/修改任务
runs:dispatch       启动/停止 run
fs:project          项目内文件读写
fs:vault            用户选择的 vault 文件读写（Notes）
storage:sqlite      插件私有 SQLite
net                 HTTP(S) 请求（`ctx.api.net.fetchJson`，未声明直接拒绝）
spawn               启动子进程
secrets:read        读取插件自己的 secret
notify              发通知
ui:view             注册 UI 面板（P2）
agent:tools         向 Agent 暴露工具
```

规则：

- 安装时展示全部权限；
- 启用时再次确认高风险权限（`spawn` / `fs:project` / `secrets:read`）；
- 运行时每次敏感调用检查（`net.fetchJson` 也走这条；插件进程内自己 `fetch` 不受此限，那是受信代码的固有风险）；
- 拒绝时返回结构化错误，插件不得静默绕过；
- 权限变更后需要重新确认；
- 所有敏感调用写 audit event。

---

## 10. 事件

P0 只读，不允许同步修改核心状态。

```text
app.ready
todo.created
todo.updated
todo.confirmed
run.queued
run.started
run.completed
run.failed
mission.created
mission.finished
message.created
```

规则：

- 事件 payload 是 detached view；
- 监听必须节流/异步，不阻塞主流程；
- `terminal.output` 不进入 P0；如需要，单独权限 + 采样/节流；
- 插件不能通过事件修改 run/todo，只能调用命令/API；
- 事件失败不影响主流程，只记录日志。

---

## 11. Executor 插件

当前 `EXECUTORS` 是硬编码的，这是最重要的插件化点。

### 目标

- 插件可以注册 `claude` / `codex` / 自定义 ACP；
- Chat 的 Agent 选择器出现新执行器；
- 与 dsh 相同的 run/steer/cancel/usage 语义。

### 接口

```ts
interface ExecutorAdapter {
  id: string;
  label: string;
  kind: "acp" | "native";
  probe(): Promise<{ available: boolean; version?: string }>;
  start(input: {
    runId: string;
    todo: TodoView;
    agent: AgentView;
    cwd: string;
    prompt: string;
    signal: AbortSignal;
    onEvent(event: ExecutorEvent): void;
    onPermission(request: PermissionRequest): Promise<PermissionDecision>;
  }): Promise<RunHandle>;
  steer?(handle: RunHandle, text: string): Promise<void>;
  cancel(handle: RunHandle): Promise<void>;
}
```

### 约束

- Executor 不能直接写 DB；
- 通过 `onEvent` 上报 message/tool/usage；
- 通过 `onPermission` 请求审批；
- `probe()` 结果进入 Agent 能力矩阵；
- 失败要有分类（auth / rate_limit / timeout / other）；
- 插件禁用后，已绑定该执行器的 Agent 标记“执行器不可用”。

---

## 12. UI 插件

### P2 才做

> 面板化（`workbench.panel` / `workbench.page`）的完整方案见 [`ARCH-plugin-panels.md`](ARCH-plugin-panels.md)：第三方 UI 从整页扩成 panel/page，Chat 常驻工作台，DeckCraft 作为第一个消费者。
> **P0/P1 已落地**：`plugin://` iframe、工作台 panel/page、插件选中 → Chat context；`installFromUrl` / 签名 / Deck 引擎 / MCP 仍待 P2–P4。

- `views` 支持 `settings.section` / `main` / `sidebar` / `workbench.panel` / `workbench.page`；
- view 是 **sandbox iframe**；
- 不允许直接访问 renderer DOM / React / `window.harness`；
- 通过 `postMessage` RPC 调用 Host API；
- 插件 UI 不能读 Node / 文件系统；需要数据必须走 iframe RPC 到 main。

```html
<iframe
  sandbox="allow-scripts allow-forms"
  src="plugin://ai.cockpit.notes/ui/index.html"
/>
```

### 安全

- `allow-same-origin` 不给；
- CSP 限制；
- 不加载远程脚本；
- 弹窗/下载需用户手势；
- view 崩溃不影响主窗口。

---

## 13. 数据模型

主库只存插件元数据，不存插件业务数据：

```sql
plugins (
  id TEXT PRIMARY KEY,
  version TEXT,
  path TEXT,
  enabled INTEGER,
  builtin INTEGER,
  manifest TEXT,
  permissions TEXT,
  installed_at INTEGER,
  last_error TEXT,
  last_run_at INTEGER
)

plugin_kv (
  plugin_id TEXT,
  key TEXT,
  value TEXT,
  updated_at INTEGER,
  PRIMARY KEY (plugin_id, key)
)

plugin_secrets (
  plugin_id TEXT,
  key TEXT,
  value BLOB,
  updated_at INTEGER,
  PRIMARY KEY (plugin_id, key)
)

todo_links (
  id TEXT PRIMARY KEY,
  todo_id TEXT,
  plugin_id TEXT,
  kind TEXT,
  ref TEXT,
  title TEXT,
  created_at INTEGER
)
```

- 插件自己的业务索引（如 Notes 的 `notes.db`）放在 `userData/plugins/<id>/data/`；
- Host 不读取插件私有 DB；
- `todo_links` 是通用的外部引用，GitHub/Linear/Notes 共用。

---

## 14. 安装与分发

### 格式

支持 **目录安装** 和 **`.cockpit-plugin` zip**；签名 / 版本回滚 / 市场是后续。

```text
my-plugin/
  plugin.json
  main.mjs
  assets/
```

构建独立插件包：

Notes 作为 **first-party 内置插件**随 App 提供，不需要额外安装；其他第三方插件可从 Settings → 插件安装 `.cockpit-plugin` / 目录。

### 安装流程

1. 选择一个包含 `plugin.json` 的目录；
2. 校验 manifest / apiVersion / engines；
3. 展示权限；
4. 复制到 `userData/plugins/<id>`；
5. 先禁用；
6. 用户启用后加载；
7. 失败保留错误信息；版本回滚后续实现。

### 规则

- 不在运行时 `npm install`；
- 插件必须自带依赖；
- 路径穿越/zip slip 防护；
- 可选 SHA256 / 签名（P1）；
- 第一版只支持本地安装，不做市场；
- 内置插件只读、不可卸载。

---

## 15. 安全模型

必须写清楚：

> **Harness 插件是受信代码，不是不可信沙箱。** 安装插件等于允许它在你的用户权限下运行。

防护：

- 安装时权限确认；
- utilityProcess 隔离 + 崩溃隔离；
- Host API 路径/权限检查；
- secrets 单独命名空间；
- 不加载 renderer 主树；
- UI iframe sandbox；
- 日志脱敏；
- 不自动更新；
- 高风险 `spawn` 单独确认；
- 插件目录不允许 symlink 逃逸。

---

## 16. 代码落点

```text
electron/
  plugins/
    host.mjs                 # 生命周期 / 权限 / RPC / 命令路由分发
    spec.mjs                 # manifest schema / 路径 / 权限 / activation 校验
    router.mjs               # namespace / slash / card / pi 资源 / CLI 路由
    runtime.mjs              # utilityProcess 入口
    executor-registry.mjs
    plugin-db.mjs
  services/
    todos.mjs
    runs.mjs
    missions.mjs
    agents.mjs
    events.mjs
src/
  components/Plugins.tsx     # 设置 → 插件
  components/PluginView.tsx  # P2 iframe
  types/plugin.ts
scripts/
  verify-plugins.mjs
```

> 需要先把 `electron/main.mjs` 的领域逻辑拆成 services；否则 Plugin API 会直接绑死在 2000 行主文件上。

---

## 17. 分期

### P0：基础插件（5～7 天）

- manifest 校验 / 版本
- 本地目录/zip 安装
- enable / disable / remove
- utilityProcess 加载
- 命令注册
- 只读事件
- storage / settings
- Settings → 插件页
- 日志 / 崩溃隔离
- 示例 `run-notifier`

**验收：** 安装示例插件 → 命令出现在命令面板 → run 完成后发通知；插件崩溃不拖垮 App。

### P1：集成能力（1～2 周）

- 权限系统
- Executor registry
- `todos.create/update`
- `net` / `fs:project`
- secrets
- 插件包校验
- 内置插件

**验收：** mock executor 插件能从 Chat 启动 run、上报消息、取消。

### P2：UI 插件（2～4 周）

- sandbox iframe
- settings/sidebar/main slot
- 插件 SDK types
- 签名/市场
- 升级/回滚

---

## 18. 验证

```sh
npm run typecheck
node scripts/verify-plugins.mjs
npm run build
```

覆盖：

- manifest 非法 / 版本不兼容
- 未授权 API 拒绝
- 插件崩溃隔离
- 禁用后命令消失
- Executor 启动/停止
- 插件存储隔离
- zip slip / 路径穿越
- 插件卸载无残留命令
- 事件节流

---

## 19. 示例插件

### `run-notifier`

manifest：

```json
{
  "id": "com.example.run-notifier",
  "apiVersion": 1,
  "permissions": ["state:read", "notify", "net"],
  "activation": ["onRun:completed"],
  "contributes": {
    "events": ["run.completed"],
    "commands": [{ "id": "notifier.test", "title": "发送测试通知" }]
  }
}
```

入口：

```js
export async function activate(ctx) {
  ctx.events.on("run.completed", async ({ run, todo }) => {
    const url = await ctx.settings.get("webhook");
    if (url) await ctx.net.fetchJson(url, { method: "POST", body: JSON.stringify({ run, todo }) });
    ctx.notify(`run ${run.id} 完成`);
  });

  ctx.commands.register("notifier.test", async () => {
    ctx.notify("Notifier 工作正常");
  });
}
```

### `notes`（first-party）

见 [`PLUGIN-notes.md`](PLUGIN-notes.md)。

### `analytics`（first-party）

见 [`PLUGIN-analytics.md`](PLUGIN-analytics.md)：`workbench.panel` **原生渲染**（`src/components/pluginViews.ts` 的 `NATIVE_PANELS`，无 entry、不走 iframe，和 Chat 并排），只存快照，不需要任何数据权限。

---

## 20. 已实现（P0）

```text
electron/plugins/host.mjs       # 发现 / 生命周期 / RPC / 权限 / 命令
electron/plugins/runtime.mjs    # utilityProcess 入口 + PluginContext
plugins/cockpit-wiki/plugin.json       # Notes 独立插件 manifest
plugins/cockpit-wiki/main.mjs          # vault 索引 / API / commands / mission event
src/components/Notes.tsx        # first-party Obsidian-like UI（随 App 提供，但仅在插件启用时出现）
src/components/Settings.tsx     # 设置 → 插件
```

已实现：

- 内置插件扫描、userData 插件安装目录
- manifest / apiVersion / 目录路径校验
- utilityProcess 启动 / 停止 / 崩溃隔离
- 命令注册与命令面板触发
- 只读事件（当前接入了 run.completed / run.failed / mission.finished）
- 插件 settings / storage
- `todos.create/update`、`links.attach/list`
- `fs.pickDirectory`、`ui.openView`、`chat.draft`、`notify`
- Wiki 内置 first-party 插件：Source / Page / Citation / Review、CodeMirror 编辑、多 tab / 分屏 / Graph、任务 / Chat 联动

当前限制：

- 第三方 iframe view 已开放（`workbench.panel` / `workbench.page`，P0/P1）；文件 / Deck 引擎 RPC 与 MCP 仍待
- Executor 注册 / Agent tools / MCP 尚未接入
- 安装支持目录与 zip；签名 / 市场未做
- 权限是 API 层检查；utilityProcess 不是 OS 沙箱
- Wiki 作为 first-party 内置插件随 App 提供；第三方插件仍使用 manifest/runtime

## 21. 待拍板

1. 第一版只做本地受信插件，还是直接做市场？
2. Executor 插件是否优先于 UI 插件？
3. 是否允许插件 `spawn` 子进程？
4. 插件 UI 是否必须 iframe，还是 first-party 可以先内置 React？
5. 插件包是否需要签名，还是 SHA256 + 权限确认即可？
6. dsh 插件是否单独作为 Agent 扩展，不混入 Harness 插件？

**建议：** 先做 P0 命令/事件/执行器，本地受信插件；UI 插件和市场上线前不要碰。
