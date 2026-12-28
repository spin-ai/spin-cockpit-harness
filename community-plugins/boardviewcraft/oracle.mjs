/**
 * 对标 OrCAD Capture / Allegro PCB Editor 的参考导出：
 *   - 解析 Cadence / Allegro 网表（$PACKAGES / $NETS 文本、表格、JSON）
 *   - 解析 Allegro Placement 报表（X/Y/Side/Rotation/封装，表格或 CSV/XLSX）
 *   - 生成 Cadence 风格网表（从 .DSN 解析结果导出）
 *   - 与我们的 SCH / BRD 解析结果做厂商导出 oracle 比对
 */

import { parseTableFile } from "./xlsx-lite.mjs";

const PIN_RE = /^([A-Za-z]{1,6}\d{1,5})\.([A-Za-z0-9_]+)$/;

function normRef(v) { return String(v || "").trim().toUpperCase(); }
function normPin(v) {
  const s = String(v || "").trim();
  const m = /^0*(\d+)$/.exec(s);
  return m ? m[1] : s;
}
function normNet(v) { return String(v || "").trim(); }
function normPkg(v) { return String(v || "").toLowerCase().replace(/[\s_-]+/g, ""); }
function normSide(v) {
  const s = String(v || "").toLowerCase();
  if (/^(1|b|bot|bottom|back|bottomlayer|底|底层)$/.test(s)) return 1;
  if (/^(0|t|top|front|toplayer|顶|顶层)$/.test(s)) return 0;
  return null;
}
function normHeader(s) { return String(s || "").toLowerCase().replace(/[\s_\-/.()（）【】[\]:：]+/g, ""); }

function detectColumns(rows, aliases) {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const cols = {};
    row.forEach((cell, c) => {
      const t = normHeader(cell);
      if (!t) return;
      for (const [field, list] of Object.entries(aliases)) {
        if (cols[field] == null && list.some((a) => normHeader(a) === t)) cols[field] = c;
      }
    });
    if (Object.keys(cols).length >= 2) return { idx: r, cols };
  }
  return { idx: -1, cols: {} };
}

function emptyModel(kind, name, format, mode) {
  return { kind, name, format, mode, components: [], nets: [], placements: [], pins: [] };
}

function modelFromPins(kind, name, format, rawPins) {
  const compMap = new Map();
  const netMap = new Map();
  for (const p of rawPins) {
    const ref = normRef(p.ref), pin = normPin(p.pin), net = normNet(p.net), pkg = String(p.package || "").trim();
    if (!ref || !pin) continue;
    const c = compMap.get(ref) || { ref, package: pkg, pins: {} };
    if (!c.package && pkg) c.package = pkg;
    c.pins[pin] = net;
    compMap.set(ref, c);
    if (net) {
      if (!netMap.has(net)) netMap.set(net, []);
      netMap.get(net).push({ ref, pin });
    }
  }
  const components = [...compMap.values()].sort((a, b) => a.ref.localeCompare(b.ref));
  const nets = [...netMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, pins]) => ({ name, pins }));
  return {
    kind, name, format, mode: "netlist",
    components, nets,
    pins: rawPins.map((p) => ({ ref: normRef(p.ref), pin: normPin(p.pin), net: normNet(p.net), package: String(p.package || "") })),
    stats: { components: components.length, nets: nets.length, pins: rawPins.length },
  };
}

