/**
 * 周报里的里程碑时间轴：画成 PNG 嵌进 XLSX（Excel 里没法用 CSS 画点线，用图最稳）。
 *
 * 中性色，和项目页的横向时间轴一致：已完成实心、进行中琥珀描边、未开始空心、逾期红字。
 * 2× 分辨率，打印时也清楚。
 */
import { createCanvas } from "@napi-rs/canvas";
import { textWidth } from "./xlsx.mjs";

const W = 2400;
const H = 380;
const PAD_X = 150;
const LINE_Y = 150;

const COLORS = {
  ink: "#1F1F1F",
  mid: "#6B7280",
  faint: "#9CA3AF",
  line: "#D9D9D9",
  amber: "#B7791F",
  red: "#B42318",
};

const FONT = '"PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif';

/** 把一段长名字切成最多两行（中文按字宽，英文按词） */
function wrap(ctx, text, maxWidth, maxLines = 2) {
  const chars = [...String(text || "")];
  const lines = [];
  let cur = "";
  for (const ch of chars) {
    const next = cur + ch;
    if (ctx.measureText(next).width > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length === maxLines) break;
    } else {
      cur = next;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (!lines.length) return [""];
  // 最后一行放不下就加省略号
  const rest = chars.slice(lines.join("").length).join("");
  if (rest) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

/**
 * @param {{name: string, dateLabel: string, statusLabel: string}[]} milestones 按日期排好的
 * @returns {Buffer} PNG
 */
export function renderTimelinePng(milestones = []) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, W, H);

  const items = (milestones || []).slice(0, 6);
  if (!items.length) {
    ctx.fillStyle = COLORS.faint;
    ctx.font = `400 34px ${FONT}`;
    ctx.fillText("还没有里程碑", PAD_X, LINE_Y + 12);
    return canvas.toBuffer("image/png");
  }

  // 底线
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(PAD_X, LINE_Y);
  ctx.lineTo(W - PAD_X, LINE_Y);
  ctx.stroke();

  const n = items.length;
  const step = n > 1 ? (W - PAD_X * 2) / (n - 1) : 0;
  const nodeX = (i) => (n > 1 ? PAD_X + step * i : W / 2);

  items.forEach((m, i) => {
    const x = nodeX(i);
    const status = String(m.statusLabel || "");
    const late = status.includes("逾期");
    const done = status.includes("已完成");
    const doing = status.includes("进行中");
    const radius = 13;

    // 点：已完成实心、进行中琥珀描边（外圈浅晕）、未开始空心
    if (doing) {
      ctx.beginPath();
      ctx.arc(x, LINE_Y, radius + 9, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(183,121,31,0.10)";
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, LINE_Y, done ? radius + 2 : radius, 0, Math.PI * 2);
    if (done) {
      ctx.fillStyle = COLORS.ink;
      ctx.fill();
    } else {
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.strokeStyle = late ? COLORS.red : doing ? COLORS.amber : COLORS.line;
      ctx.lineWidth = doing || late ? 3.5 : 3;
      ctx.stroke();
    }

    // 日期在线上方
    ctx.textAlign = "center";
    ctx.fillStyle = COLORS.mid;
    ctx.font = `500 30px ${FONT}`;
    ctx.fillText(String(m.dateLabel || ""), x, LINE_Y - 38);

    // 名字在线下方（最多两行）
    ctx.fillStyle = COLORS.ink;
    ctx.font = `600 34px ${FONT}`;
    const maxWidth = Math.min(step ? step - 50 : W - PAD_X * 2, 520);
    const lines = wrap(ctx, m.name, Math.max(160, maxWidth), 2);
    lines.forEach((line, idx) => ctx.fillText(line, x, LINE_Y + 66 + idx * 40));

    // 状态
    if (status) {
      ctx.fillStyle = late ? COLORS.red : doing ? COLORS.amber : COLORS.faint;
      ctx.font = `400 26px ${FONT}`;
      ctx.fillText(status, x, LINE_Y + 66 + lines.length * 40 + 12);
    }
  });

  return canvas.toBuffer("image/png");
}

/* ── 矢量版（预览 / 邮件用）─────────────────────────────────────
 * 和上面 canvas 版同一套规则：完成的实心、进行中琥珀描边、逾期红、未开始空心；
 * 日期在上、名字在下（最多两行）、状态再下一行。SVG 里全是文字和形状，放大不糊。
 */
const SVG_W = 760;
const SVG_H = 150;
const SVG_PAD = 40;
const SVG_LINE_Y = 46;

const escXml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 13px 字体下大概多宽（中文按 13、ASCII 按 7） */
const approxWidth = (text) => textWidth(text) * 6.6;

function wrapLines(text, maxWidth) {
  const chars = [...String(text || "")];
  const lines = [];
  let cur = "";
  for (const ch of chars) {
    const next = cur + ch;
    if (approxWidth(next) > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length === 2) break;
    } else {
      cur = next;
    }
  }
  if (cur && lines.length < 2) lines.push(cur);
  const used = lines.join("").length;
  if (used < chars.length && lines.length) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && approxWidth(last + "…") > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = last + "…";
  }
  return lines.length ? lines : [""];
}

