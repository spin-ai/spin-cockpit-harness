import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented, XIcon } from "./ui";

type Doc = any;
type Inputs = {
  lld?: { name: string; kind: string; bytes?: number; summary?: any } | null;
  checklist?: { name: string; kind: string; bytes?: number; summary?: any } | null;
  sch?: { name: string; stats?: any } | null;
  brd?: { name: string; stats?: any } | null;
  orcad?: { name: string; format?: string; mode?: string; stats?: any } | null;
  allegro?: { name: string; format?: string; mode?: string; stats?: any } | null;
};
type Stage = "LLD" | "SCH" | "BRD";
export type StepId = "CHECKLIST" | Stage;
type Finding = {
  id: string; stage: string; severity: "error" | "warn" | "info"; code: string;
  title: string; detail: string; ref: string; net: string; sheet: string; row: number | string;
};
type CheckRow = {
  id: string; item: string; category: string; severity: string; stage: string; rule: string;
  expected: string; target: string; status: "pass" | "fail" | "manual"; detail: string;
};
type Report = {
  generatedAt: number; sources: any;
  summary: { errors: number; warnings: number; infos: number; findings: number; checklist: { pass: number; fail: number; manual: number }; stages?: Record<string, { errors: number; warnings: number; infos: number; findings: number; checklist: { pass: number; fail: number; manual: number } }> };
  findings: Finding[]; checklist: CheckRow[]; lld?: any;
};
type LldSheet = { name: string; rows: string[][] };
type LldMap = { headerRow: number; columns: Record<string, number> };
type CheckItem = {
  id: string; category: string; item: string; rule: string; expected: string;
  severity: string; target: string; subject?: string; note?: string; stage?: string;
};

const SEV_LABEL: Record<string, string> = { error: "错误", warn: "警告", info: "提示" };
const STAGE_LABEL: Record<string, string> = { LLD: "LLD", CHECKLIST: "CheckList", SCH: "SCH", BRD: "BRD" };
const STATUS_LABEL: Record<string, string> = { pass: "通过", fail: "失败", manual: "待人工" };
const STEP_META: { id: StepId; num: string; title: string; hint: string }[] = [
  { id: "CHECKLIST", num: "①", title: "CheckList", hint: "全局检查项：导入 / 编辑检查规则，并按 LLD / SCH / BRD 分配阶段" },
  { id: "LLD", num: "②", title: "LLD", hint: "多 Sheet 设计规格（位号 / 引脚 / 网络 / 封装 / 电压 / 电源域）" },
  { id: "SCH", num: "③", title: "SCH", hint: "OrCAD 原理图 + OrCAD 参考" },
  { id: "BRD", num: "④", title: "BRD", hint: "Allegro 版图 + Allegro 参考" },
];
const PAGE_SIZE = 60;
const LLD_FIELDS: { field: string; label: string; hints: string[] }[] = [
  { field: "ref", label: "位号", hints: ["refdes", "ref", "designator", "位号", "器件位号", "器件"] },
  { field: "pin", label: "引脚", hints: ["pin", "引脚", "管脚"] },
  { field: "net", label: "网络", hints: ["net", "signal", "网络", "信号"] },
  { field: "package", label: "封装", hints: ["package", "footprint", "封装"] },
  { field: "part", label: "型号/值", hints: ["part", "mpn", "value", "型号", "物料", "值", "规格"] },
  { field: "voltage", label: "电压", hints: ["voltage", "电压", "电平"] },
  { field: "power", label: "电源域", hints: ["power", "rail", "电源", "电压域"] },
  { field: "direction", label: "方向", hints: ["direction", "io", "方向"] },
  { field: "function", label: "描述", hints: ["function", "description", "描述", "功能", "备注"] },
  { field: "block", label: "模块", hints: ["block", "module", "模块", "电路"] },
  { field: "interface", label: "接口", hints: ["interface", "bus", "接口", "总线"] },
];
const RULE_OPTIONS = ["", "ref_exist", "net_exist", "pin_net", "package", "decoupling", "testpoint", "pullup", "power_net", "board_outline", "manual"];

function norm(s: string) { return String(s || "").toLowerCase().replace(/[\s_\-/.()（）【】[\]:：]+/g, ""); }
function matchFieldForCell(cell: string) {
  const t = norm(cell);
  if (!t) return "";
  for (const f of LLD_FIELDS) {
    if (f.hints.some((h) => { const nh = norm(h); return nh === t || nh.startsWith(t) || t.startsWith(nh); })) return f.field;
  }
  return "";
}
function detectRowMap(rows: string[][]): LldMap {
  const limit = Math.min(rows.length, 12);
  let best = { headerRow: -1, columns: {} as Record<string, number>, score: 0 };
  for (let r = 0; r < limit; r++) {
    const columns: Record<string, number> = {};
    let score = 0;
    (rows[r] || []).forEach((cell, c) => {
      const field = matchFieldForCell(cell);
      if (field && columns[field] == null) { columns[field] = c; score += 1; }
    });
    if (score > best.score) best = { headerRow: r, columns, score };
  }
  return { headerRow: best.headerRow >= 0 ? best.headerRow : 0, columns: best.columns };
}
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const raw = String(reader.result || ""); const at = raw.indexOf(","); resolve(at >= 0 ? raw.slice(at + 1) : raw); };
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}
function fmtTime(ts: number) { if (!ts) return "—"; try { return new Date(ts).toLocaleString(); } catch { return "—"; } }

