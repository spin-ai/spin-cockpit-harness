/**
 * 聊天丝滑度相关的纯逻辑自检（对齐 ZCode 的滚动锚定 / 流式增量语义）。
 *
 *   npm test -- chat-smooth
 *
 * 锁三件事：
 *   1) 流式增量按 from 偏移拼到 state 上 —— snapshot 先到 / delta 先到 / 丢一帧重叠，
 *      结果都等于「主进程那边的完整正文」，不会重复也不会丢字；
 *   2) 跟随态只由用户滚动决定：程序化贴底 / 测高 / 补历史不改变 FOLLOWING；
 *   3) 内容变化：跟随中贴底，已解除保持阅读位置；内容不足一屏视作可跟随。
 */
import assert from "node:assert/strict";
import { mergeStreamText, pushChatDelta } from "../src/components/chat/useChatDelta.ts";
import { createChatDeltaBatcher } from "../electron/chat-stream.mjs";
import {
  BOTTOM_ANCHOR_EPSILON_PX,
  anchorActionAfterContentChange,
  isAtBottom,
  isScrollable,
  resolveFollowingAfterScroll,
} from "../src/components/chat/scrollAnchor.ts";

// ---- 1. 增量合并 ----
const map = new Map();
pushChatDelta(map, { threadId: "t1", messageId: "m1", kind: "text", from: 0, delta: "你好" });
pushChatDelta(map, { threadId: "t1", messageId: "m1", kind: "text", from: 2, delta: "，世界" });
let p = map.get("m1");
assert.equal(p.text, "你好，世界");

// state 还没追上：整段叠上去
assert.equal(mergeStreamText("你", p), "你好，世界");
// state 追到一半：只补还没到的部分
assert.equal(mergeStreamText("你好，", p), "你好，世界");
// state 已追上：原样返回（不重复）
assert.equal(mergeStreamText("你好，世界", p), "你好，世界");
assert.equal(mergeStreamText("你好，世界！", p), "你好，世界！");

// 重叠的一帧：保留覆盖更远的那份，不重复拼接
pushChatDelta(map, { threadId: "t1", messageId: "m1", kind: "text", from: 2, delta: "，世界" });
assert.equal(map.get("m1").text, "你好，世界");
// 跳号（中间丢了一帧）：重置到新偏移，至少不会把旧前缀再接一遍
pushChatDelta(map, { threadId: "t1", messageId: "m1", kind: "text", from: 99, delta: "尾部" });
assert.deepEqual(map.get("m1"), { from: 99, text: "尾部" });

// ---- 2. 跟随态只认用户滚动 ----
const atBottom = { scrollTop: 900, viewportHeight: 400, contentHeight: 1400 }; // 距底 100 → 不算贴底? 1400-400-900=100
assert.equal(isAtBottom({ scrollTop: 1000, viewportHeight: 400, contentHeight: 1400 }), true);
assert.equal(isAtBottom({ scrollTop: 960, viewportHeight: 400, contentHeight: 1400 }), true); // 距底 40 ≤ 48
assert.equal(isAtBottom({ scrollTop: 930, viewportHeight: 400, contentHeight: 1400 }), false); // 距底 70
assert.equal(BOTTOM_ANCHOR_EPSILON_PX, 48);

// 用户上翻离底 → 解除跟随
assert.equal(resolveFollowingAfterScroll({ following: true, metrics: atBottom, source: "user" }), false);
// 用户滚回底部 → 恢复跟随
assert.equal(resolveFollowingAfterScroll({ following: false, metrics: { scrollTop: 1000, viewportHeight: 400, contentHeight: 1400 }, source: "user" }), true);
// 程序化贴底 / 测高补偿：不改变意图（离底状态不能被自己拉回）
assert.equal(resolveFollowingAfterScroll({ following: false, metrics: { scrollTop: 1000, viewportHeight: 400, contentHeight: 1400 }, source: "programmatic" }), false);
assert.equal(resolveFollowingAfterScroll({ following: false, metrics: atBottom, source: "layout" }), false);
// 内容不足一屏：没有可保留的阅读位置 → 视为可跟随
const short = { scrollTop: 0, viewportHeight: 400, contentHeight: 120 };
assert.equal(isScrollable(short), false);
assert.equal(resolveFollowingAfterScroll({ following: false, metrics: short, source: "user" }), true);

// ---- 3. 内容变化后的动作 ----
assert.equal(anchorActionAfterContentChange({ following: true, metrics: atBottom }), "stick");
assert.equal(anchorActionAfterContentChange({ following: false, metrics: atBottom }), "hold");
assert.equal(anchorActionAfterContentChange({ following: false, metrics: short }), "stick");

// ---- 4. 主进程合帧器：一帧内同一 message 的连续增量合成一条，跨 message 各发各的 ----
{
  const sent = [];
  const timers = [];
  const batcher = createChatDeltaBatcher({
    frameMs: 16,
    schedule: (fn) => { timers.push(fn); return timers.length; },
    cancel: () => {},
    send: (items) => sent.push(items),
  });
  batcher.push({ threadId: "t1", messageId: "m1", kind: "text", from: 0, delta: "你" });
  batcher.push({ threadId: "t1", messageId: "m1", kind: "text", from: 1, delta: "好" });
  batcher.push({ threadId: "t1", messageId: "m2", kind: "thought", from: 0, delta: "想" });
  assert.equal(sent.length, 0, "一帧内不该立刻发");
  assert.equal(timers.length, 1, "一帧只排一次定时器");
  timers[0]();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], [
    { threadId: "t1", messageId: "m1", kind: "text", from: 0, delta: "你好" },
    { threadId: "t1", messageId: "m2", kind: "thought", from: 0, delta: "想" },
  ]);
  // flush：不等帧，立刻把排队的发掉（收尾 / 新行落地时用）
  batcher.push({ threadId: "t1", messageId: "m1", kind: "text", from: 2, delta: "！" });
  batcher.flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[1][0].delta, "！");
  assert.equal(batcher.pending(), 0);
}

console.log("chat smooth: ok");
