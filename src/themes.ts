import type { ThemeMode } from "./types";

/** 主题元数据：Settings 选择器、命令面板和 App 解析共用同一份。 */
export interface ThemeMeta {
  id: ThemeMode;
  label: string;
  desc: string;
  dark: boolean;
  /** [背景, 表面, 强调色] */
  swatches: [string, string, string];
}

export const THEMES: ThemeMeta[] = [
  { id: "system",   label: "跟随系统", desc: "随系统深浅色", dark: false, swatches: ["#f6f7f9", "#151517", "#5b7cf5"] },
  { id: "light",    label: "浅色",     desc: "冷灰 · 蓝",    dark: false, swatches: ["#f6f7f9", "#ffffff", "#5b7cf5"] },
  { id: "paper",    label: "纸感",     desc: "暖米 · 琥珀",  dark: false, swatches: ["#f8f5ee", "#fffdf8", "#b07a3c"] },
  { id: "ink",      label: "墨",       desc: "暖白 · 近黑强调", dark: false, swatches: ["#faf9f5", "#fffefb", "#1f2430"] },
  { id: "xuan",     label: "宣纸",     desc: "象牙 · 深褐",    dark: false, swatches: ["#f7f2e7", "#fffdf6", "#2a2118"] },
  { id: "stone",    label: "素白",     desc: "冷白 · 高对比",  dark: false, swatches: ["#f7f7f8", "#ffffff", "#111114"] },
  { id: "dawn",     label: "晨曦",     desc: "雾蓝 · 青",    dark: false, swatches: ["#f2f5f7", "#ffffff", "#0f7b8a"] },
  { id: "clay",     label: "赤陶",     desc: "陶土 · 赭红",  dark: false, swatches: ["#f8f3ee", "#fffdfa", "#b4552d"] },
  { id: "dark",     label: "深色",     desc: "中性 · 蓝",    dark: true,  swatches: ["#0b0b0d", "#141417", "#60a5fa"] },
  { id: "midnight", label: "午夜蓝",   desc: "深蓝 · 青",    dark: true,  swatches: ["#070b14", "#101827", "#5aa9ff"] },
  { id: "forest",   label: "森林",     desc: "墨绿 · 绿",    dark: true,  swatches: ["#0a0f0c", "#121a15", "#4fbf87"] },
  { id: "graphite", label: "石墨",     desc: "中性 · 灰",    dark: true,  swatches: ["#0b0b0c", "#151517", "#d4d4d8"] },
  { id: "inkdark",  label: "砚",       desc: "暖黑 · 米白强调", dark: true,  swatches: ["#141413", "#1b1a19", "#e8e3d7"] },
  { id: "pine",     label: "深松",     desc: "墨绿 · 沙强调",  dark: true,  swatches: ["#0d1211", "#141a18", "#d7e6dc"] },
  { id: "violet",   label: "紫夜",     desc: "靛蓝底 · 紫调", dark: true,  swatches: ["#12111b", "#1a1826", "#a78bfa"] },
];

export const DARK_THEME_IDS: ThemeMode[] = ["dark", "midnight", "forest", "graphite", "inkdark", "pine", "violet"];

export function isDarkTheme(id: ThemeMode): boolean {
  return DARK_THEME_IDS.includes(id);
}

/** system 解析成具体主题；显式主题原样返回。 */
export function resolveTheme(id: ThemeMode, systemDark: boolean): ThemeMode {
  if (id === "system") return systemDark ? "dark" : "light";
  return id;
}
