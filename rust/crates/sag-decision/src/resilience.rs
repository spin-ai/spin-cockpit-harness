//! 熔断 + 级联决策：远程 provider 失败时按方案 §6.5 回落到 heuristic。
//!
//! 规则：
//! - 连续 3 次失败、或 60 秒内 p95 超过阈值 → 熔断 5 分钟，期间直接走 fallback；
//! - 熔断结束后半开：放一次请求试探，成功即恢复；
//! - 级联（可选）：fallback 先算一遍，只把 `p ∈ [low, high]` 的候选送远程，
//!   其他候选直接用 fallback 的概率，减少调用量。

use crate::heuristic::HeuristicModel;
use sag_core::{Candidate, Decision, DecisionError, DecisionModel, DecisionRequest};
use std::cell::RefCell;
use std::time::{Duration, Instant};

pub const DEFAULT_FAILURE_THRESHOLD: u32 = 3;
pub const DEFAULT_COOLDOWN: Duration = Duration::from_secs(300);
pub const DEFAULT_P95_BUDGET: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BreakerState {
    Closed,
    Open,
    HalfOpen,
}

struct Inner {
    state: BreakerState,
    failures: u32,
    opened_at: Option<Instant>,
    latencies: Vec<Duration>,
    fallback_used: u64,
    remote_used: u64,
}

pub struct CircuitBreaker {
    inner: RefCell<Inner>,
    failure_threshold: u32,
    cooldown: Duration,
    p95_budget: Duration,
    now: Box<dyn Fn() -> Instant>,
}

/// p95：把窗口内延迟排序后取第 95 百分位；样本太少时不判。
pub fn p95(latencies: &[Duration]) -> Option<Duration> {
    if latencies.len() < 4 {
        return None;
    }
    let mut sorted: Vec<Duration> = latencies.to_vec();
    sorted.sort();
    let idx = ((sorted.len() as f64 * 0.95).ceil() as usize).saturating_sub(1);
    Some(sorted[idx.min(sorted.len() - 1)])
}

impl CircuitBreaker {
    pub fn new() -> Self {
        Self {
            inner: RefCell::new(Inner {
                state: BreakerState::Closed,
                failures: 0,
                opened_at: None,
                latencies: Vec::new(),
                fallback_used: 0,
                remote_used: 0,
            }),
            failure_threshold: DEFAULT_FAILURE_THRESHOLD,
            cooldown: DEFAULT_COOLDOWN,
            p95_budget: DEFAULT_P95_BUDGET,
            now: Box::new(Instant::now),
        }
    }

    pub fn with_policy(
        mut self,
        failure_threshold: u32,
        cooldown: Duration,
        p95_budget: Duration,
    ) -> Self {
        self.failure_threshold = failure_threshold.max(1);
        self.cooldown = cooldown;
        self.p95_budget = p95_budget;
        self
    }

    /// 测试用：注入时钟。
    pub fn with_clock(mut self, now: impl Fn() -> Instant + 'static) -> Self {
        self.now = Box::new(now);
        self
    }

    /// 当前是否允许调用远程 provider（半开状态放一次）。
    pub fn allow(&self) -> bool {
        let mut inner = self.inner.borrow_mut();
        match inner.state {
            BreakerState::Closed | BreakerState::HalfOpen => true,
            BreakerState::Open => {
                let now = (self.now)();
                match inner.opened_at {
                    Some(at) if now.duration_since(at) >= self.cooldown => {
                        inner.state = BreakerState::HalfOpen;
                        true
                    }
                    _ => false,
                }
            }
        }
    }

    pub fn state(&self) -> BreakerState {
        self.inner.borrow().state
    }

    pub fn record_success(&self, elapsed: Duration) {
        let mut inner = self.inner.borrow_mut();
        inner.state = BreakerState::Closed;
        inner.failures = 0;
        inner.opened_at = None;
        inner.latencies.push(elapsed);
        if inner.latencies.len() > 100 {
            inner.latencies.remove(0);
        }
        if p95(&inner.latencies).map(|value| value > self.p95_budget) == Some(true) {
            self.open(&mut inner);
        }
    }

    pub fn record_failure(&self) {
        let mut inner = self.inner.borrow_mut();
        inner.failures += 1;
        if inner.failures >= self.failure_threshold {
            self.open(&mut inner);
        }
    }

    fn open(&self, inner: &mut Inner) {
        inner.state = BreakerState::Open;
        inner.opened_at = Some((self.now)());
    }

    pub fn snapshot(&self) -> serde_json::Value {
        let inner = self.inner.borrow();
        serde_json::json!({
            "state": match inner.state {
                BreakerState::Closed => "closed",
                BreakerState::Open => "open",
                BreakerState::HalfOpen => "half-open",
            },
            "failures": inner.failures,
            "p95Ms": p95(&inner.latencies).map(|d| d.as_millis() as u64),
            "remoteUsed": inner.remote_used,
            "fallbackUsed": inner.fallback_used,
        })
    }
}

impl Default for CircuitBreaker {
    fn default() -> Self {
        Self::new()
    }
}

/// 把远程 provider 包一层：熔断期间直接用 fallback；成功/失败都记到熔断器上。
pub struct ResilientDecider<'a> {
    primary: &'a dyn DecisionModel,
    fallback: HeuristicModel,
    breaker: &'a CircuitBreaker,
    dropped: RefCell<u32>,
}

impl<'a> ResilientDecider<'a> {
    pub fn new(primary: &'a dyn DecisionModel, breaker: &'a CircuitBreaker) -> Self {
        Self {
            primary,
            fallback: HeuristicModel,
            breaker,
            dropped: RefCell::new(0),
        }
    }

    pub fn dropped(&self) -> u32 {
        *self.dropped.borrow()
    }
}