/** Cadence / Allegro / OrCAD 文本网表：$PACKAGES / $NETS（也兼容简单 NET: 格式） */
export function parseCadenceNetlist(text, kind = "allegro", name = "netlist.txt") {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const packageMap = new Map();
  const netPins = new Map();
  const pinNet = new Map();
  let section = "";
  let curNet = "";
  let sawSection = false;
  const addPin = (net, ref, pin) => {
    const k = `${ref}.${pin}`;
    if (pinNet.has(k)) return;
    pinNet.set(k, net);
    if (!netPins.has(net)) netPins.set(net, []);
    netPins.get(net).push({ ref, pin });
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("$")) {
      sawSection = true;
      const sec = line.toUpperCase();
      if (sec.includes("PACKAGES")) section = "packages";
      else if (sec.includes("NETS")) section = "nets";
      else if (sec.includes("END")) section = "";
      else if (sec.includes("PINS")) section = "pins";
      else section = "other";
      continue;
    }
    if (section === "packages") {
      const cleans = line.replace(/;.*$/, "").trim();
      const toks = cleans.split(/\s+/).filter(Boolean).map((x) => x.replace(/^!+/, ""));
      if (toks.length >= 1) {
        const ref = normRef(toks[0]);
        if (PIN_RE.test(ref)) continue;
        packageMap.set(ref, toks[1] || "");
      }
      continue;
    }
    if (section === "nets") {
      const toks = line.split(/\s+/).filter(Boolean);
      const pinToks = toks.filter((t) => PIN_RE.test(t));
      if (!pinToks.length) {
        curNet = normNet(toks[0] || "");
        if (!netPins.has(curNet)) netPins.set(curNet, []);
        continue;
      }
      const netName = curNet || normNet(toks.find((t) => !PIN_RE.test(t)) || "NET");
      for (const tok of pinToks) {
        const m = PIN_RE.exec(tok);
        addPin(netName, normRef(m[1]), normPin(m[2]));
      }
      continue;
    }
    if (section === "pins") {
      const toks = line.split(/\s+/).filter(Boolean);
      const pinTok = toks.find((t) => PIN_RE.test(t));
      if (pinTok && toks.length >= 2) {
        const m = PIN_RE.exec(pinTok);
        const ref = normRef(m[1]), pin = normPin(m[2]);
        const net = normNet(toks.find((t) => t !== pinTok));
        if (net) addPin(net, ref, pin);
      }
      continue;
    }
    if (!sawSection) {
      // 兼容 "NET: U1.1 U1.2" / "NET U1.1 U1.2" 行式网表
      const m = /^(?:NET\s*[:：]\s*)?([A-Za-z0-9_+/#$.-]+)\s*[:：]?\s+(.+)$/i.exec(line);
      if (m) {
        const maybePins = m[2].split(/[\s,，;；]+/).filter(Boolean);
        if (maybePins.length && maybePins.every((t) => PIN_RE.test(t))) {
          const net = normNet(m[1]);
          if (!netPins.has(net)) netPins.set(net, []);
          for (const tok of maybePins) {
            const pm = PIN_RE.exec(tok);
            addPin(net, normRef(pm[1]), normPin(pm[2]));
          }
        }
      }
    }
  }
  if (!sawSection && pinNet.size === 0) {
    // 行式：网络名一行，后面缩进的 REF.PIN
    let net = "";
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const toks = line.split(/\s+/).filter(Boolean);
      if (toks.every((t) => PIN_RE.test(t))) {
        if (!net) continue;
        for (const tok of toks) {
          const m = PIN_RE.exec(tok);
          addPin(net, normRef(m[1]), normPin(m[2]));
        }
      } else {
        net = normNet(toks[0]);
        if (!netPins.has(net)) netPins.set(net, []);
      }
    }
  }
  if (!sawSection && pinNet.size === 0) {
    throw new Error("未识别到 Cadence/Allegro 网表（需要 $PACKAGES/$NETS 或 NET: U1.1 U1.2 格式）");
  }
  const rawPins = [...pinNet.entries()].map(([k, net]) => {
    const dot = k.indexOf(".");
    const ref = k.slice(0, dot), pin = k.slice(dot + 1);
    return { ref, pin, net, package: packageMap.get(ref) || "" };
  });
  for (const [ref, pkg] of packageMap) {
    if (!rawPins.some((p) => p.ref === ref)) rawPins.push({ ref, pin: "", net: "", package: pkg });
  }
  const model = modelFromPins(kind, name, "cadence-netlist", rawPins.filter((p) => p.pin));
  // 只有封装、没有引脚的器件也保留
  for (const [ref, pkg] of packageMap) {
    if (!model.components.some((c) => c.ref === ref)) model.components.push({ ref, package: pkg, pins: {} });
  }
  model.components.sort((a, b) => a.ref.localeCompare(b.ref));
  model.stats.components = model.components.length;
  return model;
}

