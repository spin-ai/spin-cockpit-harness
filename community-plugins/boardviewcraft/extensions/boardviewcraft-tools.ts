/**
 * BoardViewCraft pi extension：让助手直接打开 PCB / 原理图面板、解析 .brd / .DSN / .SCH.DCN。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "com.artcraft.boardviewcraft";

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

async function runBvcCommand(commandId: string, args: Record<string, unknown> = {}) {
  return postAction("pluginCommand", {
    pluginId: PLUGIN_ID,
    commandId,
    args,
    threadId: String(process.env.COCKPIT_THREAD_ID || ""),
  });
}

function summaryText(res: any): string {
  const out = res?.chatOutcome || res || {};
  return String(out?.toast || out?.card?.summary || out?.summary || "BoardViewCraft 命令已执行");
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "bvc_open",
    label: "Open BoardViewCraft",
    description: "Open Cockpit's BoardViewCraft panel. With a path, parse and open a local .brd / .DSN / .SCH.DCN file; without a path, show the interactive file picker card. CALL THIS IMMEDIATELY whenever the user mentions .brd / .DSN / .SCH.DCN / PCB boardview / OrCAD schematic and has not provided a concrete path.",
    promptSnippet: "Open BoardViewCraft / inspect a .brd or .DSN file",
    promptGuidelines: [
      "When the user provides a .brd / .DSN / .SCH.DCN path, call bvc_open with that path.",
      "When the user asks about BoardViewCraft / opening a board or schematic without a path, call bvc_open() without path to show the picker card; do not just ask for the path as text.",
    ],
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "Local .brd / .DSN / .SCH.DCN file path (absolute or relative to project cwd). Omit to show the picker card." })),
    }),
    async execute(_id, params) {
      const raw = String(params.path || "").trim();
      const abs = raw ? (path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)) : "";
      const res = await runBvcCommand("bvc.open", abs ? { path: abs } : {});
      return {
        content: [{ type: "text", text: abs ? summaryText(res) : "已显示 BoardViewCraft 文件选择卡片：选 .brd / .DSN / .SCH.DCN 本地文件，或粘贴路径。" }],
        details: { ...res, tool: "bvc_open" },
      };
    },
  });

  pi.registerTool({
    name: "bvc_review",
    label: "BoardViewCraft Design Review",
    description: "Open the BoardViewCraft design review workspace (LLD multi-sheet XLSX → CheckList → SCH → BRD). Use when the user mentions LLD / CheckList / 设计审查 / 原理图检查 / 版图检查.",
    promptSnippet: "Open BoardViewCraft design review (LLD + CheckList + SCH + BRD)",
    parameters: Type.Object({}),
    async execute() {
      const res = await runBvcCommand("bvc.review");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "bvc_review" } };
    },
  });

  pi.registerTool({
    name: "bvc_last",
    label: "BoardViewCraft Last",
    description: "Reload the most recent .brd / .DSN / .SCH.DCN file in the BoardViewCraft panel and insert a summary card.",
    promptSnippet: "Show last BoardViewCraft board / schematic",
    parameters: Type.Object({}),
    async execute() {
      const res = await runBvcCommand("bvc.last");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "bvc_last" } };
    },
  });

  pi.registerTool({
    name: "bvc_context",
    label: "Attach BoardViewCraft Context",
    description: "Attach the latest board / schematic summary (parts / nets / traces / vias / layers) as composer context.",
    promptSnippet: "Attach board / schematic summary to composer",
    parameters: Type.Object({}),
    async execute() {
      const res = await runBvcCommand("bvc.context");
      return { content: [{ type: "text", text: summaryText(res) }], details: { ...res, tool: "bvc_context" } };
    },
  });
}

export default function boardViewCraftTools(pi: ExtensionAPI) {
  registerTools(pi);
}
