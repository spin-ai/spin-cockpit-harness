> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：SAG2 Rust 检索的固定语料、题集、指标口径与基线数字

# 检索评测：SAG2 Rust 第一阶段

> 口径来源见 [`../arch/ARCH-sag2-rust.md`](../arch/ARCH-sag2-rust.md) §9 与 [`../arch/ARCH-wiki-retrieval.md`](../arch/ARCH-wiki-retrieval.md) §5。
> 这里只放**可复跑的题库与结果**；结论与切主路径建议在 [`../arch/EVAL-sag2-rust.md`](../arch/EVAL-sag2-rust.md)。

---

## 1. 文件

| 文件 | 内容 |
|---|---|
| `knowledge-sag2.jsonl` | 34 题固定题集：单跳 15 / 多跳 11 / 中英混合 2 / 负样本 6。gold 用**原文唯一锚句**标注，不写死 `chunk_id` |
| `sag2-rust-baseline-wiki.json` | Node 基线（`resources/wiki` 语料，带质量指标） |
| `sag2-rust-baseline-arch.json` | Node 基线（`docs/arch/ARCH-*.md` 规模语料，只测延迟/体积） |
| `sag2-rust-results.json` | 第一阶段最终结果（wiki 语料：Node 基线 + Rust sidecar + 影子对比） |
| `sag2-rust-results-arch.json` | 规模语料（`docs/arch`，900 chunks）的延迟/体积对照 |

原始结果由脚本生成，不要手改数字：

```bash
node scripts/knowledge-sag2-eval.mjs --configs node-fts,node-hybrid-sim \
  --out docs/eval/sag2-rust-baseline-wiki.json
node scripts/knowledge-sag2-eval.mjs --corpus arch --queries none \
  --configs node-fts,node-hybrid-sim --out docs/eval/sag2-rust-baseline-arch.json
```

## 2. 语料

- **质量语料**：`resources/wiki/*.md`（17 篇产品 Wiki 原文，95 KB，仓库存量内容，不改写、不裁剪）。
  它同时也是 `npm run wiki:publish` 的发布源，所以题集与语料都在同一棵树里，可复现。
- **规模语料**：`docs/arch/ARCH-*.md`（34 篇，642 KB，900 chunks）。只用来量延迟、索引体积与建库时间，
  不参与质量判定（题集 gold 只覆盖 wiki 语料）。
- 私有真实资料不放进仓库：按方案 §9.1 留在 `userData/knowledge/eval/`，用同一脚本的 `--corpus <dir> --queries <file>` 跑。

## 3. 判据

| 指标 | 定义 |
|---|---|
| Recall@5 / @10 | top-k 命中里覆盖了多少 gold 锚句（锚句覆盖数 / gold 数，按题平均） |
| MRR@10 | 第一个覆盖任一 gold 锚句的命中排名取倒数 |
| 负样本 | top-k 为空才算通过（现有 Node FTS 没有分数下限，词面重叠就会给结果） |
| 延迟 | 每题跑 3 次取中位数；先 warmup 3 题；p50 / p95 按题统计 |
| 索引体积 | `PRAGMA wal_checkpoint(TRUNCATE)` 后的 `kb.db` 字节数 |

`node-hybrid-sim` 的向量是**离线确定性伪向量**（hashed bigram，dim 256），只用于在没有 Ark key 的环境里
跑通「FTS + 向量 + RRF」代码路径，**不是语义 embedding，它的分数不代表混合检索质量**。
默认 `embed=false` 时生产基线就是 `node-fts`。

## 4. 基线（2026-11-29 · Node 现状）

质量语料（158 chunks / 索引 671 744 bytes / 建库 25 ms）：

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 负样本通过 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.9107 | 0.9464 | 0.8417 | 0.8636 | 0.3333 | 0.36 ms | 0.47 ms |
| `node-hybrid-sim`（伪向量，仅路径对照） | 0.8036 | 0.8214 | 0.6878 | 0.8182 | 0 | 0.80 ms | 0.96 ms |

规模语料（900 chunks / 索引 3 719 168 bytes / 建库 109 ms）：

| 配置 | p50 | p95 |
|---|---:|---:|
| `node-fts` | 0.69 ms | 1.12 ms |
| `node-hybrid-sim` | 2.90 ms | 3.45 ms |

已知短板（与方案 §1.2 对得上）：

- 6 个负样本里有 4 个仍返回结果（`How to deploy a Kubernetes GPU inference cluster`、`2025 年世界杯冠军是哪个队`、
  `rustfmt max_width config`、`React Server Components streaming internals`）：FTS5 的 `OR` + 无分数下限，
  停用词/常见词就能凑出命中，**当前 Node 路径没有「无依据就 `found:false`」的能力**。
- 多跳题（需要两段分散证据）R@10 = 0.8636：单轮检索拿不齐第二段证据。

单个题目的命中、延迟与 top chunk id 在 JSON 的 `configs.<name>.perQuery` 里。
