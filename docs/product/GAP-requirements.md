> 层：需求 · 状态：记录 · 核对：2026-11-14 · 覆盖：需求落地清单 P0/P1/P2

> 本文是 **2026-11 的快照**，勾选状态未逐条复核；单条状态以对应 `arch/ARCH-*.md` 的状态头为准。

# 需求落地清单（GAP）

> 基于 `REQ-modules-original.md` 的第一轮确认，只列**当前代码还需要改什么**。
> P0 = 阻塞主流程；P1 = 体验/效率；P2 = 后续。已实现项不重复列。

**状态**：§1–§9 已全部落地；仅「更多 Chat 执行适配器」保留为后续（按需）；§10 是 2026-11-17 易用性一轮留下的重型未做项。Wiki 已拆为 `wiki-index.json` + `pages/` / `sources/` 正文分片 + `wiki-search.json` 搜索索引；实测 1000 页面 list 23ms、search 5ms、单页读取 1ms。问 Wiki 目前是**本地检索抽句**，未接外部模型，因此不会上传整库。

---

## 1. 场景工作台

- [x] **P0 新增 Scene 数据模型**
  每个项目一份场景配置：runtime、Agent、command、worktree、并发、验收、notes。
  位置：`electron/db.mjs`、`electron/main.mjs`、`src/types.ts`

- [x] **P0 场景页面与导航**
  一页管理所有项目、项目内终端、场景配置和进展；左侧加「场景」入口。
  位置：`src/App.tsx`、`src/components/Rail.tsx`、`src/components/SceneWorkspace.tsx`（计划里叫 `ScenePage.tsx`，落地时拆成 `SceneWorkspace` + `SceneGallery` + `SceneConfigModal`）

- [x] **P0 文字配置 + 校验 + AI 配置（本地建议）**
  结构化文本（YAML/JSON）可保存、保存前校验；支持让 AI 生成/修改配置。
  位置：`electron/main.mjs`（scene.validate/save/ai）、场景页

- [x] **P0 Chat 分配预览**
  Chat 聊完 → Draft → 显示推荐的项目 / Scene / Agent / runtime + 理由 → 人确认后才创建任务和 run。
  位置：`electron/main.mjs`（send/allocator）、`src/components/TaskChat.tsx`

- [x] **P0 全局进展**
  Chat 支持「当前会话 / 当前项目 / 所有项目」；TODO 聚合所有项目和终端，不再只看当前项目。
  位置：`src/App.tsx`、`src/components/TaskChat.tsx`、`src/components/TaskPane.tsx`

- [x] **P1 场景页进展区**
  场景页显示每个项目的运行中、排队、待确认、终端和最近失败。
  位置：场景页、`electron/main.mjs` snapshot

---

## 2. TODO / 任务

- [x] **P0 改为 4 组**
  待执行 / 进行中 / 待确认 / 已完成；排队、运行中、等待输入降级为「进行中」badge，等待输入置顶高亮。
  位置：`src/components/TaskPane.tsx` `GROUPS`

- [x] **P0 「待处理」筛选**
  待确认 / 失败 / 等待输入，按任务去重；替代独立收件箱。
  位置：`src/components/TaskPane.tsx`、`src/components/TaskChat.tsx`

- [x] **P0 普通 TODO 多 Agent**
  一个 TODO 可挂多个 Agent，每个 Agent 独立 run / worktree / 终端；同一 worktree 禁止并发写。
  位置：`electron/main.mjs`（send/queueRun/tick/broadcast）、`TaskChat.tsx`、`TaskPane.tsx`

- [x] **P1 确认可撤销**
  增加 unconfirm；确认后可从「已完成」退回待确认。
  位置：`electron/main.mjs` confirm/unconfirm、`TaskPane.tsx`

- [x] **P1 横向看板**
  在 4 组列表之外提供横向看板视图，和列表共用同一份数据。
  位置：`src/components/TaskPane.tsx` 或新增看板组件

---

## 3. Terminal / Worktree

- [x] **P0 终端元数据持久化**
  新增 `terminals`：project、task、run、agent、cwd、kind(shell|agent)、status、exitCode、时间。
  位置：`electron/db.mjs`、`electron/main.mjs`、`src/components/TerminalPanel.tsx`

- [x] **P0 终端优先启动 Agent（启动已通，终端记录持久化见上一项）**
  终端工具栏加「＋ Agent」（dsh → ACP，pi/claude/codex/opencode → 终端），生成可管理终端记录；手动输入 CLI 不自动识别。
  位置：`TerminalPanel.tsx`、`electron/main.mjs`

- [x] **P0 未绑定 Agent 进入进展**
  先开终端起 Agent、不绑任务也算进展；TODO / Chat 显示运行时长、最近输出、退出码。
  位置：`TerminalPanel.tsx`、`TaskPane.tsx`、`TaskChat.tsx`、`electron/main.mjs` snapshot

