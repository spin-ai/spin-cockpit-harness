//! 多样性：同文档上限 + 相邻页合并 + MMR（方案 §5.3）。
//!
//! 「相邻合并」与 `search.mjs` 的 `mergeAdjacent` 逐行对齐：同一文档且页号相邻（≤1）
//! 的两段合并成一段，避免引用里出现三条连续碎片。

use crate::tokenize::tokens;
use crate::Evidence;
use std::collections::{HashMap, HashSet};

fn token_set(text: &str) -> HashSet<String> {
    tokens(text).into_iter().collect()
}

/// bigram Jaccard：无向量时的相似度，也是 MMR 的默认口径。
pub fn jaccard(a: &str, b: &str) -> f64 {
    let sa = token_set(a);
    let sb = token_set(b);
    if sa.is_empty() && sb.is_empty() {
        return 1.0;
    }
    let inter = sa.intersection(&sb).count();
    let union = sa.union(&sb).count();
    if union == 0 {
        0.0
    } else {
        inter as f64 / union as f64
    }
}

/// MMR：`lambda * rel - (1 - lambda) * max_sim`，只在候选超过 `limit * 2` 时调用。
pub fn mmr_select(items: &[Evidence], limit: usize, lambda: f64) -> Vec<Evidence> {
    if items.len() <= limit * 2 {
        return items.to_vec();
    }
    let max_score = items
        .iter()
        .map(|e| e.score)
        .fold(0.0f64, f64::max)
        .max(1e-9);
    let mut remaining: Vec<usize> = (0..items.len()).collect();
    let mut picked: Vec<usize> = Vec::new();
    while picked.len() < limit && !remaining.is_empty() {
        let mut best: Option<(usize, f64)> = None;
        for &idx in &remaining {
            let rel = items[idx].score / max_score;
            let sim = picked
                .iter()
                .map(|&p| jaccard(&items[p].text, &items[idx].text))
                .fold(0.0f64, f64::max);
            let value = lambda * rel - (1.0 - lambda) * sim;
            if best.map(|(_, v)| value > v).unwrap_or(true) {
                best = Some((idx, value));
            }
        }
        match best {
            Some((idx, _)) => {
                picked.push(idx);
                remaining.retain(|&i| i != idx);
            }
            None => break,
        }
    }
    picked.into_iter().map(|i| items[i].clone()).collect()
}

/// 同文档最多 `per_doc` 条；相邻页合并；完全重复只留最高分（调用方已按分数排序）。
pub fn merge_adjacent(hits: &[Evidence], limit: usize, per_doc: usize) -> Vec<Evidence> {
    let mut out: Vec<Evidence> = Vec::new();
    let mut seen_docs: HashMap<String, usize> = HashMap::new();
    let mut seen_chunks: HashSet<i64> = HashSet::new();

    for hit in hits {
        if !seen_chunks.insert(hit.chunk_id) {
            continue;
        }
        let out_len = out.len();
        if let Some(prev) = out.last_mut() {
            let same_doc = prev.doc_id == hit.doc_id && (prev.page_no - hit.page_no).abs() <= 1;
            if same_doc && out_len <= limit * 2 {
                prev.text = format!("{}\n…\n{}", prev.text, hit.text);
                if !prev.sources.iter().any(|s| s == "merged") {
                    prev.sources.push("merged".to_string());
                }
                continue;
            }
        }
        let count = seen_docs.get(&hit.doc_id).copied().unwrap_or(0);
        if count >= per_doc {
            continue;
        }
        seen_docs.insert(hit.doc_id.clone(), count + 1);
        out.push(hit.clone());
        if out.len() >= limit {
            break;
        }
    }
    out.truncate(limit);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: i64, doc: &str, page: i64, text: &str, score: f64) -> Evidence {
        Evidence {
            chunk_id: id,
            source_type: "doc".into(),
            source_id: None,
            doc_id: doc.into(),
            page_no: page,
            heading: String::new(),
            text: text.into(),
            score,
            sources: vec!["fts".into()],
        }
    }

    #[test]
    fn merges_adjacent_pages_of_same_doc() {
        let hits = vec![
            ev(1, "a", 1, "第一段足够长。", 3.0),
            ev(2, "a", 2, "第二段也够长。", 2.0),
        ];
        let merged = merge_adjacent(&hits, 8, 3);
        assert_eq!(merged.len(), 1);
        assert!(merged[0].text.contains("第二段"));
    }

    #[test]
    fn caps_per_document() {
        let hits = (0..6)
            .map(|i| ev(i, "a", 10 + i * 3, "正文", 1.0))
            .collect::<Vec<_>>();
        assert_eq!(merge_adjacent(&hits, 8, 3).len(), 3);
    }

    #[test]
    fn mmr_drops_near_duplicates() {
        let near = "知识库检索方案用 RRF 融合关键词和向量。";
        let items = vec![
            ev(1, "a", 1, near, 3.0),
            ev(2, "b", 1, near, 2.9),
            ev(3, "c", 1, "记忆分四层，L1 索引可删可重建，不丢正文。", 2.0),
            ev(4, "d", 1, "终端用真实 PTY，预览是终端的一个标签。", 1.9),
            ev(
                5,
                "e",
                1,
                "插件宿主加载第三方插件，通过 MCP 暴露能力。",
                1.8,
            ),
            ev(6, "f", 1, "主题系统一共十三套主题，终端跟随 ANSI。", 1.7),
            ev(7, "g", 1, "人物画像的证据按次数统计，不按条数。", 1.6),
            ev(8, "h", 1, "构建与发布：打包内置 dsh，跨平台各一份。", 1.5),
            ev(9, "i", 1, "办公室场景有三套舞台模板与状态映射。", 1.4),
            ev(
                10,
                "j",
                1,
                "摄入状态机 queued parsing indexing ready。",
                1.3,
            ),
        ];
        let picked = mmr_select(&items, 4, 0.7);
        assert_eq!(picked.len(), 4);
        assert_eq!(picked[0].chunk_id, 1);
        // 近似重复的 2 号不应挤进前 4
        assert!(!picked.iter().any(|e| e.chunk_id == 2));
    }
}
