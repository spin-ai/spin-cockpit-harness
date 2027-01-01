import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { confirmDialog } from "./ConfirmHost";
import type { Artifact, Delegation, ElementContext, Message, MissionPlanRecord, Run, State, Thread, Todo } from "../types";
import { RUN_STATUS, STATUS, agentOf, duration, lastRun, timeAgo } from "../ui";
import { ChevronDownIcon, PanelExpandIcon, PanelRestoreIcon, PlusIcon, SparkleIcon, WrenchIcon } from "./Icons";
import { BotIcon } from "./Icons";
import { requestTerminalAdopt } from "../terminal-events";
import { RowMenu } from "./RowMenu";
import { templateOf } from "../office/templates";
import { XIcon } from "./Icons";
import { FAMILY_LABEL, familyOf, formatDuration, statusOf, summarizeFamilies, turnStatusOf, type ToolFamily, type ToolStatus } from "../tool-family";
import { useInlinePreview } from "./InlinePreview";
import { TrajectoryView, type TrajectoryRecord } from "./TrajectoryView";
import { ApprovalRow, ChatMessage, RichText, ThoughtBlock, ToolGroup, coarseNow, copyText, familyLabelOfTool, firstLine, normalizeToolContent, type PreviewApi } from "./chat/transcript";
import { ToolOutput } from "./chat/ToolOutput";
import { isVisibleTranscriptMessage } from "./chat/projection";
import { ymfigRefsIn } from "./chat/fileLinks";
import { ChatArtifacts } from "./ChatArtifacts";
import { PluginChatCardView } from "./PluginChatCard";
import { useChatScroll } from "./chat/useChatScroll";
import { useChatDelta } from "./chat/useChatDelta";
import { useChatStream } from "./chat/useChatStream";
import { ChatComposer } from "./chat/ChatComposer";
import { ComposerModelPicker } from "./chat/ComposerModelPicker";
import { ComposerPlusMenu, type ComposerPlusSection } from "./chat/ComposerPlusMenu";
import { useT } from "../i18n";
import { matchShortcut } from "../shortcuts";

/** pi 的思考档 → 中文（和 ZCode 一样的短标签，不写 off/low/high） */
const PI_THINKING_LABEL: Record<string, string> = {
  off: "不思考", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大",
};

function greetingKeyForHour(hour: number): [string, string] {
  if (hour >= 5 && hour < 9) return ["chat.greet.early", "早上好呀，新的一天开始啦"];
  if (hour >= 9 && hour < 12) return ["chat.greet.morning", "上午好呀，有什么想让我帮忙的吗"];
  if (hour >= 12 && hour < 14) return ["chat.greet.noon", "中午好呀，要不要先休息一下"];
  if (hour >= 14 && hour < 18) return ["chat.greet.afternoon", "下午好呀，接下来交给我吧"];
  if (hour >= 18 && hour < 23) return ["chat.greet.evening", "晚上好呀，今天辛苦啦"];
  return ["chat.greet.late", "夜深啦，别忘了照顾好自己哦"];
}

const toolHumanName = (t: (k: string, f?: string) => string, name: string) => {
  if (name === "memory_search") return t("tool.memory_search", "记忆");
  if (name === "knowledge_search") return t("tool.knowledge_search", "资料库");
  if (name === "todo_list") return t("tool.todo_list", "任务清单");
  if (name === "run_status") return t("tool.run_status", "运行状态");
  return name;
};

type Act = (type: string, payload?: unknown) => Promise<any>;
type ModelOption = { value: string; name: string; group?: string };
type ModelCatalog = { models: ModelOption[]; efforts: { value: string; name: string }[]; currentModel?: string; currentEffort?: string; error?: string | null };
type SlashCommand = { name: string; description?: string; source?: string; pluginId?: string; commandId?: string; route?: string };

// 同一 Agent 的模型目录在应用生命周期内只探测一次（主进程还有 10 分钟缓存）
const modelCatalogCache = new Map<string, ModelCatalog>();

/**
 * Chat 只有一种形态：一个会话（thread）。
 * - 未派活的会话：发一句话 = 建任务并派活；@别名 可指定 Agent / 项目
 * - 已派活且有运行：发一句话 = 纠偏（带投递回执）
 * - 已派活但没运行：发一句话 = 新起一次运行
 * 任务状态与操作按钮只在 TODO LIST 行内维护，这里不再重复。
 */
/** 一次运行的可读产出：来源必须标清楚（文字结论 / 终端尾部 / 失败原因），不许拿终端日志冒充报告 */
function runSourceLabel(t: (k: string, f?: string) => string, source?: string | null, error?: string | null) {
  if (source === "acp_text") return t("run.src.text", "文字结论");
  if (source === "pty_tail") return t("run.src.tail", "终端输出 · 尾部");
  if (source === "error") return t("run.src.error", "失败原因");
  return error ? t("run.src.error", "失败原因") : t("run.src.log", "运行记录");
}

const RUN_FOCUS_CLAMP = 900;

