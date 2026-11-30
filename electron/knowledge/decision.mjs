/**
 * 决策 provider 适配器：把 Rust `host` 回调的 `decision.evaluate` 接到 Node 的模型。
 *
 * 生产路径：Rust 只发候选 id / 截断正文；这里调 Ark listwise（或任意 OpenAI 兼容
 * chat），返回每个候选的 `p ∈ [0,1]`。密钥、出网开关、成本计数都留在 Node，
 * 不把 sidecar 变成第二个出网客户端。
 *
 * 远程 provider 仍必须先在本地校准集上过 ECE/Brier 闸门（`sagd configure` 的
 * `no-calibration`）；本文件只负责“有产物之后怎么调模型”。
 */

import { MODELS } from "./ark.mjs";

const SYSTEM = `你是检索证据必要性判断器。只根据给定的问题和候选片段，判断候选片段是否包含回答问题所需的证据。
规则：
1. 不生成答案，不解释，不补全片段之外的知识；
2. 每个候选返回一个 0..1 的概率 p（p 越高越可能是必要证据）；
3. 只输出 JSON：{"decisions":[{"candidate_id":12,"p":0.73}]}；
4. candidate_id 必须来自输入，不能编造。`;

function clip(text, max) {
  const value = String(text || "");
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/** 从模型输出里取出 JSON；允许前后有 markdown 代码块或解释。 */
export function parseDecisionReply(text, candidates = []) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("决策模型没有返回 JSON");
  let json;
  try {
    json = JSON.parse(raw.slice(start, end + 1));
  } catch (error) {
    throw new Error(`决策 JSON 解析失败：${error.message}`);
  }
  const list = Array.isArray(json) ? json : json.decisions || json.results || json.items || [];
  const valid = new Set(candidates.map((candidate) => Number(candidate.candidate_id)));
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const id = Number(item?.candidate_id ?? item?.id);
    if (!Number.isFinite(id) || !valid.has(id)) continue;
    const p = Number(item?.p ?? item?.probability ?? (item?.label === "necessary" ? 0.9 : 0));
    if (!Number.isFinite(p)) continue;
    const probability = Math.max(0.001, Math.min(0.999, p));
    out.push({
      candidate_id: id,
      p: probability,
      label: probability >= 0.5,
      raw: p,
      provider: winnerProvider(item),
    });
  }
  if (!out.length) throw new Error("决策模型没有返回任何合法候选");
  return out;
}

function winnerProvider(item) {
  return String(item?.provider || "host");
}

/**
 * @param {{
 *   chat: (messages: any[], options: object) => Promise<{text: string}>,
 *   key: string | (() => string | null),
 *   model?: string,
 *   batchSize?: number,
 *   maxCandidates?: number,
 *   logger?: Console,
 * }} options
 */
export function createHostDecisionHandler({
  chat,
  key,
  model = MODELS.fast,
  batchSize = 8,
  maxCandidates = 24,
  logger = console,
} = {}) {
  if (typeof chat !== "function") throw new Error("createHostDecisionHandler 需要 chat 函数");
  return async function handleDecision(method, params = {}) {
    if (String(method) !== "decision.evaluate") throw new Error(`未注册的决策回调：${method}`);
    const apiKey = typeof key === "function" ? key() : key;
    if (!apiKey) throw Object.assign(new Error("缺少 Ark API key，无法启用远程决策"), { code: "no-key" });
    const candidates = (Array.isArray(params.candidates) ? params.candidates : [])
      .slice(0, maxCandidates)
      .map((candidate) => ({
        candidate_id: Number(candidate.candidate_id),
        heading: clip(candidate.heading, 160),
        text: clip(candidate.text, 500),
      }))
      .filter((candidate) => Number.isFinite(candidate.candidate_id));
    if (!candidates.length) return [];
    const evidence = (Array.isArray(params.evidence) ? params.evidence : [])
      .slice(-3)
      .map((item) => `- ${clip(item, 300)}`)
      .join("\n");
    const decisions = [];
    for (let offset = 0; offset < candidates.length; offset += batchSize) {
      const batch = candidates.slice(offset, offset + batchSize);
      const prompt = [
        `问题：${clip(params.query, 800)}`,
        evidence ? `已接受证据：\n${evidence}` : "已接受证据：（无）",
        `候选片段：\n${batch.map((candidate) => `[${candidate.candidate_id}] ${candidate.heading ? `(${candidate.heading}) ` : ""}${candidate.text}`).join("\n")}`,
        "只返回 JSON。",
      ].join("\n\n");
      const response = await chat(
        [
          { role: "system", content: SYSTEM },
          { role: "user", content: prompt },
        ],
        { key: apiKey, model, temperature: 0, maxTokens: 600, json: true }
      );
      try {
        decisions.push(...parseDecisionReply(response?.text, batch));
      } catch (error) {
        logger?.warn?.(`[knowledge] 决策 batch 解析失败：${error.message}`);
        throw error;
      }
    }
    return decisions;
  };
}
