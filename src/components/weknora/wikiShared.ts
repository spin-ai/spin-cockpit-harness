import { renderMarkdown } from "../../markdown";

export type WikiPageSummary = {
  id: string; slug: string; title: string; summary: string; status: string;
  confidence?: string; updatedAt: number; citations?: number; backlinks?: number; claims?: number;
};
export type WikiPageFull = WikiPageSummary & {
  content?: string;
  backlinks?: { id: string; title: string; status?: string }[];
  citations?: { id: string; sourceId: string; quote?: string; locator?: string; source?: { id: string; title: string; kind?: string } }[];
  createdAt?: number;
};

export type PageType = "summary" | "entity" | "concept" | "synthesis" | "comparison";
export const PAGE_TYPES: { id: PageType; label: string; color: string; icon: string }[] = [
  { id: "summary", label: "摘要", color: "#0052d9", icon: "file" },
  { id: "entity", label: "实体", color: "#2ba471", icon: "catalog" },
  { id: "concept", label: "概念", color: "#e37318", icon: "catalog" },
  { id: "synthesis", label: "综述", color: "#0594fa", icon: "file" },
  { id: "comparison", label: "对比", color: "#d54941", icon: "file" },
];
export const TYPE_LABEL: Record<string, string> = Object.fromEntries(PAGE_TYPES.map((t) => [t.id, t.label]));
export const TYPE_COLOR: Record<string, string> = Object.fromEntries(PAGE_TYPES.map((t) => [t.id, t.color]));
export const typeIcon = (type: string) => PAGE_TYPES.find((t) => t.id === type)?.icon || "file";

export type WikiMeta = { type?: PageType; folder?: string; aliases?: string[]; kb?: string };
export type WikiFolder = { id: string; name: string; parent: string; type: PageType };

const META_KEY = "weknora_wiki_meta_v1";
const FOLDER_KEY = "weknora_wiki_folders_v1";
const ISSUE_IGNORE_KEY = "weknora_wiki_issue_ignored_v1";

export function loadWikiMeta(): Record<string, WikiMeta> {
  try { return JSON.parse(localStorage.getItem(META_KEY) || "{}") || {}; } catch { return {}; }
}
export function saveWikiMeta(meta: Record<string, WikiMeta>) {
  try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* ignore */ }
}
export function loadWikiFolders(): WikiFolder[] {
  try { const v = JSON.parse(localStorage.getItem(FOLDER_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function saveWikiFolders(folders: WikiFolder[]) {
  try { localStorage.setItem(FOLDER_KEY, JSON.stringify(folders)); } catch { /* ignore */ }
}
export function loadIgnoredIssues(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(ISSUE_IGNORE_KEY) || "[]") || []); } catch { return new Set(); }
}
export function saveIgnoredIssues(set: Set<string>) {
  try { localStorage.setItem(ISSUE_IGNORE_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
}

export function derivePageType(page: { title: string; summary?: string; content?: string }): PageType {
  const title = String(page.title || "");
  const text = `${title}\n${page.summary || ""}\n${page.content || ""}`.toLowerCase();
  if (/wiki\s*索引|知识库索引|^索引$/.test(title.toLowerCase())) return "summary";
  if (/对比|比较|\bvs\b|\bversus\b/.test(text)) return "comparison";
  if (/概念|定义|什么是|原理/.test(text)) return "concept";
  if (/综述|综合|总结|方案|复盘|概览/.test(text)) return "synthesis";
  return "entity";
}

export function metaOf(page: WikiPageSummary | WikiPageFull, store: Record<string, WikiMeta>): Required<Pick<WikiMeta, "type" | "folder" | "aliases" | "kb">> {
  const m = store[page.id] || {};
  return {
    type: m.type || derivePageType(page),
    folder: m.folder || "",
    aliases: Array.isArray(m.aliases) ? m.aliases : [],
    kb: m.kb || "default",
  };
}

export function slugify(text: string) {
  return String(text || "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^\w\u4e00-\u9fa5-]+/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "") || "page";
}

export function stripDuplicateLeadingTitle(content: string, title?: string): string {
  if (!content || !title) return content;
  const lines = content.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length) return content;
  const m = lines[i].match(/^#\s+(.+?)\s*$/);
  if (!m) return content;
  const heading = m[1].trim();
  const pageTitle = title.trim();
  if (heading.toLowerCase() !== pageTitle.toLowerCase()) return content;
  i++;
  while (i < lines.length && lines[i].trim() === "") i++;
  return lines.slice(i).join("\n");
}

export function wikiLinkHtml(content: string, resolve: (target: string) => string): string {
  const marked = String(content || "").replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, label?: string) => {
    const slug = resolve(target.trim());
    return `<a href="#wiki:${slug}" class="wiki-content-link" data-wiki-link="${slug}">${label || target}</a>`;
  });
  return renderMarkdown(marked);
}

export function formatWikiDate(ms?: number) {
  if (!ms) return "--";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "--";
  const y = d.getFullYear();
  const M = String(d.getMonth() + 1).padStart(2, "0");
  const D = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${M}-${D} ${h}:${m}`;
}

export function guessSlugForTitle(title: string) {
  return slugify(title);
}

export function pageStatusLabel(status?: string) {
  return status === "reviewed" ? "已审核" : status === "stale" ? "已过期" : status === "draft" ? "草稿" : status || "";
}
