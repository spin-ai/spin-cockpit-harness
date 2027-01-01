import { Fragment, memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { confirmDialog } from "./ConfirmHost";
import { createPortal } from "react-dom";
import { EmptyState } from "./EmptyState";
import { PageHeader } from "./PageHeader";
import { RowMenu } from "./RowMenu";
import { CheckSquareIcon, CopyIcon, FileTextIcon, LinkIcon, PencilIcon, PlusIcon, QuoteIcon, RefreshIcon, SearchIcon, SendIcon, SparkleIcon, TerminalIcon, XIcon } from "./Icons";
import { ArrowUpRightIcon, BoltIcon, CheckIcon, DotIcon, PauseIcon, QuestionIcon, ReplyIcon } from "./Icons";
import { FAMILY_UNIT, FAMILY_VERB, STATUS_LABEL, familyOf, formatDuration, humanArgs, isFileLike, objectOf, runsOfFamily, statusOf, summarizeFamilies, turnStatusOf, type ToolFamily, type ToolStatus } from "../tool-family";
import { ToolFamilyIcon } from "./ToolFamilyIcon";
import { UndoBar, type UndoAction } from "./UndoBar";
import { FileChip } from "./FileChip";
import { CAP_LABEL, DECISION_LABEL } from "../labels";
import { hm } from "../ui";
import { ACTIVE_RUN_STATUSES, handChainForTurn } from "../../electron/bot/hands.mjs";
import { RUN_STATUS } from "../ui";
import { useComposerHistory } from "./chat/useComposerHistory";
import { useZCodeSidebarSlot, ZCodeSidebarPortal } from "./zcodeSidebar";

/** Bot 页的时间：不是今天就带「月/日」前缀（其它页面只要 hh:mm） */
const botTime = (ts: number) => hm(ts, { date: true });
import { TrajectoryView, type TrajectoryRecord } from "./TrajectoryView";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "./Icons";
import { useT } from "../i18n";
import { MissionOverview } from "./TaskChat";
import { ChatMessage, RichText, ThoughtBlock, coarseNow } from "./chat/transcript";
import { MessageMedia } from "./chat/MessageMedia";
import { PluginChatCardView } from "./PluginChatCard";
import { ChatArtifacts } from "./ChatArtifacts";
import { InlinePreviewCard, useInlinePreview, type InlinePreviewTarget } from "./InlinePreview";
import { relTime, timeAgo } from "../ui";
import { assignmentsForBot } from "../selectors/assignments";
import { requestTerminalAdopt, requestTerminalAt } from "../terminal-events";
import { matchShortcut } from "../shortcuts";
import type { BotGroupMessage, BotItemCounts, Message, PluginChatCard, State } from "../types";

type Act = (type: string, payload?: unknown) => Promise<any>;

type Persona = { mission?: string; tone?: string; address?: string; length?: string; boundary?: string; habit?: string;
  /** 职责卡：目标 / 范围 / 交付物 / 不做 / 汇报口径（进 system prompt，见 buildSystemPrompt） */
  duty?: { goal?: string; scope?: string; deliverable?: string; forbidden?: string; report?: string } };
type RoutineRun = {
  id: string; routineId: string; botId: string; outcome: "fired" | "quiet" | "asked" | "blocked" | "failed" | "skipped" | "waiting" | "silent" | string;
  reason?: string; turnId?: string | null; at: number;
};
const ROUTINE_RUN_LABEL: Record<string, string> = {
  fired: "已开口", quiet: "判断不必说", asked: "问了人一句", blocked: "被拦", failed: "失败", skipped: "跳过", waiting: "等待中", silent: "沉默",
};
type Routine = {
  id: string; botId: string; name?: string; kind?: "daily" | "every" | "once" | "watch";
  atHour?: number; everyMs?: number; onceAt?: number; prompt?: string; enabled?: boolean;
  /** alongside = 到点就跑；in-chat = 等这个 bot 空下来（最多等 5 分钟） */
  mode?: "alongside" | "in-chat"; waitingSince?: number;
  watch?: { kind?: "file" | "cmd"; path?: string; cmd?: string };
  lastFiredAt?: number; lastError?: string; when?: string; nextAt?: number | null;
  due?: boolean; why?: string; lastRun?: RoutineRun | null;
};
type Policy = { maxTurnsPerHour?: number; minGapMs?: number; quietHours?: [number, number]; escalate?: string; whoCanAsk?: "owner" | "group" | "anyone" | { mode?: "owner" | "group" | "anyone"; members?: string[] };
  /** 到 80% 自动归档整理（默认开；false = 只手动） */
  tidyAuto?: boolean;
  /** 飞书 Bot 通道：启用 + 绑定会话（oc_ 群 / ou_ 单聊）；只回被 @ 的群消息 */
  feishu?: { enabled?: boolean; chatId?: string };
  notify?: { proactive?: boolean; needPermission?: boolean; taskDone?: boolean; failed?: boolean };
  standing?: { enabled?: boolean; maxRunsPerHour?: number };
  github?: { enabled?: boolean };
  linear?: { enabled?: boolean };
  webhook?: { enabled?: boolean; token?: string } };
type Bot = {
  id: string; name: string; avatar?: string; avatarClass?: string;
  persona?: Persona; capability?: "read" | "dispatch" | "work"; role?: "supervisor" | "worker";
  executorAgentId?: string | null; channels?: string[];
  /** 这个 bot 用哪个模型（空 = 跟随默认） */
  model?: string; effort?: string; skills?: string[];
  projectId?: string | null; hostId?: string | null; team?: string;
  plan?: { goal?: string; steps?: { text: string; status: string }[]; updatedAt?: number } | null;
  policy?: Policy; budget?: { tokensPerTurn?: number; tokensPerHour?: number };
  /** 只读自查：定时扫工作区 / 台账 / 失败的运行，只在有异常时开口 */
  lookAround?: {
    enabled?: boolean; everyMinutes?: number; maxPerDay?: number; lastAt?: number; dayKey?: string; countToday?: number; lastFound?: boolean;
    suggestions?: { key: string; title: string; why?: string; ask?: string; link?: string; createdAt?: number; status?: string }[];
  };
  status?: "active" | "paused"; mutedUntil?: number;
  createdAt?: number; updatedAt?: number;
};
type Turn = {
  id: string; botId: string; channel?: string;
  trigger?: { kind?: string; ref?: string }; input?: string;
  injected?: { layer: string; id: string; title: string }[];
  reply?: string; decision?: "answered" | "replied" | "reported" | "noted" | "silent" | "blocked" | "escalated" | "asked" | "streaming" | "interrupted" | "failed" | "watching" | "quiet";
  /** 人对这一轮的评价（up / down；null = 没评） */
  feedback?: "up" | "down" | null;
  /** noted 回合：这句话是哪个执行体回的（终端 / 对话里的 agent） */
  from?: string | null;
  todoId?: string | null;
  runId?: string | null;
  proposal?: { title: string; desc: string; dismissed?: boolean; acceptedAt?: number } | null;
  reason?: string; cost?: { tokens?: number | null; ms?: number; ttftMs?: number | null; model?: string; rounds?: number | null; toolCalls?: number | null };
  /** 这一轮为什么停（轮数 / 循环 / 预算 / 超时）；空 = 正常说完 */
  stopReason?: string;
  /** 上下文账：注入了多少字符、记忆占多少、是否带摘要 */
  context?: { chars?: number; memory?: number; memoryRaw?: number; history?: number; digest?: boolean; memoryUsedPct?: number; memoryLines?: { total?: number; loaded?: number; dropped?: number; cap?: number; budget?: number }; sections?: Record<string, number> };
  /** 这一轮用过的工具（只读）：name / args / ms / ok / preview */
  tools?: { name: string; args?: string; argsRaw?: string; result?: string; at?: number; ms?: number; ok?: boolean; rejected?: boolean; preview?: string; family?: ToolFamily; statusKind?: ToolStatus; durationMs?: number; agentId?: string | null }[];
  /** 结构化轨迹：每次模型请求（usage / TTFT 可算）+ 每次工具调用（原始参数 / 完整输出） */
  trace?: TraceEvent[];
  /** 这一轮落下的日程建议：模型只出草稿，人点「建日程」后才写 routines */
  routineProposal?: { name?: string; kind?: string; prompt?: string; when?: string; mode?: string; atHour?: number; everyMs?: number; onceAt?: number; watch?: { kind?: string; path?: string; cmd?: string }; dismissed?: boolean; acceptedAt?: number } | null;
  /** 已确认建成的日程 id（卡片改显示「已建」） */
  routineId?: string | null;
  /** 这一轮落在哪个会话（ORCA 的 Chats）；老回合为空 = 默认会话 */
  threadId?: string | null;
  /** 插件斜杠命令落下的交互卡片 */
  pluginCard?: PluginChatCard | null;
  createdAt: number;
};
/** 记忆整理计划（主进程算，UI 只展示与确认） */
type TidyPlan = {
  ready: boolean; ratio: number; used: number; budget: number; target: number;
  need: number; freed: number; short?: boolean; reason?: string;
  picks: { id: string; layer: string; title: string; chars: number; score: number }[];
  usage?: { entries?: number; notes?: number; dropped?: number };
};
type TidyRun = {
  id: string; botId: string; at: number; trigger: "auto" | "manual" | "ops" | "undo" | string;
  archived: { id: string; layer: string; title: string; chars: number }[];
  ops?: { op: string; ids?: string[]; newId?: string; title?: string; topic?: string; reason?: string }[];
  freed: number; usedBefore: number; budget: number; undoneAt?: number;
};
type TidyOpsDraft = {
  ok?: boolean; error?: string; accepted?: { op: string; ids: string[]; title?: string; layer?: string; topic?: string; reason?: string }[];
  rejected?: { op?: unknown; reason: string }[];
  summary?: { total: number; removed: number; demoted: number; added: number; kept: number; maxRemoved: number };
  entries?: number;
};
/** 一个 bot 的会话（照搬 ORCA 的 Chats）：标题 / 最后一句 / 条数 */
type Chat = { id: string; title: string; createdAt: number; updatedAt: number; count: number; last: string; lastAt: number };
type Ask = { turnId: string; botId: string; text: string; createdAt: number };

type TraceEvent = {
  kind: "request" | "thought" | "tool";
  round?: number;
  at?: number;
  ms?: number;
  usage?: Record<string, number>;
  ttft?: number;
  text?: string;
  name?: string;
  args?: string;
  argsRaw?: string;
  result?: string;
  ok?: boolean;
  rejected?: boolean;
  family?: string;
  statusKind?: string;
  durationMs?: number;
  agentId?: string | null;
};

/** 一轮的完整轨迹：思考 / 工具调用 / 终端；run 的 messages 优先，其次 bot 只读工具 */
type TraceStep = {
  id: string;
  kind: "thought" | "tool" | "terminal";
  title: string;
  summary?: string;
  output?: string;
  at?: number;
  ok?: boolean;
  /** 结构化字段（主进程写入）：家族 / 状态 / 耗时 / 父调用 / 归属 */
  family?: ToolFamily;
  status?: ToolStatus;
  durationMs?: number;
  parentToolId?: string | null;
  agentId?: string | null;
};

type RailTab = "messages" | "items" | "schedule" | "settings";

function BotRailTabs({ tab, onTab }: { tab: RailTab; onTab: (t: RailTab) => void }) {
  const t = useT();
  return (
    <div className="bot-rail-tabs">
      <button className={tab === "messages" ? "on" : ""} onClick={() => onTab("messages")}>{t("bot.messages", "消息")}</button>
      <button className={tab === "items" ? "on" : ""} onClick={() => onTab("items")}>{t("bot.items", "待办")}</button>
      <button className={tab === "schedule" ? "on" : ""} onClick={() => onTab("schedule")}>{t("bot.schedule", "调度")}</button>
      <button className={tab === "settings" ? "on" : ""} onClick={() => onTab("settings")}>{t("bot.settings", "设置")}</button>
    </div>
  );
}

/**
 * 调度：跨项目的 Mission 与未绑定任务的会话。
 *
 * 为什么放在机器人页：Mission 是「谁带着干」的事（主管 + 子任务），
 * 不是某个项目的终端里的事；跨项目会话同理——它们不属于任何一栏任务列表。
 */
function SchedulePanel({ state, act, onOpenThread }: { state?: State | null; act: Act; onOpenThread: (id: string) => void }) {
  const [openIds, setOpenIds] = useState<string[]>([]);
  if (!state) return <div className="bot-aside-body"><p className="bot-note">还没有项目数据。</p></div>;
  const missions = (state.todos ?? []).filter((t) => t.kind === "mission")
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6);
  const loose = (state.threads ?? []).filter((t) => !t.todoId && t.kind !== "bot")
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8);
  const latestPlan = (missionId: string) => [...(state.missionPlans ?? [])]
    .filter((p) => p.missionId === missionId)
    .sort((a, b) => b.revision - a.revision)[0] ?? null;
  const toggle = (id: string) => setOpenIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  return (
    <div className="bot-aside-body bot-schedule">
      <div className="bot-sched-label">Mission 调度</div>
      {missions.length === 0 ? (
        <p className="inline-empty">还没有 Mission。在对话里让主管拆目标，计划会先落到这里等审批。</p>
      ) : missions.map((m) => (
        <MissionOverview
          key={m.id}
          mission={m}
          plan={latestPlan(m.id)}
          delegations={(state.delegations ?? []).filter((d) => d.missionId === m.id)}
          state={state}
          act={act}
          onOpenThread={onOpenThread}
          open={openIds.includes(m.id)}
          onToggle={() => toggle(m.id)}
        />
      ))}

      <div className="bot-sched-label">跨项目会话</div>
      {loose.length === 0 ? (
        <p className="inline-empty">没有未绑定任务的会话。</p>
      ) : loose.map((t) => (
        <button key={t.id} className="bot-sched-row" onClick={() => onOpenThread(t.id)} title={t.title || "新任务"}>
          <span className="ellipsis">{t.title || "新会话"}</span>
          <span className="tiny faint">{relTime(t.updatedAt || t.createdAt)}</span>
        </button>
      ))}
    </div>
  );
}




/* ---------------------------------------------------------------- Items 台账 */

type ItemStatus = "planned" | "working" | "waiting" | "needs_you" | "done" | "canceled";
type ItemAsk = {
  context?: string;
  status?: string;
  answer?: string;
  questions?: { text: string; multi?: boolean; options?: { label: string; recommended?: boolean }[] }[];
} | null;
type ItemRow = {
  id: string; label: string; title: string; status: ItemStatus; body?: string;
  waitingOn?: string; staleNow?: boolean; snoozed?: boolean; linkCount?: number; ask?: ItemAsk;
  createdAt?: number; updatedAt?: number;
};
type ItemsPage = { rows: ItemRow[]; total: number; page: number; size: number; pages: number; counts: Record<string, number> };
type ItemDetail = ItemRow & {
  links?: { id: string; kind: string; ref: string; title?: string }[];
  events?: { id: string; kind: string; text: string; author?: string; at: number; attachments?: { name: string; path: string }[] }[];
};

const ITEM_STATUS_LABEL: Record<string, string> = {
  planned: "计划中", working: "在做", waiting: "等外部", needs_you: "等你决定", done: "已完成", canceled: "已取消",
};

/**
 * 待办（台账）：一张表回答「它在干什么 / 需要我决定什么」。
 * 一页 50 条、翻页不重排（AGENTS.md 第 19 条）；点开一条只在原位展开，不改列表顺序。
 */
