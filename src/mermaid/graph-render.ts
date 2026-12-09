// A node-and-edge diagram drawn: nodes the caller has sized and shaped,
// laid out by layered-layout.ts (top to bottom, transposed for the other
// directions), edges as smooth curves through their dummies' points,
// clipped to the shapes they join, with explicit heads and labels;
// clusters as boxes the caller draws. Flowcharts and state diagrams are
// drawn by it; each says only what its nodes and clusters look like. An
// edge may instead run in straight lines (a linear or step curve), and a
// node may ask that edges and loops meet its outline itself (onOutline).

import { maxOf, pushAll } from '../arrays';
import { MermaidError } from './common';
import { fitShapes, midpoint, outerExit, rayExit, smoothPath } from './drawing';
import { layeredLayout, type LayoutClusterInput, type LayoutEdgeInput, type LayoutNodeInput, type Point } from './layered-layout';
import { num, type Paint, type Scene, type Shape, type TextRun } from './scene';
import { layoutSpans, type LabelSpan } from './styled-label';
import { linesWidth, wrapLabel } from './text-metrics';
import { THEME } from './theme';

export type { Point };
export type Direction = 'TB' | 'BT' | 'LR' | 'RL';
export type EdgeEnd = 'none' | 'arrow' | 'cross' | 'circle';

/** The most edges layout lays out, an edge to a cluster counting one for
 *  each member it runs to */
const MAX_LAYOUT_EDGES = 2000;

const T = THEME.flowchart;

export interface GraphNode {
  id: string;
  /** Its shape's size as drawn */
  width: number;
  height: number;
  /** Its shape's outline, around its center, which edges are clipped to */
  outline: ReadonlyArray<readonly [number, number]>;
  /** How far across its side edges leaving (entering) it spread */
  portSpan: number;
  /** The side a loop back to it leaves from: after it across the ranks
   *  (right of it top to bottom, below it left to right), or before */
  loopSide?: 'before' | 'after';
  /** Room beside its shape for what is drawn with it (a note), across the
   *  ranks: before it (left of it top to bottom, above it left to right)
   *  and after it, and that room's depth along the ranks */
  beside?: { before: number; after: number; depth: number };
  /** Its shapes, its shape centered at (cx, cy) */
  draw: (cx: number, cy: number) => Shape[];
  /** Edges end where they cross its outline furthest out (outerExit), not
   *  where a ray from inside first does, and its loops leave and come back
   *  on its outline, not its box's side, short by their own end mark: for
   *  a shape whose box stands off its outline (a triangle) or whose outline
   *  turns in (an hourglass, a bolt) */
  onOutline?: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
  label: string;
  /** Laid out but not drawn */
  invisible?: boolean;
  /** Ranks it spans at least */
  minlen: number;
  color: string;
  width: number;
  dash?: readonly number[];
  labelColor?: string;
  /** Its label's styled pieces (see styled-label.ts), and the size and
   *  face its style gives the whole label */
  labelSpans?: readonly LabelSpan[];
  labelStyle?: LabelStyle;
  head: EdgeEnd;   // at `to`
  tail: EdgeEnd;   // at `from`
  /** The curve its source names: linear and the step curves (d3's names)
   *  are drawn in straight runs; any other as the default smooth one,
   *  which is close to them */
  curve?: string;
}

export interface GraphCluster {
  id: string;
  parent?: string;
  /** Node ids directly in it, and cluster ids */
  nodes: string[];
  children: string[];
  /** The room its title takes: across the box, and deep */
  titleWidth: number;
  titleHeight: number;
  /** Room to keep beside its box across the ranks (left and right of it
   *  top to bottom), past any loops' room, for what it draws there */
  beside?: { before: number; after: number };
  /** The side its loops back to it are on, as a node's (after where none
   *  is given) */
  loopSide?: 'before' | 'after';
  /** Its shapes in its box: those under the edges, and those over them;
   *  `loopRoom` is how far past its box on their side its loops reach */
  draw: (box: Box, loopRoom: number) => { under: Shape[]; over: Shape[] };
}

export interface Box { x: number; y: number; width: number; height: number }

export interface Graph {
  direction: Direction;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Outermost first, each before those inside it */
  clusters: GraphCluster[];
  /** Space around the drawing; the flowchart's margin where none is given */
  margin?: number;
  /** Whether a node's several loops back to it each have a place of their
   *  own along its side (a flowchart's share one). An edge from a cluster
   *  back to it is a loop beside its box either way, with room kept for it
   *  and its label */
  clusterLoops?: boolean;
}

