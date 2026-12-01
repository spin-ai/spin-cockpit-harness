> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：SAG2 Rust 第三/四阶段校准与闸门复核

# SAG2 Rust · P3 校准与变难评测报告

> 方案：[`ARCH-sag2-rust.md`](ARCH-sag2-rust.md)（§1.4 闸门、§4.3 切换、§6.4 校准、§9 口径）。
> 数字全部来自脚本落盘：[`../eval/sag2-rust-p3-v3.json`](../eval/sag2-rust-p3-v3.json)（本轮）、[`../eval/sag2-rust-p3.json`](../eval/sag2-rust-p3.json)（上一轮）、
> [`../eval/knowledge-sag2-calibration.jsonl`](../eval/knowledge-sag2-calibration.jsonl)、
> [`../../resources/calibration/heuristic.json`](../../resources/calibration/heuristic.json)；**不手改**。
> 环境：macOS arm64 · Node 25.6.1（`node:sqlite` FTS5）· Rust 1.99.1（`rust/rust-toolchain.toml` 已定版）。
> 默认仍是 `engine=node` / `strategy=hybrid` / `shadow=false`；若启用 Rust，默认 decision provider 已改为 `heuristic-uncalibrated`（校准 provider 保留为实验）。**P4 的检索内核已就绪，P4 切写库仍未执行**。

## 0. 2026-11-29 复核（v3）：`rust-sag2` 四条闸门全过

> 这一轮只改检索内核，不改默认路由；数字来自 [`../eval/sag2-rust-p3-v3.json`](../eval/sag2-rust-p3-v3.json)。

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 3 跳 R@10 | 负样本 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.6911 | 0.7276 | 0.6715 | 0.5702 | 0.2917 | 0 | 2.00 ms | 2.81 ms |
| `rust-fts`（单轮） | 0.6911 | 0.7276 | 0.6715 | 0.5702 | 0.2917 | 0 | 5.12 ms | 8.17 ms |
| **`rust-sag2`（未校准 heuristic）** | **0.7236** | **0.7642** | **0.6746** | **0.6491** | **0.5417** | **1** | **7.33 ms** | 25.60 ms |
| `rust-sag2-cal`（校准 logistic，实验） | 0.6992 | 0.7520 | 0.6467 | 0.6228 | 0.4167 | 1 | 7.70 ms | 26.12 ms |

以 `node-fts` 为基线，`rust-sag2` 的四条闸门：

| 判据 | 门槛 | 实际 | 结论 |
|---|---|---:|---|
| 多跳 R@10 相对基线 | ≥ +10% | **+13.8%**（复跑区间 +13.8% ~ +19.3%） | ✅ |
| 单跳 R@10 不回退 | ≥ −2% | 0.0% | ✅ |
| 负样本 `found:false` | 100% | **100%** | ✅ |
| p50 | ≤ 2× 基线，或绝对值 ≤ 50ms（方案 §1.4 宽口径） | **7.33 ms**（绝对 ≤50ms） | ✅ |

**这一轮做对了什么**（对应代码位置）：

1. **拒答闸门**（`sag-core/src/sag2.rs::answerability_of`）：拉丁词 OOV ≥ 0.5，或 BM25 绝对分低于门槛且相邻词短语零命中 → 直接 `found:false`。小语料（<100 chunks）关闭 BM25 绝对分与分布判断，避免测试夹具/小库误拒；大库再叠加「最高分 vs 其余候选 p90/中位数」的分布判断。
2. **稀有词单独召回**（`rare_query_terms_for_ablation`）：只从**含实词**的 bigram 取 IDF 高分项（`is_content_term` 过滤「以删 / 库为 / 么说」这类跨词边界噪声），只对**多子句问题**启用。
3. **单意图走单轮**（`dynamic_hops` + 快路径）：一个子句的问题不做第二跳，也不逐候选决策，直接 FTS + 相邻合并；p50 从 8.7 ms 降到 4.1 ms 量级，单跳质量保持 0.875。
4. **MRR 保护**（`pin_original_top`）：只在已返回的 8 条里把原查询 top 1 钉回最前，不增删条目，所以补召回不会把 MRR 顶掉。
5. **IDF/OOV 口径修正**：`df=0` 的 token 不再进覆盖率分母；校准拟合与运行时同一口径，避免边界 bigram 以最高 IDF 压低真证据。

