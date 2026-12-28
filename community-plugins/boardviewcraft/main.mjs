/**
 * BoardViewCraft 外置插件主进程（utilityProcess）。
 *
 * 解析内核：Rust WASM（boardviewcraft.wasm）
 *   - .brd  Allegro 二进制版图
 *   - .DSN / .SCH.DCN  OrCAD Capture OLE2 原理图
 * 设计审查：本地 xlsx-lite + review.mjs
 *   - LLD（多 Sheet XLSX）→ 内部一致性
 *   - LLD + CheckList → SCH
 *   - LLD + CheckList + SCH → BRD
 */
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeBoardView } from "./boardviewcraft-wasm.mjs";
import { parseTableFile, summarizeParsedTable } from "./xlsx-lite.mjs";
import { buildReview, collectLld, collectChecklist } from "./review.mjs";
import { parseReferenceFile, summarizeReference, exportCadenceNetlist } from "./oracle.mjs";

const PLUGIN_ID = "com.artcraft.boardviewcraft";
const KEY_LAST = "boardviewcraft.last";
const KEY_BOARD = "boardviewcraft.doc.board";
const KEY_SCH = "boardviewcraft.doc.schematic";
const KEY_LLD = "boardviewcraft.input.lld";
const KEY_CHECKLIST = "boardviewcraft.input.checklist";
const KEY_REVIEW = "boardviewcraft.review";
const KEY_ORCAD = "boardviewcraft.input.orcad";
const KEY_ALLEGRO = "boardviewcraft.input.allegro";
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_TABLE_BYTES = 80 * 1024 * 1024;
const MAX_STORED = 2_500_000;
const MAX_DOC_STORED = 8_000_000;
let ctxRef = null;

function sizeOf(value) {
  try { return Buffer.byteLength(JSON.stringify(value ?? null), "utf8"); } catch { return 0; }
}

async function saveLast(doc, filePath = "") {
  try {
    const full = { doc, path: filePath };
    if (sizeOf(full) <= MAX_STORED) await ctxRef?.storage.set(KEY_LAST, full);
    else await ctxRef?.storage.set(KEY_LAST, { path: filePath, file: doc.file, format: doc.format, kind: doc.kind, stats: doc.stats });
  } catch { /* storage 失败不影响本次解析 */ }
}

async function saveKindDoc(doc, filePath = "") {
  const key = doc?.format === "brd" ? KEY_BOARD : doc?.format === "dsn" ? KEY_SCH : "";
  if (!key) return;
  try {
    const full = { doc, path: filePath };
    if (sizeOf(full) <= MAX_DOC_STORED) await ctxRef?.storage.set(key, full);
    else await ctxRef?.storage.set(key, { path: filePath, file: doc.file, format: doc.format, kind: doc.kind, stats: doc.stats });
  } catch { /* ignore */ }
}

async function reloadDocFromPath(filePath, name) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile() || stat.size > MAX_BYTES) return null;
  const bytes = await fs.readFile(filePath);
  const doc = await analyzeBoardView(new Uint8Array(bytes), { name: name || path.basename(filePath) });
  doc.file.path = path.resolve(filePath);
  return doc;
}

async function lastDoc() {
  let stored = null;
  try { stored = await ctxRef?.storage.get(KEY_LAST); } catch { stored = null; }
  if (!stored) return null;
  if (stored.doc) return stored.doc;
  if (stored.path) {
    try {
      const doc = await reloadDocFromPath(stored.path, stored.file?.name);
      if (doc) { await saveLast(doc, stored.path); return doc; }
    } catch { /* 文件已移动 / 删除 */ }
  }
  return null;
}

async function loadKindDoc(key) {
  let stored = null;
  try { stored = await ctxRef?.storage.get(key); } catch { stored = null; }
  if (!stored) return null;
  if (stored.doc) return stored.doc;
  if (stored.path) {
    try {
      const doc = await reloadDocFromPath(stored.path, stored.file?.name);
      if (doc) { await saveKindDoc(doc, stored.path); return doc; }
    } catch { /* ignore */ }
  }
  return null;
}

