//! SAG2 检索循环（方案 §5.1）。
//!
//! ```text
//! q0 = tokenize(query)
//! L0 = bm25(q0, 40) + vector(q0, 30)          # 无向量时只走 BM25
//! F  = weighted_rrf([L0], [1.0])
//! for hop in 0..max_hops:
//!     cand = F 中未见过、未决策的 top N
//!     D = decide(query, evidence, cand)        # heuristic / host callback
//!     accepted = cand where p >= tau
//!     if accepted 为空 或 最后一跳: break
//!     terms = expand(evidence, q0)             # 只从已接受证据取词
//!     F = weighted_rrf([F, bm25(q0 OR terms)], [1.0, 0.6])
//! final = diversity(evidence, per_doc=3, mmr_lambda=0.7, limit)
//! ```
//!
//! 本地无向量时 SAG2 仍可跑；向量只是另一路召回，不参与「必要性」判断。

use crate::diversity::merge_adjacent;
use crate::expand::select_terms;
use crate::rrf::{weighted_rrf, FusedHit};
use crate::tokenize::{fts_match_expr, query_tokens};
use crate::{
    Candidate, CandidateSource, DecisionError, DecisionModel, DecisionRequest, Evidence, RankedHit,
    Scope,
};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

pub const MAX_DECISIONS_PER_QUERY: usize = 32;
pub const MAX_CANDIDATES_PER_HOP: usize = 24;
pub const MAX_HOPS: usize = 2;
pub const DEFAULT_TAU: f32 = 0.5;

#[derive(Debug, Clone)]
pub struct SagConfig {
    pub strategy: Strategy,
    pub max_hops: usize,
    pub max_candidates_per_hop: usize,
    pub max_decisions: usize,
    pub deadline_ms: u64,
    pub expansion_terms: usize,
    pub tau: f32,
    pub rrf_k: f64,
    pub per_doc: usize,
    /// 最终返回条数（Node `search` 的 `topK`，默认 8）
    pub limit: usize,
    pub expansion: bool,
    pub mmr_lambda: f64,
    /// trace 是否带正文片段（`SAG_TRACE=1`）；默认只记指标
    pub trace_content: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
    /// 单轮：FTS + 向量 + RRF（等于现有 Node 路径）
    Hybrid,
    /// 本地 SAG2：多轮 + 启发式决策
    Sag2Local,
}

impl Strategy {
    pub fn as_str(self) -> &'static str {
        match self {
            Strategy::Hybrid => "hybrid",
            Strategy::Sag2Local => "sag2-local",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "hybrid" => Some(Strategy::Hybrid),
            "sag2-local" | "sag2" => Some(Strategy::Sag2Local),
            _ => None,
        }
    }
}