- [x] **P0 终端接入任务（保持当前 cwd；不迁移运行中进程）**
  终端「接入任务」：cwd 是任务 worktree 则直接绑定；cwd 是项目根则绑定为 `worktree=project`；要隔离就新开 worktree 终端/新 Agent 再绑定。
  位置：`electron/main.mjs`（bindTerminal）、`TerminalPanel.tsx`、`TaskPane.tsx`

- [x] **P0 worktree 可见性与策略**
  任务/终端显示分支和路径，可打开/清理；场景/项目支持 `worktree: auto | always | never`。
  位置：`electron/worktree.mjs`、`electron/main.mjs`、`TaskPane.tsx`、`TerminalPanel.tsx`

- [x] **P0 终端 Agent 不能误走 ACP**
  Mission child / retry / broadcast 等 `queueRun` 路径必须先判断 runtime，terminal Agent 走 pty，不能启动 `--profile acp`。
  位置：`electron/main.mjs`（queueRun/tick/startRun/task_delegate）

- [x] **P1 Mission 支持 terminal child**
  Mission child 按 Scene 选 ACP / terminal；terminal child 一个终端标签，结果按 contract 回写 delegation。
  位置：`electron/main.mjs`、`TerminalPanel.tsx`

---

## 4. Chat

- [x] **P0 多 Agent 纠偏目标**
  一个 TODO 有多个 Agent 时，Chat 发送纠偏要能选择目标 Agent / run / 终端，不能只取第一个 active run。
  位置：`electron/main.mjs` send/deliverSteer/activeRunOf、`TaskChat.tsx`

- [x] **P1 全局进展 dock**
  Chat 可收起 dock：运行中 / 排队 / 等待输入 / 待确认 / 失败，支持停止、重试、打开终端。
  位置：`TaskChat.tsx`、`App.tsx`

- [x] **P1 纯聊天会话**
  不绑任务的常驻 ACP 会话，可从聊天转成 TODO。
  位置：`electron/main.mjs`、`TaskChat.tsx`

---

## 5. 预览 / UI 上下文

- [x] **P0 浏览器操作**
  前进 / 后退、刷新 / 硬刷新 / 停止、缩放、页内查找、DevTools、外部打开。
  位置：`src/components/PreviewSurface.tsx`、`TerminalPanel.tsx`、`electron/preview.mjs`

- [x] **P0 设备宽度预设**
  自适应 / 平板 / 手机三档，先不要求完整 CDP 设备模拟。
  位置：`PreviewSurface.tsx`

- [x] **P1 多个预览页**
  默认复用同 URL，显式新建；最多 2–3 个，后台挂起 webview，标签显示端口 / worktree。
  位置：`TerminalPanel.tsx`（当前 `openPreview` 只复用单个预览）

---

## 6. LLM Wiki / Notes

- [x] **P0 自动保存 + 删除可恢复**
  停笔约 1s 自动保存、未保存点、失败提示；页面 / 资料 / 文件删除进回收站，可撤销/还原。
  位置：`src/components/Notes.tsx`、`NotesEditor.tsx`、`plugins/cockpit-wiki/main.mjs`

- [x] **P0 快速记录（独立小窗 ⌘⇧K）**
  全局热键快捕（不切主窗口）、剪贴板/选中文本预填、`#标签` 真实候选、收藏/置顶/最近打开；统一「笔记 / Wiki」叫法。
  位置：`src/App.tsx`、`Notes.tsx`、`NotesEditor.tsx`、`plugins/cockpit-wiki/main.mjs`

- [x] **P0 中文搜索**
  按字切分、模糊匹配、标题加权、命中高亮与定位、按状态/时间/来源筛选、搜索历史。
  位置：`plugins/cockpit-wiki/main.mjs`、`Notes.tsx`

- [x] **P0 问我的 Wiki（本地检索抽句，未接模型）**
  基于本地页面/资料检索抽句，结论带 `[[页面]]` 引用；无依据明确说没有；答案可存为 draft。未上传整库。
  位置：`plugins/cockpit-wiki/main.mjs`、`Notes.tsx`（新增模型调用，非模板）

- [x] **P1 双链体验**
  hover 预览、红链创建、反链上下文、unlinked mentions、图谱节点跳转/按类型过滤。
  位置：`Notes.tsx`、`plugins/cockpit-wiki/main.mjs`

- [x] **P1 迁移与规模（索引 / 分片）**
  整批导入、导出 Markdown / PDF；Wiki 存储拆成轻量索引 + 正文分片 + 搜索索引，1000 页面实测 list 23ms / search 5ms / 单页 1ms。
  位置：`plugins/cockpit-wiki/main.mjs`、`Notes.tsx`

