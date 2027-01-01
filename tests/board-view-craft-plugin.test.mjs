/**
 * BoardViewCraft 插件：Rust WASM 内核（Allegro .brd + OrCAD .DSN/.SCH.DCN）+ 插件包。
 * 用合成的最小文件验证解析链路（容器/网表/器件/焊盘/铜线/边界 + 原理图页/器件/引脚/网络）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeBoardView } from "../plugins/board-view-craft/board-view-craft-wasm.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(root, "plugins/board-view-craft");

// 1) 插件包结构
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
assert.equal(manifest.id, "com.artcraft.board-view-craft");
assert.equal(manifest.apiVersion, 1);
assert.equal(manifest.contributes.views[0].id, "board-view-craft");
assert.equal(manifest.contributes.views[0].entry, "ui/index.html");
assert.ok(fs.existsSync(path.join(pluginDir, "ui/index.html")), "外置插件 UI iframe 入口应随包存在");
assert.ok(fs.existsSync(path.join(pluginDir, "board-view-craft.wasm")), "Rust WASM 内核应随插件包存在");
assert.ok(fs.existsSync(path.join(pluginDir, "rust/src/lib.rs")), "Rust 源码应随插件存在");
assert.match(fs.readFileSync(path.join(pluginDir, "main.mjs"), "utf8"), /bvc\.analyzeFile/);

// ── synthetic Allegro .brd (docs/brd-format.md layout) ─────────────────────
function makeBrd({ shiftX = 0 } = {}) {
  const d = Buffer.alloc(0x3600);
  d.writeUInt32LE(0x00160100, 0);
  d.writeUInt32LE(d.length, 32);
  // string table @ 0x1200: key -> string
  let p = 0x1200;
  for (const [id, s] of [[1, "GND"], [2, "SIG"], [3, "U1"], [4, "R1"]]) {
    d.writeUInt32LE(id, p);
    d.write(s, p + 4, "latin1");
    p = (p + 4 + s.length + 1 + 3) & ~3;
  }
  let k = 0x1800;
  const block = (len) => { const off = k; k = (k + len + 3) & ~3; return off; };
  const put32 = (off, field, v) => d.writeUInt32LE(v >>> 0, off + field);
  const putI32 = (off, field, v) => d.writeInt32LE(v | 0, off + field);
  // nets
  for (const [key, strid] of [[1, 1], [2, 2]]) {
    const o = block(64); d[o] = 0x1B; put32(o, 4, key); put32(o, 8, 0); put32(o, 12, strid);
  }
  // net members
  for (const [key, net] of [[10, 1], [11, 2]]) {
    const o = block(32); d[o] = 0x04; put32(o, 4, key); put32(o, 12, net);
  }
  // tracks
  for (const [key, ptr, sub] of [[20, 10, 0], [21, 11, 1]]) {
    const o = block(64); d[o] = 0x05; d[o + 2] = 0x06; d[o + 3] = sub; put32(o, 4, key); put32(o, 12, ptr);
  }
  // padstack 0x1C (layers=1, comp0 type=rect 6, w=2000 h=1000)
  {
    const o = block(64 + 224 + 36);
    d[o] = 0x1C; put32(o, 4, 70); d.writeUInt16LE(1, o + 44);
    d[o + 224] = 6; putI32(o, 224 + 8, 2000); putI32(o, 224 + 12, 1000);
  }
  // shape (KEEPIN) + boundary chain
  {
    const o = block(84); d[o] = 0x28; d[o + 2] = 0x15; d[o + 3] = 0; put32(o, 4, 40); put32(o, 40, 50);
    putI32(o, 60, 5000); putI32(o, 64, 5000); putI32(o, 68, 30000); putI32(o, 72, 30000);
    const corners = [[5000, 5000, 30000, 5000], [30000, 5000, 30000, 30000], [30000, 30000, 5000, 30000], [5000, 30000, 5000, 5000]];
    for (let i = 0; i < corners.length; i++) {
      const q = block(64); d[q] = 0x15; put32(q, 4, 50 + i); put32(q, 8, i + 1 < corners.length ? 51 + i : 0);
      put32(q, 12, 40); put32(q, 24, 100); putI32(q, 28, corners[i][0]); putI32(q, 32, corners[i][1]);
      putI32(q, 36, corners[i][2]); putI32(q, 40, corners[i][3]);
    }
  }
  // copper trace segments
  for (const [key, parent, coords] of [[30, 20, [10000, 10000, 20000, 10000]], [31, 21, [10000, 20000, 20000, 20000]]]) {
    const o = block(64); d[o] = 0x15; put32(o, 4, key); put32(o, 12, parent); put32(o, 24, 500);
    putI32(o, 28, coords[0]); putI32(o, 32, coords[1]); putI32(o, 36, coords[2]); putI32(o, 40, coords[3]);
  }
  // instance 0x07 (refdes string 3 = U1), device 0x0D, footprint 0x2D, pad 0x32, via 0x33
  { const o = block(48); d[o] = 0x07; put32(o, 4, 80); put32(o, 28, 3); }
  { const o = block(48); d[o] = 0x0D; put32(o, 4, 81); put32(o, 28, 70); }
  {
    const o = block(64); d[o] = 0x2D; d[o + 2] = 0; put32(o, 4, 90); put32(o, 28, 0);
    putI32(o, 32, 15000 + shiftX); putI32(o, 36, 15000); put32(o, 40, 80);
  }
  {
    const o = block(96); d[o] = 0x32; put32(o, 4, 100); put32(o, 12, 10); put32(o, 28, 90); put32(o, 36, 81);
    putI32(o, 68, 14000 + shiftX); putI32(o, 72, 14500); putI32(o, 76, 16000 + shiftX); putI32(o, 80, 15500);
  }
  {
    const o = block(96); d[o] = 0x33; put32(o, 4, 110); put32(o, 12, 10); putI32(o, 32, 18000); putI32(o, 36, 10000);
    put32(o, 44, 70); putI32(o, 64, 16000); putI32(o, 68, 8000); putI32(o, 72, 20000); putI32(o, 76, 12000);
  }
  return d;
}

// ── synthetic OrCAD .DSN (minimal CFB v3 + one page stream) ────────────────
function makeCfb(streams) {
  // streams: [{path:"Views/View1/Pages/P1", data:4096}, {path:"Cache", data:4096}]
  const SECTOR = 512;
  // directory entries: root + storages + streams (flatten path)
  const entries = [{ name: "Root Entry", kind: 5, child: 1, left: 0xFFFFFFFF, right: 0xFFFFFFFF, start: 0, size: 0 }];
  const index = new Map();
  const ensureStorage = (parts, parentId) => {
    let parent = parentId;
    let curPath = "";
    for (const part of parts) {
      curPath = curPath ? `${curPath}/${part}` : part;
      if (!index.has(curPath)) {
        const id = entries.length;
        entries.push({ name: part, kind: 1, child: 0xFFFFFFFF, left: 0xFFFFFFFF, right: 0xFFFFFFFF, start: 0, size: 0 });
        index.set(curPath, id);
        if (entries[parent].child === 0xFFFFFFFF) entries[parent].child = id;
        else {
          // prepend as left sibling chain
          entries[id].right = entries[parent].child;
          entries[parent].child = id;
        }
      }
      parent = index.get(curPath);
    }
    return parent;
  };
  const pendingStreams = [];
  for (const st of streams) {
    const parts = st.path.split("/");
    const name = parts.pop();
    const parentId = ensureStorage(parts, 0);
    const id = entries.length;
    entries.push({ name, kind: 2, child: 0xFFFFFFFF, left: 0xFFFFFFFF, right: 0xFFFFFFFF, start: 0, size: st.data.length });
    pendingStreams.push({ id, data: Buffer.from(st.data) });
    const prev = entries[parentId].child;
    if (prev === 0xFFFFFFFF) entries[parentId].child = id;
    else { entries[id].right = prev; entries[parentId].child = id; }
  }
  const dirSectors = Math.ceil((entries.length * 128) / SECTOR);
  const totalSectors = dirSectors + pendingStreams.reduce((n, s) => n + Math.ceil(s.data.length / SECTOR), 0) + 1;
  const buf = Buffer.alloc(SECTOR + totalSectors * SECTOR);
  // header
  Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(buf, 0);
  buf.writeUInt16LE(0x003E, 0x18); buf.writeUInt16LE(3, 0x1A); buf.writeUInt16LE(0xFFFE, 0x1C);
  buf.writeUInt16LE(9, 0x1E); buf.writeUInt16LE(6, 0x20);
  buf.writeUInt32LE(1, 0x2C); // num FAT
  buf.writeUInt32LE(0, 0x30); // first dir sector
  buf.writeUInt32LE(4096, 0x38); // mini cutoff
  buf.writeUInt32LE(0xFFFFFFFE, 0x3C); // first mini FAT
  buf.writeUInt32LE(0, 0x40);
  buf.writeUInt32LE(0xFFFFFFFE, 0x44);
  buf.writeUInt32LE(0, 0x48);
  for (let i = 0; i < 109; i++) buf.writeUInt32LE(i === 0 ? totalSectors - 1 : 0xFFFFFFFF, 0x4C + i * 4);
  // directory sectors: chain 0 -> 1 -> ... -> END
  const dirBuf = Buffer.alloc(dirSectors * SECTOR);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]; const o = i * 128;
    const nm = Buffer.from(e.name + "\0", "utf16le");
    nm.copy(dirBuf, o);
    dirBuf.writeUInt16LE(nm.length, o + 64);
    dirBuf[o + 66] = e.kind; dirBuf[o + 67] = 1;
    dirBuf.writeUInt32LE(e.left, o + 68); dirBuf.writeUInt32LE(e.right, o + 72); dirBuf.writeUInt32LE(e.child, o + 76);
    dirBuf.writeUInt32LE(e.start, o + 116); dirBuf.writeUInt32LE(e.size, o + 120);
  }
  // layout sectors: dir sectors first, then streams, then FAT
  let sec = 0;
  const fat = new Array(totalSectors).fill(0xFFFFFFFF);
  for (let i = 0; i < dirSectors; i++) { fat[sec + i] = i + 1 < dirSectors ? sec + i + 1 : 0xFFFFFFFE; }
  // fix directory entry 'start' for each entry kind 5? root start=0, streams assigned below
  sec += dirSectors;
  for (const ps of pendingStreams) {
    const n = Math.ceil(ps.data.length / SECTOR);
    const start = sec;
    const ee = entries[ps.id];
    ee.start = start;
    // write start back into directory buffer
    const o = ps.id * 128;
    dirBuf.writeUInt32LE(start, o + 116);
    ps.data.copy(buf, SECTOR + start * SECTOR);
    for (let i = 0; i < n; i++) fat[start + i] = i + 1 < n ? start + i + 1 : 0xFFFFFFFE;
    sec += n;
  }
  // write directory sectors
  dirBuf.copy(buf, SECTOR);
  const fatSector = sec;
  fat[fatSector] = 0xFFFFFFFD;
  for (let i = 0; i < totalSectors; i++) buf.writeUInt32LE(fat[i] >>> 0, SECTOR + fatSector * SECTOR + i * 4);
  // patch root child and dir chain? done via fat
  return buf;
}

function makeDsn() {
  const page = Buffer.alloc(4096);
  const netId = 0x01B10001;
  // net name table (OrCAD 17.x): [u16 len][name\0][u32 net_id]
  page.writeUInt16LE(3, 0x100); page.write("VCC\0", 0x102, "latin1"); page.writeUInt32LE(netId, 0x106);
  // two wires sharing the net; endpoints at pins
  const wire = (o, x1, y1, x2, y2, handle) => {
    page.writeUInt32LE(handle, o); page.writeUInt32LE(netId, o + 4); page.writeUInt32LE(0x30, o + 8);
    page.writeInt32LE(x1, o + 12); page.writeInt32LE(y1, o + 16); page.writeInt32LE(x2, o + 20); page.writeInt32LE(y2, o + 24);
  };
  wire(0x200, 100, 100, 200, 100, 0x00970001);
  wire(0x230, 200, 100, 200, 200, 0x00970002);
  // frame line primitive: type 0x29, len 16, coords 50,50 -> 300,50
  page[0x400] = 0x29; page[0x401] = 0x29; page.writeUInt32LE(16, 0x402);
  page.writeInt32LE(50, 0x40A); page.writeInt32LE(50, 0x40E); page.writeInt32LE(300, 0x412); page.writeInt32LE(250, 0x416);
  // part instance: RES0805.Normal\0 + len-prefixed "R1" + two pin records T0x10
  const at = 0x500;
  const hdr = Buffer.from("RES0805.Normal\0", "latin1");
  hdr.copy(page, at);
  let q = at + hdr.length;
  page.writeUInt16LE(2, q); page.write("R1\0", q + 2, "latin1"); q += 5;
  const pin = (idx, x, y, h) => {
    page.writeUInt16LE(idx, q); page.writeUInt16LE(x, q + 2); page.writeUInt16LE(y, q + 4);
    page.writeUInt32LE(h, q + 6); page.writeUInt32LE(0, q + 10); q += 14;
  };
  pin(1, 100, 100, 0x00970011);
  pin(2, 200, 200, 0x00970012);
  return makeCfb([
    { path: "Views/View1/Pages/P1", data: page },
    { path: "Cache", data: Buffer.alloc(4096) },
  ]);
}

// 2) .brd 解析
const brd = await analyzeBoardView(makeBrd(), { name: "demo.brd" });
assert.equal(brd.format, "brd");
assert.equal(brd.stats.parts, 1);
assert.equal(brd.stats.traces, 2);
assert.equal(brd.stats.vias, 1);
assert.equal(brd.stats.pours, 0);
assert.equal(brd.stats.layers, 2);
assert.deepEqual(brd.board.layers, [0, 1]);
assert.ok(brd.board.netNames.includes("GND") && brd.board.netNames.includes("SIG"));
assert.equal(brd.board.outline.length, 10, "KEEPIN 边界 4 段闭合折线");
assert.equal(brd.board.parts[0].ref, "U1");
assert.equal(typeof brd.board.parts[0].part, "string");
assert.equal(typeof brd.board.parts[0].fp, "string");
assert.equal(brd.board.parts[0].pads.length, 1);
assert.equal(brd.board.parts[0].pads[0][5], brd.board.netNames.indexOf("GND"), "焊盘应连到 GND 网络");
assert.equal(brd.board.copper[6], brd.board.netNames.indexOf("GND"));
assert.equal(brd.board.vias[3], brd.board.netNames.indexOf("GND"));
assert.ok(Array.isArray(brd.board.analysis?.drc), "Rust 内核应输出 DRC 分析结果");
assert.equal(typeof brd.board.analysis?.unroutedNets, "number");
assert.ok(Array.isArray(brd.board.analysis?.connections), "Rust 内核应输出 ratsnest 连接");
assert.equal(typeof brd.board.analysis?.unroutedConnections, "number");
assert.ok(Array.isArray(brd.board.analysis?.netPads) && Array.isArray(brd.board.analysis?.netCopper), "Rust 内核应输出每网络统计");
assert.ok(Array.isArray(brd.board.analysis?.layerTraces), "Rust 内核应输出每层走线统计");
assert.ok(Array.isArray(brd.board.analysis?.netLength) && Array.isArray(brd.board.analysis?.netManhattan), "Rust 内核应输出每网络长度");

// 2b) 板图坐标可以是负数（Allegro 常以板中心为原点），不得被“正坐标”启发式过滤
{
  const neg = await analyzeBoardView(makeBrd({ shiftX: -40000 }), { name: "neg.brd" });
  assert.equal(neg.stats.parts, 1);
  assert.ok(neg.board.parts[0].x < 0, "负坐标器件应保留");
  assert.equal(neg.board.parts[0].pads[0][5], neg.board.netNames.indexOf("GND"), "负坐标器件焊盘仍应连到 GND");
}

// 3) .DSN / .SCH.DCN 解析
for (const name of ["demo.DSN", "demo.SCH.DCN"]) {
  const dsn = await analyzeBoardView(makeDsn(), { name });
  assert.equal(dsn.format, "dsn");
  assert.equal(dsn.stats.pages, 1);
  assert.equal(dsn.stats.parts, 1);
  assert.equal(dsn.stats.wires, 2);
  const pg = dsn.schematic.pages[0];
  assert.equal(pg.id, "View1/P1");
  assert.equal(pg.parts[0].des, "R1");
  assert.equal(pg.parts[0].pins.length, 2);
  assert.ok(pg.parts[0].pins.every((p) => p[2] === "VCC"), "两个引脚都应落在 VCC 网络上");
  assert.ok(pg.wires.some((w) => w[4] === "VCC"));
  assert.ok(pg.nets.VCC === "VCC");
  assert.deepEqual(pg.frame, [50, 50, 300, 250], "边框来自 page graphics 的 line");
}

// 4) 坏文件明确报错
await assert.rejects(() => analyzeBoardView(new Uint8Array([1, 2, 3, 4]), { name: "bad.brd" }), /过小|Allegro/);
await assert.rejects(() => analyzeBoardView(new Uint8Array([1, 2, 3, 4]), { name: "bad.SCH.DCN" }), /OrCAD|OLE2/);

console.log("✓ board-view-craft plugin: manifest + .brd + .DSN/.SCH.DCN kernel");

// 5) 设计审查：轻量 XLSX 解析 + Review 引擎（LLD → Checklist → SCH → BRD）
{
  const AdmZip = (await import("adm-zip")).default;
  const { parseTableFile } = await import("../plugins/board-view-craft/xlsx-lite.mjs");
  const { buildReview } = await import("../plugins/board-view-craft/review.mjs");
  const makeXlsx = (sheets) => {
    const strings = [];
    const sIdx = new Map();
    const si = (s) => { if (!sIdx.has(s)) { sIdx.set(s, strings.length); strings.push(s); } return sIdx.get(s); };
    const colName = (n) => { let s = ""; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
    const sheetXmls = sheets.map((s) => {
      let x = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
      (s.rows || []).forEach((row, r) => {
        x += `<row r="${r + 1}">`;
        row.forEach((v, c) => { if (v == null || v === "") return; const i = si(String(v)); x += `<c r="${colName(c)}${r + 1}" t="s"><v>${i}</v></c>`; });
        x += "</row>";
      });
      return x + "</sheetData></worksheet>";
    });
    const zip = new AdmZip();
    zip.addFile("xl/workbook.xml", Buffer.from(`<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`));
    zip.addFile("xl/_rels/workbook.xml.rels", Buffer.from(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`));
    zip.addFile("xl/sharedStrings.xml", Buffer.from(`<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></si>`).join("")}</sst>`));
    sheetXmls.forEach((x, i) => zip.addFile(`xl/worksheets/sheet${i + 1}.xml`, Buffer.from(x)));
    return zip.toBuffer();
  };
  const lldParsed = parseTableFile("board.xlsx", makeXlsx([
    { name: "Pins", rows: [["位号", "引脚", "网络", "封装"], ["R1", "1", "VCC", "RES0805"], ["R1", "2", "VCC", "RES0805"], ["U1", "1", "GND", "QFN48"]] },
    { name: "Rails", rows: [["网络", "电压"], ["VCC", "3.3V"], ["VCC", "5V"], ["GND", "0V"]] },
  ]));
  const checkParsed = parseTableFile("checklist.xlsx", makeXlsx([
    { name: "Checklist", rows: [
      ["ID", "分类", "检查项", "规则", "目标", "期望", "级别"],
      ["C1", "原理图", "R1 必须存在", "ref_exist", "R1", "", "error"],
      ["C2", "原理图", "R1.1 接 VCC", "pin_net", "R1.1", "R1.1=VCC", "error"],
      ["C3", "原理图", "VCC 网络存在", "net_exist", "VCC", "", "warn"],
      ["C4", "原理图", "R1.2 接其它网络", "pin_net", "R1.2", "R1.2=OTHER", "error"],
      ["C5", "原理图", "电源去耦", "decoupling", "", "", "warn"],
      ["C6", "通用", "人工确认布局", "manual", "", "", "warn"],
      ["C7", "版图", "板框存在", "board_outline", "", "", "warn"],
    ] },
  ]));
  assert.equal(lldParsed.sheets.length, 2);
  assert.equal(lldParsed.sheets[0].rows.length, 4);
  assert.equal(checkParsed.sheets[0].rows.length, 8);
  const dsnDoc = await analyzeBoardView(makeDsn(), { name: "demo.DSN" });
  const brdDoc = await analyzeBoardView(makeBrd(), { name: "demo.brd" });
  const report = buildReview({ lld: lldParsed, checklist: checkParsed, schDoc: dsnDoc, brdDoc });
  assert.ok(report.summary.findings > 0);
  assert.ok(report.sources.lld.components >= 2);
  const byId = Object.fromEntries(report.checklist.map((r) => [r.id, r]));
  assert.equal(byId.C1.status, "pass");
  assert.equal(byId.C2.status, "pass");
  assert.equal(byId.C3.status, "pass");
  assert.equal(byId.C4.status, "fail");
  assert.equal(byId.C5.status, "fail");
  assert.equal(byId.C6.status, "manual");
  assert.equal(byId.C7.status, "pass");
  assert.equal(byId.C7.stage, "BRD");
  assert.equal(byId.C1.stage, "SCH");
  assert.ok(report.summary.stages?.LLD?.findings > 0 && report.summary.stages?.SCH?.findings > 0 && report.summary.stages?.BRD?.findings > 0);
  assert.ok(report.findings.some((f) => f.code === "LLD-NET-VOLTAGE"), "LLD 同网络多电压应告警");
  assert.ok(report.findings.some((f) => f.code === "SCH-REF-MISSING"), "LLD 器件缺于 SCH 应报告");
  assert.ok(report.findings.some((f) => f.stage === "BRD"), "应有 BRD 阶段问题");
}

// 6) OrCAD / Allegro 厂商导出 oracle：网表解析、比对、导出
{
  const { parseReferenceFile, exportCadenceNetlist, checkOracleReferences } = await import("../plugins/board-view-craft/oracle.mjs");
  const orcadModel = parseReferenceFile("orcad", "demo.net", Buffer.from("$PACKAGES\nR1 RES0805\nU1 QFN48\n$NETS\nVCC\nR1.1 R1.2\nGND\nU1.1\n$END\n"));
  assert.equal(orcadModel.mode, "netlist");
  assert.equal(orcadModel.stats.components, 2);
  assert.equal(orcadModel.stats.nets, 2);
  const dsnDoc = await analyzeBoardView(makeDsn(), { name: "demo.DSN" });
  const brdDoc = await analyzeBoardView(makeBrd(), { name: "demo.brd" });
  const findings = checkOracleReferences({ orcadRef: orcadModel, schDoc: dsnDoc });
  assert.ok(findings.some((f) => f.code === "SCH-ORCAD-REF-MISSING" && f.ref === "U1"), "OrCAD 参考有 U1，SCH 缺失应报告");
  const netText = exportCadenceNetlist(dsnDoc);
  assert.match(netText, /\$PACKAGES/);
  assert.match(netText, /R1 RES0805/);
  assert.match(netText, /\$NETS/);
  const placeModel = parseReferenceFile("allegro", "place.csv", Buffer.from("RefDes,Package,X,Y,Side\nU1,QFN48,15000,15000,Top\n"));
  assert.equal(placeModel.mode, "placement");
  assert.equal(placeModel.stats.placements, 1);
  const pFindings = checkOracleReferences({ allegroRef: placeModel, brdDoc });
  assert.equal(pFindings.filter((f) => f.code === "BRD-ALLEGRO-PLACEMENT").length, 0, "坐标一致时不应报偏差");
}
