//! kb.db 的 schema（与 `electron/knowledge/db.mjs` 的表结构对齐）+ SAG2 运行表。
//!
//! 迁移原则（方案 §4.3）：不 `DROP` 旧列、不重写正文、不在启动时静默全量重建。
//! v1 里 Rust 只读 Node 的 `kb.db`、写影子库 `kb2.db`；schema v4 的两张 SAG 表
//! 在 P4 切主路径时才会出现在 `kb.db` 上。

/// 与 Node `SCHEMA_VERSION = 3` 完全相同的表 + v4 新增表。
pub const SCHEMA_V4: &str = r#"
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  kb TEXT NOT NULL DEFAULT 'default',
  uri TEXT NOT NULL,
  title TEXT,
  kind TEXT,
  mime TEXT,
  parser TEXT,
  engine TEXT,
  file_hash TEXT,
  pages_total INTEGER DEFAULT 0,
  status TEXT NOT NULL,
  index_mode TEXT,
  error_code TEXT,
  error_text TEXT,
  created_at INTEGER,
  indexed_at INTEGER,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS documents_hash ON documents(kb, file_hash)
  WHERE file_hash IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  page_no INTEGER,
  heading TEXT,
  char_start INTEGER,
  char_end INTEGER,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(doc_id);

CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(bigram, tokenize='unicode61');

CREATE TABLE IF NOT EXISTS chunk_vec (
  chunk_id INTEGER PRIMARY KEY,
  dim INTEGER NOT NULL,
  vec BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS citations (
  id TEXT PRIMARY KEY,
  from_kind TEXT,
  from_id TEXT,
  to_kind TEXT,
  to_id TEXT,
  doc_id TEXT,
  page_no INTEGER,
  chunk_id INTEGER,
  quote TEXT,
  locator TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS citations_to ON citations(to_kind, to_id);

-- v4：SAG2 运行所需（决策缓存 / 运行指标 / 配置）
CREATE TABLE IF NOT EXISTS sag_config (
  k TEXT PRIMARY KEY, v TEXT
);

CREATE TABLE IF NOT EXISTS sag_decision_cache (
  key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  p REAL NOT NULL,
  label TEXT,
  raw TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sag_runs (
  id TEXT PRIMARY KEY,
  query_hash TEXT NOT NULL,
  strategy TEXT NOT NULL,
  provider TEXT,
  hops INTEGER NOT NULL DEFAULT 0,
  decisions INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  degraded TEXT,
  trace_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sag_runs_created ON sag_runs(created_at);
"#;

/// 需要从源库搬运的列：显式列出，避免 `SELECT *` 受源库列顺序影响。
pub const DOCUMENT_COLUMNS: &str = "id, kb, uri, title, kind, mime, parser, engine, file_hash, \
     pages_total, status, index_mode, error_code, error_text, created_at, indexed_at, deleted_at";

pub const CHUNK_COLUMNS: &str = "id, doc_id, page_no, heading, char_start, char_end, text";

pub const CITATION_COLUMNS: &str =
    "id, from_kind, from_id, to_kind, to_id, doc_id, page_no, chunk_id, quote, locator, created_at";
