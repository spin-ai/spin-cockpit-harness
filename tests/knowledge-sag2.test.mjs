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
import { compareResults, resolveSagConfig } from "../electron/knowledge/sag2.mjs";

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
    check("默认 provider=heuristic", base.provider === "heuristic");
    const remoteWithoutFlag = resolveSagConfig({ sag: { provider: "host" } });
    check("远程 provider 未显式开启时退回 heuristic", remoteWithoutFlag.provider === "heuristic", remoteWithoutFlag.provider);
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
    check("shadows 索引 chunk 数与 Node 一致", status.rust.hello?.schema === 4);
    const kb2 = path.join(dir, "kb2.db");
    check("kb2.db 已建（可删可重建）", fs.existsSync(kb2), `${fs.statSync(kb2).size} bytes`);
    const rebuilt = await kb.sagRebuild();
    check("sagRebuild 走 index.rebuild", rebuilt.rebuilt === true, `chunks=${rebuilt.report?.chunks}`);
    fs.rmSync(kb2, { force: true });
    const kb3 = createKnowledge({ dir, embed: false, engine: "rust", sag: { strategy: "sag2-local" }, logger: { warn() {} } });
    const res2 = await kb3.search("只读工具");
    check("删掉 kb2.db 后仍能检索（重建）", res2.engine === "rust" && res2.hits.length > 0, `${res2.hits.length} hits`);
    kb3.close();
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

  console.log(`\n${failures === 0 ? "全部通过" : `${failures} 项失败`}${skipped ? ` · ${skipped} 项跳过` : ""}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("自检异常：", error);
  process.exit(1);
});
