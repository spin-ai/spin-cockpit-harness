/* 每种图表组件的「配方通道 + 选项」定义。
 *
 * ChartRecipeEditor 只读这张表生成字段控件；新增组件 / 组件专属选项时，
 * 改这里而不是继续在编辑器里堆 if/else。
 */

import type { ChartRecipe, RecipeChartType, RecipeField } from './recipe'

export type ChannelKind = 'field' | 'number' | 'category' | 'multiNumber'
export type ChannelKey =
  | 'x' | 'y' | 'value' | 'colorBy' | 'barField' | 'line'
  | 'center' | 'ucl' | 'lcl'
  | 'unit' | 'die' | 'lot' | 'wafer' | 'facetBy' | 'sizeBy' | 'errorField'

export interface ChannelSpec {
  key: ChannelKey | 'axes' | 'seriesBy'
  label: string
  kind: ChannelKind
  required?: boolean
  hint?: string
}

export type OptionKind = 'select' | 'boolean' | 'number' | 'text' | 'numbers' | 'color' | 'colors'
export type OptionKey =
  | 'agg' | 'topN' | 'vertical' | 'sort' | 'scatterMode'
  | 'showPoints' | 'annotate' | 'scaleMode' | 'diverging' | 'trendline' | 'jitter'
  | 'showRank' | 'guardrail' | 'showRules' | 'lineSuffix' | 'view' | 'colorMode' | 'sortBy' | 'method' | 'unitSuffix' | 'limit' | 'subgroupSize' | 'lineStyle' | 'missingMode' | 'sortRows' | 'sortCols' | 'cluster' | 'showCI' | 'xMin' | 'xMax' | 'yMin' | 'yMax' | 'xScale' | 'yScale' | 'y2Min' | 'y2Max' | 'y2Scale' | 'yColor' | 'y2Color' | 'palette' | 'refX' | 'refY' | 'bins' | 'lsl' | 'usl' | 'scaleMin' | 'scaleMax' | 'mode' | 'showGrid' | 'clipCells' | 'showEdge' | 'onlyFail' | 'boxDim' | 'notchDeg'

export interface OptionSpec {
  key: OptionKey
  label: string
  kind: OptionKind
  choices?: { value: string; label: string }[]
  min?: number
  max?: number
  step?: number
  hint?: string
}

export type RecipeGroup = '基础图' | '统计图' | '领域图' | '专用图'

export interface TypeSpec {
  group: RecipeGroup
  label: string
  description: string
  channels: ChannelSpec[]
  options: OptionSpec[]
}

const AGG: OptionSpec = {
  key: 'agg', label: '聚合方式', kind: 'select',
  choices: [
    { value: 'avg', label: '平均值' },
    { value: 'sum', label: '求和' },
    { value: 'count', label: '计数' },
    { value: 'min', label: '最小值' },
    { value: 'max', label: '最大值' },
  ],
}
const TOPN: OptionSpec = { key: 'topN', label: 'Top N', kind: 'number', min: 1, max: 200, step: 1 }
/** 轴刻度（线性 / 对数）；对数轴自动忽略 ≤0 的点 */
const SCALE = (key: OptionKey, label: string): OptionSpec => ({
  key, label, kind: 'select',
  choices: [{ value: 'linear', label: '线性' }, { value: 'log', label: '对数' }],
  hint: '对数轴自动忽略 ≤0 的点',
})
const SORT: OptionSpec = {
  key: 'sort', label: '排序', kind: 'select',
  choices: [{ value: 'none', label: '保持原顺序' }, { value: 'desc', label: '按值从大到小' }, { value: 'asc', label: '按值从小到大' }],
}

