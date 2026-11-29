//! 证据必要性校准（方案 §6.4）。
//!
//! heuristic 的四个特征拼成一个 `combined ∈ [0,1]`，校准只拟合 2 个参数：
//! `p = sigmoid(a·combined + b)`。这比「远程模型直接给概率」保守，但可解释、可复现，
//! 且能把手工权重里「新颖度/长度先验把噪声推过 τ」的偏差纠正回来。
//!
//! 规则：
//! - 训练/验证按 **query 分组** 切分（默认 60/40），同一 query 的候选不跨集；
//! - 只有 `ECE ≤ 0.10` 且 `Brier ≤ 0.20` 的产物 `passed=true`，`sagd` 才接受加载；
//! - 远程 provider 没有对应产物时拒绝启用（`no-calibration`）。
//!
//! 产物路径（运行时）：`userData/knowledge/calibration/<provider>.json`；
//! 仓库里随包一份在 `resources/calibration/<provider>.json`，由
//! `scripts/knowledge-sag2-calibration.mjs` 生成，不允许手改。

use crate::heuristic::{features, sigmoid, FEATURE_VERSION, HEURISTIC_PROMPT_VERSION};
use sag_core::{Candidate, Decision, DecisionError, DecisionModel, DecisionRequest};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

pub const CALIBRATION_METHOD: &str = "logistic-2p";
pub const DEFAULT_MAX_ECE: f64 = 0.10;
pub const DEFAULT_MAX_BRIER: f64 = 0.20;

