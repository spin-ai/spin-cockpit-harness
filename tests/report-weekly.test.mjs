/**
 * 周报导出：xlsx（SheetJS）/ eml（MIME + HTML）/ Markdown，模板取舍与文件名。
 * 只测纯函数，不落盘、不开对话框。
 */
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import AdmZip from "adm-zip";
import {
  REPORT_SHEET_NAME, REPORT_TEMPLATES, REPORT_TEMPLATE_LABEL, buildEml, buildHtmlReport, buildMarkdown,
  buildXlsxBuffer, encodeHeader, reportFileName, safeName,
} from "../electron/reports/weekly.mjs";
import { colName, createSheet, estimateLines, textWidth } from "../electron/reports/xlsx.mjs";
import { xlsxToHtml } from "../electron/xlsx-html.mjs";

const payload = {
  projectName: "spin-cockpit-harness",
  periodLabel: "本周 11-23 → 11-29",
  weekStartLabel: "11-23",
  weekEndLabel: "11-29",
  generatedLabel: "生成于 11-28 23:40",
  goal: "让一个项目跑完定义到复盘",
  oneLine: "2 条在实现；没有阻塞。",
  stats: [{ label: "需求", value: 36 }, { label: "缺口", value: 15 }],
  progress: [
    { key: "US-09", title: "拖卡片改状态", kind: "需求", status: "实现中", owner: "DE-B", note: "0/2 验收过", updatedLabel: "11-28 23:16" },
    { key: "TASK-01", title: "接 GitHub 任务源", kind: "任务", status: "进行中", owner: "SE", note: "—", updatedLabel: "11-28 20:02" },
  ],
  asks: [
    { key: "未派活", what: "15 条已批准的需求还没派活", owner: "PM", impact: "批准了但没人动手", need: "派给谁" },
    { key: "ISSUE-01", what: "拖动没有撤销", owner: "", impact: "状态会错", need: "加撤销" },
  ],
  milestones: [
    { name: "需求链可用", dateLabel: "11-18", statusLabel: "已完成" },
    { name: "ORCA 对照收口", dateLabel: "12-05", statusLabel: "进行中" },
  ],
  acceptance: [
    { key: "US-09", title: "拖卡片改状态", items: [{ text: "拖完顺序不变", done: true }, { text: "闸门拒绝时状态不动", done: false }] },
  ],
};

/* 文件名：路径分隔符 / 空白被换掉，扩展到项目名 */
assert.equal(safeName("spin cockpit/harness"), "spin-cockpit-harness");
assert.equal(safeName("   "), "project");
assert.equal(reportFileName(payload, "xlsx"), "spin-cockpit-harness-周报-11-23_11-29.xlsx");
assert.equal(reportFileName(payload, "eml"), "spin-cockpit-harness-周报-11-23_11-29.eml");

/* 中文按双宽算：不这么算，行高会低估一半，字被切掉 */
assert.equal(textWidth("US-09"), 5);
assert.equal(textWidth("需求"), 4);
assert.equal(textWidth("A需"), 3);
assert.ok(textWidth("15 条已批准的需求还没派活") > String("15 条已批准的需求还没派活").length, "中文要算双宽");
assert.equal(estimateLines("短", 20), 1);
assert.ok(estimateLines("拖卡片改状态，列表顺序不变", 10) >= 2, "10 个字宽放不下 8 个中文（16 宽）");

/* 单表：一份周报一张 sheet，分栏用行带出来 */
assert.deepEqual(REPORT_TEMPLATES, ["standard", "brief", "delivery"]);
assert.equal(REPORT_SHEET_NAME, "项目周报");
assert.equal(REPORT_TEMPLATE_LABEL.delivery, "交付验收");

/* 列名：0 → A、25 → Z、26 → AA */
assert.equal(colName(0), "A");
assert.equal(colName(25), "Z");
assert.equal(colName(26), "AA");