function RunFocusCard({ run, todo, onOpenTerminal, onClose, onRetry }: {
  run: Run; todo: Todo | null;
  onOpenTerminal: (opts: { terminalId: string; cwd: string; title: string; taskId?: string }) => void;
  onClose?: () => void;
  /** 这次运行失败时给一条就地重试的路（复用最后一轮提问，不复制消息） */
  onRetry?: () => void;
}) {
  const t = useT();
  const text = String(run.result || run.error || "");
  // 默认收起：只在头行显示一句摘要，避免一次失败白占三行
  const [open, setOpen] = useState(false);
  const long = text.length > RUN_FOCUS_CLAMP;
  const preview = String(text.split("\n")[0] || "").trim();
  return (
    <section className={`run-focus is-${run.resultSource || "none"}`} aria-label={t("run.label", "运行产出")}>
      <div className="run-focus-head">
        <span className="mono tiny">{run.id}</span>
        <span className={`pill status ${run.status === "failed" ? "failed" : run.status === "completed" ? "done" : "running"}`}>{RUN_STATUS[run.status] || run.status}</span>
        <span className="tiny muted ellipsis" title={preview}>{runSourceLabel(t, run.resultSource, run.error)} · {preview || t("run.noOutput", "（无输出）")}</span>
        <span className="spacer" />
        {run.terminalId && (
          <button
            className="link tiny"
            title={t("run.terminalHint", "这次运行绑定了终端：去终端里继续看 / 接着干")}
            onClick={() => onOpenTerminal({ terminalId: run.terminalId!, cwd: run.cwd || todo?.cwd || "", title: todo?.title || t("chat.terminal", "终端"), taskId: run.todoId ?? undefined })}
          >{t("run.continueInTerminal", "在终端里继续")}</button>
        )}
        {long && (
          <button
            className="icon-btn"
            title={open ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            aria-label={open ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          ><ChevronDownIcon size={14} className={open ? "rot-180" : ""} /></button>
        )}
        {onClose && (
          <button className="icon-btn" title={t("run.hide", "收起这次运行的产出")} aria-label={t("run.hide", "收起这次运行的产出")} onClick={onClose}><XIcon size={14} /></button>
        )}
      </div>
      {open && (
        <div className={`run-focus-body${run.resultSource === "pty_tail" ? " is-mono" : ""}`}>
          {run.resultSource === "pty_tail" ? <ToolOutput text={text} ctx={{ root: todo?.cwd || undefined }} /> : <RichText text={text} />}
        </div>
      )}
      {run.status === "failed" && (
        <div className="ds-fail-actions">
          {onRetry && <button className="btn tiny primary" onClick={onRetry} title={t("run.retryHint", "用最后一轮提问重新起一次运行（不改原记录）")}>{t("run.retry", "重试这次运行")}</button>}
          <span className="ds-fail-hint">{run.error ? t("run.failAbove", "失败原因见上面") : t("run.noConclusion", "这次运行没有留下结论")}{onRetry ? t("run.retryNote", "；重试会新建一次运行，旧记录保留") : ""}</span>
        </div>
      )}
    </section>
  );
}

export function TaskChat({ state, globalState, thread, now, act, onSelect, onNewThread, onOpenThread, onOpenGlobal, threads = [], contexts = [], onRemoveContext, onClearContexts, onCollapse, enterToSend = true, confirmStop = false, maximized = false, onToggleMaximize, onOpenBotSettings, embedded = false, chatFace = false, focusRun = null, onClearFocusRun }: {
  state: State; globalState?: State; thread: Thread | null; now: number; act: Act; onSelect: (id: string) => void; onNewThread: () => void; onOpenThread?: (id: string) => void; onOpenGlobal?: (id: string) => void; threads?: Thread[];
  /** 当前会话待发送的界面上下文：不同插件各自一条，互不覆盖；同一来源再选会替换旧那条 */
  contexts?: ElementContext[]; onRemoveContext?: (ctx: ElementContext) => void; onClearContexts?: () => void;
  onCollapse?: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  enterToSend?: boolean;
  confirmStop?: boolean;
  /** 嵌在终端标签里（工作台）：不写区域名、不占 pane 控制 */
  embedded?: boolean;
  /** 这次对话聚焦哪一次运行：它决定「产出物」那一条显示谁的结论 */
  focusRun?: Run | null;
  onClearFocusRun?: () => void;
  /** 机器人会话：在工作区右侧打开配置抽屉 */
  onOpenBotSettings?: () => void;
  /** 终端窗格的对话面：默认纯聊天，不派活（发送不会新建任务） */
  chatFace?: boolean;
}) {
  const todo = thread?.todoId ? state.todos.find((t) => t.id === thread.todoId) ?? null : null;
  /** 机器人会话：走 botChat（它用自己的口吻回答），不走派活 / run */
  const botThread = thread?.kind === "bot" && thread.botId ? thread.botId : null;
  const bot = botThread ? (state.bots ?? []).find((b) => b.id === botThread) ?? null : null;
  const mission = todo?.kind === "mission" ? todo : null;
  const missionPlans = mission ? (state.missionPlans ?? []).filter((p) => p.missionId === mission.id) : [];
  const latestPlan = [...missionPlans].sort((a, b) => b.revision - a.revision)[0] ?? null;
  const delegations = mission ? (state.delegations ?? []).filter((d) => d.missionId === mission.id) : [];
  const activeRuns = todo ? state.runs.filter((r) => r.todoId === todo.id && ["running", "waiting_input", "waiting_plan", "waiting_children"].includes(r.status)) : [];
  const [steerRunId, setSteerRunId] = useState("");
  const active = activeRuns.find((r) => r.id === steerRunId) || activeRuns[0] || null;
  const last = todo ? lastRun(todo, state.runs) : null;
  /** 对话内预览：工具行里的文件路径就地展开，不跳标签（一次只留一张，点新的换旧的） */
  const preview = useInlinePreview();
  /** 工具输出里的路径按哪条 run 的 cwd 解析：worktree 里的改动不在项目根 */
  const previewRoot = last?.cwd || todo?.cwd || state.projectPath;
  useEffect(() => {
    const session = thread?.agentSession;
    if (!session || session.agent !== "pi") { setPiOpts(null); return; }
    let alive = true;
    act("piOptions", { threadId: thread!.id })
      .then((res: { pi?: boolean } | null) => { if (alive) setPiOpts(res?.pi ? res as never : null); })
      .catch(() => { if (alive) setPiOpts(null); });
    return () => { alive = false; };
  }, [thread?.id, thread?.agentSession?.id, act]);

  useEffect(() => {
    if (!activeRuns.length) { if (steerRunId) setSteerRunId(""); return; }
    if (!activeRuns.some((r) => r.id === steerRunId)) setSteerRunId(activeRuns[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRuns.map((r) => r.id).join(",")]);
  const agent = agentOf(state.agents, thread?.agentId ?? todo?.agentId ?? null);
  const isRunnable = (a: (typeof state.agents)[number] | null | undefined) =>
    Boolean(a && (a.chatRunnable ?? state.executors?.find((e) => e.id === String(a.cli || "").trim().toLowerCase())?.implemented));
  const runnableAgents = state.agents.filter((a) => isRunnable(a));
  const workerRunnable = runnableAgents.filter((a) => a.role !== "supervisor");
  const agentRunnable = isRunnable(agent);
  const dshAvailable = state.executors?.find((e) => e.id === "dsh")?.available ?? (state.cliCapabilities ?? []).includes("dsh");
  const piAvailable = state.executors?.find((e) => e.id === "pi")?.available ?? (state.cliCapabilities ?? []).includes("pi");
  const agentHost = agent ? state.hosts.find((h) => h.id === agent.hostId) ?? null : null;
  const localHost = state.hosts.find((h) => h.kind === "local") ?? null;
  const hostOffline = Boolean(agent && agentHost && agentHost.status === "offline");
  const t = useT();
  const runtimeOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    if (piAvailable) out.push({ value: "pi", label: "pi" });
    if (dshAvailable) out.push({ value: "runtime:dsh", label: "dsh" });
    for (const e of state.executors || []) {
      const id = String(e.id || "").trim().toLowerCase();
      if (!e.available || id === "pi" || id === "dsh") continue;
      out.push({ value: `runtime:${id}`, label: id });
    }
    return out;
  }, [piAvailable, dshAvailable, state.executors, t]);
  const currentRuntime = thread?.agentSession?.agent === "pi"
    ? "pi"
    : agent
      ? `runtime:${String(agent.cli || "").trim().toLowerCase()}`
      : (piAvailable ? "pi" : (runtimeOptions[0]?.value || ""));
  // 被「编辑后重发」取代的消息不再展示：新回答紧跟在编辑后的提问下面
  const chatDelta = useChatDelta(thread?.id ?? null);
  const itemsCacheRef = useRef<{ key: string; items: ChatItem[] }>({ key: "", items: [] });
  // 流式正文：state 的正文 + 主进程 delta 通道的待拼增量（不是每条消息都等 snapshot）
  const msgs = useMemo(() => {
    const tid = thread?.id;
    if (!tid) return [];
    const out: Message[] = [];
    for (const m of state.messages) {
      if (m.threadId !== tid || m.supersededBy || !isVisibleTranscriptMessage(m)) continue;
      out.push(chatDelta.apply(m));
    }
    return out;
  }, [state.messages, thread?.id, chatDelta.version, chatDelta.apply]);
  // 编辑重发交接：点击保存后先冻结当前转录（编辑行显示「投递中…」），
  // 避免旧回答立刻消失造成高度塌陷 / 跳动；新 run 有可见输出或到终态时一次替换。
  const msgsRef = useRef<Message[]>(msgs);
  msgsRef.current = msgs;
  const [editHold, setEditHold] = useState<EditHold | null>(null);
  const editHoldRef = useRef<EditHold | null>(null);
  const releaseEditHold = useCallback(() => {
    editHoldRef.current = null;
    setEditHold(null);
  }, []);
  const displayMsgs = editHold && editHold.threadId === thread?.id ? editHold.msgs : msgs;
  useEffect(() => {
    const hold = editHoldRef.current;
    if (!hold) return;
    if (hold.threadId !== thread?.id) { releaseEditHold(); return; }
    const edited = msgs.find((m) => m.id === hold.editedId);
    if (!edited) { releaseEditHold(); return; }
    const rebound = edited.runId !== hold.prevRunId;
    const run = rebound && edited.runId ? state.runs.find((r) => r.id === edited.runId) : null;
    const hasNewVisible = msgs.some((m) => !hold.ids.has(m.id) && m.id !== edited.id);
    const terminal = Boolean(run && !["queued", "running", "waiting_input", "waiting_plan", "waiting_children"].includes(run.status));
    if (hasNewVisible || terminal) releaseEditHold();
  }, [msgs, state.runs, thread?.id, editHold, releaseEditHold]);
  const lastAgentId = useMemo(() => [...msgs].reverse().find((m) => m.role === "agent")?.id ?? null, [msgs]);
  /** 同一 .ymfig 在连续多条消息里重复出现时，只在最新一条消息里内嵌图（旧消息保留可点路径） */
  const ymfigOwnerByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of msgs) {
      if (m.role !== "agent") continue;
      for (const f of ymfigRefsIn(m.content)) map.set(f.path, m.id);
    }
    return map;
  }, [msgs]);
  /** 产物按 run 挂到该 run 的最后一条正文消息上（普通 Chat 也能看到产物卡） */
  const artifactsByMessage = useMemo(() => {
    const map = new Map<string, Artifact[]>();
    const artifacts = state.artifacts || [];
    if (!artifacts.length) return map;
    const lastAgentByRun = new Map<string, string>();
    let lastAgent = "";
    for (const m of msgs) {
      if (m.role === "agent" && (m.kind || "text") === "text" && String(m.content || "").trim()) {
        if (m.runId) lastAgentByRun.set(m.runId, m.id);
        lastAgent = m.id;
      }
    }
    for (const a of artifacts) {
      const target = (a.runId && lastAgentByRun.get(a.runId)) || (todo && (a.todoId === todo.id || !a.runId) ? lastAgent : "");
      if (!target) continue;
      const list = map.get(target) || [];
      list.push(a);
      map.set(target, list);
    }
    return map;
  }, [msgs, state.artifacts, todo]);
  const liveThoughtId = useMemo(() => {
    if (!active) return null;
    const own = msgs.filter((m) => m.runId === active.id);
    const thought = [...own].reverse().find((m) => m.kind === "thought");
    if (!thought) return null;
    const text = [...own].reverse().find((m) => m.role === "agent" && m.kind !== "thought" && String(m.content || "").trim());
    return !text || thought.createdAt >= text.createdAt ? thought.id : null;
  }, [msgs, active]);
  const userInputHistory = useMemo(() => msgs.filter((m) => m.role === "user").map((m) => m.content), [msgs]);
  // 运行中的「正在处理」需要细节：第几步、刚做了什么、跑了多久
  const liveSteps = useMemo(() => {
    type LiveStep = { id: string; kind: string; text: string; detail: string; at: number; family: ToolFamily; status: ToolStatus };
    if (!active) return { total: 0, all: [] as LiveStep[], recent: [] as LiveStep[] };
    const steps: LiveStep[] = state.messages
      .filter((m) => m.runId === active.id && (m.kind === "tool" || m.kind === "thought" || m.kind === "approval"))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => {
        if (m.kind === "approval") {
          return { id: m.id, kind: m.kind, text: `${t("chat.approval.title", "审批")} · ${m.meta?.decision || t("chat.approval.done", "已处理")}`, detail: m.meta?.title || "", at: m.createdAt, family: "plan" as ToolFamily, status: "done" as ToolStatus };
        }
        if (m.kind === "thought") return { id: m.id, kind: m.kind, text: firstLine(m.content), detail: "", at: m.createdAt, family: "think" as ToolFamily, status: "done" as ToolStatus };
        const { head, rest } = normalizeToolContent(t, m.content);
        return { id: m.id, kind: m.kind, text: head, detail: firstLine(rest), at: m.createdAt, family: familyOf(m.meta, { content: head }), status: statusOf(m.meta) };
      })
      .filter((step) => step.text);
    return { total: steps.length, all: [...steps].reverse(), recent: steps.slice(-6).reverse() };
  }, [active, state.messages]);

  // 任务会话的轨迹：按 run 分段（一段 run = 一"轮"），记录 user / 模型 / 思考 / 工具
  const trajectory = useMemo<TrajectoryRecord[]>(() => {
    const out: TrajectoryRecord[] = [];
    const order: string[] = [];
    for (const m of msgs) {
      const id = m.runId || "thread";
      if (!order.includes(id)) order.push(id);
    }
    order.forEach((runId, index) => {
      const turn = index + 1;
      for (const m of msgs.filter((x) => (x.runId || "thread") === runId)) {
        const base = { turn, turnId: runId, at: m.createdAt, ms: 1 };
        if (m.kind === "thought") out.push({ ...base, id: m.id, kind: "thought", title: t("chat.role.thought", "思考"), text: String(m.content || "").trim() });
        else if (m.role === "user") out.push({ ...base, id: m.id, kind: "user", title: t("chat.role.user", "用户"), text: String(m.content || "").trim() });
        else if (m.kind === "tool") {
          const meta = m.meta;
          const head = normalizeToolContent(t, m.content).head;
          out.push({
            ...base, id: m.id, kind: "tool",
            title: meta?.title || head,
            args: meta?.input || head,
            result: meta?.output || "",
            ms: meta?.durationMs || 1,
          });
        } else if (m.kind === "approval") out.push({ ...base, id: m.id, kind: "context", title: `${t("chat.approval.title", "审批")} · ${m.meta?.decision || ""}`, text: m.meta?.title || "" });
        else if (m.role === "agent" || m.role === "system") {
          // 助手记录带上这次 run 的用量：轨迹里能回答「这句花了多少、跑了多久」
          const run = state.runs.find((r) => r.id === runId) ?? null;
          const usage = run
            ? [run.tokens ? `${run.tokens} tokens` : "", run.startedAt ? duration(run, now) : ""].filter(Boolean).join(" · ") || undefined
            : undefined;
          out.push({ ...base, id: m.id, kind: "assistant", title: t("chat.role.assistant", "助手"), text: String(m.content || "").trim(), usage });
        }
      }
    });
    return out;
  }, [msgs]);

  const jumpToRun = useCallback((runId: string) => {
    setChatTab("chat");
    window.setTimeout(() => {
      const el = document.querySelector(`[data-run-id="${runId}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 40);
  }, []);

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  /** 中栏：对话 / 轨迹（和 BOT 会话同一套轨迹视图，任务会话按 run 分段） */
  const [chatTab, setChatTab] = useState<"chat" | "trajectory">("chat");
  const [showTool, setShowTool] = useState(() => {
    try { return localStorage.getItem("cmh.chat.showTool") !== "0"; } catch { return true; }
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** 附件（文本，≤3）：和这一句话一起带进上下文；发送成功即清空 */
  const [files, setFiles] = useState<{ name: string; path: string; text: string }[]>([]);
  /** 会话内搜索：结果列表 + 点击跳到那条消息并闪一下（不做全文高亮，避免把 RichText 拆碎） */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [flashId, setFlashId] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashFetchedRef = useRef("");
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog>({ models: [], efforts: [] });
  const [modelLoading, setModelLoading] = useState(false);
  /** 机器人会话的流式回复：消息要等整轮结束才落库，不在这里拼就看不到“及时回复” */
  const botStream = useChatStream(botThread);
  const [botPending, setBotPending] = useState<string | null>(null);
  const [botBusy, setBotBusy] = useState(false);
  const botTool = botStream.tool;
  const botDelta = botStream.stream;
  // Mission 面板占的高度按 mission 记：默认收起（有待审批计划时才展开），聊天区优先
  const missionDockKey = mission ? `cmh.chat.missionDock.${mission.id}` : "";
  const [missionOpen, setMissionOpen] = useState(false);
  useEffect(() => {
    if (!missionDockKey) { setMissionOpen(false); return; }
    let saved: string | null = null;
    try { saved = localStorage.getItem(missionDockKey); } catch { saved = null; }
    setMissionOpen(saved === null ? latestPlan?.status === "draft" : saved === "1");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missionDockKey, latestPlan?.status]);
  const toggleMission = () => {
    setMissionOpen((open) => {
      try { if (missionDockKey) localStorage.setItem(missionDockKey, open ? "0" : "1"); } catch { /* 忽略 */ }
      return !open;
    });
  };
  const [progressOpen, setProgressOpen] = useState(false);
  const [progressScope, setProgressScope] = useState<"session" | "project" | "all">("all");
  /** pi 会话的选项：模型 / 思考档（ZCode 那种），不是「选角色」 */
  const [piOpts, setPiOpts] = useState<{ pi: boolean; models: { provider: string; id: string; name: string }[]; levels: string[]; model: { provider: string; id: string; name: string } | null; thinking: string | null } | null>(null);
  const piOptsRef = useRef(piOpts);
  piOptsRef.current = piOpts;
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = thread?.id ?? null;
  const [inputHistoryIndex, setInputHistoryIndex] = useState<number | null>(null);
  const [modelMenuSignal, setModelMenuSignal] = useState(0);
  const [modelMenuCloseSignal, setModelMenuCloseSignal] = useState(0);
  const [plusMenuCloseSignal, setPlusMenuCloseSignal] = useState(0);
  const inputHistoryDraft = useRef("");

  const textRef = useRef<HTMLTextAreaElement>(null);
  const drafts = useRef<Record<string, string>>({});

  const agentId = thread?.agentSession?.agent === "pi"
    ? ""
    : (thread?.agentId
      ?? (todo ? (workerRunnable[0]?.id ?? runnableAgents[0]?.id ?? state.agents[0]?.id ?? "") : (!piAvailable ? (workerRunnable[0]?.id ?? state.agents[0]?.id ?? "") : "")));
  // 作用域：空 = 全局对话；非空 = 绑定项目。主动派活时全局会话用 Agent 所在项目兜底。
  // 纯聊天跟随侧边栏当前项目；任务会话固定在任务自己的项目
  const scopeProjectId = thread?.todoId
    ? (thread.projectId ?? "")
    : (state.activeProjectId || thread?.projectId || "");
  const projectId = scopeProjectId || state.activeProjectId || "";
  const lastContent = displayMsgs.length ? displayMsgs[displayMsgs.length - 1].content : "";

  // 模型目录：ACP session/new 的 configOptions（模型 / reasoning effort）
  useEffect(() => {
    if (!agentId) { setModelCatalog({ models: [], efforts: [] }); return; }
    const cached = modelCatalogCache.get(agentId);
    if (cached) { setModelCatalog(cached); return; }
    let alive = true;
    setModelLoading(true);
    void act("listModels", { agentId })
      .then((res) => {
        const catalog: ModelCatalog = res && Array.isArray(res.models)
          ? res
          : { models: [], efforts: [], error: String(res?.error || "") };
        if (!catalog.error) modelCatalogCache.set(agentId, catalog);
        if (alive) setModelCatalog(catalog);
      })
      .catch((e) => { if (alive) setModelCatalog({ models: [], efforts: [], error: String((e as Error)?.message || e) }); })
      .finally(() => { if (alive) setModelLoading(false); });
    return () => { alive = false; };
  }, [agentId, act]);

  const showModelPicker = Boolean(thread && (modelLoading || modelCatalog.models.length > 0 || thread.model || String(agent?.cli || "").toLowerCase() === "dsh"));
  const threadMsgCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const m of state.messages) counts[m.threadId] = (counts[m.threadId] || 0) + 1;
    return counts;
  }, [state.messages]);
  const historyThreads = useMemo(() => [...threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)), [threads]);

  useEffect(() => { try { localStorage.setItem("cmh.chat.showTool", showTool ? "1" : "0"); } catch { /* ignore */ } }, [showTool]);

  // TODO 行「问清楚」：把预填的澄清问题灌进对应任务的输入框（不自动发送，用户可改）
  const pendingDraft = useRef<Record<string, string>>({});
  const applyDraft = (value: string) => {
    setText(value);
    setInputHistoryIndex(null);
    if (thread) drafts.current[thread.id] = value;
    // 会话切换 / 行选中会重渲染，等一拍再聚焦，避免焦点被抢走
    const focus = () => {
      const el = textRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(value.length, value.length);
    };
    requestAnimationFrame(focus);
    window.setTimeout(focus, 160);
  };
  useEffect(() => {
    const onDraft = (e: Event) => {
      const detail = (e as CustomEvent<{ todoId?: string; threadId?: string; text?: string }>).detail;
      if (!detail?.text) return;
      if (detail.threadId && thread?.id && thread.id !== detail.threadId) return;
      if (detail.todoId && thread?.todoId !== detail.todoId) {
        pendingDraft.current[detail.todoId] = detail.text; // 会话还没切过来，先存着
        return;
      }
      applyDraft(detail.text);
    };
    window.addEventListener("harness:chat-draft", onDraft);
    return () => window.removeEventListener("harness:chat-draft", onDraft);
  }, [thread?.todoId, thread?.id]);

  // 会话切到目标任务后补灌草稿（覆盖「事件先到、会话后到」的时序）
  useEffect(() => {
    const todoId = thread?.todoId;
    if (!todoId) return;
    const pending = pendingDraft.current[todoId];
    if (!pending) return;
    delete pendingDraft.current[todoId];
    setText(pending);
    setInputHistoryIndex(null);
    if (thread) drafts.current[thread.id] = pending;
    requestAnimationFrame(() => textRef.current?.focus());
  }, [thread?.id, thread?.todoId]);

  // 切会话时保留各自的草稿，避免打字内容丢失；同时关掉只属于旧会话的浮层状态
  useEffect(() => {
    setSearchOpen(false);
    setSearchQ("");
    if (!thread) { setText(""); return; }
    setText(drafts.current[thread.id] ?? "");
    stickToBottom();
    setMentionDismissed(false);
    setInputHistoryIndex(null);
  }, [thread?.id]);

  const applyText = (value: string) => {
    setText(value);
    setMentionDismissed(false);
    if (thread) drafts.current[thread.id] = value;
  };

  const updateText = (value: string) => {
    setInputHistoryIndex(null);
    applyText(value);
  };

  const recallHistory = (dir: -1 | 1, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!userInputHistory.length) return false;
    if (dir === 1 && inputHistoryIndex === null) return false;
    if (dir === -1 && inputHistoryIndex === null) {
      const el = textRef.current;
      const atStart = !el || (el.selectionStart === 0 && el.selectionEnd === 0);
      if (!(text === "" || atStart)) return false;
      e.preventDefault();
      inputHistoryDraft.current = text;
      const next = userInputHistory.length - 1;
      setInputHistoryIndex(next);
      applyText(userInputHistory[next]);
    } else if (dir === -1 && inputHistoryIndex !== null) {
      e.preventDefault();
      if (inputHistoryIndex === 0) return true;
      const next = inputHistoryIndex - 1;
      setInputHistoryIndex(next);
      applyText(userInputHistory[next]);
    } else {
      e.preventDefault();
      if (inputHistoryIndex === null) return true;
      if (inputHistoryIndex < userInputHistory.length - 1) {
        const next = inputHistoryIndex + 1;
        setInputHistoryIndex(next);
        applyText(userInputHistory[next]);
      } else {
        setInputHistoryIndex(null);
        applyText(inputHistoryDraft.current);
      }
    }
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (el) el.setSelectionRange(el.value.length, el.value.length);
    });
    return true;
  };

  const onChatKeyDown = (e: React.KeyboardEvent) => {
    const el = bodyRef.current;
    if (!el) return;
    // ⌘F：会话内查找；⌘⇧C：复制最近一条 Agent 回答（IR-Chat-12）
    if (matchShortcut(e, "chat.find")) { e.preventDefault(); setSearchOpen(true); return; }
    if (matchShortcut(e, "chat.modelMenu")) { e.preventDefault(); setModelMenuSignal((n) => n + 1); return; }
    if (matchShortcut(e, "chat.thinkCycle")) { if (cycleThinking()) e.preventDefault(); return; }
    if (matchShortcut(e, "chat.copyLastAnswer")) {
      const lastAgent = [...msgs].reverse().find((m) => m.role === "agent" && m.content);
      if (!lastAgent) return;
      e.preventDefault();
      void window.harness.clipboardWrite(lastAgent.content);
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: t("chat.toast.copiedAnswer", "已复制最近一条回答") }));
      return;
    }
    const page = el.clientHeight * 0.85;
    const step = 48;
    if (e.key === "ArrowUp") { e.preventDefault(); el.scrollTop -= step; }
    else if (e.key === "ArrowDown") { e.preventDefault(); el.scrollTop += step; }
    else if (e.key === "PageUp") { e.preventDefault(); el.scrollTop -= page; }
    else if (e.key === "PageDown") { e.preventDefault(); el.scrollTop += page; }
    else if (e.key === "Home") { e.preventDefault(); el.scrollTop = 0; }
    else if (e.key === "End") { e.preventDefault(); jumpToBottom(); }
    else return;
    measure();
  };

  const send = async (override?: { text?: string; allocation?: { projectId: string | null; agentId: string } }) => {
    const value = (override?.text ?? text).trim();
    if (!value || sending || !thread) return;
    if (botThread) {
      setSending(true);
      setBotPending(value);
      botStream.reset();
      setBotBusy(true);
      try {
        const res = await act("botChat", { botId: botThread, text: value, threadId: thread.id });
        if (!res) { textRef.current?.focus(); return; } // 失败保留草稿
        setText("");
        drafts.current[thread.id] = "";
        setInputHistoryIndex(null);
        inputHistoryDraft.current = "";
        stickToBottom();
      } finally {
        setSending(false);
        setBotBusy(false);
        setBotPending(null);
        botStream.reset();
      }
      return;
    }
    const slashCmd = value.match(/^\/([a-zA-Z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
    const slashToken = slashCmd?.[1] || "";
    const pluginCommands = state.pluginCommands || [];
    const pluginCmd = slashCmd
      ? pluginCommands.find((c) => (c.route || c.id) === slashToken)
        || (pluginCommands.filter((c) => c.id === slashToken).length === 1 ? pluginCommands.find((c) => c.id === slashToken) : undefined)
      : null;
    if (pluginCmd && !botThread) {
      setSending(true);
      try {
        const res = await act("pluginRunCommand", {
          route: pluginCmd.route,
          pluginId: pluginCmd.pluginId,
          commandId: pluginCmd.id,
          args: {
            threadId: thread.id,
            todoId: thread.todoId || null,
            projectId: scopeProjectId || projectId || null,
            text: (slashCmd?.[2] || "").trim(),
            context: contexts.length ? contexts : null,
            chatCommand: true,
            echoCommand: value,
          },
        });
        if (res !== null) {
          setText("");
          setFiles([]);
          drafts.current[thread.id] = "";
          setInputHistoryIndex(null);
          inputHistoryDraft.current = "";
          if (contexts.length) onClearContexts?.();
          stickToBottom();
        }
      } finally {
        setSending(false);
      }
      return;
    }
    const outgoing = withFiles(value);
    setSending(true);
    // 草稿会话 = 纯聊天（不建 Todo / Mission）；任务会话才走 send（派活 / 纠偏 / 排队）
    const useChat = !todo;
    const res = useChat
      ? await act("chat", { threadId: thread.id, text: outgoing, agentId, projectId: projectId || undefined, context: contexts.length ? contexts : null })
      : await act("send", {
        threadId: thread.id, text: outgoing, agentId, projectId: projectId || undefined,
        context: contexts.length ? contexts : null, allocation: override?.allocation,
        runId: activeRuns.length > 1 ? active?.id : undefined,
      });
    setSending(false);
    if (!res || res.mode === "error") { textRef.current?.focus(); return; } // 失败保留草稿
    setText("");
    setFiles([]);
    drafts.current[thread.id] = "";
    setInputHistoryIndex(null);
    inputHistoryDraft.current = "";
    if (contexts.length) onClearContexts?.();
    stickToBottom();
    if (res.mode === "terminal") {
      try {
        const created = await window.harness.createTerminal(res.cwd, {
          command: res.command,
          projectId: res.projectId,
          todoId: res.todoId,
          agentId: res.agentId,
          branch: res.branch,
          initialInput: res.prompt,
          cols: 120,
          rows: 32,
        });
        requestTerminalAdopt({ terminalId: created.id, cwd: created.cwd, title: res.title, taskId: res.todoId, branch: res.branch });
      } catch (err) {
        window.dispatchEvent(new CustomEvent("harness:toast", { detail: `${t("chat.toast.terminalFailed", "终端启动失败：")}${String((err as Error)?.message || err)}` }));
      }
    }
    if (res.todoId) onSelect(res.todoId);
    if (res.switchThreadId && onOpenThread) onOpenThread(res.switchThreadId);
    if (res.view) window.dispatchEvent(new CustomEvent("harness:view", { detail: res.view }));
    textRef.current?.focus();
  };

  const regenerate = async () => {
    if (!thread || active || sending) return;
    setSending(true);
    const res = await act("regenerate", { threadId: thread.id });
    setSending(false);
    if (!res) return;
    stickToBottom();
  };

  const pickFiles = async () => {
    try {
      const picked = await window.harness.docsPick();
      if (!Array.isArray(picked) || !picked.length) return;
      setFiles((prev) => [...prev, ...picked.map((f) => ({ name: f.name || f.path.split("/").pop() || t("chat.attach", "附件"), path: f.path, text: String(f.text || "").slice(0, 4000) }))].slice(0, 3));
    } catch (err) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: `${t("chat.toast.attachFailed", "读取附件失败：")}${String((err as Error)?.message || err)}` }));
    }
  };
  /** 附件拼在正文后面：网关只吃文本，所以把内容当上下文带过去，并在正文里留出处 */
  const withFiles = (value: string) => (files.length
    ? `${value}\n\n${files.map((f) => `${t("chat.attach", "附件")} ${f.name}（${f.path}）\n\`\`\`\n${f.text}\n\`\`\``).join("\n\n")}`
    : value);

  /** 会话内搜索：只搜有文字的消息（工具步太多，搜它们会把结果撑满） */
  const searchHits = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return [];
    return msgs
      .filter((m) => (m.role === "user" || m.role === "agent" || m.kind === "system") && String(m.content || "").toLowerCase().includes(q))
      .slice(-12)
      .reverse()
      .map((m) => ({ id: m.id, role: m.role, at: m.createdAt, text: String(m.content || "").replace(/\s+/g, " ").slice(0, 120) }));
  }, [msgs, searchQ]);
  /** 复制整段对话为 Markdown：贴到 issue / 文档里不用再一条条点复制 */
  const copyTranscript = async () => {
    if (!msgs.length) return;
    const body = msgs
      .filter((m) => m.role === "user" || m.role === "agent" || m.kind === "system")
      .map((m) => `### ${m.role === "user" ? t("chat.role.me", "我") : m.role === "agent" ? "Agent" : t("chat.role.system", "系统")} · ${new Date(m.createdAt).toLocaleString()}\n\n${m.content}`)
      .join("\n\n");
    await window.harness.clipboardWrite(`# ${thread?.title || t("chat.unit.chat", "对话")}\n\n${body}`);
    window.dispatchEvent(new CustomEvent("harness:toast", { detail: t("chat.toast.copiedThread", "已复制整段对话（Markdown）") }));
  };

  const copy = useCallback(async (id: string, content: string) => {
    const ok = await copyText(content);
    if (!ok) return;
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
  }, []);
  /* 行组件都 memo 了：传进去的回调必须引用稳定，否则 map 里 inline 闭包会把 memo 抵消 */
  const onCopyMessage = useCallback((m: Message) => void copy(m.id, m.content), [copy]);
  const onRetryMessage = useCallback((m: Message) => void act("retryMessage", { id: m.id }), [act]);
  const onEditMessage = useCallback((m: Message, text: string) => {
    const snapshot = msgsRef.current;
    const hold: EditHold = {
      threadId: m.threadId,
      editedId: m.id,
      prevRunId: m.runId,
      ids: new Set(snapshot.map((x) => x.id)),
      at: Date.now(),
      msgs: snapshot.map((x) => (x.id === m.id ? { ...x, content: text, delivery: "pending" } : x)),
    };
    editHoldRef.current = hold;
    setEditHold(hold);
    void act("editMessage", { id: m.id, text }).then((res) => {
      if (!res || res.mode === "noop" || res.mode === "steer" || res.mode === "note") releaseEditHold();
    }).catch(() => releaseEditHold());
  }, [act, releaseEditHold]);
  const regenerateRef = useRef(regenerate);
  regenerateRef.current = regenerate;
  const onRegenerateMessage = useCallback((_m: Message) => void regenerateRef.current(), []);

  // CHAT composer 的 `/` 补全：行首输入 /token 时列出 Cockpit 命令 + 当前 pi 的命令（skill / 模板 / 扩展）
  const slashMatch = !botThread ? text.match(/^\/([a-zA-Z0-9_.:-]*)$/) : null;
  const slashOpenRaw = Boolean(slashMatch);
  useEffect(() => {
    setSlashCommands([]);
    slashFetchedRef.current = "";
    setSlashDismissed(false);
  }, [thread?.id, botThread]);
  useEffect(() => {
    if (!thread?.id || botThread) return;
    if (!slashOpenRaw) { setSlashDismissed(false); return; }
    if (slashFetchedRef.current === thread.id) return;
    slashFetchedRef.current = thread.id;
    let alive = true;
    let settled = false;
    void act("piCommands", { threadId: thread.id, projectId: projectId || undefined })
      .then((res: { commands?: SlashCommand[] } | null) => {
        settled = true;
        if (!alive) return;
        setSlashCommands(Array.isArray(res?.commands) ? res.commands : []);
      })
      .catch(() => {
        settled = true;
        if (!alive) return;
        slashFetchedRef.current = "";
        setSlashCommands([]);
      });
    return () => { alive = false; if (!settled) slashFetchedRef.current = ""; };
  }, [thread?.id, slashOpenRaw, projectId, act, botThread]);
  const cockpitSlashCommands = useMemo<SlashCommand[]>(() => [
    { name: "help", description: t("chat.slash.help", "查看命令"), source: "cockpit" },
    { name: "project", description: t("chat.slash.project", "添加项目 [路径]"), source: "cockpit" },
    { name: "task", description: t("chat.slash.task", "新建任务 <标题>"), source: "cockpit" },
    { name: "view", description: t("chat.slash.view", "切换页面 <工作区/项目/统计/主机/设置>"), source: "cockpit" },
  ], [t]);
  const pluginSlashCommands = useMemo<SlashCommand[]>(() => {
    const names = new Map((state.plugins || []).map((p) => [p.id, p.manifest?.name || p.id]));
    return (state.pluginCommands || []).map((c) => ({
      name: c.route || c.id,
      description: `${names.get(c.pluginId) || c.pluginId} · ${c.description || c.title || ""}`,
      source: "plugin",
      pluginId: c.pluginId,
      commandId: c.id,
      route: c.route,
    }));
  }, [state.pluginCommands, state.plugins]);
  const slashItems = useMemo(() => {
    if (!slashMatch) return [];
    const q = slashMatch[1].toLowerCase();
    // Cockpit / 插件命令排在 pi 自带 skill 前面：插件多了以后不能把 / 菜单挤满只剩 skill；
    // 同名只留第一条（发送端也按同一优先级解析），避免看起来像两个入口在抢同一个命令。
    const all: SlashCommand[] = [...cockpitSlashCommands, ...pluginSlashCommands, ...slashCommands];
    const seen = new Set<string>();
    const out: SlashCommand[] = [];
    for (const c of all) {
      if (seen.has(c.name)) continue;
      if (q && !c.name.toLowerCase().includes(q) && !String(c.description || "").toLowerCase().includes(q)) continue;
      seen.add(c.name);
      out.push(c);
      if (out.length >= 24) break;
    }
    return out;
  }, [slashMatch?.[1], slashCommands, cockpitSlashCommands, pluginSlashCommands]);
  // `/` 弹层先列 pi 命令；内置命令来源为 builtin，其余为扩展 / 模板 / skill
  const slashOpen = Boolean(slashMatch) && !slashDismissed && slashItems.length > 0;
  useEffect(() => setSlashIndex(0), [slashMatch?.[1]]);
  const insertSlash = (cmd: SlashCommand) => {
    const next = `/${cmd.name} `;
    updateText(next);
    setSlashDismissed(true);
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };

  const mentionMatch = text.match(/@([a-zA-Z0-9_.-]*)$/);
  const mentionItems = useMemo(() => {
    if (!mentionMatch) return [];
    const query = mentionMatch[1].toLowerCase();
    return [
      ...state.agents.map((a) => ({ kind: "agent", alias: a.alias || a.name, label: a.name, note: isRunnable(a) ? (a.chatRuntime === "terminal" ? ` · ${t("chat.terminal", "终端")}` : "") : ` · ${t("chat.tag.notInstalledShort", "未安装")}` })),
      ...state.projects.map((p) => ({ kind: "project", alias: p.alias, label: p.name, note: "" })),
    ].filter((x) => x.alias.toLowerCase().startsWith(query));
  }, [mentionMatch?.[1], state.agents, state.projects]);
  const mentionOpen = mentionItems.length > 0 && !mentionDismissed;

  useEffect(() => setMentionIndex(0), [mentionMatch?.[1]]);

  const insertMention = (alias: string) => {
    const next = text.replace(/@([a-zA-Z0-9_.-]*)$/, `@${alias} `);
    updateText(next);
    setMentionDismissed(true);
    textRef.current?.focus();
  };

  const composerSelectionRef = useRef<{ value: string; start: number; end: number } | null>(null);
  const captureComposerSelection = () => {
    const el = textRef.current;
    const value = el?.value ?? text;
    composerSelectionRef.current = {
      value,
      start: el?.selectionStart ?? value.length,
      end: el?.selectionEnd ?? value.length,
    };
  };
  const appendMention = (alias: string) => {
    const el = textRef.current;
    const snap = composerSelectionRef.current;
    const base = snap?.value ?? el?.value ?? text;
    const rawStart = snap?.start ?? el?.selectionStart ?? base.length;
    const rawEnd = snap?.end ?? el?.selectionEnd ?? rawStart;
    const start = Math.max(0, Math.min(rawStart, base.length));
    const end = Math.max(start, Math.min(rawEnd, base.length));
    const before = base.slice(0, start);
    const after = base.slice(end);
    const pad = before && !/\s$/.test(before) ? " " : "";
    const token = `${pad}@${alias} `;
    composerSelectionRef.current = null;
    updateText(`${before}${token}${after}`);
    const caret = before.length + token.length;
    requestAnimationFrame(() => {
      const ta = textRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  };

  // 发送行为提示：让用户明确这一句会「派活 / 纠偏 / 记录」中的哪一种
  const firstMention = (text.match(/(?:^|\s)@([a-zA-Z0-9_.-]+)/)?.[1] || "").toLowerCase();
  // @ 目标优先于下拉选择：后端也是先解析 @别名
  const mentionedAgent = firstMention
    ? state.agents.find((a) => (a.alias || "").toLowerCase() === firstMention) || null
    : null;
  const mentionIsProject = Boolean(firstMention && state.projects.some((p) => (p.alias || "").toLowerCase() === firstMention));
  const fallbackAgent = agent ?? runnableAgents[0] ?? null;
  const dispatchAgent = mentionedAgent
    || (mentionIsProject && !isRunnable(fallbackAgent)
      ? runnableAgents.find((a) => a.projectId === projectId) || runnableAgents[0] || null
      : fallbackAgent);
  const queuedRun = todo ? state.runs.some((r) => r.todoId === todo.id && r.status === "queued") : false;
  const willRun = todo ? (!todo.confirmed && !active && !queuedRun) : true;
  const blocked = willRun && !isRunnable(dispatchAgent);
  /** 草稿会话一律是纯聊天：Chat 是对话面（对标 ZCode），发送不会建任务 / Mission */
  const pureChat = !todo;
  const activeChatRun = pureChat
    ? (globalState ?? state).runs.find((r) => r.threadId === thread?.id && !r.todoId && ["queued", "running", "waiting_input"].includes(r.status))
    : null;
  const baseMode: "dispatch" | "steer" | "queue" | "run" | "note" | "chat" =
    !todo
      ? "chat"
      : todo.confirmed
        ? "note"
        : active
          ? "steer"
          : queuedRun
            ? "queue"
            : "run";
  const sendLabel = botThread ? t("bot.send", "发送")
    : pureChat ? (activeChatRun ? t("chat.act.steer", "纠偏") : t("bot.send", "发送"))
      : blocked ? t("bot.send", "发送")
        : baseMode === "steer" ? t("chat.act.steer", "纠偏")
          : baseMode === "run" ? t("chat.act.sendAndRun", "发送并运行")
            : t("bot.send", "发送");
  const blockedReason = blocked
    ? (dispatchAgent ? (dispatchAgent.chatRuntime === "terminal" ? t("chat.blocked.notFound", "未检测到 {cli}").replace("{cli}", dispatchAgent.cli) : t("chat.blocked.terminalOnly", "「{cli}」仅终端可用").replace("{cli}", dispatchAgent.cli)) : t("chat.blocked.noAgent", "没有可用的 Agent"))
    : undefined;

  const placeholder = botThread
    ? t("chat.ph.bot", "回复机器人（它会用自己的口吻回答）…")
    : contexts.length
    ? t("chat.ph.context", "描述改动…")
    : !todo
      ? (sending || activeChatRun
        ? t("chat.ph.working", "继续输入以补充修改…")
        : displayMsgs.length
          ? t("chat.ph.idleFollowup", "输入后续修改…")
          : t("chat.ph.idleNew", "有什么可以帮你？@ 提及项目或 Agent，/ 快捷命令"))
      : todo.confirmed
        ? t("chat.ph.note", "仅记录…")
        : active
          ? t("chat.ph.steer", "输入纠正…")
          : t("chat.ph.input", "输入消息…");

  const project = state.projects.find((p) => p.id === scopeProjectId) ?? null;
  const gs = globalState || state;
  const progressTodo = (todoId: string) => gs.todos.find((t) => t.id === todoId) || null;
  const progressInScope = (todoId: string) => {
    const t = progressTodo(todoId);
    if (progressScope === "session") return Boolean(todo?.id && todoId === todo.id);
    if (progressScope === "project") {
      const pid = todo?.projectId || scopeProjectId || state.activeProjectId;
      return Boolean(t && (!pid || t.projectId === pid));
    }
    return true;
  };
  const progressRuns = (gs.runs || [])
    .filter((r) => ["queued", "running", "waiting_input"].includes(r.status) && progressInScope(r.todoId ?? ""))
    .sort((a, b) => (b.startedAt || b.createdAt || 0) - (a.startedAt || a.createdAt || 0));
  const progressReview = (gs.todos || [])
    .filter((t) => t.kind !== "chat" && t.status === "in_review" && !t.confirmed && progressInScope(t.id))
    .slice(0, 5);
  const progressTerminals = (gs.terminals || [])
    .filter((t) => t.status === "running" && (progressScope === "all" || (t.projectId && (t.projectId === (todo?.projectId || scopeProjectId || state.activeProjectId)))))
    .filter((t) => !progressRuns.some((r) => r.terminalId === t.id));
  const progressCount = progressRuns.length + progressReview.length + progressTerminals.length;

  const openGlobalTodo = (todoId: string) => {
    if (onOpenGlobal) onOpenGlobal(todoId);
    else onSelect(todoId);
  };
  const openGlobalTerminal = (t: { terminalId: string; cwd: string; title: string; taskId?: string | null }) => {
    requestTerminalAdopt({ terminalId: t.terminalId, cwd: t.cwd, title: t.title, taskId: t.taskId || undefined });
  };
  // 把连续的 tool / thought 收成一组，避免一屏都是工具气泡
  const chatItems = useMemo(() => {
    if (!displayMsgs.length) return [];
    // 冻结历史 + 尾段：流式只改最后一条 agent 正文，历史块不该每帧重建（ZCode 那份 spec 的「每帧派生成本」）
    let cut = 0;
    for (let i = displayMsgs.length - 1; i >= 0; i--) {
      const m = displayMsgs[i];
      if (m.role !== "tool" && m.kind !== "thought" && m.kind !== "approval") { cut = i; break; }
    }
    const history = displayMsgs.slice(0, cut);
    const tail = displayMsgs.slice(cut);
    const histLast = history[history.length - 1];
    const activeRunId = active?.id || "";
    // 历史段里某轮的过程组后面可能紧跟着尾段里的最终回复：把「尾段已有正文」的 run 传进去，
    // 否则历史缓存会把已完成的过程组误判为「后面没有结论」而默认展开。
    const tailRunHasAgentText = new Set(
      tail
        .filter((m) => m.runId && m.role === "agent" && m.kind !== "thought" && String(m.content || "").trim())
        .map((m) => m.runId as string),
    );
    const tailTextKey = [...tailRunHasAgentText].sort().join(",");
    const key = `${showTool ? 1 : 0}|${activeRunId}|${tailTextKey}|${history.length}|${histLast?.id || ""}:${histLast?.rev ?? ""}`;
    const cache = itemsCacheRef.current;
    let historyItems: ChatItem[];
    if (cache.key === key) historyItems = cache.items;
    else {
      historyItems = buildChatItems(history, showTool, "", activeRunId, tailRunHasAgentText).items;
      itemsCacheRef.current = { key, items: historyItems };
    }
    return historyItems.concat(buildChatItems(tail, showTool, histLast?.runId || "", activeRunId).items);
  }, [displayMsgs, showTool, active?.id]);
  const cn = coarseNow(now);

  // 跟随底部 / 未读计数 / 滚动记忆：与小龙共用同一份实现；TaskChat 自己用虚拟列表做 DOM 上界
  const chatScroll = useChatScroll({
    count: displayMsgs.length, contentKey: lastContent, streamKey: botDelta + (botBusy ? "1" : "0") + ":" + chatDelta.version,
    resetKey: thread?.id, windowed: false,
  });
  const { bodyRef, atBottom, unseen, onWheel: onChatWheel, jumpToBottom, stickToBottom, pauseStick, measure } = chatScroll;
  // 轮次级虚拟滚动：只挂载视口附近（overscan 6 块），测量真实高度回写；DOM 数量与历史长度无关
  const chatVirtualizer = useVirtualizer({
    count: chatItems.length,
    getScrollElement: () => bodyRef.current,
    estimateSize: (index) => estimateChatItemHeight(chatItems[index]),
    getItemKey: (index) => chatItems[index]?.key ?? index,
    overscan: 6,
    measureElement: (el) => el.getBoundingClientRect().height,
  });
  const jumpToMessage = (id: string) => {
    const idx = chatItems.findIndex((it) => it.key === id || (it.kind === "msg" && it.msg.id === id));
    pauseStick();
    if (idx >= 0) chatVirtualizer.scrollToIndex(idx, { align: "center" });
    const locate = (attempt = 0) => {
      const el = bodyRef.current?.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
      if (!el) {
        if (attempt < 6) requestAnimationFrame(() => locate(attempt + 1));
        return;
      }
      setFlashId(id);
      window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 900);
    };
    requestAnimationFrame(() => locate());
  };
  const renderChatItem = (item: ChatItem) => {
    if (item.kind === "run") return <RunDivider state={state} runId={item.runId} now={now} />;
    if (item.kind === "approval") return <ApprovalRow message={item.msg} now={cn} />;
    if (item.kind === "msg" && (item.msg.role === "plugin" || item.msg.kind === "plugin-card")) {
      const stored = item.msg.meta?.pluginCard;
      const card = stored || {
        id: item.msg.id,
        pluginId: String(item.msg.meta?.pluginId || ""),
        title: "插件消息",
        body: item.msg.content,
      };
      const plugin = (state.plugins || []).find((p) => p.id === card.pluginId);
      const pluginName = plugin?.manifest?.name || card.pluginId || "插件";
      return (
        <PluginChatCardView
          card={card}
          pluginName={pluginName}
          pluginSlug={plugin?.manifest?.slug || plugin?.manifest?.slug || ""}
          pluginIcon={plugin?.manifest?.icon || ""}
          installed={plugin ? plugin.enabled : true}
          act={act}
          threadId={thread?.id}
          todoId={thread?.todoId ?? null}
          projectId={scopeProjectId || projectId || null}
          root={previewRoot}
        />
      );
    }
    if (item.kind === "work") {
      return (
        <WorkFold
          item={item}
          now={cn}
          copiedId={copiedId}
          onCopy={onCopyMessage}
          onRetry={onRetryMessage}
          preview={preview}
          previewRoot={previewRoot}
          liveThoughtId={liveThoughtId}
        />
      );
    }
    const m = item.msg;
    return (
      <ChatMessage
        message={m}
        agentName={roleLabel(t, m.role, bot?.name || agent?.name)}
        now={cn}
        copied={copiedId === m.id}
        onCopy={onCopyMessage}
        onRetry={onRetryMessage}
        canRegenerate={!botThread && m.role === "agent" && m.id === lastAgentId && !active && !todo?.confirmed}
        onRegenerate={onRegenerateMessage}
        onEdit={botThread ? undefined : onEditMessage}
        flash={flashId === m.id}
        fileRoot={previewRoot}
        threadId={thread?.id}
        artifacts={artifactsByMessage.get(m.id)}
        ymfigPaths={m.role === "agent" ? [...ymfigOwnerByPath.entries()].filter(([, id]) => id === m.id).map(([p]) => p) : []}
      />
    );
  };

  /** 直接跳到该 Mission 的航母舞台；没有航母场景时按 Mission 角色建一个再跳 */
  const openCarrier = async () => {
    const projectId = todo?.projectId ?? state.activeProjectId ?? null;
    const mark = (sceneId: string | null | undefined) => window.dispatchEvent(new CustomEvent("harness:view", { detail: { view: "scene", sceneId: sceneId || null } }));
    const agentIds = new Set([mission?.agentId, ...delegations.map((d) => d.agentId)].filter(Boolean) as string[]);
    const carriers = (state.coordinationScenes ?? []).filter((s) => (s.projectId || null) === (projectId || null) && templateOf(s.template) === "carrier");
    // 同一个项目可能有好几个航母场景：优先选阵容就是这个 Mission 那几个 Agent 的那个
    const existing = carriers.find((s) => (s.config?.cast ?? []).some((member) => member.agentId && agentIds.has(member.agentId))) ?? carriers[0];
    if (existing) { mark(existing.id); return; }
    const cast = mission
      ? [
          { agentId: mission.agentId, role: "lead" as const, seat: null },
          ...delegations.map((d, index) => ({ agentId: d.agentId, role: "worker" as const, seat: index })),
        ]
      : [];
    const created = await act("coordinationSceneSave", {
      projectId,
      name: `${(mission?.title || todo?.title || t("chat.tag.task", "任务")).slice(0, 12)} · ${t("chat.act.launch", "看弹射")}`,
      template: "carrier",
      config: { cast, prefs: {} },
    });
    mark(created?.id ?? null);
  };

  const stop = async () => {
    // 纯聊天走 pi RPC 时没有 todo 级 active run，停止目标是 activeChatRun
    const target = active || activeChatRun;
    if (!target) return;
    if (confirmStop && !(await confirmDialog(t("chat.confirm.stopRunNow", "停止当前运行？")))) return;
    void act("stop", { runId: target.id });
  };

  const useDshAgent = async () => {
    if (!thread) return;
    const existing = workerRunnable[0];
    if (existing) { await act("setThreadAgent", { threadId: thread.id, agentId: existing.id }); return; }
    const created = await act("createAgent", { cli: "dsh", role: "worker", projectId }) as { id?: string } | null;
    if (created?.id) await act("setThreadAgent", { threadId: thread.id, agentId: created.id });
  };
  /** composer 执行器选择：pi = 内置 pi RPC；runtime:<cli> = 通用运行时；__new:<cli> 兼容旧入口 */
  const switchAgent = async (value: string) => {
    if (!thread || !value) return;
    if (value === "pi" || value.startsWith("runtime:")) {
      await act("setThreadAgent", { threadId: thread.id, agentId: value });
      return;
    }
    if (value.startsWith("__new:")) {
      const cli = value.slice(6);
      const created = await act("createAgent", { cli, role: "worker", projectId }) as { id?: string } | null;
      if (created?.id) await act("setThreadAgent", { threadId: thread.id, agentId: created.id });
      return;
    }
    await act("setThreadAgent", { threadId: thread.id, agentId: value });
  };

  const cycleThinking = (): boolean => {
    const opts = piOptsRef.current;
    if (!thread || !opts) return false;
    const levels = opts.levels || [];
    if (levels.length < 2) return false;
    const cur = opts.thinking || levels[0];
    const idx = Math.max(0, levels.indexOf(cur));
    const next = levels[(idx + 1) % levels.length];
    const prev = opts;
    const tid = thread.id;
    const optimistic = { ...opts, thinking: next };
    piOptsRef.current = optimistic;
    setPiOpts(optimistic);
    void act("piSetThinking", { threadId: tid, level: next }).then((res) => {
      if (res == null && activeThreadIdRef.current === tid) {
        piOptsRef.current = prev;
        setPiOpts(prev);
      }
    });
    return true;
  };

  /** 历史会话 + 全局进展：并进「会话与进展」菜单——同一行不放第二个 ⋯ */
  const chatOverflowMenu = (
    <>
    {historyThreads.length > 1 && (
      <>
        <div className="row-menu-label">{t("chat.menu.history", "历史会话")}</div>
        {historyThreads.slice(0, 8).map((item) => {
          const itemTodo = item.todoId ? state.todos.find((t) => t.id === item.todoId) ?? null : null;
          return (
            <button
              key={item.id}
              className={item.id === thread?.id ? "on" : ""}
              title={itemTodo?.title || item.title || t("chat.newTask", "新任务")}
              onClick={() => onOpenThread?.(item.id)}
            >
              <span className="row-menu-title">{itemTodo ? `${itemTodo.key} ` : ""}{itemTodo?.title || item.title || t("chat.newTask", "新任务")}</span>
              <span className="row-menu-hint">{threadMsgCounts[item.id] || 0} 条</span>
            </button>
          );
        })}
      </>
    )}
    <button onClick={() => setProgressOpen((v) => !v)} title={t("chat.progress.hint", "所有项目 / 终端的全局进展")}>
      {progressOpen ? t("chat.progress.hide", "收起全局进展") : `${t("chat.progress.title", "全局进展")}${progressCount > 0 ? ` ${progressCount}` : ""}`}
    </button>
      </>
    );

  const greeting = greetingKeyForHour(new Date().getHours());
  const piSession = thread?.agentSession?.agent === "pi" ? thread.agentSession : null;
  const piModelPicker = thread && piSession && piOpts ? (
    <ComposerModelPicker
      model={piOpts.model}
      models={(piOpts.models || []).map((m) => ({ provider: m.provider, id: m.id, name: m.name }))}
      levels={piOpts.levels || []}
      thinking={piOpts.thinking}
      levelLabel={(level) => PI_THINKING_LABEL[level] || level}
      placeholder={t("chat.model.select", "选择模型")}
      disabled={sending}
      onSelectModel={async (m) => {
        const tid = thread.id;
        const res = await act("piSetModel", { threadId: tid, provider: m.provider, id: m.id });
        if (res == null || activeThreadIdRef.current !== tid) return;
        setPiOpts((cur) => (cur ? { ...cur, model: { provider: m.provider, id: m.id, name: m.name } } : cur));
        const fresh = await act("piOptions", { threadId: tid });
        if (fresh?.pi && activeThreadIdRef.current === tid) setPiOpts(fresh as never);
      }}
      onSelectThinking={async (level) => {
        const tid = thread.id;
        const res = await act("piSetThinking", { threadId: tid, level });
        if (res == null || activeThreadIdRef.current !== tid) return;
        setPiOpts((cur) => (cur ? { ...cur, thinking: level } : cur));
      }}
      onFocusInput={() => textRef.current?.focus()}
      openSignal={modelMenuSignal}
      onOpened={() => setPlusMenuCloseSignal((n) => n + 1)}
      closeSignal={modelMenuCloseSignal}
      scopeKey={thread.id}
    />
  ) : null;
  const fallbackModelPicker = thread && showModelPicker && !botThread && !thread.agentSession ? (
    <ComposerModelPicker
      model={thread.model
        ? (() => {
          const hit = modelCatalog.models.find((m) => m.value === thread.model);
          return { provider: hit?.group || "", id: thread.model, name: hit?.name || thread.model };
        })()
        : null}
      models={modelCatalog.models.map((m) => ({ provider: m.group || "", id: m.value, name: m.name }))}
      levels={[]}
      placeholder={`${t("chat.model.default", "默认")}${state.settings?.model ? ` · ${state.settings.model}` : ""}`}
      disabled={Boolean(active) || sending}
      onSelectModel={async (m) => {
        await act("setThreadModel", { threadId: thread.id, model: m.id, modelName: m.name });
      }}
      onFocusInput={() => textRef.current?.focus()}
    />
  ) : null;
  const modelPicker = piModelPicker || fallbackModelPicker;
  const piSessionTag = thread && piSession && !piOpts ? (
    <span className="ds-tag" title={`pi 会话 · ${piSession.id}`}>pi · {piSession.id.slice(0, 8)}</span>
  ) : null;
  const plusContextItems = [
    ...state.projects.slice(0, 4).map((p) => {
      const alias = p.alias || p.name;
      return {
        id: `project:${p.id}`,
        label: `@${alias}`,
        hint: `${t("chat.plus.projectHint", "项目")} · ${p.name}`,
        onClick: () => appendMention(alias),
      };
    }),
    ...state.agents.slice(0, 4).map((a) => ({
      id: `agent:${a.id}`,
      label: `@${a.alias || a.name}`,
      hint: `${t("chat.plus.agentHint", "Agent")} · ${a.name}`,
      onClick: () => appendMention(a.alias || a.name),
    })),
  ].slice(0, 8);
  const plusSections: ComposerPlusSection[] = [
    {
      id: "add",
      title: t("chat.plus.add", "添加"),
      items: [{
        id: "attach",
        label: t("chat.plus.attach", "附件…"),
        hint: t("chat.plus.attachHint", "文本文件 ≤3"),
        disabled: files.length >= 3,
        onClick: () => { void pickFiles(); },
      }],
    },
    ...(plusContextItems.length ? [{
      id: "context",
      title: t("chat.plus.context", "上下文"),
      items: plusContextItems,
    }] : []),
    {
      id: "view",
      title: t("chat.plus.view", "视图"),
      items: [
        { id: "tool", label: showTool ? t("chat.menu.toolHide", "隐藏工具与思考") : t("chat.menu.toolShow", "显示工具与思考"), onClick: () => setShowTool((v) => !v) },
        { id: "find", label: t("chat.menu.find", "在对话里查找…（⌘F）"), onClick: () => setSearchOpen(true) },
        { id: "copy", label: t("chat.menu.copyAll", "复制整段对话（Markdown）"), disabled: !msgs.length, onClick: () => { void copyTranscript(); } },
      ],
    },
  ];
  const suggestionButtons = !todo && !botThread && (runnableAgents.length > 0 || piAvailable) && displayMsgs.length === 0 && !sending && !activeChatRun ? (
    <div className="chat-draft-suggestions">
      <div className="chat-suggestions">
        <button className="chat-suggestion" title={t("chat.sug.implHint", "描述目标，Agent 直接开工")} onClick={() => applyDraft(t("chat.sug.implPrompt", "帮我实现 "))}>
          <b>{t("chat.sug.impl", "实现功能")}</b><span>{t("chat.sug.implHint", "描述目标，Agent 直接开工")}</span>
        </button>
        <button className="chat-suggestion" title={t("chat.sug.reviewHint", "看 diff、找风险、给修改建议")} onClick={() => applyDraft(t("chat.sug.reviewPrompt", "审查这段改动："))}>
          <b>{t("chat.sug.review", "审查改动")}</b><span>{t("chat.sug.reviewHint", "看 diff、找风险、给修改建议")}</span>
        </button>
        <button className="chat-suggestion" title={t("chat.sug.testHint", "跑起来，失败项逐个修")} onClick={() => applyDraft(t("chat.sug.testPrompt", "运行测试并修复失败："))}>
          <b>{t("chat.sug.test", "运行测试")}</b><span>{t("chat.sug.testHint", "跑起来，失败项逐个修")}</span>
        </button>
        <button className="chat-suggestion" title={t("chat.sug.clarifyHint", "拆目标、验收和涉及模块")} onClick={() => applyDraft(t("chat.sug.clarifyPrompt", "先帮我理一下这个任务："))}>
          <b>{t("chat.sug.clarify", "先理清楚")}</b><span>{t("chat.sug.clarifyHint", "拆目标、验收和涉及模块")}</span>
        </button>
        <button className="chat-suggestion" title={t("chat.sug.pptHint", "先出大纲，再并发生成可编辑的 .pptx")} onClick={() => applyDraft(t("chat.sug.pptPrompt", "制作一份演示文稿："))}>
          <b>{t("chat.sug.ppt", "PPT 制作")}</b><span>{t("chat.sug.pptHint", "结构化大纲 · 原生 .pptx")}</span>
        </button>
      </div>
    </div>
  ) : null;

  return (
    <section className={`chat-pane${embedded ? " is-embedded" : ""}${maximized ? " pane-max-target" : ""}`} tabIndex={0} aria-label="Chat">
      {/* 嵌入终端窗格时不再有自己的 chrome：区域名、历史会话、全局进展都并进窗格顶栏那一行 */}
      {!embedded && (
        <div className="pane-head" onDoubleClick={(event) => { if (!(event.target as HTMLElement).closest("button")) onToggleMaximize?.(); }}>
          <span>Chat</span>
          <div className="row gap6">
            {chatOverflowMenu}
            {onToggleMaximize && (
              <button className="pane-collapse" title={maximized ? t("chat.act.restoreEsc", "还原（Esc）") : t("chat.act.maximize", "最大化")} aria-label={maximized ? t("chat.act.restoreChat", "还原 Chat") : t("chat.act.maximizeChat", "最大化 Chat")} onClick={onToggleMaximize}>
                {maximized ? <PanelRestoreIcon size={14} /> : <PanelExpandIcon size={14} />}
              </button>
            )}
            {onCollapse && (
              <button className="pane-collapse" title={t("chat.act.collapseChat", "收起 Chat")} aria-label={t("chat.act.collapseChat", "收起 Chat")} aria-expanded={true} onClick={onCollapse}>
                <ChevronDownIcon size={14} className="rot-180" />
              </button>
            )}
          </div>
        </div>
      )}

      {progressOpen && (
        <div className="chat-progress">
          <div className="chat-progress-head">
            <span>{t("chat.progress.title", "全局进展")}</span>
            <div className="seg">
              {([["session", "当前会话"], ["project", "当前项目"], ["all", "所有项目"]] as const).map(([id, label]) => (
                <button key={id} className={progressScope === id ? "on" : ""} onClick={() => setProgressScope(id)}>{t("chat.progress." + id, label)}</button>
              ))}
            </div>
          </div>
          <div className="chat-progress-list">
            {progressRuns.slice(0, 8).map((run) => {
              const itemTodo = run.todoId ? progressTodo(run.todoId) : null;
              const a = agentOf(gs.agents, run.agentId);
              return (
                <div key={run.id} className="chat-progress-row">
                  <button className="progress-main" onClick={() => run.todoId && openGlobalTodo(run.todoId)} title={itemTodo?.title || run.todoId || t("chat.explore.run", "探索运行")}>
                    <span className={`dot ${run.status === "waiting_input" ? "amber" : run.status === "queued" ? "slate" : "green"}`} />
                    <span className="ellipsis">{itemTodo ? `${itemTodo.key} ${itemTodo.title}` : `${t("chat.explore.explore", "探索")} · ${run.id}`}</span>
                    <em>{a?.name || "Agent"} · {RUN_STATUS[run.status] || run.status} · {duration(run, now)}</em>
                  </button>
                  <span className="row gap4">
                    {run.terminalId && <button className="link tiny" onClick={() => openGlobalTerminal({ terminalId: run.terminalId!, cwd: itemTodo?.cwd || run.cwd || "", title: itemTodo?.title || t("chat.terminal", "终端"), taskId: run.todoId })}>{t("chat.terminal", "终端")}</button>}
                    <button className="link tiny" onClick={async () => { if (!confirmStop || await confirmDialog(t("chat.confirm.stopRun", "停止这个运行？"))) void act("stop", { runId: run.id }); }}>{t("bot.stop", "停止")}</button>
                  </span>
                </div>
              );
            })}
            {progressTerminals.slice(0, 6).map((term) => {
              const a = agentOf(gs.agents, term.agentId);
              return (
                <div key={term.id} className="chat-progress-row">
                  <button className="progress-main" onClick={() => openGlobalTerminal({ terminalId: term.id, cwd: term.cwd, title: term.title })} title={term.cwd}>
                    <span className="dot green" />
                    <span className="ellipsis">{term.title || t("chat.terminal", "终端")}</span>
                    <em>{a?.name || t("chat.runNoTask", "未绑定任务")} · {t("chat.runState.running", "运行中")} · {timeAgo(term.createdAt, now)}{t("chat.ago", "前")}</em>
                  </button>
                  <span className="row gap4">
                    <button className="link tiny" onClick={() => openGlobalTerminal({ terminalId: term.id, cwd: term.cwd, title: term.title })}>{t("chat.act.open", "打开")}</button>
                    <button className="icon-btn" title={t("chat.act.killHint", "结束进程（不可恢复）")} aria-label={t("chat.act.kill", "结束进程")} onClick={() => void window.harness.closeTerminal(term.id)}><XIcon size={14} /></button>
                  </span>
                </div>
              );
            })}
            {progressReview.map((item) => (
              <div key={item.id} className="chat-progress-row">
                <button className="progress-main" onClick={() => openGlobalTodo(item.id)}>
                  <span className="dot amber" />
                  <span className="ellipsis">{item.key} {item.title}</span>
                  <em>{t("chat.state.review", "待确认")}</em>
                </button>
                <button className="link tiny" onClick={() => openGlobalTodo(item.id)}>{t("chat.act.open", "打开")}</button>
              </div>
            ))}
            {progressCount === 0 && <div className="chat-progress-empty">{t("chat.progress.empty", "这个范围没有运行中或待处理的事项。")}</div>}
          </div>
        </div>
      )}

      {!thread ? (
        <div className="chat-empty-inline">
          <span className="inline-empty">{t("chat.empty.noThread", "还没有会话。新建一个，或点一条任务回到它的对话。")}</span>
          <button className="btn tiny" onClick={onNewThread} title={t("chat.act.newThreadHint", "新建会话（⌘N）")}>{t("chat.act.newThread", "新建会话")}</button>
        </div>
      ) : (
        <>
          <div className="thread-bar">
            {/* 嵌在终端窗格里时，窗格标签已经写了「对话」：这里不再重复一遍标题（同一事实只写一次） */}
            {!chatFace && <div className="thread-title-row">
              <span
                className={`thread-dot ${botThread ? "running" : todo ? STATUS[todo.status].cls : "todo"}`}
                title={botThread ? t("chat.tag.botThread", "机器人会话") : todo ? (todo.confirmed ? t("chat.tag.confirmed", "已确认") : STATUS[todo.status].label) : t("chat.tag.draft", "草稿")}
              />
              <span className="thread-title" title={todo?.title ?? thread.title}>{todo?.title ?? (thread.agentSession ? thread.title : chatFace ? t("chat.paneChat", "对话") : thread.title)}</span>
              {active && <span className="run-live tiny">{duration(active, now)}</span>}
            </div>}
            <div className="ds-chat-tabs" role="tablist" aria-label={t("chat.tabs.label", "会话视图")}>
              <button role="tab" aria-selected={chatTab === "chat"} className={chatTab === "chat" ? "on" : ""} onClick={() => setChatTab("chat")}>{t("chat.tab.chat", "对话")}</button>
              <button role="tab" aria-selected={chatTab === "trajectory"} className={chatTab === "trajectory" ? "on" : ""} onClick={() => setChatTab("trajectory")}>{t("chat.tab.trajectory", "轨迹")}</button>
            </div>
            <div className="thread-meta">
              {mission && (
                <button className="link tiny" onClick={() => void openCarrier()} title={t("chat.act.launchHint", "在航母舞台上看这个 Mission 的弹射起飞")}>{t("chat.act.launch", "看弹射")}</button>
              )}
              {activeRuns.length > 1 ? (
                <>
                  <select className="composer-select" value={active?.id || ""} onChange={(e) => setSteerRunId(e.target.value)} title={t("chat.act.steerTarget", "选择这次纠偏的目标 Agent")}>
                    {activeRuns.map((r) => <option key={r.id} value={r.id}>{agentOf(state.agents, r.agentId)?.name || r.agentId}</option>)}
                  </select>
                  <button className="link composer-stop" onClick={stop}>{t("bot.stop", "停止")}</button>
                </>
              ) : (active || activeChatRun) ? (
                <button className="link composer-stop" onClick={stop} title={t("chat.act.stopHint", "停止当前回复 / 运行")}>{t("bot.stop", "停止")}</button>
              ) : null}
              {botBusy && botThread && (
                <button className="link composer-stop" onClick={() => void act("botCancel", { botId: botThread })}>{t("bot.stop", "停止")}</button>
              )}
              <RowMenu title={t("chat.more.sessions", "会话与进展")}>
                {chatOverflowMenu}
                <div className="row-menu-label">{t("chat.menu.current", "当前会话")}</div>
                {botThread && onOpenBotSettings && (
                  <button onClick={onOpenBotSettings}>{t("chat.act.botSettings", "配置机器人")}</button>
                )}
                {!thread.todoId && (
                  <button
                    className="danger"
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: t("chat.confirm.deleteThread", "删除这个会话？"),
                        desc: t("chat.confirm.deleteThreadDesc", "消息与已结束的运行记录会一起删掉；磁盘上的 agent 会话文件不动。"),
                        ok: t("chat.act.delete", "删除"),
                      });
                      if (!ok) return;
                      try {
                        await act("deleteThread", { id: thread.id });
                        onNewThread();
                      } catch (err) {
                        window.dispatchEvent(new CustomEvent("harness:toast", { detail: String((err as Error)?.message || err) }));
                      }
                    }}
                  >{t("chat.act.deleteThread", "删除会话")}</button>
                )}
                <div className="row-menu-info">
                  {todo && <div><span>{t("chat.info.task", "任务")}</span><em className="mono">{todo.key}</em></div>}
                  <div><span>{t("chat.info.scope", "作用域")}</span><em>{botThread ? t("chat.tag.bot", "机器人") : scopeProjectId ? project?.name ?? t("chat.tag.project", "项目") : t("chat.tag.global", "全局")}</em></div>
                  {agent && <div><span>Agent</span><em>{agent.alias || agent.name}</em></div>}
                  {thread.modelName && <div><span>{t("chat.info.model", "模型")}</span><em>{thread.modelName}</em></div>}
                  <div><span>{t("chat.info.state", "状态")}</span><em>{active ? t("chat.runState.running", "运行中") : last ? RUN_STATUS[last.status] ?? last.status : t("chat.runState.idle", "未运行")}</em></div>
                </div>
              </RowMenu>
            </div>
          </div>

          {mission && (
            <div className={`mission-dock${missionOpen ? "" : " is-collapsed"}`}>
              <MissionOverview
                mission={mission}
                plan={latestPlan}
                delegations={delegations}
                state={state}
                act={act}
                onOpenThread={onOpenThread}
                open={missionOpen}
                onToggle={toggleMission}
              />
            </div>
          )}

          {chatTab === "trajectory" && (
            <div className="ds-trajectory-host">
              <TrajectoryView records={trajectory} onJump={jumpToRun} unit={t("chat.unit.segment", "段")} />
            </div>
          )}
          {chatTab === "chat" && (() => {
            // 「看起来是空的」有三种：真没聊过 / 只有系统事件 / 全被「隐藏工具与思考」收起来了。
            // 第三种最坑：会话有 100 多步工具调用，界面上却只剩两条分隔线。
            const talk = displayMsgs.some((m) => (m.role === "user" || m.role === "agent") && m.kind !== "thought" && String(m.content || "").trim());
            if (talk) return null;
            const steps = displayMsgs.filter((m) => m.role === "tool" || m.kind === "thought").length;
            if (steps > 0 && !showTool) {
              return (
                <div className="chat-empty-hint">
                  <span className="inline-empty">这段会话有 {steps} 步工具与思考，现在收起着；{t("chat.empty.noConclusion", "没有文字结论")}{todo ? t("chat.empty.detailHint", "，任务说明和验收在「任务详情」标签里") : ""}。</span>
                  <button className="btn tiny" title={t("chat.act.showToolHint", "展开工具调用与思考过程")} onClick={() => setShowTool(true)}>{t("chat.menu.toolShow", "显示工具与思考")}</button>
                </div>
              );
            }
            if (steps > 0) return null;
            return (
              <div className="chat-empty-hint">
                <span className="inline-empty">
                  {todo ? <>{t("chat.empty.noRecord", "还没有对话记录")} · <span className="faint">{todo.key}</span> {t("chat.empty.detailIn", "的说明与验收在")}</> : t("chat.empty.noRecord", "还没有对话记录")}
                </span>
                {todo && (
                  <button className="link tiny" title={t("chat.act.taskDetailHint", "看任务的描述 / 验收 / 环境 / 产物")} onClick={() => window.dispatchEvent(new Event("harness:task-detail"))}>{t("chat.act.taskDetail", "任务详情")}</button>
                )}
                <span className="faint tiny">{t("chat.empty.startBelow", "· 在下面说一句就开始")}</span>
              </div>
            );
          })()}

          {focusRun && (focusRun.result || focusRun.error) && (
            <RunFocusCard
              run={focusRun}
              todo={todo}
              onOpenTerminal={openGlobalTerminal}
              onClose={onClearFocusRun}
              onRetry={todo && !todo.confirmed && !active ? () => void regenerate() : undefined}
            />
          )}

          <div className="chat-body-wrap">
            {searchOpen && (
              <div className="chat-search" role="search">
                <input
                  autoFocus
                  className="chat-search-input"
                  value={searchQ}
                  placeholder={t("bot.search.placeholder", "在对话里查找…")}
                  aria-label={t("bot.search.label", "在对话里查找")}
                  onChange={(e) => setSearchQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { e.preventDefault(); setSearchOpen(false); }
                    if (e.key === "Enter" && searchHits[0]) { e.preventDefault(); jumpToMessage(searchHits[0].id); }
                  }}
                />
                <span className="chat-search-count">{searchQ.trim() ? `${searchHits.length} ${t("chat.unit.items", "条")}` : ""}</span>
                {searchHits.length > 0 && (
                  <div className="chat-search-hits">
                    {searchHits.map((hit) => (
                      <button key={hit.id} className="chat-search-hit" onClick={() => jumpToMessage(hit.id)}>
                        <span className="ds-tag">{hit.role === "user" ? t("chat.role.me", "我") : hit.role === "agent" ? "Agent" : t("chat.role.system", "系统")}</span>
                        <span className="ellipsis">{hit.text}</span>
                      </button>
                    ))}
                  </div>
                )}
                <button className="icon-btn" title={t("bot.search.close", "关闭查找")} aria-label={t("bot.search.close", "关闭查找")} onClick={() => { setSearchOpen(false); setSearchQ(""); }}>
                  <XIcon size={14} />
                </button>
              </div>
            )}
            <div
              className="chat-scroll"
              ref={bodyRef}
              tabIndex={0}
              onScroll={measure}
              onWheel={onChatWheel}
              onKeyDown={onChatKeyDown}
            >
              {chatItems.length > 0 && (
                <div className="chat-vlist" style={{ height: `${chatVirtualizer.getTotalSize()}px` }}>
                  {chatVirtualizer.getVirtualItems().map((vrow) => {
                    const item = chatItems[vrow.index];
                    if (!item) return null;
                    return (
                      <div
                        key={item.key}
                        data-index={vrow.index}
                        ref={chatVirtualizer.measureElement}
                        className="chat-vitem"
                        style={{ transform: `translateY(${vrow.start}px)` }}
                      >
                        {renderChatItem(item)}
                      </div>
                    );
                  })}
                </div>
              )}
              {active && ["running", "waiting_input", "waiting_plan", "waiting_children"].includes(active.status) && chatItems.length > 0 && (
                <LiveStatus
                  run={active}
                  steps={liveSteps}
                  now={now}
                />
              )}
              {/* 机器人会话：先用本地气泡把这一轮显出来，不等整轮跑完（真实消息落库后再由 state 接管） */}
              {botThread && (botPending || botBusy) && (
                <>
                  {botPending && (
                    <div className="ds-user">
                      <div className="ds-bubble">{botPending}</div>
                    </div>
                  )}
                  {botBusy && (
                    <div className="ds-assistant">
                      <div className="ds-assistant-body">
                        {botDelta ? <RichText text={botDelta} /> : <span className="ds-shimmer">正在回复…</span>}
                        {botTool && <span className="ds-stream-note">{t("chat.streamUsing", "正在{act} · {tool}").replace("{act}", familyLabelOfTool(t, botTool)).replace("{tool}", toolHumanName(t, botTool))}</span>}
                      </div>
                    </div>
                  )}
                </>
              )}
              {msgs.length === 0 && (
                <div className="chat-empty">
                  <div className="chat-empty-mark"><SparkleIcon size={14} /></div>
                  {botThread ? (
                    <>
                      <b>{t("chat.empty.noTurns", "还没有回合")}</b>
                      <p>{t("chat.empty.noTurnsHint", "先在右侧面板跑一次决策。")}</p>
                    </>
                  ) : todo ? (
                    <>
                      <b>{t("chat.empty.noMsg", "还没有消息")}</b>
                      <p>{t("chat.empty.addBelow", "在下面补充信息、纠偏或追问。")}</p>
                    </>
                  ) : (
                    <>
                      <b>{t(greeting[0], greeting[1])}</b>
                      <p>{t("chat.empty.greetHint", "描述你想做的事，也可以直接开始聊天")}</p>
                    </>
                  )}
                </div>
              )}
            </div>
            {!atBottom && (
              <button className="chat-jump" onClick={jumpToBottom}>
                {unseen > 0 ? `${unseen} ${t("chat.newMsg", "条新消息")}` : t("chat.jumpBottom", "回到底部")} ↓
              </button>
            )}
          </div>

          {files.length > 0 && (
            <div className="ds-attach-row">
              {files.map((f) => (
                <span className="ds-attach" key={f.path} title={f.path}>
                  <span className="ellipsis">{f.name}</span>
                  <button className="ds-attach-x" title={t("chat.attach.remove", "移除附件")} aria-label={`${t("chat.attach.remove", "移除附件")} ${f.name}`} onClick={() => setFiles((prev) => prev.filter((x) => x.path !== f.path))}>
                    <XIcon size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <ChatComposer
            value={text}
            onChange={updateText}
            onSend={() => void send()}
            inputRef={textRef}
            placeholder={placeholder}
            enterToSend={enterToSend}
            sending={sending}
            sendDisabled={!text.trim()}
            sendTitle={blockedReason ?? `${sendLabel} · ${enterToSend ? t("chat.sendHint.enter", "Enter 发送 / Shift+Enter 换行") : t("chat.sendHint.meta", "⌘Enter 发送")}`}
            sendLabel={blockedReason ?? sendLabel}
            sendClassName={`mode-${baseMode}`}
            before={<>
            {slashOpen && (
              <div className="mention-pop slash-pop" role="listbox" aria-label={t("chat.slash.label", "斜杠命令")}>
                {slashItems.map((c, i) => (
                  <button
                    key={`${c.source || ""}:${c.name}`}
                    role="option"
                    aria-selected={i === slashIndex}
                    className={i === slashIndex ? "on" : ""}
                    onMouseEnter={() => setSlashIndex(i)}
                    onMouseDown={(e) => { e.preventDefault(); insertSlash(c); }}
                  >
                    <span className="mono">/{c.name}</span>
                    <span className="tiny muted ellipsis">{c.description || c.source || ""}</span>
                  </button>
                ))}
              </div>
            )}
            {mentionOpen && (
              <div className="mention-pop">
                {mentionItems.slice(0, 8).map((m, i) => (
                  <button
                    key={m.kind + m.alias}
                    className={i === mentionIndex ? "on" : ""}
                    onMouseEnter={() => setMentionIndex(i)}
                    onMouseDown={(e) => { e.preventDefault(); insertMention(m.alias); }}
                  >
                    <span className="mono">@{m.alias}</span>
                    <span className="tiny muted">{m.kind === "project" ? t("chat.mention.projectAgent", "项目 → agent") : "agent"} · {m.label}{m.note}</span>
                  </button>
                ))}
              </div>
            )}
            {contexts.length > 0 && (
              <div className="composer-ctx-list">
                {contexts.map((ctx) => (
                  <div className="composer-ctx" key={`${ctx.kind}:${ctx.pluginId || ""}:${ctx.viewId || ""}:${ctx.selector}`}>
                    <span className="ctx-tag">{ctx.pluginId ? t("chat.tag.pluginElement", "插件元素") : t("chat.tag.element", "元素")}</span>
                    <span className="mono ellipsis" title={ctx.selector}>{ctx.label || ctx.selector}</span>
                    <span className="tiny faint mono">
                      {ctx.source?.file ? `${ctx.source.file}${ctx.source.line ? `:${ctx.source.line}` : ""}` : ctx.tag}
                    </span>
                    <button className="link" onClick={() => onRemoveContext?.(ctx)}>{t("chat.act.remove", "移除")}</button>
                  </div>
                ))}
              </div>
            )}
            {agent && !agentRunnable && (
              <div className="composer-warn">
                <span className="dot amber" />
                <span className="ellipsis">{agent.name} {t("chat.warn.terminalOnly", "只在终端里跑")}</span>
                {chatFace && (
                  <button className="link" onClick={() => window.dispatchEvent(new Event("harness:terminal-tab"))}>{t("chat.act.toTerminal", "切到终端继续")}</button>
                )}
                <button className="link" onClick={() => void useDshAgent()}>{t("chat.act.switchDsh", "换用 dsh")}</button>
              </div>
            )}
            {!todo && agent && agent.chatRuntime === "terminal" && (
              <div className="composer-warn">
                <span className="dot amber" />
                <span className="ellipsis">{agent.alias || agent.name} · {t("chat.warn.terminalAgent", "终端 Agent，发送后会在终端里打开")}</span>
                {piAvailable && <button className="link" onClick={() => void switchAgent("pi")}>{t("chat.act.switchPi", "切换 pi")}</button>}
              </div>
            )}
            {hostOffline && (
              <div className="composer-warn">
                <span className="dot red" />
                <span className="ellipsis">{agent?.name} {t("chat.warn.hostOffline", "主机离线")}</span>
                {localHost && localHost.id !== agentHost?.id && (
                  <button className="link" onClick={() => void act("setAgentHost", { agentId: agent!.id, hostId: localHost.id })}>{t("chat.act.useLocal", "改用本机")}</button>
                )}
              </div>
            )}
            </>}
            chips={<>
                {botThread ? (
                  <>
                    <span className="ds-tag" title={t("chat.tag.botHint", "机器人会话：它用自己的记忆与人格回答")}><BotIcon size={11} /> {t("chat.tag.bot", "机器人")}</span>
                  </>
                ) : (
                <>
                <ComposerPlusMenu
                  sections={plusSections}
                  disabled={sending}
                  onOpen={() => { setModelMenuCloseSignal((n) => n + 1); captureComposerSelection(); }}
                  onFocusInput={() => textRef.current?.focus()}
                  closeSignal={plusMenuCloseSignal}
                  scopeKey={thread.id}
                />
                {!todo ? (
                  <>
                    {runtimeOptions.length > 0 && (
                      <select
                        className="composer-select agent-select"
                        value={currentRuntime}
                        disabled={Boolean(active) || sending || Boolean(activeChatRun)}
                        title={t("chat.pick.runtime", "选择执行器")}
                        aria-label={t("chat.pick.runtime", "选择执行器")}
                        onChange={(e) => void switchAgent(e.target.value)}
                      >
                        {runtimeOptions.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                        {currentRuntime && !runtimeOptions.some((o) => o.value === currentRuntime) && (
                          <option value={currentRuntime}>{currentRuntime.replace(/^runtime:/, "")}</option>
                        )}
                      </select>
                    )}
                    {currentRuntime === "runtime:dsh" && (
                      <select
                        className={`composer-select mode-select${(thread.permission || "ask") === "full-access" ? " warn" : ""}`}
                        value={thread.permission || "ask"}
                        disabled={Boolean(active) || sending || Boolean(activeChatRun)}
                        title={t("chat.pick.mode", "执行模式")}
                        aria-label={t("chat.pick.mode", "执行模式")}
                        onChange={async (e) => {
                          const next = e.target.value === "full-access" ? "full-access" : "ask";
                          if (next === (thread.permission || "ask")) return;
                          if (next === "full-access") {
                            const ok = await confirmDialog({
                              title: t("chat.mode.confirmTitle", "切换到自主模式？"),
                              desc: t("chat.mode.confirmDesc", "这个对话不再逐条确认，可随时切回。"),
                              ok: t("chat.mode.confirmOk", "开启"),
                            });
                            if (!ok) return;
                          }
                          await act("setThreadPermission", { threadId: thread.id, permission: next });
                        }}
                      >
                        <option value="ask">{t("chat.mode.ask", "逐条确认")}</option>
                        <option value="full-access">{t("chat.mode.auto", "自主模式")}</option>
                      </select>
                    )}
                  </>
                ) : state.agents.length > 0 ? (
                  <select
                    className="composer-select"
                    value={agentId}
                    disabled={Boolean(active) || Boolean(mission)}
                    title={mission ? t("chat.pick.missionLocked", "Mission 由主管继续；不能切换到普通 Agent") : t("chat.pick.agent", "选择 Agent")}
                    onChange={(e) => void act("setThreadAgent", { threadId: thread.id, agentId: e.target.value })}
                  >
                    {state.agents.map((a) => (
                      <option
                        key={a.id}
                        value={a.id}
                        disabled={!isRunnable(a) || (!!todo && !mission && a.role === "supervisor") || (!!mission && a.role !== "supervisor")}
                      >
                        {a.role === "supervisor" ? "✦ " : ""}{a.alias || a.name}{isRunnable(a) ? (a.chatRuntime === "terminal" ? t("chat.tag.terminal", "（终端）") : "") : t("chat.tag.notInstalled", "（未安装）")}
                      </option>
                    ))}
                  </select>
                ) : dshAvailable ? (
                  <button className="composer-link" onClick={() => void useDshAgent()} title={t("chat.act.createDshHint", "创建 dsh Agent 并用于当前会话")}>{t("chat.noAgent", "未检测到 Agent")} · dsh</button>
                ) : (
                  <span className="composer-none">{t("chat.noAgent", "未检测到 Agent")}</span>
                )}
                {!thread.agentSession && state.agents.length > 0 && workerRunnable.length === 0 && dshAvailable && (
                  <button className="composer-link" onClick={() => void useDshAgent()} title={t("chat.act.createWorkerHint", "创建 worker Agent 并用于当前会话")}><PlusIcon size={12} /> dsh</button>
                )}
                {todo && !mission && (
                  // 审批档：只影响「下一次起跑时 dsh 要不要逐条问」，不动全局设置；bot 不能自己改
                  <select
                    className={`composer-select${(todo.permission || "ask") === "full-access" ? " warn" : ""}`}
                    value={todo.permission || "ask"}
                    title={t("chat.perm.hint", "审批档：逐条问 = 写操作先问你；本任务放行 = 这个任务里不再逐条问（下一次运行生效）。") + `\n${t("chat.perm.executor", "执行体")} ${dispatchAgent?.alias || dispatchAgent?.name || t("chat.perm.unset", "未选")} ${t("chat.perm.current", "的审批设置：")}${
                      dispatchAgent?.approval === "allow" ? t("chat.perm.allow", "自动批准")
                        : dispatchAgent?.approval === "deny" ? t("chat.perm.deny", "自动拒绝")
                          : dispatchAgent?.approval === "ask" ? t("chat.perm.askEach", "每步询问") : t("chat.perm.follow", "跟随全局")
                    }${t("chat.perm.note", "；放行档下 dsh 不再发权限请求（sandbox 一起放开）。")}`}
                    onChange={async (e) => {
                      const next = e.target.value === "full-access" ? "full-access" : "ask";
                      if (next === (todo.permission || "ask")) return;
                      if (next === "full-access") {
                        const ok = await confirmDialog({
                          title: t("chat.perm.confirmTitle", "这个任务不再逐条问？"),
                          desc: t("chat.perm.confirmDesc", "只对这个任务生效，随时可改回。"),
                          ok: t("chat.perm.confirmOk", "放行"),
                        });
                        if (!ok) return;
                      }
                      await act("setTodoPermission", { id: todo.id, permission: next });
                    }}
                  >
                    <option value="ask">{t("chat.perm.ask", "审批 · 逐条问")}</option>
                    <option value="full-access">{t("chat.perm.full", "审批 · 本任务放行")}</option>
                  </select>
                )}
                {modelPicker}
                {piSessionTag}
                </>
                )}
            </>}
            actions={botThread ? (
              <>
                <button
                  className="icon-btn"
                  title={files.length ? t("bot.attach.more", "再添加（已 {n}/3）").replace("{n}", String(files.length)) : t("chat.attach.add", "添加文本附件（≤3 个，随这句话带进上下文）")}
                  aria-label={t("bot.attach", "附件")}
                  disabled={files.length >= 3}
                  onClick={() => void pickFiles()}
                ><PlusIcon size={14} /></button>
                <RowMenu title={t("chat.more", "更多发送选项")}>
                  <button onClick={() => setShowTool((v) => !v)}>{showTool ? t("chat.menu.toolHide", "隐藏工具与思考") : t("chat.menu.toolShow", "显示工具与思考")}</button>
                  <button onClick={() => setSearchOpen(true)}>{t("chat.menu.find", "在对话里查找…（⌘F）")}</button>
                  <button onClick={() => void copyTranscript()} disabled={!msgs.length}>{t("chat.menu.copyAll", "复制整段对话（Markdown）")}</button>
                </RowMenu>
              </>
            ) : undefined}
            onKeyDown={(e) => {
              if (matchShortcut(e, "chat.modelMenu")) { e.preventDefault(); setModelMenuSignal((n) => n + 1); return true; }
              if (matchShortcut(e, "chat.thinkCycle")) { if (cycleThinking()) { e.preventDefault(); return true; } }
              if (slashOpen) {
                const size = slashItems.length;
                if (e.key === "ArrowDown") { e.preventDefault(); setSlashIndex((i) => (i + 1) % size); return true; }
                if (e.key === "ArrowUp") { e.preventDefault(); setSlashIndex((i) => (i - 1 + size) % size); return true; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); const item = slashItems[slashIndex]; if (item) insertSlash(item); return true; }
                if (e.key === "Escape") { e.preventDefault(); setSlashDismissed(true); return true; }
              }
              if (mentionOpen) {
                const size = Math.min(mentionItems.length, 8);
                if (e.key === "ArrowDown") { e.preventDefault(); setMentionIndex((i) => (i + 1) % size); return true; }
                if (e.key === "ArrowUp") { e.preventDefault(); setMentionIndex((i) => (i - 1 + size) % size); return true; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); const item = mentionItems[mentionIndex]; if (item) insertMention(item.alias); return true; }
                if (e.key === "Escape") { e.preventDefault(); setMentionDismissed(true); return true; }
              }
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); setSearchOpen(true); return true; }
              if (e.key === "Escape") {
                // 先撤掉待发送的界面上下文，其次才是停止这次运行（Esc 是聊天里最顺手的停键）
                if (contexts.length) { e.preventDefault(); onClearContexts?.(); return true; }
                if (active || activeChatRun) { e.preventDefault(); void stop(); return true; }
              }
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                if (recallHistory(e.key === "ArrowUp" ? -1 : 1, e)) return true;
              }
            }}
          />
          {suggestionButtons}
        </>
      )}
    </section>
  );
}

