import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { PluginChatCard, PluginChatCardAction, PluginChatCardFile } from "../types";
import { confirmDialog } from "./ConfirmHost";
import { RichText } from "./chat/transcript";
import { useT } from "../i18n";
import { IMAGE_FILE_EXT, openFileRef } from "./chat/fileLinks";
import { CheckIcon, ChevronDownIcon, FileTextIcon } from "./Icons";
import { PluginIcon } from "./PluginIcon";

const YmfigChatChart = lazy(() => import("./YmfigChatChart").then((m) => ({ default: m.YmfigChatChart })));
const ChatImagePreview = lazy(() => import("./ChatImagePreview").then((m) => ({ default: m.ChatImagePreview })));
const StdfChatPreview = lazy(() => import("./StdfChatPreview").then((m) => ({ default: m.StdfChatPreview })));

type Act = (type: string, payload?: unknown) => Promise<any>;

/**
 * 插件落进 Chat 的标准卡片（role=plugin / kind=plugin-card）。
 * 通用渲染：不执行插件 HTML/JS，按钮只允许两种动作：
 *  - command：交给 PluginHost 执行插件自己的命令；
 *  - openView：打开右侧 PluginWorkbench 面板。
 */
export function PluginChatCardView({ card, pluginName, pluginSlug = "", pluginIcon = "", installed = true, act, threadId, todoId, projectId, root }: {
  card: PluginChatCard;
  pluginName?: string;
  pluginSlug?: string;
  pluginIcon?: string;
  installed?: boolean;
  act: Act;
  threadId?: string | null;
  todoId?: string | null;
  projectId?: string | null;
  root?: string;
}) {
  const t = useT();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [doneLabel, setDoneLabel] = useState("");
  const doneTimer = useRef<number | null>(null);
  const [bodyOpen, setBodyOpen] = useState(false);
  useEffect(() => () => { if (doneTimer.current) window.clearTimeout(doneTimer.current); }, []);
  const title = card.title || pluginName || t("plugins.chatCard.title", "插件卡片");
  const longBody = Boolean(card.body && (card.body.length > 520 || card.body.split("\n").length > 10));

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
    setDoneLabel("");
    const baseArgs = {
      threadId: threadId || undefined,
      todoId: todoId || undefined,
      projectId: projectId || undefined,
      chatCommand: true,
    };
    const runPluginCommand = async (pluginId: string | undefined, commandId: string, args: Record<string, unknown> = {}, route?: string) => {
      await act("pluginRunCommand", {
        ...(route ? { route } : {}),
        pluginId: pluginId || card.pluginId,
        commandId,
        args: { ...args, ...baseArgs },
      });
    };
    try {
      if (action.command?.commandId) {
        await runPluginCommand(
          action.command.pluginId,
          action.command.commandId,
          action.command.args && typeof action.command.args === "object" ? action.command.args as Record<string, unknown> : {},
          action.command.route,
        );
      } else if (action.openView?.viewId) {
        window.dispatchEvent(new CustomEvent("harness:open-plugin-view", {
          detail: {
            id: action.openView.viewId,
            pluginId: action.openView.pluginId || card.pluginId,
            route: action.openView.route,
            payload: action.openView.payload,
          },
        }));
      } else if (action.openSettings) {
        window.dispatchEvent(new CustomEvent("harness:open-settings", {
          detail: {
            section: action.openSettings.section || "plugins",
            pluginId: action.openSettings.pluginId || card.pluginId,
            focus: action.openSettings.key,
          },
        }));
      } else if (action.pickFile) {
        const pick = action.pickFile;
        const input = document.createElement("input");
        input.type = "file";
        if (pick.accept) input.accept = pick.accept;
        input.onchange = async () => {
          const file = input.files?.[0];
          if (!file) return;
          setBusy(action.id || action.label);
          setError("");
          try {
            const extra = pick.args && typeof pick.args === "object" ? pick.args as Record<string, unknown> : {};
            if (pick.commandId) {
              const commandId = pick.commandId;
              if (pick.field === "image") {
                const dataUrl = await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result || ""));
                  reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
                  reader.readAsDataURL(file);
                });
                await runPluginCommand(pick.pluginId, commandId, { ...extra, image: dataUrl, name: file.name }, pick.route);
              } else if (pick.field === "text") {
                const text = await file.text();
                await runPluginCommand(pick.pluginId, commandId, { ...extra, text, name: file.name }, pick.route);
              } else {
                const filePath = window.harness.getPathForFile?.(file) || "";
                if (!filePath) throw new Error("无法获取本地文件路径，请把文件路径粘贴到输入框");
                await runPluginCommand(pick.pluginId, commandId, { ...extra, path: filePath, name: file.name }, pick.route);
              }
            } else if (pick.viewId) {
              const filePath = window.harness.getPathForFile?.(file) || "";
              if (!filePath) throw new Error("无法获取本地文件路径");
              const res = await window.harness.action("pluginOpenFile", {
                pluginId: pick.pluginId || card.pluginId,
                route: pick.route,
                viewId: pick.viewId,
                path: filePath,
                noCard: true,
              }) as { ok?: boolean; result?: { ok?: boolean } };
              if (res?.ok === false || res?.result?.ok === false) throw new Error("打开文件失败");
            }
            setDoneLabel(action.label);
            if (doneTimer.current) window.clearTimeout(doneTimer.current);
            doneTimer.current = window.setTimeout(() => setDoneLabel(""), 1800);
          } catch (err) {
            setError(String((err as Error)?.message || err));
          } finally {
            setBusy("");
          }
        };
        input.click();
        return;
      } else if (action.paste) {
        setBusy(action.id || action.label);
        const paste = action.paste;
        const extra = paste.args && typeof paste.args === "object" ? paste.args as Record<string, unknown> : {};
        const pasteCommandId = paste.commandId || "";
        if (!pasteCommandId) throw new Error("插件卡片粘贴动作缺少命令");
        if (paste.kind === "image") {
          const res = await window.harness.clipboardReadImage();
          if (!res?.ok || !res.dataUrl) throw new Error(res?.error || "剪贴板里没有图片，先截图或复制一张图");
          await runPluginCommand(paste.pluginId, pasteCommandId, { ...extra, image: res.dataUrl }, paste.route);
        } else {
          const text = (await window.harness.clipboardRead()).trim();
          if (!text) throw new Error("剪贴板是空的");
          if (paste.kind === "path") await runPluginCommand(paste.pluginId, pasteCommandId, { ...extra, path: text }, paste.route);
          else await runPluginCommand(paste.pluginId, pasteCommandId, { ...extra, text }, paste.route);
        }
      }
      setDoneLabel(action.label);
      if (doneTimer.current) window.clearTimeout(doneTimer.current);
      doneTimer.current = window.setTimeout(() => setDoneLabel(""), 1800);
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
  const files = card.files || [];
  const extOf = (f: PluginChatCardFile) => (String(f.path || "").match(/\.([A-Za-z0-9]{1,12})$/)?.[1] || "").toLowerCase();
  const pct = card.progress && card.progress.total > 0
    ? Math.max(0, Math.min(100, Math.round((card.progress.done / card.progress.total) * 100)))
    : 0;

  return (
    <div className={`ds-assistant plugin-card is-${card.status || "info"}`} data-plugin-id={card.pluginId || ""}>
      <div className="plugin-card-head">
        <span className="plugin-card-badge">
          <PluginIcon id={card.pluginId || ""} slug={pluginSlug} icon={pluginIcon} installed={installed} size={13} />
          <span>{pluginName || card.pluginId || t("plugins.chatCard.plugin", "插件")}</span>
        </span>
        <b className="ellipsis" title={title}>{title}</b>
        {longBody && (
          <button
            className="icon-btn plugin-card-fold"
            aria-expanded={bodyOpen}
            aria-label={bodyOpen ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            title={bodyOpen ? t("chat.act.collapse", "收起") : t("chat.act.expandAll", "展开全部")}
            onClick={() => setBodyOpen((v) => !v)}
          ><ChevronDownIcon size={13} className={bodyOpen ? "rot-180" : ""} /></button>
        )}
        {statusLabel && <span className={`plugin-card-status ${card.status || ""}`}>{statusLabel}</span>}
      </div>
      {card.summary && <div className="plugin-card-summary">{card.summary}</div>}
      {card.progress && card.progress.total > 0 && (
        <div className="plugin-card-progress" role="progressbar" aria-valuenow={card.progress.done} aria-valuemin={0} aria-valuemax={card.progress.total}>
          <span className="plugin-card-bar"><i style={{ width: `${pct}%` }} /></span>
          <span className="mono">{card.progress.done}/{card.progress.total}{card.progress.text ? ` · ${card.progress.text}` : ""}</span>
        </div>
      )}
      {card.preview?.kind === "stdf" ? (
        <Suspense fallback={<div className="ds-ip-empty">正在加载 STDF 预览…</div>}>
          <StdfChatPreview preview={card.preview as never} />
        </Suspense>
      ) : null}
      {card.body && (
        <div className={`plugin-card-body${longBody && !bodyOpen ? " is-clamped" : ""}`}>
          <RichText text={card.body} fileRoot={root} threadId={threadId || undefined} />
        </div>
      )}
      {files.length > 0 && (
        <div className="plugin-card-files">
          {files.map((f) => {
            const ext = extOf(f);
            if (ext === "ymfig") return (
              <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图表预览…</div>}>
                <YmfigChatChart path={f.path} root={root} />
              </Suspense>
            );
            if (IMAGE_FILE_EXT.has(ext)) return (
              <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图片…</div>}>
                <ChatImagePreview path={f.path} root={root} />
              </Suspense>
            );
            return (
              <button
                key={f.path}
                className="ds-file-chip plugin-card-file"
                type="button"
                title={f.path}
                onClick={() => void openFileRef({ path: f.path, name: f.name || f.title || f.path.split("/").pop() || f.path, ext }, { root, threadId: threadId || undefined })}
              >
                <FileTextIcon size={14} />
                <span className="ds-file-chip-name">{f.title || f.name || f.path.split("/").pop() || f.path}</span>
              </button>
            );
          })}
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
          {doneLabel && <span className="plugin-card-ok"><CheckIcon size={12} />{t("plugins.chatCard.finishedAction", "已完成")} · {doneLabel}</span>}
        </div>
      )}
      {error && <div className="plugin-card-error" role="alert">{error}</div>}
    </div>
  );
}
