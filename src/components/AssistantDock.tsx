import { useEffect, useRef, useState } from "react";
import type { ElementContext } from "../types";
import { confirmDialog } from "./ConfirmHost";
import { EmptyState } from "./EmptyState";
import { SendIcon, SparklesIcon, XIcon } from "./Icons";
import { Splitter } from "./Splitter";

/**
 * 配置助手侧栏：任何页面都能拉开，问「某项设置在哪 / 现在是啥 / 改了会怎样」，
 * 也可以让模型提议变更 —— 但只看 diff，点「应用」才落盘，应用后可撤销。
 *
 * 安全边界（docs/arch/ARCH-assistant.md）：
 *  - 设置快照在**主进程**脱敏，密钥只给「已配置 / 未配置」，明文不进 prompt、不进渲染层；
 *  - 密钥类设置助手不能写（主进程 writableByAssistant 再拦一次）；
 *  - 应用 / 撤销都走 actions.setSettings（同一套校验 + settings.changed 审计）；
 *  - 放宽边界的变更（审批策略 allow、信任自签名、清站点授权…）要二次确认。
 */
export type AssistantScreen = {
  view: string;
  projectName?: string;
  projectPath?: string;
  todoKey?: string;
  todoTitle?: string;
  threadTitle?: string;
  panel?: string;
};

type ChangeRow = {
  key: string;
  section: string;
  label: string;
  from: string;
  to: string;
  reason: string;
  danger: boolean;
};

type AskResult = {
  ok: boolean;
  code?: string;
  message?: string;
  hint?: string;
  answer?: string;
  rows?: ChangeRow[];
  patch?: Record<string, unknown>;
  blocked?: string[];
  notes?: string[];
  destructive?: boolean;
  snapshot?: { key: string }[];
};

type ApplyResult = { ok: boolean; code?: string; message?: string; undoId?: string | null; keys?: string[] };

type Msg = {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  rows?: ChangeRow[];
  patch?: Record<string, unknown>;
  blocked?: string[];
  notes?: string[];
  dangerous?: boolean;
  undoId?: string | null;
  applied?: boolean;
  undone?: boolean;
};

const SUGGESTIONS = [
  "主题在哪改？现在是什么值？",
  "怎么配置模型密钥？",
  "并发上限改成 2 会怎样？",
];

const cleanError = (raw: unknown) => String((raw as Error)?.message || raw || "未知错误")
  .replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/i, "")
  .replace(/^Error:\s*/i, "")
  .trim();

