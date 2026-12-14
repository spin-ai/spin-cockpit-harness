import { useEffect, useState } from 'react'
import { isChartRecipe, type ChartRecipe } from './recipe'

const read = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

const write = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* ignore quota / privacy mode */ }
}

/** 页面级单图表 Recipe 持久化（localStorage）。 */
export function usePersistentRecipe(key: string, initial: ChartRecipe | null = null) {
  const [recipe, setRecipe] = useState<ChartRecipe | null>(() => {
    const v = read<unknown>(key, initial)
    return isChartRecipe(v) ? v : initial
  })
  useEffect(() => { write(key, recipe) }, [key, recipe])
  return [recipe, setRecipe] as const
}

/** 页面级多图表 Recipe 持久化：values 为 null 表示该图未启用配方。 */
export function usePersistentRecipes(key: string, initial: Record<string, ChartRecipe | null> = {}) {
  const [recipes, setRecipes] = useState<Record<string, ChartRecipe | null>>(() => {
    const v = read<Record<string, unknown>>(key, initial)
    const out: Record<string, ChartRecipe | null> = {}
    for (const [k, x] of Object.entries(v ?? {})) out[k] = isChartRecipe(x) ? x : null
    return out
  })
  useEffect(() => { write(key, recipes) }, [key, recipes])
  return [recipes, setRecipes] as const
}
