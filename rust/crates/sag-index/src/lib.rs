//! SQLite 索引与 SAG 运行表。
//!
//! 单写者规则：v1 里这个 crate 只写影子库 `kb2.db`；`kb.db` 仍由 Node 写。
//! 回退到 Node 时直接删 `kb2.db` 即可（它永远可重建，不是事实源）。

pub mod cache;
pub mod schema;
pub mod store;

pub use cache::{cache_key, now_ms, query_hash, sha256_hex, CachedDecision, RunRecord};
pub use store::{
    cosine, fts5_available, index_guard, open, rebuild_from, unpack_vector, IndexError, IndexStore,
    RebuildReport, Stats, INDEX_OWNER, SCHEMA_VERSION,
};
