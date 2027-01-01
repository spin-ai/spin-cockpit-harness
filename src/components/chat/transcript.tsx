/**
 * Chat 转录的公共渲染件（CHAT / BOT / 小龙共用一份）。
 *
 * 这些组件原本长在 TaskChat.tsx 里；小龙要「和 Chat 看齐」时一度自己写了一套
 * 消息列表 / 气泡 / 排版，两套必然漂移。现在抽到这里：用户气泡、agent 正文、
 * 思考行、工具行、审批行都只有一份实现，谁要显示回合就 import 这里。
 */
import { Fragment, Suspense, lazy, memo, useMemo, useRef, useState, type ReactNode } from "react";
import type { Artifact, ElementContext, Message } from "../../types";
import { missingKeyInfo, timeAgo } from "../../ui";
import { CheckSquareIcon, ChevronDownIcon, CopyCheckIcon, CopyIcon, PencilIcon, RefreshIcon, SparkleIcon, XIcon } from "../Icons";
import { FileChip } from "../FileChip";
import { InlinePreviewCard, type InlinePreviewTarget } from "../InlinePreview";
import { ToolFamilyIcon } from "../ToolFamilyIcon";
import { FAMILY_UNIT, FAMILY_VERB, STATUS_LABEL, familyOf, formatDuration, isFileLike, objectOf, runsOfFamily, statusOf, summarizeFamilies, turnStatusOf, type ToolFamily } from "../../tool-family";
import { useT } from "../../i18n";
import { parseFileRef, imageRefsIn, openFileRef, ymfigRefsIn, type FileLinkCtx } from "./fileLinks";
import { ToolOutput } from "./ToolOutput";
import { ChatArtifacts } from "../ChatArtifacts";

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await window.harness.clipboardWrite(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch { /* ignore */ }
  };
  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || "code"}</span>
        <button className="md-code-copy" onClick={() => void copy()} title={copied ? t("chat.act.copied", "已复制") : t("chat.act.copyCode", "复制代码")}>
          {copied ? <CopyCheckIcon size={14} /> : <CopyIcon size={14} />}
          {copied ? t("chat.act.copied", "已复制") : t("chat.act.copy", "复制")}
        </button>
      </div>
      <pre className="md-code"><code>{text}</code></pre>
    </div>
  );
}

/**
 * 轻量 Markdown：围栏代码块 + 行内 code / 粗体 / @提及 / 链接。
 * 不引入第三方依赖，也不使用 innerHTML，避免注入风险。
 */
/** 最后一个「已闭合的围栏代码块」的结束位置：前缀写到这里就一定解析稳定（parseBlocks 按围栏切块） */
function stablePrefixEnd(text: string): number {
  let end = 0;
  const re = /```[a-zA-Z0-9_+-]*\n?[\s\S]*?```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) end = m.index + m[0].length;
  return end;
}

/**
 * 流式正文的 Markdown 解析缓存：已闭合的围栏前缀只解析一次，
 * 后续帧只重解析尾部（正在长出来的那段）。
 */
function useParsedBlocks(text: string): Block[] {
  const cache = useRef<{ prefix: string; blocks: Block[] }>({ prefix: "", blocks: [] });
  return useMemo(() => {
    const end = stablePrefixEnd(text);
    if (end > 0) {
      const prefix = text.slice(0, end);
      if (prefix.startsWith(cache.current.prefix)) {
        if (prefix !== cache.current.prefix) {
          // 前缀变长了：只解析新增的那一段（同样以闭合围栏结尾，块边界不变）
          cache.current = { prefix, blocks: cache.current.blocks.concat(parseBlocks(prefix.slice(cache.current.prefix.length))) };
        }
      } else {
        cache.current = { prefix, blocks: parseBlocks(prefix) };
      }
      const tail = text.slice(end);
      return tail ? cache.current.blocks.concat(parseBlocks(tail)) : cache.current.blocks;
    }
    return parseBlocks(text);
  }, [text]);
}

const YmfigChatChart = lazy(() => import("../YmfigChatChart").then((m) => ({ default: m.YmfigChatChart })));
const ChatImagePreview = lazy(() => import("../ChatImagePreview").then((m) => ({ default: m.ChatImagePreview })));

