// The flowchart shapes only a node's metadata names (A@{ shape: doc }),
// drawn with the outlines Mermaid's shape renderers give them
// (rendering-util/rendering-elements/shapes/), sized to the label's box as
// flowchart-render.ts sizes the bracket shapes.
//
// Each shape is written in a frame of its own, as Mermaid writes it, and
// then moved so the box around everything it draws (its label too) is
// centered on the node: layout places a node by the center of its box.
// Curves are cubics: an elliptical arc in quarters or less, a sine wave (a
// document's lower edge) as Hermite pieces through points on it, which keeps
// to the path commands raster.ts reads (M, L, C, Z). Each shape's outline,
// which edges are clipped to, is a polygon through points along its edge.
//
// As in Mermaid, some shapes draw no label: the small, framed and filled
// circles, the fork bar, the hourglass, the lightning bolt and the crossed
// circle. An icon (@{ icon: … }) or an image (@{ img: … }) can't be drawn
// here, as the first needs an icon pack and the second a fetched file: an
// icon is drawn as Mermaid draws one it can't find, a dark square with a
// "?", on the background its form names; an image as a dashed frame of its
// size with a picture sign in it. Either has its label above or below it.

import { maxOf, pushAll } from '../arrays';
import type { Direction, FlowAsset, NodeShape } from './flowchart-parse';
import { num, type Paint, type Shape } from './scene';
import { THEME } from './theme';

type Pt = [number, number];

export interface ShapeGeometry {
  width: number;
  height: number;
  outline: Array<[number, number]>;
  draw: (cx: number, cy: number, paint: Paint) => Shape[];
  /** Where the label's center is, from the node's */
  labelDx: number;
  labelDy: number;
  /** Draws no label, as Mermaid's shape doesn't */
  noLabel?: boolean;
  /** Narrow where edges meet it, so they gather toward its middle */
  narrow?: boolean;
  /** Edges end where they cross its outline furthest out (drawing.ts's
   *  outerExit): from a point off its middle, a ray can cross an inner edge
   *  first, as an hourglass's diagonals */
  outer: true;
}

/** A path in a shape's frame, as M, L, C and Z, and points along it */
class Pen {
  readonly ops: Array<{ c: 'M' | 'L' | 'C' | 'Z'; p: number[] }> = [];
  readonly points: Pt[] = [];
  private x = 0;
  private y = 0;

  move(x: number, y: number): this { this.ops.push({ c: 'M', p: [x, y] }); this.points.push([x, y]); this.x = x; this.y = y; return this; }
  line(x: number, y: number): this { this.ops.push({ c: 'L', p: [x, y] }); this.points.push([x, y]); this.x = x; this.y = y; return this; }
  close(): this { this.ops.push({ c: 'Z', p: [] }); return this; }

  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    const x0 = this.x, y0 = this.y;
    for (const t of [0.25, 0.5, 0.75, 1]) {
      const u = 1 - t;
      this.points.push([u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y]);
    }
    this.ops.push({ c: 'C', p: [x1, y1, x2, y2, x, y] });
    this.x = x; this.y = y;
    return this;
  }

  /** Along the ellipse centered at (cx, cy) from angle a0 to a1 (radians,
   *  y down), from the point at a0, which the pen is at */
  ellipse(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): this {
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9));
    const d = (a1 - a0) / n, k = 4 / 3 * Math.tan(d / 4);
    for (let i = 0; i < n; i++) {
      const a = a0 + d * i, b = a + d;
      const ax = cx + rx * Math.cos(a), ay = cy + ry * Math.sin(a), bx = cx + rx * Math.cos(b), by = cy + ry * Math.sin(b);
      this.curve(ax - k * rx * Math.sin(a), ay + k * ry * Math.cos(a), bx + k * rx * Math.sin(b), by - k * ry * Math.cos(b), bx, by);
    }
    return this;
  }

  /** SVG's elliptical arc (no rotation) from the pen to (x, y) */
  arc(rx: number, ry: number, large: boolean, sweep: boolean, x: number, y: number): this {
    const x1 = this.x, y1 = this.y;
    if (rx <= 0 || ry <= 0 || (x1 === x && y1 === y)) return this.line(x, y);
    const hx = (x1 - x) / 2, hy = (y1 - y) / 2;
    const scale = Math.sqrt(hx * hx / (rx * rx) + hy * hy / (ry * ry));
    if (scale > 1) { rx *= scale; ry *= scale; }
    const num2 = rx * rx * ry * ry - rx * rx * hy * hy - ry * ry * hx * hx, den = rx * rx * hy * hy + ry * ry * hx * hx;
    const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / den));
    const cxp = coef * rx * hy / ry, cyp = -coef * ry * hx / rx;
    const cx = cxp + (x1 + x) / 2, cy = cyp + (y1 + y) / 2;
    const a0 = Math.atan2((hy - cyp) / ry, (hx - cxp) / rx);
    let da = Math.atan2((-hy - cyp) / ry, (-hx - cxp) / rx) - a0;
    if (sweep && da < 0) da += 2 * Math.PI;
    if (!sweep && da > 0) da -= 2 * Math.PI;
    return this.ellipse(cx, cy, rx, ry, a0, a0 + da);
  }

  /** A sine wave from the pen, at (x1, mid), to x2: mid + amp ·
   *  sin(2π · cycles · (x − x1) / (x2 − x1)), as Mermaid's
   *  generateFullSineWavePoints has it */
  wave(x2: number, mid: number, amp: number, cycles: number): this {
    const x1 = this.x, span = x2 - x1, n = Math.max(4, Math.ceil(Math.abs(cycles) * 8));
    const w = 2 * Math.PI * cycles / span;
    const y = (x: number) => mid + amp * Math.sin(w * (x - x1));
    const dy = (x: number) => amp * w * Math.cos(w * (x - x1));
    for (let i = 0; i < n; i++) {
      const a = x1 + span * i / n, b = x1 + span * (i + 1) / n, h = (b - a) / 3;
      this.curve(a + h, y(a) + dy(a) * h, b - h, y(b) - dy(b) * h, b, y(b));
    }
    return this;
  }

  get at(): Pt { return [this.x, this.y]; }

  d(dx: number, dy: number): string {
    return this.ops.map(({ c, p }) => {
      let s = c;
      for (let i = 0; i < p.length; i += 2) s += (i ? ' ' : '') + num(p[i] + dx) + ' ' + num(p[i + 1] + dy);
      return s;
    }).join(' ');
  }
}

