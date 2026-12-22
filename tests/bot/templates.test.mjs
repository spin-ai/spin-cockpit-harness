/**
 * 内置模板：人格 / 职责 / 日程必须是能直接用的成品，不是占位。
 */

import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { BOT_TEMPLATES, botTemplate, templateSummaries } from "../../electron/bot/templates.mjs";
import { describeRoutine, normalizeRoutine } from "../../electron/bot/routine.mjs";
import { botSkill } from "../../electron/bot/skills.mjs";

await test("模板：每个都有职责与一句话说明，日程可规范化", () => {
  assert.ok(BOT_TEMPLATES.length >= 4);
  for (const t of BOT_TEMPLATES) {
    assert.ok(t.name, `${t.id} 缺名字`);
    assert.ok(t.line, `${t.id} 缺一句话说明`);
    assert.ok(t.persona?.mission, `${t.id} 缺 mission`);
    assert.ok(t.persona?.duty?.goal, `${t.id} 缺 duty.goal`);
    for (const id of t.skills || []) assert.ok(botSkill(id), `${t.id} 的技能 ${id} 不存在`);
    if (t.routine) {
      const r = normalizeRoutine(t.routine);
      assert.ok(["daily", "every", "once", "watch"].includes(r.kind));
      assert.ok(describeRoutine(r), `${t.id} 日程描述为空`);
      assert.ok(r.prompt && r.prompt.length > 10, `${t.id} 日程缺 prompt`);
    }
  }
  assert.equal(botTemplate("briefing")?.name, "早报");
  assert.equal(botTemplate("nope"), null);
  assert.equal(templateSummaries().length, BOT_TEMPLATES.length);
});

import { renderTemplateSkill } from "../../electron/bot/templates.mjs";
import { parseOwnSkill, readOwnSkills } from "../../electron/bot/skills.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

await test("模板包：摘要带自有技能与事件建议，SKILL.md 渲染后可被技能目录读回", () => {
  const rows = templateSummaries();
  assert.ok(rows.length >= 6);
  for (const row of rows) {
    assert.ok(Array.isArray(row.ownSkills) && row.ownSkills.length > 0, `${row.id} 缺模板自带技能`);
    assert.ok(Array.isArray(row.eventSuggestions) && row.eventSuggestions.length > 0, `${row.id} 缺事件建议`);
  }
  const tpl = rows.find((x) => x.id === "briefing");
  const md = renderTemplateSkill({ name: "每日值守", description: "先结论", body: "1. 看失败运行" });
  assert.match(md, /^---\nname: 每日值守/);
  const parsed = parseOwnSkill(md, { id: "own:daily-brief" });
  assert.equal(parsed.name, "每日值守");
  assert.match(parsed.body, /看失败运行/);
  // 模拟创建时深拷贝：写进 bot home 后下一轮读得到
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-tpl-skill-"));
  fs.mkdirSync(path.join(dir, "skills", "daily-brief"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "daily-brief", "SKILL.md"), md, "utf8");
  assert.equal(readOwnSkills(dir)[0].name, "每日值守");
  fs.rmSync(dir, { recursive: true, force: true });
});
