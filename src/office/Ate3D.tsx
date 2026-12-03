import { useEffect, useRef } from "react";
import type { OfficeModel } from "./model";
import type { SceneMotion } from "./SceneConfigPanel";
import { mountAte3D, type Ate3DApi, type AteView } from "./ate-scene";

/**
 * ATE 测试机 3D 舞台的 React 外壳。
 * 场景在命令式模块里逐帧运行（three.js），React 只把真实 OfficeModel / 主题 / 动效推进去。
 */
export function Ate3D({ model, now, selectedId, onSelect, motion, reduced, view = "overview", onViewChange }: {
  model: OfficeModel;
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  motion: SceneMotion;
  reduced: boolean;
  /** 舞台机位（与场景 prefs.view 同一份枚举；不认识的值按总览处理） */
  view?: string;
  onViewChange?: (view: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Ate3DApi | null>(null);
  const live = useRef({ model, now, selectedId, motion, reduced, onSelect, onViewChange });
  live.current = { model, now, selectedId, motion, reduced, onSelect, onViewChange };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    apiRef.current = mountAte3D({
      host,
      getModel: () => live.current.model,
      getSelected: () => live.current.selectedId,
      getMotion: () => ({ tier: live.current.motion.tier, reduced: live.current.reduced, walk: live.current.motion.walk }),
      getTheme: () => (document.documentElement.dataset.mode === "dark" ? "dark" : "light"),
      onSelect: (id) => live.current.onSelect(id),
      onViewChange: (v) => live.current.onViewChange?.(v),
    });
    return () => {
      apiRef.current?.dispose();
      apiRef.current = null;
    };
  }, []);

  // 只在「真的变了」时同步场景，避免每帧重排版名牌
  const signature = [
    model.board.title,
    model.board.key,
    model.board.progress,
    model.board.rows.map((r) => `${r.key}:${r.state}`).join(","),
    model.actors.map((a) => `${a.id}:${a.pose}:${a.statusLabel}:${a.progress?.tools ?? 0}`).join("|"),
    model.standby.map((a) => a.id).join(","),
    model.stats.failed,
    model.stats.review,
    model.approval.count,
    Math.floor(now / 60_000),
  ].join("~");
  useEffect(() => {
    apiRef.current?.update();
  }, [signature]);

  useEffect(() => {
    apiRef.current?.setSelected(selectedId);
  }, [selectedId]);

  useEffect(() => {
    apiRef.current?.setMotion(motion.tier, reduced, motion.walk);
  }, [motion.tier, motion.walk, reduced]);

  useEffect(() => {
    apiRef.current?.setView(view as AteView);
  }, [view]);

  useEffect(() => {
    const apply = () => apiRef.current?.setTheme(document.documentElement.dataset.mode === "dark" ? "dark" : "light");
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
    return () => mo.disconnect();
  }, []);

  return (
    <div className="ate3d-frame">
      <div className="ate3d" ref={hostRef} />
      <span className="ate3d-hint">测试头 = 当前器件 · 探针 = 工具调用 · 机械手 = 在测执行体 · 分选口 = PASS / FAIL / 复判 · 拖动环绕</span>
    </div>
  );
}
