import { useMemo } from 'react'
import { BarChart } from './BarChart'
import { ParetoChart } from './ParetoChart'
import { BoxPlotChart } from './BoxPlotChart'
import { CombinationChart } from './CombinationChart'
import { ControlChart, XBarRChart } from './ControlChart'
import { CorrMatrixChart } from './CorrMatrixChart'
import { DistributionAltChart } from './DistributionAltChart'
import { GenealogyTree } from './GenealogyTree'
import { CapabilityChart } from './CapabilityChart'
import { HeatmapChart } from './HeatmapChart'
import { HistogramChart } from './HistogramChart'
import { RadarChart } from './RadarChart'
import { RankBars } from './RankBars'
import { ScorecardChart } from './ScorecardChart'
import { ScatterChart } from './ScatterChart'
import { TrendChart } from './TrendChart'
import { WaferTrellis } from './WaferTrellis'
import { WaferMapChart } from './WaferMapChart'
import { WaferLegend } from './WaferLegend'
import { FrameWidthCtx, useChartWidth } from './frame'
import { applyComputed, buildRecipeChart, buildRecipeFacets, normalizeRecipeTable, type ChartRecipe, type RecipeChartData, type RecipeTable } from './recipe'
import type { GenLane, GenNode } from './GenealogyTree'

const TYPE_LABEL: Record<ChartRecipe['type'], string> = {
  bar: '柱状图', line: '折线图', scatter: '散点图', box: '箱线图', heatmap: '热图',
  rank: '排名条', scorecard: 'Scorecard', radar: '雷达图', control: '控制图',
  combination: '组合图', genealogy: '谱系图', distribution_alt: '分布视图',
  trellis: 'Trellis', corrmatrix: '相关矩阵', yield_test_combo: '良率+测试项组合', histogram: '直方图', capability: '过程能力', xbar_r: 'XBar-R', imr: 'I-MR', box_stats: '箱线统计', wafermap: '晶圆图', pareto: '帕累托图',
}

/** 轴配置摘要（写进图表副标题，便于截图/导出后仍知道口径） */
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

