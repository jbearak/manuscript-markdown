// A flowchart drawn where its author placed it (see flowchart-layout.ts):
// each node in its box, its label's lines where the layout puts them, each
// edge along its own points to the tip of its head, its label where the
// layout says, on a canvas of the layout's size. What each node, edge and
// subgraph looks like is flowchart-render.ts's, as auto-layout draws it.

import { pushAll } from '../arrays';
import { midpoint, rayExit } from './drawing';
import type { FlowLayout, NodePlace, Point } from './flowchart-layout';
import { edgeLabel, pushHead, type Box, type EdgeEnd, type GraphCluster, type GraphEdge } from './graph-render';
import { num, textLines, type Paint, type Scene, type Shape, type TextRun } from './scene';
import { capHeight } from './text-metrics';
import { THEME } from './theme';

const T = THEME.flowchart;

/** A label laid out: its size, its text shape's fields but where it's
 *  drawn, and its rules' lines and colors */
export interface PlacedLabel {
  width: number;
  height: number;
  text: { lines: string[]; runs?: TextRun[][]; size: number; bold?: boolean; italic?: boolean; lineHeight: number };
  rules?: Map<number, string | undefined>;
}

/** A node as drawn wherever it's placed */
export interface PlacedNode {
  id: string;
  /** Its label laid out to lines no wider than `maxWidth` */
  label: (maxWidth: number) => PlacedLabel;
  /** Its shapes in a box w by h centered at (cx, cy), around a label tw by
   *  th, and its outline around its center; where its label's center is
   *  from the box's */
  shape: (tw: number, th: number, w: number, h: number) => { outline: ReadonlyArray<readonly [number, number]>; draw: (cx: number, cy: number) => Shape[]; labelDx: number; labelDy: number; noLabel: boolean };
  color: string;
  /** Its rules' color where an <hr> gives none */
  ruleColor: string;
}

/** A text shape of one line whose baseline is at `baseline` */
function lineAt(l: PlacedLabel['text'], i: number, x: number, baseline: number, anchor: 'start' | 'middle', color: string): Shape {
  const runs = l.runs?.[i];
  const size = runs ? runs.reduce((m, r) => Math.max(m, r.size), l.size) : l.size;
  return {
    kind: 'text', x, y: baseline - size * capHeight() / 2, lines: [l.lines[i]], ...(runs ? { runs: [runs] } : {}),
    size: l.size, ...(l.bold ? { bold: true } : {}), ...(l.italic ? { italic: true } : {}), anchor, color, lineHeight: l.lineHeight,
  };
}

/** Each of `count` lines' baselines: those given, then on at the spacing
 *  of the last two (or `step` where one is given) */
function baselinesOf(given: readonly number[], count: number, step: number): number[] {
  const out = given.slice(0, count);
  const gap = given.length > 1 ? given[given.length - 1] - given[given.length - 2] : step;
  while (out.length < count) out.push(out[out.length - 1] + gap);
  return out;
}

/** The flowchart's nodes, edges (in the flowchart's order) and subgraphs,
 *  drawn as `layout` places them */
