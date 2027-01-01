import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { TIcon, WInput, WButton, WCheckbox, WTag, WSpin, WPopup, WTextarea } from "./ui";

type Act = (type: string, payload?: unknown) => Promise<any>;

type RawImg = {
  id: string; docId: string; docTitle: string; page: number; kind: "image" | "page";
  title: string; dataUrl: string; bytes?: number; indexedAt?: number; caption?: string; text?: string;
};
type Img = RawImg & { source_name: string; ocr_text: string; created_at: number; url: string; ratio: number };

const SEARCH_FIELDS = [
  { id: "caption", label: "描述" },
  { id: "ocr", label: "OCR 文本" },
  { id: "source", label: "来源文档" },
] as const;
type Verdict = "default" | "off" | "on";
type AttrDef = { id: string; label: string; hint?: string; values: { value: string; label: string; test: (img: Img) => boolean }[] };

const ATTR_DEFS: AttrDef[] = [
  { id: "kind", label: "图片类型", values: [
    { value: "image", label: "图片文档", test: (i) => i.kind === "image" },
    { value: "page", label: "文档页图", test: (i) => i.kind === "page" },
  ] },
  { id: "text", label: "文字内容", values: [
    { value: "with", label: "有文字", test: (i) => Boolean(i.text?.trim()) },
    { value: "without", label: "无文字", test: (i) => !i.text?.trim() },
  ] },
];

const SORT_FIELDS = [
  { id: "created_at", label: "创建时间" },
  { id: "page", label: "文档页码" },
  { id: "caption", label: "图片描述" },
];