function normalizeStage(v: string): Stage | "" {
  const t = String(v || "").trim();
  if (!t) return "";
  if (/LLD/i.test(t)) return "LLD";
  if (/SCH|原理图|DSN/i.test(t)) return "SCH";
  if (/BRD|版图|PCB|Allegro|layout/i.test(t)) return "BRD";
  return "";
}
function resolveItemStage(it: CheckItem): Stage {
  const explicit = normalizeStage(it.stage || "") || normalizeStage(it.category || "");
  if (explicit) return explicit;
  const rule = String(it.rule || "").toLowerCase();
  const text = `${it.category || ""} ${it.item || ""} ${it.rule || ""} ${it.note || ""}`;
  if (/outline|板框/.test(rule + it.item)) return "BRD";
  if (/版图|\bBRD\b|\bPCB\b|Allegro|layout/i.test(text)) return "BRD";
  if (/\bLLD\b|规格书|表格/i.test(text)) return "LLD";
  if (/ref_?exist|net_?exist|pin_?net|package|decoupl|test_?point|pull_?up|power_?(rail|net)|去耦|测试点|上拉|封装/i.test(rule + it.item + it.category)) return "SCH";
  return "SCH";
}

function reportMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push("# BoardViewCraft 设计审查报告", "");
  lines.push(`生成时间：${fmtTime(report.generatedAt)}`, "");
  lines.push("## 概要", "");
  lines.push(`- 错误：${report.summary.errors}`);
  lines.push(`- 警告：${report.summary.warnings}`);
  lines.push(`- 提示：${report.summary.infos}`);
  lines.push(`- CheckList：通过 ${report.summary.checklist.pass} / 失败 ${report.summary.checklist.fail} / 待人工 ${report.summary.checklist.manual}`, "");
  if (report.summary.stages) {
    lines.push("## 阶段概要（LLD → SCH → BRD，CheckList 伴随各阶段）", "");
    for (const [key, st] of Object.entries(report.summary.stages)) {
      lines.push(`- ${key}：错误 ${st.errors} / 警告 ${st.warnings} / 提示 ${st.infos} · CheckList 通过 ${st.checklist.pass} / 失败 ${st.checklist.fail} / 待人工 ${st.checklist.manual}`);
    }
    lines.push("");
  }
  lines.push("## 问题清单", "");
  lines.push("| 阶段 | 级别 | 代码 | 标题 | 详情 | 位号 | 网络 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const f of report.findings) {
    const esc = (s: any) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    lines.push(`| ${esc(STAGE_LABEL[f.stage] || f.stage)} | ${esc(SEV_LABEL[f.severity] || f.severity)} | ${esc(f.code)} | ${esc(f.title)} | ${esc(f.detail)} | ${esc(f.ref)} | ${esc(f.net)} |`);
  }
  lines.push("", "## CheckList 明细", "");
  lines.push("| ID | 阶段 | 状态 | 级别 | 检查项 | 规则/期望 | 说明 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of report.checklist) {
    const esc = (s: any) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    lines.push(`| ${esc(r.id)} | ${esc(STAGE_LABEL[r.stage] || r.stage)} | ${esc(STATUS_LABEL[r.status] || r.status)} | ${esc(SEV_LABEL[r.severity] || r.severity)} | ${esc(r.item)} | ${esc([r.rule, r.expected].filter(Boolean).join(" / "))} | ${esc(r.detail)} |`);
  }
  return lines.join("\n");
}

function FolderIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1" /><path d="M3 9h18l-2 9a2 2 0 0 1-2 1.7H5.7A2 2 0 0 1 3.7 18L2 9Z" />
    </svg>
  );
}