export const RichText = memo(function RichText({ text, fileRoot, threadId }: { text: string; fileRoot?: string; threadId?: string }) {
  const blocks = useParsedBlocks(text);
  const ctx: FileLinkCtx = { root: fileRoot, threadId };
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === "code") {
          return <CodeBlock key={`c${i}`} lang={b.lang} text={b.text} />;
        }
        if (b.type === "table") {
          return (
            <div className="md-table-wrap" key={`tbl${i}`}>
              <table className="md-table">
                <thead><tr>{b.header.map((cell, ci) => <th key={ci}>{inlineNodes(cell, `th${i}-${ci}`, ctx)}</th>)}</tr></thead>
                <tbody>{b.rows.map((row, ri) => <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{inlineNodes(cell, `td${i}-${ri}-${ci}`, ctx)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
        if (b.type === "heading") {
          const Tag = (`h${Math.min(6, Math.max(1, b.level))}`) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
          return <Tag className={`md-heading md-h${b.level}`} key={`h${i}`}>{inlineNodes(b.text, `h${i}`, ctx)}</Tag>;
        }
        if (b.type === "list") {
          const List = b.ordered ? "ol" : "ul";
          return (
            <List className={`md-list ${b.ordered ? "ordered" : ""}`} key={`l${i}`}>
              {b.items.map((item, li) => <li key={li} style={{ marginLeft: item.depth * 14 }}>{inlineNodes(item.text, `li${i}-${li}`, ctx)}</li>)}
            </List>
          );
        }
        if (b.type === "quote") {
          return <blockquote className="md-quote" key={`q${i}`}>{inlineNodes(b.text, `q${i}`, ctx)}</blockquote>;
        }
        if (b.type === "hr") return <hr className="md-hr" key={`hr${i}`} />;
        return <Fragment key={`t${i}`}>{inlineNodes(b.text, `t${i}`, ctx)}</Fragment>;
      })}
    </>
  );
});
type Block =
  | { type: "text"; text: string }
  | { type: "code"; text: string; lang: string }
  | { type: "table"; header: string[]; rows: string[][] }
  | { type: "heading"; level: number; text: string }
  | { type: "list"; ordered: boolean; items: { text: string; depth: number }[] }
  | { type: "quote"; text: string }
  | { type: "hr" };

function parseTableRow(line: string) {
  const raw = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === "\\" && raw[i + 1] === "|") { cell += "|"; i++; continue; }
    if (char === "|") { cells.push(cell.trim()); cell = ""; continue; }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function parseTextBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const out: Block[] = [];
  let buffer: string[] = [];
  // 文本块与代码 / 列表之间的空行已经由块间距表达；保留 pre-wrap 会在正文里多出一条空行
  const flush = () => {
    if (!buffer.length) return;
    const text = buffer.join("\n").replace(/^\n+|\n+$/g, "");
    if (text) out.push({ type: "text", text });
    buffer = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] || "";
    const header = line.includes("|") ? parseTableRow(line) : [];
    const separator = next.includes("-") ? parseTableRow(next) : [];
    const isTable = header.length > 1
      && separator.length === header.length
      && separator.every((cell) => /^:?-{3,}:?$/.test(cell));
    if (!isTable) {
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flush();
        out.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
        continue;
      }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        flush();
        out.push({ type: "hr" });
        continue;
      }
      const quote = line.match(/^>\s?(.*)$/);
      if (quote) {
        flush();
        const parts = [quote[1]];
        while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) parts.push(lines[++i].replace(/^>\s?/, ""));
        out.push({ type: "quote", text: parts.join("\n") });
        continue;
      }
      const list = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
      if (list) {
        flush();
        const ordered = /^\d/.test(list[2]);
        const items: { text: string; depth: number }[] = [];
        let current = i;
        while (current < lines.length) {
          const match = lines[current].match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
          if (!match) break;
          items.push({ text: match[3].trim(), depth: Math.min(4, Math.floor(match[1].replace(/\t/g, "  ").length / 2)) });
          current++;
        }
        i = current - 1;
        out.push({ type: "list", ordered, items });
        continue;
      }
      buffer.push(line);
      continue;
    }
    flush();
    const rows: string[][] = [];
    i += 2;
    while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
      rows.push(parseTableRow(lines[i]));
      i++;
    }
    i--;
    out.push({ type: "table", header, rows });
  }
  flush();
  return out;
}

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const re = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) blocks.push(...parseTextBlocks(text.slice(last, m.index)));
    blocks.push({ type: "code", lang: m[1] || "", text: m[2].replace(/\n$/, "") });
    last = m.index + m[0].length;
  }
  if (last < text.length) blocks.push(...parseTextBlocks(text.slice(last)));
  if (blocks.length === 0) blocks.push({ type: "text", text });
  return blocks;
}

