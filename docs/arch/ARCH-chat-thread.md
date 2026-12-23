> 层：架构 · 状态：已落地 · 核对：2026-11-20 · 覆盖：thread 模型与 send 状态机，含人格 bot 的 bot thread 与多会话

# CHAT：从「两态」到「单会话（thread）」

> 起因：Chat 在两个状态间切换（未选任务 = 分派表单，选中任务 = 会话），但这不是产品设计，而是数据模型的副作用——消息只能挂在 `todo_id` 上，没有任务就没有地方放消息。
> 本文记录改造后的模型、`send` 状态机、迁移方式与遗留边界。差距基线见 [`GAP-chat.md`](../product/GAP-chat.md)。
> 纯聊天与探索执行见 [`ARCH-workbench-execution.md`](ARCH-workbench-execution.md)（部分落地）：纯聊天已不再创建隐藏 `kind=chat` Todo，改用无 Todo 的对话 Run（`thread.chatOnly`，可转任务）；关视图不再取消运行。

---

## 1. 根因

改造前：

```
todos(id, ...)
messages(id, todo_id, ...)     ← todo_id 是消息的宿主
TaskChat({ todo: Todo | null }) ← 组件唯一输入是“有没有任务”
dispatch() { 先建 todo，再建 run }
```

因果被写反了：**先有任务，才有对话**。于是只能加一个 `todo == null` 分支当“分派表单”，两态由此产生。副作用：

- 分派、发送、附件、快捷键……每个能力都要在两条分支写两遍；
- 分派原话不入会话（`dispatch` 不写 user message），任务会话第一屏只有 `system: run started`；
- 分派失败（如没有 agent）会先落一个孤儿 todo 再抛错；
- 真正的“不绑任务的会话”（D5 全局对话）在表结构上无法表达。

---

## 2. 目标与非目标

| 目标 | 非目标（本期不做） |
|---|---|
| 一个会话实体，消息挂 session，不挂 task | 无任务的“纯聊天”ACP 会话（需要常驻 client，P1） |
| Chat 只有一种渲染：永远是一个 thread | 把 Chat 做成看板 / 并行总览 |
| 派活 = 会话里的一条消息 → 任务草稿 | agent 在 Terminal 内启动、由 harness 捕获完成（P0 遗留） |
| 纠偏有真实投递回执，不伪造「已注入」 | 消息虚拟化 / Markdown / diff 渲染 |
| 任务操作只在 TODO 行内维护，Chat 不重复 | 多标签会话、thread 归档 |

---

## 3. 数据模型

### 3.1 新增/变更

```sql
threads(
  id, todo_id,            -- todo_id 为空 = 尚未派活的“新任务”会话
  title, project_id, project, agent_id,
  created_at, updated_at
)

messages(
  id, todo_id, run_id, role, kind, content, injected, created_at,
  thread_id,              -- 新增：真正的宿主
  delivery                -- 新增：pending | injected | failed（仅纠偏消息）
)
```

- `messages.todo_id` 保留但由 thread 派生，只用于按项目过滤与旧数据兼容。
- 一个 todo 对应一个 thread；thread 可以先于 todo 存在。
- `delivery` 只描述“这条纠偏消息投递到 run 的结果”，不是任务状态。

### 3.2 迁移（`electron/db.mjs`）

启动时自动执行，幂等：

1. 读取旧行，`ALTER TABLE messages ADD COLUMN thread_id / delivery`（失败即已存在）；
2. 每个没有 thread 的 todo 生成一个 thread（`th<seq>`，继承 title / projectId / cwd / agentId）；
3. 每条 `thread_id` 为空的消息，按 `todo_id` 回填到对应 thread；
4. 没有任何 todo 归属的孤儿消息丢弃；
5. 有变更则 `persist()` 一次。

已用「旧 8 列 messages 表 + 1 todo + 1 message」实测：迁移后 thread 自动生成、消息 `threadId` 正确、重开 DB 结果稳定。

