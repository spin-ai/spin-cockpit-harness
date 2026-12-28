import { compileExpression, evalCompiled } from './tableExpr.ts'

/* 图表配方（Chart Recipe）：把任意结果表字段映射到 X / Y / Color By / 聚合。
 *
 * 设计目标：不依赖后端预先算好某一种图，而是让“表格 → 图表”成为可配置动作，
 * 接近 Spotfire 的字段绑定；分析应用里每个卡片都能按自己的结果字段换轴。
 */

export type RecipeChartType = 'bar' | 'line' | 'scatter' | 'box' | 'heatmap' | 'rank' | 'scorecard' | 'radar' | 'control' | 'combination' | 'genealogy' | 'distribution_alt' | 'trellis' | 'corrmatrix' | 'yield_test_combo' | 'histogram' | 'capability' | 'xbar_r' | 'imr' | 'box_stats' | 'wafermap' | 'pareto'
export type RecipeAgg = 'sum' | 'avg' | 'count' | 'min' | 'max'

export interface ChartRecipe {
  type: RecipeChartType
  /** 字段 key（由 normalizeRecipeTable 生成；同一份结果表内稳定） */
  x: string
  y: string
  /** heatmap / scorecard 的数值字段（X=列、Y=行、value=色值） */
  value?: string
  colorBy?: string | null
  agg?: RecipeAgg
  /** 最多保留的 X 类目数（超出归入“其他”） */
  topN?: number
  /** radar：参与画像的数值字段 */
  axes?: string[]
  /** radar：按该字段分组为多条画像 */
  seriesBy?: string | null
  /** combination：柱字段 / 线字段 */
  barField?: string
  line?: string
  /** control：可选的中心线 / UCL / LCL 字段 */
  center?: string
  ucl?: string
  lcl?: string
  /** genealogy：层级字段 */
  unit?: string
  die?: string
  lot?: string
  wafer?: string
  /** 图表级选项：按组件特点启用，未填用默认值 */
  vertical?: boolean
  sort?: 'none' | 'desc' | 'asc'
  scatterMode?: 'points' | 'density'
  trendline?: boolean
  jitter?: boolean
  showPoints?: boolean
  showCI?: boolean
  annotate?: boolean
  scaleMode?: 'global' | 'col'
  diverging?: boolean
  showRank?: boolean
  guardrail?: number
  showRules?: boolean
  lineSuffix?: string
  /** distribution_alt：视图 */
  view?: 'probability' | 'run' | 'mr' | 'ecdf' | 'violin'
  colorMode?: 'bin' | 'param'
  sortBy?: 'label' | 'yield'
  method?: 'pearson' | 'spearman'
  sizeBy?: string
  unitSuffix?: string
  limit?: number
  errorField?: string
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  /** 轴刻度：x / y 为左轴，y2 为双轴图的右轴（yield_test_combo 的测试项轴） */
  xScale?: 'linear' | 'log'
  yScale?: 'linear' | 'log'
  y2Min?: number
  y2Max?: number
  y2Scale?: 'linear' | 'log'
  refX?: number[]
  refY?: number[]
  /** 配色：单线 / 双轴图的主线色（如良率线变红）、右轴色；palette 为分类系列色板 */
  yColor?: string
  y2Color?: string
  palette?: string[]
  /** 晶圆图 / 多片小图：notch 方向（度，0=右 90=下 180=左 270=上；null / 未设 = 不画缺口） */
  notchDeg?: number | null
  /** 分面字段：trellis 的分面 / 通用图小倍数（bar/line/scatter/box） */
  facetBy?: string
  /** 声明式计算列：先算列，再参与通道绑定 */
  computed?: { key: string; label: string; expr: string }[]
  /** yield_test_combo：右轴测试项 / X 轴粒度 / 可切换测试项 */
  testNum?: number | null
  groupBy?: 'wafer' | 'lot'
  tests?: { test_num: number; test_txt?: string | null; units?: string | null }[]
  bins?: number
  lsl?: number | null
  usl?: number | null
  subgroupSize?: number
  lineStyle?: 'line' | 'area' | 'bar'
  missingMode?: 'break' | 'zero' | 'skip'
  sortRows?: 'none' | 'label' | 'total'
  sortCols?: 'none' | 'label' | 'total'
  cluster?: 'none' | 'rows' | 'cols' | 'both'
  /** box_stats：按 Wafer / Lot / Die 重新取数（页面查询参数） */
  boxDim?: 'wafer' | 'lot' | 'die'
  mode?: 'r' | 'partial'
  scaleMin?: number
  scaleMax?: number
  showGrid?: boolean
  clipCells?: boolean
  showEdge?: boolean
  onlyFail?: boolean
}

export interface RecipeField {
  key: string
  label: string
  type: 'number' | 'category'
}

export interface RecipeTable {
  head?: string[]
  /** 与 head 对齐的稳定 key；省略时从 label 推导 */
  keys?: string[]
  rows: (string | number | null | undefined)[][] | Record<string, unknown>[]
}

export interface NormalizedRecipeTable {
  fields: RecipeField[]
  labels: string[]
  rows: (string | number | null)[][]
}

export interface RecipeBarRow {
  label: string
  value: number
  parts?: { label: string; value: number; color?: string }[]
  note?: string
}

export interface RecipeBoxStats {
  count: number
  min: number
  q1: number
  median: number
  q3: number
  max: number
  mean: number
  std: number
}

