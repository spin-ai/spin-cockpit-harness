import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, Segmented, ChevronLeftIcon, ChevronRightIcon, FolderOpenIcon, MinusIcon, PanelCollapseIcon, PanelExpandIcon, PlusIcon, SearchIcon, XIcon } from "./ui";
import "./style.css";
import { ReviewPanel } from "./ReviewPanel";

type ElementContext = {
  kind: "plugin-element"; pluginId: string; viewId: string; label: string; text: string;
  payload: Record<string, unknown>; url: string; selector: string; tag: string; outerHTML: string;
  component: string; source: { file?: string } | null; box?: unknown;
};

const PLUGIN_ID = "com.artcraft.boardviewcraft";
const VIEW_ID = "boardviewcraft";
const MAX_BYTES = 256 * 1024 * 1024;

type BoardPart = { ref: string; x: number; y: number; t: string; side: number; pads: number[][] };
type BoardDoc = {
  format: "brd"; kind: "board";
  file: { name: string; bytes: number; parsedAt: number; path?: string };
  stats: { parts: number; traces: number; vias: number; pours: number; nets: number; layers: number };
  board: {
    name: string; extent: [number, number, number, number]; fmt: { magic: number; version: string };
    netNames: string[]; layers: number[];
    copper: number[]; vias: number[]; outline: number[];
    pours: { n: number; l: number; p: number[] }[];
    parts: BoardPart[];
    types?: Record<string, { label: string; color: string; hs: number }>;
  };
};
type SchPin = [number, number, string, string, string];
type SchPart = { des: string; pkg: string; sym: string; box: [number, number, number, number] | null; pins: SchPin[] };
type SchGraphics = { lines: number[][]; rects: number[][]; texts: { x: number; y: number; h: number; s: string }[]; polys: number[][][] };
type SchConnector = { x: number; y: number; kind: string; orient: string; net: string; key: string; dir: string };
type SchPage = {
  id: string; view: string; page: string; heading: string;
  bbox: [number, number, number, number]; frame: [number, number, number, number] | null;
  wires: [number, number, number, number, string][];
  parts: SchPart[];
  labels: { x: number; y: number; text: string; key: string }[];
  graphics: SchGraphics;
  junctions: [number, number][];
  connectors: SchConnector[];
  nets: Record<string, string>;
};
type SchDoc = {
  format: "dsn"; kind: "schematic";
  file: { name: string; bytes: number; parsedAt: number; path?: string };
  stats: { pages: number; parts: number; wires: number; symbols: number };
  schematic: { pages: SchPage[]; symbols: string[] };
};
type Doc = BoardDoc | SchDoc;
type ViewState = { zoom: number; panX: number; panY: number };
type Geom = {
  kind: "board" | "schematic"; w: number; h: number; W: number; H: number;
  base: number; scale: number; ox: number; oy: number; minX: number; minY: number; maxX: number; maxY: number;
};
type ListMode = "nets" | "parts" | "pages";
type ActiveTab = "checklist" | "lld" | "schematic" | "board" | "result";
type Snap = { active: ActiveTab; selectedNet: string; selectedPart: string; pageId: string };

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      const at = raw.indexOf(",");
      resolve(at >= 0 ? raw.slice(at + 1) : raw);
    };
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function cssVar(name: string, fallback = "#888888"): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch { return fallback; }
}

const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const isSyntheticNet = (key: string) => key.startsWith("N$") || key.startsWith("$N");
const denseHint = (activeKind: "board" | "schematic", doc: Doc | null, zoom: number) => {
  if (!doc) return "拖拽平移 · 滚轮缩放";
  if (activeKind === "schematic" && zoom < 1.8) return "放大查看标注 · 拖拽平移 · 滚轮缩放 · F 适应 · Esc 清除";
  return "拖拽平移 · 滚轮缩放 · 点击选网络 / 器件 · F 适应 · Esc 清除";
};
const netLabel = (key: string) => {
  if (key.startsWith("N$")) {
    const tail = key.split(":").pop() || key;
    return `未命名 ${tail.slice(-6)}`;
  }
  if (key.startsWith("$N")) return `未命名 ${key.slice(2)}`;
  return key;
};

