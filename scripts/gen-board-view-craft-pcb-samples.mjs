#!/usr/bin/env node
/**
 * 基于 third-part/pcb_samples/Project_ORIGIN_H3-main 构造 LLD（多 Sheet XLSX）与
 * Checklist（按 LLD → SCH → BRD 分 Sheet 的 XLSX + Markdown 人类可读版）。
 * 不修改 third-part/ 只读样本；产物写到 plugins/board-view-craft/samples/pcb_samples/。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { analyzeBoardView } from "../plugins/board-view-craft/board-view-craft-wasm.mjs";
import { canonicalSchModel } from "../plugins/board-view-craft/oracle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hw = path.join(root, "third-part/pcb_samples/Project_ORIGIN_H3-main/1_Hardware");
const outDir = path.join(root, "plugins/board-view-craft/samples/pcb_samples");
fs.mkdirSync(outDir, { recursive: true });

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const sortText = (a, b) => collator.compare(String(a), String(b));

function parseBom(text) {
  const lines = String(text || "").split(/\r?\n/);
  const header = lines.findIndex((l) => l.startsWith("Item") && l.includes("Part"));
  const map = {};
  if (header < 0) return map;
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const refs = [...new Set((cur.refs.match(/[A-Za-z]{1,4}\d{1,4}/g) || []).map((r) => r.toUpperCase()))];
    for (const ref of refs) map[ref] = { part: cur.part.trim(), footprint: cur.fp.trim() };
  };
  for (const line of lines.slice(header + 1)) {
    if (!line.trim()) continue;
    if (/^\d+\t/.test(line)) {
      flush();
      const f = line.split("\t");
      cur = { refs: f[2] || "", part: f[3] || "", fp: f[4] || "" };
    } else if (cur) {
      cur.refs += " " + line.replace(/\t/g, " ");
    }
  }
  flush();
  return map;
}

function pageDesc(pageName) {
  const table = {
    "01 CPU": "主控 Allwinner H3（多 Part 符号）、时钟、复位与启动配置",
    "02 DDR3": "DDR3/LPDDR3 存储接口与去耦",
    "03 POWER": "电源输入、DC-DC/LDO 电源树与上电控制",
    "04 USB-UART-WIFI": "USB OTG/Host、UART 调试与 WiFi",
    "05 TF-CAM-HDMI": "TF 卡、MIPI 摄像头与 HDMI 输出",
    "06 IMU-LCD-MIC-OTHERS": "IMU、LCD、麦克风、音频、按键与其它接口",
  };
  const key = Object.keys(table).find((k) => pageName.includes(k));
  return key ? table[key] : pageName;
}

function netVoltage(net) {
  const n = String(net).toUpperCase();
  if (/^(A?GND|VSS)$/.test(n) || n.endsWith("GND")) return { voltage: "0V", domain: "GND" };
  if (/5V/.test(n)) return { voltage: "5V", domain: /HDMI/.test(n) ? "HDMI" : "SYS" };
  if (/3V3/.test(n)) return { voltage: "3.3V", domain: /AVCC|cam/i.test(n) ? "ANALOG" : /DRAM|DDR/.test(n) ? "DDR" : /IO/.test(n) ? "IO" : "SYS" };
  if (/2V8/.test(n)) return { voltage: "2.8V", domain: "CAM" };
  if (/1V8/.test(n)) return { voltage: "1.8V", domain: "IO" };
  if (/1V5/.test(n)) return { voltage: "1.5V", domain: "DDR" };
  if (/1V3/.test(n)) return { voltage: "1.3V", domain: "CPU" };
  if (/1V2/.test(n)) return { voltage: "1.2V", domain: /CAM/.test(n) ? "CAM" : "SYS" };
  if (/1V1/.test(n)) return { voltage: "1.1V", domain: /EPHY/.test(n) ? "EPHY" : "CPU" };
  if (/SVREF|VREF/.test(n)) return { voltage: "0.75V", domain: "DDR" };
  if (/VDD_CPUS|VDD_CPUFB/.test(n)) return { voltage: "1.1V", domain: "CPU" };
  return { voltage: "", domain: "" };
}

const isPowerNet = (n) => /^(AGND|GND|VCC|VDD|AVCC|HDMI-5V|SVREF)/i.test(n) && !/_EN$/i.test(n) && !/^PWR_/i.test(n);
const isNamedNet = (n) => Boolean(n) && !String(n).startsWith("N$") && !String(n).startsWith("$N");

function categoryOf(ref) {
  const m = /^([A-Za-z]+)/.exec(ref);
  const pre = m ? m[1].toUpperCase() : "";
  const table = { U: "IC", R: "电阻", C: "电容", L: "电感", D: "二极管/LED", Q: "晶体管", J: "连接器", P: "连接器", HCON: "连接器", X: "晶振", Y: "晶振", TP: "测试点", M: "安装孔", F: "保险丝", K: "按键", KEY: "按键", CAM: "摄像头", LCD: "显示屏", MIC: "麦克风", ANT: "天线", JP: "跳线/排针" };
  return table[pre] || (pre ? pre : "其他");
}

function interfaceOf(net) {
  const n = String(net);
  if (/^(HTX|HSCL|HSDA|HCEC|HHPD|HDMI-5V)/i.test(n)) return { name: "HDMI", dir: /N$/.test(n) ? "输出-" : /P$/.test(n) ? "输出+" : "双向", note: "HDMI 差分/控制" };
  if (/^CSI_/i.test(n)) return { name: "MIPI-CSI 摄像头", dir: /^CSI_D/.test(n) ? "输入" : "控制", note: "摄像头并口/控制" };
  if (/^LCD_/i.test(n) || /LCD_/.test(n)) return { name: "LCD", dir: "输出/控制", note: "1.14 寸 LCD 接口" };
  if (/^SDC0_/.test(n)) return { name: "TF/SD", dir: "双向", note: "TF 卡接口" };
  if (/^USB_/.test(n) || /USB/.test(n)) return { name: "USB", dir: "双向", note: "USB OTG/Host 接口" };
  if (/^I2C0_/.test(n)) return { name: "I2C0", dir: "双向", note: "系统 I2C0" };
  if (/I2C1|PA18|PA19/.test(n)) return { name: "I2C1", dir: "双向", note: "I2C1（IMU 等）" };
  if (/SPI1|PA13|PA14|PA15|PA16/.test(n)) return { name: "SPI1", dir: "双向", note: "SPI1 总线" };
  if (/UART1|PG6|PG7|PG8|PG9/.test(n)) return { name: "UART1", dir: "双向", note: "WiFi/蓝牙串口" };
  if (/UART0/.test(n)) return { name: "UART0", dir: "调试", note: "调试串口" };
  if (/AUDIO|MICIN|LINEOUT|MBIAS|MIC/.test(n)) return { name: "音频", dir: "模拟", note: "麦克风/音频输出" };
  if (/KEY|PWR|RESET|PL\d|USER_LED|RECOVERY/.test(n)) return { name: "按键/电源控制", dir: "控制", note: "上电/按键/指示灯" };
  if (/SDQ|DDR|DRAM/.test(n)) return { name: "DDR3", dir: "双向", note: "DDR3 存储总线" };
  return { name: "其它信号", dir: "—", note: "一般信号" };
}

const dsnBytes = fs.readFileSync(path.join(hw, "ORIGIN_H3.DSN"));
const brdBytes = fs.existsSync(path.join(hw, "ORIGIN_H3.brd")) ? fs.readFileSync(path.join(hw, "ORIGIN_H3.brd")) : null;
const bomMap = parseBom(fs.readFileSync(path.join(hw, "ORIGIN_H3.BOM"), "utf8"));
const dsn = await analyzeBoardView(dsnBytes, { name: "ORIGIN_H3.DSN" });
const brd = brdBytes ? await analyzeBoardView(brdBytes, { name: "ORIGIN_H3.brd" }) : null;

// 以 canonical SCH model 为一致口径（U1 为多 Part 符号，pins 会按 parser 口径合并）
const canon = canonicalSchModel(dsn);
const pageByRef = new Map();
const pkgByRef = new Map();
const pinNetMap = new Map();
const netRefs = new Map();
const netPages = new Map();
for (const pg of dsn.schematic.pages) {
  const short = pg.page || pg.id.split("/").pop();
  for (const part of pg.parts) {
    const ref = String(part.des || "").toUpperCase();
    if (!ref) continue;
    if (!pageByRef.has(ref)) pageByRef.set(ref, short);
    pkgByRef.set(ref, String(part.pkg || ""));
  }
}
for (const c of canon.components) {
  const ref = c.ref;
  if (!pkgByRef.get(ref) && c.package) pkgByRef.set(ref, c.package);
  for (const [pin, net] of Object.entries(c.pins || {})) {
    if (!isNamedNet(net)) continue;
    const key = `${ref}.${pin}`;
    pinNetMap.set(key, { ref, pin, net, page: pageByRef.get(ref) || "" });
    if (!netRefs.has(net)) netRefs.set(net, new Set());
    netRefs.get(net).add(ref);
    if (!netPages.has(net)) netPages.set(net, new Set());
    if (pageByRef.get(ref)) netPages.get(net).add(pageByRef.get(ref));
  }
}
const allRefs = [...new Set([...canon.components.map((c) => c.ref), ...pageByRef.keys()])].sort(sortText);
const allNamedNets = [...new Set([...netRefs.keys(), ...canon.nets.map((n) => n.name).filter(isNamedNet)])].sort(sortText);
const powerNets = allNamedNets.filter(isPowerNet);

// ── LLD sheets ────────────────────────────────────────────────────────
const overviewRows = [["模块", "原理图页面", "主要器件", "说明"]];
for (const pg of dsn.schematic.pages) {
  const short = pg.page || pg.id.split("/").pop();
  const refs = [...new Set((pg.parts || []).map((p) => String(p.des || "").toUpperCase()).filter(Boolean))].sort(sortText);
  overviewRows.push([short.replace(/^\d+\s*/, ""), short, refs.slice(0, 12).join(", ") + (refs.length > 12 ? ` 等 ${refs.length} 个` : ""), pageDesc(short)]);
}
const componentsRows = [["位号", "类别", "型号/值", "封装", "PCB封装", "所属模块", "页面", "引脚数", "备注"]];
for (const ref of allRefs) {
  const bom = bomMap[ref] || {};
  const pkg = pkgByRef.get(ref) || "";
  const pinCount = [...pinNetMap.values()].filter((x) => x.ref === ref).length;
  componentsRows.push([
    ref, categoryOf(ref), bom.part || "", pkg, bom.footprint || "", pageDesc(pageByRef.get(ref) || ""), pageByRef.get(ref) || "",
    String(pinCount), ref === "U1" ? "多 Part 符号（9 个 Part，LLD 按合并口径）" : "",
  ]);
}
const pinsRows = [["位号", "引脚", "网络", "封装", "型号/值", "所属模块", "页面"]];
for (const p of [...pinNetMap.values()].sort((a, b) => sortText(a.ref, b.ref) || sortText(a.pin, b.pin))) {
  const bom = bomMap[p.ref] || {};
  pinsRows.push([p.ref, p.pin, p.net, pkgByRef.get(p.ref) || "", bom.part || "", pageDesc(p.page || ""), p.page || ""]);
}
const powerRows = [["网络", "电压", "电源域", "所属页面", "连接器件数", "备注"]];
for (const n of powerNets) {
  const { voltage, domain } = netVoltage(n);
  powerRows.push([n, voltage, domain, [...(netPages.get(n) || [])].join(", "), String((netRefs.get(n) || new Set()).size), voltage ? "" : "需人工确认电压"]);
}
const netType = (n) => {
  if (isPowerNet(n)) return /GND|VSS/i.test(n) ? "地" : "电源";
  if (/(N|P)$/.test(n) && allNamedNets.some((x) => x !== n && x.slice(0, -1) === n.slice(0, -1) && x.slice(-1) !== n.slice(-1))) return "差分";
  if (/^(SDQ|DQS|DQM|SDC)/.test(n)) return "总线";
  return "信号";
};
const netsRows = [["网络", "类型", "电压", "连接器件数", "所属页面", "备注"]];
for (const n of allNamedNets) {
  const p = netVoltage(n);
  netsRows.push([n, netType(n), p.voltage, String((netRefs.get(n) || new Set()).size), [...(netPages.get(n) || [])].join(", "), (netRefs.get(n) || new Set()).size <= 1 ? "网络连接器件 ≤1（请人工确认）" : ""]);
}
const interfaceRows = [["接口", "信号/网络", "方向", "关联器件", "说明"]];
for (const n of allNamedNets) {
  const g = interfaceOf(n);
  interfaceRows.push([g.name, n, g.dir, [...(netRefs.get(n) || [])].sort(sortText).slice(0, 8).join(", "), g.note]);
}

