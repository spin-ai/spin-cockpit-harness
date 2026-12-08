import { useMemo, useState } from "react";
import type { State, Thread } from "../types";
import { PlusIcon, SearchIcon } from "./Icons";

/**
 * ZCode 外壳的工作台左栏：**会话列表**（不是任务列表）。
 *
 * 为什么要换数据源：ZCode 的 workspace 主面永远是「会话」，左栏就是会话/项目。
 * 我们的工作台原来以任务为单位，主面是「选中任务的对话/终端」——没选中任务就没内容。
 * 这一版只在外壳为 zcode 时启用，其它外壳仍是任务列表。
 */
export function ZChatSidebar({ state, activeThreadId, onOpen, onNew }: {
  state: State;
  activeThreadId: string | null;
  onOpen: (threadId: string) => void;
  onNew: () => void;
}) {
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (state.threads || [])
      .filter((t) => t.kind !== "bot")
      .filter((t) => !q || `${t.title || ""}`.toLowerCase().includes(q))
      .filter((t) => !collapseDead(t))
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    const now = Date.now();
    const day = 86400000;
    const bucket = (at: number) => (at >= now - day ? "今天" : at >= now - day * 2 ? "昨天" : at >= now - day * 7 ? "最近 7 天" : "更早");
    const out: { label: string; rows: Thread[] }[] = [];
    for (const t of list) {
      const label = bucket(t.updatedAt || t.createdAt || 0);
      const g = out.find((x) => x.label === label);
      if (g) g.rows.push(t);
      else out.push({ label, rows: [t] });
    }
    return out;
  }, [state.threads, query]);

  const projectOf = (t: Thread) => (state.projects || []).find((p) => p.id === t.projectId)?.name || "";

  return (
    <section className="zchat-side" aria-label="会话">
      <div className="zchat-head">
        <b>会话</b>
        <span className="spacer" />
        <button className="icon-btn" title="新建会话" aria-label="新建会话" onClick={onNew}><PlusIcon size={14} /></button>
      </div>

      <div className="zchat-search">
        <SearchIcon size={13} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索会话"
          aria-label="搜索会话"
        />
      </div>

      <div className="zchat-scroll">
        {groups.length === 0 && <p className="inline-empty">{query.trim() ? "没有匹配的会话" : "还没有会话。发一句话就有一个。"}</p>}
        {groups.map((g) => (
          <div key={g.label} className="zchat-group">
            <div className="zchat-group-label">{g.label}</div>
            {g.rows.map((t) => {
              const on = activeThreadId === t.id;
              return (
                <button
                  key={t.id}
                  className={`zchat-row ${on ? "on" : ""}`}
                  aria-current={on ? "true" : undefined}
                  onClick={() => onOpen(t.id)}
                  title={t.title || "新会话"}
                >
                  <span className={`zchat-dot ${String(t.kind || "chat")}`} aria-hidden />
                  <span className="zchat-title ellipsis">{t.title || "新会话"}</span>
                  <span className="zchat-meta">{projectOf(t)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

/** 空会话（没有任何消息、也不是当前）不占列表位置 */
function collapseDead(t: Thread) {
  const empty = !t.title || t.title === "新会话";
  const replied = (t as Thread & { messageCount?: number }).messageCount ?? null;
  return empty && replied === 0;
}
