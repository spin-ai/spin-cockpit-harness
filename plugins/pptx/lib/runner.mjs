/**
 * 编排：大纲 → 页级并发（视觉稿 + 翻译 + 门禁）→ 组装 .pptx → 运行报告。
 *
 * 极速 / 精细的差别只在「交互与门禁是否阻断」，不在原生对象标准：
 * 两条路径都走同一个 svg → DrawingML 翻译器。
 */
import { buildDeterministicOutline, normalizeOutline, outlineToPromptText } from "./outline.mjs";
import { renderPageLayout, resolveTheme, THEME_NAMES } from "./designer.mjs";
import { itemsToSvg } from "./layout.mjs";
import { translateSvg } from "./svg/translate.mjs";
import { collectImageHrefs, loadImages } from "./images.mjs";
import { gatePage, applyMode, STRUCTURAL_CODES } from "./gates.mjs";
import { checkSvgGeometry, fitItems, shrinkSvgText, repairSvgGeometry } from "./geometry.mjs";
import { runPool } from "./pool.mjs";
import { buildPptx } from "./ooxml/deck.mjs";
import { checkThemeContrast } from "./contrast.mjs";

export const MODES = {
  quick: { id: "quick", label: "极速", outlineConfirm: false, retries: 1, blockOnError: false },
  precise: { id: "precise", label: "精细", outlineConfirm: true, retries: 2, blockOnError: true },
};

export function normalizeMode(mode) {
  return MODES[String(mode || "").toLowerCase()] || MODES.precise;
}

export async function planOutline({ input = {}, pageCount = 12, llm = null, engine = "auto", signal } = {}) {
  const topic = String(input.topic || "").trim();
  const markdown = String(input.markdown || "").trim();
  const warnings = [];
  const useModel = engine !== "template" && Boolean(llm?.available);

  if (useModel && (topic || markdown)) {
    try {
      const { raw } = await llm.outline({ topic, markdown, pageCount, signal });
      const outline = normalizeOutline(raw, { title: topic || "未命名演示" });
      if (!outline.theme || !THEME_NAMES.includes(outline.theme)) outline.theme = "";
      return { outline, engine: "model", warnings };
    } catch (err) {
      warnings.push(`模型大纲失败，已回落到本地骨架：${String(err?.message || err)}`);
    }
  }
  const outline = buildDeterministicOutline({ topic, markdown, pageCount });
  return { outline, engine: "template", warnings };
}

export function summarizeIssues(issues) {
  const list = issues || [];
  const errors = list.filter((issue) => issue.level === "error").length;
  const warnings = list.filter((issue) => issue.level === "warn").length;
  return {
    level: errors ? "error" : warnings ? "warn" : "ok",
    errors,
    warnings,
    issues: list.map((issue) => ({ level: issue.level, code: issue.code, message: issue.message, downgraded: Boolean(issue.downgraded) })),
  };
}

function summarizeGates(gates) {
  return summarizeIssues(gates.issues || []);
}

/**
 * 一页的完整链路：出稿 → 翻译成原生对象 → 几何门禁 → 修版 → （修不动）回落本地版式。
 *
 * 模型稿和本地稿走同一个翻译器、同一个门禁；差别只在「谁决定版式」和修法：
 *  - 本地稿：门禁读版面图元（字号 / 行数 / 容器都是已知量），修法是缩字号 + 重新断行；
 *  - 模型稿：门禁读 SVG 里反推出来的行，修法是整页缩字号，仍不过就回落本地版式。
 */
