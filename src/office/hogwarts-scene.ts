// @ts-nocheck
/**
 * 霍格沃茨 · 城堡上的魔法课 · three.js 舞台。
 *
 * 参考《哈利·波特》的大礼堂：两侧长桌、黑压压的学生、上空成排的浮空蜡烛、
 * 尽头一整面彩绘玻璃、暖色火光压在冷色月光上。
 *
 * 逼真度靠四件事，而不是堆模型：
 *   1) 暖色主光 + 冷色补光 + 蜡烛点光，ACES 色调映射（暗部有层次，不糊成一片）
 *   2) 程序化石材 / 木纹 / 铅条彩窗贴图 + 阴影（月光与窗口投影是空间感的主要来源）
 *   3) 人群用 InstancedMesh：几十个学生只占几个 draw call，近处才给完整的七个人偶
 *   4) 细节密度：盘子、高脚杯、烛台、长凳、壁灯、浮尘、光柱、地面压暗
 *
 * 数据仍然来自 OfficeModel：
 *   教授 = lead；七个带名牌的学生 = actors（每人一根魔杖、一颗光球、一条咒语粒子流）
 *   咒语与光球颜色 = 这台机器人的 tone（跑 / 等 / 验收 / 失败）；黑板 = 课业行
 */
import * as THREE from "three";
import type { OfficeModel } from "./model";

type MotionTier = "calm" | "full" | "off";
type Theme = "light" | "dark";

export type HogwartsView = "overview" | "dais" | "board" | "benches" | "top";

interface MountOptions {
  host: HTMLElement;
  getModel: () => OfficeModel;
  getSelected: () => string | null;
  getMotion: () => { tier: MotionTier; reduced: boolean; walk: number };
  getTheme: () => Theme;
  onSelect: (id: string) => void;
  onViewChange?: (view: HogwartsView) => void;
}

export interface Hogwarts3DApi {
  setView: (view: HogwartsView) => void;
  update: () => void;
  setSelected: (id: string | null) => void;
  setTheme: (theme: Theme) => void;
  setMotion: (tier: MotionTier, reduced: boolean, walk: number) => void;
  /** 演一遍呼神护卫：教授 → 两侧各一个学生，隔一秒多依次施咒 */
  patronus: () => void;
  /** 镜头跟随呼神护卫（默认开；拖一下舞台 / 换机位就交还给用户） */
  setFollowCamera: (on: boolean) => void;
  dispose: () => void;
}

const VIEWS: Record<HogwartsView, { pos: [number, number, number]; at: [number, number, number] }> = {
  overview: { pos: [0, 4.35, 12.9], at: [0, 2.55, -3.6] },
  dais: { pos: [0, 3.05, -4.4], at: [0, 2.95, -11.4] },
  board: { pos: [-1.6, 3.3, -1.2], at: [6.4, 3.05, -4.6] },
  benches: { pos: [0.9, 1.95, 4.4], at: [-2.2, 1.15, 0.9] },
  top: { pos: [0, 14.2, 2.2], at: [0, 0.35, -3.2] },
};

const ROOM = { w: 13, d: 26, h: 11 };
const FAR = -ROOM.d / 2;
const TABLE_X = [-3.15, 3.15];
const TABLE_LEN = 15.4;
const TABLE_Z = 1.2;
const AISLE = 1.55;

const TONE = {
  run: 0x74f0c4,
  wait: 0xffc266,
  review: 0xc9a3ff,
  fail: 0xff7b7b,
  lead: 0x9fd8ff,
  neutral: 0x9fb4c9,
};

const ROBE_COLORS = [0x07080c, 0x090a10, 0x060c12, 0x0c0810, 0x080d0b, 0x0a0b10];
const HAIR_COLORS = [0x241a12, 0x33200f, 0x1a1310, 0x4a3220, 0x6b5236, 0x2a1d16, 0x0f0d0c];
const SKIN_COLORS = [0xd2a582, 0xc09372, 0xa87a58, 0x7d5539, 0xdcb795];

