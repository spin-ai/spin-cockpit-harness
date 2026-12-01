#!/usr/bin/env node
/**
 * SAG2 规模基准（不联网）：
 *
 *   node scripts/sag2-scale-bench.mjs --chunks 20000 --vectors
 *   node scripts/sag2-scale-bench.mjs --chunks 5000 --reps 5
 *
 * 生成一份可复现的合成 kb.db（只用来压延迟 / 体积 / 内存，不代表检索质量），
 * 在同一份索引上跑：
 *   - Node FTS / Node hybrid（伪向量）
 *   - Rust FTS / Rust SAG2（sidecar）
 * 输出 `docs/eval/sag2-scale-<chunks>.json`，数字由脚本落盘，报告不手抄。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createKnowledge } from "../electron/knowledge/index.mjs";
import { ftsSearch, search as runSearch } from "../electron/knowledge/search.mjs";
import { packVector, setMeta } from "../electron/knowledge/db.mjs";
import { createRustRetriever } from "../electron/knowledge/sag2.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIM = 256;

function parseArgs(argv) {
  const out = { chunks: 20000, vectors: false, reps: 3, queries: 24, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--chunks") out.chunks = Math.max(100, Number(argv[++i]) || 20000);
    else if (argv[i] === "--vectors") out.vectors = true;
    else if (argv[i] === "--reps") out.reps = Math.max(1, Number(argv[++i]) || 3);
    else if (argv[i] === "--queries") out.queries = Math.max(4, Number(argv[++i]) || 24);
    else if (argv[i] === "--out") out.out = argv[++i];
  }
  return out;
}

/** 离线确定性伪向量：只用于压测向量路径，不是语义 embedding。 */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function pseudoVector(text, dim = DIM) {
  const vec = new Float32Array(dim);
  const tokens = String(text || "").toLowerCase().match(/[\u3400-\u9fff]{2}|[a-z0-9_]{2,}/g) || [];
  for (const token of tokens) {
    const h = fnv1a(token);
    vec[h % dim] += (h >>> 16) & 1 ? 1 : -1;
  }
  let norm = 0;
  for (const value of vec) norm += value * value;
  norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dim; i += 1) vec[i] /= norm;
  return vec;
}

const TOPICS = ["检索", "记忆", "编排", "插件", "终端", "预览", "知识", "画像", "部署", "缓存", "评测", "索引"];
const ACTIONS = ["融合", "排序", "扩展", "回退", "校验", "同步", "压缩", "拆分", "重排", "去重"];

function syntheticText(index) {
  const topic = TOPICS[index % TOPICS.length];
  const action = ACTIONS[(index * 7) % ACTIONS.length];
  const body = [
    `# 主题 ${topic}-${index % 97}`,
    "",
    `这一段讲 ${topic} 的${action}。第 ${index} 份合成资料用于规模压测：检索链路需要稳定返回，`,
    `并且在 ${index % 13 + 1} 个候选里保持排序。这里故意写一些重复词（${topic}、${action}、检索、候选、排序），`,
    `让 BM25 的词频和文档长度更接近真实语料；不要把这些数字当成质量指标。`,
    `补充信息 ${index % 1000} / ${topic} / ${action}。`,
  ].join("\n");
  return { heading: `## ${topic} ${index % 97}`, text: body.repeat(2).slice(0, 360 + index % 80) };
}

function percentiles(values) {
  if (!values.length) return { p50: 0, p95: 0, mean: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  return {
    p50: Number(at(50).toFixed(2)),
    p95: Number(at(95).toFixed(2)),
    mean: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)),
  };
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function sidecarRss(pid) {
  if (!pid || process.platform === "win32") return null;
  try {
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
    return out ? Number((Number(out) / 1024).toFixed(1)) : null;
  } catch {
    return null;
  }
}

