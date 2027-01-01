> 层：架构 · 状态：部分落地 · 核对：2026-12-15 · 覆盖：SAG2 Rust sidecar 的边界、索引、决策接口与分阶段迁移

# Arch · SAG2 Rust 化与知识检索迁移

> **结论先行**：做，但分两层做。Rust 只接管**索引、检索与 SAG2 决策循环**；解析、embedding、问答生成、密钥与 UI 仍留在 Node。用 `sagd` 子进程（stdio JSON-RPC，不监听端口）承载 Rust，默认本地未校准 heuristic 决策，远程决策模型必须显式开启并通过校准闸门。先建基线、再影子运行、最后切主路径；`kb.db` 始终是可重建索引，失败可回退。
>
> **2026-11-29 复核**：`rust-sag2`（未校准 heuristic）在同一 49 题上四条闸门全过：R@10 0.7642 / 多跳 +13.8% / 负样本 100% / p50 ~8ms（绝对 ≤50ms）；校准 provider 过 ECE/Brier 但检索不升，默认不启用。P4 的资料镜像已落地；`kb.db` 主写仍是 Node。详见 [`EVAL-sag2-rust.md`](EVAL-sag2-rust.md) §0。
>
> 关联：[`ARCH-knowledge.md`](ARCH-knowledge.md)（资料侧）、[`ARCH-wiki-retrieval.md`](ARCH-wiki-retrieval.md)（评估口径）、[`ARCH-key-tech.md`](ARCH-key-tech.md)（关键技术边界）、[`ARCH-package-size.md`](ARCH-package-size.md)（打包体积）。
> 本文是**实施方案**，不改变 `PLUGIN-notes` 的页面/Citation/Review/Revision 数据模型。

---

## 0. 推荐与不推荐

| 决定 | 内容 |
|---|---|
| 推荐 | Rust sidecar `sagd` + Node 宿主；Rust 负责分块（第二阶段）、FTS5/BM25、向量暴力检索、SAG2 多轮循环、决策缓存、校准与 trace |
| 推荐 | 保留 `electron/knowledge/` 作为门面：解析引擎、Ark embedding、问答生成、safeStorage、MCP 工具仍在 Node |
| 推荐 | 默认 `heuristic-uncalibrated` 本地决策（校准 provider 保留实验）；远程决策（JEV / Microsoft-Decision-1.1 / 自建）只作为可插拔 provider，默认关闭 |
| 推荐 | 先评测、再影子、再切主路径；任何阶段失败都能一键回到现有 Node 混合检索 |
| 不推荐 | 第一阶段用 napi-rs 把 Rust 编进 Electron 主进程（崩溃会带走应用，且要维护 Electron ABI/预编译矩阵） |
| 不推荐 | 第一阶段把所有解析/OCR 重写成 Rust（PDF/Office 长尾是最脆弱的部分，收益与风险不对等） |
| 不推荐 | 直接默认启用 Microsoft-Decision-1.1 或任何外部决策模型；纸面指标不等于本地证据判别质量与校准质量 |
| 不推荐 | 引入 Python sidecar、Docker、独立向量库或第二套事实源 |

一句话：**Rust 换的是检索内核，不是知识模型；先证明检索收益，再谈迁移范围。**

---

## 1. 现状与为什么要动

### 1.1 现有链路

```text
文件/网页/文本
  → electron/knowledge/engines/* 解析（simple / builtin / MinerU / Paddle / 自建 HTTP）
  → chunkPages（标题 → 页 → 表 → 长度窗口）
  → bigram 切分 → SQLite FTS5（node:sqlite）
  → 可选 Ark embedding → chunk_vec（Float32 BLOB）
  → search：FTS top30 + 向量 top30 → RRF → 相邻合并 → topK
  → ask：候选片段 + Ark chat 生成，引用只从候选集取
```

相关文件：

| 能力 | 位置 |
|---|---|
| 门面 / ask / 引用 | `electron/knowledge/index.mjs` |
| FTS + 向量 + RRF | `electron/knowledge/search.mjs` |
| 中文 bigram | `electron/knowledge/bigram.mjs` |
| 分块 | `electron/knowledge/chunk.mjs` |
| 索引 schema | `electron/knowledge/db.mjs` |
| 摄入状态机 | `electron/knowledge/ingest.mjs` |
| 解析引擎注册 | `electron/knowledge/engines/` |
| MCP 出口 | `electron/wiki-mcp-bridge.mjs`、`electron/main.mjs` |

### 1.2 真实短板

1. `search` 是**单轮**：首轮没召回的证据，后面不会因为已选证据而再召回。
2. `wiki.ask` 是本地单轮抽句，跨 3+ 资料的证据拼不齐；`knowledge.ask` 虽然走 LLM，但候选仍来自单轮检索。
3. 现有 RRF 只融合 FTS 与向量，不利用“已选证据里的词项”做查询扩展。
4. 没有证据必要性判断，`topK` 里混入弱相关片段，既浪费上下文，也拉低引用精度。
5. 中文两字词必须靠 bigram 才能查到；任何重写都必须先证明分词与分块**逐字节兼容**，否则是静默召回回退。

### 1.3 约束（不能违反）

- 本地优先：默认不出网；`embed` 开关关闭时一个字节不出网。
- 不引入 Python / Docker / 独立服务；打包仍是 Electron 单应用。
- 事实源永远是原文件与 Wiki 正文；`kb.db` 只是可重建索引。
- 引用只能来自候选集；无依据必须 `found:false`；页面写入仍走 Notes 的 draft/review 闸门。
- 现有中文 bigram、页级引用、删除传播、重复导入去重不能退化。
- UI 改动遵循 [`DESIGN-SYSTEM.md`](../DESIGN-SYSTEM.md)，不新增页面外壳或卡片体系。

### 1.4 Rust 的收益与不收益

**收益（可测）**

- 索引/检索在同一份 SQLite 上更可控：无 Node GC 抖动，20k–100k chunk 的暴力 cosine 与 BM25 循环更稳。
- 一个静态二进制可同时给 App、CLI、评测脚本使用；不依赖 Electron 运行时。
- 崩溃隔离：检索内核 panic 不会带走主进程；可重启/回退。
- 为后续 ANN、int8 量化、批量决策留下性能空间。

**不收益（必须诚实）**

- SAG2 的算法本身不因 Rust 变正确；多轮扩展、决策阈值、校准才是效果来源。
- 如果只是“想比 RAG 先进”，Node 也能实现 SAG2-lite；Rust 的正当性是**性能、隔离与可复用**，不是算法。
- 新增构建链、跨平台产物、签名/打包、进程生命周期，都是实打实的成本。

**Go/No-Go 判据（Phase 1 结束前）**