/** The size and face a style gives a whole label */
export interface LabelStyle { size?: number; bold?: boolean; italic?: boolean; lineHeight?: number }

/** An edge label laid out: its lines, their runs where some are styled,
 *  the size and face of its text, and the size of its box */
export interface EdgeLabel {
  lines: string[];
  runs?: TextRun[][];
  size: number;
  lineHeight: number;
  bold?: boolean;
  italic?: boolean;
  width: number;
  height: number;
}

/** An edge label's lines and the size of its box: in its style's size and
 *  face where it has one, each styled piece in its own */
export function edgeLabel(label: string, spans?: readonly LabelSpan[], style: LabelStyle = {}): EdgeLabel {
  const size = style.size ?? T.labelFontSize, lineHeight = style.lineHeight ?? T.labelLineHeight * size / T.labelFontSize;
  const face = { ...(style.bold ? { bold: true } : {}), ...(style.italic ? { italic: true } : {}) };
  if (spans) {
    const l = layoutSpans(spans, { size, lineHeight, bold: !!style.bold, italic: !!style.italic }, T.wrapWidth);
    return { lines: l.lines, runs: l.runs, size, lineHeight, ...face, width: l.width + 2 * T.labelPadX, height: l.height + 2 * T.labelPadY };
  }
  const lines = wrapLabel(label, size, T.wrapWidth, style.bold, style.italic);
  return { lines, size, lineHeight, ...face, width: linesWidth(lines, size, style.bold, style.italic) + 2 * T.labelPadX, height: lines.length * lineHeight + 2 * T.labelPadY };
}

/** An edge label's text shape at (x, y) */
function edgeLabelText(l: EdgeLabel, x: number, y: number, color: string): Shape {
  return { kind: 'text', x, y, lines: l.lines, ...(l.runs ? { runs: l.runs } : {}), size: l.size, ...(l.bold ? { bold: true } : {}), ...(l.italic ? { italic: true } : {}), anchor: 'middle', color, lineHeight: l.lineHeight };
}

/** How far apart along a side `side` long a node's (or cluster's) several
 *  loops are, their labels as deep along it as `labelDepth` at most, where
 *  the graph spreads them (clusterLoops) */
export function loopStep(labelDepth: number, side: number): number {
  return Math.max(2 * Math.min(side / 4, T.loopSize) + T.portGap, labelDepth + T.labelPadY * 2);
}