/** How a part is painted: as the node is; its outline alone; filled with
 *  the node's stroke color; filled with the node's fill alone */
type Role = 'body' | 'line' | 'solid' | 'fill';

type Part =
  | { kind: 'pen'; pen: Pen; role: Role; width?: number }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r?: number; role: Role; width?: number; dash?: number[] }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; role: Role; width?: number }
  | { kind: 'polygon'; points: Pt[]; role: Role }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; role: Role; width?: number }
  | { kind: 'glyph'; x: number; y: number; text: string; size: number };

function paintFor(role: Role, paint: Paint, width?: number): Paint {
  const p: Paint = role === 'body' ? { ...paint }
    : role === 'line' ? { ...paint, fill: 'none' }
      : role === 'fill' ? { fill: paint.fill }
        : { fill: paint.stroke && paint.stroke !== 'none' ? paint.stroke : T.nodeStroke, stroke: paint.stroke, strokeWidth: paint.strokeWidth };
  if (width === 0) delete p.stroke;
  else if (width !== undefined && role !== 'fill') p.strokeWidth = width;
  return p;
}

const T = THEME.flowchart;

/** Points on an ellipse from angle a0 to a1 */
function arcPoints(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 12): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * i / n;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

const rectPts = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const circlePts = (cx: number, cy: number, r: number): Pt[] => arcPoints(cx, cy, r, r, 0, 2 * Math.PI, 48).slice(0, -1);

interface Built {
  parts: Part[];
  outline: Pt[];
  /** The label's center, in the shape's frame */
  label?: Pt;
  noLabel?: boolean;
  narrow?: boolean;
}

/** A built shape moved so the box around it and its label is centered */
function finish(b: Built, tw: number, th: number): ShapeGeometry {
  const pts: Pt[] = [...b.outline];
  for (const p of b.parts) {
    if (p.kind === 'pen') pushAll(pts, p.pen.points);
    else if (p.kind === 'rect') pts.push([p.x, p.y], [p.x + p.w, p.y + p.h]);
    else if (p.kind === 'ellipse') pts.push([p.cx - p.rx, p.cy - p.ry], [p.cx + p.rx, p.cy + p.ry]);
    else if (p.kind === 'polygon') pushAll(pts, p.points);
    else if (p.kind === 'line') pts.push([p.x1, p.y1], [p.x2, p.y2]);
  }
  const label = b.label ?? [0, 0];
  if (!b.noLabel) pts.push([label[0] - tw / 2, label[1] - th / 2], [label[0] + tw / 2, label[1] + th / 2]);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = -maxOf(xs.map(x => -x)), x1 = maxOf(xs), y0 = -maxOf(ys.map(y => -y)), y1 = maxOf(ys);
  const ox = -(x0 + x1) / 2, oy = -(y0 + y1) / 2;
  return {
    width: x1 - x0,
    height: y1 - y0,
    outline: b.outline.map(([x, y]) => [x + ox, y + oy]),
    labelDx: label[0] + ox,
    labelDy: label[1] + oy,
    noLabel: b.noLabel,
    narrow: b.narrow,
    outer: true,
    draw: (cx, cy, paint) => {
      const dx = cx + ox, dy = cy + oy;
      return b.parts.map((p): Shape => {
        switch (p.kind) {
          case 'pen': return { kind: 'path', d: p.pen.d(dx, dy), paint: paintFor(p.role, paint, p.width) };
          case 'rect': {
            const pt = paintFor(p.role, paint, p.width);
            if (p.dash) pt.dash = p.dash;
            return { kind: 'rect', x: p.x + dx, y: p.y + dy, w: p.w, h: p.h, r: p.r, paint: pt };
          }
          case 'ellipse': return { kind: 'ellipse', cx: p.cx + dx, cy: p.cy + dy, rx: p.rx, ry: p.ry, paint: paintFor(p.role, paint, p.width) };
          case 'polygon': return { kind: 'polygon', points: p.points.map(([x, y]) => [x + dx, y + dy] as const), paint: paintFor(p.role, paint) };
          case 'line': return { kind: 'line', x1: p.x1 + dx, y1: p.y1 + dy, x2: p.x2 + dx, y2: p.y2 + dy, paint: paintFor(p.role, paint, p.width) };
          case 'glyph': return { kind: 'text', x: p.x + dx, y: p.y + dy, lines: [p.text], size: p.size, bold: true, anchor: 'middle', color: THEME.background, lineHeight: p.size };
        }
      });
    },
  };
}