| 判据 | 门槛 |
|---|---|
| Rust FTS 与 Node FTS 的 top30 重合 | Jaccard ≥ 0.95（同一 `kb.db`、同一分词） |
| 20k chunk 查询 p50 | ≤ Node 的 0.5×，或 ≤ 50ms（取更宽者）；实测 50.8ms（合成语料，见 `docs/eval/sag2-scale-20k.json`） |
| 冷启动 + 打开 DB | ≤ 150ms |
| 常驻内存 | ≤ 40MB（20k chunk，不含向量） |
| 打包增量 | ≤ 20MB/平台 |

任一项不达标，先不切主路径；继续用 Node SAG2-lite 或回到单轮。

---

## 2. 范围：迁移到哪一层

| 层 | 内容 | 本方案 |
|---|---|---|
| L0 | 索引与写入、检索、SAG2 循环、决策缓存、校准、trace | **Rust 接管（v1；P4 切写）** |
| L1 | 分块、摄入状态机 | **Rust 接管（v2，Phase 5）** |
| L2 | embedding 客户端、Ark chat、safeStorage、MCP、UI | **留在 Node** |
| L3 | PDF/Office/OCR/页图/引擎注册 | **留在 Node**，不重写 |
| L4 | Wiki 页面存储、Review/Revision/Claims | **留在 Notes 插件**；检索索引可在 v2 统一 |

“把现有知识部分迁移过来”在本方案里指 **L0→L1**，不是把长尾解析也搬进 Rust。理由：解析是知识模块唯一的真技术风险（见 `ARCH-key-tech.md` ①），把它和检索迁移绑在一起，会让一次检索优化变成一次全链路重写。

---

## 3. 目标架构

```text
Electron 主进程（Node 24 / Electron 45）
  ├─ electron/knowledge/index.mjs        门面：parse / embed / ask / cite / MCP
  ├─ electron/knowledge/rust-client.mjs  新增：spawn + JSON-RPC + 超时/重启/回退
  ├─ electron/knowledge/sag2.mjs         新增：策略选择、影子运行、结果归一
  ├─ Ark（embedding / chat）             仍在 Node；隐私开关与密钥不变
  └─ Notes 插件（页面/审核/引用）        仍在 Node/插件进程
        │
        │  stdio JSON-RPC（UTF-8 行协议，无端口、无守护进程）
        ▼
  resources/bin/<os>-<arch>/sagd          Rust 单文件
  ├─ sag-core    tokenize / chunk / BM25 / RRF / SAG2 loop / diversity
  ├─ sag-index   rusqlite(bundled, FTS5) / schema / vector / citations
  ├─ sag-decision heuristic / host-callback / calibration / cache
  └─ sagd        stdio server / config / health / trace
        │
        ▼
  userData/knowledge/kb.db                SQLite（WAL，单写者）
```

### 3.1 为什么是 sidecar，不是 napi-rs

| 维度 | sidecar `sagd` | napi-rs 原生模块 |
|---|---|---|
| Electron 升级 | 无 ABI 问题 | 要维护 N-API / Electron 预编译矩阵 |
| 崩溃影响 | 只死子进程，可重启/回退 | 可能带走主进程 |
| CLI / 评测复用 | 直接复用 | 要额外做 Node 入口 |
| 打包 | `extraResources` + chmod | `asarUnpack` + 加载路径 |
| 延迟 | 每次 IPC 约 1–3ms | 进程内，最低 |
| 生命周期 | 需自己管 spawn / EOF / 重启 | 随主进程 |

本仓库已经有 `resources/dsh` 单文件 sidecar、`wiki-mcp-bridge` stdio 子进程，打包与进程管理有现成路径；检索调用是毫秒到秒级，1–3ms IPC 不是瓶颈。**先 sidecar；如果 Phase 1 的 IPC/启动实测成为瓶颈，再把 `sag-core` 编成 napi-rs，RPC 层换成进程内调用，算法不重写。**

> 与 `ARCH-key-tech.md` “不新增服务进程”的关系：`sagd` 是**子进程**，不监听端口、不常驻后台、不单独安装、父进程退出即退出；它不是 Docker/Python/HTTP 服务。原则要防的是“多一个要运维的服务”，不是“多一个可执行文件”。

### 3.2 职责边界（单写者）

| 数据/动作 | v1 归属 | 说明 |
|---|---|---|
| 原文件、页图、blocks.json | Node | 路径与缓存不变 |
| 解析引擎、引擎配置 | Node | 不搬 |
| Ark embedding / chat | Node | 密钥、重试、隐私开关不搬 |
| `documents` / `chunks` / `chunk_fts` / `chunk_vec` / `citations` 写入 | Phase 4 起 Rust | Node 只通过 RPC 读写；P4 不搬 ingest 状态机，只把写库改走 RPC |
| SAG2 循环、决策缓存、校准、trace | Rust | v1 |
| 页面 Review/Revision/Claims | Notes 插件 | 不搬 |
| MCP 工具 | Node | 返回结构不变 |

**单写者规则**：同一时刻只有一个进程写 `kb.db`。影子阶段 Node 写 `kb.db`、Rust 只读并写 `kb2.db`；切换后 Rust 写 `kb.db`、Node 不再直接打开写连接。

---

## 4. 索引与数据

### 4.1 Schema

沿用现有表，避免迁移时改数据模型；新增 SAG2 运行所需的表：

```sql
-- 复用：documents / chunks / chunk_fts / chunk_vec / citations / meta
-- 新增（schema_version = 4）
CREATE TABLE IF NOT EXISTS sag_config (
  k TEXT PRIMARY KEY, v TEXT
);

CREATE TABLE IF NOT EXISTS sag_decision_cache (
  key TEXT PRIMARY KEY,          -- provider|model|prompt_ver|query_hash|chunk_hash|ctx_hash
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  p REAL NOT NULL,
  label TEXT,                    -- necessary | not | unknown
  raw TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sag_runs (
  id TEXT PRIMARY KEY,
  query_hash TEXT NOT NULL,      -- 不存明文问题；调试模式才存
  strategy TEXT NOT NULL,        -- hybrid | sag2-local | sag2-remote
  provider TEXT,
  hops INTEGER NOT NULL DEFAULT 0,
  decisions INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  degraded TEXT,
  trace_json TEXT,
  created_at INTEGER NOT NULL
);

-- 可选：FTS5 词表；用于查询扩展的 IDF
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vocab USING fts5vocab(chunk_fts, 'row');
```

- `meta` 增加：`schema_version`、`tokenizer_version`、`chunker_version`、`embedding_space`、`decision_provider`、`calibration_id`。
- `chunk_vocab` 不可用时（不同 SQLite 构建）退回维护 `sag_term_stats(term, df, updated_at)`；两者只能选一个，写入 `meta` 记录。
- `sag_runs` 默认只存指标，不存 query/candidate 正文；`SAG_TRACE=1` 时才写 `trace_json`，并限制条数与保留天数。

