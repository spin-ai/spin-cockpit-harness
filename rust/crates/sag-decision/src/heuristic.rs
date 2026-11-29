//! 本地启发式决策：不联网、确定性、<1ms。
//!
//! `p` 不是「校准过的概率」，而是一个保守的单调分数：
//! `sigmoid(4 * (0.60·覆盖 + 0.15·标题命中 + 0.15·新颖度 + 0.10·长度先验 - 0.35))`。
//! 没有校准产物时 τ 用 0.5（方案 §6.4）；远程 provider 未过校准闸门就不能取代它。

use sag_core::tokenize::{query_tokens, tokens};
use sag_core::{Decision, DecisionError, DecisionModel, DecisionRequest};
use std::collections::HashSet;

pub const HEURISTIC_PROMPT_VERSION: &str = "heuristic/v1";

#[derive(Debug, Clone, Default)]
pub struct HeuristicModel;

fn token_set(text: &str) -> HashSet<String> {
    tokens(text).into_iter().collect()
}

fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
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

impl DecisionModel for HeuristicModel {
    fn id(&self) -> &str {
        "heuristic"
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let query: Vec<String> = query_tokens(&req.query);
        let query_set: HashSet<String> = query.iter().cloned().collect();
        let evidence_tokens: HashSet<String> =
            req.evidence.iter().flat_map(|text| tokens(text)).collect();

        Ok(req
            .candidates
            .iter()
            .map(|candidate| {
                let text_set = token_set(&candidate.text);
                let covered = if query_set.is_empty() {
                    0.0
                } else {
                    query_set.intersection(&text_set).count() as f64 / query_set.len() as f64
                };
                let heading_set = token_set(&candidate.heading);
                let heading_hit = if !query_set.is_empty() && !heading_set.is_disjoint(&query_set) {
                    1.0
                } else {
                    0.0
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
                let prior = length_prior(candidate.text.chars().count());
                let features = 0.60 * covered + 0.15 * heading_hit + 0.15 * novelty + 0.10 * prior;
                let raw = 4.0 * (features - 0.35);
                let p = sigmoid(raw);
                let p = (p as f32).clamp(0.001, 0.999);
                Decision {
                    candidate_id: candidate.candidate_id,
                    p,
                    label: Some(p >= 0.5),
                    raw: Some((features * 1000.0).round() as f32 / 1000.0),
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
}