impl Default for SagConfig {
    fn default() -> Self {
        Self {
            strategy: Strategy::Sag2Local,
            max_hops: MAX_HOPS,
            max_candidates_per_hop: MAX_CANDIDATES_PER_HOP,
            max_decisions: MAX_DECISIONS_PER_QUERY,
            deadline_ms: 2000,
            expansion_terms: 8,
            tau: DEFAULT_TAU,
            rrf_k: 60.0,
            per_doc: 3,
            limit: 8,
            expansion: true,
            mmr_lambda: 0.7,
            trace_content: false,
        }
    }
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct SagTrace {
    pub trace_id: String,
    pub strategy: String,
    pub provider: String,
    pub hops: usize,
    pub decisions: usize,
    pub accepted: usize,
    pub fts_count: usize,
    pub vec_count: usize,
    pub candidates_per_hop: Vec<usize>,
    pub expanded: Vec<Vec<String>>,
    pub degraded: Option<String>,
    pub deadline_hit: bool,
    pub latency_ms: u64,
    /// 只有 `trace_content=true` 才填：每跳候选 chunk_id
    pub candidate_ids: Vec<Vec<i64>>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Outcome {
    pub hits: Vec<Evidence>,
    pub found: bool,
    pub fts_count: usize,
    pub vec_count: usize,
    pub degraded: Option<String>,
    pub trace: SagTrace,
}

static TRACE_SEQ: AtomicU64 = AtomicU64::new(0);

fn next_trace_id() -> String {
    let seq = TRACE_SEQ.fetch_add(1, Ordering::Relaxed);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("sag_{now:x}_{seq:x}")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    text.chars().take(max_chars).collect::<String>() + "…"
}

fn evidence_of(src: &mut dyn CandidateSource, fused: &[FusedHit]) -> Result<Vec<Evidence>, String> {
    if fused.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<i64> = fused.iter().map(|f| f.chunk_id).collect();
    let mut rows = src.evidence(&ids)?;
    let score_of: std::collections::HashMap<i64, (f64, Vec<String>)> = fused
        .iter()
        .map(|f| (f.chunk_id, (f.score, f.sources.clone())))
        .collect();
    rows.retain(|r| score_of.contains_key(&r.chunk_id));
    for row in rows.iter_mut() {
        if let Some((score, sources)) = score_of.get(&row.chunk_id) {
            row.score = *score;
            row.sources = sources.clone();
        }
    }
    rows.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(rows)
}

/// 查询 token 的 IDF：`ln(1 + N / (1 + df))`。IDF 加权覆盖率是 heuristic 与
/// 校准模型共用的特征口径；没有语料统计时（单测）退回未加权覆盖率。
fn query_idf_of(
    src: &mut dyn CandidateSource,
    tokens: &[String],
    total_chunks: usize,
) -> Result<Vec<(String, f64)>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for token in tokens {
        if !seen.insert(token.clone()) {
            continue;
        }
        let df = src.doc_freq(token)? as f64;
        let idf = (1.0 + total_chunks as f64 / (1.0 + df)).ln();
        out.push((token.clone(), idf));
    }
    Ok(out)
}

/// 跑一次检索。`hybrid` 只做单轮；`sag2-local` 走决策循环。
pub fn run(
    src: &mut dyn CandidateSource,
    decider: &dyn DecisionModel,
    query: &str,
    cfg: &SagConfig,
    scope: &Scope,
    query_vec: Option<&[f32]>,
) -> Result<Outcome, String> {
    let started = Instant::now();
    let deadline = started + Duration::from_millis(cfg.deadline_ms);
    let q_tokens = query_tokens(query);
    // IDF 只在 SAG2 循环里需要；单轮 hybrid 不为它多跑 COUNT / df 查询。
    let (total_chunks, query_idf) = if cfg.strategy == Strategy::Hybrid {
        (0, Vec::new())
    } else {
        let total = src.chunk_count()?;
        (total, query_idf_of(src, &q_tokens, total)?)
    };
    let mut trace = SagTrace {
        trace_id: next_trace_id(),
        strategy: cfg.strategy.as_str().to_string(),
        provider: decider.id().to_string(),
        ..Default::default()
    };
    let mut degraded: Option<String> = None;

    let expr = fts_match_expr(&q_tokens, 24);
    let fts = src.bm25(&expr, 40, scope)?;
    let vec_hits = match query_vec {
        Some(qv) if !qv.is_empty() => src.vector(qv, 30, scope)?,
        _ => Vec::new(),
    };
    trace.fts_count = fts.len();
    trace.vec_count = vec_hits.len();
    if query_vec.is_none() && cfg.strategy == Strategy::Hybrid {
        degraded = Some("no-vector".to_string());
    }

    // 无向量时保持 Node 的语义：直接按 bm25 顺序，不做 RRF
    let mut fused: Vec<FusedHit> = if vec_hits.is_empty() {
        fts.iter()
            .map(|h| FusedHit {
                chunk_id: h.chunk_id,
                score: h.score,
                sources: vec![h.source.clone()],
            })
            .collect()
    } else {
        weighted_rrf(&[(&fts, 1.0), (&vec_hits, 1.0)], cfg.rrf_k)
    };

    if cfg.strategy == Strategy::Hybrid {
        let evidence = evidence_of(src, &fused)?;
        let hits = merge_adjacent(&evidence, cfg.limit, cfg.per_doc);
        trace.accepted = hits.len();
        trace.degraded = degraded.clone();
        trace.latency_ms = started.elapsed().as_millis() as u64;
        return Ok(Outcome {
            found: !hits.is_empty(),
            hits,
            fts_count: trace.fts_count,
            vec_count: trace.vec_count,
            degraded,
            trace,
        });
    }

    let mut evidence: Vec<Evidence> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut decided: HashSet<i64> = HashSet::new();

    for hop in 0..cfg.max_hops {
        if Instant::now() >= deadline {
            degraded = Some("deadline".to_string());
            trace.deadline_hit = true;
            break;
        }
        let remaining_budget = cfg.max_decisions.saturating_sub(trace.decisions);
        if remaining_budget == 0 {
            break;
        }
        let cand_ids: Vec<FusedHit> = fused
            .iter()
            .filter(|f| !seen.contains(&f.chunk_id) && !decided.contains(&f.chunk_id))
            .take(cfg.max_candidates_per_hop.min(remaining_budget))
            .cloned()
            .collect();
        if cand_ids.is_empty() {
            break;
        }
        trace.hops = hop + 1;
        trace.candidates_per_hop.push(cand_ids.len());
        if cfg.trace_content {
            trace
                .candidate_ids
                .push(cand_ids.iter().map(|c| c.chunk_id).collect());
        }

        let mut meta = src.evidence(&cand_ids.iter().map(|c| c.chunk_id).collect::<Vec<_>>())?;
        let score_of: std::collections::HashMap<i64, f64> =
            cand_ids.iter().map(|c| (c.chunk_id, c.score)).collect();
        meta.retain(|m| score_of.contains_key(&m.chunk_id));
        let candidates: Vec<Candidate> = cand_ids
            .iter()
            .filter_map(|c| meta.iter().find(|m| m.chunk_id == c.chunk_id))
            .map(|m| Candidate {
                candidate_id: m.chunk_id,
                heading: m.heading.clone(),
                text: truncate_chars(&m.text, 600),
                score: score_of.get(&m.chunk_id).copied().unwrap_or(0.0),
            })
            .collect();

        if candidates.is_empty() {
            break;
        }
        let request = DecisionRequest {
            query: query.to_string(),
            evidence: evidence
                .iter()
                .map(|e| truncate_chars(&e.text, 300))
                .collect(),
            candidates,
            query_idf: query_idf.clone(),
        };

        let decisions = match decider.score(&request) {
            Ok(d) => d,
            Err(DecisionError::Timeout) => {
                degraded.get_or_insert_with(|| "decision-timeout".to_string());
                trace.deadline_hit = true;
                break;
            }
            Err(DecisionError::Unavailable(_)) => {
                degraded.get_or_insert_with(|| "decision-error".to_string());
                break;
            }
            Err(DecisionError::Provider(_)) => {
                degraded.get_or_insert_with(|| "decision-error".to_string());
                break;
            }
        };

        // 每个候选每跳只决策一次（同一 chunk 不重复送）
        for c in &request.candidates {
            decided.insert(c.candidate_id);
        }
        for d in &decisions {
            seen.insert(d.candidate_id);
        }
        trace.decisions += decisions.len();
        if trace.decisions >= cfg.max_decisions {
            // 决策预算用尽：返回 best-so-far（不是超时，不记 degraded=deadline）
            apply_accepted(src, &decisions, cfg, &cand_ids, &mut evidence)?;
            trace.accepted = evidence.len();
            break;
        }

        let accept_before = evidence.len();
        apply_accepted(src, &decisions, cfg, &cand_ids, &mut evidence)?;
        let accepted_now = evidence.len() - accept_before;
        if accepted_now == 0 {
            break;
        }
        if hop + 1 >= cfg.max_hops {
            break;
        }
        if !cfg.expansion {
            break;
        }

        let expansion = select_terms(
            &evidence,
            &q_tokens,
            total_chunks,
            |term| src.doc_freq(term),
            cfg.expansion_terms,
        );
        if expansion.terms.is_empty() {
            break;
        }
        let mut ext_tokens = q_tokens.clone();
        for term in &expansion.terms {
            if !ext_tokens.contains(term) {
                ext_tokens.push(term.clone());
            }
        }
        let ext_expr = fts_match_expr(&ext_tokens, 24);
        let extra = src.bm25(&ext_expr, 60, scope)?;
        trace.expanded.push(expansion.terms);
        let prev: Vec<RankedHit> = fused
            .iter()
            .map(|f| RankedHit {
                chunk_id: f.chunk_id,
                score: f.score,
                source: "fused".to_string(),
            })
            .collect();
        fused = weighted_rrf(&[(&prev, 1.0), (&extra, 0.6)], cfg.rrf_k);
    }

    let evidence = mmr_if_needed(evidence, cfg);
    let hits = merge_adjacent(&evidence, cfg.limit, cfg.per_doc);
    trace.accepted = hits.len();
    trace.degraded = degraded.clone();
    trace.latency_ms = started.elapsed().as_millis() as u64;
    if Instant::now() >= deadline && trace.degraded.is_none() {
        trace.deadline_hit = true;
    }
    Ok(Outcome {
        found: !hits.is_empty(),
        hits,
        fts_count: trace.fts_count,
        vec_count: trace.vec_count,
        degraded,
        trace,
    })
}

fn apply_accepted(
    src: &mut dyn CandidateSource,
    decisions: &[crate::Decision],
    cfg: &SagConfig,
    candidates: &[FusedHit],
    evidence: &mut Vec<Evidence>,
) -> Result<(), String> {
    // 保留本跳的 RRF 顺序：接受与否由决策决定，排序仍由检索分数决定
    let accepted: Vec<&FusedHit> = candidates
        .iter()
        .filter(|c| {
            decisions
                .iter()
                .any(|d| d.candidate_id == c.chunk_id && d.p >= cfg.tau)
        })
        .collect();
    if accepted.is_empty() {
        return Ok(());
    }
    let ids: Vec<i64> = accepted.iter().map(|c| c.chunk_id).collect();
    let mut rows = src.evidence(&ids)?;
    let order: std::collections::HashMap<i64, (usize, f64, Vec<String>)> = accepted
        .iter()
        .enumerate()
        .map(|(idx, c)| (c.chunk_id, (idx, c.score, c.sources.clone())))
        .collect();
    rows.retain(|row| order.contains_key(&row.chunk_id));
    rows.sort_by_key(|row| order.get(&row.chunk_id).map(|o| o.0).unwrap_or(usize::MAX));
    for mut row in rows {
        if let Some((_, score, sources)) = order.get(&row.chunk_id) {
            row.score = *score;
            row.sources = sources.clone();
        }
        if evidence.iter().any(|e| e.chunk_id == row.chunk_id) {
            continue;
        }
        evidence.push(row);
    }
    Ok(())
}

fn mmr_if_needed(evidence: Vec<Evidence>, cfg: &SagConfig) -> Vec<Evidence> {
    if evidence.len() > cfg.limit * 2 {
        crate::diversity::mmr_select(&evidence, cfg.limit * 2, cfg.mmr_lambda)
    } else {
        evidence
    }
}

impl SagConfig {
    pub fn with_limit(mut self, limit: usize) -> Self {
        self.limit = limit;
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Decision, RankedHit};
    use std::cell::RefCell;

