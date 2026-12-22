#!/usr/bin/env node
/** pi-rpc 历史消息顺序修复：思考 / 工具在前，正文在后；空占位不残留。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../electron/db.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-pi-order-"));
try {
  const db = await openDb(dir);
  db.state.threads.push({ id: "th-pi", todoId: null, title: "pi", projectId: null, project: "", agentId: null, createdAt: 1, updatedAt: 1, model: "", modelName: "", effort: "", kind: "chat" });
  db.state.runs.push({ id: "r-pi", threadId: "th-pi", todoId: null, agentId: null, status: "completed", trigger: "chat", startedAt: 2, endedAt: 9, cost: 0, tokens: null, error: null, cwd: "", branch: null, hostId: null, createdAt: 2, kind: "worker", runtime: "pi-rpc" });
  const push = (id, role, kind, content, at) => db.state.messages.push({ id, threadId: "th-pi", todoId: null, runId: "r-pi", role, kind, content, injected: false, createdAt: at, delivery: null, context: null, meta: null });
  push("m-user", "user", "text", "test", 2);
  push("m-placeholder", "agent", "text", "收到，测试正常。", 3);
  push("m-thought", "agent", "thought", "想一下", 4);
  push("m-empty", "agent", "text", "", 5);
  push("m-tool", "tool", "tool", "ok", 6);
  db.state.piOrderRepaired = false; // 模拟旧库尚未跑过修复
  db.flush();
  db.close();

  const again = await openDb(dir);
  const msgs = again.state.messages.filter((m) => m.threadId === "th-pi");
  assert.deepEqual(msgs.map((m) => m.id), ["m-user", "m-thought", "m-placeholder", "m-tool"], "应按出现顺序：思考 → 正文 → 工具，且空占位被清掉");
  const text = msgs.find((m) => m.id === "m-placeholder");
  const thought = msgs.find((m) => m.id === "m-thought");
  assert.ok(text.createdAt > thought.createdAt, "正文 createdAt 应晚于思考，保证按时间排序的视图（TUI）也一致");
  assert.equal(again.state.piOrderRepaired, true);
  again.close();
  console.log("pi-order: passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
