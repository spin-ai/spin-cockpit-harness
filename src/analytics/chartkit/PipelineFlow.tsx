/* ==========================================================================
   chartkit · PipelineFlow（流水线 / 闭环 / 测试流程）
   参考 Advantest V93000 SmarTest 7 的 Testflow 视图重做：
   - 每个阶段是一张「测试块」卡片：类型图标 + 名称 + 子项 + 指标，右侧状态灯；
   - 阶段之间用正交连线 + 箭头连接（而非一个「›」字符），层级清晰；
   - 支持 SmarTest 风格的结果分支（Pass → Bin1 / Fail → Bin9 …）画在块内；
   - 底部回流轨道（feedback）带方向箭头，表达 MLOps「结果回流 → 再训练」闭环。
   纯 DOM/CSS 实现，宽度自适应、可换行；旧 API（steps / feedback / showStatus）保持兼容。
   ========================================================================== */

import { useState } from 'react'
import type { ReactNode } from 'react'

export type FlowStatus = 'done' | 'active' | 'idle' | 'warn' | 'fail'

/** 测试块类型（决定左侧色条与图标），对齐 SmarTest 的 test-suite / flow-control 语义 */
export type FlowKind =
  | 'start'
  | 'data'
  | 'label'
  | 'feature'
  | 'train'
  | 'valid'
  | 'shadow'
  | 'deploy'
  | 'monitor'
  | 'govern'
  | 'decision'
  | 'bin'
  | 'generic'

export type FlowOutcomeTone = 'pass' | 'fail' | 'warn' | 'info'

/** SmarTest 风格的测试块结果分支（Pass→Bin1 / Fail→Bin9 …） */
export interface FlowOutcome {
  label: string
  value?: string
  tone?: FlowOutcomeTone
}

export interface FlowStep {
  id: string
  label: string
  sub?: string
  metric?: string
  /** 实时运行耗时（ms，live 时显示） */
  elapsedMs?: number
  status?: FlowStatus
  /** 测试块类型（图标 + 强调色）；缺省为 generic */
  kind?: FlowKind
  /** 结果分支（Pass/Fail/Bin），渲染在块底部 */
  outcomes?: FlowOutcome[]
  /** 标记回流轨道的落点（feedback 指向该块） */
  loopTo?: boolean
}

const STATUS_TAG: Record<FlowStatus, string> = {
  done: '已完成',
  active: '进行中',
  idle: '待运行',
  warn: '需关注',
  fail: '失败',
}

const OUTCOME_TAG: Record<FlowOutcomeTone, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  warn: 'WARN',
  info: 'INFO',
}

/* 极简 12px 线框图标（SmarTest 测试块类型图标） */
const KIND_ICON: Record<FlowKind, ReactNode> = {
  start: <path d="M5.5 3.5v9l7.5-4.5z" />,
  data: (
    <>
      <ellipse cx="8" cy="3.6" rx="4.6" ry="1.9" />
      <path d="M3.4 3.6v8.8c0 1 2.1 1.9 4.6 1.9s4.6-.9 4.6-1.9V3.6" />
      <path d="M3.4 8c0 1 2.1 1.9 4.6 1.9S12.6 9 12.6 8" />
    </>
  ),
  label: (
    <>
      <path d="M2.6 8.2 8 2.8h5.4v5.4L8 13.6z" />
      <circle cx="10.2" cy="5.8" r="1.1" />
    </>
  ),
  feature: (
    <>
      <path d="M3 4.6h10M3 8h10M3 11.4h10" />
      <circle cx="6" cy="4.6" r="1.5" />
      <circle cx="10" cy="8" r="1.5" />
      <circle cx="5" cy="11.4" r="1.5" />
    </>
  ),
  train: (
    <>
      <rect x="3" y="3" width="10" height="10" rx="2" />
      <path d="M6.4 6.4h3.2v3.2H6.4z" />
      <path d="M6.4 1.6v1.4M9.6 1.6v1.4M6.4 13v1.4M9.6 13v1.4M1.6 6.4h1.4M1.6 9.6h1.4M13 6.4h1.4M13 9.6h1.4" />
    </>
  ),
  valid: (
    <>
      <path d="M8 2 3 4v3.6c0 3 2.1 5.3 5 6.4 2.9-1.1 5-3.4 5-6.4V4z" />
      <path d="m5.7 7.9 1.6 1.6 3-3.2" />
    </>
  ),
  shadow: (
    <>
      <rect x="2.6" y="2.6" width="8" height="8" rx="1.4" />
      <path d="M5.4 12.2v.2c0 .8.6 1.4 1.4 1.4h4.6c.8 0 1.4-.6 1.4-1.4V7.8c0-.8-.6-1.4-1.4-1.4h-.2" />
    </>
  ),
  deploy: (
    <>
      <path d="M8 2.2c2.6 1.8 4 4.5 4 7.4 0 1.6-1.8 3-4 3s-3-1.4-3-3c0-2.9 1.4-5.6 4-7.4z" />
      <circle cx="8" cy="8" r="1.4" />
      <path d="M6.2 12.6 5 14.4M9.8 12.6l1.2 1.8" />
    </>
  ),
  monitor: <path d="M1.8 8.4h3.1l1.5-3.1 2.2 6 1.5-2.9h3.1" />,
  govern: (
    <>
      <path d="M8 2v12" />
      <path d="M8 3.2 3.4 5 8 6.8 12.6 5z" />
      <path d="M3.4 5 2 9.2c0 1 1.3 1.6 2.6 1.6S7.2 10.2 7.2 9.2L5.8 5M12.6 5 11.2 9.2c0 1 1.3 1.6 2.6 1.6" />
    </>
  ),
  decision: (
    <>
      <circle cx="4.4" cy="3.6" r="1.5" />
      <circle cx="4.4" cy="12.4" r="1.5" />
      <circle cx="11.6" cy="8" r="1.5" />
      <path d="M4.4 5.1v5.8M5.9 3.6h2.4c1.1 0 1.8.8 1.8 2v1M5.9 12.4h2.4c1.1 0 1.8-.8 1.8-2v-1" />
    </>
  ),
  bin: (
    <>
      <path d="M2.4 6.2 8 2.6l5.6 3.6v5.2L8 15l-5.6-3.6z" />
      <path d="m2.4 6.2 5.6 3.5 5.6-3.5M8 9.7V15" />
    </>
  ),
  generic: (
    <>
      <rect x="3" y="3" width="10" height="10" rx="2" />
      <path d="M6 8h4" />
    </>
  ),
}

