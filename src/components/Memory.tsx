import { useCallback, useEffect, useMemo, useState } from "react";
import { confirmDialog } from "./ConfirmHost";
import { PageHeader } from "./PageHeader";
import { EmptyState } from "./EmptyState";
import { RowMenu } from "./RowMenu";
import { ListContextMenu } from "./ListContextMenu";
import { UndoBar, useDensity, type UndoAction } from "./UndoBar";
import { Tabs } from "./Tabs";
import { useT } from "../i18n";
import { XIcon } from "./Icons";
import { RefreshIcon } from "./Icons";
import { relTime } from "../ui";

type Act = (type: string, payload?: unknown) => Promise<any>;

type Note = { id: string; body: string; kind: string; confidence: number; sourceKind: string; sourceRef: string; status: string; owner?: string; expiresAt: number; expired: boolean; createdAt: number };
type Entry = { id: string; layer: string; title: string; body: string; sourceRefs: string[]; status: string; owner?: string; pinned: boolean; invalidAt: number; supersededBy: string; supersedes: string[]; updatedAt: number };
type Sug = {
  id: string; action: string; title: string; detail: string; targetKind: string; targetId: string; status: string;
  payload?: { body?: string; kind?: string; evidence?: string[] } | null;
  diff?: string; baseRev?: number; confidence?: number | null; dreamId?: string;
};
type DreamRun = { id: string; trigger: string; fingerprint?: string; created: number; ms: number; notes: number; pages: number; sources: number; at: number; semantic?: { skipped?: string; items?: number } | null };
type Hit = { kind: string; id: string; at: number; snippet: string };
type InjectItem = { id: string; layer: string; title: string; chars: number; included: boolean; reason: string; score?: number };
type Inject = { markdown: string; chars: number; budget: number; dropped: number; items: InjectItem[] };
type InjStats = { runs: number; injected: number; cited: number; hitRate: number; avgChars: number };

/** 层级用语义名，不用 L1–L4 这类内部编号 */
const LAYERS = [
  { id: "L4", name: "结论", desc: "目录、结论、入口；注入时最优先" },
  { id: "L3", name: "项目", desc: "进行中的事与它们的边界" },
  { id: "L2", name: "事实", desc: "稳定的、可复用的判断与偏好" },
  { id: "L1", name: "原始", desc: "会话与 run 原文，只用于回查" },
] as const;

const ACTION_LABEL: Record<string, string> = { fix: "修引用", correct: "校正", merge: "合并", rewrite: "改写", build: "构建", fill: "补洞", promote: "晋升", prune: "剪枝" };
const SOURCE_LABEL: Record<string, string> = { transcript: "来自会话", page: "来自资料", manual: "人工写入", dream: "Dream" };
/** note 种类用中文短标签；guess 不标（免得每条都挂一个“猜测”） */
const KIND_LABEL: Record<string, string> = { rule: "规则", gotcha: "踩坑", preference: "偏好", decision: "决定" };

/** 观察的剩余寿命：队列行空间很窄，只给短形式；完整日期放 title */
const ttlLabel = (n: Note) => {
  if (!n.expiresAt) return "";
  if (n.expired) return " · 已到期";
  const d = new Date(n.expiresAt);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return ` · 至 ${sameYear ? `${String(d.getMonth() + 1).padStart(2, "0")} 月` : `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}`}`;
};
const ttlFull = (n: Note) => (n.expiresAt ? new Date(n.expiresAt).toLocaleString("zh-CN") : "");


