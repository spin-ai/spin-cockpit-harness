/**
 * 记忆整理：只归档（可恢复），不删除；到 80% 才给候选，先动分数最低、最久没更新的。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "./_harness.mjs";
import { planTidy } from "../../electron/bot/tidy.mjs";
import { createMemory } from "../../electron/memory/index.mjs";

const entry = (id, score, chars, extra = {}) => ({ id, layer: "L4", title: id, included: true, score, chars, updatedAt: 1, ...extra });

await test("整理计划：80% 以下不给候选", () => {
  const plan = planTidy({ items: [entry("a", 1, 500)], used: 7000, budget: 10000 });
  assert.equal(plan.ready, false);
  assert.match(plan.reason, /< 80%/);
  assert.deepEqual(plan.picks, []);
});

await test("整理计划：按分数从低到高，跳过置顶与 note，归档到 60% 目标", () => {
  const items = [
    entry("low", 0.5, 1000),
    entry("mid", 1, 1000),
    entry("high", 2, 1000),
    entry("pinned", 0.1, 1000, { pinned: true }),
    { id: "n1", layer: "note", title: "观察", included: true, score: 0, chars: 500 },
  ];
  const plan = planTidy({ items, used: 9000, budget: 10000 });
  assert.equal(plan.ready, true);
  assert.equal(plan.need, 3000);
  assert.deepEqual(plan.picks.map((p) => p.id), ["low", "mid", "high"]);
  assert.equal(plan.freed, 3000);
  assert.equal(plan.short, false);
});

await test("整理计划：候选不够时老实说 short，且受单次上限约束", () => {
  const items = [entry("a", 0.1, 1000), entry("b", 0.2, 1000), entry("c", 0.3, 1000)];
  const capped = planTidy({ items, used: 9500, budget: 10000, max: 2 });
  assert.equal(capped.picks.length, 2);
  assert.equal(capped.freed, 2000);
  assert.equal(capped.short, true, "需要 3500，只释放 2000");
});

await test("整理可恢复：归档后注入变小，恢复后回来", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tidy-"));
  const mem = createMemory({ dir });
  const a = mem.entryUpsert({ layer: "L4", title: "发布流程", body: "先跑 e2e 再发版".repeat(20) });
  mem.entryUpsert({ layer: "L4", title: "发票目录", body: "发票统一放 finance/".repeat(20) });
  const before = mem.inject({ maxChars: 1200 });
  assert.ok(before.markdown.includes("发布流程"));
  mem.entryArchive({ id: a.id });
  const after = mem.inject({ maxChars: 1200 });
  assert.equal(after.markdown.includes("发布流程"), false, "归档后不再注入");
  assert.ok(after.chars < before.chars);
  mem.entryRestore({ id: a.id });
  assert.ok(mem.inject({ maxChars: 1200 }).markdown.includes("发布流程"), "恢复后重新注入");
  mem.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

await test("自动整理：到 80% 自动归档、留整理记录，可恢复；关掉后不动", async () => {
  const { createBots } = await import("../../electron/bot/index.mjs");
  const { collectBotData, dropBotData } = await import("../../electron/bot/index.mjs");
  const { makeBot } = await import("./_harness.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tidy-auto-"));
  const mem = createMemory({ dir });
  for (let i = 0; i < 80; i += 1) {
    mem.entryUpsert({ layer: "L4", title: `条目 ${i}`, body: `这是一段占空间的正文，用来把注入预算撑到八折以上。编号 ${i} ` + "x".repeat(100) });
  }
  const st = { state: { bots: [], botTurns: [], todos: [], botTidyRuns: [] }, persist() {} };
  const b = createBots({
    store: st,
    memory: () => mem,
    now: () => 1700000000000,
    chat: async () => ({ text: "no" }),
    key: () => "k",
  });
  const bot = makeBot(b);
  // 先关掉自动：不归档
  b.save({ id: bot.id, policy: { ...bot.policy, tidyAuto: false } });
  const skipped = b.autoTidy(bot.id);
  assert.equal(skipped.ok, false);
  assert.match(String(skipped.reason || ""), /关闭/);
  assert.equal(b.tidyRuns(bot.id).length, 0);
  assert.ok(mem.inject({ maxChars: 8000, owner: `bot:${bot.id}` }).chars > 6400, "数据本身要超过 80% 触发线");

  // 打开：自动归档到目标以内，并留一条 auto 记录
  b.save({ id: bot.id, policy: { ...bot.policy, tidyAuto: true } });
  const res = b.autoTidy(bot.id);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.archived > 0 && res.freed > 0);
  const runs = b.tidyRuns(bot.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, "auto");
  assert.equal(runs[0].archived.length, res.archived);
  assert.ok(runs[0].usedBefore > 6400);
  assert.equal(b.tidyRuns(bot.id, 1).length, 1, "limit 生效");

  // 归档后不再占注入；恢复一条会回来
  const archivedId = runs[0].archived[0].id;
  const after = mem.inject({ maxChars: 8000, owner: `bot:${bot.id}` });
  assert.equal(after.items.some((x) => x.id === archivedId && x.included), false, "归档条目不再入选注入");
  mem.entryRestore({ id: archivedId });
  assert.ok(mem.inject({ maxChars: 8000, owner: `bot:${bot.id}` }).items.some((x) => x.id === archivedId && x.included), "恢复后重新入选");

  // 手动 apply 只接受当前 plan 的候选；非法 id 拒绝
  const bad = b.tidyApply(bot.id, ["not-in-plan"]);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /没有可归档/);

  // 删除 bot 要连整理记录一起收（可撤销）
  const data = collectBotData(st.state, new Set([bot.id]));
  assert.equal(data.tidyRuns.length, 1, "collectBotData 要带上整理记录");
  dropBotData(st.state, new Set([bot.id]), data);
  assert.equal((st.state.botTidyRuns || []).length, 0);
  mem.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

// P1-1：模型草稿 → 程序校验 → 写入（merge/retire/demote），受保护行不动，可撤销
import { isProtectedEntry, parseTidyOpsDraft, validateTidyOps } from "../../electron/bot/tidy.mjs";

const memEntry = (id, layer, title, body = "", extra = {}) => ({
  id, layer, title, body, status: "active", invalidAt: 0, pinned: false, ...extra,
});

await test("tidy ops：解析脏 JSON，非数组 / 坏内容返回 null / 空数组", () => {
  assert.deepEqual(parseTidyOpsDraft('```json\n[{"op":"retire","ids":["a"]}]\n```'), [{ op: "retire", ids: ["a"] }]);
  assert.deepEqual(parseTidyOpsDraft('说明一下：[{"op":"retire","ids":["a"]}]'), [{ op: "retire", ids: ["a"] }]);
  assert.deepEqual(parseTidyOpsDraft('{"ops":[{"op":"retire","ids":["a"]}]}'), [{ op: "retire", ids: ["a"] }]);
  assert.equal(parseTidyOpsDraft("不是 JSON"), null);
  assert.deepEqual(parseTidyOpsDraft("[]"), []);
});

await test("tidy ops 校验：受保护行不动 / 坏 op 跳过 / 硬上限 25% 与最多 20 条", () => {
  const entries = [
    memEntry("a", "L4", "重复项一", "同样的内容"),
    memEntry("b", "L4", "重复项二", "同样的内容"),
    memEntry("c", "L2", "琐碎 1"),
    memEntry("d", "L2", "琐碎 2"),
    memEntry("e", "L2", "琐碎 3"),
    memEntry("f", "L4", "规则：永远不要 force push", ""),
    memEntry("g", "L4", "置顶偏好", "", { pinned: true }),
    memEntry("h", "L3", "项目事实"),
  ];
  assert.equal(isProtectedEntry(entries[5]), true);
  assert.equal(isProtectedEntry(entries[6]), true);
  assert.equal(isProtectedEntry({ title: "普通事实", body: "x" }), false);

  const res = validateTidyOps([
    { op: "merge", ids: ["a", "b"], title: "合并后的重复项", body: "内容", layer: "L4" },
    { op: "retire", ids: ["f"], reason: "stale" }, // 受保护
    { op: "retire", ids: ["c", "d", "e"], reason: "done" }, // 一次最多移出 2 条（8*25%）
    { op: "demote", ids: ["h"], topic: "Project Notes" },
    { op: "bogus", ids: ["c"] },
  ], entries);
  assert.equal(res.accepted.length, 2);
  assert.equal(res.accepted[0].op, "merge");
  assert.equal(res.accepted[1].op, "demote");
  assert.equal(res.accepted[1].topic, "project-notes");
  assert.ok(res.rejected.some((r) => /受保护/.test(r.reason)));
  assert.ok(res.rejected.some((r) => /最多移出 2 条/.test(r.reason)));
  assert.ok(res.rejected.some((r) => /只能是 merge/.test(r.reason)));
  assert.equal(res.summary.removed, 2);
  assert.equal(res.summary.demoted, 1);
});

await test("tidy ops 接线：草稿校验 → 应用归档 → 撤销恢复（逐条可查）", async () => {
  const { createBots } = await import("../../electron/bot/index.mjs");
  const { makeBot } = await import("./_harness.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tidy-ops-"));
  const mem = createMemory({ dir });
  const a = mem.entryUpsert({ layer: "L4", title: "部署流程 A", body: "先跑 e2e 再发版" });
  const b = mem.entryUpsert({ layer: "L4", title: "部署流程 B", body: "先跑 e2e 再发版" });
  const c = mem.entryUpsert({ layer: "L2", title: "临时细节", body: "可以归档" });
  const d = mem.entryUpsert({ layer: "L4", title: "规则：绝不 force push", body: "永远不要 force push" });
  for (let i = 1; i <= 8; i += 1) mem.entryUpsert({ layer: "L3", title: `其它事实 ${i}`, body: `x${i}` });
  const st = { state: { bots: [], botTurns: [], botTidyRuns: [] }, persist() {} };
  const bots = createBots({
    store: st, memory: () => mem, now: () => 1700000000000,
    key: () => "k",
    chat: async () => ({
      text: JSON.stringify([
        { op: "merge", ids: [a.id, b.id], title: "部署流程", body: "先跑 e2e 再发版", layer: "L4" },
        { op: "retire", ids: [c.id], reason: "done" },
        { op: "retire", ids: [d.id], reason: "stale" },
      ]),
      usage: { totalTokens: 10 },
    }),
  });
  const bot = makeBot(bots);
  const draft = await bots.tidyOpsDraft(bot.id);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  assert.equal(draft.accepted.length, 2, JSON.stringify(draft.rejected));
  const applied = bots.tidyOpsApply(bot.id, draft.accepted);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, 2);
  const activeTitles = mem.entryList({ status: "active" }).map((e) => e.title);
  assert.ok(activeTitles.includes("部署流程"));
  assert.equal(activeTitles.includes("部署流程 A"), false);
  assert.equal(activeTitles.includes("临时细节"), false);
  assert.ok(activeTitles.includes("规则：绝不 force push"), "受保护规则不能被归档");
  const runs = bots.tidyRuns(bot.id);
  assert.equal(runs[0].trigger, "ops");
  assert.ok(runs[0].ops.length >= 2);
  const undone = bots.tidyUndo(bot.id, runs[0].id);
  assert.equal(undone.ok, true, JSON.stringify(undone));
  const afterUndo = mem.entryList({ status: "active" }).map((e) => e.title);
  assert.ok(afterUndo.includes("部署流程 A") && afterUndo.includes("部署流程 B") && afterUndo.includes("临时细节"));
  assert.equal(afterUndo.includes("部署流程"), false, "合并出来的新条目被归档");
  assert.equal(bots.tidyRuns(bot.id)[0].undoneAt > 0, true);
  assert.equal(bots.tidyUndo(bot.id, runs[0].id).ok, false, "不能重复撤销");
  mem.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});
