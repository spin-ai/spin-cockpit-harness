import { useState } from "react";
import type { PluginChatCard, PluginChatCardAction } from "../types";
import { confirmDialog } from "./ConfirmHost";
import { RichText } from "./chat/transcript";
import { useT } from "../i18n";

type Act = (type: string, payload?: unknown) => Promise<any>;

/**
 * 插件落进 Chat 的标准卡片（role=plugin / kind=plugin-card）。
 * 通用渲染：不执行插件 HTML/JS，按钮只允许两种动作：
 *  - command：交给 PluginHost 执行插件自己的命令；
 *  - openView：打开右侧 PluginWorkbench 面板。
 */
export function PluginChatCardView({ card, pluginName, act, threadId, todoId, projectId }: {
  card: PluginChatCard;
  pluginName?: string;
  act: Act;
  threadId?: string | null;
  todoId?: string | null;
  projectId?: string | null;
}) {
  const t = useT();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const title = card.title || pluginName || t("plugins.chatCard.title", "插件卡片");

  const runAction = async (action: PluginChatCardAction) => {
    if (busy) return;
    if (action.confirm) {
      const ok = await confirmDialog({
        title: action.label,
        desc: action.confirm,
        ok: action.label,
      });
      if (!ok) return;
    }
    setError("");
    setBusy(action.id || action.label);
    try {
      if (action.command?.commandId) {
        await act("pluginRunCommand", {
          pluginId: action.command.pluginId || card.pluginId,
          commandId: action.command.commandId,
          args: {
            ...(action.command.args && typeof action.command.args === "object" ? action.command.args as Record<string, unknown> : {}),
            threadId: threadId || undefined,
            todoId: todoId || undefined,
            projectId: projectId || undefined,
            chatCommand: true,
          },
        });
      } else if (action.openView?.viewId) {
        window.dispatchEvent(new CustomEvent("harness:open-plugin-view", {
          detail: {
            id: action.openView.viewId,
            pluginId: action.openView.pluginId || card.pluginId,
            payload: action.openView.payload,
          },
        }));
      }
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      setBusy("");
    }
  };

  const statusLabel = card.status === "failed" ? t("plugins.chatCard.failed", "失败")
    : card.status === "done" ? t("plugins.chatCard.done", "完成")
      : card.status === "running" ? t("plugins.chatCard.running", "运行中")
        : card.status === "info" ? t("plugins.chatCard.info", "信息") : "";
  const pct = card.progress && card.progress.total > 0
    ? Math.max(0, Math.min(100, Math.round((card.progress.done / card.progress.total) * 100)))
    : 0;

  return (
    <div className={`ds-assistant plugin-card is-${card.status || "info"}`} data-plugin-id={card.pluginId || ""}>
      <div className="plugin-card-head">
        <span className="ds-tag">{pluginName || card.pluginId || t("plugins.chatCard.plugin", "插件")}</span>
        <b className="ellipsis" title={title}>{title}</b>
        {statusLabel && <span className={`plugin-card-status ${card.status || ""}`}>{statusLabel}</span>}
      </div>
      {card.summary && <div className="plugin-card-summary">{card.summary}</div>}
      {card.progress && card.progress.total > 0 && (
        <div className="plugin-card-progress" role="progressbar" aria-valuenow={card.progress.done} aria-valuemin={0} aria-valuemax={card.progress.total}>
          <span className="plugin-card-bar"><i style={{ width: `${pct}%` }} /></span>
          <span className="mono">{card.progress.done}/{card.progress.total}{card.progress.text ? ` · ${card.progress.text}` : ""}</span>
        </div>
      )}
      {card.body && (
        <div className="plugin-card-body">
          <RichText text={card.body} />
        </div>
      )}
      {card.actions && card.actions.length > 0 && (
        <div className="plugin-card-actions">
          {card.actions.map((action, i) => (
            <button
              key={action.id || `${action.label}-${i}`}
              className={`btn tiny${action.kind === "primary" ? " primary" : action.kind === "danger" ? " danger" : ""}`}
              disabled={Boolean(busy)}
              onClick={() => void runAction(action)}
            >
              {busy === (action.id || action.label) ? t("plugins.chatCard.running", "运行中") : action.label}
            </button>
          ))}
        </div>
      )}
      {error && <div className="plugin-card-error" role="alert">{error}</div>}
    </div>
  );
}