export function BoardViewCraft({ act, onContext, openRequest }: {
  act: (type: string, payload?: unknown) => Promise<any>;
  onContext: (ctx: ElementContext) => void;
  context?: ElementContext | null;
  openRequest?: { id?: string; payload?: unknown; n?: number } | null;
}) {
  const invoke = useCallback(
    (method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: PLUGIN_ID, method, args }),
    [act],
  );
  const fileRef = useRef<HTMLInputElement | null>(null);
  const orcadRef = useRef<HTMLInputElement | null>(null);
  const allegroRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const geomRef = useRef<Geom | null>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean; sx: number; sy: number } | null>(null);

  const [boardDoc, setBoardDoc] = useState<BoardDoc | null>(null);
  const [schDoc, setSchDoc] = useState<SchDoc | null>(null);
  const [active, setActive] = useState<ActiveTab>("schematic");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refInputs, setRefInputs] = useState<{ orcad?: { name?: string; stats?: any } | null; allegro?: { name?: string; stats?: any } | null }>({});
  const [size, setSize] = useState({ w: 640, h: 420 });
  const [view, setView] = useState<ViewState>({ zoom: 1, panX: 0, panY: 0 });
  const [selectedNet, setSelectedNet] = useState("");
  const [selectedPart, setSelectedPart] = useState("");
  const [search, setSearch] = useState("");
  const [listMode, setListMode] = useState<ListMode>("nets");
  const [pageId, setPageId] = useState("");
  const [hiddenLayers, setHiddenLayers] = useState<Set<number>>(new Set());
  const [sideFilter, setSideFilter] = useState<"all" | "top" | "bottom">("all");
  const [hist, setHist] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
  const [sideOpen, setSideOpen] = useState(true);

  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; }, [view]);
  const openReqRef = useRef(0);

  const snapRef = useRef<Snap>({ active, selectedNet, selectedPart, pageId });
  useEffect(() => { snapRef.current = { active, selectedNet, selectedPart, pageId }; }, [active, selectedNet, selectedPart, pageId]);
  const pushHistory = useCallback(() => {
    setHist((h) => {
      const cur = snapRef.current;
      const last = h[h.length - 1];
      if (last && last.active === cur.active && last.selectedNet === cur.selectedNet && last.selectedPart === cur.selectedPart && last.pageId === cur.pageId) return h;
      return [...h.slice(-49), cur];
    });
    setFuture([]);
  }, []);
  const applySnap = useCallback((sn: Snap) => {
    setActive(sn.active);
    setSelectedNet(sn.selectedNet);
    setSelectedPart(sn.selectedPart);
    if (sn.pageId) setPageId(sn.pageId);
    setView({ zoom: 1, panX: 0, panY: 0 });
  }, []);
  const goBack = useCallback(() => {
    if (!hist.length) return;
    const prev = hist[hist.length - 1];
    setHist(hist.slice(0, -1));
    setFuture([snapRef.current, ...future].slice(0, 50));
    applySnap(prev);
  }, [hist, future, applySnap]);
  const goForward = useCallback(() => {
    if (!future.length) return;
    const next = future[0];
    setFuture(future.slice(1));
    setHist([...hist.slice(-49), snapRef.current]);
    applySnap(next);
  }, [hist, future, applySnap]);
  useEffect(() => {
    if (active === "board" && listMode === "pages") setListMode("nets");
  }, [active, listMode]);

  const applyDoc = useCallback((res: any) => {
    const doc: Doc | null = res?.doc || res || null;
    if (!doc || (doc.format !== "brd" && doc.format !== "dsn")) return false;
    if (doc.format === "brd") {
      setBoardDoc(doc);
      setActive("board");
      setHiddenLayers(new Set());
      setSideFilter("all");
    } else {
      setSchDoc(doc);
      setActive("schematic");
      setPageId((prev) => (doc.schematic.pages.some((p) => p.id === prev) ? prev : doc.schematic.pages[0]?.id || ""));
    }
    setView({ zoom: 1, panX: 0, panY: 0 });
    setHist([]); setFuture([]);
    setSelectedNet("");
    setSelectedPart("");
    setError("");
    return true;
  }, []);

  const runLoad = async (task: () => Promise<any>) => {
    setLoading(true); setError("");
    try {
      const res = await task();
      if (!applyDoc(res)) setError("解析失败：请确认文件是 Allegro .brd 或 OrCAD .DSN / .SCH.DCN");
    } catch (err) {
      setError(String((err as Error)?.message || err || "解析失败"));
    } finally { setLoading(false); }
  };

  const loadPath = useCallback((path: string, name?: string) => runLoad(async () => {
    const res = await invoke("bvc.analyzeFile", { path, name });
    if (!res?.doc) throw new Error("解析失败：插件内核没有返回文档");
    return res;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [invoke]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const last = await invoke("bvc.last");
        if (alive && last) applyDoc(last);
      } catch { /* 没有最近文件就当空态 */ }
    })();
    return () => { alive = false; };
  }, [invoke, applyDoc]);

  useEffect(() => {
    const req = openRequest;
    const payload = req?.payload && typeof req.payload === "object"
      ? (req.payload as { openFile?: { path?: string; name?: string }; loadLast?: boolean; tab?: string })
      : null;
    if (!req?.n || openReqRef.current === req.n) return;
    if (payload?.tab === "review") {
      openReqRef.current = req.n;
      setActive("checklist");
      return;
    }
    if (payload?.tab === "checklist" || payload?.tab === "lld" || payload?.tab === "result") {
      openReqRef.current = req.n;
      setActive(payload.tab);
      return;
    }
    if (payload?.tab === "schematic" || payload?.tab === "board") {
      openReqRef.current = req.n;
      setActive(payload.tab);
      return;
    }
    if (payload?.loadLast) {
      openReqRef.current = req.n;
      void runLoad(async () => {
        const last = await invoke("bvc.last");
        if (!last) throw new Error("还没有最近文件：先打开 .brd / .DSN");
        return last;
      });
      return;
    }
    const file = payload?.openFile;
    if (!file?.path) return;
    openReqRef.current = req.n;
    loadPath(String(file.path), file.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const pickFile = () => fileRef.current?.click();
  const openLocalFile = useCallback((file: File) => {
    if (file.size > MAX_BYTES) { setError(`文件过大：${fmtBytes(file.size)} > 256MB`); return; }
    void runLoad(async () => {
      const path = window.harness.getPathForFile?.(file) || "";
      if (path) {
        const res = await invoke("bvc.analyzeFile", { path, name: file.name });
        if (!res?.doc) throw new Error("解析失败：请确认文件是 Allegro .brd 或 OrCAD .DSN / .SCH.DCN");
        return res;
      }
      const base64 = await base64Of(file);
      return invoke("bvc.analyze", { name: file.name, base64 });
    });
  }, [invoke]);
  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) openLocalFile(file);
  };

  // Viewport size + theme redraw
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setSize({ w: Math.max(120, el.clientWidth || 640), h: Math.max(120, el.clientHeight || 420) });
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    const mo = typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => setSize((s) => ({ ...s })))
      : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { ro?.disconnect(); mo?.disconnect(); };
  }, []);

  const pages = schDoc?.schematic.pages || [];
  const page = useMemo(() => pages.find((p) => p.id === pageId) || pages[0] || null, [pages, pageId]);

  useEffect(() => {
    if (pages.length && !pages.some((p) => p.id === pageId)) setPageId(pages[0].id);
  }, [pages, pageId]);
  useEffect(() => {
    if (active === "board" && listMode === "pages") setListMode("nets");
  }, [active, listMode]);

  const boardNetIndex = useMemo(() => {
    const map = new Map<string, number>();
    (boardDoc?.board.netNames || []).forEach((n, i) => { if (i > 0 && n) map.set(n, i); });
    return map;
  }, [boardDoc]);

  const schNetPages = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const pg of pages) {
      for (const w of pg.wires) {
        const key = w[4];
        if (!key) continue;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key)!.add(pg.id);
      }
    }
    return map;
  }, [pages]);

  const netList = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (active === "board") {
      const out: { key: string; sub: string }[] = [];
      for (const [name] of boardNetIndex) {
        const synthetic = isSyntheticNet(name);
        if (synthetic && !q) continue;
        if (q && !name.toLowerCase().includes(q) && !netLabel(name).toLowerCase().includes(q)) continue;
        out.push({ key: name, sub: synthetic ? "未命名" : "" });
      }
      out.sort((a, b) => Number(isSyntheticNet(a.key)) - Number(isSyntheticNet(b.key)) || a.key.localeCompare(b.key));
      return out.slice(0, 800);
    }
    const keys = new Set<string>();
    for (const pg of pages) {
      for (const w of pg.wires) if (w[4]) keys.add(w[4]);
      for (const p of pg.parts) for (const pin of p.pins) if (pin[2]) keys.add(pin[2]);
    }
    const out = [...keys]
      .filter((k) => !isSyntheticNet(k) || q)
      .filter((k) => !q || k.toLowerCase().includes(q) || netLabel(k).toLowerCase().includes(q))
      .sort((a, b) => Number(isSyntheticNet(a)) - Number(isSyntheticNet(b)) || a.localeCompare(b));
    return out.slice(0, 800).map((key) => ({ key, sub: `${schNetPages.get(key)?.size || 0}页` }));
  }, [active, boardNetIndex, pages, search, schNetPages]);

  const partList = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (active === "board") {
      const list = (boardDoc?.board.parts || []).filter((p) => !q || `${p.ref} ${p.t}`.toLowerCase().includes(q));
      return list.slice(0, 800).map((p) => ({ key: p.ref, sub: p.side ? "底" : "顶" }));
    }
    const seen = new Map<string, { key: string; sub: string }>();
    for (const pg of pages) {
      for (const p of pg.parts) {
        if (!seen.has(p.des)) seen.set(p.des, { key: p.des, sub: p.pkg });
      }
    }
    return [...seen.values()].filter((p) => !q || `${p.key} ${p.sub}`.toLowerCase().includes(q)).sort((a, b) => a.key.localeCompare(b.key)).slice(0, 800);
  }, [active, boardDoc, pages, search]);

  const pageList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pages.filter((p) => !q || `${p.id} ${p.page} ${p.heading}`.toLowerCase().includes(q)).map((p) => ({ key: p.id, sub: p.page }));
  }, [pages, search]);

  const selectNet = useCallback((key: string) => {
    pushHistory();
    setSelectedNet(key);
    setSelectedPart("");
    if (key && active === "schematic") {
      const where = schNetPages.get(key);
      if (where && page && !where.has(page.id)) {
        const next = [...where][0];
        if (next) { setPageId(next); setView({ zoom: 1, panX: 0, panY: 0 }); }
      }
    }
  }, [active, page, schNetPages, pushHistory]);

  const selectPart = useCallback((ref: string) => {
    pushHistory();
    setSelectedPart(ref);
    if (!ref) { return; }
    if (active === "schematic") {
      for (const pg of pages) {
        if (pg.parts.some((p) => p.des === ref)) {
          if (page && pg.id !== page.id) { setPageId(pg.id); setView({ zoom: 1, panX: 0, panY: 0 }); }
          break;
        }
      }
    }
  }, [active, pages, page, pushHistory]);

  const applySelection = (mode: "net" | "part", key: string) => {
    if (mode === "net") selectNet(key); else selectPart(key);
  };

  const toContext = () => {
    const doc = active === "board" ? boardDoc : active === "schematic" ? schDoc : null;
    if (!doc) return;
    const file = doc.file.name || "design";
    const parts = selectedPart ? `器件 ${selectedPart}` : "";
    const net = selectedNet ? `网络 ${selectedNet}` : "";
    const sel = [parts, net].filter(Boolean).join(" · ");
    const text = `${file} · ${doc.format === "dsn" ? "OrCAD 原理图" : "Allegro 板图"}${sel ? ` · 当前选中：${sel}` : ""}`;
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: `BoardViewCraft · ${file}`,
      text,
      payload: { file, format: doc.format, selectedNet, selectedPart, stats: doc.stats },
      url: `plugin://${PLUGIN_ID}/${VIEW_ID}`,
      selector: `BoardViewCraft · ${file}`,
      tag: "plugin",
      outerHTML: "",
      component: "BoardViewCraft",
      source: { file },
    });
  };

  // ── drawing ────────────────────────────────────────────────────────────────
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = size.w, h = size.h;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const bg = cssVar("--page-canvas", "#fafafa");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    const fg = cssVar("--fg", "#111");
    const fg2 = cssVar("--fg-2", "#444");
    const faint = cssVar("--faint", "#888");
    const border = cssVar("--border-strong", "#ccc");
    const palette = ["--red", "--blue", "--green", "--amber", "--purple", "--fg-2"].map((n) => cssVar(n, "#666"));
    const layerColor = (lay: number) => {
      const arr = boardDoc?.board.layers || [];
      const i = Math.max(0, arr.indexOf(lay));
      return palette[i % palette.length];
    };
    const dim = selectedNet || selectedPart;

    if (active === "board" && boardDoc) {
      const b = boardDoc.board;
      const [minX, minY, maxX, maxY] = b.extent;
      const W = Math.max(1, maxX - minX), H = Math.max(1, maxY - minY);
      const base = Math.min((w - 20) / W, (h - 20) / H);
      const scale = base * view.zoom;
      const ox = (w - W * scale) / 2 + view.panX;
      const oy = (h - H * scale) / 2 + view.panY;
      geomRef.current = { kind: "board", w, h, W, H, base, scale, ox, oy, minX, minY, maxX, maxY };
      const sx = (x: number) => ox + (x - minX) * scale;
      const sy = (y: number) => oy + (maxY - y) * scale;
      // board substrate
      ctx.fillStyle = cssVar("--surface-hover", "#eee");
      ctx.globalAlpha = 0.55;
      ctx.fillRect(sx(minX), sy(maxY), W * scale, H * scale);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = border; ctx.lineWidth = 1;
      ctx.strokeRect(sx(minX), sy(maxY), W * scale, H * scale);

      const hidden = hiddenLayers;
      const netIdx = selectedNet ? (boardNetIndex.get(selectedNet) || 0) : 0;
      const selPart = selectedPart;

      // pours
      ctx.globalAlpha = dim ? 0.14 : 0.22;
      for (const p of b.pours) {
        if (hidden.has(p.l)) continue;
        const pts = p.p;
        if (pts.length < 6) continue;
        ctx.beginPath();
        ctx.moveTo(sx(pts[0]), sy(pts[1]));
        for (let i = 2; i < pts.length; i += 2) ctx.lineTo(sx(pts[i]), sy(pts[i + 1]));
        ctx.closePath();
        ctx.fillStyle = layerColor(p.l);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // copper traces
      const c = b.copper;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      for (let i = 0; i + 6 < c.length; i += 7) {
        const layer = c[i + 4], width = c[i + 5], ni = c[i + 6];
        if (hidden.has(layer)) continue;
        const isSel = netIdx && ni === netIdx;
        ctx.globalAlpha = netIdx ? (isSel ? 1 : 0.35) : (selPart ? 0.65 : 0.88);
        ctx.strokeStyle = isSel ? fg : layerColor(layer);
        ctx.lineWidth = Math.max(0.7, Math.min(9, width * scale * (isSel ? 1.35 : 1)));
        ctx.beginPath();
        ctx.moveTo(sx(c[i]), sy(c[i + 1]));
        ctx.lineTo(sx(c[i + 2]), sy(c[i + 3]));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // vias
      const v = b.vias;
      ctx.globalAlpha = netIdx || selPart ? 0.5 : 1;
      for (let i = 0; i + 3 < v.length; i += 4) {
        const isSel = netIdx && v[i + 3] === netIdx;
        ctx.globalAlpha = netIdx ? (isSel ? 1 : 0.35) : 0.78;
        ctx.beginPath();
        ctx.arc(sx(v[i]), sy(v[i + 1]), Math.max(1.2, Math.min(7, v[i + 2] * scale)), 0, Math.PI * 2);
        ctx.fillStyle = isSel ? fg : faint;
        ctx.fill();
        ctx.strokeStyle = isSel ? fg : border;
        ctx.lineWidth = isSel ? 1.5 : 0.6;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // parts + pads
      const topLayer = b.layers[0] ?? 0;
      const botLayer = b.layers[b.layers.length - 1] ?? topLayer;
      const topColor = layerColor(topLayer), botColor = layerColor(botLayer);
      for (const p of b.parts) {
        const side = p.side ? 1 : 0;
        if (sideFilter === "top" && side === 1) continue;
        if (sideFilter === "bottom" && side === 0) continue;
        const isSel = selPart === p.ref;
        const pads = p.pads || [];
        if (pads.length) {
          for (const pad of pads) {
            const [x1, y1, x2, y2, rnd, ni] = pad;
            const px = sx(x1), py = sy(y2);
            const pw = Math.max(0.6, (x2 - x1) * scale), ph = Math.max(0.6, (y2 - y1) * scale);
            const padSel = isSel || (netIdx && ni === netIdx);
            ctx.globalAlpha = netIdx ? (padSel ? 1 : 0.3) : (selPart ? (isSel ? 1 : 0.55) : 0.9);
            ctx.fillStyle = padSel ? fg : (side ? botColor : topColor);
            if (rnd) {
              ctx.beginPath();
              ctx.ellipse(px + pw / 2, py + ph / 2, pw / 2, ph / 2, 0, 0, Math.PI * 2);
              ctx.fill();
            } else {
              ctx.fillRect(px, py, pw, ph);
            }
            if (padSel) {
              ctx.strokeStyle = fg; ctx.lineWidth = 1;
              ctx.strokeRect(px - 0.5, py - 0.5, pw + 1, ph + 1);
            }
          }
        }
        if (isSel) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = fg; ctx.lineWidth = 1.5;
          const rad = Math.max(8, (b.types?.[p.t]?.hs || 900) * scale);
          ctx.beginPath();
          ctx.arc(sx(p.x), sy(p.y), Math.min(30, Math.max(6, rad)), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;

      // outline
      const o = b.outline;
      if (o.length >= 6) {
        ctx.beginPath();
        ctx.moveTo(sx(o[0]), sy(o[1]));
        for (let i = 2; i < o.length; i += 2) ctx.lineTo(sx(o[i]), sy(o[i + 1]));
        ctx.closePath();
        ctx.strokeStyle = fg2;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // component labels (avoid clutter when zoomed far out)
      if (scale * W > 140) {
        ctx.font = `10px ${cssVar("--mono", "monospace")}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (const p of b.parts) {
          const side = p.side ? 1 : 0;
          if (sideFilter === "top" && side === 1) continue;
          if (sideFilter === "bottom" && side === 0) continue;
          const isSel = selPart === p.ref;
          if (dim && !isSel && b.parts.length > 250) continue;
          ctx.globalAlpha = dim ? (isSel ? 1 : 0.42) : 0.88;
          ctx.fillStyle = isSel ? fg : fg2;
          ctx.fillText(p.ref, sx(p.x), sy(p.y));
        }
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (active === "schematic" && schDoc && page) {
      const [minX, minY, maxX, maxY] = page.bbox;
      const W = Math.max(1, maxX - minX), H = Math.max(1, maxY - minY);
      const base = Math.min((w - 20) / W, (h - 20) / H);
      const scale = base * view.zoom;
      const ox = (w - W * scale) / 2 + view.panX;
      const oy = (h - H * scale) / 2 + view.panY;
      geomRef.current = { kind: "schematic", w, h, W, H, base, scale, ox, oy, minX, minY, maxX, maxY };
      const sx = (x: number) => ox + (x - minX) * scale;
      const sy = (y: number) => oy + (y - minY) * scale;
      const dim = selectedNet || selectedPart;
      const dense = scale < 0.36;
      const showPinDetail = scale > 0.65;
      const showPortLabels = scale > 0.75;

      // page surface
      ctx.fillStyle = cssVar("--page-canvas", "#fff");
      ctx.fillRect(0, 0, w, h);
      if (page.frame) {
        const [fx1, fy1, fx2, fy2] = page.frame;
        ctx.strokeStyle = border; ctx.lineWidth = 1;
        ctx.strokeRect(sx(fx1), sy(fy1), (fx2 - fx1) * scale, (fy2 - fy1) * scale);
      }
      // graphics (frame, border, notes)
      ctx.strokeStyle = border; ctx.lineWidth = 1;
      ctx.globalAlpha = dim ? 0.55 : 1;
      for (const l of page.graphics.lines) {
        ctx.beginPath(); ctx.moveTo(sx(l[0]), sy(l[1])); ctx.lineTo(sx(l[2]), sy(l[3])); ctx.stroke();
      }
      for (const r of page.graphics.rects) {
        ctx.beginPath(); ctx.rect(sx(r[0]), sy(r[1]), (r[2] - r[0]) * scale, (r[3] - r[1]) * scale); ctx.stroke();
      }
      for (const poly of page.graphics.polys) {
        if (!poly.length) continue;
        ctx.beginPath(); ctx.moveTo(sx(poly[0][0]), sy(poly[0][1]));
        for (let i = 1; i < poly.length; i++) ctx.lineTo(sx(poly[i][0]), sy(poly[i][1]));
        ctx.stroke();
      }
      ctx.fillStyle = faint;
      for (const t of page.graphics.texts) {
        const fs = t.h * scale;
        if (fs < 4.5) continue;
        ctx.font = `${Math.min(32, fs)}px ${cssVar("--font-sans", "sans-serif")}`;
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText(t.s, sx(t.x), sy(t.y));
      }
      ctx.globalAlpha = 1;

      // wires
      const wireColor = cssVar("--fg-2", "#555");
      const drawWires = (selOnly: boolean) => {
        for (const wrow of page.wires) {
          const [x1, y1, x2, y2, key] = wrow;
          const isSel = Boolean(selectedNet && key === selectedNet);
          if (selOnly !== isSel) continue;
          ctx.globalAlpha = selOnly ? 1 : (dim ? 0.45 : 0.9);
          ctx.strokeStyle = isSel ? fg : wireColor;
          ctx.lineWidth = isSel ? 2.2 : 1;
          ctx.beginPath(); ctx.moveTo(sx(x1), sy(y1)); ctx.lineTo(sx(x2), sy(y2)); ctx.stroke();
        }
      };
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      drawWires(false);
      drawWires(true);
      ctx.globalAlpha = 1;

      // junctions
      for (const j of page.junctions) {
        ctx.beginPath(); ctx.arc(sx(j[0]), sy(j[1]), 1.8, 0, Math.PI * 2);
        ctx.fillStyle = fg2; ctx.globalAlpha = dim ? 0.5 : 0.9; ctx.fill();
      }
      ctx.globalAlpha = 1;

      // parts
      const partColor = fg2;
      const partFont = Math.max(7.5, Math.min(13, 8 + (view.zoom - 1) * 2.2));
      for (const p of page.parts) {
        const isSelPart = Boolean(selectedPart && p.des === selectedPart);
        const pins = p.pins || [];
        const netHit = Boolean(selectedNet && pins.some((pin) => pin[2] === selectedNet));
        const highlighted = isSelPart || netHit;
        ctx.globalAlpha = dim ? (highlighted ? 1 : 0.5) : 1;
        ctx.lineWidth = highlighted ? 1.8 : 1;
        ctx.strokeStyle = highlighted ? fg : partColor;
        if (p.sym === "box" || !p.box || pins.length < 2) {
          if (p.box) {
            const [bx, by, bw, bh] = p.box;
            ctx.fillStyle = cssVar("--surface", "#fff");
            ctx.globalAlpha *= 0.82;
            ctx.fillRect(sx(bx), sy(by), bw * scale, bh * scale);
            ctx.globalAlpha = dim ? (highlighted ? 1 : 0.5) : 1;
            ctx.strokeStyle = highlighted ? fg : partColor;
            ctx.lineWidth = highlighted ? 1.8 : 1;
            ctx.strokeRect(sx(bx), sy(by), bw * scale, bh * scale);
          }
          if (!dense || highlighted) {
            ctx.fillStyle = highlighted ? fg : fg2;
            ctx.font = `${partFont}px ${cssVar("--mono", "monospace")}`;
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            const cx = p.box ? p.box[0] + p.box[2] / 2 : (pins[0]?.[0] || 0);
            const cy = p.box ? p.box[1] + p.box[3] / 2 : (pins[0]?.[1] || 0);
            ctx.fillText(p.des, sx(cx), sy(cy));
            if (isSelPart && scale > 0.6 && p.pkg) {
              ctx.font = `10px ${cssVar("--mono", "monospace")}`;
              ctx.fillStyle = faint;
              ctx.fillText(p.pkg, sx(cx), sy(cy) + partFont + 2);
            }
          }
        } else {
          // two-terminal passive: leads + small symbol + refdes
          const [ax, ay] = pins[0];
          const [bx2, by2] = pins[1];
          const x1 = sx(ax), y1 = sy(ay), x2 = sx(bx2), y2 = sy(by2);
          const dx = x2 - x1, dy = y2 - y1;
          const len = Math.hypot(dx, dy);
          if (len < 0.5) continue;
          const ux = dx / len, uy = dy / len;
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          const g = Math.max(3, Math.min(8, len * 0.22));
          ctx.strokeStyle = highlighted ? fg : partColor;
          ctx.lineWidth = highlighted ? 1.8 : 1;
          ctx.beginPath();
          ctx.moveTo(x1, y1); ctx.lineTo(mx - ux * g, my - uy * g);
          ctx.moveTo(mx + ux * g, my + uy * g); ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.save();
          ctx.translate(mx, my);
          ctx.rotate(Math.atan2(uy, ux));
          ctx.beginPath();
          if (p.sym === "cap" || p.sym === "cape") {
            ctx.moveTo(-g * 0.25, -g * 0.8); ctx.lineTo(-g * 0.25, g * 0.8);
            ctx.moveTo(g * 0.25, -g * 0.8); ctx.lineTo(g * 0.25, g * 0.8);
            if (p.sym === "cape") {
              ctx.moveTo(-g * 0.25, -g * 0.8); ctx.lineTo(-g * 0.65, -g * 0.8);
              ctx.moveTo(-g * 0.25, g * 0.8); ctx.lineTo(-g * 0.65, g * 0.8);
            }
          } else if (p.sym === "diode") {
            ctx.moveTo(-g * 0.55, -g * 0.7); ctx.lineTo(-g * 0.55, g * 0.7); ctx.lineTo(g * 0.55, 0);
            ctx.closePath();
            ctx.moveTo(g * 0.55, -g * 0.7); ctx.lineTo(g * 0.55, g * 0.7);
          } else if (p.sym === "ind") {
            ctx.arc(-g * 0.45, 0, g * 0.45, Math.PI, 0);
            ctx.arc(g * 0.45, 0, g * 0.45, Math.PI, 0);
          } else {
            ctx.rect(-g * 0.75, -g * 0.45, g * 1.5, g * 0.9);
          }
          ctx.stroke();
          ctx.restore();
          if (!dense || highlighted) {
            ctx.fillStyle = highlighted ? fg : fg2;
            ctx.font = `${partFont}px ${cssVar("--mono", "monospace")}`;
            ctx.textAlign = "left"; ctx.textBaseline = "bottom";
            ctx.fillText(p.des, mx + 4, my - 4);
          }
        }
        if (pins.length && (isSelPart || (showPinDetail && !dense))) {
          for (const pin of pins) {
            const px = sx(pin[0]), py = sy(pin[1]);
            ctx.fillStyle = highlighted ? fg : faint;
            ctx.beginPath(); ctx.arc(px, py, isSelPart ? 2.2 : 1.5, 0, Math.PI * 2); ctx.fill();
            if ((isSelPart && scale > 0.65) || (showPinDetail && scale > 1.15)) {
              const txt = [pin[3], pin[4]].filter(Boolean).join(" ");
              if (txt) {
                ctx.font = `9px ${cssVar("--mono", "monospace")}`;
                ctx.fillStyle = highlighted ? fg : faint;
                ctx.textAlign = "left"; ctx.textBaseline = "middle";
                ctx.fillText(txt, px + 4, py);
              }
            }
          }
        }
      }
      ctx.globalAlpha = 1;

      // off-page / power connectors
      for (const c of page.connectors) {
        const isSel = Boolean(selectedNet && c.key === selectedNet);
        ctx.globalAlpha = dim ? (isSel ? 1 : 0.5) : 0.9;
        ctx.strokeStyle = isSel ? fg : (c.kind === "gnd" ? faint : fg2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = isSel ? 1.8 : 1;
        const cx = sx(c.x), cy = sy(c.y);
        ctx.beginPath(); ctx.arc(cx, cy, isSel ? 3.2 : 2.4, 0, Math.PI * 2); ctx.stroke();
        if (c.net && (isSel || showPortLabels)) {
          ctx.font = `${isSel ? "600 " : ""}9.5px ${cssVar("--mono", "monospace")}`;
          ctx.textAlign = "left"; ctx.textBaseline = "middle";
          const dx = c.orient === "l" ? -5 : 5;
          const dy = c.orient === "u" ? -6 : c.orient === "d" ? 6 : 0;
          ctx.fillText(netLabel(c.net), cx + dx, cy + dy);
        }
      }
      // net name labels on wires
      for (const l of page.labels) {
        const isSel = Boolean(selectedNet && l.key === selectedNet);
        if (dense && !isSel) continue;
        ctx.globalAlpha = dim ? (isSel ? 1 : 0.35) : 0.85;
        ctx.fillStyle = isSel ? fg : faint;
        ctx.font = `${isSel ? "600 " : ""}9.5px ${cssVar("--mono", "monospace")}`;
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(netLabel(l.text), sx(l.x) + 3, sy(l.y) - 5);
      }
      ctx.globalAlpha = 1;
      return;
    }
    geomRef.current = null;
  }, [active, boardDoc, schDoc, page, size, view, selectedNet, selectedPart, hiddenLayers, sideFilter, boardNetIndex]);

  useEffect(() => { draw(); }, [draw]);

  // wheel zoom (non-passive)
  const hasDoc = Boolean(boardDoc || schDoc);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      const g = geomRef.current;
      if (!g) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const cur = viewRef.current;
      const factor = Math.exp(-event.deltaY * 0.0015);
      const zoom2 = Math.max(0.25, Math.min(60, cur.zoom * factor));
      const scale2 = g.base * zoom2;
      const ux = (cx - g.ox) / g.scale;
      const uy = (cy - g.oy) / g.scale;
      const ox2 = cx - ux * scale2;
      const oy2 = cy - uy * scale2;
      const panX2 = ox2 - (g.w - g.W * scale2) / 2;
      const panY2 = oy2 - (g.h - g.H * scale2) / 2;
      setView({ zoom: zoom2, panX: panX2, panY: panY2 });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [hasDoc]);

  const fit = () => setView({ zoom: 1, panX: 0, panY: 0 });
  const zoomBy = (factor: number) => setView((v) => ({ ...v, zoom: Math.max(0.25, Math.min(60, v.zoom * factor)) }));

  const hitTest = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const g = geomRef.current;
    if (!canvas || !g) return;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;
    if (g.kind === "board" && boardDoc) {
      const b = boardDoc.board;
      const sx = (x: number) => g.ox + (x - g.minX) * g.scale;
      const sy = (y: number) => g.oy + (g.maxY - y) * g.scale;
      // nearest copper trace -> net
      const c = b.copper;
      let bestNet = "";
      let bestD = 6 * 6;
      for (let i = 0; i + 6 < c.length; i += 7) {
        if (hiddenLayers.has(c[i + 4])) continue;
        const x1 = sx(c[i]), y1 = sy(c[i + 1]), x2 = sx(c[i + 2]), y2 = sy(c[i + 3]);
        const dx = x2 - x1, dy = y2 - y1;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? ((mx - x1) * dx + (my - y1) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = x1 + t * dx, py = y1 + t * dy;
        const d2 = (mx - px) * (mx - px) + (my - py) * (my - py);
        if (d2 < bestD) {
          bestD = d2;
          const name = b.netNames[c[i + 6]] || "";
          if (name) bestNet = name;
        }
      }
      if (bestNet) { selectNet(bestNet); return; }
      // nearest part
      let bestRef = "";
      let bestPartD = 18 * 18;
      for (const p of b.parts) {
        const dx = sx(p.x) - mx, dy = sy(p.y) - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestPartD) { bestPartD = d2; bestRef = p.ref; }
      }
      if (bestRef) { selectPart(bestRef); return; }
      setSelectedNet(""); setSelectedPart("");
      return;
    }
    if (g.kind === "schematic" && page) {
      const wx = g.minX + (mx - g.ox) / g.scale;
      const wy = g.minY + (my - g.oy) / g.scale;
      // nearest wire -> net
      let bestNet = "";
      let bestD = 6 * 6;
      for (const wrow of page.wires) {
        const [x1, y1, x2, y2, key] = wrow;
        const sx1 = g.ox + (x1 - g.minX) * g.scale, sy1 = g.oy + (y1 - g.minY) * g.scale;
        const sx2 = g.ox + (x2 - g.minX) * g.scale, sy2 = g.oy + (y2 - g.minY) * g.scale;
        const dx = sx2 - sx1, dy = sy2 - sy1;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? ((mx - sx1) * dx + (my - sy1) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = sx1 + t * dx, py = sy1 + t * dy;
        const d2 = (mx - px) * (mx - px) + (my - py) * (my - py);
        if (d2 < bestD && key) { bestD = d2; bestNet = key; }
      }
      if (bestNet) { selectNet(bestNet); return; }
      // nearest part box / center
      let bestPart = "";
      let bestPartD = 14 * 14;
      for (const p of page.parts) {
        if (p.box) {
          const [bx, by, bw, bh] = p.box;
          const cx = g.ox + (bx + bw / 2 - g.minX) * g.scale;
          const cy = g.oy + (by + bh / 2 - g.minY) * g.scale;
          const dx = cx - mx, dy = cy - my;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestPartD || (wx >= bx && wx <= bx + bw && wy >= by && wy <= by + bh)) {
            bestPartD = Math.min(bestPartD, d2); bestPart = p.des;
          }
        }
      }
      if (bestPart) selectPart(bestPart);
      else { setSelectedNet(""); setSelectedPart(""); }
    }
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, moved: false, sx: event.clientX, sy: event.clientY };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.abs(event.clientX - drag.sx) + Math.abs(event.clientY - drag.sy) > 4) drag.moved = true;
    if (drag.moved) {
      drag.x = event.clientX; drag.y = event.clientY;
      setView((v) => ({ ...v, panX: v.panX + dx, panY: v.panY + dy }));
    }
  };
  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.moved) return;
    hitTest(event.clientX, event.clientY);
  };

  const isCanvas = active === "schematic" || active === "board";
  const isReviewView = active === "checklist" || active === "lld" || active === "result";
  const doc = active === "board" ? boardDoc : active === "schematic" ? schDoc : null;
  const empty = !doc;
  const listItems = listMode === "pages" ? pageList : listMode === "parts" ? partList : netList;
  const listModes = active === "schematic"
    ? [{ id: "nets", label: "网络" }, { id: "parts", label: "器件" }, { id: "pages", label: "页面" }]
    : [{ id: "nets", label: "网络" }, { id: "parts", label: "器件" }];
  const activeKey = listMode === "parts" ? selectedPart : listMode === "nets" ? selectedNet : pageId;
  const switchActive = (next: ActiveTab) => {
    if (next === active) return;
    pushHistory();
    setActive(next);
    setView({ zoom: 1, panX: 0, panY: 0 });
  };
  const locateFinding = (f: { stage?: string; ref?: string; net?: string }) => {
    pushHistory();
    const wantBoard = f.stage === "BRD";
    if (f.ref) setSelectedPart(String(f.ref).toUpperCase());
    if (f.net) setSelectedNet(String(f.net));
    if (wantBoard && boardDoc) setActive("board");
    else if (!wantBoard && schDoc) setActive("schematic");
    else if (boardDoc) setActive("board");
    else if (schDoc) setActive("schematic");
    setView({ zoom: 1, panX: 0, panY: 0 });
  };
  const switchPage = (next: string) => {
    if (!next || next === pageId) return;
    pushHistory();
    setPageId(next);
    setView({ zoom: 1, panX: 0, panY: 0 });
  };
  const clickRow = (key: string) => {
    if (listMode === "pages") { switchPage(key); return; }
    if (listMode === "parts") {
      if (selectedPart === key) { setSelectedPart(""); return; }
      applySelection("part", key);
      return;
    }
    if (selectedNet === key) { setSelectedNet(""); return; }
    applySelection("net", key);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        setSelectedNet(""); setSelectedPart("");
        return;
      }
      if (event.key === "1") { switchActive("checklist"); event.preventDefault(); return; }
      if (event.key === "2") { switchActive("schematic"); event.preventDefault(); return; }
      if (event.key === "3") { switchActive("board"); event.preventDefault(); return; }
      if (!isCanvas) return;
      if (event.key === "f" || event.key === "F" || event.key === "0") { setView({ zoom: 1, panX: 0, panY: 0 }); event.preventDefault(); return; }
      if (event.key === "+" || event.key === "=") { setView((v) => ({ ...v, zoom: Math.max(0.25, Math.min(60, v.zoom * 1.25)) })); event.preventDefault(); return; }
      if (event.key === "-" || event.key === "_") { setView((v) => ({ ...v, zoom: Math.max(0.25, Math.min(60, v.zoom / 1.25)) })); event.preventDefault(); return; }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, switchActive]);

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isCanvas) return;
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (file) openLocalFile(file);
  };

  const refreshRefInputs = useCallback(async () => {
    try {
      const res = await invoke("bvc.review.inputs");
      if (res) setRefInputs(res);
    } catch { /* review inputs optional */ }
  }, [invoke]);
  useEffect(() => { void refreshRefInputs(); }, [refreshRefInputs, schDoc?.file?.parsedAt, boardDoc?.file?.parsedAt]);

  const uploadRef = async (kind: "orcad" | "allegro", file: File | undefined) => {
    if (!file) return;
    setError("");
    try {
      const base64 = await base64Of(file);
      await invoke("bvc.importRef", { kind, name: file.name, base64 });
      await refreshRefInputs();
    } catch (err) { setError(String((err as Error)?.message || err)); }
  };

  const status = doc
    ? (doc.format === "brd"
      ? `${doc.board.parts.length} 器件 · ${doc.stats.traces} 铜线 · ${doc.stats.vias} 过孔 · ${doc.stats.pours} 铺铜 · ${doc.stats.nets} 网络 · ${doc.stats.layers} 层`
      : `${doc.stats.pages} 页 · ${doc.stats.parts} 器件 · ${doc.stats.wires} 连线 · ${doc.stats.symbols} 符号`)
    : "";

  return (
    <div className="bvc" onDragOver={(e) => { if (isCanvas) e.preventDefault(); }} onDrop={onDrop}>
      <input ref={fileRef} type="file" accept=".brd,.dsn,.dcn,.sch,.SCH.DSN,.SCH.DCN,application/octet-stream" style={{ display: "none" }} onChange={onFile} />
      <input ref={orcadRef} type="file" accept=".net,.txt,.csv,.tsv,.xlsx,.xlsm,.json,.rpt,.log" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadRef("orcad", f); }} />
      <input ref={allegroRef} type="file" accept=".net,.txt,.csv,.tsv,.xlsx,.xlsm,.json,.rpt,.log" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadRef("allegro", f); }} />
      <div className="bvc-bar">
        <div className="bvc-history">
          <button className="icon-btn" onClick={goBack} disabled={!hist.length} title="回退到上一个选中项" aria-label="回退"><ChevronLeftIcon size={14} /></button>
          <button className="icon-btn" onClick={goForward} disabled={!future.length} title="前进到下一个选中项" aria-label="前进"><ChevronRightIcon size={14} /></button>
        </div>
        <span className="bvc-sep" />
        <Segmented
          ariaLabel="检查与查看"
          value={active}
          onChange={(id) => switchActive(id as ActiveTab)}
          items={[
            { id: "checklist", label: "CheckList" },
            { id: "lld", label: "LLD" },
            { id: "schematic", label: "SCH" },
            { id: "board", label: "BRD" },
            { id: "result", label: "结果" },
          ]}
        />
        {active === "schematic" && pages.length > 0 && (
          <select className="bvc-select" value={pageId} onChange={(e) => switchPage(e.target.value)} aria-label="选择原理图页面" title="选择页面">
            {pages.map((p) => <option key={p.id} value={p.id}>{p.page || p.view}</option>)}
          </select>
        )}

        <span className="spacer" />
        {isCanvas && !sideOpen && (
          <button className="icon-btn" onClick={() => setSideOpen(true)} title="展开侧栏" aria-label="展开侧栏"><PanelExpandIcon size={14} /></button>
        )}
        {isCanvas && (
          <div className="bvc-zoom">
            <button className="icon-btn" onClick={() => zoomBy(1 / 1.25)} title="缩小 (-)" aria-label="缩小"><MinusIcon size={14} /></button>
            <span className="bvc-zoom-val">{Math.round(view.zoom * 100)}%</span>
            <button className="icon-btn" onClick={() => zoomBy(1.25)} title="放大 (+)" aria-label="放大"><PlusIcon size={14} /></button>
            <button className="bvc-textbtn" onClick={fit} title="适应窗口 (F)" aria-label="适应窗口">适应</button>
          </div>
        )}
        <button className="btn tiny primary" onClick={pickFile} disabled={loading} title="打开 .brd / .DSN / .SCH.DCN 文件">
          <FolderOpenIcon size={13} />打开
        </button>
        {doc && isCanvas && <button className="btn tiny" onClick={toContext} title="把当前文件与选中项带入对话">带入对话</button>}
      </div>

      {loading && <div className="bvc-note">正在解析（Rust WASM）…</div>}
      {error && <div className="bvc-error" role="status">{error}</div>}

      {isReviewView ? (
        <ReviewPanel
          invoke={invoke}
          schDoc={schDoc}
          brdDoc={boardDoc}
          controlledStep={active === "lld" ? "LLD" : "CHECKLIST"}
          controlledView={active === "result" ? "result" : "input"}
          hideSteps
          onViewChange={(next) => switchActive(next === "result" ? "result" : "checklist")}
          onGoTab={(tab) => switchActive(tab)}
          onLocate={(f) => locateFinding(f)}
        />
      ) : empty ? (
        <div className="bvc-empty">
          <EmptyState
            compact
            mark="◇"
            title={active === "schematic" ? "打开 OrCAD 原理图" : "打开 Allegro 版图"}
            desc={active === "schematic"
              ? "支持 .DSN / .SCH.DCN（OLE2 Capture 原理图），本地 Rust 解析。"
              : "支持 Allegro 16.x/17.x .brd（器件 / 焊盘 / 铜线 / 过孔 / 铺铜 / 板框），本地 Rust 解析。"}
            action={
              <button className="btn tiny primary" onClick={pickFile} disabled={loading}>
                <FolderOpenIcon size={13} />{active === "schematic" ? "选择 .DSN / .SCH.DCN" : "选择 .brd"}
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className={`bvc-main${sideOpen ? "" : " side-closed"}`}>
            {sideOpen && <aside className="bvc-side">
              <div className="bvc-side-top">
                <div className="bvc-search">
                  <SearchIcon size={13} />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索网络 / 器件" aria-label="搜索网络或器件" spellCheck={false} />
                </div>
                <button className="icon-btn" onClick={() => setSideOpen(false)} title="收起侧栏" aria-label="收起侧栏"><PanelCollapseIcon size={14} /></button>
              </div>
              <Segmented ariaLabel="列表类型" value={listMode} onChange={(id) => setListMode(id as ListMode)} items={listModes} />
              <div className="bvc-list">
                {listItems.length ? listItems.map((item) => (
                  <button
                    key={item.key}
                    className={`bvc-row${activeKey === item.key ? " on" : ""}`}
                    onClick={() => clickRow(item.key)}
                    title={item.key}
                    draggable={false}
                  >
                    <span className="name">{item.key}</span>
                    <span className="tagline">{item.sub}</span>
                  </button>
                )) : <div className="bvc-note">没有匹配项</div>}
              </div>
              {active === "board" && boardDoc && (
                <>
                  <div className="bvc-layers">
                    <b>图层</b>
                    {boardDoc.board.layers.map((l, i) => {
                      const off = hiddenLayers.has(l);
                      const palette = ["--red", "--blue", "--green", "--amber", "--purple", "--fg-2"];
                      const col = cssVar(palette[i % palette.length], "#888");
                      return (
                        <button
                          key={l}
                          className={`bvc-chip${off ? " off" : ""}`}
                          onClick={() => setHiddenLayers((prev) => {
                            const next = new Set(prev);
                            if (next.has(l)) next.delete(l); else next.add(l);
                            return next;
                          })}
                          title={`切换图层 ${l}（${i === 0 ? "顶层" : i === boardDoc.board.layers.length - 1 ? "底层" : `内层 ${i}`}）`}
                        >
                          <i style={{ color: col }} />{i === 0 ? "Top" : i === boardDoc.board.layers.length - 1 ? "Bot" : `L${l}`}
                        </button>
                      );
                    })}
                  </div>
                  <div className="bvc-layers">
                    <b>侧面</b>
                    {(["all", "top", "bottom"] as const).map((side) => (
                      <button key={side} className={`bvc-chip${sideFilter === side ? "" : " off"}`} onClick={() => setSideFilter(side)} title={side === "all" ? "双面" : side === "top" ? "正面" : "背面"}>
                        {side === "all" ? "双面" : side === "top" ? "正" : "背"}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="bvc-ref-card">
                <div className="bvc-ref-head">
                  <b>{active === "schematic" ? "OrCAD 参考" : "Allegro 参考"}</b>
                  <span className={(active === "schematic" ? refInputs.orcad?.name : refInputs.allegro?.name) ? "on" : ""}>
                    {(active === "schematic" ? refInputs.orcad?.name : refInputs.allegro?.name) ? "已导入" : "未导入"}
                  </span>
                </div>
                <span className="bvc-ref-name" title={active === "schematic" ? refInputs.orcad?.name || "" : refInputs.allegro?.name || ""}>
                  {active === "schematic" ? (refInputs.orcad?.name || "SCH 阶段验收 oracle（网表 / CSV / XLSX）") : (refInputs.allegro?.name || "BRD 阶段验收 oracle（网表 / Placement）")}
                </span>
                <button className="btn tiny" onClick={() => (active === "schematic" ? orcadRef.current : allegroRef.current)?.click()}>
                  {(active === "schematic" ? refInputs.orcad?.name : refInputs.allegro?.name) ? "更换参考…" : "选择参考…"}
                </button>
              </div>
            </aside>}
            <div className="bvc-canvas-wrap">
              <div className="bvc-stage" ref={stageRef}>
                <canvas
                  ref={canvasRef}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={() => { dragRef.current = null; }}
                  onDoubleClick={fit}
                  title="拖拽平移 · 滚轮缩放 · 点击选网络/器件"
                />
                <div className="bvc-stage-hint">{selectedNet ? `网络 ${netLabel(selectedNet)} · 滚轮放大看标注` : selectedPart ? `器件 ${selectedPart}` : denseHint(active, doc, view.zoom)}</div>
              </div>
              <div className="bvc-status">
                <span className="sel"><b title={doc?.file?.name || ""}>{doc?.file?.name || "—"}</b> · {doc?.format === "dsn" ? "OrCAD 原理图" : "Allegro 版图"} · {status}</span>
                {doc && <span>· {fmtBytes(doc.file.bytes)}</span>}
                {(selectedNet || selectedPart) && (
                  <>
                    <span className="sel">选中：{selectedNet ? `网络 ${netLabel(selectedNet)}` : `器件 ${selectedPart}`}</span>
                    <button className="icon-btn" onClick={() => { setSelectedNet(""); setSelectedPart(""); }} title="清除选中" aria-label="清除选中"><XIcon size={12} /></button>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
