/**
 * 周报导出：把项目页「汇总」那一屏变成能发出去的东西。
 *
 * 只做格式化，不做取数——数据由渲染层按当前模板算好传进来（同一份数据渲染也在用，
 * 避免「页面上一套、导出里另一套」）。见 src/components/ProjectHome.tsx 的 SummaryPane。
 *
 * 两种出口：
 * - XLSX（`xlsx`，SheetJS）：概览 / 进展 / 问题 / 里程碑 / 验收，按模板取舍
 * - Outlook 邮件（.eml，MIME + HTML 表格）：`X-Unsent: 1` 让它以「未发送」草稿打开
 */
import { createSheet } from "./xlsx.mjs";
import { renderTimelinePng, renderTimelineSvg } from "./timeline.mjs";

/** standard = 完整周报；brief = 只要进展与问题；delivery = 交付验收，多一张验收明细 */
export const REPORT_TEMPLATES = ["standard", "brief", "delivery"];
export const REPORT_TEMPLATE_LABEL = {
  standard: "标准周报",
  brief: "精简周报",
  delivery: "交付验收",
};

const TPL = (t) => (REPORT_TEMPLATES.includes(t) ? t : "standard");

const s = (v) => (v == null ? "" : String(v));

/** 文件名里的项目名/别名：去掉路径分隔符与空白，限长 */
export function safeName(value, fallback = "project") {
  const cleaned = s(value).replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return cleaned || fallback;
}

export function reportFileName(payload, ext) {
  const project = safeName(payload?.projectName);
  const range = `${safeName(payload?.weekStartLabel, "week")}_${safeName(payload?.weekEndLabel, "week")}`;
  return `${project}-周报-${range}.${ext}`;
}

/** 单表：一份周报一张 sheet，按段落排下去（不再拆概览 / 进展 / 里程碑多张表） */
export const REPORT_SHEET_NAME = "项目周报";

const PROGRESS_HEAD = ["编号", "工作项", "类型", "状态", "负责人", "说明", "更新"];
const ASK_HEAD = ["编号", "问题", "责任人", "影响", "需要你"];
const ACC_HEAD = ["需求", "验收判据", "是否完成"];
const MS_HEAD = ["日期", "里程碑", "状态"];

function progressRows(payload) {
  return (payload?.progress || []).map((r) => [s(r.key) || "—", s(r.title), s(r.kind), s(r.status), s(r.owner), s(r.note), s(r.updatedLabel)]);
}
function askRows(payload) {
  return (payload?.asks || []).map((a) => [s(a.key) || "—", s(a.what), s(a.owner) || "未指派", s(a.impact), s(a.need)]);
}
function milestoneRows(payload) {
  return (payload?.milestones || []).map((m) => [s(m.dateLabel), s(m.name), s(m.statusLabel)]);
}
function acceptanceRows(payload) {
  return (payload?.acceptance || []).flatMap((req) =>
    (req.items || []).map((it) => [s(req.key) + " " + s(req.title), s(it.text), it.done ? "已完成" : "未完成"]),
  );
}

/**
 * 单 sheet 的周报：标题带 → meta → 各段落（分栏带 + 段落框 / 表格 + 细框线）。
 * 列宽固定 7 列，表格用 spans 铺满，打印时横向缩放一页宽。
 */
