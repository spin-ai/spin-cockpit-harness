//! 本地启发式决策：不联网、确定性、<1ms。
//!
//! `p` 不是「校准过的概率」，而是一个保守的单调分数：
//! `sigmoid(4 * (0.60·覆盖 + 0.15·标题命中 + 0.15·新颖度 + 0.10·长度先验 - 0.35))`。
//! 没有校准产物时 τ 用 0.5（方案 §6.4）；远程 provider 未过校准闸门就不能取代它。
//!
//! P3：四个特征抽成 [`Features`]，供 [`super::calibration`] 拟合同一套口径的
//! 2 参数 logistic；`heuristic` 本身保持原有行为（消融基线）。

use sag_core::tokenize::{is_cjk, is_content_term, query_tokens, tokens};
use sag_core::{Decision, DecisionError, DecisionModel, DecisionRequest};
use std::collections::HashSet;

pub const HEURISTIC_PROMPT_VERSION: &str = "heuristic/v2";
/// 特征口径版本：改了 `Features` 的算法或权重就必须升版本，旧校准产物随之失效。
pub const FEATURE_VERSION: &str = "evidence-necessity/v3";

/// 手工权重的原始 logistic 参数：`sigmoid(4·combined − 1.4)`。
pub const HEURISTIC_A: f64 = 4.0;
pub const HEURISTIC_B: f64 = -1.4;

#[derive(Debug, Clone, Default)]
pub struct HeuristicModel;

/// 单个候选的特征；`combined` 是 heuristic 的固定加权和。
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Features {
    /// 查询 token 被候选正文覆盖的比例（有 IDF 时按 IDF 加权）
    pub covered: f64,
    /// 查询里相邻 token 拼接后命中候选的比例（短语/邻近信号）
    pub phrase_hit: f64,
    /// 标题命中（有 IDF 时是标题覆盖的 IDF 占比）
    pub heading_hit: f64,
    /// 查询里 IDF 最高的那批 token 的覆盖率。
    /// 「库里没有答案」的负样本往往只撞到常见 bigram，这一项接近 0；
    /// 没有 IDF 时保持 0，combined 退回未加权口径。
    pub rare_covered: f64,
    /// 与已接受证据的 Jaccard 距离（越新越高）
    pub novelty: f64,
    /// 长度先验（80–1600 字为 1.0）
    pub length_prior: f64,
    /// 是否走了 IDF 口径（决定 combined 的权重）
    pub idf_weighted: bool,
}

impl Features {
    pub fn combined(&self) -> f64 {
        if self.idf_weighted {
            0.35 * self.covered
                + 0.10 * self.phrase_hit
                + 0.10 * self.heading_hit
                + 0.30 * self.rare_covered
                + 0.10 * self.novelty
                + 0.05 * self.length_prior
        } else {
            // 未校准 heuristic 保持 P2 的手工权重（消融基线）：短语特征只进校准模型。
            0.60 * self.covered
                + 0.15 * self.heading_hit
                + 0.15 * self.novelty
                + 0.10 * self.length_prior
        }
    }
}

pub fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

fn token_set(text: &str) -> HashSet<String> {
    tokens(text).into_iter().collect()
}

fn phrase_text(text: &str) -> String {
    text.chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || is_cjk(*ch))
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

fn phrase_hit(query: &[String], text: &str) -> f64 {
    if query.len() < 2 {
        return 0.0;
    }
    let normalized = phrase_text(text);
    let mut total = 0usize;
    let mut hit = 0usize;
    for pair in query.windows(2) {
        total += 1;
        if normalized.contains(&format!("{}{}", pair[0], pair[1])) {
            hit += 1;
        }
    }
    if total == 0 {
        0.0
    } else {
        hit as f64 / total as f64
    }
}

fn length_prior(chars: usize) -> f64 {
    if (80..=1600).contains(&chars) {
        1.0
    } else if chars >= 24 {
        0.6
    } else {
        0.3
    }
}