function missionStepState(delegations: Delegation[], stepKey: string): { label: string; cls: string } {
  const list = delegations.filter((d) => d.planStepKey === stepKey);
  if (!list.length) return { label: "待派发", cls: "" };
  const d = list[list.length - 1];
  const running = ["queued", "running", "waiting_input", "rework"].includes(d.status);
  const failed = d.status === "failed" || d.status === "cancelled";
  const done = d.status === "completed" || d.status === "accepted";
  const label = failed ? (d.status === "cancelled" ? "已取消" : "失败") : done ? "完成" : running ? (d.status === "waiting_input" ? "等输入" : "执行中") : "待执行";
  return { label, cls: failed ? "failed" : done ? "done" : running ? "running" : "" };
}

function missionStateLabel(t: (k: string, f?: string) => string, value?: string | null) {
  const map: Record<string, [string, string]> = {
    planning: ["chat.ms.planning", "规划中"], plan_review: ["chat.ms.planReview", "计划待审批"],
    running: ["chat.ms.running", "执行中"], waiting_children: ["chat.ms.waitingChildren", "等待子任务"],
    in_review: ["chat.ms.inReview", "待确认"], done: ["chat.ms.done", "已完成"],
    failed: ["chat.ms.failed", "失败"], cancelled: ["chat.ms.cancelled", "已取消"], interrupted: ["chat.ms.interrupted", "已中断"],
  };
  const hit = map[value || ""];
  return hit ? t(hit[0], hit[1]) : "Mission";
}
function missionPillClass(value?: string | null) {
  if (value === "plan_review" || value === "in_review") return "review";
  if (value === "failed") return "failed";
  if (value === "cancelled") return "cancelled";
  if (value === "done") return "done";
  if (value === "waiting_children") return "waiting";
  return "running";
}

