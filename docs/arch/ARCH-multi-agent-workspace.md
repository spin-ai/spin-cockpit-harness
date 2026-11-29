> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：4+1 视图：宿主 / 执行 / 存储 / 远程

# Cockpit Harness 架构方案（4+1 视图）

> 对应需求 `docs/product/REQ-multi-agent-workspace.md`（76 条）· 参考实现 `dsh`（DeepSeek Harness，作为执行层接入，不是本地文档）
>
> **结论**：自研 Electron 壳 + **dsh 作为执行层（ACP）** + 终端 / worktree 模块**自研重写**（早期计划是拷入 vendor，实际没做，见 §3.3）。
> dsh 用协议依赖、不读它的 Cordis 插件树。

> **2026-11-29 复核**：ACP 走 `dsh --profile acp`（`electron/acp.mjs`）、`mcpServers` 注入、SQLite WAL 存储、worktree / pty 复用均与本文一致。本文的偏差已按代码修正：旧的「Run 必须先有 Todo」模型已被 [`ARCH-workbench-execution.md`](ARCH-workbench-execution.md) 替代（§1.3），开发 / 物理视图里 pnpm / better-sqlite3 / vendor 目录 / 200MB 包体 / 自动更新 / 公证 这几项与实现不符（§3–§4）。领域对象的不变量以 [`ARCH-workbench-execution.md`](ARCH-workbench-execution.md) 为准（该文 11-24 更新，更贴近当前代码）。

## 0. 决策摘要

| 决策 | 选择 | 理由 |
|---|---|---|
| 宿主 | 自研 Electron + React + TS | 产品形态是编排控制台，不是 IDE |
| 执行 | **dsh `--profile acp`**，每 run 一个会话 | 会话/工具/审批/技能成熟，事件结构化 |
| 开源参考实现 | **只读对照 `third-part/`**（不入库），代码自己重写（计划里的 vendor 拷入未执行） | 避开许可证与上游漂移；一次性 pin 版本、不跟上游 |
| 存储 | 本地 SQLite（WAL） | 单文件、可备份、并发够用 |
| 远程 | `ssh host 'dsh --profile acp'` + git worktree | MVP 不写守护进程，协议跑在 SSH stdio 上 |
| 不做 | 代码编辑器、域面板、多租户 | 域面板归 IDE；一期单人 |

---

## 1. 逻辑视图

### 1.1 分层

```
┌──────────────────────────────────────────────────────────┐
│ UI（Renderer）                                            │
│ 看板 / 任务详情 / 会话 / 收件箱 / 统计 / 主机              │
└───────────────▲──────────────────────────────────────────┘
                │ IPC（类型化 RPC）
┌───────────────┴──────────────────────────────────────────┐
│ Application（Main）                                       │
│ TodoService · RunService · Scheduler · InboxService       │
│ ContextBridge · ApprovalService · AuditService            │
└───────▲───────────────▲──────────────▲───────────────────┘
        │               │              │
┌───────┴──────┐ ┌──────┴──────┐ ┌─────┴──────────┐
│ Domain       │ │ Executor    │ │ Integrations   │
│ Todo/Run/    │ │ ACP Client  │ │ Git/Worktree   │
│ Agent/Host   │ │ ProcessSup  │ │ SSH · IDE link │
└───────┬──────┘ └──────┬──────┘ └─────┬──────────┘
        │               │              │
┌───────┴───────────────┴──────────────┴───────────────────┐
│ Infrastructure：SQLite · 文件系统 · 日志 · 密钥库          │
└──────────────────────────────────────────────────────────┘
```

**依赖规则**：Domain 不依赖 Electron、不依赖 dsh/参考实现；Executor 与 Integrations 只通过接口被 Application 调用；UI 只依赖 IPC 契约。

### 1.2 模块职责

| 模块 | 职责 | 复用来源 |
|---|---|---|
| `core/domain` | Todo/Run/Agent/Host 状态机与不变量 | 自研 |
| `core/scheduler` | 队列、并发上限、同目录串行、依赖阻塞 | 自研 |
| `core/executor` | ACP 会话生命周期、事件映射、取消/重试 | ACP 协议；参考实现 `src/main/acp` |
| `core/worktree` | 创建/复用/清理 worktree，run 绑定 | 参考实现 `src/main/git/*worktree*`、`src/shared/worktree/*` 改写 |
| `core/terminal` | pty 拉起 Agent、输出尾部、steer 写入 | 参考实现 `src/main/terminal/*` 改写 |
| `core/agent-launch` | CLI 探测、启动参数、resume、审批预设 | 参考实现 `src/main/agent-launch/*`、`src/shared/agent-launch/*` |
| `core/inbox` | 决策/失败/待验收提醒、已读/归档 | 自研 |
| `core/audit` | 命令、注入、时长、token/成本 | 自研 |
| `core/context` | Envelope 缓存、pin/stale、深链 | 自研（IDE 侧发布） |
| `ui/board` | 看板、卡片、拖拽、筛选 | 开源看板交互参考 |
| `ui/kit` | 按钮/弹层/表格/终端/diff | 参考实现 UI 组件选摘 |

