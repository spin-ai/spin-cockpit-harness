/**
 * 流式增量（P0-1 / P0-3）的不变量：
 *
 * 1. 一包 patch 只带这次真的改了的行（messages / runs / todos / artifacts / threads），别的切片不出现；
 * 2. patch 体积 < 全量 state 的 1%（判据就是「别又变成一个小号的全量」）；
 * 3. 同一 24ms 窗口的两次写合并成一包：同类行按 id 覆盖，events 用新的整表；
 * 4. 渲染层按 id 合并：旧行就地替换（位置不变，流式文本不跳行）、新行追加在尾部、不改原对象；
 * 5. 没有可推的行就不发包（空转不占 IPC）。
 */
import assert from "node:assert/strict";
import { applyStatePatch, buildStatePatch, mergeStatePatch, STATE_PATCH_EVENTS_KEEP } from "../electron/state-patch.mjs";

const results = [];
const test = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, message: String(err?.message || err) });
    process.exitCode = 1;
    console.error(`✗ ${name}\n  ${String(err?.message || err)}`);
  }
};

const msg = (i, content = `第 ${i} 条消息，长度接近真实回复：\n\n\`\`\`ts\nconst a = ${i};\n\`\`\``) => ({
  id: `m${i}`, threadId: "th1", todoId: null, runId: "r1", role: "agent", kind: "text",
  content: content.repeat(6), injected: false, createdAt: 1700000000000 + i,
});
const run = (i) => ({ id: `r${i}`, todoId: `t${i}`, status: "running", tokens: 100 + i, cost: 0.02, result: "产出".repeat(30) });
const todo = (i) => ({ id: `t${i}`, key: `T-${i}`, title: `任务 ${i}`, status: "in_progress", desc: "背景".repeat(30), subtasks: [{ title: "步骤", status: "running" }] });

/** 一份「长会话 + 多跑批 + 多任务」的全量 state，用来量 patch 占比 */
const fullState = () => ({
  projects: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: `项目 ${i}`, path: `/tmp/p${i}` })),
  agents: Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, name: `执行体 ${i}`, cli: "dsh" })),
  todos: Array.from({ length: 200 }, (_, i) => todo(i)),
  runs: Array.from({ length: 300 }, (_, i) => run(i)),
  threads: Array.from({ length: 200 }, (_, i) => ({ id: `th${i}`, title: `会话 ${i}`, kind: "chat", digest: "摘要".repeat(20) })),
  messages: Array.from({ length: 2000 }, (_, i) => msg(i)),
  artifacts: Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, todoId: "t1", runId: "r1", kind: "file", title: `f${i}`, ref: `/tmp/f${i}` })),
  events: Array.from({ length: 300 }, (_, i) => ({ id: `e${i}`, ts: 1700000000000 + i, type: "run.done", text: "事件".repeat(20) })),
  settings: { theme: "system", chatFontSize: 13 },
});

test("空包：没有可推的行就返回 null，不进 IPC", () => {
  assert.equal(buildStatePatch({}), null);
  assert.equal(buildStatePatch({ messages: [] }), null);
  // 没有 id 的行不算「变了」——按 id 合并的前提
  assert.equal(buildStatePatch({ messages: [{ content: "没有 id" }] }), null);
});

test("切片：只带点了的行，别的字段不出现", () => {
  const patch = buildStatePatch({ messages: [msg(7)], events: [{ id: "e9", ts: 1, type: "run.tool", text: "run.tool" }] });
  assert.deepEqual(patch.messages.map((m) => m.id), ["m7"]);
  assert.equal(patch.runs, undefined);
  assert.equal(patch.todos, undefined);
  assert.equal(patch.artifacts, undefined);
  assert.equal(patch.threads, undefined);
  assert.equal(patch.events.length, 1);
  assert.ok(patch.at > 0);
});

test("体积：一个 chunk 的补丁 < 全量的 1%", () => {
  const state = fullState();
  // 一个真实的流式 chunk：正文又多了一段 + 一个工具行 + 一次 subtasks 同步 + 一条事件
  const patch = buildStatePatch({
    messages: [msg(2000), { ...msg(1999), content: `${msg(1999).content}又吐了一段` }],
    todos: [todo(3)],
    artifacts: [state.artifacts[0]],
    // 包里只带「本次新增」的事件（addEvent 是 unshift），不是整表 300 条
    events: [
      { id: "e300", ts: 1, type: "run.tool", text: "run.tool bash done" },
      { id: "e301", ts: 2, type: "artifact.created", text: "artifact.created /tmp/f1" },
    ],
  });
  const fullSize = JSON.stringify(state).length;
  const patchSize = JSON.stringify(patch).length;
  assert.ok(patchSize < fullSize * 0.01, `patch ${patchSize} 应 < 全量 ${fullSize} 的 1%（${Math.round(fullSize * 0.01)}）`);
});