function parseTableNetlist(kind, name, parsed) {
  const aliases = {
    ref: ["refdes", "ref", "designator", "reference", "位号", "器件", "器件位号"],
    pin: ["pin", "pinno", "pinnumber", "引脚", "引脚号", "管脚"],
    net: ["net", "netname", "signal", "网络", "网络名", "信号"],
    package: ["package", "footprint", "pcbfootprint", "封装"],
  };
  const pins = [];
  const placements = [];
  const placementAliases = {
    ref: aliases.ref,
    package: aliases.package,
    x: ["x", "xcoord", "x坐标", "坐标x", "posx", "locationx"],
    y: ["y", "ycoord", "y坐标", "坐标y", "posy", "locationy"],
    side: ["side", "layer", "面", "层", "side/layer", "layer/side"],
    rotation: ["rotation", "rot", "angle", "旋转", "角度"],
  };
  for (const sheet of parsed?.sheets || []) {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const h = detectColumns(rows, aliases);
    if (h.idx >= 0 && h.cols.ref != null && h.cols.net != null) {
      for (let i = h.idx + 1; i < rows.length; i++) {
        const row = rows[i] || [];
        const ref = normRef(row[h.cols.ref]);
        if (!ref) continue;
        const pin = h.cols.pin != null ? normPin(row[h.cols.pin]) : "";
        const net = normNet(row[h.cols.net]);
        const pkg = h.cols.package != null ? String(row[h.cols.package] ?? "").trim() : "";
        if (pin) pins.push({ ref, pin, net, package: pkg });
        else if (net) pins.push({ ref, pin: "1", net, package: pkg });
      }
      continue;
    }
    const ph = detectColumns(rows, placementAliases);
    if (ph.idx >= 0 && ph.cols.ref != null && ph.cols.x != null && ph.cols.y != null) {
      for (let i = ph.idx + 1; i < rows.length; i++) {
        const row = rows[i] || [];
        const ref = normRef(row[ph.cols.ref]);
        if (!ref) continue;
        const x = Number(String(row[ph.cols.x] ?? "").replace(/[^0-9+.-]/g, ""));
        const y = Number(String(row[ph.cols.y] ?? "").replace(/[^0-9+.-]/g, ""));
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const rotd = ph.cols.rotation != null ? Number(String(row[ph.cols.rotation] ?? "").replace(/[^0-9+.-]/g, "")) : NaN;
        placements.push({
          ref,
          x, y,
          side: ph.cols.side != null ? normSide(row[ph.cols.side]) : null,
          rotation: Number.isFinite(rotd) ? rotd : null,
          package: ph.cols.package != null ? String(row[ph.cols.package] ?? "").trim() : "",
        });
      }
    }
  }
  if (pins.length) return modelFromPins(kind, name, "table-netlist", pins);
  if (placements.length) {
    return {
      kind, name, format: "allegro-placement", mode: "placement",
      components: placements.map((p) => ({ ref: p.ref, package: p.package, pins: {} })),
      nets: [], pins: [], placements,
      stats: { components: placements.length, placements: placements.length },
    };
  }
  return null;
}

