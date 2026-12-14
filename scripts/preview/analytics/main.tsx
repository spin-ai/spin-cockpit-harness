/** 图表分析面板的隔离预览（dock 形态：左 Chat 占位，右面板）：见 scripts/preview/analytics.mjs。 */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../src/design-system.css";
import "../../../src/styles.css";
import "../../../src/analytics/analytics.css";
import { Analytics } from "../../../src/components/Analytics";
import type { ElementContext } from "../../../src/types";
import { sampleTable } from "../../../src/analytics/sample";
import { normalizeRecipeTable, suggestRecipe } from "../../../src/analytics/chartkit/recipe";
import { RECIPE_SCHEMAS, makeRecipe } from "../../../src/analytics/chartkit/recipeSchema";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";
const sample = sampleTable();
const demo = params.has("demo");
const type = params.get("type") || "bar";
const panelWidth = Number(params.get("w")) || 620;

const act = async (action: string, payload: any) => {
  if (action !== "pluginInvoke") return null;
  if (payload.method === "analytics.state.load") {
    if (!demo) return null;
    const table = { head: sample.head, rows: sample.rows };
    const fields = normalizeRecipeTable(table).fields;
    const recipe = (RECIPE_SCHEMAS as Record<string, unknown>)[type] ? makeRecipe(type as never, fields) : suggestRecipe(table);
    return { dataset: { ...sample, source: "sample" }, recipe };
  }
  if (payload.method === "analytics.state.clear") return null;
  if (payload.method === "analytics.chartImage.save") return { path: "/tmp/preview-chart.png" };
  return { ok: true };
};

function Preview() {
  const [ctx, setCtx] = useState<ElementContext | null>(null);
  return (
    <div style={{ display: "flex", height: "100vh", background: "var(--page-canvas)" }}>
      <div style={{ flex: 1, minWidth: 200, padding: 16, display: "flex", flexDirection: "column", gap: 8, fontSize: 12, color: "var(--muted)" }}>
        <b style={{ color: "var(--fg)" }}>Chat（占位）</b>
        <span>左边是对话；右边是 dock 里的分析面板，两边并排。</span>
        {ctx && (
          <div className="composer-ctx" style={{ marginTop: "auto" }}>
            <span className="mono ellipsis" title={ctx.selector}>{ctx.selector}</span>
            <span className="faint mono">{ctx.source?.file}</span>
            {ctx.screenshot && <span className="faint mono" title={ctx.screenshot}>截图 {ctx.screenshot.split("/").pop()}</span>}
          </div>
        )}
      </div>
      <div className="plugin-workbench-panel" style={{ width: panelWidth, flex: "none" }}>
        <div className="plugin-workbench-native">
          <Analytics act={act as never} onContext={setCtx} context={ctx} />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
