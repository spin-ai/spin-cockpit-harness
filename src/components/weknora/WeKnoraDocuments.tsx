import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { TIcon, WInput, WTextarea, WButton, WCheckbox, WTag, WSpin, WPopup, WModal, WSelect } from "./ui";
import { renderMarkdown } from "../../markdown";

type Act = (type: string, payload?: unknown) => Promise<any>;

export type RawDoc = {
  id: string; uri: string; title: string; parser?: string; engine?: string | null;
  pages_total?: number; status: string; indexed_at?: number; created_at?: number;
  tags?: string[]; folder_path?: string; error_text?: string; error_code?: string | null;
  index_mode?: string | null;
};
type Folder = { path: string; name: string; count?: number; created_at?: number };

type KTag = { id: string; name: string; color?: string };
type KCard = {
  id: string; file_name: string; original_file_name?: string; folder_path: string;
  file_type: string; file_size?: number; type: "file" | "url" | "manual";
  tags: KTag[]; parse_status: "pending" | "processing" | "finalizing" | "completed" | "failed" | "cancelled" | "draft";
  updated_at: number; created_at: number; description?: string; source?: string; channel?: string; raw: RawDoc;
};

const STATUS_TEXT: Record<KCard["parse_status"], string> = {
  pending: "排队中", processing: "解析中", finalizing: "解析中", completed: "已完成",
  failed: "失败", cancelled: "已取消", draft: "草稿",
};
const STATUS_THEME: Record<KCard["parse_status"], string> = {
  pending: "default", processing: "primary", finalizing: "primary", completed: "success",
  failed: "danger", cancelled: "default", draft: "warning",
};

