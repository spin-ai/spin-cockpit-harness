/**
 * 小龙（全局助手）：应用地图 / 设置清单 / 脱敏快照 / 变更预览。
 *
 * 这个模块是**纯函数**（不 import electron），所以主进程和 tests 都能直接用：
 *   - 清单（SETTINGS_CATALOG）是助手知道「有哪些设置、在哪、改了会怎样」的唯一事实源；
 *   - 快照只给脱敏后的值：密钥类只写「已配置 / 未配置」，明文永远不进 prompt；
 *   - 模型只**提议**变更，落盘前由 planChanges 逐项校验（未知键 / 密钥 / 类型 / 范围）；
 *   - 应用与撤销走主进程 action（actions.setSettings），这里只算 patch。
 *
 * 设计见 docs/arch/ARCH-assistant.md。
 */

/** 密钥类：只显示「已配置 / 未配置」，助手不能改（要改请到设置页手动填）。 */
export const SECRET_KEYS = new Set([
  "dshEnv",
  "imFeishuAppId",
  "imFeishuAppSecret",
  "imFeishuVerificationToken",
  "imTelegramToken",
  "imWebhookToken",
]);

/**
 * 破坏性 / 安全相关的变更：预览里标红，应用前要二次确认。
 * 它们不会丢数据，但会「放宽边界」或「清掉已授权的东西」，所以不能一键过。
 */
export const DESTRUCTIVE_KEYS = new Set([
  "approvalPolicy",        // allow = 不再逐条审批
  "previewIgnoreCertErrors", // 信任自签名证书
  "previewPermissionSites", // 清空 = 收回所有站点授权
  "knowledgeCloudIndex",   // 正文分块出网
  "agentDesktopEnabled",   // 桌面操作
]);

/**
 * 应用地图：小龙是全局助手，先要能回答「这个功能在哪」。
 * 这里只放稳定入口；具体数据（项目 / 任务 / 运行）由主进程按需注入，不混进静态表。
 */
export const APP_MAP = [
  { label: "机器人", path: "左侧栏 → 机器人", desc: "机器人库、群聊、会话、任务监视" },
  { label: "工作台", path: "左侧栏 → 工作台", desc: "任务 / 对话 / 终端 / 文件 / 预览" },
  { label: "项目", path: "左侧栏 → 项目", desc: "项目、需求、任务和交付" },
  { label: "场景", path: "左侧栏 → 场景", desc: "场景编排与协调" },
  { label: "记忆", path: "左侧栏 → 记忆", desc: "长期记忆与 Dream 整理" },
  { label: "知识库", path: "左侧栏 → 知识库", desc: "Wiki、资料导入、检索与引用" },
  { label: "人物", path: "左侧栏 → 人物", desc: "人物画像、语料与人格" },
  { label: "插件", path: "左侧栏 → 插件", desc: "插件市场、内置 / 社区插件、打开面板" },
  { label: "说明", path: "左侧栏 → 说明", desc: "使用说明与 Super Agent 用法" },
  { label: "设置", path: "左侧栏 → 设置", desc: "通用 / 外观 / 执行 / 主机 / 终端 / 预览 / 即时通信 / 统计 / 插件 / 数据" },
];

/**
 * 设置清单：键 → 人在设置页看到的位置 + 一句话作用 + 生效时机。
 * `internal: true` 表示由流程写入、不给人改；`writable: false` 表示助手不能改。
 */
