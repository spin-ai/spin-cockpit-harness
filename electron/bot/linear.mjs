/**
 * Linear 事件（v1）：用 Linear GraphQL 只读拉「指派给我 / 我参与」的 issue，变成 bot 候选事件。
 *
 * 和 GitHub 的差别：`gh` 有本机登录态，Linear 没有——key 走设置里的
 * 「环境变量与密钥」(`settings.dshEnv` 的 `LINEAR_API_KEY=...`)，没有就静默跳过，不假装有事件。
 *
 * 与 github.mjs 保持同一套行形状（id / key / title / url / at / seen），
 * 这样 collectCandidates 与去重逻辑不用分叉。
 */

import { safeLink } from "../redact.mjs";

export const LINEAR_EVENT_TTL = 12 * 60 * 60 * 1000;

/** 默认查询：指派给我、且未完成的。50 条足够一轮开口，翻页交给 refresh。 */
export const LINEAR_QUERY = `query Assigned {
  viewer {
    assignedIssues(first: 50, filter: { state: { type: { neq: "completed" } } }) {
      nodes {
        id identifier title url
        state { name type }
        team { key name }
        priorityLabel
        updatedAt
      }
    }
  }
}`;

/** GraphQL 响应 → issue 数组；坏 JSON / 有 errors 一律当空，不让一轮 tick 崩 */
export function parseLinearJson(text) {
  try {
    const value = JSON.parse(String(text || "{}"));
    if (!value || value.errors) return [];
    const nodes = value?.data?.viewer?.assignedIssues?.nodes;
    return Array.isArray(nodes) ? nodes : [];
  } catch {
    return [];
  }
}

const ID_RE = /[^a-zA-Z0-9_-]/g;

/** issue 数组 → 去重行。key 用 Linear 自己的 identifier（ABC-12），稳定可读。 */
export function eventRowsFromLinear({ botId, issues = [], now = Date.now() } = {}) {
  const out = [];
  for (const issue of issues) {
    const identifier = String(issue?.identifier || "").trim();
    if (!identifier) continue;
    const state = String(issue?.state?.name || "").slice(0, 24);
    const title = String(issue?.title || "").slice(0, 120);
    out.push({
      id: `ln-${String(botId).replace(ID_RE, "")}-${identifier.replace(ID_RE, "-")}`,
      botId,
      source: "linear",
      key: `linear:${identifier}`,
      title: `Linear ${identifier}${state ? `（${state}）` : ""}：${title}`,
      url: safeLink(issue?.url),
      at: now,
      seen: false,
    });
  }
  return out;
}

/** 还在 TTL 内吗（与 github 同口径） */
export function isFreshLinearEvent(event, now = Date.now(), ttl = LINEAR_EVENT_TTL) {
  return Boolean(event) && now - (Number(event.at) || 0) <= ttl;
}