### 4.2 分词与分块必须逐字节兼容

迁移最大的静默风险不是性能，而是“看起来有结果，召回却变了”。

- `tokenize`：复刻 `bigram.mjs` 的规则——CJK 连续段切 2-gram（单字段保留 1 字），拉丁/数字按 `[a-z0-9_]+` 且长度 ≥2，统一小写，`maxTokens` 截断；入库保留重复，查询去重。
- `chunk`：复刻 `chunk.mjs` 的标题 → 页 → 句子窗口 → 相邻碎片合并，保留 `page_no / heading / char_start / char_end`。
- 版本化：`tokenizer_version` / `chunker_version` 写入 `meta`；任一变化必须显式全量重建，禁止混用。
- 兼容测试：Node 生成 fixture（文本 → token 列表、页 → chunk 列表），Rust 单测逐项对比；再对同一 `kb.db` 比较 top30 重合率。
- FTS 查询：每个 token 用双引号包裹后 `OR` 连接，避免 `-`、`:`、引号被 FTS5 当语法；token 上限 24。

### 4.3 DB 所有权与切换

| 阶段 | `kb.db` 写者 | `kb2.db` | Node 直读 | Rust 直读 |
|---|---|---|---|---|
| 0 基线 | Node | — | 是 | — |
| 1 影子索引 | Node | Rust 建 | 是 | 只读 `kb.db`，写 `kb2.db` |
| 2–3 影子检索 | Node | Rust 建/写 | 是 | 是 |
| 4 切换 | **Rust** | 退役/保留 | 否，走 RPC | 是 |
| 回退 | Node | 保留 | 是 | 停 |

切换步骤（可回退）：

1. Rust 从现有 `kb.db` 复制 `documents / chunks / citations` 到 `kb2.db`（不重新解析；chunk 文本原样搬）；`chunk_fts` 由 chunk 文本重建，`chunk_vec` 校验 `embedding_space` 后原样复制。
2. 校验：文档数、chunk 数、FTS 行数、抽样 top10 重合、citation 数。
3. `PRAGMA integrity_check` + `quick_check`；失败即停止。
4. 原子换名：`kb.db` → `kb.db.bak-<ts>`，`kb2.db` → `kb.db`；重启 `sagd`。
5. 健康检查通过后把设置切到 `sag2-local`；失败则换回并保留日志。
6. 备份至少保留一个发布周期；不自动删除。

**不做破坏性迁移**：不 `DROP` 旧列、不重写正文、不在启动时静默全量重建。重建只由用户显式触发或版本变化触发。

---

## 5. SAG2 检索循环

### 5.1 算法（v1）

```text
输入：query、scope（kb/docIds）、limit、budget
预算：max_hops=2、max_candidates_per_hop=24、max_decisions=32、
      deadline=2000ms（本地）/ 4000ms（远程）、expansion_terms≤8

q0 = tokenize(query)
L0 = bm25(q0, 40) + vector(q0, 30)          # 无向量时只用 BM25
F  = weighted_rrf([L0], [1.0])               # 保留首轮分数与来源

evidence = []
seen = {}
for hop in 0..max_hops:
    cand = F 中未见过、未决策的 top N
    D = decide(query, evidence, cand)        # 批量；heuristic 或 host callback
    accepted = cand where p >= tau
    evidence += accepted
    if accepted 为空 或 到达最后一跳: break
    terms = expand(evidence, q0)             # IDF × 标题加权，去重，≤8
    Lx = bm25(q0 OR terms, 60)
    F = weighted_rrf([F, Lx], [1.0, 0.6])    # 原查询权重更高，防扩展漂移
    if now > deadline: break

final = diversity(evidence, per_doc=3, mmr_lambda=0.7, limit)
return { hits: final, trace, degraded }
```

关键点：

- **扩展只从已接受的证据取词**，不从“所有候选”取词；否则噪声自我放大。
- **原查询始终保留高权重**；扩展查询只做补充，不做替代。
- **每跳只决策一次**；同一 chunk 不重复送决策（`seen`）。
- **本地无向量**时仍可跑 SAG2；向量只是另一路召回，不参与决策的必要性。
- **负样本**：首轮 BM25 最高分低于阈值，或所有候选 `p < tau` → 直接 `found:false`，不调用生成模型。
- **答案生成仍在 Node**：Rust 返回证据与 trace，Node 用现有 `ANSWER_SYSTEM` 生成并映射引用；引用编号仍只来自候选集。

### 5.2 查询扩展

- 候选词项：证据 chunk 的 bigram / 拉丁词，排除 query 已有词、停用词、纯数字、单字（query 本身单字时例外）。
- 打分：`idf(term) × (1 + heading_bonus) × (1 + min(3, 出现证据数)/3)`。
- 只保留 `idf` 高于中位数、且出现在 ≥2 个证据 chunk 的词项；上限 8。
- 扩展查询与原查询分别检索，用加权 RRF 合并；不把扩展词直接拼进 FTS5 的 `MATCH`，避免语法与权重不可控。
- 消融开关：`expansion=off` 必须能一键回退；评测里单列“扩展 on/off”。

### 5.3 多样性

- 同文档最多 3 条；相邻页/相邻 chunk 合并（沿用现有规则）。
- MMR：有向量用 cosine，无向量用 bigram Jaccard；`lambda=0.7`，只在候选超过 `limit×2` 时启用。
- 完全重复（hash 相同）只留最高分；同一 `chunk_id` 不重复出现。
- 引用定位保留 `doc_id / page_no / heading / chunk_id / char_start / char_end`；页面侧仍用 `page_id`。

### 5.4 Trace 与降级

- 每次查询生成 `trace_id`；记录每跳候选数、决策数、接受数、扩展词、耗时、provider、是否命中 deadline。
- 生产默认只记指标；`SAG_TRACE=1` 才记正文片段，保留 7 天/1000 条，设置页可清空。
- 降级枚举：`no-binary` / `no-vector` / `decision-timeout` / `decision-error` / `deadline` / `schema-mismatch` / `crash`。
- 降级时**返回已有最佳结果**，不抛给 UI；`degraded` 字段与现有 `search` 返回兼容。

---

## 6. 决策层

### 6.1 Trait

```rust
pub trait DecisionModel: Send + Sync {
    fn id(&self) -> &str;
    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError>;
}

pub struct DecisionRequest {
    pub query: String,
    pub task: DecisionTask,              // v1: EvidenceNecessity
    pub evidence: Vec<EvidenceRef>,      // 已接受证据的摘要/编号
    pub candidates: Vec<Candidate>,      // id + heading + 截断正文
}

pub struct Decision {
    pub candidate_id: String,
    pub p: f32,                          // 校准后的概率
    pub label: Option<bool>,             // necessary / not
    pub raw: Option<f32>,                // 原始 logit / score
    pub provider: String,
}
```

