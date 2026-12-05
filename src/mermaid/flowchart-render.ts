// A flowchart drawn: each node's shape sized to its label, laid out by
// layered-layout.ts (top to bottom, transposed for the other directions),
// edges as smooth curves through their dummies' points, clipped to the
// shapes they join, with explicit heads; subgraphs as titled boxes.

import { pushAll } from '../arrays';
import { MermaidError, type StyleProps } from './common';
import type { Direction, FlowEdge, Flowchart, FlowNode, NodeShape } from './flowchart-parse';
import { layeredLayout, type LayoutClusterInput, type LayoutEdgeInput, type LayoutNodeInput, type Point } from './layered-layout';
import { num, type Paint, type Scene, type Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

/** The most nodes and edges a flowchart may have: past these, layout's
 *  passes would take too long to run on each keystroke */
export const MAX_NODES = 250;
/** The most edges layout lays out, an edge to a subgraph counting one
 *  for each member it runs to */
const MAX_LAYOUT_EDGES = 2000;
/** The most dummy nodes long edges may add */
const MAX_SPAN_TOTAL = 4000;

type Geometry = {
  width: number;
  height: number;
  /** Its outline, around its center, which edges are clipped to */
  outline: Array<[number, number]>;
  /** Its shapes, drawn at its center */
  draw: (cx: number, cy: number, paint: Paint) => Shape[];
};

const T = THEME.flowchart;

/** Points on an ellipse's arc, from angle a0 to a1 (radians) */
function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps = 16): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

const K = 0.5522847498; // a quarter ellipse as a cubic

