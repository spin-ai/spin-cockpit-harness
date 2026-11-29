/**
 * 周报里的里程碑时间轴：画成 PNG 嵌进 XLSX（Excel 里没法用 CSS 画点线，用图最稳）。
 *
 * 中性色，和项目页的横向时间轴一致：已完成实心、进行中琥珀描边、未开始空心、逾期红字。
 * 2× 分辨率，打印时也清楚。
 */
import { createCanvas } from "@napi-rs/canvas";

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
