> 层：指南 · 状态：已落地 · 核对：2026-12-14 · 覆盖：文档地图、阅读路径、单一事实源、写作与校验规则

# 文档地图

`docs/` 的**唯一入口**。找不到东西时从这里往下走，不要靠 `grep` 文件名。

---

## 1. 30 秒看全局

```text
              ┌──────────────────────────────────────────────┐
   为什么做 →  │ product/   REQ（要什么） GAP（差什么） TEST（怎么验）│
              └───────────────────┬──────────────────────────┘
                                  │ 一条需求 → 一份设计 → 一份差距
              ┌───────────────────▼──────────────────────────┐
   怎么做的 →  │ arch/      ARCH-*（一个子系统一篇）+ PLUGIN-notes │
              └───────────────────┬──────────────────────────┘
                                  │ 落地后回填状态与代码位置
              ┌───────────────────▼──────────────────────────┐
   怎么用 →    │ guides/    用法 · DESIGN-SYSTEM（UI 硬规则）· WADE │
              └────────────────────────────────────────────────┘
              ┌────────────────────────────────────────────────┐
   怎么讲 →    │ articles/  对外叙事（知乎三篇，事实以 arch/ 为准） │
              └────────────────────────────────────────────────┘
```

一句话：**`product/` 说为什么，`arch/` 说怎么做和做到哪，`guides/` 说怎么用和怎么改，`articles/` 说给外人听。**

## 2. 四层：每层回答什么问题、什么时候读

| 层 | 目录 | 回答 | 什么时候读 | 谁写 |
|---|---|---|---|---|
| 需求 | [`product/`](product/) | 为什么做、要什么、差什么 | 接新模块前；判断「这算不算范围外」 | 产品 / 提需求的人 |
| 架构 | [`arch/`](arch/) | 边界在哪、数据结构、状态机、IPC、取舍 | 改代码前；review 时对齐边界 | 实现者 |
| 指南 | [`guides/`](guides/)、[`DESIGN-SYSTEM.md`](DESIGN-SYSTEM.md)、[`WADE.md`](WADE.md) | 怎么用、UI 硬规则、怎么提 PR | 动手前必须先读的约束 | 维护者 |
| 叙事 | [`articles/`](articles/) | 对外讲这个故事 | 写文章、做分享 | 作者 |

辅助目录（不属于四层，但有引用关系）：[`migrations/`](migrations/) SQL 迁移、[`assets/`](assets/) 文章配图。

## 3. 三条阅读路径

**A. 第一天就上手（30 分钟）**
[`../README.md`](../README.md) 三套外壳与工作台（Rail / Compact / Topbar）→ [`DESIGN-SYSTEM.md`](DESIGN-SYSTEM.md) 改 UI 前必读 → [`WADE.md`](WADE.md) 开发流程 → [`arch/ARCH-multi-agent-workspace.md`](arch/ARCH-multi-agent-workspace.md) 4+1 视图（**先看这张总图，其余 ARCH 都是它的一个格子的放大**）→ [`arch/ARCH-key-tech.md`](arch/ARCH-key-tech.md) 五件关键技术（判断「这件事难在哪、做到什么算做到」）→ [`arch/ARCH-concepts.md`](arch/ARCH-concepts.md) 八个核心概念的定义与关系。

**B. 改一个模块（按依赖顺序读，不要跳）**

1. `product/REQ-*.md` 里这个模块的条目 —— 确认「要什么」；
2. `arch/ARCH-<模块>.md` —— 确认「边界在哪、不能碰什么」；
3. 文档末尾的**代码位置**与**明确未做**两节 —— 确认「改哪里、别越界」；
4. `product/GAP-*.md` —— 确认「这是已知差距还是新需求」。

对应关系：Chat → `ARCH-chat-thread` + `ARCH-chat-ui`（纯聊天走 pi RPC）· 终端/预览 → `ARCH-terminal-ux` + `ARCH-ui-context` · 任务/Mission → `ARCH-super-agent` · 场景舞台 → `ARCH-office` · 插件 → `ARCH-plugins` + `PLUGIN-*` · 文件/Git/设置/主机 → 同名 ARCH。

