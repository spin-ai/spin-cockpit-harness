/**
 * 演示文稿（ai.cockpit.pptx）pi extension：助手直接调用大纲 / 极速出稿 / 确认 / 状态 / 打开产物，
 * 不再让用户手敲 /pptx.* 或读 main.mjs。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "ai.cockpit.pptx";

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

const invoke = (method: string, args: Record<string, unknown> = {}) =>
  postAction("pluginInvoke", { pluginId: PLUGIN_ID, method, args });
const command = (commandId: string, args: Record<string, unknown> = {}) =>
  postAction("pluginCommand", { pluginId: PLUGIN_ID, commandId, args, threadId: String(process.env.COCKPIT_THREAD_ID || "") });

function outlineText(outline: any): string {
  if (!outline) return "";
  const pages = Array.isArray(outline.pages) ? outline.pages : [];
  return `《${outline.title || "未命名"}》共 ${pages.length} 页\n` + pages.map((p: any, i: number) => `${i + 1}. ${p.title || p.page_id}${p.layout_hint ? ` · ${p.layout_hint}` : ""}${p.bullets?.length ? `\n   ${p.bullets.slice(0, 4).join("；")}` : ""}`).join("\n");
}

function statusText(snapshot: any): string {
  if (!snapshot) return "（没有返回）";
  const lines = [`runId=${snapshot.runId} · 状态=${snapshot.status}${snapshot.error ? ` · 错误=${snapshot.error}` : ""}`];
  if (snapshot.outline?.title) lines.push(`标题：${snapshot.outline.title}`);
  if (snapshot.outline?.pages?.length) lines.push(outlineText(snapshot.outline));
  if (snapshot.pages?.length) {
    const counts = new Map<string, number>();
    for (const p of snapshot.pages) counts.set(p.state || "queued", (counts.get(p.state || "queued") || 0) + 1);
    lines.push(`页状态：${[...counts.entries()].map(([k, v]) => `${k}×${v}`).join(" · ")}`);
  }
  if (snapshot.output) lines.push(`产物：${snapshot.output.file || snapshot.output.absolute || snapshot.output.dir}${snapshot.output.bytes ? `（${(snapshot.output.bytes / 1024).toFixed(1)}KB）` : ""}`);
  if (snapshot.report?.totals) lines.push(`统计：${JSON.stringify(snapshot.report.totals)}`);
  return lines.join("\n");
}

const startArgs = (params: any) => {
  const out: Record<string, unknown> = { topic: String(params.topic || "") };
  if (params.markdown) out.markdown = String(params.markdown);
  if (params.knowledgeQuery) out.knowledgeQuery = String(params.knowledgeQuery);
  if (params.knowledgeLimit != null) out.knowledgeLimit = Number(params.knowledgeLimit);
  if (params.pageCount != null) out.pageCount = Number(params.pageCount);
  if (params.theme) out.theme = String(params.theme);
  if (params.engine) out.engine = String(params.engine);
  if (params.styleHint) out.styleHint = String(params.styleHint);
  if (params.concurrency != null) out.concurrency = Number(params.concurrency);
  return out;
};

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "pptx_setup",
    label: "PPTX Setup / Config Card",
    description: "Show a presentation setup card in chat: checks whether the PPTX model is configured; if missing, shows a [去配置演示文稿模型] button that opens Settings → Plugins → 演示文稿. Call this when the user asks to make a deck but hasn't given a topic or the model isn't configured.",
    promptSnippet: "Show deck setup / model config card",
    promptGuidelines: [
      "When the user asks to make a deck without a topic, or pptx_probe fails, call pptx_setup() to show guidance instead of only asking for config in text.",
    ],
    parameters: Type.Object({}),
    async execute() {
      const res: any = await command("pptx.setup", {});
      const out = res?.chatOutcome || res || {};
      const summary = String(out?.toast || out?.card?.summary || "演示文稿模型状态已检查");
      return { content: [{ type: "text", text: summary }], details: { ...out, tool: "pptx_setup" } };
    },
  });

  pi.registerTool({
    name: "pptx_probe",
    label: "Probe PPTX Model",
    description: "Check whether the configured presentation model endpoint is reachable before generating a deck.",
    promptSnippet: "Probe presentation generation model",
    parameters: Type.Object({}),
    async execute() {
      const res: any = await command("pptx.probe", {});
      const ok = Boolean(res?.ok);
      if (!ok) {
        await command("pptx.setup", {});
        return {
          content: [{ type: "text", text: `演示文稿模型不可用：${res?.error || res?.detail || "未配置 endpoint / model"}。请点卡片里的「去配置演示文稿模型」补齐设置。` }],
          details: { ...res, needsConfig: true },
        };
      }
      const text = `演示文稿模型可用：${res.detail || ""}`;
      return { content: [{ type: "text", text }], details: res };
    },
  });

  pi.registerTool({
    name: "pptx_plan",
    label: "PPTX Plan (Outline -> Confirm)",
    description: "Start a presentation in precise mode: generate a structured outline first and wait for confirmation. Returns runId + outline pages; then call pptx_confirm to generate slides.",
    promptSnippet: "Generate deck outline first (precise mode)",
    promptGuidelines: [
      "For decks, prefer pptx_plan + pptx_confirm when user wants to review outline; use pptx_quick only when user explicitly wants quick/no-confirmation.",
      "Never claim a deck is done before pptx_status shows done and output file path.",
    ],
    parameters: Type.Object({
      topic: Type.String({ description: "Deck topic / request" }),
      markdown: Type.Optional(Type.String({ description: "Optional source markdown content" })),
      knowledgeQuery: Type.Optional(Type.String({ description: "Optional: retrieve source material from Knowledge / Wiki by this query" })),
      knowledgeLimit: Type.Optional(Type.Number({ description: "How many knowledge hits to include (default 8)" })),
      pageCount: Type.Optional(Type.Number({ description: "3-20 pages" })),
      theme: Type.Optional(Type.String({ description: "paper | graphite | clay | ink" })),
      engine: Type.Optional(Type.String({ description: "auto | model | template" })),
      styleHint: Type.Optional(Type.String({ description: "Optional visual style hint" })),
    }),
    async execute(_id, params) {
      const res: any = await command("pptx.plan", startArgs(params));
      const text = statusText(res);
      return { content: [{ type: "text", text }], details: { runId: res?.runId, status: res?.status } };
    },
  });

  pi.registerTool({
    name: "pptx_quick",
    label: "PPTX Quick",
    description: "Start a presentation in quick mode (skip outline confirmation, gate warnings only). Poll with pptx_status until done.",
    promptSnippet: "Generate deck immediately (quick mode)",
    parameters: Type.Object({
      topic: Type.String({ description: "Deck topic / request" }),
      markdown: Type.Optional(Type.String({ description: "Optional source markdown content" })),
      knowledgeQuery: Type.Optional(Type.String({ description: "Optional: retrieve source material from Knowledge / Wiki by this query" })),
      knowledgeLimit: Type.Optional(Type.Number({ description: "How many knowledge hits to include (default 8)" })),
      pageCount: Type.Optional(Type.Number({ description: "3-20 pages" })),
      theme: Type.Optional(Type.String({ description: "paper | graphite | clay | ink" })),
      engine: Type.Optional(Type.String({ description: "auto | model | template" })),
      styleHint: Type.Optional(Type.String({ description: "Optional visual style hint" })),
      concurrency: Type.Optional(Type.Number({ description: "Page concurrency (1-12)" })),
    }),
    async execute(_id, params) {
      const res: any = await command("pptx.quick", startArgs(params));
      return {
        content: [{ type: "text", text: `${statusText(res)}\n\n生成在后台继续；稍后用 pptx_status(runId=${res?.runId || ""}) 查询，不要假装已经完成。` }],
        details: { runId: res?.runId, status: res?.status },
      };
    },
  });

  pi.registerTool({
    name: "pptx_confirm",
    label: "PPTX Confirm Outline",
    description: "Confirm an awaiting-outline presentation run and start generating pages, or pass a modified outline to an already generated run: unchanged pages are reused (only changed pages regenerate).",
    promptSnippet: "Confirm deck outline and generate",
    parameters: Type.Object({
      runId: Type.String({ description: "Run id from pptx_plan" }),
      outline: Type.Optional(Type.Any({ description: "Optional modified outline object" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("pptx.confirm", { runId: String(params.runId || ""), ...(params.outline ? { outline: params.outline } : {}) });
      return { content: [{ type: "text", text: statusText(res) }], details: { runId: res?.runId, status: res?.status } };
    },
  });

  pi.registerTool({
    name: "pptx_status",
    label: "PPTX Status",
    description: "Get status of a presentation run (pages, errors, output .pptx path), or list recent runs when runId is omitted.",
    promptSnippet: "Check deck generation status / list runs",
    parameters: Type.Object({
      runId: Type.Optional(Type.String({ description: "Run id; omit to list recent runs" })),
    }),
    async execute(_id, params) {
      const runId = String(params.runId || "").trim();
      if (!runId) {
        const runs: any[] = await invoke("pptx.runs", {});
        const text = runs.length
          ? runs.slice(0, 10).map((r) => `- ${r.runId} · ${r.status} · ${r.title} · ${r.mode} · ${r.pages}页${r.file ? ` · ${r.file}` : ""}`).join("\n")
          : "（还没有演示文稿运行）";
        return { content: [{ type: "text", text }], details: { runs: runs.slice(0, 10) } };
      }
      const res: any = await invoke("pptx.status", { runId });
      return { content: [{ type: "text", text: statusText(res) }], details: { runId: res?.runId, status: res?.status, output: res?.output || null } };
    },
  });

  pi.registerTool({
    name: "pptx_cancel",
    label: "PPTX Cancel",
    description: "Cancel a running / awaiting-outline presentation run.",
    promptSnippet: "Cancel deck generation run",
    parameters: Type.Object({ runId: Type.String({ description: "Run id" }) }),
    async execute(_id, params) {
      const res: any = await invoke("pptx.cancel", { runId: String(params.runId || "") });
      return { content: [{ type: "text", text: statusText(res) }], details: { runId: res?.runId, status: res?.status } };
    },
  });

  pi.registerTool({
    name: "pptx_export",
    label: "PPTX Export",
    description: "Export a finished presentation run to PDF / Markdown / TXT / PNG using the DeckCraft CLI. Poll pptx_status until done first.",
    promptSnippet: "Export finished presentation to PDF/PNG/Markdown",
    parameters: Type.Object({
      runId: Type.String({ description: "Run id from pptx_plan / pptx_quick" }),
      format: Type.Optional(Type.String({ description: "pdf | png | md | txt (default pdf)" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("pptx.export", { runId: String(params.runId || ""), format: String(params.format || "pdf") });
      const where = res?.format === "png" ? `${res?.dir || ""}（${res?.count || 0} 张 PNG）` : (res?.file || res?.path || "");
      return { content: [{ type: "text", text: `已导出 ${String(res?.format || "pdf").toUpperCase()}：${where}` }], details: res };
    },
  });

  pi.registerTool({
    name: "pptx_open_deckcraft",
    label: "PPTX Open in DeckCraft",
    description: "Open the DeckCraft panel and return the finished deck path for further editing.",
    promptSnippet: "Open finished deck in DeckCraft",
    parameters: Type.Object({ runId: Type.String({ description: "Run id" }) }),
    async execute(_id, params) {
      const res: any = await invoke("pptx.openInDeckcraft", { runId: String(params.runId || "") });
      return { content: [{ type: "text", text: `已打开 DeckCraft，成品文件：${res?.file || res?.absolute || ""}` }], details: res };
    },
  });

  pi.registerTool({
    name: "pptx_reveal",
    label: "PPTX Reveal Output",
    description: "Reveal a finished presentation run's output folder in Finder / file manager.",
    promptSnippet: "Reveal deck output folder",
    parameters: Type.Object({ runId: Type.String({ description: "Run id" }) }),
    async execute(_id, params) {
      await invoke("pptx.reveal", { runId: String(params.runId || "") });
      return { content: [{ type: "text", text: "已在文件夹中显示演示文稿产物" }], details: { runId: params.runId } };
    },
  });
}

export default function pptxTools(pi: ExtensionAPI) {
  registerTools(pi);
}
