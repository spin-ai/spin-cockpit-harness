//! Reciprocal Rank Fusion：不需要分数量纲对齐（与 `search.mjs` 的 `rrf` 同构）。
//!
//! 只融合「排名」，`score` 是 `1/(k+rank+1)` 的累加；同一 chunk 在多路出现就累加，
//! `sources` 记录它来自哪几路（fts / vec / expand），trace 与降级判断要用。

use crate::RankedHit;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct FusedHit {
    pub chunk_id: i64,
    pub score: f64,
    pub sources: Vec<String>,
}

/// 加权 RRF：`lists` 里每路带一个权重（方案 §5.1：原查询 1.0、扩展查询 0.6）。
pub fn weighted_rrf(lists: &[(&[RankedHit], f64)], k: f64) -> Vec<FusedHit> {
    let mut out: Vec<FusedHit> = Vec::new();
    let mut index: HashMap<i64, usize> = HashMap::new();

    for (list, weight) in lists {
        for (rank, hit) in list.iter().enumerate() {
            let add = weight / (k + rank as f64 + 1.0);
            match index.get(&hit.chunk_id).copied() {
                Some(pos) => {
                    out[pos].score += add;
                    if !out[pos].sources.iter().any(|s| s == &hit.source) {
                        out[pos].sources.push(hit.source.clone());
                    }
                }
                None => {
                    index.insert(hit.chunk_id, out.len());
                    out.push(FusedHit {
                        chunk_id: hit.chunk_id,
                        score: add,
                        sources: vec![hit.source.clone()],
                    });
                }
            }
        }
    }
    // Rust 的 sort_by 是稳定排序：同分保持首次出现顺序，和 JS 的 Array.sort 一致
    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(id: i64, score: f64, source: &str) -> RankedHit {
        RankedHit::new(id, score, source)
    }

    #[test]
    fn fuses_by_rank_not_score() {
        let a = vec![hit(1, 99.0, "fts"), hit(2, 1.0, "fts")];
        let b = vec![hit(2, 0.9, "vec"), hit(3, 0.8, "vec")];
        let fused = weighted_rrf(&[(&a, 1.0), (&b, 1.0)], 60.0);
        // 2 在两路都出现 → 分最高
        assert_eq!(fused[0].chunk_id, 2);
        assert!(fused.iter().any(|h| h.chunk_id == 1));
        assert!(fused.iter().any(|h| h.chunk_id == 3));
        assert_eq!(fused[0].sources.len(), 2);
    }

    #[test]
    fn weight_changes_order() {
        let base = vec![hit(1, 1.0, "fts")];
        let expanded = vec![hit(2, 1.0, "expand")];
        let fused = weighted_rrf(&[(&base, 1.0), (&expanded, 0.6)], 60.0);
        assert_eq!(fused[0].chunk_id, 1);
        assert_eq!(fused[1].chunk_id, 2);
    }
}
