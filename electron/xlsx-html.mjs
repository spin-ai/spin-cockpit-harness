/**
 * XLSX → HTML（带样式）：给应用内的「工作簿预览」用。
 *
 * 为什么不用 `xlsx` 读：SheetJS 社区版 read 出来的 `cell.s` 只有填充，字体 / 边框 / 对齐全丢，
 * 预览就成了白板。这里直接解包读 OOXML（styles.xml + sheet xml + sharedStrings），
 * 按 cellXfs 把字体 / 底色 / 边框 / 对齐还原成内联样式——跟我们自己写文件时的模型对称。
 */
import AdmZip from "adm-zip";

const esc = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const num = (v) => {
  const n = Number(String(v ?? "").trim());
  return Number.isFinite(n) ? n : 0;
};

/** 取第一个标签的属性表（自己拼的小解析够用，避免引第三方 XML 库） */
function attrs(text) {
  const out = {};
  for (const m of String(text).matchAll(/([\w:]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** `<si>` / `<is>` 里可能有多段富文本 run */
function textOf(xml) {
  if (!xml) return "";
  const runs = [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]);
  const raw = runs.length ? runs.join("") : String(xml).replace(/<[^>]+>/g, "");
  return raw
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

/** styles.xml → { fonts, fills, borders, xfs } */
function readStyles(xml) {
  const block = (tag) => {
    const start = xml.indexOf(`<${tag}`);
    if (start < 0) return [];
    const end = xml.indexOf(`</${tag}>`, start);
    const body = xml.slice(start, end < 0 ? undefined : end);
    return [...body.matchAll(new RegExp(`<${tag.replace(/s$/, "")}(?:\\s[^>]*)?>[\\s\\S]*?</${tag.replace(/s$/, "")}>`, "g"))].map((m) => m[0]);
  };
  void block;

  const section = (name) => {
    const start = xml.indexOf(`<${name}`);
    if (start < 0) return "";
    const end = xml.indexOf(`</${name}>`, start);
    return xml.slice(start, end < 0 ? xml.length : end);
  };

  const fonts = [...section("fonts").matchAll(/<font>([\s\S]*?)<\/font>/g)].map((m) => {
    const body = m[1];
    const color = (body.match(/<color[^>]*rgb="([0-9A-Fa-f]{6,8})"/) || [])[1] || "";
    const sz = (body.match(/<sz val="([\d.]+)"/) || [])[1] || "";
    return {
      bold: /<b\s*\/>|<b>/.test(body),
      italic: /<i\s*\/>|<i>/.test(body),
      underline: /<u\s*\/>|<u>/.test(body),
      color: color ? `#${color.slice(-6)}` : "",
      size: sz ? Number(sz) : 0,
    };
  });

  const fills = [...section("fills").matchAll(/<fill>([\s\S]*?)<\/fill>/g)].map((m) => {
    const body = m[1];
    if (/patternType="none"/.test(body)) return "";
    const rgb = (body.match(/<fgColor[^>]*rgb="([0-9A-Fa-f]{6,8})"/) || [])[1];
    return rgb ? `#${rgb.slice(-6)}` : "";
  });

  const borders = [...section("borders").matchAll(/<border(?:\s[^>]*)?>([\s\S]*?)<\/border>/g)].map((m) => {
    const body = m[1];
    const side = (name) => {
      const mm = body.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
      if (!mm) return "";
      const style = (mm[0].match(/style="([\w]+)"/) || [])[1];
      if (!style || style === "none") return "";
      const rgb = (mm[1].match(/<color[^>]*rgb="([0-9A-Fa-f]{6,8})"/) || [])[1];
      return `${style === "medium" ? 2 : 1}px solid ${rgb ? `#${rgb.slice(-6)}` : "#d9d9d9"}`;
    };
    return { left: side("left"), right: side("right"), top: side("top"), bottom: side("bottom") };
  });

  const xfs = [...section("cellXfs").matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)].map((m) => {
    const a = attrs(m[1] || "");
    const inner = m[2] || "";
    const align = (inner.match(/<alignment([^>]*)\/>/) || [])[1] || "";
    const aa = attrs(align);
    return {
      fontId: num(a.fontId),
      fillId: num(a.fillId),
      borderId: num(a.borderId),
      numFmtId: num(a.numFmtId),
      horizontal: aa.horizontal || "",
      vertical: aa.vertical || "",
      wrap: aa.wrapText === "1",
      indent: num(aa.indent),
    };
  });

  return { fonts, fills, borders, xfs };
}

const BORDER_SIDE = (b, side) => (b ? b[side] || "" : "");

/** 数字格式是不是日期（够用的判断：内置 id + 自定义格式里的 y/m/d） */
function looksLikeDate(numFmtId, customFormats) {
  if ([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57].includes(numFmtId)) return true;
  const code = customFormats[numFmtId];
  return !!code && /[ymd]/i.test(code) && !/^[^ymd]*$/.test(code);
}

function serialToDate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * @param {Buffer} buffer xlsx 文件内容
 * @param {{ maxRows?: number, maxCols?: number }} opts
 * @returns {{ html: string, kind: string, sheets: number, truncated: boolean }}
 */
export function xlsxToHtml(buffer, { maxRows = 300, maxCols = 40 } = {}) {
  const zip = new AdmZip(buffer);
  const readText = (name) => {
    const entry = zip.getEntry(name);
    return entry ? zip.readAsText(entry) : "";
  };

  const sharedXml = readText("xl/sharedStrings.xml");
  const shared = sharedXml
    ? [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];

  const styles = readStyles(readText("xl/styles.xml"));
  const customFormats = {};
  const numFmts = readText("xl/styles.xml").match(/<numFmts[\s\S]*?<\/numFmts>/);
  if (numFmts) {
    for (const m of numFmts[0].matchAll(/<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
      customFormats[Number(m[1])] = m[2].replace(/&quot;/g, '"');
    }
  }

  // 图片（drawings）：按锚点把图片塞进对应的格子里，周报的时间轴就靠这个
  const imagesByCell = new Map();
  const drawingXml = readText("xl/drawings/drawing1.xml");
  if (drawingXml) {
    const relsXml = readText("xl/drawings/_rels/drawing1.xml.rels");
    const relTarget = {};
    for (const m of relsXml.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
      relTarget[m[1]] = m[2].replace(/^\.\.\//, "xl/");
    }
    const anchors = [...drawingXml.matchAll(/<xdr:(oneCellAnchor|twoCellAnchor)[\s\S]*?<\/xdr:\1>/g)].map((m) => m[0]);
    for (const block of anchors) {
      const fromCol = num((block.match(/<xdr:from>[\s\S]*?<xdr:col>(\d+)<\/xdr:col>/) || [])[1]);
      const fromRow = num((block.match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/) || [])[1]);
      const toCol = (block.match(/<xdr:to>[\s\S]*?<xdr:col>(\d+)<\/xdr:col>/) || [])[1];
      const toRow = (block.match(/<xdr:to>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/) || [])[1];
      const extCx = num((block.match(/<xdr:ext cx="(\d+)"/) || [])[1]);
      const extCy = num((block.match(/<xdr:ext cy="(\d+)"/) || [])[1]);
      const embed = (block.match(/r:embed="([^"]+)"/) || [])[1];
      const target = embed ? relTarget[embed] : "";
      const entry = target ? zip.getEntry(target) : null;
      if (!entry) continue;
      const ext = (target.split(".").pop() || "png").toLowerCase();
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "svg" ? "image/svg+xml" : "image/png";
      const dataUri = `data:${mime};base64,${zip.readFile(entry).toString("base64")}`;
      imagesByCell.set(`${fromRow + 1}:${fromCol}`, {
        dataUri,
        colSpan: toCol != null ? Math.max(1, num(toCol) - fromCol) : 1,
        widthPx: extCx ? Math.round(extCx / 9525) : 0,
        heightPx: extCy ? Math.round(extCy / 9525) : 0,
        rowSpan: toRow != null ? Math.max(1, num(toRow) - fromRow) : 1,
      });
    }
  }

  const workbookXml = readText("xl/workbook.xml");
  const sheetNames = [...workbookXml.matchAll(/<sheet[^>]*name="([^"]*)"/g)].map((m) => m[1]
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'));

  const sheetEntries = zip.getEntries()
    .map((e) => e.entryName)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml/)[1]) - Number(b.match(/(\d+)\.xml/)[1]));

  if (!sheetEntries.length) return { html: "<p>（空工作簿）</p>", kind: "excel", sheets: 0, truncated: false };

  let truncated = false;
  const parts = [];
  sheetEntries.slice(0, 4).forEach((entry, sheetIndex) => {
    const xml = readText(entry);
    const name = sheetNames[sheetIndex] || `Sheet${sheetIndex + 1}`;

    // 列宽（字符 → px 近似）
    const cols = [...xml.matchAll(/<col\b([^>]*)\/>/g)].map((m) => attrs(m[1]));
    const colWidths = [];
    for (const c of cols) {
      const width = num(c.width) || 8.43;
      for (let i = num(c.min); i <= Math.min(num(c.max), maxCols); i += 1) colWidths[i - 1] = Math.round(width * 7 + 5);
    }

    const merges = [];
    const mergeXml = (xml.match(/<mergeCells[\s\S]*?<\/mergeCells>/) || [""])[0];
    const covered = new Set();
    for (const m of mergeXml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
      const [, c1, r1, c2, r2] = m;
      const toNum = (letters) => [...letters].reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
      const sc = toNum(c1); const ec = toNum(c2); const sr = num(r1); const er = num(r2);
      merges.push({ sc, ec, sr, er, anchor: `${sr}:${sc}` });
      for (let r = sr; r <= er; r += 1) {
        for (let c = sc; c <= ec; c += 1) {
          if (r === sr && c === sc) continue;
          covered.add(`${r}:${c}`);
        }
      }
    }
    const spanOf = (r, c) => {
      const m = merges.find((x) => x.sr === r && x.sc === c);
      return m ? { colSpan: m.ec - m.sc + 1, rowSpan: m.er - m.sr + 1 } : null;
    };

    const rows = [];
    for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const ra = attrs(rm[1]);
      const rIndex = num(ra.r);
      if (rows.length && rIndex > rows[rows.length - 1].index + 1) {
        // 中间空缺的行补空行（预览保持行号位置）
        for (let i = rows[rows.length - 1].index + 1; i < rIndex; i += 1) rows.push({ index: i, height: 0, cells: [] });
      }
      if (rows.length >= maxRows) { truncated = true; break; }
      const cells = [];
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ca = attrs(cm[1]);
        const inner = cm[2] || "";
        const ref = ca.r || "";
        const letters = (ref.match(/^[A-Z]+/) || ["A"])[0];
        const cIndex = [...letters].reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
        if (cIndex >= maxCols) { truncated = true; continue; }
        const xf = styles.xfs[num(ca.s)] || null;
        const type = ca.t || "";
        let value = "";
        if (type === "s") value = shared[num((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1])] || "";
        else if (type === "inlineStr") value = textOf(inner);
        else if (type === "str") value = textOf(inner);
        else {
          const raw = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          if (raw != null && xf && looksLikeDate(xf.numFmtId, customFormats)) value = serialToDate(raw);
          else value = raw != null ? textOf(raw) : "";
        }
        if (type === "b") value = value === "1" ? "TRUE" : "FALSE";
        cells.push({ c: cIndex, value, xf });
      }
      rows.push({ index: rIndex, height: num(ra.ht), cells });
    }

    const totalCols = Math.max(1, ...rows.map((r) => (r.cells.length ? Math.max(...r.cells.map((c) => c.c + 1)) : 0)), colWidths.length);
    const colsHtml = Array.from({ length: totalCols }, (_, i) => `<col style="width:${colWidths[i] || 72}px">`).join("");

    const bodyHtml = rows.map((row) => {
      const height = row.height ? ` height:${Math.max(12, Math.round(row.height * 4 / 3))}px` : "";
      const rowImages = [...imagesByCell.entries()].filter(([key]) => Number(key.split(":")[0]) === row.index);
      const imageTds = rowImages.filter(([, img]) => !row.cells.some((c) => `${row.index}:${c.c}` === `${row.index}:${[...imagesByCell.entries()].find(([, v]) => v === img)[0].split(":")[1]}`)).map(([, img]) => `<td colspan="${img.colSpan}" style="padding:0;background:#fff"><img src="${img.dataUri}" alt="图" style="display:block;${img.widthPx ? `width:${img.widthPx}px;` : "width:100%;"}max-width:100%;height:auto"></td>`).join("");
      const tds = row.cells.map((cell) => {
        if (covered.has(`${row.index}:${cell.c}`)) return "";
        const xf = cell.xf;
        const font = xf ? styles.fonts[xf.fontId] : null;
        const fill = xf ? styles.fills[xf.fillId] : "";
        const border = xf ? styles.borders[xf.borderId] : null;
        const img = imagesByCell.get(`${row.index}:${cell.c}`);
        if (img) {
          const width = img.widthPx ? `width:${img.widthPx}px;` : "width:100%;";
          const style = `padding:0;background:#fff;${img.colSpan > 1 ? "" : ""}`;
          return `<td colspan="${img.colSpan}" style="${style}"><img src="${img.dataUri}" alt="图" style="display:block;${width}max-width:100%;height:auto"></td>`;
        }
        const span = spanOf(row.index, cell.c);
        const css = [
          fill ? `background:${fill}` : "",
          font && font.bold ? "font-weight:600" : "",
          font && font.italic ? "font-style:italic" : "",
          font && font.underline ? "text-decoration:underline" : "",
          font && font.size ? `font-size:${Math.round(font.size * 4 / 3)}px` : "",
          font && font.color ? `color:${font.color}` : "",
          xf && xf.horizontal ? `text-align:${xf.horizontal === "center" ? "center" : xf.horizontal === "right" ? "right" : "left"}` : "text-align:left",
          xf && xf.vertical === "center" ? "vertical-align:middle" : "vertical-align:top",
          xf && xf.wrap ? "white-space:pre-wrap;word-break:break-word" : "white-space:nowrap",
          xf && xf.indent ? `padding-left:${6 + xf.indent * 6}px` : "",
          BORDER_SIDE(border, "left") ? `border-left:${BORDER_SIDE(border, "left")}` : "",
          BORDER_SIDE(border, "right") ? `border-right:${BORDER_SIDE(border, "right")}` : "",
          BORDER_SIDE(border, "top") ? `border-top:${BORDER_SIDE(border, "top")}` : "",
          BORDER_SIDE(border, "bottom") ? `border-bottom:${BORDER_SIDE(border, "bottom")}` : "",
        ].filter(Boolean).join(";");
        const attrs2 = [
          span && span.colSpan > 1 ? `colspan="${span.colSpan}"` : "",
          span && span.rowSpan > 1 ? `rowspan="${span.rowSpan}"` : "",
          css ? `style="${css}"` : "",
        ].filter(Boolean).join(" ");
        return `<td ${attrs2}>${esc(cell.value)}</td>`;
      }).join("");
      return `<tr${height ? ` style="${height.trim()}"` : ""}>${tds}${imageTds}</tr>`;
    }).join("");

    parts.push(`<section class="xlsx-sheet"><h4>${esc(name)}</h4>`
      + `<div class="xlsx-wrap"><table class="xlsx-table">`
      + (colsHtml ? `<colgroup>${colsHtml}</colgroup>` : "")
      + `<tbody>${bodyHtml}</tbody></table></div></section>`);
  });

  return { html: parts.join(""), kind: "excel", sheets: sheetEntries.length, truncated };
}