---

### 3.3 bot thread（人格 bot 的持续会话）

人格 bot 和普通 Agent **共用一套 thread / message**，不另造会话表：

| 项 | 约定 |
|---|---|
| 归属 | `threads.kind = "bot"` + `threads.bot_id`（`todo_id` 为空，所以不挂在项目任务下） |
| 会话内容 | 只有**说出口的部分**进 `messages`（user 提问 / agent 回复，含主动开口与创建时的提问）；**沉默、被拦只留在 `bot_turns` 审计**里，不污染 Chat |
| 历史来源 | `reply()` 的对话历史读这条 thread 的最后 10 条消息（含主动开口），不再从 `bot_turns` 拼 —— 这才叫"一条不间断会话" |
| 老数据迁移 | `botThreadMigrate({ dryRun })`：按时间顺序把未镜像的 `bot_turns` 补成消息，写过的回合标 `mirrored`，所以**幂等**；先 dryRun 看数，再真跑。Bot 页 `⋯ → 迁移历史到会话` |
| 多会话 | 一个 bot 可以有多条 `kind="bot"` thread（照搬 ORCA 的 Chats）：默认会话（最早那条）收主动开口与老回合，`botChatNew` 新开话题，`botChatRename` / `botChatRemove` / `botChatSearch` 管列表；`bot_turns.thread_id` 记这一轮属于哪条 |
| 打开 | Bot 页「打开会话」→ `botThread` 拿 thread id → 跳到 Chat 同一个 thread |

**为什么不多一张表**：多一张就等于 Chat 和 Bot 两处历史，用户永远不知道哪条是真的。现在 Bot 页是"这个 bot 的审计台"，Chat 是"这个 bot 的会话"，数据只有一份。

---

## 4. 单一发送路径

`send({ threadId, text, agentId, projectId })` 是唯一入口，先落消息，再按会话状态决定行为：

| 会话状态 | 行为 | 返回值 `mode` |
|---|---|---|
| 未派活（`thread.todoId == null`） | 建 todo（标题=消息前 120 字）+ 排队 run；消息留在 thread 顶部，`runId` 为空 | `dispatch` / `error` |
| 有 `running` / `waiting_input` run | 纠偏：消息 `delivery=pending`，对同一 ACP client 发 `session/prompt` | `steer` |
| 有 `queued` run（还没开跑） | 挂到该 run 上作为补充指令，不另开 run | `queued` |
| 有 todo、无 run、未确认 | 新建 run，消息 `runId` 指向它，并在 `startRun` 时拼进 prompt | `run` |
| 已确认 | 只记录 | `note` |
| 没有可用 agent | 只记录 + 一条 `system/error` 卡片，**不创建任务** | `error` / `note` |

要点：

- **先落消息，再建任务**：失败时用户原话仍在会话里，不再产生孤儿 todo。
- **不抛错给 UI 清空草稿**：只有 `mode === "error"` 时保留输入框内容。
- `dispatch` / `comment` 保留为兼容别名（`dispatch` 转发到 `send`，`comment` 只记录）。

### 4.1 run 的 prompt 组装

```
任务：<todo.title>
描述：<todo.desc>            （如有）
验收：<acceptance>           （如有）
补充指令：
- <本轮 runId 绑定的 user 消息>
完成后给出结论；如需改文件请直接修改。
```

派活原话由标题承载，`text === todo.title` 时不重复拼进“补充指令”。

---

## 5. 投递回执

改造前：`injected: true` 无条件写死，`prompt` 失败只记 event，UI 仍显示「已注入」。

改造后（`deliverSteer`）：

```
写消息 delivery=pending
  ├─ 无 handle        → delivery=failed + 错误卡片
  ├─ prompt 成功       → delivery=injected, injected=true
  └─ prompt 失败       → delivery=failed（保留消息，可点“重发”）
run 结束 / 停止时 → settlePendingSteers：所有 pending 一律 failed
```

