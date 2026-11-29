> 层：架构 · 状态：部分落地 · 核对：2026-11-29 · 覆盖：SAG2 Rust 检索的固定语料、题集、校准集、指标口径与基线数字

# 检索评测：SAG2 Rust（P3）

> 口径来源见 [`../arch/ARCH-sag2-rust.md`](../arch/ARCH-sag2-rust.md) §9 与 [`../arch/ARCH-wiki-retrieval.md`](../arch/ARCH-wiki-retrieval.md) §5。
> 这里只放**可复跑的题库、校准集与结果**；结论与切主路径建议在 [`../arch/EVAL-sag2-rust.md`](../arch/EVAL-sag2-rust.md)。

---

## 1. 文件

| 文件 | 内容 |
|---|---|
| `knowledge-sag2-arch.jsonl` | **P3 主题集**：49 题（单跳 16 / 两跳 11 / 3 跳 8 / 中英混合 6 / 负样本 8），语料 `docs/arch` |
| `knowledge-sag2.jsonl` | P0 题集：34 题，语料 `resources/wiki`（158 chunks，天花板太低，保留作对照） |
| `knowledge-sag2-calibration.jsonl` | 决策校准集：444 对 `(query, evidence, candidate, label)` |
| `sag2-rust-p3.json` | **P3 最终结果**：904 chunks 上 `node-fts` / `rust-fts` / `rust-sag2` / `rust-sag2-cal` + 闸门 + τ 敏感性 |
| `sag2-rust-baseline-wiki.json` | P0 Node 基线（wiki 语料，带质量指标） |
| `sag2-rust-baseline-arch.json` | P1 规模语料基线（只测延迟/体积） |
| `sag2-rust-results.json` | P2 结果（wiki 34 题：Node + Rust sidecar + 影子） |
| `sag2-rust-results-arch.json` | P2 规模语料（arch，900 chunks）延迟/体积对照 |
| `../../resources/calibration/heuristic.json` | 校准产物（随包一份；运行时读 `userData/knowledge/calibration/`） |

原始结果由脚本生成，不要手改数字：

```bash
# P3 主对比（904 chunks / 49 题，含闸门与 τ 前沿）
node scripts/knowledge-sag2-eval.mjs --corpus arch \
  --queries docs/eval/knowledge-sag2-arch.jsonl \
  --configs node-fts,rust-fts,rust-sag2,rust-sag2-cal \
  --tau-sweep 0.10,0.15,0.20,0.25,0.30,0.40,0.50 \
  --out docs/eval/sag2-rust-p3.json

# 校准集 + 产物（需要先 node scripts/build-sagd.mjs）
node scripts/knowledge-sag2-calibration.mjs
node scripts/knowledge-sag2-calibration.mjs --check   # 校验未漂移 + 闸门

# P0 对照（wiki 34 题）
node scripts/knowledge-sag2-eval.mjs --configs node-fts,node-hybrid-sim \
  --out docs/eval/sag2-rust-baseline-wiki.json
```

## 2. 语料

- **P3 主语料**：`docs/arch/ARCH-*.md`（34 篇，649 957 bytes，904 chunks）。题集 gold 覆盖 34 篇文档中的
  18 篇；3 跳题刻意跨章节。它比 wiki 语料大一档，基线 R@10 从 0.9464 降到 0.7358。
- **P0 对照语料**：`resources/wiki/*.md`（17 篇产品 Wiki 原文，95 KB，158 chunks）。
- 私有真实资料不放进仓库：按方案 §9.1 留在 `userData/knowledge/eval/`，用同一脚本的
  `--corpus <dir> --queries <file>` 跑。

## 3. 判据

| 指标 | 定义 |
|---|---|
| Recall@5 / @10 | top-k 命中里覆盖了多少 gold 锚句（锚句覆盖数 / gold 数，按题平均） |
| MRR@10 | 第一个覆盖任一 gold 锚句的命中排名取倒数 |
| 多跳 R@10 | `multi` + `hop3` 合并平均；3 跳单列 |
| 负样本 | top-k 为空才算通过（现有 Node FTS 没有分数下限，词面重叠就会给结果） |
| 延迟 | 每题跑 3 次取中位数；先 warmup 3 题；p50 / p95 按题统计 |
| 索引体积 | `PRAGMA wal_checkpoint(TRUNCATE)` 后的 `kb.db` 字节数 |
| 切换闸门 | 多跳 R@10 相对 +10% · 单跳不回退 >2% · 负样本 100% · p50 ≤ 2× 基线，四条同时成立 |

`node-hybrid-sim` 的向量是**离线确定性伪向量**（hashed bigram，dim 256），只用于在没有 Ark key 的环境里
跑通「FTS + 向量 + RRF」代码路径，**不是语义 embedding，它的分数不代表混合检索质量**。
默认 `embed=false` 时生产基线就是 `node-fts`；P3 的 SAG2 对比也全部是 `embed=false`。

## 4. 基线（P3 · 2026-11-29）

904 chunks / 索引 2 785 280 bytes / 建库 53 ms / `sagd` 冷启动 4 ms / RSS 14.3 MB：

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 3 跳 R@10 | 负样本 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.6667 | 0.7358 | 0.6602 | 0.5877 | 0.3333 | 0 | 0.40 ms | 0.55 ms |
| `rust-fts` | 0.6667 | 0.7358 | 0.6602 | 0.5877 | 0.3333 | 0 | 0.43 ms | 0.56 ms |
| `rust-sag2`（未校准） | 0.6748 | 0.7317 | 0.6602 | 0.5789 | 0.375 | 0.125 | 1.46 ms | 1.87 ms |
| `rust-sag2-cal`（校准） | 0.6789 | 0.7114 | 0.6622 | 0.5351 | 0.3333 | 0.25 | 1.36 ms | 1.87 ms |

校准产物（验证集 171 对）：ECE 0.0245 / Brier 0.1192 / AUC 0.7167 / τ 0.1497。
**闸门未过**：只有单跳不回退通过；多跳 −8.9%、负样本 25%、p50 ×3.40。τ 前沿见 `sag2-rust-p3.json` 的 `meta.tauSweep`。

已知短板（与方案 §1.2 对得上）：

- 负样本：现有两条路径都没有稳定的「无依据就 `found:false`」；校准后也只挡 2/8。
- 3 跳：基线平均只把 1/3 条 gold 放进 top-8；SAG2 的扩展能多找一条，但被第一跳的窗口挤掉。
- 延迟：0.40 ms 的基线让「≤2×」几乎不可达；方案 §1.4 的宽口径是「≤ 50 ms」，两者需要产品先拍板用哪个。

单个题目的命中、延迟与 top chunk id 在 JSON 的 `configs.<name>.perQuery` 里。