/** The graph as a scene */
export function renderGraph(graph: Graph): Scene {
  const dir = graph.direction;
  const vertical = dir === 'TB' || dir === 'BT';
  const clusters = new Map(graph.clusters.map(c => [c.id, c]));

  // Empty clusters hold a placeholder, so they have a box and edges to
  // them an end
  const placeholders = new Set<string>();
  const memberNodes = new Map<string, string[]>();
  for (const c of graph.clusters) memberNodes.set(c.id, [...c.nodes]);
  const firstNode = (id: string): string | undefined => {
    const c = clusters.get(id)!;
    return memberNodes.get(id)![0] ?? c.children.map(firstNode).find(Boolean);
  };
  for (const c of graph.clusters) {
    if (firstNode(c.id) === undefined) {
      const key = '\u0000placeholder:' + c.id;
      placeholders.add(key);
      memberNodes.get(c.id)!.push(key);
    }
  }

  const placed = new Map(graph.nodes.map(n => [n.id, n]));
  const selfLoops = new Set(graph.edges.filter(e => e.from === e.to).map(e => e.from));
  const clusterOf = new Map<string, string>();
  for (const c of graph.clusters) for (const n of memberNodes.get(c.id)!) clusterOf.set(n, c.id);

  // Layout's sizes are as drawn top to bottom: across, then down the ranks
  const across = (w: number, h: number) => vertical ? w : h;
  const down = (w: number, h: number) => vertical ? h : w;
  /** A node's whole box, as drawn: its shape and the room beside it */
  const boxSize = (n: GraphNode) => {
    const b = n.beside;
    if (!b) return { w: n.width, h: n.height };
    return vertical ? { w: n.width + b.before + b.after, h: Math.max(n.height, b.depth) } : { w: Math.max(n.width, b.depth), h: n.height + b.before + b.after };
  };
  const layoutNodes: LayoutNodeInput[] = [];
  for (const [id, n] of placed) {
    const extra = selfLoops.has(id) ? 2 * T.loopSize : 0;
    const { w, h } = boxSize(n);
    layoutNodes.push({ id, width: across(w + (vertical ? extra : 0), h + (vertical ? 0 : extra)), height: down(w, h), cluster: clusterOf.get(id) });
  }
  for (const key of placeholders) layoutNodes.push({ id: key, width: across(T.placeholderSize, T.placeholderSize), height: down(T.placeholderSize, T.placeholderSize), cluster: clusterOf.get(key) });

  // An edge to or from a cluster is laid out as edges to its members that
  // nothing else in it leads to (from those that lead nowhere else in it),
  // so the cluster sits wholly after (before) the other end; the first is
  // the one drawn
  const members = (id: string): string[] => [...memberNodes.get(id)!, ...clusters.get(id)!.children.flatMap(members)];
  const ends = (id: string, side: 'from' | 'to'): string[] => {
    if (!clusters.has(id)) return [id];
    const inside = new Set(members(id));
    const linked = new Set(graph.edges.filter(e => inside.has(e.from) && inside.has(e.to) && e.from !== e.to).map(e => side === 'to' ? e.to : e.from));
    const free = [...inside].filter(n => !linked.has(n));
    return free.length ? free : [[...inside][0]];
  };
  const labels = graph.edges.map(e => e.label && !e.invisible ? edgeLabel(e.label, e.labelSpans, e.labelStyle) : undefined);
  const layoutEdges: LayoutEdgeInput[] = [];
  /** Each edge's index among layout's edges: its drawn one */
  const drawnAs: number[] = [];
  /** A cluster's loops: their room after its box (the loop's reach and
   *  its label), the edges, and their labels' greatest depth along it */
  const clusterLoop = (e: GraphEdge) => e.from === e.to && clusters.has(e.from);
  const loopRoom = new Map<string, number>();
  const loopsOf = new Map<string, { edges: number[]; labelDepth: number }>();
  graph.edges.forEach((e, i) => {
    const l = labels[i];
    if (clusterLoop(e)) {
      drawnAs.push(layoutEdges.length);
      const room = T.loopSize * 1.25 + (l ? across(l.width, l.height) : 0) + T.labelPadX;
      loopRoom.set(e.from, Math.max(loopRoom.get(e.from) ?? 0, room));
      const loops = loopsOf.get(e.from) ?? { edges: [], labelDepth: 0 };
      loops.edges.push(i);
      loops.labelDepth = Math.max(loops.labelDepth, l ? down(l.width, l.height) : 0);
      loopsOf.set(e.from, loops);
      return;
    }
    const froms = ends(e.from, 'from'), tos = ends(e.to, 'to');
    drawnAs.push(layoutEdges.length);
    let first = true;
    // An edge to a cluster is as many as it has ends: those too count
    if (layoutEdges.length + froms.length * tos.length > MAX_LAYOUT_EDGES) throw new MermaidError('Too many edges to draw, counting those to subgraphs\' members');
    for (const f of froms) for (const t of tos) {
      layoutEdges.push({ from: f, to: t, minlen: e.minlen, weight: e.invisible || !first ? 1 : 2, label: first && l ? { width: across(l.width, l.height), height: down(l.width, l.height) } : undefined });
      first = false;
    }
  });
  const layoutClusters: LayoutClusterInput[] = graph.clusters.map(c => ({ id: c.id, parent: c.parent, titleWidth: c.titleWidth, titleHeight: c.titleHeight,
    before: (c.loopSide === 'before' ? loopRoom.get(c.id) ?? 0 : 0) + (c.beside?.before ?? 0) || undefined,
    after: (c.loopSide !== 'before' ? loopRoom.get(c.id) ?? 0 : 0) + (c.beside?.after ?? 0) || undefined }));
  const layout = layeredLayout(layoutNodes, layoutEdges, layoutClusters, {
    nodeSep: T.nodeSep, rankSep: T.rankSep, edgeSep: T.edgeSep, clusterPad: T.clusterPad,
    titleSide: dir === 'TB' ? 'rank-start' : dir === 'BT' ? 'rank-end' : 'order-start',
  });

  // From layout's frame (x across, y down the ranks) to the drawing's
  const W = vertical ? layout.width : layout.height, H = vertical ? layout.height : layout.width;
  const M = graph.margin ?? T.margin;
  const tf = (p: Point): Point => {
    let x = vertical ? p.x : p.y, y = vertical ? p.y : p.x;
    if (dir === 'BT') y = H - y;
    if (dir === 'RL') x = W - x;
    return { x: x + M, y: y + M };
  };
  // Each node's shape's center: its box's, moved off the room beside it
  const center = new Map<string, Point>();
  for (const [id, p] of layout.nodes) {
    // (across the ranks is never flipped)
    const c = tf(p), b = placed.get(id)?.beside;
    const shift = b ? (b.before - b.after) / 2 : 0;
    center.set(id, vertical ? { x: c.x + shift, y: c.y } : { x: c.x, y: c.y + shift });
  }
  const boxes = new Map<string, Box>();
  for (const [id, b] of layout.clusters) {
    const a = tf({ x: b.x, y: b.y }), c = tf({ x: b.x + b.width, y: b.y + b.height });
    let x = Math.min(a.x, c.x), w = Math.abs(c.x - a.x);
    // Wide enough for its title
    const need = clusters.get(id)!.titleWidth + 2 * T.clusterPad;
    if (w < need) { x -= (need - w) / 2; w = need; }
    boxes.set(id, { x, y: Math.min(a.y, c.y), width: w, height: Math.abs(c.y - a.y) });
  }

  const shapes: Shape[] = [];
  // Clusters, outermost first
  const depth = (id: string): number => { let d = 0; for (let p = clusters.get(id)!.parent; p; p = clusters.get(p)!.parent) d++; return d; };
  const clusterIds = [...boxes.keys()].sort((a, b) => depth(a) - depth(b));
  // Titles over the edges, as an edge coming in from above, at a member,
  // can run under one
  const titleShapes: Shape[] = [];
  for (const id of clusterIds) {
    const { under, over } = clusters.get(id)!.draw(boxes.get(id)!, loopRoom.get(id) ?? 0);
    pushAll(shapes, under);
    pushAll(titleShapes, over);
  }

  // Edges, under the nodes. Each leaves its node through the side facing
  // the way it runs along the ranks, and enters through the side facing
  // back, at a port of its own: a side's edges spread across it in the
  // order of where they go, so they fan out without crossing there.
  const axis: Point = dir === 'TB' ? { x: 0, y: 1 } : dir === 'BT' ? { x: 0, y: -1 } : dir === 'LR' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const perp: Point = { x: Math.abs(axis.y), y: Math.abs(axis.x) };
  const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
  const outlineOf = (id: string): { c: Point; outline: ReadonlyArray<readonly [number, number]>; span: number } => {
    if (clusters.has(id)) {
      const b = boxes.get(id)!;
      return { c: boxCenter(id), outline: [[-b.width / 2, -b.height / 2], [b.width / 2, -b.height / 2], [b.width / 2, b.height / 2], [-b.width / 2, b.height / 2]], span: (vertical ? b.width : b.height) * 0.8 };
    }
    const n = placed.get(id);
    return { c: center.get(id)!, outline: n?.outline ?? [[-1, -1], [1, -1], [1, 1], [-1, 1]], span: n ? n.portSpan : 0 };
  };
  interface End { edge: number; at: 'start' | 'end'; toward: number; side: number }
  const ports = new Map<string, Point>(); // edge index + at -> point
  const faces = new Map<string, { id: string; list: End[] }>(); // side and id -> ends
  const routes: Array<{ inner: Point[]; side0: number; side1: number; direct0?: Point; direct1?: Point } | undefined> = [];
  graph.edges.forEach((e, i) => {
    if (e.invisible || (e.from === e.to && !clusters.has(e.from)) || clusterLoop(e)) { routes.push(undefined); return; }
    const pts = layout.edges[drawnAs[i]].points.map(tf);
    const inner = pts.slice(1, -1);
    // Points inside an end's box (an edge to a cluster runs to a member
    // inside it) are dropped
    const inBox = (id: string, p: Point) => {
      const b = boxes.get(id);
      return !!b && p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height;
    };
    while (inner.length && clusters.has(e.from) && inBox(e.from, inner[0])) inner.shift();
    while (inner.length && clusters.has(e.to) && inBox(e.to, inner[inner.length - 1])) inner.pop();
    const c0 = outlineOf(e.from).c, c1 = outlineOf(e.to).c;
    const next = inner[0] ?? c1, prev = inner[inner.length - 1] ?? c0;
    const side0 = Math.sign(dot({ x: next.x - c0.x, y: next.y - c0.y }, axis)) || 1;
    const side1 = -(Math.sign(dot({ x: c1.x - prev.x, y: c1.y - prev.y }, axis)) || 1);
    // A cluster's box reached from beside it, not from a rank before or
    // after it, is entered (left) through the side facing that point
    const beside = (id: string, p: Point): Point | undefined => {
      const b = boxes.get(id);
      if (!b || !clusters.has(id)) return undefined;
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
      const key = end.side + ':' + id;
      const face = faces.get(key) ?? { id, list: [] };
      face.list.push(end);
      faces.set(key, face);
    };
    if (direct0) ports.set(i + 'start', direct0);
    else push(e.from, { edge: i, at: 'start', toward: dot(next, perp), side: side0 });
    if (direct1) ports.set(i + 'end', direct1);
    else push(e.to, { edge: i, at: 'end', toward: dot(prev, perp), side: side1 });
  });
  for (const { id, list } of faces.values()) {
    const { c, outline, span } = outlineOf(id);
    list.sort((p, q) => p.toward - q.toward || p.edge - q.edge);
    const gap = list.length > 1 ? Math.min(T.portGap, span / (list.length - 1)) : 0;
    list.forEach((end, k) => {
      const offset = (k - (list.length - 1) / 2) * gap;
      const origin = { x: c.x + perp.x * offset, y: c.y + perp.y * offset };
      const dirn = { x: axis.x * end.side, y: axis.y * end.side };
      const abs = outline.map(([x, y]) => [x + c.x, y + c.y] as const);
      ports.set(end.edge + end.at, (placed.get(id)?.onOutline ? outerExit : rayExit)(origin, dirn, abs));
    });
  }
  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  graph.edges.forEach((e, i) => {
    if (e.invisible) return;
    const { color, width } = e;
    const paint: Paint = { fill: 'none', stroke: color, strokeWidth: width, dash: e.dash };
    const headSize = T.arrowLength * Math.max(1, Math.sqrt(width / T.edgeWidth));
    const route = routes[i];
    if (!route) { drawSelfLoop(e, i); return; }
    const { inner, side0, side1, direct0, direct1 } = route;
    const start = ports.get(i + 'start')!, end = ports.get(i + 'end')!;
    // A side entry's tangent is across the ranks, out of (into) the box
    const acrossOf = (p: Point, id: string, sign: number): Point => {
      const c = boxCenter(id);
      const s = (Math.sign(dot({ x: p.x - c.x, y: p.y - c.y }, perp)) || 1) * sign;
      return { x: perp.x * s, y: perp.y * s };
    };
    const n0 = direct0 ? acrossOf(direct0, e.from, 1) : { x: axis.x * side0, y: axis.y * side0 };
    const n1 = direct1 ? acrossOf(direct1, e.to, -1) : { x: -axis.x * side1, y: -axis.y * side1 };
    // Shorten each end with a head so the line stops at the head's base; a
    // straight-line edge along its runs, which may be shorter than a head
    const cut = (end: EdgeEnd) => end === 'arrow' ? headSize * 0.85 : end === 'circle' ? T.circleHead * 2 : 0;
    // A linear or step edge runs in straight lines from port to port
    // through layout's points, its heads along its first and last runs. A
    // step edge leaves and enters straight out of its node's side, for a
    // run longer than its head, so its head isn't laid along the side
    const stepped = e.curve === 'step' || e.curve === 'stepBefore' || e.curve === 'stepAfter';
    // Each run no longer than half the room before the next point (the
    // other end where none is between), so the edge never turns back
    const next = inner[0] ?? end, prev = inner[inner.length - 1] ?? start;
    const stub0 = Math.min(cut(e.tail) + headSize, Math.max(0, dot({ x: next.x - start.x, y: next.y - start.y }, n0)) / 2);
    const stub1 = Math.min(cut(e.head) + headSize, Math.max(0, dot({ x: end.x - prev.x, y: end.y - prev.y }, n1)) / 2);
    const lines = polyline(e.curve, stepped
      ? [start, { x: start.x + n0.x * stub0, y: start.y + n0.y * stub0 }, ...inner, { x: end.x - n1.x * stub1, y: end.y - n1.y * stub1 }, end]
      : [start, ...inner, end]);
    const tStart = lines ? lines.t0 : n0;
    const tEnd = lines ? lines.t1 : n1;
    const a = { x: start.x + tStart.x * cut(e.tail), y: start.y + tStart.y * cut(e.tail) };
    const z = { x: end.x - tEnd.x * cut(e.head), y: end.y - tEnd.y * cut(e.head) };
    const path = lines ? trimLines(lines.pts, cut(e.tail), cut(e.head)) : [a, ...inner, z];
    edgeShapes.push({ kind: 'path', d: lines ? linesPath(path) : smoothPath(path, tStart, tEnd, axis), paint });
    pushHead(edgeShapes, e.head, end, tEnd, color, width, headSize);
    pushHead(edgeShapes, e.tail, start, { x: -tStart.x, y: -tStart.y }, color, width, headSize);
    const l = labels[i];
    if (l) {
      const lp = layout.edges[drawnAs[i]].label;
      const at = lp ? tf(lp) : midpoint(path);
      labelShapes.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
      labelShapes.push(edgeLabelText(l, at.x, at.y, e.labelColor ?? T.labelColor));
    }
  });

  function boxCenter(id: string): Point {
    const b = boxes.get(id)!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }

  function drawSelfLoop(e: GraphEdge, i: number) {
    // A node's, or a cluster's box's
    const cluster = clusters.has(e.from), n = placed.get(e.from);
    let c = cluster ? boxCenter(e.from) : center.get(e.from)!;
    const w = cluster ? boxes.get(e.from)!.width : n!.width, h = cluster ? boxes.get(e.from)!.height : n!.height, s = T.loopSize;
    const { color, width } = e;
    const headSize = T.arrowLength;
    // Out of the right side (bottom, left to right), or the side before it
    // where the node says, around, and back in; a cluster's no bigger
    // than a node's would be
    const sgn = (cluster ? clusters.get(e.from)!.loopSide : n!.loopSide) === 'before' ? -1 : 1;
    let qx = cluster ? Math.min(w / 4, s) : w / 4, qy = cluster ? Math.min(h / 4, s) : h / 4;
    // A node's several loops, where the graph spreads them: each in a
    // place of its own along its side, loopStep apart, as a cluster's; on a
    // side too short for that, each leaves a stretch of the side of its own
    // and fans out to its label, the labels loopStep apart
    let fan = 0, open = 0;
    const nodeLoops = !cluster && graph.clusterLoops ? graph.edges.map((x, j) => x.from === e.from && x.to === e.from ? j : -1).filter(j => j >= 0) : [];
    if (nodeLoops.length > 1) {
      const count = nodeLoops.length, at = nodeLoops.indexOf(i) - (count - 1) / 2;
      const side = vertical ? h : w;
      const step = loopStep(maxOf(nodeLoops.map(j => labels[j] ? down(labels[j]!.width, labels[j]!.height) : 0), 0), side);
      const stretch = Math.min(step, side / count);
      if (stretch < step) {
        if (vertical) qy = stretch * 0.35; else qx = stretch * 0.35;
        // Its far end opened out, so it reads as a loop
        open = s * 0.4;
      } else if (vertical) qy = Math.min(qy, s); else qx = Math.min(qx, s);
      c = vertical ? { x: c.x, y: c.y + at * stretch } : { x: c.x + at * stretch, y: c.y };
      fan = at * (step - stretch);
    }
    // A cluster's loops one after another along its side, each with room
    // for its own and its label; on a side too short for that, as a node's
    // several: each from a stretch of the side of its own, out to its label
    if (cluster) {
      const loops = loopsOf.get(e.from)!, count = loops.edges.length, at = loops.edges.indexOf(i) - (count - 1) / 2;
      const side = vertical ? h : w;
      const step = loopStep(loops.labelDepth, side);
      const stretch = Math.min(step, side / count);
      if (stretch < step) {
        if (vertical) qy = stretch * 0.35; else qx = stretch * 0.35;
        open = s * 0.4;
        fan = at * (step - stretch);
      }
      c = vertical ? { x: c.x, y: c.y + at * stretch } : { x: c.x + at * stretch, y: c.y };
    }
    // Its control points moved along the side: toward its label, and apart
    const f = vertical ? { x: 0, y: fan - open } : { x: fan - open, y: 0 };
    const g = vertical ? { x: 0, y: fan + open } : { x: fan + open, y: 0 };
    let out = vertical ? { x: c.x + sgn * w / 2, y: c.y - qy } : { x: c.x + qx, y: c.y + sgn * h / 2 };
    let back = vertical ? { x: c.x + sgn * w / 2, y: c.y + qy } : { x: c.x - qx, y: c.y + sgn * h / 2 };
    const dir = vertical ? { x: -sgn, y: 0 } : { x: 0, y: -sgn };
    // On a node's outline where it asks (its box may stand well off it),
    // and short of it by its own end mark's length, none for a headless
    // loop, as a cluster's, whose loop also draws its tail; a node's keeps
    // an arrowhead's room either way
    const exact = !cluster && !!n!.onOutline;
    if (exact) {
      const abs = n!.outline.map(([x, y]) => [x + c.x, y + c.y] as const);
      const side = { x: -dir.x, y: -dir.y };
      out = outerExit(vertical ? { x: c.x, y: out.y } : { x: out.x, y: c.y }, side, abs);
      back = outerExit(vertical ? { x: c.x, y: back.y } : { x: back.x, y: c.y }, side, abs);
    }
    const markRoom = (m: EdgeEnd) => m === 'arrow' ? headSize * 0.85 : m === 'circle' ? T.circleHead * 2 : 0;
    const room = exact || cluster ? markRoom(e.head) : headSize * 0.85;
    const tip = { x: back.x - dir.x * room, y: back.y - dir.y * room };
    const tailRoom = cluster ? markRoom(e.tail) : 0;
    const start = out;
    out = { x: out.x - dir.x * tailRoom, y: out.y - dir.y * tailRoom };
    let k = vertical ? { x: sgn * s * 1.6, y: 0 } : { x: 0, y: sgn * s * 1.6 };
    let kTip = k;
    // A cluster's curve reaches no further from its side than its label
    // stands (1.25 loop sizes), less a little: its control points as far out
    // as each other, brought in until the curve as drawn is short of it
    if (cluster) {
      const a0 = tailRoom, a3 = room, target = s * 1.25 - 2;
      let reach = s * 1.6;
      const peak = (kk: number) => {
        let m = 0;
        for (let j = 1; j < 40; j++) {
          const t = j / 40, u = 1 - t;
          m = Math.max(m, u * u * u * a0 + 3 * u * u * t * kk + 3 * u * t * t * kk + t * t * t * a3);
        }
        return m;
      };
      for (let j = 0; j < 8 && peak(reach) > target; j++) reach *= target / peak(reach);
      const nrm = { x: -dir.x, y: -dir.y };
      k = { x: nrm.x * (reach - a0), y: nrm.y * (reach - a0) };
      kTip = { x: nrm.x * (reach - a3), y: nrm.y * (reach - a3) };
    }
    // In straight lines for a linear or step curve: out, across, and back,
    // its far run a loop's size past the side, short of its label
    const far = (vertical ? c.x + sgn * w / 2 : c.y + sgn * h / 2) + sgn * s;
    // A loop fanned out to its label turns toward it halfway out
    const half = (vertical ? c.x + sgn * w / 2 : c.y + sgn * h / 2) + sgn * s / 2;
    const at2 = (p: Point, a: number, b: number): Point => vertical ? { x: a, y: p.y + b } : { x: p.x + b, y: a };
    const d = polyline(e.curve, [out, tip])
      ? linesPath(fan ? [out, at2(out, half, 0), at2(out, half, fan), at2(out, far, fan), at2(tip, far, fan), at2(tip, half, fan), at2(tip, half, 0), tip]
        : vertical ? [out, { x: far, y: out.y }, { x: far, y: tip.y }, tip] : [out, { x: out.x, y: far }, { x: tip.x, y: far }, tip])
      : 'M' + num(out.x) + ' ' + num(out.y) + ' C' + num(out.x + k.x + f.x) + ' ' + num(out.y + k.y + f.y) + ' ' + num(tip.x + kTip.x + g.x) + ' ' + num(tip.y + kTip.y + g.y) + ' ' + num(tip.x) + ' ' + num(tip.y);
    edgeShapes.push({ kind: 'path', d, paint: { fill: 'none', stroke: color, strokeWidth: width, dash: e.dash } });
    pushHead(edgeShapes, e.head, back, dir, color, width, headSize);
    if (cluster) pushHead(edgeShapes, e.tail, start, dir, color, width, headSize);
    const l = labels[i];
    if (l) {
      const at = vertical ? { x: c.x + sgn * w / 2 + sgn * s * 1.25 + sgn * l.width / 2, y: c.y + fan } : { x: c.x + fan, y: c.y + sgn * h / 2 + sgn * s * 1.25 + sgn * l.height / 2 };
      labelShapes.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
      labelShapes.push(edgeLabelText(l, at.x, at.y, e.labelColor ?? T.labelColor));
    }
  }

  pushAll(shapes, edgeShapes);
  pushAll(shapes, titleShapes);
  // Nodes
  for (const [id, n] of placed) pushAll(shapes, n.draw(center.get(id)!.x, center.get(id)!.y));
  pushAll(shapes, labelShapes);

  const { width, height } = fitShapes(shapes, M);
  return { width, height, background: THEME.background, shapes };
}

