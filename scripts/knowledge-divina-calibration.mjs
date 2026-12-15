#!/usr/bin/env node
/**
 * Divina 决策模型的本地校准：在 `docs/eval/knowledge-sag2-calibration.jsonl`
 * 上跑本地 Divina 服务（Jev-compatible `/v1/systemone`），按 query 60/40 切分，
 * 在训练集上拟合 logit 空间的 Platt 校准，在验证集上报告 ECE/Brier/AUC 并选 τ。
 *
 * 用法：
 *   node scripts/knowledge-divina-calibration.mjs --url http://127.0.0.1:8080/v1/systemone
 *   node scripts/knowledge-divina-calibration.mjs --limit 40        # 冒烟（结果不可当准入）
 *
 * 产物：`resources/calibration/divina.json`；只有 ECE ≤ 0.10 且 Brier ≤ 0.20 时 passed=true，
 * 否则写出 passed=false（sagd 会拒绝加载），退出码 3。运行前需先启动：
 *   python -m divina serve --model-path runs/demo-sft-v3 --port 8080
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDivinaDecisionHandler } from "../electron/knowledge/divina.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "http://127.0.0.1:8080/v1/systemone";
const DEFAULT_DATASET = "docs/eval/knowledge-sag2-calibration.jsonl";
const DEFAULT_OUT = "resources/calibration/divina.json";
const FEATURE_VERSION = "evidence-necessity/v3";

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function parseArgs(argv) {
  const out = {
    url: process.env.COCKPIT_KNOWLEDGE_DIVINA_URL || DEFAULT_URL,
    dataset: DEFAULT_DATASET,
    out: DEFAULT_OUT,
    validRatio: 0.4,
    fittedAt: new Date().toISOString(),
    timeoutMs: 60_000,
    limit: 0,
    model: "divina",
    corpusChunks: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--url") out.url = argv[++i];
    else if (a === "--dataset") out.dataset = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--valid-ratio") out.validRatio = Number(argv[++i]) || 0.4;
    else if (a === "--fitted-at") out.fittedAt = argv[++i];
    else if (a === "--timeout-ms") out.timeoutMs = Number(argv[++i]) || 60_000;
    else if (a === "--limit") out.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--model") out.model = argv[++i];
    else if (a === "--corpus-chunks") out.corpusChunks = Math.max(0, Number(argv[++i]) || 0);
  }
  return out;
}

function logit(p) {
  const v = Math.max(1e-6, Math.min(1 - 1e-6, Number(p)));
  return Math.log(v / (1 - v));
}

function sigmoid(z) {
  return 1 / (1 + Math.exp(-z));
}

function metrics(rows) {
  const n = rows.length;
  if (!n) return { n: 0, positives: 0, ece: 0, brier: 0, accuracy: 0, auc: null, meanP: 0 };
  const bins = Array.from({ length: 10 }, () => ({ n: 0, sp: 0, sy: 0 }));
  let positives = 0;
  let brier = 0;
  let correct = 0;
  let meanP = 0;
  for (const row of rows) {
    const p = Math.max(0, Math.min(1, row.p));
    const y = row.label ? 1 : 0;
    if (row.label) positives += 1;
    if ((p >= 0.5) === row.label) correct += 1;
    brier += (p - y) ** 2;
    meanP += p;
    const bin = bins[Math.min(9, Math.floor(p * 10))];
    bin.n += 1;
    bin.sp += p;
    bin.sy += y;
  }
  let ece = 0;
  for (const bin of bins) {
    if (!bin.n) continue;
    ece += (bin.n / n) * Math.abs(bin.sp / bin.n - bin.sy / bin.n);
  }
  const pos = rows.filter((r) => r.label).map((r) => r.p);
  const neg = rows.filter((r) => !r.label).map((r) => r.p);
  let auc = null;
  if (pos.length && neg.length) {
    let wins = 0;
    for (const p of pos) for (const q of neg) wins += p > q ? 1 : Math.abs(p - q) < 1e-12 ? 0.5 : 0;
    auc = wins / (pos.length * neg.length);
  }
  return { n, positives, ece, brier: brier / n, accuracy: correct / n, auc, meanP: meanP / n };
}

/** 与 Rust `calibration::split_by_query` 相同的按 queryId 分组 60/40 分层切分。 */
function splitByQuery(rows, validRatio) {
  const ratio = Math.max(0.1, Math.min(0.9, validRatio));
  const groups = new Map();
  for (const row of rows) {
    const key = row.queryId || row.id;
    if (!groups.has(key)) groups.set(key, { id: key, rows: [], hasPos: false });
    const group = groups.get(key);
    group.rows.push(row);
    group.hasPos ||= Boolean(row.label);
  }
  const ordered = [...groups.values()].sort((a, b) => {
    const ha = createHash("sha256").update(a.id).digest();
    const hb = createHash("sha256").update(b.id).digest();
    return Buffer.compare(ha, hb) || a.id.localeCompare(b.id);
  });
  const validGroup = new Array(ordered.length).fill(false);
  for (const stratum of [true, false]) {
    const idxs = ordered.map((g, i) => ({ g, i })).filter(({ g }) => g.hasPos === stratum).map(({ i }) => i);
    let take = Math.round(idxs.length * ratio);
    take = Math.min(take, Math.max(0, idxs.length - 1));
    for (const i of idxs.slice().reverse().slice(0, take)) validGroup[i] = true;
  }
  const train = [];
  const valid = [];
  for (let i = 0; i < ordered.length; i += 1) {
    for (const row of ordered[i].rows) (validGroup[i] ? valid : train).push(row);
  }
  const countQueries = (list) => new Set(list.map((r) => r.queryId || r.id)).size;
  const split = {
    trainPairs: train.length,
    validPairs: valid.length,
    trainQueries: countQueries(train),
    validQueries: countQueries(valid),
    trainPositives: train.filter((r) => r.label).length,
    validPositives: valid.filter((r) => r.label).length,
  };
  return { train, valid, split };
}

