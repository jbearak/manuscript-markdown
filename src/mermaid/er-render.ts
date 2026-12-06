// An entity relationship diagram drawn, as Mermaid draws one: an entity
// with no attributes a box with its name in the middle; one with
// attributes its name over a table, one row per attribute in turn shaded,
// in columns of type, name, keys and comment (the last two only where an
// attribute has one), each column as wide as its widest text and the
// columns widened alike where the name is wider. Laid out by
// layered-layout.ts as a class diagram is (top to bottom, transposed for
// the other directions), with subgraphs as its clusters, titled boxes.
//
// A relationship runs from its first entity to its second, solid where
// identifying, dashed where not, its label on the line on white. Each end
// has its cardinality's crow's-foot marks, drawn as lines, circles and
// curves (no SVG markers), measured back from the box along the line:
// exactly one two bars, zero or one a bar and a circle, one or more a bar
// and a crow's foot, zero or more a circle and a crow's foot, its toes on
// the box. A relationship to a subgraph is laid out as ones to its members
// that nothing in it leads to (from those that lead nowhere in it), and
// drawn to its box.

import { maxOf, pushAll } from '../arrays';
import { MAX_EDGES, MermaidError, type StyleProps } from './common';
import type { Cardinality, ErDiagram, ErEntity } from './er-parse';
import { fitShapes, midpoint, rayExit, selfLoop, selfLoopRoom, smoothPath } from './drawing';
import { layeredLayout, type LayoutClusterInput, type LayoutEdgeInput, type LayoutNodeInput, type Point } from './layered-layout';
import { num, type Paint, type Scene, type Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const T = THEME.er;

interface Placed {
  w: number;
  h: number;
  cluster?: string;
  /** Its shapes, drawn at its center */
  draw: (cx: number, cy: number) => Shape[];
}

function mergeStyle(...styles: StyleProps[]): StyleProps {
  const out: StyleProps = {};
  for (const s of styles) Object.assign(out, s);
  return out;
}

/** An entity's box: its name alone, or over its attributes' table; at
 *  least `minW` wide and `minH` tall, a table's header taller for it */
function entityBox(e: ErEntity, style: StyleProps, minW: number, minH: number): Placed {
  const color = style.color ?? T.textColor;
  const name = e.label.split('\n');
  const nameW = linesWidth(name, T.nameFontSize, true);
  const outline: Paint = { fill: 'none', stroke: style.stroke ?? T.boxStroke, strokeWidth: style.strokeWidth ?? T.boxStrokeWidth, dash: style.dash };
  const headerFill = style.fill ?? T.headerFill;
  const nameText = (cx: number, y: number): Shape => ({ kind: 'text', x: cx, y, lines: name, size: T.nameFontSize, bold: true, italic: style.italic, anchor: 'middle', color, lineHeight: T.nameLineHeight });

  if (!e.attributes.length) {
    const w = Math.max(T.minWidth, nameW + 2 * T.plainPadX, minW), h = Math.max(name.length * T.nameLineHeight + 2 * T.plainPadY, minH);
    return {
      w, h, cluster: e.subgraph, draw: (cx, cy) => [
        { kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint: { fill: headerFill } },
        { kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint: outline },
        nameText(cx, cy),
      ],
    };
  }

  // The table's cells: type, name, keys and comment of each row
  const rows = e.attributes.map(a => [a.type, a.name, a.keys.join(', '), a.comment].map(s => s ? s.split('\n') : []));
  const present = [true, true, rows.some(r => r[2].length > 0), rows.some(r => r[3].length > 0)];
  const cols = present.map((p, c) => p ? maxOf(rows.map(r => linesWidth(r[c], T.attrFontSize)), 0) + 2 * T.cellPadX : 0);
  const tableW = cols.reduce((s, w) => s + w, 0);
  const spare = Math.max(nameW + 2 * T.plainPadX, minW) - tableW;
  if (spare > 0) {
    const n = present.filter(Boolean).length;
    for (let c = 0; c < 4; c++) if (present[c]) cols[c] += spare / n;
  }
  const w = cols.reduce((s, x) => s + x, 0);
  const rowH = rows.map(r => maxOf(r.map(c => c.length), 1) * T.attrLineHeight + 2 * T.rowPadY);
  const rowsH = rowH.reduce((s, x) => s + x, 0);
  const headH = Math.max(name.length * T.nameLineHeight + 2 * T.namePadY, minH - rowsH);
  const h = headH + rowsH;
  return {
    w, h, cluster: e.subgraph, draw: (cx, cy) => {
      const x = cx - w / 2, y = cy - h / 2;
      const divider: Paint = { fill: 'none', stroke: outline.stroke, strokeWidth: T.dividerWidth };
      const out: Shape[] = [{ kind: 'rect', x, y, w, h: headH, paint: { fill: headerFill } }];
      const texts: Shape[] = [nameText(cx, y + headH / 2)];
      let ry = y + headH;
      rows.forEach((r, i) => {
        // Rows shaded in turn, the first light; a fill of the entity's own
        // shades every other row, as Mermaid's does
        const fill = i % 2 === 0 ? T.rowOdd : style.fill ?? T.rowEven;
        out.push({ kind: 'rect', x, y: ry, w, h: rowH[i], paint: { fill } });
        let cxp = x;
        r.forEach((lines, c) => {
          if (lines.length) {
            texts.push({ kind: 'text', x: cxp + T.cellPadX, y: ry + rowH[i] / 2, lines, size: T.attrFontSize, anchor: 'start', color: c === 3 ? style.color ?? T.commentColor : color, lineHeight: T.attrLineHeight });
          }
          cxp += cols[c];
        });
        out.push({ kind: 'line', x1: x, y1: ry, x2: x + w, y2: ry, paint: divider });
        ry += rowH[i];
      });
      let colX = x;
      for (let c = 0; c < 3; c++) {
        colX += cols[c];
        if (present[c + 1]) out.push({ kind: 'line', x1: colX, y1: y + headH, x2: colX, y2: y + h, paint: divider });
      }
      out.push({ kind: 'rect', x, y, w, h, paint: outline });
      pushAll(out, texts);
      return out;
    },
  };
}

/** A cardinality's marks at `tip`, on a box's edge, the line coming in
 *  along `dir` (into the box) */
function pushMarks(out: Shape[], kind: Cardinality, tip: Point, dir: Point): void {
  const n = { x: -dir.y, y: dir.x };
  const at = (back: number, side: number): Point => ({ x: tip.x - dir.x * back + n.x * side, y: tip.y - dir.y * back + n.y * side });
  const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.markWidth };
  const bar = (back: number) => {
    const a = at(back, T.barSpread), b = at(back, -T.barSpread);
    out.push({ kind: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y, paint });
  };
  const circle = (back: number) => {
    const c = at(back, 0);
    out.push({ kind: 'ellipse', cx: c.x, cy: c.y, rx: T.circleRadius, ry: T.circleRadius, paint: { fill: THEME.background, stroke: T.edgeColor, strokeWidth: T.markWidth } });
  };
  // Two toes, each a curve from the box out to a point on the line, as
  // Mermaid's (quadratic, here written as cubic)
  const crow = () => {
    const L = T.crowLength, s = T.crowSpread;
    const p = (back: number, side: number) => { const q = at(back, side); return num(q.x) + ' ' + num(q.y); };
    out.push({
      kind: 'path', paint,
      d: 'M' + p(0, s) + ' C' + p(L / 3, s) + ' ' + p(2 * L / 3, 2 * s / 3) + ' ' + p(L, 0) + ' C' + p(2 * L / 3, -2 * s / 3) + ' ' + p(L / 3, -s) + ' ' + p(0, -s),
    });
  };
  switch (kind) {
    case 'only-one': for (const b of T.oneBars) bar(b); break;
    case 'zero-or-one': bar(T.zeroOrOneBar); circle(T.zeroOrOneCircle); break;
    case 'one-or-more': crow(); bar(T.oneOrMoreBar); break;
    case 'zero-or-more': crow(); circle(T.zeroOrMoreCircle); break;
    case 'md-parent': break;
  }
}

