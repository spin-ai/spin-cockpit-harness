/**
 * 群内同事消息（peer mail）：只送到人、只在同一话题、只送 pending；
 * prompt 里要说明是谁问的，且不冒充 owner。
 */

import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { isCrossContextMail, mailPrompt, pendingMailsFor } from "../../electron/bot/mail.mjs";

const MAILS = [
  { id: "m1", fromBotId: "a", toBotId: "b", groupId: "g", threadId: "t1", kind: "question", body: "CI 为什么红", status: "pending" },
  { id: "m2", fromBotId: "a", toBotId: "b", groupId: "g", threadId: "t1", kind: "handoff", body: "改一下 README", status: "answered" },
  { id: "m3", fromBotId: "c", toBotId: "b", groupId: "g", threadId: null, kind: "status", body: "发布完成", status: "pending" },
  { id: "m4", fromBotId: "a", toBotId: "d", groupId: "g", threadId: "t1", kind: "question", body: "不是给 b 的", status: "pending" },
];

await test("待回复：按群 / 话题 / 收件人 / pending 过滤；默认话题用 main", () => {
  assert.deepEqual(pendingMailsFor(MAILS, { groupId: "g", threadId: "t1", toBotId: "b" }).map((m) => m.id), ["m1"]);
  assert.deepEqual(pendingMailsFor(MAILS, { groupId: "g", threadId: "", toBotId: "b" }).map((m) => m.id), ["m3"]);
  assert.deepEqual(pendingMailsFor(MAILS, { groupId: "g", threadId: "t1", toBotId: "d" }).map((m) => m.id), ["m4"]);
  assert.deepEqual(pendingMailsFor(MAILS, { groupId: "g", threadId: "t1", toBotId: "b", excludeIds: ["m1"] }), []);
});

await test("prompt：带发送者与问题，标注只是背景，且能截断", () => {
  const text = mailPrompt([MAILS[0]], { a: "PM · 项目经理" }, 1200, { g: "发布群" });
  assert.match(text, /PM · 项目经理（群「发布群」） 问你/);
  assert.match(text, /CI 为什么红/);
  assert.match(text, /只作背景/);
  assert.ok(text.length <= 1200);
  assert.equal(mailPrompt([], {}), "");
  const dm = mailPrompt([{ ...MAILS[0], groupId: "" }], { a: "PM" });
  assert.match(dm, /PM（私聊） 问你/, "1:1 来源标成私聊");
});

await test("跨群 / 独立收件箱：anyContext 取全部 pending，isCrossContextMail 标识回投目标", () => {
  const cross = [
    ...MAILS,
    { id: "m5", fromBotId: "a", toBotId: "b", groupId: "g2", threadId: null, kind: "question", body: "从另一个群问", status: "pending" },
    { id: "m6", fromBotId: "a", toBotId: "b", groupId: "", threadId: "th-1", kind: "handoff", body: "从私聊交办", status: "pending" },
  ];
  const all = pendingMailsFor(cross, { toBotId: "b", anyContext: true }).map((m) => m.id);
  assert.deepEqual(all.sort(), ["m1", "m3", "m5", "m6"].sort());
  assert.deepEqual(pendingMailsFor(cross, { groupId: "g", threadId: "t1", toBotId: "b" }).map((m) => m.id), ["m1"], "默认仍是同群同话题");
  assert.equal(isCrossContextMail(cross[0], { groupId: "g", threadId: "t1" }), false);
  assert.equal(isCrossContextMail(cross[4], { groupId: "g", threadId: "t1" }), true);
  assert.equal(isCrossContextMail(cross[5], { groupId: "g", threadId: "t1" }), true);
});
