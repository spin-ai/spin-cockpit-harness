# 架构

> 一个桌面应用同时管任务、会话、终端、Agent 子进程和预览，最容易写成“什么都在 main.js 里”。这里的边界是：谁持有状态，谁执行，谁只读。

## 先看一张全景

![全景架构](./wiki/architecture.png)

*图：Renderer / Main / Executor / Storage 四层；任务 run 走 dsh ACP 子进程或终端 pty，纯聊天是内置 pi RPC 常驻进程。*

- **Main** 持有 SQLite、pi RPC client、ACP client、pty、worktree、插件宿主、MCP bridge、预览/CDP。
- **Renderer** 只通过 IPC 读状态、发 action，不直接持有子进程或访问文件系统。
- **Executor** 是 pi RPC / dsh ACP / node-pty / git worktree / webview CDP 的边界。

## 为什么不是“一个大的 main.js”

如果 renderer 直接读数据库、直接起子进程，会立刻遇到三个问题：

1. 状态有两个写入方，刷新 / 广播时谁赢？
2. 窗口关掉后子进程谁收尸？
3. 插件和 Agent 拿到了 filesystem / shell，边界在哪里？

所以现在只有一个可变状态源：

- **main** 持有唯一可变状态：任务、run、消息、会话、项目、设置、审批。
- **renderer** 不直接读写数据库，所有写操作走 `harness.action`。
- **pty** 只负责真实终端；Chat 的 ACP run 是独立子进程。
- **plugin host** 是内置/第三方插件的沙箱边界；插件通过 `pluginInvoke` 暴露方法。

## 数据

`harness.db` 是唯一事实来源，主要表：

| 表 | 内容 |
|---|---|
| `todos` | 任务、状态、项目、cwd、确认标记；Mission 复用 `kind` / `mission_state` |
| `runs` | 每次执行、状态、耗时、worktree、错误分类；`thread_id` 记消息宿主，`todo_id` 可为空（探索 / 纯聊天） |
| `threads` | Chat 会话；消息宿主 |
| `terminals` | 一条 pty 的生命周期（cwd / 状态 / exitCode / 输出尾部）；可承载 run，也可只是你的 shell |
| `messages` | user / agent / tool / system，含投递回执与元素上下文 |
| `delegations` / `mission_plans` | Mission 的委派合同与计划 revision |
| `projects` / `hosts` / `agents` | 项目、主机、执行体 |
| `settings` | 用户设置（主题、模型、dsh 路径、并发等） |
| `events` | 审计事件 |

### 六类对象各管什么

```text
Project        归属；projectId 与执行 cwd 分离
├─ Todo       要验收的工作
├─ Run        受管执行；从任务派活先有 Todo，探索 / 纯聊天可后挂
├─ Thread     消息宿主；可纯聊天，也可后转任务
└─ Terminal   一条 pty；可承载 Run，也可以只是手动 shell
Tab / Pane     视图；不拥有进程、执行或任务的生命周期
```

四条硬约束：

1. **从任务派活必须先有 Todo**；探索 Run / 纯聊天 Run 允许 `todoId = null`，之后关联时保留 runId、启动时间与输出。
2. **手动终端不产生 Run**。手敲 `pi` 只记 Terminal；关联任务只改归属，不补一条假执行。
3. **关闭视图 ≠ 结束进程**。关标签只 detach；停止 Run / 结束进程是另一个显式动作。
4. **Run 的执行载体决定原生面**：ACP 只有对话面，pty 的原生面是终端（Chat 里的尾部摘要必须标 `pty_tail`）。

![数据模型](./wiki/data-model.png)

*图：Thread / Todo / Run / Message / Artifact 的关系；消息宿主是 thread，不是 todo。*

### 三套库，删掉一个不会带走另外两套

| 库 | 内容 | 是否可重建 |
|---|---|---|
| `harness.db` | 任务 / run / 会话 / 项目 / 设置 / 审批 / 事件 | 否，是唯一事实源 |
| `kb.db` + `pages/` + `sources/` | 知识库索引、页面正文、引用快照 | 是，正文在文件里，索引丢了重扫 |
| `memory/mem.db` | 四层记忆、note、注入台账、transcript 索引 | 是，启动对账可补 |
| `persona/persona.db` | 人物事实、`measures`、依据 | 是，删了只是重建画像 |

