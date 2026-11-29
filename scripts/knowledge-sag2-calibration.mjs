#!/usr/bin/env node
/**
 * SAG2 决策校准集：生成 `(query, evidence, candidate, label)` 并在 Rust 侧拟合 2 参数 logistic。
 *
 * 口径（见 docs/arch/ARCH-sag2-rust.md §6.4 / §9.1）：
 *   - 语料与题集固定：`docs/arch/ARCH-*.md` + `docs/eval/knowledge-sag2-arch.jsonl`；
 *   - 正例：题集 gold 锚句所在的 chunk（多跳题带上「已接受证据」前缀，calibration 的新颖度特征才有意义）；
 *   - 负例三档：
 *       1. `hard-negative`：同一 query 的 FTS top24 里不含任何 gold 锚句的 chunk（词面相近、实际无关）；
 *       2. `cross-doc-negative`：gold 文档之外、按 query id 稳定哈希选中的 chunk；
 *       3. `negative-query`：负样本题（库里没有答案）的 FTS top6，全部 label=0；
 *   - 训练/验证按 **queryId 分组 60/40** 切分，同一 query 的候选不跨集。
 *
 * 用法：
 *   node scripts/knowledge-sag2-calibration.mjs                   # 生成数据集 + 拟合产物
 *   node scripts/knowledge-sag2-calibration.mjs --dataset-only    # 只生成数据集（不调用 sagd）
 *   node scripts/knowledge-sag2-calibration.mjs --check           # 校验仓库里的数据集/产物未漂移
 *
 * 产物路径：
 *   - 数据集：`docs/eval/knowledge-sag2-calibration.jsonl`（公开语料，可入库）
 *   - 校准产物：`resources/calibration/heuristic.json`（随包一份；运行时读 userData/knowledge/calibration/）
 *
 * 偏置与风险（写进报告，不藏）：
 *   - 正例只来自 gold 锚句，题集的提问方式与文档措辞同源 → 特征覆盖度会被高估；
 *   - 负例是「同 query 的 FTS 高分但不含 gold」的 chunk，属于词面 hard negative，覆盖不到语义相近的反例；
 *   - 负样本题的候选全部标 0，模型学到的是「这个问题整体不像库里的」而不是逐 chunk 的必要性；
 *   - 因此校准只用于 τ 与概率，不用于宣称线上准确率；EC E/Brier 只约束概率，不约束召回。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createKnowledge } from "../electron/knowledge/index.mjs";
import { ftsSearch } from "../electron/knowledge/search.mjs";
import { resolveSagdBinary } from "../electron/knowledge/rust-client.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DATASET = "docs/eval/knowledge-sag2-calibration.jsonl";
const DEFAULT_ARTIFACT = "resources/calibration/heuristic.json";
const DEFAULT_QUERIES = "docs/eval/knowledge-sag2-arch.jsonl";
const CANDIDATE_CHARS = 600;
const EVIDENCE_CHARS = 300;

function parseArgs(argv) {
  const out = {
    corpus: "arch",
    queries: DEFAULT_QUERIES,
    dataset: DEFAULT_DATASET,
    artifact: DEFAULT_ARTIFACT,
    validRatio: 0.4,
    fittedAt: new Date().toISOString(),
    datasetOnly: false,
    check: false,
    hardNegatives: 4,
    crossDocNegatives: 2,
    negativeQueryCandidates: 6,
    crossQueryNegatives: 2,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--corpus") out.corpus = argv[++i];
    else if (a === "--queries") out.queries = argv[++i];
    else if (a === "--dataset") out.dataset = argv[++i];
    else if (a === "--artifact") out.artifact = argv[++i];
    else if (a === "--valid-ratio") out.validRatio = Number(argv[++i]) || 0.4;
    else if (a === "--fitted-at") out.fittedAt = argv[++i];
    else if (a === "--dataset-only") out.datasetOnly = true;
    else if (a === "--check") out.check = true;
    else if (a === "--hard-negatives") out.hardNegatives = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--cross-doc-negatives") out.crossDocNegatives = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--cross-query-negatives") out.crossQueryNegatives = Math.max(0, Number(argv[++i]) || 0);
  }
  return out;
}

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, filter, out);
    else if (filter(abs)) out.push(abs);
  }
  return out;
}

function corpusFiles(name) {
  if (name === "arch") return walk(path.join(ROOT, "docs/arch"), (f) => /ARCH-.*\.md$/.test(f)).sort();
  if (name === "wiki") return walk(path.join(ROOT, "resources/wiki"), (f) => f.endsWith(".md")).sort();
  const abs = path.resolve(ROOT, name);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return [abs];
  return walk(abs, (f) => f.endsWith(".md")).sort();
}

function docIdOf(file) {
  return `doc_${path.relative(ROOT, file).replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
}

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function truncate(text, max) {
  const value = String(text || "");
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function loadQueries(file) {
  return fs
    .readFileSync(path.resolve(ROOT, file), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * 构造校准集。返回 `{ rows, stats }`；不写盘，便于 `--check` 复用同一套逻辑。
 */
