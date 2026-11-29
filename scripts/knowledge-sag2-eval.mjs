#!/usr/bin/env node
/**
 * SAG2 检索评测：Node 现状基线 / Rust sidecar / 影子对比。
 *
 * 口径（见 docs/arch/ARCH-sag2-rust.md §9）：
 *   - 固定语料：`resources/wiki/*.md`（产品 Wiki 原文，入库不改写）或 `docs/arch/ARCH-*.md`（规模用）
 *   - 固定题集：`docs/eval/knowledge-sag2.jsonl`，gold 用「原文里唯一的锚句」标注，
 *     不写死 chunk_id —— 分块器/分词器改动后仍然同一批题、同一套判据。
 *   - 指标：Recall@5 / Recall@10（锚句覆盖率）、MRR@10、负样本通过率、延迟 p50/p95、索引体积。
 *
 * 用法：
 *   node scripts/knowledge-sag2-eval.mjs                       # Node 基线（wiki 语料）
 *   node scripts/knowledge-sag2-eval.mjs --corpus arch         # 规模语料
 *   node scripts/knowledge-sag2-eval.mjs --configs node-fts,rust-sag2 --shadow
 *   node scripts/knowledge-sag2-eval.mjs --out docs/eval/sag2-rust-results.json
 *
 * 说明：`node-hybrid-sim` 的向量是**离线确定性伪向量**（hashed bigram，dim 256），
 * 只用来在没有 Ark key 的环境里跑通 FTS + 向量 + RRF 这条路，不是语义 embedding，
 * 它的分数不能当成「混合检索的质量」。默认（embed=false）的生产基线是 `node-fts`。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createKnowledge } from "../electron/knowledge/index.mjs";
import { search as runSearch } from "../electron/knowledge/search.mjs";
import { packVector, setMeta } from "../electron/knowledge/db.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const DIM = 256;
const DEFAULT_CONFIGS = ["node-fts", "node-hybrid-sim", "rust-fts", "rust-sag2"];

// ── 参数 ──────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { corpus: "wiki", configs: DEFAULT_CONFIGS, reps: 3, limit: 8, shadow: false, out: null, queries: "docs/eval/knowledge-sag2.jsonl", tau: 0.5 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--corpus") out.corpus = argv[++i];
    else if (a === "--configs") out.configs = String(argv[++i] || "").split(",").filter(Boolean);
    else if (a === "--reps") out.reps = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--limit") out.limit = Math.max(1, Number(argv[++i]) || 8);
    else if (a === "--shadow") out.shadow = true;
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--queries") out.queries = argv[++i];
    else if (a === "--tau") out.tau = Number(argv[++i]) || 0.5;
  }
  return out;
}

// ── 语料 ──────────────────────────────────────────────────────────────────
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
  if (name === "arch") {
    return walk(path.join(ROOT, "docs/arch"), (f) => /ARCH-.*\.md$/.test(f)).sort();
  }
  if (name === "wiki") {
    return walk(path.join(ROOT, "resources/wiki"), (f) => f.endsWith(".md")).sort();
  }
  const abs = path.resolve(ROOT, name);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return [abs];
  return walk(abs, (f) => f.endsWith(".md")).sort();
}

function docIdOf(file) {
  return `doc_${path.relative(ROOT, file).replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
}

// ── 离线确定性伪向量（只用于打通 FTS+向量+RRF 路径）────────────────────────
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** hashed bag-of-bigrams：同一个词的 token 落到同一维，sign 由高位决定。 */
export function pseudoVector(text, dim = DIM) {
  const vec = new Float32Array(dim);
  const tokens = String(text || "").toLowerCase().match(/[\u3400-\u9fff]{2}|[a-z0-9_]{2,}/g) || [];
  for (const token of tokens) {
    for (let i = 0; i + 1 < token.length + 1; i += 1) {
      const gram = token.slice(i, i + 2);
      const h = fnv1a(gram);
      const idx = h % dim;
      vec[idx] += (h >>> 16) & 1 ? 1 : -1;
    }
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dim; i += 1) vec[i] /= norm;
  return vec;
}

