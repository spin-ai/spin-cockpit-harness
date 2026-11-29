//! Node ↔ Rust 兼容性：fixture 由 `scripts/knowledge-sag2-fixtures.mjs` 从 Node 实现生成。
//!
//! 验收（方案 §1.4 / §4.2）：
//!   - 分词逐项一致（入库保留重复、查询去重）
//!   - 分块逐项一致（含 `page_no / heading / char_start / char_end`）
//!   - 同一份 chunk 文本上，Rust FTS top30 与 Node top30 的 Jaccard ≥ 0.95（逐题）

use rusqlite::Connection;
use sag_core::chunk::{chunk_pages, Chunk, ChunkConfig, Page};
use sag_core::tokenize::{bigram_text, fts_match_expr, query_text, query_tokens, tokens};
use serde_json::Value;
use std::collections::HashSet;

fn fixture(name: &str) -> Value {
    let path = format!("{}/../../fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let text =
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("读不到 fixture {path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("fixture {path} 不是合法 JSON: {e}"))
}

fn jaccard(a: &[i64], b: &[i64]) -> f64 {
    let sa: HashSet<i64> = a.iter().copied().collect();
    let sb: HashSet<i64> = b.iter().copied().collect();
    if sa.is_empty() && sb.is_empty() {
        return 1.0;
    }
    let inter = sa.intersection(&sb).count() as f64;
    let union = sa.union(&sb).count() as f64;
    inter / union
}

#[test]
fn tokenizer_matches_node_fixture() {
    let doc = fixture("tokenizer.json");
    let cases = doc["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let text = case["text"].as_str().unwrap();
        let expected: Vec<String> = case["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(tokens(text), expected, "token 不一致：{text:?}");
        assert_eq!(
            query_text(text),
            case["query"].as_str().unwrap(),
            "查询切分不一致：{text:?}"
        );
        assert_eq!(
            bigram_text(text),
            case["bigram"].as_str().unwrap(),
            "入库切分不一致：{text:?}"
        );
    }
}

#[test]
fn chunker_matches_node_fixture() {
    let doc = fixture("chunker.json");
    let cases = doc["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let pages: Vec<Page> = serde_json::from_value(case["pages"].clone()).expect("pages");
        let expected: Vec<Chunk> = serde_json::from_value(case["chunks"].clone()).expect("chunks");
        let actual = chunk_pages(&pages, ChunkConfig::default());
        assert_eq!(actual.len(), expected.len(), "chunk 数不一致：{name}");
        for (idx, (got, want)) in actual.iter().zip(expected.iter()).enumerate() {
            assert_eq!(got.page_no, want.page_no, "{name} #{idx} page_no");
            assert_eq!(got.heading, want.heading, "{name} #{idx} heading");
            assert_eq!(got.char_start, want.char_start, "{name} #{idx} char_start");
            assert_eq!(got.char_end, want.char_end, "{name} #{idx} char_end");
            assert_eq!(got.text, want.text, "{name} #{idx} text");
        }
    }
}

#[test]
fn fts_top30_overlaps_node_above_gate() {
    let doc = fixture("fts-wiki.json");
    let chunks = doc["chunks"].as_array().expect("chunks");
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE VIRTUAL TABLE chunk_fts USING fts5(bigram, tokenize='unicode61')")
        .expect("FTS5 不可用");
    {
        let mut insert = conn
            .prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?1, ?2)")
            .unwrap();
        for chunk in chunks {
            let id = chunk["id"].as_i64().unwrap();
            let heading = chunk["heading"].as_str().unwrap_or("");
            let text = chunk["text"].as_str().unwrap();
            insert
                .execute((id, bigram_text(&format!("{heading}\n{text}"))))
                .unwrap();
        }
    }
    let queries = doc["queries"].as_array().expect("queries");
    assert!(!queries.is_empty());
    let mut worst = (1.0f64, String::new());
    let mut total = 0.0f64;
    let mut counted = 0usize;
    for query in queries {
        let text = query["query"].as_str().unwrap();
        let expected: Vec<i64> = query["top30"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap())
            .collect();
        if expected.is_empty() {
            continue;
        }
        let expr = fts_match_expr(&query_tokens(text), 24);
        let mut stmt = conn
            .prepare("SELECT rowid FROM chunk_fts WHERE chunk_fts MATCH ?1 ORDER BY bm25(chunk_fts) LIMIT 30")
            .unwrap();
        let actual: Vec<i64> = stmt
            .query_map([&expr], |row| row.get::<_, i64>(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        let score = jaccard(&actual, &expected);
        total += score;
        counted += 1;
        if score < worst.0 {
            worst = (
                score,
                format!("{}: {}", query["id"].as_str().unwrap_or("?"), text),
            );
        }
        assert!(
            score >= 0.95,
            "Jaccard={score:.3} < 0.95（{}）",
            query["id"].as_str().unwrap_or("?")
        );
    }
    let mean = total / counted.max(1) as f64;
    println!(
        "FTS top30 Jaccard：mean={mean:.4} worst={:.4}（{}）",
        worst.0, worst.1
    );
    assert!(mean >= 0.99, "平均 Jaccard={mean:.4} 低于 0.99");
}
