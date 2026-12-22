/**
 * 只读自查（look-around）的不变量：
 *
 * 1. 默认关：定时自查会消耗额度，要人显式打开；
 * 2. 间隔与每日上限夹在合法区间（15 分钟 ~ 24 小时 / 1 ~ 24 次）；
 * 3. 跨天计数重置，否则"昨天用完了今天也不跑"；
 * 4. 正在回上一条时不插队；
 * 5. 指令里必须写清"只读 + 没异常回 NO_REPLY"，否则会变成复述清单。
 */
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import {
  LOOK_DEFAULTS, dayKeyOf, lookDue, lookFound, lookPrompt, lookSummary, markLooked, normalizeLook,
} from "../../electron/bot/look.mjs";

const MIN = 60 * 1000;

await test("look 配置：坏值回落默认，间隔与上限夹紧", () => {
  const empty = normalizeLook(undefined);
  assert.equal(empty.enabled, false);
  assert.equal(empty.everyMinutes, LOOK_DEFAULTS.everyMinutes);
  assert.equal(empty.maxPerDay, LOOK_DEFAULTS.maxPerDay);

  assert.equal(normalizeLook({ everyMinutes: 1 }).everyMinutes, 15);
  assert.equal(normalizeLook({ everyMinutes: 99999 }).everyMinutes, 1440);
  assert.equal(normalizeLook({ maxPerDay: 0 }).maxPerDay, 1);
  assert.equal(normalizeLook({ maxPerDay: 999 }).maxPerDay, 24);

  // 运行状态要保留（记账用的 lastAt / countToday / lastSeen）
  const kept = normalizeLook({ enabled: true, lastAt: 123, countToday: 2, lastSeen: { a: 1 } });
  assert.equal(kept.lastAt, 123);
  assert.equal(kept.countToday, 2);
  assert.deepEqual(kept.lastSeen, { a: 1 });
});

await test("look 节奏：没开不跑 / 间隔没到不跑并说差几分钟 / 到了就跑", () => {
  const now = Date.now();
  assert.equal(lookDue({ lookAround: { enabled: false } }, { now }).due, false);

  const waiting = lookDue({ lookAround: { enabled: true, everyMinutes: 60, lastAt: now - 10 * MIN } }, { now });
  assert.equal(waiting.due, false);
  assert.match(waiting.reason, /还差 50 分钟/);

  assert.equal(lookDue({ lookAround: { enabled: true, everyMinutes: 60, lastAt: now - 61 * MIN } }, { now }).due, true);
});

await test("look 上限：今日用完不跑，跨天重置", () => {
  const now = Date.now();
  const spent = lookDue({ lookAround: { enabled: true, maxPerDay: 2, dayKey: dayKeyOf(now), countToday: 2, lastAt: 0 } }, { now });
  assert.equal(spent.due, false);
  assert.match(spent.reason, /2\/2/);

  const nextDay = lookDue({ lookAround: { enabled: true, maxPerDay: 2, dayKey: "1970-01-01", countToday: 2, lastAt: 0 } }, { now });
  assert.equal(nextDay.due, true);
});

await test("look 不插队：正在回上一条时不跑", () => {
  const now = Date.now();
  assert.equal(lookDue({ lookAround: { enabled: true, everyMinutes: 15, lastAt: 0 } }, { now, busy: true }).due, false);
});

await test("look 记账：次数 +1、时间更新、跨天归 1", () => {
  const now = Date.now();
  const first = markLooked({ lookAround: { enabled: true } }, { now, found: true });
  assert.equal(first.countToday, 1);
  assert.equal(first.lastAt, now);
  assert.equal(first.lastFound, true);

  const again = markLooked({ lookAround: first }, { now: now + 1000 });
  assert.equal(again.countToday, 2);

  const tomorrow = markLooked({ lookAround: again }, { now: now + 26 * 60 * MIN });
  assert.equal(tomorrow.countToday, 1);
});

await test("look 指令：带工作区 / 台账 / 失败运行，并要求只读与 NO_REPLY", () => {
  const text = lookPrompt({
    bot: { name: "小甲" },
    workspaces: [{ title: "harness", branch: "feat/x" }],
    items: [{ status: "waiting", title: "等 CI", waitingOn: "CI" }],
    runs: [{ key: "#1", title: "构建", status: "failed", error: "exit 1" }],
  });
  assert.match(text, /只读自查/);
  assert.match(text, /harness（分支 feat\/x）/);
  assert.match(text, /\[waiting\] 等 CI/);
  assert.match(text, /exit 1/);
  assert.match(text, /NO_REPLY/);
  assert.match(text, /不要改任何文件/);

  // 空集合也要能生成（不炸，且给的是"没有"而不是空表格）
  const bare = lookPrompt({ bot: { name: "x" } });
  assert.match(bare, /还没有交给你的工作区/);
  assert.match(bare, /台账里没有未结束的活/);
});

await test("look 判定：NO_REPLY / 一切正常 不算发现，摘要取第一句并截断", () => {
  assert.equal(lookFound("NO_REPLY"), false);
  assert.equal(lookFound("一切正常，无需打扰"), false);
  assert.equal(lookFound(""), false);
  assert.equal(lookFound("工作区 harness 有 50 个未提交改动"), true);

  assert.equal(lookSummary("第一句。\n第二句"), "第一句。");
  assert.equal(lookSummary("a".repeat(200)).length, 120);
});