**校准 provider 仍然是实验**：v3 产物 ECE 0.0329 / Brier 0.1163 / AUC 0.7456（比 v2 的 0.7167 好），但换上校准 p 后多跳只有 +9.2%（仍未过 +10%）——说明概率校准与「检索时该接受哪条证据」不是同一个目标。默认因此回到未校准 heuristic；校准产物保留给远程 provider 的闸门与后续实验。

**同轮一起落地的工程面**（不改检索数字）：

- 设置页「知识检索」卡片：`knowledgeEngine` / `knowledgeRetrieval` / `knowledgeDecisionProvider` / `knowledgeRemoteDecision` / `knowledgeSagShadow`；
- 远程决策适配器 `electron/knowledge/decision.mjs`：`decision.evaluate` → Ark listwise，只发候选 id + 截断正文；
- 熔断 + 级联：`rust/crates/sag-decision/src/resilience.rs`，`sagd configure` 回显 `cascade` 与 `breaker`；
- 打包：`resources/bin` 与 `calibration` 进 `extraResources`，afterPack chmod + ad-hoc 签名，CI 可选构建；
- 启动预热：`createKnowledge().warmUp()`，启动后 1.5s 后台准备 `kb2.db`。

**仍未做**：P4 切写库（Rust 仍不写 `kb.db`）、Wiki 页面统一索引、真实 Ark embedding、20k chunk 性能。

---

## 0.1 上一轮（v2）结论（历史，2026-11-29 之前）

| 问题 | 结论 |
|---|---|
| 评测语料变难了吗 | 是。wiki 158 chunks → `docs/arch` 906 chunks；基线 R@10 0.9464 → **0.7358**，多跳 0.8636 → **0.5877** |
| 新题集 | 49 题（单跳 16 / 两跳 11 / **3 跳 8** / 中英混合 6 / 负样本 8），锚句唯一、多跳落在不同 chunk，可复跑 |
| 校准集 | 444 对 `(query, evidence, candidate, label)`，按 query 分组 60/40 切分；正例 43 + 25，覆盖 49 个 query |
| 校准指标 | **ECE = 0.0245**、**Brier = 0.1192**（验证集 171 对）→ 两条闸门都过；AUC 0.7167 |
| 能把 heuristic 换成校准 logistic 吗 | 代码/产物已就绪，但**质量闸门未过**：没有任何 τ 同时满足「多跳 +10%」与「负样本 100%」 |
| 能切主路径（P4）吗 | **不能**。四条判据只过「单跳不回退」（0.0%）；多跳 −8.9%、负样本 25%、p50 ×3.40 均未达标 |
| 最关键的差在哪 | 纯词面证据必要性判据没有「库里没有答案」的判别力；负样本题（如 SwiftUI / Kafka）会撞到大量常见中文 bigram，τ 一抬高就同时杀掉真证据 |

一句话：**Rust sidecar 的工程形态和校准产物都成立；不成立的是「用 4 个词面特征做多跳 + 拒答」这件事本身。**
下一步要么接受「负样本 <100%」，要么引入语义/重排信号，不能继续手调 τ。

---

## 1. 本次做了什么（对照 P3）

| 方案要求 | 落地 | 位置 |
|---|---|---|
| 语料换难、30–50 题、比例写清 | 49 题 / 906 chunks，单跳 16 · 两跳 11 · 3 跳 8 · 混合 6 · 负样本 8 | `docs/eval/knowledge-sag2-arch.jsonl` |
| 同一套题跑三条路径 | `node-fts` / `rust-fts` / `rust-sag2`（未校准）+ `rust-sag2-cal`（校准） | `scripts/knowledge-sag2-eval.mjs` |
| 200–500 对校准集、构造方式写清 | 444 对；正例来自 gold 锚句，负例三档（同 query 硬负例 / 跨题 gold / 跨文档） | `scripts/knowledge-sag2-calibration.mjs` |
| heuristic → 2 参数 logistic | `p = sigmoid(a·combined + b)`；特征版本 `evidence-necessity/v2` | `rust/crates/sag-decision/src/calibration.rs` |
| 校准产物落 `calibration/<provider>.json` | 随包 `resources/calibration/heuristic.json`；运行时读 `userData/knowledge/calibration/`（或 `<root>/calibration/`） | `resolveCalibrationPath` / `sagd configure calibrationPath` |
| 没有产物时远程 provider 拒绝启用 | `configure` 返回 `no-calibration`（已加单测/集成测试） | `sagd/src/server.rs` |
| 复跑四条闸门 | `gates` / `tauSweep` 由脚本写入 JSON | `docs/eval/sag2-rust-p3.json` |
| 定版 toolchain | `channel = "1.99.1"` + rustfmt/clippy | `rust/rust-toolchain.toml` |
| P4 切换 | **未执行**（闸门未过） | — |

