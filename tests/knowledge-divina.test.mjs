#!/usr/bin/env node
/**
 * Divina（本地 Jev-compatible 决策模型）适配器与 sagd 联通自检：
 *
 *   npm test -- knowledge-divina
 *
 * 覆盖：
 *   1. URL 归一（base / /v1 / /v1/systemone；非本机 http 拒绝）；
 *   2. Jev wire format：state + 每候选一个 noul 问题，只带截断后的候选正文；
 *   3. 响应解析：只接受本批候选、概率 clamp、缺候选/非法值报错；
 *   4. 回调适配器：POST 到 /v1/systemone，返回 {candidate_id,p,label,provider:"divina"}；
 *   5. feature flag：divina 不需要远程总开关；host 仍需要；
 *   6. 真 sagd：divina 无校准产物 → no-calibration；divina-uncalibrated 可启用并能走完检索。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSagdClient, resolveSagdBinary } from "../electron/knowledge/rust-client.mjs";
import { resolveSagConfig } from "../electron/knowledge/sag2.mjs";
import { createKnowledge } from "../electron/knowledge/index.mjs";
import {
  buildDivinaDecisionRequest,
  createDivinaDecisionHandler,
  normalizeDivinaUrl,
  parseDivinaResponse,
} from "../electron/knowledge/divina.mjs";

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

function expectThrow(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}

const candidates = [
  { candidate_id: 11, heading: "检索", text: "知识库检索用 RRF 融合关键词与向量召回。" },
  { candidate_id: 12, heading: "天气", text: "周末野餐需要带水和干粮。" },
];

async function main() {
  console.log("[1] URL 归一");
  {
    check("默认补 /v1/systemone", normalizeDivinaUrl("http://127.0.0.1:8080") === "http://127.0.0.1:8080/v1/systemone");
    check("保留完整 /v1/systemone", normalizeDivinaUrl("http://localhost:8080/v1/systemone/") === "http://localhost:8080/v1/systemone");
    check("base /v1 自动补 systemone", normalizeDivinaUrl("http://127.0.0.1:8080/v1") === "http://127.0.0.1:8080/v1/systemone");
    check("非本机 http 被拒绝", expectThrow(() => normalizeDivinaUrl("http://example.com/v1/systemone")) instanceof Error);
    check("远程 https 允许", normalizeDivinaUrl("https://divina.example.com") === "https://divina.example.com/v1/systemone");
  }

  console.log("\n[2] Jev wire format");
  {
    const body = buildDivinaDecisionRequest({
      query: "知识库检索怎么融合",
      evidence: ["已接受的证据片段"],
      candidates,
      model: "divina",
    });
    const state = JSON.parse(body.state);
    check("model=divina", body.model === "divina");
    check("state 带原问题与已接受证据", state.original_question === "知识库检索怎么融合" && state.previously_retrieved_evidence[0] === "已接受的证据片段");
    const q1 = body.questions.candidate_11;
    check("每个候选一个 noul 问题", q1?.type === "noul" && Boolean(body.questions.candidate_12));
    check("criteria 是 true/false 判定标准", typeof q1.criteria?.true === "string" && typeof q1.criteria?.false === "string");
    check("instructions 带候选标题与正文", String(q1.instructions).includes("检索") && String(q1.instructions).includes("RRF"));
    check("空候选返回 null", buildDivinaDecisionRequest({ query: "x", candidates: [] }) === null);
  }

  console.log("\n[3] 响应解析");
  {
    const data = {
      model: "divina",
      answers: {
        candidate_11: { type: "noul", noul: 0.81 },
        candidate_12: { type: "noul", noul: 0.02 },
      },
    };
    const parsed = parseDivinaResponse(data, candidates);
    check("按候选 id 返回 p", parsed.length === 2 && Math.abs(parsed[0].p - 0.81) < 1e-9 && parsed[0].candidate_id === 11);
    check("概率 clamp 到 (0,1)", parseDivinaResponse({ answers: { candidate_11: { noul: 1.4 } } }, [candidates[0]])[0].p === 0.999);
    check("label 按 0.5 切", parsed[0].label === true && parsed[1].label === false);
    check("provider 标记 divina", parsed[0].provider === "divina");
    check("缺少候选直接报错", expectThrow(() => parseDivinaResponse({ answers: { candidate_11: { noul: 0.5 } } }, candidates)) instanceof Error);
    check("非法 noul 报错", expectThrow(() => parseDivinaResponse({ answers: { candidate_11: { noul: "NaN" } } }, [candidates[0]])) instanceof Error);
  }

  console.log("\n[4] 回调适配器（mock fetch）");
  {
    const calls = [];
    const handler = createDivinaDecisionHandler({
      url: "http://127.0.0.1:8080",
      fetchImpl: async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            answers: {
              candidate_11: { type: "noul", noul: 0.86 },
              candidate_12: { type: "noul", noul: 0.12 },
            },
          }),
        };
      },
      logger: { warn() {} },
    });
    const decisions = await handler("decision.evaluate", {
      query: "知识库检索怎么融合",
      evidence: [],
      candidates,
    });
    check("POST 到归一后的 /v1/systemone", calls[0]?.url === "http://127.0.0.1:8080/v1/systemone");
    check("请求体是 Jev wire format", calls[0]?.body?.model === "divina" && calls[0]?.body?.questions?.candidate_11?.type === "noul");
    check("返回两个候选决策", decisions.length === 2 && decisions[0].p === 0.86 && decisions[1].p === 0.12);
    check("只回调 decision.evaluate", (await expectThrowAsync(() => handler("other", {}))) instanceof Error);

    const failing = createDivinaDecisionHandler({
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => "busy" }),
      logger: { warn() {} },
    });
    const error = await expectThrowAsync(() =>
      failing("decision.evaluate", { query: "x", candidates: [{ candidate_id: 1, text: "y" }] }),
    );
    check("HTTP 错误带状态码", Boolean(error) && /503/.test(error.message), error?.message);
  }

  console.log("\n[5] feature flag");
  {
    const divina = resolveSagConfig({ sag: { provider: "divina", remote: false } });
    check("divina 不需要远程总开关", divina.provider === "divina" && divina.remote === false);
    check("divina 默认地址", divina.divinaUrl === "http://127.0.0.1:8080/v1/systemone", divina.divinaUrl);
    const uncal = resolveSagConfig({ sag: { provider: "divina-uncalibrated", remote: false } });
    check("divina-uncalibrated 是合法 provider", uncal.provider === "divina-uncalibrated");
    const host = resolveSagConfig({ sag: { provider: "host", remote: false } });
    check("host 仍需远程总开关", host.provider === "heuristic-uncalibrated", host.provider);
  }

  const binary = resolveSagdBinary({ env: {} });
  if (!binary) {
    skip("divina 校准门禁", "没有 resources/bin 下的 sagd（先 node scripts/build-sagd.mjs）");
    skip("divina-uncalibrated 可启用", "同上");
    skip("divina 回调走完检索", "同上");
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-divina-"));
    console.log("\n[6] 真 sagd：provider 闸门");
    const client = createSagdClient({ binary, db: path.join(tmp, "kb2.db"), logger: { warn() {} } });
    await client.start();
    let error = null;
    try {
      await client.request("configure", { strategy: "sag2-local", provider: "divina", allowRemote: true });
    } catch (e) {
      error = e;
    }
    check("divina 无校准产物 → no-calibration", error?.code === "no-calibration", error?.code || error?.message);
    const echo = await client.request("configure", {
      strategy: "sag2-local",
      provider: "divina-uncalibrated",
      allowRemote: true,
      calibrationPath: null,
    });
    check("divina-uncalibrated 可启用", echo?.provider === "divina-uncalibrated", echo?.provider);
    await client.close();

    console.log("\n[7] 端到端：Node 回调 → Divina 协议 → sagd 检索");
    const dir = fs.mkdtempSync(path.join(tmp, "e2e-"));
    const seen = [];
    const kb = createKnowledge({
      dir,
      embed: false,
      engine: "rust",
      logger: { warn() {} },
      sag: {
        strategy: "sag2-local",
        provider: "divina-uncalibrated",
        remote: false,
        divinaUrl: "http://127.0.0.1:8080/v1/systemone",
        // 小库 + 单意图默认会走单轮快路径（不调决策模型）；测试显式关掉 dynamicHops 以覆盖回调。
        budget: { deadlineMs: 5000, maxCandidatesPerHop: 12, dynamicHops: false },
      },
      decisionDivinaFetch: async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ url, body });
        const answers = {};
        for (const [qid, q] of Object.entries(body.questions || {})) {
          const text = String(q?.instructions || "");
          // 模拟一个会判断证据必要性的本地模型：含检索/RRF 的候选给高分。
          const score = /RRF|检索/.test(text) && !/野餐/.test(text) ? 0.93 : 0.06;
          answers[qid] = { type: "noul", noul: score };
        }
        return { ok: true, status: 200, json: async () => ({ model: "divina", answers }) };
      },
    });
    try {
      await kb.ingestText({ title: "检索设计", markdown: "# 检索\n\n知识库检索用 RRF 融合关键词与向量召回结果。\n" });
      await kb.ingestText({ title: "野餐", markdown: "# 野餐\n\n周末去公园野餐要带水和干粮。\n" });
      const res = await kb.search("知识库检索怎么融合");
      check("sagd 检索返回命中", res.engine === "rust" && res.hits.length > 0, `${res.hits.length} hits / ${res.degraded ?? "ok"}`);
      check("确实走了 Divina 回调", seen.length > 0 && seen[0].url === "http://127.0.0.1:8080/v1/systemone", `${seen.length} 次`);
      check("回调请求是 Jev noul 问题", seen[0]?.body?.questions && Object.values(seen[0].body.questions).every((q) => q.type === "noul"));
      check("sag 摘要标记 divina-uncalibrated", res.sag?.provider === "divina-uncalibrated", res.sag?.provider || JSON.stringify(res.sag));
      check("相关文档排在前面", /检索|RRF/.test(res.hits[0]?.text || ""), res.hits[0]?.heading || "");
    } finally {
      kb.close();
    }
  }

  console.log(`\n${failures ? `${failures} 项失败` : "全部通过"}${skipped ? `（${skipped} 项跳过）` : ""}`);
  process.exit(failures ? 1 : 0);
}

async function expectThrowAsync(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}

main().catch((error) => {
  console.error("自检失败：", error.message);
  process.exit(1);
});
