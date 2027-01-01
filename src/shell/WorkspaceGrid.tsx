/**
 * 工作台的三段网格（左栏 · 终端主面 · 文件栏）。
 *
 * 为什么单独一个文件：这段原本长在 App.tsx 的 render 里，把「外壳」和「业务」
 * 搅在一起——想换掉外壳（ZCode 那种可拖拽多面板）就得动 App 的整棵 render 树。
 * 现在这里只关心**怎么摆**：网格顺序、分隔条、收起窄条、ZCode 的浮层抽屉。
 * 面板内容（任务列表 / 会话列表 / 终端 / 文件）由 App 以 slot 传进来，不在这里取 state。
 *
 * 结构约束（改之前先读）：
 * - 外层 `.workspace-view` 用 display:contents，所以它自己不占网格格位；
 *   slot 必须是直接的网格子项，多包一层 div 就会错位。
 * - 只切显隐、不卸载：切到项目 / 设置再回来时，终端 pty、标签、滚动位置都不能丢（由 App 控制 visible）。
 * - 右栏是**常驻列**（ZCode 外壳也一样，只是 rail 列宽为 0），不做浮层抽屉：
 *   贴边的 hairline 比浮起来的卡片更接近参考产品，也省掉一套 z-index / 定位分支。
 */
import type { ReactNode } from "react";
import { Splitter } from "../components/Splitter";
import { CollapsedPane } from "../components/CollapsedPane";
import { FilesIcon, ListIcon, TerminalIcon } from "../components/Icons";
import type { PaneId } from "./paneLayout";

export interface WorkspaceGridProps {
  /** 终端模式才显示；false 时仍然挂载，只是 display:none */
  visible: boolean;
  /** ZCode 外壳：左栏是壳级持久侧栏，所有视图都保留；主面/右栏只在工作台显示 */
  leftAlwaysVisible?: boolean;
  /** 左栏内容（任务列表 / ZCode 的会话列表） */
  left: ReactNode;
  /** 主面：终端面板 */
  main: ReactNode;
  /** 插件工作台浮层（主面之上、不占网格格位） */
  overlay?: ReactNode;
  /** 右栏：文件 / 会话 / Git */
  files: ReactNode;
  collapsed: Record<PaneId, boolean>;
  togglePane: (id: PaneId) => void;
  maximized: PaneId | null;
  resizeTodo: (delta: number) => void;
  resizeFiles: (delta: number) => void;
  /** 分隔列宽度（"6px" / "0px"），来自 computePaneLayout */
  sep1: string;
  sep3: string;
  pluginPanelOpen: boolean;
}

export function WorkspaceGrid({
  visible, leftAlwaysVisible = false, left, main, overlay, files,
  collapsed, togglePane, maximized,
  resizeTodo, resizeFiles,
  sep1, sep3, pluginPanelOpen,
}: WorkspaceGridProps) {
  if (leftAlwaysVisible) {
    return (
      <>
        <div className={`left-stack${collapsed.todo ? " todo-collapsed" : ""}`}>
          {collapsed.todo
            ? <CollapsedPane label="侧栏" title="侧栏" icon={<ListIcon size={16} />} onExpand={() => togglePane("todo")} />
            : left}
        </div>
        {visible && (
          <>
            {sep1 === "6px" ? <Splitter onDelta={resizeTodo} /> : <div className="splitter-off" />}
            <div className={`terminal-slot is-stacked${maximized === "terminal" ? " pane-max-target" : ""}`}>
              <div className="terminal-slot-main" style={{ display: collapsed.terminal ? "none" : "flex" }}>
                {main}
              </div>
              {overlay}
              {collapsed.terminal && (
                <CollapsedPane label="工作" title="工作台" icon={<TerminalIcon size={16} />} onExpand={() => togglePane("terminal")} />
              )}
            </div>
            {!pluginPanelOpen && (
              <>
                {sep3 === "6px" ? <Splitter onDelta={resizeFiles} /> : <div className="splitter-off" />}
                {collapsed.files
                  ? <CollapsedPane label="文件" title="文件" icon={<FilesIcon size={16} />} onExpand={() => togglePane("files")} />
                  : files}
              </>
            )}
          </>
        )}
      </>
    );
  }
  return (
    <div className="workspace-view" style={{ display: visible ? "contents" : "none" }}>
      <>
        <div className={`left-stack${collapsed.todo ? " todo-collapsed" : ""}`}>
          {collapsed.todo
            ? <CollapsedPane label="侧栏" title="侧栏" icon={<ListIcon size={16} />} onExpand={() => togglePane("todo")} />
            : left}
        </div>
        {sep1 === "6px" ? <Splitter onDelta={resizeTodo} /> : <div className="splitter-off" />}
        <div className={`terminal-slot is-stacked${maximized === "terminal" ? " pane-max-target" : ""}`}>
          <div className="terminal-slot-main" style={{ display: collapsed.terminal ? "none" : "flex" }}>
            {main}
          </div>
          {overlay}
          {collapsed.terminal && (
            <CollapsedPane label="工作" title="工作台" icon={<TerminalIcon size={16} />} onExpand={() => togglePane("terminal")} />
          )}
        </div>
        {!pluginPanelOpen && (
          <>
            {sep3 === "6px" ? <Splitter onDelta={resizeFiles} /> : <div className="splitter-off" />}
            {collapsed.files
              ? <CollapsedPane label="文件" title="文件" icon={<FilesIcon size={16} />} onExpand={() => togglePane("files")} />
              : files}
          </>
        )}
      </>
    </div>
  );
}