### 1.3 领域模型与调度不变量

> **领域对象与安装规则以 [`ARCH-workbench-execution.md`](ARCH-workbench-execution.md) 为准**（2026-11-24 更新、带 M0–M4 迁移与落地状态，I1–I10 十条不变量在它的 §2.2）。本节只保留**本文负责的那部分**：调度与队列的运行时行为。下面这张关系图是旧模型，标了「已被替代」的部分不要再引用。

```text
旧模型（2026-11，已被弃用）：Host 1─n Agent 1─n Run n─1 Todo（Run 必须先有 Todo）

当前模型（以 ARCH-workbench-execution §2.1 为准）：
Project 1─n Todo 1─n Run(aCP/pty, todoId 可空) 1─n Message
         ╰─n Thread（可纯聊天，可后转任务）
         ╰─n Terminal（pty；可承载 Run，也可只是人的 shell）
Tab / Pane  只是视图：不拥有进程、执行或任务的生命周期
```

**Run 的安装规则**（详见 ARCH-workbench-execution §2.2 / §5.1）：`dispatchTodo()` 是任务 Run 的唯一创建入口；探索 Run 与纯聊天 Run 允许 `todoId=null` 之后关联；手动 Terminal 关联任务**不创建** Run。

**Run 状态机**：`queued → running → (waiting_input) → completed | failed | cancelled`（另加 `interrupted`，应用退出后恢复时写入）；Todo 侧由用户 / Agent 推进。状态写点可审计——只有 `stopRun` 结算 Run。

**调度不变量**（本节负责，别处不再重复写）：

- **同一 cwd 串行**：并发排队，原因可见（超并发 / 等待目录 / 依赖未完成）；调度器按 `run.projectId + run.cwd + run.agentId` 工作，不能因 `todoId=null` 静默跳过。
- **排队原因必须落库**：`tick()` 改 `queueReason` 时同步广播 + persist，否则重启后界面上只剩一个没有原因的「排队」。
- **调度是事件驱动的**：`tick()` 由 send / assign / retry / 设置变更 / run 结束触发；启动时（窗口起来 1.5s 后）补一次，并开 5s 兜底定时器——只在本进程确实有 `queued` run 时才扫。没有这层兜底，应用在「run 已入队、`startRun` 还没写 `running`」之间退出 / 崩溃，重启后那个 run 会永远排队且没有原因（2026-11-22 #1058 / r1924 就是这样卡住的）。
- **启动失败的 run 要结算**：`startRun` 抛在 `status=running` 之前时按失败收尾（`failQueuedRun`），不能留在队列里让兜底 tick 每 5s 重试一次。
- **回写完整性**：Run 结束必须写「结论 + artifact」，否则 Todo 标黄、不得进 `done`（artifact 落 `artifacts` 表，不在文件系统里）。

### 1.4 关键接口

**ACP（执行层）**：`initialize` → `session/new(cwd)` → `session/prompt` → `session/update`* →（`session/request_permission`）→ `session/cancel` / `session/close`。协议 v2，锁 dsh 版本。

**回写通道（实际）**：终端 Agent 只能通过一条**窄通道**调主进程：`harness whoami / note / report`（`electron/agent-cli.mjs`，HTTP + token，token 绑定 run）。不存在计划里的 `todo list/show/claim/...` 完整 CLI，也不存在 `run log --tail` / `artifact link` / `context get/set`——这些能力由 MCP 工具提供：

| MCP server | 工具 |
|---|---|
| `electron/mcp-bridge.mjs`（`cockpit-mission`） | `mission_plan` / `task_delegate` / `task_list` / `task_get` / `task_review` / `task_steer` / `task_retry` / `mission_finish` |
| `electron/harness-mcp-bridge.mjs`（`cockpit-harness`） | `harness_whoami` / `harness_note` / `harness_report` |
| `electron/wiki-mcp-bridge.mjs` | `wiki_*` / `memory_*` / `run_read` / `persona_lookup` 等（只读工具） |
| `electron/browser-mcp-bridge.mjs` / `deck-mcp-bridge.mjs` | 浏览器 / 演示插件工具 |

