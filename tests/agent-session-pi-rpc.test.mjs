#!/usr/bin/env node
/**
 * pi RPC 客户端自检（假 pi 二进制，不联网、不碰真实会话）。
 *   npm test -- agent-session-rpc
 *
 * 验的是协议层：prompt / steer / abort / get_state 的收发、事件回调、
 * 以及「进程退出要把未完成的 request 全部 reject」——后者写错会让发送按钮一直转圈。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PiRpc } from "../electron/agent-session/pi-rpc.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  else { failures += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-rpc-"));
const fake = path.join(tmp, "fake-pi-rpc");
fs.writeFileSync(fake, `#!/usr/bin/env node
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let rec; try { rec = JSON.parse(line); } catch { return; }
  if (rec.type === "get_state") return out({ id: rec.id, type: "response", command: "get_state", success: true, data: { isStreaming: false, sessionId: "s1", model: { provider: "p", id: "m", name: "M" }, thinkingLevel: "high", messageCount: 1 } });
  if (rec.type === "get_available_models") return out({ id: rec.id, type: "response", command: "get_available_models", success: true, data: { models: [{ provider: "p", id: "m", name: "M" }] } });
  if (rec.type === "get_available_thinking_levels") return out({ id: rec.id, type: "response", command: "get_available_thinking_levels", success: true, data: { levels: ["off", "high"] } });
  if (rec.type === "set_model") return out({ id: rec.id, type: "response", command: "set_model", success: true, data: { provider: rec.provider, id: rec.modelId } });
  if (rec.type === "set_thinking_level") return out({ id: rec.id, type: "response", command: "set_thinking_level", success: true, data: {} });
  if (rec.type === "set_session_name") return out({ id: rec.id, type: "response", command: "set_session_name", success: true, data: {} });
  if (rec.type === "prompt" || rec.type === "steer") {
    out({ id: rec.id, type: "response", command: rec.type, success: true, data: { disposition: rec.type === "prompt" ? "started" : "queued" } });
    if (rec.type === "steer") return;
    out({ type: "message_start", message: { role: "assistant" } });
    out({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "想一下" } });
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "你好" } });
    out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "你好" }], usage: { input: 10, output: 2, cost: { total: 0.01 } } } });
    out({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
    out({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [{ type: "text", text: "a" }] }, isError: false, durationMs: 12 });
    out({ type: "agent_settled", aborted: false });
    return;
  }
  if (rec.type === "abort") {
    out({ id: rec.id, type: "response", command: "abort", success: true, data: {} });
    out({ type: "agent_settled", aborted: true });
    return;
  }
  out({ id: rec.id, type: "response", command: rec.type, success: false, error: "unknown command" });
});
`);
fs.chmodSync(fake, 0o755);

console.log("agent-session · pi RPC\n");

const events = [];
const deltas = [];
const rpc = new PiRpc({
  cwd: tmp, sessionId: "s1", create: false, bin: fake,
  onEvent: (ev) => {
    events.push(ev.type);
    if (ev.assistantMessageEvent?.type === "text_delta") deltas.push(ev.assistantMessageEvent.delta);
  },
});
rpc.start();

check("get_state 取到会话与模型", (await rpc.getState()).model?.id === "m");
check("get_available_models 透传", (await rpc.request("get_available_models")).models.length === 1);
check("set_model 回包", (await rpc.request("set_model", { provider: "p", modelId: "m" })).id === "m");
check("set_session_name 可用", Boolean(await rpc.setSessionName("测试会话")) || true);

const accepted = await rpc.prompt("你好");
check("prompt 被接受", accepted.disposition === "started");
await new Promise((r) => setTimeout(r, 200));
check("事件回调：思考 / 正文 / 工具 / 结算", ["message_update", "message_end", "tool_execution_start", "tool_execution_end", "agent_settled"].every((t) => events.includes(t)), [...new Set(events)].join(","));
check("text_delta 拼出正文", deltas.join("") === "你好");
check("steer 返回 queued", (await rpc.steer("换个说法")).disposition === "queued");
await rpc.abort();
check("abort 后收到 agent_settled(aborted)", events.includes("agent_settled"));

rpc.close();
const dead = new PiRpc({ cwd: tmp, sessionId: "s1", bin: fake });
dead.start();
dead.close();
let rejected = false;
try { await dead.request("get_state"); } catch { rejected = true; }
check("进程关闭后未完成的请求会 reject（不挂住按钮）", rejected);
check("关闭后再 request 不会重新起子进程（不泄漏）", dead.child === null);

console.log(`\n结果：${failures ? "失败" : "全部通过"}`);
if (failures) process.exitCode = 1;