function ItemsPanel({ botId, act, notify, refresh }: { botId: string; act: Act; notify: (m: string) => void; refresh: string }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("");
  const [data, setData] = useState<ItemsPage | null>(null);
  const [openId, setOpenId] = useState("");
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [comment, setComment] = useState("");
  const load = useCallback(async () => {
    const res = (await act("botItemsList", { botId, status: filter, page })) as ItemsPage | null;
    if (res) setData(res);
  }, [act, botId, filter, page]);
  useEffect(() => { if (botId) void load(); }, [load, refresh, botId]);

  const openDetail = async (id: string) => {
    if (openId === id) { setOpenId(""); setDetail(null); return; }
    setOpenId(id);
    setDetail(null);
    const res = (await act("botItemGet", { botId, item: id })) as ItemDetail | null;
    setDetail(res);
  };
  const patch = (id: string, p: Record<string, unknown>) => {
    setBusy(id);
    void (async () => {
      const res = (await act("botItemSet", { botId, item: id, ...p })) as { ok?: boolean; error?: string } | null;
      if (res && res.ok === false) notify(res.error || "没改成");
      await load();
      if (openId === id) setDetail((await act("botItemGet", { botId, item: id })) as ItemDetail | null);
      setBusy("");
    })();
  };
  const say = (id: string, text: string, kind = "comment") => {
    const body = text.trim();
    if (!body) return;
    setBusy(id);
    void (async () => {
      const res = (await act("botItemComment", { botId, item: id, text: body, kind })) as { ok?: boolean; error?: string } | null;
      if (res && res.ok === false) notify(res.error || "没写上");
      setComment("");
      await load();
      setDetail((await act("botItemGet", { botId, item: id })) as ItemDetail | null);
      setBusy("");
    })();
  };

  return (
    <div className="bot-items">
      <div className="row gap6 wrap">
        <select className="project-filter" aria-label={t("bot.itemsFilter", "按状态筛选")} value={filter} onChange={(e) => { setPage(1); setFilter(e.target.value); }}>
          <option value="">{t("bot.itemsOpen", "未结束")}</option>
          <option value="needs_you">{ITEM_STATUS_LABEL.needs_you}</option>
          <option value="working">{ITEM_STATUS_LABEL.working}</option>
          <option value="waiting">{ITEM_STATUS_LABEL.waiting}</option>
          <option value="planned">{ITEM_STATUS_LABEL.planned}</option>
          <option value="done">{ITEM_STATUS_LABEL.done}</option>
          <option value="canceled">{ITEM_STATUS_LABEL.canceled}</option>
        </select>
        <span className="tiny faint">
          {data ? `${data.total} 条 · ${data.page}/${data.pages} 页` : "…"}
          {data && data.counts?.needsYou ? ` · 待你决定 ${data.counts.needsYou}` : ""}
        </span>
      </div>
      {data && data.rows.length === 0 && (
        <p className="bot-note">{filter ? "这个状态下没有。" : "台账还是空的：它在干活时会用 item_add 记一条（状态 + 链接 + 结论）。"}</p>
      )}
      {data?.rows.map((it) => (
        <div className="bot-item-row" key={it.id}>
          <div className="bot-item-head">
            <button className="bot-item-open" onClick={() => void openDetail(it.id)} aria-expanded={openId === it.id} title="展开这一条">
              <span className="mono tiny faint">{it.label}</span>
              <b className="ellipsis">{it.title}</b>
              <span className="tag">{ITEM_STATUS_LABEL[it.status] || it.status}</span>
            </button>
            <RowMenu title="这条待办">
              <button disabled={busy === it.id} onClick={() => patch(it.id, { status: "working" })}>标成「在做」</button>
              <button disabled={busy === it.id} onClick={() => patch(it.id, { status: "needs_you" })}>标成「等你决定」</button>
              <button disabled={busy === it.id} onClick={() => patch(it.id, { status: "done" })}>标完成</button>
              <button disabled={busy === it.id} onClick={() => patch(it.id, { status: "canceled" })}>取消这条</button>
              <button disabled={busy === it.id} onClick={() => patch(it.id, { snooze: "tomorrow" })}>明天 9 点再提醒</button>
              <button disabled={busy === it.id} onClick={() => patch(it.id, { snooze: "week" })}>一周后再提醒</button>
            </RowMenu>
          </div>
          {(it.waitingOn || it.snoozed || it.staleNow || it.linkCount) ? (
            <div className="bot-item-sub tiny faint">
              {it.waitingOn ? `等：${it.waitingOn}` : ""}
              {it.snoozed ? `${it.waitingOn ? " · " : ""}snooze 中` : ""}
              {it.staleNow ? `${it.waitingOn || it.snoozed ? " · " : ""}好几天没动` : ""}
              {it.linkCount ? `${it.waitingOn || it.snoozed || it.staleNow ? " · " : ""}${it.linkCount} 个链接` : ""}
            </div>
          ) : null}
          {openId === it.id && detail?.id === it.id && (
            <div className="bot-item-detail">
              {detail.body && <p className="bot-item-body">{detail.body}</p>}
              {detail.ask?.questions?.map((q, qi) => (
                <div className="bot-item-ask" key={`${it.id}-q${qi}`}>
                  {qi === 0 && detail.ask?.context && <p className="tiny faint">{detail.ask.context}</p>}
                  <b>{q.text}</b>
                  <div className="row gap6 wrap">
                    {(q.options || []).map((o) => (
                      <button
                        key={o.label}
                        className={`btn tiny${o.recommended ? " primary" : ""}`}
                        disabled={busy === it.id || detail.ask?.status === "answered"}
                        onClick={() => say(it.id, o.label, "answer")}
                        title={o.recommended ? "它建议这个" : ""}
                      >{o.label}{o.recommended ? " · 建议" : ""}</button>
                    ))}
                  </div>
                  {detail.ask?.status === "answered" && <span className="tiny faint">已答：{detail.ask.answer}</span>}
                </div>
              ))}
              {(detail.links || []).length > 0 && (
                <div className="bot-item-links">
                  {(detail.links || []).map((l) => (
                    <span className="tag" key={l.id} title={l.ref}>{l.kind} · {l.title || l.ref}</span>
                  ))}
                </div>
              )}
              <div className="bot-item-actions">
                <input
                  className="bot-chat-search"
                  value={comment}
                  placeholder="留一句（结论 / 证据）…"
                  aria-label="台账留言"
                  onChange={(e) => setComment(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); say(it.id, comment); } }}
                />
                <button className="btn tiny" disabled={busy === it.id || !comment.trim()} onClick={() => say(it.id, comment)}>记一句</button>
              </div>
              {(detail.events || []).slice(-4).map((ev) => (
                <div className="bot-item-event tiny faint" key={ev.id}>
                  <span className="mono">{botTime(ev.at)}</span>
                  <span>
                    {ev.author === "owner" ? "你" : "它"}{ev.text ? `：${ev.text}` : "："}
                    {(ev.attachments || []).map((a) => (
                      <span className="bot-item-file" key={a.path} title={a.path}>{a.name}</span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {data && data.pages > 1 && (
        <div className="row gap6">
          <button className="btn tiny" disabled={data.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
          <button className="btn tiny" disabled={data.page >= data.pages} onClick={() => setPage((p) => p + 1)}>下一页</button>
        </div>
      )}
    </div>
  );
}

/** 把一轮轮回合拆成轨迹记录：输入 / 思考 / 工具 / 回复 / 终端 */
function trajectoryRecords(turns: Turn[], state?: State | null): TrajectoryRecord[] {
  const out: TrajectoryRecord[] = [];
  turns.forEach((turn, index) => {
    const n = index + 1;
    const base = turn.createdAt || Date.now();
    const push = (rec: Omit<TrajectoryRecord, "turn" | "turnId">) => out.push({ ...rec, turn: n, turnId: turn.id });
    if (turn.input) push({ id: `${turn.id}-user`, kind: "user", at: base, ms: 1, title: "用户", text: turn.input });
    for (const injected of turn.injected || []) {
      push({ id: `${turn.id}-ctx-${injected.layer}-${injected.id}`, kind: "context", at: base, ms: 1, title: injected.layer, text: injected.title });
    }
    const usageText = (usage?: Record<string, number>) => {
      if (!usage) return undefined;
      const total = usage.total_tokens ?? ((usage.prompt_tokens || 0) + (usage.completion_tokens || 0));
      if (!total) return undefined;
      return `${total} tokens${usage.prompt_tokens ? ` · in ${usage.prompt_tokens}` : ""}${usage.completion_tokens ? ` · out ${usage.completion_tokens}` : ""}`;
    };
    const events = turn.trace || [];
    if (events.length) {
      events.forEach((event, index) => {
        if (event.kind === "request") {
          push({
            id: `${turn.id}-req-${event.round ?? index}`,
            kind: "assistant",
            at: event.at || base,
            ms: event.ms || 1,
            title: "模型请求",
            text: event.text || "",
            usage: [usageText(event.usage), event.ttft ? `TTFT ${event.ttft}ms` : ""].filter(Boolean).join(" · ") || undefined,
          });
        } else {
          push({
            id: `${turn.id}-evt-${event.at || index}-${event.name || index}`,
            kind: "tool",
            at: event.at || base,
            ms: event.ms || 1,
            title: event.name || "工具",
            args: event.argsRaw,
            result: event.result,
            text: event.ok === false ? "失败" : undefined,
          });
        }
      });
    } else {
      const msgs = turn.runId
        ? (state?.messages || []).filter((m) => m.runId === turn.runId && (m.kind === "tool" || m.kind === "thought"))
        : [];
      if (msgs.length) {
        for (const m of msgs) {
          const raw = String(m.content || "");
          const [head, ...rest] = raw.split("\n");
          if (m.kind === "thought") {
            push({ id: m.id, kind: "thought", at: m.createdAt, ms: 1, title: "思考", text: raw });
          } else {
            const [name, ...args] = head.split(/\s*·\s*|:\s*/);
            push({
              id: m.id, kind: "tool", at: m.createdAt, ms: 1, title: m.meta?.title || name || "工具",
              args: m.meta?.input || args.join(" · ") || head,
              result: m.meta?.output || rest.join("\n").trim() || undefined,
              text: m.meta?.status === "failed" ? "失败" : undefined,
            });
          }
        }
      } else {
        for (const [i, tool] of (turn.tools || []).entries()) {
          push({ id: `${turn.id}-tool-${i}`, kind: "tool", at: tool.at || base, ms: tool.ms || 1, title: tool.name, args: tool.argsRaw || tool.args, result: tool.result || tool.preview, text: tool.ok === false ? "失败" : undefined });
        }
      }
      if (turn.reply) {
        push({ id: `${turn.id}-assistant`, kind: "assistant", at: base + (turn.cost?.ms || 1), ms: turn.cost?.ms || 1, title: "助手", text: turn.reply });
      }
    }
    if (!turn.reply && turn.decision !== "replied" && (turn.decision === "silent" || turn.decision === "blocked" || turn.decision === "interrupted" || turn.decision === "quiet")) {
      const label = turn.decision === "blocked" ? "被拦" : turn.decision === "interrupted" ? "被打断" : turn.decision === "quiet" ? "没说什么" : "沉默";
      push({ id: `${turn.id}-silent`, kind: "assistant", at: base + 1, ms: 1, title: label, text: turn.reason || "没有开口" });
    }
    const run = turn.runId ? state?.runs?.find((r) => r.id === turn.runId) : undefined;
    if (run?.terminalId) push({ id: `${turn.id}-terminal`, kind: "terminal", at: base + (turn.cost?.ms || 1), ms: 1, title: "终端", args: run.status });
  });
  return out;
}

function traceStepsOf(turn: Turn, state?: State | null): TraceStep[] {
  const msgs = turn.runId
    ? (state?.messages ?? []).filter((m) => m.runId === turn.runId && (m.kind === "thought" || m.kind === "tool"))
    : [];
  const steps: TraceStep[] = msgs.map((m) => {
    const lines = String(m.content || "").split("\n");
    const head = (lines[0] || "").trim();
    const rest = lines.slice(1).join("\n").trim();
    if (m.kind === "thought") {
      return { id: m.id, kind: "thought", family: "think", status: "done", title: "思考", summary: head, output: String(m.content || "").trim(), at: m.createdAt };
    }
    const [title, ...tail] = head.split(/\s*·\s*|:\s*/);
    return {
      id: m.id,
      kind: "tool",
      title: m.meta?.title || title || "工具",
      summary: m.meta?.input || tail.join(" · ") || head,
      output: m.meta?.output || rest || undefined,
      at: m.createdAt,
      // 结构化优先：家族 / 状态 / 耗时 / 父调用都从 meta 读，正则只给旧数据兜底
      family: familyOf(m.meta, { title: m.meta?.title, content: head }),
      status: statusOf(m.meta),
      durationMs: m.meta?.durationMs,
      parentToolId: m.meta?.parentToolId ?? null,
      agentId: m.meta?.agentId ?? null,
    };
  });
  // 普通 bot 聊天没有 runId，但 trace 里完整记着 thought / tool（agent-loop 的 events + toolTrace）；
  // 之前只读 messages/tools 会漏掉这些思考步骤，看起来像「没有过程」
  if (!steps.length && turn.trace?.length) {
    for (const [i, ev] of turn.trace.entries()) {
      if (ev.kind === "thought" && String(ev.text || "").trim()) {
        const text = String(ev.text || "").trim();
        steps.push({
          id: `${turn.id}-thought-${i}`,
          kind: "thought",
          family: "think",
          status: "done",
          title: "思考",
          summary: text.split("\n")[0].slice(0, 120),
          output: text,
          at: ev.at,
          durationMs: ev.ms,
        });
        continue;
      }
      if (ev.kind === "tool") {
        steps.push({
          id: `${turn.id}-tool-${i}`,
          kind: "tool",
          title: ev.name || "工具",
          summary: ev.argsRaw || ev.args || "",
          output: ev.result,
          ok: ev.ok,
          at: ev.at,
          family: (ev.family as ToolFamily) || familyOf(null, { title: ev.name }),
          status: (ev.statusKind as ToolStatus) || (ev.rejected ? "denied" : ev.ok === false ? "failed" : "done"),
          durationMs: ev.durationMs ?? ev.ms,
          agentId: ev.agentId ?? null,
        });
      }
    }
  }
  if (!steps.length && turn.tools?.length) {
    for (const [i, tool] of turn.tools.entries()) {
      steps.push({
        id: `${turn.id}-tool-${i}`,
        kind: "tool",
        title: tool.name,
        summary: tool.argsRaw || (tool.args && tool.args !== "{}" ? tool.args : ""),
        output: tool.result || tool.preview,
        ok: tool.ok,
        family: tool.family || familyOf(null, { title: tool.name }),
        status: tool.statusKind || (tool.rejected ? "denied" : tool.ok === false ? "failed" : "done"),
        durationMs: tool.durationMs ?? tool.ms,
        agentId: tool.agentId ?? null,
      });
    }
  }
  const run = turn.runId ? state?.runs?.find((r) => r.id === turn.runId) : undefined;
  if (run?.terminalId) {
    steps.push({ id: `${run.id}-terminal`, kind: "terminal", title: "终端", summary: run.status, at: turn.createdAt });
  }
  return steps;
}

type BotPreviewApi = {
  target: InlinePreviewTarget | null;
  openFile: (owner: string, path: string, opts?: { root?: string; name?: string; line?: number }) => void;
  openText: (owner: string, title: string, text: string, mono?: boolean) => void;
  close: () => void;
};

function ToolCard({ step, child = false, preview, previewRoot }: { step: TraceStep; child?: boolean; preview?: BotPreviewApi; previewRoot?: string }) {
  const out = step.output || "";
  const family = step.family || familyOf(null, { title: step.title });
  const state = step.status || (step.ok === false ? "failed" : "done");
  const ms = formatDuration(step.durationMs);
  const body = (inner: React.ReactNode) => <div className="ds-card-body">{inner}</div>;
  const head = (icon: React.ReactNode, title: string, summary?: React.ReactNode, extra?: React.ReactNode) => (
    <>
      <span className="ds-row-icon" aria-hidden>{icon}</span>
      <span className="ds-tool-title">{title}</span>
      {summary && <><span className="ds-sep" aria-hidden /><span className="ds-tool-summary">{summary}</span></>}
      {extra}
      {state !== "done" && <span className={`ds-tool-status ${state}`}>{STATUS_LABEL[state]}</span>}
      {ms && <span className="ds-tool-ms mono">{ms}</span>}
      <ChevronDownIcon size={14} className="ds-tool-chev" />
    </>
  );

  const depthClass = child ? "ds-tool-card child" : "ds-tool-card";
  const object = objectOf(null, family, step.summary || "");
  // 不用语义名时用家族动词（已执行 / 已读取）；工具名本身在卡片标题里
  const label = FAMILY_VERB[family];
  const human = humanArgs(step.summary || "");
  const fileLike = (family === "read" || family === "edit") && isFileLike(object);
  if (family === "run") {
    return (
      <details className={depthClass}>
        <summary className="ds-tool-main">{head(<TerminalIcon size={14} />, label, human || "命令")}</summary>
        {body(
          <>
            <div className="ds-term-cmd">$ {step.summary || ""}</div>
            {out && <pre className="ds-term-out">{out}</pre>}
          </>,
        )}
      </details>
    );
  }
  if (family === "edit") {
    const lines = out.split("\n");
    const added = lines.filter((x) => x.startsWith("+") && !x.startsWith("+++")).length;
    const removed = lines.filter((x) => x.startsWith("-") && !x.startsWith("---")).length;
    return (
      <details className={depthClass}>
        <summary className="ds-tool-main">{head(<PencilIcon size={14} />, label, step.summary, <span className="ds-stat"><em>+{added}</em> <i>-{removed}</i></span>)}</summary>
        {body(
          <pre className="ds-diff">{lines.map((line, i) => (
            <span key={i} className={line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : ""}>{line}{"\n"}</span>
          ))}</pre>,
        )}
      </details>
    );
  }
  if (family === "read") {
    const lineCount = out ? out.split("\n").length : 0;
    const open = () => preview?.openFile(step.id, object, { root: previewRoot, name: object.split("/").pop() });
    return (
      <>
        <details className={depthClass}>
          <summary className="ds-tool-main">{head(<FileTextIcon size={14} />, label, fileLike ? <FileChip path={object} onOpen={preview ? open : undefined} /> : (human || ""), lineCount ? <span className="ds-stat">{lineCount} 行</span> : null)}</summary>
          {body(<pre className="ds-card-pre">{out || "（没有内容）"}</pre>)}
        </details>
        {preview?.target?.owner === step.id && <InlinePreviewCard target={preview.target} onClose={preview.close} />}
      </>
    );
  }
  if (family === "search") {
    const hits = out ? out.split("\n").filter(Boolean).length : 0;
    return (
      <details className={depthClass}>
        <summary className="ds-tool-main">{head(<SearchIcon size={14} />, label, human, hits ? <span className="ds-stat">{hits} 处</span> : null)}</summary>
        {body(<pre className="ds-card-pre">{out || "没有命中"}</pre>)}
      </details>
    );
  }
  if (family === "net") {
    return (
      <details className={depthClass}>
        <summary className="ds-tool-main">{head(<LinkIcon size={14} />, label, step.summary)}</summary>
        {body(<pre className="ds-card-pre">{out || "没有返回内容"}</pre>)}
      </details>
    );
  }
  // mcp / plan / other：外部工具与计划卡同一种「输入 → 输出」结构，标题保留工具自己的名字
  return (
    <details className={depthClass} data-family={family}>
      <summary className="ds-tool-main">{head(<ToolFamilyIcon family={family} />, label, human)}</summary>
      {body(
        <div className="ds-io-card">
          {step.summary && <div className="ds-io-row"><span>输入</span><pre>{step.summary}</pre></div>}
          {out && <div className="ds-io-row"><span>输出</span><pre>{out}</pre></div>}
        </div>,
      )}
    </details>
  );
}

/**
 * 这一轮派出去的活：`我做的 · FEAT-1 标题 · 运行中 · 最近改 src/App.tsx`。
 * 只画一行文字 + 两个可点段，不新增卡片；没有派活的回合什么都不画。
 */
function HandsRow({ turn, state, onOpenTodo, onOpenRun }: {
  turn: Turn; state?: State | null;
  onOpenTodo?: (id: string) => void;
  onOpenRun?: (runId: string) => void;
}) {
  const t = useT();
  const chain = handChainForTurn(turn, { todos: state?.todos || [], runs: state?.runs || [] });
  if (!chain) return null;
  const { todo, run, extra } = chain;
  const lastStep = run
    ? [...(state?.messages || [])].reverse().find((m) => m.runId === run.id && (m.kind === "tool" || m.kind === "thought"))
    : null;
  const lastText = String(lastStep?.meta?.title || lastStep?.content || "")
    .split("\n")[0].replace(/^run:\s*/i, "").trim().slice(0, 48);
  const live = Boolean(run && ACTIVE_RUN_STATUSES.includes(run.status));
  return (
    <div className="ds-hands">
      <span className="ds-hands-label">{t("bot.hands.label", "我做的")}</span>
      {todo && (
        <button
          className="ds-hand"
          title={`${todo.key || ""} ${todo.title || ""}`.trim()}
          onClick={() => onOpenTodo?.(todo.id)}
          aria-label={`${t("bot.hands.openTodo", "打开任务")} ${todo.key || todo.title || ""}`}
        >
          <CheckSquareIcon size={12} />
          {todo.key && <span className="mono">{todo.key}</span>}
          <span className="ellipsis">{todo.title || ""}</span>
        </button>
      )}
      {extra > 0 && <span className="ds-hand-more">+{extra}</span>}
      {run && (
        <button
          className={`ds-hand${live ? " is-live" : ""}`}
          title={t("bot.hands.openRun", "看这次运行的轨迹")}
          onClick={() => onOpenRun?.(run.id)}
          aria-label={t("bot.hands.openRun", "看这次运行的轨迹")}
        >
          <BoltIcon size={12} />
          <span>{RUN_STATUS[run.status] || run.status}</span>
          {lastText && <span className="ds-hand-last ellipsis">· {lastText}</span>}
        </button>
      )}
    </div>
  );
}

function TraceThought({ step, turnCreatedAt, now }: { step: TraceStep; turnCreatedAt: number; now: number }) {
  const text = String(step.output || step.summary || "").trim();
  if (!text) return null;
  const message: Message = {
    id: step.id, threadId: "", todoId: null, runId: null,
    role: "agent", kind: "thought", content: text, injected: false,
    createdAt: step.at || turnCreatedAt,
  };
  return <ThoughtBlock message={message} now={now} />;
}

function TraceStepRun({ bundle, preview, previewRoot }: {
  bundle: { family: ToolFamily; items: TraceStep[] };
  preview?: BotPreviewApi; previewRoot?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const fam = bundle.family;
  const bad = bundle.items.some((step) => (step.status || "done") === "failed" || step.ok === false);
  return (
    <div className="ds-step-run">
      <button
        type="button"
        className="ds-tool-main ds-step-run-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={open ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
      >
        <span className="ds-row-icon" aria-hidden><ToolFamilyIcon family={fam} /></span>
        <span className="ds-tool-title">{FAMILY_VERB[fam]}</span>
        <span className="ds-tool-summary">{bundle.items.length} {FAMILY_UNIT[fam] || t("chat.unit.steps", "步")}</span>
        {bad && <span className="ds-tool-status failed">{t("chat.tool.hasFailure", "有失败")}</span>}
        <ChevronDownIcon size={14} className="ds-tool-chev" />
      </button>
      {open && bundle.items.map((item) => (
        <ToolCard step={item} key={item.id} child={false} preview={preview} previewRoot={previewRoot} />
      ))}
    </div>
  );
}

const BotTrace = memo(function BotTrace({ turn, state, preview, previewRoot, now }: { turn: Turn; state?: State | null; preview?: BotPreviewApi; previewRoot?: string; now: number }) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const steps = traceStepsOf(turn, state);
  const run = turn.runId ? state?.runs?.find((r) => r.id === turn.runId) : undefined;
  const toolSteps = steps.filter((step) => step.kind !== "thought");
  const familySummary = summarizeFamilies(toolSteps.map((step) => step.family || familyOf(null, { title: step.title })));
  const summary = familySummary || (steps.some((step) => step.kind === "thought") ? t("chat.process.thoughtOnly", "思考") : "");
  const traceState = turnStatusOf(steps.map((step) => step.status || (step.ok === false ? "failed" : "done")));
  const active = Boolean(run && ACTIVE_RUN_STATUSES.includes(run.status));
  const running = active || traceState === "running" || traceState === "waiting";
  const failed = traceState === "failed" || traceState === "denied" || traceState === "stopped" || turn.decision === "failed" || turn.decision === "interrupted";
  const defaultOpen = failed || running || !String(turn.reply || "").trim();
  const [open, setOpen] = useState(defaultOpen);
  const touched = useRef(false);
  useEffect(() => { if (!touched.current) setOpen(defaultOpen); }, [defaultOpen]);
  if (!steps.length) return null;
  const visible = showAll || steps.length <= 20 ? steps : steps.slice(steps.length - 20);
  const hidden = steps.length - visible.length;
  const label = failed ? t("chat.process.failed", "处理失败") : running ? t("chat.process.running", "正在处理") : t("chat.process.done", "已处理");
  const durationMs = Math.max(0, ...steps.map((step) => Number(step.durationMs) || 0));
  const durationLabel = formatDuration(durationMs);
  return (
    <div className={`ds-process k-${traceState}${open ? " open" : ""}`}>
      <button
        type="button"
        className="ds-process-head"
        onClick={() => { touched.current = true; setOpen((v) => !v); }}
        aria-expanded={open}
        title={open ? t("chat.process.hide", "收起处理过程") : t("chat.process.show", "展开处理过程")}
      >
        <ChevronDownIcon size={14} className="ds-process-chev" />
        <span className="ds-process-label">{label}</span>
        <span className="ds-sep" aria-hidden />
        <span className="ds-process-summary">{`${steps.length} ${t("chat.unit.steps", "步")}${summary ? ` · ${summary}` : ""}`}</span>
        {durationLabel && <span className="ds-steps-time mono">{durationLabel}</span>}
      </button>
      {open && (
        <div className="ds-process-body">
          {hidden > 0 && (
            <button className="ds-steps-more" onClick={() => setShowAll(true)}>显示更早 {hidden} 步</button>
          )}
          {runsOfFamily(visible, (step) => step.family || familyOf(null, { title: step.title })).map((bundle) => {
            if (bundle.items.length >= 3) {
              return <TraceStepRun key={`run-${bundle.items[0].id}`} bundle={bundle} preview={preview} previewRoot={previewRoot} />;
            }
            const step = bundle.items[0];
            const child = Boolean(step.parentToolId);
            if (step.kind === "terminal") {
              return (
                <div className="ds-tool-row" key={step.id}>
                  <span className="ds-row-icon" aria-hidden><TerminalIcon size={14} /></span>
                  <span className="ds-tool-main-static">
                    <span className="ds-tool-title">终端</span>
                    <span className="ds-sep" aria-hidden />
                    <span className="ds-tool-summary">{step.summary || "pty"}</span>
                  </span>
                  {run?.terminalId && (
                    <button
                      className="ds-action-text"
                      onClick={() => requestTerminalAdopt({ terminalId: run.terminalId!, cwd: run.cwd || "", title: "Agent 终端" })}
                    >
                      打开终端
                    </button>
                  )}
                </div>
              );
            }
            if (step.kind === "thought") return <TraceThought key={step.id} step={step} turnCreatedAt={turn.createdAt} now={now} />;
            return <ToolCard step={step} child={child} key={step.id} preview={preview} previewRoot={previewRoot} />;
          })}
        </div>
      )}
    </div>
  );
});

/** 这一句对应的 run 轨迹（tool / thought）；点「在终端查看」落到它的 pty */
const TraceDetails = memo(function TraceDetails({ runId, botName, state }: { runId?: string | null; botName?: string; state?: State | null }) {
  if (!runId) return null;
  const run = state?.runs?.find((r) => r.id === runId) ?? null;
  const trace = (state?.messages ?? []).filter((m) => m.runId === runId && (m.kind === "tool" || m.kind === "thought"));
  return (
    <details className="im-trace">
      <summary>
        轨迹
        {run && <span className={`tag ${run.status === "failed" ? "fail" : run.status === "done" ? "ok" : ""}`}>{run.status}</span>}
        {run?.terminalId && (
          <button
            className="link tiny"
            onClick={(e) => {
              e.preventDefault();
              requestTerminalAdopt({ terminalId: run.terminalId!, cwd: run.cwd || "", title: `${botName || "BOT"} · ${runId.slice(0, 6)}` });
              window.dispatchEvent(new CustomEvent("harness:view", { detail: "terminal" }));
            }}
          >
            在终端查看
          </button>
        )}
      </summary>
      <div className="im-trace-body">
        {trace.length === 0 && <div className="im-note">这次 run 还没有落工具事件（ACP 会话在跑时会有 tool / thought 片段）。</div>}
        {trace.slice(-12).map((m) => (
          <div className={`im-trace-row ${m.kind}`} key={m.id}>
            <span className="mono tiny faint">{m.kind === "tool" ? "工具" : "思考"}</span>
            <b className="ellipsis" title={m.content}>{m.content}</b>
          </div>
        ))}
      </div>
    </details>
  );
});
type Snapshot = {
  bots: Bot[]; turns: Turn[]; routines?: Routine[]; routineStatus?: Routine[];
  asks?: Ask[];
  /** 群里的提问卡片（1:1 的 asks 只覆盖 bot_turns；群消息的 ask 落在 meta.ask） */
  groupAsks?: { messageId: string; groupId: string; threadId: string; botId: string | null; botName: string; text: string; createdAt: number }[];
  botThreads?: Record<string, string>;
  /** 每个 bot 的会话列表：默认会话 + 自己新开的 */
  botChats?: Record<string, Chat[]>;
  recent?: { answeredHour?: number; blockedHour?: number; silentHour?: number };
  agents?: { id: string; name: string; alias: string; cli: string; role: string; hostId?: string | null }[];
  tasks?: { id: string; key: string; title: string; status: string; missionState: string | null; agentId: string | null }[];
  recentTodos?: { id: string; key: string; title: string; status: string; missionState: string | null }[];
  /** 工具目录（主进程下发，渲染层不再手写工具清单） */
  toolCatalog?: { name: string; label: string; risk: string; requiresCapability: string[] | null }[];
  /** 聊天面的小状态：草稿与阅读位置（key = botId:threadId / group:groupId） */
  botUi?: Record<string, { draft?: string; scroll?: { turnId?: string; offset?: number } | null; updatedAt?: number }>;
  /** Items 台账计数：botSnapshot 全量下发，P0-4 的 patch 只带那一个 bot 的一格 */
  itemCounts?: BotItemCounts;
};

/** 字符数的人话：12.3k / 8.0k（上下文账只给估算，不编百分比） */
const fmtChars = (n?: number) => {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 1000).toFixed(1)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
};

/** 工具名 → 「正在查 / 正在改」；标签来自主进程下发的工具目录，找不到再按家族兜底 */
const toolLabel = (tool?: string, meta?: { label?: string; risk?: string }) => {
  const name = tool || "";
  if (meta?.label) return `正在${meta.risk === "read" ? "查" : meta.risk === "write" ? "改" : "用"} · ${meta.label}`;
  const family = familyOf(null, { title: name });
  const verb = family === "read" ? "读" : family === "edit" ? "改" : family === "run" ? "跑" : family === "net" ? "看网页" : family === "search" ? "查" : "用工具";
  return `正在${verb}${name ? ` · ${name}` : ""}`;
};
/** 决策图标：以前这里是 GLYPH 字符（? ⏸ ✕ ↗ ↩ ·），字符不当图标用 */
const DECISION_ICON = {
  asked: QuestionIcon, streaming: SparkleIcon, interrupted: PauseIcon, silent: DotIcon,
  blocked: XIcon, escalated: ArrowUpRightIcon, quiet: DotIcon, noted: ReplyIcon,
} as const;
const DecisionIcon = ({ decision, size = 13 }: { decision?: string; size?: number }) => {
  const Ico = DECISION_ICON[(decision || "silent") as keyof typeof DECISION_ICON] || DotIcon;
  return <Ico size={size} />;
};

/** 流式中的「已 Xs」：自己 tick，不让整棵树每 500ms 重画 */
function Elapsed({ since }: { since: number }) {
  const [, force] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => force((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, []);
  const secs = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <span className="ds-dur mono" title="这次回复已经跑了多久">{secs}s</span>;
}
const NOTIFY_ROWS = [
  ["proactive", "主动开口", "它自己觉得值得说时"],
  ["needPermission", "需要你决定", "提问卡片 / 转人工"],
  ["taskDone", "任务完成", "它起的 run 完成时"],
  ["failed", "未能完成", "run 失败 / 回复被拦"],
] as const;
/** 群聊：一条真实记录（成员 + replyMode + 消息序列），对齐 ORCA 的 BotGroup */

const dayLabel = (ts: number) => {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  if (d.toDateString() === today.toDateString()) return "今天";
  if (d.toDateString() === yesterday.toDateString()) return "昨天";
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
};

/**
 * 群聊单条消息：memo 住。流式时只更新末尾的流式块，历史消息不参与 reconcile；
 * 微调 props（senderName / state）只在全量 snapshot 到达时变一次。
 */
/** 从一段文字里挑出可预览的文件路径（最多 3 个；只认「有目录 / 有扩展名」的形态，避免把句子当路径） */
function pathsInText(text: string) {
  const re = /(?:^|[\s（("'`\[])((?:\.{1,2}\/)?[\w.@+-]+\/[\w.@/+-]+\.[A-Za-z]\w{0,5})(?::(\d+))?/g;
  const hits: { path: string; line?: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(text || ""))) && hits.length < 3) {
    const path = match[1].replace(/[),.;:]+$/, "");
    if (!path || hits.some((h) => h.path === path)) continue;
    hits.push({ path, line: match[2] ? Number(match[2]) : undefined });
  }
  return hits;
}

/** 群聊消息里的文件 chip → 就地展开预览（和单聊同一个 InlinePreviewCard，不跳标签） */
function GroupFileChips({ message, root }: { message: BotGroupMessage; root?: string }) {
  const preview = useInlinePreview();
  const paths = pathsInText(message.text || "");
  if (!paths.length) return null;
  return (
    <div className="ds-group-files">
      {paths.map((p) => (
        <button key={p.path} className="ds-file-chip" title={p.path} onClick={() => preview.openFile(message.id, p.path, { root, line: p.line })}>
          <FileTextIcon size={12} />
          <span className="ds-file-chip-name">{p.path.split("/").pop() || p.path}</span>
        </button>
      ))}
      {preview.target?.owner === message.id && <InlinePreviewCard target={preview.target} onClose={preview.close} />}
    </div>
  );
}

const GroupMessageRow = memo(function GroupMessageRow({ m, senderName, avatar, avatarClass, state, previewRoot, onQuote, flash = false }: { m: BotGroupMessage; senderName?: string; avatar?: string; avatarClass?: string; state?: State | null; previewRoot?: string; onQuote?: (text: string) => void; flash?: boolean }) {
  const t = useT();
  if (m.author === "owner") {
    return (
      <div className={`ds-user${flash ? " chat-flash" : ""}`} data-turn-id={m.id} role="article" aria-label={`你 · ${botTime(m.createdAt)}`}>
        {m.text && <div className="ds-bubble">{m.text}</div>}
        {(m.meta?.attachments?.length ?? 0) > 0 && (
          <div className="bot-attach-row">
            {m.meta!.attachments!.map((a) => (
              <span className="bot-attach" key={`${m.id}-${a.path}`} title={a.path}>{a.name}</span>
            ))}
          </div>
        )}
        <div className="ds-actions ds-actions-user">
          <span className="ds-time">{botTime(m.createdAt)}</span>
          <button className="ds-action" title={t("bot.act.copyInput", "复制这条消息")} aria-label={t("bot.act.copyInput", "复制这条消息")} onClick={() => void window.harness.clipboardWrite(m.text)}><CopyIcon size={14} /></button>
        </div>
      </div>
    );
  }
  if (m.author === "system") {
    return <div className={`ds-system-note${flash ? " chat-flash" : ""}`} data-turn-id={m.id} role="note">{m.text}</div>;
  }
  const spoke = ["answered", "replied", "reported", "asked"].includes(m.decision);
  return (
    <div className={`ds-assistant${flash ? " chat-flash" : ""}`} data-turn-id={m.id} role="article" aria-label={`${m.botName || senderName || "机器人"} · ${botTime(m.createdAt)}`}>
      <div className="ds-bot-attr">
        <span className={`bot-avatar ${avatarClass || "a"}`} aria-hidden="true">{(avatar || m.botName || senderName || "机").slice(0, 1)}</span>
        <b>{m.botName || senderName}</b>
        <span className="ds-time">{botTime(m.createdAt)}</span>
        <span className={`ds-tag ${spoke ? "ai" : ""}`}>{DECISION_LABEL[m.decision] || (spoke ? "回复" : "沉默")}</span>
      </div>
      {spoke
        ? (
          <div className="ds-assistant-body">
            <RichText text={m.text} fileRoot={previewRoot} threadId={m.threadId || undefined} />
            <MessageMedia text={m.text} root={previewRoot} threadId={m.threadId || undefined} />
          </div>
        )
        : <div className="ds-system-note">{m.text || t("bot.group.noReply", "没有开口")}<span> · {t("bot.group.silentKeep", "沉默也留痕")}</span></div>}
      {spoke && <GroupFileChips message={m} root={previewRoot} />}
      {spoke && (
        <div className="ds-actions">
          <button className="ds-action" title={t("bot.act.copyReply", "复制这条回复")} aria-label={t("bot.act.copyReply", "复制这条回复")} onClick={() => void window.harness.clipboardWrite(m.text)}><CopyIcon size={14} /></button>
          {onQuote && <button className="ds-action" title={t("bot.act.quote", "引用这条继续问")} aria-label={t("bot.act.quote", "引用这条继续问")} onClick={() => onQuote(m.text)}><QuoteIcon size={14} /></button>}
        </div>
      )}
      {m.decision === "failed" && (
        <div className="ds-fail-actions">
          <button className="btn tiny primary" onClick={() => void window.harness.action("botGroupRetry", { messageId: m.id })} title={t("bot.group.retryOneTitle", "只让这个成员重答同一句")}>{t("bot.group.retryOne", "重试这一条")}</button>
          <span className="ds-fail-hint">{t("bot.group.retryHint", "只重跑它自己，不叫醒别人")}</span>
        </div>
      )}
      <TraceDetails runId={m.meta?.runId} botName={m.botName} state={state} />
    </div>
  );
});

/**
 * 人格 bot 控制台（P0）
 *
 * 左：bot 列表（人格 / 状态 / 本小时条数）——不是会话列表。
 * 中：回合流。说过的话是气泡；沉默 / 被拦 / 转人工是细行，且都能展开「为什么」。
 * 右：人格卡 / 记忆注入 / 出场策略。
 *
 * P0 只读能力：tick 只回答与记录，不建 todo、不起 run；dispatch 见 ARCH-bot §9。
 */
/** 1:1 机器人流式思考：和 Chat 的 ThoughtBlock 同一套 .ds-reason 折叠行 */
function LiveThought({ text, live }: { text: string; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(live);
  const touched = useRef(false);
  useEffect(() => { if (!touched.current) setOpen(live); }, [live]);
  const trimmed = text.trim();
  if (!trimmed) return null;
  const summary = trimmed.split("\n")[0].slice(0, 120);
  return (
    <div className={`ds-reason${open ? " open" : ""}${live ? " live" : ""}`}>
      <button
        type="button"
        className="ds-reason-head"
        onClick={() => { touched.current = true; setOpen((v) => !v); }}
        aria-expanded={open}
        title={open ? t("chat.think.hide", "收起思考") : t("chat.think.show", "展开思考")}
      >
        <span className="ds-row-icon"><SparkleIcon size={14} /></span>
        <span className="ds-reason-title">{live ? t("chat.think.live", "正在思考") : t("chat.think.deep", "已深度思考")}</span>
        {!open && summary && <><span className="ds-sep" aria-hidden /><span className="ds-reason-summary">{summary}</span></>}
        {!live && <span className="ds-reason-time">{text.length} {t("bot.think.chars", "字")}</span>}
        <ChevronDownIcon size={14} className={`ds-row-chev${open ? " rot-180" : ""}`} />
      </button>
      {open && <div className="ds-reason-body">{text.length > 4000 ? `…${text.slice(-4000)}` : text}</div>}
    </div>
  );
}

export function BotConsole({ act, notify, onOpenThread, onOpenTodo, state, initialBotId = null, onBackToBots, now = Date.now() }: {
  act: Act;
  notify: (message: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenTodo?: (todoId: string) => void;
  /** 任务投影需要它；缺省时「分配到的任务」区块只显示未绑定提示 */
  state?: State | null;
  /** 从机器人配置页「打开会话」进来时直接选它 */
  initialBotId?: string | null;
  /** 回机器人配置页 */
  onBackToBots?: () => void;
  /** 相对时间（与 Chat 一样由 App 每秒推进） */
  now?: number;
}) {
  const t = useT();
  const zcodeSide = useZCodeSidebarSlot();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [memoryOverview, setMemoryOverview] = useState<{ byLayer?: Record<string, number>; notes?: number; injectable?: number } | null>(null);
  /** 记忆行模型：行数 / 来源 / 装载截断（和 system 里同一份行） */
  const [memLines, setMemLines] = useState<{
    lines: string[]; total: number; loaded: number; dropped: number; cap: number; budget: number;
    sources: { bot?: number; human?: number; shared?: number };
  } | null>(null);
  const [skillCatalog, setSkillCatalog] = useState<{ id: string; name: string; description: string; own?: boolean }[]>([]);
  const [webhook, setWebhook] = useState<{ running?: boolean; port?: number } | null>(null);
  /** 人格 / 职责 / 配额的历史（改坏了可恢复） */
  const [revisions, setRevisions] = useState<{ id: string; at: number; by?: string; name?: string; mission?: string }[]>([]);
  /** 某条历史与当前版本的字段差异 */
  const [revisionDiff, setRevisionDiff] = useState<{ id: string; rows: { label: string; from: unknown; to: unknown }[] } | null>(null);
  /** 记忆整理计划：到 80% 才给候选，人点「归档」才动 */
  const [tidy, setTidy] = useState<TidyPlan | null>(null);
  const [tidyRuns, setTidyRuns] = useState<TidyRun[]>([]);
  const [tidyOps, setTidyOps] = useState<TidyOpsDraft | null>(null);
  const [botId, setBotId] = useState("");
  /** 机器人列表搜索：按名字 / 职责 / 能力档 / 执行体过滤（群聊按名字） */
  const [botQuery, setBotQuery] = useState("");
  /** 模型选择：照 rakazo，模型属于 bot，composer 右下角选一次就写回档案（群聊不需要） */
  const [modelMenu, setModelMenu] = useState<{ x: number; y: number } | null>(null);
  const [modelCatalog, setModelCatalog] = useState<{ id: string; name: string; hint?: string }[]>([]);
  const [tab, setTab] = useState<"persona" | "capability" | "memory" | "routines" | "rules">("persona");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // 「分配到的任务」：Bot.executorAgentId → Agent，任务来自 state.todos（与场景同一投影）
  const botEntity = (Array.isArray(snapshot?.bots) ? snapshot.bots : []).find((b) => b.id === botId);
  const assigned = useMemo(
    () => assignmentsForBot(state?.todos ?? [], state?.delegations, { executorAgentId: botEntity?.executorAgentId ?? null }),
    [state?.todos, state?.delegations, botEntity?.executorAgentId],
  );
  /** 对话内预览：工具卡里的文件就地展开，和任务会话同一套（点新的换旧的） */
  const inlinePreview = useInlinePreview();
  const previewRootForBot = useMemo(() => {
    const bound = (state?.projects || []).find((p) => p.id === (botEntity?.projectId ?? ""));
    return bound?.path || state?.projectPath || "";
  }, [state?.projects, state?.projectPath, botEntity?.projectId]);

  /** 同事消息（peer mail）：对方没能在当轮回的，挂在这个 bot 名下等下一轮 */
  const pendingMails = useMemo(
    () => (state?.botPeerMails ?? []).filter((m) => m.status === "pending" && m.toBotId === (botEntity?.id ?? "")),
    [state?.botPeerMails, botEntity?.id],
  );
  const lookSuggestions = useMemo(
    () => (botEntity?.lookAround?.suggestions || []).filter((x) => x && x.status !== "dismissed" && x.status !== "started"),
    [botEntity?.lookAround?.suggestions],
  );
  const [draft, setDraft] = useState("");
  /** 会话（ORCA 的 Chats）：null = 看列表，有值 = 在那条会话里 */
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  /** 右栏：消息（会话列表）或设置（人格 / 日程 / 配额） */
  const [railTab, setRailTab] = useState<RailTab>("messages");
  /** 中栏：对话 / 轨迹 */
  const [chatView, setChatView] = useState<"chat" | "trajectory">("chat");
  /** 从某一轮的动作进轨迹时定位到那一轮（null = 看全部） */
  const [trajectoryTurn, setTrajectoryTurn] = useState<string | null>(null);
  const [chatQuery, setChatQuery] = useState("");
  const [chatHits, setChatHits] = useState<{ threadId: string; snippet: string }[]>([]);
  /** 行内重命名会话（Electron 不实现 window.prompt） */
  const [renamingChat, setRenamingChat] = useState<{ id: string; title: string } | null>(null);
  /** 删除机器人后的撤销条 */
  const [undo, setUndo] = useState<UndoAction | null>(null);
  /** 监视任务：搜索而不是从 30 条里翻 */
  const [watchQuery, setWatchQuery] = useState("");
  /** 工作区目标：行内编辑（Electron 不实现 window.prompt，所以不弹窗） */
  const [wsGoalEdit, setWsGoalEdit] = useState<{ id: string; goal: string } | null>(null);
  /** 交回的工作区默认折叠；展开是只看历史，不影响观察面 */
  const [showReleasedWs, setShowReleasedWs] = useState(false);
  /** 新建群聊：名字 + 勾成员（不再写死「项目群」+ 全员） */
  const [groupDraft, setGroupDraft] = useState<{ name: string; ids: string[] } | null>(null);
  const [groupNameDraft, setGroupNameDraft] = useState("");
  /** 群共识：所有成员都注入；空 = 不注入 */
  const [groupMemoDraft, setGroupMemoDraft] = useState("");
  /** 会话行展开：这条会话起过的执行（ORCA 的 worker 树） */
  const [expandedChat, setExpandedChat] = useState<string | null>(null);
  /** 附件：随这句话一起带进上下文（文本，读自 docsPick） */
  const [attachments, setAttachments] = useState<{ name: string; path: string; text: string }[]>([]);
  /** 群聊里打 @ 弹出的成员选择器（ORCA 的 mention targets） */
  const [mentionAt, setMentionAt] = useState<{ at: number; query: string } | null>(null);
  /** 选择器里当前高亮的那一项（末位固定是 everyone） */
  const [mentionPick, setMentionPick] = useState(0);
  /** 被 Esc 关掉的那个 @ 的偏移：同一个 token 不再自动弹回来（换位置 / 再打一个 @ 才会） */
  const mentionMutedRef = useRef(-1);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  /** 递增就重挂「名字」输入框并聚焦（新建 bot 后立刻改名，不用再找入口） */
  const [renameFocus, setRenameFocus] = useState(0);
  /** 日程的新建表单（不再用 window.prompt 连环弹窗） */
  const [routineDraft, setRoutineDraft] = useState<{
    kind: "daily" | "every" | "once" | "watch"; name: string; prompt: string; atHour: number; minutes: number; onceAt: string; path: string;
  } | null>(null);
  /** 日程运行历史：点「运行历史」后展开这一个日程的最近记录 */
  const [routineHistory, setRoutineHistory] = useState<{ routineId: string; rows: RoutineRun[] } | null>(null);
  const [streaming, setStreaming] = useState<{ botId: string; text: string; phase: "thinking" | "tool" | "streaming"; tool?: string; at: number; thought?: string } | null>(null);
  /** 群聊：每个成员一条流式块（主进程逐个回，不能只存一条） */
  const [groupStream, setGroupStream] = useState<{ botId: string; name: string; text: string }[]>([]);
  /** 群聊：还没吐字但已经在想的成员（thinking / tool） */
  const [groupPhases, setGroupPhases] = useState<Record<string, { name: string; phase: "thinking" | "tool"; tool?: string }>>({});
  /** 群聊：主进程增量下发的消息；全量 snapshot 还没到的时候先拼在本地 */
  const [groupLive, setGroupLive] = useState<BotGroupMessage[]>([]);
  /** 群聊：自己刚发出去的那句先就地显示，不等后端返回 */
  const [pendingOwner, setPendingOwner] = useState<{ text: string; at: number; threadId: string } | null>(null);
  /** 群内多话题：当前话题（空 = 默认话题） */
  const [groupThreadId, setGroupThreadId] = useState("");
  /** 话题改名：行内输入，不弹 prompt */
  const [threadRenaming, setThreadRenaming] = useState<{ id: string; title: string } | null>(null);
  /** 1:1：自己刚发出去的那句先就地显示；回合落库后让位 */
  const [pendingUser, setPendingUser] = useState<{ text: string; at: number } | null>(null);
  /** 会话内查找（⌘F）：命中按时间倒序，点一条跳到对应回合并闪一下 */
  const [botSearchOpen, setBotSearchOpen] = useState(false);
  const [botSearchQ, setBotSearchQ] = useState("");
  const [flashTurn, setFlashTurn] = useState<string | null>(null);
  /** 发送失败留在这里：对话里的失败卡用它重试（有回合就按 turnId 重跑，没有就重发原文） */
  const [failRetry, setFailRetry] = useState<{ text: string; turnId: string | null } | null>(null);
  const groupIdRef = useRef("");
  /** 输入法：composition 期间的回车只上屏（Candidate 里按 Enter 不该发送） */
  const composingRef = useRef(false);
  /** delta 先按帧攒着，一帧最多一次 setState */
  const deltaBufRef = useRef(new Map<string, { groupId?: string; name?: string; text: string }>());
  const deltaRafRef = useRef(0);
  /**
   * 网关常在 40ms 内把整段推完（实测 Ark 6 个 delta / 39ms），直接 setState 看起来
   * 还是「整段出现」。这里做一层很短的打字机：只影响观感，不改落库内容。
   */
  const revealRef = useRef<{ one: { target: string; shown: number }; group: Map<string, { target: string; shown: number }> }>({ one: { target: "", shown: 0 }, group: new Map() });
  const revealRafRef = useRef(0);
  const revealLastRef = useRef(0);
  const startReveal = () => {
    if (revealRafRef.current) return;
    revealLastRef.current = performance.now();
    const step = (now: number) => {
      revealRafRef.current = 0;
      const st = revealRef.current;
      const hasMore = st.one.shown < st.one.target.length
        || Array.from(st.group.values()).some((item) => item.shown < item.target.length);
      if (!hasMore) return;
      // 限制在 ~30fps：流式期间整棵 BotConsole 不会每帧重画，输入 / 滚动更跟手
      if (now - revealLastRef.current < 30) {
        revealRafRef.current = requestAnimationFrame(step);
        return;
      }
      const dt = Math.max(8, Math.min(64, now - revealLastRef.current));
      revealLastRef.current = now;
      const budget = Math.max(1, Math.round(dt * 0.16)); // ~160 字/秒：只压掉「整段突然出现」，不额外拖慢
      let more = false;
      if (st.one.shown < st.one.target.length) {
        const left = st.one.target.length - st.one.shown;
        const take = left > 600 ? left : Math.max(budget, Math.ceil(left / 60));
        st.one.shown = Math.min(st.one.target.length, st.one.shown + take);
        const text = st.one.target.slice(0, st.one.shown);
        startTransition(() => {
          setStreaming((prev) => (prev ? { ...prev, text, phase: "streaming" } : prev));
        });
        more = st.one.shown < st.one.target.length;
      }
      if (st.group.size) {
        const texts = new Map<string, string>();
        for (const [botId, item] of st.group) {
          if (item.shown >= item.target.length) continue;
          const left = item.target.length - item.shown;
          const take = left > 600 ? left : Math.max(budget, Math.ceil(left / 60));
          item.shown = Math.min(item.target.length, item.shown + take);
          texts.set(botId, item.target.slice(0, item.shown));
          if (item.shown < item.target.length) more = true;
        }
        if (texts.size) {
          startTransition(() => {
            setGroupStream((prev) => prev.map((s) => (texts.has(s.botId) ? { ...s, text: texts.get(s.botId)! } : s)));
          });
        }
      }
      if (more) revealRafRef.current = requestAnimationFrame(step);
    };
    revealRafRef.current = requestAnimationFrame(step);
  };
  /** 回合流自己滚：贴底时跟着新内容走，用户主动往上翻就不抢 */
  const streamRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  /** 跟随阈值 24px（dsh 同口径）；上翻多少就不跟随，由读者的手势说了算 */
  const FOLLOW_PX = 48;
  /** 不在贴底时累积的新块数，用来画「N 条新消息 ↓」 */
  const [pendingCount, setPendingCount] = useState(0);
  const pendingCountRef = useRef(0);
  const setPending = (n: number) => { pendingCountRef.current = n; setPendingCount(n); };
  /** 程序化贴底 / 虚拟测高 / 切会话恢复带来的 scroll 事件不算用户意图 */
  const programmaticUntilRef = useRef(0);
  const pinBotBottom = useCallback(() => {
    const el = streamRef.current;
    if (!el) return;
    programmaticUntilRef.current = performance.now() + 160;
    el.scrollTop = el.scrollHeight;
  }, []);
  /** 切会话 / 切群话题：强制回到底部，不复用上一条会话的离底状态 */
  useEffect(() => {
    stickRef.current = true;
    setPending(0);
    const raf = requestAnimationFrame(() => { if (stickRef.current) pinBotBottom(); });
    return () => cancelAnimationFrame(raf);
  }, [openThreadId, groupThreadId, botId, pinBotBottom]);

  const turnCount = Array.isArray(snapshot?.turns) ? snapshot.turns.length : 0;
  const streamText = streaming?.text?.length ?? 0;
  /** 群聊的流式长度：自己那句 + 每个成员的增量，用来触发贴底滚动 */
  const groupStreamText = groupStream.reduce((n, s) => n + s.text.length, 0) + (pendingOwner?.text.length ?? 0);
  // 换 bot = 换一条时间线：重新贴底
  /** 「交给机器人」从别的页面指过来：跟着 initialBotId 切人，而不是只在首次挂载时生效 */
  useEffect(() => {
    if (initialBotId) setBotId(initialBotId);
  }, [initialBotId]);

  useEffect(() => {
    stickRef.current = true;
    setOpenThreadId(null); setRailTab("messages"); setChatQuery(""); setChatHits([]);
    setGroupLive([]); setGroupPhases({}); setPendingUser(null);
  }, [botId]);

  /** 增量通知：这个 bot 有新切片就重读快照；别的 bot 变了不打扰这一栏 */
  const botPatchAt = state?.botChanged && state.botChanged.botId === botId ? state.botChanged.at : 0;
  /** 群聊不在 botSnapshot 里（它来自 state.botGroups）：校验「选中的是谁」时要认它，否则会把人踢回第一个 bot */
  const groupIdsRef = useRef<Set<string>>(new Set());
  groupIdsRef.current = new Set((state?.botGroups ?? []).map((g) => g.id));

  const load = useCallback(async () => {
    try {
      // 两个查询互不依赖：并行发，别串成两次往返（每轮回合结束都会走一次）
      const [next, ov] = await Promise.all([
        act("botSnapshot", {}) as Promise<Snapshot | null>,
        act("memoryOverview", {}) as Promise<{ byLayer?: Record<string, number>; notes?: number; injectable?: number } | null>,
      ]);
      if (next) {
        setSnapshot(next);
        // bots / turns 可能是部分数据（主进程出错、老版本、preview mock）：先归一化成数组，
        // 否则 `next.bots[0]` 会在 useState updater 里抛错，把整个控制台连根挂掉（踩过）
        const nextBots = Array.isArray(next.bots) ? next.bots : [];
        // 选中的还在就用它（群聊也算）；被删了才退回 initialBotId / 第一个 bot
        setBotId((current) => {
          if (current && (nextBots.some((b) => b.id === current) || groupIdsRef.current.has(current))) return current;
          if (initialBotId && nextBots.some((b) => b.id === initialBotId)) return initialBotId;
          return nextBots[0]?.id || "";
        });
      }
      if (ov) setMemoryOverview(ov);
    } catch (err) {
      setError(String((err as Error)?.message || err));
    }
  }, [act, initialBotId]);

  useEffect(() => { void load(); }, [load]);
  // 这个 bot 有新切片（回合 / 会话 / 台账）才重读快照；500ms 已由主进程合并
  useEffect(() => { if (botPatchAt) void load(); }, [botPatchAt, load]);
  // 记忆行模型：行数 / 来源 / 装载截断（和 system 里同一份行，切 bot 或增量后重读）
  // 群聊 / 已删掉的 bot 不在 snapshot.bots 里（botId 也承载群聊 id）：这时没有「记忆行」这回事，
  // 不能拿它去问主进程 —— 会回「bot 不存在」并在右下角弹一张报错卡
  const memBotId = botId && (snapshot?.bots ?? []).some((b) => b.id === botId) ? botId : "";
  useEffect(() => {
    if (!memBotId) { setMemLines(null); return; }
    let cancelled = false;
    void (async () => {
      const ml = (await act("botMemoryLines", { botId: memBotId })) as typeof memLines;
      if (!cancelled) setMemLines(ml);
    })();
    return () => { cancelled = true; };
  }, [act, memBotId, botPatchAt]);

  // 流式增量：主进程已经按 ~16ms 合并过；渲染层再按帧合并，一帧最多一次 setState。
  // 之前每个 token 都 setGroupStream，整个 BotConsole（整段历史）会跟着 reconcile，长会话必卡。
  useEffect(() => {
    const flush = () => {
      deltaRafRef.current = 0;
      const entries = [...deltaBufRef.current.entries()];
      deltaBufRef.current.clear();
      if (!entries.length) return;
      const groupEntries = entries.filter(([, v]) => v.groupId);
      if (groupEntries.length) {
        for (const [botId, v] of groupEntries) {
          if (v.groupId !== groupIdRef.current) continue;
          const item = revealRef.current.group.get(botId) || { target: "", shown: 0 };
          item.target += v.text;
          revealRef.current.group.set(botId, item);
        }
        setGroupStream((prev) => {
          const next = prev.map((s) => ({ ...s }));
          for (const [botId, v] of groupEntries) {
            if (v.groupId !== groupIdRef.current) continue;
            if (!next.some((s) => s.botId === botId)) next.push({ botId, name: v.name || "", text: "" });
          }
          return next;
        });
        startReveal();
      }
      const single = entries.find(([, v]) => !v.groupId);
      if (single) {
        const [, v] = single;
        revealRef.current.one.target += v.text;
        startReveal();
      }
    };
    const off = window.harness.onBotDelta((payload) => {
      if (!payload?.delta) return;
      if (payload.groupId && payload.groupId !== groupIdRef.current) return;
      if (payload.groupId && (payload.threadId || "") !== groupThreadIdRef.current) return;
      const item = deltaBufRef.current.get(payload.botId)
        || { groupId: payload.groupId, name: payload.name, text: "" };
      item.groupId = payload.groupId;
      item.name = payload.name;
      item.text += payload.delta;
      deltaBufRef.current.set(payload.botId, item);
      if (!deltaRafRef.current) deltaRafRef.current = requestAnimationFrame(flush);
    });
    return () => {
      off();
      if (deltaRafRef.current) cancelAnimationFrame(deltaRafRef.current);
    };
  }, []);

  // 相位 / 工具 / 群消息：让「发出去之后」立刻有可见状态，而不是等首 token。
  useEffect(() => {
    const offThought = window.harness.onBotThought?.((p) => {
      if (!p?.delta) return;
      if (p.groupId) {
        if (p.groupId !== groupIdRef.current) return;
        setGroupPhases((prev) => prev); // 群聊的思考暂不进相位，避免和「正在查」抢位置
        return;
      }
      setStreaming((prev) => {
        if (!prev || prev.botId !== p.botId) return prev;
        // 只留尾部：思考可以很长，DOM 里没必要留全文
        const next = `${prev.thought || ""}${p.delta}`;
        return { ...prev, thought: next.length > 4000 ? next.slice(-4000) : next };
      });
    });
    const offPhase = window.harness.onBotPhase?.((p) => {
      if (!p) return;
      if (p.groupId) {
        if (p.groupId !== groupIdRef.current) return;
        if ((p.threadId || "") !== groupThreadIdRef.current) return;
        setGroupPhases((prev) => {
          const next = { ...prev };
          if (p.phase === "done") delete next[p.botId];
          else next[p.botId] = {
            name: p.name || prev[p.botId]?.name || "",
            phase: p.phase === "tool" ? "tool" : "thinking",
            tool: p.tool,
          };
          return next;
        });
        return;
      }
      setStreaming((prev) => {
        // 1:1 的收尾交给 send()：它在 load() 之后才清 streaming，避免「流式块消失、
        // 回合还没上屏」的空窗。群聊没有这个问题，done 直接删相位。
        if (p.phase === "done") return prev;
        const phase = p.phase === "tool" ? "tool" : "thinking";
        if (prev && prev.botId === p.botId) return { ...prev, phase, tool: p.tool ?? prev.tool };
        return { botId: p.botId, text: "", phase, tool: p.tool, at: Date.now() };
      });
    });
    const offTool = window.harness.onBotTool?.((p) => {
      if (!p) return;
      if (p.groupId) {
        if (p.groupId !== groupIdRef.current) return;
        if ((p.threadId || "") !== groupThreadIdRef.current) return;
        setGroupPhases((prev) => {
          if (p.phase === "done") {
            if (!prev[p.botId]) return prev;
            return { ...prev, [p.botId]: { ...prev[p.botId], phase: "thinking", tool: undefined } };
          }
          return { ...prev, [p.botId]: { name: p.botName || prev[p.botId]?.name || "", phase: "tool", tool: p.name } };
        });
        return;
      }
      setStreaming((prev) => (prev && prev.botId === p.botId
        ? { ...prev, phase: p.phase === "start" ? "tool" : "thinking", tool: p.phase === "start" ? p.name : undefined }
        : prev));
    });
    const offMessage = window.harness.onBotGroupMessage?.((p) => {
      if (!p?.message || p.groupId !== groupIdRef.current) return;
      setGroupLive((prev) => (prev.some((m) => m.id === p.message.id) ? prev : [...prev, p.message]));
      if ((p.message.threadId || "") !== groupThreadIdRef.current) return;
      setGroupPhases((prev) => {
        if (!prev[p.message.botId || ""]) return prev;
        const next = { ...prev };
        delete next[p.message.botId || ""];
        return next;
      });
    });
    return () => { offThought?.(); offPhase?.(); offTool?.(); offMessage?.(); };
  }, []);

  const groups = state?.botGroups ?? [];
  const botMatched = (() => {
    const all = Array.isArray(snapshot?.bots) ? snapshot.bots : [];
    const q = botQuery.trim().toLowerCase();
    if (!q) return { bots: all, groups, empty: false };
    const bots = all.filter((b) => {
      const hay = [b.name, b.persona?.mission, CAP_LABEL[b.capability || "read"], b.role === "supervisor" ? "主管" : "员工"]
        .filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
    const gs = groups.filter((g) => g.name.toLowerCase().includes(q));
    return { bots, groups: gs, empty: bots.length === 0 && gs.length === 0 };
  })();
  const group = groups.find((g) => g.id === botId) ?? null;
  const isGroup = Boolean(group);
  useEffect(() => { setGroupNameDraft(group?.name || ""); }, [group?.id, group?.name]);
  useEffect(() => { setGroupMemoDraft(group?.memo || ""); }, [group?.id, group?.memo]);
  // 主进程推的 delta 在 effect 里订阅（只订一次），所以当前群用 ref 带进去
  useEffect(() => { groupIdRef.current = group?.id || ""; }, [group?.id]);
  const groupThreadIdRef = useRef("");
  useEffect(() => {
    groupThreadIdRef.current = groupThreadId;
    // 换话题：上一个话题还在流的块不要串到新话题上
    setGroupStream([]);
    setGroupPhases({});
  }, [groupThreadId]);
  // 换群：回到默认话题
  useEffect(() => { setGroupThreadId(""); setThreadRenaming(null); }, [group?.id]);
  const groupThreads = group?.threads ?? [];
  // 正在看这个群的某个话题：只清这条话题的未读（切群 / 切话题 / 新消息都会跑）
  useEffect(() => {
    if (!group) return;
    const key = groupThreadId || "main";
    const readAt = (group.reads?.[key] ?? (key === "main" ? group.lastReadAt || 0 : 0));
    const latest = (state?.botGroupMessages ?? []).reduce((max, m) => m.groupId === group.id && (m.threadId || "main") === key ? Math.max(max, m.createdAt || 0) : max, 0);
    if (latest > readAt) void act("botGroupSeen", { id: group.id, threadId: groupThreadId });
  }, [act, group?.id, group?.lastReadAt, group?.reads, groupThreadId, state?.botGroupMessages]);
  /** 每个「群 + 话题」最新消息与未读数；群行取所有话题之和 */
  const groupNews = useMemo(() => {
    const map: Record<string, { latest: number; count: number; lastRead: number }> = {};
    for (const g of state?.botGroups ?? []) {
      map[`${g.id}:main`] = { latest: 0, count: 0, lastRead: g.reads?.main ?? g.lastReadAt ?? 0 };
      for (const th of g.threads ?? []) map[`${g.id}:${th.id}`] = { latest: 0, count: 0, lastRead: g.reads?.[th.id] ?? 0 };
    }
    for (const m of state?.botGroupMessages ?? []) {
      const key = `${m.groupId}:${m.threadId || "main"}`;
      const row = map[key];
      if (!row) continue;
      const at = m.createdAt || 0;
      if (at > (row.lastRead || 0)) row.count += 1;
      row.latest = Math.max(row.latest, at);
    }
    return map;
  }, [state?.botGroups, state?.botGroupMessages]);
  const groupUnreadCount = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [key, row] of Object.entries(groupNews)) {
      const gid = key.slice(0, key.lastIndexOf(":"));
      out[gid] = (out[gid] || 0) + row.count;
    }
    return out;
  }, [groupNews]);
  const groupMessages = useMemo(() => {
    const thread = groupThreadId || "";
    const base = (state?.botGroupMessages ?? []).filter((m) => m.groupId === group?.id && (m.threadId || "") === thread);
    const seen = new Set(base.map((m) => m.id));
    return [...base, ...groupLive.filter((m) => m.groupId === group?.id && (m.threadId || "") === thread && !seen.has(m.id))].sort((a, b) => a.seq - b.seq);
  }, [state?.botGroupMessages, group?.id, groupLive, groupThreadId]);
  /** 自己那句：后端回声一到就用真的那条，别和乐观气泡同时出现 */
  const awaitingOwnerEcho = Boolean(pendingOwner) && (pendingOwner!.threadId || "") === (groupThreadId || "")
    && !groupMessages.some((m) => m.author === "owner" && m.text === pendingOwner!.text && m.createdAt >= pendingOwner!.at - 1500);
  const groupPhaseCount = Object.keys(groupPhases).length;
  // 贴底：回合流自己滚（整页填充时），群聊的回声 / 流式 / 跑完都不掉队。
  // scrollTop 写入放进 rAF，避免每帧同步 layout。
  const contentKey = `${turnCount}|${groupMessages.length}|${groupThreadId}|${streamText > 0}|${groupStreamText > 0}|${pendingUser ? 1 : 0}|${pendingOwner ? 1 : 0}|${groupPhaseCount}|${streaming?.phase || ""}`;
  const lastContentKeyRef = useRef(contentKey);
  useEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    const changed = lastContentKeyRef.current !== contentKey;
    lastContentKeyRef.current = contentKey;
    if (!stickRef.current) {
      // 不在贴底：内容变了就攒一条「N 条新消息」，别抢读者的位置
      if (changed) setPending(pendingCountRef.current + 1);
      return;
    }
    const raf = requestAnimationFrame(() => { if (stickRef.current) pinBotBottom(); });
    return () => cancelAnimationFrame(raf);
  }, [contentKey, botId, openThreadId, groupThreadId, pinBotBottom]);
  // 布局变化（展开思考 / 工具详情 / 虚拟行测高 / 宽度换行）也保持贴底：只认 FOLLOWING，不抢离底阅读位置
  useEffect(() => {
    const el = streamRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (!stickRef.current) return;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (stickRef.current) pinBotBottom();
      });
    });
    const watch = () => {
      ro.disconnect();
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(el, { childList: true });
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  }, [chatView, botId, isGroup, openThreadId, groupThreadId, pinBotBottom]);
  const bot = useMemo(() => {
    const list = Array.isArray(snapshot?.bots) ? snapshot.bots : [];
    return isGroup ? null : list.find((b) => b.id === botId) ?? list[0] ?? null;
  }, [snapshot, botId, isGroup]);

  useEffect(() => {
    if (!bot?.id) { setRevisions([]); return; }
    let alive = true;
    void act("botRevisions", { botId: bot.id })
      .then((rows) => { if (alive) setRevisions(Array.isArray(rows) ? rows : []); })
      .catch(() => { /* 没有历史不影响主流程 */ });
    return () => { alive = false; };
  }, [act, bot?.id, snapshot?.bots]);

  const refreshTidy = useCallback(async () => {
    if (!bot?.id) { setTidy(null); setTidyRuns([]); setTidyOps(null); return; }
    try {
      const [plan, runs] = await Promise.all([
        act("botMemoryTidyPlan", { botId: bot.id }),
        act("botTidyRuns", { botId: bot.id, limit: 5 }),
      ]);
      setTidy(plan as TidyPlan | null);
      setTidyRuns(Array.isArray(runs) ? runs as TidyRun[] : []);
    } catch {
      setTidy(null);
      setTidyRuns([]);
    }
  }, [act, bot?.id]);

  useEffect(() => {
    if (tab === "memory") void refreshTidy();
  }, [tab, refreshTidy, snapshot?.turns]);
  const members = snapshot?.bots ?? [];
  const botOf = useCallback((id?: string) => members.find((b) => b.id === id) ?? null, [members]);
  /** 工具标签也走主进程下发的目录（流式提示「正在查 · 看目录」） */
  const toolMeta = useMemo(
    () => Object.fromEntries((snapshot?.toolCatalog || []).map((t) => [t.name, t])) as Record<string, { label?: string; risk?: string }>,
    [snapshot?.toolCatalog],
  );
  /** 默认会话 = 老回合与主动开口的落点；新开的会话只装自己的回合 */
  const defaultThreadId = (bot?.id ? snapshot?.botThreads?.[bot.id] : null) || null;
  const turns = useMemo(() => {
    const all = [...(snapshot?.turns || [])].sort((a, b) => a.createdAt - b.createdAt);
    if (isGroup) return all;
    const mine = all.filter((t) => t.botId === bot?.id);
    if (!openThreadId) return mine;
    return mine.filter((t) => (t.threadId ?? defaultThreadId) === openThreadId);
  }, [snapshot, bot?.id, isGroup, openThreadId, defaultThreadId]);
  const userHistory = useMemo(() => turns.map((t) => String(t.input || "")).filter(Boolean), [turns]);
  const history = useComposerHistory(userHistory, draft, setDraft, composerRef);
  /** 1:1 同理：回合落库后让位给真正的用户消息 */
  const awaitingUserEcho = Boolean(pendingUser) && !turns.some((t) => t.input === pendingUser!.text && t.createdAt >= pendingUser!.at - 1500);
  /** 把回合切成「IM 行」：日期分隔 / 连续的沉默合并成一行 / 同一人连说合并头像 */
  const rows = useMemo(() => {
    type Row =
      | { kind: "day"; key: string; label: string }
      | { kind: "quiet"; key: string; turns: Turn[] }
      | { kind: "msg"; key: string; turn: Turn; cont: boolean };
    const out: Row[] = [];
    let lastDay = "";
    let lastSender = "";
    let quiet: Turn[] = [];
    const flush = () => {
      if (!quiet.length) return;
      out.push({ kind: "quiet", key: `q-${quiet[0].id}`, turns: quiet });
      quiet = [];
      lastSender = "";
    };
    for (const turn of turns) {
      if (turn.decision === "watching") continue;
      const day = dayLabel(turn.createdAt);
      if (day !== lastDay) {
        flush();
        out.push({ kind: "day", key: `d-${day}-${turn.id}`, label: day });
        lastDay = day;
        lastSender = "";
      }
      // failed / interrupted 也带你说的那句话：不然一旦报错或叫停，你那句就凭空从转录里消失了
      const isMessage = ["answered", "replied", "reported", "asked", "failed", "interrupted"].includes(turn.decision || "answered");
      if (!isMessage) { quiet.push(turn); continue; }
      flush();
      // 一问一答里「你」先出现，所以这一组从你开始；bot 连续说才合并
      const sender = ["replied", "failed", "interrupted"].includes(turn.decision || "") ? "you" : turn.botId;
      out.push({ kind: "msg", key: turn.id, turn, cont: lastSender === sender && sender !== "you" });
      lastSender = sender;
    }
    flush();
    return out;
  }, [turns]);
  const railTurns = useMemo(
    () => rows.filter((r) => r.kind === "msg").map((r, i) => ({ id: r.turn.id, index: i + 1, turn: r.turn })),
    [rows],
  );
  /**
   * 回合轨的统一形状：1:1 一条对方回复算一轮；群聊里一轮 = 你发的那一句（后面跟一堆成员的回复）。
   * 群聊要是按每条消息画，几十条就成了一把尺子，反而找不到「我问的那件事」。
   */
  const railMarks = useMemo<{ id: string; index: number; sender: string; text: string; at: number }[]>(() => {
    if (isGroup) {
      return groupMessages
        .filter((m) => m.author === "owner" && (m.threadId || "") === (groupThreadId || ""))
        .map((m, i) => ({ id: m.id, index: i + 1, sender: "你", text: String(m.text || ""), at: m.createdAt }));
    }
    return railTurns.map(({ id, index, turn }) => ({
      id,
      index,
      sender: turn.decision === "replied" ? "你" : (snapshot?.bots.find((b) => b.id === turn.botId)?.name || "机器人"),
      text: String(turn.reply || turn.input || turn.reason || ""),
      at: turn.createdAt,
    }));
  }, [isGroup, groupMessages, groupThreadId, railTurns, snapshot?.bots]);
  /** 压缩注记只说一次：它是会话状态（所有后续回合都带 digest），不是每一轮发生的事 */
  const firstDigestTurnId = useMemo(
    () => turns.find((t) => t.context?.digest)?.id || "",
    [turns],
  );
  /** 流式转录虚拟列表：1:1 按 rows（day/quiet/msg 块）、群聊按 groupMessages 条；只挂视口附近 */
  type BotStreamRow = (typeof rows)[number];
  const findTurnIndex = (id: string) => {
    if (isGroup) return groupMessages.findIndex((m) => m.id === id);
    return rows.findIndex((r) => (r.kind === "quiet" ? r.turns.some((t) => t.id === id) : r.kind === "msg" && r.turn.id === id));
  };
  const botVirtualizer = useVirtualizer({
    count: isGroup ? groupMessages.length : rows.length,
    getScrollElement: () => streamRef.current,
    estimateSize: (index) => {
      if (isGroup) return 112;
      const row = rows[index];
      if (!row) return 96;
      if (row.kind === "day") return 36;
      if (row.kind === "quiet") return 48;
      const t = row.turn;
      const withUser = ["replied", "interrupted", "failed"].includes(t.decision || "") && t.input;
      return Math.max(96, (withUser ? 84 : 0) + 72 + Math.min(360, Math.ceil(String(t.reply || t.reason || "").length / 42) * 22));
    },
    getItemKey: (index) => (isGroup ? groupMessages[index]?.id : rows[index]?.key) ?? index,
    overscan: 6,
    measureElement: (el) => el.getBoundingClientRect().height,
  });
  /** 悬停 / 聚焦回合轨的细线：就地预览这一轮说了什么（不占常驻位） */
  const [peek, setPeek] = useState<{ id: string; top: number } | null>(null);
  const showPeek = (id: string, el: HTMLElement) => {
    const main = el.closest(".bot-main") as HTMLElement | null;
    if (!main) return;
    const base = main.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    setPeek({ id, top: box.top - base.top + box.height / 2 });
  };
  /** 回合轨只画细线不写数字：靠 dark 一条标出「现在读的是第几轮」 */
  const [activeTurnId, setActiveTurnId] = useState("");
  /** 视口顶上是哪一轮：滚动同步与阅读位置都用它（纯读 DOM，不依赖 state） */
  const currentTurnIdOf = (root: HTMLElement) => {
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-turn-id]"));
    if (!nodes.length) return "";
    const rootTop = root.getBoundingClientRect().top;
    let currentId = nodes[0].dataset.turnId || "";
    for (const node of nodes) {
      if (node.getBoundingClientRect().top - rootTop <= 32) currentId = node.dataset.turnId || currentId;
    }
    return currentId;
  };
  const syncActiveTurn = useCallback(() => {
    const root = streamRef.current;
    if (!root) return;
    setActiveTurnId(currentTurnIdOf(root));
  }, []);
  const editBotTurn = useCallback((turnId: string, text: string) => {
    if (busy) return;
    void (async () => {
      try {
        await act("botEditTurn", { turnId, text });
      } catch (err) {
        notify(String((err as Error)?.message || err));
      }
    })();
  }, [act, notify, busy]);
  useEffect(() => {
    if (chatView === "chat") syncActiveTurn();
  }, [turns.length, chatView, botId, openThreadId, syncActiveTurn]);

  const jumpToTurn = (id: string) => {
    const root = streamRef.current;
    if (!root) return;
    stickRef.current = false;
    const idx = findTurnIndex(id);
    if (idx >= 0) {
      programmaticUntilRef.current = performance.now() + 240;
      botVirtualizer.scrollToIndex(idx, { align: "start" });
      return;
    }
    const el = root.querySelector(`[data-turn-id="${id}"]`) as HTMLElement | null;
    if (!el) return;
    root.scrollTo({ top: el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 8, behavior: "smooth" });
  };
  const botSearchHits = useMemo(() => {
    const q = botSearchQ.trim().toLowerCase();
    if (!q) return [];
    if (isGroup) {
      return groupMessages
        .filter((m) => String(m.text || "").toLowerCase().includes(q))
        .slice(-12)
        .reverse()
        .map((m) => ({
          id: m.id,
          label: m.author === "owner" ? "你" : (m.botName || botOf(m.botId ?? undefined)?.name || "成员"),
          text: String(m.text || "").replace(/\s+/g, " ").slice(0, 120),
          at: m.createdAt,
        }));
    }
    return turns
      .filter((t) => `${t.input || ""} ${t.reply || ""} ${t.reason || ""}`.toLowerCase().includes(q))
      .slice(-12)
      .reverse()
      .map((t) => ({
        id: t.id,
        label: t.decision === "replied" ? "你" : "它",
        text: String(t.reply || t.input || t.reason || "").replace(/\s+/g, " ").slice(0, 120),
        at: t.createdAt,
      }));
  }, [turns, botSearchQ, isGroup, groupMessages, botOf]);
  const jumpToTurnFlash = (id: string) => {
    jumpToTurn(id);
    setFlashTurn(id);
    window.setTimeout(() => setFlashTurn((cur) => (cur === id ? null : cur)), 900);
  };

  const answered = turns.filter((t) => t.decision === "answered");
  const lastInjected = [...answered].reverse().find((t) => (t.injected || []).length)?.injected || [];
  const lastContext = [...turns].reverse().find((t) => t.context)?.context || null;
  const muted = Boolean(bot?.mutedUntil && bot.mutedUntil > Date.now());
  const botWhoRaw = bot?.policy?.whoCanAsk;
  const botWho = typeof botWhoRaw === "object" && botWhoRaw
    ? { mode: botWhoRaw.mode || "group", members: Array.isArray(botWhoRaw.members) ? botWhoRaw.members : [] }
    : { mode: (botWhoRaw as string) || "group", members: [] as string[] };

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError("");
    try { await fn(); await load(); }
    catch (err) { setError(String((err as Error)?.message || err)); }
    finally { setBusy(""); }
  };

  const groupMembers = useMemo(
    () => (group ? members.filter((m) => group.memberIds.includes(m.id)) : []),
    [group, members],
  );
  /** 光标处的 @ 片段：@ 前必须是行首 / 空白，且 query 里不能有空白——有空格就说明已经在写正文了 */
  const syncMention = (value: string, caret: number) => {
    // 1:1 里也能 @：它不是「谁回」，而是「把这个地址交给当前 bot」（ORCA 的 bot: 地址做法）

    const before = value.slice(0, caret);
    const at = before.lastIndexOf("@");
    if (at < 0) mentionMutedRef.current = -1;
    const open = at >= 0 && at !== mentionMutedRef.current
      && (at === 0 || /\s/.test(before[at - 1])) && !/\s/.test(before.slice(at + 1));
    setMentionAt((prev) => {
      if (!open) return prev === null ? prev : null;
      const query = before.slice(at + 1);
      return prev && prev.at === at && prev.query === query ? prev : { at, query };
    });
    setMentionPick((prev) => (prev === 0 ? prev : 0));
  };
  /** 命中项不截断：成员多的时候靠弹层自己滚，不做「只给 6 个」 */
  const mentionSource = useMemo(
    () => (isGroup ? groupMembers : members.filter((m) => m.id !== bot?.id)),
    [isGroup, groupMembers, members, bot?.id],
  );
  const mentionHits = useMemo(() => {
    if (!mentionAt) return [];
    const q = mentionAt.query.toLowerCase();
    return mentionSource.filter((m) => {
      const short = String(m.name).split("·")[0].trim().toLowerCase();
      return !q || m.name.toLowerCase().includes(q) || short.includes(q);
    });
  }, [mentionAt, mentionSource]);
  /** 正文里点到的机器人：1:1 发送时按「@短名 / @全名」找回 id（只认真实存在、且不是自己） */
  const mentionedBotsIn = (text: string) => {
    const body = String(text || "");
    const hits: { id: string; name: string }[] = [];
    const needle = (n: string) => {
      const safe = String(n || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return Boolean(safe) && new RegExp(`(^|[^\\w@])@${safe}(?![\\w.])`).test(body);
    };
    for (const m of members) {
      if (m.id === bot?.id) continue;
      const short = String(m.name).split("·")[0].trim();
      if (needle(short) || needle(String(m.name))) hits.push({ id: m.id, name: m.name });
      if (hits.length >= 4) break;
    }
    return hits;
  };
  const mentionTotal = mentionHits.length;
  const mentionActive = mentionPick >= mentionTotal ? mentionTotal : mentionPick;
  /** 短名撞车时插全名，否则发送端会按「写法有歧义」把整句拒掉 */
  const mentionHandle = (name: string) => {
    const short = String(name).split("·")[0].trim();
    const clash = mentionSource.some((m) => m.name !== name && String(m.name).split("·")[0].trim() === short);
    return clash ? String(name).trim() : short;
  };
  const insertMention = (name: string | null) => {
    if (!mentionAt) return;
    const inserted = `@${name === null ? "everyone" : mentionHandle(name)} `;
    const head = draft.slice(0, mentionAt.at);
    const tail = draft.slice(mentionAt.at + 1 + mentionAt.query.length);
    const caret = head.length + inserted.length;
    setDraft(`${head}${inserted}${tail}`);
    setMentionAt(null);
    setMentionPick(0);
    mentionMutedRef.current = -1;
    // 点选不能把焦点从输入框拿走：插完把光标放到插入内容后面
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
      el.style.height = "auto";
      el.style.height = `${Math.min(120, el.scrollHeight)}px`;
    });
  };
  const replyMode = group?.replyMode ?? { kind: "mentions" as const };
  const setReplyMode = (mode: { kind: "bot" | "all" | "mentions"; botId?: string; pace?: "serial" | "parallel" }) => {
    if (!group) return;
    const pace = mode.pace || replyMode.pace || "parallel";
    void act("botGroupSave", { id: group.id, replyMode: mode.kind === "bot" ? { kind: "bot", botId: mode.botId || groupMembers[0]?.id || "", pace } : { kind: mode.kind, pace } });
  };
  const setGroupPace = (pace: "serial" | "parallel") => {
    if (!group) return;
    setReplyMode({ kind: replyMode.kind, botId: "botId" in replyMode ? replyMode.botId : undefined, pace });
  };
  /** 建群：名字自取、成员自选（不再写死「项目群 + 全员」） */
  const createGroupWith = async () => {
    if (!groupDraft) return;
    const name = groupDraft.name.trim() || "群聊";
    if (!groupDraft.ids.length) { notify("至少选一个成员"); return; }
    const res = (await act("botGroupSave", { name, memberIds: groupDraft.ids, replyMode: { kind: "mentions" } })) as { id?: string } | null;
    setGroupDraft(null);
    if (res?.id) setBotId(res.id);
  };

  const renameGroup = async () => {
    if (!group) return;
    const name = groupNameDraft.trim();
    if (!name || name === group.name) { setGroupNameDraft(group.name); return; }
    await act("botGroupSave", { id: group.id, name });
  };

  const toggleGroupMember = async (memberId: string) => {
    if (!group) return;
    const on = group.memberIds.includes(memberId);
    const ids = on ? group.memberIds.filter((id) => id !== memberId) : [...group.memberIds, memberId];
    if (!ids.length) { notify("群里至少留一个人；要解散请用「删除群聊」"); return; }
    await act("botGroupSave", { id: group.id, memberIds: ids });
  };

  const deleteGroup = async () => {
    if (!group) return;
    if (!(await confirmDialog({ danger: true, title: `删除群聊「${group.name}」？`, desc: "群里的消息会一起删除；机器人本身不受影响。" }))) return;
    await act("botGroupRemove", { id: group.id });
    setBotId("");
  };

  const newGroupThread = async () => {
    if (!group) return;
    try {
      const res = (await act("botGroupThreadNew", { groupId: group.id })) as { thread?: { id: string } } | null;
      if (res?.thread?.id) setGroupThreadId(res.thread.id);
      await load();
    } catch (err) {
      notify(String((err as Error)?.message || err));
    }
  };
  const renameGroupThread = async () => {
    if (!group || !threadRenaming) return;
    await run("thread", () => act("botGroupThreadRename", { groupId: group.id, threadId: threadRenaming.id, title: threadRenaming.title }));
    setThreadRenaming(null);
  };
  const removeGroupThread = async (thread: { id: string; title: string }) => {
    if (!group) return;
    if (!(await confirmDialog({ danger: true, title: `删除话题「${thread.title}」？`, desc: "这个话题里的消息会一起删除；其他话题和机器人不受影响。" }))) return;
    await run("thread", () => act("botGroupThreadRemove", { groupId: group.id, threadId: thread.id }));
    if (groupThreadId === thread.id) setGroupThreadId("");
  };

  /** 草稿键：1:1 按 bot + 会话，群聊按群；切走再回来草稿还在 */
  const draftKey = isGroup && group ? `group:${group.id}:${groupThreadId || "main"}` : `${botId || ""}:${openThreadId || "default"}`;
  /** 阅读位置采样：滚动停下 500ms 记一次（贴底时不记，回到底部就是默认） */
  const lastScrollSaveRef = useRef(0);
  const saveScroll = () => {
    const el = streamRef.current;
    if (!el || !draftKey || stickRef.current) return;
    const turnId = currentTurnIdOf(el);
    if (!turnId) return;
    const node = el.querySelector(`[data-turn-id="${turnId}"]`) as HTMLElement | null;
    if (!node) return;
    const offset = Math.round(node.getBoundingClientRect().top - el.getBoundingClientRect().top);
    void act("botUiSave", { key: draftKey, scroll: { turnId, offset } });
  };
  /** 打开会话时把上次的阅读位置放回去；找不到那一轮就落到最新 */
  const restoredForRef = useRef("");
  useEffect(() => {
    const el = streamRef.current;
    if (!el || !draftKey || restoredForRef.current === draftKey) return;
    restoredForRef.current = draftKey;
    const saved = snapshot?.botUi?.[draftKey]?.scroll;
    if (!saved?.turnId) return;
    stickRef.current = false;
    const idx = findTurnIndex(saved.turnId);
    if (idx >= 0) {
      programmaticUntilRef.current = performance.now() + 240;
      botVirtualizer.scrollToIndex(idx, { align: "start" });
    }
    const apply = (attempt = 0) => {
      const node = el.querySelector(`[data-turn-id="${saved.turnId}"]`) as HTMLElement | null;
      if (!node) {
        if (attempt < 6 && idx >= 0) requestAnimationFrame(() => apply(attempt + 1));
        return;
      }
      // 采样时 offset = 那一轮的视口内 y（相对容器顶）。内容坐标 - offset 才是「它落在原来的位置」；
      // 早先写成 contentTop + offset，会把落点整体推出去两倍，看起来像「切回来跑到别的地方」。
      const contentTop = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      programmaticUntilRef.current = performance.now() + 160;
      el.scrollTop = Math.max(0, contentTop - (saved.offset || 0));
    };
    requestAnimationFrame(() => apply());
  }, [draftKey, snapshot]);

  // 切会话 / 切 bot：先把这一格的草稿取回来（只在 key 变时跑，不覆盖正在输入的内容）
  useEffect(() => {
    if (!draftKey) return;
    history.reset();
    setDraft(snapshot?.botUi?.[draftKey]?.draft || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  // 输入 500ms 后落一次盘（只写 bot_ui 一行，不广播整份 state）
  const draftKeyRef = useRef(draftKey);
  useEffect(() => {
    if (!draftKey) return;
    // 切会话 / 切 bot 的那一帧，draft 还是上一条的值：写进新 key 会把那条会话的草稿冲掉
    if (draftKeyRef.current !== draftKey) {
      draftKeyRef.current = draftKey;
      return;
    }
    const key = draftKey;
    const text = draft;
    const timer = setTimeout(() => { void act("botUiSave", { key, draft: text }); }, 500);
    return () => clearTimeout(timer);
  }, [draft, draftKey, act]);

  const send = async (override?: string) => {
    const text = (override ?? draft).trim();
    if (!text) return;
    history.reset();
    if (isGroup && group && /@everyone\b/iu.test(text)) {
      const ok = await confirmDialog({
        title: "同时叫醒全体成员？",
        desc: `@everyone 会让 ${groupMembers.length} 个成员各回一条，按各自配额扣 token。`,
        ok: "叫醒",
      });
      if (!ok) return;
    }
    if (!isGroup && bot) {
      const cmdMatch = text.match(/^\/([a-zA-Z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
      const cmdList = state?.pluginCommands || [];
      const token = cmdMatch?.[1] || "";
      const cmd = cmdMatch
        ? cmdList.find((c) => (c.route || c.id) === token)
          || (cmdList.filter((c) => c.id === token).length === 1 ? cmdList.find((c) => c.id === token) : undefined)
        : null;
      if (cmd) {
        try {
          setBusy("plugin");
          const res = await act("botPluginRun", { botId: bot.id, threadId: openThreadId || undefined, route: cmd.route, pluginId: cmd.pluginId, commandId: cmd.id, text });
          if (!res) throw new Error("插件命令失败");
          setDraft("");
          await load();
        } catch (err) {
          notify(String((err as Error)?.message || err));
        } finally { setBusy(""); }
        return;
      }
    }
    if (isGroup && group) {
      const files = attachments;
      setDraft("");
      setMentionAt(null);
      setMentionPick(0);
      mentionMutedRef.current = -1;
      setAttachments([]);
      setError("");
      // 自己的话和「正在回」的占位立刻出来：群里每个成员都要想一会儿，不能整段空白
      setPendingOwner({ text, at: Date.now(), threadId: groupThreadId });
      setGroupStream([]);
      setGroupPhases({});
      revealRef.current.group.clear();
      stickRef.current = true;
      setBusy("group");
      try {
        const res = await act("botGroupSend", { id: group.id, text, threadId: groupThreadId, attachments: files }) as { messages?: unknown[] } | null;
        if (!res) { setDraft(text); setAttachments(files); return; }
        await load();
      } catch (err) {
        setError(String((err as Error)?.message || err));
        setDraft(text);
        setAttachments(files);
      } finally {
        setBusy("");
        setPendingOwner(null);
        setGroupStream([]);
        setGroupPhases({});
        revealRef.current.group.clear();
      }
      return;
    }
    const sendTo = bot?.id;
    if (!sendTo) return;
    // 1:1 里 @ 到的人：给主进程结构化 id，不靠它去解析文本（重名 / 改名都不会拐错人）
    const mentions = isGroup ? [] : mentionedBotsIn(text);
    // 附件拼在正文后面：网关只吃文本，所以把文件内容当上下文带过去，并在正文里留出处
    const withFiles = attachments.length
      ? `${text}\n\n${attachments.map((a) => `附件 ${a.name}（${a.path}）\n\`\`\`\n${a.text.slice(0, 4000)}\n\`\`\``).join("\n\n")}`
      : text;
    setDraft("");
    setAttachments([]);
    setError("");
    // 自己的话立刻上屏；bot 回合结束、落库后由 awaitingUserEcho 自动让位
    setPendingUser({ text, at: Date.now() });
    revealRef.current.one = { target: "", shown: 0 };
    setStreaming({ botId: sendTo, text: "", phase: "thinking", at: Date.now() });
    stickRef.current = true;
    try {
      const res = await window.harness.action("botChat", { botId: sendTo, text: withFiles, threadId: openThreadId ?? undefined, mentions }) as { ok?: boolean; result?: unknown; error?: string } | null;
      if (!res?.ok) throw new Error(String(res?.error || "没有返回结果"));
      await load();
    } catch (err) {
      const message = String((err as Error)?.message || err);
      // 取消不是失败：回合已经落成「被打断」，刷新一下就能看到半截
      if (/abort/i.test(message)) { notify("已取消这次回复"); await load(); }
      else { setError(message); setDraft(text); setFailRetry({ text, turnId: null }); }
      setPendingUser(null);
    } finally {
      setStreaming(null);
      composerRef.current?.focus();
      setPendingUser(null);
      revealRef.current.one = { target: "", shown: 0 };
    }
  };

  /** 引用一句再问：只带被引的那几行，别把整段历史再贴一遍 */
  const quote = (text: string) => {
    const line = String(text || "").split("\n").filter((l) => l.trim()).slice(0, 3).join("\n");
    if (!line) return;
    setDraft((prev) => `> ${line.split("\n").join("\n> ")}\n\n${prev}`);
    composerRef.current?.focus();
  };

  /** 附件：读文本进来（和知识库同一套 docsPick / docsRead，不另造存储） */
  const pickAttachments = async () => {
    try {
      const picked = await window.harness.docsPick();
      if (!picked?.length) return;
      const ingestExt = /\.(pdf|docx?|xlsx?|pptx?|epub|png|jpe?g|webp|gif|bmp|html?|csv)$/i;
      const textOnes = (picked || []).filter((p) => p.text && !p.error).slice(0, Math.max(0, 3 - attachments.length));
      // 非文本资料：直接交给知识库解析（PDF / Office / 图片 / HTML / CSV）
      const toKnow = (picked || []).filter((p) => p.path && ingestExt.test(p.name || p.path) && !(p.text && !p.error)).map((p) => p.path);
      if (textOnes.length) {
        setAttachments((prev) => [...prev, ...textOnes.map((p) => ({ name: p.name, path: p.path, text: String(p.text || "") }))].slice(0, 3));
      }
      if (toKnow.length) {
        const res = await act("knowledgeIngestPath", { paths: toKnow }) as { added?: { file?: string; docId?: string; error?: string }[] } | null;
        const added = res?.added || [];
        const ok = added.filter((x) => !x.error).length;
        const errs = added.filter((x) => x.error).length;
        notify(`已导入知识库 ${ok} 份资料${errs ? `，${errs} 份失败` : ""}；可以直接问 BOT「资料里写了什么」`);
      } else if (!textOnes.length) {
        notify("文本作为附件；PDF / Office / 图片导入知识库");
      }
    } catch (err) { notify(String((err as Error)?.message || err)); }
  };

  /** 分支：复制到当前末尾，新会话里换一种说法重开（源会话不动） */
  const forkChat = (threadId: string) => void run("fork", async () => {
    const res = (await act("botChatFork", { threadId })) as { thread?: { id?: string } } | null;
    if (res?.thread?.id) { openChat(res.thread.id); notify("已分支出新会话"); }
  });

  /** 会话列表（照搬 ORCA 的 Chats）：默认会话 + 自己新开的；搜索时按命中过滤 */
  const chats = useMemo(() => {
    const list = (bot?.id ? snapshot?.botChats?.[bot.id] : null) || [];
    const q = chatQuery.trim().toLowerCase();
    if (!q) return list;
    const hitIds = new Set(chatHits.map((h) => h.threadId));
    return list.filter((c) => hitIds.has(c.id) || c.title.toLowerCase().includes(q));
  }, [snapshot?.botChats, bot?.id, chatQuery, chatHits]);
  // 选中一个 bot 时，中间直接打开它最新的一条对话（chatsOf 已按 updatedAt 倒序）
  useEffect(() => {
    if (isGroup || !chats.length) return;
    if (openThreadId && chats.some((c) => c.id === openThreadId)) return;
    setOpenThreadId(chats[0].id);
  }, [chats, openThreadId, isGroup]);
  const snippetOf = (id: string) => chatHits.find((h) => h.threadId === id)?.snippet || "";
  /** 这条会话起过的执行：回合带 todoId，反查任务（ORCA 的 worker 树） */
  const threadOfTurn = (t: Turn) => t.threadId || defaultThreadId;
  const workersOf = (threadId: string) => {
    const ids = new Set((snapshot?.turns || []).filter((t) => threadOfTurn(t) === threadId && t.todoId).map((t) => t.todoId as string));
    return (snapshot?.tasks || []).filter((t) => ids.has(t.id));
  };
  /** 打开某条执行（任务）：有会话就跳过去，没有就提示 */
  const openWorker = (todoId: string) => {
    const thread = (state?.threads || []).find((t) => t.todoId === todoId);
    if (thread && onOpenThread) onOpenThread(thread.id);
    else notify("这条执行还没有会话：去任务面板看");
  };
  const openChat = (id: string) => { setOpenThreadId(id); setRailTab("messages"); setChatView("chat"); setChatQuery(""); setChatHits([]); };

  // 搜索走会话内的消息（标题 + 正文），防抖 220ms，避免每敲一个字就翻库
  useEffect(() => {
    const q = chatQuery.trim();
    if (!q || !bot?.id) { setChatHits([]); return; }
    let dead = false;
    const timer = setTimeout(() => {
      void act("botChats", { botId: bot.id, query: q })
        .then((res) => { if (!dead) setChatHits(((res as { hits?: { threadId: string; snippet: string }[] } | null)?.hits) || []); })
        .catch(() => { if (!dead) setChatHits([]); });
    }, 220);
    return () => { dead = true; clearTimeout(timer); };
  }, [chatQuery, bot?.id, act]);

  const newChat = () => void run("chat", async () => {
    if (!bot) return;
    const created = (await act("botChatNew", { botId: bot.id })) as { id?: string } | null;
    if (created?.id) openChat(created.id);
  });

  const commitChatRename = () => {
    if (!renamingChat) return;
    const title = renamingChat.title.trim();
    const id = renamingChat.id;
    setRenamingChat(null);
    if (!title) return;
    void run("chat", () => act("botChatRename", { threadId: id, title }));
  };

  const removeChat = async (chat: Chat) => {
    if (!(await confirmDialog({ danger: true, title: `删除会话「${chat.title}」？`, desc: "里面的消息会一起删掉。默认会话不能删，可以清空。" }))) return;
    void run("chat", async () => {
      await act("botChatRemove", { threadId: chat.id });
      if (openThreadId === chat.id) setOpenThreadId(null);
    });
  };

  /** 清空一条会话：消息与回合一起清，会话本身留着（默认会话也能清） */
  const clearChat = async (chat: Chat) => {
    if (!(await confirmDialog({ danger: true, title: `清空会话「${chat.title}」？`, desc: "里面的消息会一起删掉；会话本身留着。" }))) return;
    void run("chat", async () => {
      await act("botChatClear", { threadId: chat.id });
      notify("会话已清空");
    });
  };

  const savePatch = async (patch: Record<string, unknown>) => {
    if (!bot) return;
    try {
      await act("botSave", { id: bot.id, expectedUpdatedAt: bot.updatedAt, ...patch });
      await load();
    } catch (err) {
      // 并发：另一个人 / 另一个页签先改了；刷新后让人重试，不悄悄覆盖
      notify(String((err as Error)?.message || err));
      await load();
    }
  };
  const savePersona = (key: keyof Persona, value: string) => savePatch({ persona: { ...(bot?.persona || {}), [key]: value } });
  const saveDuty = (key: "goal" | "scope" | "deliverable" | "forbidden" | "report", value: string) =>
    savePatch({ persona: { ...(bot?.persona || {}), duty: { ...(bot?.persona?.duty || {}), [key]: value } } });
  const savePolicy = (patch: Record<string, unknown>) => savePatch({ policy: { ...(bot?.policy || {}), ...patch } });
  const toggleSkill = (skillId: string) => {
    const current = new Set(Array.isArray(bot?.skills) ? bot.skills : []);
    if (current.has(skillId)) current.delete(skillId);
    else current.add(skillId);
    void savePatch({ skills: [...current] });
  };
  const notifyCfg = { proactive: true, needPermission: true, taskDone: true, failed: true, ...(bot?.policy?.notify || {}) };
  const standingCfg = { enabled: false, maxRunsPerHour: 1, ...(bot?.policy?.standing || {}) };
  const feishuCfg = { enabled: false, chatId: "", ...(bot?.policy?.feishu || {}) };
  const saveFeishu = (patch: { enabled?: boolean; chatId?: string }) => {
    const next = { ...feishuCfg, ...patch };
    const channels = Array.from(new Set([...(bot?.channels || ["local"]).filter((c) => c !== "feishu"), ...(next.enabled ? ["feishu"] : [])]));
    void savePatch({ policy: { ...(bot?.policy || {}), feishu: next }, channels });
  };
  const toggleNotify = (key: (typeof NOTIFY_ROWS)[number][0]) =>
    void savePolicy({ notify: { ...notifyCfg, [key]: !notifyCfg[key] } });
  useEffect(() => {
    let alive = true;
    void (async () => {
      const list = await act("botModels") as { id: string; name: string; hint?: string }[] | null;
      if (alive && Array.isArray(list)) setModelCatalog(list);
      const skills = await act("botSkills", { botId: bot?.id || "" }) as { id: string; name: string; description: string; own?: boolean }[] | null;
      if (alive && Array.isArray(skills)) setSkillCatalog(skills);
      const hook = await act("botWebhookInfo") as { running?: boolean; port?: number } | null;
      if (alive && hook) setWebhook(hook);
    })();
    return () => { alive = false; };
  }, [act, bot?.id]);
  useEffect(() => {
    if (!modelMenu) return;
    const close = () => setModelMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, [modelMenu]);
  const currentModelName = (() => {
    const id = String(bot?.model || "").trim();
    if (!id) return "默认模型";
    return modelCatalog.find((m) => m.id === id)?.name || id;
  })();
  /** 思考档：快速会关掉模型思考（首字最快）并压到 2 轮工具；标在模型旁边，别让人到处找 */
  const effortBadge = bot?.effort === "quick" ? t("bot.effort.quick", "快速")
    : bot?.effort === "deep" ? t("bot.effort.deep", "深入")
      : "";

  /** 待处理：把「必须人点头」的东西收成一个队列（审批 / 建议 / 计划 / 提问 / 待验收）。
   *  必须在早期 return 之前算，否则 hook 数量会随渲染变化（React #310）。 */
  const needs = useMemo(() => {
    const rows: { id: string; kind: string; title: string; hint?: string; action?: "accept" | "terminal"; turnId?: string; actionLabel?: string }[] = [];
    for (const a of state?.approvals ?? []) {
      rows.push({ id: `ap-${a.id}`, kind: "审批", title: a.title || a.description || "需要授权", hint: "右下角队列里批，或去会话看上下文" });
    }
    const WEEK = 7 * 86400000;
    const nowMs = Date.now();
    for (const t of snapshot?.turns ?? []) {
      if (!t.proposal || t.proposal.acceptedAt || t.proposal.dismissed) continue;
      // 建议 7 天没处理就默认过期：队列要是只进不出，人就不看了
      if (nowMs - (t.createdAt || 0) > WEEK) continue;
      const title = t.proposal.title || (t.proposal.desc || "").split("\n")[0] || (t.reply || "").slice(0, 40) || "（无标题建议）";
      rows.push({ id: `pr-${t.id}`, kind: "建议", title, turnId: t.id, action: "accept", actionLabel: bot?.capability === "work" ? "开跑" : "起任务" });
    }
    for (const p of state?.missionPlans ?? []) {
      if (p.status !== "draft") continue;
      const mission = state?.todos?.find((x) => x.id === p.missionId);
      rows.push({ id: `pl-${p.id}`, kind: "计划", title: mission?.title || "Mission 计划待批", hint: `rev ${p.revision} · 批准在终端`, action: "terminal", actionLabel: "去终端" });
    }
    for (const t of state?.todos ?? []) {
      if (t.status !== "in_review") continue;
      rows.push({ id: `rv-${t.id}`, kind: "验收", title: `${t.key} ${t.title}`, action: "terminal", actionLabel: "看任务" });
    }
    for (const a of snapshot?.asks ?? []) {
      if (nowMs - (a.createdAt || 0) > WEEK) continue;
      rows.push({ id: `ak-${a.turnId}`, kind: "提问", title: a.text, hint: "直接在下面回一句" });
    }
    return rows;
  }, [state?.approvals, state?.missionPlans, state?.todos, snapshot?.turns, snapshot?.asks, bot?.capability]);

  /** 未读/待办点：提问 + 待定建议 + 到点日程（机器人列表上的小圆点） */
  const attentionOf = (id: string) => {
    const asks = (snapshot?.asks || []).filter((a) => a.botId === id).length;
    const props = (snapshot?.turns || []).filter((t) => t.botId === id && t.proposal && !t.proposal.acceptedAt && !t.proposal.dismissed).length;
    const due = (snapshot?.routineStatus || []).filter((r) => r.botId === id && r.due).length;
    const botRow = (snapshot?.bots || []).find((b) => b.id === id);
    const looks = (botRow?.lookAround?.suggestions || []).filter((x) => x && x.status !== "dismissed" && x.status !== "started").length;
    return asks + props + due + looks;
  };

  const myRoutines = useMemo(
    () => (snapshot?.routineStatus || snapshot?.routines || []).filter((r) => r.botId === bot?.id),
    [snapshot, bot?.id],
  );

  /** 新建日程：开一张行内表单（Electron 不实现 window.prompt，之前点了没反应） */
  const startRoutine = (kind: "daily" | "every" | "once" | "watch") => {
    if (!bot) return;
    setRoutineDraft({
      kind,
      name: kind === "daily" ? "早报" : kind === "every" ? "定时汇报" : kind === "once" ? "提醒" : "盯住变化",
      prompt: "",
      atHour: 9,
      minutes: 60,
      onceAt: "",
      path: "",
    });
  };

  const saveRoutineDraft = () => {
    if (!bot || !routineDraft) return;
    const name = routineDraft.name.trim();
    if (!name) { notify("先在表单里写个名字"); return; }
    if (routineDraft.kind === "watch" && !routineDraft.path.trim()) { notify("要盯哪个文件？填绝对路径"); return; }
    const patch: Record<string, unknown> = { botId: bot.id, name, kind: routineDraft.kind, prompt: routineDraft.prompt.trim() };
    if (routineDraft.kind === "daily") patch.atHour = routineDraft.atHour;
    if (routineDraft.kind === "every") patch.everyMs = Math.max(1, routineDraft.minutes) * 60_000;
    if (routineDraft.kind === "once") {
      const at = new Date(routineDraft.onceAt).getTime();
      if (!Number.isFinite(at) || at <= Date.now()) { notify("选一个未来的时间"); return; }
      patch.onceAt = at;
    }
    if (routineDraft.kind === "watch") patch.watch = { kind: "file", path: routineDraft.path.trim() };
    void run("routine", async () => {
      await act("botRoutineSave", patch);
      setRoutineDraft(null);
      notify("日程已添加");
      await load();
    });
  };

  const migrateThreads = () => void run("migrate", async () => {
    const dry = (await act("botThreadMigrate", { dryRun: true })) as { turns?: number; messages?: number } | null;
    if (!dry?.turns) { notify("没有需要迁移的历史回合"); return; }
    if (!(await confirmDialog(`将把 ${dry.turns} 条回合补成 ${dry.messages} 条会话消息，继续？`))) return;
    const done = (await act("botThreadMigrate", {})) as { messages?: number } | null;
    notify(`已迁移 ${done?.messages ?? 0} 条消息`);
    await load();
  });

  const toggleRoutine = async (routine: Routine) => {
    void run("routine", async () => {
      await act("botRoutineSave", { id: routine.id, botId: routine.botId, enabled: !routine.enabled });
      notify(routine.enabled ? "已停用" : "已启用");
    });
  };

  const removeRoutine = async (routine: Routine) => {
    if (!(await confirmDialog(`删除日程「${routine.name || routine.when}」？`))) return;
    void run("routine", async () => {
      await act("botRoutineRemove", { id: routine.id });
      if (routineHistory?.routineId === routine.id) setRoutineHistory(null);
      notify("已删除");
    });
  };

  const toggleRoutineHistory = (routine: Routine) => {
    if (routineHistory?.routineId === routine.id) { setRoutineHistory(null); return; }
    void run("routine", async () => {
      const rows = (await act("botRoutineHistory", { botId: routine.botId, routineId: routine.id, limit: 12 })) as RoutineRun[] | null;
      setRoutineHistory({ routineId: routine.id, rows: Array.isArray(rows) ? rows : [] });
    });
  };

  const clearTurns = async (decision: "silent" | "all") => {
    if (!bot) return;
    try {
      const res = (await act("botTurnsClear", { botId: bot.id, decision })) as { removed?: number } | null;
      notify(`已清理 ${res?.removed ?? 0} 条记录`);
      await load();
    } catch (err) {
      notify(String((err as Error)?.message || err));
    }
  };

  /** 群聊里只停一个成员：别人继续（composer 上的「停止」仍是全体） */
  const stopMember = async (botId: string) => {
    const name = groupMembers.find((m) => m.id === botId)?.name || "这个成员";
    try { await act("botCancel", { botId }); } catch (err) { notify(String((err as Error)?.message || err)); }
    finally {
      setGroupStream((prev) => prev.filter((s) => s.botId !== botId));
      setGroupPhases((prev) => {
        if (!(botId in prev)) return prev;
        const next = { ...prev };
        delete next[botId];
        return next;
      });
      notify(`已叫停 ${name}，其他人继续`);
    }
  };

  const cancel = async () => {
    try {
      if (isGroup && (groupStream.length || busy === "group")) {
        // 还没吐字时 groupStream 是空的，但仍可能有成员在跑：按成员逐个 abort
        const ids = groupStream.length ? groupStream.map((s) => s.botId) : groupMembers.map((m) => m.id);
        await Promise.all(ids.map((id) => act("botCancel", { botId: id })));
      } else {
        const res = (await act("botCancel", { botId: bot?.id })) as { stopped?: number } | null;
        // 停止现在连它派出去的 run 一起停：说清楚停了几次运行，别让人以为只是停了说话
        const stoppedN = Number(res?.stopped) || 0;
        notify(stoppedN > 0
          ? `${t("bot.stop.doneRuns", "已取消这次回复，并停掉 {n} 次运行").replace("{n}", String(stoppedN))}`
          : t("bot.stop.cancelled", "已取消这次回复"));
        return;
      }
      notify(t("bot.stop.cancelled", "已取消这次回复"));
    }
    catch (err) { notify(String((err as Error)?.message || err)); }
    finally {
      // 叫停是本地就能收的事：先把临时态收干净（发送键立即回来），再去刷回合账
      // （后端把这一轮收成 interrupted 需要一点时间，不能让输入框一直卡在「停止」）
      setStreaming(null);
      setGroupStream([]);
      setGroupPhases({});
      setPendingUser(null);
      setPendingOwner(null);
      setBusy("");
      revealRef.current.one = { target: "", shown: 0 };
      revealRef.current.group.clear();
      void load();
    }
  };

  /** 重试一轮：后端复用原话重跑，前端只负责刷新 */
  const continueTurn = async (turnId: string) => {
    setBusy("continue");
    try {
      const res = await act("botContinue", { turnId }) as { turn?: { id?: string } } | null;
      if (!res) throw new Error("继续失败");
      await load();
    } catch (err) {
      notify(String((err as Error)?.message || err));
    } finally { setBusy(""); }
  };
  const retryTurn = async (turnId: string) => {
    setBusy("retry");
    setError("");
    try { await act("botRetry", { turnId }); await load(); }
    catch (err) { setError(String((err as Error)?.message || err)); setFailRetry({ text: "", turnId }); }
    finally { setBusy(""); }
  };

  /** 赞 / 踩：同一轮可改，再点同一个就是撤销。先把本地这一轮改掉，再刷全量（点完立刻有反馈） */
  const feedbackTurn = async (turnId: string, value: "up" | "down") => {
    try {
      const res = (await act("botFeedback", { turnId, value })) as { feedback?: "up" | "down" | null } | null;
      const next = res?.feedback ?? null;
      setSnapshot((prev) => (prev
        ? { ...prev, turns: (prev.turns || []).map((t) => (t.id === turnId ? { ...t, feedback: next } : t)) }
        : prev));
      await load();
    } catch (err) { notify(String((err as Error)?.message || err)); }
  };

  /** 失败卡的重试：有回合就重跑那一轮；没有回合（发送即失败）就把原文再发一次 */
  const retryFail = async () => {
    if (busy) return;
    setError("");
    if (failRetry?.turnId) { await retryTurn(failRetry.turnId); return; }
    if (failRetry?.text) { await send(failRetry.text); return; }
  };

  // Esc = 停止当前生成；⌘F = 会话内查找；⌘⇧C = 复制最近一条回答（聊天面里最常按的三个键）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matchShortcut(event, "chat.find") && chatView === "chat") {
        event.preventDefault();
        setBotSearchOpen(true);
        return;
      }
      if (matchShortcut(event, "chat.copyLastAnswer")) {
        const lastReply = [...turns].reverse().find((t) => ["replied", "answered", "reported", "asked"].includes(t.decision || ""))?.reply;
        if (!lastReply) return;
        event.preventDefault();
        void window.harness.clipboardWrite(lastReply);
        notify("已复制最近一条回答");
        return;
      }
      if (event.key !== "Escape") return;
      if (!streaming && !groupStream.length) return;
      event.preventDefault();
      void cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [streaming, groupStream.length, cancel]);

  const acceptProposal = (turn: Turn) => run("proposal", async () => {
    const res = (await act("botAcceptProposal", { turnId: turn.id })) as { ok?: boolean; key?: string } | null;
    if (res?.ok) notify(`已建任务 ${res.key}（待你在桌面确认后才会起 run）`);
  });

  const dismissProposal = (turn: Turn) => run("proposal", () => act("botDismissProposal", { turnId: turn.id }));

  const acceptRoutine = (turn: Turn) => run("routine", async () => {
    const res = (await act("botAcceptRoutineProposal", { turnId: turn.id })) as { ok?: boolean; routine?: { name?: string; when?: string } } | null;
    if (res?.ok) notify(`已建日程「${res.routine?.name || "日程"}」${res.routine?.when ? ` · ${res.routine.when}` : ""}`);
  });

  const dismissRoutine = (turn: Turn) => run("routine", () => act("botDismissRoutineProposal", { turnId: turn.id }));

  const restoreRevision = (rev: { id: string; at: number }) => run("revision", async () => {
    await act("botRestoreRevision", { botId: bot?.id, revisionId: rev.id });
    notify(`已恢复到 ${relTime(rev.at)} 的版本`);
    setRevisionDiff(null);
    await load();
  });

  const showRevisionDiff = (rev: { id: string; at: number }) => run("revision", async () => {
    const rows = (await act("botRevisionDiff", { botId: bot?.id, revisionId: rev.id })) as { label: string; from: unknown; to: unknown }[] | null;
    setRevisionDiff({ id: rev.id, rows: Array.isArray(rows) ? rows : [] });
  });

  const applyTidy = () => run("tidy", async () => {
    if (!tidy?.picks?.length) return;
    const res = (await act("botMemoryTidyApply", { botId: bot?.id, ids: tidy.picks.map((p) => p.id) })) as { ok?: boolean; archived?: number; freed?: number; error?: string } | null;
    if (!res?.ok) { notify(res?.error || "没有可归档的条目"); return; }
    notify(`已归档 ${res.archived ?? 0} 条，释放约 ${res.freed ?? 0} 字符（记忆页可恢复）`);
    await load();
    await refreshTidy();
  });

  const restoreTidy = (id: string) => run("tidy", async () => {
    await act("memoryEntryRestore", { id });
    notify("已恢复这条记忆");
    await load();
    await refreshTidy();
  });

  const draftTidyOps = () => run("tidy", async () => {
    const res = (await act("botMemoryTidyOpsDraft", { botId: bot?.id })) as TidyOpsDraft | null;
    if (!res?.ok) { setTidyOps(null); notify(res?.error || "模型没给出可用的整理方案"); return; }
    setTidyOps(res);
    if (!res.accepted?.length) notify("没有需要整理的条目");
  });

  const applyTidyOps = () => run("tidy", async () => {
    const ops = tidyOps?.accepted || [];
    if (!ops.length) return;
    const res = (await act("botMemoryTidyOpsApply", { botId: bot?.id, ops })) as { ok?: boolean; applied?: number; archived?: number; freed?: number; error?: string; run?: { id?: string } } | null;
    if (!res?.ok) { notify(res?.error || "整理没有生效"); return; }
    notify(`模型整理已应用：${res.applied || 0} 组 · 归档 ${res.archived || 0} 条（可撤销 / 恢复）`);
    setTidyOps(null);
    await load();
    await refreshTidy();
  });

  const undoOpsRun = (runId: string) => run("tidy", async () => {
    const res = (await act("botMemoryTidyUndo", { botId: bot?.id, runId })) as { ok?: boolean; restored?: number; error?: string } | null;
    if (!res?.ok) { notify(res?.error || "撤销失败"); return; }
    notify(`已撤销这次整理，恢复 ${res.restored || 0} 条`);
    await load();
    await refreshTidy();
  });

  const tick = () => run("tick", async () => {
    const out = (await act("botTick", { botId: bot?.id, force: false })) as Turn[] | null;
    const created = out?.length ? out[out.length - 1] : null;
    if (!created) notify("这一轮没有记录：距上一次决策不足 5 分钟");
    else if (created.decision === "answered") notify(`${bot?.name} 说了一句`);
    else notify(`${bot?.name} 保持沉默：${created.reason || "无话可说"}`);
  });

  const togglePause = () => run("status", () => act("botStatus", { id: bot?.id, status: bot?.status === "active" ? "paused" : "active" }));
  const mute = () => run("mute", () => act("botStatus", { id: bot?.id, mutedUntil: Date.now() + 60 * 60 * 1000 }));
  const unmute = () => run("mute", () => act("botStatus", { id: bot?.id, mutedUntil: 0 }));
  /**
   * 新建 bot：**不弹 window.prompt** —— Electron 不实现它（点了不会有任何反应，Notes 也踩过这个坑）。
   * 直接建一个占位名、切到人格卡、把「名字」输入框聚焦，改完失焦即保存。
   */
  const create = () => {
    const index = (Array.isArray(snapshot?.bots) ? snapshot.bots.length : 0) + 1;
    const name = `新 bot ${index}`;
    void run("create", async () => {
      const created = (await act("botSave", { name, avatar: "B" })) as Bot | null;
      if (created?.id) {
        setBotId(created.id);
        setTab("persona");
        setRenameFocus((n) => n + 1);
        notify(`已建「${name}」：在右侧改个名字和职责`);
      }
    });
  };
  const remove = async () => {
    if (!bot) return;
    const ok = await confirmDialog({ danger: true, title: `删除 bot「${bot.name}」？`, desc: "回合、会话、日程与群成员会一起删除。删除后 6 秒内可以撤销。" });
    if (!ok) return;
    void run("remove", async () => {
      await act("botRemove", { id: bot.id });
      setBotId("");
      setUndo({ label: `已删除「${bot.name}」`, run: () => act("botUndoRemove") });
    });
  };

  if (!snapshot) {
    return (
      <div className="page bot-page">
        <PageHeader title={t("page.bots")} actions={onBackToBots ? <button className="btn ghost" onClick={onBackToBots} title="回到机器人配置页" aria-label="回到机器人配置页"><ChevronLeftIcon size={14} /></button> : undefined} />
        <div className="bot-loading"><EmptyState compact title="正在读取机器人…" desc={error || "稍等一下"} /></div>
      </div>
    );
  }

  if (!Array.isArray(snapshot.bots) ? true : !snapshot.bots.length) {
    return (
      <div className="page bot-page">
        <PageHeader title={t("page.bots")} actions={onBackToBots ? <button className="btn ghost" onClick={onBackToBots} title="回到机器人配置页" aria-label="回到机器人配置页"><ChevronLeftIcon size={14} /></button> : undefined} />
        <EmptyState mark="◇" title="还没有机器人" desc="先给它起个名字，其余用默认值。" action={<button className="btn primary" onClick={create}>新建机器人</button>} />
      </div>
    );
  }

  /** 配置面板本体：控制台右栏「设置」；tab 切换，不一次铺开 */
  const asideContent = (
    <>
      <div className="bot-tabs">
        {([["persona", "身份"], ["capability", "能力"], ["memory", "记忆"], ["routines", "自动化"], ["rules", "规则"]] as const).map(([id, label]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="bot-aside-body">
            {tab === "persona" && (
              <>
                <div className="bot-label">身份（结构化，失焦保存）</div>
                <div className="bot-field">
                  <span>角色</span>
                  <div className="bot-seg">
                    {(["supervisor", "worker"] as const).map((r) => (
                      <button key={r} className={bot?.role === r ? "on" : ""} disabled={Boolean(busy)} onClick={() => void run("role", () => act("botSave", { id: bot?.id, role: r, expectedUpdatedAt: bot?.updatedAt }))}>
                        {r === "supervisor" ? "主管" : "员工"}
                      </button>
                    ))}
                  </div>
                </div>
                <BotField
                  key={`name-${renameFocus}`}
                  label="名字"
                  value={bot?.name || ""}
                  autoFocus={renameFocus > 0}
                  onCommit={(value) => void savePatch({ name: value })}
                />
                <BotField label="团队" value={bot?.team || ""} onCommit={(value) => void savePatch({ team: value })} />
                <div className="bot-field">
                  <span>头像</span>
                  <div className="bot-avatars">
                    {["🤖", "🧭", "🛠", "📊", "🧪", "🦉", "🐝", "🧩"].map((face) => (
                      <button
                        key={face}
                        className={`bot-avatar ${bot?.avatarClass || "a"} ${bot?.avatar === face ? "on" : ""}`}
                        title={`换成 ${face}`}
                        aria-label={`头像 ${face}`}
                        aria-pressed={bot?.avatar === face}
                        onClick={() => void savePatch({ avatar: face })}
                      >
                        {face}
                      </button>
                    ))}
                  </div>
                </div>
                <BotField label="职责" value={bot?.persona?.mission || ""} onCommit={(value) => void savePersona("mission", value)} />
                {!bot?.persona?.mission && <p className="bot-note">还没告诉它要做什么。在下面输入框说一句「你负责…」，这将成为它的职责。</p>}
                <div className="bot-label" style={{ marginTop: 14 }}>职责卡</div>
                <BotField label="目标" value={bot?.persona?.duty?.goal || ""} onCommit={(value) => void saveDuty("goal", value)} />
                <BotField label="范围" value={bot?.persona?.duty?.scope || ""} onCommit={(value) => void saveDuty("scope", value)} />
                <BotField label="交付物" value={bot?.persona?.duty?.deliverable || ""} onCommit={(value) => void saveDuty("deliverable", value)} />
                <BotField label="不做什么" value={bot?.persona?.duty?.forbidden || ""} onCommit={(value) => void saveDuty("forbidden", value)} />
                <BotField label="汇报口径" value={bot?.persona?.duty?.report || ""} onCommit={(value) => void saveDuty("report", value)} />
                <BotField label="语气" value={bot?.persona?.tone || ""} onCommit={(value) => void savePersona("tone", value)} />
                <BotField label="称呼" value={bot?.persona?.address || ""} onCommit={(value) => void savePersona("address", value)} />
                <BotField label="长短" value={bot?.persona?.length || ""} onCommit={(value) => void savePersona("length", value)} />
                <BotField label="边界" value={bot?.persona?.boundary || ""} onCommit={(value) => void savePersona("boundary", value)} />
                <BotField label="习惯" value={bot?.persona?.habit || ""} onCommit={(value) => void savePersona("habit", value)} />
                <div className="bot-label" style={{ marginTop: 14 }}>历史（改坏了可恢复）</div>
                {revisions.length ? revisions.slice(0, 6).map((r) => (
                  <div className="bot-mem-row" key={r.id}>
                    <span className="mono">{relTime(r.at)}</span>
                    <span>
                      {r.name || "（未命名）"}
                      <em className="faint"> · {r.mission || "没有职责"}</em>
                    </span>
                    <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void showRevisionDiff(r)}>对比</button>
                    <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void restoreRevision(r)}>恢复</button>
                  </div>
                )) : <p className="bot-note">还没有历史。改名字 / 职责 / 配额时，上一版会自动存下来。</p>}
                {revisionDiff && (
                  revisionDiff.rows.length ? revisionDiff.rows.map((r) => (
                    <div className="bot-mem-row" key={`${revisionDiff.id}-${r.label}`}>
                      <span className="mono">{r.label}</span>
                      <span className="ellipsis" title={`${String(r.from || "（空）")} → ${String(r.to || "（空）")}`}>
                        {String(r.from || "（空）")} → {String(r.to || "（空）")}
                      </span>
                    </div>
                  )) : <p className="bot-note">这一版与现在没有可见差异。</p>
                )}
                <div className="row gap8" style={{ marginTop: 8 }}>
                  <button
                    className="btn tiny"
                    disabled={Boolean(busy)}
                    onClick={() => void run("botHome", async () => {
                      const res = (await act("botHomeOpen", { botId: bot?.id })) as { ok?: boolean; path?: string; error?: string } | null;
                      notify(res?.ok ? `已打开主目录：${res.path}` : (res?.error || "打不开主目录"));
                    })}
                  >
                    主目录
                  </button>
                  <span className="tiny faint">SOUL.md / MEMORY.md 都是只读镜像，手改不回写</span>
                </div>
              </>
            )}
            {tab === "memory" && (
              <>
                <div className="bot-label">可读四层（真实计数）</div>
                {(["L4", "L3", "L2", "L1"] as const).map((layer) => (
                  <div className="bot-mem-row" key={layer}>
                    <span className="mono">{layer}</span>
                    <span>
                      {{ L4: "结论", L3: "项目", L2: "事实", L1: "原始" }[layer]}
                      <em className="faint"> · {layer === "L1" ? "只回查，不注入" : "可注入"}</em>
                      <b className="mono" style={{ float: "right" }}>{memoryOverview?.byLayer?.[layer] ?? 0}</b>
                    </span>
                  </div>
                ))}
                <p className="bot-note">注入按预算裁剪；被裁掉的条目在记忆页能看到原因。可注入字符数：{memoryOverview?.injectable ?? 0}。</p>
                <div className="bot-label" style={{ marginTop: 14 }}>镜像的行（与 system 同一份）</div>
                <div className="bot-kv">
                  <span>事实行</span>
                  <b>
                    {memLines ? `${memLines.total} 行` : "—"}
                    {memLines && memLines.dropped > 0 ? ` · 未载入 ${memLines.dropped} 行` : ""}
                  </b>
                  <span>装载上限</span><b>{memLines ? `${Math.min(memLines.loaded, memLines.cap)}/${memLines.cap} 行` : "—"}</b>
                  <span>来源</span>
                  <b>{memLines ? `bot ${memLines.sources?.bot ?? 0} · 人 ${memLines.sources?.human ?? 0} · 共享 ${memLines.sources?.shared ?? 0}` : "—"}</b>
                </div>
                {memLines && memLines.dropped > 0 && (
                  <p className="bot-note">超上限的 {memLines.dropped} 行这轮没进 system；system 里也会明说「未载入 N 行」，不是静默裁掉。</p>
                )}
                {memLines?.lines.length ? memLines.lines.slice(0, 5).map((line, i) => (
                  <div className="bot-mem-row" key={`ml-${i}`}>
                    <span className="ellipsis" title={line}>{line.replace(/^[-*]\s+/, "")}</span>
                  </div>
                )) : <p className="bot-note">这个 bot 还没有记忆行。</p>}
                <div className="bot-kv">
                  <span>本轮注入</span><b>{lastInjected.length} 条</b>
                  <span>上下文</span><b>{lastContext ? `${lastContext.chars ?? 0} 字符 · 记忆 ${lastContext.memory ?? 0}${lastContext.digest ? " · 含摘要" : ""}` : "还没有记录"}</b>
                  <span>预算</span><b>{bot?.budget?.tokensPerTurn ?? 2048} tokens / 轮</b>
                </div>
                <div className="bot-label" style={{ marginTop: 14 }}>整理</div>
                <div className="bot-field">
                  <span>到 80% 自动归档整理（只归档，不删除）</span>
                  <label className="bot-check">
                    <input
                      type="checkbox"
                      checked={bot?.policy?.tidyAuto !== false}
                      disabled={Boolean(busy)}
                      onChange={(e) => void savePolicy({ tidyAuto: e.target.checked })}
                    />
                    <span>自动整理</span>
                  </label>
                </div>
                {tidy?.ready ? (
                  <>
                    <p className="bot-note">
                      已用 {Math.round((tidy.ratio || 0) * 100)}%（{tidy.used}/{tidy.budget} 字符）。归档这 {tidy.picks.length} 条可释放约 {tidy.freed} 字符
                      {tidy.short ? "（候选不够，仍可能高于目标）" : ""}；归档后可在记忆页恢复。
                    </p>
                    {tidy.picks.slice(0, 5).map((p) => (
                      <div className="bot-mem-row" key={p.id}>
                        <span className="mono">{p.layer}</span>
                        <span className="ellipsis" title={p.title}>{p.title}</span>
                        <em className="faint">{p.chars} 字符</em>
                      </div>
                    ))}
                    <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void applyTidy()}>归档这 {tidy.picks.length} 条</button>
                  </>
                ) : (
                  <p className="bot-note">
                    {tidy ? `占用 ${Math.round((tidy.ratio || 0) * 100)}% · ${tidy.reason || "不需要整理"}` : "正在算占用…"}
                    （到 80% 才给候选；只归档，不删除）
                  </p>
                )}
                <div className="row gap8" style={{ marginTop: 8 }}>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void draftTidyOps()}>让模型整理</button>
                  <span className="tiny faint">模型只出 merge / retire / demote 草稿，程序校验后写入；规则行不动</span>
                </div>
                {tidyOps && (
                  <div className="bot-note">
                    {tidyOps.accepted?.length ? (
                      <>
                        <div>
                          草稿：合并 {tidyOps.summary?.added || 0} 组 · 移出 {tidyOps.summary?.removed || 0} 条 ·
                          归档 {tidyOps.summary?.demoted || 0} 条 · 保留 {tidyOps.summary?.kept ?? "—"} 条
                        </div>
                        {tidyOps.accepted.slice(0, 6).map((o, i) => (
                          <div className="bot-mem-row" key={`ops-${i}`}>
                            <span className="mono">{o.op}</span>
                            <span className="ellipsis" title={(o.ids || []).join(", ")}>
                              {o.title || o.topic || o.reason || ""}{(o.ids || []).length ? ` · ${(o.ids || []).length} 条` : ""}
                            </span>
                          </div>
                        ))}
                        {(tidyOps.rejected || []).length > 0 && (
                          <div className="tiny faint">跳过 {tidyOps.rejected!.length} 条不合规 op：{tidyOps.rejected![0]?.reason}</div>
                        )}
                        <div className="row gap8" style={{ marginTop: 6 }}>
                          <button className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void applyTidyOps()}>应用整理</button>
                          <button className="btn tiny" onClick={() => setTidyOps(null)}>取消</button>
                        </div>
                      </>
                    ) : <span>{tidyOps.error || "没有可整理的条目（或草稿被校验全部拦下）"}</span>}
                  </div>
                )}
                {tidyRuns.length > 0 && (
                  <>
                    <div className="bot-label" style={{ marginTop: 10 }}>整理记录</div>
                    {tidyRuns.map((r) => (
                      <div className="bot-auto" key={r.id}>
                        <div className="bot-auto-main">
                          <b className="ellipsis">
                            {{ auto: "自动整理", manual: "手动整理", ops: "模型整理", undo: "撤销记录" }[r.trigger] || "整理"} · {botTime(r.at)}
                            {r.undoneAt ? " · 已撤销" : ""}
                          </b>
                          <span className="tiny faint">
                            归档 {(r.archived || []).length} 条 · 释放 {r.freed} 字符
                            {r.budget ? `（整理前 ${r.usedBefore}/${r.budget}）` : ""}
                            {Array.isArray(r.ops) && r.ops.length ? ` · ${r.ops.length} 组 ops` : ""}
                          </span>
                          {(r.archived || []).slice(0, 4).map((a) => (
                            <span className="tiny faint ellipsis" key={a.id} title={a.title}>
                              {a.layer} {a.title}
                              <button className="btn tiny" style={{ marginLeft: 6 }} onClick={() => void restoreTidy(a.id)}>恢复</button>
                            </span>
                          ))}
                          {Array.isArray(r.ops) && r.ops.length > 0 && !r.undoneAt && (
                            <button className="btn tiny" style={{ marginTop: 4 }} disabled={Boolean(busy)} onClick={() => void undoOpsRun(r.id)}>撤销这次整理</button>
                          )}
                        </div>
                      </div>
                    ))}
                  </>
                )}
                <div className="row gap8" style={{ marginTop: 8 }}>
                  <button
                    className="btn tiny"
                    disabled={Boolean(busy)}
                    onClick={() => void run("memoryFile", async () => {
                      const res = (await act("botMemoryOpenFile", { botId: bot?.id })) as { ok?: boolean; path?: string; error?: string } | null;
                      notify(res?.ok ? `已打开 MEMORY.md` : (res?.error || res?.path || "打不开 MEMORY.md"));
                    })}
                  >
                    MEMORY.md
                  </button>
                  <span className="tiny faint">只读镜像；手改不回写，编辑在记忆页做</span>
                </div>
                <div className="bot-label" style={{ marginTop: 14 }}>最近一次注入</div>
                {lastInjected.length ? lastInjected.map((m) => (
                  <div className="bot-mem-row" key={`${m.layer}-${m.id}`}>
                    <span className="mono">{m.layer}</span>
                    <span>{m.title}</span>
                  </div>
                )) : <p className="bot-note">还没有注入记录。跑一次决策后，这里会列出真正进上下文的条目。</p>}
              </>
            )}
            {tab === "routines" && (
              <>
                <div className="bot-label">自动化（到点 / 到间隔 / 变化才跑）</div>
                {myRoutines.length
                  ? myRoutines.map((r) => (
                    <Fragment key={r.id}>
                    <div className="bot-auto">
                      <div className="bot-auto-main">
                        <b className="ellipsis">{r.name || r.when}</b>
                        <span className="tiny faint">
                          {r.when}
                          {r.mode === "in-chat" ? " · 等它空下来再跑" : " · 到点就跑"}
                          {r.due ? " · 到点了" : r.nextAt ? ` · 下次 ${botTime(r.nextAt)}` : ""}
                          {r.lastFiredAt ? ` · 上次 ${botTime(r.lastFiredAt)}` : " · 还没跑过"}
                        </span>
                        {r.lastRun && (
                          <span className="tiny faint ellipsis" title={r.lastRun.reason || ""}>
                            最近 {botTime(r.lastRun.at)} · {ROUTINE_RUN_LABEL[r.lastRun.outcome] || r.lastRun.outcome}
                            {r.lastRun.reason ? `：${r.lastRun.reason}` : ""}
                          </span>
                        )}
                        {r.prompt && <span className="tiny faint ellipsis" title={r.prompt}>要它做：{r.prompt}</span>}
                        {r.lastError && <span className="tiny faint">上次失败：{r.lastError}</span>}
                      </div>
                      <span className={`tag ${r.enabled ? "ok" : ""}`}>{r.enabled ? "启用" : "停用"}</span>
                      <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void toggleRoutine(r)}>{r.enabled ? "停用" : "启用"}</button>
                      <button
                        className="btn tiny"
                        disabled={Boolean(busy)}
                        title="到点就跑 vs 等这个 bot 空下来再跑"
                        onClick={() => void run("routine", async () => {
                          await act("botRoutineSave", { id: r.id, botId: r.botId, mode: r.mode === "in-chat" ? "alongside" : "in-chat" });
                          notify(r.mode === "in-chat" ? "改成到点就跑" : "改成等这一轮");
                        })}
                      >
                        {r.mode === "in-chat" ? "到点就跑" : "等这一轮"}
                      </button>
                      <RowMenu title="自动化操作">
                        <button onClick={() => toggleRoutineHistory(r)}>{routineHistory?.routineId === r.id ? "收起历史" : "运行历史"}</button>
                        <button className="danger" onClick={() => void removeRoutine(r)}>删除</button>
                      </RowMenu>
                    </div>
                    {routineHistory?.routineId === r.id && (
                      <div className="bot-note">
                        {routineHistory.rows.length
                          ? routineHistory.rows.map((run) => (
                            <div className="bot-mem-row" key={run.id}>
                              <span className="mono tiny faint">{botTime(run.at)}</span>
                              <span className="ellipsis" title={run.reason || ""}>
                                {ROUTINE_RUN_LABEL[run.outcome] || run.outcome}{run.reason ? `：${run.reason}` : ""}
                              </span>
                            </div>
                          ))
                          : <span>还没有运行记录。到点后这里会记下开口 / 跳过 / 失败的原因。</span>}
                      </div>
                    )}
                    </Fragment>
                  ))
                  : <p className="bot-note">还没有自动化。加一条：它会在到点时自己开口，跑过的每一次都记在会话里。</p>}
                {/* 只读自查：借 ORCA 的 look-around —— 定时扫自己的工作区，只在有异常时开口 */}
                <div className="bot-label" style={{ marginTop: 12 }}>只读自查（不改文件、不跑命令）</div>
                <div className="bot-field">
                  <span>定时扫一遍工作区 / 台账 / 失败的运行，只在有异常时开口</span>
                  <label className="bot-check">
                    <input
                      type="checkbox"
                      checked={Boolean(bot?.lookAround?.enabled)}
                      disabled={Boolean(busy)}
                      onChange={(e) => void savePatch({ lookAround: { ...(bot?.lookAround || {}), enabled: e.target.checked } })}
                    />
                    <span>开启</span>
                  </label>
                </div>
                {bot?.lookAround?.enabled ? (
                  <div className="row gap8" style={{ marginTop: 4 }}>
                    <label className="bot-num">
                      <span>每隔（分钟）</span>
                      <input
                        type="number" min={15} max={1440} step={15}
                        defaultValue={bot?.lookAround?.everyMinutes || 240}
                        onBlur={(e) => {
                          const everyMinutes = Math.max(15, Math.min(1440, Number(e.target.value) || 240));
                          if (everyMinutes !== bot?.lookAround?.everyMinutes) void savePatch({ lookAround: { ...(bot?.lookAround || {}), everyMinutes } });
                        }}
                      />
                    </label>
                    <label className="bot-num">
                      <span>每天最多</span>
                      <input
                        type="number" min={1} max={24}
                        defaultValue={bot?.lookAround?.maxPerDay || 4}
                        onBlur={(e) => {
                          const maxPerDay = Math.max(1, Math.min(24, Number(e.target.value) || 4));
                          if (maxPerDay !== bot?.lookAround?.maxPerDay) void savePatch({ lookAround: { ...(bot?.lookAround || {}), maxPerDay } });
                        }}
                      />
                    </label>
                  </div>
                ) : null}
                {bot?.lookAround?.lastAt ? (
                  <p className="bot-note">
                    上次自查 {new Date(bot.lookAround.lastAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                    {bot.lookAround.lastFound ? " · 发现异常并已开口" : " · 没有异常"}
                    {bot.lookAround.dayKey === new Date().toISOString().slice(0, 10) ? ` · 今日 ${bot.lookAround.countToday}/${bot.lookAround.maxPerDay}` : ""}
                  </p>
                ) : null}

                <div className="row" style={{ marginTop: 10, gap: 8 }}>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => startRoutine("daily")}><PlusIcon size={12} /> 每天</button>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => startRoutine("every")}><PlusIcon size={12} /> 每隔</button>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => startRoutine("once")}><PlusIcon size={12} /> 一次</button>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => startRoutine("watch")}><PlusIcon size={12} /> 变化才跑</button>
                </div>
                {routineDraft && (
                  <div className="bot-routine-form">
                    <label className="bot-num">
                      <span>名字</span>
                      <input
                        autoFocus
                        value={routineDraft.name}
                        onChange={(e) => setRoutineDraft({ ...routineDraft, name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") saveRoutineDraft(); }}
                      />
                    </label>
                    {routineDraft.kind === "daily" && (
                      <label className="bot-num">
                        <span>每天几点</span>
                        <input
                          type="number" min={0} max={23}
                          value={routineDraft.atHour}
                          onChange={(e) => setRoutineDraft({ ...routineDraft, atHour: Math.max(0, Math.min(23, Number(e.target.value) || 0)) })}
                        />
                      </label>
                    )}
                    {routineDraft.kind === "every" && (
                      <label className="bot-num">
                        <span>每隔（分钟）</span>
                        <input
                          type="number" min={1} max={10080}
                          value={routineDraft.minutes}
                          onChange={(e) => setRoutineDraft({ ...routineDraft, minutes: Math.max(1, Number(e.target.value) || 1) })}
                        />
                      </label>
                    )}
                    {routineDraft.kind === "once" && (
                      <label className="bot-num">
                        <span>什么时候</span>
                        <input
                          type="datetime-local"
                          value={routineDraft.onceAt}
                          onChange={(e) => setRoutineDraft({ ...routineDraft, onceAt: e.target.value })}
                        />
                      </label>
                    )}
                    {routineDraft.kind === "watch" && (
                      <label className="bot-num">
                        <span>看哪个文件（绝对路径）</span>
                        <input
                          value={routineDraft.path}
                          placeholder="~/project/dist（也可以是绝对路径）"
                          onChange={(e) => setRoutineDraft({ ...routineDraft, path: e.target.value })}
                          onKeyDown={(e) => { if (e.key === "Enter") saveRoutineDraft(); }}
                        />
                      </label>
                    )}
                    <label className="bot-num">
                      <span>到点要它做什么</span>
                      <input
                        value={routineDraft.prompt}
                        placeholder="例如：汇总今天的待确认任务和失败运行，先结论再风险"
                        onChange={(e) => setRoutineDraft({ ...routineDraft, prompt: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") saveRoutineDraft(); }}
                      />
                    </label>
                    <div className="row" style={{ gap: 8 }}>
                      <button className="btn tiny primary" disabled={Boolean(busy)} onClick={saveRoutineDraft}>保存</button>
                      <button className="btn tiny" onClick={() => setRoutineDraft(null)}>取消</button>
                    </div>
                  </div>
                )}
                <p className="bot-note">日程只决定「什么时候开口」，不会自己起 Agent 任务；要动手仍然走 Chat 派活或 dispatch 建议。</p>
                {bot?.policy?.escalate && <p className="bot-note">必须转人工：{bot.policy.escalate}</p>}
              </>
            )}
            {tab === "capability" && (
              <>
                <div className="bot-label">能力档位</div>
                <div className="bot-seg">
                  {(["read", "dispatch", "work"] as const).map((cap) => (
                    <button
                      key={cap}
                      className={bot?.capability === cap ? "on" : ""}
                      disabled={Boolean(busy)}
                      onClick={() => void run("cap", async () => {
                        await act("botSave", { id: bot?.id, capability: cap, expectedUpdatedAt: bot?.updatedAt });
                        notify(cap === "work" ? "已开启：可以直接起 run（点「开跑」即授权）" : cap === "dispatch" ? "已开启：可以提议建任务（仍需你确认）" : "已切回只读");
                      })}
                    >
                      {CAP_LABEL[cap]}
                    </button>
                  ))}
                </div>
                <div className="bot-grid2">
                  <label className="bot-num">
                    <span>默认项目</span>
                    <select className="project-filter" value={bot?.projectId || ""} onChange={(e) => void savePatch({ projectId: e.target.value })}>
                      <option value="">跟随当前项目</option>
                      {(state?.projects || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label className="bot-num">
                    <span>默认主机</span>
                    <select className="project-filter" value={bot?.hostId || ""} onChange={(e) => void savePatch({ hostId: e.target.value })}>
                      <option value="">执行体所在主机</option>
                      {(state?.hosts || []).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                    </select>
                  </label>
                </div>
                <div className="bot-field edu" style={{ marginTop: 8 }}>
                  <span>执行体（work 档位起 run 用的 Agent）</span>
                  <select
                    className="bot-exec"
                    value={bot?.executorAgentId || ""}
                    onChange={(event) => void run("exec", () => act("botSave", { id: bot?.id, executorAgentId: event.target.value, expectedUpdatedAt: bot?.updatedAt }))}
                  >
                    <option value="">未绑定</option>
                    {(snapshot.agents || [])
                      .filter((a) => a.role !== "supervisor")
                      .filter((a) => !bot?.hostId || a.hostId === bot.hostId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}{a.alias ? ` · ${a.alias}` : ""}{a.cli ? ` · ${a.cli}` : ""}{a.hostId ? ` · ${(state?.hosts || []).find((h) => h.id === a.hostId)?.name || a.hostId}` : ""}
                        </option>
                      ))}
                  </select>
                </div>
                <p className="bot-note">
                  {bot?.capability === "work"
                    ? `能执行：执行体是 ${(snapshot.agents || []).find((a) => a.id === bot?.executorAgentId)?.name || "未绑定的 Agent"}（CLI Agent）；点「开跑」会起它能跑的 run，跑完回流一条汇报。会不会逐条问由任务上的审批档决定：逐条问 → 每步等你批（10 分钟没人处理按拒绝），本任务放行 → dsh 不再问。`
                    : "可起任务 ≠ 自己动手：bot 只能提议建 todo，起 run 仍要你在桌面确认。"}
                </p>
                {(() => {
                  const execAgent = (state?.agents || []).find((a) => a.id === bot?.executorAgentId);
                  if (!execAgent) return null;
                  const botProject = (state?.projects || []).find((p) => p.id === bot?.projectId);
                  const execProject = (state?.projects || []).find((p) => p.id === execAgent.projectId);
                  const projectMismatch = botProject && execProject && botProject.id !== execProject.id;
                  const hostMismatch = Boolean(bot?.hostId && execAgent.hostId && bot.hostId !== execAgent.hostId);
                  if (!projectMismatch && !hostMismatch) return null;
                  return (
                    <div className="bot-banner fail" role="alert">
                      <i />
                      <span>
                        执行体和这个 bot 的绑定对不上：
                        {projectMismatch ? ` 执行体属于「${execProject.name}」，bot 绑的是「${botProject.name}」。` : ""}
                        {hostMismatch ? " 执行体不在 bot 绑定的主机上。" : ""}
                        工作区工具会用 bot 绑的项目根，起 run 用任务自己的 cwd。
                      </span>
                    </div>
                  );
                })()}
                <label className="bot-num" style={{ marginTop: 6 }}>
                  <span>模型</span>
                  <select className="project-filter" value={bot?.model || ""} onChange={(e) => void savePatch({ model: e.target.value })}>
                    <option value="">跟随默认（DeepSeek V4 Flash）</option>
                    {modelCatalog.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </label>
                <div className="bot-field">
                  <span>思考档</span>
                  <div className="bot-seg">
                    {([["quick", "快速"], ["", "标准"], ["deep", "深入"]] as const).map(([id, label]) => (
                      <button
                        key={label}
                        className={(bot?.effort || "") === id ? "on" : ""}
                        disabled={Boolean(busy)}
                        title={id === "quick" ? "最多 4 轮工具" : id === "deep" ? "最多 12 轮工具，工具轮更低温" : "默认 8 轮工具"}
                        onClick={() => void savePatch({ effort: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="bot-note">思考档只改「最多查几轮 / 工具轮温度」，不改单轮 token 上限。</p>
                {/* 工具清单由主进程下发（BOT_TOOL_META），这里不再手写；档位不够的工具标出来 */}
                <div className="bot-label">工具（{bot?.capability === "read" ? "只读档" : bot?.capability === "dispatch" ? "可起任务" : "能执行"}）</div>
                {(snapshot.toolCatalog || []).map((tool) => {
                  const allowed = !tool.requiresCapability || tool.requiresCapability.includes(bot?.capability || "read");
                  const risk = tool.risk === "read" ? "只读" : tool.risk === "self" ? "只写自己的" : "写任务";
                  return (
                    <div className="bot-mem-row" key={tool.name}>
                      <span className="mono">{tool.name}</span>
                      <span>
                        {tool.label}
                        <em className="faint"> · {allowed ? risk : `${risk} · 当前档位不可用`}</em>
                      </span>
                    </div>
                  );
                })}
                <div className="bot-label" style={{ marginTop: 12 }}>通道</div>
                <div className="bot-mem-row"><span className="mono">local</span><span>桌面 Chat / Bot 页<em className="faint"> · 已连接</em></span></div>
                <div className="bot-mem-row"><span className="mono">group</span><span>群聊<em className="faint"> · {groups.length} 个群</em></span></div>
                <div className="bot-field">
                  <span className="mono">feishu</span>
                  <span>
                    飞书 Bot 通道
                    <em className="faint"> · {state?.settings?.imFeishuAppId ? "应用凭据已配置" : "先在 设置 → 即时通信 配置飞书应用"}</em>
                  </span>
                  <label className="bot-check">
                    <input
                      type="checkbox"
                      checked={Boolean(feishuCfg.enabled)}
                      disabled={Boolean(busy)}
                      onChange={(e) => saveFeishu({ enabled: e.target.checked })}
                    />
                    <span>启用</span>
                  </label>
                </div>
                {feishuCfg.enabled && (
                  <label className="bot-num">
                    <span>绑定飞书会话（oc_ 群 / ou_ 单聊；单聊留空自动绑第一个）</span>
                    <input
                      defaultValue={feishuCfg.chatId || ""}
                      placeholder="oc_xxx 或 ou_xxx"
                      onBlur={(e) => {
                        const chatId = e.target.value.trim();
                        if (chatId !== (feishuCfg.chatId || "")) saveFeishu({ chatId });
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    />
                  </label>
                )}
                <p className="bot-note">群里只回 @ 到它的消息；单聊直接回到同一会话；主动开口 / 汇报也会同步推到这个会话（本地 Bot 页照常留痕）。</p>
                <div className="bot-mem-row"><span className="mono">mobile</span><span>手机端<em className="faint"> · 不适用：本仓库只有桌面端</em></span></div>
                <div className="bot-label" style={{ marginTop: 12 }}>插件</div>
                {(state?.plugins || []).length ? (state?.plugins || []).slice(0, 8).map((p) => (
                  <div className="bot-mem-row" key={p.id}>
                    <span className="mono">{p.id}</span>
                    <span>{p.manifest?.name || p.id}<em className="faint"> · v{p.version}{p.enabled ? "" : " · 已停用"}</em></span>
                  </div>
                )) : <p className="bot-note">没有已安装的插件。</p>}
                <div className="bot-label" style={{ marginTop: 12 }}>技能</div>
                {skillCatalog.length ? skillCatalog.map((sk) => {
                  const on = (bot?.skills || []).includes(sk.id);
                  return (
                    <div className="bot-mem-row" key={sk.id}>
                      <span className="mono">{sk.name}{sk.own ? <em className="faint"> · 自有</em> : null}</span>
                      <span className="ellipsis" title={sk.description}>{sk.description}</span>
                      {sk.own ? <span className="tag ok">目录</span> : (
                        <button
                          className={`btn tiny ${on ? "primary" : ""}`}
                          role="switch"
                          aria-checked={on}
                          aria-label={`${sk.name}技能`}
                          onClick={() => toggleSkill(sk.id)}
                        >
                          {on ? "开" : "关"}
                        </button>
                      )}
                    </div>
                  );
                }) : <p className="bot-note">还没有内置技能。</p>}
                <div className="row gap8" style={{ marginTop: 6 }}>
                  <button
                    className="btn tiny"
                    disabled={Boolean(busy)}
                    onClick={() => void run("botSkills", async () => {
                      const res = (await act("botSkillsOpen", { botId: bot?.id })) as { ok?: boolean; path?: string; error?: string } | null;
                      notify(res?.ok ? `已打开技能目录：${res.path}（放 <名字>/SKILL.md，下一轮生效）` : (res?.error || "打不开技能目录"));
                    })}
                  >
                    技能目录
                  </button>
                  <span className="tiny faint">skills/&lt;名字&gt;/SKILL.md 自动生效，删掉即下线</span>
                </div>
                <p className="bot-note">技能会进 system prompt（最多 2400 字符）；连接器只说明「它能碰到什么」：写操作一律走「提议 → 人确认」。</p>
              </>
            )}
            {tab === "rules" && (
              <>
                <div className="bot-label">谁能找它</div>
                <div className="bot-seg">
                  {([["owner", "只有我"], ["group", "群里 @ 它"], ["anyone", "群里任何人"]] as const).map(([key, label]) => (
                    <button
                      key={key}
                      className={botWho.mode === key ? "on" : ""}
                      disabled={Boolean(busy)}
                      onClick={() => void savePolicy({ whoCanAsk: { mode: key, members: key === "owner" ? [] : botWho.members } })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="bot-note">
                  {botWho.mode === "owner"
                    ? "只在 1:1 里回应：群聊 @ 它也不回，别的机器人也不能找它，适合私人助理。"
                    : botWho.mode === "anyone"
                      ? "群里没 @ 也可能开口（仍受频控和静音约束）。"
                      : "群里只有被 @ 到才回；1:1 随时能聊。"}
                </p>
                {botWho.mode !== "owner" && (
                  <>
                    <div className="bot-label" style={{ marginTop: 10 }}>只接受这些机器人找它</div>
                    <p className="bot-note">不勾选 = 不限；勾选后只允许名单里的机器人 ask / 交接 / 告知（主人不受限）。</p>
                    <div className="row gap6 wrap">
                      {(snapshot?.bots || []).filter((b) => b.id !== bot?.id).map((b) => {
                        const on = botWho.members.includes(b.id);
                        return (
                          <button
                            key={`who-${b.id}`}
                            className={`btn tiny ${on ? "primary" : ""}`}
                            role="switch"
                            aria-checked={on}
                            disabled={Boolean(busy)}
                            onClick={() => void savePolicy({
                              whoCanAsk: {
                                mode: botWho.mode,
                                members: on ? botWho.members.filter((id) => id !== b.id) : [...botWho.members, b.id],
                              },
                            })}
                          >
                            {b.name}
                          </button>
                        );
                      })}
                    </div>
                    {!((snapshot?.bots || []).filter((b) => b.id !== bot?.id).length) && <p className="bot-note">还没有别的机器人。</p>}
                  </>
                )}
                <div className="bot-kv">
                  <span>群聊</span><b>{{ owner: "不参与", group: "只回 @", anyone: "按回复模式" }[botWho.mode]}{botWho.members.length ? ` · ${botWho.members.length} 人` : ""}</b>
                  <span>每小时上限</span><b>{bot?.policy?.maxTurnsPerHour ?? 6}</b>
                  <span>最小间隔</span><b>{Math.round((bot?.policy?.minGapMs ?? 120000) / 1000)}s</b>
                  <span>静音时段</span><b>{bot?.policy?.quietHours?.join("–") || "23–8"}</b>
                </div>
                <div className="bot-grid2">
                  <label className="bot-num"><span>每小时上限</span><input type="number" min={1} max={60} defaultValue={bot?.policy?.maxTurnsPerHour ?? 6} onBlur={(e) => void savePolicy({ maxTurnsPerHour: Math.max(1, Math.min(60, Number(e.target.value) || 6)) })} /></label>
                  <label className="bot-num"><span>最小间隔（秒）</span><input type="number" min={0} max={3600} defaultValue={Math.round((bot?.policy?.minGapMs ?? 120000) / 1000)} onBlur={(e) => void savePolicy({ minGapMs: Math.max(0, Math.min(3600, Number(e.target.value) || 0)) * 1000 })} /></label>
                  <label className="bot-num"><span>静音开始</span><input type="number" min={0} max={23} defaultValue={bot?.policy?.quietHours?.[0] ?? 23} onBlur={(e) => void savePolicy({ quietHours: [Math.max(0, Math.min(23, Number(e.target.value) || 0)), bot?.policy?.quietHours?.[1] ?? 8] })} /></label>
                  <label className="bot-num"><span>静音结束</span><input type="number" min={0} max={23} defaultValue={bot?.policy?.quietHours?.[1] ?? 8} onBlur={(e) => void savePolicy({ quietHours: [bot?.policy?.quietHours?.[0] ?? 23, Math.max(0, Math.min(23, Number(e.target.value) || 0))] })} /></label>
                </div>
                <BotField label="必须转桌面" value={bot?.policy?.escalate || ""} onCommit={(value) => void savePolicy({ escalate: value })} />
                <div className="bot-label" style={{ marginTop: 14 }}>沉默优先</div>
                <p className="bot-note">默认动作是不说。三条闸：打分 → 静音/频控 → 敏感过滤。任何一条不过都会记一条回合（决策 = 沉默 / 被拦），并出现在左侧流里。</p>
                <div className="bot-kv" style={{ marginTop: 8 }}>
                  <span>本小时沉默</span><b>{snapshot.recent?.silentHour ?? 0}</b>
                  <span>本小时被拦</span><b>{snapshot.recent?.blockedHour ?? 0}</b>
                </div>
                <div className="bot-label" style={{ marginTop: 14 }}>外部事件</div>
                <div className="bot-mem-row">
                  <span className="mono">GitHub PR / CI</span>
                  <span className="ellipsis">用本机 gh 只读拉；需要绑定项目并已 gh auth login</span>
                  <button
                    className={`btn tiny ${bot?.policy?.github?.enabled ? "primary" : ""}`}
                    role="switch"
                    aria-checked={Boolean(bot?.policy?.github?.enabled)}
                    aria-label="GitHub 事件"
                    onClick={() => void savePolicy({ github: { enabled: !bot?.policy?.github?.enabled } })}
                  >
                    {bot?.policy?.github?.enabled ? "开" : "关"}
                  </button>
                </div>
                <div className="bot-mem-row">
                  <span className="mono">Linear 指派</span>
                  <span className="ellipsis">只读拉「指派给我且未完成」的 issue；先在设置 → 执行里配 LINEAR_API_KEY</span>
                  <button
                    className={`btn tiny ${bot?.policy?.linear?.enabled ? "primary" : ""}`}
                    role="switch"
                    aria-checked={Boolean(bot?.policy?.linear?.enabled)}
                    aria-label="Linear 事件"
                    onClick={() => void savePolicy({ linear: { enabled: !bot?.policy?.linear?.enabled } })}
                  >
                    {bot?.policy?.linear?.enabled ? "开" : "关"}
                  </button>
                </div>
                <div className="bot-mem-row">
                  <span className="mono">Webhook 入站</span>
                  <span className="ellipsis">本机 127.0.0.1；外部服务 POST 一条事件</span>
                  <button
                    className={`btn tiny ${bot?.policy?.webhook?.enabled ? "primary" : ""}`}
                    role="switch"
                    aria-checked={Boolean(bot?.policy?.webhook?.enabled)}
                    aria-label="Webhook 入站"
                    onClick={() => void run("webhook", async () => {
                      const res = (await act("botWebhookEnable", { botId: bot?.id, enabled: !bot?.policy?.webhook?.enabled })) as { url?: string; error?: string } | null;
                      notify(res?.url ? `Webhook：${res.url}` : (res?.error || "Webhook 已关闭"));
                    })}
                  >
                    {bot?.policy?.webhook?.enabled ? "开" : "关"}
                  </button>
                </div>
                {bot?.policy?.webhook?.enabled && bot?.policy?.webhook?.token && (
                  <div className="bot-mem-row">
                    <span className="mono">URL</span>
                    <span className="ellipsis mono" title={`http://127.0.0.1:${webhook?.port || "…"}/hook/${bot.policy.webhook.token}`}>
                      {`http://127.0.0.1:${webhook?.port || "…"}/hook/${bot.policy.webhook.token}`}
                    </span>
                    <button
                      className="btn tiny"
                      onClick={() => void window.harness.clipboardWrite(`http://127.0.0.1:${webhook?.port || ""}/hook/${bot.policy?.webhook?.token || ""}`)}
                    >
                      复制
                    </button>
                  </div>
                )}
                <div className="bot-label" style={{ marginTop: 14 }}>无人值守</div>
                <div className="bot-mem-row">
                  <span className="mono">自己起 run</span>
                  <span className="ellipsis">work 档 + 绑定项目 + 每小时上限；越界会拒绝</span>
                  <button
                    className={`btn tiny ${standingCfg.enabled ? "primary" : ""}`}
                    role="switch"
                    aria-checked={Boolean(standingCfg.enabled)}
                    aria-label="无人值守"
                    onClick={() => void savePolicy({ standing: { ...standingCfg, enabled: !standingCfg.enabled } })}
                  >
                    {standingCfg.enabled ? "开" : "关"}
                  </button>
                </div>
                <label className="bot-num">
                  <span>每小时最多起几次</span>
                  <input
                    type="number" min={1} max={20}
                    defaultValue={standingCfg.maxRunsPerHour}
                    onBlur={(e) => void savePolicy({ standing: { ...standingCfg, maxRunsPerHour: Math.max(1, Math.min(20, Number(e.target.value) || 1)) } })}
                  />
                </label>
                <p className="bot-note">只允许启动「已建好、属于绑定项目」的任务；不开就是全部要人点「开跑」。任务要先在 composer 里设成「审批 · 本任务放行」——无人值守没人点审批，逐条问的任务起来只会卡住。</p>
                <div className="bot-label" style={{ marginTop: 14 }}>通知</div>
                {NOTIFY_ROWS.map(([key, label, hint]) => {
                  const on = notifyCfg[key] !== false;
                  return (
                    <div className="bot-mem-row" key={key}>
                      <span className="mono">{label}</span>
                      <span className="ellipsis">{hint}</span>
                      <button
                        className={`btn tiny ${on ? "primary" : ""}`}
                        role="switch"
                        aria-checked={on}
                        aria-label={`${label}通知`}
                        onClick={() => toggleNotify(key)}
                      >
                        {on ? "开" : "关"}
                      </button>
                    </div>
                  );
                })}
                <p className="bot-note">全局节流仍在：每小时最多 3 条、单条 180 字；未读 ≥5 时只放行「需要你决定」的类别。</p>
              </>
            )}
      </div>
    </>
  );

  const cn = coarseNow(now);
  /** 1:1 回合流的一行（日期 / 沉默组 / 回合），供虚拟列表挂载后测量高度 */
  const renderTurnRow = (row: BotStreamRow) => {
              if (row.kind === "day") {
                return (
                  <div className="ds-divider" key={row.key}>
                    <span className="ds-divider-line" aria-hidden />
                    <span className="ds-divider-text">{row.label}</span>
                    <span className="ds-divider-line" aria-hidden />
                  </div>
                );
              }
              if (row.kind === "quiet") {
                const allSilent = row.turns.every((t) => ["silent", "quiet"].includes(t.decision || "silent"));
                const noun = allSilent ? (row.turns.every((t) => t.decision === "quiet") ? "没说什么" : "沉默") : "没开口";
                const label = row.turns.length === 1 ? noun : `${noun} ${row.turns.length} 次`;
                const first = row.turns[0];
                const last = row.turns[row.turns.length - 1];
                const span = row.turns.length === 1 ? botTime(first.createdAt) : `${botTime(first.createdAt)}–${botTime(last.createdAt)}`;
                return (
                  <details className="ds-process ds-quiet" key={row.key}>
                    <summary className="ds-process-head">
                      <ChevronDownIcon size={14} className="ds-process-chev" />
                      <span className="ds-process-label">{label}</span>
                      <span className="ds-sep" aria-hidden />
                      <span className="ds-process-summary mono">{span}</span>
                    </summary>
                    <div className="ds-process-body">
                      {row.turns.map((t) => (
                        <div className="ds-quiet-row" key={t.id}>
                          <span className="ds-row-icon" aria-hidden><DecisionIcon decision={t.decision} /></span>
                          <span className="ds-quiet-main">
                            <b>{DECISION_LABEL[t.decision || "silent"] || t.decision}</b>
                            <span>{t.reason || "—"}</span>
                            {t.decision === "interrupted" && t.reply && <span className="ds-quiet-partial">「{t.reply}」</span>}
                            {t.decision === "quiet" && t.reply && <span className="ds-quiet-partial">「{t.reply}」</span>}
                            {t.decision === "noted" && t.reply && <span className="ds-quiet-partial">{t.from ? `${t.from}：` : ""}「{t.reply}」</span>}
                            <details className="bot-why">
                              <summary>为什么<ChevronDownIcon size={12} className="ds-why-chev" /></summary>
                              <div className="bot-why-body">
                                <div><span>触发源</span><b className="mono">{t.trigger?.kind || "tick"}{t.trigger?.ref ? ` · ${t.trigger.ref}` : ""}</b></div>
                                <div><span>注入记忆</span><b>{t.injected?.length ? t.injected.map((m) => `[${m.layer}] ${m.title}`).join("；") : "没有注入（沉默/被拦不组装上下文）"}</b></div>
                                <div><span>成本</span><b className="mono">{t.cost?.tokens ? `${t.cost.tokens} tokens` : "没调用模型"}</b></div>
                              </div>
                            </details>
                          </span>
                          <span className="ds-tool-time">{botTime(t.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                );
              }

              const turn = row.turn;
              // 说话人：这一轮真正开口的 bot（不是页面级 bot，也不是会话标题）
              const turnBot = botOf(turn.botId) || bot;
              const turnSteps = traceStepsOf(turn, state);
              const turnTrace = turnStatusOf(turnSteps.map((s) => s.status || (s.ok === false ? "failed" : "done")));
              // 回合头 = 人 + 时间 + 状态 + 耗时：不再用「已完成」顶替身份
              const headLabel = turn.decision === "failed" ? t("bot.state.failed", "没回")
                : turnTrace === "failed" ? t("bot.state.traceFailed", "失败")
                  : turnTrace === "stopped" ? t("bot.state.stopped", "已停止")
                    : turnTrace === "denied" ? t("bot.state.denied", "被拒")
                      : turn.decision === "reported" ? t("bot.state.reported", "已汇报")
                        : turn.decision === "asked" ? t("bot.state.asked", "已提问")
                          : turn.decision === "interrupted" ? t("bot.state.interrupted", "已中断")
                            : t("bot.state.done", "已完成");
              const turnDur = formatDuration(turn.cost?.ms);
              const bubble = (
                <>
                  {/* 压缩注记只在压缩边界说一次：之后的每一轮都带 digest，但那是会话状态，不是每轮发生的事 */}
                  {turn.context?.digest && turn.id === firstDigestTurnId && (
                    <div className="ds-digest" role="note" title={t("bot.digest.title", "更早的对话被折成一段背景摘要，不再逐条注入")}>
                      <span className="ds-tag">{t("bot.digest.tag", "已压缩")}</span>
                      <span>{t("bot.digest.text", "更早的对话折成摘要，只作背景")}</span>
                    </div>
                  )}
                  <BotTrace turn={turn} state={state} preview={inlinePreview} previewRoot={previewRootForBot} now={cn} />
                  {turn.decision === "failed" ? (
                    /* 没回也要留痕：原因在转录里（刷新也还在），不用回到屏幕底部找报错卡 */
                    <div className="ds-fail-row" role="alert">
                      <div className="ds-fail-row-head">
                        <span className="ds-fail-tag">{t("bot.state.failed", "没回")}</span>
                        <span className="ds-fail-msg" title={turn.reason || t("bot.fail.empty", "模型没有返回内容")}>{turn.reason || t("bot.fail.empty", "模型没有返回内容")}</span>
                        <span className="ds-spacer" />
                        <button className="ds-action" title={t("bot.act.copyReason", "复制原因")} aria-label={t("bot.act.copyReason", "复制原因")} onClick={() => void window.harness.clipboardWrite(turn.reason || "")}><CopyIcon size={14} /></button>
                      </div>
                      <div className="ds-fail-actions">
                        {turn.input && (
                          <button className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void continueTurn(turn.id)} title="带着中断前的正文与工具记录继续，不重做已完成部分">继续上次</button>
                        )}
                        {turn.input && (
                          <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void retryTurn(turn.id)} title={t("bot.fail.retryTitle", "复用这句话再发一次")}>{t("bot.act.retryShort", "重试")}</button>
                        )}
                        <span className="ds-fail-hint">{t("bot.fail.hint", "草稿已保留；这一轮留在记录里，刷新也还在")}</span>
                      </div>
                    </div>
                  ) : turn.pluginCard ? (
                    <PluginChatCardView
                      card={turn.pluginCard}
                      pluginName={(state?.plugins || []).find((p) => p.id === turn.pluginCard?.pluginId)?.manifest?.name || turn.pluginCard.pluginId || "插件"}
                      pluginSlug={(state?.plugins || []).find((p) => p.id === turn.pluginCard?.pluginId)?.manifest?.slug || ""}
                      pluginIcon={(state?.plugins || []).find((p) => p.id === turn.pluginCard?.pluginId)?.manifest?.icon || ""}
                      installed={Boolean((state?.plugins || []).find((p) => p.id === turn.pluginCard?.pluginId)?.enabled ?? true)}
                      act={act}
                      threadId={turn.threadId || openThreadId}
                      projectId={bot?.projectId || null}
                      root={previewRootForBot}
                    />
                  ) : (
                    <>
                      <div className="ds-assistant-body">
                        <RichText text={turn.reply || ""} fileRoot={previewRootForBot} threadId={turn.threadId || undefined} />
                        <MessageMedia text={turn.reply || ""} root={previewRootForBot} threadId={turn.threadId || undefined} />
                      </div>
                      {turn.decision === "interrupted" && turn.input && (
                        <div className="ds-fail-actions">
                          <button className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void continueTurn(turn.id)} title="带着中断前的正文与工具记录继续，不重做已完成部分">继续上次</button>
                          <span className="ds-fail-hint">从中断前的正文继续，不重复已完成内容</span>
                        </div>
                      )}
                    </>
                  )}
                  <HandsRow
                    turn={turn}
                    state={state}
                    onOpenTodo={(id) => onOpenTodo?.(id)}
                    onOpenRun={() => { setTrajectoryTurn(turn.id); setChatView("trajectory"); }}
                  />
                  {turn.decision === "asked" && (
                    <div className="ds-system-note">你回一句就会成为它的职责（人格卡 → 职责），以后随时能改。</div>
                  )}
                  {turn.proposal && !turn.proposal.dismissed && (bot?.capability === "dispatch" || bot?.capability === "work") && (
                    turn.todoId
                      ? <div className="ds-note-card">已建任务{snapshot.tasks?.find((t) => t.id === turn.todoId)?.key ? ` ${snapshot.tasks.find((t) => t.id === turn.todoId)!.key}` : ""} · 等你在桌面确认后才会起 run</div>
                      : (
                        <div className="ds-note-card">
                          <b>{turn.proposal.title}</b>
                          <p>{turn.proposal.desc.split("\n")[0]}</p>
                          <div className="ds-note-actions">
                            <button className="ds-action-text primary" disabled={Boolean(busy)} onClick={() => void acceptProposal(turn)}>{bot?.capability === "work" ? "开跑" : "起任务"}</button>
                            <button className="ds-action-text" disabled={Boolean(busy)} onClick={() => void dismissProposal(turn)}>先别</button>
                            <span>{bot?.capability === "work" ? "会立即起一次 run（点这个就是授权）" : "只建 todo，不起 run；审批仍在你手里"}</span>
                          </div>
                        </div>
                      )
                  )}
                  {turn.proposal?.dismissed && <div className="ds-system-note">建议已忽略（留在回合记录里）</div>}
                  {turn.routineProposal && !turn.routineProposal.dismissed && (
                    turn.routineId
                      ? <div className="ds-note-card">已建日程「{turn.routineProposal.name || "日程"}」· 到点只开口，不会自己起 Agent</div>
                      : (
                        <div className="ds-note-card">
                          <b>{turn.routineProposal.name}</b>
                          <p>{turn.routineProposal.when}{turn.routineProposal.prompt ? ` · ${turn.routineProposal.prompt}` : ""}</p>
                          <div className="ds-note-actions">
                            <button className="ds-action-text primary" disabled={Boolean(busy)} onClick={() => void acceptRoutine(turn)}>建日程</button>
                            <button className="ds-action-text" disabled={Boolean(busy)} onClick={() => void dismissRoutine(turn)}>先别</button>
                            <span>到点只开口；起任务仍要你确认</span>
                          </div>
                        </div>
                      )
                  )}
                  {turn.routineProposal?.dismissed && <div className="ds-system-note">日程建议已忽略</div>}
                  {turn.decision === "reported" && turn.runId && (state?.artifacts || []).filter((a) => a.runId === turn.runId).length > 0 && (
                    <ChatArtifacts artifacts={(state?.artifacts || []).filter((a) => a.runId === turn.runId).slice(0, 4)} root={previewRootForBot} threadId={turn.threadId || undefined} />
                  )}
                  <div className="ds-actions">
                    <button className="ds-action" title={t("bot.act.copyReply", "复制这条回复")} aria-label={t("bot.act.copyReply", "复制这条回复")} onClick={() => void window.harness.clipboardWrite(turn.reply || "")}><CopyIcon size={14} /></button>
                    {turn.input && (
                      <button className="ds-action" title={t("bot.act.retry", "重试这一轮（复用原话）")} aria-label={t("bot.act.retryAria", "重试这一轮")} disabled={Boolean(busy)} onClick={() => void retryTurn(turn.id)}><RefreshIcon size={14} /></button>
                    )}
                    <button className="ds-action" title={t("bot.act.quote", "引用这条继续问")} aria-label={t("bot.act.quote", "引用这条继续问")} onClick={() => quote(turn.reply || "")}><QuoteIcon size={14} /></button>
                    {/* 一行只留 4 个：轨迹 / 分支 / 评价 / 用量都进菜单 */}
                    <RowMenu title={t("bot.act.more", "更多（轨迹 / 分支 / 评价 / 用量）")}>
                      <button onClick={() => { setTrajectoryTurn(turn.id); setChatView("trajectory"); }}>{t("bot.act.trace", "看这一轮的轨迹")}</button>
                      {openThreadId && <button onClick={() => forkChat(openThreadId)} title={t("bot.act.branchHint", "复制到新会话，换个说法重开")}>{t("bot.act.branch", "复制到新会话")}</button>}
                      {!isGroup && (
                        <>
                          <button onClick={() => void feedbackTurn(turn.id, "up")} title={t("bot.act.up", "赞")}>
                            {turn.feedback === "up" ? t("bot.act.upOn", "已赞 · 再点取消") : t("bot.act.up", "赞")}
                          </button>
                          <button onClick={() => void feedbackTurn(turn.id, "down")} title={t("bot.act.down", "踩")}>
                            {turn.feedback === "down" ? t("bot.act.downOn", "已踩 · 再点取消") : t("bot.act.down", "踩")}
                          </button>
                          <div className="row-menu-info">
                            <div><span>用量</span><em className="mono">{turn.cost?.tokens ? `${turn.cost.tokens} tokens` : "未上报"}{turn.cost?.ms ? ` · ${(turn.cost.ms / 1000).toFixed(1)}s` : ""}</em></div>
                            {turn.cost?.ttftMs ? <div><span>TTFT</span><em className="mono">{turn.cost.ttftMs}ms</em></div> : null}
                            {turn.cost?.model ? <div><span>模型</span><em>{turn.cost.model}</em></div> : null}
                          </div>
                        </>
                      )}
                    </RowMenu>
                    <span className="ds-time">{turnBot?.name || "机器人"} · {timeAgo(turn.createdAt, cn)}</span>
                  </div>
                  <details className="bot-why">
                    <summary>{t("bot.why.long", "为什么说")}<ChevronDownIcon size={12} className="ds-why-chev" /></summary>
                    <div className="bot-why-body">
                      <div><span>状态</span><b>{headLabel}{turnDur ? ` · ${turnDur}` : ""}</b></div>
                      <div><span>{t("bot.why.trigger", "触发源")}</span><b className="mono">{turn.trigger?.kind || "—"}{turn.trigger?.ref ? ` · ${turn.trigger.ref}` : ""}</b></div>
                      <div>
                        <span>{t("bot.why.injected", "注入记忆")}</span>
                        <b>
                          {(turn.injected || []).length
                            ? (turn.injected || []).map((m) => <span className="bot-mem-chip" key={`${m.layer}-${m.id}`}><em>{m.layer}</em>{m.title}</span>)
                            : t("bot.why.none", "这一轮没有注入")}
                        </b>
                      </div>
                      <div><span>{t("bot.why.cost", "成本")}</span><b className="mono">{turn.cost?.tokens ? `${turn.cost.tokens} tokens` : "—"}{turn.cost?.ms ? ` · ${(turn.cost.ms / 1000).toFixed(1)}s` : ""}</b></div>
                      {turn.stopReason && <div><span>{t("bot.why.stop", "停止")}</span><b>{turn.stopReason}</b></div>}
                      {turn.context && (
                        <div>
                          <span>{t("bot.why.context", "上下文")}</span>
                          <b className="mono">
                            {turn.context.chars ?? 0} 字符 · 记忆 {turn.context.memory ?? 0}
                            {turn.context.digest ? " · 含摘要" : ""}
                            {turn.cost?.rounds ? ` · ${turn.cost.rounds} 轮` : ""}
                          </b>
                        </div>
                      )}
                    </div>
                  </details>
                </>
              );

              // 带你那句话的回合：回答 / 被打断 / 没回——后两种以前只画半条，你说的那句会从转录里消失
              if (["replied", "interrupted", "failed"].includes(turn.decision || "") && turn.input) {
                return (
                  <div className={`ds-turn${flashTurn === turn.id ? " chat-flash" : ""}`} role="article" aria-label={`${turnBot?.name || "机器人"} · ${botTime(turn.createdAt)}`} data-turn-id={turn.id} key={row.key}>
                    <ChatMessage
                      message={{ id: `${turn.id}-user`, threadId: turn.threadId || "", todoId: turn.todoId || null, runId: null, role: "user", kind: "text", content: String(turn.input || ""), injected: false, createdAt: turn.createdAt }}
                      agentName=""
                      now={cn}
                      copied={false}
                      onCopy={(m) => void window.harness.clipboardWrite(m.content)}
                      onEdit={(_m, text) => editBotTurn(turn.id, text)}
                      flash={false}
                    />
                    <div className="ds-assistant">
                      {bubble}
                    </div>
                  </div>
                );
              }

              return (
                <div className={`ds-assistant${flashTurn === turn.id ? " chat-flash" : ""}`} role="article" aria-label={`${turnBot?.name || "机器人"} · ${botTime(turn.createdAt)}`} data-turn-id={turn.id} key={row.key}>
                  {bubble}
                </div>
              );
  };

  return (
    <div className="page bot-page">
      <UndoBar action={undo} onDone={() => setUndo(null)} />


      <div className={`bot-grid${chatView === "trajectory" && !isGroup && openThreadId ? " trajectory-open" : ""}${zcodeSide ? " is-zcode-side" : ""}`}>
        <ZCodeSidebarPortal>
        <aside className="bot-side">
          <div className="bot-side-head">
            <div className="bot-side-title">机器人</div>
          </div>
          <div className="bot-search">
            <SearchIcon size={14} className="search-ico" />
            <input
              value={botQuery}
              onChange={(e) => setBotQuery(e.target.value)}
              placeholder="搜索机器人"
              aria-label="搜索机器人"
            />
            {botQuery && (
              <button className="icon-btn" title="清除" aria-label="清除搜索" onClick={() => setBotQuery("")}><XIcon size={11} /></button>
            )}
          </div>
          <div className="bot-list">
            {botMatched.empty && <div className="inline-empty">没有匹配的机器人</div>}
            {botMatched.groups.map((g) => {
              const unreadCount = groupUnreadCount[g.id] || 0;
              const unread = g.id !== botId && unreadCount > 0;
              return (
                <button key={g.id} className={`bot-item ${botId === g.id ? "on" : ""}`} onClick={() => setBotId(g.id)} title="群聊：一句话发给谁由回复模式决定">
                  <span className="bot-avatar group">群</span>
                  <span className="bot-item-main">
                    <b>{g.name}</b>
                    <span>{g.memberIds.length} 个成员 · {g.replyMode.kind === "all" ? "全体回复" : g.replyMode.kind === "bot" ? "固定成员回复" : "@ 谁谁回"}{g.replyMode.pace === "serial" ? " · 依次" : ""}</span>
                  </span>
                  {unread && <span className="bot-dot attention" title={`${unreadCount} 条新消息`} />}
                </button>
              );
            })}
            {botMatched.bots.map((item) => {
              const on = item.id === bot?.id;
              const itemMuted = Boolean(item.mutedUntil && item.mutedUntil > Date.now());
              const dot = item.status !== "active" ? "paused" : itemMuted ? "quiet" : "";
              const count = (snapshot.turns || []).filter((t) => t.botId === item.id && t.decision === "answered").length;
              const attention = attentionOf(item.id);
              return (
                <button key={item.id} className={`bot-item ${on ? "on" : ""}`} onClick={() => setBotId(item.id)}>
                  <span className={`bot-avatar ${item.avatarClass || "a"}`}>{item.avatar || item.name.slice(0, 1)}</span>
                  <span className="bot-item-main">
                    <b>{item.name}</b>
                    <span>{CAP_LABEL[item.capability || "read"]} · {count} 条已说</span>
                  </span>
                  <span className={`bot-dot ${dot} ${attention ? "attention" : ""}`} title={attention ? `${attention} 件待处理` : dot === "paused" ? "已暂停" : dot === "quiet" ? "静音中" : "运行中"} />
                </button>
              );
            })}
          </div>
          <RowMenu
            title="新建：机器人或群聊"
            className="bot-new-menu"
            triggerClassName="bot-new"
            trigger={<><PlusIcon size={13} /> 新建</>}
            align="left"
            openOnHover
          >
            <button onClick={create}>
              <span className="row-menu-title">新建机器人</span>
              <span className="row-menu-hint">人格卡 · 出场策略</span>
            </button>
            <button onClick={() => setGroupDraft({ name: `群聊 ${groups.length + 1}`, ids: members.map((b) => b.id) })}>
              <span className="row-menu-title">新建群聊</span>
              <span className="row-menu-hint">起名字、选成员</span>
            </button>
          </RowMenu>
        </aside>
        </ZCodeSidebarPortal>

        {!isGroup && chatView === "chat" && railTab === "messages" && (
          /* 消息：照搬 ORCA 的会话列表（搜索 + 新会话 + 一条会话一行） */
          <section className="bot-msg-col">
            <BotRailTabs tab={railTab} onTab={setRailTab} />
            <div className="bot-chats">
              <div className="bot-chats-head">
                <span className={`bot-avatar ${bot?.avatarClass || "a"}`}>{bot?.avatar || bot?.name.slice(0, 1)}</span>
                <div className="bot-chats-who">
                  <b>{bot?.name}</b>
                  <span>
                    {chats.length} 个会话
                    {(() => {
                      const id = bot?.id || "";
                      const c: { open?: number; needsYou?: number } = (id && snapshot?.itemCounts?.[id]) || {};
                      const open = Number(c.open) || 0;
                      const needsYou = Number(c.needsYou) || 0;
                      const bits = [];
                      if (open) bits.push(`在办 ${open}`);
                      if (needsYou) bits.push(`待你决定 ${needsYou}`);
                      return bits.length ? ` · ${bits.join(" · ")}` : "";
                    })()}
                    {needs.length ? ` · ${needs.length} 件待处理` : ""}
                    {muted ? " · 静音中" : bot?.status === "active" ? "" : " · 已暂停"}
                  </span>
                </div>
                <span className="spacer" />
                <RowMenu title="机器人操作">
                  <button onClick={() => setRailTab("settings")}>机器人设置</button>
                  {!isGroup && <button disabled={Boolean(busy)} onClick={togglePause}>{bot?.status === "active" ? t("bot.pause", "暂停") : t("bot.resume", "恢复")}</button>}
                  {!isGroup && <button disabled={Boolean(busy)} onClick={() => void (muted ? unmute() : mute())}>{muted ? t("bot.unmute", "取消静音") : t("bot.mute1h", "静音 1h")}</button>}
                  {!isGroup && <button disabled={Boolean(busy)} onClick={() => void tick()}>{t("bot.tick", "跑一次决策")}</button>}
                  <button onClick={() => void run("thread", async () => {
                    const res = (await act("botThread", { botId: bot?.id })) as { threadId?: string } | null;
                    if (res?.threadId) onOpenThread(res.threadId);
                    else notify("没能打开会话");
                  })}>打开默认会话</button>
                  <button onClick={create}>新建机器人</button>
                  <button onClick={() => { setTab("persona"); setRenameFocus((n) => n + 1); }}>重命名</button>
                  <button onClick={migrateThreads}>迁移历史到会话</button>
                  <button onClick={() => void clearTurns("silent")}>清空沉默 / 被拦记录</button>
                  <button className="danger" onClick={async () => { if (await confirmDialog("清空这个机器人的全部回合记录？")) void clearTurns("all"); }}>清空全部回合</button>
                  <button className="danger" onClick={remove}>删除当前机器人</button>
                  {onBackToBots && <button onClick={onBackToBots}>回到机器人配置</button>}
                </RowMenu>
                <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void tick()} title="跑一次决策">{busy === "tick" ? "…" : "决策"}</button>
              </div>
              <div className="bot-chats-tools">
                <input
                  className="bot-chat-search"
                  value={chatQuery}
                  placeholder="搜会话或消息…"
                  onChange={(event) => setChatQuery(event.target.value)}
                  aria-label="搜索会话"
                />
                <button className="btn tiny primary" onClick={newChat} disabled={Boolean(busy)}><PlusIcon size={12} /> {t("bot.newChat", "新会话")}</button>
              </div>
              {!chats.length && (
                <div className="bot-empty">
                  <EmptyState
                    compact
                    mark="◇"
                    title={chatQuery.trim() ? "没有命中" : "还没有会话"}
                    desc={chatQuery.trim() ? "换个词试试。" : "新开话题，或在 Chat 里聊。"}
                  />
                </div>
              )}
              <div className="bot-upnext">
                  <div className="bot-label">工作</div>
                  {needs.length === 0 && !myRoutines.some((r) => r.due) && assigned.rows.length === 0 && pendingMails.length === 0 && lookSuggestions.length === 0 && (
                    <p className="bot-note">没有需要你处理的。任务在任务面板，日程在「自动化」。</p>
                  )}
                  {needs.slice(0, 4).map((n) => (
                    <div className="bot-need" key={n.id}>
                      <span className="tag">{n.kind}</span>
                      <span className="bot-need-main">
                        <b className="ellipsis" title={n.title}>{n.title}</b>
                        {n.hint && <span className="tiny faint">{n.hint}</span>}
                      </span>
                      {n.action === "accept" && n.actionLabel && (
                        <button className="btn tiny" onClick={() => {
                          const t = (snapshot?.turns ?? []).find((x) => x.id === n.turnId);
                          if (t) void acceptProposal(t);
                        }}>{n.actionLabel}</button>
                      )}
                      {n.action === "terminal" && n.actionLabel && (
                        <button className="btn tiny" onClick={() => window.dispatchEvent(new CustomEvent("harness:view", { detail: "terminal" }))}>{n.actionLabel}</button>
                      )}
                    </div>
                  ))}
                  {myRoutines.filter((r) => r.due).map((r) => (
                    <button className="bot-upnext-row" key={r.id} onClick={() => composerRef.current?.focus()} title={r.prompt || r.when}>
                      <span className="tag">到点</span>
                      <b className="ellipsis">{r.name || r.when || "日程"}</b>
                      <span className="tiny faint">{r.prompt ? "看日程" : "等它开口"}</span>
                    </button>
                  ))}
                  {pendingMails.slice(0, 3).map((m) => {
                    const from = (state?.bots ?? []).find((b) => b.id === m.fromBotId)?.name || "同事";
                    return (
                      <div className="bot-mem-row" key={m.id}>
                        <span className="mono">同事</span>
                        <span className="ellipsis">
                          {from} {m.kind === "question" ? "问" : m.kind === "handoff" ? "交接" : "说"}：{m.body}
                          <span className="tiny faint"> · 等它下一轮</span>
                        </span>
                      </div>
                    );
                  })}
                  {lookSuggestions.slice(0, 5).map((sg) => (
                    <div className="bot-need" key={sg.key}>
                      <span className="tag">建议</span>
                      <span className="bot-need-main">
                        <b className="ellipsis" title={sg.title}>{sg.title}</b>
                        <span className="tiny faint ellipsis" title={sg.why || ""}>{sg.why || "只读自查发现"}</span>
                      </span>
                      {sg.link && (
                        <button className="btn tiny" onClick={() => void window.harness.openExternal(sg.link!)} title={sg.link}>链接</button>
                      )}
                      <button
                        className="btn tiny primary"
                        onClick={() => {
                          setDraft(String(sg.ask || sg.title || ""));
                          composerRef.current?.focus();
                          void act("botLookSuggestionSet", { botId: bot?.id, key: sg.key, status: "started" });
                        }}
                        title={sg.ask || sg.title}
                      >
                        Start
                      </button>
                      <button
                        className="btn tiny"
                        onClick={() => void run("look-sg", () => act("botLookSuggestionSet", { botId: bot?.id, key: sg.key, status: "dismissed" }))}
                      >
                        忽略
                      </button>
                    </div>
                  ))}
                  {assigned.rows.slice(0, 3).map((a) => (
                    <button className="bot-upnext-row" key={a.todo.id} onClick={() => onOpenTodo?.(a.todo.id)} title={a.todo.title}>
                      <span className="tag">任务</span>
                      <b className="ellipsis">{a.todo.key} {a.todo.title}</b>
                      <span className="tiny faint">{a.stageLabel}</span>
                    </button>
                  ))}
                </div>
              {bot?.plan?.steps?.length ? (
                <div className="bot-upnext">
                  <div className="bot-label">计划 · {bot.plan.goal || "未命名"}</div>
                  {bot.plan.steps.map((step, index) => (
                    <div className="bot-mem-row" key={`${index}-${step.text}`}>
                      <span className="mono ds-step-mark">{step.status === "done" ? <CheckIcon size={12} /> : step.status === "doing" ? <ChevronRightIcon size={12} /> : step.status === "blocked" ? <XIcon size={12} /> : index + 1}</span>
                      <span className={step.status === "done" ? "faint" : ""}>{step.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="bot-upnext">
                <div className="bot-label">监视任务</div>
                <input
                  className="bot-exec"
                  value={watchQuery}
                  placeholder="搜任务编号 / 标题，选中就监视"
                  aria-label="搜索任务交给它监视"
                  onChange={(event) => setWatchQuery(event.target.value)}
                />
                {watchQuery.trim() && (() => {
                  const q = watchQuery.trim().toLowerCase();
                  const hits = (snapshot.recentTodos || [])
                    .filter((t) => `${t.key} ${t.title}`.toLowerCase().includes(q))
                    .slice(0, 6);
                  if (!hits.length) return <p className="bot-note">没有匹配的任务</p>;
                  return (
                    <div className="row gap6 wrap" style={{ margin: "6px 0" }}>
                      {hits.map((t) => (
                        <button
                          key={t.id}
                          className="btn tiny"
                          onClick={() => { void run("watch", () => act("botWatchTask", { todoId: t.id, botId: bot?.id })); setWatchQuery(""); }}
                        >
                          {t.key} · {t.title.slice(0, 24)}
                        </button>
                      ))}
                    </div>
                  );
                })()}
                {(snapshot.turns || []).filter((t) => t.botId === bot?.id && t.decision === "watching").map((t) => {
                  const todo = (snapshot.recentTodos || []).find((x) => x.id === t.todoId);
                  return (
                    <div className="bot-mem-row" key={t.id}>
                      <span className="mono">{todo?.key || "—"}</span>
                      <span>
                        {todo?.title || t.reply}
                        <button className="bot-link" onClick={() => void run("unwatch", () => act("botUnwatchTask", { todoId: t.todoId, botId: bot?.id }))}>取消监视</button>
                      </span>
                    </div>
                  );
                })}
              </div>
              {(() => {
                const all = (state?.botWorkspaces || []).filter((w) => w.botId === bot?.id);
                const mine = all.filter((w) => w.status !== "released");
                const released = all.filter((w) => w.status === "released");
                // 没有任何工作区时整段不渲染：空标题既占位又没有信息
                if (!mine.length && !released.length) return null;
                return (
                  <div className="bot-upnext">
                    <div className="bot-label">工作区</div>
                    {[
                    ...(mine.length ? mine.map((w) => (
                    <div key={w.id}>
                    {wsGoalEdit?.id === w.id && (
                      <input
                        className="bot-exec"
                        autoFocus
                        value={wsGoalEdit.goal}
                        placeholder="一句话目标（可空）"
                        aria-label={`${w.title} 的目标`}
                        onChange={(e) => setWsGoalEdit({ id: w.id, goal: e.target.value })}
                        onBlur={() => {
                          const next = wsGoalEdit;
                          setWsGoalEdit(null);
                          if (next && next.goal !== (w.goal || "")) void run("ws-goal", () => act("botWorkspaceGoal", { id: w.id, goal: next.goal }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                          if (e.key === "Escape") setWsGoalEdit(null);
                        }}
                      />
                    )}
                    <div className="bot-mem-row" title={`${w.path}${w.branch ? ` · ${w.branch}` : ""}`}>
                      <span className="mono">{w.kind === "project" ? "项目" : w.kind === "terminal" ? "终端" : "树"}</span>
                      <span className="ellipsis">
                        {w.title}{w.goal ? <span className="faint"> · {w.goal}</span> : null}
                        <button
                          className="bot-link"
                          onClick={() => {
                            if (w.terminalId) requestTerminalAdopt({ terminalId: w.terminalId, cwd: w.path, title: w.title });
                            else requestTerminalAt(w.path);
                            window.dispatchEvent(new CustomEvent("harness:view", { detail: "terminal" }));
                          }}
                        >打开终端</button>
                        <button className="bot-link" onClick={() => setWsGoalEdit({ id: w.id, goal: w.goal || "" })}>目标</button>
                        <button className="bot-link" onClick={() => void run("release-ws", () => act("botWorkspaceRelease", { id: w.id }))}>交回</button>
                      </span>
                    </div>
                    </div>
                  )) : []),
                    ...(released.length ? [(
                      <button key="ws-released-toggle" className="bot-upnext-row" onClick={() => setShowReleasedWs((v) => !v)} title="交回的工作区只是折叠，不删除">
                        <span className="tag">交回</span>
                        <b>{showReleasedWs ? "收起已交回" : `已交回 ${released.length}`}</b>
                        <span className="tiny faint">{showReleasedWs ? "" : "看历史"}</span>
                      </button>
                    )] : []),
                    ...(showReleasedWs ? released.map((w) => (
                      <div className="bot-mem-row" key={`rel-${w.id}`} title={w.path}>
                        <span className="mono">交回</span>
                        <span className="ellipsis faint">
                          {w.title}
                          <button
                            className="bot-link"
                            onClick={() => {
                              if (w.terminalId) requestTerminalAdopt({ terminalId: w.terminalId, cwd: w.path, title: w.title });
                              else requestTerminalAt(w.path);
                              window.dispatchEvent(new CustomEvent("harness:view", { detail: "terminal" }));
                            }}
                          >打开终端</button>
                          <button
                            className="bot-link"
                            onClick={() => void run("rehandoff-ws", () => act("botHandOffWorkspace", {
                              botId: bot?.id, projectId: w.projectId, path: w.path, title: w.title,
                              branch: w.branch, kind: w.kind, projectRoot: w.kind === "project", goal: w.goal,
                            }))}
                          >再交给它</button>
                        </span>
                      </div>
                    )) : []),
                  ]}
                  </div>
                );
              })()}
              <ul className="bot-chat-list">
                {chats.map((chat) => (
                  <li key={chat.id}>
                    {renamingChat?.id === chat.id ? (
                      <div className="bot-chat-row on">
                        <input
                          className="bot-chat-search"
                          autoFocus
                          value={renamingChat.title}
                          onChange={(event) => setRenamingChat({ id: chat.id, title: event.target.value })}
                          onBlur={commitChatRename}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") { event.preventDefault(); commitChatRename(); }
                            if (event.key === "Escape") setRenamingChat(null);
                          }}
                          aria-label="会话名"
                        />
                      </div>
                    ) : (
                      <>
                      <div className={`bot-chat-row ${openThreadId === chat.id ? "on" : ""}`}>
                        {workersOf(chat.id).length > 0 ? (
                          <button
                            className="bot-twist"
                            title={expandedChat === chat.id ? "收起执行" : `展开 ${workersOf(chat.id).length} 条执行`}
                            aria-label={expandedChat === chat.id ? "收起执行" : "展开执行"}
                            aria-expanded={expandedChat === chat.id}
                            onClick={() => setExpandedChat((prev) => (prev === chat.id ? null : chat.id))}
                          >
                            <ChevronRightIcon size={14} className={expandedChat === chat.id ? "rot-90" : ""} />
                          </button>
                        ) : <span className="bot-twist" />}
                        <button className="bot-chat-row-main" onClick={() => openChat(chat.id)} title={chat.title}>
                          <b className="ellipsis">{chat.title}</b>
                          <span className="ellipsis">{snippetOf(chat.id) || chat.last || "还没有消息"}</span>
                        </button>
                        {workersOf(chat.id).length > 0 && <span className="tiny faint">{workersOf(chat.id).length} 条执行</span>}
                        <span className="tiny faint mono">{botTime(chat.lastAt || chat.updatedAt)}</span>
                        <RowMenu title="会话操作">
                          <button onClick={() => setRenamingChat({ id: chat.id, title: chat.title })}>重命名</button>
                          <button onClick={() => forkChat(chat.id)}>从这里分支</button>
                          <button onClick={() => void clearChat(chat)}>清空消息</button>
                          <button className="danger" onClick={() => removeChat(chat)}>删除会话</button>
                        </RowMenu>
                      </div>
                      {expandedChat === chat.id && workersOf(chat.id).map((w) => (
                        <button key={`${chat.id}-${w.id}`} className="bot-chat-worker" onClick={() => openWorker(w.id)} title={w.title}>
                          <span className="mono tiny faint">{w.key}</span>
                          <span className="ellipsis">{w.title}</span>
                          <span className="tiny faint">{w.missionState || w.status}</span>
                        </button>
                      ))}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
        <main className="bot-main">
          {chatView === "chat" && railMarks.length > 2 && (
            <nav className="ds-turn-rail" aria-label={t("bot.rail.nav", "回合导航")}>
              {railMarks.map((mark) => (
                <button
                  key={mark.id}
                  className={`ds-turn-mark ${mark.id === activeTurnId ? "on" : ""}${busy && mark.id === railMarks[railMarks.length - 1]?.id ? " running" : ""}`}
                  onClick={() => jumpToTurn(mark.id)}
                  onMouseEnter={(event) => showPeek(mark.id, event.currentTarget)}
                  onFocus={(event) => showPeek(mark.id, event.currentTarget)}
                  onMouseLeave={() => setPeek(null)}
                  onBlur={() => setPeek(null)}
                  title={t("bot.rail.turn", "第 {n} 轮").replace("{n}", String(mark.index))}
                  aria-label={t("bot.rail.jump", "跳到第 {n} 轮").replace("{n}", String(mark.index))}
                  aria-current={mark.id === activeTurnId ? "true" : undefined}
                />
              ))}
            </nav>
          )}
          {chatView === "chat" && peek && (() => {
            const hit = railMarks.find((t) => t.id === peek.id);
            if (!hit) return null;
            return (
              <div className="ds-turn-peek" style={{ top: peek.top }} role="presentation">
                <div className="ds-turn-peek-head">
                  <b>{hit.sender}</b>
                  <span>第 {hit.index} 轮</span>
                  <span className="spacer" />
                  <span className="mono">{botTime(hit.at)}</span>
                </div>
                <p className="ds-turn-peek-text">{hit.text.trim() || "这一轮没有说话"}</p>
              </div>
            );
          })()}
          {!isGroup && !openThreadId && (
            <div className="bot-chat-tabs">
              <button className={chatView === "chat" ? "on" : ""} onClick={() => setChatView("chat")}>{t("bot.chat", "对话")}</button>
              <button className={chatView === "trajectory" ? "on" : ""} onClick={() => setChatView("trajectory")}>{t("bot.trajectory", "轨迹")}</button>
              <button className="icon-btn" title={t("bot.search.open", "在对话里查找（⌘F）")} aria-label={t("bot.search.label", "在对话里查找")} aria-expanded={botSearchOpen} onClick={() => setBotSearchOpen(true)}><SearchIcon size={14} /></button>
            </div>
          )}
          {(isGroup || openThreadId) ? (
          <>
          {isGroup && (
            <div className="bot-chat-bar">
              <b className="ellipsis">{groups.find((g) => g.id === botId)?.name || "群聊"}</b>
              <span className="tiny faint">{t("bot.group.members", "{n} 个成员").replace("{n}", String(members.length))}</span>
              <span className="spacer" />
            </div>
          )}
          {!isGroup && openThreadId && (() => { const threadTitle = chats.find((c) => c.id === openThreadId)?.title || "会话"; return (
            <div className="bot-chat-bar">
              <button className="btn tiny" onClick={() => setOpenThreadId(null)} title="返回会话列表" aria-label="返回会话列表">
                <ChevronLeftIcon size={14} />
              </button>
              <span className={`bot-avatar ${bot?.avatarClass || "a"}`} aria-hidden="true">{bot?.avatar || (bot?.name || "机").slice(0, 1)}</span>
              <b className="ellipsis">{bot?.name || "机器人"}</b>
              {/* 会话名默认就是机器人名：相同就不再重复一遍（标题栏里出现两次同名很怪） */}
              {threadTitle && threadTitle !== (bot?.name || "机器人") && (
                <>
                  <span className="bot-chat-bar-sep" aria-hidden="true">·</span>
                  <span className="bot-chat-bar-thread ellipsis" title="会话名">{threadTitle}</span>
                </>
              )}
              <span className="spacer" />
              <button className="btn tiny" onClick={newChat} disabled={Boolean(busy)}><PlusIcon size={12} /> {t("bot.newChat", "新会话")}</button>
              <RowMenu title="会话操作">
                <button onClick={() => { const c = chats.find((x) => x.id === openThreadId); setRenamingChat({ id: openThreadId, title: c?.title || "会话" }); setOpenThreadId(null); }}>重命名</button>
                <button onClick={() => forkChat(openThreadId)}>从这里分支</button>
                <button onClick={() => { const c = chats.find((x) => x.id === openThreadId); if (c) void clearChat(c); }}>清空消息</button>
                <button className="danger" onClick={() => { const c = chats.find((x) => x.id === openThreadId); if (c) removeChat(c); }}>删除会话</button>
              </RowMenu>
            </div>
          )})()}
          <div className="bot-chat-tabs">
            <button className={chatView === "chat" ? "on" : ""} onClick={() => setChatView("chat")}>{t("bot.chat", "对话")}</button>
            <button className={chatView === "trajectory" ? "on" : ""} onClick={() => setChatView("trajectory")}>{t("bot.trajectory", "轨迹")}</button>
            <button className="icon-btn" title={t("bot.search.open", "在对话里查找（⌘F）")} aria-label={t("bot.search.label", "在对话里查找")} aria-expanded={botSearchOpen} onClick={() => setBotSearchOpen(true)}><SearchIcon size={14} /></button>
          </div>
          {botSearchOpen && chatView === "chat" && (
            <div className="chat-search" role="search">
              <input
                autoFocus
                className="chat-search-input"
                value={botSearchQ}
                placeholder={t("bot.search.placeholder", "在对话里查找…")}
                aria-label={t("bot.search.label", "在对话里查找")}
                onChange={(e) => setBotSearchQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setBotSearchOpen(false); }
                  if (e.key === "Enter" && botSearchHits[0]) { e.preventDefault(); jumpToTurnFlash(botSearchHits[0].id); }
                }}
              />
              <span className="chat-search-count">{botSearchQ.trim() ? `${botSearchHits.length} 条` : ""}</span>
              {botSearchHits.length > 0 && (
                <div className="chat-search-hits">
                  {botSearchHits.map((hit) => (
                    <button key={hit.id} className="chat-search-hit" onClick={() => jumpToTurnFlash(hit.id)}>
                      <span className="ds-tag">{hit.label}</span>
                      <span className="ellipsis">{hit.text}</span>
                    </button>
                  ))}
                </div>
              )}
              <button className="icon-btn" title={t("bot.search.close", "关闭查找")} aria-label={t("bot.search.close", "关闭查找")} onClick={() => { setBotSearchOpen(false); setBotSearchQ(""); }}><XIcon size={14} /></button>
            </div>
          )}
          {chatView === "trajectory" ? (
            <TrajectoryView records={trajectoryRecords(turns, state)} focusTurnId={trajectoryTurn} onJump={(id) => { setChatView("chat"); setTimeout(() => jumpToTurn(id), 30); }} />
          ) : (
          <>
          <div
            className="bot-stream"
            ref={streamRef}
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label={isGroup ? "群聊记录" : "对话记录"}
            tabIndex={-1}
            onScroll={(event) => {
              const el = event.currentTarget;
              const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
              // 程序化贴底 / 虚拟测高 / 切会话恢复出来的 scroll 不改用户意图
              if (performance.now() >= programmaticUntilRef.current) stickRef.current = gap <= FOLLOW_PX;
              if (stickRef.current && pendingCountRef.current) setPending(0);
              syncActiveTurn();
              const now = Date.now();
              if (now - lastScrollSaveRef.current > 500) { lastScrollSaveRef.current = now; saveScroll(); }
            }}
            onWheel={(event) => { if (event.deltaY < 0) stickRef.current = false; }}
            onTouchStart={() => { stickRef.current = false; }}
            onKeyDown={(event) => {
              // 键盘上翻也算读者意图：PgUp / ↑ / Home 立刻退出跟随
              if (["PageUp", "ArrowUp", "Home"].includes(event.key)) stickRef.current = false;
              if (matchShortcut(event, "chat.find")) { event.preventDefault(); if (!isGroup) setBotSearchOpen(true); }
            }}
          >
            {!isGroup && !turns.length && (
              <div className="bot-empty">
                <EmptyState
                  compact
                  mark="◇"
                  title={openThreadId && openThreadId !== defaultThreadId ? "这个话题还没开始" : "还没有回合"}
                  desc={openThreadId && openThreadId !== defaultThreadId
                    ? "在下面说一句：它只把这段对话记在这个话题里，默认会话仍然干净。"
                    : "点右上「跑一次决策」：有值得说的事件才会开口，没有就记一条沉默。"}
                />
              </div>
            )}
            {isGroup && !groupMessages.length && !pendingOwner && (
              <div className="bot-empty">
                <EmptyState
                  compact
                  mark="◇"
                  title="群里还没人说话"
                  desc="试一句：@名字 只叫那个人，@everyone 叫全体。"
                />
              </div>
            )}
            {isGroup && groupMessages.length > 0 && (
              <div className="bot-vlist" style={{ height: `${botVirtualizer.getTotalSize()}px` }}>
                {botVirtualizer.getVirtualItems().map((vrow) => {
                  const m = groupMessages[vrow.index];
                  if (!m) return null;
                  return (
                    <div key={m.id} data-index={vrow.index} ref={botVirtualizer.measureElement} className="bot-vitem" style={{ transform: `translateY(${vrow.start}px)` }}>
                      <GroupMessageRow
                        m={m}
                        senderName={botOf(m.botId ?? undefined)?.name}
                        avatar={botOf(m.botId ?? undefined)?.avatar}
                        avatarClass={botOf(m.botId ?? undefined)?.avatarClass}
                        state={state}
                        previewRoot={previewRootForBot}
                        onQuote={quote}
                        flash={flashTurn === m.id}
                      />
                    </div>
                  );
                })}
              </div>
            )}
            {/* 群聊：自己刚发的那句 + 每个正在回的成员一块（逐字长出来） */}
            {pendingCount > 0 && !stickRef.current && (
              <button className="ds-new-msg" onClick={() => { stickRef.current = true; setPending(0); pinBotBottom(); }}>
                {pendingCount} 条新消息 ↓
              </button>
            )}
            {isGroup && awaitingOwnerEcho && (
              <div className="ds-user ds-pending">
                <div className="ds-bubble">{pendingOwner?.text}</div>
                <div className="ds-actions ds-actions-user"><span className="ds-time">{t("bot.sending", "发送中…")}</span></div>
              </div>
            )}
            {isGroup && groupStream.map((s) => (
              <div className="ds-assistant ds-streaming" key={`gs-${s.botId}`} aria-live="polite">
                <div className="ds-bot-attr">
                  <span className={`bot-avatar ${botOf(s.botId)?.avatarClass || "a"}`} aria-hidden="true">
                    {botOf(s.botId)?.avatar || (s.name || botOf(s.botId)?.name || "机").slice(0, 1)}
                  </span>
                  <b>{s.name || botOf(s.botId)?.name || "机器人"}</b>
                  <span className="ds-tag">{t("bot.state.replyYou", "回你")}</span>
                  <button className="ds-action-text" title={`只叫停 ${s.name || "这个成员"}，其他人继续`} onClick={() => void stopMember(s.botId)}>停止</button>
                </div>
                <div className="ds-assistant-body">{s.text || "\u00a0"}<span className="ds-caret" /></div>
              </div>
            ))}
            {/* 群聊：还没吐字但已经在想的成员；每人一行，不再用「等成员回…」一个大空窗 */}
            {isGroup && Object.entries(groupPhases)
              .filter(([botId]) => !groupStream.some((s) => s.botId === botId))
              .map(([botId, p]) => (
                <div className="ds-typing" key={`gp-${botId}`} aria-live="polite">
                  <span className="ds-caret" />
                  <span>{p.name || botOf(botId)?.name || "成员"} · {p.phase === "tool" ? toolLabel(p.tool, toolMeta[p.tool || ""]) : t("bot.state.thinking", "正在想…")}</span>
                </div>
              ))}
            {isGroup && busy === "group" && !groupStream.length && !groupPhaseCount && (
              <div className="ds-typing" aria-live="polite">
                <span className="ds-caret" />
                <span>{t("bot.group.waiting", "等成员回…")}</span>
              </div>
            )}
            {!isGroup && rows.length > 0 && (
              <div className="bot-vlist" style={{ height: `${botVirtualizer.getTotalSize()}px` }}>
                {botVirtualizer.getVirtualItems().map((vrow) => {
                  const row = rows[vrow.index];
                  if (!row) return null;
                  return (
                    <div key={row.key} data-index={vrow.index} ref={botVirtualizer.measureElement} className="bot-vitem" style={{ transform: `translateY(${vrow.start}px)` }}>
                      {renderTurnRow(row)}
                    </div>
                  );
                })}
              </div>
            )}
            {!isGroup && awaitingUserEcho && (
              <div className="ds-user ds-pending">
                <div className="ds-bubble">{pendingUser?.text}</div>
                <div className="ds-actions ds-actions-user"><span className="ds-time">{t("bot.sending", "发送中…")}</span></div>
              </div>
            )}
            {!isGroup && streaming && (botOf(streaming.botId) || bot) && (
              <div className="ds-assistant ds-streaming" aria-live="polite">
                <div className="ds-bot-attr">
                  <span className={`bot-avatar ${(botOf(streaming.botId) || bot)?.avatarClass || "a"}`} aria-hidden="true">
                    {(botOf(streaming.botId) || bot)?.avatar || ((botOf(streaming.botId) || bot)?.name || "机").slice(0, 1)}
                  </span>
                  <b>{(botOf(streaming.botId) || bot)?.name}</b>
                  <span className="ds-tag">{t("bot.state.replyYou", "回你")}</span>
                  <Elapsed since={streaming.at} />
                  <button className="ds-action-text" onClick={() => void act("botCancel", { botId: streaming.botId })}>停止</button>
                </div>
                {/* 推理模型的思考流：正文没出来之前直接摊开（这就是「它在想什么」），
                    正文开始后收成一行「思考 · N 字」，点开还能看 */}
                {streaming.thought ? <LiveThought text={streaming.thought} live={!streaming.text} /> : null}
                <div className="ds-assistant-body">
                  {streaming.text
                    ? <>{streaming.text}<span className="ds-caret" /></>
                    : <span className="ds-thinking">{streaming.phase === "tool" ? toolLabel(streaming.tool, toolMeta[streaming.tool || ""]) : t("bot.state.thinking", "正在想…")}</span>}
                </div>
              </div>
            )}
            {/* 失败卡就在这次对话的位置：原因 + 重试（重试复用同一句，草稿不动） */}
            {/* 临时报错卡：主进程已把这一轮落成 failed 时不再重复画一遍（转录里那条自己带原因） */}
            {error && !turns.some((t) => t.decision === "failed" && (!failRetry?.text || String(t.input || "").startsWith(failRetry.text.slice(0, 40)))) && (
              <div className="ds-fail" role="alert">
                <div className="ds-fail-head">
                  <span className="ds-fail-tag">没回</span>
                  <span className="ds-fail-msg" title={error}>{error}</span>
                  <span className="ds-spacer" />
                  <button
                    className="icon-btn"
                    title="复制原因"
                    aria-label="复制原因"
                    onClick={() => void window.harness.clipboardWrite(error)}
                  ><CopyIcon size={14} /></button>
                  <button
                    className="icon-btn"
                    title="收起这条报错"
                    aria-label="收起这条报错"
                    onClick={() => { setError(""); setFailRetry(null); }}
                  ><XIcon size={14} /></button>
                </div>
                <div className="ds-fail-actions">
                  {!isGroup && (
                    <button className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void retryFail()} title="复用同一句再发一次">
                      重试
                    </button>
                  )}
                  <span className="ds-fail-hint">{isGroup ? "群里这轮没回成；换个说法或稍后再试" : "草稿已保留；重试不会重复你发过的内容"}</span>
                </div>
              </div>
            )}
          </div>

          {(() => {
            // 群聊的提问来自群成员：话题里挂着的都算；1:1 仍按 bot 过滤
            const asks = isGroup
              ? (snapshot.groupAsks || [])
                  .filter((a) => a.groupId === group?.id && (a.threadId || "") === (groupThreadId || ""))
                  .map((a) => ({ key: a.messageId, from: a.botName, text: a.text, dismiss: () => act("botGroupAskDismiss", { messageId: a.messageId }) }))
              : (snapshot.asks || [])
                  .filter((a) => a.botId === bot?.id)
                  .map((a) => ({ key: a.turnId, from: "", text: a.text, dismiss: () => act("botAskDismiss", { turnId: a.turnId }) }));
            if (!asks.length) return null;
            return (
              <div className="bot-ask">
                {asks.slice(0, 2).map((a) => (
                  <div className="bot-ask-row" key={a.key}>
                    <span className="bot-ask-mark" aria-hidden="true"><QuestionIcon size={13} /></span>
                    <span className="bot-ask-text">{a.from ? <b>{a.from}：</b> : null}{a.text}</span>
                    <button className="btn tiny" onClick={() => composerRef.current?.focus()}>回答</button>
                    <button
                      className="btn tiny"
                      onClick={() => void run("ask", async () => { await a.dismiss(); notify("已划掉这张卡片"); })}
                    >
                      先不管
                    </button>
                  </div>
                ))}
                {asks.length > 2 && <span className="bot-ask-hint">还有 {asks.length - 2} 个问题挂着</span>}
                <span className="bot-ask-hint">直接回一句就算答了；卡片不挡聊天，挂着也能继续说别的。</span>
              </div>
            );
          })()}

          {isGroup && (
            <div className="im-target">
              <span className="im-target-k">{t("bot.group.who", "谁回")}</span>
              <div className="seg">
                <button className={replyMode.kind === "mentions" ? "on" : ""} onClick={() => setReplyMode({ kind: "mentions" })} title="只有被 @ 到的成员回复；没 @ 就没人回，只记你的话">{t("bot.group.mentions", "@ 谁谁回")}</button>
                <button className={replyMode.kind === "all" ? "on" : ""} onClick={() => setReplyMode({ kind: "all" })} title="每个成员都回一句">{t("bot.group.all", "全体")}</button>
                <button className={replyMode.kind === "bot" ? "on" : ""} onClick={() => setReplyMode({ kind: "bot" })} title="固定由一个成员回复">{t("bot.group.fixed", "固定")}</button>
              </div>
              {replyMode.kind === "bot" && (
                <select className="dispatch-agent" value={replyMode.botId} onChange={(e) => setReplyMode({ kind: "bot", botId: e.target.value })}>
                  {groupMembers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              )}
            </div>
          )}
          {attachments.length > 0 && (
            <div className="bot-attach-row">
              {attachments.map((a) => (
                <span className="bot-attach" key={a.path} title={a.path}>
                  <span className="ellipsis">{a.name}</span>
                  <button
                    className="bot-attach-x"
                    title="移除附件"
                    aria-label={`移除附件 ${a.name}`}
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.path !== a.path))}
                  >
                    <XIcon size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {/* 上下文账：上一轮塞进 system 的量 + 记忆用了预算的几成；到 80% 用琥珀文字提醒（不做进度条）。
              不给模型窗口的假百分比：窗口未知就不编；点它去轨迹看这一轮的上下文构成。 */}
          {!isGroup && lastContext && (lastContext.chars || 0) > 0 && (
            <button
              className={`ds-context${(lastContext.memoryUsedPct || 0) >= 80 ? " warn" : ""}`}
              title={[
                "上一次开口时塞进 system 的量（估算）",
                lastContext.memoryLines?.budget ? `记忆预算 ${fmtChars(lastContext.memory)}/${fmtChars(lastContext.memoryLines.budget)} 字符` : "",
                lastContext.memoryLines ? `记忆 ${lastContext.memoryLines.loaded || 0}/${lastContext.memoryLines.total || 0} 行` : "",
                lastContext.digest ? "更早的对话已压缩成摘要（只作背景）" : "",
                "点开轨迹看这一轮的上下文构成",
              ].filter(Boolean).join(" · ")}
              onClick={() => setChatView("trajectory")}
            >
              <span>{t("bot.ctx.context", "上下文")} {fmtChars(lastContext.chars)} 字符</span>
              <span>{t("bot.ctx.memory", "记忆")} {Math.round(lastContext.memoryUsedPct || 0)}%{lastContext.memoryLines?.budget ? ` · ${fmtChars(lastContext.memory)}/${fmtChars(lastContext.memoryLines.budget)}` : ""}</span>
              {typeof lastContext.history === "number" && <span>{t("bot.ctx.history", "历史")} {lastContext.history} 条</span>}
              {lastContext.digest && <span>{t("bot.digest.tag", "已压缩")}</span>}
            </button>
          )}
          <div className="ds-composer">
            {!isGroup && /^\/[a-zA-Z0-9_.:-]*$/.test(draft) && (() => {
              const q = draft.slice(1).toLowerCase();
              const items = (state?.pluginCommands || []).filter((c) => {
                const name = String(c.route || c.id).toLowerCase();
                return !q || name.includes(q) || String(c.title || c.description || "").toLowerCase().includes(q);
              }).slice(0, 8);
              if (!items.length) return null;
              return (
                <div className="im-mention-pop" role="listbox" aria-label="插件命令">
                  <div className="im-mention-pop-head"><span className="mono">{draft}</span><span className="faint">插件命令</span></div>
                  <div className="im-mention-pop-list">
                    {items.map((c) => (
                      <button key={`${c.pluginId}:${c.route || c.id}`} type="button" className="im-mention" onMouseDown={(e) => e.preventDefault()} onClick={() => { setDraft(`/${c.route || c.id} `); composerRef.current?.focus(); }}>
                        <span className="mono">/{c.route || c.id}</span>
                        <span className="tiny faint ellipsis">{c.title || c.description || ""}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}
            {/* @ 选择器：浮在 composer 上方，不占转录高度；命中项不截断，靠弹层自己滚 */}
            {mentionAt && (
              <div className="im-mention-pop" id="im-mention-list" role="listbox" aria-label="选择群成员">
                <div className="im-mention-pop-head">
                  <span className="mono ellipsis">{mentionAt.query ? `@${mentionAt.query}` : isGroup ? t("bot.mention.pick", "@ 选人") : t("bot.mention.pickBot", "@ 选机器人")}</span>
                  <span className="faint">{mentionTotal} {isGroup ? t("bot.mention.people", "人") : t("bot.mention.bots", "个")}</span>
                </div>
                <div className="im-mention-pop-list">
                  {mentionHits.map((m, i) => (
                    <button
                      key={m.id}
                      id={`im-mention-${m.id}`}
                      role="option"
                      aria-selected={i === mentionActive}
                      className={`im-mention${i === mentionActive ? " on" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setMentionPick(i)}
                      onClick={() => insertMention(m.name)}
                      title={`${m.name}${m.persona?.mission ? ` · ${m.persona.mission}` : ""}`}
                    >
                      <span className={`bot-avatar ${m.avatarClass || "a"}`}>{m.avatar || m.name.slice(0, 1)}</span>
                      <b>{String(m.name).split("·")[0].trim()}</b>
                      <span className="tiny faint ellipsis">
                        {m.persona?.mission || "还没写职责"}
                        {m.status !== "active" ? " · 已暂停" : m.mutedUntil && m.mutedUntil > Date.now() ? " · 静音中" : ""}
                      </span>
                    </button>
                  ))}
                  {isGroup && (
                    <button
                      id="im-mention-everyone"
                      role="option"
                      aria-selected={mentionActive === mentionTotal}
                      className={`im-mention${mentionActive === mentionTotal ? " on" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setMentionPick(mentionTotal)}
                      onClick={() => insertMention(null)}
                    >
                      <span className="bot-avatar group">@</span><b>everyone</b><span className="tiny faint">{t("bot.mention.everyone", "全体成员")}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
            <textarea
              className="ds-composer-input"
              ref={composerRef}
              aria-label={isGroup ? "在群里说一句" : "说点什么"}
              aria-autocomplete="list"
              aria-expanded={Boolean(mentionAt)}
              aria-controls={mentionAt ? "im-mention-list" : undefined}
              aria-activedescendant={mentionAt
                ? (isGroup && mentionActive >= mentionTotal ? "im-mention-everyone" : mentionHits[mentionActive] ? `im-mention-${mentionHits[mentionActive].id}` : undefined)
                : undefined}
              value={draft}
              rows={1}
              placeholder={isGroup
                ? t("bot.ph.group", "在群里说一句；@名字 指定谁回，@everyone 全体")
                : bot?.persona?.mission
                  ? t("bot.ph.say", "跟 {bot} 说点什么 · ＋ 带文本文件").replace("{bot}", bot?.name || "bot")
                  : t("bot.ph.first", "告诉 {bot}：你负责…（第一句话会成为职责）").replace("{bot}", bot?.name || "bot")}
              onChange={(event) => {
                history.reset();
                setDraft(event.target.value);
                syncMention(event.target.value, event.target.selectionStart ?? event.target.value.length);
                const el = event.currentTarget;
                el.style.height = "auto";
                el.style.height = `${Math.min(120, el.scrollHeight)}px`;
              }}
              onSelect={(event) => syncMention(event.currentTarget.value, event.currentTarget.selectionStart ?? 0)}
              onBlur={() => { setMentionAt(null); mentionMutedRef.current = -1; }}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(event) => {
                // 中文输入法：候选态的回车只上屏（Chromium 会同时给 keyCode 229 与 isComposing）
                if (composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                // @ 选择器打开时：↑↓ 选、Enter / Tab 插入、Esc 关掉；回车不能直接把半截 @ 发出去
                if (mentionAt) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const dir = event.key === "ArrowDown" ? 1 : -1;
                    setMentionPick((mentionActive + dir + mentionTotal + 1) % (mentionTotal + 1));
                    return;
                  }
                  if (event.key === "Enter" || event.key === "Tab") {
                    event.preventDefault();
                    insertMention(isGroup && mentionActive >= mentionTotal ? null : mentionHits[mentionActive]?.name ?? null);
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    mentionMutedRef.current = mentionAt.at;
                    setMentionAt(null);
                    return;
                  }
                }
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  if (history.recall(event.key === "ArrowUp" ? -1 : 1, event)) return;
                }
                if (event.key !== "Enter" || event.shiftKey) return;
                const mod = event.metaKey || event.ctrlKey;
                const enterToSend = state?.settings?.enterToSend ?? true;
                if (!enterToSend && !mod) return;
                event.preventDefault();
                void send();
              }}
            />
            <div className="ds-composer-bar">
              <div className="ds-composer-tools">
                <button className="ds-add" onClick={() => void pickAttachments()} disabled={attachments.length >= 3} title={attachments.length ? t("bot.attach.more", "再添加（已 {n}/3）").replace("{n}", String(attachments.length)) : t("bot.attach.add", "文本附件（≤3 个）或 PDF / Office / 图片 → 导入知识库")} aria-label={t("bot.attach", "附件")}><PlusIcon size={14} /></button>
              </div>
              <div className="ds-composer-trailing">
                {!isGroup && (
                  <button
                    className="ds-model"
                    title={t("bot.model.title", "这个机器人的模型与思考档（思考档在设置 → 身份里改）")}
                    aria-label="选择模型"
                    aria-haspopup="menu"
                    aria-expanded={Boolean(modelMenu)}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setModelMenu((open) => (open ? null : { x: Math.max(8, r.right - 240), y: r.top - 10 }));
                    }}
                  >
                    {currentModelName}
                    {effortBadge && <span className="ds-effort">{effortBadge}</span>}
                    <ChevronDownIcon size={11} />
                  </button>
                )}
                {streaming || groupStream.length || (isGroup && busy === "group")
                  ? <button className="ds-action-text" onClick={() => void cancel()}>{t("bot.stop", "停止")}</button>
                  : <button className="ds-send" disabled={!draft.trim() && !attachments.length} onClick={() => void send()} title={t("bot.send", "发送")} aria-label={t("bot.send", "发送")}><SendIcon size={16} /></button>}
              </div>
            </div>
          </div>

          {modelMenu && createPortal(
            <div
              className="ds-model-pop"
              style={{ left: modelMenu.x, top: modelMenu.y }}
              role="menu"
              aria-label="选择模型"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {modelCatalog.length === 0 && <button className="ds-model-item" disabled>没有可用模型</button>}
              {modelCatalog.map((m) => (
                <button
                  key={m.id}
                  className={`ds-model-item ${String(bot?.model || "") === m.id ? "on" : ""}`}
                  role="menuitemradio"
                  aria-checked={String(bot?.model || "") === m.id}
                  onClick={() => { setModelMenu(null); void savePatch({ model: m.id }); }}
                >
                  <b>{m.name}</b>
                  {m.hint && <span>{m.hint}</span>}
                </button>
              ))}
              <button
                className={`ds-model-item ${!bot?.model ? "on" : ""}`}
                role="menuitemradio"
                aria-checked={!bot?.model}
                onClick={() => { setModelMenu(null); void savePatch({ model: "" }); }}
              >
                <b>默认模型</b><span>跟随全局设置（当前 {state?.settings?.model || "deepseek-v4-flash"}）</span>
              </button>
            </div>,
            document.body,
          )}

          </>
          )}
            </>
          ) : chatView === "trajectory" ? (
            <TrajectoryView records={[]} onJump={() => {}} />
          ) : (
            <div className="bot-chat-choose"><span>从右侧选一条消息开始</span></div>
          )}
        </main>

        {isGroup && group && (
        <aside className="bot-aside">
          <div className="bot-aside-body">
            <div className="bot-label">{t("bot.groupName", "群名")}</div>
            <input
              className="bot-exec"
              value={groupNameDraft}
              aria-label="群名"
              onChange={(e) => setGroupNameDraft(e.target.value)}
              onBlur={() => void renameGroup()}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void renameGroup(); } }}
            />
            <div className="bot-label" style={{ marginTop: 10 }}>群共识</div>
            <input
              className="bot-exec"
              value={groupMemoDraft}
              aria-label="群共识"
              placeholder="目标 / 约束 / 已定结论；所有成员都会看到"
              onChange={(e) => setGroupMemoDraft(e.target.value)}
              onBlur={() => {
                if (!group || groupMemoDraft === (group.memo || "")) return;
                void run("memo", () => act("botGroupSave", { id: group.id, memo: groupMemoDraft }));
              }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
            />
            <div className="bot-label" style={{ marginTop: 10 }}>话题</div>
            <button className={`bot-upnext-row ${groupThreadId === "" ? "on" : ""}`} onClick={() => setGroupThreadId("")} title="默认话题：这个群最早的一串消息">
              <span className="tag">默认</span>
              <b className="ellipsis">主话题</b>
              <span className="tiny faint">{groupThreadId === "" ? "当前" : (groupNews[`${group.id}:main`]?.count ? `${groupNews[`${group.id}:main`].count} 新` : "")}</span>
            </button>
            {groupThreads.map((th) => (
              threadRenaming?.id === th.id ? (
                <input
                  key={th.id}
                  className="bot-exec"
                  autoFocus
                  value={threadRenaming.title}
                  aria-label="话题名"
                  onChange={(e) => setThreadRenaming({ id: th.id, title: e.target.value })}
                  onBlur={() => void renameGroupThread()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); void renameGroupThread(); }
                    if (e.key === "Escape") setThreadRenaming(null);
                  }}
                />
              ) : (
                <div className="bot-upnext-row" key={th.id}>
                  <button className="bot-chat-row-main" onClick={() => setGroupThreadId(th.id)} title={th.title}>
                    <b className="ellipsis">{th.title}</b>
                  </button>
                  <span className="tiny faint">{groupThreadId === th.id ? "当前" : (groupNews[`${group.id}:${th.id}`]?.count ? `${groupNews[`${group.id}:${th.id}`].count} 新` : "")}</span>
                  <RowMenu title="话题操作">
                    <button onClick={() => setThreadRenaming({ id: th.id, title: th.title })}>重命名</button>
                    <button className="danger" onClick={() => void removeGroupThread(th)}>删除话题</button>
                  </RowMenu>
                </div>
              )
            ))}
            <button className="btn tiny" style={{ marginTop: 6 }} disabled={Boolean(busy)} onClick={() => void newGroupThread()}><PlusIcon size={12} /> 新话题</button>
            <div className="bot-label" style={{ marginTop: 10 }}>{t("bot.groupMembers", "群成员")} <em>{groupMembers.length}</em></div>
            {groupMembers.map((m) => (
              <div className="bot-group-member" key={m.id}>
                <span className={`bot-avatar ${m.avatarClass || "a"}`}>{m.avatar || m.name.slice(0, 1)}</span>
                <span className="bot-item-main">
                  <b>{m.name}</b>
                  <span>{m.persona?.mission || "还没写职责"}</span>
                </span>
                <span className="row gap4">
                  <button className="link tiny" onClick={() => setReplyMode({ kind: "bot", botId: m.id })}>只它回</button>
                  <button className="link tiny" disabled={groupMembers.length <= 1} onClick={() => void toggleGroupMember(m.id)}>移出</button>
                </span>
              </div>
            ))}
            {members.some((m) => !group.memberIds.includes(m.id)) && (
              <>
                <div className="bot-label" style={{ marginTop: 10 }}>{t("bot.groupAdd", "加成员")}</div>
                {members.filter((m) => !group.memberIds.includes(m.id)).map((m) => (
                  <div className="bot-group-member" key={m.id}>
                    <span className={`bot-avatar ${m.avatarClass || "a"}`}>{m.avatar || m.name.slice(0, 1)}</span>
                    <span className="bot-item-main"><b>{m.name}</b><span>{m.persona?.mission || "还没写职责"}</span></span>
                    <button className="link tiny" onClick={() => void toggleGroupMember(m.id)}>加入</button>
                  </div>
                ))}
              </>
            )}
            <div className="bot-label" style={{ marginTop: 10 }}>回复节奏</div>
            <div className="row gap4">
              <button className={`btn tiny ${replyMode.pace !== "serial" ? "primary" : ""}`} onClick={() => setGroupPace("parallel")} title="成员并行回复，快；同轮互相看不见">并行</button>
              <button className={`btn tiny ${replyMode.pace === "serial" ? "primary" : ""}`} onClick={() => setGroupPace("serial")} title="依次回复，后说的能看到前面刚说的，慢一些">依次</button>
            </div>
            <p className="bot-note">群聊里能看到上一轮和本轮其他人已经说的；会话与记忆仍各自独立。成员回复里 @ 到别人会唤醒对方（只跟一跳）。</p>
            <div className="row gap8" style={{ marginTop: 8 }}>
              <button
                className="btn tiny"
                disabled={Boolean(busy)}
                onClick={() => void run("groupHome", async () => {
                  const res = (await act("botGroupHomeOpen", { id: group.id })) as { ok?: boolean; path?: string; error?: string } | null;
                  notify(res?.ok ? `已打开群主目录：${res.path}` : (res?.error || "打不开群主目录"));
                })}
              >主目录</button>
              <button className="btn tiny danger" onClick={() => void deleteGroup()}>{t("bot.groupDelete", "删除群聊")}</button>
            </div>
          </div>
        </aside>
        )}
        {!isGroup && chatView === "chat" && railTab === "items" && (
          <aside className="bot-aside">
            <BotRailTabs tab={railTab} onTab={setRailTab} />
            {bot?.id && (
              <ItemsPanel
                botId={bot.id}
                act={act}
                notify={notify}
                refresh={`${snapshot?.itemCounts?.[bot.id]?.open ?? 0}-${snapshot?.itemCounts?.[bot.id]?.needsYou ?? 0}-${botPatchAt}`}
              />
            )}
          </aside>
        )}
        {!isGroup && chatView === "chat" && railTab === "schedule" && (
          <aside className="bot-aside">
            <BotRailTabs tab={railTab} onTab={setRailTab} />
            <SchedulePanel state={state} act={act} onOpenThread={onOpenThread} />
          </aside>
        )}
        {!isGroup && chatView === "chat" && railTab === "settings" && (
          <aside className="bot-aside">
            <BotRailTabs tab={railTab} onTab={setRailTab} />
            {asideContent}
          </aside>
        )}
      </div>

      {groupDraft && (
        <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setGroupDraft(null); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="新建群聊">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>新建群聊</h3>
              <button className="icon-btn" title="关闭" aria-label="关闭新建群聊" onClick={() => setGroupDraft(null)}><XIcon size={14} /></button>
            </div>
            <label>
              群名
              <input
                value={groupDraft.name}
                autoFocus
                aria-label="群名"
                placeholder="群名"
                onChange={(e) => setGroupDraft({ ...groupDraft, name: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") void createGroupWith(); if (e.key === "Escape") setGroupDraft(null); }}
              />
            </label>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <span className="tiny faint">成员 · 已选 {groupDraft.ids.length}/{members.length}</span>
              <div className="row gap6">
                <button className="btn tiny" disabled={groupDraft.ids.length === members.length}
                  onClick={() => setGroupDraft({ ...groupDraft, ids: members.map((b) => b.id) })}>全选</button>
                <button className="btn tiny" disabled={!groupDraft.ids.length}
                  onClick={() => setGroupDraft({ ...groupDraft, ids: [] })}>清空</button>
              </div>
            </div>
            <div className="bot-list bot-group-members">
              {members.map((m) => {
                const on = groupDraft.ids.includes(m.id);
                return (
                  <button key={m.id} className={`bot-item ${on ? "on" : ""}`} aria-pressed={on} title={on ? "移出群聊" : "加入群聊"}
                    onClick={() => setGroupDraft({ ...groupDraft, ids: on ? groupDraft.ids.filter((x) => x !== m.id) : [...groupDraft.ids, m.id] })}>
                    <span className={`bot-avatar ${m.avatarClass || "a"}`}>{m.avatar || m.name.slice(0, 1)}</span>
                    <span className="bot-item-main"><b>{m.name}</b><span>{CAP_LABEL[m.capability || "read"]}</span></span>
                    {on ? <CheckSquareIcon size={14} /> : null}
                  </button>
                );
              })}
            </div>
            <div className="row gap6" style={{ justifyContent: "flex-end" }}>
              <button className="btn tiny" onClick={() => setGroupDraft(null)}>取消</button>
              <button className="btn tiny primary" disabled={!groupDraft.ids.length} onClick={() => void createGroupWith()}>建群</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


/** 行内可编辑字段：失焦 / Enter 保存，避免每按一个键就写库 */
function BotField({ label, value, onCommit, autoFocus = false }: { label: string; value: string; onCommit: (value: string) => void; autoFocus?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft.trim() !== value) onCommit(draft.trim()); };
  return (
    <label className="bot-field edu">
      <span>{label}</span>
      <input
        value={draft}
        autoFocus={autoFocus}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.currentTarget.blur(); } }}
      />
    </label>
  );
}
