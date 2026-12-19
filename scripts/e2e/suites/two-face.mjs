#!/usr/bin/env node
/**
 * 「一次运行的两面：对话 / 终端」互相迁移（ARCH-terminal-ux §7）。
 *
 * 验证四条契约，都在真实窗口里点出来（不 mock React 状态）：
 *  1. 对话面 → 终端面：对话面「全局进展」里的「终端」按钮把已创建的 pty 接管成标签并激活；
 *  2. 终端面 → 对话面：标签栏右侧 `对话 | 终端` 一组按钮，点「对话」只切面、不新增标签；
 *  3. 对话面 → 终端面（第二种入口）：产出卡上的「在终端里继续」跳回**同一条** pty 标签；
 *  4. 两条 run 的两面不会串：不同 run 绑不同 terminalId。
 *
 * 跑法（runner 会自己起一个隔离 userData 的实例并传端口）：
 *   npm run test:e2e -- --suite=two-face
 */
import { attach } from "../harness.mjs";

const port = Number(process.argv[2] || 9223);
const { evaluate, close } = await attach(port);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(true);
    console.log(`PASS ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL ${name}\n${String(err?.stack || err?.message || err)}`);
  }
};
const q = (expr) => evaluate(expr);
const waitFor = async (expr, label, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await q(`(()=>{ try { return Boolean(${expr}); } catch { return false; } })()`)) return true;
    await sleep(200);
  }
  throw new Error(`超时等待：${label}`);
};
const stateOf = () => q("window.harness.getState()");
const action = async (type, payload = {}) => {
  const r = await q(`(async()=>await window.harness.action(${JSON.stringify(type)},${JSON.stringify(payload)}))()`);
  return r && Object.prototype.hasOwnProperty.call(r, "result") ? r.result : r;
};
const clickFace = (label) => q(`[...document.querySelectorAll('.term-face-btn')].find(b=>b.textContent.trim()===${JSON.stringify(label)})?.click()`);
const activeTab = () => q(`({ id: document.querySelector('.term-tab.on')?.getAttribute('data-tab-id') || '', title: (document.querySelector('.term-tab.on')?.textContent || '').trim() })`);
/** 「全局进展」在对话面头部「…」菜单里，默认收起 */
const openProgress = async () => {
  await q(`(document.querySelector('.chat-float-head .row-menu-trigger') || document.querySelector('.row-menu-trigger'))?.click()`);
  await sleep(350);
  await q(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('全局进展'))?.click()`);
  await sleep(350);
};

await waitFor("document.querySelector('.app') && window.harness", "首屏");
const s0 = await stateOf();
const todo = await action("createTodo", { title: "两面 e2e", priority: "P1" });
const createTerm = (command, todoId) => q(`window.harness.createTerminal(${JSON.stringify(s0.projectPath)}, ${JSON.stringify({ command, todoId, projectId: s0.activeProjectId, cols: 100, rows: 24 })})`);

const cat = await createTerm("cat", todo.id);
await sleep(900);
console.log(`[ctx] todo=${todo.key} terminal=${cat.id}`);

let firstTab = null;

await check("① 对话面 → 终端面：进度条「终端」接管 pty 并激活标签", async () => {
  await openProgress();
  const clicked = await q(`(()=>{
    const row = [...document.querySelectorAll('.chat-progress-row')].find(r=>r.textContent.includes(${JSON.stringify(todo.key)}));
    if (!row) return false;
    const b = [...row.querySelectorAll('button')].find(x=>x.textContent.trim()==='终端');
    if (!b) return false;
    b.click(); return true;
  })()`);
  if (!clicked) throw new Error("进度行里没有这条任务的「终端」按钮");
  await waitFor(`document.querySelector('.term-tab.on')?.getAttribute('data-tab-id') !== 'chat'`, "切到终端标签");
  firstTab = await activeTab();
});

await check("② 终端面出现「对话 | 终端」，两个都可用且当前在终端面", async () => {
  await waitFor(`document.querySelector('.term-face')`, ".term-face");
  const info = await q(`[...document.querySelectorAll('.term-face-btn')].map(b=>({t:b.textContent.trim(), disabled:b.disabled, on:b.classList.contains('on')}))`);
  if (info.length !== 2) throw new Error(`不是一组两个按钮：${JSON.stringify(info)}`);
  if (info.some((b) => b.disabled)) throw new Error("有按钮被禁用（这条 run 明明有 pty）");
  if (!info.find((b) => b.t === "终端")?.on) throw new Error("终端面没高亮");
});

await check("③ 终端面 → 对话面：点「对话」只切面、不新增标签", async () => {
  const before = await q(`document.querySelectorAll('.term-tab[data-tab-id]').length`);
  await clickFace("对话");
  await waitFor(`document.querySelector('.term-face-btn.on')?.textContent.trim()==='对话'`, "对话面高亮");
  const after = await q(`document.querySelectorAll('.term-tab[data-tab-id]').length`);
  if (after !== before) throw new Error(`切面新增了标签（${before} → ${after}）`);
});

await check("④ 对话面 → 终端面：点「终端」回到同一条 pty 标签", async () => {
  await clickFace("终端");
  await waitFor(`document.querySelector('.term-face-btn.on')?.textContent.trim()==='终端'`, "终端面高亮");
  const after = await activeTab();
  if (!after.id || after.id === "chat") throw new Error("没有回到终端标签");
  if (firstTab?.id && after.id !== firstTab.id) throw new Error(`回到的不是原来那条标签（${firstTab.id} → ${after.id}）`);
});

// 已结算、带结果的 run（pwd 打印一行就退出；工作区可能是空目录，用 ls 会拿到空输出）
const done = await createTerm("pwd", todo.id);
const finished = await (async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const s = await stateOf();
    const run = (s.runs || []).find((r) => r.terminalId === done.id);
    if (run && ["completed", "failed", "cancelled"].includes(run.status) && (run.result || run.error)) return run;
    await sleep(300);
  }
  return null;
})();
console.log(`[ctx] finished run=${finished?.id} status=${finished?.status}`);

await check("⑤ 对话面产出卡「在终端里继续」跳回终端面", async () => {
  if (!finished) throw new Error("pwd 的 run 没结算出结果（前置条件没满足）");
  await clickFace("对话");
  await waitFor(`document.querySelector('.run-focus')`, "RunFocusCard");
  const clicked = await q(`(()=>{ const b=[...document.querySelectorAll('.run-focus .link')].find(x=>x.textContent.includes('在终端里继续')); if(!b) return false; b.click(); return true; })()`);
  if (!clicked) throw new Error("产出卡上没有「在终端里继续」");
  try {
    await waitFor(`document.querySelector('.term-face-btn.on')?.textContent.trim()==='终端'`, "跳回终端面");
  } catch (err) {
    const after = await q(`({ face: document.querySelector('.term-face-btn.on')?.textContent.trim() || '', tabs: [...document.querySelectorAll('.term-tab')].map(t=>t.textContent.trim().slice(0,12)) })`);
    throw new Error(`${err.message} · ${JSON.stringify(after)}`);
  }
});

await check("⑥ 不同 run 绑不同 pty（两面不会串成同一条）", async () => {
  const s = await stateOf();
  const runs = (s.runs || []).filter((r) => r.todoId === todo.id);
  if (runs.length < 2) throw new Error(`run 数量不对：${runs.length}`);
  if (new Set(runs.map((r) => r.terminalId)).size !== runs.length) throw new Error("两条 run 绑到同一条 pty");
});

const failed = results.filter((r) => !r).length;
console.log(`\n两面迁移: ${results.length - failed}/${results.length} 项`);
try { await close?.(); } catch { /* ignore */ }
if (failed) process.exitCode = 1;
