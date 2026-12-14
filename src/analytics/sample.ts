/**
 * 示例数据：一张晶圆级工艺参数表（对齐 YieldMind S02 的晶圆图形态）。
 *
 * 固定种子，每次生成的形状一样；17×17 圆形晶圆（约 220 颗 die），2 lots × 2 wafers × 2 steps。
 * - die_x / die_y 是 0..16 的格坐标；bin 用晶圆厂 STDF 风格的 Bin 码（Pass=1，失效=101..107），
 *   这样 binColor 出来的颜色和 YieldMind S02 图例一致（Bin101 紫 / Bin102 青 / Bin103 绿 / Bin104 红 / Bin105 琥珀 / Bin107 棕）
 * - 失效不是整齐的同心圆：边缘环带（Edge-Ring）+ 局部簇（Cluster）+ 斜向划痕（Scratch）+ 随机散点；
 *   多片叠在同一坐标时按 YieldMind 的 dedupe 口径「Fail 优先」（Pass 不盖 Fail），所以在概览里也能看出空间特征
 */
export interface SampleTable {
  name: string;
  head: string[];
  rows: (string | number | null)[][];
}

const STEPS = ["光刻", "刻蚀"];
const LOTS = ["L2401", "L2402"];
const WAFERS = ["W01", "W02"];
const GRID = 17;
const HALF = 8;
const FAIL_BINS = [105, 103, 101, 102, 104, 107];
/** 17×17 圆形掩膜 + 底部正中 3 格 notch 缺口（与默认 notchDeg=90° 对齐） */
const DIES: [number, number][] = [];
for (let y = 0; y < GRID; y++) {
  for (let x = 0; x < GRID; x++) {
    const dx = x - HALF;
    const dy = y - HALF;
    if (dx * dx + dy * dy > (GRID / 2) ** 2 - 1) continue;
    if (y === GRID - 1 && Math.abs(dx) <= 1) continue;
    DIES.push([x, y]);
  }
}

/** xorshift32：不用 Math.random，保证每次打开都是同一份数据 */
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0xffffffff;
  };
}

export function sampleTable(): SampleTable {
  const rand = rng(20241201);
  const head = ["lot", "wafer", "step", "温度", "压力", "厚度nm", "良率%", "bin", "die_x", "die_y"];
  const rows: (string | number | null)[][] = [];
  for (const lot of LOTS) {
    for (const wafer of WAFERS) {
      for (const step of STEPS) {
        for (const [dx, dy] of DIES) {
          const cx = dx - HALF;
          const cy = dy - HALF;
          const rr = Math.hypot(cx, cy) / (GRID / 2);
          // 空间失效模型：边缘环 + 簇 + 划痕 + 随机散点（每片特征不同，叠起来才像真实晶圆）
          let pFail = 0.006;
          if (rr > 0.86) pFail += 0.21;
          else if (rr > 0.72) pFail += 0.03;
          if (lot === "L2401" && wafer === "W02") {
            const d = Math.hypot(cx + 3, cy - 2);
            if (d < 2.2) pFail += 0.55;
            else if (d < 3.2) pFail += 0.15;
          }
          if (lot === "L2402" && wafer === "W01") {
            // 斜向划痕（左上 → 右下）
            if (Math.abs(cx - cy + 1) < 0.9 && Math.abs(cx) < 5.5 && Math.abs(cy) < 5.5) pFail += 0.28;
          }
          if (lot === "L2402" && wafer === "W02" && rr > 0.5 && rr < 0.72 && Math.abs(cx) < 2 && cy > 0) pFail += 0.22;
          if (step === "刻蚀") pFail += 0.004;
          const fail = rand() < Math.min(0.95, pFail);
          const bin = fail ? FAIL_BINS[Math.min(FAIL_BINS.length - 1, Math.floor(rand() * FAIL_BINS.length))] : 1;
          const temp = 180 + rand() * 22;
          const pressure = 2.4 + rand() * 0.9;
          const thickness = 92 + rand() * 14 - (step === "薄膜" ? 6 : 0);
          const yieldPct = fail ? 82 + rand() * 12 : 96.2 + rand() * 3.4;
          rows.push([
            lot,
            wafer,
            step,
            Number(temp.toFixed(1)),
            Number(pressure.toFixed(2)),
            Number(thickness.toFixed(1)),
            Number(yieldPct.toFixed(1)),
            bin,
            dx,
            dy,
          ]);
        }
      }
    }
  }
  return { name: "示例 · 晶圆参数与良率", head, rows };
}
