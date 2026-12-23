/**
 * Wiki（ai.cockpit.notes）pi extension：助手直接检索 / 阅读 / 创建草稿 / 整理 Wiki，
 * 不再去读插件 main.mjs 或让用户手点左侧知识库。
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "ai.cockpit.notes";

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
    req.setTimeout(60000, () => req.destroy(new Error("连接 Cockpit 超时")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

const invoke = (method: string, args: Record<string, unknown> = {}) =>
  postAction("pluginInvoke", { pluginId: PLUGIN_ID, method, args });
const command = (commandId: string, args: Record<string, unknown> = {}) =>
  postAction("pluginCommand", { pluginId: PLUGIN_ID, commandId, args, threadId: String(process.env.COCKPIT_THREAD_ID || "") });

function clip(value: unknown, max = 12000): string {
  const text = String(value ?? "");
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text;
}

function formatHits(hits: any[]): string {
  return (hits || []).slice(0, 12).map((h, i) => {
    const kind = h.kind === "source" ? "资料" : "页面";
    const id = h.id ? ` · id=${h.id}` : "";
    return `${i + 1}. [${kind}] ${h.title || "（无标题）"}${id}${h.snippet ? `\n   ${String(h.snippet).replace(/\s+/g, " ").slice(0, 220)}` : ""}`;
  }).join("\n") || "（没有命中）";
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "wiki_search",
    label: "Wiki Search",
    description: "Search Cockpit Wiki pages and sources via the unified knowledge index (falls back to local Wiki search). Returns titles, ids and snippets.",
    promptSnippet: "Search Wiki pages / sources",
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      limit: Type.Optional(Type.Number({ description: "Max hits (default 6)" })),
    }),
    async execute(_id, params) {
      const query = String(params.query || "").trim();
      if (!query) throw new Error("query is required");
      const limit = Math.max(1, Math.min(20, Number(params.limit) || 6));
      let res: any = await invoke("wiki.searchUnified", { query, limit, scope: "pages" });
      let hits = Array.isArray(res?.hits) ? res.hits : [];
      if (!hits.length) {
        const local = await invoke("wiki.search", { query, limit });
        hits = Array.isArray(local) ? local : [];
      }
      return { content: [{ type: "text", text: `Wiki 搜索「${query}」：\n${formatHits(hits)}` }], details: { engine: res?.engine || "local", count: hits.length } };
    },
  });

  pi.registerTool({
    name: "wiki_ask",
    label: "Wiki Ask",
    description: "Answer a question using Cockpit Wiki pages only, with page citations. Use wiki_search first if you need live page lists.",
    promptSnippet: "Ask Wiki with page citations",
    parameters: Type.Object({
      question: Type.String({ description: "Question to answer from Wiki pages" }),
      limit: Type.Optional(Type.Number({ description: "Max pages (default 3)" })),
    }),
    async execute(_id, params) {
      const question = String(params.question || "").trim();
      if (!question) throw new Error("question is required");
      const res: any = await invoke("wiki.ask", { question, limit: Math.max(1, Math.min(8, Number(params.limit) || 3)) });
      const cites = (res?.citations || []).map((c: any) => `- ${c.title} (id=${c.id})`).join("\n");
      return {
        content: [{ type: "text", text: `${res?.answer || "（无答案）"}${cites ? `\n\n引用页面：\n${cites}` : ""}` }],
        details: { found: Boolean(res?.found), citations: res?.citations || [] },
      };
    },
  });

  pi.registerTool({
    name: "wiki_list",
    label: "Wiki List",
    description: "List Cockpit Wiki pages (id, title, status, summary). Optionally filter by text.",
    promptSnippet: "List Wiki pages",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "Optional text filter on title/summary" })),
      limit: Type.Optional(Type.Number({ description: "Max pages (default 30)" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.list", {});
      const q = String(params.query || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(80, Number(params.limit) || 30));
      const pages = (res?.pages || []).filter((p: any) => !q || `${p.title} ${p.summary}`.toLowerCase().includes(q)).slice(0, limit);
      const lines = pages.map((p: any, i: number) => `${i + 1}. ${p.title} · ${p.status} · id=${p.id}${p.summary ? `\n   ${String(p.summary).slice(0, 180)}` : ""}`);
      const total = (res?.pages || []).length;
      return {
        content: [{ type: "text", text: `Wiki 共 ${total} 页，当前列出 ${pages.length} 页：\n${lines.join("\n") || "（没有页面）"}` }],
        details: { total, shown: pages.length, pages: pages.map((p: any) => ({ id: p.id, title: p.title, status: p.status })) },
      };
    },
  });

  pi.registerTool({
    name: "wiki_read",
    label: "Wiki Read Page",
    description: "Read a Wiki page by id or slug, including markdown content, status, citations and backlinks.",
    promptSnippet: "Read a Wiki page",
    parameters: Type.Object({
      id: Type.String({ description: "Page id or slug" }),
    }),
    async execute(_id, params) {
      const id = String(params.id || "").trim();
      if (!id) throw new Error("id is required");
      const page: any = await invoke("wiki.getPage", { id });
      if (!page) throw new Error(`Wiki page not found: ${id}`);
      const cites = (page.citations || []).map((c: any) => `- ${c.source?.title || c.sourceId}${c.quote ? `：${c.quote}` : ""}`).join("\n");
      const text = `# ${page.title}\n状态：${page.status} · id=${page.id} · slug=${page.slug}\n摘要：${page.summary || "（无）"}\n\n${clip(page.content, 16000)}${cites ? `\n\n## 引用\n${cites}` : ""}`;
      return { content: [{ type: "text", text }], details: { id: page.id, slug: page.slug, title: page.title, status: page.status } };
    },
  });

  pi.registerTool({
    name: "wiki_upsert_draft",
    label: "Wiki Upsert Draft",
    description: "Create or update a Wiki page as draft. Cannot overwrite a reviewed page (Wiki review policy). Use this to record durable findings.",
    promptSnippet: "Create/update a Wiki draft page",
    parameters: Type.Object({
      title: Type.String({ description: "Page title" }),
      content: Type.String({ description: "Markdown content" }),
      summary: Type.Optional(Type.String({ description: "Short summary" })),
      sourceIds: Type.Optional(Type.Array(Type.String(), { description: "Optional Wiki source ids to cite" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.upsertDraft", {
        title: String(params.title || ""),
        content: String(params.content || ""),
        summary: String(params.summary || ""),
        sourceIds: Array.isArray(params.sourceIds) ? params.sourceIds.map(String) : [],
      });
      return {
        content: [{ type: "text", text: `已写入 Wiki 草稿：${res.title}（${res.status}，id=${res.id}）` }],
        details: { id: res.id, title: res.title, status: res.status },
      };
    },
  });

  pi.registerTool({
    name: "wiki_curate",
    label: "Wiki Curate",
    description: "Run deterministic Wiki curation: normalize outline, add related links, rebuild index. dryRun=true only previews the plan without writing.",
    promptSnippet: "Curate Wiki structure (dry-run optional)",
    parameters: Type.Object({
      dryRun: Type.Optional(Type.Boolean({ description: "Only preview changes (default false)" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.curate", { dryRun: Boolean(params.dryRun) });
      const text = res?.dryRun
        ? `Wiki 整理预演：将更新 ${res.wouldUpdate ?? 0} 页，生成建议 ${res.wouldSuggest ?? 0} 条，claims 阻断 ${res.blockedByClaims ?? 0}，重命名 ${(res.renames || []).length} 个。`
        : `Wiki 整理完成：${JSON.stringify({ updated: res?.updated ?? res?.stats?.writable ?? "", suggestions: res?.suggestions ?? "" }).slice(0, 400)}`;
      return { content: [{ type: "text", text }], details: res };
    },
  });

  pi.registerTool({
    name: "wiki_open",
    label: "Open Wiki",
    description: "Open Cockpit's Wiki view (left sidebar Knowledge/doc).",
    promptSnippet: "Open Wiki view",
    parameters: Type.Object({}),
    async execute() {
      await command("wiki.open");
      return { content: [{ type: "text", text: "已打开 Wiki 页面" }], details: { opened: true } };
    },
  });

  pi.registerTool({
    name: "wiki_export_markdown",
    label: "Wiki Export Markdown",
    description: "Export all Wiki pages to project `wiki-export/*.md` files.",
    promptSnippet: "Export Wiki pages to markdown",
    parameters: Type.Object({}),
    async execute() {
      const res: any = await invoke("wiki.exportMarkdown", {});
      return { content: [{ type: "text", text: `已导出 ${res?.count ?? 0} 页到 ${res?.dir || "wiki-export"}` }], details: res };
    },
  });
}

export default function wikiTools(pi: ExtensionAPI) {
  registerTools(pi);
}