**C. 对外写东西**
[`articles/`](articles/) 拿叙事骨架 → 数字和结论回 `arch/` 核对（**文章里的实现细节可能已经过期，永远以 `arch/` 为准**）。

## 4. 追踪链：需求 → 设计 → 差距

| 需求文档 | 覆盖它的设计 | 差距基线 |
|---|---|---|
| [`product/REQ-original.md`](product/REQ-original.md)（纠正版） | `ARCH-multi-agent-workspace`、`ARCH-chat-*`、`ARCH-git`、`ARCH-terminal-ux`、`ARCH-file-explorer`、`ARCH-settings` | [`product/GAP-requirements.md`](product/GAP-requirements.md) |
| [`product/REQ-multi-agent-workspace.md`](product/REQ-multi-agent-workspace.md)（76 条） | `ARCH-multi-agent-workspace`、`ARCH-hosts-stats`、`ARCH-ui-context`、`ARCH-super-agent` | 同上 |
| [`product/REQ-modules-original.md`](product/REQ-modules-original.md)（按模块） | `ARCH-knowledge`、`ARCH-memory`、`ARCH-persona`、`ARCH-wiki-retrieval`、`ARCH-sag2-rust`、`ARCH-plugins`、`PLUGIN-notes` | 同上；用例见 [`product/TEST-REQ-modules-original.md`](product/TEST-REQ-modules-original.md) |
| 跨模块（§1/§2/§3/§4 的能力总览） | `ARCH-key-tech`（五件关键技术：解析 / 编排 / 整理 / 记忆 / 画像） | 同上 |
| [`product/REQ-bot-workspace.md`](product/REQ-bot-workspace.md)（21 条） | `ARCH-bot-workspace`、`ARCH-agent-bridge`、`ARCH-bot`、`ARCH-workbench-execution` | 见该 REQ §5「明确不做」 |
| [`product/REQ-bot-group.md`](product/REQ-bot-group.md)（19 条） | `ARCH-bot-group`、`ARCH-bot` | 见该 REQ §4 |
| **（缺）Super Agent / Mission** | `ARCH-super-agent` + `USAGE-super-agent` | — |

**已确认的三个编排缺口：**

1. **Super Agent 没有 REQ** —— 需求只存在于 Chat 对话和 `ARCH-super-agent.md` 的第 1 节。想让「验收是人的动作」这类不变量可追溯，得补一份 `product/REQ-super-agent.md`（只写目标、范围外、不变量，不写实现）。
2. **需求管理没有 ARCH** —— `REQ-requirements.md`（801 行）已落 M0（需求树 / 追溯矩阵 / 状态闸门 / 持久化），但对应的 `arch/ARCH-requirements.md` 还没写（REQ 末尾已标「待建」）。这是目前唯一「大功能无 ARCH」的情况。
3. **GAP 是快照，不是活文档** —— `GAP-*.md` 的勾选没逐条复核过。**单条状态一律以 `arch/ARCH-*.md` 的状态头为准**；改功能时顺手翻一下对应 GAP 条目。

## 5. 全量索引

状态词表：`已落地`（代码在、能用）· `部分落地`（主干在、有明确未做项）· `提案`（只有设计）· `记录`（冻结的原始材料 / 流水账）· `已取代`。

