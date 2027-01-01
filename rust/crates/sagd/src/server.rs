//! stdio JSON-RPC 服务端。
//!
//! 行协议（方案 §7.2）：
//! ```text
//! → {"id":1,"method":"hello","params":{}}
//! ← {"id":1,"ok":true,"result":{...}}
//! ← {"type":"call","id":"d1","method":"decision.evaluate","params":{...}}   # 仅 provider=host
//! → {"type":"reply","id":"d1","ok":true,"result":[{"candidate_id":1,"p":0.72}]}
//! ```
//! stdout 只走协议；日志走 stderr，由 Node 加 `[sagd]` 前缀。

use sag_core::sag2::{run, SagConfig, Strategy};
use sag_core::{Decision, DecisionError, DecisionModel, DecisionRequest, Scope};
use sag_decision::{
    Artifact, CascadeDecider, CircuitBreaker, HeuristicModel, LogisticModel, ProviderKind,
    ResilientDecider,
};
use sag_index::{cache_key, fts5_available, open, query_hash, sha256_hex, IndexStore, RunRecord};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::io::{self, BufRead, BufReader, StdoutLock, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const PROTOCOL: &str = "sagd/1";
const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;
const HOST_CALL_TIMEOUT_MS: u64 = 2000;

type StdinReader = BufReader<io::StdinLock<'static>>;

struct RpcError {
    code: &'static str,
    message: String,
}

impl RpcError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

struct State {
    db_path: Option<PathBuf>,
    store: Option<IndexStore>,
    /// 决策缓存单独一条连接：检索连接在循环里被可变借用，缓存只读/写自己的表
    cache_store: Option<IndexStore>,
    config: SagConfig,
    provider: ProviderKind,
    allow_remote: bool,
    /// 已加载并通过闸门的校准产物；None → heuristic 用原始手工权重
    calibration: Option<Artifact>,
    cache_ttl_secs: i64,
    cache_max: i64,
    /// 远程 provider 的熔断器：3 次失败 / p95 超预算 → 5 分钟直接走 heuristic
    breaker: CircuitBreaker,
    /// 级联：只用 heuristic 筛出不确定候选再送远程（0 = 关闭）
    cascade_low: f32,
    cascade_high: f32,
    model: String,
    prompt_version: String,
    started: Instant,
    fts5: bool,
}

fn write_line<W: Write>(writer: &mut W, value: &Value) -> Result<(), String> {
    let line = serde_json::to_string(value).map_err(|e| e.to_string())?;
    writer
        .write_all(line.as_bytes())
        .map_err(|e| e.to_string())?;
    writer.write_all(b"\n").map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

fn as_f64(value: Option<&Value>) -> Option<f64> {
    value.and_then(|v| v.as_f64())
}

fn as_usize(value: Option<&Value>) -> Option<usize> {
    value.and_then(|v| v.as_u64()).map(|v| v as usize)
}

fn parse_query_vec(value: Option<&Value>) -> Option<Vec<f32>> {
    let array = value?.as_array()?;
    if array.is_empty() {
        return None;
    }
    Some(
        array
            .iter()
            .map(|v| v.as_f64().unwrap_or(0.0) as f32)
            .collect(),
    )
}

fn parse_scope(params: &Value) -> Scope {
    Scope {
        kb: params
            .get("kb")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        doc_ids: params
            .get("docIds")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        source_types: params
            .get("sourceTypes")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
    }
}

/// 远程/回调 provider：Rust → Node 发 `decision.evaluate`，Node 用 Ark/自建模型打分。
/// 密钥与出网开关都在 Node；这里只认「每个候选一个 p ∈ [0,1]」。
struct HostDecider<'a> {
    io: RefCell<HostIo<'a>>,
    timeout: Duration,
    provider: &'static str,
}

struct HostIo<'a> {
    reader: &'a mut StdinReader,
    writer: &'a mut StdoutLock<'static>,
    seq: u64,
}

impl<'a> HostDecider<'a> {
    fn new(
        reader: &'a mut StdinReader,
        writer: &'a mut StdoutLock<'static>,
        provider: &'static str,
    ) -> Self {
        Self {
            io: RefCell::new(HostIo {
                reader,
                writer,
                seq: 0,
            }),
            timeout: Duration::from_millis(HOST_CALL_TIMEOUT_MS),
            provider,
        }
    }
}

impl DecisionModel for HostDecider<'_> {
    fn id(&self) -> &str {
        self.provider
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let mut io = self.io.borrow_mut();
        io.seq += 1;
        let call_id = format!("d{}", io.seq);
        let message = json!({
            "type": "call",
            "id": call_id,
            "method": "decision.evaluate",
            "params": {
                "query": req.query,
                "evidence": req.evidence,
                "candidates": req.candidates,
            }
        });
        write_line(io.writer, &message).map_err(DecisionError::Provider)?;

        let deadline = Instant::now() + self.timeout;
        loop {
            if Instant::now() >= deadline {
                return Err(DecisionError::Timeout);
            }
            let mut line = String::new();
            let read = io
                .reader
                .read_line(&mut line)
                .map_err(|e| DecisionError::Provider(e.to_string()))?;
            if read == 0 {
                return Err(DecisionError::Unavailable(
                    "stdin closed during decision".into(),
                ));
            }
            let value: Value = match serde_json::from_str(line.trim()) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let is_reply = value.get("type").and_then(|t| t.as_str()) == Some("reply");
            let same_id = value.get("id").and_then(|i| i.as_str()) == Some(call_id.as_str());
            if is_reply && same_id {
                if value.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                    let message = value
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(|m| m.as_str())
                        .unwrap_or("decision callback failed");
                    return Err(DecisionError::Provider(message.to_string()));
                }
                let result = value
                    .get("result")
                    .and_then(|r| r.as_array())
                    .cloned()
                    .unwrap_or_default();
                let decisions = result
                    .iter()
                    .filter_map(|item| {
                        let id = item.get("candidate_id")?.as_i64()?;
                        let p = item.get("p")?.as_f64()? as f32;
                        Some(Decision {
                            candidate_id: id,
                            p,
                            label: item.get("label").and_then(|v| v.as_bool()),
                            raw: item.get("raw").and_then(|v| v.as_f64()).map(|v| v as f32),
                            provider: item
                                .get("provider")
                                .and_then(|v| v.as_str())
                                .unwrap_or(self.provider)
                                .to_string(),
                        })
                    })
                    .collect();
                return Ok(decisions);
            }
            // 回调等待期间不接受嵌套请求：明确回 busy，而不是静默丢
            let busy = json!({
                "id": value.get("id").cloned().unwrap_or(Value::Null),
                "ok": false,
                "error": {"code": "busy", "message": "decision callback in progress"}
            });
            write_line(io.writer, &busy).map_err(DecisionError::Provider)?;
        }
    }
}