    struct MemorySource {
        chunks: Vec<Evidence>,
        seen_queries: RefCell<Vec<String>>,
    }

    impl MemorySource {
        fn new(chunks: Vec<Evidence>) -> Self {
            Self {
                chunks,
                seen_queries: RefCell::new(Vec::new()),
            }
        }
    }

    impl CandidateSource for MemorySource {
        fn bm25(
            &mut self,
            expr: &str,
            limit: usize,
            _scope: &Scope,
        ) -> Result<Vec<RankedHit>, String> {
            self.seen_queries.borrow_mut().push(expr.to_string());
            let terms: Vec<String> = expr
                .split(" OR ")
                .map(|t| t.trim_matches('"').to_string())
                .filter(|t| !t.is_empty())
                .collect();
            let mut scored: Vec<RankedHit> = self
                .chunks
                .iter()
                .map(|c| {
                    let hits = terms.iter().filter(|t| c.text.contains(t.as_str())).count() as f64;
                    RankedHit::new(c.chunk_id, hits, "fts")
                })
                .filter(|h| h.score > 0.0)
                .collect();
            scored.sort_by(|a, b| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            scored.truncate(limit);
            Ok(scored)
        }

        fn vector(
            &mut self,
            _qv: &[f32],
            _limit: usize,
            _scope: &Scope,
        ) -> Result<Vec<RankedHit>, String> {
            Ok(Vec::new())
        }

        fn evidence(&mut self, ids: &[i64]) -> Result<Vec<Evidence>, String> {
            Ok(self
                .chunks
                .iter()
                .filter(|c| ids.contains(&c.chunk_id))
                .cloned()
                .collect())
        }

        fn doc_freq(&mut self, term: &str) -> Result<u32, String> {
            Ok(self.chunks.iter().filter(|c| c.text.contains(term)).count() as u32)
        }

        fn chunk_count(&mut self) -> Result<usize, String> {
            Ok(self.chunks.len())
        }
    }