const lldWb = XLSX.utils.book_new();
for (const [name, rows] of [
  ["Overview", overviewRows],
  ["Components", componentsRows],
  ["PowerRails", powerRows],
  ["Pins", pinsRows],
  ["Interfaces", interfaceRows],
  ["Nets", netsRows],
]) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = rows[0].map((_, i) => ({ wch: [18, 18, 24, 22, 18, 22, 16, 10, 30][i] || 18 }));
  XLSX.utils.book_append_sheet(lldWb, ws, name);
}
const lldPath = path.join(outDir, "ORIGIN_H3_LLD.xlsx");
fs.writeFileSync(lldPath, XLSX.write(lldWb, { type: "buffer", bookType: "xlsx" }));

// ── Checklist sheets（LLD → SCH → BRD，每阶段都带 Checklist）────────────
const checkHeaders = ["ID", "分类", "阶段", "检查项", "规则", "目标", "期望", "级别", "备注"];
const pinPairs = [...pinNetMap.values()].filter((p) => !p.net.startsWith("N$")).sort((a, b) => sortText(a.ref, b.ref) || sortText(a.pin, b.pin));
const pairPick = [];
const picked = new Set();
for (const want of ["U1", "CAM1", "LCD1", "U13"]) {
  const p = pinPairs.find((x) => x.ref === want && !picked.has(`${x.ref}.${x.pin}`));
  if (p) { picked.add(`${p.ref}.${p.pin}`); pairPick.push(p); }
}
for (const p of pinPairs) {
  if (pairPick.length >= 5) break;
  if (picked.has(`${p.ref}.${p.pin}`)) continue;
  if (/^[A-Za-z]{1,4}\d+$/.test(p.ref)) { picked.add(`${p.ref}.${p.pin}`); pairPick.push(p); }
}
const boardRefs = new Set((brd?.board?.parts || []).map((p) => String(p.ref || "").toUpperCase()));
const boardNets = new Set((brd?.board?.netNames || []).filter(isNamedNet));
const commonRefs = ["CAM1", "U2", "U21", "U24", "U25", "U26", "Q5", "R9"].filter((r) => allRefs.includes(r) && boardRefs.has(r));
const commonPower = ["GND", "HDMI-5V", "VCC_5V", "VCC_DRAM_1V5", "VDD_CPUX_1V3", "VDD_SYS_1V2"].filter((n) => allNamedNets.includes(n));
const commonBoardNets = ["GND", "VCC_5V", "VCC_DRAM_1V5", "LCD_SCL", "LCD_MOSI", "CSI_D0", "USB_DM0"].filter((n) => allNamedNets.includes(n) && boardNets.has(n));
const coreRefs = ["U1", "CAM1", "LCD1", "ANT1", "U13", "U14"].filter((r) => allRefs.includes(r));

