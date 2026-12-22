/**
 * 技能包：一段可复用的做事方法，跟着 bot 走（不是提示词模板，也不是插件）。
 *
 * 两类来源（P2-1，借 ORCA 的 `skills/<name>/SKILL.md`）：
 *  - 内置：下面的 BOT_SKILLS，随仓库审查 / 测试；
 *  - 自己的：`userData/bots/<id>/skills/<name>/SKILL.md`（或直接 `skills/<name>.md`）。
 *    放进去下一轮生效，删掉下一轮不再出现；只读文件，不回写，不搬文件。
 *
 * bot 只存内置技能 id 数组 `skills: ["status-brief", ...]`；自有技能不看这个数组，始终生效。
 */
import fs from "node:fs";
import path from "node:path";

export const BOT_SKILLS = [
  {
    id: "status-brief",
    name: "状态简报",
    description: "先结论，再事实，最后一句建议；不复述时间线",
    body: [
      "写简报时：",
      "1. 第一句给结论：能发 / 不能发 / 需要你决定。",
      "2. 中间 3–5 条事实，每条带来源（任务编号、运行 id、文件行号）。",
      "3. 最后一句建议；没有异常就只说一句“今天没有异常”。",
      "不要按时间顺序复述发生了什么，也不要用“基本/大概”代替判断。",
    ].join("\n"),
  },
  {
    id: "pr-review",
    name: "代码审查",
    description: "行为变化 / 边界条件 / 测试缺口 / 风险，每条带 file:line",
    body: [
      "审代码时按这个顺序：",
      "1. 行为变化：这段改动让什么行为不一样了？",
      "2. 边界条件：空值、并发、失败重试、权限。",
      "3. 测试缺口：哪条路径没有被覆盖。",
      "4. 风险：数据迁移、兼容性、回滚。",
      "每条给 `file:line`；没有证据的判断标“不确定”；不评论纯风格问题。",
    ].join("\n"),
  },
  {
    id: "release-check",
    name: "发布检查",
    description: "CI / 未审 PR / 阻塞任务 / 回滚 / 监控，缺一项就说阻塞",
    body: [
      "发布前逐项检查：",
      "1. CI 全绿（贴 run id 或失败项）。",
      "2. 未审 PR 为 0。",
      "3. 阻塞任务为 0（列出编号）。",
      "4. 回滚方案已写。",
      "5. 监控已就位。",
      "任何一项不满足，先说“阻塞：X”，不要说“基本可以发”。",
    ].join("\n"),
  },
  {
    id: "incident-notes",
    name: "事故记录",
    description: "时间 + 事实 + 影响 + 动作，一行一条；结束时给 blameless 总结",
    body: [
      "记录事故时：",
      "- 一行一条：时间 / 事实 / 影响 / 动作。",
      "- 只写看到的事实，不写猜测；不确定就标“未确认”。",
      "- 结束时给 blameless 总结：发生了什么、为什么、下次怎么防。",
    ].join("\n"),
  },
  {
    id: "memory-discipline",
    name: "记忆纪律",
    description: "一句一条、优先改写旧条目、不写密钥、不确定标未验证",
    body: [
      "写记忆时：",
      "- 一句一条事实；先搜有没有旧的，能改写就不要追加。",
      "- 不写密钥、令牌、完整路径里的用户名。",
      "- 不确定的写“未验证”，不要伪装成结论。",
      "删除只删自己的；别人的共享记忆不要动。",
    ].join("\n"),
  },
];

const BY_ID = new Map(BOT_SKILLS.map((s) => [s.id, s]));

export const OWN_SKILLS_FOLDER = "skills";
export const OWN_SKILL_FILE = "SKILL.md";
export const OWN_SKILL_MAX_COUNT = 20;
export const OWN_SKILL_MAX_BYTES = 12000;
export const OWN_SKILL_BODY_MAX = 4000;

export function botSkill(id) {
  return BY_ID.get(String(id || "")) || null;
}

