/**
 * 工具输出 / 命令输出的结构化渲染：
 * - JSON → 缩进 + 语法着色
 * - diff → 增删行高亮
 * - CSV / TSV → 表格预览
 * - 普通文本 → 文件路径可点击（打开图表分析或文件预览）
 */
import { useMemo, type ReactNode } from "react";
import { openFileRef, parseFileRef, type FileLinkCtx } from "./fileLinks";

function tryJson(text: string): { value: unknown } | null {
  const t = String(text || "").trim();
  if (!((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]")))) return null;
  try { return { value: JSON.parse(t) }; } catch { return null; }
}

function JsonPretty({ value }: { value: unknown }) {
  const nodes = useMemo(() => {
    const raw = JSON.stringify(value, null, 2) ?? "";
    const out: ReactNode[] = [];
    const re = /("(?:\\.|[^"\\])*")(?=\s*:)|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;
    let last = 0;
    let m: RegExpExecArray | null;
    let i = 0;
    while ((m = re.exec(raw))) {
      if (m.index > last) out.push(raw.slice(last, m.index));
      const token = m[0];
      const cls = m[1] ? "j-key" : m[2] ? "j-str" : m[3] ? "j-lit" : "j-num";
      out.push(<span key={i++} className={cls}>{token}</span>);
      last = m.index + token.length;
    }
    if (last < raw.length) out.push(raw.slice(last));
    return out;
  }, [value]);
  return <pre className="ds-tool-field-body ds-json">{nodes}</pre>;
}

function splitDelimited(line: string, delim: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; continue; }
      if (ch === '"') { quoted = false; continue; }
      cell += ch;
      continue;
    }
    if (ch === '"' && !cell) { quoted = true; continue; }
    if (ch === delim) { out.push(cell); cell = ""; continue; }
    cell += ch;
  }
  out.push(cell);
  return out.map((s) => s.trim());
}

function detectTable(text: string): { header: string[]; rows: string[][]; total: number } | null {
  const lines = String(text || "").trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const first = lines[0];
  const delims = ["\t", ",", ";"].map((d) => ({ d, n: splitDelimited(first, d).length })).sort((a, b) => b.n - a.n);
  const pick = delims[0];
  if (!pick || pick.n < 2) return null;
  const delim = pick.d;
  const header = splitDelimited(first, delim);
  const rows: string[][] = [];
  for (const line of lines.slice(1, 21)) {
    const cells = splitDelimited(line, delim);
    if (cells.length !== header.length) return null;
    rows.push(cells);
  }
  if (!rows.length) return null;
  return { header, rows, total: lines.length - 1 };
}

function looksDiff(text: string): boolean {
  const lines = String(text || "").split(/\r?\n/);
  if (!lines.length) return false;
  return lines.some((l) => /^@@ /.test(l) || /^diff --git /.test(l))
    || (lines.some((l) => /^--- /.test(l)) && lines.some((l) => /^\+\+\+ /.test(l)));
}

function linkPaths(text: string, ctx: FileLinkCtx): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/)?[\w@.~\-\u4e00-\u9fff]+(?:[\\/][\w@.~\-\u4e00-\u9fff]+)*\.[A-Za-z0-9]{1,12}(?::\d+(?::\d+)?)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    const token = m[1];
    const before = text.slice(Math.max(0, m.index - 3), m.index);
    const ref = parseFileRef(token);
    if (!ref || /:\/\/$/.test(before)) { continue; }
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <button
        key={i++}
        type="button"
        className="tool-path-link"
        title={ref.line ? `打开 ${ref.path} · 第 ${ref.line} 行` : `打开 ${ref.path}`}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); void openFileRef(ref, ctx); }}
      >{token}</button>,
    );
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function ToolOutput({ text, family, ctx }: { text: string; family?: string; ctx?: FileLinkCtx }) {
  const raw = String(text || "");
  const json = tryJson(raw);
  if (json) return <JsonPretty value={json.value} />;
  if (looksDiff(raw)) {
    return (
      <pre className="ds-diff">{raw.split("\n").map((line, i) => (
        <span key={i} className={line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : ""}>{line}{"\n"}</span>
      ))}</pre>
    );
  }
  if (family !== "read" && family !== "edit") {
    const table = detectTable(raw);
    if (table) {
      return (
        <div className="ds-tool-table-wrap">
          <table className="ds-tool-table">
            <thead><tr>{table.header.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((row, ri) => (
              <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
            ))}</tbody>
          </table>
          {table.total > table.rows.length && <div className="ds-tool-table-more">仅显示前 {table.rows.length} / {table.total} 行</div>}
        </div>
      );
    }
  }
  return <pre className="ds-tool-field-body">{linkPaths(raw, ctx || {})}</pre>;
}

export default ToolOutput;
