/**
 * 消息正文里的内嵌媒体：.ymfig 图表 + 自动识别的图片（Chat / BOT 共用）。
 * 同一 .ymfig 和同名 .png 同时出现时只渲染图表，避免重复两张一样的图。
 */
import { Suspense, lazy, useMemo } from "react";
import { imageRefsIn, ymfigRefsIn } from "./fileLinks";

const YmfigChatChart = lazy(() => import("../YmfigChatChart").then((m) => ({ default: m.YmfigChatChart })));
const ChatImagePreview = lazy(() => import("../ChatImagePreview").then((m) => ({ default: m.ChatImagePreview })));

export function MessageMedia({ text, root }: { text: string; root?: string; threadId?: string }) {
  const { ymfigs, images } = useMemo(() => {
    const y = ymfigRefsIn(text || "");
    const stems = new Set(y.map((f) => f.name.replace(/\.ymfig$/i, "")));
    const imgs = imageRefsIn(text || "").filter((f) => !stems.has(f.name.replace(/\.[a-z0-9]+$/i, "")));
    return { ymfigs: y, images: imgs };
  }, [text]);
  if (!ymfigs.length && !images.length) return null;
  return (
    <>
      {ymfigs.map((f) => (
        <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图表预览…</div>}>
          <YmfigChatChart path={f.path} root={root} />
        </Suspense>
      ))}
      {images.map((f) => (
        <Suspense key={f.path} fallback={<div className="ds-ip-empty">正在加载图片…</div>}>
          <ChatImagePreview path={f.path} root={root} />
        </Suspense>
      ))}
    </>
  );
}

export default MessageMedia;
