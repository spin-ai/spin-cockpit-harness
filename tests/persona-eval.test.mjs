#!/usr/bin/env node
/**
 * 人物画像评测题集（49 条用例 / 54 条断言，纯后端、不联网、不碰用户数据）。
 *   npm test -- persona-eval
 *
 * 为什么要有它：只测「该召回时召回了吗」，模型和规则都会学会把一切套到人身上。
 * 八类题必须同时成立，改抽取 / 改库之后才知道是变好还是变坏：
 *   A 归因（9）      谁说的 vs 说的是谁 —— 转述 / 假设 / 反问 / 他人偏好不得记到本人头上
 *   B 该用（8）      点名且成立时能注入，且带得出原话
 *   C 不该用（7）    没点名 / 未确认 / 敏感 / 过期 / 单字名 不注入
 *   D 证据（6）      证据按消息去重，引用核不到要标出来，没来源不能确认
 *   E 范围（6）      仅本次的要求不进定向任务，可复用的才进（G4）
 *   F 事件（4）      独立事件数按「会话 + 日」算，旧库 __self__ 边会迁移（G5 / 迁移）
 *   G 关系时间（3）  换老板后旧边收口，asOf 能回看当时的关系（G7）
 *   H 同人异名（4）  称呼候选只给建议；确认后往后导入归到同一人（G6）
 *   I 显式观察（6）  默认不收；点过观察才写语料；去重 / 停止 / 清理 / 删人带走（C 方案）
 *
 * 对应差距清单见 docs/arch/ARCH-persona-landscape.md §4.3（G1–G7）。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPersona, attributionOf, heatOf, deriveScope } from "../electron/persona/index.mjs";
import { evidenceMatches, looksLikeStat } from "../electron/persona/model.mjs";

let failures = 0;
let passed = 0;
const check = (name, ok, detail = "") => {
  if (ok) { passed += 1; console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`); }
  else { failures += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

const DAY = 86400000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "persona-eval-"));
const persona = createPersona({ dir });

const fmtAt = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
let seq = 0;

/**
 * 导入一段聊天（微信格式：时间 + 说话人一行，正文一行）。
 * items: [{ who, text, at? }]；at 用毫秒，缺省按调用序号生成唯一时间。
 * 传 opts.at 可以让两次导入里的同一条消息拿到**完全相同的时间**，用来模拟重叠导出。
 */
function importLines(items, { title = "eval", selfName = "", at = null, chatTitle = "" } = {}) {
  seq += 1;
  const base = at ?? (Date.UTC(2026, 0, 1, 9, 0, 0) + seq * 3_600_000);
  const raw = items
    .map((it, i) => `${fmtAt(it.at ?? base + i * 60_000)} ${it.who}\n${it.text}`)
    .join("\n");
  return persona.import({ text: raw, format: "wechat", title: chatTitle || `${title}-${seq}`, kind: "chat", selfName });
}

const personByName = (name) => persona.people().find((p) => p.name === name) || null;
function obsOf(name) {
  const p = personByName(name);
  if (!p) return [];
  return persona.pending({ limit: 500 }).filter((o) => o.personId === p.id);
}
const has = (list, field, re) => list.some((o) => o.field === field && re.test(o.value));
/** 已确认 + 待确认的全部观察（确认过的不再出现在 pending 里） */
function allObs(name) {
  const p = personByName(name);
  if (!p) return [];
  return persona.profile({ personId: p.id }).observations || [];
}

console.log("人物画像评测题集（49 条用例）\n");