export function mountHogwarts3D(options: MountOptions): Hogwarts3DApi {
  const { host, getModel, getSelected, getMotion, getTheme, onSelect, onViewChange } = options;
  /* 材质的十六进制颜色按 sRGB 解释：否则深色（0x142123 这类）会被当成线性值，整间教室发白 */
  if (THREE.ColorManagement) (THREE.ColorManagement as any).legacyMode = false;

  const doc = host.ownerDocument;
  host.innerHTML = "";

  const canvas = doc.createElement("canvas");
  canvas.className = "hog3d-canvas";
  host.appendChild(canvas);
  const vignette = doc.createElement("div");
  vignette.className = "hog3d-vignette";
  host.appendChild(vignette);

  let theme: Theme = getTheme();
  let motion = getMotion();
  let view: HogwartsView = "overview";
  let selectedId: string | null = getSelected();

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "default" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 场景里的几何体与光都是静态的：阴影贴图只画一次，人物呼吸级别的小位移不值得每帧重算
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0806);
  scene.fog = new THREE.FogExp2(0x14100c, 0.016);

  const camera = new THREE.PerspectiveCamera(46, 1, 0.05, 140);
  camera.position.set(...VIEWS.overview.pos);
  const camTarget = new THREE.Vector3(...VIEWS.overview.at);
  const camGoal = { pos: new THREE.Vector3(...VIEWS.overview.pos), at: camTarget.clone() };

  /* ── 贴图（全部程序生成） ─────────────────────────────────── */
  const canvas2d = (w: number, h: number) => {
    const c = doc.createElement("canvas");
    c.width = w; c.height = h;
    return [c, c.getContext("2d")] as const;
  };
  const toTexture = (c, { repeat = [1, 1] } = {}) => {
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    if (repeat[0] !== 1 || repeat[1] !== 1) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(repeat[0], repeat[1]);
    }
    return t;
  };

  /** 粗料砂岩：错缝砌块 + 颗粒，暖灰偏沙色 */
  function stoneTexture({ size = 512, rows = 6, base = [122, 106, 84], vary = 12, mortar = "#2a241c", grain = 0.14 } = {}) {
    const [c, g] = canvas2d(size, size);
    g.fillStyle = mortar; g.fillRect(0, 0, size, size);
    const bh = size / rows;
    for (let r = 0; r < rows; r += 1) {
      const cols = 4 + (r % 2);
      const bw = size / cols;
      const offset = (r % 2) * bw * 0.5;
      for (let i = -1; i <= cols; i += 1) {
        const x = i * bw + offset + 2;
        const y = r * bh + 2;
        const k = (Math.random() - 0.5) * vary;
        const cr = Math.max(0, Math.min(255, base[0] + k));
        const cg = Math.max(0, Math.min(255, base[1] + k));
        const cb = Math.max(0, Math.min(255, base[2] + k * 0.85));
        g.fillStyle = `rgb(${cr | 0},${cg | 0},${cb | 0})`;
        g.fillRect(x, y, bw - 4, bh - 4);
        g.fillStyle = "rgba(0,0,0,.12)";
        g.fillRect(x, y + bh - 7, bw - 4, 4);
        g.fillStyle = "rgba(255,240,214,.06)";
        g.fillRect(x, y, bw - 4, 2);
      }
    }
    for (let i = 0; i < size * size * grain * 0.1; i += 1) {
      g.fillStyle = Math.random() > 0.5 ? "rgba(255,246,228,.05)" : "rgba(0,0,0,.08)";
      g.fillRect(Math.random() * size, Math.random() * size, 1.6, 1.6);
    }
    return toTexture(c);
  }

  function woodTexture({ size = 512, base = "#3a2517" } = {}) {
    const [c, g] = canvas2d(size, size);
    g.fillStyle = base; g.fillRect(0, 0, size, size);
    for (let i = 0; i < 240; i += 1) {
      const y = Math.random() * size;
      g.strokeStyle = `rgba(${Math.random() > 0.5 ? "0,0,0" : "255,214,164"},${0.03 + Math.random() * 0.06})`;
      g.lineWidth = 0.6 + Math.random() * 2.4;
      g.beginPath();
      g.moveTo(0, y);
      for (let x = 0; x <= size; x += 24) g.lineTo(x, y + Math.sin((x / size) * 7 + i) * 3);
      g.stroke();
    }
    return toTexture(c);
  }

  /** 铅条彩绘玻璃：整面拱窗 + 中间一轮玫瑰窗 */
  function stainedGlassTexture() {
    const W = 640, H = 1024;
    const [c, g] = canvas2d(W, H);
    g.fillStyle = "#05070c"; g.fillRect(0, 0, W, H);
    const palette = ["#f0b45a", "#e07a3c", "#c9d7f0", "#6f9ad6", "#8fbfa8", "#d9c07a", "#b25a5a", "#7c5fa8"];
    const lead = "rgba(10,8,6,.92)";

    // 竖向分格
    const cols = 4, rows = 9;
    const cw = W / cols, rh = H / rows;
    for (let r = 0; r < rows; r += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = col * cw, y = r * rh;
        // 拱顶：顶部两排收窄
        const shrink = r < 2 ? (2 - r) * 26 : 0;
        const color = palette[(r * 3 + col * 5 + (col > 1 ? 1 : 0)) % palette.length];
        const grad = g.createLinearGradient(x, y, x + cw, y + rh);
        grad.addColorStop(0, color);
        grad.addColorStop(0.6, color);
        grad.addColorStop(1, "rgba(20,14,8,.9)");
        g.fillStyle = grad;
        g.fillRect(x + shrink + 3, y + 3, cw - 6 - shrink, rh - 6);
        // 玻璃里的纹样：十字 / 菱形
        g.strokeStyle = "rgba(12,9,6,.55)";
        g.lineWidth = 2.5;
        g.beginPath();
        g.moveTo(x + cw / 2, y + 8); g.lineTo(x + cw / 2, y + rh - 8);
        g.moveTo(x + 10, y + rh / 2); g.lineTo(x + cw - 10, y + rh / 2);
        g.stroke();
        g.globalAlpha = 0.5;
        g.fillStyle = "rgba(255,248,226,.5)";
        g.beginPath();
        g.arc(x + cw / 2, y + rh / 2, Math.min(cw, rh) * 0.12, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      }
    }
    // 铅条
    g.strokeStyle = lead; g.lineWidth = 6;
    for (let col = 0; col <= cols; col += 1) {
      g.beginPath(); g.moveTo(col * cw, 0); g.lineTo(col * cw, H); g.stroke();
    }
    for (let r = 0; r <= rows; r += 1) {
      g.beginPath(); g.moveTo(0, r * rh); g.lineTo(W, r * rh); g.stroke();
    }

    // 玫瑰窗
    const cx = W / 2, cy = H * 0.3, R = 150;
    const halo = g.createRadialGradient(cx, cy, 10, cx, cy, R * 1.6);
    halo.addColorStop(0, "rgba(255,238,190,.95)");
    halo.addColorStop(0.4, "rgba(240,180,90,.35)");
    halo.addColorStop(1, "rgba(240,180,90,0)");
    g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.6, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < 12; i += 1) {
      const a0 = (i / 12) * Math.PI * 2;
      const a1 = ((i + 1) / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(cx, cy);
      g.arc(cx, cy, R, a0, a1);
      g.closePath();
      g.fillStyle = ["#f6d68a", "#e89a4c", "#cfe0ff", "#9fc0ea"][i % 4];
      g.globalAlpha = 0.85;
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = lead; g.lineWidth = 5; g.stroke();
    }
    g.beginPath(); g.arc(cx, cy, R * 0.42, 0, Math.PI * 2);
    g.fillStyle = "#fff0c8"; g.fill();
    g.strokeStyle = lead; g.lineWidth = 5; g.stroke();
    // 外圈
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.strokeStyle = lead; g.lineWidth = 8; g.stroke();

    // 窗台与底部压暗
    const fade = g.createLinearGradient(0, H * 0.62, 0, H);
    fade.addColorStop(0, "rgba(8,6,4,0)");
    fade.addColorStop(1, "rgba(8,6,4,.72)");
    g.fillStyle = fade; g.fillRect(0, H * 0.62, W, H * 0.38);
    return toTexture(c);
  }

  function glowTexture({ warm = true } = {}) {
    const [c, g] = canvas2d(128, 128);
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, warm ? "rgba(255,246,214,.9)" : "rgba(226,238,255,.9)");
    grad.addColorStop(0.6, warm ? "rgba(255,186,96,.32)" : "rgba(150,190,255,.3)");
    grad.addColorStop(1, warm ? "rgba(255,150,60,0)" : "rgba(120,170,255,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    return toTexture(c);
  }

  function flameTexture() {
    const [c, g] = canvas2d(128, 192);
    g.clearRect(0, 0, 128, 192);
    // 外焰
    const outer = g.createRadialGradient(64, 120, 4, 64, 110, 92);
    outer.addColorStop(0, "rgba(255,246,206,1)");
    outer.addColorStop(0.3, "rgba(255,196,96,.95)");
    outer.addColorStop(0.68, "rgba(255,128,40,.5)");
    outer.addColorStop(1, "rgba(255,90,20,0)");
    g.fillStyle = outer;
    g.beginPath();
    g.moveTo(64, 4);
    g.bezierCurveTo(104, 62, 116, 118, 100, 150);
    g.bezierCurveTo(88, 176, 40, 176, 28, 150);
    g.bezierCurveTo(12, 118, 24, 62, 64, 4);
    g.closePath();
    g.fill();
    // 内焰
    const inner = g.createRadialGradient(64, 128, 2, 64, 126, 44);
    inner.addColorStop(0, "rgba(255,238,196,.95)");
    inner.addColorStop(0.55, "rgba(255,196,110,.7)");
    inner.addColorStop(1, "rgba(255,200,120,0)");
    g.fillStyle = inner;
    g.beginPath();
    g.ellipse(64, 132, 17, 32, 0, 0, Math.PI * 2);
    g.fill();
    return toTexture(c);
  }

  function runeTexture() {
    const [c, g] = canvas2d(512, 512);
    g.translate(256, 256);
    g.strokeStyle = "rgba(255,206,140,.92)";
    g.lineWidth = 2.4;
    [234, 208, 150].forEach((r) => { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); });
    g.lineWidth = 1.3;
    for (let i = 0; i < 30; i += 1) {
      g.save();
      g.rotate((i / 30) * Math.PI * 2);
      g.translate(0, -180);
      g.beginPath();
      g.moveTo(-7, -5); g.lineTo(6, 6); g.moveTo(6, -6); g.lineTo(-5, 5);
      if (i % 3 === 0) { g.moveTo(-4, 9); g.lineTo(5, 9); }
      g.stroke();
      g.restore();
    }
    g.strokeStyle = "rgba(255,224,170,.8)";
    g.lineWidth = 1.7;
    g.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 ? 76 : 150;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.closePath(); g.stroke();
    return toTexture(c);
  }

  function shaftTexture() {
    const [c, g] = canvas2d(256, 512);
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, "rgba(255,226,176,.8)");
    grad.addColorStop(0.5, "rgba(255,196,132,.26)");
    grad.addColorStop(1, "rgba(255,180,110,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 256, 512);
    const edge = g.createLinearGradient(0, 0, 256, 0);
    edge.addColorStop(0, "rgba(0,0,0,1)");
    edge.addColorStop(0.3, "rgba(0,0,0,0)");
    edge.addColorStop(0.7, "rgba(0,0,0,0)");
    edge.addColorStop(1, "rgba(0,0,0,1)");
    g.globalCompositeOperation = "destination-out";
    g.fillStyle = edge; g.fillRect(0, 0, 256, 512);
    return toTexture(c);
  }

  function boardTexture(title: string, rows: { key: string; state: string; title: string }[]) {
    const [c, g] = canvas2d(1024, 400);
    g.fillStyle = "#1d2f28"; g.fillRect(0, 0, 1024, 400);
    for (let i = 0; i < 2000; i += 1) {
      g.fillStyle = `rgba(255,255,255,${Math.random() * 0.03})`;
      g.fillRect(Math.random() * 1024, Math.random() * 400, 3, 1);
    }
    g.strokeStyle = "rgba(214,232,222,.3)"; g.lineWidth = 3;
    g.strokeRect(26, 22, 972, 356);
    g.fillStyle = "#e8f3ea";
    g.font = "600 42px -apple-system, 'PingFang SC', sans-serif";
    g.fillText("今日课业", 54, 86);
    g.fillStyle = "rgba(214,232,222,.6)";
    g.font = "500 22px ui-monospace, Menlo, monospace";
    g.fillText(String(title || "").slice(0, 40), 56, 120);
    g.strokeStyle = "rgba(214,232,222,.24)"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(54, 138); g.lineTo(740, 138); g.stroke();
    g.font = "500 26px -apple-system, 'PingFang SC', sans-serif";
    rows.slice(0, 5).forEach((row, i) => {
      const y = 184 + i * 44;
      const mark = row.state === "done" ? "✓" : row.state === "doing" ? "◐" : "○";
      g.fillStyle = row.state === "done" ? "rgba(150,240,200,.95)" : row.state === "doing" ? "rgba(255,214,140,.95)" : "rgba(214,232,222,.55)";
      g.fillText(mark, 56, y);
      g.fillStyle = "rgba(232,243,234,.88)";
      g.fillText(String(row.title || "").slice(0, 30), 96, y);
      g.fillStyle = "rgba(214,232,222,.45)";
      g.font = "500 19px ui-monospace, Menlo, monospace";
      g.fillText(String(row.key || ""), 812, y);
      g.font = "500 26px -apple-system, 'PingFang SC', sans-serif";
    });
    return toTexture(c);
  }

  function bannerTexture(color: string) {
    const [c, g] = canvas2d(256, 512);
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, color);
    grad.addColorStop(1, "rgba(12,10,8,.95)");
    g.fillStyle = grad; g.fillRect(0, 0, 256, 512);
    for (let i = 0; i < 500; i += 1) {
      g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`;
      g.fillRect(Math.random() * 256, Math.random() * 512, 2, 7);
    }
    g.strokeStyle = "rgba(236,214,158,.55)"; g.lineWidth = 5;
    g.strokeRect(22, 34, 212, 420);
    g.strokeStyle = "rgba(240,222,170,.9)"; g.lineWidth = 5;
    g.beginPath(); g.arc(128, 200, 52, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(128, 148); g.lineTo(128, 252); g.stroke();
    g.beginPath(); g.moveTo(96, 248); g.lineTo(128, 298); g.lineTo(160, 248); g.stroke();
    g.globalCompositeOperation = "destination-out";
    g.beginPath(); g.moveTo(0, 512); g.lineTo(128, 448); g.lineTo(256, 512); g.closePath(); g.fill();
    return toTexture(c);
  }

  const stoneMap = stoneTexture({});
  const stoneBump = stoneTexture({ base: [140, 140, 140], mortar: '#0e0e0e', grain: 0.5, vary: 8 });
  stoneBump.wrapS = stoneBump.wrapT = THREE.RepeatWrapping;
  const stoneRough = stoneTexture({ rows: 4, base: [150, 150, 150], mortar: "#8a8a8a", grain: 0.3, vary: 6 });
  const floorMap = stoneTexture({ rows: 4, base: [92, 82, 68], vary: 16 });
  floorMap.wrapS = floorMap.wrapT = THREE.RepeatWrapping;
  floorMap.repeat.set(6, 12);
  const woodMap = woodTexture({});
  woodMap.wrapS = woodMap.wrapT = THREE.RepeatWrapping;
  woodMap.repeat.set(4, 2);
  const woodBump = woodTexture({ base: '#5a5a5a' });
  woodBump.wrapS = woodBump.wrapT = THREE.RepeatWrapping;
  woodBump.repeat.set(4, 2);
  const glowMap = glowTexture();
  const flameMap = flameTexture();
  const glowCool = glowTexture({ warm: false });
  const glassMap = stainedGlassTexture();
  const runeMap = runeTexture();
  const shaftMap = shaftTexture();

  /* ── 材质 ───────────────────────────────────────────────── */
  const stoneMat = new THREE.MeshStandardMaterial({ map: stoneMap, roughnessMap: stoneRough, bumpMap: stoneBump, bumpScale: 0.06, roughness: 0.95, metalness: 0.02, color: 0x8f8272 });
  const stoneDark = new THREE.MeshStandardMaterial({ map: stoneMap, bumpMap: stoneBump, bumpScale: 0.05, roughness: 0.97, metalness: 0.02, color: 0x4a4438 });
  const floorMat = new THREE.MeshStandardMaterial({ map: floorMap, bumpMap: stoneBump, bumpScale: 0.07, roughness: 0.9, metalness: 0.03, color: 0x6d6355 });
  const woodMat = new THREE.MeshStandardMaterial({ map: woodMap, bumpMap: woodBump, bumpScale: 0.02, roughness: 0.68, metalness: 0.05, color: 0x241708 });
  const waxMat = new THREE.MeshStandardMaterial({ color: 0xe6d6ac, roughness: 0.55, emissive: 0x3a2410, emissiveIntensity: 0.35 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x24211d, roughness: 0.48, metalness: 0.72 });
  const pewterMat = new THREE.MeshStandardMaterial({ color: 0x3c3c39, roughness: 0.78, metalness: 0.12 });
  const glassMat = new THREE.MeshBasicMaterial({ map: glassMap, toneMapped: false });

  /* ── 灯光：暖色火光为主，冷色月光从彩窗补 ─────────────── */
  const hemi = new THREE.HemisphereLight(0x3d4760, 0x0a0705, 0.4);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffd7a8, 1.32);
  key.position.set(2.5, 10.5, -16);
  key.target.position.set(0, 1.2, 2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 46;
  key.shadow.camera.left = -10;
  key.shadow.camera.right = 10;
  key.shadow.camera.top = 14;
  key.shadow.camera.bottom = -10;
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.02;
  scene.add(key, key.target);

  const cooler = new THREE.DirectionalLight(0x7e9fd8, 0.5);
  cooler.position.set(-7, 5, 8);
  scene.add(cooler);

  const rim = new THREE.DirectionalLight(0xa9c4ff, 0.28);
  rim.position.set(4, 6, 16);
  scene.add(rim);

  const daisSpot = new THREE.SpotLight(0xffd2a0, 10, 16, 0.5, 0.65, 1.6);
  daisSpot.position.set(0, 9.4, -8.2);
  daisSpot.target.position.set(0, 1.2, -10.6);
  scene.add(daisSpot, daisSpot.target);

  const torchLights = [0, 1, 2, 3].map(() => {
    const light = new THREE.PointLight(0xffa552, 7, 13, 2);
    scene.add(light);
    return light;
  });
  const candleLights = [0, 1, 2].map(() => {
    const light = new THREE.PointLight(0xffbb78, 2.3, 7, 2);
    scene.add(light);
    return light;
  });

  /* 合批：同几何体 + 同材质的静态构件全部并成 InstancedMesh（1 个 draw call 画一整排） */
  const batch = (geo: THREE.BufferGeometry, material: THREE.Material, items: { x: number; y: number; z: number; rx?: number; ry?: number; rz?: number; sx?: number; sy?: number; sz?: number }[], { cast = true } = {}) => {
    if (!items.length) return null;
    const mesh = new THREE.InstancedMesh(geo, material, items.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    items.forEach((it, i) => {
      e.set(it.rx || 0, it.ry || 0, it.rz || 0);
      q.setFromEuler(e);
      m.compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1));
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };

  /* ── 房间 ───────────────────────────────────────────────── */
  const room = new THREE.Group();
  scene.add(room);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.w, ROOM.d), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);

  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.w, ROOM.d),
    new THREE.MeshStandardMaterial({ map: stoneMap, color: 0x201b17, roughness: 0.99 }),
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = ROOM.h;
  room.add(ceiling);

  /** 带拱窗洞的墙：ShapeGeometry + 洞 */
  function wallWithWindows(width: number, height: number, windows: { x: number; w: number; bottom: number; spring: number; apex: number }[]) {
    const shape = new THREE.Shape();
    shape.moveTo(-width / 2, 0);
    shape.lineTo(width / 2, 0);
    shape.lineTo(width / 2, height);
    shape.lineTo(-width / 2, height);
    shape.lineTo(-width / 2, 0);
    windows.forEach((spec) => {
      const hole = new THREE.Path();
      const half = spec.w / 2;
      const x0 = spec.x - half, x1 = spec.x + half;
      hole.moveTo(x0, spec.bottom);
      hole.lineTo(x1, spec.bottom);
      hole.lineTo(x1, spec.spring);
      hole.quadraticCurveTo(x1, spec.apex - (spec.apex - spec.spring) * 0.12, spec.x, spec.apex);
      hole.quadraticCurveTo(x0, spec.apex - (spec.apex - spec.spring) * 0.12, x0, spec.spring);
      hole.lineTo(x0, spec.bottom);
      shape.holes.push(hole);
    });
    const geo = new THREE.ShapeGeometry(shape, 24);
    const mat = stoneMat.clone();
    mat.map = stoneMap.clone();
    mat.map.wrapS = mat.map.wrapT = THREE.RepeatWrapping;
    mat.map.repeat.set(width / 8, height / 8);
    mat.map.needsUpdate = true;
    mat.roughnessMap = null;
    mat.bumpMap = stoneBump;
    mat.bumpScale = 0.06;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  /** 把 ShapeGeometry 的 uv 归一化到 0..1（否则坐标直接当 uv，彩窗会被拉成条纹） */
  function normalizeUV(geo: THREE.BufferGeometry) {
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const sx = bb.max.x - bb.min.x || 1;
    const sy = bb.max.y - bb.min.y || 1;
    const pos = geo.getAttribute("position");
    const uv = geo.getAttribute("uv");
    for (let i = 0; i < pos.count; i += 1) {
      uv.setXY(i, (pos.getX(i) - bb.min.x) / sx, (pos.getY(i) - bb.min.y) / sy);
    }
    uv.needsUpdate = true;
    return geo;
  }

  /** 拱形玻璃（绝对坐标，避免「高度 = 从 0 开始」的错位） */
  function archGlass(x: number, w: number, bottom: number, spring: number, apex: number, material: THREE.Material) {
    const shape = new THREE.Shape();
    const half = w / 2;
    shape.moveTo(x - half, bottom);
    shape.lineTo(x + half, bottom);
    shape.lineTo(x + half, spring);
    shape.quadraticCurveTo(x + half, apex - (apex - spring) * 0.12, x, apex);
    shape.quadraticCurveTo(x - half, apex - (apex - spring) * 0.12, x - half, spring);
    shape.lineTo(x - half, bottom);
    return new THREE.Mesh(normalizeUV(new THREE.ShapeGeometry(shape, 32)), material);
  }

  const bigWindow = { x: 0, w: 6.4, bottom: 3.1, spring: 7.4, apex: 9.9 };
  const frontWall = wallWithWindows(ROOM.w, ROOM.h, [bigWindow]);
  frontWall.position.set(0, 0, FAR);
  room.add(frontWall);

  const sideWin = [
    { x: -8.4, w: 1.8, bottom: 3.4, spring: 5.9, apex: 7.4 },
    { x: -2.6, w: 1.8, bottom: 3.4, spring: 5.9, apex: 7.4 },
    { x: 3.2, w: 1.8, bottom: 3.4, spring: 5.9, apex: 7.4 },
    { x: 8.8, w: 1.8, bottom: 3.4, spring: 5.9, apex: 7.4 },
  ];
  const leftWall = wallWithWindows(ROOM.d, ROOM.h, sideWin.map((w) => ({ ...w, x: -w.x })));
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-ROOM.w / 2, 0, 0);
  room.add(leftWall);
  const rightWall = wallWithWindows(ROOM.d, ROOM.h, sideWin);
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.position.set(ROOM.w / 2, 0, 0);
  room.add(rightWall);
  const backWall = wallWithWindows(ROOM.w, ROOM.h, []);
  backWall.rotation.y = Math.PI;
  backWall.position.set(0, 0, ROOM.d / 2);
  room.add(backWall);

  // 大彩窗
  const glass = archGlass(bigWindow.x, bigWindow.w, bigWindow.bottom, bigWindow.spring, bigWindow.apex, glassMat);
  glass.position.set(0, 0, FAR - 0.05);
  room.add(glass);
  // 侧墙小彩窗
  sideWin.forEach((w) => {
    const pane = archGlass(w.x, w.w, w.bottom, w.spring, w.apex, glassMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.set(-ROOM.w / 2 - 0.05, 0, 0);
    room.add(pane);
    const pane2 = archGlass(w.x, w.w, w.bottom, w.spring, w.apex, glassMat);
    pane2.rotation.y = -Math.PI / 2;
    pane2.position.set(ROOM.w / 2 + 0.05, 0, 0);
    room.add(pane2);
  });

  // 彩窗外的暖光晕（没有后处理也能有「发光」的感觉）
  {
    const bloom = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xffca88, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    bloom.scale.set(13, 13, 1);
    bloom.position.set(0, 7.0, FAR + 0.5);
    room.add(bloom);
  }

  // 窗棂（合批：unit box + scale）
  {
    const bars: { x: number; y: number; z: number; sx: number; sy: number }[] = [];
    [0, -2.1, 2.1].forEach((x) => bars.push({ x, y: 5.3, z: FAR + 0.02, sx: 0.18, sy: 4.4 }));
    [4.6, 6.2, 7.4].forEach((y) => bars.push({ x: 0, y, z: FAR + 0.02, sx: 6.4, sy: 0.16 }));
    [0, -1.0, 1.0].forEach((dx) => bars.push({ x: dx, y: 8.6, z: FAR + 0.02, sx: 0.16, sy: 2.6 }));
    batch(new THREE.BoxGeometry(1, 1, 0.16), stoneDark, bars.map((b) => ({ ...b, sx: b.sx, sy: b.sy, sz: 1 })));
  }

  // 肋拱 + 柱（合批：5 道拱 + 10 根柱子压到 4 个 draw call）
  {
    const ribZ = [-8.6, -4.4, -0.2, 4.0, 8.2];
    batch(new THREE.TorusGeometry(4.6, 0.16, 8, 32, Math.PI), stoneDark, ribZ.map((z) => ({ x: 0, y: 5.1, z })));
    const cols: { x: number; y: number; z: number }[] = [];
    const caps: { x: number; y: number; z: number }[] = [];
    const bases: { x: number; y: number; z: number }[] = [];
    ribZ.forEach((z) => {
      [-4.6, 4.6].forEach((x) => {
        cols.push({ x, y: 2.55, z });
        caps.push({ x, y: 5.02, z });
        bases.push({ x, y: 0.15, z });
      });
    });
    batch(new THREE.CylinderGeometry(0.3, 0.34, 5.1, 14), stoneDark, cols);
    batch(new THREE.BoxGeometry(0.8, 0.24, 0.8), stoneDark, caps);
    batch(new THREE.CylinderGeometry(0.46, 0.5, 0.3, 14), stoneDark, bases);
  }

  /* 侧墙壁柱 + 墙裙：把「一整片橙色墙」拆成有节奏的进深 */
  {
    const pilasters: { x: number; y: number; z: number }[] = [];
    const caps: { x: number; y: number; z: number }[] = [];
    [-11.2, -6.8, -2.4, 2.0, 6.4, 10.4].forEach((z) => {
      [-1, 1].forEach((side) => {
        pilasters.push({ x: side * (ROOM.w / 2 - 0.19), y: 2.55, z });
        caps.push({ x: side * (ROOM.w / 2 - 0.2), y: 5.02, z });
      });
    });
    batch(new THREE.BoxGeometry(0.34, 5.1, 0.62), stoneDark, pilasters);
    batch(new THREE.BoxGeometry(0.52, 0.22, 0.8), stoneDark, caps);
  }
  [-1, 1].forEach((side) => {
    const dado = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.15, ROOM.d), stoneDark);
    dado.position.set(side * (ROOM.w / 2 - 0.05), 0.58, 0);
    dado.receiveShadow = true;
    room.add(dado);
  });

  // 高台 + 主桌（尽头）
  const dais = new THREE.Group();
  room.add(dais);
  const daisBase = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.42, 3.0), stoneMat);
  daisBase.position.set(0, 0.21, -11.2);
  daisBase.castShadow = daisBase.receiveShadow = true;
  dais.add(daisBase);
  const daisStep = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.18, 3.8), stoneDark);
  daisStep.position.set(0, 0.09, -11.0);
  daisStep.receiveShadow = true;
  dais.add(daisStep);

  const highTable = new THREE.Group();
  highTable.position.set(0, 0.42, -10.3);
  room.add(highTable);
  const htTop = new THREE.Mesh(new THREE.BoxGeometry(7.0, 0.14, 1.0), woodMat);
  htTop.position.y = 0.78;
  htTop.castShadow = htTop.receiveShadow = true;
  highTable.add(htTop);
  [[-3.1, -0.36], [3.1, -0.36], [-3.1, 0.36], [3.1, 0.36]].forEach(([x, dz]) => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.78, 0.14), woodMat);
    leg.position.set(x, 0.39, dz);
    leg.castShadow = true;
    highTable.add(leg);
  });
  // 主桌上的金杯与烛台
  for (let i = 0; i < 9; i += 1) {
    const x = -3 + i * 0.75;
    const goblet = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.16, 10), new THREE.MeshStandardMaterial({ color: 0xb08a3c, roughness: 0.32, metalness: 0.75 }));
    goblet.position.set(x, 0.93, 0.18);
    goblet.castShadow = true;
    highTable.add(goblet);
  }

  // 教师席：主桌后面坐着四位（只给剪影，避免和七个真身抢注意力）
  {
    const staffRobe = new THREE.MeshStandardMaterial({ color: 0x0a0b10, roughness: 0.9 });
    const staffSkin = new THREE.MeshStandardMaterial({ color: 0xdcb08c, roughness: 0.75 });
    const staffHair = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.95 });
    const staffHat = new THREE.MeshStandardMaterial({ color: 0x12101a, roughness: 0.95 });
    const xs = [-2.5, -0.85, 0.85, 2.5];
    batch(new THREE.CapsuleGeometry(0.21, 0.42, 4, 10), staffRobe, xs.map((x) => ({ x, y: 1.3, z: -11.15 })));
    batch(new THREE.SphereGeometry(0.13, 14, 10), staffSkin, xs.map((x) => ({ x, y: 1.84, z: -11.15 })));
    batch(new THREE.SphereGeometry(0.134, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.42), staffHair, xs.map((x) => ({ x, y: 1.85, z: -11.15 })));
    batch(new THREE.ConeGeometry(0.17, 0.36, 10), staffHat, xs.map((x) => ({ x, y: 2.08, z: -11.15 })));
  }

  // 黑板（右墙）
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(5.4, 2.1),
    new THREE.MeshStandardMaterial({ map: boardTexture("", []), roughness: 0.8, metalness: 0.04, emissive: 0xffffff, emissiveIntensity: 0.34 }),
  );
  board.rotation.y = -Math.PI / 2;
  board.position.set(ROOM.w / 2 - 0.06, 3.2, -4.4);
  room.add(board);
  const boardFrame = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.34, 5.64), woodMat);
  boardFrame.position.set(ROOM.w / 2 - 0.12, 3.2, -4.4);
  room.add(boardFrame);
  const chalkTray = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 5.4), woodMat);
  chalkTray.position.set(ROOM.w / 2 - 0.2, 2.1, -4.4);
  room.add(chalkTray);

  // 旗（挂侧墙柱间）
  ["#5b1f2b", "#1f3a5b", "#2f4a2a"].forEach((color, i) => {
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 3.0),
      new THREE.MeshStandardMaterial({ map: bannerTexture(color), roughness: 0.92, side: THREE.DoubleSide }),
    );
    const z = -9.6 + i * 3.4;
    const side = i % 2 ? 1 : -1;
    banner.position.set(side * (ROOM.w / 2 - 0.08), 5.0, z);
    banner.rotation.y = side * -Math.PI / 2;
    room.add(banner);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.75, 8), ironMat);
    pole.rotation.x = Math.PI / 2;
    pole.position.set(side * (ROOM.w / 2 - 0.12), 6.6, z);
    room.add(pole);
  });

  // 壁灯（火盆）
  const torches: THREE.Sprite[] = [];
  const torchPositions = [
    [-ROOM.w / 2 + 0.35, 4.0, -8.6], [-ROOM.w / 2 + 0.35, 4.0, 0.0], [-ROOM.w / 2 + 0.35, 4.0, 8.4],
    [ROOM.w / 2 - 0.35, 4.0, -8.6], [ROOM.w / 2 - 0.35, 4.0, 0.0], [ROOM.w / 2 - 0.35, 4.0, 8.4],
  ];
  torchPositions.forEach(([x, y, z]) => {
    const bracket = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.5, 8), ironMat);
    bracket.position.set(x, y - 0.3, z);
    room.add(bracket);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.1, 0.14, 10), ironMat);
    bowl.position.set(x, y - 0.02, z);
    room.add(bowl);
    const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: flameMap, color: 0xffb060, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    flame.scale.set(0.72, 1.0, 1);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xff9a4d, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    halo.scale.set(2.2, 2.2, 1);
    halo.position.set(x, y + 0.3, z);
    room.add(halo);
    flame.position.set(x, y + 0.32, z);
    room.add(flame);
    torches.push(flame);
  });

  /* ── 长桌 + 长凳 + 餐具（全部合批：2 张桌 + 几百件餐具压到十个 draw call） ── */
  const plateGeo = new THREE.CylinderGeometry(0.115, 0.1, 0.008, 16);
  const gobletGeo = new THREE.CylinderGeometry(0.05, 0.038, 0.13, 10);
  const bowlGeo = new THREE.CylinderGeometry(0.1, 0.06, 0.05, 12);
  const topGeo = new THREE.BoxGeometry(2.2, 0.14, TABLE_LEN);
  const runnerGeo = new THREE.BoxGeometry(0.92, 0.012, TABLE_LEN - 0.7);
  const legGeo = new THREE.BoxGeometry(0.14, 0.78, 0.14);
  const benchGeo = new THREE.BoxGeometry(0.36, 0.1, TABLE_LEN);
  const loafGeo = new THREE.SphereGeometry(0.1, 10, 8);
  const jugGeo = new THREE.CylinderGeometry(0.075, 0.09, 0.21, 10);
  const stickGeo = new THREE.CylinderGeometry(0.035, 0.06, 0.26, 10);
  const candleGeo = new THREE.CylinderGeometry(0.028, 0.03, 0.22, 10);

  const goldMat = new THREE.MeshStandardMaterial({ color: 0x8a6a24, roughness: 0.34, metalness: 0.72 });
  const bowlPropMat = new THREE.MeshStandardMaterial({ color: 0x5e4d2c, roughness: 0.72, metalness: 0.18 });
  const loafMat = new THREE.MeshStandardMaterial({ color: 0x6a3c18, roughness: 0.9 });
  const jugMat = new THREE.MeshStandardMaterial({ color: 0x4c4640, roughness: 0.62, metalness: 0.2 });
  const runnerMat = new THREE.MeshStandardMaterial({ color: 0x4a1b23, roughness: 0.92, metalness: 0.02 });

  const buckets: Record<string, THREE.Matrix4[]> = {
    top: [], runner: [], leg: [], bench: [], plate: [], goblet: [], bowl: [], loaf: [], jug: [], stick: [], wax: [],
  };
  const put = (key: string, x: number, y: number, z: number, ry = 0) => {
    const m = new THREE.Matrix4().makeRotationY(ry);
    m.setPosition(x, y, z);
    buckets[key].push(m);
  };

  const deskFlames: THREE.Sprite[] = [];
  TABLE_X.forEach((tx) => {
    put("top", tx, 0.78, TABLE_Z);
    put("runner", tx, 0.857, TABLE_Z);
    for (let i = 0; i < 8; i += 1) {
      const z = TABLE_Z - TABLE_LEN / 2 + 0.6 + i * (TABLE_LEN - 1.2) / 7;
      [-0.82, 0.82].forEach((dx) => put("leg", tx + dx, 0.39, z));
    }
    [-1.42, 1.42].forEach((dx) => put("bench", tx + dx, 0.46, TABLE_Z));

    for (let i = 0; i < 16; i += 1) {
      const z = TABLE_Z - TABLE_LEN / 2 + 0.5 + i * (TABLE_LEN - 1) / 15;
      [-0.52, 0.52].forEach((dx) => {
        put("plate", tx + dx, 0.855, z);
        put("goblet", tx + dx + 0.28, 0.9, z + 0.2);
      });
      if (i % 3 === 0) {
        put("bowl", tx, 0.88, z);
        put("loaf", tx + 0.34, 0.9, z + 0.14);
        put("jug", tx - 0.5, 0.96, z - 0.2);
      }
      if (i % 3 === 1) {
        put("stick", tx, 0.855, z);
        put("wax", tx, 0.985, z);
        const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: flameMap, color: 0xffc884, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
        flame.scale.set(0.22, 0.34, 1);
        flame.position.set(tx, 1.16, z);
        scene.add(flame);
        deskFlames.push(flame);
      }
    }
  });

  function instance(geo: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.Matrix4[], { cast = true } = {}) {
    if (!matrices.length) return null;
    const mesh = new THREE.InstancedMesh(geo, material, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  }

  instance(topGeo, woodMat, buckets.top);
  instance(runnerGeo, runnerMat, buckets.runner, { cast: false });
  instance(legGeo, woodMat, buckets.leg);
  instance(benchGeo, woodMat, buckets.bench);
  instance(plateGeo, pewterMat, buckets.plate, { cast: false });
  instance(gobletGeo, goldMat, buckets.goblet, { cast: false });
  instance(bowlGeo, bowlPropMat, buckets.bowl, { cast: false });
  instance(loafGeo, loafMat, buckets.loaf, { cast: false });
  instance(jugGeo, jugMat, buckets.jug, { cast: false });
  instance(stickGeo, ironMat, buckets.stick, { cast: false });
  instance(candleGeo, waxMat, buckets.wax, { cast: false });

  /* ── 学生：InstancedMesh 人群 + 七个「真身」 ─────────────── */
  const seats: { x: number; z: number; rot: number }[] = [];
  TABLE_X.forEach((tx) => {
    [-1.42, 1.42].forEach((dx) => {
      for (let i = 0; i < 24; i += 1) {
        const z = -TABLE_LEN / 2 + 0.6 + i * (TABLE_LEN - 1.2) / 23;
        const rot = dx < 0 ? Math.PI / 2 : -Math.PI / 2;
        seats.push({ x: tx + dx, z: z + TABLE_Z, rot });
      }
    });
  });
  // 给七台机器人留的座位（靠走道、分布在中段）
  const botSeatIdx = [];
  const botSeats = [
    { x: TABLE_X[0] + 1.42, z: -1.4, rot: -Math.PI / 2 },
    { x: TABLE_X[0] + 1.42, z: 1.6, rot: -Math.PI / 2 },
    { x: TABLE_X[0] + 1.42, z: 4.6, rot: -Math.PI / 2 },
    { x: TABLE_X[1] - 1.42, z: -0.4, rot: Math.PI / 2 },
    { x: TABLE_X[1] - 1.42, z: 2.6, rot: Math.PI / 2 },
    { x: TABLE_X[1] - 1.42, z: 5.6, rot: Math.PI / 2 },
    { x: TABLE_X[1] - 1.42, z: 7.6, rot: Math.PI / 2 },
  ];

  const crowd = seats.filter((s) => !botSeats.some((b) => Math.abs(b.x - s.x) < 0.2 && Math.abs(b.z - s.z) < 0.6));

  const robeGeo = new THREE.CapsuleGeometry(0.2, 0.46, 4, 10);
  const shoulderGeo = new THREE.CapsuleGeometry(0.24, 0.1, 4, 10).rotateZ(Math.PI / 2);
  const headGeo = new THREE.SphereGeometry(0.128, 14, 12);
  const hairGeo = new THREE.SphereGeometry(0.136, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56);
  const hatGeo = new THREE.ConeGeometry(0.16, 0.34, 10);
  const robeMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.02 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xcf9f7c, roughness: 0.76 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x2a1d14, roughness: 0.95 });

  const robeInst = new THREE.InstancedMesh(robeGeo, robeMat, crowd.length);
  const shoulderInst = new THREE.InstancedMesh(shoulderGeo, robeMat, crowd.length);
  const headInst = new THREE.InstancedMesh(headGeo, skinMat, crowd.length);
  const hairInst = new THREE.InstancedMesh(hairGeo, hairMat, crowd.length);
  const hats = crowd.filter((_, i) => i % 5 === 0);
  const hatInst = new THREE.InstancedMesh(hatGeo, new THREE.MeshStandardMaterial({ color: 0x0b0a10, roughness: 0.96 }), hats.length);
  [robeInst, shoulderInst, headInst, hairInst, hatInst].forEach((m) => {
    m.castShadow = false;
    m.receiveShadow = true;
    scene.add(m);
  });

  {
    const matrix = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    crowd.forEach((seat, i) => {
      const s = 0.92 + ((i * 37) % 17) / 100;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), seat.rot);
      scale.set(s, s, s);

      const robe = new THREE.Color(ROBE_COLORS[i % ROBE_COLORS.length]);

      pos.set(seat.x, 0.88 * s, seat.z);
      matrix.compose(pos, q, scale);
      robeInst.setMatrixAt(i, matrix);
      robeInst.setColorAt(i, robe);
      pos.set(seat.x, 1.2 * s, seat.z);
      matrix.compose(pos, q, scale);
      shoulderInst.setMatrixAt(i, matrix);
      shoulderInst.setColorAt(i, robe);

      pos.set(seat.x, 1.46 * s, seat.z);
      matrix.compose(pos, q, scale);
      headInst.setMatrixAt(i, matrix);
      headInst.setColorAt(i, new THREE.Color(SKIN_COLORS[i % SKIN_COLORS.length]));

      pos.set(seat.x, 1.47 * s, seat.z);
      matrix.compose(pos, q, scale);
      hairInst.setMatrixAt(i, matrix);
      hairInst.setColorAt(i, new THREE.Color(HAIR_COLORS[i % HAIR_COLORS.length]));
    });
    const hatMatrix = new THREE.Matrix4();
    const hatQ = new THREE.Quaternion();
    const hatPos = new THREE.Vector3();
    const hatScale = new THREE.Vector3();
    hats.forEach((seat, i) => {
      const s = 0.92 + ((i * 37) % 17) / 100;
      hatQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), seat.rot);
      hatScale.set(s, s, s);
      hatPos.set(seat.x, 1.74 * s, seat.z);
      hatMatrix.compose(hatPos, hatQ, hatScale);
      hatInst.setMatrixAt(i, hatMatrix);
    });
    [robeInst, shoulderInst, headInst, hairInst, hatInst].forEach((m) => {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    });
  }

  /* ── 七个真身：袍子 + 肩 + 头 + 头发 + 双臂 + 魔杖 + 光球 + 咒语 ── */
  interface Pupil {
    id: string;
    group: THREE.Group;
    robe: THREE.MeshStandardMaterial;
    orb: THREE.Mesh;
    orbHalo: THREE.Sprite;
    wandTip: THREE.Object3D;
    arm: THREE.Mesh;
    head: THREE.Mesh;
    label: THREE.Sprite;
    spell: THREE.Points;
    spellPos: Float32Array;
    tone: string;
    pose: string;
    baseY: number;
    castUntil: number;
  }
  const pupils: Pupil[] = [];

  function labelTexture(name: string, status: string, color: string) {
    const [c, g] = canvas2d(512, 128);
    const pad = 10, w = 512, h = 128;
    g.fillStyle = "rgba(8,7,6,.78)";
    g.beginPath();
    const r = 30;
    g.moveTo(pad + r, pad); g.lineTo(w - pad - r, pad); g.quadraticCurveTo(w - pad, pad, w - pad, pad + r);
    g.lineTo(w - pad, h - pad - r); g.quadraticCurveTo(w - pad, h - pad, w - pad - r, h - pad);
    g.lineTo(pad + r, h - pad); g.quadraticCurveTo(pad, h - pad, pad, h - pad - r);
    g.lineTo(pad, pad + r); g.quadraticCurveTo(pad, pad, pad + r, pad);
    g.closePath(); g.fill();
    g.strokeStyle = color; g.lineWidth = 3; g.stroke();
    g.fillStyle = color;
    g.beginPath(); g.arc(pad + 26, h / 2, 7, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#f2ece0";
    g.font = "600 38px -apple-system, 'PingFang SC', sans-serif";
    g.fillText(name.slice(0, 10), pad + 44, h / 2 + 12);
    g.fillStyle = "rgba(226,214,196,.66)";
    g.font = "500 24px ui-monospace, Menlo, monospace";
    g.fillText(status.slice(0, 12), pad + 44, h / 2 + 40);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }

  function colorOf(tone: string) {
    return new THREE.Color(TONE[tone] ?? TONE.neutral);
  }

  // 身体 + 肩：一份共享几何体（几何体已经把坐姿高度烘进去了）
  const PUPIL_BODY_GEO = (() => {
    const torso = new THREE.CapsuleGeometry(0.2, 0.46, 5, 12).translate(0, 0.88, 0);
    const shoulders = new THREE.CapsuleGeometry(0.26, 0.1, 4, 12).rotateZ(Math.PI / 2).scale(1, 0.72, 1).translate(0, 1.2, 0);
    const merged = new THREE.BufferGeometry();
    const pos = [...torso.attributes.position.array, ...shoulders.attributes.position.array];
    const nor = [...torso.attributes.normal.array, ...shoulders.attributes.normal.array];
    const idx = [...torso.index.array, ...Array.from(shoulders.index.array, (v) => v + torso.attributes.position.count)];
    merged.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    merged.setIndex(idx);
    return merged;
  })();

  const orbGeo = new THREE.SphereGeometry(0.07, 14, 10);
  const armGeo = new THREE.CylinderGeometry(0.05, 0.045, 0.58, 8);
  const wandGeo = new THREE.CylinderGeometry(0.012, 0.016, 0.44, 6);
  const wandMat = new THREE.MeshStandardMaterial({ color: 0x2a1a12, roughness: 0.6 });

  function makePupil(actor, seat: { x: number; z: number; rot: number }) {
    const group = new THREE.Group();
    group.position.set(seat.x, 0, seat.z);
    group.rotation.y = seat.rot;
    scene.add(group);
    const accent = colorOf(actor.tone);
    const robe = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x0b0c12).lerp(accent, 0.026),
      roughness: 0.88, metalness: 0.03,
      emissive: accent.clone().multiplyScalar(0.05), emissiveIntensity: 0.32,
    });
    const body = new THREE.Mesh(PUPIL_BODY_GEO, robe);
    body.castShadow = true;
    group.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 12), skinMat.clone());
    head.position.y = 1.44;
    head.castShadow = true;
    group.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.135, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat.clone());
    hair.position.y = 1.47;
    group.add(hair);

    const arm = new THREE.Mesh(armGeo, robe);
    arm.position.set(0.22, 1.02, 0.02);
    arm.rotation.z = -0.5;
    arm.rotation.x = -0.35;
    arm.castShadow = true;
    group.add(arm);
    const wand = new THREE.Mesh(wandGeo, wandMat);
    wand.position.set(0, 0.4, 0);
    wand.rotation.x = 0.22;
    arm.add(wand);
    const wandTip = new THREE.Object3D();
    wandTip.position.set(0, 0.23, 0);
    wand.add(wandTip);
    const tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: accent, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    tipGlow.scale.set(0.22, 0.22, 1);
    wandTip.add(tipGlow);

    const orb = new THREE.Mesh(orbGeo, new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 2.6, roughness: 0.3, toneMapped: false }));
    group.add(orb);
    const orbHalo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: accent, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    orbHalo.scale.set(0.85, 0.85, 1);
    group.add(orbHalo);

    const spellCount = 44;
    const spellGeo = new THREE.BufferGeometry();
    const spellPos = new Float32Array(spellCount * 3);
    spellGeo.setAttribute("position", new THREE.BufferAttribute(spellPos, 3));
    const spell = new THREE.Points(spellGeo, new THREE.PointsMaterial({
      map: glowMap, color: accent, size: 0.09, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
    }));
    spell.visible = false;
    scene.add(spell);

    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(actor.displayName, actor.statusLabel || "", "#c8b28e"), transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
    label.scale.set(1.18, 0.295, 1);
    label.position.y = 1.95;
    label.center.set(0.5, 0);
    group.add(label);

    return { group, robe, orb, orbHalo, wandTip, arm, head, label, spell, spellPos, tone: actor.tone, pose: actor.pose, baseY: 0, castUntil: 0 };
  }

  const professor = { group: null as THREE.Group | null, robe: null as THREE.MeshStandardMaterial | null, label: null as THREE.Sprite | null, wandTip: null as THREE.Object3D | null, arm: null as THREE.Mesh | null, castUntil: 0, id: "" };

  function makeProfessor(actor) {
    const group = new THREE.Group();
    group.position.set(0, 0.42, -11.2);
    group.scale.setScalar(1.12);
    scene.add(group);
    const accent = colorOf(actor.tone || "lead");
    const robe = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x120e1c).lerp(accent, 0.014),
      roughness: 0.85, metalness: 0.04,
      emissive: accent.clone().multiplyScalar(0.05), emissiveIntensity: 0.3,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.78, 6, 14), robe);
    body.position.y = 1.0;
    body.castShadow = true;
    group.add(body);
    const shoulders = new THREE.Mesh(new THREE.CapsuleGeometry(0.31, 0.14, 4, 12), robe);
    shoulders.rotation.z = Math.PI / 2;
    shoulders.position.y = 1.42;
    shoulders.scale.set(1, 0.72, 1);
    shoulders.castShadow = true;
    group.add(shoulders);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 14), skinMat.clone());
    head.position.y = 1.68;
    head.castShadow = true;
    group.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshStandardMaterial({ color: 0x9a938a, roughness: 0.95 }));
    hair.position.y = 1.7;
    group.add(hair);
    const beard = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 12), new THREE.MeshStandardMaterial({ color: 0xcfc7b8, roughness: 0.96 }));
    beard.position.set(0, 1.52, 0.07);
    beard.rotation.x = Math.PI;
    beard.scale.set(1.1, 1.4, 1.1);
    group.add(beard);
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.56, 14), new THREE.MeshStandardMaterial({ color: 0x1a1428, roughness: 0.9 }));
    hat.position.set(0.02, 1.98, 0);
    hat.rotation.z = -0.1;
    hat.castShadow = true;
    group.add(hat);

    const arm = new THREE.Mesh(armGeo, robe);
    arm.position.set(-0.26, 1.36, 0.04);
    arm.rotation.z = 2.1;
    arm.rotation.x = -0.55;
    arm.castShadow = true;
    group.add(arm);
    const wand = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.54, 6), wandMat);
    wand.position.set(0, 0.36, 0);
    arm.add(wand);
    const wandTip = new THREE.Object3D();
    wandTip.position.set(0, 0.3, 0);
    wand.add(wandTip);
    const tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xbfe6ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    tipGlow.scale.set(0.34, 0.34, 1);
    wandTip.add(tipGlow);

    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(actor.displayName, actor.statusLabel || "授课中", "#9fd8ff"), transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
    label.scale.set(1.36, 0.34, 1);
    label.position.y = 2.2;
    label.center.set(0.5, 0);
    group.add(label);

    return { group, robe, label, wandTip, arm, castUntil: 0 };
  }

  /* ── 呼神护卫：银蓝牡鹿 ─────────────────────────────────── */
  /* 点学生 / 教授（选中某个机器人）时，魔杖尖端涌出银雾，凝成一头牡鹿在长桌上空奔跑，最后碎成光屑。
     纯程序几何 + 叠加发光：没有贴图，也不进 React；motion 为 reduced 时只原地显形、不绕场。 */
  const PATRONUS_SILVER = 0xd9f1ff;
  const PATRONUS_SCALE = 1.05;
  const PATRONUS_BODY = 0.3;
  const PATRONUS_TRAIL = 72;
  const PATRONUS_LIFE = 5.4;

  interface Patronus {
    group: THREE.Group;
    glow: THREE.Sprite;
    burst: THREE.Sprite;
    trail: THREE.Points;
    trailPos: Float32Array;
    materials: THREE.MeshBasicMaterial[];
    legs: THREE.Group[];
    knees: THREE.Group[];
    curve: THREE.CatmullRomCurve3;
    from: THREE.Vector3;
    born: number;
    at: THREE.Vector3;
    pos: THREE.Vector3;
    tan: THREE.Vector3;
  }
  const patronuses: Patronus[] = [];
  const lastCast = new Map<string, number>();
  // 镜头跟随：followOn 是舞台工具里的开关；followSkip 表示这次不跟（用户拖了舞台 / 换了机位）
  let followOn = true;
  let followSkip = false;
  const PATRONUS_FORWARD = new THREE.Vector3(0, 0, 1);

  function patronusPath(from: THREE.Vector3) {
    const side = from.x < 0 ? 1 : -1;
    return new THREE.CatmullRomCurve3([
      from.clone(),
      from.clone().add(new THREE.Vector3(0, 1.15, 0.2)),
      new THREE.Vector3(from.x * 0.55, 2.7, from.z - 0.6),
      new THREE.Vector3(side * 3.1, 3.3, from.z + 1.8),
      new THREE.Vector3(side * 2.5, 3.5, 6.2),
      new THREE.Vector3(-side * 0.4, 3.4, 7.4),
      new THREE.Vector3(-side * 2.6, 3.2, 2.2),
      new THREE.Vector3(0, 3.0, -3.0),
      new THREE.Vector3(side * 1.0, 2.9, -5.4),
    ], false, "catmullrom", 0.35);
  }

  function makePatronus(from: THREE.Vector3): Patronus {
    const group = new THREE.Group();
    const materials: THREE.MeshBasicMaterial[] = [];
    const legs: THREE.Group[] = [];
    const knees: THREE.Group[] = [];
    const mat = () => {
      const m = new THREE.MeshBasicMaterial({
        color: 0xbfe6ff, transparent: true, opacity: PATRONUS_BODY, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false,
      });
      materials.push(m);
      return m;
    };
    const add = (geo: THREE.BufferGeometry, position: [number, number, number], rotation?: [number, number, number]) => {
      const mesh = new THREE.Mesh(geo, mat());
      mesh.position.set(position[0], position[1], position[2]);
      if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
      group.add(mesh);
      return mesh;
    };

    // 躯干：一整颗胶囊，不再叠臀 / 胸球——半透明叠面会露出内部亮斑（面朝 +Z，蹄在地面，肩高约 1）
    add(new THREE.CapsuleGeometry(0.185, 0.66, 8, 14), [0, 0.95, -0.02], [Math.PI / 2, 0, 0]).scale.set(0.94, 1, 1);
    // 颈 + 头 + 口鼻 + 耳
    add(new THREE.CapsuleGeometry(0.105, 0.42, 6, 12), [0, 1.22, 0.44], [0.72, 0, 0]);
    add(new THREE.CapsuleGeometry(0.085, 0.2, 6, 12), [0, 1.46, 0.63], [1.38, 0, 0]);
    add(new THREE.ConeGeometry(0.055, 0.22, 10), [0, 1.43, 0.8], [Math.PI / 2 + 0.16, 0, 0]);
    [-1, 1].forEach((sign) => {
      add(new THREE.ConeGeometry(0.042, 0.15, 8), [sign * 0.075, 1.62, 0.52], [-0.3, 0, sign * -0.45]);
    });

    // 鹿角：两条主枝 + 分叉，都是细圆柱
    const antlerMat = mat();
    const twig = (a: THREE.Vector3, b: THREE.Vector3, r = 0.014) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      const geo = new THREE.CylinderGeometry(r * 0.7, r, len, 5).translate(0, len / 2, 0);
      const mesh = new THREE.Mesh(geo, antlerMat);
      mesh.position.copy(a);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      group.add(mesh);
    };
    [-1, 1].forEach((s) => {
      const base = new THREE.Vector3(s * 0.055, 1.6, 0.56);
      const mid = new THREE.Vector3(s * 0.13, 1.78, 0.48);
      const tip = new THREE.Vector3(s * 0.22, 1.92, 0.4);
      const end = new THREE.Vector3(s * 0.26, 2.02, 0.28);
      twig(base, mid); twig(mid, tip); twig(tip, end);
      twig(mid, new THREE.Vector3(s * 0.2, 1.9, 0.66), 0.01);
      twig(tip, new THREE.Vector3(s * 0.32, 2.0, 0.52), 0.009);
    });

    // 四条腿：髋枢轴 + 膝关节两段，跑起来才有蹄子收放，不是四根棍
    const leg = (x: number, z: number, front: boolean) => {
      const hip = new THREE.Group();
      hip.position.set(x, 0.78, z);
      hip.add(new THREE.Mesh(new THREE.CylinderGeometry(front ? 0.062 : 0.07, 0.048, 0.42, 6).translate(0, -0.21, 0), mat()));
      const knee = new THREE.Group();
      knee.position.set(0, -0.42, 0);
      knee.add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.026, 0.38, 6).translate(0, -0.19, 0), mat()));
      hip.add(knee);
      group.add(hip);
      legs.push(hip);
      knees.push(knee);
    };
    leg(-0.13, 0.32, true); leg(0.13, 0.32, true);
    leg(-0.14, -0.34, false); leg(0.14, -0.34, false);
    // 尾
    add(new THREE.ConeGeometry(0.04, 0.24, 8), [0, 1.02, -0.64], [-1.15, 0, 0]);

    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowCool, color: PATRONUS_SILVER, transparent: true, opacity: 0.14,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    glow.scale.set(1.15, 1.15, 1);
    glow.position.set(0, 1.0, 0.05);
    group.add(glow);

    const burst = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowCool, color: 0xeaf8ff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    burst.position.copy(from);
    burst.scale.setScalar(0.3);
    scene.add(burst);

    const trailPos = new Float32Array(PATRONUS_TRAIL * 3);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    const trail = new THREE.Points(trailGeo, new THREE.PointsMaterial({
      map: glowMap, color: PATRONUS_SILVER, size: 0.22, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
    }));
    scene.add(trail);

    group.position.copy(from);
    group.scale.setScalar(0.01);
    scene.add(group);

    return {
      group, glow, burst, trail, trailPos, materials, legs, knees,
      curve: patronusPath(from), from: from.clone(), born: 0,
      at: new THREE.Vector3(), pos: new THREE.Vector3(0, -99, 0), tan: new THREE.Vector3(0, 0, 1),
    };
  }

  function dropPatronus(p: Patronus) {
    scene.remove(p.group);
    scene.remove(p.burst);
    scene.remove(p.trail);
    // 几何体与材质都是这次施咒现做的，一起释放；glowMap / glowCool 是共享贴图，不在这里销毁
    p.group.traverse((obj) => { if (obj.geometry) obj.geometry.dispose(); });
    p.materials.forEach((m) => m.dispose());
    (p.glow.material as THREE.Material).dispose();
    (p.burst.material as THREE.Material).dispose();
    (p.trail.material as THREE.Material).dispose();
    p.trail.geometry.dispose();
  }

  function castPatronus(source: { id: string; wandTip: THREE.Object3D | null; castUntil: number } | null, force = false) {
    if (!source || !source.wandTip) return;
    const at = clock.getElapsedTime();
    if (!force && at - (lastCast.get(source.id) ?? -99) < 0.8) return;
    lastCast.set(source.id, at);
    // 手动点人 = 明确要看，重新接管镜头；演示途中每 1.15s 一发不抢回用户刚拖走的镜头
    if (!force) followSkip = false;
    source.castUntil = at + 1.15;
    const from = source.wandTip.getWorldPosition(new THREE.Vector3());
    const p = makePatronus(from);
    p.born = at;
    patronuses.push(p);
    while (patronuses.length > 3) dropPatronus(patronuses.shift()!);
  }

  // 「演一遍呼神护卫」：不点人也能看——教授先起手，长桌两侧再各来一头
  let demo: { step: number; next: number } | null = null;
  function playPatronusDemo() {
    followSkip = false;
    demo = { step: 0, next: clock.getElapsedTime() + 0.05 };
  }
  function demoSources() {
    const pool = pupils.filter((p) => p.pose !== "idle");
    const rest = pupils.filter((p) => p.pose === "idle");
    const order = [...pool, ...rest];
    const half = Math.ceil(order.length / 2);
    // 从左桌挑一个、右桌挑一个：两头鹿走不同的弧线，看得清
    const left = order.slice(0, half)[0];
    const right = order.slice(half).find((p) => p.group.position.x > 0) ?? order[half];
    return [professor.group ? professor : null, left, right].filter(Boolean) as { id: string; wandTip: THREE.Object3D | null; castUntil: number }[];
  }

  /** 追随的那一头：队伍里最老、还在飞、且已过起爆瞬间；淡出阶段就交还镜头 */
  function followLead(t: number): Patronus | null {
    if (!followOn || followSkip || motion.reduced || motion.tier === "off") return null;
    for (const p of patronuses) {
      const age = t - p.born;
      if (age > 0.3 && age < PATRONUS_LIFE - 1.2) return p;
    }
    return null;
  }

  function updatePatronuses(t: number) {
    const reduce = motion.reduced || motion.tier === "off";
    for (let i = patronuses.length - 1; i >= 0; i -= 1) {
      const p = patronuses[i];
      const age = Math.max(0, t - p.born);
      if (age > PATRONUS_LIFE) {
        dropPatronus(p);
        patronuses.splice(i, 1);
        continue;
      }
      const rise = 0.55;
      const travel = reduce ? 0 : PATRONUS_LIFE - rise - 1.0;
      const fadeIn = Math.min(1, age / rise);
      const fadeOut = age > PATRONUS_LIFE - 1.0 ? 1 - (age - (PATRONUS_LIFE - 1.0)) / 1.0 : 1;
      const vis = Math.max(0, Math.min(fadeIn, fadeOut));
      const u = travel > 0 ? Math.min(1, Math.max(0, (age - rise) / travel)) : 0;
      const eased = u * u * (3 - 2 * u);

      p.curve.getPointAt(Math.min(0.999, eased), p.at);
      // 起飞瞬间切线几乎是竖直的：朝向延后一点取，鹿首才不会一直朝天
      p.curve.getTangentAt(Math.min(0.999, Math.max(eased, 0.08)), p.tan);
      if (reduce) {
        // 克制模式：只在杖尖上方显形，不绕场
        p.group.position.copy(p.from).add(new THREE.Vector3(0, 0.95, 0.45));
      } else {
        p.group.position.copy(p.at);
      }
      p.group.quaternion.setFromUnitVectors(PATRONUS_FORWARD, p.tan.normalize());
      const gait = t * 9.4;
      if (!reduce) {
        p.group.position.y += Math.sin(gait * 2) * 0.045 * u;
        const swing = 0.62 * Math.min(1, u * 4);
        p.legs.forEach((leg, k) => {
          const phase = gait + (k % 2 ? Math.PI : 0) + (k > 1 ? 0.45 : 0);
          leg.rotation.x = Math.sin(phase) * swing;
          const knee = p.knees[k];
          if (knee) knee.rotation.x = 0.22 + Math.max(0, Math.sin(phase + 1.05)) * 0.85;
        });
      } else {
        p.legs.forEach((leg) => { leg.rotation.x = 0; });
        p.knees.forEach((knee) => { knee.rotation.x = 0.18; });
      }
      p.group.scale.setScalar((0.35 + 0.65 * Math.min(1, age / 0.42)) * PATRONUS_SCALE);
      p.pos.copy(p.group.position);

      // 银雾：从杖尖爆开 → 收束，鹿身与光屑一起淡出
      const bAge = Math.max(0, age);
      p.burst.scale.setScalar(0.25 + 1.3 * Math.min(1, bAge / 0.6));
      (p.burst.material as THREE.SpriteMaterial).opacity = 0.55 * Math.max(0, 1 - bAge / 0.9);
      const shimmer = reduce ? 0 : Math.sin(t * 5.5 + p.born) * 0.04;
      p.materials.forEach((m) => { m.opacity = Math.max(0, PATRONUS_BODY + shimmer) * vis; });
      (p.glow.material as THREE.SpriteMaterial).opacity = (0.14 + shimmer * 0.5) * vis;

      const n = PATRONUS_TRAIL;
      for (let k = 0; k < n; k += 1) {
        const back = Math.max(0, eased - (k / n) * 0.16);
        p.curve.getPointAt(Math.min(0.999, back), p.at);
        const spread = (k / n) * 0.38;
        p.trailPos[k * 3] = p.at.x + Math.sin(t * 2.4 + k * 1.7) * spread;
        p.trailPos[k * 3 + 1] = p.at.y + Math.cos(t * 2.1 + k * 1.3) * spread * 0.7 + (reduce ? 0 : 0.1);
        p.trailPos[k * 3 + 2] = p.at.z + Math.cos(t * 2.7 + k * 2.1) * spread;
      }
      (p.trail.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (p.trail.material as THREE.PointsMaterial).opacity = 0.6 * vis * (0.35 + 0.65 * u);
    }
  }

  /* ── 浮空蜡烛 ───────────────────────────────────────────── */
  const floaters: { group: THREE.Group; flame: THREE.Sprite; base: number; phase: number; speed: number }[] = [];
  const candleRows = [-7.4, -5.2, -3.0, -0.8, 1.4, 3.6, 5.8, 8.0];
  candleRows.forEach((z, row) => {
    [-3.5, -2.3, 2.3, 3.5].forEach((x, i) => {
      const group = new THREE.Group();
      const wax = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.26, 10), waxMat);
      wax.position.y = 0.13;
      wax.castShadow = false;
      group.add(wax);
      const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: flameMap, color: 0xffc884, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      flame.scale.set(0.3, 0.44, 1);
      flame.position.y = 0.38;
      group.add(flame);
      if ((row + i) % 2 === 1) {
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowMap, color: 0xffb877, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
        halo.scale.set(1.5, 1.5, 1);
        halo.position.y = 0.22;
        group.add(halo);
      }
      const y = 4.7 + ((row + i) % 4) * 0.42;
      group.position.set(x + ((row % 2) ? 0.12 : -0.12), y, z + (i % 2 ? 0.25 : -0.25));
      scene.add(group);
      floaters.push({ group, flame, base: y, phase: (row * 4 + i) * 0.7, speed: 0.3 + ((row + i) % 5) * 0.06 });
    });
  });

  /* ── 氛围：光柱 / 浮尘 / 符文圈 / 地面压暗 ──────────────── */
  const shafts: THREE.Mesh[] = [];
  const shaft = new THREE.Mesh(
    new THREE.PlaneGeometry(4.6, 15),
    new THREE.MeshBasicMaterial({ map: shaftMap, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
  );
  shaft.position.set(0.4, 5.2, -6.4);
  shaft.rotation.x = -0.74;
  scene.add(shaft);
  shafts.push(shaft);

  {
    const [c, g] = canvas2d(512, 512);
    const grad = g.createRadialGradient(256, 256, 120, 256, 256, 330);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(0.6, "rgba(0,0,0,.2)");
    grad.addColorStop(1, "rgba(0,0,0,.66)");
    g.fillStyle = grad; g.fillRect(0, 0, 512, 512);
    const ao = new THREE.Mesh(
      new THREE.PlaneGeometry(ROOM.w, ROOM.d),
      new THREE.MeshBasicMaterial({ map: toTexture(c), transparent: true, depthWrite: false, toneMapped: false }),
    );
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = 0.008;
    room.add(ao);
  }

  const dustCount = 420;
  const dustGeo = new THREE.BufferGeometry();
  const dustPos = new Float32Array(dustCount * 3);
  const dustSeed = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i += 1) {
    dustPos[i * 3] = (Math.random() - 0.5) * (ROOM.w - 0.8);
    dustPos[i * 3 + 1] = 0.4 + Math.random() * (ROOM.h - 1.5);
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * (ROOM.d - 0.8);
    dustSeed[i] = Math.random() * Math.PI * 2;
  }
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    map: glowMap, color: 0xffd9a8, size: 0.045, transparent: true, opacity: 0.38,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
  }));
  scene.add(dust);

  const rune = new THREE.Mesh(
    new THREE.PlaneGeometry(6.2, 6.2),
    new THREE.MeshBasicMaterial({ map: runeMap, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
  );
  rune.rotation.x = -Math.PI / 2;
  rune.position.set(0, 0.02, -2.2);
  scene.add(rune);

  /* ── 选中环 ─────────────────────────────────────────────── */
  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.42, 32),
    new THREE.MeshBasicMaterial({ color: 0xffd9a8, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.visible = false;
  scene.add(selectRing);

  /* ── 数据同步 ───────────────────────────────────────────── */
  let lastBoardSig = "";

  function sync() {
    const model = getModel();
    const actors = (model.actors || []).slice();
    const lead = model.lead || actors.find((a) => a.role === "lead") || null;
    const students = actors.filter((a) => a !== lead).slice(0, botSeats.length);

    if (lead) {
      if (!professor.group || professor.id !== lead.id) {
        if (professor.group) scene.remove(professor.group);
        const made = makeProfessor(lead);
        professor.group = made.group;
        professor.robe = made.robe;
        professor.label = made.label;
        professor.wandTip = made.wandTip;
        professor.arm = made.arm;
        professor.id = lead.id;
      }
      if (professor.label) {
        professor.label.material.map.dispose();
        professor.label.material.map = labelTexture(lead.displayName, lead.statusLabel || "授课中", "#9fd8ff");
        professor.label.material.needsUpdate = true;
      }
      if (professor.robe) professor.robe.emissive.copy(colorOf(lead.tone || "lead")).multiplyScalar(0.05);
    } else if (professor.group) {
      scene.remove(professor.group);
      professor.group = null;
      professor.id = "";
    }

    const used = new Set();
    students.forEach((actor, i) => {
      let pupil = pupils.find((p) => p.id === actor.id);
      if (!pupil) {
        pupil = { ...makePupil(actor, botSeats[i]), id: actor.id } as Pupil;
        pupils.push(pupil);
      }
      used.add(pupil.id);
      const seat = botSeats[i] || botSeats[botSeats.length - 1];
      pupil.group.position.set(seat.x, 0, seat.z);
      pupil.group.rotation.y = seat.rot;
      pupil.tone = actor.tone || "neutral";
      pupil.pose = actor.pose || "idle";
      const color = colorOf(pupil.tone);
      pupil.robe.emissive.copy(color).multiplyScalar(0.05);
      (pupil.orb.material as THREE.MeshStandardMaterial).color.copy(color);
      (pupil.orb.material as THREE.MeshStandardMaterial).emissive.copy(color);
      (pupil.orbHalo.material as THREE.SpriteMaterial).color.copy(color);
      (pupil.spell.material as THREE.PointsMaterial).color.copy(color);
      (pupil.label.material as THREE.SpriteMaterial).map.dispose();
      pupil.label.material.map = labelTexture(actor.displayName, actor.statusLabel || "", `#${color.getHexString()}`);
      pupil.label.material.needsUpdate = true;
      pupil.spell.visible = pupil.pose === "working" || pupil.pose === "reviewing" || pupil.pose === "failed";
    });
    pupils.forEach((p) => {
      if (used.has(p.id)) return;
      scene.remove(p.group);
      scene.remove(p.spell);
    });
    for (let i = pupils.length - 1; i >= 0; i -= 1) if (!used.has(pupils[i].id)) pupils.splice(i, 1);

    const boardInfo = model.board || { rows: [] };
    const sig = [boardInfo.title, boardInfo.key, (boardInfo.rows || []).map((r) => `${r.key}:${r.state}:${r.title}`).join("|")].join("~");
    if (sig !== lastBoardSig) {
      lastBoardSig = sig;
      const map = boardTexture(`${boardInfo.key || ""} ${boardInfo.title || ""}`.trim(), boardInfo.rows || []);
      board.material.map?.dispose();
      board.material.map = map;
      board.material.emissiveMap = map;
      board.material.needsUpdate = true;
    }
    selectedId = getSelected();
    renderer.shadowMap.needsUpdate = true;
  }

  /* ── 交互 ───────────────────────────────────────────────── */
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let dragging = false;
  let dragMoved = false;
  const lastPointer = { x: 0, y: 0 };
  let orbit = { yaw: 0, pitch: 0 };

  canvas.addEventListener("pointerdown", (e) => {
    dragging = true; dragMoved = false;
    lastPointer.x = e.clientX; lastPointer.y = e.clientY;
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (dragging) {
      const dx = (e.clientX - lastPointer.x) / 280;
      const dy = (e.clientY - lastPointer.y) / 380;
      if (Math.abs(dx) + Math.abs(dy) > 0.0012) dragMoved = true;
      if (dragMoved && patronuses.length) followSkip = true;
      orbit.yaw = Math.max(-0.85, Math.min(0.85, orbit.yaw + dx));
      orbit.pitch = Math.max(-0.3, Math.min(0.5, orbit.pitch + dy));
      lastPointer.x = e.clientX; lastPointer.y = e.clientY;
      return;
    }
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  });
  canvas.addEventListener("pointerup", (e) => {
    dragging = false;
    if (dragMoved) return;
    raycaster.setFromCamera(pointer, camera);
    const targets = [];
    pupils.forEach((p) => { targets.push(p.label); targets.push(p.group.children[0]); });
    if (professor.group) { targets.push(professor.label); targets.push(professor.group.children[0]); }
    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return;
    const hit = hits[0].object;
    if (hit === professor.label || hit === professor.group?.children[0]) {
      castPatronus(professor);
      onSelect(getModel().lead?.id ?? "");
    }
    const pupil = pupils.find((p) => p.label === hit || p.group.children[0] === hit);
    if (pupil) {
      castPatronus(pupil);
      onSelect(pupil.id);
    }
  });
  canvas.addEventListener("pointerleave", () => { dragging = false; });
  canvas.addEventListener("dblclick", () => setView("overview"));

  function setView(next: HogwartsView) {
    followSkip = true;
    view = VIEWS[next] ? next : "overview";
    const v = VIEWS[view];
    camGoal.pos.set(...v.pos);
    camGoal.at.set(...v.at);
    orbit = { yaw: 0, pitch: 0 };
  }

  /* ── 尺寸 / 主题 ────────────────────────────────────────── */
  function resize() {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  function applyTheme(next: Theme) {
    theme = next;
    const light = theme === "light";
    hemi.intensity = light ? 0.54 : 0.4;
    key.intensity = light ? 1.85 : 1.55;
    renderer.toneMappingExposure = light ? 1.16 : 1.06;
  }

  /* ── 帧循环 ─────────────────────────────────────────────── */
  const bezier = new THREE.CubicBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
  const camScratch = { pos: new THREE.Vector3(), look: new THREE.Vector3(), back: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  let raf = 0;
  let disposed = false;
  const clock = new THREE.Clock();
  // 仅开发预览用的性能计数（生产构建里 __DEV__ 为 false，不会暴露）
  const perf = { fps: 0, calls: 0, triangles: 0, frames: 0, t0: performance.now() };
  const PERF = typeof location !== "undefined" && new URLSearchParams(location.search).has("perf");
  if (PERF) (window as any).__hogPerf = perf;

  let frameIndex = 0;
  let lastPaint = 0;
  let dtAvg = 0;
  let degraded = false;
  let onScreen = true;
  const io = new IntersectionObserver((entries) => { onScreen = entries[0]?.isIntersecting ?? true; }, { threshold: 0.01 });
  io.observe(host);

  function frame(now = performance.now()) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    // 不可见（切到别的页 / 舞台滚出视口）就不画：省电也省风扇
    if (!onScreen || doc.hidden) return;
    // 动作都是慢速呼吸 / 烛光抖动：完整 60fps、克制 30fps、关闭 4fps（近似静态）
    const interval = motion.tier === "full" ? 1000 / 60 : motion.tier === "off" ? 250 : 1000 / 30;
    if (now - lastPaint < interval - 1) return;
    // 自适应降级：连续掉帧（<22fps）时降像素比 + 关浮尘，只降一次
    if (frameIndex > 12) {
      const dt = now - lastPaint;
      dtAvg = dtAvg ? dtAvg * 0.9 + dt * 0.1 : dt;
      if (!degraded && dtAvg > 45) {
        degraded = true;
        renderer.setPixelRatio(1);
        dust.visible = false;
      }
    }
    lastPaint = now;
    frameIndex += 1;
    const t = clock.getElapsedTime();
    const reduce = motion.reduced || motion.tier === "off";

    const lead = followLead(t);
    if (lead) {
      // 跟随 = 沿当前机位的视线方向平移取景：鹿始终在画面里，同时还能看见整间礼堂。
      // （追尾机位在鹿朝镜头方向飞时会贴到墙上，只剩半面空墙，所以不用它。）
      const back = camScratch.back.copy(camGoal.pos).sub(camGoal.at);
      const dist = THREE.MathUtils.clamp(back.length() * 0.6, 5.2, 7.2);
      back.normalize();
      const chase = camScratch.pos.copy(lead.pos).addScaledVector(back, dist);
      chase.y += 1.15;
      chase.x = THREE.MathUtils.clamp(chase.x, -5.6, 5.6);
      chase.z = THREE.MathUtils.clamp(chase.z, -11.2, 11.2);
      chase.y = THREE.MathUtils.clamp(chase.y, 1.6, 8.4);
      const look = camScratch.look.copy(lead.pos).addScaledVector(lead.tan, 0.5);
      look.y += 0.25;
      camera.position.lerp(chase, 0.09);
      camTarget.lerp(look, 0.14);
    } else {
      const goalPos = camScratch.pos.copy(camGoal.pos);
      goalPos.applyAxisAngle(camScratch.up, orbit.yaw);
      goalPos.y += orbit.pitch * 4.6;
      camera.position.lerp(goalPos, 0.075);
      camTarget.lerp(camGoal.at, 0.1);
    }
    camera.lookAt(camTarget);

    const flick = reduce ? 1 : 0.84 + Math.sin(t * 2.6) * 0.1 + Math.sin(t * 7.1) * 0.05;
    torchLights.forEach((light, i) => {
      const pos = torchPositions[i % torchPositions.length];
      if (!pos) return;
      light.position.set(pos[0], pos[1] + 0.3, pos[2]);
      light.intensity = 6.4 * flick;
    });
    candleLights.forEach((light, i) => {
      const f = floaters[(i * 9) % floaters.length];
      if (f) light.position.copy(f.group.position).add(new THREE.Vector3(0, 0.3, 0));
      light.intensity = 2.2 * flick;
    });
    daisSpot.intensity = (reduce ? 9.4 : 9.4 * (0.94 + Math.sin(t * 1.5) * 0.05));

    floaters.forEach((f) => {
      if (!reduce) f.group.position.y = f.base + Math.sin(t * f.speed + f.phase) * 0.1;
      const s = reduce ? 1 : 0.9 + Math.sin(t * 8 + f.phase) * 0.12;
      f.flame.scale.set(0.3 * s, 0.44 * s, 1);
    });
    deskFlames.forEach((flame, i) => {
      const s = reduce ? 1 : 0.9 + Math.sin(t * 8 + i * 1.3) * 0.14;
      flame.scale.set(0.28 * s, 0.4 * s, 1);
    });
    torches.forEach((flame, i) => {
      const s = reduce ? 1 : 0.9 + Math.sin(t * 5.6 + i * 1.7) * 0.13;
      flame.scale.set(0.72 * s, 1.0 * s, 1);
    });

    if (!reduce) rune.rotation.z = t * 0.1;
    rune.material.opacity = reduce ? 0.5 : 0.46 + Math.sin(t * 1.7) * 0.1;

    if (!reduce && (frameIndex % 2 === 0)) {
      const pos = dust.geometry.getAttribute("position") as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      for (let i = 0; i < dustCount; i += 1) {
        arr[i * 3] += Math.sin(t * 0.3 + dustSeed[i]) * 0.0008;
        arr[i * 3 + 1] += 0.0009 + Math.cos(t * 0.24 + dustSeed[i]) * 0.0005;
        arr[i * 3 + 2] += Math.cos(t * 0.27 + dustSeed[i] * 1.3) * 0.0008;
        if (arr[i * 3 + 1] > ROOM.h - 0.6) arr[i * 3 + 1] = 0.4;
      }
      pos.needsUpdate = true;
    }
    shafts.forEach((s, i) => {
      s.material.opacity = reduce ? 0.11 : 0.1 + Math.sin(t * 1.1 + i) * 0.03;
    });

    pupils.forEach((p, i) => {
      const active = p.pose === "working" || p.pose === "reviewing" || p.pose === "failed";
      // 施咒后一秒多的挥杖动作：idle 手臂也会抬起来，收回时缓入缓出
      const flourish = Math.max(0, Math.min(1, (p.castUntil - t) / 0.45));
      const rest = active ? -0.95 + (reduce ? 0 : Math.sin(t * 2.1 + i) * 0.06) : -0.5;
      const raised = -1.52 + Math.sin(t * 9 + i) * 0.14;
      p.arm.rotation.z = rest + (raised - rest) * flourish;
      if (!reduce) {
        p.group.position.y = Math.sin(t * 1.8 + i) * 0.006;
        p.head.rotation.y = Math.sin(t * 0.5 + i) * 0.22;
      }
      const target = new THREE.Vector3(0.05, 1.58, 0.62).applyEuler(new THREE.Euler(0, p.group.rotation.y, 0)).add(p.group.position);
      p.orb.position.copy(target);
      p.orbHalo.position.copy(target);
      const pulse = reduce ? 1 : 0.86 + Math.sin(t * (active ? 4.2 : 2.2) + i) * 0.16;
      (p.orb.material as THREE.MeshStandardMaterial).emissiveIntensity = (active ? 3.2 : 1.4) * pulse;
      (p.orbHalo.material as THREE.SpriteMaterial).opacity = (active ? 0.6 : 0.28) * pulse;
      p.orbHalo.scale.setScalar(active ? 1.05 : 0.78);

      if (!active) { p.spell.visible = false; return; }
      p.spell.visible = true;
      const from = p.wandTip.getWorldPosition(new THREE.Vector3());
      const mid = from.clone().lerp(target, 0.5).add(new THREE.Vector3(0.18, 0.32, 0));
      bezier.v0.copy(from);
      bezier.v1.copy(mid);
      bezier.v2.copy(mid).add(new THREE.Vector3(0.06, 0.14, 0));
      bezier.v3.copy(target);
      const n = p.spellPos.length / 3;
      for (let k = 0; k < n; k += 1) {
        let u = (t * 1.15 + k / n) % 1;
        if (p.tone === "fail") u = 1 - u;
        const point = bezier.getPoint(u);
        const jitter = reduce ? 0 : (1 - Math.abs(u - 0.5) * 1.4) * 0.05;
        p.spellPos[k * 3] = point.x + Math.sin(t * 11 + k * 2.3) * jitter;
        p.spellPos[k * 3 + 1] = point.y + Math.cos(t * 9 + k * 1.7) * jitter;
        p.spellPos[k * 3 + 2] = point.z + Math.sin(t * 13 + k * 3.1) * jitter;
      }
      (p.spell.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (p.spell.material as THREE.PointsMaterial).opacity = 0.65 + Math.sin(t * 3 + i) * 0.2;
    });

    if (professor.group && professor.arm) {
      const flourish = Math.max(0, Math.min(1, (professor.castUntil - t) / 0.45));
      const raised = 1.28 + Math.sin(t * 7.5) * 0.12;
      professor.arm.rotation.z = 2.1 + (raised - 2.1) * flourish;
    }

    if (demo) {
      if (t >= demo.next) {
        const sources = demoSources();
        const src = sources[demo.step];
        if (src) { castPatronus(src, true); demo.step += 1; demo.next = t + 1.15; }
        if (!src || demo.step >= sources.length) demo = null;
      }
    }

    if (patronuses.length) updatePatronuses(t);

    if (selectedId) {
      const pupil = pupils.find((p) => p.id === selectedId);
      if (pupil) {
        selectRing.visible = true;
        selectRing.position.set(pupil.group.position.x, 0.03, pupil.group.position.z);
        selectRing.material.opacity = reduce ? 0.8 : 0.55 + Math.sin(t * 4) * 0.25;
      } else if (professor.group && selectedId === getModel().lead?.id) {
        selectRing.visible = true;
        selectRing.position.set(professor.group.position.x, 0.44, professor.group.position.z);
        selectRing.material.opacity = 0.85;
      } else {
        selectRing.visible = false;
      }
    } else {
      selectRing.visible = false;
    }

    renderer.render(scene, camera);

    {
      perf.frames += 1;
      const now = performance.now();
      if (now - perf.t0 >= 1000) {
        perf.fps = Math.round((perf.frames * 1000) / (now - perf.t0));
        perf.calls = renderer.info.render.calls;
        perf.triangles = renderer.info.render.triangles;
        perf.frames = 0;
        perf.t0 = now;
      }
    }
  }

  applyTheme(theme);
  sync();
  setView("overview");
  frame();

  return {
    setView: (v) => { setView(v); onViewChange?.(v); },
    update: () => sync(),
    setSelected: (id) => { selectedId = id; sync(); },
    setTheme: (next) => { applyTheme(next); },
    setMotion: (tier, reduced, walk) => { motion = { tier, reduced, walk }; },
    patronus: () => playPatronusDemo(),
    setFollowCamera: (on) => { followOn = on; },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        const material = obj.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else if (material) material.dispose();
      });
      renderer.dispose();
      host.innerHTML = "";
    },
  };
}
