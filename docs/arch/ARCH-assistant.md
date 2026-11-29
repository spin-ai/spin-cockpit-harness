> 层：架构 · 状态：已落地 · 核对：2026-11-29 · 覆盖：随时可开的配置助手、两个能力、上下文、安全边界、验证

# 配置助手（Assistant）

> 目标：**随时能打开一个懂 cockpit 自己的助手**——问「某项设置在哪、现在是什么值、改了会怎样」，或者直接让它给出变更预览，点一次「应用」才落盘，应用后能撤销。
> 关联：[`ARCH-settings.md`](ARCH-settings.md)（设置项与写入路径）、[`ARCH-ui-context.md`](ARCH-ui-context.md)（元素上下文格式）、[`ARCH-super-agent.md`](ARCH-super-agent.md)（Mission 是另一件事：这里只改设置，不改代码）。

---

## 0. 一句话

```
Rail「助手」 / ⇧⌘A / 命令面板
  └─ 右侧抽屉（可拖宽、与工作台并排）
       ├─ 问答：设置在哪 / 现在是什么值 / 改了会怎样
       └─ 变更：模型只提议 → diff 预览 → 应用（走 setSettings）→ 撤销
```

它不是「再做一个 Chat」：没有任务、没有 run、没有工具调用；它只有**只读的设置快照**和**提议变更**两种输出。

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

## 2. 两个能力

### 2.1 问答

输入问题 → 主进程把「设置清单（key / 分区 / 行标题 / hint / 生效时机）+ 当前值（已脱敏）+ 页面上下文」拼成 prompt → 模型用一句结论 + 「设置 → 分区 → 行标题」回答。

清单在 `electron/assistant.mjs` 的 `SETTINGS_CATALOG`，是助手唯一的设置事实源；`tests/assistant.test.mjs` 会解析 `main.mjs` 的 `SETTINGS_SPEC`，**两边键必须完全一致**，否则用例失败（防止新增设置后助手一本正经地瞎答）。

### 2.2 直接改配置

模型输出固定 JSON：

```json
{ "answer": "给用户看的回答", "changes": [{ "key": "theme", "value": "dark", "reason": "夜里看" }] }
```

主进程 `planChanges()` 逐项校验后给出**预览**（不落盘）：

| 拒绝 | 表现 |
|---|---|
| 未知键 / 不是设置项 | `blocked` 行：「不认识的设置项」 |
| 密钥类 / 内部字段 | `blocked` 行：「密钥类设置不能由助手写入，请到设置 → 执行 手动填」 |
| 类型 / 枚举 / 范围不合法 | `blocked` 行给具体错误；数字越界会夹到范围内并在 `notes` 里说明 |
| 与当前值相同 | 不生成 diff 行，只在 `notes` 里说「已经是这个值了」 |

面板上的变更卡片显示 `分区 · 行标题`、`key`、旧值（删除线）、新值、模型给的理由；一个「应用」按钮。

- **应用**：`actions.assistantApply` → 二次校验 → **`actions.setSettings(clean)`**（现有写入路径：白名单校验、`encSecret` 加密、`settings.changed` 审计、副作用如 `tick()` / `restartImGateway()`）→ 额外写一条 `assistant.apply` 事件（只记 key，不记值）→ 返回 `undoId`。
- **撤销**：`actions.assistantUndo` → 把应用前那几个键的值**再走一次 `setSettings`** → `assistant.undo` 审计 → 标记已用（同一份撤销只能用一次）。撤销栈只在内存（最多 12 条），重启即失效，避免把旧密钥值落盘。

## 3. 上下文

| 来源 | 内容 |
|---|---|
| 设置快照 | `settingsSnapshot()`：目录顺序、当前值、默认值口径、生效时机 |
| 当前页面 | `view` / 插件面板 / 当前项目名与路径 / 当前任务（key + 标题）/ 当前会话标题 |
| 界面上下文 | 复用 `pendingContext`（预览页拾取的元素），走 `electron/ui-context.mjs#formatContext`，与 Chat 同一套格式，**不新造一套** |

`App` 把 `pendingContext` 原样传给抽屉；抽屉底部显示「界面上下文：组件 · selector」，用户看得见注入了什么。

## 4. 安全边界

| 措施 | 原因 |
|---|---|
| 快照在主进程脱敏，密钥只写「已配置 / 未配置」 | 明文 key 不进 prompt、不进渲染层、不进审计 |
| `dshEnv` 只给变量名（`已配置（ARK_API_KEY）`） | 能回答「密钥配了没有、配了哪几个」，但不回显值 |
| `SECRET_KEYS` 全组不可写 | 助手永远不改密钥：`writableByAssistant()` + `assistantApply` 再拦一次（不靠界面自觉） |
| 未知键 / 内部字段不可写 | `imFeishuBoundAt` 这类由流程写入 |
| 破坏性变更要二次确认 | `DESTRUCTIVE_KEYS`（审批策略转 allow、信任自签名证书、清空站点权限、开云向量索引、开桌面操作）在前端弹确认框，**主进程也要求 `confirm: true`**，绕过界面也会被拒 |
| 应用 / 撤销走 `actions.setSettings` | 与设置页同一条校验 + 加密 + 审计路径，不另写一份 `persist()` |
| 审计只记 key / 数量 | `assistant.ask` 的问题文本先过 `redactSecrets` |

