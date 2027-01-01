import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { confirmDialog } from "../ConfirmHost";
import { TIcon, WInput, WTextarea, WButton, WTag, WSpin, WPopup, WModal, WSelect } from "./ui";
import {
  PAGE_TYPES, TYPE_LABEL, typeIcon, metaOf, loadWikiMeta, saveWikiMeta, loadWikiFolders, saveWikiFolders,
  loadIgnoredIssues, saveIgnoredIssues, slugify, wikiLinkHtml, stripDuplicateLeadingTitle, formatWikiDate, pageStatusLabel, derivePageType,
  type PageType, type WikiFolder, type WikiMeta, type WikiPageFull, type WikiPageSummary,
} from "./wikiShared";
import { WeKnoraGraph } from "./WeKnoraGraph";

type Act = (type: string, payload?: unknown) => Promise<any>;

type Issue = { id: string; pageId: string; title: string; issue_type: "mixed_entities" | "contradictory_facts" | "out_of_date" | "attention"; description: string; reported_by: string };

function issuesOf(page: WikiPageFull, allPages: WikiPageSummary[]): Issue[] {
  const out: Issue[] = [];
  const content = String(page.content || "");
  for (const m of content.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)) {
    const target = m[1].trim();
    const exists = allPages.some((p) => p.title.toLowerCase() === target.toLowerCase() || p.slug === slugify(target));
    if (!exists) out.push({ id: `link:${page.id}:${target}`, pageId: page.id, title: page.title, issue_type: "attention", description: `页面链接指向不存在的页面「${target}」`, reported_by: "wiki-linter" });
  }
  if (!page.summary?.trim()) out.push({ id: `summary:${page.id}`, pageId: page.id, title: page.title, issue_type: "attention", description: "页面缺少摘要，索引与列表里无法快速识别内容", reported_by: "wiki-linter" });
  if (page.status === "stale") out.push({ id: `stale:${page.id}`, pageId: page.id, title: page.title, issue_type: "out_of_date", description: "来源资料已变化，此页面的结论可能已过期", reported_by: "wiki-linter" });
  if (!(page.citations || []).length && content.length > 200) out.push({ id: `cite:${page.id}`, pageId: page.id, title: page.title, issue_type: "attention", description: "页面没有标注任何来源文档引用", reported_by: "wiki-linter" });
  return out;
}

function lineDiff(before: string, after: string) {
  const a = String(before || "").split("\n");
  const b = String(after || "").split("\n");
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { type: "same" | "add" | "del"; text: string }[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ type: "same", text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: "del", text: a[i] }); i++; }
    else { out.push({ type: "add", text: b[j] }); j++; }
  }
  while (i < n) out.push({ type: "del", text: a[i++] });
  while (j < m) out.push({ type: "add", text: b[j++] });
  return out;
}

function RevisionDrawer({ invoke, page, onClose, onReverted }: {
  invoke: (method: string, args?: Record<string, unknown>) => Promise<any>;
  page: WikiPageFull; onClose: () => void; onReverted: (page: WikiPageFull) => void;
}) {
  const [revisions, setRevisions] = useState<{ id: string; reason: string; status: string; createdAt: number; chars: number }[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ content?: string; summary?: string; title?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoading(true);
      try { const r = await invoke("wiki.revisions", { id: page.id }); if (alive) setRevisions(Array.isArray(r) ? r : []); }
      catch { if (alive) setRevisions([]); } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [invoke, page.id]);
  const pick = async (revId: string) => {
    setSelected(revId);
    try { const r = await invoke("wiki.revision", { id: page.id, revId }); setDetail(r || null); } catch { setDetail(null); }
  };
  const restore = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const p = await invoke("wiki.restoreRevision", { id: page.id, revId: selected });
      if (p) onReverted({ ...page, ...p });
      onClose();
    } catch { /* ignore */ } finally { setBusy(false); }
  };
  const diff = useMemo(() => detail ? lineDiff(String(detail.content || ""), String(page.content || "")) : [], [detail, page.content]);
  return (
    <div className="wk-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="wk-doc-drawer wk-rev-drawer" role="dialog" aria-modal="true" aria-label={`版本历史 · ${page.title}`}>
        <header className="wk-doc-drawer-head">
          <div className="doc-drawer-header-text">
            <div className="doc-drawer-header-title">版本历史 · {page.title}</div>
            <div className="doc-drawer-header-sub">每次保存和修改都会自动留一条快照</div>
          </div>
          <button type="button" className="wk-dialog-close" title="关闭" aria-label="关闭" onClick={onClose}><TIcon name="close" size={16} /></button>
        </header>
        <div className="wiki-rev-layout">
          <aside className="wiki-rev-list">
            <div className="wiki-rev-list-items">
              <div className="wiki-rev-item wiki-rev-item--active" onClick={() => { setSelected(null); setDetail(null); }}>
                <div className="wiki-rev-item-primary"><span className="wiki-rev-version">当前版本</span></div>
                <div className="wiki-rev-item-secondary"><span>{pageStatusLabel(page.status)}</span><span className="wiki-rev-time">{formatWikiDate(page.updatedAt)}</span></div>
              </div>
              {revisions.map((rev) => (
                <div key={rev.id} className={`wiki-rev-item${selected === rev.id ? " wiki-rev-item--active" : ""}`} onClick={() => void pick(rev.id)}>
                  <div className="wiki-rev-item-primary"><span className="wiki-rev-version">{rev.reason === "edit" ? "保存" : rev.reason === "create" ? "创建" : rev.reason === "reviewed" ? "审核" : rev.reason}</span></div>
                  <div className="wiki-rev-item-secondary"><span>{rev.chars} 字</span><span className="wiki-rev-time">{formatWikiDate(rev.createdAt)}</span></div>
                </div>
              ))}
              {!loading && revisions.length === 0 && <div className="wiki-rev-empty">暂无历史版本，页面内容变化后会自动记录快照</div>}
            </div>
          </aside>
          <div className="wiki-rev-detail">
            {detail ? (
              <>
                <div className="wiki-rev-detail-head">
                  <div className="wiki-rev-detail-context"><div className="wiki-rev-detail-range">历史版本 → 当前版本</div></div>
                  <div className="wiki-rev-detail-controls">
                    <WButton size="small" variant="text" theme="warning" loading={busy} onClick={() => void restore()} icon={<TIcon name="rollback" size={14} />}>回滚到此版本</WButton>
                  </div>
                </div>
                <div className="wiki-rev-diff">
                  <div className="wiki-rev-diff-block">
                    <div className="wiki-rev-diff-block-label">正文</div>
                    <pre className="wiki-rev-diff-block-body">
                      {diff.map((line, idx) => <span key={idx} className={`wiki-rev-diff-line wiki-rev-diff-line--${line.type}`}>{line.type === "add" ? "+ " : line.type === "del" ? "- " : "  "}{line.text}{"\n"}</span>)}
                    </pre>
                  </div>
                </div>
              </>
            ) : <div className="wiki-rev-detail-hint">选择左侧的版本查看内容</div>}
          </div>
        </div>
      </aside>
    </div>
  );
}