const fmtDate = (ms?: number) => {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const fmtTime = (ms?: number) => {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${fmtDate(ms)} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function WeKnoraGallery({ act, kb = "default", onOpenSourceDoc }: { act: Act; kb?: string; onOpenSourceDoc?: (docId: string) => void }) {
  const [items, setItems] = useState<Img[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [searchFields, setSearchFields] = useState<Set<string>>(new Set(["caption", "ocr", "source"]));
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [sourceDocIds, setSourceDocIds] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState("page");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("asc");
  const [sourceOpen, setSourceOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const [gridWidth, setGridWidth] = useState(900);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const res = await act("knowledgeGallery", { limit: 240, renderFirst: true, kb: kb || "default" });
      const list: RawImg[] = Array.isArray(res?.items) ? res.items : [];
      const mapped: Img[] = list.map((it) => ({
        ...it,
        source_name: it.docTitle || "未命名文档",
        ocr_text: it.text || "",
        created_at: Number(it.indexedAt || 0),
        url: it.dataUrl,
        ratio: it.kind === "image" ? 4 / 3 : 3 / 4,
        caption: it.caption || it.title || it.docTitle || "",
      }));
      setItems(mapped);
      setTotal(Number(res?.total) || mapped.length);
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setLoading(false); }
  }, [act, kb]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const el = gridRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setGridWidth(el.clientWidth || 900));
    ro.observe(el);
    setGridWidth(el.clientWidth || 900);
    return () => ro.disconnect();
  }, [loading]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (searchFields.size !== SEARCH_FIELDS.length) n += 1;
    n += Object.values(verdicts).filter((v) => v !== "default").length;
    return n;
  }, [searchFields, verdicts]);

  const narrowed = Boolean(keyword.trim() || sourceDocIds.length || activeFilterCount);

  const filtered = useMemo(() => {
    let list = items;
    const q = keyword.trim().toLowerCase();
    if (q) {
      const fields = searchFields.size ? searchFields : new Set(SEARCH_FIELDS.map((f) => f.id));
      list = list.filter((img) => {
        if (fields.has("caption") && String(img.caption || "").toLowerCase().includes(q)) return true;
        if (fields.has("ocr") && String(img.ocr_text || "").toLowerCase().includes(q)) return true;
        if (fields.has("source") && String(img.source_name || "").toLowerCase().includes(q)) return true;
        return false;
      });
    }
    if (sourceDocIds.length) {
      const set = new Set(sourceDocIds);
      list = list.filter((img) => set.has(img.docId));
    }
    const verdictFor = (attr: AttrDef, img: Img): Verdict[] => attr.values.map((v) => ({ value: v.value, verdict: verdicts[`${attr.id}:${v.value}`] || "default", matches: v.test(img) })).filter((x) => x.matches).map((x) => x.verdict as Verdict);
    list = list.filter((img) => {
      let forcedOn = false;
      for (const attr of ATTR_DEFS) {
        const matched = verdictFor(attr, img);
        if (matched.includes("off")) return false;
        if (matched.includes("on")) forcedOn = true;
      }
      return forcedOn || true;
    });
    const sorted = [...list];
    if (sortBy === "created_at") sorted.sort((a, b) => (sortOrder === "asc" ? 1 : -1) * (a.created_at - b.created_at));
    else if (sortBy === "page") sorted.sort((a, b) => (sortOrder === "asc" ? 1 : -1) * ((a.page || 0) - (b.page || 0) || a.source_name.localeCompare(b.source_name)));
    else sorted.sort((a, b) => (sortOrder === "asc" ? 1 : -1) * String(a.caption || "").localeCompare(String(b.caption || "")));
    return sorted;
  }, [items, keyword, searchFields, sourceDocIds, verdicts, sortBy, sortOrder]);

  const sources = useMemo(() => {
    const map = new Map<string, { id: string; name: string; created_at: number }>();
    for (const it of items) {
      const cur = map.get(it.docId);
      if (!cur) map.set(it.docId, { id: it.docId, name: it.source_name, created_at: it.created_at });
    }
    return [...map.values()].sort((a, b) => b.created_at - a.created_at).map((s) => ({ ...s, docName: s.name } as any));
  }, [items]);

  const clearAll = () => { setKeyword(""); setSourceDocIds([]); setSearchFields(new Set(SEARCH_FIELDS.map((f) => f.id))); setVerdicts({}); };
  const clearFilters = () => { setSearchFields(new Set(SEARCH_FIELDS.map((f) => f.id))); setVerdicts({}); };

  const columns = Math.max(1, Math.floor((gridWidth + 12) / (180 + 12)));
  const cardWidth = (gridWidth - (columns - 1) * 12) / columns;
  const spanOf = (img: Img) => {
    const thumbH = Math.round(cardWidth / Math.max(0.5, img.ratio));
    const metaH = 60;
    return Math.max(12, Math.ceil((thumbH + metaH + 12) / 13));
  };

  const selected = viewerIndex !== null ? filtered[viewerIndex] || null : null;

  return (
    <div className="image-gallery">
      {error && <div className="kb-page-notice is-error" style={{ marginBottom: 8 }}><span className="ellipsis">{error}</span><span className="spacer" /><button type="button" title="关闭" aria-label="关闭" onClick={() => setError("")}><TIcon name="close" size={14} /></button></div>}
      <div className="ig-toolbar">
        <div className="ig-toolbar__summary">
          <span className="ig-toolbar__title">全部图片</span>
          <span className="ig-toolbar__count">{narrowed ? `筛选出 ${filtered.length} 张` : `共 ${total} 张`}</span>
        </div>
        <div className="ig-toolbar__trailing">
          <WInput className="ig-search" value={keyword} onChange={setKeyword} placeholder="搜索图片描述或文字" prefix={<TIcon name="search" size={16} />} clearable />
          <WPopup className="gallery-toolbar-popup wk-popup-plain" open={sourceOpen} onClose={() => setSourceOpen(false)} width={340} anchor={
            <button type="button" className={`ig-tool-btn${sourceOpen || sourceDocIds.length ? " active" : ""}`} aria-expanded={sourceOpen} onClick={() => setSourceOpen((v) => !v)}>
              <TIcon name="file" size={16} />按文档{sourceDocIds.length > 0 && <span className="ig-tool-btn__count">{sourceDocIds.length}</span>}
            </button>
          }>
            <SourcePicker sources={sources} selected={sourceDocIds} onChange={setSourceDocIds} />
          </WPopup>
          <WPopup className="gallery-toolbar-popup wk-popup-plain" open={filterOpen} onClose={() => setFilterOpen(false)} width={380} align="right" anchor={
            <button type="button" className={`ig-tool-btn${filterOpen || activeFilterCount ? " active" : ""}`} aria-expanded={filterOpen} onClick={() => setFilterOpen((v) => !v)}>
              <TIcon name="filter" size={16} />筛选{activeFilterCount > 0 && <span className="ig-tool-btn__count">{activeFilterCount}</span>}
            </button>
          }>
            <section className="ig-filter-panel" aria-label="筛选">
              <header className="ig-filter-panel__header">
                <strong>筛选</strong>
                <button type="button" disabled={!activeFilterCount} onClick={clearFilters}>清除筛选</button>
              </header>
              <div className="ig-filter-section">
                <div className="ig-filter-section__title">搜索范围</div>
                <div className="ig-filter-section__hint">关键词只在勾选的内容中匹配</div>
                <div className="ig-search-fields">
                  {SEARCH_FIELDS.map((f) => (
                    <WCheckbox key={f.id} checked={searchFields.has(f.id)} disabled={searchFields.size <= 1 && searchFields.has(f.id)}
                      onChange={(v) => setSearchFields((prev) => { const next = new Set(prev); if (v) next.add(f.id); else next.delete(f.id); return next; })} label={f.label} />
                  ))}
                </div>
              </div>
              <div className="ig-filter-section">
                <div className="ig-filter-section__title">图片属性</div>
                <div className="ig-filter-section__hint">「隐藏」不显示带该属性的图片；「始终显示」即使被其他条件隐藏也保留</div>
                {ATTR_DEFS.map((attr) => (
                  <div key={attr.id} className="ig-attr">
                    <div className="ig-attr__name">{attr.label}</div>
                    {attr.values.map((v) => {
                      const current = verdicts[`${attr.id}:${v.value}`] || "default";
                      return (
                        <div key={v.value} className="ig-attr__row">
                          <span className="ig-attr__value">{v.label}</span>
                          <div className="ig-seg" role="radiogroup" aria-label={v.label}>
                            {(["default", "off", "on"] as Verdict[]).map((verdict) => (
                              <button key={verdict} type="button" role="radio" aria-checked={current === verdict}
                                className={`ig-seg__item ${verdict === "off" ? "is-off" : verdict === "on" ? "is-on" : "is-default"}${current === verdict ? " active" : ""}`}
                                onClick={() => setVerdicts((prev) => ({ ...prev, [`${attr.id}:${v.value}`]: verdict }))}>
                                {verdict === "default" ? "不限" : verdict === "off" ? "隐藏" : "始终显示"}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </section>
          </WPopup>
          <WPopup className="gallery-toolbar-popup wk-popup-plain" open={sortOpen} onClose={() => setSortOpen(false)} width={240} align="right" anchor={
            <button type="button" className={`ig-tool-btn ig-sort-trigger${sortOpen ? " active" : ""}`} aria-label={`排序: ${SORT_FIELDS.find((f) => f.id === sortBy)?.label}`} onClick={() => setSortOpen((v) => !v)}>
              <TIcon name="filter-sort" size={16} /><span className="ig-sort-trigger__label">排序 · {SORT_FIELDS.find((f) => f.id === sortBy)?.label}</span>
              <TIcon name={sortOrder === "asc" ? "chevron-up" : "chevron-down"} size={14} />
            </button>
          }>
            <div className="ig-sort-panel" role="menu" aria-label="排序">
              <section className="ig-sort-group">
                <div className="ig-sort-group__label">排序依据</div>
                <div className="ig-sort-group__options">
                  {SORT_FIELDS.map((f) => (
                    <button key={f.id} type="button" role="menuitemradio" className={`ig-sort-option${sortBy === f.id ? " active" : ""}`} aria-checked={sortBy === f.id} onClick={() => setSortBy(f.id)}>
                      <span>{f.label}</span>{sortBy === f.id && <TIcon name="check" size={14} />}
                    </button>
                  ))}
                </div>
              </section>
              <section className="ig-sort-group">
                <div className="ig-sort-group__label">顺序</div>
                <div className="ig-sort-group__options">
                  {(["desc", "asc"] as const).map((order) => (
                    <button key={order} type="button" role="menuitemradio" className={`ig-sort-option${sortOrder === order ? " active" : ""}`} aria-checked={sortOrder === order} onClick={() => setSortOrder(order)}>
                      <span>{order === "asc" ? "升序" : "降序"}</span>{sortOrder === order && <TIcon name="check" size={14} />}
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </WPopup>
        </div>
      </div>

      <div className={`ig-scroll${!items.length && !loading ? " is-empty" : ""}`}>
        {loading && !items.length ? (
          <div className="ig-loading"><WSpin size={18} /><span style={{ marginTop: 8, color: "var(--td-text-color-placeholder)", fontSize: 12 }}>加载中…</span></div>
        ) : !items.length ? (
          <div className="wk-gal-empty">
            <div className="wiki-empty-icon"><TIcon name="image" size={44} /></div>
            <p className="wiki-empty-title">还没有可浏览的图片</p>
            <p className="wiki-empty-desc">文档中的图片在解析完成后会出现在这里</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="wk-gal-empty">
            <div className="wiki-empty-icon"><TIcon name="image" size={44} /></div>
            <p className="wiki-empty-title">没有符合条件的图片</p>
            <WButton variant="outline" onClick={clearAll}>清除筛选</WButton>
          </div>
        ) : (
          <div className="ig-grid" ref={gridRef} style={{ gridAutoRows: "1px" }}>
            {filtered.map((img, idx) => (
              <button key={img.id} type="button" className="ig-card" style={{ gridRowEnd: `span ${spanOf(img)}` }} onClick={() => setViewerIndex(idx)}>
                <div className="ig-card__thumb" style={{ aspectRatio: img.ratio }}>
                  <img src={img.url} alt={img.caption || ""} loading="lazy" draggable={false}
                    onLoad={(e) => {
                      const el = e.currentTarget;
                      if (!el.naturalWidth || !el.naturalHeight) return;
                      const ratio = el.naturalWidth / el.naturalHeight;
                      setItems((prev) => prev.map((x) => x.id === img.id && Math.abs(x.ratio - ratio) > 0.01 ? { ...x, ratio } : x));
                    }} />
                  {img.kind === "page" && img.page ? <span className="ig-card__page">第 {img.page} 页</span> : null}
                </div>
                <div className="ig-card__meta">
                  <div className={`ig-card__caption${img.caption ? "" : " is-empty"}`}>{img.caption || "暂无描述"}</div>
                  <div className="ig-card__source" title={img.source_name}><TIcon name="file" size={14} /><span>{img.source_name}</span></div>
                </div>
              </button>
            ))}
          </div>
        )}
        {items.length > 0 && (
          <div className="ig-load-more" aria-live="polite">
            {loading ? <WSpin size={14} /> : <span>{filtered.length < items.length ? `已显示 ${filtered.length} / ${items.length}` : "没有更多了"}</span>}
          </div>
        )}
      </div>

      {selected && viewerIndex !== null && (
        <GalleryViewer
          items={filtered}
          index={viewerIndex}
          total={filtered.length}
          onSelect={(i) => setViewerIndex(i)}
          onClose={() => setViewerIndex(null)}
          onOpenSource={(docId) => { setViewerIndex(null); onOpenSourceDoc?.(docId); }}
          onEditEvidence={async (img, field, value) => {
            try {
              const res = await act("knowledgeChunks", { id: img.docId });
              const chunks = Array.isArray(res?.chunks) ? res.chunks : [];
              const target = chunks.find((c: { page_no: number }) => Number(c.page_no) === Number(img.page)) || chunks[0];
              if (!target) throw new Error("这份文档还没有可编辑片段");
              await act("knowledgeChunkUpdate", { docId: img.docId, chunkId: target.id, heading: target.heading || "", text: value });
              setItems((prev) => prev.map((x) => x.id === img.id ? { ...x, ...(field === "caption" ? { caption: value } : { ocr_text: value, text: value }) } : x));
            } catch (e) { setError(String((e as Error)?.message || e)); }
          }}
        />
      )}
    </div>
  );
}

function SourcePicker({ sources, selected, onChange }: {
  sources: { id: string; name: string; created_at: number }[];
  selected: string[]; onChange: (next: string[]) => void;
}) {
  const [q, setQ] = useState("");
  const filtered = useMemo(() => sources.filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase())), [sources, q]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allSel = filtered.length > 0 && filtered.every((s) => selectedSet.has(s.id));
  const someSel = filtered.some((s) => selectedSet.has(s.id));
  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id); else next.delete(id);
    onChange([...next]);
  };
  const toggleAll = () => {
    const next = new Set(selected);
    if (allSel) for (const s of filtered) next.delete(s.id);
    else for (const s of filtered) next.add(s.id);
    onChange([...next]);
  };
  return (
    <section className="gsp-panel" aria-label="按来源文档筛选">
      <header className="gsp-panel__header">
        <strong>按来源文档筛选</strong>
        <button type="button" disabled={!selected.length} onClick={() => onChange([])}>清空已选</button>
      </header>
      <div className="gsp-panel__hint">画廊仅展示所选文档中的图片，便于逐个核对摘要与 OCR 结果</div>
      <WInput className="gsp-search" value={q} onChange={setQ} placeholder="搜索文档名称" prefix={<TIcon name="search" size={15} />} clearable />
      <div className="gsp-bar">
        <WCheckbox checked={allSel} indeterminate={someSel && !allSel} disabled={!filtered.length} onChange={toggleAll} label="全选" />
        <span className="gsp-bar__count">已选 {selected.length} 个文档</span>
      </div>
      <div className="gsp-list">
        {filtered.map((s) => (
          <div key={s.id} className={`gsp-item${selectedSet.has(s.id) ? " is-selected" : ""}`} title={`${s.name}${s.created_at ? ` · ${fmtTime(s.created_at)}` : ""}`} onClick={() => toggle(s.id, !selectedSet.has(s.id))}>
            <span className="gsp-item__check" onClick={(e) => e.stopPropagation()}><WCheckbox checked={selectedSet.has(s.id)} onChange={(v) => toggle(s.id, v)} /></span>
            <span className="gsp-item__name">{s.name}</span>
            <span className="gsp-item__time">{fmtDate(s.created_at)}</span>
          </div>
        ))}
        {filtered.length === 0 && <div className="gsp-list__status">没有匹配的文档</div>}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
function GalleryViewer({ items, index, total, onSelect, onClose, onOpenSource, onEditEvidence }: {
  items: Img[]; index: number; total: number; onSelect: (i: number) => void; onClose: () => void;
  onOpenSource: (docId: string) => void;
  onEditEvidence: (img: Img, field: "caption" | "ocr", value: string) => Promise<void>;
}) {
  const current = items[index] || null;
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [showInfo, setShowInfo] = useState(() => { try { return localStorage.getItem("weknora_gallery_viewer_info") !== "0"; } catch { return true; } });
  const [captionOpen, setCaptionOpen] = useState(true);
  const [ocrOpen, setOcrOpen] = useState(true);
  const [editing, setEditing] = useState<{ field: "caption" | "ocr"; value: string; saving: boolean; error: string } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  const resetView = () => { setScale(1); setRotation(0); setTx(0); setTy(0); };
  useEffect(() => { resetView(); setLoaded(false); setFailed(false); setNatural(null); setEditing(null); setCaptionOpen(true); setOcrOpen(true); }, [current?.id]);

  const fit = () => 1;
  const zoomTo = (next: number, anchor?: { x: number; y: number }) => {
    const clamped = Math.max(0.2, Math.min(8, next));
    const k = clamped / scale;
    const ax = anchor?.x ?? 0, ay = anchor?.y ?? 0;
    setTx((v) => ax - (ax - v) * k);
    setTy((v) => ay - (ay - v) * k);
    setScale(clamped);
    if (clamped <= 1) { setTx(0); setTy(0); }
  };
  const anchorOf = (e: { clientX: number; clientY: number }) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
  };
  const toggleInfo = () => {
    setShowInfo((v) => { const next = !v; try { localStorage.setItem("weknora_gallery_viewer_info", next ? "1" : "0"); } catch { /* ignore */ } return next; });
  };
  const rotate = () => { setRotation((r) => (r + 90) % 360); setTx(0); setTy(0); };
  const actualScale = () => {
    const el = imgRef.current;
    if (!el || !natural || !el.clientWidth) return 1;
    return natural.w / el.clientWidth;
  };
  const next = () => { if (index < items.length - 1) onSelect(index + 1); };
  const prev = () => { if (index > 0) onSelect(index - 1); };
  const download = async () => {
    if (!current) return;
    try {
      const blob = await (await fetch(current.url)).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const ext = (blob.type.split("/")[1] || "png").replace("+xml", "");
      a.download = `${current.source_name || "image"}-${index + 1}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { window.open(current.url, "_blank", "noopener"); }
  };
  const openOriginal = () => {
    if (!current) return;
    try {
      const w = window.open("", "_blank", "noopener");
      if (w) { w.document.title = current.caption || current.source_name; w.document.body.style.margin = "0"; const img = w.document.createElement("img"); img.src = current.url; img.style.maxWidth = "100%"; img.style.display = "block"; w.document.body.appendChild(img); }
    } catch { /* ignore */ }
  };
  const copyText = (text: string) => { void navigator.clipboard?.writeText(text); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      const handlers: Record<string, () => void> = {
        Escape: onClose, ArrowLeft: prev, ArrowRight: next,
        "+": () => zoomTo(scale * 1.25), "=": () => zoomTo(scale * 1.25), "-": () => zoomTo(scale / 1.25),
        "0": resetView, r: rotate, i: toggleInfo,
      };
      const fn = handlers[e.key];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, scale, items.length, showInfo, rotation]);

  useEffect(() => {
    const el = stripRef.current?.querySelector(".igv-strip__item.is-current");
    el?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [index]);

  if (!current) return null;
  const imgStyle: CSSProperties = { transform: `translate(${tx}px, ${ty}px) rotate(${rotation}deg) scale(${scale})` };
  const canPan = loaded && scale > 1;

  const beginEdit = (field: "caption" | "ocr") => {
    setEditing({ field, value: field === "caption" ? current.caption || "" : current.ocr_text || "", saving: false, error: "" });
    if (field === "caption") setCaptionOpen(true); else setOcrOpen(true);
  };
  const saveEdit = async () => {
    if (!editing) return;
    if (!editing.value.trim()) { setEditing({ ...editing, error: "内容不能为空" }); return; }
    setEditing({ ...editing, saving: true, error: "" });
    try { await onEditEvidence(current, editing.field, editing.value); setEditing(null); }
    catch (e) { setEditing({ ...editing, saving: false, error: String((e as Error)?.message || e) }); }
  };

  return (
    <div className={`igv${showInfo ? " has-info" : ""}`} role="dialog" aria-modal="true" aria-label={current.caption || "画廊查看器"}>
      <div className="igv-main">
        <header className="igv-topbar">
          <div className="igv-topbar__title">
            <span className="igv-counter">{index + 1} / {total}</span>
            <span className="igv-name" title={current.source_name}>{current.source_name}</span>
          </div>
          <div className="igv-tools">
            <button type="button" className="igv-tool" disabled={!loaded} title="缩小 (-)" aria-label="缩小 (-)" onClick={() => zoomTo(scale / 1.25)}><TIcon name="zoom-out" size={16} /></button>
            <button type="button" className="igv-tool igv-tool--text" disabled={!loaded} title="适应窗口 (0)" onClick={resetView}>{Math.round(scale * 100)}%</button>
            <button type="button" className="igv-tool" disabled={!loaded} title="放大 (+)" aria-label="放大 (+)" onClick={() => zoomTo(scale * 1.25)}><TIcon name="zoom-in" size={16} /></button>
            <button type="button" className="igv-tool igv-tool--text" disabled={!loaded} title="原始尺寸" onClick={() => zoomTo(actualScale())}>1:1</button>
            <button type="button" className="igv-tool" disabled={!loaded} title="旋转 (R)" aria-label="旋转 (R)" onClick={rotate}><TIcon name="rotation" size={16} /></button>
            <span className="igv-tools__sep" />
            <button type="button" className="igv-tool" title="下载" aria-label="下载" onClick={() => void download()}><TIcon name="download" size={16} /></button>
            <button type="button" className="igv-tool" title="在新标签页打开" aria-label="在新标签页打开" onClick={openOriginal}><TIcon name="jump" size={16} /></button>
            <button type="button" className={`igv-tool${showInfo ? " is-on" : ""}`} title="图片信息 (I)" aria-pressed={showInfo} aria-label="图片信息 (I)" onClick={toggleInfo}><TIcon name="info-circle" size={16} /></button>
            <span className="igv-tools__sep" />
            <button type="button" className="igv-tool" title="关闭 (Esc)" aria-label="关闭 (Esc)" onClick={onClose}><TIcon name="close" size={16} /></button>
          </div>
        </header>
        <div ref={stageRef} className={`igv-stage${canPan ? " can-pan" : ""}${dragging ? " is-dragging" : ""}`}
          onWheel={(e) => { if (!loaded) return; e.preventDefault(); zoomTo(scale * Math.exp(-e.deltaY * 0.002), anchorOf(e)); }}
          onDoubleClick={(e) => { if (!loaded) return; if (Math.abs(scale - fit()) > 0.01) resetView(); else zoomTo(Math.max(2, actualScale()), anchorOf(e)); }}
          onPointerDown={(e) => { if (e.button !== 0 || !loaded || scale <= 1) return; dragRef.current = { x: e.clientX, y: e.clientY, tx, ty }; setDragging(true); (e.currentTarget as Element).setPointerCapture?.(e.pointerId); }}
          onPointerMove={(e) => { if (!dragRef.current) return; setTx(dragRef.current.tx + e.clientX - dragRef.current.x); setTy(dragRef.current.ty + e.clientY - dragRef.current.y); }}
          onPointerUp={() => { dragRef.current = null; setDragging(false); }}
          onPointerCancel={() => { dragRef.current = null; setDragging(false); }}
          onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          {!failed && (
            <img ref={imgRef} src={current.url} alt={current.caption || ""} className={`igv-image${loaded ? " is-loaded" : ""}`} style={imgStyle} draggable={false}
              onLoad={(e) => { setLoaded(true); setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }); }}
              onError={() => setFailed(true)} />
          )}
          {failed && <div className="igv-state"><TIcon name="image-error" size={32} /><span>图片加载失败</span></div>}
          {!failed && !loaded && <div className="igv-state"><WSpin size={24} /></div>}
          <button type="button" className="igv-nav igv-nav--prev" disabled={index === 0} title="上一张 (←)" aria-label="上一张 (←)" onClick={(e) => { e.stopPropagation(); prev(); }}><TIcon name="chevron-left" size={24} /></button>
          <button type="button" className="igv-nav igv-nav--next" disabled={index >= items.length - 1} title="下一张 (→)" aria-label="下一张 (→)" onClick={(e) => { e.stopPropagation(); next(); }}><TIcon name="chevron-right" size={24} /></button>
        </div>
        {items.length > 1 && (
          <div ref={stripRef} className="igv-strip">
            {items.map((img, i) => (
              <button key={img.id} type="button" className={`igv-strip__item${i === index ? " is-current" : ""}`} aria-label={img.caption || String(i + 1)} onClick={() => onSelect(i)}>
                <img src={img.url} alt="" draggable={false} />
              </button>
            ))}
          </div>
        )}
      </div>

      {showInfo && (
        <aside className="igv-info">
          <div className="igv-info__content">
            <section className={`igv-section${captionOpen ? "" : " is-collapsed"}`}>
              <div className="igv-section__head">
                <h3>
                  <button type="button" className="igv-section__toggle" aria-expanded={captionOpen} onClick={() => setCaptionOpen((v) => !v)}>
                    <span>图片描述</span><TIcon name={captionOpen ? "chevron-down" : "chevron-right"} size={14} />
                  </button>
                </h3>
                {current.caption && !editing?.field?.includes("caption") && (
                  <div className="igv-section__actions">
                    <button type="button" className="igv-section-action" title="编辑" aria-label="编辑 图片描述" onClick={() => beginEdit("caption")}><TIcon name="edit" size={14} /></button>
                    <button type="button" className="igv-section-action" title="复制" aria-label="复制 图片描述" onClick={() => copyText(current.caption || "")}><TIcon name="file-copy" size={14} /></button>
                  </div>
                )}
              </div>
              {captionOpen && (editing?.field === "caption" ? (
                <div className="image-evidence-editor">
                  <WTextarea value={editing.value} onChange={(v) => setEditing({ ...editing, value: v })} rows={6} />
                  {editing.error && <p className="image-evidence-editor__error">{editing.error}</p>}
                  <div className="image-evidence-editor__actions">
                    <WButton size="small" variant="outline" disabled={editing.saving} onClick={() => setEditing(null)}>取消</WButton>
                    <WButton size="small" theme="primary" loading={editing.saving} onClick={() => void saveEdit()}>保存</WButton>
                  </div>
                </div>
              ) : current.caption ? <div className="igv-markdown">{current.caption}</div> : <p className="igv-text is-muted">暂无描述</p>)}
            </section>
            <section className={`igv-section${ocrOpen ? "" : " is-collapsed"}`}>
              <div className="igv-section__head">
                <h3>
                  <button type="button" className="igv-section__toggle" aria-expanded={ocrOpen} onClick={() => setOcrOpen((v) => !v)}>
                    <span>图中文字</span><TIcon name={ocrOpen ? "chevron-down" : "chevron-right"} size={14} />
                  </button>
                </h3>
                {current.ocr_text && editing?.field !== "ocr" && (
                  <div className="igv-section__actions">
                    <button type="button" className="igv-section-action" title="编辑" aria-label="编辑 图中文字" onClick={() => beginEdit("ocr")}><TIcon name="edit" size={14} /></button>
                    <button type="button" className="igv-section-action" title="复制" aria-label="复制 图中文字" onClick={() => copyText(current.ocr_text || "")}><TIcon name="file-copy" size={14} /></button>
                  </div>
                )}
              </div>
              {ocrOpen && (editing?.field === "ocr" ? (
                <div className="image-evidence-editor">
                  <WTextarea value={editing.value} onChange={(v) => setEditing({ ...editing, value: v })} rows={6} />
                  {editing.error && <p className="image-evidence-editor__error">{editing.error}</p>}
                  <div className="image-evidence-editor__actions">
                    <WButton size="small" variant="outline" disabled={editing.saving} onClick={() => setEditing(null)}>取消</WButton>
                    <WButton size="small" theme="primary" loading={editing.saving} onClick={() => void saveEdit()}>保存</WButton>
                  </div>
                </div>
              ) : current.ocr_text ? <div className="igv-markdown">{current.ocr_text}</div> : <p className="igv-text is-muted">未识别到文字</p>)}
            </section>
            <section className="igv-section">
              <div className="igv-section__head"><h3>图片属性</h3></div>
              <dl className="igv-props">
                <dt>类型</dt><dd>{current.kind === "image" ? "图片文档" : "文档页图"}</dd>
                <dt>页码</dt><dd>{current.page ? `第 ${current.page} 页` : "—"}</dd>
                <dt>大小</dt><dd>{current.bytes ? `${(current.bytes / 1024).toFixed(1)} KB` : "—"}</dd>
              </dl>
            </section>
          </div>
          <section className="igv-section igv-info__details">
            <div className="igv-section__head"><h3>基本信息</h3></div>
            <dl className="igv-props">
              <dt>来源文档</dt>
              <dd><button type="button" className="igv-source" title="打开来源文档" onClick={() => onOpenSource(current.docId)}><TIcon name="file" size={14} /><span>{current.source_name}</span></button></dd>
              {natural && <><dt>尺寸</dt><dd>{natural.w} × {natural.h}</dd></>}
              <dt>状态</dt><dd><WTag size="small" theme="success" variant="light">已启用</WTag></dd>
              {current.created_at && <><dt>创建时间</dt><dd>{fmtTime(current.created_at)}</dd></>}
            </dl>
          </section>
        </aside>
      )}
    </div>
  );
}
