#!/usr/bin/env node
/** pi 会话编辑重发 fork：复制目标用户消息之前的前缀到新文件，原文件不动。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forkPiSessionBefore, piSessionDir } from "../electron/agent-session/pi-sessions.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-fork-"));
const cwd = path.join(tmp, "project");
const agentDir = path.join(tmp, "agent");
fs.mkdirSync(cwd, { recursive: true });
const dir = piSessionDir(cwd, agentDir);
fs.mkdirSync(dir, { recursive: true });
const oldId = "11111111-1111-1111-1111-111111111111";
const oldFile = path.join(dir, `2026-12-22T10-00-00-000Z_${oldId}.jsonl`);
const lines = [
  { type: "session", version: 3, id: oldId, timestamp: "2026-12-22T10:00:00.000Z", cwd },
  { type: "model_change", id: "a1", parentId: null, timestamp: "2026-12-22T10:00:00.100Z", provider: "p", modelId: "m" },
  { type: "message", id: "u1", parentId: "a1", timestamp: "2026-12-22T10:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "第一问" }], timestamp: 1000 } },
  { type: "message", id: "as1", parentId: "u1", timestamp: "2026-12-22T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "第一答" }], timestamp: 2000 } },
  { type: "message", id: "u2", parentId: "as1", timestamp: "2026-12-22T10:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "第二问" }], timestamp: 3000 } },
  { type: "message", id: "as2", parentId: "u2", timestamp: "2026-12-22T10:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "第二答" }], timestamp: 4000 } },
];
fs.writeFileSync(oldFile, lines.map((x) => JSON.stringify(x)).join("\n") + "\n");
const before = fs.readFileSync(oldFile, "utf8");

const fork = forkPiSessionBefore({ cwd, id: oldId, beforeText: "第二问", at: 3000, agentDir });
assert.ok(fs.existsSync(fork.file), "应创建 fork 文件");
assert.notEqual(fork.id, oldId);
const rows = fs.readFileSync(fork.file, "utf8").trim().split("\n").map((x) => JSON.parse(x));
assert.equal(rows[0].type, "session");
assert.equal(rows[0].id, fork.id, "新会话头 id 应为新 id");
assert.ok(rows.some((x) => x.id === "u1") && rows.some((x) => x.id === "as1"), "应保留目标用户消息之前的历史");
assert.ok(!rows.some((x) => x.id === "u2" || x.id === "as2"), "目标用户消息及之后的旧分支应剔除");
assert.equal(fs.readFileSync(oldFile, "utf8"), before, "原会话文件不能被修改");

const forkFirst = forkPiSessionBefore({ cwd, id: oldId, beforeText: "第一问", at: 1000, agentDir });
const firstRows = fs.readFileSync(forkFirst.file, "utf8").trim().split("\n").map((x) => JSON.parse(x));
assert.ok(!firstRows.some((x) => x.id === "u1"), "编辑第一问时应保留系统/模型变更，剔除之后的全部对话");
assert.ok(firstRows.some((x) => x.id === "a1"), "模型设置应保留");

assert.throws(() => forkPiSessionBefore({ cwd, id: oldId, beforeText: "不存在", at: 0, agentDir }), /找不到这条用户消息/);
fs.rmSync(tmp, { recursive: true, force: true });
console.log("pi-fork: passed");