UI 三种态可区分：`投递中…` / `已注入` / `投递失败 · 重发`（点击触发 `retryMessage`）。

---

## 6. UI

```
CHAT
├── pane-head        状态 pill（来自 todo） + 「＋ 新任务」
├── thread-bar       key / 作用域（全局或项目）/ 标题 / @agent / 运行时长
├── chat-scroll      消息按 run 分组（run 分隔线：runId · 状态 · 耗时）
└── composer         textarea（Enter 发送 / Shift+Enter 换行）+ 发送
```

- **只有一个渲染分支**：`thread == null` 时提示「＋ 新任务」，其余一律渲染会话。
- **没有第二份操作按钮**：停止 / 确认 / 派活 / 重试只在 TODO 行内（`TaskPane.QuickActions`），Chat 不再重复。
- **agent 是会话属性**，运行中禁用、空闲可改。
- **项目作用域**：纯聊天跟随侧边栏当前项目（`activeProjectId`），composer 不再放项目选择器（唯一入口在侧边栏）；发送时自动把会话重绑到当前项目，同步 pi 会话目录 / 通用运行时 Agent。`newThread` 也默认跟随 `activeProjectId`。
- 任务一旦绑定项目即锁定（任务 = project → terminal → agent 的前提）。改作用域只改会话目标，**不再同步切换整个工作区项目**。
- **模型是会话属性**：`thread.model` / `modelName` / `effort`。Chat 底部选择器调用 `listModels`（主进程起一个 dsh ACP，读 `session/new` 的 `configOptions`，缓存 10 分钟），写入 thread；`startRun` 用 `thread.model || settings.model`。模型切换对**下一次 run** 生效，运行中的 steer 仍用当前 ACP session。空值 = 跟随设置 / dsh 默认。
- 滚动遵循“贴底才跟随”：用户翻历史时，流式追加不会把视口拽回去。
- 新任务入口：顶栏「＋ 新任务」/ Chat 内「＋ 新任务」/ ⌘N，全部走 `newThread`，**删除了 NewTodo 表单**（原来的第二分派入口）。

---

## 7. 代码地图

| 文件 | 变更 |
|---|---|
| `electron/db.mjs` | `threads` 表；messages 新增 `thread_id` / `delivery`；`addMessage(threadId, …)`；启动迁移；修复 persist 中 projects 重复插入导致事务失败的问题 |
| `electron/main.mjs` | `threadForTodo` / `ensureThreads` / `newThreadRecord` / `resolveThread` / `queueRun` / `activeRunOf` / `deliverSteer` / `settlePendingSteers`；`send`、`newThread`、`setThreadAgent`、`setThreadProject`、`retryMessage`；`startRun` / `handleUpdate` / 审批 / 确认 / 停止 / 重试 / 采纳全部改为 thread 维度；`files:*` 支持 root |
| `src/types.ts` | `Thread`、`Delivery`、`Message.threadId`、`State.threads` |
| `src/App.tsx` | todo + thread 双选择（以 thread 为主）、`selectTodo`、`newTask`、scoped 按 thread 过滤、文件预览跟随 run worktree |
| `src/components/TaskChat.tsx` | 单态重写：thread bar、run 分隔、投递回执、可保留草稿的发送 |
| `src/components/FilePanel.tsx` | `root` 参数，可指向 run 的 worktree |
| `src/components/NewTodo.tsx`（已删除） | 删除（单入口化） |
| `src/styles.css` | `.thread-bar` / `.thread-select` / `.run-divider` / `.delivery.*` / `.composer textarea` / `.worktree-tag` |

---

## 8. 遗留边界（明确不做/未做）

