> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：SAG2 Rust 第一阶段的基线、影子对比、切主路径建议与未做完项

# SAG2 Rust 第一阶段报告

> 方案：[`ARCH-sag2-rust.md`](ARCH-sag2-rust.md)；评测口径：[`ARCH-wiki-retrieval.md`](ARCH-wiki-retrieval.md) §5、[`../eval/README.md`](../eval/README.md)。
> 本报告的数字全部来自 `scripts/knowledge-sag2-eval.mjs` 的落盘结果（`docs/eval/sag2-rust-results*.json`），不手改。
> 环境：macOS arm64 · Node 25.6.1（`node:sqlite` FTS5）· Rust 1.99.1 · 语料与题集都在仓库里，可复跑。

## 1. 做了什么（对照方案的阶段）

| 方案阶段 | 本次落地 | 状态 |
|---|---|---|
| P0 基线 | 34 题固定题集 + 评测脚本 + Node 基线数字 | 完成（§2） |
| P1 骨架 + 索引对齐 | `rust/` workspace、`sagd` stdio 协议、影子 `kb2.db`、分词/分块兼容测试、构建脚本 | 完成（§3，Go/No-Go §3.3） |
| P2 SAG2-local + 影子 | 多轮循环、查询扩展、多样性、预算/trace、Node `searchSag2`、影子对比 | 代码完成；**质量闸门未过**（§4、§5） |
| P3 决策 provider + 校准 | heuristic 完成；host 回调与 `remote` 预留接口，默认关闭；缓存落地；**没有校准产物** | 部分完成（§6） |
| P4 切主路径 | 未做：Rust 仍只写 `kb2.db`，`kb.db` 写者仍是 Node | 未开始 |
| P5 打包/硬化 | 只做了 `scripts/build-sagd.mjs`；`extraResources` / afterPack 签名未接 | 未开始 |

## 2. 基线（Node 现状，2026-11-29）

语料：`resources/wiki/*.md`（17 篇 / 94 697 bytes / 158 chunks / `kb.db` 671 744 bytes / 建库 25 ms）。
题集：34 题（单跳 15 · 多跳 11 · 中英混合 2 · 负样本 6）。

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 负样本通过 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.9107 | 0.9464 | 0.8417 | 0.8636 | 0.3333 | 0.36 ms | 0.47 ms |
| `node-hybrid-sim`（伪向量，仅路径对照） | 0.8036 | 0.8214 | 0.6878 | 0.8182 | 0 | 0.80 ms | 0.96 ms |

规模语料 `docs/arch/ARCH-*.md`（34 篇 / 641 731 bytes / 900 chunks / `kb.db` 3 719 168 bytes / 建库 109 ms，只测延迟与体积）：
`node-fts` p50 0.69 ms / p95 1.12 ms。

两个必须写下来的基线事实：

1. **现有 Node 路径没有「无依据就拒答」的能力**：6 个负样本里 4 个仍返回 top-k
   （`Kubernetes …`、`世界杯冠军`、`rustfmt max_width`、`React Server Components …`），
   因为 FTS5 的 `OR` 没有分数下限，停用词/常见词就能凑出命中。负样本通过率 = 1/3。
2. 多跳题（两段分散证据）R@10 = 0.8636，单轮检索拿不齐第二段——与方案 §1.2 的判断一致。

> `node-hybrid-sim` 的向量是**离线确定性伪向量**（hashed bigram，dim 256），只用于在没有 Ark key 的环境里跑通
> 「FTS + 向量 + RRF」这条路，不是语义 embedding，不能当混合检索的质量结论。默认 `embed=false`，生产基线就是 `node-fts`。

## 3. Rust sidecar（`sagd`）

### 3.1 形态

- `rust/` workspace：`sag-core`（分词 / 分块 / RRF / 扩展 / 多样性 / 决策循环）、`sag-index`（rusqlite bundled + FTS5、
  `kb2.db` 重建、向量暴力检索、决策缓存 / `sag_runs`）、`sag-decision`（heuristic + 失败回落）、`sagd`（stdio 服务端）。
- 协议：一行一条 UTF-8 JSON，`hello / health / configure / index.open / index.rebuild / search.query / shutdown`；
  单条上限 8 MB，stdout 只走协议，日志走 stderr。**不监听端口、不常驻**，stdin EOF 即退出。
- 索引：从 Node 的 `kb.db` 读 `documents / chunks / citations`（正文原样搬），用 Rust 分词重建 `chunk_fts`，
  校验 `embedding_dim` 后复制 `chunk_vec`，`VACUUM` + checkpoint + `integrity_check` 后原子落 `kb2.db`。
