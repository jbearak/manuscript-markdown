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
// edge from a block to itself is a loop beside it, with its label, on a
// side with room for them (see loopSides), where Mermaid's runs from the
// block's center to its center.
//
// Unlike Mermaid, a composite's label is in a band above its cells, not
// behind them at its middle.

import { maxOf, pushAll } from '../arrays';
import { MermaidError, type StyleProps } from './common';
import type { Block, BlockDiagram, ArrowDirection } from './block-parse';
import { fitShapes, loopPath, rayExit, selfLoop, selfLoopRoom } from './drawing';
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

  /** The gaps between a composite's columns and between its rows: the
   *  padding, or more where a block's loop needs the room (see below) */
  const gapX = new Map<string, number>(), gapY = new Map<string, number>();
  const gx = (b: Block) => gapX.get(b.id) ?? pad, gy = (b: Block) => gapY.get(b.id) ?? pad;
  // A composite's room between its sides and its blocks, wider where a
  // loop needs it against a side
  const insetX = new Map<string, number>(), insetY = new Map<string, number>();
  const ix = (b: Block) => insetX.get(b.id) ?? pad, iy = (b: Block) => insetY.get(b.id) ?? pad;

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
        width: Math.max(g.columns ? g.columns * m.columnWidth + (g.columns - 1) * gx(b) + 2 * ix(b) : pad, b.label ? tw + 2 * pad : 0),
        height: (g.rows ? m.rows.reduce((sum, h) => sum + h, 0) + (g.rows - 1) * gy(b) + 2 * iy(b) : pad) + band(b),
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
  /** Where composites' captions are */
  const captions: Bounds[] = [];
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
        if (linesOf(b).length) {
          const lines = linesOf(b), w = textSize(b).tw;
          shapes.push(text(box.y + pad + lines.length * T.lineHeight / 2));
          captions.push({ x0: c.x - w / 2, y0: box.y + pad, x1: c.x + w / 2, y1: box.y + pad + lines.length * T.lineHeight });
        }
      }
      const g = gridOf(b), m = measure(b);
      if (!g.cells.length) return;
      // A composite taller than its blocks make it shares the extra among
      // its rows, and each cell fills its row; otherwise each is its own
      // height, centered in its row
      const extra = Math.max(0, box.height - natural(b).height) / g.rows;
      const rowTop: number[] = [];
      let y = box.y + band(b) + iy(b);
      for (const h of m.rows) { rowTop.push(y); y += h + extra + gy(b); }
      const cw = (box.width - 2 * ix(b) - (g.columns - 1) * gx(b)) / g.columns;
      for (const cell of g.cells) {
        parentOf.set(cell.id, b.id);
        const rowH = m.rows[cell.row] + extra, h = extra > 1e-9 ? rowH : m.heights.get(cell.id)!;
        place(block(cell.id), { x: box.x + ix(b) + cell.col * (cw + gx(b)), y: rowTop[cell.row] + (rowH - h) / 2, width: cell.span * cw + (cell.span - 1) * gx(b), height: h });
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

  /** Every block placed, afresh */
  const layout = () => {
    sizes.clear(); measured.clear(); placed.clear(); parentOf.clear();
    captions.length = 0;
    shapes.length = 0;
    const size = natural(d.root);
    if (size.width * size.height > 1e8) throw new MermaidError('Diagram too large to draw');
    place(d.root, { x: 0, y: 0, ...size });
  };
  const boundsOf = (outline: ReadonlyArray<readonly [number, number]>): Bounds => {
    const xs = outline.map(q => q[0]), ys = outline.map(q => q[1]);
    return { x0: -maxOf(xs.map(x => -x)), y0: -maxOf(ys.map(y => -y)), x1: maxOf(xs), y1: maxOf(ys) };
  };

  // A block's edges to itself are loops, one after another along one of
  // its sides (see drawing.ts): the first of its right, left, top and
  // bottom with room for them and their labels before the next block,
  // caption, side of a composite it's in, or room an earlier loop took;
  // where none has, the one with the most, and the gaps of the composite
  // the block is in are widened that way to make the room
  type Side = 'right' | 'left' | 'top' | 'bottom';
  const edgeWidth = (e: BlockDiagram['edges'][number]) => e.stroke === 'thick' ? T.thickWidth : T.edgeWidth;
  const headSizeOf = (e: BlockDiagram['edges'][number]) => T.arrowLength * Math.max(1, Math.sqrt(edgeWidth(e) / T.edgeWidth));
  /** How far an end's mark moves a loop's end out of its side */
  const markCut = (e: BlockDiagram['edges'][number], end: EdgeEnd) => end === 'arrow' ? headSizeOf(e) * 0.85 : end === 'circle' ? T.circleHead * 2 : 0;
  const loops = new Map<string, BlockDiagram['edges']>();
  for (const e of d.edges) if (e.from === e.to && d.blocks.has(e.from)) loops.set(e.from, [...(loops.get(e.from) ?? []), e]);
  const loopLabels = new Map([...loops].map(([id, list]) => [id, list.map(e => e.label ? edgeLabel(e.label) : undefined)]));
  /** How far out of its side a loop's curve reaches: its ends moved out
   *  past their marks, then its control points' three quarters, and half
   *  its stroke */
  const loopReach = (e: BlockDiagram['edges'][number]) =>
    Math.max(markCut(e, e.head), markCut(e, e.tail)) + 0.75 * 1.6 * T.loopSize + edgeWidth(e) / 2;
  /** The room the loops placed so far take, with their labels */
  const taken: Bounds[] = [];
  const sideOf = (id: string): { side: Side; room: number; need: number; region: Bounds; wall?: string } => {
    const own = boundsOf(placed.get(id)!.outline);
    // Other blocks, composites it's not in, and captions are in its way;
    // so are the sides of the composites it's in, from the inside
    const others = [...placed].filter(([o]) => o !== id && !within(id, o)).map(([, p]) => boundsOf(p.outline));
    pushAll(others, captions);
    pushAll(others, taken);
    const walls = [...placed].filter(([o]) => within(id, o)).map(([o, p]) => [o, boundsOf(p.outline)] as const);
    const extent = (side: Side) => side === 'left' || side === 'right'
      ? selfLoopRoom(loopLabels.get(id)!, true, T.loopSize, own.y1 - own.y0)
      : selfLoopRoom(loopLabels.get(id)!, false, T.loopSize, own.x1 - own.x0);
    const cx = (own.x0 + own.x1) / 2, cy = (own.y0 + own.y1) / 2;
    // Along the side, as far as the loops and their labels reach
    const half = (side: Side) => Math.max(side === 'left' || side === 'right' ? own.y1 - own.y0 : own.x1 - own.x0, extent(side).along) / 2;
    // The room on a side, and the composite whose side limits it, where
    // one does rather than a block
    let limit: string | undefined;
    const room = (side: Side) => {
      let r = Infinity;
      const h = half(side);
      limit = undefined;
      for (const [wid, w] of walls) {
        const gap = side === 'right' ? w.x1 - own.x1 : side === 'left' ? own.x0 - w.x0 : side === 'bottom' ? w.y1 - own.y1 : own.y0 - w.y0;
        if (gap < r) { r = gap; limit = wid; }
      }
      for (const o of others) {
        const across = side === 'left' || side === 'right' ? o.y0 < cy + h && o.y1 > cy - h : o.x0 < cx + h && o.x1 > cx - h;
        if (!across) continue;
        const gap = side === 'right' ? o.x0 - own.x1 : side === 'left' ? own.x0 - o.x1 : side === 'bottom' ? o.y0 - own.y1 : own.y0 - o.y1;
        if (gap >= -0.5 && gap < r) { r = gap; limit = undefined; }
      }
      return r;
    };
    // As far as the loops' curves reach, their ends moved out past their
    // marks, as they're drawn below, and their labels
    const need = (side: Side) => Math.max(extent(side).out, maxOf(loops.get(id)!.map(loopReach), 0));
    const sides: Side[] = ['right', 'left', 'top', 'bottom'];
    const fits = sides.find(sd => room(sd) >= need(sd));
    const side = fits ?? sides.reduce((a, b) => room(b) - need(b) > room(a) - need(a) ? b : a);
    const n = need(side), h = half(side);
    const region = side === 'right' ? { x0: own.x1, y0: cy - h, x1: own.x1 + n, y1: cy + h }
      : side === 'left' ? { x0: own.x0 - n, y0: cy - h, x1: own.x0, y1: cy + h }
        : side === 'bottom' ? { x0: cx - h, y0: own.y1, x1: cx + h, y1: own.y1 + n }
          : { x0: cx - h, y0: own.y0 - n, x1: cx + h, y1: own.y0 };
    return { side, room: room(side), need: n, region, wall: limit };
  };
  const loopSides = new Map<string, Side>();
  for (let round = 0; ; round++) {
    layout();
    loopSides.clear();
    taken.length = 0;
    let widened = false;
    const before = { x: new Map(gapX), y: new Map(gapY) };
    for (const id of loops.keys()) {
      const { side, room, need, region, wall } = sideOf(id);
      loopSides.set(id, side);
      taken.push(region);
      if (room >= need || round >= 3) continue;
      const across = side === 'left' || side === 'right';
      if (wall !== undefined) {
        // A composite's side in the way: its inset made the whole room the
        // loop needs, as a block is never nearer its side than that. Not
        // the shortfall added: a composite a wider block stretches keeps
        // its width, its blocks centered, till its inset outgrows the slack
        const insets = across ? insetX : insetY;
        insets.set(wall, Math.max(insets.get(wall) ?? pad, need + 1));
      } else {
        // Else the gaps between the blocks of the composite it's in
        const gaps = across ? gapX : gapY, parent = parentOf.get(id)!;
        gaps.set(parent, Math.max(gaps.get(parent) ?? pad, ((across ? before.x : before.y).get(parent) ?? pad) + need - room + 1));
      }
      widened = true;
    }
    if (!widened) break;
  }

  const labels: Shape[] = [];
  /** What an edge's label must not cover: blocks (not composites),
   *  composites' captions, marks, and the labels placed before it */
  const obstacles: Bounds[] = [...captions];
  for (const [id, p] of placed) if (block(id).kind !== 'composite') obstacles.push(boundsOf(p.outline));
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
  const edgePaint = (e: BlockDiagram['edges'][number]): Paint => ({ fill: 'none', stroke: T.edgeColor, strokeWidth: edgeWidth(e), dash: e.stroke === 'dotted' ? T.dottedDash : undefined });
  for (const [id, list] of loops) {
    const { outline } = placed.get(id)!;
    const { x0, y0, x1, y1 } = boundsOf(outline);
    const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const sizes = loopLabels.get(id)!, side = loopSides.get(id)!;
    // Drawn right or below, and turned over for left or above
    const flip = (q: Point): Point => side === 'left' ? { x: 2 * c.x - q.x, y: q.y } : side === 'top' ? { x: q.x, y: 2 * c.y - q.y } : q;
    const turn = (v: Point): Point => side === 'left' ? { x: -v.x, y: v.y } : side === 'top' ? { x: v.x, y: -v.y } : v;
    list.forEach((e, k) => {
      const drawn = selfLoop(c, x1 - x0, y1 - y0, k, sizes, side === 'left' || side === 'right', T.loopSize);
      const loop = { start: flip(drawn.start), back: flip(drawn.back), out: turn(drawn.out), reach: turn(drawn.reach), label: drawn.label && flip(drawn.label) };
      // Its ends on the shape's outline, not its box's side: where a line
      // out of the side, through the block's middle, leaves the shape
      const onOutline = (q: Point) => rayExit({ x: loop.out.x ? c.x : q.x, y: loop.out.y ? c.y : q.y }, loop.out, outline);
      loop.start = onOutline(loop.start);
      loop.back = onOutline(loop.back);
      const width = edgeWidth(e), headSize = headSizeOf(e);
      const into = { x: -loop.out.x, y: -loop.out.y };
      const from = { x: loop.start.x + loop.out.x * markCut(e, e.tail), y: loop.start.y + loop.out.y * markCut(e, e.tail) };
      const to = { x: loop.back.x + loop.out.x * markCut(e, e.head), y: loop.back.y + loop.out.y * markCut(e, e.head) };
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