### 6.2 Provider

| Provider | 位置 | 默认 | 说明 |
|---|---|---|---|
| `heuristic-uncalibrated` | Rust | **开** | IDF 覆盖率 + 短语/标题命中 + 稀有实词 + 新颖度 + 长度先验；<1ms；不联网；v3 闸门通过 |
| `heuristic` | Rust | 实验 | 加载校准产物，用 2 参数 logistic 的概率；概率校准过 ECE/Brier，但检索质量不升，默认不用 |
| `host-callback` | Rust → Node | 生产远程 | Rust 发 `decision.evaluate`，Node 调 Ark / Foundry / OpenRouter / 自建，密钥不出 Node |
| `divina` | Rust → Node → 本地 HTTP | 本地模型（需校准） | 调本地 Divina（开源 Jev-compatible System One 决策模型）`/v1/systemone`；`noul` 概率经 `calibration/divina.json` 的 Platt 校准与 τ；只允许 localhost/127.0.0.1 或 https |
| `divina-uncalibrated` | Rust → Node → 本地 HTTP | 测试/联调 | 同上但不加载校准产物，不伪装校准；可用于在模型微调/校准前验证链路 |
| `http-direct` | Rust | 仅评测 CLI | 可选 feature；用于 `sag-eval` 独立跑基准，不进生产包 |
| `local-reranker` | Rust/ONNX | 不做 | 只有在 Phase 3 证明“召回够、排序差”且打包可接受时才评估 |

**为什么远程决策走 Node 回调**：

- 密钥、safeStorage、重试、隐私开关、成本计数都留在 Node，不新增第二套出网客户端。
- 现有 `embed` 的“开关关闭一个字节不出网”测试可以扩展到决策。
- Rust 只依赖一个 `DecisionModel` trait，单测用 mock，不需要网络。

代价是 stdio 多一次往返；相对 100ms 级模型调用可忽略。Rust 设置 deadline 与熔断，Node 超时/失败就退回 heuristic。

### 6.3 远程模型接入（JEV / Microsoft-Decision-1.1 / 自建）

**不硬编码厂商**。适配器只认三件事：

1. 输入：`query + 已选证据摘要 + 候选片段`，长度有上限（建议 ≤ 6k token/批）。
2. 输出：每个候选一个 `p ∈ [0,1]`，或可映射为概率的 `yes/no` logprob；拿不到概率就明确标 `unknown`，不假装校准。
3. 批量：优先一次 8–16 个候选；不支持批量就降为每次 4 个并缩小 `max_decisions`。

接入前必须用本地校准集验证，而不是相信厂商基准：

| 项 | 要验证什么 | 门槛（建议） |
|---|---|---|
| 准确率 | 证据必要性二分类 Accuracy / AUC | 不低于 heuristic +5% 相对 |
| 校准 | ECE（10 桶）、Brier | ECE ≤ 0.10，Brier ≤ 0.20 |
| 延迟 | 单批 p50/p95 | p95 ≤ 400ms/批；整查询 ≤ 2× heuristic |
| 成本 | 每查询决策 token / 费用 | ≤ 当前 `knowledge_ask` 生成成本的 10% |
| 稳定性 | 429/5xx/超时率 | 熔断后 1 分钟内不重试 |
| 数据边界 | 发送内容、保留策略、地域 | 只发候选片段；显式开关；可审计 |

Microsoft-Decision-1.1 的公开信息（Foundry/OpenRouter/Vercel、概率输出、延迟/价格）只能作为**候选依据**；本仓库不把任何未在本地复现的数字写进验收。它是否适合 SAG2，最终由第 9 节的本地基准回答。

### 6.4 校准

- 训练/验证按 query 分组切分（60/40），禁止同一 query 的候选跨集。
- 有 logit → temperature scaling（单参数）；只有概率 → isotonic regression（单调、小样本用 Platt）。
- 特征型 heuristic → 2 参数 logistic（覆盖率、标题命中、上下文新颖度）。
- 产物：`userData/knowledge/calibration/<provider>.json`，含 `method / params / n / ECE / Brier / fitted_at / data_hash`。
- 没有校准产物时：远程 provider **不可启用**；heuristic 用保守默认 `tau=0.5`。
- Divina 的概率型校准：`node scripts/knowledge-divina-calibration.mjs --url <divina>` 在 444 对本地校准集上按 query 60/40 切分，拟合 `logit(p)` 的 Platt 参数并选 τ，产物 `resources/calibration/divina.json`；未过 ECE/Brier 闸门时 `passed=false`，sagd 拒绝加载。`divina-uncalibrated` 仅用于联调。
- 线上监控：接受率、`p` 分布、按桶 ECE（有标签时）；漂移超过阈值自动降回 heuristic。

**实现（P3）**：`sag-decision/src/calibration.rs` 只拟合 `p = sigmoid(a·combined + b)`；特征版本
`evidence-necessity/v2`（IDF 加权覆盖 + 稀有词覆盖 + 标题 + 新颖度 + 长度先验）。产物字段
`provider/method/params/tau/n/split/ece/brier/auc/passed/dataHash/fittedAt/featureVersion/corpusChunks`。
`passed=false`、特征版本不符或参数非法时 `Artifact::load` 直接拒绝；`sagd configure` 的远程 provider
没有对应 `<provider>.json` 时返回 `no-calibration`。τ 在验证集上按“正例接受 / 负样本 query 拒绝 / 负例 pair 接受”
的平衡目标选出，不碰测试集。v3 产物 ECE/Brier 过闸门，但检索质量不升反降，因此不作为默认 provider；数字与结论见 [`EVAL-sag2-rust.md`](EVAL-sag2-rust.md) §0。

### 6.5 缓存、预算与熔断

- 缓存 key：`provider|model|prompt_version|query_hash|chunk_hash|context_hash`；SQLite 表，TTL 7 天，LRU 上限 5 万条。
- 预算：`max_decisions=32/query`、`max_hops=2`、`deadline=2s`（本地）/`4s`（远程）；超预算返回 best-so-far。
- 熔断：连续 3 次失败或 p95 超时，5 分钟内直接走 heuristic；恢复用半开探测。实现在 `sag-decision/src/resilience.rs`，快照在 `configure` / `search.query` 的 `breaker` 字段里。
- 级联（已落地，开关 `cascadeLow/cascadeHigh`）：heuristic 先算一遍，只把 `p ∈ [low, high)` 的候选送远程；远程失败用 heuristic 值补齐。默认 `0/0` = 关闭；打开后必须重新校准阈值。
- 决策缓存（已落地）：命中直接返回，未命中才调 provider；写缓存失败不影响检索。

---

## 7. Node 接入与兼容

### 7.1 API 不变，字段只增不减

