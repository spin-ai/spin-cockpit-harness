/**
 * 对话里的图片内嵌预览：支持 .png/.jpg/.webp/.gif/.svg，点击图片放大灯箱。
 * 读图走主进程 files:image（不把本地路径直接暴露成 file://）。
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { requestFilePreview } from "../terminal-events";
import { EyeIcon, FileImageIcon, XIcon } from "./Icons";

type ImageData = { loading: boolean; dataUrl?: string; error?: string; width?: number; height?: number; size?: number };

export function ChatImagePreview({ path: file, root }: { path: string; root?: string }) {
  const [data, setData] = useState<ImageData>({ loading: true });
  const [zoom, setZoom] = useState(false);
  const name = file.split("/").filter(Boolean).pop() || file;

  useEffect(() => {
    let alive = true;
    setData({ loading: true });
    void window.harness.filesImage(file, root).then((res) => {
      if (!alive) return;
      if (res?.error || !res?.dataUrl) { setData({ loading: false, error: res?.error || "读取图片失败" }); return; }
      const img = new Image();
      img.onload = () => {
        if (!alive) return;
        setData({ loading: false, dataUrl: res.dataUrl, width: img.naturalWidth, height: img.naturalHeight, size: res.size });
      };
      img.onerror = () => { if (alive) setData({ loading: false, dataUrl: res.dataUrl, size: res.size }); };
      img.src = res.dataUrl;
    }).catch((err) => {
      if (alive) setData({ loading: false, error: String((err as Error)?.message || err) });
    });
    return () => { alive = false; };
  }, [file, root]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setZoom(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  const openTab = () => requestFilePreview({ rel: file, name, root });

  return (
    <div className="ds-inline-preview media-chat-preview" aria-label={`图片预览 ${file}`}>
      <div className="ds-ip-head">
        <span className="ds-ip-tag">图片</span>
        <span className="media-chat-icon" aria-hidden><FileImageIcon size={13} /></span>
        <b className="ds-ip-title ellipsis" title={file}>{name}</b>
        {data.width && data.height ? <span className="ds-ip-meta">{data.width} × {data.height}</span> : data.size ? <span className="ds-ip-meta">{Math.max(1, Math.round(data.size / 1024))} KB</span> : null}
        <span className="ds-ip-spacer" />
        <button className="icon-btn" title="在预览标签里打开" aria-label="在预览标签里打开" onClick={openTab}><EyeIcon size={13} /></button>
      </div>
      {data.error ? (
        <div className="ds-ip-empty">{data.error}</div>
      ) : data.loading || !data.dataUrl ? (
        <div className="ds-ip-empty">正在加载图片…</div>
      ) : (
        <div className="media-chat-frame">
          <img className="media-chat-img" src={data.dataUrl} alt={name} title="点击放大" onClick={() => setZoom(true)} />
        </div>
      )}
      {zoom && data.dataUrl && createPortal(
        <div className="chat-image-lightbox" role="dialog" aria-label={`${name} 大图`} onClick={() => setZoom(false)}>
          <button className="chat-image-lightbox-x icon-btn" title="关闭" aria-label="关闭" onClick={(e) => { e.stopPropagation(); setZoom(false); }}>
            <XIcon size={16} />
          </button>
          <img className="chat-image-lightbox-img" src={data.dataUrl} alt={name} onClick={(e) => e.stopPropagation()} />
        </div>,
        document.body,
      )}
    </div>
  );
}

export default ChatImagePreview;
