//! 知识库资料库存储（Rust 重写）：
//! documents 列表 / 文件夹 / 标签 / 移动 / 批量 / 画廊资产。
//! 与 Node `electron/knowledge/db.mjs` 共用同一个 kb.db，schema 增量只加表/列。

use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const KB_SCHEMA_VERSION: i64 = 1;

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn ensure_column(conn: &Connection, table: &str, column: &str, ddl: &str) -> Result<(), String> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})")).map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.query_map([], |row| row.get::<_, String>(1)).map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    if !cols.iter().any(|c| c == column) {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {ddl}")).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn open(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;").map_err(|e| e.to_string())?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS documents (
          id TEXT PRIMARY KEY, kb TEXT NOT NULL DEFAULT 'default', uri TEXT NOT NULL, title TEXT, kind TEXT,
          mime TEXT, parser TEXT, engine TEXT, file_hash TEXT, pages_total INTEGER DEFAULT 0,
          status TEXT NOT NULL, index_mode TEXT, error_code TEXT, error_text TEXT,
          created_at INTEGER, indexed_at INTEGER, deleted_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE IF NOT EXISTS chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, page_no INTEGER, heading TEXT,
          char_start INTEGER, char_end INTEGER, text TEXT NOT NULL, edited INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(doc_id);
        CREATE TABLE IF NOT EXISTS folders (path TEXT PRIMARY KEY, created_at INTEGER);
        CREATE TABLE IF NOT EXISTS document_tags (
          doc_id TEXT NOT NULL, tag TEXT NOT NULL, created_at INTEGER, PRIMARY KEY (doc_id, tag)
        );
        CREATE INDEX IF NOT EXISTS document_tags_doc ON document_tags(doc_id);
        "#,
    ).map_err(|e| e.to_string())?;
    ensure_column(&conn, "documents", "folder_path", "folder_path TEXT DEFAULT ''")?;
    ensure_column(&conn, "documents", "engine", "engine TEXT")?;
    ensure_column(&conn, "chunks", "edited", "edited INTEGER DEFAULT 0")?;
    let _ = conn.execute(
        "INSERT INTO meta(k, v) VALUES('kb_rust_schema', ?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
        params![KB_SCHEMA_VERSION.to_string()],
    );
    Ok(conn)
}

pub fn list_documents(conn: &Connection, limit: usize) -> Result<Vec<Value>, String> {
    let lim = limit.clamp(1, 1000) as i64;
    let mut stmt = conn.prepare(
        "SELECT id, kb, uri, COALESCE(title,''), COALESCE(kind,''), COALESCE(parser,''), COALESCE(engine,''),
                COALESCE(pages_total,0), status, COALESCE(index_mode,''), error_code, error_text,
                COALESCE(created_at,0), COALESCE(indexed_at,0), COALESCE(folder_path,'')
           FROM documents WHERE deleted_at IS NULL
          ORDER BY COALESCE(created_at, indexed_at, 0) DESC, rowid DESC LIMIT ?1",
    ).map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![lim]).map_err(|e| e.to_string())?;
    let mut docs: Vec<Value> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        ids.push(id.clone());
        docs.push(json!({
            "id": id,
            "kb": row.get::<_, String>(1).unwrap_or_default(),
            "uri": row.get::<_, String>(2).unwrap_or_default(),
            "title": row.get::<_, String>(3).unwrap_or_default(),
            "kind": row.get::<_, String>(4).unwrap_or_default(),
            "parser": row.get::<_, String>(5).unwrap_or_default(),
            "engine": row.get::<_, String>(6).unwrap_or_default(),
            "pages_total": row.get::<_, i64>(7).unwrap_or(0),
            "status": row.get::<_, String>(8).unwrap_or_default(),
            "index_mode": row.get::<_, String>(9).unwrap_or_default(),
            "error_code": row.get::<_, Option<String>>(10).unwrap_or(None),
            "error_text": row.get::<_, Option<String>>(11).unwrap_or(None),
            "created_at": row.get::<_, i64>(12).unwrap_or(0),
            "indexed_at": row.get::<_, i64>(13).unwrap_or(0),
            "folder_path": row.get::<_, String>(14).unwrap_or_default(),
            "tags": [],
        }));
    }
    let tag_map = tags_map(conn)?;
    for doc in docs.iter_mut() {
        if let Some(id) = doc.get("id").and_then(|v| v.as_str()) {
            if let Some(tags) = tag_map.get(id) {
                doc["tags"] = json!(tags);
            }
        }
    }
    Ok(docs)
}

