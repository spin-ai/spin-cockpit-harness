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
| `wiki-pages/` | **Wiki 页面语料**：4 篇小页面（发布闸门 / 回滚 / 值班 / 成本），用于验证「页面进统一索引」的检索；不是文档，不要求状态头 |
| `knowledge-sag2-wiki.jsonl` | Wiki 页面题集：8 题（单跳 3 / 两跳 2 / 3 跳 1 / 负样本 2） |
| `sag2-rust-p4-wiki.json` | Wiki 页面语料上的 `node-fts` vs `rust-sag2` 结果（v5 统一索引落地后实测） |
| `sag2-rust-p3.json` | P3 首轮结果（v2）：904 chunks 上四条路径 + 闸门 + τ 敏感性（历史） |
| `sag2-rust-p3-v3.json` | **2026-11-29 复核（v3）**：同语料/同题集；`rust-sag2` 四条闸门全过，校准 provider 仍为实验 |
| `sag2-scale-20k.json` | **20k chunk 规模基准**（合成语料，无向量）：Node FTS 45.6ms / Rust hybrid 48.8ms / SAG2 50.8ms，索引 55.9MB |
| `sag2-scale-20k-vec.json` | **20k chunk + 256 维伪向量**：Node hybrid 280.5ms / Rust hybrid 80.1ms / SAG2 82.1ms，索引 83.2MB |
| `sag2-scale-100k.json` | **100k chunk（无向量）**：Node FTS 221ms / Rust hybrid 227ms / SAG2 235ms，索引 281MB，RSS 93MB |
| `sag2-scale-100k-vec.json` | **100k + 256 维伪向量**：Node hybrid 1.78s / Rust hybrid 388ms / SAG2 396ms，索引 416MB |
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
  --out docs/eval/sag2-rust-p3-v3.json

# 校准集 + 产物（需要先 node scripts/build-sagd.mjs）
node scripts/knowledge-sag2-calibration.mjs
node scripts/knowledge-sag2-calibration.mjs --check   # 校验未漂移 + 闸门

# P0 对照（wiki 34 题）
node scripts/knowledge-sag2-eval.mjs --configs node-fts,node-hybrid-sim \
  --out docs/eval/sag2-rust-baseline-wiki.json