- `createKnowledge({ dir, arkKey, embed, ... })` 签名保持；新增 `engine: "node" | "rust"`、`sag` 配置。
- `search(query, opts)` 返回 `{ hits, ftsCount, vecCount, degraded }`，新增 `sag: { strategy, hops, decisions, accepted, traceId }`；旧调用方忽略即可。
- `ask(question, opts)` 仍由 Node 生成；候选来自 Rust `search`；`citations` 映射不变。
- `listDocuments` / `preview` / `status` / `cite` / `citationsOfDoc`：Phase 4 起代理到 Rust；Phase 1–3 继续读 `kb.db`。
- Phase 4 要清掉 Node 侧直连：`index.mjs` 的 `db.prepare`、`main.mjs` 里 `kb.db.prepare`（如按 doc 取全文）、测试里的 raw SQL；`createKnowledge().db` 仅在 `engine=node` 时保留，`engine=rust` 时明确抛错，避免有人绕过单写者。
- MCP 工具名、入参、返回结构不变；`knowledge_search` 只是底层策略变了。

### 7.2 RPC 方法（行协议）

```text
hello                  → { protocol, schema, tokenizer, chunker, fts5, features }
health                 → { ok, db, chunks, vectors, uptime, version }
configure              → { strategy, budget, thresholds, provider, trace }
search.query           → { hits, sag, degraded }
doc.list / doc.get     → 资料清单 / 单份元数据
doc.preview            → 分页正文
cite.add / cite.byDoc  → 引用快照
index.rebuild          → { jobId } / 进度事件
shutdown               → 优雅退出
```

Rust → Node 的回调：

```json
{"type":"call","id":"d1","method":"decision.evaluate","params":{...}}
{"type":"reply","id":"d1","ok":true,"result":[{"candidate_id":"c1","p":0.72}]}
```

- 所有消息 UTF-8 JSON 一行一条；单条上限 8MB；超限拒绝并返回错误码。
- `stdout` 只走协议；日志走 `stderr`，由 Node 加 `[sagd]` 前缀。
- 父进程退出 / stdin EOF → `sagd` 自行退出；Node 侧 watchdog 防孤儿。
- 握手失败、schema 高于支持版本、二进制缺失 → Node 记一次 warning，走旧路径，不阻塞启动。

### 7.3 开关与设置

| 设置 | 默认 | 说明 |
|---|---|---|
| `knowledgeEngine` | `node` | `node`（现状）/ `rust`（sagd，缺失或失败自动回退 node） |
| `knowledgeRetrieval` | `hybrid` | `hybrid`（单轮）/ `sag2-local`（多跳）；仅 rust 内核生效 |
| `knowledgeSagShadow` | `false` | 双跑对比，不返回 Rust 结果 |
| `knowledgeDecisionProvider` | `heuristic-uncalibrated` | `heuristic-uncalibrated` / `heuristic`（校准实验） / `host`（Node 回调远程模型） / `divina`（本地 Divina，需校准产物） / `divina-uncalibrated`（本地 Divina 未校准测试） |
| `knowledgeDivinaUrl` | `http://127.0.0.1:8080/v1/systemone` | 本地 Divina Jev-compatible 服务地址；非本机地址必须 https |
| `knowledgeRemoteDecision` | `false` | 远程决策总开关；`host` 需要开启，`divina` 只访问本机所以不需要；开启时设置页显示发送内容与费用提示 |
| `knowledgeCascadeLow` / `High` | `0` / `0` | 级联区间；0/0 = 关闭 |
| `knowledgeDecisionBudget` | 32/2/2000ms | 决策数/跳数/超时 |

设置页在「数据」分区里新增「知识检索」卡片（下拉 + 开关，不新增页面），远程决策开关带确认框并写明“会把问题与候选片段发给外部模型”。

UI 只加一个「知识检索」分组（现有设置页内），不新增页面、不新增卡片体系；字段用行内输入/下拉，遵守 `DESIGN-SYSTEM` §2–§3。远程开关必须写清“会把问题与候选片段发给外部模型”。

### 7.4 回退矩阵

| 情况 | 行为 |
|---|---|
| 二进制缺失 / 无执行权限 | 走 Node 现状；设置页显示“Rust 引擎不可用” |
| 启动超时 / 握手失败 | 重试 1 次，再回退；60s 内不重复拉起 |
| 查询中超时 | 返回 best-so-far + `degraded=deadline` |
| 崩溃 | 重启最多 3 次/60s；仍失败则回退，保留 crash log |
| schema 版本过高 | 只读拒绝写；回退 Node；提示用户重建 |
| 远程决策失败 | 熔断 → heuristic；不使整个检索失败 |
| 切换后质量回退 | 设置切回 `hybrid`；旧 `kb.db.bak` 可恢复 |

---

## 8. 迁移阶段

| 阶段 | 工期 | 交付 | 退出闸门 | 回退 |
|---|---|---|---|---|
| **P0 基线** | 1–2 天 | 30–50 题本地评测集；`scripts/knowledge-sag2-eval.mjs`；Node 现状基线 | 指标可重复；负样本 100% `found:false` | 无代码变更 |
| **P1 Rust 骨架 + 索引对齐** | 3–5 天 | `rust/` workspace；`sagd hello/health`；FTS/向量/RRF；影子 `kb2.db`；tokenizer/chunker 兼容测试；构建脚本 | Go/No-Go 表（§1.4）全过；三平台至少跑通一个 | 删 `kb2.db`，零影响 |
| **P2 SAG2-local + 影子** | 4–6 天 | 多轮循环、扩展、多样性、trace、预算；Node `searchSag2` 适配；双跑日志 | 多跳 Recall@10 相对基线 +10%；单跳不回退 >2%；p50 ≤ 2× 或 ≤50ms；引用仍只来自候选 | 设置回 `hybrid` |
| **P3 决策 provider + 校准** | 3–5 天 | ✅ `host-callback`（Node 适配器 `decision.mjs` + Ark listwise 提示词）、mock provider、缓存、熔断、级联、校准产物 | 远程方案在本地校准集过 §6.3 门槛；否则保持 heuristic | 关远程开关 |
| **P4 切主路径** | 3–4 天 | Rust 接管 `kb.db` 写；新增 `index.ingest.*` RPC，Node ingest 改为 RPC 写库；Node 代理 `list/preview/cite/stats`；MCP 回归；备份/换名 | `npm test -- knowledge`、MCP 手工回归、删除/重导入/引用 stale 全过；Node 侧无直连 SQL | 换回 `kb.db.bak` + `hybrid` |
| **P5 打包/硬化** | 2–3 天 | ✅ `resources/bin` + `calibration` 进 `extraResources`；afterPack chmod + ad-hoc 签名；CI 可选构建；启动预热；影子日志 | 干净机器安装后能 spawn；无 Gatekeeper/杀软拦截；体积 ≤ 20MB/平台 | 移除 sidecar，回退 Node |
| **P6 可选：分块/摄入迁移** | 5–10 天 | Rust chunker + ingest 状态机；Wiki 页面统一索引 | 20 份真实材料分块一致；页面检索合并不回退 | 保留 Node ingest |