function installPseudoVectors(db) {
  const rows = db.prepare("SELECT id, heading, text FROM chunks ORDER BY id").all();
  const insert = db.prepare("INSERT OR REPLACE INTO chunk_vec(chunk_id, dim, vec) VALUES(?,?,?)");
  db.exec("BEGIN");
  for (const row of rows) insert.run(row.id, DIM, packVector(pseudoVector(`${row.heading || ""}\n${row.text || ""}`)));
  db.exec("COMMIT");
  setMeta(db, "embedding_dim", String(DIM));
  setMeta(db, "embedding_model", "sim-hashed-bigram-v1");
  setMeta(db, "embedding_space", "sim-hashed-bigram-v1");
}

// ── 题集与判据 ────────────────────────────────────────────────────────────
function loadQueries(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function resolveGold(db, queries) {
  const rows = db.prepare("SELECT id, text FROM chunks ORDER BY id").all();
  const missing = [];
  for (const q of queries) {
    for (const anchor of q.gold || []) {
      const hits = rows.filter((r) => String(r.text || "").includes(anchor));
      if (!hits.length) missing.push(`${q.id}: ${anchor}`);
    }
  }
  if (missing.length) {
    throw new Error(`gold 锚句在语料里找不到（题集与语料不同步）：\n  ${missing.join("\n  ")}`);
  }
  return rows;
}

function scoreHits(hits, gold, k) {
  const window = hits.slice(0, k);
  const covered = new Set();
  for (const hit of window) {
    const text = String(hit.text || "");
    for (const anchor of gold) if (text.includes(anchor)) covered.add(anchor);
  }
  return covered.size / (gold.length || 1);
}

function firstRelevantRank(hits, gold, k) {
  for (let i = 0; i < Math.min(hits.length, k); i += 1) {
    const text = String(hits[i].text || "");
    if (gold.some((anchor) => text.includes(anchor))) return i + 1;
  }
  return 0;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function gitInfo() {
  try {
    return {
      branch: execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ROOT }).toString().trim(),
      commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim(),
    };
  } catch {
    return { branch: "unknown", commit: "unknown" };
  }
}

// ── 评测执行 ──────────────────────────────────────────────────────────────
async function measure(config, { knowledge, db, queries, reps, limit, queryVecs, rust }) {
  const perQuery = [];
  const warmups = queries.slice(0, 3);
  for (const q of warmups) await config.run(q, { limit });
  for (const q of queries) {
    const latencies = [];
    let last = null;
    for (let i = 0; i < reps; i += 1) {
      const started = process.hrtime.bigint();
      last = await config.run(q, { limit });
      latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    const hits = last?.hits || [];
    const gold = q.gold || [];
    const negativePass = q.type === "negative" ? hits.length === 0 : null;
    perQuery.push({
      id: q.id,
      type: q.type,
      query: q.query,
      latencyMs: Number(median(latencies).toFixed(2)),
      hits: hits.length,
      topChunkIds: hits.slice(0, limit).map((h) => h.chunk_id),
      recall5: gold.length ? scoreHits(hits, gold, 5) : null,
      recall10: gold.length ? scoreHits(hits, gold, 10) : null,
      rr: gold.length ? (firstRelevantRank(hits, gold, 10) ? 1 / firstRelevantRank(hits, gold, 10) : 0) : null,
      negativePass,
      degraded: last?.degraded ?? null,
      sag: last?.sag ?? null,
    });
  }
  const labeled = perQuery.filter((q) => q.recall5 !== null && q.recall5 !== undefined);
  const negatives = perQuery.filter((q) => q.type === "negative");
  const latencies = perQuery.map((q) => q.latencyMs);
  const multi = labeled.filter((q) => q.type === "multi");
  const avg = (list, key) => (list.length ? round(list.reduce((a, q) => a + q[key], 0) / list.length) : null);
  return {
    latency: {
      p50: Number(percentile(latencies, 50).toFixed(2)),
      p95: Number(percentile(latencies, 95).toFixed(2)),
      mean: Number((latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length)).toFixed(2)),
    },
    quality: {
      recall5: avg(labeled, "recall5"),
      recall10: avg(labeled, "recall10"),
      mrr10: avg(labeled, "rr"),
      multiRecall10: avg(multi, "recall10"),
      negativePass: negatives.length ? round(negatives.filter((q) => q.negativePass).length / negatives.length) : null,
    },
    perQuery,
  };
}