async function analyzePath(raw) {
  const target = String(raw || "").trim();
  if (!target) throw new Error("缺少文件路径");
  const abs = path.resolve(target);
  const stat = await fs.stat(abs);
  if (!stat.isFile()) throw new Error(`不是文件：${abs}`);
  if (stat.size > MAX_BYTES) throw new Error(`文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB > 256MB`);
  const bytes = await fs.readFile(abs);
  const doc = await analyzeBoardView(new Uint8Array(bytes), { name: path.basename(abs) });
  doc.file.path = abs;
  await saveLast(doc, abs);
  await saveKindDoc(doc, abs);
  return { doc, path: abs, name: path.basename(abs), size: stat.size };
}

function summaryLine(doc) {
  if (!doc) return "BoardViewCraft";
  if (doc.format === "dsn") {
    const s = doc.stats || {};
    return `OrCAD 原理图 · ${s.pages || 0} 页 · ${s.parts || 0} 器件 · ${s.wires || 0} 段连线 · ${s.symbols || 0} 个符号`;
  }
  const s = doc.stats || {};
  return `Allegro 版图 · ${s.parts || 0} 器件 · ${s.traces || 0} 段铜线 · ${s.vias || 0} 过孔 · ${s.pours || 0} 块铺铜 · ${s.nets || 0} 网络 · ${s.layers || 0} 层`;
}

function buildCard(doc, { title = "BoardViewCraft", guide = false, pathName = "" } = {}) {
  if (guide) {
    return {
      title: "BoardViewCraft",
      summary: "打开原理图 / 版图，或进入 LLD → SCH → BRD 设计审查",
      body: "",
      actions: [
        {
          id: "pick", label: "选择 .brd / .DSN 文件…", kind: "primary",
          pickFile: { accept: ".brd,.dsn,.dcn,.sch", pluginId: PLUGIN_ID, commandId: "bvc.open", field: "path" },
        },
        { id: "paste", label: "粘贴路径", paste: { kind: "path", pluginId: PLUGIN_ID, commandId: "bvc.open" } },
        { id: "review", label: "设计审查", openView: { viewId: "boardviewcraft", payload: { tab: "review" } } },
      ],
    };
  }
  const file = pathName || doc?.file?.name || "";
  const kindLabel = doc?.format === "dsn" ? "OrCAD 原理图" : doc?.format === "brd" ? "Allegro 版图" : "PCB";
  return {
    title: `${title} · ${file || kindLabel}`,
    summary: summaryLine(doc),
    body: `\`${file}\`\n\n${summaryLine(doc)}`,
    status: "done",
    actions: [
      {
        id: "open", label: "在 BoardViewCraft 面板中查看", kind: "primary",
        openView: {
          viewId: "boardviewcraft",
          payload: doc?.file?.path ? { openFile: { path: doc.file.path, name: file } } : { loadLast: true },
        },
      },
      { id: "review", label: "设计审查", openView: { viewId: "boardviewcraft", payload: { tab: "review" } } },
      { id: "context", label: "带入对话", command: { commandId: "bvc.context" } },
    ],
  };
}

async function importTable(key, { name, base64, path: filePath } = {}) {
  let bytes, filename = String(name || "").slice(0, 200);
  if (filePath) {
    const abs = path.resolve(String(filePath));
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`不是文件：${abs}`);
    if (stat.size > MAX_TABLE_BYTES) throw new Error(`表格文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB`);
    bytes = await fs.readFile(abs);
    filename = filename || path.basename(abs);
  } else {
    const raw = String(base64 || "");
    if (!raw) throw new Error("缺少表格文件内容");
    bytes = Buffer.from(raw, "base64");
    if (!bytes.length) throw new Error("表格文件为空");
  }
  if (bytes.length > MAX_TABLE_BYTES) throw new Error(`表格文件过大：${(bytes.length / 1024 / 1024).toFixed(1)}MB`);
  const parsed = parseTableFile(filename || "table.xlsx", bytes);
  const record = { name: parsed.name, kind: parsed.kind, parsed, path: filePath ? path.resolve(String(filePath)) : "", bytes: bytes.length, importedAt: Date.now() };
  await ctxRef?.storage.set(key, record);
  return { ok: true, name: parsed.name, kind: parsed.kind, bytes: bytes.length, summary: summarizeParsedTable(parsed) };
}

