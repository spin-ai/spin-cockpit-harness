> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：人物画像的数据模型、证据门控、双时态回看、热衰减与注入预算

# Arch · 人物画像（Persona）

> 本文是画像的**唯一权威**：内容从 `ARCH-memory-persona-im.md` §4.5–§4.8 抽出并去流水账化，原文件已归档（历史在 git 与 [`CHANGELOG.md`](../../CHANGELOG.md)）。
> 关联：记忆层次与注入台账 → [`ARCH-memory.md`](ARCH-memory.md) · Bot 自己的人设 → [`ARCH-bot.md`](ARCH-bot.md) · 群聊路由 → [`ARCH-bot-group.md`](ARCH-bot-group.md) · 概念定义 → [`ARCH-concepts.md`](ARCH-concepts.md) · 面向人的方法论 → [`resources/wiki/persona.md`](../../resources/wiki/persona.md)（App 内「说明」页与 GitHub Wiki 同源）。
>
> 画像**共享 L1 语料，不共享记忆的 L2–L4**：它不是记忆的一层，而是对同一批语料的另一种结构化。

## 0. 边界与三条不变量

画像回答两件事：**这个人是谁**（身份 / 角色 / 处境 / 价值观 / 目标）和**他大概率怎么处事**（决策依据 / 冲突处理 / 压力反应 / 承诺可靠性 / 沟通方式）。
不做：Bot 自己的人设（[`ARCH-bot.md`](ARCH-bot.md)）、记忆分层与注入预算（[`ARCH-memory.md`](ARCH-memory.md)）、群聊投递（[`ARCH-bot-group.md`](ARCH-bot-group.md)）。

1. **推断一律 `pending`**，人确认才生效；没有 `source_kind` / `source_ref` 的观察**不能**被确认（`manual` 也要写清谁写的）。
2. **群聊 ≠ 亲密**：群聊里的关系强度 0.3，一对一才 0.6；「群里聊得多」不会升级关系。
3. **可回查**：每条观察带 `valid_from` / `valid_to` / `quote` / 证据条数；任何结论都要能翻出原话和时间。

## 1. 三层对象

| 层 | 表 | 关键列 |
|---|---|---|
| 本人 | `people`（`is_self = 1`） | `name` / `aliases` / `relation` / `strength` / `group_only` |
| 他人 | `people` | 同上；`group_only = 1` 表示「只在群聊里出现过」 |
| 关系 | `relations` | `from_id` / `to_id` / `type` / `strength` / `direction` / `context`（`group` \| `direct`）/ `status` |

观察统一落 `observations`：`person_id` / `field` / `value` / `valid_from` / `valid_to` / `confidence` / `source_kind` / `source_ref` / `quote` / `status`（`pending` \| `confirmed` \| `rejected`）/ `sensitive` / `conflict`。

**测量值不进观察**：数得出来、每次重算都会变的东西写 `measures`（`person_id, key` 主键，只留最新值 + `prev_value` / `times`）。理由：对测量值做失效管理是徒劳的——失效永远追不上重算，同一字段会堆出多条同时成立的说法。

## 2. 字段分组

| 组 | 字段 | 卡片权重（`FIELD_PRIORITY`） |
|---|---|---|
| `behavior` 处事方式 | `decision` / `conflict` / `stress` / `commitment` / `communication` | 1.0 |
| `character` 性格与价值观 | `traits` / `value` / `goal` | 0.92 |
| `basic` 基本信息 | `identity` / `role` / `situation` / `capability` / `taboo` | 0.8 |
| `voice` 说话风格 | `style` / `voice` | 0.62 |
| `facts` 其他事实 | `preference` / `constraint` / `stance` / `event` / `relation` | 0.5 |

- **单值字段**（`identity` / `role` / `situation` / `value` / `goal`）才有「新说法取代旧说法」；处事类的多条观察是**互补的面**（「不接受电话」+「偏好文字」并不冲突），不做单值判定——宁可漏，不给人贴错标签。
- **人设卡完整度**只算 `basic + character + behavior + voice`；事实类不计入，避免「聊得多 = 建模好」。

## 3. 抽取 → 待确认 → 生效