- 单写者：v1 里 Node 仍是 `kb.db` 唯一写者；Rust 只读 `kb.db`、写 `kb2.db`。删 `kb2.db` 随时可重建。

### 3.2 兼容性（Node 是口径）

`scripts/knowledge-sag2-fixtures.mjs` 从 Node 实现生成 fixture 存进 `rust/fixtures/`，`cargo test` 逐项比对：

| 项 | 结果 |
|---|---|
| 分词（含大小写、emoji、astral、maxTokens、查询去重） | 逐项一致（`tokenizer.json`） |
| 分块（`page_no / heading / char_start / char_end`、窗口切分、CRLF、空字节） | 逐项一致（`chunker.json`） |
| 同一份 chunk 文本上 Node vs Rust FTS top30 | 34 题 **Jaccard = 1.0000**（门槛 0.95） |

`char_start/char_end` 按 UTF-16 code unit 复刻（不是字节、也不是 char），引用定位才和 Node 对得上。

### 3.3 Go/No-Go（方案 §1.4）

| 判据 | 门槛 | 实测 | 结论 |
|---|---|---|---|
| Rust FTS 与 Node FTS top30 Jaccard | ≥ 0.95 | 1.0000（34 题） | 通过 |
| 查询 p50（20k chunk） | ≤ Node 0.5× 或 ≤ 50 ms | 900 chunks：0.74 ms vs Node 0.69 ms（1.07×，但远低于 50 ms）；**20k 未实测** | 部分通过 |
| 冷启动 + 打开 DB | ≤ 150 ms | 8 ms（多次测量 8–40 ms，均远低于门槛） | 通过 |
| 常驻内存 | ≤ 40 MB（20k chunk，不含向量） | 7.8 MB（158 chunks）/ 15.5 MB（900 chunks） | 通过（小语料） |
| 打包增量 | ≤ 20 MB/平台 | 单文件 2.36 MB（strip + LTO） | 通过 |

索引体积（同口径，含伪向量，Node `kb.db` vs Rust `kb2.db`）：158 chunks 671 744 → 692 224（1.03×）；
900 chunks 3 719 168 → 3 731 456（1.003×）。建库时间：wiki 25 → 21 ms（0.84×）；arch 109 → 121 ms（1.11×）。

## 4. SAG2-local 与影子对比

### 4.1 质量（wiki 语料，34 题）

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 负样本通过 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（默认） | 0.9107 | 0.9464 | 0.8417 | 0.8636 | 0.3333 | 0.36 ms | 0.47 ms |
| `rust-fts`（sidecar 单轮） | 0.9107 | 0.9464 | 0.8417 | 0.8636 | 0.3333 | 0.44 ms | 0.54 ms |
| `rust-sag2`（heuristic，τ=0.5） | 0.8036 | 0.8929 | 0.7116 | **0.9091** | **0.5** | 2.96 ms | 4.67 ms |

读法：

- `rust-fts` 与 `node-fts` **逐题同结果**（Jaccard 1.0）——sidecar 的索引与单轮检索是可对齐的。
- `rust-sag2` 的多跳 R@10 从 0.8636 提到 0.9091（相对 +5.3%），负样本从 0.33 提到 0.50；
  但单跳/整体回退（R@10 −5.7%），MRR 掉 13 个点，p50 是基线的 8.2×。
  原因：语料小（158 chunks），基线 top-8 本来就基本覆盖 gold；SAG2 只有在「拒绝掉弱候选、把第二跳证据换进来」时才有增益，
  而 heuristic τ=0.5 拒绝得不够准（负样本仍只过一半），反而挤掉了个别正确命中。
- τ 敏感性（同一批题，仅改阈值）：

  | τ | R@10 | MRR@10 | 多跳 R@10 | 负样本通过 | p50 |
  |---:|---:|---:|---:|---:|---:|
  | 0.4 | 0.8214 | 0.6878 | 0.8182 | 0 | 4.73 ms |
  | 0.5 | 0.8929 | 0.7116 | 0.9091 | 0.5 | 2.80 ms |
  | 0.6 | 0.8393 | 0.7236 | 0.7727 | 1.0 | 1.64 ms |
  | 0.7 | 0.6429 | 0.6488 | 0.3636 | 1.0 | 0.84 ms |

  没有一个阈值同时满足「召回不低于基线」与「负样本 100%」——这正是方案 §6.4 要求先做校准的原因，不能靠手调 τ 过关。

### 4.2 影子运行（同批查询双跑）

| 指标 | 值 |
|---|---:|
| top-8 命中 Jaccard（Node vs Rust） | 0.4754 |
| 平均仅 Node 命中 | 3.00 条 |
| 平均仅 Rust 命中 | 2.18 条 |
| p50 | Node 0.36 ms → Rust 2.96 ms（×8.22） |
| 负样本通过 | Node 0.33 → Rust 0.50 |
| R@10 | Node 0.9464 → Rust 0.8929 |