// P1-3：建议去重 / 凭据链接拒收 / 连续失败自动关闭 / 真正只下发只读工具
import { LOOK_FAIL_LIMIT, suggestionsFromText } from "../../electron/bot/look.mjs";
import { createBots } from "../../electron/bot/index.mjs";
import { NOON, makeBot } from "./_harness.mjs";

await test("look 建议：最多 5 条、干净链接去重、带 token 链接整行拒收", () => {
  const text = [
    "- CI 红了 https://github.com/a/b/pull/1?utm_source=x",
    "- 同一个 PR https://github.com/a/b/pull/1",
    "- 不要这条 https://github.com/a/b/pull/2?access_token=secret12345678",
    "- 第二条 https://example.com/run/9",
    "- 第三条 https://example.com/run/10",
    "- 第四条 https://example.com/run/11",
    "- 第五条 https://example.com/run/12",
    "- 第六条超过上限 https://example.com/run/13",
  ].join("\n");
  const first = suggestionsFromText(text, { now: 1000 });
  assert.equal(first.suggestions.length, 5, "上限 5 条");
  assert.ok(first.suggestions.some((s) => /pull\/1/.test(s.link || s.text)));
  assert.equal(first.suggestions.filter((s) => /pull\/1/.test(s.link || "")).length, 1, "同一链接只留一条");
  assert.equal(first.suggestions.some((s) => /access_token/.test(s.text || s.link)), false, "带凭据的链接拒收");
  assert.ok(first.suggestions.every((s) => s.key && s.title && s.why && s.ask), "结构化建议：标题 / 原因 / 建议动作");
  // 7 天内再看到同一链接不再出现
  const again = suggestionsFromText(text, { seen: first.seen, now: 2000 });
  assert.equal(again.suggestions.some((s) => /pull\/1/.test(s.link || "")), false);
  // 过期后可以再说
  const expired = suggestionsFromText("- CI 红了 https://github.com/a/b/pull/1", { seen: first.seen, now: 1000 + 8 * 24 * 3600_000 });
  assert.equal(expired.suggestions.length, 1);

  // pipe 格式：标题 | 建议动作 | 原因 | 链接
  const parsed = suggestionsFromText("- 部署卡住了 | 帮我看 T-12 为什么卡住 | 运行超过 30 分钟 | https://example.com/r/1", { now: 3000 });
  assert.equal(parsed.suggestions[0].title, "部署卡住了");
  assert.equal(parsed.suggestions[0].ask, "帮我看 T-12 为什么卡住");
  assert.equal(parsed.suggestions[0].why, "运行超过 30 分钟");
  assert.match(parsed.suggestions[0].link, /example\.com\/r\/1/);

});

await test("look 失败：连续 3 次自动关闭并留原因", () => {
  let look = { enabled: true };
  for (let i = 0; i < LOOK_FAIL_LIMIT; i += 1) look = markLooked({ lookAround: look }, { now: 1000 + i, failed: true, reason: "网关 500" });
  assert.equal(look.enabled, false);
  assert.equal(look.failStreak, LOOK_FAIL_LIMIT);
  assert.match(look.disabledReason, /连续 3 次自查失败/);
  assert.match(lookDue({ lookAround: look }, { now: 9999 }).reason, /自动关闭/);
});

await test("look 只读：只下发只读工具，模型要 task_create 会被拒且不执行", async () => {
  const called = [];
  const seenTools = [];
  const st = {
    state: { bots: [], botTurns: [], todos: [], botWorkspaces: [], botItems: [], runs: [] },
    persist() {},
  };
  const bots = createBots({
    store: st,
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), noteList: () => [] }),
    now: () => NOON,
    key: () => "k",
    runTool: async (name) => { called.push(name); return { rows: [] }; },
    chat: async () => { throw new Error("look 应走工具循环，不该退回纯 chat"); },
    chatStream: async (messages, opts) => {
      seenTools.push((opts.tools || []).map((t) => t.function.name));
      if (seenTools.length === 1) return { text: "", toolCalls: [{ id: "c1", name: "task_create", args: '{"title":"越权"}' }] };
      const toolMsg = messages.find((m) => m.role === "tool");
      assert.match(String(toolMsg?.content || ""), /不可用/);
      return { text: "NO_REPLY", toolCalls: [] };
    },
  });
  const bot = makeBot(bots, { lookAround: { enabled: true, everyMinutes: 15, maxPerDay: 4, lastAt: 0 } });
  const out = await bots.tick({ botId: bot.id });
  assert.equal(out.length, 1);
  assert.equal(out[0].decision, "quiet");
  assert.deepEqual(called, [], "task_create 不在只读表里，不能被调用");
  const names = seenTools[0];
  assert.ok(names.includes("workspace_read") && names.includes("git_status"));
  assert.equal(names.includes("task_create"), false);
  assert.equal(names.includes("memory_write"), false, "自查只给只读工具");
  const saved = st.state.bots.find((b) => b.id === bot.id);
  assert.equal(saved.lookAround.lastAt, NOON);
});