export function ReviewPanel({ invoke, schDoc, brdDoc, onGoTab, onLocate, controlledStep, controlledView, hideSteps = false }: {
  invoke: (method: string, args?: Record<string, unknown>) => Promise<any>;
  schDoc: Doc | null;
  brdDoc: Doc | null;
  onGoTab: (tab: "schematic" | "board") => void;
  onLocate: (finding: Finding) => void;
  controlledStep?: StepId;
  controlledView?: "input" | "result";
  onViewChange?: (view: "input" | "result") => void;
  hideSteps?: boolean;
}) {
  const [inputs, setInputs] = useState<Inputs>({});
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [viewMode, setViewMode] = useState<"input" | "result">("input");
  const [stale, setStale] = useState(false);
  const [step, setStep] = useState<StepId>("CHECKLIST");
  const activeStep = controlledStep ?? step;
  const activeView = controlledView ?? viewMode;
  const goStep = (next: StepId) => { setStep(next); setViewMode("input"); };
  const goResult = () => { setViewMode("result"); onViewChange?.("result"); };
  const [tab, setTab] = useState<"findings" | "checklist">("findings");
  const [stageFilter, setStageFilter] = useState("ALL");
  const [severity, setSeverity] = useState("all");
  const [lldSheets, setLldSheets] = useState<LldSheet[]>([]);
  const [lldMaps, setLldMaps] = useState<Record<string, LldMap>>({});
  const [lldName, setLldName] = useState("");
  const [lldSheetIdx, setLldSheetIdx] = useState(0);
  const [lldDirty, setLldDirty] = useState(false);
  const [lldSearch, setLldSearch] = useState("");
  const [lldPage, setLldPage] = useState(0);
  const [showMap, setShowMap] = useState(false);
  const [showLldEditor, setShowLldEditor] = useState(false);
  const [checkItems, setCheckItems] = useState<CheckItem[]>([]);
  const [checkName, setCheckName] = useState("");
  const [checkDirty, setCheckDirty] = useState(false);
  const [checkSearch, setCheckSearch] = useState("");
  const lldRef = useRef<HTMLInputElement | null>(null);
  const checkRef = useRef<HTMLInputElement | null>(null);
  const orcadRef = useRef<HTMLInputElement | null>(null);
  const allegroRef = useRef<HTMLInputElement | null>(null);

  const refreshInputs = useCallback(async () => {
    try { const res = await invoke("bvc.review.inputs"); if (res) setInputs(res); } catch { /* ignore */ }
  }, [invoke]);

  const loadEditors = useCallback(async () => {
    try {
      const [lld, cl] = await Promise.all([
        invoke("bvc.input.get", { kind: "lld" }).catch(() => null),
        invoke("bvc.input.get", { kind: "checklist" }).catch(() => null),
      ]);
      if (lld) {
        const sheets: LldSheet[] = Array.isArray(lld.sheets) ? lld.sheets : [];
        setLldSheets(sheets);
        setLldName(lld.name || "");
        const maps: Record<string, LldMap> = {};
        for (const t of lld.tables || []) maps[t.sheet] = { headerRow: t.headerRow >= 0 ? t.headerRow : 0, columns: { ...(t.columns || {}) } };
        for (const [sheetName, m] of Object.entries(lld.maps || {})) {
          if (m && typeof m === "object") maps[sheetName] = { headerRow: Number((m as any).headerRow) || 0, columns: { ...((m as any).columns || {}) } };
        }
        for (const s of sheets) if (!maps[s.name]) maps[s.name] = detectRowMap(s.rows || []);
        setLldMaps(maps);
        setLldSheetIdx((idx) => (idx < sheets.length ? idx : 0));
        setLldDirty(false);
      }
      if (cl) { setCheckItems(Array.isArray(cl.items) ? cl.items : []); setCheckName(cl.name || ""); setCheckDirty(false); }
    } catch { /* ignore */ }
  }, [invoke]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try { const last = await invoke("bvc.review.last"); if (alive && last && last.summary) setReport(last); } catch { /* ignore */ }
    })();
    void refreshInputs();
    void loadEditors();
    return () => { alive = false; };
  }, [invoke, refreshInputs, loadEditors]);

  useEffect(() => { void refreshInputs(); }, [schDoc?.file?.parsedAt, brdDoc?.file?.parsedAt, refreshInputs]);
  useEffect(() => { if (lldDirty || checkDirty) setStale(true); }, [lldDirty, checkDirty]);

  const upload = async (kind: "lld" | "checklist" | "orcad" | "allegro", file: File) => {
    setBusy(kind); setError(""); setNotice("");
    try {
      const base64 = await base64Of(file);
      const isRef = kind === "orcad" || kind === "allegro";
      const res = isRef
        ? await invoke("bvc.importRef", { kind, name: file.name, base64 })
        : await invoke(kind === "lld" ? "bvc.importLld" : "bvc.importChecklist", { name: file.name, base64 });
      if (!res?.ok) throw new Error("导入失败");
      if (isRef) {
        const s = res.stats || {};
        setNotice(`已导入${kind === "orcad" ? " OrCAD" : " Allegro"} 参考：${res.name}（${s.components || 0} 器件 · ${s.nets || 0} 网络${s.placements ? ` · ${s.placements} Placement` : ""}）`);
      } else {
        setNotice(`已导入${kind === "lld" ? " LLD" : " CheckList"}：${res.name}（${res.summary?.sheets?.length || 0} 个 Sheet）`);
        await loadEditors();
      }
      await refreshInputs();
      setStale(true);
    } catch (err) { setError(String((err as Error)?.message || err)); }
    finally { setBusy(""); }
  };

  const downloadNetlist = async () => {
    setBusy("netlist"); setError(""); setNotice("");
    try {
      const res = await invoke("bvc.exportNetlist");
      if (!res?.text) throw new Error("没有可导出的原理图网表");
      const blob = new Blob([res.text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = res.name || "design.net";
      document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 3000);
      setNotice(`已导出 Cadence/Allegro 风格网表：${res.name}`);
    } catch (err) { setError(String((err as Error)?.message || err)); }
    finally { setBusy(""); }
  };

  const persistLld = async (silent = false) => {
    const res = await invoke("bvc.input.save", { kind: "lld", name: lldName, sheets: lldSheets, maps: lldMaps });
    if (!res?.ok) throw new Error("保存 LLD 失败");
    if (res.maps) setLldMaps((prev) => ({ ...prev, ...res.maps }));
    setLldDirty(false);
    if (!silent) setNotice(`已保存 LLD 修改（${lldSheets.length} 个 Sheet）`);
    await refreshInputs();
  };
  const persistChecklist = async (silent = false) => {
    const res = await invoke("bvc.input.save", { kind: "checklist", name: checkName, items: checkItems });
    if (!res?.ok) throw new Error("保存 CheckList 失败");
    if (Array.isArray(res.items)) setCheckItems(res.items);
    setCheckDirty(false);
    if (!silent) setNotice(`已保存 CheckList（${res.items?.length ?? checkItems.length} 条）`);
    await refreshInputs();
  };
  const saveAll = async () => {
    setBusy("save"); setError(""); setNotice("");
    try { if (lldDirty) await persistLld(true); if (checkDirty) await persistChecklist(true); setNotice("已保存输入修改"); } catch (err) { setError(String((err as Error)?.message || err)); } finally { setBusy(""); }
  };

  const run = async () => {
    setBusy("run"); setError(""); setNotice("");
    try {
      if (lldSheets.length && lldDirty) await persistLld(true);
      if (checkItems.length && checkDirty) await persistChecklist(true);
      const res = await invoke("bvc.review.run");
      if (!res?.report) throw new Error("审查没有返回结果");
      setReport(res.report); setStale(false); setViewMode("result"); onViewChange?.("result");
      setNotice(`检查完成：${res.report.summary.errors} 错误 / ${res.report.summary.warnings} 警告 / ${res.report.summary.infos} 提示`);
      await refreshInputs();
    } catch (err) { setError(String((err as Error)?.message || err)); }
    finally { setBusy(""); }
  };

  const clearAll = async () => {
    setBusy("clear"); setError(""); setNotice("");
    try {
      await invoke("bvc.review.clear");
      setReport(null); setInputs({});
      setLldSheets([]); setLldMaps({}); setLldName(""); setLldDirty(false);
      setCheckItems([]); setCheckName(""); setCheckDirty(false);
      setStale(false); setViewMode("input"); onViewChange?.("input");
      setNotice("已清空 CheckList / LLD / SCH / BRD 输入与审查报告（已打开的原理图/版图不受影响）");
    } catch (err) { setError(String((err as Error)?.message || err)); }
    finally { setBusy(""); }
  };

  const exportReport = () => {
    if (!report) return;
    const blob = new Blob([reportMarkdown(report)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url;
    const base = (schDoc?.file?.name || brdDoc?.file?.name || "design").replace(/\.[^.]+$/, "");
    a.download = `${base}-review.md`;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const findings = useMemo(() => {
    let list = report?.findings || [];
    if (stageFilter !== "ALL") list = list.filter((f) => f.stage === stageFilter);
    if (severity !== "all") list = list.filter((f) => f.severity === severity);
    return list;
  }, [report, stageFilter, severity]);

  const hasSch = Boolean(schDoc?.file) || Boolean(inputs.sch);
  const hasBrd = Boolean(brdDoc?.file) || Boolean(inputs.brd);
  const stageCounts = useMemo(() => {
    const out: Record<Stage, number> = { LLD: 0, SCH: 0, BRD: 0 };
    for (const it of checkItems) out[resolveItemStage(it)] += 1;
    return out;
  }, [checkItems]);
  const ready: Record<StepId, boolean> = {
    CHECKLIST: checkItems.length > 0,
    LLD: lldSheets.length > 0,
    SCH: hasSch,
    BRD: hasBrd,
  };

  const curSheet = lldSheets[lldSheetIdx] || lldSheets[0] || null;
  const curMap: LldMap = curSheet ? (lldMaps[curSheet.name] || { headerRow: 0, columns: {} }) : { headerRow: 0, columns: {} };
  const curRows = curSheet?.rows || [];
  const curCols = curSheet ? curRows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0) : 0;

  const updateLldCell = (rowIdx: number, colIdx: number, value: string) => {
    setLldSheets((prev) => prev.map((s, si) => {
      if (si !== lldSheetIdx) return s;
      const rows = s.rows.map((r) => (Array.isArray(r) ? r.slice() : []));
      while (rows[rowIdx].length <= colIdx) rows[rowIdx].push("");
      rows[rowIdx][colIdx] = value;
      return { ...s, rows };
    }));
    setLldDirty(true);
  };
  const updateMap = (patch: Partial<LldMap>) => {
    if (!curSheet) return;
    setLldMaps((prev) => ({ ...prev, [curSheet.name]: { ...curMap, ...patch, columns: patch.columns ? patch.columns : curMap.columns } }));
    setLldDirty(true);
  };
  const setMapField = (field: string, col: string) => {
    const columns = { ...curMap.columns };
    if (col === "") delete columns[field]; else columns[field] = Number(col);
    updateMap({ columns });
  };
  const addLldRow = () => {
    if (!curSheet) return;
    setLldSheets((prev) => prev.map((s, si) => (si === lldSheetIdx ? { ...s, rows: [...s.rows, new Array(Math.max(curCols, 1)).fill("")] } : s)));
    setLldDirty(true); setLldPage(99999);
  };
  const deleteLldRow = (rowIdx: number) => {
    if (!curSheet) return;
    setLldSheets((prev) => prev.map((s, si) => (si === lldSheetIdx ? { ...s, rows: s.rows.filter((_, i) => i !== rowIdx) } : s)));
    setLldDirty(true);
  };
  const handleHeaderRow = (idx: number) => {
    const rows = curSheet?.rows || [];
    const columns: Record<string, number> = {};
    (rows[idx] || []).forEach((cell, c) => { const f = matchFieldForCell(cell); if (f && columns[f] == null) columns[f] = c; });
    updateMap({ headerRow: idx, columns }); setLldPage(0);
  };
  const lldFiltered = useMemo(() => {
    const q = lldSearch.trim().toLowerCase();
    const rows = (curSheet?.rows || []).map((r, idx) => ({ r, idx }));
    return q ? rows.filter(({ r }) => (r || []).join(" ").toLowerCase().includes(q)) : rows;
  }, [curSheet, lldSearch]);
  const lldPageCount = Math.max(1, Math.ceil(lldFiltered.length / PAGE_SIZE));
  const lldPageSafe = Math.min(lldPage, lldPageCount - 1);
  const lldVisible = lldFiltered.slice(lldPageSafe * PAGE_SIZE, lldPageSafe * PAGE_SIZE + PAGE_SIZE);

  const updateCheck = (idx: number, patch: Partial<CheckItem>) => {
    setCheckItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
    setCheckDirty(true);
  };
  const addCheck = (stage: Stage) => {
    setCheckItems((prev) => {
      const nextNum = prev.reduce((m, it) => { const mm = /^C(\d+)$/i.exec(String(it.id || "").trim()); return Math.max(m, mm ? Number(mm[1]) : 0); }, 0) + 1;
      return [...prev, { id: `C${String(nextNum).padStart(2, "0")}`, category: stage, stage, item: "", rule: "", target: "", expected: "", severity: "warn", note: "" }];
    });
    setCheckDirty(true);
  };
  const deleteCheck = (idx: number) => { setCheckItems((prev) => prev.filter((_, i) => i !== idx)); setCheckDirty(true); };
  const visibleChecks = useMemo(() => {
    const q = checkSearch.trim().toLowerCase();
    return checkItems.map((it, idx) => ({ it, idx }))
      .filter(({ it }) => !q || [it.id, it.item, it.category, it.rule, it.target, it.expected, it.note, resolveItemStage(it)].join(" ").toLowerCase().includes(q));
  }, [checkItems, checkSearch]);

  const refreshReportView = (report: Report) => (
    <>
      <div className="bvc-rv-kpis">
        <div className={`bvc-rv-kpi${report.summary.errors ? " bad" : ""}`}><b>{report.summary.errors}</b><span>错误</span></div>
        <div className={`bvc-rv-kpi${report.summary.warnings ? " warn" : ""}`}><b>{report.summary.warnings}</b><span>警告</span></div>
        <div className="bvc-rv-kpi"><b>{report.summary.infos}</b><span>提示</span></div>
        <div className="bvc-rv-kpi"><b>{report.summary.checklist.pass}/{report.summary.checklist.pass + report.summary.checklist.fail + report.summary.checklist.manual}</b><span>CheckList 通过</span></div>
      </div>
      {report.summary.stages && (
        <div className="bvc-rv-stage-row">
          <div className="bvc-rv-stage-card">
            <b>① CheckList</b>
            <span>通过 {report.summary.checklist.pass} / 失败 {report.summary.checklist.fail} / 待人工 {report.summary.checklist.manual}</span>
            <span>共 {report.checklist.length} 条检查项</span>
          </div>
          {(["LLD", "SCH", "BRD"] as const).map((stKey, i) => {
            const st = report.summary.stages?.[stKey];
            if (!st) return null;
            return (
              <div key={stKey} className="bvc-rv-stage-card">
                <b>{`${"②③④"[i]} ${stKey}`}</b>
                <span>问题 {st.errors} 错 / {st.warnings} 警 / {st.infos} 提示</span>
                <span>CheckList {st.checklist.pass} 过 / {st.checklist.fail} 败 / {st.checklist.manual} 人工</span>
              </div>
            );
          })}
        </div>
      )}
      <div className="bvc-rv-report-meta">
        <span>生成于 {fmtTime(report.generatedAt)}</span>
        <span>·</span>
        <span>CheckList：失败 {report.summary.checklist.fail} / 待人工 {report.summary.checklist.manual}</span>
        {inputs.orcad && <><span>·</span><span>OrCAD 参考已比对</span></>}
        {inputs.allegro && <><span>·</span><span>Allegro 参考已比对</span></>}
      </div>
      <div className="bvc-rv-tabs">
        <Segmented ariaLabel="审查视图" value={tab} onChange={(id) => setTab(id as typeof tab)} items={[{ id: "findings", label: "问题" }, { id: "checklist", label: "CheckList" }]} />
        {tab === "findings" && (
          <>
            <select className="bvc-select bvc-rv-select" value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} aria-label="按阶段筛选" title="按阶段筛选">
              <option value="ALL">全部阶段</option><option value="LLD">LLD</option><option value="SCH">SCH</option><option value="BRD">BRD</option>
            </select>
            <select className="bvc-select bvc-rv-select" value={severity} onChange={(e) => setSeverity(e.target.value)} aria-label="按级别筛选" title="按级别筛选">
              <option value="all">全部级别</option><option value="error">错误</option><option value="warn">警告</option><option value="info">提示</option>
            </select>
          </>
        )}
      </div>
      {tab === "findings" && (
        <div className="bvc-rv-list">
          {findings.length ? findings.slice(0, 600).map((f) => (
            <div key={f.id} className={`bvc-rv-finding sev-${f.severity}`}>
              <div className="bvc-rv-finding-main">
                <span className={`bvc-rv-tag sev-${f.severity}`}>{SEV_LABEL[f.severity] || f.severity}</span>
                <span className="bvc-rv-stage">{STAGE_LABEL[f.stage] || f.stage}</span>
                <code className="bvc-rv-code">{f.code}</code>
                <b className="bvc-rv-title" title={f.title}>{f.title}</b>
              </div>
              {f.detail && <div className="bvc-rv-detail">{f.detail}</div>}
              <div className="bvc-rv-finding-foot">
                {f.ref && <span className="bvc-rv-chip">位号 {f.ref}</span>}
                {f.net && <span className="bvc-rv-chip">网络 {f.net}</span>}
                {f.sheet && <span className="bvc-rv-chip">Sheet {f.sheet}{f.row ? ` · 行 ${f.row}` : ""}</span>}
                {(f.ref || f.net) && <button className="btn tiny" onClick={() => onLocate(f)} title="在 SCH / BRD 中定位">定位</button>}
              </div>
            </div>
          )) : <div className="bvc-note">当前筛选下没有问题。</div>}
          {findings.length > 600 && <div className="bvc-note">仅显示前 600 条，共 {findings.length} 条；请导出报告查看全部。</div>}
        </div>
      )}
      {tab === "checklist" && (
        <div className="bvc-rv-list">
          {report.checklist.length ? report.checklist.map((r) => (
            <div key={`${r.stage}-${r.id}`} className={`bvc-rv-check status-${r.status}`}>
              <div className="bvc-rv-check-head">
                <span className={`bvc-rv-tag st-${r.status}`}>{STATUS_LABEL[r.status] || r.status}</span>
                <span className="bvc-rv-stage">{STAGE_LABEL[r.stage] || r.stage || "CheckList"}</span>
                <code className="bvc-rv-code">{r.id}</code>
                <b className="bvc-rv-title" title={r.item}>{r.item || r.rule || "检查项"}</b>
              </div>
              <div className="bvc-rv-detail">{r.detail || "—"}</div>
              <div className="bvc-rv-check-meta">
                {r.category && <span>分类：{r.category}</span>}
                {r.rule && <span>规则：{r.rule}</span>}
                {r.expected && <span>期望：{r.expected}</span>}
              </div>
            </div>
          )) : <div className="bvc-note">还没有 CheckList 明细（导入 CheckList 并运行检查后显示）。</div>}
        </div>
      )}
    </>
  );

  return (
    <div className="bvc-review">
      <input ref={lldRef} type="file" accept=".xlsx,.xlsm,.csv,.tsv,.json" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload("lld", f); }} />
      <input ref={checkRef} type="file" accept=".xlsx,.xlsm,.csv,.tsv,.md,.markdown,.txt,.json" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload("checklist", f); }} />
      <input ref={orcadRef} type="file" accept=".net,.txt,.csv,.tsv,.xlsx,.xlsm,.json,.rpt,.log" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload("orcad", f); }} />
      <input ref={allegroRef} type="file" accept=".net,.txt,.csv,.tsv,.xlsx,.xlsm,.json,.rpt,.log" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload("allegro", f); }} />

      <div className="bvc-flowbar">
        {!hideSteps && (
          <div className="bvc-flowsteps" role="tablist" aria-label="审查流程">
            {STEP_META.map((st) => (
              <button key={st.id} role="tab" aria-selected={activeView === "input" && activeStep === st.id}
                className={`bvc-flowstep${activeView === "input" && activeStep === st.id ? " on" : ""}`}
                onClick={() => { setViewMode("input"); setStep(st.id); setCheckSearch(""); }} title={st.hint}>
                <span>{st.num}</span><b>{st.title}</b>
                <i className={ready[st.id] ? "on" : ""} />
              </button>
            ))}
            <button role="tab" aria-selected={activeView === "result"} className={`bvc-flowstep${activeView === "result" ? " on" : ""}`} onClick={() => { setViewMode("result"); onViewChange?.("result"); }} title="查看审查结果">
              <b>结果</b>
            </button>
          </div>
        )}
        <span className="spacer" />
        {(inputs.lld || inputs.checklist || inputs.orcad || inputs.allegro) && <button className="bvc-textbtn" disabled={Boolean(busy)} onClick={() => void clearAll()}>清空</button>}
        {(lldDirty || checkDirty) && <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void saveAll()}>{busy === "save" ? "保存中…" : "保存"}</button>}
        <button className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void run()}>{busy === "run" ? "检查中…" : "运行检查"}</button>
        {report && <button className="btn tiny" disabled={Boolean(busy)} onClick={exportReport}>导出</button>}
      </div>

      {busy && busy !== "run" && <div className="bvc-note">正在处理（本地解析）…</div>}
      {notice && <div className="bvc-note" role="status">{notice}</div>}
      {error && <div className="bvc-error" role="status">{error}</div>}
      {stale && report && <div className="bvc-rv-stale">输入已修改，当前结果可能过期，请重新点击「运行检查」。</div>}

      {activeView === "input" ? (
        <>
          <div className="bvc-step-panel">
            {activeStep === "CHECKLIST" && (
              <>
                <div className="bvc-icard">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">CheckList</span>
                    <div className="bvc-icard-text">
                      <b title={checkName || inputs.checklist?.name || ""}>{checkName || inputs.checklist?.name || "未导入 CheckList"}</b>
                      <span>{checkItems.length ? `${checkItems.length} 条 · LLD ${stageCounts.LLD} / SCH ${stageCounts.SCH} / BRD ${stageCounts.BRD}` : "支持 .xlsx / .csv / .md / .txt；导入后按阶段自动归类，也可在这里手动增删改"}</span>
                    </div>
                  </div>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => checkRef.current?.click()}>{checkItems.length ? "更换 CheckList" : "选择 CheckList…"}</button>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => addCheck("LLD")}>添加检查项</button>
                </div>
                <div className="bvc-check-section">
                  <div className="bvc-check-head">
                    <b>检查项</b>
                    <span className="bvc-rv-hint">共 {checkItems.length} 条 · 可改「阶段」决定在哪一轮执行</span>
                    <span className="spacer" />
                    <input className="bvc-rv-search bvc-check-search" value={checkSearch} onChange={(e) => setCheckSearch(e.target.value)} placeholder="筛选 CheckList…" aria-label="筛选 CheckList" spellCheck={false} />
                    <button className="btn tiny" disabled={Boolean(busy)} onClick={() => addCheck("LLD")}>添加</button>
                  </div>
                  <datalist id="bvc-rule-list">{RULE_OPTIONS.map((r) => <option key={r || "manual"} value={r} />)}</datalist>
                  {visibleChecks.length ? (
                    <div className="bvc-check-list">
                      {visibleChecks.map(({ it, idx }) => (
                        <div className="bvc-check-card" key={`${it.id}-${idx}`}>
                          <div className="bvc-check-line1">
                            <input className="bvc-cell-input bvc-check-id" value={it.id} onChange={(e) => updateCheck(idx, { id: e.target.value })} aria-label="ID" />
                            <input className="bvc-cell-input bvc-check-cat" value={it.category} onChange={(e) => updateCheck(idx, { category: e.target.value })} aria-label="分类" placeholder="分类" />
                            <input className="bvc-cell-input bvc-check-item" value={it.item} onChange={(e) => updateCheck(idx, { item: e.target.value })} aria-label="检查项" placeholder="检查项描述" title={it.item} />
                            <button className="icon-btn" onClick={() => deleteCheck(idx)} title="删除该检查项" aria-label="删除该检查项"><XIcon size={12} /></button>
                          </div>
                          <div className="bvc-check-line2">
                            <label>阶段<select className="bvc-select bvc-sev-select" value={it.stage || ""} onChange={(e) => updateCheck(idx, { stage: e.target.value })} aria-label="阶段"><option value="">自动</option><option value="LLD">LLD</option><option value="SCH">SCH</option><option value="BRD">BRD</option></select></label>
                            <label>规则<input className="bvc-cell-input bvc-check-rule" list="bvc-rule-list" value={it.rule} onChange={(e) => updateCheck(idx, { rule: e.target.value })} aria-label="规则" placeholder="自动/规则" /></label>
                            <label>目标<input className="bvc-cell-input bvc-check-target" value={it.target} onChange={(e) => updateCheck(idx, { target: e.target.value })} aria-label="目标" placeholder="U1 / VCC / U1.3=NET" /></label>
                            <label>期望<input className="bvc-cell-input bvc-check-expected" value={it.expected} onChange={(e) => updateCheck(idx, { expected: e.target.value })} aria-label="期望" /></label>
                            <label>级别<select className="bvc-select bvc-sev-select" value={it.severity} onChange={(e) => updateCheck(idx, { severity: e.target.value })} aria-label="级别"><option value="error">错误</option><option value="warn">警告</option><option value="info">提示</option></select></label>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="bvc-step-empty">
                      <span>{checkItems.length ? "当前筛选下没有 CheckList 项。" : "尚未导入 CheckList。导入后可在这里统一编辑，或点「添加检查项」手动创建。"}</span>
                    </div>
                  )}
                </div>
              </>
            )}

            {activeStep === "LLD" && (
              <>
                <div className="bvc-icard">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">LLD</span>
                    <div className="bvc-icard-text">
                      <b title={inputs.lld?.name || ""}>{inputs.lld?.name || "未导入 LLD"}</b>
                      <span>{inputs.lld?.summary ? `${inputs.lld.summary.sheets?.length || 0} Sheet · ${inputs.lld.summary.sheets?.reduce((n: number, s: any) => n + (s.rows || 0), 0) || 0} 行 · 位号/引脚/网络/电源轨/接口` : "多 Sheet XLSX（位号 / 引脚 / 网络 / 封装 / 电压 / 电源轨）"}</span>
                    </div>
                  </div>
                  {lldSheets.length > 0 && (
                    <button className={`btn tiny${showLldEditor ? " primary" : ""}`} onClick={() => setShowLldEditor((v) => !v)} title="展开/收起 LLD 表格编辑">
                      {showLldEditor ? "收起编辑" : "编辑 LLD"}
                    </button>
                  )}
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => lldRef.current?.click()}>{inputs.lld ? "更换 LLD" : "选择 LLD…"}</button>
                </div>
                {lldSheets.length > 0 ? (
                  showLldEditor ? (
                  <div className="bvc-lld-editor">
                    <div className="bvc-lld-bar">
                      <select className="bvc-select" value={lldSheetIdx} onChange={(e) => { setLldSheetIdx(Number(e.target.value)); setLldPage(0); setLldSearch(""); }} title="选择 LLD Sheet" aria-label="选择 LLD Sheet">
                        {lldSheets.map((s, i) => <option key={s.name} value={i}>{s.name}（{s.rows?.length || 0} 行）</option>)}
                      </select>
                      <input className="bvc-rv-search" value={lldSearch} onChange={(e) => { setLldSearch(e.target.value); setLldPage(0); }} placeholder="筛选当前 Sheet…" aria-label="筛选 LLD" spellCheck={false} />
                      <button className="btn tiny" disabled={Boolean(busy)} onClick={addLldRow}>添加行</button>
                      <button className={`btn tiny${showMap ? " primary" : ""}`} onClick={() => setShowMap((v) => !v)} title="展开/收起列映射">列映射（{Object.keys(curMap.columns).filter((k) => curMap.columns[k] != null).length}）</button>
                    </div>
                    {showMap && (
                      <div className="bvc-lld-map">
                        <div className="bvc-lld-map-row">
                          <label>表头行
                            <select className="bvc-select bvc-map-select" value={curMap.headerRow} onChange={(e) => handleHeaderRow(Number(e.target.value))} title="选择表头所在行">
                              {Array.from({ length: Math.min(Math.max(curRows.length, 1), 20) }).map((_, i) => <option key={i} value={i}>第 {i + 1} 行</option>)}
                            </select>
                          </label>
                          <span className="bvc-rv-hint">选择列映射到 LLD 字段；未映射的列不会进入审查</span>
                        </div>
                        <div className="bvc-lld-map-grid">
                          {LLD_FIELDS.map((f) => (
                            <label key={f.field} title={`映射列：${f.label}`}>
                              <span>{f.label}</span>
                              <select className="bvc-select bvc-map-select" value={curMap.columns[f.field] ?? ""} onChange={(e) => setMapField(f.field, e.target.value)}>
                                <option value="">—</option>
                                {Array.from({ length: Math.max(curCols, 1) }).map((_, c) => <option key={c} value={c}>{(curRows[curMap.headerRow]?.[c] || `列${c + 1}`).slice(0, 16)}</option>)}
                              </select>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="bvc-lld-table-wrap">
                      <table className="bvc-rv-table bvc-lld-table">
                        <thead>
                          <tr>
                            <th className="bvc-row-no">行</th>
                            {Array.from({ length: Math.max(curCols, 1) }).map((_, c) => <th key={c} title={`列 ${c + 1}`}>{curRows[curMap.headerRow]?.[c] || `列${c + 1}`}</th>)}
                            <th className="bvc-row-del" />
                          </tr>
                        </thead>
                        <tbody>
                          {lldVisible.map(({ r, idx }) => (
                            <tr key={idx} className={idx === curMap.headerRow ? "is-head" : ""}>
                              <td className="bvc-row-no"><button className={`bvc-row-btn${idx === curMap.headerRow ? " on" : ""}`} onClick={() => handleHeaderRow(idx)} title={idx === curMap.headerRow ? "当前表头行" : "设为表头行"} aria-label={`第 ${idx + 1} 行`}>{idx + 1}</button></td>
                              {Array.from({ length: Math.max(curCols, 1) }).map((_, c) => <td key={c}><input className="bvc-cell-input" value={r?.[c] ?? ""} onChange={(e) => updateLldCell(idx, c, e.target.value)} aria-label={`第${idx + 1}行第${c + 1}列`} spellCheck={false} /></td>)}
                              <td className="bvc-row-del"><button className="icon-btn" onClick={() => deleteLldRow(idx)} title="删除该行" aria-label="删除该行"><XIcon size={12} /></button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="bvc-lld-pager">
                      <span>共 {lldFiltered.length} 行（显示 {lldPageSafe * PAGE_SIZE + 1}–{Math.min(lldFiltered.length, (lldPageSafe + 1) * PAGE_SIZE)}）</span>
                      <button className="btn tiny" disabled={lldPageSafe <= 0} onClick={() => setLldPage(lldPageSafe - 1)}>上一页</button>
                      <button className="btn tiny" disabled={lldPageSafe >= lldPageCount - 1} onClick={() => setLldPage(lldPageSafe + 1)}>下一页</button>
                    </div>
                  </div>
                  ) : (
                    <div className="bvc-step-empty">
                      <span>LLD 已载入：当前 {lldSheets.length} 个 Sheet。需要调整表头、列映射或单元格时再点「编辑 LLD」。</span>
                      <button className="btn tiny" onClick={() => setShowLldEditor(true)}>编辑 LLD</button>
                    </div>
                  )
                ) : (
                  <div className="bvc-step-empty">
                    <span>尚未导入 LLD。导入多 Sheet XLSX 后可在这里切换 Sheet、调整列映射、编辑单元格。</span>
                    <button className="btn tiny primary" onClick={() => lldRef.current?.click()}><FolderIcon />选择 LLD…</button>
                  </div>
                )}
              </>
            )}

            {activeStep === "SCH" && (
              <>
                <div className="bvc-icard">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">SCH</span>
                    <div className="bvc-icard-text">
                      <b title={schDoc?.file?.name || inputs.sch?.name || ""}>{schDoc?.file?.name || inputs.sch?.name || "未打开 SCH"}</b>
                      <span>{schDoc?.stats ? `${schDoc.stats.pages} 页 · ${schDoc.stats.parts} 器件 · ${schDoc.stats.wires} 连线` : inputs.sch?.stats ? `${inputs.sch.stats.pages || 0} 页 · ${inputs.sch.stats.parts || 0} 器件` : "从 SCH Tab 打开 .DSN / .SCH.DCN"}</span>
                    </div>
                  </div>
                  <button className="btn tiny" onClick={() => onGoTab("schematic")}>{schDoc?.file ? "查看 SCH" : "去打开 SCH"}</button>
                  <button className="btn tiny" disabled={Boolean(busy) || !hasSch} onClick={() => void downloadNetlist()} title="导出 Cadence/Allegro 风格网表">导出网表</button>
                </div>
                <div className="bvc-icard bvc-icard-ref">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">OrCAD 参考</span>
                    <div className="bvc-icard-text">
                      <b title={inputs.orcad?.name || ""}>{inputs.orcad?.name || "未导入 OrCAD 参考"}</b>
                      <span>{inputs.orcad?.stats ? `${inputs.orcad.stats.components || 0} 器件 · ${inputs.orcad.stats.nets || 0} 网络 · ${inputs.orcad.stats.pins || 0} 引脚（${inputs.orcad.format || "netlist"}）` : "OrCAD Capture 导出网表（$PACKAGES/$NETS / CSV / XLSX），作为 SCH 验收 oracle"}</span>
                    </div>
                  </div>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => orcadRef.current?.click()}>{inputs.orcad ? "更换参考" : "选择 OrCAD 参考…"}</button>
                </div>
              </>
            )}

            {activeStep === "BRD" && (
              <>
                <div className="bvc-icard">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">BRD</span>
                    <div className="bvc-icard-text">
                      <b title={brdDoc?.file?.name || inputs.brd?.name || ""}>{brdDoc?.file?.name || inputs.brd?.name || "未打开 BRD"}</b>
                      <span>{brdDoc?.stats ? `${brdDoc.stats.parts} 器件 · ${brdDoc.stats.traces} 铜线 · ${brdDoc.stats.nets} 网络 · ${brdDoc.stats.layers} 层` : inputs.brd?.stats ? `${inputs.brd.stats.parts || 0} 器件 · ${inputs.brd.stats.nets || 0} 网络` : "从 BRD Tab 打开 .brd"}</span>
                    </div>
                  </div>
                  <button className="btn tiny" onClick={() => onGoTab("board")}>{brdDoc?.file ? "查看 BRD" : "去打开 BRD"}</button>
                </div>
                <div className="bvc-icard bvc-icard-ref">
                  <div className="bvc-icard-main">
                    <span className="bvc-icard-label">Allegro 参考</span>
                    <div className="bvc-icard-text">
                      <b title={inputs.allegro?.name || ""}>{inputs.allegro?.name || "未导入 Allegro 参考"}</b>
                      <span>{inputs.allegro?.stats ? `${inputs.allegro.stats.components || 0} 器件 · ${inputs.allegro.stats.nets || 0} 网络${inputs.allegro.stats.placements ? ` · ${inputs.allegro.stats.placements} Placement` : ""}（${inputs.allegro.format || "netlist"}）` : "Allegro 网表 / Placement 报表，作为 BRD 验收 oracle"}</span>
                    </div>
                  </div>
                  <button className="btn tiny" disabled={Boolean(busy)} onClick={() => allegroRef.current?.click()}>{inputs.allegro ? "更换参考" : "选择 Allegro 参考…"}</button>
                </div>
              </>
            )}

            {activeStep !== "CHECKLIST" && (
              <div className="bvc-icard bvc-icard-ref">
                <div className="bvc-icard-main">
                  <span className="bvc-icard-label">CheckList</span>
                  <div className="bvc-icard-text">
                    <b>本阶段 {stageCounts[activeStep as Stage] || 0} 条检查项</b>
                    <span>CheckList 统一在「CheckList」页管理；这一阶段运行时会按阶段字段自动带入</span>
                  </div>
                </div>
                <button className="btn tiny" onClick={() => { goStep("CHECKLIST"); setCheckSearch(""); }}>管理 CheckList</button>
              </div>
            )}
          </div>

        </>
      ) : report ? refreshReportView(report) : (
        <div className="bvc-rv-empty">
          <div className="empty-state compact">
            <div className="empty-state-mark">◇</div>
            <b>检查结果还没有生成</b>
            <p>按 ① CheckList → ② LLD → ③ SCH → ④ BRD 完成输入，再点击「运行检查」。</p>
            <div className="empty-state-action">
              <button className="btn tiny primary" onClick={() => { setViewMode("input"); onViewChange?.("input"); }}>去输入工作台</button>
              <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void run()}>运行检查</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