#[derive(Debug, thiserror::Error)]
pub enum CalibrationError {
    #[error("读取校准产物失败：{0}")]
    Io(String),
    #[error("校准产物不是合法 JSON：{0}")]
    Json(String),
    #[error("校准产物未通过闸门（passed=false）：ECE={ece} Brier={brier}")]
    NotPassed { ece: f64, brier: f64 },
    #[error("校准产物口径不匹配：{0}")]
    Mismatch(String),
    #[error("校准集为空")]
    Empty,
    #[error("拟合失败：{0}")]
    Fit(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Params {
    pub a: f64,
    pub b: f64,
}

impl Params {
    pub fn p(&self, combined: f64) -> f64 {
        sigmoid(self.a * combined + self.b)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitInfo {
    pub train_pairs: usize,
    pub valid_pairs: usize,
    pub train_queries: usize,
    pub valid_queries: usize,
    pub train_positives: usize,
    pub valid_positives: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub n: usize,
    pub positives: usize,
    /// 10 桶期望校准误差
    pub ece: f64,
    /// Brier score（均方误差）
    pub brier: f64,
    pub accuracy: f64,
    /// ROC AUC；只有单一类别时为 null
    pub auc: Option<f64>,
    pub mean_p: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub provider: String,
    pub method: String,
    pub prompt_version: String,
    pub feature_version: String,
    pub params: Params,
    /// 线上阈值建议；校验集上固定 0.5，产品可另行覆盖
    pub tau: f32,
    pub n: usize,
    /// 校准语料的 chunk 数（IDF 的 N）；运行时语料规模差异过大时建议重跑校准
    pub corpus_chunks: usize,
    /// IDF 口径，改了就必须升 featureVersion
    pub idf_formula: String,
    pub split: SplitInfo,
    /// 以下指标全部来自 **未参与拟合** 的验证集
    pub ece: f64,
    pub brier: f64,
    pub auc: Option<f64>,
    pub accuracy: f64,
    pub passed: bool,
    /// 选中 τ 时验证集上的正例接受 / 负样本 query 拒绝情况
    pub validation: ValidationReport,
    pub thresholds: Thresholds,
    /// 校准集文件内容的 sha256（去掉行尾差异前后一致）
    pub data_hash: String,
    pub fitted_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationReport {
    pub tau: f32,
    pub positive_pairs: usize,
    pub positive_pairs_accepted: usize,
    pub negative_pairs: usize,
    pub negative_pairs_accepted: usize,
    pub negative_queries: usize,
    pub negative_queries_rejected: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Thresholds {
    pub ece: f64,
    pub brier: f64,
}

impl Artifact {
    pub fn load(path: &Path) -> Result<Self, CalibrationError> {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| CalibrationError::Io(format!("{}: {e}", path.display())))?;
        let artifact: Artifact =
            serde_json::from_str(&raw).map_err(|e| CalibrationError::Json(e.to_string()))?;
        artifact.validate()?;
        Ok(artifact)
    }

    pub fn validate(&self) -> Result<(), CalibrationError> {
        if self.provider.trim().is_empty() {
            return Err(CalibrationError::Mismatch("provider 为空".into()));
        }
        if self.method != CALIBRATION_METHOD {
            return Err(CalibrationError::Mismatch(format!(
                "method={}（只支持 {CALIBRATION_METHOD}）",
                self.method
            )));
        }
        if self.feature_version != FEATURE_VERSION {
            return Err(CalibrationError::Mismatch(format!(
                "featureVersion={}（当前 {FEATURE_VERSION}）",
                self.feature_version
            )));
        }
        if !self.params.a.is_finite() || !self.params.b.is_finite() || self.params.a <= 0.0 {
            return Err(CalibrationError::Mismatch(
                "params 非法（要求 a>0 且有限）".into(),
            ));
        }
        if !self.passed {
            return Err(CalibrationError::NotPassed {
                ece: self.ece,
                brier: self.brier,
            });
        }
        Ok(())
    }

    pub fn summary(&self) -> serde_json::Value {
        serde_json::json!({
            "provider": self.provider,
            "method": self.method,
            "params": { "a": self.params.a, "b": self.params.b },
            "n": self.n,
            "ece": self.ece,
            "brier": self.brier,
            "auc": self.auc,
            "tau": self.tau,
            "dataHash": self.data_hash,
            "fittedAt": self.fitted_at,
        })
    }

    /// 缓存 key 用的模型标识：同一 provider 的两份产物不能混缓存。
    pub fn model_id(&self) -> String {
        let hash = self.data_hash.get(..12).unwrap_or(&self.data_hash);
        format!("{}/{}", self.provider, hash)
    }
}

/// 校准集的一行：`(query, evidence, candidate, label)`（方案 §9.1）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationPair {
    pub id: String,
    pub query_id: String,
    pub query: String,
    #[serde(default)]
    pub evidence: Vec<String>,
    pub candidate: CalibrationCandidate,
    /// 1 = evidence necessary，0 = not
    pub label: u8,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CalibrationCandidate {
    #[serde(default)]
    pub heading: String,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct LabeledRow {
    pub query_id: String,
    pub label: bool,
    pub combined: f64,
}

impl CalibrationPair {
    pub fn to_row(&self) -> LabeledRow {
        self.to_row_with_idf(&std::collections::HashMap::new())
    }

    /// 训练与运行时必须用同一份 IDF：`idf` 由 `sagd --calibrate --db <kb.db>` 现算。
    pub fn to_row_with_idf(&self, idf: &std::collections::HashMap<String, f64>) -> LabeledRow {
        let mut query_idf: Vec<(String, f64)> = idf.iter().map(|(k, v)| (k.clone(), *v)).collect();
        query_idf.sort_by(|a, b| a.0.cmp(&b.0));
        let request = DecisionRequest {
            query: self.query.clone(),
            evidence: self.evidence.clone(),
            candidates: vec![Candidate {
                candidate_id: 0,
                heading: self.candidate.heading.clone(),
                text: self.candidate.text.clone(),
                score: 1.0,
            }],
            query_idf,
        };
        let combined = features(&request)
            .first()
            .map(|(_, f)| f.combined())
            .unwrap_or(0.0);
        LabeledRow {
            query_id: self.query_id.clone(),
            label: self.label != 0,
            combined,
        }
    }
}

fn log_loss(rows: &[LabeledRow], a: f64, b: f64, l2: f64) -> f64 {
    let mut total = 0.0;
    for row in rows {
        let p = sigmoid(a * row.combined + b).clamp(1e-9, 1.0 - 1e-9);
        total += if row.label { -p.ln() } else { -(1.0 - p).ln() };
    }
    total / rows.len() as f64 + l2 * (a * a + b * b)
}

/// 2 参数 logistic 的 MLE（阻尼 Newton / IRLS）。`l2` 只用来避免完全可分时发散。
pub fn fit_params(rows: &[LabeledRow], l2: f64) -> Result<Params, CalibrationError> {
    if rows.is_empty() {
        return Err(CalibrationError::Empty);
    }
    let positives = rows.iter().filter(|r| r.label).count();
    if positives == 0 || positives == rows.len() {
        return Err(CalibrationError::Fit(
            "训练集只有一个类别，无法拟合 logistic".into(),
        ));
    }
    let mut a = 4.0f64;
    let mut b = -1.4f64;
    for _ in 0..200 {
        let before = log_loss(rows, a, b, l2);
        let mut g0 = 0.0;
        let mut g1 = 0.0;
        let mut h00 = l2 * 2.0;
        let mut h01 = 0.0;
        let mut h11 = l2 * 2.0;
        for row in rows {
            let p = sigmoid(a * row.combined + b);
            let y = if row.label { 1.0 } else { 0.0 };
            let r = p - y;
            let w = (p * (1.0 - p)).max(1e-9);
            g0 += r * row.combined;
            g1 += r;
            h00 += w * row.combined * row.combined;
            h01 += w * row.combined;
            h11 += w;
        }
        g0 += l2 * 2.0 * a;
        g1 += l2 * 2.0 * b;
        let det = h00 * h11 - h01 * h01;
        if !det.is_finite() || det.abs() < 1e-12 {
            return Err(CalibrationError::Fit("Hessian 退化".into()));
        }
        let da = (h11 * g0 - h01 * g1) / det;
        let db = (h00 * g1 - h01 * g0) / det;
        // 阻尼 Newton：目标函数不降就减半步长（样例很少时 Newton 会来回跳）
        let mut step = 1.0;
        let moved: (f64, f64);
        loop {
            let na = a - step * da;
            let nb = b - step * db;
            if (log_loss(rows, na, nb, l2) <= before + 1e-12) || step < 1e-6 {
                moved = (a - na, b - nb);
                a = na.clamp(-80.0, 80.0);
                b = nb.clamp(-80.0, 80.0);
                break;
            }
            step *= 0.5;
        }
        if !a.is_finite() || !b.is_finite() {
            return Err(CalibrationError::Fit("参数发散".into()));
        }
        if moved.0.abs() < 1e-10 && moved.1.abs() < 1e-10 {
            break;
        }
    }
    if a <= 0.0 {
        return Err(CalibrationError::Fit(format!("拟合出的斜率非正：a={a}")));
    }
    Ok(Params { a, b })
}

/// 10 桶 ECE + Brier + Accuracy + AUC。
pub fn evaluate(params: &Params, rows: &[LabeledRow]) -> Metrics {
    let n = rows.len();
    if n == 0 {
        return Metrics {
            n: 0,
            positives: 0,
            ece: 0.0,
            brier: 0.0,
            accuracy: 0.0,
            auc: None,
            mean_p: 0.0,
        };
    }
    const BINS: usize = 10;
    let mut counts = [0usize; BINS];
    let mut sum_p = [0.0f64; BINS];
    let mut sum_y = [0.0f64; BINS];
    let mut brier = 0.0;
    let mut correct = 0usize;
    let mut positives = 0usize;
    let mut mean_p = 0.0;
    for row in rows {
        let p = params.p(row.combined);
        let y = if row.label { 1.0 } else { 0.0 };
        if row.label {
            positives += 1;
        }
        brier += (p - y) * (p - y);
        mean_p += p;
        if (p >= 0.5) == row.label {
            correct += 1;
        }
        let bin = ((p * BINS as f64).floor() as usize).min(BINS - 1);
        counts[bin] += 1;
        sum_p[bin] += p;
        sum_y[bin] += y;
    }
    let mut ece = 0.0;
    for bin in 0..BINS {
        if counts[bin] == 0 {
            continue;
        }
        let avg_p = sum_p[bin] / counts[bin] as f64;
        let avg_y = sum_y[bin] / counts[bin] as f64;
        ece += (counts[bin] as f64 / n as f64) * (avg_p - avg_y).abs();
    }
    Metrics {
        n,
        positives,
        ece,
        brier: brier / n as f64,
        accuracy: correct as f64 / n as f64,
        auc: roc_auc(params, rows),
        mean_p: mean_p / n as f64,
    }
}

/// 在验证集上挑 τ：优先让「全部候选 label=0 的 query」被整体拒绝，
/// 再在剩余候选上最大化 F1。这样 τ 不来自测试集，也不会被手调到刚好过负样本。
fn choose_tau(params: &Params, rows: &[LabeledRow]) -> f32 {
    if rows.is_empty() {
        return 0.5;
    }
    let mut candidates: Vec<f64> = rows.iter().map(|r| params.p(r.combined)).collect();
    candidates.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    candidates.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    let mut best = (0.5f32, f64::NEG_INFINITY);
    for tau in candidates.iter().map(|p| (p - 1e-6).clamp(0.001, 0.999)) {
        let report = validation_at(params, rows, tau as f32);
        let pos_recall = if report.positive_pairs == 0 {
            0.0
        } else {
            report.positive_pairs_accepted as f64 / report.positive_pairs as f64
        };
        let neg_reject = if report.negative_queries == 0 {
            1.0
        } else {
            report.negative_queries_rejected as f64 / report.negative_queries as f64
        };
        let fp_rate = if report.negative_pairs == 0 {
            0.0
        } else {
            report.negative_pairs_accepted as f64 / report.negative_pairs as f64
        };
        // 平衡目标：不把负样本拒答当唯一目标（那样会把 τ 推到没有召回的死角）。
        let score = 0.6 * pos_recall + 0.4 * neg_reject - 0.2 * fp_rate;
        if score > best.1 + 1e-12 {
            best = (tau as f32, score);
        }
    }
    best.0.clamp(0.05, 0.95)
}

fn validation_at(params: &Params, rows: &[LabeledRow], tau: f32) -> ValidationReport {
    let mut by_query: std::collections::BTreeMap<&str, (bool, bool)> =
        std::collections::BTreeMap::new();
    let mut positive_pairs = 0;
    let mut positive_pairs_accepted = 0;
    let mut negative_pairs = 0;
    let mut negative_pairs_accepted = 0;
    for row in rows {
        let accepted = params.p(row.combined) >= tau as f64;
        if row.label {
            positive_pairs += 1;
            if accepted {
                positive_pairs_accepted += 1;
            }
        } else {
            negative_pairs += 1;
            if accepted {
                negative_pairs_accepted += 1;
            }
        }
        let entry = by_query
            .entry(row.query_id.as_str())
            .or_insert((false, false));
        entry.0 |= row.label;
        entry.1 |= accepted;
    }
    let mut negative_queries = 0;
    let mut negative_queries_rejected = 0;
    for (_, (has_pos, accepted)) in by_query {
        if !has_pos {
            negative_queries += 1;
            if !accepted {
                negative_queries_rejected += 1;
            }
        }
    }
    ValidationReport {
        tau,
        positive_pairs,
        positive_pairs_accepted,
        negative_pairs,
        negative_pairs_accepted,
        negative_queries,
        negative_queries_rejected,
    }
}

/// Mann-Whitney 形式的 AUC：正例预测值大于负例的比例（ties 记 0.5）。
fn roc_auc(params: &Params, rows: &[LabeledRow]) -> Option<f64> {
    let pos: Vec<f64> = rows
        .iter()
        .filter(|r| r.label)
        .map(|r| params.p(r.combined))
        .collect();
    let neg: Vec<f64> = rows
        .iter()
        .filter(|r| !r.label)
        .map(|r| params.p(r.combined))
        .collect();
    if pos.is_empty() || neg.is_empty() {
        return None;
    }
    let mut wins = 0.0;
    for p in &pos {
        for n in &neg {
            if p > n {
                wins += 1.0;
            } else if (p - n).abs() < 1e-12 {
                wins += 0.5;
            }
        }
    }
    Some(wins / (pos.len() * neg.len()) as f64)
}

/// 按 query 分组 60/40 切分，组内候选不跨集。
///
/// 先按 query_id 的 sha256 稳定排序，再按「有正例 / 全负例」两层各取 40% 做验证，
/// 避免验证集里没有正例（那样 ECE/Brier 会退化成无意义的 0）。
pub fn split_by_query(
    rows: &[LabeledRow],
    valid_ratio: f64,
) -> (Vec<LabeledRow>, Vec<LabeledRow>, SplitInfo) {
    use std::collections::BTreeMap;
    let ratio = valid_ratio.clamp(0.1, 0.9);
    let mut groups: BTreeMap<&str, (Vec<usize>, bool)> = BTreeMap::new();
    for (idx, row) in rows.iter().enumerate() {
        let entry = groups
            .entry(row.query_id.as_str())
            .or_insert((Vec::new(), false));
        entry.0.push(idx);
        entry.1 |= row.label;
    }
    let mut ordered: Vec<(&str, Vec<usize>, bool)> = groups
        .into_iter()
        .map(|(id, (idxs, has_pos))| (id, idxs, has_pos))
        .collect();
    ordered.sort_by(|x, y| {
        let hx = hash_id(x.0);
        let hy = hash_id(y.0);
        hx.cmp(&hy).then_with(|| x.0.cmp(y.0))
    });

    let mut valid_groups = vec![false; ordered.len()];
    for stratum in [true, false] {
        let idxs: Vec<usize> = ordered
            .iter()
            .enumerate()
            .filter(|(_, g)| g.2 == stratum)
            .map(|(i, _)| i)
            .collect();
        let take = ((idxs.len() as f64) * ratio).round() as usize;
        let take = take.min(idxs.len().saturating_sub(1)); // 每组至少留 1 个训练组
        for &i in idxs.iter().rev().take(take) {
            valid_groups[i] = true;
        }
    }

    let mut train = Vec::new();
    let mut valid = Vec::new();
    for (i, (_, idxs, _)) in ordered.iter().enumerate() {
        for &idx in idxs {
            if valid_groups[i] {
                valid.push(rows[idx].clone());
            } else {
                train.push(rows[idx].clone());
            }
        }
    }
    let split = SplitInfo {
        train_pairs: train.len(),
        valid_pairs: valid.len(),
        train_queries: ordered
            .iter()
            .enumerate()
            .filter(|(i, _)| !valid_groups[*i])
            .count(),
        valid_queries: ordered
            .iter()
            .enumerate()
            .filter(|(i, _)| valid_groups[*i])
            .count(),
        train_positives: train.iter().filter(|r| r.label).count(),
        valid_positives: valid.iter().filter(|r| r.label).count(),
    };
    (train, valid, split)
}

fn hash_id(id: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(id.as_bytes());
    hasher.finalize().into()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// 拟合 + 验证 + 组装产物；调用方负责落盘与退出码。
pub fn fit_artifact(
    pairs: &[CalibrationPair],
    valid_ratio: f64,
    data_hash: String,
    fitted_at: String,
    idf_by_query: &std::collections::HashMap<String, std::collections::HashMap<String, f64>>,
    corpus_chunks: usize,
) -> Result<(Artifact, Metrics, Metrics), CalibrationError> {
    if pairs.is_empty() {
        return Err(CalibrationError::Empty);
    }
    let empty = std::collections::HashMap::new();
    let rows: Vec<LabeledRow> = pairs
        .iter()
        .map(|pair| pair.to_row_with_idf(idf_by_query.get(&pair.query_id).unwrap_or(&empty)))
        .collect();
    let (train, valid, split) = split_by_query(&rows, valid_ratio);
    let params = fit_params(&train, 1e-4)?;
    let train_metrics = evaluate(&params, &train);
    let valid_metrics = evaluate(&params, &valid);
    let passed = valid_metrics.ece <= DEFAULT_MAX_ECE && valid_metrics.brier <= DEFAULT_MAX_BRIER;
    let tau = choose_tau(&params, &valid);
    let artifact = Artifact {
        provider: "heuristic".to_string(),
        method: CALIBRATION_METHOD.to_string(),
        prompt_version: HEURISTIC_PROMPT_VERSION.to_string(),
        feature_version: FEATURE_VERSION.to_string(),
        params,
        tau,
        n: pairs.len(),
        corpus_chunks,
        idf_formula: "ln(1 + N/(1+df))".to_string(),
        split,
        ece: valid_metrics.ece,
        brier: valid_metrics.brier,
        auc: valid_metrics.auc,
        accuracy: valid_metrics.accuracy,
        passed,
        validation: validation_at(&params, &valid, tau),
        thresholds: Thresholds {
            ece: DEFAULT_MAX_ECE,
            brier: DEFAULT_MAX_BRIER,
        },
        data_hash,
        fitted_at,
    };
    Ok((artifact, train_metrics, valid_metrics))
}

/// 运行时模型：用校准产物里的 2 个参数替换 heuristic 的固定参数。
pub struct LogisticModel {
    id: String,
    artifact: Artifact,
}

impl LogisticModel {
    pub fn new(artifact: Artifact) -> Self {
        let id = "heuristic-calibrated".to_string();
        Self { id, artifact }
    }

    pub fn artifact(&self) -> &Artifact {
        &self.artifact
    }
}

impl DecisionModel for LogisticModel {
    fn id(&self) -> &str {
        &self.id
    }

    fn score(&self, req: &DecisionRequest) -> Result<Vec<Decision>, DecisionError> {
        let params = self.artifact.params;
        Ok(features(req)
            .into_iter()
            .map(|(candidate_id, f)| {
                let combined = f.combined();
                let p = (params.p(combined) as f32).clamp(0.001, 0.999);
                Decision {
                    candidate_id,
                    p,
                    label: Some(p >= self.artifact.tau),
                    raw: Some((combined * 1000.0).round() as f32 / 1000.0),
                    provider: self.id.clone(),
                }
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::heuristic::HeuristicModel;

    fn row(query_id: &str, label: bool, combined: f64) -> LabeledRow {
        LabeledRow {
            query_id: query_id.to_string(),
            label,
            combined,
        }
    }

    fn pairs() -> Vec<CalibrationPair> {
        // 4 个 query × (相关 + 无关)；相关候选的 combined 明显更高
        let rows = [
            (
                "q1",
                "知识库检索怎么融合关键词与向量",
                "检索",
                "知识库检索用 RRF 融合关键词与向量召回。",
                1,
            ),
            (
                "q1",
                "知识库检索怎么融合关键词与向量",
                "检索",
                "天气预报与咖啡制作笔记。",
                0,
            ),
            (
                "q2",
                "手动 Terminal 会不会自动创建 Run",
                "执行",
                "手动 Terminal 可以 todoId != null && runId == null，绝不自动创建 Run。",
                1,
            ),
            (
                "q2",
                "手动 Terminal 会不会自动创建 Run",
                "执行",
                "周末去爬山需要带水和干粮。",
                0,
            ),
            (
                "q3",
                "Kafka rebalance 协议",
                "Kafka",
                "CSS grid 布局的列宽计算。",
                0,
            ),
            (
                "q3",
                "Kafka rebalance 协议",
                "Kafka",
                "周末野餐需要带水和干粮。",
                0,
            ),
            (
                "q4",
                "飞书为什么选长连接",
                "网关",
                "飞书事件订阅支持长连接，桌面端不需要公网地址。",
                1,
            ),
            (
                "q4",
                "飞书为什么选长连接",
                "网关",
                "野餐清单里有水和干粮。",
                0,
            ),
        ];
        rows.into_iter()
            .map(|(qid, q, h, text, label)| pair(qid, q, h, text, label))
            .collect()
    }

    fn pair(qid: &str, q: &str, h: &str, text: &str, label: u8) -> CalibrationPair {
        CalibrationPair {
            id: format!("{qid}-{label}-{text}"),
            query_id: qid.to_string(),
            query: q.to_string(),
            evidence: vec![],
            candidate: CalibrationCandidate {
                heading: h.to_string(),
                text: text.to_string(),
            },
            label,
            source: "test".to_string(),
        }
    }

    #[test]
    fn fitting_separates_relevant_from_noise() {
        let (artifact, train, valid) = fit_artifact(
            &pairs(),
            0.5,
            "sha256:test".into(),
            "2026-01-01T00:00:00Z".into(),
            &std::collections::HashMap::new(),
            900,
        )
        .unwrap();
        assert_eq!(artifact.method, CALIBRATION_METHOD);
        assert!(artifact.params.a > 0.0);
        assert!(train.n > 0 && valid.n > 0);
        assert!(
            artifact.passed,
            "ECE={} Brier={}",
            artifact.ece, artifact.brier
        );
        assert!(artifact.brier < 0.2);
    }

    #[test]
    fn split_keeps_query_groups_together() {
        let rows: Vec<LabeledRow> = pairs().iter().map(CalibrationPair::to_row).collect();
        let (train, valid, info) = split_by_query(&rows, 0.4);
        let train_ids: std::collections::HashSet<&str> =
            train.iter().map(|r| r.query_id.as_str()).collect();
        let valid_ids: std::collections::HashSet<&str> =
            valid.iter().map(|r| r.query_id.as_str()).collect();
        assert!(train_ids.is_disjoint(&valid_ids));
        assert_eq!(train.len() + valid.len(), rows.len());
        assert_eq!(
            info.train_queries + info.valid_queries,
            train_ids.len() + valid_ids.len()
        );
        assert!(info.valid_positives > 0 && info.train_positives > 0);
    }

    #[test]
    fn ece_and_brier_are_zero_for_perfect_predictions() {
        // combined=1 → p≈1 的正例；combined=0 → p≈0 的负例不成立（a,b 拟合后 p 有偏移），
        // 这里直接用手工参数验证公式：完美可分时 ECE/Brier 应接近 0。
        let params = Params { a: 50.0, b: -25.0 };
        let rows = vec![row("q1", true, 1.0), row("q1", false, 0.0)];
        let m = evaluate(&params, &rows);
        assert!(m.ece < 1e-6, "ece={}", m.ece);
        assert!(m.brier < 1e-6, "brier={}", m.brier);
        assert_eq!(m.auc, Some(1.0));
    }

    #[test]
    fn artifact_roundtrip_and_gate() {
        let (mut artifact, _, _) = fit_artifact(
            &pairs(),
            0.5,
            "sha256:test".into(),
            "2026-01-01T00:00:00Z".into(),
            &std::collections::HashMap::new(),
            900,
        )
        .unwrap();
        let dir = std::env::temp_dir().join(format!("sag-cal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("heuristic.json");
        std::fs::write(&file, serde_json::to_string_pretty(&artifact).unwrap()).unwrap();
        let loaded = Artifact::load(&file).unwrap();
        assert!((loaded.params.a - artifact.params.a).abs() < 1e-12);

        artifact.passed = false;
        std::fs::write(&file, serde_json::to_string_pretty(&artifact).unwrap()).unwrap();
        assert!(matches!(
            Artifact::load(&file),
            Err(CalibrationError::NotPassed { .. })
        ));

        artifact.passed = true;
        artifact.feature_version = "old/v0".into();
        std::fs::write(&file, serde_json::to_string_pretty(&artifact).unwrap()).unwrap();
        assert!(matches!(
            Artifact::load(&file),
            Err(CalibrationError::Mismatch(_))
        ));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn calibrated_model_is_monotonic_and_matches_artifact() {
        let (artifact, _, _) = fit_artifact(
            &pairs(),
            0.5,
            "sha256:test".into(),
            "2026-01-01T00:00:00Z".into(),
            &std::collections::HashMap::new(),
            900,
        )
        .unwrap();
        let model = LogisticModel::new(artifact.clone());
        assert_eq!(model.id(), "heuristic-calibrated");
        let low = LogisticModel::new(artifact.clone())
            .score(&DecisionRequest {
                query: "知识库检索".into(),
                evidence: vec![],
                candidates: vec![Candidate {
                    candidate_id: 1,
                    heading: "".into(),
                    text: "完全无关的天气记录".into(),
                    score: 1.0,
                }],
                query_idf: vec![],
            })
            .unwrap()[0]
            .p;
        let high = model
            .score(&DecisionRequest {
                query: "知识库检索".into(),
                evidence: vec![],
                candidates: vec![Candidate {
                    candidate_id: 2,
                    heading: "检索".into(),
                    text: "知识库检索用 RRF 融合关键词与向量召回。".into(),
                    score: 1.0,
                }],
                query_idf: vec![],
            })
            .unwrap()[0]
            .p;
        assert!(high > low, "high={high} low={low}");
    }

    #[test]
    fn heuristic_and_calibration_share_features() {
        let p = pairs()[0].clone();
        let req = DecisionRequest {
            query: p.query.clone(),
            evidence: vec![],
            candidates: vec![Candidate {
                candidate_id: 0,
                heading: p.candidate.heading.clone(),
                text: p.candidate.text.clone(),
                score: 1.0,
            }],
            query_idf: vec![],
        };
        let combined = features(&req)[0].1.combined();
        let heuristic = &HeuristicModel.score(&req).unwrap()[0];
        assert!((heuristic.raw.unwrap() as f64 - combined).abs() < 1e-3);
    }
}
