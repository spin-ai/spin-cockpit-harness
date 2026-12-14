/**
 * 把图表的 SVG 渲成 2× 白底 PNG dataURL —— 概览卡片「带入对话」时作为截图上下文用。
 *
 * 直接序列化 SVG 会丢页面里的 CSS（chartkit 的 .ax / .chart-note 依赖 analytics 作用域规则），
 * 所以先把每个元素的**计算样式**（fill / stroke / font-size / font-family …）内联进克隆节点，
 * 再转图片；白底是为了在 Chat / 模型侧按浅色版看（和导出 PNG 的口径一致）。
 */
const INLINE_PROPS = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "font-size", "font-family", "font-weight", "text-anchor", "dominant-baseline",
  "letter-spacing", "font-variant-numeric",
] as const;

export function svgToPngDataUrl(svg: SVGSVGElement | null): Promise<string | null> {
  if (!svg) return Promise.resolve(null);
  try {
    const vb = svg.viewBox?.baseVal;
    const w = vb?.width || svg.clientWidth || 640;
    const h = vb?.height || svg.clientHeight || 320;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const live = Array.from(svg.querySelectorAll("*"));
    const copy = Array.from(clone.querySelectorAll("*"));
    for (let i = 0; i < live.length && i < copy.length; i++) {
      const cs = window.getComputedStyle(live[i]);
      const target = copy[i] as SVGElement;
      let css = target.getAttribute("style") || "";
      for (const prop of INLINE_PROPS) {
        const value = cs.getPropertyValue(prop);
        if (value && !css.includes(`${prop}:`)) css += `${css ? ";" : ""}${prop}:${value}`;
      }
      if (css) target.setAttribute("style", css);
    }
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("width", "100%");
    bg.setAttribute("height", "100%");
    bg.setAttribute("fill", "#FFFFFF");
    clone.insertBefore(bg, clone.firstChild);
    const xml = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const dpr = 2;
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
          const ctx = canvas.getContext("2d");
          if (!ctx) { resolve(null); return; }
          ctx.scale(dpr, dpr);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/png"));
        } catch {
          resolve(null);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  } catch {
    return Promise.resolve(null);
  }
}
