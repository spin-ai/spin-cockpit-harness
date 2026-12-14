/* ==========================================================================
   chartkit · GenealogyTree（谱系树 / 追溯链）
   把「Die→Wafer→Lot→机台→程序→Site」这类链式追溯，升级为一张真正的谱系图：
   - trunk：成品/器件主干（如 封装 → 组装）
   - lanes：从主干分叉出的多条上游链（单体=1 条；Chiplet=每颗 die / 叠层 1 条）
   节点可点击（onPick），selected 高亮；连接线用正交折线 + 箭头表示追溯方向。
   兼容单体与 Chiplet 封装（多 die / HBM 叠层 / Interposer）场景。
   ========================================================================== */

import { useId, useState } from 'react'
import { PALETTE } from './frame'
import type { ReactNode } from 'react'

export type GenKind =
  | 'package'
  | 'assembly'
  | 'chiplet'
  | 'stack'
  | 'die'
  | 'wafer'
  | 'lot'
  | 'tester'
  | 'program'
  | 'site'
  | 'test'

export type GenStatus = 'ok' | 'warn' | 'bad' | 'idle'

export interface GenNode {
  id: string
  title: string
  sub?: string
  kind: GenKind
  status?: GenStatus
  /** 可选：点击该节点时应聚焦的 Lot/Wafer/Die 坐标（页面据此驱动晶圆图） */
  focus?: { lot: string; wafer?: string | null; x?: number; y?: number }
}

export interface GenLane {
  id: string
  /** 分叉标签，如「C2 · HBM3 4-Hi」 */
  label?: string
  /** 该分支良率（用于分支差异对比，可选） */
  yield?: number
  nodes: GenNode[]
}

export const GEN_KIND_COLOR: Record<GenKind, string> = {
  package: '#014DB2',
  assembly: '#DB2777',
  chiplet: '#7C3AED',
  stack: '#7C3AED',
  die: '#2563EB',
  wafer: '#0E7490',
  lot: '#B45309',
  tester: '#475569',
  program: '#475569',
  site: '#475569',
  test: '#059669',
}

export const GEN_KIND_LABEL: Record<GenKind, string> = {
  package: '封装',
  assembly: '组装',
  chiplet: 'Chiplet',
  stack: '叠层',
  die: 'Die',
  wafer: 'Wafer',
  lot: 'Lot',
  tester: '机台',
  program: '程序',
  site: 'Site',
  test: '测试',
}

const STATUS_COLOR: Record<GenStatus, string> = {
  ok: '#10B981',
  warn: '#F59E0B',
  bad: '#EF4444',
  idle: '#94A3B8',
}

const STATUS_LABEL: Record<GenStatus, string> = { ok: '正常', warn: '关注', bad: '异常', idle: '待选' }

