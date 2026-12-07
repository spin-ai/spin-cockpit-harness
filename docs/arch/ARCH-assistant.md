> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：小A同学（全局助手；原「小龙」）、Chat 专用会话、设置子集已落地、页面地图 / 应用计数 / 动作提案待补

# 小A同学（全局助手）

> 目标：**一个懂整个 Cockpit Harness 的助手**——讲页面、用法、项目 / 任务 / 运行状态，也能改设置；凡是写操作先出提案，点「应用」才落盘，应用后能撤销。
> 当前代码已落地的是**设置子集**：`settings.read` / `settings.propose`；其他能力按下文「未做」逐步补。
> 它是 **Chat 的一条专用会话**，不是另做的一套聊天框：消息、回合、流式、渲染、滚动、重试全部复用 Chat 那套。
> 关联：[`ARCH-chat-thread.md`](ARCH-chat-thread.md)（turn / message 模型）、[`ARCH-chat-ui.md`](ARCH-chat-ui.md)（转录与 composer）、[`ARCH-settings.md`](ARCH-settings.md)（设置项与写入路径）、[`ARCH-ui-context.md`](ARCH-ui-context.md)（元素上下文格式）。

---

## 0. 一句话

```
Rail「助手」 / ⇧⌘A / 命令面板
  └─ 右侧抽屉（可拖宽、与工作台并排）
       ├─ 会话：threads.kind="assistant"（固定 id th-assistant）→ messages 表
       ├─ 回合账：bot_turns（botId="assistant"，与 bot 同一张表）
       ├─ 流式：harness:bot-delta / bot-tool / bot-phase（按 botId 分片，没有新频道）
       └─ 配置：agent 侧工具 settings.read（脱敏）+ settings.propose（只提议）
                └─ diff 卡 → 应用（actions.setSettings）→ 撤销
```

**为什么不另做一套**：第一版助手自己维护 `useState<Msg[]>`、自己渲染气泡、自己处理滚动与错误，
关掉即清空、没有流式、和 Chat 的字号 / 行高 / 空态全靠人工对齐。两套实现必然漂移，
于是 2026-11 做了一次返工：**助手 = Chat 的一个 scoped thread**，UI 与运行时都只留一份。

## 1. 形态与入口

| 入口 | 行为 |
|---|---|
| Rail 底部「助手」 | 切换抽屉开合；按钮 `aria-pressed` 反映当前状态 |
| `⇧⌘A` | 任何页面都能拉起 / 收起（在输入框里也生效，它是全局面板） |
| 命令面板 | 「配置助手：解释或修改 cockpit 设置」（`⇧⌘A`） |
| `Esc` | 输入框有草稿先清空，再按一次关闭 |

- **不打断工作台**：抽屉是右对齐的固定面板，`.app.assistant-open` 用 `padding-right: var(--assistant-w)` 让出宽度，主内容（终端 / 项目 / 设置）真正被挤窄而不是被盖住；终端 pty、标签、滚动位置都不受影响。
- **可拖宽**：左边缘 6px `Splitter`，320–560px，宽度记在 `localStorage`（`cmh.layout.assistantW`）。
- **不新增页面外壳**：抽屉不是一级页面，不占 rail 的视图路由，也不渲染 `PageHeader`。
- **一条 chrome**：头部只有标题 + 关闭图标；没有第二条工具栏。

## 2. 会话模型（复用 Chat 的那一套）

| 项 | 取值 | 复用自 |
|---|---|---|
| 会话 | `threads` 一行：`id="th-assistant"`、`kind="assistant"`、`todo_id` 为空 | Chat 的 thread 表 |
| 消息 | `messages`：`role=user / agent / system`、`kind=text / error`、`meta.proposal` 存变更卡 | Chat 的 message 表（关掉再打开还在） |
| 回合账 | `bot_turns`：`botId="assistant"`、`channel="assistant"`、`threadId`、`input / reply / decision / cost / tools / trace` | bot 的 turn 表（同一张，不新增） |
| 历史 | 最近 10 条 user / agent（`assistantHistory()`）；`system/error` 只给人看，不进模型上下文 | 与 bot thread 相同口径 |
| 流式 | `sendPhase` / `sendDelta` / `sendTool`，payload 里 `botId="assistant"` | 现有三条 `harness:bot-*` 频道 |
| 刷新 | `harness:action` 返回后主进程 `broadcast()` 全量快照；流式期间只推增量 | Chat / Bot 同一条链路 |

