/** DataTable 的纯逻辑层：排序 / 筛选 / 格式。
 *
 *  抽出来的原因：
 *  1. 可测试——不依赖 React，能用 `node --test` 直接跑（见 `frontend/tests/`）；
 *  2. 单一事实源——组件与测试共用同一套比较 / 匹配规则，避免“文档写 A、实现是 B”。
 *
 *  这里不 import React、不碰 DOM。
 */

export type Cell = string | number | null | undefined

export type SortDir = 'asc' | 'desc'

export interface SortSpec {
  key: string
  dir: SortDir
}

export type NumberFilterOp = 'between' | 'outside' | 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte'

export interface ColFilter {
  /** 文本包含（kind='text'） */
  text?: string
  /** 数值算子（kind='number'）；默认 between */
  op?: NumberFilterOp
  /** 数值下界 / 单值；区间外时为下界 */
  min?: string
  /** 数值上界（仅 between / outside） */
  max?: string
  /** 枚举多选值（kind='enum'） */
  values?: string[]
  /** 枚举是否含空值 */
  includeEmpty?: boolean
  /** 枚举选项搜索词（不参与过滤） */
  optionQuery?: string
}

export interface Item<R> {
  row: R
  /** 原始行序号（稳定排序的兜底键） */
  i: number
}

export interface SortKey<R> {
  dir: SortDir
  /** 自定义比较器（优先级最高）；内部再乘升/降序 */
  compare?: (a: R, b: R) => number
  /** 域内顺序；不在列表内的值排最后 */
  sortOrder?: (string | number)[]
  get: (row: R) => Cell
}

export interface FilterKey<R> {
  kind: 'text' | 'number' | 'enum'
  filter: ColFilter
  text: (row: R) => string
  value: (row: R) => Cell
}

export function isFilterActive(kind: 'text' | 'number' | 'enum' | undefined, f?: ColFilter): boolean {
  if (!kind || !f) return false
  if (kind === 'text') return !!(f.text ?? '').trim()
  if (kind === 'number') {
    const op = f.op ?? 'between'
    if (op === 'eq' || op === 'ne' || op === 'lt' || op === 'lte' || op === 'gt' || op === 'gte') {
      return (f.min ?? '').trim() !== ''
    }
    return (f.min ?? '').trim() !== '' || (f.max ?? '').trim() !== ''
  }
  return (f.values?.length ?? 0) > 0 || !!f.includeEmpty
}