```

## 2. 语料

- **P3 主语料**：`docs/arch/ARCH-*.md`（34 篇，654 870 bytes，908 chunks）。题集 gold 覆盖 34 篇文档中的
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
| 切换闸门 | 多跳 R@10 相对 +10% · 单跳不回退 >2% · 负样本 100% · p50 ≤ 2× 基线或绝对值 ≤ 50 ms，四条同时成立 |

`node-hybrid-sim` 的向量是**离线确定性伪向量**（hashed bigram，dim 256），只用于在没有 Ark key 的环境里
跑通「FTS + 向量 + RRF」代码路径，**不是语义 embedding，它的分数不代表混合检索质量**。
默认 `embed=false` 时生产基线就是 `node-fts`；P3 的 SAG2 对比也全部是 `embed=false`。

## 4. 复核（v3 · 2026-11-29）

908 chunks / 索引 2 809 856 bytes / 建库 ~320 ms：

| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 3 跳 R@10 | 负样本 | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `node-fts`（生产默认） | 0.6911 | 0.7276 | 0.6715 | 0.5702 | 0.2917 | 0 | 1.99 ms | 3.16 ms |
| `rust-fts` | 0.6911 | 0.7276 | 0.6715 | 0.5702 | 0.2917 | 0 | 5.16 ms | 7.79 ms |
| **`rust-sag2`（未校准，默认）** | **0.7236** | **0.7642** | **0.6746** | **0.6491** | **0.5417** | **1** | **6.99 ms** | 24.97 ms |
| `rust-sag2-cal`（校准，实验） | 0.6992 | 0.7520 | 0.6467 | 0.6228 | 0.4167 | 1 | 7.79 ms | 27.94 ms |

`rust-sag2` 对 `node-fts` 的四条闸门：多跳 **+13.8%**（复跑区间 +13.8% ~ +19.3%）✅ / 单跳 0.0% ✅ / 负样本 **100%** ✅ / p50 **6.99 ms（绝对 ≤50ms）** ✅。

**Wiki 页面语料（v5 统一索引）** 另一组结果：`node-fts` R@10 0.9444 / 多跳 0.8889 / 负样本 100%，
`rust-sag2` R@10 0.75 / 多跳 0.5 / 负样本 100%。**小库上 SAG2 明显更差**（4 篇页面、4 个 chunk，
第二跳候选只有 2 个，扩展空间不足）；这组数字只说明「页面能进同一索引并被检索」，不作为切换依据。
校准产物 v3：ECE 0.0329 / Brier 0.1163 / AUC 0.7456 / τ 0.1225；概率校准过闸门，但检索质量不升反降，
所以默认 provider 为 `heuristic-uncalibrated`，校准只用于远程 provider 的准入与实验。

**语料规模灰度（2026-11-30，本机 linux-x64 / 907 chunks）**：34 篇 ingest 314 ms（含 Rust 重建），
首次查询 344 ms（含 sidecar 冷启动 + 索引对齐），稳态 p50 5 ms / p95 7 ms（907 chunks 时），`kb2.db` 2.57 MB。

## 5. 规模基准（20k chunks · 合成语料）

脚本：`node scripts/sag2-scale-bench.mjs --chunks 20000 [--vectors]`；只测延迟/体积/内存，语料是合成的，**不代表检索质量**。

| 配置 | p50 | p95 | 说明 |
|---|---:|---:|---|
| Node FTS（无向量） | 45.6 ms | 53.2 ms | 20k chunks / 57.3MB kb.db |
| Rust hybrid（无向量） | 48.8 ms | 57.8 ms | 20k chunks / 55.9MB 索引 / RSS 29.4MB |
| Rust SAG2（无向量） | 50.8 ms | 64.0 ms | 多跳 + 决策，仍接近 50ms 目标 |
| Node hybrid（256 维伪向量） | 280.5 ms | 334.8 ms | JS 暴力 cosine |
| Rust hybrid（256 维伪向量） | 80.1 ms | 95.5 ms | Rust 暴力 cosine，约 Node 的 1/3.5 |
| Rust SAG2（256 维伪向量） | 82.1 ms | 101.1 ms | 多跳 + 向量 |

100k 继续放大（reps=2，仅 8–12 题，数字偏保守）：

| 配置 | p50 | p95 | 索引 / 备注 |
|---|---:|---:|---|
| Node FTS（无向量） | 221 ms | 245 ms | 100k chunks / kb.db 280MB |
| Rust hybrid（无向量） | 227 ms | 259 ms | 索引 281MB / RSS 93MB / 重建 46.6s |
| Rust SAG2（无向量） | 235 ms | 261 ms | 重建后仍接近线性 |
| Node hybrid（256 维伪向量） | 1778 ms | 1946 ms | JS 暴力 cosine |
| Rust hybrid（256 维伪向量） | 388 ms | 501 ms | Rust 暴力 cosine |
| Rust SAG2（256 维伪向量） | 396 ms | 422 ms | 重建 89.7s / 索引 416MB |

结论：**到 10 万 chunk 仍不需要 ANN/int8**：Rust 向量路径 p95 ~500ms，低于方案 §9.2 的 800ms；
Node 的 JS cosine 到 10 万已经 1.8s，真正需要 ANN 的是「继续用 Node」这条路，而不是 Rust。
超过 10 万或 p95 超过 800ms 再评估 `sqlite-vec` / int8 / 分层索引。向量是 hashed-bigram 伪向量，
真实 Ark embedding 的质量仍需带 key 实测。

重建耗时两个数字（46.6s / 89.7s）已去掉 `VACUUM`：10 万 chunk 上 VACUUM 会占掉大部分时间，
而它只服务「报告体积」，不值得阻塞整次重建。

**历史（v2）**：`rust-sag2` 0.7317 / 多跳 −1.5% / 负样本 12.5%；校准 0.7114 / 多跳 −8.9% / 负样本 25%。
v2 的结论是“不切主路径”；v3 只在未校准路径上过了闸门，P4 仍未执行。

单个题目的命中、延迟与 top chunk id 在 JSON 的 `configs.<name>.perQuery` 里。
