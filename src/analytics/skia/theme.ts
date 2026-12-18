/**
 * Skia 图表主题与确定性格式化。
 *
 * 渲染走 Chromium 的 2D canvas（Skia 光栅化后端），屏显 / 导出共用同一套 draw
 * 指令；导出固定 1600×900 逻辑尺寸、强制 light 主题，不受窗口尺寸、DPR、亮暗切换影响。
 * 所有数字格式都不走 Intl / toLocaleString，避免 TIBCO Spotfire 文档里的
 * locale / 区域设置 / 千分位差异；时间字段按原值字符串展示（不调用 DateTimeNow）。
 */

export type SkiaThemeMode = 'light' | 'dark'

export interface SkiaTheme {
  mode: SkiaThemeMode
  bg: string
  surface: string
  grid: string
  axis: string
  ink: string
  ink2: string
  ink4: string
  ink5: string
  primary: string
  series: string[]
  red: string
  amber: string
  green: string
  violet: string
  cyan: string
  font: string
  mono: string
}

const LIGHT: SkiaTheme = {
  mode: 'light',
  bg: '#FFFFFF',
  surface: '#FFFFFF',
  grid: '#EEF2F7',
  axis: '#CBD5E1',
  ink: '#0F172A',
  ink2: '#334155',
  ink4: '#64748B',
  ink5: '#94A3B8',
  primary: '#014DB2',
  series: ['#014DB2', '#D97706', '#7C3AED', '#0891B2', '#DB2777', '#16A34A', '#CA8A04', '#64748B'],
  red: '#EF4444',
  amber: '#F59E0B',
  green: '#10B981',
  violet: '#A78BFA',
  cyan: '#0891B2',
  font: '"Geist Variable", Geist, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  mono: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
}

const DARK: SkiaTheme = {
  mode: 'dark',
  bg: '#171717',
  surface: '#171717',
  grid: 'rgba(255,255,255,.08)',
  axis: 'rgba(255,255,255,.18)',
  ink: '#F0F0F0',
  ink2: '#D4D4D4',
  ink4: '#A3A3A3',
  ink5: '#8A8A8A',
  primary: '#7AAAFF',
  series: ['#7AAAFF', '#F59E0B', '#A78BFA', '#22D3EE', '#F472B6', '#34D399', '#FACC15', '#94A3B8'],
  red: '#F87171',
  amber: '#FBBF24',
  green: '#34D399',
  violet: '#A78BFA',
  cyan: '#22D3EE',
  font: LIGHT.font,
  mono: LIGHT.mono,
}

function cssVar(name: string, fallback: string): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return value || fallback
  } catch {
    return fallback
  }
}

let themeCache: { key: string; theme: SkiaTheme } | null = null;

/** 屏显主题跟随应用亮暗 token；导出显式传 `'light'` 保证跨环境一致。
 *  缓存 getComputedStyle 结果：26 张概览卡同帧绘制时只读一次 CSS 变量。 */
export function skiaTheme(mode?: SkiaThemeMode): SkiaTheme {
  if (mode) return mode === 'dark' ? DARK : LIGHT
  let root: HTMLElement | null = null
  try { root = document.documentElement } catch { /* default light */ }
  if (!root) return LIGHT
  const dark = root.dataset.mode === 'dark' || root.dataset.theme === 'dark'
  const key = `${dark ? 'd' : 'l'}|${root.getAttribute('style') || ''}|${root.className}`
  if (themeCache?.key === key) return themeCache.theme
  const base = dark ? DARK : LIGHT
  const theme: SkiaTheme = {
    ...base,
    bg: cssVar('--surface', base.bg),
    surface: cssVar('--surface', base.surface),
    ink: cssVar('--fg', base.ink),
    ink2: cssVar('--fg-2', base.ink2),
    ink4: cssVar('--muted', base.ink4),
    ink5: cssVar('--faint', base.ink5),
    axis: cssVar('--border-strong', base.axis),
    grid: dark ? base.grid : cssVar('--border', base.grid),
    primary: cssVar('--blue', base.primary),
  }
  themeCache = { key, theme }
  return theme
}

/** 所有图表数字统一走这里：固定有效位数、去掉浮点尾巴、不用 locale。 */
export function fmtNum(value: number, precision = 5): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e9 || abs < 1e-4) return value.toExponential(2)
  return String(Number(value.toPrecision(precision)))
}

/** 坐标轴 / 密集标签用的短格式（不依赖 locale，K/M/B 与 1 位小数）。 */
export function fmtCompact(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${trimFrac(value / 1e9)}B`
  if (abs >= 1e6) return `${trimFrac(value / 1e6)}M`
  if (abs >= 1e4) return `${trimFrac(value / 1e3)}k`
  return fmtNum(value)
}
function trimFrac(n: number): string {
  return String(Number(n.toFixed(1)))
}

export function fmtPct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '—'
  return `${value.toFixed(digits)}%`
}

export function clipText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const raw = String(text ?? '')
  if (maxWidth <= 0) return ''
  if (ctx.measureText(raw).width <= maxWidth) return raw
  let lo = 0
  let hi = raw.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(`${raw.slice(0, mid)}…`).width <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? `${raw.slice(0, lo)}…` : '…'
}

export { LIGHT as SKIA_LIGHT_THEME }