| 文件 | 层 | 状态 | 一句话 |
|---|---|---|---|
| [`product/REQ-original.md`](product/REQ-original.md) | 需求 | 记录 | 原始需求（纠正版） |
| [`product/REQ-multi-agent-workspace.md`](product/REQ-multi-agent-workspace.md) | 需求 | 记录 | 多智能体工作台规格（76 条） |
| [`product/REQ-modules-original.md`](product/REQ-modules-original.md) | 需求 | 记录 | 按模块的原始需求与验收 |
| [`product/GAP-requirements.md`](product/GAP-requirements.md) | 需求 | 记录 | 需求落地清单 P0/P1/P2（快照） |
| [`product/GAP-chat.md`](product/GAP-chat.md) | 需求 | 记录 | Chat 差距基线 |
| [`product/TEST-REQ-modules-original.md`](product/TEST-REQ-modules-original.md) | 需求 | 记录 | 需求对应测试用例（未执行） |
| [`product/DATASET-wechat.md`](product/DATASET-wechat.md) | 需求 | 记录 | 微信语料样本与标注口径 |
| [`product/COMPARE-user-stories.md`](product/COMPARE-user-stories.md) | 需求 | 记录 | 用户故事级竞品对照：vs Orca / Multica / ZCode 的真差异、缺口与不照抄项 |
| [`product/COMPARE-knowledge-memory.md`](product/COMPARE-knowledge-memory.md) | 需求 | 记录 | 知识与记忆专项对照：vs WeKnora 与 Anthropic 记忆机制，附 ZCode 参照 |
| [`product/COMPARE-rakazo.md`](product/COMPARE-rakazo.md) | 需求 | 记录 | vs Rakazo（自托管 AI 同事）**两层合并**对照：产品级 8 组用户故事 + bot 源码级实现（turn / 记忆 / 日程 / 求助 / 通知），含方向决定、12 条可抄、G1–G10 缺口 |
| [`product/COMPARE-chat-window.md`](product/COMPARE-chat-window.md) | 需求 | 记录 | 聊天窗口逐部件对照：vs DeepSeek Harness / Orca 的 transcript / 流式 / 跟随 / composer / 长会话，含 P0–P2 缺口与不照抄项 |
| [`product/COMPARE-shortcuts-orca.md`](product/COMPARE-shortcuts-orca.md) | 需求 | 记录 | 快捷键与按钮逐条对照：vs ORCA 105 条键位定义的覆盖 / 缺口 / 不抄项，附注册表与双向校验 |
| [`product/COMPARE-semi-harness.md`](product/COMPARE-semi-harness.md) | 需求 | 记录 | 仓库级对照：本仓（Semi Harness v0.4.1）vs 上游 spin-cockpit-harness v0.4.0 快照（品牌工程 / 执行引擎 / 插件 / 分析 / IM 与 UI） |
| [`product/REQ-bot-chat.md`](product/REQ-bot-chat.md) | 需求 | 部分落地 | **Bot 聊天窗口规格**：15 条 User Story（带判据）+ 14 条 IR（界面）+ 16 条 SR（系统），含对话内预览 / 轨迹细节与 M1–M4 分期 |
| [`product/REQ-bot-intelligence.md`](product/REQ-bot-intelligence.md) | 需求 | 提案 | **机器人智能度规格**：vs ORCA Bot / Rakazo Bot 的 12 条 User Story + 10 条 IR + 16 条 SR（观察面 / 上下文 / 循环 / 记忆 / 自主 / 协作 / 可学习），含 6 维矩阵与 M1–M4 验收 |
| [`product/REQ-bot-workspace.md`](product/REQ-bot-workspace.md) | 需求 | 部分落地 | **机器人工作区交接**：把项目 / worktree / 终端交给 bot 的 21 条 User Story + 10 条 IR + 13 条 SR，参照 ORCA 的 hand-over / work list；含终端 agent 窄通道 / 审批回传 / 远端隧道 / 手动远端 shell |
| [`product/REQ-bot-group.md`](product/REQ-bot-group.md) | 需求 | 部分落地 | **机器人群聊**：@ 解析 / 投递规则 / 成员接力 / 共享上下文 / 未读 / 话题 / 附件 / 群档案的 19 条 User Story + 7 条 IR + 16 条 SR，先纠正「ORCA 没有群聊」的前提 |
| [`product/REQ-workbench-execution.md`](product/REQ-workbench-execution.md) | 需求 | 部分落地 | **工作台任务与执行体验**：任务派活、探索 Run、手动终端、纯聊天、五种来源授权与关闭视图语义的 8 条 User Story |
| [`product/REQ-requirements.md`](product/REQ-requirements.md) | 需求 | 部分落地 | **项目需求管理**：RR/IR/SR/US 四层 + 项目级裁剪 + 追溯矩阵 + 六个覆盖信号 + Agent 五种用法（含 Jira / OneFlow / Multica / Spec Kit 对照与 M0–M3 验收）；已落 M0（需求树 / 详情 / 状态闸门 / 验收 / 持久化）、追溯矩阵（含补缺口）与需求关联 |
| [`product/REQ-pptx-plugin.md`](product/REQ-pptx-plugin.md) | 需求 | 记录 | **演示文稿插件需求**：AiPy 级速度 + ppt-master 级专业性；大纲、页级并发、SVG→DrawingML、门禁、交付验收 |
| [`product/VERIFY-bot-intelligence.md`](product/VERIFY-bot-intelligence.md) | 需求 | 记录 | **机器人智能度验收**：日期 + 命令 + 问题 + 答成什么样；含网关 function calling 探针与三问端到端，以及被推翻的自评 |
| [`arch/ARCH-key-tech.md`](arch/ARCH-key-tech.md) | 架构 | 部分落地 | **五件关键技术**：解析 / 编排 / 整理 / 记忆 / 画像的边界、现状、判据、风险与一句话应对 |
| [`arch/ARCH-workbench-execution.md`](arch/ARCH-workbench-execution.md) | 架构 | 部分落地 | **工作台任务与执行模型**：六类对象、Carrier、探索后关联、视图与进程解耦、统一授权及 M0–M4 迁移（M1/M2 核心已落地） |
| [`arch/ARCH-tech-landscape.md`](arch/ARCH-tech-landscape.md) | 架构 | 记录 | 五件关键技术的开源 / 闭源实现对照、可复用度、许可证红线 |
| [`arch/ARCH-persona-landscape.md`](arch/ARCH-persona-landscape.md) | 架构 | 记录 | 人像建模选型对照：Memobase / Graphiti / Mem0 / Trustcall 各解决什么，推荐形态、四条判据与「不该用」评测 |
| [`arch/ARCH-benchmark-landscape.md`](arch/ARCH-benchmark-landscape.md) | 架构 | 记录 | 五件关键技术的公开基准盘点：哪些真有数据集、哪些只有分类法、20–50 条本地闸门可抄什么 |
| [`arch/ARCH-concepts.md`](arch/ARCH-concepts.md) | 架构 | 已落地 | **八个核心概念**：Chat / Super Agent / Bot / Terminal / Knowledge / Memory / Persona / Scene 的定义与关系 |
| [`arch/ARCH-multi-agent-workspace.md`](arch/ARCH-multi-agent-workspace.md) | 架构 | 部分落地 | **总图**：4+1 视图（宿主 / 执行 / 存储 / 远程） |
| [`arch/ARCH-super-agent.md`](arch/ARCH-super-agent.md) | 架构 | 部分落地 | Mission / Delegation / MCP / 迁移 |
| [`arch/ARCH-chat-thread.md`](arch/ARCH-chat-thread.md) | 架构 | 已落地 | thread 模型与 send 状态机 |
| [`arch/ARCH-chat-ui.md`](arch/ARCH-chat-ui.md) | 架构 | 已落地 | Chat 视觉结构与 composer |
| [`arch/ARCH-terminal-ux.md`](arch/ARCH-terminal-ux.md) | 架构 | 已落地 | 终端易用性 / pane 拆分 / 回放 |
| [`arch/ARCH-ui-context.md`](arch/ARCH-ui-context.md) | 架构 | 已落地 | 预览拾取 → Agent 上下文 |
| [`arch/ARCH-file-explorer.md`](arch/ARCH-file-explorer.md) | 架构 | 已落地 | 资源管理器与文件操作 IPC |
| [`arch/ARCH-git.md`](arch/ARCH-git.md) | 架构 | 已落地 | Source Control |
| [`arch/ARCH-hosts-stats.md`](arch/ARCH-hosts-stats.md) | 架构 | 已落地 | 主机探测与统计口径 |
| [`arch/ARCH-settings.md`](arch/ARCH-settings.md) | 架构 | 已落地 | 设置项、持久化、生效链路 |
| [`arch/ARCH-assistant.md`](arch/ARCH-assistant.md) | 架构 | 已落地 | **小龙（全局助手）**：Chat 的专用会话；当前设置子集已落地（同一套 turn / 消息 / 流式 / 渲染）、`settings.read` / `settings.propose` 工具、变更预览 → 应用 → 撤销、脱敏与二次确认边界 |
| [`arch/ARCH-pptx-generation.md`](arch/ARCH-pptx-generation.md) | 架构 | 已落地 | **演示文稿生成**：版式 token、几何门禁与修版、DeckCraft 校验（inspect box + 双渲染对差）、before/after 指标 |
| [`arch/ARCH-plugins.md`](arch/ARCH-plugins.md) | 架构 | 部分落地 | 插件宿主 / manifest / Host API |
| [`arch/ARCH-plugin-panels.md`](arch/ARCH-plugin-panels.md) | 架构 | 部分落地 | **插件面板**：可安装插件在工作台开 panel / page；Chat 常驻、通用元素上下文、App 托管 DeckCraft 引擎、适配矩阵、下载/签名/回滚 |
| [`guides/USAGE-plugin-spec.md`](guides/USAGE-plugin-spec.md) | 指南 | 已落地 | **插件规范**：manifest / 命名 / 路由 / slash / 卡片 / pi 资源 / CLI / 权限 / 提交自检 |
| [`arch/PLUGIN-notes.md`](arch/PLUGIN-notes.md) | 架构 | 部分落地 | first-party Notes：Source / Page / Citation / Review |
| [`arch/PLUGIN-analytics.md`](arch/PLUGIN-analytics.md) | 架构 | 已落地 | first-party 图表分析：dock 面板 + 对话联动，CSV / 表格 → 18 种图（chartkit 来自 YieldMind） |
| [`arch/ARCH-notes-ux.md`](arch/ARCH-notes-ux.md) | 架构 | 已落地 | Wiki / 笔记界面层 |
| [`arch/ARCH-knowledge.md`](arch/ARCH-knowledge.md) | 架构 | 部分落地 | 知识库：解析 / 索引 / 检索 / 引用 |
| [`arch/ARCH-wiki-retrieval.md`](arch/ARCH-wiki-retrieval.md) | 架构 | 提案 | 检索质量与 SAG2 评估 |
| [`arch/ARCH-sag2-rust.md`](arch/ARCH-sag2-rust.md) | 架构 | 部分落地 | **SAG2 Rust 化**：sidecar 边界、索引/决策接口、分阶段迁移与验收（v3 闸门已过，默认未切） |
| [`arch/EVAL-sag2-rust.md`](arch/EVAL-sag2-rust.md) | 架构 | 部分落地 | **SAG2 Rust 第一阶段报告**：基线数字、影子对比、切主路径建议与未做完项 |
| [`eval/README.md`](eval/README.md) | 架构 | 部分落地 | **检索评测语料与题集**：49 题固定题集、指标口径、v3 闸门结果 |
| [`arch/ARCH-memory.md`](arch/ARCH-memory.md) | 架构 | 部分落地 | 四层记忆 + Dream |
| [`arch/ARCH-persona.md`](arch/ARCH-persona.md) | 架构 | 部分落地 | 人物画像：三层对象 / 证据门控 / 双时态回看 / 热衰减 / 注入预算 |
| [`arch/ARCH-im-gateway.md`](arch/ARCH-im-gateway.md) | 架构 | 部分落地 | 即时通信网关：渠道范围只做飞书，飞书接入路径 / 现状 / 未做 |
| [`arch/ARCH-zhulong-integration.md`](arch/ARCH-zhulong-integration.md) | 架构 | 部分落地 | 视觉解析插件：验证台 UI 改造、三种解析后端与插件设置项 |
| [`arch/ARCH-bot.md`](arch/ARCH-bot.md) | 架构 | 部分落地 | 人格 bot：多 bot 档案、60s tick 与三道闸、回合审计；dispatch / 飞书未做 |
| [`arch/ARCH-bot-borrow-from-orca.md`](arch/ARCH-bot-borrow-from-orca.md) | 架构 | 提案 | ORCA Bot 盘点（14c614651）：静默标记、Items 台账、记忆行模型、只读自查、通知作用域；P0/P1/P2 借鉴清单与第一批范围 |
| [`arch/ARCH-bot-workspace.md`](arch/ARCH-bot-workspace.md) | 架构 | 部分落地 | **工作区交接**：`bot_workspaces` 长期关系、`work_list`、`workspace=<id>` 观察面、原地起 run、交回与删除边界（参照 ORCA bot-work / hand-over） |
| [`arch/ARCH-bot-group.md`](arch/ARCH-bot-group.md) | 架构 | 部分落地 | **群聊路由**：房间 / 成员 / 投递规则、@ 解析（代码与路径不算）、回复接力、共享上下文、未读；对照 ORCA `BotGroup` 的 rooms / remote / mail 差距 |
| [`arch/ARCH-agent-bridge.md`](arch/ARCH-agent-bridge.md) | 架构 | 部分落地 | **为什么不照搬 ORCA CLI**：内置 bot 走主进程工具表；只给受管终端 agent 一条 whoami / note / report 的窄通道，token 绑定 run |
| [`arch/ARCH-office.md`](arch/ARCH-office.md) | 架构 | 部分落地 | 办公室舞台：状态映射 / 交互 / 协作场景边界 |
| [`arch/ARCH-package-size.md`](arch/ARCH-package-size.md) | 架构 | 已落地 | 打包体积与瘦身 |
| [`guides/USAGE-super-agent.md`](guides/USAGE-super-agent.md) | 指南 | 已落地 | Mission 用法 |
| [`guides/USAGE-agent-desktop.md`](guides/USAGE-agent-desktop.md) | 指南 | 已落地 | 桌面操作 MCP（agent-desktop）：安装、权限、开启与隐私边界 |
| [`guides/USAGE-local-signing.md`](guides/USAGE-local-signing.md) | 指南 | 已落地 | 本地自签名：为什么每次重装都要输一次钥匙串密码，以及怎么只问一次（safeStorage / ad-hoc 签名身份） |
| [`DESIGN-SYSTEM.md`](DESIGN-SYSTEM.md) | 指南 | 已落地 | UI 视觉与组件硬规则 |
| [`WADE.md`](WADE.md) | 指南 | 已落地 | WADE 开发流程 |
| [`articles/ARTICLE-zhihu-multi-agent-terminal.md`](articles/ARTICLE-zhihu-multi-agent-terminal.md) | 叙事 | 记录 | 对外文章：多智能体终端 |
| [`articles/ARTICLE-zhihu-super-agent.md`](articles/ARTICLE-zhihu-super-agent.md) | 叙事 | 记录 | 对外文章：Super Agent |
| [`articles/ARTICLE-zhihu-llm-wiki.md`](articles/ARTICLE-zhihu-llm-wiki.md) | 叙事 | 记录 | 对外文章：LLM Wiki 与记忆 |
| [`articles/ARTICLE-zhihu-scenarios.md`](articles/ARTICLE-zhihu-scenarios.md) | 叙事 | 记录 | 对外文章：多智能体工作台的场景 |
| [`articles/ARTICLE-zhihu-bot.md`](articles/ARTICLE-zhihu-bot.md) | 叙事 | 记录 | 对外文章：人格 Bot（Grok Bot / Orca / Rakazo 对照） |
| [`articles/ARTICLE-zhihu-learn-agent.md`](articles/ARTICLE-zhihu-learn-agent.md) | 叙事 | 记录 | 对外文章：从 0 到 1 学 AI Agent 的课程与资源清单 |

