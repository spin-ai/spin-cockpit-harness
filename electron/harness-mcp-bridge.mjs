#!/usr/bin/env node
/**
 * Cockpit Harness MCP bridge（给 ACP agent 用）：把 whoami / note / report 暴露成 MCP tools。
 * 真正的权限与归属在主进程；这里只转发 HTTP，token 由主进程按 run 下发。
 */
import process from "node:process";

import { agentMcpTools, agentCommandForMcpTool } from "./agent-commands.mjs";

const endpoint = process.env.COCKPIT_AGENT_URL || "";
const token = process.env.COCKPIT_AGENT_TOKEN || "";
const tools = agentMcpTools();

async function call(name, args = {}) {
  const command = agentCommandForMcpTool(name);
  if (!command) throw new Error(`不认识工具：${name}`);
  const body = { command, text: String(args.text || "") };
  if (args.to !== undefined) body.to = String(args.to || "");
  if (args.limit !== undefined) body.limit = String(args.limit || "");
  if (command === "meeting_import") {
    body.mode = ["new", "merge", "replace"].includes(String(args.mode)) ? String(args.mode) : "new";
    body.title = String(args.title || "");
  }
  const res = await fetch(`${endpoint}/call`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const at = buffer.indexOf("\n");
    if (at < 0) break;
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (line) void handle(line);
  }
});
process.stdin.on("end", () => process.exit(0));

function write(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }
async function handle(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") {
    write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "cockpit-harness", version: "1.0.0" } } });
    return;
  }
  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") return;
  if (msg.method === "ping") { write({ jsonrpc: "2.0", id: msg.id, result: {} }); return; }
  if (msg.method === "tools/list") { write({ jsonrpc: "2.0", id: msg.id, result: { tools } }); return; }
  if (msg.method === "tools/call") {
    try {
      const result = await call(msg.params?.name, msg.params?.arguments || {});
      write({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
    } catch (err) {
      write({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `harness 工具失败：${String(err?.message || err)}` }], isError: true } });
    }
    return;
  }
  if (msg.id !== undefined) write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported method: ${msg.method}` } });
}