/// 概率型 provider 的后校准：artifact.params 作用在 logit(p) 上（Platt scaling）。
/// 只用于 provider=divina：heuristic 的校准在 LogisticModel 里走特征；
/// host 留给厂商自身校准。原始概率保留在 `raw`。
struct CalibratedDecider<'a> {
    inner: &'a dyn DecisionModel,
    a: f64,
    b: f64,
}

impl<'a> CalibratedDecider<'a> {
    fn new(inner: &'a dyn DecisionModel, artifact: &Artifact) -> Self {
        Self {
            inner,
            a: artifact.params.a,
            b: artifact.params.b,
        }
    }
}

impl DecisionModel for CalibratedDecider<'_> {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let raw = self.inner.score(req)?;
        Ok(raw
            .into_iter()
            .map(|d| {
                let raw_p = d.raw.unwrap_or(d.p);
                let p0 = (raw_p as f64).clamp(1e-6, 1.0 - 1e-6);
                let logit = (p0 / (1.0 - p0)).ln();
                let calibrated = (1.0 / (1.0 + (-(self.a * logit + self.b)).exp()))
                    .clamp(0.001, 0.999) as f32;
                let label = Some(calibrated >= 0.5);
                Decision {
                    candidate_id: d.candidate_id,
                    p: calibrated,
                    label,
                    raw: Some(raw_p),
                    provider: d.provider,
                }
            })
            .collect())
    }
}

/// 决策缓存装饰器：key 由 provider/model/prompt/query/chunk/context 组成（方案 §6.5）。
/// 命中直接返回，未命中才调 provider；写缓存失败不影响检索。
struct CacheDecider<'a> {
    inner: &'a dyn DecisionModel,
    cache: &'a IndexStore,
    provider: String,
    model: String,
    prompt_version: String,
    query_hash: String,
    ttl_secs: i64,
    hits: RefCell<u64>,
    misses: RefCell<u64>,
}

impl DecisionModel for CacheDecider<'_> {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let context_hash = sha256_hex(&req.evidence.join("\u{1}"));
        let mut out: Vec<Decision> = Vec::new();
        let mut missing: Vec<sag_core::Candidate> = Vec::new();

        for candidate in &req.candidates {
            let chunk_hash = sha256_hex(&candidate.text);
            let key = cache_key(
                &self.provider,
                &self.model,
                &self.prompt_version,
                &self.query_hash,
                &chunk_hash,
                &context_hash,
            );
            match self.cache.cache_get(&key).ok().flatten() {
                Some(hit) => {
                    *self.hits.borrow_mut() += 1;
                    out.push(Decision {
                        candidate_id: candidate.candidate_id,
                        p: hit.p,
                        label: hit.label,
                        raw: None,
                        provider: self.provider.clone(),
                    });
                }
                None => missing.push(candidate.clone()),
            }
        }

        if !missing.is_empty() {
            let sub = DecisionRequest {
                query: req.query.clone(),
                evidence: req.evidence.clone(),
                candidates: missing.clone(),
                query_idf: req.query_idf.clone(),
            };
            let decisions = self.inner.score(&sub)?;
            for decision in &decisions {
                let Some(candidate) = sub
                    .candidates
                    .iter()
                    .find(|c| c.candidate_id == decision.candidate_id)
                else {
                    continue;
                };
                let key = cache_key(
                    &self.provider,
                    &self.model,
                    &self.prompt_version,
                    &self.query_hash,
                    &sha256_hex(&candidate.text),
                    &context_hash,
                );
                let _ = self.cache.cache_put(
                    &key,
                    &self.provider,
                    &self.model,
                    decision.p,
                    decision.label,
                    None,
                    self.ttl_secs,
                );
            }
            *self.misses.borrow_mut() += decisions.len() as u64;
            out.extend(decisions);
        }
        Ok(out)
    }
}

fn hello(state: &State) -> Value {
    json!({
        "protocol": PROTOCOL,
        "version": env!("CARGO_PKG_VERSION"),
        "schema": sag_index::SCHEMA_VERSION,
        "tokenizer": sag_core::TOKENIZER_VERSION,
        "chunker": sag_core::CHUNKER_VERSION,
        "fts5": state.fts5,
        "features": ["index.rebuild", "search.query", "sag2-local", "decision.heuristic", "decision.calibrated", "decision.host", "answerability", "kb.docs", "kb.folders", "kb.tags", "kb.gallery"],
    })
}