export const SETTINGS_CATALOG = [
  { key: "defaultView", section: "通用", label: "启动视图", hint: "打开应用时的首屏", effect: "下次启动生效（当前窗口不跳）" },
  { key: "defaultAgentId", section: "通用", label: "默认 Agent", hint: "新会话默认派给谁", effect: "新会话 / 无 agent 的草稿会话立即使用" },
  { key: "enterToSend", section: "通用", label: "Enter 发送", hint: "关闭后用 ⌘Enter 发送", effect: "立即生效（下一个输入框就是新行为）" },
  { key: "confirmStop", section: "通用", label: "停止前确认", hint: "停止运行前弹确认", effect: "立即生效" },
  { key: "theme", section: "外观", label: "主题", hint: "亮 / 暗 / 跟随系统或预设主题", effect: "立即换肤，不用重启" },
  { key: "groupProjects", section: "观察", label: "会议默认项目", hint: "会议页默认带上哪些项目（空 = 自动挑有活动的）", effect: "下次打开会议生效" },
  { key: "shellStyle", section: "外观", label: "界面风格", hint: "rail = 左侧图标栏 + 宽内容；compact = 更宽的栏、更紧的行；topbar = 顶部导航、会话优先", effect: "立即生效（只换外壳）" },
  // 知识检索（SAG2）：这几个键影响检索走向与外部调用边界
  { key: "knowledgeEngine", section: "数据", label: "检索内核", hint: "node = 单轮；rust = sagd（SAG2 多跳 + 拒答）", effect: "下一轮检索生效" },
  { key: "knowledgeRetrieval", section: "数据", label: "检索策略", hint: "hybrid = 单轮；sag2-local = 多跳 + 决策", effect: "下一轮检索生效" },
  { key: "knowledgeDecisionProvider", section: "数据", label: "决策 provider", hint: "未校准 heuristic / 校准 logistic / host 回调远程", effect: "下一轮检索生效" },
  { key: "knowledgeRemoteDecision", section: "数据", label: "远程决策", hint: "开启后问题与候选片段会发给外部模型", effect: "下一轮检索生效（会让正文出网）" },
  { key: "knowledgeSagShadow", section: "数据", label: "影子运行", hint: "Node 结果照常返回，Rust 结果只记对比", effect: "下一轮检索生效" },
  { key: "knowledgeCascadeLow", section: "数据", label: "级联下界", hint: "低于此分直接拒答（0 = 关闭级联）", effect: "下一轮检索生效" },
  { key: "knowledgeCascadeHigh", section: "数据", label: "级联上界", hint: "高于此分直接回答（0 = 关闭级联）", effect: "下一轮检索生效" },
  { key: "uiLanguage", section: "外观", label: "界面语言", hint: "中文 / 英文（英文只切标题与导航）", effect: "立即生效" },
  { key: "uiScale", section: "外观", label: "界面缩放", hint: "0 = 自动跟随屏幕分辨率；80–150 手动固定", effect: "立即缩放整个窗口" },
  { key: "chatFontSize", section: "外观", label: "Chat 字号", hint: "11–16px", effect: "立即生效" },
  { key: "maxConcurrentRuns", section: "执行", label: "全局并发上限", hint: "同时运行的 run 数，0 = 不限", effect: "立即对排队队列生效" },
  { key: "approvalPolicy", section: "执行", label: "审批策略", hint: "ACP 权限请求：ask 询问 / allow 自动批准 / deny 自动拒绝", effect: "下一次权限请求生效；allow 等于不再逐条问你", danger: true },
  { key: "dshBinary", section: "执行", label: "dsh 可执行文件", hint: "留空用 PATH 或内置 dsh", effect: "下一次启动 run 生效" },
  { key: "dshHome", section: "执行", label: "DSH_HOME", hint: "dsh 配置目录", effect: "下一次启动 run 生效" },
  { key: "dshEnv", section: "执行", label: "模型密钥 / 环境变量", hint: "KEY=VALUE 每行一条，注入本地 dsh（DEEPSEEK_API_KEY 等）", effect: "下一次 run 生效，无需重启", secret: true },
  { key: "model", section: "执行", label: "默认模型", hint: "ACP model option 的值", effect: "下一次 run 生效；会话级模型覆盖它" },
  { key: "assistantModel", section: "执行", label: "小龙模型", hint: "Ark 模型：deepseek-v4-flash / doubao-seed-2.1-turbo", effect: "下一轮小龙生效" },
  { key: "effort", section: "执行", label: "推理强度（effort）", hint: "ACP reasoning_effort", effect: "下一次 run 生效" },
  { key: "superAgentEnabled", section: "执行", label: "启用 Mission 模式", hint: "Super Agent 主管：计划 → 子任务 → 汇总", effect: "立即影响新任务能否走 Mission" },
  { key: "maxSupervisorRuns", section: "执行", label: "Supervisor 并发", hint: "同时几个主管会话", effect: "下一次调度生效" },
  { key: "maxMissionChildren", section: "执行", label: "Mission 子任务上限", hint: "每个 Mission 最多几个子任务", effect: "下一次计划拆解生效" },
  { key: "missionBudgetMinutes", section: "执行", label: "Mission 时长预算", hint: "主管的预算提示（分钟）", effect: "下一次 Mission 生效" },
  { key: "worktreeMode", section: "执行", label: "worktree 模式", hint: "auto 只在 git 仓库建 / always 强制 / never 不建", effect: "下一次启动 run 生效" },
  { key: "worktreeKeepDays", section: "执行", label: "worktree 保留天数", hint: "启动时清理超过 N 天的；0 = 不清", effect: "下次启动清理" },
  { key: "personaDatasetDir", section: "执行", label: "人物语料目录", hint: "datasets/wechat；留空按默认位置找", effect: "下一次建模生效" },
  { key: "shellPath", section: "终端", label: "Shell 路径", hint: "留空用 $SHELL", effect: "新开的终端标签生效" },
  { key: "terminalFontSize", section: "终端", label: "终端字号", hint: "10–18px", effect: "立即刷新现有终端" },
  { key: "terminalScrollback", section: "终端", label: "回滚缓冲", hint: "历史行数（1000–50000）", effect: "立即更新 xterm 选项" },
  { key: "autoDetectDevServerUrl", section: "终端", label: "识别 dev server 地址", hint: "从终端输出里抓 localhost 地址", effect: "下一次输出即可识别" },
  { key: "previewHomeUrl", section: "预览", label: "默认地址", hint: "新建预览标签默认打开的 URL", effect: "下一个预览标签生效" },
  { key: "elementScreenshots", section: "预览", label: "保存截图", hint: "拾取元素时一起截图给 Agent", effect: "下一次拾取生效" },
  { key: "previewIgnoreCertErrors", section: "预览", label: "忽略证书校验", hint: "自签名 https 的 dev server", effect: "下一次加载预览页生效", danger: true },
  { key: "previewPermissionSites", section: "预览", label: "站点权限", hint: "按站点授权的摄像头 / 麦克风 / 剪贴板（JSON）", effect: "下一次页面申请权限生效；清空 = 收回全部授权", danger: true },
  { key: "previewAgentControl", section: "预览", label: "Agent 可操作预览", hint: "给 run 挂 browser_* 工具：导航 / 点击 / 输入 / 截图", effect: "下一次 run 生效" },
  { key: "agentDesktopEnabled", section: "预览", label: "桌面操作", hint: "给 run 挂 desktop_* 工具，可读/点桌面窗口", effect: "下一次 run 生效", danger: true },
  { key: "contextDetail", section: "预览", label: "上下文详细度", hint: "compact 去掉组件 / 盒模型 / 样式 / HTML", effect: "下一次注入 UI 上下文生效" },
  { key: "knowledgeCloudIndex", section: "数据", label: "云端向量索引", hint: "开启后资料正文分块发往 Ark embedding", effect: "下一次检索生效", danger: true },
  { key: "imEnabled", section: "即时通信", label: "启用即时通信", hint: "手机继续处理：消息进同一套会话", effect: "立即重启网关" },
  { key: "imFeishuMode", section: "即时通信", label: "飞书接入方式", hint: "ws 长连 / http 回调", effect: "立即重启网关" },
  { key: "imFeishuAppId", section: "即时通信", label: "飞书 App ID", hint: "扫码配置写入", effect: "重启网关后生效", secret: true },
  { key: "imFeishuAppSecret", section: "即时通信", label: "飞书 App Secret", hint: "扫码配置写入", effect: "重启网关后生效", secret: true },
  { key: "imFeishuVerificationToken", section: "即时通信", label: "飞书 Verification Token", hint: "http 回调校验用", effect: "重启网关后生效", secret: true },
  { key: "imTelegramToken", section: "即时通信", label: "Telegram Token", hint: "BotFather 给的 token", effect: "重启网关后生效", secret: true },
  { key: "imTelegramAllow", section: "即时通信", label: "Telegram 白名单", hint: "允许的 chat id，逗号分隔", effect: "重启网关后生效" },
  { key: "imWebhookUrl", section: "即时通信", label: "Webhook 地址", hint: "出站通知投递地址", effect: "立即生效" },
  { key: "imWebhookToken", section: "即时通信", label: "Webhook Token", hint: "出站请求的 Bearer", effect: "立即生效", secret: true },
  { key: "imInboundPort", section: "即时通信", label: "入站端口", hint: "http 回调监听端口，0 = 不监听", effect: "重启网关后生效" },
  { key: "imAllowIds", section: "即时通信", label: "入站白名单", hint: "允许触发的用户 / 群 id", effect: "立即生效" },
  { key: "imFeishuBoundAt", section: "即时通信", label: "飞书绑定时间", hint: "扫码绑定时写入", effect: "只读", internal: true },
  { key: "imFeishuLastChat", section: "即时通信", label: "飞书最近会话", hint: "网关内部记录", effect: "只读", internal: true },
];