/** 把 xlsx 拆开，拿 sheet XML / styles XML 直接断言样式（SheetJS 读不出样式） */
function parts(buf) {
  const zip = new AdmZip(buf);
  return {
    sheet: zip.readAsText("xl/worksheets/sheet1.xml"),
    styles: zip.readAsText("xl/styles.xml"),
    wb: zip.readAsText("xl/workbook.xml"),
  };
}

const sectionNames = (rows) => rows.map((r) => String(r[0] ?? "")).filter((v) => ["一句话进展", "目标", "里程碑", "进展", "验收明细", "问题与求助"].includes(v));

for (const tpl of REPORT_TEMPLATES) {
  const buf = buildXlsxBuffer(payload, tpl);
  assert.ok(buf.length > 2500, `${tpl} 的 xlsx 太小`);
  assert.equal(buf.subarray(0, 2).toString(), "PK", `${tpl} 要是 zip 包`);
  const wb = XLSX.read(buf, { type: "buffer" });
  // 只要一张表
  assert.deepEqual(wb.SheetNames, [REPORT_SHEET_NAME], `${tpl} 应该是单 sheet`);
  const ws = wb.Sheets[REPORT_SHEET_NAME];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  const flat = rows.flat().join(" ");

  assert.ok(flat.includes("spin-cockpit-harness · 项目周报"), "标题行");
  assert.ok(flat.includes("本周 11-23 → 11-29"), "周期");
  assert.ok(flat.includes(REPORT_TEMPLATE_LABEL[tpl]), "模板名");
  assert.ok(flat.includes("本周 11-23 → 11-29"));
  assert.ok(flat.includes("36") && flat.includes("15"), "统计行");

  const secs = sectionNames(rows);
  assert.deepEqual(secs, tpl === "brief"
    ? ["一句话进展", "进展", "问题与求助"]
    : tpl === "delivery"
      ? ["一句话进展", "目标", "里程碑", "验收明细", "问题与求助"]
      : ["一句话进展", "目标", "里程碑", "进展", "问题与求助"], `${tpl} 的分栏不对`);

  if (tpl === "brief") assert.ok(!flat.includes("让一个项目跑完定义到复盘"), "精简版不带目标");
  else assert.ok(flat.includes("让一个项目跑完定义到复盘"), "标准/交付版带目标");
  if (tpl === "delivery") assert.ok(flat.includes("拖完顺序不变"), "交付版带验收明细");
  else assert.ok(flat.includes("拖卡片改状态"), "标准版带进展行");

  // 样式：标题 / 分栏 / 表头三档底色，细框线，关掉网格线
  const { sheet, styles, wb: workbook } = parts(buf);
  assert.ok(/<fills count="7">/.test(styles), "样式表要有 7 个 fill（标题 / 分栏 / 表头 / 统计块 / 斑马纹 / 默认）");
  assert.ok(/<fgColor rgb="FF1F1F1F"\/>/.test(styles), "标题带的深色底");
  assert.ok(/<fgColor rgb="FFE8E8E8"\/>/.test(styles), "分栏带的浅灰底");
  assert.ok(/<fgColor rgb="FFF1F1F1"\/>/.test(styles), "表头的底色");
  assert.ok(/<borders count="3">/.test(styles), "细框线");
  assert.ok((sheet.match(/<c [^>]*s="[1-7]"/g) || []).length > 10, "单元格要带样式（不是白板）");
  assert.ok(/showGridLines="0"/.test(sheet), "关网格线，只留自己画的框");
  assert.ok(/fitToPage="1"/.test(sheet), "打印缩到一页");
  assert.ok(/fitToHeight="1"/.test(sheet), "一页高（周报就是一页纸）");
  assert.ok(/<mergeCells count="\d+">/.test(sheet), "标题 / 段落 / 表格列跨度都要合并");
  assert.ok(/<sheet name="项目周报"/.test(workbook));

  // 合并必须落在有内容的格子上（以前合并落在空白格 → 表格右边缘断掉）
  const merges = (ws["!merges"] || []).map((m) => ({ s: m.s, e: m.e }));
  assert.ok(merges.some((m) => m.s.r === 0 && m.s.c === 0 && m.e.c === 6), "标题行整行合并");
  const tableMergeStarts = merges.filter((m) => m.e.c > m.s.c && m.s.r > 0);
  assert.ok(tableMergeStarts.length > 0, "表格里要有列跨度");
  for (const m of tableMergeStarts) {
    const anchor = ws[XLSX.utils.encode_cell(m.s)];
    assert.ok(anchor && String(anchor.v ?? "") !== "", `合并 ${XLSX.utils.encode_range(m)} 的起点不能是空单元格`);
  }

  // 数据行：手写行、问题行、空数据兜底都在
  assert.ok(flat.includes("US-09"), "进展数据");
  assert.ok(flat.includes("未派活"), "问题行");

  // 统计块：数字与标签两行
  const kpiRow = rows.find((r) => r[0] === "36" || r.includes("36"));
  assert.ok(kpiRow, "统计块要有数字行");
  assert.ok(/<fgColor rgb="FFFAFAFA"\/>/.test(styles), "统计块底色");

  // 里程碑时间轴：作为 PNG 浮在 A..最后一列（twoCellAnchor），不是一行文字
  const zip = new AdmZip(buf);
  const names = zip.getEntries().map((e) => e.entryName);
  const hasTimeline = tpl !== "brief";
  assert.equal(names.includes("xl/media/image1.png"), hasTimeline, `${tpl} 的时间轴图片`);
  if (hasTimeline) {
    const png = zip.readFile("xl/media/image1.png");
    assert.equal(png.subarray(1, 4).toString(), "PNG", "时间轴要真的是 PNG");
    assert.ok(png.readUInt32BE(16) > 800, "时间轴图要够宽（打印清楚）");
    const drawing = zip.readAsText("xl/drawings/drawing1.xml");
    assert.ok(/<xdr:twoCellAnchor/.test(drawing), "锚成两格，才贴齐表格右边缘");
    assert.ok(/r:embed="rId1"/.test(drawing));
    assert.ok(/<drawing [^>]*r:id="rId1"\/>/.test(sheet), "worksheet 要引用 drawing");
    const types = zip.readAsText("[Content_Types].xml");
    assert.ok(/Extension="png"/.test(types) && /drawing\+xml/.test(types));
  } else {
    assert.ok(!names.some((n) => /media\/image/.test(n)), "精简版不塞时间轴");
    assert.ok(!/里程碑/.test(flat), "精简版没有里程碑段");
  }
}

