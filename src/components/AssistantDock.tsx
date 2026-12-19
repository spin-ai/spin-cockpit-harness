import { useEffect, useMemo, useRef, useState } from "react";
import type { ElementContext, Message, State } from "../types";
import { EmptyState } from "./EmptyState";
import { ArrowUpRightIcon, XIcon } from "./Icons";
import { Splitter } from "./Splitter";
import { ChatComposer } from "./chat/ChatComposer";
import { useComposerHistory } from "./chat/useComposerHistory";
import { ChatMessage, RichText, copyText } from "./chat/transcript";
import { useChatScroll } from "./chat/useChatScroll";
import { useChatStream } from "./chat/useChatStream";
import { SettingsProposalCard, type SettingsProposal } from "./SettingsProposal";
import { useT } from "../i18n";

type Act = (type: string, payload?: unknown) => Promise<any>;

/**
 * 小A同学侧栏：任何页面都能拉开。它是全局助手（原「小A同学」）：讲页面 / 用法 /
 * 设置，也能对设置给出变更预览 —— 只看 diff，点「应用」才落盘，应用后可撤销。
 *
 * 它是 Chat 的一条**专用会话**，不是第二套聊天框：
 *  - 消息来自 `state.messages`（threads.kind = "assistant"），关掉再打开还在；
 *  - 流式用 `useChatStream`（harness:bot-delta / bot-tool / bot-phase），没有独立通道；
 *  - 渲染用 `chat/transcript` 的 ChatMessage / RichText（同字号、同气泡、同行高）；
 *  - 滚动与「N 条新消息」用 `useChatScroll`，composer 用 `ChatComposer`。
 *
 * 安全边界（docs/arch/ARCH-assistant.md）：
 *  - 设置快照在**主进程**脱敏，密钥只给「已配置 / 未配置」，明文不进 prompt、不进渲染层；
 *  - 密钥类设置助手不能写（主进程 writableByAssistant 再拦一次）；
 *  - 应用 / 撤销都走 actions.setSettings（同一套校验 + settings.changed 审计），
 *    patch 由主进程从这条消息的 meta 里读，界面传不了值；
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

type Status = { hasKey?: boolean; model?: string; threadId?: string };

const SUGGESTIONS = [
  "主题在哪改？现在是什么值？",
  "项目页怎么用？",
  "把主题改成暗色",
];

const ASSISTANT_BOT_ID = "assistant";

const SETTINGS_SECTIONS: Record<string, string> = {
  通用: "general", 外观: "appearance", 执行: "execution", 主机: "hosts",
  终端: "terminal", 预览: "preview", 即时通信: "im", 统计: "stats",
  插件: "plugins", 数据: "data", 快捷键: "shortcuts", 说明: "about",
};
const SETTINGS_FOCUS: Record<string, string> = {
  主题: "theme", 界面语言: "uiLanguage", 界面缩放: "uiScale", 聊天字号: "chatFontSize",
  任务默认模型: "model", 推理强度: "effort", 环境变量与密钥: "dshEnv",
};

function settingsTargetOf(text: string) {
  const match = String(text || "").match(/设置\s*(?:→|->|›|>)\s*([^\s→，。；;、]+)(?:\s*(?:→|->|›|>)\s*([^\s，。；;、]+))?/);
  if (!match) return null;
  const sectionLabel = match[1].trim().replace(/[「」“”"']/g, "");
  const section = SETTINGS_SECTIONS[sectionLabel];
  if (!section) return null;
  const rowLabel = match[2]?.trim().replace(/[「」“”"']/g, "") || "";
  return { section, sectionLabel, rowLabel, focus: SETTINGS_FOCUS[rowLabel] || "" };
}

/** 回答里出现「设置 → 分区 → 行」时，给一个真能跳过去的按钮。 */
function SettingsJump({ text, onOpen }: { text: string; onOpen: () => void }) {
  const target = settingsTargetOf(text);
  if (!target) return null;
  const label = ["设置", target.sectionLabel, target.rowLabel].filter(Boolean).join(" · ");
  return (
    <div className="assistant-jump">
      <button className="btn tiny" onClick={onOpen} title={`打开${label}`} aria-label={`打开${label}`}>
        <ArrowUpRightIcon size={13} />打开 {target.sectionLabel}{target.rowLabel ? ` · ${target.rowLabel}` : ""}
      </button>
    </div>
  );
}

