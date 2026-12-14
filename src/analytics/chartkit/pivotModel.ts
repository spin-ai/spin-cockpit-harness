/** PivotTable 纯逻辑：聚合 / 维度树 / 展开扁平化 / 缩放排序。
 *
 *  抽出来的原因同 tableModel：可测、单一事实源。不依赖 React。
 */

export type PivotAgg = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'countDistinct'

export interface PivotMeasureLike {
  key: string
  label: string
  agg: PivotAgg
}

export type PivotRow = Record<string, unknown>

/** 「其他」列的哨兵值（列数超限时聚合到该列） */
export const PIVOT_OTHER = '__ym_pivot_other__'

export type PivotSort =
  | { by: 'label'; dir: 'asc' | 'desc' }
  | { by: 'measure'; key: string; dir: 'asc' | 'desc' }

export interface PivotNode {
  level: number
  path: string[]
  label: string
  rows: PivotRow[]
  children: PivotNode[]
}

export interface DisplayRow {
  kind: 'group' | 'leaf'
  level: number
  path: string[]
  label: string
  rows: PivotRow[]
  key: string
}

export function str(v: unknown): string {
  return v == null || v === '' ? '—' : String(v)
}

export function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    // 允许 "12.5%" / "1,234" 这类带单位或千分位的文本
    const cleaned = v.replace(/[%,\s]/g, '')
    if (cleaned !== '' && Number.isFinite(Number(cleaned))) return Number(cleaned)
  }
  return null
}

export function pivotAggregate(rows: PivotRow[], measure: PivotMeasureLike): number | null {
  if (measure.agg === 'count') return rows.length
  const values = rows.map((r) => r[measure.key])
  if (measure.agg === 'countDistinct') {
    return new Set(values.filter((v) => v != null && v !== '').map(String)).size
  }
  const nums = values.map(num).filter((v): v is number => v != null)
  if (!nums.length) return null
  switch (measure.agg) {
    case 'min':
      return Math.min(...nums)
    case 'max':
      return Math.max(...nums)
    case 'avg':
      return nums.reduce((a, b) => a + b, 0) / nums.length
    default:
      return nums.reduce((a, b) => a + b, 0)
  }
}

const cmpLabel = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true })

/**
 * 构建行维度树。
 * - 兄弟节点排序：`sort.by='label'` 按标签；`sort.by='measure'` 按该度量在**该组行**上的聚合值（组内小计）；
 *   度量缺失/空值始终排最后，同值回落标签序。
 */
export function buildPivotTree(
  rows: PivotRow[],
  rowDims: string[],
  sort: PivotSort,
  measures: PivotMeasureLike[],
): PivotNode[] {
  const build = (source: PivotRow[], level: number, path: string[]): PivotNode[] => {
    if (level >= rowDims.length) return []
    const map = new Map<string, PivotRow[]>()
    for (const r of source) {
      const k = str(r[rowDims[level]])
      const arr = map.get(k)
      if (arr) arr.push(r)
      else map.set(k, [r])
    }
    const measure = sort.by === 'measure' ? measures.find((m) => m.key === sort.key) : undefined
    const dir = sort.dir === 'asc' ? 1 : -1
    const entries = [...map.entries()]
    entries.sort((a, b) => {
      if (measure) {
        const va = pivotAggregate(a[1], measure)
        const vb = pivotAggregate(b[1], measure)
        if (va == null && vb == null) return cmpLabel(a[0], b[0])
        if (va == null) return 1
        if (vb == null) return -1
        if (va !== vb) return (va - vb) * dir
        return cmpLabel(a[0], b[0])
      }
      return cmpLabel(a[0], b[0]) * dir
    })
    return entries.map(([k, rs]) => {
      const p = [...path, k]
      return { level, path: p, label: k, rows: rs, children: level + 1 < rowDims.length ? build(rs, level + 1, p) : [] }
    })
  }
  return build(rows, 0, [])
}

const pathKey = (path: string[]) => path.join('\u0001')

/** 按收起状态把树展平为可渲染行（组行 = 该组小计）。 */
export function flattenPivotTree(tree: PivotNode[], collapsed: Set<string>): DisplayRow[] {
  const out: DisplayRow[] = []
  const walk = (nodes: PivotNode[]) => {
    for (const n of nodes) {
      const key = pathKey(n.path)
      out.push({
        kind: n.children.length ? 'group' : 'leaf',
        level: n.level,
        path: n.path,
        label: n.label,
        rows: n.rows,
        key,
      })
      if (!collapsed.has(key)) walk(n.children)
    }
  }
  walk(tree)
  return out
}

/** 所有可折叠的组行 key（含叶子上一级，用于「收起全部」）。 */
export function collapsibleKeys(tree: PivotNode[], rowDimCount: number): string[] {
  const out: string[] = []
  const walk = (nodes: PivotNode[]) => {
    for (const n of nodes) {
      if (n.children.length || rowDimCount === 1) out.push(pathKey(n.path))
      walk(n.children)
    }
  }
  walk(tree)
  return out
}

/** 列维度取值：排序后前 maxCols 项 + 是否出现「其他」。 */
export function pivotColumnValues(rows: PivotRow[], colDim: string | null | undefined, maxCols: number): {
  values: string[]
  shown: string[]
  other: Set<string>
  hasOther: boolean
} {
  if (!colDim) return { values: [''], shown: [''], other: new Set(), hasOther: false }
  const set = new Set<string>()
  for (const r of rows) set.add(str(r[colDim]))
  const values = [...set].sort(cmpLabel)
  const shown = values.slice(0, maxCols)
  const other = new Set(values.slice(maxCols))
  return { values, shown, other, hasOther: other.size > 0 }
}