function KindIcon({ kind }: { kind: FlowKind }) {
  return (
    <svg className="pf-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        {KIND_ICON[kind]}
      </g>
    </svg>
  )
}

function Connector({ tone }: { tone: string }) {
  return (
    <span className={`pf-link ${tone}`} aria-hidden="true">
      <svg viewBox="0 0 30 16" width="30" height="16" preserveAspectRatio="none">
        <path className="pf-link-line" d="M1 8 H21" />
        <path className="pf-link-head" d="M22 8 l-6 -4 v8 z" />
        <circle className="pf-link-port" cx="1" cy="8" r="2" />
      </svg>
    </span>
  )
}

export function PipelineFlow({
  steps,
  feedback,
  showStatus = true,
  collapsible = false,
  live = false,
}: {
  steps: FlowStep[]
  feedback?: string
  showStatus?: boolean
  /** 允许折叠每个节点的指标/结果分支（长流程用） */
  collapsible?: boolean
  /** 实时运行态：active 节点脉冲 + 展示耗时（step.elapsedMs） */
  live?: boolean
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const loopIndex = steps.findIndex((s) => s.loopTo)
  const loopTarget = loopIndex >= 0 ? steps[loopIndex] : undefined

  return (
    <div className="pf">
      <div className="pf-track">
        {steps.map((s, i) => {
          const status: FlowStatus = s.status ?? 'idle'
          const kind: FlowKind = s.kind ?? 'generic'
          return (
            <div className="pf-seg" key={s.id}>
              <div className={`pf-step pf-kind-${kind} ${status}${live && status === 'active' ? ' pf-live' : ''}`}>
                <div className="pf-head">
                  <span className="pf-ico-wrap"><KindIcon kind={kind} /></span>
                  <span className="pf-label">{s.label}</span>
                  {showStatus && s.status ? <span className={`pf-dot ${status}`} title={STATUS_TAG[status]} /> : null}
                  {collapsible ? (
                    <button
                      type="button"
                      className="pf-collapse"
                      aria-label={collapsed.has(s.id) ? '展开节点' : '收起节点'}
                      aria-expanded={!collapsed.has(s.id)}
                      onClick={() => setCollapsed((prev) => {
                        const next = new Set(prev)
                        if (next.has(s.id)) next.delete(s.id)
                        else next.add(s.id)
                        return next
                      })}
                    >
                      {collapsed.has(s.id) ? '▸' : '▾'}
                    </button>
                  ) : null}
                </div>
                {s.sub ? <div className="pf-sub">{s.sub}</div> : null}
                {!collapsed.has(s.id) && s.metric ? (
                  <div className="pf-metric">
                    {s.metric}
                    {live && s.elapsedMs != null ? ` · ${(s.elapsedMs / 1000).toFixed(1)}s` : ''}
                  </div>
                ) : null}
                {!collapsed.has(s.id) && s.outcomes?.length ? (
                  <div className="pf-outs">
                    {s.outcomes.map((o) => {
                      const tone = o.tone ?? 'info'
                      return (
                        <span className={`pf-out ${tone}`} key={`${s.id}-${o.label}`}>
                          <i className="pf-out-bar" />
                          <span className="pf-out-tag">{OUTCOME_TAG[tone]}</span>
                          <span className="pf-out-label">{o.label}</span>
                          {o.value ? <b className="pf-out-val">{o.value}</b> : null}
                        </span>
                      )
                    })}
                  </div>
                ) : null}
                <span className="pf-idx" title={`步骤 ${i + 1}`}>{i + 1}</span>
              </div>
              {i < steps.length - 1 ? <Connector tone={status} /> : null}
            </div>
          )
        })}
      </div>
      {feedback ? (
        <div className="pf-loop">
          <span className="pf-loop-arrow" aria-hidden="true" />
          <span className="pf-loop-line" />
          <span className="pf-loop-label">
            <span className="pf-loop-cap">↺</span>
            {feedback}
            {loopTarget ? <span className="pf-loop-to">→ {loopTarget.label}</span> : null}
          </span>
        </div>
      ) : null}
    </div>
  )
}
