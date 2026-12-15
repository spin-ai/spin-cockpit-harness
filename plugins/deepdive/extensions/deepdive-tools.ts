/**
 * DeepDive pi extension: web_search / web_fetch.
 *
 * DeepDive 的上游 skill 面向上帝视角的 WebSearch/WebFetch；pi 默认没有网页工具，
 * 这个扩展把两个工具补上：
 *  - web_search：优先用环境变量里的搜索 API key（Brave / Tavily / Exa / Firecrawl），
 *    没有 key 时回落 DuckDuckGo HTML；
 *  - web_fetch：抓取 URL，HTML 粗转纯文本（保留标题/段落/链接文本），限制长度。
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const MAX_FETCH_CHARS = 24000;

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)));
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
      .replace(/<svg[\s\S]*?<\/svg>/gi, "")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type SearchHit = { title: string; url: string; snippet: string };

async function searchBrave(query: string, count: number, key: string): Promise<SearchHit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const res = await fetch(url, { headers: { accept: "application/json", "x-subscription-token": key } });
  if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
  const data = await res.json() as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
  return (data.web?.results || []).map((r) => ({ title: String(r.title || ""), url: String(r.url || ""), snippet: String(r.description || "") }));
}

async function searchTavily(query: string, count: number, key: string): Promise<SearchHit[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: key, query, max_results: count }),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = await res.json() as { results?: { title?: string; url?: string; content?: string }[] };
  return (data.results || []).map((r) => ({ title: String(r.title || ""), url: String(r.url || ""), snippet: String(r.content || "") }));
}

async function searchExa(query: string, count: number, key: string): Promise<SearchHit[]> {
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify({ query, numResults: count, contents: { text: { maxCharacters: 500 } } }),
  });
  if (!res.ok) throw new Error(`Exa HTTP ${res.status}`);
  const data = await res.json() as { results?: { title?: string; url?: string; text?: string }[] };
  return (data.results || []).map((r) => ({ title: String(r.title || ""), url: String(r.url || ""), snippet: String(r.text || "") }));
}

async function searchFirecrawl(query: string, count: number, key: string): Promise<SearchHit[]> {
  const res = await fetch("https://api.firecrawl.dev/v1/search", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, limit: count }),
  });
  if (!res.ok) throw new Error(`Firecrawl HTTP ${res.status}`);
  const data = await res.json() as { data?: { title?: string; url?: string; description?: string }[] };
  return (data.data || []).map((r) => ({ title: String(r.title || ""), url: String(r.url || ""), snippet: String(r.description || "") }));
}

async function searchDuckDuckGo(query: string, count: number): Promise<SearchHit[]> {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; CockpitDeepDive/0.1)" },
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  const hits: SearchHit[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*result__body[^"]*"/i).slice(1);
  for (const block of blocks) {
    if (hits.length >= count) break;
    const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!a) continue;
    const href = decodeEntities(a[1]);
    const url = /uddg=([^&]+)/.exec(href) ? decodeURIComponent(/uddg=([^&]+)/.exec(href)![1]) : href;
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    hits.push({
      title: htmlToText(a[2]).slice(0, 200),
      url,
      snippet: snippetMatch ? htmlToText(snippetMatch[1]).slice(0, 400) : "",
    });
  }
  return hits;
}

async function webSearch(query: string, count: number): Promise<{ engine: string; hits: SearchHit[] }> {
  const env = process.env;
  if (env.BRAVE_SEARCH_API_KEY) return { engine: "brave", hits: await searchBrave(query, count, env.BRAVE_SEARCH_API_KEY) };
  if (env.TAVILY_API_KEY) return { engine: "tavily", hits: await searchTavily(query, count, env.TAVILY_API_KEY) };
  if (env.EXA_API_KEY) return { engine: "exa", hits: await searchExa(query, count, env.EXA_API_KEY) };
  if (env.FIRECRAWL_API_KEY) return { engine: "firecrawl", hits: await searchFirecrawl(query, count, env.FIRECRAWL_API_KEY) };
  return { engine: "duckduckgo", hits: await searchDuckDuckGo(query, count) };
}

export default function deepdiveTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description: "Search the web and return titles, URLs and snippets. Uses Brave/Tavily/Exa/Firecrawl when a key is set in env, otherwise DuckDuckGo HTML.",
    promptSnippet: "Search the web (title / url / snippet)",
    promptGuidelines: ["Use web_search for web-wide discovery and opposition checks; use web_fetch to read a chosen URL."],
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      count: Type.Optional(Type.Number({ description: "Number of results (default 8, max 15)" })),
    }),
    async execute(_toolCallId, params) {
      const count = Math.max(1, Math.min(15, Math.floor(Number(params.count || 8))));
      const { engine, hits } = await webSearch(params.query, count);
      const text = hits.length
        ? hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.snippet ? `\n   ${h.snippet}` : ""}`).join("\n\n")
        : `No results for: ${params.query}`;
      return {
        content: [{ type: "text", text: `[${engine}]\n${text}` }],
        details: { engine, hits },
      };
    },
  });

  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description: "Fetch a URL and return readable text (HTML scripts/styles stripped, capped).",
    promptSnippet: "Fetch a URL and extract readable text",
    promptGuidelines: ["Use web_fetch to read sources and extract verbatim quotes; note HTTP status and final URL."],
    parameters: Type.Object({
      url: Type.String({ description: "Absolute http(s) URL" }),
      maxChars: Type.Optional(Type.Number({ description: "Max characters to return (default 24000)" })),
    }),
    async execute(_toolCallId, params, signal) {
      const url = String(params.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw new Error("web_fetch requires an absolute http(s) URL");
      const maxChars = Math.max(500, Math.min(MAX_FETCH_CHARS, Math.floor(Number(params.maxChars || MAX_FETCH_CHARS))));
      const res = await fetch(url, {
        redirect: "follow",
        signal: signal ?? AbortSignal.timeout(30000),
        headers: { "user-agent": "Mozilla/5.0 (compatible; CockpitDeepDive/0.1)" },
      });
      const contentType = String(res.headers.get("content-type") || "");
      const raw = await res.text();
      const body = /text\/html|application\/xhtml/i.test(contentType) || /^\s*</.test(raw)
        ? htmlToText(raw)
        : raw.trim();
      const clipped = body.length > maxChars ? `${body.slice(0, maxChars)}\n\n[truncated ${body.length - maxChars} chars]` : body;
      return {
        content: [{ type: "text", text: `HTTP ${res.status} · ${res.url || url}\n\n${clipped}` }],
        details: { url, finalUrl: res.url, status: res.status, contentType, chars: body.length, truncated: body.length > maxChars },
        ...(res.ok ? {} : { isError: true }),
      };
    },
  });
}
