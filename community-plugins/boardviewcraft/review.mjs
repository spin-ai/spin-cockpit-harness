/**
 * 硬件设计审查引擎：
 *   1) LLD（多 Sheet XLSX）内部一致性
 *   2) LLD + CheckList → SCH 检查
 *   3) LLD + CheckList + SCH → BRD 检查
 *   4) CheckList 结构化/文本规则执行（无法自动判定的标为 manual，不伪造结论）
 * 纯 JS，不依赖第三方库；作为外部插件 main.mjs 的本地能力运行。
 */
import { checkOracleReferences } from "./oracle.mjs";

const LLD_ALIASES = {
  ref: ["refdes", "ref", "designator", "reference", "位号", "器件位号", "元件位号", "器件编号", "器件"],
  pin: ["pin", "pinno", "pinnumber", "pin#", "引脚", "引脚号", "管脚", "管脚号"],
  net: ["net", "netname", "signal", "signalname", "网络", "网络名", "信号", "信号名"],
  package: ["package", "footprint", "pcbfootprint", "封装", "封装名", "footprintname"],
  part: ["part", "partnumber", "partno", "mpn", "型号", "物料", "器件型号", "物料编号", "value", "值", "规格", "参数", "器件值"],
  power: ["power", "powerdomain", "rail", "电源", "电源域", "电压域", "供电"],
  voltage: ["voltage", "v", "电压", "电平"],
  direction: ["direction", "io", "方向", "类型"],
  function: ["function", "desc", "description", "说明", "功能", "描述", "备注", "note"],
  block: ["block", "module", "sheet", "电路", "模块", "功能模块", "所属模块", "页面"],
  interface: ["interface", "bus", "接口", "总线"],
};

const CHECK_ALIASES = {
  id: ["id", "no", "序号", "编号", "检查项编号", "checkid", "#"],
  category: ["category", "type", "分类", "类别", "检查类别", "类型"],
  stage: ["stage", "阶段", "检查阶段", "层级", "phase"],
  item: ["item", "check", "checklist", "检查项", "检查内容", "项目", "描述", "requirement", "需求", "检查点"],
  rule: ["rule", "checktype", "规则", "检查规则", "自动检查", "校验", "检查方式"],
  expected: ["expected", "criteria", "标准", "期望", "要求", "判定标准", "通过条件", "验收标准"],
  severity: ["severity", "level", "级别", "严重程度", "优先级", "等级"],
  target: ["target", "object", "对象", "关联对象", "关联器件", "关联网络", "目标", "目标对象", "对象名"],
  subject: ["subject", "refdes", "net", "位号", "目标器件", "目标网络"],
  note: ["note", "备注", "说明", "details", "详情"],
};

function normToken(s) {
  return String(s || "").toLowerCase().replace(/[\s_\-/.()（）【】[\]:：]+/g, "");
}

function normHeader(s) {
  return normToken(s);
}

function makeAliasMap(aliases) {
  const map = new Map();
  for (const [field, list] of Object.entries(aliases)) {
    for (const a of list) map.set(normHeader(a), field);
  }
  return map;
}
const LLD_MAP = makeAliasMap(LLD_ALIASES);
const CHECK_MAP = makeAliasMap(CHECK_ALIASES);

function detectHeader(rows, aliasMap) {
  const limit = Math.min(rows.length, 12);
  let best = { idx: -1, columns: {}, score: 0 };
  for (let r = 0; r < limit; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const columns = {};
    let score = 0;
    for (let c = 0; c < row.length; c++) {
      const field = aliasMap.get(normHeader(row[c]));
      if (field && columns[field] == null) { columns[field] = c; score += 1; }
    }
    if (score > best.score) best = { idx: r, columns, score };
  }
  return best.score >= 1 ? best : { idx: -1, columns: {}, score: 0 };
}

function extractTables(parsed, aliasMap) {
  const sheets = Array.isArray(parsed?.sheets) ? parsed.sheets : [];
  const maps = parsed?.maps && typeof parsed.maps === "object" ? parsed.maps : null;
  return sheets.map((sheet) => {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const override = maps && maps[sheet.name] && typeof maps[sheet.name] === "object" ? maps[sheet.name] : null;
    let header = detectHeader(rows, aliasMap);
    if (override && Number.isInteger(override.headerRow) && override.headerRow >= 0 && override.headerRow < rows.length && override.columns && typeof override.columns === "object") {
      const columns = {};
      for (const [field, col] of Object.entries(override.columns)) {
        const idx = Number(col);
        if (Number.isInteger(idx) && idx >= 0) columns[field] = idx;
      }
      header = { idx: Number(override.headerRow), columns, score: Object.keys(columns).length };
    }
    if (header.idx < 0) return { sheet: sheet.name, header: null, columns: {}, records: [], rawRows: rows.slice(0, 12) };
    const records = [];
    for (let i = header.idx + 1; i < rows.length; i++) {
      const row = Array.isArray(rows[i]) ? rows[i] : [];
      const rec = { _sheet: sheet.name, _row: i + 1 };
      let any = false;
      for (const [field, col] of Object.entries(header.columns)) {
        const v = String(row[col] ?? "").trim();
        rec[field] = v;
        if (v) any = true;
      }
      if (any) records.push(rec);
    }
    return { sheet: sheet.name, header, columns: header.columns, records };
  });
}

function isSyntheticNet(key) {
  const k = String(key || "");
  return !k || k.startsWith("N$") || k.startsWith("$N");
}

function normRef(v) {
  return String(v || "").trim().toUpperCase();
}

function normPin(v) {
  const s = String(v || "").trim();
  const digits = s.match(/^0*(\d+)$/);
  return digits ? digits[1] : s;
}

function normNet(v) {
  return String(v || "").trim();
}

function normPkg(v) {
  return String(v || "").toLowerCase().replace(/[\s_-]+/g, "");
}

function parseVoltage(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  let m = /^([+-]?\d+(?:\.\d+)?)\s*v$/i.exec(s);
  if (m) return Number(m[1]);
  m = /^([+-]?\d+)v(\d+)$/i.exec(s);
  if (m) return Number(`${m[1]}.${m[2]}`);
  m = /^([+-]?\d+(?:\.\d+)?)$/.exec(s);
  if (m) return Number(m[1]);
  return null;
}

