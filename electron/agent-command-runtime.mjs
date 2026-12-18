/**
 * 窄通道命令的运行时 handler（主进程唯一一份实现）。
 *
 * 入口：
 *  - HTTP 服务（pty CLI / ACP MCP）→ ctx.actor = "agent"
 *  - 内置 bot 工具循环（进程内，不 spawn / 不走 HTTP）→ ctx.actor = "bot"
 *
 * 鉴权、写入、审计都在这里；CLI / MCP 只负责把参数送进来。
 */

export function createAgentCommandRuntime({
  store: storeRef,
  bots,
  threadForTodo,
  broadcast = () => {},
  redactSecrets = (text) => ({ text }),
  clipAgentText = (text, max) => String(text || "").slice(0, max),
  matchBotRef,
} = {}) {
  const st = () => storeRef();

  function scopeThread({ run = null, todo = null } = {}) {
    if (todo) return threadForTodo(todo);
    if (run?.threadId) return (st().state.threads || []).find((t) => t.id === run.threadId) || null;
    return null;
  }

  /** bot 能不能在这条任务 / 工作区上说话（和 task_say 同一套授权口径） */
  function botCanAccessTodo(bot, todo) {
    if (!bot || !todo) return false;
    if (todo.botId === bot.id) return true;
    if (bot.projectId && todo.projectId === bot.projectId) return true;
    return (st().state.botWorkspaces || []).some((w) => w.botId === bot.id && w.status !== "released"
      && Boolean(todo.cwd) && w.path === todo.cwd);
  }

  /**
   * say：终端 / ACP agent 写当前任务会话，或发给这条活相关的 bot；
   * 内置 bot 通过 task_say 进程内调用（actor="bot"）。
   */
  function say({ actor = "agent", text = "", to = "", agent = null, bot = null, run = null, todo = null, thread = null } = {}) {
    const raw = String(text || "").trim();
    if (!raw) return { status: 400, body: { ok: false, error: "text 不能为空" } };
    const clean = redactSecrets(clipAgentText(raw, 2000)).text;
    const sender = bot ? String(bot.name || "bot") : (agent?.alias || agent?.name || "agent");
    const current = thread || scopeThread({ run, todo });
    const targetRaw = String(to || "").trim();
    if (/^bot:/i.test(targetRaw)) {
      if (actor === "bot") return { status: 400, body: { ok: false, error: "机器人之间请用 ask_bot / handoff_to_bot" } };
      const target = matchBotRef(st().state.bots || [], targetRaw.replace(/^bot:/i, ""));
      if (!target) return { status: 404, body: { ok: false, error: `找不到机器人 ${targetRaw}` } };
      let allowed = Boolean(todo && botCanAccessTodo(target, todo));
      if (!allowed && run?.cwd) {
        allowed = (st().state.botWorkspaces || []).some((w) => w.botId === target.id && w.status !== "released" && w.path === run.cwd);
      }
      if (!allowed) return { status: 403, body: { ok: false, error: `不能直接找 ${target.name}：先由人交接，或让它接手这条任务` } };
      try {
        bots().noted({
          botId: target.id, todoId: todo?.id || null, runId: run?.id || null,
          text: clean, from: sender, kind: "worker.say", threadId: target.threadId || "",
        });
      } catch (err) {
        return { status: 400, body: { ok: false, error: String(err?.message || err) } };
      }
      const msg = current
        ? st().addMessage(current.id, run?.id || null, "system", "system", `〔${sender} → ${target.name}〕${clean}`, { from: sender, to: `bot:${target.id}` })
        : null;
      st().addEvent("run.agent_say", `run.agent_say ${todo?.key || run?.id || "terminal"} -> bot ${target.id}`);
      st().persist();
      broadcast();
      return { status: 200, body: { ok: true, target: { kind: "bot", id: target.id, name: target.name }, threadId: current?.id || null, messageId: msg?.id || null } };
    }
    let targetThread = current;
    let targetTodo = todo;
    if (targetRaw) {
      if (/^(thread|chat):/i.test(targetRaw)) {
        const id = targetRaw.replace(/^(thread|chat):/i, "");
        targetThread = (st().state.threads || []).find((t) => t.id === id) || null;
        targetTodo = targetThread?.todoId ? (st().state.todos || []).find((t) => t.id === targetThread.todoId) || null : null;
      } else {
        const ref = targetRaw.replace(/^(todo|task):/i, "");
        targetTodo = (st().state.todos || []).find((t) => t.id === ref || t.key === ref
          || String(t.key || "").replace(/^#/, "") === ref.replace(/^#/, "")) || null;
        targetThread = targetTodo ? threadForTodo(targetTodo) : null;
      }
      if (!targetThread) return { status: 404, body: { ok: false, error: `找不到对话 / 任务 ${targetRaw}` } };
      if (actor === "bot") {
        if (targetTodo?.kind === "mission") return { status: 403, body: { ok: false, error: "Mission 的计划对话不在这个工具里" } };
        if (!targetTodo || !botCanAccessTodo(bot, targetTodo)) {
          return { status: 403, body: { ok: false, error: "这条任务不在你手上（自己的任务 / 交接工作区 / 绑定项目之外不说）" } };
        }
      } else {
        const own = new Set();
        if (current) own.add(current.id);
        if (run?.threadId) own.add(run.threadId);
        if (todo) own.add(threadForTodo(todo).id);
        if (!own.has(targetThread.id)) {
          return { status: 403, body: { ok: false, error: "只能往当前任务的会话里说话；跨任务先让人交接或交给 bot" } };
        }
      }
    }
    if (!targetThread) {
      return { status: 400, body: { ok: false, error: actor === "bot" ? "task_say 要指定任务（编号或 id）" : "这条终端没有关联任务 / 会话，不知道往哪里说" } };
    }
    if (actor === "bot") {
      const active = [...(st().state.runs || [])].reverse().find((r) => r.todoId === targetTodo?.id
        && ["queued", "running", "waiting_input"].includes(r.status));
      const msg = st().addMessage(targetThread.id, active?.id || null, "system", "system", `〔${bot.name}〕${clean}`);
      st().addEvent("bot.task_say", `bot.task_say ${targetTodo?.key || targetThread.id} by ${bot.id}`);
      st().persist();
      broadcast();
      return {
        status: 200,
        body: {
          ok: true, todoId: targetTodo?.id || null, key: targetTodo?.key || null,
          threadId: targetThread.id, messageId: msg?.id || null, delivered: false,
          note: active ? "只写进了对话；要让它现在改做法，用 worker_send" : "只写进了对话（这条任务现在没有在跑的 run）",
        },
      };
    }
    const msg = st().addMessage(targetThread.id, run?.id || null, "system", "system", `〔${sender}〕${clean}`, {
      from: sender, ...(targetRaw ? { to: targetRaw } : {}),
    });
    st().addEvent("run.agent_say", `run.agent_say ${targetTodo?.key || run?.id || "terminal"}`);
    st().persist();
    broadcast();
    return { status: 200, body: { ok: true, target: { kind: "thread", id: targetThread.id }, threadId: targetThread.id, messageId: msg?.id || null } };
  }

  /** inbox：agent 读当前任务会话最近可见消息；bot 读最近收到的执行体回话 */
  function inbox({ actor = "agent", limit = "", bot = null, run = null, todo = null, thread = null } = {}) {
    const n = Math.min(50, Math.max(1, Math.floor(Number(limit) || 10)));
    if (actor === "bot") {
      if (!bot) return { status: 400, body: { ok: false, error: "缺少 bot 上下文" } };
      const notes = bots().recentNotes(bot.id, n);
      return {
        status: 200,
        body: { ok: true, rows: notes.map((x) => ({ role: "agent", kind: "note", from: x.from || "", text: clipAgentText(x.text, 600), at: null })) },
      };
    }
    const targetThread = thread || scopeThread({ run, todo });
    if (!targetThread) return { status: 400, body: { ok: false, error: "这条终端没有关联任务 / 会话，读不到收件箱" } };
    const since = Number(run?.startedAt || run?.createdAt || 0);
    let rows = (st().state.messages || []).filter((m) => m.threadId === targetThread.id && !m.supersededBy
      && ["text", "system", "error"].includes(m.kind));
    if (since > 0) rows = rows.filter((m) => (m.createdAt || 0) >= since);
    rows = rows.slice(-n).map((m) => ({
      id: m.id, role: m.role || "", kind: m.kind || "", from: m.from || "", to: m.to || "",
      text: clipAgentText(String(m.content || ""), 600), at: m.createdAt || 0,
    }));
    return { status: 200, body: { ok: true, threadId: targetThread.id, todoId: todo?.id || null, rows } };
  }

  return { say, inbox, scopeThread, botCanAccessTodo };
}