/** A left curly brace, its spine at x, from top to bottom, curling right
 *  by r at its ends and pointing left by r at its middle */
function brace(x: number, top: number, bottom: number, r: number): Pen {
  const mid = (top + bottom) / 2;
  return new Pen().move(x + r, top)
    .ellipse(x + r, top + r, r, r, -Math.PI / 2, -Math.PI)
    .line(x, mid - r)
    .ellipse(x - r, mid - r, r, r, 0, Math.PI / 2)
    .ellipse(x - r, mid + r, r, r, -Math.PI / 2, 0)
    .line(x, bottom - r)
    .ellipse(x + r, bottom - r, r, r, Math.PI, Math.PI / 2);
}

/** The pen mirrored across the vertical line at x */
function mirror(pen: Pen, x: number): Pen {
  const out = new Pen();
  for (const { c, p } of pen.ops) out.ops.push({ c, p: p.map((v, i) => i % 2 === 0 ? 2 * x - v : v) });
  for (const [px, py] of pen.points) out.points.push([2 * x - px, py]);
  return out;
}

/** A document: a box whose lower edge is a wave, from x0 to x1, its top at
 *  top, the wave's middle at mid */
function documentPen(x0: number, x1: number, top: number, mid: number, amp: number): Pen {
  return new Pen().move(x0, top).line(x0, mid).wave(x1, mid, amp, 0.8).line(x1, top).close();
}

/** The wave documentPen draws, at x */
function waveAt(x: number, x0: number, x1: number, mid: number, amp: number): number {
  return mid + amp * Math.sin(2 * Math.PI * 0.8 * (x - x0) / (x1 - x0));
}

/** A cylinder standing up: its body (left side, front of the bottom, right
 *  side, back of the top) and its top's front rim */
function cylinderPens(w: number, h: number, ry: number): { body: Pen; rims: (y: number) => Pen } {
  const l = -w / 2, r = w / 2, top = -h / 2 + ry, bot = h / 2 - ry;
  const body = new Pen().move(l, top).line(l, bot).ellipse(0, bot, w / 2, ry, Math.PI, 0).line(r, top).ellipse(0, top, w / 2, ry, 0, -Math.PI).close();
  return { body, rims: (y: number) => new Pen().move(l, y).ellipse(0, y, w / 2, ry, Math.PI, 0) };
}

