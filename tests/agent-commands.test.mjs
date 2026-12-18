/**
 * 共享命令 handler（agent-command-runtime）：CLI / MCP / 内置 bot 同一份鉴权与写入。
 * 守住：agent 只能写当前任务会话；找 bot 只能找这条活相关的；bot 进程内调用同一 handler。
 */

import assert from "node:assert/strict";
import { test, report } from "./bot/_harness.mjs";
import { createAgentCommandRuntime } from "../electron/agent-command-runtime.mjs";

function makeRuntime() {
  const state = {
    bots: [], todos: [], threads: [], runs: [], messages: [], botTurns: [], botWorkspaces: [],
    events: [],
  };
  let seq = 0;
  let clock = 1000;
  const store = {
    state,
    persist() {},
    addEvent(type, text) { state.events.push({ type, text }); },
    addMessage(threadId, runId, role, kind, content, extra = {}) {
      const msg = { id: `m${++seq}`, threadId, runId, role, kind, content, createdAt: ++clock, ...extra };
      state.messages.push(msg);
      return msg;
    },
  };
  const noted = [];
  const botsApi = {
    noted(entry) {
      noted.push(entry);
      state.botTurns.push({ decision: "noted", botId: entry.botId, todoId: entry.todoId, reply: entry.text, from: entry.from, createdAt: ++clock });
      return { id: `t${++seq}` };
    },
    recentNotes(botId, limit = 4) {
      return state.botTurns
        .filter((t) => t.botId === botId && t.decision === "noted" && t.reply)
        .slice(-limit)
        .map((t) => ({ from: t.from || "", text: t.reply }));
    },
  };
  const threadForTodo = (todo) => {
    let thread = state.threads.find((t) => t.todoId === todo.id);
    if (!thread) {
      thread = { id: `th-${todo.id}`, todoId: todo.id, title: todo.title || "" };
      state.threads.push(thread);
    }
    return thread;
  };
  const runtime = createAgentCommandRuntime({
    store: () => store,
    bots: () => botsApi,
    threadForTodo,
    broadcast: () => {},
    redactSecrets: (text) => ({ text: String(text).replace(/sk-\w+/g, "[redacted]") }),
    clipAgentText: (text, max) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text)),
    matchBotRef: (list, ref) => {
      const raw = String(ref || "").trim().toLowerCase();
      return (list || []).find((b) => b.id === raw || String(b.name || "").toLowerCase() === raw) || null;
    },
  });
  return { runtime, state, store, noted, threadForTodo };
}

await test("say：agent 写当前任务会话，自动脱敏；inbox 只读这次 run 开始后的可见消息", () => {
  const { runtime, state } = makeRuntime();
  const todo = { id: "t1", key: "T-1", title: "修 bug", botId: "b1" };
  const thread = { id: "th1", todoId: "t1" };
  state.todos.push(todo);
  state.threads.push(thread);
  state.messages.push({ id: "old", threadId: "th1", role: "user", kind: "text", content: "旧消息", createdAt: 100 });
  const run = { id: "r1", todoId: "t1", threadId: "th1", status: "running", startedAt: 500 };
  state.runs.push(run);

  const said = runtime.say({ actor: "agent", text: "修好了 sk-secret", agent: { alias: "DE-A" }, run, todo });
  assert.equal(said.status, 200);
  assert.equal(said.body.ok, true);
  assert.ok(state.messages.at(-1).content.includes("[redacted]"));
  assert.equal(state.messages.at(-1).from, "DE-A");
  assert.ok(state.events.some((e) => e.type === "run.agent_say"));

  const inbox = runtime.inbox({ actor: "agent", run, todo });
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.rows.some((r) => r.id === "old"), false, "run 开始前的旧消息不进收件箱");
  assert.equal(inbox.body.rows.length, 1);
  assert.ok(inbox.body.rows[0].text.includes("[redacted]"));
});

