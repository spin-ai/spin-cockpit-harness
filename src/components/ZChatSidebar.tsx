import { useMemo, useState } from "react";
import type { State, Thread } from "../types";
import { timeAgo } from "../ui";
import { keyHint } from "../shortcuts";
import type { View } from "./Rail";
import {
  BoardIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  SparklesIcon,
  TerminalIcon,
  SlidersIcon as SettingsIcon,
  QuestionIcon,
  XIcon,
} from "./Icons";
import { RowMenu } from "./RowMenu";

/**
 * ZCode 外壳（Topbar）的左栏：对齐 ZCode 的 ProjectSidebar 结构。
 * - 顶部主操作：新建任务 / 工作台 / 机器人 / 项目 / 插件市场 / 更多
 * - 任务列表头：标题 + 搜索 + 视图过滤（按项目 / 按分组 / 最近更新 / 按未读）
 * - 列表按项目分组（文件夹行 + 任务行 + 时间 / 活动点），未归属项目的进「任务」
 * - 底部工具条：小龙 / 说明 / 设置 / 飞书
 */
type ProjectView = "projects" | "grouped" | "recent" | "unread";
type TaskRow = { thread: Thread; title: string; at: number; projectId: string; active: boolean; waiting: boolean };

export function ZChatSidebar({
  state, now = Date.now(), activeThreadId, activeView, notesEnabled = true,
  onOpen, onNew, onSelectTodo, onChangeView, onOpenSettings, onOpenGuide, onToggleAssistant, onOpenFeishu,
  activeProjectId, onSwitchProject,
  contextual = false, listSlotRef,
}: {
  state: State;
  now?: number;
  activeThreadId: string | null;
  activeView?: View;
  notesEnabled?: boolean;
  onOpen: (threadId: string) => void;
  onNew: () => void;
  onSelectTodo?: (todoId: string) => void;
  onChangeView: (view: View) => void;
  onOpenSettings?: () => void;
  onOpenGuide?: () => void;
  onToggleAssistant?: () => void;
  onOpenFeishu?: () => void;
  activeProjectId?: string | null;
  onSwitchProject?: (projectId: string) => void;
  /** 当前页有自己的列表：用页面 portal 进来的内容占住下面这块，不再显示任务列表 */
  contextual?: boolean;
  listSlotRef?: (el: HTMLDivElement | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [view, setView] = useState<ProjectView>("projects");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const projects = state.projects || [];
  const activeRunTodoIds = useMemo(() => new Set((state.runs || [])
    .filter((run) => ["queued", "running", "waiting_input"].includes(run.status))
    .map((run) => run.todoId)
    .filter(Boolean)), [state.runs]);
  const waitingTodoIds = useMemo(() => new Set((state.runs || [])
    .filter((run) => run.status === "waiting_input")
    .map((run) => run.todoId)
    .filter(Boolean)), [state.runs]);

  const tasks = useMemo<TaskRow[]>(() => {
    const q = query.trim().toLowerCase();
    const todoById = new Map((state.todos || []).map((todo) => [todo.id, todo]));
    const rows: TaskRow[] = [];
    for (const thread of state.threads || []) {
      if (thread.kind === "bot" || thread.kind === "assistant") continue;
      const todo = thread.todoId ? todoById.get(thread.todoId) : null;
      const title = String(thread.title || todo?.title || "新对话");
      if (q && !title.toLowerCase().includes(q)) continue;
      rows.push({
        thread,
        title,
        at: thread.updatedAt || thread.createdAt || 0,
        projectId: thread.projectId || todo?.projectId || "",
        active: Boolean(thread.todoId && activeRunTodoIds.has(thread.todoId)),
        waiting: Boolean(thread.todoId && waitingTodoIds.has(thread.todoId)),
      });
    }
    return rows.sort((a, b) => b.at - a.at);
  }, [state.threads, state.todos, query, activeRunTodoIds, waitingTodoIds]);

  const projectGroups = useMemo(() => {
    const known = new Set(projects.map((project) => project.id));
    const unassigned = tasks.filter((task) => !task.projectId || !known.has(task.projectId));
    return {
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        path: project.path,
        rows: tasks.filter((task) => task.projectId === project.id),
      })),
      unassigned,
    };
  }, [projects, tasks]);

  const dateGroups = useMemo(() => {
    const day = 86400000;
    const nowMs = now || Date.now();
    const buckets: { label: string; rows: TaskRow[] }[] = [];
    const bucket = (at: number) => (at >= nowMs - day ? "今天" : at >= nowMs - day * 7 ? "最近 7 天" : "更早");
    for (const row of tasks) {
      const label = bucket(row.at);
      const group = buckets.find((item) => item.label === label);
      if (group) group.rows.push(row);
      else buckets.push({ label, rows: [row] });
    }
    return buckets;
  }, [tasks, now]);

  const openTask = (row: TaskRow) => {
    if (row.thread.todoId && onSelectTodo) onSelectTodo(row.thread.todoId);
    onOpen(row.thread.id);
  };

  const renderTaskRow = (row: TaskRow) => {
    const selected = activeThreadId === row.thread.id;
    return (
      <button
        key={row.thread.id}
        className={`zchat-task ${selected ? "on" : ""}`}
        aria-current={selected ? "true" : undefined}
        onClick={() => openTask(row)}
        title={row.title}
      >
        {row.active && <span className="zchat-unread" aria-hidden />}
        <span className="zchat-task-title ellipsis">{row.title}</span>
        {row.waiting && <span className="zchat-waiting">待输入</span>}
        <span className="zchat-task-age">{timeAgo(row.at, now)}</span>
      </button>
    );
  };

  const navActive = (id: View) => {
    if (id === "projects") return activeView === "projects" || activeView === "requirements";
    if (id === "notes") return activeView === "notes" || activeView === "knowledge";
    if (id === "plugins") return activeView === "plugins" || activeView === "zhulong";
    return activeView === id;
  };
  // 「更多」里放低频页面；从「机器人库」/ 单个机器人进来时也把当前态挂到「更多」，避免整条导航都不亮
  const moreActive = activeView === "scene" || activeView === "memory" || activeView === "persona" || activeView === "bots" || activeView === "bot";
  const navItem = (id: View, label: string, icon: React.ReactNode) => {
    const on = navActive(id);
    return (
      <button
        className={`zchat-nav-row ${on ? "on" : ""}`}
        aria-current={on ? "page" : undefined}
        onClick={() => onChangeView(id)}
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  };

  return (
    <aside className="zchat-side" aria-label="项目与任务">
      <div className="zchat-viewport">
        <div className="zchat-nav">
          <button className="zchat-nav-row zchat-new" onClick={onNew} title="新建任务">
            <PlusIcon size={17} />
            <span>新建任务</span>
            <kbd>{keyHint("app.newTask")}</kbd>
          </button>
          {navItem("terminal", "工作台", <TerminalIcon size={16} />)}
          {navItem("workspace", "机器人", <BotIcon size={16} />)}
          {navItem("projects", "项目", <FolderIcon size={16} />)}
          {notesEnabled && navItem("notes", "知识库", <FileTextIcon size={16} />)}
          {navItem("plugins", "插件市场", <BoardIcon size={16} />)}
          <RowMenu
            title="更多页面"
            align="left"
            className="zchat-more"
            triggerClassName={`zchat-nav-row${moreActive ? " on" : ""}`}
            active={moreActive}
            trigger={<><EllipsisIcon size={16} /><span>更多</span></>}
          >
            <button onClick={() => onChangeView("scene")}>场景</button>
            <button onClick={() => onChangeView("memory")}>记忆</button>
            <button onClick={() => onChangeView("persona")}>人物</button>
            <button onClick={() => onChangeView("bots")}>机器人列表</button>
          </RowMenu>
        </div>

        {contextual ? (
          <div className="zchat-context-body" ref={listSlotRef} />
        ) : (
        <>
        <div className="zchat-list-head">
          <span className="zchat-list-title">任务列表</span>
          <button
            className="icon-btn"
            title={searchOpen ? "关闭搜索" : "搜索任务"}
            aria-label={searchOpen ? "关闭搜索" : "搜索任务"}
            aria-pressed={searchOpen}
            onClick={() => { setSearchOpen((open) => !open); if (searchOpen) setQuery(""); }}
          >
            {searchOpen ? <XIcon size={14} /> : <SearchIcon size={14} />}
          </button>
          <RowMenu
            title="视图"
            triggerClassName="icon-btn"
            trigger={<SlidersIcon size={14} />}
            popClassName="zchat-view-menu"
          >
            <button onClick={() => setView("projects")}>{view === "projects" ? "✓ " : ""}按项目</button>
            <button onClick={() => setView("grouped")}>{view === "grouped" ? "✓ " : ""}按分组</button>
            <button onClick={() => setView("recent")}>{view === "recent" ? "✓ " : ""}最近更新</button>
            <button onClick={() => setView("unread")}>{view === "unread" ? "✓ " : ""}按未读</button>
          </RowMenu>
        </div>

        {searchOpen && (
          <div className="zchat-search-inline">
            <SearchIcon size={13} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索任务"
              aria-label="搜索任务"
            />
          </div>
        )}

        <div className="zchat-scroll">
          {view === "projects" && (
            <>
              {projectGroups.projects.length === 0 && projectGroups.unassigned.length === 0 && (
                <p className="zchat-empty">{query.trim() ? "没有匹配的任务" : "还没有任务。新建一个开始。"}</p>
              )}
              {projectGroups.projects.length > 0 && <div className="zchat-section-label">项目</div>}
              {projectGroups.projects.map((project) => {
                const isCollapsed = Boolean(collapsed[project.id]);
                return (
                  <div className="zchat-project" key={project.id}>
                    <div className="zchat-project-row">
                      <button
                        className={`zchat-project-main${activeProjectId === project.id ? " on" : ""}`}
                        aria-current={activeProjectId === project.id ? "true" : undefined}
                        onClick={() => { onSwitchProject?.(project.id); onChangeView("projects"); }}
                        title={project.path || project.name}
                      >
                        <FolderIcon size={15} />
                        <span className="ellipsis">{project.name}</span>
                      </button>
                      <button
                        className="zchat-project-toggle"
                        title={isCollapsed ? "展开任务" : "收起任务"}
                        aria-label={isCollapsed ? "展开任务" : "收起任务"}
                        aria-expanded={!isCollapsed}
                        onClick={() => setCollapsed((current) => ({ ...current, [project.id]: !current[project.id] }))}
                      >
                        {isCollapsed ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
                      </button>
                    </div>
                    {!isCollapsed && project.rows.map(renderTaskRow)}
                  </div>
                );
              })}
              {projectGroups.unassigned.length > 0 && (
                <>
                  <div className="zchat-section-label">任务</div>
                  {projectGroups.unassigned.map(renderTaskRow)}
                </>
              )}
            </>
          )}

          {view === "grouped" && (
            <>
              {dateGroups.length === 0 && <p className="zchat-empty">还没有任务。</p>}
              {dateGroups.map((group) => (
                <div className="zchat-project" key={group.label}>
                  <div className="zchat-section-label">{group.label}</div>
                  {group.rows.map(renderTaskRow)}
                </div>
              ))}
            </>
          )}

          {(view === "recent" || view === "unread") && (
            <>
              <div className="zchat-section-label">{view === "recent" ? "最近更新" : "有活动"}</div>
              {(() => {
                const rows = view === "unread" ? tasks.filter((row) => row.active) : tasks.slice(0, 60);
                if (!rows.length) return <p className="zchat-empty">{view === "unread" ? "没有正在运行的任务。" : "还没有任务。"}</p>;
                return rows.map(renderTaskRow);
              })()}
            </>
          )}
        </div>
        </>
        )}
      </div>

      <div className="zchat-foot">
        {onToggleAssistant && (
          <button className="icon-btn" title="小龙" aria-label="小龙" onClick={onToggleAssistant}>
            <SparklesIcon size={14} />
          </button>
        )}
        <span className="spacer" />
        {onOpenFeishu && (
          <button className="icon-btn" title="飞书" aria-label="飞书" onClick={onOpenFeishu}>
            <BotIcon size={14} />
          </button>
        )}
        {onOpenGuide && (
          <button className={`icon-btn${activeView === "guide" ? " on" : ""}`} title="使用说明" aria-label="使用说明" aria-current={activeView === "guide" ? "page" : undefined} onClick={onOpenGuide}>
            <QuestionIcon size={14} />
          </button>
        )}
        {onOpenSettings && (
          <button className={`icon-btn${activeView === "settings" ? " on" : ""}`} title="设置" aria-label="设置" aria-current={activeView === "settings" ? "page" : undefined} onClick={onOpenSettings}>
            <SettingsIcon size={14} />
          </button>
        )}
      </div>
    </aside>
  );
}