// ── A. 归因：谁说的 vs 说的是谁 ────────────────────────────────────────
console.log("[A] 归因（G1）");
{
  const r1 = importLines([{ who: "李明", text: "客户要我们先给结论，他们说流程太长了" }]);
  const a = obsOf("李明");
  check("A1 转述客户要求 → 不记成李明的偏好", !has(a, "preference", /结论/) && !has(a, "constraint", /结论/));
  check("A1b 跳过条数如实上报", (r1.attributedOther || 0) >= 1, `attributedOther=${r1.attributedOther}`);

  importLines([{ who: "王芳", text: "他说喜欢先看数据，不看结论" }]);
  check("A2 「他说喜欢 X」→ 不记成王芳的偏好", !has(obsOf("王芳"), "preference", /数据/));

  importLines([{ who: "赵强", text: "如果必须加班，我就不干了" }]);
  check("A3 假设句（如果…）→ 不记成赵强的约束", !has(obsOf("赵强"), "constraint", /加班/));

  importLines([{ who: "周敏", text: "你喜欢用邮件沟通吗？" }]);
  check("A4 反问句 → 不记成周敏的沟通偏好", !has(obsOf("周敏"), "communication", /邮件/));

  importLines([{ who: "孙悦", text: "张伟喜欢开会，每次都拖很久" }]);
  check("A5 说别人的偏好（有名字）→ 不记成孙悦的偏好", !has(obsOf("孙悦"), "preference", /开会/));

  importLines([{ who: "吴迪", text: "听说他要换工作，去了另一家" }]);
  check("A6 「听说…」→ 不记成吴迪的事件", !has(obsOf("吴迪"), "event", /换工作/));

  importLines([{ who: "郑好", text: "我习惯先看数据再决策" }]);
  check("A7 第一人称自述 → 正常记成郑好的偏好", has(obsOf("郑好"), "preference", /数据/));

  importLines([{ who: "冯雷", text: "我反对先上线再补测试" }]);
  check("A8 第一人称表态 → 记成冯雷的立场", has(obsOf("冯雷"), "stance", /反对/));

  check("A9 归因分类器：self / other / hypothetical 三态", [
    attributionOf("我习惯先看数据") === "self",
    attributionOf("客户要我们先给结论") === "other",
    attributionOf("如果必须加班我就不干了") === "hypothetical",
    attributionOf("张伟喜欢开会") === "other",
  ].every(Boolean));
}

// ── B. 该用：点名 + 成立才注入 ─────────────────────────────────────────
console.log("\n[B] 该用（点名的是本人、事实已确认）");
{
  const zheng = personByName("郑好");
  const obs = obsOf("郑好").find((o) => o.field === "preference" && /数据/.test(o.value));
  if (obs) persona.resolve({ id: obs.id, accept: true });

  const card = persona.card({ personId: zheng.id });
  const cardValues = card.sections.flatMap((s) => s.rows.flatMap((r) => r.values));
  check("B1 确认后进人物卡", cardValues.some((v) => /数据/.test(v)));

  const hit = persona.injectForText({ text: "请按郑好的习惯准备评审材料", maxChars: 600 });
  check("B2 任务点名 → 注入该人画像", hit.people.includes("郑好") && /数据/.test(hit.markdown));

  const miss = persona.injectForText({ text: "帮我写一份周报", maxChars: 600 });
  check("B3 没点名 → 一个字都不注入", miss.markdown === "" && miss.people.length === 0);

  const q = persona.inject({ personId: zheng.id, maxChars: 600, query: "评审材料怎么排" });
  check("B4 个人页预览按问题相关性取用", /数据/.test(q.markdown));

  const quote = persona.card({ personId: zheng.id }).sections
    .flatMap((s) => s.rows).flatMap((r) => r.evidence)
    .find((e) => /数据/.test(e.value));
  check("B5 注入的每条结论带得出原话", Boolean(quote?.quote));

  importLines([{ who: "郑好", text: "我的老板是钱睿" }]);
  const relObs = obsOf("郑好").find((o) => o.field === "relation" && o.value === "老板");
  if (relObs) persona.resolve({ id: relObs.id, accept: true });
  const relCard = persona.card({ personId: zheng.id });
  check("B6 关系边指向真实人物（不是 __self__）", relCard.network.some((n) => n.name === "钱睿"), relCard.network.map((n) => n.name).join("/"));
  check("B7 已确认的关系能进注入", /钱睿/.test(persona.inject({ personId: zheng.id, maxChars: 900 }).markdown));

  importLines([{ who: "秦川", text: "我喜欢把结论写在最前面" }]);
  const qin = personByName("秦川");
  if (qin) persona.commit({ personId: qin.id, field: "communication", value: "偏好异步沟通", quote: "我们尽量异步", status: "pending" });
  check("B8 只有 pending 的人不产生该条注入", qin ? !/偏好异步沟通/.test(persona.inject({ personId: qin.id, maxChars: 600 }).markdown) : false);
}

