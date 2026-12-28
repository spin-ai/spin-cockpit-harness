import { useMemo, useState } from "react";
import type { State, Todo } from "../types";
import { STATUS, RUN_STATUS, timeAgo } from "../ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  QuestionIcon,
} from "./Icons";
import { keyHint } from "../shortcuts";

/**
 * Pilot 工作台左栏：项目 → 工作区（ORCA 的左侧项目树）。
 *
 * 默认只展开「项目」；活动 / 工作区是同一栏的另外两个视图，不另开页面。
 * 展开只由行内 chevron 触发：点项目 / 点工作区不会重排、也不会自动展开项目。
 */
type SideTab = "projects" | "activity" | "workspaces";

export function WorkbenchSidebar({
  state,
  now,
  activeProjectId,
  selectedId,
  projectCounts,
  onSelect,
  onOpenThread,
  onSwitchProject,
  onAddProject,
  onNewWorkspace,
  shell = "rail",
  onOpenSearch,
  onOpenSettings,
  onOpenGuide,
}: {
  state: State;
  now: number;
  activeProjectId: string | null;
  selectedId: string | null;
  projectCounts: Record<string, number>;
  onSelect: (todoId: string) => void;
  onOpenThread: (threadId: string) => void;
  onSwitchProject: (projectId: string) => void;
  onAddProject: () => void;
  onNewWorkspace: () => void;
  shell?: "rail" | "compact" | "topbar";
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  onOpenGuide?: () => void;
}) {
  const [tab, setTab] = useState<SideTab>("projects");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const compact = shell === "compact";
  const currentTab: SideTab = compact ? "projects" : tab;

  const openTodos = useMemo(
    () => state.todos.filter((todo) => todo.status !== "done" && todo.status !== "cancelled"),
    [state.todos],
  );

  const workspacesOf = useMemo(() => {
    const byProject = new Map<string, { todos: Todo[]; threads: State["threads"] }>();
    for (const project of state.projects) byProject.set(project.id, { todos: [], threads: [] });
    for (const todo of state.todos) {
      if (todo.status === "done" || todo.status === "cancelled") continue;
      const key = todo.projectId || projectKey(state.activeProjectId);
      const bucket = key ? byProject.get(key) : null;
      if (bucket) bucket.todos.push(todo);
    }
    for (const thread of state.threads) {
      if (thread.kind === "bot" || thread.kind === "assistant" || thread.todoId) continue;
      const key = thread.projectId || projectKey(state.activeProjectId);
      const bucket = key ? byProject.get(key) : null;
      if (bucket) bucket.threads.push(thread);
    }
    return byProject;
  }, [state.projects, state.todos, state.threads, state.activeProjectId]);

  const recentRuns = useMemo(
    () => [...state.runs]
      .sort((a, b) => (b.createdAt || b.startedAt || 0) - (a.createdAt || a.startedAt || 0))
      .slice(0, 40),
    [state.runs],
  );

  const projectOfRun = (run: State["runs"][number]) => {
    const todo = run.todoId ? state.todos.find((item) => item.id === run.todoId) : null;
    if (todo?.projectId) return state.projects.find((project) => project.id === todo.projectId) || null;
    const thread = run.threadId ? state.threads.find((item) => item.id === run.threadId) : null;
    return thread?.projectId ? state.projects.find((project) => project.id === thread.projectId) || null : null;
  };

  const titleOfRun = (run: State["runs"][number]) => {
    const todo = run.todoId ? state.todos.find((item) => item.id === run.todoId) : null;
    if (todo) return `${todo.key} · ${todo.title}`;
    const thread = run.threadId ? state.threads.find((item) => item.id === run.threadId) : null;
    return thread?.title || "会话";
  };

  const toggleProject = (projectId: string) => {
    setExpanded((current) => ({ ...current, [projectId]: !current[projectId] }));
  };

  return (
    <aside className="wb-side" aria-label="工作台项目">
      {compact ? (
        <>
          <div className="wb-orca-nav">
            <button className="wb-orca-search" onClick={onOpenSearch} title="搜索工作区">
              <SearchIcon size={14} />
              <span>搜索工作区</span>
              <kbd>{keyHint("app.palette")}</kbd>
            </button>
          </div>
          <div className="wb-side-head wb-orca-head">
            <span className="wb-orca-title">工作区</span>
            <div className="wb-side-actions">
              <button className="icon-btn" title="添加项目" aria-label="添加项目" onClick={onAddProject}>
                <FolderPlusIcon size={14} />
              </button>
              <button
                className="icon-btn"
                title={activeProjectId ? "新工作区" : "先选择一个项目"}
                aria-label="新工作区"
                disabled={!activeProjectId}
                onClick={onNewWorkspace}
              >
                <PlusIcon size={14} />
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="wb-side-head">
          <div className="wb-tabs">
            <button
              className={`wb-tab ${tab === "projects" ? "on" : ""}`}
              onClick={() => setTab("projects")}
              title="按项目显示"
            >
              项目
            </button>
            <button
              className={`wb-tab ${tab === "activity" ? "on" : ""}`}
              onClick={() => setTab("activity")}
              title="查看活动"
            >
              活动
            </button>
            <button
              className={`wb-tab ${tab === "workspaces" ? "on" : ""}`}
              onClick={() => setTab("workspaces")}
              title="工作区选项"
            >
              工作区
            </button>
          </div>
          <div className="wb-side-actions">
            <button className="icon-btn" title="添加项目" aria-label="添加项目" onClick={onAddProject}>
              <FolderPlusIcon size={15} />
            </button>
            <button
              className="icon-btn"
              title={activeProjectId ? "新工作区" : "先选择一个项目"}
              aria-label="新工作区"
              disabled={!activeProjectId}
              onClick={onNewWorkspace}
            >
              <PlusIcon size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="wb-scroll">
        {currentTab === "projects" && (
          <>
            {state.projects.length === 0 && <div className="inline-empty">还没有项目。点右上角「添加项目」。</div>}
            {state.projects.map((project) => {
              const isOpen = !!expanded[project.id];
              const bucket = workspacesOf.get(project.id);
              const count = bucket ? bucket.todos.length + bucket.threads.length : (projectCounts[project.id] || 0);
              const selected = project.id === activeProjectId;
              return (
                <section className={`wb-project ${selected ? "on" : ""}`} key={project.id}>
                  <div className="wb-project-row-wrap">
                    <button
                      className={`wb-project-row ${selected ? "on" : ""}`}
                      onClick={() => onSwitchProject(project.id)}
                      title={project.path}
                    >
                      <span className={`project-mark ${project.color || ""}`} aria-hidden="true">
                        {(project.name || "项目").slice(0, 1)}
                      </span>
                      <span className="wb-project-main">
                        <b>{project.name}</b>
                        <small>{project.path}</small>
                      </span>
                      {count > 0 && <em className="wb-project-count">{count}</em>}
                    </button>
                    <button
                      className="icon-btn wb-chev"
                      title={isOpen ? "收起工作区" : "展开工作区"}
                      aria-label={isOpen ? "收起工作区" : "展开工作区"}
                      aria-expanded={isOpen}
                      onClick={() => toggleProject(project.id)}
                    >
                      {isOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                    </button>
                  </div>
                  {isOpen && (
                    <div className="wb-workspaces">
                      {!bucket || (bucket.todos.length === 0 && bucket.threads.length === 0) ? (
                        <div className="inline-empty">还没有工作区</div>
                      ) : (
                        <>
                          {bucket.todos.map((todo) => (
                            <button
                              key={todo.id}
                              className={`wb-workspace ${todo.id === selectedId ? "on" : ""}`}
                              onClick={() => onSelect(todo.id)}
                              title={todo.title}
                            >
                              <span className={`pill status ${STATUS[todo.status].cls}`}>{STATUS[todo.status].label}</span>
                              <span className="wb-workspace-main">
                                <b>{todo.title}</b>
                                <small><span className="mono">{todo.key}</span> · {timeAgo(todo.updatedAt || todo.createdAt, now)} 前</small>
                              </span>
                            </button>
                          ))}
                          {bucket.threads.map((thread) => (
                            <button
                              key={thread.id}
                              className="wb-workspace"
                              onClick={() => onOpenThread(thread.id)}
                              title={thread.title}
                            >
                              <span className="pill status todo">对话</span>
                              <span className="wb-workspace-main">
                                <b>{thread.title}</b>
                                <small>工作区 · {timeAgo(thread.updatedAt, now)} 前</small>
                              </span>
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </>
        )}

        {currentTab === "projects" && (() => {
          // 全局对话（没有项目作用域）也要能点到：单独一段，不混进项目树
          const globals = state.threads.filter((t) => !t.todoId && (t.kind || "chat") === "chat" && !t.projectId);
          if (!globals.length) return null;
          return (
            <section className="wb-project">
              <div className="wb-project-row-wrap">
                <div className="wb-project-row"><span className="project-mark">全</span><span className="wb-project-main"><b>全局对话</b><small>{globals.length} 条</small></span></div>
              </div>
              <div className="wb-workspaces">
                {globals.map((thread) => (
                  <button key={thread.id} className="wb-workspace" onClick={() => onOpenThread(thread.id)} title={thread.title}>
                    <span className="pill status todo">对话</span>
                    <span className="wb-workspace-main"><b>{thread.title}</b><small>全局 · {timeAgo(thread.updatedAt, now)} 前</small></span>
                  </button>
                ))}
              </div>
            </section>
          );
        })()}

        {currentTab === "activity" && (
          <>
            {recentRuns.length === 0 && <div className="inline-empty">还没有活动记录。</div>}
            {recentRuns.map((run) => {
              const project = projectOfRun(run);
              const pending = ["queued", "running", "waiting_input", "waiting_plan", "waiting_children"].includes(run.status);
              return (
                <button
                  className={`wb-activity ${pending ? "pending" : ""}`}
                  key={run.id}
                  onClick={() => {
                    if (run.todoId) onSelect(run.todoId);
                    else if (run.threadId) onOpenThread(run.threadId);
                  }}
                  title={titleOfRun(run)}
                >
                  <span className={`wb-run-dot ${run.status}`} aria-hidden="true" />
                  <span className="wb-workspace-main">
                    <b>{titleOfRun(run)}</b>
                    <small>
                      {project?.name || "全局"} · {RUN_STATUS[run.status] || run.status} · {timeAgo(run.createdAt || run.startedAt || 0, now)} 前
                    </small>
                  </span>
                </button>
              );
            })}
          </>
        )}

        {currentTab === "workspaces" && (
          <>
            {openTodos.length === 0 && <div className="inline-empty">还没有工作区。</div>}
            {openTodos.map((todo) => {
              const project = state.projects.find((item) => item.id === (todo.projectId || state.activeProjectId));
              return (
                <button
                  key={todo.id}
                  className={`wb-activity ${todo.id === selectedId ? "on" : ""}`}
                  onClick={() => onSelect(todo.id)}
                  title={todo.title}
                >
                  <span className={`wb-run-dot ${todo.status}`} aria-hidden="true" />
                  <span className="wb-workspace-main">
                    <b>{todo.title}</b>
                    <small>{project?.name || "全局"} · <span className="mono">{todo.key}</span> · {STATUS[todo.status].label}</small>
                  </span>
                </button>
              );
            })}
          </>
        )}
      </div>
      {compact && (
        <div className="wb-orca-foot">
          {onOpenSettings && (
            <button className="icon-btn" title="设置" aria-label="设置" onClick={onOpenSettings}>
              <SlidersIcon size={14} />
            </button>
          )}
          {onOpenGuide && (
            <button className="icon-btn" title="使用说明" aria-label="使用说明" onClick={onOpenGuide}>
              <QuestionIcon size={14} />
            </button>
          )}
          <span className="spacer" />
        </div>
      )}
    </aside>
  );
}

function projectKey(activeProjectId: string | null): string | null {
  return activeProjectId || null;
}
