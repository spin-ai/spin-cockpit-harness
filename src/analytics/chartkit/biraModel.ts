/** BIRA（Built-In Redundancy Analysis）修复模拟：用备用行/列替换缺陷行列。
 *
 *  简化假设：替换一行可修复该行全部失效 bit，替换一列同理；优先修复失效最多的行/列。
 *  返回：修复的 cell、剩余失效、使用的备用行/列。
 */

export interface BiraCell {
  cx: number
  cy: number
  bin: number
}

export interface BiraResult {
  repaired: Set<string>
  remaining: BiraCell[]
  usedRows: number[]
  usedCols: number[]
  repairRate: number
}

export function simulateBira(
  cells: BiraCell[],
  spareRows: number,
  spareCols: number,
): BiraResult {
  const key = (c: BiraCell) => `${c.cx}-${c.cy}`
  const fails = cells.filter((c) => c.bin !== 1)
  if (!fails.length) {
    return { repaired: new Set(), remaining: [], usedRows: [], usedCols: [], repairRate: 1 }
  }

  const remaining = new Map(fails.map((c) => [key(c), c]))
  const repaired = new Set<string>()
  const usedRows: number[] = []
  const usedCols: number[] = []

  const countBy = (axis: 'cx' | 'cy') => {
    const m = new Map<number, number>()
    for (const c of remaining.values()) m.set(c[axis], (m.get(c[axis]) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }

  for (let i = 0; i < Math.max(0, spareRows); i++) {
    const top = countBy('cx')[0]
    if (!top) break
    usedRows.push(top[0])
    for (const [k, c] of [...remaining]) {
      if (c.cx === top[0]) {
        remaining.delete(k)
        repaired.add(k)
      }
    }
  }
  for (let i = 0; i < Math.max(0, spareCols); i++) {
    const top = countBy('cy')[0]
    if (!top) break
    usedCols.push(top[0])
    for (const [k, c] of [...remaining]) {
      if (c.cy === top[0]) {
        remaining.delete(k)
        repaired.add(k)
      }
    }
  }

  const total = fails.length
  return {
    repaired,
    remaining: [...remaining.values()],
    usedRows,
    usedCols,
    repairRate: total ? (total - remaining.size) / total : 1,
  }
}
