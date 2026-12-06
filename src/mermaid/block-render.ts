// A block diagram drawn, laid out on Mermaid's grid. Each composite (and
// the diagram itself) places its cells left to right in rows of its
// columns, or in one row where it has none; a block spans the columns it
// asks for, cut to what is left of its row. Within a composite every
// column is as wide as the widest block (by the columns it spans), with
// the padding between cells and around them; every block but a composite
// is as tall as the tallest, and a row as tall as its tallest cell (see
// measure). A composite is sized from its cells; where its own cell is
// larger its cells grow to fill it. A block's shape fills its
// cell, as Mermaid's do, but for a stadium, circle, diamond and block
// arrow, which keep their own size, centered (a block arrow spanning
// columns runs across them). Shapes are the flowchart's. Edges run
// straight from one block's center to the other's, cut at their outlines,
// with a label at the middle of the centers (moved across the edge where
// it would cover a block, a mark or a label), drawn over the blocks (one
// between a block and a composite it's in from the block to the
// composite's side, out the way the block is from its middle); an
// edge from a block to itself is a loop beside it, with its label, where
// Mermaid's runs from the block's center to its center.
//
// Unlike Mermaid, a composite's label is in a band above its cells, not
// behind them at its middle.

import { maxOf, pushAll } from '../arrays';
import { MermaidError, type StyleProps } from './common';
import type { Block, BlockDiagram, ArrowDirection } from './block-parse';
import { fitShapes, loopPath, rayExit, selfLoop } from './drawing';
import { geometry } from './flowchart-render';
import { edgeLabel, pushHead, type EdgeEnd, type Point } from './graph-render';
import { num, type Paint, type Scene, type Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const T = THEME.flowchart;
const B = THEME.block;

interface Size { width: number; height: number }
interface Rect { x: number; y: number; width: number; height: number }
interface Cell { id: string; col: number; row: number; span: number }

/** A block arrow's outline in a box `w` by `h`: x from its left, y up
 *  from its bottom (so negative), `m` half its height, `p` its shaft's
 *  inset from the box. By its directions, in the order right, left, up,
 *  down, as Mermaid draws each set */
const ARROWS: Record<string, (w: number, h: number, m: number, p: number) => Array<[number, number]>> = {
  'right': (w, h, m, p) => [[m, -p], [w - m, -p], [w - m, 0], [w, -h / 2], [w - m, -h], [w - m, -h + p], [m, -h + p]],
  'left': (w, h, m, p) => [[m, 0], [m, -p], [w - m, -p], [w - m, -h + p], [m, -h + p], [m, -h], [0, -h / 2]],
  'up': (w, h, m, p) => [[m, -p], [m, -h + p], [0, -h + p], [w / 2, -h], [w, -h + p], [w - m, -h + p], [w - m, -p]],
  'down': (w, h, m, p) => [[w / 2, 0], [0, -p], [m, -p], [m, -h + p], [w - m, -h + p], [w - m, -p], [w, -p]],
  'right|left': (w, h, m, p) => [[m, 0], [m, -p], [w - m, -p], [w - m, 0], [w, -h / 2], [w - m, -h], [w - m, -h + p], [m, -h + p], [m, -h], [0, -h / 2]],
  'up|down': (w, h, m, p) => [[w / 2, 0], [0, -p], [m, -p], [m, -h + p], [0, -h + p], [w / 2, -h], [w, -h + p], [w - m, -h + p], [w - m, -p], [w, -p]],
  'right|up': (w, h, m) => [[0, 0], [w, -m], [0, -h]],
  'right|down': (w, h) => [[0, 0], [w, 0], [0, -h]],
  'left|up': (w, h, m) => [[w, 0], [0, -m], [w, -h]],
  'left|down': (w, h) => [[w, 0], [0, 0], [w, -h]],
  'right|left|up': (w, h, m) => [[m, 0], [w - m, 0], [w, -h / 2], [w - m, -h], [m, -h], [0, -h / 2]],
  'right|left|down': (w, h, m) => [[0, 0], [m, -h], [w - m, -h], [w, 0]],
  'right|up|down': (w, h, m) => [[0, 0], [w, -m], [w, -h + m], [0, -h]],
  'left|up|down': (w, h, m) => [[w, 0], [0, -m], [0, -h + m], [w, -h]],
  'right|left|up|down': (w, h, m, p) => [
    [0, 0], [m, 0], [w / 2, 2 * p], [w - m, 0], [w, 0], [w, -h / 3], [w + 2 * p, -h / 2], [w, -2 * h / 3], [w, -h],
    [w - m, -h], [w / 2, -h - 2 * p], [m, -h], [0, -h], [0, -2 * h / 3], [-2 * p, -h / 2], [0, -h / 3],
  ],
};

/** A block arrow's outline in a box `w` by `h` about its label, at
 *  (0, 0), and the outline's bounds, which its tips may take past the box */
function arrowOutline(directions: ArrowDirection[], w: number, h: number): { points: Array<[number, number]>; x0: number; y0: number; x1: number; y1: number } {
  const make = ARROWS[directions.join('|')] ?? ARROWS.right;
  const points = make(w, h, h / 2, B.arrowPad / 2).map(([x, y]) => [x - w / 2, y + h / 2] as [number, number]);
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { points, x0: -maxOf(xs.map(x => -x)), y0: -maxOf(ys.map(y => -y)), x1: maxOf(xs), y1: maxOf(ys) };
}

/** A block arrow's box about its label: its shaft as long as the label and
 *  the padding either side, a little more than Mermaid's, which has the
 *  label touch its ends */
function arrowBox(tw: number, th: number): Size {
  const h = th + 2 * B.arrowPad;
  return { width: tw + h + 2 * B.arrowPad, height: h };
}

interface Bounds { x0: number; y0: number; x1: number; y1: number }

/** The box a mark (an arrowhead, circle or cross) covers */
function markBounds(sh: Shape): Bounds | undefined {
  switch (sh.kind) {
    case 'polygon': {
      const xs = sh.points.map(p => p[0]), ys = sh.points.map(p => p[1]);
      return { x0: -maxOf(xs.map(x => -x)), y0: -maxOf(ys.map(y => -y)), x1: maxOf(xs), y1: maxOf(ys) };
    }
    case 'ellipse': return { x0: sh.cx - sh.rx, y0: sh.cy - sh.ry, x1: sh.cx + sh.rx, y1: sh.cy + sh.ry };
    case 'line': return { x0: Math.min(sh.x1, sh.x2), y0: Math.min(sh.y1, sh.y2), x1: Math.max(sh.x1, sh.x2), y1: Math.max(sh.y1, sh.y2) };
    default: return undefined;
  }
}

/** Of the places along a line for a span `size` long centered at `at`,
 *  the nearest to `at` where it overlaps none of `spans` (with a pixel to
 *  spare) */
function nearestFree(at: number, size: number, spans: Array<[number, number]>): number {
  const sorted = [...spans].sort((p, q) => p[0] - q[0]);
  let best = at, distance = Infinity, end = -Infinity;
  for (const [s0, s1] of [...sorted, [Infinity, Infinity] as [number, number]]) {
    // The free stretch between what's before and this span
    const lo = end + size / 2 + 1, hi = s0 - size / 2 - 1;
    if (lo <= hi) {
      const x = Math.min(hi, Math.max(lo, at));
      if (Math.abs(x - at) < distance) { distance = Math.abs(x - at); best = x; }
    }
    end = Math.max(end, s1);
  }
  return best;
}

/** The block diagram as a scene */
export function renderBlockDiagram(d: BlockDiagram): Scene {
  const pad = d.padding;
  const block = (id: string) => d.blocks.get(id)!;

  /** A block's style: its classes' (or the default class where it has
   *  none defined), then its own */
  const styleOf = (b: Block): StyleProps => {
    const own = b.classes.filter(c => d.classDefs.has(c));
    const out: StyleProps = {};
    for (const c of own.length ? own : ['default']) Object.assign(out, d.classDefs.get(c));
    return Object.assign(out, b.style);
  };

  const labelLines = new Map<string, string[]>();
  const linesOf = (b: Block): string[] => {
    let lines = labelLines.get(b.id);
    if (!lines) {
      lines = b.label === '' ? [] : wrapText(b.label, T.fontSize, b.shape === 'diamond' && b.kind === 'shape' ? T.diamondWrap : T.wrapWidth, styleOf(b).bold);
      labelLines.set(b.id, lines);
    }
    return lines;
  };
  const textSize = (b: Block) => {
    const lines = linesOf(b);
    return { tw: linesWidth(lines, T.fontSize, styleOf(b).bold), th: Math.max(1, lines.length) * T.lineHeight };
  };
  /** The band a composite's label takes above its cells */
  const band = (b: Block) => b.kind === 'composite' && linesOf(b).length ? linesOf(b).length * T.lineHeight + pad : 0;

  /** A composite's cells, its grid's columns and rows, and the rows with
   *  an empty cell */
  const gridOf = (b: Block): { cells: Cell[]; columns: number; rows: number; spaceRows: Set<number> } => {
    const cols = b.columns;
    const cells: Cell[] = [], spaceRows = new Set<number>();
    let at = 0;
    for (const id of b.children) {
      let span = id === null ? 1 : block(id).span;
      const col = cols ? at % cols : at, row = cols ? Math.floor(at / cols) : 0;
      if (cols) span = Math.min(span, cols - col);
      if (id !== null) cells.push({ id, col, row, span });
      else spaceRows.add(row);
      at += span;
    }
    return { cells, columns: cols ? Math.min(cols, at) : at, rows: cols ? Math.ceil(at / cols) : at ? 1 : 0, spaceRows };
  };

  /** A composite's grid measured: its columns' width, and each cell's
   *  height and each row's, unstretched. Every block but a composite is
   *  as tall as the tallest block in the composite, as is an empty cell; a
   *  composite is as tall as its own blocks make it, or as that tallest
   *  where it's narrower than a column, as Mermaid sizes them; a row is as
   *  tall as its tallest cell */
  const measured = new Map<string, { columnWidth: number; heights: Map<string, number>; rows: number[] }>();
  function measure(b: Block) {
    const known = measured.get(b.id);
    if (known) return known;
    const g = gridOf(b);
    let columnWidth = 0, tallest = 0;
    for (const c of g.cells) {
      const s = natural(block(c.id));
      columnWidth = Math.max(columnWidth, s.width / c.span);
      tallest = Math.max(tallest, s.height);
    }
    const heights = new Map<string, number>();
    for (const c of g.cells) {
      const child = block(c.id), s = natural(child);
      heights.set(c.id, child.kind === 'composite' && s.width >= columnWidth ? s.height : tallest);
    }
    const rows = Array.from({ length: g.rows }, (_, r) => g.spaceRows.has(r) ? tallest : 0);
    for (const c of g.cells) rows[c.row] = Math.max(rows[c.row], heights.get(c.id)!);
    const out = { columnWidth, heights, rows };
    measured.set(b.id, out);
    return out;
  }

  const sizes = new Map<string, Size>();
  /** A block's own size: its shape's around its label, or a composite's
   *  around its grid */
  function natural(b: Block): Size {
    const known = sizes.get(b.id);
    if (known) return known;
    let size: Size;
    if (b.kind === 'composite') {
      const g = gridOf(b), m = measure(b);
      const { tw } = textSize(b);
      size = {
        width: Math.max(g.columns * (m.columnWidth + pad) + pad, b.label ? tw + 2 * pad : 0),
        height: m.rows.reduce((sum, h) => sum + h + pad, pad) + band(b),
      };
    } else if (b.kind === 'arrow') {
      // Its outline's size, tips and all, as Mermaid measures it
      const { tw, th } = textSize(b);
      const box = arrowBox(tw, th), o = arrowOutline(b.directions, box.width, box.height);
      size = { width: o.x1 - o.x0, height: o.y1 - o.y0 };
    } else {
      const { tw, th } = textSize(b);
      const g = geometry(b.shape, tw, th);
      size = { width: g.width, height: g.height };
    }
    sizes.set(b.id, size);
    return size;
  }

  const shapes: Shape[] = [];
  /** Each block's center and outline, where edges end */
  const placed = new Map<string, { c: Point; outline: Array<readonly [number, number]> }>();
  /** The composite each block is in */
  const parentOf = new Map<string, string>();
  const within = (inner: string, outer: string) => {
    for (let p = parentOf.get(inner); p !== undefined; p = parentOf.get(p)) if (p === outer) return true;
    return false;
  };

  /** `b` drawn in `box`, and a composite's cells in it */
  function place(b: Block, box: Rect): void {
    const style = styleOf(b);
    const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const color = style.color ?? T.textColor;
    const text = (y: number, x = c.x): Shape => ({ kind: 'text', x, y, lines: linesOf(b), size: T.fontSize, bold: style.bold, italic: style.italic, anchor: 'middle', color, lineHeight: T.lineHeight });
    if (b.kind === 'composite') {
      if (b !== d.root) {
        shapes.push({ kind: 'rect', x: box.x, y: box.y, w: box.width, h: box.height, r: T.clusterRadius, paint: { fill: style.fill ?? T.clusterFill, stroke: style.stroke ?? T.clusterStroke, strokeWidth: style.strokeWidth ?? T.clusterStrokeWidth, dash: style.dash } });
        placed.set(b.id, { c, outline: [[box.x, box.y], [box.x + box.width, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]] });
        if (linesOf(b).length) shapes.push(text(box.y + pad + linesOf(b).length * T.lineHeight / 2));
      }
      const g = gridOf(b), m = measure(b);
      if (!g.cells.length) return;
      // A composite taller than its blocks make it shares the extra among
      // its rows, and each cell fills its row; otherwise each is its own
      // height, centered in its row
      const extra = Math.max(0, box.height - natural(b).height) / g.rows;
      const rowTop: number[] = [];
      let y = box.y + band(b) + pad;
      for (const h of m.rows) { rowTop.push(y); y += h + extra + pad; }
      const cw = (box.width - pad - g.columns * pad) / g.columns;
      for (const cell of g.cells) {
        parentOf.set(cell.id, b.id);
        const rowH = m.rows[cell.row] + extra, h = extra > 1e-9 ? rowH : m.heights.get(cell.id)!;
        place(block(cell.id), { x: box.x + pad + cell.col * (cw + pad), y: rowTop[cell.row] + (rowH - h) / 2, width: cell.span * cw + (cell.span - 1) * pad, height: h });
      }
      return;
    }
    const paint: Paint = { fill: style.fill ?? T.nodeFill, stroke: style.stroke ?? T.nodeStroke, strokeWidth: style.strokeWidth ?? T.nodeStrokeWidth, dash: style.dash };
    if (b.kind === 'arrow') {
      // Its outline centered in its cell, wider where it spans columns, its
      // label with it
      const { tw, th } = textSize(b);
      const own = natural(b), frame = arrowBox(tw, th);
      const o = arrowOutline(b.directions, frame.width + (b.span > 1 ? Math.max(0, box.width - own.width) : 0), frame.height);
      const at = { x: c.x - (o.x0 + o.x1) / 2, y: c.y - (o.y0 + o.y1) / 2 };
      const outline = o.points.map(([x, y]) => [x + at.x, y + at.y] as [number, number]);
      shapes.push({ kind: 'polygon', points: outline, paint }, text(at.y, at.x));
      placed.set(b.id, { c, outline });
      return;
    }
    const { tw, th } = textSize(b);
    const geo = geometry(b.shape, tw, th, 'TB', undefined, { width: box.width, height: box.height });
    pushAll(shapes, geo.draw(c.x, c.y, paint));
    // A cylinder's label sits below its top's rim
    shapes.push(text(b.shape === 'cylinder' ? c.y + Math.min(T.cylinderRy, geo.width / 6) / 2 : c.y));
    placed.set(b.id, { c, outline: geo.outline.map(([x, y]) => [x + c.x, y + c.y] as const) });
  }

  const size = natural(d.root);
  if (size.width * size.height > 1e8) throw new MermaidError('Diagram too large to draw');
  place(d.root, { x: 0, y: 0, ...size });

  const labels: Shape[] = [];
  /** What an edge's label must not cover: blocks (not composites), marks,
   *  and the labels placed before it */
  const obstacles: Bounds[] = [];
  for (const [id, p] of placed) {
    if (block(id).kind === 'composite') continue;
    const xs = p.outline.map(q => q[0]), ys = p.outline.map(q => q[1]);
    obstacles.push({ x0: -maxOf(xs.map(x => -x)), y0: -maxOf(ys.map(y => -y)), x1: maxOf(xs), y1: maxOf(ys) });
  }
  const pushMarks = (from: number) => {
    for (let i = from; i < shapes.length; i++) { const b = markBounds(shapes[i]); if (b) obstacles.push(b); }
  };
  const pending: Array<{ l: { lines: string[]; width: number; height: number }; at: Point; dir: Point }> = [];
  /** An edge's label at `at`, or where it's nearest that across the edge
   *  (above or below one running across, beside one running up or down)
   *  that covers nothing it must not */
  const placeLabel = (l: { lines: string[]; width: number; height: number }, at: Point, dir: Point) => {
    const hw = l.width / 2, hh = l.height / 2;
    const p = Math.abs(dir.x) >= Math.abs(dir.y)
      ? { x: at.x, y: nearestFree(at.y, l.height, obstacles.filter(o => o.x0 < at.x + hw && o.x1 > at.x - hw).map(o => [o.y0, o.y1])) }
      : { x: nearestFree(at.x, l.width, obstacles.filter(o => o.y0 < at.y + hh && o.y1 > at.y - hh).map(o => [o.x0, o.x1])), y: at.y };
    obstacles.push({ x0: p.x - hw, y0: p.y - hh, x1: p.x + hw, y1: p.y + hh });
    pushLabel(l, p);
  };
  const pushLabel = (l: { lines: string[]; width: number; height: number }, at: Point) => {
    labels.push({ kind: 'rect', x: at.x - l.width / 2, y: at.y - l.height / 2, w: l.width, h: l.height, r: 3, paint: { fill: T.labelFill } });
    labels.push({ kind: 'text', x: at.x, y: at.y, lines: l.lines, size: T.labelFontSize, anchor: 'middle', color: T.labelColor, lineHeight: T.labelLineHeight });
  };
  const edgeWidth = (e: BlockDiagram['edges'][number]) => e.stroke === 'thick' ? T.thickWidth : T.edgeWidth;
  const edgePaint = (e: BlockDiagram['edges'][number]): Paint => ({ fill: 'none', stroke: T.edgeColor, strokeWidth: edgeWidth(e), dash: e.stroke === 'dotted' ? T.dottedDash : undefined });
  // A block's edges to itself: loops out of its right side, one after
  // another down it, each with its label beside it (see drawing.ts)
  const loops = new Map<string, BlockDiagram['edges']>();
  for (const e of d.edges) if (e.from === e.to && placed.has(e.from)) loops.set(e.from, [...(loops.get(e.from) ?? []), e]);
  for (const [id, list] of loops) {
    const { outline } = placed.get(id)!;
    const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
    const x0 = -maxOf(xs.map(x => -x)), x1 = maxOf(xs), y0 = -maxOf(ys.map(y => -y)), y1 = maxOf(ys);
    const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const sizes = list.map(e => e.label ? edgeLabel(e.label) : undefined);
    list.forEach((e, k) => {
      const loop = selfLoop(c, x1 - x0, y1 - y0, k, sizes, true, T.loopSize);
      // Its ends on the shape's outline, not its box's side: where a line
      // out of the side, through the block's middle, leaves the shape
      const onOutline = (q: Point) => rayExit({ x: loop.out.x ? c.x : q.x, y: loop.out.y ? c.y : q.y }, loop.out, outline);
      loop.start = onOutline(loop.start);
      loop.back = onOutline(loop.back);
      const width = edgeWidth(e), headSize = T.arrowLength * Math.max(1, Math.sqrt(width / T.edgeWidth));
      const into = { x: -loop.out.x, y: -loop.out.y };
      const cut = (end: EdgeEnd) => end === 'arrow' ? headSize * 0.85 : end === 'circle' ? T.circleHead * 2 : 0;
      const from = { x: loop.start.x + loop.out.x * cut(e.tail), y: loop.start.y + loop.out.y * cut(e.tail) };
      const to = { x: loop.back.x + loop.out.x * cut(e.head), y: loop.back.y + loop.out.y * cut(e.head) };
      shapes.push({ kind: 'path', d: loopPath(from, to, loop.reach), paint: edgePaint(e) });
      const marksFrom = shapes.length;
      pushHead(shapes, e.head, loop.back, into, T.edgeColor, width, headSize);
      pushHead(shapes, e.tail, loop.start, into, T.edgeColor, width, headSize);
      pushMarks(marksFrom);
      if (loop.label) {
        const l = sizes[k]!;
        obstacles.push({ x0: loop.label.x - l.width / 2, y0: loop.label.y - l.height / 2, x1: loop.label.x + l.width / 2, y1: loop.label.y + l.height / 2 });
        pushLabel(l, loop.label);
      }
    });
  }
  for (const e of d.edges) {
    const a = placed.get(e.from), z = placed.get(e.to);
    if (!a || !z || e.from === e.to) continue;
    let start: Point, end: Point, dir: Point;
    const out = within(e.from, e.to), into = within(e.to, e.from);
    if (out || into) {
      // Between a block and a composite it's in: from the block's outline
      // to the composite's inside, out the way the block is from the
      // composite's middle (down where it's at the middle)
      const child = out ? a : z, box = out ? z : a;
      const ox = child.c.x - box.c.x, oy = child.c.y - box.c.y, ol = Math.hypot(ox, oy);
      const away = ol < 1e-6 ? { x: 0, y: 1 } : { x: ox / ol, y: oy / ol };
      const p = rayExit(child.c, away, child.outline), f = rayExit(child.c, away, box.outline);
      [start, end, dir] = out ? [p, f, away] : [f, p, { x: -away.x, y: -away.y }];
    } else {
      const dx = z.c.x - a.c.x, dy = z.c.y - a.c.y, len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      dir = { x: dx / len, y: dy / len };
      start = rayExit(a.c, dir, a.outline);
      end = rayExit(z.c, { x: -dir.x, y: -dir.y }, z.outline);
    }
    const back = { x: -dir.x, y: -dir.y };
    const width = edgeWidth(e);
    // The marks shrink to fit the gap between the blocks, where it's
    // shorter than they are, so the line never runs back past itself
    const gap = (end.x - start.x) * dir.x + (end.y - start.y) * dir.y;
    const full = T.arrowLength * Math.max(1, Math.sqrt(width / T.edgeWidth));
    const length = (end: EdgeEnd) => end === 'arrow' ? full : end === 'circle' ? T.circleHead * 2 : end === 'cross' ? T.crossHead * 1.06 : 0;
    const marks = length(e.head) + length(e.tail);
    const k = marks > gap ? Math.max(0, gap) / marks : 1, headSize = full * k;
    // The line stops at a head's base
    const cut = (end: EdgeEnd) => end === 'arrow' ? headSize * 0.85 : end === 'circle' ? T.circleHead * 2 * k : 0;
    const p0 = { x: start.x + dir.x * cut(e.tail), y: start.y + dir.y * cut(e.tail) };
    const p1 = { x: end.x - dir.x * cut(e.head), y: end.y - dir.y * cut(e.head) };
    if (gap > 0) {
      shapes.push({ kind: 'path', d: 'M' + num(p0.x) + ' ' + num(p0.y) + ' L' + num(p1.x) + ' ' + num(p1.y), paint: edgePaint(e) });
      const marksFrom = shapes.length;
      pushHead(shapes, e.head, end, dir, T.edgeColor, width, headSize, k);
      pushHead(shapes, e.tail, start, back, T.edgeColor, width, headSize, k);
      pushMarks(marksFrom);
    }
    const mid = out || into ? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } : { x: (a.c.x + z.c.x) / 2, y: (a.c.y + z.c.y) / 2 };
    if (e.label) pending.push({ l: edgeLabel(e.label), at: mid, dir });
  }
  // Placed once every mark is drawn, so none covers one
  for (const { l, at, dir } of pending) placeLabel(l, at, dir);
  pushAll(shapes, labels);
  const { width, height } = fitShapes(shapes, B.margin);
  return { width, height, background: THEME.background, shapes };
}
