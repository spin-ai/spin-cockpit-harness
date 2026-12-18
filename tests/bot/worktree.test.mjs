import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { WORKTREE_TOOL_NAMES, resolveWorktreeRoot } from "../../electron/bot/worktree.mjs";

const project = { id: "p1", path: "/repo/main" };
const state = {
  todos: [
    { id: "t1", key: "T-1", title: "修登录", botId: "b1", projectId: "p1", cwd: "/repo/worktrees/t1" },
    { id: "t2", key: "T-2", title: "别人的", botId: "b2", projectId: "p2", cwd: "/repo/other" },
  ],
  runs: [
    { id: "r1", todoId: "t1", cwd: "/repo/worktrees/r1", botId: "b1" },
    { id: "r2", todoId: "t1", cwd: "/repo/worktrees/r2", botId: "b1" },
    { id: "r3", todoId: "t2", cwd: "/repo/other-run", botId: "b2" },
  ],
  botWorkspaces: [
    { id: "w1", botId: "b1", projectId: "p1", path: "/repo/handed", status: "open" },
    { id: "w2", botId: "b1", projectId: "p1", path: "/repo/released", status: "released" },
  ],
};
const bot = { id: "b1" };
const dirs = new Set(["/repo/main", "/repo/worktrees/t1", "/repo/worktrees/r1", "/repo/worktrees/r2", "/repo/handed", "/repo/other-run", "/repo/other"]);
const exists = (p) => dirs.has(p);
const resolve = (args = {}, extra = {}) => resolveWorktreeRoot({
  args, bot, state, project, activeProjectPath: "/repo/active", exists, ...extra,
});

await test("worktree：不传 run/todo 用绑定项目；显式交接工作区优先", () => {
  const base = resolve();
  assert.equal(base.root, "/repo/main");
  assert.equal(base.source, "project:p1");
  const handed = resolve({ workspace: "w1", run: "r1" }, { handed: { id: "w1", path: "/repo/handed", projectId: "p1" } });
  assert.equal(handed.root, "/repo/handed", "显式 workspace 优先于 run/todo");
  assert.match(handed.source, /^workspace:w1/);
});

await test("worktree：传 run 切到那次运行的 cwd；传 todo 用最近一次 run 的 cwd", () => {
  const byRun = resolve({ run: "r1", todo: "t1" });
  assert.equal(byRun.root, "/repo/worktrees/r1");
  assert.equal(byRun.source, "run:r1");
  assert.equal(byRun.todoId, "t1");
  assert.equal(byRun.runId, "r1");

  const byTodo = resolve({ todo: "#T-1" });
  assert.equal(byTodo.root, "/repo/worktrees/r2", "只给 todo 时取最近一次 run（r2）的 worktree");
  assert.equal(byTodo.source, "run:r2");
});

await test("worktree：run 的目录已清理就退回任务 cwd；都没有则明确报错", () => {
  const gone = new Set(["/repo/worktrees/t1"]);
  const onlyTodo = resolveWorktreeRoot({
    args: { todo: "t1" }, bot, state: { ...state, runs: [] }, project,
    activeProjectPath: "/repo/active", exists: (p) => gone.has(p) || p === "/repo/main",
  });
  assert.equal(onlyTodo.root, "/repo/worktrees/t1", "任务 cwd 存在时用它");
  const missing = resolveWorktreeRoot({
    args: { run: "r1" }, bot, state, project, activeProjectPath: "/repo/active", exists: () => false,
  });
  assert.match(missing.error, /还没有可读的 worktree/);
});

await test("worktree：跨项目任务 / 别的 bot 的 run 被拒；自己名下或已交接的放行", () => {
  const denied = resolve({ run: "r3", todo: "T-2" });
  assert.match(denied.error, /不在你绑定的项目里/, "b1 绑 p1 不能看 p2 的任务");
  const ownedProject = resolve({ todo: "t1" });
  assert.equal(ownedProject.root, "/repo/worktrees/r2", "自己名下的 / 绑定项目里的任务放行");
  const handedTask = resolve({ run: "r3" }, {
    bot: { id: "b1" }, project: { id: "p1", path: "/repo/main" },
    state: { ...state, todos: [], botWorkspaces: [{ id: "w9", botId: "b1", path: "/repo/other-run", status: "open" }] },
  });
  assert.equal(handedTask.root, "/repo/other-run", "已交接工作区里的 run 放行");
});

await test("worktree：参数对不上 / 找不到时明确报错", () => {
  assert.match(resolve({ todo: "T-999" }).error, /找不到任务/);
  assert.match(resolve({ run: "r-999" }).error, /找不到运行/);
  assert.match(resolve({ run: "r3", todo: "t1" }).error, /不属于任务/, "run 不属于指定任务时不能混读");
});

await test("worktree：工具集合就是 workspace_* / git_*", () => {
  assert.deepEqual([...WORKTREE_TOOL_NAMES].sort(), ["git_diff", "git_log", "git_status", "workspace_grep", "workspace_list", "workspace_read"]);
});