/* 行高：长中文说明要撑高，不能只有一行 */
const tall = createSheet({ widths: [10, 30, 10], sheetName: "H" });
tall.section("进展").table(["编号", "工作项", "说明"], [["US-1", "拖卡片改状态，列表顺序不变，闸门拒绝时状态不动", "这是一段挺长的中文说明，应该换行成两到三行"]]);
const tallSheetXml = new AdmZip(tall.toBuffer()).readAsText("xl/worksheets/sheet1.xml");
const bodyHt = Number((tallSheetXml.match(/<row r="3" ht="([\d.]+)"/) || [])[1] || 0);
assert.ok(bodyHt >= 28, `长中文行要撑高（实际 ${bodyHt}）`);

/* 空数据：只有表头，不是坏文件 */
const emptyBuf = buildXlsxBuffer({ projectName: "p" }, "brief");
const emptyWb = XLSX.read(emptyBuf, { type: "buffer" });
const emptyRows = XLSX.utils.sheet_to_json(emptyWb.Sheets[REPORT_SHEET_NAME], { header: 1 });
assert.ok(emptyRows.flat().includes("本周没有可写的进展"), "空进展给一句说明");

/* 单个 xlsx 写入器：标题 / 分栏 / 段落的合并与行高 */
const sheet = createSheet({ widths: [10, 20, 10], sheetName: "T" });
sheet.title("t").section("s").paragraph("p").table(["a", "b"], [["1", "2"]], { spans: [1, 2] });
const solo = sheet.toBuffer();
const soloWb = XLSX.read(solo, { type: "buffer" });
assert.deepEqual(soloWb.SheetNames, ["T"]);
const soloWs = soloWb.Sheets.T;
assert.equal(soloWs.A1.v, "t");
assert.equal(soloWs.A3.v, "p");
assert.equal(soloWs.A2.v, "s", "分栏标题按原样（不转大写）");
assert.equal(soloWs.A4.v, "a");
assert.equal(soloWs.B4.v, "b");
assert.equal(soloWs["!merges"].length, 5, "标题 / 分栏 / 段落整行合并 + 表头与数据行的 B:C 跨度");

