import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT, path TEXT, desc TEXT, color TEXT, status TEXT, created_at INTEGER, last_opened_at INTEGER, alias TEXT);
-- 需求（第一片 IR → SR → US）：一条一个父节点；正文 / 验收 / 每层字段都在这张表
CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, title TEXT, date TEXT, sections TEXT DEFAULT '[]', created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS requirements (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, key TEXT NOT NULL, level TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL, body TEXT DEFAULT '', status TEXT DEFAULT 'draft', priority TEXT DEFAULT 'P2', owner TEXT DEFAULT '', source TEXT DEFAULT '', requester TEXT DEFAULT '', scope TEXT DEFAULT '', out_of_scope TEXT DEFAULT '', impact TEXT DEFAULT '', role TEXT DEFAULT '', value TEXT DEFAULT '', acceptance TEXT DEFAULT '[]', tags TEXT DEFAULT '[]', created_at INTEGER, updated_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS idx_requirements_key ON requirements(key);
-- 事项台账：遗留事项 / 任务 / 问题（项目页「事项」tab 与项目汇总的「问题与求助」都读它）
CREATE TABLE IF NOT EXISTS project_issues (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, key TEXT NOT NULL, kind TEXT DEFAULT 'issue', title TEXT NOT NULL, body TEXT DEFAULT '', status TEXT DEFAULT 'open', priority TEXT DEFAULT 'P2', owner TEXT, req_id TEXT, notes TEXT DEFAULT '[]', created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_project_issues ON project_issues(project_id, status);
CREATE INDEX IF NOT EXISTS idx_requirements_project ON requirements(project_id, level, status);
CREATE INDEX IF NOT EXISTS idx_requirements_parent ON requirements(parent_id);
-- 横向关联：relates / duplicates / conflicts；父子仍用 requirements.parent_id
CREATE TABLE IF NOT EXISTS requirement_links (id TEXT PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT DEFAULT 'relates', created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_requirement_links_from ON requirement_links(from_id);
CREATE INDEX IF NOT EXISTS idx_requirement_links_to ON requirement_links(to_id);
CREATE TABLE IF NOT EXISTS hosts (id TEXT PRIMARY KEY, name TEXT, kind TEXT, addr TEXT, status TEXT, heartbeat INTEGER, version TEXT, port INTEGER, user TEXT, caps TEXT, last_probe INTEGER, latency_ms INTEGER, max_concurrency INTEGER, default_cwd TEXT, probe_error TEXT);
CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT, host_id TEXT, cli TEXT, cwd TEXT, max_concurrency INTEGER, approval TEXT, color TEXT, skills TEXT, alias TEXT, project_id TEXT, terminal_id TEXT, role TEXT DEFAULT 'worker', instructions TEXT DEFAULT '', max_children INTEGER DEFAULT 4);
CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, key TEXT, title TEXT, desc TEXT, acceptance TEXT, status TEXT, agent_id TEXT, priority TEXT, due TEXT, parent_id TEXT, tags TEXT, subtasks TEXT, blocked_by TEXT, missing_writeback INTEGER, last_run_failed INTEGER, cwd TEXT, created_at INTEGER, updated_at INTEGER, confirmed INTEGER, project_id TEXT, kind TEXT DEFAULT 'task', mission_state TEXT, bot_id TEXT, permission TEXT, requirement_id TEXT);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, todo_id TEXT, thread_id TEXT, agent_id TEXT, status TEXT, trigger TEXT, started_at INTEGER, ended_at INTEGER, cost REAL, tokens INTEGER, error TEXT, parent_run_id TEXT, cwd TEXT, branch TEXT, host_id TEXT, created_at INTEGER, tokens_in INTEGER, tokens_out INTEGER, usage_source TEXT, error_class TEXT, exit_code INTEGER, queue_wait_ms INTEGER, duration_ms INTEGER, queue_reason TEXT, kind TEXT DEFAULT 'worker', delegation_id TEXT, terminal_id TEXT, runtime TEXT, worktree_cleaned INTEGER, acp_session TEXT, result TEXT, result_source TEXT, result_truncated INTEGER, result_at INTEGER);
CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, todo_id TEXT, title TEXT, project_id TEXT, project TEXT, agent_id TEXT, created_at INTEGER, updated_at INTEGER, model TEXT, model_name TEXT, effort TEXT, kind TEXT DEFAULT 'chat', bot_id TEXT);
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, todo_id TEXT, run_id TEXT, role TEXT, kind TEXT, content TEXT, injected INTEGER, created_at INTEGER, thread_id TEXT, delivery TEXT, context TEXT, meta TEXT);
CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, todo_id TEXT, run_id TEXT, kind TEXT, title TEXT, origin TEXT, ref TEXT, deep_link TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, ts INTEGER, type TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS context (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS mission_plans (id TEXT PRIMARY KEY, mission_id TEXT, revision INTEGER, status TEXT, plan TEXT, created_at INTEGER, approved_at INTEGER);
CREATE TABLE IF NOT EXISTS delegations (id TEXT PRIMARY KEY, mission_id TEXT, supervisor_run_id TEXT, child_todo_id TEXT, child_run_id TEXT, agent_id TEXT, plan_step_key TEXT, title TEXT, brief TEXT, acceptance TEXT, status TEXT, result_summary TEXT, artifacts TEXT, branch TEXT, created_at INTEGER, updated_at INTEGER, completed_at INTEGER, bot_id TEXT);
CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, version TEXT, path TEXT, enabled INTEGER, builtin INTEGER, manifest TEXT, permissions TEXT, installed_at INTEGER, last_error TEXT, last_run_at INTEGER);
CREATE TABLE IF NOT EXISTS plugin_kv (plugin_id TEXT, key TEXT, value TEXT, updated_at INTEGER, PRIMARY KEY (plugin_id, key));
CREATE TABLE IF NOT EXISTS todo_links (id TEXT PRIMARY KEY, todo_id TEXT, plugin_id TEXT, kind TEXT, ref TEXT, title TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS scenes (project_id TEXT PRIMARY KEY, text TEXT, config TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS coordination_scenes (id TEXT PRIMARY KEY, name TEXT, project_id TEXT, template TEXT, config TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS terminals (id TEXT PRIMARY KEY, project_id TEXT, todo_id TEXT, run_id TEXT, agent_id TEXT, cwd TEXT, kind TEXT, title TEXT, status TEXT, exit_code INTEGER, output_tail TEXT, created_at INTEGER, ended_at INTEGER, host_id TEXT);
-- 人格 bot：身份（人格卡）/ 策略 / 配额都存在档案里；回合另表，便于按时间查与清理
CREATE TABLE IF NOT EXISTS bots (id TEXT PRIMARY KEY, name TEXT, avatar TEXT, avatar_class TEXT, persona TEXT, capability TEXT, channels TEXT, policy TEXT, budget TEXT, status TEXT, muted_until INTEGER, created_at INTEGER, updated_at INTEGER, skills TEXT, project_id TEXT, host_id TEXT, team TEXT);
CREATE TABLE IF NOT EXISTS bot_turns (id TEXT PRIMARY KEY, bot_id TEXT, channel TEXT, trigger TEXT, input TEXT, injected TEXT, reply TEXT, decision TEXT, reason TEXT, run_id TEXT, cost TEXT, created_at INTEGER, thread_id TEXT, trace TEXT, feedback TEXT, plugin_card TEXT);
-- 群聊（参考 ORCA 的 bot group）：群、成员、消息；replyMode 决定一句话发给谁
CREATE TABLE IF NOT EXISTS bot_groups (id TEXT PRIMARY KEY, name TEXT, reply_mode TEXT, created_at INTEGER, updated_at INTEGER, last_read_at INTEGER, threads TEXT, memo TEXT, reads TEXT, sessions TEXT);
CREATE TABLE IF NOT EXISTS bot_group_members (group_id TEXT, bot_id TEXT, PRIMARY KEY (group_id, bot_id));
CREATE TABLE IF NOT EXISTS bot_group_messages (id TEXT PRIMARY KEY, group_id TEXT, seq INTEGER, author TEXT, bot_id TEXT, bot_name TEXT, text TEXT, decision TEXT, created_at INTEGER, meta TEXT, thread_id TEXT);
CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, bot_id TEXT, kind TEXT, data TEXT, updated_at INTEGER);
-- 日程运行历史：每次到点判定后的结果（fired / quiet / asked / blocked / failed / skipped / waiting / silent），回答「今天怎么没来」
CREATE TABLE IF NOT EXISTS routine_runs (id TEXT PRIMARY KEY, routine_id TEXT, bot_id TEXT, outcome TEXT, reason TEXT, turn_id TEXT, at INTEGER);
-- 记忆自动整理记录：归档了哪几条、释放多少、触发自自动还是手动（可审阅 / 可去记忆页恢复）
CREATE TABLE IF NOT EXISTS bot_tidy_runs (id TEXT PRIMARY KEY, bot_id TEXT, at INTEGER, trigger TEXT, archived TEXT, freed INTEGER, used_before INTEGER, budget INTEGER);
-- 外部事件（v1：GitHub PR / CI）：去重键 + seen，bot 说过一次就不再重复
CREATE TABLE IF NOT EXISTS bot_events (id TEXT PRIMARY KEY, bot_id TEXT, source TEXT, key TEXT, title TEXT, url TEXT, at INTEGER, seen INTEGER);
-- 聊天面的小状态：草稿与阅读位置（key = botId:threadId / group:groupId）
CREATE TABLE IF NOT EXISTS bot_ui (k TEXT PRIMARY KEY, draft TEXT, scroll TEXT, updated_at INTEGER);
-- 人格 / 职责 / 配额的历史：每次改存上一版，恢复 = 生成新一版（不删旧记录）
CREATE TABLE IF NOT EXISTS bot_revisions (id TEXT PRIMARY KEY, bot_id TEXT, at INTEGER, by TEXT, data TEXT);
-- Items（P0-3）：机器人自己的工作台账。显式列名，按 persist() 的整表重写规则落盘。
-- 状态机 planned / working / waiting / needs_you / done / canceled；ask 存 JSON（问题 + 选项）。
CREATE TABLE IF NOT EXISTS bot_items (id TEXT PRIMARY KEY, bot_id TEXT, seq INTEGER, title TEXT, body TEXT, status TEXT, waiting_on TEXT, ask TEXT, snooze_until INTEGER, stale INTEGER, created_at INTEGER, updated_at INTEGER, closed_at INTEGER);
-- 一条 item 可以挂链接：dispatch / pr / url / file（凭据形状的 URL 在写入前被拒收）
CREATE TABLE IF NOT EXISTS bot_item_links (id TEXT PRIMARY KEY, item_id TEXT, kind TEXT, ref TEXT, title TEXT, created_at INTEGER);
-- 一次写只发一条通知：created / status / comment / owner / snooze / link
CREATE TABLE IF NOT EXISTS bot_item_events (id TEXT PRIMARY KEY, item_id TEXT, bot_id TEXT, kind TEXT, text TEXT, author TEXT, at INTEGER);
-- 交给机器人的工作区（项目根 / worktree / 终端目录）：一段长期关系，pty 退出不影响它
CREATE TABLE IF NOT EXISTS bot_workspaces (id TEXT PRIMARY KEY, bot_id TEXT, project_id TEXT, path TEXT, branch TEXT, title TEXT, kind TEXT, terminal_id TEXT, goal TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
-- 群内同事消息：ask_bot / handoff 立即唤醒失败时留一条 pending，等对方下次在该话题开口
CREATE TABLE IF NOT EXISTS bot_peer_mail (id TEXT PRIMARY KEY, from_bot_id TEXT, to_bot_id TEXT, group_id TEXT, thread_id TEXT, kind TEXT, body TEXT, status TEXT, created_at INTEGER, delivered_at INTEGER, answered_at INTEGER, answer_turn_id TEXT);
`;

/** 应用设置默认值。缺失的键一律从这里补齐。 */
export const DEFAULT_SETTINGS = {
  defaultView: "workspace",        // workspace | projects | settings（老的 stats|hosts 由渲染层落到 settings）
  shellStyle: "rail",             // rail | compact | topbar（旧值 orca / zcode 读库时迁移）
  uiLanguage: "zh",               // zh | en（en = 界面语言预览：标题 / 导航 / 页签 / 页头按钮）
  theme: "system",                // system | light | paper | vslight | dark | vsdark | midnight | forest | graphite | monokai | onedark | solarized | dracula
  chatFontSize: 13,               // 11–16
  uiScale: 0,                     // 0 = 自动（跟随屏幕分辨率）；80–150 = 手动固定百分比
  enterToSend: true,
  confirmStop: false,
  defaultAgentId: null,
  maxConcurrentRuns: 0,           // 0 = 不限制
  approvalPolicy: "ask",          // ask | allow | deny
  dshBinary: "",                  // 空 = 用 PATH 里的 dsh
  dshEnv: "",                     // 额外环境变量（KEY=VALUE，每行一条），启动 dsh 时注入
  dshHome: "",
  model: "",
  effort: "",
  assistantModel: "doubao-seed-2.1-turbo", // 小龙走 Ark；只影响小龙
  terminalFontSize: 12,           // 10–18
  terminalScrollback: 5000,       // 1000–50000
  shellPath: "",                  // 空 = $SHELL / powershell
  autoDetectDevServerUrl: true,
  previewHomeUrl: "http://localhost:5173/",
  elementScreenshots: true,
  previewIgnoreCertErrors: false,  // 自签名 https dev server：开了才信任
  previewPermissionSites: "",      // 预览页站点权限 JSON：{ origin: ["media", ...] }
  previewAgentControl: true,
  contextDetail: "standard",      // compact | standard
  knowledgeCloudIndex: false,     // 云端向量索引（Ark embedding）：默认关，关 = 资料一个字节不出网
  imEnabled: false,
  // 飞书自建应用（扫码配置写入；secret 以 enc: 前缀加密）
  imFeishuAppId: "",
  imFeishuAppSecret: "",
  imFeishuBoundAt: 0,
  imFeishuVerificationToken: "",
  imFeishuLastChat: "",
  // 飞书事件接收方式：ws（长连接，推荐）| http（公网回调）
  imFeishuMode: "ws",
  imTelegramToken: "",
  imTelegramAllow: "",
  imWebhookUrl: "",
  imWebhookToken: "",
  imInboundPort: 0,
  imAllowIds: "",
  superAgentEnabled: true,
  maxSupervisorRuns: 1,
  maxMissionChildren: 4,
  missionBudgetMinutes: 30,
  worktreeMode: "auto",           // auto | always | never；项目 Scene 可覆盖
};

const J = (v, d) => { try { return v == null ? d : JSON.parse(v); } catch { return d; } };

export async function openDb(dir, { onTranscript } = {}) {
  // 可选的 L1 索引钩子：消息 / 事件写入时同步给记忆层（主进程传，自检不传）
  // 钩子绝不能让业务写入失败，所以统一包在 try 里
  const indexTranscript = (row) => { try { onTranscript?.(row); } catch { /* 索引失败不影响写入 */ } };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "harness.db");
  // node:sqlite：Electron 内置、零原生依赖，和 knowledge / memory / persona 用同一个引擎
  const db = new DatabaseSync(file);
  // WAL + NORMAL：改动先落 -wal，崩溃可恢复；不再「每次 persist 把整库导出成 Buffer 写盘」
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA synchronous=NORMAL");
  db.exec("PRAGMA busy_timeout=3000");
  db.exec(SCHEMA);

  // 语句缓存：同一批 DELETE / INSERT 每秒可能跑几十次，重复 prepare 是纯开销
  const stmts = new Map();
  const stmt = (sql) => {
    let cached = stmts.get(sql);
    if (!cached) { cached = db.prepare(sql); stmts.set(sql, cached); }
    return cached;
  };
  // node:sqlite 只接受 null / number / bigint / string / Buffer：undefined 与 boolean 先归一化，
  // 否则老状态里少一个字段就会整批写入失败（sql.js 是宽松绑定，不能照搬）
  const bind = (params) => (Array.isArray(params) ? params : []).map((v) => {
    if (v === undefined) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    return v;
  });
  const run = (sql, params = []) => stmt(sql).run(...bind(params));
  const rows = (sql, params = []) => stmt(sql).all(...bind(params));
  for (const sql of [
    "ALTER TABLE runs ADD COLUMN cwd TEXT",
    "ALTER TABLE runs ADD COLUMN thread_id TEXT",
    // run 的 ACP 会话 id：进程退出后可以 session/resume 续上（dsh 的 agentCapabilities.sessionCapabilities.resume）
    "ALTER TABLE runs ADD COLUMN acp_session TEXT",
    "ALTER TABLE runs ADD COLUMN branch TEXT",
    "ALTER TABLE hosts ADD COLUMN port INTEGER",
    "ALTER TABLE hosts ADD COLUMN user TEXT",
    "ALTER TABLE todos ADD COLUMN confirmed INTEGER",
    "ALTER TABLE todos ADD COLUMN project_id TEXT",
    "ALTER TABLE projects ADD COLUMN desc TEXT",
    "ALTER TABLE projects ADD COLUMN color TEXT",
    "ALTER TABLE projects ADD COLUMN status TEXT",
    "ALTER TABLE projects ADD COLUMN created_at INTEGER",
    "ALTER TABLE projects ADD COLUMN last_opened_at INTEGER",
    "ALTER TABLE projects ADD COLUMN alias TEXT",
    "ALTER TABLE projects ADD COLUMN goal TEXT",
    "ALTER TABLE projects ADD COLUMN milestones TEXT",
    // 周报里手写的部分：一句话进展覆盖 / 手工进展 / 手工问题 / 说明覆盖
    "ALTER TABLE projects ADD COLUMN report TEXT",
    // 需求层级裁剪（JSON 数组）：关掉中间层后父子关系按启用层相邻校验
    "ALTER TABLE projects ADD COLUMN requirement_levels TEXT",
    "ALTER TABLE requirements ADD COLUMN plan_start INTEGER",
    "ALTER TABLE requirements ADD COLUMN plan_end INTEGER",
    "ALTER TABLE agents ADD COLUMN alias TEXT",
    "ALTER TABLE agents ADD COLUMN project_id TEXT",
    "ALTER TABLE agents ADD COLUMN terminal_id TEXT",
    "ALTER TABLE messages ADD COLUMN thread_id TEXT",
    "ALTER TABLE threads ADD COLUMN model TEXT",
    "ALTER TABLE threads ADD COLUMN model_name TEXT",
    "ALTER TABLE threads ADD COLUMN effort TEXT",
    // 人格 bot：一条 thread 归一个 bot（todo_id 为空），见 ARCH-chat-thread「bot thread」
    "ALTER TABLE threads ADD COLUMN bot_id TEXT",
    "ALTER TABLE messages ADD COLUMN delivery TEXT",
    "ALTER TABLE messages ADD COLUMN context TEXT",
    // 人格 bot：主动建议落成任务后记 todo_id；建议本身存 proposal（含 dismissed）
    "ALTER TABLE bot_turns ADD COLUMN todo_id TEXT",
    "ALTER TABLE bot_turns ADD COLUMN proposal TEXT",
    // 机器人这一轮用过哪些只读工具（审计用，见 electron/bot/tools.mjs）
    "ALTER TABLE bot_turns ADD COLUMN tools TEXT",
    // 一个 bot 多个会话（ORCA 的 Chats 列表）：回合归到具体那条 thread
    "ALTER TABLE bot_turns ADD COLUMN thread_id TEXT",
    // 长对话摘要（纯函数压缩，24 条以上才生成；只作背景，不是事实来源）
    "ALTER TABLE threads ADD COLUMN digest TEXT",
    // 接管过来的 agent 会话（pi）：thread 记住「这段对话续的是哪个磁盘会话」
    "ALTER TABLE threads ADD COLUMN agent_session TEXT",
    // 纯聊天执行模式（full-access / ask）
    "ALTER TABLE threads ADD COLUMN permission TEXT",
    // bot 绑定执行体：work 档位起 run 时用它当 agent
    "ALTER TABLE bots ADD COLUMN executor_agent_id TEXT",
    // bot 的角色：主管（拆解/分派）/ 员工（接任务）
    "ALTER TABLE bots ADD COLUMN role TEXT",
    // 模型属于 bot（照 rakazo：composer 右下角选一次，写回档案）
    "ALTER TABLE bots ADD COLUMN model TEXT",
    "ALTER TABLE bots ADD COLUMN effort TEXT",
    // 技能包：内置技能的 id 列表（正文在 electron/bot/skills.mjs）
    "ALTER TABLE bots ADD COLUMN skills TEXT",
    // 这个 bot 默认在哪个项目 / 哪台主机上干活（空 = 跟随当前项目 / 执行体所在主机）
    "ALTER TABLE bots ADD COLUMN project_id TEXT",
    "ALTER TABLE bots ADD COLUMN host_id TEXT",
    // 组织：团队名（自由文本；分组/名册先用它，不做权限体系）
    "ALTER TABLE bots ADD COLUMN team TEXT",
    // bot 自己的计划（会话内可续；不是人格/配置，不进 revisions）
    "ALTER TABLE bots ADD COLUMN plan TEXT",
    // 派单链记住「谁派的」：bot 建的任务 / 它派下去的子任务（舞台用它把活挂回机器人）
    "ALTER TABLE todos ADD COLUMN bot_id TEXT",
    // 任务级审批档：ask（缺省）/ full-access；起 run 时转成 dsh 的 DSH_PERMISSION_MODE
    "ALTER TABLE todos ADD COLUMN permission TEXT",
    // 需求派活：任务记住它来自哪条需求（看板 / 计划 / 汇总按它回查）
    "ALTER TABLE todos ADD COLUMN requirement_id TEXT",
    "ALTER TABLE delegations ADD COLUMN bot_id TEXT",
    // 编辑消息后重发：被新版本取代的后续消息打标记（软删除，可追溯）
    "ALTER TABLE messages ADD COLUMN superseded_by TEXT",
    "ALTER TABLE messages ADD COLUMN meta TEXT",
    "ALTER TABLE bot_turns ADD COLUMN trace TEXT",
    // 一轮为什么停（轮数 / 循环 / 预算 / 超时）+ 上下文占用（给 UI 看「它带了多少东西」）
    "ALTER TABLE bot_turns ADD COLUMN stop_reason TEXT",
    "ALTER TABLE bot_turns ADD COLUMN context TEXT",
    // 人对这一轮的评价：up / down / null（改同一轮可覆盖，不叠加）
    "ALTER TABLE bot_turns ADD COLUMN feedback TEXT",
    // 日程建议：模型只出草稿，人点「建日程」后才写 routines
    "ALTER TABLE bot_turns ADD COLUMN routine_proposal TEXT",
    // 群聊交接：这一轮把活交给了谁（审计 + 防双答）
    "ALTER TABLE bot_turns ADD COLUMN handoff TEXT",
    "ALTER TABLE bot_turns ADD COLUMN plugin_card TEXT",
    // 群消息的回合明细：{ turnId, runId, cost, ms } —— 点开能看这一句对应的 run 轨迹
    "ALTER TABLE bot_group_messages ADD COLUMN meta TEXT",
    // 群聊已读到哪：左栏未读点用；和消息 seq 无关（按时间比最新一条）
    "ALTER TABLE bot_groups ADD COLUMN last_read_at INTEGER",
    // 群内多话题：threads = [{id,title,createdAt}]；消息用 thread_id 归到某条话题
    "ALTER TABLE bot_groups ADD COLUMN threads TEXT",
    "ALTER TABLE bot_group_messages ADD COLUMN thread_id TEXT",
    // 群共识：所有成员一起看的短说明（目标 / 约束 / 已定结论）
    "ALTER TABLE bot_groups ADD COLUMN memo TEXT",
    // 按话题的已读时间：{ threadId | main : timestamp }；last_read_at 保留给旧数据 / 群级兼容
    "ALTER TABLE bot_groups ADD COLUMN reads TEXT",
    // 每个「群 + 话题」里，各成员用哪条 bot thread（群会话与 1:1 分开）
    "ALTER TABLE bot_groups ADD COLUMN sessions TEXT",
    // 记忆整理（P1-1）：模型草稿 ops（merge/retire/demote）与撤销时间；老库自动加列
    "ALTER TABLE bot_tidy_runs ADD COLUMN ops TEXT",
    "ALTER TABLE bot_tidy_runs ADD COLUMN undone_at INTEGER",
    // 终端归属主机：远端 shell / 远端 agent 终端重启后仍回到同一台
    "ALTER TABLE terminals ADD COLUMN host_id TEXT",
    // 主机：能力矩阵 / 探测时间 / 负载上限 / 默认远端目录（见 docs/arch/ARCH-hosts-stats.md）
    "ALTER TABLE hosts ADD COLUMN caps TEXT",
    "ALTER TABLE hosts ADD COLUMN last_probe INTEGER",
    "ALTER TABLE hosts ADD COLUMN latency_ms INTEGER",
    "ALTER TABLE hosts ADD COLUMN max_concurrency INTEGER",
    "ALTER TABLE hosts ADD COLUMN default_cwd TEXT",
    "ALTER TABLE hosts ADD COLUMN probe_error TEXT",
    // run：用量 / 耗时 / 排队 / 错误分类（统计页的唯一事实来源）
    "ALTER TABLE runs ADD COLUMN host_id TEXT",
    "ALTER TABLE runs ADD COLUMN created_at INTEGER",
    "ALTER TABLE runs ADD COLUMN tokens_in INTEGER",
    "ALTER TABLE runs ADD COLUMN tokens_out INTEGER",
    "ALTER TABLE runs ADD COLUMN usage_source TEXT",
    "ALTER TABLE runs ADD COLUMN error_class TEXT",
    "ALTER TABLE runs ADD COLUMN exit_code INTEGER",
    "ALTER TABLE runs ADD COLUMN queue_wait_ms INTEGER",
    "ALTER TABLE runs ADD COLUMN duration_ms INTEGER",
    "ALTER TABLE runs ADD COLUMN queue_reason TEXT",
    // Super Agent / Mission（见 docs/arch/ARCH-super-agent.md）
    "ALTER TABLE agents ADD COLUMN role TEXT DEFAULT 'worker'",
    "ALTER TABLE agents ADD COLUMN instructions TEXT DEFAULT ''",
    "ALTER TABLE agents ADD COLUMN max_children INTEGER DEFAULT 4",
    "ALTER TABLE threads ADD COLUMN kind TEXT DEFAULT 'chat'",
    "ALTER TABLE todos ADD COLUMN kind TEXT DEFAULT 'task'",
    "ALTER TABLE todos ADD COLUMN mission_state TEXT",
    "ALTER TABLE runs ADD COLUMN kind TEXT DEFAULT 'worker'",
    "ALTER TABLE runs ADD COLUMN delegation_id TEXT",
    // 终端启动的 Agent 也要进 TODO / 统计，用 terminal_id 回连 pty
    "ALTER TABLE runs ADD COLUMN terminal_id TEXT",
    "ALTER TABLE runs ADD COLUMN runtime TEXT",
    "ALTER TABLE runs ADD COLUMN worktree_cleaned INTEGER",
    // 一次运行的「产出」：可读正文 + 它从哪来（ACP 文本 / pty 尾巴 / 报错）。
    // 只存在内存里的话，重启后「这次跑出了什么」就没了（见 ARCH-terminal-ux §7）。
    "ALTER TABLE runs ADD COLUMN result TEXT",
    "ALTER TABLE runs ADD COLUMN result_source TEXT",
    "ALTER TABLE runs ADD COLUMN result_truncated INTEGER",
    "ALTER TABLE runs ADD COLUMN result_at INTEGER",
    // 修复历史错位：bot_turns 的 todo_id 曾被写成 cost 的 JSON（{}），这类行其余字段也已错位，
    // 无法可靠还原，直接丢弃（回合审计上限 300 条，下一次 persist 会写回正序）
    "DELETE FROM bot_turns WHERE todo_id LIKE {%",
    // 修复历史错位：老库的 threads 物理列序是 …bot_id, kind，位置插入把两列写反；
    // 特征 = kind 里装的是 bot id、bot_id 里装的是 chat/mission/bot 或为 NULL
    "UPDATE threads SET bot_id = CASE WHEN kind LIKE bot-% THEN kind ELSE NULL END, kind = COALESCE(bot_id, (CASE WHEN kind LIKE bot-% THEN bot ELSE chat END)) WHERE (kind IS NULL OR kind LIKE bot-%) AND (bot_id IS NULL OR bot_id IN (chat,mission,bot))",
  ]) { try { run(sql); } catch { /* exists */ } }

  // 独立收件箱已移除；旧版本数据库里的 inbox 表一并清理，避免遗留死数据。
  try { run("DROP TABLE IF EXISTS inbox"); } catch { /* ignore */ }

  const state = {
    hosts: [], projects: [], agents: [], todos: [], runs: [], threads: [], messages: [],
    artifacts: [], events: [], context: {}, seq: 0, activeProjectId: null,
    requirements: [], requirementLinks: [], issues: [],
    missionPlans: [], delegations: [],
    plugins: [], pluginKv: [], todoLinks: [], scenes: [], coordinationScenes: [], terminals: [],
    settings: { ...DEFAULT_SETTINGS },
  };

  // 老库没有 probes/caps：一律回落成空值，页面显示「未探测」而不是假的 0
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  state.hosts = rows("SELECT * FROM hosts").map((r) => ({
    id: r.id, name: r.name, kind: r.kind, addr: r.addr, status: r.status, heartbeat: r.heartbeat || 0,
    version: r.version || "—", port: r.port || 22, user: r.user || "",
    caps: J(r.caps, []), lastProbe: num(r.last_probe), latencyMs: num(r.latency_ms),
    maxConcurrency: num(r.max_concurrency) || 0, defaultCwd: r.default_cwd || "", probeError: r.probe_error || null,
  }));
  state.projects = rows("SELECT * FROM projects").map((r) => ({
    id: r.id, name: r.name, path: r.path, desc: r.desc || "", color: r.color || "slate",
    status: r.status || "in_progress", createdAt: r.created_at || Date.now(), lastOpenedAt: r.last_opened_at || r.created_at || 0,
    alias: r.alias || "",
    goal: r.goal || "",
    milestones: J(r.milestones, []),
    report: J(r.report, null) || undefined,
    requirementLevels: Array.isArray(J(r.requirement_levels, null)) ? J(r.requirement_levels, null) : undefined,
  }));
  state.meetings = rows("SELECT * FROM meetings ORDER BY updated_at DESC").map((r) => ({
    id: r.id, title: r.title || "会议", date: r.date || "",
    sections: J(r.sections, []),
    createdAt: r.created_at || 0, updatedAt: r.updated_at || 0,
  }));
  state.requirements = rows("SELECT * FROM requirements").map((r) => ({
    id: r.id, projectId: r.project_id, key: r.key, level: r.level,
    parentId: r.parent_id || null, title: r.title || "", body: r.body || "",
    status: r.status || "draft", priority: r.priority || "P2", owner: r.owner || "",
    source: r.source || "", requester: r.requester || "",
    scope: r.scope || "", outOfScope: r.out_of_scope || "", impact: r.impact || "",
    role: r.role || "", value: r.value || "",
    acceptance: J(r.acceptance, []), tags: J(r.tags, []),
    planStart: r.plan_start || null, planEnd: r.plan_end || null,
    createdAt: r.created_at || Date.now(), updatedAt: r.updated_at || r.created_at || Date.now(),
  }));
  state.issues = rows("SELECT * FROM project_issues ORDER BY updated_at DESC").map((r) => ({
    id: r.id, projectId: r.project_id, key: r.key, kind: r.kind || "issue",
    title: r.title || "", body: r.body || "", status: r.status || "open", priority: r.priority || "P2",
    owner: r.owner || null, reqId: r.req_id || null, notes: J(r.notes, []),
    createdAt: r.created_at || 0, updatedAt: r.updated_at || r.created_at || 0,
  }));
  state.requirementLinks = rows("SELECT * FROM requirement_links").map((r) => ({
    id: r.id, fromId: r.from_id, toId: r.to_id, kind: r.kind || "relates", createdAt: r.created_at || 0,
  }));
  state.agents = rows("SELECT * FROM agents").map((r) => ({
    id: r.id, name: r.name, hostId: r.host_id, cli: r.cli, cwd: r.cwd, max: r.max_concurrency,
    approval: r.approval, color: r.color, skills: J(r.skills, []), alias: r.alias || "",
    projectId: r.project_id || "", terminalId: r.terminal_id || "",
    role: r.role || "worker", instructions: r.instructions || "", maxChildren: r.max_children ?? 4,
  }));
  state.todos = rows("SELECT * FROM todos").map((r) => ({
    id: r.id, key: r.key, title: r.title, desc: r.desc || "", acceptance: J(r.acceptance, []), status: r.status,
    agentId: r.agent_id || null, priority: r.priority, due: r.due, parentId: r.parent_id || null,
    tags: J(r.tags, []), subtasks: J(r.subtasks, []), blockedBy: J(r.blocked_by, []),
    missingWriteback: !!r.missing_writeback, lastRunFailed: !!r.last_run_failed, confirmed: !!r.confirmed,
    cwd: r.cwd || "", projectId: r.project_id || null, createdAt: r.created_at, updatedAt: r.updated_at,
    kind: r.kind || "task", missionState: r.mission_state || null, botId: r.bot_id || null,
    permission: r.permission === "full-access" ? "full-access" : undefined,
    requirementId: r.requirement_id || null,
  }));
  state.runs = rows("SELECT * FROM runs").map((r) => ({
    id: r.id, todoId: r.todo_id, threadId: r.thread_id || null, agentId: r.agent_id, status: r.status, trigger: r.trigger,
    startedAt: r.started_at, endedAt: r.ended_at, cost: r.cost || 0, tokens: num(r.tokens),
    error: r.error || null, parentRunId: r.parent_run_id || null, cwd: r.cwd || "", branch: r.branch || null,
    hostId: r.host_id || null, createdAt: num(r.created_at) || r.started_at || null,
    tokensIn: num(r.tokens_in), tokensOut: num(r.tokens_out), usageSource: r.usage_source || "unknown",
    errorClass: r.error_class || null, exitCode: num(r.exit_code),
    queueWaitMs: num(r.queue_wait_ms), durationMs: num(r.duration_ms), queueReason: r.queue_reason || null,
    kind: r.kind || "worker", delegationId: r.delegation_id || null, terminalId: r.terminal_id || null,
    runtime: r.runtime || null, worktreeCleaned: !!r.worktree_cleaned,
    acpSession: r.acp_session || null,
    result: r.result || null, resultSource: r.result_source || null,
    resultTruncated: !!r.result_truncated, resultAt: num(r.result_at),
  }));
  state.threads = rows("SELECT * FROM threads").map((r) => ({
    id: r.id, todoId: r.todo_id || null, title: r.title || "", projectId: r.project_id || null,
    project: r.project || "", agentId: r.agent_id || null,
    model: r.model || "", modelName: r.model_name || "", effort: r.effort || "",
    kind: r.kind || "chat", botId: r.bot_id || null, digest: r.digest || "",
    agentSession: J(r.agent_session, null),
    permission: r.permission === "full-access" ? "full-access" : (r.permission === "ask" ? "ask" : undefined),
    createdAt: r.created_at || Date.now(), updatedAt: r.updated_at || r.created_at || Date.now(),
  }));
  state.messages = rows("SELECT * FROM messages").map((r) => ({
    id: r.id, threadId: r.thread_id || null, todoId: r.todo_id || null, runId: r.run_id || null,
    role: r.role, kind: r.kind, content: r.content, injected: !!r.injected,
    delivery: r.delivery || undefined, context: J(r.context, null), meta: J(r.meta, null), createdAt: r.created_at,
    supersededBy: r.superseded_by || null,
  }));
  state.artifacts = rows("SELECT * FROM artifacts").map((r) => ({ id: r.id, todoId: r.todo_id, runId: r.run_id, kind: r.kind, title: r.title, origin: r.origin, ref: r.ref, deepLink: r.deep_link, createdAt: r.created_at }));
  state.events = rows("SELECT * FROM events").map((r) => ({ id: r.id, ts: r.ts, type: r.type, text: r.text }));
  state.missionPlans = rows("SELECT * FROM mission_plans").map((r) => ({
    id: r.id, missionId: r.mission_id, revision: r.revision || 1, status: r.status || "draft",
    plan: J(r.plan, {}), createdAt: r.created_at || Date.now(), approvedAt: r.approved_at || null,
  }));
  state.delegations = rows("SELECT * FROM delegations").map((r) => ({
    id: r.id, missionId: r.mission_id, supervisorRunId: r.supervisor_run_id,
    childTodoId: r.child_todo_id, childRunId: r.child_run_id || null, agentId: r.agent_id,
    planStepKey: r.plan_step_key || "", title: r.title, brief: r.brief || "",
    acceptance: J(r.acceptance, []), status: r.status || "proposed",
    resultSummary: r.result_summary || "", artifacts: J(r.artifacts, []), branch: r.branch || null,
    createdAt: r.created_at || Date.now(), updatedAt: r.updated_at || Date.now(), completedAt: r.completed_at || null,
    botId: r.bot_id || null,
  }));
  state.plugins = rows("SELECT * FROM plugins").map((r) => ({
    id: r.id, version: r.version || "", path: r.path || "", enabled: !!r.enabled, builtin: !!r.builtin,
    manifest: J(r.manifest, {}), permissions: J(r.permissions, []),
    installedAt: r.installed_at || 0, lastError: r.last_error || null, lastRunAt: r.last_run_at || null,
  }));
  state.pluginKv = rows("SELECT * FROM plugin_kv").map((r) => ({
    pluginId: r.plugin_id, key: r.key, value: J(r.value, null), updatedAt: r.updated_at || 0,
  }));
  state.todoLinks = rows("SELECT * FROM todo_links").map((r) => ({
    id: r.id, todoId: r.todo_id, pluginId: r.plugin_id, kind: r.kind, ref: r.ref, title: r.title || "", createdAt: r.created_at || 0,
  }));
  state.bots = rows("SELECT * FROM bots").map((r) => ({
    id: r.id, name: r.name, avatar: r.avatar || "", avatarClass: r.avatar_class || "a",
    persona: J(r.persona, {}), capability: r.capability || "read",
    role: r.role === "supervisor" ? "supervisor" : "worker",
    executorAgentId: r.executor_agent_id || null,
    model: r.model || "", effort: r.effort || "", skills: J(r.skills, []),
    projectId: r.project_id || null, hostId: r.host_id || null, team: r.team || "", plan: J(r.plan, null),
    channels: J(r.channels, ["local"]), policy: J(r.policy, {}), budget: J(r.budget, {}),
    status: r.status || "active", mutedUntil: r.muted_until || 0,
    createdAt: r.created_at || 0, updatedAt: r.updated_at || 0,
  }));
  state.botRevisions = rows("SELECT * FROM bot_revisions ORDER BY at DESC LIMIT 500").map((r) => ({
    id: r.id, botId: r.bot_id, at: r.at || 0, by: r.by || "owner", data: J(r.data, {}),
  }));
  state.botGroups = rows("SELECT * FROM bot_groups").map((r) => ({
    id: r.id, name: r.name || "群聊", replyMode: J(r.reply_mode, { kind: "mentions" }),
    memberIds: rows("SELECT bot_id FROM bot_group_members WHERE group_id=?", [r.id]).map((x) => x.bot_id),
    createdAt: r.created_at || 0, updatedAt: r.updated_at || 0, lastReadAt: r.last_read_at || 0,
    threads: J(r.threads, []), memo: r.memo || "", reads: J(r.reads, {}), sessions: J(r.sessions, {}),
  }));
  state.botGroupMessages = rows("SELECT * FROM bot_group_messages ORDER BY seq").map((r) => ({
    id: r.id, groupId: r.group_id, seq: r.seq || 0, author: r.author === "owner" ? "owner" : "bot",
    botId: r.bot_id || null, botName: r.bot_name || "", text: r.text || "",
    decision: r.decision || "answered", createdAt: r.created_at || 0,
    threadId: r.thread_id || null, meta: J(r.meta, null),
  }));
  state.botUi = Object.fromEntries(rows("SELECT * FROM bot_ui").map((r) => [r.k, {
    draft: r.draft || "", scroll: J(r.scroll, null), updatedAt: r.updated_at || 0,
  }]));
  state.botTurns = rows("SELECT * FROM bot_turns ORDER BY created_at DESC LIMIT 300").map((r) => ({
    id: r.id, botId: r.bot_id, channel: r.channel || "local",
    trigger: J(r.trigger, {}), input: r.input || "", injected: J(r.injected, []),
    reply: r.reply || "", decision: r.decision || "silent", reason: r.reason || "",
    runId: r.run_id || null, todoId: r.todo_id || null, proposal: J(r.proposal, null), tools: J(r.tools, []), trace: J(r.trace, []),
    threadId: r.thread_id || null, stopReason: r.stop_reason || "", context: J(r.context, {}), routineProposal: J(r.routine_proposal, null), handoff: J(r.handoff, null),
    cost: J(r.cost, {}), feedback: r.feedback || null, createdAt: r.created_at || 0,
    pluginCard: J(r.plugin_card, null),
  })).reverse();
  state.botItems = rows("SELECT * FROM bot_items ORDER BY created_at").map((r) => ({
    id: r.id, botId: r.bot_id, seq: r.seq || 0, title: r.title || "", body: r.body || "",
    status: r.status || "planned", waitingOn: r.waiting_on || "", ask: J(r.ask, null),
    snoozeUntil: r.snooze_until || 0, stale: r.stale || 0,
    createdAt: r.created_at || 0, updatedAt: r.updated_at || r.created_at || 0, closedAt: r.closed_at || 0,
  }));
  state.botItemLinks = rows("SELECT * FROM bot_item_links ORDER BY created_at").map((r) => ({
    id: r.id, itemId: r.item_id, kind: r.kind || "url", ref: r.ref || "", title: r.title || "", createdAt: r.created_at || 0,
  }));
  state.botItemEvents = rows("SELECT * FROM bot_item_events ORDER BY at DESC, rowid DESC LIMIT 2000").map((r) => ({
    id: r.id, itemId: r.item_id, botId: r.bot_id || "", kind: r.kind || "comment",
    text: r.text || "", author: r.author || "bot", at: r.at || 0,
  })).reverse();
  state.botEvents = rows("SELECT * FROM bot_events ORDER BY at DESC LIMIT 500").map((r) => ({
    id: r.id, botId: r.bot_id, source: r.source || "github", key: r.key || "",
    title: r.title || "", url: r.url || "", at: r.at || 0, seen: !!r.seen,
  }));
  state.botWorkspaces = rows("SELECT * FROM bot_workspaces ORDER BY created_at").map((r) => ({
    id: r.id, botId: r.bot_id, projectId: r.project_id || null, path: r.path || "",
    branch: r.branch || "", title: r.title || "", kind: r.kind || "worktree",
    terminalId: r.terminal_id || null, goal: r.goal || "", status: r.status || "open",
    createdAt: r.created_at || 0, updatedAt: r.updated_at || 0,
  }));
  state.botPeerMails = rows("SELECT * FROM bot_peer_mail ORDER BY created_at DESC LIMIT 500").map((r) => ({
    id: r.id, fromBotId: r.from_bot_id, toBotId: r.to_bot_id, groupId: r.group_id || "",
    threadId: r.thread_id || null, kind: r.kind || "question", body: r.body || "",
    status: r.status || "pending", createdAt: r.created_at || 0,
    deliveredAt: r.delivered_at || null, answeredAt: r.answered_at || null, answerTurnId: r.answer_turn_id || null,
  })).reverse();
  state.routines = rows("SELECT * FROM routines").map((r) => {
    const data = J(r.data, {});
    return { ...data, id: r.id, botId: r.bot_id || "", kind: r.kind || data.kind || "daily", updatedAt: data.updatedAt || r.updated_at || 0 };
  });
  state.routineRuns = rows("SELECT * FROM routine_runs ORDER BY at DESC, rowid DESC LIMIT 5000").map((r) => ({
    id: r.id, routineId: r.routine_id || "", botId: r.bot_id || "", outcome: r.outcome || "fired",
    reason: r.reason || "", turnId: r.turn_id || null, at: r.at || 0,
  })).reverse();
  state.botTidyRuns = rows("SELECT * FROM bot_tidy_runs ORDER BY at DESC, rowid DESC LIMIT 1000").map((r) => ({
    id: r.id, botId: r.bot_id || "", at: r.at || 0, trigger: r.trigger || "auto",
    archived: J(r.archived, []), ops: J(r.ops, []), freed: r.freed || 0,
    usedBefore: r.used_before || 0, budget: r.budget || 0, undoneAt: r.undone_at || 0,
  })).reverse();
  state.scenes = rows("SELECT * FROM scenes").map((r) => ({
    projectId: r.project_id, text: r.text || "", config: J(r.config, {}), updatedAt: r.updated_at || 0,
  }));
  state.coordinationScenes = rows("SELECT * FROM coordination_scenes").map((r) => ({
    id: r.id, name: r.name || "场景", projectId: r.project_id || null,
    template: r.template || "office", config: J(r.config, {}),
    createdAt: r.created_at || Date.now(), updatedAt: r.updated_at || Date.now(),
  }));
  state.terminals = rows("SELECT * FROM terminals").map((r) => ({
    id: r.id, projectId: r.project_id || null, todoId: r.todo_id || null, runId: r.run_id || null,
    agentId: r.agent_id || null, hostId: r.host_id || null, cwd: r.cwd || "", kind: r.kind || "shell", title: r.title || "",
    // pty 随进程退出而消失：历史记录不能继续显示 running
    status: r.status === "running" ? "detached" : (r.status || "detached"),
    exitCode: num(r.exit_code), tail: r.output_tail || "",
    createdAt: r.created_at || 0, endedAt: r.ended_at || null,
  }));
  state.context = rows("SELECT * FROM context").map((r) => ({ k: r.k, v: J(r.v, null) })).find((x) => x.k === "current")?.v || {};
  state.settings = { ...DEFAULT_SETTINGS, ...J(rows("SELECT v FROM settings WHERE k='app'")[0]?.v, {}) };
  // 外壳改名迁移：orca → compact、zcode → topbar
  if (state.settings.shellStyle === "orca") state.settings.shellStyle = "compact";
  else if (state.settings.shellStyle === "zcode") state.settings.shellStyle = "topbar";
  state.seq = Number(rows("SELECT v FROM meta WHERE k='seq'")[0]?.v || 100);
  state.projectPath = rows("SELECT v FROM meta WHERE k='projectPath'")[0]?.v || "";
  state.projectId = rows("SELECT v FROM meta WHERE k='projectId'")[0]?.v || "";
  state.activeProjectId = rows("SELECT v FROM meta WHERE k='activeProjectId'")[0]?.v || null;
  state.chatScopeMigrated = rows("SELECT v FROM meta WHERE k='chatScopeMigrated'")[0]?.v === "1";
  state.piOrderRepaired = rows("SELECT v FROM meta WHERE k='piOrderRepaired'")[0]?.v === "1";
  if (!state.projects.length && state.projectPath) {
    state.projects.push({ id: "p-local", name: state.projectPath.split("/").filter(Boolean).slice(-1)[0] || "project", path: state.projectPath, desc: "", color: "teal", status: "in_progress", createdAt: Date.now(), lastOpenedAt: Date.now() });
    state.projectId = "p-local";
    state.activeProjectId = "p-local";
  }

  // ── thread migration ────────────────────────────────────────────────
  // 每个 todo 必须有 thread；旧消息按 todo_id 回填 thread_id。
  let migrated = false;
  const threadByTodo = () => new Map(state.threads.filter((t) => t.todoId).map((t) => [t.todoId, t]));
  let map = threadByTodo();
  for (const todo of state.todos) {
    if (map.has(todo.id)) continue;
    const thread = {
      id: `th${++state.seq}`, todoId: todo.id, title: todo.title,
      projectId: todo.projectId || null, project: todo.cwd || "",
      agentId: todo.agentId || null, model: "", modelName: "", effort: "",
      createdAt: todo.createdAt || Date.now(), updatedAt: Date.now(),
    };
    state.threads.push(thread);
    map.set(todo.id, thread);
    migrated = true;
  }
  map = threadByTodo();
  for (const msg of state.messages) {
    if (msg.threadId) continue;
    const thread = msg.todoId ? map.get(msg.todoId) : null;
    if (thread) { msg.threadId = thread.id; migrated = true; }
  }
  state.messages = state.messages.filter((m) => m.threadId);

  // 修复历史 pi-rpc 消息顺序：旧版在 message_start 就建了空的正文占位，导致
  // 正文排在它自己的思考前面（用户看到「回复 → 已深度思考」）或留下空 agent 气泡。
  // 只在首次升级时整理一次，之后按新的事件顺序落库。
  if (!state.piOrderRepaired) {
    const piRunIds = new Set(state.runs.filter((r) => r.runtime === "pi-rpc").map((r) => r.id));
    const isPi = (m) => Boolean(m.runId && piRunIds.has(m.runId));
    const cleaned = state.messages.filter((m) => !(isPi(m) && m.role === "agent" && m.kind === "text" && !String(m.content || "").trim()));
    const ordered = [];
    for (let i = 0; i < cleaned.length; i++) {
      const m = cleaned[i];
      const next = cleaned[i + 1];
      if (isPi(m) && m.role === "agent" && m.kind === "text" && next && next.runId === m.runId && next.role === "agent" && next.kind === "thought") {
        // 旧占位正文应排在思考之后；同步校正 createdAt，TUI 这类按时间排序的视图也跟着一致
        if ((m.createdAt || 0) <= (next.createdAt || 0)) m.createdAt = (next.createdAt || 0) + 1;
        ordered.push(next, m);
        i += 1;
        continue;
      }
      ordered.push(m);
    }
    state.messages = ordered;
    state.piOrderRepaired = true;
    migrated = true;
  }

  let timer = null;
  let closed = false;
  const writeNow = () => {
    if (closed) return;
    db.exec("BEGIN IMMEDIATE");
    try {
    for (const t of ["hosts", "projects", "requirements", "meetings", "project_issues", "requirement_links", "agents", "todos", "runs", "threads", "messages", "artifacts", "events", "mission_plans", "delegations", "plugins", "plugin_kv", "todo_links", "scenes", "coordination_scenes", "terminals", "context", "settings", "meta", "bots", "bot_turns", "routines", "bot_events", "bot_groups", "bot_group_members", "bot_group_messages", "bot_revisions", "bot_items", "bot_item_links", "bot_item_events", "bot_workspaces", "bot_peer_mail", "routine_runs", "bot_tidy_runs"]) run(`DELETE FROM ${t}`);
    for (const h of state.hosts) run(
      "INSERT INTO hosts (id,name,kind,addr,status,heartbeat,version,port,user,caps,last_probe,latency_ms,max_concurrency,default_cwd,probe_error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [h.id, h.name, h.kind, h.addr, h.status, h.heartbeat || 0, h.version || "—", h.port || 22, h.user || "",
        JSON.stringify(h.caps || []), h.lastProbe ?? null, h.latencyMs ?? null, h.maxConcurrency || 0, h.defaultCwd || "", h.probeError ?? null],
    );
    for (const p of state.projects) run(
      "INSERT INTO projects (id,name,path,desc,color,status,created_at,last_opened_at,alias,goal,milestones,report,requirement_levels) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [p.id, p.name, p.path, p.desc || "", p.color || "slate", p.status || "in_progress", p.createdAt || Date.now(), p.lastOpenedAt || 0, p.alias || "", p.goal || "", JSON.stringify(p.milestones || []), p.report ? JSON.stringify(p.report) : null, p.requirementLevels?.length ? JSON.stringify(p.requirementLevels) : null]);
    for (const l of state.requirementLinks || []) run(
      "INSERT INTO requirement_links (id,from_id,to_id,kind,created_at) VALUES (?,?,?,?,?)",
      [l.id, l.fromId, l.toId, l.kind || "relates", l.createdAt || Date.now()],
    );
    for (const m of state.meetings || []) run(
      "INSERT INTO meetings (id,title,date,sections,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      [m.id, m.title || "会议", m.date || "", JSON.stringify(m.sections || []), m.createdAt || Date.now(), m.updatedAt || Date.now()]);
    for (const r of state.requirements || []) run(
      "INSERT INTO requirements (id,project_id,key,level,parent_id,title,body,status,priority,owner,source,requester,scope,out_of_scope,impact,role,value,acceptance,tags,created_at,updated_at,plan_start,plan_end) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [r.id, r.projectId, r.key, r.level, r.parentId || null, r.title || "", r.body || "",
        r.status || "draft", r.priority || "P2", r.owner || "", r.source || "", r.requester || "",
        r.scope || "", r.outOfScope || "", r.impact || "", r.role || "", r.value || "",
        JSON.stringify(r.acceptance || []), JSON.stringify(r.tags || []),
        r.createdAt || Date.now(), r.updatedAt || Date.now(),
        r.planStart || null, r.planEnd || null],
    );
    for (const it of state.issues || []) run(
      "INSERT INTO project_issues (id,project_id,key,kind,title,body,status,priority,owner,req_id,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [it.id, it.projectId, it.key, it.kind || "issue", it.title || "", it.body || "",
        it.status || "open", it.priority || "P2", it.owner || null, it.reqId || null,
        JSON.stringify(it.notes || []), it.createdAt || Date.now(), it.updatedAt || Date.now()],
    );
    for (const a of state.agents) run("INSERT INTO agents VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [a.id, a.name, a.hostId, a.cli, a.cwd, a.max, a.approval, a.color, JSON.stringify(a.skills || []), a.alias || "", a.projectId || "", a.terminalId || "", a.role || "worker", a.instructions || "", a.maxChildren ?? 4]);
    for (const t of state.todos) run(
      "INSERT INTO todos (id,key,title,desc,acceptance,status,agent_id,priority,due,parent_id,tags,subtasks,blocked_by,missing_writeback,last_run_failed,cwd,created_at,updated_at,confirmed,project_id,kind,mission_state,bot_id,permission,requirement_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [t.id, t.key, t.title, t.desc || "", JSON.stringify(t.acceptance || []), t.status, t.agentId || null, t.priority, t.due || "", t.parentId || null, JSON.stringify(t.tags || []), JSON.stringify(t.subtasks || []), JSON.stringify(t.blockedBy || []), t.missingWriteback ? 1 : 0, t.lastRunFailed ? 1 : 0, t.cwd || "", t.createdAt || Date.now(), t.updatedAt || Date.now(), t.confirmed ? 1 : 0, t.projectId || null, t.kind || "task", t.missionState || null, t.botId || null, t.permission || null, t.requirementId || null],
    );
    for (const r of state.runs) run(
      "INSERT INTO runs (id,todo_id,thread_id,agent_id,status,trigger,started_at,ended_at,cost,tokens,error,parent_run_id,cwd,branch,host_id,created_at,tokens_in,tokens_out,usage_source,error_class,exit_code,queue_wait_ms,duration_ms,queue_reason,kind,delegation_id,terminal_id,runtime,worktree_cleaned,acp_session,result,result_source,result_truncated,result_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [r.id, r.todoId, r.threadId || null, r.agentId, r.status, r.trigger || "assign", r.startedAt || null, r.endedAt || null, r.cost || 0,
        r.tokens ?? null, r.error || null, r.parentRunId || null, r.cwd || "", r.branch || null, r.hostId || null,
        r.createdAt || null, r.tokensIn ?? null, r.tokensOut ?? null, r.usageSource || "unknown", r.errorClass || null,
        r.exitCode ?? null, r.queueWaitMs ?? null, r.durationMs ?? null, r.queueReason || null,
        r.kind || "worker", r.delegationId || null, r.terminalId || null, r.runtime || null, r.worktreeCleaned ? 1 : 0,
        r.acpSession || null, r.result || null, r.resultSource || null, r.resultTruncated ? 1 : 0, r.resultAt ?? null],
    );
    // 显式列名：老库经 ALTER 追加过 kind / bot_id，物理列序与新建库不同，位置插入会把两列写反
    for (const t of state.threads) run(
      "INSERT INTO threads (id,todo_id,title,project_id,project,agent_id,created_at,updated_at,model,model_name,effort,kind,bot_id,digest,agent_session,permission) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [t.id, t.todoId || null, t.title || "", t.projectId || null, t.project || "", t.agentId || null,
        t.createdAt || Date.now(), t.updatedAt || Date.now(), t.model || null, t.modelName || null, t.effort || null,
        t.kind || "chat", t.botId || null, t.digest || "", t.agentSession ? JSON.stringify(t.agentSession) : null, t.permission || null],
    );
    for (const m of state.messages) run("INSERT INTO messages (id,todo_id,run_id,role,kind,content,injected,created_at,thread_id,delivery,context,superseded_by,meta) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", [m.id, m.todoId || null, m.runId || null, m.role, m.kind || "text", m.content, m.injected ? 1 : 0, m.createdAt, m.threadId || null, m.delivery || null, m.context ? JSON.stringify(m.context) : null, m.supersededBy || null, m.meta ? JSON.stringify(m.meta) : null]);
    for (const a of state.artifacts) run("INSERT INTO artifacts VALUES (?,?,?,?,?,?,?,?,?)", [a.id, a.todoId, a.runId, a.kind, a.title, a.origin, a.ref, a.deepLink, a.createdAt || Date.now()]);
    for (const e of state.events) run("INSERT INTO events VALUES (?,?,?,?)", [e.id, e.ts, e.type, e.text]);
    for (const p of state.missionPlans || []) run("INSERT INTO mission_plans VALUES (?,?,?,?,?,?,?)", [p.id, p.missionId, p.revision || 1, p.status || "draft", JSON.stringify(p.plan || {}), p.createdAt || Date.now(), p.approvedAt || null]);
    for (const d of state.delegations || []) run("INSERT INTO delegations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [d.id, d.missionId, d.supervisorRunId, d.childTodoId, d.childRunId || null, d.agentId, d.planStepKey || "", d.title, d.brief || "", JSON.stringify(d.acceptance || []), d.status || "proposed", d.resultSummary || "", JSON.stringify(d.artifacts || []), d.branch || null, d.createdAt || Date.now(), d.updatedAt || Date.now(), d.completedAt || null, d.botId || null]);
    for (const p of state.plugins || []) run("INSERT INTO plugins VALUES (?,?,?,?,?,?,?,?,?,?)", [p.id, p.version || "", p.path || "", p.enabled ? 1 : 0, p.builtin ? 1 : 0, JSON.stringify(p.manifest || {}), JSON.stringify(p.permissions || []), p.installedAt || 0, p.lastError || null, p.lastRunAt || null]);
    for (const kv of state.pluginKv || []) run("INSERT INTO plugin_kv VALUES (?,?,?,?)", [kv.pluginId, kv.key, JSON.stringify(kv.value), kv.updatedAt || Date.now()]);
    for (const l of state.todoLinks || []) run("INSERT INTO todo_links VALUES (?,?,?,?,?,?,?)", [l.id, l.todoId, l.pluginId, l.kind, l.ref, l.title || "", l.createdAt || Date.now()]);
    for (const sc of state.scenes || []) run("INSERT INTO scenes VALUES (?,?,?,?)", [sc.projectId, sc.text || "", JSON.stringify(sc.config || {}), sc.updatedAt || Date.now()]);
    for (const cs of state.coordinationScenes || []) run("INSERT INTO coordination_scenes VALUES (?,?,?,?,?,?,?)", [cs.id, cs.name || "场景", cs.projectId || null, cs.template || "office", JSON.stringify(cs.config || {}), cs.createdAt || Date.now(), cs.updatedAt || Date.now()]);
    // 显式列名：model / effort 是后加的列
    for (const b of state.bots || []) run(
      "INSERT INTO bots (id,name,avatar,avatar_class,persona,capability,channels,policy,budget,status,muted_until,created_at,updated_at,executor_agent_id,role,model,effort,skills,project_id,host_id,team,plan) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [b.id, b.name, b.avatar || "", b.avatarClass || "a", JSON.stringify(b.persona || {}), b.capability || "read", JSON.stringify(b.channels || ["local"]), JSON.stringify(b.policy || {}), JSON.stringify(b.budget || {}), b.status || "active", b.mutedUntil || 0, b.createdAt || Date.now(), b.updatedAt || Date.now(), b.executorAgentId || null, b.role === "supervisor" ? "supervisor" : "worker", b.model || "", b.effort || "", JSON.stringify(b.skills || []), b.projectId || null, b.hostId || null, b.team || "", b.plan ? JSON.stringify(b.plan) : null],
    );
    // 显式列名：last_read_at 是后加的列，位置插入在旧库上会错位
    for (const g of state.botGroups || []) run(
      "INSERT INTO bot_groups (id,name,reply_mode,created_at,updated_at,last_read_at,threads,memo,reads,sessions) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [g.id, g.name || "群聊", JSON.stringify(g.replyMode || { kind: "mentions" }), g.createdAt || Date.now(), g.updatedAt || Date.now(), g.lastReadAt || 0, JSON.stringify(g.threads || []), g.memo || "", JSON.stringify(g.reads || {}), JSON.stringify(g.sessions || {})],
    );
    for (const g of state.botGroups || []) for (const botId of g.memberIds || []) run("INSERT INTO bot_group_members VALUES (?,?)", [g.id, botId]);
    for (const rv of state.botRevisions || []) run("INSERT INTO bot_revisions VALUES (?,?,?,?,?)", [rv.id, rv.botId, rv.at || Date.now(), rv.by || "owner", JSON.stringify(rv.data || {})]);
    for (const it of state.botItems || []) run(
      "INSERT INTO bot_items (id,bot_id,seq,title,body,status,waiting_on,ask,snooze_until,stale,created_at,updated_at,closed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [it.id, it.botId, it.seq || 0, it.title || "", it.body || "", it.status || "planned", it.waitingOn || "",
        it.ask ? JSON.stringify(it.ask) : null, it.snoozeUntil || 0, it.stale || 0,
        it.createdAt || Date.now(), it.updatedAt || it.createdAt || Date.now(), it.closedAt || 0],
    );
    for (const l of state.botItemLinks || []) run(
      "INSERT INTO bot_item_links (id,item_id,kind,ref,title,created_at) VALUES (?,?,?,?,?,?)",
      [l.id, l.itemId, l.kind || "url", l.ref || "", l.title || "", l.createdAt || 0],
    );
    for (const ev of state.botItemEvents || []) run(
      "INSERT INTO bot_item_events (id,item_id,bot_id,kind,text,author,at) VALUES (?,?,?,?,?,?,?)",
      [ev.id, ev.itemId, ev.botId || "", ev.kind || "comment", ev.text || "", ev.author || "bot", ev.at || Date.now()],
    );
    for (const m of state.botGroupMessages || []) run(
      "INSERT INTO bot_group_messages (id,group_id,seq,author,bot_id,bot_name,text,decision,created_at,meta,thread_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      [m.id, m.groupId, m.seq || 0, m.author || "owner", m.botId || null, m.botName || "", m.text || "", m.decision || "answered", m.createdAt || Date.now(), m.meta ? JSON.stringify(m.meta) : null, m.threadId || null],
    );
    for (const ev of state.botEvents || []) run("INSERT INTO bot_events VALUES (?,?,?,?,?,?,?,?)", [ev.id, ev.botId, ev.source || "github", ev.key || "", ev.title || "", ev.url || "", ev.at || Date.now(), ev.seen ? 1 : 0]);
    for (const rt of state.routines || []) run("INSERT INTO routines VALUES (?,?,?,?,?)", [rt.id, rt.botId || "", rt.kind || "daily", JSON.stringify((({ botId, id, kind, ...rest }) => rest)(rt)), rt.updatedAt || Date.now()]);
    for (const rr of state.routineRuns || []) run(
      "INSERT INTO routine_runs (id,routine_id,bot_id,outcome,reason,turn_id,at) VALUES (?,?,?,?,?,?,?)",
      [rr.id, rr.routineId || "", rr.botId || "", rr.outcome || "fired", rr.reason || "", rr.turnId || null, rr.at || Date.now()],
    );
    for (const tr of state.botTidyRuns || []) run(
      "INSERT INTO bot_tidy_runs (id,bot_id,at,trigger,archived,ops,freed,used_before,budget,undone_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [tr.id, tr.botId || "", tr.at || Date.now(), tr.trigger || "auto", JSON.stringify(tr.archived || []), JSON.stringify(tr.ops || []), tr.freed || 0, tr.usedBefore || 0, tr.budget || 0, tr.undoneAt || 0],
    );
    // 显式列名：todo_id / proposal 是后加的列，物理上在 cost / created_at 之后；
    // 以前按位置写会把 cost/created_at/todo_id/proposal 整个错位（todo_id 变成 cost 的 JSON）
    for (const t of state.botTurns || []) run(
      "INSERT INTO bot_turns (id,bot_id,channel,trigger,input,injected,reply,decision,reason,run_id,cost,created_at,todo_id,proposal,tools,thread_id,trace,stop_reason,context,routine_proposal,handoff,feedback,plugin_card) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [t.id, t.botId, t.channel || "local", JSON.stringify(t.trigger || {}), t.input || "", JSON.stringify(t.injected || []),
        t.reply || "", t.decision || "silent", t.reason || "", t.runId || null, JSON.stringify(t.cost || {}),
        t.createdAt || Date.now(), t.todoId || null, t.proposal ? JSON.stringify(t.proposal) : null, JSON.stringify(t.tools || []), t.threadId || null, JSON.stringify(t.trace || []),
        t.stopReason || "", t.context ? JSON.stringify(t.context) : null, t.routineProposal ? JSON.stringify(t.routineProposal) : null, t.handoff ? JSON.stringify(t.handoff) : null, t.feedback || null, t.pluginCard ? JSON.stringify(t.pluginCard) : null],
    );
    // 显式列名：这张表只增不改，但显式列名让以后加列不必担心物理列序
    for (const w of state.botWorkspaces || []) run(
      "INSERT INTO bot_workspaces (id,bot_id,project_id,path,branch,title,kind,terminal_id,goal,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [w.id, w.botId, w.projectId || null, w.path || "", w.branch || "", w.title || "",
        w.kind || "worktree", w.terminalId || null, w.goal || "", w.status || "open",
        w.createdAt || Date.now(), w.updatedAt || Date.now()],
    );
    for (const m of state.botPeerMails || []) run(
      "INSERT INTO bot_peer_mail (id,from_bot_id,to_bot_id,group_id,thread_id,kind,body,status,created_at,delivered_at,answered_at,answer_turn_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [m.id, m.fromBotId, m.toBotId, m.groupId || "", m.threadId || null, m.kind || "question", m.body || "",
        m.status || "pending", m.createdAt || Date.now(), m.deliveredAt ?? null, m.answeredAt ?? null, m.answerTurnId || null],
    );
    for (const tm of state.terminals || []) run(
      "INSERT INTO terminals (id,project_id,todo_id,run_id,agent_id,cwd,kind,title,status,exit_code,output_tail,created_at,ended_at,host_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [tm.id, tm.projectId || null, tm.todoId || null, tm.runId || null, tm.agentId || null, tm.cwd || "", tm.kind || "shell", tm.title || "", tm.status || "exited", tm.exitCode ?? null, tm.tail || "", tm.createdAt || Date.now(), tm.endedAt ?? null, tm.hostId || null],
    );
    run("INSERT INTO context VALUES ('current', ?)", [JSON.stringify(state.context)]);
    run("INSERT INTO settings VALUES ('app', ?)", [JSON.stringify(state.settings || {})]);
    run("INSERT INTO meta VALUES ('seq', ?)", [String(state.seq)]);
    run("INSERT INTO meta VALUES ('projectPath', ?)", [state.projectPath || ""]);
    run("INSERT INTO meta VALUES ('projectId', ?)", [state.projectId || ""]);
    run("INSERT INTO meta VALUES ('activeProjectId', ?)", [state.activeProjectId || ""]);
    run("INSERT INTO meta VALUES ('chatScopeMigrated', ?)", [state.chatScopeMigrated ? "1" : "0"]);
    run("INSERT INTO meta VALUES ('piOrderRepaired', ?)", [state.piOrderRepaired ? "1" : "0"]);
    run("INSERT INTO meta VALUES ('cliCapabilities', ?)", [JSON.stringify(state.cliCapabilities || [])]);
    db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* 事务已结束 */ }
      console.error("[db] write failed:", String(err?.message || err));
      throw err;
    }
  };
  // 落盘失败不能杀主进程：writeNow 内部已 rollback + 打日志，下一次 persist 会再试
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { try { writeNow(); } catch { /* 已记录 */ } }, 120);
  };
  /** 退出前把内存状态写完，并把 WAL 合回主文件，避免留下 -wal 给下次启动 */
  const flush = () => {
    clearTimeout(timer);
    flushIndexes();
    writeNow();
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* 只读或被占用时忽略 */ }
  };
  const close = () => {
    if (closed) return;
    try { flush(); } catch { /* ignore */ }
    closed = true;
    try { stmts.clear(); db.close(); } catch { /* ignore */ }
  };

  const nextId = (prefix) => { state.seq += 1; persist(); return `${prefix}${state.seq}`; };
  const addEvent = (type, text) => {
    const at = Date.now();
    const id = nextId("e");
    state.events.unshift({ id, ts: at, type, text });
    state.events = state.events.slice(0, 300);
    indexTranscript({ kind: "event", refId: id, at, text: `${type} ${text || ""}` });
    console.log(`[${type}] ${text}`);
  };
  // 消息的宿主是 thread；todoId 由 thread 派生（保留用于按项目过滤 / 旧数据兼容）
  const addMessage = (threadId, runId, role, kind, content, extra = {}, opts = {}) => {
    const thread = state.threads.find((t) => t.id === threadId);
    const msg = {
      id: nextId("m"), threadId, todoId: thread?.todoId ?? null, runId,
      role, kind, content, createdAt: Date.now(), injected: false, rev: 0, ...extra,
    };
    state.messages.push(msg);
    if (thread) thread.updatedAt = Date.now();
    // 流式 / 批量写回时由调用方最后统一 persist，别每条消息都整库重写
    if (!opts.defer) persist();
    indexTranscript({ kind: "message", refId: msg.id, at: msg.createdAt, text: content, threadId, runId });
    return msg;
  };
  /**
   * 消息的版本号：渲染层按 rev 判断「这一行有没有变」。
   * 流式正文每来一段都会换一个新的 message 对象（快照过 IPC 必然重新解析），
   * 没有 rev 就只能先深比 content 才能确认历史行没变 —— 长会话里那是 O(整段历史)。
   */
  const bumpRev = (m) => { m.rev = (Number(m.rev) || 0) + 1; };
  /** 流式正文的检索索引：整段正文重新分 bigram + FTS 删除重插，每段都做会把主进程拖住。
   *  合并成 300ms 尾随写一次，正文不变就不再写。 */
  const indexTimers = new Map();
  /** 退出 / 关库前把还欠的索引写完（流式最后 300ms 的正文不能丢） */
  const flushIndexes = () => {
    for (const [key, timer] of [...indexTimers]) {
      clearTimeout(timer);
      indexTimers.delete(key);
      const m = state.messages.find((x) => x.id === key);
      if (m) indexTranscript({ kind: "message", refId: m.id, at: m.createdAt, text: m.content, threadId: m.threadId, runId: m.runId });
    }
  };
  const scheduleIndex = (m) => {
    const key = m.id;
    const prev = indexTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      indexTimers.delete(key);
      indexTranscript({ kind: "message", refId: m.id, at: m.createdAt, text: m.content, threadId: m.threadId, runId: m.runId });
    }, 300);
    indexTimers.set(key, timer);
  };
  const updateMessage = (id, patch, opts = {}) => {
    const m = state.messages.find((x) => x.id === id);
    if (m) {
      Object.assign(m, patch);
      bumpRev(m);
      // 流式写回可延后 persist（调用方收尾时统一写）；否则每条消息都整库重写
      if (!opts.deferPersist) persist();
      // 正文被改写（比如流式拼接）时重写索引，否则搜出来的是旧文本
      if (patch && patch.content != null) {
        if (opts.index === "now") indexTranscript({ kind: "message", refId: m.id, at: m.createdAt, text: m.content, threadId: m.threadId, runId: m.runId });
        else scheduleIndex(m);
      }
    }
    return m;
  };

  /**
   * 流式回合只写自己这一行：整库 DELETE+INSERT 会卡住主进程，delta 就会一顿一顿。
   * 崩溃时下一次启动仍能从 bot_turns 里捞到半截回复。
   */
  const saveBotTurn = (row) => {
    if (!row?.id) return;
    run(
      "INSERT OR REPLACE INTO bot_turns (id,bot_id,channel,trigger,input,injected,reply,decision,reason,run_id,cost,created_at,todo_id,proposal,tools,thread_id,trace,feedback,plugin_card) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [row.id, row.botId, row.channel || "local", JSON.stringify(row.trigger || {}), row.input || "", JSON.stringify(row.injected || []),
        row.reply || "", row.decision || "silent", row.reason || "", row.runId || null, JSON.stringify(row.cost || {}),
        row.createdAt || Date.now(), row.todoId || null, row.proposal ? JSON.stringify(row.proposal) : null, JSON.stringify(row.tools || []), row.threadId || null, JSON.stringify(row.trace || []), row.feedback || null, row.pluginCard ? JSON.stringify(row.pluginCard) : null],
    );
  };
  /**
   * 聊天面的小状态（草稿 / 阅读位置）：只写这一行。
   * 草稿每 500ms 写一次，走整库 persist 会把这个库写热。
   */
  /** 赞 / 踩只改一列（不整行替换）：同一轮可改不可叠加，null = 撤掉评价 */
  const saveBotFeedback = (id, value = null) => {
    const row = (state.botTurns || []).find((t) => t.id === String(id || ""));
    if (!row) return null;
    row.feedback = value || null;
    run("UPDATE bot_turns SET feedback=? WHERE id=?", [row.feedback, row.id]);
    return row;
  };

  const saveBotUi = (k, patch = {}) => {
    if (!k) return;
    const prev = state.botUi?.[k] || { draft: "", scroll: null, updatedAt: 0 };
    const next = {
      draft: patch.draft !== undefined ? String(patch.draft).slice(0, 8000) : prev.draft,
      scroll: patch.scroll !== undefined ? patch.scroll : prev.scroll,
      updatedAt: Date.now(),
    };
    state.botUi = { ...(state.botUi || {}), [k]: next };
    run("INSERT OR REPLACE INTO bot_ui (k,draft,scroll,updated_at) VALUES (?,?,?,?)",
      [k, next.draft, next.scroll ? JSON.stringify(next.scroll) : null, next.updatedAt]);
    return next;
  };
  /** 群聊一条消息落库：同理，只写一行，避免每回完一个成员就整库重写 */
  const saveGroupMessage = (m) => {
    if (!m?.id) return;
    run(
      "INSERT OR REPLACE INTO bot_group_messages (id,group_id,seq,author,bot_id,bot_name,text,decision,created_at,meta) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [m.id, m.groupId, m.seq || 0, m.author || "owner", m.botId || null, m.botName || "", m.text || "", m.decision || "answered", m.createdAt || Date.now(), m.meta ? JSON.stringify(m.meta) : null],
    );
  };

  if (migrated) persist();
  return { db, state, persist, flush, close, nextId, addEvent, addMessage, updateMessage, saveBotTurn, saveGroupMessage, saveBotUi, saveBotFeedback, file };
}