export function renderPlaced(layout: FlowLayout, nodes: readonly PlacedNode[], edges: readonly GraphEdge[], clusters: readonly GraphCluster[]): Scene {
  const boxes = new Map<string, Box>();
  const outlines = new Map<string, ReadonlyArray<readonly [number, number]>>();
  const warnings: string[] = [];
  /** Its place, and its box: its top left corner and size (readLayout
   *  gives every node and subgraph both) */
  const placeOf = (id: string): NodePlace & { box: Box } => {
    const place = layout.nodes.get(id)!;
    const at = place.at!, size = place.size!;
    return { ...place, box: { x: at.x - size.width / 2, y: at.y - size.height / 2, ...size } };
  };
  const shapes: Shape[] = [], titles: Shape[] = [];
  for (const c of clusters) {
    const b = placeOf(c.id).box;
    boxes.set(c.id, b);
    outlines.set(c.id, [[-b.width / 2, -b.height / 2], [b.width / 2, -b.height / 2], [b.width / 2, b.height / 2], [-b.width / 2, b.height / 2]]);
    const { under, over } = c.draw(b, 0);
    pushAll(shapes, under);
    pushAll(titles, over);
  }

  const nodeShapes: Shape[] = [];
  for (const n of nodes) {
    const place = placeOf(n.id);
    const { x, y, width: w, height: h } = place.box;
    boxes.set(n.id, { x, y, width: w, height: h });
    const left = place.align === 'left';
    const inset = left ? place.inset ?? T.padX : T.padX;
    const given = place.baselines;
    // Lines as written where the layout gives their baselines; wrapped to
    // the box's room where not
    const label = n.label(given ? Infinity : Math.max(1, w - 2 * inset));
    const geo = n.shape(label.width, label.height, w, h);
    outlines.set(n.id, geo.outline);
    const cx = x + w / 2, cy = y + h / 2;
    pushAll(nodeShapes, geo.draw(cx, cy));
    if (geo.noLabel) continue;
    const anchor = left ? 'start' : 'middle';
    const tx = left ? x + inset : cx + geo.labelDx;
    const rule = (ry: number, color: string | undefined): Shape =>
      ({ kind: 'line', x1: x + inset, y1: ry, x2: x + w - inset, y2: ry, paint: { stroke: color ?? n.ruleColor, strokeWidth: 1 } });
    const t = label.text;
    if (given) {
      if (given.length !== t.lines.length) warnings.push(n.id + '\'s label has ' + t.lines.length + ' line' + (t.lines.length > 1 ? 's' : '') + ' (each rule one) and ' + given.length + ' baseline' + (given.length > 1 ? 's' : '') + (given.length < t.lines.length ? ', so the rest follow the last spacing' : ', so the rest are unused'));
      const base = baselinesOf(given, t.lines.length, t.lineHeight);
      t.lines.forEach((line, i) => {
        if (label.rules?.has(i)) nodeShapes.push(rule(y + base[i], label.rules.get(i)));
        else if (line) nodeShapes.push(lineAt(t, i, tx, y + base[i], anchor, n.color));
      });
      continue;
    }
    // A block of lines centered in the box, each rule at its line's middle
    const ty = cy + geo.labelDy;
    nodeShapes.push({ kind: 'text', x: tx, y: ty, ...t, anchor, color: n.color });
    if (label.rules) {
      const heights = textLines({ kind: 'text', x: tx, y: ty, ...t, anchor, color: n.color }).map(l => l.height);
      let top = ty - heights.reduce((s, v) => s + v, 0) / 2;
      heights.forEach((lh, i) => {
        if (label.rules!.has(i)) nodeShapes.push(rule(top + lh / 2, label.rules!.get(i)));
        top += lh;
      });
    }
  }

  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  const center = (id: string): Point => { const b = boxes.get(id)!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** Where a line from `id`'s center toward `to` leaves its outline */
  const exit = (id: string, to: Point): Point => {
    const c = center(id), d = Math.hypot(to.x - c.x, to.y - c.y) || 1;
    return rayExit(c, { x: (to.x - c.x) / d, y: (to.y - c.y) / d }, outlines.get(id)!.map(([px, py]) => [px + c.x, py + c.y] as const));
  };
  edges.forEach((e, i) => {
    if (e.invisible) return;
    const place = layout.edges.get(i);
    // Its points: those given, an end not given where a line from its
    // box's center toward the next point leaves the box; a loop with
    // neither end given has no such line
    const via = place?.via ?? [];
    if (e.from === e.to && !via.length && !(place?.from && place.to)) {
      warnings.push('the loop ' + e.from + '->' + e.from + ' needs via, or both from and to, so it isn\'t drawn');
      return;
    }
    const first = place?.from ?? exit(e.from, via[0] ?? place?.to ?? center(e.to));
    const last = place?.to ?? exit(e.to, via[via.length - 1] ?? first);
    // Its points without one repeated where the last is, so each run has a
    // way it goes; a route of one point has none to draw
    const pts = [first, ...via, last].filter((p, k, all) => !k || p.x !== all[k - 1].x || p.y !== all[k - 1].y);
    if (pts.length < 2) {
      warnings.push('the edge ' + e.from + '->' + e.to + '\'s route is one point, so it isn\'t drawn');
      return;
    }
    const head = layout.head;
    const size = head?.length ?? T.arrowLength * Math.max(1, Math.sqrt(e.width / T.edgeWidth));
    const unit = (a: Point, b: Point): Point => { const d = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }; };
    // Each end short by its mark, along its first (last) run, so the line
    // stops under its head; one under a head @heads sizes runs to its tip
    const cut = (m: EdgeEnd) => m === 'arrow' ? (head ? 0 : size * 0.85) : m === 'circle' ? T.circleHead * 2 : 0;
    const t0 = unit(pts[0], pts[1]), t1 = unit(pts[pts.length - 2], pts[pts.length - 1]);
    const line = pts.map(p => ({ ...p }));
    const room0 = Math.hypot(pts[1].x - first.x, pts[1].y - first.y), room1 = Math.hypot(last.x - pts[pts.length - 2].x, last.y - pts[pts.length - 2].y);
    const c0 = Math.min(cut(e.tail), room0 / 2), c1 = Math.min(cut(e.head), room1 / 2);
    line[0] = { x: first.x + t0.x * c0, y: first.y + t0.y * c0 };
    line[line.length - 1] = { x: last.x - t1.x * c1, y: last.y - t1.y * c1 };
    const paint: Paint = { fill: 'none', stroke: e.color, strokeWidth: e.width, dash: e.dash };
    edgeShapes.push({ kind: 'path', d: line.map((p, k) => (k ? ' L' : 'M') + num(p.x) + ' ' + num(p.y)).join(''), paint });
    const mark = (kind: EdgeEnd, tip: Point, dir: Point) => {
      // A head the layout sizes is drawn at that size exactly, unstroked
      if (head && kind === 'arrow') {
        const n = { x: -dir.y, y: dir.x }, half = head.width / 2;
        const base = { x: tip.x - dir.x * head.length, y: tip.y - dir.y * head.length };
        edgeShapes.push({ kind: 'polygon', points: [[tip.x, tip.y], [base.x + n.x * half, base.y + n.y * half], [base.x - n.x * half, base.y - n.y * half]], paint: { fill: e.color } });
      } else pushHead(edgeShapes, kind, tip, dir, e.color, e.width, size);
    };
    mark(e.head, pts[pts.length - 1], t1);
    mark(e.tail, pts[0], { x: -t0.x, y: -t0.y });
    if (!e.label) return;
    const l = edgeLabel(e.label, e.labelSpans, e.labelStyle);
    const color = e.labelColor ?? T.labelColor;
    const text = { lines: l.lines, ...(l.runs ? { runs: l.runs } : {}), size: l.size, ...(l.bold ? { bold: true } : {}), ...(l.italic ? { italic: true } : {}), lineHeight: l.lineHeight };
    const pin = place?.label;
    if (pin && 'x' in pin) {
      // Its lines from its start, at their baselines, with no fill behind
      // them, as where it's put is its author's to keep clear
      const base = baselinesOf([pin.y], l.lines.length, l.lineHeight);
      l.lines.forEach((_, k) => labelShapes.push(lineAt(text, k, pin.x, base[k], 'start', color)));
      return;
    }
    // At the edge's middle, or moved from it as Wermaid's label dx,dy
    const mid = midpoint(pts);
    const at = pin ? { x: mid.x + pin.dx, y: mid.y + pin.dy } : mid;
    labelShapes.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
    labelShapes.push({ kind: 'text', x: at.x, y: at.y, ...text, anchor: 'middle', color });
  });

  return {
    width: layout.width, height: layout.height, background: THEME.background, // Edges over the nodes, unlike auto layout's: each meets its node where
    // its author says, on its outline, which it's drawn over
    shapes: [...shapes, ...titles, ...nodeShapes, ...edgeShapes, ...labelShapes],
    ...(warnings.length ? { warnings } : {}),
  };
}