总计约 **16–25 人日**（1 人，含评测与打包），不含可选的 P6。建议拆成 6 个 PR，每个 PR 都能独立回退。

---

## 9. 评测：先量，再切

### 9.1 数据集

| 集 | 规模 | 内容 | 存放 |
|---|---|---|---|
| 本地检索集 | 30–50 题 | 单跳 / 多跳 / 负样本 / 中英混合；标注期望 `doc_id + page_no` 或 `chunk_id` | `docs/eval/knowledge-sag2.jsonl`（只放合成/脱敏样本） |
| 私有回归集 | 20–30 题 | 用户真实资料，留在 `userData`，不入库 | `userData/knowledge/eval/` |
| 决策校准集 | 200–500 对 | `(query, evidence, candidate, label)`；正例来自 gold span，负例来自同文档/跨文档 hard negative | `userData/knowledge/eval/decision.jsonl` |
| 公开基准 | 可选 | SAG-Benchmark 的 1,000 题子集；只做外部参照，不作为本地闸门 | `third-part/`（只读、不入库） |

负样本必须包含“库里完全没有答案”的问题；不能只拿相关问题测召回。

### 9.2 指标

| 类别 | 指标 | 门槛（建议，P0 后可调） |
|---|---|---|
| 召回 | Recall@5 / Recall@10 / MRR@10 | 多跳 R@10 相对基线 **+10%**；单跳不低于基线 −2% |
| 引用 | citation precision；引用只来自候选集 | 100% 候选内；precision 不低于基线 |
| 拒答 | 负样本 `found:false` | 100% |
| 延迟 | p50 / p95 | 本地 p95 ≤ 800ms；远程整查询 p95 ≤ 2.5s |
| 成本 | 每查询决策 token / 费用 | ≤ 当前 ask 生成成本的 10% |
| 决策 | Accuracy / AUC / ECE / Brier | AUC ≥ heuristic +5%；ECE ≤ 0.10；Brier ≤ 0.20 |
| 索引 | 建库时间、DB 体积、冷启动 | 20k chunk 建库 ≤ 2× Node；体积 ≤ 1.5× |
| 稳定 | 崩溃/超时/回退率 | 回退率 < 1%；无静默丢索引 |

### 9.3 评测方法

- 同一批题、同一份 `kb.db`、同一 embedding 开关，分别跑 `hybrid` / `sag2-local` / `sag2-remote`。
- 每个配置跑 3 次取中位数；先 warmup 再计时。
- 影子模式：真实查询双跑，只记录指标与 trace id，不改变用户看到的结果；至少覆盖 1 周或 200 次查询。
- 校准必须先 fit 后 test；禁止在全量数据上拟合再报告。
- 公开基准只做 sanity check：语料/语言/任务与个人知识库不同，**不能拿它的分数替代本地验收**。

---

## 10. 工程与打包

### 10.1 目录

```text
rust/
  Cargo.toml                 # workspace
  rust-toolchain.toml        # 固定版本
  crates/
    sag-core/                # tokenize / chunk / bm25 / rrf / loop / diversity
    sag-index/               # rusqlite schema / vector / citations
    sag-decision/            # trait / heuristic / host / calibration / cache
    sag-eval/                # 可选：CLI 评测
    sagd/                    # stdio server / config / health
  tests/                     # 兼容/集成 fixture
scripts/
  build-sagd.mjs             # cargo build --release → resources/bin/<os>-<arch>/
  knowledge-sag2-eval.mjs    # 基线/对比
electron/knowledge/
  rust-client.mjs            # spawn / RPC / 超时 / 重启 / 回退
  sag2.mjs                   # 策略选择 / 影子 / 归一化
resources/bin/
  darwin-arm64/sagd
  linux-x64/sagd
  win-x64/sagd.exe
```

- 依赖：`rusqlite`（`bundled`，确认 FTS5 编译选项）、`serde`/`serde_json`、`thiserror`、`tracing`；远程直连 feature 才引入 `reqwest`（rustls）。
- 不引入 `tantivy`：会带来第二套索引、第二套分词/BM25，和现有 `kb.db` 无法对齐；SQLite FTS5 已够用。
- 不引入 ANN/向量库：20k–100k chunk 先暴力 cosine；超过 10 万且 p95 不达标再评估 `sqlite-vec`/int8。
- 二进制：`lto=fat`、`strip=true`、`codegen-units=1`；目标 ≤ 15MB（不含 SQLite 数据）。

### 10.2 打包

- `package.json` 的 `extraResources` 增加 `resources/bin` → `bin`；sidecar 在 `process.resourcesPath/bin/...`，不在 asar 内。
- `scripts/after-pack.cjs` 增加：chmod +x；mac 有签名身份时对嵌套二进制 `codesign --force`；Windows 不改名、不套壳。
- `scripts/build-sagd.mjs` 支持 `--platform/--arch`，复制时统一命名；构建产物不入库，CI 生成。
- 安装包验证：干净机器/新用户目录启动 → 首次 `knowledge_search` → 确认 `sagd` 从 `Resources/bin` 启动；路径含空格/中文也要过。
- 版本：`sagd --version` 与 `package.json` 版本解耦；协议版本单独，Node 只做兼容检查。

### 10.3 CI 与测试

| 层 | 内容 |
|---|---|
| Rust 单测 | tokenizer/chunker 快照、BM25、RRF、扩展、多样性、预算、缓存、校准 |
| 兼容 | Node fixture ↔ Rust 输出逐项对比；同一 `kb.db` top30 Jaccard |
| 集成 | Node spawn `sagd`：ingest fixture → search → ask（mock LLM）→ 删除/重导入 |
| 故障 | 缺二进制、握手失败、查询中超时、kill -9、schema 过高、非法 JSON |
| 隐私 | 默认无出网；远程开关才发请求；密钥不进 argv/日志；`npm run verify:privacy` |
| 回归 | `npm test -- knowledge` 双跑 `KNOWLEDGE_ENGINE=node|rust`；MCP 工具手工回归 |
| 性能 | 20k/100k chunk 建库、p50/p95、内存、冷启动；结果写 `docs/eval/` 快照 |
| 打包 | mac arm64 优先；linux x64 / win x64 其次；安装后 smoke |

`tests/run.mjs` 的 `knowledge` 组增加 Rust 集成用例；Rust 未构建时明确 skip（不能假装通过）。

### 10.4 观测与安全