/** An edge's points as d3's linear or step curve joins them (step turning
 *  halfway across, stepBefore at its start, stepAfter at its end, each in
 *  the picture's x then y), without corners a run of no length leaves, and
 *  the way it leaves its first point and enters its last; undefined for a
 *  smooth curve, or none */
function polyline(curve: string | undefined, points: Point[]): { pts: Point[]; t0: Point; t1: Point } | undefined {
  if (curve !== 'linear' && curve !== 'step' && curve !== 'stepBefore' && curve !== 'stepAfter') return undefined;
  if (points.length < 2) return undefined;
  const pts: Point[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    if (curve === 'step') { const mx = (p.x + q.x) / 2; pts.push({ x: mx, y: p.y }, { x: mx, y: q.y }); }
    else if (curve === 'stepBefore') pts.push({ x: p.x, y: q.y });
    else if (curve === 'stepAfter') pts.push({ x: q.x, y: p.y });
    pts.push(q);
  }
  for (let i = pts.length - 1; i > 0; i--) if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) < 1e-6) pts.splice(i, 1);
  // Ends that meet leave no run to draw: the smooth curve draws it
  if (pts.length < 2) return undefined;
  const dirOf = (from: Point, to: Point): Point | undefined => {
    const l = Math.hypot(to.x - from.x, to.y - from.y);
    return l > 1e-6 ? { x: (to.x - from.x) / l, y: (to.y - from.y) / l } : undefined;
  };
  let t0: Point | undefined, t1: Point | undefined;
  for (let i = 1; i < pts.length && !t0; i++) t0 = dirOf(pts[0], pts[i]);
  for (let i = pts.length - 2; i >= 0 && !t1; i--) t1 = dirOf(pts[i], pts[pts.length - 1]);
  return { pts, t0: t0 ?? { x: 0, y: 1 }, t1: t1 ?? { x: 0, y: 1 } };
}

