import { useMemo, useState } from "react";
import type { Meeting, MeetingSection, State } from "../types";
import { autoCellsOf, briefOf, briefProjectIds, type BriefRow } from "../groupBrief";
import { CELL_KEYS, CELL_LABEL, meetingToJson, meetingToMarkdown, parseImport, resolveCells } from "../../electron/meeting.mjs";

type Act = (type: string, payload?: unknown) => Promise<unknown>;
type Run = (key: string, fn: () => Promise<unknown>, opts?: { silent?: boolean }) => Promise<unknown>;

/**
 * 会议一屏：项目 / 目标 / 进展 / 风险与求助。
 *
 * 三条设计：
 *  1. 表格不是卡片 —— 开会要横向对比；
 *  2. 点行就地展开（不跳走）；格子里能直接改，手改覆盖自动值，可一键恢复；
 *  3. 导入导出同一套格式（JSON / Markdown），粘贴能导回。
 */
export function MeetingPane({ state, now, meeting, act, run, notify }: {
  state: State;
  now: number;
  meeting: Meeting | null;
  act: Act;
  run: Run;
  notify: (message: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ sectionId: string; key: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);

  /** 没会议就先用「按项目自动铺」的临时视图（只读），点「新建会议」才落库 */
  const sections = useMemo<MeetingSection[]>(() => {
    if (meeting?.sections?.length) return [...meeting.sections].sort((a, b) => a.order - b.order);
    return briefProjectIds(state, state.settings?.groupProjects).map((projectId, i) => ({
      id: `tmp-${projectId}`, projectId, title: "", overrides: {}, note: "", order: i,
    }));
  }, [meeting, state]);

  const briefs = useMemo<Record<string, BriefRow>>(() => {
    const out: Record<string, BriefRow> = {};
    for (const s of sections) {
      if (!s.projectId) continue;
      const b = briefOf(state, s.projectId, now);
      if (b) out[s.projectId] = b;
    }
    return out;
  }, [sections, state, now]);

  const save = (sectionsNext: MeetingSection[], title?: string) => {
    if (!meeting) return;
    void run("meeting", () => act("meetingSave", { id: meeting.id, sections: sectionsNext.map((s, i) => ({ ...s, order: i })), ...(title ? { title } : {}) }));
  };

  const createMeeting = () => {
    void run("meeting", async () => {
      const created = (await act("meetingCreate", {
        projectIds: briefProjectIds(state, state.settings?.groupProjects),
        title: "会议",
      })) as Meeting | null;
      if (created?.id) notify("已新建会议，可以开始改了");
    });
  };

  const setCell = (section: MeetingSection, key: string, value: string) => {
    const next = sections.map((s) => (s.id === section.id
      ? { ...s, overrides: { ...s.overrides, [key]: value.trim() } }
      : s));
    save(next);
  };

  const addSection = () => {
    const next = [...sections, { id: `ms${Date.now().toString(36)}`, projectId: null, title: "新议题", overrides: {}, note: "", order: sections.length }];
    save(next);
    notify("已加一行议题，点标题改名字");
  };

  const removeSection = (id: string) => save(sections.filter((s) => s.id !== id));

  const move = (id: string, dir: -1 | 1) => {
    const idx = sections.findIndex((s) => s.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= sections.length) return;
    const next = [...sections];
    const [item] = next.splice(idx, 1);
    next.splice(to, 0, item);
    save(next);
  };

  const doImport = (mode: "replace" | "merge" | "new") => {
    const parsed = parseImport(importText);
    if (!parsed.ok) { notify(`导入失败：${parsed.error}`); return; }
    void run("meeting", async () => {
      const res = (await act("meetingImport", { id: meeting?.id || "", text: importText, mode })) as { sections?: number } | null;
      setImporting(false);
      setImportText("");
      notify(res?.sections ? `已导入 ${res.sections} 节` : "已导入");
    });
  };

  return (
    <section className="gb">
      <div className="gb-head">
        <b>{sections.length} 节</b>
        <span className="gb-rule" />
        {!meeting ? (
          <button className="btn tiny primary" onClick={createMeeting}>新建会议（可改可导入）</button>
        ) : (
          <>
            <button className="btn tiny" onClick={() => setImporting((v) => !v)} aria-expanded={importing}>{importing ? "收起导入" : "导入"}</button>
            <button className="btn tiny" onClick={addSection}>加议题</button>
            <button className="btn tiny" onClick={() => { void navigator.clipboard?.writeText(meetingToMarkdown(meeting, briefs)); notify("已复制 Markdown"); }}>复制</button>
            <button className="btn tiny" onClick={() => { void navigator.clipboard?.writeText(meetingToJson(meeting)); notify("已复制 JSON（可直接导回）"); }}>导出 JSON</button>
          </>
        )}
        <button className="btn tiny" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>{picking ? "收起项目" : "加项目"}</button>
      </div>

      {picking && (
        <div className="gb-pick" role="group" aria-label="会议包含的项目">
          {(state.projects || []).map((p) => {
            const has = sections.some((s) => s.projectId === p.id);
            return (
              <label key={p.id} className="gb-pick-item">
                <input
                  type="checkbox"
                  checked={has}
                  onChange={() => {
                    if (!meeting) { notify("先新建会议，再加项目"); return; }
                    if (has) save(sections.filter((s) => s.projectId !== p.id));
                    else save([...sections, { id: `ms${Date.now().toString(36)}`, projectId: p.id, title: "", overrides: {}, note: "", order: sections.length }]);
                  }}
                />
                <span className="ellipsis">{p.name}</span>
              </label>
            );
          })}
        </div>
      )}

      {importing && (
        <div className="gb-import">
          <textarea
            className="gb-import-input"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={"粘 JSON，或 Markdown：\n## 甲项目\n- 目标：三月上线\n- 风险：CI 红\n## 临时议题：发版"}
            aria-label="导入内容"
          />
          <div className="gb-import-actions">
            <button className="btn tiny" onClick={() => doImport("replace")}>覆盖当前会议</button>
            <button className="btn tiny" onClick={() => doImport("merge")}>合并进来</button>
            <button className="btn tiny primary" onClick={() => doImport("new")}>存成新会议</button>
            <button className="btn tiny" onClick={() => { setImporting(false); setImportText(""); }}>取消</button>
          </div>
        </div>
      )}

      {sections.length === 0 ? (
        <div className="inline-empty">还没有内容。新建会议后可以加项目、加议题，或直接导入。</div>
      ) : (
        <div className="gb-table" role="table" aria-label="会议">
          <div className="gb-row gb-row-head" role="row">
            <span role="columnheader">项目</span>
            {CELL_KEYS.map((k: string) => <span key={k} role="columnheader">{CELL_LABEL[k]}</span>)}
            <span role="columnheader">纪要</span>
          </div>

          {sections.map((s) => {
            const brief = s.projectId ? briefs[s.projectId] : null;
            const cells = resolveCells(s, brief);
            const auto = s.projectId ? autoCellsOf(state, s.projectId, now) : null;
            const open = openIds.includes(s.id);
            const name = s.projectId ? (brief?.name || s.projectId) : (s.title || "议题");
            return (
              <div key={s.id} className={`gb-item${open ? " on" : ""}`}>
                <div
                  className="gb-row gb-row-hit"
                  role="row"
                  tabIndex={0}
                  aria-expanded={open}
                  onClick={() => setOpenIds((list) => (list.includes(s.id) ? list.filter((x) => x !== s.id) : [...list, s.id]))}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpenIds((list) => (list.includes(s.id) ? list.filter((x) => x !== s.id) : [...list, s.id])); } }}
                  draggable={Boolean(meeting)}
                  onDragStart={() => setDragId(s.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (!dragId || dragId === s.id) return;
                    const from = sections.findIndex((x) => x.id === dragId);
                    const to = sections.findIndex((x) => x.id === s.id);
                    if (from < 0 || to < 0) return;
                    const next = [...sections];
                    const [item] = next.splice(from, 1);
                    next.splice(to, 0, item);
                    save(next);
                    setDragId(null);
                  }}
                >
                  <span role="cell" className="gb-cell-name">
                    <span className="gb-name-row">
                      <span className="gb-name-text">{name}</span>
                      <span className="gb-caret" aria-hidden>{open ? "▾" : "▸"}</span>
                    </span>
                    <span className="gb-sub">
                      {brief ? (brief.takers.length ? `${brief.takers.join(" / ")} 接手` : "没有接手 bot") : "手写议题"}
                      {cells.edited.length ? ` · 已手改 ${cells.edited.map((k: string) => CELL_LABEL[k]).join("/")}` : ""}
                    </span>
                  </span>

                  {CELL_KEYS.map((key) => {
                    const value = cells[key as keyof typeof cells] as string;
                    const isEditing = editing?.sectionId === s.id && editing.key === key;
                    return (
                      <span role="cell" className="gb-cell-edit" key={key} onClick={(e) => e.stopPropagation()}>
                        {isEditing ? (
                          <textarea
                            className="gb-edit"
                            autoFocus
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => { setEditing(null); if (draft.trim() !== value) setCell(s, key, draft); }}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") { e.preventDefault(); setEditing(null); }
                              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setEditing(null); if (draft.trim() !== value) setCell(s, key, draft); }
                            }}
                            aria-label={`${name} 的 ${CELL_LABEL[key]}`}
                          />
                        ) : (
                          <button
                            className={`gb-cell-text${value ? "" : " gb-miss"}`}
                            title={meeting ? "点一下改（手改会盖住自动值）" : "先新建会议才能改"}
                            onClick={() => {
                              if (!meeting) { notify("先新建会议，才能手改"); return; }
                              setEditing({ sectionId: s.id, key });
                              setDraft(s.overrides?.[key as keyof typeof s.overrides] || "");
                            }}
                          >
                            {value || (key === "goal" ? "目标未填" : "—")}
                          </button>
                        )}
                      </span>
                    );
                  })}

                  <span role="cell" className="gb-cell-edit" onClick={(e) => e.stopPropagation()}>
                    {editing?.sectionId === s.id && editing.key === "note" ? (
                      <textarea
                        className="gb-edit"
                        autoFocus
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => { setEditing(null); if (draft.trim() !== s.note) save(sections.map((x) => (x.id === s.id ? { ...x, note: draft.trim() } : x))); }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") { e.preventDefault(); setEditing(null); }
                          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setEditing(null); if (draft.trim() !== s.note) save(sections.map((x) => (x.id === s.id ? { ...x, note: draft.trim() } : x))); }
                        }}
                        aria-label={`${name} 的纪要`}
                      />
                    ) : (
                      <button
                        className={`gb-cell-text${s.note ? "" : " gb-miss"}`}
                        title={meeting ? "点一下写纪要（会后结论 / 谁做什么）" : "先新建会议才能写"}
                        onClick={() => {
                          if (!meeting) { notify("先新建会议，才能写纪要"); return; }
                          setEditing({ sectionId: s.id, key: "note" });
                          setDraft(s.note || "");
                        }}
                      >
                        {s.note || "写纪要"}
                      </button>
                    )}
                  </span>

                </div>

                {open && (
                  <div className="gb-detail">
                    <div className="gb-detail-col">
                      <div className="gb-detail-head">客观风险</div>
                      {!brief || brief.risks.length === 0
                        ? <p className="gb-detail-empty">{brief ? "没有需要报的风险。" : ""}</p>
                        : brief.risks.map((x) => (
                          <div className="gb-detail-block" key={x.label}>
                            <div className={`gb-detail-title ${x.tone === "bad" ? "gb-late" : ""}`}>{x.label}</div>
                            {x.items.slice(0, 6).map((it) => (
                              <div className="gb-detail-item" key={`${x.label}-${it.id}`}>
                                <span className="gb-detail-kind">{it.kind}</span>
                                <span className="ellipsis" title={it.title}>{it.title}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                    </div>
                    {meeting && (
                      <div className="gb-detail-col">
                        <div className="gb-detail-head">这一行</div>
                        <div className="gb-detail-row">
                          <button className="btn tiny" onClick={() => move(s.id, -1)} disabled={sections[0]?.id === s.id}>上移</button>
                          <button className="btn tiny" onClick={() => move(s.id, 1)} disabled={sections[sections.length - 1]?.id === s.id}>下移</button>
                          {auto && cells.edited.length > 0 && (
                            <button className="btn tiny" onClick={() => save(sections.map((x) => (x.id === s.id ? { ...x, overrides: {} } : x)))}>恢复自动</button>
                          )}
                          <button className="btn tiny danger" onClick={() => removeSection(s.id)}>删除这一行</button>
                        </div>
                        {auto && (
                          <p className="gb-detail-empty">
                            自动值：{auto.goal || "—"} · {auto.progress}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="gb-foot">
        点格子直接改（手改盖住自动值，可「恢复自动」）；拖行可以排序；导入支持 JSON 与 Markdown，导出 JSON 能原样导回。
      </p>
    </section>
  );
}
