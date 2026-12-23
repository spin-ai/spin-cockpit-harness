/**
 * 插件卡内嵌的 STDF 互动预览：
 * - 晶圆图：切 wafer + chartkit WaferMap（hover 看 die / Bin）
 * - Bin：Pareto 图
 * - 测试项：均值 / Cpk / 失效数紧凑列表
 * 只吃卡片的 preview 轻量数据，不重新解析 STDF。
 */
import { useMemo, useState } from "react";
import { RecipeChart } from "../analytics/chartkit/RecipeChart";
import type { ChartRecipe, RecipeTable } from "../analytics/chartkit/recipe";
import { Segmented } from "./Tabs";
import "../analytics/analytics.css";

type StdfPreviewData = {
  kind: "stdf";
  file?: string;
  lotId?: string;
  partTyp?: string;
  summary?: { total?: number; pass?: number; fail?: number; yieldPct?: number | null; wafers?: number; tests?: number; measurements?: number };
  wafers?: { waferId: string; total: number; pass: number; fail: number; yieldPct: number | null; dies?: (string | number)[][] }[];
  bins?: { bin: string; name?: string; count: number; pct?: number | null }[];
  tests?: { testNum: number; testTxt: string; units?: string; mean?: number | null; cpk?: number | null; fails?: number; n?: number }[];
};

const fmtPct = (v: number | null | undefined) => (v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toFixed(2)}%`);
const fmtNum = (v: number | null | undefined, digits = 2) => {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  if (Math.abs(n) >= 10000 || (Math.abs(n) > 0 && Math.abs(n) < 0.001)) return n.toExponential(2);
  return n.toFixed(digits).replace(/\.?0+$/, "");
};

const WAFER_RECIPE: ChartRecipe = {
  type: "wafermap", x: "die_x", y: "die_y", value: "bin",
  colorMode: "bin", showGrid: true, notchDeg: 90,
};
const BIN_RECIPE: ChartRecipe = { type: "pareto", x: "bin", y: "count", agg: "sum", topN: 10 };

export function StdfChatPreview({ preview }: { preview: StdfPreviewData }) {
  const wafers = preview.wafers || [];
  const bins = preview.bins || [];
  const tests = preview.tests || [];
  const [tab, setTab] = useState<"wafer" | "bins" | "tests">("wafer");
  const [waferIdx, setWaferIdx] = useState(0);
  const wafer = wafers[Math.min(waferIdx, Math.max(0, wafers.length - 1))] || null;

  const waferTable = useMemo<RecipeTable | null>(() => {
    if (!wafer?.dies?.length) return null;
    return {
      head: ["die_x", "die_y", "bin"],
      keys: ["die_x", "die_y", "bin"],
      rows: wafer.dies.map((d) => [d[0], d[1], d[2]]),
    };
  }, [wafer]);

  const binTable = useMemo<RecipeTable | null>(() => {
    if (!bins.length) return null;
    return {
      head: ["bin", "count"],
      keys: ["bin", "count"],
      rows: bins.map((b) => [`Bin${b.bin}${b.name ? ` ${b.name}` : ""}`, b.count]),
    };
  }, [bins]);

  const tabs = [
    { id: "wafer", label: "晶圆图" },
    { id: "bins", label: "Bin 分布" },
    { id: "tests", label: "测试项" },
  ];

  return (
    <div className="stdf-preview">
      <div className="stdf-preview-bar">
        <Segmented
          ariaLabel="STDF 预览"
          value={tab}
          onChange={(next) => setTab(next as "wafer" | "bins" | "tests")}
          items={tabs}
        />
        {tab === "wafer" && wafers.length > 0 && (
          <div className="stdf-preview-wafers" role="tablist" aria-label="晶圆">
            {wafers.map((w, i) => (
              <button
                key={w.waferId || i}
                type="button"
                role="tab"
                aria-selected={i === waferIdx}
                className={`stdf-wafer-chip${i === waferIdx ? " on" : ""}`}
                title={`${w.waferId} · ${fmtPct(w.yieldPct)} · ${w.total} DUT`}
                onClick={() => setWaferIdx(i)}
              >{w.waferId || `W${i + 1}`}</button>
            ))}
          </div>
        )}
        {tab === "wafer" && wafer && (
          <span className="stdf-preview-meta">良率 {fmtPct(wafer.yieldPct)} · {wafer.total} DUT · FAIL {wafer.fail}</span>
        )}
      </div>
      <div className="stdf-preview-body">
        {tab === "wafer" && (
          waferTable
            ? <RecipeChart table={waferTable} recipe={WAFER_RECIPE} height={220} maxRows={20} />
            : <div className="stdf-preview-empty">这个 wafer 没有 die 明细</div>
        )}
        {tab === "bins" && (
          binTable
            ? <RecipeChart table={binTable} recipe={BIN_RECIPE} height={220} maxRows={10} />
            : <div className="stdf-preview-empty">没有 Bin 记录</div>
        )}
        {tab === "tests" && (
          tests.length ? (
            <div className="stdf-preview-tests">
              {tests.map((t) => (
                <div className="stdf-test-row" key={t.testNum}>
                  <span className="mono stdf-test-num">{t.testNum}</span>
                  <b className="ellipsis" title={t.testTxt}>{t.testTxt}</b>
                  <span className="mono stdf-test-val">{fmtNum(t.mean)}{t.units ? ` ${t.units}` : ""}</span>
                  <span className={`stdf-test-cpk${typeof t.cpk === "number" && t.cpk < 1.33 ? " warn" : ""}`}>Cpk {fmtNum(t.cpk)}</span>
                  <span className="stdf-test-fail">{t.fails ? `FAIL ${t.fails}` : "0 FAIL"}</span>
                </div>
              ))}
            </div>
          ) : <div className="stdf-preview-empty">没有测试项</div>
        )}
      </div>
    </div>
  );
}

export default StdfChatPreview;