/** 记忆：左选层级/来源 → 中看条目 → 右处理复核、注入与回查 */
export function Memory({ act }: { act: Act }) {
  const t = useT();
  const [overview, setOverview] = useState<{ byLayer: Record<string, number>; notes: number; notesPending: number; suggestions: number } | null>(null);
  const [layer, setLayer] = useState<string>("L4");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [sugs, setSugs] = useState<Sug[]>([]);
  const [inject, setInject] = useState<Inject | null>(null);
  const [injStats, setInjStats] = useState<InjStats | null>(null);
  const [tab, setTab] = useState<"notes" | "dream">("notes");
  const [openInjectId, setOpenInjectId] = useState<string>("");
  const [srcFilter, setSrcFilter] = useState("");
  const [entrySort, setEntrySort] = useState<"updated" | "title" | "length">("updated");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [activeEntry, setActiveEntry] = useState("");
  const [dragId, setDragId] = useState("");
  const [ctx, setCtx] = useState<{ x: number; y: number; entry: Entry } | null>(null);
  const [undo, setUndo] = useState<UndoAction | null>(null);
  const { dense, toggle: toggleDense } = useDensity("memory");
  const [archived, setArchived] = useState<Entry[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  type DreamCfg = { enabled: boolean; maxSuggestions: number; llmPass: boolean; idleMinutes?: number; budget?: { used: number; limit: number }; modelBudget?: { used: number; limit: number }; lastRun?: DreamRun | null };
  const [dreamCfg, setDreamCfg] = useState<DreamCfg>({ enabled: true, maxSuggestions: 40, llmPass: false, idleMinutes: 30 });
  const [budgetDraft, setBudgetDraft] = useState<string>("");
  const [entryQuery, setEntryQuery] = useState("");
  const [entryHits, setEntryHits] = useState<Entry[]>([]);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; title: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** 记忆归属显示：owner=bot:<id> 时翻成 bot 的名字（空 = 共享） */
  const [ownerNames, setOwnerNames] = useState<Record<string, string>>({});
  const ownerLabel = (owner?: string) => {
    if (!owner) return "共享";
    const id = owner.startsWith("bot:") ? owner.slice(4) : owner;
    return `仅 ${ownerNames[id] || owner}`;
  };

  const fail = (err: unknown) => setError(String((err as Error)?.message || err));
  const layerMeta = LAYERS.find((l) => l.id === layer) || LAYERS[0];

  const load = useCallback(async () => {
    try {
      const [ov, list, ns, ss, inj, stats] = await Promise.all([
        act("memoryOverview"),
        act("memoryEntryList", { layer }),
        act("memoryNoteList", { status: "new" }),
        act("memorySuggestions", { status: "pending" }),
        act("memoryInject"),
        act("memoryInjectStats", { limit: 20 }),
      ]);
      setOverview(ov); setEntries(list || []); setNotes(ns || []); setSugs(ss || []); setInject(inj); setInjStats(stats);
      if (!budgetDraft) setBudgetDraft(String(inj?.budget || 12000));
      const [arc, cfg] = await Promise.all([act("memoryEntryArchived", { limit: 100 }), act("memoryDreamStatus")]);
      setArchived(arc || []);
      if (cfg) setDreamCfg({ enabled: Boolean(cfg.enabled), maxSuggestions: Number(cfg.maxSuggestions) || 40, llmPass: Boolean(cfg.llmPass), idleMinutes: Number(cfg.idleMinutes) || 0, budget: cfg.budget, modelBudget: cfg.modelBudget, lastRun: cfg.lastRun || null });
    } catch (err) { fail(err); }
  }, [act, layer]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let alive = true;
    void act("memoryOwnerNames").then((names) => { if (alive && names) setOwnerNames(names); }).catch(() => {});
    return () => { alive = false; };
  }, [act]);

  const addEntry = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      const firstLine = draft.trim().split("\n")[0].slice(0, 60);
      await act("memoryEntryUpsert", { layer, title: firstLine, body: draft.trim() });
      setDraft(""); setNotice("已写入这一层"); await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const saveEdit = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await act("memoryEntryUpsert", { id: editing.id, layer, title: editing.title, body: editing.body });
      setEditing(null); setNotice("已更新"); await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const demote = async (entry: Entry) => {
    try {
      const next = await act("memoryEntryDemote", { id: entry.id });
      setNotice(`已降级到「${LAYERS.find((l) => l.id === next?.layer)?.name || next?.layer}」`);
      await load();
    } catch (err) { fail(err); }
  };

  const archive = async (entry: Entry) => {
    try {
      await act("memoryEntryArchive", { id: entry.id });
      setNotice("已标为过期");
      setUndo({ label: `已标为过期「${entry.title}」`, run: async () => { await act("memoryEntryRestore", { id: entry.id }); await load(); } });
      await load();
    } catch (err) { fail(err); }
  };

  /** 失效 ≠ 过期：事实被推翻但保留溯源，不删除、不进注入 */
  const invalidate = async (entry: Entry) => {
    try {
      await act("memoryEntryInvalidate", { id: entry.id });
      setNotice("已标记失效（保留溯源，可撤销）");
      setUndo({ label: `已标记失效「${entry.title}」`, run: async () => { await act("memoryEntryRestore", { id: entry.id }); await load(); } });
      await load();
    } catch (err) { fail(err); }
  };

  const resolveNote = async (id: string, status: "verified" | "stale") => {
    try { await act("memoryNoteSet", { id, status }); await load(); } catch (err) { fail(err); }
  };

  const verifyAll = async () => {
    if (!notes.length) return;
    setBusy(true);
    try {
      await act("memoryNoteBulk", { ids: notes.map((n) => n.id), status: "verified" });
      setNotice(`已验证 ${notes.length} 条`); await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const dream = async () => {
    setBusy(true);
    try {
      const res = await act("memoryDream");
      const skip = res?.semantic?.skipped;
      const why = skip === "budget" ? "今日模型预算用完" : skip === "nokey" ? "没配模型密钥" : skip === "too-few" ? "观察太少" : skip === "error" ? "调用失败" : "";
      setNotice(`Dream 生成 ${res?.created?.length || 0} 条建议${why ? `（语义 pass 未跑：${why}）` : ""}`);
      setTab("dream");
      await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const resolveSug = async (id: string, accept: boolean) => {
    setBusy(true);
    try {
      const res = await act("memorySuggestionResolve", { id, accept });
      if (res?.superseded) setNotice(`这条建议已作废：${res.reason || "目标被改过，不覆盖你的修改"}`);
      else setNotice(accept ? (res?.applied?.applied ? "已执行并留痕" : "已采纳（未自动执行）") : "已拒绝，同类不再打扰");
      await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const search = async (value: string) => {
    setQ(value);
    if (!value.trim()) { setHits([]); return; }
    try { setHits((await act("memoryTranscriptSearch", { query: value, limit: 12 })) || []); } catch { setHits([]); }
  };

  const shownNotes = srcFilter ? notes.filter((n) => n.sourceKind === srcFilter) : notes;
  const shownEntries = (srcFilter ? entries.filter((e) => (e.sourceRefs || []).some((r) => String(r).startsWith(srcFilter))) : entries)
    .slice()
    .sort((a, b) => entrySort === "title" ? a.title.localeCompare(b.title, "zh-Hans-CN")
      : entrySort === "length" ? (b.body?.length || 0) - (a.body?.length || 0)
        : (b.updatedAt || 0) - (a.updatedAt || 0));
  const bulkAction = async (action: "archive" | "restore" | "demote") => {
    const ids = [...picked];
    if (!ids.length) return;
    const label = action === "archive" ? "标为过期" : action === "restore" ? "恢复" : "降级";
    if (action === "archive" && !(await confirmDialog(`把所选 ${ids.length} 条${label}？（可恢复）`))) return;
    try {
      const res = await act("memoryEntryBulk", { ids, action });
      setNotice(`已${label} ${res?.count || 0} 条`);
      if (action === "archive" && ids.length) {
        setUndo({ label: `已标为过期 ${ids.length} 条`, run: async () => { await act("memoryEntryBulk", { ids, action: "restore" }); await load(); } });
      }
      setPicked(new Set()); setPicking(false);
      await load();
    } catch (err) { fail(err); }
  };

  const restore = async (entry: Entry) => {
    try { await act("memoryEntryRestore", { id: entry.id }); setNotice("已恢复"); await load(); } catch (err) { fail(err); }
  };
  const promoteNote = async (id: string) => {
    try {
      const res = await act("memoryPromoteNote", { id, layer: "L4" });
      setNotice(`已晋升为结论条目：${res?.entry?.title || ""}`);
      await load();
    } catch (err) { fail(err); }
  };
  const saveBudget = async () => {
    const n = Number(budgetDraft) || 12000;
    try { await act("memorySetInjectBudget", { maxChars: n }); setNotice(`注入预算改为 ${n} 字符`); await load(); } catch (err) { fail(err); }
  };
  const saveDreamCfg = async (patch: Partial<{ enabled: boolean; maxSuggestions: number; llmPass: boolean; idleMinutes: number }>) => {
    try {
      const next = await act("memoryDreamConfig", { patch: { ...dreamCfg, ...patch } });
      if (next) setDreamCfg({ enabled: Boolean(next.enabled), maxSuggestions: Number(next.maxSuggestions) || 40, llmPass: Boolean(next.llmPass), idleMinutes: Number(next.idleMinutes) || 0, budget: next.budget, modelBudget: next.modelBudget, lastRun: next.lastRun || null });
      setNotice(`Dream 已${next?.enabled ? "开启" : "关闭"} · 单次最多 ${next?.maxSuggestions} 条建议`);
    } catch (err) { fail(err); }
  };
  const exportMemory = async () => {
    try {
      const res = await act("memoryExport");
      await navigator.clipboard?.writeText(res?.markdown || "");
      setNotice("已复制整份记忆 Markdown");
    } catch (err) { fail(err); }
  };
  const searchEntries = async (value: string) => {
    setEntryQuery(value);
    if (!value.trim()) { setEntryHits([]); return; }
    try { setEntryHits((await act("memoryEntrySearch", { query: value, limit: 30 })) || []); } catch { setEntryHits([]); }
  };

  const budgetPct = inject ? Math.min(100, Math.round((inject.chars / Math.max(1, inject.budget)) * 100)) : 0;
  const included = useMemo(() => (inject?.items || []).filter((i) => i.included), [inject]);
  const cut = useMemo(() => (inject?.items || []).filter((i) => !i.included), [inject]);

  return (
    <div className="workbench kv-page pr-page">
      <PageHeader
        title={t("page.memory")}
        subtitle={<div className="stat-strip">
          <span><b>{overview?.byLayer?.L4 || 0}</b> 结论</span>
          <span><b>{overview?.byLayer?.L3 || 0}</b> 项目</span>
          <span><b>{overview?.byLayer?.L2 || 0}</b> 事实</span>
          <span className={(overview?.notesPending || 0) + (overview?.suggestions || 0) ? "warn" : ""}>
            <b>{(overview?.notesPending || 0) + (overview?.suggestions || 0)}</b> 待复核
          </span>
        </div>}
        actions={<>
          <button className="btn primary" onClick={() => { setTab("notes"); document.querySelector(".pr-side")?.scrollIntoView({ block: "nearest" }); }}>{t("action.review")}</button>
          <button className="btn" onClick={() => void dream()} disabled={busy}>{t("action.runDream")}</button>
          <button className="icon-btn" onClick={() => void load()} title="刷新" aria-label="刷新"><RefreshIcon size={14} /></button>
        </>}
      />
      {(error || notice) && (
        <div className={`notes-banner ${error ? "error" : ""}`}>
          <span className="ellipsis">{error || notice}</span>
          <button className="notes-banner-x" title="关闭提示" aria-label="关闭提示" onClick={() => { setError(""); setNotice(""); }}><XIcon size={14} /></button>
        </div>
      )}

      <ListContextMenu
        at={ctx ? { x: ctx.x, y: ctx.y } : null}
        onClose={() => setCtx(null)}
        items={ctx ? [
          { label: "编辑", onSelect: () => setEditing({ id: ctx.entry.id, title: ctx.entry.title, body: ctx.entry.body }) },
          { label: "降级到下一层", onSelect: () => void demote(ctx.entry) },
          { label: "复制标题", onSelect: () => void navigator.clipboard?.writeText(ctx.entry.title) },
          { label: ctx.entry.status === "archived" ? "恢复" : "标为过期", danger: ctx.entry.status !== "archived", onSelect: () => void (ctx.entry.status === "archived" ? restore(ctx.entry) : archive(ctx.entry)) },
        ] : []}
      />

      <UndoBar action={undo} onDone={() => setUndo(null)} />

      {picking && (
        <div className="bulk-float">
          <span>已选 {picked.size}</span>
          <button className="link tiny" onClick={() => setPicked(new Set(shownEntries.map((e) => e.id)))}>全选本层</button>
          <button className="link tiny" onClick={() => setPicked(new Set())} disabled={!picked.size}>清空</button>
          <span style={{ flex: 1 }} />
          <button className="btn tiny" onClick={() => void bulkAction("demote")} disabled={!picked.size}>降级</button>
          {showArchived
            ? <button className="btn tiny" onClick={() => void bulkAction("restore")} disabled={!picked.size}>恢复</button>
            : <button className="btn tiny" onClick={() => void bulkAction("archive")} disabled={!picked.size}>标为过期</button>}
          <button className="icon-btn" title="退出多选" aria-label="退出多选" onClick={() => { setPicking(false); setPicked(new Set()); }}><XIcon size={14} /></button>
        </div>
      )}


      <div className={`pr-grid ${dense ? "list-compact" : ""}`}>
        {/* 左：层级 / 来源 / 其它 */}
        <aside className="pr-col">
          <div className="pr-block">
            <div className="pr-block-head">层级</div>
            {LAYERS.map((l) => (
              <button key={l.id} className={`pr-layer ${layer === l.id ? "on" : ""}`} onClick={() => setLayer(l.id)}>
                <span className="pr-layer-name">{l.name}<em>{overview?.byLayer?.[l.id] || 0}</em></span>
                <span className="pr-layer-desc">{l.desc}</span>
              </button>
            ))}
          </div>
          <div className="pr-block">
            <div className="pr-block-head">来源</div>
            <button className={`pr-layer slim ${srcFilter === "" ? "on" : ""}`} onClick={() => setSrcFilter("")}>
              <span className="pr-layer-name">全部来源</span>
            </button>
            {Object.entries(SOURCE_LABEL).map(([id, label]) => (
              <button key={id} className={`pr-layer slim ${srcFilter === id ? "on" : ""}`} onClick={() => setSrcFilter(srcFilter === id ? "" : id)}>
                <span className="pr-layer-name">{label}<em>{notes.filter((n) => n.sourceKind === id).length}</em></span>
              </button>
            ))}
            <p className="inline-empty">来源只用于筛选；注入时不看来源，只看层级与预算。</p>
          </div>
          <div className="pr-block">
            <div className="pr-block-head">其它</div>
            <button className={`pr-layer slim ${tab === "notes" ? "on" : ""}`} onClick={() => setTab("notes")}>
              <span className="pr-layer-name">未验证观察<em>{notes.length}</em></span>
            </button>
            <button className={`pr-layer slim ${tab === "dream" ? "on" : ""}`} onClick={() => setTab("dream")}>
              <span className="pr-layer-name">Dream 建议<em>{sugs.length}</em></span>
            </button>
            <button className={`pr-layer slim ${showArchived ? "on" : ""}`} onClick={() => setShowArchived((v) => !v)}>
              <span className="pr-layer-name">已过期 / 归档<em>{archived.length}</em></span>
            </button>
            <button className="pr-layer slim" onClick={() => void exportMemory()}>
              <span className="pr-layer-name">导出记忆（Markdown）</span>
            </button>
          </div>
        </aside>

        {/* 中：当前层级的主面 */}
        <section className="pr-main">
          <div className="pr-layer-head">
            <div>
              <div className="section-title">{layerMeta.name}<span className="kv-type">{layer === "L4" ? "注入优先" : layer === "L1" ? "仅回查" : "按预算注入"}</span></div>
              <p>{layerMeta.desc}。{layer === "L4" ? "写进这里的条目每次 run 都会注入，所以宁少不多。" : ""}</p>
            </div>
            <span className="row gap6">
              <button className={`list-chip ${picking ? "on" : ""}`} onClick={() => { setPicking((v) => !v); setPicked(new Set()); }}>{picking ? "退出多选" : "多选"}</button>
              <button className="list-chip" onClick={toggleDense} title="切换列表密度">{dense ? "舒适" : "紧凑"}</button>
              <select className="list-select" value={entrySort} onChange={(e) => setEntrySort(e.target.value as typeof entrySort)} aria-label="排序">
                <option value="updated">按最近更新</option>
                <option value="title">按标题</option>
                <option value="length">按篇幅</option>
              </select>
              <button className="btn tiny" onClick={() => { setDraft(""); document.querySelector<HTMLTextAreaElement>(".pr-new-entry")?.focus(); }}>＋ 新条目</button>
            </span>
          </div>

          <div className="kv-block">
            <textarea
              className="pr-ask-input pr-new-entry"
              rows={2}
              value={draft}
              placeholder={`写一条${layerMeta.name}：第一行当标题，后面是正文`}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="pr-ask-row">
              <span className="tiny faint">写入「{layerMeta.name}」· 建议一条只说一件事</span>
              <button className="btn tiny primary" disabled={busy || !draft.trim()} onClick={() => void addEntry()}>写入</button>
            </div>
          </div>



          <div
            className="pr-entries"
            tabIndex={0}
            onKeyDown={(ev) => {
              if (!shownEntries.length) return;
              const idx = Math.max(0, shownEntries.findIndex((e) => e.id === activeEntry));
              if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
                ev.preventDefault();
                const next = shownEntries[Math.min(shownEntries.length - 1, Math.max(0, idx + (ev.key === "ArrowDown" ? 1 : -1)))];
                setActiveEntry(next.id);
                document.querySelector(`[data-eid="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
              } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "a") {
                ev.preventDefault();
                setPicking(true);
                setPicked(new Set(shownEntries.map((e) => e.id)));
              } else if (ev.key === " " && picking && shownEntries[idx]) {
                ev.preventDefault();
                const id = shownEntries[idx].id;
                setPicked((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
              } else if (ev.key === "Escape") {
                setPicking(false); setPicked(new Set());
              }
            }}
          >
            {shownEntries.length === 0 && (
              <EmptyState
                compact
                mark="◍"
                title={`「${layerMeta.name}」还是空的`}
                desc={layer === "L4" ? "接受 Dream 的「晋升」建议会写到这里，也可以手动添加。" : "条目只由 Dream 建议或人工写入。"}
                action={<button className="btn tiny primary" onClick={() => document.querySelector<HTMLTextAreaElement>(".pr-new-entry")?.focus()}>写一条</button>}
              />
            )}
            {showArchived && (
              <div className="pr-block">
                <div className="pr-block-head">已过期 / 归档<em className="tiny faint">{archived.length}</em></div>
                {archived.length === 0 && <p className="inline-empty">没有归档条目。</p>}
                {archived.map((e) => (
                  <div key={e.id} className="pr-entry">
                    <div className="pr-entry-head">
                      <h3>{e.title}</h3>
                      <button className="btn tiny" onClick={() => void restore(e)}>恢复</button>
                    </div>
                    <div className="pr-entry-meta">
                      <span className="kv-type">{e.layer}</span>
                      {e.invalidAt ? <span className="chip">已失效{e.supersededBy ? " · 有新结论取代" : ""}</span> : null}
                      <span className="time">更新 {relTime(e.updatedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {shownEntries.map((e) => (
              <div
                className={`pr-entry ${picked.has(e.id) ? "picked" : ""} ${activeEntry === e.id ? "active" : ""} ${dragId === e.id ? "dragging" : ""}`}
                key={e.id}
                data-eid={e.id}
                draggable
                onDragStart={() => setDragId(e.id)}
                onDragOver={(ev) => ev.preventDefault()}
                onDragEnd={() => setDragId("")}
                onDrop={async (ev) => {
                  ev.preventDefault();
                  if (!dragId || dragId === e.id) { setDragId(""); return; }
                  const order = shownEntries.map((x) => x.id);
                  const from = order.indexOf(dragId);
                  const to = order.indexOf(e.id);
                  if (from < 0 || to < 0) return;
                  order.splice(to, 0, order.splice(from, 1)[0]);
                  setDragId("");
                  try {
                    await act("memoryEntryReorder", { ids: order });
                    setNotice("顺序已保存（影响注入优先级）");
                    await load();
                  } catch (err) { fail(err); }
                }}
                onContextMenu={(ev) => { ev.preventDefault(); setActiveEntry(e.id); setCtx({ x: ev.clientX, y: ev.clientY, entry: e }); }}
              >
                <div className="pr-entry-head">
                  {picking && (
                    <input
                      type="checkbox"
                      className="pick-box"
                      checked={picked.has(e.id)}
                      onChange={() => setPicked((prev) => { const n = new Set(prev); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n; })}
                      aria-label={`选择 ${e.title}`}
                    />
                  )}
                  <h3>{e.title}</h3>
                  <RowMenu title="条目操作">
                    <button onClick={() => {
                      void act("memoryEntrySources", { id: e.id }).then((refs) => {
                        setNotice(refs?.length ? `来源 ${refs.length} 条：${refs.slice(0, 3).join(" / ")}` : "这条还没有记录来源");
                      });
                    }}>查看来源与引用</button>
                    <button onClick={() => setEditing({ id: e.id, title: e.title, body: e.body })}>编辑</button>
                    <button onClick={() => void demote(e)}>降级到下一层</button>
                    <button className="danger" onClick={() => void archive(e)}>标为过期</button>
                    <button className="danger" onClick={() => void invalidate(e)}>标记失效（保留溯源）</button>
                  </RowMenu>
                </div>
                {editing?.id === e.id ? (
                  <div className="pr-entry-edit">
                    <input className="kv-input" value={editing.title} onChange={(ev) => setEditing({ ...editing, title: ev.target.value })} />
                    <textarea className="kv-ask" rows={3} value={editing.body} onChange={(ev) => setEditing({ ...editing, body: ev.target.value })} />
                    <div className="row gap6" style={{ justifyContent: "flex-end" }}>
                      <button className="btn tiny" onClick={() => setEditing(null)}>取消</button>
                      <button className="btn tiny primary" onClick={() => void saveEdit()} disabled={busy}>保存</button>
                    </div>
                  </div>
                ) : (
                  e.body && <p>{e.body}</p>
                )}
                <div className="pr-entry-meta">
                  <span className="chip" title={e.owner || "所有 bot 都能看到这条"}>{ownerLabel(e.owner)}</span>
                  <span className="chip">来源 {e.sourceRefs?.length || 0}</span>
                  {e.pinned ? <span className="chip">置顶</span> : null}
                  <span className="time">更新 {relTime(e.updatedAt)}</span>
                </div>
                {(e.sourceRefs || []).length > 0 && (
                  <div className="pr-evidence">{e.sourceRefs.slice(0, 3).map((s) => <span key={s} className="em">{s}</span>)}</div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* 右：复核 → 注入预览 → 回查 */}
        <aside className="pr-col pr-side">
          <div className="pr-block">
            <div className="pr-block-head">复核
              <Tabs
                size="sm"
                ariaLabel="复核队列"
                value={tab}
                onChange={(id) => setTab(id as typeof tab)}
                items={[
                  { id: "notes", label: t("tab.observations"), badge: notes.length || undefined },
                  { id: "dream", label: t("tab.dream"), badge: sugs.length || undefined },
                ]}
              />
            </div>

            <div className="pr-dreamcfg">
              <label className="tiny faint">
                <input type="checkbox" checked={dreamCfg.enabled} onChange={(e) => void saveDreamCfg({ enabled: e.target.checked })} /> 启用 Dream
              </label>
              <label className="tiny faint">
                单次上限
                <input
                  className="kv-input pr-cfg-num"
                  type="number"
                  min={1}
                  max={200}
                  value={dreamCfg.maxSuggestions}
                  onChange={(e) => setDreamCfg({ ...dreamCfg, maxSuggestions: Number(e.target.value) || 1 })}
                  onBlur={(e) => void saveDreamCfg({ maxSuggestions: Number(e.target.value) || 40 })}
                />
              </label>
              <label className="tiny faint" title="调模型找「换个说法的同一件事」和「已经不成立的观察」；只产建议，不直接改内容">
                <input type="checkbox" checked={Boolean(dreamCfg.llmPass)} onChange={(e) => void saveDreamCfg({ llmPass: e.target.checked })} /> 语义 pass
              </label>
              {dreamCfg.budget ? (
                <span className="tiny faint" title="每天建议上限：没有上限会把复核队列淹掉">今日 {dreamCfg.budget.used} / {dreamCfg.budget.limit}</span>
              ) : null}
              <label className="tiny faint" title="应用空闲这么久且没有 run 在跑时自动跑一轮；0 = 只手动">
                空闲
                <input
                  className="kv-input pr-cfg-num"
                  type="number"
                  min={0}
                  max={720}
                  value={dreamCfg.idleMinutes ?? 30}
                  onChange={(e) => setDreamCfg({ ...dreamCfg, idleMinutes: Number(e.target.value) || 0 })}
                  onBlur={(e) => void saveDreamCfg({ idleMinutes: Math.max(0, Number(e.target.value) || 0) })}
                  title="空闲多少分钟后自动跑（0 = 关）"
                />
                <span>分</span>
              </label>
              {dreamCfg.llmPass && dreamCfg.modelBudget ? (
                <span className="tiny faint" title="语义 pass 的每日模型调用上限">模型 {dreamCfg.modelBudget.used} / {dreamCfg.modelBudget.limit}</span>
              ) : null}
              {dreamCfg.lastRun ? (
                <span className="tiny faint" title={`输入指纹 ${dreamCfg.lastRun.fingerprint || ""}`}>
                  上次 {dreamCfg.lastRun.trigger === "idle" ? "空闲" : "手动"} · {relTime(dreamCfg.lastRun.at)} · {dreamCfg.lastRun.created} 条 · {Math.max(1, Math.round((dreamCfg.lastRun.ms || 0) / 1000))}s
                </span>
              ) : null}
            </div>

            {tab === "notes" && (
              <>
                {shownNotes.length === 0 && <p className="inline-empty">队列已清空。下次运行 Dream 或导入后才会再出现。</p>}
                {shownNotes.map((n) => (
                  <div key={n.id} className="pr-qitem">
                    <div className="pr-qh">
                      观察
                      <span className="kv-type">{SOURCE_LABEL[n.sourceKind] || n.sourceKind}</span>
                      <span className={`kv-type${n.owner ? " page" : ""}`} title={n.owner || "所有 bot 都能看到这条"}>{ownerLabel(n.owner)}</span>
                      {n.kind && n.kind !== "guess" ? <span className="kv-type page">{KIND_LABEL[n.kind] || n.kind}</span> : null}
                      {n.expired ? <span className="kv-type" title="到期后不再注入，行仍保留">已过期</span> : null}
                    </div>
                    <p>{n.body.slice(0, 200)}</p>
                    <div className="pr-qf">
                      <span className="src" title={ttlFull(n)}>{n.sourceRef || "无来源"} · {relTime(n.createdAt)}{ttlLabel(n)}</span>
                      <span className="row gap6">
                        <button className="btn tiny" onClick={() => void resolveNote(n.id, "stale")}>拒绝</button>
                        <button className="btn tiny" onClick={() => void promoteNote(n.id)} title="晋升为结论条目">晋升</button>
                        <button className="btn tiny ok" onClick={() => void resolveNote(n.id, "verified")}>验证</button>
                      </span>
                    </div>
                  </div>
                ))}
                {notes.length > 1 && (
                  <div className="pr-batch">
                    <span>同类 {notes.length} 条</span>
                    <button className="link tiny" onClick={() => void verifyAll()} disabled={busy}>全部验证</button>
                  </div>
                )}
              </>
            )}

            {tab === "dream" && (
              <>
                {sugs.length === 0 && <p className="inline-empty">没有待处理建议。Dream 只产建议，不直接改写已复核条目。</p>}
                {sugs.map((sg) => (
                  <div key={sg.id} className="pr-qitem">
                    <div className="pr-qh">
                      <span className={`kv-type ${sg.action === "fix" || sg.action === "prune" ? "page" : ""}`}>{ACTION_LABEL[sg.action] || sg.action}</span>
                      <b>{sg.title}</b>
                    </div>
                    <p>{sg.detail}</p>
                    {sg.diff ? (
                      <div className="notes-diff pr-sug-diff">
                        {sg.diff.split("\n").map((line, i) => (
                          <span key={i} className={`notes-diff-line ${line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : ""}`}>{line}</span>
                        ))}
                      </div>
                    ) : null}
                    {sg.action === "rewrite" && sg.payload?.body ? (
                      <p><span className="chip">拟改为</span> {sg.payload.body}</p>
                    ) : null}
                    {sg.payload?.evidence?.length ? (
                      <p className="tiny faint">依据：{sg.payload.evidence.join(" / ")}</p>
                    ) : null}
                    <div className="pr-qf">
                      <span className="src" title="确定性检查 = 数据库里能验证的结构问题；模型判断 = 语义 pass 产出的建议">
                        {sg.confidence != null ? `${sg.confidence >= 1 ? "确定性检查" : "模型判断"} · ` : ""}
                        {sg.baseRev ? `${relTime(sg.baseRev)}前的版本` : "只产建议"}
                      </span>
                      <span className="row gap6">
                        <button className="btn tiny" onClick={() => void resolveSug(sg.id, false)} disabled={busy}>拒绝</button>
                        <button className="btn tiny ok" onClick={() => void resolveSug(sg.id, true)} disabled={busy}>接受</button>
                      </span>
                    </div>
                  </div>
                ))}
                <p className="inline-empty">拒绝后同类不再打扰。</p>
              </>
            )}
          </div>

          <div className="pr-block">
            <div className="pr-block-head">注入预览
              <button className="link tiny" onClick={() => void navigator.clipboard?.writeText(inject?.markdown || "")}>复制</button>
            </div>
            <div className="pr-budget">
              <div className="pr-budget-bar"><i style={{ width: `${budgetPct}%` }} /></div>
              <span className="tiny faint">{inject?.chars || 0} / {inject?.budget || 12000} 字符 · 入选 {included.length} 条{cut.length ? ` · 被裁 ${cut.length} 条` : ""}</span>
              <span className="pr-budget-edit">
                <input
                  className="kv-input pr-cfg-num"
                  type="number"
                  min={800}
                  step={500}
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                  onBlur={() => void saveBudget()}
                  title="注入预算（字符）"
                />
                <span className="tiny faint">字符</span>
              </span>
            </div>
            {injStats && injStats.runs > 0 ? (
              <p className="inline-empty">
                最近 {injStats.runs} 轮：注入 {injStats.injected} 条，回答里用到 {injStats.cited} 条
                {injStats.injected ? `（${Math.round(injStats.hitRate * 100)}%）` : ""} · 平均 {injStats.avgChars} 字符
              </p>
            ) : null}
            {[...included, ...cut].slice(0, 12).map((it) => (
              <div key={it.id} className={`pr-inj ${it.included ? "" : "cut"}`}>
                <button className="pr-inj-item" onClick={() => setOpenInjectId((v) => (v === it.id ? "" : it.id))}>
                  <span className="k">{it.layer === "note" ? "观察" : it.layer}</span>
                  <span className="t ellipsis">{it.title}</span>
                  <span className="k">{it.included ? "入选" : "被裁"}</span>
                </button>
                {openInjectId === it.id && <div className="pr-inj-reason">{it.reason}</div>}
              </div>
            ))}
            {!(inject?.items || []).length && <p className="inline-empty">还没有可注入的条目。</p>}
            <p className="inline-empty">按分数排序后自然截止：置顶 50 · 有来源 30 · 层级 · 近两周 10 · 被用过；L1 永不注入，note 单独留一块预算。点任意一条看入选 / 被裁原因。</p>
          </div>

          <div className="pr-block">
            <div className="pr-block-head">搜条目</div>
            <input className="notes-search" value={entryQuery} placeholder="搜记忆条目标题 / 正文" onChange={(e) => void searchEntries(e.target.value)} />
            {entryHits.slice(0, 6).map((e) => (
              <button key={e.id} className="pr-hit" onClick={() => { setLayer(e.layer); setNotice(`已切到「${LAYERS.find((l) => l.id === e.layer)?.name}」`); }}>
                <span className="kv-type">{e.layer}</span>
                <span className="pr-hit-main"><b className="ellipsis">{e.title}</b><p>{e.body.slice(0, 90)}</p></span>
              </button>
            ))}
            {entryQuery && entryHits.length === 0 && <p className="inline-empty">没有匹配条目。</p>}
          </div>

          <div className="pr-block">
            <div className="pr-block-head">回查</div>
            <input className="notes-search" value={q} placeholder="搜会话 / run / 事件" onChange={(e) => void search(e.target.value)} />
            {hits.slice(0, 8).map((h) => (
              <div key={`${h.kind}-${h.id}`} className="pr-hit">
                <span className="kv-type">{h.kind === "message" ? "会话" : h.kind === "run" ? "run" : "事件"}</span>
                <span className="pr-hit-main">
                  <span className="pr-hit-loc">{h.id.slice(0, 10)} · {new Date(h.at).toLocaleString()}</span>
                  <p>{h.snippet.slice(0, 140)}</p>
                </span>
              </div>
            ))}
            <p className="inline-empty">回查只读原文，不改动任何条目。</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
