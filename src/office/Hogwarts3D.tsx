import { useEffect, useRef } from "react";
import type { OfficeModel } from "./model";
import type { SceneMotion } from "./SceneConfigPanel";
import { mountHogwarts3D, type Hogwarts3DApi, type HogwartsView } from "./hogwarts-scene";

/**
 * 霍格沃茨 · 魔法课 3D 舞台的 React 外壳。
 * 场景在命令式模块里逐帧运行（three.js），React 只把真实 OfficeModel / 主题 / 动效推进去。
 */
export function Hogwarts3D({ model, now, selectedId, onSelect, motion, reduced, patronusSignal = 0, followCamera = true, view = "overview", onViewChange }: {
  model: OfficeModel;
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  motion: SceneMotion;
  reduced: boolean;
  /** 舞台工具 →「演一遍呼神护卫」：值变化就播一遍 */
  patronusSignal?: number;
  /** 镜头跟随呼神护卫（舞台工具里可关） */
  followCamera?: boolean;
  view?: string;
  onViewChange?: (view: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Hogwarts3DApi | null>(null);
  const live = useRef({ model, now, selectedId, motion, reduced, onSelect, onViewChange });
  const signalRef = useRef(patronusSignal);
  live.current = { model, now, selectedId, motion, reduced, onSelect, onViewChange };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    apiRef.current = mountHogwarts3D({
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

  // 只在「真的变了」时同步场景（名牌 / 黑板 / 咒语颜色），避免每帧重画贴图
  const signature = [
    model.board.title,
    model.board.key,
    model.board.progress,
    model.board.rows.map((r) => `${r.key}:${r.state}`).join(","),
    model.actors.map((a) => `${a.id}:${a.pose}:${a.tone}:${a.statusLabel}:${a.progress?.tools ?? 0}`).join("|"),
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
    apiRef.current?.setFollowCamera(followCamera);
  }, [followCamera]);

  useEffect(() => {
    apiRef.current?.setView(view as HogwartsView);
  }, [view]);

  useEffect(() => {
    if (patronusSignal === signalRef.current) return;
    signalRef.current = patronusSignal;
    apiRef.current?.patronus();
  }, [patronusSignal]);

  useEffect(() => {
    const apply = () => apiRef.current?.setTheme(document.documentElement.dataset.mode === "dark" ? "dark" : "light");
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
    return () => mo.disconnect();
  }, []);

  return (
    <div className="hog3d-frame">
      <div className="hog3d" ref={hostRef} />
      <span className="hog3d-hint">教授 = 主执行体 · 学生 = 机器人 · 咒语 = 正在跑的回合 · 光球颜色 = 状态 · 黑板 = 课业 · 点学生 / 教授：魔杖放出呼神护卫 · 拖动环绕 / 双击回总览</span>
    </div>
  );
}
