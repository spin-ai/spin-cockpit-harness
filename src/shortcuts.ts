/**
 * 快捷键唯一来源。
 *
 * 为什么单独一层：键帽、匹配、设置页清单原来分散在 6 处 if 链 + 一张手抄的
 * `SHORTCUTS` 数组里，加了键忘了登记、登记了没人处理都看不出来（2026-11-29：
 * 设置页漏了 ⌘⇧A / ⌘J / ⌘E / ⌘⇧C / ⌘S / ⌘⇧M / ⌘↵ 共 7 条）。
 *
 * 现在：
 * - 加键 = 这里加一条定义 + 在处理处调 `matchShortcut(e, "<id>")`；
 * - `npm run verify:shortcuts` 双向核对：有定义没处理 / 有处理没定义都算失败；
 * - 设置页「快捷键」直接渲染这张表，不再手抄。
 *
 * 绑定写法：`mod+shift+t`。`mod` 在 macOS 是 ⌘、其他平台是 Ctrl；
 * 修饰键严格匹配（没写的修饰键必须没按下），`+` / `-` 两个符号键不校验 Shift
 * （⌘+ 在 macOS 上实际按的是 ⇧=）。末尾写 `*` 表示 1–9 的序号键。
 *
 * 对照依据：`third-part/orca @ 14c614651` 的 `src/shared/keybindings/definitions-core-1..4.ts`，
 * 取舍见 `docs/product/COMPARE-shortcuts-orca.md`。
 */

export type ShortcutScope = "global" | "app" | "terminal" | "chat" | "editor" | "preview" | "settings";

export type ShortcutDef = {
  id: string;
  /** 设置页里的一行说明（中文，单语） */
  label: string;
  scope: ShortcutScope;
  /** macOS 的默认键（也是唯一权威；键帽由它推出来） */
  darwin: string[];
  /** Windows / Linux 的默认键；空数组 = 这条组合只给 macOS */
  other: string[];
  /** 需要额外说明的才写（系统级、只在某模式下生效…） */
  note?: string;
};

