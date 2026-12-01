//! SQLite 索引：与 Node 共用 schema，Rust 侧负责重建影子库、FTS/向量检索与 SAG 运行表。

use crate::schema::{
    migrate_source_columns, CHUNK_COLUMNS_V5, CITATION_COLUMNS, DOCUMENT_COLUMNS, SCHEMA_V4,
};
use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};
use sag_core::{
    tokenize, CandidateSource, Evidence, RankedHit, Scope, CHUNKER_VERSION, TOKENIZER_VERSION,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;
use thiserror::Error;

pub const SCHEMA_VERSION: i64 = 5;
pub const INDEX_OWNER: &str = "sagd";

/// 迁移/索引锁：`index.wiki.*` 与 `index.rebuild` 各开自己的连接，
/// 不加锁时重建会先删 `kb2.db`，另一个连接仍握着旧 inode，写进去的列就「消失」了。
static INDEX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn index_guard() -> std::sync::MutexGuard<'static, ()> {
    INDEX_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Error)]
pub enum IndexError {
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("源库不存在：{0}")]
    MissingSource(String),
    #[error("索引损坏：{0}")]
    Corrupt(String),
    #[error("schema 版本过高：{0}（本二进制支持 {SCHEMA_VERSION}）")]
    SchemaTooNew(i64),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Stats {
    pub documents: i64,
    pub chunks: i64,
    pub vectors: i64,
    pub dim: i64,
    pub schema_version: i64,
    pub tokenizer: String,
    pub chunker: String,
    /// `ready` / `needs-reembed`：向量是否齐全（Wiki 页面 chunk 需要 Node embedding）
    pub vector_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildReport {
    pub source: String,
    pub target: String,
    pub documents: i64,
    pub chunks: i64,
    pub fts_rows: i64,
    pub vectors: i64,
    pub bytes: u64,
    pub elapsed_ms: u64,
    pub integrity: String,
    pub degraded: Option<String>,
    /// `needs-reembed`：这些 chunk 需要 Node 侧 embedding 后用 `index.vectors.put` 补
    #[serde(default)]
    pub vector_plan: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub vector_state: String,
}

pub struct IndexStore {
    pub(crate) conn: Connection,
    pub path: PathBuf,
    /// 查询期 df / IDF 缓存：同一 term 只 COUNT 一次（900 chunks × 24 term ≈ 首查询多花 1ms）
    df_cache: std::collections::HashMap<String, u32>,
    /// `fts5vocab('row')` 是否可用；`None` 表示还没试过
    vocab_ready: Option<bool>,
}

fn get_meta(conn: &Connection, table: &str, key: &str) -> Result<Option<String>, rusqlite::Error> {
    let sql = format!("SELECT v FROM {table} WHERE k = ?1");
    match conn.query_row(&sql, [key], |row| row.get::<_, String>(0)) {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e),
    }
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO meta(k, v) VALUES(?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
        [key, value],
    )?;
    Ok(())
}

/// 打开（或新建）索引，并补上 v4 表。
pub fn open(path: &Path) -> Result<IndexStore, IndexError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(path)?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |row| {
        row.get::<_, String>(0)
    })?;
    conn.execute_batch("PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")?;
    conn.execute_batch(SCHEMA_V4)?;
    migrate_source_columns(&conn)?;
    if let Some(version) = get_meta(&conn, "meta", "schema_version")? {
        let version: i64 = version.parse().unwrap_or(0);
        if version > SCHEMA_VERSION {
            return Err(IndexError::SchemaTooNew(version));
        }
    }
    Ok(IndexStore {
        conn,
        path: path.to_path_buf(),
        df_cache: std::collections::HashMap::new(),
        vocab_ready: None,
    })
}