function inlineNodes(text: string, keyPrefix: string, ctx: FileLinkCtx = {}): ReactNode[] {
  const re = /(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|`[^`\n]+`|@[a-zA-Z0-9_.-]+|https?:\/\/[^\s<>()]+)/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (token.startsWith("**") || token.startsWith("__")) nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith("~~")) nodes.push(<del key={key}>{token.slice(2, -2)}</del>);
    else if (token.startsWith("*")) nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    else if (token.startsWith("`")) {
      const inner = token.slice(1, -1);
      const file = parseFileRef(inner);
      if (file) {
        nodes.push(
          <button
            type="button"
            key={key}
            className="md-inline md-file-link"
            title={file.line ? `打开 ${file.path} · 第 ${file.line} 行` : `打开 ${file.path}`}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); void openFileRef(file, ctx); }}
          >{inner}</button>,
        );
      } else {
        nodes.push(<code className="md-inline" key={key}>{inner}</code>);
      }
    }
    else if (token.startsWith("@")) nodes.push(<span className="md-mention" key={key}>{token}</span>);
    else nodes.push(
      <a
        key={key}
        href={token}
        title={token}
        onClick={(e) => { e.preventDefault(); void window.harness.openExternal(token); }}
      >{token}</a>,
    );
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}

/** 同一行是否没变：先比 rev（每次 updateMessage 自增），老数据没 rev 再退回比正文 */
export function sameMessage(a: Message, b: Message): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.kind !== b.kind || a.role !== b.role) return false;
  if (a.delivery !== b.delivery || a.injected !== b.injected || a.supersededBy !== b.supersededBy) return false;
  const ar = a.rev, br = b.rev;
  if (ar != null && br != null) return ar === br;
  return a.content === b.content;
}

function UserContextChip({ ctx }: { ctx: ElementContext }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const payload = ctx.payload ? JSON.stringify(ctx.payload, null, 2).slice(0, 1600) : "";
  const hasDetail = Boolean(ctx.text || ctx.component || ctx.source?.file || payload || ctx.screenshot || ctx.label);
  return (
    <div className="ds-user-ctx-wrap">
      <button
        type="button"
        className="ds-user-ctx"
        aria-expanded={hasDetail ? open : undefined}
        title={`${ctx.selector}${ctx.source?.file ? ` · ${ctx.source.file}` : ""}`}
        onClick={() => { if (hasDetail) setOpen((v) => !v); }}
      >
        <span className="ds-tag">{ctx.pluginId ? t("chat.tag.pluginElement", "插件元素") : t("chat.tag.element", "元素")}</span>
        <span className="mono ellipsis">{ctx.label || ctx.selector}</span>
        {hasDetail && <ChevronDownIcon size={12} className={open ? "rot-180" : ""} />}
      </button>
      {open && (
        <div className="ds-user-ctx-panel">
          {ctx.text && <div><span>{t("chat.ctx.text", "内容")}</span><em>{ctx.text}</em></div>}
          {ctx.component && <div><span>{t("chat.ctx.component", "组件")}</span><em>{ctx.component}</em></div>}
          {ctx.source?.file && <div><span>{t("chat.ctx.source", "来源")}</span><em className="mono">{ctx.source.file}{ctx.source.line ? `:${ctx.source.line}` : ""}</em></div>}
          {ctx.screenshot && <div><span>{t("chat.ctx.screenshot", "截图")}</span><em className="mono">{ctx.screenshot}</em></div>}
          {payload && <pre className="ds-user-ctx-payload">{payload}</pre>}
        </div>
      )}
    </div>
  );
}

