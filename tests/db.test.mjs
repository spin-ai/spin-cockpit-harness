/**
 * harness.db 往返自检：node:sqlite + WAL。
 *
 *   npm run db:selftest
 *
 * 覆盖：
 *  1. 写入 → flush → 重新打开，数据与原状态一致
 *  2. undefined / boolean 参数归一化（老状态里常见，node:sqlite 会直接拒收）
 *  3. WAL 文件存在；close() 后合并回主库，单文件即可备份
 *  4. 空库首次打开、二次打开都可用（迁移幂等）
 *  5. onTranscript 钩子：新增 / 改写消息、新增事件都会同步给 L1 索引
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import initSqlJs from "sql.js";
import { openDb, SCHEMA } from "../electron/db.mjs";

const results = [];
const ok = (name, detail) => { results.push({ name, detail, ok: true }); console.log(`✓ ${name} · ${detail}`); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-db-selftest-"));
try {
  // ── 0. 兼容旧库：sql.js 写出来的文件必须能直接打开 ────────────────
  //     这是真实升级路径：老用户的 harness.db 就是 sql.js 的 export() 产物。
  const SQL = await initSqlJs({ locateFile: (f) => path.join(process.cwd(), "node_modules/sql.js/dist", f) });
  const legacy = new SQL.Database();
  legacy.run(SCHEMA);
  const columns = SCHEMA.match(/CREATE TABLE IF NOT EXISTS todos \(([^)]*)\)/)[1]
    .split(",").map((c) => c.trim().split(/\s+/)[0]).join(",");
  legacy.run(
    // 列数跟着 SCHEMA 走，别写死：todos 加过 mission_state / bot_id，写死会静默错位
    `INSERT INTO todos (${columns}) VALUES (${columns.split(",").map(() => "?").join(",")})`,
    ["t-old", "#0", "旧库里的任务", "", "[]", "done", null, "P2", "", null, "[]", "[]", "[]", 0, 0, dir, 11, 12, 0, null, "task", null, null],
  );
  legacy.run("INSERT INTO meta VALUES ('seq', '150')");
  fs.writeFileSync(path.join(dir, "harness.db"), Buffer.from(legacy.export()));
  legacy.close();
  ok("旧库文件", "sql.js export 产物已就位");

  // ── 1. 首次打开 + 写入 ────────────────────────────────────────────
  const db = await openDb(dir);
  assert.equal(db.state.todos.length, 1, "应能读出旧库里的任务");
  assert.equal(db.state.todos[0].title, "旧库里的任务");
  assert.ok(db.state.seq >= 150, "seq 应至少是旧库里的值（thread 迁移会继续递增）");
  assert.equal(db.state.settings.appearanceStyle, "harness", "旧库缺新设置时回落默认 RAIL");
  ok("旧库升级", "旧 todos / meta 直接可读，无需手工迁移");
  const file = db.file;
  assert.ok(fs.existsSync(file), "首次打开应创建 harness.db");
  ok("首次打开", path.basename(file));

  db.state.projects.push({
    id: "p1", name: "demo", path: dir, desc: "", color: "slate", status: "in_progress",
    createdAt: 1, lastOpenedAt: 2, alias: "",
  });
  db.state.requirements.push({
    id: "rq1", projectId: "p1", key: "DEMO-IR-01", level: "ir", parentId: null,
    title: "需求往返", body: "正文", status: "draft", priority: "P1", owner: "张", source: "客户",
    requester: "李", scope: "只读", outOfScope: "不改存储", impact: "", role: "", value: "",
    acceptance: [{ text: "可判定", done: false }], tags: ["req"], createdAt: 30, updatedAt: 31,
  });
  db.state.requirements.push({
    id: "rq2", projectId: "p1", key: "DEMO-IR-02", level: "ir", parentId: null,
    title: "第二条需求", body: "", status: "draft", priority: "P2", owner: "", source: "", requester: "",
    scope: "", outOfScope: "", impact: "", role: "", value: "", acceptance: [], tags: [], createdAt: 32, updatedAt: 33,
  });
  db.state.requirementLinks.push({ id: "rl1", fromId: "rq1", toId: "rq2", kind: "conflicts", createdAt: 34 });
  db.state.todos.push({
    id: "t1", key: "#1", title: "往返", desc: "", acceptance: ["a"], status: "queued",
    agentId: null, priority: "P1", due: "", parentId: null, tags: ["x"], subtasks: [],
    blockedBy: [], missingWriteback: false, lastRunFailed: false, cwd: dir, projectId: "p1",
    kind: "task", missionState: null, createdAt: 3, updatedAt: 4, permission: "full-access",
  });
  db.state.threads.push({ id: "th1", todoId: "t1", title: "往返", projectId: "p1", project: "", agentId: null, createdAt: 5, updatedAt: 6, model: "", modelName: "", effort: "", kind: "chat" });
  db.state.messages.push({
    id: "m1", threadId: "th1", todoId: "t1", runId: null, role: "user", kind: "text",
    content: "hello", injected: false, createdAt: 7, delivery: null, context: { a: 1 },
  });
  // 一次运行的可读产出：只存在内存里的话，重启后「这次跑出了什么」就没了
  db.state.runs.push({
    id: "r1", todoId: "t1", agentId: "a1", status: "failed", trigger: "assign",
    startedAt: 10, endedAt: 20, cost: 0, tokens: null, error: "boom", cwd: "", branch: null,
    hostId: null, createdAt: 10, kind: "worker",
    result: "TypeError: x is not a function", resultSource: "error", resultTruncated: true, resultAt: 20,
  });
  // undefined / boolean：不能把整批写坏
  db.state.events.push({ id: "e1", ts: 8, type: "test", text: undefined });
  db.state.pluginKv.push({ pluginId: "ai.cockpit.notes", key: "k", value: { nested: true }, updatedAt: 9 });
  db.state.settings = { ...db.state.settings, theme: "dark", appearanceStyle: "orca" };
  db.state.seq = 200;

  db.flush();
  assert.ok(fs.existsSync(`${file}-wal`) || fs.statSync(file).size > 0, "flush 后应有落盘结果");
  ok("写入 + flush", `${(fs.statSync(file).size / 1024).toFixed(0)} KB`);

  // ── 2. 重新打开校验 ──────────────────────────────────────────────
  db.close();
  const again = await openDb(dir);
  assert.equal(again.state.todos.length, 2, "旧库 1 条 + 新增 1 条");
  const roundTrip = again.state.todos.find((t) => t.id === "t1");
  assert.ok(roundTrip, "新增的 t1 应该落盘");
  assert.equal(roundTrip.missionState, null);
  assert.equal(roundTrip.permission, "full-access", "todos.permission 要能往返（审批档不能重启就丢）");
  assert.deepEqual(roundTrip.tags, ["x"]);
  assert.equal(again.state.messages[0].content, "hello");
  assert.deepEqual(again.state.messages[0].context, { a: 1 });
  assert.equal(again.state.events[0].type, "test");
  assert.equal(again.state.events[0].text, null, "undefined 应归一化成 null，而不是让整批写入失败");
  const runRt = again.state.runs.find((r) => r.id === "r1");
  assert.equal(runRt?.result, "TypeError: x is not a function", "runs.result 要能往返（重启后还能看这次跑出了什么）");
  assert.equal(runRt?.resultSource, "error", "runs.result_source 要能往返（来源不能丢）");
  assert.equal(runRt?.resultTruncated, true, "runs.result_truncated 要能往返");
  assert.equal(runRt?.resultAt, 20, "runs.result_at 要能往返");
  const reqRt = again.state.requirements.find((r) => r.id === "rq1");
  assert.ok(reqRt, "requirements 应该往返");
  assert.equal(reqRt.title, "需求往返");
  assert.equal(reqRt.outOfScope, "不改存储");
  assert.deepEqual(reqRt.acceptance, [{ text: "可判定", done: false }]);
  assert.deepEqual(reqRt.tags, ["req"]);
  const linkRt = again.state.requirementLinks.find((l) => l.id === "rl1");
  assert.ok(linkRt, "requirement_links 应该往返");
  assert.equal(linkRt.kind, "conflicts");
  assert.deepEqual(again.state.pluginKv[0].value, { nested: true });
  assert.equal(again.state.settings.theme, "dark");
  assert.equal(again.state.settings.appearanceStyle, "orca");
  assert.equal(again.state.seq, 200);
  ok("重新打开", "todos / messages / events / plugin_kv / settings / seq 全部一致");

  // ── 3. addMessage / 事件 API 仍走同一套落盘 ──────────────────────
  const msg = again.addMessage("th1", null, "assistant", "text", "第二段");
  again.addEvent("test.add", "second");
  again.flush();
  const third = await openDb(dir);
  assert.equal(third.state.messages.length, 2);
  assert.equal(third.state.messages.find((m) => m.id === msg.id)?.content, "第二段");
  assert.ok(third.state.events.some((e) => e.type === "test.add"));
  ok("addMessage / addEvent", "增量 API 与全量落盘一致");

  // ── 4. 关闭后单文件可备份（WAL 已合并）──────────────────────────
  third.close();
  assert.ok(!fs.existsSync(`${file}-wal`) || fs.statSync(`${file}-wal`).size === 0, "close() 后 -wal 应为空");
  const copy = path.join(dir, "backup.db");
  fs.copyFileSync(file, copy);
  process.env.COCKPIT_SELFTEST_DIR = dir;
  const { DatabaseSync } = await import("node:sqlite");
  const probe = new DatabaseSync(copy);
  const n = probe.prepare("SELECT COUNT(*) AS n FROM messages").get().n;
  probe.close();
  assert.equal(n, 2, "单独复制 harness.db 应包含全部数据");
  ok("单文件备份", `copy 后仍能读到 ${n} 条消息`);

  // ── 5. onTranscript：L1 索引钩子（主进程靠它增量维护 bigram 索引）────
  const indexed = [];
  const hooked = await openDb(dir, { onTranscript: (row) => indexed.push(row) });
  const hMsg = hooked.addMessage("th1", null, "user", "text", "钩子要抓到这条");
  hooked.updateMessage(hMsg.id, { content: "钩子抓到了改写后的内容" });
  hooked.addEvent("test.index", "钩子也要抓事件");
  hooked.flush();
  hooked.close();
  assert.ok(
    indexed.some((r) => r.kind === "message" && r.refId === hMsg.id && r.text.includes("改写后")),
    "updateMessage 改写正文时应重新同步索引",
  );
  assert.ok(
    indexed.some((r) => r.kind === "event" && /钩子也要抓事件/.test(r.text)),
    "addEvent 应同步索引（带 type 前缀）",
  );
  ok("onTranscript 钩子", `新增 / 改写 / 事件各触发一次（共 ${indexed.length} 行）`);

  // ── 6. 流式：延后建索引 + 落盘节流（P0-2 / P0-3）────────────────────
  //     每个 chunk 都对累积全文重建一次 FTS 是 O(回答长度²)；落盘同理（整库重写）。
  //     这里用钩子数「重建了几次索引」来钉住行为：流式期间 0 次，回合结束 1 次。
  const streamIndexed = [];
  const streamed = await openDb(dir, { onTranscript: (row) => streamIndexed.push(row) });
  const sMsg = streamed.addMessage("th1", null, "agent", "text", "第一段");
  const chunks = ["第二段", "第三段", "第四段"];
  for (const text of chunks) {
    const prev = streamed.state.messages.find((m) => m.id === sMsg.id);
    streamed.updateMessage(sMsg.id, { content: prev.content + text }, { deferIndex: true, persistMs: 50 });
  }
  const beforeReindex = streamIndexed.filter((r) => r.kind === "message" && r.refId === sMsg.id).length;
  assert.equal(beforeReindex, 1, "流式期间除首条 addMessage 外不该再重建索引");
  assert.match(streamed.state.messages.find((m) => m.id === sMsg.id).content, /第一段第二段第三段第四段/, "正文仍要逐段累加");
  assert.equal(streamed.reindexMessage(streamed.state.messages.find((m) => m.id === sMsg.id)), true);
  const afterReindex = streamIndexed.filter((r) => r.kind === "message" && r.refId === sMsg.id);
  assert.equal(afterReindex.length, 2, "reindexMessage 只补一次");
  assert.match(afterReindex.at(-1).text, /第四段/, "补索引用的是最终正文");

  // 落盘节流：持续改动下也得真的落盘，不能饿死
  for (let i = 0; i < 30; i += 1) streamed.updateMessage(sMsg.id, { content: streamed.state.messages.find((m) => m.id === sMsg.id).content + "." }, { deferIndex: true, persistMs: 50 });
  await new Promise((r) => setTimeout(r, 220));
  streamed.flush();
  streamed.close();
  const reread = await openDb(dir);
  assert.match(
    reread.state.messages.find((m) => m.id === sMsg.id)?.content || "",
    /第四段/,
    "流式窗口里改的正文最终要落盘（persist 只是延后，不是丢掉）",
  );
  assert.ok((reread.state.messages.find((m) => m.id === sMsg.id)?.content || "").length > 20, "节流窗口内的改动不能被后一次覆盖掉");
  reread.close();
  ok("流式落盘与索引", "延后建索引 1 次 / 持续改动仍按期落盘");

  // ── bot_turns / threads 显式列序 ──────────────────────────────
  // 这两张表的 todo_id/proposal（bot_turns）与 kind/bot_id（threads）都是后来 ALTER 追加的，
  // �理列序跟 CREATE 不一样；一旦退回按位置插入，persist 就会把
  // cost / created_at / todo_id / proposal 整体错位（todo_id 变成「{}」，起任务永远报「已经建过」。
  const rt = await openDb(dir);
  rt.state.threads.push({ id: "th-rt", todoId: null, title: "机器人会话", projectId: null, project: "", agentId: null,
    createdAt: 1, updatedAt: 2, model: "", modelName: "", effort: "", kind: "bot", botId: "bot-rt",
    digest: "更早的对话：用户问过 A，我答过 B" });
  rt.state.botTurns.push({ id: "bt-rt", botId: "bot-rt", channel: "local", trigger: { kind: "tick" }, input: "in",
    injected: [], reply: "out", decision: "silent", reason: "no-signal", runId: null, todoId: null,
    proposal: { title: "建议" }, cost: { total: 3 }, createdAt: 1700000000000, threadId: "th-rt",
    stopReason: "达到 8 轮工具上限", context: { chars: 1234, memory: 600, digest: true },
    routineProposal: { name: "早报", kind: "daily", prompt: "汇总" },
    handoff: { to: "b2", toName: "小B", task: "查部署" }, feedback: "up" });
  rt.state.botRevisions.push({ id: "rev-rt", botId: "bot-rt", at: 1700000000000, by: "owner", data: { name: "旧名字", persona: { mission: "旧职责" } } });
  rt.state.botEvents.push({ id: "ev-rt", botId: "bot-rt", source: "github", key: "pr:1", title: "PR #1", url: "https://x", at: 1700000000000, seen: false });
  rt.state.botGroups.push({ id: "grp-rt", name: "发布群", replyMode: { kind: "mentions", pace: "serial" }, memberIds: ["bot-rt"],
    createdAt: 1700000000000, updatedAt: 1700000000001, lastReadAt: 1700000000002,
    threads: [{ id: "gth-rt", title: "发布检查", createdAt: 1700000000003 }], memo: "本周只修 P0",
    reads: { main: 1700000000005, "gth-rt": 1700000000006 },
    sessions: { main: { "bot-rt": "th-group-rt" } } });
  rt.state.terminals.push({ id: "term-rt", projectId: "p1", todoId: null, runId: null, agentId: null,
    hostId: "h-remote", cwd: "/srv/app", kind: "shell", title: "远端 shell", status: "exited",
    exitCode: 0, tail: "", createdAt: 1700000000008, endedAt: 1700000000009 });
  rt.state.botPeerMails.push({ id: "pm-rt", fromBotId: "bot-a", toBotId: "bot-rt", groupId: "grp-rt",
    threadId: "gth-rt", kind: "question", body: "CI 为什么红", status: "pending",
    createdAt: 1700000000007, deliveredAt: null, answeredAt: null, answerTurnId: null });
  rt.state.botGroupMessages.push({ id: "gm-rt", groupId: "grp-rt", threadId: "gth-rt", seq: 1, author: "owner",
    botId: null, botName: "", text: "查一下发布", decision: "answered", createdAt: 1700000000004, meta: { runId: "r-rt" } });
  rt.state.botWorkspaces.push({ id: "ws-rt", botId: "bot-rt", projectId: "p1", path: dir, branch: "feat/handoff",
    title: "交出去的工作区", kind: "worktree", terminalId: "term-rt", goal: "修登录并回一句", status: "open",
    createdAt: 1700000000000, updatedAt: 1700000000001 });
  rt.state.bots.push({ id: "bot-rt", name: "技能 bot", avatar: "", avatarClass: "a", persona: {}, capability: "work", role: "worker", executorAgentId: null, model: "", effort: "", skills: ["status-brief", "pr-review"], projectId: "p1", hostId: "h1", team: "产品组", plan: { goal: "修登录", steps: [{ text: "看日志", status: "doing" }] }, channels: ["local"], policy: {}, budget: {}, status: "active", mutedUntil: 0, createdAt: 1, updatedAt: 2 });
  // 周报手写部分：projects.report 要能原样往返（一句话进展 / 手工行 / 说明覆盖）
  const proj = rt.state.projects.find((p) => p.id === rt.state.activeProjectId) || rt.state.projects[0];
  proj.report = {
    lede: "本周收口项目页",
    progress: [{ id: "pr-1", key: "手工-01", title: "对齐周报模板", kind: "手写", status: "", owner: "spin", note: "选精简版" }],
    asks: [{ id: "ar-1", key: "", what: "GitHub token", owner: "spin", impact: "任务源接不上", need: "给只读 token" }],
    notes: { "US-09": "说明覆盖", "ask:未派活:need": "先派两个人" },
  };
  rt.persist(); rt.flush(); rt.close();
  const rt2 = await openDb(dir);
  const proj2 = rt2.state.projects.find((p) => p.id === proj.id);
  assert.equal(proj2?.report?.lede, "本周收口项目页", "projects.report.lede 要能往返");
  assert.equal(proj2?.report?.progress?.[0]?.title, "对齐周报模板", "手工进展行要能往返");
  assert.equal(proj2?.report?.asks?.[0]?.need, "给只读 token", "手工问题行要能往返");
  assert.equal(proj2?.report?.notes?.["US-09"], "说明覆盖", "说明覆盖要能往返");
  ok("周报手写部分", "projects.report 往返一致（lede / progress / asks / notes）");

  const turn = (rt2.state.botTurns || []).find((t) => t.id === "bt-rt");
  const th = rt2.state.threads.find((t) => t.id === "th-rt");
  assert.equal(turn?.todoId, null, "bot_turns.todo_id 不能被写成 cost 的 JSON");
  assert.deepEqual(turn?.proposal, { title: "建议" }, "bot_turns.proposal 要能往返");
  assert.deepEqual(turn?.cost, { total: 3 }, "bot_turns.cost 要能往返");
  assert.equal(turn?.createdAt, 1700000000000, "bot_turns.created_at 要能往返");
  assert.equal(turn?.threadId, "th-rt", "bot_turns.thread_id 要能往返（多会话靠它分组）");
  assert.equal(turn?.stopReason, "达到 8 轮工具上限", "bot_turns.stop_reason 要能往返");
  assert.equal(turn?.feedback, "up", "bot_turns.feedback 要能往返（赞 / 踩只改一列）");
  assert.deepEqual(turn?.context, { chars: 1234, memory: 600, digest: true }, "bot_turns.context 要能往返");
  assert.equal(turn?.routineProposal?.name, "早报", "bot_turns.routine_proposal 要能往返");
  assert.equal(turn?.handoff?.to, "b2", "bot_turns.handoff 要能往返");
  const bot = (rt2.state.bots || []).find((b) => b.id === "bot-rt");
  assert.deepEqual(bot?.skills, ["status-brief", "pr-review"], "bots.skills 要能往返");
  assert.equal(bot?.projectId, "p1", "bots.project_id 要能往返");
  assert.equal(bot?.hostId, "h1", "bots.host_id 要能往返");
  assert.equal(bot?.team, "产品组", "bots.team 要能往返");
  assert.equal(bot?.plan?.goal, "修登录", "bots.plan 要能往返");
  const ev = (rt2.state.botEvents || []).find((e) => e.id === "ev-rt");
  assert.equal(ev?.key, "pr:1", "bot_events 要能往返");
  assert.equal(ev?.seen, false);
  const grp = (rt2.state.botGroups || []).find((g) => g.id === "grp-rt");
  assert.equal(grp?.lastReadAt, 1700000000002, "bot_groups.last_read_at 要能往返（左栏未读点）");
  assert.deepEqual(grp?.memberIds, ["bot-rt"], "群成员要能往返");
  assert.equal(grp?.replyMode?.pace, "serial", "群回复节奏（replyMode.pace）要能往返");
  assert.deepEqual(grp?.threads?.map((t) => t.id), ["gth-rt"], "群内话题要能往返");
  assert.equal(grp?.memo, "本周只修 P0", "群共识要能往返");
  assert.equal(grp?.reads?.["gth-rt"], 1700000000006, "按话题已读要能往返");
  assert.equal(grp?.sessions?.main?.["bot-rt"], "th-group-rt", "群话题会话映射要能往返");
  const tr = (rt2.state.terminals || []).find((t) => t.id === "term-rt");
  assert.equal(tr?.hostId, "h-remote", "terminals.host_id 要能往返（远端终端重启后回到同一台）");
  const pm = (rt2.state.botPeerMails || []).find((m) => m.id === "pm-rt");
  assert.equal(pm?.body, "CI 为什么红", "peer mail 正文要能往返");
  assert.equal(pm?.status, "pending");
  assert.equal(pm?.threadId, "gth-rt");
  const gm = (rt2.state.botGroupMessages || []).find((m) => m.id === "gm-rt");
  assert.equal(gm?.threadId, "gth-rt", "群消息归属的话题要能往返");
  const ws = (rt2.state.botWorkspaces || []).find((w) => w.id === "ws-rt");
  assert.equal(ws?.path, dir, "bot_workspaces.path 要能往返（工作区交接不依赖 pty）");
  assert.equal(ws?.branch, "feat/handoff", "bot_workspaces.branch 要能往返");
  assert.equal(ws?.terminalId, "term-rt", "bot_workspaces.terminal_id 要能往返");
  assert.equal(ws?.goal, "修登录并回一句");
  assert.equal(ws?.status, "open");
  const rev = (rt2.state.botRevisions || []).find((r) => r.id === "rev-rt");
  assert.equal(rev?.data?.name, "旧名字", "bot_revisions 要能往返（人格历史）");
  assert.equal(th?.kind, "bot", "threads.kind 不能与 bot_id 写反");
  assert.equal(th?.botId, "bot-rt", "threads.bot_id 不能与 kind 写反");
  assert.match(th?.digest || "", /更早的对话/, "threads.digest 要能往返（长对话靠它）");
  rt2.close();
  ok("bot_turns / threads 列序", "todo_id / proposal / cost / created_at / thread_id 与 kind / bot_id 往返一致");
  ok("bot_workspaces", "path / branch / terminal_id / goal / status 往返一致（交出去的 worktree 是长期关系）");

  const failed = results.filter((r) => !r.ok);
  console.log(`\nDB selftest: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