export type RecipeChartData =
  | { kind: 'bar'; rows: RecipeBarRow[] }
  | { kind: 'line'; labels: string[]; series: { key: string; label: string; color: string; values: number[] }[] }
  | {
      kind: 'scatter'
      points: { x: number; y: number; color?: string; label?: string; error?: { y?: number } }[]
      xLabel: string
      yLabel: string
      legend?: { label: string; color: string }[]
    }
  | { kind: 'box'; groups: ({ label: string; points?: number[] } & RecipeBoxStats)[] }
  | { kind: 'heatmap'; rows: string[]; cols: string[]; values: (number | null)[][]; valueLabel: string }
  | { kind: 'rank'; rows: { name: string; value: number; note?: string; color?: string }[] }
  | { kind: 'pareto'; rows: { name: string; count: number; pct: number; cum: number }[] }
  | {
      kind: 'scorecard'
      cols: string[]
      rows: { name: string; tone: string[]; cells: (string | number)[] }[]
    }
  | {
      kind: 'radar'
      axes: { key: string; label: string; max?: number }[]
      series: { key: string; label: string; color: string; values: number[] }[]
    }
  | {
      kind: 'control'
      series: number[]
      labels: string[]
      center: number
      ucl: number | null
      lcl: number | null
      rules: { at: number; label: string }[]
    }
  | {
      kind: 'combination'
      data: { label: string; bar: number; line: number | null }[]
      barLabel: string
      lineLabel: string
    }
  | {
      kind: 'genealogy'
      trunk: { id: string; title: string; sub?: string; kind: string; status?: string }[]
      lanes: {
        id: string
        label?: string
        nodes: { id: string; title: string; sub?: string; kind: string; status?: string }[]
      }[]
    }
  | {
      kind: 'distribution_alt'
      view: 'probability' | 'run' | 'mr' | 'ecdf' | 'violin'
      samples: number[]
      probabilityPlot?: { values: number[]; z: number[]; fit: { mean: number; std: number } | null } | null
      runChart?: { points: number[]; median: number | null; runs: number } | null
      movingRange?: { mr: number[]; mrbar: number | null; ucl: number | null } | null
    }
  | {
      kind: 'trellis'
      items: { label: string; cells: { cx: number; cy: number; bin: number; value?: number | null }[]; n: number; note?: string; notch_deg?: number | null }[]
      colorMode: 'bin' | 'param'
      sortBy: 'label' | 'yield'
    }
  | { kind: 'corrmatrix'; names: string[]; matrix: number[][] }
  | { kind: 'histogram'; counts: number[]; edges: number[]; mean: number; std: number }
  | { kind: 'capability'; mean: number; std: number; lsl: number | null; usl: number | null }
  | { kind: 'box_stats'; groups: ({ label: string } & RecipeBoxStats)[] }
  | {
      kind: 'wafermap'
      cells: { cx: number; cy: number; bin: number; value?: number | null }[]
      n: number
      colorMode: 'bin' | 'param'
    }
  | {
      kind: 'xbar_r'
      points: number[]
      ranges: number[]
      xbar: number
      rbar: number
      ucl: number | null
      lcl: number | null
      uclR: number | null
      lclR: number | null
      subgroupSize: number
      rules: { at: number; label: string }[]
    }
  | {
      kind: 'imr'
      points: number[]
      mr: number[]
      xbar: number
      mrbar: number
      ucl: number | null
      lcl: number | null
      uclMr: number | null
      labels: string[]
    }

const COLORS = ['#014DB2', '#D97706', '#7C3AED', '#0891B2', '#DB2777', '#16A34A', '#CA8A04', '#64748B']
/** 配方自带色板优先（palette），否则用默认 8 色 */
const paletteOf = (recipe: ChartRecipe): string[] => (recipe.palette && recipe.palette.length ? recipe.palette : COLORS)

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const s = v.replace(/[%,\s]/g, '')
    if (s === '') return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }
  return null
}

const text = (v: unknown): string => (v == null ? '' : String(v))

function median(sorted: number[]): number | null {
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 标准正态分位（Acklam 近似）；概率图用。 */
function inverseNormal(p: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01]
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
  const d = [7.784695709041462e-03, 3.224671290246509e-01, 2.445134137142996e+00, 3.754408661907416e+00]
  const plow = 0.02425, phigh = 1 - plow
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p > phigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  const q = p - 0.5
  const r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

function ranks(vals: number[]): number[] {
  const order = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const out = new Array<number>(vals.length)
  for (let i = 0; i < order.length;) {
    let j = i
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j += 1
    const r = (i + j) / 2 + 1
    for (let k = i; k <= j; k += 1) out[order[k].i] = r
    i = j + 1
  }
  return out
}

function invertMatrix(m: number[][]): number[][] | null {
  const n = m.length
  const a = m.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => i === j ? 1 : 0)])
  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r
    if (Math.abs(a[pivot][col]) < 1e-10) return null
    ;[a[col], a[pivot]] = [a[pivot], a[col]]
    const div = a[col][col]
    for (let j = 0; j < 2 * n; j += 1) a[col][j] /= div
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const f = a[r][col]
      if (!f) continue
      for (let j = 0; j < 2 * n; j += 1) a[r][j] -= f * a[col][j]
    }
  }
  return a.map((row) => row.slice(n))
}

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  if (n < 2) return 0
  const ma = a.slice(0, n).reduce((x, y) => x + y, 0) / n
  const mb = b.slice(0, n).reduce((x, y) => x + y, 0) / n
  let num = 0, da = 0, db = 0
  for (let i = 0; i < n; i += 1) {
    const x = a[i] - ma, y = b[i] - mb
    num += x * y; da += x * x; db += y * y
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0
}

function uniqueKeys(labels: string[]): string[] {
  const seen = new Map<string, number>()
  return labels.map((label, i) => {
    const base = (label || `列${i + 1}`).trim() || `c${i + 1}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n ? `${base}#${n + 1}` : base
  })
}

/** 把 panel run 的 table（数组行或对象行）归一成字段 + 矩阵；字段类型按前 80 行推断。 */
export function normalizeRecipeTable(table: RecipeTable | null | undefined): NormalizedRecipeTable {
  const raw = table?.rows ?? []
  const first = raw[0]
  const objectRows = first != null && !Array.isArray(first)
  const labels = table?.head?.length
    ? table.head.map(String)
    : objectRows
      ? Object.keys(first as Record<string, unknown>)
      : []
  if (!labels.length) return { fields: [], labels: [], rows: [] }
  const keys = table?.keys?.length === labels.length ? table.keys : uniqueKeys(labels)
  const rows = raw.map((r) => {
    if (Array.isArray(r)) return labels.map((_, i) => (r[i] ?? null) as string | number | null)
    const rec = r as Record<string, unknown>
    return labels.map((h) => (rec[h] ?? null) as string | number | null)
  })
  const fields: RecipeField[] = labels.map((label, i) => {
    const sample = rows.slice(0, 80).map((r) => r[i]).filter((v) => v != null && text(v).trim() !== '')
    const numeric = sample.length > 0 && sample.every((v) => num(v) != null)
    return { key: keys[i], label, type: numeric ? 'number' : 'category' }
  })
  return { fields, labels, rows }
}

/** 有序维度（Wafer / Lot / 日期 / 工序…）：默认用折线表示走势，而不是柱状 */
const SEQ_DIM = /wafer|lot|date|time|day|month|year|week|step|stage|seq|index|序|日|月|年|周|批|片/i

