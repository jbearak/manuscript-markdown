// A class diagram drawn, as Mermaid draws one: each class a UML box of
// three compartments (its annotation and name, its attributes, its
// methods), drawn even where empty; a lollipop interface its name; a note a
// box in a note's colors, linked to its class by a dashed line. Laid out by
// layered-layout.ts as a flowchart is (top to bottom, transposed for the
// other directions), with namespaces as its clusters, titled boxes.
//
// A relation runs from its first class to its second, so `A <|-- B` puts A
// above B. Its ends are UML marks, tip on the box, the line stopping at the
// mark's back: a hollow triangle (extension), a filled or hollow diamond
// (composition, aggregation), a filled arrow (dependency, association) and
// a hollow circle (lollipop). A cardinality sits by its own end, beside
// the line; a label on the line, on white.

import { maxOf, pushAll } from '../arrays';
import type { ClassDiagram, ClassMember, ClassNode, RelationEnd } from './class-parse';
import type { StyleProps } from './common';
import { fitShapes, midpoint, rayExit, smoothPath } from './drawing';
import { layeredLayout, type LayoutClusterInput, type LayoutEdgeInput, type LayoutNodeInput, type Point } from './layered-layout';
import { num, type Paint, type Scene, type Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const T = THEME.class;

interface Placed {
  w: number;
  h: number;
  cluster?: string;
  /** Its shapes, drawn at its center */
  draw: (cx: number, cy: number) => Shape[];
}

/** An edge drawn: a relation, or a note's link to its class */
interface Link {
  from: string;
  to: string;
  tail: RelationEnd;
  head: RelationEnd;
  dash?: readonly number[];
  label: string;
  fromCardinality: string;
  toCardinality: string;
  note: boolean;
}

function mergeStyle(...styles: StyleProps[]): StyleProps {
  const out: StyleProps = {};
  for (const s of styles) Object.assign(out, s);
  return out;
}

/** A class's box: its compartments sized to their text */
function classBox(c: ClassNode, style: StyleProps): Placed {
  const color = style.color ?? T.textColor;
  const ann = c.annotations.length ? ('«' + c.annotations[0] + '»').split('\n') : [];
  const name = c.label.split('\n');
  const members = (ms: ClassMember[]) => ms.map(m => ({ member: m, lines: m.text.split('\n') }));
  const attrs = members(c.attributes), methods = members(c.methods);
  let tw = Math.max(linesWidth(ann, T.annotationFontSize), linesWidth(name, T.nameFontSize, true));
  for (const m of [...attrs, ...methods]) tw = Math.max(tw, linesWidth(m.lines, T.memberFontSize, style.bold));
  const w = Math.max(T.minWidth, tw + 2 * T.padX);
  const top = 2 * T.padY + ann.length * T.annotationLineHeight + name.length * T.nameLineHeight;
  const section = (ms: typeof attrs) => ms.length ? 2 * T.padY + ms.reduce((s, m) => s + m.lines.length * T.memberLineHeight, 0) : T.emptyCompartment;
  const mid = section(attrs), h = top + mid + section(methods);
  return {
    w, h, cluster: c.namespace, draw: (cx, cy) => {
      const x = cx - w / 2, y = cy - h / 2;
      const paint: Paint = { fill: style.fill ?? T.boxFill, stroke: style.stroke ?? T.boxStroke, strokeWidth: style.strokeWidth ?? T.boxStrokeWidth, dash: style.dash };
      const line: Paint = { fill: 'none', stroke: paint.stroke, strokeWidth: paint.strokeWidth, dash: paint.dash };
      const out: Shape[] = [{ kind: 'rect', x, y, w, h, paint }];
      let at = y + T.padY;
      if (ann.length) {
        out.push({ kind: 'text', x: cx, y: at + ann.length * T.annotationLineHeight / 2, lines: ann, size: T.annotationFontSize, anchor: 'middle', color: style.color ?? T.annotationColor, lineHeight: T.annotationLineHeight });
        at += ann.length * T.annotationLineHeight;
      }
      out.push({ kind: 'text', x: cx, y: at + name.length * T.nameLineHeight / 2, lines: name, size: T.nameFontSize, bold: true, italic: style.italic, anchor: 'middle', color, lineHeight: T.nameLineHeight });
      const compartment = (ms: typeof attrs, y0: number) => {
        out.push({ kind: 'line', x1: x, y1: y0, x2: x + w, y2: y0, paint: line });
        let my = y0 + T.padY;
        for (const { member, lines } of ms) {
          out.push({ kind: 'text', x: x + T.padX, y: my + lines.length * T.memberLineHeight / 2, lines, size: T.memberFontSize, bold: style.bold, italic: member.classifier === 'abstract' || style.italic, anchor: 'start', color, lineHeight: T.memberLineHeight });
          // A static member underlined, a little below each line's baseline
          if (member.classifier === 'static') {
            lines.forEach((l, i) => {
              const uy = my + (i + 0.5) * T.memberLineHeight + T.memberFontSize * 0.45;
              out.push({ kind: 'line', x1: x + T.padX, y1: uy, x2: x + T.padX + textWidth(l, T.memberFontSize, style.bold), y2: uy, paint: { fill: 'none', stroke: color, strokeWidth: 0.9 } });
            });
          }
          my += lines.length * T.memberLineHeight;
        }
      };
      compartment(attrs, y + top);
      compartment(methods, y + top + mid);
      return out;
    },
  };
}

/** A lollipop interface: its name alone, which its circle is on the line to */
function interfaceBox(label: string): Placed {
  const lines = label.split('\n');
  const w = linesWidth(lines, T.interfaceFontSize) + 2 * T.interfacePad, h = lines.length * T.interfaceLineHeight;
  return {
    w, h, draw: (cx, cy) => [{ kind: 'text', x: cx, y: cy, lines, size: T.interfaceFontSize, anchor: 'middle', color: T.textColor, lineHeight: T.interfaceLineHeight }],
  };
}

function noteBox(text: string, cluster: string | undefined): Placed {
  const lines = text.split('\n');
  const w = linesWidth(lines, T.noteFontSize) + 2 * T.notePadX, h = lines.length * T.noteLineHeight + 2 * T.notePadY;
  return {
    w, h, cluster, draw: (cx, cy) => [
      { kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint: { fill: T.noteFill, stroke: T.noteStroke, strokeWidth: T.noteStrokeWidth } },
      { kind: 'text', x: cx - w / 2 + T.notePadX, y: cy, lines, size: T.noteFontSize, anchor: 'start', color: T.noteColor, lineHeight: T.noteLineHeight },
    ],
  };
}

/** How far a mark reaches back from its tip, where the line stops */
function markLength(kind: RelationEnd): number {
  switch (kind) {
    case 'extension': return T.triangleLength;
    case 'composition': case 'aggregation': return T.diamondLength;
    case 'dependency': return T.arrowLength * (1 - T.arrowNotch);
    case 'lollipop': return 2 * T.lollipopRadius;
    case 'none': return 0;
  }
}

/** A relation's end mark at `tip`, pointing along `dir` (into the box) */
function pushMark(out: Shape[], kind: RelationEnd, tip: Point, dir: Point): void {
  const n = { x: -dir.y, y: dir.x };
  const at = (back: number, side: number): [number, number] => [tip.x - dir.x * back + n.x * side, tip.y - dir.y * back + n.y * side];
  const hollow: Paint = { fill: THEME.background, stroke: T.edgeColor, strokeWidth: T.edgeWidth };
  const filled: Paint = { fill: T.edgeColor, stroke: T.edgeColor, strokeWidth: 1 };
  switch (kind) {
    case 'extension': {
      const l = T.triangleLength, s = T.triangleWidth / 2;
      out.push({ kind: 'polygon', points: [at(0, 0), at(l, s), at(l, -s)], paint: hollow });
      break;
    }
    case 'composition': case 'aggregation': {
      const l = T.diamondLength, s = T.diamondWidth / 2;
      out.push({ kind: 'polygon', points: [at(0, 0), at(l / 2, s), at(l, 0), at(l / 2, -s)], paint: kind === 'composition' ? filled : hollow });
      break;
    }
    case 'dependency': {
      const l = T.arrowLength, s = T.arrowWidth / 2;
      out.push({ kind: 'polygon', points: [at(0, 0), at(l, s), at(l * (1 - T.arrowNotch), 0), at(l, -s)], paint: filled });
      break;
    }
    case 'lollipop': {
      const [cx, cy] = at(T.lollipopRadius, 0);
      out.push({ kind: 'ellipse', cx, cy, rx: T.lollipopRadius, ry: T.lollipopRadius, paint: hollow });
      break;
    }
    case 'none': break;
  }
}

interface Box { x0: number; y0: number; x1: number; y1: number }

/** A cardinality by the end at `tip`, the line coming in along `dir`:
 *  back from the box, beside the line on the side `toward`, where given
 *  (away from the box's other ports), else right of a line running down
 *  or up, above one running across. One that would overlap a cardinality
 *  in `placed` goes to the line's other side, or further back along it. */
function pushCardinality(out: Shape[], placed: Box[], text: string, tip: Point, dir: Point, toward?: Point): void {
  if (!text) return;
  const lines = text.split('\n');
  const w = linesWidth(lines, T.cardinalityFontSize), h = lines.length * T.cardinalityLineHeight;
  let n = toward ?? { x: -dir.y, y: dir.x };
  if (!toward && (Math.abs(n.x) >= Math.abs(n.y) ? n.x < 0 : n.y > 0)) n = { x: -n.x, y: -n.y };
  const along = Math.abs(dir.x) * w + Math.abs(dir.y) * h;
  const back = along / 2 + T.cardinalityGap;
  const side = Math.abs(n.x) * w / 2 + Math.abs(n.y) * h / 2 + T.cardinalityGap + T.triangleWidth / 2;
  const at = (sign: number, step: number): Box & { x: number; y: number } => {
    const x = tip.x - dir.x * (back + step * (along + 2)) + n.x * side * sign, y = tip.y - dir.y * (back + step * (along + 2)) + n.y * side * sign;
    return { x, y, x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
  };
  const clear = (b: Box) => placed.every(q => Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0) <= 0 || Math.min(b.y1, q.y1) - Math.max(b.y0, q.y0) <= 0);
  const tries: Array<[number, number]> = [[1, 0], [-1, 0], [1, 1], [-1, 1], [1, 2], [-1, 2], [1, 3], [-1, 3]];
  const spot = tries.map(([sign, step]) => at(sign, step)).find(clear) ?? at(1, 0);
  placed.push(spot);
  out.push({ kind: 'text', x: spot.x, y: spot.y, lines, size: T.cardinalityFontSize, anchor: 'middle', color: T.labelColor, lineHeight: T.cardinalityLineHeight });
}

/** The class diagram as a scene */
export function renderClassDiagram(d: ClassDiagram): Scene {
  const dir = d.direction;
  const vertical = dir === 'TB' || dir === 'BT';

  const nodes = new Map<string, Placed>();
  for (const c of d.classes.values()) {
    const style = mergeStyle(d.classDefs.get('default') ?? {}, ...c.classes.map(k => d.classDefs.get(k) ?? {}), c.style);
    nodes.set(c.id, classBox(c, style));
  }
  for (const i of d.interfaces) nodes.set(i.id, interfaceBox(i.label));
  for (const n of d.notes) nodes.set(n.id, noteBox(n.text, n.namespace));

  const links: Link[] = d.relations.map(r => ({
    from: r.from, to: r.to, tail: r.tail, head: r.head, dash: r.dashed ? T.dashed : undefined, label: r.label,
    fromCardinality: r.fromCardinality, toCardinality: r.toCardinality, note: false,
  }));
  for (const n of d.notes) {
    if (n.target && d.classes.has(n.target)) links.push({ from: n.id, to: n.target, tail: 'none', head: 'none', dash: T.noteLinkDash, label: '', fromCardinality: '', toCardinality: '', note: true });
  }
  const labels = links.map(l => {
    if (!l.label) return undefined;
    const lines = wrapText(l.label, T.labelFontSize, T.wrapWidth);
    return { lines, width: linesWidth(lines, T.labelFontSize) + 2 * T.labelPadX, height: lines.length * T.labelLineHeight + 2 * T.labelPadY };
  });

  // A class's relations to itself: loops out of its right side (its bottom,
  // left to right), each in a band of the side of its own, its label beside
  // it, the labels spread along the side where its bands are too narrow
  const loopsOf = new Map<string, number[]>();
  links.forEach((l, i) => { if (l.from === l.to) loopsOf.set(l.from, [...(loopsOf.get(l.from) ?? []), i]); });
  /** Labels' size out from the side, and along it */
  const labelOut = (i: number) => labels[i] ? (vertical ? labels[i]!.width : labels[i]!.height) : 0;
  const labelAlong = (i: number) => labels[i] ? (vertical ? labels[i]!.height : labels[i]!.width) + 4 : 0;
  /** Where along its side (from the side's middle) each loop's label goes */
  const loopLabelAt = (id: string): Map<number, number> => {
    const p = nodes.get(id)!, list = loopsOf.get(id)!;
    const len = vertical ? p.h : p.w, band = len / list.length;
    const withLabel = list.filter(i => labels[i]);
    const step = maxOf(withLabel.map(labelAlong), 0);
    const at = new Map(list.map((i, k) => [i, -len / 2 + band * (k + 0.5)]));
    if (band < step) withLabel.forEach((i, k) => at.set(i, (k - (withLabel.length - 1) / 2) * step));
    return at;
  };

  // Layout's sizes are as drawn top to bottom: across, then down the ranks
  const across = (w: number, h: number) => vertical ? w : h;
  const down = (w: number, h: number) => vertical ? h : w;
  const layoutNodes: LayoutNodeInput[] = [];
  for (const [id, p] of nodes) {
    const list = loopsOf.get(id) ?? [];
    // Room for the loops and their labels on both sides, as the box is
    // centered, and for their labels' spread along the side
    const out = list.length ? T.loopSize * 1.25 + maxOf(list.map(labelOut), 0) + 4 : 0;
    // As loopLabelAt spreads them: each as far from the next as the largest
    const withLabel = list.filter(i => labels[i]);
    const spread = withLabel.length * maxOf(withLabel.map(labelAlong), 0);
    layoutNodes.push({ id, width: across(p.w, p.h) + 2 * out, height: Math.max(down(p.w, p.h), spread), cluster: p.cluster });
  }
  const layoutEdges: LayoutEdgeInput[] = links.map((l, i) => {
    const lb = labels[i];
    return { from: l.from, to: l.to, minlen: 1, weight: l.note ? 1 : 2, label: lb ? { width: across(lb.width, lb.height), height: down(lb.width, lb.height) } : undefined };
  });
  // A title's room: its width in Calibri, and some to spare for a wider font
  const titleWidth = (lines: string[]) => linesWidth(lines, T.titleFontSize, true) * T.fallbackSlack;
  const titleLines = (id: string) => {
    const t = d.namespaces.get(id)!.title;
    return t ? wrapText(t, T.titleFontSize, T.wrapWidth * 1.5, true) : [];
  };
  const layoutClusters: LayoutClusterInput[] = [...d.namespaces.values()].map(ns => {
    const lines = titleLines(ns.id);
    return { id: ns.id, parent: ns.parent, titleWidth: titleWidth(lines), titleHeight: lines.length ? lines.length * T.titleLineHeight + T.titleGap : 0 };
  });
  const layout = layeredLayout(layoutNodes, layoutEdges, layoutClusters, {
    nodeSep: T.nodeSep, rankSep: T.rankSep, edgeSep: T.edgeSep, clusterPad: T.clusterPad,
    titleSide: dir === 'TB' ? 'rank-start' : dir === 'BT' ? 'rank-end' : 'order-start',
  });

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

  const shapes: Shape[] = [];
  // Namespaces, outermost first, their titles at the top left, over the
  // edges, on the box's fill
  const depth = (id: string): number => { let k = 0; for (let p = d.namespaces.get(id)!.parent; p; p = d.namespaces.get(p)!.parent) k++; return k; };
  const titleShapes: Shape[] = [];
  for (const id of [...layout.clusters.keys()].sort((a, b) => depth(a) - depth(b))) {
    const b = layout.clusters.get(id)!;
    const p = tf({ x: b.x, y: b.y }), q = tf({ x: b.x + b.width, y: b.y + b.height });
    let x = Math.min(p.x, q.x), w = Math.abs(q.x - p.x);
    const y = Math.min(p.y, q.y), h = Math.abs(q.y - p.y);
    const lines = titleLines(id);
    const need = titleWidth(lines) + 2 * T.clusterPad;
    if (w < need) { x -= (need - w) / 2; w = need; }
    shapes.push({ kind: 'rect', x, y, w, h, r: T.clusterRadius, paint: { fill: T.clusterFill, stroke: T.clusterStroke, strokeWidth: T.clusterStrokeWidth } });
    if (lines.length) {
      const ty = y + T.clusterPad * 0.6 + lines.length * T.titleLineHeight / 2;
      const tw = linesWidth(lines, T.titleFontSize, true), th = lines.length * T.titleLineHeight;
      titleShapes.push({ kind: 'rect', x: x + T.clusterPad - 3, y: ty - th / 2, w: tw + 6, h: th, r: 2, paint: { fill: T.clusterFill } });
      titleShapes.push({ kind: 'text', x: x + T.clusterPad, y: ty, lines, size: T.titleFontSize, bold: true, anchor: 'start', color: T.titleColor, lineHeight: T.titleLineHeight });
    }
  }

  // Each edge leaves its box through the side facing the way it runs
  // along the ranks, and enters through the side facing back, at a port of
  // its own: a side's edges spread across it in the order of where they go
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
  links.forEach((l, i) => {
    if (l.from === l.to) { routes.push(undefined); return; }
    const inner = layout.edges[i].points.map(tf).slice(1, -1);
    const c0 = center.get(l.from)!, c1 = center.get(l.to)!;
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
    push(l.from, { edge: i, at: 'start', toward: dot(next, perp), side: side0 });
    push(l.to, { edge: i, at: 'end', toward: dot(prev, perp), side: side1 });
  });
  const ports = new Map<string, Point>();
  for (const [key, list] of faces) {
    const id = key.slice(0, key.indexOf('\u0001'));
    const p = nodes.get(id)!, c = center.get(id)!;
    const span = (vertical ? p.w : p.h) * 0.7;
    list.sort((a, b) => a.toward - b.toward || a.edge - b.edge);
    const gap = list.length > 1 ? Math.min(T.portGap, span / (list.length - 1)) : 0;
    list.forEach((end, k) => {
      const offset = (k - (list.length - 1) / 2) * gap;
      ports.set(end.edge + end.at, rayExit({ x: c.x + perp.x * offset, y: c.y + perp.y * offset }, { x: axis.x * end.side, y: axis.y * end.side }, outline(id)));
    });
  }

  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  const cards: Box[] = [];
  const pushLabel = (i: number, at: Point) => {
    const lb = labels[i];
    if (!lb) return;
    labelShapes.push({ kind: 'rect', x: at.x - lb.width / 2, y: at.y - lb.height / 2, w: lb.width, h: lb.height, r: 3, paint: { fill: T.labelFill } });
    labelShapes.push({ kind: 'text', x: at.x, y: at.y, lines: lb.lines, size: T.labelFontSize, anchor: 'middle', color: T.labelColor, lineHeight: T.labelLineHeight });
  };
  links.forEach((l, i) => {
    const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.edgeWidth, dash: l.dash };
    const route = routes[i];
    if (!route) { drawLoop(l, i, paint); return; }
    const start = ports.get(i + 'start')!, end = ports.get(i + 'end')!;
    const tStart = { x: axis.x * route.side0, y: axis.y * route.side0 }, tEnd = { x: -axis.x * route.side1, y: -axis.y * route.side1 };
    const a = { x: start.x + tStart.x * markLength(l.tail), y: start.y + tStart.y * markLength(l.tail) };
    const z = { x: end.x - tEnd.x * markLength(l.head), y: end.y - tEnd.y * markLength(l.head) };
    const path = [a, ...route.inner, z];
    edgeShapes.push({ kind: 'path', d: smoothPath(path, tStart, tEnd, axis), paint });
    const back = { x: -tStart.x, y: -tStart.y };
    pushMark(edgeShapes, l.tail, start, back);
    pushMark(edgeShapes, l.head, end, tEnd);
    // A cardinality beside its line on the side the line turns away from,
    // or, where it runs straight on, the side away from its box's middle
    const side = (id: string, p: Point, next: Point): Point | undefined => {
      const turn = dot({ x: next.x - p.x, y: next.y - p.y }, perp);
      const o = Math.abs(turn) > 2 ? -turn : dot({ x: p.x - center.get(id)!.x, y: p.y - center.get(id)!.y }, perp);
      return Math.abs(o) > 1 ? { x: perp.x * Math.sign(o), y: perp.y * Math.sign(o) } : undefined;
    };
    pushCardinality(labelShapes, cards, l.fromCardinality, start, back, side(l.from, start, path[1]));
    pushCardinality(labelShapes, cards, l.toCardinality, end, tEnd, side(l.to, end, path[path.length - 2]));
    const lp = layout.edges[i].label;
    pushLabel(i, lp ? tf(lp) : midpoint(path));
  });

  /** A relation of a class to itself: a loop in its band of the side */
  function drawLoop(l: Link, i: number, paint: Paint) {
    const p = nodes.get(l.from)!, c = center.get(l.from)!;
    const s = T.loopSize;
    const list = loopsOf.get(l.from)!, k = list.indexOf(i);
    // The side's middle, the way along it, and out of it
    const mid = vertical ? { x: c.x + p.w / 2, y: c.y } : { x: c.x, y: c.y + p.h / 2 };
    const u = vertical ? { x: 0, y: 1 } : { x: 1, y: 0 }, o = vertical ? { x: 1, y: 0 } : { x: 0, y: 1 };
    const len = vertical ? p.h : p.w, band = len / list.length, b0 = -len / 2 + band * k;
    const on = (t: number, out: number): Point => ({ x: mid.x + u.x * t + o.x * out, y: mid.y + u.y * t + o.y * out });
    const start = on(b0 + band * 0.2, 0), back = on(b0 + band * 0.8, 0);
    const into = { x: -o.x, y: -o.y };
    const a = { x: start.x + o.x * markLength(l.tail), y: start.y + o.y * markLength(l.tail) };
    const z = { x: back.x + o.x * markLength(l.head), y: back.y + o.y * markLength(l.head) };
    const reach = { x: o.x * s * 1.6, y: o.y * s * 1.6 };
    edgeShapes.push({ kind: 'path', d: 'M' + num(a.x) + ' ' + num(a.y) + ' C' + num(a.x + reach.x) + ' ' + num(a.y + reach.y) + ' ' + num(z.x + reach.x) + ' ' + num(z.y + reach.y) + ' ' + num(z.x) + ' ' + num(z.y), paint });
    pushMark(edgeShapes, l.tail, start, into);
    pushMark(edgeShapes, l.head, back, into);
    pushCardinality(labelShapes, cards, l.fromCardinality, start, into);
    pushCardinality(labelShapes, cards, l.toCardinality, back, into);
    if (labels[i]) pushLabel(i, on(loopLabelAt(l.from).get(i)!, s * 1.25 + labelOut(i) / 2));
  }

  pushAll(shapes, edgeShapes);
  pushAll(shapes, titleShapes);
  for (const [id, p] of nodes) {
    const c = center.get(id)!;
    pushAll(shapes, p.draw(c.x, c.y));
  }
  pushAll(shapes, labelShapes);
  const { width, height } = fitShapes(shapes, T.margin);
  return { width, height, background: THEME.background, shapes };
}