fn health(state: &State) -> Result<Value, RpcError> {
    let stats = match state.store.as_ref() {
        Some(store) => {
            let stats = store
                .stats()
                .map_err(|e| RpcError::new("db-error", e.to_string()))?;
            json!({
                "documents": stats.documents,
                "chunks": stats.chunks,
                "vectors": stats.vectors,
                "dim": stats.dim,
                "schema": stats.schema_version,
                "tokenizer": stats.tokenizer,
                "chunker": stats.chunker,
            })
        }
        None => Value::Null,
    };
    Ok(json!({
        "ok": state.store.is_some(),
        "db": state.db_path.as_ref().map(|p| p.display().to_string()),
        "uptime_ms": state.started.elapsed().as_millis() as u64,
        "version": env!("CARGO_PKG_VERSION"),
        "fts5": state.fts5,
        "stats": stats,
        "provider": state.provider.as_str(),
        "strategy": state.config.strategy.as_str(),
        "calibration": state.calibration.as_ref().map(|a| a.summary()),
    }))
}

fn configure(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    if let Some(strategy) = params.get("strategy").and_then(|v| v.as_str()) {
        state.config.strategy = Strategy::parse(strategy)
            .ok_or_else(|| RpcError::new("bad-strategy", format!("未知策略：{strategy}")))?;
    }
    if params.get("allowRemote").and_then(|v| v.as_bool()) == Some(true) {
        state.allow_remote = true;
    }
    if let Some(value) = params.get("calibrationPath") {
        match value {
            Value::String(path) if !path.trim().is_empty() => {
                let artifact = Artifact::load(std::path::Path::new(path)).map_err(|e| {
                    RpcError::new("bad-calibration", format!("校准产物不可用：{e}"))
                })?;
                // 产物自带在验证集上挑出的 τ；调用方随后显式传 tau 可以覆盖。
                state.config.tau = artifact.tau.clamp(0.0, 1.0);
                state.calibration = Some(artifact);
            }
            Value::Null | Value::String(_) => state.calibration = None,
            _ => {
                return Err(RpcError::new(
                    "bad-calibration",
                    "calibrationPath 必须是字符串或 null",
                ))
            }
        }
    }
    if let Some(provider) = params.get("provider").and_then(|v| v.as_str()) {
        let kind = ProviderKind::parse(provider).ok_or_else(|| {
            RpcError::new("bad-provider", format!("未知决策 provider：{provider}"))
        })?;
        if kind.requires_calibration() {
            if !state.allow_remote {
                return Err(RpcError::new(
                    "remote-disabled",
                    "远程决策默认关闭：configure 必须显式传 allowRemote=true",
                ));
            }
            let calibrated = state
                .calibration
                .as_ref()
                .filter(|a| a.provider == kind.as_str());
            if calibrated.is_none() {
                return Err(RpcError::new(
                    "no-calibration",
                    format!(
                        "provider={} 没有 calibration/{}.json（先用本地校准集过 ECE≤0.10 / Brier≤0.20）",
                        kind.as_str(),
                        kind.as_str()
                    ),
                ));
            }
        }
        state.provider = kind;
    }
    if let Some(budget) = params.get("budget") {
        if let Some(v) = as_usize(budget.get("maxHops")) {
            state.config.max_hops = v.clamp(0, 4);
        }
        if let Some(v) = as_usize(budget.get("maxCandidatesPerHop")) {
            state.config.max_candidates_per_hop = v.clamp(1, 100);
        }
        if let Some(v) = as_usize(budget.get("maxDecisions")) {
            state.config.max_decisions = v.clamp(0, 200);
        }
        if let Some(v) = as_usize(budget.get("deadlineMs")) {
            state.config.deadline_ms = v.clamp(50, 30_000) as u64;
        }
        if let Some(v) = as_usize(budget.get("expansionTerms")) {
            state.config.expansion_terms = v.min(16);
        }
        if let Some(v) = budget.get("answerability").and_then(|v| v.as_bool()) {
            state.config.answerability = v;
        }
        if let Some(v) = as_usize(budget.get("laterHopSlots")) {
            state.config.later_hop_slots = v.min(4);
        }
        if let Some(v) = budget.get("dynamicHops").and_then(|v| v.as_bool()) {
            state.config.dynamic_hops = v;
        }
        if let Some(v) = as_usize(budget.get("smallCorpusChunks")) {
            state.config.small_corpus_chunks = v.max(1);
        }
        if let Some(v) = budget.get("queryVariants").and_then(|v| v.as_bool()) {
            state.config.query_variants = v;
        }
        if let Some(v) = budget.get("rareQuery").and_then(|v| v.as_bool()) {
            state.config.rare_query = v;
        }
        if let Some(v) = budget.get("rareQuerySelective").and_then(|v| v.as_bool()) {
            state.config.rare_query_selective = v;
        }
        if let Some(v) = as_usize(budget.get("rareQueryMinClauses")) {
            state.config.rare_query_min_clauses = v.clamp(1, 8);
        }
        if let Some(v) = as_f64(budget.get("rareQueryWeight")) {
            state.config.rare_query_weight = v.clamp(0.0, 2.0);
        }
        if let Some(v) = as_usize(budget.get("rareQuerySlots")) {
            state.config.rare_query_slots = v.min(4);
        }
        if let Some(v) = as_f64(budget.get("answerabilityFloor")) {
            state.config.answerability_floor = v.clamp(0.0, 100.0);
        }
        if let Some(v) = as_f64(budget.get("latinOovThreshold")) {
            state.config.latin_oov_threshold = v.clamp(0.0, 1.0);
        }
    }
    if let Some(v) = params.get("answerability").and_then(|v| v.as_bool()) {
        state.config.answerability = v;
    }
    if let Some(tau) = as_f64(params.get("tau")) {
        state.config.tau = (tau as f32).clamp(0.0, 1.0);
    }
    if let Some(v) = params.get("expansion").and_then(|v| v.as_bool()) {
        state.config.expansion = v;
    }
    if let Some(v) = params.get("trace").and_then(|v| v.as_bool()) {
        state.config.trace_content = v;
    }
    if let Some(v) = as_usize(params.get("limit")) {
        state.config.limit = v.clamp(1, 100);
    }
    if let Some(v) = as_f64(params.get("cascadeLow")) {
        state.cascade_low = (v as f32).clamp(0.0, 1.0);
    }
    if let Some(v) = as_f64(params.get("cascadeHigh")) {
        state.cascade_high = (v as f32).clamp(0.0, 1.0);
    }
    if let Some(v) = params.get("cacheTtlDays").and_then(|v| v.as_i64()) {
        state.cache_ttl_secs = v.max(0) * 24 * 3600;
    }
    Ok(json!({
        "strategy": state.config.strategy.as_str(),
        "provider": state.provider.as_str(),
        "allowRemote": state.allow_remote,
        "calibration": state.calibration.as_ref().map(|a| a.summary()),
        "budget": {
            "maxHops": state.config.max_hops,
            "maxCandidatesPerHop": state.config.max_candidates_per_hop,
            "maxDecisions": state.config.max_decisions,
            "deadlineMs": state.config.deadline_ms,
            "expansionTerms": state.config.expansion_terms,
            "answerability": state.config.answerability,
            "queryVariants": state.config.query_variants,
            "dynamicHops": state.config.dynamic_hops,
            "smallCorpusChunks": state.config.small_corpus_chunks,
            "rareQuery": state.config.rare_query,
            "rareQuerySelective": state.config.rare_query_selective,
            "rareQueryMinClauses": state.config.rare_query_min_clauses,
            "rareQueryWeight": state.config.rare_query_weight,
            "rareQuerySlots": state.config.rare_query_slots,
            "laterHopSlots": state.config.later_hop_slots,
            "answerabilityFloor": state.config.answerability_floor,
            "latinOovThreshold": state.config.latin_oov_threshold,
        },
        "tau": state.config.tau,
        "expansion": state.config.expansion,
        "limit": state.config.limit,
        "cascade": { "low": state.cascade_low, "high": state.cascade_high },
        "breaker": state.breaker.snapshot(),
    }))
}

