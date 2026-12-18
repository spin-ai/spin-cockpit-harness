/**
 * workspace_* / git_* 的观察根解析：显式交接工作区 > 运行/任务的 worktree > 绑定项目 > 当前项目。
 *
 * 为什么单独一层：bot 派出去的 run 在 .worktrees 里干活，旧的观察面只认全局
 * activeProjectPath()，问「agent 这次改了什么」看到的是主仓。这里把「按 run / todo
 * 切到它的 cwd」变成可测的纯函数，同时守住权限：只能看自己名下 / 绑定项目 / 已交接工作区。
 *
 * 单测见 tests/bot/worktree.test.mjs。
 */

import path from "node:path";

/** 这些工具会读/搜/git 一个目录，才需要解析 worktree 根 */
export const WORKTREE_TOOL_NAMES = new Set([
  "workspace_list", "workspace_read", "workspace_grep", "git_status", "git_log", "git_diff",
]);

const clean = (value) => String(value ?? "").trim();
const stripHash = (value) => clean(value).replace(/^#/, "");

function findTodo(todos = [], ref = "") {
  const want = clean(ref);
  if (!want) return null;
  const bare = stripHash(want);
  return (todos || []).find((t) => t && (t.id === want || t.key === want || stripHash(t.key) === bare)) || null;
}

/**
 * @returns {{ root: string, projectId: string|null, source: string, todoId?: string, runId?: string, error?: string }}
 *   error 优先：调用方直接把 error 作为 tool 结果返回，不执行文件系统读取。
 */
export function resolveWorktreeRoot({
  args = {}, bot = null, state = {}, project = null, handed = null,
  activeProjectPath = "", exists = () => true,
} = {}) {
  const projectId = handed?.projectId || project?.id || null;
  const fallback = handed?.path || project?.path || activeProjectPath || "";
  if (handed?.path) {
    return { root: handed.path, projectId, source: `workspace:${handed.id || handed.path}` };
  }

  const todoRef = clean(args.todo);
  const runRef = clean(args.run || args.run_id || args.runId);
  if (!todoRef && !runRef) {
    return { root: fallback, projectId, source: project?.id ? `project:${project.id}` : "active" };
  }

  const st = state || {};
  const todo = todoRef ? findTodo(st.todos, todoRef) : null;
  if (todoRef && !todo) return { error: `找不到任务 ${todoRef}` };

  let run = null;
  if (runRef) {
    run = (st.runs || []).find((r) => r && r.id === runRef) || null;
    if (!run) return { error: `找不到运行 ${runRef}：先用 run_status 查 runId` };
  }
  const task = todo || (run?.todoId ? (st.todos || []).find((t) => t && t.id === run.todoId) || null : null);
  if (todo && run && run.todoId && run.todoId !== todo.id) {
    return { error: `运行 ${run.id} 不属于任务 ${todo.key || todo.id}` };
  }
  // 只给 todo 时找它最近一次有 cwd 的运行；没有就退回任务自己的 cwd
  if (!run && task) {
    run = [...(st.runs || [])].reverse().find((r) => r && r.todoId === task.id) || null;
  }

  const botId = clean(bot?.id);
  const todoBotId = clean(task?.botId);
  const mineTask = Boolean(botId && todoBotId === botId);
  const mineRun = Boolean(botId && run?.botId && run.botId === botId);
  const inProject = !projectId || !task?.projectId || task.projectId === projectId;
  const handedMatch = Boolean(botId) && (st.botWorkspaces || []).some((w) => w && w.botId === botId && w.status !== "released"
    && ((run?.cwd && w.path === run.cwd) || (task?.cwd && w.path === task.cwd)));
  if (botId && !mineTask && !mineRun && !inProject && !handedMatch) {
    return { error: "这条任务不在你绑定的项目里" };
  }

  const dirExists = (p) => Boolean(p) && (() => { try { return Boolean(exists(p)); } catch { return false; } })();
  const candidates = [];
  if (run?.cwd) candidates.push({ path: run.cwd, source: `run:${run.id}` });
  if (task?.cwd) candidates.push({ path: task.cwd, source: `todo:${task.key || task.id}` });
  const chosen = candidates.find((c) => path.isAbsolute(String(c.path || "")) && dirExists(c.path));
  if (!chosen) {
    return { error: `这条${run ? "运行" : "任务"}还没有可读的 worktree / cwd（还没起跑，或目录已清理）：去掉 run/todo 参数看项目根` };
  }
  return { root: chosen.path, projectId, source: chosen.source, todoId: task?.id || null, runId: run?.id || null };
}