/** The line through `pts` with d0 cut from its start and d1 from its end,
 *  along its runs */
function trimLines(pts: Point[], d0: number, d1: number): Point[] {
  const cutFrom = (list: Point[], d: number): Point[] => {
    const out = [...list];
    if (out.length < 2) return out;
    while (d > 0 && out.length > 2) {
      const l = Math.hypot(out[1].x - out[0].x, out[1].y - out[0].y);
      if (l > d) break;
      d -= l;
      out.shift();
    }
    const l = Math.hypot(out[1].x - out[0].x, out[1].y - out[0].y) || 1;
    const k = Math.min(d, l) / l;
    out[0] = { x: out[0].x + (out[1].x - out[0].x) * k, y: out[0].y + (out[1].y - out[0].y) * k };
    return out;
  };
  return cutFrom(cutFrom(pts, d0).reverse(), d1).reverse();
}

function linesPath(pts: Point[]): string {
  return pts.map((p, k) => (k ? ' L' : 'M') + num(p.x) + ' ' + num(p.y)).join('');
}

/** An edge's end mark at `tip`, pointing along `dir`: an arrowhead `size`
 *  long, a circle or cross `scale` times its size */
export function pushHead(out: Shape[], kind: EdgeEnd, tip: Point, dir: Point, color: string, width: number, size: number, scale = 1): void {
  const n = { x: -dir.y, y: dir.x };
  if (kind === 'arrow') {
    const half = size * T.arrowWidthRatio / 2;
    const base = { x: tip.x - dir.x * size, y: tip.y - dir.y * size };
    out.push({ kind: 'polygon', points: [[tip.x, tip.y], [base.x + n.x * half, base.y + n.y * half], [base.x - n.x * half, base.y - n.y * half]], paint: { fill: color, stroke: color, strokeWidth: Math.min(width, 1) } });
  } else if (kind === 'circle') {
    const r = T.circleHead * scale;
    out.push({ kind: 'ellipse', cx: tip.x - dir.x * r, cy: tip.y - dir.y * r, rx: r, ry: r, paint: { fill: THEME.background, stroke: color, strokeWidth: width } });
  } else if (kind === 'cross') {
    const s = T.crossHead / 2 * scale;
    const c = { x: tip.x - dir.x * s * 1.4, y: tip.y - dir.y * s * 1.4 };
    const u = { x: (dir.x + n.x) * s * 0.7071, y: (dir.y + n.y) * s * 0.7071 }, v = { x: (dir.x - n.x) * s * 0.7071, y: (dir.y - n.y) * s * 0.7071 };
    const paint = { fill: 'none', stroke: color, strokeWidth: Math.max(width, 1.5) };
    out.push({ kind: 'line', x1: c.x - u.x, y1: c.y - u.y, x2: c.x + u.x, y2: c.y + u.y, paint });
    out.push({ kind: 'line', x1: c.x - v.x, y1: c.y - v.y, x2: c.x + v.x, y2: c.y + v.y, paint });
  }
}
