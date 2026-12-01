//! 查询扩展：只从**已接受证据**里取词，原查询始终保留更高权重（方案 §5.2）。
//!
//! - 候选词项：证据 chunk 的 bigram / 拉丁词，排除查询已有词、停用词、纯数字、单字；
//! - 打分：`idf(term) × (1 + heading_bonus) × (1 + min(3, 出现证据数)/3)`；
//! - 只保留出现在 ≥2 个证据 chunk、且 idf 不低于中位数的词项，上限 8；
//! - `expansion=off` 必须能一键回退。

use crate::tokenize::tokens;
use crate::Evidence;
use std::collections::{HashMap, HashSet};

const STOPWORDS: &[&str] = &[
    // 中文高频虚词/代词（bigram 形态）
    "这个", "那个", "这些", "那些", "什么", "怎么", "如何", "可以", "需要", "就是", "不是", "没有",
    "已经", "一个", "我们", "他们", "自己", "因为", "所以", "但是", "如果", "还是", "或者", "而且",
    "以及", "其中", "通过", "进行", "使用", "用于", "为了", "然后", "这样", "那样", "时候", "地方",
    "东西", "问题", // 英文
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have",
    "had", "not", "but", "you", "your", "its", "it's", "into", "than", "then", "there", "their",
    "they", "will", "would", "can", "could", "should", "about", "what", "when", "which", "while",
    "how", "why", "where", "who", "does", "did", "done", "use", "used", "using", "one", "two",
    "all", "any", "our", "out", "per",
];

pub fn is_stopword(term: &str) -> bool {
    STOPWORDS.contains(&term)
}

fn is_numeric(term: &str) -> bool {
    !term.is_empty() && term.chars().all(|c| c.is_ascii_digit() || c == '_')
}

/// 单字（CJK 单字、ASCII 单字母）除查询里本来就有，否则不进扩展。
fn is_single_char(term: &str) -> bool {
    term.chars().count() == 1
}

#[derive(Debug, Clone)]
pub struct Expansion {
    pub terms: Vec<String>,
    pub scored: Vec<(String, f64)>,
}

/// 从已接受证据里选扩展词。
///
/// * `doc_freq`：词项出现在多少个 chunk 里（FTS5 chunk 频率）
/// * `total_chunks`：语料 chunk 总数（算 IDF 用）
pub fn select_terms<F>(
    evidence: &[Evidence],
    query_terms: &[String],
    total_chunks: usize,
    mut doc_freq: F,
    limit: usize,
) -> Expansion
where
    F: FnMut(&str) -> Result<u32, String>,
{
    if evidence.len() < 2 || limit == 0 {
        return Expansion {
            terms: vec![],
            scored: vec![],
        };
    }
    let query_set: HashSet<String> = query_terms.iter().cloned().collect();
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut heading_hits: HashMap<String, usize> = HashMap::new();

    for item in evidence {
        let mut seen_in_chunk: HashSet<String> = HashSet::new();
        for term in tokens(&item.text) {
            if is_single_char(&term) && !query_set.contains(&term) {
                continue;
            }
            if is_stopword(&term) || is_numeric(&term) || query_set.contains(&term) {
                continue;
            }
            seen_in_chunk.insert(term);
        }
        for term in &seen_in_chunk {
            *counts.entry(term.clone()).or_insert(0) += 1;
        }
        let mut heading_seen: HashSet<String> = HashSet::new();
        for term in tokens(&item.heading) {
            if heading_seen.insert(term.clone()) {
                *heading_hits.entry(term).or_insert(0) += 1;
            }
        }
    }

    let total = total_chunks.max(1) as f64;
    let mut scored: Vec<(String, f64)> = Vec::new();
    let mut idf_of: HashMap<String, f64> = HashMap::new();
    for (term, count) in counts {
        if count < 2 {
            continue;
        }
        let df = match doc_freq(&term) {
            Ok(v) => v as f64,
            Err(_) => continue,
        };
        if df <= 0.0 {
            continue;
        }
        let idf = (1.0 + total / (1.0 + df)).ln();
        let heading_bonus = if heading_hits.get(&term).copied().unwrap_or(0) > 0 {
            1.0
        } else {
            0.0
        };
        let score = idf * (1.0 + heading_bonus) * (1.0 + (count.min(3) as f64) / 3.0);
        idf_of.insert(term.clone(), idf);
        scored.push((term, score));
    }

    if scored.is_empty() {
        return Expansion {
            terms: vec![],
            scored,
        };
    }
    // 只保留 idf 不低于中位数的词项（不是 score 中位数）：heading/频次加成
    // 只影响排序，不能把高频常见词放进来。
    let mut idfs: Vec<f64> = idf_of.values().copied().collect();
    idfs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = idfs[idfs.len() / 2];
    scored.retain(|(term, _)| idf_of.get(term).copied().unwrap_or(0.0) >= median);
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(limit);
    let terms = scored.iter().map(|(t, _)| t.clone()).collect();
    Expansion { terms, scored }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: i64, heading: &str, text: &str) -> Evidence {
        Evidence {
            chunk_id: id,
            source_type: "doc".into(),
            source_id: None,
            doc_id: "d".into(),
            page_no: 1,
            heading: heading.into(),
            text: text.into(),
            score: 0.0,
            sources: vec!["fts".into()],
        }
    }

    #[test]
    fn expands_only_terms_shared_by_evidence() {
        let evidence = vec![
            ev(1, "记忆分层", "记忆分四层，L1 索引可以重建。"),
            ev(2, "记忆边界", "记忆的 L1 索引可删可重建，不丢正文。"),
        ];
        let expansion = select_terms(&evidence, &["记忆".into()], 100, |_| Ok(3), 8);
        assert!(expansion.terms.contains(&"索引".to_string()));
        // 查询词不重复进扩展
        assert!(!expansion.terms.contains(&"记忆".to_string()));
        assert!(expansion.terms.len() <= 8);
    }

    #[test]
    fn no_expansion_with_single_evidence() {
        let expansion = select_terms(
            &[ev(1, "", "知识 识库")],
            &["知识".into()],
            10,
            |_| Ok(1),
            8,
        );
        assert!(expansion.terms.is_empty());
    }
}
