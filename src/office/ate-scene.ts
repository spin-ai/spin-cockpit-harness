// @ts-nocheck
/**
 * ATE 测试机调试台 · three.js 舞台。
 *
 * 造型参照真实器件测试机（handler + 测试头 + 操纵器底座）的**结构**，不是照片级复刻：
 *   底座 → 测试头（DUT 在上）→ handler 塔（滑轨 + 分选口）→ 操纵器臂。
 * 数据仍然来自 OfficeModel：在测的执行体 = 机械臂动作，探针点数 = 工具调用，分选口 = PASS/FAIL/复判。
 */
import * as THREE from "three";
import type { OfficeModel } from "./model";

type MotionTier = "calm" | "full" | "off";
type Theme = "light" | "dark";

export type AteView = "overview" | "probe" | "handler" | "top";

interface MountOptions {
  host: HTMLElement;
  getModel: () => OfficeModel;
  getSelected: () => string | null;
  getMotion: () => { tier: MotionTier; reduced: boolean; walk: number };
  getTheme: () => Theme;
  onSelect: (id: string) => void;
  onViewChange?: (view: AteView) => void;
}

export interface Ate3DApi {
  setView: (view: AteView) => void;
  update: () => void;
  setSelected: (id: string | null) => void;
  setTheme: (theme: Theme) => void;
  setMotion: (tier: MotionTier, reduced: boolean, walk: number) => void;
  dispose: () => void;
}

const VIEWS: Record<AteView, { pos: [number, number, number]; at: [number, number, number] }> = {
  overview: { pos: [2.55, 1.75, 3.05], at: [0.5, 1.2, 0] },
  probe: { pos: [0.05, 1.55, 1.75], at: [0.05, 1.15, 0] },
  handler: { pos: [1.95, 1.7, 1.6], at: [1.12, 1.5, 0] },
  top: { pos: [0.55, 3.4, 1.15], at: [0.5, 0.8, 0] },
};