export const RECIPE_SCHEMAS: Record<RecipeChartType, TypeSpec> = {
  bar: {
    group: '基础图',
    label: '柱状图',
    description: '类目 × 数值字段；颜色分组字段 分段；可横向/纵向与排序。',
    channels: [
      { key: 'x', label: '横轴（分类）', kind: 'field', required: true },
      { key: 'y', label: '纵轴（数值字段）', kind: 'number', required: true },
      { key: 'colorBy', label: '颜色分组（Color By）', kind: 'field' },
      { key: 'facetBy', label: '分面（Facet By）', kind: 'category' },
    ],
    options: [AGG, SORT, { key: 'vertical', label: '纵向柱', kind: 'boolean' }, { key: 'unitSuffix', label: '单位后缀', kind: 'text' }, { key: 'palette', label: '系列色板（逗号分隔）', kind: 'colors' }, { key: 'refY', label: '参考线', kind: 'numbers' }, TOPN],
  },
  line: {
    group: '基础图',
    label: '折线图',
    description: '有序类目 × 数值字段；颜色分组字段（Color By）拆成多条折线（缺失点留空不画 0）。',
    channels: [
      { key: 'x', label: '横轴 X（顺序）', kind: 'field', required: true },
      { key: 'y', label: '纵轴 Y（数值字段）', kind: 'number', required: true },
      { key: 'colorBy', label: '颜色分组（Color By）', kind: 'field' },
      { key: 'facetBy', label: '分面（Facet By）', kind: 'category' },
    ],
    options: [AGG, { key: 'lineStyle', label: '线条样式', kind: 'select', choices: [{ value: 'line', label: '折线' }, { value: 'area', label: '面积' }, { value: 'bar', label: '柱状' }] }, { key: 'missingMode', label: '缺失值', kind: 'select', choices: [{ value: 'break', label: '断开（不画 0）' }, { value: 'zero', label: '置零' }, { value: 'skip', label: '跳过并连线' }] }, { key: 'unitSuffix', label: '单位后缀', kind: 'text' }, { key: 'yMin', label: '纵轴最小值', kind: 'number' }, { key: 'yMax', label: '纵轴最大值', kind: 'number' }, SCALE('yScale', '纵轴刻度'), { key: 'yColor', label: '折线颜色', kind: 'color' }, { key: 'refY', label: '参考线', kind: 'numbers' }, TOPN],
  },
  pareto: {
    group: '统计图',
    label: '帕累托图',
    description: '类目 × 数值：按数量降序 + 累计占比（右轴），定位前 80% 的主因。',
    channels: [
      { key: 'x', label: '横轴（分类）', kind: 'field', required: true },
      { key: 'y', label: '纵轴（数值字段）', kind: 'number', required: true },
    ],
    options: [AGG, { key: 'topN', label: 'Top N', kind: 'number', min: 1, max: 200, step: 1 }, { key: 'unitSuffix', label: '单位后缀', kind: 'text' }],
  },
  scatter: {
    group: '基础图',
    label: '散点图',
    description: '两个数值字段字段；颜色分组字段 类别着色；可切密度视图。',
    channels: [
      { key: 'x', label: '横轴（数值字段）', kind: 'number', required: true },
      { key: 'y', label: '纵轴（数值字段）', kind: 'number', required: true },
      { key: 'colorBy', label: '颜色分组（Color By）', kind: 'field' },
      { key: 'sizeBy', label: '气泡大小（Size By）', kind: 'number' },
      { key: 'errorField', label: '误差范围（Error ±）', kind: 'number' },
      { key: 'facetBy', label: '分面（Facet By）', kind: 'category' },
    ],
    options: [
      { key: 'scatterMode', label: '视图', kind: 'select', choices: [{ value: 'points', label: '散点' }, { value: 'density', label: '密度' }] },
      { key: 'trendline', label: '回归趋势线', kind: 'boolean' },
      { key: 'jitter', label: '抖动点（重叠可见）', kind: 'boolean' },
      { key: 'unitSuffix', label: '单位后缀', kind: 'text' },
      { key: 'limit', label: '最多点数', kind: 'number', min: 10, max: 5000, step: 10 },
      { key: 'xMin', label: '横轴最小值', kind: 'number' },
      { key: 'xMax', label: '横轴最大值', kind: 'number' },
      SCALE('xScale', '横轴刻度'),
      { key: 'yMin', label: '纵轴最小值', kind: 'number' },
      { key: 'yMax', label: '纵轴最大值', kind: 'number' },
      SCALE('yScale', '纵轴刻度'),
      { key: 'palette', label: '系列色板（逗号分隔）', kind: 'colors' },
      { key: 'refX', label: '横向参考线', kind: 'numbers' },
      { key: 'refY', label: '纵向参考线', kind: 'numbers' },
      TOPN,
    ],
  },
  box: {
    group: '基础图',
    label: '箱线图',
    description: '分组字段 × 数值字段；颜色分组字段 生成第二层分组字段；可选原始点抖动。',
    channels: [
      { key: 'x', label: '分组字段', kind: 'category', required: true },
      { key: 'y', label: '数值字段', kind: 'number', required: true },
      { key: 'colorBy', label: '第二分组字段', kind: 'field' },
      { key: 'facetBy', label: '分面（Facet By）', kind: 'category' },
    ],
    options: [{ key: 'showPoints', label: '叠加原始点', kind: 'boolean' }, { key: 'showCI', label: '显示均值置信区间', kind: 'boolean' }, TOPN],
  },
  heatmap: {
    group: '基础图',
    label: '热图',
    description: '列 × 行 × 数值；适合 Wafer×Bin、Site×Bin、参数矩阵。',
    channels: [
      { key: 'x', label: '横轴（列）', kind: 'field', required: true },
      { key: 'y', label: '纵轴（行）', kind: 'field', required: true },
      { key: 'value', label: '数值（色深）', kind: 'number', required: true },
    ],
    options: [
      AGG,
      { key: 'annotate', label: '单元格数值字段', kind: 'boolean' },
      { key: 'scaleMode', label: '色阶', kind: 'select', choices: [{ value: 'global', label: '全矩阵统一' }, { value: 'col', label: '每列单独归一' }] },
      { key: 'sortRows', label: '行排序', kind: 'select', choices: [{ value: 'none', label: '不排序' }, { value: 'label', label: '按标签' }, { value: 'total', label: '按合计' }] },
      { key: 'sortCols', label: '列排序', kind: 'select', choices: [{ value: 'none', label: '不排序' }, { value: 'label', label: '按标签' }, { value: 'total', label: '按合计' }] },
      { key: 'cluster', label: '聚类', kind: 'select', choices: [{ value: 'none', label: '不聚类' }, { value: 'rows', label: '行聚类' }, { value: 'cols', label: '列聚类' }, { value: 'both', label: '行列聚类' }] },
      TOPN,
    ],
  },
  rank: {
    group: '统计图',
    label: '排名条',
    description: '名称 × 数值字段；颜色分组字段 着色；可双向、隐藏名次、排序。',
    channels: [
      { key: 'x', label: '名称字段', kind: 'field', required: true },
      { key: 'y', label: '数值字段', kind: 'number', required: true },
      { key: 'colorBy', label: '颜色分组（Color By）', kind: 'field' },
    ],
    options: [
      AGG, SORT,
      { key: 'diverging', label: '正负双向', kind: 'boolean' },
      { key: 'showRank', label: '显示名次', kind: 'boolean' },
      TOPN,
    ],
  },
  scorecard: {
    group: '统计图',
    label: '指标卡',
    description: '行 × 列 × 数值；自动按列分位给出好/中/差色。',
    channels: [
      { key: 'x', label: '行字段', kind: 'field', required: true },
      { key: 'y', label: '列字段', kind: 'field', required: true },
      { key: 'value', label: '数值字段', kind: 'number', required: true },
    ],
    options: [AGG, TOPN],
  },
  radar: {
    group: '统计图',
    label: '雷达图',
    description: '多个数值字段字段作为轴；按…分组 按类别生成多条画像。',
    channels: [
      { key: 'axes', label: 'Axes（数值字段，多选）', kind: 'multiNumber', required: true },
      { key: 'seriesBy', label: '按…分组', kind: 'field' },
    ],
    options: [
      AGG,
      { key: 'guardrail', label: '警戒线（0–1）', kind: 'number', min: 0, max: 1, step: 0.05 },
      TOPN,
    ],
  },
  control: {
    group: '领域图',
    label: '控制图',
    description: 'X 顺序 × Y 数值字段；可绑中心线/UCL/LCL，不绑定时自动均值 ±3σ。',
    channels: [
      { key: 'x', label: '横轴（顺序）', kind: 'field', required: true },
      { key: 'y', label: '纵轴（数值字段）', kind: 'number', required: true },
      { key: 'center', label: '中心线字段', kind: 'number' },
      { key: 'ucl', label: '上限（UCL）字段', kind: 'number' },
      { key: 'lcl', label: '下限（LCL）字段', kind: 'number' },
    ],
    options: [{ key: 'showRules', label: '标记越界点', kind: 'boolean' }, { key: 'unitSuffix', label: '单位后缀', kind: 'text' }, TOPN],
  },
  combination: {
    group: '统计图',
    label: '组合图',
    description: '横轴 + 柱子数值 + 折线数值；用于数量与比率的双轴对照。',
    channels: [
      { key: 'x', label: '横轴', kind: 'field', required: true },
      { key: 'barField', label: '柱字段（数值字段）', kind: 'number', required: true },
      { key: 'line', label: '线字段（数值字段）', kind: 'number', required: true },
    ],
    options: [{ key: 'lineSuffix', label: '折线单位', kind: 'text' }, TOPN],
  },
  genealogy: {
    group: '专用图',
    label: '谱系图',
    description: '单元 / Die / Lot / Wafer 四层字段；自动生成谱系主干与分支。',
    channels: [
      { key: 'unit', label: '单元字段', kind: 'field', required: true },
      { key: 'die', label: 'Die 字段', kind: 'field', required: true },
      { key: 'lot', label: 'Lot 字段', kind: 'field' },
      { key: 'wafer', label: 'Wafer 字段', kind: 'field' },
    ],
    options: [TOPN],
  },
  distribution_alt: {
    group: '领域图',
    label: '分布视图',
    description: '单数值字段字段 → 概率图 / 运行图 / 移动极差 / ECDF / 小提琴。',
    channels: [
      { key: 'value', label: '数值字段', kind: 'number', required: true },
    ],
    options: [
      { key: 'view', label: '视图', kind: 'select', choices: [
        { value: 'ecdf', label: 'ECDF' },
        { value: 'violin', label: '小提琴' },
        { value: 'run', label: '运行图' },
        { value: 'mr', label: '移动极差' },
        { value: 'probability', label: '概率图' },
      ] },
    ],
  },
  trellis: {
    group: '专用图',
    label: '多片小图',
    description: '按分面字段拆成多片小图；X/Y 是 die 坐标，Value 是 Bin 或参数值字段。',
    channels: [
      { key: 'facetBy', label: '分面（Facet By）', kind: 'category', required: true },
      { key: 'x', label: '横向坐标', kind: 'number', required: true },
      { key: 'y', label: '纵向坐标', kind: 'number', required: true },
      { key: 'value', label: 'Bin / 参数值字段', kind: 'number', required: true },
    ],
    options: [
      { key: 'colorMode', label: '着色', kind: 'select', choices: [{ value: 'bin', label: 'Bin 离散' }, { value: 'param', label: '参数连续' }] },
      { key: 'sortBy', label: '排序', kind: 'select', choices: [{ value: 'label', label: '按标签' }, { value: 'yield', label: '按良率' }] },
      { key: 'notchDeg', label: 'Notch 方向', kind: 'select', choices: [
        { value: 'none', label: '不显示' },
        { value: '90', label: '下（90°）' },
        { value: '270', label: '上（270°）' },
        { value: '180', label: '左（180°）' },
        { value: '0', label: '右（0°）' },
      ] },
      TOPN,
    ],
  },
  corrmatrix: {
    group: '统计图',
    label: '相关矩阵',
    description: '多选数值字段字段 → Pearson / Spearman 相关矩阵。',
    channels: [
      { key: 'axes', label: '参数（多选）', kind: 'multiNumber', required: true },
    ],
    options: [
      { key: 'method', label: '方法', kind: 'select', choices: [{ value: 'pearson', label: 'Pearson' }, { value: 'spearman', label: 'Spearman' }] },
      { key: 'mode', label: '矩阵口径', kind: 'select', choices: [{ value: 'r', label: '相关 r' }, { value: 'partial', label: '偏相关' }] },
    ],
  },
  yield_test_combo: {
    group: '专用图',
    label: '良率 + 测试项',
    description: '左轴逐片良率 %，右轴所选测试项逐片均值；图内可切换测试项和 Wafer/Lot 粒度。',
    channels: [],
    options: [
      { key: 'yMin', label: '良率轴最小（%）', kind: 'number', min: 0, max: 100, step: 1 },
      { key: 'yMax', label: '良率轴最大（%）', kind: 'number', min: 0, max: 100, step: 1 },
      SCALE('yScale', '良率轴刻度'),
      { key: 'y2Min', label: '测试项轴最小', kind: 'number' },
      { key: 'y2Max', label: '测试项轴最大', kind: 'number' },
      SCALE('y2Scale', '测试项轴刻度'),
      { key: 'yColor', label: '良率线颜色', kind: 'color' },
      { key: 'y2Color', label: '测试项线颜色', kind: 'color' },
    ],
  },
  histogram: {
    group: '基础图',
    label: '直方图',
    description: '单数值字段 → 分箱直方图 + 规格限 + 均值/σ。',
    channels: [{ key: 'value', label: '数值字段', kind: 'number', required: true }],
    options: [
      { key: 'bins', label: '分箱数', kind: 'number', min: 5, max: 100, step: 1 },
      { key: 'lsl', label: 'LSL', kind: 'number' },
      { key: 'usl', label: 'USL', kind: 'number' },
    ],
  },
  capability: {
    group: '领域图',
    label: '过程能力',
    description: '单数值字段字段 → 均值/σ + LSL/USL 的能力分布。',
    channels: [{ key: 'value', label: '数值字段', kind: 'number', required: true }],
    options: [
      { key: 'lsl', label: 'LSL', kind: 'number' },
      { key: 'usl', label: 'USL', kind: 'number' },
    ],
  },
  xbar_r: {
    group: '领域图',
    label: '均值-极差控制图',
    description: '子组均值 × 极差 → 均值图 + 极差图；上下限按 A2/D3/D4 系数计算。',
    channels: [
      { key: 'x', label: '子组均值', kind: 'number', required: true },
      { key: 'y', label: '极差 R', kind: 'number', required: true },
    ],
    options: [{ key: 'subgroupSize', label: '子组大小 n', kind: 'number', min: 2, max: 10, step: 1 }, { key: 'unitSuffix', label: '单位后缀', kind: 'text' }],
  },
  imr: {
    group: '领域图',
    label: '单值-移动极差控制图',
    description: '单值 + 移动极差双层控制图。',
    channels: [{ key: 'value', label: '数值字段', kind: 'number', required: true }],
    options: [{ key: 'unitSuffix', label: '单位后缀', kind: 'text' }],
  },
  box_stats: {
    group: '领域图',
    label: '箱线统计表',
    description: '已算好最小值/四分位/中位数/最大值/均值/标准差的表 → 箱线图；自动识别列名。',
    channels: [{ key: 'x', label: '分组字段', kind: 'category', required: true }],
    options: [
      { key: 'boxDim', label: '分组口径', kind: 'select', choices: [{ value: 'wafer', label: '按 Wafer' }, { value: 'lot', label: '按 Lot' }, { value: 'die', label: '按 Die 坐标' }] },
      { key: 'showPoints', label: '叠加原始点', kind: 'boolean' },
      { key: 'showCI', label: '显示均值置信区间', kind: 'boolean' },
      TOPN,
    ],
  },
  wafermap: {
    group: '专用图',
    label: '晶圆图',
    description: 'die 坐标 + Bin/参数值 → 晶圆图；支持 Bin 离散或参数连续着色。',
    channels: [
      { key: 'x', label: '横向坐标', kind: 'number', required: true },
      { key: 'y', label: '纵向坐标', kind: 'number', required: true },
      { key: 'value', label: 'Bin / 参数值', kind: 'number', required: true },
    ],
    options: [
      { key: 'colorMode', label: '着色', kind: 'select', choices: [{ value: 'bin', label: 'Bin 离散' }, { value: 'param', label: '参数连续' }] },
      { key: 'scaleMin', label: '参数最小值', kind: 'number' },
      { key: 'scaleMax', label: '参数最大值', kind: 'number' },
      { key: 'lsl', label: 'LSL', kind: 'number' },
      { key: 'usl', label: 'USL', kind: 'number' },
      { key: 'showGrid', label: '显示网格', kind: 'boolean' },
      { key: 'clipCells', label: '裁剪到晶圆边界', kind: 'boolean' },
      { key: 'showEdge', label: '显示边缘排除', kind: 'boolean' },
      { key: 'notchDeg', label: 'Notch 方向', kind: 'select', choices: [
        { value: 'none', label: '不显示' },
        { value: '90', label: '下（90°）' },
        { value: '270', label: '上（270°）' },
        { value: '180', label: '左（180°）' },
        { value: '0', label: '右（0°）' },
      ], hint: '0°=右，逆时针增大；缺口画在晶圆周上（只标方向，不裁 die）' },
      { key: 'onlyFail', label: '只看失效 die', kind: 'boolean' },
    ],
  },
}