/* 预览用矢量图：内联 SVG（点 / 线 / 文字都在，放大不糊） */
const svgHtml = buildHtmlReport(payload, "standard", { timeline: "svg" });
assert.ok(/<svg[^>]*viewBox="0 0 760 150"/.test(svgHtml), "里程碑要是内联 SVG");
assert.equal((svgHtml.match(/<circle/g) || []).length >= 2, true, "每个里程碑一个点（含进行中的光晕）");
assert.ok(/<line [^>]*stroke=/.test(svgHtml), "时间轴要有线");
assert.ok(svgHtml.includes("ORCA 对照收口"), "名字在 SVG 文字里");
assert.ok(svgHtml.includes("#B7791F"), "进行中用琥珀描边");
// 两端节点的文字不能越出画布
for (const m of svgHtml.matchAll(/<text x="([\d.]+)"[^>]*font-size="13"/g)) {
  const x = Number(m[1]);
  assert.ok(x >= 0 && x <= 760, `文字被推出画布：x=${x}`);
}
const tableHtml = buildHtmlReport(payload, "standard", { timeline: "table" });
assert.ok(!/<svg/.test(tableHtml) && /<table/.test(tableHtml), "默认仍是表格（最保险）");

/* 邮件：主题按 RFC 2047 编码；正文是 HTML 表格；X-Unsent 让 Outlook 当草稿 */
const eml = buildEml(payload, "standard");
const [head, ...bodyParts] = eml.split("\r\n\r\n");
assert.ok(head.includes("MIME-Version: 1.0"));
assert.ok(/Content-Type: multipart\/related/.test(head), "有里程碑 → multipart/related（PNG 内联）");
// 没有里程碑时退回单段 text/html，别塞空图
const emlPlain = buildEml({ ...payload, milestones: [] }, "brief");
assert.ok(emlPlain.includes("Content-Type: text/html; charset=utf-8"), "无图时就是单段 HTML");
assert.ok(!/multipart\/related/.test(emlPlain));
assert.ok(head.includes("X-Unsent: 1"), "Outlook 需要 X-Unsent 才是未发送草稿");
assert.ok(/^Subject: =\?UTF-8\?B\?/m.test(head), "中文主题必须编码");
assert.ok(!head.includes("Subject: [周报]"), "未编码的中文主题会乱码");
const decodedSubject = Buffer.from(head.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)[1], "base64").toString("utf8");
assert.ok(decodedSubject.includes("spin-cockpit-harness"));
assert.ok(decodedSubject.includes("11-23 → 11-29"));

const html = bodyParts.join("\r\n\r\n");
// 时间轴在邮件里走 CID 内联图（Outlook 不认 SVG）
assert.ok(/multipart\/related/.test(eml), "带图的邮件是 multipart/related");
assert.ok(/Content-ID: <weekly-timeline@cockpit>/.test(eml), "图片要有 Content-ID");
assert.ok(/Content-Type: image\/png/.test(eml), "PNG 作为第二段");
assert.ok(html.includes("cid:weekly-timeline@cockpit"), "正文引用 cid");
assert.ok(html.includes("<table"), "邮件正文要有表格");
assert.ok(html.includes("US-09"));
assert.ok(html.includes("拖卡片改状态"));
assert.ok(!/<script/i.test(html));
assert.ok(!/display:\s*flex/i.test(html), "Outlook 的 HTML 内核不认 flex");