| 项 | 说明 |
|---|---|
| D5 纯聊天 | 未绑任务的会话目前发一句话就会派活。真正“先聊完再转 TODO”需要 run-less 的常驻 ACP client，属下一阶段 |
| Chat ↔ Terminal 同源 | Terminal 仍是独立登录 shell，不在里面启动 agent；run 的工作目录（worktree）只在文件预览里体现。终止“双通道”需要把 ACP 会话绑定到终端标签，或反之以 pty 为准 |
| 多 run 的 thread | 已按 runId 分组展示，但没有折叠/回放控制 |
| 重试 & worktree | 每次重试新建 worktree，终端标签仍指向项目目录，需要在终端侧支持“跟随 run” |
| 消息量 | 无虚拟化，全量 state 广播；长会话仍会慢 |
| 失败重发 | 只支持对“当前 active run”重发；run 已结束则需要重新发送一条消息 |

---

## 9. 验收清单（本版可验证）

1. 顶栏「＋ 新任务」→ Chat 出现空白会话，输入一句话 → 立即出现任务 + 会话首条 user 消息 + run 分隔线。
2. 任务运行中在同一输入框发消息 → 消息出现「投递中…」→「已注入」；失败时显示「投递失败 · 重发」。
3. 运行中换 agent：下拉禁用；空闲时可改，下一次 run 生效。草稿会话可切「作用域」（全局 / 项目，不会切换工作区）；任务一旦派活，作用域锁定。
4. 任务已确认后再发消息 → 只记录，不新建 run。
5. 没有检测到 agent 时派活 → 会话里出现错误卡片，**不产生任务**，输入框内容保留。
6. 点 TODO 行 → Chat 切到该任务的会话；发消息后运行 → 文件预览自动切到该 run 的 worktree（显示 `run worktree` 标记）。
7. 旧数据库启动 → 自动生成 threads，历史消息仍按任务可见。

---

## 10. 回滚

数据库是单文件 `harness.db`，升级前备份即可。回滚到旧版本时，新增的 `threads` 表与 `messages.thread_id` / `delivery` 列会被旧代码忽略；旧代码的 `messages.todo_id` 仍在写入，不会丢历史。

引擎已从 `sql.js`（WASM）换成内置 `node:sqlite`（`journal_mode=WAL`），文件格式仍是标准 SQLite：

- 旧文件直接可读，不需要手工迁移（`npm test -- db` 覆盖这条路径）；
- 运行期会多出 `harness.db-wal` / `-shm`，正常退出与「导出数据库备份」都会先 checkpoint 合并回主文件；
- 回滚到更老的版本（仍是 sql.js）也能读，但请先在应用里正常退出，避免 `-wal` 里还有未合并的改动。

## 11. 增量（2026-11）：思考可见 + 工具行可读 + 运行中进展

真实 ACP 载荷（`dsh --profile acp` 实测）：

```text
tool_call        { title:"bash", kind:"other", status:"in_progress",
                   rawInput:{ description:"List files in working directory", command:"ls -1" } }
tool_call_update { status:"completed",
                   content:[{ type:"content", content:{ type:"text", text:"hello.txt\n" } }] }
agent_thought_chunk { content:{ type:"text", text:"User asks: ..." } }
```

据此修了三处「看不出来在干嘛」：

| 问题 | 处理 |
|---|---|
| 工具行只有 `bash · completed`：首行取了最没信息量的 title+status，命令藏在第二次展开里 | `electron/tool-format.mjs` 统一格式化：首行 `Bash · 完成 · ls -1`（工具名首字母大写、状态中文化 `in_progress/completed → 运行中/完成`），第二段起依次是完整命令、`rawInput.description`、`tool_call_update.content` 里的输出（截断 1200 字） |
| 工具输出被丢掉（`content` 字段从来没读） | 同上：输出并入消息正文，展开工具行即可看到 |
| 思考过程被合进「思考与工具」折叠组，摘要只显示最后一条工具 → 看不到思考 | 前端把 `kind === "thought"` 拆成独立的「思考」块：浅紫底 + 左侧 2px hairline，默认 2 行 + 「展开」，工具仍单独成组 |
| 运行中只有一句「dsh 正在处理」 | `LiveStatus`：项目 · Agent · 状态 · 用时 · 步数 · 最近一步，可展开最近 4 步 |