function normalizeSeverity(v) {
  const s = String(v || "").toLowerCase();
  if (/error|high|fail|严重|高|blocker|阻断/.test(s)) return "error";
  if (/warn|medium|中|一般|major/.test(s)) return "warn";
  if (/info|low|低|提示|minor/.test(s)) return "info";
  return "warn";
}

function guessStage(text) {
  const t = String(text || "");
  if (/\bLLD\b/i.test(t)) return "LLD";
  if (/原理图|\bSCH\b|\bDSN\b|schematic/i.test(t)) return "SCH";
  if (/版图|\bBRD\b|\bPCB\b|Allegro|layout/i.test(t)) return "BRD";
  return "";
}

function normalizeStage(value) {
  const t = String(value || "").trim();
  if (!t) return "";
  if (/^(LLD|表格|规格|需求)$/i.test(t) || /LLD/i.test(t)) return "LLD";
  if (/^(SCH|原理图|DSN|SCH\.DSN)$/i.test(t) || /原理图|SCH|DSN|schematic/i.test(t)) return "SCH";
  if (/^(BRD|版图|PCB|Allegro|layout)$/i.test(t) || /版图|PCB|BRD|Allegro|layout/i.test(t)) return "BRD";
  return "";
}

function detectRuleKind(item) {
  const text = `${item.item || ""} ${item.expected || ""} ${item.target || ""} ${item.subject || ""} ${item.note || ""}`;
  const allRefs = extractRefTokens(text);
  let kind = "";
  if (/ref_?exist|part_?exist|designator|器件存在|位号存在/i.test(item.rule || "")) kind = "ref_exist";
  if (/net_?exist|网络存在/i.test(item.rule || "")) kind = "net_exist";
  if (/pin_?net|引脚.*网络|网络.*引脚/i.test(item.rule || "")) kind = "pin_net";
  if (/package|footprint|封装/i.test(item.rule || "")) kind = "package";
  if (/decoupl|去耦/i.test(item.rule || "")) kind = "decoupling";
  if (/test_?point|测试点/i.test(item.rule || "")) kind = "testpoint";
  if (/pull_?up|上拉/i.test(item.rule || "")) kind = "pullup";
  if (/power_?rail|power_?net|电源/i.test(item.rule || "") && !kind) kind = "power_net";
  if (/outline|板框/i.test(item.rule || "")) kind = "board_outline";
  if (!kind) {
    if (/去耦|decoupl/i.test(`${item.item || ""} ${item.category || ""}`)) kind = "decoupling";
    else if (/测试点|test\s*point/i.test(`${item.item || ""} ${item.category || ""}`)) kind = "testpoint";
    else if (/上拉|pull.?up/i.test(`${item.item || ""} ${item.category || ""}`)) kind = "pullup";
    else if (/板框|outline/i.test(`${item.item || ""} ${item.category || ""}`)) kind = "board_outline";
    else if (/电源轨|power\s*rail|电源网络/i.test(`${item.item || ""} ${item.category || ""}`)) kind = "power_net";
    else if (allRefs.length && /存在|包含|必须|应有|required|must|exist/i.test(text)) kind = "ref_exist";
  }
  return kind;
}

function resolveChecklistStage(item) {
  const explicit = normalizeStage(item.stage) || guessStage(item.category);
  if (explicit) return explicit;
  const kind = detectRuleKind(item);
  const text = `${item.category || ""} ${item.item || ""} ${item.rule || ""} ${item.note || ""}`;
  if (kind === "board_outline") return "BRD";
  if (/版图|\bBRD\b|\bPCB\b|Allegro|layout/i.test(text)) return "BRD";
  if (/\bLLD\b|规格书|表格/i.test(text)) return "LLD";
  if (kind === "ref_exist" || kind === "net_exist" || kind === "pin_net" || kind === "package" || kind === "decoupling" || kind === "testpoint" || kind === "pullup" || kind === "power_net") return "SCH";
  return "SCH";
}

export function collectLld(parsed) {
  const tables = extractTables(parsed, LLD_MAP);
  const records = tables.flatMap((t) => t.records);
  const components = new Map();
  const pins = new Map();
  const nets = new Map();
  for (const r of records) {
    const ref = normRef(r.ref);
    const net = normNet(r.net);
    const pkg = String(r.package || "").trim();
    const part = String(r.part || "").trim();
    if (ref) {
      const cur = components.get(ref) || { ref, packages: new Set(), parts: new Set(), rows: [], sheets: new Set() };
      if (pkg) cur.packages.add(pkg);
      if (part) cur.parts.add(part);
      cur.rows.push(r._row);
      cur.sheets.add(r._sheet);
      components.set(ref, cur);
    }
    if (ref && r.pin) {
      const pin = normPin(r.pin);
      const key = `${ref}.${pin}`;
      const cur = pins.get(key);
      if (!cur) pins.set(key, { ref, pin, nets: new Set(net ? [net] : []), rows: [r] });
      else { if (net) cur.nets.add(net); cur.rows.push(r); }
    }
    if (net) {
      const cur = nets.get(net) || { net, voltages: new Set(), powers: new Set(), directions: new Set(), rows: [], sheets: new Set() };
      if (r.voltage) cur.voltages.add(String(r.voltage).trim());
      if (r.power) cur.powers.add(String(r.power).trim());
      if (r.direction) cur.directions.add(String(r.direction).trim());
      cur.rows.push(r._row);
      cur.sheets.add(r._sheet);
      nets.set(net, cur);
    }
  }
  return {
    name: parsed?.name || "",
    kind: parsed?.kind || "",
    tables,
    records,
    components,
    pins,
    nets,
    summary: {
      name: parsed?.name || "",
      kind: parsed?.kind || "",
      sheets: (parsed?.sheets || []).length,
      tables: tables.map((t) => ({ sheet: t.sheet, headers: t.header ? Object.keys(t.columns) : [], rows: t.records.length, preview: t.header ? t.records.slice(0, 2) : t.rawRows })),
      records: records.length,
      components: components.size,
      pins: pins.size,
      nets: nets.size,
    },
  };
}