const SOURCE_TYPE = (d: RawDoc): "file" | "url" | "manual" => {
  const uri = String(d.uri || "");
  if (/^https?:\/\//i.test(uri)) return "url";
  if (!uri || /^(text:|paste|manual)/i.test(uri) || d.parser === "manual" || d.parser === "text") return "manual";
  return "file";
};
const EXT_OF = (d: RawDoc) => {
  if (SOURCE_TYPE(d) === "url") return "url";
  if (SOURCE_TYPE(d) === "manual") return "md";
  const ext = (String(d.uri || "").toLowerCase().match(/\.([a-z0-9]+)(?:$|[?#])/) || [])[1];
  return ext || "txt";
};
const mapStatus = (s: string): KCard["parse_status"] => {
  if (s === "ready") return "completed";
  if (s === "failed") return "failed";
  if (s === "stale") return "draft";
  if (s === "queued") return "pending";
  if (s === "parsing") return "processing";
  if (s === "indexing" || s === "finalizing") return "finalizing";
  if (s === "deleted") return "cancelled";
  return "completed";
};
const mapDoc = (d: RawDoc): KCard => ({
  id: d.id, file_name: d.title || "未命名文档", original_file_name: d.title, folder_path: d.folder_path || "",
  file_type: EXT_OF(d), type: SOURCE_TYPE(d),
  tags: (d.tags || []).filter(Boolean).slice(0, 12).map((name) => ({ id: name, name })),
  parse_status: mapStatus(d.status), updated_at: Number(d.indexed_at || d.created_at || 0), created_at: Number(d.created_at || d.indexed_at || 0),
  description: "", source: d.uri || "", channel: SOURCE_TYPE(d) === "url" ? "web" : undefined, raw: d,
});

function formatDocTime(ms?: number) {
  if (!ms) return "--";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "--";
  const yy = String(d.getFullYear()).slice(2);
  const MM = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${yy}-${MM}-${dd} ${hh}:${mm}`;
}
function formatSize(bytes?: number) {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const fileKindOf = (ext: string) => {
  const e = ext.toLowerCase();
  if (["doc", "docx"].includes(e)) return "kind-file-word";
  if (["xls", "xlsx", "csv"].includes(e)) return "kind-file-excel";
  if (["ppt", "pptx"].includes(e)) return "kind-file-powerpoint";
  if (e === "pdf") return "kind-file-pdf";
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"].includes(e)) return "kind-image";
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(e)) return "kind-video";
  if (["mp3", "wav", "m4a", "flac"].includes(e)) return "kind-sound";
  if (["js", "ts", "py", "go", "rs", "json", "html", "css", "md"].includes(e)) return "kind-code";
  return "kind-file";
};
function DocFileIcon({ item }: { item: KCard }) {
  const kind = fileKindOf(item.file_type);
  return (
    <span className={`document-source-icon${item.type === "url" ? " document-source-icon--url" : ""}`} title={`${item.file_type.toUpperCase()}${item.file_size ? ` · ${formatSize(item.file_size)}` : ""}`}>
      <svg viewBox="0 0 32 38" className={kind} aria-hidden="true">
        <path d="M4 2h16l8 8v24a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" fill="currentColor" fillOpacity=".14" stroke="currentColor" strokeWidth="1.4" />
        <path d="M20 2v8h8" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M9 22h12M9 26h9M9 18h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity=".65" fill="none" />
      </svg>
    </span>
  );
}

const SORT_GROUPS = [
  { key: "updatedTime", label: "更新时间", description: "按文件最近发生变化的时间排序", options: [[ "updated_desc", "最近更新" ], [ "updated_asc", "最早更新" ]] },
  { key: "createdTime", label: "上传/创建时间", description: "默认选项。查看新加入或最早积累的资料", options: [[ "created_desc", "最新上传" ], [ "created_asc", "最早上传" ]] },
  { key: "fileName", label: "文件名称", description: "快速寻找明确知道名称的文件", options: [[ "name_asc", "A–Z" ], [ "name_desc", "Z–A" ]] },
] as const;
const SORT_LABEL = Object.fromEntries(SORT_GROUPS.flatMap((g) => g.options.map(([v, l]) => [v, l]))) as Record<string, string>;

/* ------------------------------------------------------------------ */
export function WeKnoraDocuments({ act, kb = "default", kbName, otherKbs = [], openRequest }: {
  act: Act;
  kb?: string;
  kbName?: string;
  otherKbs?: { id: string; name: string }[];
  openRequest?: { id: string; n: number } | null;
}) {
  const [docs, setDocs] = useState<KCard[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [folder, setFolder] = useState("");
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set([""]));
  const [renameFolder, setRenameFolder] = useState<{ path: string; value: string } | null>(null);

  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterType, setFilterType] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterSource, setFilterSource] = useState("");
  const [updatedFrom, setUpdatedFrom] = useState("");
  const [updatedTo, setUpdatedTo] = useState("");
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [tagSearch, setTagSearch] = useState("");

  const [sort, setSort] = useState("created_desc");
  const [sortOpen, setSortOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmAction, setConfirmAction] = useState<{ title: string; body: string; confirm: string; danger?: boolean; run: () => void } | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState("");
  const [manualText, setManualText] = useState("");
  const [moveDialog, setMoveDialog] = useState<{ ids: string[]; path: string } | null>(null);
  const [moveKbDialog, setMoveKbDialog] = useState<{ ids: string[]; kb: string } | null>(null);
  const [tagDialog, setTagDialog] = useState<{ ids: string[]; tags: Set<string>; add: string } | null>(null);
  const [tagEdit, setTagEdit] = useState<{ doc: KCard; tags: Set<string>; add: string } | null>(null);
  const [drawerDoc, setDrawerDoc] = useState<KCard | null>(null);
  const [hoverCard, setHoverCard] = useState<{ item: KCard; x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const fail = (e: unknown) => setError(String((e as Error)?.message || e || "操作失败"));

  const load = useCallback(async () => {
    try {
      const [list, fl] = await Promise.all([
        act("knowledgeList", { limit: 500, kb: kb || "default" }),
        act("knowledgeFolders", { kb: kb || "default" }).catch(() => []),
      ]);
      setDocs((Array.isArray(list) ? list : []).map(mapDoc));
      setFolders(Array.isArray(fl) ? fl : []);
      if (fl && fl.length) {
        setExpanded((prev) => {
          const next = new Set(prev);
          for (const f of fl) if (!String(f.path).includes("/")) next.add(f.path);
          return next;
        });
      }
    } catch (e) { fail(e); } finally { setLoading(false); }
  }, [act, kb]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!openRequest?.id || !docs.length) return;
    const found = docs.find((d) => d.id === openRequest.id || d.file_name === openRequest.id);
    if (found) setDrawerDoc(found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.n, docs.length]);

  /* ---------- folder tree ---------- */
  const treeRows = useMemo(() => {
    const byPath = new Map<string, Folder>();
    for (const f of folders) {
      const p = String(f.path || "").replace(/^\/+|\/+$/g, "");
      if (p) byPath.set(p, { ...f, path: p, name: p.split("/").pop() || p });
    }
    for (const d of docs) {
      const p = d.folder_path.replace(/^\/+|\/+$/g, "");
      if (p && !byPath.has(p)) byPath.set(p, { path: p, name: p.split("/").pop() || p, count: 0 });
    }
    const all = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
    const totalOf = (path: string) => docs.filter((d) => d.folder_path === path || d.folder_path.startsWith(`${path}/`)).length;
    const directOf = (path: string) => docs.filter((d) => d.folder_path === path).length;
    const rows: { path: string; name: string; depth: number; direct: number; total: number; hasChildren: boolean }[] = [];
    const walk = (parent: string, depth: number) => {
      for (const f of all) {
        const parentOf = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
        if (parentOf !== parent) continue;
        const hasChildren = all.some((x) => x.path.startsWith(`${f.path}/`) && !x.path.slice(f.path.length + 1).includes("/"));
        rows.push({ path: f.path, name: f.name, depth, direct: directOf(f.path), total: totalOf(f.path), hasChildren });
        if (expanded.has(f.path)) walk(f.path, depth + 1);
      }
    };
    if (expanded.has("")) walk("", 0);
    return { rows, all: all.map((f) => f.path), totalOf, directOf };
  }, [docs, folders, expanded]);

  const childFolders = useMemo(() => {
    return treeRows.all
      .filter((p) => {
        const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
        return parent === folder;
      })
      .map((p) => ({ path: p, name: p.split("/").pop() || p, total_count: treeRows.totalOf(p), document_count: treeRows.directOf(p) }));
  }, [treeRows, folder]);

  const allTags = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs) for (const t of d.tags) m.set(t.name, (m.get(t.name) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ id: name, name, count }));
  }, [docs]);

  const activeFilterCount = [filterType, filterStatus, filterSource, updatedFrom, updatedTo].filter(Boolean).length + selectedTags.size;
  const isFiltering = Boolean(query.trim() || activeFilterCount);

  const visibleDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = docs;
    if (folder) list = list.filter((d) => (isFiltering ? d.folder_path === folder || d.folder_path.startsWith(`${folder}/`) : d.folder_path === folder));
    else if (!isFiltering) list = list.filter((d) => !d.folder_path);
    if (q) list = list.filter((d) => `${d.file_name} ${d.original_file_name || ""} ${d.source || ""}`.toLowerCase().includes(q));
    if (filterType) list = list.filter((d) => {
      const e = d.file_type.toLowerCase();
      if (filterType === "pdf") return e === "pdf";
      if (filterType === "word") return ["doc", "docx"].includes(e);
      if (filterType === "excel") return ["xls", "xlsx", "csv"].includes(e);
      if (filterType === "ppt") return ["ppt", "pptx"].includes(e);
      if (filterType === "text") return ["md", "txt", "markdown", "json", "html"].includes(e);
      if (filterType === "image") return ["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(e);
      if (filterType === "url") return d.type === "url";
      return true;
    });
    if (filterStatus) list = list.filter((d) => d.parse_status === filterStatus);
    if (filterSource) list = list.filter((d) => d.type === filterSource);
    if (updatedFrom) { const t = new Date(`${updatedFrom}T00:00:00`).getTime(); list = list.filter((d) => d.updated_at >= t); }
    if (updatedTo) { const t = new Date(`${updatedTo}T23:59:59`).getTime(); list = list.filter((d) => d.updated_at <= t); }
    if (selectedTags.size) list = list.filter((d) => d.tags.some((t) => selectedTags.has(t.name)));
    const sorted = [...list];
    if (sort === "updated_desc") sorted.sort((a, b) => b.updated_at - a.updated_at);
    else if (sort === "updated_asc") sorted.sort((a, b) => a.updated_at - b.updated_at);
    else if (sort === "created_desc") sorted.sort((a, b) => b.created_at - a.created_at);
    else if (sort === "created_asc") sorted.sort((a, b) => a.created_at - b.created_at);
    else if (sort === "name_asc") sorted.sort((a, b) => a.file_name.localeCompare(b.file_name, "zh-Hans-CN"));
    else if (sort === "name_desc") sorted.sort((a, b) => b.file_name.localeCompare(a.file_name, "zh-Hans-CN"));
    return sorted;
  }, [docs, folder, isFiltering, query, filterType, filterStatus, filterSource, updatedFrom, updatedTo, selectedTags, sort]);

  const showFolderTree = treeRows.all.length > 0;
  const folderEmpty = visibleDocs.length === 0;
  const selectedCount = selected.size;

  /* ---------- actions ---------- */
  const toggleSelected = (id: string, shiftKey?: boolean, idx?: number, lastIdx?: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (shiftKey && idx != null && lastIdx != null && lastIdx >= 0) {
        const [s, e] = idx < lastIdx ? [idx, lastIdx] : [lastIdx, idx];
        for (let i = s; i <= e; i++) next.add(visibleDocs[i].id);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const clearSelection = () => { setSelected(new Set()); setBatchMode(false); };

  const selectAll = () => {
    if (selectedCount === visibleDocs.length) setSelected(new Set());
    else setSelected(new Set(visibleDocs.map((d) => d.id)));
  };

  const ingestUrl = async () => {
    if (!/^https?:\/\//i.test(urlValue.trim())) { setError("请输入 http(s) 网页链接"); return; }
    setBusy("url"); try { await act("knowledgeIngestUrl", { url: urlValue.trim(), kb: kb || "default" }); setUrlOpen(false); setUrlValue(""); await load(); setNotice("网页已导入"); } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const createManual = async () => {
    if (!manualText.trim()) return;
    setBusy("manual");
    try { await act("knowledgeIngestText", { title: manualTitle.trim() || "未命名文档", text: manualText, kb: kb || "default" }); setManualOpen(false); setManualTitle(""); setManualText(""); await load(); setNotice("文档已创建"); }
    catch (e) { fail(e); } finally { setBusy(""); }
  };
  const reparse = async (ids: string[]) => {
    setBusy("reparse");
    try {
      if (ids.length === 1) await act("knowledgeReparse", { id: ids[0] });
      else await act("knowledgeBatchUpdate", { ids, action: "reparse" });
      await load(); setNotice(ids.length > 1 ? `已提交重建 ${ids.length} 个文档` : "已提交重建");
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const removeDocs = async (ids: string[]) => {
    setBusy("delete");
    try {
      if (ids.length === 1) await act("knowledgeRemove", { id: ids[0] });
      else await act("knowledgeBatchUpdate", { ids, action: "delete" });
      clearSelection(); await load(); setNotice("文档已删除");
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const downloadDoc = async (doc: KCard) => {
    setBusy("download");
    try { const res = await act("knowledgeExport", { id: doc.id, format: "original" }); if (res?.path) setNotice(`已导出 ${res.path}`); }
    catch (e) { fail(e); } finally { setBusy(""); }
  };
  const batchDownload = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    setBusy("download");
    try {
      for (const id of ids) await act("knowledgeExport", { id, format: "original" });
      setNotice(`已导出 ${ids.length} 个文档`);
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const moveDocs = async (ids: string[], folderPath: string) => {
    setBusy("move");
    try {
      if (ids.length === 1) await act("knowledgeDocMove", { id: ids[0], folderPath, kb: kb || "default" });
      else await act("knowledgeBatchUpdate", { ids, action: "move", folderPath, kb: kb || "default" });
      setMoveDialog(null); clearSelection(); await load(); setNotice("已移动");
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const moveDocsToKb = async (ids: string[], targetKb: string) => {
    if (!targetKb) return;
    setBusy("moveKb");
    try {
      for (const id of ids) await act("knowledgeDocMoveKb", { id, kb: targetKb });
      setMoveKbDialog(null); clearSelection(); await load(); setNotice("已移动到其它知识库");
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const saveTags = async (ids: string[], tags: string[]) => {
    setBusy("tags");
    try {
      if (ids.length === 1) await act("knowledgeTags", { id: ids[0], tags });
      else await act("knowledgeBatchUpdate", { ids, action: "tags", tags });
      setTagDialog(null); setTagEdit(null); clearSelection(); await load(); setNotice("标签已更新");
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const renameFolderSave = async () => {
    if (!renameFolder) return;
    const name = renameFolder.value.trim();
    if (!name) { setRenameFolder(null); return; }
    const oldPath = renameFolder.path;
    const parent = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
    const next = parent ? `${parent}/${name}` : name;
    setRenameFolder(null);
    if (next === oldPath) return;
    try { await act("knowledgeFolderRename", { from: oldPath, to: next, kb: kb || "default" }); await load(); setNotice("文件夹已重命名"); }
    catch (e) { fail(e); }
  };
  const openDoc = (doc: KCard) => {
    if (batchMode) { toggleSelected(doc.id); return; }
    setDrawerDoc(doc);
  };
  const clearFilters = () => { setFilterType(""); setFilterStatus(""); setFilterSource(""); setUpdatedFrom(""); setUpdatedTo(""); setSelectedTags(new Set()); setTagSearch(""); };
  const folderBreadcrumbs = folder ? folder.split("/").map((name, i, arr) => ({ name, path: arr.slice(0, i + 1).join("/") })) : [];

  const hoverEnter = (e: React.MouseEvent, item: KCard) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      const x = Math.min(window.innerWidth - 370, rect.right + 12);
      const y = Math.min(window.innerHeight - 320, Math.max(10, rect.top));
      setHoverCard({ item, x, y });
    }, 650);
  };
  const hoverLeave = () => { if (hoverTimer.current) window.clearTimeout(hoverTimer.current); setHoverCard(null); };

  const rootLabel = kbName || "默认知识库";

  const renderCardMenu = (item: KCard) => {
    const smallMenu = (fn: () => void) => () => { fn(); };
    return (
      <div className="card-menu wk-card-menu">
        <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => setTagEdit({ doc: item, tags: new Set(item.tags.map((t) => t.name)), add: "" }))}>
          <TIcon name="tag" className="icon" size={16} /><span>编辑标签</span>
        </button>
        {item.type !== "url" && (
          <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => void downloadDoc(item))}>
            <TIcon name="download" className="icon" size={16} /><span>下载</span>
          </button>
        )}
        {item.type === "manual" && (
          <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => setDrawerDoc(item))}>
            <TIcon name="edit" className="icon" size={16} /><span>编辑文档</span>
          </button>
        )}
        {item.parse_status !== "completed" && (
          <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => setConfirmAction({ title: "重建知识", body: `确认重建「${item.file_name}」？解析结果与摘要将重新生成。`, confirm: "确认", run: () => void reparse([item.id]) }))}>
            <TIcon name="refresh" className="icon" size={16} /><span>重建知识</span>
          </button>
        )}
        <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => setMoveDialog({ ids: [item.id], path: item.folder_path }))}>
          <TIcon name="folder" className="icon" size={16} /><span>移动到目录</span>
        </button>
        <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => { if (!otherKbs.length) { setNotice("当前没有其它知识库"); return; } setMoveKbDialog({ ids: [item.id], kb: otherKbs[0].id }); })}>
          <TIcon name="swap" className="icon" size={16} /><span>移动到...</span>
        </button>
        <button type="button" className="card-menu-item doc-action-menu-item" onClick={smallMenu(() => { setSelected(new Set([item.id])); setBatchMode(true); })}>
          <TIcon name="queue" className="icon" size={16} /><span>批量管理</span>
        </button>
        <button type="button" className="card-menu-item doc-action-menu-item danger" onClick={smallMenu(() => setConfirmAction({ title: "删除文档", body: `确认删除「${item.file_name}」？引用它的 Wiki 页面会标记为过期。`, confirm: "删除", danger: true, run: () => void removeDocs([item.id]) }))}>
          <TIcon name="delete" className="icon" size={16} /><span>删除文档</span>
        </button>
      </div>
    );
  };

  const renderCardList = (items: KCard[]) => (
    <div className="doc-card-list doc-card-list-animated">
      {items.map((item, index) => (
        <div key={item.id} className={`knowledge-card${selected.has(item.id) ? " is-selected" : ""}${batchMode ? " batch-mode" : ""}`} data-select-id={item.id}
          onClick={() => openDoc(item)} onMouseEnter={(e) => hoverEnter(e, item)} onMouseLeave={hoverLeave}>
          <div className="card-content">
            <div className="card-content-nav">
              <div className="card-file-icon" title={[item.file_type.toUpperCase(), formatSize(item.file_size)].filter(Boolean).join(" · ")}>
                <DocFileIcon item={item} />
              </div>
              <button type="button" className="card-content-title" title={item.file_name} onClick={(e) => { e.stopPropagation(); openDoc(item); }}>{item.file_name}</button>
              {batchMode ? (
                <div className="card-nav-check" onClick={(e) => e.stopPropagation()}>
                  <WCheckbox checked={selected.has(item.id)} onChange={() => toggleSelected(item.id, false, index, -1)} />
                </div>
              ) : (
                <WPopup className="card-more" open={false} onClose={() => {}} anchor={<></>}>
                  {null}
                </WPopup>
              )}
            </div>
            <div className="card-preview">
              {item.parse_status === "processing" || item.parse_status === "pending" || item.parse_status === "finalizing" ? (
                <div className="card-analyze card-analyze-trace">
                  <WSpin size={14} /><span className="card-analyze-txt card-analyze-trace-link">{STATUS_TEXT[item.parse_status]}</span>
                </div>
              ) : item.parse_status === "failed" ? (
                <div className="card-analyze failure card-analyze-trace">
                  <TIcon name="close-circle" className="card-analyze-loading failure" size={14} />
                  <span className="card-analyze-txt failure card-analyze-trace-link" title={item.raw.error_text || "解析失败"}>解析失败</span>
                </div>
              ) : item.parse_status === "draft" ? (
                <div className="card-draft"><WTag theme="warning" variant="light-outline">草稿</WTag><span className="card-draft-tip">暂存内容，未参与检索</span></div>
              ) : item.parse_status === "cancelled" ? (
                <div className="card-analyze card-cancelled"><TIcon name="stop-circle" size={14} /><span>已取消</span></div>
              ) : (
                <div className={`card-content-txt${item.description ? "" : " is-empty"}`}>{item.description || "暂无文档摘要"}</div>
              )}
            </div>
          </div>
          <div className="card-bottom">
            <div className="card-tags">
              {item.tags.length > 0 ? (
                <>
                  <button type="button" className="card-tag-chip" title={item.tags[0].name}>{item.tags[0].name}</button>
                  {item.tags.length > 1 && <button type="button" className="card-tag-overflow" title={item.tags.slice(1).map((t) => t.name).join("、")}>+{item.tags.length - 1}</button>}
                </>
              ) : (
                <button type="button" className="card-tag-add" onClick={(e) => { e.stopPropagation(); setTagEdit({ doc: item, tags: new Set(), add: "" }); }}><TIcon name="add" size={12} />添加标签</button>
              )}
            </div>
            <span className="card-time" title="更新时间">{formatDocTime(item.updated_at)}</span>
          </div>
        </div>
      ))}
    </div>
  );

  /* card menu state must be per-card, so keep it controlled here */
  const [menuId, setMenuId] = useState<string | null>(null);

  const renderCards = (items: KCard[]) => (
    <div className="doc-card-list doc-card-list-animated">
      {items.map((item, index) => (
        <div key={item.id} className={`knowledge-card${selected.has(item.id) ? " is-selected" : ""}${batchMode ? " batch-mode" : ""}`} data-select-id={item.id}
          onClick={() => openDoc(item)} onMouseEnter={(e) => hoverEnter(e, item)} onMouseLeave={hoverLeave}>
          <div className="card-content">
            <div className="card-content-nav">
              <div className="card-file-icon" title={[item.file_type.toUpperCase(), formatSize(item.file_size)].filter(Boolean).join(" · ")}>
                <DocFileIcon item={item} />
              </div>
              <button type="button" className="card-content-title" title={item.file_name} onClick={(e) => { e.stopPropagation(); openDoc(item); }}>{item.file_name}</button>
              {batchMode ? (
                <div className="card-nav-check" onClick={(e) => e.stopPropagation()}>
                  <WCheckbox checked={selected.has(item.id)} onChange={() => toggleSelected(item.id, false, index, -1)} />
                </div>
              ) : (
                <WPopup className="card-more" open={menuId === item.id} onClose={() => setMenuId(null)}
                  anchor={<button type="button" className={`more-wrap${menuId === item.id ? " active-more" : ""}`} aria-label={`${item.file_name} · 操作`} aria-expanded={menuId === item.id} onClick={(e) => { e.stopPropagation(); setMenuId(menuId === item.id ? null : item.id); }}><TIcon name="more" size={16} /></button>}>
                  {renderCardMenu(item)}
                </WPopup>
              )}
            </div>
            <div className="card-preview">
              {item.parse_status === "processing" || item.parse_status === "pending" || item.parse_status === "finalizing" ? (
                <div className="card-analyze card-analyze-trace">
                  <WSpin size={14} /><span className="card-analyze-txt card-analyze-trace-link">{STATUS_TEXT[item.parse_status]}</span>
                </div>
              ) : item.parse_status === "failed" ? (
                <div className="card-analyze failure card-analyze-trace">
                  <TIcon name="close-circle" className="card-analyze-loading failure" size={14} />
                  <span className="card-analyze-txt failure card-analyze-trace-link" title={item.raw.error_text || "解析失败"}>解析失败</span>
                </div>
              ) : item.parse_status === "draft" ? (
                <div className="card-draft"><WTag theme="warning" variant="light-outline">草稿</WTag><span className="card-draft-tip">暂存内容，未参与检索</span></div>
              ) : item.parse_status === "cancelled" ? (
                <div className="card-analyze card-cancelled"><TIcon name="stop-circle" size={14} /><span>已取消</span></div>
              ) : (
                <div className={`card-content-txt${item.description ? "" : " is-empty"}`}>{item.description || "暂无文档摘要"}</div>
              )}
            </div>
          </div>
          <div className="card-bottom">
            <div className="card-tags">
              {item.tags.length > 0 ? (
                <>
                  <button type="button" className="card-tag-chip" title={item.tags[0].name}>{item.tags[0].name}</button>
                  {item.tags.length > 1 && <button type="button" className="card-tag-overflow" title={item.tags.slice(1).map((t) => t.name).join("、")}>+{item.tags.length - 1}</button>}
                </>
              ) : (
                <button type="button" className="card-tag-add" onClick={(e) => { e.stopPropagation(); setTagEdit({ doc: item, tags: new Set(), add: "" }); }}><TIcon name="add" size={12} />添加标签</button>
              )}
            </div>
            <span className="card-time" title="更新时间">{formatDocTime(item.updated_at)}</span>
          </div>
        </div>
      ))}
    </div>
  );
  void renderCardList;

  const renderList = (items: KCard[]) => (
    <div className="doc-list-view">
      <div className="doc-list-header" role="row">
        <div className="cell cell-check" role="columnheader"><WCheckbox checked={items.length > 0 && items.every((d) => selected.has(d.id))} onChange={() => selectAll()} /></div>
        <div className="cell cell-name" role="columnheader">文件名</div>
        <div className="cell cell-tags" role="columnheader">标签</div>
        <div className="cell cell-status" role="columnheader">状态</div>
        <div className="cell cell-actions" role="columnheader" />
      </div>
      <div className="doc-list-body" role="rowgroup">
        {items.map((item, index) => (
          <div key={item.id} className={`doc-list-row${selected.has(item.id) ? " selected" : ""}`} role="row" data-select-id={item.id} onClick={() => openDoc(item)}>
            <div className="cell cell-check" role="cell" onClick={(e) => e.stopPropagation()}>
              <WCheckbox checked={selected.has(item.id)} onChange={() => toggleSelected(item.id, false, index, -1)} />
            </div>
            <div className="cell cell-name" role="cell">
              <span className="row-file-icon-wrap"><DocFileIcon item={item} /></span>
              <div className="row-file-text">
                <div className="row-title-line"><button type="button" className="row-file-name" onClick={(e) => { e.stopPropagation(); openDoc(item); }}>{item.file_name}</button></div>
                <span className="row-file-meta">
                  <TIcon name={item.type === "url" ? "link" : item.type === "manual" ? "edit" : "upload"} size={12} />
                  <span>{item.type === "url" ? "网页" : item.type === "manual" ? "手动" : "上传"}</span>
                  <span className="meta-sep">·</span>
                  <span>{formatDocTime(item.updated_at)}</span>
                </span>
              </div>
            </div>
            <div className="cell cell-tags" role="cell" onClick={(e) => e.stopPropagation()}>
              <div className="row-tags">
                {item.tags.slice(0, 5).map((t) => <button key={t.name} type="button" className="row-tag" title={t.name}>{t.name}</button>)}
                {item.tags.length === 0 && <button type="button" className="row-tag-add" onClick={() => setTagEdit({ doc: item, tags: new Set(), add: "" })}><TIcon name="add" size={12} />添加标签</button>}
              </div>
            </div>
            <div className="cell cell-status" role="cell"><WTag theme={STATUS_THEME[item.parse_status] as any} variant="light-outline">{STATUS_TEXT[item.parse_status]}</WTag></div>
            <div className="cell cell-actions" role="cell" onClick={(e) => e.stopPropagation()}>
              <WPopup className="card-more" open={menuId === item.id} onClose={() => setMenuId(null)}
                anchor={<button type="button" className="row-more-btn" aria-label={`${item.file_name} · 操作`} onClick={() => setMenuId(menuId === item.id ? null : item.id)}><TIcon name="more" size={16} /></button>}>
                {renderCardMenu(item)}
              </WPopup>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const filterTagOptions = allTags.filter((t) => !tagSearch.trim() || t.name.toLowerCase().includes(tagSearch.trim().toLowerCase()));

  return (
    <>
      {error && <div className="kb-page-notice is-error"><span className="ellipsis">{error}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setError("")}><TIcon name="close" size={14} /></button></div>}
      {notice && <div className="kb-page-notice"><span className="ellipsis">{notice}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setNotice("")}><TIcon name="close" size={14} /></button></div>}
      <div className="knowledge-main">
        {showFolderTree && (        <aside className={`kb-folder-tree${treeCollapsed ? " is-collapsed" : ""}`} aria-label="目录">
          <div className="kb-folder-tree__header">
            {!treeCollapsed ? (
              <>
                <span className="kb-folder-tree__title">目录</span>
                <span className="kb-folder-tree__total" title={`共 ${docs.length} 个文档`}>共 {docs.length} 个文档</span>
                <button type="button" className="kb-folder-tree__icon-btn" title="收起目录" aria-label="收起目录" onClick={() => setTreeCollapsed(true)}><TIcon name="chevron-left-double" size={15} /></button>
              </>
            ) : (
              <button type="button" className="kb-folder-tree__icon-btn" title="展开目录" aria-label="展开目录" onClick={() => setTreeCollapsed(false)}><TIcon name="chevron-right-double" size={15} /></button>
            )}
          </div>
          {!treeCollapsed && (
            <div className="kb-folder-tree__body">
              {loading ? (
                [1, 2, 3, 4, 5].map((n) => <div key={n} className="kb-folder-tree__skeleton"><div className="t-skeleton__col t-skeleton--animation-gradient" style={{ height: 16, width: "100%" }} /></div>)
              ) : (
                <>
                  <div className={`kb-folder-row is-root${folder === "" ? " active" : ""}`} style={{ "--kb-folder-depth": 0 } as CSSProperties} title="知识库根目录，未归入子文件夹的文档在此"
                    role="button" tabIndex={0} onClick={() => setFolder("")} onKeyDown={(e) => { if (e.key === "Enter") setFolder(""); }}>
                    <span className="kb-folder-row__toggle-placeholder" aria-hidden="true" />
                    <TIcon name="folder-open" className="kb-folder-row__icon" size={16} />
                    <span className="kb-folder-row__label">{rootLabel}</span>
                    <span className="kb-folder-row__trailing"><span className="kb-folder-row__count" title={`当前目录 ${treeRows.directOf("")} 个文档，含子目录共 ${docs.length} 个`}>{docs.length}</span></span>
                  </div>
                  {treeRows.rows.map((row) => {
                    const open = expanded.has(row.path);
                    const renaming = renameFolder?.path === row.path;
                    return (
                      <div key={row.path} className={`kb-folder-row${folder === row.path ? " active" : ""}${renaming ? " is-editable" : ""}`}
                        style={{ "--kb-folder-depth": row.depth + 1 } as CSSProperties} title={row.path} role="button" tabIndex={0}
                        onClick={() => setFolder(row.path)} onKeyDown={(e) => { if (e.key === "Enter") setFolder(row.path); }}>
                        {row.hasChildren ? (
                          <span className="kb-folder-row__toggle" role="button" tabIndex={0} aria-expanded={open} aria-label={open ? "收起该文件夹" : "展开该文件夹"}
                            onClick={(e) => { e.stopPropagation(); setExpanded((prev) => { const next = new Set(prev); if (next.has(row.path)) next.delete(row.path); else next.add(row.path); return next; }); }}>
                            <TIcon name={open ? "chevron-down" : "chevron-right"} size={14} />
                          </span>
                        ) : <span className="kb-folder-row__toggle-placeholder" aria-hidden="true" />}
                        <TIcon name={row.hasChildren && open ? "folder-open" : "folder"} className="kb-folder-row__icon" size={16} />
                        {renaming ? (
                          <input className="kb-folder-row__rename" autoFocus value={renameFolder!.value} placeholder="输入文件夹名称"
                            onClick={(e) => e.stopPropagation()} onChange={(e) => setRenameFolder({ ...renameFolder!, value: e.target.value })}
                            onKeyDown={(e) => { if (e.key === "Enter") void renameFolderSave(); if (e.key === "Escape") setRenameFolder(null); }}
                            onBlur={() => void renameFolderSave()} />
                        ) : (
                          <>
                            <span className="kb-folder-row__label">{row.name}</span>
                            <span className="kb-folder-row__trailing">
                              <span className="kb-folder-row__count" title={`当前目录 ${row.direct} 个文档，含子目录共 ${row.total} 个`}>{row.total}</span>
                              <WPopup className="card-more-popup" align="right" open={renameFolder?.path === row.path && false} onClose={() => {}} anchor={
                                <button type="button" className="kb-folder-row__more" aria-label="操作" title="操作" onClick={(e) => { e.stopPropagation(); setRenameFolder({ path: row.path, value: row.name }); }}><TIcon name="more" size={14} /></button>
                              }>{null}</WPopup>
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </aside>)}

        <div className="tag-content">
          <div className="doc-card-area">
            <div className="doc-filter-bar">
              <nav className="doc-folder-path" aria-label="目录">
                {showFolderTree && (treeCollapsed || folder) && (
                  <button type="button" className="doc-folder-path__tree-toggle" title={treeCollapsed ? "展开目录" : "收起目录"} onClick={() => setTreeCollapsed((v) => !v)}>
                    <TIcon name={treeCollapsed ? "chevron-right-double" : "chevron-left-double"} size={16} />
                  </button>
                )}
                {folderBreadcrumbs.length ? (
                  <button type="button" className="doc-folder-path__crumb" title={rootLabel} onClick={() => setFolder("")}>{rootLabel}</button>
                ) : (
                  <span className="doc-folder-path__crumb is-current" title={rootLabel} aria-current="page">{rootLabel}</span>
                )}
                {folderBreadcrumbs.map((crumb, i) => (
                  <span key={crumb.path} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <TIcon name="chevron-right" className="doc-folder-path__sep" size={12} />
                    {i === folderBreadcrumbs.length - 1 ? (
                      <span className="doc-folder-path__crumb is-current" title={crumb.name} aria-current="page">{crumb.name}</span>
                    ) : (
                      <button type="button" className="doc-folder-path__crumb" title={crumb.name} onClick={() => setFolder(crumb.path)}>{crumb.name}</button>
                    )}
                  </span>
                ))}
                {!loading && (
                  <span className="doc-folder-path__count">
                    {isFiltering ? `匹配 ${visibleDocs.length} 个文档` : folder ? `${visibleDocs.length} 个文档 / ${childFolders.length} 个文件夹` : `${visibleDocs.length} 个文档`}
                  </span>
                )}
                {isFiltering && <span className="doc-folder-path__sep" title="（含子目录）">ⓘ</span>}
              </nav>
              <div className="doc-filter-bar__trailing">
                <WInput className="doc-search-input" value={query} onChange={setQuery} placeholder="搜索文档名称..." prefix={<TIcon name="search" size={16} />} clearable />
                <WPopup className="document-filter-popup" open={filtersOpen} onClose={() => setFiltersOpen(false)} width={340} anchor={
                  <button type="button" className={`doc-filter-toggle${filtersOpen || activeFilterCount ? " active" : ""}`} aria-expanded={filtersOpen} aria-controls="document-filters" onClick={() => setFiltersOpen((v) => !v)}>
                    <TIcon name="filter" size={16} />筛选{activeFilterCount > 0 && <span className="doc-filter-count">{activeFilterCount}</span>}
                  </button>
                }>
                  <section id="document-filters" className="doc-filter-panel" aria-label="筛选">
                    <header className="doc-filter-panel__header">
                      <strong>筛选</strong>
                      <button type="button" disabled={!activeFilterCount} onClick={clearFilters}>清除筛选</button>
                    </header>
                    <div className="doc-filter-panel__fields">
                      <div className="doc-filter-field"><span>文件类型</span>
                        <WSelect value={filterType} onChange={setFilterType} placeholder="全部类型" options={[
                          { value: "pdf", label: "PDF" }, { value: "word", label: "Word" }, { value: "excel", label: "Excel" },
                          { value: "ppt", label: "PPT" }, { value: "text", label: "文本" }, { value: "image", label: "图片" }, { value: "url", label: "网页" },
                        ]} />
                      </div>
                      <div className="doc-filter-field"><span>解析状态</span>
                        <WSelect value={filterStatus} onChange={setFilterStatus} placeholder="全部状态" options={[
                          { value: "completed", label: "已完成" }, { value: "processing", label: "解析中" }, { value: "pending", label: "排队中" },
                          { value: "failed", label: "失败" }, { value: "draft", label: "草稿" }, { value: "cancelled", label: "已取消" },
                        ]} />
                      </div>
                      <div className="doc-filter-field"><span>来源</span>
                        <WSelect value={filterSource} onChange={setFilterSource} placeholder="全部来源" options={[
                          { value: "file", label: "文件上传" }, { value: "url", label: "网页导入" }, { value: "manual", label: "手动录入" },
                        ]} />
                      </div>
                      <div className="doc-filter-field"><span>更新时间</span>
                        <div className="wk-date-range">
                          <input type="date" value={updatedFrom} aria-label="开始日期" onChange={(e) => setUpdatedFrom(e.target.value)} />
                          <span>至</span>
                          <input type="date" value={updatedTo} aria-label="结束日期" onChange={(e) => setUpdatedTo(e.target.value)} />
                        </div>
                      </div>
                    </div>
                    <div className="doc-filter-tags">
                      <div className="doc-filter-tags__heading"><span>标签{selectedTags.size > 0 && <span className="doc-filter-tags__count">{selectedTags.size}</span>}</span></div>
                      <WInput value={tagSearch} onChange={setTagSearch} placeholder="搜索标签" prefix={<TIcon name="search" size={14} />} clearable />
                      <div className="doc-filter-tags__list">
                        {filterTagOptions.length === 0 && <span className="doc-filter-tags__empty">{tagSearch ? "没有匹配的标签" : "暂无标签"}</span>}
                        {filterTagOptions.map((tag) => (
                          <WCheckbox key={tag.id} className="doc-filter-tag" checked={selectedTags.has(tag.name)} title={tag.name}
                            onChange={(v) => setSelectedTags((prev) => { const next = new Set(prev); if (v) next.add(tag.name); else next.delete(tag.name); return next; })}
                            label={<><span>{tag.name}</span><em style={{ marginLeft: 4, fontStyle: "normal", color: "var(--td-text-color-placeholder)" }}>{tag.count}</em></>} />
                        ))}
                      </div>
                    </div>
                  </section>
                </WPopup>

                {viewMode === "grid" && docs.length > 0 && (
                  <button type="button" className={`doc-filter-toggle doc-batch-toggle${batchMode ? " active" : ""}`} aria-pressed={batchMode}
                    onClick={() => { setBatchMode((v) => !v); if (batchMode) setSelected(new Set()); }}>
                    <TIcon name={batchMode ? "close" : "check-rectangle"} size={16} />{batchMode ? "取消" : "批量管理"}
                  </button>
                )}

                <WPopup className="document-sort-popup" open={sortOpen} onClose={() => setSortOpen(false)} width={300} anchor={
                  <button type="button" className={`doc-sort-trigger${sortOpen ? " active" : ""}`} title={`排序: ${SORT_LABEL[sort]}`} aria-label={`排序: ${SORT_LABEL[sort]}`} onClick={() => setSortOpen((v) => !v)}>
                    <TIcon name="filter-sort" size={16} />
                    <span className="doc-sort-trigger__label">排序 · {SORT_LABEL[sort]}</span>
                    <TIcon name="chevron-down" size={14} className="doc-sort-trigger__caret" />
                  </button>
                }>
                  <div className="document-sort-panel" role="menu" aria-label="排序">
                    {SORT_GROUPS.map((group) => (
                      <section key={group.key} className="document-sort-group">
                        <div className="document-sort-group__heading">
                          <div className="document-sort-group__label">{group.label}</div>
                          <div className="document-sort-group__description">{group.description}</div>
                        </div>
                        <div className="document-sort-group__options">
                          {group.options.map(([value, label]) => (
                            <button key={value} type="button" className={`document-sort-option${sort === value ? " active" : ""}`} role="menuitemradio" aria-checked={sort === value}
                              onClick={() => { setSort(value); setSortOpen(false); }}>
                              <span>{label}</span>{sort === value && <TIcon name="check" size={14} />}
                            </button>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                </WPopup>

                <div className="doc-view-toggle" role="group" aria-label="视图切换">
                  <button type="button" className={`doc-view-toggle-btn${viewMode === "grid" ? " active" : ""}`} title="卡片视图" aria-label="卡片视图" aria-pressed={viewMode === "grid"} onClick={() => setViewMode("grid")}><TIcon name="view-module" size={16} /></button>
                  <button type="button" className={`doc-view-toggle-btn${viewMode === "list" ? " active" : ""}`} title="列表视图" aria-label="列表视图" aria-pressed={viewMode === "list"} onClick={() => setViewMode("list")}><TIcon name="view-list" size={16} /></button>
                </div>

                <div className="doc-filter-actions">
                  <input ref={fileRef} type="file" multiple className="hidden-file-input" style={{ display: "none" }} onChange={async (e) => {
                    const files = e.target.files; if (!files?.length) return;
                    setBusy("ingest");
                    try { await act("knowledgeIngestPath", { paths: [...files].map((f) => (f as any).path).filter(Boolean), kb: kb || "default" }); await load(); setNotice(`已导入 ${files.length} 个文件`); }
                    catch (err) { fail(err); } finally { setBusy(""); e.target.value = ""; }
                  }} />
                  <input ref={folderRef} type="file" multiple className="hidden-file-input" style={{ display: "none" }} {...({ webkitdirectory: "", directory: "" } as any)}
                    onChange={async (e) => {
                      const files = e.target.files; if (!files?.length) return;
                      setBusy("ingest");
                      try {
                        const paths = [...files].map((f) => (f as any).path).filter(Boolean);
                        for (const p of paths) await act("knowledgeIngestPath", { path: p, kb: kb || "default" });
                        await load(); setNotice(`文件夹导入完成（${paths.length} 个文件）`);
                      } catch (err) { fail(err); } finally { setBusy(""); e.target.value = ""; }
                    }} />
                  <WPopup className="card-more" open={addOpen} onClose={() => setAddOpen(false)} align="right" anchor={
                    <button type="button" className="content-bar-icon-btn kb-upload-source-trigger" aria-label="添加文档" title="添加文档" onClick={() => setAddOpen((v) => !v)}>
                      <TIcon name="add" size={16} /><span>添加文档</span>
                    </button>
                  }>
                    <div className="t-dropdown__menu wk-add-menu">
                      <button type="button" className="t-dropdown__item" onClick={() => { setAddOpen(false); fileRef.current?.click(); }}><span className="t-dropdown__item-icon"><TIcon name="file-add" size={16} /></span><span className="t-dropdown__item-text">上传文档</span></button>
                      <button type="button" className="t-dropdown__item" onClick={() => { setAddOpen(false); folderRef.current?.click(); }}><span className="t-dropdown__item-icon"><TIcon name="folder-add" size={16} /></span><span className="t-dropdown__item-text">上传文件夹</span></button>
                      <button type="button" className="t-dropdown__item" onClick={() => { setAddOpen(false); setUrlOpen(true); }}><span className="t-dropdown__item-icon"><TIcon name="link" size={16} /></span><span className="t-dropdown__item-text">导入网页</span></button>
                      <button type="button" className="t-dropdown__item" onClick={() => { setAddOpen(false); setManualOpen(true); }}><span className="t-dropdown__item-icon"><TIcon name="edit" size={16} /></span><span className="t-dropdown__item-text">在线编辑</span></button>
                    </div>
                  </WPopup>
                </div>
              </div>
            </div>

            <div className={`doc-scroll-container${folderEmpty && !loading ? " is-empty" : ""}`}>
              {loading ? (
                <div className="doc-card-list"><div className="doc-card-view" style={{ padding: 0 }}>{[1, 2, 3, 4].map((n) => <div key={n} className="knowledge-card" style={{ opacity: .55 }}><div className="card-content"><div className="card-content-nav"><div className="t-skeleton__col t-skeleton--animation-gradient" style={{ height: 18, width: "70%" }} /></div><div className="card-content-txt">加载中…</div></div></div>)}</div></div>
              ) : !visibleDocs.length && !childFolders.length ? (
                <div className="doc-empty-state">
                  <div className="wk-empty-docs">
                    <div className="wk-empty-docs-icon"><TIcon name="folder-open" size={34} /></div>
                    <p className="wk-empty-docs-title">{isFiltering ? "没有匹配的文档" : folder ? "这个文件夹里还没有文档" : "还没有文档"}</p>
                    {!isFiltering && <p className="wk-empty-docs-desc">上传文档，或从网页、在线编辑开始积累资料</p>}
                    {isFiltering && <button type="button" className="t-button t-button--theme-primary t-button--variant-base" onClick={clearFilters}>清除筛选</button>}
                  </div>
                </div>
              ) : viewMode === "grid" ? (
                <div className="doc-card-view">
                  {childFolders.length > 0 && (
                    <section className="doc-section">
                      <h3 className="doc-section-header"><span>文件夹</span><span className="doc-section-count">{childFolders.length}</span></h3>
                      <nav className="doc-folder-strip" aria-label="文件夹">
                        {childFolders.map((f) => (
                          <button key={f.path} type="button" className="doc-folder-tile" data-folder-path={f.path} title={f.path} onClick={() => setFolder(f.path)}>
                            <TIcon name="folder" className="doc-folder-tile__icon" size={20} />
                            <span className="doc-folder-tile__name">{f.name}</span>
                            <span className="doc-folder-tile__count" title={`当前目录 ${f.document_count} 个文档，含子目录共 ${f.total_count} 个`}>{f.total_count} 个文档</span>
                          </button>
                        ))}
                      </nav>
                    </section>
                  )}
                  {visibleDocs.length > 0 && (
                    <section className="doc-section">
                      {childFolders.length > 0 && <h3 className="doc-section-header"><span>文档</span><span className="doc-section-count">{visibleDocs.length}</span></h3>}
                      {renderCards(visibleDocs)}
                    </section>
                  )}
                </div>
              ) : renderList(visibleDocs)}
            </div>

            <div className={"doc-batch-bar-anchor"} style={{ display: batchMode || selected.size > 0 ? "flex" : "none" }}>
              <div className={"doc-batch-bar"} role="region" aria-label={`已选 ${selectedCount} 项`}>
                <div className={"batch-bar-inner"}>
                  <div className={"batch-bar-left"}>
                    <span className={"batch-bar-count"}>已选 {selectedCount} 项</span>
                    <button type="button" className="t-button t-button--variant-text t-size-small batch-bar-clear" disabled={!busy} onClick={() => setSelected(new Set(visibleDocs.map((d) => d.id)))}>全选已加载</button>
                    <button type="button" className="t-button t-button--variant-text t-size-small batch-bar-clear" disabled={!busy} onClick={clearSelection}>清空选择</button>
                  </div>
                  <div className="batch-bar-actions">
                    <WButton theme="primary" size="small" icon={<TIcon name="download" size={14} />} disabled={!selectedCount || selectedCount > 200 || Boolean(busy)} onClick={() => void batchDownload()}>批量下载</WButton>
                    <WButton size="small" variant="outline" icon={<TIcon name="refresh" size={14} />} disabled={!selectedCount || Boolean(busy)} onClick={() => setConfirmAction({ title: "重建知识", body: `确认重建选中的 ${selectedCount} 个文档？`, confirm: "确认", run: () => void reparse([...selected]) })}>重建知识</WButton>
                    <WButton size="small" variant="outline" icon={<TIcon name="tag" size={14} />} disabled={!selectedCount || Boolean(busy)} onClick={() => setTagDialog({ ids: [...selected], tags: new Set(), add: "" })}>批量打标签</WButton>
                    <WButton size="small" variant="outline" icon={<TIcon name="folder" size={14} />} disabled={!selectedCount || Boolean(busy)} onClick={() => setMoveDialog({ ids: [...selected], path: "" })}>移动到目录</WButton>
                    <WButton theme="danger" size="small" variant="outline" icon={<TIcon name="delete" size={14} />} disabled={!selectedCount || Boolean(busy)}
                      onClick={() => setConfirmAction({ title: "删除文档", body: `确认删除选中的 ${selectedCount} 个文档？引用它们的 Wiki 页面会标记为过期。`, confirm: "删除", danger: true, run: () => void removeDocs([...selected]) })}>批量删除</WButton>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* hover popover */}
      {hoverCard && (
        <div className="knowledge-card-hover-popover" style={{ left: hoverCard.x, top: hoverCard.y, position: "fixed", display: "block" }}>
          <div className="card-popover-title">{hoverCard.item.file_name}</div>
          {hoverCard.item.parse_status === "failed" ? (
            <div className="card-popover-status failure">{hoverCard.item.raw.error_text || "解析失败"}</div>
          ) : hoverCard.item.parse_status === "draft" ? (
            <div className="card-popover-status draft">草稿</div>
          ) : (
            <div className={hoverCard.item.description ? "card-popover-desc" : "card-popover-desc is-empty"}>{hoverCard.item.description || "暂无文档摘要"}</div>
          )}
          <div className="card-popover-extra">
            <span className="card-popover-created">创建于：{formatDocTime(hoverCard.item.created_at)}</span>
            {hoverCard.item.file_size ? <span className="card-popover-size">{formatSize(hoverCard.item.file_size)}</span> : null}
          </div>
          <div className="card-popover-meta">
            <span className="card-popover-time">更新于：{formatDocTime(hoverCard.item.updated_at)}</span>
            <span className="card-popover-type">{hoverCard.item.file_type.toUpperCase()}</span>
          </div>
          <div className="card-popover-hint">点击查看详情</div>
        </div>
      )}

      {/* URL import dialog */}
      <WModal open={urlOpen} onClose={() => setUrlOpen(false)} title="导入网页" width={500} footer={<>
        <WButton onClick={() => setUrlOpen(false)}>取消</WButton>
        <WButton theme="primary" loading={busy === "url"} onClick={() => void ingestUrl()}>确认</WButton>
      </>}>
        <div className="url-import-form">
          <div className="url-input-label">网页链接</div>
          <WInput value={urlValue} onChange={setUrlValue} placeholder="请输入网页 URL" clearable onEnter={() => void ingestUrl()} />
          <div className="url-input-tip">系统将自动抓取网页正文并导入知识库</div>
        </div>
      </WModal>

      {/* Manual create dialog */}
      <WModal open={manualOpen} onClose={() => setManualOpen(false)} title="在线编辑" width={640} footer={<>
        <WButton onClick={() => setManualOpen(false)}>取消</WButton>
        <WButton theme="primary" loading={busy === "manual"} onClick={() => void createManual()}>保存</WButton>
      </>}>
        <div className="wiki-create-page-form">
          <div className="wiki-create-page-field">
            <label>文档标题</label>
            <WInput value={manualTitle} onChange={setManualTitle} placeholder="请输入文档标题" />
          </div>
          <div className="wiki-create-page-field">
            <label>文档内容</label>
            <WTextarea value={manualText} onChange={setManualText} rows={12} placeholder="支持 Markdown 格式" />
          </div>
        </div>
      </WModal>

      {/* move to other KB dialog */}
      <WModal open={Boolean(moveKbDialog)} onClose={() => setMoveKbDialog(null)} title="移动到其他知识库" width={420} footer={<>
        <WButton onClick={() => setMoveKbDialog(null)}>取消</WButton>
        <WButton theme="primary" loading={busy === "moveKb"} disabled={!moveKbDialog} onClick={() => moveKbDialog && void moveDocsToKb(moveKbDialog.ids, moveKbDialog.kb)}>确认移动</WButton>
      </>}>
        {moveKbDialog && (
          <div className="wiki-create-page-form">
            <div className="wiki-create-page-field">
              <label>目标知识库</label>
              <WSelect value={moveKbDialog.kb} onChange={(v) => setMoveKbDialog({ ...moveKbDialog, kb: v })} options={otherKbs.map((item) => ({ value: item.id, label: item.name }))} />
            </div>
            <div className="wiki-create-page-subtitle">移动后文档的分块索引一并迁移，原目录归属会重置为根目录。</div>
          </div>
        )}
      </WModal>

      {/* move to folder dialog */}
      <WModal open={Boolean(moveDialog)} onClose={() => setMoveDialog(null)} title="移动到目录" width={420} footer={<>
        <WButton onClick={() => setMoveDialog(null)}>取消</WButton>
        <WButton theme="primary" loading={busy === "move"} disabled={!moveDialog} onClick={() => moveDialog && void moveDocs(moveDialog.ids, moveDialog.path)}>移动</WButton>
      </>}>
        {moveDialog && (
          <div className="wiki-create-page-form">
            <div className="wiki-create-page-field">
              <label>目标目录</label>
              <WSelect value={moveDialog.path} onChange={(v) => setMoveDialog({ ...moveDialog, path: v })} options={[
                { value: "", label: "根目录" },
                ...treeRows.all.map((p) => ({ value: p, label: p })),
              ]} />
            </div>
          </div>
        )}
      </WModal>

      {/* batch tag dialog */}
      <WModal open={Boolean(tagDialog)} onClose={() => setTagDialog(null)} title="批量打标签" width={480} footer={<>
        <WButton onClick={() => setTagDialog(null)}>取消</WButton>
        <WButton theme="primary" loading={busy === "tags"} disabled={!tagDialog} onClick={() => tagDialog && void saveTags(tagDialog.ids, [...tagDialog.tags])}>确认</WButton>
      </>}>
        {tagDialog && (
          <div className="wiki-create-page-form">
            <div className="wiki-create-page-subtitle">为选中的 {tagDialog.ids.length} 个文档统一设置标签（将替换文档原有标签）</div>
            <div className="doc-filter-tags__list">
              {allTags.map((t) => (
                <WCheckbox key={t.id} className="doc-filter-tag" checked={tagDialog.tags.has(t.name)} onChange={(v) => setTagDialog({ ...tagDialog, tags: (() => { const next = new Set(tagDialog.tags); if (v) next.add(t.name); else next.delete(t.name); return next; })() })} label={t.name} />
              ))}
              {allTags.length === 0 && <span className="doc-filter-tags__empty">暂无标签，可在下方添加</span>}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <WInput value={tagDialog.add} onChange={(v) => setTagDialog({ ...tagDialog, add: v })} placeholder="输入新标签，回车添加"
                onEnter={() => { const name = tagDialog.add.trim(); if (!name) return; setTagDialog({ ...tagDialog, tags: new Set(tagDialog.tags).add(name), add: "" }); }} />
              <WButton onClick={() => { const name = tagDialog.add.trim(); if (!name) return; setTagDialog({ ...tagDialog, tags: new Set(tagDialog.tags).add(name), add: "" }); }}>添加</WButton>
            </div>
          </div>
        )}
      </WModal>

      {/* tag edit popover-like dialog */}
      <WModal open={Boolean(tagEdit)} onClose={() => setTagEdit(null)} title={tagEdit ? `编辑标签 · ${tagEdit.doc.file_name}` : "编辑标签"} width={460} footer={<>
        <WButton onClick={() => setTagEdit(null)}>取消</WButton>
        <WButton theme="primary" loading={busy === "tags"} disabled={!tagEdit} onClick={() => tagEdit && void saveTags([tagEdit.doc.id], [...tagEdit.tags])}>确认</WButton>
      </>}>
        {tagEdit && (
          <div className="wiki-create-page-form">
            <div className="doc-filter-tags__list">
              {allTags.map((t) => (
                <WCheckbox key={t.id} className="doc-filter-tag" checked={tagEdit.tags.has(t.name)} onChange={(v) => setTagEdit({ ...tagEdit, tags: (() => { const next = new Set(tagEdit.tags); if (v) next.add(t.name); else next.delete(t.name); return next; })() })} label={t.name} />
              ))}
              {allTags.length === 0 && <span className="doc-filter-tags__empty">暂无标签，可在下方添加</span>}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <WInput value={tagEdit.add} onChange={(v) => setTagEdit({ ...tagEdit, add: v })} placeholder="输入新标签，回车添加"
                onEnter={() => { const name = tagEdit.add.trim(); if (!name) return; setTagEdit({ ...tagEdit, tags: new Set(tagEdit.tags).add(name), add: "" }); }} />
              <WButton onClick={() => { const name = tagEdit.add.trim(); if (!name) return; setTagEdit({ ...tagEdit, tags: new Set(tagEdit.tags).add(name), add: "" }); }}>添加</WButton>
            </div>
          </div>
        )}
      </WModal>

      {/* confirm dialog */}
      <WModal open={Boolean(confirmAction)} onClose={() => setConfirmAction(null)} title={confirmAction?.title} width={420} footer={<>
        <WButton onClick={() => setConfirmAction(null)}>取消</WButton>
        <WButton theme={confirmAction?.danger ? "danger" : "primary"} onClick={() => { const c = confirmAction; setConfirmAction(null); c?.run(); }}>{confirmAction?.confirm || "确认"}</WButton>
      </>}>
        <p style={{ margin: 0 }}>{confirmAction?.body}</p>
      </WModal>

      {drawerDoc && (
        <DocumentDrawer act={act} doc={drawerDoc} folders={treeRows.all} onClose={() => setDrawerDoc(null)}
          onReparse={() => void reparse([drawerDoc.id])}
          onDelete={() => setConfirmAction({ title: "删除文档", body: `确认删除「${drawerDoc.file_name}」？`, confirm: "删除", danger: true, run: () => { setDrawerDoc(null); void removeDocs([drawerDoc.id]); } })}
          onDownload={() => void downloadDoc(drawerDoc)}
          onMove={(path) => void moveDocs([drawerDoc.id], path)}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
function DocumentDrawer({ act, doc, folders, onClose, onReparse, onDelete, onDownload, onMove }: {
  act: Act; doc: KCard; folders: string[]; onClose: () => void;
  onReparse: () => void; onDelete: () => void; onDownload: () => void; onMove: (path: string) => void;
}) {
  const [pages, setPages] = useState<{ page_no: number; heading: string; text: string; warn?: boolean }[]>([]);
  const [chunks, setChunks] = useState<{ id: number; page_no: number; heading: string; text: string; edited?: number }[]>([]);
  const [tab, setTab] = useState<"pages" | "chunks" | "info">("pages");
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<{ id: number; heading: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shot, setShot] = useState<string>("");
  const [page, setPage] = useState(1);
  const [moveTo, setMoveTo] = useState(doc.folder_path || "");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [pre, ch] = await Promise.all([
        act("knowledgePreview", { id: doc.id }).catch(() => null),
        act("knowledgeChunks", { id: doc.id }).catch(() => null),
      ]);
      setPages(Array.isArray(pre?.pages) ? pre.pages : []);
      setChunks(Array.isArray(ch?.chunks) ? ch.chunks : []);
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setLoading(false); }
  }, [act, doc.id]);
  useEffect(() => { void load(); }, [load]);

  const saveChunk = async () => {
    if (!edit) return;
    setBusy(true);
    try {
      await act("knowledgeChunkUpdate", { docId: doc.id, chunkId: edit.id, heading: edit.heading, text: edit.text });
      await load(); setEdit(null); setError("");
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setBusy(false); }
  };
  const showPage = async () => {
    try { const r = await act("knowledgePageImage", { id: doc.id, page }); if (r?.dataUrl) setShot(r.dataUrl); } catch (e) { setError(String((e as Error)?.message || e)); }
  };

  return (
    <div className="wk-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="wk-doc-drawer" role="dialog" aria-modal="true" aria-label={doc.file_name}>
        <header className="wk-doc-drawer-head">
          <div className="doc-drawer-header">
            <div className="doc-drawer-header-icon"><DocFileIcon item={doc} /></div>
            <div className="doc-drawer-header-text">
              <div className="doc-drawer-header-title">{doc.file_name}</div>
              <div className="doc-drawer-header-sub">{doc.file_type.toUpperCase()} · {formatDocTime(doc.updated_at)} · {STATUS_TEXT[doc.parse_status]}</div>
            </div>
          </div>
          <button type="button" className="wk-dialog-close" title="关闭" aria-label="关闭" onClick={onClose}><TIcon name="close" size={16} /></button>
        </header>
        <div className="wk-doc-drawer-tabs">
          <button type="button" className={tab === "pages" ? "active" : ""} onClick={() => setTab("pages")}>文档内容</button>
          <button type="button" className={tab === "chunks" ? "active" : ""} onClick={() => setTab("chunks")}>分块 ({chunks.length})</button>
          <button type="button" className={tab === "info" ? "active" : ""} onClick={() => setTab("info")}>详情</button>
          <span style={{ flex: 1 }} />
          <WButton size="small" onClick={onDownload} icon={<TIcon name="download" size={14} />}>下载</WButton>
          <WButton size="small" onClick={onReparse} icon={<TIcon name="refresh" size={14} />}>重建知识</WButton>
          <WButton size="small" variant="outline" theme="danger" onClick={onDelete} icon={<TIcon name="delete" size={14} />}>删除</WButton>
        </div>
        <div className="wk-doc-drawer-body">
          {error && <div className="kb-page-notice is-error"><span>{error}</span></div>}
          {loading ? <div className="wk-center"><WSpin size={20} /></div> : tab === "info" ? (
            <div className="doc-detail-rows">
              <div className="doc-detail-row"><span className="doc-detail-label">标题</span><span className="doc-detail-value">{doc.file_name}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">类型</span><span className="doc-detail-value">{doc.type === "url" ? "网页" : doc.type === "manual" ? "手动录入" : "文件上传"} · {doc.file_type.toUpperCase()}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">状态</span><span className="doc-detail-value">{STATUS_TEXT[doc.parse_status]}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">创建时间</span><span className="doc-detail-value">{formatDocTime(doc.created_at)}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">更新时间</span><span className="doc-detail-value">{formatDocTime(doc.updated_at)}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">目录</span><span className="doc-detail-value">{doc.folder_path || "根目录"}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">来源</span><span className="doc-detail-value">{doc.source || "—"}</span></div>
              <div className="doc-detail-row"><span className="doc-detail-label">移动到目录</span><span className="doc-detail-value" style={{ display: "flex", gap: 8, flex: 1 }}>
                <WSelect value={moveTo} onChange={setMoveTo} options={[{ value: "", label: "根目录" }, ...folders.map((p) => ({ value: p, label: p }))]} />
                <WButton size="small" onClick={() => onMove(moveTo)}>移动</WButton>
              </span></div>
            </div>
          ) : tab === "chunks" ? (
            <div className="doc-merged-content">
              {chunks.length === 0 && <p className="wk-muted">这份文档还没有可编辑的分块。</p>}
              {chunks.map((c) => (
                <div key={c.id} className="wk-chunk-card">
                  <div className="wk-chunk-head">
                    <span>p{c.page_no}{c.heading ? ` · ${c.heading}` : ""} · #{c.id}{c.edited ? " · 手改" : ""}</span>
                    {edit?.id === c.id ? (
                      <span style={{ display: "flex", gap: 6 }}>
                        <WButton size="small" onClick={() => setEdit(null)}>取消</WButton>
                        <WButton size="small" theme="primary" loading={busy} onClick={() => void saveChunk()}>保存</WButton>
                      </span>
                    ) : <WButton size="small" variant="text" icon={<TIcon name="edit" size={14} />} onClick={() => setEdit({ id: c.id, heading: c.heading || "", text: c.text })}>编辑</WButton>}
                  </div>
                  {edit?.id === c.id ? (
                    <>
                      <WInput value={edit.heading} onChange={(v) => setEdit({ ...edit, heading: v })} placeholder="小节名（可选）" />
                      <WTextarea value={edit.text} onChange={(v) => setEdit({ ...edit, text: v })} rows={6} />
                    </>
                  ) : <p className="wk-chunk-text">{c.text}</p>}
                </div>
              ))}
            </div>
          ) : (
            <div className="doc-merged-content">
              {pages.length === 0 && <p className="wk-muted">这份文档还没有可预览的内容。可尝试重建知识。</p>}
              {pages.map((pg) => (
                <article key={pg.page_no} id={`wk-page-${pg.page_no}`} className={`wk-doc-page${pg.warn ? " warn" : ""}`}>
                  <div className={"wk-doc-page-head"}><span>第 {pg.page_no} 页{pg.heading ? ` · ${pg.heading}` : ""}</span>
                    <WButton size="small" variant="text" onClick={() => { setPage(pg.page_no); void showPage(); }}>查看原页</WButton></div>
                  {pg.warn ? <p>该页只有图像，当前引擎未输出文本。可重建知识或更换解析引擎。</p> : <div className="wiki-reader-body wk-doc-page-content" dangerouslySetInnerHTML={{ __html: renderMarkdown(pg.text) }} />}
                </article>
              ))}
              {shot && (
                <div className="wk-doc-shot">
                  <div className={"wk-doc-page-head"}><span>原页 · 第 {page} 页</span><WButton size="small" variant="text" onClick={() => setShot("")}>收起</WButton></div>
                  <img src={shot} alt={`第 ${page} 页`} />
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