**明确不做**：助手没有文件系统写权限，也没有「删项目 / 覆盖配置文件」的能力——这两件事不在工具表里，所以不需要为它们设计确认流程；能改的只有设置页里的项，且都能撤销。

## 5. 模型与密钥

- 复用现有 LLM 配置：`arkKeyFromSettings()`（设置 → 执行 → `ARK_API_KEY`，回落进程环境变量），模型 `MODELS.fast`（DeepSeek V4 Flash）。
- 缺 Key：`assistantAsk` **不抛错**，返回 `{ ok:false, code:"no-key", hint }`；空态直接给「去设置里配置模型密钥」按钮，点击走 `harness:open-settings { section:"execution", focus:"dshEnv" }`（现有跳转链路）。
- 模型失败（429 / 超时 / 网关降级）：`code:"model"` + 原始信息（截断 300 字），面板给「知道了」重试入口，不静默失败。`response_format: json_object` 不被网关支持时自动退回普通对话，解析仍是容错的（纯 JSON / 代码块 / 非 JSON 都当回答）。

## 6. 代码地图

| 文件 | 作用 |
|---|---|
| `electron/assistant.mjs`（新） | 纯函数：目录 / 脱敏快照 / JSON 解析 / 校验 / diff / 破坏性判定 |
| `electron/main.mjs` | `assistantStatus` / `assistantAsk` / `assistantApply` / `assistantUndo` 四个 action；prompt 与页面上下文；内存撤销栈。**没有新增 IPC 频道**（走现有 `harness:action`） |
| `src/components/AssistantDock.tsx`（新） | 抽屉：空态 / 问答 / diff 卡 / 应用 / 撤销 / 加载 / 错误 |
| `src/App.tsx` | `assistantOpen` / `assistantW`、`⇧⌘A`、命令面板条目、页面上下文、`.app.assistant-open` |
| `src/components/Rail.tsx` | 底部「助手」按钮（`aria-pressed`） |
| `src/components/Icons.tsx` | `SparklesIcon` |
| `src/styles.css` | `.assistant-*`（只吃 token：tone 11/12/13，间距 2/4/6/8/12/16/24/32） |
| `tests/assistant.test.mjs`（新） | 脱敏、解析、校验、预览 → 应用 → 撤销、目录与 `SETTINGS_SPEC` 对齐 |
| `scripts/preview-assistant.mjs` + `preview-assistant.html` + `src/preview-assistant.tsx`（新） | 无 Electron 的隔离预览：空态 / 加载 / 错误 / 缺 key / 预览 → 应用 → 撤销，出截图 |

## 7. 验证

```bash
npm run typecheck          # 面板与 action 类型
npm test -- assistant      # 脱敏 / 校验 / 预览 → 应用 → 撤销 / 目录对齐
npm run verify:design      # 抽屉只用 token、不新增外壳、图标行
npm run verify:ipc         # 仍是 55 个频道（助手全走 harness:action）
npm run preview:assistant  # 渲染层隔离预览（headless Chrome，不抢焦点），截图在 .preview/
```

手工验收（亮色 + 暗色各一遍）：

1. 任意页面按 `⇧⌘A` → 右侧抽屉出现，主内容变窄但终端 / 标签不丢；拖左边缘能改宽度。
2. 问「主题在哪改」→ 回答带「设置 → 外观 → 主题」与当前值。
3. 问「并发上限改成 2」→ 出现 diff 卡；**先别点应用**，切到设置页确认值仍是 0。
4. 点「应用」→ 设置页的值变成 2（`settings.changed` 审计里多一条）→ 点「撤销」→ 回到 0。
5. 缺 Key 的机器：面板空态直接给「去设置里配置模型密钥」，点一下落到「设置 → 执行」并聚焦 `dshEnv`。
6. 让它「把审批策略改成 allow」→ 应用时弹确认框；取消后设置不变。

## 8. 明确未做

| 项 | 现状 |
|---|---|
| 流式输出 | 一次性返回（问设置的回答通常一两段，不做打字机） |
| 会话持久化 | 抽屉关掉即清空（不写入 `messages` 表；审计只留 `assistant.*` 事件） |
| 改代码 / 改项目文件 | 不做——那是 Chat + Agent 的职责 |
| 批量 / 跨页变更 | 一次最多 4 项设置，且只做预览里的那一份 patch |
| 撤销历史列表 | 只有「上一次应用」可撤销；要在多处回退请用设置页「恢复默认」 |
| 多模型切换 | 固定 `MODELS.fast`，不跟随会话级模型覆盖 |