const lldChecks = [
  ["C01", "LLD", "LLD", "LLD 核心器件清单完整", "ref_exist", coreRefs.join(","), "", "error", "来自 ORIGIN_H3 原理图/BOM 提取"],
  ["C02", "LLD", "LLD", "LLD 电源轨清单完整", "net_exist", commonPower.join(","), "", "error", "电源轨需在 LLD 明确"],
  ["C03", "LLD", "LLD", "LLD 接口网络存在", "net_exist", ["USB_DM0", "USB_DP0", "CSI_D0", "LCD_SCL", "I2C0_SDA", "HTX0P"].filter((n) => allNamedNets.includes(n)).join(","), "", "warn", ""],
  ["C04", "LLD", "LLD", "人工复核电源树电压/上电时序", "manual", "", "VCC_5V→VCC_SYS_3V3→VCC_DRAM_1V5→VDD_CPUX_1V3", "warn", "结合原理图 03 POWER 人工确认"],
];
const schChecks = [
  ["C10", "原理图", "SCH", "原理图核心器件与 LLD 一致", "ref_exist", coreRefs.join(","), "", "error", ""],
  ["C11", "原理图", "SCH", "关键引脚网络与 LLD 一致", "pin_net", pairPick.map((p) => `${p.ref}.${p.pin}`).join(","), pairPick.map((p) => `${p.ref}.${p.pin}=${p.net}`).join("; "), "error", "从 ORIGIN_H3 实际引脚网络提取"],
  ["C12", "原理图", "SCH", "电源网络在原理图存在", "net_exist", commonPower.join(","), "", "error", ""],
  ["C13", "原理图", "SCH", "每个电源引脚附近有去耦电容", "decoupling", "", "按 LLD 电源网络查找 SCH 电容", "warn", ""],
  ["C14", "原理图", "SCH", "USB 封装与接口电路复核", "manual", "", "USB 封装有误（项目 README 已知问题）", "warn", "参考 README 硬件优化记录"],
  ["C15", "原理图", "SCH", "摄像头接口电路复核", "manual", "", "MIPI 摄像头接口电路有误（README 已知问题）", "warn", "参考 README 硬件优化记录"],
];
const brdChecks = [
  ["C20", "版图", "BRD", "板框已解析", "board_outline", "", "", "error", ""],
  ["C21", "版图", "BRD", "版图关键器件存在", "ref_exist", commonRefs.join(","), "", "error", ""],
  ["C22", "版图", "BRD", "版图关键网络存在", "net_exist", commonBoardNets.join(","), "", "warn", ""],
  ["C23", "版图", "BRD", "电源引脚去耦电容距离", "decoupling", "", "默认阈值 4000 板单位（约 0.04 in）", "warn", ""],
  ["C24", "版图", "BRD", "四层板 HDMI 等长/阻抗复核", "manual", "", "README：HDMI 未进行等长布线", "warn", "需 Allegro 等长/约束检查"],
  ["C25", "版图", "BRD", "MIC/音频走线包地复核", "manual", "", "README：MIC/音频输出走线未包地处理", "warn", "建议六层板改进"],
  ["C26", "版图", "BRD", "丝印 C44/C41 间距复核", "manual", "", "README：丝印 C44 和 C41 电容接触过近", "warn", "人工确认丝印间距"],
];
const checkSheets = [["LLD", lldChecks], ["SCH", schChecks], ["BRD", brdChecks]];
const checkWb = XLSX.utils.book_new();
for (const [name, rows] of checkSheets) {
  const ws = XLSX.utils.aoa_to_sheet([checkHeaders, ...rows]);
  ws["!cols"] = [{ wch: 6 }, { wch: 10 }, { wch: 8 }, { wch: 34 }, { wch: 14 }, { wch: 34 }, { wch: 34 }, { wch: 8 }, { wch: 34 }];
  XLSX.utils.book_append_sheet(checkWb, ws, name);
}
const checkXlsxPath = path.join(outDir, "ORIGIN_H3_Checklists.xlsx");
fs.writeFileSync(checkXlsxPath, XLSX.write(checkWb, { type: "buffer", bookType: "xlsx" }));