export function collectChecklist(parsed) {
  const tables = extractTables(parsed, CHECK_MAP);
  let records = [];
  for (const t of tables) {
    if (t.header && (t.columns.item != null || t.columns.rule != null || t.columns.id != null)) {
      for (const r of t.records) records.push(r);
    } else {
      // 文本 / 无表头：每行当一条检查项
      for (const row of t.rawRows || []) {
        const cells = Array.isArray(row) ? row.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
        if (!cells.length) continue;
        const text = cells.join(" · ");
        records.push({ _sheet: t.sheet, _row: 0, item: text });
      }
    }
  }
  records = records.map((r, i) => {
    const item = String(r.item || r.rule || r.subject || r.note || "").trim();
    const text = [item, r.expected, r.target, r.subject, r.note].filter(Boolean).join(" ");
    const stage = normalizeStage(r.stage) || guessStage([r.category, item].join(" ")) || "";
    return {
      id: String(r.id || `C${String(i + 1).padStart(2, "0")}`),
      category: String(r.category || "").trim(),
      item,
      rule: String(r.rule || "").trim(),
      expected: String(r.expected || "").trim(),
      severity: normalizeSeverity(r.severity),
      target: String(r.target || "").trim(),
      subject: String(r.subject || "").trim(),
      note: String(r.note || "").trim(),
      stage,
      text,
      _sheet: r._sheet,
      _row: r._row,
    };
  }).filter((r) => r.item || r.rule || r.subject || r.target);
  return {
    name: parsed?.name || "",
    kind: parsed?.kind || "",
    tables,
    records,
    summary: {
      name: parsed?.name || "",
      kind: parsed?.kind || "",
      sheets: (parsed?.sheets || []).length,
      items: records.length,
      preview: records.slice(0, 3).map((r) => ({ id: r.id, item: r.item, rule: r.rule, severity: r.severity, stage: r.stage })),
    },
  };
}

function indexSch(doc) {
  const parts = new Map();
  const nets = new Map();
  const pages = [];
  let pinTotal = 0;
  for (const page of doc?.schematic?.pages || []) {
    pages.push(page.id);
    for (const p of page.parts || []) {
      const des = normRef(p.des);
      if (!des) continue;
      const cur = parts.get(des) || { ref: des, pkg: String(p.pkg || ""), page: page.id, pins: new Map(), nets: new Set(), pinCount: 0 };
      if (!cur.pkg && p.pkg) cur.pkg = String(p.pkg);
      for (const pin of p.pins || []) {
        const idx = normPin(pin[3]);
        const net = normNet(pin[2]);
        cur.pins.set(idx, { idx, net, name: String(pin[4] || ""), x: pin[0], y: pin[1] });
        if (net && !isSyntheticNet(net)) cur.nets.add(net);
        if (net) {
          const n = nets.get(net) || { net, pins: [], pages: new Set() };
          n.pins.push({ ref: des, pin: idx });
          n.pages.add(page.id);
          nets.set(net, n);
        }
        pinTotal += 1;
      }
      cur.pinCount += (p.pins || []).length;
      parts.set(des, cur);
    }
    for (const w of page.wires || []) {
      const key = normNet(w[4]);
      if (!key) continue;
      const n = nets.get(key) || { net: key, pins: [], pages: new Set() };
      n.pages.add(page.id);
      nets.set(key, n);
    }
  }
  return { parts, nets, pages, pinTotal };
}

function indexBrd(doc) {
  const b = doc?.board || {};
  const names = Array.isArray(b.netNames) ? b.netNames : [];
  const parts = new Map();
  const netPads = new Map();
  for (const p of b.parts || []) {
    const ref = normRef(p.ref);
    const info = { ref, x: Number(p.x) || 0, y: Number(p.y) || 0, side: p.side ? 1 : 0, pads: [], nets: new Set() };
    for (const pad of p.pads || []) {
      const net = names[pad[5]] || "";
      const box = { x1: pad[0], y1: pad[1], x2: pad[2], y2: pad[3], net, cx: (pad[0] + pad[2]) / 2, cy: (pad[1] + pad[3]) / 2 };
      info.pads.push(box);
      if (net && !isSyntheticNet(net)) {
        info.nets.add(net);
        if (!netPads.has(net)) netPads.set(net, []);
        netPads.get(net).push({ ref, cx: box.cx, cy: box.cy });
      }
    }
    parts.set(ref, info);
  }
  const namedNets = new Set();
  const copperCount = new Map();
  const padCount = new Map();
  const viaCount = new Map();
  const pourCount = new Map();
  for (let i = 0; i < names.length; i++) if (i > 0 && names[i]) namedNets.add(names[i]);
  const copper = Array.isArray(b.copper) ? b.copper : [];
  for (let i = 0; i + 6 < copper.length; i += 7) {
    const n = names[copper[i + 6]] || "";
    if (n) copperCount.set(n, (copperCount.get(n) || 0) + 1);
  }
  const vias = Array.isArray(b.vias) ? b.vias : [];
  for (let i = 0; i + 3 < vias.length; i += 4) {
    const n = names[vias[i + 3]] || "";
    if (n) viaCount.set(n, (viaCount.get(n) || 0) + 1);
  }
  for (const p of b.pours || []) {
    const n = names[p.n] || "";
    if (n) pourCount.set(n, (pourCount.get(n) || 0) + 1);
  }
  for (const [n, list] of netPads) padCount.set(n, list.length);
  const outline = Array.isArray(b.outline) ? b.outline : [];
  let outlineBBox = null;
  if (outline.length >= 6) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i + 1 < outline.length; i += 2) {
      minX = Math.min(minX, outline[i]); maxX = Math.max(maxX, outline[i]);
      minY = Math.min(minY, outline[i + 1]); maxY = Math.max(maxY, outline[i + 1]);
    }
    if (Number.isFinite(minX)) outlineBBox = [minX, minY, maxX, maxY];
  }
  return { parts, nets: namedNets, netPads, copperCount, padCount, viaCount, pourCount, outline, outlineBBox };
}

function addFinding(ctx, { stage, severity = "warn", code, title, detail = "", ref = "", net = "", sheet = "", row = "" }) {
  const key = `${stage}|${severity}|${code}|${ref}|${net}|${title}`;
  if (ctx.dedupe.has(key)) return;
  ctx.dedupe.add(key);
  const finding = {
    id: `F${ctx.findings.length + 1}`,
    stage, severity, code,
    title: String(title || "").slice(0, 240),
    detail: String(detail || "").slice(0, 800),
    ref: String(ref || ""), net: String(net || ""),
    sheet: String(sheet || ""), row: row || "",
  };
  ctx.findings.push(finding);
}

