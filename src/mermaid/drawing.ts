// What renderers of nodes and edges laid out by layered-layout.ts share:
// where a ray leaves a shape's outline (an edge's end), a smooth path
// through layout's points, a node's loops (its edges to itself), and
// fitting the shapes drawn into the picture; and an arc as curves.

import { maxOf } from '../arrays';
import type { Point } from './layered-layout';
import { num, textLines, type Shape } from './scene';
import { linesWidth, runsWidth } from './text-metrics';

/** Where the ray from `origin`, inside `polygon`, along `dir` leaves it */
export function rayExit(origin: Point, dir: Point, polygon: ReadonlyArray<readonly [number, number]>): Point {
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

/** Where the line through `origin` along `dir` crosses `polygon` furthest
 *  along `dir`: the side an edge coming in against `dir` meets first. The
 *  whole line counts, not only what is ahead of `origin`, which an edge's
 *  port, off the middle of a narrow shape (a bolt), can stand outside of.
 *  `origin` where the line misses it */
export function outerExit(origin: Point, dir: Point, polygon: ReadonlyArray<readonly [number, number]>): Point {
  let best = -Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = polygon[i], [bx, by] = polygon[(i + 1) % polygon.length];
    const ex = bx - ax, ey = by - ay;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ox = ax - origin.x, oy = ay - origin.y;
    const t = (ox * ey - oy * ex) / den, u = (ox * dir.y - oy * dir.x) / den;
    if (u >= -1e-9 && u <= 1 + 1e-9) best = Math.max(best, t);
  }
  return Number.isFinite(best) ? { x: origin.x + dir.x * best, y: origin.y + dir.y * best } : origin;
}

function unit(p: Point): Point {
  const l = Math.hypot(p.x, p.y);
  return l < 1e-9 ? { x: 0, y: 1 } : { x: p.x / l, y: p.y / l };
}

export function midpoint(path: Point[]): Point {
  if (path.length % 2 === 1) return path[(path.length - 1) / 2];
  const a = path[path.length / 2 - 1], b = path[path.length / 2];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** A smooth path through `pts`: cubics whose tangents are `t0` at the
 *  start, `t1` at the end, and along `axis` at each point between */
export function smoothPath(pts: Point[], t0: Point, t1: Point, axis: Point): string {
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

export interface Size { width: number; height: number }

// A node's edges to itself are loops out of one side of its box: its right
// side where the ranks run down (`vertical`), its bottom where they run
// across. Each loop has a band of the side of its own, from the side's top
// (left) in the loops' order, its label beside it; where the bands are too
// narrow for the labels, the labels go back to back along the side about
// its middle.
// `labels` holds the node's loops' labels in order, undefined for none.

/** A label's size out from the side, and along it with a gap */
const labelOut = (l: Size | undefined, vertical: boolean) => l ? (vertical ? l.width : l.height) : 0;
const labelAlong = (l: Size | undefined, vertical: boolean) => l ? (vertical ? l.height : l.width) + 4 : 0;

/** Where along a side `len` long, from its middle, each loop's label goes */
function labelSpots(labels: ReadonlyArray<Size | undefined>, vertical: boolean, len: number): Array<number | undefined> {
  const band = len / labels.length;
  if (band >= maxOf(labels.map(l => labelAlong(l, vertical)), 0)) return labels.map((l, k) => l ? -len / 2 + band * (k + 0.5) : undefined);
  let at = -labels.reduce((sum, l) => sum + labelAlong(l, vertical), 0) / 2;
  return labels.map(l => {
    if (!l) return undefined;
    const a = labelAlong(l, vertical);
    at += a;
    return at - a / 2;
  });
}

/** The room a node needs for its loops and their labels: out from each of
 *  its sides across the ranks (as layout centers the box), and along the
 *  side, `len` long, for the labels where they're drawn */
export function selfLoopRoom(labels: ReadonlyArray<Size | undefined>, vertical: boolean, loopSize: number, len: number): { out: number; along: number } {
  const out = labels.length ? loopSize * 1.25 + maxOf(labels.map(l => labelOut(l, vertical)), 0) + 4 : 0;
  const spots = labelSpots(labels, vertical, len);
  const along = 2 * maxOf(labels.map((l, k) => l ? Math.abs(spots[k]!) + labelAlong(l, vertical) / 2 : 0), 0);
  return { out, along };
}

/** The `k`th of the loops of a box `w` by `h` centered at `c`: where it
 *  leaves the box and comes back, the way out of the side, how far its
 *  curve's control points reach out, and its label's center */
export function selfLoop(c: Point, w: number, h: number, k: number, labels: ReadonlyArray<Size | undefined>, vertical: boolean, loopSize: number): { start: Point; back: Point; out: Point; reach: Point; label?: Point } {
  // The side's middle, the way along it, and out of it
  const mid = vertical ? { x: c.x + w / 2, y: c.y } : { x: c.x, y: c.y + h / 2 };
  const u = vertical ? { x: 0, y: 1 } : { x: 1, y: 0 }, o = vertical ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const len = vertical ? h : w, band = len / labels.length, b0 = -len / 2 + band * k;
  const on = (t: number, out: number): Point => ({ x: mid.x + u.x * t + o.x * out, y: mid.y + u.y * t + o.y * out });
  const lb = labels[k];
  const label = lb ? on(labelSpots(labels, vertical, len)[k]!, loopSize * 1.25 + labelOut(lb, vertical) / 2) : undefined;
  return { start: on(b0 + band * 0.2, 0), back: on(b0 + band * 0.8, 0), out: o, reach: { x: o.x * loopSize * 1.6, y: o.y * loopSize * 1.6 }, label };
}

/** A loop's path from `a` out and back to `z`, its control points `reach` out */
export function loopPath(a: Point, z: Point, reach: Point): string {
  return 'M' + num(a.x) + ' ' + num(a.y) + ' C' + num(a.x + reach.x) + ' ' + num(a.y + reach.y) + ' ' + num(z.x + reach.x) + ' ' + num(z.y + reach.y) + ' ' + num(z.x) + ' ' + num(z.y);
}

/** The arc of the circle at (cx, cy), radius r, from angle a0 to a1
 *  (radians from 3 o'clock, clockwise on the page as a1 passes a0), as
 *  ` C…` segments of cubic Béziers, each a quarter turn or less, which
 *  the PNG and PDF drawers read where they read no arcs */
export function arcCurves(cx: number, cy: number, r: number, a0: number, a1: number): string {
  let d = '';
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9));
  for (let i = 0; i < n; i++) {
    const a = a0 + (a1 - a0) * i / n, b = a0 + (a1 - a0) * (i + 1) / n;
    // Handles along the tangents at the ends
    const k = 4 / 3 * Math.tan((b - a) / 4) * r;
    d += ' C' + num(cx + r * Math.cos(a) - k * Math.sin(a)) + ' ' + num(cy + r * Math.sin(a) + k * Math.cos(a))
      + ' ' + num(cx + r * Math.cos(b) + k * Math.sin(b)) + ' ' + num(cy + r * Math.sin(b) - k * Math.cos(b))
      + ' ' + num(cx + r * Math.cos(b)) + ' ' + num(cy + r * Math.sin(b));
  }
  return d;
}

