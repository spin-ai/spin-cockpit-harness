import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TIcon, WInput, WSpin } from "./ui";
import { EmptyState } from "../EmptyState";
import { PAGE_TYPES, TYPE_LABEL, metaOf, wikiLinkHtml, stripDuplicateLeadingTitle, pageStatusLabel, slugify, type WikiMeta, type WikiPageFull, type WikiPageSummary, type PageType } from "./wikiShared";

type Act = (type: string, payload?: unknown) => Promise<any>;
type Issue = { id: string; pageId: string; title: string; issue_type: string; description: string; reported_by: string };
type GNode = { id: string; title: string; kind: string; links: number };
type GEdge = { source: string; target: string; kind: string };
type Point = { x: number; y: number };

const DETAIL_LABELS = ["概览", "1 层", "2 层", "全部"];
const EDGE_COLOR = "var(--border-strong)";
const HL_COLOR = "var(--fg-2)";
const TYPE_COLOR_VAR: Record<PageType, string> = {
  summary: "var(--blue)",
  entity: "var(--green)",
  concept: "var(--amber)",
  synthesis: "var(--purple)",
  comparison: "var(--red)",
};
const typeColor = (type: PageType) => TYPE_COLOR_VAR[type] || "var(--faint)";
const radiusOf = (links: number) => Math.max(5, Math.min(20, 4 + Math.sqrt(Math.max(0, links)) * 1.8));

function hashAngle(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 360) * Math.PI / 180;
}

function shortLabel(title: string, max = 16) {
  const clean = String(title || "").replace(/\s*-\s*Summary$/i, "").replace(/\.(pdf|docx?|pptx?|xlsx?|csv|md|txt|html?)$/i, "");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

type SimNode = { id: string; x: number; y: number; vx: number; vy: number; links: number; pinned: boolean; stationary: boolean };
type SimEdge = { a: string; b: string; degree: number };

/** One force-layout step, matching WeKnora's live graph feel. */
function stepGraphSimulation(nodes: Map<string, SimNode>, edges: SimEdge[], centers: Map<string, Point>, alpha: number, width: number, height: number) {
  const list = [...nodes.values()];
  const fixed = (n: SimNode) => n.pinned || n.stationary;
  const reach = 320;
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      if (fixed(a) && fixed(b)) continue;
      let dx = a.x - b.x, dy = a.y - b.y;
      let d = Math.hypot(dx, dy);
      if (d > reach) continue;
      if (d < 0.001) { dx = 1; dy = 0; d = 1; }
      const force = 12000 * alpha / Math.max(d * d, 100);
      const fx = dx / d * force, fy = dy / d * force;
      if (!fixed(a)) { a.vx += fx; a.vy += fy; }
      if (!fixed(b)) { b.vx -= fx; b.vy -= fy; }
    }
  }
  for (const edge of edges) {
    const a = nodes.get(edge.a), b = nodes.get(edge.b);
    if (!a || !b || (fixed(a) && fixed(b))) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const force = (d - 140) * 0.003 * alpha / Math.sqrt(edge.degree);
    if (!fixed(a)) { a.vx += dx / d * force; a.vy += dy / d * force; }
    if (!fixed(b)) { b.vx -= dx / d * force; b.vy -= dy / d * force; }
  }
  for (const n of list) {
    if (fixed(n)) continue;
    n.vx *= 0.6; n.vy *= 0.6;
    const speed = Math.hypot(n.vx, n.vy);
    if (speed > 20) { n.vx *= 20 / speed; n.vy *= 20 / speed; }
    n.x += n.vx; n.y += n.vy;
  }
  for (let pass = 0; pass < 3; pass++) {
    const sorted = [...list].sort((a, b) => a.x - b.x);
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i]!;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j]!;
        if (b.x - a.x > 64) break;
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const minimum = radiusOf(a.links) + radiusOf(b.links) + 16;
        if (d >= minimum || (fixed(a) && fixed(b))) continue;
        if (d < 0.001) { dx = 1; dy = 0; d = 1; }
        const shift = (minimum - d) / (fixed(a) || fixed(b) ? 1 : 2);
        if (!fixed(a)) { a.x -= dx / d * shift; a.y -= dy / d * shift; }
        if (!fixed(b)) { b.x += dx / d * shift; b.y += dy / d * shift; }
      }
    }
  }
  const groups = new Map<Point, SimNode[]>();
  for (const n of list) {
    if (n.stationary) continue;
    const center = centers.get(n.id);
    if (!center) continue;
    const group = groups.get(center) ?? [];
    group.push(n); groups.set(center, group);
  }
  for (const [center, group] of groups) {
    if (group.some(fixed)) continue;
    const dx = (center.x - group.reduce((sum, n) => sum + n.x, 0) / group.length) * 0.03 * alpha;
    const dy = (center.y - group.reduce((sum, n) => sum + n.y, 0) / group.length) * 0.03 * alpha;
    for (const n of group) { n.x += dx; n.y += dy; }
  }
  for (const n of list) {
    n.x = Math.max(32, Math.min(width - 32, n.x));
    n.y = Math.max(32, Math.min(height - 32, n.y));
  }
}