**没有第二种消息存储、没有第二条流式通道**：`npm run verify:ipc` 仍是 55 个频道，
`tests/assistant-session.test.mjs` 会盯住「聊天记录只落在 messages / bot_turns」。

## 3. 配置能力挂在工具上

面板不再自己拼 prompt、也不再解析 JSON：模型通过两个 **agent 侧工具**拿设置、提变更。

| 工具 | 作用 | 边界 |
|---|---|---|
| `settings.read` | 读当前值：按 key / 分区 / 子串过滤，默认 40 条 | 走 `assistantBrief()` 的**脱敏快照**；密钥只返回「已配置 / 未配置」，`dshEnv` 只列变量名 |
| `settings.propose` | 产出变更提议：`rows`（diff 行）+ `patch` + `blocked` + `notes` + `destructive` | 逐项校验（未知键 / 密钥 / 内部字段 / 类型 / 范围），**只算 patch，不落盘**；一次最多 4 项 |

- 工具 schema 在 `electron/assistant.mjs`（`SETTINGS_READ_TOOL` / `SETTINGS_PROPOSE_TOOL`），
  循环在 `electron/agent-loop.mjs`（与 bot 回话**同一份实现**，测试可注入假 chatStream）。
- `settings.propose` 的返回被主进程挂到那条 agent 消息的 `meta.proposal` 上 —— 刷新 / 重开都还在。
- 变更卡片显示 `分区 · 行标题`、`key`、旧值（删除线）、新值、模型给的理由，一个「应用」按钮。

### 3.1 应用 / 撤销

```
应用  assistantApply({ messageId })
        ├─ patch 只从 messages.meta.proposal 读（渲染层传不了值）
        ├─ writableByAssistant() + SETTINGS_SPEC 二次校验（密钥 / 未知键一律拒绝）
        ├─ 破坏性变更必须 confirm:true（面板已弹过确认框）
        ├─ actions.setSettings(clean) ─ 白名单 / 加密 / settings.changed 审计 / tick / IM 重启
        ├─ 记撤销前值（内存栈，按 messageId 记账，最多 12 条）
        └─ 写回 meta.proposal.applied=true

撤销  assistantUndo({ messageId })
        ├─ 把应用前那几个键的值再走一次 setSettings
        ├─ 写回 applied=false / undone=true
        └─ 同一份撤销只能用一次；应用重启后失效（不把旧密钥值落盘）
```

- 未应用的提议、被拒的项（`blocked`）、提示（`notes`）都跟着消息走，刷新后还原。
- 「重新应用」复用同一个 `messageId`，重新记一次前值。

## 4. 上下文

| 来源 | 内容 |
|---|---|
| 设置清单 | `settingsSnapshot()` 按目录顺序（key / 分区 / 行标题 / hint / 生效时机），进 system prompt 的「设置清单」段 |
| 当前页面 | `view` / 插件面板 / 当前项目名与路径 / 当前任务（key + 标题）/ 当前会话标题 |
| 应用地图 / 计数 | `APP_MAP`（各页面入口）+ 当前项目 / 未完成任务 / 机器人 / 运行中计数；**只给计数，不把正文塞进 prompt** |
| 界面上下文 | 复用 `pendingContext`（预览页拾取的元素），走 `electron/ui-context.mjs#formatContext`，与 Chat 同一套格式，**不新造一套** |

`App` 把 `pendingContext` 原样传给抽屉；抽屉 composer 上方显示「元素 · selector」，用户看得见注入了什么。

## 5. 安全边界

