import { Suspense, lazy, useRef, useState, type ReactNode } from "react";
import type { ElementContext, PluginView } from "../types";
import { PluginPanel } from "./PluginPanel";
import { isNativePanelView } from "./pluginViews";

/** chartkit（3 万行图表代码）只有打开图表面板才需要：拆出去，不压首屏 */
const Analytics = lazy(() => import("./Analytics").then((m) => ({ default: m.Analytics })));
const Stdf = lazy(() => import("./Stdf").then((m) => ({ default: m.Stdf })));
import { PlusIcon, XIcon } from "./Icons";

const keyOf = (view: PluginView) => `${view.pluginId}:${view.id}`;

/** P1：Chat 常驻左栏 + 插件 panel 右栏；可拖宽、多 tab、关闭/崩溃互不影响。 */
export function PluginWorkbench({ chat, panels, activeKey, onActivate, onClose, onOpenMarket, onContext, onClear, onOpenView, act, context, openRequest }: {
  chat: ReactNode;
  panels: PluginView[];
  activeKey: string;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onOpenMarket: () => void;
  onContext: (ctx: ElementContext) => void;
  onClear: () => void;
  onOpenView: (viewId: string) => void;
  act: (type: string, payload?: unknown) => Promise<any>;
  /** 当前挂在 composer 上的上下文（图表选中项）；面板据此高亮，清掉时同步取消选中 */
  context?: ElementContext | null;
  /** 助手 / TUI 发来的「在面板里打开某文件」一次性请求 */
  openRequest?: { id: string; pluginId?: string; payload?: unknown; n: number } | null;
}) {
  const [chatW, setChatW] = useState(420);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const active = panels.find((view) => keyOf(view) === activeKey) || panels[0];

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { startX: event.clientX, startW: chatW };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setChatW(Math.max(320, Math.min(560, drag.startW + (event.clientX - drag.startX))));
  };
  const stop = () => { dragRef.current = null; };

  return (
    <div className="plugin-workbench">
      <div className="plugin-workbench-chat" style={{ width: chatW }}>{chat}</div>
      <div
        className="plugin-workbench-split"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整对话宽度"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
      />
      <div className="plugin-workbench-panel">
        <div className="plugin-workbench-tabs" role="tablist" aria-label="插件面板">
          {panels.map((view) => {
            const key = keyOf(view);
            return (
              <div key={key} className={`plugin-workbench-tab${key === activeKey ? " on" : ""}`}>
                <button className="plugin-workbench-tab-btn" role="tab" aria-selected={key === activeKey} onClick={() => onActivate(key)} title={`${view.title} · ${view.pluginId}`}>
                  <span className="dot green" />
                  <span className="ellipsis">{view.title}</span>
                </button>
                <button className="icon-btn plugin-workbench-tab-x" onClick={() => onClose(key)} title={`关闭 ${view.title}`} aria-label={`关闭 ${view.title}`}>
                  <XIcon size={11} />
                </button>
              </div>
            );
          })}
          <button className="icon-btn" onClick={onOpenMarket} title="从插件市场打开" aria-label="从插件市场打开"><PlusIcon size={14} /></button>
          <span className="spacer" />
        </div>
        <div className="plugin-workbench-body">
          {active ? (
            isNativePanelView(active) ? (
              <div className="plugin-workbench-native">
                <Suspense fallback={<div className="plugin-frame-empty">正在加载插件面板…</div>}>
                  {active.id === "stdf"
                    ? <Stdf act={act} onContext={onContext} context={context} openRequest={openRequest && openRequest.id === active.id ? openRequest : null} />
                    : <Analytics act={act} onContext={onContext} context={context} openRequest={openRequest && openRequest.id === active.id ? openRequest : null} />}
                </Suspense>
              </div>
            ) : (
              <PluginPanel view={active} onContext={onContext} onClear={onClear} onOpenView={onOpenView} openRequest={openRequest && openRequest.id === active.id && (!openRequest.pluginId || openRequest.pluginId === active.pluginId) ? openRequest : null} />
            )
          ) : <div className="plugin-frame-empty">没有打开的面板。</div>}
        </div>
      </div>
    </div>
  );
}
