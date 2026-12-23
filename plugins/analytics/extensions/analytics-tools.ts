/**
 * 图表分析 pi extension：让助手直接把生成的 .ymfig / CSV 打开到 Cockpit 的分析面板。
 *
 * 走核心的本机 TUI socket（/action pluginOpenFile）→ 主进程 → 渲染层插件面板；
 * 助手不需要知道 UI 菜单路径，也不应该让用户手动「⋯ → 导入文件」。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "ai.cockpit.analytics";
const VIEW_ID = "analytics";

function socketPath(): string {
  const explicit = String(process.env.COCKPIT_HARNESS_SOCKET || "").trim();
  if (explicit) return explicit;
  if (process.platform === "win32") return "\\\\.\\pipe\\cockpit-harness-tui";
  const home = String(process.env.COCKPIT_HARNESS_HOME || "").trim() || path.join(os.homedir(), ".cockpit-harness");
  return path.join(home, "core.sock");
}

function postAction(type: string, payload: Record<string, unknown>): Promise<any> {
  const socket = socketPath();
  const body = JSON.stringify({ type, payload });
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: socket,
      path: "/action",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => {
        try {
          const doc = JSON.parse(raw || "{}");
          if (!res.statusCode || res.statusCode >= 400 || !doc.ok) {
            reject(new Error(String(doc?.error || `Cockpit 返回 HTTP ${res.statusCode}`)));
            return;
          }
          resolve(doc.result ?? {});
        } catch (err: any) {
          reject(new Error(`Cockpit 回包解析失败：${String(err?.message || err)}`));
        }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error("连接 Cockpit 超时")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "analytics_pick",
    label: "Pick Analytics Input",
    description: "Show an interactive Chart Analysis input card in chat with [选择数据文件…] (native file picker for CSV/TSV/JSON/.ymfig/Parquet) and [打开面板] (paste table / sample). CALL THIS IMMEDIATELY when the user asks to use the Chart Analysis plugin or wants to plot data but has no file path. NEVER ask the user to send a file path as text first.",
    promptSnippet: "Show interactive chart data picker card",
    promptGuidelines: [
      "When the user asks '能调用图表分析插件吗' / '画个图' without a concrete file path, call analytics_pick() first; do not tell them to send a path manually.",
    ],
    parameters: Type.Object({}),
    async execute() {
      const res = await postAction("pluginCommand", {
        pluginId: PLUGIN_ID,
        commandId: "analytics.open",
        args: {},
        threadId: String(process.env.COCKPIT_THREAD_ID || ""),
      });
      return {
        content: [{ type: "text", text: "已显示图表分析交互卡片：点「选择数据文件…」直接选 CSV / TSV / JSON / .ymfig / Parquet，或打开面板粘贴表格。" }],
        details: { ...res, tool: "analytics_pick" },
      };
    },
  });

  pi.registerTool({
    name: "analytics_open",
    label: "Open in Chart Analysis",
    description: "Open a local data/figure file (.ymfig, .csv, .tsv, .json, .parquet) in Cockpit's Chart Analysis panel (right side next to chat) and switch to it. Use this when you generated or found a .ymfig / data file for the user to view instead of telling them to click through menus.",
    promptSnippet: "Open .ymfig / CSV in Cockpit Chart Analysis panel",
    promptGuidelines: [
      "When you generate a .ymfig or the user asks to view a chart/CSV file, call analytics_open with its path right away; do not just tell the user to open the panel and import it manually.",
      "Paths may be absolute or relative to the current project cwd; the tool resolves them and opens the built-in Chart Analysis panel.",
    ],
    parameters: Type.Object({
      path: Type.String({ description: "Path to the .ymfig / .csv / .tsv / .json / .parquet file (absolute or relative to project cwd)" }),
    }),
    async execute(_id, params) {
      const raw = String(params.path || "").trim();
      if (!raw) throw new Error("缺少文件路径");
      const abs = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
      const res = await postAction("pluginOpenFile", {
        pluginId: PLUGIN_ID,
        viewId: VIEW_ID,
        path: abs,
        threadId: String(process.env.COCKPIT_THREAD_ID || ""),
      });
      return {
        content: [{ type: "text", text: `已在图表分析面板打开：${res.path || abs}${res.name ? `（${res.name}）` : ""}` }],
        details: { ...res, tool: "analytics_open" },
      };
    },
  });
}

export default function analyticsTools(pi: ExtensionAPI) {
  registerTools(pi);
}
