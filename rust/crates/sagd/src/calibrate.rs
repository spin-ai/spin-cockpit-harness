//! 校准 CLI：`sagd --calibrate <dataset.jsonl> --out <artifact.json>`（不启动服务、不联网）。
//!
//! 为什么放在 `sagd` 里而不是 Node：特征抽取只有一个实现（`sag-decision::heuristic::features`），
//! 评测脚本只负责按规则生成 `(query, evidence, candidate, label)`，拟合与 ECE/Brier 都在 Rust 侧，
//! 避免同一套特征在两种语言里各写一遍、慢慢漂移。

use sag_decision::calibration::{sha256_hex, CalibrationPair};
use std::path::Path;

#[derive(Debug, Clone)]
pub struct CalibrateArgs {
    pub dataset: String,
    pub out: String,
    /// 源 kb.db：用它的 chunk 数 + df 现算 IDF，训练与运行时同一口径
    pub db: Option<String>,
    pub valid_ratio: f64,
    pub fitted_at: Option<String>,
}

/// 生成产物；返回摘要 JSON（stdout 只打印这一行，方便脚本解析）。
pub fn run(args: &CalibrateArgs) -> Result<serde_json::Value, String> {
    let bytes = std::fs::read(&args.dataset)
        .map_err(|e| format!("读取校准集失败 {}: {e}", args.dataset))?;
    let text = String::from_utf8(bytes.clone()).map_err(|e| format!("校准集不是 UTF-8：{e}"))?;
    let mut pairs: Vec<CalibrationPair> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (line_no, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let pair: CalibrationPair = serde_json::from_str(line)
            .map_err(|e| format!("第 {} 行不是合法 JSON：{e}", line_no + 1))?;
        if !seen.insert(pair.id.clone()) {
            return Err(format!("校准集 id 重复：{}", pair.id));
        }
        pairs.push(pair);
    }
    if pairs.is_empty() {
        return Err("校准集为空".to_string());
    }
    let fitted_at = args
        .fitted_at
        .clone()
        .unwrap_or_else(|| format!("unix:{}", unix_now()));

    // IDF 必须和运行时一致：直接读同一份 kb.db 的 chunk 数 + df，不在 JS 侧复刻公式。
    let mut idf_by_query: std::collections::HashMap<
        String,
        std::collections::HashMap<String, f64>,
    > = std::collections::HashMap::new();
    let mut corpus_chunks = 0usize;
    if let Some(db) = &args.db {
        use sag_core::CandidateSource;
        let mut store =
            sag_index::open(Path::new(db)).map_err(|e| format!("打开语料索引失败 {db}: {e}"))?;
        corpus_chunks = store.chunk_count().map_err(|e| e.to_string())?;
        for pair in &pairs {
            if idf_by_query.contains_key(&pair.query_id) {
                continue;
            }
            let mut seen = std::collections::HashSet::new();
            let mut map = std::collections::HashMap::new();
            for token in sag_core::tokenize::query_tokens(&pair.query) {
                if !seen.insert(token.clone()) {
                    continue;
                }
                let df = store.doc_freq(&token).map_err(|e| e.to_string())? as f64;
                // 与运行时 query_stats_of 同一口径：df=0 的 token 不进 IDF，
                // 否则分词边界 bigram 会以最高 IDF 混进「稀有词覆盖率」。
                if df == 0.0 {
                    continue;
                }
                map.insert(token, (1.0 + corpus_chunks as f64 / (1.0 + df)).ln());
            }
            idf_by_query.insert(pair.query_id.clone(), map);
        }
    }
    let (artifact, train, valid) = sag_decision::calibration::fit_artifact(
        &pairs,
        args.valid_ratio,
        format!("sha256:{}", sha256_hex(&bytes)),
        fitted_at,
        &idf_by_query,
        corpus_chunks,
    )
    .map_err(|e| e.to_string())?;

    let body = serde_json::to_string_pretty(&artifact).map_err(|e| e.to_string())?;
    let out = Path::new(&args.out);
    if let Some(parent) = out.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
    }
    std::fs::write(out, format!("{body}\n")).map_err(|e| format!("写入产物失败：{e}"))?;
    Ok(serde_json::json!({
        "dataset": args.dataset,
        "artifact": args.out,
        "pairs": artifact.n,
        "corpusChunks": artifact.corpus_chunks,
        "split": artifact.split,
        "params": { "a": artifact.params.a, "b": artifact.params.b },
        "train": { "n": train.n, "ece": train.ece, "brier": train.brier, "auc": train.auc },
        "valid": { "n": valid.n, "ece": valid.ece, "brier": valid.brier, "auc": valid.auc, "accuracy": valid.accuracy },
        "passed": artifact.passed,
        "thresholds": artifact.thresholds,
        "dataHash": artifact.data_hash,
        "featureVersion": artifact.feature_version,
    }))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(id: &str, qid: &str, query: &str, text: &str, label: u8) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "queryId": qid,
            "query": query,
            "evidence": [],
            "candidate": { "heading": "检索", "text": text },
            "label": label,
            "source": "test"
        })
    }

    #[test]
    fn writes_artifact_and_reports_metrics() {
        let dir = std::env::temp_dir().join(format!("sagd-cal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dataset = dir.join("dataset.jsonl");
        let out = dir.join("heuristic.json");
        let mut rows = Vec::new();
        for i in 0..20 {
            rows.push(pair(
                &format!("{i}-pos"),
                &format!("q{i}"),
                &format!("知识库检索怎么融合关键词与向量 rule{i}"),
                &format!("知识库检索用 RRF 融合关键词与向量召回 rule{i}。"),
                1,
            ));
            rows.push(pair(
                &format!("{i}-neg"),
                &format!("q{i}"),
                &format!("知识库检索怎么融合关键词与向量 rule{i}"),
                &format!("野餐清单里有水和干粮 day{i}。"),
                0,
            ));
        }
        let body: String = rows
            .iter()
            .map(|v| serde_json::to_string(v).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&dataset, format!("{body}\n")).unwrap();
        let summary = run(&CalibrateArgs {
            dataset: dataset.display().to_string(),
            out: out.display().to_string(),
            db: None,
            valid_ratio: 0.5,
            fitted_at: Some("2026-01-01T00:00:00Z".into()),
        })
        .unwrap();
        assert_eq!(summary["pairs"], 40);
        assert_eq!(summary["passed"], true);
        assert_eq!(summary["featureVersion"], sag_decision::FEATURE_VERSION);
        let artifact = sag_decision::Artifact::load(&out).unwrap();
        assert_eq!(artifact.fitted_at, "2026-01-01T00:00:00Z");
        assert!(artifact.data_hash.starts_with("sha256:"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_duplicate_ids() {
        let dir = std::env::temp_dir().join(format!("sagd-cal-dup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dataset = dir.join("dataset.jsonl");
        let row = pair("same", "q1", "知识库检索", "知识库检索用 RRF。", 1);
        let body = format!(
            "{}\n{}\n",
            serde_json::to_string(&row).unwrap(),
            serde_json::to_string(&row).unwrap()
        );
        std::fs::write(&dataset, body).unwrap();
        let error = run(&CalibrateArgs {
            dataset: dataset.display().to_string(),
            out: dir.join("out.json").display().to_string(),
            db: None,
            valid_ratio: 0.4,
            fitted_at: None,
        })
        .unwrap_err();
        assert!(error.contains("id 重复"), "{error}");
        std::fs::remove_dir_all(&dir).ok();
    }
}
