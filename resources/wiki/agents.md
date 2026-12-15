# Agent 与执行适配器

> 在 Cockpit 里，Agent 不是“某个模型”，而是一组执行配置：用哪个 CLI、跑在哪台主机、在哪个目录、用什么别名、能并发几个。

## 先区分“能跑”和“能从 Chat 派活”

终端里能运行的 CLI 很多：`dsh`、`pi`、`claude`、`codex`、`opencode`。但能从 Chat 派活，需要额外的东西：

- 一个 ACP（或等价）执行适配器；
- 结构化的流式事件；
- 取消 / 审批 / 纠偏语义；
- 可解释的失败。

所以矩阵是：

| 入口 | Chat 执行 | 说明 |
|---|---|---|
| 纯聊天（不绑任务） | ✅ **pi RPC** | 内置 pi 运行时（`Resources/pi`）或系统 `pi`；常驻进程、流式、steer、按会话选模型 / 思考档 |
| `dsh`（任务 / Mission） | ✅ ACP | `dsh --profile acp`；结构化流、审批、纠偏回执 |
| `pi` / `claude` / `codex` / `opencode`（任务派活） | ✅ 终端 pty | Chat 派活后打开终端标签，在 worktree 里启动 CLI；steer 直接写 pty |

> 不静默回退：选了 `pi` 就走 pi 的终端，不会偷偷换成 dsh。

## Agent 是什么

一个 Agent = 名称 + CLI + 主机 + cwd + 别名 + 并发上限；Mission 模式额外有 `role`（worker / supervisor）。

- 在终端里启动 CLI 会自动登记 Agent；
- 也可以在 Chat 里点「＋ dsh」纳管一个无需终端的 dsh Agent，或用「＋ Agent」创建 pi / claude / codex / opencode 终端 Agent；
- `@别名` 在项目内唯一，用来从 Chat 路由。
- supervisor 只读、只派给 worker；worker 才写代码。详见 [Super Agent / Mission](#/wiki/super-agent)。

## Chat 执行方式

- **纯聊天（pi RPC）**：没有绑定任务时默认走 `pi --mode rpc` 的常驻进程（`electron/agent-session/pi-rpc.mjs`）——`prompt` 秒回、`message_update.text_delta` 追加到同一条消息、`tool_execution_*` 落工具行、运行中再说话是 `steer` 写进同一轮、`abort` 停止；composer 只留「模型 + 思考档」（来自 `get_available_models` / `get_available_thinking_levels`，按会话生效）。打包后优先用 `Contents/Resources/pi`，没有内置包时回退系统 `pi`。pi 会话不逐条审批（工具以本机用户权限执行）。
- **ACP（dsh）**：任务 / Mission 每个 run 一个独立 `dsh --profile acp` 子进程；`session/update` 流式写回 Chat，支持审批和运行中纠偏回执。dsh 不再打进发行包：装 dsh 或在设置里指路径。
- **终端 pty（pi / claude / codex / opencode）**：Chat 派活时准备 worktree，打开终端标签并启动 CLI；任务文本写入 pty，运行中消息也直接写回同一个 pty。输出在终端里，pty 退出即结束本轮 run。

Mission / supervisor 强制使用 ACP，不能混用两种调度。

## dsh ACP 的一次 run

![ACP 时序](./wiki/acp-sequence.png)

*图：一句话从 send 到 queueRun、ACP prompt、流式落库、审批与收尾。*

- 每个 run 一个独立 ACP client（stdio；远端走 SSH）。
- 握手：`initialize` → `session/new` → `session/set_config_option`（model / effort）→ `prompt`。
- 流式事件：`agent_message_chunk` / `agent_thought_chunk` / `tool_call` / `plan`。
- 权限：`session/request_permission` 进入审批队列；可自动批准 / 拒绝。
- 完成：`prompt` resolve 即 run 结束；失败写错误分类，并进入「待处理」。

## 模型与审批

- 模型 / effort 在设置 → 执行里配置；新 run 生效。
- 审批策略：每次询问 / 自动批准 / 自动拒绝。
- 每个 Agent 有并发上限；全局并发与主机并发再叠加。

## 并发与队列

- 同一 cwd 同时只允许一个 run，避免互相覆盖。
- 排队原因会记录在 run 上：主机离线 / 等待全局并发 / 主机并发已满。
- worktree 让不同任务可以在同一仓库并行，但每个 run 仍有独立目录。

## MCP 是 Agent 的手

![MCP bridge](./wiki/mcp-bridge.png)

*图：stdio MCP bridge ↔ 主进程 HTTP /call；Mission 也复用这条链路。*

普通 worker 通过 ACP 读写文件；Mission 的 supervisor 不直接改代码，而是通过受控 MCP 工具提交计划、派活、查看子任务、提交总结。bridge 只做协议转换，业务动作留在主进程。

## 扩展方式

新增一个 CLI 适配器需要：

1. 在 `electron/main.mjs` 的 `EXECUTORS` 登记；
2. 实现启动、事件归一化、cancel（以及可选的 steer）；
3. 声明 `implemented: true` / `supportsSteer`。

Chat、TODO、设置页会自动读取适配器矩阵。