## 5.1 单一事实源（同一事实只写一处）

> 这一节是「整合」的判据：任何一条事实，先在表里找到唯一权威；其余文档只能链接、不能复述。
> 复述一旦和权威不一致，`verify:docs` 查不出来——只能靠这张表和 review。

| 事实 | 唯一权威 | 只能链接 / 只读的地方 |
|---|---|---|
| 五件关键技术的**判据 / 缺口 / 优先级** | [`arch/ARCH-key-tech.md`](arch/ARCH-key-tech.md) | `ARCH-benchmark-landscape` / `ARCH-tech-landscape`（只留外部对照）、`articles/`（叙事） |
| 各子系统的**实现边界 / 数据结构 / 未做清单** | 对应的 `arch/ARCH-*.md` | `README.md` 的功能清单、`ARCH-key-tech` 的「现在的实现」列 |
| **解析精度现状**（分层路由 / VLM 兜底 / 每页置信度） | [`arch/ARCH-key-tech.md`](arch/ARCH-key-tech.md) §① 判据 + [`arch/ARCH-knowledge.md`](arch/ARCH-knowledge.md) 代码级边界 | `articles/`（叙事） |
| **记忆四层 / 失效 / 注入 / Dream 语义** | [`arch/ARCH-memory.md`](arch/ARCH-memory.md) | `ARCH-concepts`（只写定义）、`articles/` |
| **人物画像三层 / 双时态 / 热衰减 / 注入** | [`arch/ARCH-persona.md`](arch/ARCH-persona.md) | `ARCH-concepts` 只写定义；`ARCH-bot` 只写 bot 自身字段 |
| **人像建模的外部选型 / 可抄项 / 「不该用」评测** | [`arch/ARCH-persona-landscape.md`](arch/ARCH-persona-landscape.md) | `ARCH-tech-landscape` §5 与 `ARCH-benchmark-landscape` 只留一行链接 |
| **需求状态 / 做到哪了** | 各 `arch/ARCH-*.md` 的**状态头** | `product/GAP-*.md`（快照）、`product/TEST-*`（未执行） |
| **版本号** | [`../README.md`](../README.md) 顶部「当前版本」= `package.json` | `CHANGELOG.md` 记变更，不记当前版本 |
| **变更历史** | [`../CHANGELOG.md`](../CHANGELOG.md) | ARCH 只写「当前状态 + 为什么」，不写流水账 |
| **UI 硬规则** | [`DESIGN-SYSTEM.md`](DESIGN-SYSTEM.md) | `AGENTS.md` 只列红线，细节指向它 |
| **对外叙事** | [`articles/`](articles/) | 数字与结论回 `arch/` 核对；文章不复述实现细节 |

