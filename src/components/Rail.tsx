import { useT } from "../i18n";
import { shellGlyph } from "./ShellIcons";
import { keyHint } from "../shortcuts";
import { PanelCollapseIcon } from "./Icons";

/**
 * rail：只放「对象」和「库」，不放入口性的容器（原型 owner-workspaces.html）。
 *
 *   机器人 · 工作台 · 项目 │ 场景 │ 记忆 · 知识 · 人物 │ 插件市场
 *
 * 项目占 rail（项目花名册是一级页面，需求挂在项目内、不占 rail）；
 * 机器人列表仍是机器人页面的左栏，Git 在工作台的右栏「文件 / 会话 / Git」里。
 * 插件自己的视图（视觉解析…）不单独占 rail：它们是「插件市场」里的条目。
 */
export type View = "workspace" | "terminal" | "scene" | "projects" | "requirements" | "bots" | "git" | "settings" | "guide" | "notes" | "knowledge" | "memory" | "persona" | "zhulong" | "plugins" | "bot";

const icon = (name: string) => {
  const common = { width: 19, height: 19, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (name === "feishu") return <svg {...common}><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H10l-4 3v-3H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5Z" /><path d="M8 10h8M8 13h5" /></svg>;
  if (name === "assistant") return <svg {...common}><path d="M12 3.5l1.7 4.4 4.4 1.7-4.4 1.7L12 15.7l-1.7-4.4L5.9 9.6l4.4-1.7L12 3.5Z" /><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" /></svg>;
  if (name === "terminal") return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></svg>;
  if (name === "projects") return <svg {...common}><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h3.4l1.7 2h7.9A1.5 1.5 0 0 1 20 9.5v7A1.5 1.5 0 0 1 18.5 18h-13A1.5 1.5 0 0 1 4 16.5z" /></svg>;
  if (name === "scene") return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M9 9v11M15 9v11" /></svg>;
  if (name === "memory") return <svg {...common}><path d="M12 3v18M5 7v10M19 7v10M8.5 5v14M15.5 5v14" /></svg>;
  if (name === "note") return <svg {...common}><path d="M5 4h9l5 5v11H5z" /><path d="M14 4v5h5M8 13h8M8 17h5" /></svg>;
  if (name === "persona") return <svg {...common}><circle cx="12" cy="8" r="3.4" /><path d="M5 20a7 7 0 0 1 14 0" /></svg>;
  if (name === "scan") return <svg {...common}><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /><path d="M8 12h8M12 8v8" /></svg>;
  if (name === "plugins") return <svg {...common}><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 3v18M4 7.5l8 4.5 8-4.5" /></svg>;
  if (name === "guide") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.4 2.3c-.7.3-.9.9-.9 1.7M12 17h.01" /></svg>;
  return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>;
};

export function Rail({ view, onChange, notesEnabled = false, badges = {}, assistantOpen = false, onToggleAssistant, onOpenFeishu, onCollapseRail }: { view: View; onChange: (v: View) => void; notesEnabled?: boolean; badges?: Partial<Record<View, number>>; assistantOpen?: boolean; onToggleAssistant?: () => void; onOpenFeishu?: () => void; onCollapseRail?: () => void }) {
  /** 当前外壳：决定导航用哪套图标（ORCA / ZCode 用 lucide，其它用自绘） */
  const shell = (typeof document !== "undefined" ? document.documentElement.dataset.shell : "rail") || "rail";
  const GlyphIcon = (name: string, fallback: React.ReactNode) => {
    const Glyph = shell === "rail" ? null : shellGlyph(name);
    return Glyph ? <Glyph size={shell === "zcode" ? 17 : 16} strokeWidth={shell === "zcode" ? 1.9 : 1.75} aria-hidden /> : fallback;
  };

  const t = useT();
  const items: { id: View; label: string; title?: string }[] = [
    { id: "workspace", label: t("nav.workspace") },
    { id: "terminal", label: t("nav.terminal") },
    { id: "projects", label: t("nav.projects") },
  ];
  const mid: { id: View; label: string }[] = [{ id: "scene", label: t("nav.scene") }];
  const libs: { id: View; label: string }[] = [
    { id: "memory", label: t("nav.memory") },
    ...(notesEnabled ? [{ id: "notes" as View, label: t("nav.knowledge") }] : []),
    { id: "persona", label: t("nav.people") },
  ];
  // 插件视图不再各自占 rail：统一进「插件市场」（视觉解析是其中最上面的一张）
  const after: { id: View; label: string; title?: string }[] = [{ id: "plugins" as View, label: t("nav.plugins"), title: t("page.plugins") }];

  // 子页面（需求 / 知识库 / 视觉解析）没有独立 rail 项时，高亮其父入口，三套外壳一致
  const railActive = (id: View) =>
    view === id
    || (id === "projects" && view === "requirements")
    || (id === "notes" && view === "knowledge")
    || (id === "plugins" && view === "zhulong");
  const renderItem = (it: { id: View; label: string; title?: string }) => (
    <button key={it.id} className={`rail-btn ${railActive(it.id) ? "on" : ""}`} onClick={() => onChange(it.id)} title={badges[it.id] ? `${it.title || it.label} · ${badges[it.id]} 项` : (it.title || it.label)}>
      {GlyphIcon(it.id, icon(it.id === "workspace" ? "bot" : it.id === "notes" ? "note" : it.id === "zhulong" ? "scan" : it.id))}
      <span>{it.label}</span>
      {badges[it.id] ? <em className={`rail-badge ${it.id === "workspace" ? "run" : ""}`}>{badges[it.id]! > 99 ? "99+" : badges[it.id]}</em> : null}
    </button>
  );

  return (
    <nav className="rail" aria-label="主导航">
      <div className="rail-brand" title="Cockpit Harness" aria-label="Cockpit Harness">
        <img src="./icon.png" alt="" aria-hidden="true" />
      </div>
      {items.map(renderItem)}
      <div className="rail-sep" />
      {mid.map(renderItem)}
      <div className="rail-sep" />
      {libs.map(renderItem)}
      {after.length > 0 && <div className="rail-sep" />}
      {after.map(renderItem)}
      <div className="rail-bottom">
        {onToggleAssistant && (
          <button
            className={`rail-btn ${assistantOpen ? "on" : ""}`}
            onClick={onToggleAssistant}
            title={`小龙 · ${keyHint("app.assistant")}`}
            aria-label="小龙"
            aria-pressed={assistantOpen}
          >{GlyphIcon("assistant", icon("assistant"))}<span>{t("nav.assistant")}</span></button>
        )}
        <button className={`rail-btn ${view === "guide" ? "on" : ""}`} onClick={() => onChange("guide")}>{GlyphIcon("guide", icon("guide"))}<span>{t("nav.guide")}</span></button>
        {onOpenFeishu && (
          <button className="rail-btn" onClick={onOpenFeishu} title={t("nav.feishu")} aria-label={t("nav.feishu")}>
            {GlyphIcon("feishu", icon("feishu"))}<span>{t("nav.feishu")}</span>
          </button>
        )}
        <button className={`rail-btn ${view === "settings" ? "on" : ""}`} onClick={() => onChange("settings")}>{GlyphIcon("settings", icon("settings"))}<span>{t("nav.settings")}</span></button>
        {onCollapseRail && (
          <button className="icon-btn rail-collapse-btn" onClick={onCollapseRail} title="收起导航栏" aria-label="收起导航栏" aria-expanded={true}>
            <PanelCollapseIcon size={14} />
          </button>
        )}
      </div>
    </nav>
  );
}