- `health` 暴露 `version/schema/fts5/chunks/vectors/uptime`；设置页只显示一句状态，不新增仪表盘。
- 每次查询一行结构化日志（stderr）：`trace_id/strategy/hops/decisions/accepted/latency/degraded`；默认不含正文。
- `sag_runs` 保留 7 天/1000 条；用户可清空；导出仅本地。
- sidecar 路径来自 `process.resourcesPath`，不接受用户可写路径；spawn 用参数数组，不拼 shell。
- DB 文件权限沿用 userData；打开时 `PRAGMA integrity_check`（可配置频率）；写前检查 schema 版本。
- 远程决策只允许 `https://` 或显式 `localhost`；错误信息脱敏；请求体不含整篇文档。

---

## 11. 风险与对策

| 风险 | 后果 | 对策 |
|---|---|---|
| Rust 构建链缺失 | 开发/CI 卡住 | 固定 toolchain；预编译产物；Node 路径始终可用；`build-sagd` 失败不阻塞前端 |
| sidecar 崩溃/孤儿 | 检索不可用或残留进程 | stdin EOF 退出；watchdog；3 次/60s 重启上限；回退 |
| schema/DB 损坏 | 丢索引 | 单写者；WAL；迁移幂等；备份；`integrity_check`；只重建不手改 |
| 分词/分块漂移 | 静默召回回退 | 版本号 + fixture 兼容 + 显式重建；不混用旧新索引 |
| FTS5 未编译进 bundled SQLite | 启动即失败 | CI 在所有目标跑 `CREATE VIRTUAL TABLE` smoke；必要时显式编译选项 |
| 查询扩展漂移 | 多跳变噪声 | 只从已接受证据取词；原查询高权重；`expansion=off` 消融；门槛不达标就不开 |
| 远程决策未校准 | 错杀好证据 | 校准产物 + ECE/Brier 闸门；默认 heuristic；熔断 |
| 外部模型不可用/涨价 | 延迟/成本失控 | 缓存、批量、预算、级联；provider 可替换；默认关闭 |
| 隐私争议 | 用户数据外发 | 默认不出网；显式开关；只发候选片段；Node 统一出口；审计日志 |
| 打包/签名失败 | 用户装完不能用 | afterPack chmod/签名；干净机测试；sidecar 可选回退 |
| 迁移范围膨胀 | 工期失控 | 明确 L0/L1/L2/L3；P6 可选；解析不重写 |
| 评测集太小/过拟合 | 数字好看但线上差 | 负样本 + 多跳 + 私有集 + 影子运行；校准集与测试集分离 |

---

## 12. 第一 PR 与后续拆分

**第一 PR（1–2 天，无用户可见变化）**

1. 建 `docs/eval/knowledge-sag2.jsonl` 的 10 题种子 + `scripts/knowledge-sag2-eval.mjs`（先跑 Node 现状）。
2. 建 `rust/` workspace、`sagd hello/health`、`sag-core` tokenizer/chunker 兼容测试。
3. `scripts/build-sagd.mjs` + CI job（fmt/clippy/test/build）。
4. 不接主进程、不改设置、不切默认。

**后续 PR**

- PR2：FTS/向量/RRF + 影子 `kb2.db` + 兼容报告。
- PR3：SAG2-local 循环 + 预算/trace + Node 适配（默认关闭）。
- PR4：host-callback + 校准 + 远程 provider（默认关闭）。
- PR5：切主路径 + 备份/回退 + MCP 回归。
- PR6：打包/签名/安装验证。
- PR7（可选）：chunker/ingest 迁移、Wiki 页面统一索引。

每个 PR 的验收都写进 PR 描述，并附 `docs/eval/` 的前后对比；不做“只有代码没有数字”的切换。

---

## 13. 待确认（需要产品/架构拍板）

1. **Rust 是否是硬要求？** 如果目标只是检索效果，Node SAG2-lite 也能做；Rust 的正当性是可测的性能、隔离与 CLI 复用。建议保留 §1.4 的 Go/No-Go。
2. **Wiki 页面是否进 v1 统一索引？** 建议 v2；v1 先只做资料侧，页面侧仍由 Notes 搜索，`knowledge_ask` 继续合并 `extra`。
3. **远程决策是否允许？** 允许哪些 provider、数据出境/保留策略、费用上限；不允许就只做 heuristic。
4. **发布平台优先级**：mac arm64 先，linux x64 / win x64 是否同一版必须带 sidecar？
5. **延迟/成本预算**：`knowledge_search` p95、`knowledge_ask` 增量、每查询决策费用上限。
6. **切换策略**：接受“影子 1 周 + 显式开关”还是要求灰度到具体用户/资料库？
7. **DB 迁移**：原地 schema v4 还是重建 `kb2.db` 后换名？建议后者（可回退、可校验），前者只作为 P6 的长期形态。

---

## 14. 参考

- SAG2 论文与仓库：见 [`ARCH-wiki-retrieval.md`](ARCH-wiki-retrieval.md) §8；公开基准只做外部参照，不进发布包。
- 第三方源码若克隆，放 `third-part/<repo>/`，只读、不入库，引用标 `仓库 @ commit`。
- SQLite FTS5 / BM25：<https://www.sqlite.org/fts5.html>
- `rusqlite`：<https://github.com/rusqlite/rusqlite>
- Microsoft-Decision-1.1 / JEV 的官方文档：以接入时的实际 API 合同为准；本文不接受未在本地复现的延迟、价格、校准结论。

## 15. 落地进度（2026-11-29 · 第一 / 第三 / 第四阶段）

数字与结论见 [`EVAL-sag2-rust.md`](EVAL-sag2-rust.md)，基线/影子/校准原始结果在 [`../eval/`](../eval/)。
P3 报告里最重要的是结论：**校准产物合格，但质量闸门未过，P4 未执行，默认仍是 `engine=node`。**