function ChatMessageImpl({ message: m, agentName, now, copied, onCopy, onRetry, canRegenerate, onRegenerate, onEdit, flash, fileRoot, threadId, artifacts, ymfigPaths }: {
  message: Message; agentName: string; now: number; copied: boolean;
  onCopy?: (message: Message) => void; onRetry?: (message: Message) => void;
  /** 会话内搜索命中：滚到这一条时闪一下（8% fg，0.8s 淡出） */
  flash?: boolean;
  canRegenerate?: boolean; onRegenerate?: (message: Message) => void;
  onEdit?: (message: Message, text: string) => void;
  /** 消息里的文件链接按这个工作目录 / 会话解析 */
  fileRoot?: string; threadId?: string;
  /** 这条消息运行产出的文件卡（普通 Chat 也能看到） */
  artifacts?: Artifact[];
  /** 父级过滤后的 .ymfig 路径（同路径只保留最新一条消息的图；不传则自动从正文识别） */
  ymfigPaths?: string[];
}) {
  const t = useT();
  const collapsible = (m.role === "tool" || m.kind === "thought" || m.kind === "system") && m.content.length > 220;
  const [expanded, setExpanded] = useState(false);
  // 已发送的用户消息可以再编辑：改完直接重发（运行中则作为纠偏投递）
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const shown = collapsible && !expanded ? `${m.content.slice(0, 220).trimEnd()}…` : m.content;
  const detectedYmfigs = m.role !== "system" && m.kind !== "system" && !collapsible ? ymfigRefsIn(m.content) : [];
  const ymfigs = ymfigPaths
    ? ymfigPaths.map((p) => ({ path: p, name: p.split("/").filter(Boolean).pop() || p }))
    : detectedYmfigs;
  // 同一张图同时给了 .ymfig 和 .png 时只渲染 ymfig 图，避免重复两张一样的图
  const ymfigStems = new Set(detectedYmfigs.map((f) => f.name.replace(/\.ymfig$/i, "")));
  const images = m.role !== "system" && m.kind !== "system" && !collapsible
    ? imageRefsIn(m.content).filter((f) => !ymfigStems.has(f.name.replace(/\.[a-z0-9]+$/i, "")))
    : [];
  const isUser = m.role === "user";
  const canEdit = isUser && Boolean(onEdit) && m.delivery !== "pending";
  const isSystem = m.role === "system" || m.kind === "system";

  if (isSystem) {
    return (
      <div className="ds-system">
        <span className="ds-system-line" aria-hidden />
        <span className="ds-system-text">{shown}</span>
        <span className="ds-system-line" aria-hidden />
      </div>
    );
  }

  if (isUser) {
    return (
      <div className={`ds-user${flash ? " chat-flash" : ""}`} data-msg-id={m.id}>
        {(Array.isArray(m.context) ? m.context : m.context ? [m.context] : []).map((ctx, i) => (
          <UserContextChip key={`${ctx.pluginId || "dom"}:${ctx.viewId || ""}:${ctx.selector}:${i}`} ctx={ctx} />
        ))}
        {editing ? (
          <div className="ds-edit">
            <textarea
              className="ds-edit-input"
              value={draft}
              autoFocus
              rows={Math.min(10, Math.max(2, draft.split("\n").length))}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); setDraft(m.content); setEditing(false); }
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && draft.trim()) {
                  e.preventDefault();
                  onEdit?.(m, draft.trim());
                  setEditing(false);
                }
              }}
            />
            <div className="ds-edit-actions">
              <span className="ds-edit-hint">{t("chat.edit.hint", "⌘Enter 发送 · Esc 取消")}</span>
              <button className="ds-action-text" onClick={() => { setDraft(m.content); setEditing(false); }}>{t("chat.act.cancel", "取消")}</button>
              <button className="ds-action-text primary" disabled={!draft.trim() || draft.trim() === m.content.trim()} onClick={() => { onEdit?.(m, draft.trim()); setEditing(false); }}>{t("chat.act.saveAndSend", "保存并发送")}</button>
            </div>
          </div>
        ) : (
          <div className="ds-bubble"><RichText text={m.content} fileRoot={fileRoot} threadId={threadId} /></div>
        )}
        <div className="ds-actions ds-actions-user">
          {m.delivery === "pending" && <span className="ds-delivery">{t("chat.delivery.pending", "投递中…")}</span>}
          {m.delivery === "injected" && <span className="ds-delivery">{t("chat.delivery.injected", "已注入")}</span>}
          {m.delivery === "failed" && <button className="ds-delivery failed" onClick={() => onRetry?.(m)}>{t("chat.delivery.failed", "投递失败 · 重发")}</button>}
          <span className="ds-time">{timeAgo(m.createdAt, now)}</span>
          <button className="ds-action" title={t("bot.act.copyInput", "复制这条消息")} aria-label={t("bot.act.copyInput", "复制这条消息")} onClick={() => onCopy?.(m)}>
            {copied ? <CopyCheckIcon size={14} /> : <CopyIcon size={14} />}
          </button>
          {canEdit && !editing && (
            <button className="ds-action" title={t("chat.act.edit", "编辑后重发")} aria-label={t("chat.act.edit", "编辑后重发")} onClick={() => { setDraft(m.content); setEditing(true); }}>
              <PencilIcon size={14} />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`ds-assistant ${m.kind === "error" ? "is-error" : ""}${flash ? " chat-flash" : ""}`} data-msg-id={m.id}>
      {(Array.isArray(m.context) ? m.context : m.context ? [m.context] : []).map((ctx, i) => (
        <UserContextChip key={`${ctx.pluginId || "dom"}:${ctx.viewId || ""}:${ctx.selector}:${i}`} ctx={ctx} />
      ))}
      {m.kind === "error" && missingKeyInfo(m.content) && (() => {
        const info = missingKeyInfo(m.content)!;
        const env = info.envVars[0];
        return (
          <div className="missing-key-card">
            <div className="missing-key-head">{t("chat.key.title", "未配置模型密钥")}{info.provider ? ` · ${info.provider}` : ""}</div>
            <div className="missing-key-body">
              {t("chat.key.line1", "执行器读不到")} <code>{env}</code>{t("chat.key.line2", "。两种配法任选其一：")}
              <ol>
                <li>{t("chat.key.opt1a", "在「设置 → 执行 → 模型密钥」里写")} <code>{env}=sk-…</code>{t("chat.key.opt1b", "（只注入本机启动的 dsh，最省事）")}</li>
                <li>{t("chat.key.opt2a", "或在你启动 App 的终端里")} <code>export {env}=sk-…</code>{t("chat.key.opt2b", "，然后重启 App")}</li>
              </ol>
            </div>
            <div className="missing-key-actions">
              <button className="btn tiny primary" onClick={() => window.dispatchEvent(new CustomEvent("harness:open-settings", { detail: { section: "execution", focus: "dshEnv" } }))}>{t("chat.key.goSettings", "去设置里填")}</button>
              <button className="btn tiny" onClick={() => void window.harness.clipboardWrite(`export ${env}=`)}>{t("chat.key.copyExport", "复制 export 前缀")}</button>
            </div>
          </div>
        );
      })()}
      <div className="ds-assistant-body">
        <RichText text={shown} fileRoot={fileRoot} threadId={threadId} />
        {ymfigs.map((f) => (
          <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图表预览…</div>}>
            <YmfigChatChart path={f.path} root={fileRoot} />
          </Suspense>
        ))}
        {images.map((f) => (
          <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图片…</div>}>
            <ChatImagePreview path={f.path} root={fileRoot} />
          </Suspense>
        ))}
        {artifacts && artifacts.length > 0 && <ChatArtifacts artifacts={artifacts} root={fileRoot} threadId={threadId} />}
      </div>
      {collapsible && (
        <button className="ds-more" aria-expanded={expanded} title={expanded ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")} aria-label={expanded ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")} onClick={() => setExpanded((v) => !v)}>
          <ChevronDownIcon size={14} className={expanded ? "rot-180" : ""} />
        </button>
      )}
      <div className="ds-actions">
        <button className="ds-action" title={t("chat.act.copyAnswer", "复制回答")} aria-label={t("chat.act.copyAnswer", "复制回答")} onClick={() => onCopy?.(m)}>
          {copied ? <CopyCheckIcon size={14} /> : <CopyIcon size={14} />}
        </button>
        {canRegenerate && onRegenerate && (
          <button className="ds-action" title={t("chat.act.regen", "重新生成")} aria-label={t("chat.act.regenAria", "基于上一轮提问重新生成")} onClick={() => onRegenerate?.(m)}>
            <RefreshIcon size={14} />
          </button>
        )}
        <span className="ds-time">{agentName} · {timeAgo(m.createdAt, now)}</span>
      </div>
    </div>
  );
}