const BY_KEY = new Map(SETTINGS_CATALOG.map((entry) => [entry.key, entry]));

export function catalogEntry(key) {
  return BY_KEY.get(String(key || "")) || null;
}

/** 目录顺序输出（设置页顺序），方便 prompt 里按分区读 */
export function catalogKeys() {
  return SETTINGS_CATALOG.map((entry) => entry.key);
}

/** 一条设置能不能被助手改：未知键 / 密钥 / 只读内部字段都不行 */
export function writableByAssistant(key) {
  const entry = BY_KEY.get(String(key || ""));
  if (!entry) return false;
  if (entry.secret || entry.internal) return false;
  return true;
}

/** 显示值：密钥只给「已配置 / 未配置」；其余原样（长文本截断） */
export function displayValue(key, value, max = 160) {
  const entry = BY_KEY.get(String(key || ""));
  if (entry?.secret) return String(value ?? "").trim() ? "已配置" : "未配置";
  if (value === null || value === undefined) return "（空）";
  if (typeof value === "boolean") return value ? "开" : "关";
  if (typeof value === "number") return String(value);
  const text = String(value);
  if (!text.trim()) return "（空）";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * dshEnv 这类 KEY=VALUE 长文本：只给变量名，不给值。
 * 「哪项配置在哪」需要知道有没有配、配了哪几个 key，但值本身不出主进程。
 */
export function envKeyNames(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => (line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/) || [])[1])
    .filter(Boolean);
}

