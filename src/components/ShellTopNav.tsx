import { useT } from "../i18n";
import type { View } from "./Rail";
import { shellGlyph } from "./ShellIcons";

/**
 * ZCode 外壳的顶部导航（横向）。
 *
 * 为什么要它：ZCode 的 app shell **没有左侧图标 rail**——导航在顶部/侧栏里。
 * 所以切到 ZCode 时把 rail 收掉、把同一组入口搬到顶部一条 40px 的横向导航，
 * 而不是留一根和参考产品不一样的竖栏。其余外壳（Rail / ORCA）仍用竖 rail。
 */
export function ShellTopNav({ view, onChange, notesEnabled = false, badges = {}, assistantOpen = false, onToggleAssistant, onOpenFeishu }: {
  view: View;
  onChange: (v: View) => void;
  notesEnabled?: boolean;
  badges?: Partial<Record<View, number>>;
  assistantOpen?: boolean;
  onToggleAssistant?: () => void;
  onOpenFeishu?: () => void;
}) {
  const t = useT();
  const items: { id: View; label: string }[] = [
    { id: "workspace", label: t("nav.workspace") },
    { id: "terminal", label: t("nav.terminal") },
    { id: "projects", label: t("nav.projects") },
    { id: "scene", label: t("nav.scene") },
    { id: "memory", label: t("nav.memory") },
    ...(notesEnabled ? [{ id: "notes" as View, label: t("nav.knowledge") }] : []),
    { id: "persona" as View, label: t("nav.people") },
    { id: "plugins" as View, label: t("nav.plugins") },
  ];
  return (
    <nav className="shell-topnav" aria-label="主导航">
      {onToggleAssistant && (
        <button
          className={`shell-topnav-btn ${assistantOpen ? "on" : ""}`}
          aria-pressed={assistantOpen}
          onClick={onToggleAssistant}
          title="小龙"
        >
          <span>{t("nav.assistant")}</span>
        </button>
      )}
      {items.map((it) => {
        const Glyph = shellGlyph(it.id);
        return (
        <button
          key={it.id}
          className={`shell-topnav-btn ${view === it.id ? "on" : ""}`}
          aria-current={view === it.id ? "page" : undefined}
          onClick={() => onChange(it.id)}
        >
          {Glyph ? <Glyph size={17} strokeWidth={1.9} aria-hidden /> : null}
          <span>{it.label}</span>
          {badges[it.id] ? <em>{badges[it.id]! > 99 ? "99+" : badges[it.id]}</em> : null}
        </button>
        );
      })}
      <span className="shell-topnav-gap" />
      <button className={`shell-topnav-btn ${view === "guide" ? "on" : ""}`} onClick={() => onChange("guide")}><span>{t("nav.guide")}</span></button>
      {onOpenFeishu && (
        <button className="shell-topnav-btn" onClick={onOpenFeishu} title={t("nav.feishu")}><span>{t("nav.feishu")}</span></button>
      )}
      <button className={`shell-topnav-btn ${view === "settings" ? "on" : ""}`} onClick={() => onChange("settings")}><span>{t("nav.settings")}</span></button>
    </nav>
  );
}