三条写入路径写同一张 `observations`：

| 路径 | 产出 | 默认状态 |
|---|---|---|
| 规则抽取（导入时正则 + 字段匹配） | 明确自述的偏好 / 约束 / 目标 / 事件 / 立场 / 关系 | `pending` |
| 统计特征（`applyStats()`，唯一写入路径） | 话量、句长、回复时延、提问比例、语气符号、活跃时段、高频词、互动对象 | `confirmed`（数出来的，不是推断） |
| 模型建模（`personaModel`） | 处事方式 / 性格 / 一句话概括 | `pending`（模型会编） |

**确认门控**：

- 待确认队列按**证据质量**分三组（`personaPending` 返回 `evidenceStat` + 三态 `quoteVerified`）：
  ① 引用核过（`quoteVerified === true` 且引用 ≥6 字）→ 可批量「只确认这些」；
  ② 核不到（`false`）→ 统计值部分给「这些直接拒绝」，其余逐条看；
  ③ 没有可用引用（`null`：模型归纳 / 太短）→ 必须逐条判断。
  **敏感项永不进任何批量动作。**
- **引用可核对**：模型给的 `evidence` 必须能在「它当时看到的样本」里对上（宽松归一化 + 允许截断）。核不到的不删不拦，标 `quoteVerified: false`、`heat × 0.6` 降权，卡片与队列标「引用待核对」。存量 pending 无法回溯核对（没存当时的样本）。
- **拒绝不是永久事实**：`rejects` 记 `sig / times`；同类事实又独立观察到两次，或距上次拒绝 >120 天，复审一次并在 UI 标「复审」；再次拒绝后计数归零。
- **证据累积而不是去重丢弃**：`commit()` 命中 `(person, field, value)` 时 `evidence_count + 1`、`last_seen_at` 推进、`confidence + 0.03`（封顶 0.95），卡片里的「依据 N 条」是**证据次数**。

## 4. 四种「忘」+ 合并

> 「遗忘」是四个语义不同的操作，混用会直接损害画像一致性。

| 操作 | 语义 | 实现 |
|---|---|---|
| **invalidate 推翻** | 单值字段新值生效时，旧值写 `valid_to = 新值 valid_from`；不删行，`asOf` / `drift` 仍可回查 | `invalidateSiblings()`，`commit()` 与 `resolve()` 共用 |
| **decay 衰减** | `heat = confidence × 2^(-距上次观察天数 / 半衰期) × log2(2 + 证据量)`，读时算、不落库 | `heatOf()` + `HALF_LIFE` |
| **stale 归档** | 时间敏感事实写入 `expires_at`（从「下周 / 月底 / 明年」推断，读不到用字段默认 TTL），到期进复核队列，不进人设卡与注入，**不删除** | `inferExpiry()` / `sweep()` / `reviewQueue()` / `keepFact()` / `dropFact()` |
| **evict 逢出视野** | 多值字段在人物卡里只展示 `heat` 最高的 N 条，其余留在库里当证据（不改状态、不进复核队列，热度回升能再上来） | `FIELD_CAP` + `cardOf` 的 `overflow` |

半衰期按「忘得快慢」定：事件 7 天、承诺 21、硬约束 45、处境 30、说话风格 60、沟通方式 120、性格 180、目标 240、决策/冲突/压力/偏好/角色 365、身份/价值观/雷区/关系 730。
TTL 只给「某段时间内成立」的三类：事件 45 天、承诺 90、硬约束 90。

**为什么 evict 不做成「标 stale」**：把超出上限的语气样本标过期，会把复核队列瞬间灌成几百条（老库 voice 445 条 / 244 人），人就不会再去清它——展示上限是读时的事。

**合并**：归一化后完全相同的值自动合并并累加证据；近似值（bigram Jaccard ≥ 0.6）只出建议，人确认后合并、证据累加到保留项，旧值标 `merged`。人物级合并走 UI 多选（按钮直接写「合并到『谁』」），合并后跑一遍精确去重。

## 5. 双时态与三种「变了」

