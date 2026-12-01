//! SAG2 检索内核：分词、分块、RRF、查询扩展、多样性、决策循环。
//!
//! 这一层不碰 SQLite、不碰网络、不碰进程：`sag-index` 提供候选来源，`sag-decision` 提供决策模型。

pub mod chunk;
pub mod diversity;
pub mod expand;
pub mod rrf;
pub mod sag2;
pub mod tokenize;

use serde::{Deserialize, Serialize};

pub use chunk::{chunk_pages, Chunk, ChunkConfig, Page, CHUNKER_VERSION};
pub use tokenize::TOKENIZER_VERSION;

/// 单轮召回的排序项（BM25 / 向量）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RankedHit {
    pub chunk_id: i64,
    pub score: f64,
    pub source: String,
}

impl RankedHit {
    pub fn new(chunk_id: i64, score: f64, source: &str) -> Self {
        Self {
            chunk_id,
            score,
            source: source.to_string(),
        }
    }
}

/// 证据/结果里的 chunk 全量信息；引用定位只认这些字段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Evidence {
    pub chunk_id: i64,
    pub doc_id: String,
    pub page_no: i64,
    pub heading: String,
    pub text: String,
    /// `doc`（资料）/ `page`（Wiki 页面）/ `source`（Wiki 资料原文）
    #[serde(default = "default_source_type")]
    pub source_type: String,
    #[serde(default)]
    pub source_id: Option<String>,
    pub score: f64,
    pub sources: Vec<String>,
}

fn default_source_type() -> String {
    "doc".to_string()
}

/// 检索范围（库 / 指定资料 / 来源类型）。
///
/// v5 起 `source_types` 用来把 Wiki 页面与资料分到同一份索引里再分开检索；
/// 空数组 = 全部来源（与 Node `ftsSearch` 的行为一致）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Scope {
    pub kb: Option<String>,
    pub doc_ids: Vec<String>,
    #[serde(default)]
    pub source_types: Vec<String>,
}

/// 候选来源（由 `sag-index` 实现；单测用内存实现）。
pub trait CandidateSource {
    fn bm25(&mut self, expr: &str, limit: usize, scope: &Scope) -> Result<Vec<RankedHit>, String>;
    fn vector(
        &mut self,
        query_vec: &[f32],
        limit: usize,
        scope: &Scope,
    ) -> Result<Vec<RankedHit>, String>;
    fn evidence(&mut self, ids: &[i64]) -> Result<Vec<Evidence>, String>;
    /// 词项出现在多少个 chunk 里（FTS5 的 chunk 频率，用于扩展词的 IDF）。
    fn doc_freq(&mut self, term: &str) -> Result<u32, String>;
    fn chunk_count(&mut self) -> Result<usize, String>;
    /// 还没有向量的 chunk 数（默认 0：内存实现 / 单测不在意向量完整性）。
    fn vector_gap(&mut self) -> Result<i64, String> {
        Ok(0)
    }
}

/// 决策层的输入：问题 + 已接受证据摘要 + 本跳候选。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Candidate {
    pub candidate_id: i64,
    pub heading: String,
    pub text: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecisionRequest {
    pub query: String,
    pub evidence: Vec<String>,
    pub candidates: Vec<Candidate>,
    /// 查询 token 的 IDF（由 `sag-index` 的 df 现算，sidecar 内缓存）。
    /// 空数组时特征退回「未加权覆盖率」，单测与 mock provider 不必提供。
    #[serde(default)]
    pub query_idf: Vec<(String, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Decision {
    pub candidate_id: i64,
    /// 校准后的概率（远程 provider 未校准时记 `unknown`，不假装校准）
    pub p: f32,
    pub label: Option<bool>,
    pub raw: Option<f32>,
    pub provider: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum DecisionError {
    /// provider 未配置 / 被显式关闭
    Unavailable(String),
    /// 超时（预算用尽）
    Timeout,
    /// provider 自身失败
    Provider(String),
}

impl std::fmt::Display for DecisionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DecisionError::Unavailable(m) => write!(f, "unavailable: {m}"),
            DecisionError::Timeout => write!(f, "timeout"),
            DecisionError::Provider(m) => write!(f, "provider: {m}"),
        }
    }
}

/// 决策模型。
///
/// 与方法签名里的 `Send + Sync` 相比这里刻意**没有**加线程约束：v1 的检索循环是单线程，
/// 远程 provider 要在同一个循环里读写 stdio（host 回调）；加 `Send + Sync` 就得用
/// `unsafe impl` 或把 stdio 搬进另一层，收益为零。P4 之后若要做并发查询，再把 provider
/// 放进线程池、用 channel 收敛回调。
pub trait DecisionModel {
    fn id(&self) -> &str;
    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError>;
}
