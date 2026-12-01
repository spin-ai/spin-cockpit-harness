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
use crate::tokenize::{fts_match_expr, is_cjk, is_content_term, query_tokens};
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
    /// 单意图问题只跑一跳（降延迟/防扩展噪声）；测试/消融可关
    pub dynamic_hops: bool,
    /// 小于这个 chunk 数的小库自动走单轮：第二跳候选太少，SAG2 反而比 FTS 差
    pub small_corpus_chunks: usize,
    /// 多跳问题按标点/连词拆成子查询，各自召回后再融合；单跳不受影响
    pub query_variants: bool,
    /// 用查询里 IDF 最高的一批词单独召回一次，给稀有词更高权重
    pub rare_query: bool,
    /// 只在多跳意图（标点/连词拆出 ≥ 段）时启用稀有词召回，避免单跳/两跳被稀释
    pub rare_query_selective: bool,
    /// 稀有词召回的最小子句数；2 = 两跳也开，3 = 只给三跳及更长的题
    pub rare_query_min_clauses: usize,
    /// 稀有词召回的 RRF 权重；低于 1.0 时只补候选，不压过原查询
    pub rare_query_weight: f64,
    /// 最终窗口给稀有词召回证据预留的条数；原查询证据先排，避免 MRR 被噪声顶掉
    pub rare_query_slots: usize,
    pub mmr_lambda: f64,
    /// 查询级拒答闸门：库里没有答案时在决策前直接返回 `found:false`
    pub answerability: bool,
    /// 最终窗口里给「第二跳及以后」预留的条数；0 = 保持 P2 的纯第一跳优先
    pub later_hop_slots: usize,
    /// 弱匹配闸门：BM25 绝对分低于此值且没有任何相邻词短语命中 → 判为不答
    pub answerability_floor: f64,
    /// 拉丁词 OOV 比例达到此值（且至少 2 个拉丁词）→ 判为不答
    pub latin_oov_threshold: f64,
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
            dynamic_hops: true,
            small_corpus_chunks: 200,
            query_variants: false,
            rare_query: true,
            rare_query_selective: false,
            rare_query_min_clauses: 2,
            rare_query_weight: 0.5,
            rare_query_slots: 1,
            mmr_lambda: 0.7,
            answerability: true,
            later_hop_slots: 0,
            answerability_floor: 10.0,
            latin_oov_threshold: 0.5,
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
    pub variants: Vec<String>,
    pub rare_terms: Vec<String>,
    pub degraded: Option<String>,
    pub deadline_hit: bool,
    pub latency_ms: u64,
    /// 查询级拒答判据（只在 SAG2 策略下计算）
    pub answerability: Option<AnswerabilityTrace>,
    /// 只有 `trace_content=true` 才填：每跳候选 chunk_id
    pub candidate_ids: Vec<Vec<i64>>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AnswerabilityTrace {
    pub answerable: bool,
    pub reason: Option<String>,
    pub top_score: f64,
    pub phrase_union: f64,
    pub rare_union: f64,
    pub latin_total: usize,
    pub latin_oov: usize,
    pub oov_tokens: usize,
    pub query_terms: usize,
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

/// 查询 token 的语料统计：IDF + OOV + 拉丁词。
///
/// `df == 0` 的 token 不进入 `idf`：它不可能被任何候选命中，放进覆盖率分母会
/// 把「分词切出来的边界 bigram」当成漏召回，反而压低真证据的分数。OOV 仍单独
/// 计数，供查询级拒答闸门使用。
#[derive(Debug, Clone, Default)]
struct QueryStats {
    idf: Vec<(String, f64)>,
    total: usize,
    oov: usize,
    latin_total: usize,
    latin_oov: usize,
}

fn is_latin_term(term: &str) -> bool {
    term.chars().count() >= 2
        && !term.chars().all(|c| c.is_ascii_digit() || c == '_')
        && term.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// 消融口径：全局 IDF 最高的词（不做子句覆盖判断）。只在 `rareQuerySelective=false` 时用。
fn rare_query_terms_for_ablation(stats: &QueryStats, limit: usize) -> Vec<String> {
    if stats.idf.is_empty() || limit == 0 {
        return Vec::new();
    }
    let mut sorted: Vec<f64> = stats.idf.iter().map(|(_, weight)| *weight).collect();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let cutoff = sorted[((sorted.len() as f64 * 0.75).ceil() as usize).saturating_sub(1)];
    let mut rare: Vec<(String, f64)> = stats
        .idf
        .iter()
        .filter(|(token, weight)| *weight >= cutoff && *weight > 0.0 && is_content_term(token))
        .cloned()
        .collect();
    rare.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    rare.truncate(limit);
    rare.into_iter().map(|(term, _)| term).collect()
}

/// 一个子句里的实词及其在已召回候选中是否出现。
fn clause_terms(
    clause: &str,
    stats: &QueryStats,
    texts: &[String],
    limit: usize,
) -> (Vec<(String, f64)>, f64) {
    let weight_of: std::collections::HashMap<&str, f64> = stats
        .idf
        .iter()
        .map(|(token, weight)| (token.as_str(), *weight))
        .collect();
    let mut terms: Vec<(String, f64)> = query_tokens(clause)
        .into_iter()
        .filter(|token| is_content_term(token))
        .filter_map(|token| weight_of.get(token.as_str()).map(|weight| (token, *weight)))
        .collect();
    terms.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    terms.dedup_by(|a, b| a.0 == b.0);
    terms.truncate(limit);
    if terms.is_empty() {
        return (terms, 0.0);
    }
    let covered = terms
        .iter()
        .filter(|(term, _)| texts.iter().any(|text| text.contains(term)))
        .count();
    let ratio = covered as f64 / terms.len() as f64;
    (terms, ratio)
}

/// 多跳问题里「还没被首轮候选覆盖」的子句词项：只有某个子句的实词覆盖率
/// 低于阈值时，才把这些词拿去单独召回。这样首轮已经答到的题（含单跳）
/// 不会被稀有词召回打乱排序。
fn rare_terms_for_query(
    clauses: &[String],
    stats: &QueryStats,
    rows: &[Evidence],
    limit: usize,
) -> Vec<String> {
    if clauses.len() < 2 || rows.is_empty() {
        return Vec::new();
    }
    let texts: Vec<String> = rows
        .iter()
        .map(|row| format!("{}\n{}", row.heading, row.text).to_lowercase())
        .collect();
    let mut missing: Vec<(String, f64)> = Vec::new();
    for clause in clauses {
        let (terms, coverage) = clause_terms(clause, stats, &texts, 4);
        if terms.len() < 2 || coverage >= 0.75 {
            continue;
        }
        missing.extend(terms);
    }
    if missing.is_empty() {
        return Vec::new();
    }
    missing.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    missing.dedup_by(|a, b| a.0 == b.0);
    missing.truncate(limit);
    missing.into_iter().map(|(term, _)| term).collect()
}

/// 多跳问题的子查询：按标点与连词切分，至少两段、每段 ≥4 个有效字符。
/// 只用于 SAG2 的召回融合，不改变 Hybrid 的逐字节行为。
fn query_clauses(query: &str) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut chars = query.chars().peekable();
    let flush = |parts: &mut Vec<String>, buf: &mut String| {
        let text = buf
            .trim()
            .trim_matches(|ch: char| {
                matches!(ch, '，' | ',' | '；' | ';' | '、' | '。' | '？' | '?')
            })
            .trim()
            .to_string();
        if !text.is_empty() {
            parts.push(text);
        }
        buf.clear();
    };
    while let Some(ch) = chars.next() {
        if matches!(
            ch,
            '，' | ',' | '；' | ';' | '、' | '。' | '？' | '?' | '\n'
        ) {
            flush(&mut parts, &mut buf);
            continue;
        }
        let multi = match ch {
            '以' if chars.peek() == Some(&'及') => Some("以及"),
            '并' if chars.peek() == Some(&'且') => Some("并且"),
            '或' if chars.peek() == Some(&'者') => Some("或者"),
            '还' if chars.peek() == Some(&'是') => Some("还是"),
            _ => None,
        };
        if let Some(sep) = multi {
            for _ in 0..(sep.chars().count() - 1) {
                chars.next();
            }
            flush(&mut parts, &mut buf);
            continue;
        }
        if ch == '和' || ch == '与' {
            let left = buf
                .chars()
                .filter(|c| is_cjk(*c) || c.is_ascii_alphanumeric())
                .count();
            let right = chars
                .clone()
                .filter(|c| is_cjk(*c) || c.is_ascii_alphanumeric())
                .count();
            if left >= 4 && right >= 4 {
                flush(&mut parts, &mut buf);
                continue;
            }
        }
        buf.push(ch);
    }
    flush(&mut parts, &mut buf);
    let mut out: Vec<String> = Vec::new();
    for part in parts {
        let effective = part
            .chars()
            .filter(|c| is_cjk(*c) || c.is_ascii_alphanumeric())
            .count();
        if effective < 4 || query_tokens(&part).len() < 2 {
            continue;
        }
        if part == query || out.iter().any(|item| item == &part) {
            continue;
        }
        out.push(part);
        if out.len() >= 4 {
            break;
        }
    }
    if out.len() < 2 {
        Vec::new()
    } else {
        out
    }
}

fn query_stats_of(
    src: &mut dyn CandidateSource,
    tokens: &[String],
    total_chunks: usize,
) -> Result<QueryStats, String> {
    let mut seen = HashSet::new();
    let mut out = QueryStats::default();
    for token in tokens {
        if !seen.insert(token.clone()) {
            continue;
        }
        out.total += 1;
        let df = src.doc_freq(token)?;
        let latin = is_latin_term(token);
        if latin {
            out.latin_total += 1;
        }
        if df == 0 {
            out.oov += 1;
            if latin {
                out.latin_oov += 1;
            }
            continue;
        }
        let idf = (1.0 + total_chunks as f64 / (1.0 + df as f64)).ln();
        out.idf.push((token.clone(), idf));
    }
    Ok(out)
}

fn phrase_text(text: &str) -> String {
    text.chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || is_cjk(*ch))
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

/// 查询里相邻 token 的拼接（中文 bigram 天然重叠，英文去空格后也能比对）。
fn phrase_union(tokens: &[String], rows: &[Evidence]) -> f64 {
    if tokens.len() < 2 || rows.is_empty() {
        return 0.0;
    }
    let texts: Vec<String> = rows
        .iter()
        .map(|row| phrase_text(&format!("{}\n{}", row.heading, row.text)))
        .collect();
    let mut total = 0usize;
    let mut hit = 0usize;
    for pair in tokens.windows(2) {
        total += 1;
        let needle = format!("{}{}", pair[0], pair[1]);
        if texts.iter().any(|text| text.contains(&needle)) {
            hit += 1;
        }
    }
    if total == 0 {
        0.0
    } else {
        hit as f64 / total as f64
    }
}

fn rare_union(idf: &[(String, f64)], rows: &[Evidence]) -> f64 {
    if idf.is_empty() || rows.is_empty() {
        return 0.0;
    }
    let mut sorted: Vec<f64> = idf.iter().map(|(_, weight)| *weight).collect();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let cutoff = sorted[((sorted.len() as f64 * 0.75).ceil() as usize).saturating_sub(1)];
    let rare: Vec<&str> = idf
        .iter()
        .filter(|(token, weight)| *weight >= cutoff && *weight > 0.0 && is_content_term(token))
        .map(|(token, _)| token.as_str())
        .collect();
    if rare.is_empty() {
        return 0.0;
    }
    let texts: Vec<String> = rows
        .iter()
        .map(|row| format!("{}\n{}", row.heading, row.text).to_lowercase())
        .collect();
    let hit = rare
        .iter()
        .filter(|token| texts.iter().any(|text| text.contains(**token)))
        .count();
    hit as f64 / rare.len() as f64
}

fn answerability_of(
    stats: &QueryStats,
    tokens: &[String],
    rows: &[Evidence],
    top_score: f64,
    total_chunks: usize,
    cfg: &SagConfig,
) -> AnswerabilityTrace {
    let phrase = phrase_union(tokens, rows);
    let rare = rare_union(&stats.idf, rows);
    let latin_ratio = if stats.latin_total >= 2 {
        stats.latin_oov as f64 / stats.latin_total as f64
    } else {
        0.0
    };
    // BM25 绝对分随语料规模缩放：阈值取「配置值」与「chunk 数的 1/100」的较小者，
    // 小库（几十个 chunk 的知识库 / 测试夹具）不会被一个为 900 chunks 调的绝对分误杀。
    // BM25 的绝对分随语料规模缩放得很厉害，而且对「短查询 + 短文档」会缩到 1e-6 量级；
    // 固定绝对阈值在大库上调好、到小库上就会误杀。改用「和候选自身分布比」：
    // 最高分不高于其余候选的 p90（或不到中位数的 1.5 倍）→ 说明只是撞词，不是证据。
    let ranked: Vec<f64> = {
        let mut scores: Vec<f64> = rows.iter().map(|row| row.score).collect();
        scores.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        scores
    };
    let median = if ranked.is_empty() {
        0.0
    } else {
        ranked[ranked.len() / 2]
    };
    let p90 = if ranked.is_empty() {
        0.0
    } else {
        ranked[((ranked.len() as f64 * 0.1) as usize).min(ranked.len() - 1)]
    };
    let weak_distribution =
        cfg.answerability && ranked.len() >= 3 && (top_score <= p90 || top_score < median * 1.5);
    // 绝对分兜底只在「大语料」用：BM25 绝对值在 4–1000 chunks 之间跨度太大，
    // 固定阈值必然在某一档上误杀（小库的正确答案分数天然更低）。
    let weak_floor = cfg.answerability
        && total_chunks >= 100
        && top_score < cfg.answerability_floor
        && phrase <= 0.0;
    let reason = if latin_ratio >= cfg.latin_oov_threshold {
        Some("latin-oov".to_string())
    } else if weak_distribution || weak_floor {
        Some("weak-match".to_string())
    } else {
        None
    };
    AnswerabilityTrace {
        answerable: reason.is_none(),
        reason,
        top_score,
        phrase_union: phrase,
        rare_union: rare,
        latin_total: stats.latin_total,
        latin_oov: stats.latin_oov,
        oov_tokens: stats.oov,
        query_terms: stats.total,
    }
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
    let (total_chunks, query_stats) = if cfg.strategy == Strategy::Hybrid {
        (0, QueryStats::default())
    } else {
        let total = src.chunk_count()?;
        (total, query_stats_of(src, &q_tokens, total)?)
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
    let mut vector_partial = false;
    let vec_hits = match query_vec {
        Some(qv) if !qv.is_empty() => {
            let hits = src.vector(qv, 30, scope)?;
            // 索引里有 chunk 没向量（Wiki 页面还没补齐）：结果只是部分语义召回，要标明
            if src.vector_gap().unwrap_or(0) > 0 {
                vector_partial = true;
            }
            hits
        }
        _ => Vec::new(),
    };
    let fts_rows = if cfg.strategy == Strategy::Sag2Local {
        src.evidence(&fts.iter().take(24).map(|h| h.chunk_id).collect::<Vec<_>>())?
    } else {
        Vec::new()
    };
    let intent_clauses = if cfg.strategy == Strategy::Sag2Local {
        query_clauses(query)
    } else {
        Vec::new()
    };
    let clause_queries = if cfg.query_variants {
        intent_clauses.clone()
    } else {
        Vec::new()
    };
    let mut variant_hits: Vec<Vec<RankedHit>> = Vec::new();
    for clause in &clause_queries {
        let tokens = query_tokens(clause);
        if tokens.len() < 2 {
            continue;
        }
        let expr = fts_match_expr(&tokens, 16);
        variant_hits.push(src.bm25(&expr, 40, scope)?);
    }
    trace.variants = clause_queries.clone();
    let rare_terms = if cfg.strategy == Strategy::Sag2Local
        && cfg.rare_query
        && intent_clauses.len() >= cfg.rare_query_min_clauses
    {
        if cfg.rare_query_selective {
            // 覆盖判断只看最终窗口（top limit），不看 top40：某个子句的证据
            // 如果只在第 20 名，仍算「没答到」，需要单独召回。
            let coverage_rows = &fts_rows[..fts_rows.len().min(cfg.limit)];
            rare_terms_for_query(&intent_clauses, &query_stats, coverage_rows, 8)
        } else {
            rare_query_terms_for_ablation(&query_stats, 8)
        }
    } else {
        Vec::new()
    };
    let mut rare_hits = if rare_terms.is_empty() {
        Vec::new()
    } else {
        src.bm25(&fts_match_expr(&rare_terms, 12), 40, scope)?
    };
    // 标记来源，最终排序据此把「只由稀有词召回」的证据放到预留槽位。
    for hit in &mut rare_hits {
        hit.source = "rare".to_string();
    }
    trace.rare_terms = rare_terms.clone();
    trace.fts_count = fts.len();
    trace.vec_count = vec_hits.len();
    if query_vec.is_none() && cfg.strategy == Strategy::Hybrid {
        degraded = Some("no-vector".to_string());
    }
    if vector_partial && degraded.is_none() {
        degraded = Some("vector-partial".to_string());
    }

    // 无向量、无子查询时保持 Node 的语义：直接按 bm25 顺序，不做 RRF。
    // 有多跳子查询时，原查询 1.0、每个子查询 0.75 做加权 RRF。
    let mut fused: Vec<FusedHit> =
        if vec_hits.is_empty() && variant_hits.is_empty() && rare_hits.is_empty() {
            fts.iter()
                .map(|h| FusedHit {
                    chunk_id: h.chunk_id,
                    score: h.score,
                    sources: vec![h.source.clone()],
                })
                .collect()
        } else {
            let mut lists: Vec<(&[RankedHit], f64)> = vec![(&fts, 1.0)];
            if !vec_hits.is_empty() {
                lists.push((&vec_hits, 1.0));
            }
            for hits in &variant_hits {
                lists.push((hits, 0.75));
            }
            if !rare_hits.is_empty() {
                lists.push((&rare_hits, 0.9));
            }
            weighted_rrf(&lists, cfg.rrf_k)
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

    // 查询级拒答闸门：先判断「库里有没有答案」，再逐候选做必要性决策。
    // 纯词面特征无法把「只撞到常见 bigram」的负样本与真证据分开；闸门用两个
    // 与语料规模无关的信号：拉丁词 OOV 比例、BM25 绝对分 + 相邻词短语命中。
    let top_score = fts.first().map(|h| h.score).unwrap_or(0.0);
    let latin_ratio = if query_stats.latin_total >= 2 {
        query_stats.latin_oov as f64 / query_stats.latin_total as f64
    } else {
        0.0
    };
    // 只有可能判不答（拉丁词大量 OOV 或弱匹配）或要做子句覆盖判断时才取正文；
    // 其余查询省掉一次 8 行 DB 读取 + 短语扫描。
    let needs_rows = (latin_ratio < cfg.latin_oov_threshold && top_score < cfg.answerability_floor)
        || (cfg.rare_query_selective
            && cfg.rare_query
            && intent_clauses.len() >= cfg.rare_query_min_clauses);
    let fts_rows = if needs_rows {
        src.evidence(
            &fts.iter()
                .take(cfg.limit)
                .map(|h| h.chunk_id)
                .collect::<Vec<_>>(),
        )?
    } else {
        Vec::new()
    };
    let answerability = answerability_of(
        &query_stats,
        &q_tokens,
        &fts_rows,
        top_score,
        total_chunks,
        cfg,
    );
    trace.answerability = Some(answerability.clone());
    if !answerability.answerable {
        trace.degraded = Some("no-answer".to_string());
        trace.latency_ms = started.elapsed().as_millis() as u64;
        return Ok(Outcome {
            found: false,
            hits: Vec::new(),
            fts_count: trace.fts_count,
            vec_count: trace.vec_count,
            degraded: trace.degraded.clone(),
            trace,
        });
    }

    let query_idf = query_stats.idf.clone();
    // 单意图问题不需要第二跳，也不需要逐候选必要性决策：直接按单轮 FTS 顺序
    // 返回（闸门仍先跑）。这样单跳/负样本的延迟回到 Node 基线附近。
    // 小库（<200 chunks）第二跳候选不足：直接单轮，避免「SAG2 反而不如 FTS」。
    let max_hops = if cfg.dynamic_hops
        && (intent_clauses.len() < 2 || total_chunks < cfg.small_corpus_chunks)
    {
        1
    } else {
        cfg.max_hops
    };
    if max_hops == 1 && cfg.dynamic_hops {
        let fast_fused: Vec<FusedHit> = fused.iter().take(cfg.limit * 2).cloned().collect();
        let evidence = evidence_of(src, &fast_fused)?;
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
    // 单意图只覆盖最终窗口，不需要 24 个候选；多跳要留够第二跳的余量。
    let candidate_cap = if max_hops == 1 {
        cfg.max_candidates_per_hop.min(16)
    } else {
        cfg.max_candidates_per_hop
    };
    let decision_budget = cfg.max_decisions;
    let mut evidence: Vec<Evidence> = Vec::new();
    let mut hop_of: std::collections::HashMap<i64, usize> = std::collections::HashMap::new();
    let mut p_of: std::collections::HashMap<i64, f32> = std::collections::HashMap::new();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut decided: HashSet<i64> = HashSet::new();

    for hop in 0..max_hops {
        if Instant::now() >= deadline {
            degraded = Some("deadline".to_string());
            trace.deadline_hit = true;
            break;
        }
        let remaining_budget = decision_budget.saturating_sub(trace.decisions);
        if remaining_budget == 0 {
            break;
        }
        let cand_ids: Vec<FusedHit> = fused
            .iter()
            .filter(|f| !seen.contains(&f.chunk_id) && !decided.contains(&f.chunk_id))
            .take(candidate_cap.min(remaining_budget))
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
        if trace.decisions >= decision_budget {
            // 决策预算用尽：返回 best-so-far（不是超时，不记 degraded=deadline）
            apply_accepted(
                &decisions,
                cfg,
                &cand_ids,
                &meta,
                hop,
                &mut evidence,
                &mut hop_of,
                &mut p_of,
            )?;
            trace.accepted = evidence.len();
            break;
        }

        let accept_before = evidence.len();
        apply_accepted(
            &decisions,
            cfg,
            &cand_ids,
            &meta,
            hop,
            &mut evidence,
            &mut hop_of,
            &mut p_of,
        )?;
        let accepted_now = evidence.len() - accept_before;
        if accepted_now == 0 {
            break;
        }
        if hop + 1 >= max_hops {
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

    // 先做 MMR/多样性（稀有词召回的候选也要参与），再合并相邻。
    // 最后只调整已返回 8 条的先后：把原查询 top `guard` 钉回最前面，
    // 不丢任何一条，因此补召回（R@10）不被 MRR 修复抵消。
    let evidence = mmr_if_needed(evidence, cfg);
    let evidence = apply_hop_quota(evidence, &hop_of, cfg);
    let hits = merge_adjacent(&evidence, cfg.limit, cfg.per_doc);
    let hits = if rare_terms.is_empty() {
        hits
    } else {
        pin_original_top(hits, &fts, cfg.rare_query_slots)
    };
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

#[allow(clippy::too_many_arguments)]
fn apply_accepted(
    decisions: &[crate::Decision],
    cfg: &SagConfig,
    candidates: &[FusedHit],
    rows: &[Evidence],
    hop: usize,
    evidence: &mut Vec<Evidence>,
    hop_of: &mut std::collections::HashMap<i64, usize>,
    p_of: &mut std::collections::HashMap<i64, f32>,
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
    let order: std::collections::HashMap<i64, (usize, f64, Vec<String>)> = accepted
        .iter()
        .enumerate()
        .map(|(idx, c)| (c.chunk_id, (idx, c.score, c.sources.clone())))
        .collect();
    let mut rows: Vec<Evidence> = rows
        .iter()
        .filter(|row| order.contains_key(&row.chunk_id))
        .cloned()
        .collect();
    rows.sort_by_key(|row| order.get(&row.chunk_id).map(|o| o.0).unwrap_or(usize::MAX));
    for mut row in rows {
        if let Some((_, score, sources)) = order.get(&row.chunk_id) {
            row.score = *score;
            row.sources = sources.clone();
        }
        if evidence.iter().any(|e| e.chunk_id == row.chunk_id) {
            continue;
        }
        hop_of.entry(row.chunk_id).or_insert(hop);
        if let Some(decision) = decisions.iter().find(|d| d.candidate_id == row.chunk_id) {
            p_of.entry(row.chunk_id).or_insert(decision.p);
        }
        evidence.push(row);
    }
    Ok(())
}

/// 只调整已返回结果的先后：把原查询 top `guard` 条钉到最前面。
/// 不增删条目，所以 Recall 不变；MRR 不再被稀有词召回的噪声顶掉。
fn pin_original_top(hits: Vec<Evidence>, fts: &[RankedHit], guard: usize) -> Vec<Evidence> {
    if guard == 0 || hits.len() <= 1 {
        return hits;
    }
    let mut pinned: Vec<Evidence> = Vec::new();
    for hit in fts.iter().take(guard) {
        if let Some(item) = hits.iter().find(|item| item.chunk_id == hit.chunk_id) {
            if !pinned.iter().any(|p| p.chunk_id == item.chunk_id) {
                pinned.push(item.clone());
            }
        }
    }
    if pinned.is_empty() {
        return hits;
    }
    let mut out = pinned;
    for item in hits {
        if !out.iter().any(|p| p.chunk_id == item.chunk_id) {
            out.push(item);
        }
    }
    out
}

/// 最终窗口配额：第一跳先取 `limit - later_hop_slots` 条，后续跳按原顺序补
/// `later_hop_slots` 条，再用剩余证据填满。这样第二跳证据能进窗，但不会像
/// 全量 hop 归一化那样压过第一跳。
fn apply_hop_quota(
    evidence: Vec<Evidence>,
    hop_of: &std::collections::HashMap<i64, usize>,
    cfg: &SagConfig,
) -> Vec<Evidence> {
    if cfg.later_hop_slots == 0 || evidence.len() <= cfg.limit {
        return evidence;
    }
    let later: Vec<Evidence> = evidence
        .iter()
        .filter(|item| hop_of.get(&item.chunk_id).copied().unwrap_or(0) > 0)
        .cloned()
        .collect();
    if later.is_empty() {
        return evidence;
    }
    let reserve = cfg.later_hop_slots.min(cfg.limit / 2).min(later.len());
    let base_keep = cfg.limit.saturating_sub(reserve);
    let mut out: Vec<Evidence> = Vec::with_capacity(cfg.limit);
    let mut used: HashSet<i64> = HashSet::new();
    for item in evidence.iter().take(base_keep) {
        used.insert(item.chunk_id);
        out.push(item.clone());
    }
    for item in later.iter().take(reserve) {
        if used.insert(item.chunk_id) {
            out.push(item.clone());
        }
    }
    for item in evidence.iter() {
        if out.len() >= cfg.limit {
            break;
        }
        if used.insert(item.chunk_id) {
            out.push(item.clone());
        }
    }
    out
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
            source_type: "doc".into(),
            source_id: None,
            doc_id: format!("d{}", id),
            page_no: 1,
            heading: String::new(),
            text: text.to_string(),
            score: 0.0,
            sources: vec!["fts".into()],
        }
    }

    fn test_config(limit: usize) -> SagConfig {
        SagConfig {
            answerability: false,
            dynamic_hops: false,
            rare_query: false,
            ..SagConfig::default().with_limit(limit)
        }
    }

    #[test]
    fn rejects_everything_means_not_found() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索方案"), chunk(2, "知识库索引")]);
        let cfg = test_config(5);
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
        let cfg = test_config(5);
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
            ..test_config(5)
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
    fn small_corpus_routes_to_single_round() {
        let mut src = MemorySource::new(vec![
            chunk(1, "知识库检索方案用 RRF 融合关键词和向量。"),
            chunk(2, "知识库检索里 RRF 融合排序后取前八条。"),
            chunk(3, "记忆分四层，与检索无关。"),
        ]);
        let cfg = SagConfig {
            answerability: false,
            rare_query: false,
            small_corpus_chunks: 200,
            ..SagConfig::default().with_limit(3)
        };
        let out = run(
            &mut src,
            &AcceptAll,
            "知识库检索，RRF 融合怎么排序？",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert_eq!(out.trace.hops, 0);
        assert_eq!(out.trace.decisions, 0);
        assert!(out.found);
    }

    #[test]
    fn answerability_gate_rejects_unknown_english() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索方案"), chunk(2, "知识库索引")]);
        let cfg = SagConfig {
            dynamic_hops: false,
            rare_query: false,
            ..SagConfig::default().with_limit(5)
        };
        let out = run(
            &mut src,
            &AcceptAll,
            "How to deploy a Kubernetes GPU inference cluster",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert!(!out.found);
        assert!(out.hits.is_empty());
        assert_eq!(out.degraded.as_deref(), Some("no-answer"));
        assert_eq!(
            out.trace
                .answerability
                .as_ref()
                .and_then(|a| a.reason.as_deref()),
            Some("latin-oov")
        );
    }

    #[test]
    fn small_corpus_does_not_use_absolute_bm25_floor() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索方案")]);
        let cfg = SagConfig {
            dynamic_hops: false,
            rare_query: false,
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
        assert!(
            out.found,
            "small corpus should not be gated: {:?}",
            out.trace.answerability
        );
    }

    #[test]
    fn dynamic_hops_fast_path_skips_decisions() {
        let mut src = MemorySource::new(vec![chunk(1, "知识库检索方案"), chunk(2, "知识库索引")]);
        let cfg = SagConfig::default().with_limit(5);
        let out = run(
            &mut src,
            &AcceptAll,
            "知识库",
            &cfg,
            &Scope::default(),
            None,
        )
        .unwrap();
        assert!(out.found);
        assert_eq!(out.trace.decisions, 0);
        assert_eq!(out.trace.hops, 0);
    }

    #[test]
    fn rare_terms_skip_function_boundary_bigrams() {
        let stats = QueryStats {
            idf: vec![
                ("以删".into(), 10.0),
                ("删掉".into(), 8.0),
                ("事实".into(), 7.0),
                ("低一".into(), 1.0),
                ("低二".into(), 1.0),
                ("低三".into(), 1.0),
                ("低四".into(), 1.0),
                ("低五".into(), 1.0),
            ],
            total: 3,
            ..QueryStats::default()
        };
        let terms = rare_query_terms_for_ablation(&stats, 8);
        assert!(!terms.contains(&"以删".to_string()));
        assert!(terms.contains(&"删掉".to_string()));
        assert!(terms.contains(&"事实".to_string()));
    }

    #[test]
    fn pin_original_top_keeps_all_hits() {
        let hits = vec![
            chunk(2, "第二跳"),
            chunk(1, "原查询 top1"),
            chunk(3, "其他"),
        ];
        let fts = vec![RankedHit::new(1, 1.0, "fts")];
        let pinned = pin_original_top(hits, &fts, 1);
        assert_eq!(pinned.len(), 3);
        assert_eq!(pinned[0].chunk_id, 1);
        assert!(pinned.iter().any(|h| h.chunk_id == 2));
        assert!(pinned.iter().any(|h| h.chunk_id == 3));
    }

    #[test]
    fn expansion_adds_second_hop_query() {
        let chunks = vec![
            chunk(1, "知识库检索方案用 RRF 融合关键词和向量。"),
            chunk(2, "知识库检索里 RRF 融合排序后取前八条。"),
            chunk(3, "记忆分四层，与检索无关。"),
        ];
        let mut src = MemorySource::new(chunks);
        let cfg = test_config(2);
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