export function mountAte3D(options: MountOptions): Ate3DApi {
  const { host, getModel, getSelected, getMotion, getTheme, onSelect, onViewChange } = options;
  const doc = host.ownerDocument;
  host.innerHTML = "";
  const canvas = doc.createElement("canvas");
  canvas.className = "ate3d-canvas";
  host.appendChild(canvas);
  const labelLayer = doc.createElement("div");
  labelLayer.className = "ate3d-labels";
  host.appendChild(labelLayer);

  let theme: Theme = getTheme();
  let motion = getMotion();
  let view: AteView = "overview";

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 200);
  camera.position.set(...VIEWS.overview.pos);
  const camTarget = new THREE.Vector3(...VIEWS.overview.at);
  const camGoal = { pos: new THREE.Vector3(...VIEWS.overview.pos), at: camTarget.clone() };

  const bg = new THREE.Color(0xf2f3f5);
  const groundColor = new THREE.Color(0xc9ced8);
  scene.background = bg;
  scene.fog = new THREE.Fog(bg.clone(), 14, 34);

  /* ── 灯光：一主一补 + 环境，机台要有体积感 ─────────────────── */
  const hemi = new THREE.HemisphereLight(0xffffff, 0xa8aeb9, 0.5);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.55);
  key.position.set(4.4, 6.2, 3.6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 22;
  key.shadow.camera.left = -6;
  key.shadow.camera.right = 6;
  key.shadow.camera.top = 6;
  key.shadow.camera.bottom = -6;
  key.shadow.bias = -0.0008;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xbfd4ff, 0.5);
  rim.position.set(-3.6, 3.2, -4.2);
  scene.add(rim);

  /* ── 材质工具 ───────────────────────────────────────────── */
  const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.15, ...opts });

  function textTexture(text, { w = 512, h = 128, size = 64, color = "#1b1d22", weight = 600, bg = null, mono = false } = {}) {
    const c = doc.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h); }
    g.fillStyle = color;
    g.font = `${weight} ${size}px ${mono ? "ui-monospace, SFMono-Regular, Menlo, monospace" : "-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const line = String(text || "").slice(0, 28);
    g.fillText(line, w / 2, h / 2 + 2);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }

  /** 竖排文字（塔上的品牌条） */
  function vTextTexture(text, { color = "#e7e9ee", bg = "#c8322f", size = 44 } = {}) {
    const c = doc.createElement("canvas");
    c.width = 96; c.height = 512;
    const g = c.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = color;
    g.font = `700 ${size}px -apple-system, 'PingFang SC', sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const chars = [...String(text || "ATE")];
    const step = Math.min(64, (c.height - 40) / Math.max(1, chars.length));
    chars.forEach((ch, i) => g.fillText(ch, c.width / 2, 32 + i * step));
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function plate(w, h, texture) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true }),
    );
    return m;
  }

  /* ── 厂房地面 ───────────────────────────────────────────── */
  const ground = new THREE.Mesh(new THREE.CircleGeometry(9, 64), mat(groundColor, { roughness: 0.95, metalness: 0 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(18, 36, 0xc9ccd4, 0xd9dce3);
  grid.position.y = 0.002;
  grid.material.transparent = true;
  grid.material.opacity = 0.5;
  scene.add(grid);

  /* ── 底座 + 支腿 + 脚轮（操纵器） ────────────────────────── */
  const rig = new THREE.Group();
  scene.add(rig);

  const baseMat = mat(0x8f96a3, { roughness: 0.5, metalness: 0.35 });
  const darkMat = mat(0x3a3d44, { roughness: 0.55, metalness: 0.35 });
  const steelMat = mat(0xb9bcc4, { roughness: 0.35, metalness: 0.7 });

  const base = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.14, 1.7), baseMat);
  base.position.set(0.2, 0.5, 0);
  base.castShadow = base.receiveShadow = true;
  rig.add(base);

  // 支腿（斜撑）+ 轮子
  const legPositions = [[-0.85, -0.62], [-0.85, 0.62], [1.2, -0.62], [1.2, 0.62]];
  legPositions.forEach(([x, z]) => {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.42, 12), steelMat);
    leg.position.set(0.2 + x, 0.24, z);
    leg.castShadow = true;
    rig.add(leg);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.06, 0.1), darkMat);
    foot.position.set(0.2 + x, 0.05, z);
    foot.castShadow = true;
    rig.add(foot);
    const caster = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), darkMat);
    caster.position.set(0.2 + x, 0.03, z + 0.06);
    rig.add(caster);
  });

  /* ── 测试头（DUT 座）────────────────────────────────────── */
  const head = new THREE.Group();
  head.position.set(-0.28, 0, 0.06);
  rig.add(head);

  const headBody = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.62, 1.12), mat(0xe4e7ec, { roughness: 0.44 }));
  headBody.position.set(0, 0.9, 0);
  headBody.castShadow = headBody.receiveShadow = true;
  head.add(headBody);

  const headPanel = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.54, 1.04), mat(0x2f6d8c, { roughness: 0.42, metalness: 0.2 }));
  headPanel.position.set(-0.68, 0.9, 0);
  headPanel.castShadow = true;
  head.add(headPanel);

  const headTop = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.06, 1.1), mat(0xeef0f4, { roughness: 0.4 }));
  headTop.position.set(0, 1.23, 0);
  headTop.castShadow = true;
  head.add(headTop);

  // 侧面把手
  [-1, 1].forEach((s) => {
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.018, 8, 20, Math.PI), darkMat);
    handle.position.set(0.66, 0.9, s * 0.42);
    handle.rotation.y = Math.PI / 2;
    handle.rotation.z = Math.PI / 2;
    head.add(handle);
  });

  /* DUT：芯片 + 文本（当前任务） */
  const dutGroup = new THREE.Group();
  dutGroup.position.set(0, 1.27, 0);
  head.add(dutGroup);

  const chip = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.03, 0.44), mat(0x23262c, { roughness: 0.35, metalness: 0.6 }));
  chip.position.y = 0.015;
  chip.castShadow = true;
  dutGroup.add(chip);
  const chipGlow = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.16 }));
  chipGlow.rotation.x = -Math.PI / 2;
  chipGlow.position.y = 0.032;
  dutGroup.add(chipGlow);

  // 器件名贴在测试头正面：顶面是透视角，字会被压扁读不出来
  const dutTitleTex = textTexture("", { w: 1024, h: 128, size: 52, color: "#1b1d22" });
  const dutTitle = plate(1.1, 0.138, dutTitleTex);
  dutTitle.position.set(0.16, 0.86, 0.565);
  head.add(dutTitle);

  const dutKeyTex = textTexture("", { w: 512, h: 128, size: 56, color: "#5b6472", mono: true });
  const dutKey = plate(0.4, 0.1, dutKeyTex);
  dutKey.position.set(-0.46, 0.86, 0.565);
  head.add(dutKey);

  /* 探针排：亮几个 = 这一轮的工具调用 */
  const pins = [];
  const pinGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.05, 8);
  for (let i = 0; i < 12; i += 1) {
    const pin = new THREE.Mesh(pinGeo, mat(0x8b8f98, { metalness: 0.6, roughness: 0.35, emissive: 0x000000 }));
    pin.position.set(0.28 + (i % 6) * 0.055, 1.26, -0.28 + Math.floor(i / 6) * 0.055);
    head.add(pin);
    pins.push(pin);
  }

  /* ── handler 塔 ───────────────────────────────────────── */
  const tower = new THREE.Group();
  tower.position.set(1.12, 0, 0);
  rig.add(tower);

  const towerBody = new THREE.Mesh(new THREE.BoxGeometry(0.5, 2.0, 0.56), mat(0xe4e6ea, { roughness: 0.5 }));
  towerBody.position.set(0, 1.5, 0);
  towerBody.castShadow = towerBody.receiveShadow = true;
  tower.add(towerBody);

  // 正面黑栅（散热片）
  const slats = new THREE.Group();
  for (let i = 0; i < 16; i += 1) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.026, 0.012), mat(0x14161a, { roughness: 0.85, metalness: 0.15 }));
    slat.position.set(-0.02, 0.78 + i * 0.075, 0.285);
    slats.add(slat);
  }
  tower.add(slats);

  // 品牌竖条
  const brand = plate(0.16, 0.86, vTextTexture("ATE"));
  brand.position.set(0.185, 1.78, 0.291);
  tower.add(brand);

  const towerTop = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.1, 0.6), mat(0xf1f2f4, { roughness: 0.4 }));
  towerTop.position.set(0, 2.53, 0);
  towerTop.castShadow = true;
  tower.add(towerTop);

  // 顶部状态灯（运行 / 待处理 / 失败）
  const lamps = [];
  [[0x4ade80, 0.42], [0xf0a93b, 0.06], [0xef5a5a, -0.3]].forEach(([color, x]) => {
    const lamp = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 16, 12),
      new THREE.MeshStandardMaterial({ color, emissive: new THREE.Color(color), emissiveIntensity: 0.15, roughness: 0.4 }),
    );
    lamp.position.set(x, 2.6, 0);
    tower.add(lamp);
    lamps.push(lamp);
  });

  /* 操纵器臂：从塔伸到测试头，跑起来时来回 */
  const armPivot = new THREE.Group();
  armPivot.position.set(0, 1.9, 0);
  tower.add(armPivot);
  const armBar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.1, 0.12), mat(0xdddfe4, { roughness: 0.5 }));
  armBar.position.set(-0.52, 0, 0);
  armBar.castShadow = true;
  armPivot.add(armBar);
  const armHead = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.16, 16), steelMat);
  armHead.position.set(-1.0, 0, 0);
  armHead.castShadow = true;
  armPivot.add(armHead);

  /* ── 分选口（PASS / FAIL / 复判）────────────────────────── */
  const binDefs = [
    { key: "pass", color: 0x3f9a63, x: -0.5 },
    { key: "fail", color: 0xc0392b, x: 0.1 },
    { key: "review", color: 0xb8862b, x: 0.7 },
  ];
  const bins = {};
  binDefs.forEach((def) => {
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.13, 0.34), mat(0x6f7683, { roughness: 0.55, metalness: 0.3 }));
    tray.position.set(def.x, 0.6, 0.86);
    tray.castShadow = tray.receiveShadow = true;
    rig.add(tray);
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.03, 0.24), new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.5, emissive: new THREE.Color(def.color), emissiveIntensity: 0.35 }));
    mouth.position.set(def.x, 0.665, 0.86);
    rig.add(mouth);
    const tex = textTexture("0", { w: 256, h: 96, size: 60, color: "#ffffff", mono: true });
    const count = plate(0.22, 0.083, tex);
    count.position.set(def.x, 0.75, 0.86);
    count.rotation.x = -Math.PI / 2;
    rig.add(count);
    bins[def.key] = { count, tex, def };
  });

  /* ── 执行体标记（塔上的名牌，可点）──────────────────────── */
  const markerGroup = new THREE.Group();
  scene.add(markerGroup);
  const markers = new Map();

  function ensureMarker(actor, index) {
    let entry = markers.get(actor.id);
    if (!entry) {
      const tex = textTexture(actor.displayName, { w: 512, h: 96, size: 44, color: "#ffffff", bg: "rgba(24,26,31,0.86)" });
      const spriteMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.set(0.28, 0.054, 1);
      // 命中盒：比 sprite 稍大，方便点中
      const hit = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.085, 0.04), new THREE.MeshBasicMaterial({ visible: false }));
      hit.userData.actorId = actor.id;
      markerGroup.add(hit);
      markerGroup.add(sprite);
      entry = { sprite, hit, tex };
      markers.set(actor.id, entry);
    }
    return entry;
  }

  function poseColor(pose) {
    if (pose === "working") return "rgba(28,92,58,0.92)";
    if (pose === "waiting" || pose === "reviewing") return "rgba(120,82,16,0.92)";
    if (pose === "failed") return "rgba(122,36,30,0.92)";
    if (pose === "lead") return "rgba(28,30,36,0.92)";
    return "rgba(70,74,84,0.82)";
  }

  let selectedId = getSelected();

  function applyTheme(next) {
    theme = next;
    const dark = theme === "dark";
    const bgc = dark ? 0x14161a : 0xf2f3f5;
    scene.background = new THREE.Color(bgc);
    scene.fog = new THREE.Fog(new THREE.Color(dark ? 0x14161a : 0xd9dce3), 14, 40);
    hemi.intensity = dark ? 0.55 : 1.05;
    key.intensity = dark ? 1.5 : 2.1;
    rim.intensity = dark ? 0.5 : 0.75;
    ground.material.color = new THREE.Color(dark ? 0x1b1e24 : 0xc9ced8);
    grid.material.opacity = dark ? 0.28 : 0.5;
    baseMat.color = new THREE.Color(dark ? 0x2f333b : 0x8f96a3);
    towerBody.material.color = new THREE.Color(dark ? 0x343841 : 0xdfe2e8);
    headBody.material.color = new THREE.Color(dark ? 0x3c4149 : 0xe4e7ec);
    headTop.material.color = new THREE.Color(dark ? 0x444a54 : 0xeef0f4);
    renderer.toneMappingExposure = dark ? 1.15 : 1.0;
  }

  /* ── 数据 → 舞台 ─────────────────────────────────────── */
  let lastModel = null;
  let lastMove = 0;
  let moving = false;

  function sync() {
    const model = getModel();
    lastModel = model;
    const cat = model.stats || {};
    const working = (model.actors || []).filter((a) => a.pose === "working");
    const waiting = (model.actors || []).filter((a) => a.pose === "waiting" || a.pose === "reviewing");
    const idle = [...(model.standby || []), ...(model.actors || []).filter((a) => a.pose === "idle")];
    const all = [...working, ...waiting, ...idle].slice(0, 6);

    // 名牌：沿塔右侧排开
    const seen = new Set();
    all.forEach((actor, i) => {
      seen.add(actor.id);
      const entry = ensureMarker(actor, i);
      const y = 1.95 - i * 0.12;
      const x = 1.82;
      entry.sprite.position.set(x, y, 0.55);
      entry.hit.position.set(x, y, 0.55);
      entry.sprite.material.map.dispose();
      entry.sprite.material.map = textTexture(actor.displayName, { w: 512, h: 96, size: 44, color: "#ffffff", bg: poseColor(actor.pose) });
      entry.sprite.material.needsUpdate = true;
      entry.sprite.material.opacity = selectedId && selectedId !== actor.id ? 0.72 : 1;
      entry.hit.userData.actorId = actor.id;
    });
    for (const [id, entry] of markers) {
      if (seen.has(id)) continue;
      markerGroup.remove(entry.sprite);
      markerGroup.remove(entry.hit);
      entry.sprite.material.map.dispose();
      markers.delete(id);
    }

    // DUT 文本
    const board = model.board || {};
    const title = board.title || "没有在测的器件";
    if (dutTitle.material.map.__text !== title) {
      dutTitle.material.map.dispose();
      dutTitle.material.map = textTexture(title, { w: 1024, h: 96, size: 44, color: theme === "dark" ? "#e8eaee" : "#1b1d22" });
      dutTitle.material.map.__text = title;
      dutTitle.material.needsUpdate = true;
    }
    const keyText = board.key || "—";
    if (dutKey.material.map.__text !== keyText) {
      dutKey.material.map.dispose();
      dutKey.material.map = textTexture(keyText, { w: 512, h: 96, size: 54, color: "#8b909a", mono: true });
      dutKey.material.map.__text = keyText;
      dutKey.material.needsUpdate = true;
    }

    // 探针：亮几个 = 这一轮工具调用
    const tools = working.reduce((n, a) => n + (a.progress?.tools || 0), 0);
    pins.forEach((pin, i) => {
      const on = i < Math.min(12, tools);
      pin.material.emissive.setHex(on ? 0x2f8f5b : 0x000000);
      pin.material.emissiveIntensity = on ? 1.1 : 0;
      pin.material.color.setHex(on ? 0x7ee2a8 : 0x8b8f98);
    });

    // 分选口计数（PASS / FAIL / 复判）
    const done = (board.rows || []).filter((r) => r.state === "done").length;
    const fail = Number(cat.failed) || 0;
    const review = Number(cat.review) || 0;
    [["pass", done], ["fail", fail], ["review", review]].forEach(([k, n]) => {
      const bin = bins[k];
      if (bin.__n === n) return;
      bin.__n = n;
      bin.count.material.map.dispose();
      bin.count.material.map = textTexture(String(n), { w: 256, h: 96, size: 62, color: "#ffffff", mono: true });
      bin.count.material.needsUpdate = true;
    });

    // 灯：跑 / 等 / 失败
    const setLamp = (i, active) => {
      const lamp = lamps[i];
      lamp.material.emissiveIntensity = active ? 1.6 : 0.12;
    };
    setLamp(0, working.length > 0);
    setLamp(1, waiting.length + (Number(cat.approval) || 0) > 0);
    setLamp(2, fail > 0);

    // 机械臂：有在测就摆过去
    moving = working.length > 0;
    armPivot.rotation.z = moving ? -0.08 : 0;
  }

  /* ── 交互：拖动旋转 + 点名牌选中 ───────────────────────── */
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let dragging = false;
  let dragMoved = false;
  let lastPointer = { x: 0, y: 0 };
  let orbit = { yaw: 0, pitch: 0, dist: 1 };

  canvas.addEventListener("pointerdown", (e) => {
    dragging = true; dragMoved = false;
    lastPointer = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (dragging) {
      const dx = (e.clientX - lastPointer.x) / 240;
      const dy = (e.clientY - lastPointer.y) / 320;
      if (Math.abs(dx) + Math.abs(dy) > 0.001) dragMoved = true;
      orbit.yaw = Math.max(-0.85, Math.min(0.85, orbit.yaw + dx));
      orbit.pitch = Math.max(-0.32, Math.min(0.5, orbit.pitch + dy));
      lastPointer = { x: e.clientX, y: e.clientY };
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
    const hits = raycaster.intersectObjects([...markers.values()].map((m) => m.hit), false);
    if (hits.length) onSelect(hits[0].object.userData.actorId);
    canvas.releasePointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointerleave", () => { dragging = false; });

  function setView(next) {
    view = next;
    const v = VIEWS[next] || VIEWS.overview;
    camGoal.pos.set(...v.pos);
    camGoal.at.set(...v.at);
    orbit = { yaw: 0, pitch: 0, dist: 1 };
  }

  /* ── 尺寸 ─────────────────────────────────────────────── */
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

  /* ── 帧循环 ───────────────────────────────────────────── */
  let raf = 0;
  let disposed = false;
  const clock = new THREE.Clock();

  function frame() {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const t = clock.getElapsedTime();
    const reduce = motion.reduced || motion.tier === "off";

    // 相机阻尼 + 轨道微调
    const goalPos = camGoal.pos.clone();
    const yaw = orbit.yaw;
    const pitch = orbit.pitch;
    goalPos.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    goalPos.y += pitch * 2.2;
    camera.position.lerp(goalPos, 0.09);
    camTarget.lerp(camGoal.at, 0.12);
    camera.lookAt(camTarget);

    // 机械臂来回（在测时）
    if (moving && !reduce) armPivot.rotation.y = Math.sin(t * 0.9) * 0.16;
    else armPivot.rotation.y += (0 - armPivot.rotation.y) * 0.08;

    // 塔灯呼吸（只在跑的时候）
    if (!reduce) {
      const pulse = 0.7 + Math.sin(t * 3.2) * 0.3;
      if (lamps[0].material.emissiveIntensity > 0.4) lamps[0].material.emissiveIntensity = 1.1 + pulse * 0.5;
      chipGlow.material.opacity = moving ? 0.1 + pulse * 0.12 : 0.08;
    }

    renderer.render(scene, camera);
  }

  applyTheme(theme);
  sync();
  setView("overview");
  frame();

  return {
    setView: (v) => setView((VIEWS[v] ? v : "overview") as AteView),
    update: () => sync(),
    setSelected: (id) => { selectedId = id; sync(); },
    setTheme: (next) => { applyTheme(next); sync(); },
    setMotion: (tier, reduced, walk) => { motion = { tier, reduced, walk }; },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      markers.forEach((m) => { m.sprite.material.map.dispose(); m.sprite.material.dispose(); });
      markers.clear();
      renderer.dispose();
      host.innerHTML = "";
    },
  };
}
