#!/usr/bin/env node
/**
 * pi 会话接管的自检（纯后端，不联网、不读用户真实会话）。
 *   npm test -- agent-session-pi
 *
 * 覆盖三件事：目录编码 / 会话发现与历史解析 / 一轮续写的 JSONL 解析（用假的 pi 二进制）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { piSessionDir, listPiSessions, readPiMessages } from "../electron/agent-session/pi-sessions.mjs";
import { runPiTurn, toolCallsOf, toolResultOf } from "../electron/agent-session/pi-turn.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  else { failures += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

console.log("agent-session · pi 接管\n");

// ── 1. 目录编码（pi 的 sessions 目录按 cwd 命名）──────────────────────────
{
  const realTmp = fs.existsSync("/tmp") ? fs.realpathSync("/tmp") : "/tmp";
  const dir = piSessionDir("/tmp", "/agent");
  check("cwd → sessions 目录（软链先解到 realpath）", dir.endsWith(path.join("sessions", `--${realTmp.slice(1).replace(/[/\\]/g, "-")}--`)), dir);
  const nested = piSessionDir("/Users/spin/a.b/c", "/agent");
  check("内部斜杠换 -，点保留", nested.endsWith(path.join("sessions", "--Users-spin-a.b-c--")), nested);
}

// ── 2. 会话发现与历史解析 ────────────────────────────────────────────────
{
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agent-"));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-proj-"));
  const dir = piSessionDir(cwd, agentDir);
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, id, messages) => {
    const lines = [JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd })];
    for (const m of messages) lines.push(JSON.stringify({ type: "message", id: `m${lines.length}`, parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: m }));
    fs.writeFileSync(path.join(dir, name), `${lines.join("\n")}\n`);
  };
  write("2026-01-01T00-00-00-000Z_old.jsonl", "old", [
    { role: "system", content: "sys" },
    { role: "user", content: [{ type: "text", text: "旧会话第一句" }] },
    { role: "assistant", content: [{ type: "text", text: "旧回答" }] },
  ]);
  write("2026-02-01T00-00-00-000Z_new.jsonl", "new", [
    { role: "user", content: "新会话第一句" },
    { role: "assistant", content: "新回答" },
  ]);
  const list = listPiSessions(cwd, { agentDir });
  check("列出会话：最新在前", list[0]?.id === "new" && list[1]?.id === "old", list.map((s) => s.id).join(","));
  check("标题取第一条用户消息", list[0]?.title === "新会话第一句", list[0]?.title);
  const history = readPiMessages(list[1].file, { limit: 10 });
  check("历史只留 user / assistant 正文", history.length === 2 && history[0].role === "user" && history[1].text === "旧回答", history.map((m) => m.role).join(","));
  check("空目录不炸", listPiSessions("/tmp/definitely-missing", { agentDir }).length === 0);
}

// ── 3. 一轮续写：JSONL 解析（假 pi）───────────────────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-fake-"));
  const fake = path.join(tmp, "fake-pi");
  fs.writeFileSync(fake, `#!/usr/bin/env node
const args = process.argv.slice(2);
const prompt = args[args.length - 1];
if (prompt === "__fail__") { console.error("boom: no session"); process.exit(2); }
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "session", version: 3, id: "s1", timestamp: new Date().toISOString(), cwd: process.cwd() });
out({ type: "turn_start" });
out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "收到：" } });
out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: prompt } });
out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "收到：" + prompt }, { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } }] } });
out({ type: "message_end", message: { role: "toolResult", toolCallId: "call-1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: false } });
out({ type: "agent_settled", aborted: false });
`);
  fs.chmodSync(fake, 0o755);
  let streamed = "";
  const ok = await runPiTurn({ cwd: tmp, sessionId: "s1", text: "你好", bin: fake, timeoutMs: 10000, onDelta: (d) => { streamed += d; } });
  check("解析 assistant 消息与最终文本", ok.ok && ok.assistantText === "收到：你好" && ok.messages.length === 2, ok.assistantText || ok.error);
  check("text_delta 流式回调拼接等于全文", streamed === "收到：你好", streamed);
  const assistant = ok.messages.find((m) => m.role === "assistant");
  const calls = toolCallsOf(assistant);
  check("工具调用可从 assistant 消息提取", calls.length === 1 && calls[0].name === "bash" && calls[0].args.command === "ls");
  const result = toolResultOf(ok.messages.find((m) => m.role === "toolResult"));
  check("工具结果（toolResult）能提取输出与状态", result?.id === "call-1" && result.text === "a.txt" && result.isError === false);
  const bad = await runPiTurn({ cwd: tmp, sessionId: "s1", text: "__fail__", bin: fake, timeoutMs: 10000 });
  check("非 0 退出给错误原因", bad.ok === false && /boom|退出/.test(String(bad.error)), String(bad.error).slice(0, 60));
}

console.log(`\n结果：${failures ? "失败" : "全部通过"}`);
if (failures) process.exitCode = 1;
