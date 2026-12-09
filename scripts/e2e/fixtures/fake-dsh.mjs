#!/usr/bin/env node
/**
 * Minimal ACP fake for E2E tests: no model, no network.
 * - first session/prompt emits a chunk and holds for FAKE_DSH_HOLD_MS
 * - `FAKE_DSH_CHUNKS=N`：改成流 N 个 chunk（间隔 FAKE_DSH_CHUNK_MS），量流式手感用
 * - later session/prompt calls act as steer and resolve immediately
 */
import fs from "node:fs";
import readline from "node:readline";

const HOLD = Number(process.env.FAKE_DSH_HOLD_MS || 2500);
/**
 * 流式压力模式：`FAKE_DSH_CHUNKS=N` 时连续吐 N 个 chunk（间隔 `FAKE_DSH_CHUNK_MS`），
 * 用来量「问答流式」的真实手感（rAF 间隔 / 长任务 / 每次 patch 的渲染代价）。
 * `FAKE_DSH_TOOLS=1` 再补一次 tool_call + tool_call_update，让工具卡也进流。
 */
const CHUNKS = Number(process.env.FAKE_DSH_CHUNKS || 0);
const CHUNK_MS = Number(process.env.FAKE_DSH_CHUNK_MS || 16);
const TOOLS = process.env.FAKE_DSH_TOOLS === "1";
const LOG = process.env.FAKE_DSH_LOG || "";
function log(line) { if (LOG) { try { fs.appendFileSync(LOG, `${Date.now()} ${line}\n`); } catch { /* ignore */ } } }
log(`start pid=${process.pid} hold=${HOLD} cwd=${process.cwd()} argv=${JSON.stringify(process.argv.slice(2))}`);
process.on("uncaughtException", (err) => { log(`uncaught pid=${process.pid} ${err?.stack || err}`); process.exit(1); });
process.on("unhandledRejection", (err) => { log(`rejection pid=${process.pid} ${err?.stack || err}`); });
process.on("exit", (code) => log(`exit pid=${process.pid} code=${code}`));
let sessionId = "fake-session";
let prompts = 0;

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}
function chunk(text) {
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) {
    if (msg.method === "session/cancel") process.exit(0);
    return;
  }
  switch (msg.method) {
    case "initialize":
      respond(msg.id, {
        protocolVersion: 1,
        agentInfo: { name: "fake-dsh", version: "0.0.0" },
        agentCapabilities: { mcpCapabilities: { http: false }, promptCapabilities: {}, sessionCapabilities: {} },
        authMethods: [],
      });
      break;
    case "session/new":
      sessionId = `fake-${Date.now()}`;
      respond(msg.id, { sessionId, configOptions: [] });
      break;
    case "session/set_config_option":
      respond(msg.id, null);
      break;
    case "session/prompt": {
      prompts += 1;
      const prompt = msg.params?.prompt?.map((p) => p.text || "").join(" ") || "";
      log(`prompt #${prompts} pid=${process.pid} text=${prompt.slice(0,40)}`);
      const steer = prompts > 1;
      if (CHUNKS > 0 && !steer) {
        // 流式压力：一条像真回答的文本，按 CHUNK_MS 一段段吐
        const body = `## 结论\n\n第 ${prompts} 轮的模拟回答，长度接近真实回复：\n\n\`\`\`ts\nexport function step(n: number) {\n  return n * 2;\n}\n\`\`\`\n\n- 要点一：流式推送只带变了的那一行\n- 要点二：渲染层按 id 就地替换\n\n`;
        if (TOOLS) {
          notify("session/update", { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "fake-tool-1", title: "bash", kind: "execute", status: "pending", rawInput: { command: "npm test" } } });
          setTimeout(() => notify("session/update", { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "fake-tool-1", status: "completed", content: [{ type: "text", text: "34/35 通过" }] } }), Math.min(CHUNK_MS * 4, 200));
        }
        const piece = Math.max(4, Math.ceil(body.length / CHUNKS));
        for (let i = 0; i < CHUNKS; i += 1) {
          const text = body.slice(i * piece, (i + 1) * piece) || "。";
          setTimeout(() => chunk(text), 50 + i * CHUNK_MS);
        }
        const doneAt = 50 + CHUNKS * CHUNK_MS + 100;
        setTimeout(() => { log(`respond stream #${prompts} pid=${process.pid} chunks=${CHUNKS}`); respond(msg.id, { stopReason: "end_turn" }); }, doneAt);
        break;
      }
      setTimeout(() => chunk(`${steer ? "steer" : "fake"}: ${prompt.slice(0, 120)}`), 50);
      if (steer) {
        log(`respond steer #${prompts} pid=${process.pid}`);
        respond(msg.id, { stopReason: "end_turn" });
      } else {
        setTimeout(() => { log(`respond first #${prompts} pid=${process.pid}`); respond(msg.id, { stopReason: "end_turn" }); }, HOLD);
      }
      break;
    }
    case "session/close":
      respond(msg.id, null);
      break;
    default:
      respond(msg.id, null);
  }
});
rl.on("close", () => { log(`stdin close pid=${process.pid}`); });
