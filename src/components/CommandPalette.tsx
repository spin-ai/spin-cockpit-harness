import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { SearchIcon } from "./Icons";

export type CommandKind = "command" | "task" | "session" | "file";
export type CommandScope = "all" | "commands" | "tasks" | "files";
export type Command = {
  id: string;
  label: string;
  hint?: string;
  group?: string;
  kind?: CommandKind;
  run: () => void;
};

/** 一次最多渲染多少行：文件索引可能上万条，靠继续输入缩小范围 */
const PALETTE_LIMIT = 60;
const HISTORY_KEY = "cmh.palette.history.v1";
const SCOPES: { id: CommandScope; label: string; prefix?: string }[] = [
  { id: "all", label: "全部" },
  { id: "commands", label: "命令", prefix: ">" },
  { id: "tasks", label: "任务", prefix: "#" },
  { id: "files", label: "文件", prefix: "@" },
];

function readHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 8) : [];
  } catch { return []; }
}
function rememberQuery(q: string) {
  const value = q.trim();
  if (!value) return;
  try {
    const next = [value, ...readHistory().filter((x) => x !== value)].slice(0, 8);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

function kindOf(command: Command): CommandKind {
  return command.kind || "command";
}

function matchesScope(command: Command, scope: CommandScope): boolean {
  if (scope === "all") return true;
  const kind = kindOf(command);
  if (scope === "commands") return kind === "command";
  if (scope === "tasks") return kind === "task" || kind === "session";
  return kind === "file";
}

/**
 * 命令面板：⌘K 全量搜索，⌘P 直接落到文件范围。
 * 支持 ZCode 的范围前缀 `>` 命令 / `#` 任务与对话 / `@` 文件，以及最近搜索。
 * `lazyCommands` = 文件索引那种大列表：非文件范围只在输入关键词后参与搜索。
 */
export function CommandPalette({
  open, onClose, commands, lazyCommands = [], initialScope = "all",
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  lazyCommands?: Command[];
  initialScope?: CommandScope;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [scope, setScope] = useState<CommandScope>(initialScope);
  const [history, setHistory] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const prefix = q.trimStart()[0];
  const explicitScope: CommandScope | null = prefix === ">" ? "commands" : prefix === "#" ? "tasks" : prefix === "@" ? "files" : null;
  const effectiveScope = explicitScope ?? scope;
  const rawQuery = explicitScope ? q.trimStart().slice(1).trimStart() : q;

  const matched = useMemo(() => {
    const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const scoped = commands.filter((command) => matchesScope(command, effectiveScope));
    let pool: Command[];
    if (effectiveScope === "files") pool = lazyCommands;
    else if (tokens.length) pool = [...scoped, ...lazyCommands.filter((command) => matchesScope(command, effectiveScope))];
    else pool = scoped;
    return pool.filter((command) => {
      if (!tokens.length) return true;
      const hay = `${command.label} ${command.hint || ""} ${command.group || ""}`.toLowerCase();
      return tokens.every((token) => hay.includes(token));
    });
  }, [commands, lazyCommands, rawQuery, effectiveScope]);
  const list = useMemo(() => matched.slice(0, PALETTE_LIMIT), [matched]);
  const hiddenCount = matched.length - list.length;

  useEffect(() => {
    if (!open) return;
    setQ("");
    setIdx(0);
    setScope(initialScope);
    setHistory(readHistory());
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, initialScope]);
  useEffect(() => { setIdx(0); }, [q, scope]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(".palette-item.on")?.scrollIntoView({ block: "nearest" });
  }, [idx, list.length]);

  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    if (!root) return;
    const items = () => [...root.querySelectorAll<HTMLElement>("input,button")].filter((el) => !(el as HTMLButtonElement).disabled);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const nodes = items();
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  const exec = (command?: Command) => {
    if (!command) return;
    rememberQuery(rawQuery);
    command.run();
    onClose();
  };
  const placeholder = effectiveScope === "files"
    ? "输入文件名或路径…"
    : effectiveScope === "tasks"
      ? "搜索任务或对话…"
      : effectiveScope === "commands"
        ? "搜索命令…"
        : "搜索命令、任务、会话、文件…（> 命令  # 任务  @ 文件）";

  return (
    <div className="modal-mask" onClick={onClose}>
      <div ref={rootRef} className="modal palette" role="dialog" aria-modal="true" aria-label="命令面板" onClick={(event) => event.stopPropagation()}>
        <div className="palette-input-row">
          <SearchIcon size={15} className="palette-search-ico" />
          <input
            ref={inputRef}
            autoFocus
            className="palette-input"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
              if (event.key === "ArrowDown") { event.preventDefault(); setIdx((i) => Math.min(i + 1, list.length - 1)); }
              if (event.key === "ArrowUp") { event.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
              if (event.key === "Enter") { event.preventDefault(); exec(list[idx]); }
            }}
            placeholder={placeholder}
          />
        </div>
        <div className="palette-scopes" role="tablist" aria-label="搜索范围">
          {SCOPES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={effectiveScope === item.id}
              className={`palette-scope ${effectiveScope === item.id ? "on" : ""}`}
              onClick={() => {
                setScope(item.id);
                if (explicitScope) setQ(rawQuery);
                inputRef.current?.focus();
              }}
            >
              {item.prefix && <span className="palette-scope-prefix">{item.prefix}</span>}
              {item.label}
            </button>
          ))}
        </div>
        {!q.trim() && history.length > 0 && effectiveScope === "all" && (
          <div className="palette-history" aria-label="最近搜索">
            <span className="palette-history-label">最近</span>
            {history.map((item) => (
              <button key={item} type="button" className="palette-history-chip" onClick={() => { setQ(item); inputRef.current?.focus(); }}>
                {item}
              </button>
            ))}
          </div>
        )}
        <div className="palette-list" ref={listRef}>
          {list.map((command, i) => {
            const showGroup = Boolean(command.group) && command.group !== list[i - 1]?.group;
            return (
              <Fragment key={command.id}>
                {showGroup && <div className="palette-group">{command.group}</div>}
                <button
                  className={`palette-item ${i === idx ? "on" : ""}`}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => exec(command)}
                >
                  <span className="ellipsis">{command.label}</span>
                  {command.hint && <span className="tiny muted ellipsis">{command.hint}</span>}
                </button>
              </Fragment>
            );
          })}
          {hiddenCount > 0 && <div className="palette-more">还有 {hiddenCount} 项，继续输入缩小范围</div>}
          {list.length === 0 && <div className="inline-empty">没有匹配的命令</div>}
        </div>
      </div>
    </div>
  );
}