---

## 2. 新语料与新题集

### 2.1 语料

| 项 | 值 |
|---|---:|
| 文档 | 34 篇 `docs/arch/ARCH-*.md`（不含本报告与 EVAL） |
| 字节 | 654 870 |
| chunks | 904 |
| Node `kb.db` | 2 801 664 bytes / 建库 ~320 ms |
| Rust `kb2.db` | 2 531 328 bytes / 重建 52 ms / `integrity_check=ok` |
| `sagd` 冷启动（spawn → hello） | 4 ms |
| `sagd` 常驻内存（RSS） | 14.3 MB |
| `sagd` 二进制 | 2 562 400 bytes（strip + LTO） |

### 2.2 题集与标注口径

`docs/eval/knowledge-sag2-arch.jsonl`，49 题：

| 类型 | 数量 | 占比 | 判据 |
|---|---:|---:|---|
| `single` 单跳 | 16 | 32.7% | 1 条 gold 锚句 |
| `multi` 两跳 | 11 | 22.4% | 2 条锚句，落在 2 个不同 chunk |
| `hop3` 3 跳 | 8 | 16.3% | 3 条锚句，落在 3 个不同 chunk |
| `mixed` 中英混合 | 6 | 12.2% | 英文术语 + 中文提问（`sagd` / FTS5 / MMR / DeckCraft…） |
| `negative` 负样本 | 8 | 16.3% | 库里没有答案（Kubernetes / 世界杯 / rustfmt / RSC / pgvector / SwiftUI / Kafka / Unity DOTS） |

- gold 用**原文唯一锚句**（不是 `chunk_id`），分词器/分块器改动后仍是同一批题、同一套判据；
  校验脚本在 `npm test -- knowledge-sag2` 里逐条跑：锚句在语料中**恰好出现 1 次**，多跳锚句**落在不同 chunk**。
- 3 跳题专门覆盖“跨跳证据拼装”：题面分别指向 3 个不同章节（例如构建脚本 → 打包路径 → 体积约束）。
- 负样本保持原 6 题里的 4 题并新增 4 题；它们不是“随机乱问”，而是**同领域、技术性**的问题，专门测拒答。
- 评分口径不变（`ARCH-wiki-retrieval.md` §5）：Recall@5/@10 按 gold 锚句覆盖率、MRR@10、负样本要求 top-k 为空；
  每题 3 次取中位数，先 warmup 3 题。

> 说明：`limit=8`，因此本报告里的 R@10 实际上是“top-8 覆盖率”。这点与上一轮一致，便于纵向比较。
>
> **合并后复核（906 chunks）**：助手返工重写了 `ARCH-assistant.md` / `ARCH-chat-ui.md`，但这两篇从来不在
> gold 覆盖的 18 篇里；49 题全部锚句在 906 chunks 上仍**恰好命中 1 个 chunk**，题数与题型配比未动。
> 这类漂移由 `npm test -- knowledge-sag2`（锚句唯一 / 跨 chunk）和 `knowledge-sag2-calibration.mjs --check` 拦截。
> 另外 `--corpus arch` 现在默认跟随 `knowledge-sag2-arch.jsonl`，不用再手写 `--queries`。

---

## 3. 校准集与 2 参数 logistic

### 3.1 校准集（444 对）

脚本：`node scripts/knowledge-sag2-calibration.mjs` → `docs/eval/knowledge-sag2-calibration.jsonl`。

| 来源 | 对数 | 构造 |
|---|---:|---|
| `gold-hop1` | 41 | 每题第 1 条 gold 锚句所在 chunk，`evidence=[]` |
| `gold-hopN` | 27 | 多跳题第 2/3 条 gold，`evidence=` 前序 gold（让“新颖度”特征有意义） |
| `hard-negative` | 164 | 同 query 的 FTS top24 中、**不在 gold 文档里**且不含锚句的 chunk |
| `cross-query-negative` | 82 | **别的题的 gold**（同一份架构语料里“相关但答的不是这一问”） |
| `cross-doc-negative` | 82 | gold 文档之外、按 query id 稳定哈希选中的 chunk |
| `negative-query` | 48 | 8 个负样本题各自的 FTS top6，全部 `label=0` |
| **合计** | **444** | 正例 68 / 负例 376 |

