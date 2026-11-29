/**
 * 极简 XLSX 写入器：单 sheet、带样式（标题带、分栏带、表头底色、细框线、自动换行）。
 *
 * 为什么不用 `xlsx` 的写能力：社区版（含 @e965 分叉）写文件时丢掉 cell.s，
 * 生成的表既没有底色也没有框线。这里直接拼 OOXML（用 adm-zip 打包），样式自己编号，
 * 换来的是一份能直接打印的周报，且不新增依赖。
 */
import AdmZip from "adm-zip";

/**
 * 文本宽度（以「默认字体的半角字符」为单位）：中文/全角算 2，ASCII 算 1。
 * Excel 的列宽就是这个单位——不按这个算，中文会被低估一半，行高不够、字被切掉。
 */
export function textWidth(text) {
  let w = 0;
  for (const ch of String(text ?? "")) {
    const cp = ch.codePointAt(0);
    const wide = cp === 0x2329 || cp === 0x232a
      || (cp >= 0x1100 && cp <= 0x115f)
      || (cp >= 0x2e80 && cp <= 0xa4cf)
      || (cp >= 0xac00 && cp <= 0xd7a3)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe6f)
      || (cp >= 0xff00 && cp <= 0xff60)
      || (cp >= 0xffe0 && cp <= 0xffe6)
      || (cp >= 0x1f300 && cp <= 0x1faff);
    w += wide ? 2 : 1;
  }
  return w;
}

/** 按列宽估需要几行（10.5pt 字体，留 5% 余量） */
export function estimateLines(text, widthChars) {
  const per = Math.max(4, (widthChars || 8) * 0.95);
  return Math.max(1, Math.ceil(textWidth(text) / per));
}