fn tags_map(conn: &Connection) -> Result<std::collections::HashMap<String, Vec<String>>, String> {
    let mut map: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    let mut stmt = conn.prepare("SELECT doc_id, tag FROM document_tags ORDER BY created_at, tag").map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let tag: String = row.get(1).map_err(|e| e.to_string())?;
        map.entry(id).or_default().push(tag);
    }
    Ok(map)
}

pub fn set_document_tags(conn: &Connection, doc_id: &str, tags: &[String]) -> Result<Value, String> {
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM documents WHERE id = ?1 AND deleted_at IS NULL",
        params![doc_id], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if exists == 0 { return Err("文档不存在".into()); }
    let mut clean: Vec<String> = Vec::new();
    for raw in tags {
        let tag = raw.trim().chars().take(24).collect::<String>();
        if !tag.is_empty() && !clean.contains(&tag) && clean.len() < 12 { clean.push(tag); }
    }
    conn.execute("DELETE FROM document_tags WHERE doc_id = ?1", params![doc_id]).map_err(|e| e.to_string())?;
    let now = now_ms();
    for tag in &clean {
        conn.execute(
            "INSERT OR IGNORE INTO document_tags(doc_id, tag, created_at) VALUES(?1, ?2, ?3)",
            params![doc_id, tag, now],
        ).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "ok": true, "docId": doc_id, "tags": clean }))
}

fn norm_folder(value: &str) -> String {
    let parts: Vec<&str> = value.trim().split('/').filter(|p| !p.is_empty()).collect();
    parts.join("/").chars().take(240).collect()
}

pub fn list_folders(conn: &Connection) -> Result<Vec<Value>, String> {
    let mut counts: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT COALESCE(folder_path,''), COUNT(*) FROM documents WHERE deleted_at IS NULL GROUP BY COALESCE(folder_path,'')").map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            counts.insert(row.get::<_, String>(0).unwrap_or_default(), row.get::<_, i64>(1).unwrap_or(0));
        }
    }
    let mut stmt = conn.prepare("SELECT path, COALESCE(created_at,0) FROM folders ORDER BY path").map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let path: String = row.get(0).map_err(|e| e.to_string())?;
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        let prefix = format!("{path}/");
        let count: i64 = counts.iter().filter(|(k, _)| k.as_str() == path || k.starts_with(&prefix)).map(|(_, v)| *v).sum();
        out.push(json!({ "path": path, "name": name, "created_at": row.get::<_, i64>(1).unwrap_or(0), "count": count }));
    }
    Ok(out)
}

pub fn create_folder(conn: &Connection, folder: &str) -> Result<Value, String> {
    let target = norm_folder(folder);
    if target.is_empty() { return Err("文件夹名不能为空".into()); }
    if target.split('/').any(|p| p == ".." || p == ".") { return Err("文件夹路径不合法".into()); }
    let now = now_ms();
    let mut acc = String::new();
    for part in target.split('/') {
        if !acc.is_empty() { acc.push('/'); }
        acc.push_str(part);
        conn.execute("INSERT OR IGNORE INTO folders(path, created_at) VALUES(?1, ?2)", params![acc, now]).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "ok": true, "path": target, "folders": list_folders(conn)? }))
}

