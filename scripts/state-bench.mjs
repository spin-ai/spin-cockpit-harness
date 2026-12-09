#!/usr/bin/env node
/**
 * 状态推送基准：全量 `harness:state`（snapshot）vs 流式 `harness:patch`。
 *
 * 背景：`handleUpdate` 早先每收到一个 ACP chunk 就 `broadcast()` 一次，推的是整份 `snapshot()`。
 * 主进程 → 渲染进程只能走结构化克隆（structuredClone 那一套），所以「一次推送的成本」= 会话长度。
 * 这条基准量的就是这条曲线，以及换成本轮 patch 之后一包多大 / 多贵。
 *
 *   npm run state:bench            # 三种会话规模
 *
 * 只量「推送」这一段，不加载 app、不碰 sqlite：
 *  - snapshot：`structuredClone(state)`（Electron IPC 序列化的下限，实际还要多一点）
 *  - patch：     一路流式 chunk 走 buildStatePatch / mergeStatePatch，再 clone 最终那一包
 */
import { buildStatePatch, mergeStatePatch, STATE_PATCH_FLUSH_MS } from "../electron/state-patch.mjs";

const CHUNKS = 120; // 一条回答大约多少 chunk（≈ 每 2~3 字一个 delta）
const now = 1700000000000;

const message = (i, content) => ({
  id: `m${i}`, threadId: `th${i % 40}`, todoId: null, runId: `r${i % 400}`,
  role: "agent", kind: "text", content, injected: false, createdAt: now + i,
});
const body = (n) => `第 ${n} 段正文：这里模拟真实回答里的中文与技术片段\n\n\`\`\`ts\nexport const x${n} = ${n};\n\`\`\`\n`;
const toolMeta = (n) => ({ title: "bash", status: "done", kind: "execute", hint: `npm test -- ${n}`, output: "x".repeat(1200), family: "bash", statusKind: "done" });

/** 一份接近真实的 state：会话越长，快照越贵 */
function stateOf(counts) {
  const { messages: msgCount, runs, todos } = counts;
  return {
    hosts: [{ id: "h1", name: "本机", kind: "local", caps: ["pty", "fs"] }],
    projects: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: `项目 ${i}`, path: `/tmp/p${i}`, desc: "一句话背景", goal: "目标".repeat(8) })),
    agents: Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, name: `执行体 ${i}`, cli: "dsh", instructions: "角色说明".repeat(10) })),
    todos: Array.from({ length: todos }, (_, i) => ({
      id: `t${i}`, key: `T-${i}`, title: `任务 ${i}`, desc: "背景描述".repeat(12), status: "in_progress",
      acceptance: ["验收一", "验收二"], subtasks: [{ title: "步骤", status: "done" }],
    })),
    runs: Array.from({ length: runs }, (_, i) => ({ id: `r${i}`, todoId: `t${i % todos}`, status: "completed", tokens: 1200 + i, cost: 0.02, result: "产出".repeat(30) })),
    threads: Array.from({ length: 40 }, (_, i) => ({ id: `th${i}`, title: `会话 ${i}`, kind: "chat", digest: "摘要".repeat(20) })),
    messages: Array.from({ length: msgCount }, (_, i) => message(i, body(i).repeat(3))),
    artifacts: Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, todoId: "t1", runId: "r1", kind: "file", title: `f${i}`, ref: `/tmp/f${i}`, deepLink: "x", createdAt: now })),
    events: Array.from({ length: 300 }, (_, i) => ({ id: `e${i}`, ts: now + i, type: "run.tool", text: `run.tool bash done · ${i}` })),
    botTurns: Array.from({ length: 300 }, (_, i) => ({ id: `bt${i}`, botId: `b${i % 10}`, reply: "回复".repeat(20), decision: "answered", createdAt: now + i })),
    approvals: [],
    context: { dataset: "", selection: [] },
    settings: { theme: "system", chatFontSize: 13, terminalScrollback: 5000 },
    summary: { activeRuns: 1, cost: 1.2, tokens: 3000, failures: 0 },
  };
}