/** Lay out connected components separately; unlinked pages go to a shelf at the bottom. */
function computeGraphLayout(nodes: GNode[], edges: GEdge[], width: number, height: number) {
  const W = Math.max(360, Math.round(width || 900));
  const H = Math.max(300, Math.round(height || 560));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adjacency = new Map<string, Set<string>>();
  for (const n of nodes) adjacency.set(n.id, new Set());
  for (const e of edges) {
    if (e.source === e.target || !byId.has(e.source) || !byId.has(e.target)) continue;
    adjacency.get(e.source)!.add(e.target);
    adjacency.get(e.target)!.add(e.source);
  }
  const visited = new Set<string>();
  const linked: string[][] = [];
  const unlinked: string[] = [];
  for (const n of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (visited.has(n.id)) continue;
    visited.add(n.id);
    if (!adjacency.get(n.id)!.size) { unlinked.push(n.id); continue; }
    const comp = [n.id];
    for (let i = 0; i < comp.length; i++) {
      for (const nb of adjacency.get(comp[i]!)!) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        comp.push(nb);
      }
    }
    linked.push(comp);
  }
  linked.sort((a, b) => b.length - a.length);

  const pos = new Map<string, Point>();
  const shelfCols = Math.max(3, Math.min(8, Math.floor(W / 150)));
  const shelfRows = unlinked.length ? Math.ceil(unlinked.length / shelfCols) : 0;
  const shelfH = unlinked.length ? Math.min(H * 0.32, shelfRows * 84 + 52) : 0;
  const mainH = H - shelfH;

  // Layout each connected component in its own local box, then pack those
  // boxes into centered rows. Small pairs/groups stay close together instead
  // of floating in equal-sized grid cells.
  const localBoxes: { ids: string[]; w: number; h: number; pts: Point[] }[] = [];
  for (const comp of linked) {
    const n = comp.length;
    const boxW = n <= 2 ? 220 : Math.max(260, Math.min(W - 100, Math.sqrt(n) * 310));
    const boxH = n <= 2 ? 120 : Math.max(190, Math.min(Math.max(190, mainH - 90), Math.sqrt(n) * 200));
    const padX = n <= 2 ? 40 : 70, padY = n <= 2 ? 38 : 58;
    const bx0 = padX, bx1 = boxW - padX, by0 = padY, by1 = boxH - padY;
    const cx = boxW / 2, cy = boxH / 2;
    const xs: number[] = [], ys: number[] = [];
    comp.forEach((id, i) => {
      if (n === 2) {
        xs.push(cx + (i === 0 ? -58 : 58));
        ys.push(cy + (i === 0 ? -10 : 12));
      } else {
        const angle = hashAngle(id) + (i / n) * Math.PI * 2;
        xs.push(cx + Math.cos(angle) * (bx1 - bx0) * 0.42 * (0.88 + (i % 3) * 0.06));
        ys.push(cy + Math.sin(angle) * (by1 - by0) * 0.42 * (0.88 + (i % 3) * 0.06));
      }
    });
    const index = new Map(comp.map((id, i) => [id, i]));
    const compEdges: [number, number][] = [];
    for (const e of edges) {
      const a = index.get(e.source), b = index.get(e.target);
      if (a != null && b != null && a !== b) compEdges.push([a, b]);
    }
    if (n > 2) {
      const area = Math.max(1, (bx1 - bx0) * (by1 - by0));
      const k = Math.max(90, Math.sqrt(area / n) * 0.9);
      const iterations = n > 90 ? 8 : 12;
      let temp = Math.min(bx1 - bx0, by1 - by0) * 0.24;
      for (let it = 0; it < iterations; it++) {
        const fx = new Array(n).fill(0), fy = new Array(n).fill(0);
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            let dx = xs[i] - xs[j], dy = ys[i] - ys[j];
            let d = Math.sqrt(dx * dx + dy * dy);
            if (d < 0.5) { dx = (i - j) * 0.3 + 0.2; dy = 0.2; d = Math.sqrt(dx * dx + dy * dy); }
            const force = (k * k) / d * 1.08;
            fx[i] += (dx / d) * force; fy[i] += (dy / d) * force;
            fx[j] -= (dx / d) * force; fy[j] -= (dy / d) * force;
          }
        }
        for (const [a, b] of compEdges) {
          const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const force = (d * d) / k * 0.9;
          fx[a] += (dx / d) * force; fy[a] += (dy / d) * force;
          fx[b] -= (dx / d) * force; fy[b] -= (dy / d) * force;
        }
        for (let i = 0; i < n; i++) {
          fx[i] += (cx - xs[i]) * 0.022;
          fy[i] += (cy - ys[i]) * 0.022;
          const len = Math.sqrt(fx[i] * fx[i] + fy[i] * fy[i]) || 1;
          const step = Math.min(len, temp);
          xs[i] = Math.max(bx0, Math.min(bx1, xs[i] + (fx[i] / len) * step));
          ys[i] = Math.max(by0, Math.min(by1, ys[i] + (fy[i] / len) * step));
        }
        temp *= 0.965;
      }
    }
    localBoxes.push({ ids: comp, w: boxW, h: boxH, pts: comp.map((_, i) => ({ x: xs[i], y: ys[i] })) });
  }
  // Pack in centered rows.
  const gapX = 48, gapY = 36;
  const rows: typeof localBoxes[] = [];
  let row: typeof localBoxes = [], rowW = 0;
  const maxRowW = Math.max(240, W - 80);
  for (const box of localBoxes) {
    if (row.length && rowW + gapX + box.w > maxRowW) {
      rows.push(row); row = []; rowW = 0;
    }
    row.push(box); rowW += (row.length > 1 ? gapX : 0) + box.w;
  }
  if (row.length) rows.push(row);
  const totalH = rows.reduce((sum, r) => sum + Math.max(...r.map((b) => b.h)), 0) + Math.max(0, rows.length - 1) * gapY;
  let yCursor = Math.max(28, (mainH - totalH) / 2);
  for (const r of rows) {
    const rH = Math.max(...r.map((b) => b.h));
    const rW = r.reduce((sum, b) => sum + b.w, 0) + (r.length - 1) * gapX;
    let xCursor = Math.max(24, (W - rW) / 2);
    for (const box of r) {
      box.ids.forEach((id, i) => {
        pos.set(id, { x: xCursor + box.pts[i].x, y: yCursor + (rH - box.h) / 2 + box.pts[i].y });
      });
      xCursor += box.w + gapX;
    }
    yCursor += rH + gapY;
  }

  // Unlinked shelf: deterministic grid below the linked graph.
  if (unlinked.length) {
    const top = H - shelfH;
    const cellW = W / shelfCols;
    unlinked.forEach((id, i) => {
      const col = i % shelfCols;
      const row = Math.floor(i / shelfCols);
      pos.set(id, { x: cellW * (col + 0.5), y: top + 60 + row * 84 });
    });
  }

  return { pos, shelf: unlinked.length ? { top: H - shelfH, count: unlinked.length } : null, width: W, height: H };
}