export const SHORTCUTS: readonly ShortcutDef[] = [
  // ── 全局 / 工作区 ────────────────────────────────────────────
  { id: "global.quickCapture", label: "快速记录到知识库", scope: "global", darwin: ["ctrl+alt+mod+k"], other: ["ctrl+alt+shift+k"], note: "系统级：应用在后台也能按" },
  { id: "app.palette", label: "命令面板", scope: "app", darwin: ["mod+k"], other: ["ctrl+k"] },
  { id: "app.quickOpen", label: "跳到文件", scope: "app", darwin: ["mod+p"], other: ["ctrl+p"] },
  { id: "app.assistant", label: "小龙", scope: "app", darwin: ["mod+shift+a"], other: ["ctrl+shift+a"] },
  { id: "app.settings", label: "设置", scope: "app", darwin: ["mod+,"], other: ["ctrl+,"] },
  { id: "app.addProject", label: "添加项目", scope: "app", darwin: ["mod+alt+p"], other: ["ctrl+alt+p"] },
  { id: "app.newThread", label: "新建对话", scope: "app", darwin: ["mod+n"], other: ["ctrl+n"] },
  { id: "app.newTask", label: "新建任务", scope: "app", darwin: ["mod+shift+n"], other: ["ctrl+shift+n"], note: "打开任务输入框；⌘N 才是新建对话" },
  { id: "app.newTerminal", label: "新建终端标签", scope: "app", darwin: ["mod+t"], other: ["ctrl+shift+t"], note: "终端里由终端处理，等价" },
  { id: "app.closePane", label: "关闭窗格 / 标签", scope: "app", darwin: ["mod+w"], other: ["ctrl+shift+w"], note: "终端里由终端处理，等价" },
  { id: "app.editTask", label: "编辑当前任务", scope: "app", darwin: ["mod+e"], other: ["ctrl+e"] },
  { id: "app.chatTab", label: "对话 / 终端 面切换", scope: "app", darwin: ["mod+j"], other: ["ctrl+j"] },
  // Windows / Linux 上 ⌃⇧T 已经给了「新建终端标签」（⌃T 是 shell 的 transpose），重开走 ⌃⌥T
  { id: "app.reopenTab", label: "重新打开刚关掉的标签", scope: "app", darwin: ["mod+shift+t"], other: ["ctrl+alt+t"] },
  { id: "app.toggleTodoPane", label: "展开 / 收起左栏（任务）", scope: "app", darwin: ["mod+b"], other: ["ctrl+b"] },
  { id: "app.toggleFilesPane", label: "展开 / 收起右栏（文件）", scope: "app", darwin: ["mod+shift+e"], other: ["ctrl+shift+e"] },
  { id: "app.maximizePane", label: "最大化 / 还原当前窗格", scope: "app", darwin: ["mod+shift+enter"], other: ["ctrl+shift+enter"] },
  { id: "app.projectByIndex", label: "切换到第 N 个项目", scope: "app", darwin: ["mod+*"], other: ["ctrl+*"] },
  { id: "app.threadNext", label: "下一条会话", scope: "app", darwin: ["j"], other: ["j"], note: "不在输入框里时生效" },
  { id: "app.threadPrev", label: "上一条会话", scope: "app", darwin: ["k"], other: ["k"], note: "不在输入框里时生效" },
  { id: "app.zoomIn", label: "界面放大", scope: "app", darwin: ["mod+="], other: ["ctrl+="], note: "终端聚焦时是终端字号" },
  { id: "app.zoomOut", label: "界面缩小", scope: "app", darwin: ["mod+-"], other: ["ctrl+-"], note: "终端聚焦时是终端字号" },
  { id: "app.zoomReset", label: "界面缩放回到自动", scope: "app", darwin: ["mod+0"], other: ["ctrl+0"] },

  // ── 对话 / 编辑器 / 预览 ─────────────────────────────────────
  { id: "chat.find", label: "在对话里查找", scope: "chat", darwin: ["mod+f"], other: ["ctrl+f"] },
  { id: "chat.copyLastAnswer", label: "复制最近一条回答", scope: "chat", darwin: ["mod+shift+c"], other: ["ctrl+shift+c"] },
  { id: "chat.modelMenu", label: "打开模型菜单", scope: "chat", darwin: ["ctrl+m"], other: ["ctrl+m"] },
  { id: "chat.thinkCycle", label: "切换思考档", scope: "chat", darwin: ["ctrl+t"], other: ["ctrl+t"] },
  { id: "editor.save", label: "保存文件", scope: "editor", darwin: ["mod+s"], other: ["ctrl+s"] },
  { id: "editor.toggleSource", label: "富文本 ⇄ 源码（Markdown）", scope: "editor", darwin: ["mod+shift+m"], other: ["ctrl+shift+m"] },
  { id: "preview.find", label: "在预览页里查找", scope: "preview", darwin: ["mod+f"], other: ["ctrl+f"] },
  { id: "preview.back", label: "预览后退", scope: "preview", darwin: ["mod+["], other: ["alt+arrowleft"] },
  { id: "preview.forward", label: "预览前进", scope: "preview", darwin: ["mod+]"], other: ["alt+arrowright"] },
  { id: "settings.find", label: "搜索设置项", scope: "settings", darwin: ["mod+f"], other: ["ctrl+f"] },

  // ── 终端 ────────────────────────────────────────────────────
  { id: "terminal.splitRight", label: "向右拆分", scope: "terminal", darwin: ["mod+d"], other: ["ctrl+shift+d"] },
  { id: "terminal.splitDown", label: "向下拆分", scope: "terminal", darwin: ["mod+shift+d"], other: ["ctrl+shift+alt+d"] },
  { id: "terminal.focusPane", label: "切换窗格", scope: "terminal", darwin: ["mod+alt+arrowleft", "mod+alt+arrowright", "mod+alt+arrowup", "mod+alt+arrowdown"], other: ["ctrl+alt+arrowleft", "ctrl+alt+arrowright", "ctrl+alt+arrowup", "ctrl+alt+arrowdown"] },
  { id: "terminal.find", label: "终端查找", scope: "terminal", darwin: ["mod+f"], other: ["ctrl+shift+f"] },
  { id: "terminal.newTab", label: "新建终端标签", scope: "terminal", darwin: ["mod+t"], other: ["ctrl+shift+t"] },
  { id: "terminal.closePane", label: "关闭当前窗格", scope: "terminal", darwin: ["mod+w"], other: ["ctrl+shift+w"] },
  { id: "terminal.cycleTab", label: "上一个 / 下一个标签", scope: "terminal", darwin: ["ctrl+tab", "ctrl+shift+tab"], other: ["ctrl+tab", "ctrl+shift+tab"] },
  { id: "terminal.cycleTabBracket", label: "上一个 / 下一个标签", scope: "terminal", darwin: ["mod+shift+[", "mod+shift+]"], other: [] },
  { id: "terminal.tabByIndex", label: "切换到第 N 个标签", scope: "terminal", darwin: ["mod+shift+*"], other: [] },
  { id: "terminal.zoomIn", label: "终端字号放大", scope: "terminal", darwin: ["mod+="], other: [] },
  { id: "terminal.zoomOut", label: "终端字号缩小", scope: "terminal", darwin: ["mod+-"], other: [] },
  { id: "terminal.zoomReset", label: "终端字号复位", scope: "terminal", darwin: ["mod+0"], other: [] },
  { id: "terminal.clear", label: "清屏", scope: "terminal", darwin: ["mod+shift+k"], other: ["ctrl+shift+k"] },
  { id: "terminal.selectAll", label: "全选终端文本", scope: "terminal", darwin: ["mod+a"], other: ["ctrl+shift+a"] },
  { id: "terminal.copy", label: "复制选中文本", scope: "terminal", darwin: ["mod+c"], other: ["ctrl+shift+c"], note: "没有选中时 ⌃C 仍然发给 shell" },
  { id: "terminal.paste", label: "粘贴到终端", scope: "terminal", darwin: [], other: ["ctrl+shift+v"], note: "macOS 用系统 ⌘V" },
  { id: "terminal.restart", label: "重新启动已退出的终端", scope: "terminal", darwin: ["mod+r"], other: ["ctrl+r"] },
];

