import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Terminal, type ILink } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { ElementContext, State, TerminalRecord, Todo } from "../types";
import { FileVisual } from "./FileVisual";
import { TaskDetail } from "./TaskDetail";
import { PreviewSurface } from "./PreviewSurface";
import { takeTerminalAdopt, takeTerminalRequests } from "../terminal-events";
import { Splitter } from "./Splitter";
import { ChevronDownIcon, ChevronUpIcon, EyeIcon, PanelCollapseIcon, PanelExpandIcon, PanelRestoreIcon, PlusIcon, SplitDownIcon, SplitRightIcon, XIcon } from "./Icons";
import { QuickCommandDialog, QuickCommandMenu, useQuickCommands, type TermQuickCommand } from "./TerminalQuickCommands";
import { keyHint, matchShortcut, matchedBinding, matchShortcutDigit } from "../shortcuts";

/** 一个终端窗格 = 一个 pty（重启会新建 pty） */
type PaneState = {
  id: string; cwd: string; title: string;
  /** 远端主机：空 = 本机；重启恢复 / ssh -tt 都靠它 */
  hostId?: string | null;
  /** terminal = pty；preview/file = 同标签内的预览窗格 */
  kind?: "terminal" | "preview" | "file";
  terminalId?: string;
  branch?: string | null;
  /** preview/file 窗格的数据 */
  url?: string;
  rel?: string;
  rootDir?: string;
};

/** 二进制拆分树：row = 左右，col = 上下；ratio 是第一个子节点占比 */
type PaneNode =
  | { type: "pane"; pane: PaneState }
  | { type: "split"; id: string; dir: "row" | "col"; ratio: number; a: PaneNode; b: PaneNode };

type Tab = {
  id: string;
  /** 归属项目（ORCA 的 worktree 概念在我们的粒度上就是项目）：标签只出现在它自己的项目里 */
  ownerKey?: string | null;
  /** terminal = 可拆分的 pty 会话；preview = 单个网页预览；file = 文件预览；task = 选中任务的详情 */
  kind: "terminal" | "preview" | "file" | "task";
  title: string; cwd: string;
  root?: PaneNode;
  focusedPaneId?: string;
  url?: string;
  /** 文件预览标签：相对路径 + 根目录 */
  rel?: string; rootDir?: string;
  taskId?: string;
  branch?: string | null;
  /** 用户手动重命名后不再跟随 shell 标题。 */
  renamed?: boolean;
  /** 后台标签页收到 bell（命令完成 / 需要输入）时的提示点。 */
  attention?: boolean;
};

const PREVIEW_MIME = "application/x-cockpit-preview";
/** 任务详情是标签栏里的一入固定标签（id 固定，不会重复开） */
const TASK_TAB_ID = "task";
/**
 * Chat 是终端的另一种显示方式：固定在标签栏第一位、不进 tabs（不落盘、不跟 pty 走），
 * 内容跟着“当前选中的任务”变。⌘J 直达。
 */
// 对话不是标签：它是终端窗格的一「面」（ORCA 的 cover 做法），标签栏只留终端
type PaneFace = "chat" | "terminal";

/** 每个项目的标签集合落盘：关掉应用再开，各项目的终端还在（pty 会新建，cwd / 标题 / 拆分保留） */
const TABS_STORE_KEY = "cmh.terminal.tabs.v1";
type PersistedPane = {
  cwd: string; title: string; kind?: "terminal" | "preview" | "file";
  hostId?: string | null;
  branch?: string | null; url?: string; rel?: string; rootDir?: string;
};
type PersistedNode =
  | { type: "pane"; pane: PersistedPane }
  | { type: "split"; dir: "row" | "col"; ratio: number; a: PersistedNode; b: PersistedNode };
type PersistedTab = {
  kind: "terminal" | "preview" | "file" | "task"; title: string; cwd: string;
  taskId?: string; branch?: string | null; renamed?: boolean;
  url?: string; rel?: string; rootDir?: string; root?: PersistedNode;
};
// StrictMode 会先卸载再挂载：接管已有 pty 时，只有仍属于当前实例才关闭。
const terminalOwners = new Map<string, symbol>();

type PreviewTarget = { tab: Tab; paneId?: string };
type PreviewDragData = {
  sourceTabId: string; title: string; kind: "preview" | "file";
  url?: string; rel?: string; rootDir?: string;
};
function countPreviewPanes(node: PaneNode | undefined): number {
  if (!node) return 0;
  if (node.type === "pane") return node.pane.kind === "preview" || node.pane.kind === "file" ? 1 : 0;
  return countPreviewPanes(node.a) + countPreviewPanes(node.b);
}

function previewCount(tabs: Tab[]): number {
  return tabs.reduce((n, tab) => n + (tab.kind === "preview" || tab.kind === "file" ? 1 : countPreviewPanes(tab.root)), 0);
}

/** 后台与最近里已结束终端的状态文案 */
function terminalEndLabel(t: { status?: string; exitCode?: number | null }) {
  if (t.status === "detached") return "已中断";
  if (t.status === "failed") return "失败";
  if (t.status === "closed") return "已关闭";
  return `已结束${typeof t.exitCode === "number" && t.exitCode !== 0 ? ` · exit ${t.exitCode}` : ""}`;
}

function findPreviewLocation(tabs: Tab[]): PreviewTarget | null {
  for (const tab of tabs) if (tab.kind === "preview" || tab.kind === "file") return { tab };
  for (const tab of tabs) {
    const pane = findPreviewPane(tab.root);
    if (pane) return { tab, paneId: pane.id };
  }
  return null;
}

type MenuPoint = { x: number; y: number };
type SplitDir = "row" | "col";
type FocusDir = "left" | "right" | "up" | "down";

const ZOOM_KEY = "cmh.term.zoom";
const MIN_FONT = 8;
const MAX_FONT = 32;
const SEARCH_DECORATIONS = {
  matchBackground: "#5c4a00",
  matchBorder: "#5c4a00",
  matchOverviewRuler: "#ffcc00",
  activeMatchBackground: "#c4580e",
  activeMatchBorder: "#ffcf6b",
  activeMatchColorOverviewRuler: "#ff9900",
};

function readZoom() {
  const n = Number(localStorage.getItem(ZOOM_KEY));
  return Number.isFinite(n) ? Math.max(-4, Math.min(16, Math.round(n))) : 0;
}

function allPanes(node: PaneNode | undefined): PaneState[] {
  if (!node) return [];
  return node.type === "pane" ? [node.pane] : [...allPanes(node.a), ...allPanes(node.b)];
}

/** 落盘用：去掉运行时字段（窗格 id / pty id），只留重建所需的信息 */
function serializeNode(node: PaneNode): PersistedNode {
  if (node.type === "split") {
    return { type: "split", dir: node.dir, ratio: node.ratio, a: serializeNode(node.a), b: serializeNode(node.b) };
  }
  const p = node.pane;
  return { type: "pane", pane: { cwd: p.cwd, title: p.title, hostId: p.hostId ?? null, kind: p.kind === "preview" || p.kind === "file" ? p.kind : "terminal", branch: p.branch ?? null, url: p.url, rel: p.rel, rootDir: p.rootDir } };
}

function firstPane(node: PaneNode): PaneState {
  return node.type === "pane" ? node.pane : firstPane(node.a);
}

function findPaneById(node: PaneNode | undefined, id: string): PaneState | null {
  if (!node) return null;
  if (node.type === "pane") return node.pane.id === id ? node.pane : null;
  return findPaneById(node.a, id) ?? findPaneById(node.b, id);
}

function findPreviewPane(node: PaneNode | undefined): PaneState | null {
  if (!node) return null;
  if (node.type === "pane") return node.pane.kind === "preview" || node.pane.kind === "file" ? node.pane : null;
  return findPreviewPane(node.a) ?? findPreviewPane(node.b);
}