export function WeKnoraGraph({ act, pages, meta, issues, focusRequest, onEgoBack, onViewInBrowser }: {
  act: Act;
  pages: WikiPageSummary[];
  meta: Record<string, WikiMeta>;
  issues: Issue[];
  focusRequest: { slug: string; n: number } | null;
  onEgoBack?: () => void;
  onViewInBrowser?: (id: string) => void;
}) {
  const invoke = useCallback((method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: "ai.cockpit.notes", method, args }), [act]);
  const [rawNodes, setRawNodes] = useState<GNode[]>([]);
  const [rawEdges, setRawEdges] = useState<GEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterTypes, setFilterTypes] = useState<Set<string>>(new Set(PAGE_TYPES.map((t) => t.id)));
  const [showUnlinked, setShowUnlinked] = useState(true);
  const [showArrows, setShowArrows] = useState(true);
  const [mode, setMode] = useState<"overview" | "ego">("overview");
  const [centerId, setCenterId] = useState<string>("");
  const [egoDepth, setEgoDepth] = useState(1);
  const [detail, setDetail] = useState(3);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [globalOpen, setGlobalOpen] = useState(false);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [drawerPage, setDrawerPage] = useState<WikiPageFull | null>(null);
  const [drawerPageLoading, setDrawerPageLoading] = useState(false);
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
  const [positions, setPositions] = useState<Map<string, Point>>(() => new Map());
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const nodeDragRef = useRef<{ id: string; pointerId: number; startX: number; startY: number; offsetX: number; offsetY: number; moved: boolean } | null>(null);
  const suppressNodeClickRef = useRef(false);
  const simRef = useRef<Map<string, SimNode>>(new Map());
  const kickSimRef = useRef<((startAlpha?: number) => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const rootRef = useRef<SVGGElement>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await invoke("wiki.graph");
      const nodes: GNode[] = Array.isArray(res?.nodes) ? res.nodes : [];
      const edges: GEdge[] = Array.isArray(res?.edges) ? res.edges : [];
      setRawNodes(nodes.filter((n) => n.kind === "page"));
      setRawEdges(edges);
    } catch (e) { setError(String((e as Error)?.message || e)); } finally { setLoading(false); }
  }, [invoke]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = el.clientWidth || 900, h = el.clientHeight || 560;
      setSize((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2 ? { w, h } : prev));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading]);

  const allowedIds = useMemo(() => new Set(pages.map((p) => p.id)), [pages]);
  const nodes = useMemo(() => rawNodes.filter((n) => allowedIds.has(n.id) || pages.some((p) => p.slug === n.id)).map((n) => ({ ...n, links: n.links || 0 })), [rawNodes, allowedIds, pages]);
  const pageIds = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const edges = useMemo(() => rawEdges.filter((e) => pageIds.has(e.source) && pageIds.has(e.target)), [rawEdges, pageIds]);
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const nodeType = useCallback((node: GNode): PageType => {
    const p = pages.find((x) => x.id === node.id || x.title.toLowerCase() === node.title.toLowerCase());
    return p ? metaOf(p, meta).type : "entity";
  }, [pages, meta]);
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const n of nodes) map.set(n.id, new Set());
    for (const e of edges) { map.get(e.source)?.add(e.target); map.get(e.target)?.add(e.source); }
    return map;
  }, [nodes, edges]);

  const unlinked = useMemo(() => new Set(nodes.filter((n) => !edges.some((e) => e.source === n.id || e.target === n.id)).map((n) => n.id)), [nodes, edges]);

  const visibleIds = useMemo(() => {
    let keep = new Set<string>();
    for (const n of nodes) {
      if (!filterTypes.has(nodeType(n))) continue;
      if (!showUnlinked && unlinked.has(n.id)) continue;
      keep.add(n.id);
    }
    if (mode === "ego" && centerId && keep.has(centerId)) {
      let frontier = new Set([centerId]);
      const seen = new Set([centerId]);
      for (let depth = 0; depth < egoDepth; depth++) {
        const next = new Set<string>();
        for (const id of frontier) for (const nb of adjacency.get(id) || []) if (keep.has(nb) && !seen.has(nb)) { seen.add(nb); next.add(nb); }
        frontier = next;
        if (!frontier.size) break;
      }
      keep = seen;
    } else if (mode === "overview" && detail < 3) {
      const ranked = [...nodes].filter((n) => keep.has(n.id)).sort((a, b) => b.links - a.links);
      const seeds = new Set(ranked.slice(0, detail === 0 ? 12 : 18).map((n) => n.id));
      if (detail >= 1) {
        let frontier = new Set(seeds);
        const seen = new Set(seeds);
        const hops = detail === 1 ? 1 : 2;
        for (let d = 0; d < hops; d++) {
          const next = new Set<string>();
          for (const id of frontier) for (const nb of adjacency.get(id) || []) if (keep.has(nb) && !seen.has(nb)) { seen.add(nb); next.add(nb); }
          frontier = next;
        }
        keep = seen;
      } else keep = seeds;
    }
    return keep;
  }, [nodes, edges, filterTypes, showUnlinked, unlinked, mode, centerId, egoDepth, detail, adjacency, nodeType]);

  const visibleNodes = useMemo(() => nodes.filter((n) => visibleIds.has(n.id)), [nodes, visibleIds]);
  const visibleEdges = useMemo(() => edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target)), [edges, visibleIds]);

  const layout = useMemo(() => computeGraphLayout(visibleNodes, visibleEdges, size.w, size.h), [visibleNodes, visibleEdges, size.w, size.h]);
  useEffect(() => { setView({ scale: 1, tx: 0, ty: 0 }); }, [layout.width, layout.height, mode]);

  /* Live force simulation + preserved positions for filters / ego mode. */
  useEffect(() => {
    const initial = new Map<string, Point>();
    const simNodes = new Map<string, SimNode>();
    for (const n of visibleNodes) {
      const p = layout.pos.get(n.id);
      if (!p) continue;
      initial.set(n.id, p);
      simNodes.set(n.id, { id: n.id, x: p.x, y: p.y, vx: 0, vy: 0, links: n.links, pinned: false, stationary: unlinked.has(n.id) });
    }
    const pairs = new Set<string>();
    const simEdges: SimEdge[] = [];
    const neighborIds = new Map<string, string[]>();
    for (const n of visibleNodes) neighborIds.set(n.id, []);
    for (const e of visibleEdges) {
      if (e.source === e.target || !simNodes.has(e.source) || !simNodes.has(e.target)) continue;
      const key = [e.source, e.target].sort().join("↔");
      if (pairs.has(key)) continue;
      pairs.add(key);
      const degree = Math.min(adjacency.get(e.source)?.size || 1, adjacency.get(e.target)?.size || 1);
      simEdges.push({ a: e.source, b: e.target, degree });
      neighborIds.get(e.source)!.push(e.target);
      neighborIds.get(e.target)!.push(e.source);
    }
    // Keep each connected component around its starting centroid.
    const centers = new Map<string, Point>();
    const seen = new Set<string>();
    for (const n of simNodes.values()) {
      if (n.stationary || seen.has(n.id)) continue;
      const ids = [n.id];
      seen.add(n.id);
      for (let i = 0; i < ids.length; i++) {
        for (const nb of neighborIds.get(ids[i]!) || []) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          ids.push(nb);
        }
      }
      const center = {
        x: ids.reduce((sum, id) => sum + (simNodes.get(id)?.x || 0), 0) / ids.length,
        y: ids.reduce((sum, id) => sum + (simNodes.get(id)?.y || 0), 0) / ids.length,
      };
      for (const id of ids) centers.set(id, center);
    }
    simRef.current = simNodes;
    setPositions(initial);
    if (!simNodes.size) {
      kickSimRef.current = null;
      return;
    }
    let raf = 0;
    let alpha = 0.9;
    const frame = () => {
      if (alpha <= 0.02) { raf = 0; return; }
      stepGraphSimulation(simNodes, simEdges, centers, alpha, layout.width, layout.height);
      const next = new Map<string, Point>();
      for (const n of simNodes.values()) next.set(n.id, { x: n.x, y: n.y });
      setPositions(next);
      alpha *= 0.982;
      raf = alpha > 0.02 ? requestAnimationFrame(frame) : 0;
    };
    const kick = (startAlpha = 0.45) => {
      alpha = Math.max(alpha, startAlpha);
      if (!raf) raf = requestAnimationFrame(frame);
    };
    kickSimRef.current = kick;
    raf = requestAnimationFrame(frame);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      kickSimRef.current = null;
      simRef.current = new Map();
    };
  }, [layout, visibleNodes, visibleEdges, adjacency, unlinked]);

  /* focus request from wiki */
  useEffect(() => {
    if (!focusRequest?.slug) return;
    const target = nodes.find((n) => n.id === focusRequest.slug || n.title === focusRequest.slug || n.id === pages.find((p) => p.slug === focusRequest.slug)?.id)
      || nodes.find((n) => n.title.toLowerCase() === focusRequest.slug.toLowerCase());
    if (target) {
      setMode("ego"); setCenterId(target.id); setEgoDepth(1); setDrawerId(target.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.n, nodes.length]);

  const openDrawer = useCallback(async (id: string) => {
    setDrawerId(id);
    const node = nodeById.get(id);
    if (!node) return;
    const summary = pages.find((p) => p.id === id || p.title.toLowerCase() === node.title.toLowerCase());
    setDrawerPageLoading(true);
    try {
      const p = await invoke("wiki.getPage", { id: summary?.id || id });
      setDrawerPage(p || { id, slug: slugify(node.title), title: node.title, summary: "", status: "draft", updatedAt: 0, content: "" });
    } catch {
      setDrawerPage({ id, slug: slugify(node.title), title: node.title, summary: "", status: "draft", updatedAt: 0, content: "" });
    } finally { setDrawerPageLoading(false); }
  }, [invoke, nodeById, pages]);

  const enterEgo = (id: string) => { setMode("ego"); setCenterId(id); setEgoDepth(1); };
  const exitEgo = useCallback(() => { setMode("overview"); setCenterId(""); setEgoDepth(1); onEgoBack?.(); }, [onEgoBack]);
  const fitView = () => setView({ scale: 1, tx: 0, ty: 0 });

  useEffect(() => {
    if (!globalOpen && !drawerId && mode !== "ego") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (globalOpen) { setGlobalOpen(false); return; }
      if (drawerId) { setDrawerId(null); return; }
      if (mode === "ego") exitEgo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [globalOpen, drawerId, mode, exitEgo]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = svgRef.current?.getBoundingClientRect();
    const px = rect ? e.clientX - rect.left : e.clientX;
    const py = rect ? e.clientY - rect.top : e.clientY;
    setView((v) => {
      const next = Math.max(0.35, Math.min(4, v.scale * Math.exp(-e.deltaY * 0.0015)));
      const k = next / v.scale;
      return { scale: next, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
    });
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as Element).closest(".wk-g-node")) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
    setDragging(true);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    setView((v) => ({ ...v, tx: drag.current!.tx + (e.clientX - drag.current!.x), ty: drag.current!.ty + (e.clientY - drag.current!.y) }));
  };
  const onPointerUp = () => { drag.current = null; setDragging(false); };

  const toWorld = (clientX: number, clientY: number) => {
    const ctm = rootRef.current?.getScreenCTM();
    if (!ctm) return null;
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  };
  const onNodePointerDown = (e: React.PointerEvent<SVGGElement>, id: string) => {
    if (e.button !== 0) return;
    const node = simRef.current.get(id);
    const p = toWorld(e.clientX, e.clientY);
    if (!node || !p) return;
    e.stopPropagation();
    node.pinned = true;
    node.vx = 0; node.vy = 0;
    nodeDragRef.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, offsetX: node.x - p.x, offsetY: node.y - p.y, moved: false };
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
  };
  const onNodePointerMove = (e: React.PointerEvent<SVGGElement>, id: string) => {
    const d = nodeDragRef.current;
    if (!d || d.id !== id) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 3) d.moved = true;
    if (!d.moved) return;
    e.stopPropagation();
    const p = toWorld(e.clientX, e.clientY);
    const node = simRef.current.get(id);
    if (!p || !node) return;
    node.vx = 0; node.vy = 0;
    node.x = Math.max(32, Math.min(layout.width - 32, p.x + d.offsetX));
    node.y = Math.max(32, Math.min(layout.height - 32, p.y + d.offsetY));
    setPositions((prev) => {
      const next = new Map(prev);
      next.set(id, { x: node.x, y: node.y });
      return next;
    });
  };
  const onNodePointerUp = (e: React.PointerEvent<SVGGElement>, id: string) => {
    const d = nodeDragRef.current;
    if (!d || d.id !== id) return;
    e.stopPropagation();
    const node = simRef.current.get(id);
    if (d.moved) {
      suppressNodeClickRef.current = true;
      window.setTimeout(() => { suppressNodeClickRef.current = false; }, 0);
      kickSimRef.current?.(0.35);
    } else if (node) {
      node.pinned = false;
    }
    nodeDragRef.current = null;
    try { e.currentTarget.releasePointerCapture?.(d.pointerId); } catch { /* ignore */ }
  };

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return nodes.slice(0, 12);
    return nodes.filter((n) => n.title.toLowerCase().includes(q)).slice(0, 20);
  }, [search, nodes]);

  const drawerNode = drawerId ? nodeById.get(drawerId) : null;
  const drawerType = drawerNode ? nodeType(drawerNode) : "entity";
  const resolveTarget = (target: string) => {
    const p = pages.find((x) => x.title.toLowerCase() === target.toLowerCase() || x.slug === slugify(target));
    return p?.id || slugify(target);
  };
  const drawerHtml = useMemo(() => drawerPage ? wikiLinkHtml(stripDuplicateLeadingTitle(drawerPage.content || "", drawerPage.title), resolveTarget) : "", [drawerPage, pages]);
  const neighborIds = drawerNode ? [...(adjacency.get(drawerNode.id) || [])] : [];
  const neighborsVisible = neighborIds.filter((id) => visibleIds.has(id)).length;
  const drawerNeighborNote = neighborIds.length === 0
    ? "无关联页面"
    : neighborsVisible < neighborIds.length
      ? `还有 ${neighborIds.length - neighborsVisible} 个邻居未显示`
      : "";
  const drawerOpen = Boolean(drawerId && drawerNode);

  const highlightId = hoverId || drawerId || (mode === "ego" ? centerId : null);
  const highlightedNeighbors = useMemo(() => {
    if (!highlightId) return null;
    const set = new Set<string>([highlightId, ...(adjacency.get(highlightId) || [])]);
    return set;
  }, [highlightId, adjacency]);

  const visibleLabels = useMemo(() => {
    const boxes: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const order = [...visibleNodes].sort((a, b) => {
      if (a.id === highlightId) return -1;
      if (b.id === highlightId) return 1;
      return b.links - a.links;
    });
    const keep = new Set<string>();
    for (const node of order) {
      if (node.id === highlightId) { keep.add(node.id); continue; }
      const p = positions.get(node.id) || layout.pos.get(node.id);
      if (!p) continue;
      const r = radiusOf(node.links);
      const w = Math.min(shortLabel(node.title).length, 16) * 12 + 12;
      const box = { x1: p.x - w / 2, y1: p.y + r + 2, x2: p.x + w / 2, y2: p.y + r + 22 };
      if (boxes.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) continue;
      boxes.push(box);
      keep.add(node.id);
    }
    return keep;
  }, [visibleNodes, positions, layout, highlightId]);

  const empty = !loading && nodes.length === 0;
  const graphControlsVisible = !loading && (nodes.length > 0 || rawNodes.length > 0);

  // Edge geometry follows live node positions.
  const edgeLines = useMemo(() => {
    const out: { key: string; source: string; target: string; x1: number; y1: number; x2: number; y2: number }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < visibleEdges.length; i++) {
      const e = visibleEdges[i];
      const a = positions.get(e.source) || layout.pos.get(e.source), b = positions.get(e.target) || layout.pos.get(e.target);
      if (!a || !b) continue;
      const key = [e.source, e.target].sort().join("↔");
      if (seen.has(key)) continue;
      seen.add(key);
      const na = nodeById.get(e.source), nb = nodeById.get(e.target);
      const ra = radiusOf(na?.links || 0) + 2, rb = radiusOf(nb?.links || 0) + 5;
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      out.push({
        key: `${key}-${i}`, source: e.source, target: e.target,
        x1: a.x + (dx / len) * ra, y1: a.y + (dy / len) * ra,
        x2: b.x - (dx / len) * rb, y2: b.y - (dy / len) * rb,
      });
    }
    return out;
  }, [visibleEdges, positions, layout, nodeById]);

  return (
    <div className="wiki-graph">
      <div ref={canvasRef} className={`wiki-graph-canvas${dragging ? " is-panning" : ""}`}>
        {!loading && nodes.length > 0 && (
          <svg ref={svgRef} className="wk-g-svg" width="100%" height="100%" viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="xMidYMid meet"
            onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
            onDoubleClick={() => fitView()}>
            <defs>
              <marker id="wk-arrow" viewBox="0 0 10 6" refX="9" refY="3" markerWidth="7" markerHeight="5" orient="auto">
                <path d="M0,0 L10,3 L0,6 L2,3 Z" fill={EDGE_COLOR} />
              </marker>
              <marker id="wk-arrow-hl" viewBox="0 0 10 6" refX="9" refY="3" markerWidth="7" markerHeight="5" orient="auto">
                <path d="M0,0 L10,3 L0,6 L2,3 Z" fill={HL_COLOR} />
              </marker>
            </defs>
            <g ref={rootRef} transform={`translate(${view.tx} ${view.ty}) scale(${view.scale})`}>
              {layout.shelf && (
                <text x={20} y={layout.shelf.top + 24} fontSize={12} fill="var(--muted)" style={{ pointerEvents: "none" }}>
                  无关联页面
                </text>
              )}
              {edgeLines.map((line) => {
                const hl = highlightId ? (line.source === highlightId || line.target === highlightId) : false;
                const dim = Boolean(highlightId && !hl);
                return (
                  <line key={line.key} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2}
                    stroke={hl ? HL_COLOR : EDGE_COLOR}
                    strokeWidth={hl ? 1.4 : 0.8}
                    strokeOpacity={dim ? 0.08 : hl ? 0.9 : 0.42}
                    strokeLinecap="round"
                    markerEnd={showArrows ? (hl ? "url(#wk-arrow-hl)" : "url(#wk-arrow)") : undefined}
                    style={{ transition: "stroke .2s, stroke-width .2s, stroke-opacity .2s" }} />
                );
              })}
              {visibleNodes.map((node) => {
                const p = positions.get(node.id) || layout.pos.get(node.id);
                if (!p) return null;
                const type = nodeType(node);
                const color = typeColor(type);
                const r = radiusOf(node.links);
                const isCenter = mode === "ego" && centerId === node.id;
                const selected = drawerId === node.id;
                const dim = Boolean(highlightedNeighbors && !highlightedNeighbors.has(node.id));
                const labelVisible = visibleLabels.has(node.id) || selected || node.id === hoverId;
                return (
                  <g key={node.id} className={`wk-g-node${selected ? " is-selected" : ""}${isCenter ? " is-center" : ""}`}
                    transform={`translate(${p.x} ${p.y})`} opacity={dim ? 0.25 : 1}
                    onMouseEnter={() => setHoverId(node.id)} onMouseLeave={() => setHoverId((cur) => (cur === node.id ? null : cur))}
                    onPointerDown={(e) => onNodePointerDown(e, node.id)}
                    onPointerMove={(e) => onNodePointerMove(e, node.id)}
                    onPointerUp={(e) => onNodePointerUp(e, node.id)}
                    onPointerCancel={(e) => onNodePointerUp(e, node.id)}
                    onClick={(e) => { e.stopPropagation(); if (suppressNodeClickRef.current) return; void openDrawer(node.id); }}
                    onDoubleClick={(e) => { e.stopPropagation(); enterEgo(node.id); }}>
                    {isCenter && <circle r={r + 6} fill="none" stroke={color} strokeWidth="1" strokeDasharray="3 3" opacity=".7" pointerEvents="none" />}
                    {(selected || hoverId === node.id) && (
                      <circle r={r + 5} fill="none" stroke={color} strokeWidth="2" opacity={selected ? 1 : .55} pointerEvents="none" />
                    )}
                    <circle r={r} fill={color} stroke="var(--surface)" strokeWidth="2" />
                    {labelVisible && <text y={r + 15} textAnchor="middle" className="wk-g-label">{shortLabel(node.title)}</text>}
                    <title>{node.title} · {TYPE_LABEL[type]} · {node.links} 条连接</title>
                  </g>
                );
              })}
            </g>
          </svg>
        )}
      </div>

      {graphControlsVisible && <div className="graph-navigation-hint">拖拽平移 · 滚轮缩放 · 双击适配</div>}

      {mode === "ego" && centerId && (
        <div className={`graph-focus-bar${drawerOpen ? " focus-bar-shifted" : ""}`}>
          <span className="graph-focus-name" title={nodeById.get(centerId)?.title}>
            <TIcon name="focus" size={13} />
            <span>{nodeById.get(centerId)?.title || centerId}</span>
          </span>
          <button type="button" className="btn tiny graph-focus-back" onClick={exitEgo}><TIcon name="rollback" size={13} /><span>返回全图</span><kbd>Esc</kbd></button>
        </div>
      )}

      {graphControlsVisible && (
        <div className="wiki-graph-search-container">
          <div className="wiki-graph-search-row">
            <div className="wiki-graph-search">
              <WInput value={search} onChange={(v) => { setSearch(v); setSearchOpen(true); }} onFocus={() => setSearchOpen(true)}
                onBlur={() => setSearchOpen(false)} placeholder="搜索页面"
                prefix={<TIcon name="search" size={15} />} clearable
                onEnter={() => { const hit = searchMatches[0]; if (hit) { enterEgo(hit.id); void openDrawer(hit.id); setSearchOpen(false); } }} />
              {searchOpen && searchMatches.length > 0 && (
                <div className="wk-g-search-pop">
                  {searchMatches.map((n) => (
                    <button key={n.id} type="button" className="wk-g-search-item" onMouseDown={(e) => { e.preventDefault(); setSearch(n.title); enterEgo(n.id); void openDrawer(n.id); setSearchOpen(false); }}>
                      <span className="wk-g-dot" style={{ background: typeColor(nodeType(n)) }} />
                      <span>{n.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          {issues.length > 0 && (
            <button type="button" className="btn tiny graph-issues-badge" onClick={() => setGlobalOpen(true)} title="查看全库待修复内容问题">
              <TIcon name="error-circle" size={14} style={{ color: "var(--amber)" }} />
              <span>待修复 {issues.length} 项</span>
            </button>
          )}
        </div>
      )}

      {graphControlsVisible && (
        <div className={`wiki-graph-legend${drawerOpen ? " legend-shifted" : ""}`}>
          <div className="legend-items">
            {PAGE_TYPES.map((t) => {
              const on = filterTypes.has(t.id);
              return (
                <button key={t.id} type="button" className={`legend-item clickable${!on ? " disabled" : ""}`} aria-pressed={on}
                  onClick={() => setFilterTypes((prev) => { const next = new Set(prev); if (next.has(t.id)) next.delete(t.id); else next.add(t.id); return next; })}>
                  <span className="legend-dot" style={{ background: typeColor(t.id) }} />{t.label}
                </button>
              );
            })}
          </div>
          <div className="legend-divider" />
          <div className="legend-actions">
            <button type="button" className="btn tiny" onClick={fitView} title="适应屏幕">适应屏幕</button>
            <button type="button" className="btn tiny" aria-pressed={showArrows} aria-label={showArrows ? "隐藏箭头" : "显示箭头"}
              title={showArrows ? "隐藏箭头" : "显示箭头"} onClick={() => setShowArrows((v) => !v)}>箭头</button>
            {unlinked.size > 0 && (
              <button type="button" className="btn tiny" aria-pressed={showUnlinked} aria-label={showUnlinked ? "隐藏无关联页面" : "显示无关联页面"}
                title={`${showUnlinked ? "隐藏" : "显示"}无关联页面（${unlinked.size}）`} onClick={() => setShowUnlinked((v) => !v)}>无关联</button>
            )}
          </div>
          {mode === "overview" && (
            <div className="legend-detail">
              <div className="legend-detail-label"><span>展开范围</span><span className="legend-detail-value">{DETAIL_LABELS[detail]}</span></div>
              <input type="range" min={0} max={3} step={1} value={detail} aria-label="展开范围" title={DETAIL_LABELS[detail]}
                onChange={(e) => setDetail(Number(e.target.value))} className="wk-g-range" />
            </div>
          )}
        </div>
      )}

      {(loading || empty) && (
        <div className="wiki-reader-empty wiki-graph-empty">
          {loading ? (<><WSpin size={20} /><span>正在加载图谱</span></>) : (
            <EmptyState compact mark="◇" title={error || "暂无图谱数据"}
              desc={error ? undefined : "上传文档并生成 Wiki 后显示页面链接。"}
              action={error ? <button type="button" className="btn tiny" onClick={() => void load()}>重试</button> : undefined} />
          )}
        </div>
      )}

      {drawerOpen && drawerNode && (
        <aside className="wk-graph-drawer" role="dialog" aria-label={drawerNode.title}>
          <header className="wk-doc-drawer-head">
            <div className="doc-drawer-header-text"><div className="doc-drawer-header-title" title={drawerNode.title}>{drawerNode.title}</div></div>
            <button type="button" className="icon-btn" title="关闭" aria-label="关闭" onClick={() => setDrawerId(null)}><TIcon name="close" size={15} /></button>
          </header>
          <div className="wk-graph-drawer-body">
            <div className="wk-graph-meta">
              <span className="tag"><span className="wk-g-dot" style={{ background: typeColor(drawerType) }} />{TYPE_LABEL[drawerType]}</span>
              {drawerPage && pageStatusLabel(drawerPage.status) && <span className="tag">{pageStatusLabel(drawerPage.status)}</span>}
              <span style={{ flex: 1 }} />
              {mode === "ego" && centerId !== drawerNode.id && (
                <button type="button" className="btn tiny" onClick={() => setEgoDepth((d) => Math.min(3, d + 1))}>叠加邻居</button>
              )}
              {!(mode === "ego" && centerId === drawerNode.id) && (
                <button type="button" className="btn tiny primary" onClick={() => enterEgo(drawerNode.id)}>展开邻居</button>
              )}
            </div>
            {drawerNeighborNote && <div className="wiki-drawer-neighbor-hint">{drawerNeighborNote}</div>}
            {drawerPageLoading ? <div className="wk-center"><WSpin size={20} /></div> : (
              <div className="wiki-reader-body" dangerouslySetInnerHTML={{ __html: drawerHtml }}
                onClick={(e) => {
                  const el = (e.target as HTMLElement).closest("[data-wiki-link]") as HTMLElement | null;
                  if (!el) return;
                  e.preventDefault();
                  const id = el.getAttribute("data-wiki-link");
                  if (id) { setDrawerId(null); onViewInBrowser?.(id); }
                }} />
            )}
            <div className="wk-graph-drawer-foot">
              <button type="button" className="btn tiny" onClick={() => { setDrawerId(null); onViewInBrowser?.(drawerNode.id); }}>打开页面</button>
            </div>
          </div>
        </aside>
      )}

      {globalOpen && (
        <div className="wk-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setGlobalOpen(false); }}>
          <aside className="wk-doc-drawer wiki-global-issues-drawer" role="dialog" aria-modal="true" aria-label="全库待修复内容问题">
            <header className="wk-doc-drawer-head">
              <div className="doc-drawer-header-text"><div className="doc-drawer-header-title">全库待修复内容问题</div></div>
              <button type="button" className="icon-btn" title="关闭" aria-label="关闭" onClick={() => setGlobalOpen(false)}><TIcon name="close" size={15} /></button>
            </header>
            <div className="wk-doc-drawer-body">
              {issues.length === 0 ? <EmptyState compact title="暂无待处理内容问题" /> : (
                <div className="wiki-issue-popup-list">
                  {issues.map((issue) => (
                    <div key={issue.id} className="wiki-issue-popup-item">
                      <div className="wiki-issue-popup-main">
                        <span className="wiki-issue-popup-desc">
                          <button type="button" className="wk-g-issue-link" onClick={() => { setGlobalOpen(false); onViewInBrowser?.(issue.pageId); }}>
                            <TIcon name="link" size={12} /><span>{issue.title}</span>
                          </button>
                          <span>{issue.description}</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