/** 当前设置 → 给模型看的快照（已脱敏）。 */
export function settingsSnapshot(settings = {}) {
  return SETTINGS_CATALOG.map((entry) => {
    const raw = settings[entry.key];
    const item = {
      key: entry.key,
      section: entry.section,
      label: entry.label,
      hint: entry.hint,
      effect: entry.effect,
      secret: Boolean(entry.secret),
      internal: Boolean(entry.internal),
      value: displayValue(entry.key, raw),
    };
    if (entry.secret && entry.key === "dshEnv") {
      // 只列变量名：能回答「密钥配了没有、配了哪几个」，但值永不回显
      const names = envKeyNames(raw);
      item.value = names.length ? `已配置（${names.join(" / ")}）` : "未配置";
    }
    return item;
  });
}

/** 快照 → prompt 段落。一行一项，便于模型照抄 key。 */
export function formatSettingsBrief(snapshot = []) {
  const lines = [];
  let section = "";
  for (const item of snapshot) {
    if (item.section !== section) {
      section = item.section;
      lines.push(`\n[${section}]`);
    }
    const flags = [item.secret ? "密钥·只读" : "", item.internal ? "内部·只读" : ""].filter(Boolean);
    lines.push(`- ${item.label} · ${item.key} = ${item.value}${flags.length ? `（${flags.join("，")}）` : ""}｜${item.hint}｜${item.effect}`);
  }
  return lines.join("\n").trim();
}

/* ── 助手会话：agent 侧的两个工具 ─────────────────────────────────────
 * 配置能力挂在工具上，不再让面板自己拼 prompt / 解析 JSON：
 *  - settings.read   ：读当前值，主进程脱敏（密钥只回答「已配置 / 未配置」）；
 *  - settings.propose：产出变更提议，仍只算 patch（落盘要人点「应用」）。
 * schema 是 OpenAI / Ark 的 function calling 格式，工具循环见 electron/agent-loop.mjs。
 */
