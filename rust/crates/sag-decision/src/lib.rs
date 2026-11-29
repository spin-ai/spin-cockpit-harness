//! 证据必要性决策（方案 §6）。
//!
//! v1 只有本地 `heuristic`：IDF 覆盖 + 标题命中 + 与已选证据的新颖度 + 长度先验，
//! 不联网、<1ms。远程 provider（`host` 回调 / `remote` 预留）**默认关闭**，
//! 没接任何厂商；失败自动回落到 heuristic，并让上层把 `degraded` 记下来。

pub mod fallback;
pub mod heuristic;

pub use fallback::FallbackDecider;
pub use heuristic::HeuristicModel;

/// 决策 provider 的公开枚举：只有 heuristic 是默认开启的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    Heuristic,
    /// Rust → Node 回调（密钥不出 Node）；必须显式开启
    Host,
    /// 预留：Rust 直连（只给评测 CLI），生产包不编译网络客户端
    Remote,
}

impl ProviderKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "heuristic" => Some(ProviderKind::Heuristic),
            "host" | "host-callback" => Some(ProviderKind::Host),
            "remote" | "http-direct" => Some(ProviderKind::Remote),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::Heuristic => "heuristic",
            ProviderKind::Host => "host",
            ProviderKind::Remote => "remote",
        }
    }
}