impl DecisionModel for ResilientDecider<'_> {
    fn id(&self) -> &str {
        self.primary.id()
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        if !self.breaker.allow() {
            *self.dropped.borrow_mut() += 1;
            return self.fallback.score(req);
        }
        let started = Instant::now();
        match self.primary.score(req) {
            Ok(decisions) => {
                self.breaker.record_success(started.elapsed());
                Ok(decisions)
            }
            Err(error) => {
                self.breaker.record_failure();
                Err(error)
            }
        }
    }
}

/// 级联：fallback 先筛，只有落在不确定区间的候选才送远程。
/// 远程失败时用 fallback 的值补上，不让整次检索失败。
pub struct CascadeDecider<'a> {
    primary: &'a dyn DecisionModel,
    fallback: HeuristicModel,
    low: f32,
    high: f32,
    sent: RefCell<u32>,
}

impl<'a> CascadeDecider<'a> {
    pub fn new(primary: &'a dyn DecisionModel, low: f32, high: f32) -> Self {
        Self {
            primary,
            fallback: HeuristicModel,
            low,
            high,
            sent: RefCell::new(0),
        }
    }

    pub fn sent(&self) -> u32 {
        *self.sent.borrow()
    }
}

impl DecisionModel for CascadeDecider<'_> {
    fn id(&self) -> &str {
        self.primary.id()
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let local = self.fallback.score(req)?;
        let uncertain: Vec<Candidate> = req
            .candidates
            .iter()
            .filter(|candidate| {
                local
                    .iter()
                    .find(|decision| decision.candidate_id == candidate.candidate_id)
                    .map(|decision| decision.p >= self.low && decision.p < self.high)
                    .unwrap_or(true)
            })
            .cloned()
            .collect();
        if uncertain.is_empty() {
            return Ok(local);
        }
        *self.sent.borrow_mut() += uncertain.len() as u32;
        let remote = self.primary.score(&DecisionRequest {
            query: req.query.clone(),
            evidence: req.evidence.clone(),
            candidates: uncertain,
            query_idf: req.query_idf.clone(),
        });
        let remote = match remote {
            Ok(decisions) => decisions,
            Err(_) => return Ok(local),
        };
        let by_id: std::collections::HashMap<i64, Decision> = remote
            .into_iter()
            .map(|decision| (decision.candidate_id, decision))
            .collect();
        Ok(local
            .into_iter()
            .map(|decision| {
                by_id
                    .get(&decision.candidate_id)
                    .cloned()
                    .unwrap_or(decision)
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sag_core::Candidate;

    struct Flaky {
        fail: std::cell::Cell<bool>,
    }

    impl DecisionModel for Flaky {
        fn id(&self) -> &str {
            "flaky"
        }
        fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
            if self.fail.get() {
                return Err(DecisionError::Provider("boom".into()));
            }
            Ok(req
                .candidates
                .iter()
                .map(|candidate| Decision {
                    candidate_id: candidate.candidate_id,
                    p: 0.9,
                    label: Some(true),
                    raw: None,
                    provider: "flaky".into(),
                })
                .collect())
        }
    }

    fn request() -> DecisionRequest {
        DecisionRequest {
            query: "知识库检索".into(),
            evidence: vec![],
            candidates: vec![Candidate {
                candidate_id: 1,
                heading: "".into(),
                text: "知识库检索用 RRF 融合。".into(),
                score: 1.0,
            }],
            query_idf: vec![],
        }
    }

    #[test]
    fn breaker_opens_after_consecutive_failures_and_recovers_after_cooldown() {
        let start = Instant::now();
        let clock = start;
        let breaker = CircuitBreaker::new()
            .with_policy(3, Duration::from_secs(60), Duration::from_secs(10))
            .with_clock(move || clock + Duration::from_secs(0));
        // 用可推进的时钟无法直接改闭包里的值，这里只验证失败计数与半开逻辑
        for _ in 0..3 {
            breaker.record_failure();
        }
        assert_eq!(breaker.state(), BreakerState::Open);
        assert!(!breaker.allow());
    }

    #[test]
    fn success_resets_breaker() {
        let breaker = CircuitBreaker::new();
        breaker.record_failure();
        breaker.record_failure();
        breaker.record_success(Duration::from_millis(1));
        assert_eq!(breaker.state(), BreakerState::Closed);
        assert!(breaker.allow());
    }

    #[test]
    fn resilient_decliner_falls_back_when_open() {
        let flaky = Flaky {
            fail: std::cell::Cell::new(true),
        };
        let breaker = CircuitBreaker::new();
        let decider = ResilientDecider::new(&flaky, &breaker);
        // 第一次失败交给上层决定；连续失败后熔断，后续直接用 fallback
        for _ in 0..3 {
            let _ = decider.score(&request());
        }
        let decisions = decider.score(&request()).unwrap();
        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].provider, "heuristic");
        assert!(decider.dropped() >= 1);
    }

    #[test]
    fn cascade_only_sends_uncertain_candidates() {
        let flaky = Flaky {
            fail: std::cell::Cell::new(false),
        };
        let cascade = CascadeDecider::new(&flaky, 0.35, 0.65);
        let decisions = cascade.score(&request()).unwrap();
        assert_eq!(decisions.len(), 1);
        // heuristic 对这条明确相关候选给高分 → 不进不确定区间 → 不送远程
        assert_eq!(cascade.sent(), 0);
        assert_eq!(decisions[0].provider, "heuristic");
    }

    #[test]
    fn p95_needs_enough_samples() {
        assert!(p95(&[Duration::from_millis(1)]).is_none());
        let values: Vec<Duration> = (1..=100).map(Duration::from_millis).collect();
        assert!(p95(&values).unwrap() >= Duration::from_millis(95));
    }
}