**一致性闸门**：`verify:docs` 只查**形式**（状态头 / 词表 / 内链 / 索引 / 版本号），不查**内容是否过期**。内容过期只能靠三条纪律：

1. 改了某个子系统的代码 → 同一次提交里改它的 ARCH 状态头日期与「未做」清单；
2. 发现两处说法冲突 → 按本节的权威表只改权威那一处，另一处改成链接；
3. `核对` 日期是信号：超过一个月没核对过的 `部分落地` 文档，改它管的东西前先重读。
4. 复核只做了抽样就用「**YYYY-MM-DD 复核**」注明核对了哪几项、哪一项发现问题——不要不改正文只改日期。

## 6. 已知重复与冲突（改之前先看这一节）

| 现象 | 处理方式 |
|---|---|
| `ARCH-persona.md` 与 `ARCH-bot.md` / `ARCH-memory.md` 都提到「人」 | 画像管**观察与推断**（别人的事实、证据、双时态），`ARCH-bot.md` 管**bot 自己的字段**（职责、档位、执行体），`ARCH-memory.md` 管四层与注入预算；人像语义只在 `ARCH-persona` |
| `ARCH-multi-agent-workspace` 与 `ARCH-workbench-execution` 都定义领域对象 | **已合并（2026-11-29）**：对象与不变量归 `ARCH-workbench-execution`（11-24 更新、带 M0–M4 迁移与 I1–I10），`ARCH-multi-agent-workspace` 只留 4+1 视图（进程 / 开发 / 物理 / 场景）与**调度运行时行为**（同 cwd 串行 / 排队原因落库 / 事件驱动 tick / 启动失败结算）。旧的「Run 必须先有 Todo」模型已弃用 |
| `ARCH-knowledge` / `ARCH-wiki-retrieval` / `ARCH-sag2-rust` / `PLUGIN-notes` 四篇都涉及检索 | 分工：`ARCH-knowledge` = 资料侧（解析→索引→引用），`PLUGIN-notes` = 页面侧数据与 API，`ARCH-wiki-retrieval` = 检索质量评估，`ARCH-sag2-rust` = Rust 落地与迁移。**新增检索相关内容按这四条边界归属** |
| `docs/` 与 `resources/wiki/` 是两套语料 | `resources/wiki/*.md` 由 `npm run wiki:publish` 发布到 GitHub Wiki，**不从 `docs/` 生成**。改 `docs/` 不会自动改 Wiki；两者冲突时以 `docs/arch/` 为准 |
| 六篇 ARTICLE 占全部文档近三成 | 刻意保留（对外资产），但**不入库**（`.gitignore` 的 `docs/articles/`，配图同理）；新克隆的仓库里没有这六篇，`verify:docs` 会跳过它们。不要在 `articles/` 里维护实现细节，改实现只改 `arch/` |
| `GAP-*.md` 勾选与 ARCH 状态不一致 | 以 ARCH 状态头为准，见 §4 |
| `ARCH-key-tech` 与 `ARCH-knowledge` 都讲解析 | 判据 / 缺口 / 优先级在 `ARCH-key-tech` §①，代码级实现边界（引擎、分块、引用）在 `ARCH-knowledge`；新增解析内容按这条线归属 |
| `README.md` 的功能清单与 `arch/` 的现状 | README 是用户视角「有什么」，实现边界以 `arch/` 为准；功能下线 / 改名时两边同一次改 |

