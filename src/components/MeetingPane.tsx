import { useMemo, useState } from "react";
import type { State } from "../types";
import { briefLine, briefOf, briefProjectIds, runStatusLabel, sortBriefs, type BriefItem, type BriefRow } from "../groupBrief";

/**
 * 会议一屏：多个项目的「项目 / 目标 / 进展 / 风险与求助」。
 *
 * 两条设计决定：
 *  1. **表格不是卡片** —— 开会要横向对比「哪个要人、哪个在拖」，卡片会把对比打散；
 *  2. **点行就地展开，不跳走** —— 开会的动作是当场决定，跳去别的页面回来就接不上了。
 *     展开里列的每一条才带「打开」，那才是显式跳转。
 */
export function MeetingPane({ state, now }: { state: State; now: number }) {
  const [picking, setPicking] = useState(false);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [draftIds, setDraftIds] = useState<string[] | null>(null);

  const ids = useMemo<string[]>(() => briefProjectIds(state, draftIds ?? state.settings?.groupProjects), [state, draftIds]);
  const rows = useMemo<BriefRow[]>(
    () => sortBriefs(ids.map((id) => briefOf(state, id, now)).filter((r): r is BriefRow => Boolean(r))),
    [ids, state, now],
  );

  const toggleRow = (id: string) => setOpenIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const togglePick = (id: string) => {
    const base = draftIds ?? ids;
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    if (next.length) setDraftIds(next);
  };
  const all = state.projects || [];

  return (
    <section className="gb">
      <div className="gb-head">
        <b>{rows.length} 个项目</b>
        <span className="gb-rule" />
        <button className="btn tiny" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
          {picking ? "收起项目选择" : "选择项目"}
        </button>
      </div>

      {picking && (
        <div className="gb-pick" role="group" aria-label="会议包含的项目">
          {all.map((p: { id: string; name: string }) => (
            <label key={p.id} className="gb-pick-item">
              <input type="checkbox" checked={ids.includes(p.id)} onChange={() => togglePick(p.id)} />
              <span className="ellipsis">{p.name}</span>
            </label>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="inline-empty">没有可选的项目。先添加项目、写需求或里程碑，再来开会。</div>
      ) : (
        <div className="gb-table" role="table" aria-label="会议">
          <div className="gb-row gb-row-head" role="row">
            <span role="columnheader">项目</span>
            <span role="columnheader">目标</span>
            <span role="columnheader">进展</span>
            <span role="columnheader">风险与求助</span>
          </div>

          {rows.map((r) => {
            const open = openIds.includes(r.projectId);
            const itemCount = r.asks.reduce((n, a) => n + a.count, 0) + r.risks.length;
            return (
              <div key={r.projectId} className={`gb-item${open ? " on" : ""}`}>
                <div
                  className="gb-row gb-row-hit"
                  role="row"
                  tabIndex={0}
                  aria-expanded={open}
                  onClick={() => toggleRow(r.projectId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleRow(r.projectId); }
                  }}
                >
                  <span role="cell" className="gb-cell-name">
                    <span className="gb-name-row">
                      <span className="gb-name-text">{r.name}</span>
                      {itemCount > 0 && <span className="gb-caret" aria-hidden>{open ? "▾" : "▸"}</span>}
                    </span>
                    <span className="gb-sub">{r.takers.length ? `${r.takers.join(" / ")} 接手` : "没有接手 bot"}</span>
                  </span>

                  <span role="cell" className="gb-cell-goal">
                    {r.goal ? <span className="gb-goal">{r.goal}</span> : <span className="gb-miss">目标未填</span>}
                    {r.milestone && (
                      <span className={`gb-sub ${r.milestone.overdue ? "gb-late" : ""}`}>
                        {r.milestone.overdue ? "逾期 · " : "下一里程碑 · "}{r.milestone.name}
                      </span>
                    )}
                  </span>

                  <span role="cell" className="gb-cell-progress">
                    <span className="gb-nums">
                      <b>{r.progress.doneThisWeek}</b> 本周验收
                      <em>·</em>
                      <b>{r.progress.inProgress}</b> 进行中
                      <em>·</em>
                      <b>{r.ratio}%</b> 完成
                    </span>
                    {r.progress.lastRun && (
                      <span className={`gb-sub ${r.progress.lastRun.status === "failed" ? "gb-late" : ""}`}>
                        最近运行 {runStatusLabel(r.progress.lastRun.status)}
                      </span>
                    )}
                  </span>

                  <span role="cell" className="gb-cell-risk-ask">
                    {r.asks.map((a) => (
                      <span key={a.label} className="gb-ask" title={a.hint || ""}>{a.label} <b>{a.count}</b></span>
                    ))}
                    {r.risks.map((x) => (
                      <span key={x.label} className={`gb-tag ${x.tone === "bad" ? "bad" : ""}`}>{x.label}</span>
                    ))}
                    {!r.asks.length && !r.risks.length && <span className="gb-none">—</span>}
                  </span>
                </div>

                {open && (
                  <div className="gb-detail">
                    <div className="gb-detail-col">
                      <div className="gb-detail-head">需要你拍板</div>
                      {r.asks.length === 0 && <p className="gb-detail-empty">没有。这一格空着就是不用你管。</p>}
                      {r.asks.map((a) => (
                        <div className="gb-detail-block" key={a.label}>
                          <div className="gb-detail-title">{a.label} <b>{a.count}</b>{a.hint && <span className="gb-detail-hint">{a.hint}</span>}</div>
                          {a.items.map((it: BriefItem) => (
                            <div className="gb-detail-item" key={it.id}>
                              <span className="gb-detail-kind">{it.kind}</span>
                              <span className="ellipsis" title={it.title}>{it.title}</span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>

                    <div className="gb-detail-col">
                      <div className="gb-detail-head">客观风险</div>
                      {r.risks.length === 0 && <p className="gb-detail-empty">没有需要报的风险。</p>}
                      {r.risks.map((x) => (
                        <div className="gb-detail-block" key={x.label}>
                          <div className={`gb-detail-title ${x.tone === "bad" ? "gb-late" : ""}`}>{x.label}</div>
                          {x.items.slice(0, 6).map((it: BriefItem) => (
                            <div className="gb-detail-item" key={`${x.label}-${it.id}`}>
                              <span className="gb-detail-kind">{it.kind}</span>
                              <span className="ellipsis" title={it.title}>{it.title}</span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="gb-foot">
        点一行展开明细，不离开会议；「需要你拍板」里的数字是真要你动手的，「客观风险」是项目自己在处理的。
        <button
          className="link gb-copy"
          onClick={() => {
            const text = rows.map((r) => `${r.name}\n${briefLine(r)}`).join("\n\n");
            void navigator.clipboard?.writeText(text);
          }}
        >复制成文字</button>
      </p>
    </section>
  );
}