export function MissionOverview({ mission, plan, delegations, state, act, onOpenThread, open, onToggle }: {
  mission: Todo; plan: MissionPlanRecord | null;
  delegations: Delegation[]; state: State;
  act: Act; onOpenThread?: (id: string) => void;
  /** 面板正文（计划 / 子任务）默认收起，头部一行常驻，方便把高度还给聊天区 */
  open: boolean; onToggle: () => void;
}) {
  const t = useT();
  const draft = plan && plan.status === "draft" ? plan : null;
  const done = delegations.filter((d) => ["completed", "accepted"].includes(d.status));
  return (
    <section className={`mission-panel mission-${mission.missionState || "planning"}`} aria-label="Mission">
      <div className="mission-head">
        <span className="mission-mark">✦</span>
        <b>Mission</b>
        <span className={`pill status ${missionPillClass(mission.missionState)}`}>{missionStateLabel(t, mission.missionState)}</span>
        <span className="tiny muted">{done.length}/{delegations.length} {t("chat.ms.subtasks", "子任务")}</span>
        <span className="spacer" />
        {mission.missionState === "in_review" && (
          <button className="btn tiny primary" onClick={() => void act("confirm", { id: mission.id })}>{t("chat.ms.confirm", "确认完成")}</button>
        )}
        {["interrupted", "failed"].includes(mission.missionState || "") && (
          <button className="btn tiny" onClick={() => void act("resumeMission", { id: mission.id })}>{t("chat.ms.resume", "恢复 Mission")}</button>
        )}
        {mission.missionState !== "done" && mission.missionState !== "cancelled" && (
          <button className="link mission-danger" onClick={async () => { if (await confirmDialog(t("chat.ms.cancelConfirm", "取消整个 Mission？所有未完成子任务会一起停止。"))) void act("cancelMission", { id: mission.id }); }}>{t("chat.ms.cancel", "取消 Mission")}</button>
        )}
        <button className="pane-fold" onClick={onToggle} title={open ? t("chat.ms.hide", "收起 Mission 详情") : t("chat.ms.show", "展开 Mission 详情")} aria-label={open ? t("chat.ms.hide", "收起 Mission 详情") : t("chat.ms.show", "展开 Mission 详情")} aria-expanded={open}>
          <ChevronDownIcon size={14} className={open ? "rot-180" : ""} />
        </button>
      </div>
      {open && draft && (
        <div className="mission-plan">
          <div className="mission-plan-head">
            <b>{t("chat.ms.planReview", "计划待审批")}</b>
            <span className="tiny muted">rev {draft.revision}</span>
            {draft.plan.budget?.maxChildren || draft.plan.budget?.maxMinutes ? (
              <span className="tiny faint">
                {draft.plan.budget.maxChildren ? `并行 ≤ ${draft.plan.budget.maxChildren}` : ""}
                {draft.plan.budget.maxChildren && draft.plan.budget.maxMinutes ? " · " : ""}
                {draft.plan.budget.maxMinutes ? `预算 ≤ ${draft.plan.budget.maxMinutes} 分钟` : ""}
              </span>
            ) : null}
            <span className="spacer" />
            <span className="tiny faint">{t("chat.ms.approveHint", "批准在终端（可对着代码看依赖与 worktree）")}</span>
            <button className="btn tiny primary" onClick={() => window.dispatchEvent(new CustomEvent("harness:view", { detail: "terminal" }))}>{t("chat.ms.goApprove", "去终端批准")}</button>
          </div>
          {draft.plan.summary && <p className="mission-summary">{draft.plan.summary}</p>}
          <ol className="mission-steps">
            {draft.plan.steps.map((step) => {
              const st = missionStepState(delegations, step.key);
              const d = delegations.filter((x) => x.planStepKey === step.key).slice(-1)[0];
              const thread = d ? state.threads.find((x) => x.todoId === d.childTodoId) : null;
              return (
                <li key={step.key}>
                  <span className={`mission-step-state ${st.cls}`}>{st.label}</span>
                  <span className="mission-step-key mono">{step.key}</span>
                  <span className="mission-step-title">{step.title}</span>
                  <span className="tiny muted">{step.agent || t("chat.ms.defaultWorker", "默认 worker")}</span>
                  {step.dependsOn?.length ? <span className="tiny faint">{t("chat.ms.depends", "依赖")} {step.dependsOn.join(", ")}</span> : null}
                  {thread && onOpenThread && <button className="link tiny" onClick={() => onOpenThread(thread.id)}>{t("chat.act.viewThread", "查看会话")}</button>}
                  {step.acceptance?.length ? <span className="mission-step-accept tiny muted">{step.acceptance.join(" · ")}</span> : null}
                </li>
              );
            })}
          </ol>
          {draft.plan.risks?.length ? <div className="mission-risks"><b>{t("chat.ms.risks", "风险")}</b>{draft.plan.risks.map((r, i) => <span key={i}>{r}</span>)}</div> : null}
        </div>
      )}
      {open && plan && plan.status === "approved" && !draft && (
        <>
          <div className="mission-approved-note">{t("chat.ms.approved", "计划已批准")} · {delegations.length} {t("chat.ms.subtasks", "子任务")}</div>
          {plan.plan?.steps?.length ? (
            <div className="mission-plan mission-plan-approved">
              <ol className="mission-steps">
                {plan.plan.steps.map((step) => {
                  const st = missionStepState(delegations, step.key);
                  const d = delegations.filter((x) => x.planStepKey === step.key).slice(-1)[0];
                  const thread = d ? state.threads.find((x) => x.todoId === d.childTodoId) : null;
                  return (
                    <li key={step.key}>
                      <span className={`mission-step-state ${st.cls}`}>{st.label}</span>
                      <span className="mission-step-key mono">{step.key}</span>
                      <span className="mission-step-title">{step.title}</span>
                      {thread && onOpenThread && <button className="link tiny" onClick={() => onOpenThread(thread.id)}>{t("chat.act.viewThread", "查看会话")}</button>}
                      {step.dependsOn?.length ? <span className="tiny faint">{t("chat.ms.depends", "依赖")} {step.dependsOn.join(", ")}</span> : null}
                    </li>
                  );
                })}
              </ol>
              {plan.plan.risks?.length ? <div className="mission-risks"><b>{t("chat.ms.risks", "风险")}</b>{plan.plan.risks.map((r, i) => <span key={i}>{r}</span>)}</div> : null}
            </div>
          ) : null}
        </>
      )}
      {open && (() => {
        const missionArtifacts = (state.artifacts || []).filter((a) => a.todoId === mission.id);
        return missionArtifacts.length ? (
          <div className="mission-artifacts">
            <div className="mission-artifacts-head">{t("chat.ms.artifacts", "产物")}</div>
            <ChatArtifacts artifacts={missionArtifacts.slice(0, 8)} root={mission.cwd || state.projectPath} />
          </div>
        ) : null;
      })()}
      {open && delegations.length > 0 && (
        <div className="delegation-list">
          {delegations.map((d) => {
            const child = state.todos.find((t) => t.id === d.childTodoId);
            const childThread = state.threads.find((t) => t.todoId === d.childTodoId);
            const running = ["queued", "running", "waiting_input", "rework"].includes(d.status);
            return (
              <div className={`delegation-card delegation-${d.status}`} key={d.id}>
                <div className="delegation-main">
                  <span className={`thread-dot ${running ? "running" : d.status === "failed" ? "failed" : "done"}`} />
                  <span className="mono tiny faint">{child?.key || "—"}</span>
                  <b className="ellipsis" title={d.title}>{d.title}</b>
                  <span className={`pill status ${d.status === "failed" ? "failed" : running ? "running" : "done"}`}>{delegationLabel(t, d.status)}</span>
                  <span className="tiny muted">{state.agents.find((a) => a.id === d.agentId)?.alias || d.agentId}</span>
                  {d.branch && <span className="mono tiny faint ellipsis" title={d.branch}>{d.branch}</span>}
                  <span className="spacer" />
                  {childThread && onOpenThread && <button className="link" onClick={() => onOpenThread(childThread.id)}>{t("chat.act.viewThread", "查看会话")}</button>}
                  {running && d.childRunId && <button className="link" onClick={() => void act("stop", { runId: d.childRunId })}>{t("bot.stop", "停止")}</button>}
                  {["failed", "cancelled"].includes(d.status) && child && <button className="link" onClick={() => void act("retry", { id: child.id })}>{t("chat.act.retryShort", "重试")}</button>}
                </div>
                {d.resultSummary && <div className="delegation-result">{d.resultSummary.slice(0, 360)}</div>}
                {(() => {
                  const arts = (state.artifacts || []).filter((a) => a.todoId === d.childTodoId || (d.childRunId && a.runId === d.childRunId));
                  return arts.length ? <ChatArtifacts artifacts={arts.slice(0, 4)} root={child?.cwd || mission.cwd || state.projectPath} /> : null;
                })()}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
function delegationLabel(t: (k: string, f?: string) => string, value: string) {
  const map: Record<string, [string, string]> = {
    proposed: ["chat.dg.proposed", "待分派"], queued: ["chat.dg.queued", "排队"],
    running: ["chat.dg.running", "执行中"], waiting_input: ["chat.dg.waitingInput", "等待审批"],
    completed: ["chat.dg.completed", "已完成"], accepted: ["chat.dg.accepted", "已接受"],
    rework: ["chat.dg.rework", "返工"], failed: ["chat.dg.failed", "失败"], cancelled: ["chat.dg.cancelled", "已取消"],
  };
  const hit = map[value];
  return hit ? t(hit[0], hit[1]) : value;
}




const LIVE_STATUS_KEYS: Record<string, [string, string]> = {
  running: ["chat.live.running", "正在处理"],
  waiting_input: ["chat.live.waitingAnswer", "等你回答"],
  waiting_plan: ["chat.live.waitingPlan", "等你确认计划"],
  waiting_children: ["chat.live.waitingChildren", "等待子任务"],
};
const liveStatusLabel = (t: (k: string, f?: string) => string, key: string) => {
  const hit = LIVE_STATUS_KEYS[key];
  return hit ? t(hit[0], hit[1]) : key;
};

/** 运行中的实时进展：状态 + 已用时 + 步数 + 最近动作，可展开看最近几步。 */
type LiveStep = { id: string; kind: string; text: string; detail: string; at: number; family: ToolFamily; status: ToolStatus };

function LiveStatus({ run, steps, now }: {
  run: State["runs"][number];
  steps: { total: number; all: LiveStep[]; recent: LiveStep[] };
  now: number;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // 展开后冻结计时：否则每秒重渲染会把正在拖选的文字改掉（"11s"→"12s"），选区跟着跳
  const [frozenAt, setFrozenAt] = useState(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const tick = open && frozenAt ? frozenAt : now;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      setFrozenAt(Date.now());
      // 面板向下展开，可能被滚动容器裁掉一半：先把它带进视野
      window.requestAnimationFrame(() => boxRef.current?.scrollIntoView({ block: "nearest" }));
    }
  };
  const [showAll, setShowAll] = useState(false);
  const list = showAll ? steps.all : steps.recent;
  // waiting_input 有两种：等人批（有 pending approval）和等 agent 提问后被回答。
  // 运行上看的是同一个状态，靠 `waitingFor` 分开说，别让「等你回答」盖住一条卡着的审批。
  const label = run.status === "waiting_input" && run.waitingFor === "approval"
    ? t("chat.live.approval", "等你审批")
    : LIVE_STATUS_KEYS[run.status] ? liveStatusLabel(t, run.status) : RUN_STATUS[run.status] ?? run.status;
  const latest = steps.recent[0];
  const waiting = run.status !== "running";
  // 「正在做什么」用最近一步的家族说，而不是只说「正在深入处理」
  const doing = latest?.kind === "thought" ? t("chat.live.thinking", "正在想")
    : latest?.kind === "approval" ? t("chat.live.approval", "等你审批")
      : latest ? `${t("chat.live.doing", "正在")}${FAMILY_LABEL[latest.family] || t("chat.live.handling", "处理")}` : "";
  return (
    <>
      <div className={`ds-running ${waiting ? "waiting" : ""}`} aria-live="polite" ref={boxRef}>
        <span className="ds-running-icon" aria-hidden><SparkleIcon size={14} /></span>
        <span className="ds-running-text">
          <span className="ds-shimmer">{waiting ? label : `${doing || t("chat.live.deep", "正在深入处理")}`} · {t("chat.live.elapsed", "已用")} {duration(run, tick)}</span>
          {steps.total > 0 && <span className="ds-running-steps"> · {steps.total} {t("chat.unit.steps", "步")}</span>}
        </span>
        {steps.recent.length > 0 && (
          <button className="ds-action" onClick={toggle} aria-expanded={open} title={open ? t("chat.live.hide", "收起进展") : t("chat.live.show", "查看进展")} aria-label={open ? t("chat.live.hide", "收起进展") : t("chat.live.show", "查看进展")}>
            <ChevronDownIcon size={14} className={open ? "rot-180" : ""} />
          </button>
        )}
      </div>
      {open && (
        <div className="ds-running-detail">
          {latest && <div className="ds-running-latest mono ellipsis" title={latest.detail || latest.text}>{latest.text}</div>}
          <div className={`ds-running-steps ${showAll ? "all" : ""}`}>
            {steps.total > steps.recent.length && (
              <div className="ds-running-note">
                <span>{showAll ? `${t("chat.live.all", "全部")} ${steps.total} ${t("chat.unit.steps", "步")}` : `${t("chat.live.recent", "最近")} ${steps.recent.length} ${t("chat.unit.steps", "步")} · ${t("chat.live.total", "共")} ${steps.total} ${t("chat.unit.steps", "步")}`}</span>
                <button className="ds-action-text" onClick={() => setShowAll((v) => !v)}>{showAll ? t("chat.live.onlyRecent", "只看最近") : t("chat.live.seeAll", "看全部")}</button>
              </div>
            )}
            {list.map((step) => (
              <div className="ds-running-step" key={step.id}>
                <span className="ds-row-icon">{step.kind === "thought" ? <SparkleIcon size={14} /> : <WrenchIcon size={14} />}</span>
                <span className="ds-running-step-main">
                  <span className="mono ellipsis" title={step.detail ? `${step.text}\n${step.detail}` : step.text}>{step.text}</span>
                  {step.detail && <span className="ds-running-step-detail mono ellipsis" title={step.detail}>{step.detail}</span>}
                </span>
                <span className="ds-tool-time">{timeAgo(step.at, tick)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** 一整段连续过程（思考 + 工具）：已结束时折成「已处理 · N 步 · 5s」，运行中 / 失败 / 没结论时默认展开。 */
function WorkFold({ item, now, copiedId, onCopy, onRetry, preview, previewRoot, liveThoughtId }: {
  item: Extract<ChatItem, { kind: "work" }>;
  now: number; copiedId: string | null;
  onCopy: (m: Message) => void; onRetry: (m: Message) => void;
  preview: PreviewApi; previewRoot?: string;
  liveThoughtId?: string | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(item.defaultOpen);
  const touched = useRef(false);
  useEffect(() => {
    // 运行结束自动收起；用户手动点过就保持用户选择
    if (!touched.current) setOpen(item.defaultOpen);
  }, [item.defaultOpen]);
  const toolMsgs = item.msgs.filter((m) => m.role === "tool");
  const state = turnStatusOf(toolMsgs.map((m) => statusOf(m.meta)));
  const visualState = item.failed ? (state === "failed" || state === "denied" || state === "stopped" ? state : "failed") : item.running ? "running" : state;
  const durationMs = Math.max(
    (item.msgs[item.msgs.length - 1]?.createdAt || 0) - (item.msgs[0]?.createdAt || 0),
    ...item.msgs.map((m) => Number(m.meta?.durationMs) || 0),
    0,
  );
  const durationLabel = formatDuration(durationMs);
  const summary = toolMsgs.length
    ? summarizeFamilies(toolMsgs.map((m) => familyOf(m.meta, { title: m.meta?.title, content: normalizeToolContent(t, m.content).head })))
    : t("chat.process.thoughtOnly", "思考");
  const label = visualState === "running" || visualState === "waiting"
    ? t("chat.process.running", "正在处理")
    : visualState === "failed" || visualState === "denied" || visualState === "stopped"
      ? t("chat.process.failed", "处理失败")
      : t("chat.process.done", "已处理");
  const rows: ReactNode[] = [];
  let tools: Message[] = [];
  const flushTools = () => {
    if (!tools.length) return;
    const group = tools;
    tools = [];
    rows.push(
      <ToolGroup
        key={`tg-${group[0].id}`}
        messages={group}
        now={now}
        copiedId={copiedId}
        onCopy={onCopy}
        onRetry={onRetry}
        preview={preview}
        previewRoot={previewRoot}
        headless
      />,
    );
  };
  for (const m of item.msgs) {
    if (m.role === "tool") { tools.push(m); continue; }
    flushTools();
    if (m.kind === "thought") rows.push(<ThoughtBlock key={m.id} message={m} now={now} live={m.id === liveThoughtId} />);
    else if (m.kind === "approval") rows.push(<ApprovalRow key={m.id} message={m} now={now} />);
  }
  flushTools();
  return (
    <div className={`ds-process k-${visualState}${open ? " open" : ""}`}>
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
        <span className="ds-process-summary">{`${item.msgs.length} ${t("chat.unit.steps", "步")}${summary ? ` · ${summary}` : ""}`}</span>
        {durationLabel && <span className="ds-steps-time mono">{durationLabel}</span>}
      </button>
      {open && <div className="ds-process-body">{rows}</div>}
    </div>
  );
}

function RunDivider({ state, runId, now }: { state: State; runId: string; now: number }) {
  const t = useT();
  const run = state.runs.find((r) => r.id === runId);
  const status = run?.status ?? "";
  return (
    <div className={`ds-divider ${status}`} data-run-id={runId}>
      <span className="ds-divider-line" aria-hidden />
      <span className="ds-divider-text">
        {RUN_STATUS[status] ?? status ?? t("chat.unknown", "未知")}
        {run && <span className="mono"> · {duration(run, now)}</span>}
        {run?.branch && <span className="mono ellipsis" title={run.branch}> · {run.branch}</span>}
      </span>
      <span className="ds-divider-line" aria-hidden />
    </div>
  );
}

function roleLabel(t: (k: string, f?: string) => string, role: string, agentName?: string) {
  if (role === "agent") return agentName || "agent";
  if (role === "user") return t("chat.role.you", "你");
  if (role === "tool") return t("chat.role.toolWord", "工具");
  if (role === "system") return t("chat.role.system", "系统");
  return role;
}



/** 把连续的 tool / thought 收成一个过程块（供「冻结历史 + 尾段」缓存复用） */
type ChatItem =
  | { kind: "run"; key: string; runId: string }
  | { kind: "msg"; key: string; msg: Message }
  | { kind: "work"; key: string; msgs: Message[]; runId: string; defaultOpen: boolean; running: boolean; failed: boolean }
  | { kind: "approval"; key: string; msg: Message };

/** 编辑重发的显示冻结：旧转录先保留，等新 run 的第一条可见输出 / 终态再原子替换 */
type EditHold = { threadId: string; editedId: string; prevRunId: string | null; ids: Set<string>; at: number; msgs: Message[] };

/** 虚拟列表的初始高度估计（真实高度由 measureElement 回写；只影响首屏前占位） */
function estimateChatItemHeight(item: ChatItem | undefined): number {
  if (!item) return 96;
  if (item.kind === "run") return 44;
  if (item.kind === "work") return item.defaultOpen ? 132 : 40;
  if (item.kind === "approval") return 44;
  const len = String(item.msg.content || "").length;
  if (item.msg.role === "user") return Math.max(64, Math.min(280, 48 + Math.ceil(len / 42) * 22));
  if (item.msg.role === "agent") return Math.max(96, Math.min(640, 72 + Math.ceil(len / 42) * 22));
  if (item.msg.role === "plugin" || item.msg.kind === "plugin-card") return 150;
  return 80;
}

function isWorkMessage(m: Message) {
  return m.role === "tool" || m.kind === "thought";
}

function buildChatItems(msgs: Message[], showTool: boolean, startPrevRun = "", activeRunId = "", tailRunHasAgentText?: Set<string>): { items: ChatItem[]; lastRun: string } {
  const items: ChatItem[] = [];
  let group: Message[] = [];
  let groupLastIndex = -1;
  let prevRun = startPrevRun;
  // 同一 run 里最后一句话正文的位置：用来判断这段过程后面还有没有结论
  const lastTextIndexByRun = new Map<string, number>();
  msgs.forEach((m, i) => {
    if (m.runId && m.role === "agent" && m.kind !== "thought" && String(m.content || "").trim()) lastTextIndexByRun.set(m.runId, i);
  });
  const flush = () => {
    if (!group.length) return;
    const runId = group[0].runId || "";
    const hasFinalAfter = Boolean(runId) && ((lastTextIndexByRun.get(runId) ?? -1) > groupLastIndex || Boolean(tailRunHasAgentText?.has(runId)));
    const failed = group.some((m) => m.role === "tool" && ["failed", "denied", "stopped"].includes(statusOf(m.meta)));
    const running = Boolean(activeRunId && runId && runId === activeRunId && !hasFinalAfter);
    items.push({
      kind: "work", key: `work-${group[0].id}`, msgs: group, runId,
      defaultOpen: failed || running || !hasFinalAfter, running, failed,
    });
    group = [];
    groupLastIndex = -1;
  };
  msgs.forEach((m, idx) => {
    if (m.runId && m.runId !== prevRun) {
      flush();
      items.push({ kind: "run", key: `run-${m.runId}-${items.length}`, runId: m.runId });
      prevRun = m.runId;
    }
    if (isWorkMessage(m)) {
      if (showTool) { group.push(m); groupLastIndex = idx; }
      return;
    }
    flush();
    // 审批在流里留痕：模态关掉后还能回看批了什么
    if (m.kind === "approval") { items.push({ kind: "approval", key: `approval-${m.id}`, msg: m }); return; }
    items.push({ kind: "msg", key: m.id, msg: m });
  });
  flush();
  return { items, lastRun: prevRun };
}
