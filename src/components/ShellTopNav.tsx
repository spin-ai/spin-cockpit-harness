import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PanelCollapseIcon,
} from "./Icons";

/**
 * ZCode 外壳的顶部浮层（只覆盖左栏宽度，不占一整行）。
 *
 * 对齐 third-part/ZCode 的 DesktopTopOverlay：侧栏顶部留 48px 空带，浮层里只有
 * 侧栏开合＋任务级前进/后退。全局搜索走命令面板（⌘K）和侧栏搜索，当前页标题
 * 交给各页自己的 PageHeader —— 顶栏不再重复标题，也不再多一条空横栏。
 * 侧栏收起后浮层不挂载（收起窄条本身就是展开入口）。
 */
export function ShellTopNav({
  onToggleSidebar,
  canGoBack = false,
  canGoForward = false,
  onBack,
  onForward,
}: {
  onToggleSidebar?: () => void;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
}) {
  return (
    <header className="shell-topnav" aria-label="顶部工具栏">
      <div className="shell-topnav-brand" title="Cockpit Harness" aria-label="Cockpit Harness">
        <img src="./icon.png" alt="" />
        <b>Cockpit Harness</b>
      </div>
      <span className="shell-topnav-spacer" />
      {onToggleSidebar && (
        <button
          type="button"
          className="icon-btn"
          title="收起侧栏"
          aria-label="收起侧栏"
          aria-expanded={true}
          onClick={onToggleSidebar}
        >
          <PanelCollapseIcon size={15} />
        </button>
      )}
      <button
        type="button"
        className="icon-btn"
        title="后退"
        aria-label="后退"
        disabled={!canGoBack}
        onClick={onBack}
      >
        <ChevronLeftIcon size={15} />
      </button>
      <button
        type="button"
        className="icon-btn"
        title="前进"
        aria-label="前进"
        disabled={!canGoForward}
        onClick={onForward}
      >
        <ChevronRightIcon size={15} />
      </button>
    </header>
  );
}