function reviewInputSummary(lldRec, checklistRec, schDoc, brdDoc, orcadRec = null, allegroRec = null) {
  return {
    lld: lldRec ? { name: lldRec.name, kind: lldRec.kind, bytes: lldRec.bytes || 0, importedAt: lldRec.importedAt || 0, summary: lldRec.parsed ? summarizeParsedTable(lldRec.parsed) : null } : null,
    checklist: checklistRec ? { name: checklistRec.name, kind: checklistRec.kind, bytes: checklistRec.bytes || 0, importedAt: checklistRec.importedAt || 0, summary: checklistRec.parsed ? summarizeParsedTable(checklistRec.parsed) : null } : null,
    sch: schDoc ? { name: schDoc.file?.name || "", stats: schDoc.stats || {} } : null,
    brd: brdDoc ? { name: brdDoc.file?.name || "", stats: brdDoc.stats || {} } : null,
    orcad: orcadRec ? summarizeReference(orcadRec.parsed) : null,
    allegro: allegroRec ? summarizeReference(allegroRec.parsed) : null,
  };
}

async function importReference(kind, { name, base64, path: filePath } = {}) {
  let bytes, filename = String(name || "").slice(0, 200);
  if (filePath) {
    const abs = path.resolve(String(filePath));
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`不是文件：${abs}`);
    if (stat.size > MAX_TABLE_BYTES) throw new Error(`参考文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB`);
    bytes = await fs.readFile(abs);
    filename = filename || path.basename(abs);
  } else {
    const raw = String(base64 || "");
    if (!raw) throw new Error("缺少参考文件内容");
    bytes = Buffer.from(raw, "base64");
    if (!bytes.length) throw new Error("参考文件为空");
  }
  const parsed = parseReferenceFile(kind, filename || (kind === "orcad" ? "orcad-ref.net" : "allegro-ref.rpt"), bytes);
  const key = kind === "orcad" ? KEY_ORCAD : KEY_ALLEGRO;
  const record = { name: parsed.name, kind, format: parsed.format, parsed, path: filePath ? path.resolve(String(filePath)) : "", bytes: bytes.length, importedAt: Date.now() };
  await ctxRef?.storage.set(key, record);
  return { ok: true, kind, name: parsed.name, format: parsed.format, mode: parsed.mode, stats: parsed.stats, summary: summarizeReference(parsed) };
}

