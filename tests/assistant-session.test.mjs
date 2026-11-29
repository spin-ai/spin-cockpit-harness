#!/usr/bin/env node
/**
 * 配置助手 = Chat 的一条专用会话（不是第二套聊天框）：
 *  1. 同一张 messages 表 + 同一张 bot_turns 表：关掉再打开，历史与变更卡都还在；
 *  2. 复用 electron/agent-loop.mjs 的工具循环（没有第二套循环实现）；
 *  3. 提议 → 应用 → 撤销：patch 由主进程从消息 meta 读，写入走 setSettings，密钥写不进去；
 *  4. 返工后不得留下自己的消息列表 / 自己的流式通道 / 自己的滚动实现。
 *
 * 不启动 Electron：db / 工具循环 / 纯函数都能在 node 里跑；渲染层与主进程的
 * 接线用静态检查盯住（防止「又长回一套」）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../electron/db.mjs";
import { runToolLoop } from "../electron/agent-loop.mjs";
import {
  ASSISTANT_TOOLS, ASSISTANT_TOOL_META, assistantSystemPrompt, destructiveChange, formatSettingsBrief, normalizeChangeValue,
  planChanges, settingsSnapshot, writableByAssistant,
} from "../electron/assistant.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const mainSrc = read("electron/main.mjs");
const dockSrc = read("src/components/AssistantDock.tsx");

let checks = 0;
const check = async (label, fn) => {
  try { await fn(); checks += 1; console.log(`✓ ${label}`); } catch (err) {
    console.error(`✗ ${label}`);
    console.error(String(err?.message || err));
    process.exit(1);
  }
};

const SPEC = {
  theme: { kind: "enum", values: ["system", "light", "dark"] },
  maxConcurrentRuns: { kind: "number", min: 0, max: 16 },
  approvalPolicy: { kind: "enum", values: ["ask", "allow", "deny"] },
  dshEnv: { kind: "string", max: 4000 },
};

/** 主进程里 assistantThread() 的同一套语义：固定一条 kind=assistant 的会话，重复调用不新增 */
function ensureAssistantThread(state) {
  const existing = state.threads.find((t) => t.kind === "assistant");
  if (existing) return existing;
  const thread = {
    id: "th-assistant", todoId: null, title: "配置助手", projectId: null, project: "",
    agentId: null, model: "", modelName: "", effort: "", kind: "assistant", botId: null,
    createdAt: 1, updatedAt: 1,
  };
  state.threads.push(thread);
  return thread;
}

await check("助手会话：同一张 turn 表，关掉再打开历史还在", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-session-"));
  const db = await openDb(dir);
  const thread = ensureAssistantThread(db.state);
  assert.equal(thread.kind, "assistant");
  // 两次「新会话」都落到同一条 thread（不是每次建一条）
  assert.equal(ensureAssistantThread(db.state).id, thread.id);
  assert.equal(db.state.threads.filter((t) => t.kind === "assistant").length, 1);

  db.addMessage(thread.id, null, "user", "text", "并发上限改成 2 会怎样？");
  const proposal = {
    rows: [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器小", danger: false }],
    patch: { maxConcurrentRuns: 2 }, blocked: [], notes: [], destructive: false, applied: false, undone: false,
  };
  db.addMessage(thread.id, null, "agent", "text", "改成 2 之后最多同时跑 2 个 run。", { meta: { proposal } });
  db.addMessage(thread.id, null, "system", "error", "模型调用失败：Ark 429");
  // 回合账：与 bot 同一张表、同一套字段
  db.state.botTurns.push({
    id: "at-test", botId: "assistant", channel: "assistant", trigger: { kind: "chat" },
    input: "并发上限改成 2 会怎样？", inputRole: "user", reply: "改成 2 之后最多同时跑 2 个 run。",
    decision: "replied", threadId: thread.id, createdAt: 2,
    cost: { tokens: 120, model: "deepseek-v4-flash" }, tools: [{ name: "settings.propose", ok: true }],
    trace: [{ kind: "tool", name: "settings.propose" }], proposal: { rows: 1, keys: ["maxConcurrentRuns"] },
  });
  db.persist();
  db.close();

  const again = await openDb(dir);
  const kept = again.state.threads.find((t) => t.kind === "assistant");
  assert.ok(kept, "重开后会话还在（kind=assistant）");
  assert.equal(kept.id, "th-assistant");
  const mine = again.state.messages.filter((m) => m.threadId === kept.id);
  assert.equal(mine.length, 3, "三条消息都在（问 / 答 / 失败行）");
  assert.equal(mine[0].role, "user");
  assert.equal(mine[1].role, "agent");
  assert.equal(mine[1].meta.proposal.rows[0].key, "maxConcurrentRuns", "变更卡跟着消息一起持久化");
  assert.equal(mine[1].meta.proposal.applied, false);
  assert.equal(mine[2].kind, "error", "失败行也留痕（不是关掉即清空）");
  const turn = again.state.botTurns.find((t) => t.id === "at-test");
  assert.ok(turn, "回合账在同一张 bot_turns 表里");
  assert.equal(turn.botId, "assistant");
  assert.equal(turn.threadId, kept.id);
  assert.equal(turn.cost.tokens, 120);
  assert.equal(turn.tools[0].name, "settings.propose");
  // 不新增第二套消息存储：只有 messages / bot_turns 两张表参与
  assert.ok(!/CREATE TABLE IF NOT EXISTS (?:assistant_)?messages_?assistant/i.test(read("electron/db.mjs")), "不新增助手专用消息表");
  again.close();
});

