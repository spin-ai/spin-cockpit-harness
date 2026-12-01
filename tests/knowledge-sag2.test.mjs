#!/usr/bin/env node
/**
 * SAG2 / sagd 协议与回退自检（不联网）。
 *
 *   npm test -- knowledge-sag2
 *
 * 覆盖：
 *   1. feature flag 默认值（node/hybrid/shadow=false/heuristic，远程必须显式开启）
 *   2. stdio 行协议的请求/响应、双向回调（decision.evaluate）、超时、崩溃
 *   3. Rust 失败 → 自动回退 Node（结果仍是 Node 的，degraded 带原因，不阻塞）
 *   4. 影子运行：返回 Node 结果 + 记录对比指标（不含问题正文）
 *   5. 真二进制集成（resources/bin 存在时）：hello / 索引重建 / 检索 / kb2.db 可删可重建
 *   6. P3：arch 语料题集锚句、校准集/产物闸门、远程 provider 无产物时拒绝启用
 *
 * 没有 Rust 二进制时第 5 组显式跳过，不假装通过。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createKnowledge } from "../electron/knowledge/index.mjs";
import { createSagdClient, resolveSagdBinary, SagdError } from "../electron/knowledge/rust-client.mjs";
import { compareResults, resolveCalibrationPath, resolveSagConfig } from "../electron/knowledge/sag2.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
let skipped = 0;

function check(name, ok, detail = "") {
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function skip(name, reason) {
  skipped += 1;
  console.log(`  - ${name}（跳过：${reason}）`);
}

/** 写一个可执行的 mock sidecar（shebang 让 spawn 直接跑）。 */
function writeMock(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node\n${body}\n`,
    "utf8",
  );
  fs.chmodSync(file, 0o755);
  return file;
}

const MOCK_COMMON = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const HELLO = { protocol: "sagd/1", version: "0.0.0-mock", schema: 4, tokenizer: "bigram/1", chunker: "chunk/1", fts5: true, features: ["search.query"] };
`;

const MOCKS = {
  ok: `${MOCK_COMMON}
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "hello") return send({ id: msg.id, ok: true, result: HELLO });
  if (msg.method === "health") return send({ id: msg.id, ok: true, result: { ok: true, stats: { documents: 1, chunks: 3, vectors: 0, dim: 0, schema: 4 } } });
  if (msg.method === "configure") return send({ id: msg.id, ok: true, result: msg.params });
  if (msg.method === "index.rebuild") return send({ id: msg.id, ok: true, result: { chunks: 3, documents: 1, vectors: 0, bytes: 4096, elapsed_ms: 1, integrity: "ok", degraded: null } });
  if (msg.method === "search.query") {
    return send({ id: msg.id, ok: true, result: {
      hits: [{ chunk_id: 11, doc_id: "doc_mock", page_no: 1, heading: "Mock", text: "mock 命中 知识库检索", score: 0.9, sources: ["fts"] }],
      found: true, ftsCount: 1, vecCount: 0, degraded: null,
      sag: { strategy: "sag2-local", provider: "heuristic", hops: 1, decisions: 2, accepted: 1, traceId: "mock-1" },
    } });
  }
  if (msg.method === "shutdown") { send({ id: msg.id, ok: true, result: { ok: true } }); process.exit(0); }
  send({ id: msg.id, ok: false, error: { code: "unknown-method", message: msg.method } });
});
`,
  callback: `${MOCK_COMMON}
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "hello") return send({ id: msg.id, ok: true, result: HELLO });
  if (msg.method === "search.query") {
    send({ type: "call", id: "d1", method: "decision.evaluate", params: { candidates: [{ candidate_id: 1 }] } });
    const onReply = (replyLine) => {
      const reply = JSON.parse(replyLine);
      const p = reply.result?.[0]?.p ?? null;
      send({ id: msg.id, ok: true, result: { hits: [], found: false, ftsCount: 0, vecCount: 0, degraded: null, sag: { callbackP: p } } });
      rl.off("line", onReply);
    };
    rl.on("line", onReply);
    return;
  }
  if (msg.method === "shutdown") { send({ id: msg.id, ok: true, result: { ok: true } }); process.exit(0); }
  send({ id: msg.id, ok: true, result: {} });
});
`,
  crash: `process.exit(3);\n`,
  hang: `${MOCK_COMMON}
rl.on("line", () => { /* 永不回应 */ });
setInterval(() => {}, 1000);
`,
  badjson: `${MOCK_COMMON}
process.stdout.write("not-json\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "hello") return send({ id: msg.id, ok: true, result: { protocol: "sagd/1", schema: 4, fts5: false } });
});
`,
};

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-sag2-"));
  const mocks = {};
  for (const [name, body] of Object.entries(MOCKS)) mocks[name] = writeMock(tmp, `mock-${name}.cjs`, body);

  console.log("[1] feature flag 默认值（零回归）");
  {
    const base = resolveSagConfig({});
    check("默认 engine=node", base.engine === "node", base.engine);
    check("默认 strategy=hybrid", base.strategy === "hybrid", base.strategy);
    check("默认 shadow=false", base.shadow === false);
    check("默认 provider=heuristic-uncalibrated", base.provider === "heuristic-uncalibrated", base.provider);
    const remoteWithoutFlag = resolveSagConfig({ sag: { provider: "host" } });
    check("远程 provider 未显式开启时退回 heuristic-uncalibrated", remoteWithoutFlag.provider === "heuristic-uncalibrated", remoteWithoutFlag.provider);
    const remoteWithFlag = resolveSagConfig({ sag: { provider: "host", remote: true } });
    check("显式开启后才允许 host", remoteWithFlag.provider === "host" && remoteWithFlag.remote === true);
    const envCfg = resolveSagConfig({}, { COCKPIT_KNOWLEDGE_ENGINE: "rust", COCKPIT_KNOWLEDGE_RETRIEVAL: "sag2-local" });
    check("env 可覆盖（评测用）", envCfg.engine === "rust" && envCfg.strategy === "sag2-local");
    check(
      "compareResults 的 Jaccard 口径",
      compareResults({ hits: [{ chunk_id: 1 }, { chunk_id: 2 }] }, { hits: [{ chunk_id: 2 }, { chunk_id: 3 }] }, 8).jaccard === 1 / 3,
    );
  }

  console.log("\n[2] stdio 行协议");
  {
    const client = createSagdClient({ binary: mocks.ok, db: path.join(tmp, "mock.db"), logger: { warn() {} } });
    const hello = await client.start();
    check("hello 握手", hello.protocol === "sagd/1" && hello.fts5 === true, `${hello.protocol} v${hello.version}`);
    const result = await client.request("search.query", { query: "知识库" });
    check("search.query 返回 hits", result.hits.length === 1 && result.hits[0].chunk_id === 11);
    check("sag 指标透传", result.sag.strategy === "sag2-local" && result.sag.decisions === 2);
    const configure = await client.request("configure", { strategy: "sag2-local", provider: "heuristic" });
    check("configure 回显", configure.strategy === "sag2-local");
    await client.close();
    check("close 后状态 closed", client.state === "closed", client.state);
  }

  {
    // 双向回调：Rust 发 decision.evaluate，Node 回 reply
    const client = createSagdClient({ binary: mocks.callback, db: path.join(tmp, "mock2.db"), logger: { warn() {} } });
    client.setCallHandler(async (method, params) => {
      check("回调方法名", method === "decision.evaluate", method);
      return (params.candidates || []).map((c) => ({ candidate_id: c.candidate_id, p: 0.86 }));
    });
    await client.start();
    const result = await client.request("search.query", { query: "x" });
    check("回调结果回到 Rust 侧", result.sag.callbackP === 0.86, String(result.sag.callbackP));
    await client.close();
  }

  {
    const client = createSagdClient({ binary: mocks.hang, db: path.join(tmp, "mock3.db"), startTimeoutMs: 300, logger: { warn() {} } });
    const started = Date.now();
    let error = null;
    try {
      await client.start();
    } catch (e) {
      error = e;
    }
    check("握手超时 → SagdError(start-timeout)", error instanceof SagdError && error.code === "start-timeout", error?.code);
    check("超时时间可控", Date.now() - started < 3000, `${Date.now() - started}ms`);
    await client.close();
  }

  {
    const client = createSagdClient({ binary: mocks.crash, db: path.join(tmp, "mock4.db"), logger: { warn() {} } });
    let error = null;
    try {
      await client.start();
    } catch (e) {
      error = e;
    }
    check("崩溃 → SagdError(crash)", error instanceof SagdError && error.code === "crash", error?.code);
    await client.close();
  }

  console.log("\n[3] Rust 失败自动回退 Node");
  {
    const dir = fs.mkdtempSync(path.join(tmp, "fallback-"));
    fs.writeFileSync(path.join(dir, "sample.md"), "# 检索\n\n知识库检索用 FTS 与向量。\n", "utf8");
    const kb = createKnowledge({ dir, embed: false, engine: "rust", sagdBin: mocks.crash, logger: { warn() {} }, sag: { strategy: "sag2-local" } });
    await kb.ingestFile({ source: path.join(dir, "sample.md") });
    const res = await kb.search("知识库检索");
    check("回退后仍有结果", res.hits.length > 0, `${res.hits.length} hits`);
    check("degraded 标明 Rust 原因", String(res.degraded || "").startsWith("rust-"), res.degraded);
    check("engine 标记 node", res.engine === "node");
    check("kb.db 完好（Node 仍是写者）", kb.status().chunks > 0, `${kb.status().chunks} chunks`);
    kb.close();
  }

  {
    const dir = fs.mkdtempSync(path.join(tmp, "nobin-"));
    const kb = createKnowledge({ dir, embed: false, engine: "rust", sagdBin: "/nonexistent/sagd", logger: { warn() {} } });
    await kb.ingestText({ title: "t", markdown: "# 标题\n\n知识库检索内容足够长。\n" });
    const res = await kb.search("知识库");
    check("二进制缺失不拖死应用", res.hits.length > 0 && String(res.degraded).startsWith("rust-"), res.degraded);
    kb.close();
  }

  console.log("\n[4] 影子运行（mock）");
  {
    const dir = fs.mkdtempSync(path.join(tmp, "shadow-"));
    const kb = createKnowledge({
      dir,
      embed: false,
      engine: "node",
      sagdBin: mocks.ok,
      sag: { shadow: true, strategy: "sag2-local" },
      logger: { warn() {} },
    });
    await kb.ingestText({ title: "影子", markdown: "# 检索\n\n知识库检索用 RRF 融合。\n" });
    const res = await kb.search("知识库检索");
    check("影子模式返回 Node 结果", res.engine === "node" && res.hits.length > 0, `${res.hits.length} hits`);
    const entries = kb.sagShadow();
    check("记录了影子对比", entries.length === 1, `${entries.length} 条`);
    check("对比含命中差异与延迟", typeof entries[0]?.jaccard === "number" && typeof entries[0]?.rustMs === "number", JSON.stringify({ jaccard: entries[0]?.jaccard, rustMs: entries[0]?.rustMs }));
    check("影子记录不含问题正文", !JSON.stringify(entries[0]).includes("知识库检索"), "只存 queryHash");
    check("sagStatus 如实报告配置", kb.sagStatus().config.engine === "node" && kb.sagStatus().shadow.entries === 1);
    kb.close();
  }

  console.log("\n[5] 真二进制集成");
  const bin = resolveSagdBinary({ env: {} });
  if (!bin) {
    skip("sagd 集成", "未构建 resources/bin/<os>-<arch>/sagd（node scripts/build-sagd.mjs）");
  } else {
    const dir = fs.mkdtempSync(path.join(tmp, "real-"));
    const files = {
      "检索方案.md": "# 检索方案\n\n## 结论\n采用 hybrid 检索：FTS5 关键词 + 向量召回，再按 RRF 排序后取前 8 条。\n",
      "接口设计.md": "# 接口设计\n\n## 知识库接口\n知识库提供 kb_search 与 kb_read 两个只读工具，供 Agent 调用。\n",
      "天气笔记.md": "# 天气\n\n今天天气很好，与知识库无关。\n",
    };
    const kb = createKnowledge({ dir, embed: false, engine: "rust", sag: { strategy: "sag2-local" }, logger: { warn() {} } });
    for (const [name, body] of Object.entries(files)) await kb.ingestText({ title: name, markdown: body });
    const res = await kb.search("关键词和向量怎么融合");
    check("Rust 检索返回命中", res.engine === "rust" && res.hits.length > 0, `${res.hits.length} hits / ${res.degraded ?? "ok"}`);
    check("命中带页号与标题", Boolean(res.hits[0]?.heading) && Number.isFinite(Number(res.hits[0]?.chunk_id)));
    const status = kb.sagStatus();
    check("sagd 健康状态可读", status.rust.state === "ready" && status.rust.hello?.fts5 === true, status.rust.state);
    check("shadows 索引 schema 为当前版本", status.rust.hello?.schema >= 4, String(status.rust.hello?.schema));
    const kb2 = path.join(dir, "kb2.db");
    check("kb2.db 已建（可删可重建）", fs.existsSync(kb2), `${fs.statSync(kb2).size} bytes`);
    const rebuilt = await kb.sagRebuild();
    check("sagRebuild 走 index.rebuild", rebuilt.rebuilt === true, `chunks=${rebuilt.report?.chunks}`);
    // 关掉旧 sidecar 再删文件：旧连接占着 inode 时删文件会让 SQLite 报 disk I/O（这是测试顺序问题）
    kb.close();
    await new Promise((resolve) => setTimeout(resolve, 250));
    fs.rmSync(kb2, { force: true });
    const kb3 = createKnowledge({ dir, embed: false, engine: "rust", sag: { strategy: "sag2-local" }, logger: { warn() {} } });
    const res2 = await kb3.search("只读工具");
    check("删掉 kb2.db 后仍能检索（重建）", res2.engine === "rust" && res2.hits.length > 0, `${res2.hits.length} hits / ${res2.engine} / ${res2.degraded ?? "ok"}`);
    kb3.close();
  }

  /**
   * v5：Wiki 页面 / 资料与资料 chunks 共用一份索引（source_type 区分）。
   * 这是「LLM Wiki 接进 SAG2」的最小契约：同一次检索里能同时召回页面与资料，
   * 也能按来源过滤；页面删除后不再被召回。
   */
  console.log("\n[5.5] Wiki 统一索引（v5）");
  const unifiedBin = resolveSagdBinary({ env: {} });
  if (!unifiedBin) {
    skip("Wiki 统一索引", "未构建 sagd");
  } else {
    const dir = fs.mkdtempSync(path.join(tmp, "unified-"));
    const kb = createKnowledge({ dir, embed: false, engine: "rust", sag: { strategy: "sag2-local" }, logger: { warn() {} } });
    await kb.ingestText({ title: "资料", markdown: "# 检索方案\n\n采用 hybrid 检索：FTS5 关键词 + 向量召回，再按 RRF 排序。\n" });
    const pageRes = await kb.syncWikiSource({
      kind: "page",
      id: "pg_1",
      title: "Wiki 检索",
      content: "Wiki 检索\n\n## 结论\n页面里也写到了 hybrid 检索与 RRF 融合。\n",
    });
    check("页面写入统一索引", pageRes.ok && pageRes.chunks > 0, `chunks=${pageRes.chunks}`);
    const sourceRes = await kb.syncWikiSource({ kind: "source", id: "src_1", title: "网页剪藏", content: "网页剪藏\n\nRRF 排序取前 8 条。\n" });
    check("资料原文写入统一索引", sourceRes.ok && sourceRes.chunks > 0, `chunks=${sourceRes.chunks}`);

    const pagesOnly = await kb.search("RRF 融合", { limit: 8, sourceTypes: ["page"] });
    check("scope=pages 只回页面", pagesOnly.hits.length > 0 && pagesOnly.hits.every((hit) => hit.source_type === "page"), pagesOnly.hits.map((hit) => hit.source_type).join(","));
    const docsOnly = await kb.search("hybrid 检索", { limit: 8, sourceTypes: ["doc"] });
    check("scope=doc 只回资料", docsOnly.hits.length > 0 && docsOnly.hits.every((hit) => hit.source_type === "doc"), docsOnly.hits.map((hit) => hit.source_type).join(","));
    const all = await kb.search("RRF 融合", { limit: 12, sourceTypes: [] });
    check("scope=all 同时回页面与资料", new Set(all.hits.map((hit) => hit.source_type)).size >= 2, [...new Set(all.hits.map((hit) => hit.source_type))].join(","));
    check("命中带 sourceId（引用回填用）", all.hits.every((hit) => hit.source_type === "doc" || Boolean(hit.source_id)));

    const stats = await kb.wikiIndexStats();
    check("index.wiki.stats 报告来源规模", stats.ok && stats.byType?.page?.chunks > 0 && stats.byType?.source?.chunks > 0, JSON.stringify(stats.byType));

    // 统一 ask：不调模型（无 key）也要把页面候选标成 kind=page + page_id
    const asked = await kb.ask("RRF 融合", { limit: 4, sourceTypes: ["page"] });
    check(
      "统一 ask 的页面候选带 page_id",
      asked.hits.some((hit) => hit.kind === "page" && hit.page_id === "pg_1"),
      asked.hits.map((hit) => `${hit.kind}:${hit.page_id || hit.doc_id}`).join(","),
    );

    await kb.syncWikiSource({ kind: "page", id: "pg_1", title: "Wiki 检索", content: "" });
    const afterDelete = await kb.search("RRF 融合", { limit: 8, sourceTypes: ["page"] });
    check("空正文 = 从索引删除", afterDelete.hits.length === 0, `${afterDelete.hits.length} hits`);

    const syncAll = await kb.syncWikiAll({
      pages: [{ id: "pg_2", title: "首页", content: "首页\n\n知识库入口与设置。" }],
      sources: [{ id: "src_2", title: "剪藏二", content: "剪藏二\n\n终端与预览。" }],
    });
    check("syncWikiAll 全量对齐", syncAll.ok && syncAll.synced === 2, JSON.stringify({ synced: syncAll.synced, failed: syncAll.failed }));

    // engine=node 时必须明确「未启用」，而不是静默写坏索引
    const nodeKb = createKnowledge({ dir: path.join(dir, "node-kb"), embed: false, logger: { warn() {} } });
    const off = await nodeKb.syncWikiSource({ kind: "page", id: "pg_x", title: "x", content: "y" });
    check("engine=node 时同步返回未启用", off.ok === false && off.reason === "engine=node", off.reason);
    nodeKb.close();
    kb.close();
  }

  console.log("\n[5.6] 向量回填（v5）");
  if (!unifiedBin) {
    skip("向量回填", "未构建 sagd");
  } else {
    const dir = fs.mkdtempSync(path.join(tmp, "vector-"));
    let calls = 0;
    const fakeEmbed = async (texts) => {
      calls += 1;
      return {
        vectors: texts.map((text, idx) => Float32Array.from({ length: 8 }, (_, i) => ((text.length + i + idx) % 7) / 7)),
        dim: 8,
        model: "test-embed",
      };
    };
    const kb = createKnowledge({
      dir,
      embed: false,
      engine: "rust",
      sag: { strategy: "sag2-local" },
      logger: { warn() {} },
      embedImpl: fakeEmbed,
    });
    await kb.ingestText({ title: "资料", markdown: "# 检索方案\n\n采用 hybrid 检索：FTS5 关键词 + 向量召回，再按 RRF 排序。\n" });
    const page = await kb.syncWikiSource({ kind: "page", id: "pg_v", title: "Wiki", content: "Wiki\n\n页面里也写到了 hybrid 检索与 RRF 融合。\n" });
    check("页面同步后触发 embedding", page.ok && calls >= 1, `calls=${calls}`);
    const { DatabaseSync } = await import("node:sqlite");
    await kb.close();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const db = new DatabaseSync(path.join(dir, "kb2.db"), { readOnly: true });
    const vectors = db.prepare("SELECT chunk_id, dim FROM chunk_vec").all();
    const pageChunks = db.prepare("SELECT id FROM chunks WHERE source_type='page'").all().map((row) => row.id);
    const dim = db.prepare("SELECT v FROM meta WHERE k='embedding_dim'").get()?.v;
    db.close();
    check("页面 chunk 的向量已写回索引", pageChunks.length > 0 && pageChunks.every((id) => vectors.some((row) => row.chunk_id === id)), `page=${pageChunks.join(",")} vectors=${vectors.length}`);
    check("embedding_dim 记录到 meta", String(dim) === "8", String(dim));
  }

  console.log("\n[5.7] 资料镜像（P4：Node 写 kb.db，Rust 镜像 chunks）");
  if (!unifiedBin) {
    skip("资料镜像", "未构建 sagd");
  } else {
    const dir = fs.mkdtempSync(path.join(tmp, "mirror-"));
    const kb = createKnowledge({ dir, embed: false, engine: "rust", sag: { strategy: "sag2-local" }, logger: { warn() {} } });
    const a = await kb.ingestText({ title: "甲", markdown: "# 甲\n\n知识库检索用 RRF 融合关键词与向量召回。\n" });
    const b = await kb.ingestText({ title: "乙", markdown: "# 乙\n\n主题建模用 LDA 与聚类。\n" });
    check("两份资料都摄入成功", a.ok && b.ok, `${a.chunks}/${b.chunks} chunks`);
    const hit = await kb.search("RRF 融合", { limit: 8, sourceTypes: ["doc"] });
    check("Rust 能检索到镜像后的资料", hit.engine === "rust" && hit.hits.length > 0, `${hit.hits.length} hits`);
    await kb.remove(a.docId);
    const gone = await kb.search("RRF 融合", { limit: 8, sourceTypes: ["doc"] });
    check("删除镜像后不再召回", gone.hits.length === 0, `${gone.hits.length} hits`);
    const other = await kb.search("主题建模", { limit: 8, sourceTypes: ["doc"] });
    check("其它资料不受影响", other.hits.length > 0, `${other.hits.length} hits`);
    kb.close();
  }

  console.log("\n[6] fixture 与 Node 实现同步");
  {
    const drift = spawnSync(process.execPath, [path.join(ROOT, "scripts/knowledge-sag2-fixtures.mjs"), "--check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    check("rust/fixtures/*.json 未漂移", drift.status === 0, (drift.stdout || drift.stderr || "").trim().split("\n").slice(-3).join(" | "));
  }

  console.log("\n[7] P3 题集与校准");
  {
    const qfile = path.join(ROOT, "docs/eval/knowledge-sag2-arch.jsonl");
    const queries = fs.readFileSync(qfile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const counts = queries.reduce((acc, q) => ({ ...acc, [q.type]: (acc[q.type] || 0) + 1 }), {});
    check("arch 题集 30–50 题", queries.length >= 30 && queries.length <= 50, `${queries.length} 题`);
    check("题型齐全（single/multi/hop3/mixed/negative）",
      ["single", "multi", "hop3", "mixed", "negative"].every((type) => counts[type] > 0),
      JSON.stringify(counts));
    check("题集 id 唯一", new Set(queries.map((q) => q.id)).size === queries.length);
    check("每道非负样本题都有 gold 锚句", queries.filter((q) => q.type !== "negative").every((q) => q.gold?.length > 0));

    const dir = fs.mkdtempSync(path.join(tmp, "anchors-"));
    const kb = createKnowledge({ dir, embed: false, logger: { warn() {} } });
    const archFiles = fs.readdirSync(path.join(ROOT, "docs/arch")).filter((f) => /^ARCH-.*\.md$/.test(f)).sort();
    for (const file of archFiles) {
      await kb.ingestText({ id: `doc_${file.replace(/[^a-zA-Z0-9]+/g, "_")}`, title: file, markdown: fs.readFileSync(path.join(ROOT, "docs/arch", file), "utf8") });
    }
    const chunks = kb.db.prepare("SELECT id, text FROM chunks").all();
    let bad = 0;
    for (const q of queries) {
      const ids = new Set();
      for (const anchor of q.gold || []) {
        const hit = chunks.filter((chunk) => chunk.text.includes(anchor));
        if (hit.length !== 1) bad += 1;
        else ids.add(hit[0].id);
      }
      if (q.gold?.length > 1 && ids.size < q.gold.length) bad += 1;
    }
    check("gold 锚句唯一且多跳锚句落在不同 chunk", bad === 0, `${bad} 处不合规`);
    check("arch 语料规模 ≥ 850 chunks", chunks.length >= 850, `${chunks.length}`);
    kb.close();

    const artifactFile = path.join(ROOT, "resources/calibration/heuristic.json");
    const datasetFile = path.join(ROOT, "docs/eval/knowledge-sag2-calibration.jsonl");
    const artifact = JSON.parse(fs.readFileSync(artifactFile, "utf8"));
    const dataset = fs.readFileSync(datasetFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    check("校准集 200–500 对", dataset.length >= 200 && dataset.length <= 500, `${dataset.length} 对`);
    check("校准集每对含 query/evidence/candidate/label",
      dataset.every((row) => row.query && Array.isArray(row.evidence) && row.candidate?.text && (row.label === 0 || row.label === 1)));
    check("校准产物 method=logistic-2p", artifact.method === "logistic-2p", artifact.method);
    check("校准产物 2 个参数", Number.isFinite(artifact.params?.a) && Number.isFinite(artifact.params?.b) && artifact.params.a > 0);
    check("校准产物按 query 60/40 切分", artifact.split.trainQueries + artifact.split.validQueries > 0 && artifact.split.validPositives > 0 && artifact.split.trainPositives > 0,
      `${artifact.split.trainQueries}+${artifact.split.validQueries} 组`);
    check("校准产物 ECE ≤ 0.10", artifact.ece <= 0.1, String(artifact.ece));
    check("校准产物 Brier ≤ 0.20", artifact.brier <= 0.2, String(artifact.brier));
    check("校准产物已过闸门（passed）", artifact.passed === true);
    check("校准产物 τ 在 (0,1)", artifact.tau > 0.05 && artifact.tau < 0.95, String(artifact.tau));
    check("校准产物 featureVersion/语料规模与当前语料一致",
      artifact.featureVersion === "evidence-necessity/v3" && artifact.corpusChunks === chunks.length,
      `${artifact.featureVersion} · ${artifact.corpusChunks} vs ${chunks.length}`);
    const { createHash } = await import("node:crypto");
    check("校准产物 dataHash 与数据集一致",
      artifact.dataHash === `sha256:${createHash("sha256").update(fs.readFileSync(datasetFile)).digest("hex")}`);

    const defaultQueries = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/knowledge-sag2-eval.mjs"), "--corpus", "arch", "--configs", "node-fts", "--reps", "1"],
      { cwd: ROOT, encoding: "utf8" },
    );
    check(
      "--corpus arch 默认使用 49 题（不用手写 --queries）",
      defaultQueries.status === 0 && /49 题/.test(defaultQueries.stdout || ""),
      (defaultQueries.stdout || defaultQueries.stderr || "").trim().split("\n").slice(-2).join(" | "),
    );

    const checked = spawnSync(process.execPath, [path.join(ROOT, "scripts/knowledge-sag2-calibration.mjs"), "--check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    check("校准集/产物未漂移（--check）", checked.status === 0, (checked.stdout || checked.stderr || "").trim().split("\n").slice(-2).join(" | "));

    const explicit = resolveCalibrationPath({ explicit: "resources/calibration/heuristic.json" });
    check("显式校准路径可解析", explicit === artifactFile, explicit);
    const missing = resolveCalibrationPath({ explicit: "resources/calibration/nope.json" });
    check("不存在的校准路径返回 null", missing === null);
    const noCal = resolveSagConfig({ sag: { provider: "host", remote: true } });
    check("远程 provider 仍需显式 remote", noCal.provider === "host" && noCal.remote === true);
    check("heuristic-uncalibrated 是合法消融 provider", resolveSagConfig({ sag: { provider: "heuristic-uncalibrated" } }).provider === "heuristic-uncalibrated");
  }

  console.log("\n[8] 远程 provider 无校准产物时拒绝启用");
  const realBin = resolveSagdBinary({ env: {} });
  if (!realBin) {
    skip("sagd 校准门禁", "未构建 resources/bin/<os>-<arch>/sagd（node scripts/build-sagd.mjs）");
  } else {
    const dir = fs.mkdtempSync(path.join(tmp, "calgate-"));
    const client = createSagdClient({ binary: realBin, db: path.join(dir, "kb2.db"), logger: { warn() {} } });
    await client.start();
    let error = null;
    try {
      await client.request("configure", { provider: "host", allowRemote: true });
    } catch (e) {
      error = e;
    }
    check("host 无 host.json → no-calibration", error instanceof SagdError && error.code === "no-calibration", error?.code);
    let ok = null;
    try {
      ok = await client.request("configure", {
        provider: "heuristic",
        allowRemote: false,
        calibrationPath: path.join(ROOT, "resources/calibration/heuristic.json"),
      });
    } catch (e) {
      ok = e;
    }
    check("heuristic 可加载已校准产物", ok?.calibration?.method === "logistic-2p" && ok?.calibration?.ece <= 0.1,
      ok instanceof Error ? ok.message : `tau=${ok?.calibration?.tau}`);
    const health = await client.request("health", {});
    check("health 暴露 calibration 摘要", health?.calibration?.provider === "heuristic" && Number.isFinite(health.calibration.tau));
    await client.close();
  }

  console.log(`\n${failures === 0 ? "全部通过" : `${failures} 项失败`}${skipped ? ` · ${skipped} 项跳过` : ""}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("自检异常：", error);
  process.exit(1);
});