async function measure(fn, queries, reps) {
  const latencies = [];
  for (const query of queries.slice(0, 3)) await fn(query);
  for (const query of queries) {
    for (let i = 0; i < reps; i += 1) {
      const started = process.hrtime.bigint();
      await fn(query);
      latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
  }
  return percentiles(latencies);
}

function buildDb(dir, chunks, withVectors) {
  const kb = createKnowledge({ dir, embed: false, logger: { warn() {} } });
  const db = kb.db;
  const started = Date.now();
  const docId = "synthetic-scale";
  db.prepare(
    `INSERT INTO documents(id, kb, uri, title, kind, mime, parser, engine, file_hash, pages_total,
                           status, index_mode, created_at, indexed_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(docId, "default", "synthetic:scale", "合成规模语料", "text", "text/markdown", "text", "simple", null, chunks, "ready", withVectors ? "cloud-vector" : "local-fts-only", Date.now(), Date.now());
  const insertChunk = db.prepare("INSERT INTO chunks(doc_id, page_no, heading, char_start, char_end, text) VALUES(?,?,?,?,?,?)");
  const insertFts = db.prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?, ?)");
  const insertVec = db.prepare("INSERT INTO chunk_vec(chunk_id, dim, vec) VALUES(?,?,?)");
  // 延迟引入 bigramText，但脚本运行时再 import 会让建库时间不可测；这里用 node 模块同步导入
  const bigram = globalThis.__sagBigram;
  db.exec("BEGIN");
  for (let i = 0; i < chunks; i += 1) {
    const body = syntheticText(i);
    const text = `${body.heading}\n${body.text}`;
    const info = insertChunk.run(docId, i + 1, body.heading, 0, body.text.length, body.text);
    const id = Number(info.lastInsertRowid);
    insertFts.run(id, bigram(`${body.heading}\n${body.text}`));
    if (withVectors) insertVec.run(id, DIM, packVector(pseudoVector(text)));
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  if (withVectors) {
    setMeta(db, "embedding_dim", String(DIM));
    setMeta(db, "embedding_model", "sim-hashed-bigram-v1");
    setMeta(db, "embedding_space", "sim-hashed-bigram-v1");
  }
  const dbBytes = fileSize(path.join(dir, "kb.db"));
  return { kb, db, dbBytes, buildMs: Date.now() - started, chunks, docId };
}

async function main() {
  globalThis.__sagBigram = (await import("../electron/knowledge/bigram.mjs")).bigramText;
  const args = parseArgs(process.argv.slice(2));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sag2-scale-"));
  const built = buildDb(dir, args.chunks, args.vectors);
  const { kb, db } = built;
  const queries = Array.from({ length: args.queries }, (_, i) => {
    const topic = TOPICS[i % TOPICS.length];
    return `${topic} 的${ACTIONS[(i * 5) % ACTIONS.length]} 怎么排序`;
  });

  console.log(`合成语料：${args.chunks} chunks · 建库 ${built.buildMs}ms · kb.db ${built.dbBytes} bytes · vectors=${args.vectors}`);

  const nodeFts = await measure((query) => ftsSearch(db, query, { limit: 8 }), queries, args.reps);
  const nodeHybrid = args.vectors
    ? await measure((query) => runSearch(db, query, { limit: 8, queryVec: pseudoVector(query), mode: "hybrid" }), queries, args.reps)
    : null;

  let rust = { available: false, reason: "未构建 sagd（node scripts/build-sagd.mjs）" };
  try {
    const { resolveSagdBinary } = await import("../electron/knowledge/rust-client.mjs");
    const binary = resolveSagdBinary({ env: {} });
    if (!binary) throw new Error("未找到 sagd");
    const retriever = createRustRetriever({
      root: path.join(dir, "rust"),
      sourceDbFile: path.join(dir, "kb.db"),
      binary,
      logger: { warn() {} },
      sag: { strategy: "sag2-local", budget: { maxHops: 2, deadlineMs: 2000 } },
    });
    const indexInfo = await retriever.ensureIndex({ sourceChunks: built.chunks, sourceVectors: args.vectors ? built.chunks : 0 });
    const rustHybrid = await measure(
      (query) => retriever.search(query, {
        limit: 8,
        strategy: "hybrid",
        queryVec: args.vectors ? pseudoVector(query) : null,
      }),
      queries,
      args.reps,
    );
    const rustSag2 = await measure(
      (query) => retriever.search(query, {
        limit: 8,
        strategy: "sag2-local",
        queryVec: args.vectors ? pseudoVector(query) : null,
      }),
      queries,
      args.reps,
    );
    rust = {
      available: true,
      binary,
      binaryBytes: fileSize(binary),
      indexBytes: indexInfo.report?.bytes ?? fileSize(retriever.rustDbFile),
      rebuildMs: indexInfo.report?.elapsedMs ?? indexInfo.report?.elapsed_ms ?? null,
      rssMb: sidecarRss(retriever.getClient()?.pid),
      hybrid: rustHybrid,
      sag2: rustSag2,
    };
    await retriever.close();
  } catch (error) {
    rust = { available: false, reason: error.message };
  }

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      chunks: built.chunks,
      vectors: args.vectors,
      dim: args.vectors ? DIM : 0,
      queries: queries.length,
      reps: args.reps,
      dbBytes: built.dbBytes,
      buildMs: built.buildMs,
      note: "合成语料 + hashed-bigram 伪向量；只测延迟/体积/内存，不代表检索质量",
    },
    node: { fts: nodeFts, hybrid: nodeHybrid },
    rust,
  };
  const outFile = args.out
    ? path.resolve(ROOT, args.out)
    : path.join(ROOT, "docs/eval", `sag2-scale-${args.chunks}${args.vectors ? "-vec" : ""}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`\n| 配置 | p50 | p95 | mean |`);
  console.log(`|---|---:|---:|---:|`);
  console.log(`| node-fts | ${nodeFts.p50} | ${nodeFts.p95} | ${nodeFts.mean} |`);
  if (nodeHybrid) console.log(`| node-hybrid | ${nodeHybrid.p50} | ${nodeHybrid.p95} | ${nodeHybrid.mean} |`);
  if (rust.available) {
    console.log(`| rust-hybrid | ${rust.hybrid.p50} | ${rust.hybrid.p95} | ${rust.hybrid.mean} |`);
    console.log(`| rust-sag2 | ${rust.sag2.p50} | ${rust.sag2.p95} | ${rust.sag2.mean} |`);
    console.log(`\nsagd：rebuild ${rust.rebuildMs}ms · index ${rust.indexBytes} bytes · RSS ${rust.rssMb ?? "n/a"} MB · 二进制 ${rust.binaryBytes} bytes`);
  } else {
    console.log(`Rust: ${rust.reason}`);
  }
  console.log(`结果已落盘：${path.relative(ROOT, outFile)}`);
  kb.close();
}

main().catch((error) => {
  console.error("规模基准失败：", error.message);
  process.exit(1);
});