约束：状态文本只在新消息生成时中文化，历史消息保持原文；`showTool=false` 时思考与工具一起隐藏（沿用原设置）。

### 展开详情时不能和鼠标抢

`now` 是全局面板每秒 tick 一次，直接在渲染里用 `timeAgo(x, now)` 会让每一秒都改写文本节点：
拖选到一半的选区会被截断/跳位（"11s" → "12s"）。处理：

- 展开「详情」后**冻结计时**（`frozenAt`），面板里的用时与相对时间不再刷新；收起后恢复。
- 历史行（工具行、思考头）一律用 10s 粗粒度时间，减少无意义重渲染。
- 展开时 `scrollIntoView({ block: "nearest" })`：面板向下长，长会话里不做这一步会被容器裁掉一半。
- `.chat-live-head` / `.chat-live-toggle` / `.thought-head` 设 `user-select: none`，正文保持可选，避免按在按钮上拖动产生半截选区。

### 详情里要有真信息，也要能看到全部

- **老消息兼容**：历史工具消息是 `bash · completed`，渲染时 `normalizeToolContent()` 归一化——
  `bash → Bash`、`list_agents → List Agents`、`completed → 完成`，无需迁移数据。
- **两行一行信息**：首行「Name · 状态 · 参数」，第二行（灰）是命令 / 路径；命令太长才省略，`title` 给全文。
- **不限 4 条**：默认最近 6 步，点击「看全部」展开该 run 的全部工具/思考步骤（`min(320px, 45vh)` 内部滚动，
  `overscroll-behavior: contain` 防止滚动穿透到会话）。

## 12. 中断的收口（2026-11）：run 不会永远「进行中」

现场：卡片显示「进行中 14:47 harness/168-r781-d52ep」，涨了十几分钟。查库发现
`runs.status='running'`，但最后一条消息停在 22:39，且机器上已没有 `dsh --profile acp` 进程——
应用被重启（重装）时 ACP 子进程一起退出，而数据库没人结算，卡片就一直挂着。

处理：

| 时机 | 行为 |
|---|---|
| 优雅退出（`before-quit`） | 仍在跑的 run → `interrupted`，`error="应用退出，运行中断"`，关联 todo 回到 `todo` |
| 下次启动（`recoverMissions`） | 兜底扫一遍：所有 `running / waiting_input / waiting_plan / waiting_children` 的 run → `interrupted`；`endedAt` 取**该 run 最后一条消息时间**（不是重启时间，否则把停机空档也算成耗时）；往会话补一条 system 消息说明原因 |

`RUN_STATUS.interrupted` 在 UI 显示为「已中断」，任务回到「待执行」，可以直接重跑。

## 13. 已发送消息可编辑（2026-11，对齐 DeepSeek 对话）

之前用户消息一发出去就锁死：想改措辞只能重发一条，历史里留两条互相打架的指令。

| 动线 | 行为 |
|---|---|
| hover 用户气泡 | 出 `复制` / `编辑`（与助手消息的 `复制` / `重新生成` 同一套 `msg-actions`） |
| 点「编辑」 | 气泡内联成 textarea，`⌘Enter` 保存并发送、`Esc` 取消、内容没改时按钮禁用 |
| 保存（该任务没在跑） | `editMessage` 更新消息内容 → `queueRun(trigger="edit")` → 把这条消息重新绑定到新 run → 会话里留一条「编辑后重发」 |
| 保存（正在跑） | 走 `deliverSteer` 作为纠偏投递给当前 run，界面沿用「投递中 / 已注入」回执 |
| 任务已确认 | 拒绝重发，提示「任务已确认，不能再重发」 |

