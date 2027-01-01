import type { PluginCatalogEntry, PluginCommand, PluginRecord, PluginView } from "../types";
import { confirmDialog } from "./ConfirmHost";
import { PluginIcon } from "./PluginIcon";
import { ChevronLeftIcon } from "./Icons";
import { RowMenu } from "./RowMenu";
import { useT } from "../i18n";

const PERMISSION_TEXT: Record<string, string> = {
  "ui:view": "打开插件面板 / 页面",
  "ui:context": "把面板里选中的元素带入对话",
  "ui:panel": "打开或关闭工作台面板",
  "fs:project": "读写当前项目里的文件",
  "fs:vault": "读写本地 Markdown 目录",
  "process:spawn": "启动本机进程",
  "chat:read": "读取对话事件（消息发送 / 回合完成）",
  "chat:write": "向对话插入或更新卡片",
  "tasks:write": "创建或更新任务",
  "state:read": "读取应用状态",
  "knowledge:search": "检索本地知识库",
  "agent:tools": "向 Agent 贡献工具 / Skill",
};

const LOCATION_TEXT: Record<string, string> = {
  main: "主导航页面",
  "workbench.panel": "工作台右侧面板",
  "workbench.page": "工作台整页",
};

const PATH_LIST = (items: unknown): string[] => (Array.isArray(items) ? items : [])
  .map((x) => (typeof x === "string" ? x : (x && typeof x === "object" && "path" in x ? String((x as { path?: unknown }).path || "") : "")))
  .filter(Boolean);