/// 按候选顺序算特征；校准 CLI 与运行时用同一个函数，禁止各写一套。
///
/// `covered` / `heading_hit` 优先用 query_idf 加权：常见中文 bigram（「什么」「区别」）
/// 的 IDF 低，稀有词（`sag2`、`hnsw`）的 IDF 高，这样「只是撞了停用词」的候选不会
/// 因为覆盖率 0.5 被误判为必要证据。没有 IDF（单测 / mock）时退回未加权覆盖率。
pub fn features(req: &DecisionRequest) -> Vec<(i64, Features)> {
    let query: Vec<String> = query_tokens(&req.query);
    let query_set: HashSet<String> = query.iter().cloned().collect();
    let evidence_tokens: HashSet<String> =
        req.evidence.iter().flat_map(|text| tokens(text)).collect();
    let weight_of: std::collections::HashMap<&str, f64> = req
        .query_idf
        .iter()
        .map(|(token, weight)| (token.as_str(), *weight))
        .collect();
    let total_weight: f64 = if weight_of.is_empty() {
        query_set.len() as f64
    } else {
        query_set
            .iter()
            .map(|token| weight_of.get(token.as_str()).copied().unwrap_or(0.0))
            .sum()
    };
    let weighted_hits = |set: &HashSet<String>, tokens: &HashSet<String>| -> f64 {
        if weight_of.is_empty() {
            tokens.intersection(set).count() as f64
        } else {
            tokens
                .iter()
                .filter(|token| set.contains(*token))
                .map(|token| weight_of.get(token.as_str()).copied().unwrap_or(0.0))
                .sum()
        }
    };
    // 「稀有 token」= 查询里 IDF 排在前 25% 的词；负样本通常一个都覆盖不到。
    let mut idfs: Vec<f64> = req.query_idf.iter().map(|(_, weight)| *weight).collect();
    idfs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let cutoff = if idfs.is_empty() {
        0.0
    } else {
        idfs[((idfs.len() as f64 * 0.75).ceil() as usize).saturating_sub(1)]
    };
    let rare_set: HashSet<String> = req
        .query_idf
        .iter()
        .filter(|(token, weight)| *weight >= cutoff && *weight > 0.0 && is_content_term(token))
        .map(|(token, _)| token.clone())
        .collect();
    let rare_total: f64 = rare_set
        .iter()
        .map(|token| weight_of.get(token.as_str()).copied().unwrap_or(0.0))
        .sum();

    req.candidates
        .iter()
        .map(|candidate| {
            let text_set = token_set(&candidate.text);
            let covered = if total_weight <= 0.0 {
                0.0
            } else {
                (weighted_hits(&query_set, &text_set) / total_weight).clamp(0.0, 1.0)
            };
            let heading_set = token_set(&candidate.heading);
            let heading_hit = if weight_of.is_empty() {
                // 未加权口径保持 P2 的语义：标题命中就是 1，不是覆盖比例
                if !query_set.is_empty() && !heading_set.is_disjoint(&query_set) {
                    1.0
                } else {
                    0.0
                }
            } else if total_weight <= 0.0 {
                0.0
            } else {
                (weighted_hits(&query_set, &heading_set) / total_weight).clamp(0.0, 1.0)
            };
            let novelty = if evidence_tokens.is_empty() {
                1.0
            } else {
                let inter = evidence_tokens.intersection(&text_set).count() as f64;
                let union = evidence_tokens.union(&text_set).count() as f64;
                if union == 0.0 {
                    1.0
                } else {
                    1.0 - inter / union
                }
            };
            let rare_covered = if rare_total <= 0.0 {
                0.0
            } else {
                (weighted_hits(&rare_set, &text_set) / rare_total).clamp(0.0, 1.0)
            };
            let prior = length_prior(candidate.text.chars().count());
            let phrase = phrase_hit(
                &query,
                &format!("{}\n{}", candidate.heading, candidate.text),
            );
            (
                candidate.candidate_id,
                Features {
                    covered,
                    phrase_hit: phrase,
                    heading_hit,
                    rare_covered,
                    novelty,
                    length_prior: prior,
                    idf_weighted: !weight_of.is_empty(),
                },
            )
        })
        .collect()
}