/** bot.skills → 技能对象（未知 id 静默丢弃，旧数据不会炸）；`own` 是目录里读出来的自有技能 */
export function skillsFor(ids = [], own = []) {
  const builtin = (Array.isArray(ids) ? ids : []).map((id) => BY_ID.get(String(id))).filter(Boolean);
  const ownList = (Array.isArray(own) ? own : []).filter((s) => s && s.id && s.body);
  const seen = new Set();
  const out = [];
  for (const s of [...builtin, ...ownList]) {
    const id = String(s.id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(s);
  }
  return out.slice(0, OWN_SKILL_MAX_COUNT + BOT_SKILLS.length);
}

const clipText = (s, n) => {
  const t = String(s ?? "").replace(/\r\n?/g, "\n").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * 解析一份 SKILL.md：可选 YAML frontmatter（name / description），否则用一级标题 / 首行。
 * 正文是去掉 frontmatter 与标题后的内容；限额统一在这里夹住。
 */
export function parseOwnSkill(text, { id = "", fallbackName = "" } = {}) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  let rest = raw.trim();
  let name = "";
  let description = "";
  const fm = rest.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
  if (fm) {
    rest = rest.slice(fm[0].length).trim();
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^\s*(name|description)\s*:\s*(.+?)\s*$/i);
      if (!m) continue;
      const value = m[2].replace(/^["']|["']$/g, "").trim();
      if (m[1].toLowerCase() === "name") name = value;
      else description = value;
    }
  }
  const heading = rest.match(/^#\s+(.+?)\s*\n?/);
  if (heading) {
    if (!name) name = heading[1].trim();
    rest = rest.slice(heading[0].length).trim();
  }
  if (!rest) return null;
  const firstLine = rest.split("\n").map((l) => l.trim()).find(Boolean) || "";
  if (!name) name = fallbackName || id.replace(/^own:/, "") || "自有技能";
  if (!description) description = clipText(firstLine.replace(/^[-*]\s+/, ""), 120);
  return {
    id: String(id || `own:${name}`),
    name: clipText(name, 60),
    description: clipText(description, 160),
    body: clipText(rest, OWN_SKILL_BODY_MAX),
    own: true,
  };
}

/**
 * 读一个 bot 主目录下的技能目录：`<botDir>/skills/<folder>/SKILL.md` 或 `<botDir>/skills/<name>.md`。
 * 坏文件 / 符号链接逃逸 / 超大文件静默跳过，不因为一个坏技能挡住其它技能。
 */
export function readOwnSkills(botDir, { max = OWN_SKILL_MAX_COUNT } = {}) {
  const dir = String(botDir || "");
  if (!dir) return [];
  const skillsDir = path.join(dir, OWN_SKILLS_FOLDER);
  let entries = [];
  try { entries = fs.readdirSync(skillsDir, { withFileTypes: true }); } catch { return []; }
  let baseReal = "";
  try { baseReal = fs.realpathSync(skillsDir); } catch { return []; }
  const rows = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry || entry.name.startsWith(".")) continue;
    const full = path.join(skillsDir, entry.name);
    let file = "";
    let key = entry.name;
    try {
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) continue; // 不跟链接：技能目录不能变成任意文件读取口
      if (stat.isDirectory()) {
        file = path.join(full, OWN_SKILL_FILE);
        const fstat = fs.lstatSync(file);
        if (fstat.isSymbolicLink() || !fstat.isFile() || fstat.size > OWN_SKILL_MAX_BYTES) continue;
      } else if (stat.isFile() && /\.md$/i.test(entry.name)) {
        file = full;
        key = entry.name.replace(/\.md$/i, "");
        if (stat.size > OWN_SKILL_MAX_BYTES) continue;
      } else {
        continue;
      }
      const real = fs.realpathSync(file);
      if (!real.startsWith(baseReal + path.sep) && real !== baseReal) continue;
      const skill = parseOwnSkill(fs.readFileSync(file, "utf8"), {
        id: `own:${key}`, fallbackName: key,
      });
      if (skill && skill.body) rows.push(skill);
    } catch { /* 坏文件跳过 */ }
    if (rows.length >= Math.max(1, Number(max) || OWN_SKILL_MAX_COUNT)) break;
  }
  return rows;
}

/** UI 用：不带正文，避免列表变重；可附带自有技能摘要 */
export function skillSummaries(own = []) {
  const base = BOT_SKILLS.map((s) => ({ id: s.id, name: s.name, description: s.description }));
  const extra = (Array.isArray(own) ? own : []).map((s) => ({
    id: s.id, name: s.name, description: s.description, own: true,
  }));
  return [...base, ...extra];
}
