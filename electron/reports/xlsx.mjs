/**
 * 极简 XLSX 写入器：单 sheet、带样式（标题带、分栏带、表头底色、细框线、自动换行）。
 *
 * 为什么不用 `xlsx` 的写能力：社区版（含 @e965 分叉）写文件时丢掉 cell.s，
 * 生成的表既没有底色也没有框线。这里直接拼 OOXML（用 adm-zip 打包），样式自己编号，
 * 换来的是一份能直接打印的周报，且不新增依赖。
 */
import AdmZip from "adm-zip";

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
};

const FIXED_ROW_HEIGHT = { [S.title]: 34, [S.meta]: 20, [S.section]: 24, [S.th]: 22, [S.td]: 18, [S.tdTight]: 18, [S.body]: 18 };

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6">
  <font><sz val="10.5"/><color rgb="FF222222"/><name val="Arial"/></font>
  <font><b/><sz val="18"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
  <font><sz val="10.5"/><color rgb="FF6B7280"/><name val="Arial"/></font>
  <font><b/><sz val="11"/><color rgb="FF111111"/><name val="Arial"/></font>
  <font><b/><sz val="10.5"/><color rgb="FF333333"/><name val="Arial"/></font>
  <font><sz val="10.5"/><color rgb="FF222222"/><name val="Arial"/></font>
</fonts>
<fills count="5">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FF1F1F1F"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFE8E8E8"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFF1F1F1"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="3">
  <border><left/><right/><top/><bottom/><diagonal/></border>
  <border><left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right><top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom><diagonal/></border>
  <border><left/><right/><top/><bottom style="thin"><color rgb="FFC9C9C9"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="3" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>
  <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" indent="1"/></xf>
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
      const charsPerLine = widths.slice(0, cols).reduce((a, b) => a + b, 0) * 1.1;
      const lines = Math.max(1, Math.ceil(body.length / Math.max(20, charsPerLine)));
      const r = pushRow([{ v: body, s: S.body }], Math.min(160, 14 + lines * 15));
      mergeAll(r);
      return api;
    },
    blank() {
      pushRow([{ v: "", s: S.plain }], 8);
      return api;
    },
    spacer(height = 4) {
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

      const headRow = pushRow(cellsFor(head, () => S.th), FIXED_ROW_HEIGHT[S.th]);
      mergeRow(headRow);

      const body = data.length ? data : [head.map((_, i) => (i === 0 ? emptyText : ""))];
      for (const cells of body) {
        // 按每列（含跨度）的宽度估行高，长说明不会被切掉
        const lines = Math.max(1, ...cells.map((v, i) => {
          const width = (widths[i] ?? 12) * (sp[i] ?? 1) * 1.05;
          return Math.ceil(String(v ?? "").length / Math.max(6, width));
        }));
        const height = Math.min(140, Math.max(18, 6 + lines * 14));
        const r = pushRow(cellsFor(cells, (i) => (sp[i] >= 2 || (widths[i] ?? 12) >= 20 ? S.td : S.tdTight)), height);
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
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0" paperSize="9"/>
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

      const zip = new AdmZip();
      zip.addFile("[Content_Types].xml", Buffer.from(contentTypes, "utf8"));
      zip.addFile("_rels/.rels", Buffer.from(rootRels, "utf8"));
      zip.addFile("xl/workbook.xml", Buffer.from(workbookXml, "utf8"));
      zip.addFile("xl/_rels/workbook.xml.rels", Buffer.from(wbRels, "utf8"));
      zip.addFile("xl/styles.xml", Buffer.from(STYLES_XML, "utf8"));
      zip.addFile("xl/worksheets/sheet1.xml", Buffer.from(sheetXml, "utf8"));
      return zip.toBuffer();
    },
  };

  void mergeCount;
  return api;
}

export const XLSX_STYLES = S;
