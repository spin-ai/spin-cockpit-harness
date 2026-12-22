/**
 * 技能包：内容必须能直接用；未知 id 不炸；正文不重。
 */

import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { BOT_SKILLS, botSkill, skillSummaries, skillsFor } from "../../electron/bot/skills.mjs";
import { compileContext } from "../../electron/bot/index.mjs";

await test("技能：id 唯一、描述与正文非空", () => {
  assert.ok(BOT_SKILLS.length >= 4);
  assert.equal(new Set(BOT_SKILLS.map((s) => s.id)).size, BOT_SKILLS.length);
  for (const s of BOT_SKILLS) {
    assert.ok(s.name && s.description && s.body, `${s.id} 缺内容`);
    assert.ok(s.body.length > 30, `${s.id} 正文太短`);
  }
  assert.equal(botSkill("nope"), null);
  assert.deepEqual(skillsFor(["status-brief", "nope"]).map((s) => s.id), ["status-brief"]);
  assert.equal(skillSummaries().every((s) => !("body" in s)), true, "列表不带正文");
});

await test("技能进 system prompt，并有 2400 字符硬上限", () => {
  const out = compileContext(
    { name: "PM", capability: "read", persona: {} },
    "",
    { proactive: false, skills: skillsFor(["status-brief", "pr-review"]) },
  );
  assert.match(out.system, /技能（需要时按里面的步骤做/);
  assert.match(out.system, /第一句给结论/);
  assert.ok(out.sectionChars.skills > 0);
  const huge = [{ id: "x", name: "大", body: "技".repeat(5000) }];
  const capped = compileContext({ name: "PM", capability: "read", persona: {} }, "", { proactive: false, skills: huge });
  assert.ok(capped.sectionChars.skills <= 2400);
});

// P2-1：自有技能目录（skills/<name>/SKILL.md）：放进去下一轮生效，删掉即下线，只补不写
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseOwnSkill, readOwnSkills } from "../../electron/bot/skills.mjs";
import { createBots } from "../../electron/bot/index.mjs";
import { makeBot } from "./_harness.mjs";

await test("自有技能：frontmatter + 标题解析，正文限制长度", () => {
  const parsed = parseOwnSkill("---\nname: 发布核对\ndescription: 一次只做一件事\n---\n# 标题会被吃掉\n\n先看阻塞，再看 CI。", { id: "own:release" });
  assert.equal(parsed.id, "own:release");
  assert.equal(parsed.name, "发布核对");
  assert.equal(parsed.description, "一次只做一件事");
  assert.equal(parsed.own, true);
  assert.match(parsed.body, /先看阻塞/);
  assert.doesNotMatch(parsed.body, /标题会被吃掉/);
  assert.match(parseOwnSkill("# 只有标题\n正文", { id: "own:x" }).body, /正文/);
  assert.equal(parseOwnSkill("", { id: "own:empty" }), null);
  assert.ok(parseOwnSkill("x".repeat(9999), { id: "own:big" }).body.length <= 4000);
});

await test("自有技能：读目录只读 md / SKILL.md，坏文件 / 符号链接跳过，删掉即消失", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-own-skills-"));
  fs.mkdirSync(path.join(dir, "skills", "deploy"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "deploy", "SKILL.md"), "---\nname: 发布\n---\n先跑 e2e。", "utf8");
  fs.writeFileSync(path.join(dir, "skills", "quick.md"), "# 快查\n一句话查清楚。", "utf8");
  fs.mkdirSync(path.join(dir, "skills", "empty"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "empty", "SKILL.md"), "", "utf8");
  const listed = readOwnSkills(dir);
  assert.deepEqual(listed.map((s) => s.id), ["own:deploy", "own:quick"]);
  assert.equal(listed[0].name, "发布");
  assert.match(listed[1].body, /一句话查清楚/);

  fs.rmSync(path.join(dir, "skills", "deploy"), { recursive: true, force: true });
  assert.deepEqual(readOwnSkills(dir).map((s) => s.id), ["own:quick"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

await test("自有技能：下一轮进 system（含删掉后不再出现），不占内置技能开关", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-own-skills-run-"));
  const skillDir = path.join(dir, "skills", "deploy");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: 发布核对\n---\n先看阻塞再发版。", "utf8");
  const seen = [];
  const st = { state: { bots: [], botTurns: [], todos: [], messages: [], threads: [] }, persist() {} };
  const bots = createBots({
    store: st,
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), entrySearch: () => [], noteList: () => [] }),
    now: () => new Date(2026, 11, 20, 12).getTime(),
    key: () => "k",
    ownSkills: () => readOwnSkills(dir),
    chatStream: async (messages) => { seen.push(messages[0].content); return { text: "好。", usage: {} }; },
  });
  const b = makeBot(bots);
  await bots.reply(b, "看看发布前要做什么", { onDelta: () => {} });
  assert.match(seen.at(-1), /发布核对/);
  assert.match(seen.at(-1), /先看阻塞再发版/);
  assert.ok(seen.at(-1).length < 12000);
  fs.rmSync(skillDir, { recursive: true, force: true });
  await bots.reply(b, "现在呢", { onDelta: () => {} });
  assert.doesNotMatch(seen.at(-1), /先看阻塞再发版/);
  fs.rmSync(dir, { recursive: true, force: true });
});