function renderData(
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
  onBrush?: (info: unknown) => void,
) {
  switch (data.kind) {
    case 'bar':
      return (
        <div style={{ maxHeight: height + 60, overflowY: 'auto' }}>
          <BarChart
            rows={data.rows.slice(0, Math.max(1, maxRows))}
            width={width}
            /* 原版柱子固定 240 高（卡片里的默认值）；整页里要跟着面板高 */
            height={height}
            vertical={recipe.vertical ?? true}
            refValues={recipe.refY}
            highlight={selected}
            onPick={onPick ? (r) => onPick(r.label) : undefined}
            onHover={onHover}
            valueFormat={(v) => `${Number(v.toPrecision(5))}${recipe.unitSuffix ?? ''}`}
          />
        </div>
      )
    case 'line':
      return (
        <>
          <TrendChart
            series={data.series}
            labels={data.labels}
            width={width}
            height={height}
            valueSuffix={recipe.unitSuffix ?? ''}
            yDomain={recipe.yMin != null || recipe.yMax != null ? [recipe.yMin ?? null, recipe.yMax ?? null] : null}
            yScale={recipe.yScale}
            bands={(recipe.refY ?? []).map((v) => ({ value: v }))}
            area={recipe.lineStyle === 'area'}
            bars={recipe.lineStyle === 'bar'}
            selected={selected}
            hidden={hidden}
            onHover={onHover}
            onBrush={onBrush}
            onPoint={onPick ? (_i, label) => onPick(label) : undefined}
          />
          {data.series.length > 1 ? (
            <div className="recipe-legend">
              {data.series.map((s) => {
                const off = !!hidden?.has(s.key)
                return (
                  <span
                    key={s.key}
                    className={off ? 'off' : undefined}
                    title={onToggleLegend ? (off ? '显示这一系列' : '隐藏这一系列') : undefined}
                    style={onToggleLegend ? { cursor: 'pointer', opacity: off ? 0.45 : 1 } : undefined}
                    onClick={onToggleLegend ? () => onToggleLegend(s.key) : undefined}
                  >
                    <i style={{ background: s.color }} />{s.label}
                  </span>
                )
              })}
            </div>
          ) : null}
        </>
      )
    case 'box':
      return <BoxPlotChart groups={data.groups} width={width} height={height} showPoints={recipe.showPoints !== false} onPick={onPick} />
    case 'heatmap':
      return (
        <HeatmapChart
          rows={data.rows}
          cols={data.cols}
          values={data.values}
          height={height}
          format={(v) => Number(v.toPrecision(5)).toString()}
          corner={data.valueLabel}
          annotate={recipe.annotate !== false}
          scaleMode={recipe.scaleMode ?? 'global'}
          sortRows={recipe.sortRows ?? 'none'}
          sortCols={recipe.sortCols ?? 'none'}
          cluster={recipe.cluster ?? 'none'}
          onPick={onPick ? (row) => onPick(row) : undefined}
          onHover={onHover}
        />
      )
    case 'rank':
      return (
        <RankBars
          rows={data.rows}
          format={(v) => `${Number(v.toPrecision(5))}${recipe.unitSuffix ?? ''}`}
          diverging={recipe.diverging}
          showRank={recipe.showRank !== false}
          selected={selected}
          onPick={onPick ? (r) => onPick(r.name) : undefined}
        />
      )
    case 'scorecard':
      return <div style={{ overflowX: 'auto' }}><ScorecardChart rows={data.rows} cols={data.cols} width={width} onPick={onPick ? (row) => onPick(row.name) : undefined} /></div>
    case 'radar':
      return <RadarChart axes={data.axes} series={data.series} width={width} height={height} guardrail={recipe.guardrail} hidden={hidden} onHover={onHover} />
    case 'control':
      return (
        <ControlChart
          series={data.series}
          labels={data.labels}
          center={data.center}
          ucl={data.ucl}
          lcl={data.lcl}
          rules={data.rules}
          valueFormat={(v) => `${Number(v.toPrecision(5))}${recipe.unitSuffix ?? ''}`}
          onPick={onPick ? (i) => onPick(data.labels[i] ?? String(i)) : undefined}
          width={width}
          height={height}
        />
      )
    case 'combination':
      return (
        <CombinationChart
          data={data.data}
          barLabel={data.barLabel}
          lineLabel={data.lineLabel}
          lineSuffix={recipe.lineSuffix ?? recipe.unitSuffix ?? ''}
          hidden={hidden}
          onHover={onHover}
          onPick={onPick ? (pt) => onPick(pt.label) : undefined}
          width={width}
          height={height}
        />
      )
    case 'genealogy':
      return (
        <div style={{ overflowX: 'auto' }}>
          <GenealogyTree trunk={data.trunk as unknown as GenNode[]} lanes={data.lanes as unknown as GenLane[]} onPick={onPick ? (node) => onPick(node.title) : undefined} />
        </div>
      )
    case 'distribution_alt':
      return (
        <DistributionAltChart
          kind={data.view}
          samples={data.samples}
          probabilityPlot={data.probabilityPlot}
          runChart={data.runChart}
          movingRange={data.movingRange}
          width={width}
          height={height}
          onBrush={onBrush}
        />
      )
    case 'wafermap': {
      const vals = data.cells.map((c) => c.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      const scale = recipe.scaleMin != null && recipe.scaleMax != null
        ? { min: recipe.scaleMin, max: recipe.scaleMax }
        : vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : { min: 0, max: 1 }
      const counts = new Map<number, number>()
      for (const c of data.cells) counts.set(c.bin, (counts.get(c.bin) ?? 0) + 1)
      const bins = [...counts.entries()].map(([bin, count]) => ({ bin, count })).sort((a, b) => a.bin - b.bin)
      // undefined = 默认朝下 90°（行业惯例）；null / 'none' = 不画缺口
      const notchDeg = recipe.notchDeg === undefined ? 90 : recipe.notchDeg == null || String(recipe.notchDeg) === 'none' ? null : Number(recipe.notchDeg)
      const geometry = notchDeg != null || recipe.showEdge === true
        ? { cols: data.n, rows: data.n, notch_deg: notchDeg, edge_exclude: 0.03 }
        : null
      return (
        <div className="wafer-card">
          <WaferMapChart
            cells={data.cells}
            n={data.n}
            geometry={geometry}
            colorMode={data.colorMode}
            scale={scale}
            spec={recipe.lsl != null || recipe.usl != null ? { lsl: recipe.lsl, usl: recipe.usl } : undefined}
            showGrid={recipe.showGrid !== false}
            clipCells={recipe.clipCells !== false}
            showEdge={recipe.showEdge === true}
            size={Math.min(420, Math.max(220, width - 8))}
            showStats={false}
            hidden={hidden}
            onHover={onHover}
          />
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
    case 'box_stats':
      return <BoxPlotChart groups={data.groups} width={width} height={height} showPoints={recipe.showPoints !== false} showCI={recipe.showCI !== false} lsl={recipe.lsl} usl={recipe.usl} />
    case 'xbar_r':
      return (
        <XBarRChart
          width={width}
          data={{
            points: data.points,
            ranges: data.ranges,
            xbar: data.xbar,
            rbar: data.rbar,
            ucl: data.ucl,
            lcl: data.lcl,
            ucl_r: data.uclR,
            lcl_r: data.lclR,
            subgroupSize: data.subgroupSize,
            rules: data.rules,
          }}
        />
      )
    case 'imr':
      return (
        <div className="rows">
          <ControlChart
            series={data.points}
            labels={data.labels}
            center={data.xbar}
            ucl={data.ucl}
            lcl={data.lcl}
            width={width}
            height={160}
          />
          <div style={{ marginTop: 8 }}>
            <ControlChart
              series={data.mr}
              labels={data.labels.slice(1)}
              center={data.mrbar}
              ucl={data.uclMr}
              lcl={0}
              color="#A78BFA"
              width={width}
              height={100}
            />
          </div>
        </div>
      )
    case 'histogram':
      return (
        <HistogramChart
          data={{ counts: data.counts, edges: data.edges }}
          spec={recipe.lsl != null && recipe.usl != null ? { from: recipe.lsl, to: recipe.usl, label: '规格限' } : undefined}
          stats={{ mean: data.mean, std: data.std }}
          height={height}
          width={width}
          hidden={hidden}
          onBrush={onBrush}
        />
      )
    case 'capability':
      return (
        <CapabilityChart
          data={{ mean: data.mean, std: data.std, lsl: data.lsl, usl: data.usl }}
          height={height}
          width={width}
        />
      )
    case 'trellis':
      return (
        <div style={{ overflowX: 'auto' }}>
          <WaferTrellis
            items={data.items.map((it) => ({ ...it, notch_deg: recipe.notchDeg === undefined ? 90 : recipe.notchDeg }))}
            colorMode={data.colorMode}
            sortBy={data.sortBy}
            active={selected ?? undefined}
            onPick={onPick}
            hidden={hidden}
            onHover={onHover}
            onBrush={onBrush}
            size={Math.max(48, Math.min(96, Math.floor(width / Math.max(2, Math.min(data.items.length, 6))) - 8))}
          />
        </div>
      )
    case 'corrmatrix':
      return <div style={{ overflowX: 'auto' }}><CorrMatrixChart names={data.names} matrix={data.matrix} maxHeight={height + 120} /></div>
    case 'pareto':
      return (
        <ParetoChart
          data={data.rows}
          height={height}
          valueLabel={recipe.unitSuffix ? '值' : '数量'}
          unit={recipe.unitSuffix ?? ''}
          hidden={hidden}
          onHover={onHover}
          onPick={onPick ? (name) => onPick(name) : undefined}
        />
      )
    default: {
      // 图例隐藏：散点按 colorBy 的分组（写在 point.label 上）过滤
      const pts = hidden && hidden.size ? data.points.filter((p) => !(p.label && hidden.has(p.label))) : data.points
      return (
        <>
          <ScatterChart
            points={pts}
            xLabel={data.xLabel}
            yLabel={data.yLabel}
            width={width}
            height={height}
            mode={recipe.scatterMode ?? 'points'}
            xDomain={recipe.xMin != null || recipe.xMax != null ? [recipe.xMin ?? null, recipe.xMax ?? null] : null}
            yDomain={recipe.yMin != null || recipe.yMax != null ? [recipe.yMin ?? null, recipe.yMax ?? null] : null}
            xScale={recipe.xScale}
            yScale={recipe.yScale}
            refX={recipe.refX}
            refY={recipe.refY}
            onHover={onHover ? (idx) => onHover(idx == null ? null : (pts[idx]?.label ?? '')) : undefined}
          />
          {data.legend?.length ? (
            <div className="recipe-legend">
              {data.legend.map((l) => {
                const off = !!hidden?.has(l.label)
                return (
                  <span
                    key={l.label}
                    className={off ? 'off' : undefined}
                    title={onToggleLegend ? (off ? '显示这一系列' : '隐藏这一系列') : undefined}
                    style={onToggleLegend ? { cursor: 'pointer', opacity: off ? 0.45 : 1 } : undefined}
                    onClick={onToggleLegend ? () => onToggleLegend(l.label) : undefined}
                  >
                    <i style={{ background: l.color }} />{l.label}
                  </span>
                )
              })}
            </div>
          ) : null}
        </>
      )
    }
  }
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
  onBrush?: (info: unknown) => void
}) {
  const { ref, width } = useChartWidth<HTMLDivElement>(460)
  const data = useMemo(() => recipe.type === 'yield_test_combo' ? null : buildRecipeChart(table, recipe), [table, recipe])
  const facets = useMemo(() => recipe.type === 'yield_test_combo' ? [] : (recipe.facetBy ? buildRecipeFacets(table, recipe) : []), [table, recipe])
  const meta = useMemo(() => {
    const fields = normalizeRecipeTable(applyComputed(table, recipe.computed)).fields
    const labelOf = (key?: string | null) => fields.find((f) => f.key === key)?.label ?? key ?? '—'
    const value = (recipe.type === 'heatmap' || recipe.type === 'scorecard') ? ` · Value ${labelOf(recipe.value)}` : ''
    const axisNote = describeAxis(recipe)
    if (recipe.type === 'yield_test_combo') {
      const t = recipe.tests?.find((x) => x.test_num === recipe.testNum)
      return `左轴良率 % · 右轴 ${t?.test_txt ?? (recipe.testNum != null ? `T${recipe.testNum}` : '测试项')} · 按 ${recipe.groupBy === 'lot' ? 'Lot' : 'Wafer'}${axisNote ? ` · ${axisNote}` : ''}`
    }
    return `${recipe.facetBy ? `分面 ${labelOf(recipe.facetBy)} · ` : ''}X ${labelOf(recipe.x)} · Y ${labelOf(recipe.y)}${recipe.colorBy ? ` · Color ${labelOf(recipe.colorBy)}` : ''}${value} · ${TYPE_LABEL[recipe.type]}${axisNote ? ` · ${axisNote}` : ''}`
  }, [table, recipe])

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
              {renderData(f.data, recipe, Math.max(220, Math.floor((width - 16) / (facets.length > 4 ? 3 : 2))), Math.max(140, Math.round(height / 2)), Math.min(maxRows, 12), selectedValue, onPickValue, hidden, onToggleLegend, onHover, onBrush)}
            </div>
          ))}
        </div>
      ) : data ? renderData(data, recipe, width, height, maxRows, selectedValue, onPickValue, hidden, onToggleLegend, onHover, onBrush) : null}
    </div>
    </FrameWidthCtx.Provider>
  )
}