/** 没配置时给一个保守默认：类目 × 数值 → 柱状（有序维度用折线）；全数值则散点。 */
export function suggestRecipe(table: RecipeTable | null | undefined): ChartRecipe | null {
  const { fields } = normalizeRecipeTable(table)
  if (!fields.length) return null
  const nums = fields.filter((f) => f.type === 'number')
  const cats = fields.filter((f) => f.type === 'category')
  if (cats.length && nums.length) {
    const x = cats[0]
    const type = SEQ_DIM.test(x.key) || SEQ_DIM.test(x.label) ? 'line' : 'bar'
    return { type, x: x.key, y: nums[0].key, agg: 'avg', topN: 20, ...(type === 'bar' ? { vertical: true } : {}) }
  }
  if (nums.length >= 2) return { type: 'scatter', x: nums[0].key, y: nums[1].key, topN: 20 }
  if (nums.length === 1) return { type: 'bar', x: fields[0].key, y: nums[0].key, agg: 'count', topN: 20, vertical: true }
  return null
}

export function isChartRecipe(v: unknown): v is ChartRecipe {
  if (!v || typeof v !== 'object') return false
  const r = v as Partial<ChartRecipe>
  if (!['bar', 'line', 'scatter', 'box', 'pareto', 'heatmap', 'rank', 'scorecard', 'radar', 'control', 'combination', 'genealogy', 'distribution_alt', 'trellis', 'corrmatrix', 'yield_test_combo', 'histogram', 'capability', 'xbar_r', 'imr', 'box_stats', 'wafermap'].includes(String(r.type))) return false
  if (r.type === 'radar') return Array.isArray(r.axes) && r.axes.length >= 1
  if (r.type === 'genealogy') return typeof r.unit === 'string' && typeof r.die === 'string'
  if (r.type === 'distribution_alt') return typeof r.value === 'string'
  if (r.type === 'trellis') return typeof r.facetBy === 'string' && typeof r.x === 'string' && typeof r.y === 'string' && typeof r.value === 'string'
  if (r.type === 'corrmatrix') return Array.isArray(r.axes) && r.axes.length >= 2
  if (r.type === 'yield_test_combo') return true
  if (r.type === 'histogram' || r.type === 'capability' || r.type === 'imr') return typeof r.value === 'string'
  if (r.type === 'xbar_r') return typeof r.x === 'string' && typeof r.y === 'string'
  if (r.type === 'box_stats') return typeof r.x === 'string'
  if (r.type === 'wafermap') return typeof r.x === 'string' && typeof r.y === 'string' && typeof r.value === 'string'
  if (r.type === 'combination') return typeof r.x === 'string' && typeof r.barField === 'string' && typeof r.line === 'string'
  if (typeof r.x !== 'string' || typeof r.y !== 'string') return false
  if ((r.type === 'heatmap' || r.type === 'scorecard') && typeof r.value !== 'string') return false
  return true
}

/**
 * 晶圆坐标 → 格子（对齐 YieldMind 的 dedupeCells 语义）：
 * - 整数 die 坐标按 1:1 铺格子（span+3 网格，四周留 1 格边距），不再把 5×5 拉伸成 27×27 的稀疏点阵；
 * - 浮点坐标按外接范围归一到 25 格；
 * - 同一格多行（多片 / 多 step 未过滤）：Bin 取 Fail 优先（Pass 不盖 Fail），参数取均值。
 */
interface WaferGrid { xlo: number; xhi: number; ylo: number; yhi: number; integer: boolean; n: number }

function waferGridOf(pts: { x: number; y: number }[]): WaferGrid {
  let xlo = Infinity, xhi = -Infinity, ylo = Infinity, yhi = -Infinity
  for (const p of pts) {
    if (p.x < xlo) xlo = p.x
    if (p.x > xhi) xhi = p.x
    if (p.y < ylo) ylo = p.y
    if (p.y > yhi) yhi = p.y
  }
  const integer = pts.length > 0 && pts.every((p) => Math.abs(p.x - Math.round(p.x)) < 1e-6 && Math.abs(p.y - Math.round(p.y)) < 1e-6) && (xhi - xlo) <= 60 && (yhi - ylo) <= 60
  const span = Math.max(xhi - xlo, yhi - ylo, 1)
  return { xlo, xhi, ylo, yhi, integer, n: integer ? Math.round(span) + 3 : 27 }
}

function waferCellsFromPoints(
  pts: { x: number; y: number; bin: number; value: number | null }[],
  colorMode: 'bin' | 'param',
  grid: WaferGrid,
): { cells: { cx: number; cy: number; bin: number; value?: number | null }[]; n: number } {
  const spanX = grid.xhi - grid.xlo
  const spanY = grid.yhi - grid.ylo
  const span = Math.max(spanX, spanY, 1)
  const half = 13
  const sc = grid.integer ? 1 : (half - 1) / (span / 2)
  const cx0 = (grid.xhi + grid.xlo) / 2
  const cy0 = (grid.yhi + grid.ylo) / 2
  const padX = grid.integer ? 1 + Math.floor((span - spanX) / 2) : 0
  const padY = grid.integer ? 1 + Math.floor((span - spanY) / 2) : 0
  const byCell = new Map<string, { cx: number; cy: number; bins: Map<number, number>; sum: number; n: number }>()
  for (const p of pts) {
    const cx = grid.integer ? Math.round(p.x - grid.xlo) + padX : Math.round(half + (p.x - cx0) * sc)
    const cy = grid.integer ? Math.round(p.y - grid.ylo) + padY : Math.round(half + (p.y - cy0) * sc)
    const key = `${cx},${cy}`
    const bin = Math.round(p.bin)
    const prev = byCell.get(key)
    if (!prev) {
      byCell.set(key, { cx, cy, bins: new Map([[bin, 1]]), sum: p.value ?? 0, n: p.value == null ? 0 : 1 })
    } else {
      prev.bins.set(bin, (prev.bins.get(bin) ?? 0) + 1)
      if (p.value != null) { prev.sum += p.value; prev.n += 1 }
    }
  }
  /** 多片叠在一格：Bin 按 YieldMind dedupeCells 的口径「Fail 优先」—— Pass 不盖 Fail；多个 Fail 取出现最多的那个 */
  const failFirstBin = (bins: Map<number, number>): number => {
    let best = 1, bestCount = 0
    for (const [bin, count] of bins) {
      if (bin === 1) continue
      if (count > bestCount || (count === bestCount && best !== 1 && bin < best)) { best = bin; bestCount = count }
    }
    return bestCount > 0 ? best : 1
  }
  return {
    n: grid.n,
    cells: [...byCell.values()].map((c) => ({
      cx: c.cx,
      cy: c.cy,
      bin: colorMode === 'bin' ? failFirstBin(c.bins) : 1,
      value: colorMode === 'param' ? (c.n ? c.sum / c.n : null) : undefined,
    })),
  }
}

