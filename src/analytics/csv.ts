/** CSV / TSV / 分号分隔文本 → 表头 + 行；带引号字段按 RFC4180 处理。 */
export interface ParsedTable {
  head: string[];
  rows: (string | number | null)[][];
}

const numeric = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?%?$/.test(trimmed)) return null;
  const value = Number(trimmed.replace("%", ""));
  return Number.isFinite(value) ? value : null;
};

/** 按首行里出现最多的分隔符猜（, \t ; |） */
export function sniffDelimiter(text: string): string {
  const line = text.split(/\r?\n/, 1)[0] || "";
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0, "|": 0 };
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch] += 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ",";
}

function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delimiter) { out.push(cell); cell = ""; continue; }
    cell += ch;
  }
  out.push(cell);
  return out;
}

export function parseDelimited(text: string, delimiter?: string): ParsedTable {
  const body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  if (!lines.length) return { head: [], rows: [] };
  const delim = delimiter || sniffDelimiter(body);
  const head = splitLine(lines[0], delim).map((label, index) => label.trim() || `列 ${index + 1}`);
  const rows = lines.slice(1).map((line) => splitLine(line, delim).map(numeric));
  return { head, rows };
}

/** 从文件名猜格式；.json 走对象数组分支 */
export function parseTable(text: string, filename = ""): ParsedTable {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".json")) {
    try {
      const data = JSON.parse(text) as unknown;
      const list = Array.isArray(data) ? data : (data as { rows?: unknown[] })?.rows;
      if (Array.isArray(list) && list.length && typeof list[0] === "object") {
        const records = list as Record<string, unknown>[];
        const head = Array.from(new Set(records.flatMap((row) => Object.keys(row || {}))));
        const rows = records.map((row) => head.map((key) => {
          const value = row?.[key];
          if (typeof value === "number") return value;
          if (value == null) return null;
          return numeric(String(value)) ?? String(value);
        }));
        return { head, rows };
      }
    } catch {
      /* 落到分隔文本 */
    }
  }
  return parseDelimited(text);
}