function fitPlatt(train) {
  if (train.length < 2) return null;
  const xs = train.map((r) => logit(r.p));
  const ys = train.map((r) => (r.label ? 1 : 0));
  const l2 = 1e-4;
  let a = 1.0;
  let b = 0.0;
  const loss = (aa, bb) => {
    let sum = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const p = sigmoid(aa * xs[i] + bb);
      sum += ys[i] ? -Math.log(Math.max(1e-9, p)) : -Math.log(Math.max(1e-9, 1 - p));
    }
    return sum / xs.length + l2 * (aa * aa + bb * bb);
  };
  for (let iter = 0; iter < 200; iter += 1) {
    let g0 = 0;
    let g1 = 0;
    let h00 = l2 * 2;
    let h01 = 0;
    let h11 = l2 * 2;
    for (let i = 0; i < xs.length; i += 1) {
      const p = sigmoid(a * xs[i] + b);
      const r = p - ys[i];
      const w = Math.max(1e-9, p * (1 - p));
      g0 += r * xs[i];
      g1 += r;
      h00 += w * xs[i] * xs[i];
      h01 += w * xs[i];
      h11 += w;
    }
    g0 += l2 * 2 * a;
    g1 += l2 * 2 * b;
    const det = h00 * h11 - h01 * h01;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
    const da = (h11 * g0 - h01 * g1) / det;
    const db = (h00 * g1 - h01 * g0) / det;
    const before = loss(a, b);
    let step = 1;
    let na = a;
    let nb = b;
    while (step >= 1e-6) {
      na = a - step * da;
      nb = b - step * db;
      if (loss(na, nb) <= before + 1e-12) break;
      step *= 0.5;
    }
    const moved = Math.max(Math.abs(a - na), Math.abs(b - nb));
    a = Math.max(-80, Math.min(80, na));
    b = Math.max(-80, Math.min(80, nb));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (moved < 1e-10) break;
  }
  if (!(a > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { a, b };
}

function applyParams(rows, params) {
  return rows.map((row) => ({
    ...row,
    p: params ? sigmoid(params.a * logit(row.p) + params.b) : row.p,
  }));
}

function validationAt(rows, tau) {
  const byQuery = new Map();
  let positivePairs = 0;
  let positiveAccepted = 0;
  let negativePairs = 0;
  let negativeAccepted = 0;
  for (const row of rows) {
    const accepted = row.p >= tau;
    const entry = byQuery.get(row.queryId) || { hasPos: false, accepted: false };
    if (row.label) {
      positivePairs += 1;
      if (accepted) positiveAccepted += 1;
      entry.hasPos = true;
    } else {
      negativePairs += 1;
      if (accepted) negativeAccepted += 1;
    }
    entry.accepted ||= accepted;
    byQuery.set(row.queryId, entry);
  }
  let negativeQueries = 0;
  let negativeRejected = 0;
  for (const entry of byQuery.values()) {
    if (!entry.hasPos) {
      negativeQueries += 1;
      if (!entry.accepted) negativeRejected += 1;
    }
  }
  return { tau, positivePairs, positiveAccepted, negativePairs, negativeAccepted, negativeQueries, negativeRejected };
}

function chooseTau(valid) {
  if (!valid.length) return 0.5;
  const unique = [...new Set(valid.map((r) => r.p))].sort((a, b) => a - b);
  let bestTau = 0.5;
  let bestScore = -Infinity;
  for (const p of unique) {
    const tau = Math.max(0.001, Math.min(0.999, p - 1e-6));
    const report = validationAt(valid, tau);
    const posRecall = report.positivePairs ? report.positiveAccepted / report.positivePairs : 0;
    const negReject = report.negativeQueries ? report.negativeRejected / report.negativeQueries : 1;
    const fpRate = report.negativePairs ? report.negativeAccepted / report.negativePairs : 0;
    const score = 0.6 * posRecall + 0.4 * negReject - 0.2 * fpRate;
    if (score > bestScore + 1e-12) {
      bestScore = score;
      bestTau = tau;
    }
  }
  return Math.max(0.05, Math.min(0.95, bestTau));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const datasetFile = path.resolve(ROOT, args.dataset);
  const raw = fs.readFileSync(datasetFile, "utf8");
  if (!args.corpusChunks) {
    try {
      args.corpusChunks = Number(JSON.parse(fs.readFileSync(path.join(ROOT, "resources/calibration/heuristic.json"), "utf8")).corpusChunks) || 0;
    } catch { /* metadata only */ }
  }
  let sourceRows = raw.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  if (args.limit > 0) sourceRows = sourceRows.slice(0, args.limit);
  console.log(`Divina 校准：${args.url} · ${sourceRows.length} 对`);

  const decide = createDivinaDecisionHandler({
    url: args.url,
    model: args.model,
    timeoutMs: args.timeoutMs,
    logger: { warn: (msg) => console.warn(msg) },
  });
  const predictions = [];
  const started = Date.now();
  for (let i = 0; i < sourceRows.length; i += 1) {
    const row = sourceRows[i];
    const candidateId = Number(row.candidate?.chunkId ?? i + 1);
    const decisions = await decide("decision.evaluate", {
      query: row.query,
      evidence: row.evidence || [],
      candidates: [
        {
          candidate_id: candidateId,
          heading: row.candidate?.heading || "",
          text: row.candidate?.text || "",
        },
      ],
    });
    predictions.push({
      id: row.id,
      queryId: row.queryId,
      label: Number(row.label) === 1,
      p: decisions[0].p,
    });
    if ((i + 1) % 50 === 0 || i + 1 === sourceRows.length) {
      console.log(`  ${i + 1}/${sourceRows.length} · ${((Date.now() - started) / 1000).toFixed(1)}s`);
    }
  }

  const { train, valid, split } = splitByQuery(predictions, args.validRatio);
  const params = fitPlatt(train);
  const effectiveParams = params || { a: 1, b: 0 };
  const trainCal = applyParams(train, params);
  const validCal = applyParams(valid, params);
  const trainMetrics = metrics(trainCal);
  const validMetrics = metrics(validCal);
  const tau = chooseTau(validCal);
  const report = validationAt(validCal, tau);
  const passed = validMetrics.ece <= 0.1 && validMetrics.brier <= 0.2;
  const artifact = {
    provider: "divina",
    method: "logistic-2p",
    promptVersion: "divina/jev-noul/v1",
    featureVersion: FEATURE_VERSION,
    params: effectiveParams,
    tau,
    n: predictions.length,
    corpusChunks: args.corpusChunks,
    idfFormula: "logit(p) Platt scaling",
    split,
    ece: validMetrics.ece,
    brier: validMetrics.brier,
    auc: validMetrics.auc,
    accuracy: validMetrics.accuracy,
    passed,
    validation: {
      tau,
      positivePairs: report.positivePairs,
      positivePairsAccepted: report.positiveAccepted,
      negativePairs: report.negativePairs,
      negativePairsAccepted: report.negativeAccepted,
      negativeQueries: report.negativeQueries,
      negativeQueriesRejected: report.negativeRejected,
    },
    thresholds: { ece: 0.1, brier: 0.2 },
    dataHash: `sha256:${sha256(fs.readFileSync(datasetFile))}`,
    fittedAt: args.fittedAt,
    corpus: { source: args.dataset, model: args.model, url: args.url },
  };

  const outFile = path.resolve(ROOT, args.out);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
  console.log(`platt=${params ? `a=${params.a.toFixed(4)} b=${params.b.toFixed(4)}` : "拟合失败（斜率非正）"}`);
  console.log(`train: n=${trainMetrics.n} ECE=${trainMetrics.ece.toFixed(4)} Brier=${trainMetrics.brier.toFixed(4)}`);
  console.log(`valid: n=${validMetrics.n} ECE=${validMetrics.ece.toFixed(4)} Brier=${validMetrics.brier.toFixed(4)} AUC=${validMetrics.auc == null ? "n/a" : validMetrics.auc.toFixed(4)}`);
  console.log(`τ=${tau.toFixed(4)} · 闸门 ECE≤0.10 / Brier≤0.20 → ${passed ? "通过" : "未通过"}`);
  console.log(`→ ${path.relative(ROOT, outFile)}`);
  if (!passed) process.exitCode = 3;
}

main().catch((error) => {
  console.error("Divina 校准失败：", error.message);
  process.exit(1);
});