const round = (n) => Number(n.toFixed(4));

/** 落盘前脱敏：本机绝对路径不进仓库（verify:privacy 会拦）。 */
function scrubPaths(value, context = {}) {
  const home = os.homedir();
  const replacements = [
    [ROOT, "<repo>"],
    [context.tmp, "<tmp>"],
    [home, "~"],
  ];
  if (typeof value === "string") {
    let text = value;
    for (const [from, to] of replacements) {
      if (from) text = text.split(from).join(to);
    }
    return text;
  }
  if (Array.isArray(value)) return value.map((item) => scrubPaths(item, context));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubPaths(v, context)]));
  }
  return value;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const latencyOnly = args.queries === "none";
  const queryFile = latencyOnly ? path.join(ROOT, "docs/eval/knowledge-sag2.jsonl") : path.resolve(ROOT, args.queries);
  const queries = loadQueries(queryFile).map((q) => (latencyOnly ? { ...q, gold: [], type: "latency" } : q));
  const files = corpusFiles(args.corpus);
  if (!files.length) throw new Error(`语料为空：${args.corpus}`);
  const corpusBytes = files.reduce((sum, f) => sum + fileSize(f), 0);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sag2-eval-"));
  const knowledge = createKnowledge({ dir: tmp, embed: false, logger: { warn() {}, info() {} } });
  const dbFile = path.join(tmp, "kb.db");

  const startedAt = Date.now();
  for (const file of files) {
    const markdown = fs.readFileSync(file, "utf8");
    const res = await knowledge.ingestText({
      id: docIdOf(file),
      title: path.basename(file),
      markdown,
      uri: `file://${file}`,
    });
    if (!res.ok) throw new Error(`摄入失败 ${file}: ${res.message || res.code}`);
  }
  const buildMs = Date.now() - startedAt;

  const db = knowledge.db;
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const rows = latencyOnly ? db.prepare("SELECT id, text FROM chunks ORDER BY id").all() : resolveGold(db, queries);
  const chunks = rows.length;

  // 伪向量只在需要混合路配置时安装（默认生产是 FTS-only）
  const needsSim = args.configs.some((c) => c.includes("sim") || c === "rust-sag2");
  if (needsSim) installPseudoVectors(db);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

  const vectors = db.prepare("SELECT COUNT(*) AS n FROM chunk_vec").get()?.n ?? 0;
  const dbBytes = fileSize(dbFile);
  const wikiBytes = fileSize(`${dbFile}-wal`);

  const corpus = {
    name: args.corpus,
    files: files.length,
    bytes: corpusBytes,
    chunks,
    vectors,
    dbBytes,
    walBytes: wikiBytes,
    buildMs,
  };

  const queryVecOf = (q) => (needsSim ? Array.from(pseudoVector(q.query)) : null);

  let rust = null;
  let rustStatus = { available: false, reason: "未请求 rust 配置" };
  if (args.configs.some((c) => c.startsWith("rust"))) {
    try {
      const client = await import("../electron/knowledge/rust-client.mjs");
      const sag2 = await import("../electron/knowledge/sag2.mjs");
      const bin = client.resolveSagdBinary();
      if (!bin) {
        rustStatus = { available: false, reason: "未找到 sagd 二进制（先跑 node scripts/build-sagd.mjs）" };
      } else {
        rust = await sag2.createRustRetriever({
          root: tmp,
          sourceDbFile: dbFile,
          binary: bin,
          logger: { warn() {}, info() {} },
          sag: {
            strategy: "sag2-local",
            budget: { maxHops: 2, maxCandidatesPerHop: 24, maxDecisions: 32, deadlineMs: 2000, expansionTerms: 8 },
            tau: args.tau,
          },
        });
        // 冷启动：单独起一个 sidecar，量 spawn → hello 的时间（不含建索引）
        const coldClient = client.createSagdClient({ binary: bin, db: path.join(tmp, "kb2.db"), logger: { warn() {} } });
        const coldStart = Date.now();
        await coldClient.start();
        const coldStartMs = Date.now() - coldStart;
        await coldClient.close();
        const indexInfo = await rust.ensureIndex({ sourceChunks: chunks, sourceVectors: vectors });
        const health = indexInfo.health;
        // 常驻内存：读 sidecar 的 RSS（mac/Linux 用 ps，win 跳过）
        let rssMb = null;
        const pid = rust.getClient()?.pid;
        if (pid && process.platform !== "win32") {
          try {
            const rss = execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim();
            rssMb = Number((Number(rss) / 1024).toFixed(1));
          } catch {
            rssMb = null;
          }
        }
        rustStatus = {
          available: true,
          bin,
          health,
          coldStartMs,
          rssMb,
          binaryBytes: fileSize(bin),
          indexBytes: indexInfo.report?.bytes ?? indexInfo.health?.stats?.bytes ?? null,
          rebuilt: indexInfo.rebuilt,
          rebuildReport: indexInfo.report || null,
          ...(await rust.status()),
        };
      }
    } catch (error) {
      rustStatus = { available: false, reason: `Rust 引擎不可用：${error.message}` };
    }
  }

  const configs = {
    "node-fts": {
      note: "现有 Node 检索，FTS5(bigram) + 相邻合并；embed=false 时的生产默认路径",
      run: async (q) => runSearch(db, q.query, { limit: args.limit, mode: "fts" }),
    },
    "node-hybrid-sim": {
      note: "现有 Node 检索，FTS + 离线伪向量 + RRF（伪向量非语义 embedding，仅打通路径）",
      run: async (q) => runSearch(db, q.query, { limit: args.limit, queryVec: pseudoVector(q.query), mode: "hybrid" }),
    },
    "node-sag2-local": {
      note: "Node 版 SAG2-lite（回退基线；本阶段仅保留代码位置，见报告）",
      run: null,
    },
    "rust-fts": {
      note: "sagd：同一份索引，FTS5 + 相邻合并（单轮，用于和 node-fts 对齐）",
      run: rust
        ? async (q) => rust.search(q.query, { limit: args.limit, strategy: "hybrid", queryVec: null, sag: { expansion: false } })
        : null,
    },
    "rust-sag2": {
      note: "sagd：SAG2 决策循环（heuristic 决策 + 查询扩展 + 多样性 + 预算/trace）",
      run: rust
        ? async (q) => rust.search(q.query, { limit: args.limit, strategy: "sag2-local", queryVec: needsSim ? queryVecOf(q) : null })
        : null,
    },
  };

  const results = { configs: {} };
  for (const name of args.configs) {
    const config = configs[name];
    if (!config || !config.run) {
      results.configs[name] = { available: false, note: config?.note ?? "未知配置" };
      continue;
    }
    const measured = await measure(config, { knowledge, db, queries, reps: args.reps, limit: args.limit, queryVecs: null, rust });
    results.configs[name] = { available: true, note: config.note, ...measured };
  }

  // 影子对比：同一批查询，Node 默认 vs Rust SAG2
  let shadow = null;
  if (args.shadow) {
    const nodeRes = results.configs["node-fts"];
    const rustRes = results.configs["rust-sag2"];
    if (nodeRes?.available && rustRes?.available) {
      const overlaps = [];
      const onlyNode = [];
      const onlyRust = [];
      for (let i = 0; i < queries.length; i += 1) {
        const a = new Set(nodeRes.perQuery[i].topChunkIds);
        const b = new Set(rustRes.perQuery[i].topChunkIds);
        const inter = [...a].filter((id) => b.has(id));
        const union = new Set([...a, ...b]);
        overlaps.push(union.size ? inter.length / union.size : 1);
        onlyNode.push(a.size - inter.length);
        onlyRust.push(b.size - inter.length);
      }
      shadow = {
        jaccardAtK: round(overlaps.reduce((x, y) => x + y, 0) / overlaps.length),
        meanOnlyNode: round(onlyNode.reduce((x, y) => x + y, 0) / onlyNode.length),
        meanOnlyRust: round(onlyRust.reduce((x, y) => x + y, 0) / onlyRust.length),
        latencyNodeP50: nodeRes.latency.p50,
        latencyRustP50: rustRes.latency.p50,
        latencyRatio: round(rustRes.latency.p50 / Math.max(0.01, nodeRes.latency.p50)),
        recall10Node: nodeRes.quality.recall10,
        recall10Rust: rustRes.quality.recall10,
        recall5Node: nodeRes.quality.recall5,
        recall5Rust: rustRes.quality.recall5,
        mrr10Node: nodeRes.quality.mrr10,
        mrr10Rust: rustRes.quality.mrr10,
        negativeNode: nodeRes.quality.negativePass,
        negativeRust: rustRes.quality.negativePass,
        rustIndexBytes: rustStatus.indexBytes,
      };
    }
  }

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      ...gitInfo(),
      corpus,
      queries: queries.length,
      limit: args.limit,
      reps: args.reps,
      vectorNote: needsSim
        ? "node-hybrid-sim / rust-sag2 的向量是离线 hashed-bigram 伪向量（dim 256），非语义 embedding"
        : "无向量",
      rust: rustStatus,
      tau: args.tau,
    },
    configs: results.configs,
    shadow,
  };

  const outFile = args.out ? path.resolve(ROOT, args.out) : null;
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(scrubPaths(report, { tmp }), null, 2)}\n`, "utf8");
  }

  // ── 控制台摘要（markdown） ──
  console.log(`\n语料 ${corpus.name}：${corpus.files} 篇 / ${corpus.bytes} bytes → ${corpus.chunks} chunks，索引 ${corpus.dbBytes} bytes，建库 ${corpus.buildMs}ms`);
  console.log(`题集：${queries.length} 题${latencyOnly ? "（仅测延迟，不判质量）" : `（${queries.filter((q) => q.type === "negative").length} 负样本）`} · reps=${args.reps} · limit=${args.limit}`);
  if (!rustStatus.available && rustStatus.reason) console.log(`Rust：${rustStatus.reason}`);
  console.log("\n| 配置 | R@5 | R@10 | MRR@10 | 多跳 R@10 | 负样本 | p50 | p95 |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const [name, r] of Object.entries(results.configs)) {
    if (!r.available) {
      console.log(`| ${name} | - | - | - | - | - | - | - |`);
      continue;
    }
    console.log(
      `| ${name} | ${r.quality.recall5} | ${r.quality.recall10} | ${r.quality.mrr10} | ${r.quality.multiRecall10} | ${r.quality.negativePass} | ${r.latency.p50}ms | ${r.latency.p95}ms |`,
    );
  }
  if (shadow) {
    console.log(`\n影子对比：Jaccard@${args.limit}=${shadow.jaccardAtK} · 仅 Node ${shadow.meanOnlyNode} 条 · 仅 Rust ${shadow.meanOnlyRust} 条`);
    console.log(`延迟 p50：Node ${shadow.latencyNodeP50}ms → Rust ${shadow.latencyRustP50}ms（×${shadow.latencyRatio}）· kb2.db ${shadow.rustIndexBytes} bytes`);
  }
  if (outFile) console.log(`\n结果已落盘：${path.relative(ROOT, outFile)}`);
  knowledge.close();
  await rust?.close?.();
}

main().catch((error) => {
  console.error("评测失败：", error.message);
  process.exit(1);
});