async function producePage({ page, index, total, outline, mode, llm, theme, signal, imageLoader, styleHint, allowModel, onProgress, forceSafe = false }) {
  const started = Date.now();
  const attempts = [];
  const fixes = [];
  const attemptsAllowed = allowModel && llm?.available && !forceSafe ? MODES[mode].retries : 0;
  let lastError = null;

  async function translateAndGate(svgText, engine) {
    const hrefs = collectImageHrefs(svgText);
    const loaded = hrefs.length ? await loadImages(hrefs, imageLoader) : { assets: new Map(), warnings: [] };
    onProgress?.({ type: "page", page_id: page.page_id, index, state: "translating", engine, total });
    const translated = translateSvg(svgText, { resolveImage: (href) => loaded.assets.get(href) || null });
    const gates = gatePage({ outline: page, svgText, translated, pageIndex: index });
    if (loaded.warnings.length) {
      for (const warning of loaded.warnings) gates.issues.push({ level: "warn", code: "IMAGE", message: warning });
      gates.warnings += loaded.warnings.length;
    }
    return { svg: svgText, translated, gates };
  }

  /** 本地版式：图元门禁 + 自动修版，最后一定吐一份能翻的 SVG */
  async function templateProduced({ safe = false, reason = "", shrink = 1 } = {}) {
    const layout = renderPageLayout(page, { theme, index, total, deckTitle: outline.title, safe });
    const fitted = fitItems(layout.items, { maxPasses: 4 });
    const items = shrink === 1 ? fitted.items : fitted.items.map((item) => (item.kind === "text" ? { ...item, size: item.size * shrink } : item));
    fixes.push(...fitted.fixes.map((fix) => ({ ...fix, engine: "template" })));
    if (reason) fixes.push({ action: reason, page: page.page_id });
    const svg = itemsToSvg(items, { background: "" });
    const produced = await translateAndGate(svg, "template");
    if (!fitted.ok) {
      for (const issue of fitted.unresolved) {
        produced.gates.issues.push({ ...issue, level: "warn", unrepaired: true });
      }
    }
    return produced;
  }

  for (let attempt = 1; attempt <= attemptsAllowed; attempt += 1) {
    const attemptStarted = Date.now();
    try {
      onProgress?.({ type: "page", page_id: page.page_id, index, state: "generating", engine: "model", attempt, total });
      const { svg } = await llm.pageSvg({ outline, page, index, total, theme, styleHint, signal });
      let candidate = svg;
      // 模型稿的几何修版：先按出问题的文本块定向缩字号；仍不过再整页兜底缩一档
      let geometry = null;
      for (let round = 0; round < 2; round += 1) {
        const repaired = repairSvgGeometry(candidate, { maxPasses: 3 });
        if (repaired.fixes.length) {
          candidate = repaired.svg;
          fixes.push(...repaired.fixes.map((fix) => ({ ...fix, page: page.page_id, engine: "model" })));
        }
        geometry = checkSvgGeometry(candidate, { boxes: translateSvg(candidate, {}).boxes });
        if (geometry.ok) break;
        candidate = shrinkSvgText(candidate, 0.9);
        fixes.push({ action: "shrink-model-svg", to: 0.9, page: page.page_id, engine: "model" });
        geometry = checkSvgGeometry(candidate, { boxes: translateSvg(candidate, {}).boxes });
        if (geometry.ok) break;
      }
      const produced = await translateAndGate(candidate, "model");
      attempts.push({ engine: "model", attempt, ms: Date.now() - attemptStarted, issues: produced.gates.issues.length, errors: produced.gates.errors, geometry: geometry?.errors || 0 });
      if (!produced.gates.errors || mode === "quick") {
        return { ok: true, ...produced, engine: "model", attempts, ms: Date.now() - started, index, fixes };
      }
      lastError = new Error(`模型稿门禁未通过：${produced.gates.issues.filter((i) => i.level === "error").map((i) => i.message).join("；")}`);
    } catch (err) {
      lastError = err;
      attempts.push({ engine: "model", attempt, ms: Date.now() - attemptStarted, error: String(err?.message || err) });
    }
  }

  // 模板兜底：与模型稿同一个翻译器和门禁，差距只在「谁决定版式」
  const attemptStarted = Date.now();
  let produced;
  try {
    produced = await templateProduced({ safe: forceSafe, reason: lastError ? "fallback-template" : "" });
  } catch (err) {
    // 本地版式都翻不出来：再退一步，用最稳的 bullets 版式重出一次
    try {
      produced = await templateProduced({ safe: true, reason: "fallback-safe-layout" });
    } catch (inner) {
      return {
        ok: false,
        page_id: page.page_id,
        index,
        title: page.title,
        engine: "template",
        error: String(inner?.message || err),
        attempts,
        ms: Date.now() - started,
        fixes,
      };
    }
  }
  attempts.push({ engine: "template", attempt: 1, ms: Date.now() - attemptStarted, issues: produced.gates.issues.length, errors: produced.gates.errors });
  return { ok: true, ...produced, engine: "template", attempts, ms: Date.now() - started, index, fixes, lastError: lastError ? String(lastError?.message || lastError) : "" };
}