const toolFn = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const SETTINGS_READ_TOOL = toolFn(
  "settings.read",
  "读这个应用的设置当前值（已脱敏：密钥类只返回「已配置 / 未配置」，永不回显明文）。问「现在是什么值 / 在哪改」时用它，不要凭记忆回答。",
  {
    keys: { type: "array", items: { type: "string" }, description: "只要这几个设置键；空 = 按分区取" },
    section: { type: "string", description: "只看某个分区（通用 / 外观 / 执行 / 终端 / 预览 / 数据 / 即时通信）" },
    query: { type: "string", description: "按标题 / 键 / 说明里的子串过滤（例如「并发」「密钥」）" },
    limit: { type: "integer", description: "最多返回几条，默认 40" },
  },
);

export const SETTINGS_PROPOSE_TOOL = toolFn(
  "settings.propose",
  "提议一组设置变更（不落盘：用户点「应用」才写入，写入后能撤销）。先 settings.read 确认当前值；密钥类 / 内部字段会被拒绝。",
  {
    answer: { type: "string", description: "给用户看的一句话结论（为什么改、改完会怎样）" },
    changes: {
      type: "array",
      description: "最多 4 项；键必须是设置清单里的 key",
      items: {
        type: "object",
        properties: {
          key: { type: "string", description: "设置键，例如 maxConcurrentRuns" },
          value: { description: "新值，类型与当前值一致（开关用 true/false，数字用整数，枚举用清单里的字符串）" },
          reason: { type: "string", description: "为什么改（一句话）" },
        },
        required: ["key", "value"],
      },
    },
  },
  ["changes"],
);

export const ASSISTANT_TOOLS = [SETTINGS_READ_TOOL, SETTINGS_PROPOSE_TOOL];

/** 工具结果的展示上限（和 bot 工具同一套口径） */
export const ASSISTANT_TOOL_META = Object.freeze({
  "settings.read": { risk: "read", label: "读设置", timeoutMs: 3000, maxResultChars: 12000 },
  "settings.propose": { risk: "read", label: "提议变更", timeoutMs: 3000, maxResultChars: 4000 },
});

/**
 * 助手这一轮的 system prompt：设置清单（唯一事实源）+ 当前页面 + 行为边界。
 * 会话历史由调用方拼在 messages 里，这里不重复。
 */