function boxStats(values: number[]): RecipeBoxStats {
  const v = [...values].sort((a, b) => a - b)
  const n = v.length
  const pct = (p: number) => {
    if (!n) return 0
    if (n === 1) return v[0]
    const idx = (n - 1) * p
    const lo = Math.floor(idx), hi = Math.ceil(idx)
    return v[lo] + (v[hi] - v[lo]) * (idx - lo)
  }
  const mean = n ? v.reduce((a, b) => a + b, 0) / n : 0
  const std = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0
  return { count: n, min: v[0] ?? 0, q1: pct(0.25), median: pct(0.5), q3: pct(0.75), max: v[n - 1] ?? 0, mean, std }
}

function aggregate(values: number[], agg: RecipeAgg): number | null {
  if (agg === 'count') return values.length
  if (!values.length) return null
  if (agg === 'sum') return values.reduce((a, b) => a + b, 0)
  if (agg === 'min') return Math.min(...values)
  if (agg === 'max') return Math.max(...values)
  return values.reduce((a, b) => a + b, 0) / values.length
}

/** 先求值声明式计算列；表达式非法 / 求值异常时跳过该列。 */
export function applyComputed(
  table: RecipeTable | null | undefined,
  computed: { key: string; label: string; expr: string }[] | undefined,
): RecipeTable | null | undefined {
  if (!table || !computed?.length) return table
  const norm = normalizeRecipeTable(table)
  const labels = [...norm.labels]
  const keys = norm.fields.map((f) => f.key)
  const rows = norm.rows.map((r) => [...r])
  for (const c of computed.slice(0, 8)) {
    const key = String(c.key || '').trim()
    const label = String(c.label || key).trim()
    const expr = String(c.expr || '').trim()
    if (!key || !expr || keys.includes(key)) continue
    let compiled
    try {
      compiled = compileExpression(expr)
    } catch {
      continue
    }
    const vals = rows.map((r) => {
      const obj: Record<string, unknown> = {}
      labels.forEach((l, i) => { obj[l] = r[i] })
      keys.forEach((k, i) => { obj[k] = r[i] })
      try {
        return evalCompiled(compiled, obj) as string | number | null
      } catch {
        return null
      }
    })
    labels.push(label)
    keys.push(key)
    rows.forEach((r, i) => r.push(vals[i]))
  }
  return { head: labels, keys, rows }
}

/** 通用分面：按 facetBy 拆表，再分别套同一配方。 */
export function buildRecipeFacets(
  table: RecipeTable | null | undefined,
  recipe: ChartRecipe,
): { label: string; data: RecipeChartData }[] {
  if (!recipe.facetBy) return []
  const norm = normalizeRecipeTable(applyComputed(table, recipe.computed))
  const fi = norm.fields.findIndex((f) => f.key === recipe.facetBy)
  if (fi < 0) return []
  const groups = new Map<string, number[]>()
  norm.rows.forEach((r, i) => {
    const label = text(r[fi]) || '未分组'
    const arr = groups.get(label) ?? []
    arr.push(i)
    groups.set(label, arr)
  })
  const out: { label: string; data: RecipeChartData }[] = []
  for (const [label, idxs] of [...groups.entries()].slice(0, 12)) {
    const sub: RecipeTable = { head: norm.labels, rows: idxs.map((i) => norm.rows[i]) }
    const data = buildRecipeChart(sub, { ...recipe, facetBy: undefined })
    if (data) out.push({ label, data })
  }
  return out
}