export function parseReferenceFile(kind, name, input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const filename = String(name || (kind === "orcad" ? "orcad-ref.net" : "allegro-ref.rpt"));
  const ext = (/\.[^.]+$/.exec(filename) || [""])[0].toLowerCase();
  if ([".xlsx", ".xlsm", ".csv", ".tsv"].includes(ext)) {
    const parsed = parseTableFile(filename, buf);
    const tableModel = parseTableNetlist(kind, filename, parsed);
    if (!tableModel) throw new Error("参考表格里未识别到网表列（位号/引脚/网络/封装）或 Placement 列（位号/X/Y/面/旋转）");
    return tableModel;
  }
  const text = buf.toString("utf8");
  if (ext === ".json") {
    const obj = JSON.parse(text);
    if (Array.isArray(obj?.placements)) {
      return {
        kind, name: filename, format: "json-placement", mode: "placement",
        components: obj.placements.map((p) => ({ ref: normRef(p.ref), package: p.package || "", pins: {} })),
        nets: [], pins: [], placements: obj.placements.map((p) => ({
          ref: normRef(p.ref), x: Number(p.x), y: Number(p.y),
          side: p.side == null ? null : normSide(p.side), rotation: p.rotation == null ? null : Number(p.rotation), package: p.package || "",
        })).filter((p) => p.ref && Number.isFinite(p.x) && Number.isFinite(p.y)),
        stats: { components: obj.placements.length, placements: obj.placements.length },
      };
    }
    if (Array.isArray(obj?.pins)) return modelFromPins(kind, filename, "json-netlist", obj.pins);
    if (Array.isArray(obj?.nets)) {
      const pins = [];
      for (const n of obj.nets) for (const p of n.pins || []) {
        if (typeof p === "string" && PIN_RE.test(p)) {
          const m = PIN_RE.exec(p);
          pins.push({ ref: m[1], pin: m[2], net: n.name });
        } else if (p && p.ref && p.pin) pins.push({ ref: p.ref, pin: p.pin, net: n.name, package: p.package || "" });
      }
      return modelFromPins(kind, filename, "json-netlist", pins);
    }
    throw new Error("JSON 参考文件需要 pins[] 或 nets[] 或 placements[]");
  }
  // 文本：先看是否表格（含表头的 CSV/TSV），再按 Cadence 网表
  if ((ext === ".csv" || ext === ".tsv") || (text.split(/\r?\n/)[0] || "").includes("\t")) {
    const parsed = parseTableFile(filename, buf);
    const tableModel = parseTableNetlist(kind, filename, parsed);
    if (tableModel) return tableModel;
  }
  // 文本 Placement 报表：可能是空格/制表符分隔，带表头
  if (/refdes|designator|位号|\bx\b|\by\b/i.test(text.slice(0, 2000)) && !/\$PACKAGES|\$NETS/i.test(text)) {
    const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\t+|\s{2,}/).map((x) => x.trim()));
    const tableModel = parseTableNetlist(kind, filename, { sheets: [{ name: "Placement", rows }] });
    if (tableModel) return tableModel;
  }
  try {
    return parseCadenceNetlist(text, kind, filename);
  } catch (err) {
    throw new Error(String(err?.message || err));
  }
}

export function summarizeReference(model) {
  if (!model) return null;
  return {
    name: model.name || "",
    kind: model.kind || "",
    format: model.format || "",
    mode: model.mode || "",
    stats: model.stats || {},
    sampleComponents: (model.components || []).slice(0, 5).map((c) => ({ ref: c.ref, package: c.package || "" })),
    sampleNets: (model.nets || []).slice(0, 5).map((n) => ({ name: n.name, pins: (n.pins || []).length })),
    samplePlacements: (model.placements || []).slice(0, 5),
  };
}

// ── 从我们解析的文档生成规范模型 / Cadence 网表 ───────────────────────

export function canonicalSchModel(doc) {
  const parts = new Map();
  const nets = new Map();
  const pinRows = [];
  for (const page of doc?.schematic?.pages || []) {
    for (const p of page.parts || []) {
      const ref = normRef(p.des);
      if (!ref) continue;
      const c = parts.get(ref) || { ref, package: String(p.pkg || ""), pins: {} };
      if (!c.package && p.pkg) c.package = String(p.pkg);
      for (const pin of p.pins || []) {
        const idx = normPin(pin[3]);
        const net = normNet(pin[2]);
        c.pins[idx] = net;
        pinRows.push({ ref, pin: idx, net, package: c.package });
        if (net) {
          if (!nets.has(net)) nets.set(net, []);
          nets.get(net).push({ ref, pin: idx });
        }
      }
      parts.set(ref, c);
    }
    for (const w of page.wires || []) {
      const net = normNet(w[4]);
      if (net && !nets.has(net)) nets.set(net, []);
    }
  }
  return {
    kind: "sch", name: doc?.file?.name || "",
    components: [...parts.values()].sort((a, b) => a.ref.localeCompare(b.ref)),
    nets: [...nets.entries()].map(([name, pins]) => ({ name, pins })),
  };
}