export const RECIPE_TYPES = Object.entries(RECIPE_SCHEMAS).map(([value, s]) => ({ value: value as RecipeChartType, label: s.label, group: s.group }))

const nums = (fields: RecipeField[]) => fields.filter((f) => f.type === 'number')
const byName = (fields: RecipeField[], re: RegExp) => fields.find((f) => re.test(f.key) || re.test(f.label))
/** WaferMap / Trellis 的坐标与值通道：die_x / die_y / bin（或良率/参数），没有就按数值列顺序兜底 */
function coordFields(n: RecipeField[], fields: RecipeField[]): { x: string; y: string; value: string; colorMode: 'bin' | 'param' } {
  const xf = byName(n, /^(die_?)?x$|col|横/i) ?? n[0] ?? fields[0]
  const yf = byName(n, /^(die_?)?y$|row|纵/i) ?? n[1] ?? n[0] ?? fields[0]
  // 有 bin 列优先用 bin（离散 Bin 配色 + Bin 分布图例）；没有才退到良率 / 参数（连续色阶）
  const vf = byName(n, /^bin$/i) ?? byName(n, /bin/i) ?? byName(n, /yield|良率|param|值/i) ?? n[2] ?? n[0] ?? fields[0]
  return { x: xf.key, y: yf.key, value: vf.key, colorMode: /bin/i.test(`${vf.key} ${vf.label}`) ? 'bin' : 'param' }
}
const cats = (fields: RecipeField[]) => fields.filter((f) => f.type === 'category')

