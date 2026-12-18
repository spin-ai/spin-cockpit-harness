/**
 * 飞书 Bot 通道：把飞书里的消息路由到哪个 bot（纯函数，可离线单测）。
 *
 * 口径（ARCH-bot / ARCH-im-gateway）：
 *  - 本地 Chat 和 IM 是同一个身份、同一套记忆：入站消息走 bots().reply()，不是另开一套；
 *  - 群里只回被 @ 到的 bot，且这个 bot 必须显式绑定到该群 chatId（不自动绑群）；
 *  - 单聊可以绑定 chatId/openId；没绑且只有一个启用飞书的 bot 时自动绑这个会话；
 *  - 陌生人 / 没启用 / 没 @ 到 / 群里没绑定 = 空 targets，由网关决定忽略并留痕。
 *
 * 用 group.mjs 的 @ 解析：代码块 / 引用 / 路径里的 @ 不会误唤醒。
 */
import { parseGroupMentions } from "./group.mjs";

const clean = (value) => String(value ?? "").trim();
const escapeReg = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function feishuConfigOf(bot) {
  const raw = bot?.policy?.feishu && typeof bot.policy.feishu === "object" ? bot.policy.feishu : {};
  return {
    enabled: Boolean(raw.enabled) && (bot?.channels || ["local"]).includes("feishu"),
    chatId: clean(raw.chatId),
  };
}

/** 绑定成功后写回 policy 的形状（只增字段，不动其它规则） */
export function withFeishuBinding(bot, chatId) {
  const raw = bot?.policy?.feishu && typeof bot.policy.feishu === "object" ? bot.policy.feishu : {};
  return {
    policy: { ...(bot?.policy || {}), feishu: { ...raw, enabled: true, chatId: clean(chatId) } },
    channels: Array.from(new Set([...(bot?.channels || ["local"]), "feishu"])),
  };
}

/** 去掉发给目标 bot 的 @名字（保留正文；只剩 @ 就返回原文） */
export function stripBotMention(text = "", bot = null) {
  const names = [String(bot?.name || "").trim(), String(bot?.name || "").split("·")[0].trim()].filter(Boolean);
  if (!names.length) return clean(text);
  let out = String(text || "");
  for (const name of names) {
    out = out.replace(new RegExp(`@${escapeReg(name)}(?=$|[\\s,:;!?)]|\\.(?:\\s|$))`, "gu"), " ");
  }
  const trimmed = out.replace(/\s+/g, " ").trim();
  return trimmed || clean(text);
}

/**
 * 路由一条飞书消息到 bot（最多一个目标；多个 @ 只取第一个启用的，避免一条消息在飞书里刷多份）
 * @returns {{ targets: { botId: string, chatId: string, bind: boolean }[], reason: string }}
 */
export function routeFeishuMessage({ text = "", chatId = "", openId = "", chatType = "p2p", bots = [] } = {}) {
  const candidates = (bots || []).filter((b) => b && b.status !== "paused" && feishuConfigOf(b).enabled);
  if (!candidates.length) return { targets: [], reason: "no-feishu-bot" };
  const actualChat = clean(chatId) || clean(openId);
  const sender = clean(openId);
  const ids = [actualChat, sender].filter(Boolean);
  const boundTo = (bot) => {
    const cid = feishuConfigOf(bot).chatId;
    return Boolean(cid && ids.includes(cid));
  };
  const parsed = parseGroupMentions(text, candidates);
  const mentioned = candidates.filter((b) => parsed.ids.includes(b.id));
  const isGroup = String(chatType || "p2p") !== "p2p";

  if (isGroup) {
    const picked = parsed.everyones ? candidates : mentioned;
    for (const bot of picked) {
      const cfg = feishuConfigOf(bot);
      if (!cfg.chatId || !ids.includes(cfg.chatId)) continue;
      return { targets: [{ botId: bot.id, chatId: replyToFor(cfg.chatId, actualChat, sender), bind: false }], reason: "mentioned" };
    }
    return { targets: [], reason: picked.length ? "group-not-bound" : "not-mentioned" };
  }

  // 单聊：优先 @ 到的人（若存在），其次显式绑定到这个会话的 bot
  if (mentioned.length) {
    const bot = mentioned[0];
    if (boundTo(bot)) {
      return { targets: [{ botId: bot.id, chatId: replyToFor(feishuConfigOf(bot).chatId, actualChat, sender), bind: false }], reason: "mentioned" };
    }
    return { targets: [{ botId: bot.id, chatId: replyToFor(actualChat || sender, actualChat, sender), bind: actualChat || sender }], reason: "mentioned-bind" };
  }
  const bound = candidates.filter(boundTo);
  if (bound.length) {
    const bot = bound[0];
    return { targets: [{ botId: bot.id, chatId: replyToFor(feishuConfigOf(bot).chatId, actualChat, sender), bind: false }], reason: "bound" };
  }
  const unbound = candidates.filter((b) => !feishuConfigOf(b).chatId);
  if (unbound.length === 1) {
    return { targets: [{ botId: unbound[0].id, chatId: replyToFor(actualChat || sender, actualChat, sender), bind: actualChat || sender }], reason: "auto-bind" };
  }
  return { targets: [], reason: unbound.length ? "ambiguous" : "no-binding" };
}

/** 出站目标：oc_ 群/会话用 chat_id，其余（ou_）用 open_id */
function replyToFor(bound, actualChat, sender) {
  const b = clean(bound);
  if (b.startsWith("oc_")) return b;
  if (b.startsWith("ou_")) return b;
  if (clean(actualChat).startsWith("oc_")) return clean(actualChat);
  return clean(sender) || clean(actualChat) || b;
}
