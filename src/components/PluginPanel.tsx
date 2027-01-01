import { useEffect, useRef, useState } from "react";
import type { ElementContext, PluginView } from "../types";
import { ChevronLeftIcon, RefreshIcon, XIcon } from "./Icons";

const viewKey = (view: PluginView) => `${view.pluginId}:${view.id}`;
const hostTheme = () => {
  const root = document.documentElement;
  if (root.dataset.mode === "dark") return "dark";
  if (root.dataset.mode === "light") return "light";
  return root.dataset.theme === "dark" ? "dark" : "light";
};
const viewUrl = (view: PluginView) => {
  const entry = String(view.entry || "").replace(/^\/+/, "");
  return entry ? `plugin://${encodeURIComponent(view.pluginId)}/${entry}` : "";
};

/**
 * 插件 UI iframe。P0 只做三件事：加载 plugin://、把选中元素回传给 Chat、崩了能重载。
 * 插件是独立 origin；靠 postMessage 跟宿主说话。allow-same-origin 只用于
 * 需要 WebAssembly / Blob URL 的第三方面板（GridCraft）；不把宿主 API 暴露给插件。
 */
export function PluginPanel({ view, onContext, onClear, onOpenView, openRequest, full = false }: {
  view: PluginView;
  onContext: (ctx: ElementContext) => void;
  onClear?: (scope?: { pluginId?: string; viewId?: string }) => void;
  onOpenView?: (viewId: string, pluginId?: string, route?: string) => void;
  openRequest?: { id?: string; pluginId?: string; payload?: unknown; n?: number } | null;
  full?: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [nonce, setNonce] = useState(0);
  const [failed, setFailed] = useState(false);
  const src = viewUrl(view);
  const openRef = useRef(openRequest);
  openRef.current = openRequest;

  useEffect(() => {
    setFailed(false);
  }, [view.pluginId, view.id, nonce]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const data = event.data as { source?: string; type?: string; payload?: Record<string, unknown> } | null;
      if (!data || data.source !== "cockpit-plugin") return;
      if (data.type === "ui.context.clear") {
        onClear?.({ pluginId: view.pluginId, viewId: view.id });
        return;
      }
      if (data.type === "panel.ready") {
        try {
          const theme = hostTheme();
          frameRef.current?.contentWindow?.postMessage({ type: "cockpit:theme", theme }, "*");
          const req = openRef.current;
          if (req && req.payload !== undefined) {
            frameRef.current?.contentWindow?.postMessage({ source: "cockpit-host", type: "cockpit:open", id: req.id, payload: req.payload }, "*");
          }
        } catch { /* iframe 未 ready */ }
        return;
      }
      if (data.type === "ui.openView") {
        const viewId = String((data as { viewId?: string }).viewId || "");
        if (viewId) onOpenView?.(viewId, view.pluginId, view.route);
        return;
      }
      if (data.type === "plugin.invoke") {
        const reqId = String((data as { id?: string }).id || "");
        const method = String((data as { method?: string }).method || "");
        const params = ((data as { params?: Record<string, unknown> }).params || {}) as Record<string, unknown>;
        void (async () => {
          try {
            const res = await window.harness.action("pluginInvoke", { pluginId: view.pluginId, method, args: params });
            const envelope = res && typeof res === "object" && "result" in res ? res as { result?: unknown } : null;
            const result = envelope ? envelope.result : res;
            frameRef.current?.contentWindow?.postMessage({ source: "cockpit-host", type: "plugin.result", id: reqId, ok: true, result }, "*");
          } catch (err) {
            frameRef.current?.contentWindow?.postMessage({ source: "cockpit-host", type: "plugin.result", id: reqId, ok: false, error: String((err as Error)?.message || err) }, "*");
          }
        })();
        return;
      }
      if (data.type !== "ui.context.set") return;
      const payload = data.payload || {};
      const file = String(payload.file || "");
      onContext({
        kind: "plugin-element",
        pluginId: view.pluginId,
        viewId: view.id,
        label: String(payload.label || "元素"),
        payload: (payload.payload as Record<string, unknown>) || { file },
        url: src,
        selector: `${view.title} · ${String(payload.label || "元素")}`,
        tag: "plugin",
        text: String(payload.text || ""),
        outerHTML: "",
        component: view.title,
        source: file ? { file } : null,
        box: payload.box as ElementContext["box"],
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onClear, onContext, onOpenView, src, view.title]);

  const sendTheme = () => {
    try {
      const theme = hostTheme();
      frameRef.current?.contentWindow?.postMessage({ type: "cockpit:theme", theme }, "*");
    } catch { /* iframe 还没 ready */ }
  };
  const sendOpen = () => {
    try {
      const req = openRef.current;
      if (!req || req.payload === undefined) return;
      frameRef.current?.contentWindow?.postMessage({ source: "cockpit-host", type: "cockpit:open", id: req.id, payload: req.payload }, "*");
    } catch { /* iframe 还没 ready */ }
  };

  useEffect(() => {
    if (!openRequest || openRequest.payload === undefined) return;
    sendOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.n, openRequest?.id]);

  useEffect(() => {
    const root = document.documentElement;
    const obs = new MutationObserver(() => sendTheme());
    obs.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!src) {
    return <div className="plugin-frame-empty">插件没有声明 <span className="mono">entry</span>，无法加载 UI。</div>;
  }

  return (
    <div className={`plugin-frame${full ? " is-full" : ""}`}>
      {failed ? (
        <div className="plugin-frame-empty">
          <b>插件面板加载失败</b>
          <span>插件 UI 没有起来；Chat 和工作台不受影响。</span>
          <button className="btn tiny" onClick={() => { setFailed(false); setNonce((n) => n + 1); }}>
            <RefreshIcon size={13} />重载面板
          </button>
        </div>
      ) : (
        <iframe
          key={`${viewKey(view)}-${nonce}`}
          ref={frameRef}
          title={view.title}
          src={src}
          sandbox="allow-scripts allow-forms allow-downloads allow-same-origin"
          onLoad={() => { sendTheme(); sendOpen(); }}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

/** 整页插件：Jupyter / Typst / CAD 这类重工具，不挤右栏。 */
export function PluginPage({ view, onContext, onBack }: {
  view: PluginView;
  onContext: (ctx: ElementContext) => void;
  onBack: () => void;
}) {
  return (
    <div className="plugin-page" role="dialog" aria-label={view.title}>
      <div className="plugin-page-head">
        <button className="btn ghost tiny" onClick={onBack} title="关闭整页插件" aria-label="关闭整页插件">
          <ChevronLeftIcon size={14} />返回工作台
        </button>
        <b>{view.title}</b>
        <span className="chip">插件 · 整页</span>
        <span className="spacer" />
        <button className="icon-btn" onClick={onBack} title="关闭" aria-label="关闭"><XIcon size={13} /></button>
      </div>
      <div className="plugin-page-body">
        <PluginPanel view={view} onContext={onContext} full />
      </div>
    </div>
  );
}
