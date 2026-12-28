import { memo, useCallback, useMemo } from 'react'
import { WaferLegend } from './WaferLegend'
import { FrameWidthCtx, useChartWidth } from './frame'
import { applyComputed, buildRecipeChart, buildRecipeFacets, normalizeRecipeTable, type ChartRecipe, type RecipeChartData, type RecipeTable } from './recipe'
import { SkiaChart, type SkiaBrushInfo } from '../skia/SkiaChart'
import { drawRecipeChart } from '../skia/drawRecipe'
import { RECIPE_SCHEMAS } from './recipeSchema'

function filterHiddenData(data: RecipeChartData, hidden?: Set<string>): RecipeChartData {
  if (!hidden?.size) return data
  if (data.kind === 'line') {
    const series = data.series.filter((s) => !hidden.has(s.key))
    return { ...data, series }
  }
  if (data.kind === 'scatter') {
    return { ...data, points: data.points.filter((p) => !(p.label && hidden.has(p.label))) }
  }
  if (data.kind === 'wafermap') {
    return { ...data, cells: data.cells.filter((c) => !hidden.has(`Bin${c.bin}`)) }
  }
  return data
}

const RecipeCanvas = memo(function RecipeCanvas({
  data, recipe, width, height, selected, maxRows, ariaLabel, onPick, onHover, onBrush, hidden, zoomable,
}: {
  data: RecipeChartData
  recipe: ChartRecipe
  width: number
  height: number
  selected?: string | null
  maxRows: number
  ariaLabel: string
  onPick?: (value: string) => void
  onHover?: (value: string | null) => void
  onBrush?: (info: SkiaBrushInfo) => void
  hidden?: Set<string>
  zoomable?: boolean
}) {
  const shown = useMemo(() => filterHiddenData(data, hidden), [data, hidden])
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, frame: Parameters<typeof drawRecipeChart>[1]) =>
      drawRecipeChart(ctx, frame, shown, recipe, { selected, maxRows }),
    [shown, recipe, selected, maxRows],
  )
  return (
    <SkiaChart
      draw={draw}
      width={width}
      height={height}
      ariaLabel={ariaLabel}
      selected={selected}
      onPick={onPick}
      onHover={onHover}
      onBrush={onBrush}
      zoomable={zoomable}
    />
  )
}, (a, b) =>
  a.data === b.data && a.recipe === b.recipe && a.width === b.width && a.height === b.height
  && a.selected === b.selected && a.maxRows === b.maxRows && a.ariaLabel === b.ariaLabel && a.hidden === b.hidden && a.onBrush === b.onBrush && a.zoomable === b.zoomable)

function describeAxis(recipe: ChartRecipe): string {
  const parts: string[] = []
  const range = (lo?: number | null, hi?: number | null) => (lo != null || hi != null ? `${lo ?? '自'}–${hi ?? '自'}` : '')
  const yRange = range(recipe.yMin, recipe.yMax)
  if (yRange) parts.push(`左轴 ${yRange}`)
  if (recipe.yScale === 'log') parts.push('左轴 log')
  if (recipe.yColor) parts.push(`左轴色 ${recipe.yColor}`)
  if (recipe.type === 'yield_test_combo') {
    const r = range(recipe.y2Min, recipe.y2Max)
    if (r) parts.push(`右轴 ${r}`)
    if (recipe.y2Scale === 'log') parts.push('右轴 log')
    if (recipe.y2Color) parts.push(`右轴色 ${recipe.y2Color}`)
  } else {
    const xr = range(recipe.xMin, recipe.xMax)
    if (xr) parts.push(`横轴 ${xr}`)
    if (recipe.xScale === 'log') parts.push('横轴 log')
  }
  return parts.join(' · ')
}

