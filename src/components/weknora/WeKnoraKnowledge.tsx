import { useCallback, useEffect, useMemo, useState } from "react";
import { TIcon, WInput, WTextarea, WButton, WPopup, WModal, WCheckbox } from "./ui";
import { WeKnoraDocuments } from "./WeKnoraDocuments";
import { WeKnoraWiki } from "./WeKnoraWiki";
import { WeKnoraGallery } from "./WeKnoraGallery";
import { PageHeader } from "../PageHeader";
import { useT } from "../../i18n";

type Act = (type: string, payload?: unknown) => Promise<any>;
type Tab = "documents" | "wiki" | "graph" | "gallery";
type Indexing = { vectorEnabled: boolean; keywordEnabled: boolean; wikiEnabled: boolean };
type Kb = {
  id: string; name: string; description: string; type: "document" | "faq";
  indexing_strategy: Indexing; is_pinned: boolean; knowledge_count: number;
  created_at: number; updated_at: number;
};

const TABS: { id: Tab; label: string; icon: string; tip: string }[] = [
  { id: "documents", label: "文档", icon: "file", tip: "上传和管理原始文档" },
  { id: "wiki", label: "Wiki", icon: "catalog", tip: "由文档自动整理生成的 Wiki 页面" },
  { id: "graph", label: "图谱", icon: "chart-bubble", tip: "Wiki 页面之间的引用关系图（即页面链接图谱），与「知识库设置 → 知识图谱」中基于 LLM 抽取的实体-关系图谱不是同一个概念" },
  { id: "gallery", label: "画廊", icon: "image", tip: "浏览从文档中解析出的全部图片" },
];
const DEFAULT_STRATEGY: Indexing = { vectorEnabled: true, keywordEnabled: true, wikiEnabled: true };

type EditorState = {
  mode: "create" | "edit";
  id?: string;
  name: string; description: string; type: "document" | "faq";
  vectorEnabled: boolean; keywordEnabled: boolean; wikiEnabled: boolean;
};