/** An icon's or image's box, with its label above or below */
function assetShape(asset: FlowAsset, tw: number, th: number, hasLabel: boolean): Built {
  const parts: Part[] = [];
  let bw: number, bh: number;
  if (asset.kind === 'icon') {
    const s = Math.max(asset.height ?? ICON_SIZE, asset.width ?? ICON_SIZE);
    const glyph = (size: number): Part[] => [
      { kind: 'rect', x: -size / 2, y: -size / 2, w: size, h: size, role: 'solid' },
      { kind: 'glyph', x: 0, y: 0, text: '?', size: size * 0.8 },
    ];
    if (asset.form === 'circle') {
      bw = bh = s + 2 * ICON_PAD;
      parts.push({ kind: 'ellipse', cx: 0, cy: 0, rx: bw / 2, ry: bh / 2, role: 'body' });
      pushAll(parts, glyph(s * 0.7));
    } else if (asset.form === 'square' || asset.form === 'rounded') {
      bw = bh = s + 2 * ICON_PAD;
      parts.push({ kind: 'rect', x: -bw / 2, y: -bh / 2, w: bw, h: bh, r: asset.form === 'rounded' ? 8 : 1, role: 'body' });
      pushAll(parts, glyph(s));
    } else {
      bw = bh = s;
      pushAll(parts, glyph(s));
    }
  } else {
    bw = asset.width ?? asset.height ?? ICON_SIZE;
    bh = asset.height ?? asset.width ?? ICON_SIZE;
    const m = Math.min(bw, bh);
    // A frame, and a picture sign: hills under a sun
    parts.push(
      { kind: 'rect', x: -bw / 2, y: -bh / 2, w: bw, h: bh, role: 'body', dash: [4, 3] },
      { kind: 'polygon', points: [[-bw * 0.35, bh * 0.3], [-bw * 0.1, -bh * 0.02], [bw * 0.05, bh * 0.14], [bw * 0.18, bh * 0.04], [bw * 0.35, bh * 0.3]], role: 'solid' },
      { kind: 'ellipse', cx: bw * 0.18, cy: -bh * 0.2, rx: m * 0.08, ry: m * 0.08, role: 'solid' },
    );
  }
  // Edges end on a circle icon's circle, on a square's or a frame's box
  if (!hasLabel) return { parts, outline: asset.kind === 'icon' && asset.form === 'circle' ? circlePts(0, 0, bw / 2) : rectPts(-bw / 2, -bh / 2, bw, bh), noLabel: true };
  // The outline steps out around a label wider than the box
  const lw = Math.max(tw, bw) / 2, gap = ASSET_GAP;
  const below = asset.pos !== 't';
  const ly = below ? bh / 2 + gap + th / 2 : -bh / 2 - gap - th / 2;
  const outline: Pt[] = below
    ? [[-bw / 2, -bh / 2], [bw / 2, -bh / 2], [bw / 2, bh / 2 + gap], [lw, bh / 2 + gap], [lw, bh / 2 + gap + th], [-lw, bh / 2 + gap + th], [-lw, bh / 2 + gap], [-bw / 2, bh / 2 + gap]]
    : [[-lw, -bh / 2 - gap - th], [lw, -bh / 2 - gap - th], [lw, -bh / 2 - gap], [bw / 2, -bh / 2 - gap], [bw / 2, bh / 2], [-bw / 2, bh / 2], [-bw / 2, -bh / 2 - gap], [-lw, -bh / 2 - gap]];
  return { parts, outline, label: [0, ly] };
}

/** Sizes Mermaid's renderers give the shapes that don't fit a label, and
 *  the fixed parts of others */
const DOT_RADIUS = 7;
const CROSSED_RADIUS = 30;
const FORK_LENGTH = 70, FORK_THICKNESS = 10;
const HOURGLASS = 30;
const BOLT = 35, BOLT_GAP = 7;
const NOTCH = 12, FRAME = 8, PANE = 10, STACK_DOCS = 10, STACK_RECTS = 5;
const ICON_SIZE = 48, ICON_PAD = 7.5, ASSET_GAP = 8;

/** The geometry of a shape that only metadata names, around a label of
 *  tw by th whose box with the usual padding is w by h; undefined for the
 *  bracket shapes, which flowchart-render.ts draws */
export function metaGeometry(shape: NodeShape, tw: number, th: number, w: number, h: number, dir: Direction, asset?: FlowAsset): ShapeGeometry | undefined {
  const b = build(shape, tw, th, w, h, dir, asset);
  return b && finish(b, tw, th);
}