function geometry(shape: NodeShape, tw: number, th: number): Geometry {
  const px = T.padX, py = T.padY;
  let w = Math.max(T.minWidth, tw + 2 * px), h = th + 2 * py;
  const rect = (rw: number, rh: number): Array<[number, number]> => [[-rw / 2, -rh / 2], [rw / 2, -rh / 2], [rw / 2, rh / 2], [-rw / 2, rh / 2]];
  const shift = (pts: Array<[number, number]>, cx: number, cy: number) => pts.map(([x, y]) => [x + cx, y + cy] as [number, number]);
  switch (shape) {
    case 'rect': case 'rounded': {
      const r = shape === 'rect' ? T.cornerRadius : Math.min(T.roundedRadius, h / 2);
      return { width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r, paint }] };
    }
    case 'stadium': {
      w = Math.max(T.minWidth, tw + h);
      const r = h / 2;
      const outline = [...arc(w / 2 - r, 0, r, r, -Math.PI / 2, Math.PI / 2), ...arc(-w / 2 + r, 0, r, r, Math.PI / 2, Math.PI * 1.5)];
      return { width: w, height: h, outline, draw: (cx, cy, paint) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r, paint }] };
    }
    case 'subroutine': {
      w += 2 * T.subroutineInset;
      const i = T.subroutineInset;
      return {
        width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => [
          { kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint },
          { kind: 'line', x1: cx - w / 2 + i, y1: cy - h / 2, x2: cx - w / 2 + i, y2: cy + h / 2, paint: { ...paint, fill: 'none' } },
          { kind: 'line', x1: cx + w / 2 - i, y1: cy - h / 2, x2: cx + w / 2 - i, y2: cy + h / 2, paint: { ...paint, fill: 'none' } },
        ],
      };
    }
    case 'cylinder': {
      const ry = Math.min(T.cylinderRy, w / 6);
      h += 2 * ry;
      return {
        width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => {
          const l = cx - w / 2, r = cx + w / 2, top = cy - h / 2 + ry, bot = cy + h / 2 - ry, rx = w / 2;
          const kx = rx * K, ky = ry * K;
          // The body: down the left side, the bottom's front arc, up the
          // right side, the top's back arc
          const body = 'M' + num(l) + ' ' + num(top) + ' L' + num(l) + ' ' + num(bot)
            + ' C' + num(l) + ' ' + num(bot + ky) + ' ' + num(cx - kx) + ' ' + num(bot + ry) + ' ' + num(cx) + ' ' + num(bot + ry)
            + ' C' + num(cx + kx) + ' ' + num(bot + ry) + ' ' + num(r) + ' ' + num(bot + ky) + ' ' + num(r) + ' ' + num(bot)
            + ' L' + num(r) + ' ' + num(top)
            + ' C' + num(r) + ' ' + num(top - ky) + ' ' + num(cx + kx) + ' ' + num(top - ry) + ' ' + num(cx) + ' ' + num(top - ry)
            + ' C' + num(cx - kx) + ' ' + num(top - ry) + ' ' + num(l) + ' ' + num(top - ky) + ' ' + num(l) + ' ' + num(top) + ' Z';
          // The top's front arc
          const rim = 'M' + num(l) + ' ' + num(top)
            + ' C' + num(l) + ' ' + num(top + ky) + ' ' + num(cx - kx) + ' ' + num(top + ry) + ' ' + num(cx) + ' ' + num(top + ry)
            + ' C' + num(cx + kx) + ' ' + num(top + ry) + ' ' + num(r) + ' ' + num(top + ky) + ' ' + num(r) + ' ' + num(top);
          return [{ kind: 'path', d: body, paint }, { kind: 'path', d: rim, paint: { ...paint, fill: 'none' } }];
        },
      };
    }
    case 'circle': case 'doublecircle': {
      const r0 = Math.max(tw / 2 + px * 0.6, th / 2 + py, T.minCircleRadius);
      const r = shape === 'doublecircle' ? r0 + T.doubleCircleGap : r0;
      return {
        width: 2 * r, height: 2 * r, outline: arc(0, 0, r, r, 0, Math.PI * 2, 48), draw: (cx, cy, paint) => {
          const out: Shape[] = [{ kind: 'ellipse', cx, cy, rx: r, ry: r, paint }];
          if (shape === 'doublecircle') out.push({ kind: 'ellipse', cx, cy, rx: r0, ry: r0, paint: { ...paint, fill: 'none' } });
          return out;
        },
      };
    }
    case 'diamond': {
      // A rhombus around the label's box (half sizes x0, y0): half
      // diagonals a, b with x0/a + y0/b = 1, a little wider than tall
      const x0 = tw / 2 + px * 0.5, y0 = th / 2 + py * 0.6;
      const a = x0 + y0 * 1.25, b = y0 * a / (a - x0);
      const pts: Array<[number, number]> = [[0, -b], [a, 0], [0, b], [-a, 0]];
      return { width: 2 * a, height: 2 * b, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'hexagon': {
      const i = h / 4;
      w += 2 * i;
      const pts: Array<[number, number]> = [[-w / 2 + i, -h / 2], [w / 2 - i, -h / 2], [w / 2, 0], [w / 2 - i, h / 2], [-w / 2 + i, h / 2], [-w / 2, 0]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'flag': {
      const i = h / 4;
      w += i;
      const pts: Array<[number, number]> = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2 + i, 0]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'lean-right': case 'lean-left': case 'trapezoid': case 'trapezoid-alt': {
      const s = h * 0.35;
      w += s * (shape.startsWith('lean') ? 1 : 2);
      const pts: Array<[number, number]> =
        shape === 'lean-right' ? [[-w / 2 + s, -h / 2], [w / 2, -h / 2], [w / 2 - s, h / 2], [-w / 2, h / 2]]
          : shape === 'lean-left' ? [[-w / 2, -h / 2], [w / 2 - s, -h / 2], [w / 2, h / 2], [-w / 2 + s, h / 2]]
            : shape === 'trapezoid' ? [[-w / 2 + s, -h / 2], [w / 2 - s, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
              : [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2 - s, h / 2], [-w / 2 + s, h / 2]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
  }
}

/** Where the ray from `origin`, inside `polygon`, along `dir` leaves it */
function rayExit(origin: Point, dir: Point, polygon: ReadonlyArray<readonly [number, number]>): Point {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = polygon[i], [bx, by] = polygon[(i + 1) % polygon.length];
    const ex = bx - ax, ey = by - ay;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ox = ax - origin.x, oy = ay - origin.y;
    const t = (ox * ey - oy * ex) / den;
    const u = (ox * dir.y - oy * dir.x) / den;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
  }
  return Number.isFinite(best) ? { x: origin.x + dir.x * best, y: origin.y + dir.y * best } : origin;
}

function mergeStyle(base: StyleProps, ...over: StyleProps[]): StyleProps {
  const out = { ...base };
  for (const o of over) Object.assign(out, o);
  return out;
}

interface Placed { node: FlowNode; geo: Geometry; lines: string[]; style: StyleProps; loop: boolean }

/** The flowchart as a scene */
export function renderFlowchart(chart: Flowchart): Scene {
  if (chart.nodes.size > MAX_NODES) throw new MermaidError('Too many nodes to draw (' + chart.nodes.size + '; at most ' + MAX_NODES + ')');
  if (chart.edges.reduce((s, e) => s + e.length, 0) > MAX_SPAN_TOTAL) throw new MermaidError('Edges too long to draw');
  const dir: Direction = chart.direction;
  const vertical = dir === 'TB' || dir === 'BT';

  // Empty subgraphs hold a placeholder, so they have a box and edges to
  // them an end
  const placeholders = new Set<string>();
  const subNodes = new Map<string, string[]>();
  for (const sg of chart.subgraphs.values()) subNodes.set(sg.id, [...sg.nodes]);
  const firstNode = (id: string): string | undefined => {
    const sg = chart.subgraphs.get(id)!;
    return sg.nodes[0] ?? sg.children.map(firstNode).find(Boolean);
  };
  for (const sg of chart.subgraphs.values()) {
    if (firstNode(sg.id) === undefined) {
      const key = '\u0000placeholder:' + sg.id;
      placeholders.add(key);
      subNodes.get(sg.id)!.push(key);
      sg.nodes.push(key);
    }
  }

  const placed = new Map<string, Placed>();
  const selfLoops = new Set(chart.edges.filter(e => e.from === e.to).map(e => e.from));
  for (const node of chart.nodes.values()) {
    // The default class only where no class of the node's is defined
    const own = node.classes.filter(c => chart.classDefs.has(c));
    const style = mergeStyle({}, ...(own.length ? own.map(c => chart.classDefs.get(c)!) : [chart.classDefs.get('default') ?? {}]), node.style);
    const maxW = node.shape === 'diamond' ? T.diamondWrap : T.wrapWidth;
    const lines = wrapText(node.label, T.fontSize, maxW, style.bold);
    const tw = linesWidth(lines, T.fontSize, style.bold), th = lines.length * T.lineHeight;
    placed.set(node.id, { node, geo: geometry(node.shape, tw, th), lines, style, loop: selfLoops.has(node.id) });
  }
  const clusterOf = new Map<string, string>();
  for (const sg of chart.subgraphs.values()) for (const n of sg.nodes) clusterOf.set(n, sg.id);

  // Layout's sizes are as drawn top to bottom: across, then down the ranks
  const across = (w: number, h: number) => vertical ? w : h;
  const down = (w: number, h: number) => vertical ? h : w;
  const layoutNodes: LayoutNodeInput[] = [];
  for (const [id, p] of placed) {
    const extra = p.loop ? 2 * T.loopSize : 0;
    layoutNodes.push({ id, width: across(p.geo.width + (vertical ? extra : 0), p.geo.height + (vertical ? 0 : extra)), height: down(p.geo.width, p.geo.height), cluster: clusterOf.get(id) });
  }
  for (const key of placeholders) layoutNodes.push({ id: key, width: across(T.placeholderSize, T.placeholderSize), height: down(T.placeholderSize, T.placeholderSize), cluster: clusterOf.get(key) });

  // An edge to or from a subgraph is laid out as edges to its members
  // that nothing else in it leads to (from those that lead nowhere else in
  // it), so the subgraph sits wholly after (before) the other end; the
  // first is the one drawn
  const members = (id: string): string[] => {
    const sg = chart.subgraphs.get(id)!;
    return [...sg.nodes, ...sg.children.flatMap(members)];
  };
  const ends = (id: string, side: 'from' | 'to'): string[] => {
    if (!chart.subgraphs.has(id)) return [id];
    const inside = new Set(members(id));
    const linked = new Set(chart.edges.filter(e => inside.has(e.from) && inside.has(e.to) && e.from !== e.to).map(e => side === 'to' ? e.to : e.from));
    const free = [...inside].filter(n => !linked.has(n));
    return free.length ? free : [[...inside][0]];
  };
  const labelSize = (e: FlowEdge) => {
    if (!e.label || e.stroke === 'invisible') return undefined;
    const lines = wrapText(e.label, T.labelFontSize, T.wrapWidth);
    return { lines, width: linesWidth(lines, T.labelFontSize) + 2 * T.labelPadX, height: lines.length * T.labelLineHeight + 2 * T.labelPadY };
  };
  const labels = chart.edges.map(labelSize);
  const layoutEdges: LayoutEdgeInput[] = [];
  /** Each edge's index among layout's edges: its drawn one */
  const drawnAs: number[] = [];
  chart.edges.forEach((e, i) => {
    const l = labels[i];
    const froms = ends(e.from, 'from'), tos = ends(e.to, 'to');
    drawnAs.push(layoutEdges.length);
    let first = true;
    // An edge to a subgraph is as many as it has ends: those too count
    if (layoutEdges.length + froms.length * tos.length > MAX_LAYOUT_EDGES) throw new MermaidError('Too many edges to draw, counting those to subgraphs\' members');
    for (const f of froms) for (const t of tos) {
      layoutEdges.push({ from: f, to: t, minlen: e.length, weight: e.stroke === 'invisible' || !first ? 1 : 2, label: first && l ? { width: across(l.width, l.height), height: down(l.width, l.height) } : undefined });
      first = false;
    }
  });
  // A title's room: its width in Calibri, and some to spare for a wider
  // font where Calibri isn't, as the preview's on macOS or Linux, which a
  // node's padding gives its label
  const titleWidth = (lines: string[]) => linesWidth(lines, T.titleFontSize, true) * T.fallbackSlack;
  const titleLines = (id: string) => {
    const t = chart.subgraphs.get(id)!.title;
    return t ? wrapText(t, T.titleFontSize, T.wrapWidth * 1.5, true) : [];
  };
  const layoutClusters: LayoutClusterInput[] = [...chart.subgraphs.values()].map(sg => {
    const lines = titleLines(sg.id);
    const tw = titleWidth(lines), th = lines.length ? lines.length * T.titleLineHeight + T.titleGap : 0;
    return { id: sg.id, parent: sg.parent, titleWidth: tw, titleHeight: vertical ? th : th };
  });
  const layout = layeredLayout(layoutNodes, layoutEdges, layoutClusters, {
    nodeSep: T.nodeSep, rankSep: T.rankSep, edgeSep: T.edgeSep, clusterPad: T.clusterPad,
    titleSide: dir === 'TB' ? 'rank-start' : dir === 'BT' ? 'rank-end' : 'order-start',
  });

  // From layout's frame (x across, y down the ranks) to the drawing's
  const W = vertical ? layout.width : layout.height, H = vertical ? layout.height : layout.width;
  const M = T.margin;
  const tf = (p: Point): Point => {
    let x = vertical ? p.x : p.y, y = vertical ? p.y : p.x;
    if (dir === 'BT') y = H - y;
    if (dir === 'RL') x = W - x;
    return { x: x + M, y: y + M };
  };
  const center = new Map<string, Point>();
  for (const [id, p] of layout.nodes) center.set(id, tf(p));
  const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
  for (const [id, b] of layout.clusters) {
    const a = tf({ x: b.x, y: b.y }), c = tf({ x: b.x + b.width, y: b.y + b.height });
    let x = Math.min(a.x, c.x), w = Math.abs(c.x - a.x);
    // Wide enough for its title
    const need = titleWidth(titleLines(id)) + 2 * T.clusterPad;
    if (w < need) { x -= (need - w) / 2; w = need; }
    boxes.set(id, { x, y: Math.min(a.y, c.y), width: w, height: Math.abs(c.y - a.y) });
  }

  const shapes: Shape[] = [];
  // Subgraphs, outermost first
  const depth = (id: string): number => { let d = 0; for (let p = chart.subgraphs.get(id)!.parent; p; p = chart.subgraphs.get(p)!.parent) d++; return d; };
  const sgIds = [...boxes.keys()].sort((a, b) => depth(a) - depth(b));
  // Titles at the top left, over the edges, on the box's fill, as an edge
  // coming in from above, at a member, can run under one
  const titleShapes: Shape[] = [];
  for (const id of sgIds) {
    const b = boxes.get(id)!, sg = chart.subgraphs.get(id)!;
    const style = mergeStyle({}, ...sg.classes.map(c => chart.classDefs.get(c) ?? {}), sg.style);
    const fill = style.fill ?? T.clusterFill;
    shapes.push({ kind: 'rect', x: b.x, y: b.y, w: b.width, h: b.height, r: T.clusterRadius, paint: { fill, stroke: style.stroke ?? T.clusterStroke, strokeWidth: style.strokeWidth ?? T.clusterStrokeWidth, dash: style.dash } });
    const lines = titleLines(id);
    if (lines.length) {
      const ty = b.y + T.clusterPad * 0.6 + lines.length * T.titleLineHeight / 2;
      const w = linesWidth(lines, T.titleFontSize, true), h = lines.length * T.titleLineHeight;
      if (fill !== 'none') titleShapes.push({ kind: 'rect', x: b.x + T.clusterPad - 3, y: ty - h / 2, w: w + 6, h, r: 2, paint: { fill } });
      titleShapes.push({ kind: 'text', x: b.x + T.clusterPad, y: ty, lines, size: T.titleFontSize, bold: true, anchor: 'start', color: style.color ?? T.titleColor, lineHeight: T.titleLineHeight });
    }
  }

  // Edges, under the nodes. Each leaves its node through the side facing
  // the way it runs along the ranks, and enters through the side facing
  // back, at a port of its own: a side's edges spread across it in the
  // order of where they go, so they fan out without crossing there.
  const axis: Point = dir === 'TB' ? { x: 0, y: 1 } : dir === 'BT' ? { x: 0, y: -1 } : dir === 'LR' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const perp: Point = { x: Math.abs(axis.y), y: Math.abs(axis.x) };
  const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
  const outlineOf = (id: string): { c: Point; outline: ReadonlyArray<readonly [number, number]>; span: number } => {
    if (chart.subgraphs.has(id)) {
      const b = boxes.get(id)!;
      return { c: boxCenter(id), outline: [[-b.width / 2, -b.height / 2], [b.width / 2, -b.height / 2], [b.width / 2, b.height / 2], [-b.width / 2, b.height / 2]], span: (vertical ? b.width : b.height) * 0.8 };
    }
    const p = placed.get(id);
    const g = p?.geo;
    const narrow = p && ['diamond', 'circle', 'doublecircle'].includes(p.node.shape);
    return { c: center.get(id)!, outline: g?.outline ?? [[-1, -1], [1, -1], [1, 1], [-1, 1]], span: g ? (vertical ? g.width : g.height) * (narrow ? 0.35 : 0.7) : 0 };
  };
  interface End { edge: number; at: 'start' | 'end'; toward: number; side: number }
  const ports = new Map<string, Point>(); // edge index + at -> point
  const faces = new Map<string, End[]>();
  const routes: Array<{ inner: Point[]; side0: number; side1: number; direct0?: Point; direct1?: Point } | undefined> = [];
  chart.edges.forEach((e, i) => {
    if (e.stroke === 'invisible' || (e.from === e.to && !chart.subgraphs.has(e.from))) { routes.push(undefined); return; }
    const pts = layout.edges[drawnAs[i]].points.map(tf);
    const inner = pts.slice(1, -1);
    // Points inside an end's box (an edge to a subgraph runs to a member
    // inside it) are dropped
    const inBox = (id: string, p: Point) => {
      const b = boxes.get(id);
      return !!b && p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height;
    };
    while (inner.length && chart.subgraphs.has(e.from) && inBox(e.from, inner[0])) inner.shift();
    while (inner.length && chart.subgraphs.has(e.to) && inBox(e.to, inner[inner.length - 1])) inner.pop();
    const c0 = outlineOf(e.from).c, c1 = outlineOf(e.to).c;
    const next = inner[0] ?? c1, prev = inner[inner.length - 1] ?? c0;
    const side0 = Math.sign(dot({ x: next.x - c0.x, y: next.y - c0.y }, axis)) || 1;
    const side1 = -(Math.sign(dot({ x: c1.x - prev.x, y: c1.y - prev.y }, axis)) || 1);
    // A subgraph's box reached from beside it, not from a rank before or
    // after it, is entered (left) through the side facing that point
    const beside = (id: string, p: Point): Point | undefined => {
      const b = boxes.get(id);
      if (!b || !chart.subgraphs.has(id)) return undefined;
      const lo = vertical ? b.y : b.x, hi = vertical ? b.y + b.height : b.x + b.width;
      const along = vertical ? p.y : p.x;
      if (along <= lo || along >= hi) return undefined;
      const c = boxCenter(id);
      const s = Math.sign(dot({ x: p.x - c.x, y: p.y - c.y }, perp)) || 1;
      const dirn = { x: perp.x * s, y: perp.y * s };
      // On the box's center line across the ranks, level with p
      const shift = dot(p, axis) - dot(c, axis);
      return rayExit({ x: c.x + axis.x * shift, y: c.y + axis.y * shift }, dirn, outlineOf(id).outline.map(([x, y]) => [x + c.x, y + c.y] as const));
    };
    const direct0 = beside(e.from, next), direct1 = beside(e.to, prev);
    routes.push({ inner, side0, side1, direct0, direct1 });
    const push = (id: string, end: End) => {
      const key = id + '\u0000' + end.side;
      const list = faces.get(key) ?? [];
      list.push(end);
      faces.set(key, list);
    };
    if (direct0) ports.set(i + 'start', direct0);
    else push(e.from, { edge: i, at: 'start', toward: dot(next, perp), side: side0 });
    if (direct1) ports.set(i + 'end', direct1);
    else push(e.to, { edge: i, at: 'end', toward: dot(prev, perp), side: side1 });
  });
  for (const [key, list] of faces) {
    const id = key.slice(0, key.indexOf('\u0000'));
    const { c, outline, span } = outlineOf(id);
    list.sort((p, q) => p.toward - q.toward || p.edge - q.edge);
    const gap = list.length > 1 ? Math.min(T.portGap, span / (list.length - 1)) : 0;
    list.forEach((end, k) => {
      const offset = (k - (list.length - 1) / 2) * gap;
      const origin = { x: c.x + perp.x * offset, y: c.y + perp.y * offset };
      const dirn = { x: axis.x * end.side, y: axis.y * end.side };
      const abs = outline.map(([x, y]) => [x + c.x, y + c.y] as const);
      ports.set(end.edge + end.at, rayExit(origin, dirn, abs));
    });
  }
  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  chart.edges.forEach((e, i) => {
    if (e.stroke === 'invisible') return;
    const style = e.style;
    const width = style.strokeWidth ?? (e.stroke === 'thick' ? T.thickWidth : T.edgeWidth);
    const color = style.stroke && style.stroke !== 'none' ? style.stroke : T.edgeColor;
    const paint: Paint = { fill: 'none', stroke: color, strokeWidth: width, dash: style.dash ?? (e.stroke === 'dotted' ? T.dottedDash : undefined) };
    const headSize = T.arrowLength * Math.max(1, Math.sqrt(width / T.edgeWidth));
    const route = routes[i];
    if (!route) { drawSelfLoop(e, i); return; }
    const { inner, side0, side1, direct0, direct1 } = route;
    const start = ports.get(i + 'start')!, end = ports.get(i + 'end')!;
    // A side entry's tangent is across the ranks, out of (into) the box
    const across = (p: Point, id: string, sign: number): Point => {
      const c = boxCenter(id);
      const s = (Math.sign(dot({ x: p.x - c.x, y: p.y - c.y }, perp)) || 1) * sign;
      return { x: perp.x * s, y: perp.y * s };
    };
    const tStart = direct0 ? across(direct0, e.from, 1) : { x: axis.x * side0, y: axis.y * side0 };
    const tEnd = direct1 ? across(direct1, e.to, -1) : { x: -axis.x * side1, y: -axis.y * side1 };
    // Shorten each end with a head so the line stops at the head's base
    const cut = (end: EdgeEndKind) => end === 'arrow' ? headSize * 0.85 : end === 'circle' ? T.circleHead * 2 : 0;
    const a = { x: start.x + tStart.x * cut(e.tail), y: start.y + tStart.y * cut(e.tail) };
    const z = { x: end.x - tEnd.x * cut(e.head), y: end.y - tEnd.y * cut(e.head) };
    const path = [a, ...inner, z];
    edgeShapes.push({ kind: 'path', d: smoothPath(path, tStart, tEnd, axis), paint });
    pushHead(edgeShapes, e.head, end, tEnd, color, width, headSize);
    pushHead(edgeShapes, e.tail, start, { x: -tStart.x, y: -tStart.y }, color, width, headSize);
    const l = labels[i];
    if (l) {
      const lp = layout.edges[drawnAs[i]].label;
      const at = lp ? tf(lp) : midpoint(path);
      labelShapes.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
      labelShapes.push({ kind: 'text', x: at.x, y: at.y, lines: l.lines, size: T.labelFontSize, anchor: 'middle', color: style.color ?? T.labelColor, lineHeight: T.labelLineHeight });
    }
  });

  function boxCenter(id: string): Point {
    const b = boxes.get(id)!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }

  function drawSelfLoop(e: FlowEdge, i: number) {
    const p = placed.get(e.from)!, c = center.get(e.from)!;
    const w = p.geo.width, h = p.geo.height, s = T.loopSize;
    const style = e.style;
    const color = style.stroke && style.stroke !== 'none' ? style.stroke : T.edgeColor;
    const width = style.strokeWidth ?? (e.stroke === 'thick' ? T.thickWidth : T.edgeWidth);
    const headSize = T.arrowLength;
    // Out of the right side (bottom, left to right), around, and back in
    const out = vertical ? { x: c.x + w / 2, y: c.y - h / 4 } : { x: c.x + w / 4, y: c.y + h / 2 };
    const back = vertical ? { x: c.x + w / 2, y: c.y + h / 4 } : { x: c.x - w / 4, y: c.y + h / 2 };
    const dir = vertical ? { x: -1, y: 0 } : { x: 0, y: -1 };
    const tip = { x: back.x - dir.x * headSize * 0.85, y: back.y - dir.y * headSize * 0.85 };
    const k = vertical ? { x: s * 1.6, y: 0 } : { x: 0, y: s * 1.6 };
    const d = 'M' + num(out.x) + ' ' + num(out.y) + ' C' + num(out.x + k.x) + ' ' + num(out.y + k.y) + ' ' + num(tip.x + k.x) + ' ' + num(tip.y + k.y) + ' ' + num(tip.x) + ' ' + num(tip.y);
    edgeShapes.push({ kind: 'path', d, paint: { fill: 'none', stroke: color, strokeWidth: width, dash: style.dash ?? (e.stroke === 'dotted' ? T.dottedDash : undefined) } });
    pushHead(edgeShapes, e.head, back, dir, color, width, headSize);
    const l = labels[i];
    if (l) {
      const at = vertical ? { x: c.x + w / 2 + s * 1.25 + l.width / 2, y: c.y } : { x: c.x, y: c.y + h / 2 + s * 1.25 + l.height / 2 };
      labelShapes.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
      labelShapes.push({ kind: 'text', x: at.x, y: at.y, lines: l.lines, size: T.labelFontSize, anchor: 'middle', color: style.color ?? T.labelColor, lineHeight: T.labelLineHeight });
    }
  }

  pushAll(shapes, edgeShapes);
  pushAll(shapes, titleShapes);
  // Nodes
  for (const [id, p] of placed) {
    const c = center.get(id)!;
    const s = p.style;
    const paint: Paint = { fill: s.fill ?? T.nodeFill, stroke: s.stroke ?? T.nodeStroke, strokeWidth: s.strokeWidth ?? T.nodeStrokeWidth, dash: s.dash };
    pushAll(shapes, p.geo.draw(c.x, c.y, paint));
    // A cylinder's label sits below its top's rim
    const ty = p.node.shape === 'cylinder' ? c.y + Math.min(T.cylinderRy, p.geo.width / 6) / 2 : c.y;
    shapes.push({ kind: 'text', x: c.x, y: ty, lines: p.lines, size: T.fontSize, bold: s.bold, italic: s.italic, anchor: 'middle', color: s.color ?? T.textColor, lineHeight: T.lineHeight });
  }
  pushAll(shapes, labelShapes);

  // The drawing's bounds: everything drawn (a curve within its control
  // points), with a margin
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const see = (x: number, y: number) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  for (const sh of shapes) {
    switch (sh.kind) {
      case 'rect': see(sh.x, sh.y); see(sh.x + sh.w, sh.y + sh.h); break;
      case 'ellipse': see(sh.cx - sh.rx, sh.cy - sh.ry); see(sh.cx + sh.rx, sh.cy + sh.ry); break;
      case 'line': see(sh.x1, sh.y1); see(sh.x2, sh.y2); break;
      case 'polygon': for (const [x, y] of sh.points) see(x, y); break;
      case 'path': for (const m of sh.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)) see(Number(m[1]), Number(m[2])); break;
      case 'text': {
        const w = linesWidth(sh.lines, sh.size, sh.bold), h = sh.lines.length * sh.lineHeight;
        const x0 = sh.anchor === 'middle' ? sh.x - w / 2 : sh.anchor === 'end' ? sh.x - w : sh.x;
        see(x0, sh.y - h / 2); see(x0 + w, sh.y + h / 2);
        break;
      }
    }
  }
  if (!Number.isFinite(minX)) { minX = minY = 0; maxX = maxY = 0; }
  for (const sh of shapes) translate(sh, M - minX, M - minY);
  return { width: maxX - minX + 2 * M, height: maxY - minY + 2 * M, background: THEME.background, shapes };
}

type EdgeEndKind = FlowEdge['head'];

function translate(s: Shape, dx: number, dy: number): void {
  switch (s.kind) {
    case 'rect': s.x += dx; s.y += dy; break;
    case 'ellipse': s.cx += dx; s.cy += dy; break;
    case 'line': s.x1 += dx; s.x2 += dx; s.y1 += dy; s.y2 += dy; break;
    case 'text': s.x += dx; s.y += dy; break;
    case 'polygon': s.points = s.points.map(([x, y]) => [x + dx, y + dy]); break;
    case 'path': s.d = s.d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, x: string, y: string) => num(Number(x) + dx) + ' ' + num(Number(y) + dy)); break;
  }
}

function unit(p: Point): Point {
  const l = Math.hypot(p.x, p.y);
  return l < 1e-9 ? { x: 0, y: 1 } : { x: p.x / l, y: p.y / l };
}

function midpoint(path: Point[]): Point {
  if (path.length % 2 === 1) return path[(path.length - 1) / 2];
  const a = path[path.length / 2 - 1], b = path[path.length / 2];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** A smooth path through `pts`: cubics whose tangents are `t0` at the
 *  start, `t1` at the end, and along `axis` at each point between */
function smoothPath(pts: Point[], t0: Point, t1: Point, axis: Point): string {
  let d = 'M' + num(pts[0].x) + ' ' + num(pts[0].y);
  if (pts.length === 2) {
    const [a, b] = pts;
    const dx = b.x - a.x, dy = b.y - a.y;
    // Straight where the two tangents agree with the line
    const along = unit({ x: dx, y: dy });
    if (Math.abs(along.x * t0.y - along.y * t0.x) < 0.02 && Math.abs(along.x * t1.y - along.y * t1.x) < 0.02) return d + ' L' + num(b.x) + ' ' + num(b.y);
  }
  // Along the axis the way the edge travels there: an edge laid out
  // reversed, as one closing a cycle, runs up the ranks
  const along = (i: number): Point => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    return (b.x - a.x) * axis.x + (b.y - a.y) * axis.y < 0 ? { x: -axis.x, y: -axis.y } : axis;
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const ta = i === 0 ? t0 : along(i), tb = i + 2 === pts.length ? t1 : along(i + 1);
    // The control points reach halfway along the axis, so the curve never
    // runs past either end of its segment along it
    const k = Math.abs((b.x - a.x) * axis.x + (b.y - a.y) * axis.y) / 2;
    const c1 = { x: a.x + ta.x * k, y: a.y + ta.y * k }, c2 = { x: b.x - tb.x * k, y: b.y - tb.y * k };
    d += ' C' + num(c1.x) + ' ' + num(c1.y) + ' ' + num(c2.x) + ' ' + num(c2.y) + ' ' + num(b.x) + ' ' + num(b.y);
  }
  return d;
}

/** An edge's end mark at `tip`, pointing along `dir` */
function pushHead(out: Shape[], kind: EdgeEndKind, tip: Point, dir: Point, color: string, width: number, size: number): void {
  const n = { x: -dir.y, y: dir.x };
  if (kind === 'arrow') {
    const half = size * T.arrowWidthRatio / 2;
    const base = { x: tip.x - dir.x * size, y: tip.y - dir.y * size };
    out.push({ kind: 'polygon', points: [[tip.x, tip.y], [base.x + n.x * half, base.y + n.y * half], [base.x - n.x * half, base.y - n.y * half]], paint: { fill: color, stroke: color, strokeWidth: Math.min(width, 1) } });
  } else if (kind === 'circle') {
    const r = T.circleHead;
    out.push({ kind: 'ellipse', cx: tip.x - dir.x * r, cy: tip.y - dir.y * r, rx: r, ry: r, paint: { fill: THEME.background, stroke: color, strokeWidth: width } });
  } else if (kind === 'cross') {
    const s = T.crossHead / 2;
    const c = { x: tip.x - dir.x * s * 1.4, y: tip.y - dir.y * s * 1.4 };
    const u = { x: (dir.x + n.x) * s * 0.7071, y: (dir.y + n.y) * s * 0.7071 }, v = { x: (dir.x - n.x) * s * 0.7071, y: (dir.y - n.y) * s * 0.7071 };
    const paint = { fill: 'none', stroke: color, strokeWidth: Math.max(width, 1.5) };
    out.push({ kind: 'line', x1: c.x - u.x, y1: c.y - u.y, x2: c.x + u.x, y2: c.y + u.y, paint });
    out.push({ kind: 'line', x1: c.x - v.x, y1: c.y - v.y, x2: c.x + v.x, y2: c.y + v.y, paint });
  }
}