顺带修了 `regenerate` 的一个坑：它读了 `lastUser` 却没用，导致新 run 的 prompt 里没有上一轮提问
（`prompt` 只收「绑定到该 run 的用户消息」）。现在会先把 lastUser 绑到新 run 再入队。

实现：`actions.editMessage({ id, text })`（`electron/main.mjs`）+ `ChatMessage` 的 `onEdit`；
不改变消息不可变性，历史消息内容直接覆盖 —— 重跑以最新文本为准。实现：`actions.editMessage({ id, text })`（`electron/main.mjs`）+ `ChatMessage` 的 `onEdit`；
不改变消息不可变性，历史消息内容直接覆盖 —— 重跑以最新文本为准。

### 位置：编辑后重发 = 从这条消息开新分支

第一版只改了文本、没有处理「这条消息之后的内容」，于是新回答追加在整段历史末尾，
看起来像「结果跑到了错误的位置」。现在：

- `messages.superseded_by`（迁移列）：指向取代它的 run id；被标记的消息不再渲染
- 编辑并重发时，把该消息之后的旧回答 / 旧追问一并打标记，会话里留一条
  `编辑后重发 · 替换其后 N 条消息`
- 效果：`编辑后的提问 → 新 run 的输出` 紧挨着，和 DeepSeek 的「编辑 → 重新生成」一致
- 数据不删：被取代的消息仍在库里（`superseded_by` 可追溯），将来要做分支切换可以复用

### 存量修复：`repairEditedThreads()`

早期版本编辑时只 rebind 消息、不标记旧内容，于是留下「问题 → 一大段旧答案 → 新答案」的历史会话。
启动时对每个 `trigger=edit` 的 run 做一次幂等修复：
把该会话里「编辑那条消息之后、新 run 开始之前」的消息补上 `superseded_by`。
不删数据，只影响渲染；已标记过的跳过。

### 两个把「顺序」看成错位的实现 bug（2026-11）

1. **`messages.run_id` 被写成 todoId**：`recoverMissions` 里把 `todo.id` 传给了 `addMessage` 的 runId 参数，
   于是会话末尾多出一条 `run-divider t168 / t1299` 的假分隔条，后面还跟着一条孤立系统消息。
   现已改传 `run.id`，并在启动修复里把「指向不存在 run」的消息 `run_id` 归零。
2. **旧窗口残留**：安装脚本对卡住的进程只发 SIGTERM 就覆盖 .app，旧进程仍活着继续渲染旧界面 ——
   外面看是「装了新版还是老样子」。现在安装脚本 2s 后仍活着就 SIGKILL，应用本身也加了
   `requestSingleInstanceLock()`（锁按 userData 目录区分，不影响 E2E 的临时目录）。

### 进展条要贴着你刚问的那句

`ad7cd9b` 一度把 `LiveStatus` 移到 `chat-body-wrap` 之上（意图是「滚动时也看得见」），
结果是发完问题后进展条出现在**面板顶端**，和刚发出去的提问隔着上一轮的回答，
阅读动线很割裂。现在改回消息流末尾：

- 位置：`chatItems` 之后、`.chat-scroll` 内部 —— 紧跟最新一条消息，回答稍后出现在同一处
- 顶部不再重复：Chat 头部本来就有「进行中 0:37 · 停止」，不需要第二条横幅
- 滚动离开底部时，进展条随消息流滚出视野，头部的进行中状态仍是常驻信息

## 续接的 agent 会话（thread.agentSession）

| 字段 | 含义 |
|---|---|
| `agent` | 目前只有 `pi` |
| `id` | 磁盘上的会话 id（pi 的 `<session-id>`） |
| `file` | 会话文件路径（只读用途：接管时导历史） |
| `cwd` | 续写时的工作目录（`pi --session` 必须用同一个 cwd） |

