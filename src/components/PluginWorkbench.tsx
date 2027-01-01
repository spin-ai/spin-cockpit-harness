import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import type { ElementContext, PluginView } from "../types";
import { PluginPanel } from "./PluginPanel";
import { isNativePanelView } from "./pluginViews";

/** chartkit（3 万行图表代码）只有打开图表面板才需要：拆出去，不压首屏 */
const Analytics = lazy(() => import("./Analytics").then((m) => ({ default: m.Analytics })));
const Stdf = lazy(() => import("./Stdf").then((m) => ({ default: m.Stdf })));
import { PanelExpandIcon, PanelRestoreIcon, PlusIcon, XIcon } from "./Icons";

const keyOf = (view: PluginView) => `${view.pluginId}:${view.id}`;

/** P1：Chat 常驻左栏 + 插件 panel 右栏；可拖宽、多 tab、关闭/崩溃互不影响。 */
export function PluginWorkbench({ chat, panels, activeKey, onActivate, onClose, onOpenMarket, onContext, onClear, onOpenView, act, contexts = [], openRequest }: {
  chat: ReactNode;
  panels: PluginView[];
  activeKey: string;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onOpenMarket: () => void;
  onContext: (ctx: ElementContext) => void;
  onClear: (scope?: { pluginId?: string; viewId?: string }) => void;
  onOpenView: (viewId: string, pluginId?: string, route?: string) => void;
  act: (type: string, payload?: unknown) => Promise<any>;
  /** 当前会话挂在 composer 上的上下文：每个面板只取自己那条来高亮，互不串台 */
  contexts?: ElementContext[];
  /** 助手 / TUI 发来的「在面板里打开某文件」一次性请求 */
  openRequest?: { id: string; pluginId?: string; payload?: unknown; n: number } | null;
}) {
  const [chatW, setChatW] = useState(420);
  const [panelFull, setPanelFull] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const active = panels.find((view) => keyOf(view) === activeKey) || panels[0];
  const activeContext = active
    ? contexts.find((ctx) => ctx.kind === "plugin-element" && ctx.pluginId === active.pluginId && (!ctx.viewId || ctx.viewId === active.id)) || null
    : null;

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

  useEffect(() => {
    if (!panelFull) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setPanelFull(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelFull]);

  return (
    <div className={`plugin-workbench${panelFull ? " is-panel-full" : ""}`}>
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
          <button
            className={`icon-btn${panelFull ? " on" : ""}`}
            onClick={() => setPanelFull((v) => !v)}
            disabled={!active}
            title={panelFull ? "退出全屏（Esc）" : "全屏"}
            aria-label={panelFull ? "退出插件面板全屏" : "插件面板全屏"}
            aria-pressed={panelFull}
          >
            {panelFull ? <PanelRestoreIcon size={14} /> : <PanelExpandIcon size={14} />}
          </button>
        </div>
        <div className="plugin-workbench-body">
          {active ? (
            isNativePanelView(active) ? (
              <div className="plugin-workbench-native">
                <Suspense fallback={<div className="plugin-frame-empty">正在加载插件面板…</div>}>
                  {active.id === "stdf"
                    ? <Stdf act={act} onContext={onContext} context={activeContext} openRequest={openRequest && openRequest.id === active.id && (!openRequest.pluginId || openRequest.pluginId === active.pluginId) ? openRequest : null} />
                    : <Analytics act={act} onContext={onContext} context={activeContext} openRequest={openRequest && openRequest.id === active.id && (!openRequest.pluginId || openRequest.pluginId === active.pluginId) ? openRequest : null} />}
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