**IDE 交接（部分未做）**：`yieldmind-ide://open?path=...` 深链**已存在**（`electron/main.mjs` 在 artifact 创建时生成）；计划里 IDE → Harness 的 `POST /api/context` **接收端不存在**，IDE 侧的 Context 回传还没做（Harness 内自己的「预览拾取 → Chat chip」是另一条已落地的链路，见 [`ARCH-ui-context.md`](ARCH-ui-context.md)）。

### 1.5 需求映射（简表）

> 下表左侧的 `domain.todo` / `ui/board` / `core.*` 是 §1.1 里的**逻辑分层名**，不是目录（实际目录见 §3.3）。

| 需求 | 主模块 |
|---|---|
| A 主机/Agent | `agent-launch` + `HostRegistry` + 心搏 |
| B TODO/看板 | `domain.todo` + `ui/board` + `scheduler` |
| C 分派/广播 | `scheduler` + `worktree` + 多个 ACP 会话 |
| D 会话/纠偏 | `executor` + `ui/session` + 审批 |
| E 回写/收件箱/审计 | `inbox` + `audit` + `artifact` |
| F 远程 | `ssh` 传输 + 同一 ACP 客户端 |
| G 布局 | 固定四区 + 可缩放侧栏 + 保存布局 |
| K/M IDE 交接 | `context` + 深链 + 只读预览 |

---

### run 续跑（ACP session/resume）

`runs.acp_session` 记录这个 run 的 ACP 会话 id。应用退出后 run 会被 `recoverMissions()` 标成 `interrupted`（本来就是），
但**会话本身还在 dsh 的磁盘上**：`dsh --profile acp` 的 `agentCapabilities.sessionCapabilities` 是 `{ close, list, resume }`。

- `runResume({ runId })`：把 run 放回 `queued`，写 `resumeSessionId = acpSession`；
- `startRun()`：有 `resumeSessionId` 时用 `client.resumeSession(id, cwd)`，**cwd 用原 run 的 cwd**（绝不新建 worktree，否则上次未提交的改动就丢了）；续不上（`session is not resumable`）就老实报一句再开新会话；
- 实测约束（`npm test -- acp-resume`）：`cwd` 必填；响应不含 sessionId；活跃会话不能在同进程内 resume；不存在的 id 会明确报错。

---

## 2. 进程视图

### 2.1 进程拓扑

```
Electron Main（控制面）
├── SQLite（WAL）
├── Scheduler（单线程事件循环 + 定时器）
├── ExecutorSupervisor
│   ├── run A → dsh --profile acp（子进程，stdio）
│   ├── run B → ssh host → dsh --profile acp（管道）
│   └── git worktree / pty 子进程
└── Renderer（1 个，UI）

外部：IDE（深链/Context 上报）、Git、SSH
```

- 每个 run 一个 dsh 进程，**故障隔离**；后续可做每主机池化。
- UI 不直接持有子进程；Main 统一管理生命周期与背压。
- 所有事件先落库再推送（SSE/IPC），保证刷新可恢复。

### 2.2 一次 run 的时序

```
UI / Scheduler          Executor              dsh(ACP)            SQLite
    │ start run            │                     │                  │
    │─────────────────────>│ spawn+initialize     │                  │
    │                      │────────────────────>│                  │
    │                      │ session/new(cwd)     │                  │
    │                      │────────────────────>│                  │
    │                      │ session/prompt       │                  │
    │                      │────────────────────>│                  │
    │                      │<── session/update ──│  (流式消息/工具)  │
    │<── event/message ────│── append ──────────────────────────────>│
    │                      │<── request_permission│                  │
    │<── approval ─────────│── allow/deny ───────>│                  │
    │                      │<── prompt result ────│                  │
    │<── run.finished ─────│── writeback ───────────────────────────>│
```

### 2.3 并发与队列

- 每 Agent `max` 并发；超限排队。
- 同 `cwd` 串行（文件锁 + DB 标记）；跨 worktree 并行。
- 广播：一个 Todo → N 个 worktree + N 个会话，产物并列。
- 停机恢复：队列持久化；`running` 重启后标记中断，可重试（不伪造完成）。

### 2.4 失败与恢复