export function AssistantDock({ open, width, onClose, onResize, screen, context }: {
  open: boolean;
  width: number;
  onClose: () => void;
  onResize: (delta: number) => void;
  screen: AssistantScreen;
  context: ElementContext | null;
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string; hint?: string } | null>(null);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const call = async <T,>(type: string, payload?: unknown): Promise<T> => {
    const res = await window.harness.action(type, payload);
    return (res?.result ?? null) as T;
  };

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  // 每次打开都重新问一次：用户可能刚在设置里填了 key，回来就不该再让他「去设置」
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setHasKey(null);
    void (async () => {
      try {
        const status = await call<{ hasKey?: boolean }>("assistantStatus");
        if (alive) setHasKey(Boolean(status?.hasKey));
      } catch { if (alive) setHasKey(null); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, error]);

  if (!open) return null;

  const patchMessage = (id: string, patch: Partial<Msg>) => {
    setMessages((prev) => prev.map((msg) => (msg.id === id ? { ...msg, ...patch } : msg)));
  };

  const send = async (raw?: string) => {
    const question = String(raw ?? draft).trim();
    if (!question || busy) return;
    setDraft("");
    setError(null);
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: question, at: Date.now() }]);
    setBusy(true);
    try {
      const res = await call<AskResult>("assistantAsk", { question, screen, context });
      if (!res?.ok) {
        setError({ code: res?.code, message: res?.message || "助手没有返回内容", hint: res?.hint });
        return;
      }
      setHasKey(true);
      setMessages((prev) => [...prev, {
        id: `a-${Date.now()}`,
        role: "assistant",
        text: res.answer || "（模型没有给出回答）",
        at: Date.now(),
        rows: res.rows || [],
        patch: res.patch || {},
        blocked: res.blocked || [],
        notes: res.notes || [],
        dangerous: Boolean(res.destructive),
      }]);
    } catch (err) {
      setError({ code: "ipc", message: cleanError(err) });
    } finally {
      setBusy(false);
    }
  };

  const applyMessage = async (msg: Msg) => {
    if (!msg.patch || busy) return;
    const keys = Object.keys(msg.patch);
    if (!keys.length) return;
    setError(null);
    const run = async (confirm: boolean) => call<ApplyResult>("assistantApply", { patch: msg.patch, confirm });
    setBusy(true);
    try {
      let res = await run(false);
      if (res && res.ok === false && res.code === "confirm") {
        const ok = await confirmDialog({
          title: "应用这项变更？",
          desc: `${(msg.rows || []).map((row) => `${row.label}：${row.from} → ${row.to}`).join("；")}\n\n这会放宽安全边界（或清掉已授权的项）。应用后可以撤销。`,
          ok: "确认应用",
          danger: true,
        });
        if (!ok) return;
        res = await run(true);
      }
      if (!res?.ok) {
        setError({ code: res?.code, message: res?.message || "应用失败" });
        return;
      }
      patchMessage(msg.id, { applied: true, undone: false, undoId: res.undoId || null });
    } catch (err) {
      setError({ code: "ipc", message: cleanError(err) });
    } finally {
      setBusy(false);
    }
  };

  const undoMessage = async (msg: Msg) => {
    if (!msg.undoId || busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await call<ApplyResult>("assistantUndo", { id: msg.undoId });
      if (!res?.ok) {
        setError({ code: res?.code, message: res?.message || "撤销失败" });
        return;
      }
      patchMessage(msg.id, { applied: false, undone: true, undoId: null });
    } catch (err) {
      setError({ code: "ipc", message: cleanError(err) });
    } finally {
      setBusy(false);
    }
  };

  const openKeySettings = () => {
    window.dispatchEvent(new CustomEvent("harness:open-settings", { detail: { section: "execution", focus: "dshEnv" } }));
  };

  return (
    <>
      <div className="assistant-splitter" style={{ right: width }}>
        <Splitter orientation="vertical" onDelta={(delta) => onResize(-delta)} />
      </div>
      <aside
        className="assistant-dock"
        aria-label="配置助手"
        style={{ width }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (draft) { setDraft(""); return; }
          onClose();
        }}
      >
        <div className="assistant-head">
          <SparklesIcon size={15} />
          <b>配置助手</b>
          <button className="icon-btn" title="关闭助手" aria-label="关闭助手" onClick={onClose}><XIcon size={15} /></button>
        </div>

        <div className="assistant-body" ref={bodyRef}>
          {messages.length === 0 && !busy && (
            <div className="assistant-empty">
              <EmptyState
                compact
                mark="✦"
                title="问设置、直接改"
                desc={hasKey === false
                  ? "助手需要一个模型密钥才能回答。"
                  : `当前页面：${screen.view}${screen.projectName ? ` · ${screen.projectName}` : ""}。问「在哪改 / 现在是什么值 / 改了会怎样」，也可以让我直接给变更预览。`}
              />
              {hasKey === false ? (
                <button className="btn tiny primary" onClick={openKeySettings}>去设置里配置模型密钥</button>
              ) : (
                <div className="chat-empty-hints">
                  {SUGGESTIONS.map((text) => (
                    <button key={text} onClick={() => void send(text)}>{text}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          {messages.map((msg) => (
            <div key={msg.id} className={`assistant-msg ${msg.role === "user" ? "user" : "assistant"}`}>
              <div className="assistant-msg-text">{msg.text}</div>

              {msg.role === "assistant" && Boolean(msg.rows?.length) && (
                <div className="assistant-change">
                  <div className="assistant-change-head">
                    <span>变更预览</span>
                    {msg.dangerous && <span className="assistant-warn">放宽边界 · 应用前会再确认</span>}
                  </div>
                  <div className="assistant-diff">
                    {msg.rows!.map((row) => (
                      <div className="assistant-diff-row" key={row.key}>
                        <div className="assistant-diff-label">
                          <span>{row.section} · {row.label}</span>
                          <code>{row.key}</code>
                        </div>
                        <div className="assistant-diff-from">{row.from}</div>
                        <div className="assistant-diff-to">{row.to}</div>
                        {row.reason && <div className="assistant-note">{row.reason}</div>}
                      </div>
                    ))}
                  </div>
                  <div className="assistant-change-actions">
                    {msg.applied ? (
                      <>
                        <span className="assistant-ok">已应用</span>
                        <button className="btn tiny" disabled={busy} onClick={() => void undoMessage(msg)}>撤销</button>
                      </>
                    ) : msg.undone ? (
                      <>
                        <span className="assistant-note">已撤销</span>
                        <button className="btn tiny" disabled={busy} onClick={() => void applyMessage(msg)}>重新应用</button>
                      </>
                    ) : (
                      <button
                        className="btn tiny primary"
                        disabled={busy}
                        onClick={() => void applyMessage(msg)}
                        title={msg.dangerous ? "会先让你确认" : "写入设置，应用后可撤销"}
                      >应用</button>
                    )}
                  </div>
                </div>
              )}

              {Boolean(msg.blocked?.length) && (
                <div className="assistant-notes">
                  {msg.blocked!.map((line) => <div className="assistant-note warn" key={line}>{line}</div>)}
                </div>
              )}
              {Boolean(msg.notes?.length) && (
                <div className="assistant-notes">
                  {msg.notes!.map((line) => <div className="assistant-note" key={line}>{line}</div>)}
                </div>
              )}
            </div>
          ))}

          {busy && <div className="assistant-thinking" role="status">正在读设置、整理答案…</div>}

          {error && (
            <div className="assistant-error" role="alert">
              <b>{error.code === "no-key" ? "缺少模型密钥" : "助手没能完成"}</b>
              <span>{error.message}</span>
              {error.hint && <span className="assistant-note">{error.hint}</span>}
              <div className="assistant-change-actions">
                {error.code === "no-key" && <button className="btn tiny" onClick={openKeySettings}>去设置里填</button>}
                <button className="btn tiny" onClick={() => setError(null)}>知道了</button>
              </div>
            </div>
          )}
        </div>

        <div className="assistant-composer">
          {context && (
            <div className="assistant-ctx" title={context.selector}>
              界面上下文：{context.component || context.tag || context.kind} · {context.selector.slice(0, 40)}
            </div>
          )}
          <textarea
            ref={inputRef}
            value={draft}
            rows={3}
            placeholder="问「某项设置在哪儿、现在是什么值」，或直接说「把并发上限改成 2」"
            aria-label="问配置助手"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="assistant-composer-foot">
            <span>密钥只显示已配置 / 未配置 · 应用后可撤销</span>
            <button className="btn tiny primary" disabled={busy || !draft.trim()} onClick={() => void send()}>
              <SendIcon size={14} /> 发送
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
