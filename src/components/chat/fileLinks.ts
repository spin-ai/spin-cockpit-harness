import { requestFilePreview } from "../../terminal-events";

export type FileLinkCtx = { root?: string; threadId?: string };
export type FileRef = { path: string; name: string; ext: string; line?: number };

export const ANALYTICS_FILE_EXT = new Set(["ymfig", "csv", "tsv", "parquet", "pq", "ndjson", "jsonl"]);
export const STDF_FILE_EXT = new Set(["stdf", "std"]);
export const BOARDVIEW_FILE_EXT = new Set(["brd", "dsn", "dcn"]);
const BOARDVIEW_PLUGIN_ID = "com.artcraft.board-view-craft";
export const PREVIEW_FILE_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "pdf", "stdf", "std",
  "md", "markdown", "txt", "log", "json", "xml", "yaml", "yml", "toml",
  "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "java",
  "sh", "zsh", "bash", "sql", "docx", "doc", "xlsx", "xls", "pptx", "ppt",
]);
export const IMAGE_FILE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);

/** 行内 code 里的本地文件路径 → 可点链接（`path`、`path:line`、`./path`） */
export function parseFileRef(raw: string): FileRef | null {
  let clean = String(raw || "").trim().replace(/^["'`]|["'`]$/g, "");
  if (!clean || /\s/.test(clean) || /^[a-z][a-z0-9+.-]*:\/\//i.test(clean) || clean.startsWith("~")) return null;
  let line: number | undefined;
  const lm = clean.match(/^(.*?):(\d+)(?::\d+)?$/);
  if (lm) { clean = lm[1]; line = Number(lm[2]); }
  clean = clean.replace(/^\.\//, "");
  if (!clean || clean === "." || clean === ".." || clean.endsWith("/") || clean.split("/").includes("..")) return null;
  const name = clean.split("/").filter(Boolean).pop() || "";
  const extMatch = name.match(/\.([A-Za-z0-9]{1,12})$/);
  if (!extMatch || !/^[^.\s/]/.test(name)) return null;
  const ext = extMatch[1].toLowerCase();
  if (!ANALYTICS_FILE_EXT.has(ext) && !PREVIEW_FILE_EXT.has(ext) && !BOARDVIEW_FILE_EXT.has(ext)) return null;
  return { path: clean, name, ext, line };
}

export function parseAnyFilePath(raw: string): FileRef | null {
  let clean = String(raw || "").trim().replace(/^["'`]|["'`]$/g, "");
  if (!clean || /\s/.test(clean) || /^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) return null;
  let line: number | undefined;
  const lm = clean.match(/^(.*?):(\d+)(?::\d+)?$/);
  if (lm) { clean = lm[1]; line = Number(lm[2]); }
  clean = clean.replace(/^\.\//, "");
  if (!clean || clean === "." || clean === ".." || clean.endsWith("/") || clean.split("/").includes("..")) return null;
  const name = clean.split("/").filter(Boolean).pop() || "";
  const extMatch = name.match(/\.([A-Za-z0-9]{1,12})$/);
  if (!extMatch || !/^[^.\s/]/.test(name)) return null;
  return { path: clean, name, ext: extMatch[1].toLowerCase(), line };
}

export async function openFileRef(ref: Pick<FileRef, "path" | "name" | "ext">, ctx: FileLinkCtx = {}) {
  if (ANALYTICS_FILE_EXT.has(ref.ext) || STDF_FILE_EXT.has(ref.ext) || BOARDVIEW_FILE_EXT.has(ref.ext)) {
    const stdf = STDF_FILE_EXT.has(ref.ext);
    const bvc = BOARDVIEW_FILE_EXT.has(ref.ext);
    try {
      const res = await window.harness.action("pluginOpenFile", {
        path: ref.path,
        pluginId: bvc ? BOARDVIEW_PLUGIN_ID : stdf ? "ai.cockpit.stdf" : "ai.cockpit.analytics",
        viewId: bvc ? "board-view-craft" : stdf ? "stdf" : "analytics",
        root: ctx.root || undefined,
        noCard: true,
      }) as { ok?: boolean };
      if (res?.ok === false) throw new Error("open failed");
      return;
    } catch {
      // 插件不可用时退回文件预览
    }
  }
  requestFilePreview({ rel: ref.path, name: ref.name, root: ctx.root || undefined });
}

function refsIn(text: string, accept: (ref: FileRef) => boolean): FileRef[] {
  const out: FileRef[] = [];
  const seen = new Set<string>();
  const re = /`([^`\n]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(text || "")))) {
    const ref = parseFileRef(m[1]);
    if (!ref || !accept(ref) || seen.has(ref.path)) continue;
    seen.add(ref.path);
    out.push(ref);
  }
  return out;
}

/** 消息正文里出现的 .ymfig 文件（去重，保持出现顺序） */
export function ymfigRefsIn(text: string): { path: string; name: string }[] {
  return refsIn(text, (r) => r.ext === "ymfig").map((r) => ({ path: r.path, name: r.name }));
}

/** 消息正文里出现的图片文件（去重，保持出现顺序） */
export function imageRefsIn(text: string): FileRef[] {
  return refsIn(text, (r) => IMAGE_FILE_EXT.has(r.ext));
}
