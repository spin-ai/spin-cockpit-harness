/**
 * 工作台外壳的「面板状态」：宽度、收起、最大化、窗口宽度。
 *
 * 单独抽出来的原因：这些状态在 App.tsx 里散在 200 行里（初始化 + 持久化 +
 * reset-layout 事件 + 拖拽限制），改外壳时必须能整块替换而不碰业务逻辑。
 * 这里只管状态与持久化；布局算法在 ./paneLayout.ts。
 */
import { useCallback, useEffect, useState } from "react";
import { useStoredSize } from "../components/Splitter";
import { PANE_IDS, resizePaneWidth, type PaneId } from "./paneLayout";

type ShellStyle = "rail" | "compact" | "topbar";
const COLLAPSED_KEY = "cmh.layout.collapsed.v3";
const MAXIMIZED_KEY = "cmh.layout.maximized";
const RAIL_COLLAPSED_KEY = "cmh.layout.railCollapsed";

function readRailCollapsed(): boolean {
  try { return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1"; } catch { return false; }
}

function readCollapsed(shell: ShellStyle): Record<PaneId, boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(`${COLLAPSED_KEY}.${shell}`) || "{}");
    // 右栏（文件 / 会话 / Git）默认收起：终端吃满剩下的宽度，需要时点窄条或打开文件再展开
    return { todo: !!raw.todo, terminal: !!raw.terminal, files: raw.files !== false };
  } catch {
    return { todo: false, terminal: false, files: true };
  }
}

function readMaximized(): PaneId | null {
  try {
    const raw = localStorage.getItem(MAXIMIZED_KEY);
    return raw && (PANE_IDS as readonly string[]).includes(raw) ? (raw as PaneId) : null;
  } catch { return null; }
}

export function usePaneShell(shellStyle: ShellStyle = "rail") {
  /** 助手抽屉（小龙侧栏）：任何页面都能拉开，不切页面、不打断终端 */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantW, setAssistantW] = useStoredSize("cmh.layout.assistantW", 380, 320, 560);
  // 三套外壳各自保存左栏宽度：Rail 自定义 / ORCA 默认 280 / ZCode 默认 264（参考源码实测值）
  const [todoRail, setTodoRail] = useStoredSize("cmh.layout.todoW.v2", 360, 240, 560);
  const [todoCompact, setTodoCompact] = useStoredSize("cmh.layout.todoW.compact", 280, 220, 500);
  const [todoTopbar, setTodoTopbar] = useStoredSize("cmh.layout.todoW.topbar", 264, 264, 1200);
  const [todoW, setTodoW] = shellStyle === "compact"
    ? [todoCompact, setTodoCompact] as const
    : shellStyle === "topbar"
      ? [todoTopbar, setTodoTopbar] as const
      : [todoRail, setTodoRail] as const;
  const [filesRail, setFilesRail] = useStoredSize("cmh.layout.filesW.rail", 280, 180, 640);
  const [filesCompact, setFilesCompact] = useStoredSize("cmh.layout.filesW.compact", 280, 180, 640);
  const [filesTopbar, setFilesTopbar] = useStoredSize("cmh.layout.filesW.topbar", 280, 180, 640);
  const [filesW, setFilesW] = shellStyle === "compact"
    ? [filesCompact, setFilesCompact] as const
    : shellStyle === "topbar"
      ? [filesTopbar, setFilesTopbar] as const
      : [filesRail, setFilesRail] as const;

  const [railCollapsed, setRailCollapsed] = useState<boolean>(readRailCollapsed);
  useEffect(() => {
    try { localStorage.setItem(RAIL_COLLAPSED_KEY, railCollapsed ? "1" : "0"); } catch { /* ignore */ }
  }, [railCollapsed]);

  const [collapsedByShell, setCollapsedByShell] = useState<Record<ShellStyle, Record<PaneId, boolean>>>(() => ({
    rail: readCollapsed("rail"),
    compact: readCollapsed("compact"),
    topbar: readCollapsed("topbar"),
  }));
  const collapsed = collapsedByShell[shellStyle];
  const setCollapsed = useCallback((updater: Record<PaneId, boolean> | ((current: Record<PaneId, boolean>) => Record<PaneId, boolean>)) => {
    setCollapsedByShell((prev) => {
      const current = prev[shellStyle];
      const next = typeof updater === "function" ? updater(current) : updater;
      try { localStorage.setItem(`${COLLAPSED_KEY}.${shellStyle}`, JSON.stringify(next)); } catch { /* ignore */ }
      return { ...prev, [shellStyle]: next };
    });
  }, [shellStyle]);

  // 面板最大化：把面板铺满工作区（绝对定位），其余面板只隐藏不卸载，pty / 标签都保住
  const [maximized, setMaximized] = useState<PaneId | null>(readMaximized);
  useEffect(() => {
    try { localStorage.setItem(MAXIMIZED_KEY, maximized ?? ""); } catch { /* ignore */ }
  }, [maximized]);

  // 窗口变窄（或整窗放大）时，固定宽度的侧栏要跟着收，否则工作区会横向溢出
  const [viewportW, setViewportW] = useState(() => window.innerWidth);
  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; setViewportW(window.innerWidth); });
    };
    window.addEventListener("resize", onResize);
    return () => { if (raf) cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); };
  }, []);

  useEffect(() => {
    const reset = () => {
      setCollapsed({ todo: false, terminal: false, files: false });
      setMaximized(null);
      setRailCollapsed(false);
    };
    window.addEventListener("harness:reset-layout", reset);
    return () => window.removeEventListener("harness:reset-layout", reset);
  }, [setCollapsed]);

  const toggleMaximize = useCallback((id: PaneId) => {
    setMaximized((current) => (current === id ? null : id));
  }, []);

  const togglePane = useCallback((id: PaneId) => {
    // 收起被最大化的面板时先还原，否则会把整屏收成一条窄带
    setMaximized((current) => (current === id ? null : current));
    setCollapsed((current) => ({ ...current, [id]: !current[id] }));
  }, []);

  // 拖拽时按窗口宽度限制，避免把中间 / 右侧面板挤出可视区；ZCode 左栏最大 50% 窗口。
  const resizeTodo = useCallback((delta: number) => {
    setTodoW((w) => {
      const next = resizePaneWidth("todo", w, delta, { viewportW: window.innerWidth, todoW: w, filesW });
      return shellStyle === "topbar" ? Math.min(next, Math.max(264, Math.floor(window.innerWidth * 0.5))) : next;
    });
  }, [setTodoW, filesW, shellStyle]);

  const resizeFiles = useCallback((delta: number) => {
    setFilesW((w) => resizePaneWidth("files", w, delta, { viewportW: window.innerWidth, todoW, filesW: w }));
  }, [setFilesW, todoW, filesW]);

  return {
    assistantOpen, setAssistantOpen, assistantW, setAssistantW,
    todoW, filesW,
    collapsed, setCollapsed, togglePane,
    railCollapsed, setRailCollapsed,
    maximized, setMaximized, toggleMaximize,
    viewportW,
    resizeTodo, resizeFiles,
  };
}
