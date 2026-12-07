/**
 * 小A同学（全局助手）的隔离预览入口（只给 scripts/preview-assistant.mjs 用，不进正式构建）。
 *
 * 面板现在是 Chat 的一条专用会话：消息来自 state.messages（threads.kind = "assistant"），
 * 流式走 harness:bot-delta / bot-tool / bot-phase。这里用一个内存 store + 假事件总线
 * 复刻主进程那三条频道，所以预览能验证「历史来自消息表」「流式」「提议 → 应用 → 撤销」，
 * 而不需要 Electron、也不碰用户数据。
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { State } from "./types";
import { AssistantDock } from "./components/AssistantDock";
import "./styles.css";
import "./wiki.css";
import "./design-system.css";

const params = new URLSearchParams(location.search);
const mode = params.get("state") || "ok"; // ok | loading | error | nokey | history
document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";

type Msg = {
  id: string; threadId: string; todoId: null; runId: null; role: string; kind: string;
  content: string; injected: boolean; meta?: Record<string, unknown> | null;
  createdAt: number; supersededBy?: string | null;
};

const THREAD = {
  id: "th-assistant", todoId: null, title: "小A同学", projectId: null, project: "",
  agentId: null, kind: "assistant" as const, botId: null, createdAt: Date.now(), updatedAt: Date.now(),
};

const ANSWER_THEME = "主题在「设置 → 外观 → 主题」，现在是 system（跟随系统）。改成 dark 会立刻换肤，不用重启。";
const ANSWER_CONCURRENCY = "全局并发上限在「设置 → 执行 → 全局并发上限」。现在是 0（不限），改成 2 之后最多同时跑 2 个 run，其余的排队。";

/** 历史态（`?state=history`）：刷新后仍能看到上一轮问答与它上面的变更卡 */
const historyMessages: Msg[] = [
  { id: "m1", threadId: THREAD.id, todoId: null, runId: null, role: "user", kind: "text", content: "主题在哪改？", injected: false, createdAt: Date.now() - 120000 },
  { id: "m2", threadId: THREAD.id, todoId: null, runId: null, role: "agent", kind: "text", content: ANSWER_THEME, injected: false, createdAt: Date.now() - 118000 },
  { id: "m3", threadId: THREAD.id, todoId: null, runId: null, role: "user", kind: "text", content: "并发上限改成 2 会怎样？", injected: false, createdAt: Date.now() - 90000 },
  {
    id: "m4", threadId: THREAD.id, todoId: null, runId: null, role: "agent", kind: "text",
    content: ANSWER_CONCURRENCY, injected: false, createdAt: Date.now() - 88000,
    meta: {
      proposal: {
        rows: [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器只有 8G 内存，先限两个", danger: false }],
        patch: { maxConcurrentRuns: 2 }, blocked: [], notes: [], destructive: false,
      },
    },
  },
];

const initialMessages = (): Msg[] => (mode === "history" ? historyMessages.map((m) => ({ ...m })) : []);

/** 流式事件总线：复刻 preload 暴露的三条频道（按 botId 分片） */
type Delta = (payload: { botId: string; delta: string }) => void;
type Tool = (payload: { botId: string; name: string; phase: "start" | "done" }) => void;
type Phase = (payload: { botId: string; phase: "thinking" | "tool" | "done" }) => void;
const listeners = { delta: [] as Delta[], tool: [] as Tool[], phase: [] as Phase[] };
const emitDelta = (botId: string, delta: string) => listeners.delta.forEach((cb) => cb({ botId, delta }));
const emitTool = (botId: string, name: string, phase: "start" | "done") => listeners.tool.forEach((cb) => cb({ botId, name, phase }));
const emitPhase = (botId: string, phase: "thinking" | "tool" | "done") => listeners.phase.forEach((cb) => cb({ botId, phase }));
const on = <T,>(list: T[], cb: T) => { list.push(cb); return () => { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); }; };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

createRoot(document.getElementById("root")!).render(<Preview />);