落库在 `threads.agent_session`（JSON）。这一列**只记「这段对话续的是哪个会话」**，不改消息模型：
历史照样是 `messages`，续写产生的 assistant 消息也走 `store.addMessage`。

删除这类会话用 `deleteThread`：只删本地 thread / messages / 已结束的 run，**磁盘上的 agent 会话文件不动**（随时可以重新接管）。

## 纯聊天默认引擎：pi RPC（2026-12-01 起）

ACP 对「聊天」太重：每轮要 session/new、等结构化事件、起 run 的延迟明显。纯聊天（`todoId` 为空）现在默认走
`pi --mode rpc` 的**常驻进程**（`electron/agent-session/pi-rpc.mjs`）：

| 行为 | 实现 |
|---|---|
| 发一句话 | `prompt` 命令（实测 18ms 被接受），不新建线程、不复用 ACP run |
| 边跑边出字 | `message_update.text_delta` → 同一条 `agent` 消息追加 |
| 工具行 | `tool_execution_start/update/end` → `role: "tool"` + ACP 同形状 meta |
| 运行中再说话 | `getState().isStreaming` → `steer` 写进同一轮（`mode: "chat-steer"`，回执 `injected`），**不新开 run** |
| 停止 | `abort`；run 标 `cancelled`，`agent_settled` 不会改回 completed |
| 会话 | 第一次 `--session-id`（不存在就建），之后同一个磁盘会话；`thread.agentSession` 记 id / cwd |

ACP 仍然保留给「派活 / 任务 run」（todo 绑定、需要审批 / 结构化步骤的场景）；没有 todo 的对话不再走它。

**composer 不再「选角色」**：纯聊天的会话身份就是 pi 会话，角色由会话自己决定。composer 只保留两个选项（ZCode 那种）：

| 选项 | 来源 | 落点 |
|---|---|---|
| 模型 | `piOptions` → RPC `get_available_models`（按 provider 分组，显示友好名） | `piSetModel` → `set_model`，对下一轮生效 |
| 思考档 | `piOptions` → `get_available_thinking_levels`（中文短标签：不思考 / 低 / 中 / 高 / 极高 / 最大） | `piSetThinking` → `set_thinking_level` |

Agent 下拉只在**任务会话**里出现（那是派活时的执行体选择）；纯聊天里不再有作用域 / dsh / 主管这些派活控件。
`newThread` 现在就登记 pi 会话身份（`started: false`，第一次发送时才起进程），所以空对话也有模型 / 思考档可选。

**pi 会话文件丢了要自愈**：`thread.agentSession.started` 只表示「曾经起过」，真正的会话文件在 `~/.pi/agent/sessions/--<cwd>--/`。文件不在时 `piEnsureClient` 改用 `--session-id` 重建（同一 id），chat 发送时若客户端一起来就退出则重建再试一次；`PiRpc` 的 `exitReason`（退出码 + stderr 末行）一路带到错误提示里，不再只剩一句「pi rpc 已经退出」。

**打包后内置 pi**：`resources/pi`（`scripts/bundle-pi.mjs`）放 `@earendil-works/pi-coding-agent` 的 `dist/bundle` + `jiti` + `photon-node`（13.6MB）；`piEnsureClient` 用 `ELECTRON_RUN_AS_NODE=1` 直接跑 `Resources/pi/dist/bundle/cli.js`，不要求机器上装 pi 或 Node；没有内置包时回退系统 `pi`（`env=dshPathEnv()`）。dsh 不再打进包（需要 ACP / Mission 时用设置里的 `dshBinary` 或系统 PATH）。

**pi 会话不逐条审批**：工具直接以本机用户权限执行（和 CLI 里一样），pi 侧也没有审批档位可切。这条事实写在设置「执行 → 运行环境」里；composer 不再挂「完全访问」chip（一条事实只有一个位置）。