await test("say --to bot：只能找这条活相关的 bot；投递成 noted 并写回会话", () => {
  const { runtime, state, noted } = makeRuntime();
  const todo = { id: "t1", key: "T-1", title: "修 bug", botId: "b1", projectId: "p1" };
  const thread = { id: "th1", todoId: "t1" };
  const related = { id: "b1", name: "PM" };
  const stranger = { id: "b2", name: "路人" };
  state.bots.push(related, stranger);
  state.todos.push(todo);
  state.threads.push(thread);
  const run = { id: "r1", todoId: "t1", threadId: "th1", status: "running", startedAt: 500 };

  const ok = runtime.say({ actor: "agent", text: "进度 50%", to: "bot:PM", agent: { alias: "DE-A" }, run, todo });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.target.id, "b1");
  assert.equal(noted.length, 1);
  assert.equal(noted[0].botId, "b1");
  assert.equal(noted[0].from, "DE-A");
  assert.match(state.messages.at(-1).content, /DE-A → PM/);

  const denied = runtime.say({ actor: "agent", text: "越权", to: "bot:路人", agent: { alias: "DE-A" }, run, todo });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /不能直接找/);
  assert.equal(noted.length, 1);
});

await test("say --to 其他任务会话：agent 不能跨任务写", () => {
  const { runtime, state } = makeRuntime();
  const mine = { id: "t1", key: "T-1", title: "我的", botId: "b1" };
  const other = { id: "t2", key: "T-2", title: "别的", botId: "b2" };
  state.todos.push(mine, other);
  state.threads.push({ id: "th1", todoId: "t1" }, { id: "th2", todoId: "t2" });
  const run = { id: "r1", todoId: "t1", threadId: "th1", status: "running", startedAt: 500 };
  const denied = runtime.say({ actor: "agent", text: "串门", to: "todo:T-2", agent: { alias: "DE-A" }, run, todo: mine });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /只能往当前任务的会话里说话/);
});

await test("内置 bot 进程内走同一 handler：task_say 形状保持，越权 / Mission 被拒", () => {
  const { runtime, state } = makeRuntime();
  const bot = { id: "b1", name: "PM", capability: "work", projectId: "p1" };
  const todo = { id: "t1", key: "T-1", title: "我的", botId: "b1", projectId: "p1" };
  const other = { id: "t2", key: "T-2", title: "别的", botId: "b2", projectId: "p2" };
  const mission = { id: "t3", key: "M-1", title: "Mission", kind: "mission", botId: "b1" };
  state.bots.push(bot);
  state.todos.push(todo, other, mission);
  state.threads.push({ id: "th1", todoId: "t1" }, { id: "th2", todoId: "t2" }, { id: "th3", todoId: "t3" });

  const ok = runtime.say({ actor: "bot", text: "收到", to: "todo:t1", bot });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.key, "T-1");
  assert.equal(ok.body.delivered, false);
  assert.equal(state.messages.at(-1).content, "〔PM〕收到");

  const denied = runtime.say({ actor: "bot", text: "越权", to: "todo:t2", bot });
  assert.equal(denied.status, 403);
  const m = runtime.say({ actor: "bot", text: "计划", to: "todo:t3", bot });
  assert.equal(m.status, 403);
  assert.match(m.body.error, /Mission/);
});

await test("bot inbox：返回最近收到的执行体回话", () => {
  const { runtime, state } = makeRuntime();
  state.botTurns.push({ botId: "b1", decision: "noted", reply: "做完了", from: "DE-A", createdAt: 10 });
  state.botTurns.push({ botId: "b1", decision: "noted", reply: "还有一处", from: "DE-A", createdAt: 20 });
  const out = runtime.inbox({ actor: "bot", bot: { id: "b1" }, limit: 1 });
  assert.equal(out.status, 200);
  assert.equal(out.body.rows.length, 1);
  assert.equal(out.body.rows[0].text, "还有一处");
});

report("AgentCommands");