fn open_both(path: &str) -> Result<(IndexStore, IndexStore), RpcError> {
    let store =
        open(std::path::Path::new(path)).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let cache =
        open(std::path::Path::new(path)).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    Ok((store, cache))
}

fn index_rebuild(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let from = params
        .get("from")
        .and_then(|v| v.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.rebuild 需要 from（源 kb.db）"))?;
    let to = params
        .get("to")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| state.db_path.as_ref().map(|p| p.display().to_string()))
        .ok_or_else(|| RpcError::new("no-index", "没有目标库：先 index.open 或传 to"))?;
    let report = {
        let _guard = sag_index::index_guard();
        sag_index::rebuild_from(std::path::Path::new(from), std::path::Path::new(&to))
            .map_err(|e| RpcError::new("rebuild-failed", e.to_string()))?
    };
    let (store, cache) = open_both(&to)?;
    state.store = Some(store);
    state.cache_store = Some(cache);
    state.db_path = Some(PathBuf::from(&to));
    Ok(serde_json::to_value(report).unwrap_or(Value::Null))
}

fn index_wiki_upsert(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let source_type = params
        .get("sourceType")
        .and_then(|v| v.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.upsert 需要 sourceType"))?;
    if source_type != "page" && source_type != "source" {
        return Err(RpcError::new(
            "bad-params",
            format!("sourceType 只能是 page / source（收到 {source_type}）"),
        ));
    }
    let source_id = params
        .get("sourceId")
        .and_then(|v| v.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.upsert 需要 sourceId"))?;
    let title = params.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let markdown = params
        .get("markdown")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let chunks = {
        let _guard = sag_index::index_guard();
        let mut store =
            sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
        store
            .upsert_wiki_source(source_type, source_id, title, markdown)
            .map_err(|e| RpcError::new("index-failed", e))?
    };
    Ok(json!({
        "sourceType": source_type,
        "sourceId": source_id,
        "chunks": chunks,
        "removed": chunks == 0,
    }))
}

fn index_wiki_remove(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let source_type = params
        .get("sourceType")
        .and_then(|v| v.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.remove 需要 sourceType"))?;
    let source_id = params
        .get("sourceId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.remove 需要 sourceId"))?;
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    {
        let _guard = sag_index::index_guard();
        let mut store =
            sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
        // 空正文 = 删除：不留半份
        store
            .upsert_wiki_source(source_type, source_id, "", "")
            .map_err(|e| RpcError::new("index-failed", e))?;
    }
    Ok(json!({ "sourceType": source_type, "sourceId": source_id, "removed": true }))
}

/// v5：Node 侧 embedding 的结果写回索引。只收 `{dim, rows: [[chunkId, [f32...]]]}`，
/// 不接受任意 SQL；写完后回报还差多少 chunk（`gap=0` 即向量齐全）。
fn index_vectors_put(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let dim = as_usize(params.get("dim"))
        .filter(|value| *value > 0)
        .ok_or_else(|| RpcError::new("bad-params", "index.vectors.put 需要 dim"))?;
    let rows = params
        .get("rows")
        .and_then(|value| value.as_array())
        .ok_or_else(|| RpcError::new("bad-params", "index.vectors.put 需要 rows"))?;
    let mut parsed: Vec<(i64, Vec<f32>)> = Vec::with_capacity(rows.len());
    for row in rows {
        let pair = row
            .as_array()
            .filter(|pair| pair.len() == 2)
            .ok_or_else(|| RpcError::new("bad-params", "rows 每项必须是 [chunkId, [f32...]]"))?;
        let chunk_id = pair[0]
            .as_i64()
            .ok_or_else(|| RpcError::new("bad-params", "chunkId 必须是整数"))?;
        let vector = pair[1]
            .as_array()
            .ok_or_else(|| RpcError::new("bad-params", "向量必须是数组"))?
            .iter()
            .map(|value| value.as_f64().unwrap_or(0.0) as f32)
            .collect::<Vec<f32>>();
        parsed.push((chunk_id, vector));
    }
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let _guard = sag_index::index_guard();
    let mut store = sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let written = store
        .put_vectors(dim, &parsed)
        .map_err(|e| RpcError::new("vector-failed", e))?;
    let gap = store
        .vector_gap()
        .map_err(|e| RpcError::new("db-error", e.to_string()))?;
    Ok(json!({ "written": written, "received": parsed.len(), "gap": gap }))
}

/// P4：Node 摄入资料后把 documents + chunks 镜像到索引（单写者仍是 Node，Rust 只做镜像写）。
///
/// 入参：`{document, chunks: [[page_no, heading, char_start, char_end, text]]}`；
/// 向量随 chunk 写（`vectors: [[chunkIndex, [f32...]]]`，可选）。
fn index_doc_upsert(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let document = params
        .get("document")
        .ok_or_else(|| RpcError::new("bad-params", "index.doc.upsert 需要 document"))?;
    let doc_id = document
        .get("id")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| RpcError::new("bad-params", "document.id 必填"))?;
    let chunks = params
        .get("chunks")
        .and_then(|value| value.as_array())
        .ok_or_else(|| RpcError::new("bad-params", "index.doc.upsert 需要 chunks"))?;
    let mut parsed: Vec<(i64, i64, String, i64, i64, String)> = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let item = chunk
            .as_array()
            .filter(|item| item.len() == 5)
            .ok_or_else(|| {
                RpcError::new(
                    "bad-params",
                    "chunks 每项是 [page_no, heading, start, end, text]",
                )
            })?;
        parsed.push((
            0,
            item[0].as_i64().unwrap_or(0),
            item[1].as_str().unwrap_or("").to_string(),
            item[2].as_i64().unwrap_or(0),
            item[3].as_i64().unwrap_or(0),
            item[4].as_str().unwrap_or("").to_string(),
        ));
    }
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let _guard = sag_index::index_guard();
    let mut store = sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    store
        .upsert_document(document)
        .map_err(|e| RpcError::new("db-error", e))?;
    let written = store
        .upsert_doc_chunks(doc_id, &parsed)
        .map_err(|e| RpcError::new("index-failed", e))?;
    Ok(json!({ "docId": doc_id, "chunks": written }))
}