export function canonicalBrdModel(doc) {
  const b = doc?.board || {};
  const names = Array.isArray(b.netNames) ? b.netNames : [];
  const parts = new Map();
  const nets = new Map();
  for (const p of b.parts || []) {
    const ref = normRef(p.ref);
    if (!ref) continue;
    const info = { ref, x: Number(p.x) || 0, y: Number(p.y) || 0, side: p.side ? 1 : 0, nets: new Set(), pins: {} };
    for (const pad of p.pads || []) {
      const net = names[pad[5]] || "";
      if (net && !net.startsWith("$N") && !net.startsWith("N$")) {
        info.nets.add(net);
        if (!nets.has(net)) nets.set(net, []);
        nets.get(net).push({ ref });
      }
    }
    parts.set(ref, info);
  }
  return {
    kind: "brd", name: doc?.file?.name || "",
    components: [...parts.values()].map((p) => ({ ref: p.ref, x: p.x, y: p.y, side: p.side, package: "", pins: {}, nets: [...p.nets] })),
    nets: [...nets.entries()].map(([name, members]) => ({ name, pins: members })),
    partMap: parts,
  };
}

export function exportCadenceNetlist(doc) {
  const m = canonicalSchModel(doc);
  const lines = ["$PACKAGES"];
  for (const c of m.components) lines.push(`${c.ref} ${c.package || "UNKNOWN"}`);
  lines.push("$A_PROPERTIES", "$END", "$NETS");
  for (const n of m.nets) {
    const pins = n.pins.filter((p) => !String(p.ref).startsWith("N$"));
    if (!pins.length && !n.name) continue;
    lines.push(n.name);
    const toks = pins.map((p) => `${p.ref}.${p.pin}`);
    for (let i = 0; i < toks.length; i += 8) lines.push("  " + toks.slice(i, i + 8).join(" "));
  }
  lines.push("$END");
  return lines.join("\n") + "\n";
}

// ── Vendor oracle 比对：OrCAD 参考 → SCH，Allegro 参考 → BRD ─────────

function cmpSetList(ctx, stage, code, missing, label, severity, limit = 40) {
  const isNetCode = /NET/.test(code) || /网络/.test(label);
  for (const item of missing.slice(0, limit)) {
    const isObj = item && typeof item === "object";
    const text = isObj ? (item.ref || item.name || "") : String(item);
    const ref = isObj ? (item.ref || "") : (isNetCode ? "" : text);
    const net = isObj ? (item.net || item.name || "") : (isNetCode ? text : "");
    ctx.push({
      stage, severity, code,
      title: `${label} ${text}`,
      detail: `厂商参考（${stage === "SCH" ? "OrCAD" : "Allegro"}）存在，当前解析结果未找到。`,
      ref, net,
    });
  }
  if (missing.length > limit) {
    ctx.push({
      stage, severity, code: code + "-SUMMARY",
      title: `${label}另有 ${missing.length - limit} 项未匹配`,
      detail: "",
      ref: "", net: "",
    });
  }
}