export function parseNum(s?: string): number | null {
  const t = (s ?? '').trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

export function matchNumber(v: number, f: ColFilter): boolean {
  const op = f.op ?? 'between'
  const a = parseNum(f.min)
  const b = parseNum(f.max)
  switch (op) {
    case 'eq': return a != null && v === a
    case 'ne': return a != null && v !== a
    case 'lt': return a != null && v < a
    case 'lte': return a != null && v <= a
    case 'gt': return a != null && v > a
    case 'gte': return a != null && v >= a
    case 'outside': return v < (a ?? -Infinity) || v > (b ?? Infinity)
    default: return v >= (a ?? -Infinity) && v <= (b ?? Infinity)
  }
}

export function numberFilterLabel(f: ColFilter): string {
  const op = f.op ?? 'between'
  const a = f.min ?? ''
  const b = f.max ?? ''
  const lo = a || '-∞'
  const hi = b || '∞'
  switch (op) {
    case 'eq': return `= ${a}`
    case 'ne': return `≠ ${a}`
    case 'lt': return `< ${a}`
    case 'lte': return `≤ ${a}`
    case 'gt': return `> ${a}`
    case 'gte': return `≥ ${a}`
    case 'outside': return `区间外 ${lo} ~ ${hi}`
    default: return `${lo} ~ ${hi}`
  }
}

/** 默认数字格式：整数过万才加千分位（避免改变小数精度）。 */
export function defaultFormat(v: number): string {
  return Number.isInteger(v) && Math.abs(v) >= 10000 ? v.toLocaleString('zh-CN') : String(v)
}

/** 单列筛选：文本包含 / 数值算子 / 枚举多选（含空值）。 */
export function matchFilter<R>(row: R, key: FilterKey<R>): boolean {
  const f = key.filter
  if (key.kind === 'number') {
    const v = key.value(row)
    return typeof v === 'number' && Number.isFinite(v) && matchNumber(v, f)
  }
  if (key.kind === 'enum') {
    const t = key.text(row)
    if (t === '') return !!f.includeEmpty
    return (f.values ?? []).includes(t)
  }
  return key.text(row).toLowerCase().includes((f.text ?? '').trim().toLowerCase())
}

/** 全局搜索 + 列筛选；`searchValues` 返回该行参与搜索的各列值。 */
export function filterItems<R, T extends Item<R>>(
  items: T[],
  opts: {
    query?: string
    searchValues?: ((row: R) => Cell)[]
    filters?: FilterKey<R>[]
  } = {},
): T[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  const filters = opts.filters ?? []
  const search = opts.searchValues ?? []
  if (!q && !filters.length) return items
  return items.filter(({ row }) => {
    if (q) {
      // 有搜索词但没有可搜索列 → 无命中（避免「搜索了却全返回」的静默失效）
      if (!search.length) return false
      const hit = search.some((get) => {
        const v = get(row)
        return (typeof v === 'string' || typeof v === 'number') && String(v).toLowerCase().includes(q)
      })
      if (!hit) return false
    }
    return filters.every((k) => matchFilter(row, k))
  })
}

/** 多列排序：compare > sortOrder > 数值/字符串；同值回落到原始行序（稳定）。 */
export function sortItems<R, T extends Item<R>>(items: T[], keys: SortKey<R>[], nullsLast = true): T[] {
  if (!keys.length) return items
  return [...items].sort((a, b) => {
    for (const key of keys) {
      const d = key.dir === 'asc' ? 1 : -1
      if (key.compare) {
        const c = key.compare(a.row, b.row)
        if (c) return c * d
        continue
      }
      const av = key.get(a.row)
      const bv = key.get(b.row)
      const aNull = av == null
      const bNull = bv == null
      if (aNull || bNull) {
        if (aNull && bNull) continue
        // nullsLast=true：空值永远在最后；false：空值视为 -∞（升序在前）
        const nullFirst = !nullsLast && d > 0
        return aNull ? (nullFirst ? -1 : 1) : nullFirst ? 1 : -1
      }
      let cmp: number
      if (key.sortOrder?.length) {
        const ia = key.sortOrder.findIndex((x) => String(x) === String(av))
        const ib = key.sortOrder.findIndex((x) => String(x) === String(bv))
        const ra = ia < 0 ? Number.POSITIVE_INFINITY : ia
        const rb = ib < 0 ? Number.POSITIVE_INFINITY : ib
        cmp = ra === rb ? 0 : ra < rb ? -1 : 1
      } else if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv
      } else {
        cmp = String(av).localeCompare(String(bv), 'zh-CN', { numeric: true })
      }
      if (cmp) return cmp * d
    }
    return a.i - b.i
  })
}

/** 剪贴板表格解析：Excel / Sheets 复制出来是 TSV（引号字段里可含换行 / 制表符）。
 *  没有制表符时按「每行一个单元格」处理，避免把普通文本里的逗号误拆列。 */
export function parseClipboardTable(text: string): string[][] {
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!src) return []
  if (!src.includes('\t')) {
    return src.replace(/\n+$/, '').split('\n').map((line) => [line])
  }
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"' && cell === '') { quoted = true; continue }
    if (ch === '\t') { row.push(cell); cell = ''; continue }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop()
  return rows
}

/** 与 parseClipboardTable 对称：把选区写成可粘贴回 Excel 的 TSV。 */
export function serializeClipboardTable(rows: (string | number | null | undefined)[][]): string {
  return rows.map((row) => row.map((v) => {
    const s = v == null ? '' : String(v)
    return /[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }).join('\t')).join('\n')
}
