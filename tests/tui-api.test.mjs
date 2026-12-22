#!/usr/bin/env node
/** TUI core API：Unix socket 上的 health / snapshot / 白名单 action。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createTuiApiServer, tuiSocketPath } from "../electron/tui-api.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✓ ${name}`); }
  catch (err) { console.error(`✗ ${name}\n  ${String(err?.message || err)}`); process.exitCode = 1; }
};
const req = (socketPath, method, urlPath, body) => new Promise((resolve, reject) => {
  const payload = body == null ? null : JSON.stringify(body);
  const r = http.request({ socketPath, path: urlPath, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} }, (res) => {
    let raw = "";
    res.on("data", (c) => { raw += c; });
    res.on("end", () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }));
  });
  r.on("error", reject);
  if (payload) r.write(payload);
  r.end();
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tui-api-"));
const socketPath = path.join(tmp, "core.sock");
const calls = [];
const actions = {
  stop: ({ runId }) => { calls.push(["stop", runId]); return { ok: true }; },
  run: ({ id }) => { calls.push(["run", id]); },
  approval: ({ id, allow }) => { calls.push(["approval", id, allow]); return { ok: true }; },
  createTodo: ({ title }) => { calls.push(["createTodo", title]); return { id: "t1", title }; },
  send: async ({ text }) => { calls.push(["send", text]); return { mode: "chat" }; },
  botChat: async ({ botId, text }) => { calls.push(["botChat", botId, text]); return { decision: "replied", reply: "好的" }; },
  imFeishuSetup: async ({ text }) => { calls.push(["imFeishuSetup", text]); return { ok: true, botName: "飞书助手", created: true }; },
  confirm: ({ id }) => { calls.push(["confirm", id]); return { ok: true }; },
  unconfirm: ({ id }) => { calls.push(["unconfirm", id]); return { ok: true }; },
  cancelTodo: ({ id }) => { calls.push(["cancelTodo", id]); return { ok: true }; },
  removeTodo: ({ id }) => { calls.push(["removeTodo", id]); return { ok: true }; },
  undoRemoveTodo: () => { calls.push(["undoRemoveTodo"]); return { ok: true }; },
  assign: ({ id, agentId }) => { calls.push(["assign", id, agentId]); return { ok: true }; },
  switchProject: ({ id }) => { calls.push(["switchProject", id]); return { id }; },
  botSave: async ({ id, name }) => { calls.push(["botSave", id, name]); return { id: id || "b-new", name }; },
  botStatus: ({ id, status }) => { calls.push(["botStatus", id, status]); return { ok: true }; },
  botTick: async ({ botId }) => { calls.push(["botTick", botId]); return []; },
};
const api = createTuiApiServer({
  socketPath,
  snapshot: () => ({ time: 123, todos: [{ id: "t1", title: "测试" }], approvals: [] }),
  actions,
  openUrl: async (url) => { calls.push(["openUrl", url]); return { ok: true, url }; },
  openPath: async (p) => { calls.push(["openPath", p]); return { ok: true, path: p }; },
  copyText: async (text) => { calls.push(["copyText", text]); return { ok: true, chars: text.length }; },
  readPreview: async (target) => { calls.push(["preview", target]); return { kind: "url", title: "Example", target, content: "文字" }; },
  log: { info() {} },
});

await test("health / snapshot 走 Unix socket", async () => {
  await api.start();
  const h = await req(socketPath, "GET", "/health");
  assert.equal(h.status, 200);
  assert.equal(h.body.ok, true);
  const s = await req(socketPath, "GET", "/snapshot");
  assert.equal(s.body.ok, true);
  assert.equal(s.body.time, 123);
  assert.equal(s.body.todos[0].title, "测试");
});

await test("action 白名单转发到 actions；未知动作 400", async () => {
  const r = await req(socketPath, "POST", "/action", { type: "stop", payload: { runId: "r1" } });
  assert.equal(r.status, 200);
  assert.deepEqual(calls.at(-1), ["stop", "r1"]);
  await req(socketPath, "POST", "/action", { type: "approval", payload: { id: "a1", allow: true } });
  assert.deepEqual(calls.at(-1), ["approval", "a1", true]);
  await req(socketPath, "POST", "/action", { type: "botChat", payload: { botId: "b1", text: "在吗" } });
  assert.deepEqual(calls.at(-1), ["botChat", "b1", "在吗"]);
  await req(socketPath, "POST", "/action", { type: "imFeishuSetup", payload: { text: "cli_x secret" } });
  assert.deepEqual(calls.at(-1), ["imFeishuSetup", "cli_x secret"]);
  await req(socketPath, "POST", "/action", { type: "switchProject", payload: { id: "p2" } });
  assert.deepEqual(calls.at(-1), ["switchProject", "p2"]);
  await req(socketPath, "POST", "/action", { type: "confirm", payload: { id: "t1" } });
  assert.deepEqual(calls.at(-1), ["confirm", "t1"]);
  await req(socketPath, "POST", "/action", { type: "assign", payload: { id: "t1", agentId: "a1" } });
  assert.deepEqual(calls.at(-1), ["assign", "t1", "a1"]);
  await req(socketPath, "POST", "/action", { type: "cancelTodo", payload: { id: "t2" } });
  assert.deepEqual(calls.at(-1), ["cancelTodo", "t2"]);
  await req(socketPath, "POST", "/action", { type: "botStatus", payload: { id: "b1", status: "paused" } });
  assert.deepEqual(calls.at(-1), ["botStatus", "b1", "paused"]);
  const open = await req(socketPath, "POST", "/action", { type: "openUrl", payload: { url: "https://example.com" } });
  assert.equal(open.status, 200);
  assert.deepEqual(calls.at(-1), ["openUrl", "https://example.com"]);
  await req(socketPath, "POST", "/action", { type: "openPath", payload: { path: "/tmp/a.txt" } });
  assert.deepEqual(calls.at(-1), ["openPath", "/tmp/a.txt"]);
  await req(socketPath, "POST", "/action", { type: "copyText", payload: { text: "复制我" } });
  assert.deepEqual(calls.at(-1), ["copyText", "复制我"]);
  const preview = await req(socketPath, "POST", "/action", { type: "preview", payload: { target: "https://example.com" } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.result.content, "文字");
  assert.deepEqual(calls.at(-1), ["preview", "https://example.com"]);
  const bad = await req(socketPath, "POST", "/action", { type: "rm -rf", payload: {} });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /未知动作/);
});

await test("action 抛错返回 500 且带原因", async () => {
  actions.stop = () => { throw new Error("run not found"); };
  const r = await req(socketPath, "POST", "/action", { type: "stop", payload: { runId: "missing" } });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /run not found/);
});

await test("tuiSocketPath 支持 env 覆盖；stop 清理 socket", async () => {
  assert.equal(tuiSocketPath({ COCKPIT_HARNESS_SOCKET: "/tmp/x.sock" }, "darwin"), "/tmp/x.sock");
  assert.match(tuiSocketPath({ COCKPIT_HARNESS_HOME: "/tmp/h" }, "darwin"), /\/tmp\/h\/core\.sock$/);
  api.stop();
  assert.equal(fs.existsSync(socketPath), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

console.log(`\nTUI API: ${passed} 项 · ${process.exitCode ? "failed" : "passed"}`);