export function channelOptions(fields: RecipeField[], kind: ChannelKind): RecipeField[] {
  if (kind === 'number') return nums(fields)
  if (kind === 'category') return cats(fields).length ? cats(fields) : fields
  if (kind === 'multiNumber') return nums(fields)
  return fields
}

/** 切换图类型时，按该组件的通道特点给一组合理默认值。 */
export function makeRecipe(type: RecipeChartType, fields: RecipeField[]): ChartRecipe | null {
  if (!fields.length) return null
  const n = nums(fields)
  const c = cats(fields)
  const base: ChartRecipe = {
    type,
    x: c[0]?.key ?? fields[0].key,
    y: n[0]?.key ?? fields[0].key,
    agg: 'avg',
    topN: 20,
  }
  if (type === 'scatter') return { ...base, x: n[0]?.key ?? base.x, y: n[1]?.key ?? n[0]?.key ?? base.y }
  if (type === 'heatmap' || type === 'scorecard') {
    return { ...base, x: c[0]?.key ?? base.x, y: c[1]?.key ?? c[0]?.key ?? base.y, value: n[0]?.key ?? base.y, agg: 'avg' }
  }
  if (type === 'radar') return { ...base, axes: n.slice(0, 3).map((f) => f.key), seriesBy: c[0]?.key ?? null }
  if (type === 'control') return { ...base, x: fields[0].key, y: n[0]?.key ?? base.y, showRules: true }
  if (type === 'combination') return { ...base, x: c[0]?.key ?? base.x, barField: n[0]?.key ?? base.y, line: n[1]?.key ?? n[0]?.key ?? base.y, lineSuffix: '' }
  if (type === 'genealogy') {
    // 层级用分类列：unit = 外层层级（第一个分类，如 lot），die = 片/颗（第二个分类，如 wafer）
    const keyOf = (re: RegExp) => fields.find((f) => re.test(f.key) || re.test(f.label))?.key
    const unitKey = c[0]?.key ?? fields[0].key
    const dieKey = c[1]?.key ?? c[0]?.key ?? fields[1]?.key ?? fields[0].key
    const lotKey = keyOf(/lot|批/i)
    const waferKey = keyOf(/wafer|片/i)
    return { ...base, unit: unitKey, die: dieKey, lot: lotKey, wafer: waferKey }
  }
  if (type === 'distribution_alt') return { ...base, value: n[0]?.key ?? base.y, view: 'ecdf' }
  if (type === 'trellis') {
    const xy = coordFields(n, fields)
    const facetBy = byName(fields, /facet|分面/i)?.key ?? c[0]?.key ?? base.x
    return { ...base, facetBy, x: xy.x, y: xy.y, value: xy.value, colorMode: xy.colorMode, sortBy: 'label', notchDeg: 90 }
  }
  if (type === 'corrmatrix') return { ...base, axes: n.slice(0, 4).map((f) => f.key), method: 'pearson' }
  if (type === 'histogram') return { ...base, value: n[0]?.key ?? base.y, bins: 30 }
  if (type === 'bar') return { ...base, vertical: true }
  if (type === 'capability') return { ...base, value: n[0]?.key ?? base.y }
  if (type === 'xbar_r') return { ...base, x: n[0]?.key ?? base.x, y: n[1]?.key ?? n[0]?.key ?? base.y, subgroupSize: 5 }
  if (type === 'imr') return { ...base, value: n[0]?.key ?? base.y }
  if (type === 'box_stats') return { ...base, x: c[0]?.key ?? base.x, boxDim: 'wafer' }
  if (type === 'wafermap') {
    const xy = coordFields(n, fields)
    return { ...base, x: xy.x, y: xy.y, value: xy.value, colorMode: xy.colorMode, notchDeg: 90, showGrid: true }
  }
  if (type === 'box') return { ...base, x: c[0]?.key ?? base.x, y: n[0]?.key ?? base.y }
  if (type === 'rank') return { ...base, x: c[0]?.key ?? base.x, y: n[0]?.key ?? base.y, sort: 'desc' }
  if (type === 'pareto') return { ...base, x: c[0]?.key ?? base.x, y: n[0]?.key ?? base.y, agg: 'sum' }
  return base
}