两条路在**排序上差别很大**（Jaccard 0.48），说明「决策 + 扩展」确实改变了候选集，不是只换了实现；
但改变的方向目前不是净收益。真机影子模式（`knowledgeSag2Shadow`）已在 Node 门面落地：只记录指标与 chunk id、
不记录问题正文，默认关闭。

## 5. 切主路径建议

**不建议现在切主路径。** 具体：

1. **保持默认 `engine=node` / `strategy=hybrid` / `shadow=false`**（本次代码的默认值就是这个，零回归）。
2. Rust sidecar 可以进入 **P3 校准**：先做 200–500 对 `(query, evidence, candidate, label)` 校准集，
   把 heuristic 的 `p` 从「手工权重」换成 2 参数 logistic，再按 query 分组 60/40 切分拟合/验证；
   目标 ECE ≤ 0.10、Brier ≤ 0.20，然后才有资格谈「换主路径」。
3. 评测语料要先变难：现在 wiki 语料只有 158 chunks、基线 R@10 已 0.95，天花板太低；
   下一轮应在 `docs/arch`（900 chunks）或真实私有集上标注 30–50 题，并补 3 跳题。
4. 只有在「多跳 R@10 相对 +10%、单跳不回退 >2%、负样本 100%、p50 ≤ 2× 基线」同时成立时才切；
   切之前按方案 §4.3 做备份换名 + 回退演练（`kb2.db` → `kb.db`，失败换回并保留日志）。

结构性结论可以现在就下：**sidecar 形态是可行的**——崩溃隔离、无端口、无 Electron ABI、2.36 MB 单文件、
8 ms 冷启动、RSS < 16 MB、索引与 Node 逐字节对齐。问题只在「SAG2 的决策质量」，不在 Rust。

## 6. 没做完的部分与原因

| 项 | 状态 | 原因 / 下一步 |
|---|---|---|
| 远程决策 provider（JEV / Decision-1.1 / Ark listwise） | 只有接口 | 方案要求先用本地校准集过闸门；`configure` 不显式 `allowRemote=true` 直接拒绝，`provider=remote` 返回 `decision-error` 后回落 heuristic |
| 校准产物（`calibration/<provider>.json`） | 未做 | 缺标注数据（200–500 对）；没有校准产物时不允许启用远程 provider |
| 20k chunk 性能 | 未实测 | 仓库内最大语料 900 chunks；建 20k 语料需要合成/真实大库，留到 P3 |
| 真实 Ark embedding 质量 | 未测 | 环境无 Ark key；本次向量路径用离线伪向量打通，生产默认 `embed=false` |
| P4 切主路径（Rust 写 `kb.db`、`index.ingest.*`、`doc.*` 代理） | 未开始 | 质量闸门未过，切了只会放大回退 |
| P5 打包（`extraResources`、afterPack chmod/签名、CI 矩阵） | 部分 | 只有 `scripts/build-sagd.mjs`；未改 `package.json`/`after-pack.cjs`，未做干净机验证 |
| Rust toolchain 固定版本 | 未固定 | 本机只有 `stable` 通道；写了 `rust-version` 下限但没有 `rust-toolchain.toml`，CI 时需要定版 |
| 设置页「知识检索」分组 | 未做 | 方案 §7.3 的开关已落到代码（`createKnowledge({ engine, sag })` + env），UI 属下一步；远程开关上线前必须写清「会把问题与候选片段发给外部模型」 |
| `chunk_vocab` / `fts5vocab` 词表 | 未用 | v1 用 `COUNT(*) … MATCH` 直接算 df（每查询 ≤ 8 个扩展词），避免依赖特定 SQLite 构建 |
| `DecisionModel: Send + Sync` | 已放宽 | 检索循环是单线程，host 回调要在同一循环里读写 stdio；加线程约束只能 `unsafe impl`，见 `sag-core/src/lib.rs` 注释 |

验证命令（本次全绿）：

```bash
npm run typecheck
npm test                      # 25 个测试文件；含 tests/knowledge-sag2.test.mjs
npm run verify:plugins
npm run verify:design
cd rust && cargo test --workspace   # 32 个用例（含 Node↔Rust fixture 对比）
```

`npm run verify:privacy` 仍报 15 条失败，全部是本次改动之前就在主分支上的
`docs/prototype/*.html` 与 `docs/assets/pptx/*/metrics.json`（本机路径字样）；本次新增的评测 JSON 已做路径脱敏
（`<repo>` / `<tmp>` / `~`），不命中该项。