    struct AcceptAll;
    impl DecisionModel for AcceptAll {
        fn id(&self) -> &str {
            "accept-all"
        }
        fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
            Ok(req
                .candidates
                .iter()
                .map(|c| Decision {
                    candidate_id: c.candidate_id,
                    p: 0.9,
                    label: Some(true),
                    raw: None,
                    provider: "test".into(),
                })
                .collect())
        }
    }

    struct RejectAll;
    impl DecisionModel for RejectAll {
        fn id(&self) -> &str {
            "reject-all"
        }
        fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
            Ok(req
                .candidates
                .iter()
                .map(|c| Decision {
                    candidate_id: c.candidate_id,
                    p: 0.1,
                    label: Some(false),
                    raw: None,
                    provider: "test".into(),
                })
                .collect())
        }
    }

    fn chunk(id: i64, text: &str) -> Evidence {
        Evidence {
            chunk_id: id,
            doc_id: format!("d{}", id),
            page_no: 1,
            heading: String::new(),
            text: text.to_string(),
            score: 0.0,
            sources: vec!["fts".into()],
        }
    }

    #[test]
    fn rejects_everything_means_not_found() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索方案"), chunk(2, "知识库索引")]);
        let cfg = SagConfig::default().with_limit(5);
        let out = run(
            &mut src,
            &RejectAll,
            "知识库",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert!(!out.found);
        assert!(out.hits.is_empty());
        assert_eq!(out.trace.decisions, 2);
    }

