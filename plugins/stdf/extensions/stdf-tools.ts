/**
 * STDF 分析 pi extension：让助手直接打开 STDF 面板 / 解析文件 / 加载示例 / 取最近结果，
 * 不再让用户手敲 /stdf.*，也不需要读 main.mjs 去手动调插件 API。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "ai.cockpit.stdf";

function socketPath(): string {
  const explicit = String(process.env.COCKPIT_HARNESS_SOCKET || "").trim();
  if (explicit) return explicit;
  if (process.platform === "win32") return "\\\\.\\pipe\\cockpit-harness-tui";
  const home = String(process.env.COCKPIT_HARNESS_HOME || "").trim() || path.join(os.homedir(), ".cockpit-harness");
  return path.join(home, "core.sock");
}

function postAction(type: string, payload: Record<string, unknown>): Promise<any> {
  const body = JSON.stringify({ type, payload });
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: socketPath(),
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
    req.setTimeout(120000, () => req.destroy(new Error("连接 Cockpit 超时")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

async function runStdfCommand(commandId: string, args: Record<string, unknown> = {}) {
  return postAction("pluginCommand", {
    pluginId: PLUGIN_ID,
    commandId,
    args,
    threadId: String(process.env.COCKPIT_THREAD_ID || ""),
  });
}

function summaryText(res: any): string {
  const out = res?.chatOutcome || res || {};
  return String(out?.toast || out?.card?.summary || out?.summary || "STDF 命令已执行");
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "stdf_pick",
    label: "Pick STDF Input",
    description: "Show an interactive STDF input card in chat with buttons: [选择 .stdf 文件…] (native file picker), [粘贴路径], [加载示例]. CALL THIS IMMEDIATELY (no arguments) whenever the user mentions STDF, asks whether the STDF plugin can be used, or wants to use STDF but has not provided a file path. NEVER reply by asking the user to send/paste a path as text first — let them pick a file from the card.",
    promptSnippet: "Show interactive STDF file picker card",
    promptGuidelines: [
      "When the user asks '能调用 stdf 插件吗' / '想用 STDF' or mentions STDF without a concrete file path, call stdf_pick() immediately; then reply briefly that they can choose a file / paste screenshot or path / load demo from the card.",
      "Never answer STDF capability/usage questions with '请把 .stdf 文件路径发我' or a tool-name list; the card is the primary interaction.",
    ],
    parameters: Type.Object({}),
    async execute() {
      const res = await runStdfCommand("stdf.open", {});
      return {
        content: [{ type: "text", text: "已显示 STDF 交互卡片：点「选择 .stdf 文件…」直接选本地文件，点「粘贴路径」用剪贴板路径，或点「加载示例」看内置样例 LOT-A7K24。" }],
        details: { ...res, tool: "stdf_pick" },
      };
    },
  });

  pi.registerTool({
    name: "stdf_open",
    label: "Open STDF Analysis",
    description: "Open Cockpit's STDF analysis panel. With a path, parse and open that local .stdf/.std V4 file in the panel and insert a result card into chat; without a path, show the interactive input picker card. Use stdf_pick for capability/usage questions without a path.",
    promptSnippet: "Open STDF panel / analyze a .stdf file",
    promptGuidelines: [
      "When the user provides a .stdf/.std path, call stdf_open with that path to parse and open it.",
      "Do not read plugins/stdf/main.mjs or tell the user to type slash commands when stdf_pick / stdf_open / stdf_demo / stdf_last can do it.",
    ],
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "Local .stdf / .std file path (absolute or relative to project cwd). Omit to show interactive guide card." })),
    }),
    async execute(_id, params) {
      const raw = String(params.path || "").trim();
      const abs = raw ? (path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)) : "";
      const res = await runStdfCommand("stdf.open", abs ? { path: abs } : {});
      return {
        content: [{ type: "text", text: abs ? `已在 STDF 面板解析并打开：${abs}` : "已显示 STDF 交互卡片：点「选择 .stdf 文件…」选择本地文件，或「粘贴路径 / 加载示例」。" }],
        details: { ...res, tool: "stdf_open" },
      };
    },
  });

  pi.registerTool({
    name: "stdf_demo",
    label: "STDF Demo",
    description: "Load Cockpit STDF plugin's built-in synthetic sample LOT-A7K24 (LOT-A7K24_CP1.stdf), open the STDF panel, and insert a result summary card into chat.",
    promptSnippet: "Load built-in STDF sample LOT-A7K24",
    parameters: Type.Object({}),
    async execute() {
      const res = await runStdfCommand("stdf.demo");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "stdf_demo" } };
    },
  });

  pi.registerTool({
    name: "stdf_last",
    label: "STDF Last Result",
    description: "Open the STDF panel with the most recent analysis loaded (ready to inspect/edit) and insert a summary card into chat.",
    promptSnippet: "Show last STDF analysis summary card",
    parameters: Type.Object({}),
    async execute() {
      const res = await runStdfCommand("stdf.last");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "stdf_last" } };
    },
  });

  pi.registerTool({
    name: "stdf_context",
    label: "Attach STDF Context",
    description: "Attach the latest STDF analysis summary (Lot / yield / top failing bins) as composer context for the next chat message.",
    promptSnippet: "Attach latest STDF summary to composer",
    parameters: Type.Object({}),
    async execute() {
      const res = await runStdfCommand("stdf.context");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "stdf_context" } };
    },
  });
}

export default function stdfTools(pi: ExtensionAPI) {
  registerTools(pi);
}
