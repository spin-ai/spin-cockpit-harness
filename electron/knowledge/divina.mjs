/**
 * Divina 本地决策模型适配器（Jev-compatible System One）。
 *
 * Divina（开源 Jev 兼容决策模型，见 `~/Documents/GitWorksapce/divina`）暴露
 * `POST /v1/systemone`：请求 `{ model, state, questions }`，响应
 * `answers[qid].noul ∈ [0,1]`。它不是 rerank，也不是聊天模型；这里只负责把
 * Rust `decision.evaluate` 回调翻译成 JEV `noul` 问题，并把概率送回 sagd。
 *
 * 服务由用户本机启动（默认 `http://127.0.0.1:8080/v1/systemone`）：
 *   python -m divina serve --model-path runs/demo-sft-v3 --port 8080
 */

const DEFAULT_URL = "http://127.0.0.1:8080/v1/systemone";
const DEFAULT_MODEL = "divina";
const DEFAULT_TIMEOUT_MS = 1800;

const CRITERION =
  "判断候选片段本身是否提供了回答原问题所必需的事实（必要的实体、关系或数值）。" +
  "只用候选片段本身，不把其它上下文里的事实算到候选头上；" +
  "只是主题相关、可选背景、实体或关系不对的都不算。";
const CRITERIA = {
  true: "该候选本身提供了回答原问题所必需的事实。",
  false: "候选只是相关背景、实体或关系不对，或必要事实只出现在其它片段里。",
};

