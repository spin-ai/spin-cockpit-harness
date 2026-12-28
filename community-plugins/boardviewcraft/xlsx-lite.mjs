/**
 * 零依赖轻量 XLSX / CSV / Markdown 表格读取器（外置插件主进程内使用）。
 * 只解 xlsx 需要的 zip + sharedStrings + worksheet XML，输出 sheets: [{ name, rows }]。
 */
import zlib from "node:zlib";
import path from "node:path";

function readZip(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const u16 = (o) => b.readUInt16LE(o);
  const u32 = (o) => b.readUInt32LE(o);
  let eocd = -1;
  const min = Math.max(0, b.length - 65557);
  for (let i = b.length - 22; i >= min; i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 XLSX / ZIP 文件");
  const count = u16(eocd + 10);
  const cdOff = u32(eocd + 16);
  const entries = new Map();
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || u32(p) !== 0x02014b50) throw new Error("XLSX ZIP 目录损坏");
    const method = u16(p + 10);
    const csize = u32(p + 20);
    const usize = u32(p + 24);
    const nlen = u16(p + 28), elen = u16(p + 30), clen = u16(p + 32);
    const localOff = u32(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nlen).replace(/\\/g, "/");
    p += 46 + nlen + elen + clen;
    if (localOff + 30 > b.length || u32(localOff) !== 0x04034b50) continue;
    const lnlen = u16(localOff + 26), lelen = u16(localOff + 28);
    const start = localOff + 30 + lnlen + lelen;
    const comp = b.subarray(start, start + csize);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error(`XLSX 使用了不支持的 ZIP 压缩方式 ${method}`);
    entries.set(name, { data, usize });
  }
  return entries;
}

function decodeXml(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function parseAttrs(tag) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = decodeXml(m[3] ?? m[4] ?? "");
  return out;
}

function colIndex(ref) {
  const m = /^([A-Z]+)/i.exec(String(ref || ""));
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSharedStrings(xml) {
  const out = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml))) {
    let text = "";
    const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tre.exec(m[1]))) text += decodeXml(t[1]);
    out.push(text);
  }
  return out;
}

function parseSheet(xml, shared) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const attrs = rm[1] || rm[3] || "";
    const rowNum = Number(parseAttrs(attrs).r || 0);
    const body = rm[2] || "";
    const cells = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cm;
    let seq = 0;
    while ((cm = cellRe.exec(body))) {
      const ca = parseAttrs(cm[1] || cm[3] || "");
      let idx = colIndex(ca.r);
      if (idx < 0) idx = seq;
      seq = idx + 1;
      const inner = cm[2] || "";
      let val = "";
      if (ca.t === "inlineStr") {
        const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tre.exec(inner))) val += decodeXml(tm[1]);
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vm ? decodeXml(vm[1]) : "";
        if (ca.t === "s") val = shared[Number(raw)] ?? "";
        else if (ca.t === "b") val = raw === "1" ? "TRUE" : "FALSE";
        else val = raw;
      }
      cells[idx] = val;
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] == null) cells[i] = "";
    while (cells.length && cells[cells.length - 1] === "") cells.pop();
    if (cells.length) rows.push({ row: rowNum, cells });
  }
  rows.sort((a, b) => (a.row || 0) - (b.row || 0));
  return rows.map((r) => r.cells);
}

