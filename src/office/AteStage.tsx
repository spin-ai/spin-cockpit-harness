import type { OfficeActor, OfficeModel } from "./model";

/**
 * ATE 测试机调试台（Stage Pack：`ate`）。
 *
 * 参照 ADVANTEST M4841A 这类器件测试机（handler + 测试头 + 机械手）的空间语言：
 *   测试头 = 当前任务；芯片 = 这条任务的进展；探针接触点 = 这一轮的工具调用；
 *   机械臂 = 正在干活的执行体；塔上待命位 = 空闲/排队；分选槽 = 结果分档；
 *   温度/校准位 = 需要人批的审批与复核。
 *
 * 为什么是 2D DOM 而不是 three.js：调试台的读法本来就是「看表 + 看槽位」，
 * 3D 只增加装载时间；这一版先把状态映射做实（与 office 同一套 model，不新增数据）。
 */
export function AteStage({ model, now, selectedId, onSelect, interactive = true }: {
  model: OfficeModel;
  now: number;
  selectedId: string | null;
  onSelect?: (id: string) => void;
  interactive?: boolean;
}) {
  const { stats, board, actors, standby, approval, review } = model;
  const pass = stats.idle + 0;                     // 占位：真实 PASS 用下面 done 口径
  void pass;
  const done = board.rows.filter((r) => r.state === "done").length;
  const fail = stats.failed;
  const total = done + fail;
  const yieldPct = total ? Math.round((done / total) * 100) : 0;

  const working = actors.filter((a) => a.pose === "working");
  const waiting = actors.filter((a) => a.pose === "waiting" || a.pose === "reviewing");
  const idle = [...standby, ...actors.filter((a) => a.pose === "idle")];
  /** 程序窗口看谁：正在跑的那个，否则 lead */
  const focus = working[0] || model.lead || actors[0] || null;

  const pick = (a: OfficeActor) => (interactive && onSelect ? onSelect(a.id) : undefined);
  const cls = (a: OfficeActor) => `ate-slot ${a.pose}${selectedId === a.id ? " on" : ""}`;

  return (
    <div className="ate" role="group" aria-label="ATE 测试机调试台">
      {/* 机台顶栏：项目 + 良率 + 分档计数 */}
      <div className="ate-top">
        <span className="ate-brand">ATE</span>
        <span className="ate-proj ellipsis" title={model.projectName}>{model.projectName || "未选项目"}</span>
        <span className="ate-rule" />
        <span className="ate-metric"><b>{yieldPct}%</b> 良率</span>
        <span className="ate-metric pass"><b>{done}</b> PASS</span>
        <span className="ate-metric fail"><b>{fail}</b> FAIL</span>
        {approval.count > 0 && <span className="ate-metric warn"><b>{approval.count}</b> 待校准</span>}
      </div>

      <div className="ate-body">
        {/* 左：测试头（DUT + 探针 + 屏） */}
        <div className="ate-head">
          <div className="ate-dut">
            <div className="ate-dut-top">
              <span className="ate-dut-label">DUT</span>
              <span className="ate-dut-key mono">{board.key || "—"}</span>
            </div>
            <div className="ate-dut-title ellipsis" title={board.title}>{board.title || "没有在测的器件"}</div>
            <div className="ate-bar"><i style={{ width: `${Math.max(2, Math.min(100, board.percent))}%` }} /></div>
            <div className="ate-dut-sub">{board.progress || "空闲"}</div>
          </div>

          {/* 探针卡：每个点 = 这一轮的工具调用 */}
          <div className="ate-probe" aria-label="探针接触">
            {Array.from({ length: 12 }).map((_, i) => (
              <i key={i} className={i < Math.min(12, working.reduce((n, a) => n + (a.progress?.tools || 0), 0)) ? "on" : ""} />
            ))}
            <span className="ate-probe-label">接触 {working.reduce((n, a) => n + (a.progress?.tools || 0), 0)}</span>
          </div>

          {/* 测试程序窗口：最近几条事件（工具 / 思考 / 回复）——调试台真正在看的东西 */}
          <div className="ate-prog" aria-label="测试程序">
            <div className="ate-prog-head"><span>TEST PROGRAM</span><span className="mono">{focus?.displayName || "无执行体"}</span></div>
            <div className="ate-prog-body">
              {(focus?.feed || []).slice(-6).map((f, i) => (
                <div className={`ate-line ${f.kind}`} key={`${f.at}-${i}`}>
                  <span className="ate-line-t mono">{new Date(f.at).toLocaleTimeString("zh-CN", { hour12: false }).slice(0, 5)}</span>
                  <span className="ellipsis">{f.text}</span>
                </div>
              ))}
              {!(focus?.feed || []).length && <p className="ate-empty">没有新的测试事件</p>}
            </div>
          </div>
        </div>

        {/* 右：handler 塔 + 机械臂 + 分选槽 */}
        <div className="ate-tower">
          <div className="ate-arm" aria-hidden>
            <span className={`ate-arm-head ${working.length ? "busy" : ""}`} />
            <span className="ate-arm-rail" />
          </div>

          <div className="ate-slots" role="list">
            {working.length === 0 && <p className="ate-empty">机械手空闲</p>}
            {working.map((a) => (
              <button key={a.id} role="listitem" className={cls(a)} onClick={() => pick(a)} title={a.detail || a.statusLabel}>
                <span className="ate-dot" />
                <span className="ate-name ellipsis">{a.displayName}</span>
                <span className="ate-state">{a.statusLabel}</span>
              </button>
            ))}
            {waiting.map((a) => (
              <button key={a.id} role="listitem" className={cls(a)} onClick={() => pick(a)} title={a.detail || a.statusLabel}>
                <span className="ate-dot" />
                <span className="ate-name ellipsis">{a.displayName}</span>
                <span className="ate-state">{a.statusLabel}</span>
              </button>
            ))}
            {idle.filter((a) => !working.includes(a)).map((a) => (
              <button key={a.id} role="listitem" className={`${cls(a)} idle`} onClick={() => pick(a)} title={a.detail || "待命"}>
                <span className="ate-dot" />
                <span className="ate-name ellipsis">{a.displayName}</span>
                <span className="ate-state">待命</span>
              </button>
            ))}
          </div>

          <div className="ate-bins" aria-label="分选槽">
            <div className="ate-bin pass"><b>{done}</b><span>PASS</span></div>
            <div className="ate-bin fail"><b>{fail}</b><span>FAIL</span></div>
            <div className="ate-bin rma"><b>{review.count + approval.count}</b><span>复判</span></div>
          </div>
        </div>
      </div>

      {/* 底部：待命位（排队 / 空闲）+ 时间戳 */}
      <div className="ate-standby">
        <span className="ate-standby-label">待命</span>
        <span className="ate-empty">{idle.length} 待命 · {working.length} 在测 · {waiting.length} 等处理</span>
        <span className="ate-rule" />
        <span className="ate-clock mono">{new Date(now).toLocaleTimeString("zh-CN", { hour12: false })}</span>
      </div>
    </div>
  );
}