function compareSchOracle(schCanon, ref, findings) {
  const schParts = new Map(schCanon.components.map((c) => [c.ref, c]));
  const schNets = new Map(schCanon.nets.map((n) => [n.name, n]));
  const refParts = new Map((ref.components || []).map((c) => [c.ref, c]));
  const refNets = new Map((ref.nets || []).map((n) => [n.name, n]));
  const missingParts = [...refParts.keys()].filter((r) => !schParts.has(r));
  cmpSetList(findings, "SCH", "SCH-ORCAD-REF-MISSING", missingParts, "OrCAD 参考器件", "error");
  const extraParts = [...schParts.keys()].filter((r) => refParts.size && !refParts.has(r));
  cmpSetList(findings, "SCH", "SCH-ORCAD-REF-EXTRA", extraParts, "OrCAD 参考之外器件", "warn", 30);
  const pkgBad = [];
  for (const [ref, rc] of refParts) {
    const sc = schParts.get(ref);
    if (!sc || !rc.package || !sc.package) continue;
    if (normPkg(rc.package) !== normPkg(sc.package)) pkgBad.push({ ref, detail: `参考=${rc.package}，当前=${sc.package}` });
  }
  for (const b of pkgBad.slice(0, 30)) {
    findings.push({ stage: "SCH", severity: "warn", code: "SCH-ORCAD-PACKAGE", title: `${b.ref} 封装与 OrCAD 参考不一致`, detail: b.detail, ref: b.ref, net: "" });
  }
  // pin-net 精确比对（以参考网表为准）
  const mismatch = [];
  for (const rp of ref.pins || []) {
    const sc = schParts.get(rp.ref);
    if (!sc) continue;
    const pin = sc.pins[normPin(rp.pin)];
    if (pin == null) mismatch.push({ ref: rp.ref, net: rp.net, detail: `${rp.ref}.${rp.pin} 引脚不存在` });
    else if (normNet(pin) !== normNet(rp.net)) mismatch.push({ ref: rp.ref, net: rp.net, detail: `${rp.ref}.${rp.pin}：OrCAD=${rp.net || "NC"}，当前=${pin || "NC"}` });
    if (mismatch.length >= 120) break;
  }
  for (const m of mismatch.slice(0, 60)) {
    findings.push({ stage: "SCH", severity: "error", code: "SCH-ORCAD-PIN-NET", title: `${m.ref} 引脚网络与 OrCAD 参考不一致`, detail: m.detail, ref: m.ref, net: m.net });
  }
  if (mismatch.length > 60) findings.push({ stage: "SCH", severity: "error", code: "SCH-ORCAD-PIN-NET-SUMMARY", title: `另有 ${mismatch.length - 60} 个引脚网络与 OrCAD 参考不一致`, detail: "", ref: "", net: "" });
  const missingNets = [...refNets.keys()].filter((n) => !schNets.has(n));
  cmpSetList(findings, "SCH", "SCH-ORCAD-NET-MISSING", missingNets, "OrCAD 参考网络", "warn");
  const extraNets = [...schNets.keys()].filter((n) => refNets.size && !refNets.has(n));
  cmpSetList(findings, "SCH", "SCH-ORCAD-NET-EXTRA", extraNets, "OrCAD 参考之外网络", "warn", 20);
}

