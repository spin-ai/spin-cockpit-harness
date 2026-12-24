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

  pi.registerTool({
    name: "wiki_list_sources",
    label: "Wiki List Sources",
    description: "List Wiki sources (原始资料: text / URL / markdown / file). Optionally filter by text.",
    promptSnippet: "List Wiki sources",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "Optional text filter on title/uri" })),
      limit: Type.Optional(Type.Number({ description: "Max sources (default 30)" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.list", {});
      const q = String(params.query || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(100, Number(params.limit) || 30));
      const sources = (res?.sources || []).filter((s: any) => !q || `${s.title} ${s.uri}`.toLowerCase().includes(q)).slice(0, limit);
      const lines = sources.map((s: any, i: number) => `${i + 1}. ${s.title} · ${s.kind || "text"} · id=${s.id}${s.uri ? ` · ${s.uri}` : ""} · 引用 ${s.citations ?? 0}`);
      return {
        content: [{ type: "text", text: `Wiki 资料共 ${(res?.sources || []).length} 份，当前列出 ${sources.length} 份：\n${lines.join("\n") || "（没有资料）"}` }],
        details: { total: (res?.sources || []).length, sources: sources.map((s: any) => ({ id: s.id, title: s.title, kind: s.kind, uri: s.uri })) },
      };
    },
  });

  pi.registerTool({
    name: "wiki_read_source",
    label: "Wiki Read Source",
    description: "Read a Wiki source by id (title, kind, uri, full content).",
    promptSnippet: "Read a Wiki source",
    parameters: Type.Object({ id: Type.String({ description: "Source id" }) }),
    async execute(_id, params) {
      const id = String(params.id || "").trim();
      if (!id) throw new Error("id is required");
      const src: any = await invoke("wiki.source", { id });
      if (!src) throw new Error(`Wiki source not found: ${id}`);
      const text = `# ${src.title}\nkind=${src.kind || "text"}${src.uri ? ` · ${src.uri}` : ""}\n\n${clip(src.content, 12000)}`;
      return { content: [{ type: "text", text }], details: { id: src.id, title: src.title, kind: src.kind, uri: src.uri } };
    },
  });

  pi.registerTool({
    name: "wiki_import_text",
    label: "Wiki Import Text Source",
    description: "Import a text snippet as a Wiki source so pages can cite it.",
    promptSnippet: "Import text as Wiki source",
    parameters: Type.Object({
      title: Type.String({ description: "Source title" }),
      content: Type.String({ description: "Source text content" }),
      uri: Type.Optional(Type.String({ description: "Optional original URI / locator" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.importSource", {
        title: String(params.title || "").slice(0, 200),
        content: String(params.content || ""),
        kind: "text",
        uri: String(params.uri || ""),
      });
      return { content: [{ type: "text", text: `已导入 Wiki 资料：${res.title}（id=${res.id}）` }], details: { id: res.id, title: res.title } };
    },
  });

  pi.registerTool({
    name: "wiki_import_url",
    label: "Wiki Import URL Source",
    description: "Fetch an http(s) URL, extract its text, and import it as a Wiki source.",
    promptSnippet: "Import URL as Wiki source",
    parameters: Type.Object({
      url: Type.String({ description: "http(s) URL" }),
      title: Type.Optional(Type.String({ description: "Optional source title" })),
    }),
    async execute(_id, params) {
      const url = String(params.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw new Error("只支持 http(s) URL");
      const res: any = await invoke("wiki.importUrl", { url, title: String(params.title || "") });
      return { content: [{ type: "text", text: `已抓取并导入 Wiki 资料：${res.title}（id=${res.id}，${String(res.content || "").length} 字）` }], details: { id: res.id, title: res.title, uri: res.uri } };
    },
  });

  pi.registerTool({
    name: "wiki_add_citation",
    label: "Wiki Add Citation",
    description: "Attach a source citation (optionally with quote/locator) to a Wiki page. Page can be given by id or slug.",
    promptSnippet: "Add citation to Wiki page",
    parameters: Type.Object({
      pageId: Type.String({ description: "Wiki page id or slug" }),
      sourceId: Type.String({ description: "Wiki source id" }),
      quote: Type.Optional(Type.String({ description: "Quote from source (max 1000 chars)" })),
      locator: Type.Optional(Type.String({ description: "Locator like p3 / §2 / paragraph" })),
    }),
    async execute(_id, params) {
      const page: any = await invoke("wiki.addCitation", {
        pageId: String(params.pageId || ""),
        sourceId: String(params.sourceId || ""),
        quote: String(params.quote || ""),
        locator: String(params.locator || ""),
      });
      return {
        content: [{ type: "text", text: `已为「${page.title}」添加引用（当前共 ${(page.citations || []).length} 条引用）` }],
        details: { pageId: page.id, title: page.title, citations: page.citations || [] },
      };
    },
  });

  pi.registerTool({
    name: "wiki_suggestions",
    label: "Wiki Pending Suggestions",
    description: "List pending Wiki curation/review suggestions (accepted/rejected suggestions stay in history).",
    promptSnippet: "List Wiki pending suggestions",
    parameters: Type.Object({
      status: Type.Optional(Type.String({ description: "pending (default) | accepted | rejected | superseded | expired | needs_rebase" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.suggestions", { status: String(params.status || "pending") });
      const rows = Array.isArray(res) ? res : (res?.suggestions || []);
      const lines = rows.slice(0, 30).map((x: any, i: number) => `${i + 1}. [${x.kind || "suggestion"}] ${x.title || x.targetId} · id=${x.id} · 置信度 ${x.confidence || "—"}${x.size ? ` · ${x.size.lines || "?"}行` : ""}`);
      return { content: [{ type: "text", text: `Wiki 建议 ${rows.length} 条：\n${lines.join("\n") || "（没有待审建议）"}` }], details: { count: rows.length } };
    },
  });

  pi.registerTool({
    name: "wiki_resolve_suggestion",
    label: "Wiki Resolve Suggestion",
    description: "Accept or reject a pending Wiki suggestion. decision='accept' writes payload to draft/reviewed page as specified by Wiki policy; rejected records feedback.",
    promptSnippet: "Accept/reject Wiki suggestion",
    parameters: Type.Object({
      id: Type.String({ description: "Suggestion id" }),
      decision: Type.String({ description: "accept | reject" }),
      feedback: Type.Optional(Type.String({ description: "Optional feedback (for reject)" })),
    }),
    async execute(_id, params) {
      const decision = String(params.decision || "").toLowerCase();
      if (!["accept", "reject"].includes(decision)) throw new Error("decision 需为 accept 或 reject");
      const res: any = await invoke("wiki.suggestionResolve", { id: String(params.id || ""), decision, feedback: String(params.feedback || "") });
      return { content: [{ type: "text", text: `建议 ${params.id} → ${res?.status || decision}` }], details: res };
    },
  });

  pi.registerTool({
    name: "wiki_claim_check",
    label: "Wiki Claim Check",
    description: "Check whether a proposed page content preserves locked human claims. Returns ok/conflict/orphan counts.",
    promptSnippet: "Check Wiki page claims",
    parameters: Type.Object({
      pageId: Type.String({ description: "Wiki page id or slug" }),
      content: Type.Optional(Type.String({ description: "Proposed content to check (default current page content)" })),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.claimCheck", { pageId: String(params.pageId || ""), ...(typeof params.content === "string" ? { content: params.content } : {}) });
      return {
        content: [{ type: "text", text: `claims：ok ${res.ok} · conflict ${(res.conflict || []).length} · orphan ${(res.orphan || []).length}` }],
        details: res,
      };
    },
  });

  pi.registerTool({
    name: "wiki_claim_add",
    label: "Wiki Lock Claim",
    description: "Lock a human claim quote on a Wiki page so curation cannot overwrite it.",
    promptSnippet: "Lock a claim on a Wiki page",
    parameters: Type.Object({
      pageId: Type.String({ description: "Wiki page id or slug" }),
      quote: Type.String({ description: "Exact text to lock" }),
    }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.claimAdd", { pageId: String(params.pageId || ""), quote: String(params.quote || "") });
      return { content: [{ type: "text", text: `已锁定 claims：${res.quote || params.quote}` }], details: res };
    },
  });

  pi.registerTool({
    name: "wiki_graph",
    label: "Wiki Graph",
    description: "Inspect Wiki graph nodes/edges (pages, sources, vault markdown files and links/citations).",
    promptSnippet: "Inspect Wiki graph",
    parameters: Type.Object({}),
    async execute() {
      const res: any = await invoke("wiki.graph", {});
      const nodes = res?.nodes || [];
      const edges = res?.edges || [];
      const lines = nodes.slice(0, 40).map((n: any) => `- ${n.kind === "page" ? "页面" : n.kind === "source" ? "资料" : "文件"} ${n.title || n.id} · links=${n.links ?? 0}`);
      return { content: [{ type: "text", text: `Wiki 图谱：${nodes.length} 节点 / ${edges.length} 条边\n${lines.join("\n")}` }], details: { nodes: nodes.length, edges: edges.length } };
    },
  });

  pi.registerTool({
    name: "wiki_by_tag",
    label: "Wiki By Tag",
    description: "Find Wiki pages/sources tagged with #tag.",
    promptSnippet: "Find Wiki items by tag",
    parameters: Type.Object({ tag: Type.String({ description: "Tag (with or without #)" }) }),
    async execute(_id, params) {
      const res: any = await invoke("wiki.byTag", { tag: String(params.tag || "") });
      const rows = Array.isArray(res) ? res : [];
      const lines = rows.slice(0, 30).map((p: any) => `- ${p.title || p.id} · ${p.status || ""} · id=${p.id || ""}`);
      return { content: [{ type: "text", text: rows.length ? `#${String(params.tag || "").replace(/^#/, "")}：\n${lines.join("\n")}` : "没有命中这个标签" }], details: { count: rows.length } };
    },
  });

  pi.registerTool({
    name: "wiki_suggestion_card",
    label: "Wiki Review Card",
    description: "Insert an interactive Wiki review card into chat for a pending suggestion (diff + 接受 / 拒绝 / 打开 Wiki buttons). Omit id to show the latest pending suggestion.",
    promptSnippet: "Show Wiki suggestion review card in chat",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "Suggestion id; omit for latest pending suggestion" })),
    }),
    async execute(_id, params) {
      const res: any = await command("wiki.reviewCard", params.id ? { id: String(params.id) } : {});
      const out = res?.chatOutcome || res || {};
      return { content: [{ type: "text", text: String(out?.toast || "已显示 Wiki 待审建议卡片") }], details: { ...out, tool: "wiki_suggestion_card" } };
    },
  });

  pi.registerTool({
    name: "wiki_delete_page",
    label: "Wiki Delete Page",
    description: "Move a Wiki page to trash (recoverable). Requires confirm=true.",
    promptSnippet: "Delete Wiki page to trash",
    parameters: Type.Object({
      id: Type.String({ description: "Wiki page id or slug" }),
      confirm: Type.Boolean({ description: "Must be true to confirm deletion" }),
    }),
    async execute(_id, params) {
      if (!params.confirm) throw new Error("删除页面需要 confirm=true（会进入回收站，可恢复）");
      await invoke("wiki.deletePage", { id: String(params.id || "") });
      return { content: [{ type: "text", text: `已移入回收站：${params.id}` }], details: { id: params.id } };
    },
  });
}

export default function wikiTools(pi: ExtensionAPI) {
  registerTools(pi);
}
