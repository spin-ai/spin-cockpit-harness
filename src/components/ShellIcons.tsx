import {
  Bot as BotGlyph, Terminal as TerminalGlyph, FolderClosed as FolderGlyph, LayoutGrid as SceneGlyph,
  AudioLines as MemoryGlyph, Library as KnowledgeGlyph, UserRound as UserGlyph, Blocks as PluginsGlyph,
  Sparkles as AssistantGlyph, CircleHelp as GuideGlyph, Settings as SettingsGlyph,
  type LucideIcon,
} from "lucide-react";

/**
 * 导航图标（外壳级）。
 *
 * 为什么单独放一套：ORCA 与 ZCode 都用 lucide（third-part 里两边 package.json 都是 lucide-react），
 * 要把「图标形状」也做成风格差，只能真的换路径集，改尺寸/描边是不够的。
 * 这里只覆盖**左侧导航**这几颗；页面内容里的图标仍走自绘 `Icons.tsx`（避免全站换脸）。
 *
 * 尺寸与描边由外壳决定：ORCA 16 / 1.75，ZCode 17 / 1.9，Rail 沿用自绘图标。
 */
const GLYPHS: Record<string, LucideIcon> = {
  workspace: BotGlyph,
  terminal: TerminalGlyph,
  projects: FolderGlyph,
  scene: SceneGlyph,
  memory: MemoryGlyph,
  notes: KnowledgeGlyph,
  persona: UserGlyph,
  plugins: PluginsGlyph,
  assistant: AssistantGlyph,
  guide: GuideGlyph,
  settings: SettingsGlyph,
};

export function shellGlyph(name: string): LucideIcon | null {
  return GLYPHS[name] || null;
}
