/**
 * Knowledge（资料库）pi extension：检索 / 问答 / 预览 / 导入 / 引用回写 / 重解析。
 * 调主进程 knowledge* actions（通过 TUI 本机 socket 的 appAction 白名单）。
 */
import fsp from "node:fs/promises";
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
    req.setTimeout(120000, () => req.destroy(new Error("连接 Cockpit 超时")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

const appAction = (name: string, args: Record<string, unknown> = {}) => postAction("appAction", { name, args });

function clip(value: unknown, max = 12000): string {
  const text = String(value ?? "");
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text;
}

function stripHtml(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();
  return { title, text };
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "knowledge_status",
    label: "Knowledge Status",
    description: "Show Knowledge library status: document count, index engine (node/rust), embedding availability.",
    promptSnippet: "Check Knowledge library status",
    parameters: Type.Object({}),
    async execute() {
      const st: any = await appAction("knowledgeStatus", {});
      const text = `知识库：${st.documents ?? st.docs ?? "?"} 份资料 · 引擎 ${st.engine || "node"} · 向量索引 ${st.embedding?.enabled || st.embedding?.active ? "已启用" : "未启用"}${st.hasKey ? " · Ark key 已配置" : ""}`;
      return { content: [{ type: "text", text }], details: st };
    },
  });

  pi.registerTool({
    name: "knowledge_list",
    label: "Knowledge List Docs",
    description: "List documents in the Knowledge library (id/title/status/pages/engine/uri). Filter by query/status if needed.",
    promptSnippet: "List Knowledge documents",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "Filter title/uri" })),
      status: Type.Optional(Type.String({ description: "Filter status (ready/parsing/failed/stale/...)" })),
      limit: Type.Optional(Type.Number({ description: "Max docs (default 50)" })),
    }),
    async execute(_id, params) {
      const docs: any[] = await appAction("knowledgeList", { limit: 500 });
      const q = String(params.query || "").trim().toLowerCase();
      const status = String(params.status || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));
      const rows = (Array.isArray(docs) ? docs : []).filter((d) => {
        if (status && String(d.status || "").toLowerCase() !== status) return false;
        return !q || `${d.title} ${d.uri} ${d.kb || ""}`.toLowerCase().includes(q);
      }).slice(0, limit);
      const lines = rows.map((d, i) => `${i + 1}. ${d.title || path.basename(d.uri || "")} · ${d.status || "?"} · id=${d.id} · ${d.pages_total || 0}页 · ${d.engine || d.parser || ""}${d.error_text ? ` · ${String(d.error_text).slice(0, 100)}` : ""}`);
      return {
        content: [{ type: "text", text: `资料库共 ${(Array.isArray(docs) ? docs : []).length} 份，当前列出 ${rows.length} 份：\n${lines.join("\n") || "（没有资料）"}` }],
        details: { total: (Array.isArray(docs) ? docs : []).length, shown: rows.length, docs: rows.map((d) => ({ id: d.id, title: d.title, status: d.status, pages: d.pages_total })) },
      };
    },
  });

  pi.registerTool({
    name: "knowledge_search",
    label: "Knowledge Search Docs",
    description: "Search Knowledge library chunks (and unified index if Rust engine enabled). Returns hits with doc id, page, heading, snippet.",
    promptSnippet: "Search Knowledge documents",
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      limit: Type.Optional(Type.Number({ description: "Max hits (default 8)" })),
      docIds: Type.Optional(Type.Array(Type.String(), { description: "Restrict search to these doc ids" })),
    }),
    async execute(_id, params) {
      const query = String(params.query || "").trim();
      if (!query) throw new Error("query is required");
      const res: any = await appAction("knowledgeSearch", {
        query, limit: Math.max(1, Math.min(20, Number(params.limit) || 8)),
        ...(Array.isArray(params.docIds) && params.docIds.length ? { docIds: params.docIds.map(String) } : {}),
      });
      const hits = Array.isArray(res?.hits) ? res.hits : [];
      const lines = hits.map((h: any, i: number) => {
        const title = h.title || h.doc_title || h.doc_id || h.source_id || "?";
        const page = h.page_no || h.page || "";
        const loc = `${title}${page ? ` p${page}` : ""}${h.kind ? ` · ${h.kind}` : ""}`;
        return `${i + 1}. ${loc} · score ${typeof h.score === "number" ? h.score.toFixed(3) : "—"}\n   ${String(h.text || h.snippet || "").replace(/\s+/g, " ").slice(0, 240)}`;
      }).join("\n");
      return {
        content: [{ type: "text", text: `资料检索「${query}」（${res?.engine || "node"}，${hits.length} 命中）：\n${lines || "（没有命中）"}` }],
        details: { engine: res?.engine, degraded: res?.degraded || null, count: hits.length },
      };
    },
  });

  pi.registerTool({
    name: "knowledge_ask",
    label: "Knowledge Ask Docs",
    description: "Answer a question grounded in Knowledge documents (and Wiki pages when scope=all/pages), with citations.",
    promptSnippet: "Answer with Knowledge citations",
    parameters: Type.Object({
      question: Type.String({ description: "Question" }),
      scope: Type.Optional(Type.String({ description: "all (default) | docs | pages" })),
      limit: Type.Optional(Type.Number({ description: "Max candidates (default 6)" })),
      docIds: Type.Optional(Type.Array(Type.String(), { description: "Restrict to doc ids" })),
    }),
    async execute(_id, params) {
      const question = String(params.question || "").trim();
      if (!question) throw new Error("question is required");
      const res: any = await appAction("knowledgeAsk", {
        question,
        scope: ["all", "docs", "pages"].includes(String(params.scope || "")) ? String(params.scope) : "all",
        limit: Math.max(1, Math.min(20, Number(params.limit) || 6)),
        ...(Array.isArray(params.docIds) && params.docIds.length ? { docIds: params.docIds.map(String) } : {}),
      });
      const cites = (res?.citations || []).map((c: any, i: number) => {
        const idx = c.ref ?? c.index ?? i + 1;
        const title = c.title || c.heading || c.doc_id || c.page_id || "?";
        const page = c.page_no ? ` p${c.page_no}` : "";
        return `[${idx}] ${c.kind || "doc"} · ${title}${page}`;
      }).join("\n");
      const text = `${res?.answer || "（无答案）"}${res?.degraded ? `\n\n（检索降级：${res.degraded}）` : ""}${cites ? `\n\n引用：\n${cites}` : ""}`;
      return { content: [{ type: "text", text }], details: { found: Boolean(res?.found), citations: res?.citations || [], degraded: res?.degraded || null } };
    },
  });

  pi.registerTool({
    name: "knowledge_preview",
    label: "Knowledge Preview Doc",
    description: "Read a document's parsed pages/chunks (per page text) by doc id.",
    promptSnippet: "Preview parsed document pages",
    parameters: Type.Object({
      id: Type.String({ description: "Document id" }),
      page: Type.Optional(Type.Number({ description: "Optional single page number; omit for all pages" })),
      maxChars: Type.Optional(Type.Number({ description: "Max chars per page (default 4000)" })),
    }),
    async execute(_id, params) {
      const id = String(params.id || "").trim();
      if (!id) throw new Error("id is required");
      const res: any = await appAction("knowledgePreview", { id, maxChars: Math.max(500, Math.min(20000, Number(params.maxChars) || 4000)) });
      if (!res?.doc) throw new Error(`Document not found: ${id}`);
      const allPages = Array.isArray(res.pages) ? res.pages : [];
      const wanted = params.page ? allPages.filter((p: any) => Number(p.page_no) === Number(params.page)) : allPages;
      const pages = wanted.slice(0, 12).map((p: any) => `## p${p.page_no}${p.heading ? ` · ${p.heading}` : ""}\n${clip(p.text, 6000) || "（该页没有可抽取文本，可能是扫描页）"}`).join("\n\n");
      const doc = res.doc;
      const text = `# ${doc.title || doc.uri || id}\n状态 ${doc.status} · ${doc.pages_total || allPages.length} 页 · ${res.chunks || 0} chunks · ${doc.engine || doc.parser || ""}\n\n${pages}${wanted.length > 12 ? `\n\n… 还有 ${wanted.length - 12} 页` : ""}`;
      return { content: [{ type: "text", text }], details: { id, title: doc.title, status: doc.status, pages: allPages.length } };
    },
  });

  pi.registerTool({
    name: "knowledge_ingest_text",
    label: "Knowledge Ingest Text",
    description: "Import pasted text / markdown as a Knowledge document (with optional source url).",
    promptSnippet: "Ingest text into Knowledge library",
    parameters: Type.Object({
      title: Type.String({ description: "Document title" }),
      text: Type.String({ description: "Document text/markdown" }),
      url: Type.Optional(Type.String({ description: "Optional source URL/URI" })),
    }),
    async execute(_id, params) {
      const res: any = await appAction("knowledgeIngestText", {
        title: String(params.title || "").slice(0, 120),
        text: String(params.text || ""),
        ...(params.url ? { url: String(params.url) } : {}),
      });
      return { content: [{ type: "text", text: `已导入 Knowledge：${params.title}（doc=${res.docId || res.id || "?"}，${res.pages || res.pageCount || "?"} 页）` }], details: res };
    },
  });

  pi.registerTool({
    name: "knowledge_ingest_file",
    label: "Knowledge Ingest File",
    description: "Ingest a local file (PDF/DOCX/XLSX/PPTX/EPUB/MD/TXT/CSV/HTML) into the Knowledge library, parsed per page.",
    promptSnippet: "Ingest local file into Knowledge library",
    parameters: Type.Object({
      path: Type.String({ description: "Local file path (absolute or relative to project cwd)" }),
      engine: Type.Optional(Type.String({ description: "Optional parser engine name (simple/builtin/mineru/paddleocr_vl/custom/...)" })),
    }),
    async execute(_id, params) {
      const raw = String(params.path || "").trim();
      if (!raw) throw new Error("path is required");
      const abs = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
      const stat = await fsp.stat(abs).catch(() => null);
      if (!stat || !stat.isFile()) throw new Error(`文件不存在：${abs}`);
      const res: any = await appAction("knowledgeIngestPath", { path: abs, ...(params.engine ? { engine: String(params.engine) } : {}) });
      const added = Array.isArray(res?.added) ? res.added : [];
      const first = added[0] || {};
      const err = first.error ? `；${first.error}` : "";
      return {
        content: [{ type: "text", text: `已导入 Knowledge：${path.basename(abs)}${first.docId ? `（doc=${first.docId}，${first.pages || first.pageCount || "?"} 页）` : ""}${err}` }],
        details: res,
      };
    },
  });

  pi.registerTool({
    name: "knowledge_ingest_url",
    label: "Knowledge Ingest URL",
    description: "Fetch an http(s) page, extract its text, and ingest it into Knowledge.",
    promptSnippet: "Ingest URL into Knowledge library",
    parameters: Type.Object({
      url: Type.String({ description: "http(s) URL" }),
      title: Type.Optional(Type.String({ description: "Optional title" })),
    }),
    async execute(_id, params) {
      const url = String(params.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw new Error("只支持 http(s) URL");
      const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "user-agent": "Mozilla/5.0 (CockpitHarness)" } });
      if (!res.ok) throw new Error(`抓取失败：HTTP ${res.status}`);
      const raw = await res.text();
      const parsed = stripHtml(raw);
      const title = String(params.title || parsed.title || url).slice(0, 120);
      if (!parsed.text) throw new Error("页面没有可抽取文本");
      const out: any = await appAction("knowledgeIngestText", { title, text: parsed.text, url });
      return { content: [{ type: "text", text: `已抓取并导入 Knowledge：${title}（doc=${out.docId || out.id || "?"}）` }], details: { ...out, url } };
    },
  });

  pi.registerTool({
    name: "knowledge_reparse",
    label: "Knowledge Reparse Doc",
    description: "Re-parse a Knowledge document, optionally with another parser engine.",
    promptSnippet: "Reparse a Knowledge document",
    parameters: Type.Object({
      id: Type.String({ description: "Document id" }),
      engine: Type.Optional(Type.String({ description: "Optional engine name" })),
    }),
    async execute(_id, params) {
      const res: any = await appAction("knowledgeReparse", { id: String(params.id || ""), ...(params.engine ? { engine: String(params.engine) } : {}) });
      return { content: [{ type: "text", text: `已重新解析 ${params.id}：${res.pages || res.pageCount || "?"} 页${res.error ? ` · ${res.error}` : ""}` }], details: res };
    },
  });

  pi.registerTool({
    name: "knowledge_cite_to_wiki",
    label: "Knowledge Cite To Wiki",
    description: "Attach a Knowledge document page as a citation on a Wiki page (creates/reuses a Wiki source and records a snapshot).",
    promptSnippet: "Cite Knowledge doc on Wiki page",
    parameters: Type.Object({
      pageId: Type.String({ description: "Wiki page id or slug" }),
      docId: Type.String({ description: "Knowledge document id" }),
      page: Type.Optional(Type.Number({ description: "Page number (default 1)" })),
      quote: Type.Optional(Type.String({ description: "Optional quote" })),
      locator: Type.Optional(Type.String({ description: "Optional locator, default p<page>" })),
    }),
    async execute(_id, params) {
      const res: any = await appAction("knowledgeCite", {
        pageId: String(params.pageId || ""),
        docId: String(params.docId || ""),
        page: Number(params.page) || 1,
        quote: String(params.quote || ""),
        ...(params.locator ? { locator: String(params.locator) } : {}),
      });
      return {
        content: [{ type: "text", text: `已把资料 ${params.docId} p${Number(params.page) || 1} 引用到 Wiki 页面（source=${res.sourceId || "?"}）` }],
        details: { sourceId: res.sourceId, citationId: res.citationId },
      };
    },
  });

  pi.registerTool({
    name: "knowledge_remove",
    label: "Knowledge Remove Doc",
    description: "Delete a document from Knowledge (marks citing Wiki pages stale). Requires confirm=true.",
    promptSnippet: "Remove Knowledge document",
    parameters: Type.Object({
      id: Type.String({ description: "Document id" }),
      confirm: Type.Boolean({ description: "Must be true to delete" }),
    }),
    async execute(_id, params) {
      if (!params.confirm) throw new Error("删除资料需要 confirm=true");
      const res: any = await appAction("knowledgeRemove", { id: String(params.id || "") });
      return { content: [{ type: "text", text: `已删除资料 ${params.id}${res?.staled ? `，${res.staled} 个引用页面标记为过期` : ""}` }], details: res };
    },
  });

  pi.registerTool({
    name: "knowledge_engines",
    label: "Knowledge Engines",
    description: "List available document parser engines and the configured default/fallback engine.",
    promptSnippet: "List Knowledge parser engines",
    parameters: Type.Object({}),
    async execute() {
      const res: any = await appAction("knowledgeEngines", {});
      const rows = (res?.engines || []).map((e: any) => `- ${e.name}${e.available === false ? "（不可用）" : ""} · ${e.label || ""} · ${(e.fileTypes || []).join("/")}`);
      return { content: [{ type: "text", text: `解析引擎（默认 ${res?.defaultEngine || res?.default || "?"}）：\n${rows.join("\n") || "（无）"}` }], details: res };
    },
  });
}

export default function knowledgeTools(pi: ExtensionAPI) {
  registerTools(pi);
}