impl DecisionModel for HeuristicModel {
    fn id(&self) -> &str {
        "heuristic"
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        // 消融基线：显式不用 IDF / 稀有词特征，保持 P2 的手工权重与 τ 语义。
        let mut plain = req.clone();
        plain.query_idf.clear();
        Ok(features(&plain)
            .into_iter()
            .map(|(candidate_id, f)| {
                let combined = f.combined();
                let raw = HEURISTIC_A * combined + HEURISTIC_B;
                let p = (sigmoid(raw) as f32).clamp(0.001, 0.999);
                Decision {
                    candidate_id,
                    p,
                    label: Some(p >= 0.5),
                    raw: Some((combined * 1000.0).round() as f32 / 1000.0),
                    provider: "heuristic".to_string(),
                }
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sag_core::Candidate;

    fn req(
        query: &str,
        candidate_text: &str,
        heading: &str,
        evidence: Vec<String>,
    ) -> DecisionRequest {
        DecisionRequest {
            query: query.to_string(),
            evidence,
            candidates: vec![Candidate {
                candidate_id: 1,
                heading: heading.to_string(),
                text: candidate_text.to_string(),
                score: 1.0,
            }],
            query_idf: vec![],
        }
    }

    #[test]
    fn relevant_candidate_above_tau() {
        let r = req(
            "知识库的检索是怎么融合的",
            "知识库检索用 RRF 融合关键词与向量召回。",
            "检索与引用",
            vec![],
        );
        let d = &HeuristicModel.score(&r).unwrap()[0];
        assert!(d.p >= 0.5, "p={}", d.p);
        assert_eq!(d.label, Some(true));
        assert_eq!(d.provider, "heuristic");
    }

    #[test]
    fn unrelated_candidate_below_tau() {
        let r = req(
            "How to deploy a Kubernetes GPU inference cluster",
            "知识库检索用 RRF 融合关键词与向量召回。",
            "检索",
            vec![],
        );
        let d = &HeuristicModel.score(&r).unwrap()[0];
        assert!(d.p < 0.5, "p={}", d.p);
        assert_eq!(d.label, Some(false));
    }

    #[test]
    fn novelty_penalises_repeat_of_evidence() {
        let text = "知识库检索用 RRF 融合关键词与向量召回。";
        let fresh = HeuristicModel
            .score(&req(
                "知识库检索",
                text,
                "检索",
                vec!["完全不相关的一段证据".to_string()],
            ))
            .unwrap()[0]
            .p;
        let repeated = HeuristicModel
            .score(&req("知识库检索", text, "检索", vec![text.to_string()]))
            .unwrap()[0]
            .p;
        assert!(repeated < fresh, "repeated={repeated} fresh={fresh}");
    }

    #[test]
    fn deterministic_scores() {
        let r = req("检索", "知识库检索方案", "", vec![]);
        let a = HeuristicModel.score(&r).unwrap()[0].p;
        let b = HeuristicModel.score(&r).unwrap()[0].p;
        assert_eq!(a, b);
    }

    #[test]
    fn idf_weighting_downweights_common_terms() {
        // query 里既有一个常见 bigram（「区别」）也有一个稀有词（`sag2`）；
        // 只撞到常见词的候选覆盖率应显著低于撞到稀有词的候选
        let mut common = DecisionRequest {
            query: "sag2 与 node 有什么区别".into(),
            evidence: vec![],
            candidates: vec![Candidate {
                candidate_id: 1,
                heading: "".into(),
                text: "这里解释两种实现的区别。".into(),
                score: 1.0,
            }],
            query_idf: vec![
                ("区别".into(), 0.2),
                ("sag2".into(), 3.0),
                ("node".into(), 1.0),
                ("什么".into(), 0.1),
            ],
        };
        let rare = DecisionRequest {
            candidates: vec![Candidate {
                candidate_id: 1,
                heading: "".into(),
                text: "sag2 的 sidecar 与 node 检索的差异。".into(),
                score: 1.0,
            }],
            ..common.clone()
        };
        let common_score = features(&common)[0].1.covered;
        let rare_score = features(&rare)[0].1.covered;
        assert!(common_score < 0.2, "common={common_score}");
        assert!(rare_score > 0.6, "rare={rare_score}");
        common.query_idf.clear();
        let unweighted = features(&common)[0].1.covered;
        assert!(unweighted > common_score, "unweighted={unweighted}");
    }

    #[test]
    fn features_are_bounded() {
        let f = features(&req(
            "知识库检索 RRF",
            "知识库检索用 RRF 融合关键词与向量召回，并在候选集内取引用。",
            "检索",
            vec![],
        ))[0]
            .1;
        assert!((0.0..=1.0).contains(&f.covered));
        assert!((0.0..=1.0).contains(&f.phrase_hit));
        assert!((0.0..=1.0).contains(&f.heading_hit));
        assert!((0.0..=1.0).contains(&f.rare_covered));
        assert_eq!(f.novelty, 1.0);
        assert!(!f.idf_weighted);
        assert!((0.0..=1.0).contains(&f.combined()));
    }
}