| 措施 | 原因 |
|---|---|
| 快照在主进程脱敏，密钥只写「已配置 / 未配置」 | 明文 key 不进 prompt、不进渲染层、不进审计 |
| `dshEnv` 只给变量名（`已配置（ARK_API_KEY）`） | 能回答「密钥配了没有、配了哪几个」，但不回显值 |
| `SECRET_KEYS` 全组不可写 | 助手永远不改密钥：`writableByAssistant()` + `assistantApply` 再拦一次（不靠界面自觉） |
| 未知键 / 内部字段不可写 | `imFeishuBoundAt` 这类由流程写入 |
| 破坏性变更要二次确认 | `DESTRUCTIVE_KEYS`（审批策略转 allow、信任自签名证书、清空站点权限、开云向量索引、开桌面操作）在前端弹确认框，**主进程也要求 `confirm: true`**，绕过界面也会被拒 |
| 渲染层不参与写值 | 应用 / 撤销只传消息 id；patch 由主进程从这条消息读 |
| 应用 / 撤销走 `actions.setSettings` | 与设置页同一条校验 + 加密 + 审计路径，不另写一份 `persist()` |
| 审计只记 key / 数量 | `assistant.ask` / `assistant.apply` / `assistant.undo` / `assistant.failed`；问题文本先过 `redactSecrets` |

**当前边界**：助手没有文件系统写权限，也没有「删项目 / 覆盖配置文件」的能力；已落地的写操作只有设置页里的项，且都能撤销。全局页面 / 项目 / 任务问答与动作提案是同一个「小A同学」的下一步，不是另一个助手。

## 6. 模型与密钥

- 复用现有 LLM 配置：`arkKeyFromSettings()`（设置 → 执行 → `ARK_API_KEY`，回落进程环境变量）。小A同学模型在 `设置 → 执行 → 小A同学模型（Ark）` 切换：`doubao-seed-2.1-turbo`（默认）/ `deepseek-v4-flash`，工具循环 `effort=quick`（最多 2 轮）。
- 缺 Key：`assistantSend` **不抛错**，把问题与失败原因都写进会话（`role=system, kind=error`），返回 `{ ok:false, code:"no-key", hint }`；空态直接给「去设置里填 ARK_API_KEY」按钮，点击走 `harness:open-settings { section:"execution", focus:"dshEnv" }`。
- 模型失败（429 / 超时 / 网关降级）：`code:"model"` + 原始信息（截断 400 字），失败卡在对话里，带「重试」（复用最后一条 user 消息，不重复你发过的话）。
- 网关不支持 tools / 推理字段：工具循环自动退回纯对话（`electron/agent-loop.mjs`），不会把整轮打挂。

## 7. 观感：和 Chat 同一套

| 面 | 复用 |
|---|---|
| 用户气泡 / agent 正文 / 系统行 | `src/components/chat/transcript.tsx`：`ChatMessage`、`RichText`（同 `.ds-*` 结构、同字号阶梯、同行高） |
| 思考行 / 工具行 / 审批行 | 同一模块的 `ThoughtBlock` / `ToolGroup`（`settings.read` / `settings.propose` 走同一套工具行与图标家族） |
| 转录容器 / 内容列 | `.chat-scroll`（同 padding / gap / scrollbar） |
| 滚动 / 「N 条新消息」 | `src/components/chat/useChatScroll.ts`（贴底才跟随、上翻计数、窗口化 40 块） |
| 流式 | `src/components/chat/useChatStream.ts`（rAF 合并增量、工具名提示、thinking / done 相位） |
| composer | `src/components/chat/ChatComposer.tsx`（28px 卡片、自动长高、IME 三重判断、34px 圆形发送、1px hairline 聚焦） |
| 空态 / 失败卡 | `EmptyState(compact)` / `.ds-fail`（与 Chat 的失败卡同一套类） |

变更卡（`.assistant-change`）是助手唯一独有的视觉件：仍然是 1px border + `--radius`，只用 token。

## 8. 代码地图

