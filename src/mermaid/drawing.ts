// What renderers of nodes and edges laid out by layered-layout.ts share:
// where a ray leaves a shape's outline (an edge's end), a smooth path
// through layout's points, and fitting the shapes drawn into the picture.

import type { Point } from './layered-layout';
import { num, type Shape } from './scene';
import { linesWidth } from './text-metrics';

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

/** The shapes moved to sit `margin` inside the picture, and its size: the
 *  bounds of everything drawn (a curve within its control points) and the
 *  margin around them */
export function fitShapes(shapes: Shape[], margin: number): { width: number; height: number } {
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
  for (const sh of shapes) translate(sh, margin - minX, margin - minY);
  return { width: maxX - minX + 2 * margin, height: maxY - minY + 2 * margin };
}