test("events 只带新增且封顶：不会被增量喂爆", () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `e${i}`, ts: i, type: "run.tool", text: "事件" }));
  const patch = buildStatePatch({ events: many });
  assert.equal(patch.events.length, STATE_PATCH_EVENTS_KEEP, "单包最多 300 条");
  assert.equal(patch.events.at(-1).id, "e399", "留最新的那批");
  // 同一 id 出现两次只留一份（工具行会先后发两条日志）
  const dup = buildStatePatch({ events: [{ id: "e1", text: "旧" }, { id: "e1", text: "新" }] });
  assert.equal(dup.events.length, 1);
  assert.equal(dup.events[0].text, "新");
});

test("24ms 合并：同类行按 id 覆盖、kinds 不丢、events 用新的", () => {
  const a = buildStatePatch({ messages: [msg(1), msg(2)], todos: [todo(1)], at: 100 });
  const b = buildStatePatch({ messages: [{ ...msg(2), content: "第二版" }, msg(3)], runs: [run(1)], events: [{ id: "e2", ts: 2, type: "x", text: "y" }], at: 150 });
  const merged = mergeStatePatch(a, b);
  assert.deepEqual(merged.messages.map((m) => m.id), ["m1", "m2", "m3"]);
  assert.equal(merged.messages.length, 3, "同 id 不应出现两条");
  assert.equal(merged.messages.find((m) => m.id === "m2").content, "第二版", "后来的赢");
  assert.deepEqual(merged.todos.map((t) => t.id), ["t1"], "上一包的切片要保住");
  assert.deepEqual(merged.runs.map((r) => r.id), ["r1"]);
  assert.deepEqual(merged.events.map((e) => e.id), ["e2"], "events 用新的整表");
  assert.equal(merged.at, 150);
  assert.equal(mergeStatePatch(null, b), b, "空的直接取新包");
  assert.equal(mergeStatePatch(a, null), a, "没有新包就保持");
});

test("渲染层合并：就地替换位置不变、新行追加、切片以外原样、不改原对象", () => {
  const state = { messages: [msg(1), msg(2), msg(3)], todos: [todo(1)], runs: [run(9)] };
  const patch = buildStatePatch({ messages: [{ ...msg(2), content: "流式追加后的正文" }, msg(4)], todos: [{ ...todo(1), key: "T-9" }] });

  const next = applyStatePatch(state, patch);
  assert.equal(next.messages.length, 4);
  assert.deepEqual(next.messages.map((m) => m.id), ["m1", "m2", "m3", "m4"], "旧行位置不变，新行在尾部");
  assert.equal(next.messages[1].content, "流式追加后的正文");
  assert.equal(next.messages[2].content, msg(3).content, "没点到行原样保留");
  assert.equal(next.todos.length, 1, "按 id 覆盖而不是追加");
  assert.equal(next.todos[0].key, "T-9", "同 id 就地替换，不重复");
  assert.deepEqual(next.runs, state.runs, "不在包里的切片原样保留");
  assert.notEqual(next, state, "返回新对象，React 才认得出变化");
  assert.equal(state.messages.length, 3, "不改原对象");
  assert.equal(state.messages[1].content, msg(2).content, "原对象里的行也没被改写");
});

test("渲染层：事件前插、按 id 去重、按时间倒序和主进程一致", () => {
  const state = { events: [{ id: "e2", ts: 20 }, { id: "e1", ts: 10 }] };
  // 主进程里 addEvent("a") 然后 addEvent("b") → 数组是 [b, a, e2, e1]
  const next = applyStatePatch(state, buildStatePatch({ events: [{ id: "e3", ts: 30 }, { id: "e4", ts: 40 }] }));
  assert.deepEqual(next.events.map((e) => e.id), ["e4", "e3", "e2", "e1"], "新的在前、时间倒序");
  // 重复推同一条不会再长出一个副本（全量快照和 patch 交叠时会撞上）
  const again = applyStatePatch(next, buildStatePatch({ events: [{ id: "e4", ts: 40 }] }));
  assert.deepEqual(again.events.map((e) => e.id), ["e4", "e3", "e2", "e1"]);
});

test("渲染层：缺失切片按空数组起（老 state 没有也无所谓）", () => {
  const next = applyStatePatch({ messages: [] }, buildStatePatch({ artifacts: [{ id: "a1", title: "x" }] }));
  assert.deepEqual(next.artifacts.map((a) => a.id), ["a1"]);
  assert.deepEqual(next.messages, []);
  assert.equal(applyStatePatch(null, buildStatePatch({ messages: [msg(1)] })), null, "没有 state 就原样返回");
});

const failed = results.filter((r) => !r.ok);
console.log(`\nstate-patch: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  console.error(`失败：${failed.map((f) => f.name).join(" / ")}`);
  process.exitCode = 1;
}