export const SHORTCUT_SCOPES: { scope: ShortcutScope; title: string }[] = [
  { scope: "global", title: "系统级" },
  { scope: "app", title: "工作区" },
  { scope: "terminal", title: "终端" },
  { scope: "chat", title: "对话" },
  { scope: "editor", title: "编辑器" },
  { scope: "preview", title: "预览" },
  { scope: "settings", title: "设置页" },
];

function detectMac(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac/i.test(navigator.platform || navigator.userAgent || "");
}
const IS_MAC = detectMac();
export const isMacPlatform = () => IS_MAC;

/** 设置页 / 菜单里的键帽：macOS 用符号，其他平台用 Ctrl+Shift+T */
const MOD_SYMBOL: Record<string, string> = { mod: "⌘", meta: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
const MOD_WORD: Record<string, string> = { mod: "Ctrl", meta: "Win", ctrl: "Ctrl", alt: "Alt", shift: "Shift" };
const KEY_LABEL: Record<string, string> = {
  enter: "↵", esc: "Esc", tab: "Tab", backspace: "⌫", delete: "⌦", space: "Space",
  arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓",
  "=": "+", "-": "-", "[": "[", "]": "]", ",": ",", "/": "/", "*": "1…9",
  plus: "+", minus: "-",
};
const ARROWS = new Set(["arrowleft", "arrowright", "arrowup", "arrowdown"]);

export type ParsedBinding = { mod: boolean; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string };

/**
 * 只要求这四个修饰键 + key/code：原生 KeyboardEvent 和 React 的合成事件都能直接传进来，
 * 免得每个组件写 `e.nativeEvent` 又是一种「各写各的」。
 */
export type KeyEventLike = {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

export function parseBinding(binding: string): ParsedBinding {
  const out: ParsedBinding = { mod: false, meta: false, ctrl: false, alt: false, shift: false, key: "" };
  for (const token of binding.split("+")) {
    if (token === "mod" || token === "meta" || token === "ctrl" || token === "alt" || token === "shift") out[token] = true;
    else out.key = token;
  }
  return out;
}

const CODE_TO_TOKEN: Record<string, string> = {
  BracketLeft: "[", BracketRight: "]", Equal: "=", Minus: "-", Comma: ",", Period: ".", Slash: "/",
  Semicolon: ";", Quote: "'", Backquote: "`", Backslash: "\\", Space: "space", Enter: "enter",
  NumpadEnter: "enter", Tab: "tab", Escape: "esc", Backspace: "backspace", Delete: "delete",
  ArrowLeft: "arrowleft", ArrowRight: "arrowright", ArrowUp: "arrowup", ArrowDown: "arrowdown",
  NumpadAdd: "plus", NumpadSubtract: "-",
  /** 字母键：布局不同（德语 Cmd+Z 之类）也按物理键匹配 */
  KeyA: "a", KeyB: "b", KeyC: "c", KeyD: "d", KeyE: "e", KeyF: "f", KeyG: "g", KeyH: "h", KeyI: "i",
  KeyJ: "j", KeyK: "k", KeyL: "l", KeyM: "m", KeyN: "n", KeyO: "o", KeyP: "p", KeyQ: "q", KeyR: "r",
  KeyS: "s", KeyT: "t", KeyU: "u", KeyV: "v", KeyW: "w", KeyX: "x", KeyY: "y", KeyZ: "z",
};

function normalizeEventKey(key: string): string {
  const low = key.toLowerCase();
  if (low === "escape") return "esc";
  if (low === " " || low === "spacebar") return "space";
  if (low === "del") return "delete";
  return low;
}

/** 同一个物理键可能给出不同的 `key`（⇧[ 是 `{`、数字键盘是 `Add`）：两路都认 */
function eventKeyCandidates(e: KeyEventLike): string[] {
  const out = [normalizeEventKey(e.key)];
  const byCode = e.code ? CODE_TO_TOKEN[e.code] : undefined;
  if (byCode && !out.includes(byCode)) out.push(byCode);
  return out;
}

const PLUS_KEYS = new Set(["=", "+", "plus"]);
const MINUS_KEYS = new Set(["-", "_", "minus"]);

function keyMatches(e: KeyEventLike, token: string): boolean {
  const candidates = eventKeyCandidates(e);
  if (token === "=" || token === "plus") return candidates.some((k) => PLUS_KEYS.has(k));
  if (token === "-" || token === "minus") return candidates.some((k) => MINUS_KEYS.has(k));
  return candidates.includes(token);
}

/** `mod` 按平台折成 ⌘ / Ctrl；没写的修饰键必须没按下 */
function modsMatch(e: KeyEventLike, p: ParsedBinding, mac: boolean): boolean {
  const meta = mac ? p.mod || p.meta : p.meta;
  const ctrl = mac ? p.ctrl : p.mod || p.ctrl;
  const shiftImplied = p.key === "=" || p.key === "plus" || p.key === "-" || p.key === "minus";
  return Boolean(e.metaKey) === meta && Boolean(e.ctrlKey) === ctrl && Boolean(e.altKey) === p.alt && (shiftImplied || Boolean(e.shiftKey) === p.shift);
}

function bindingsOf(def: ShortcutDef, mac: boolean): string[] {
  return mac ? def.darwin : def.other;
}

const BY_ID = new Map(SHORTCUTS.map((def) => [def.id, def]));

export function shortcutDef(id: string): ShortcutDef | undefined {
  return BY_ID.get(id);
}

/** 命中的那条绑定原文（用来区分同一个 id 的多个方向键）；没命中返回 null */
export function matchedBinding(e: KeyEventLike, id: string, mac = IS_MAC): string | null {
  const def = BY_ID.get(id);
  if (!def) return null;
  for (const binding of bindingsOf(def, mac)) {
    const parsed = parseBinding(binding);
    if (parsed.key === "*") continue;
    if (!modsMatch(e, parsed, mac)) continue;
    if (keyMatches(e, parsed.key)) return binding;
  }
  return null;
}

export function matchShortcut(e: KeyEventLike, id: string, mac = IS_MAC): boolean {
  return matchedBinding(e, id, mac) !== null;
}

/** 序号键（`mod+*`）：返回 1–9，没命中返回 null */
export function matchShortcutDigit(e: KeyEventLike, id: string, mac = IS_MAC): number | null {
  const def = BY_ID.get(id);
  if (!def) return null;
  const byKey = /^[1-9]$/.test(e.key) ? Number(e.key) : null;
  const byCode = (e.code ?? "").match(/^(?:Digit|Numpad)([1-9])$/);
  const digit = byKey ?? (byCode ? Number(byCode[1]) : null);
  if (!digit) return null;
  for (const binding of bindingsOf(def, mac)) {
    const parsed = parseBinding(binding);
    if (parsed.key !== "*") continue;
    if (modsMatch(e, parsed, mac)) return digit;
  }
  return null;
}

/**
 * 输入中（文本框 / 富文本 / 代码编辑器）不该被全局组合键抢走。
 * xterm 的 helper textarea 是终端自己用来收键盘的，不算「输入中」。
 */
export function isEditingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.classList?.contains("xterm-helper-textarea")) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(el.closest('[contenteditable="true"], [contenteditable=""], .ProseMirror, .cm-content'));
}