function build(shape: NodeShape, tw: number, th: number, w: number, h: number, dir: Direction, asset?: FlowAsset): Built | undefined {
  const rect = (rw: number, rh: number): Pt[] => rectPts(-rw / 2, -rh / 2, rw, rh);
  switch (shape) {
    case 'icon': case 'image':
      return assetShape(asset ?? { kind: shape, pos: 'b' }, tw, th, tw > 0);
    case 'text':
      return { parts: [], outline: rect(w, h) };
    case 'datastore':
      // Filled, with lines along its top and bottom only
      return {
        parts: [
          { kind: 'rect', x: -w / 2, y: -h / 2, w, h, role: 'fill' },
          { kind: 'line', x1: -w / 2, y1: -h / 2, x2: w / 2, y2: -h / 2, role: 'line' },
          { kind: 'line', x1: -w / 2, y1: h / 2, x2: w / 2, y2: h / 2, role: 'line' },
        ],
        outline: rect(w, h),
      };
    case 'notch-rect': {
      const rw = w + NOTCH;
      const pts: Pt[] = [[-rw / 2 + NOTCH, -h / 2], [rw / 2, -h / 2], [rw / 2, h / 2], [-rw / 2, h / 2], [-rw / 2, -h / 2 + NOTCH]];
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts };
    }
    case 'lin-rect': {
      const rw = w + 2 * FRAME;
      return {
        parts: [
          { kind: 'rect', x: -rw / 2, y: -h / 2, w: rw, h, role: 'body' },
          { kind: 'line', x1: -rw / 2 + FRAME, y1: -h / 2, x2: -rw / 2 + FRAME, y2: h / 2, role: 'line' },
        ],
        outline: rect(rw, h), label: [FRAME / 2, 0],
      };
    }
    case 'sm-circ': case 'f-circ':
      return { parts: [{ kind: 'ellipse', cx: 0, cy: 0, rx: DOT_RADIUS, ry: DOT_RADIUS, role: 'solid' }], outline: circlePts(0, 0, DOT_RADIUS), noLabel: true, narrow: true };
    case 'fr-circ':
      return {
        parts: [
          { kind: 'ellipse', cx: 0, cy: 0, rx: DOT_RADIUS, ry: DOT_RADIUS, role: 'body', width: 2 },
          { kind: 'ellipse', cx: 0, cy: 0, rx: DOT_RADIUS / 2, ry: DOT_RADIUS / 2, role: 'solid', width: 0 },
        ],
        outline: circlePts(0, 0, DOT_RADIUS + 1), noLabel: true, narrow: true,
      };
    case 'fork': {
      const across = dir === 'LR' || dir === 'RL';
      const fw = across ? FORK_THICKNESS : FORK_LENGTH, fh = across ? FORK_LENGTH : FORK_THICKNESS;
      return { parts: [{ kind: 'rect', x: -fw / 2, y: -fh / 2, w: fw, h: fh, role: 'solid' }], outline: rect(fw, fh), noLabel: true };
    }
    case 'hourglass': {
      const s = HOURGLASS / 2;
      const pts: Pt[] = [[-s, -s], [s, -s], [-s, s], [s, s]];
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts, noLabel: true, narrow: true };
    }
    case 'bolt': {
      const bw = BOLT, bh = BOLT, g = BOLT_GAP;
      const pts: Pt[] = ([[bw, 0], [0, bh + g / 2], [bw - 2 * g, bh + g / 2], [0, 2 * bh], [bw, bh - g / 2], [2 * g, bh - g / 2]] as Pt[]).map(([x, y]) => [x - bw / 2, y - bh]);
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts, noLabel: true, narrow: true };
    }
    case 'cross-circ': {
      const r = CROSSED_RADIUS, d = r * Math.SQRT1_2;
      return {
        parts: [
          { kind: 'ellipse', cx: 0, cy: 0, rx: r, ry: r, role: 'body' },
          { kind: 'line', x1: -d, y1: -d, x2: d, y2: d, role: 'line' },
          { kind: 'line', x1: -d, y1: d, x2: d, y2: -d, role: 'line' },
        ],
        outline: circlePts(0, 0, r), noLabel: true, narrow: true,
      };
    }
    case 'brace': case 'brace-r': case 'braces': {
      // An open brace beside the label, on no fill
      const r = Math.max(5, h * 0.1);
      const left = shape !== 'brace-r', right = shape !== 'brace';
      const parts: Part[] = [];
      if (left) parts.push({ kind: 'pen', pen: brace(-w / 2, -h / 2, h / 2, r), role: 'line' });
      if (right) parts.push({ kind: 'pen', pen: mirror(brace(-w / 2, -h / 2, h / 2, r), 0), role: 'line' });
      const x0 = left ? -w / 2 - r : -w / 2, x1 = right ? w / 2 + r : w / 2;
      return { parts, outline: rectPts(x0, -h / 2, x1 - x0, h) };
    }
    case 'doc': case 'lin-doc': case 'tag-doc': {
      const amp = h / 8, fh = h + amp;
      const half = shape === 'doc' ? w / 2 : w / 2 * 1.1;
      const top = -fh / 2, mid = fh / 2;
      const pen = documentPen(-half, half, top, mid, amp);
      const parts: Part[] = [{ kind: 'pen', pen, role: 'body' }];
      let label: Pt = [0, -amp / 2];
      if (shape === 'lin-doc') {
        parts.push({ kind: 'line', x1: -w / 2, y1: top, x2: -w / 2, y2: waveAt(-w / 2, -half, half, mid, amp), role: 'line' });
        label = [(half - w / 2) / 2, -amp / 2];
      } else if (shape === 'tag-doc') {
        const tagW = 0.2 * w, tagH = 0.2 * h, end = waveAt(half, -half, half, mid, amp);
        parts.push({ kind: 'polygon', points: [[half - tagW, waveAt(half - tagW, -half, half, mid, amp)], [half, end - tagH], [half, end]], role: 'body' });
      }
      return { parts, outline: pen.points, label };
    }
    case 'docs': {
      const o = STACK_DOCS, amp = h / 8, fh = h + amp / 2;
      const x = -w / 2, y = -fh / 2;
      // The front document, and the edges of the two behind it showing
      // above and to its right
      const front = new Pen().move(x - o, y + o).line(x - o, y + fh + o).wave(x + w - o, y + fh + o, amp, 0.8);
      const end = front.at[1];
      const outer = front.line(x + w - o, end - o).line(x + w, end - o).line(x + w, end - 2 * o).line(x + w + o, end - 2 * o)
        .line(x + w + o, y - o).line(x + o, y - o).line(x + o, y).line(x, y).line(x, y + o).close();
      const inner = new Pen().move(x, y + o).line(x + w - o, y + o).line(x + w - o, end - o).line(x + w, end - o).line(x + w, y).line(x, y).close();
      return { parts: [{ kind: 'pen', pen: outer, role: 'body' }, { kind: 'pen', pen: inner, role: 'body' }], outline: outer.points, label: [-o, o - amp / 2] };
    }
    case 'st-rect': {
      const o = STACK_RECTS, x = -w / 2, y = -h / 2;
      const outer: Pt[] = [[x - o, y + o], [x - o, y + h + o], [x + w - o, y + h + o], [x + w - o, y + h], [x + w, y + h], [x + w, y + h - o], [x + w + o, y + h - o], [x + w + o, y - o], [x + o, y - o], [x + o, y], [x, y], [x, y + o]];
      const inner: Pt[] = [[x, y + o], [x + w - o, y + o], [x + w - o, y + h], [x + w, y + h], [x + w, y], [x, y]];
      return { parts: [{ kind: 'polygon', points: outer, role: 'body' }, { kind: 'polygon', points: inner, role: 'body' }], outline: outer, label: [-o, o] };
    }
    case 'paper-tape': {
      const amp = h / 8, fh = h + 2 * amp;
      const pen = new Pen().move(-w / 2, fh / 2).wave(w / 2, fh / 2, amp, 1).line(w / 2, -fh / 2).wave(-w / 2, -fh / 2, amp, -1).close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points };
    }
    case 'delay': {
      const r = h / 2, cap = r - Math.sqrt(Math.max(0, r * r - (th / 2) * (th / 2)));
      const dw = w + 2 * cap;
      const pen = new Pen().move(-dw / 2, -h / 2).line(dw / 2 - r, -h / 2).ellipse(dw / 2 - r, 0, r, r, -Math.PI / 2, Math.PI / 2).line(-dw / 2, h / 2).close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points };
    }
    case 'h-cyl': {
      // Lying down, its round end facing right
      const ry = h / 2, rx = ry / (2.5 + h / 50), cw = w + rx;
      const body = new Pen().move(-cw / 2, ry).ellipse(-cw / 2, 0, rx, ry, Math.PI / 2, Math.PI * 1.5).line(cw / 2, -ry).ellipse(cw / 2, 0, rx, ry, -Math.PI / 2, Math.PI / 2).close();
      const face = new Pen().move(cw / 2, -ry).ellipse(cw / 2, 0, rx, ry, -Math.PI / 2, -Math.PI * 1.5);
      return { parts: [{ kind: 'pen', pen: body, role: 'body' }, { kind: 'pen', pen: face, role: 'line' }], outline: body.points, label: [-rx, 0] };
    }
    case 'lin-cyl': {
      const ry = Math.min(T.cylinderRy, w / 6), ch = h + 2 * ry, gap = ch * 0.1;
      const { body, rims } = cylinderPens(w, ch, ry);
      const top = -ch / 2 + ry;
      return {
        parts: [{ kind: 'pen', pen: body, role: 'body' }, { kind: 'pen', pen: rims(top), role: 'line' }, { kind: 'pen', pen: rims(top + gap), role: 'line' }],
        outline: body.points, label: [0, (ry + gap) / 2],
      };
    }
    case 'curv-trap': {
      const r = h / 2, cap = r - Math.sqrt(Math.max(0, r * r - (th / 2) * (th / 2)));
      const side = Math.max(h / 4, cap);
      const cw = Math.max(w + 2 * side, w * 1.25);
      const rw = cw - r, tip = h / 4;
      const pen = new Pen().move(rw, 0).line(tip, 0).line(0, h / 2).line(tip, h).line(rw, h).ellipse(rw, h / 2, r, r, Math.PI / 2, -Math.PI / 2).close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points, label: [cw / 2, h / 2] };
    }
    case 'div-rect': {
      const band = h * 0.2, dh = h + band;
      return {
        parts: [
          { kind: 'rect', x: -w / 2, y: -dh / 2, w, h: dh, role: 'body' },
          { kind: 'line', x1: -w / 2, y1: -dh / 2 + band, x2: w / 2, y2: -dh / 2 + band, role: 'line' },
        ],
        outline: rect(w, dh), label: [0, band / 2],
      };
    }
    case 'tri': case 'flip-tri': {
      // As wide at its base as it is tall, the label by its base
      const s = w + th, up = shape === 'tri';
      const pts: Pt[] = up ? [[-s / 2, s / 2], [s / 2, s / 2], [0, -s / 2]] : [[-s / 2, -s / 2], [s / 2, -s / 2], [0, s / 2]];
      const ly = s / 2 - th / 2 - T.padY;
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts, label: [0, up ? ly : -ly], narrow: true };
    }
    case 'win-pane': {
      const pw = w + PANE, ph = h + PANE;
      return {
        parts: [
          { kind: 'rect', x: -pw / 2, y: -ph / 2, w: pw, h: ph, role: 'body' },
          { kind: 'line', x1: -pw / 2, y1: -ph / 2 + PANE, x2: pw / 2, y2: -ph / 2 + PANE, role: 'line' },
          { kind: 'line', x1: -pw / 2 + PANE, y1: -ph / 2, x2: -pw / 2 + PANE, y2: ph / 2, role: 'line' },
        ],
        outline: rect(pw, ph), label: [PANE / 2, PANE / 2],
      };
    }
    case 'notch-pent': {
      const pts: Pt[] = [[-w / 2 * 0.8, -h / 2], [w / 2 * 0.8, -h / 2], [w / 2, -h / 2 * 0.6], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2 * 0.6]];
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts };
    }
    case 'sl-rect': {
      // The top slopes up to the right, half the label's box higher there
      const pts: Pt[] = [[-w / 2, -h / 2], [-w / 2, h / 2], [w / 2, h / 2], [w / 2, -h]];
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts };
    }
    case 'bow-rect': {
      const ry = h / 2, rx = ry / (2.5 + h / 50);
      const pen = new Pen().move(w / 2, -ry).line(-w / 2, -ry).ellipse(-w / 2, 0, rx, ry, -Math.PI / 2, -Math.PI * 1.5)
        .line(w / 2, ry).ellipse(w / 2, 0, rx, ry, Math.PI / 2, Math.PI * 1.5).close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points };
    }
    case 'tag-rect': {
      const tag = 0.2 * h, rw = w + tag;
      return {
        parts: [
          { kind: 'rect', x: -rw / 2, y: -h / 2, w: rw, h, role: 'body' },
          { kind: 'polygon', points: [[rw / 2 - tag, h / 2], [rw / 2, h / 2], [rw / 2, h / 2 - tag]], role: 'body' },
        ],
        outline: rect(rw, h),
      };
    }
    case 'folder': {
      const fw = Math.max(w, 90), tabH = Math.max(Math.min(h * 0.16, 14), 8), fh = h + tabH, tabW = Math.max(fw * 0.38, 28);
      const top = -fh / 2;
      const pts: Pt[] = [[-fw / 2, top], [-fw / 2 + tabW, top], [-fw / 2 + tabW, top + tabH], [fw / 2, top + tabH], [fw / 2, fh / 2], [-fw / 2, fh / 2]];
      return { parts: [{ kind: 'polygon', points: pts, role: 'body' }], outline: pts, label: [0, tabH / 2] };
    }
    case 'bucket': {
      const bw = Math.max(w, 80), rim = Math.max(Math.min(bw * 0.08, 12), 5), bh = h + rim;
      const topY = -bh / 2 + rim, botY = bh / 2, base = bw * 0.72;
      const body = new Pen().move(-bw / 2, topY).line(-base / 2, botY).ellipse(0, botY, base / 2, rim, Math.PI, 0)
        .line(bw / 2, topY).ellipse(0, topY, bw / 2, rim, 0, -Math.PI).close();
      return {
        parts: [{ kind: 'pen', pen: body, role: 'body' }, { kind: 'ellipse', cx: 0, cy: topY, rx: bw / 2, ry: rim, role: 'body' }],
        outline: body.points, label: [0, (topY + botY) / 2],
      };
    }
    case 'console': case 'browser': {
      // A rounded window: a terminal's prompt sign, or a browser's bar of
      // three dots and an address field, above the label
      const band = shape === 'console' ? 20 : 18;
      const cw = Math.max(w, 90), ch = h + band, l = -cw / 2, top = -ch / 2;
      const parts: Part[] = [{ kind: 'rect', x: l, y: top, w: cw, h: ch, r: 12, role: 'body' }];
      if (shape === 'console') {
        parts.push({ kind: 'pen', pen: new Pen().move(l + 12, top + 6).line(l + 18, top + 10.5).line(l + 12, top + 15).move(l + 20, top + 16).line(l + 28, top + 16), role: 'line', width: 1.75 });
      } else {
        parts.push({ kind: 'line', x1: l, y1: top + band, x2: -l, y2: top + band, role: 'line', width: 1 });
        for (let i = 0; i < 3; i++) parts.push({ kind: 'ellipse', cx: l + 12 + i * 9, cy: top + band / 2, rx: 2.5, ry: 2.5, role: 'solid', width: 0 });
        parts.push({ kind: 'rect', x: l + 44, y: top + 4, w: Math.max(cw - 56, 10), h: band - 8, r: 3, role: 'line', width: 0.75 });
      }
      return { parts, outline: rectPts(l, top, cw, ch), label: [0, band / 2] };
    }
    case 'person': {
      // A round head over a rounded body, the label in the body
      const pw = Math.max(w, 100), head = Math.min(Math.max(pw * 0.23, 16), 56), overlap = head * 0.27;
      const bodyH = th + 2 * T.padX, bodyR = Math.min(pw * 0.177, bodyH * 0.45);
      const total = bodyH + 2 * head - overlap, top = -total / 2, bodyTop = top + 2 * head - overlap, bot = total / 2;
      const hc = top + head, dy = bodyTop - hc, dx = Math.sqrt(Math.max(0, head * head - dy * dy)), a = Math.atan2(dy, dx);
      const l = -pw / 2, r = pw / 2;
      const outline: Pt[] = [
        ...arcPoints(0, hc, head, head, a, -Math.PI - a, 24),
        ...arcPoints(l + bodyR, bodyTop + bodyR, bodyR, bodyR, -Math.PI / 2, -Math.PI, 6),
        ...arcPoints(l + bodyR, bot - bodyR, bodyR, bodyR, Math.PI, Math.PI / 2, 6),
        ...arcPoints(r - bodyR, bot - bodyR, bodyR, bodyR, Math.PI / 2, 0, 6),
        ...arcPoints(r - bodyR, bodyTop + bodyR, bodyR, bodyR, 0, -Math.PI / 2, 6),
        [Math.max(dx, r - bodyR), bodyTop],
      ];
      return {
        parts: [
          { kind: 'rect', x: l, y: bodyTop, w: pw, h: bodyH, r: bodyR, role: 'body' },
          { kind: 'ellipse', cx: 0, cy: hc, rx: head, ry: head, role: 'body' },
        ],
        outline, label: [0, bodyTop + bodyH / 2],
      };
    }
    case 'bang': {
      // Mermaid's bang: scallops curving in, all round
      const bw = tw + 75, bh = th + 60, r = 0.15 * bw;
      const pen = new Pen().move(0, 0);
      const steps: Array<[number, number, number]> = [
        [r, 0.25 * bw, -0.1 * bh], [r, 0.25 * bw, 0], [r, 0.25 * bw, 0], [r, 0.25 * bw, 0.1 * bh],
        [r, 0.15 * bw, 0.33 * bh], [r * 0.8, 0, 0.34 * bh], [r, -0.15 * bw, 0.33 * bh],
        [r, -0.25 * bw, 0.15 * bh], [r, -0.25 * bw, 0], [r, -0.25 * bw, 0], [r, -0.25 * bw, -0.15 * bh],
        [r, -0.1 * bw, -0.33 * bh], [r * 0.8, 0, -0.34 * bh], [r, 0.1 * bw, -0.33 * bh],
      ];
      for (const [rr, ddx, ddy] of steps) { const [x, y] = pen.at; pen.arc(rr, rr, false, false, x + ddx, y + ddy); }
      pen.close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points, label: [bw / 2, bh / 2] };
    }
    case 'cloud': {
      // Mermaid's cloud: bulges out, all round
      const r1 = 0.15 * w, r2 = 0.25 * w, r3 = 0.35 * w, r4 = 0.2 * w;
      const pen = new Pen().move(0, 0);
      const steps: Array<[number, number, number, number]> = [
        [r1, r1, 0.25 * w, -0.1 * w], [r3, r3, 0.4 * w, -0.1 * w], [r2, r2, 0.35 * w, 0.2 * w], [r1, r1, 0.15 * w, 0.35 * h],
        [r4, r4, -0.15 * w, 0.65 * h], [r2, r1, -0.25 * w, 0.15 * w], [r3, r3, -0.5 * w, 0], [r1, r1, -0.25 * w, -0.15 * w],
        [r1, r1, -0.1 * w, -0.35 * h], [r4, r4, 0.1 * w, -0.65 * h],
      ];
      for (const [rx, ry, ddx, ddy] of steps) { const [x, y] = pen.at; pen.arc(rx, ry, false, true, x + ddx, y + ddy); }
      pen.close();
      return { parts: [{ kind: 'pen', pen, role: 'body' }], outline: pen.points, label: [w / 2, h / 2] };
    }
    default:
      return undefined;
  }
}