function extractRefTokens(text) {
  const out = [];
  const re = /\b([A-Za-z]{1,4})[-\s]?(\d{1,4})\b/g;
  let m;
  while ((m = re.exec(String(text || "")))) {
    const ref = `${m[1].toUpperCase()}${m[2]}`;
    if (!/^(?:V\d|GND|VCC|VDD|VSS)$/i.test(ref)) out.push(ref);
  }
  return [...new Set(out)];
}

function splitTokens(v) {
  return String(v || "").split(/[\s,，;；、|]+/).map((x) => x.trim()).filter(Boolean);
}

function parsePinPairs(text) {
  const out = [];
  const re = /\b([A-Za-z]{1,4}\d{1,4})\.([A-Za-z0-9_]+)\s*(?:=|:|：|->|→)\s*([A-Za-z0-9_+/#$.-]+)/g;
  let m;
  while ((m = re.exec(String(text || "")))) out.push({ ref: normRef(m[1]), pin: normPin(m[2]), net: normNet(m[3]) });
  return out;
}

function expectedRefsFromLld(lld) {
  const out = new Set();
  for (const ref of lld.components.keys()) {
    if (/^[A-Za-z]{1,4}\d{1,4}$/.test(ref)) out.add(ref);
  }
  return out;
}

function lldPowerNets(lld) {
  const out = new Set();
  for (const [name, info] of lld.nets) {
    if (info.voltages.size || info.powers.size || /^(?:VCC|VDD|VSS|GND|AGND|DGND|VBAT|VREF|VTT|3V3|5V|1V8|2V5|\+?\d+V\d*)/i.test(name)) out.add(name);
  }
  return out;
}

function decouplingIssues(ctx) {
  const { lld, sch, brd } = ctx;
  const issues = [];
  if (!lld) return issues;
  const powerNets = lldPowerNets(lld);
  if (!powerNets.size) return issues;
  const powerPins = [];
  for (const pin of lld.pins.values()) {
    if (!pin.ref || /^C\d/.test(pin.ref)) continue;
    for (const net of pin.nets) if (powerNets.has(net)) powerPins.push({ ref: pin.ref, pin: pin.pin, net });
  }
  // 也把 LLD 里明确标为电源网络的组成器件的引脚算入
  const seen = new Set();
  for (const p of powerPins) {
    const k = `${p.ref}.${p.pin}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (sch) {
      const hasCap = [...sch.parts.values()].some((part) => /^C\d/i.test(part.ref) && part.nets.has(p.net));
      if (!hasCap) issues.push({ stage: "SCH", severity: "warn", code: "SCH-DECOUPLING", ref: p.ref, net: p.net, title: `电源引脚 ${p.ref}.${p.pin}（${p.net}）未见去耦电容`, detail: `LLD 将 ${p.net} 标为电源网络；SCH 中没有连接到该网络的电容器件。` });
      const sp = sch.parts.get(p.ref);
      const pin = sp?.pins.get(normPin(p.pin));
      if (sp && pin && pin.net && pin.net !== p.net) issues.push({ stage: "SCH", severity: "error", code: "SCH-POWER-PIN-NET", ref: p.ref, net: p.net, title: `${p.ref}.${p.pin} 电源网络与 LLD 不一致`, detail: `LLD=${p.net}，SCH=${pin.net}。` });
    }
    if (brd && brd.parts.has(p.ref)) {
      const ic = brd.parts.get(p.ref);
      const padOn = ic.pads.find((pad) => pad.net === p.net);
      const caps = [...brd.parts.values()].filter((part) => /^C\d/i.test(part.ref) && part.pads.some((pad) => pad.net === p.net));
      if (!caps.length) {
        if (sch) issues.push({ stage: "BRD", severity: "warn", code: "BRD-DECOUPLING", ref: p.ref, net: p.net, title: `${p.ref} 电源网络 ${p.net} 在 BRD 上没有去耦电容`, detail: `版图器件中未找到连接到 ${p.net} 的电容。` });
      } else if (padOn) {
        let best = Infinity, bestCap = "";
        for (const cap of caps) for (const pad of cap.pads) if (pad.net === p.net) {
          const d = Math.hypot(pad.cx - padOn.cx, pad.cy - padOn.cy);
          if (d < best) { best = d; bestCap = cap.ref; }
        }
        const threshold = Number(ctx.options?.decouplingDistance) || 4000;
        if (Number.isFinite(best) && best > threshold) {
          issues.push({ stage: "BRD", severity: "warn", code: "BRD-DECOUPLING-DIST", ref: p.ref, net: p.net, title: `${p.ref} 到最近去耦电容 ${bestCap} 距离 ${Math.round(best / 10) / 100}"`, detail: `阈值 ${(threshold / 10).toFixed(0)} mil（0.1mil/单位），实测中心距 ${best.toFixed(0)} 单位。` });
        }
      }
    }
  }
  return issues;
}