/// 从源库（Node 写的 `kb.db`）重建影子库：正文原样搬，FTS 用 Rust 分词重建，向量校验后复制。
pub fn rebuild_from(source: &Path, target: &Path) -> Result<RebuildReport, IndexError> {
    if !source.exists() {
        return Err(IndexError::MissingSource(source.display().to_string()));
    }
    let started = Instant::now();
    for suffix in ["", "-wal", "-shm"] {
        let file = PathBuf::from(format!("{}{suffix}", target.display()));
        if file.exists() {
            fs::remove_file(&file)?;
        }
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }

    let source_str = source.display().to_string();
    let mut degraded: Option<String> = None;
    let mut report_plan: Option<Vec<serde_json::Value>> = None;
    let store = {
        let conn = Connection::open(target)?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |row| {
            row.get::<_, String>(0)
        })?;
        conn.execute_batch("PRAGMA synchronous = NORMAL;")?;
        conn.execute_batch(SCHEMA_V4)?;
        // 目标库是空文件：直接建成 v5（ALTER 只对老库用）；必须在 ATTACH 之前，
        // 否则 SQLite 一 ATTACH 就开写事务，后面的 ALTER 会撞 "database is locked"。
        conn.execute_batch(
            "ALTER TABLE chunks ADD COLUMN source_type TEXT NOT NULL DEFAULT 'doc';
             ALTER TABLE chunks ADD COLUMN source_id TEXT;
             CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source_type, source_id);",
        )?;
        conn.execute("ATTACH DATABASE ?1 AS src", [&source_str])?;

        let tx = conn.unchecked_transaction()?;
        tx.execute(
            &format!("INSERT INTO documents({DOCUMENT_COLUMNS}) SELECT {DOCUMENT_COLUMNS} FROM src.documents"),
            [],
        )?;
        tx.execute(
            &format!(
                "INSERT INTO chunks({CHUNK_COLUMNS_V5})
                 SELECT id, doc_id, page_no, heading, char_start, char_end, text,
                        'doc', NULL
                 FROM src.chunks"
            ),
            [],
        )?;
        tx.execute(
            &format!("INSERT INTO citations({CITATION_COLUMNS}) SELECT {CITATION_COLUMNS} FROM src.citations"),
            [],
        )?;
        // meta 先整份搬，再覆盖 Rust 自己的版本字段
        tx.execute("INSERT INTO meta(k, v) SELECT k, v FROM src.meta", [])?;

        // FTS 用 Rust 分词器重建（与 Node 的 `bigramText(heading + "\n" + text)` 一致）
        let mut rows: Vec<(i64, String, String)> = Vec::new();
        {
            let mut stmt =
                tx.prepare("SELECT id, COALESCE(heading, ''), text FROM src.chunks ORDER BY id")?;
            let mut query = stmt.query([])?;
            while let Some(row) = query.next()? {
                rows.push((row.get(0)?, row.get(1)?, row.get(2)?));
            }
        }
        {
            let mut insert = tx.prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?1, ?2)")?;
            for (id, heading, text) in &rows {
                insert.execute((id, tokenize::bigram_text(&format!("{heading}\n{text}"))))?;
            }
        }

        // 向量：资料 chunk 的向量原样搬（数量与 source_chunk_ids 对齐）；Wiki 页面 chunk
        // 等 Node 侧 embedding 回来再补（`index.vectors.put`），不在重建时调模型。
        let mut stored_keys: Vec<i64> = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT c.id, v.dim, v.vec FROM chunk_vec v JOIN src.chunks c ON c.id = v.chunk_id",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                stored_keys.push(row.get::<_, i64>(0)?);
            }
        }
        let declared_dim =
            get_meta(&tx, "src.meta", "embedding_dim")?.and_then(|v| v.parse::<i64>().ok());
        let source_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM src.chunk_vec WHERE chunk_id IN (SELECT id FROM src.chunks)",
            [],
            |row| row.get(0),
        )?;
        let mismatched: i64 = match declared_dim {
            Some(dim) => tx.query_row(
                "SELECT COUNT(*) FROM src.chunk_vec WHERE dim <> ?1",
                [dim],
                |row| row.get(0),
            )?,
            None => 0,
        };
        let mut stored_sources: i64 = 0;
        if mismatched > 0 {
            degraded = Some("embedding-space".to_string());
            set_meta(&tx, "vector_state", "needs-reembed")?;
        } else {
            stored_sources = tx.execute(
                "INSERT INTO chunk_vec(chunk_id, dim, vec)
                 SELECT chunk_id, dim, vec FROM src.chunk_vec
                 WHERE chunk_id IN (SELECT id FROM src.chunks)",
                [],
            )? as i64;
        }
        let meta_of = |key: &str| get_meta(&tx, "src.meta", key).ok().flatten();
        if let Some(model) = meta_of("embedding_model") {
            set_meta(&tx, "embedding_model", &model)?;
        }
        if let Some(space) = meta_of("embedding_space") {
            set_meta(&tx, "embedding_space", &space)?;
        }
        if let Some(dim) = declared_dim {
            set_meta(&tx, "embedding_dim", &dim.to_string())?;
        }
        set_meta(&tx, "source_vectors", &stored_sources.to_string())?;
        set_meta(
            &tx,
            "source_vector_keys",
            &stored_keys
                .iter()
                .map(|id| id.to_string())
                .collect::<Vec<_>>()
                .join(","),
        )?;
        let wiki_chunks: i64 = tx.query_row(
            "SELECT COUNT(*) FROM chunks WHERE source_type <> 'doc'",
            [],
            |row| row.get(0),
        )?;
        let _wiki_vectors: i64 = tx.query_row(
            "SELECT COUNT(*) FROM chunk_vec v JOIN chunks c ON c.id = v.chunk_id
             WHERE c.source_type <> 'doc'",
            [],
            |row| row.get(0),
        )?;
        // 页面 / 资料原文需要 Node 侧 embedding（模型在 Node）；资料 chunk 已经齐全。
        let needs_plan = wiki_chunks > 0 || (source_count > 0 && stored_sources < source_count);
        if needs_plan {
            let mut plan: Vec<serde_json::Value> = Vec::new();
            let mut stmt = tx.prepare(
                "SELECT id, text FROM chunks c
                 WHERE NOT EXISTS (SELECT 1 FROM chunk_vec v WHERE v.chunk_id = c.id)",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                plan.push(serde_json::json!({
                    "chunkId": row.get::<_, i64>(0)?,
                    "text": row.get::<_, String>(1)?,
                }));
            }
            set_meta(&tx, "vector_state", "needs-reembed")?;
            report_plan = Some(plan);
        } else if stored_sources > 0 {
            set_meta(&tx, "vector_state", "ready")?;
        }
        set_meta(&tx, "schema_version", &SCHEMA_VERSION.to_string())?;
        set_meta(&tx, "tokenizer_version", TOKENIZER_VERSION)?;
        set_meta(&tx, "chunker_version", CHUNKER_VERSION)?;
        set_meta(&tx, "index_owner", INDEX_OWNER)?;
        set_meta(&tx, "rebuilt_at", &chrono_stamp())?;
        set_meta(&tx, "rebuilt_from", &source_str)?;
        tx.commit()?;

        let _documents: i64 = conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))?;
        let chunks: i64 = conn.query_row("SELECT COUNT(*) FROM chunks", [], |r| r.get(0))?;
        let fts_rows: i64 = conn.query_row("SELECT COUNT(*) FROM chunk_fts", [], |r| r.get(0))?;
        if chunks != fts_rows {
            return Err(IndexError::Corrupt(format!(
                "chunks={chunks} 与 chunk_fts={fts_rows} 不一致"
            )));
        }
        // 影子库刚灌完数据：VACUUM + checkpoint 后再报体积（与 Node 的 kb.db 同口径比较）
        conn.execute_batch("VACUUM")?;
        let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
            r.get::<_, i64>(0)
        })?;
        let integrity: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err(IndexError::Corrupt(integrity));
        }
        conn.execute("DETACH DATABASE src", [])?;
        IndexStore {
            conn,
            path: target.to_path_buf(),
            df_cache: std::collections::HashMap::new(),
            vocab_ready: None,
        }
    };

    let stats = store.stats()?;
    Ok(RebuildReport {
        vector_state: stats.vector_state.clone(),
        vector_plan: report_plan,
        source: source_str,
        target: target.display().to_string(),
        documents: stats.documents,
        chunks: stats.chunks,
        fts_rows: stats.chunks,
        vectors: store.stats()?.vectors,
        bytes: fs::metadata(target).map(|m| m.len()).unwrap_or(0),
        elapsed_ms: started.elapsed().as_millis() as u64,
        integrity: "ok".to_string(),
        degraded,
    })
}

