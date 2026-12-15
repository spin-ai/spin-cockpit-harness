//! 证据必要性决策（方案 §6）。
//!
//! v1 只有本地 `heuristic`：IDF 覆盖 + 标题命中 + 与已选证据的新颖度 + 长度先验，
//! 不联网、<1ms。远程 provider（`host` 回调 / `remote` 预留）**默认关闭**，
//! 没接任何厂商；失败自动回落到 heuristic，并让上层把 `degraded` 记下来。
//!
//! P3 起 heuristic 的四个特征可以交给 [`calibration`] 拟合一个 2 参数 logistic
//! （`p = sigmoid(a·combined + b)`）。特征口径固定为 [`FEATURE_VERSION`]，校准产物
//! 与特征版本不匹配就拒绝加载。

pub mod calibration;
pub mod fallback;
pub mod heuristic;
pub mod resilience;

pub use calibration::{Artifact, CalibrationPair, LogisticModel, Metrics, Params};
pub use fallback::FallbackDecider;
pub use heuristic::{features, Features, HeuristicModel, FEATURE_VERSION};
pub use resilience::{BreakerState, CascadeDecider, CircuitBreaker, ResilientDecider};

/// 决策 provider 的公开枚举：只有 heuristic 是默认开启的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    /// 本地启发式；有 `heuristic` 校准产物时用校准后的 2 参数 logistic
    Heuristic,
    /// 显式绕过校准产物，用原始手工权重（消融用，不用于生产）
    HeuristicUncalibrated,
    /// Rust → Node 回调（密钥不出 Node）；必须显式开启且已有校准产物
    Host,
    /// Rust → Node 回调 → 本地 Divina（Jev-compatible System One）决策模型；需校准产物
    Divina,
    /// 本地 Divina 未校准消融（测试/联调用；默认不启用）
    DivinaUncalibrated,
    /// 预留：Rust 直连（只给评测 CLI），生产包不编译网络客户端
    Remote,
}

impl ProviderKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "heuristic" => Some(ProviderKind::Heuristic),
            "heuristic-uncalibrated" => Some(ProviderKind::HeuristicUncalibrated),
            "host" | "host-callback" => Some(ProviderKind::Host),
            "divina" => Some(ProviderKind::Divina),
            "divina-uncalibrated" => Some(ProviderKind::DivinaUncalibrated),
            "remote" | "http-direct" => Some(ProviderKind::Remote),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::Heuristic => "heuristic",
            ProviderKind::HeuristicUncalibrated => "heuristic-uncalibrated",
            ProviderKind::Host => "host",
            ProviderKind::Divina => "divina",
            ProviderKind::DivinaUncalibrated => "divina-uncalibrated",
            ProviderKind::Remote => "remote",
        }
    }

    /// 远程/回调 provider 必须先在本地校准集上过闸门（方案 §6.3 / §6.4）。
    pub fn requires_calibration(self) -> bool {
        matches!(self, ProviderKind::Host | ProviderKind::Divina | ProviderKind::Remote)
    }
}