- [x] **P1 记忆四层补齐**（核对：2026-11-14）
  L1 检索通道 = MCP `memory_search`；L2 独立 note = `noteAdd` / `promoteNote`；Dream = 确定性扫描 + 语义 pass（默认关、带证据、带调用预算）+ 建议队列（`diff` / `base_rev` / 版本闸门）+ 空闲触发 + `dream_runs` 台账。
  方案：`docs/arch/ARCH-memory.md`；需求：`docs/product/REQ-modules-original.md` 第 3 节。

- [x] **P0 知识合并：资料 + 页面一个库**（核对：2026-11-14，K0 范围内；K2–K5 未做）
  两者共用一套解析、索引、检索入口与引用解析，只在写入侧分权（资料只读、页面可审核）。
  含：多格式解析（PDF / Office / EPUB / 扫描件）、中文 bigram 检索、Ark 向量召回 + RRF、页级引用定位、后台去重 / 补引用 / 标过期、`kb-mcp-bridge` 只读白名单出口。
  方案：`docs/arch/ARCH-knowledge.md`；需求：`docs/product/REQ-modules-original.md` 第 2 节。

---

## 7. Agent / 主机 / Runtime

- [x] **P1 Runtime 派生视图**
  先输出 `hostId + cli + caps + mode + available` 的 runtimes 视图，Agent 仍存 hostId + cli；暂不建表。
  位置：`electron/main.mjs` snapshot、`src/types.ts`、`Settings.tsx`

- [ ] **P1 更多 Chat 执行适配器（按需）**
  当前 pi / claude / codex / opencode 已走终端 pty，并支持多 Agent 自动开终端；没有 ACP 结构化流需求时不新增适配器。
  位置：`electron/main.mjs` EXECUTORS、执行层

---

## 8. 收件箱 / 统计

- [x] **P0 移除独立收件箱**
  删导航和页面；待确认/失败/等待输入进入 TODO「待处理」+ Chat 进展；处理完自动消失。
  位置：`src/components/Rail.tsx`、`Views.tsx`、`App.tsx`、`Settings.tsx`、`electron/main.mjs`

- [x] **P1 统计按场景/终端拆分（按项目 / 按执行方式）**
  统计增加 Scene / runtime 维度；费用估算按需。
  位置：`Views.tsx`、`electron/main.mjs`

---

## 9. 数据 / 设置 / 打包

- [x] **P0 数据迁移**
  新增 `scenes`、`terminals`，扩展 `todos/runs`（sceneId、runtime、result 等），保持幂等和备份。
  位置：`electron/db.mjs`

- [x] **P1 设置补充**
  场景入口、worktree 策略、项目级覆盖；设置搜索同步新项。
  位置：`Settings.tsx`、`electron/main.mjs`

## 10. 易用性重型能力（2026-11-17 轮次遗留）

> 原 `docs/arch/ARCH-usability-pass.md` 已归档：已落地项见 [`../../CHANGELOG.md`](../../CHANGELOG.md)（「易用性这一批」「视觉收口」等条目），这里只留当时**明确未做**的重型能力。

| 能力 | 为什么没做 |
|---|---|
| 附件 / 图片粘贴 / 拖拽上传 | 需要新增上传存储、ACP prompt 附件协议和消息渲染 |
| 消息编辑 / 重新生成 / 导出会话 | 需要新的 run 语义与消息版本 |
| 文件树多选 / 拖拽移动 / 拖入上传 / 深层全文搜索 | 需要后端批量文件操作和索引 |
| 会话历史未读 / 置顶 / 删除 / 虚拟化 | 需要 session 状态与虚拟列表 |
| 统计 run 详情 / stdout / 成本 | run 未持久化完整日志；需要日志存储与查看器 |
| 终端新建继承 shell 当前 cwd、运行中关闭确认、文件路径链接、拖放路径 | 需要前台进程 / cwd 探测与更深的 pty 集成 |
| Markdown 相对图片、HTML 依赖限制 | 需要本地资源代理或图片内联 |
| 自定义快捷键 / i18n / 跨平台窄屏 | 属于产品级扩展 |
| 全量 state 广播优化 / Chat、文件树虚拟化 | 需要状态分层与虚拟滚动 |

---

## 建议顺序

1. Scene 数据 + 场景页 + 全局进展（第 1 节）
2. 终端元数据 + 终端优先 Agent + 接入任务（第 3 节）
3. TODO 4 组 + 多 Agent + 待处理（第 2 节）
4. 移除收件箱（第 8 节）
5. 预览操作 + 多预览页（第 5 节）
6. LLM Wiki P0（第 6 节）
7. Runtime / Mission terminal / 统计（P1）
