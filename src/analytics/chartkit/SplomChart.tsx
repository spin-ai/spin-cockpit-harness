import { useState } from 'react'
import { PALETTE, svgLocal, useFrameWidth } from './frame'

/** 散点矩阵 SPLOM：n×n 小倍数，对角显示变量名，上三角散点，下三角相关系数。 */
export function SplomChart({
  names,
  labels,
  series,
  corr,
  size,
  maxParams = 8,
  onPick,
  onHover,
  onBrush,
}: {
  /** 列键（与 series / corr 对齐，如 T123） */
  names: string[]
  /** 显示名（参数文本） */
  labels?: string[]
  series: Record<string, number[]>
  /** 相关系数矩阵（与 names 同序） */
  corr?: number[][]
  /** 单元格边长（px）；不传时按容器宽度自适应 */
  size?: number
  maxParams?: number
  onPick?: (i: number, j: number) => void
  onHover?: (i: number, j: number | null) => void
  /** 框选某个散点格内的样本（返回样本索引） */
  onBrush?: (indices: number[]) => void
}) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null)
  const [box, setBox] = useState<{ i: number; j: number; x0: number; y0: number; x1: number; y1: number } | null>(null)
  const frameW = useFrameWidth()
  const keys = names.slice(0, maxParams)
  const n = keys.length
  if (n < 2) return <div className="cf-empty">需 ≥ 2 个参数</div>
  /** 自适应：容器越宽格子越大（56–120），避免固定 84 在小卡片里溢出 */
  const cellSize = size ?? (frameW ? Math.max(56, Math.min(120, Math.floor((frameW - 8 * (n - 1)) / n))) : 84)
  const nameOf = (i: number) => (labels?.[i] ?? keys[i]).replace(/^T/, '')
  const cell = (i: number, j: number) => {
    const xs = series[keys[j]] ?? []
    const ys = series[keys[i]] ?? []
    const m = Math.min(xs.length, ys.length)
    if (!m) return <div className="cf-empty" style={{ width: cellSize, height: cellSize }} />
    const xlo = Math.min(...xs.slice(0, m)), xhi = Math.max(...xs.slice(0, m)), xspan = xhi - xlo || 1
    const ylo = Math.min(...ys.slice(0, m)), yhi = Math.max(...ys.slice(0, m)), yspan = yhi - ylo || 1
    const step = Math.max(1, Math.floor(m / 220))
    const X = (v: number) => 4 + ((v - xlo) / xspan) * (cellSize - 8)
    const Y = (v: number) => cellSize - 4 - ((v - ylo) / yspan) * (cellSize - 8)
    return (
      <svg
        width={cellSize}
        height={cellSize}
        viewBox={`0 0 ${cellSize} ${cellSize}`}
        style={{ display: 'block', cursor: onBrush ? 'crosshair' : onPick ? 'pointer' : 'default' }}
        onClick={() => onPick?.(i, j)}
        onMouseDown={onBrush && i < j ? (e) => {
          const p = svgLocal(e)
          setBox({ i, j, x0: p.x, y0: p.y, x1: p.x, y1: p.y })
        } : undefined}
        onMouseMove={onBrush && box && box.i === i && box.j === j ? (e) => {
          const p = svgLocal(e)
          setBox((b) => (b ? { ...b, x1: p.x, y1: p.y } : b))
        } : undefined}
        onMouseUp={onBrush && box && box.i === i && box.j === j ? () => {
          const bx0 = Math.min(box.x0, box.x1)
          const bx1 = Math.max(box.x0, box.x1)
          const by0 = Math.min(box.y0, box.y1)
          const by1 = Math.max(box.y0, box.y1)
          const idx: number[] = []
          for (let k = 0; k < m; k++) {
            const px = X(xs[k])
            const py = Y(ys[k])
            if (px >= bx0 && px <= bx1 && py >= by0 && py <= by1) idx.push(k)
          }
          if (idx.length) onBrush?.(idx)
          setBox(null)
        } : undefined}
        onMouseEnter={(e) => {
          // tooltip 是 position:fixed（相对视口），必须用 clientX/clientY；
          // svgLocal 是相对小格 SVG 的坐标，直接用会偏到页面左上角。
          const r = corr?.[i]?.[j]
          setTip({ x: e.clientX, y: e.clientY, text: `${nameOf(j)} × ${nameOf(i)}${r != null ? ` · r=${r.toFixed(2)}` : ''}` })
          onHover?.(i, j)
        }}
        onMouseLeave={() => {
          if (box?.i === i && box?.j === j) setBox(null)
          setTip(null)
          onHover?.(i, null)
        }}
      >
        <rect x="0.5" y="0.5" width={cellSize - 1} height={cellSize - 1} fill="#FFFFFF" stroke={PALETTE.grid} />
        {box && box.i === i && box.j === j ? (
          <rect
            x={Math.min(box.x0, box.x1)}
            y={Math.min(box.y0, box.y1)}
            width={Math.max(1, Math.abs(box.x1 - box.x0))}
            height={Math.max(1, Math.abs(box.y1 - box.y0))}
            fill={PALETTE.primary}
            opacity="0.1"
            stroke={PALETTE.primary}
            strokeDasharray="3 2"
            pointerEvents="none"
          />
        ) : null}
        {i === j ? (
          <text x={cellSize / 2} y={cellSize / 2} textAnchor="middle" className="ax-105" fill={PALETTE.ink4}>{nameOf(i).slice(0, 10)}</text>
        ) : i < j ? (
          Array.from({ length: Math.ceil(m / step) }, (_, k) => k * step).map((k) => (
            <circle key={k} cx={X(xs[k])} cy={Y(ys[k])} r="0.9" fill={PALETTE.primary} opacity="0.5" />
          ))
        ) : (
          <text x={cellSize / 2} y={cellSize / 2 + 3} textAnchor="middle" className="ax" fill={Math.abs(corr?.[i]?.[j] ?? 0) >= 0.8 ? PALETTE.red : PALETTE.ink5}>
            {(corr?.[i]?.[j] ?? 0).toFixed(2)}
          </text>
        )}
      </svg>
    )
  }
  return (
    <div style={{ position: 'relative' }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${n}, ${cellSize}px)`, gap: 2, justifyContent: 'center' }}>
        {keys.map((_, i) => keys.map((__, j) => <div key={`${i}-${j}`}>{cell(i, j)}</div>))}
      </div>
      {tip ? (
        <div className="chart-tip" style={{ position: 'fixed', left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div>
      ) : null}
    </div>
  )
}
