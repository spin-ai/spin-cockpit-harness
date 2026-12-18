/**
 * 飞书一条龙开局的纯函数：扫码 / 粘贴写完凭据后，自动准备一个「飞书助手」bot。
 *
 * 规则：
 *  - 已有启用飞书通道的 bot → 复用它（不重复建第二个），补上 feishu 通道与开关；
 *  - 没有 → 新建一个只读档助手（默认名「飞书助手」），默认职责写清楚，避免第一轮先问「你想让我干什么」；
 *  - 会话绑定先留空：单聊里第一个启用飞书的未绑定 bot 会自动绑当前会话（见 channel.mjs）。
 * 单测见 tests/bot/onboard.test.mjs。
 */

export const DEFAULT_FEISHU_BOT_NAME = "飞书助手";
export const DEFAULT_FEISHU_BOT_MISSION = "你在飞书上当用户的助手：先答清楚问题，把值得长期保留的事记进自己的记忆；需要改项目 / 起任务时先提议，由人确认。";

const clean = (value) => String(value ?? "").trim();

export function feishuAssistantPlan(bots = [], { botName = "" } = {}) {
  const list = Array.isArray(bots) ? bots : [];
  const withFeishuChannel = list.find((b) => b && (Array.isArray(b.channels) ? b.channels : []).includes("feishu"));
  const enabled = list.find((b) => b && b.policy?.feishu?.enabled);
  const existing = enabled || withFeishuChannel || null;
  const wantedName = clean(botName).slice(0, 40);
  if (existing) {
    const channels = Array.from(new Set([...(Array.isArray(existing.channels) ? existing.channels : ["local"]), "local", "feishu"]));
    const rawFeishu = existing.policy?.feishu && typeof existing.policy.feishu === "object" ? existing.policy.feishu : {};
    return {
      created: false,
      botName: existing.name || wantedName || DEFAULT_FEISHU_BOT_NAME,
      patch: {
        id: existing.id,
        name: existing.name || wantedName || DEFAULT_FEISHU_BOT_NAME,
        channels,
        policy: { ...(existing.policy || {}), feishu: { ...rawFeishu, enabled: true, chatId: clean(rawFeishu.chatId) } },
      },
    };
  }
  const name = wantedName || DEFAULT_FEISHU_BOT_NAME;
  return {
    created: true,
    botName: name,
    patch: {
      name,
      capability: "read",
      channels: ["local", "feishu"],
      policy: { feishu: { enabled: true, chatId: "" } },
      persona: { mission: DEFAULT_FEISHU_BOT_MISSION },
    },
  };
}
