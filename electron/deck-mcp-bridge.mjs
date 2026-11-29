#!/usr/bin/env node
/** MCP stdio bridge for the DeckCraft native CLI plugin. */
import process from "node:process";

const endpoint = process.env.COCKPIT_DECK_URL || "";
const token = process.env.COCKPIT_DECK_TOKEN || "";
const tools = [
  { name: "deck_open", description: "打开项目内一份 .pptx（相对路径；省略则打开插件样本 deck）。返回第 1 页预览与形状。", inputSchema: { type: "object", properties: { rel: { type: "string" }, index: { type: "number" } } } },
  { name: "deck_inspect", description: "读取当前页的形状（id / box / text / kind）与备注。", inputSchema: { type: "object", properties: { index: { type: "number" } } } },
  { name: "deck_page", description: "翻到第 N 页（0-based），返回该页预览。", inputSchema: { type: "object", properties: { index: { type: "number" } }, required: ["index"] } },
  { name: "deck_set_text", description: "把某个形状的文字整体替换（保留第一个 run 的格式），并写回 deck（保留 .bak）。", inputSchema: { type: "object", properties: { id: { type: "number" }, text: { type: "string" } }, required: ["id", "text"] } },
  { name: "deck_replace", description: "在整个 deck 里把一段文字替换成另一段，并写回（保留 .bak）。", inputSchema: { type: "object", properties: { text: { type: "string" }, with: { type: "string" } }, required: ["text", "with"] } },
  { name: "deck_save", description: "确认当前 deck 的路径；改字命令本身会写回。", inputSchema: { type: "object", properties: {} } },
];
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const at = buffer.indexOf("\n");
    if (at < 0) break;
    const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
    if (line) void handle(line);
  }
});
process.stdin.on("end", () => process.exit(0));
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
async function call(name, args) {
  const res = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ name, arguments: args || {} }), signal: AbortSignal.timeout(180000) });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.result;
}
async function handle(line) {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") { write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "cockpit-deck", version: "1.0.0" } } }); return; }
  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") return;
  if (msg.method === "ping") { write({ jsonrpc: "2.0", id: msg.id, result: {} }); return; }
  if (msg.method === "tools/list") { write({ jsonrpc: "2.0", id: msg.id, result: { tools } }); return; }
  if (msg.method === "tools/call") {
    try {
      const result = await call(msg.params?.name, msg.params?.arguments || {});
      const content = [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }];
      if (result && result.png) content.push({ type: "image", data: result.png, mimeType: "image/png" });
      write({ jsonrpc: "2.0", id: msg.id, result: { content } });
    } catch (err) {
      write({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `deck 工具失败：${String(err?.message || err)}` }], isError: true } });
    }
    return;
  }
  if (msg.id !== undefined) write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported method: ${msg.method}` } });
}