// Markdown 版（人类可读，可直接作为项目 Checklist 文档）
const md = ["# ORIGIN_H3 硬件设计 Checklist", "", "> 基于 `pcb_samples/Project_ORIGIN_H3-main` 的 ORIGIN_H3 设计构造；按 **① LLD → ② SCH（原理图）→ ③ BRD（版图）** 分阶段，每个阶段都伴随 Checklist。", ""];
for (const [name, rows] of checkSheets) {
  md.push(`## ${name} 阶段`, "", "| ID | 分类 | 检查项 | 规则 | 目标 | 期望 | 级别 | 备注 |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) md.push(`| ${r[0]} | ${r[1]} | ${r[3]} | ${r[4]} | ${r[5] || ""} | ${r[6] || ""} | ${r[7]} | ${r[8] || ""} |`);
  md.push("");
}
const checkMdPath = path.join(outDir, "ORIGIN_H3_Checklists.md");
fs.writeFileSync(checkMdPath, md.join("\n"));

const readme = `# pcb_samples 派生样例（ORIGIN_H3）

本目录的 LLD / Checklist 由脚本从只读样本 \`third-part/pcb_samples/Project_ORIGIN_H3-main/1_Hardware\` 构造，**不修改 third-part 原始文件**。

- \`ORIGIN_H3_LLD.xlsx\`：6 个 Sheet
  - Overview（6 个原理图页面/模块）
  - Components（${allRefs.length} 个器件：位号/类别/型号值/符号封装/PCB 封装/页面）
  - PowerRails（${powerNets.length} 条电源/地网络：电压/电源域/页面）
  - Pins（${pinNetMap.size} 条已命名网络引脚：位号/引脚/网络/封装/页面）
  - Interfaces（${allNamedNets.length} 条网络按接口归类）
  - Nets（${allNamedNets.length} 条命名网络汇总）
- \`ORIGIN_H3_Checklists.xlsx\`：按阶段分 Sheet（LLD / SCH / BRD），共 ${lldChecks.length + schChecks.length + brdChecks.length} 条检查项；含自动规则（ref_exist / net_exist / pin_net / decoupling / board_outline）与人工确认项（来自项目 README 的硬件优化记录）。
- \`ORIGIN_H3_Checklists.md\`：同内容的 Markdown 可读版。

重新生成：

\`\`\`bash
node scripts/gen-board-view-craft-pcb-samples.mjs
\`\`\`

已知口径说明：
- U1 在 OrCAD 中是多 Part 符号（9 个 Part，符号名 ALLWINNER_H3A..I），当前解析按合并口径处理，LLD 中标注了备注；PCB 封装采用 BOM 的 BGA347P0_65B14X14（放在“PCB封装”列，避免与当前符号封装口径冲突）。
- 当前 BRD 解析覆盖 ${brd?.board?.parts?.length || 0} 个器件（含板图/原理图坐标、焊盘、网络、过孔、铺铜与板框）；版图中 KEY / MIC / POWER / RESET / UBOOT 五个位号不带数字后缀，与 SCH/LLD 的 KEY1 / MIC1 / POWER1 / RESET1 / UBOOT1 存在命名差异，审查会如实提示，其余器件可逐项比对。
`;
fs.writeFileSync(path.join(outDir, "README.md"), readme);

console.log(JSON.stringify({
  outDir,
  lld: { path: lldPath, sheets: lldWb.SheetNames, rows: { Overview: overviewRows.length - 1, Components: componentsRows.length - 1, PowerRails: powerRows.length - 1, Pins: pinsRows.length - 1, Interfaces: interfaceRows.length - 1, Nets: netsRows.length - 1 } },
  checklist: { path: checkXlsxPath, md: checkMdPath, lld: lldChecks.length, sch: schChecks.length, brd: brdChecks.length },
}, null, 2));