- `asOf(personId, at)`：`valid_from <= at` 且（`valid_to` 为空或 `> at`）的已确认事实，按字段分组；单值字段给 `value + history`，多值字段给去重后的 `values`。
- 两种口径分开：`event` 回放「当时什么是真的」，`known` 回放「系统当时已经知道什么」；人物页右栏可切换，并提示「之后变成 X」。
- **`valid_to` 由确认驱动，两个方向都要处理**：比我旧的收口到我生效的时刻；若已有比我新的事实，我立刻收口。只做前者会把新旧关系写反（实测踩过）。
- 三种「变了」分开呈现（`drift`）：`drift` = 被新说法取代；`conflict` = 两条**同时有效**且时间解释不了；`trend` = 可观测特征变了（不同阶段的测量值，不是矛盾）。把 `trend` 混进 `conflict`，会把「换了工作」和「重算后数值变了」当成同一回事。
- 到期扫描只在启动时跑一次：注入本来就按 `expires_at` 排除，扫描是为了让人一打开就能看到复核项（只标 `stale`，不删）。

## 6. 群聊 vs 一对一

- 上下文优先用导出自己声明的会话类型（Telegram `type`、飞书 `chat_type`），认不出才按「发言人数 > 2 → 群聊」推断，写进 `observations.context` / `relations.context`。
- `group_only` 的唯一含义是「此人只在群聊里出现过」；每次导入后重算，私聊一进来就自动降级，不会把人永久锁在「仅群聊」。
- 强度：一对一 0.6，群聊里的一句话 0.3；人物卡关系网对 `context='group'` 的关系标「仅群聊」。
- 坑：`observations` 原本是全列占位 INSERT，加 `context` 列后立刻炸（`17 columns but 16 values`）；所有写入已改成**显式列名**。

## 7. 注入（两个入口，都按预算检索，不罗列）

| 入口 | 何时 | 预算与规则 |
|---|---|---|
| `injectForText({ text, maxChars = 600, limit = 3 })` | run 启动时 | **只注入任务里点名的人**：标题 / 描述 / 补充指令里出现联系人名字（≥2 字，含合并前的旧名）才注入，最多 3 人、每人 ≤600 字，敏感项排除。没点名就一个字都不注入——全量注入是隐私事故 + 预算黑洞 |
| `inject({ personId, maxChars = 6000, query, at })` | 人物页预览 | 按 `字段优先级 × heat × 与问题相关性（中文 2-gram）` 贪心填预算；每节配额（处事 40% / 性格 30% / 说话 15% / 基本信息 10% / 事实 5%），分节标题也计入预算，超出的条数如实报 `dropped` |

`personaAsk`（该找谁 / 会怎么反应 / 关系网络 / 影响谁）只认「问题原词」：≥3 字的词在事实里原样出现才采信；否则要至少 2 个不同词命中且 df 加权分够高。只命中「这事 / 同意」这类 2 字词根的一律返回 `found:false` 并摊开可用关系——中文 bigram 误命中率高，宁可漏也不猜。Agent 通过 MCP `persona_lookup` 使用。

## 8. 人物卡与质量指标

- `personaCard`：一句话概括 + 分节 + 每节证据（quote / 来源 / 时间 / 支撑条数 / 置信级别）。一句话只用**已确认**观察拼，不调模型；敏感观察不进卡，只报数量。
- `oneLinerStale`：`setOneLiner` 记 `one_liner_at`，之后若有新事实（`created_at` / `last_seen_at` 推进）或新统计（`computed_at`），提示「N 天前写的，之后又有新结论」。只看 `created_at` 不看 `updated_at`——确认待确认事实也会刷 `updated_at`，那不是新结论。
- 质量指标（`card.metrics` / `peopleList`）：`supportMedian`（每字段证据数中位数，恒为 1 说明记忆没在累积）、`conflictRatio`、`needsReview`、`measureAt`（测量值最后重算时间）。
- 角色卡导出对齐 Character Card V2（`description` / `personality` / `mes_example`），方便与外部生态互换。

## 9. 建模流水线