function Preview() {
  const [messages, setMessages] = useState<Msg[]>(initialMessages);
  const append = (message: Msg) => setMessages((prev) => [...prev, message]);
  const patchMeta = (id: string, proposal: Record<string, unknown>) => setMessages((prev) => prev.map((m) => (
    m.id === id && m.meta?.proposal
      ? { ...m, meta: { ...m.meta, proposal: { ...(m.meta.proposal as Record<string, unknown>), ...proposal } } }
      : m
  )));

  const act = async (type: string, payload?: unknown) => {
    const body = (payload || {}) as { text?: string; messageId?: string; confirm?: boolean };
    if (type === "assistantStatus") return { hasKey: mode !== "nokey", model: "deepseek-v4-flash", threadId: THREAD.id };
    if (type === "assistantSend") {
      const text = String(body.text || "").trim();
      if (text) append({ id: `u${Date.now()}`, threadId: THREAD.id, todoId: null, runId: null, role: "user", kind: "text", content: text, injected: false, createdAt: Date.now() });
      if (mode === "loading") return new Promise(() => { /* 永远不返回：验证加载态 */ });
      if (mode === "nokey") {
        append({ id: `s${Date.now()}`, threadId: THREAD.id, todoId: null, runId: null, role: "system", kind: "error", content: "还没有配置模型密钥，助手没法回答。设置 → 执行 → 模型密钥 / 环境变量里加一行 ARK_API_KEY=…", injected: false, createdAt: Date.now() });
        return { ok: false, code: "no-key", message: "还没有配置模型密钥，助手没法回答", hint: "设置 → 执行 → 模型密钥 / 环境变量" };
      }
      if (mode === "error") {
        append({ id: `s${Date.now()}`, threadId: THREAD.id, todoId: null, runId: null, role: "system", kind: "error", content: "助手没能完成：模型调用失败：Ark 429", injected: false, createdAt: Date.now() });
        return { ok: false, code: "model", message: "模型调用失败：Ark 429" };
      }
      // 流式：先 thinking，再逐段 delta，中间报一次工具（settings.read / settings.propose）
      emitPhase("assistant", "thinking");
      emitTool("assistant", "settings.read", "start");
      await sleep(120);
      emitTool("assistant", "settings.read", "done");
      const wantChange = /并发/.test(text);
      const answer = wantChange ? ANSWER_CONCURRENCY : ANSWER_THEME;
      for (const chunk of answer.match(/.{1,8}/g) || []) { emitDelta("assistant", chunk); await sleep(12); }
      const proposal = wantChange
        ? {
          rows: [{ key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器只有 8G 内存，先限两个", danger: false }],
          patch: { maxConcurrentRuns: 2 }, blocked: [], notes: [], destructive: false,
        }
        : null;
      append({
        id: `a${Date.now()}`, threadId: THREAD.id, todoId: null, runId: null, role: "agent", kind: "text",
        content: answer, injected: false, createdAt: Date.now(),
        ...(proposal ? { meta: { proposal } } : {}),
      });
      emitPhase("assistant", "done");
      return { ok: true, answer, proposal };
    }
    if (type === "assistantApply") {
      // 渲染层只传消息 id：patch 由主进程从这条消息读（预览里同样只记 id）
      (window as unknown as { __applied?: unknown }).__applied = { messageId: body.messageId, confirm: Boolean(body.confirm) };
      patchMeta(String(body.messageId || ""), { applied: true, undone: false, appliedAt: Date.now() });
      return { ok: true, keys: ["maxConcurrentRuns"], undoId: String(body.messageId || "") };
    }
    if (type === "assistantUndo") {
      (window as unknown as { __undone?: unknown }).__undone = { messageId: body.messageId };
      patchMeta(String(body.messageId || ""), { applied: false, undone: true, undoneAt: Date.now() });
      return { ok: true, keys: ["maxConcurrentRuns"] };
    }
    return {};
  };

  const state = {
    threads: [THREAD],
    messages,
  } as unknown as State;

  return (
    <div className="app assistant-open" style={{ "--assistant-w": "420px" } as React.CSSProperties}>
      <div className="main" style={{ gridTemplateColumns: "1fr" }}>
        <div className="wide">
          <h1 style={{ fontSize: 22, margin: 0 }}>工作台占位</h1>
          <p className="tiny muted">预览里这里代表当前页面（终端 / 设置 / 项目…）。助手是抽屉，不切换页面。</p>
        </div>
      </div>
      <AssistantDock
        open
        width={420}
        onClose={() => { /* 预览里关了就没得看，保持常开 */ }}
        onResize={() => { /* 拖拽在真实应用里验证 */ }}
        screen={{ view: "settings", projectName: "演示项目", projectPath: "/tmp/ws" }}
        context={null}
        state={state}
        act={act}
        now={Date.now()}
      />
    </div>
  );
}

(window as unknown as { harness: Record<string, unknown> }).harness = {
  action: (type: string, payload?: unknown) => Promise.resolve({ ok: true, result: null, type, payload }),
  onBotDelta: (cb: Delta) => on(listeners.delta, cb),
  onBotTool: (cb: Tool) => on(listeners.tool, cb),
  onBotPhase: (cb: Phase) => on(listeners.phase, cb),
  clipboardWrite: () => Promise.resolve(),
};