/**
 * 里程碑时间轴（SVG，矢量）。邮件里当内联 SVG 用；预览也用它。
 * @param {{name: string, dateLabel: string, statusLabel: string}[]} items
 */
export function renderTimelineSvg(items = []) {
  const list = (items || []).slice(0, 6);
  const FONT = "-apple-system,'PingFang SC','Segoe UI',sans-serif";
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ${SVG_W} ${SVG_H}" role="img" aria-label="里程碑时间轴" style="display:block;max-width:100%">`,
    `<title>里程碑时间轴</title>`,
    `<rect width="${SVG_W}" height="${SVG_H}" fill="#ffffff"/>`,
  ];
  if (!list.length) {
    out.push(`<text x="${SVG_PAD}" y="${SVG_LINE_Y + 8}" font-family="${FONT}" font-size="13" fill="${COLORS.faint}">还没有里程碑</text>`);
    out.push("</svg>");
    return out.join("");
  }
  const n = list.length;
  const step = n > 1 ? (SVG_W - SVG_PAD * 2) / (n - 1) : 0;
  out.push(`<line x1="${SVG_PAD}" y1="${SVG_LINE_Y}" x2="${SVG_W - SVG_PAD}" y2="${SVG_LINE_Y}" stroke="${COLORS.line}" stroke-width="1.5"/>`);

  list.forEach((m, i) => {
    const status = String(m.statusLabel || "");
    const late = status.includes("逾期");
    const done = status.includes("已完成");
    const doing = status.includes("进行中");
    const cx = n > 1 ? SVG_PAD + step * i : SVG_W / 2;
    const r = 6;

    if (doing) out.push(`<circle cx="${cx}" cy="${SVG_LINE_Y}" r="${r + 5}" fill="#B7791F" fill-opacity="0.12"/>`);
    if (done) {
      out.push(`<circle cx="${cx}" cy="${SVG_LINE_Y}" r="${r}" fill="${COLORS.ink}"/>`);
    } else {
      out.push(`<circle cx="${cx}" cy="${SVG_LINE_Y}" r="${r}" fill="#ffffff" stroke="${late ? COLORS.red : doing ? COLORS.amber : COLORS.line}" stroke-width="${doing || late ? 2 : 1.5}"/>`);
    }

    out.push(`<text x="${cx}" y="${SVG_LINE_Y - 16}" text-anchor="middle" font-family="${FONT}" font-size="12" fill="${COLORS.mid}">${escXml(m.dateLabel)}</text>`);

    const maxWidth = Math.max(120, Math.min(step ? step - 24 : SVG_W - SVG_PAD * 2, 200));
    const lines = wrapLines(m.name, maxWidth);
    // 两端节点：文字压回画布内，别被裁掉
    const half = Math.max(...lines.map((l) => approxWidth(l)), approxWidth(status)) / 2 + 6;
    const labelX = Math.min(Math.max(cx, half), SVG_W - half);
    lines.forEach((line, idx) => {
      out.push(`<text x="${labelX}" y="${SVG_LINE_Y + 24 + idx * 16}" text-anchor="middle" font-family="${FONT}" font-size="13" font-weight="600" fill="${COLORS.ink}">${escXml(line)}</text>`);
    });
    if (status) {
      out.push(`<text x="${labelX}" y="${SVG_LINE_Y + 24 + lines.length * 16 + 12}" text-anchor="middle" font-family="${FONT}" font-size="11.5" fill="${late ? COLORS.red : doing ? COLORS.amber : COLORS.faint}">${escXml(status)}</text>`);
    }
  });

  out.push("</svg>");
  return out.join("");
}