| 故障 | 处理 |
|---|---|
| dsh 进程崩溃 | run=failed，保留日志，允许重试（新 run） |
| SSH 断线 | 重连后 resume/新会话；不重复执行 |
| 审批超时 | run=waiting_input，进收件箱 |
| 应用重启 | 队列恢复；运行中标记 interrupted |
| 磁盘/DB 错误 | 只读降级，禁止派活 |

### 2.5 安全

- 每 Agent：工具白名单 + `allow/ask/deny` 审批。
- 危险命令走 ACP `request_permission`，UI 决策并审计。
- SSH 凭据进系统密钥库；日志脱敏；注入与命令全量审计。

---

## 3. 开发视图

### 3.1 仓库结构（实际）

> 下面这份是**计划里的 monorepo 分层**（`apps/desktop` + `packages/*` + `vendor/reference`），**没有实施**。代码实际是扁平结构，见 §3.3 的对照。

```text
apps/desktop/          Electron main / preload / renderer
packages/core/         domain + scheduler + services（纯 TS）
packages/executor/     ACP client、进程监管、事件映射
packages/integrations/ git/worktree、ssh、ide-link
packages/ui/           board / detail / session / inbox / stats
vendor/reference/      pin commit 的复用模块 + NOTICE
docs/                  需求与架构
```

### 3.2 构建与测试（实际）

- **npm**（不是 pnpm）+ TypeScript strict + Vite（renderer 走 `vite build`，没有 electron-vite）。
- **SQLite：`node:sqlite`**（Electron 内置、零原生依赖，和 knowledge / memory / persona 同一个引擎）；没有 `better-sqlite3`。
- 测试：`node tests/run.mjs`（`tests/` 下按 core / persona / knowledge / memory / im / bot 分组；没有 Playwright 套件，UI 用 `preview:*` 的 headless Chrome 断言 + 截图）。
- 静态闸门：`typecheck` / `build` / `verify:design` / `verify:docs` / `verify:ipc` / `verify:plugins` / `verify:pty` / `verify:persona`。
- 离线可跑：mock provider；不需要外部 key。

### 3.3 开源实现复用策略（计划与实际）

**计划**（未执行）：拷入 `vendor/reference/`，pin 一个 commit、记 NOTICE、不 merge 上游；需要安全修复时只 cherry-pick 单文件。

| 计划复用的模块 | 计划方式 |
|---|---|
| `agent-launch/*` | 拷入 `vendor/reference/agent-launch`，去 Electron IPC |
| `git/*worktree*` | 拷入 `vendor/reference/worktree`，去 store 依赖 |
| `main/terminal/*` | 拷入 `vendor/reference/terminal`，换成我们的通道 |
| `main/acp/*` | 选摘会话 / 事件 / 审批 |
| `sidebar/workspace-board/*` | 拷 UI 组件，接我们的数据模型 |

**实际做法**：**没有 vendor 目录**。第三方源码只放在 `third-part/<repo>/`（本地只读副本、整个目录被 git 忽略、不入库），按「只读不改」的方式对照参考，然后在 `electron/` / `src/` 里自己重写。引用时标 `仓库 @ commit`（见 AGENTS.md 红线 2）。

**实际仓库结构**：

```text
electron/           主进程（main.mjs / db.mjs / acp.mjs / mcp-bridge.mjs / worktree.mjs …）
electron/{bot,im,knowledge,memory,persona,plugins,reports,requirements}/  域模块
src/                渲染层（components/ office/ wiki/ selectors/ + App.tsx）
plugins/            first-party 插件（notes / zhulong / pptx / panel-demo）
tests/              node 用例（按分组）
scripts/            构建 / 安装 / 校验 / 预览
third-part/         第三方只读参考（不入库）
```

### 3.4 dsh 依赖策略

- 依赖**版本**（安装包内置或首启下载），不读源码。
- 只依赖 ACP v2；升级前跑契约测试（会话、流、审批、取消、resume）。
- 失败回退：`dsh --profile headless` 或原生 CLI；不阻塞产品启动。

---

## 4. 物理视图

### 4.1 本地部署

```
macOS / Windows / Linux
└── Cockpit Harness.app
    ├── Electron Main + Renderer
    ├── SQLite  ~/Library/Application Support/Cockpit Harness/harness.db
    ├── 日志 / 缓存 / 截图
    └── 内置 dsh（或首启下载，校验签名）
外部依赖：git；可选 IDE
```

### 4.2 远程部署