export function assistantSystemPrompt({ brief = "", where = "", contextBlock = "", appState = "" } = {}) {
  const appMap = APP_MAP.map((page) => `- ${page.label}：${page.path}｜${page.desc}`).join("\n");
  return [
    "你是 Cockpit Harness 桌面应用的全局助手，名字叫「小龙」。你了解整个应用的页面、功能和操作路径；设置只是你能直接改的一部分。",
    "你可以回答任何页面的用法、入口和当前设置；但不能假装已经派活、停 run、改项目或改代码——这些只能给路径 / 方案，等用户确认。",
    "",
    "规则：",
    "1. 先给结论，再给「在哪」：设置用「设置 → 分区 → 行标题」的写法，其他页面用「左侧栏 → 页面」的写法；不要泛泛介绍产品。",
    "2. 下面清单就是本轮开始时的主进程快照；优先直接回答，只有快照里没有或用户明确要求刷新时才调用 settings.read。",
    "3. 要改设置时调用 settings.propose 给出精确 key 与新值，不要只说「你可以去设置里改」。",
    "4. 密钥类（清单里标「密钥·只读」）只显示已配置 / 未配置：你不能读明文、不能写，也不要猜测或复述。",
    "5. 一次最多 4 项变更；拿不准就只解释、不提案。用户点「应用」才会落盘，应用后可以撤销。",
    "6. 破坏性变更（放宽审批、信任自签名、清站点授权、开云索引 / 桌面操作）会被标出来并要求二次确认——照实说，不要承诺「已经改好」。",
    "7. 用户问项目 / 任务 / 运行 / 机器人的状态时，先说明你看到的是当前应用快照；不要编造具体标题或数字。",
    "",
    `【应用地图】\n${appMap}`,
    appState ? `【应用现状】\n${appState}` : "",
    where ? `【用户在哪】\n${where}` : "",
    contextBlock ? `【界面上下文】\n${contextBlock}` : "",
    brief ? `【设置清单（key / 分区 / 行标题 / 生效时机）】\n${brief}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * 按 SETTINGS_SPEC 的一条规则校验并归一化模型给的值。
 * 返回 { ok, value } 或 { ok:false, error }。
 */
export function normalizeChangeValue(spec, raw) {
  if (!spec) return { ok: false, error: "这一项没有校验规则，不能改" };
  if (spec.kind === "boolean") {
    if (typeof raw === "boolean") return { ok: true, value: raw };
    const text = String(raw ?? "").trim().toLowerCase();
    if (["true", "1", "on", "开", "是"].includes(text)) return { ok: true, value: true };
    if (["false", "0", "off", "关", "否"].includes(text)) return { ok: true, value: false };
    return { ok: false, error: "要一个开关值（true / false）" };
  }
  if (spec.kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) return { ok: false, error: "要一个数字" };
    const rounded = Math.round(n);
    const value = Math.min(spec.max ?? Number.MAX_SAFE_INTEGER, Math.max(spec.min ?? Number.MIN_SAFE_INTEGER, rounded));
    if (value !== n) return { ok: true, value, note: `已夹到允许范围 ${spec.min}–${spec.max}` };
    return { ok: true, value };
  }
  if (spec.kind === "stringList") {
    const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[,，\s]+/);
    const value = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))].slice(0, spec.max || 40);
    return { ok: true, value };
  }
  if (spec.kind === "enum") {
    const text = String(raw ?? "").trim();
    if (!spec.values.includes(text)) return { ok: false, error: `只能是 ${spec.values.join(" / ")}` };
    return { ok: true, value: text };
  }
  if (raw === null && spec.nullable) return { ok: true, value: null };
  const text = String(raw ?? "").slice(0, spec.max || 500);
  return { ok: true, value: text };
}

/**
 * 模型提议的变更 → 可预览的行 + 可落盘的 patch。
 *
 * 拒绝的三类：未知键、密钥类 / 只读字段、类型不合法。
 * 与当前值相同的项不算变更（不生成 patch，也不显示 diff 行）。
 */
export function planChanges({ current = {}, changes = [], spec = {} } = {}) {
  const rows = [];
  const patch = {};
  const blocked = [];
  const notes = [];
  const seen = new Set();
  for (const change of changes.slice(0, 8)) {
    const key = String(change?.key || "").trim();
    if (!key) continue;
    if (seen.has(key)) { notes.push(`${key}：重复出现，只保留第一条`); continue; }
    seen.add(key);
    const entry = catalogEntry(key);
    if (!entry) { blocked.push(`${key}：不认识的设置项（助手只能改设置页里的项）`); continue; }
    if (entry.secret) { blocked.push(`${entry.label}（${key}）：密钥类设置不能由助手写入，请到设置 → ${entry.section} 手动填`); continue; }
    if (entry.internal) { blocked.push(`${entry.label}（${key}）：由流程写入，不能手改`); continue; }
    const result = normalizeChangeValue(spec[key], change.value);
    if (!result.ok) { blocked.push(`${entry.label}（${key}）：${result.error}`); continue; }
    const next = result.value;
    if (result.note) notes.push(`${entry.label}：${result.note}`);
    const before = current[key];
    if (JSON.stringify(before ?? null) === JSON.stringify(next ?? null)) {
      notes.push(`${entry.label}：已经是这个值了`);
      continue;
    }
    patch[key] = next;
    rows.push({
      key,
      section: entry.section,
      label: entry.label,
      from: displayValue(key, before),
      to: displayValue(key, next),
      reason: String(change.reason || "").slice(0, 200),
      danger: destructiveChange(key, next, before),
    });
  }
  return { rows, patch, blocked, notes, destructive: rows.some((row) => row.danger) };
}

/** 这条变更要不要二次确认（标记了 danger 的键，或把站点权限清空） */
export function destructiveChange(key, next, previous) {
  if (!DESTRUCTIVE_KEYS.has(key)) return false;
  if (key === "previewPermissionSites") return Boolean(String(previous || "").trim()) && !String(next || "").trim();
  if (typeof next === "boolean") return next === true;
  if (key === "approvalPolicy") return next === "allow";
  return false;
}

/** 应用变更的纯函数版本（测试与主进程共用同一套语义） */
export function applyChanges(current = {}, patch = {}) {
  return { ...current, ...patch };
}

export { BY_KEY };