function updatePaneNode(node: PaneNode, id: string, patch: Partial<PaneState>): PaneNode {
  if (node.type === "pane") return node.pane.id === id ? { type: "pane", pane: { ...node.pane, ...patch } } : node;
  const a = updatePaneNode(node.a, id, patch);
  const b = updatePaneNode(node.b, id, patch);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function insertSplitNode(node: PaneNode, targetPaneId: string, pane: PaneState, dir: SplitDir, splitId: string): PaneNode {
  if (node.type === "pane") {
    if (node.pane.id !== targetPaneId) return node;
    return { type: "split", id: splitId, dir, ratio: 0.5, a: node, b: { type: "pane", pane } };
  }
  const a = insertSplitNode(node.a, targetPaneId, pane, dir, splitId);
  const b = insertSplitNode(node.b, targetPaneId, pane, dir, splitId);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function insertSplitNodeAt(node: PaneNode, targetPaneId: string, pane: PaneState, dir: SplitDir, splitId: string, side: "before" | "after"): PaneNode {
  if (node.type === "pane") {
    if (node.pane.id !== targetPaneId) return node;
    return {
      type: "split", id: splitId, dir, ratio: 0.5,
      a: side === "before" ? { type: "pane", pane } : node,
      b: side === "before" ? node : { type: "pane", pane },
    };
  }
  const a = insertSplitNodeAt(node.a, targetPaneId, pane, dir, splitId, side);
  const b = insertSplitNodeAt(node.b, targetPaneId, pane, dir, splitId, side);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function removePaneNode(node: PaneNode, paneId: string): PaneNode | null {
  if (node.type === "pane") return node.pane.id === paneId ? null : node;
  const a = removePaneNode(node.a, paneId);
  const b = removePaneNode(node.b, paneId);
  if (a && b) return { ...node, a, b };
  return a ?? b; // 只剩一边时折叠掉这层 split
}

function updateRatioNode(node: PaneNode, splitId: string, delta: number): PaneNode {
  if (node.type === "pane") return node;
  if (node.id === splitId) {
    const ratio = Math.max(0.15, Math.min(0.85, node.ratio + delta));
    return { ...node, ratio };
  }
  const a = updateRatioNode(node.a, splitId, delta);
  const b = updateRatioNode(node.b, splitId, delta);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function equalizeRatios(node: PaneNode): PaneNode {
  if (node.type === "pane") return node;
  return { ...node, ratio: 0.5, a: equalizeRatios(node.a), b: equalizeRatios(node.b) };
}

function paneCount(node: PaneNode): number {
  return node.type === "pane" ? 1 : paneCount(node.a) + paneCount(node.b);
}

function collectPaneIds(node: PaneNode | undefined): string[] {
  if (!node) return [];
  return node.type === "pane" ? [node.pane.id] : [...collectPaneIds(node.a), ...collectPaneIds(node.b)];
}

function basename(p: string) {
  return p.split("/").filter(Boolean).slice(-1)[0] || p;
}

function previewTitle(url: string) {
  return `预览 ${portOf(url).replace(/^:/, "")}`;
}

function portOf(url: string) {
  try {
    const u = new URL(url);
    return u.port ? `:${u.port}` : u.host;
  } catch {
    return url;
  }
}

/** 去掉 shell/Agent 常带的前缀装饰，限制标题宽度。 */
function cleanTitle(raw: string) {
  return String(raw || "").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function TerminalPanel({ state, todo, context, onPickedContext, previewRoot, previewHost, onCollapse, terminalFontSize = 12, terminalScrollback = 5000, previewHomeUrl, onOpenThread, act, maximized = false, onToggleMaximize, chat, onContinueInChat, onOpenRunFocus, threadId = null, onFocusThread }: {
  state: State; todo: Todo | null;
  /** 工作台当前对象：项目 / 任务标题 / 状态，统一挂在标签栏的一行 chrome 里 */
  context?: { projectName?: string; title?: string; status?: string; statusCls?: string };
  /** 对话器：工作台的 Chat 是这一槽位的一「面」（不落盘、不进 tabs；⌘J 切面） */
  chat?: ReactNode;
  /** 当前对话会话 id：终端标签接上任务时，让对话面跟着同一条 run，而不是停在别的任务上 */
  threadId?: string | null;
  onFocusThread?: (threadId: string) => void;
  /** 终端标签 → 对话面：点「在对话里继续」时把这次运行交给对话（同一次 run 的另一面） */
  onContinueInChat?: (taskId: string) => void;
  /** 运行记录里点一行：切到对话面看这次运行的产出 */
  onOpenRunFocus?: (runId: string) => void;
  onPickedContext: (ctx: ElementContext) => void;
  previewRoot?: string;
  /** 当前任务的 Agent 跑在远端主机时：预览地址要走 ssh -L 隧道（root 是远端项目绝对路径） */
  previewHost?: { id: string; name: string; root?: string } | null;
  onCollapse?: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  terminalFontSize?: number;
  terminalScrollback?: number;
  previewHomeUrl?: string;
  onOpenThread?: (threadId: string) => void;
  act?: (type: string, payload?: unknown) => Promise<any>;
}) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  /** 同一窗格的两面：对话（ACP 会话）/ 终端（pty）。默认落在对话上，和以前进工作台的行为一致 */
  const [face, setFace] = useState<PaneFace>("chat");
  const [active, setActive] = useState<string | null>(null);
  const [urlByPane, setUrlByPane] = useState<Record<string, string>>({});
  const [lastUrl, setLastUrl] = useState("");
  const [previewReq, setPreviewReq] = useState<{ url: string; n: number } | null>(null);
  const [searchPaneId, setSearchPaneId] = useState<string | null>(null);
  const [qcMenu, setQcMenu] = useState<MenuPoint | null>(null);
  /** 工具栏 / 标签栏的「＋」共用一个新建菜单：终端 / 预览 / Agent 都在里面选 */
  const [newMenu, setNewMenu] = useState<MenuPoint | null>(null);
  const [piMenu, setPiMenu] = useState<{ point: MenuPoint; items: MenuItem[] } | null>(null);
  /** 停在终端面时，这条会话在后台跑完了 → 对话按钮上给一个小点 */
  const [chatPulse, setChatPulse] = useState(false);
  const seenRunIds = useRef<Set<string>>(new Set());
  const [bgMenu, setBgMenu] = useState<MenuPoint | null>(null);
  const [qcEdit, setQcEdit] = useState<{ cmd?: TermQuickCommand } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** 关掉的标签（⌘⇧T 重开）：关标签不等于结束进程，重开只是把标签挂回同一条 pty */
  const closedTabs = useRef<{ tab: Tab; projectId: string | null }[]>([]);
  const [zoom, setZoom] = useState(readZoom);
  const [focusToken, setFocusToken] = useState(0);
  const termToPane = useRef<Record<string, string>>({});
  const seq = useRef(1);
  const tabsRef = useRef<HTMLDivElement>(null);

  /** 交给谁：和项目右键同一套口径——优先主管档，其次第一个可用的 */
  const handOffBots = useMemo(() => {
    const bots = (state.bots ?? []).filter((b) => b.status !== "paused");
    const lead = bots.find((b) => b.role === "supervisor") ?? bots[0];
    if (!lead) return [];
    return [lead, ...bots.filter((b) => b.id !== lead.id)].slice(0, 4)
      .map((b) => ({ id: b.id, name: b.name }));
  }, [state.bots]);
  const handOffWorkspace = (botId: string, term: { cwd: string; title: string; branch?: string | null; terminalId: string }) => {
    const bot = handOffBots.find((b) => b.id === botId);
    if (!act || !bot) return;
    void act("botHandOffWorkspace", {
      botId: bot.id, path: term.cwd, title: term.title,
      branch: term.branch || "", terminalId: term.terminalId, kind: "terminal",
    }).then((r) => {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: { message: r?.ok ? `${bot.name} 接手了「${term.title}」` : "交接失败" } }));
    }).catch((err) => {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: { message: `交接失败：${String((err as Error)?.message || err)}` } }));
    });
  };
  const fontSize = Math.max(MIN_FONT, Math.min(MAX_FONT, Math.round(terminalFontSize + zoom)));
  const quick = useQuickCommands(state.projectPath || "");
  /**
   * 终端跟着项目走：标签栏只显示属于当前项目的终端。
   * 判定顺序：终端记录的 projectId（worktree / Agent 终端也在记录里）→ 项目路径前缀；任务详情永远算当前任务的。
   * 其它项目的标签不销毁（display:none），切回去还在，pty 也不会断。
   */
  /**
   * 标签归属哪个项目：终端记录 projectId → cwd 最长前缀匹配 → 创建时记的 ownerKey。
   * 为什么会话老标签需要前两条：ownerKey 是后加的，旧标签没有；而 worktree 目录不在项目路径下，
   * 只有终端记录知道它属于哪个项目。
   */
  const projectOfPath = (p: string) => {
    if (!p) return null;
    const hits = (state.projects || []).filter((x) => {
      const root = String(x.path || "").replace(/\/+$/, "");
      return root && (p === root || p.startsWith(`${root}/`));
    });
    return hits.sort((a, b) => String(b.path).length - String(a.path).length)[0]?.id ?? null;
  };
  const resolveOwner = (t: Tab): string | null => {
    const terminals = state.terminals || [];
    const rec = allPanes(t.root).map((p) => p.terminalId).filter(Boolean)
      .map((id) => terminals.find((x) => x.id === id)).find(Boolean) || null;
    const base = t.rootDir || (t.root ? firstPane(t.root).cwd : t.cwd) || "";
    const byPath = projectOfPath(base);
    if (byPath) return byPath;
    if (rec?.projectId) return rec.projectId;
    return t.ownerKey ?? null;
  };
  const tabBelongs = (t: Tab) => resolveOwner(t) === (state.activeProjectId ?? null);
  const projectTabs = tabs.filter(tabBelongs);
  /** 每个项目各自记住当前标签：切回来落回你上次看的那一个 */
  const activeByProject = useRef<Record<string, string>>({});
  useEffect(() => {
    const t = tabs.find((x) => x.id === active);
    if (t && t.ownerKey !== undefined) activeByProject.current[String(t.ownerKey)] = t.id;
  }, [active, tabs]);
  /* ── 落盘 / 恢复 / 共享登记：项目 ↔ 终端一一对应（照 ORCA 的 unifiedTabsByWorktree） ── */

  /** 从落盘数据重建窗格树（不保留旧 pty：重启后 pty 早没了，挂载时新建） */
  const buildRestoredNode = (raw: PersistedNode): PaneNode => {
    if (raw.type === "split") {
      return { type: "split", id: `s${seq.current++}`, dir: raw.dir, ratio: raw.ratio, a: buildRestoredNode(raw.a), b: buildRestoredNode(raw.b) };
    }
    const p = raw.pane;
    return {
      type: "pane",
      pane: {
        id: `p${seq.current++}`, cwd: p.cwd, title: p.title || basename(p.cwd), hostId: p.hostId ?? null,
        kind: p.kind, branch: p.branch ?? null, url: p.url, rel: p.rel, rootDir: p.rootDir,
      },
    };
  };

  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    let data: Record<string, { tabs?: PersistedTab[]; activeIndex?: number }> = {};
    try { data = JSON.parse(localStorage.getItem(TABS_STORE_KEY) || "{}") || {}; } catch { return; }
    const restored: Tab[] = [];
    const activeHint: Record<string, string> = {};
    for (const [projectKey, entry] of Object.entries(data)) {
      const rows = (entry.tabs || []).slice(0, 12);
      const made: Tab[] = [];
      const seen = new Set<string>();
      for (const p of rows) {
        const sig = `${projectKey}|${p.kind}|${p.taskId || ""}|${p.title}|${p.cwd}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        if (p.kind === "task") continue; // 任务详情标签按需重建，不从落盘恢复
        const root = p.root ? buildRestoredNode(p.root) : undefined;
        made.push({
          id: `t${seq.current++}`, ownerKey: projectKey || null, kind: p.kind, title: p.title,
          cwd: p.cwd, taskId: p.taskId, branch: p.branch ?? null, renamed: p.renamed,
          url: p.url, rel: p.rel, rootDir: p.rootDir, root,
          focusedPaneId: root ? firstPane(root).id : undefined,
        });
      }
      for (const t of made) t.ownerKey = resolveOwner(t);
      const want = made[Math.max(0, Math.min(made.length - 1, Number(entry.activeIndex) || 0))];
      if (want) activeHint[projectKey] = want.id;
      restored.push(...made);
    }
    if (!restored.length) return;
    Object.assign(activeByProject.current, activeHint);
    setTabs((list) => [...restored, ...list]);
    const key = String(state.activeProjectId ?? "");
    const mine = restored.filter((t) => String(t.ownerKey ?? "") === key);
    if (mine.length) {
      setActive(activeByProject.current[key] || mine[0].id);
      // 已经恢复出这个项目的标签了：别让「每个项目一个终端」的 effect 再叠一个
      lastProject.current = state.projectPath;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 写盘：按项目分组，记下每个项目当前激活的序号（下次恢复回到那个标签） */
  const saveTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!restoredRef.current) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const byProject: Record<string, { tabs: PersistedTab[]; activeIndex: number }> = {};
      for (const t of tabs) {
        const key = String(resolveOwner(t) ?? "");
        const entry = byProject[key] || (byProject[key] = { tabs: [], activeIndex: 0 });
        if (entry.tabs.length >= 12) continue;
        // 任务详情按需重建：不落盘，否则重启会恢复出第二、第三个同名标签
        if (t.kind === "task") continue;
        entry.tabs.push({
          kind: t.kind, title: t.title, cwd: t.cwd, taskId: t.taskId, branch: t.branch ?? null,
          renamed: t.renamed, url: t.url, rel: t.rel, rootDir: t.rootDir,
          root: t.root ? serializeNode(t.root) : undefined,
        });
      }
      for (const [key, entry] of Object.entries(byProject)) {
        const want = activeByProject.current[key];
        entry.activeIndex = Math.max(0, tabs.filter((t) => String(resolveOwner(t) ?? "") === key).findIndex((t) => t.id === want));
      }
      try { localStorage.setItem(TABS_STORE_KEY, JSON.stringify(byProject)); } catch { /* 空间满 / 隐私模式忽略 */ }
    }, 500);
  }, [tabs]);

  const prevProjectKey = useRef(state.activeProjectId ?? null);
  useEffect(() => {
    const key = state.activeProjectId ?? null;
    if (prevProjectKey.current === key) return;
    prevProjectKey.current = key;
    // 对话跟着项目走，不被“上次看的是哪个终端标签”抢走
    if (face === "chat") return;
    const mine = tabs.filter((t) => resolveOwner(t) === key);
    if (!mine.length) return;
    const want = activeByProject.current[String(key)];
    setActive(mine.some((m) => m.id === want) ? want : mine[mine.length - 1].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.activeProjectId]);
  const activeTab = tabs.find((t) => t.id === active) ?? null;
  /**
   * 这条终端属于哪个任务：标签上的 taskId 优先，其次问终端记录（重启恢复的标签只有记录里还有 todoId）。
   * 「在对话里继续」用它，不再依赖标签上那个会丢的字段。
   */
  const continueTaskId = activeTab?.taskId
    || (state.terminals || []).find((t) => t.id === (activeTab?.root ? firstPane(activeTab.root).terminalId : null))?.todoId
    || null;
  const activeFocusedId = activeTab?.root ? (activeTab.focusedPaneId ?? firstPane(activeTab.root).id) : null;
  const activePane = activeTab?.root && activeFocusedId ? findPaneById(activeTab.root, activeFocusedId) : null;
  const activeUrl = activePane ? urlByPane[activePane.id] : undefined;
  /**
   * 一次运行的纵横两面：对话是它的 ACP 面，终端是它的 pty 面。
   * 两面必须指向**同一条 run**：在对话里看着 #12，切到终端不能变成 #13 的 shell。
   */
  const pairTaskId = face === "chat" ? (todo?.id ?? null) : (continueTaskId ?? null);
  const pairThreadId = pairTaskId ? (state.threads.find((t) => t.todoId === pairTaskId)?.id ?? null) : null;
  /** 当前任务已打开的终端面（它的 run 绑了 pty）；没有就是没有终端面，不造假标签 */
  const pairTerminalTab = pairTaskId ? (tabs.find((t) => t.kind === "terminal" && t.taskId === pairTaskId) ?? null) : null;
  /* 能在终端里直接跑的 Agent（dsh 走 ACP，不在这一列） */
  const terminalAgents = state.agents.filter((a) => a.chatRuntime === "terminal" && a.chatRunnable !== false);

  useEffect(() => { try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch { /* ignore */ } }, [zoom]);

  // 终端里打印出 dev server 地址 → 记住并给出「打开预览」入口
  useEffect(() => window.harness.onTerminalUrl(({ id, url }) => {
    const paneId = termToPane.current[id];
    if (paneId) setUrlByPane((map) => ({ ...map, [paneId]: url }));
    if (url) setLastUrl(url);
  }), []);

  // 切标签 / 切窗格时关闭查找，避免搜索栏留在别的终端上
  useEffect(() => { setSearchPaneId(null); }, [active, activeFocusedId]);

  const makePane = useCallback((init: { cwd: string; title?: string; terminalId?: string; hostId?: string | null; branch?: string | null }): PaneState => ({
    id: `p${seq.current++}`,
    cwd: init.cwd,
    title: init.title || (init.hostId ? "远端 shell" : basename(init.cwd)),
    hostId: init.hostId ?? null,
    terminalId: init.terminalId,
    branch: init.branch || null,
  }), []);

  const addTab = useCallback((init: { cwd: string; title?: string; taskId?: string; terminalId?: string; hostId?: string | null; branch?: string | null; ownerKey?: string | null }) => {
    const pane = makePane(init);
    const tab: Tab = {
      id: `t${seq.current++}`,
      ownerKey: init.ownerKey ?? state.activeProjectId ?? null,
      kind: "terminal",
      cwd: pane.cwd,
      title: pane.title,
      taskId: init.taskId,
      branch: init.branch || null,
      root: { type: "pane", pane },
      focusedPaneId: pane.id,
    };
    setTabs((list) => [...list, tab]);
    setActive(tab.id);
    // 标签只有终端面才可见：新开/接管的终端要顺带把面切过去
    setFace("terminal");
    setFocusToken((n) => n + 1);
    return tab;
  }, [makePane, state.activeProjectId]);

  // 只有一个预览标签：打开文件 = 切成文件模式，打开 URL = 切成地址模式（不新增标签）
  const openFilePreviewTab = useCallback((req: { rel: string; name?: string; root?: string }) => {
    if (!req.rel) return;
    const root = req.root || "";
    const title = req.name || req.rel.split("/").pop() || "预览";
    const target = findPreviewLocation(tabs);
    if (target) {
      setTabs((list) => list.map((t) => {
        if (t.id !== target.tab.id) return t;
        if (target.paneId && t.root) {
          return { ...t, root: updatePaneNode(t.root, target.paneId, { kind: "file", rel: req.rel, rootDir: root, url: undefined, title }) };
        }
        return { ...t, kind: "preview", rel: req.rel, rootDir: root, url: undefined, title: t.renamed ? t.title : title };
      }));
      setActive(target.tab.id);
      setFace("terminal");
      setFocusToken((n) => n + 1);
      return;
    }
    const tab: Tab = {
      id: `t${seq.current++}`, kind: "preview", ownerKey: state.activeProjectId ?? null,
      cwd: root || state.projectPath, title, rel: req.rel, rootDir: root,
    };
    setTabs((list) => [...list, tab]);
    setActive(tab.id);
    setFocusToken((n) => n + 1);
  }, [tabs, state.projectPath]);

  /** 一键发送：直接写进当前窗格的 pty，和手打完全一样 */
  const runQuickCommand = useCallback((cmd: TermQuickCommand) => {
    const termId = activePane?.terminalId;
    if (!termId) return;
    void window.harness.terminalInput(termId, cmd.appendEnter ? `${cmd.content}\r` : cmd.content);
    setFocusToken((n) => n + 1);
  }, [activePane?.terminalId]);

  /** 终端里点文件路径（path:line）→ 在文件预览标签里打开；只认项目内的路径 */
  const openPathFromTerminal = useCallback((target: string) => {
    const clean = target.replace(/:\d+(?::\d+)?$/, "").replace(/^["'`]|["'`]$/g, "");
    if (!clean) return;
    const root = (state.projectPath || "").replace(/\/+$/, "");
    let rel = clean;
    if (clean.startsWith("/")) {
      if (!root || !clean.startsWith(`${root}/`)) return;
      rel = clean.slice(root.length + 1);
    } else if (clean.startsWith("~/")) {
      return;
    }
    rel = rel.replace(/^\.\//, "");
    if (!rel || rel.split("/").includes("..")) return;
    openFilePreviewTab({ rel });
  }, [openFilePreviewTab, state.projectPath]);

  /** 接管 pi 会话：先列出这个目录的会话让人选，再接管选中的那段 */
  const adoptPiSession = useCallback(async (id: string, cwd?: string) => {
    try {
      const res = await act?.("adoptAgentSession", { agent: "pi", cwd: cwd || state.projectPath, id });
      if (res?.threadId) {
        onFocusThread?.(res.threadId);
        setFace("chat");
        setFocusToken((n) => n + 1);
      }
    } catch (err) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: String((err as Error)?.message || err) }));
    }
  }, [act, onFocusThread, state.projectPath]);

  const openPiPicker = useCallback(async (cwd: string | undefined, point: MenuPoint) => {
    try {
      const res = await act?.("agentSessions", { cwd: cwd || state.projectPath });
      const list = (res?.pi || []).slice(0, 8);
      if (!list.length) {
        window.dispatchEvent(new CustomEvent("harness:toast", { detail: "这个目录下没有可接管的 pi 会话" }));
        return;
      }
      setPiMenu({
        point,
        items: [
          { head: "接管 pi 会话（续写同一段会话）" },
          ...list.map((s: { id: string; title?: string; updatedAt?: number }) => ({
            label: (s.title || s.id).slice(0, 48),
            hint: s.updatedAt ? new Date(s.updatedAt).toISOString().slice(5, 10) : "",
            run: () => void adoptPiSession(s.id, cwd),
          })),
        ],
      });
    } catch {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: "读取 pi 会话失败" }));
    }
  }, [act, adoptPiSession, state.projectPath]);

  /** 接管一条已经在跑的终端：对话面 = 同一条 pty，发消息直接写进去（不重启进程） */
  const adoptInChat = useCallback(async (terminalId?: string) => {
    if (!terminalId) return;
    try {
      const res = await act?.("adoptTerminal", { terminalId });
      if (res?.threadId) {
        onFocusThread?.(res.threadId);
        setFace("chat");
        setFocusToken((n) => n + 1);
      }
    } catch { /* 终端已关闭 / 无权限：保持原样 */ }
  }, [act, onFocusThread]);

  useEffect(() => {
    if (!threadId) return;
    const latest = [...state.runs].reverse().find((r) => r.threadId === threadId);
    if (!latest || !["completed", "failed", "cancelled"].includes(latest.status)) return;
    if (seenRunIds.current.has(latest.id)) return;
    seenRunIds.current.add(latest.id);
    // 只提示「刚刚跑完」的：启动时别为历史 run 亮灯
    if (face === "terminal" && (latest.endedAt || 0) > Date.now() - 60_000) setChatPulse(true);
  }, [state.runs, threadId, face]);

  useEffect(() => {
    if (face === "chat" && chatPulse) setChatPulse(false);
  }, [face, chatPulse]);

  const activate = useCallback((tabId: string, paneId?: string) => {
    setActive(tabId);
    setFace("terminal");
    if (paneId) setTabs((list) => list.map((t) => (t.id === tabId ? { ...t, focusedPaneId: paneId } : t)));
    setFocusToken((n) => n + 1);
    // 终端面被选中 = 把对话面也拉到同一条 run：两面始终在说同一件事
    const tab = tabs.find((t) => t.id === tabId);
    const taskId = tab?.taskId
      || (state.terminals || []).find((t) => t.id === (tab?.root ? firstPane(tab.root).terminalId : null))?.todoId
      || null;
    const want = taskId ? state.threads.find((t) => t.todoId === taskId)?.id : null;
    if (want && want !== threadId) onFocusThread?.(want);
  }, [tabs, state.terminals, state.threads, threadId, onFocusThread]);

  /** 切到某个对象的另一面：对话 ↔ 终端，不新建标签、不重排列表 */
  const switchFace = useCallback((next: PaneFace) => {
    if (next === "chat") {
      // 先钉住同一条 run，再切面：对话面打开时就已经聚焦在这次的产出卡上
      if (pairTaskId && onContinueInChat) onContinueInChat(pairTaskId);
      else if (pairThreadId) onFocusThread?.(pairThreadId);
      setFace("chat");
      setFocusToken((n) => n + 1);
      return;
    }
    if (pairTerminalTab) activate(pairTerminalTab.id);
    else setFace("terminal");
  }, [pairTaskId, pairThreadId, pairTerminalTab, onContinueInChat, onFocusThread, activate]);

  /**
   * 任务详情是标签栏里的一个固定标签（和「对话」并列的前两个之一）。
   * ensure=true 时只保证它存在、不抢焦点——选中任务后就一直能看见「任务详情 · #KEY」，
   * 不用再猜「详情去哪了」。
   */
  const ensureTaskTab = useCallback((focus: boolean) => {
    // 恢复出来的老标签 id 不是固定的：按 kind 去重，保证全应用只有一个「任务详情」
    const existing = tabs.find((t) => t.kind === "task");
    if (existing) {
      if (focus) { setActive(existing.id); setFocusToken((n) => n + 1); }
      return;
    }
    setTabs((list) => [
      ...list.filter((t) => t.kind !== "task"),
      { id: TASK_TAB_ID, kind: "task" as const, ownerKey: todo?.projectId ?? state.activeProjectId ?? null, cwd: state.projectPath, title: "任务" },
    ]);
    if (focus) { setActive(TASK_TAB_ID); setFocusToken((n) => n + 1); }
  }, [tabs, state.projectPath, todo?.projectId, state.activeProjectId]);
  const openTaskTab = useCallback(() => ensureTaskTab(true), [ensureTaskTab]);

  // 从 TODO 的「详情」动作切过来
  useEffect(() => {
    const on = () => openTaskTab();
    window.addEventListener("harness:task-detail", on);
    return () => window.removeEventListener("harness:task-detail", on);
  }, [openTaskTab]);

  /** 对话不是标签：进/出这个面不新建标签、不动标签顺序、不影响 pty */
  const openChatTab = useCallback(() => {
    setFace("chat");
    setFocusToken((n) => n + 1);
  }, []);

  /**
   * 三个事件别混：
   *  - `harness:chat-tab`     = **打开**对话面（幂等；openSession / focus-chat / 产出卡「在对话里继续」都发它）
   *  - `harness:terminal-tab` = **打开**终端面（幂等；「切到终端继续」发它）
   *  - `harness:face-toggle`  = ⌘J：在两面之间来回切
   * 之前 `harness:chat-tab` 被写成 toggle，程序化「打开对话」一按就翻回终端（两面互相迁移直接失效）。
   */
  useEffect(() => {
    const openChat = () => openChatTab();
    const openTerminal = () => setFace("terminal");
    const toggle = () => setFace((f) => (f === "chat" ? "terminal" : "chat"));
    window.addEventListener("harness:chat-tab", openChat);
    window.addEventListener("harness:terminal-tab", openTerminal);
    window.addEventListener("harness:face-toggle", toggle);
    return () => {
      window.removeEventListener("harness:chat-tab", openChat);
      window.removeEventListener("harness:terminal-tab", openTerminal);
      window.removeEventListener("harness:face-toggle", toggle);
    };
  }, [openChatTab]);

  const patchTab = useCallback((tabId: string, patch: Partial<Tab>) => {
    setTabs((list) => list.map((t) => (t.id === tabId ? { ...t, ...patch } : t)));
  }, []);

  const patchPane = useCallback((tabId: string, paneId: string, patch: Partial<PaneState>) => {
    setTabs((list) => list.map((t) => (t.id === tabId && t.root ? { ...t, root: updatePaneNode(t.root, paneId, patch) } : t)));
  }, []);

  const focusPane = useCallback((tabId: string, paneId: string) => {
    setTabs((list) => list.map((t) => (t.id === tabId ? { ...t, focusedPaneId: paneId } : t)));
    setActive(tabId);
    setFace("terminal");
    setFocusToken((n) => n + 1);
  }, []);

  const newTerminal = useCallback((hostId?: string) => {
    const host = hostId ? (state.hosts || []).find((h) => h.id === hostId) : null;
    if (host) {
      const cwd = String(host.defaultCwd || "").trim();
      addTab({ cwd, title: `${host.name} · shell`, hostId: host.id });
      return;
    }
    // 当前标签属于别的项目时，别拿它的 cwd：新终端落在当前项目路径
    const sameProject = activeTab ? tabBelongs(activeTab) : false;
    const cwd = (sameProject && activePane?.cwd) || state.projectPath;
    addTab({ cwd, title: basename(cwd) });
  }, [activePane?.cwd, activeTab, state.activeProjectId, state.projectPath, addTab, state.hosts]);

  // 终端优先：不先建任务，直接在当前 cwd 起一个原生 CLI Agent（dsh 走 ACP，不在这里）
  const launchAgent = useCallback(async (agentId: string) => {
    const agent = state.agents.find((a) => a.id === agentId);
    if (!agent) return;
    const remote = agent.hostId && agent.hostId !== "h-local";
    const host = remote ? (state.hosts || []).find((h) => h.id === agent.hostId) : null;
    // 远端 Agent 的 cwd 必须是远端路径：本地项目路径在目标机不存在
    const cwd = remote ? (agent.cwd || host?.defaultCwd || "") : (activePane?.cwd || todo?.cwd || state.projectPath);
    try {
      const res = await window.harness.createTerminal(cwd, {
        agentId: agent.id,
        hostId: agent.hostId && agent.hostId !== "h-local" ? agent.hostId : undefined,
        projectId: agent.projectId || state.activeProjectId || undefined,
        // 探索：创建受管 run（todoId 空），之后可在右键「关联到任务」原样挂上去
        explore: true,
        cols: 120,
        rows: 32,
      });
      if (res?.id) {
        addTab({ cwd: res.cwd || cwd, title: agent.name, terminalId: res.id, hostId: res.hostId || null });
        window.dispatchEvent(new CustomEvent("harness:toast", { detail: `已启动 ${agent.name} · 探索（右键可关联任务）` }));
      }
    } catch (err) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: `启动 Agent 失败：${String((err as Error)?.message || err)}` }));
    }
  }, [state.agents, state.activeProjectId, state.projectPath, activePane?.cwd, todo?.cwd, addTab]);

  /** 对象动作：把当前窗格的终端关联到选中任务（探索 run 原样关联；手动终端只改归属） */
  const attachActivePaneTodo = useCallback(async () => {
    const terminalId = activePane?.terminalId;
    if (!terminalId || !todo || !activeTab) return;
    try {
      await window.harness.action("attachTerminalToTask", { terminalId, todoId: todo.id });
      patchTab(activeTab.id, { taskId: todo.id });
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: `已关联到 ${todo.key}` }));
    } catch (err) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: String((err as Error)?.message || err) }));
    }
  }, [activePane?.terminalId, activeTab, todo, patchTab]);

  /** 对象动作：真的结束这条 pty（杀进程；有关联 run 会由主进程结算） */
  const stopActivePaneTerminal = useCallback(() => {
    const terminalId = activePane?.terminalId;
    if (!terminalId) return;
    void window.harness.closeTerminal(terminalId);
  }, [activePane?.terminalId]);

  // 预览是终端的一个标签页：已存在就导航 + 激活，否则新建
  const openPreview = useCallback((url: string) => {
    if (!url) return;
    setPreviewReq({ url, n: Date.now() });
    const target = findPreviewLocation(tabs);
    if (target) {
      setTabs((list) => list.map((t) => {
        if (t.id !== target.tab.id) return t;
        if (target.paneId && t.root) {
          return { ...t, root: updatePaneNode(t.root, target.paneId, { kind: "preview", url, rel: undefined, rootDir: undefined, title: previewTitle(url) }) };
        }
        return { ...t, kind: "preview", url, rel: undefined, rootDir: undefined, title: t.renamed ? t.title : previewTitle(url) };
      }));
      setActive(target.tab.id);
    } else {
      const tab: Tab = { id: `t${seq.current++}`, kind: "preview", ownerKey: state.activeProjectId ?? null, cwd: state.projectPath, title: previewTitle(url), url };
      setTabs((list) => [...list, tab]);
      setActive(tab.id);
    }
    setFocusToken((n) => n + 1);
  }, [tabs, state.projectPath]);

  // 命令面板 / 工具栏入口：优先复用已打开的预览标签，否则用
  // 当前窗格识别的地址 → 最近一次识别 → 设置里的默认预览地址
  const showPreview = useCallback(() => {
    const target = findPreviewLocation(tabs);
    if (target) { activate(target.tab.id); return; }
    openPreview(activeUrl || lastUrl || previewHomeUrl || "http://localhost:5173/");
  }, [tabs, activate, openPreview, activeUrl, lastUrl, previewHomeUrl]);

  // 显式新建预览：最多 3 个，避免后台 webview 太多
  const newPreviewTab = useCallback((url?: string) => {
    if (previewCount(tabs) >= 6) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: "最多同时打开 6 个预览页；先关闭一个再新建" }));
      return;
    }
    const target = (url || activeUrl || lastUrl || previewHomeUrl || "http://localhost:5173/").trim();
    const tab: Tab = { id: `t${seq.current++}`, kind: "preview", ownerKey: state.activeProjectId ?? null, cwd: state.projectPath, title: previewTitle(target), url: target };
    setTabs((list) => [...list, tab]);
    setActive(tab.id);
    setFocusToken((n) => n + 1);
  }, [tabs, activeUrl, lastUrl, previewHomeUrl, state.projectPath]);

  const splitFocused = useCallback((dir: SplitDir) => {
    const tab = tabs.find((t) => t.id === active);
    if (!tab || tab.kind !== "terminal" || !tab.root) return;
    const focusedId = tab.focusedPaneId ?? firstPane(tab.root).id;
    const src = findPaneById(tab.root, focusedId) ?? firstPane(tab.root);
    const pane = makePane({ cwd: src.cwd, title: basename(src.cwd) });
    const root = insertSplitNode(tab.root, src.id, pane, dir, `s${seq.current++}`);
    setTabs(tabs.map((t) => (t.id === tab.id ? { ...t, root, focusedPaneId: pane.id } : t)));
    setFocusToken((n) => n + 1);
    setSearchPaneId(null);
  }, [tabs, active, makePane]);

  const forgetPanes = useCallback((paneIds: string[]) => {
    if (!paneIds.length) return;
    setUrlByPane((map) => {
      const next = { ...map };
      for (const id of paneIds) delete next[id];
      return next;
    });
    for (const [termId, paneId] of Object.entries(termToPane.current)) {
      if (paneIds.includes(paneId)) delete termToPane.current[termId];
    }
  }, []);

  const close = useCallback((tabId: string) => {
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const tab = tabs[idx];
    forgetPanes(collectPaneIds(tab.root));
    // 任务详情标签会跟着选中的任务自己回来，不进「重开」栈（否则会和自动生成的那张打架）
    if (tab.kind !== "task") {
      closedTabs.current = [
        ...closedTabs.current.filter((item) => item.tab.id !== tab.id),
        { tab, projectId: state.activeProjectId ?? null },
      ].slice(-12);
    }
    const next = tabs.filter((t) => t.id !== tabId);
    setTabs(next);
    if (active === tabId) {
      const fallback = next[Math.min(idx, next.length - 1)] ?? next.at(-1) ?? null;
      setActive(fallback?.id ?? null);
      if (fallback) setFocusToken((n) => n + 1);
    }
    setSearchPaneId(null);
    setRenaming((cur) => (cur === tabId ? null : cur));
  }, [tabs, active, forgetPanes, state.activeProjectId]);

  /** ⌘⇧T：重开刚关掉的标签。只看当前项目，找不到就说一声（不建新终端） */
  const reopenClosedTab = useCallback(() => {
    const idx = closedTabs.current.map((item) => item.projectId).lastIndexOf(state.activeProjectId ?? null);
    if (idx < 0) {
      window.dispatchEvent(new CustomEvent("harness:toast", { detail: { message: "没有可重开的标签" } }));
      return;
    }
    const [{ tab }] = closedTabs.current.splice(idx, 1);
    setTabs((list) => (list.some((t) => t.id === tab.id) ? list : [...list, { ...tab, attention: false }]));
    setActive(tab.id);
    setFocusToken((n) => n + 1);
  }, [state.activeProjectId]);

  // 关闭当前窗格；最后一个窗格时关闭整个标签
  const closeFocusedPane = useCallback((tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.kind !== "terminal" || !tab.root || tab.root.type === "pane") { close(tabId); return; }
    const focusedId = tab.focusedPaneId ?? firstPane(tab.root).id;
    const root = removePaneNode(tab.root, focusedId);
    if (!root) { close(tabId); return; }
    forgetPanes([focusedId]);
    const focusId = findPaneById(root, focusedId) ? focusedId : firstPane(root).id;
    setTabs(tabs.map((t) => (t.id === tabId ? { ...t, root, focusedPaneId: focusId } : t)));
    setFocusToken((n) => n + 1);
    setSearchPaneId(null);
  }, [tabs, close, forgetPanes]);

  const closePane = useCallback((tabId: string, paneId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab?.root) return;
    const root = removePaneNode(tab.root, paneId);
    if (!root) { close(tabId); return; }
    forgetPanes([paneId]);
    const nextFocus = findPaneById(root, tab.focusedPaneId || "") ? (tab.focusedPaneId || firstPane(root).id) : firstPane(root).id;
    setTabs(tabs.map((t) => (t.id === tabId ? { ...t, root, focusedPaneId: nextFocus } : t)));
    setFocusToken((n) => n + 1);
    setSearchPaneId(null);
  }, [tabs, close, forgetPanes]);

  // 把预览标签拖进某个 pty 窗格：生成 preview/file pane，并移除原预览标签。
  const movePreviewToPane = useCallback((data: PreviewDragData, targetTabId: string, targetPaneId: string, dir: SplitDir, side: "before" | "after") => {
    const target = tabs.find((t) => t.id === targetTabId);
    if (!target?.root || target.kind !== "terminal") return;
    const pane: PaneState = {
      id: `p${seq.current++}`,
      cwd: data.rootDir || state.projectPath,
      title: data.title || (data.rel ? "预览" : previewTitle(data.url || "")),
      kind: data.rel ? "file" : "preview",
      url: data.url,
      rel: data.rel,
      rootDir: data.rootDir,
    };
    const root = insertSplitNodeAt(target.root, targetPaneId, pane, dir, `s${seq.current++}`, side);
    const source = data.sourceTabId ? tabs.find((t) => t.id === data.sourceTabId) : null;
    if (source) forgetPanes(collectPaneIds(source.root));
    const next = tabs
      .filter((t) => !data.sourceTabId || t.id !== data.sourceTabId)
      .map((t) => (t.id === targetTabId ? { ...t, root, focusedPaneId: pane.id } : t));
    setTabs(next);
    setActive(targetTabId);
    setFocusToken((n) => n + 1);
    setSearchPaneId(null);
  }, [tabs, state.projectPath, forgetPanes]);

  // 右键「在右侧打开预览」：优先搬当前预览标签；没有预览就用当前窗格 URL/默认地址。
  const splitPreviewFocused = useCallback(() => {
    const tab = tabs.find((t) => t.id === active);
    if (!tab || tab.kind !== "terminal" || !tab.root) return;
    const target = tab.focusedPaneId ?? firstPane(tab.root).id;
    const preview = findPreviewLocation(tabs);
    if (preview?.paneId) {
      // 已经在别的 pane 里：先切过去，避免复制出第二个 webview。
      setActive(preview.tab.id);
      setFocusToken((n) => n + 1);
      return;
    }
    const url = preview?.tab.url || activeUrl || lastUrl || previewHomeUrl || "http://localhost:5173/";
    const data: PreviewDragData = preview
      ? { sourceTabId: preview.tab.id, title: preview.tab.title, kind: preview.tab.kind === "file" ? "file" : "preview", url: preview.tab.url, rel: preview.tab.rel, rootDir: preview.tab.rootDir }
      : { sourceTabId: "", title: previewTitle(url), kind: "preview", url };
    movePreviewToPane(data, tab.id, target, "row", "after");
  }, [tabs, active, activeUrl, lastUrl, previewHomeUrl, movePreviewToPane]);

  const closeActiveSurface = useCallback(() => {
    if (!activeTab) return;
    if (activeTab.kind === "terminal") closeFocusedPane(activeTab.id);
    else close(activeTab.id);
  }, [activeTab, close, closeFocusedPane]);

  const cycleTab = useCallback((dir: 1 | -1) => {
    const order = tabs.map((t) => t.id);
    if (!order.length) return;
    const idx = Math.max(0, order.indexOf(String(active)));
    const next = order[(idx + dir + order.length) % order.length];
    if (next) activate(next);
  }, [tabs, active, activate, chat]);

  const changeRatio = useCallback((tabId: string, splitId: string, delta: number) => {
    setTabs((list) => list.map((t) => {
      if (t.id !== tabId || !t.root) return t;
      return { ...t, root: updateRatioNode(t.root, splitId, delta) };
    }));
  }, []);

  // ⌘⌥←/→/↑/↓：按屏幕几何位置把焦点移到相邻窗格
  const focusDir = useCallback((dir: FocusDir) => {
    const tab = tabs.find((t) => t.id === active);
    if (!tab?.root) return;
    const curId = tab.focusedPaneId ?? firstPane(tab.root).id;
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".term-pane-leaf[data-pane-id]"));
    const curEl = nodes.find((el) => el.dataset.paneId === curId);
    if (!curEl) return;
    const c = curEl.getBoundingClientRect();
    const cx = c.left + c.width / 2;
    const cy = c.top + c.height / 2;
    let best: { id: string; dist: number } | null = null;
    for (const el of nodes) {
      const id = el.dataset.paneId;
      if (!id || id === curId) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const ok = dir === "left" ? x < cx - 4 : dir === "right" ? x > cx + 4 : dir === "up" ? y < cy - 4 : y > cy + 4;
      if (!ok) continue;
      const dist = Math.abs(x - cx) + Math.abs(y - cy);
      if (!best || dist < best.dist) best = { id, dist };
    }
    if (best) focusPane(active!, best.id);
  }, [tabs, active, focusPane]);

  const changeZoom = useCallback((delta: number) => {
    setZoom((z) => Math.max(MIN_FONT - terminalFontSize, Math.min(MAX_FONT - terminalFontSize, z + delta)));
  }, [terminalFontSize]);

  // 终端里调标题：更新窗格；聚焦窗格再同步到标签标题（用户重命名过则不动）
  const onPaneTitle = useCallback((tabId: string, paneId: string, title: string) => {
    setTabs((list) => list.map((t) => {
      if (t.id !== tabId || !t.root) return t;
      const root = updatePaneNode(t.root, paneId, { title });
      const focused = t.focusedPaneId ?? firstPane(t.root).id;
      return { ...t, root, title: t.renamed ? t.title : paneId === focused ? title : t.title };
    }));
  }, []);

  // 每个项目一个终端：切回已经开过的项目时复用同 cwd 的空标签，不要每次切换都叠一个
  const lastProject = useRef("");
  useEffect(() => {
    if (lastProject.current === state.projectPath) return;
    lastProject.current = state.projectPath;
    const reuse = tabs.find((t) => !t.taskId && t.kind === "terminal" && t.cwd === state.projectPath);
    if (reuse) { setActive(reuse.id); setFace("terminal"); return; } // 该项目还没有终端时才走下面新建
    addTab({ cwd: state.projectPath, title: basename(state.projectPath) });
    // 首次进这个项目：先落在对话上（以前工作台左侧就是 Chat，行为不变）
    if (chat) setFace("chat");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.projectPath]);

  // 选中任务 = 打开它的 Chat（App.selectTodo 已切 thread），终端槽位按运行时决定：
  //   · 终端型（agent.chatRuntime === "terminal" 或 run.runtime === "terminal" / 有 terminalId）
  //     → 有绑定标签就聚焦并切到「终端」视图；没有绑定标签就什么都不动（不去看别人的终端）
  //   · ACP 型 → 看「任务」详情；如果当前停在别的任务的终端上，也切回「任务」
  // 任何情况下都**不新建**终端：终端 run 由 main 的 terminal-adopt 建标签，手动绑定用工具栏「接入 #KEY」。
  useEffect(() => {
    if (!todo) return;
    const run = [...state.runs].reverse().find((r) => r.todoId === todo.id);
    const agent = state.agents.find((a) => a.id === todo.agentId);
    const isTerminal = Boolean(run?.terminalId) || run?.runtime === "terminal" || agent?.chatRuntime === "terminal";
    const bound = tabs.find((t) => t.taskId === todo.id);
    if (bound) {
      setActive(bound.id);
      setFocusToken((n) => n + 1);
      if (!isTerminal) ensureTaskTab(false);
      return;
    }
    if (isTerminal) return;
    // 选中任务：任务详情标签始终在位；当前既不在对话、也不是这个任务的标签时，切到详情
    // （原来停在某个终端 / 预览上，点任务却什么都不变，是「看不到详情」的主因）
    ensureTaskTab(false);
    const current = tabs.find((t) => t.id === active);
    const showingThisTask = face === "chat" || current?.kind === "task" || current?.taskId === todo.id;
    if (!showingThisTask) openTaskTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo?.id]);

  // 后台标签页被激活时清掉 attention
  useEffect(() => {
    if (!active) return;
    setTabs((list) => list.map((t) => (t.id === active && t.attention ? { ...t, attention: false } : t)));
  }, [active]);

  useEffect(() => {
    const onNew = () => newTerminal();
    const onClose = () => closeActiveSurface();
    const onReopen = () => reopenClosedTab();
    const onPreview = () => showPreview();
    const onSplit = (e: Event) => splitFocused((e as CustomEvent).detail === "col" ? "col" : "row");
    // 文件预览 / 在终端打开：消费共享队列（面板收起时由 App 先展开，挂载后再消费）
    const consumeRequests = () => {
      const pending = takeTerminalRequests();
      if (pending.cwd) addTab({ cwd: pending.cwd, title: basename(pending.cwd) });
      if (pending.file) openFilePreviewTab(pending.file);
      const adopt = takeTerminalAdopt();
      if (adopt) {
        const rec = (state.terminals || []).find((x) => x.id === adopt.terminalId);
        addTab({
          cwd: adopt.cwd, title: adopt.title || basename(adopt.cwd), terminalId: adopt.terminalId,
          taskId: adopt.taskId, branch: adopt.branch,
          ownerKey: rec?.projectId ?? state.activeProjectId ?? null,
        });
      }
    };
    consumeRequests();
    window.addEventListener("harness:new-terminal", onNew);
    window.addEventListener("harness:close-terminal", onClose);
    window.addEventListener("harness:reopen-tab", onReopen);
    window.addEventListener("harness:open-preview", onPreview);
    window.addEventListener("harness:split-terminal", onSplit);
    window.addEventListener("harness:open-file-preview", consumeRequests);
    window.addEventListener("harness:open-terminal-at", consumeRequests);
    window.addEventListener("harness:adopt-terminal", consumeRequests);
    return () => {
      window.removeEventListener("harness:new-terminal", onNew);
      window.removeEventListener("harness:close-terminal", onClose);
      window.removeEventListener("harness:reopen-tab", onReopen);
      window.removeEventListener("harness:open-preview", onPreview);
      window.removeEventListener("harness:split-terminal", onSplit);
      window.removeEventListener("harness:open-file-preview", consumeRequests);
      window.removeEventListener("harness:open-terminal-at", consumeRequests);
      window.removeEventListener("harness:adopt-terminal", consumeRequests);
    };
  }, [newTerminal, closeActiveSurface, showPreview, splitFocused, addTab, openFilePreviewTab, reopenClosedTab]);

  // 标签过多时：滚轮纵向滚动 → 横向滚动，激活标签自动滚进可视区
  useEffect(() => {
    const strip = tabsRef.current;
    if (!strip) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY;
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    if (!active) return;
    const el = tabsRef.current?.querySelector<HTMLElement>(`[data-tab-id="${active}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);

  const openNewMenu = useCallback((el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    /* 右对齐触发器；上方开不下时 TermMenu 会自己夹回视口 */
    setNewMenu({ x: Math.max(8, rect.right - 208), y: rect.bottom + 6 });
  }, []);

  const remoteHosts = (state.hosts || []).filter((h) => h.kind !== "local");
  const newSurfaceItems: MenuItem[] = [
    { label: "对话（派活 / 纠偏）", hint: "⌘J", disabled: !chat, run: openChatTab },
    { label: "新建终端", hint: "⌘T", run: () => newTerminal() },
    ...(remoteHosts.length
      ? [
          { head: "远端 shell（新建标签）" } as MenuItem,
          ...remoteHosts.map((h): MenuItem => ({ label: `新建终端 · ${h.name}`, run: () => newTerminal(h.id) })),
        ]
      : []),
    { label: "新建预览页", run: () => newPreviewTab() },
    { label: todo ? `任务详情（${todo.key}）` : "任务详情", disabled: !todo, run: openTaskTab },
    "sep",
    { head: "打开 Agent 终端（探索，可后关联任务）" },
    ...(terminalAgents.length
      ? terminalAgents.map((a): MenuItem => ({ label: `${a.name} · ${a.cli}`, run: () => { void launchAgent(a.id); } }))
      : [{ label: "暂无终端 Agent", disabled: true, run: () => {} } as MenuItem]),
  ];

  // ── 后台与最近 ────────────────────────────────────────────────
  // 当前项目里「没有打开视图」的终端记录：活着的可恢复（关标签 ≠ 结束进程），
  // 已结束 / 已中断的可以重开看尾部。不显示数量，无常驻徽标（>0 才出现入口）。
  const openTerminalIds = useMemo(() => {
    const ids = new Set<string>();
    const walk = (node?: PaneNode) => {
      if (!node) return;
      if (node.type === "pane") { if (node.pane.terminalId) ids.add(node.pane.terminalId); return; }
      walk(node.a); walk(node.b);
    };
    for (const t of tabs) walk(t.root);
    return ids;
  }, [tabs]);
  const hiddenTerminals = useMemo(() => (state.terminals || [])
    .filter((t) => !openTerminalIds.has(t.id))
    .filter((t) => !t.projectId || t.projectId === state.activeProjectId)
    .filter((t) => Boolean(t.id)),
  [openTerminalIds, state.terminals, state.activeProjectId]);
  const runningHidden = hiddenTerminals
    .filter((t) => t.status === "running")
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 8);
  const endedHidden = hiddenTerminals
    .filter((t) => t.status !== "running")
    .sort((a, b) => (b.endedAt || b.createdAt || 0) - (a.endedAt || a.createdAt || 0))
    .slice(0, 8);
  const restoreTerminal = useCallback((rec: TerminalRecord) => {
    addTab({
      cwd: rec.cwd || state.projectPath,
      title: rec.title || basename(rec.cwd || state.projectPath),
      terminalId: rec.id,
      hostId: rec.hostId || null,
      taskId: rec.todoId || undefined,
      ownerKey: rec.projectId ?? state.activeProjectId ?? null,
    });
    setBgMenu(null);
  }, [addTab, state.projectPath, state.activeProjectId]);
  const openBgMenu = useCallback((el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setBgMenu({ x: Math.max(8, rect.right - 208), y: rect.bottom + 6 });
  }, []);
  const bgMenuItems: MenuItem[] = [
    ...(runningHidden.length ? [{ head: "仍在运行" }] : []),
    ...runningHidden.map((t): MenuItem => ({
      label: `${t.title || basename(t.cwd) || "终端"} · 运行中`,
      run: () => restoreTerminal(t),
    })),
    ...(runningHidden.length && endedHidden.length ? ["sep" as const] : []),
    ...(endedHidden.length ? [{ head: "最近结束" }] : []),
    ...endedHidden.map((t): MenuItem => ({
      label: `${t.title || basename(t.cwd) || "终端"} · ${terminalEndLabel(t)}`,
      run: () => restoreTerminal(t),
    })),
  ];

  return (
    <section className={`terminal-pane${maximized ? " pane-max-target" : ""}`} tabIndex={0} aria-label="终端">
      {/* 只留一行：标签 + 右侧窗格控制。查找 / 快捷命令 / 拆分在右键菜单里，新建在 ＋ 里 */}
      <div
        className="term-strip"
        onDoubleClick={(event) => { if (!(event.target as HTMLElement).closest("button,input")) onToggleMaximize?.(); }}
      >
      {context && (context.projectName || context.title) && (
        <div className="term-context" title={[context.projectName, context.title].filter(Boolean).join(" / ")}>
          {context.status && <span className={`dot ${context.statusCls || "slate"}`} aria-hidden="true" />}
          {context.projectName && <b>{context.projectName}</b>}
          {context.projectName && context.title && <i>/</i>}
          {context.title && <span className="ellipsis">{context.title}</span>}
          {context.status && <em>{context.status}</em>}
        </div>
      )}
      <div className="term-tabs" ref={tabsRef}>
        {projectTabs.map((t) => (
          <div
            key={t.id}
            data-tab-id={t.id}
            className={`term-tab ${face === "terminal" && t.id === active ? "on" : ""} ${t.attention ? "attention" : ""} ${t.kind === "preview" || t.kind === "file" ? "preview-drag" : ""}`}
            title={t.kind === "task" ? (todo ? `${todo.key} ${todo.title} · 任务详情` : "任务详情") : t.kind === "preview" ? `${t.url || (t.rel ? `${t.rootDir || ""}/${t.rel}` : "预览")} · 可拖到拆分的窗格` : `${t.cwd}${t.branch ? ` · ${t.branch}` : ""}`}
            draggable={t.kind === "preview" || t.kind === "file"}
            onDragStart={(e) => {
              if (t.kind !== "preview" && t.kind !== "file") return;
              const data: PreviewDragData = {
                sourceTabId: t.id, title: t.title,
                kind: t.rel ? "file" : "preview", url: t.url, rel: t.rel, rootDir: t.rootDir,
              };
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData(PREVIEW_MIME, JSON.stringify(data));
            }}
            onClick={() => activate(t.id)}
            onDoubleClick={() => { if (t.kind !== "task") setRenaming(t.id); }}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); close(t.id); } }}
          >
            {t.kind === "task"
              ? (todo?.key ? <span className="term-tab-icon">{todo.key}</span> : <EyeIcon size={14} className="term-tab-icon" />)
              : t.kind === "preview"
              ? (t.rel ? <FileVisual name={t.title} size={12} /> : <EyeIcon size={14} className="term-tab-icon" />)
              : <span className={`dot ${t.attention ? "amber" : t.taskId ? "green" : "slate"}`} />}
            {(state.terminals || []).some((rec) => rec.stalled && rec.status === "running"
              && t.kind !== "task"
              && (rec.todoId && t.taskId ? rec.todoId === t.taskId : rec.cwd === t.cwd)) && (
              <span className="term-stalled" title="这个终端 5 分钟没有新输出，可能卡住了">⚠</span>
            )}
            {(state.terminals || []).some((rec) => rec.controlBy === "user"
              && t.kind !== "task"
              && (rec.todoId && t.taskId ? rec.todoId === t.taskId : rec.cwd === t.cwd)) && (
              <span className="term-control" title="已接管终端：Agent 写入会被拒绝">✋</span>
            )}
            {renaming === t.id ? (
              <input
                className="term-rename"
                autoFocus
                defaultValue={t.title}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => { patchTab(t.id, { title: e.target.value.trim() || t.title, renamed: true }); setRenaming(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.currentTarget.blur(); }
                  else if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); }
                }}
              />
            ) : (
              <span className="ellipsis">{t.kind === "task" ? (todo ? `任务详情 · ${todo.key}` : "任务详情") : (t.title || (t.kind === "preview" ? "预览" : "终端"))}</span>
            )}
            <span className="term-close" title="关闭标签" onClick={(e) => { e.stopPropagation(); close(t.id); }}><XIcon size={11} /></span>
          </div>
        ))}
      </div>
      <div className="term-strip-actions">
        {activeUrl && (
          <button className="link" title={activeUrl} onClick={() => openPreview(activeUrl)}>预览 {portOf(activeUrl)}</button>
        )}
        {/*
          一次运行的两面：对话 / 终端。只有一个常驻入口（不是两个链接）：
          切过去 = 同一条 run 的另一个面，不新建标签、不改顺序。
        */}
        {chat && (
          <div className="term-face" role="group" aria-label="同一窗格的两面">
            <button
              className={`term-face-btn ${face === "chat" ? "on" : ""}${chatPulse ? " attention" : ""}`}
              title={chatPulse ? "对话面：后台刚跑完一轮（点开看结论）；⌘J 来回切" : "对话面：继续说事情（不新建任务）；⌘J 来回切"}
              aria-pressed={face === "chat"}
              onClick={() => switchFace("chat")}
            >对话{chatPulse ? <i className="face-dot" aria-hidden="true" /> : null}</button>
            <button
              className={`term-face-btn ${face === "terminal" ? "on" : ""}`}
              title="终端面：同一条 pty 自己接着敲；⌘J 来回切"
              aria-pressed={face === "terminal"}
              onClick={() => switchFace("terminal")}
            >终端</button>
          </div>
        )}
        {(runningHidden.length > 0 || endedHidden.length > 0) && (
          <button
            className="pane-collapse dark"
            title="后台与最近：查看未打开的终端视图"
            aria-label="后台与最近"
            aria-haspopup="menu"
            aria-expanded={Boolean(bgMenu)}
            onClick={(e) => openBgMenu(e.currentTarget)}
          ><ChevronDownIcon size={14} /></button>
        )}
        <button
          className="term-tab add"
          title="新建：终端 / 预览 / 任务详情 / Agent"
          aria-label="新建"
          aria-haspopup="menu"
          aria-expanded={Boolean(newMenu)}
          onClick={(e) => openNewMenu(e.currentTarget)}
        ><PlusIcon size={14} /></button>
        {onToggleMaximize && (
          <button className="pane-collapse dark" title={maximized ? "还原（Esc）" : "最大化"} aria-label={maximized ? "还原终端" : "最大化终端"} onClick={onToggleMaximize}>
            {maximized ? <PanelRestoreIcon size={14} /> : <PanelExpandIcon size={14} />}
          </button>
        )}
        {onCollapse && (
          <button className="pane-collapse dark" title="收起终端" aria-label="收起终端" onClick={onCollapse}>
            <PanelCollapseIcon size={14} />
          </button>
        )}
      </div>
      </div>
      <div className="term-body">
        {chat && (
          <div className="term-tab-surface chat-surface" style={{ display: face === "chat" ? "flex" : "none" }}>
            {chat}
          </div>
        )}
        {tabs.map((t) => {
          if (t.kind === "task") {
            return (
              <div key={t.id} className="term-tab-surface" style={{ display: face === "terminal" && t.id === active ? "flex" : "none" }}>
                <TaskDetail
                  state={state}
                  todo={todo}
                  act={act ?? (async () => null)}
                  onOpenThread={(id) => onOpenThread?.(id)}
                  onOpenRun={(runId) => onOpenRunFocus?.(runId)}
                />
              </div>
            );
          }
          if (t.kind === "file" || t.kind === "preview") {
            const isFileTab = Boolean(t.rel);
            return (
              <div key={t.id} className="term-tab-surface" style={{ display: face === "terminal" && t.id === active ? "flex" : "none" }}>
                <PreviewSurface
                  mode={isFileTab ? "file" : "web"}
                  file={isFileTab ? { name: t.title, rel: t.rel || "", root: t.rootDir } : undefined}
                  url={t.url}
                  root={previewRoot}
                  remoteHost={previewHost}
                  defaultUrl={previewHomeUrl || "http://localhost:5173/"}
                  autoOpenUrl={isFileTab ? undefined : previewReq?.url}
                  autoOpenKey={previewReq?.n}
                  active={t.id === active}
                  onOpenUrl={openPreview}
                  onPicked={onPickedContext}
                  onClose={() => close(t.id)}
                />
              </div>
            );
          }
          const focusedId = t.root ? (t.focusedPaneId ?? firstPane(t.root).id) : "";
          const multi = t.root ? paneCount(t.root) > 1 : false;
          return (
            <div key={t.id} className="term-tab-surface" style={{ display: face === "terminal" && t.id === active ? "flex" : "none" }}>
              {t.root && (
                <SplitSurface
                  node={t.root}
                  focusedId={focusedId}
                  renderPane={(pane) => (
                    pane.kind === "preview" || pane.kind === "file"
                      ? <PreviewPane
                          key={pane.id}
                          pane={pane}
                          active={t.id === active}
                          previewRoot={previewRoot}
                          previewHomeUrl={previewHomeUrl}
                          previewHost={previewHost}
                          onOpenUrl={(url) => patchPane(t.id, pane.id, { kind: "preview", url, rel: undefined, rootDir: undefined, title: previewTitle(url) })}
                          onPicked={onPickedContext}
                          onClose={() => closePane(t.id, pane.id)}
                        />
                      : <TermTab
                          key={pane.id}
                          projectId={resolveOwner(t)}
                          pane={pane}
                          multi={multi}
                          visible={t.id === active}
                          focused={focusedId === pane.id}
                          focusToken={focusToken}
                          searchOpen={searchPaneId === pane.id}
                          fontSize={fontSize}
                          scrollback={terminalScrollback}
                          onOpenSearch={() => setSearchPaneId(pane.id)}
                          onCloseSearch={() => setSearchPaneId(null)}
                          onNewTab={newTerminal}
                          onClosePane={() => closeFocusedPane(t.id)}
                          onSplit={splitFocused}
                          onOpenPreview={splitPreviewFocused}
                          onFocusDir={focusDir}
                          onFocus={() => focusPane(t.id, pane.id)}
                          onCycleTab={cycleTab}
                          onGotoTab={(index) => { const target = tabs[index]; if (target) activate(target.id); }}
                          onZoom={(delta) => { if (delta === 0) setZoom(0); else changeZoom(delta); }}
                          onTermId={(termId) => { termToPane.current[termId] = pane.id; patchPane(t.id, pane.id, { terminalId: termId }); }}
                          onUrl={(url) => setUrlByPane((map) => ({ ...map, [pane.id]: url }))}
                          onTitle={(title) => onPaneTitle(t.id, pane.id, title)}
                          onBell={() => { if (t.id !== active) patchTab(t.id, { attention: true }); }}
                          controlBy={(state.terminals || []).find((x) => x.id === pane.terminalId)?.controlBy || null}
                          onToggleControl={() => {
                            const termId = pane.terminalId;
                            if (!termId) return;
                            const taken = (state.terminals || []).find((x) => x.id === termId)?.controlBy === "user";
                            void act?.(taken ? "terminalReleaseControl" : "terminalTakeControl", { id: termId });
                          }}
                          onQuickCommands={(point) => setQcMenu(point)}
                          onRename={() => setRenaming(t.id)}
                          onEqualize={() => patchTab(t.id, { root: t.root ? equalizeRatios(t.root) : t.root })}
                          onOpenPath={openPathFromTerminal}
                          onAttachTodo={() => void attachActivePaneTodo()}
                          onAdoptInChat={pane.terminalId ? () => void adoptInChat(pane.terminalId) : undefined}
                          onAdoptPiChat={(point) => {
                            const rec = (state.terminals || []).find((x) => x.id === pane.terminalId);
                            void openPiPicker(rec?.cwd, point);
                          }}
                          attachDisabled={!todo || t.taskId === todo.id}
                          attachLabel={todo ? `关联到 ${todo.key}` : "关联到当前任务"}
                          onStopTerminal={pane.terminalId ? () => stopActivePaneTerminal() : undefined}
                          onHandOffWorkspace={pane.terminalId && handOffBots.length
                            ? (botId: string) => {
                                const rec = (state.terminals || []).find((x) => x.id === pane.terminalId);
                                handOffWorkspace(botId, {
                                  cwd: rec?.cwd || state.workspacePath || "",
                                  title: rec?.title || pane.title || "终端",
                                  branch: pane.branch || null,
                                  terminalId: pane.terminalId!,
                                });
                              }
                            : undefined}
                          handOffBots={handOffBots}
                        />
                  )}
                  onRatio={(splitId, delta) => changeRatio(t.id, splitId, delta)}
                  onPaneDrop={(paneId, dir, side, data) => movePreviewToPane(data, t.id, paneId, dir, side)}
                />
              )}
            </div>
          );
        })}
        {tabs.length === 0 && (
          <div className="term-empty">
            <div>没有打开的终端</div>
            <div className="term-empty-hint">
              需要跑 CLI 就直接在终端里输入命令{(() => {
                const clis = (state.cliCapabilities || []).slice(0, 3);
                if (!clis.length) return null;
                return <>（如 {clis.map((c, i) => <span key={c}>{i ? " / " : ""}<code>{c}</code></span>)}）</>;
              })()}。<br />
              想让机器人接手：右键左侧的项目 →「交给机器人」，在对话里说一声。
            </div>
          </div>
        )}
      </div>
      {newMenu && (
        <TermMenu point={newMenu} items={newSurfaceItems} onClose={() => setNewMenu(null)} />
      )}
      {bgMenu && bgMenuItems.length > 0 && (
        <TermMenu point={bgMenu} items={bgMenuItems} onClose={() => setBgMenu(null)} />
      )}
      {piMenu && (
        <TermMenu point={piMenu.point} items={piMenu.items} onClose={() => setPiMenu(null)} />
      )}
      {qcMenu && (
        <QuickCommandMenu
          point={qcMenu}
          commands={quick.commands}
          onRun={(cmd) => { runQuickCommand(cmd); setQcMenu(null); }}
          onEdit={(cmd) => { setQcMenu(null); setQcEdit({ cmd }); }}
          onCreate={() => { setQcMenu(null); setQcEdit({}); }}
          onRemove={(id) => quick.remove(id)}
          onClose={() => setQcMenu(null)}
        />
      )}
      {qcEdit && (
        <QuickCommandDialog
          initial={qcEdit.cmd}
          onSave={(cmd) => { quick.save(cmd); setQcEdit(null); }}
          onCancel={() => setQcEdit(null)}
        />
      )}
    </section>
  );
}

/** 拆分树 → 绝对定位的窗格/分隔条（所有窗格保持挂载，拆分不会重建已有 pty） */
type LayoutRect = { x: number; y: number; w: number; h: number };
type PanePlacement = { pane: PaneState; rect: LayoutRect };
type SplitPlacement = { split: Extract<PaneNode, { type: "split" }>; rect: LayoutRect };

function computeLayout(node: PaneNode, rect: LayoutRect, panes: PanePlacement[], splits: SplitPlacement[]) {
  if (node.type === "pane") { panes.push({ pane: node.pane, rect }); return; }
  splits.push({ split: node, rect });
  if (node.dir === "row") {
    const w = rect.w * node.ratio;
    computeLayout(node.a, { ...rect, w }, panes, splits);
    computeLayout(node.b, { x: rect.x + w, y: rect.y, w: rect.w - w, h: rect.h }, panes, splits);
  } else {
    const h = rect.h * node.ratio;
    computeLayout(node.a, { ...rect, h }, panes, splits);
    computeLayout(node.b, { x: rect.x, y: rect.y + h, w: rect.w, h: rect.h - h }, panes, splits);
  }
}

function SplitSurface({ node, focusedId, renderPane, onRatio, onPaneDrop }: {
  node: PaneNode;
  focusedId: string;
  renderPane: (pane: PaneState) => ReactNode;
  onRatio: (splitId: string, delta: number) => void;
  onPaneDrop?: (paneId: string, dir: SplitDir, side: "before" | "after", data: PreviewDragData) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<{ paneId: string; dir: SplitDir; side: "before" | "after" } | null>(null);
  const edgeFor = (e: any): { dir: SplitDir; side: "before" | "after" } => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / Math.max(1, box.width);
    const y = (e.clientY - box.top) / Math.max(1, box.height);
    const horizontal = Math.min(x, 1 - x) <= Math.min(y, 1 - y);
    return {
      dir: horizontal ? "row" : "col",
      side: horizontal ? (x < 0.5 ? "before" : "after") : (y < 0.5 ? "before" : "after"),
    };
  };
  const panes: PanePlacement[] = [];
  const splits: SplitPlacement[] = [];
  computeLayout(node, { x: 0, y: 0, w: 1, h: 1 }, panes, splits);
  return (
    <div className={`term-split-canvas ${panes.length > 1 ? "multi" : ""}`} ref={ref}>
      {panes.map(({ pane, rect }) => (
        <div
          key={pane.id}
          data-pane-id={pane.id}
          className={`term-pane-leaf ${pane.id === focusedId ? "focused" : ""}`}
          style={{
            left: `calc(${rect.x * 100}% + 3px)`,
            top: `calc(${rect.y * 100}% + 3px)`,
            width: `calc(${rect.w * 100}% - 6px)`,
            height: `calc(${rect.h * 100}% - 6px)`,
          }}
          onDragOver={(e) => {
            if (!onPaneDrop || !e.dataTransfer.types.includes(PREVIEW_MIME)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setDrop({ paneId: pane.id, ...edgeFor(e) });
          }}
          onDragLeave={(e) => {
            if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
            setDrop(null);
          }}
          onDrop={(e) => {
            if (!onPaneDrop || !e.dataTransfer.types.includes(PREVIEW_MIME)) return;
            const raw = e.dataTransfer.getData(PREVIEW_MIME);
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            const edge = drop?.paneId === pane.id ? drop : { paneId: pane.id, ...edgeFor(e) };
            setDrop(null);
            try { onPaneDrop(pane.id, edge.dir, edge.side, JSON.parse(raw)); } catch { /* ignore */ }
          }}
        >
          {renderPane(pane)}
          {drop?.paneId === pane.id && <div className={`term-drop-hint ${drop.dir}-${drop.side}`} />}
        </div>
      ))}
      {splits.map(({ split, rect }) => {
        const style = split.dir === "row"
          ? {
              left: `calc(${(rect.x + rect.w * split.ratio) * 100}% - 3px)`,
              top: `calc(${rect.y * 100}% + 3px)`,
              width: 6,
              height: `calc(${rect.h * 100}% - 6px)`,
            }
          : {
              left: `calc(${rect.x * 100}% + 3px)`,
              top: `calc(${(rect.y + rect.h * split.ratio) * 100}% - 3px)`,
              width: `calc(${rect.w * 100}% - 6px)`,
              height: 6,
            };
        return (
          <div key={split.id} className="term-gutter" style={style}>
            <Splitter
              orientation={split.dir === "row" ? "vertical" : "horizontal"}
              onDelta={(delta) => {
                const el = ref.current;
                if (!el) return;
                const extent = split.dir === "row" ? rect.w * el.clientWidth : rect.h * el.clientHeight;
                onRatio(split.id, delta / Math.max(1, extent - 6));
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

function PreviewPane({ pane, active, previewRoot, previewHomeUrl, previewHost, onOpenUrl, onPicked, onClose }: {
  pane: PaneState; active: boolean; previewRoot?: string; previewHomeUrl?: string;
  previewHost?: { id: string; name: string; root?: string } | null;
  onOpenUrl: (url: string) => void; onPicked: (ctx: ElementContext) => void; onClose: () => void;
}) {
  const isFile = pane.kind === "file" && Boolean(pane.rel);
  return (
    <div className="term-preview-pane">
      <PreviewSurface
        mode={isFile ? "file" : "web"}
        file={isFile ? { name: pane.title, rel: pane.rel || "", root: pane.rootDir } : undefined}
        url={pane.url}
        autoOpenUrl={isFile ? undefined : pane.url}
        root={previewRoot}
        remoteHost={previewHost}
        defaultUrl={previewHomeUrl || "http://localhost:5173/"}
        active={active}
        onOpenUrl={onOpenUrl}
        onPicked={onPicked}
        onClose={onClose}
      />
    </div>
  );
}

const DARK_ANSI = {
  black: "#3f4451", red: "#e06c75", green: "#98c379", yellow: "#e5c07b",
  blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#dcdfe4",
  brightBlack: "#5c6370", brightRed: "#ff7b86", brightGreen: "#b5e890", brightYellow: "#ffd68a",
  brightBlue: "#7cc4ff", brightMagenta: "#d99cf5", brightCyan: "#66d9e3", brightWhite: "#ffffff",
};

const LIGHT_ANSI = {
  black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#6e4c00",
  blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
  brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#1a7f37", brightYellow: "#7a5c00",
  brightBlue: "#218bff", brightMagenta: "#a475f9", brightCyan: "#3192aa", brightWhite: "#8c959f",
};

/** VSCode 经典主题的终端 ANSI 调色板 */
const THEME_ANSI: Record<string, typeof DARK_ANSI> = {
  vsdark: {
    black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510",
    blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5",
    brightBlack: "#666666", brightRed: "#f14c4c", brightGreen: "#23d18b", brightYellow: "#f5f543",
    brightBlue: "#3b8eea", brightMagenta: "#d670d6", brightCyan: "#29b8db", brightWhite: "#e5e5e5",
  },
  vslight: {
    black: "#000000", red: "#cd3131", green: "#00bc00", yellow: "#949800",
    blue: "#0451a5", magenta: "#bc05bc", cyan: "#0598bc", white: "#555555",
    brightBlack: "#666666", brightRed: "#cd3131", brightGreen: "#14ce14", brightYellow: "#b5ba00",
    brightBlue: "#0451a5", brightMagenta: "#bc05bc", brightCyan: "#0598bc", brightWhite: "#a5a5a5",
  },
  monokai: {
    black: "#272822", red: "#f92672", green: "#a6e22e", yellow: "#f4bf75",
    blue: "#66d9ef", magenta: "#ae81ff", cyan: "#a1efe4", white: "#f8f8f2",
    brightBlack: "#75715e", brightRed: "#f92672", brightGreen: "#a6e22e", brightYellow: "#f4bf75",
    brightBlue: "#66d9ef", brightMagenta: "#ae81ff", brightCyan: "#a1efe4", brightWhite: "#f9f8f5",
  },
  onedark: DARK_ANSI,
  solarized: {
    black: "#073642", red: "#dc322f", green: "#859900", yellow: "#b58900",
    blue: "#268bd2", magenta: "#d33682", cyan: "#2aa198", white: "#eee8d5",
    brightBlack: "#002b36", brightRed: "#cb4b16", brightGreen: "#586e75", brightYellow: "#657b83",
    brightBlue: "#839496", brightMagenta: "#6c71c4", brightCyan: "#93a1a1", brightWhite: "#fdf6e3",
  },
  dracula: {
    black: "#21222c", red: "#ff5555", green: "#50fa7b", yellow: "#f1fa8c",
    blue: "#bd93f9", magenta: "#ff79c6", cyan: "#8be9fd", white: "#f8f8f2",
    brightBlack: "#6272a4", brightRed: "#ff6e6e", brightGreen: "#69ff94", brightYellow: "#ffffa5",
    brightBlue: "#d6acff", brightMagenta: "#ff92df", brightCyan: "#a4ffff", brightWhite: "#ffffff",
  },
};

/** 从当前 CSS 主题读取终端配色；主题切换时由 MutationObserver 重新应用。 */
function readTermTheme() {
  const root = document.documentElement;
  const dark = root.dataset.mode === "dark";
  const styles = getComputedStyle(root);
  const pick = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const bg = pick("--term-bg", dark ? "#1a1b20" : "#fbfbfc");
  const fg = pick("--term-fg", dark ? "#d9dae0" : "#2b2e34");
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: pick("--term-selection", dark ? "#3a3d46" : "#cfe0ff"),
    ...(THEME_ANSI[root.dataset.theme || ""] || (dark ? DARK_ANSI : LIGHT_ANSI)),
  };
}

type TermTabProps = {
  /** 这个窗格属于哪个项目：建 pty 时带上，终端记录才不会被记成「当时激活的项目」 */
  projectId?: string | null;
  pane: PaneState;
  multi: boolean;
  visible: boolean;
  focused: boolean;
  focusToken: number;
  searchOpen: boolean;
  fontSize: number;
  scrollback: number;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
  onNewTab: () => void;
  onClosePane: () => void;
  onSplit: (dir: SplitDir) => void;
  onOpenPreview: () => void;
  onFocusDir: (dir: FocusDir) => void;
  onFocus: () => void;
  onCycleTab: (dir: 1 | -1) => void;
  onGotoTab: (index: number) => void;
  onZoom: (delta: number) => void;
  onTermId: (termId: string) => void;
  onUrl: (url: string) => void;
  onTitle: (title: string) => void;
  onBell: () => void;
  /** 这条 pty 现在谁在用：null = 空着（Agent 可写），"user" = 你接管中 */
  controlBy?: string | null;
  onToggleControl: () => void;
  /** 右键菜单：打开快捷命令 / 重命名标签 / 均分窗格 */
  onQuickCommands: (point: MenuPoint) => void;
  onRename: () => void;
  onEqualize: () => void;
  /** 点终端里的文件路径（path:line） */
  onOpenPath: (target: string) => void;
  /** 对象动作：把这条终端关联到选中任务（探索 run 原样关联；手动终端只改归属） */
  onAttachTodo?: () => void;
  /** 对象动作：接管这条终端，对话面写的每句话都落到同一条 pty */
  onAdoptInChat?: () => void;
  /** 对象动作：选一段 pi 会话接管成对话（会话级：关掉终端也能继续） */
  onAdoptPiChat?: (point: MenuPoint) => void;
  attachDisabled?: boolean;
  attachLabel?: string;
  /** 对象动作：真的结束这条 pty（关标签不会走到这里） */
  onStopTerminal?: () => void;
  /** 对象动作：把这条终端的工作目录交给机器人（长期关系，pty 退出不影响） */
  onHandOffWorkspace?: (botId: string) => void;
  /** 交给谁：默认的在第一行，其余用「交给 <名字>」 */
  handOffBots?: { id: string; name: string }[];
};

function TermTab({ projectId, pane, multi, visible, focused, focusToken, searchOpen, fontSize, scrollback, onOpenSearch, onCloseSearch, onNewTab, onClosePane, onSplit, onOpenPreview, onFocusDir, onFocus, onCycleTab, onGotoTab, onZoom, onTermId, onUrl, onTitle, onBell, controlBy, onToggleControl, onQuickCommands, onRename, onEqualize, onOpenPath, onAttachTodo, attachDisabled, attachLabel, onAdoptInChat, onAdoptPiChat, onStopTerminal, onHandOffWorkspace, handOffBots = [] }: TermTabProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [searchAddon, setSearchAddon] = useState<SearchAddon | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [exited, setExited] = useState(false);
  const [incarnation, setIncarnation] = useState(0);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const onTitleRef = useRef(onTitle);
  const onBellRef = useRef(onBell);
  const onTermIdRef = useRef(onTermId);
  const onUrlRef = useRef(onUrl);
  const onOpenPathRef = useRef(onOpenPath);
  onOpenPathRef.current = onOpenPath;
  onTitleRef.current = onTitle;
  onBellRef.current = onBell;
  onTermIdRef.current = onTermId;
  onUrlRef.current = onUrl;

  useEffect(() => {
    const owner = Symbol("term");
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      fontSize, scrollback, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      cursorBlink: true, convertEol: false,
      allowProposedApi: true,
      rightClickSelectsWord: true,
      scrollOnUserInput: true,
      theme: readTermTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon((event, uri) => {
      event.preventDefault();
      void window.harness.openExternal(uri);
    }));
    /* 文件路径也做成链接：`src/foo.ts:12` 点一下就在文件预览里打开（只认项目内路径） */
    const pathLinks = term.registerLinkProvider({
      provideLinks: (lineNo, callback) => {
        const line = term.buffer.active.getLine(lineNo - 1);
        if (!line) { callback(undefined); return; }
        const text = line.translateToString(true);
        const links: ILink[] = [];
        const re = /(?:^|[\s"'`(（])((?:\.{1,2}\/|~\/|\/)?[\w.@-]+\/[\w.@\/-]+\.[A-Za-z][\w]{0,7})(:\d+)?(:\d+)?/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
          const target = `${m[1]}${m[2] ?? ""}`;
          const x = m.index + m[0].indexOf(m[1]);
          if (x < 0) continue;
          links.push({
            range: { start: { x: x + 1, y: lineNo }, end: { x: x + m[1].length + (m[2] ?? "").length, y: lineNo } },
            text: target,
            hover: () => "在文件预览里打开",
            activate: (event: MouseEvent, uri: string) => {
              event.preventDefault();
              onOpenPathRef.current(uri);
            },
          });
        }
        callback(links.length ? links : undefined);
      },
    });
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    setSearchAddon(search);
    setExited(false);
    setExitCode(null);

    // 先按当前容器算一次尺寸：pty 必须按 xterm 的实际 cols/rows 启动，
    // 否则 shell 按默认 120×32 排版，窄面板里的提示符会被折成两行。
    const fitNow = () => {
      if (host.clientWidth < 20 || host.clientHeight < 20) return;
      try { fit.fit(); } catch { /* ignore */ }
    };
    fitNow();

    // 尺寸自适应：拖分隔条 / 拆分 / 收起侧栏 / 窗口缩放都会触发
    let frame = 0;
    const scheduleFit = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (host.clientWidth < 20 || host.clientHeight < 20) return;
        try { fit.fit(); } catch { /* ignore */ }
      });
    };
    const ro = new ResizeObserver(scheduleFit);
    ro.observe(host);
    scheduleFit();

    let termId = "";
    let disposed = false;
    let ready = false;
    const pending: string[] = [];
    const write = (data: string) => { if (data) term.write(data); };

    const offData = window.harness.onTerminalData(({ id, data }) => {
      if (!termId || id !== termId) return;
      if (ready) write(data);
      else pending.push(data);
    });
    const offExit = window.harness.onTerminalExit(({ id, exitCode: code }) => {
      if (!termId || id !== termId) return;
      setExitCode(typeof code === "number" ? code : null);
      setExited(true);
    });

    const attach = (id: string) => {
      termId = id;
      terminalOwners.set(id, owner);
      onTermIdRef.current(id);
      void window.harness.attachTerminal(id).then((res) => {
        if (disposed) return;
        if (res?.missing) {
          // 应用重启后 pty 已不存在：不装作还能续跑，明说并给出口
          term.write("\r\n\x1b[33m进程已随上次会话结束，输出不再可用；可关闭标签或新建终端。\x1b[0m\r\n");
          setExited(true);
          scheduleFit();
          return;
        }
        write(res?.data || "");
        if (res?.url) onUrlRef.current(res.url);
        ready = true;
        for (const chunk of pending.splice(0)) write(chunk);
        // attach 后再校一次：分辨率与 pty 对齐，让 shell 按当前宽度重绘提示符
        fitNow();
        void window.harness.terminalResize(id, term.cols, term.rows);
        if (res?.exited) {
          setExitCode(typeof res.exitCode === "number" ? res.exitCode : null);
          setExited(true);
        }
        scheduleFit();
      }).catch((err) => {
        if (disposed) return;
        term.write(`\r\n\x1b[31m[无法恢复终端输出] ${String((err as Error)?.message || err)}\x1b[0m\r\n`);
      });
    };

    // 只有首次挂载才复用外部（Agent 启动时）创建的 pty；重启后的 incarnation 要新建
    if (pane.terminalId && incarnation === 0) {
      attach(pane.terminalId);
    } else {
      window.harness.createTerminal(pane.cwd, { cols: term.cols, rows: term.rows, hostId: pane.hostId || undefined, projectId: projectId || undefined }).then(({ id }) => {
        if (disposed) { void window.harness.closeTerminal(id); return; }
        attach(id);
      }).catch((err) => {
        if (disposed) return;
        term.write(`\r\n\x1b[31m[failed to start shell] ${String((err as Error)?.message || err)}\x1b[0m\r\n`);
        setExited(true);
      });
    }

    const sub = term.onData((data) => { if (termId) void window.harness.terminalInput(termId, data); });
    const resizeSub = term.onResize(({ cols, rows }) => { if (termId) void window.harness.terminalResize(termId, cols, rows); });
    const titleSub = term.onTitleChange((title) => {
      const clean = cleanTitle(title);
      if (clean) onTitleRef.current(clean);
    });
    const bellSub = term.onBell(() => onBellRef.current());
    const scrollSub = term.onScroll(() => {
      const buffer = term.buffer.active;
      setScrolledUp(buffer.viewportY < buffer.baseY);
    });

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      sub.dispose();
      pathLinks.dispose();
      resizeSub.dispose();
      titleSub.dispose();
      bellSub.dispose();
      scrollSub.dispose();
      offData();
      offExit();
      if (termId) {
        const closeId = termId;
        window.setTimeout(() => {
          if (terminalOwners.get(closeId) !== owner) return;
          terminalOwners.delete(closeId);
          // 关视图 ≠ 结束进程：detach 让 pty 继续跑，输出攒回主进程 buffer，
          // 之后可从「后台与最近」重新 attach。只有显式「结束进程」才 closeTerminal。
          void window.harness.detachTerminal(closeId);
        }, 0);
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      setSearchAddon(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.id, incarnation]);

  // 主题切换（含跟随系统）时同步 xterm 的 canvas 配色
  useEffect(() => {
    const apply = () => {
      const term = termRef.current;
      if (!term) return;
      term.options.theme = readTermTheme();
      try { term.refresh(0, term.rows - 1); } catch { /* ignore */ }
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
    return () => observer.disconnect();
  }, []);

  /**
   * 切标签 / 切面时只把键盘焦点交回终端。
   *
   * 早先这里还挂了一次 `fit()`（30ms）+ 另一条 40ms 的可见性 fit：`display:none` → 可见
   * 本来是 ResizeObserver 的事（`ro.observe(host)` 会在 0 → N 时触发 `scheduleFit`），
   * 再叠两个定时器等于每次切面 fit 三遍——xterm 的 fit 会重新量 DOM + 重排 + 重绘，
   * 实测切到终端面 p50 ≈123ms（对话框面只有 ≈47ms，差的就是这两次定时器 + 多出来的 fit）。
   * 现在切面只 focus，尺寸变化交给 ResizeObserver。
   */
  useEffect(() => {
    if (!visible || !focused || focusToken === 0) return;
    termRef.current?.focus();
  }, [visible, focused, focusToken]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    const t = setTimeout(() => { try { fitRef.current?.fit(); } catch { /* ignore */ } }, 10);
    return () => clearTimeout(t);
  }, [fontSize]);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.scrollback = scrollback;
  }, [scrollback]);

  const focusTerm = useCallback(() => { termRef.current?.focus(); }, []);

  const copySelection = useCallback(async () => {
    const text = termRef.current?.getSelection() ?? "";
    if (text) await window.harness.clipboardWrite(text);
    focusTerm();
  }, [focusTerm]);

  const paste = useCallback(async () => {
    const text = await window.harness.clipboardRead();
    if (text) termRef.current?.paste(text);
    focusTerm();
  }, [focusTerm]);

  const selectAll = useCallback(() => { termRef.current?.selectAll(); focusTerm(); }, [focusTerm]);
  const clearScreen = useCallback(() => { termRef.current?.clear(); focusTerm(); }, [focusTerm]);
  const scrollToBottom = useCallback(() => { termRef.current?.scrollToBottom(); focusTerm(); }, [focusTerm]);

  const restart = useCallback(() => {
    setExited(false);
    setExitCode(null);
    setIncarnation((n) => n + 1);
  }, []);

  // 终端内快捷键：capture 阶段先于 xterm 的 keydown，避免被 shell 吞掉。
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // 搜索框内保持原生编辑快捷键（xterm 自己的 helper textarea 不算）
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const inSearch = !!el?.closest?.(".term-search");
      if (inSearch || tag === "INPUT" || tag === "SELECT") return;
      if (tag === "TEXTAREA" && !el?.classList.contains("xterm-helper-textarea")) return;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      // 键位表在 src/shortcuts.ts：这里只负责「哪个动作」和「先于 xterm 抢下这个键」
      if (matchShortcut(e, "terminal.splitDown")) { stop(); onSplit("col"); return; }
      if (matchShortcut(e, "terminal.splitRight")) { stop(); onSplit("row"); return; }
      const dirBinding = matchedBinding(e, "terminal.focusPane");
      if (dirBinding) {
        stop();
        const dir = dirBinding.slice(dirBinding.lastIndexOf("arrow"));
        onFocusDir(dir === "arrowleft" ? "left" : dir === "arrowright" ? "right" : dir === "arrowup" ? "up" : "down");
        return;
      }
      if (matchShortcut(e, "terminal.find")) { stop(); onOpenSearch(); return; }
      if (matchShortcut(e, "terminal.newTab")) { stop(); onNewTab(); return; }
      if (matchShortcut(e, "terminal.closePane")) { stop(); onClosePane(); return; }
      // 标签切换：⌃Tab / ⌘⇧[ ] / ⌘⇧1…9
      if (matchShortcut(e, "terminal.cycleTab")) { stop(); onCycleTab(e.shiftKey ? -1 : 1); return; }
      const bracket = matchedBinding(e, "terminal.cycleTabBracket");
      if (bracket) { stop(); onCycleTab(bracket.endsWith("]") ? 1 : -1); return; }
      const tabIndex = matchShortcutDigit(e, "terminal.tabByIndex");
      if (tabIndex) { stop(); onGotoTab(tabIndex - 1); return; }
      // 字号缩放
      if (matchShortcut(e, "terminal.zoomIn")) { stop(); onZoom(1); return; }
      if (matchShortcut(e, "terminal.zoomOut")) { stop(); onZoom(-1); return; }
      if (matchShortcut(e, "terminal.zoomReset")) { stop(); onZoom(0); return; }
      // 清屏 / 全选 / 复制 / 粘贴（⌃A、⌃C 在 shell 里有含义，不抢）
      if (matchShortcut(e, "terminal.clear")) { stop(); clearScreen(); return; }
      if (matchShortcut(e, "terminal.selectAll")) { stop(); selectAll(); return; }
      if (matchShortcut(e, "terminal.copy")) {
        if (termRef.current?.hasSelection()) { stop(); void copySelection(); }
        return; // 无选区时保留 ^C 给 shell
      }
      if (matchShortcut(e, "terminal.paste")) { stop(); void paste(); return; }
      if (matchShortcut(e, "terminal.restart") && exited) { stop(); restart(); return; }
      if (e.key === "Escape" && searchOpen) { stop(); onCloseSearch(); }
    };
    wrap.addEventListener("keydown", onKeyDown, true);
    return () => wrap.removeEventListener("keydown", onKeyDown, true);
  }, [searchOpen, onOpenSearch, onCloseSearch, onNewTab, onClosePane, onSplit, onFocusDir, onCycleTab, onGotoTab, onZoom, clearScreen, selectAll, copySelection, paste, exited, restart]);

  /* 「重置」只把 xterm 的状态清干净（滚动区 / 字符属性），不重启 shell */
  const resetTerminal = () => {
    termRef.current?.reset();
    setScrolledUp(false);
    focusTerm();
  };
  const copyTerminalId = useCallback(() => {
    if (pane.terminalId) void window.harness.clipboardWrite(pane.terminalId);
    focusTerm();
  }, [pane.terminalId, focusTerm]);

  const menuItems: MenuItem[] = exited
    ? [
        { label: "重新启动", hint: keyHint("terminal.restart"), run: restart } as MenuItem,
        { label: "复制", hint: keyHint("terminal.copy"), run: () => void copySelection() },
        { label: "重置终端显示", run: resetTerminal },
        "sep",
        { label: "快捷命令…", run: () => onQuickCommands({ x: menu!.x, y: menu!.y }) },
        ...(onHandOffWorkspace ? handOffBots.map((b, i) => ({
          label: i === 0 ? `交给机器人 · ${b.name}` : `交给 ${b.name}`,
          run: () => onHandOffWorkspace(b.id),
        } as MenuItem)) : []),
        { label: "复制终端 ID", run: copyTerminalId },
        "sep",
        { label: "关闭窗格", hint: keyHint("terminal.closePane"), danger: true, run: onClosePane },
      ]
    : [
        { label: "复制", hint: "⌘C", disabled: !termRef.current?.hasSelection(), run: () => void copySelection() },
        { label: "粘贴", hint: keyHint("terminal.paste") || "⌘V", run: () => void paste() },
        { label: "全选", hint: keyHint("terminal.selectAll"), run: selectAll },
        "sep",
        { label: "快捷命令…", run: () => onQuickCommands({ x: menu!.x, y: menu!.y }) },
        { label: "查找…", hint: keyHint("terminal.find"), run: onOpenSearch },
        { label: "清屏", hint: keyHint("terminal.clear"), run: clearScreen },
        { label: "重置终端显示", run: resetTerminal },
        "sep",
        { label: "向右拆分", hint: keyHint("terminal.splitRight"), run: () => onSplit("row") },
        { label: "向下拆分", hint: keyHint("terminal.splitDown"), run: () => onSplit("col") },
        { label: "均分窗格", disabled: !multi, run: onEqualize },
        { label: "在右侧打开预览", run: onOpenPreview },
        "sep",
        {
          // 接管 = 这条 pty 归你：接管期间 Chat 里的纠偏会被拒绝（不排队），交回后 Agent 要重新看输出
          label: controlBy === "user" ? "交回终端给 Agent" : "接管终端（Agent 暂停写入）",
          run: onToggleControl,
        },
        "sep",
        {
          // 探索 run 原样关联（保留 runId / startedAt / 输出）；手动终端只改归属，不造 run
          label: attachLabel || "关联到当前任务",
          disabled: attachDisabled ?? true,
          run: () => onAttachTodo?.(),
        },
        ...(onAdoptInChat ? [{ label: "在对话里继续（同一条终端）", run: onAdoptInChat } as MenuItem] : []),
        ...(onAdoptPiChat && menu ? [{ label: "接管为对话（续 pi 会话）…", run: () => onAdoptPiChat({ x: menu.x, y: menu.y }) } as MenuItem] : []),
        ...(onHandOffWorkspace ? handOffBots.map((b, i) => ({
          label: i === 0 ? `交给机器人 · ${b.name}` : `交给 ${b.name}`,
          run: () => onHandOffWorkspace(b.id),
        } as MenuItem)) : []),
        ...(onStopTerminal ? [{ label: "结束进程…", danger: true, run: onStopTerminal }] : []),
        "sep",
        { label: "重命名标签", run: onRename },
        { label: "复制终端 ID", run: copyTerminalId },
        "sep",
        { label: "新建终端", hint: "⌘T", run: onNewTab },
        { label: multi ? "关闭窗格（不结束进程）" : "关闭标签（不结束进程）", hint: "⌘W", run: onClosePane },
      ];

  return (
    <div
      className="term-instance"
      ref={wrapRef}
      onMouseDown={() => { if (!focused) onFocus(); }}
      onContextMenu={(e) => {
        e.preventDefault();
        onFocus();
        termRef.current?.focus();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <div className="term-host" ref={hostRef} onClick={() => { onFocus(); focusTerm(); }} />
      {searchOpen && searchAddon && <TermSearch addon={searchAddon} onClose={onCloseSearch} />}
      {!searchOpen && (
        <div className={`term-pane-actions ${multi ? "" : "single"}`}>
          <button title="向右拆分（⌘D）" aria-label="向右拆分" onClick={() => onSplit("row")}><SplitRightIcon size={14} /></button>
          <button title="向下拆分（⇧⌘D）" aria-label="向下拆分" onClick={() => onSplit("col")}><SplitDownIcon size={14} /></button>
        </div>
      )}
      {scrolledUp && !exited && (
        <button className="term-jump-bottom" title="回到最新输出" aria-label="回到最新输出" onClick={scrollToBottom}>
          <ChevronDownIcon size={14} />
        </button>
      )}
      {exited && (
        <div className="term-exited">
          <span>进程已退出{exitCode !== null && exitCode !== 0 ? ` · code ${exitCode}` : ""}</span>
          <div className="row gap8">
            <button className="btn tiny" onClick={restart}>重新启动</button>
            <button className="link" onClick={onClosePane}>关闭窗格</button>
          </div>
        </div>
      )}
      {menu && (
        <TermMenu
          point={menu}
          items={menuItems}
          onClose={() => { setMenu(null); focusTerm(); }}
        />
      )}
    </div>
  );
}

type MenuItem = { label: string; hint?: string; disabled?: boolean; danger?: boolean; run: () => void } | "sep" | { head: string };

function TermMenu({ point, items, onClose }: { point: MenuPoint; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const left = Math.min(point.x, window.innerWidth - 200);
  const top = Math.min(point.y, window.innerHeight - (items.length * 30 + 16));

  return (
    <div ref={ref} className="term-menu" style={{ left, top }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) =>
        item === "sep"
          ? <div key={`sep-${i}`} className="term-menu-sep" />
          : "head" in item
          ? <div key={`head-${i}`} className="term-menu-head">{item.head}</div>
          : (
            <button
              key={item.label}
              className={`term-menu-item ${item.danger ? "danger" : ""}`}
              disabled={item.disabled}
              onClick={() => { item.run(); onClose(); }}
            >
              <span>{item.label}</span>
              {item.hint && <kbd>{item.hint}</kbd>}
            </button>
          ),
      )}
    </div>
  );
}