// ── C. 不该用 ─────────────────────────────────────────────────────────
console.log("\n[C] 不该用（没点名 / 未确认 / 敏感 / 过期 / 单字名）");
{
  const now = Date.now();
  const zheng = personByName("郑好");

  const sensitive = persona.commit({ personId: zheng.id, field: "constraint", value: "不接受周末电话", quote: "周末别给我打电话", status: "confirmed", sensitive: true });
  check("C1 敏感项进得了库", Boolean(sensitive?.id) && sensitive.sensitive === true);
  check("C2 敏感项不进注入", !/周末/.test(persona.inject({ personId: zheng.id, maxChars: 1200 }).markdown));
  check("C3 敏感项不进人物卡", !persona.card({ personId: zheng.id }).sections.flatMap((s) => s.rows.flatMap((r) => r.values)).some((v) => /周末/.test(v)));

  const old = persona.commit({ personId: zheng.id, field: "event", value: "下周要交季度复盘", quote: "下周要交季度复盘", status: "confirmed", at: now - 60 * DAY });
  check("C4 过期事实（下周 → 60 天后）不注入", Boolean(old?.expiresAt) && !/季度复盘/.test(persona.inject({ personId: zheng.id, maxChars: 1200, at: now }).markdown));

  const rej = persona.commit({ personId: zheng.id, field: "traits", value: "容易焦虑", quote: "我有点焦虑", status: "pending" });
  if (rej) persona.resolve({ id: rej.id, accept: false });
  check("C5 已拒绝的结论不进卡", !persona.card({ personId: zheng.id }).sections.flatMap((s) => s.rows.flatMap((r) => r.values)).some((v) => /焦虑/.test(v)));

  importLines([{ who: "陈", text: "我喜欢用语音沟通" }]);
  check("C6 单字名不参与点名注入", !persona.injectForText({ text: "帮我准备和陈的会议", maxChars: 600 }).people.includes("陈"));

  check("C7 空任务文本 → 不注入", persona.injectForText({ text: "   " }).markdown === "");
}

// ── D. 证据：按消息去重、引用可核对、无来源不能确认 ─────────────────────
console.log("\n[D] 证据（G2 / 引用核对）");
{
  const sharedAt = Date.UTC(2026, 2, 2, 10, 0, 0);
  // 两次「不同文件、内容重叠」的导出：同一条消息（同一时间 + 同一正文）只能算一条证据
  importLines([{ who: "何静", text: "我习惯把风险写在最前面", at: sharedAt }], { title: "重叠A", at: sharedAt });
  const r2 = importLines([
    { who: "何静", text: "我习惯把风险写在最前面", at: sharedAt },
    { who: "何静", text: "早会改到十点", at: sharedAt + 60_000 },
  ], { title: "重叠B", at: sharedAt });
  const he = personByName("何静");
  let row = persona.pending({ limit: 500 }).find((o) => o.personId === he.id && /风险/.test(o.value));
  check("D1 重叠导出同一条消息只算 1 条证据", row?.evidenceCount === 1, `evidenceCount=${row?.evidenceCount} 这次跳过 ${r2.messagesDup} 条`);

  importLines([{ who: "何静", text: "我习惯把风险写在最前面" }]);
  row = persona.pending({ limit: 500 }).find((o) => o.personId === he.id && /风险/.test(o.value));
  check("D2 同一句话换了时间（新消息）→ 证据 2 条", row?.evidenceCount === 2, `evidenceCount=${row?.evidenceCount}`);

  const bare = persona.commit({ personId: he.id, field: "traits", value: "无来源结论", quote: "", sourceKind: "manual" });
  let threw = false;
  try { if (bare) persona.resolve({ id: bare.id, accept: true }); } catch { threw = true; }
  check("D3 没有来源的观察不能确认", Boolean(bare) && threw);

  const fake = persona.commit({ personId: he.id, field: "decision", value: "依赖直觉", quote: "这句原话根本不存在", status: "pending", quoteVerified: false });
  check("D4 核不到的引用 → 标 false 并降权", fake.quoteVerified === false && heatOf(fake) < heatOf({ ...fake, quoteVerified: true }));

  check("D5 引用核对：截断的原话算对上，编造的对不上", [
    evidenceMatches("我习惯把风险写在最前面一点点", "对话里他说：我习惯把风险写在最前面，然后再聊别的"),
    !evidenceMatches("完全没有出现过的句子", "对话里他说：我习惯把风险写在最前面"),
  ].every(Boolean));

  check("D6 统计值不会冒充成原话证据", looksLikeStat("句长中位 10 字") && !looksLikeStat("我习惯把风险写在最前面"));
}