function clip(text, max) {
  const value = String(text ?? "");
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/**
 * 接受 base URL 或完整路径：`http://127.0.0.1:8080` / `.../v1` / `.../v1/systemone`。
 * 非本机地址必须走 https（避免把检索问题明文发到网络）。
 */
export function normalizeDivinaUrl(input) {
  const raw = String(input ?? "").trim() || DEFAULT_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Divina 地址非法：${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Divina 只支持 http/https：${raw}`);
  }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && !local) {
    throw new Error("Divina 本地地址必须使用 localhost / 127.0.0.1；远程地址请用 https");
  }
  let pathname = url.pathname.replace(/\/+$/, "");
  if (!pathname) pathname = "/v1/systemone";
  else if (!pathname.endsWith("/systemone")) {
    pathname = pathname.endsWith("/v1") ? `${pathname}/systemone` : `${pathname}/v1/systemone`;
  }
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * 把 SAG2 host 回调参数翻译为 Divina/JEV wire format。
 * `candidates` 为空时返回 null。
 */
export function buildDivinaDecisionRequest({
  query,
  evidence = [],
  candidates = [],
  model = DEFAULT_MODEL,
} = {}) {
  const list = (Array.isArray(candidates) ? candidates : [])
    .map((candidate) => ({
      candidate_id: Number(candidate?.candidate_id),
      heading: clip(candidate?.heading, 160),
      text: clip(candidate?.text, 500),
    }))
    .filter((candidate) => Number.isFinite(candidate.candidate_id));
  if (!list.length) return null;
  // 与官方 sag2.py 的 state 字段对齐，同时截断到小模型可承受的长度。
  const state = JSON.stringify({
    original_question: clip(query, 600),
    previously_retrieved_evidence: (Array.isArray(evidence) ? evidence : [])
      .slice(-3)
      .map((item) => clip(item, 240)),
  });
  const questions = {};
  for (const candidate of list) {
    questions[`candidate_${candidate.candidate_id}`] = {
      type: "noul",
      instructions: [
        CRITERION,
        `候选标题：${candidate.heading || "（无）"}`,
        `候选片段：${candidate.text}`,
      ].join("\n"),
      criteria: CRITERIA,
    };
  }
  return { model: String(model || DEFAULT_MODEL), state, questions };
}

/** 解析 Divina 响应；只接受本批候选的 `noul`，缺少任一候选直接报错（由 Rust 回落）。 */
export function parseDivinaResponse(data, candidates = []) {
  const answers = data && typeof data === "object" ? data.answers : null;
  if (!answers || typeof answers !== "object") throw new Error("Divina 响应缺少 answers");
  const valid = (Array.isArray(candidates) ? candidates : [])
    .map((candidate) => Number(candidate?.candidate_id))
    .filter((id) => Number.isFinite(id));
  const decisions = [];
  for (const id of valid) {
    const key = `candidate_${id}`;
    const answer = answers[key];
    if (!answer || typeof answer !== "object") {
      throw new Error(`Divina 响应缺少候选 ${key}`);
    }
    const raw = Number(answer.noul ?? answer.probabilities?.true);
    if (!Number.isFinite(raw)) {
      throw new Error(`Divina 对 ${key} 返回了非法 noul：${answer.noul}`);
    }
    const p = Math.max(0.001, Math.min(0.999, raw));
    decisions.push({
      candidate_id: id,
      p,
      label: p >= 0.5,
      raw,
      provider: "divina",
    });
  }
  if (!decisions.length) throw new Error("Divina 没有返回任何合法候选");
  return decisions;
}

/**
 * @param {{
 *   url?: string | (() => string),
 *   model?: string | (() => string),
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   logger?: Console,
 * }} [options]
 */
export function createDivinaDecisionHandler({
  url = DEFAULT_URL,
  model = DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = console,
} = {}) {
  return async function handleDecision(method, params = {}) {
    if (String(method) !== "decision.evaluate") {
      throw new Error(`未注册的决策回调：${method}`);
    }
    if (typeof fetchImpl !== "function") {
      throw Object.assign(new Error("当前运行环境没有 fetch，无法调用 Divina"), { code: "no-fetch" });
    }
    const endpoint = normalizeDivinaUrl(typeof url === "function" ? url() : url);
    const modelName = typeof model === "function" ? model() : model;
    const candidates = (Array.isArray(params.candidates) ? params.candidates : [])
      .map((candidate) => ({
        candidate_id: Number(candidate.candidate_id),
        heading: clip(candidate.heading, 160),
        text: clip(candidate.text, 500),
      }))
      .filter((candidate) => Number.isFinite(candidate.candidate_id));
    const payload = buildDivinaDecisionRequest({
      query: params.query,
      evidence: params.evidence,
      candidates,
      model: modelName || DEFAULT_MODEL,
    });
    if (!payload) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      if (error?.name === "AbortError") {
        throw Object.assign(new Error(`Divina 请求超时（${timeoutMs}ms）`), { code: "timeout" });
      }
      throw Object.assign(new Error(`Divina 连接失败：${error?.message || error}`), { code: "unavailable" });
    } finally {
      clearTimeout(timer);
    }
    if (!response?.ok) {
      const body = await response?.text?.().catch(() => "") || "";
      throw Object.assign(
        new Error(`Divina 返回 HTTP ${response?.status ?? "?"}${body ? `：${body.slice(0, 200)}` : ""}`),
        { code: "http-error" },
      );
    }
    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error(`Divina 响应不是合法 JSON：${error.message}`);
    }
    try {
      return parseDivinaResponse(data, candidates);
    } catch (error) {
      logger?.warn?.(`[knowledge] Divina 响应解析失败：${error.message}`);
      throw error;
    }
  };
}

/** 设置页/测试可用的健康检查。 */
export async function probeDivina({ url = DEFAULT_URL, fetchImpl = globalThis.fetch, timeoutMs = 800 } = {}) {
  if (typeof fetchImpl !== "function") return { ok: false, error: "no-fetch" };
  const endpoint = new URL(normalizeDivinaUrl(url));
  endpoint.pathname = endpoint.pathname.replace(/\/v1\/systemone$/, "/healthz");
  endpoint.search = "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint.toString(), { signal: controller.signal });
    if (!response.ok) return { ok: false, status: response.status };
    const data = await response.json().catch(() => null);
    return { ok: true, status: response.status, model: data?.model || null, url: endpoint.toString() };
  } catch (error) {
    return { ok: false, error: error?.name === "AbortError" ? "timeout" : String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}