| 文件 | 作用 |
|---|---|
| `electron/assistant.mjs` | 纯函数：目录 / 脱敏快照 / 校验 / diff / 破坏性判定 + 两个工具 schema + system prompt |
| `electron/agent-loop.mjs` | 工具循环（bot 回话与助手共用）：轮次上限、循环保护、脱敏出口、网关降级 |
| `electron/bot/index.mjs` | `chatStreamWithTools` 变成薄封装（把 bot 的能力档摊成循环参数）；常量重新导出 |
| `electron/main.mjs` | `assistantThread` / `assistantHistory` / `assistantToolRun` / `assistantProposalOf`；`assistantStatus` / `assistantSend` / `assistantApply` / `assistantUndo`；内存撤销栈。**没有新增 IPC 频道** |
| `src/components/AssistantDock.tsx` | 抽屉：转录（读 `state.messages`）+ 流式 + 变更卡 + composer，全部复用公共件 |
| `src/components/SettingsProposal.tsx` | 变更卡：diff 行 / blocked / notes / 应用 / 撤销 / 重新应用 |
| `src/components/chat/transcript.tsx` | 转录公共件（从 `TaskChat.tsx` 抽出，Chat 与助手共用） |
| `src/components/chat/ChatComposer.tsx` | composer 外壳（输入 / IME / Enter / 发送按钮） |
| `src/components/chat/useChatScroll.ts` | 滚动 / 未读 / 窗口化 |
| `src/components/chat/useChatStream.ts` | 流式增量订阅（按 botId 分片） |
| `src/App.tsx` | `assistantOpen` / `assistantW`、`⇧⌘A`、命令面板条目、页面上下文、`.app.assistant-open`；把 `state` / `act` / `now` 传给抽屉 |
| `src/styles.css` | 抽屉外壳 + 变更卡（转录 / composer 直接吃 Chat 的 `.chat-*` / `.ds-*`） |
| `tests/assistant.test.mjs` | 脱敏、校验、预览 → 应用 → 撤销、目录与 `SETTINGS_SPEC` 对齐 |
| `tests/assistant-session.test.mjs` | 会话复用 turn 表 / 关掉重开有历史 / 工具循环复用 / 提议 → 应用 → 撤销 / 不留第二套 |
| `scripts/preview-assistant.mjs` + `preview-assistant.html` + `src/preview-assistant.tsx` | 隔离预览：空态 / 流式 / 失败 / 缺 key / 历史重开 / 提议 → 应用 → 撤销，出截图 |

## 9. 验证

```bash
npm run typecheck          # 抽屉 / 公共件 / action 类型
npm test -- assistant      # 纯函数 + 会话语义（两次都跑）
npm run verify:design      # 抽屉只用 token、不新增外壳、图标行
npm run verify:ipc         # 仍是 55 个频道（助手全走 harness:action + 现有 bot 流式频道）
npm run verify:docs        # 状态头 / 索引 / 内链 / 代码引用
npm run preview:assistant  # 渲染层隔离预览（headless Chrome，不抢焦点），截图在 .preview/
```

手工验收（亮色 + 暗色各一遍）：

1. 任意页面按 `⇧⌘A` → 右侧抽屉出现；问一句 → 有流式（先「正在读设置」再逐段出字）。
2. 问「主题在哪改」→ 回答带「设置 → 外观 → 主题」与当前值（工具 `settings.read` 有一次工具行）。
3. 问「并发上限改成 2」→ 出现 diff 卡；**先别点应用**，切到设置页确认值仍是 0。
4. 点「应用」→ 设置页的值变成 2（`settings.changed` 审计里多一条）→ 点「撤销」→ 回到 0。
5. 关掉抽屉 / 切页面 / 重启应用 → 再打开，上一轮问答与变更卡还在（`messages.meta.proposal`）。
6. 缺 Key 的机器：空态给「去设置里填 ARK_API_KEY」，点一下落到「设置 → 执行」并聚焦 `dshEnv`。
7. 让它「把审批策略改成 allow」→ 应用时弹确认框；取消后设置不变。

## 10. 明确未做

| 项 | 现状 |
|---|---|
| 停止生成 | 没有「停止」按钮（助手一轮很短；Chat 的停止走 run，助手没有 run） |
| 多会话 / 分支 | 只有一条专用会话；要开新话题请用 Chat |
| 改代码 / 改项目文件 | 不做——那是 Chat + Agent 的职责 |
| 批量 / 跨页变更 | 一次最多 4 项设置，且只做预览里的那一份 patch |
| 撤销历史列表 | 只有本条消息的那一次应用可撤销；要在多处回退请用设置页「恢复默认」 |
| 多模型切换 | 设置 → 执行 → 小A同学模型，可选 Doubao / DeepSeek；不跟随任务会话的 ACP 模型 |
| 全局页面 / 项目 / 任务问答 | 已有应用地图 + 当前应用计数；具体列表和动作提案待补（同一个「小A同学」，不拆第二个助手） |
| 派活 / 改派 / 停 run | 设计上有提案卡，当前代码未接工具 |
| 助手消息的「重新生成」 | 只做「重试失败的那一轮」；没有按消息重生成 |
