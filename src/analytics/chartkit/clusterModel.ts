/** 简单层次聚类（平均连接）用于热图/相关矩阵排序。
 *
 *  输入一组“画像”向量（行=样本，列=特征），输出叶子顺序（原始索引）。
 *  距离：1 - 皮尔逊相关（对量纲不敏感，适合参数/相关矩阵）；常数向量距离视为最大。
 *  规模护栏：n > 80 时直接返回原顺序，避免 O(n³) 卡顿。
 */

function pearson(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length)
  if (n < 2) return null
  let sa = 0
  let sb = 0
  let saa = 0
  let sbb = 0
  let sab = 0
  let cnt = 0
  for (let i = 0; i < n; i++) {
    const x = a[i]
    const y = b[i]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    sa += x
    sb += y
    saa += x * x
    sbb += y * y
    sab += x * y
    cnt++
  }
  if (cnt < 2) return null
  const cov = sab / cnt - (sa / cnt) * (sb / cnt)
  const va = saa / cnt - (sa / cnt) ** 2
  const vb = sbb / cnt - (sb / cnt) ** 2
  if (va <= 1e-12 || vb <= 1e-12) return null
  return cov / Math.sqrt(va * vb)
}

function distance(a: number[], b: number[]): number {
  const r = pearson(a, b)
  return r == null ? 1 : 1 - Math.max(-1, Math.min(1, r))
}

/**
 * 按画像相似度做层次聚类，返回叶子的原始索引顺序。
 * @param profiles 每行一个向量（长度需一致；非数值按缺失处理）
 */
export function clusterOrder(profiles: number[][]): number[] {
  const n = profiles.length
  if (n <= 2) return profiles.map((_, i) => i)
  if (n > 80) return profiles.map((_, i) => i)

  type Node = { id: number; members: number[]; profile: number[]; left?: Node; right?: Node }
  const nodes: Node[] = profiles.map((p, i) => ({ id: i, members: [i], profile: p.slice() }))

  const avgProfile = (a: number[], b: number[], sa: number, sb: number): number[] => {
    const len = Math.max(a.length, b.length)
    const out = new Array(len)
    for (let i = 0; i < len; i++) out[i] = ((a[i] ?? 0) * sa + (b[i] ?? 0) * sb) / (sa + sb)
    return out
  }

  let nextId = n
  while (nodes.length > 1) {
    let best: [number, number] | null = null
    let bestD = Infinity
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = distance(nodes[i].profile, nodes[j].profile)
        if (d < bestD) {
          bestD = d
          best = [i, j]
        }
      }
    }
    if (!best) break
    const [i, j] = best
    const a = nodes[i]
    const b = nodes[j]
    const merged: Node = {
      id: nextId++,
      members: [...a.members, ...b.members],
      profile: avgProfile(a.profile, b.profile, a.members.length, b.members.length),
      left: a,
      right: b,
    }
    nodes.splice(j, 1)
    nodes.splice(i, 1, merged)
  }

  const order: number[] = []
  const walk = (node: Node) => {
    if (!node.left && !node.right) {
      order.push(node.id)
      return
    }
    if (node.left) walk(node.left)
    if (node.right) walk(node.right)
  }
  walk(nodes[0])
  return order
}

/** 热图按行聚类（行画像 = 该行各列值）。 */
export function clusterRows(values: (number | null)[][]): number[] {
  const rows = values.map((r) => r.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)))
  return clusterOrder(rows)
}

/** 热图按列聚类（列画像 = 该列各行值）。 */
export function clusterCols(values: (number | null)[][]): number[] {
  const nCols = values.reduce((m, r) => Math.max(m, r.length), 0)
  const cols: number[][] = []
  for (let j = 0; j < nCols; j++) cols.push(values.map((r) => (typeof r[j] === 'number' && Number.isFinite(r[j]) ? (r[j] as number) : 0)))
  return clusterOrder(cols)
}

/** 相关矩阵排序：行/列画像用矩阵行向量。 */
export function clusterMatrix(matrix: number[][]): number[] {
  return clusterOrder(matrix.map((r) => r.map((v) => (Number.isFinite(v) ? v : 0))))
}

export interface DendrogramLink {
  /** 叶子坐标（0..n-1，0.5 为叶中心） */
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface Dendrogram {
  order: number[]
  links: DendrogramLink[]
  maxHeight: number
}

/**
 * 生成用于绘制的树状图（平均连接）。
 * y 轴为归一化合并高度（0..maxHeight），x 轴为叶子顺序（0.5, 1.5, …）。
 */
export function clusterTree(profiles: number[][]): Dendrogram {
  const n = profiles.length
  const flat = (): Dendrogram => ({ order: profiles.map((_, i) => i), links: [], maxHeight: 1 })
  if (n <= 2 || n > 80) return flat()

  type Node = { id: number; members: number[]; profile: number[]; height: number; left?: Node; right?: Node; x?: number }
  const nodes: Node[] = profiles.map((p, i) => ({ id: i, members: [i], profile: p.slice(), height: 0 }))
  const merges: { a: Node; b: Node; node: Node }[] = []
  let nextId = n

  const avg = (a: number[], b: number[], sa: number, sb: number): number[] => {
    const len = Math.max(a.length, b.length)
    const out = new Array(len)
    for (let i = 0; i < len; i++) out[i] = ((a[i] ?? 0) * sa + (b[i] ?? 0) * sb) / (sa + sb)
    return out
  }

  while (nodes.length > 1) {
    let bi = 0
    let bj = 1
    let bd = Infinity
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = distance(nodes[i].profile, nodes[j].profile)
        if (d < bd) {
          bd = d
          bi = i
          bj = j
        }
      }
    }
    const a = nodes[bi]
    const b = nodes[bj]
    const node: Node = {
      id: nextId++,
      members: [...a.members, ...b.members],
      profile: avg(a.profile, b.profile, a.members.length, b.members.length),
      height: bd,
      left: a,
      right: b,
    }
    merges.push({ a, b, node })
    nodes.splice(bj, 1)
    nodes.splice(bi, 1, node)
  }

  const order: number[] = []
  const assign = (node: Node) => {
    if (!node.left && !node.right) {
      node.x = order.length + 0.5
      order.push(node.id)
      return
    }
    if (node.left) assign(node.left)
    if (node.right) assign(node.right)
    node.x = ((node.left?.x ?? 0) + (node.right?.x ?? 0)) / 2
  }
  assign(nodes[0])

  const maxHeight = Math.max(...merges.map((m) => m.node.height), 1)
  const links: DendrogramLink[] = []
  for (const m of merges) {
    const x1 = m.a.x ?? 0
    const x2 = m.b.x ?? 0
    const y = m.node.height / maxHeight
    links.push({ x1, y1: (m.a.height || 0) / maxHeight, x2: x1, y2: y })
    links.push({ x1: x2, y1: (m.b.height || 0) / maxHeight, x2, y2: y })
    links.push({ x1, y1: y, x2, y2: y })
  }
  return { order, links, maxHeight }
}
