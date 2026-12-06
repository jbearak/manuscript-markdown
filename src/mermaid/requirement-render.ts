// A requirement diagram drawn, as Mermaid draws one: each requirement or
// element a box with its type in guillemets («Functional Requirement»,
// «Element») over its name in bold, both centered, then, below a divider
// where it has any, its fields (ID, Text, Risk, Verification; Type, Doc
// Ref) left-aligned, one under another, a long one wrapped. Laid out by
// layered-layout.ts as a class diagram is (top to bottom, transposed for
// the other directions).
//
// A relationship runs from its source to its target, so the source is
// above it top to bottom, with its type in guillemets («satisfies») on the
// line, on white. Contains is solid, with a crossed circle at the
// container's end; the others are dashed, with an open arrow at the
// target, as Mermaid's markers are, here drawn as an ellipse and lines. A
// relationship of a box to itself is a loop beside it (see drawing.ts).

import { pushAll } from '../arrays';
import type { StyleProps } from './common';
import { fitShapes, loopPath, midpoint, rayExit, selfLoop, selfLoopRoom, smoothPath } from './drawing';
import { layeredLayout, type LayoutEdgeInput, type LayoutNodeInput, type Point } from './layered-layout';
import type { RequirementDiagram, RequirementNode } from './requirement-parse';
import type { Paint, Scene, Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const T = THEME.requirement;

interface Placed {
  w: number;
  h: number;
  /** Its shapes, drawn at its center */
  draw: (cx: number, cy: number) => Shape[];
}

function mergeStyle(...styles: StyleProps[]): StyleProps {
  const out: StyleProps = {};
  for (const s of styles) Object.assign(out, s);
  return out;
}

/** A requirement's or element's box, sized to its text, at least `minW`
 *  wide and `minH` tall: a box with fields keeps its text at the top, one
 *  without in the middle */
function requirementBox(n: RequirementNode, style: StyleProps, minW: number, minH: number): Placed {
  const color = style.color ?? T.textColor;
  const type = ('«' + n.type + '»').split('\n');
  const name = n.label.split('\n');
  const fields = n.fields.map(([k, v]) => wrapText(k + ': ' + v, T.fieldFontSize, T.wrapWidth, style.bold));
  let tw = Math.max(linesWidth(type, T.typeFontSize, style.bold), linesWidth(name, T.nameFontSize, true));
  for (const f of fields) tw = Math.max(tw, linesWidth(f, T.fieldFontSize, style.bold));
  const w = Math.max(T.minWidth, tw + 2 * T.padX, minW);
  const head = 2 * T.padY + type.length * T.typeLineHeight + name.length * T.nameLineHeight;
  const body = fields.length ? T.fieldGap + T.padY + fields.reduce((s, f) => s + f.length * T.fieldLineHeight, 0) : 0;
  const h = Math.max(head + body, minH);
  return {
    w, h, draw: (cx, cy) => {
      const x = cx - w / 2, y = cy - h / 2 + (fields.length ? 0 : (h - head) / 2);
      const paint: Paint = { fill: style.fill ?? T.boxFill, stroke: style.stroke ?? T.boxStroke, strokeWidth: style.strokeWidth ?? T.boxStrokeWidth, dash: style.dash };
      const out: Shape[] = [{ kind: 'rect', x, y: cy - h / 2, w, h, paint }];
      let at = y + T.padY;
      out.push({ kind: 'text', x: cx, y: at + type.length * T.typeLineHeight / 2, lines: type, size: T.typeFontSize, bold: style.bold, italic: style.italic, anchor: 'middle', color: style.color ?? T.typeColor, lineHeight: T.typeLineHeight });
      at += type.length * T.typeLineHeight;
      out.push({ kind: 'text', x: cx, y: at + name.length * T.nameLineHeight / 2, lines: name, size: T.nameFontSize, bold: true, italic: style.italic, anchor: 'middle', color, lineHeight: T.nameLineHeight });
      if (!fields.length) return out;
      out.push({ kind: 'line', x1: x, y1: y + head, x2: x + w, y2: y + head, paint: { fill: 'none', stroke: paint.stroke, strokeWidth: T.dividerWidth } });
      at = y + head + T.fieldGap;
      for (const lines of fields) {
        out.push({ kind: 'text', x: x + T.padX, y: at + lines.length * T.fieldLineHeight / 2, lines, size: T.fieldFontSize, bold: style.bold, italic: style.italic, anchor: 'start', color, lineHeight: T.fieldLineHeight });
        at += lines.length * T.fieldLineHeight;
      }
      return out;
    },
  };
}

/** How far back from the box a relationship's line stops for its mark */
const markLength = (contains: boolean) => contains ? 2 * T.containsRadius + 1 : 0;

/** The crossed circle at a container's end, its edge just off the box at
 *  `tip`, the line coming in along `dir` (into the box) */
function pushContains(out: Shape[], tip: Point, dir: Point): void {
  const r = T.containsRadius;
  const c = { x: tip.x - dir.x * (r + 1), y: tip.y - dir.y * (r + 1) };
  const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.edgeWidth };
  out.push({ kind: 'ellipse', cx: c.x, cy: c.y, rx: r, ry: r, paint: { fill: THEME.background, stroke: T.edgeColor, strokeWidth: T.edgeWidth } });
  out.push({ kind: 'line', x1: c.x - dir.x * r, y1: c.y - dir.y * r, x2: c.x + dir.x * r, y2: c.y + dir.y * r, paint });
  out.push({ kind: 'line', x1: c.x + dir.y * r, y1: c.y - dir.x * r, x2: c.x - dir.y * r, y2: c.y + dir.x * r, paint });
}

