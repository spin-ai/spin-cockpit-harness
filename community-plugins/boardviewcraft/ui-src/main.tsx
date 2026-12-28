import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BoardViewCraft } from "./BoardViewCraft";
import "./style.css";

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: number }>();
let nextId = 1;

function invokePlugin(method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = `ui${nextId++}`;
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error("插件请求超时"));
    }, 120000);
    pending.set(id, {
      resolve: (value) => { window.clearTimeout(timer); resolve(value); },
      reject: (err) => { window.clearTimeout(timer); reject(err); },
    });
    window.parent.postMessage({ source: "cockpit-plugin", type: "plugin.invoke", id, method, params: args || {} }, "*");
  });
}

const act = async (type: string, payload?: unknown): Promise<any> => {
  if (type === "pluginInvoke") {
    const p = (payload || {}) as { method?: string; args?: Record<string, unknown> };
    return invokePlugin(String(p.method || ""), p.args || {});
  }
  throw new Error(`不支持的动作：${type}`);
};

(window as any).harness = { action: act, getPathForFile: () => "" };

type OpenReq = { id?: string; payload?: unknown; n?: number };

function App() {
  const [openReq, setOpenReq] = useState<OpenReq | null>(null);
  useEffect(() => {
    const initialTheme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = initialTheme;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as any;
      if (!data || typeof data !== "object") return;
      if (data.type === "plugin.result") {
        const p = pending.get(String(data.id || ""));
        if (!p) return;
        pending.delete(String(data.id || ""));
        if (data.ok) {
          let value = data.result;
          if (value && typeof value === "object" && "ok" in value && "result" in value) value = (value as any).result;
          p.resolve(value);
        } else p.reject(new Error(String(data.error || "插件调用失败")));
        return;
      }
      if (data.type === "cockpit:theme") {
        document.documentElement.dataset.theme = data.theme === "dark" ? "dark" : "light";
        return;
      }
      if (data.type === "cockpit:open") {
        setOpenReq({ id: String(data.id || "open"), payload: data.payload, n: Date.now() });
      }
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ source: "cockpit-plugin", type: "panel.ready" }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const onContext = (ctx: any) => {
    const payload = ctx?.payload && typeof ctx.payload === "object" ? ctx.payload : {};
    const file = ctx?.source?.file || payload.file || "";
    window.parent.postMessage({
      source: "cockpit-plugin",
      type: "ui.context.set",
      payload: { label: ctx?.label || "元素", text: ctx?.text || "", payload, file, box: ctx?.box },
    }, "*");
  };

  return <BoardViewCraft act={act} onContext={onContext} openRequest={openReq} />;
}

createRoot(document.getElementById("root")!).render(<App />);
