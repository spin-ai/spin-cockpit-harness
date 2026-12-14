import { useMemo, useState } from 'react'
import { ChartTooltip, PALETTE, frameLocal, useChartWidth } from './frame'
import { clusterMatrix, clusterTree } from './clusterModel'
import type { TipState } from './frame'

/** 相关矩阵热图：悬停看数值 · 点击取对 · 支持外部聚簇排序（传重排后的 names/matrix）。 */
export function CorrMatrixChart({
  names,
  matrix,
  onSelect,
  active,
  cell,
  showLabels,
  maxHeight = 420,
  dimBelow = 0,
  pMatrix,
  cluster = false,
  dendrogram = false,
}: {
  names: string[]
  matrix: number[][]
  onSelect?: (i: number, j: number, r: number) => void
  active?: [number, number]
  cell?: number
  showLabels?: boolean
  maxHeight?: number
  /** 低于此 |r| 的格子淡化（看强相关用） */
  dimBelow?: number
  /** p 值矩阵（与 matrix 同序，可空）：tooltip 显示 p / 显著性 */
  pMatrix?: (number | null)[][]
  /** 按相关性聚类重排行列（内部排序，回调仍返回原始索引） */
  cluster?: boolean
  /** 在矩阵上方绘制树状图（需 cluster=true） */
  dendrogram?: boolean
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const { ref: boxRef, width: boxW } = useChartWidth<HTMLDivElement>(420)
  const tree = useMemo(() => (cluster && dendrogram ? clusterTree(matrix) : null), [cluster, dendrogram, matrix])
  const order = useMemo(
    () => (tree ? tree.order : cluster ? clusterMatrix(matrix) : names.map((_, i) => i)),
    [tree, cluster, matrix, names],
  )
  const viewNames = order.map((i) => names[i])
  const viewMatrix = order.map((i) => order.map((j) => matrix[i]?.[j] ?? 0))
  const n = names.length
  if (!n || !matrix.length) return <div className="cf-empty">暂无相关矩阵</div>
  const withLabels = showLabels ?? n <= 14
  const padL = withLabels ? 92 : 8
  const stripH = tree ? 42 : 0
  const padT = 8 + stripH
  const padB = withLabels ? 88 : 8
  /* 格子按容器宽度与高度自适应；不再把整张 SVG 拉伸到 100%，否则小矩阵的文字会被放大。 */
  const maxByWidth = Math.floor((Math.max(240, boxW) - padL - 8) / n)
  const maxByHeight = Math.floor((maxHeight - padT - padB) / n)
  const maxCell = n <= 4 ? 64 : 44
  const cs = cell ?? Math.max(11, Math.min(maxCell, maxByWidth, maxByHeight))
  const gw = padL + n * cs + 8
  const gh = padT + n * cs + padB

  const color = (r: number) => {
    const t = Math.max(0, Math.min(1, Math.abs(r)))
    const white = [241, 245, 249]
    const c = r >= 0 ? [239, 68, 68] : [37, 99, 235]
    const mix = white.map((v, k) => Math.round(v + (c[k] - v) * t))
    return `rgb(${mix[0]},${mix[1]},${mix[2]})`
  }

  const labelStep = n > 14 ? Math.ceil(n / 12) : 1

  return (
    <div className="chart" ref={boxRef} style={{ maxHeight, overflow: 'auto' }}>
      <svg viewBox={`0 0 ${gw} ${gh}`} width={gw} height={gh} style={{ display: 'block', width: '100%', maxWidth: gw, height: 'auto', margin: '0 auto' }} role="img" aria-label="相关矩阵">
        {tree ? (
          <g pointerEvents="none">
            {tree.links.map((l, i) => (
              <line
                key={`dh-${i}`}
                x1={padL + (l.x1 / n) * n * cs}
                y1={padT - 4 - l.y1 * stripH}
                x2={padL + (l.x2 / n) * n * cs}
                y2={padT - 4 - l.y2 * stripH}
                stroke={PALETTE.ink5}
                strokeWidth="1"
              />
            ))}
          </g>
        ) : null}
        {viewMatrix.map((row, i) =>
          row.map((r, j) => {
            const oi = order[i]
            const oj = order[j]
            const on = active && ((active[0] === oi && active[1] === oj) || (active[0] === oj && active[1] === oi))
            return (
              <rect
                key={`${i}-${j}`}
                x={padL + j * cs}
                y={padT + i * cs}
                width={cs - 1}
                height={cs - 1}
                fill={i === j ? '#E2E8F0' : Math.abs(r) < dimBelow ? '#F8FAFC' : color(r)}
                stroke={on ? PALETTE.primary : 'none'}
                strokeWidth={on ? 2 : 0}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                onClick={onSelect ? () => onSelect(oi, oj, r) : undefined}
                onMouseEnter={(e) => {
                  const p = frameLocal(e)
                  setTip({
                    x: p.x, y: p.y,
                    title: `${viewNames[i]} × ${viewNames[j]}`,
                    rows: [
                      { label: 'r', value: r.toFixed(3), color: color(r) },
                      { label: 'R²', value: (r * r).toFixed(3) },
                      ...(pMatrix?.[oi]?.[oj] != null ? [{
                        label: 'p 值',
                        value: `${(pMatrix[oi]![oj] as number).toExponential(2)}${(pMatrix[oi]![oj] as number) < 0.05 ? ' · 显著' : ''}`,
                      }] : []),
                      { label: '判定', value: Math.abs(r) >= 0.8 ? '冗余候选' : Math.abs(r) >= 0.6 ? '强相关' : Math.abs(r) >= 0.3 ? '中等' : '弱' },
                    ],
                  })
                }}
                onMouseLeave={() => setTip(null)}
              />
            )
          }),
        )}
        {withLabels
          ? viewNames.map((nm, i) =>
              i % labelStep === 0 ? (
                <g key={`l${i}`}>
                  <text className="ax" x={padL - 4} y={padT + i * cs + cs / 2 + 3} textAnchor="end">{nm.slice(0, 12)}</text>
                  <text className="ax" x={padL + i * cs + cs / 2} y={padT + n * cs + 6} textAnchor="end" transform={`rotate(-45 ${padL + i * cs + cs / 2} ${padT + n * cs + 6})`}>{nm.slice(0, 12)}</text>
                </g>
              ) : null,
            )
          : null}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