/** 一次流式 chunk 会改的东西：正文又长了一段 / 一条工具行 / 一次计划同步 / 两条事件 */
function chunkRows(state, i) {
  return {
    messages: [
      { ...state.messages.at(-1), content: state.messages.at(-1).content + body(i) },
      { ...message(900000 + i, `工具行 ${i}`), kind: "tool", meta: toolMeta(i) },
    ],
    todos: [{ ...state.todos.at(-1), subtasks: [{ title: `步骤 ${i}`, status: "running" }] }],
    events: [
      { id: `e9${i}`, ts: now + i, type: "run.tool", text: `run.tool write ${i}` },
      { id: `e8${i}`, ts: now + i + 1, type: "artifact.created", text: `artifact.created /tmp/f${i}` },
    ],
  };
}

const rowsOf = (patch) => (patch.messages?.length || 0) + (patch.todos?.length || 0) + (patch.events?.length || 0);

function bench(label, counts) {
  const state = stateOf(counts);
  // ① 现状：每个 chunk 一次全量快照（主进程侧要付的克隆成本）
  const fullBytes = JSON.stringify(state).length;
  const t0 = performance.now();
  let cloneMs = 0;
  for (let i = 0; i < CHUNKS; i += 1) {
    const started = performance.now();
    structuredClone(state); // = webContents.send 的序列化下限
    cloneMs += performance.now() - started;
  }
  const t1 = performance.now();
  // ② 现在：同样 120 个 chunk，按 24ms 窗口合并后推 patch
  const windowChunks = Math.max(1, Math.round(STATE_PATCH_FLUSH_MS / 12)); // 一个窗口能装几个 chunk
  let merged = null;
  const patches = [];
  for (let i = 0; i < CHUNKS; i += 1) {
    const patch = buildStatePatch(chunkRows(state, i));
    merged = merged ? mergeStatePatch(merged, patch) : patch;
    if ((i + 1) % windowChunks === 0) { patches.push(merged); merged = null; }
  }
  if (merged) patches.push(merged);
  let patchMs = 0;
  let patchBytes = 0;
  for (const p of patches) {
    const started = performance.now();
    structuredClone(p);
    patchMs += performance.now() - started;
    patchBytes += JSON.stringify(p).length;
  }
  const t2 = performance.now();

  console.log(`\n${label} · ${counts.messages} 条消息 / ${counts.runs} 条 run / ${counts.todos} 个任务`);
  console.log(`  全量快照   ${(fullBytes / 1024 / 1024).toFixed(1)} MB · 每个 chunk 一次 · ${CHUNKS} 次还回答 = ${cloneMs.toFixed(0)} ms`);
  console.log(`  流式 patch ${(patchBytes / patches.length / 1024).toFixed(0)} KB/包 · ${patches.length} 包（${CHUNKS} 个 chunk）· 合计 ${patchMs.toFixed(1)} ms`);
  const fullTotal = fullBytes * CHUNKS;
  console.log(`  提速 ${(cloneMs / Math.max(patchMs, 0.001)).toFixed(0)}×（${(t1 - t0).toFixed(0)} ms vs ${(t2 - t1).toFixed(0)} ms）· IPC 总量 ${(fullTotal / 1024 / 1024).toFixed(1)} MB → ${(patchBytes / 1024).toFixed(0)} KB（${(fullTotal / (patchBytes || 1)).toFixed(0)}× 更少）`);
  console.log(`  包内行数 ${rowsOf(patches[0] || {})} 行/包（同一窗口内的重复行已按 id 合并）`);
}

console.log(`状态推送基准 · ${CHUNKS} 个 chunk 一条回答 · patch 窗口 ${STATE_PATCH_FLUSH_MS}ms`);
bench("新会话", { messages: 200, runs: 40, todos: 20 });
bench("几天下来", { messages: 2000, runs: 200, todos: 80 });
bench("重度使用", { messages: 8000, runs: 400, todos: 200 });