function compareBrdOracle(brdCanon, ref, findings) {
  const brdParts = brdCanon.partMap;
  const brdNets = new Set((brdCanon.nets || []).map((n) => n.name));
  if (ref.mode === "placement" || (ref.placements && ref.placements.length && !ref.pins?.length && !ref.nets?.length)) {
    const refMap = new Map((ref.placements || []).map((p) => [normRef(p.ref), p]));
    const missing = [...refMap.keys()].filter((r) => !brdParts.has(r));
    cmpSetList(findings, "BRD", "BRD-ALLEGRO-PART-MISSING", missing, "Allegro Placement 器件", "error");
    const extra = [...brdParts.keys()].filter((r) => refMap.size && !refMap.has(r));
    cmpSetList(findings, "BRD", "BRD-ALLEGRO-PART-EXTRA", extra, "Allegro Placement 之外器件", "warn", 30);
    // 自动推断坐标单位比例（inch / mil / 0.1mil）
    const pairs = [];
    for (const rp of ref.placements || []) {
      const bp = brdParts.get(normRef(rp.ref));
      if (!bp) continue;
      pairs.push({ rp, bp });
    }
    const factors = new Set();
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < Math.min(pairs.length, i + 6); j++) {
      const a = pairs[i], b = pairs[j];
      for (const k of ["x", "y"]) {
        const db = Math.abs(b.bp[k] - a.bp[k]);
        const dr = Math.abs(b.rp[k] - a.rp[k]);
        if (db > 100 && dr > 0) {
          const raw = db / dr;
          const snap = [0.0001, 0.001, 0.01, 0.1, 1, 10, 100, 1000, 10000].reduce((best, v) => Math.abs(Math.log(v / raw)) < Math.abs(Math.log(best / raw)) ? v : best, 1);
          if (Math.abs(Math.log(snap / raw)) < Math.log(1.6)) factors.add(snap);
        }
      }
    }
    const factor = factors.size ? [...factors][0] : 1;
    let extent = 1;
    for (const p of brdParts.values()) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
    const tol = Math.max(50, extent * 0.003);
    let coordBad = 0, sideBad = 0;
    for (const { rp, bp } of pairs) {
      const rx = rp.x * factor, ry = rp.y * factor;
      if (Math.abs(bp.x - rx) > tol || Math.abs(bp.y - ry) > tol) {
        coordBad += 1;
        if (coordBad <= 30) findings.push({
          stage: "BRD", severity: "warn", code: "BRD-ALLEGRO-PLACEMENT",
          title: `${bp.ref} 坐标与 Allegro Placement 不一致`,
          detail: `参考=(${Math.round(rx)}, ${Math.round(ry)})（比例 ${factor}），当前=(${Math.round(bp.x)}, ${Math.round(bp.y)})，容差 ${Math.round(tol)}`,
          ref: bp.ref, net: "",
        });
      }
      if (rp.side != null && bp.side !== rp.side) {
        sideBad += 1;
        if (sideBad <= 30) findings.push({
          stage: "BRD", severity: "warn", code: "BRD-ALLEGRO-SIDE",
          title: `${bp.ref} 正反面与 Allegro Placement 不一致`,
          detail: `参考=${rp.side ? "Bottom" : "Top"}，当前=${bp.side ? "Bottom" : "Top"}`,
          ref: bp.ref, net: "",
        });
      }
    }
    if (coordBad > 30) findings.push({ stage: "BRD", severity: "warn", code: "BRD-ALLEGRO-PLACEMENT-SUMMARY", title: `另有 ${coordBad - 30} 个器件坐标偏差超过容差`, detail: "", ref: "", net: "" });
    return;
  }
  // 网表型 Allegro 参考
  const refParts = new Map((ref.components || []).map((c) => [c.ref, c]));
  const missing = [...refParts.keys()].filter((r) => !brdParts.has(r));
  cmpSetList(findings, "BRD", "BRD-ALLEGRO-PART-MISSING", missing, "Allegro 参考器件", "error");
  const extra = [...brdParts.keys()].filter((r) => refParts.size && !refParts.has(r));
  cmpSetList(findings, "BRD", "BRD-ALLEGRO-PART-EXTRA", extra, "Allegro 参考之外器件", "warn", 30);
  const netMissing = (ref.nets || []).map((n) => n.name).filter((n) => !brdNets.has(n));
  cmpSetList(findings, "BRD", "BRD-ALLEGRO-NET-MISSING", netMissing, "Allegro 参考网络", "warn");
  // 器件网络成员
  let memberBad = 0;
  for (const rc of ref.components || []) {
    const bp = brdParts.get(rc.ref);
    if (!bp) continue;
    const expected = new Set(Object.values(rc.pins || {}).filter((n) => n && !String(n).startsWith("$N") && !String(n).startsWith("N$")));
    for (const n of expected) {
      if (bp.nets.has(n)) continue;
      memberBad += 1;
      if (memberBad <= 40) findings.push({
        stage: "BRD", severity: "error", code: "BRD-ALLEGRO-PIN-NET",
        title: `${rc.ref} 在版图中缺少 Allegro 参考网络 ${n}`,
        detail: `Allegro 参考网表中 ${rc.ref} 连接到 ${n}，但 BRD 焊盘网络没有该网络。`,
        ref: rc.ref, net: n,
      });
    }
    for (const n of bp.nets) {
      if (expected.size && !expected.has(n) && !String(n).startsWith("$N")) {
        memberBad += 1;
        if (memberBad <= 40) findings.push({
          stage: "BRD", severity: "warn", code: "BRD-ALLEGRO-NET-EXTRA",
          title: `${rc.ref} 在版图中多出 Allegro 参考之外网络 ${n}`,
          detail: "Allegro 参考网表里该器件未连接此网络。", ref: rc.ref, net: n,
        });
      }
    }
  }
  if (memberBad > 40) findings.push({ stage: "BRD", severity: "error", code: "BRD-ALLEGRO-PIN-NET-SUMMARY", title: `另有 ${memberBad - 40} 个器件网络成员与 Allegro 参考不一致`, detail: "", ref: "", net: "" });
}

export function checkOracleReferences({ orcadRef, allegroRef, schDoc, brdDoc }) {
  const findings = [];
  if (orcadRef && schDoc) compareSchOracle(canonicalSchModel(schDoc), orcadRef, findings);
  if (allegroRef && brdDoc) compareBrdOracle(canonicalBrdModel(brdDoc), allegroRef, findings);
  return findings;
}