pub fn rename_folder(conn: &Connection, from: &str, to: &str) -> Result<Value, String> {
    let src = norm_folder(from); let dst = norm_folder(to);
    if src.is_empty() || dst.is_empty() { return Err("文件夹路径不能为空".into()); }
    if src == dst { return Ok(json!({ "ok": true, "folders": list_folders(conn)? })); }
    let like = format!("{src}/%");
    let mut stmt = conn.prepare("SELECT path FROM folders WHERE path = ?1 OR path LIKE ?2").map_err(|e| e.to_string())?;
    let rows: Vec<String> = stmt.query_map(params![src, like], |r| r.get(0)).map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    if rows.is_empty() { return Err("文件夹不存在".into()); }
    let now = now_ms();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM folders WHERE path = ?1 OR path LIKE ?2", params![src, like]).map_err(|e| e.to_string())?;
    let mut acc = String::new();
    for part in dst.split('/') {
        if !acc.is_empty() { acc.push('/'); }
        acc.push_str(part);
        tx.execute("INSERT OR IGNORE INTO folders(path, created_at) VALUES(?1, ?2)", params![acc, now]).map_err(|e| e.to_string())?;
    }
    for path in &rows {
        let next = format!("{dst}{}", &path[src.len()..]);
        tx.execute("INSERT OR IGNORE INTO folders(path, created_at) VALUES(?1, ?2)", params![next, now]).map_err(|e| e.to_string())?;
        tx.execute("UPDATE documents SET folder_path = ?1 WHERE folder_path = ?2", params![next, path]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "from": src, "to": dst, "folders": list_folders(conn)? }))
}

pub fn delete_folder(conn: &Connection, folder: &str) -> Result<Value, String> {
    let target = norm_folder(folder);
    if target.is_empty() { return Err("文件夹路径不能为空".into()); }
    let parent = target.rsplit_once('/').map(|(p, _)| p.to_string()).unwrap_or_default();
    let like = format!("{target}/%");
    let mut stmt = conn.prepare("SELECT path FROM folders WHERE path = ?1 OR path LIKE ?2").map_err(|e| e.to_string())?;
    let rows: Vec<String> = stmt.query_map(params![target, like], |r| r.get(0)).map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM folders WHERE path = ?1 OR path LIKE ?2", params![target, like]).map_err(|e| e.to_string())?;
    let now = now_ms();
    for path in &rows {
        let rest = &path[target.len()..];
        let next = if parent.is_empty() { rest.trim_start_matches('/').to_string() } else { format!("{parent}{rest}") };
        if !next.is_empty() {
            let mut acc = String::new();
            for part in next.split('/') {
                if !acc.is_empty() { acc.push('/'); }
                acc.push_str(part);
                tx.execute("INSERT OR IGNORE INTO folders(path, created_at) VALUES(?1, ?2)", params![acc, now]).map_err(|e| e.to_string())?;
            }
        }
        tx.execute("UPDATE documents SET folder_path = ?1 WHERE folder_path = ?2", params![next, path]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "folders": list_folders(conn)? }))
}

pub fn move_document(conn: &Connection, doc_id: &str, folder_path: &str) -> Result<Value, String> {
    let target = norm_folder(folder_path);
    let exists: i64 = conn.query_row("SELECT COUNT(*) FROM documents WHERE id = ?1 AND deleted_at IS NULL", params![doc_id], |r| r.get(0)).map_err(|e| e.to_string())?;
    if exists == 0 { return Err("文档不存在".into()); }
    if !target.is_empty() {
        let has: i64 = conn.query_row("SELECT COUNT(*) FROM folders WHERE path = ?1", params![target], |r| r.get(0)).map_err(|e| e.to_string())?;
        if has == 0 { return Err("目标文件夹不存在".into()); }
    }
    conn.execute("UPDATE documents SET folder_path = ?1 WHERE id = ?2", params![target, doc_id]).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "docId": doc_id, "folder_path": target }))
}