function sameStringList(a?: string[], b?: string[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

export const ChatMessage = memo(ChatMessageImpl, (a, b) => (
  sameMessage(a.message, b.message)
  && a.agentName === b.agentName
  && a.now === b.now
  && a.copied === b.copied
  && Boolean(a.flash) === Boolean(b.flash)
  && Boolean(a.canRegenerate) === Boolean(b.canRegenerate)
  && a.onCopy === b.onCopy
  && a.onRetry === b.onRetry
  && a.onRegenerate === b.onRegenerate
  && a.onEdit === b.onEdit
  && a.fileRoot === b.fileRoot
  && a.threadId === b.threadId
  && a.artifacts === b.artifacts
  && sameStringList(a.ymfigPaths, b.ymfigPaths)
));

/** 思考过程：DeepSeek 式折叠行 —— 24px 一行，展开后正文缩进 */
/** 机器人只读工具的名字 → 「正在查 / 正在想」里的动作词 */
export function familyLabelOfTool(t: (k: string, f?: string) => string, name: string): string {
  const family = familyOf(null, { title: name });
  if (family === "read") return t("chat.actWord.read", "读");
  if (family === "run") return t("chat.actWord.run", "跑");
  if (family === "edit") return t("chat.actWord.edit", "改");
  return t("chat.actWord.search", "查");
}

/** 审批行：模态关掉之后还能在会话里回看批了什么 */
function ApprovalRowImpl({ message, now }: { message: Message; now: number }) {
  const t = useT();
  const meta = message.meta || {};
  const [open, setOpen] = useState(false);
  const allowed = meta.allow !== false;
  const decision = meta.decision || (allowed ? t("chat.act.allow", "允许") : t("chat.act.deny", "拒绝"));
  const desc = String(meta.description || "");
  const long = desc.length > 80 || desc.includes("\n");
  return (
    <div className="ds-approval-wrap">
      <div className={`ds-approval ${allowed ? "ok" : "deny"}`} role="note">
        <span className="ds-row-icon" aria-hidden>{allowed ? <CheckSquareIcon size={14} /> : <XIcon size={14} />}</span>
        <span className="ds-approval-title">{t("chat.approval.title", "审批")} · {decision}</span>
        {meta.title && <><span className="ds-sep" aria-hidden /><span className="ds-approval-what">{meta.title}</span></>}
        {desc && <span className="ds-approval-cmd mono" title={desc}>{firstLine(desc)}</span>}
        {long && (
          <button
            className="icon-btn"
            title={open ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            aria-label={open ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          ><ChevronDownIcon size={14} className={open ? "rot-180" : ""} /></button>
        )}
        <span className="ds-tool-time">{timeAgo(message.createdAt, coarseNow(now))}</span>
      </div>
      {open && desc && <pre className="ds-approval-detail">{desc}</pre>}
    </div>
  );
}

export const ApprovalRow = memo(ApprovalRowImpl, (a, b) => sameMessage(a.message, b.message) && a.now === b.now);

function ThoughtBlockImpl({ message, now, live = false }: { message: Message; now: number; live?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const text = message.content.trim();
  if (!text) return null;
  const summary = firstLine(text);
  return (
    <div className={`ds-reason ${open ? "open" : ""}${live ? " live" : ""}`}>
      <button className="ds-reason-head" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={open ? t("chat.think.hide", "收起思考") : t("chat.think.show", "展开思考")}>
        <span className="ds-row-icon"><SparkleIcon size={14} /></span>
        <span className="ds-reason-title">{live ? t("chat.think.live", "正在思考") : t("chat.think.deep", "已深度思考")}</span>
        {!open && summary && (
          <>
            <span className="ds-sep" aria-hidden />
            <span className="ds-reason-summary">{summary}</span>
          </>
        )}
        <span className="ds-reason-time">{timeAgo(message.createdAt, coarseNow(now))}</span>
        <ChevronDownIcon size={14} className={`ds-row-chev ${open ? "rot-180" : ""}`} />
      </button>
      {open && <div className="ds-reason-body">{text}</div>}
    </div>
  );
}

export const ThoughtBlock = memo(ThoughtBlockImpl, (a, b) => sameMessage(a.message, b.message) && a.now === b.now && Boolean(a.live) === Boolean(b.live));

/** 连续的工具 / 思考步骤收成「已处理」一行，展开是一行一步 */
/** 一行摘要 + 步骤常驻（ZCode 的做法：过程是日志，不是要展开的盒子） */
export type PreviewApi = {
  target: InlinePreviewTarget | null;
  openFile: (owner: string, path: string, opts?: { root?: string; name?: string; line?: number }) => void;
  openText: (owner: string, title: string, text: string, mono?: boolean) => void;
  close: () => void;
};

function ToolGroupImpl({ messages, now, copiedId, onCopy, onRetry, preview, previewRoot, headless = false }: {
  messages: Message[]; now: number; copiedId: string | null;
  onCopy: (m: Message) => void; onRetry: (m: Message) => void;
  preview: PreviewApi; previewRoot?: string;
  /** 外层（整轮过程折叠）已有摘要头：只渲染步骤，不重复「已完成 · 摘要 · 5s」 */
  headless?: boolean;
}) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const first = messages[0];
  const last = messages[messages.length - 1];
  const secs = Math.max(1, Math.round((last.createdAt - first.createdAt) / 1000));
  const steps = messages.map((m) => ({
    family: familyOf(m.meta, { title: m.meta?.title, content: normalizeToolContent(t, m.content).head }),
    status: statusOf(m.meta),
  }));
  const summary = summarizeFamilies(steps.map((s) => s.family));
  const state = turnStatusOf(steps.map((s) => s.status));
  const prefix = state === "failed" ? t("chat.turn.failed", "失败") : state === "stopped" ? t("chat.turn.stopped", "已停止") : state === "denied" ? t("chat.turn.denied", "被拒") : state === "running" ? t("chat.turn.running", "执行中") : t("chat.turn.done", "已完成");
  const visible = showAll || messages.length <= 20 ? messages : messages.slice(messages.length - 20);
  const hidden = messages.length - visible.length;
  return (
    <div className={headless ? undefined : `ds-steps k-${state}`}>
      {!headless && (
        <div className="ds-steps-head">
          <span className="ds-steps-label">{prefix}</span>
          {summary && <><span className="ds-sep" aria-hidden /><span className="ds-steps-summary">{summary}</span></>}
          <span className="ds-steps-time mono">{secs}s</span>
        </div>
      )}
      {hidden > 0 && (
        <button className="ds-steps-more" onClick={() => setShowAll(true)}>显示更早 {hidden} 步</button>
      )}
      {runsOfFamily(visible, (m) => familyOf(m.meta, { title: m.meta?.title, content: normalizeToolContent(t, m.content).head })).map((run) => (
        run.items.length < 3 ? (
          <ToolRow
            key={run.items[0].id}
            message={run.items[0]}
            now={now}
            copied={copiedId === run.items[0].id}
            onCopy={() => onCopy(run.items[0])}
            onRetry={() => onRetry(run.items[0])}
            preview={preview}
            previewRoot={previewRoot}
          />
        ) : (
          <StepRun
            key={`run-${run.items[0].id}`}
            family={run.family}
            messages={run.items}
            now={now}
            copiedId={copiedId}
            onCopy={onCopy}
            onRetry={onRetry}
            preview={preview}
            previewRoot={previewRoot}
          />
        )
      ))}
    </div>
  );
}

export const ToolGroup = memo(ToolGroupImpl, (a, b) => (
  a.now === b.now
  && a.copiedId === b.copiedId
  && a.onCopy === b.onCopy
  && a.onRetry === b.onRetry
  && a.preview === b.preview
  && a.previewRoot === b.previewRoot
  && a.headless === b.headless
  && a.messages.length === b.messages.length
  && a.messages.every((m, i) => sameMessage(m, b.messages[i]))
));
/** 连续同族步骤（≥3 条）：一行「已执行 6 条命令」，展开才逐条看 */
function StepRun({ family, messages, now, copiedId, onCopy, onRetry, preview, previewRoot }: {
  family: ToolFamily; messages: Message[]; now: number; copiedId: string | null;
  onCopy: (m: Message) => void; onRetry: (m: Message) => void;
  preview: PreviewApi; previewRoot?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const failed = messages.some((m) => statusOf(m.meta) === "failed") || messages.some((m) => statusOf(m.meta) === "denied");
  return (
    <div className={`ds-step-run k-${failed ? "failed" : "done"}`}>
      <button className="ds-tool-main ds-step-run-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="ds-row-icon" aria-hidden><ToolFamilyIcon family={family} /></span>
        <span className="ds-tool-title">{FAMILY_VERB[family]}</span>
        <span className="ds-tool-summary">{messages.length} {FAMILY_UNIT[family] || t("chat.unit.steps", "步")}</span>
        {failed && <span className="ds-tool-status failed">{t("chat.tool.hasFailure", "有失败")}</span>}
        <ChevronDownIcon size={14} className={`ds-tool-chev ${open ? "rot-180" : ""}`} />
      </button>
      {open && messages.map((m) => (
        <ToolRow key={m.id} message={m} now={now} copied={copiedId === m.id} onCopy={() => onCopy(m)} onRetry={() => onRetry(m)} preview={preview} previewRoot={previewRoot} />
      ))}
    </div>
  );
}

function ToolRow({ message: m, now, copied, onCopy, onRetry, preview, previewRoot }: {
  message: Message; now: number; copied: boolean; onCopy: () => void; onRetry: () => void;
  preview: PreviewApi; previewRoot?: string;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(m.kind === "error" || m.delivery === "failed" || statusOf(m.meta) === "failed");
  const { head, rest } = normalizeToolContent(t, m.content);
  const family = familyOf(m.meta, { title: m.meta?.title, content: head });
  const state = statusOf(m.meta);
  const object = objectOf(m.meta, family, splitToolHead(t, head).summary || head);
  const fileLike = (family === "read" || family === "edit") && isFileLike(object);
  const args = String(m.meta?.input || "").trim();
  const result = String(m.meta?.output || rest || "").trim();
  const long = Boolean(result) || Boolean(args) || head.length > 120;
  const ms = formatDuration(m.meta?.durationMs);
  const toggle = () => { if (long) setExpanded((v) => !v); };
  /** 对话内预览的文件/行号：`src/a.ts:12` 这种也认（行号只用来开窗，不用来定位高亮） */
  const targetOfObject = object.replace(/:\d+(?::\d+)?$/, "");
  const lineOfObject = Number(object.match(/:(\d+)/)?.[1]) || undefined;
  const openPreview = () => {
    if (!targetOfObject) return;
    preview.openFile(m.id, fileLike ? targetOfObject : object, { root: previewRoot, name: targetOfObject.split("/").pop(), line: lineOfObject });
  };
  return (
    <>
      <div className={`ds-tool-row ${m.kind} k-${state}${m.meta?.parentToolId ? " child" : ""}`} data-family={family}>
        <span className="ds-row-icon" aria-hidden><ToolFamilyIcon family={family} /></span>
        <button
          className="ds-tool-main"
          onClick={toggle}
          disabled={!long}
          title={long ? (expanded ? t("chat.tool.hide", "收起输出") : t("chat.tool.show", "查看参数 / 输出")) : object}
          aria-expanded={long ? expanded : undefined}
        >
          <span className="ds-tool-title">{FAMILY_VERB[family]}</span>
          {object && (fileLike
            ? <FileChip path={targetOfObject} onOpen={openPreview} />
            : <span className="ds-tool-summary">{object}</span>)}
          {state !== "done" && <span className={`ds-tool-status ${state}`}>{STATUS_LABEL[state]}</span>}
          {ms && <span className="ds-tool-ms mono">{ms}</span>}
          {long && <ChevronDownIcon size={14} className={`ds-tool-chev ${expanded ? "rot-180" : ""}`} />}
        </button>
        <span className="ds-tool-time">{timeAgo(m.createdAt, coarseNow(now))}</span>
        <button className="ds-action ds-tool-copy" title={copied ? t("chat.act.copied", "已复制") : t("chat.act.copyStep", "复制这一步")} aria-label={copied ? t("chat.act.copied", "已复制") : t("chat.act.copyStep", "复制这一步")} onClick={onCopy}>
          {copied ? <CopyCheckIcon size={14} /> : <CopyIcon size={14} />}
        </button>
      </div>
      {long && expanded && (
        <div className="ds-tool-detail">
          {args && (
            <div className="ds-tool-field">
              <div className="ds-tool-field-head"><span>{t("chat.tool.args", "参数")}</span></div>
              <ToolOutput text={args} family="args" ctx={{ root: previewRoot }} />
            </div>
          )}
          {result && (
            <div className="ds-tool-field">
              <div className="ds-tool-field-head"><span>{t("chat.tool.output", "输出")}</span></div>
              {family === "edit"
                ? (
                  <pre className="ds-diff">{result.split("\n").map((line, i) => (
                    <span key={i} className={line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : ""}>{line}{"\n"}</span>
                  ))}</pre>
                )
                : <ToolOutput text={result || t("chat.tool.noOutput", "（没有输出）")} family={family} ctx={{ root: previewRoot }} />}
            </div>
          )}
          {!args && !result && <pre className="ds-tool-field-body">{head}</pre>}
        </div>
      )}
      {preview.target?.owner === m.id && <InlinePreviewCard target={preview.target} onClose={preview.close} />}
      {m.delivery === "failed" && <button className="ds-delivery failed" onClick={onRetry}>{t("chat.delivery.failed", "投递失败 · 重发")}</button>}
    </>
  );
}

/** 工具首行 → 标题 + 参数摘要（旧数据没有 meta 时用） */
function splitToolHead(t: (k: string, f?: string) => string, head: string) {
  const parts = head.split(" · ");
  if (parts.length > 1) return { title: parts[0], summary: parts.slice(1).join(" · ") };
  const split = head.match(/^([A-Za-z_][\w.-]*)\s+(.+)$/);
  if (split) return { title: prettifyToolName(t, split[1]), summary: split[2] };
  return { title: head, summary: "" };
}

/** ACP 的英文状态 → 中文；老消息里的 `bash · completed` 在渲染时归一化 */
const ACP_STATUS_KEYS: Record<string, [string, string]> = {
  pending: ["chat.acp.pending", "排队中"], in_progress: ["chat.acp.running", "运行中"],
  running: ["chat.acp.running", "运行中"], completed: ["chat.acp.completed", "完成"],
  failed: ["chat.acp.failed", "失败"], cancelled: ["chat.acp.cancelled", "已取消"],
  canceled: ["chat.acp.cancelled", "已取消"], awaiting_approval: ["chat.acp.approval", "待批准"],
};
const acpStatusLabel = (t: (k: string, f?: string) => string, key: string) => {
  const hit = ACP_STATUS_KEYS[key];
  return hit ? t(hit[0], hit[1]) : key;
};

function prettifyToolName(t: (k: string, f?: string) => string, name: string) {
  const raw = String(name || "").trim();
  if (!raw) return t("chat.role.toolWord", "工具");
  if (/^[a-z][a-z0-9]*([_-][a-z0-9]+)+$/.test(raw)) {
    return raw.split(/[_-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  }
  if (/^[a-z][a-z0-9]*$/.test(raw)) return raw[0].toUpperCase() + raw.slice(1);
  return raw;
}

/** 返回首行（干了什么）与展开内容（命令 / 路径 / 输出） */
export function normalizeToolContent(t: (k: string, f?: string) => string, content: string) {
  const lines = String(content || "").split("\n");
  const head = (lines[0] || "").trim();
  const rest = lines.slice(1).join("\n").trim();
  const legacy = head.match(/^([^·]+?)\s*·\s*([a-z_]+)$/);
  if (legacy && ACP_STATUS_KEYS[legacy[2]]) {
    return { head: `${prettifyToolName(t, legacy[1])} · ${acpStatusLabel(t, legacy[2])}`, rest };
  }
  const parts = head.split(" · ");
  if (parts.length >= 2) parts[0] = prettifyToolName(t, parts[0]);
  return { head: parts.join(" · "), rest };
}

/** 历史行的时间按 10s 粒度刷新：每秒跳数字会让拖选位置抖动 */
export function coarseNow(now: number) {
  return Math.floor(now / 10000) * 10000;
}

export function firstLine(text: string) {
  return (text.split("\n")[0] || "").trim().slice(0, 120);
}
