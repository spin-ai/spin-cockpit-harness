/**
 * 配置助手的隔离预览入口（只给 scripts/preview-assistant.mjs 用，不进正式构建）。
 *
 * 为什么要单独一个入口：助手面板是全局面板，挂在 App 里要拖一整个 mock state；
 * 这里只挂面板本身 + 一个假工作台，能稳定验证「空态 → 问答 → 预览 → 应用 → 撤销」。
 * `window.harness.action` 用内存实现，Web 端不需要 Electron、不碰用户数据。
 */
import { createRoot } from "react-dom/client";
import { AssistantDock } from "./components/AssistantDock";
import "./styles.css";
import "./wiki.css";
import "./design-system.css";

const params = new URLSearchParams(location.search);
const mode = params.get("state") || "ok"; // ok | loading | error | nokey
document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";

type Payload = {
  question?: string;
  patch?: Record<string, unknown>;
};

const pending = new Promise<never>(() => { /* loading 态：永远不返回 */ });

async function action(type: string, payload?: unknown) {
  const body = (payload || {}) as Payload;
  if (type === "assistantStatus") {
    return { ok: true, result: { hasKey: mode !== "nokey", model: "deepseek-v4-flash" } };
  }
  if (type === "assistantAsk") {
    if (mode === "error") throw new Error("Error invoking remote method 'harness:action': Error: 模型调用失败：Ark 429");
    if (mode === "loading") return pending;
    await new Promise((resolve) => setTimeout(resolve, 260));
    const question = String(body.question || "");
    if (/并发/.test(question)) {
      return {
        ok: true,
        result: {
          ok: true,
          answer: "全局并发上限在「设置 → 执行 → 全局并发上限」。现在是 0（不限），改成 2 之后最多同时跑 2 个 run，其余的排队，排队原因会写「等待全局并发」。",
          rows: [
            { key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", from: "0", to: "2", reason: "机器只有 8G 内存，先限两个", danger: false },
          ],
          patch: { maxConcurrentRuns: 2 },
          blocked: [],
          notes: [],
          destructive: false,
        },
      };
    }
    return {
      ok: true,
      result: {
        ok: true,
        answer: "主题在「设置 → 外观 → 主题」，现在是 system（跟随系统）。改成 dark 会立刻换肤，不用重启。",
        rows: [],
        patch: {},
        blocked: [],
        notes: [],
        destructive: false,
      },
    };
  }
  if (type === "assistantApply") {
    (window as unknown as { __applied?: unknown }).__applied = body;
    return { ok: true, result: { ok: true, undoId: "undo-1", keys: Object.keys(body.patch || {}) } };
  }
  if (type === "assistantUndo") {
    (window as unknown as { __undone?: unknown }).__undone = payload;
    return { ok: true, result: { ok: true, keys: ["maxConcurrentRuns"] } };
  }
  return { ok: true, result: {} };
}

(window as unknown as { harness: { action: typeof action } }).harness = { action };

function Preview() {
  return (
    <div className="app assistant-open" style={{ "--assistant-w": "420px" } as React.CSSProperties}>
      <div className="main" style={{ gridTemplateColumns: "1fr" }}>
        <div className="wide">
          <h1 style={{ fontSize: 22, margin: 0 }}>工作台占位</h1>
          <p className="tiny muted">预览里这里代表当前页面（终端 / 设置 / 项目…）。助手是抽屉，不切换页面。</p>
        </div>
      </div>
      <AssistantDock
        open
        width={420}
        onClose={() => { /* 预览里关了就没得看，保持常开 */ }}
        onResize={() => { /* 拖拽在真实应用里验证 */ }}
        screen={{ view: "settings", projectName: "演示项目", projectPath: "/tmp/ws" }}
        context={null}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
