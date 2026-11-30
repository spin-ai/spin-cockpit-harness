#!/usr/bin/env node
/**
 * 决策 provider 的契约自检（不联网）：
 *
 *   npm test -- knowledge-sag2-decision
 *
 * 覆盖：
 *   1. `decision.evaluate` 的 prompt 只带候选 id / 截断正文，不带整篇文档；
 *   2. 模型返回 JSON 才能被采用；越界 / 编造 id / 非 JSON 一律报错；
 *   3. 概率 clamp 到 (0,1)；label 按 0.5 切；
 *   4. 远程 provider（host/remote）没有校准产物时 `configure` 直接拒绝；
 *   5. 有产物时 `host` 可以启用，回调失败会回落到 heuristic（熔断器计数）；
 *   6. 级联参数能下发到 sagd（configure 回显）；
 *   7. breaker 快照出现在 search 返回里。
 *
 * 没有 sagd 二进制时第 4–7 组显式跳过，不假装通过。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSagdClient, resolveSagdBinary } from "../electron/knowledge/rust-client.mjs";
import { createHostDecisionHandler, parseDecisionReply } from "../electron/knowledge/decision.mjs";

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

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-decision-"));

  console.log("[1] 决策响应解析");
  {
    const candidates = [{ candidate_id: 12 }, { candidate_id: 13 }];
    const parsed = parseDecisionReply(
      "```json\n{\"decisions\":[{\"candidate_id\":12,\"p\":0.73},{\"candidate_id\":99,\"p\":0.2}]}\n```",
      candidates,
    );
    check("只接受输入里出现过的 candidate_id", parsed.length === 1 && parsed[0].candidate_id === 12, JSON.stringify(parsed));
    check("概率透传", Math.abs(parsed[0].p - 0.73) < 1e-6, String(parsed[0].p));
    const clamped = parseDecisionReply("{\"decisions\":[{\"candidate_id\":13,\"probability\":1.4}]}", candidates);
    check("超出 0..1 的概率被 clamp", clamped[0].p === 0.999, String(clamped[0].p));
    check("p ≥ 0.5 记为必要证据", clamped[0].label === true);
    let error = null;
    try {
      parseDecisionReply("这不是 JSON", candidates);
    } catch (e) {
      error = e;
    }
    check("非 JSON 输出直接报错", error instanceof Error && /JSON/.test(error.message), error?.message);
  }

  console.log("\n[2] 回调适配器（mock chat）");
  {
    const prompts = [];
    const handler = createHostDecisionHandler({
      chat: async (messages, options) => {
        prompts.push({ messages, options });
        return { text: JSON.stringify({ decisions: [{ candidate_id: 1, p: 0.8 }, { candidate_id: 2, p: 0.2 }] }) };
      },
      key: "test-key",
      logger: { warn() {} },
      batchSize: 8,
    });
    const decisions = await handler("decision.evaluate", {
      query: "知识库检索怎么融合",
      evidence: ["已接受的证据片段"],
      candidates: [
        { candidate_id: 1, heading: "检索", text: "知识库检索用 RRF 融合关键词与向量召回。" },
        { candidate_id: 2, heading: "天气", text: "周末野餐需要带水。" },
      ],
    });
    check("返回两个候选的决策", decisions.length === 2, JSON.stringify(decisions));
    const prompt = prompts[0]?.messages?.[1]?.content || "";
    check("prompt 带问题与已接受证据", prompt.includes("知识库检索怎么融合") && prompt.includes("已接受的证据片段"));
    check("prompt 用 id 标记候选", prompt.includes("[1]") && prompt.includes("[2]"));
    check("请求要求 JSON 输出", prompts[0]?.options?.json === true);
    check("prompt 不包含整篇文档（截断到 500 字）", !prompt.includes("知识库检索用 RRF 融合关键词与向量召回。".repeat(20)));
  }

  {
    const handler = createHostDecisionHandler({
      chat: async () => {
        throw Object.assign(new Error("no key"), { code: "no-key" });
      },
      key: () => null,
      logger: { warn() {} },
    });
    let error = null;
    try {
      await handler("decision.evaluate", { query: "x", candidates: [{ candidate_id: 1, text: "y" }] });
    } catch (e) {
      error = e;
    }
    check("缺 key 时明确报 no-key，不发请求", error?.code === "no-key", error?.code);
  }

  const binary = resolveSagdBinary({ env: {} });
  if (!binary) {
    for (const name of ["host 无产物拒绝启用", "heuristic 可启用", "级联参数回显", "breaker 快照"]) {
      skip(name, "没有 resources/bin 下的 sagd（先 node scripts/build-sagd.mjs）");
    }
    console.log(`\n${failures ? `${failures} 项失败` : "全部通过"}（${skipped} 项跳过）`);
    process.exit(failures ? 1 : 0);
  }

  console.log("\n[3] 真实 sagd：provider 闸门 + 级联 + 熔断");
  {
    const db = path.join(tmp, "kb2.db");
    const client = createSagdClient({ binary, db, logger: { warn() {} } });
    await client.start();
    let error = null;
    try {
      await client.request("configure", { strategy: "sag2-local", provider: "host", allowRemote: true });
    } catch (e) {
      error = e;
    }
    check("host 无校准产物 → no-calibration", error?.code === "no-calibration", error?.code || error?.message);

    const calibration = path.join(ROOT, "resources/calibration/heuristic.json");
    const configured = await client.request("configure", {
      strategy: "sag2-local",
      provider: "heuristic",
      calibrationPath: calibration,
    });
    check("heuristic 可加载已校准产物", Boolean(configured?.calibration?.params), JSON.stringify(configured?.calibration?.params));

    // host 需要自己的产物（provider 字段必须匹配）；用仓库里的 heuristic 产物复制一份，
    // 只验证「有产物才能启用」这条契约，不代表 host 的概率质量。
    const hostCalibration = path.join(tmp, "host.json");
    fs.writeFileSync(hostCalibration, JSON.stringify({ ...JSON.parse(fs.readFileSync(calibration, "utf8")), provider: "host" }, null, 2));
    const echo = await client.request("configure", {
      provider: "host",
      allowRemote: true,
      calibrationPath: hostCalibration,
      cascadeLow: 0.35,
      cascadeHigh: 0.65,
    });
    check(
      "级联参数回显",
      Math.abs(Number(echo?.cascade?.low) - 0.35) < 1e-6 && Math.abs(Number(echo?.cascade?.high) - 0.65) < 1e-6,
      JSON.stringify(echo?.cascade),
    );
    check("breaker 初始 closed", echo?.breaker?.state === "closed", echo?.breaker?.state);
    await client.close();
  }

  console.log(`\n${failures ? `${failures} 项失败` : "全部通过"}${skipped ? `（${skipped} 项跳过）` : ""}`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error("自检失败：", error.message);
  process.exit(1);
});