function formatToken(token: string, mac: boolean): string {
  return mac ? (MOD_SYMBOL[token] ?? KEY_LABEL[token] ?? token.toUpperCase()) : (MOD_WORD[token] ?? KEY_LABEL[token] ?? token.toUpperCase());
}

function formatBinding(binding: string, mac: boolean): string {
  return binding.split("+").map((token) => formatToken(token, mac)).join(mac ? " " : "+");
}

/** 键帽：⌘ ⇧ T / Ctrl+Shift+T；四个方向键合成 ⌘ ⌥ ←→↑↓ */
export function shortcutKeys(def: ShortcutDef, mac = IS_MAC): string {
  const list = bindingsOf(def, mac);
  if (!list.length) return "";
  const arrowOnly = list.every((b) => ARROWS.has(b.split("+").at(-1) ?? ""));
  if (arrowOnly && list.length === 4) {
    const mods = list[0].split("+").slice(0, -1);
    return [...mods.map((token) => formatToken(token, mac)), "←→↑↓"].join(mac ? " " : "+");
  }
  return list.map((binding) => formatBinding(binding, mac)).join(" / ");
}

/** 菜单 / 面板里给某个动作的键帽提示（不在表里或当前平台没绑定 → 空） */
export function keyHint(id: string): string {
  const def = BY_ID.get(id);
  return def ? shortcutKeys(def) : "";
}

export type ShortcutRow = { id: string; keys: string; label: string; note?: string };

/** 设置页用：按 scope 分组，只列当前平台真的有绑定的条目 */
export function shortcutRows(mac = IS_MAC): { scope: ShortcutScope; title: string; rows: ShortcutRow[] }[] {
  return SHORTCUT_SCOPES.map(({ scope, title }) => ({
    scope,
    title,
    rows: SHORTCUTS.filter((def) => def.scope === scope && bindingsOf(def, mac).length > 0)
      .map((def) => ({ id: def.id, keys: shortcutKeys(def, mac), label: def.label, note: def.note })),
  })).filter((group) => group.rows.length > 0);
}