边界见 [记忆与 Dream](#/wiki/memory)、[知识库](#/wiki/knowledge) 与 [人物画像与记忆语义](#/wiki/persona)。

## 一次 run 的执行链路

```text
send(threadId, text)
  → 解析 @mention / project / agent
  → 创建 todo（首次派活）
  → queueRun()
  → tick()（并发 + 主机 + cwd 约束）
  → startRun()
      → prepareWorktree()
      → ACP（dsh）：initialize → session/new → configure → prompt
                   session/update → handleUpdate → messages
      → 或终端 pty：打开终端标签，启动 CLI，消息写进同一个 pty
  → run completed → todo in_review → 待处理

纯聊天（todoId 为空）：
  piEnsureClient()（内置 Resources/pi 或系统 pi）
  → prompt（pi --mode rpc 常驻进程）→ text_delta / tool_execution_* → 同一条消息追加
  → 运行中再说话 = steer → abort 停止
```

![调度器](./wiki/scheduler.png)

*图：tick() 如何按全局 / 主机 / Agent / 同 cwd 约束放行 run；排队原因落在 run 上。*

## 关键模块

| 文件 | 职责 |
|---|---|
| `electron/main.mjs` | 状态机、actions、run 生命周期、IPC |
| `electron/agent-session/pi-rpc.mjs` | 纯聊天的 pi RPC 常驻客户端（prompt / steer / abort / set_model / set_thinking_level） |
| `electron/acp.mjs` | dsh ACP JSON-RPC 客户端；stdio / SSH |
| `electron/db.mjs` | SQLite schema、迁移、持久化 |
| `electron/worktree.mjs` | git worktree 创建与清理 |
| `electron/plugins/host.mjs` | 插件加载、权限、命令、MCP bridge |
| `electron/preview.mjs` | 预览窗口、CDP、元素拾取 |
| `electron/knowledge/index.mjs` | 资料解析 / 索引 / 混合检索 |
| `electron/memory/index.mjs` | 四层记忆 / 打分注入 / Dream |
| `src/office/model.ts` | State → OfficeModel（纯函数，舞台只读） |
| `src/components/TaskChat.tsx` | Chat / 投递回执 / 元素上下文 |
| `src/components/TaskPane.tsx` | TODO 看板与行内操作 |
| `src/components/TerminalPanel.tsx` | pty、标签、拆分、预览标签 |
| `electron/plugins/` + `plugins/*` | 内置插件（notes / pptx / zhulong / analytics）与社区插件宿主 |
| `src/components/Notes.tsx` | 内置 LLM Wiki（Notes 插件） |
| `src/analytics/` + `plugins/cockpit-analytics/` | 图表分析 dock 面板（chartkit 26 个组件，点选带入 Chat） |
| `src/shell/` | 三套外壳（Rail / Compact / Topbar）的布局与元数据 |

## 安全边界

- 任务只能读当前项目 / worktree；远端 runner 走 SSH。
- ACP 权限请求进入审批队列；可配置自动批准 / 拒绝。pi 会话不逐条审批（工具以本机用户权限执行，和 CLI 一致）。
- 预览元素上下文只注入结构化 DOM 信息与截图路径，不执行页面脚本。
- 模型凭据不打包，使用 `DSH_HOME` / `~/.pi` 或用户默认配置。

## 继续阅读

- [场景与办公室](#/wiki/office)：真实状态怎样落成舞台，却不反过来驱动调度。
- [五个技术难点](#/wiki/tech)：五件事的判据与现状，决定精力怎么分配。
- [记忆与 Dream](#/wiki/memory)：四层、打分注入与只提建议的 Dream。
- [知识库](#/wiki/knowledge)：资料 / 页面共用检索，写入侧分权。
- [设计取舍与踩坑](#/wiki/design-notes)：为什么不是 TUI / IDE、为什么用 ACP、16 条已踩的坑。
- [人物画像与记忆语义](#/wiki/persona)：四种「忘」（失效 / 衰减 / 到期 / 合并）、可观测特征与事实的分界。
- [Super Agent / Mission](#/wiki/super-agent)：Mission、Plan、Delegation 与 MCP 编排。