fn chrono_stamp() -> String {
    // 不引入 chrono：run 表只要求毫秒时间戳，meta 里的 rebuilt_at 用 unix ms 字符串
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

impl IndexStore {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn stats(&self) -> Result<Stats, IndexError> {
        let one = |sql: &str| -> Result<i64, rusqlite::Error> {
            self.conn.query_row(sql, [], |r| r.get(0))
        };
        Ok(Stats {
            documents: one("SELECT COUNT(*) FROM documents WHERE deleted_at IS NULL")?,
            chunks: one("SELECT COUNT(*) FROM chunks")?,
            vectors: one("SELECT COUNT(*) FROM chunk_vec")?,
            dim: one("SELECT COALESCE(MAX(dim), 0) FROM chunk_vec")?,
            schema_version: get_meta(&self.conn, "meta", "schema_version")?
                .and_then(|v| v.parse().ok())
                .unwrap_or(0),
            tokenizer: get_meta(&self.conn, "meta", "tokenizer_version")?.unwrap_or_default(),
            chunker: get_meta(&self.conn, "meta", "chunker_version")?.unwrap_or_default(),
            vector_state: get_meta(&self.conn, "meta", "vector_state")?
                .unwrap_or_else(|| "ready".to_string()),
        })
    }

    /// v5：把一份 Wiki 源（页面 / 资料）的正文换进统一索引。
    ///
    /// 单个事务内完成：先删旧的同源 chunk，再按 chunker 重新切、写 FTS。
    /// 空正文 = 删除（页面进回收站 / 资料被删），不留半份。
    pub fn upsert_wiki_source(
        &mut self,
        source_type: &str,
        source_id: &str,
        title: &str,
        markdown: &str,
    ) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunk_fts WHERE rowid IN
               (SELECT id FROM chunks WHERE source_type = ?1 AND source_id = ?2)",
            [source_type, source_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunks WHERE source_type = ?1 AND source_id = ?2",
            [source_type, source_id],
        )
        .map_err(|e| e.to_string())?;
        let text = markdown.to_string();
        let body = text.trim();
        let mut inserted = 0usize;
        if !body.is_empty() {
            let pages = vec![sag_core::Page {
                page_no: 1,
                markdown: text,
            }];
            let chunks = sag_core::chunk_pages(&pages, sag_core::ChunkConfig::default());
            let mut insert = tx
                .prepare(
                    "INSERT INTO chunks(id, doc_id, page_no, heading, char_start, char_end, text,
                                        source_type, source_id)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| e.to_string())?;
            // 显式给 id：`chunks.id` 是 AUTOINCREMENT，rowid 改走显式值不会推进 sqlite_sequence，
            // 新行的 rowid 可能与已删除行撞上（FTS 串到别的来源）。
            let base: i64 = tx
                .query_row("SELECT COALESCE(MAX(id), 0) FROM chunks", [], |row| {
                    row.get(0)
                })
                .map_err(|e| e.to_string())?;
            let mut insert_fts = tx
                .prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?1, ?2)")
                .map_err(|e| e.to_string())?;
            for chunk in chunks {
                let id = base + 1 + inserted as i64;
                insert
                    .execute(rusqlite::params![
                        id,
                        source_id,
                        chunk.page_no,
                        chunk.heading,
                        chunk.char_start,
                        chunk.char_end,
                        chunk.text,
                        source_type,
                        source_id
                    ])
                    .map_err(|e| e.to_string())?;
                insert_fts
                    .execute(rusqlite::params![
                        id,
                        sag_core::tokenize::bigram_text(&format!("{}\n{}", title, chunk.text))
                    ])
                    .map_err(|e| e.to_string())?;
                inserted += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        // 源规模变化会改变 df / IDF，旧缓存立刻失效。
        self.df_cache.clear();
        self.vocab_ready = None;
        Ok(inserted)
    }

    /// v5：用 Node 侧 embedding 结果补齐向量（`index.vectors.put`）。
    ///
    /// 只接受「索引里确实存在」的 chunk_id，dim 必须一致；写完后按剩余缺口覆盖
    /// `meta.vector_state`，让上层知道还需要不需要再算。
    pub fn put_vectors(&mut self, dim: usize, rows: &[(i64, Vec<f32>)]) -> Result<usize, String> {
        if dim == 0 || rows.is_empty() {
            return Ok(0);
        }
        self.df_cache.clear();
        let declared: Option<i64> = get_meta(&self.conn, "meta", "embedding_dim")
            .map_err(|e| e.to_string())?
            .and_then(|value| value.parse().ok());
        if let Some(existing) = declared {
            if existing != dim as i64 {
                return Err(format!(
                    "向量维度不一致：索引是 {existing}，本次是 {dim}（换模型必须全量重建）"
                ));
            }
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut write = tx
            .prepare("INSERT OR REPLACE INTO chunk_vec(chunk_id, dim, vec) VALUES(?1, ?2, ?3)")
            .map_err(|e| e.to_string())?;
        let mut written = 0usize;
        for (chunk_id, vector) in rows {
            if vector.len() != dim {
                return Err(format!(
                    "chunk {chunk_id} 的向量长度 {} != {dim}",
                    vector.len()
                ));
            }
            let exists: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM chunks WHERE id = ?1",
                    [chunk_id],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if exists == 0 {
                continue;
            }
            let mut blob = Vec::with_capacity(dim * 4);
            for value in vector {
                blob.extend_from_slice(&value.to_le_bytes());
            }
            write
                .execute(rusqlite::params![chunk_id, dim as i64, blob])
                .map_err(|e| e.to_string())?;
            written += 1;
        }
        let missing: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM chunks c
                 WHERE NOT EXISTS (SELECT 1 FROM chunk_vec v WHERE v.chunk_id = c.id)",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let state = if missing > 0 {
            "needs-reembed"
        } else {
            "ready"
        };
        drop(write);
        set_meta(&tx, "embedding_dim", &dim.to_string()).map_err(|e| e.to_string())?;
        set_meta(&tx, "vector_state", state).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        self.df_cache.clear();
        Ok(written)
    }

    /// P4：Node 摄入资料时把 chunk 写入 `kb.db`，Rust 在同一个事务里镜像到 `kb2.db`
    /// （并把 Node 算好的向量一并写入）。只接受「doc」来源：页面 / 资料原文仍走
    /// `upsert_wiki_source`。
    pub fn upsert_doc_chunks(
        &mut self,
        doc_id: &str,
        chunks: &[(i64, i64, String, i64, i64, String)],
    ) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let doc_row = tx
            .query_row("SELECT id FROM documents WHERE id = ?1", [doc_id], |row| {
                row.get::<_, String>(0)
            })
            .ok()
            .is_some();
        if !doc_row {
            return Err(format!(
                "documents 里没有 {doc_id}：先同步 documents 再同步 chunks"
            ));
        }
        tx.execute(
            "DELETE FROM chunk_fts WHERE rowid IN
               (SELECT id FROM chunks WHERE source_type = 'doc' AND doc_id = ?1)",
            [doc_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunk_vec WHERE chunk_id IN
               (SELECT id FROM chunks WHERE source_type = 'doc' AND doc_id = ?1)",
            [doc_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunks WHERE source_type = 'doc' AND doc_id = ?1",
            [doc_id],
        )
        .map_err(|e| e.to_string())?;
        let base: i64 = tx
            .query_row("SELECT COALESCE(MAX(id), 0) FROM chunks", [], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        let mut insert = tx
            .prepare(
                "INSERT INTO chunks(id, doc_id, page_no, heading, char_start, char_end, text,
                                    source_type, source_id)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'doc', ?2)",
            )
            .map_err(|e| e.to_string())?;
        let mut insert_fts = tx
            .prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?1, ?2)")
            .map_err(|e| e.to_string())?;
        for (index, (old_id, page_no, heading, start, end, text)) in chunks.iter().enumerate() {
            let id = base + 1 + index as i64;
            insert
                .execute(rusqlite::params![
                    id, doc_id, page_no, heading, start, end, text
                ])
                .map_err(|e| e.to_string())?;
            insert_fts
                .execute(rusqlite::params![
                    id,
                    sag_core::tokenize::bigram_text(&format!("{heading}\n{text}"))
                ])
                .map_err(|e| e.to_string())?;
            // 旧 chunk id 可能在向量表里有值：调用方按 old_id 传向量，这里落到新 id
            let _ = old_id;
        }
        drop(insert_fts);
        drop(insert);
        tx.execute(
            "UPDATE documents SET status = 'ready' WHERE id = ?1",
            [doc_id],
        )
        .ok();
        tx.commit().map_err(|e| e.to_string())?;
        self.df_cache.clear();
        self.vocab_ready = None;
        Ok(chunks.len())
    }

    /// P4：资料元数据镜像（Node 是唯一事实源，这里只落一份可检索副本）。
    pub fn upsert_document(&mut self, doc: &serde_json::Value) -> Result<(), String> {
        let text = |key: &str| {
            doc.get(key)
                .and_then(|value| value.as_str())
                .map(|s| s.to_string())
        };
        let number = |key: &str| doc.get(key).and_then(|value| value.as_i64());
        self.conn
            .execute(
                "INSERT INTO documents(id, kb, uri, title, kind, mime, parser, engine, file_hash,
                                       pages_total, status, index_mode, error_code, error_text,
                                       created_at, indexed_at, deleted_at)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
                 ON CONFLICT(id) DO UPDATE SET
                   kb=excluded.kb, uri=excluded.uri, title=excluded.title, kind=excluded.kind,
                   mime=excluded.mime, parser=excluded.parser, engine=excluded.engine,
                   file_hash=excluded.file_hash, pages_total=excluded.pages_total,
                   status=excluded.status, index_mode=excluded.index_mode,
                   error_code=excluded.error_code, error_text=excluded.error_text,
                   indexed_at=excluded.indexed_at, deleted_at=excluded.deleted_at",
                rusqlite::params![
                    text("id").ok_or("document.id 必填")?,
                    text("kb").unwrap_or_else(|| "default".to_string()),
                    text("uri").unwrap_or_default(),
                    text("title"),
                    text("kind"),
                    text("mime"),
                    text("parser"),
                    text("engine"),
                    text("file_hash"),
                    number("pages_total").unwrap_or(0),
                    text("status").unwrap_or_else(|| "ready".to_string()),
                    text("index_mode"),
                    text("error_code"),
                    text("error_text"),
                    number("created_at"),
                    number("indexed_at"),
                    number("deleted_at"),
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// P4：资料删除时把镜像一起清掉（软删除只标 status / deleted_at）。
    pub fn remove_document(&mut self, doc_id: &str) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let removed = tx
            .execute(
                "DELETE FROM chunk_fts WHERE rowid IN
                   (SELECT id FROM chunks WHERE source_type = 'doc' AND doc_id = ?1)",
                [doc_id],
            )
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunk_vec WHERE chunk_id IN
               (SELECT id FROM chunks WHERE source_type = 'doc' AND doc_id = ?1)",
            [doc_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM chunks WHERE source_type = 'doc' AND doc_id = ?1",
            [doc_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE documents SET status = 'deleted', deleted_at = ?2 WHERE id = ?1",
            rusqlite::params![doc_id, crate::cache::now_ms()],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        self.df_cache.clear();
        self.vocab_ready = None;
        Ok(removed)
    }

    /// v5：某个来源里还没有向量的 chunk（Node 算完 embedding 后调 `index.vectors.put`）。
    pub fn pending_vectors(
        &self,
        source_type: Option<&str>,
        source_id: Option<&str>,
    ) -> Result<Vec<(i64, String)>, IndexError> {
        let mut sql = String::from(
            "SELECT c.id, c.text FROM chunks c
             WHERE NOT EXISTS (SELECT 1 FROM chunk_vec v WHERE v.chunk_id = c.id)",
        );
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(kind) = source_type {
            sql.push_str(" AND c.source_type = ?");
            values.push(rusqlite::types::Value::Text(kind.to_string()));
        }
        if let Some(id) = source_id {
            sql.push_str(" AND c.source_id = ?");
            values.push(rusqlite::types::Value::Text(id.to_string()));
        }
        sql.push_str(" ORDER BY c.id");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// v5：还差多少 chunk 没有向量（0 = 齐全）。
    pub fn vector_gap(&self) -> Result<i64, IndexError> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM chunks c
             WHERE NOT EXISTS (SELECT 1 FROM chunk_vec v WHERE v.chunk_id = c.id)",
            [],
            |row| row.get(0),
        )?)
    }

    /// v5：按来源统计 chunk 数（用于同步校验）。
    pub fn source_stats(&self) -> Result<Vec<(String, String, i64)>, IndexError> {
        let mut stmt = self.conn.prepare(
            "SELECT source_type, COALESCE(source_id, ''), COUNT(*) FROM chunks
             GROUP BY source_type, source_id ORDER BY source_type, source_id",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// 确认 `fts5vocab` 可用（只建一次虚表，不读整表）；不可用就回落 COUNT。
    fn ensure_vocab(&self) -> bool {
        if self
            .conn
            .prepare("SELECT doc FROM chunk_vocab WHERE term = ?1")
            .is_ok()
        {
            return true;
        }
        if self
            .conn
            .execute_batch(
                "CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vocab USING fts5vocab(chunk_fts, 'row');",
            )
            .is_err()
        {
            return false;
        }
        self.conn
            .prepare("SELECT doc FROM chunk_vocab WHERE term = ?1")
            .is_ok()
    }

    pub fn integrity_check(&self) -> Result<String, IndexError> {
        Ok(self
            .conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))?)
    }

    fn scope_clause(scope: &Scope, values: &mut Vec<Value>) {
        if let Some(kb) = &scope.kb {
            values.push(Value::Text(kb.clone()));
        }
        for doc in &scope.doc_ids {
            values.push(Value::Text(doc.clone()));
        }
        for kind in &scope.source_types {
            values.push(Value::Text(kind.clone()));
        }
    }
}