/** The open arrow at a target, its point at `tip`, pointing along `dir` */
function pushArrow(out: Shape[], tip: Point, dir: Point): void {
  const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.edgeWidth };
  for (const side of [1, -1]) {
    const x1 = tip.x - dir.x * T.arrowLength - dir.y * T.arrowSpread * side, y1 = tip.y - dir.y * T.arrowLength + dir.x * T.arrowSpread * side;
    out.push({ kind: 'line', x1, y1, x2: tip.x, y2: tip.y, paint });
  }
}

/** The requirement diagram as a scene */
export function renderRequirementDiagram(d: RequirementDiagram): Scene {
  const dir = d.direction;
  const vertical = dir === 'TB' || dir === 'BT';

  const rels = d.relationships;
  const nodes = new Map<string, Placed>();
  for (const [id, n] of d.nodes) {
    const style = mergeStyle(d.classDefs.get('default') ?? {}, ...n.classes.map(k => d.classDefs.get(k) ?? {}), n.style);
    // Wide enough across the ranks for its relationships' ends to be
    // portGapMin apart, all of them on one face, so their marks stay apart
    const ends = rels.filter(r => (r.from === id) !== (r.to === id)).length;
    const portSide = ends > 1 ? (ends - 1) * T.portGapMin / T.portSpan : 0;
    nodes.set(id, requirementBox(n, style, vertical ? portSide : 0, vertical ? 0 : portSide));
  }
  const labels = rels.map(r => {
    const lines = ['«' + r.type + '»'];
    return { lines, width: linesWidth(lines, T.labelFontSize) + 2 * T.labelPadX, height: lines.length * T.labelLineHeight + 2 * T.labelPadY };
  });

  // A box's relationships to itself: loops out of its right side (its
  // bottom, left to right), each in a band of the side of its own
  const loopsOf = new Map<string, number[]>();
  rels.forEach((r, i) => { if (r.from === r.to) loopsOf.set(r.from, [...(loopsOf.get(r.from) ?? []), i]); });
  const loopLabels = (id: string) => (loopsOf.get(id) ?? []).map(i => labels[i]);

  // Layout's sizes are as drawn top to bottom: across, then down the ranks
  const across = (w: number, h: number) => vertical ? w : h;
  const down = (w: number, h: number) => vertical ? h : w;
  const layoutNodes: LayoutNodeInput[] = [];
  for (const [id, p] of nodes) {
    const { out, along } = selfLoopRoom(loopLabels(id), vertical, T.loopSize, vertical ? p.h : p.w);
    layoutNodes.push({ id, width: across(p.w, p.h) + 2 * out, height: Math.max(down(p.w, p.h), along) });
  }
  const layoutEdges: LayoutEdgeInput[] = rels.map((r, i) => {
    const lb = labels[i];
    return { from: r.from, to: r.to, minlen: 1, weight: 1, label: { width: across(lb.width, lb.height), height: down(lb.width, lb.height) } };
  });
  const layout = layeredLayout(layoutNodes, layoutEdges, [], { nodeSep: T.nodeSep, rankSep: T.rankSep, edgeSep: T.edgeSep, clusterPad: 0, titleSide: 'rank-start' });

  // From layout's frame (x across, y down the ranks) to the drawing's
  const W = vertical ? layout.width : layout.height, H = vertical ? layout.height : layout.width;
  const tf = (p: Point): Point => {
    let x = vertical ? p.x : p.y, y = vertical ? p.y : p.x;
    if (dir === 'BT') y = H - y;
    if (dir === 'RL') x = W - x;
    return { x, y };
  };
  const center = new Map<string, Point>();
  for (const [id, p] of layout.nodes) center.set(id, tf(p));

  // Each relationship leaves its box through the side facing the way it
  // runs along the ranks, and enters through the side facing back, at a
  // port of its own: a side's ends spread across it in the order of where
  // they go
  const axis: Point = dir === 'TB' ? { x: 0, y: 1 } : dir === 'BT' ? { x: 0, y: -1 } : dir === 'LR' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const perp: Point = { x: Math.abs(axis.y), y: Math.abs(axis.x) };
  const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
  const outline = (id: string): Array<[number, number]> => {
    const p = nodes.get(id)!, c = center.get(id)!;
    return [[c.x - p.w / 2, c.y - p.h / 2], [c.x + p.w / 2, c.y - p.h / 2], [c.x + p.w / 2, c.y + p.h / 2], [c.x - p.w / 2, c.y + p.h / 2]];
  };
  interface End { edge: number; at: 'start' | 'end'; toward: number; side: number }
  const faces = new Map<string, End[]>();
  const routes: Array<{ inner: Point[]; side0: number; side1: number } | undefined> = [];
  rels.forEach((r, i) => {
    if (r.from === r.to) { routes.push(undefined); return; }
    const inner = layout.edges[i].points.map(tf).slice(1, -1);
    const c0 = center.get(r.from)!, c1 = center.get(r.to)!;
    const next = inner[0] ?? c1, prev = inner[inner.length - 1] ?? c0;
    const side0 = Math.sign(dot({ x: next.x - c0.x, y: next.y - c0.y }, axis)) || 1;
    const side1 = -(Math.sign(dot({ x: c1.x - prev.x, y: c1.y - prev.y }, axis)) || 1);
    routes.push({ inner, side0, side1 });
    const push = (id: string, end: End) => {
      const key = id + '\u0001' + end.side;
      const list = faces.get(key) ?? [];
      list.push(end);
      faces.set(key, list);
    };
    push(r.from, { edge: i, at: 'start', toward: dot(next, perp), side: side0 });
    push(r.to, { edge: i, at: 'end', toward: dot(prev, perp), side: side1 });
  });
  const ports = new Map<string, Point>();
  for (const [key, list] of faces) {
    const id = key.slice(0, key.indexOf('\u0001'));
    const p = nodes.get(id)!, c = center.get(id)!;
    const span = (vertical ? p.w : p.h) * T.portSpan;
    list.sort((a, b) => a.toward - b.toward || a.edge - b.edge);
    const gap = list.length > 1 ? Math.min(T.portGap, span / (list.length - 1)) : 0;
    list.forEach((end, k) => {
      const offset = (k - (list.length - 1) / 2) * gap;
      ports.set(end.edge + end.at, rayExit({ x: c.x + perp.x * offset, y: c.y + perp.y * offset }, { x: axis.x * end.side, y: axis.y * end.side }, outline(id)));
    });
  }

  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  const pushLabel = (i: number, at: Point) => {
    const lb = labels[i];
    labelShapes.push({ kind: 'rect', x: at.x - lb.width / 2, y: at.y - lb.height / 2, w: lb.width, h: lb.height, r: 3, paint: { fill: T.labelFill } });
    labelShapes.push({ kind: 'text', x: at.x, y: at.y, lines: lb.lines, size: T.labelFontSize, anchor: 'middle', color: T.labelColor, lineHeight: T.labelLineHeight });
  };
  rels.forEach((r, i) => {
    const contains = r.type === 'contains';
    const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.edgeWidth, dash: contains ? undefined : T.dashed };
    const route = routes[i];
    if (!route) {
      // A loop in its band of the side
      const p = nodes.get(r.from)!, c = center.get(r.from)!;
      const { start, back, out: o, reach, label } = selfLoop(c, p.w, p.h, loopsOf.get(r.from)!.indexOf(i), loopLabels(r.from), vertical, T.loopSize);
      const into = { x: -o.x, y: -o.y };
      const a = { x: start.x + o.x * markLength(contains), y: start.y + o.y * markLength(contains) };
      edgeShapes.push({ kind: 'path', d: loopPath(a, back, reach), paint });
      if (contains) pushContains(edgeShapes, start, into);
      else pushArrow(edgeShapes, back, into);
      if (label) pushLabel(i, label);
      return;
    }
    const start = ports.get(i + 'start')!, end = ports.get(i + 'end')!;
    const tStart = { x: axis.x * route.side0, y: axis.y * route.side0 }, tEnd = { x: -axis.x * route.side1, y: -axis.y * route.side1 };
    const a = { x: start.x + tStart.x * markLength(contains), y: start.y + tStart.y * markLength(contains) };
    const path = [a, ...route.inner, end];
    edgeShapes.push({ kind: 'path', d: smoothPath(path, tStart, tEnd, axis), paint });
    if (contains) pushContains(edgeShapes, start, { x: -tStart.x, y: -tStart.y });
    else pushArrow(edgeShapes, end, tEnd);
    const lp = layout.edges[i].label;
    pushLabel(i, lp ? tf(lp) : midpoint(path));
  });

  const shapes: Shape[] = [];
  pushAll(shapes, edgeShapes);
  for (const [id, p] of nodes) {
    const c = center.get(id)!;
    pushAll(shapes, p.draw(c.x, c.y));
  }
  pushAll(shapes, labelShapes);
  const { width, height } = fitShapes(shapes, T.margin);
  return { width, height, background: THEME.background, shapes };
}
