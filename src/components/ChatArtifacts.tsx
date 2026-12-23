/**
 * Chat 里的产物卡片：run / mission 产出的文件在对话里就地可见。
 * - 图片显示缩略图，点击预览
 * - .ymfig / CSV 打开图表分析；其他文件进预览标签
 * - 右侧按钮在文件夹中显示
 */
import { useEffect, useState } from "react";
import type { Artifact } from "../types";
import { openFileRef } from "./chat/fileLinks";
import { requestFilePreview } from "../terminal-events";
import { EyeIcon, FileCodeIcon, FileImageIcon, FileTextIcon, RevealIcon, SheetIcon } from "./Icons";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp"]);
const SHEET_EXT = new Set(["csv", "tsv", "xlsx", "xls"]);
const CODE_EXT = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "json", "yml", "yaml", "toml", "sh", "sql", "html", "htm", "css"]);

function extOf(file: string) {
  const name = String(file || "").split("/").filter(Boolean).pop() || "";
  const m = name.match(/\.([A-Za-z0-9]{1,12})$/);
  return m ? m[1].toLowerCase() : "";
}

function nameOf(file: string, fallback = "文件") {
  return String(file || "").split("/").filter(Boolean).pop() || fallback;
}

function relativeToRoot(file: string, root?: string) {
  const base = String(root || "").replace(/[\\/]+$/, "");
  if (base && file.startsWith(`${base}/`)) return file.slice(base.length + 1);
  return file;
}

function ArtifactCard({ artifact, root, threadId }: { artifact: Artifact; root?: string; threadId?: string }) {
  const ext = extOf(artifact.ref);
  const isImage = IMAGE_EXT.has(ext);
  const [thumb, setThumb] = useState("");
  useEffect(() => {
    if (!isImage) return;
    let alive = true;
    const load = async () => {
      try {
        const res = await window.harness.action("readArtifact", { id: artifact.id }) as { result?: { dataUrl?: string; error?: string } };
        const payload = res?.result;
        if (alive && payload?.dataUrl) setThumb(payload.dataUrl);
      } catch { /* 缩略图失败不影响打开 */ }
    };
    void load();
    return () => { alive = false; };
  }, [artifact.id, isImage]);

  const open = () => {
    if (!ext) {
      requestFilePreview({ rel: relativeToRoot(artifact.ref, root), name: artifact.title || nameOf(artifact.ref), root });
      return;
    }
    if (IMAGE_EXT.has(ext)) {
      requestFilePreview({ rel: relativeToRoot(artifact.ref, root), name: artifact.title || nameOf(artifact.ref), root });
      return;
    }
    void openFileRef({ path: relativeToRoot(artifact.ref, root), name: artifact.title || nameOf(artifact.ref), ext }, { root, threadId });
  };
  const reveal = () => {
    void window.harness.filesReveal(relativeToRoot(artifact.ref, root), root).catch(() => undefined);
  };
  const path = relativeToRoot(artifact.ref, root);
  return (
    <div className="ds-artifact-card" title={artifact.ref || artifact.title}>
      <button className="ds-artifact-main" type="button" onClick={open} title={`预览 ${artifact.title || path}`}>
        {thumb
          ? <img className="ds-artifact-thumb" src={thumb} alt="" />
          : (
            <span className="ds-artifact-icon" aria-hidden>
              {isImage ? <FileImageIcon size={15} /> : SHEET_EXT.has(ext) ? <SheetIcon size={15} /> : CODE_EXT.has(ext) ? <FileCodeIcon size={15} /> : <FileTextIcon size={15} />}
            </span>
          )}
        <span className="ds-artifact-text">
          <b className="ellipsis">{artifact.title || nameOf(artifact.ref)}</b>
          <span className="ellipsis mono">{path}</span>
        </span>
      </button>
      <button className="icon-btn" title="预览" aria-label={`预览 ${artifact.title || path}`} onClick={open}><EyeIcon size={13} /></button>
      <button className="icon-btn" title="在文件夹中显示" aria-label="在文件夹中显示" onClick={reveal}><RevealIcon size={13} /></button>
    </div>
  );
}

export function ChatArtifacts({ artifacts, root, threadId }: { artifacts: Artifact[]; root?: string; threadId?: string }) {
  if (!artifacts.length) return null;
  return (
    <div className="ds-artifact-cards" aria-label="产物">
      {artifacts.slice(0, 10).map((a) => (
        <ArtifactCard key={a.id} artifact={a} root={root} threadId={threadId} />
      ))}
      {artifacts.length > 10 && <span className="ds-artifact-more">+{artifacts.length - 10} 个产物</span>}
    </div>
  );
}

export default ChatArtifacts;