export async function buildDataset(args) {
  const files = corpusFiles(args.corpus);
  if (!files.length) throw new Error(`语料为空：${args.corpus}`);
  const queries = loadQueries(args.queries);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sag2-cal-"));
  const knowledge = createKnowledge({ dir: tmp, embed: false, logger: { warn() {}, info() {} } });
  try {
    for (const file of files) {
      const res = await knowledge.ingestText({
        id: docIdOf(file),
        title: path.basename(file),
        markdown: fs.readFileSync(file, "utf8"),
        uri: `file://${file}`,
      });
      if (!res.ok) throw new Error(`摄入失败 ${file}: ${res.message || res.code}`);
    }
    const db = knowledge.db;
    const chunks = db.prepare("SELECT id, doc_id, heading, text FROM chunks ORDER BY id").all();
    const byDoc = new Map();
    for (const chunk of chunks) {
      if (!byDoc.has(chunk.doc_id)) byDoc.set(chunk.doc_id, []);
      byDoc.get(chunk.doc_id).push(chunk);
    }
    const docIds = [...byDoc.keys()].sort();
    const rows = [];
    const stats = { bySource: {}, byType: {}, positives: 0, negatives: 0, queries: queries.length };

    const push = (q, { label, source, evidence = [], chunk }) => {
      rows.push({
        id: `c${String(rows.length + 1).padStart(4, "0")}`,
        queryId: q.id,
        query: q.query,
        type: q.type,
        evidence: evidence.map((text) => truncate(text, EVIDENCE_CHARS)),
        candidate: {
          chunkId: chunk.id,
          docId: chunk.doc_id,
          heading: chunk.heading || "",
          text: truncate(chunk.text, CANDIDATE_CHARS),
        },
        label,
        source,
      });
      stats.bySource[source] = (stats.bySource[source] || 0) + 1;
      stats.byType[q.type] = (stats.byType[q.type] || 0) + 1;
      if (label) stats.positives += 1;
      else stats.negatives += 1;
    };

    // 先把所有题的 gold 解析出来：跨题 gold 是比「同 query 的 FTS 邻段」更干净的 hard negative，
    // 因为同文档的邻段往往也是合法证据，标 0 会把噪声灌进模型。
    const goldOf = new Map();
    for (const q of queries) {
      if (q.type === "negative") continue;
      const goldChunks = [];
      for (const anchor of q.gold || []) {
        const found = chunks.filter((chunk) => String(chunk.text).includes(anchor));
        if (!found.length) throw new Error(`gold 锚句找不到：${q.id} ${anchor}`);
        for (const chunk of found) {
          if (!goldChunks.some((c) => c.id === chunk.id)) goldChunks.push(chunk);
        }
      }
      goldOf.set(q.id, goldChunks);
    }
    const allGold = [...goldOf.entries()].flatMap(([qid, list]) => list.map((chunk) => ({ qid, chunk })));

    for (const q of queries) {
      const hits = ftsSearch(db, q.query, { limit: 24 });
      if (q.type === "negative") {
        for (const hit of hits.slice(0, args.negativeQueryCandidates)) {
          push(q, { label: 0, source: "negative-query", chunk: hit });
        }
        continue;
      }
      const goldChunks = goldOf.get(q.id) || [];
      const goldIds = new Set(goldChunks.map((c) => c.id));
      const goldDocs = new Set(goldChunks.map((c) => c.doc_id));
      const containsGold = (chunk) => (q.gold || []).some((anchor) => String(chunk.text).includes(anchor));
      // 正例：每个 gold chunk 一行；evidence 用前序 gold（模拟第二跳已接受的证据）
      goldChunks.forEach((chunk, index) => {
        push(q, {
          label: 1,
          source: index === 0 ? "gold-hop1" : "gold-hopN",
          evidence: goldChunks.slice(0, index).map((c) => c.text),
          chunk,
        });
      });
      // hard negative 1：同 query 的 FTS 高分、且来自 gold 文档之外（同文档邻段可能是合法证据）
      const hard = hits
        .filter((hit) => !goldIds.has(hit.chunk_id) && !goldDocs.has(hit.doc_id) && !containsGold(hit))
        .slice(0, args.hardNegatives);
      for (const hit of hard) push(q, { label: 0, source: "hard-negative", chunk: hit });
      // hard negative 2：别的题的 gold（同一份架构语料里「相关但答的不是这一问」）
      const otherGold = allGold.filter(
        (item) => item.qid !== q.id && !goldIds.has(item.chunk.id) && !goldDocs.has(item.chunk.doc_id),
      );
      for (let k = 0; k < args.crossQueryNegatives && otherGold.length; k += 1) {
        const pick = otherGold[fnv1a(`${q.id}*${k}`) % otherGold.length];
        push(q, { label: 0, source: "cross-query-negative", chunk: pick.chunk });
      }
      // cross-doc negative：gold 文档之外，按 query id 稳定选择
      const otherDocs = docIds.filter((doc) => !goldDocs.has(doc));
      for (let k = 0; k < args.crossDocNegatives && otherDocs.length; k += 1) {
        const doc = otherDocs[fnv1a(`${q.id}#${k}`) % otherDocs.length];
        const pool = (byDoc.get(doc) || []).filter((chunk) => !goldIds.has(chunk.id) && !containsGold(chunk));
        if (!pool.length) continue;
        push(q, { label: 0, source: "cross-doc-negative", chunk: pool[fnv1a(`${q.id}:${k}`) % pool.length] });
      }
    }
    return {
      rows,
      stats,
      files: files.length,
      chunks: chunks.length,
      dbFile: path.join(tmp, "kb.db"),
      cleanup: () => {
        knowledge.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      },
    };
  } catch (error) {
    knowledge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}

function serialize(rows) {
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

function runCalibration({ datasetFile, artifactFile, validRatio, fittedAt, dbFile }) {
  const bin = process.env.COCKPIT_SAGD_BIN || resolveSagdBinary({ env: {} });
  if (!bin) throw new Error("找不到 sagd（先 node scripts/build-sagd.mjs，或设 COCKPIT_SAGD_BIN）");
  const output = execFileSync(
    bin,
    [
      "--calibrate",
      datasetFile,
      "--out",
      artifactFile,
      "--db",
      dbFile,
      "--valid-ratio",
      String(validRatio),
      "--fitted-at",
      fittedAt,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  return JSON.parse(output.trim().split("\n").filter(Boolean).pop());
}

function summarize(artifact, summary) {
  console.log(`校准集：${summary.pairs} 对（train ${summary.split.trainPairs} / valid ${summary.split.validPairs}；` +
    `query ${summary.split.trainQueries}+${summary.split.validQueries} 组，正例 ${summary.split.trainPositives}+${summary.split.validPositives}）`);
  console.log(`参数：a=${summary.params.a.toFixed(4)} b=${summary.params.b.toFixed(4)}`);
  console.log(`验证集：ECE=${summary.valid.ece.toFixed(4)} · Brier=${summary.valid.brier.toFixed(4)} · ` +
    `AUC=${summary.valid.auc == null ? "n/a" : summary.valid.auc.toFixed(4)} · Accuracy=${summary.valid.accuracy.toFixed(4)}`);
  console.log(`训练集：ECE=${summary.train.ece.toFixed(4)} · Brier=${summary.train.brier.toFixed(4)}（只作参考，不进闸门）`);
  console.log(`闸门：ECE ≤ ${summary.thresholds.ece} / Brier ≤ ${summary.thresholds.brier} → ${summary.passed ? "通过" : "未通过"}`);
  if (artifact) console.log(`产物：${path.relative(ROOT, artifact)}（dataHash ${summary.dataHash.slice(0, 19)}…）`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataset = await buildDataset(args);
  try {
    const { rows, stats, files, chunks, dbFile } = dataset;
    const body = serialize(rows);
    const datasetFile = path.resolve(ROOT, args.dataset);
    const artifactFile = path.resolve(ROOT, args.artifact);

    if (args.check) {
      let failures = 0;
      const check = (name, ok, detail = "") => {
        console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
        if (!ok) failures += 1;
      };
      check("校准集未漂移", fs.existsSync(datasetFile) && fs.readFileSync(datasetFile, "utf8") === body);
      const artifact = JSON.parse(fs.readFileSync(artifactFile, "utf8"));
      check("产物 n 与数据集一致", artifact.n === rows.length, `${artifact.n} vs ${rows.length}`);
      check("产物 corpusChunks 与语料一致", artifact.corpusChunks === chunks, `${artifact.corpusChunks} vs ${chunks}`);
      check("产物 method=logistic-2p", artifact.method === "logistic-2p", artifact.method);
      check("产物过 ECE/Brier 闸门", artifact.passed && artifact.ece <= 0.1 && artifact.brier <= 0.2,
        `ECE=${artifact.ece} Brier=${artifact.brier}`);
      check("产物 dataHash 与数据集一致", artifact.dataHash === `sha256:${sha256Hex(body)}`, artifact.dataHash);
      if (failures) process.exitCode = 1;
      return;
    }

    fs.mkdirSync(path.dirname(datasetFile), { recursive: true });
    fs.writeFileSync(datasetFile, body, "utf8");
    console.log(`语料 ${args.corpus}：${files} 篇 / ${chunks} chunks`);
    console.log(`校准集：${rows.length} 对（${Object.entries(stats.bySource).map(([k, v]) => `${k} ${v}`).join(" · ")}）`);
    console.log(`题集覆盖：${Object.entries(stats.byType).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
    console.log(`→ ${path.relative(ROOT, datasetFile)}`);

    if (args.datasetOnly) return;
    fs.mkdirSync(path.dirname(artifactFile), { recursive: true });
    const summary = runCalibration({
      datasetFile,
      artifactFile,
      validRatio: args.validRatio,
      fittedAt: args.fittedAt,
      dbFile,
    });
    summarize(artifactFile, summary);
    if (!summary.passed) {
      console.error("校准未过闸门：产物已写出（passed=false），运行时拒绝加载。");
      process.exitCode = 3;
    }
  } finally {
    dataset.cleanup();
  }
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error("校准集生成失败：", error.message);
    process.exit(1);
  });
}