- 两种模式：`stats`（不调模型、不耗额度）与 `llm`；默认 2 路并发（夹在 1–4），每人挂自己的 `AbortController`，**90s 传输超时 + 95s 兜底 race**，取消立即释放连接。
- 跑在主进程：`personaModelStatus()` 给进度（`running / done / total / current / stage / cards / llmAdded / statsAdded / skippedCache / skippedNames / failed`），`personaModelCancel()` 立刻 abort；切页返回从 status 接回进度。
- **key 必须走设置**：`arkKeyFromSettings()` 取「设置 → 执行 → 模型密钥 / 环境变量」，再无 key 才回落进程环境。以前只读 `process.env`，从 Finder 双击启动的 App 没有该变量，整轮跑完显示「0 人出卡 · 0 条结论」，**一条错误都不报**。
- **缓存键** `analysisCacheHash = sha1(契约版本 | 模型 | 姓名 | 样本)`，`personaModel` 与 `personaModelPlan` 必须用同一个函数；`ANALYSIS_CACHE_VERSION` 递增让旧缓存失效；**只在 `produced > 0` 时写缓存**（字段结构对不上就记 `failed`、不写，下一轮还能重试）。
- 缓存不等于「删结论」：逐条删观察 / 拒绝结论不会清缓存，重建用「忽略缓存重跑」（`ignoreCache: true`）。
- 完成提示要说清「缓存跳过 N 人（前 3 个名字）」与「N 人未出结论：首个原因」，不只报 0。

## 10. 导入格式（`chat-import.mjs` 是适配层）

| 格式 | 判据 | 解析要点 |
|---|---|---|
| `telegram` | `messages[]` 里出现 `from_id` / `date_unixtime` | `type !== 'message'` 跳过；`text` 可能是数组（`[{type,text}]`），拼接后取；时间优先 `date_unixtime` |
| `feishu` | `sender.name` + `body.content` / `msg_type` | `body.content` 是 JSON 字符串，取里面的 `{text}`；`create_time` 毫秒 |
| `wechat` | txt 里出现 `YYYY-MM-DD HH:MM` | 认两种行头（`时间 说话人` / `说话人 时间`）与 `说话人: 内容` |
| `csv` | 表头含 时间/发送者/内容（或 time/sender/text） | 支持逗号与制表符；无表头按「时间, 说话人, 内容」假定并给 warning |

**认不出就不猜**：格式不明时返回空消息 + warning，由调用方决定是否回落到旧的 `parseChat`。`format` 会写进导入结果，UI 提示「识别成了什么」。

## 11. 明确未做

| 事项 | 为什么 |
|---|---|
| 隐含偏好的自动推断 | 规则只覆盖「明确自述」；模型必然有幻觉，只能进 pending——这是**确认成本 vs 画像价值**的产品问题，不是算法问题 |
| 关系强度的公认标注 | 没有公开基准（见 [`ARCH-benchmark-landscape.md`](ARCH-benchmark-landscape.md) §4），0.3 / 0.6 是自定口径，只能自建标注 |
| 存量 pending 的引用回溯核对 | 当时没存样本；新跑的一律核对 |
| 群聊 → 私聊的关系强度重估 | 目前只重算 `group_only`，不重估历史强度 |
| 跨设备 / 多人共享的画像 | 单用户本地库（`userData/persona/persona.db`），不做同步与权限模型 |

## 12. 代码位置与自检

- 实现：`electron/persona/index.mjs`（模型 / 确认 / 衰减 / 注入 / 合并）、`electron/persona/chat-import.mjs`（四格式适配）、`electron/persona/model.mjs`（建模契约与缓存键）、`src/components/Persona.tsx`（人物页）
- 表：`people` / `observations` / `relations` / `rejects` / `measures` / `imports`（独立库，可删可重建）
- 用例：`npm test -- persona`（四种格式 + 兜底 / 坏 JSON）、`npm test -- persona-lifecycle`（四类遗忘 + 证据累积 + 复审 + 双时间 + 注入预算 + 检索上限 + 人物合并 + 点名注入）
- 校验：`npm run verify:persona`（接线 + 导入格式 + 生命周期；接线是渲染层 `act("x")` → 主进程动作表 → MCP 工具名三处手抄，改名不会报错只会静默失灵）
- 预览：`npm run preview:persona`（headless Chrome + vite，注入 mock，不启动 Electron、不抢焦点；出亮 / 暗两版截图）