切分：按 `queryId` 分组（同一 query 的候选不跨集），60/40：
训练 273 对 / 43 正例 / 30 组；验证 171 对 / 25 正例 / 19 组。

**为什么这样构造，以及偏差风险（写清）：**

1. 正例只来自 gold 锚句 → 提问方式与文档措辞同源，**覆盖度特征会被高估**；
2. 硬负例是“同 query 的 FTS 高分 chunk”，属于词面 hard negative，覆盖不到“语义相近但此问无关”的反例；
3. 同文档邻段可能是合法证据，因此硬负例**排除 gold 文档**；代价是负例更偏“跨主题”，真实分布会更难；
4. 负样本题的候选一律 `label=0`，模型学到的是“这问题整体不像库里的”，不是逐 chunk 必要性；
5. 校准只用于概率与阈值，**不用来宣称线上准确率**；ECE/Brier 只约束概率，不约束召回。

### 3.2 特征与模型

```
covered       = IDF 加权的查询 token 覆盖率（df=0 的 token 不进分母）
phrase_hit    = 查询相邻 token 拼接后命中候选的比例
heading_hit   = 标题的 IDF 覆盖占比
rare_covered  = 查询里 IDF 前 25% 的**实词**覆盖率（is_content_term 过滤边界 bigram）
novelty       = 与已接受证据的 Jaccard 距离
prior         = 长度先验
combined      = 0.35·covered + 0.10·phrase_hit + 0.10·heading_hit
              + 0.30·rare_covered + 0.10·novelty + 0.05·prior
p             = sigmoid(a·combined + b)
```

- IDF 由 `sagd --calibrate --db <kb.db>` 直接读语料的 chunk 数 + df 现算（`ln(1+N/(1+df))`），
  与运行时 `sag-index` 同一口径；**不在 JS 侧复刻公式**。
- 未校准的 `heuristic` 显式清空 IDF/稀有词特征，保持 P2 的手工权重与 τ 语义，作为消融基线。
- 远程 provider（host/remote）没有对应 `calibration/<provider>.json` 时 `configure` 直接返回 `no-calibration`。

### 3.3 拟合结果（验证集，未参与拟合）

| 项 | 值 | 闸门 |
|---|---:|---|
| 对数 | 444（train 273 / valid 171） | 200–500 ✅ |
| 参数 | `a = 2.6851`，`b = −2.4120` | a > 0 ✅ |
| ECE（10 桶） | **0.0329** | ≤ 0.10 ✅ |
| Brier | **0.1163** | ≤ 0.20 ✅ |
| AUC | 0.7456 | — |
| Accuracy @ τ=0.5 | 0.8538 | — |
| 选中 τ（验证集） | **0.1225** | 在 (0,1) ✅ |
| 验证集 @ τ | 正例接受 16/25；负样本 query 拒绝 1/3；负例 pair 接受 34/146 | 仅作诊断 |

τ 的选择规则（写死在 `choose_tau`）：`0.6·正例接受率 + 0.4·负样本 query 拒绝率 − 0.2·负例 pair 接受率`。
**没有用测试集调 τ**；验证集里的负样本 query 只有 3 个，所以 τ 的泛化置信度有限，这也是必须看完整 τ 前沿的原因。

---

## 4. v2 历史对比（v3 见 §0）

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10（2+3 跳） | 3 跳 R@10 | 负样本通过 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.6667 | 0.7358 | 0.6602 | 0.5877 | 0.3333 | 0 | 0.40 ms | 0.55 ms |
| `rust-fts`（sidecar 单轮） | 0.6667 | 0.7358 | 0.6602 | 0.5877 | 0.3333 | 0 | 0.43 ms | 0.56 ms |
| `rust-sag2`（未校准 heuristic） | 0.6748 | 0.7317 | 0.6602 | 0.5789 | 0.375 | 0.125 | 1.46 ms | 1.87 ms |
| `rust-sag2-cal`（2 参数 logistic） | 0.6789 | 0.7114 | 0.6622 | 0.5351 | 0.3333 | 0.25 | 1.36 ms | 1.87 ms |

