/**
 * 谁能找它：从三档字符串扩成 `{ mode, members[] }`（P1-4，借 ORCA 的 bot-access-reach）。
 *
 * 兼容旧数据：`"owner" | "group" | "anyone"` 当 `mode`，members 为空。
 *  - owner：只在 1:1 回应主人，群聊 / 别的机器人都不能找它；
 *  - group / anyone：群里可被 @；若 members 非空，只接受名单里的机器人找它（主人不受限）。
 *
 * 纯函数，不 import electron；单测见 tests/bot/access.test.mjs。
 */

export const WHO_MODES = ["owner", "group", "anyone"];
export const MEMBERS_MAX = 200;

export function normalizeWhoCanAsk(raw) {
  if (typeof raw === "string") {
    return { mode: WHO_MODES.includes(raw) ? raw : "group", members: [] };
  }
  const obj = raw && typeof raw === "object" ? raw : {};
  const mode = WHO_MODES.includes(obj.mode) ? obj.mode : "group";
  const members = [...new Set((Array.isArray(obj.members) ? obj.members : [])
    .map((x) => String(x || "").trim())
    .filter(Boolean))]
    .slice(0, MEMBERS_MAX);
  return { mode, members };
}

/** 这个 bot 能不能进群聊（owner 档不进群） */
export function canEnterGroup(bot) {
  return normalizeWhoCanAsk(bot?.policy?.whoCanAsk).mode !== "owner";
}

/**
 * 另一个机器人 / 人能不能找 target：返回 `{ ok, code?, error?, who }`。
 * 拒绝码稳定，UI / 测试按 code 判断。
 */
export function canBotReach(target, from = {}) {
  const who = normalizeWhoCanAsk(target?.policy?.whoCanAsk);
  if (!target) return { ok: false, code: "bot_not_found", error: "找不到这个机器人", who };
  if (from?.id && String(from.id) === String(target.id)) {
    return { ok: false, code: "bot_self", error: "不能找自己", who };
  }
  if (target.status === "paused") {
    return { ok: false, code: "bot_paused", error: `${target.name || "这个机器人"} 已暂停：先恢复它再发`, who };
  }
  if (from?.human) return { ok: true, who };
  if (who.mode === "owner") {
    return { ok: false, code: "bot_owner_only", error: `${target.name || "它"} 只回应主人：别的机器人不能找它`, who };
  }
  if (who.members.length) {
    const fromId = String(from?.id || "");
    const fromName = String(from?.name || "");
    if (!who.members.some((m) => m === fromId || (fromName && m === fromName))) {
      return {
        ok: false, code: "bot_not_member",
        error: `${target.name || "它"} 只接受指定成员找它（${who.members.join(" / ")}）`,
        who,
      };
    }
  }
  return { ok: true, who };
}

/** 给 UI / 提示用的一行话 */
export function whoCanAskSummary(raw) {
  const who = normalizeWhoCanAsk(raw);
  if (who.mode === "owner") return "只有主人（不参与群聊）";
  const base = who.mode === "anyone" ? "群里按回复模式" : "群里 @ 它";
  return who.members.length ? `${base} · 只接受 ${who.members.length} 个指定机器人` : base;
}
