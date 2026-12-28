import { useState } from "react";
import type { PluginCatalogEntry, PluginRecord, PluginView, State } from "../types";
import { EmptyState } from "./EmptyState";
import { PageHeader } from "./PageHeader";
import { Tabs } from "./Tabs";
import { useT } from "../i18n";
import { DownloadIcon, SearchIcon } from "./Icons";
import { PluginIcon } from "./PluginIcon";
import { RowMenu } from "./RowMenu";
import { isOpenablePluginView } from "./pluginViews";
import { PluginDetail } from "./PluginDetail";

/** first-party 视图 → 渲染层已注册组件；workbench.panel/page 走 plugin:// iframe。 */
const VIEW_TARGETS: Record<string, "notes" | "zhulong"> = { notes: "notes", zhulong: "zhulong" };

const openableViews = (views: PluginView[], pluginId: string) =>
  views.filter((view) => view.pluginId === pluginId && (VIEW_TARGETS[view.id] || isOpenablePluginView(view)));

const sizeLabel = (bytes?: number) => {
  if (!bytes) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(0)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;
};

type Tone = "wiki" | "vision" | "pptx" | "deck" | "default";
const toneOf = (id: string, slug: string): Tone => {
  if (/notes|wiki/.test(id) || slug.includes("wiki")) return "wiki";
  if (/zhulong|vision/.test(id) || slug.includes("vision")) return "vision";
  if (/pptx/.test(id) || slug.includes("pptx")) return "pptx";
  if (/deckcraft/.test(id) || slug.includes("deckcraft")) return "deck";
  return "default";
};

/**
 * 插件市场：内置 + 社区。
 *
 * 布局按「应用插件」列表：两列、图标 + 名称/描述 + 打开/安装 + 启用开关；
 * 内置和社区用 tab + 行内 tag 同时区分。安装走目录（URL / 本地包），卸载与权限在设置。
 */
