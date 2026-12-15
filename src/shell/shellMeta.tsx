/**
 * 三种外壳的元数据 + 结构简图（设置 → 外观 → 界面风格）。
 *
 * 为什么要有简图：Rail / Compact / Topbar 的区别是**结构**（导航在左还是在上、右栏是常驻列还是浮层、
 * 行密度），光看名字看不出来。这里用一张 64×40 的线框表达栏位，不画颜色、不写像素值。
 *
 * 约定（改之前先读）：
 * - 只画「栏」，不画内容：图标栏 / 侧栏 / 主面 / 右栏 / 顶部导航。细节多到画不出来时，减栏位、不减文字。
 * - 明暗同构：填充和描边都用 `var(--fg)` + opacity，不写死色值，也不依赖某个主题的底色深浅。
 * - 这是简图，不是页面截图：不做交互、不跟随真实窗口尺寸。
 */

export type ShellId = "rail" | "compact" | "topbar";

export const SHELLS: { id: ShellId; label: string; descKey: string; desc: string }[] = [
  { id: "rail", label: "Rail", descKey: "settings.shell.rail", desc: "左侧图标栏 · 默认" },
  { id: "compact", label: "Compact", descKey: "settings.shell.compact", desc: "更宽的栏 · 更紧的行" },
  { id: "topbar", label: "Topbar", descKey: "settings.shell.topbar", desc: "顶部导航 · 会话优先" },
];

/** 栏位底面：透明度分三档（主面 0 / 普通栏 / 图标栏），保证亮暗都分得开 */
const PANEL = 0.07;
const RAIL = 0.12;
const LINE = 0.3;
const DIVIDER = 0.2;

function Panel({ x, y, w, h, opacity = PANEL }: { x: number; y: number; w: number; h: number; opacity?: number }) {
  return <rect x={x} y={y} width={w} height={h} fill="var(--fg)" opacity={opacity} />;
}

function Divider({ x, y, w = 1, h }: { x: number; y: number; w?: number; h: number }) {
  return <rect x={x} y={y} width={w} height={h} fill="var(--fg)" opacity={DIVIDER} />;
}

/** 侧栏里的行：几条短横线就是「列表」；第一行加深 = 当前选中项 */
function rows(x: number, width: number, ys: number[]) {
  return ys.map((y, i) => (
    i === 0
      ? <rect key={y} x={x - 1} y={y - 1.5} width={width + 2} height={4.5} fill="var(--fg)" opacity=".18" />
      : <rect key={y} x={x} y={y} width={width} height={1.5} fill="var(--fg)" opacity={LINE} />
  ));
}

/** 图标栏里的按钮：几个小方块 */
function glyphs(x: number, ys: number[]) {
  return ys.map((y) => <rect key={y} x={x} y={y} width={3} height={3} fill="var(--fg)" opacity=".35" />);
}

export function ShellThumb({ id }: { id: ShellId }) {
  return (
    <svg className="shell-thumb" viewBox="0 0 64 40" width="64" height="40" aria-hidden="true" fill="none">
      <rect x="0.5" y="0.5" width="63" height="39" fill="var(--surface)" stroke="var(--border-strong)" />
      {id === "rail" && (
        <>
          {/* 图标栏 · 侧栏 · 主面 · 右栏（四列） */}
          <Panel x={1} y={1} w={8} h={38} opacity={RAIL} />
          <Divider x={9} y={1} h={38} />
          {glyphs(3.5, [5, 11, 17, 23, 31])}
          <Panel x={10} y={1} w={16} h={38} />
          <Divider x={26} y={1} h={38} />
          {rows(12, 12, [7, 12, 17, 22, 27])}
          <Divider x={49} y={1} h={38} />
          <Panel x={50} y={1} w={13} h={38} />
          {rows(52, 9, [7, 12, 17])}
        </>
      )}
      {id === "compact" && (
        <>
          {/* 图标栏更窄、侧栏更宽、行更密 */}
          <Panel x={1} y={1} w={6} h={38} opacity={RAIL} />
          <Divider x={7} y={1} h={38} />
          {glyphs(2.5, [5, 10.5, 16, 21.5, 27])}
          <Panel x={8} y={1} w={18} h={38} />
          <Divider x={26} y={1} h={38} />
          {rows(10, 14, [6, 9.5, 13, 16.5, 20, 23.5, 27])}
          <Divider x={49} y={1} h={38} />
          <Panel x={50} y={1} w={13} h={38} />
          {rows(52, 9, [6, 9.5, 13, 16.5])}
        </>
      )}
      {id === "topbar" && (
        <>
          {/* 没有图标栏：顶部一条导航，下面 侧栏 + 主面 + 右栏 */}
          <Panel x={1} y={1} w={62} h={5} opacity={RAIL} />
          <Divider x={1} y={6} w={62} h={1} />
          {rows(4, 5, [3.5])}
          {rows(12, 4, [3.5])}
          {rows(19, 4, [3.5])}
          {rows(26, 4, [3.5])}
          <Panel x={1} y={7} w={16} h={32} />
          <Divider x={17} y={7} h={32} />
          {rows(3, 12, [10, 15, 20, 25, 30])}
          <Divider x={49} y={7} h={32} />
          <Panel x={50} y={7} w={13} h={32} />
          {rows(52, 9, [10, 15, 20])}
        </>
      )}
    </svg>
  );
}