fn index_doc_remove(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let doc_id = params
        .get("docId")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| RpcError::new("bad-params", "index.doc.remove 需要 docId"))?;
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let _guard = sag_index::index_guard();
    let mut store = sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let removed = store
        .remove_document(doc_id)
        .map_err(|e| RpcError::new("index-failed", e))?;
    Ok(json!({ "docId": doc_id, "removed": removed }))
}

/// 某个 Wiki 来源里还没向量的 chunk：Node 拿这里的 `text` 去算 embedding 再回写。
fn index_wiki_vectors(state: &mut State, params: &Value) -> Result<Value, RpcError> {
    let source_type = params
        .get("sourceType")
        .and_then(|value| value.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.vectors 需要 sourceType"))?;
    let source_id = params
        .get("sourceId")
        .and_then(|value| value.as_str())
        .ok_or_else(|| RpcError::new("bad-params", "index.wiki.vectors 需要 sourceId"))?;
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let _guard = sag_index::index_guard();
    let store = sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let pending = store
        .pending_vectors(Some(source_type), Some(source_id))
        .map_err(|e| RpcError::new("db-error", e.to_string()))?;
    Ok(json!({
        "plan": pending.into_iter().map(|(id, text)| json!({"chunkId": id, "text": text})).collect::<Vec<_>>(),
    }))
}

fn index_wiki_stats(state: &mut State) -> Result<Value, RpcError> {
    let path = state
        .db_path
        .clone()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;
    let store = sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let stats = store
        .source_stats()
        .map_err(|e| RpcError::new("db-error", e.to_string()))?;
    let mut by_type: std::collections::BTreeMap<String, (usize, i64)> =
        std::collections::BTreeMap::new();
    for (kind, _id, count) in &stats {
        let entry = by_type.entry(kind.clone()).or_insert((0, 0));
        entry.0 += 1;
        entry.1 += *count;
    }
    Ok(json!({
        "sources": stats.into_iter().map(|(kind, id, n)| json!({"sourceType": kind, "sourceId": id, "chunks": n})).collect::<Vec<_>>(),
        "byType": by_type.into_iter().map(|(kind, (sources, chunks))| (kind, json!({"sources": sources, "chunks": chunks}))).collect::<serde_json::Map<String, Value>>(),
    }))
}

fn search(
    state: &mut State,
    store: &mut IndexStore,
    params: &Value,
    reader: &mut StdinReader,
    writer: &mut StdoutLock<'static>,
) -> Result<Value, RpcError> {
    let query = params
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let query_vec = parse_query_vec(params.get("queryVec"));
    let scope = parse_scope(params);
    let trace_wanted = params
        .get("trace")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let mut config = state.config.clone();
    if let Some(strategy) = params.get("strategy").and_then(|v| v.as_str()) {
        config.strategy = Strategy::parse(strategy)
            .ok_or_else(|| RpcError::new("bad-strategy", strategy.to_string()))?;
    }
    if let Some(v) = as_usize(params.get("limit")) {
        config.limit = v.clamp(1, 100);
    }
    if let Some(v) = params.get("expansion").and_then(|v| v.as_bool()) {
        config.expansion = v;
    }
    if let Some(tau) = as_f64(params.get("tau")) {
        config.tau = (tau as f32).clamp(0.0, 1.0);
    }
    if let Some(v) = params.get("answerability").and_then(|v| v.as_bool()) {
        config.answerability = v;
    }
    if let Some(budget) = params.get("budget") {
        if let Some(v) = as_usize(budget.get("maxHops")) {
            config.max_hops = v.clamp(0, 4);
        }
        if let Some(v) = as_usize(budget.get("maxCandidatesPerHop")) {
            config.max_candidates_per_hop = v.clamp(1, 100);
        }
        if let Some(v) = as_usize(budget.get("maxDecisions")) {
            config.max_decisions = v.clamp(0, 200);
        }
        if let Some(v) = as_usize(budget.get("deadlineMs")) {
            config.deadline_ms = v.clamp(50, 30_000) as u64;
        }
        if let Some(v) = budget.get("answerability").and_then(|v| v.as_bool()) {
            config.answerability = v;
        }
        if let Some(v) = as_usize(budget.get("laterHopSlots")) {
            config.later_hop_slots = v.min(4);
        }
        if let Some(v) = budget.get("dynamicHops").and_then(|v| v.as_bool()) {
            config.dynamic_hops = v;
        }
        if let Some(v) = as_usize(budget.get("smallCorpusChunks")) {
            config.small_corpus_chunks = v.max(1);
        }
        if let Some(v) = budget.get("queryVariants").and_then(|v| v.as_bool()) {
            config.query_variants = v;
        }
        if let Some(v) = budget.get("rareQuery").and_then(|v| v.as_bool()) {
            config.rare_query = v;
        }
        if let Some(v) = budget.get("rareQuerySelective").and_then(|v| v.as_bool()) {
            config.rare_query_selective = v;
        }
        if let Some(v) = as_usize(budget.get("rareQueryMinClauses")) {
            config.rare_query_min_clauses = v.clamp(1, 8);
        }
        if let Some(v) = as_f64(budget.get("rareQueryWeight")) {
            config.rare_query_weight = v.clamp(0.0, 2.0);
        }
        if let Some(v) = as_usize(budget.get("rareQuerySlots")) {
            config.rare_query_slots = v.min(4);
        }
        if let Some(v) = as_f64(budget.get("answerabilityFloor")) {
            config.answerability_floor = v.clamp(0.0, 100.0);
        }
        if let Some(v) = as_f64(budget.get("latinOovThreshold")) {
            config.latin_oov_threshold = v.clamp(0.0, 1.0);
        }
    }

    let provider = state.provider;
    let qhash = query_hash(&query);
    let db_path = state.db_path.clone();
    let cache = state
        .cache_store
        .as_ref()
        .ok_or_else(|| RpcError::new("no-index", "索引未打开"))?;

    let mut cache_hits = 0u64;
    let mut cache_misses = 0u64;
    // provider=heuristic 且已有校准产物 → 2 参数 logistic；否则原始手工权重。
    // 远程/回调失败一律回落到这个 base（校准过的 heuristic 优先）。
    let heuristic = HeuristicModel;
    let logistic = state.calibration.clone().map(LogisticModel::new);
    let use_calibrated = provider == ProviderKind::Heuristic && logistic.is_some();
    let base_decider: &dyn sag_core::DecisionModel = match (&logistic, use_calibrated) {
        (Some(model), true) => model,
        _ => &heuristic,
    };
    let base_model = match (&state.calibration, use_calibrated) {
        (Some(artifact), true) => artifact.model_id(),
        _ => state.model.clone(),
    };
    let base = CacheDecider {
        inner: base_decider,
        cache,
        provider: base_decider.id().to_string(),
        model: base_model,
        prompt_version: state.prompt_version.clone(),
        query_hash: qhash.clone(),
        ttl_secs: state.cache_ttl_secs,
        hits: RefCell::new(0),
        misses: RefCell::new(0),
    };

    let result = match provider {
        ProviderKind::Heuristic | ProviderKind::HeuristicUncalibrated => {
            run(store, &base, &query, &config, &scope, query_vec.as_deref())
                .map_err(|e| RpcError::new("search-failed", e))?
        }
        ProviderKind::Host | ProviderKind::Divina | ProviderKind::DivinaUncalibrated => {
            let host = HostDecider::new(reader, writer, provider.as_str());
            let calibrated = state
                .calibration
                .as_ref()
                .filter(|_| provider == ProviderKind::Divina)
                .map(|artifact| CalibratedDecider::new(&host, artifact));
            let primary: &dyn sag_core::DecisionModel = match calibrated.as_ref() {
                Some(model) => model,
                None => &host,
            };
            let resilient = ResilientDecider::new(primary, &state.breaker);
            let decider: Box<dyn sag_core::DecisionModel> =
                if state.cascade_high > state.cascade_low {
                    Box::new(CascadeDecider::new(
                        &resilient,
                        state.cascade_low,
                        state.cascade_high,
                    ))
                } else {
                    Box::new(ResilientDecider::new(primary, &state.breaker))
                };
            let host_cache = CacheDecider {
                inner: decider.as_ref(),
                cache: base.cache,
                provider: provider.as_str().to_string(),
                model: state.model.clone(),
                prompt_version: state.prompt_version.clone(),
                query_hash: qhash.clone(),
                ttl_secs: state.cache_ttl_secs,
                hits: RefCell::new(0),
                misses: RefCell::new(0),
            };
            let mut outcome = run(
                store,
                &host_cache,
                &query,
                &config,
                &scope,
                query_vec.as_deref(),
            )
            .map_err(|e| RpcError::new("search-failed", e))?;
            let failed = matches!(
                outcome.degraded.as_deref(),
                Some("decision-error") | Some("decision-timeout")
            );
            if failed {
                // 回调失败（或已熔断）→ 用 heuristic 重跑一次，不把检索拖死
                let mut retry = run(store, &base, &query, &config, &scope, query_vec.as_deref())
                    .map_err(|e| RpcError::new("search-failed", e))?;
                retry.degraded = outcome.degraded.clone();
                outcome = retry;
            }
            cache_hits += host_cache.hits.borrow().to_owned();
            cache_misses += host_cache.misses.borrow().to_owned();
            outcome
        }
        ProviderKind::Remote => {
            if !state.allow_remote {
                return Err(RpcError::new("remote-disabled", "远程决策默认关闭"));
            }
            // 只留接口：生产包没有内置任何厂商客户端（方案 §6.3 要求先本地校准）
            let mut outcome = run(store, &base, &query, &config, &scope, query_vec.as_deref())
                .map_err(|e| RpcError::new("search-failed", e))?;
            outcome.degraded = Some("decision-error".to_string());
            outcome
        }
    };
    cache_hits += base.hits.borrow().to_owned();
    cache_misses += base.misses.borrow().to_owned();
    // 开发期排查：SAG_DEBUG=1 时把每跳的候选 / 决策 / 接受数打到 stderr，
    // 只看得到统计，不打印正文（trace_content 才是带正文的开关）。
    if std::env::var("SAG_DEBUG").is_ok() {
        eprintln!(
            "[sag] q={} strategy={} provider={} hops={} cand={:?} decisions={} accepted={} expanded={:?} rare={:?} degraded={:?}",
            qhash,
            config.strategy.as_str(),
            provider.as_str(),
            result.trace.hops,
            result.trace.candidates_per_hop,
            result.trace.decisions,
            result.trace.accepted,
            result.trace.expanded,
            result.trace.rare_terms,
            result.degraded
        );
    }

    let trace_json = if config.trace_content || trace_wanted {
        Some(serde_json::to_string(&result.trace).unwrap_or_default())
    } else {
        None
    };
    let cache_store = state.cache_store.as_ref();
    if let Some(cache) = cache_store {
        let _ = cache.record_run(&RunRecord {
            id: result.trace.trace_id.clone(),
            query_hash: qhash,
            strategy: config.strategy.as_str().to_string(),
            provider: provider.as_str().to_string(),
            hops: result.trace.hops,
            decisions: result.trace.decisions,
            accepted: result.trace.accepted,
            latency_ms: result.trace.latency_ms,
            degraded: result.degraded.clone(),
            trace_json,
        });
        let _ = cache.cache_prune(state.cache_max);
    }

    let trace_value = if trace_wanted {
        serde_json::to_value(&result.trace).unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(json!({
        "hits": result.hits,
        "found": result.found,
        "ftsCount": result.fts_count,
        "vecCount": result.vec_count,
        "degraded": result.degraded,
        "sag": {
            "strategy": config.strategy.as_str(),
            "provider": provider.as_str(),
            "decisionProvider": result.trace.provider,
            "hops": result.trace.hops,
            "decisions": result.trace.decisions,
            "accepted": result.trace.accepted,
            "traceId": result.trace.trace_id,
            "latencyMs": result.trace.latency_ms,
            "cacheHits": cache_hits,
            "cacheMisses": cache_misses,
            "breaker": state.breaker.snapshot(),
            "db": db_path.map(|p| p.display().to_string()),
        },
        "trace": trace_value,
    }))
}

fn kb_path(state: &State) -> Result<PathBuf, RpcError> {
    state.db_path.clone().ok_or_else(|| RpcError::new("no-index", "知识库未打开：先 index.open 或传 --db"))
}
fn kb_ids(params: &Value) -> Vec<String> {
    params.get("ids").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default()
}
fn kb_tags(params: &Value) -> Vec<String> {
    params.get("tags").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default()
}
fn kb_docs_list(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let limit = as_usize(params.get("limit")).unwrap_or(200);
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    let docs = kb_store::list_documents(&conn, limit).map_err(|e| RpcError::new("db-error", e))?;
    Ok(Value::Array(docs))
}
fn kb_tags_set(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let id = params.get("id").and_then(|v| v.as_str()).ok_or_else(|| RpcError::new("bad-params", "kb.tags.set 需要 id"))?;
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::set_document_tags(&conn, id, &kb_tags(params)).map_err(|e| RpcError::new("db-error", e))
}
fn kb_folders_list(state: &State) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    Ok(Value::Array(kb_store::list_folders(&conn).map_err(|e| RpcError::new("db-error", e))?))
}
fn kb_folder_create(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let folder = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::create_folder(&conn, folder).map_err(|e| RpcError::new("folder-failed", e))
}
fn kb_folder_rename(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let from = params.get("from").and_then(|v| v.as_str()).unwrap_or("");
    let to = params.get("to").and_then(|v| v.as_str()).unwrap_or("");
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::rename_folder(&conn, from, to).map_err(|e| RpcError::new("folder-failed", e))
}
fn kb_folder_delete(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let folder = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::delete_folder(&conn, folder).map_err(|e| RpcError::new("folder-failed", e))
}
fn kb_doc_move(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let id = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let folder = params.get("folderPath").and_then(|v| v.as_str()).unwrap_or("");
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::move_document(&conn, id, folder).map_err(|e| RpcError::new("move-failed", e))
}
fn kb_batch_tags(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::batch_tags(&conn, &kb_ids(params), &kb_tags(params)).map_err(|e| RpcError::new("batch-failed", e))
}
fn kb_batch_move(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let folder = params.get("folderPath").and_then(|v| v.as_str()).unwrap_or("");
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    kb_store::batch_move(&conn, &kb_ids(params), folder).map_err(|e| RpcError::new("batch-failed", e))
}
fn kb_gallery_list(state: &State, params: &Value) -> Result<Value, RpcError> {
    let path = kb_path(state)?;
    let files_dir = params.get("filesDir").and_then(|v| v.as_str()).map(PathBuf::from)
        .unwrap_or_else(|| path.parent().unwrap_or(std::path::Path::new(".")).join("files"));
    let limit = as_usize(params.get("limit")).unwrap_or(120);
    let conn = kb_store::open(&path).map_err(|e| RpcError::new("db-error", e))?;
    let items = kb_store::gallery_list(&conn, &files_dir, limit).map_err(|e| RpcError::new("gallery-failed", e))?;
    Ok(json!({ "items": items, "total": items.len() }))
}

fn dispatch(
    state: &mut State,
    method: &str,
    params: &Value,
    reader: &mut StdinReader,
    writer: &mut StdoutLock<'static>,
) -> Result<Value, RpcError> {
    match method {
        "hello" => Ok(hello(state)),
        "health" => health(state),
        "configure" => configure(state, params),
        "index.open" => {
            let path = params
                .get("db")
                .and_then(|v| v.as_str())
                .ok_or_else(|| RpcError::new("bad-params", "index.open 需要 db"))?;
            let (store, cache) = open_both(path)?;
            let stats = store
                .stats()
                .map_err(|e| RpcError::new("db-error", e.to_string()))?;
            state.db_path = Some(PathBuf::from(path));
            state.store = Some(store);
            state.cache_store = Some(cache);
            Ok(json!({ "db": path, "stats": stats }))
        }
        "index.rebuild" => index_rebuild(state, params),
        "index.wiki.upsert" => index_wiki_upsert(state, params),
        "index.wiki.remove" => index_wiki_remove(state, params),
        "index.wiki.stats" => index_wiki_stats(state),
        "index.vectors.put" => index_vectors_put(state, params),
        "index.wiki.vectors" => index_wiki_vectors(state, params),
        "index.doc.upsert" => index_doc_upsert(state, params),
        "index.doc.remove" => index_doc_remove(state, params),
        "kb.docs.list" => kb_docs_list(state, params),
        "kb.tags.set" => kb_tags_set(state, params),
        "kb.folders.list" => kb_folders_list(state),
        "kb.folder.create" => kb_folder_create(state, params),
        "kb.folder.rename" => kb_folder_rename(state, params),
        "kb.folder.delete" => kb_folder_delete(state, params),
        "kb.doc.move" => kb_doc_move(state, params),
        "kb.batch.tags" => kb_batch_tags(state, params),
        "kb.batch.move" => kb_batch_move(state, params),
        "kb.gallery.list" => kb_gallery_list(state, params),
        "search.query" => {
            // 每次请求临时打开索引：避免把 &mut store 借给决策回调期间的整条调用链
            // （回调走 stdio，生命周期太长）；904 chunks 的 open 是微秒级。
            let path = state.db_path.clone().ok_or_else(|| {
                RpcError::new("no-index", "索引未打开：先 index.open 或 index.rebuild")
            })?;
            let mut store =
                sag_index::open(&path).map_err(|e| RpcError::new("db-error", e.to_string()))?;
            search(state, &mut store, params, reader, writer)
        }
        "shutdown" => Ok(json!({ "ok": true })),
        "" => Err(RpcError::new("bad-request", "缺少 method")),
        other => Err(RpcError::new(
            "unknown-method",
            format!("未知方法：{other}"),
        )),
    }
}

/// 主循环：stdin 关闭（父进程退出）即退出，不常驻、不留孤儿。
pub fn serve(db: Option<String>) -> Result<(), String> {
    let started = Instant::now();
    let fts5 = fts5_available();
    if !fts5 {
        return Err("当前 SQLite 未编译 FTS5，sagd 拒绝启动（方案 §11）".to_string());
    }
    let mut state = State {
        db_path: None,
        store: None,
        cache_store: None,
        config: SagConfig::default(),
        provider: ProviderKind::Heuristic,
        allow_remote: false,
        calibration: None,
        cache_ttl_secs: 7 * 24 * 3600,
        cache_max: 50_000,
        breaker: CircuitBreaker::new(),
        cascade_low: 0.0,
        cascade_high: 0.0,
        model: "heuristic".to_string(),
        prompt_version: "heuristic/v1".to_string(),
        started,
        fts5,
    };
    if let Some(path) = db {
        let (store, cache) = open_both(&path).map_err(|e| format!("{}: {}", e.code, e.message))?;
        state.db_path = Some(PathBuf::from(&path));
        state.store = Some(store);
        state.cache_store = Some(cache);
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    eprintln!("[sagd] listening on stdio (protocol {PROTOCOL})");

    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if read == 0 {
            eprintln!("[sagd] stdin closed, exiting");
            break;
        }
        if line.len() > MAX_LINE_BYTES {
            let _ = write_line(
                &mut writer,
                &json!({"id": null, "ok": false, "error": {"code": "too-large", "message": "单条消息超过 8MB"}}),
            );
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(error) => {
                let _ = write_line(
                    &mut writer,
                    &json!({"id": null, "ok": false, "error": {"code": "bad-json", "message": error.to_string()}}),
                );
                continue;
            }
        };
        if message.get("type").and_then(|v| v.as_str()) == Some("reply") {
            continue;
        }
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let method = message
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let response = match dispatch(&mut state, &method, &params, &mut reader, &mut writer) {
            Ok(result) => json!({ "id": id, "ok": true, "result": result }),
            Err(error) => json!({
                "id": id,
                "ok": false,
                "error": { "code": error.code, "message": error.message }
            }),
        };
        write_line(&mut writer, &response)?;
        if method == "shutdown" {
            break;
        }
    }
    Ok(())
}