| 已落地 | 位置 |
|---|---|
| Rust workspace（`sag-core` / `sag-index` / `sag-decision` / `sagd`） | `rust/`（`cargo test --workspace`，含 Node↔Rust 兼容 fixture） |
| stdio JSON-RPC（不监听端口）+ 影子 `kb2.db` 重建 | `rust/crates/sagd/src/server.rs`、`rust/crates/sag-index/src/store.rs` |
| Node 门面开关 / 回退 / 影子运行 | `electron/knowledge/rust-client.mjs`、`electron/knowledge/sag2.mjs`、`electron/knowledge/index.mjs` |
| heuristic 决策 + 决策缓存 + trace / `sag_runs` | `rust/crates/sag-decision/`、`rust/crates/sag-index/src/cache.rs` |
| P3 · 2 参数 logistic 校准 + 校准 CLI + 产物闸门 | `rust/crates/sag-decision/src/calibration.rs`、`sagd --calibrate`、`resources/calibration/heuristic.json` |
| P3 · 难语料题集（`docs/arch` / 49 题 / 3 跳 / 负样本） | `docs/eval/knowledge-sag2-arch.jsonl`、`scripts/knowledge-sag2-eval.mjs` |
| P3 · 校准集生成（按 query 60/40） | `docs/eval/knowledge-sag2-calibration.jsonl`、`scripts/knowledge-sag2-calibration.mjs` |
| P3 · toolchain 定版 | `rust/rust-toolchain.toml`（1.99.1） |
| 构建与评测 | `scripts/build-sagd.mjs`、`scripts/knowledge-sag2-eval.mjs`、`scripts/knowledge-sag2-fixtures.mjs` |
| **P4 · 拒答闸门 + 稀有词召回 + 单意图快路径** | `rust/crates/sag-core/src/sag2.rs`（`answerability_of` / `rare_terms_for_query` / `pin_original_top`）、`rust/crates/sag-core/src/tokenize.rs`（`is_content_term`） |
| **P4 · 远程决策适配器（Node 侧）** | `electron/knowledge/decision.mjs`（`decision.evaluate` → Ark listwise，只发候选 id + 截断正文） |
| **Divina 决策模型适配** | `electron/knowledge/divina.mjs`（`decision.evaluate` → Jev `noul` 请求）、`electron/knowledge/index.mjs`（按 provider 分发回调）、`rust/crates/sag-decision/src/lib.rs`（`divina` / `divina-uncalibrated`）、`rust/crates/sagd/src/server.rs`（host 回调 + Platt 校准）、`scripts/knowledge-divina-calibration.mjs`、`resources/calibration/divina.json`、`tests/knowledge-divina.test.mjs` |
| **P4 · 熔断 + 级联** | `rust/crates/sag-decision/src/resilience.rs`；`sagd configure` 的 `cascadeLow/High`、`breaker` 快照 |
| **P4 · 设置页「知识检索」** | `electron/main.mjs` 设置项（`knowledgeEngine` / `Retrieval` / `DecisionProvider` / `RemoteDecision` / `SagShadow`）、`src/components/Settings.tsx` |
| **P4 · Wiki 统一索引（v5）** | `rust/crates/sag-index/src/schema.rs`（`source_type` / `source_id` + `migrate_source_columns`）、`store.rs`（`upsert_wiki_source` / `source_stats` / 迁移锁）、`sagd` 的 `index.wiki.{upsert,remove,stats}`、`electron/knowledge/{index,sag2}.mjs`、`plugins/cockpit-wiki/main.mjs`（保存即入队同步 + `wiki.searchUnified`） |
| **P4 · `wiki.ask` 走统一索引** | `electron/main.mjs` 三处页面候选改为 `wiki.searchUnified`（失败回退 Notes 本地搜索） |
| **P4 · 资料镜像（写路径）** | `sagd` 的 `index.doc.upsert` / `index.doc.remove`、`store.rs`（`upsert_document` / `upsert_doc_chunks` / `remove_document`）、`electron/knowledge/index.mjs`（摄入后 `mirrorDocument`，删除同步镜像）。Node 仍是唯一写者，Rust 只做镜像写；镜像失败不把摄入判成失败 |
| **P4 · 混合检索向量回填（v5）** | `store.rs`（`put_vectors` / `pending_vectors` / `vector_gap`、重建时把资料向量与 `embedding_model/space/dim` 一起搬）、`sagd` 的 `index.vectors.put` / `index.wiki.vectors`、`electron/knowledge/{index,sag2}.mjs`（重建后与页面同步后由 Node embedding 补写）；缺向量时 `search` 报 `vector-partial` |
| **P5 · 打包** | `package.json` `extraResources`（`resources/bin` → `bin`、`resources/calibration` → `calibration`）、`scripts/after-pack.cjs`（chmod + ad-hoc 签名）、`.github/workflows/build.yml`（可选 Rust 构建） |
| **P5 · 启动预热 + 影子日志** | `createKnowledge().warmUp()`、`electron/main.mjs` 启动后 1.5s 后台预热；`userData/knowledge/sag-shadow.jsonl` |
| **P4/P5 · 契约测试** | `tests/knowledge-sag2-decision.test.mjs`（决策 JSON 解析 / prompt 边界 / no-calibration / 级联回显 / breaker） |

**P4 复核（2026-11-29）**：补上查询级拒答闸门、稀有实词召回、单意图快路径与原 top1 钉回之后，
`rust-sag2` 在 49 题上四条闸门全过（多跳 +13.8% / 单跳 0 / 负样本 100% / p50 ~8ms）。
校准 provider 仍然不升质量，所以默认 provider 是 `heuristic-uncalibrated`，校准只服务远程 provider 的准入。

明确未做（本阶段不扩大范围）：
- ~~P4 资料镜像~~：摄入 / 删除已在 `kb.db` 写完后镜像到索引（`index.doc.*`），资料向量一起写；
  单写者仍是 Node（Rust 不做解析、不做 embedding、不写 `kb.db`）——这是方案 §4.3 的有意选择，不是遗漏。
- ~~Wiki 统一索引~~：v5 已把页面 / 资料写进同一份 SAG2 索引（`source_type = page/source/doc`），`wiki.ask` 与 `knowledge_ask` 的页面候选改走 `wiki.searchUnified`；失败回退 Notes 本地搜索。小库（4 篇页面）上 SAG2 反而更差，见 `docs/eval/README.md`。
- ~~向量回填~~：v5 起 Rust 搬资料向量、页面向量由 Node 补写，缺向量时明确报 `vector-partial`；真实 Ark embedding 的质量仍需带 key 实测。
- ~~`chunk_vocab` 词表~~：v5 起 `doc_freq` 优先走 `fts5vocab('row')` 的单行查询，不可用时自动回落 `COUNT(*) MATCH`；不再整表加载（整表加载反而慢一个量级）。
- ~~20k chunk 性能~~：合成 20k chunks 已实测（FTS 48.8ms / SAG2 50.8ms，RSS 29.4MB，索引 55.9MB；见 `docs/eval/sag2-scale-20k.json`）。
- 远程 provider 的真实厂商客户端（`host` 回调已接，但 `remote` 直连仍是空实现）；Divina 走本地 HTTP 服务（需另行启动 `python -m divina serve`，不随应用打包模型权重）。
- Divina v3 校准（2026-12-15 本地实测 444 对）：验证集 ECE 0.0087 / Brier 0.1235 / AUC 0.6099，Platt `a=0.1789 b=-1.7155`、τ=0.1316，过 ECE/Brier 闸门但排序能力弱（接近常量概率），默认 provider 仍是 heuristic-uncalibrated。

默认仍是 `engine=node` / `strategy=hybrid` / `shadow=false` / `provider=heuristic-uncalibrated`；
设置页切到 `rust` + `sag2-local` 即启用 P4 的检索内核。