/** The entity relationship diagram as a scene */
export function renderErDiagram(d: ErDiagram): Scene {
  const dir = d.direction;
  const vertical = dir === 'TB' || dir === 'BT';

  const rels = d.relationships;
  const labels = rels.map(r => {
    if (!r.label) return undefined;
    const lines = wrapText(r.label, T.labelFontSize, T.wrapWidth);
    return { lines, width: linesWidth(lines, T.labelFontSize) + 2 * T.labelPadX, height: lines.length * T.labelLineHeight + 2 * T.labelPadY };
  });
  // An entity's relationships to itself, as loops out of one side, each
  // in a band of the side of its own (see selfLoop), the side long enough
  // for each band to hold its two ends' marks apart
  const loopsOf = new Map<string, number[]>();
  rels.forEach((r, i) => { if (r.from === r.to && d.entities.has(r.from)) loopsOf.set(r.from, [...(loopsOf.get(r.from) ?? []), i]); });
  const loopLabels = (id: string) => (loopsOf.get(id) ?? []).map(i => labels[i]);

  const nodes = new Map<string, Placed>();
  for (const e of d.entities.values()) {
    const style = mergeStyle(d.classDefs.get('default') ?? {}, ...e.classes.map(k => d.classDefs.get(k) ?? {}), e.style);
    const loopSide = (loopsOf.get(e.id)?.length ?? 0) * T.loopBand;
    // Wide enough across the ranks for its relationships' ends to be
    // portGapMin apart, all of them on one face: those in and out can be,
    // where layout reverses some to break a cycle
    const ends = rels.filter(r => (r.from === e.id) !== (r.to === e.id)).length;
    const portSide = ends > 1 ? (ends - 1) * T.portGapMin / T.portSpan : 0;
    nodes.set(e.id, entityBox(e, style, vertical ? portSide : loopSide, vertical ? loopSide : portSide));
  }

  // A subgraph's entities, and those of the subgraphs in it; an empty one
  // holds a placeholder, so it has a box and relationships to it an end
  const children = new Map<string, string[]>();
  for (const sg of d.subgraphs.values()) children.set(sg.id, []);
  for (const e of d.entities.values()) if (e.subgraph) children.get(e.subgraph)!.push(e.id);
  for (const sg of d.subgraphs.values()) if (sg.parent) children.get(sg.parent)!.push(sg.id);
  const members = (id: string): string[] => children.get(id)!.flatMap(c => d.subgraphs.has(c) ? members(c) : [c]);
  const placeholders: LayoutNodeInput[] = [];
  for (const sg of d.subgraphs.values()) {
    if (members(sg.id).length === 0) {
      const key = '\u0000placeholder:' + sg.id;
      children.get(sg.id)!.push(key);
      placeholders.push({ id: key, width: T.placeholderSize, height: T.placeholderSize, cluster: sg.id });
    }
  }

  const across = (w: number, h: number) => vertical ? w : h;
  const down = (w: number, h: number) => vertical ? h : w;
  const layoutNodes: LayoutNodeInput[] = [];
  for (const [id, p] of nodes) {
    const { out, along } = selfLoopRoom(loopLabels(id), vertical, T.loopSize, vertical ? p.h : p.w);
    layoutNodes.push({ id, width: across(p.w, p.h) + 2 * out, height: Math.max(down(p.w, p.h), along), cluster: p.cluster });
  }
  pushAll(layoutNodes, placeholders);

  const ends = (id: string, side: 'from' | 'to'): string[] => {
    if (!d.subgraphs.has(id)) return [id];
    const inside = members(id);
    if (!inside.length) return ['\u0000placeholder:' + id];
    const set = new Set(inside);
    const linked = new Set(rels.filter(r => set.has(r.from) && set.has(r.to) && r.from !== r.to).map(r => side === 'to' ? r.to : r.from));
    const free = inside.filter(n => !linked.has(n));
    return free.length ? free : [inside[0]];
  };
  const layoutEdges: LayoutEdgeInput[] = [];
  /** Each relationship's index among layout's edges: its drawn one */
  const drawnAs: number[] = [];
  rels.forEach((r, i) => {
    const lb = labels[i];
    const froms = ends(r.from, 'from'), tos = ends(r.to, 'to');
    drawnAs.push(layoutEdges.length);
    if (layoutEdges.length + froms.length * tos.length > 2 * MAX_EDGES) throw new MermaidError('Too many relationships to draw, counting those to subgraphs\' entities');
    let first = true;
    for (const f of froms) for (const t of tos) {
      layoutEdges.push({ from: f, to: t, minlen: 1, weight: first ? 2 : 1, label: first && lb ? { width: across(lb.width, lb.height), height: down(lb.width, lb.height) } : undefined });
      first = false;
    }
  });
  // A title's room: its width in Calibri, and some to spare for a wider font
  const titleWidth = (lines: string[]) => linesWidth(lines, T.titleFontSize, true) * T.fallbackSlack;
  const titleLines = (id: string) => {
    const t = d.subgraphs.get(id)!.title;
    return t ? wrapText(t, T.titleFontSize, T.wrapWidth * 1.5, true) : [];
  };
  const layoutClusters: LayoutClusterInput[] = [...d.subgraphs.values()].map(sg => {
    const lines = titleLines(sg.id);
    return { id: sg.id, parent: sg.parent, titleWidth: titleWidth(lines), titleHeight: lines.length ? lines.length * T.titleLineHeight + T.titleGap : 0 };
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
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const [id, b] of layout.clusters) {
    const p = tf({ x: b.x, y: b.y }), q = tf({ x: b.x + b.width, y: b.y + b.height });
    let x = Math.min(p.x, q.x), w = Math.abs(q.x - p.x);
    const need = titleWidth(titleLines(id)) + 2 * T.clusterPad;
    if (w < need) { x -= (need - w) / 2; w = need; }
    boxes.set(id, { x, y: Math.min(p.y, q.y), w, h: Math.abs(q.y - p.y) });
  }

  const shapes: Shape[] = [];
  // Subgraphs, outermost first (parents come first), their titles at the
  // top left, over the edges, on the box's fill
  const titleShapes: Shape[] = [];
  for (const sg of d.subgraphs.values()) {
    const b = boxes.get(sg.id);
    if (!b) continue;
    const style = mergeStyle(...sg.classes.map(c => d.classDefs.get(c) ?? {}), sg.style);
    const fill = style.fill ?? T.clusterFill;
    shapes.push({ kind: 'rect', x: b.x, y: b.y, w: b.w, h: b.h, r: T.clusterRadius, paint: { fill, stroke: style.stroke ?? T.clusterStroke, strokeWidth: style.strokeWidth ?? T.clusterStrokeWidth, dash: style.dash } });
    const lines = titleLines(sg.id);
    if (lines.length) {
      const ty = b.y + T.clusterPad * 0.6 + lines.length * T.titleLineHeight / 2;
      const tw = linesWidth(lines, T.titleFontSize, true), th = lines.length * T.titleLineHeight;
      if (fill !== 'none') titleShapes.push({ kind: 'rect', x: b.x + T.clusterPad - 3, y: ty - th / 2, w: tw + 6, h: th, r: 2, paint: { fill } });
      titleShapes.push({ kind: 'text', x: b.x + T.clusterPad, y: ty, lines, size: T.titleFontSize, bold: true, anchor: 'start', color: style.color ?? T.titleColor, lineHeight: T.titleLineHeight });
    }
  }

  // Each relationship leaves its box through the side facing the way it
  // runs along the ranks, and enters through the side facing back, at a
  // port of its own: a side's ends spread across it in the order of where
  // they go
  const axis: Point = dir === 'TB' ? { x: 0, y: 1 } : dir === 'BT' ? { x: 0, y: -1 } : dir === 'LR' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const perp: Point = { x: Math.abs(axis.y), y: Math.abs(axis.x) };
  const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
  const boxOf = (id: string): { x: number; y: number; w: number; h: number } => {
    const b = boxes.get(id);
    if (b) return b;
    const p = nodes.get(id)!, c = center.get(id)!;
    return { x: c.x - p.w / 2, y: c.y - p.h / 2, w: p.w, h: p.h };
  };
  const mid = (id: string): Point => { const b = boxOf(id); return { x: b.x + b.w / 2, y: b.y + b.h / 2 }; };
  const outline = (id: string): Array<[number, number]> => {
    const b = boxOf(id);
    return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  };
  // A point in a subgraph's box, or beside it, level with it along the
  // ranks: on the way from a member out of the box, which the line, drawn
  // from the box's side, doesn't go through
  const inBox = (id: string, p: Point) => {
    const b = boxes.get(id);
    return !!b && (vertical ? p.y > b.y && p.y < b.y + b.h : p.x > b.x && p.x < b.x + b.w);
  };
  interface End { edge: number; at: 'start' | 'end'; toward: number; side: number }
  const faces = new Map<string, End[]>();
  const routes: Array<{ inner: Point[]; side0: number; side1: number } | undefined> = [];
  rels.forEach((r, i) => {
    if (r.from === r.to) { routes.push(undefined); return; }
    const inner = layout.edges[drawnAs[i]].points.map(tf).slice(1, -1);
    // Points in or beside an end's subgraph box are dropped
    while (inner.length && inBox(r.from, inner[0])) inner.shift();
    while (inner.length && inBox(r.to, inner[inner.length - 1])) inner.pop();
    const c0 = mid(r.from), c1 = mid(r.to);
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
    const b = boxOf(id), c = mid(id);
    const span = (vertical ? b.w : b.h) * T.portSpan;
    list.sort((p, q) => p.toward - q.toward || p.edge - q.edge);
    const gap = list.length > 1 ? Math.min(T.portGap, span / (list.length - 1)) : 0;
    list.forEach((end, k) => {
      const offset = (k - (list.length - 1) / 2) * gap;
      ports.set(end.edge + end.at, rayExit({ x: c.x + perp.x * offset, y: c.y + perp.y * offset }, { x: axis.x * end.side, y: axis.y * end.side }, outline(id)));
    });
  }

  const edgeShapes: Shape[] = [], labelShapes: Shape[] = [];
  const pushLabel = (i: number, at: Point) => {
    const lb = labels[i];
    if (!lb) return;
    labelShapes.push({ kind: 'rect', x: at.x - lb.width / 2, y: at.y - lb.height / 2, w: lb.width, h: lb.height, r: 3, paint: { fill: T.labelFill } });
    labelShapes.push({ kind: 'text', x: at.x, y: at.y, lines: lb.lines, size: T.labelFontSize, anchor: 'middle', color: T.labelColor, lineHeight: T.labelLineHeight });
  };
  rels.forEach((r, i) => {
    const paint: Paint = { fill: 'none', stroke: T.edgeColor, strokeWidth: T.edgeWidth, dash: r.identifying ? undefined : T.dashed };
    const route = routes[i];
    if (!route) { drawLoop(i, paint); return; }
    const start = ports.get(i + 'start')!, end = ports.get(i + 'end')!;
    const tStart = { x: axis.x * route.side0, y: axis.y * route.side0 }, tEnd = { x: -axis.x * route.side1, y: -axis.y * route.side1 };
    // Straight out of each box for as long as its marks reach, so they sit
    // on a straight line, where the line bends at all and has room: a
    // layout point closer to the box than that, but the label's, is dropped
    // The label where layout put it, unless that's beside a subgraph end,
    // off the line drawn: then on the line's middle
    const lp = layout.edges[drawnAs[i]].label;
    const labelAt = lp && !inBox(r.from, tf(lp)) && !inBox(r.to, tf(lp)) ? tf(lp) : undefined;
    const path = [start, ...route.inner, end];
    if (route.inner.length || Math.abs(dot({ x: end.x - start.x, y: end.y - start.y }, perp)) > 0.5) {
      const reach = (c: Cardinality) => c === 'md-parent' ? 0 : T.markReach;
      const room = (p: Point, q: Point) => Math.abs(dot({ x: q.x - p.x, y: q.y - p.y }, axis));
      const isLabel = (p: Point) => !!labelAt && Math.abs(p.x - labelAt.x) < 0.01 && Math.abs(p.y - labelAt.y) < 0.01;
      const r0 = reach(r.fromCardinality), r1 = reach(r.toCardinality);
      while (r0 && path.length > 2 && !isLabel(path[1]) && room(start, path[1]) < r0 + T.stubSlack) path.splice(1, 1);
      while (r1 && path.length > 2 && !isLabel(path[path.length - 2]) && room(path[path.length - 2], end) < r1 + T.stubSlack) path.splice(path.length - 2, 1);
      if (r0 && room(start, path[1]) > r0 + (path.length === 2 ? r1 : 0) + T.stubSlack) path.splice(1, 0, { x: start.x + tStart.x * r0, y: start.y + tStart.y * r0 });
      const last = path[path.length - 2];
      if (r1 && room(last, end) > r1 + T.stubSlack) path.splice(path.length - 1, 0, { x: end.x - tEnd.x * r1, y: end.y - tEnd.y * r1 });
    }
    edgeShapes.push({ kind: 'path', d: smoothPath(path, tStart, tEnd, axis), paint });
    pushMarks(edgeShapes, r.fromCardinality, start, { x: -tStart.x, y: -tStart.y });
    pushMarks(edgeShapes, r.toCardinality, end, tEnd);
    pushLabel(i, labelAt ?? midpoint(path));
  });

  /** A relationship of an entity to itself: a loop in its band of the side */
  function drawLoop(i: number, paint: Paint) {
    const r = rels[i];
    const p = nodes.get(r.from)!, c = center.get(r.from)!;
    const { start, back, out, label } = selfLoop(c, p.w, p.h, loopsOf.get(r.from)!.indexOf(i), loopLabels(r.from), vertical, T.loopSize);
    const into = { x: -out.x, y: -out.y };
    // Straight out of the box as far as each end's marks reach, then a
    // curve between, whose control points reach only as far as keeps it
    // short of the label (a cubic bulges three quarters of its reach)
    const reachOf = (c: Cardinality) => c === 'md-parent' ? 0 : T.markReach;
    const r0 = reachOf(r.fromCardinality), r1 = reachOf(r.toCardinality);
    const a = { x: start.x + out.x * r0, y: start.y + out.y * r0 }, z = { x: back.x + out.x * r1, y: back.y + out.y * r1 };
    const k = Math.max(0, (T.loopSize * 1.25 - 2 - Math.max(r0, r1)) / 0.75);
    const at = (q: Point, by = 0) => num(q.x + out.x * by) + ' ' + num(q.y + out.y * by);
    edgeShapes.push({ kind: 'path', d: 'M' + at(start) + ' L' + at(a) + ' C' + at(a, k) + ' ' + at(z, k) + ' ' + at(z) + ' L' + at(back), paint });
    pushMarks(edgeShapes, r.fromCardinality, start, into);
    pushMarks(edgeShapes, r.toCardinality, back, into);
    if (label) pushLabel(i, label);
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