## 7. 写作规则

**每篇文档第一行必须是状态头**，格式固定（`npm run verify:docs` 会校验）：

```markdown
> 层：架构 · 状态：已落地 · 核对：2026-11-14 · 覆盖：一句话说清这篇管什么
```

- `层` ∈ `需求 / 架构 / 指南 / 叙事`
- `状态` ∈ `已落地 / 部分落地 / 提案 / 记录 / 已取代`
- `核对`：最后一次**对着代码确认**的日期。改了这个子系统的代码，就要改这个日期；没核对过不要动它。
- `覆盖`：一句话，不换行，不出现 ` · `（会破坏解析）。

**内容规则**

1. **写完就写清「明确未做」**。`部分落地` 必须有对应的「未做」清单，否则会被读成 `已落地`。
2. **不写流水账**。「本轮改了什么」属于 `CHANGELOG.md`；ARCH 只写**当前状态 + 为什么是这样**。
3. **不写「待实施」当挡箭牌**。没人认领的写 `提案`，有人做了但没做完的写 `部分落地` + 未做清单。
4. **链接用相对路径**，跨层引用写 `../product/xxx.md`，不要写绝对路径或 `docs/` 前缀（否则移动目录就断）。
5. **新增文档先在本文件 §5 登记**，否则校验失败。
6. **新增一条事实前先查 §5.1**：同一事实已经有权威文档的，只加链接，不复述。复述会制造两份真相，而校验脚本抓不到。