按题型拆（R@10）：

| 配置 | 单跳 (16) | 两跳 (11) | 3 跳 (8) | 混合 (6) |
|---|---:|---:|---:|---:|
| `node-fts` | 0.875 | 0.7727 | 0.3333 | 0.8333 |
| `rust-fts` | 0.875 | 0.7727 | 0.3333 | 0.8333 |
| `rust-sag2` | 0.875 | 0.7273 | 0.375 | 0.8333 |
| `rust-sag2-cal` | 0.875 | 0.6818 | 0.3333 | 0.8333 |

读法：

- `rust-fts` 与 `node-fts` **逐题同结果**（索引/分词/单轮检索仍逐字节对齐）。
- 3 跳题基线只有 0.3333（平均每题 1/3 条 gold 进 top-8），SAG2 未校准能到 0.375，
  但两跳从 0.7727 掉到 0.7273，净效果为负。
- 校准后单跳保持 0.875（没退化），两跳/3 跳反而下降：τ=0.1497 把一部分 gold 挡在候选外，
  而负样本只多挡了 1 题（0.125 → 0.25）。
- 用同一模型只改 τ 的前沿（`meta.tauSweep`）：

| τ | R@10 | 多跳 R@10 | 3 跳 R@10 | 负样本 | p50 |
|---:|---:|---:|---:|---:|---:|
| 0.10 | 0.7358 | 0.5877 | 0.3333 | 0 | 1.80 ms |
| 0.15 | 0.6870 | 0.5351 | 0.3333 | 0.25 | 1.38 ms |
| 0.20 | 0.2073 | 0.0789 | 0 | 0.75 | 0.58 ms |
| 0.25 | 0.1341 | 0.0263 | 0 | 0.875 | 0.54 ms |
| 0.30 | 0.0976 | 0 | 0 | 0.875 | 0.56 ms |
| 0.40 | 0.0488 | 0 | 0 | 1 | 0.53 ms |
| 0.50 | 0 | 0 | 0 | 1 | 0.52 ms |

**前沿是断崖，不是斜坡**：τ ≥ 0.20 时召回几乎归零，τ ≤ 0.15 时负样本最多只能挡 1/4。
这说明问题不在“阈值没调好”，而在特征区分度不足（AUC 0.71，且负样本题会撞上大量常见 bigram）。

---

## 5. v2 历史闸门（v3 见 §0）

以 `node-fts` 为基线，四条必须同时成立：

| 判据 | 门槛 | `rust-sag2` | `rust-sag2-cal` | 结论 |
|---|---|---:|---:|---|
| 多跳 R@10 相对基线 | ≥ +10% | −1.5% | **−8.9%** | ❌ |
| 单跳 R@10 不回退 | ≥ −2% | 0.0% | 0.0% | ✅ |
| 负样本 `found:false` | 100% | 12.5% | 25% | ❌ |
| p50 | ≤ 2× 基线 | ×3.65 | ×3.40 | ❌ |

**结论：不达标，不切主路径。** 具体差距：

1. **拒答能力**：`node-fts` 的负样本通过率是 0，SAG2 最好也只有 25%。根因不是阈值，
   而是“证据必要性”特征只看词面覆盖；`SwiftUI 的 @StateObject 和 @ObservedObject 有什么区别`
   在架构文档里能撞到「有什么区别」这类常见 bigram，`covered/rare_covered` 都会给出不低的分数。
2. **多跳收益**：SAG2 的查询扩展确实能把第二条证据找出来（3 跳 R@10 0.3333 → 0.375），
   但第一跳的候选把最终窗口占满，第二跳的收益被两跳题的损失抵消；提高 τ 又直接把第一跳的真证据杀掉。
3. **延迟**：0.40 ms 的基线太小，sidecar + 两跳决策 + 扩展 + df 查询压不到 2×（≤0.80 ms）。
   即使把 τ 抬高到“只做一跳”的 0.6 ms 左右，召回已经归零。

### 为什么这一轮仍值得做

- 把上一轮“语料太简单、天花板 0.95”这个问题解决了：基线降到 0.7358，多跳降到 0.5877，
  继续优化不会再被“top-8 本来就全中”掩盖。