function clip(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** 12×12 线框图标（按节点类型） */
function KindIcon({ kind, color }: { kind: GenKind; color: string }) {
  const s = { fill: 'none', stroke: color, strokeWidth: 1.05, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (kind) {
    case 'lot':
      return (
        <>
          <rect x="1.2" y="2.4" width="9.6" height="7.2" rx="1.2" {...s} />
          <path d="M1.2 5h9.6M1.2 7.4h9.6" {...s} />
        </>
      )
    case 'wafer':
      return (
        <>
          <circle cx="6" cy="6" r="4.6" {...s} />
          <path d="M1.8 4.2h8.4M1.8 7.8h8.4" {...s} />
        </>
      )
    case 'die':
      return (
        <>
          <rect x="1.6" y="1.6" width="8.8" height="8.8" rx="1.2" {...s} />
          <path d="M6 1.6v8.8M1.6 6h8.8" {...s} />
        </>
      )
    case 'chiplet':
      return (
        <>
          <rect x="2.4" y="2.4" width="7.2" height="7.2" rx="1" {...s} />
          <path d="M4.2 0.6v1.8M7.8 0.6v1.8M4.2 9.6v1.8M7.8 9.6v1.8M0.6 4.2h1.8M0.6 7.8h1.8M9.6 4.2h1.8M9.6 7.8h1.8" {...s} />
        </>
      )
    case 'stack':
      return (
        <>
          <rect x="1.6" y="1.8" width="8.8" height="2.4" rx="0.7" {...s} />
          <rect x="1.6" y="4.8" width="8.8" height="2.4" rx="0.7" {...s} />
          <rect x="1.6" y="7.8" width="8.8" height="2.4" rx="0.7" {...s} />
        </>
      )
    case 'package':
      return (
        <>
          <rect x="1.6" y="1.6" width="8.8" height="8.8" rx="1.2" {...s} />
          <circle cx="6" cy="6" r="1.5" fill={color} stroke="none" />
        </>
      )
    case 'assembly':
      return (
        <>
          <path d="M1 2.6h3.4L6 6l1.6-3.4H11" {...s} />
          <path d="M6 6v5.2" {...s} />
          <path d="M6 11.2l-1.6-1.6M6 11.2l1.6-1.6" {...s} />
        </>
      )
    case 'tester':
      return (
        <>
          <rect x="1.2" y="2.4" width="9.6" height="7.2" rx="1.2" {...s} />
          <path d="M2.6 7.2l1.8-2.8 1.7 2.8 1.9-3.6 2 3.6" {...s} />
        </>
      )
    case 'program':
      return (
        <>
          <rect x="1.6" y="1.6" width="8.8" height="8.8" rx="1.2" {...s} />
          <path d="M3.6 4.4h4.8M3.6 6.6h4.8M3.6 8.8h3" {...s} />
        </>
      )
    case 'site':
      return (
        <>
          <circle cx="6" cy="6" r="4.6" {...s} />
          <path d="M6 1.4v9.2M1.4 6h9.2" {...s} />
        </>
      )
    case 'test':
      return (
        <>
          <circle cx="6" cy="6" r="4.6" {...s} />
          <path d="M4 6.2l1.5 1.5L8.2 4.4" {...s} />
        </>
      )
  }
}

export interface GenealogyTreeProps {
  /** 主干（成品 → 组装），空数组则直接从 lanes 开始 */
  trunk?: GenNode[]
  /** 上游分支链（单体 1 条；Chiplet 多条） */
  lanes: GenLane[]
  selected?: string | null
  onPick?: (node: GenNode, lane: GenLane | null) => void
  /** 搜索：标题/副标题包含即高亮（不改变布局） */
  search?: string
  /** 节点右键动作（打开动作菜单等） */
  onNodeAction?: (node: GenNode, lane: GenLane | null) => void
  /** 折叠的 lane id（受控）；不传时点击 lane 标签内部切换 */
  collapsedLanes?: string[]
  onToggleLane?: (laneId: string) => void
}

export function GenealogyTree({ trunk = [], lanes, selected = null, onPick, search, onNodeAction, collapsedLanes, onToggleLane }: GenealogyTreeProps) {
  const rawId = useId()
  const [collapsedInternal, setCollapsedInternal] = useState<Set<string>>(() => new Set())
  const collapsedSet = new Set(collapsedLanes ?? [...collapsedInternal])
  const toggleLane = (id: string) => {
    if (onToggleLane) onToggleLane(id)
    else {
      setCollapsedInternal((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
  }
  const visibleLanes = lanes.filter((l) => !collapsedSet.has(l.id))
  const uid = rawId.replace(/[^a-zA-Z0-9]/g, '')

  const NW = 150
  const NH = 54
  const GX = 30
  const GY = 28
  const PAD = 14
  const MERGE_GAP = 58

  if (!lanes.length) return <div className="cf-empty">暂无谱系数据</div>
  if (!visibleLanes.length) return <div className="cf-empty">全部分支已折叠</div>

  const L = visibleLanes.length
  const hasTrunk = trunk.length > 0
  const hasLabels = visibleLanes.some((l) => !!l.label)
  const lanesRegionH = L * NH + (L - 1) * GY
  const topPad = PAD + (hasLabels ? 16 : 0)
  const contentH = Math.max(lanesRegionH, hasTrunk ? NH : 0)
  const H = contentH + topPad + PAD
  const lanesTop = topPad + (contentH - lanesRegionH) / 2
  const trunkY = topPad + (contentH - NH) / 2

  const trunkEndX = PAD + trunk.length * (NW + GX) - GX
  const lanesStartX = hasTrunk ? trunkEndX + MERGE_GAP : PAD
  const maxLaneLen = Math.max(1, ...visibleLanes.map((l) => l.nodes.length))
  const laneEndX = lanesStartX + maxLaneLen * (NW + GX) - GX
  const W = laneEndX + PAD

  const selLaneIdx = visibleLanes.findIndex((l) => l.nodes.some((n) => n.id === selected))
  const selInTrunk = trunk.some((n) => n.id === selected)
  const onColor = '#014DB2'
  const offColor = '#C3CEDC'

  const laneY = (li: number) => lanesTop + li * (NH + GY)
  const laneCY = (li: number) => laneY(li) + NH / 2

  const branchX = trunkEndX + MERGE_GAP / 2
  const trunkCY = trunkY + NH / 2

  const connector = (d: string, on: boolean, key: string, arrow = true) => (
    <path
      key={key}
      d={d}
      fill="none"
      stroke={on ? onColor : offColor}
      strokeWidth={on ? 1.6 : 1.2}
      markerEnd={arrow ? `url(#${uid}-${on ? 'on' : 'off'})` : undefined}
    />
  )

  const renderNode = (n: GenNode, x: number, y: number, lane: GenLane | null, laneActive: boolean) => {
    const color = GEN_KIND_COLOR[n.kind]
    const isSel = selected === n.id
    const q = (search ?? '').trim().toLowerCase()
    const isHit = !!q && (`${n.title} ${n.sub ?? ''}`.toLowerCase().includes(q))
    return (
      <g
        key={n.id}
        className="geo-node"
        style={{ cursor: onPick ? 'pointer' : 'default' }}
        onClick={onPick ? () => onPick(n, lane) : undefined}
        onContextMenu={onNodeAction ? (e) => { e.preventDefault(); onNodeAction(n, lane ?? null) } : undefined}
      >
        {isHit ? <rect x={x - 3} y={y - 3} width={NW + 6} height={NH + 6} rx={10} fill="none" stroke={PALETTE.amber} strokeWidth="1.6" strokeDasharray="3 2" /> : null}
        <title>{`${n.title}${n.sub ? ` · ${n.sub}` : ''}`}</title>
        <rect
          x={x}
          y={y}
          width={NW}
          height={NH}
          rx={8}
          fill="#fff"
          stroke={isSel ? onColor : laneActive ? '#BBD1F0' : '#E2E8F0'}
          strokeWidth={isSel ? 1.7 : 1}
        />
        <rect x={x} y={y} width={4} height={NH} rx={2} fill={color} />
        <rect x={x + 12} y={y + NH / 2 - 8} width={16} height={16} rx={4} fill={color} opacity={0.12} />
        <g transform={`translate(${x + 14},${y + NH / 2 - 6})`}>
          <KindIcon kind={n.kind} color={color} />
        </g>
        <text className="geo-title" x={x + 36} y={y + 22}>{clip(n.title, 13)}</text>
        <text className="geo-sub" x={x + 36} y={y + 38}>{clip(n.sub ?? '', 16)}</text>
        {n.status ? <circle cx={x + NW - 11} cy={y + 11} r={3.6} fill={STATUS_COLOR[n.status]} /> : null}
      </g>
    )
  }

  return (
    <div className="geo-wrap">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="谱系树" style={{ display: 'block', minWidth: W }}>
        <defs>
          <marker id={`${uid}-off`} viewBox="0 0 8 8" refX="6.2" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M0.5 1 L7 4 L0.5 7 Z" fill={offColor} />
          </marker>
          <marker id={`${uid}-on`} viewBox="0 0 8 8" refX="6.2" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M0.5 1 L7 4 L0.5 7 Z" fill={onColor} />
          </marker>
        </defs>

        {/* 主干内部连接 */}
        {trunk.slice(0, -1).map((_, i) =>
          connector(`M${PAD + i * (NW + GX) + NW},${trunkCY} H${PAD + (i + 1) * (NW + GX)}`, selInTrunk, `t${i}`),
        )}

        {/* 主干 → 各分叉 */}
        {hasTrunk
          ? [
              connector(`M${trunkEndX},${trunkCY} H${branchX}`, selInTrunk || selLaneIdx >= 0, 't-trunk', false),
              ...visibleLanes.map((_, li) =>
                connector(`M${branchX},${trunkCY} V${laneCY(li)} H${lanesStartX}`, selLaneIdx === li, `br${li}`),
              ),
            ]
          : null}

        {/* 分叉内部连接 */}
        {visibleLanes.map((lane, li) =>
          lane.nodes.slice(0, -1).map((_, i) =>
            connector(
              `M${lanesStartX + i * (NW + GX) + NW},${laneCY(li)} H${lanesStartX + (i + 1) * (NW + GX)}`,
              selLaneIdx === li,
              `l${li}-${i}`,
            ),
          ),
        )}

        {/* 分叉标签 */}
        {visibleLanes.map((lane, li) =>
          lane.label ? (
            <text
              key={`lb${lane.id}`}
              className="geo-lane"
              x={lanesStartX}
              y={laneY(li) - 7}
              style={{ cursor: 'pointer' }}
              onClick={(e) => { e.stopPropagation(); toggleLane(lane.id) }}
            >
              {lane.label} ▾
            </text>
          ) : null,
        )}

        {/* 节点 */}
        {trunk.map((n, i) => renderNode(n, PAD + i * (NW + GX), trunkY, null, selInTrunk))}
        {visibleLanes.map((lane, li) =>
          lane.nodes.map((n, i) => renderNode(n, lanesStartX + i * (NW + GX), laneY(li), lane, selLaneIdx === li)),
        )}
      </svg>

      <div className="geo-legend">
        <span className="geo-legend-h">图例</span>
        {(Object.keys(GEN_KIND_LABEL) as GenKind[])
          .filter((k) => k !== 'chiplet' && k !== 'stack')
          .map((k) => (
            <span className="geo-legend-i" key={k}>
              <i style={{ background: GEN_KIND_COLOR[k] }} />
              {GEN_KIND_LABEL[k]}
            </span>
          ))}
        <span className="geo-legend-i">
          <i style={{ background: GEN_KIND_COLOR.chiplet }} />
          Chiplet / 叠层
        </span>
        <span className="geo-legend-sep" />
        {(['ok', 'warn', 'bad'] as GenStatus[]).map((s) => (
          <span className="geo-legend-i" key={s}>
            <i className="dot" style={{ background: STATUS_COLOR[s] }} />
            {STATUS_LABEL[s]}
          </span>
        ))}
        <span className="geo-legend-hint">追溯方向：器件 → 源头（向右逐级回溯）</span>
      </div>
    </div>
  )
}

/** 便于页面复用的分支良率条 */
export function BranchDelta({ lanes }: { lanes: GenLane[] }) {
  const withYield = lanes.filter((l) => typeof l.yield === 'number')
  if (withYield.length < 2) return null
  const max = Math.max(...withYield.map((l) => l.yield as number))
  const min = Math.min(...withYield.map((l) => l.yield as number))
  const rows: ReactNode[] = withYield.map((l) => {
    const y = l.yield as number
    const bad = y === min && max - min > 0.5
    return (
      <div className="geo-branch-row" key={l.id}>
        <span className="geo-branch-n">{l.label ?? l.id}</span>
        <span className="geo-branch-bar">
          <i style={{ width: `${max ? (y / max) * 100 : 0}%`, background: bad ? 'var(--red)' : 'var(--primary)' }} />
        </span>
        <span className={`geo-branch-v${bad ? ' bad' : ''}`}>{y.toFixed(1)}%</span>
      </div>
    )
  })
  return <div className="geo-branch">{rows}</div>
}
