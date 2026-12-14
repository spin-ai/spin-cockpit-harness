/** 迷你趋势（sparkline）：表格 / 卡片 / KPI 内联使用；支持区间带与末点标记。 */
export function Sparkline({
  values,
  width = 132,
  height = 40,
  color = 'var(--primary)',
  band,
  showLast = true,
  showArea = false,
  ariaLabel = 'sparkline',
}: {
  values: number[]
  width?: number
  height?: number
  color?: string
  band?: { from: number; to: number; color?: string }
  showLast?: boolean
  showArea?: boolean
  ariaLabel?: string
}) {
  const vals = (values ?? []).map((v) => (Number.isFinite(v) ? v : 0))
  if (!vals.length) return <div className="cf-empty" style={{ width, height }}>暂无数据</div>
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const span = max - min
  const xOf = (i: number) => (vals.length <= 1 ? width / 2 : (i / (vals.length - 1)) * width)
  const yOf = (v: number) => (span <= 0 ? height / 2 : height - ((v - min) / span) * (height - 6) - 3)
  const pts = vals.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={ariaLabel}>
      {band ? (
        <rect x="0" y={yOf(band.to)} width={width} height={Math.max(1, yOf(band.from) - yOf(band.to))} fill={band.color ?? 'var(--amber)'} opacity="0.12" />
      ) : null}
      {showArea ? <polygon points={`0,${height} ${pts} ${width},${height}`} fill={color} opacity="0.1" /> : null}
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
      {showLast ? <circle cx={xOf(vals.length - 1)} cy={yOf(vals[vals.length - 1])} r="2.4" fill={color} /> : null}
      <title>{`${vals.length} 点 · min ${min} · max ${max}`}</title>
    </svg>
  )
}