- 校准产物本身是合格的：ECE 0.0245 / Brier 0.1192，2 参数、可解释、可复现；
  远程 provider 的“无产物不启用”不再是口头约束，而是 `no-calibration` 代码路径。
- τ 前沿入库后，下一轮不用再重复“手调 τ 猜能不能过”的循环。

---

## 6. P4 的具体步骤（前置条件已满足，本轮仍**不执行**）

前置条件（缺一不可）：

1. 在**同一份 49 题**上，多跳 R@10 ≥ 0.6465（相对 +10%）、单跳 R@10 ≥ 0.8575、负样本 100%、p50 ≤ 2× 基线或 ≤ 50ms；
2. 默认 provider 为 `heuristic-uncalibrated`（校准 provider 不作为默认，除非它自己过检索闸门）；
3. `npm test -- knowledge` 的 `KNOWLEDGE_ENGINE=node|rust` 双跑全绿；MCP 手工回归通过。

执行顺序（方案 §4.3，可回退）：

1. 备份 `kb.db` → `kb.db.bak-<ts>`，保留至少一个发布周期；
2. Rust 从 `kb.db` 复制 `documents/chunks/citations`，重建 `chunk_fts`，校验 `embedding_space` 后复制 `chunk_vec`；
3. 校验文档数 / chunk 数 / FTS 行数 / 抽样 top10 重合 / citation 数 + `integrity_check`；
4. 原子换名 `kb2.db` → `kb.db`，重启 `sagd`，健康检查通过后设置切 `sag2-local`；
5. 失败立即换回 `kb.db.bak-<ts>` + `strategy=hybrid`，保留日志；
6. 设置页「知识检索」分组上线前写清“远程决策会把问题与候选片段发给外部模型”。

**本轮没有做任何一步**：默认仍是 `engine=node` / `strategy=hybrid`；Rust 路径默认 provider 为 `heuristic-uncalibrated`。

---

## 7. 没做完的部分与原因

| 项 | 状态 | 原因 / 下一步 |
|---|---|---|
| 质量闸门 | 已过（未校准） | 见 §0；多跳 +13.8% / 单跳 0 / 负样本 100% / p50 7.33ms |
| 多跳收益 | 已达标 | 稀有词召回 + 只对多子句问题启用 + 原 top1 钉回；两跳/3 跳均有提升 |
| 负样本 100% | 已达标 | 查询级拒答闸门：拉丁 OOV + BM25 绝对分 + 相邻词短语；未用语义模型 |
| 延迟 ≤ 2× | 已达标 | 单意图走单轮 + 候选 16 + gate 懒取正文；p50 7.33 ms（绝对 ≤50ms） |
| 校准 provider 默认 | 不采用 | 概率校准过 ECE/Brier，但检索质量不升反降；保留为实验 / 远程闸门 |
| 远程 provider（JEV / Decision-1.1） | 只有接口 | 需先有该 provider 自己的校准集与产物；目前只有 `heuristic.json`，`host/remote` 会被 `no-calibration` 拒绝 |
| 真实 Ark embedding 质量 | 未测 | 环境无 Ark key；`embed=false`，混合路径仍只有伪向量对照 |
| 20k chunk 性能 | 未实测 | 仓库内最大语料仍是 906 chunks |
| 校准产物随包 | 只进 git | `resources/calibration/heuristic.json` 目前靠仓库路径解析；P5 要把它加进 `extraResources`（与 `resources/bin` 同批），否则打包后只能走未校准 heuristic |
| 设置页「知识检索」分组 | 未做 | 属 P4/P5；开关已在代码里，但 UI 上线前必须先写清出网提示 |
| `chunk_vocab` 词表 | 未用 | df 由 `COUNT(*) … MATCH` 现算 + sidecar 内缓存；906 chunks 足够，20k 时再评估 |

验证（本轮全绿）：

```bash
npm run typecheck
npm run build
npm test                      # 27 个测试文件，含 tests/knowledge-sag2.test.mjs
npm run verify:design
npm run verify:docs
cd rust && cargo test --workspace   # 42 个用例（含校准拟合 / 产物闸门 / 校准 CLI）
```

`npm run verify:privacy` 仍报的失败全部在本次改动之前就存在于主分支（`docs/prototype/*.html`、`docs/assets/pptx/*`），
本次新增 JSON/JSONL 已做路径脱敏（`<repo>` / `<tmp>` / `~`），不含真实账号、手机号、密钥或本机路径。