export function AssistantDock({ open, width, onClose, onResize, screen, context, state, act, now, notify }: {
  open: boolean;
  width: number;
  onClose: () => void;
  onResize: (delta: number) => void;
  screen: AssistantScreen;
  context: ElementContext | null;
  state: State;
  act: Act;
  now: number;
  notify?: (message: string) => void;
}) {
  const t = useT();
  const thread = useMemo(() => state.threads.find((one) => one.kind === "assistant") ?? null, [state.threads]);
  /** 这条会话的转录：和 Chat 读的是同一张 messages 表 */
  const messages = useMemo(
    () => (thread ? state.messages.filter((m) => m.threadId === thread.id && !m.supersededBy) : []),
    [state.messages, thread],
  );
  const stream = useChatStream(open ? ASSISTANT_BOT_ID : null);
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<{ code?: string; message: string; hint?: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const userHistory = useMemo(
    () => messages.filter((m) => m.role === "user").map((m) => String(m.content || "")).filter(Boolean),
    [messages],
  );
  const history = useComposerHistory(userHistory, draft, setDraft, inputRef);

  const lastContent = messages.length ? messages[messages.length - 1].content : "";
  const scroll = useChatScroll({
    count: messages.length,
    contentKey: lastContent,
    streamKey: stream.stream + (sending ? "1" : "0"),
    resetKey: thread?.id,
    total: messages.length,
  });

  // 每次打开都重新问一次：用户可能刚在设置里填了 key，回来就不该再让他「去设置」
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      try {
        const res = await act("assistantStatus");
        if (alive) setStatus((res as Status) || null);
      } catch { if (alive) setStatus(null); }
    })();
    return () => { alive = false; };
  }, [open, act]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const openKeySettings = () => {
    window.dispatchEvent(new CustomEvent("harness:open-settings", { detail: { section: "execution", focus: "dshEnv" } }));
  };

  const send = async (raw?: string, retry = false) => {
    const value = String(raw ?? draft).trim();
    if ((!value && !retry) || sending) return;
    setError(null);
    stream.reset();
    history.reset();
    if (!retry) { setPending(value); setDraft(""); }
    setSending(true);
    scroll.stickToBottom();
    try {
      const res = await act("assistantSend", { text: value, screen, context, retry });
      if (res && res.ok === false) {
        // 问题已经由主进程落进会话（含失败行），不再回填草稿，否则会出现两条一样的提问；
        // 「重试」按钮会复用那条消息，不用重打。
        setError({ code: String(res.code || ""), message: String(res.message || "小A同学没能完成"), hint: res.hint ? String(res.hint) : undefined });
      } else if (res?.ok) {
        setDraft("");
        scroll.stickToBottom();
      }
    } catch (err) {
      setError({ code: "ipc", message: String((err as Error)?.message || err) });
      if (value) setDraft(value);
    } finally {
      setPending(null);
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const copyMessage = async (message: Message) => {
    if (await copyText(message.content)) {
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === message.id ? null : cur)), 1200);
    }
  };

  const toolNote = stream.tool
    ? t("chat.streamUsing", "正在{act} · {tool}")
      .replace("{act}", t("assistant.tool.act", "查"))
      .replace("{tool}", stream.tool === "settings.read" ? t("assistant.tool.read", "设置当前值") : t("assistant.tool.propose", "整理变更"))
    : "";

  return (
    <>
      <div className="assistant-splitter" style={{ right: width }}>
        <Splitter orientation="vertical" onDelta={(delta) => onResize(-delta)} />
      </div>
      <aside className="assistant-dock" aria-label={t("assistant.title", "小A同学")} style={{ width }}>
        <div className="assistant-head">
          <span className="assistant-mark" aria-hidden>龙</span>
          <b>{t("assistant.title", "小A同学")}</b>
          <span className="assistant-head-sub">{t("assistant.sub", "设置助手")}</span>
          <button className="icon-btn" title={t("assistant.close", "关闭")} aria-label={t("assistant.close", "关闭")} onClick={onClose}><XIcon size={15} /></button>
        </div>

        <div className="chat-body-wrap assistant-body-wrap">
        <div className="chat-scroll assistant-thread" ref={scroll.bodyRef} onScroll={scroll.onScroll} onWheel={scroll.onWheel}>
          {scroll.hidden > 0 && (
            <button className="ds-earlier" onClick={scroll.loadEarlier}>{t("chat.earlier.load", "加载更早")} · {scroll.hidden} {t("chat.unit.blocks", "块")}</button>
          )}

          {messages.map((message) => (
            <div className="assistant-entry" key={message.id}>
              <ChatMessage
                message={message}
                agentName={t("assistant.title", "小A同学")}
                now={now}
                copied={copiedId === message.id}
                onCopy={() => void copyMessage(message)}
                onRetry={() => undefined}
              />
              {message.role === "agent" && !message.meta?.proposal && (
                <SettingsJump
                  text={message.content}
                  onOpen={() => {
                    const target = settingsTargetOf(message.content);
                    if (!target) return;
                    onClose();
                    window.dispatchEvent(new CustomEvent("harness:open-settings", { detail: { section: target.section, focus: target.focus } }));
                  }}
                />
              )}
              {Boolean(message.meta?.proposal) && message.role === "agent" && (
                <SettingsProposalCard
                  proposal={message.meta?.proposal as SettingsProposal}
                  messageId={message.id}
                  act={act}
                  notify={notify}
                />
              )}
            </div>
          ))}

          {/* 这一轮先本地显出来，不等整轮跑完（真实消息落库后由 state 接管） */}
          {pending && (
            <div className="ds-user"><div className="ds-bubble">{pending}</div></div>
          )}
          {sending && (
            <div className="ds-assistant">
              <div className="ds-assistant-body">
                {stream.stream ? <RichText text={stream.stream} /> : <span className="ds-shimmer">{t("assistant.thinking", "正在读设置…")}</span>}
                {toolNote && <span className="ds-stream-note">{toolNote}</span>}
              </div>
            </div>
          )}

          {messages.length === 0 && !sending && (
            <div className="assistant-empty">
              <EmptyState
                compact
                mark="龙"
                title={t("assistant.empty.title", "问设置，或直接改")}
                desc={status?.hasKey === false
                  ? t("assistant.empty.noKey", "小A同学走火山 Ark，需要 ARK_API_KEY 才能回答。")
                  : t("assistant.empty.desc", "问某项设置在哪、现在什么值；也可以直接说要改什么，我会先给预览。")}
              />
              {status?.hasKey === false ? (
                <button className="btn tiny primary" onClick={openKeySettings}>{t("assistant.empty.goSettings", "去设置里填 ARK_API_KEY")}</button>
              ) : (
                <div className="chat-empty-hints">
                  {SUGGESTIONS.map((text) => (
                    <button key={text} onClick={() => void send(text)}>{text}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="ds-fail" role="alert">
              <div className="ds-fail-head">
                <span className="ds-fail-tag">{error.code === "no-key" ? t("assistant.err.noKey", "缺少模型密钥") : t("assistant.err.title", "小A同学没能完成")}</span>
                <span className="ds-fail-msg">{error.message}</span>
              </div>
              {error.hint && <div className="ds-fail-hint">{error.hint}</div>}
              <div className="ds-fail-actions">
                {error.code === "no-key" && <button className="btn tiny" onClick={openKeySettings}>{t("assistant.err.goSettings", "去设置里填")}</button>}
                <button className="btn tiny" onClick={() => { setError(null); void send(undefined, true); }}>{t("assistant.err.retry", "重试")}</button>
                <button className="btn tiny" onClick={() => setError(null)}>{t("assistant.err.dismiss", "知道了")}</button>
              </div>
            </div>
          )}
        </div>

        {!scroll.atBottom && (
          <button className="chat-jump" onClick={scroll.jumpToBottom}>
            {scroll.unseen > 0 ? `${scroll.unseen} ${t("chat.newMsg", "条新消息")}` : t("chat.jumpBottom", "回到底部")} ↓
          </button>
        )}
        </div>

        <div className="assistant-composer-wrap">
          <ChatComposer
            value={draft}
            onChange={(value) => { history.reset(); setDraft(value); }}
            onSend={() => void send()}
            inputRef={inputRef}
            placeholder={t("assistant.placeholder", "问设置项，或直接说改什么…")}
            ariaLabel={t("assistant.ask", "问小A同学")}
            sending={sending}
            sendDisabled={!draft.trim()}
            sendTitle={t("assistant.send", "发送")}
            sendLabel={t("assistant.send", "发送")}
            before={context && (
              <div className="composer-ctx">
                <span className="ctx-tag">{t("chat.tag.element", "元素")}</span>
                <span className="mono ellipsis" title={context.selector}>{context.selector.slice(0, 60)}</span>
              </div>
            )}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                if (history.recall(event.key === "ArrowUp" ? -1 : 1, event)) return true;
              }
              if (event.key !== "Escape") return false;
              if (draft) { history.reset(); setDraft(""); return true; }
              onClose();
              return true;
            }}
          />
        </div>
      </aside>
    </>
  );
}
