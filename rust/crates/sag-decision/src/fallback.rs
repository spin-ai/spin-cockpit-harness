//! 决策 provider 的失败回落：远程/回调不可用时用 heuristic 出结果，不把整次检索拖死。

use crate::heuristic::HeuristicModel;
use sag_core::{Decision, DecisionError, DecisionModel, DecisionRequest};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

pub struct FallbackDecider {
    id: String,
    primary: Box<dyn DecisionModel>,
    fallback: HeuristicModel,
    used_fallback: AtomicBool,
    failures: AtomicU64,
}

impl FallbackDecider {
    pub fn new(primary: Box<dyn DecisionModel>) -> Self {
        let id = format!("{}+fallback:heuristic", primary.id());
        Self {
            id,
            primary,
            fallback: HeuristicModel,
            used_fallback: AtomicBool::new(false),
            failures: AtomicU64::new(0),
        }
    }

    /// 本次查询是否发生了回落（上层写进 `degraded=decision-error`）。
    pub fn took_fallback(&self) -> bool {
        self.used_fallback.load(Ordering::Relaxed)
    }

    pub fn failures(&self) -> u64 {
        self.failures.load(Ordering::Relaxed)
    }

    pub fn reset(&self) {
        self.used_fallback.store(false, Ordering::Relaxed);
    }
}

impl DecisionModel for FallbackDecider {
    fn id(&self) -> &str {
        &self.id
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        match self.primary.score(req) {
            Ok(decisions) => Ok(decisions),
            Err(_) => {
                self.used_fallback.store(true, Ordering::Relaxed);
                self.failures.fetch_add(1, Ordering::Relaxed);
                self.fallback.score(req)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sag_core::Candidate;

    struct Broken;
    impl DecisionModel for Broken {
        fn id(&self) -> &str {
            "broken"
        }
        fn score(&self, _req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
            Err(DecisionError::Provider("boom".into()))
        }
    }

    #[test]
    fn falls_back_to_heuristic() {
        let decider = FallbackDecider::new(Box::new(Broken));
        let request = DecisionRequest {
            query: "知识库检索".into(),
            evidence: vec![],
            candidates: vec![Candidate {
                candidate_id: 7,
                heading: "检索".into(),
                text: "知识库检索用 RRF 融合。".into(),
                score: 1.0,
            }],
            query_idf: vec![],
        };
        let decisions = decider.score(&request).unwrap();
        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].candidate_id, 7);
        assert!(decider.took_fallback());
        assert_eq!(decider.failures(), 1);
    }
}