```
Harness ──ssh──> host
                 ├── dsh（同版本，校验）
                 ├── git
                 └── ~/Documents/Cockpit Harness/worktrees/<repo>/<run>
```

无守护进程；SSH 通道上跑 ACP stdio。断线重连 60s 内；离线队列保留。

### 4.3 数据与产物

- SQLite（WAL）：`todos` / `runs` / `messages` / `events` / `artifacts` / `delegations` / `mission_plans` 等；单文件，可备份，文件位置 = `app.getPath("userData")`。
- 产物：**落在 `artifacts` 表**（`todo_id` / `run_id` / `kind` / `ref` / `deep_link`），**没有** `userData/artifacts/<run>/` 这样的文件目录。
- 域模块各用独立库可删可重建：`userData/knowledge/kb.db`、`userData/memory/mem.db`、`userData/persona/persona.db`、`userData/im/sessions.json`。
- IDE：只存深链（`yieldmind-ide://open?...`）与 Context 快照；数据实体在 IDE 侧。

### 4.4 分发（实际状态）

- 三平台构建产物都有（GitHub Releases：mac dmg / win exe / linux AppImage），但**没有代码签名与公证**：macOS 会被 Gatekeeper 拦、Windows 会触发 SmartScreen，安装页已写明。
- **包体远超 200MB**：内置 dsh 单文件运行时本身约 309MB（见 [`ARCH-package-size.md`](ARCH-package-size.md) 的实测快照）；不要再用 200MB 作预算。
- **不是「自动更新」**：产物靠 Releases 手动下载；`electron-builder` 只生成 `latest*.yml` 元数据，应用内没有升级流程。

---

## 5. 场景视图

### S1 早会派活（A/B/C）

生成计划 → 看板卡片 → 选 Agent → 创建 worktree → ACP `new/prompt` → 状态流回卡片。

### S2 运行中纠偏（D2）

卡片发现动作不对 → 会话发消息 → 若 run 运行中，`session/prompt` 进入同一会话（排队/步边界）→ 回执「已注入」；否则新评论。

### S3 收工回写（E2/E3）

Agent 结束 → 校验结论 + artifact → Todo `in_review` → 收件箱 → 采纳/打回；打回生成新 run。

### S4 广播对比（C2）

同一 Todo → N 个 worktree/会话 → 产物并列（diff/预览）→ 采纳一个，其余标记放弃。

### S5 远程执行（F）

添加主机（安装命令 + token）→ `ssh` + dsh 检查 → 派活 → 断网 30s → 重连不重复执行。

### S6 IDE 交接（K/M）

IDE 选中 → `POST /api/context` → 派活默认携带 → 产物出预览 → 深链回 IDE 并保留选中。

---

## 6. 里程碑与风险

| 阶段 | 内容 | 周期 |
|---|---|---|
| M0 | 壳 + SQLite + 四区 UI + 设置 | 1 周 |
| M1 | ACP 单机闭环：派活/流式/审批/回写/worktree | 2 周 |
| M2 | 队列/广播 + 收件箱 + 审计 + 统计 | 2 周 |
| M3 | SSH 远程 + 重连 + IDE 深链/Context | 2 周 |
| M4 | 打包/签名/更新 + 首启 | 1 周 |

**风险**：dsh 仍是 developer preview（锁版本 + 契约测试）；ACP 审批/steer 语义需实测；参考模块与 IPC 解耦工作量；worktree 边界（锁/清理/冲突）。


## worktree 生命周期（2026-11-22）

**为什么建**：每个 run 一个独立 worktree，避免并发 agent 互相覆盖工作区，也避免把主检出弄脏。目录在 `~/Documents/Cockpit Harness/worktrees/<repo>/<todo>-<run>-<rand>`（历史版本在 `~/Documents/YieldMind/worktrees`，两套都认）。

**代价**：不清就堆——一次实测 13 个目录、853MB（含 agent 自己装的 node_modules），外加一堆 `harness/*` 分支。

**现在的规则**：

- `worktreeMode`：`auto`（默认，git 才建）/ `always` / `never`
- `worktreeKeepDays`（默认 7）：应用启动时清掉超过 N 天的 harness worktree；**0 = 不清**
- 清理只动两套 worktree 根下的目录，跳过正在跑的 run 的 cwd
- 分支默认只删**已并入 HEAD** 的；未合并的保留（不会丢提交）
- 设置 → 执行 → 「立即清理」可手动全清（keepDays=0）
- 清理会扫**所有项目的仓库**，不只是当前活动项目
