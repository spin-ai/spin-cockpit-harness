import type { ComponentType } from "react";
import { BoardIcon, BotIcon, EyeIcon, FileTextIcon, TableIcon, WrenchIcon } from "./Icons";

/**
 * 插件图标：**优先用插件包里自带的图标**（manifest.icon 指向包内文件，走 plugin:// 取），
 * 其次认图标名（内置插件就是这么写的：note / layers / scan / table），最后才按 id / slug 猜。
 *
 * 为什么不在市场里写死：插件可以自带品牌图标，App 不该替它画一个扳手；只有拿不到包
 * （还没安装）或包里没声明时才回落，避免出现空白行。
 */
const NAMED: Record<string, ComponentType<{ size?: number }>> = {
  note: FileTextIcon,
  notes: FileTextIcon,
  wiki: FileTextIcon,
  layers: BoardIcon,
  board: BoardIcon,
  deck: BoardIcon,
  slide: BoardIcon,
  scan: EyeIcon,
  vision: EyeIcon,
  eye: EyeIcon,
  table: TableIcon,
  sheet: TableIcon,
  grid: TableIcon,
  bot: BotIcon,
  robot: BotIcon,
};

const ICON_FILE = /\.(svg|png|webp|jpe?g|gif)$/i;

function heuristic(id: string, slug: string): ComponentType<{ size?: number }> {
  if (/notes|wiki/.test(id) || slug.includes("wiki")) return FileTextIcon;
  if (/zhulong|vision/.test(id) || slug.includes("vision")) return EyeIcon;
  if (/gridcraft|sheet|grid/.test(id) || slug.includes("gridcraft")) return TableIcon;
  if (/pptx|deckcraft/.test(id) || slug.includes("pptx") || slug.includes("deckcraft")) return BoardIcon;
  return WrenchIcon;
}

export function PluginIcon({ id, slug = "", icon = "", installed = false, size = 16 }: {
  id: string;
  slug?: string;
  /** manifest.icon / catalog.icon：包内文件路径或图标名 */
  icon?: string;
  /** 只有已安装（启用）的插件才能从 plugin:// 取包内资源 */
  installed?: boolean;
  size?: number;
}) {
  const declared = String(icon || "").trim();
  if (declared && ICON_FILE.test(declared) && installed) {
    return (
      <img
        className="plugin-icon-img"
        src={`plugin://${encodeURIComponent(id)}/${declared.replace(/^\.?\//, "")}`}
        width={size}
        height={size}
        alt=""
        loading="lazy"
      />
    );
  }
  const Named = declared ? NAMED[declared.toLowerCase()] : null;
  const Icon = Named || heuristic(id, slug);
  return <Icon size={size} />;
}