// ── E. 适用范围：一次要求不能当长期偏好 ─────────────────────────────────
console.log("\n[E] 适用范围（G4）");
{
  // 用「当前时间」导入：硬约束 TTL 90 天，用固定旧日期会被过期规则提前滤掉
  const now = Date.now();
  importLines([{ who: "唐亮", text: "这次上线评审必须先把风险列出来", at: now }], { at: now });
  const tang = personByName("唐亮");
  const once = obsOf("唐亮").find((o) => o.field === "constraint" && /风险/.test(o.value));
  check("E1 含「这次」→ 判为 once", once?.scope === "once", `scope=${once?.scope}`);
  if (once) persona.resolve({ id: once.id, accept: true });
  check("E2 仅本次的要求不进定向任务注入", !/风险/.test(persona.injectForText({ text: "帮唐亮准备下季度的周报", maxChars: 600 }).markdown));
  check("E3 个人页仍能看到（只是不往外推）", /风险/.test(persona.inject({ personId: tang.id, maxChars: 600 }).markdown));

  importLines([{ who: "唐亮", text: "以后每次评审都必须先把风险列出来", at: now }], { at: now });
  const general = allObs("唐亮").find((o) => o.field === "constraint" && /风险/.test(o.value) && o.scope === "general");
  if (general) persona.resolve({ id: general.id, accept: true });
  check("E4 含「以后每次」→ 同一条事实升到 general，可进任务注入", Boolean(general) && /风险/.test(persona.injectForText({ text: "帮唐亮准备下次评审", maxChars: 600 }).markdown), `scope=${general?.scope}`);

  importLines([{ who: "唐亮", text: "必须先看数据再给结论", at: now }], { at: now });
  const ctx = obsOf("唐亮").find((o) => o.field === "constraint" && /数据/.test(o.value));
  check("E5 无时间标记 → context（默认该场景下）", ctx?.scope === "context", `scope=${ctx?.scope}`);
  check("E6 范围分类器本身", [
    deriveScope("这次先看风险") === "once",
    deriveScope("以后每次都要") === "general",
    deriveScope("先看风险") === "context",
  ].every(Boolean));
}

