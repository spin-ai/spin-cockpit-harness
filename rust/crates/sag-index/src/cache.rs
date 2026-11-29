//! 决策缓存（方案 §6.5）：key = provider|model|prompt_version|query_hash|chunk_hash|context_hash。
//!
//! - TTL 默认 7 天；LRU 上限 5 万条（按 `created_at` 清理最旧的）。
//! - 只缓存 `p` 与 label，不缓存正文；`raw` 只存可序列化的原始分数。
//! - 远程 provider 未完成校准时仍然缓存，但 label 记 `unknown`，不假装校准。

use crate::store::{IndexError, IndexStore};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct CachedDecision {
    pub p: f32,
    pub label: Option<bool>,
}

pub fn sha256_hex(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn query_hash(query: &str) -> String {
    sha256_hex(query).chars().take(32).collect()
}

#[allow(clippy::too_many_arguments)]
pub fn cache_key(
    provider: &str,
    model: &str,
    prompt_version: &str,
    query_hash: &str,
    chunk_hash: &str,
    context_hash: &str,
) -> String {
    sha256_hex(&format!(
        "{provider}|{model}|{prompt_version}|{query_hash}|{chunk_hash}|{context_hash}"
    ))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl IndexStore {
    pub fn cache_get(&self, key: &str) -> Result<Option<CachedDecision>, IndexError> {
        let now = now_ms();
        let mut stmt = self.conn.prepare(
            "SELECT p, label FROM sag_decision_cache WHERE key = ?1 AND expires_at > ?2",
        )?;
        let mut rows = stmt.query([key, &now.to_string()])?;
        if let Some(row) = rows.next()? {
            let p: f64 = row.get(0)?;
            let label: Option<String> = row.get(1)?;
            return Ok(Some(CachedDecision {
                p: p as f32,
                label: match label.as_deref() {
                    Some("necessary") => Some(true),
                    Some("not") => Some(false),
                    _ => None,
                },
            }));
        }
        Ok(None)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn cache_put(
        &self,
        key: &str,
        provider: &str,
        model: &str,
        p: f32,
        label: Option<bool>,
        raw: Option<&str>,
        ttl_secs: i64,
    ) -> Result<(), IndexError> {
        let created = now_ms();
        let label = match label {
            Some(true) => Some("necessary"),
            Some(false) => Some("not"),
            None => Some("unknown"),
        };
        self.conn.execute(
            "INSERT INTO sag_decision_cache(key, provider, model, p, label, raw, created_at, expires_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(key) DO UPDATE SET p = excluded.p, label = excluded.label,
               raw = excluded.raw, created_at = excluded.created_at, expires_at = excluded.expires_at",
            rusqlite::params![key, provider, model, p as f64, label, raw, created, created + ttl_secs * 1000],
        )?;
        Ok(())
    }

    /// 过期 + 超上限清理：先删过期，再按 created_at 从旧到新删到上限以内。
    pub fn cache_prune(&self, max_entries: i64) -> Result<i64, IndexError> {
        let now = now_ms();
        let mut removed = self.conn.execute(
            "DELETE FROM sag_decision_cache WHERE expires_at <= ?1",
            [now],
        )? as i64;
        let total: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM sag_decision_cache", [], |r| r.get(0))?;
        if total > max_entries {
            removed += self.conn.execute(
                "DELETE FROM sag_decision_cache WHERE key IN (
                   SELECT key FROM sag_decision_cache ORDER BY created_at ASC LIMIT ?1)",
                [total - max_entries],
            )? as i64;
        }
        Ok(removed)
    }
}

#[derive(Debug, Clone)]
pub struct RunRecord {
    pub id: String,
    pub query_hash: String,
    pub strategy: String,
    pub provider: String,
    pub hops: usize,
    pub decisions: usize,
    pub accepted: usize,
    pub latency_ms: u64,
    pub degraded: Option<String>,
    pub trace_json: Option<String>,
}

impl IndexStore {
    pub fn record_run(&self, run: &RunRecord) -> Result<(), IndexError> {
        self.conn.execute(
            "INSERT OR REPLACE INTO sag_runs(id, query_hash, strategy, provider, hops, decisions,
               accepted, latency_ms, degraded, trace_json, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            rusqlite::params![
                run.id,
                run.query_hash,
                run.strategy,
                run.provider,
                run.hops as i64,
                run.decisions as i64,
                run.accepted as i64,
                run.latency_ms as i64,
                run.degraded,
                run.trace_json,
                now_ms()
            ],
        )?;
        Ok(())
    }

    /// 保留 7 天 / 1000 条（方案 §4.1）；用户可清空。
    pub fn purge_runs(&self, keep_days: i64, keep_max: i64) -> Result<i64, IndexError> {
        let cutoff = now_ms() - keep_days * 24 * 3600 * 1000;
        let mut removed = self
            .conn
            .execute("DELETE FROM sag_runs WHERE created_at < ?1", [cutoff])?
            as i64;
        let total: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM sag_runs", [], |r| r.get(0))?;
        if total > keep_max {
            removed += self.conn.execute(
                "DELETE FROM sag_runs WHERE id IN (SELECT id FROM sag_runs ORDER BY created_at ASC LIMIT ?1)",
                [total - keep_max],
            )? as i64;
        }
        Ok(removed)
    }

    pub fn clear_runs(&self) -> Result<(), IndexError> {
        self.conn.execute("DELETE FROM sag_runs", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open;
    use std::path::PathBuf;

    fn temp_db(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sagd-test-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("kb2.db")
    }

    #[test]
    fn cache_roundtrip_and_ttl() {
        let path = temp_db("cache");
        let store = open(&path).unwrap();
        let key = cache_key("heuristic", "v1", "p1", "qh", "ch", "ctx");
        assert!(store.cache_get(&key).unwrap().is_none());
        store
            .cache_put(&key, "heuristic", "v1", 0.72, Some(true), None, 60)
            .unwrap();
        let hit = store.cache_get(&key).unwrap().unwrap();
        assert!((hit.p - 0.72).abs() < 1e-5);
        assert_eq!(hit.label, Some(true));
        // 过期后读不到
        store
            .cache_put(&key, "heuristic", "v1", 0.1, None, None, -1)
            .unwrap();
        assert!(store.cache_get(&key).unwrap().is_none());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn cache_prune_keeps_newest() {
        let path = temp_db("prune");
        let store = open(&path).unwrap();
        for i in 0..5 {
            let key = format!("k{i}");
            store
                .cache_put(&key, "p", "m", 0.5, None, None, 3600)
                .unwrap();
        }
        assert_eq!(store.cache_prune(2).unwrap(), 3);
        let total: i64 = store
            .conn
            .query_row("SELECT COUNT(*) FROM sag_decision_cache", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 2);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn run_records_purge() {
        let path = temp_db("runs");
        let store = open(&path).unwrap();
        for i in 0..3 {
            store
                .record_run(&RunRecord {
                    id: format!("r{i}"),
                    query_hash: "q".into(),
                    strategy: "sag2-local".into(),
                    provider: "heuristic".into(),
                    hops: 1,
                    decisions: 4,
                    accepted: 2,
                    latency_ms: 3,
                    degraded: None,
                    trace_json: None,
                })
                .unwrap();
        }
        assert_eq!(store.purge_runs(7, 2).unwrap(), 1);
        store.clear_runs().unwrap();
        let total: i64 = store
            .conn
            .query_row("SELECT COUNT(*) FROM sag_runs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 0);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