/** 单页内容签名：确认大纲 / 局部修改时用来判断哪些页没变、可以直接复用。 */
export function pageSignature(page = {}) {
  return JSON.stringify({
    layout_hint: page.layout_hint || "bullets",
    title: page.title || "",
    subtitle: page.subtitle || "",
    bullets: page.bullets || [],
    table: page.table || null,
    notes: page.notes || "",
    visual_instruction: page.visual_instruction || "",
    image_href: page.image_href || "",
  });
}

/**
 * @returns {Promise<{slides: object[], pages: object[], report: object, svgs: string[], warnings: string[]}>}
 */
export async function generateDeck({
  outline,
  mode = "precise",
  concurrency = 5,
  theme = "",
  engine = "auto",
  llm = null,
  signal,
  onProgress,
  imageLoader = {},
  styleHint = "",
  runId = "",
  verifier = null,
  verifyRepair = true,
  reuse = null,
} = {}) {
  const settings = normalizeMode(mode);
  const resolvedTheme = resolveTheme(theme || outline.theme || "paper");
  const themeName = THEME_NAMES.find((name) => resolveTheme(name) === resolvedTheme) || "paper";
  const total = outline.pages.length;
  const allowModel = engine !== "template" && Boolean(llm?.available);
  const globalWarnings = [];
  if (engine === "model" && !llm?.available) globalWarnings.push("选择了模型版式，但模型未配置：已用本地版式生成");
  const themeContrast = checkThemeContrast(resolvedTheme);
  if (!themeContrast.ok) {
    for (const item of themeContrast.results.filter((entry) => !entry.ok)) {
      globalWarnings.push(`主题对比度不足：${item.label} ${item.ratio}（需要 ≥ ${themeContrast.minRatio}）`);
    }
  }
  const startedAt = new Date();
  const started = Date.now();

  onProgress?.({ type: "phase", phase: "pages", state: "start", total, concurrency });

  // 复用队列：只有内容签名完全一致的页面才跳过模型/版式生成
  const reuseQueues = new Map();
  for (const item of Array.isArray(reuse) ? reuse : []) {
    if (!item?.signature || !item?.slide || !item?.page) continue;
    const list = reuseQueues.get(item.signature) || [];
    list.push(item);
    reuseQueues.set(item.signature, list);
  }
  const takeReuse = (page) => {
    const queue = reuseQueues.get(pageSignature(page));
    return queue?.length ? queue.shift() : null;
  };

  const { results, peak } = await runPool(outline.pages, (page, index) => {
    const cached = takeReuse(page);
    if (cached) {
      onProgress?.({ type: "page", page_id: page.page_id, index, state: "done", engine: cached.page?.engine || "reused", ms: 0, gates: cached.page?.gates || null, reused: true, total });
      return { reused: true, slide: cached.slide, page: cached.page };
    }
    return producePage({
      page, index, total, outline, mode: settings.id, llm, theme: resolvedTheme, signal, imageLoader, styleHint, allowModel, onProgress,
    });
  }, {
    concurrency,
    signal,
    onStart: (page, index) => onProgress?.({ type: "page", page_id: page.page_id, index, state: "queued", total }),
    onSettle: (page, result, index) => {
      const value = result.ok ? result.value : null;
      if (value?.reused) return;
      const gates = value?.gates ? summarizeGates(applyMode(value.gates.issues, settings.id)) : null;
      onProgress?.({
        type: "page",
        page_id: page.page_id,
        index,
        state: result.ok ? (gates?.errors ? "failed" : "done") : result.canceled ? "canceled" : "failed",
        engine: value?.engine || "template",
        ms: value?.ms || 0,
        gates,
        attempts: value?.attempts || [],
        total,
      });
    },
  });

  const pages = [];
  const rendered = [];
  results.forEach((result, index) => {
    const page = outline.pages[index];
    if (result.ok && result.value?.reused) {
      const stampPage = result.value.page || {};
      const slide = result.value.slide;
      rendered.push({ page_id: page.page_id, index, slide });
      pages.push({
        ...stampPage,
        page_id: page.page_id,
        index,
        title: page.title,
        layout_hint: page.layout_hint,
        state: "done",
        reused: true,
        note: String(page.notes || stampPage.note || ""),
      });
      return;
    }
    if (result.ok) {
      const value = result.value;
      const issues = applyMode(value.gates.issues, settings.id);
      const gates = summarizeGates({ ...value.gates, issues });
      // 只有结构性缺陷才丢页；几何问题修完降级成 warning，照常交付（宁可带注记，也不输出空白）
      const structural = (value.gates.issues || []).filter((issue) => issue.level === "error" && STRUCTURAL_CODES.has(issue.code));
      const blocked = Boolean(structural.length && settings.blockOnError);
      const slide = { shapes: value.translated.shapes, media: value.translated.media, notes: page.notes || "" };
      rendered.push({ page_id: page.page_id, index, slide: blocked ? null : slide });
      pages.push({
        page_id: page.page_id,
        index,
        title: page.title,
        layout_hint: page.layout_hint,
        state: blocked ? "failed" : "done",
        engine: value.engine,
        ms: value.ms,
        attempts: value.attempts,
        gates: { ...gates, fixes: value.fixes || [] },
        fixes: value.fixes || [],
        textBoxes: (value.translated.boxes || []).filter((box) => box.kind === "text" && !box.decor),
        objects: value.translated.shapes.length,
        texts: value.translated.stats.texts,
        images: value.translated.stats.images,
        note: String(page.notes || ""),
        lastError: value.lastError || "",
        svg: value.svg,
      });
      if (value.lastError) globalWarnings.push(`${page.title}：${value.lastError}`);
    } else {
      rendered.push({ page_id: page.page_id, index, slide: null });
      pages.push({
        page_id: page.page_id,
        index,
        title: page.title,
        state: result.canceled ? "canceled" : "failed",
        engine: "template",
        ms: 0,
        attempts: [],
        gates: { level: "error", errors: 1, warnings: 0, issues: [{ level: "error", code: "PAGE_FAILED", message: result.error || "生成失败" }] },
        objects: 0,
        texts: 0,
        images: 0,
        note: String(page.notes || ""),
      });
    }
  });

  const committed = rendered.filter((entry) => entry.slide);
  const slides = committed.map((entry) => entry.slide);
  const svgs = committed.map((entry) => pages.find((page) => page.page_id === entry.page_id)?.svg || "");
  const failedPages = pages.filter((page) => page.state === "failed").map((page) => page.page_id);
  if (!slides.length) throw new Error("所有页面都失败了，没有可交付的文件");

  let buffer = buildPptx({ slides, title: outline.title, background: resolvedTheme.bg });
  let verify = null;

  // DeckCraft 校验：读回 box + 实渲染对差。发现真溢出就先按页回落本地版式，再核一遍。
  if (typeof verifier === "function") {
    verify = await verifier({ buffer, slides, pages, outline, rendered, background: resolvedTheme.bg }).catch((err) => ({ available: false, reason: String(err?.message || err) }));
    if (verify?.available) {
      const overflowPages = new Set((verify.pages || []).filter((entry) => entry.issues?.some((issue) => issue.code === "RENDER_TEXT_OVERFLOW")).map((entry) => entry.index));
      if (verifyRepair && overflowPages.size) {
        for (const index of overflowPages) {
          const page = outline.pages[index];
          const repaired = await producePage({
            page, index, total, outline, mode: settings.id, llm, theme: resolvedTheme, signal, imageLoader, styleHint, allowModel: false, onProgress, forceSafe: true,
          }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
          if (!repaired || repaired.error) continue;
          const record = pages[index];
          record.engine = repaired.engine;
          record.repaired = true;
          record.fixes = [...(record.fixes || []), { action: "fallback-safe-layout", reason: "deckcraft 实渲染溢出", page: page.page_id }];
          record.gates = { ...summarizeGates(applyMode(repaired.gates.issues, settings.id)), fixes: record.fixes };
          record.textBoxes = (repaired.translated.boxes || []).filter((box) => box.kind === "text" && !box.decor);
          record.svg = repaired.svg;
          rendered[index] = { page_id: page.page_id, index, slide: { shapes: repaired.translated.shapes, media: repaired.translated.media, notes: page.notes || "" } };
        }
        const rebuilt = rendered.filter((entry) => entry.slide).map((entry) => entry.slide);
        buffer = buildPptx({ slides: rebuilt, title: outline.title, background: resolvedTheme.bg });
        // 只复核被修复的页面；其余页直接复用第一轮结果与缓存 PNG
        const patched = await verifier({
          buffer, slides: rebuilt, pages, outline, rendered, background: resolvedTheme.bg,
          onlyIndexes: [...overflowPages],
        }).catch((err) => ({ available: false, reason: String(err?.message || err) }));
        if (patched?.available) {
          const byIndex = new Map((verify.pages || []).map((entry) => [entry.index, entry]));
          for (const entry of patched.pages || []) byIndex.set(entry.index, entry);
          verify.pages = [...byIndex.values()].sort((a, b) => a.index - b.index);
          const previewMap = new Map((verify.previews || []).map((entry) => [entry.index, entry]));
          for (const entry of patched.previews || []) previewMap.set(entry.index, entry);
          verify.previews = [...previewMap.values()].sort((a, b) => a.index - b.index);
          verify.stats = { ...(verify.stats || {}), ...(patched.stats || {}) };
          verify.tool = patched.tool || verify.tool;
          verify.repairedPages = [...overflowPages];
        }
      }
    }
  }
  const durationMs = Date.now() - started;
  const reusedPages = pages.filter((page) => page.reused).map((page) => page.page_id);
  const report = {
    runId,
    mode: settings.id,
    reusedPages,
    theme: themeName,
    engine: engine === "template" ? "template" : allowModel ? "model+template" : "template",
    model: allowModel ? llm?.model || "" : "",
    concurrency,
    peakConcurrency: peak,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs,
    pages,
    failedPages,
    warnings: globalWarnings,
    themeContrast,
    totals: {
      slides: slides.length,
      objects: pages.reduce((sum, page) => sum + page.objects, 0),
      texts: pages.reduce((sum, page) => sum + page.texts, 0),
      images: pages.reduce((sum, page) => sum + page.images, 0),
      notes: slides.filter((slide) => String(slide.notes || "").trim()).length,
      gateErrors: pages.reduce((sum, page) => sum + (page.gates?.errors || 0), 0),
      gateWarnings: pages.reduce((sum, page) => sum + (page.gates?.warnings || 0), 0),
      fixes: pages.reduce((sum, page) => sum + (page.fixes?.length || 0), 0),
      unrepaired: pages.reduce((sum, page) => sum + (page.gates?.issues || []).filter((issue) => issue.unrepaired).length, 0),
      renderChecks: verify?.available ? (verify.pages || []).length : 0,
      renderErrors: verify?.available ? (verify.pages || []).reduce((sum, entry) => sum + (entry.issues || []).filter((issue) => issue.level === "error").length, 0) : 0,
      reused: reusedPages.length,
    },
    verify: verify
      ? {
        available: Boolean(verify.available),
        tool: verify.tool || null,
        reason: verify.reason || "",
        repairedPages: verify.repairedPages || [],
        pages: (verify.pages || []).map((entry) => ({
          index: entry.index,
          page_id: entry.page_id,
          issues: (entry.issues || []).map((issue) => ({ level: issue.level, code: issue.code, message: issue.message })),
          render: entry.render || null,
        })),
      }
      : null,
    outlineDigest: outlineToPromptText(outline),
  };

  onProgress?.({ type: "done", report, total });
  return { buffer, slides, pages, report, svgs, rendered, warnings: globalWarnings, verify: report.verify, previews: verify?.previews || [] };
}

/** 单页重试 / 局部重排之后重新装包（report 由调用方合并） */
export function repackage({ outline, rendered, theme = "" }) {
  const resolvedTheme = resolveTheme(theme || outline.theme || "paper");
  const slides = rendered.filter((entry) => entry.slide).map((entry) => entry.slide);
  if (!slides.length) throw new Error("没有可写入的页面");
  return buildPptx({ slides, title: outline.title, background: resolvedTheme.bg });
}

export { producePage };

/** 一步到底：CLI 与「快捷生成」用；精确模式仍然先返回 awaiting_outline */
export async function runDeck({
  input = {}, outline: provided = null, mode = "precise", concurrency = 5, theme = "", engine = "auto",
  pageCount = 12, llm = null, signal, onProgress, imageLoader = {}, styleHint = "", runId = "", writeFile,
  verifier = null, verifyRepair = true,
} = {}) {
  const warnings = [];
  let outline = provided;
  if (!outline) {
    const planned = await planOutline({ input, pageCount, llm, engine, signal });
    outline = planned.outline;
    warnings.push(...planned.warnings);
  }
  if (!theme && outline.theme) theme = outline.theme;
  const result = await generateDeck({ outline, mode, concurrency, theme, engine, llm, signal, onProgress, imageLoader, styleHint, runId, verifier, verifyRepair });
  if (writeFile) await writeFile({ buffer: result.buffer, report: result.report, svgs: result.svgs, outline });
  return { ...result, outline, warnings: [...warnings, ...result.warnings] };
}
