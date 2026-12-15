/* ==========================================================================
   合订本 §3.2 视觉规范 —— 全平台统一色板
   · Bin 配色固定：Pass 蓝系深浅 / Fail 琥珀红系 / Skip 灰（不允许图表各自定义）
   · 状态色：国内惯例「红=改善、绿=恶化」，可在顶栏切换为国际惯例
   ========================================================================== */

/** Pass（Bin1）深色 —— 用于强调/文字 */
export const BIN_PASS = '#5B8DEE'
/** Pass（Bin1）浅色 —— 默认填充（让 Fail 凸显） */
export const BIN_PASS_LIGHT = '#D7E3F7'
/** Skip / 无数据 */
export const BIN_SKIP = '#B9C4D4'

/** Fail 色板（琥珀 → 红系；避免用绿色，绿在本规范里表示「恶化」） */
export const BIN_FAIL_PALETTE = ['#E0575C', '#F2B24A', '#B45309', '#9A3412', '#BE185D', '#7C3AED', '#0E7490', '#4D7C0F']

/** 改善 / 恶化（默认国内惯例；`html[data-state-colors=intl]` 时互换） */
export const STATE_UP = '#DC3B40'
export const STATE_DOWN = '#0F9D58'

/** 统一的 Bin 取色（bin=1 为 Pass） */
export function binColor(bin: number): string {
  if (!Number.isFinite(bin)) return BIN_SKIP
  if (bin === 1) return BIN_PASS_LIGHT
  return BIN_FAIL_PALETTE[Math.abs(Math.trunc(bin)) % BIN_FAIL_PALETTE.length]
}

/** Bin 标签/文字色（与填充区分，保证可读） */
export function binTextColor(bin: number): string {
  return bin === 1 ? BIN_PASS : BIN_SKIP
}

/** 设置状态色惯例（'cn' 国内 | 'intl' 国际）；UI 不再显示切换入口 */
export function setStateColorScheme(scheme: 'cn' | 'intl') {
  if (typeof document === 'undefined') return
  if (scheme === 'intl') document.documentElement.dataset.stateColors = 'intl'
  else delete document.documentElement.dataset.stateColors
  try {
    localStorage.setItem('yieldmind:stateColors', scheme)
  } catch {
    /* ignore */
  }
}

export function getStateColorScheme(): 'cn' | 'intl' {
  if (typeof document === 'undefined') return 'cn'
  return document.documentElement.dataset.stateColors === 'intl' ? 'intl' : 'cn'
}

/** 稳健色阶（默认 2–98 分位）：避免离群值把连续色阶压成一片单色（业界通用做法）。 */
export function robustScale(values: number[], p = 0.02): { min: number; max: number } | undefined {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return undefined
  const q = (t: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(t * (v.length - 1))))]
  return { min: q(p), max: q(1 - p) }
}