function checkLld(lld, ctx) {
  if (!ctx.rawLld) {
    addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-MISSING", title: "未导入 LLD", detail: "请先导入多 Sheet XLSX LLD，再进行 LLD 内部检查。" });
    return;
  }
  const tables = lld.tables;
  if (!tables.some((t) => t.header)) {
    addFinding(ctx, { stage: "LLD", severity: "error", code: "LLD-HEADER", title: "LLD 没有识别到表头", detail: `工作簿 ${lld.name} 的 Sheet 未能匹配到常见列名（位号/引脚/网络/封装/电压等），请检查模板或补列。` });
    return;
  }
  for (const t of tables) {
    if (!t.header) {
      addFinding(ctx, { stage: "LLD", severity: "info", code: "LLD-SHEET-SKIPPED", title: `Sheet「${t.sheet}」未识别表头`, detail: "该 Sheet 未参与结构化检查；需要检查请加上表头行（如 位号/引脚/网络/封装/电压）。", sheet: t.sheet });
      continue;
    }
    const cols = t.columns;
    for (const r of t.records) {
      const ref = normRef(r.ref), net = normNet(r.net), pin = normPin(r.pin);
      if (cols.ref != null && !ref && (r.net || r.pin || r.package || r.voltage)) addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-ROW-NO-REF", title: `LLD ${t.sheet} 第 ${r._row} 行缺少位号`, detail: `行内容：${JSON.stringify(r)}`, sheet: t.sheet, row: r._row, net });
      if (cols.pin != null && pin && !ref) addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-PIN-NO-REF", title: `LLD ${t.sheet} 第 ${r._row} 行有引脚号 ${pin} 但缺少位号`, detail: "", sheet: t.sheet, row: r._row, net });
      if (cols.net != null && !net && (ref || pin) && (r.function || r.pin)) addFinding(ctx, { stage: "LLD", severity: "info", code: "LLD-ROW-NO-NET", title: `LLD ${t.sheet} 第 ${r._row} 行未填网络`, detail: `位号=${ref || "—"} 引脚=${pin || "—"}`, sheet: t.sheet, row: r._row, ref });
      if (r.voltage && parseVoltage(r.voltage) == null) addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-VOLTAGE", title: `LLD ${t.sheet} 第 ${r._row} 行电压值无法解析：${r.voltage}`, detail: `网络=${net || "—"}`, sheet: t.sheet, row: r._row, net });
    }
  }
  // 位号冲突
  for (const [ref, c] of lld.components) {
    if (c.packages.size > 1) addFinding(ctx, { stage: "LLD", severity: "error", code: "LLD-REF-PACKAGE", title: `LLD 位号 ${ref} 存在多个封装`, detail: [...c.packages].join(" / "), ref, sheet: [...c.sheets][0] });
    if (c.parts.size > 1) addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-REF-PART", title: `LLD 位号 ${ref} 存在多个型号/参数`, detail: [...c.parts].join(" / "), ref, sheet: [...c.sheets][0] });
  }
  for (const [key, p] of lld.pins) {
    if (p.nets.size > 1) addFinding(ctx, { stage: "LLD", severity: "error", code: "LLD-PIN-CONFLICT", title: `LLD 引脚 ${key} 指向多个网络`, detail: [...p.nets].join(" / "), ref: p.ref, net: [...p.nets][0] });
  }
  for (const [net, n] of lld.nets) {
    if (n.voltages.size > 1) {
      const vals = [...n.voltages].map(parseVoltage).filter((v) => v != null);
      const uniq = [...new Set(vals)];
      if (uniq.length > 1) addFinding(ctx, { stage: "LLD", severity: "error", code: "LLD-NET-VOLTAGE", title: `LLD 网络 ${net} 存在冲突电压`, detail: [...n.voltages].join(" / "), net });
    }
    if (n.powers.size > 1) addFinding(ctx, { stage: "LLD", severity: "warn", code: "LLD-NET-POWER", title: `LLD 网络 ${net} 存在多个电源域`, detail: [...n.powers].join(" / "), net });
  }
}

function checkSch(lld, sch, ctx) {
  if (!sch) {
    addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-MISSING", title: "未提供原理图", detail: "导入 .DSN / .SCH.DCN 后才能做 LLD → SCH 交叉检查。" });
    return;
  }
  if (!lld) return;
  const lldRefs = expectedRefsFromLld(lld);
  const missing = [...lldRefs].filter((r) => !sch.parts.has(r));
  const extra = [...sch.parts.keys()].filter((r) => lldRefs.size && !lldRefs.has(r));
  for (const ref of missing.slice(0, 60)) addFinding(ctx, { stage: "SCH", severity: "error", code: "SCH-REF-MISSING", title: `LLD 器件 ${ref} 在原理图中缺失`, detail: `LLD 有该位号，但 SCH 未找到。`, ref });
  if (missing.length > 60) addFinding(ctx, { stage: "SCH", severity: "error", code: "SCH-REF-MISSING-SUMMARY", title: `另有 ${missing.length - 60} 个 LLD 器件在原理图中缺失`, detail: missing.slice(60, 120).join(", ") });
  for (const ref of extra.slice(0, 30)) addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-REF-EXTRA", title: `原理图器件 ${ref} 不在 LLD 器件清单中`, detail: `SCH 封装=${sch.parts.get(ref)?.pkg || "—"}`, ref });
  if (extra.length > 30) addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-REF-EXTRA-SUMMARY", title: `另有 ${extra.length - 30} 个原理图器件不在 LLD 中`, detail: extra.slice(30, 80).join(", ") });
  // 封装冲突
  for (const [ref, c] of lld.components) {
    const sp = sch.parts.get(ref);
    if (!sp || !c.packages.size || !sp.pkg) continue;
    const pkg = [...c.packages][0];
    if (normPkg(pkg) !== normPkg(sp.pkg) && !normPkg(sp.pkg).includes(normPkg(pkg)) && !normPkg(pkg).includes(normPkg(sp.pkg))) {
      addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-PKG-MISMATCH", title: `${ref} 封装与 LLD 不一致`, detail: `LLD=${pkg}，SCH=${sp.pkg}`, ref });
    }
  }
  // 引脚网络
  let pinChecked = 0;
  for (const [key, p] of lld.pins) {
    const sp = sch.parts.get(p.ref);
    if (!sp) continue;
    const pin = sp.pins.get(p.pin);
    if (!pin) {
      addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-PIN-MISSING", title: `原理图器件 ${p.ref} 未找到引脚 ${p.pin}`, detail: `LLD 期望引脚 ${key} 连接 ${[...p.nets].join("/") || "—"}`, ref: p.ref, net: [...p.nets][0] || "" });
      continue;
    }
    if (!p.nets.size) continue;
    pinChecked += 1;
    const expected = [...p.nets];
    if (pin.net && !expected.includes(pin.net)) {
      addFinding(ctx, { stage: "SCH", severity: "error", code: "SCH-PIN-NET", title: `原理图 ${p.ref}.${p.pin} 网络与 LLD 不一致`, detail: `LLD=${expected.join("/")}，SCH=${pin.net}`, ref: p.ref, net: expected[0] });
    } else if (!pin.net && expected.some((x) => !isSyntheticNet(x))) {
      addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-PIN-NC", title: `原理图 ${p.ref}.${p.pin} 未连接，但 LLD 指定 ${expected.join("/")}`, detail: "", ref: p.ref, net: expected[0] });
    }
  }
  // 网络存在性
  const lldNamedNets = [...lld.nets.keys()].filter((n) => !isSyntheticNet(n));
  const missingNets = lldNamedNets.filter((n) => !sch.nets.has(n));
  for (const net of missingNets.slice(0, 40)) addFinding(ctx, { stage: "SCH", severity: /pwrNet/i.test(net) ? "warn" : "warn", code: "SCH-NET-MISSING", title: `LLD 网络 ${net} 在原理图中未找到`, detail: `已核对 ${pinChecked} 条引脚网络。`, net });
  if (missingNets.length > 40) addFinding(ctx, { stage: "SCH", severity: "warn", code: "SCH-NET-MISSING-SUMMARY", title: `另有 ${missingNets.length - 40} 个 LLD 网络未在原理图出现`, detail: missingNets.slice(40, 90).join(", ") });
}