pub fn batch_tags(conn: &Connection, ids: &[String], tags: &[String]) -> Result<Value, String> {
    let mut results = Vec::new();
    for id in ids {
        match set_document_tags(conn, id, tags) {
            Ok(_) => results.push(json!({ "id": id, "ok": true })),
            Err(err) => results.push(json!({ "id": id, "ok": false, "error": err })),
        }
    }
    Ok(json!({ "results": results }))
}

pub fn batch_move(conn: &Connection, ids: &[String], folder_path: &str) -> Result<Value, String> {
    let mut results = Vec::new();
    for id in ids {
        match move_document(conn, id, folder_path) {
            Ok(_) => results.push(json!({ "id": id, "ok": true })),
            Err(err) => results.push(json!({ "id": id, "ok": false, "error": err })),
        }
    }
    Ok(json!({ "results": results }))
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn mime_for(ext: &str) -> &'static str {
    match ext { ".png" => "image/png", ".jpg" | ".jpeg" => "image/jpeg", ".webp" => "image/webp", ".gif" => "image/gif", ".bmp" => "image/bmp", ".tif" | ".tiff" => "image/tiff", _ => "image/png" }
}

pub fn gallery_list(conn: &Connection, files_dir: &Path, limit: usize) -> Result<Vec<Value>, String> {
    let max = limit.clamp(1, 500);
    let mut chunk_rows = conn.prepare("SELECT doc_id, COALESCE(page_no,1), text FROM chunks ORDER BY COALESCE(page_no,0), COALESCE(char_start,0)").map_err(|e| e.to_string())?;
    let mut page_text: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    {
        let mut rows = chunk_rows.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let doc_id: String = row.get(0).map_err(|e| e.to_string())?;
            let page: i64 = row.get(1).unwrap_or(1);
            let text: String = row.get(2).unwrap_or_default();
            let key = format!("{doc_id}:{page}");
            let entry = page_text.entry(key).or_default();
            if !entry.is_empty() { entry.push(' '); }
            entry.push_str(text.trim());
        }
    }
    let snippet_of = |doc_id: &str, page: i64| -> String {
        page_text.get(&format!("{doc_id}:{page}")).cloned().unwrap_or_default().chars().take(400).collect()
    };
    let mut stmt = conn.prepare(
        "SELECT id, uri, COALESCE(title,''), COALESCE(indexed_at,0), COALESCE(created_at,0) FROM documents WHERE deleted_at IS NULL ORDER BY COALESCE(created_at,indexed_at,0) DESC, rowid DESC"
    ).map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut items: Vec<Value> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        if items.len() >= max { break; }
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let uri: String = row.get(1).unwrap_or_default();
        let title: String = row.get(2).unwrap_or_default();
        let indexed_at: i64 = row.get(3).unwrap_or(0);
        let created_at: i64 = row.get(4).unwrap_or(0);
        let ext = Path::new(&uri).extension().and_then(|s| s.to_str()).map(|s| format!(".{}", s.to_lowercase())).unwrap_or_default();
        if [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"].contains(&ext.as_str()) && Path::new(&uri).exists() {
            if let Ok(buf) = fs::read(&uri) {
                items.push(json!({
                    "id": format!("doc:{id}:0"), "docId": id, "docTitle": title, "page": 1, "kind": "image",
                    "title": title, "dataUrl": format!("data:{};base64,{}", mime_for(&ext), base64_encode(&buf)),
                    "bytes": buf.len(), "caption": title, "text": snippet_of(&id, 1), "indexedAt": indexed_at.max(created_at),
                }));
                continue;
            }
        }
        let dir = files_dir.join(&id);
        if dir.is_dir() {
            let mut pngs: Vec<PathBuf> = fs::read_dir(&dir).map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with('p') && n.ends_with(".png")).unwrap_or(false))
                .collect()).unwrap_or_default();
            pngs.sort_by_key(|p| p.file_stem().and_then(|s| s.to_str()).and_then(|s| s.trim_start_matches('p').parse::<i64>().ok()).unwrap_or(0));
            for path in pngs {
                if items.len() >= max { break; }
                let page = path.file_stem().and_then(|s| s.to_str()).and_then(|s| s.trim_start_matches('p').parse::<i64>().ok()).unwrap_or(1);
                if let Ok(buf) = fs::read(&path) {
                    items.push(json!({
                        "id": format!("doc:{id}:{page}"), "docId": id, "docTitle": title, "page": page, "kind": "page",
                        "title": format!("{title} · p{page}"), "dataUrl": format!("data:image/png;base64,{}", base64_encode(&buf)),
                        "bytes": buf.len(), "caption": format!("{title} · p{page}"), "text": snippet_of(&id, page), "indexedAt": indexed_at.max(created_at),
                    }));
                }
            }
        }
    }
    Ok(items)
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn folders_tags_and_move_work() {
        let dir = std::env::temp_dir().join(format!("kb-store-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("kb.db")).unwrap();
        conn.execute("INSERT INTO documents(id, uri, title, status, created_at) VALUES('d1','/tmp/a.md','A','ready',1)", []).unwrap();
        conn.execute("INSERT INTO documents(id, uri, title, status, created_at) VALUES('d2','/tmp/b.md','B','ready',2)", []).unwrap();
        create_folder(&conn, "产品/售后").unwrap();
        assert_eq!(list_folders(&conn).unwrap().len(), 2);
        move_document(&conn, "d1", "产品/售后").unwrap();
        let docs = list_documents(&conn, 10).unwrap();
        assert!(docs.iter().any(|d| d["id"] == "d1" && d["folder_path"] == "产品/售后"));
        set_document_tags(&conn, "d1", &["POC".into(), "重点".into()]).unwrap();
        let docs2 = list_documents(&conn, 10).unwrap();
        let d1 = docs2.iter().find(|d| d["id"] == "d1").unwrap();
        assert_eq!(d1["tags"].as_array().unwrap().len(), 2);
        rename_folder(&conn, "产品/售后", "产品/客户成功").unwrap();
        let docs3 = list_documents(&conn, 10).unwrap();
        assert!(docs3.iter().any(|d| d["id"] == "d1" && d["folder_path"] == "产品/客户成功"));
        delete_folder(&conn, "产品").unwrap();
        let docs4 = list_documents(&conn, 10).unwrap();
        assert!(docs4.iter().any(|d| d["id"] == "d1" && d["folder_path"] == "客户成功"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn gallery_lists_image_docs_and_cached_pages() {
        let dir = std::env::temp_dir().join(format!("kb-store-gallery-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let files = dir.join("files");
        fs::create_dir_all(files.join("d1")).unwrap();
        fs::write(dir.join("pic.png"), [0x89u8, 0x50, 0x4E, 0x47]).unwrap();
        fs::write(files.join("d1").join("p1.png"), [0x89u8, 0x50, 0x4E, 0x47]).unwrap();
        let conn = open(&dir.join("kb.db")).unwrap();
        let img = dir.join("pic.png").to_string_lossy().to_string();
        conn.execute("INSERT INTO documents(id, uri, title, status, created_at) VALUES('pic', ?1, 'pic', 'ready', 1)", params![img]).unwrap();
        conn.execute("INSERT INTO documents(id, uri, title, status, created_at) VALUES('d1', '/tmp/x.pdf', 'doc', 'ready', 2)", []).unwrap();
        conn.execute("INSERT INTO chunks(doc_id, page_no, heading, char_start, char_end, text) VALUES('d1', 1, '', 0, 4, 'hello')", []).unwrap();
        let items = gallery_list(&conn, &files, 20).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| i["dataUrl"].as_str().unwrap().starts_with("data:image/")));
        let _ = fs::remove_dir_all(&dir);
    }
}