/* 邮件正文：模板决定带不带目标 / 验收 */
assert.ok(buildHtmlReport(payload, "brief").includes("本周 11-23 → 11-29"));
assert.ok(!buildHtmlReport(payload, "brief").includes("<h3") || !buildHtmlReport(payload, "brief").includes("目标"));
assert.ok(buildHtmlReport(payload, "delivery").includes("验收明细"));
assert.ok(!buildHtmlReport(payload, "standard").includes("验收明细"));

/* 转义：标题里带尖括号不能变成标签 */
const evil = buildHtmlReport({ ...payload, oneLine: "<img src=x onerror=alert(1)>" }, "brief");
assert.ok(evil.includes("&lt;img"), "正文要转义");
assert.ok(!evil.includes("<img"), "不能把用户内容当 HTML");

/* 地址：有就给个 To，没有就不写这一行 */
assert.ok(buildEml(payload, "brief", { to: "pm@example.com" }).includes("To: pm@example.com"));
assert.ok(!buildEml(payload, "brief").includes("To: "));

/* Markdown：按模板取舍，表格行数与数据一致 */
const mdStandard = buildMarkdown(payload, "standard");
assert.ok(mdStandard.startsWith("# spin-cockpit-harness · 项目周报"));
assert.ok(mdStandard.includes("| US-09 |"));
assert.ok(mdStandard.includes("## 里程碑"));
assert.ok(mdStandard.includes("## 问题与求助"));
const mdBrief = buildMarkdown(payload, "brief");
assert.ok(!mdBrief.includes("## 里程碑"), "精简模板不带里程碑");
assert.ok(mdBrief.includes("## 进展"));
const mdDelivery = buildMarkdown(payload, "delivery");
assert.ok(mdDelivery.includes("## 验收明细"));
assert.ok(mdDelivery.includes("拖完顺序不变"));

/* 标题编码：纯 ASCII 不加壳 */
assert.equal(encodeHeader("weekly report"), "weekly report");
assert.equal(encodeHeader(""), "");

console.log("report weekly: passed");

/* 工作簿预览：xlsx → 带样式的 HTML（字体 / 底色 / 边框 / 合并 / 图片都要在） */
const previewBuf = buildXlsxBuffer(payload, "standard");
const preview = xlsxToHtml(previewBuf, { maxRows: 200, maxCols: 40 });
assert.ok(preview.html.includes("spin-cockpit-harness · 项目周报"), "标题");
assert.ok(preview.html.includes("本周 11-23 → 11-29"), "周期");
assert.ok(preview.html.includes("拖卡片改状态"), "表格内容");
assert.ok(/<colgroup><col style="width:\d+px">/.test(preview.html), "列宽");
assert.ok(/background:#1F1F1F/.test(preview.html), "标题带底色");
assert.ok(/background:#E8E8E8/.test(preview.html), "分栏带底色");
assert.ok(/font-weight:600/.test(preview.html), "粗体");
assert.ok(/border-(top|bottom|left|right):/.test(preview.html), "框线");
assert.ok(/colspan="/.test(preview.html), "合并单元格");
assert.ok(/<img src="data:image\/png;base64,/.test(preview.html), "时间轴图片要内联进来");
assert.ok(!/<script/i.test(preview.html), "预览里不放脚本");

/* 中文要按真字体渲染：样式里给字号（pt → px），别只剩默认 */
assert.ok(/font-size:\d+px/.test(preview.html), "字号要带出来");

/* Excel 自己写的文件（sharedStrings + 富文本）也能读 */
const xlsxMod = XLSX;
const book = xlsxMod.utils.book_new();
xlsxMod.utils.book_append_sheet(book, xlsxMod.utils.aoa_to_sheet([["项目", "状态"], ["A", "进行中"]]), "S");
const shared = xlsxToHtml(xlsxMod.write(book, { type: "buffer", bookType: "xlsx" }));
assert.ok(shared.html.includes("进行中"), "sharedStrings 路径");
assert.ok(shared.sheets >= 1);

console.log("xlsx → html: passed");