export function activate(ctx) {
  ctxRef = ctx;

  ctx.api.handle("bvc.analyze", async ({ name, base64 } = {}) => {
    const raw = String(base64 || "");
    if (!raw) throw new Error("缺少文件内容");
    const bytes = Buffer.from(raw, "base64");
    if (!bytes.length) throw new Error("文件为空");
    if (bytes.length > MAX_BYTES) throw new Error(`文件过大：${(bytes.length / 1024 / 1024).toFixed(1)}MB > 256MB`);
    const doc = await analyzeBoardView(new Uint8Array(bytes), { name: String(name || "design").slice(0, 200) });
    await saveLast(doc, "");
    await saveKindDoc(doc, "");
    return { ok: true, doc };
  });

  ctx.api.handle("bvc.analyzeFile", async ({ path: file, name } = {}) => {
    const target = String(file || "").trim();
    if (!target) throw new Error("缺少文件路径");
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error("不是文件");
    if (stat.size > MAX_BYTES) throw new Error(`文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB > 256MB`);
    const bytes = await fs.readFile(target);
    const abs = path.resolve(target);
    const doc = await analyzeBoardView(new Uint8Array(bytes), { name: String(name || path.basename(target)).slice(0, 200) });
    doc.file.path = abs;
    await saveLast(doc, abs);
    await saveKindDoc(doc, abs);
    return { ok: true, doc, path: abs, name: String(name || path.basename(target)), size: stat.size };
  });

  ctx.api.handle("bvc.last", async () => {
    try { return await lastDoc(); } catch { return null; }
  });

  ctx.api.handle("bvc.meta", async () => {
    const stored = await ctx.storage.get(KEY_LAST).catch(() => null);
    if (!stored) return null;
    return { path: stored.path || "", file: stored.file || stored.doc?.file || {}, format: stored.format || stored.doc?.format || "", kind: stored.kind || stored.doc?.kind || "", stats: stored.stats || stored.doc?.stats || {} };
  });

  ctx.api.handle("bvc.clear", async () => {
    await ctx.storage.delete(KEY_LAST);
    return { ok: true };
  });


  ctx.api.handle("bvc.input.get", async ({ kind } = {}) => {
    const key = kind === "lld" ? KEY_LLD : kind === "checklist" ? KEY_CHECKLIST : "";
    if (!key) throw new Error("未知的输入类型");
    const rec = await ctx.storage.get(key).catch(() => null);
    if (!rec?.parsed) return null;
    if (kind === "checklist") {
      const items = collectChecklist(rec.parsed).records.map((r) => ({
        id: r.id, category: r.category, item: r.item, rule: r.rule, expected: r.expected,
        severity: r.severity, target: r.target, subject: r.subject, note: r.note, stage: r.stage || "",
      }));
      return { kind, name: rec.name || rec.parsed.name || "", format: rec.parsed.kind || "", bytes: rec.bytes || 0, path: rec.path || "", items };
    }
    const parsed = rec.parsed;
    const tables = collectLld(parsed).tables.map((t) => ({
      sheet: t.sheet, headerRow: t.header ? t.header.idx : -1, columns: t.columns || {},
    }));
    return { kind, name: rec.name || parsed.name || "", format: parsed.kind || "", bytes: rec.bytes || 0, path: rec.path || "", sheets: parsed.sheets || [], maps: parsed.maps || {}, tables };
  });

  ctx.api.handle("bvc.input.save", async ({ kind, name, sheets, maps, items } = {}) => {
    const key = kind === "lld" ? KEY_LLD : kind === "checklist" ? KEY_CHECKLIST : "";
    if (!key) throw new Error("未知的输入类型");
    const prev = await ctx.storage.get(key).catch(() => null);
    const cleanSheets = (list) => (Array.isArray(list) ? list : []).slice(0, 60).map((s, i) => ({
      name: String(s?.name || `Sheet${i + 1}`).slice(0, 80),
      rows: (Array.isArray(s?.rows) ? s.rows : []).slice(0, 12000).map((r) => (Array.isArray(r) ? r : []).slice(0, 120).map((c) => String(c ?? "").slice(0, 2000))),
    }));
    let parsed;
    if (kind === "checklist") {
      const headers = ["ID", "分类", "阶段", "检查项", "规则", "目标", "期望", "级别", "备注"];
      const rows = [headers];
      for (const it of Array.isArray(items) ? items : []) {
        if (!it) continue;
        rows.push([
          String(it.id || "").slice(0, 40), String(it.category || "").slice(0, 80),
          String(it.stage || "").slice(0, 20),
          String(it.item || "").slice(0, 500), String(it.rule || "").slice(0, 80),
          String(it.target || "").slice(0, 200), String(it.expected || "").slice(0, 300),
          String(it.severity || "warn").slice(0, 20), String(it.note || "").slice(0, 500),
        ]);
      }
      parsed = { name: String(name || prev?.name || "CheckList").slice(0, 200), kind: "edited", sheets: [{ name: "CheckList", rows }] };
    } else {
      const cleanMaps = {};
      if (maps && typeof maps === "object") {
        for (const [sheetName, m] of Object.entries(maps)) {
          if (!m || typeof m !== "object") continue;
          const columns = {};
          for (const [field, col] of Object.entries(m.columns || {})) {
            const idx = Number(col);
            if (Number.isInteger(idx) && idx >= 0) columns[String(field)] = idx;
          }
          cleanMaps[String(sheetName)] = { headerRow: Number.isInteger(m.headerRow) ? m.headerRow : 0, columns };
        }
      }
      parsed = { name: String(name || prev?.name || "LLD").slice(0, 200), kind: "edited", sheets: cleanSheets(sheets), maps: cleanMaps };
    }
    const record = {
      name: parsed.name, kind: parsed.kind, parsed,
      path: prev?.path || "", bytes: sizeOf(parsed), importedAt: prev?.importedAt || Date.now(), editedAt: Date.now(),
    };
    await ctx.storage.set(key, record);
    const out = { ok: true, summary: summarizeParsedTable(parsed) };
    if (kind === "checklist") {
      out.items = collectChecklist(parsed).records.map((r) => ({
        id: r.id, category: r.category, item: r.item, rule: r.rule, expected: r.expected,
        severity: r.severity, target: r.target, subject: r.subject, note: r.note, stage: r.stage || "",
      }));
    } else {
      out.tables = collectLld(parsed).tables.map((t) => ({ sheet: t.sheet, headerRow: t.header ? t.header.idx : -1, columns: t.columns || {} }));
      out.maps = parsed.maps || {};
    }
    return out;
  });

  // ── 设计审查输入与执行 ────────────────────────────────────────────────
  ctx.api.handle("bvc.importLld", async (args = {}) => importTable(KEY_LLD, args));
  ctx.api.handle("bvc.importChecklist", async (args = {}) => importTable(KEY_CHECKLIST, args));
  ctx.api.handle("bvc.importRef", async ({ kind, ...args } = {}) => {
    const k = kind === "orcad" ? "orcad" : kind === "allegro" ? "allegro" : "";
    if (!k) throw new Error("参考类型必须是 orcad 或 allegro");
    return importReference(k, args);
  });
  ctx.api.handle("bvc.exportNetlist", async () => {
    const sch = await loadKindDoc(KEY_SCH);
    if (!sch) throw new Error("还没有打开原理图，无法导出网表");
    const text = exportCadenceNetlist(sch);
    const base = String(sch.file?.name || "design").replace(/\.[^.]+$/, "");
    return { ok: true, name: `${base}.net`, text };
  });

  ctx.api.handle("bvc.review.inputs", async () => {
    const [lldRec, checkRec, schDoc, brdDoc, orcadRec, allegroRec] = await Promise.all([
      ctx.storage.get(KEY_LLD).catch(() => null),
      ctx.storage.get(KEY_CHECKLIST).catch(() => null),
      loadKindDoc(KEY_SCH),
      loadKindDoc(KEY_BOARD),
      ctx.storage.get(KEY_ORCAD).catch(() => null),
      ctx.storage.get(KEY_ALLEGRO).catch(() => null),
    ]);
    return reviewInputSummary(lldRec, checkRec, schDoc, brdDoc, orcadRec, allegroRec);
  });

  ctx.api.handle("bvc.review.run", async () => {
    const [lldRec, checkRec, schDoc, brdDoc, orcadRec, allegroRec] = await Promise.all([
      ctx.storage.get(KEY_LLD).catch(() => null),
      ctx.storage.get(KEY_CHECKLIST).catch(() => null),
      loadKindDoc(KEY_SCH),
      loadKindDoc(KEY_BOARD),
      ctx.storage.get(KEY_ORCAD).catch(() => null),
      ctx.storage.get(KEY_ALLEGRO).catch(() => null),
    ]);
    if (!lldRec && !checkRec && !schDoc && !brdDoc && !orcadRec && !allegroRec) throw new Error("还没有可审查的输入：请先导入 LLD / CheckList 并打开原理图或版图");
    const report = buildReview({
      lld: lldRec?.parsed || null,
      checklist: checkRec?.parsed || null,
      schDoc: schDoc || null,
      brdDoc: brdDoc || null,
      orcadRef: orcadRec?.parsed || null,
      allegroRef: allegroRec?.parsed || null,
      options: {},
    });
    report.sources.inputs = reviewInputSummary(lldRec, checkRec, schDoc, brdDoc, orcadRec, allegroRec);
    await ctx.storage.set(KEY_REVIEW, { report, generatedAt: report.generatedAt }).catch(() => {});
    return { ok: true, report };
  });

  ctx.api.handle("bvc.review.last", async () => {
    try { return (await ctx.storage.get(KEY_REVIEW))?.report || null; } catch { return null; }
  });

  ctx.api.handle("bvc.review.clear", async () => {
    await ctx.storage.delete(KEY_REVIEW).catch(() => {});
    await ctx.storage.delete(KEY_LLD).catch(() => {});
    await ctx.storage.delete(KEY_CHECKLIST).catch(() => {});
    await ctx.storage.delete(KEY_ORCAD).catch(() => {});
    await ctx.storage.delete(KEY_ALLEGRO).catch(() => {});
    return { ok: true };
  });

  ctx.commands.register("bvc.open", async (args = {}) => {
    const raw = String(args?.path || "").trim();
    if (!raw) {
      return {
        openView: "boardviewcraft",
        card: buildCard(null, { guide: true }),
        toast: "BoardViewCraft 已打开：选择 .brd / .DSN 文件",
      };
    }
    const res = await analyzePath(raw);
    return {
      openView: { viewId: "boardviewcraft", payload: { openFile: { path: res.path, name: res.name, size: res.size } } },
      card: buildCard(res.doc, { title: "BoardViewCraft", pathName: res.name }),
      toast: `已在 BoardViewCraft 打开 ${res.name}`,
    };
  });

  ctx.commands.register("bvc.last", async () => {
    const doc = await lastDoc();
    if (!doc) {
      return {
        openView: "boardviewcraft",
        card: buildCard(null, { guide: true }),
        toast: "还没有最近文件：先在面板里打开 .brd / .DSN",
      };
    }
    return {
      openView: { viewId: "boardviewcraft", payload: { loadLast: true } },
      card: buildCard(doc, { title: "最近一次 BoardViewCraft" }),
      toast: `已载入最近一次文件：${doc.file?.name || "未命名"}`,
    };
  });

  ctx.commands.register("bvc.review", async () => {
    const stored = await ctx.storage.get(KEY_REVIEW).catch(() => null);
    const report = stored?.report || null;
    const s = report?.summary;
    return {
      openView: { viewId: "boardviewcraft", payload: { tab: "review" } },
      card: {
        title: "BoardViewCraft · 设计审查",
        summary: s ? `错误 ${s.errors} · 警告 ${s.warnings} · 提示 ${s.infos} · CheckList 通过 ${s.checklist.pass}/${s.checklist.pass + s.checklist.fail + s.checklist.manual}` : "导入 LLD（XLSX）与 CheckList，然后运行 SCH / BRD 交叉检查",
        status: "done",
        actions: [
          { id: "open", label: "打开设计审查面板", kind: "primary", openView: { viewId: "boardviewcraft", payload: { tab: "review" } } },
          ...(report ? [{ id: "context", label: "带入对话", command: { commandId: "bvc.context" } }] : []),
        ],
      },
      toast: report ? `已打开设计审查：${s.errors} 错误 / ${s.warnings} 警告` : "已打开设计审查面板",
    };
  });

  ctx.commands.register("bvc.context", async () => {
    const doc = await lastDoc();
    const storedReview = await ctx.storage.get(KEY_REVIEW).catch(() => null);
    const report = storedReview?.report || null;
    if (!doc && !report) return { toast: "还没有 BoardViewCraft 文件：先打开 .brd / .DSN" };
    const s = doc?.stats || {};
    const file = doc?.file?.name || "design";
    const baseText = doc
      ? (doc.format === "dsn"
        ? `${file} · OrCAD 原理图 · ${s.pages || 0} 页 · ${s.parts || 0} 器件 · ${s.wires || 0} 段连线`
        : `${file} · Allegro 版图 · ${s.parts || 0} 器件 · ${s.traces || 0} 段铜线 · ${s.vias || 0} 过孔 · ${s.pours || 0} 块铺铜 · ${s.nets || 0} 网络 · ${s.layers || 0} 层`)
      : "BoardViewCraft";
    const rs = report?.summary;
    const reviewText = rs
      ? `审查：错误 ${rs.errors} / 警告 ${rs.warnings} / 提示 ${rs.infos}，CheckList 通过 ${rs.checklist.pass} / 失败 ${rs.checklist.fail} / 待人工 ${rs.checklist.manual}`
      : "";
    const text = [baseText, reviewText].filter(Boolean).join(" · ");
    await ctx.chat.context.set({
      viewId: "boardviewcraft",
      label: `BoardViewCraft · ${doc ? file : "设计审查"}`,
      text,
      payload: { file, format: doc?.format || "", stats: s, review: rs || null, findings: report?.findings?.slice(0, 20) || [] },
      source: { file },
      component: "BoardViewCraft",
    });
    return { toast: report ? "已把 PCB / 原理图与审查概要带入输入框" : "已把 PCB / 原理图概要带入输入框" };
  });
}

export function deactivate() {
  ctxRef = null;
}