export function WeKnoraWiki({ act, view, kb = "default", openRequest, onViewGraph, onOpenSourceDoc, onOpenPageInBrowser, graphFocusRequest }: {
  act: Act;
  view: "browser" | "graph";
  kb?: string;
  openRequest?: { id: string; n: number } | null;
  onViewGraph?: (slug: string) => void;
  onOpenSourceDoc?: (docId: string) => void;
  onOpenPageInBrowser?: (id: string) => void;
  graphFocusRequest?: { slug: string; n: number } | null;
}) {
  const invoke = useCallback((method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: "ai.cockpit.notes", method, args }), [act]);
  const [pages, setPages] = useState<WikiPageSummary[]>([]);
  const [graphPages, setGraphPages] = useState<WikiPageSummary[]>([]);
  const [indexPage, setIndexPage] = useState<WikiPageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [meta, setMeta] = useState<Record<string, WikiMeta>>(() => loadWikiMeta());
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const [folders, setFolders] = useState<WikiFolder[]>(() => loadWikiFolders());
  const [ignored, setIgnored] = useState<Set<string>>(() => loadIgnoredIssues());

  const [, setSelectedId] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<WikiPageFull | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [activeSystemView, setActiveSystemView] = useState<"" | "index">("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<WikiPageSummary[] | null>(null);
  const [activeTab, setActiveTab] = useState<PageType>("summary");
  const [sidebarViewMode, setSidebarViewMode] = useState<"tree" | "list">("tree");
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [selectedFolder, setSelectedFolder] = useState("");
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; value: string } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ id: string; mode: "menu" | "create" | "delete"; value: string } | null>(null);
  const [creatingRootFolder, setCreatingRootFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ title: "", summary: "", content: "" });
  const [saving, setSaving] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ title: "", slug: "", type: "entity" as PageType, content: "" });
  const [creating, setCreating] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [globalIssuesOpen, setGlobalIssuesOpen] = useState(false);
  const [issueRev, setIssueRev] = useState(0);
  const [graphFocus, setGraphFocus] = useState<{ slug: string; n: number } | null>(null);

  const refresh = useCallback(async (): Promise<WikiPageSummary[]> => {
    try {
      const res = await invoke("wiki.list");
      if (!res) { setError("Wiki 插件未启用或暂不可用"); setPages([]); return []; }
      const all: WikiPageSummary[] = Array.isArray(res.pages) ? res.pages : [];
      const kbPages = all.filter((p) => (metaRef.current[p.id]?.kb || "default") === (kb || "default"));
      const idx = kbPages.find((p) => p.title === "索引" || p.title === "Wiki 索引" || p.title.toLowerCase() === "index") || null;
      setGraphPages(kbPages);
      setIndexPage(idx);
      const list = kbPages.filter((p) => p !== idx);
      setPages(list);
      setError("");
      setActiveTab((cur) => {
        const has = list.some((p) => metaOf(p, metaRef.current).type === cur);
        if (has) return cur;
        const first = PAGE_TYPES.find((t) => list.some((p) => (metaRef.current[p.id]?.type || derivePageType(p)) === t.id));
        return first?.id || "summary";
      });
      return list;
    } catch (e) { setError(String((e as Error)?.message || e)); return []; } finally { setLoading(false); }
  }, [invoke, kb]);

  const refreshMeta = useCallback((next: Record<string, WikiMeta>) => { setMeta(next); saveWikiMeta(next); }, []);
  const patchMeta = (pageId: string, patch: Partial<WikiMeta>) => {
    const cur = metaRef.current;
    const next = { ...cur, [pageId]: { ...cur[pageId], ...patch } };
    metaRef.current = next;
    refreshMeta(next);
  };
  const patchFolders = (next: WikiFolder[]) => { setFolders(next); saveWikiFolders(next); };

  const openPage = useCallback(async (idOrSlug: string) => {
    setActiveSystemView("");
    setSelectedId(idOrSlug);
    setPageLoading(true);
    setEditing(false);
    try {
      const p = await invoke("wiki.getPage", { id: idOrSlug });
      if (p) setSelectedPage(p); else setSelectedPage(null);
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setPageLoading(false); }
  }, [invoke]);

  useEffect(() => {
    setSelectedId(null); setSelectedPage(null); setIndexPage(null);
    void (async () => {
      const list = await refresh();
      if (list.length) {
        setActiveTab(metaOf(list[0], metaRef.current).type);
        void openPage(list[0].id);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kb]);

  useEffect(() => {
    if (openRequest?.id) void openPage(openRequest.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.n]);

  useEffect(() => {
    if (view === "graph" && openRequest?.id) setGraphFocus({ slug: openRequest.id, n: Date.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, openRequest?.n]);

  /* search */
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) { setSearchResults(null); return; }
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const hits = await invoke("wiki.search", { query: q, limit: 40 });
        if (!alive) return;
        const matched: WikiPageSummary[] = [];
        for (const hit of Array.isArray(hits) ? hits : []) {
          if (hit.kind !== "page") continue;
          const p = pages.find((x) => x.id === hit.id);
          if (p) matched.push({ ...p, summary: p.summary || hit.snippet || "" });
        }
        setSearchResults(matched);
      } catch {
        if (alive) setSearchResults(pages.filter((p) => `${p.title} ${p.summary}`.toLowerCase().includes(q.toLowerCase())));
      }
    }, 250);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [searchQuery, pages, invoke]);

  /* derived */
  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of PAGE_TYPES) counts[t.id] = 0;
    for (const p of pages) counts[metaOf(p, meta).type] = (counts[metaOf(p, meta).type] || 0) + 1;
    return counts;
  }, [pages, meta]);

  const activeTypePages = useMemo(() => pages.filter((p) => metaOf(p, meta).type === activeTab), [pages, meta, activeTab]);
  void activeTypePages;

  const selectedIssues = useMemo(() => {
    void issueRev;
    if (!selectedPage) return [];
    return issuesOf(selectedPage, pages).filter((i) => !ignored.has(i.id));
  }, [selectedPage, pages, ignored, issueRev]);
  const allIssues = useMemo(() => {
    // only pages whose content is currently loaded (selected page) can be linted deterministically
    const list: Issue[] = [];
    if (selectedPage) list.push(...issuesOf(selectedPage, pages).filter((i) => !ignored.has(i.id)));
    for (const p of pages) {
      if (p.id === selectedPage?.id) continue;
      if (p.status === "stale") {
        const it: Issue = { id: `stale:${p.id}`, pageId: p.id, title: p.title, issue_type: "out_of_date", description: "来源资料已变化，此页面的结论可能已过期", reported_by: "wiki-linter" };
        if (!ignored.has(it.id)) list.push(it);
      }
      if (!p.summary?.trim()) {
        const it: Issue = { id: `summary:${p.id}`, pageId: p.id, title: p.title, issue_type: "attention", description: "页面缺少摘要，索引与列表里无法快速识别内容", reported_by: "wiki-linter" };
        if (!ignored.has(it.id)) list.push(it);
      }
    }
    return list;
  }, [selectedPage, pages, ignored, issueRev]);

  /* actions */
  const startEdit = () => {
    if (!selectedPage) return;
    setEditForm({ title: selectedPage.title, summary: selectedPage.summary || "", content: selectedPage.content || "" });
    setEditing(true);
  };
  const saveEdit = async () => {
    if (!selectedPage || saving) return;
    setSaving(true);
    try {
      const p = await invoke("wiki.savePage", { id: selectedPage.id, title: editForm.title, summary: editForm.summary, content: editForm.content, status: selectedPage.status === "reviewed" ? "reviewed" : selectedPage.status === "stale" ? "stale" : "draft" });
      if (p) setSelectedPage(p);
      setEditing(false); await refresh(); setNotice("页面已保存");
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setSaving(false); }
  };
  const deletePage = async () => {
    if (!selectedPage) return;
    if (!(await confirmDialog(`确定要删除页面“${selectedPage.title}”吗？`))) return;
    try {
      await invoke("wiki.deletePage", { id: selectedPage.id });
      setSelectedPage(null); setSelectedId(null); await refresh(); setNotice("页面已删除");
    } catch (e) { setError(String((e as Error)?.message || e)); }
  };
  const submitCreatePage = async () => {
    if (creating) return;
    const title = createForm.title.trim();
    if (!title) { setError("请填写页面标题"); return; }
    setCreating(true);
    try {
      const created = await invoke("wiki.createPage", { title, summary: "" });
      if (!created?.id) throw new Error("创建页面失败");
      const content = createForm.content.trim() || `# ${title}\n\n`;
      const saved = await invoke("wiki.savePage", { id: created.id, title, content, summary: "" });
      patchMeta(created.id, { type: createForm.type, folder: selectedFolder, kb: kb || "default" });
      setCreateOpen(false); setCreateForm({ title: "", slug: "", type: "entity", content: "" });
      await refresh(); void openPage(created.id);
      if (saved) setNotice("页面已创建");
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setCreating(false); }
  };
  const createFolder = (name: string, parent: string) => {
    const value = name.trim(); if (!value) return;
    const next: WikiFolder[] = [...folders, { id: `f_${Date.now().toString(36)}`, name: value, parent, type: activeTab }];
    patchFolders(next);
    setFolderMenu(null); setCreatingRootFolder(false); setNewFolderName(""); setNotice("目录已创建");
  };
  const renameFolderCommit = () => {
    if (!renamingFolder) return;
    const name = renamingFolder.value.trim();
    setRenamingFolder(null);
    if (!name) return;
    patchFolders(folders.map((f) => f.id === renamingFolder.id ? { ...f, name } : f));
    setNotice("目录已重命名");
  };
  const deleteFolder = (id: string) => {
    const hasChildren = folders.some((f) => f.parent === id);
    const hasPages = pages.some((p) => metaOf(p, meta).folder === id);
    setFolderMenu(null);
    if (hasChildren || hasPages) { setError("目录非空，请先移除其中的页面和子目录"); return; }
    patchFolders(folders.filter((f) => f.id !== id));
    setNotice("目录已删除");
  };
  const movePageToFolder = (pageId: string, folderId: string) => {
    patchMeta(pageId, { folder: folderId });
    setNotice("页面已移动");
  };
  const resolveTarget = (target: string) => {
    const p = pages.find((x) => x.title.toLowerCase() === target.toLowerCase() || x.slug === slugify(target) || x.id === target);
    return p?.id || p?.slug || slugify(target);
  };
  const renderedContent = useMemo(() => selectedPage ? wikiLinkHtml(stripDuplicateLeadingTitle(selectedPage.content || "", selectedPage.title), resolveTarget) : "", [selectedPage, pages]);
  const renderedIndex = useMemo(() => {
    const lines: string[] = [`# 索引`, "", "按页面类型汇总当前 Wiki 页面。", ""];
    for (const t of PAGE_TYPES) {
      const list = pages.filter((p) => metaOf(p, meta).type === t.id);
      if (!list.length) continue;
      lines.push(`## ${t.label} (${list.length})`, "");
      for (const p of list) lines.push(`- [[${p.title}]]${p.summary ? ` · ${p.summary}` : ""}`);
      lines.push("");
    }
    return wikiLinkHtml(lines.join("\n"), resolveTarget);
  }, [pages, meta]);

  const handleContentClick = (e: React.MouseEvent) => {
    const target = (e.target as HTMLElement).closest("[data-wiki-link]") as HTMLElement | null;
    if (!target) return;
    e.preventDefault();
    const id = target.getAttribute("data-wiki-link");
    if (id) void openPage(id);
  };

  const fixIssue = async (issue: Issue) => {
    if (!selectedPage) return;
    if (issue.description.startsWith("页面链接指向不存在的页面")) {
      const m = issue.description.match(/「(.+?)」/);
      const target = m?.[1] || "";
      const next = String(selectedPage.content || "").replace(new RegExp(`\\[\\[${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\|[^\\]]+)?\\]\\]`, "g"), target);
      try {
        const p = await invoke("wiki.savePage", { id: selectedPage.id, content: next, status: selectedPage.status === "reviewed" ? "reviewed" : "draft" });
        if (p) setSelectedPage(p);
        await refresh(); setIssueRev((v) => v + 1); setNotice("已移除失效链接标记");
      } catch (e) { setError(String((e as Error)?.message || e)); }
    } else if (issue.description.startsWith("页面缺少摘要")) {
      const first = String(selectedPage.content || "").split("\n").map((x) => x.replace(/^#+\s*/, "").trim()).find(Boolean) || "";
      try {
        const p = await invoke("wiki.savePage", { id: selectedPage.id, summary: first.slice(0, 180), status: selectedPage.status === "reviewed" ? "reviewed" : "draft" });
        if (p) setSelectedPage(p);
        await refresh(); setIssueRev((v) => v + 1); setNotice("已补充摘要");
      } catch (e) { setError(String((e as Error)?.message || e)); }
    } else if (issue.issue_type === "out_of_date") {
      startEdit();
      setIssuesOpen(false);
    } else {
      setError("这类问题需要在正文里补充引用来源后保存");
    }
  };
  const ignoreIssue = (issueId: string) => {
    const next = new Set(ignored); next.add(issueId); setIgnored(next); saveIgnoredIssues(next); setIssueRev((v) => v + 1);
  };

  /* sidebar tree rows */
  const folderPageCount = (folderId: string, type: PageType): number => {
    const ids = new Set<string>([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of folders) if (f.type === type && ids.has(f.parent) && !ids.has(f.id)) { ids.add(f.id); changed = true; }
    }
    return pages.filter((p) => { const m = metaOf(p, meta); return m.type === type && ids.has(m.folder); }).length;
  };

  if (view === "graph") {
    return (
      <>
        {error && <div className="kb-page-notice is-error" style={{ margin: "8px 24px 0" }}><span>{error}</span></div>}
        <WeKnoraGraph act={act} pages={graphPages} meta={meta} issues={allIssues} focusRequest={graphFocusRequest || graphFocus}
          onViewInBrowser={onOpenPageInBrowser} />
      </>
    );
  }

  const renderFolderRow = (folder: WikiFolder, depth: number): React.ReactNode => {
    const collapsed = collapsedFolders.has(folder.id);
    const childFolders = folders.filter((f) => f.type === folder.type && f.parent === folder.id);
    const directPages = pages.filter((p) => { const m = metaOf(p, meta); return m.type === folder.type && m.folder === folder.id; });
    const count = folderPageCount(folder.id, folder.type);
    const isRenaming = renamingFolder?.id === folder.id;
    return (
      <div key={folder.id}>
        <div className={`wiki-directory-item${folderMenu?.id === folder.id ? " wiki-directory-item--drop" : ""}`} style={{ "--wiki-tree-depth": depth } as CSSProperties} draggable={!isRenaming}
          onClick={() => setCollapsedFolders((prev) => { const next = new Set(prev); if (next.has(folder.id)) next.delete(folder.id); else next.add(folder.id); return next; })}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); const pid = e.dataTransfer.getData("text/wk-page"); if (pid) movePageToFolder(pid, folder.id); }}>
          <TIcon name={collapsed ? "chevron-right" : "chevron-down"} className="wiki-directory-toggle" size={14} />
          {isRenaming ? (
            <input className="wiki-directory-rename-input" autoFocus value={renamingFolder!.value} placeholder="请输入目录名称" onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenamingFolder({ ...renamingFolder!, value: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter") renameFolderCommit(); if (e.key === "Escape") setRenamingFolder(null); }}
              onBlur={renameFolderCommit} />
          ) : (
            <>
              <span className="wiki-directory-title">{folder.name}</span>
              <div className="wiki-tree-trailing">
                <span className="wiki-directory-count">{count}</span>
                <WPopup className="card-more-popup" open={folderMenu?.id === folder.id} onClose={() => setFolderMenu(null)} align="right" anchor={
                  <span className="wiki-directory-action wiki-directory-action--reveal" title="目录操作" role="button" tabIndex={0}
                    onClick={(e) => { e.stopPropagation(); setFolderMenu(folderMenu?.id === folder.id ? null : { id: folder.id, mode: "menu", value: "" }); }}>
                    <TIcon name="more" size={14} />
                  </span>
                }>
                  <div className="wiki-folder-menu" onClick={(e) => e.stopPropagation()}>
                    {folderMenu?.mode === "menu" && (
                      <div className="popup-menu">
                        <div className="popup-menu-item" onClick={() => setFolderMenu({ id: folder.id, mode: "create", value: "" })}><TIcon name="folder-add" className="menu-icon" size={15} /><span>新建子目录</span></div>
                        <div className="popup-menu-item" onClick={() => { setRenamingFolder({ id: folder.id, value: folder.name }); setFolderMenu(null); }}><TIcon name="edit" className="menu-icon" size={15} /><span>重命名目录</span></div>
                        <div className="popup-menu-item delete" onClick={() => setFolderMenu({ id: folder.id, mode: "delete", value: "" })}><TIcon name="delete" className="menu-icon" size={15} /><span>删除目录</span></div>
                      </div>
                    )}
                    {folderMenu?.mode === "create" && (
                      <div className="anchored-form-popup-inner">
                        <div className="anchored-form-popup-title">新建子目录</div>
                        <WInput autoFocus value={folderMenu.value} onChange={(v) => setFolderMenu({ ...folderMenu, value: v })} placeholder="请输入目录名称" onEnter={() => createFolder(folderMenu.value, folder.id)} />
                        <div className="anchored-form-popup-footer">
                          <WButton variant="outline" onClick={() => setFolderMenu(null)}>取消</WButton>
                          <WButton theme="primary" disabled={!folderMenu.value.trim()} onClick={() => createFolder(folderMenu.value, folder.id)}>确认</WButton>
                        </div>
                      </div>
                    )}
                    {folderMenu?.mode === "delete" && (
                      <div className="anchored-form-popup-inner">
                        <div className="anchored-form-popup-title">删除目录</div>
                        <div className="anchored-form-popup-body">确定要删除目录“{folder.name}”吗？</div>
                        <div className="anchored-form-popup-footer">
                          <WButton variant="outline" onClick={() => setFolderMenu(null)}>取消</WButton>
                          <WButton theme="danger" onClick={() => deleteFolder(folder.id)}>确认</WButton>
                        </div>
                      </div>
                    )}
                  </div>
                </WPopup>
              </div>
            </>
          )}
        </div>
        {!collapsed && (
          <>
            {childFolders.map((f) => renderFolderRow(f, depth + 1))}
            {directPages.map((p) => renderTreePage(p, depth + 1))}
          </>
        )}
      </div>
    );
  };
  const renderTreePage = (p: WikiPageSummary, depth: number) => {
    const m = metaOf(p, meta);
    return (
      <div key={p.id} className={`wiki-page-item wiki-page-item--tree${selectedPage?.id === p.id && !activeSystemView ? " active" : ""}`}
        style={{ "--wiki-tree-depth": depth } as CSSProperties} title={p.title} draggable
        onDragStart={(e) => e.dataTransfer.setData("text/wk-page", p.id)}
        onClick={() => void openPage(p.id)}>
        <TIcon name={typeIcon(m.type)} className={`wiki-page-file-icon wiki-page-file-icon--${m.type}`} size={14} />
        <span className="wiki-page-item-title">{p.title}</span>
      </div>
    );
  };

  const rootFolders = folders.filter((f) => f.type === activeTab && !f.parent);
  const rootPages = pages.filter((p) => { const m = metaOf(p, meta); return m.type === activeTab && !m.folder; });

  return (
    <>
      {error && <div className="kb-page-notice is-error" style={{ margin: "8px 24px 0" }}><span className="ellipsis">{error}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setError("")}><TIcon name="close" size={14} /></button></div>}
      {notice && <div className="kb-page-notice" style={{ margin: "8px 24px 0" }}><span className="ellipsis">{notice}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setNotice("")}><TIcon name="close" size={14} /></button></div>}
      <div className="wiki-browser">
        <aside className="wiki-sidebar">
          <div className="wiki-sidebar-header">
            <WInput value={searchQuery} onChange={setSearchQuery} placeholder="搜索 Wiki 页面..." prefix={<TIcon name="search" size={15} />} clearable />
          </div>
          <div className="wiki-page-list">
            {searchResults !== null ? (
              <>
                {searchResults.map((p) => (
                  <div key={p.id} className={`wiki-page-item${selectedPage?.id === p.id ? " active" : ""}`} onClick={() => void openPage(p.id)}>
                    <div className="wiki-page-item-title">{p.title}</div>
                    <div className="wiki-page-item-summary">{p.summary}</div>
                    <div className="wiki-page-item-meta"><span>{formatWikiDate(p.updatedAt)}</span></div>
                  </div>
                ))}
                {searchResults.length === 0 && !loading && <div className="wiki-empty-state"><p className="wiki-empty-desc">没有找到匹配的页面</p></div>}
              </>
            ) : (
              <>
                {indexPage && (
                  <>
                    <div className={`wiki-nav-item${activeSystemView === "index" ? " active" : ""}`} onClick={() => { setActiveSystemView("index"); setSelectedId(null); setSelectedPage(null); }}>
                      <TIcon name="catalog" className="wiki-nav-icon" size={15} /><span className="wiki-nav-text">索引</span>
                    </div>
                    <div className="wiki-sidebar-divider" />
                  </>
                )}
                <div className="wiki-tree-panel">
                  <div className="wiki-tab-bar">
                    <div className="wiki-tab-bar-scroll">
                      {PAGE_TYPES.map((tab) => (
                        <div key={tab.id} className={`wiki-tab${activeTab === tab.id ? " active" : ""}`} onClick={() => setActiveTab(tab.id)}>
                          <span className="wiki-tab-label">{tab.label}</span><span className="wiki-tab-count">{typeCounts[tab.id] || 0}</span>
                        </div>
                      ))}
                    </div>
                    <div className="wiki-tab-bar-actions">
                      <div className="wiki-view-toggle" role="group" aria-label="切换目录视图">
                        <button type="button" className={`wiki-view-toggle-btn${sidebarViewMode === "tree" ? " active" : ""}`} title="树形视图" aria-label="树形视图" aria-pressed={sidebarViewMode === "tree"} onClick={() => setSidebarViewMode("tree")}><TIcon name="tree-list" size={15} /></button>
                        <button type="button" className={`wiki-view-toggle-btn${sidebarViewMode === "list" ? " active" : ""}`} title="列表视图" aria-label="列表视图" aria-pressed={sidebarViewMode === "list"} onClick={() => setSidebarViewMode("list")}><TIcon name="view-list" size={15} /></button>
                      </div>
                      <button type="button" className="wiki-tab-bar-action" title="新建目录" aria-label="新建目录" disabled={sidebarViewMode !== "tree"} onClick={() => { setCreatingRootFolder(true); setNewFolderName(""); }}><TIcon name="folder-add" size={15} /></button>
                      <button type="button" className="wiki-tab-bar-action" title="新建页面" aria-label="新建页面" onClick={() => setCreateOpen(true)}><TIcon name="file-add" size={15} /></button>
                    </div>
                  </div>

                  {sidebarViewMode === "tree" ? (
                    <div className="wiki-tree-list">
                      {creatingRootFolder && (
                        <div className="wiki-directory-item wiki-directory-item--editing" style={{ "--wiki-tree-depth": 0 } as CSSProperties} onClick={(e) => e.stopPropagation()}>
                          <input className="wiki-directory-rename-input" autoFocus value={newFolderName} placeholder="请输入目录名称"
                            onChange={(e) => setNewFolderName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") createFolder(newFolderName, ""); if (e.key === "Escape") { setCreatingRootFolder(false); setNewFolderName(""); } }} />
                          <div className="wiki-tree-trailing wiki-folder-inline-actions">
                            <button type="button" className="wiki-folder-action-btn confirm" aria-label="确认" onClick={() => createFolder(newFolderName, "")}><TIcon name="check" size={16} /></button>
                            <button type="button" className="wiki-folder-action-btn cancel" aria-label="取消" onClick={() => { setCreatingRootFolder(false); setNewFolderName(""); }}><TIcon name="close" size={16} /></button>
                          </div>
                        </div>
                      )}
                      {rootFolders.map((f) => renderFolderRow(f, 0))}
                      {rootPages.map((p) => renderTreePage(p, 0))}
                    </div>
                  ) : (
                    <div className="wiki-group-scroller">
                      {rootFolders.map((f) => (
                        <div key={f.id} className="wiki-page-item wiki-page-item--list" onClick={() => setSelectedFolder(f.id)}>
                          <div className="wiki-page-item-title">{f.name}</div>
                          <div className="wiki-page-item-meta"><span>{folderPageCount(f.id, activeTab)} 个页面</span></div>
                        </div>
                      ))}
                      {rootPages.map((p) => (
                        <div key={p.id} className={`wiki-page-item wiki-page-item--list${selectedPage?.id === p.id ? " active" : ""}`} onClick={() => void openPage(p.id)}>
                          <div className="wiki-page-item-title">{p.title}</div>
                          <div className="wiki-page-item-summary">{p.summary}</div>
                          <div className="wiki-page-item-meta"><span>{formatWikiDate(p.updatedAt)}</span></div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {pages.length === 0 && !loading && (
                  <div className="wiki-empty-state">
                    <div className="wiki-empty-icon"><TIcon name="file-unknown" size={36} /></div>
                    <p className="wiki-empty-title">暂无 Wiki 页面</p>
                    <p className="wiki-empty-desc">上传文档并启用 Wiki 后将自动生成知识页面</p>
                  </div>
                )}
              </>
            )}
          </div>
        </aside>

        <div className="wiki-content">
          <div className="wiki-reader">
            <div className="wiki-reader-inner">
              {activeSystemView === "index" ? (
                <>
                  <div className="wiki-reader-header">
                    <div className="wiki-reader-title" role="heading" aria-level={2}>索引</div>
                    <div className="wiki-reader-meta"><WTag size="small" theme="default" variant="light-outline">分类目录</WTag></div>
                  </div>
                  {pages.length === 0 ? (
                    <div className="wiki-reader-empty"><p className="wiki-empty-title">暂无 Wiki 页面，请先上传文档</p></div>
                  ) : (
                    <div className="wiki-reader-body wiki-index-body" onClick={handleContentClick} dangerouslySetInnerHTML={{ __html: renderedIndex }} />
                  )}
                </>
              ) : selectedPage ? (
                <>
                  {editing && <div className="wiki-nav-bar"><a href="#" className="wiki-nav-back" onClick={(e) => { e.preventDefault(); setEditing(false); }}><TIcon name="arrow-left" size={14} /><span>返回页面</span></a></div>}
                  <div className="wiki-reader-header">
                    <div className="wiki-reader-title-row">
                      <div className="wiki-reader-title-block">
                        {editing ? (
                          <WInput className="wiki-edit-field wiki-edit-field--title" value={editForm.title} onChange={(v) => setEditForm({ ...editForm, title: v })} placeholder="页面标题" />
                        ) : (
                          <div className="wiki-reader-title" role="heading" aria-level={2}>
                            <span className="wiki-reader-title-text">{selectedPage.title}</span>
                            {selectedIssues.length > 0 && (
                              <WPopup className="wk-popup-plain" open={issuesOpen} onClose={() => setIssuesOpen(false)} align="left" width={560} anchor={
                                <span className="wiki-issue-trigger" title={`此页面存在 ${selectedIssues.length} 个待处理的知识冲突或错误`} onClick={() => setIssuesOpen((v) => !v)}>
                                  <TIcon name="error-circle-filled" size={18} style={{ color: "var(--td-warning-color)" }} />
                                </span>
                              }>
                                <div className="wiki-issue-popup-content">
                                  <div className="wiki-issue-popup-header">
                                    <div className="wiki-issue-popup-title"><span>内容优化建议 ({selectedIssues.length})</span></div>
                                  </div>
                                  <div className="wiki-issue-popup-list">
                                    {selectedIssues.map((issue) => (
                                      <div key={issue.id} className="wiki-issue-popup-item">
                                        <div className="wiki-issue-popup-main">
                                          <div className="wiki-issue-popup-tags">
                                            <WTag size="small" theme={issue.issue_type === "out_of_date" ? "default" : issue.issue_type === "contradictory_facts" ? "danger" : "warning"} variant="light">
                                              {issue.issue_type === "mixed_entities" ? "信息混杂" : issue.issue_type === "contradictory_facts" ? "事实冲突" : issue.issue_type === "out_of_date" ? "信息过时" : "需要关注"}
                                            </WTag>
                                          </div>
                                          <div className="wiki-issue-popup-desc">{issue.description}</div>
                                          <div className="wiki-issue-popup-meta">
                                            <span className="wiki-issue-popup-reporter">{issue.reported_by === "wiki-researcher-agent" ? "AI 巡检" : `由 ${issue.reported_by} 报告`}</span>
                                            <div className="wiki-issue-popup-actions">
                                              <span className="wiki-issue-popup-action" onClick={() => void fixIssue(issue)}>修复</span>
                                              <span className="wiki-issue-popup-action" style={{ color: "var(--td-text-color-placeholder)" }} onClick={() => ignoreIssue(issue.id)}>忽略误报</span>
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </WPopup>
                            )}
                          </div>
                        )}
                        <div className="wiki-reader-title-badges wiki-reader-title-badges--secondary">
                          {editing && <span className="wiki-badge wiki-badge--editing">编辑中</span>}
                          <span className="wiki-badge wiki-badge--type"><TIcon name={typeIcon(metaOf(selectedPage, meta).type)} size={14} />{TYPE_LABEL[metaOf(selectedPage, meta).type]}</span>
                          <span className="wiki-badge wiki-badge--ver">v{Math.max(1, 1 + (selectedPage.status === "reviewed" ? 1 : 0))} · {pageStatusLabel(selectedPage.status)}</span>
                          <span className="wiki-badge wiki-badge--source"><TIcon name="edit" size={12} />手动编辑</span>
                          {metaOf(selectedPage, meta).aliases.map((alias) => <span key={alias} className="wiki-badge wiki-badge--alias"><TIcon name="link" size={12} />{alias}</span>)}
                        </div>
                        {!editing && selectedPage.summary && <p className="wiki-reader-lead">{selectedPage.summary}</p>}
                        {editing && <WTextarea className="wiki-edit-field wiki-edit-field--summary" value={editForm.summary} onChange={(v) => setEditForm({ ...editForm, summary: v })} rows={2} placeholder="一句话摘要（用于索引列表）" />}
                      </div>
                      <div className="wiki-reader-aside">
                        <div className="wiki-reader-actions" role="toolbar" aria-label="页面操作">
                          {editing ? (
                            <>
                              <WButton theme="primary" size="small" loading={saving} onClick={() => void saveEdit()}>保存</WButton>
                              <WButton variant="text" size="small" disabled={saving} onClick={() => setEditing(false)}>取消</WButton>
                            </>
                          ) : (
                            <>
                              <button type="button" className="wiki-action-btn" title="编辑" aria-label="编辑" onClick={startEdit}><TIcon name="edit" size={15} /></button>
                              <button type="button" className="wiki-action-btn" title="历史" aria-label="历史" onClick={() => setHistoryOpen(true)}><TIcon name="history" size={15} /></button>
                              <button type="button" className="wiki-action-btn" title="在图谱中查看" aria-label="在图谱中查看" onClick={() => onViewGraph?.(selectedPage.id)}><TIcon name="chart-bubble" size={15} /></button>
                              <button type="button" className="wiki-action-btn wiki-action-btn--danger" title="删除" aria-label="删除" onClick={() => void deletePage()}><TIcon name="delete" size={15} /></button>
                            </>
                          )}
                        </div>
                        {!editing && <div className="wiki-reader-aside-meta"><span className="wiki-reader-aside-meta-item"><TIcon name="time" size={14} />{formatWikiDate(selectedPage.updatedAt)}</span></div>}
                      </div>
                    </div>
                  </div>
                  {editing ? (
                    <div className="wiki-page-editor">
                      <WTextarea className="wiki-edit-field wiki-edit-field--content" value={editForm.content} onChange={(v) => setEditForm({ ...editForm, content: v })} rows={20} placeholder="Markdown 正文，支持 [[页面链接]] 语法" />
                    </div>
                  ) : pageLoading ? (
                    <div className="wiki-reader-empty"><WSpin size={20} /></div>
                  ) : (
                    <div className="wiki-reader-body" onClick={handleContentClick} dangerouslySetInnerHTML={{ __html: renderedContent }} />
                  )}
                  {!editing && (
                    <footer className="wiki-reader-footer">
                      {(selectedPage.backlinks || []).length > 0 && (
                        <div className="wiki-reader-footer-row">
                          <span className="wiki-reader-footer-label">被链接</span>
                          <span className="wiki-reader-footer-value">
                            {(selectedPage.backlinks || []).map((b) => <a key={b.id} href="#" className="wiki-content-link" onClick={(e) => { e.preventDefault(); void openPage(b.id); }}>{b.title}</a>)}
                          </span>
                        </div>
                      )}
                      {(selectedPage.citations || []).length > 0 && (
                        <div className="wiki-reader-footer-row">
                          <span className="wiki-reader-footer-label">来源文档</span>
                          <span className="wiki-reader-footer-value">
                            {(selectedPage.citations || []).map((c) => (
                              <a key={c.id} href="#" className="wiki-content-link" onClick={(e) => { e.preventDefault(); onOpenSourceDoc?.(c.sourceId); }}>{c.source?.title || c.sourceId}</a>
                            ))}
                          </span>
                        </div>
                      )}
                    </footer>
                  )}
                </>
              ) : (
                <div className="wiki-reader-empty">
                  <div className="wiki-empty-icon"><TIcon name="browse" size={48} /></div>
                  {pages.length > 0 ? <p className="wiki-empty-title">从左侧选择一个页面查看内容</p> : (
                    <>
                      <p className="wiki-empty-title">暂无 Wiki 页面</p>
                      <p className="wiki-empty-desc">上传文档并启用 Wiki 后将自动生成知识页面</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* create page dialog */}
      <WModal open={createOpen} onClose={() => setCreateOpen(false)} title="新建 Wiki 页面" width={520} footer={<>
        <WButton onClick={() => setCreateOpen(false)}>取消</WButton>
        <WButton theme="primary" loading={creating} onClick={() => void submitCreatePage()}>确认</WButton>
      </>}>
        <div className="wiki-create-page-form">
          <div className="wiki-create-page-field">
            <label>标题</label>
            <WInput value={createForm.title} onChange={(v) => setCreateForm({ ...createForm, title: v, slug: createForm.slug || slugify(v) })} placeholder="请输入页面标题" />
          </div>
          <div className="wiki-create-page-field">
            <label>Slug（页面地址）</label>
            <WInput value={createForm.slug} onChange={(v) => setCreateForm({ ...createForm, slug: v })} placeholder="例如 concept/my-topic" />
            <div className="wiki-create-page-hint">由字母/数字/中划线组成，可用 / 分层，创建后不可修改</div>
          </div>
          <div className="wiki-create-page-field">
            <label>页面类型</label>
            <WSelect value={createForm.type} onChange={(v) => setCreateForm({ ...createForm, type: v as PageType })} options={[
              { value: "concept", label: "概念" }, { value: "entity", label: "实体" }, { value: "synthesis", label: "综述" }, { value: "comparison", label: "对比" },
            ]} />
          </div>
          <div className="wiki-create-page-field">
            <label>正文（可选）</label>
            <WTextarea value={createForm.content} onChange={(v) => setCreateForm({ ...createForm, content: v })} rows={6} placeholder="Markdown 正文，支持 [[页面链接]] 语法" />
          </div>
        </div>
      </WModal>

      {historyOpen && selectedPage && (
        <RevisionDrawer invoke={invoke} page={selectedPage} onClose={() => setHistoryOpen(false)}
          onReverted={(p) => { setSelectedPage(p); void refresh(); setNotice("已回滚到历史版本"); }} />
      )}

      {/* global issues drawer */}
      {globalIssuesOpen && (
        <div className="wk-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setGlobalIssuesOpen(false); }}>
          <aside className="wk-doc-drawer wiki-global-issues-drawer" role="dialog" aria-modal="true" aria-label="全库待修复内容问题">
            <header className="wk-doc-drawer-head">
              <div className="doc-drawer-header-text"><div className="doc-drawer-header-title">全库待修复内容问题</div></div>
              <button type="button" className="wk-dialog-close" title="关闭" aria-label="关闭" onClick={() => setGlobalIssuesOpen(false)}><TIcon name="close" size={16} /></button>
            </header>
            <div className="wk-doc-drawer-body">
              <div className="wiki-issue-popup-list">
                {allIssues.length === 0 && <div style={{ padding: 40, textAlign: "center", color: "var(--td-text-color-placeholder)" }}>暂无待处理的内容问题</div>}
                {allIssues.map((issue) => (
                  <div key={issue.id} className="wiki-issue-popup-item">
                    <div className="wiki-issue-popup-main">
                      <div className="wiki-issue-popup-tags">
                        <WTag size="small" theme={issue.issue_type === "out_of_date" ? "default" : "warning"} variant="light">
                          {issue.issue_type === "out_of_date" ? "信息过时" : "需要关注"}
                        </WTag>
                      </div>
                      <div className="wiki-issue-popup-desc">
                        <div style={{ fontWeight: 500, marginBottom: 4, color: "var(--td-brand-color)", cursor: "pointer" }} onClick={() => { setGlobalIssuesOpen(false); void openPage(issue.pageId); setIssuesOpen(true); }}>
                          <TIcon name="link" size={12} /> 页面: {issue.title}
                        </div>
                        {issue.description}
                      </div>
                      <div className="wiki-issue-popup-meta">
                        <span className="wiki-issue-popup-reporter">由 {issue.reported_by} 报告</span>
                        <div className="wiki-issue-popup-actions">
                          <span className="wiki-issue-popup-action" onClick={() => { setGlobalIssuesOpen(false); void openPage(issue.pageId); setIssuesOpen(true); }}><TIcon name="arrow-right-circle" size={14} style={{ marginRight: 4 }} />去处理</span>
                          <span className="wiki-issue-popup-action" style={{ color: "var(--td-text-color-placeholder)" }} onClick={() => ignoreIssue(issue.id)}>忽略误报</span>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      )}
      {allIssues.length > 0 && !globalIssuesOpen && (
        <button type="button" className="wiki-global-issues-status wk-global-issues-fab" onClick={() => setGlobalIssuesOpen(true)} title="查看全库待修复内容问题">
          <TIcon name="error-circle" size={14} style={{ color: "var(--td-warning-color)" }} />
          <span className="queue-text">待修复内容问题: {allIssues.length} 项</span>
        </button>
      )}
    </>
  );
}