function checkBrd(lld, sch, brd, ctx) {
  if (!brd) {
    addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-MISSING", title: "未提供版图", detail: "导入 .brd 后才能做 LLD + SCH + CheckList → BRD 检查。" });
    return;
  }
  const expectedParts = sch && sch.parts.size ? sch.parts : null;
  if (expectedParts) {
    const missing = [...expectedParts.keys()].filter((r) => !brd.parts.has(r));
    const extra = [...brd.parts.keys()].filter((r) => !expectedParts.has(r));
    for (const ref of missing.slice(0, 40)) addFinding(ctx, { stage: "BRD", severity: "error", code: "BRD-PART-MISSING", title: `原理图器件 ${ref} 在版图中缺失`, detail: `SCH 封装=${expectedParts.get(ref)?.pkg || "—"}`, ref });
    if (missing.length > 40) addFinding(ctx, { stage: "BRD", severity: "error", code: "BRD-PART-MISSING-SUMMARY", title: `另有 ${missing.length - 40} 个原理图器件在版图中缺失`, detail: missing.slice(40, 100).join(", ") });
    for (const ref of extra.slice(0, 30)) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-PART-EXTRA", title: `版图器件 ${ref} 不在原理图中`, detail: `BRD 位置 (${brd.parts.get(ref)?.x}, ${brd.parts.get(ref)?.y})`, ref });
    if (extra.length > 30) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-PART-EXTRA-SUMMARY", title: `另有 ${extra.length - 30} 个版图器件不在原理图中`, detail: extra.slice(30, 80).join(", ") });
  }
  // 公共器件的网络成员
  for (const [ref, sp] of brd.parts) {
    const schPart = expectedParts?.get(ref);
    if (!schPart) continue;
    const missing = [...schPart.nets].filter((n) => !isSyntheticNet(n) && !sp.nets.has(n));
    for (const net of missing.slice(0, 3)) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-PART-NET-MISSING", title: `版图器件 ${ref} 缺少原理图网络 ${net}`, detail: `SCH 有该网络，但 BRD 焊盘网络里没有。`, ref, net });
  }
  // 网络存在性 / 电源网络
  const expectedNets = new Set();
  if (lld) for (const n of lld.nets.keys()) if (!isSyntheticNet(n)) expectedNets.add(n);
  if (sch) for (const n of sch.nets.keys()) if (!isSyntheticNet(n)) expectedNets.add(n);
  const missingNets = [...expectedNets].filter((n) => !brd.nets.has(n));
  const missingPower = missingNets.filter((n) => lld && lldPowerNets(lld).has(n));
  for (const net of missingPower.slice(0, 20)) addFinding(ctx, { stage: "BRD", severity: "error", code: "BRD-POWER-NET-MISSING", title: `电源网络 ${net} 未出现在版图中`, detail: "LLD 标记为电源网络，但 BRD 网络表没有该网络。", net });
  const others = missingNets.filter((n) => !missingPower.includes(n));
  if (others.length) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-NET-MISSING", title: `版图缺少 ${others.length} 个原理图/LLD 网络`, detail: others.slice(0, 30).join(", ") + (others.length > 30 ? ` … 等 ${others.length} 个` : "") });
  // 有网络但无铜/焊盘
  const noCopper = [];
  for (const net of brd.nets) {
    const c = (brd.copperCount.get(net) || 0) + (brd.viaCount.get(net) || 0) + (brd.pourCount.get(net) || 0) + (brd.padCount.get(net) || 0);
    if (c === 0) noCopper.push(net);
  }
  if (noCopper.length) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-NET-NO-COPPER", title: `版图有 ${noCopper.length} 个网络没有任何焊盘/走线/过孔/铺铜`, detail: noCopper.slice(0, 30).join(", ") });
  // 板框与器件越界
  if (!brd.outlineBBox) {
    addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-OUTLINE-MISSING", title: "版图未解析到板框", detail: "未找到 KEEPIN 板框或边界链不完整。" });
  } else {
    const [x1, y1, x2, y2] = brd.outlineBBox;
    const out = [...brd.parts.values()].filter((p) => p.x < x1 || p.x > x2 || p.y < y1 || p.y > y2);
    for (const p of out.slice(0, 20)) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-PART-OUTSIDE", title: `版图器件 ${p.ref} 坐标超出板框`, detail: `位置 (${p.x}, ${p.y})，板框 [${x1}, ${y1}, ${x2}, ${y2}]`, ref: p.ref });
    if (out.length > 20) addFinding(ctx, { stage: "BRD", severity: "warn", code: "BRD-PART-OUTSIDE-SUMMARY", title: `另有 ${out.length - 20} 个器件超出板框`, detail: out.slice(20, 60).map((p) => p.ref).join(", ") });
  }
  // 无焊盘器件
  const noPads = [...brd.parts.values()].filter((p) => !p.pads.length).map((p) => p.ref);
  if (noPads.length) addFinding(ctx, { stage: "BRD", severity: "info", code: "BRD-PART-NO-PADS", title: `${noPads.length} 个版图器件没有解析到焊盘`, detail: noPads.slice(0, 30).join(", ") });
}