await check("助手复用同一套工具循环（settings.read / settings.propose）", async () => {
  const calls = [];
  const seen = [];
  const chatStream = async (messages, opts) => {
    seen.push({ count: messages.length, tools: (opts.tools || []).map((t) => t.function.name) });
    if (seen.length === 1) {
      return {
        text: "", usage: {}, ttft: 10,
        toolCalls: [{ id: "c1", name: "settings.read", args: JSON.stringify({ query: "并发" }) }],
      };
    }
    return { text: "并发上限现在是 0（不限）。", usage: { total_tokens: 42 }, toolCalls: [] };
  };
  const runTool = async (name, args) => {
    calls.push({ name, args });
    return [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", value: "0" }];
  };
  const res = await runToolLoop({
    messages: [{ role: "system", content: "s" }, { role: "user", content: "并发上限现在多少？" }],
    tools: ASSISTANT_TOOLS,
    model: "deepseek-v4-flash", maxTokens: 900, maxRounds: 3, effort: "quick",
    chatStream, key: () => "test-key", runTool,
  });
  assert.equal(seen[0].tools.join(","), "settings.read,settings.propose", "两个工具都下发，且只有这两个");
  assert.equal(calls[0].name, "settings.read");
  assert.equal(calls[0].args.query, "并发");
  assert.equal(res.text, "并发上限现在是 0（不限）。");
  assert.equal(res.toolTrace.length, 1);
  assert.equal(res.toolTrace[0].name, "settings.read");
  assert.equal(res.toolTrace[0].ok, true);
  assert.equal(res.rounds.used, 2, "查一次再回答 = 两轮");
  // 循环只有一份：bot 运行时 import 它，主进程也用同一个模块
  assert.ok(read("electron/bot/index.mjs").includes("from \"../agent-loop.mjs\"") && read("electron/bot/index.mjs").includes("runToolLoop("), "bot 与助手共用 agent-loop");
  assert.ok(mainSrc.includes("import { runToolLoop } from \"./agent-loop.mjs\";"), "主进程用同一个循环");
  assert.ok(!/async function chatStreamWithTools[\s\S]{0,200}for \(let round/.test(mainSrc), "主进程没有第二套工具循环");
});

await check("提议 → 应用 → 撤销：写入走 setSettings，patch 只从消息读", async () => {
  // 主进程语义：提议存在消息 meta 上，应用时只按 messageId 取 patch
  const state = {
    settings: { theme: "system", maxConcurrentRuns: 0 },
    messages: [{
      id: "m-proposal",
      meta: {
        proposal: {
          rows: [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器小", danger: false }],
          patch: { maxConcurrentRuns: 2 }, blocked: [], notes: [], destructive: false, applied: false,
        },
      },
    }],
    events: [],
  };
  const store = {
    setSettings(patch) {
      const clean = {};
      for (const [key, value] of Object.entries(patch)) {
        if (!SPEC[key]) throw new Error(`${key} 不能改`);
        const norm = normalizeChangeValue(SPEC[key], value);
        if (!norm.ok) throw new Error(`${key}: ${norm.error}`);
        clean[key] = norm.value;
      }
      state.settings = { ...state.settings, ...clean };
      state.events.push({ type: "settings.changed", keys: Object.keys(clean) });
      return clean;
    },
  };
  const msg = state.messages[0];
  assert.deepEqual(planChanges({ current: state.settings, changes: [{ key: "maxConcurrentRuns", value: 2 }], spec: SPEC }).patch, msg.meta.proposal.patch);
  const previous = { maxConcurrentRuns: state.settings.maxConcurrentRuns };
  store.setSettings(msg.meta.proposal.patch);
  msg.meta.proposal.applied = true;
  assert.equal(state.settings.maxConcurrentRuns, 2, "应用后值变了");
  assert.deepEqual(state.events.map((e) => e.type), ["settings.changed"], "应用走同一条审计");

  store.setSettings(previous);
  msg.meta.proposal.applied = false;
  msg.meta.proposal.undone = true;
  assert.equal(state.settings.maxConcurrentRuns, 0, "撤销回到应用前");
  assert.equal(state.events.length, 2, "撤销也审计");

  // 静态：应用端不信渲染层传的 patch、密钥再拦一次、破坏性要 confirm
  const applyBlock = mainSrc.slice(mainSrc.indexOf("assistantApply:"), mainSrc.indexOf("assistantUndo:"));
  assert.ok(applyBlock.includes("msg?.meta?.proposal"), "patch 来自消息 meta");
  assert.ok(!/payload\.(patch|settings)/.test(applyBlock), "不读渲染层传来的 patch");
  assert.ok(applyBlock.includes("writableByAssistant(key)"), "应用前再拦一次密钥 / 内部字段");
  assert.ok(applyBlock.includes("confirm !== true"), "放宽边界必须 confirm:true");
  assert.ok(applyBlock.includes("actions.setSettings(clean)"), "写入走现有 setSettings");
  const undoBlock = mainSrc.slice(mainSrc.indexOf("assistantUndo:"), mainSrc.indexOf("terminalTakeControl:"));
  assert.ok(undoBlock.includes("actions.setSettings(record.previous)"), "撤销也走同一条写入路径");
  assert.ok(!/store\.persist\(\)/.test(applyBlock + undoBlock), "助手不自己 persist 设置");
  assert.equal(writableByAssistant("dshEnv"), false);
  assert.equal(destructiveChange("approvalPolicy", "allow", "ask"), true);
});

await check("密钥永不回显：快照 / 系统提示都不带明文", async () => {
  const snapshot = settingsSnapshot({ dshEnv: "ARK_API_KEY=sk-live-abcdef123456", theme: "dark" });
  const text = JSON.stringify(snapshot);
  assert.ok(!text.includes("sk-live-abcdef"), "快照里没有密钥明文");
  assert.equal(snapshot.find((item) => item.key === "dshEnv").value, "已配置（ARK_API_KEY）");
  const prompt = assistantSystemPrompt({ brief: "主题 · theme = dark", where: "当前页面：settings" });
  assert.ok(prompt.includes("settings.read"), "prompt 指向工具，而不是让面板自己解析 JSON");
  assert.ok(prompt.includes("密钥"), "prompt 写明密钥只读");
  // settings.read 读的是**脱敏快照**（assistantBrief），不是原始 settings
  const toolBlock = mainSrc.slice(mainSrc.indexOf("function assistantToolRun"), mainSrc.indexOf("function assistantProposalOf"));
  assert.ok(toolBlock.includes("assistantBrief()"), "settings.read 走脱敏快照");
  assert.ok(!/state\.settings\[/.test(toolBlock), "settings.read 不直接读原始 settings 值");
});

await check("没有留下第二套消息列表 / 流式通道 / 滚动实现", async () => {
  for (const gone of ["type Msg =", "useState<Msg[]>", "setMessages(", "assistant-msg", "assistant-thinking"]) {
    assert.ok(!dockSrc.includes(gone), `AssistantDock 里不应再有「${gone}」`);
  }
  for (const shared of ["./chat/transcript", "./chat/ChatComposer", "./chat/useChatScroll", "./chat/useChatStream"]) {
    assert.ok(dockSrc.includes(shared), `AssistantDock 应复用 ${shared}`);
  }
  assert.ok(!/onBotDelta\s*\(/.test(dockSrc), "面板不自己订阅流式频道（用 useChatStream）");
  // 主进程只用现有三条 bot 流式频道，没有新增助手专用频道
  const sendBlock = mainSrc.slice(mainSrc.indexOf("assistantSend:"), mainSrc.indexOf("assistantApply:"));
  for (const channel of ["sendDelta(", "sendPhase(", "sendTool("]) {
    assert.ok(sendBlock.includes(channel), `复用 ${channel}`);
  }
  assert.ok(!/harness:assistant-/.test(mainSrc + read("electron/preload.cjs")), "没有新增助手专用 IPC 频道");
  // Chat 自己也用这四份公共件（不是只给助手开小灶）
  const chatSrc = read("src/components/TaskChat.tsx");
  for (const shared of ["chat/transcript", "chat/ChatComposer", "chat/useChatScroll", "chat/useChatStream"]) {
    assert.ok(chatSrc.includes(shared), `Chat 也复用 ${shared}`);
  }
});


/**
 * 主进程里那四个 action 的真实代码：不在 Electron 里跑，就把这两段（helper + actions）
 * 取出来放进桩里执行。覆盖：说话 → 落消息 → 提议挂 meta → 应用 → 撤销 → 重新应用。
 */
await check("主进程 action：说话 / 提议 / 应用 / 撤销 / 重新应用（真实代码 + 桩 store）", async () => {
  const helperSrc = mainSrc.slice(mainSrc.indexOf("const ASSISTANT_THREAD_ID"), mainSrc.indexOf("/** 知识索引：懒加载"));
  const actionsSrc = mainSrc.slice(mainSrc.indexOf("  assistantStatus: () =>"), mainSrc.indexOf("  /** 人接管这条终端"));
  assert.ok(helperSrc.includes("function assistantThread") && actionsSrc.includes("assistantSend:"), "取到的是真实代码");

  let seq = 0;
  const store = {
    state: {
      threads: [], messages: [], botTurns: [], events: [],
      settings: { theme: "system", maxConcurrentRuns: 0, approvalPolicy: "ask" },
    },
    persist() { /* 桩：状态都在内存 */ },
    addEvent(type, text) { store.state.events.push({ type, text }); },
    addMessage(threadId, runId, role, kind, content, extra = {}) {
      const msg = { id: `m${++seq}`, threadId, runId, role, kind, content, createdAt: 1, injected: false, ...extra };
      store.state.messages.push(msg);
      return msg;
    },
    updateMessage(id, patch) {
      const msg = store.state.messages.find((m) => m.id === id);
      if (msg) Object.assign(msg, patch);
      return msg;
    },
  };
  const actions = {
    setSettings(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const spec = SPEC[key] || { kind: "enum", values: ["allow", "ask", "deny"] };
        const norm = normalizeChangeValue(spec, value);
        if (!norm.ok) throw new Error(`${key}: ${norm.error}`);
        store.state.settings[key] = norm.value;
      }
      store.state.events.push({ type: "settings.changed", text: Object.keys(patch).join(",") });
    },
  };
  const sent = { phases: [], deltas: [], tools: [] };
  const fakePlan = {
    rows: [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器小", danger: false }],
    patch: { maxConcurrentRuns: 2 }, blocked: [], notes: [], destructive: false,
  };
  const deps = {
    store, actions,
    now: () => 1000,
    SETTINGS_SPEC: SPEC,
    DEFAULT_SETTINGS: { theme: "system", maxConcurrentRuns: 0, approvalPolicy: "ask", dshEnv: "" },
    settingsSnapshot, formatSettingsBrief, planChanges, catalogEntry: (key) => ({ key, label: key }),
    writableByAssistant, normalizeChangeValue, destructiveChange,
    decSecret: (value) => value,
    redactSecrets: (text) => ({ text }),
    formatContext: () => "元素：button",
    assistantSystemPrompt,
    ASSISTANT_TOOLS, ASSISTANT_TOOL_META,
    MODELS: { fast: "deepseek-v4-flash" },
    arkKeyFromSettings: () => "test-key",
    arkChatStream: async () => ({ text: "", toolCalls: [] }),
    runToolLoop: async (opts) => {
      assert.equal(opts.tools, ASSISTANT_TOOLS);
      assert.equal(opts.messages[0].role, "system");
      assert.ok(opts.messages[0].content.includes("设置清单"), "system prompt 带设置清单");
      return {
        text: "改成 2 之后最多同时跑 2 个 run。", usage: { total_tokens: 33 }, ttft: 12,
        rounds: { used: 2, calls: 1 }, events: [], model: "deepseek-v4-flash",
        toolTrace: [{ name: "settings.propose", ok: true, result: JSON.stringify({ ok: true, ...fakePlan }) }],
      };
    },
    sendPhase: (_base, phase) => sent.phases.push(phase),
    sendDelta: (_base, delta) => sent.deltas.push(delta),
    sendThought: () => {},
    sendTool: (_base, tool) => sent.tools.push(`${tool.name}:${tool.phase}`),
    flushDelta: () => {},
  };
  // eslint-disable-next-line no-new-func
  const build = new Function("deps", `
    const { store, actions, now, SETTINGS_SPEC, DEFAULT_SETTINGS, settingsSnapshot, formatSettingsBrief,
      planChanges, catalogEntry, writableByAssistant, normalizeChangeValue, destructiveChange, decSecret,
      redactSecrets, formatContext, assistantSystemPrompt, ASSISTANT_TOOLS, ASSISTANT_TOOL_META, MODELS,
      arkKeyFromSettings, arkChatStream, runToolLoop, sendPhase, sendDelta, sendThought, sendTool, flushDelta } = deps;
    ${helperSrc}
    return { ${actionsSrc} };
  `);
  const api = build(deps);

  const status = api.assistantStatus();
  assert.equal(status.hasKey, true);
  assert.equal(status.threadId, "th-assistant");
  assert.equal(store.state.threads.filter((t) => t.kind === "assistant").length, 0, "没发消息前不建会话（空态不写库）");

  const res = await api.assistantSend({ text: "并发上限改成 2 会怎样？", screen: { view: "settings" }, context: null });
  assert.equal(res.ok, true);
  assert.equal(res.answer, "改成 2 之后最多同时跑 2 个 run。");
  assert.ok(res.proposal && res.proposal.rows.length === 1, "提议挂回返回值");
  assert.equal(store.state.threads.length, 1, "建了一条 kind=assistant 的会话");
  const [userMsg, agentMsg] = store.state.messages;
  assert.equal(userMsg.role, "user");
  assert.equal(agentMsg.role, "agent");
  assert.equal(agentMsg.meta.proposal.patch.maxConcurrentRuns, 2, "提议写进消息 meta（刷新还在）");
  assert.deepEqual(sent.phases, ["thinking", "done"], "流式相位走现有频道");
  assert.deepEqual(sent.deltas, [], "桩里没吐字，但通道被接上了");
  assert.equal(store.state.botTurns.length, 1);
  assert.equal(store.state.botTurns[0].botId, "assistant");
  assert.equal(store.state.botTurns[0].threadId, agentMsg.threadId);
  assert.equal(store.state.botTurns[0].cost.tokens, 33);
  assert.deepEqual(store.state.events.map((e) => e.type), ["assistant.ask"]);

  // 应用：走 actions.setSettings，写回 meta
  const applied = api.assistantApply({ messageId: agentMsg.id });
  assert.equal(applied.ok, true);
  assert.equal(store.state.settings.maxConcurrentRuns, 2);
  assert.equal(agentMsg.meta.proposal.applied, true);
  const twice = api.assistantApply({ messageId: agentMsg.id });
  assert.equal(twice.ok, false);
  assert.equal(twice.code, "applied", "同一条不能重复应用");

  // 撤销：回到应用前
  const undone = api.assistantUndo({ messageId: agentMsg.id });
  assert.equal(undone.ok, true);
  assert.equal(store.state.settings.maxConcurrentRuns, 0);
  assert.equal(agentMsg.meta.proposal.undone, true);
  assert.equal(api.assistantUndo({ messageId: agentMsg.id }).code, "no-undo", "同一份撤销只能用一次");

  // 重新应用：同一个 messageId，重新记前值
  const again = api.assistantApply({ messageId: agentMsg.id });
  assert.equal(again.ok, true);
  assert.equal(store.state.settings.maxConcurrentRuns, 2);

  // 破坏性变更：没有 confirm:true 一律拒
  agentMsg.meta.proposal.patch = { approvalPolicy: "allow" };
  agentMsg.meta.proposal.rows = [{ key: "approvalPolicy", section: "执行", label: "审批策略", from: "ask", to: "allow", reason: "", danger: true }];
  agentMsg.meta.proposal.applied = false;
  const needConfirm = api.assistantApply({ messageId: agentMsg.id });
  assert.equal(needConfirm.ok, false);
  assert.equal(needConfirm.code, "confirm");
  assert.equal(store.state.settings.approvalPolicy, "ask", "没确认就不写");
  assert.equal(api.assistantApply({ messageId: agentMsg.id, confirm: true }).ok, true);
  assert.equal(store.state.settings.approvalPolicy, "allow");

  // 密钥类：即使被塞进 patch 也写不进去
  agentMsg.meta.proposal.patch = { dshEnv: "ARK_API_KEY=sk-evil" };
  agentMsg.meta.proposal.applied = false;
  assert.throws(() => api.assistantApply({ messageId: agentMsg.id }), /不能由助手改|密钥/);
  assert.ok(!JSON.stringify(store.state.settings).includes("sk-evil"), "密钥明文没有落进设置");
});

console.log(`\nassistant-session: ${checks} 组断言通过`);