    #[test]
    fn accepts_and_caps_by_limit() {
        let chunks = (1..=40)
            .map(|i| chunk(i, "知识库检索方案 索引 记忆"))
            .collect();
        let mut src = MemorySource::new(chunks);
        let cfg = SagConfig::default().with_limit(5);
        let out = run(
            &mut src,
            &AcceptAll,
            "知识库 检索",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert!(out.found);
        assert!(out.hits.len() <= 5);
        assert!(out.trace.decisions <= cfg.max_decisions);
    }

    #[test]
    fn hybrid_round_is_single_shot() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索"), chunk(2, "知识库索引")]);
        let cfg = SagConfig {
            strategy: Strategy::Hybrid,
            ..SagConfig::default().with_limit(5)
        };
        let out = run(
            &mut src,
            &AcceptAll,
            "知识库",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert_eq!(out.trace.hops, 0);
        assert_eq!(out.trace.decisions, 0);
        assert!(out.hits.len() <= 5);
    }

    #[test]
    fn expansion_adds_second_hop_query() {
        let chunks = vec![
            chunk(1, "知识库检索方案用 RRF 融合关键词和向量。"),
            chunk(2, "知识库检索里 RRF 融合排序后取前八条。"),
            chunk(3, "记忆分四层，与检索无关。"),
        ];
        let mut src = MemorySource::new(chunks);
        let cfg = SagConfig::default().with_limit(2);
        let out = run(
            &mut src,
            &AcceptAll,
            "知识库检索",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert!(out.trace.expanded.len() <= 1);
        let queries = src.seen_queries.borrow();
        assert_eq!(queries.len(), 2, "首轮 + 一跳扩展：{queries:?}");
        assert!(queries[1].contains("RRF") || queries[1].contains("融合"));
    }
}