export function parseXlsx(bytes) {
  const entries = readZip(bytes);
  let shared = [];
  const ss = entries.get("xl/sharedStrings.xml");
  if (ss) shared = parseSharedStrings(ss.data.toString("utf8"));
  const wb = entries.get("xl/workbook.xml");
  if (!wb) throw new Error("XLSX 缺少 xl/workbook.xml");
  const wbXml = wb.data.toString("utf8");
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.data.toString("utf8") || "";
  const rels = {};
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  let rm;
  while ((rm = relRe.exec(relsXml))) {
    const a = parseAttrs(rm[1]);
    if (a.Id && a.Target) rels[a.Id] = a.Target;
  }
  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sm;
  while ((sm = sheetRe.exec(wbXml))) {
    const a = parseAttrs(sm[1]);
    const name = a.name || `Sheet${sheets.length + 1}`;
    const rid = a["r:id"] || Object.entries(a).find(([k]) => k.endsWith(":id"))?.[1];
    let target = rid ? rels[rid] : "";
    if (!target) target = `worksheets/sheet${sheets.length + 1}.xml`;
    let full = target.startsWith("/") ? target.slice(1) : (target.startsWith("xl/") ? target : path.posix.normalize(`xl/${target}`));
    const entry = entries.get(full) || entries.get(decodeURIComponent(full));
    if (!entry) { sheets.push({ name, rows: [] }); continue; }
    sheets.push({ name, rows: parseSheet(entry.data.toString("utf8"), shared) });
  }
  if (!sheets.length) throw new Error("XLSX 中没有工作表");
  return sheets;
}

function parseDelimited(text, delim) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => { while (r.length && r[r.length - 1] === "") r.pop(); return r; }).filter((r) => r.length);
}

function parseMarkdown(text) {
  const lines = String(text || "").split(/\r?\n/);
  const rows = [];
  let table = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t) { table = false; continue; }
    if (t.includes("|")) {
      if (/^\|?\s*:?-{2,}/.test(t)) continue;
      const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((x) => x.trim());
      rows.push(cells);
      table = true;
    } else if (!table) {
      rows.push([t.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")]);
    }
  }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

export function parseTableFile(name, input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const ext = path.extname(String(name || "")).toLowerCase();
  const filename = path.basename(String(name || "table"));
  if (ext === ".xlsx" || ext === ".xlsm") {
    return { name: filename, kind: "xlsx", sheets: parseXlsx(buf) };
  }
  if (ext === ".xls") throw new Error("暂不支持旧版二进制 .xls，请另存为 .xlsx");
  const text = buf.toString("utf8");
  if (ext === ".json") {
    const obj = JSON.parse(text);
    const arr = Array.isArray(obj) ? obj : Array.isArray(obj?.rows) ? obj.rows : [];
    const rows = [];
    if (arr.length && typeof arr[0] === "object") {
      const keys = [...new Set(arr.flatMap((r) => Object.keys(r || {})))];
      rows.push(keys);
      for (const r of arr) rows.push(keys.map((k) => String(r?.[k] ?? "")));
    }
    return { name: filename, kind: "json", sheets: [{ name: "JSON", rows }] };
  }
  if (ext === ".csv" || ext === ".tsv") {
    const delim = ext === ".tsv" || text.includes("\t") ? "\t" : text.split("\n")[0].includes(";") && !text.split("\n")[0].includes(",") ? ";" : ",";
    return { name: filename, kind: ext.slice(1), sheets: [{ name: "Sheet1", rows: parseDelimited(text, delim) }] };
  }
  if (ext === ".md" || ext === ".markdown") {
    return { name: filename, kind: "markdown", sheets: [{ name: "CheckList", rows: parseMarkdown(text) }] };
  }
  // 未知文本后缀：有制表符按 TSV，有 | 按表格，否则逐行
  const rows = text.includes("\t") ? parseDelimited(text, "\t") : (text.includes("|") ? parseMarkdown(text) : text.split(/\r?\n/).map((l) => [l.trim()]).filter((r) => r[0]));
  return { name: filename, kind: "text", sheets: [{ name: "Sheet1", rows }] };
}

export function summarizeParsedTable(parsed) {
  return {
    name: parsed?.name || "",
    kind: parsed?.kind || "",
    sheets: (parsed?.sheets || []).map((s) => ({
      name: s.name,
      rows: Array.isArray(s.rows) ? s.rows.length : 0,
      cols: Array.isArray(s.rows) ? s.rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0) : 0,
      preview: (s.rows || []).slice(0, 2),
    })),
  };
}