function fmtDate(ms?: number) {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function WeKnoraKnowledge({ act }: { act: Act }) {
  const t = useT();
  const [kbs, setKbs] = useState<Kb[]>([]);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [view, setView] = useState<"list" | "detail">("list");
  const [activeKbId, setActiveKbId] = useState<string>(() => {
    try { return localStorage.getItem("weknora_current_kb_v1") || ""; } catch { return ""; }
  });
  const [tab, setTab] = useState<Tab>("documents");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [menuKb, setMenuKb] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Kb | null>(null);
  const [busy, setBusy] = useState("");
  const [wikiOpen, setWikiOpen] = useState<{ id: string; n: number } | null>(null);
  const [docOpen, setDocOpen] = useState<{ id: string; n: number } | null>(null);
  const [graphFocus, setGraphFocus] = useState<{ slug: string; n: number } | null>(null);

  const loadBases = useCallback(async (): Promise<Kb[]> => {
    try {
      const res = await act("knowledgeBases");
      const list: Kb[] = Array.isArray(res) ? res.map((item: any) => ({
        ...item,
        description: item.description || "",
        type: item.type === "faq" ? "faq" : "document",
        indexing_strategy: { ...DEFAULT_STRATEGY, ...(item.indexing_strategy || {}) },
        is_pinned: Boolean(item.is_pinned),
        knowledge_count: Number(item.knowledge_count) || 0,
      })) : [];
      if (!list.length) {
        const fallback: Kb = { id: "default", name: "默认知识库", description: "", type: "document", indexing_strategy: DEFAULT_STRATEGY, is_pinned: false, knowledge_count: 0, created_at: 0, updated_at: 0 };
        setKbs([fallback]);
        return [fallback];
      }
      setKbs(list);
      setActiveKbId((cur) => {
        if (cur && list.some((k) => k.id === cur)) return cur;
        const stored = (() => { try { return localStorage.getItem("weknora_current_kb_v1") || ""; } catch { return ""; } })();
        if (stored && list.some((k) => k.id === stored)) return stored;
        return list[0].id;
      });
      return list;
    } catch (e) { setError(String((e as Error)?.message || e)); return []; } finally { setLoadingKbs(false); }
  }, [act]);

  useEffect(() => { void loadBases(); }, [loadBases]);
  useEffect(() => {
    if (notice) { const timer = window.setTimeout(() => setNotice(""), 3500); return () => window.clearTimeout(timer); }
  }, [notice]);

  const activeKb = useMemo(() => kbs.find((k) => k.id === activeKbId) || kbs[0] || null, [kbs, activeKbId]);
  const otherKbs = useMemo(() => kbs.filter((k) => k.id !== activeKb?.id).map((k) => ({ id: k.id, name: k.name })), [kbs, activeKb]);

  const rememberKb = (id: string) => {
    setActiveKbId(id);
    try { localStorage.setItem("weknora_current_kb_v1", id); } catch { /* ignore */ }
  };
  const openKb = (kb: Kb) => {
    rememberKb(kb.id);
    setTab("documents");
    setView("detail");
    setSwitchOpen(false);
  };
  const backToList = () => { setView("list"); setInfoOpen(false); setSwitchOpen(false); void loadBases(); };
  const switchKb = (kb: Kb) => {
    rememberKb(kb.id);
    setSwitchOpen(false);
    setInfoOpen(false);
    if ((tab === "wiki" || tab === "graph") && kb.indexing_strategy.wikiEnabled === false) setTab("documents");
  };
  const availableTabs = useMemo(() => {
    const wikiEnabled = activeKb?.indexing_strategy?.wikiEnabled !== false;
    return TABS.filter((item) => wikiEnabled || (item.id !== "wiki" && item.id !== "graph"));
  }, [activeKb]);

  /* KB editor */
  const openCreate = () => {
    setMenuKb(null); setSwitchOpen(false);
    setEditor({ mode: "create", name: "", description: "", type: "document", vectorEnabled: true, keywordEnabled: true, wikiEnabled: true });
  };
  const openEdit = (kb: Kb) => {
    setMenuKb(null); setInfoOpen(false);
    setEditor({
      mode: "edit", id: kb.id, name: kb.name, description: kb.description, type: kb.type,
      vectorEnabled: kb.indexing_strategy.vectorEnabled !== false,
      keywordEnabled: kb.indexing_strategy.keywordEnabled !== false,
      wikiEnabled: kb.indexing_strategy.wikiEnabled !== false,
    });
  };
  const saveEditor = async () => {
    if (!editor || saving) return;
    if (!editor.name.trim()) { setError("请填写知识库名称"); return; }
    setSaving(true);
    try {
      const payload = {
        name: editor.name.trim(), description: editor.description.trim(), type: editor.type,
        indexingStrategy: { vectorEnabled: editor.vectorEnabled, keywordEnabled: editor.keywordEnabled, wikiEnabled: editor.wikiEnabled },
      };
      let created: any = null;
      if (editor.mode === "create") created = await act("knowledgeBaseCreate", payload);
      else await act("knowledgeBaseUpdate", { id: editor.id, ...payload });
      setEditor(null);
      const list = await loadBases();
      if (editor.mode === "create" && created?.id) {
        rememberKb(created.id); setView("detail"); setTab("documents");
        setNotice("知识库已创建");
      } else {
        setNotice("知识库已更新");
        if (!list.some((k) => k.id === activeKbId) && list[0]) rememberKb(list[0].id);
      }
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setSaving(false); }
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy("delete");
    try {
      await act("knowledgeBaseDelete", { id: deleting.id });
      setDeleting(null);
      const list = await loadBases();
      if (activeKbId === deleting.id) {
        if (list[0]) rememberKb(list[0].id); else setView("list");
      }
      setNotice("知识库已删除");
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setBusy(""); }
  };
  const togglePin = async (kb: Kb) => {
    setMenuKb(null);
    try {
      await act("knowledgeBaseUpdate", { id: kb.id, is_pinned: !kb.is_pinned });
      await loadBases();
      setNotice(kb.is_pinned ? "已取消置顶" : "已置顶");
    } catch (e) { setError(String((e as Error)?.message || e)); }
  };
  const duplicate = async (kb: Kb) => {
    setMenuKb(null);
    try {
      await act("knowledgeBaseDuplicate", { id: kb.id });
      await loadBases();
      setNotice("知识库副本已创建（不包含知识内容）");
    } catch (e) { setError(String((e as Error)?.message || e)); }
  };

  const openBrowserPage = (id: string) => { setWikiOpen({ id, n: Date.now() }); setTab("wiki"); };
  const viewInGraph = (slug: string) => { setGraphFocus({ slug, n: Date.now() }); setTab("graph"); };
  const openSourceDoc = (docId: string) => { setDocOpen({ id: docId, n: Date.now() }); setTab("documents"); };

  const filteredKbs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? kbs.filter((kb) => `${kb.name} ${kb.description}`.toLowerCase().includes(q)) : kbs;
    return [...list].sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || (b.updated_at || 0) - (a.updated_at || 0));
  }, [kbs, search]);

  return (
    <div className="workbench notes-page kb-weknora weknora-page">
      <div className="kb-a11y-hidden" aria-hidden="true"><PageHeader title={t("page.knowledge")} /></div>
      {error && <div className="kb-page-notice is-error" style={{ margin: "12px 24px 0" }}><span className="ellipsis">{error}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setError("")}><TIcon name="close" size={14} /></button></div>}
      {notice && <div className="kb-page-notice" style={{ margin: "12px 24px 0" }}><span className="ellipsis">{notice}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setNotice("")}><TIcon name="close" size={14} /></button></div>}

      {view === "list" ? (
        <div className="kb-list-container">
          <div className="kb-list-content">
            <div className="header">
              <div className="header-title">
                <div className="title-row">
                  <div className="wk-kb-list-title" role="heading" aria-level={1}><TIcon name="catalog" size={24} />知识库</div>
                  <div className="header-actions">
                    <WButton variant="text" icon={<TIcon name="folder-add" size={16} />} onClick={openCreate}>新建知识库</WButton>
                  </div>
                </div>
              </div>
            </div>
            <div className="wk-kb-list-toolbar">
              <WInput className="wk-kb-list-search" value={search} onChange={setSearch} placeholder="搜索知识库..." prefix={<TIcon name="search" size={15} />} clearable />
            </div>
            <div className="kb-list-main">
              {loadingKbs ? (
                <div className="kb-card-wrap">
                  {[1, 2, 3].map((n) => <div key={n} className="kb-card" style={{ opacity: .55 }}><div className="card-header"><span className="wk-kb-avatar wk-kb-avatar--document" /><span className="card-title">加载中…</span></div><div className="card-content"><div className="card-description">…</div></div></div>)}
                </div>
              ) : filteredKbs.length === 0 ? (
                <div className="wk-kb-list-empty">
                  <div className="wiki-empty-icon"><TIcon name="folder-open" size={36} /></div>
                  <p className="wiki-empty-title">{search.trim() ? "没有找到匹配的知识库" : "暂无知识库"}</p>
                  <p className="wiki-empty-desc">{search.trim() ? "换一个关键词试试" : "点击「新建知识库」按钮创建第一个知识库"}</p>
                  {search.trim() ? <WButton variant="outline" onClick={() => setSearch("")}>清除搜索</WButton> : <WButton theme="primary" onClick={openCreate} icon={<TIcon name="folder-add" size={15} />}>新建知识库</WButton>}
                </div>
              ) : (
                <div className="kb-card-wrap">
                  {filteredKbs.map((kb) => (
                    <div key={kb.id} className={`kb-card kb-type-${kb.type}`} role="link" tabIndex={0} onClick={() => openKb(kb)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openKb(kb); } }}>
                      <div className="card-header">
                        <span className={`wk-kb-avatar wk-kb-avatar--${kb.type}`}><TIcon name={kb.type === "faq" ? "chat" : "file"} size={15} /></span>
                        <span className="card-title" title={kb.name}><span className="card-title-text">{kb.name}</span></span>
                        <WPopup className="card-more-popup" open={menuKb === kb.id} onClose={() => setMenuKb(null)} align="right" anchor={
                          <button type="button" className="more-wrap" aria-label="更多操作" title="更多操作" onClick={(e) => { e.stopPropagation(); setMenuKb(menuKb === kb.id ? null : kb.id); }}>
                            <TIcon name="more" size={16} />
                          </button>
                        }>
                          <div className="popup-menu" onClick={(e) => e.stopPropagation()}>
                            <div className="popup-menu-item" onClick={() => void togglePin(kb)}><TIcon name="focus" className="menu-icon" size={15} /><span>{kb.is_pinned ? "取消置顶" : "置顶"}</span></div>
                            <div className="popup-menu-item" onClick={() => void duplicate(kb)}><TIcon name="file-copy" className="menu-icon" size={15} /><span>创建副本</span></div>
                            <div className="popup-menu-item" onClick={() => openEdit(kb)}><TIcon name="settings" className="menu-icon" size={15} /><span>设置</span></div>
                            <div className="popup-menu-item delete" onClick={() => { setMenuKb(null); setDeleting(kb); }}><TIcon name="delete" className="menu-icon" size={15} /><span>删除</span></div>
                          </div>
                        </WPopup>
                      </div>
                      <div className="card-content">
                        <div className={`card-description${kb.description ? "" : " is-empty"}`} title={kb.description || "暂无描述"}>{kb.description || "暂无描述"}</div>
                      </div>
                      <div className="card-bottom">
                        <div className="feature-badges">
                          <div className="feature-badge is-count" title={kb.type === "faq" ? "问答型知识库" : "文档型知识库"}>
                            <TIcon name={kb.type === "faq" ? "chat" : "file"} size={14} />
                            <span className="badge-count">{kb.knowledge_count} 个文档</span>
                          </div>
                          {kb.indexing_strategy.wikiEnabled !== false && (
                            <div className="feature-badge wiki" title="Wiki 知识库"><TIcon name="catalog" size={14} /><span>Wiki</span></div>
                          )}
                          {kb.indexing_strategy.vectorEnabled && (
                            <div className="feature-badge" title="RAG 检索"><TIcon name="search" size={14} /></div>
                          )}
                        </div>
                        <span className="wk-kb-time" title="更新时间">{fmtDate(kb.updated_at || kb.created_at)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeKb ? (
        <div className="knowledge-layout">
          <div className="document-header">
            <div className="document-header-title">
              <div className="document-title-row">
                <div className="document-breadcrumb" role="heading" aria-level={1}>
                  <button type="button" className="breadcrumb-link" onClick={backToList}>知识库</button>
                  <TIcon name="chevron-right" className="breadcrumb-separator" size={12} />
                  <WPopup className="wk-menu wk-kb-switch-pop" open={switchOpen} onClose={() => setSwitchOpen(false)} align="left" width={240} anchor={
                    <button type="button" className="breadcrumb-link dropdown" title={activeKb.name} aria-expanded={switchOpen} onClick={() => setSwitchOpen((v) => !v)}>
                      <span>{activeKb.name}</span><TIcon name="chevron-down" size={14} />
                    </button>
                  }>
                    <div className="popup-menu">
                      {kbs.map((kb) => (
                        <button key={kb.id} type="button" className={`popup-menu-item${kb.id === activeKb.id ? " active" : ""}`} onClick={() => switchKb(kb)}>
                          <TIcon name={kb.type === "faq" ? "chat" : "file"} className="menu-icon" size={14} /><span>{kb.name}</span>
                          {kb.id === activeKb.id && <TIcon name="check" size={14} style={{ marginLeft: "auto" }} />}
                        </button>
                      ))}
                      <div className="wk-menu-sep" />
                      <button type="button" className="popup-menu-item" onClick={openCreate}><TIcon name="folder-add" className="menu-icon" size={14} /><span>新建知识库</span></button>
                    </div>
                  </WPopup>
                  <TIcon name="chevron-right" className="breadcrumb-separator" size={12} />
                  <div className="kb-view-tabs" role="tablist" aria-label="知识库视图">
                    {availableTabs.map((item) => (
                      <button key={item.id} type="button" role="tab" className={`kb-view-tab${tab === item.id ? " active" : ""}`}
                        aria-selected={tab === item.id} title={item.tip} onClick={() => setTab(item.id)}>
                        <TIcon name={item.icon} size={16} /><span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="kb-title-actions">
                  <WPopup className="wk-popup-plain" open={infoOpen} onClose={() => setInfoOpen(false)} width={320} anchor={
                    <button type="button" className="kb-info-button" title="知识库信息" aria-label="知识库信息" onClick={() => setInfoOpen((v) => !v)}>
                      <TIcon name="info-circle" size={16} />
                    </button>
                  }>
                    <div className="wk-kb-info">
                      <div className="wk-kb-info-title">{activeKb.name}</div>
                      <div className="wk-kb-info-desc">{activeKb.description || "暂无描述"}</div>
                      <div className="wk-kb-info-row"><span>文档数量</span><b>{activeKb.knowledge_count} 个文档</b></div>
                      <div className="wk-kb-info-row"><span>索引策略</span><b>{[activeKb.indexing_strategy.vectorEnabled && "RAG 检索", activeKb.indexing_strategy.wikiEnabled !== false && "Wiki 知识库"].filter(Boolean).join(" · ") || "仅关键词"}</b></div>
                      <div className="wk-kb-info-row"><span>类型</span><b>{activeKb.type === "faq" ? "问答型知识库" : "文档型知识库"}</b></div>
                    </div>
                  </WPopup>
                  <button type="button" className="kb-settings-button" title="设置" aria-label="设置" onClick={() => openEdit(activeKb)}>
                    <TIcon name="settings" size={16} />
                  </button>
                </div>
              </div>
              {activeKb.description && <p className="document-subtitle">{activeKb.description}</p>}
            </div>
          </div>

          {tab === "documents" && (
            <div className="kb-tab-panel">
              <WeKnoraDocuments act={act} kb={activeKb.id} kbName={activeKb.name} otherKbs={otherKbs}
                openRequest={docOpen} />
            </div>
          )}
          {tab === "wiki" && (
            <div className="kb-tab-panel is-wiki">
              <WeKnoraWiki act={act} view="browser" kb={activeKb.id} openRequest={wikiOpen} onViewGraph={viewInGraph} onOpenSourceDoc={openSourceDoc} onOpenPageInBrowser={openBrowserPage} />
            </div>
          )}
          {tab === "graph" && (
            <div className="kb-tab-panel is-wiki">
              <WeKnoraWiki act={act} view="graph" kb={activeKb.id} graphFocusRequest={graphFocus} openRequest={wikiOpen} onViewGraph={viewInGraph} onOpenSourceDoc={openSourceDoc} onOpenPageInBrowser={openBrowserPage} />
            </div>
          )}
          {tab === "gallery" && (
            <div className="kb-tab-panel">
              <WeKnoraGallery act={act} kb={activeKb.id} onOpenSourceDoc={openSourceDoc} />
            </div>
          )}
        </div>
      ) : (
        <div className="wk-kb-list-empty" style={{ minHeight: 400 }}><WButton onClick={backToList}>返回知识库列表</WButton></div>
      )}

      {/* KB editor modal */}
      <WModal open={Boolean(editor)} onClose={() => setEditor(null)} title={editor?.mode === "create" ? "新建知识库" : "编辑知识库"} width={560}
        footer={<>
          <WButton onClick={() => setEditor(null)} disabled={saving}>取消</WButton>
          <WButton theme="primary" loading={saving} onClick={() => void saveEditor()}>确定</WButton>
        </>}>
        {editor && (
          <div className="wk-kb-editor">
            <div className="wk-kb-editor-field">
              <label>类型</label>
              <div className="wk-kb-type-options" role="radiogroup" aria-label="知识库类型">
                <button type="button" role="radio" aria-checked={editor.type === "document"} disabled={editor.mode === "edit"}
                  className={`wk-kb-type-option${editor.type === "document" ? " active" : ""}`} onClick={() => setEditor({ ...editor, type: "document" })}>
                  <TIcon name="file" size={16} /><span>文档型知识库</span>
                </button>
                <button type="button" role="radio" aria-checked={editor.type === "faq"} disabled={editor.mode === "edit"}
                  className={`wk-kb-type-option${editor.type === "faq" ? " active" : ""}`} onClick={() => setEditor({ ...editor, type: "faq" })}>
                  <TIcon name="chat" size={16} /><span>问答型知识库</span>
                </button>
              </div>
              <div className="wk-kb-editor-hint">文档型知识库支持上传文档并自动整理为 Wiki；问答型知识库按问答对组织内容。</div>
            </div>
            <div className="wk-kb-editor-field">
              <label>索引策略</label>
              <div className="wk-kb-indexing-grid">
                <button type="button" className={`wk-kb-indexing-item${editor.vectorEnabled ? " is-checked" : ""}`}
                  onClick={() => setEditor({ ...editor, vectorEnabled: !editor.vectorEnabled })}>
                  <WCheckbox checked={editor.vectorEnabled} onChange={() => {}} label={<span>RAG 检索</span>} />
                  <span className="wk-kb-indexing-desc">对文档分块建立关键词与向量索引，支持问答检索</span>
                </button>
                <button type="button" className={`wk-kb-indexing-item${editor.wikiEnabled ? " is-checked" : ""}`}
                  onClick={() => setEditor({ ...editor, wikiEnabled: !editor.wikiEnabled })}>
                  <WCheckbox checked={editor.wikiEnabled} onChange={() => {}} label={<span>Wiki 知识库</span>} />
                  <span className="wk-kb-indexing-desc">由文档自动整理生成 Wiki 页面，支持页面链接图谱</span>
                </button>
              </div>
            </div>
            <div className="wk-kb-editor-field">
              <label>名称 <em>*</em></label>
              <WInput value={editor.name} onChange={(v) => setEditor({ ...editor, name: v })} placeholder="请输入知识库名称" />
            </div>
            <div className="wk-kb-editor-field">
              <label>描述</label>
              <WTextarea value={editor.description} onChange={(v) => setEditor({ ...editor, description: v })} rows={3} placeholder="请输入知识库描述" />
            </div>
            {editor.mode === "edit" && editor.id && (
              <div className="wk-kb-editor-field">
                <label>知识库 ID</label>
                <code className="wk-kb-id-value" title={editor.id}>{editor.id}</code>
              </div>
            )}
          </div>
        )}
      </WModal>

      {/* delete confirm */}
      <WModal open={Boolean(deleting)} onClose={() => setDeleting(null)} title="删除确认" width={420}
        footer={<>
          <WButton onClick={() => setDeleting(null)} disabled={busy === "delete"}>取消</WButton>
          <WButton theme="danger" loading={busy === "delete"} onClick={() => void confirmDelete()}>删除</WButton>
        </>}>
        <p style={{ margin: 0 }}>确认要删除知识库“{deleting?.name}”？删除后不可恢复，其中的文档与目录会一并移除。</p>
      </WModal>
    </div>
  );
}