/** 按配方把结果表映射成 chartkit 可直接消费的数据；字段无效 / 无数据时返回 null。 */
export function buildRecipeChart(table: RecipeTable | null | undefined, recipe: ChartRecipe): RecipeChartData | null {
  const { fields, rows } = normalizeRecipeTable(applyComputed(table, recipe.computed))
  const xi = typeof recipe.x === 'string' ? fields.findIndex((f) => f.key === recipe.x) : -1
  const yi = typeof recipe.y === 'string' ? fields.findIndex((f) => f.key === recipe.y) : -1
  const ci = recipe.colorBy ? fields.findIndex((f) => f.key === recipe.colorBy) : -1
  const needsX = !['radar', 'genealogy', 'distribution_alt', 'corrmatrix', 'histogram', 'capability', 'imr'].includes(recipe.type)
  const needsY = !['radar', 'genealogy', 'combination', 'distribution_alt', 'corrmatrix', 'histogram', 'capability', 'imr', 'box_stats'].includes(recipe.type)
  if ((needsX && xi < 0) || (needsY && yi < 0) || (recipe.colorBy && ci < 0)) return null
  const xField = fields[xi]
  const yField = fields[yi]
  const agg: RecipeAgg = recipe.agg ?? (recipe.type === 'pareto' ? 'sum' : 'avg')
  const topN = Math.max(1, Math.min(Number(recipe.topN) || 20, 200))

  if (recipe.type === 'box') {
    const groups = new Map<string, number[]>()
    for (const r of rows) {
      const xv = text(r[xi])
      const yv = num(r[yi])
      if (!xv || yv == null) continue
      const cat = ci >= 0 ? text(r[ci]) : ''
      const label = cat ? `${xv} · ${cat}` : xv
      const vals = groups.get(label) ?? []
      vals.push(yv)
      groups.set(label, vals)
    }
    if (!groups.size) return null
    return {
      kind: 'box',
      groups: [...groups.entries()].slice(0, topN).map(([label, vals]) => ({
        label, ...boxStats(vals), points: vals.slice(0, 800),
      })),
    }
  }

  if (recipe.type === 'heatmap') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const rowLabels: string[] = []
    const colLabels: string[] = []
    const rowIdx = new Map<string, number>()
    const colIdx = new Map<string, number>()
    const cells = new Map<string, number[]>()
    for (const r of rows) {
      const rv = text(r[yi])
      const cv = text(r[xi])
      const v = num(r[vi])
      if (!rv || !cv || v == null) continue
      if (!rowIdx.has(rv)) { rowIdx.set(rv, rowLabels.length); rowLabels.push(rv) }
      if (!colIdx.has(cv)) { colIdx.set(cv, colLabels.length); colLabels.push(cv) }
      const key = `${rowIdx.get(rv)}|${colIdx.get(cv)}`
      const arr = cells.get(key) ?? []
      arr.push(v)
      cells.set(key, arr)
    }
    if (!rowLabels.length || !colLabels.length) return null
    const rr = rowLabels.slice(0, topN)
    const cc = colLabels.slice(0, topN)
    const values = rr.map((_, ri) => cc.map((__, ci2) => {
      const arr = cells.get(`${ri}|${ci2}`)
      return arr ? aggregate(arr, agg) : null
    }))
    return { kind: 'heatmap', rows: rr, cols: cc, values, valueLabel: fields[vi].label }
  }

  if (recipe.type === 'pareto') {         // 类目 × 数值：降序 + 累计占比（80/20）
    const vals = new Map<string, number[]>()
    for (const r of rows) {
      const name = text(r[xi])
      const yv = num(r[yi])
      if (!name || yv == null) continue
      const arr = vals.get(name)
      if (arr) arr.push(yv)
      else vals.set(name, [yv])
    }
    if (!vals.size) return null
    const items = [...vals.entries()]
      .map(([name, vs]) => ({ name, count: aggregate(vs, agg) ?? 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, topN)
    const total = items.reduce((acc, x) => acc + x.count, 0) || 1
    let cum = 0
    return {
      kind: 'pareto',
      rows: items.map((x) => {
        const pct = (x.count / total) * 100
        cum += pct
        return { name: x.name, count: x.count, pct: Number(pct.toFixed(2)), cum: Number(Math.min(100, cum).toFixed(2)) }
      }),
    }
  }

  if (recipe.type === 'rank') {
    const groups = new Map<string, { vals: number[]; cat: string }>()
    for (const r of rows) {
      const name = text(r[xi])
      const yv = num(r[yi])
      if (!name || yv == null) continue
      const cat = ci >= 0 ? text(r[ci]) : ''
      const g = groups.get(name) ?? { vals: [], cat }
      g.vals.push(yv)
      groups.set(name, g)
    }
    if (!groups.size) return null
    return {
      kind: 'rank',
      rows: [...groups.entries()].slice(0, topN).map(([name, g], i) => ({
        name,
        value: aggregate(g.vals, agg) ?? 0,
        note: g.cat || undefined,
        color: g.cat ? paletteOf(recipe)[i % paletteOf(recipe).length] : undefined,
      })).sort((a, b) => recipe.sort === 'asc' ? a.value - b.value : recipe.sort === 'none' ? 0 : b.value - a.value),
    }
  }

  if (recipe.type === 'scorecard') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const rowLabels: string[] = []
    const colLabels: string[] = []
    const rowIdx = new Map<string, number>()
    const colIdx = new Map<string, number>()
    const cells = new Map<string, number[]>()
    for (const r of rows) {
      const rv = text(r[xi])
      const cv = text(r[yi])
      const v = num(r[vi])
      if (!rv || !cv || v == null) continue
      if (!rowIdx.has(rv)) { rowIdx.set(rv, rowLabels.length); rowLabels.push(rv) }
      if (!colIdx.has(cv)) { colIdx.set(cv, colLabels.length); colLabels.push(cv) }
      const key = `${rowIdx.get(rv)}|${colIdx.get(cv)}`
      const arr = cells.get(key) ?? []
      arr.push(v)
      cells.set(key, arr)
    }
    if (!rowLabels.length || !colLabels.length) return null
    const rr = rowLabels.slice(0, topN)
    const cc = colLabels.slice(0, topN)
    const matrix = rr.map((_, ri) => cc.map((__, ci2) => {
      const arr = cells.get(`${ri}|${ci2}`)
      return arr ? aggregate(arr, agg) : null
    }))
    const colValues = cc.map((_, ci2) => matrix.map((row) => row[ci2]).filter((v): v is number => v != null).sort((a, b) => a - b))
    const tone = (v: number | null, ci2: number): string => {
      if (v == null) return 'neutral'
      const vals = colValues[ci2]
      if (vals.length < 2) return 'neutral'
      const p25 = vals[Math.floor((vals.length - 1) * 0.25)]
      const p75 = vals[Math.floor((vals.length - 1) * 0.75)]
      return v >= p75 ? 'good' : v <= p25 ? 'bad' : 'neutral'
    }
    return {
      kind: 'scorecard',
      cols: cc,
      rows: rr.map((name, ri) => ({
        name,
        tone: cc.map((_, ci2) => tone(matrix[ri][ci2], ci2)),
        cells: matrix[ri].map((v) => v == null ? '—' : Number(v.toPrecision(5))),
      })),
    }
  }

  if (recipe.type === 'radar') {
    const axisIdx = (recipe.axes ?? []).map((key) => fields.findIndex((f) => f.key === key)).filter((i) => i >= 0)
    if (!axisIdx.length) return null
    const si = recipe.seriesBy ? fields.findIndex((f) => f.key === recipe.seriesBy) : -1
    const groups = new Map<string, number[][]>()
    for (const r of rows) {
      const key = si >= 0 ? (text(r[si]) || '未分组') : '当前'
      const vals = groups.get(key) ?? axisIdx.map(() => [] as number[])
      axisIdx.forEach((ai, k) => {
        const v = num(r[ai])
        if (v != null) vals[k].push(v)
      })
      groups.set(key, vals)
    }
    if (!groups.size) return null
    return {
      kind: 'radar',
      axes: axisIdx.map((i) => ({ key: fields[i].key, label: fields[i].label })),
      series: [...groups.entries()].slice(0, 8).map(([label, vals], i) => ({
        key: label,
        label,
        color: COLORS[i % COLORS.length],
        values: vals.map((v) => aggregate(v, agg) ?? 0),
      })),
    }
  }

  if (recipe.type === 'control') {
    const labels: string[] = []
    const series: number[] = []
    const centerVals: number[] = []
    const uclVals: number[] = []
    const lclVals: number[] = []
    const ci = recipe.center ? fields.findIndex((f) => f.key === recipe.center) : -1
    const ui = recipe.ucl ? fields.findIndex((f) => f.key === recipe.ucl) : -1
    const li = recipe.lcl ? fields.findIndex((f) => f.key === recipe.lcl) : -1
    for (const r of rows) {
      const yv = num(r[yi])
      if (yv == null) continue
      labels.push(text(r[xi]) || `#${labels.length + 1}`)
      series.push(yv)
      if (ci >= 0) { const v = num(r[ci]); if (v != null) centerVals.push(v) }
      if (ui >= 0) { const v = num(r[ui]); if (v != null) uclVals.push(v) }
      if (li >= 0) { const v = num(r[li]); if (v != null) lclVals.push(v) }
    }
    if (!series.length) return null
    const mean = (v: number[]) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
    const center = mean(centerVals) ?? mean(series) ?? 0
    const sigma = series.length > 1
      ? Math.sqrt(series.reduce((a, b) => a + (b - center) ** 2, 0) / (series.length - 1))
      : 0
    const ucl = mean(uclVals) ?? (sigma ? center + 3 * sigma : null)
    const lcl = mean(lclVals) ?? (sigma ? center - 3 * sigma : null)
    const rules = recipe.showRules === false ? [] : series
      .map((v, i) => ((ucl != null && v > ucl) || (lcl != null && v < lcl)) ? { at: i, label: '越界' } : null)
      .filter((x): x is { at: number; label: string } => !!x)
    return { kind: 'control', series, labels, center, ucl, lcl, rules }
  }

  if (recipe.type === 'combination') {
    const bi = recipe.barField ? fields.findIndex((f) => f.key === recipe.barField) : -1
    const li = recipe.line ? fields.findIndex((f) => f.key === recipe.line) : -1
    if (bi < 0 || li < 0) return null
    const groups = new Map<string, { bar: number[]; line: number[] }>()
    for (const r of rows) {
      const xv = text(r[xi])
      if (!xv) continue
      const g = groups.get(xv) ?? { bar: [], line: [] }
      const b = num(r[bi]); const l = num(r[li])
      if (b != null) g.bar.push(b)
      if (l != null) g.line.push(l)
      groups.set(xv, g)
    }
    if (!groups.size) return null
    return {
      kind: 'combination',
      barLabel: fields[bi].label,
      lineLabel: fields[li].label,
      data: [...groups.entries()].slice(0, topN).map(([label, g]) => ({
        label,
        bar: aggregate(g.bar, 'sum') ?? 0,
        line: aggregate(g.line, 'avg'),
      })),
    }
  }

  if (recipe.type === 'genealogy') {
    const ui = recipe.unit ? fields.findIndex((f) => f.key === recipe.unit) : -1
    const di = recipe.die ? fields.findIndex((f) => f.key === recipe.die) : -1
    if (ui < 0 || di < 0) return null
    const li = recipe.lot ? fields.findIndex((f) => f.key === recipe.lot) : -1
    const wi = recipe.wafer ? fields.findIndex((f) => f.key === recipe.wafer) : -1
    const units = new Map<string, boolean>()
    const lanes: { id: string; label?: string; nodes: { id: string; title: string; sub?: string; kind: string; status?: string }[] }[] = []
    const seenLane = new Set<string>()
    for (const r of rows) {
      const unit = text(r[ui])
      const die = text(r[di])
      if (!unit || !die) continue
      units.set(unit, true)
      // 多行共享同一 unit+die（比如每颗 die 一行、多 lot 多 wafer）时只画一条 lane，节点取首个非空
      const laneId = `lane:${unit}:${die}`
      if (seenLane.has(laneId)) continue
      seenLane.add(laneId)
      const nodes = [{ id: `die:${unit}:${die}`, title: die, sub: 'Die / ECID', kind: 'die' }]
      if (li >= 0) { const lot = text(r[li]); if (lot) nodes.push({ id: `lot:${unit}:${lot}`, title: lot, sub: 'Lot', kind: 'lot' }) }
      if (wi >= 0) { const w = text(r[wi]); if (w) nodes.push({ id: `wafer:${unit}:${w}`, title: w, sub: 'Wafer', kind: 'wafer' }) }
      lanes.push({ id: laneId, label: die, nodes })
      if (lanes.length >= topN) break
    }
    if (!lanes.length) return null
    const unitList = [...units.keys()]
    const trunk = unitList.length === 1
      ? [{ id: `unit:${unitList[0]}`, title: unitList[0], sub: 'Unit', kind: 'package' }]
      : [{ id: 'root', title: `${unitList.length} 个 Unit`, sub: '谱系', kind: 'package' }]
    return { kind: 'genealogy', trunk, lanes }
  }

  if (recipe.type === 'box_stats') {
    const find = (aliases: string[]) => {
      const hit = fields.find((f) => {
        const t = `${f.label} ${f.key}`.toLowerCase()
        return aliases.some((a) => t.includes(a))
      })
      return hit ? fields.findIndex((f) => f.key === hit.key) : -1
    }
    const ci = find(['count', 'n', '样本数'])
    const mi = find(['min', '最小值'])
    const q1i = find(['q1', '下四分位'])
    const mdi = find(['median', '中位数', '中位'])
    const q3i = find(['q3', '上四分位'])
    const mxi = find(['max', '最大值'])
    const mei = find(['mean', '均值', '平均'])
    const sdi = find(['std', 'σ', '标准差', 'sigma'])
    if (q1i < 0 || mdi < 0 || q3i < 0) return null
    const at = (r: (string | number | null)[], i: number, fallback: number) => i >= 0 ? (num(r[i]) ?? fallback) : fallback
    const groups = rows.slice(0, topN).map((r) => {
      const q1 = at(r, q1i, 0), med = at(r, mdi, 0), q3 = at(r, q3i, 0)
      return {
        label: text(r[xi]), count: Math.max(1, Math.round(at(r, ci, 1))),
        min: at(r, mi, q1), q1, median: med, q3, max: at(r, mxi, q3),
        mean: at(r, mei, med), std: at(r, sdi, 0),
      }
    }).filter((g) => g.label)
    if (!groups.length) return null
    return { kind: 'box_stats', groups }
  }

  if (recipe.type === 'xbar_r') {
    const points: number[] = []
    const ranges: number[] = []
    for (const r of rows) {
      const p = num(r[xi]); const q = num(r[yi])
      if (p == null || q == null) continue
      points.push(p); ranges.push(q)
    }
    if (!points.length) return null
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
    const xbar = mean(points), rbar = mean(ranges)
    const n = Math.max(2, Math.min(10, Number(recipe.subgroupSize) || 5))
    const A2 = [0, 0, 1.88, 1.023, 0.729, 0.577, 0.483, 0.419, 0.373, 0.337, 0.308][n] ?? 0.577
    const D4 = [0, 0, 3.267, 2.574, 2.282, 2.114, 2.004, 1.924, 1.864, 1.816, 1.777][n] ?? 2.114
    const D3 = [0, 0, 0, 0, 0, 0, 0, 0.076, 0.136, 0.184, 0.223][n] ?? 0
    const ucl = rbar > 0 ? xbar + A2 * rbar : null
    const lcl = rbar > 0 ? xbar - A2 * rbar : null
    const uclR = rbar > 0 ? D4 * rbar : null
    const lclR = rbar > 0 ? D3 * rbar : null
    const rules = points
      .map((v, i) => ((ucl != null && v > ucl) || (lcl != null && v < lcl)) ? { at: i, label: 'X̄ 越界' } : null)
      .filter((x): x is { at: number; label: string } => !!x)
    return { kind: 'xbar_r', points, ranges, xbar, rbar, ucl, lcl, uclR, lclR, subgroupSize: n, rules }
  }

  if (recipe.type === 'imr') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const points = rows.map((r) => num(r[vi])).filter((v): v is number => v != null)
    if (points.length < 2) return null
    const mr = points.slice(1).map((v, i) => Math.abs(v - points[i]))
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
    const xbar = mean(points), mrbar = mean(mr)
    return {
      kind: 'imr', points, mr, xbar, mrbar,
      ucl: mrbar > 0 ? xbar + 2.66 * mrbar : null,
      lcl: mrbar > 0 ? xbar - 2.66 * mrbar : null,
      uclMr: mrbar > 0 ? 3.267 * mrbar : null,
      labels: points.map((_, i) => `#${i + 1}`),
    }
  }

  if (recipe.type === 'wafermap') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const pts: { x: number; y: number; bin: number; value: number | null }[] = []
    for (const r of rows) {
      const x = num(r[xi]); const y = num(r[yi]); const v = num(r[vi])
      if (x == null || y == null || v == null) continue
      if (recipe.onlyFail && Math.round(v) === 1) continue
      pts.push({ x, y, bin: Math.round(v), value: v })
    }
    if (!pts.length) return null
    const colorMode = recipe.colorMode ?? 'bin'
    const grid = waferGridOf(pts)
    const built = waferCellsFromPoints(pts, colorMode, grid)
    return { kind: 'wafermap', n: built.n, colorMode, cells: built.cells }
  }

  if (recipe.type === 'histogram' || recipe.type === 'capability') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const samples = rows.map((r) => num(r[vi])).filter((v): v is number => v != null)
    if (samples.length < 2) return null
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length
    const std = Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / (samples.length - 1))
    if (recipe.type === 'capability') {
      return { kind: 'capability', mean, std, lsl: recipe.lsl ?? null, usl: recipe.usl ?? null }
    }
    const bins = Math.max(5, Math.min(100, Number(recipe.bins) || 30))
    const lo = Math.min(...samples), hi = Math.max(...samples)
    const step = (hi - lo) / bins || 1
    const counts = new Array(bins).fill(0)
    for (const v of samples) {
      const i = Math.max(0, Math.min(bins - 1, Math.floor((v - lo) / step)))
      counts[i] += 1
    }
    const edges = Array.from({ length: bins + 1 }, (_, i) => lo + i * step)
    return { kind: 'histogram', counts, edges, mean, std }
  }

  if (recipe.type === 'distribution_alt') {
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (vi < 0) return null
    const samples = rows.map((r) => num(r[vi])).filter((v): v is number => v != null)
    if (samples.length < 2) return null
    const view = recipe.view ?? 'ecdf'
    const sorted = [...samples].sort((a, b) => a - b)
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length
    const std = Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / (samples.length - 1))
    if (view === 'probability') {
      return {
        kind: 'distribution_alt',
        view,
        samples,
        probabilityPlot: {
          values: sorted,
          z: sorted.map((_, i) => inverseNormal((i + 0.5) / sorted.length)),
          fit: { mean, std },
        },
      }
    }
    if (view === 'run') {
      let runs = 1
      for (let i = 1; i < samples.length; i += 1) if ((samples[i] > mean) !== (samples[i - 1] > mean)) runs += 1
      return { kind: 'distribution_alt', view, samples, runChart: { points: samples, median: median(sorted), runs } }
    }
    if (view === 'mr') {
      const mr = samples.slice(1).map((v, i) => Math.abs(v - samples[i]))
      const mrbar = mr.length ? mr.reduce((a, b) => a + b, 0) / mr.length : null
      return { kind: 'distribution_alt', view, samples, movingRange: { mr, mrbar, ucl: mrbar == null ? null : 3.267 * mrbar } }
    }
    return { kind: 'distribution_alt', view, samples }
  }

  if (recipe.type === 'trellis') {
    const fi = recipe.facetBy ? fields.findIndex((f) => f.key === recipe.facetBy) : -1
    const vi = recipe.value ? fields.findIndex((f) => f.key === recipe.value) : -1
    if (fi < 0 || vi < 0) return null
    const groups = new Map<string, { x: number; y: number; bin: number; value: number | null }[]>()
    for (const r of rows) {
      const label = text(r[fi])
      const xv = num(r[xi])
      const yv = num(r[yi])
      const vv = num(r[vi])
      if (!label || xv == null || yv == null || vv == null) continue
      const cells = groups.get(label) ?? []
      cells.push({ x: xv, y: yv, bin: Math.round(vv), value: vv })
      groups.set(label, cells)
    }
    if (!groups.size) return null
    const colorMode = recipe.colorMode ?? 'bin'
    // 各分面共用同一坐标网格，片与片之间可比
    const grid = waferGridOf([...groups.values()].flat())
    const items = [...groups.entries()].slice(0, Math.max(1, Number(recipe.topN) || 24)).map(([label, pts]) => {
      const built = waferCellsFromPoints(pts, colorMode, grid)
      return { label, n: built.n, note: `${built.cells.length} die`, cells: built.cells }
    })
    return { kind: 'trellis', items, colorMode, sortBy: recipe.sortBy ?? 'label' }
  }

  if (recipe.type === 'corrmatrix') {
    const idxs = (recipe.axes ?? []).map((key) => fields.findIndex((f) => f.key === key)).filter((i) => i >= 0)
    if (idxs.length < 2) return null
    const complete = rows
      .map((r) => idxs.map((i) => num(r[i])))
      .filter((r): r is number[] => r.every((v) => v != null))
    if (complete.length < 2) return null
    const cols = idxs.map((_, k) => complete.map((r) => r[k]))
    const method = recipe.method ?? 'pearson'
    const data = method === 'spearman' ? cols.map(ranks) : cols
    const base = idxs.map((_, i) => idxs.map((__, j) => i === j ? 1 : Number(pearson(data[i], data[j]).toFixed(6))))
    if (recipe.mode !== 'partial') return { kind: 'corrmatrix', names: idxs.map((i) => fields[i].label), matrix: base }
    /* 偏相关：-inv(R)[i][j] / sqrt(inv[i][i] * inv[j][j])；矩阵奇异时退回相关矩阵 */
    const inv = invertMatrix(base)
    const matrix = inv
      ? base.map((row, i) => row.map((__, j) => {
          if (i === j) return 1
          const den = Math.sqrt(Math.max(1e-12, inv[i][i] * inv[j][j]))
          return Number((-inv[i][j] / den).toFixed(6))
        }))
      : base
    return { kind: 'corrmatrix', names: idxs.map((i) => fields[i].label), matrix }
  }

  if (recipe.type === 'scatter') {
    const xNumeric = xField.type === 'number'
    const sizeI = recipe.sizeBy ? fields.findIndex((f) => f.key === recipe.sizeBy) : -1
    const errI = recipe.errorField ? fields.findIndex((f) => f.key === recipe.errorField) : -1
    const points: { x: number; y: number; color?: string; label?: string; size?: number; error?: { y?: number } }[] = []
    const legend = new Map<string, string>()
    const sizes: (number | null)[] = []
    for (const r of rows) {
      const xv = xNumeric ? num(r[xi]) : null
      const yv = num(r[yi])
      if (xv == null || yv == null) continue
      const cat = ci >= 0 ? text(r[ci]) : ''
      const color = cat ? (legend.get(cat) ?? paletteOf(recipe)[legend.size % paletteOf(recipe).length]) : undefined
      if (cat && !legend.has(cat)) legend.set(cat, color as string)
      const err = errI >= 0 ? num(r[errI]) : null
      points.push({ x: xv, y: yv, color, label: cat || undefined, size: sizeI >= 0 ? (num(r[sizeI]) ?? undefined) : undefined, error: err != null ? { y: Math.abs(err) } : undefined })
      sizes.push(sizeI >= 0 ? num(r[sizeI]) : null)
      if (points.length >= (recipe.limit ?? 4000)) break
    }
    if (!points.length) return null
    if (sizeI >= 0) {
      const vals = sizes.filter((v): v is number => v != null)
      const lo = Math.min(...vals), hi = Math.max(...vals)
      const span = hi - lo || 1
      points.forEach((p) => {
        if (p.size != null) p.size = 2 + ((p.size - lo) / span) * 6
      })
    }
    return {
      kind: 'scatter',
      points,
      xLabel: xField.label,
      yLabel: yField.label,
      legend: legend.size ? [...legend.entries()].map(([label, color]) => ({ label, color })) : undefined,
    }
  }

  /* bar / line：先按 X（以及 Color By）聚合。 */
  const groups = new Map<string, { label: string; order: number; vals: Map<string, number[]> }>()
  let order = 0
  for (const r of rows) {
    const xv = text(r[xi])
    if (!xv) continue
    const yv = num(r[yi])
    if (agg !== 'count' && yv == null) continue
    const cat = ci >= 0 ? text(r[ci]) : ''
    const g = groups.get(xv) ?? { label: xv, order: order++, vals: new Map<string, number[]>() }
    const list = g.vals.get(cat) ?? []
    if (yv != null) list.push(yv)
    g.vals.set(cat, list)
    groups.set(xv, g)
  }

  /* X 类目过多：柱状图按总量保留 TopN + 其他，避免横向无限长。 */
  let list = [...groups.values()].sort((a, b) => a.order - b.order)
  if (list.length > topN) {
    const total = (g: typeof list[number]) => [...g.vals.values()].flat().reduce((a, b) => a + Math.abs(b), 0)
    list = [...list.sort((a, b) => total(b) - total(a)).slice(0, topN)]
    list.sort((a, b) => a.order - b.order)
  }

  if (recipe.type === 'line') {
    const labels = list.map((g) => g.label)
    const hasColor = ci >= 0
    if (!hasColor) {
      const values = list.map((g) => {
        const vals = [...g.vals.values()].flat()
        return aggregate(vals, agg) ?? 0
      })
      return {
        kind: 'line',
        labels,
        series: [{ key: 'y', label: yField.label, color: recipe.yColor || paletteOf(recipe)[0], values }],
      }
    }
    /* Color By：每个类别一条折线；某类目缺值时留 null（TrendChart 会断线，不画成 0） */
    const catOrder: string[] = []
    for (const g of list) for (const cat of g.vals.keys()) if (!catOrder.includes(cat)) catOrder.push(cat)
    const palette = paletteOf(recipe)
    const MISSING = null as unknown as number
    const series = catOrder.map((cat, i) => ({
      key: cat || `series-${i}`,
      label: cat || yField.label,
      color: palette[i % palette.length],
      values: list.map((g) => {
        const vals = g.vals.get(cat)
        if (!vals || !vals.length) return MISSING
        return aggregate(vals, agg) ?? MISSING
      }),
    }))
    return { kind: 'line', labels, series }
  }

  const hasColor = ci >= 0
  const rowsOut: RecipeBarRow[] = list.map((g) => {
    if (!hasColor) {
      const vals = [...g.vals.values()].flat()
      return { label: g.label, value: aggregate(vals, agg) ?? 0 }
    }
    const parts = [...g.vals.entries()]
      .map(([label, vals]) => ({ label, value: aggregate(vals, agg) ?? 0 }))
      .filter((p) => p.value !== 0)
      .sort((a, b) => b.value - a.value)
    return {
      label: g.label,
      value: parts.reduce((a, b) => a + b.value, 0),
      parts: parts.map((p, i) => ({ ...p, color: paletteOf(recipe)[i % paletteOf(recipe).length] })),
    }
  })
  if (recipe.sort && recipe.sort !== 'none') {
    const dir = recipe.sort === 'asc' ? 1 : -1
    rowsOut.sort((a, b) => (a.value - b.value) * dir)
  }
  return { kind: 'bar', rows: rowsOut }
}