const esc = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 0 → A、25 → Z、26 → AA */
export function colName(index) {
  let n = Math.max(0, Math.floor(index)) + 1;
  let out = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    out = String.fromCharCode(65 + m) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/* 样式编号：和 styles.xml 里 cellXfs 的顺序一一对应 */
const S = {
  plain: 0,
  title: 1,   // 深色带 + 白字 18
  meta: 2,    // 灰字 10
  section: 3, // 浅灰带 + 黑字 11 粗 + 下边框
  body: 4,    // 细框线 + 换行（段落）
  th: 5,      // 表头：更浅的底 + 粗字 + 框线
  td: 6,      // 单元格：框线 + 换行
  tdTight: 7, // 单元格：框线 + 不换行（编号 / 状态 / 日期）
  kpiValue: 8, // 统计块：大数字居中
  kpiLabel: 9, // 统计块：标签居中
  tdAlt: 10,  // 单元格：隔行浅底 + 换行
  tdTightAlt: 11, // 单元格：隔行浅底 + 不换行
};

/** 行高单位是磅（pt）：10.5pt 正文配 15–16pt 行高，打印时才不会被缩放 */
const FIXED_ROW_HEIGHT = {
  [S.title]: 26, [S.meta]: 14, [S.section]: 20, [S.th]: 17,
  [S.td]: 16, [S.tdTight]: 16, [S.body]: 15,
};

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="7">
  <font><sz val="10.5"/><color rgb="FF222222"/><name val="Arial"/></font>
  <font><b/><sz val="18"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
  <font><sz val="10.5"/><color rgb="FF6B7280"/><name val="Arial"/></font>
  <font><b/><sz val="11"/><color rgb="FF111111"/><name val="Arial"/></font>
  <font><b/><sz val="10.5"/><color rgb="FF333333"/><name val="Arial"/></font>
  <font><sz val="10.5"/><color rgb="FF222222"/><name val="Arial"/></font>
  <font><b/><sz val="18"/><color rgb="FF111111"/><name val="Arial"/></font>
</fonts>
<fills count="7">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FF1F1F1F"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFE8E8E8"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF1F1F1"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFAFAFA"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFBFBFB"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="3">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border><left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right><top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom><diagonal/></border>
  <border><left/><right/><top/><bottom style="thin"><color rgb="FFC9C9C9"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="12">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="3" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" indent="1"/></xf>
  <xf numFmtId="0" fontId="6" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" indent="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**
 * 单表格生成器。
 * - 所有行都按 `widths.length` 列铺满；段落和分栏标题用合并单元格吃掉整行
 * - `table()` 的最后一列会向右合并到行尾，避免表格右边缘参差
 */
export function createSheet({ widths = [14, 30, 10, 10, 14, 44, 12, 10], sheetName = "项目周报" } = {}) {
  const cols = Math.max(1, widths.length);
  const rows = [];
  const images = [];
  let mergeCount = 0;
  const merges = [];

  const pushRow = (cells, height) => {
    rows.push({ cells, height });
    return rows.length; // 1-based
  };
  const mergeAll = (rowIndex, from = 0, to = cols - 1) => {
    if (to <= from) return;
    merges.push(`${colName(from)}${rowIndex}:${colName(to)}${rowIndex}`);
    mergeCount += 1;
  };

  const api = {
    title(text) {
      const r = pushRow([{ v: text, s: S.title }], FIXED_ROW_HEIGHT[S.title]);
      mergeAll(r);
      return api;
    },
    meta(text) {
      const r = pushRow([{ v: text, s: S.meta }], FIXED_ROW_HEIGHT[S.meta]);
      mergeAll(r);
      return api;
    },
    section(text) {
      const r = pushRow([{ v: String(text), s: S.section }], FIXED_ROW_HEIGHT[S.section]);
      mergeAll(r);
      return api;
    },
    /** 段落：整行合并、自动换行；高度按最长一列的字数估 */
    paragraph(text, { empty = "—" } = {}) {
      const body = String(text ?? "").trim() || empty;
      const totalWidth = widths.reduce((a, b) => a + b, 0);
      const lines = estimateLines(body, totalWidth * 1.05);
      const r = pushRow([{ v: body, s: S.body }], Math.min(240, 10 + lines * 13));
      mergeAll(r);
      return api;
    },
    blank() {
      pushRow([{ v: "", s: S.plain }], 6);
      return api;
    },
    /** 统计块：上面一行大数字、下面一行标签，按 items 数平分列宽 */
    kpis(items) {
      const list = (items || []).slice(0, 6);
      if (!list.length) return api;
      const base = Math.floor(cols / list.length);
      let extra = cols - base * list.length;
      const sp = list.map(() => {
        const span = base + (extra > 0 ? 1 : 0);
        if (extra > 0) extra -= 1;
        return Math.max(1, span);
      });
      const starts = sp.map((_, i) => sp.slice(0, i).reduce((a, b) => a + b, 0));
      const writeRow = (cells, style) => {
        const out = Array.from({ length: cols }, () => ({ v: "", s: style }));
        for (let i = 0; i < sp.length; i += 1) out[starts[i]] = { v: cells[i] ?? "", s: style };
        const r = pushRow(out, style === S.kpiValue ? 24 : 15);
        for (let i = 0; i < sp.length; i += 1) {
          if (sp[i] > 1) { merges.push(`${colName(starts[i])}${r}:${colName(starts[i] + sp[i] - 1)}${r}`); mergeCount += 1; }
        }
        return r;
      };
      writeRow(list.map((it) => it.value), S.kpiValue);
      writeRow(list.map((it) => it.label), S.kpiLabel);
      return api;
    },
    /**
     * 浮一张图（周报里的里程碑时间轴）：钉在 A..最后一列（twoCellAnchor），
     * 行数按图片比例算，所以既贴齐表格右边缘，也不会被拉变形。
     */
    image(png, { widthPx = null } = {}) {
      const buf = Buffer.isBuffer(png) ? png : Buffer.from(png);
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      const targetPx = widthPx || api.contentWidthPx();
      const widthPt = (targetPx * 3) / 4;
      const heightPt = widthPt / (w / h);
      const fromRow = rows.length;
      const rowCount = Math.max(1, Math.round(heightPt / 18));
      const rowH = heightPt / rowCount;
      for (let i = 0; i < rowCount; i += 1) pushRow([{ v: "", s: S.plain }], Math.round(rowH * 100) / 100);
      images.push({ buf, fromRow, toRow: fromRow + rowCount });
      return api;
    },
    /** 内容区宽度（px）：列宽按字符估，1 字符 ≈ 7px */
    contentWidthPx() {
      return Math.round(widths.reduce((a, b) => a + b, 0) * 7);
    },
    spacer(height = 3) {
      pushRow([{ v: "", s: S.plain }], height);
      return api;
    },
    /**
     * 表格：按 spans 把每列铺到对应的列区间（spans 之和 = 列数）。
     * 不给 spans 时最后一列吃掉剩余宽度，窄表（验收 3 列）也能贴合右边。
     */
    table(head, data, { spans = null, emptyText = "—" } = {}) {
      const sp = spans && spans.length === head.length && spans.reduce((a, b) => a + b, 0) === cols
        ? spans
        : [...head.slice(0, -1).map(() => 1), cols - (head.length - 1)];
      const starts = sp.map((_, i) => sp.slice(0, i).reduce((a, b) => a + b, 0));
      const mergeRow = (rIndex) => {
        for (let i = 0; i < sp.length; i += 1) {
          if (sp[i] <= 1) continue;
          merges.push(`${colName(starts[i])}${rIndex}:${colName(starts[i] + sp[i] - 1)}${rIndex}`);
          mergeCount += 1;
        }
      };
      // 关键：单元格要写在「跨度起点」上，跨住的列留空占位，否则合并会落在空白格上
      const cellsFor = (cells, styleAt) => {
        const out = Array.from({ length: cols }, () => ({ v: "", s: styleAt(0) }));
        for (let i = 0; i < sp.length; i += 1) out[starts[i]] = { v: cells[i] ?? "", s: styleAt(i) };
        return out;
      };

      const spanWidth = (i) => widths.slice(starts[i], starts[i] + sp[i]).reduce((a, b) => a + b, 0);
      const headLines = Math.max(1, ...head.map((h, i) => estimateLines(h, spanWidth(i))));
      const headRow = pushRow(cellsFor(head, () => S.th), Math.max(FIXED_ROW_HEIGHT[S.th], 8 + headLines * 13));
      mergeRow(headRow);

      const body = data.length ? data : [head.map((_, i) => (i === 0 ? emptyText : ""))];
      for (const [rowIndex, cells] of body.entries()) {
        // 按每列（含跨度）的宽度 + 中文双宽估行高，长说明不会被切掉
        const lines = Math.max(1, ...cells.map((v, i) => estimateLines(v, spanWidth(i) * 1.02)));
        const height = Math.min(260, Math.max(16, 8 + lines * 13));
        const wide = (i) => sp[i] >= 2 || (widths[i] ?? 12) >= 20;
        const alt = rowIndex % 2 === 1;
        const r = pushRow(cellsFor(cells, (i) => (wide(i) ? (alt ? S.tdAlt : S.td) : (alt ? S.tdTightAlt : S.tdTight))), height);
        mergeRow(r);
      }
      return api;
    },
    toBuffer() {
      const sheetData = rows.map((row, i) => {
        const r = i + 1;
        const cells = row.cells.map((cell, c) => {
          const ref = `${colName(c)}${r}`;
          const style = cell.s ?? S.plain;
          const value = cell.v;
          if (typeof value === "number" && Number.isFinite(value)) {
            return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
          }
          const text = String(value ?? "");
          if (!text) return `<c r="${ref}" s="${style}"/>`;
          return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
        }).join("");
        const ht = row.height ? ` ht="${row.height}" customHeight="1"` : "";
        return `<row r="${r}"${ht}>${cells}</row>`;
      }).join("");

      const colsXml = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
      const mergesXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
      const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${colName(cols - 1)}${Math.max(1, rows.length)}"/>
<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="16"/>
<cols>${colsXml}</cols>
<sheetData>${sheetData}</sheetData>
${mergesXml}
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="1" paperSize="9"/>
</worksheet>`;

      const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

      const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

      const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

      const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

      // 图片：一张一个 anchor，按像素宽等比（EMU = px * 9525）
      const drawingXml = images.length
        ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
${images.map((img, i) => `<xdr:twoCellAnchor editAs="oneCell">
<xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${img.fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
<xdr:to><xdr:col>${cols}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${img.toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:pic>
<xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="timeline-${i + 1}.png"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
</xdr:pic><xdr:clientData/>
</xdr:twoCellAnchor>`).join("")}
</xdr:wsDr>`
        : "";
      const sheetRels = images.length
        ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`
        : "";
      const drawingRels = images.length
        ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${images.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.png"/>`).join("")}
</Relationships>`
        : "";

      const sheetWithDrawing = images.length
        ? sheetXml.replace("</worksheet>", `<drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></worksheet>`)
        : sheetXml;

      const types = images.length
        ? contentTypes
          .replace('<Default Extension="xml"', '<Default Extension="png" ContentType="image/png"/>' + "\n" + '<Default Extension="xml"')
          .replace("</Types>", '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' + "\n" + '</Types>')
        : contentTypes;

      const zip = new AdmZip();
      zip.addFile("[Content_Types].xml", Buffer.from(types, "utf8"));
      zip.addFile("_rels/.rels", Buffer.from(rootRels, "utf8"));
      zip.addFile("xl/workbook.xml", Buffer.from(workbookXml, "utf8"));
      zip.addFile("xl/_rels/workbook.xml.rels", Buffer.from(wbRels, "utf8"));
      zip.addFile("xl/styles.xml", Buffer.from(STYLES_XML, "utf8"));
      zip.addFile("xl/worksheets/sheet1.xml", Buffer.from(sheetWithDrawing, "utf8"));
      if (images.length) {
        zip.addFile("xl/worksheets/_rels/sheet1.xml.rels", Buffer.from(sheetRels, "utf8"));
        zip.addFile("xl/drawings/drawing1.xml", Buffer.from(drawingXml, "utf8"));
        zip.addFile("xl/drawings/_rels/drawing1.xml.rels", Buffer.from(drawingRels, "utf8"));
        images.forEach((img, i) => zip.addFile(`xl/media/image${i + 1}.png`, img.buf));
      }
      return zip.toBuffer();
    },
  };

  void mergeCount;
  return api;
}

export const XLSX_STYLES = S;