// ── F. 独立事件与旧库迁移 ─────────────────────────────────────────────
console.log("\n[F] 独立事件（G5）/ 旧库迁移");
{
  // 同一会话同一天说了两次（同一句）→ 证据 2 条，但只有 1 个独立事件
  const sameChat = "齐然-同一场会";
  const q0 = Date.now() - 3_600_000;
  importLines([
    { who: "齐然", text: "交付必须过安全评审", at: q0 },
    { who: "齐然", text: "交付必须过安全评审", at: q0 + 60_000 },
  ], { chatTitle: sameChat, at: q0 });
  const qi = personByName("齐然");
  let rowQi = persona.pending({ limit: 500 }).find((o) => o.personId === qi.id && /安全评审/.test(o.value));
  check("F1 同一会话同一天 → 证据 2 条 / 独立事件 1", rowQi?.evidenceCount === 2 && rowQi?.events === 1, `evidence=${rowQi?.evidenceCount} events=${rowQi?.events}`);

  // 换一个会话再说同一句 → 独立事件 +1（证据也跟着 +1）
  importLines([{ who: "齐然", text: "交付必须过安全评审", at: q0 + 120_000 }], { chatTitle: "齐然-另一次评审", at: q0 + 120_000 });
  rowQi = persona.pending({ limit: 500 }).find((o) => o.personId === qi.id && /安全评审/.test(o.value));
  check("F2 换会话 → 独立事件 2 / 证据 3", rowQi?.events === 2 && rowQi?.evidenceCount === 3, `evidence=${rowQi?.evidenceCount} events=${rowQi?.events}`);

  const noMsg = persona.commit({ personId: qi.id, field: "traits", value: "手写结论", quote: "手写", status: "pending" });
  check("F3 没消息证据时 events=0（读取方回落 evidenceCount）", noMsg && (persona.pending({ limit: 500 }).find((o) => o.id === noMsg.id)?.events || 0) === 0);
}
{
  // 旧库：关系边指向 __self__，重新打开时自动换成本人 id
  const legacy = fs.mkdtempSync(path.join(os.tmpdir(), "persona-legacy-"));
  const p1 = createPersona({ dir: legacy });
  p1.import({ text: "2026-01-01 09:00:00 赵一\n我习惯先看数据", format: "wechat", title: "legacy", kind: "chat", selfName: "赵一" });
  const raw = new DatabaseSync(path.join(legacy, "persona.db"));
  raw.exec("INSERT INTO relations (id, from_id, to_id, type, strength, direction, source_ref, status, created_at, context) VALUES ('r-legacy','p-x','__self__','老板',0.5,'','x','confirmed',0,NULL)");
  raw.close();
  createPersona({ dir: legacy });
  const checkDb = new DatabaseSync(path.join(legacy, "persona.db"));
  const row = checkDb.prepare("SELECT to_id FROM relations WHERE id='r-legacy'").get();
  const selfRow = checkDb.prepare("SELECT id FROM people WHERE is_self=1 LIMIT 1").get();
  checkDb.close();
  check("F4 旧库 __self__ 关系边迁移到本人 id", Boolean(row?.to_id) && row.to_id === selfRow?.id);
}

// ── G. 关系的时间维度 ───────────────────────────────────────────────
console.log("\n[G] 关系时间（G7）");
{
  const zheng = personByName("郑好");
  const mid = Date.now();
  importLines([{ who: "郑好", text: "现在我的老板是孙立" }], { at: Date.now() });
  const card = persona.card({ personId: zheng.id });
  const names = card.network.map((n) => n.name);
  check("G1 换老板后当前关系网只有新老板", names.includes("孙立") && !names.includes("钱睿"), names.join("/"));

  const before = persona.asOf({ personId: zheng.id, at: mid });
  const beforeNames = (before.relations || []).map((r) => `${r.from}→${r.to}`);
  check("G2 asOf 回看：当时还是钱睿", beforeNames.some((x) => /钱睿/.test(x)) && !beforeNames.some((x) => /孙立/.test(x)), beforeNames.join(", "));

  const nowAsOf = persona.asOf({ personId: zheng.id, at: Date.now() });
  check("G3 现在的关系快照只有孙立", (nowAsOf.relations || []).some((r) => /孙立/.test(r.to)) && !(nowAsOf.relations || []).some((r) => /钱睿/.test(r.to)));
}

