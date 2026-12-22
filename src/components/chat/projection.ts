import type { Message } from "../../types";

/**
 * 对话可见性投影：provider / runtime 的内部流水不要混进正文。
 *
 * 对照 ZCode 的 conversation-message-projection-policy：真实用户输入、可见助手回复、
 * 审批留痕、失败/中断提示保留；run 生命周期、自动批准汇总、空占位这类只对账用的行隐藏。
 * 只影响聊天正文（正文/搜索/复制）；轨迹视图仍能看全量消息与工具。
 */
const HIDDEN_SYSTEM_PATTERNS: readonly RegExp[] = [
  /^run\s+\S+\s+started\b/,
  /^run\s+结束\s*·/,
  /^自动批准\s+\d+\s+次/,
  /^编辑后重发/,
  /^重新生成$/,
];

export function isVisibleTranscriptMessage(m: Message): boolean {
  const content = String(m.content || "").trim();
  if (m.role === "system" && (m.kind === "system" || !m.kind)) {
    if (HIDDEN_SYSTEM_PATTERNS.some((re) => re.test(content))) return false;
  }
  // 空占位（历史 pi 的 message_start 气泡、空 system 通知）不占正文空间；
  // 工具行即使还没输出正文，也靠 meta.title / 状态保留一行步骤。
  if (!content && m.kind !== "approval") {
    if (m.role === "tool" && (m.meta?.title || m.meta?.status || m.meta?.statusKind)) return true;
    return false;
  }
  return true;
}
