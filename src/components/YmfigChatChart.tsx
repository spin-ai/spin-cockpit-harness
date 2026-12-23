/**
 * Chat 消息里的 .ymfig 内嵌图：直接读项目内文件 → parseYmfig → chartkit RecipeChart。
 *
 * 图在对话主体里就能看，不用切到右侧面板；顶部仍保留「在图表分析中打开」按钮。
 * 只有消息里真的出现 .ymfig 路径时才会 lazy 加载这个组件，不压首屏。
 */
import { useEffect, useMemo, useState } from "react";
import { RecipeChart } from "../analytics/chartkit/RecipeChart";
import { makeRecipe, RECIPE_SCHEMAS } from "../analytics/chartkit/recipeSchema";
import { normalizeRecipeTable, type ChartRecipe, type RecipeChartType, type RecipeTable } from "../analytics/chartkit/recipe";
import { parseYmfig, ymfigToTable } from "../analytics/ymfig";
import { ChevronDownIcon } from "./Icons";
import "../analytics/analytics.css";

const PLUGIN_ID = "ai.cockpit.analytics";
const VIEW_ID = "analytics";

type Loaded = { title: string; rows: number; recipe: ChartRecipe; table: RecipeTable };

export function YmfigChatChart({ path: file, root }: { path: string; root?: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hiddenBins, setHiddenBins] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    setLoaded(null);
    setError("");
    setHiddenBins(new Set());
    void window.harness.filesRead(file, root).then((res) => {
      if (!alive) return;
      if (res?.error) { setError(res.error); return; }
      const text = String(res?.text || "");
      if (!text.trim()) { setError("文件为空"); return; }
      try {
        const parsed = parseYmfig(text, file.split("/").filter(Boolean).pop() || "figure.ymfig");
        const table = ymfigToTable(parsed);
        const fields = normalizeRecipeTable(table).fields;
        if (!fields.length || !table.rows.length) throw new Error("ymfig 没有可用数据");
        const raw = parsed.recipe || {};
        const type = String(raw.type || "");
        const base = (type ? makeRecipe(type as RecipeChartType, fields) : null) || { type: (type || "bar") } as ChartRecipe;
        const merged: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
        for (const [k, v] of Object.entries(raw)) {
          if (k === "kind") continue;
          if (k === "options" && v && typeof v === "object") {
            for (const [ok, ov] of Object.entries(v as Record<string, unknown>)) merged[ok] = ov;
            continue;
          }
          merged[k] = v;
        }
        merged.type = type || base.type || "bar";
        setLoaded({
          title: parsed.name || pathName(file),
          rows: parsed.rows.length,
          recipe: merged as unknown as ChartRecipe,
          table,
        });
      } catch (err) {
        setError(String((err as Error)?.message || err));
      }
    }).catch((err) => {
      if (alive) setError(String((err as Error)?.message || err));
    });
    return () => { alive = false; };
  }, [file, root]);

  const typeLabel = useMemo(() => {
    const type = loaded?.recipe?.type;
    if (!type) return "";
    return RECIPE_SCHEMAS[type as RecipeChartType]?.label || String(type);
  }, [loaded]);
  const isWafer = loaded?.recipe?.type === "wafermap";
  const chartHeight = expanded ? (isWafer ? 420 : 360) : (isWafer ? 240 : 190);
  const toggleBin = (key: string) => {
    setHiddenBins((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const openPanel = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await window.harness.action("pluginOpenFile", {
        path: file,
        pluginId: PLUGIN_ID,
        viewId: VIEW_ID,
        root: root || undefined,
        noCard: true,
      });
    } catch (err) {
      setError(`打开面板失败：${String((err as Error)?.message || err)}`);
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="ds-inline-preview ymfig-chat-preview" aria-label={`图表预览 ${file}`}>
      <div className="ds-ip-head">
        <span className="ds-ip-tag">图表</span>
        <b className="ds-ip-title ellipsis" title={file}>{loaded?.title || pathName(file)}</b>
        {loaded && <span className="ds-ip-meta">{typeLabel} · {loaded.rows.toLocaleString()} 行</span>}
        <span className="ds-ip-spacer" />
        <button
          className="icon-btn"
          aria-expanded={expanded}
          aria-label={expanded ? "收起图表" : "展开图表"}
          title={expanded ? "收起图表" : "展开图表"}
          disabled={!loaded}
          onClick={() => setExpanded((v) => !v)}
        >
          <ChevronDownIcon size={13} className={expanded ? "rot-180" : ""} />
        </button>
        <button className="btn tiny" disabled={opening} onClick={() => void openPanel()} title="在右侧图表分析面板中打开">
          {opening ? "打开中…" : "在图表分析中打开"}
        </button>
      </div>
      {error ? (
        <div className="ds-ip-empty">{error}</div>
      ) : !loaded ? (
        <div className="ds-ip-empty">正在渲染图表…</div>
      ) : (
        <div className="ymfig-chat-frame">
          <div className="analytics ymfig-chat-card">
            <RecipeChart
              table={loaded.table}
              recipe={loaded.recipe}
              height={chartHeight}
              maxRows={20}
              hidden={hiddenBins}
              onToggleLegend={toggleBin}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function pathName(file: string) {
  return file.split("/").filter(Boolean).pop() || "图表";
}

export default YmfigChatChart;
