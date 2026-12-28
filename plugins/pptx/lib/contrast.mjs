/**
 * WCAG 对比度检查：主题色板在生成前先过一遍，避免小字 / 强调色看不清。
 */
export function hexToRgb(hex) {
  let value = String(hex || "").replace("#", "").trim();
  if (value.length === 3) value = value.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 主题里真正承载文字的组合；低于 4.5 记为 error（大标题/图形可放宽到 3，但小字与按钮必须过 4.5）。 */
export function checkThemeContrast(theme = {}, minRatio = 4.5) {
  const pairs = [
    ["fg", theme.fg, "bg", theme.bg, "正文 / 背景"],
    ["muted", theme.muted, "bg", theme.bg, "辅助文字 / 背景"],
    ["muted", theme.muted, "panel", theme.panel, "辅助文字 / 面板"],
    ["onAccent", theme.onAccent, "accent", theme.accent, "强调色上的文字"],
    ["accent", theme.accent, "bg", theme.bg, "强调色文字 / 背景"],
  ];
  const results = pairs.map(([fgKey, fg, bgKey, bg, label]) => {
    const ratio = Number(contrastRatio(fg, bg).toFixed(2));
    return { label, fgKey, bgKey, fg, bg, ratio, ok: ratio >= minRatio };
  });
  return { ok: results.every((item) => item.ok), minRatio, results };
}