export function PluginMarket({ state, onOpenView, onOpenPanel, onInstallCommunity, onInstallFile, onTogglePlugin, onUninstallPlugin, onOpenSettings }: {
  state: State;
  onOpenView: (view: "notes" | "zhulong") => void;
  onOpenPanel: (view: PluginView) => void;
  onInstallCommunity: (entry: PluginCatalogEntry) => Promise<unknown>;
  onInstallFile: () => Promise<unknown>;
  onTogglePlugin: (id: string, enabled: boolean) => Promise<unknown>;
  onUninstallPlugin?: (id: string) => Promise<unknown>;
  onOpenSettings: (pluginId?: string) => void;
}) {
  const t = useT();
  const plugins = state.plugins || [];
  const views = state.pluginViews || [];
  const catalog = state.pluginCatalog || [];
  const builtin = plugins.filter((plugin) => plugin.builtin);
  const communityInstalled = plugins.filter((plugin) => !plugin.builtin);
  const [tab, setTab] = useState<"all" | "builtin" | "community">("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<{ kind: "plugin" | "catalog"; id: string } | null>(null);
  const openDetail = (kind: "plugin" | "catalog", id: string) => setSelected({ kind, id });
  const openView = (view: PluginView) => (VIEW_TARGETS[view.id] ? onOpenView(VIEW_TARGETS[view.id]) : onOpenPanel(view));

  const match = (id: string, slug: string, name: string, description: string) => {
    const q = query.trim().toLowerCase();
    return !q || `${id} ${slug} ${name} ${description}`.toLowerCase().includes(q);
  };

  const install = async (entry: PluginCatalogEntry) => {
    if (busy) return;
    setBusy(entry.id);
    setNotice("");
    try {
      await onInstallCommunity(entry);
      setNotice(`已安装 ${entry.slug || entry.name}；在行内启用后打开`);
    } catch (err) {
      setNotice(String((err as Error)?.message || err));
    } finally {
      setBusy("");
    }
  };

  const pluginRow = (plugin: PluginRecord) => {
    const openable = openableViews(views, plugin.id);
    const slug = plugin.manifest?.slug || plugin.id;
    const name = plugin.manifest?.name || plugin.id;
    const description = plugin.manifest?.description || plugin.id;
    if (!match(plugin.id, slug, name, description)) return null;
    const tone = toneOf(plugin.id, slug);
    const first = openable[0];
    return (
      <div className={`plugin-row tone-${tone}`} key={plugin.id}>
        <span className="plugin-icon"><PluginIcon id={plugin.id} slug={slug} icon={plugin.manifest?.icon} installed /></span>
        <div
          className="plugin-copy plugin-copy-click"
          role="button"
          tabIndex={0}
          title="查看插件详情"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("button,select,a,input")) return;
            openDetail("plugin", plugin.id);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetail("plugin", plugin.id); }
          }}
        >
          <div className="plugin-title">
            <b>{slug}</b>
            <span className="plugin-name">{name}</span>
            <span className="tag">{plugin.builtin ? t("plugins.builtin", "内置") : "社区"}</span>
          </div>
          <div className="plugin-desc" title={description}>{description}</div>
          <div className="plugin-meta">
            <span className="mono">{plugin.version}</span>
            <span>·</span>
            <span>{plugin.id}</span>
            <span>·</span>
            <span>{plugin.enabled ? t("plugins.enabled") : t("plugins.disabled")}</span>
          </div>
        </div>
        <div className="plugin-actions">
          {first ? (
            <button
              className="btn tiny"
              disabled={!plugin.enabled}
              onClick={() => VIEW_TARGETS[first.id] ? onOpenView(VIEW_TARGETS[first.id]) : onOpenPanel(first)}
              title={plugin.enabled ? (first.location === "workbench.page" ? "整页打开" : "在工作台右侧打开") : "先启用"}
            >
              {t("plugins.open", "打开")}
            </button>
          ) : <span className="plugin-no-view" title="没有独立界面；在任务 / 命令里调用">后台插件</span>}
          {plugin.enabled && openable.length > 1 && (
            <RowMenu title="其他打开方式" triggerClassName="btn tiny">
              {openable.slice(1).map((view) => (
                <button key={view.id} onClick={() => VIEW_TARGETS[view.id] ? onOpenView(VIEW_TARGETS[view.id]) : onOpenPanel(view)}>
                  打开 {view.title}
                </button>
              ))}
            </RowMenu>
          )}
          <button
            className={`plugin-switch ${plugin.enabled ? "on" : ""}`}
            role="switch"
            aria-checked={plugin.enabled}
            aria-label={`${plugin.enabled ? "禁用" : "启用"} ${slug}`}
            title={plugin.enabled ? "禁用" : "启用"}
            onClick={() => void onTogglePlugin(plugin.id, !plugin.enabled)}
          ><i /></button>
        </div>
      </div>
    );
  };

  const communityRow = (entry: PluginCatalogEntry) => {
    const installed = plugins.find((plugin) => plugin.id === entry.id);
    if (installed) return pluginRow(installed);
    const slug = entry.slug || entry.id;
    const description = entry.description || entry.id;
    if (!match(entry.id, slug, entry.name, description)) return null;
    const tone = toneOf(entry.id, slug);
    const fileSource = entry.source === "file" || !entry.url;
    return (
      <div className={`plugin-row tone-${tone}`} key={entry.id}>
        <span className="plugin-icon"><PluginIcon id={entry.id} slug={slug} icon={entry.icon} installed={false} /></span>
        <div
          className="plugin-copy plugin-copy-click"
          role="button"
          tabIndex={0}
          title="查看插件详情"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("button,select,a,input")) return;
            openDetail("catalog", entry.id);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetail("catalog", entry.id); }
          }}
        >
          <div className="plugin-title">
            <b>{slug}</b>
            <span className="plugin-name">{entry.name}</span>
            <span className="tag">社区</span>
          </div>
          <div className="plugin-desc" title={description}>{description}</div>
          <div className="plugin-meta">
            <span className="mono">{entry.version}</span>
            {entry.publisher && <><span>·</span><span>{entry.publisher}</span></>}
            {entry.size ? <><span>·</span><span className="mono">{sizeLabel(entry.size)}</span></> : null}
            {entry.platforms?.length ? <><span>·</span><span className="mono">{entry.platforms.join(" / ")}</span></> : null}
          </div>
        </div>
        <div className="plugin-actions">
          <button className="btn tiny" disabled={Boolean(busy)} onClick={() => void install(entry)}>
            {busy === entry.id ? "安装中…" : fileSource ? "选择包…" : "安装"}
          </button>
        </div>
      </div>
    );
  };

  const showBuiltin = tab !== "community";
  const showCommunity = tab !== "builtin";
  const builtinRows = showBuiltin ? builtin.map(pluginRow).filter(Boolean) : [];
  const catalogRows = showCommunity ? catalog.map(communityRow).filter(Boolean) : [];
  const otherCommunity = showCommunity ? communityInstalled.filter((plugin) => !catalog.some((entry) => entry.id === plugin.id)).map(pluginRow).filter(Boolean) : [];
  const empty = builtinRows.length === 0 && catalogRows.length === 0 && otherCommunity.length === 0;

  if (selected) {
    const installed = plugins.find((p) => p.id === selected.id);
    const entry = catalog.find((e) => e.id === selected.id);
    if (!installed && !entry) {
      // 已卸载 / 目录更新后找不到：回到列表
      setSelected(null);
    } else {
      const target = installed || null;
      const detail = (
        <PluginDetail
          plugin={target || undefined}
          catalog={entry}
          commands={state.pluginCommands || []}
          views={(state.pluginViews || []).filter((v) => v.pluginId === selected.id)}
          busy={busy === selected.id}
          onBack={() => setSelected(null)}
          onOpen={openView}
          onInstall={entry ? async () => { await install(entry); } : undefined}
          onToggle={onTogglePlugin}
          onUninstall={onUninstallPlugin}
          onOpenSettings={(pluginId) => onOpenSettings(pluginId)}
        />
      );
      return (
        <div className="page plugins-page">
          {notice ? <div className="plugins-notice" role="status">{notice}</div> : null}
          {detail}
        </div>
      );
    }
  }

  return (
    <div className="page plugins-page">
      <PageHeader
        title={t("page.plugins")}
        subtitle={`${plugins.length} 个插件 · ${plugins.filter((plugin) => plugin.enabled).length} 个已启用`}
        actions={(
          <>
            <button className="btn tiny" onClick={() => void onInstallFile()}><DownloadIcon size={13} />安装</button>
            <button className="btn tiny primary" onClick={() => onOpenSettings()}>{t("plugins.manage", "插件管理")}</button>
          </>
        )}
        tabs={(
          <Tabs
            ariaLabel="插件范围"
            value={tab}
            onChange={(id) => setTab(id as typeof tab)}
            items={[
              { id: "all", label: "全部" },
              { id: "builtin", label: "内置" },
              { id: "community", label: "社区" },
            ]}
            trailing={(
              <label className="plugins-search">
                <SearchIcon size={13} />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索插件" aria-label="搜索插件" />
              </label>
            )}
          />
        )}
      />
      {notice && <div className="plugins-notice" role="status">{notice}</div>}
      {showBuiltin && builtinRows.length > 0 && (
        <section className="plugins-section">
          <div className="plugins-section-head">内置插件</div>
          <div className="plugins-grid">{builtinRows}</div>
        </section>
      )}
      {showCommunity && (catalogRows.length > 0 || otherCommunity.length > 0) && (
        <section className="plugins-section">
          <div className="plugins-section-head">社区插件</div>
          <div className="plugins-grid">{[...catalogRows, ...otherCommunity]}</div>
        </section>
      )}
      {empty && (
        <EmptyState
          compact
          title={query ? "没有匹配的插件" : "没有插件"}
          desc={query ? "换个关键词试试；插件名、slug、描述和 ID 都能搜。" : "内置插件随 App 提供；社区插件从设置 → 插件安装。"}
        />
      )}
    </div>
  );
}