function basename(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

function toneOf(id: string, slug: string): string {
  if (/notes|wiki/.test(id) || slug.includes("wiki")) return "wiki";
  if (/zhulong|vision/.test(id) || slug.includes("vision")) return "vision";
  if (/pptx/.test(id) || slug.includes("pptx")) return "pptx";
  if (/deckcraft/.test(id) || slug.includes("deckcraft")) return "deck";
  return "default";
}

export function PluginDetail({
  plugin,
  catalog,
  commands,
  views,
  busy,
  onBack,
  onOpen,
  onInstall,
  onToggle,
  onUninstall,
  onOpenSettings,
}: {
  plugin?: PluginRecord;
  catalog?: PluginCatalogEntry;
  commands: PluginCommand[];
  views: PluginView[];
  busy?: boolean;
  onBack: () => void;
  onOpen?: (view: PluginView) => void;
  onInstall?: () => Promise<unknown>;
  onToggle?: (id: string, enabled: boolean) => Promise<unknown>;
  onUninstall?: (id: string) => Promise<unknown>;
  onOpenSettings?: (pluginId: string) => void;
}) {
  const t = useT();
  const manifest = plugin?.manifest;
  const id = plugin?.id || catalog?.id || "";
  const slug = manifest?.slug || catalog?.slug || id;
  const name = manifest?.name || catalog?.name || id;
  const description = manifest?.description || catalog?.description || "";
  const version = plugin?.version || manifest?.version || catalog?.version || "";
  const permissions = plugin?.permissions || manifest?.permissions || catalog?.permissions || [];
  const installed = Boolean(plugin);
  const enabled = Boolean(plugin?.enabled);
  const builtin = Boolean(plugin?.builtin);
  const openable = views.filter((v) => v.pluginId === id);
  const commandList = commands.filter((c) => c.pluginId === id);
  const manifestCommands = manifest?.contributes?.commands || [];
  const shownCommands = commandList.length ? commandList : manifestCommands.map((c) => ({ pluginId: id, ...c, route: "" }));
  const contributes = manifest?.contributes || {};
  const skills = PATH_LIST(contributes.skills);
  const extensions = PATH_LIST(contributes.extensions);
  const events = Array.isArray(contributes.events) ? contributes.events : [];
  const settings = Array.isArray(contributes.settings) ? contributes.settings : [];
  const hasCapabilities = shownCommands.length > 0 || openable.length > 0 || skills.length > 0 || extensions.length > 0 || events.length > 0 || settings.length > 0;
  const sourceLabel = builtin ? "内置插件" : (catalog?.publisher ? `${catalog.publisher} · 社区插件` : "社区插件");
  const statusLabel = !installed ? "未安装" : enabled ? "已启用" : "已禁用";

  const uninstall = async () => {
    if (!plugin || !onUninstall || builtin) return;
    if (!(await confirmDialog(`卸载插件「${name}」？卸载会删除本地插件包；已写入的项目文件和对话不会删除。`))) return;
    await onUninstall(plugin.id);
    onBack();
  };

  return (
    <div className="plugin-detail">
      <div className="plugin-detail-surface">
        <div className="plugin-detail-backbar">
          <button type="button" className="plugin-detail-back" onClick={onBack}>
            <ChevronLeftIcon size={13} />
            <span>{t("plugins.back", "插件列表")}</span>
          </button>
        </div>

        <header className="plugin-detail-hero">
          <div className="plugin-detail-identity">
            <span className={`plugin-detail-icon tone-${toneOf(id, slug)}`}>
              <PluginIcon id={id} slug={slug} icon={manifest?.icon || catalog?.icon} installed={enabled} size={28} />
            </span>
            <div className="plugin-detail-head">
              <div className="plugin-detail-title">
                <span className="plugin-detail-name">{name}</span>
                <span className="plugin-detail-slug">{slug}</span>
              </div>
              <div className="plugin-detail-tags">
                <span className="tag">{builtin ? t("plugins.builtin", "内置") : "社区"}</span>
                {version ? <span className="tag mono">v{version}</span> : null}
                <span className={`tag plugin-detail-status${installed && enabled ? " ok" : ""}`}>{statusLabel}</span>
              </div>
              {description ? <p className="plugin-detail-desc">{description}</p> : null}
              <div className="plugin-detail-meta">
                <span className="mono">{id}</span>
                <span>·</span>
                <span>{sourceLabel}</span>
                {catalog?.platforms?.length ? <><span>·</span><span className="mono">{catalog.platforms.join(" / ")}</span></> : null}
                {catalog?.size ? <><span>·</span><span className="mono">{catalog.size >= 1024 * 1024 ? `${(catalog.size / 1024 / 1024).toFixed(0)} MB` : `${Math.max(1, Math.round(catalog.size / 1024))} KB`}</span></> : null}
              </div>
            </div>
          </div>

          <div className="plugin-detail-actions">
            {installed ? (
              <>
                {onOpen && enabled && openable[0] ? (
                  <button type="button" className="btn tiny primary" onClick={() => onOpen(openable[0])}>
                    {t("plugins.open", "打开")}
                  </button>
                ) : null}
                {onOpenSettings ? (
                  <button type="button" className="btn tiny" onClick={() => onOpenSettings(id)}>
                    {t("plugins.settings", "配置")}
                  </button>
                ) : null}
                {onToggle ? (
                  <button
                    type="button"
                    className={`plugin-switch ${enabled ? "on" : ""}`}
                    role="switch"
                    aria-checked={enabled}
                    aria-label={`${enabled ? "禁用" : "启用"} ${slug}`}
                    title={enabled ? "禁用" : "启用"}
                    onClick={() => void onToggle(id, !enabled)}
                  ><i /></button>
                ) : null}
                {!builtin && onUninstall ? (
                  <RowMenu title="更多操作">
                    <button type="button" className="danger" disabled={Boolean(busy)} onClick={() => void uninstall()}>
                      {t("plugins.uninstall", "卸载插件")}
                    </button>
                  </RowMenu>
                ) : null}
              </>
            ) : (
              <button type="button" className="btn tiny primary" disabled={Boolean(busy)} onClick={() => void onInstall?.()}>
                {busy ? "安装中…" : catalog?.source === "file" || !catalog?.url ? "选择包…" : "安装"}
              </button>
            )}
          </div>
        </header>

        {plugin?.lastError ? (
          <div className="plugin-detail-error" role="alert">
            <b>最近一次运行失败</b>
            <span>{plugin.lastError}</span>
          </div>
        ) : null}

        <div className="plugin-detail-body">
          <main className="plugin-detail-main">
            <section className="plugin-detail-section">
              <div className="plugin-detail-section-head">
                <span className="plugin-detail-section-title">{t("plugins.detail.capabilities", "能力清单")}</span>
                <span className="meta">{hasCapabilities ? "插件声明的界面、命令、工具与事件" : "后台插件：没有额外界面"}</span>
              </div>
              {!hasCapabilities ? (
                <div className="inline-empty">这个插件没有声明界面或命令，主要作为后台工具 / 桥接运行。</div>
              ) : (
                <div className="plugin-detail-caps">
                  {openable.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">视图</div>
                      {openable.map((v) => (
                        <div className="plugin-detail-item" key={v.id}>
                          <div className="plugin-detail-item-main">
                            <b>{v.title}</b>
                            <span className="plugin-detail-item-sub">
                              <span className="plugin-detail-code">{v.id}</span>
                              <span>{LOCATION_TEXT[v.location || ""] || v.location || "面板"}{v.native ? " · 原生组件" : ""}</span>
                            </span>
                          </div>
                          {onOpen ? (
                            <button type="button" className="btn tiny" disabled={installed && !enabled} title={installed && !enabled ? "先启用插件" : "打开视图"} onClick={() => onOpen(v)}>
                              {t("plugins.open", "打开")}
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {shownCommands.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">对话命令</div>
                      {shownCommands.map((c) => (
                        <div className="plugin-detail-item" key={`${c.pluginId}:${c.id}`}>
                          <div className="plugin-detail-item-main">
                            <div className="plugin-detail-item-title">
                              <span className="plugin-detail-code accent">/{c.route || c.id}</span>
                              <b>{c.title}</b>
                            </div>
                            {c.description ? <span className="plugin-detail-item-sub">{c.description}</span> : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {skills.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">Agent 技能</div>
                      {skills.map((p) => (
                        <div className="plugin-detail-item" key={p}>
                          <div className="plugin-detail-item-main">
                            <b>{basename(p)}</b>
                            <span className="plugin-detail-item-sub mono">{p}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {extensions.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">Agent 扩展</div>
                      {extensions.map((p) => (
                        <div className="plugin-detail-item" key={p}>
                          <div className="plugin-detail-item-main">
                            <b>{basename(p)}</b>
                            <span className="plugin-detail-item-sub mono">{p}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {events.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">订阅事件</div>
                      <div className="plugin-detail-tags">
                        {events.map((e) => <span className="plugin-detail-code" key={e}>{e}</span>)}
                      </div>
                    </div>
                  ) : null}

                  {settings.length ? (
                    <div className="plugin-detail-cap-group">
                      <div className="plugin-detail-cap-title">可配置项</div>
                      {settings.map((s) => (
                        <div className="plugin-detail-item" key={s.key}>
                          <div className="plugin-detail-item-main">
                            <b>{s.title || s.key}</b>
                            {s.description ? <span className="plugin-detail-item-sub">{s.description}</span> : null}
                            <span className="plugin-detail-item-sub mono">{s.key}{s.type ? ` · ${s.type}` : ""}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </section>
          </main>

          <aside className="plugin-detail-side">
            <section className="plugin-detail-section">
              <div className="plugin-detail-section-head">
                <span className="plugin-detail-section-title">{t("plugins.detail.permissions", "权限")}</span>
                <span className="meta">代码以当前用户权限运行</span>
              </div>
              {permissions.length ? (
                <ul className="plugin-detail-perms">
                  {permissions.map((p) => (
                    <li key={p}>
                      <span className="plugin-detail-code">{p}</span>
                      <span>{PERMISSION_TEXT[p] || "插件自定义权限"}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="inline-empty">没有声明额外权限。</div>}
            </section>

            <section className="plugin-detail-section">
              <div className="plugin-detail-section-head">
                <span className="plugin-detail-section-title">{t("plugins.detail.information", "信息")}</span>
              </div>
              <dl className="plugin-detail-info">
                <dt>插件 ID</dt><dd className="mono">{id}</dd>
                <dt>版本</dt><dd>{version || "—"}{manifest?.engines?.cockpit ? ` · Cockpit ${manifest.engines.cockpit}` : ""}</dd>
                <dt>API 版本</dt><dd className="mono">{manifest?.apiVersion ?? "—"}</dd>
                <dt>来源</dt><dd>{sourceLabel}{catalog?.publisher ? ` · ${catalog.publisher}` : ""}</dd>
                {catalog?.url ? <><dt>下载地址</dt><dd className="mono plugin-detail-ellipsis" title={catalog.url}>{catalog.url}</dd></> : null}
                {plugin?.path ? <><dt>安装位置</dt><dd className="mono plugin-detail-ellipsis" title={plugin.path}>{plugin.path}</dd></> : null}
                {plugin?.installedAt ? <><dt>安装时间</dt><dd>{new Date(plugin.installedAt).toLocaleString("zh-CN", { hour12: false })}</dd></> : null}
                {plugin?.lastRunAt ? <><dt>最近运行</dt><dd>{new Date(plugin.lastRunAt).toLocaleString("zh-CN", { hour12: false })}</dd></> : null}
                {manifest?.activation?.length ? <><dt>激活时机</dt><dd className="mono">{manifest.activation.join(" · ")}</dd></> : null}
              </dl>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
