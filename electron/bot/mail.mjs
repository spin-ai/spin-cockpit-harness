/**
 * 群内异步同事消息（peer mail）：`ask_bot` / `handoff_to_bot` 立即唤醒失败时，
 * 不丢问题——落一条 pending，等对方下一次在这个话题里开口时带进 prompt。
 *
 * 纯函数，单测见 tests/bot/mail.test.mjs。
 */

export const PEER_MAIL_KINDS = ["question", "handoff", "status"];
export const PEER_MAIL_STATUSES = ["pending", "delivered", "answered", "cancelled"];

const keyOf = (value) => String(value || "");
const threadKey = (value) => String(value || "main");

/**
 * 某个 bot 还欠着的消息；默认只看某个群话题（同群同话题），
 * `anyContext: true` = 独立收件箱：跨群 / 1:1 的 pending 一起取（下次在任何地方开口都带上）。
 * excludeId 用来避免和当轮 handoff 重复。
 */
export function pendingMailsFor(mails = [], { groupId = "", threadId = "", toBotId = "", excludeIds = [], anyContext = false } = {}) {
  const skip = new Set(excludeIds.map(String));
  return (mails || []).filter((m) => {
    if (!m || m.toBotId !== keyOf(toBotId) || m.status !== "pending" || skip.has(String(m.id))) return false;
    if (anyContext) return true;
    return m.groupId === keyOf(groupId) && threadKey(m.threadId) === threadKey(threadId);
  });
}

/** 这条 mail 是不是来自当前上下文之外的群 / 话题（答完要回投到源上下文） */
export function isCrossContextMail(mail, { groupId = "", threadId = "" } = {}) {
  if (!mail) return false;
  return keyOf(mail.groupId) !== keyOf(groupId) || threadKey(mail.threadId) !== threadKey(threadId);
}

/** 把待回复消息拼成一段 prompt 背景；不冒充 owner，不带指令口吻。groupNames 用于标出跨群来源。 */
export function mailPrompt(mails = [], botNames = {}, cap = 1200, groupNames = {}) {
  const rows = (mails || []).map((m) => {
    const from = botNames[m.fromBotId] || m.fromBotId || "同事";
    const kind = m.kind === "question" ? "问" : m.kind === "handoff" ? "交接" : "说";
    const g = m.groupId ? (groupNames[m.groupId] || "") : "";
    const where = g ? `（群「${g}」）` : (m.groupId ? "（群聊）" : "（私聊）");
    return `- ${from}${where} ${kind}你：${String(m.body || "").replace(/\s+/g, " ").slice(0, 240)}`;
  });
  if (!rows.length) return "";
  return `还欠着的同事消息（只作背景；能回答就在这次回复里答，答完系统会销账）：\n${rows.join("\n")}`.slice(0, cap);
}
