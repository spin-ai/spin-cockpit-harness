/**
 * 会议：手改覆盖自动值、导入（JSON / Markdown）、合并三种模式。
 *
 * 口径：手改是**这一次会的快照**（不永久盖项目数据）；导入格式 = 导出格式。
 */
import assert from "node:assert/strict";
import {
  CELL_KEYS, meetingFromProjects, meetingToJson, meetingToMarkdown, mergeMeeting,
  normalizeMeeting, parseImport, resolveCells,
} from "../electron/meeting.mjs";

const check = (name, fn) => { fn(); console.log(`✓ ${name}`); };
const NOW = Date.UTC(2026, 10, 29);

await check("resolveCells：手写优先，空则用自动值，edited 能点名", () => {
  const brief = {
    name: "甲", goal: "三月上线", milestone: null,
    progress: { doneThisWeek: 1, inProgress: 2 }, ratio: 25,
    risks: [{ label: "1 次运行失败" }], asks: [{ label: "待评审需求", count: 2 }],
  };
  const empty = resolveCells({ overrides: {} }, brief);
  assert.match(empty.goal, /三月上线/);
  assert.match(empty.progress, /1 本周验收 · 2 进行中 · 25% 完成/);
  assert.match(empty.risks, /1 次运行失败/);
  assert.deepEqual(empty.edited, []);

  const edited = resolveCells({ overrides: { goals: "", goal: "改成六月", risks: "问 PM 排期" } }, brief);
  assert.equal(edited.goal, "改成六月");
  assert.match(edited.progress, /25%/, "没手改的格子仍用自动值");
  assert.deepEqual(edited.edited, ["goal", "risks"], "只有这两格被手改（asks 已合并进 risks）");
});

await check("normalizeMeeting：section 排序按 order 重排，空 overrides 不落库", () => {
  const m = normalizeMeeting({
    title: " 周三会 ", date: "2026-12-03",
    sections: [{ projectId: "p1", overrides: { goal: "  ", risks: "CI 红" }, order: 5 }],
  }, NOW);
  assert.equal(m.title, "周三会");
  assert.equal(m.sections.length, 1);
  assert.deepEqual(m.sections[0].overrides, { risks: "CI 红" }, "空白手改被丢掉");
  assert.equal(m.sections[0].order, 0, "order 重新从 0 排");
});

await check("导入 JSON：带 projectId 与 overrides；数组形式也认", () => {
  const one = parseImport(JSON.stringify({ title: "会", sections: [{ projectId: "p1", goal: "x" }] }));
  assert.equal(one.ok, true);
  assert.equal(one.meeting.sections[0].projectId, "p1");
  assert.equal(one.meeting.sections[0].overrides.goal, "x");

  const arr = parseImport(JSON.stringify([{ title: "临时议题" }]));
  assert.equal(arr.ok, true);
  assert.equal(arr.meeting.sections[0].projectId, null);
  assert.equal(arr.meeting.sections[0].title, "临时议题");
});

await check("导入 Markdown：## 分节 + 目标/风险 行 + 正文进 note", () => {
  const r = parseImport("# 周三会\n## 甲项目\n- 目标：三月上线\n- 风险：CI 红\n## 临时议题：发版\n今天只讨论排期");
  assert.equal(r.ok, true);
  assert.equal(r.meeting.sections.length, 2);
  assert.equal(r.meeting.sections[1].title, "临时议题：发版");
  assert.equal(r.meeting.sections[1].note, "今天只讨论排期");
});

await check("导入：认不出来要报错，不猜", () => {
  assert.equal(parseImport("").ok, false);
  assert.equal(parseImport("{坏的 json").ok, false);
  assert.equal(parseImport("随便一句话").ok, false);
  const bad = parseImport(JSON.stringify({ nope: 1 }));
  assert.equal(bad.ok, false);
});

await check("mergeMeeting：replace 保 id、merge 按项目/标题合并、new 另起一份", () => {
  const current = normalizeMeeting({
    id: "m1", title: "旧会", date: "2026-12-01",
    sections: [{ projectId: "p1", overrides: { goal: "旧目标" } }, { title: "议题 A" }],
  }, NOW);
  const incoming = { title: "新会", date: "2026-12-03", sections: [{ projectId: "p1", overrides: { goal: "新目标", risks: "CI" } }, { title: "议题 B" }] };

  const replaced = mergeMeeting(current, incoming, { mode: "replace", now: NOW });
  assert.equal(replaced.id, "m1", "id 不变");
  assert.equal(replaced.sections.length, 2, "整份替换");

  const merged = mergeMeeting(current, incoming, { mode: "merge", now: NOW });
  assert.equal(merged.sections.length, 3, "同项目合一条，议题 B 追加");
  const p1 = merged.sections.find((s) => s.projectId === "p1");
  assert.equal(p1.overrides.goal, "新目标", "同 key 覆盖");
  assert.equal(p1.overrides.risks, "CI", "新 key 追加");
  assert.ok(merged.sections.some((s) => s.title === "议题 A"), "旧议题保留");

  const fresh = mergeMeeting(current, incoming, { mode: "new", now: NOW });
  assert.equal(fresh.id, "", "新会议没有 id（由调用方分配）");
});

await check("导出：JSON 能原样导回，Markdown 含四格", () => {
  const m = meetingFromProjects(["p1"], NOW);
  m.title = "周三会";
  const json = meetingToJson(m);
  const back = parseImport(json);
  assert.equal(back.ok, true);
  assert.equal(back.meeting.sections[0].projectId, "p1");

  m.sections[0].overrides = { goal: "三月上线", risks: "CI 红" };
  const md = meetingToMarkdown(m, { p1: { name: "甲项目" } });
  assert.match(md, /# 周三会/);
  assert.match(md, /## 甲项目/);
  assert.match(md, /- 目标：三月上线/);
  assert.match(md, /- 风险与求助：CI 红/);
});

await check("CELL_KEYS 就是那三格（风险与求助合并）", () => {
  assert.deepEqual([...CELL_KEYS], ["goal", "progress", "risks"], "风险与求助是一格");
});
