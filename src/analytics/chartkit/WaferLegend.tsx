import { seqColor } from './wafer'
import { binColor } from './theme'

export interface LegendBin {
  bin: number
  count: number
}

/** 晶圆图图例：Bin 模式=离散色块（可点击隐藏）；参数模式=连续色阶条（含规格限刻度）。 */
export function WaferLegend({
  mode,
  bins = [],
  hidden,
  onToggleBin,
  scale,
  units,
  lsl,
  usl,
}: {
  mode: 'bin' | 'param'
  bins?: LegendBin[]
  hidden?: Set<string>
  onToggleBin?: (bin: number) => void
  scale?: { min: number; max: number }
  units?: string | null
  lsl?: number | null
  usl?: number | null
}) {
  if (mode === 'param') {
    const lo = scale?.min ?? 0
    const hi = scale?.max ?? 1
    const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo || 1)) * 100))}%`
    const stops = Array.from({ length: 11 }, (_, i) => seqColor(i / 10))
    return (
      <div className="wafer-legend">
        <div className="wl-title">参数色阶{units ? `（${units}）` : ''}</div>
        <div className="wl-bar" style={{ background: `linear-gradient(90deg, ${stops.join(',')})` }}>
          {lsl != null ? <i className="wl-tick" style={{ left: pct(lsl) }} title={`LSL ${lsl}`} /> : null}
          {usl != null ? <i className="wl-tick" style={{ left: pct(usl) }} title={`USL ${usl}`} /> : null}
        </div>
        <div className="wl-range">
          <span>{lo.toPrecision(4)}</span>
          <span>{hi.toPrecision(4)}</span>
        </div>
        {lsl != null || usl != null ? (
          <div className="wl-note">
            规格：{lsl != null ? lsl.toPrecision(4) : '—'} – {usl != null ? usl.toPrecision(4) : '—'} · 深红描边=超规格
          </div>
        ) : null}
      </div>
    )
  }

  const total = bins.reduce((a, b) => a + b.count, 0) || 1
  return (
    <div className="wafer-legend">
      <div className="wl-title">Bin 分布</div>
      {bins.map((b) => {
        const off = hidden?.has(`Bin${b.bin}`)
        return (
          <div
            key={b.bin}
            className={`wl-row${off ? ' off' : ''}`}
            onClick={() => onToggleBin?.(b.bin)}
            title="点击切换显隐"
          >
            <i className="sw" style={{ background: binColor(b.bin) }} />
            <span>Bin{b.bin}</span>
            <span className="wl-n">{b.count}</span>
            <span className="wl-p">{(b.count / total * 100).toFixed(1)}%</span>
          </div>
        )
      })}
    </div>
  )
}
