/**
 * 工作台三段栏（TODO · 终端 · 文件）的纯布局计算。
 *
 * 为什么要单独一层：App.tsx 里这段原本是十几个内联变量（flexPane / shrink /
 * gridCols / sep1 / sep3 …），既没法单测，也没法换掉外壳而不动 App。
 * 这里只做「输入尺寸 → 输出 CSS Grid 列」，不碰 React、不碰 DOM。
 *
 * 约定（改之前先读）：
 * - 终端是主面：展开时吃 `1fr`，收起才轮到文件和 TODO 吃剩余宽度。
 * - 固定列（TODO / 文件）超出可用宽度时按同一比例收缩，保底 140px。
 * - 收起态固定 34px 窄条；分隔条只在两侧都展开时占位（6px）。
 * - 三栏是常驻列：ZCode 外壳的 side pane 也只是"没有 rail 的第四列"，不做浮层抽屉。
 */
export type PaneId = "todo" | "terminal" | "files";

export const PANE_IDS: readonly PaneId[] = ["todo", "terminal", "files"];

/** 收起态窄条宽度 */
export const COLLAPSED_PANE_W = 34;

/** 固定列收缩后的下限 */
export const PANE_MIN_W = 140;

/** 分隔条宽度（两侧都展开时才占位） */
export const SPLITTER_W = 6;

/** 终端（主面）最小宽度 */
const TERMINAL_MIN_W = 240;

/** 主面优先顺序：终端 → 文件 → TODO，第一个展开的吃剩余宽度 */
const FLEX_ORDER: readonly PaneId[] = ["terminal", "files", "todo"];

export interface PaneLayoutInput {
  /** 窗口宽度 */
  viewportW: number;
  todoW: number;
  filesW: number;
  assistantW: number;
  assistantOpen: boolean;
  collapsed: Record<PaneId, boolean>;
  pluginPanelOpen: boolean;
  /** 网格第一列是否是 rail（ZCode 外壳没有 rail 元素，不能留空列） */
  withRail?: boolean;
  /** 实际 rail 宽度（Rail 64 / ORCA 40 / ZCode 0） */
  railW?: number;
}

export interface PaneLayout {
  /** 吃剩余宽度的那一列（null = 全收起） */
  flexPane: PaneId | null;
  /** 固定列收缩比例（1 = 不收缩），给调试 / 拖拽用 */
  shrink: number;
  todoCol: string;
  terminalCol: string;
  filesCol: string;
  /** TODO 与终端之间的分隔列宽度 */
  sep1: string;
  /** 终端与文件之间的分隔列宽度 */
  sep3: string;
  /** 网格第一列：rail 的列（ZCode 外壳下 --shell-rail 是 0） */
  railCol: string;
  /** 直接喂给 .main 的 grid-template-columns */
  gridCols: string;
}

/**
 * 固定列能用的宽度 = 窗口 - rail - 终端最小宽 - 分隔条 -（助手抽屉）。
 * 助手抽屉开着时可用宽度变窄：固定列要更早开始收缩，否则终端会被挤到最小宽之外。
 */
function usableWidth(input: PaneLayoutInput): number {
  const railW = input.railW ?? (input.withRail === false ? 0 : 64);
  return Math.max(420, input.viewportW - railW - 300 - 18 - (input.assistantOpen ? input.assistantW : 0));
}

export function computePaneLayout(input: PaneLayoutInput): PaneLayout {
  const { collapsed, pluginPanelOpen } = input;
  const flexPane = FLEX_ORDER.find((id) => !collapsed[id]) ?? null;

  // 主面吃 1fr，算进 fixedSum 会把别的列挤小
  const fixedW = (id: PaneId, w: number) => (collapsed[id] || flexPane === id ? 0 : w);
  const fixedSum = fixedW("todo", input.todoW) + fixedW("files", input.filesW);

  const usable = usableWidth(input);
  const shrink = fixedSum > usable ? usable / fixedSum : 1;
  const shrunk = (w: number) => Math.max(PANE_MIN_W, Math.round(w * shrink));

  const paneCol = (id: PaneId, width: number) =>
    collapsed[id] ? `${COLLAPSED_PANE_W}px` : flexPane === id ? `minmax(${PANE_MIN_W}px, 1fr)` : `${width}px`;

  const todoCol = paneCol("todo", shrunk(input.todoW));
  const terminalCol = collapsed.terminal ? `${COLLAPSED_PANE_W}px` : `minmax(${TERMINAL_MIN_W}px, 1fr)`;
  const filesCol = paneCol("files", shrunk(input.filesW));

  const sep1 = !collapsed.todo && !collapsed.terminal ? `${SPLITTER_W}px` : "0px";
  const sep3 = !collapsed.terminal && !collapsed.files ? `${SPLITTER_W}px` : "0px";

  // 没有 rail 的外壳（ZCode）必须整列去掉：留一个 0px 空列会让所有子项左移一格（踩过）
  const withRail = input.withRail !== false;
  const railCol = withRail ? "var(--shell-rail) " : "";

  const gridCols = pluginPanelOpen
    ? `${railCol}${todoCol} ${sep1} ${terminalCol}`
    : `${railCol}${todoCol} ${sep1} ${terminalCol} ${sep3} ${filesCol}`;

  return { flexPane, shrink, todoCol, terminalCol, filesCol, sep1, sep3, railCol, gridCols };
}

/**
 * 拖动分隔条后的新宽度。
 *
 * 只限制上界（别把中间 / 右侧面板挤出可视区）；下界由 useStoredSize 的 min 负责。
 * TODO 往右拖变宽、文件往左拖变宽 —— 方向不同所以符号相反。
 */
export function resizePaneWidth(
  id: "todo" | "files",
  current: number,
  delta: number,
  context: { viewportW: number; todoW: number; filesW: number },
): number {
  const otherW = id === "todo" ? context.filesW : context.todoW;
  const maxW = Math.max(180, context.viewportW - 378 - otherW);
  return id === "todo" ? Math.min(current + delta, maxW) : Math.min(current - delta, maxW);
}