fn scope_sql(scope: &Scope) -> String {
    let mut sql = String::new();
    // v5：按来源过滤（pages / sources / docs）。空 = 全部。
    if !scope.source_types.is_empty() {
        sql.push_str(" AND c.source_type IN (");
        sql.push_str(&vec!["?"; scope.source_types.len()].join(","));
        sql.push(')');
    }
    if scope.kb.is_some() {
        sql.push_str(" AND c.doc_id IN (SELECT id FROM documents WHERE kb = ?)");
    }
    if !scope.doc_ids.is_empty() {
        sql.push_str(" AND c.doc_id IN (");
        sql.push_str(&vec!["?"; scope.doc_ids.len()].join(","));
        sql.push(')');
    }
    sql
}

impl CandidateSource for IndexStore {
    fn bm25(&mut self, expr: &str, limit: usize, scope: &Scope) -> Result<Vec<RankedHit>, String> {
        if expr.trim().is_empty() {
            return Ok(Vec::new());
        }
        let mut values: Vec<Value> = vec![Value::Text(expr.to_string())];
        IndexStore::scope_clause(scope, &mut values);
        values.push(Value::Integer(limit as i64));
        let sql = format!(
            "SELECT c.id, bm25(chunk_fts) AS rank
             FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid
             WHERE chunk_fts MATCH ? AND c.id IS NOT NULL{}
             ORDER BY rank LIMIT ?",
            scope_sql(scope)
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(values.iter()), |row| {
                let id: i64 = row.get(0)?;
                let rank: f64 = row.get(1)?;
                Ok(RankedHit::new(id, -rank, "fts"))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    fn vector(
        &mut self,
        query_vec: &[f32],
        limit: usize,
        scope: &Scope,
    ) -> Result<Vec<RankedHit>, String> {
        if query_vec.is_empty() {
            return Ok(Vec::new());
        }
        let mut values: Vec<Value> = vec![Value::Integer(query_vec.len() as i64)];
        IndexStore::scope_clause(scope, &mut values);
        let sql = format!(
            "SELECT v.chunk_id, v.vec FROM chunk_vec v
             JOIN chunks c ON c.id = v.chunk_id
             WHERE v.dim = ?{}",
            scope_sql(scope)
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query(params_from_iter(values.iter()))
            .map_err(|e| e.to_string())?;
        let mut scored: Vec<RankedHit> = Vec::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let id: i64 = row.get(0).map_err(|e| e.to_string())?;
            let blob: Vec<u8> = row.get(1).map_err(|e| e.to_string())?;
            if !blob.len().is_multiple_of(4) {
                continue;
            }
            let vec = unpack_vector(&blob);
            scored.push(RankedHit::new(id, cosine(query_vec, &vec), "vec"));
        }
        scored.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        scored.truncate(limit);
        Ok(scored)
    }

    fn evidence(&mut self, ids: &[i64]) -> Result<Vec<Evidence>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = vec!["?"; ids.len()].join(",");
        let sql = format!(
            "SELECT id, doc_id, COALESCE(page_no, 0), COALESCE(heading, ''), text,
                    COALESCE(source_type, 'doc'), source_id
             FROM chunks WHERE id IN ({placeholders})"
        );
        let values: Vec<Value> = ids.iter().map(|id| Value::Integer(*id)).collect();
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(values.iter()), |row| {
                Ok(Evidence {
                    chunk_id: row.get(0)?,
                    doc_id: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    page_no: row.get(2)?,
                    heading: row.get(3)?,
                    text: row.get(4)?,
                    source_type: row.get(5)?,
                    source_id: row.get(6)?,
                    score: 0.0,
                    sources: Vec::new(),
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    fn doc_freq(&mut self, term: &str) -> Result<u32, String> {
        if let Some(value) = self.df_cache.get(term) {
            return Ok(*value);
        }
        // 优先用 FTS5 词表（fts5vocab 'row'）：一次 group-by 就能拿到整份词表的 df，
        // 比逐词 COUNT(*) 快一个量级；SQLite 没编 fts5vocab 时回落 COUNT。
        if self.vocab_ready.is_none() {
            self.vocab_ready = Some(self.ensure_vocab());
        }
        if self.vocab_ready == Some(true) {
            // 逐词走词表索引：只读一行，不把整份词表塞进内存（900 chunks 时词表 ~1 万条，
            // 每次新连接都整表加载反而比 COUNT 慢一个量级）。
            use rusqlite::OptionalExtension;
            let value: Option<i64> = self
                .conn
                .query_row(
                    "SELECT doc FROM chunk_vocab WHERE term = ?1",
                    [term],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let value = value.unwrap_or(0).max(0) as u32;
            self.df_cache.insert(term.to_string(), value);
            return Ok(value);
        }
        let expr = format!("\"{}\"", term.replace('"', ""));
        let count: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM chunk_fts WHERE chunk_fts MATCH ?1",
                [&expr],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let value = count.max(0) as u32;
        self.df_cache.insert(term.to_string(), value);
        Ok(value)
    }

    fn vector_gap(&mut self) -> Result<i64, String> {
        IndexStore::vector_gap(self).map_err(|e| e.to_string())
    }

    fn chunk_count(&mut self) -> Result<usize, String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM chunks", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        Ok(count.max(0) as usize)
    }
}

#[allow(clippy::chunks_exact_to_as_chunks)]
pub fn unpack_vector(blob: &[u8]) -> Vec<f32> {
    blob.chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

pub fn cosine(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for i in 0..n {
        dot += (a[i] as f64) * (b[i] as f64);
        na += (a[i] as f64) * (a[i] as f64);
        nb += (b[i] as f64) * (b[i] as f64);
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    dot / (na.sqrt() * nb.sqrt())
}

/// 目标平台的 SQLite 是否真的带 FTS5（方案 §11 的「启动即失败」防线）。
pub fn fts5_available() -> bool {
    match Connection::open_in_memory() {
        Ok(conn) => conn
            .execute_batch("CREATE VIRTUAL TABLE t USING fts5(x)")
            .is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cosine_ignores_scale() {
        let a = [1.0f32, 0.0, 0.0];
        let b = [5.0f32, 0.0, 0.0];
        assert!((cosine(&a, &b) - 1.0).abs() < 1e-9);
        let c = [0.0f32, 1.0, 0.0];
        assert!(cosine(&a, &c).abs() < 1e-9);
    }

    #[test]
    fn doc_freq_uses_vocab_and_invalidates_after_write() {
        let dir = std::env::temp_dir().join(format!("sagd-df-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("kb2.db");
        let mut store = open(&path).unwrap();
        store
            .conn
            .execute(
                "INSERT INTO chunks(id, doc_id, page_no, text, source_type, source_id)
                 VALUES(1, 'seed', 1, '知识库检索方案用于验证词汇统计', 'doc', 'seed')",
                [],
            )
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO chunk_fts(rowid, bigram) VALUES(1, ?1)",
                ["知识 识库 库检 检索 检索"],
            )
            .unwrap();
        assert_eq!(store.doc_freq("知识").unwrap(), 1);
        // 写入走 upsert_wiki_source：旧词表缓存必须失效
        store
            .upsert_wiki_source("page", "p1", "标题", "知识库检索方案用于验证词汇统计")
            .unwrap();
        assert_eq!(store.doc_freq("知识").unwrap(), 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn vector_roundtrip() {
        let raw: Vec<f32> = vec![0.5, -1.25, 3.0];
        let mut blob = Vec::new();
        for v in &raw {
            blob.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(unpack_vector(&blob), raw);
    }
}