export function buildXlsxBuffer(payload, template = "standard") {
  const t = TPL(template);
  const sheet = createSheet({ widths: [12, 26, 10, 10, 12, 38, 13], sheetName: REPORT_SHEET_NAME });

  // 标题带 → 周期 / 模板 → 统计块
  sheet.title(`${s(payload?.projectName)} · 项目周报`);
  sheet.meta(`${s(payload?.periodLabel)} · ${s(payload?.generatedLabel)} · 模板：${REPORT_TEMPLATE_LABEL[t]}`);
  const stats = (payload?.stats || []).slice(0, 4).map((st) => ({ label: s(st.label), value: s(st.value) }));
  if (stats.length) {
    sheet.spacer(4);
    sheet.kpis(stats);
  }
  sheet.spacer(6);

  sheet.section("一句话进展");
  sheet.paragraph(payload?.oneLine);

  if (t !== "brief") {
    sheet.spacer();
    sheet.section("目标");
    sheet.paragraph(payload?.goal, { empty: "还没有写目标" });

    sheet.spacer();
    sheet.section("里程碑");
    const ms = (payload?.milestones || []).slice(0, 6);
    if (ms.length) {
      sheet.image(renderTimelinePng(ms), { widthPx: sheet.contentWidthPx() });
    } else {
      sheet.paragraph("", { empty: "还没有里程碑" });
    }
  }

  if (t === "delivery") {
    sheet.spacer();
    sheet.section("验收明细");
    sheet.table(ACC_HEAD, acceptanceRows(payload), { spans: [2, 3, 2], emptyText: "没有验收判据" });
  } else {
    sheet.spacer();
    sheet.section("进展");
    sheet.table(PROGRESS_HEAD, progressRows(payload), { spans: [1, 2, 1, 1, 1, 1, 1], emptyText: "本周没有可写的进展" });
  }

  sheet.spacer();
  sheet.section("问题与求助");
  sheet.table(ASK_HEAD, askRows(payload), { spans: [1, 2, 1, 1, 2], emptyText: "没有需要你处理的问题" });

  sheet.blank();
  sheet.meta("由 Cockpit Harness 导出 · 手写的内容以项目页「汇总」为准");
  return sheet.toBuffer();
}

