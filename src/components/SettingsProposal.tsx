/**
 * 配置助手的变更卡：提议 → diff 预览 → 应用（走 actions.setSettings）→ 撤销。
 *
 * 数据不在渲染层：提议随 agent 消息存在主进程（`messages.meta.proposal`），
 * 「应用 / 撤销」只带消息 id，patch 由主进程从这条消息里读 —— 界面改不了要写什么。
 * 密钥类永远不出现（连键值都拿不到）；放宽边界的变更主进程还会要 confirm:true。
 */
import { useState } from "react";
import { confirmDialog } from "./ConfirmHost";

type Act = (type: string, payload?: unknown) => Promise<any>;

export type SettingsProposal = {
  rows: { key: string; section: string; label: string; from: string; to: string; reason: string; danger: boolean }[];
  patch: Record<string, unknown>;
  blocked?: string[];
  notes?: string[];
  destructive?: boolean;
  answer?: string;
  applied?: boolean;
  undone?: boolean;
  appliedAt?: number;
  undoneAt?: number;
  keys?: string[];
};

type ApplyResult = { ok: boolean; code?: string; message?: string; keys?: string[]; undoId?: string | null };

export function SettingsProposalCard({ proposal, messageId, act, notify }: {
  proposal: SettingsProposal;
  messageId: string;
  act: Act;
  notify?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = Object.keys(proposal.patch || {});
  if (!proposal.rows?.length) return null;

  const apply = async () => {
    if (busy || !keys.length) return;
    setError(null);
    setBusy(true);
    try {
      let res = await act("assistantApply", { messageId }) as ApplyResult | null;
      if (res && res.ok === false && res.code === "confirm") {
        const ok = await confirmDialog({
          title: "应用这项变更？",
          desc: `${proposal.rows.map((row) => `${row.label}：${row.from} → ${row.to}`).join("；")}\n\n这会放宽安全边界（或清掉已授权的项）。应用后可以撤销。`,
          ok: "确认应用",
          danger: true,
        });
        if (!ok) return;
        res = await act("assistantApply", { messageId, confirm: true }) as ApplyResult | null;
      }
      if (!res?.ok) { setError(res?.message || "应用失败"); return; }
      notify?.("已应用 · 可在对话里撤销");
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await act("assistantUndo", { messageId }) as ApplyResult | null;
      if (!res?.ok) { setError(res?.message || "撤销失败"); return; }
      notify?.("已撤销");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="assistant-change">
      <div className="assistant-change-head">
        <span>变更预览</span>
        {proposal.destructive && <span className="assistant-warn">放宽边界 · 应用前会再确认</span>}
      </div>
      <div className="assistant-diff">
        {proposal.rows.map((row) => (
          <div className="assistant-diff-row" key={row.key}>
            <div className="assistant-diff-label">
              <span>{row.section} · {row.label}</span>
              <code>{row.key}</code>
            </div>
            <div className="assistant-diff-from">{row.from}</div>
            <div className="assistant-diff-to">{row.to}</div>
            {row.reason && <div className="assistant-note">{row.reason}</div>}
          </div>
        ))}
      </div>
      {Boolean(proposal.blocked?.length) && (
        <div className="assistant-notes">
          {proposal.blocked!.map((line) => <div className="assistant-note warn" key={line}>{line}</div>)}
        </div>
      )}
      {Boolean(proposal.notes?.length) && (
        <div className="assistant-notes">
          {proposal.notes!.map((line) => <div className="assistant-note" key={line}>{line}</div>)}
        </div>
      )}
      <div className="assistant-change-actions">
        {proposal.applied ? (
          <>
            <span className="assistant-ok">已应用</span>
            <button className="btn tiny" disabled={busy} onClick={() => void undo()}>撤销</button>
          </>
        ) : proposal.undone ? (
          <>
            <span className="assistant-note">已撤销</span>
            <button className="btn tiny" disabled={busy || !keys.length} onClick={() => void apply()}>重新应用</button>
          </>
        ) : (
          <button
            className="btn tiny primary"
            disabled={busy || !keys.length}
            onClick={() => void apply()}
            title={proposal.destructive ? "会先让你确认" : "写入设置，应用后可撤销"}
          >应用</button>
        )}
      </div>
      {error && <div className="assistant-note warn" role="alert">{error}</div>}
    </div>
  );
}