## 8. 校验

```bash
npm run verify:docs
```

检查六件事：每篇（除本地保留目录）有合法状态头、状态词在词表内、文内链接都能解析、每篇都在 §5 索引表登记、`README.md` 的「当前版本」与 `package.json` 一致、**声明「已落地 / 部分落地」的文档里引用的代码路径真实存在**。

> `docs/articles/` 与 `docs/assets/article/` 在 `.gitignore` 里（本地保留、不入库），校验会跳过它们并单独报告篇数——否则别人克隆下来第一个 `verify:docs` 就会红。

**死引用检查的边界**（`scripts/verify-docs.mjs` 顶部的 `CODE_PREFIX` / `HISTORICAL`）：

- 只认本仓库自己的目录（我们的 `src/` 是扁平的，没有 `src/main`、`src/shared`、`src/cli`）。写成 `src/main/bots/...` 这类是**对照 ORCA 源码的路径**，不在此检查（但按 AGENTS.md 要标 `仓库 @ commit`）。
- **只看 `已落地` / `部分落地`** 的文档。`提案` / `记录` / `已取代` 可以引用「计划要建、从未建过」的文件。
- 同一行里有 `已删除 / 已改名 / 已迁移 / 已移出 / 待建 / 拟新 / 规划 / 计划 / 未建 / 示例 / 例如 / 占位` 时跳过——写历史、写计划、写示例时路径本来就可能不存在。
- 通配（`*` `?` `[` `{`）与 `<dlc>` 类占位不检查。