/** 晶圆图：画布宽度按图例之外的实际区域测，避免外层总宽被压扁成椭圆 */
function WaferMapView({
  data, recipe, width, height, maxRows, selected, onPick, hidden, onToggleLegend, onHover, onBrush, zoomable, description,
}: {
  data: Extract<RecipeChartData, { kind: 'wafermap' }>
  recipe: ChartRecipe
  width: number
  height: number
  maxRows: number
  selected?: string | null
  onPick?: (v: string) => void
  hidden?: Set<string>
  onToggleLegend?: (key: string) => void
  onHover?: (info: unknown) => void
  onBrush?: (info: SkiaBrushInfo) => void
  zoomable?: boolean
  description?: string
}) {
  const fallback = Math.max(220, width - 132)
  const { ref, width: areaWidth } = useChartWidth<HTMLDivElement>(fallback)
  const drawWidth = Math.max(1, areaWidth || fallback)
  const drawHeight = Math.min(height, Math.max(220, drawWidth - 124))
  const vals = data.cells.map((c) => c.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const scale = recipe.scaleMin != null && recipe.scaleMax != null
    ? { min: recipe.scaleMin, max: recipe.scaleMax }
    : vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : { min: 0, max: 1 }
  const counts = new Map<number, number>()
  for (const c of data.cells) counts.set(c.bin, (counts.get(c.bin) ?? 0) + 1)
  const bins = [...counts.entries()].map(([bin, count]) => ({ bin, count })).sort((a, b) => a.bin - b.bin)
  return (
    <div className="wafer-card">
      <div className="wafer-chart-area" ref={ref}>
        <RecipeCanvas
          data={data}
          recipe={recipe}
          width={drawWidth}
          height={drawHeight}
          maxRows={maxRows}
          ariaLabel={`晶圆图${description ? `：${description}` : ''}`}
          selected={selected}
          hidden={hidden}
          onPick={onPick}
          onHover={onHover ? (v) => onHover(v) : undefined}
          onBrush={onBrush}
          zoomable={zoomable}
        />
      </div>
      <WaferLegend
        mode={data.colorMode}
        bins={bins}
        hidden={hidden}
        onToggleBin={onToggleLegend ? (bin) => onToggleLegend(`Bin${bin}`) : undefined}
        scale={scale}
        lsl={recipe.lsl}
        usl={recipe.usl}
      />
    </div>
  )
}

function renderSkia(
  data: RecipeChartData,
  recipe: ChartRecipe,
  width: number,
  height: number,
  maxRows: number,
  selected?: string | null,
  onPick?: (v: string) => void,
  hidden?: Set<string>,
  onToggleLegend?: (key: string) => void,
  onHover?: (info: unknown) => void,
  onBrush?: (info: SkiaBrushInfo) => void,
  zoomable?: boolean,
  description?: string,
) {
  // 图例仍由 HTML 承担（可点击隐显）；绘图本体走 Skia canvas
  if (data.kind === 'wafermap') {
    return (
      <WaferMapView
        data={data}
        recipe={recipe}
        width={width}
        height={height}
        maxRows={maxRows}
        selected={selected}
        onPick={onPick}
        hidden={hidden}
        onToggleLegend={onToggleLegend}
        onHover={onHover}
        onBrush={onBrush}
        zoomable={zoomable}
        description={description}
      />
    )
  }
  const legend: { key: string; label: string; color: string }[] = data.kind === 'line'
    ? (data.series.length > 1 ? data.series.map((s) => ({ key: s.key, label: s.label, color: s.color })) : [])
    : data.kind === 'scatter'
      ? (data.legend ?? []).map((l) => ({ key: l.label, label: l.label, color: l.color }))
      : []
  return (
    <>
      <RecipeCanvas
        data={data}
        recipe={recipe}
        width={width}
        height={height}
        maxRows={maxRows}
        ariaLabel={`${RECIPE_SCHEMAS[recipe.type]?.label || recipe.type}${description ? `：${description}` : ''}`}
        selected={selected}
        hidden={hidden}
        onPick={onPick}
        onHover={onHover ? (v) => onHover(v) : undefined}
        onBrush={onBrush}
        zoomable={zoomable}
      />
      {legend.length ? (
        <div className="recipe-legend">
          {legend.map((s) => {
            const off = !!hidden?.has(s.key)
            const toggle = onToggleLegend ? () => onToggleLegend(s.key) : undefined
            return (
              <span
                key={s.key}
                className={off ? 'off' : undefined}
                title={toggle ? (off ? '显示这一系列' : '隐藏这一系列') : undefined}
                style={toggle ? { cursor: 'pointer', opacity: off ? 0.45 : 1 } : undefined}
                onClick={toggle}
              >
                <i style={{ background: s.color }} />{s.label}
              </span>
            )
          })}
        </div>
      ) : null}
    </>
  )
}

/** 按 Chart Recipe 把结果表渲染成图；支持 facetBy 通用小倍数。 */
export function RecipeChart({
  table,
  recipe,
  height = 220,
  maxRows = 20,
  selectedValue = null,
  onPickValue,
  hidden,
  onToggleLegend,
  onHover,
  onBrush,
  zoomable = false,
  precomputedData,
  precomputedFacets,
  loading,
}: {
  table: RecipeTable | null | undefined
  recipe: ChartRecipe
  height?: number
  maxRows?: number
  selectedValue?: string | null
  onPickValue?: (value: string) => void
  /** 图例隐藏的系列 key（由调用方持有，点图例时通过 onToggleLegend 改） */
  hidden?: Set<string>
  onToggleLegend?: (key: string) => void
  /** 悬停 / 刷选回调（原样透传给具体图表，便于外部联动与提示） */
  onHover?: (info: unknown) => void
  onBrush?: (info: SkiaBrushInfo) => void
  /** 允许画布滚轮缩放 / Shift+拖拽平移（主图开启；概览缩略图默认关闭） */
  zoomable?: boolean
  /** DuckDB 等外部数据源直接给图表数据（跳过本地表格 buildRecipeChart） */
  precomputedData?: RecipeChartData | null
  precomputedFacets?: { label: string; data: RecipeChartData }[]
  loading?: boolean
}) {
  const { ref, width } = useChartWidth<HTMLDivElement>(460)
  const data = useMemo(() => {
    if (precomputedData !== undefined) return precomputedData
    return recipe.type === 'yield_test_combo' ? null : buildRecipeChart(table, recipe)
  }, [precomputedData, table, recipe])
  const facets = useMemo(() => {
    if (precomputedFacets) return precomputedFacets
    return recipe.type === 'yield_test_combo' ? [] : (recipe.facetBy ? buildRecipeFacets(table, recipe) : [])
  }, [precomputedFacets, table, recipe])
  const meta = useMemo(() => {
    const fields = normalizeRecipeTable(applyComputed(table, recipe.computed)).fields
    const labelOf = (key?: string | null) => fields.find((f) => f.key === key)?.label ?? key ?? '—'
    const value = (recipe.type === 'heatmap' || recipe.type === 'scorecard') ? ` · Value ${labelOf(recipe.value)}` : ''
    const axisNote = describeAxis(recipe)
    if (recipe.type === 'yield_test_combo') {
      const t = recipe.tests?.find((x) => x.test_num === recipe.testNum)
      return `左轴良率 % · 右轴 ${t?.test_txt ?? (recipe.testNum != null ? `T${recipe.testNum}` : '测试项')} · 按 ${recipe.groupBy === 'lot' ? 'Lot' : 'Wafer'}${axisNote ? ` · ${axisNote}` : ''}`
    }
    return `${recipe.facetBy ? `分面 ${labelOf(recipe.facetBy)} · ` : ''}X ${labelOf(recipe.x)} · Y ${labelOf(recipe.y)}${recipe.colorBy ? ` · Color ${labelOf(recipe.colorBy)}` : ''}${value} · ${RECIPE_SCHEMAS[recipe.type]?.label || recipe.type}${axisNote ? ` · ${axisNote}` : ''}`
  }, [table, recipe])

  if (loading) {
    return <div className="cf-empty" ref={ref}>DuckDB 查询中…</div>
  }
  if (recipe.type === 'yield_test_combo') {
    // 原版依赖 yieldmind 后端的 wafermap 接口（useWafermaps）；插件里没有这份数据源，改成明确说明而不是假装出图
    return <div className="cf-empty" ref={ref}>良率 + 测试项组合图要连 YieldMind 的晶圆数据；分析面板里请用散点 / 折线 / 帕累托。</div>
  }
  if (!data && !facets.length) {
    return <div className="cf-empty" ref={ref}>当前字段组合无法生成图表：请检查 X / Y / Value 是否为有效字段，或换一种图表类型。</div>
  }
  return (
    <FrameWidthCtx.Provider value={width}>
    <div ref={ref}>
      <div className="chart-note recipe-meta">{meta}</div>
      {facets.length ? (
        <div className="recipe-facets">
          {facets.map((f) => (
            <div className="recipe-facet" key={f.label}>
              <div className="recipe-facet-title">{f.label}</div>
              {renderSkia(f.data, recipe, Math.max(220, Math.floor((width - 16) / (facets.length > 4 ? 3 : 2))), Math.max(140, Math.round(height / 2)), Math.min(maxRows, 12), selectedValue, onPickValue, hidden, onToggleLegend, onHover, onBrush, zoomable, meta)}
            </div>
          ))}
        </div>
      ) : data ? renderSkia(data, recipe, width, height, maxRows, selectedValue, onPickValue, hidden, onToggleLegend, onHover, onBrush, zoomable, meta) : null}
    </div>
    </FrameWidthCtx.Provider>
  )
}