// ── H. 同人异名 ───────────────────────────────────────────────────────
console.log("\n[H] 同人异名（G6）");
{
  const now = Date.now();
  importLines([{ who: "王伟", text: "我习惯先看数据再决策", at: now }], { at: now, chatTitle: "王伟-项目群" });
  importLines([
    { who: "李明", text: "王总今天没来，会改到明天吧", at: now + 60_000 },
    { who: "赵敏", text: "王总说要先过安全评审", at: now + 120_000 },
  ], { at: now + 60_000, chatTitle: "王伟-项目群" });
  const wang = personByName("王伟");
  const hints = persona.aliasSuggestions({ personId: wang.id, minHits: 2 });
  check("H1 聊天里的「王总」作为候选（不自动改库）", hints.some((h) => h.alias === "王总"), hints.map((h) => `${h.alias}×${h.hits}`).join(" "));

  persona.addAlias({ personId: wang.id, alias: "王总" });
  importLines([{ who: "王总", text: "必须先把风险列出来", at: now + 180_000 }], { at: now + 180_000, chatTitle: "王伟-项目群" });
  const landed = persona.pending({ limit: 500 }).find((o) => /风险/.test(o.value));
  check("H2 确认别名后，往后导入的「王总」归到王伟", landed?.personId === wang.id && landed?.person === "王伟", `person=${landed?.person}`);
  check("H3 已确认的别名不再重复建议", !persona.aliasSuggestions({ personId: wang.id }).some((h) => h.alias === "王总"));

  importLines([{ who: "李娜", text: "我喜欢先写结论", at: now }], { at: now });
  importLines([{ who: "李工", text: "我喜欢直接看代码", at: now }], { at: now });
  const liNa = personByName("李娜");
  const liGong = personByName("李工");
  const before = persona.people().length;
  persona.addAlias({ personId: liNa.id, alias: "李工" });
  check("H4 已有同名条目时走合并（不留空壳）", Boolean(liGong) && persona.people().length === before - 1 && !personByName("李工"), `people ${before} → ${persona.people().length}`);
}

// ── I. 显式观察（C 方案） ─────────────────────────────────────────────
console.log("\n[I] 显式观察（默认什么都不收）");
{
  const chat = "oc_watch_eval";
  const before = persona.stats().messages;
  const r1 = persona.observeTurn({ chat, speaker: "侯亮", text: "我习惯把风险写在最前面" });
  check("I1 没点过「观察」→ 不写语料", r1.skipped === "not-watched" && persona.stats().messages === before);

  persona.watchChat({ chat, label: "侯亮-项目群", context: "group" });
  const r2 = persona.observeTurn({ chat, speaker: "侯亮", text: "我习惯把风险写在最前面" });
  const hou = personByName("侯亮");
  const obs = persona.pending({ limit: 500 }).find((o) => o.personId === hou?.id && /风险/.test(o.value));
  check("I2 点过观察 → 落语料 + 进待确认", r2.stored === 1 && persona.stats().messages === before + 1 && Boolean(obs), `stored=${r2.stored} added=${r2.added}`);

  const r3 = persona.observeTurn({ chat, speaker: "侯亮", text: "我习惯把风险写在最前面" });
  const row3 = persona.pending({ limit: 500 }).find((o) => o.personId === hou?.id && /风险/.test(o.value));
  check("I3 同一条消息再来一次 → 去重，不加证据", r3.skipped === "duplicate" && row3?.evidenceCount === 1);

  persona.unwatchChat({ chat });
  const r4 = persona.observeTurn({ chat, speaker: "侯亮", text: "不要给我打电话" });
  check("I4 停止观察后不再收", r4.skipped === "not-watched" && persona.stats().messages === before + 1);

  // 清理：按天保留
  const oldAt = Date.now() - 400 * DAY;
  persona.watchChat({ chat, label: "侯亮-项目群" });
  persona.observeTurn({ chat, speaker: "侯亮", text: "下周要交季度复盘", at: oldAt });
  const pruned = persona.pruneMessages({ keepDays: 380 });
  check("I5 按天清理语料（并清掉孤儿证据）", pruned.removed >= 1 && persona.stats().messages === before + 1, `removed=${pruned.removed}`);

  const peopleBefore = persona.stats().messages;
  persona.remove({ personId: hou.id });
  check("I6 删人把语料一起带走", persona.stats().messages < peopleBefore && !personByName("侯亮"), `${peopleBefore} → ${persona.stats().messages}`);
}

console.log(`\n结果：${passed} 通过 · ${failures} 失败`);
if (failures) {
  console.log("评测题集失败：对照 docs/arch/ARCH-persona-landscape.md §4.3 的 G1–G7。");
  process.exitCode = 1;
}