/** `s` moved by (dx, dy), in place */
export function translate(s: Shape, dx: number, dy: number): void {
  switch (s.kind) {
    case 'rect': s.x += dx; s.y += dy; break;
    case 'ellipse': s.cx += dx; s.cy += dy; break;
    case 'line': s.x1 += dx; s.x2 += dx; s.y1 += dy; s.y2 += dy; break;
    case 'text': s.x += dx; s.y += dy; break;
    case 'polygon': s.points = s.points.map(([x, y]) => [x + dx, y + dy]); break;
    case 'path': s.d = s.d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, x: string, y: string) => num(Number(x) + dx) + ' ' + num(Number(y) + dy)); break;
  }
}

/** The box everything drawn covers (a curve within its control points),
 *  all zero where nothing is */
export function shapesBounds(shapes: readonly Shape[]): { minX: number; minY: number; maxX: number; maxY: number } {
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
        const lines = sh.runs ? textLines(sh) : undefined;
        const w = lines ? maxOf(lines.map(l => runsWidth(l.runs)), 0) : linesWidth(sh.lines, sh.size, sh.bold, sh.italic);
        const h = lines ? lines.reduce((t, l) => t + l.height, 0) : sh.lines.length * sh.lineHeight;
        const x0 = sh.anchor === 'middle' ? sh.x - w / 2 : sh.anchor === 'end' ? sh.x - w : sh.x;
        see(x0, sh.y - h / 2); see(x0 + w, sh.y + h / 2);
        break;
      }
    }
  }
  if (!Number.isFinite(minX)) { minX = minY = 0; maxX = maxY = 0; }
  return { minX, minY, maxX, maxY };
}

/** The shapes moved to sit `margin` inside the picture, and its size: the
 *  bounds of everything drawn and the margin around them */
export function fitShapes(shapes: Shape[], margin: number): { width: number; height: number } {
  const { minX, minY, maxX, maxY } = shapesBounds(shapes);
  for (const sh of shapes) translate(sh, margin - minX, margin - minY);
  return { width: maxX - minX + 2 * margin, height: maxY - minY + 2 * margin };
}