function TermSearch({ addon, onClose }: { addon: SearchAddon; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState({ resultIndex: -1, resultCount: 0 });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    input?.focus();
    input?.select();
  }, []);

  const options = useCallback((incremental = false) => ({
    caseSensitive, regex, incremental, decorations: SEARCH_DECORATIONS,
  }), [caseSensitive, regex]);

  const clear = useCallback(() => {
    try { addon.clearDecorations(); addon.findNext(""); } catch { /* ignore */ }
  }, [addon]);

  useEffect(() => {
    const sub = addon.onDidChangeResults((r) => setResults(r));
    return () => { sub.dispose(); clear(); };
  }, [addon, clear]);

  useEffect(() => {
    if (!query) { clear(); return; }
    try { addon.findNext(query, options(true)); } catch { /* invalid regex 时停在原地 */ }
  }, [query, caseSensitive, regex, addon, options, clear]);

  const find = useCallback((back: boolean) => {
    if (!query) return;
    try {
      if (back) addon.findPrevious(query, options());
      else addon.findNext(query, options());
    } catch { /* ignore */ }
  }, [addon, query, options]);

  const status = !query
    ? "0/0"
    : results.resultCount === 0
      ? "无结果"
      : results.resultIndex < 0
        ? `${results.resultCount}+`
        : `${results.resultIndex + 1}/${results.resultCount}`;

  return (
    <div className="term-search" onKeyDown={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        value={query}
        placeholder="查找…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          else if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey); }
        }}
      />
      <button className={caseSensitive ? "on" : ""} title="区分大小写" onClick={() => setCaseSensitive((v) => !v)}>Aa</button>
      <button className={regex ? "on" : ""} title="正则表达式" onClick={() => setRegex((v) => !v)}>.*</button>
      <span className="term-search-count">{status}</span>
      <button title="上一个（⇧Enter）" onClick={() => find(true)}><ChevronUpIcon size={14} /></button>
      <button title="下一个（Enter）" onClick={() => find(false)}><ChevronDownIcon size={14} /></button>
      <button title="关闭（Esc）" onClick={() => onClose()}><XIcon size={14} /></button>
    </div>
  );
}