const esc = (v) => s(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Outlook 打开 .eml 时用的是 Word 的 HTML 内核：只用表格 + 内联样式，别用 flex/grid */
function table(head, rows, empty = "—") {
  const body = rows.length ? rows : [[empty]];
  return `<table cellpadding="6" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;font-size:12px;font-family:-apple-system,'Segoe UI','PingFang SC',sans-serif">`
    + `<thead><tr>${head.map((h) => `<th align="left" style="border-bottom:1px solid #d8d8d8;padding:6px;font-weight:600;color:#444">${esc(h)}</th>`).join("")}</tr></thead>`
    + `<tbody>${body.map((cells) => `<tr>${(Array.isArray(cells) ? cells : [cells]).map((c) => `<td style="border-bottom:1px solid #eee;padding:6px;vertical-align:top;color:#222">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>`
    + `</table>`;
}

/**
 * 邮件正文（HTML）：窄栏、表格、无脚本，Outlook 与手机都能读。
 * 里程碑的形态：
 * - `table`（默认，最保险）
 * - `svg`：内联矢量图（预览 / 现代邮件客户端都清楚）
 * - `cid`：内联 PNG（Outlook 只认图片，eml 走这条）
 */
export function buildHtmlReport(payload, template = "standard", { timeline = "table", cidName = "weekly-timeline@cockpit" } = {}) {
  const t = TPL(template);
  const parts = [];
  const h = (text) => `<h3 style="margin:20px 0 8px;font-size:13px;color:#111;font-family:-apple-system,'Segoe UI','PingFang SC',sans-serif">${esc(text)}</h3>`;
  parts.push(`<div style="max-width:760px;font-family:-apple-system,'Segoe UI','PingFang SC',sans-serif;color:#222">`);
  parts.push(`<p style="margin:0 0 4px;font-size:12px;color:#666">${esc(payload?.projectName)} · 项目周报 · ${esc(payload?.periodLabel)}</p>`);
  parts.push(`<h2 style="margin:0 0 12px;font-size:18px;color:#111">${esc(payload?.projectName)}</h2>`);
  parts.push(`<p style="margin:0;font-size:13px;line-height:1.7">${esc(payload?.oneLine)}</p>`);
  if (t !== "brief") {
    parts.push(h("目标"));
    parts.push(`<p style="margin:0;font-size:13px;line-height:1.7">${esc(payload?.goal) || "还没有写目标"}</p>`);
    parts.push(h("里程碑"));
    const ms = (payload?.milestones || []).slice(0, 6);
    if (!ms.length) {
      parts.push(`<p style="margin:0;font-size:13px;color:#888">还没有里程碑</p>`);
    } else if (timeline === "svg") {
      parts.push(`<div style="margin:4px 0 12px">${renderTimelineSvg(ms)}</div>`);
    } else if (timeline === "cid") {
      parts.push(`<p style="margin:4px 0 12px"><img src="cid:${esc(cidName)}" width="700" alt="里程碑时间轴" style="display:block;width:100%;max-width:700px;border:0"></p>`);
    } else {
      parts.push(table(MS_HEAD, milestoneRows(payload), "还没有里程碑"));
    }
  }
  if (t === "delivery") {
    parts.push(h("验收明细"));
    parts.push(table(ACC_HEAD, acceptanceRows(payload), "没有验收判据"));
  } else {
    parts.push(h("进展"));
    parts.push(table(PROGRESS_HEAD, progressRows(payload), "本周没有可写的进展"));
  }
  parts.push(h("问题与求助"));
  parts.push(table(ASK_HEAD, askRows(payload), "没有需要你处理的问题"));
  parts.push(`<p style="margin:20px 0 0;font-size:11px;color:#888">${esc(payload?.generatedLabel)} 由 Cockpit Harness 导出 · 模板：${esc(REPORT_TEMPLATE_LABEL[t])}</p>`);
  parts.push("</div>");
  return parts.join("\n");
}

/** RFC 2047：中文主题要编码，否则 Outlook 里是一串乱码 */
export function encodeHeader(value) {
  const text = s(value);
  if (!text) return "";
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

const CRLF = "\r\n";

/** .eml：Outlook / Apple Mail 双击即以「未发送」消息打开（时间轴走 CID 内联图，Outlook 才显示） */
export function buildEml(payload, template = "standard", { to = "" } = {}) {
  const t = TPL(template);
  const subject = `[周报] ${s(payload?.projectName)} · ${s(payload?.periodLabel)}`;
  const ms = (payload?.milestones || []).slice(0, 6);
  const withImage = t !== "brief" && ms.length > 0;
  const cidName = "weekly-timeline@cockpit";
  const html = buildHtmlReport(payload, t, { timeline: withImage ? "cid" : "table", cidName });
  const boundary = "----cockpit-weekly-report";
  const headers = [
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    to ? `To: ${s(to)}` : "",
    "MIME-Version: 1.0",
    withImage
      ? `Content-Type: multipart/related; type="text/html"; boundary="${boundary}"`
      : "Content-Type: text/html; charset=utf-8",
    ...(withImage ? [] : ["Content-Transfer-Encoding: 8bit"]),
    "X-Unsent: 1",
  ].filter(Boolean);

  if (!withImage) return headers.join(CRLF) + CRLF + CRLF + html + CRLF;

  const png = renderTimelinePng(ms);
  const b64 = png.toString("base64").replace(/(.{76})/g, "$1" + CRLF);
  const parts = [
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    html,
    `--${boundary}`,
    'Content-Type: image/png; name="timeline.png"',
    "Content-Transfer-Encoding: base64",
    `Content-ID: <${cidName}>`,
    'Content-Disposition: inline; filename="timeline.png"',
    "",
    b64,
    `--${boundary}--`,
    "",
  ];
  return headers.join(CRLF) + CRLF + CRLF + parts.join(CRLF) + CRLF;
}

/** Markdown：贴到群里 / issue 里（保留原有的复制能力，只是不再是主按钮） */
export function buildMarkdown(payload, template = "standard") {
  const t = TPL(template);
  const line = (cells) => `| ${cells.map((c) => s(c).replace(/\|/g, "\\|")).join(" | ")} |`;
  const out = [`# ${s(payload?.projectName)} · 项目周报`, s(payload?.periodLabel), ""];
  out.push("## 一句话进展", s(payload?.oneLine), "");
  if (t !== "brief") {
    out.push("## 目标", s(payload?.goal) || "_还没写目标_", "");
    out.push("## 里程碑", ...(milestoneRows(payload).length
      ? milestoneRows(payload).map(([date, name, status]) => `- ${date} ${name}（${status}）`)
      : ["_还没有里程碑_"]), "");
  }
  if (t === "delivery") {
    out.push("## 验收明细", line(ACC_HEAD), line(ACC_HEAD.map(() => "---")), ...acceptanceRows(payload).map(line), "");
  } else {
    out.push("## 进展", line(PROGRESS_HEAD), line(PROGRESS_HEAD.map(() => "---")), ...progressRows(payload).map(line), "");
  }
  out.push("## 问题与求助");
  out.push(...(askRows(payload).length
    ? [line(ASK_HEAD), line(ASK_HEAD.map(() => "---")), ...askRows(payload).map(line)]
    : ["没有需要你处理的问题。"]));
  return out.join("\n");
}