function evaluateChecklistItem(item, ctx, stage = "") {
  const { lld, sch, brd } = ctx;
  const rule = normToken(item.rule);
  const text = `${item.item} ${item.expected} ${item.target} ${item.subject} ${item.note}`;
  const targetTokens = splitTokens(`${item.target} ${item.subject}`).filter(Boolean);
  const targetRefs = targetTokens.filter((t) => /^[A-Za-z]{1,4}\d{1,4}$/.test(t)).map(normRef);
  const targetNets = targetTokens.filter((t) => !/^[A-Za-z]{1,4}\d{1,4}$/.test(t));
  const allRefs = [...new Set([...targetRefs, ...extractRefTokens(text)])];
  const pairs = parsePinPairs(`${item.expected} ${item.target} ${item.item}`);
  const backtick = [...String(text).matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
  const nets = [...new Set([...targetNets, ...backtick.filter((x) => !/^[A-Za-z]{1,4}\d{1,4}$/.test(x) && !/\s/.test(x))])];

  const hasSch = Boolean(sch && sch.parts.size);
  const refExists = (ref) => (hasSch && sch.parts.has(ref)) || Boolean(lld?.components.has(ref)) || Boolean(brd?.parts.has(ref));
  const netExists = (net) => Boolean(lld?.nets.has(net)) || Boolean(sch?.nets.has(net)) || Boolean(brd?.nets.has(net));

  let kind = detectRuleKind(item);
  const needsSch = kind === "pin_net" || kind === "package" || kind === "decoupling" || kind === "testpoint" || kind === "pullup";
  if (stage === "LLD" && (needsSch || kind === "board_outline")) {
    return { status: "manual", detail: "该规则需要后续 SCH/BRD 数据，请在对应阶段执行" };
  }
  if (stage === "SCH" && kind === "board_outline") {
    return { status: "manual", detail: "板框规则需要 BRD 数据，请在 BRD 阶段执行" };
  }
  if (kind === "ref_exist") {
    if (!allRefs.length) return { status: "manual", detail: "规则为器件存在性检查，但没有解析到位号" };
    const missing = allRefs.filter((r) => !refExists(r));
    return missing.length
      ? { status: "fail", detail: `缺少位号：${missing.join(", ")}`, ref: missing[0] }
      : { status: "pass", detail: `已找到位号：${allRefs.join(", ")}` };
  }
  if (kind === "net_exist" || kind === "power_net") {
    if (!nets.length) return { status: "manual", detail: "规则为网络检查，但没有解析到网络名" };
    const missing = nets.filter((n) => !netExists(n));
    return missing.length
      ? { status: "fail", detail: `缺少网络：${missing.join(", ")}`, net: missing[0] }
      : { status: "pass", detail: `已找到网络：${nets.join(", ")}` };
  }
  if (kind === "pin_net") {
    if (!pairs.length) return { status: "manual", detail: "未解析到「位号.引脚=网络」形式的引脚网络对" };
    const bad = [];
    for (const p of pairs) {
      if (!hasSch) { bad.push(`${p.ref}.${p.pin}：无 SCH 可核对`); continue; }
      const sp = sch.parts.get(p.ref);
      if (!sp) { bad.push(`${p.ref} 不在 SCH 中`); continue; }
      const pin = sp.pins.get(p.pin);
      if (!pin) { bad.push(`${p.ref}.${p.pin} 引脚不存在`); continue; }
      if ((pin.net || "") !== p.net) bad.push(`${p.ref}.${p.pin}：期望 ${p.net}，实际 ${pin.net || "NC"}`);
    }
    return bad.length ? { status: "fail", detail: bad.join("；"), ref: pairs[0].ref, net: pairs[0].net } : { status: "pass", detail: `已核对 ${pairs.length} 个引脚网络` };
  }
  if (kind === "package") {
    if (!hasSch || !allRefs.length || !item.expected) return { status: "manual", detail: "封装检查需要位号、期望封装与 SCH" };
    const bad = [];
    for (const ref of allRefs) {
      const sp = sch.parts.get(ref);
      if (!sp) { bad.push(`${ref} 不在 SCH 中`); continue; }
      const pkg = String(sp.pkg || "");
      if (item.expected && normPkg(pkg) !== normPkg(item.expected) && !normPkg(pkg).includes(normPkg(item.expected))) bad.push(`${ref}：期望 ${item.expected}，实际 ${pkg}`);
    }
    return bad.length ? { status: "fail", detail: bad.join("；"), ref: allRefs[0] } : { status: "pass", detail: `${allRefs.join(", ")} 封装符合 ${item.expected}` };
  }
  if (kind === "decoupling") {
    const issues = decouplingIssues(ctx);
    return issues.length
      ? { status: "fail", detail: `发现 ${issues.length} 个去耦问题：${issues.slice(0, 4).map((x) => x.title).join("；")}`, ref: issues[0].ref, net: issues[0].net }
      : { status: "pass", detail: "电源引脚均能找到去耦电容（按 LLD 电源网络 + SCH 电容 / BRD 距离检查）" };
  }
  if (kind === "testpoint") {
    if (!nets.length) return { status: "manual", detail: "测试点检查需要明确目标网络（target/subject 或反引号网络名）" };
    const bad = [];
    for (const net of nets) {
      const hasTp = hasSch && [...sch.parts.values()].some((part) => /^TP\d/i.test(part.ref) && part.nets.has(net));
      if (!hasTp) bad.push(`${net} 没有 TP 测试点器件`);
    }
    return bad.length ? { status: "fail", detail: bad.join("；"), net: nets[0] } : { status: "pass", detail: `测试点已覆盖：${nets.join(", ")}` };
  }
  if (kind === "pullup") {
    if (!nets.length) return { status: "manual", detail: "上拉检查需要明确目标网络" };
    if (!hasSch) return { status: "manual", detail: "没有 SCH，无法核对上拉电阻" };
    const bad = [];
    for (const net of nets) {
      const hasR = [...sch.parts.values()].some((part) => /^R\d/i.test(part.ref) && part.pins.size >= 2 && [...part.pins.values()].some((p) => p.net === net) && [...part.pins.values()].some((p) => p.net && p.net !== net));
      if (!hasR) bad.push(`${net} 未找到跨接上拉电阻`);
    }
    return bad.length ? { status: "fail", detail: bad.join("；"), net: nets[0] } : { status: "pass", detail: `已找到上拉：${nets.join(", ")}` };
  }
  if (kind === "board_outline") {
    if (!brd) return { status: "manual", detail: "没有 BRD，无法核对板框" };
    return brd.outlineBBox ? { status: "pass", detail: `板框已解析：[${brd.outlineBBox.join(", ")}]` } : { status: "fail", detail: "BRD 未解析到板框", ref: "", net: "" };
  }
  return { status: "manual", detail: "未匹配自动规则，需人工确认" };
}

function runChecklistStage(stage, ctx, results) {
  const items = ctx.checklistItems.filter((x) => x.stage === stage);
  for (const entry of items) {
    const item = entry.item;
    const res = evaluateChecklistItem(item, ctx, stage);
    results.push({
      id: item.id, item: item.item, category: item.category, severity: item.severity,
      stage, rule: item.rule, expected: item.expected, target: item.target,
      status: res.status, detail: res.detail,
    });
    if (res.status === "fail") {
      addFinding(ctx, {
        stage,
        severity: item.severity,
        code: "CHECK-FAIL",
        title: `CheckList ${item.id}（${stage}）：${item.item || item.rule || "检查项未通过"}`,
        detail: res.detail,
        ref: res.ref || "", net: res.net || "",
      });
    }
  }
}

export function buildReview({ lld: parsedLld, checklist: parsedChecklist, schDoc, brdDoc, orcadRef = null, allegroRef = null, options = {} }) {
  const ctx = { findings: [], dedupe: new Set(), rawLld: parsedLld, options };
  const lld = parsedLld ? collectLld(parsedLld) : null;
  const checklist = parsedChecklist ? collectChecklist(parsedChecklist) : null;
  const sch = schDoc ? indexSch(schDoc) : null;
  const brd = brdDoc ? indexBrd(brdDoc) : null;
  ctx.lld = lld; ctx.sch = sch; ctx.brd = brd;
  ctx.checklistItems = checklist ? checklist.records.map((item, index) => ({ item, index, stage: resolveChecklistStage(item) })) : [];
  const stageCtx = (stage) => ({
    ...ctx,
    lld,
    sch: stage === "LLD" ? null : sch,
    brd: stage === "LLD" || stage === "SCH" ? null : brd,
    checklistItems: ctx.checklistItems,
  });

  const checklistResults = [];
  // ── 阶段 1：LLD（+ CheckList LLD 项）──────────────────────────────
  checkLld(lld, ctx);
  if (!checklist) addFinding(ctx, { stage: "LLD", severity: "warn", code: "CHECK-MISSING", title: "未导入 CheckList", detail: "LLD → SCH → BRD 各阶段都需要 CheckList 规则伴随检查；导入后重新运行。" });
  runChecklistStage("LLD", stageCtx("LLD"), checklistResults);

  // ── 阶段 2：SCH（LLD + CheckList SCH 项）─────────────────────────
  checkSch(lld, sch, ctx);
  if (sch && lld) for (const issue of decouplingIssues(stageCtx("SCH"))) addFinding(ctx, issue);
  runChecklistStage("SCH", stageCtx("SCH"), checklistResults);

  // ── 阶段 3：BRD（LLD + SCH + CheckList BRD 项）────────────────────
  checkBrd(lld, sch, brd, ctx);
  if (brd && lld) for (const issue of decouplingIssues(stageCtx("BRD"))) addFinding(ctx, issue);
  runChecklistStage("BRD", stageCtx("BRD"), checklistResults);

  // ── 对标 OrCAD / Allegro 厂商导出参考 ─────────────────────────────
  if (orcadRef || allegroRef) {
    for (const f of checkOracleReferences({ orcadRef, allegroRef, schDoc, brdDoc })) addFinding(ctx, f);
  }

  const order = { error: 0, warn: 1, info: 2 };
  const stageOrder = { LLD: 0, SCH: 1, BRD: 2 };
  ctx.findings.sort((a, b) => (stageOrder[a.stage] ?? 9) - (stageOrder[b.stage] ?? 9) || (order[a.severity] ?? 9) - (order[b.severity] ?? 9) || a.id.localeCompare(b.id));
  const checklistStageOrder = { LLD: 0, SCH: 1, BRD: 2 };
  checklistResults.sort((a, b) => (checklistStageOrder[a.stage] ?? 9) - (checklistStageOrder[b.stage] ?? 9));
  const counts = { error: 0, warn: 0, info: 0 };
  for (const f of ctx.findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const checklistCounts = { pass: 0, fail: 0, manual: 0 };
  for (const r of checklistResults) checklistCounts[r.status] = (checklistCounts[r.status] || 0) + 1;
  const stages = {
    LLD: { errors: 0, warnings: 0, infos: 0, findings: 0, checklist: { pass: 0, fail: 0, manual: 0 } },
    SCH: { errors: 0, warnings: 0, infos: 0, findings: 0, checklist: { pass: 0, fail: 0, manual: 0 } },
    BRD: { errors: 0, warnings: 0, infos: 0, findings: 0, checklist: { pass: 0, fail: 0, manual: 0 } },
  };
  for (const f of ctx.findings) {
    const st = stages[f.stage] || stages.SCH;
    st.findings += 1;
    if (f.severity === "error") st.errors += 1;
    else if (f.severity === "warn") st.warnings += 1;
    else st.infos += 1;
  }
  for (const r of checklistResults) {
    const st = stages[r.stage] || stages.SCH;
    st.checklist[r.status] = (st.checklist[r.status] || 0) + 1;
  }
  return {
    generatedAt: Date.now(),
    sources: {
      lld: lld ? lld.summary : null,
      checklist: checklist ? checklist.summary : null,
      sch: schDoc ? { name: schDoc.file?.name || "", pages: sch.pages.length, parts: sch.parts.size, pins: sch.pinTotal, nets: sch.nets.size, stats: schDoc.stats } : null,
      brd: brdDoc ? { name: brdDoc.file?.name || "", parts: brd.parts.size, nets: brd.nets.size, stats: brdDoc.stats } : null,
      orcadRef: orcadRef ? { name: orcadRef.name || "", format: orcadRef.format || "", mode: orcadRef.mode || "", stats: orcadRef.stats || {} } : null,
      allegroRef: allegroRef ? { name: allegroRef.name || "", format: allegroRef.format || "", mode: allegroRef.mode || "", stats: allegroRef.stats || {} } : null,
    },
    summary: {
      errors: counts.error, warnings: counts.warn, infos: counts.info,
      findings: ctx.findings.length,
      checklist: checklistCounts,
      stages,
    },
    findings: ctx.findings,
    checklist: checklistResults,
    lld: lld ? { summary: lld.summary, duplicatePins: [...lld.pins.values()].filter((p) => p.nets.size > 1).length } : null,
  };
}
