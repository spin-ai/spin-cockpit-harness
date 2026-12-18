import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { XIcon } from "./Icons";
import { CopyIcon } from "./Icons";
import type { State } from "../types";
import { useT } from "../i18n";

type Act = (type: string, payload?: unknown) => Promise<any>;

/**
 * 飞书助手：从侧栏「设置」旁直接打开的一条龙弹窗。
 *
 * 不再把入口埋在 设置 → 即时通信 → 飞书 → 扫码 四层下面：
 *  - 没配过：打开即生成二维码 → 手机扫码粘贴 App ID / App Secret → 自动验证、写设置、启长连接、建助手；
 *  - 已配好且有助手：显示当前助手，可一键打开控制台 / 去设置 / 重新扫码；
 *  - 也支持直接把 App ID + Secret 粘到弹窗里。
 * 关闭时立刻取消一次性配对服务（不把扫码监听留在后台）。
 */
export function FeishuAssistantDialog({ open, act, notify, state, onClose, onOpenBot, onOpenSettings }: {
  open: boolean;
  act: Act;
  notify: (msg: string) => void;
  state: State | null;
  onClose: () => void;
  onOpenBot: (botId: string) => void;
  onOpenSettings: () => void;
}) {
  const t = useT();
  const [pair, setPair] = useState<{ qr: string; url: string; urls?: { url: string; qr: string; tunnel?: boolean }[]; expiresAt: number; warning?: string; tunnel?: boolean } | null>(null);
  const [urlIndex, setUrlIndex] = useState(0);
  const [mode, setMode] = useState<"tunnel" | "lan">("tunnel");
  const startingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const lastClipRef = useRef("");
  const awaitingSecretRef = useRef(false);
  const applyingClipRef = useRef(false);

  const feishuBot = useMemo(() => {
    const list = Array.isArray(state?.bots) ? state.bots : [];
    return list.find((b) => (b.channels || []).includes("feishu") && b.policy?.feishu?.enabled)
      || list.find((b) => (b.channels || []).includes("feishu"))
      || null;
  }, [state?.bots]);
  const configured = Boolean(state?.settings?.imFeishuAppId);

  const startPair = useCallback(async (prefer: "tunnel" | "lan" = "tunnel") => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setMode(prefer);
    setError("");
    setStatus(null);
    try {
      const waitMs = prefer === "tunnel" ? 22000 : 6000;
      const res = (await Promise.race([
        act("imPairStart", { tunnel: prefer === "tunnel" }),
        new Promise((_, reject) => { window.setTimeout(() => reject(new Error("生成二维码超时，请点「刷新二维码」重试")), waitMs); }),
      ])) as { ok?: boolean; qr?: string; url?: string; urls?: { url: string; qr: string; tunnel?: boolean }[]; expiresAt?: number; error?: string; warning?: string; tunnel?: boolean } | null;
      if (!res?.ok || !res.qr) throw new Error(res?.error || "没有拿到二维码");
      setUrlIndex(0);
      const urls = Array.isArray(res.urls) ? res.urls : undefined;
      setPair({ qr: res.qr, url: res.url || "", urls, expiresAt: res.expiresAt || 0, warning: res.warning, tunnel: Boolean(res.tunnel) });
      if (!res.tunnel && prefer === "tunnel") setMode("lan");
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [act]);

  const close = useCallback(() => {
    setPair(null);
    void act("imPairCancel", {}).catch(() => {});
    onClose();
  }, [act, onClose]);

  // 打开/关闭时的清理；不自动起二维码（用剪贴板或点「扫码填写」即可）
  useEffect(() => {
    if (!open) {
      setPair(null);
      void act("imPairCancel", {}).catch(() => {});
      setError("");
      setStatus(null);
      return;
    }
    setError("");
    setStatus(null);
  }, [open, act]);

  const hidePair = () => {
    setPair(null);
    void act("imPairCancel", {}).catch(() => {});
  };

  useEffect(() => {
    if (!open) return;
    const off = window.harness.onImPaired((p) => {
      setPair(null);
      setBusy(false);
      const name = p?.botName || feishuBot?.name || "飞书助手";
      notify(`飞书助手「${name}」已${p?.created === false ? "更新" : "创建"}并启用飞书通道${p?.warning ? `；${p.warning}` : ""}`);
      if (p?.botId) onOpenBot(p.botId);
      else close();
    });
    return off;
  }, [open, notify, onOpenBot, close, feishuBot?.name]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); close(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  // 一条龙：弹窗打开期间自动认剪贴板里的飞书凭据（只复制，不用粘贴），识别到就直接建助手
  useEffect(() => {
    if (!open || (configured && feishuBot)) return;
    let stopped = false;
    const tick = async () => {
      if (stopped || applyingClipRef.current) return;
      let raw = "";
      try { raw = String((await window.harness.clipboardRead()) || "").trim(); } catch { return; }
      if (!raw || raw === lastClipRef.current) return;
      const looksAppId = /^cli_[A-Za-z0-9]+$/.test(raw);
      const looksCombined = /cli_[A-Za-z0-9]+/.test(raw) && raw.length >= 16;
      const looksWebhook = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\//.test(raw);
      const looksSecret = awaitingSecretRef.current && /^[A-Za-z0-9_-]{16,}$/.test(raw);
      if (!looksAppId && !looksCombined && !looksWebhook && !looksSecret) return;
      lastClipRef.current = raw;
      applyingClipRef.current = true;
      setBusy(true);
      setError("");
      setStatus(null);
      try {
        const res = (await act("imFeishuSetupFromClipboard", {})) as { ok?: boolean; mode?: string; appId?: string; error?: string; botId?: string; botName?: string; created?: boolean; warning?: string } | null;
        if (res?.ok) {
          if (res.mode === "appId") {
            awaitingSecretRef.current = true;
            setStatus({ ok: true, text: t("feishu.dialog.appIdSeen", "已识别 App ID：{appId}。接下来在飞书后台复制 App Secret（只复制就行）").replace("{appId}", res.appId || "") });
          } else if (res.mode === "webhook") {
            setStatus({ ok: true, text: t("feishu.dialog.webhookSeen", "已识别自定义机器人 webhook（只发群通知，不建助手）") });
          } else {
            awaitingSecretRef.current = false;
            const name = res.botName || "飞书助手";
            notify(`飞书助手「${name}」已${res.created === false ? "更新" : "创建"}并启用飞书通道${res.warning ? `；${res.warning}` : ""}`);
            if (res.botId) onOpenBot(res.botId);
          }
        } else if (looksCombined || looksWebhook || looksSecret) {
          setError(res?.error || "配置失败");
        }
      } catch (err) {
        if (looksCombined || looksWebhook || looksSecret) setError(String((err as Error)?.message || err));
      } finally {
        applyingClipRef.current = false;
        setBusy(false);
      }
    };
    const timer = window.setInterval(() => void tick(), 900);
    void tick();
    return () => { stopped = true; window.clearInterval(timer); };
  }, [open, configured, feishuBot, act, notify, onOpenBot, t]);

  const pasteSetup = async () => {
    const raw = text.trim();
    if (!raw) return;
    setBusy(true);
    setError("");
    setStatus(null);
    try {
      const res = (await act("imFeishuSetup", { text: raw })) as { ok?: boolean; mode?: string; error?: string; note?: string; botName?: string; created?: boolean; botId?: string; warning?: string } | null;
      if (!res?.ok) {
        setBusy(false);
        setError(res?.error || "配置失败");
        return;
      }
      setText("");
      if (res.mode === "webhook") {
        setStatus({ ok: true, text: res.note || "已保存自定义机器人 webhook（只发群通知，不建助手）" });
        setBusy(false);
        return;
      }
      const name = res.botName || "飞书助手";
      notify(`飞书助手「${name}」已${res.created === false ? "更新" : "创建"}并启用飞书通道${res.warning ? `；${res.warning}` : ""}`);
      setBusy(false);
      if (res.botId) onOpenBot(res.botId);
    } catch (err) {
      setBusy(false);
      setError(String((err as Error)?.message || err));
    }
  };

  if (!open) return null;

  return (
    <div className="modal-mask" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="feishu-assistant-title">
        <div className="row between gap8">
          <h3 id="feishu-assistant-title">{t("feishu.dialog.title", "飞书助手")}</h3>
          <button className="btn tiny" title={t("action.close", "关闭")} aria-label={t("action.close", "关闭")} onClick={close}><XIcon size={14} /></button>
        </div>

        {configured && feishuBot && !pair ? (
          <>
            <p className="tiny muted">
              {t("feishu.dialog.ready", "助手「{name}」已启用飞书通道。").replace("{name}", feishuBot.name)}
            </p>
            <div className="row gap8" style={{ flexWrap: "wrap" }}>
              <button className="btn primary" onClick={() => onOpenBot(feishuBot.id)}>{t("feishu.dialog.openBot", "打开助手")}</button>
              <button className="btn" onClick={onOpenSettings}>{t("feishu.dialog.settings", "飞书设置")}</button>
              <button className="btn" onClick={() => void startPair("tunnel")}>{t("feishu.dialog.rescan", "重新扫码")}</button>
            </div>
            {status && <div className={`im-quick-status ${status.ok ? "ok" : "fail"}`}>{status.text}</div>}
            {error && <div className="im-quick-status fail">{error}</div>}
          </>
        ) : (
          <>
            <p className="tiny muted">
              {t("feishu.dialog.hint", "复制飞书后台的 App ID / App Secret 会自动识别；也可以扫码或粘贴。")}
            </p>
            <div className="row gap8" style={{ flexWrap: "wrap" }}>
              <button className="btn primary tiny" onClick={() => void window.harness.openExternal("https://open.feishu.cn/app")}>
                {t("feishu.dialog.openConsole", "打开飞书后台")}
              </button>
              <button
                className="btn tiny"
                disabled={starting}
                onClick={() => { if (pair) hidePair(); else void startPair(mode); }}
              >
                {pair ? t("feishu.dialog.hideQr", "收起二维码") : t("feishu.dialog.showQr", "扫码填写")}
              </button>
              {pair && (
                <button className="btn tiny" disabled={starting} onClick={() => void startPair(mode)}>
                  {t("feishu.dialog.refreshQr", "刷新二维码")}
                </button>
              )}
            </div>
            {status && <div className={`im-quick-status ${status.ok ? "ok" : "fail"}`}>{status.text}</div>}
            {error && !pair && <div className="im-quick-status fail">{error}</div>}
            {starting && !pair && (
              <div className="im-quick-status">{mode === "tunnel" ? t("feishu.dialog.startingTunnel", "正在建立公网隧道并生成二维码…") : t("feishu.dialog.starting", "正在生成二维码…")}</div>
            )}
            {pair && (
              <>
                <div className="im-pair">
                  <img src={(pair.urls || [])[urlIndex]?.qr || pair.qr} alt={t("feishu.dialog.qrAlt", "飞书配置二维码")} width={200} height={200} />
                  <div className="im-pair-text">
                    <b>{t("feishu.dialog.scanTitle", "手机扫码填凭据")}</b>
                    <button className="btn tiny" onClick={() => void window.harness.clipboardWrite((pair.urls || [])[urlIndex]?.url || pair.url)}>
                      <CopyIcon size={12} /> {t("feishu.dialog.copyLink", "复制链接")}
                    </button>
                    {(pair.urls || []).length > 1 && (
                      <button className="btn tiny" onClick={() => setUrlIndex((i) => (i + 1) % (pair.urls || []).length)}>
                        {t("feishu.dialog.switchHost", "换个地址")} ({urlIndex + 1}/{(pair.urls || []).length})
                      </button>
                    )}
                    <span className="faint tiny">{t("feishu.dialog.linkHint", "10 分钟内有效，成功后失效")}</span>
                  </div>
                </div>
                <div className="row gap8" style={{ flexWrap: "wrap" }}>
                  <button className={`btn tiny ${pair.tunnel ? "primary" : ""}`} disabled={starting} onClick={() => void startPair("tunnel")}>
                    {t("feishu.dialog.modeTunnel", "公网")}
                  </button>
                  <button className={`btn tiny ${!pair.tunnel ? "primary" : ""}`} disabled={starting} onClick={() => void startPair("lan")}>
                    {t("feishu.dialog.modeLan", "局域网")}
                  </button>
                  <span className="tiny faint">{t("feishu.dialog.modeHint", "公网任意网络可用；局域网仅同一 Wi-Fi。")}</span>
                </div>
                {pair.warning && <div className="im-quick-status fail">{pair.warning}</div>}
                {error && <div className="im-quick-status fail">{error}</div>}
              </>
            )}
            <div className="row gap8" style={{ alignItems: "flex-start" }}>
              <textarea
                rows={2}
                style={{ flex: 1 }}
                value={text}
                spellCheck={false}
                placeholder="或粘贴 App ID + App Secret"
                onChange={(event) => setText(event.target.value)}
              />
              <button className="btn primary tiny" disabled={busy || !text.trim()} onClick={() => void pasteSetup()}>
                {busy ? "…" : t("feishu.dialog.pasteSubmit", "创建助手")}
              </button>
            </div>
            <p className="tiny faint">
              {t("feishu.dialog.background", "飞书后台需要：权限 im:message / im:message:send_as_bot，事件订阅选长连接。")}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
