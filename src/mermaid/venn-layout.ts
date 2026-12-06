// Where a Venn diagram's circles go, and where each part's label goes, by
// the method of venn.js (Ben Frederickson's, as @upsetjs/venn.js 2.0 has
// it, MIT licensed; see NOTICE.txt), which Mermaid draws its Venn diagrams
// with. This is our own code of the same steps, so a diagram is laid out
// as Mermaid lays it out:
//
// 1. Each set is a circle whose area is its size. Each pair of sets is
//    given the distance at which their circles overlap by their union's
//    size (by bisection); a pair with no union is to overlap by nothing.
// 2. Sets are placed greedily, the most overlapped first at the origin,
//    each next at the candidate point (at that distance from a placed set,
//    along an axis, or where two such distances meet) whose pairs' overlap
//    areas are nearest their sizes (least squared error).
// 3. The Nelder-Mead method moves the circles to reduce that error over
//    every union, those of three sets or more by the exact area where
//    their circles all overlap. It runs with the coefficients, limits and
//    stopping rule of fmin, the optimizer venn.js uses.
// 4. Each group of circles that overlap is turned so its largest circle
//    is at the origin and its second right of it, mirrored so a third is
//    below that line; groups are set out side by side and below, largest
//    first; and the whole is scaled to fit the box given, centered.
// 5. A part's label goes at the point inside its circles, and outside the
//    others that don't hold them, farthest from all their edges (found by
//    Nelder-Mead from the best of a few sample points), or where venn.js
//    falls back to when that fails.
//
// venn.js tries a constrained MDS layout, started from random points, for
// diagrams of eight areas or more, and keeps it where it beats the greedy
// one; this doesn't, so the same diagram is laid out the same each time.

import { maxOf, pushAll } from '../arrays';

/** A point, in the units of the circles */
export interface Point { x: number; y: number }
export interface Circle { x: number; y: number; radius: number }
/** A set (one name) or a union (two or more) and its size */
export interface VennInput { sets: readonly string[]; size: number }

/** An arc of the edge of where circles overlap: from p2 to p1 along
 *  `circle`, clockwise, and how far it bulges from its chord */
export interface Arc { circle: Circle; width: number; p1: Point; p2: Point }

const SMALL = 1e-10;

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The area of the part of a circle of radius r cut off by a chord
 *  `width` in from its edge */
function segmentArea(r: number, width: number): number {
  return r * r * Math.acos(1 - width / r) - (r - width) * Math.sqrt(width * (2 * r - width));
}

/** The area two circles of radii r1, r2 overlap by, `d` apart */
export function circleOverlap(r1: number, r2: number, d: number): number {
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) * Math.min(r1, r2);
  const w1 = r1 - (d * d - r2 * r2 + r1 * r1) / (2 * d);
  const w2 = r2 - (d * d - r1 * r1 + r2 * r2) / (2 * d);
  return segmentArea(r1, w1) + segmentArea(r2, w2);
}

/** Where two circles' edges cross: none, or two points */
function crossings(a: Circle, b: Circle): Point[] {
  const d = distance(a, b);
  if (d >= a.radius + b.radius || d <= Math.abs(a.radius - b.radius)) return [];
  const along = (a.radius * a.radius - b.radius * b.radius + d * d) / (2 * d);
  const h = Math.sqrt(a.radius * a.radius - along * along);
  const x0 = a.x + along * (b.x - a.x) / d, y0 = a.y + along * (b.y - a.y) / d;
  const rx = -(b.y - a.y) * (h / d), ry = -(b.x - a.x) * (h / d);
  return [{ x: x0 + rx, y: y0 - ry }, { x: x0 - rx, y: y0 + ry }];
}

function centroid(points: readonly Point[]): Point {
  let x = 0, y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  return { x: x / points.length, y: y / points.length };
}

/** The area where all of `circles` overlap, and the arcs round its edge
 *  in order: none where they don't all overlap, one whole circle where
 *  the smallest lies inside all the others */
export function intersectionArea(circles: readonly Circle[]): { area: number; arcs: Arc[] } {
  const points: Array<Point & { parents: number[]; angle: number }> = [];
  // A point where three circles or more cross (as where two are one) is
  // one point, on each of them, not one for each pair: venn.js's arcs run
  // between distinct points (this differs from venn.js, which keeps each)
  const near = 1e-9 * maxOf(circles.map(c => c.radius), 1);
  for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
    for (const p of crossings(circles[i], circles[j])) {
      const same = points.find(q => distance(p, q) < near);
      if (!same) points.push({ ...p, parents: [i, j], angle: 0 });
      else for (const k of [i, j]) if (!same.parents.includes(k)) same.parents.push(k);
    }
  }
  const inner = points.filter(p => circles.every(c => distance(p, c) < c.radius + SMALL));
  const arcs: Arc[] = [];
  let arcArea = 0, polygonArea = 0;
  if (inner.length > 1) {
    // Round the points' middle, each arc between one and the next along
    // the circle of both that bulges least
    const center = centroid(inner);
    for (const p of inner) p.angle = Math.atan2(p.x - center.x, p.y - center.y);
    inner.sort((a, b) => b.angle - a.angle);
    let p2 = inner[inner.length - 1];
    for (const p1 of inner) {
      polygonArea += (p2.x + p1.x) * (p1.y - p2.y);
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      let arc: Arc | undefined;
      for (const k of p1.parents) {
        if (!p2.parents.includes(k)) continue;
        const circle = circles[k];
        const a1 = Math.atan2(p1.x - circle.x, p1.y - circle.y);
        const a2 = Math.atan2(p2.x - circle.x, p2.y - circle.y);
        let diff = a2 - a1;
        if (diff < 0) diff += 2 * Math.PI;
        const a = a2 - diff / 2;
        const width = Math.min(circle.radius * 2, distance(mid, { x: circle.x + circle.radius * Math.sin(a), y: circle.y + circle.radius * Math.cos(a) }));
        if (!arc || arc.width > width) arc = { circle, width, p1, p2 };
      }
      if (arc) {
        arcs.push(arc);
        arcArea += segmentArea(arc.circle.radius, arc.width);
        p2 = p1;
      }
    }
  } else {
    // Apart, or the smallest inside all the others
    let smallest = circles[0];
    for (const c of circles) if (c.radius < smallest.radius) smallest = c;
    const inside = circles.every(c => distance(c, smallest) <= Math.abs(smallest.radius - c.radius));
    if (inside) {
      arcArea = Math.PI * smallest.radius * smallest.radius;
      arcs.push({
        circle: smallest, width: smallest.radius * 2,
        p1: { x: smallest.x, y: smallest.y + smallest.radius }, p2: { x: smallest.x - SMALL, y: smallest.y + smallest.radius },
      });
    }
  }
  return { area: arcArea + polygonArea / 2, arcs };
}

/** The point near `x0` where `f` is least, by the Nelder-Mead method:
 *  fmin's coefficients (reflect 1, expand 2, contract 0.5, shrink 0.5)
 *  and first simplex (each coordinate 5% out, or 0.001 where it's 0),
 *  stopping after `maxIterations` or once the best and worst values are
 *  within `minErrorDelta` and the best two points within `minTolerance`
 *  in each coordinate */
function nelderMead(f: (x: number[]) => number, x0: number[], maxIterations: number, minErrorDelta: number, minTolerance: number): number[] {
  const n = x0.length;
  type Vertex = { x: number[]; fx: number };
  const simplex: Vertex[] = [{ x: x0.slice(), fx: f(x0) }];
  for (let i = 0; i < n; i++) {
    const x = x0.slice();
    x[i] = x[i] ? x[i] * 1.05 : 0.001;
    simplex.push({ x, fx: f(x) });
  }
  const weighted = (a: number, p: number[], b: number, q: number[]) => p.map((v, i) => a * v + b * q[i]);
  const replaceWorst = (v: Vertex) => { simplex[n] = v; };
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    simplex.sort((a, b) => a.fx - b.fx);
    let maxDiff = 0;
    for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(simplex[0].x[i] - simplex[1].x[i]));
    if (Math.abs(simplex[0].fx - simplex[n].fx) < minErrorDelta && maxDiff < minTolerance) break;
    const center = new Array<number>(n).fill(0);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) center[i] += simplex[j].x[i] / n;
    const worst = simplex[n];
    const at = (x: number[]): Vertex => ({ x, fx: f(x) });
    const reflected = at(weighted(2, center, -1, worst.x));
    if (reflected.fx < simplex[0].fx) {
      const expanded = at(weighted(3, center, -2, worst.x));
      replaceWorst(expanded.fx < reflected.fx ? expanded : reflected);
    } else if (reflected.fx >= simplex[n - 1].fx) {
      let shrink = false;
      if (reflected.fx > worst.fx) {
        const inside = at(weighted(0.5, center, 0.5, worst.x));
        if (inside.fx < worst.fx) replaceWorst(inside); else shrink = true;
      } else {
        const outside = at(weighted(1.5, center, -0.5, worst.x));
        if (outside.fx < reflected.fx) replaceWorst(outside); else shrink = true;
      }
      if (shrink) {
        for (let i = 1; i <= n; i++) {
          simplex[i].x = weighted(0.5, simplex[i].x, 0.5, simplex[0].x);
          simplex[i].fx = f(simplex[i].x);
        }
      }
    } else {
      replaceWorst(reflected);
    }
  }
  simplex.sort((a, b) => a.fx - b.fx);
  return simplex[0].x;
}

/** Where `f`, of opposite signs at a and b, is 0, by bisection */
function bisect(f: (x: number) => number, a: number, b: number): number {
  const fa = f(a), fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  let delta = b - a;
  for (let i = 0; i < 100; i++) {
    delta /= 2;
    const mid = a + delta, fm = f(mid);
    if (fm * fa >= 0) a = mid;
    if (Math.abs(delta) < 1e-10 || fm === 0) return mid;
  }
  return a + delta;
}

/** How far apart two circles of radii r1, r2 are to overlap by `overlap` */
function distanceForOverlap(r1: number, r2: number, overlap: number): number {
  if (Math.min(r1, r2) * Math.min(r1, r2) * Math.PI <= overlap + SMALL) return Math.abs(r1 - r2);
  return bisect(d => circleOverlap(r1, r2, d) - overlap, 0, r1 + r2);
}

type Circles = Map<string, Circle>;

/** How far the circles' overlaps are from the sizes of `areas`' unions:
 *  the sum of the squares of the differences */
function loss(circles: Circles, areas: readonly VennInput[]): number {
  let total = 0;
  for (const area of areas) {
    if (area.sets.length === 1) continue;
    let overlap: number;
    if (area.sets.length === 2) {
      const a = circles.get(area.sets[0])!, b = circles.get(area.sets[1])!;
      overlap = circleOverlap(a.radius, b.radius, distance(a, b));
    } else {
      overlap = intersectionArea(area.sets.map(s => circles.get(s)!)).area;
    }
    total += (overlap - area.size) * (overlap - area.size);
  }
  return total;
}

/** `areas`, with each pair of sets that has no union given one of size 0 */
function withMissingPairs(areas: readonly VennInput[]): VennInput[] {
  const out = [...areas];
  const ids: string[] = [];
  const pairs = new Set<string>();
  for (const a of areas) {
    if (a.sets.length === 1) ids.push(a.sets[0]);
    else if (a.sets.length === 2) { pairs.add(a.sets[0] + '\0' + a.sets[1]); pairs.add(a.sets[1] + '\0' + a.sets[0]); }
  }
  ids.sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    if (!pairs.has(ids[i] + '\0' + ids[j])) out.push({ sets: [ids[i], ids[j]], size: 0 });
  }
  return out;
}

/** Step 2: each set placed in turn, the most overlapped first */
function greedyLayout(allAreas: readonly VennInput[]): Circles {
  const circles: Circles = new Map();
  const sizes = new Map<string, number>();
  const overlaps = new Map<string, Array<{ set: string; size: number; weight: number }>>();
  for (const area of allAreas) {
    if (area.sets.length !== 1) continue;
    const set = area.sets[0];
    // Not placed yet: far off, where it overlaps nothing placed
    circles.set(set, { x: 1e10, y: 1e10, radius: Math.sqrt(area.size / Math.PI) });
    sizes.set(set, area.size);
    overlaps.set(set, []);
  }
  const pairs = allAreas.filter(a => a.sets.length === 2);
  for (const area of pairs) {
    const [left, right] = area.sets;
    // A set inside another isn't placed early for it
    const weight = area.size + SMALL >= Math.min(sizes.get(left)!, sizes.get(right)!) ? 0 : 1;
    overlaps.get(left)!.push({ set: right, size: area.size, weight });
    overlaps.get(right)!.push({ set: left, size: area.size, weight });
  }
  const order = [...overlaps.entries()].map(([set, list]) => ({ set, size: list.reduce((s, o) => s + o.size * o.weight, 0) }));
  order.sort((a, b) => b.size - a.size);
  const placed = new Set<string>();
  const place = (set: string, p: Point) => { const c = circles.get(set)!; c.x = p.x; c.y = p.y; placed.add(set); };
  place(order[0].set, { x: 0, y: 0 });
  for (const { set } of order.slice(1)) {
    const circle = circles.get(set)!;
    const near = overlaps.get(set)!.filter(o => placed.has(o.set)).sort((a, b) => b.size - a.size);
    const points: Point[] = [];
    for (let j = 0; j < near.length; j++) {
      const p1 = circles.get(near[j].set)!;
      const d1 = distanceForOverlap(circle.radius, p1.radius, near[j].size);
      // Along the axes first, which looks best
      points.push({ x: p1.x + d1, y: p1.y }, { x: p1.x - d1, y: p1.y }, { x: p1.x, y: p1.y + d1 }, { x: p1.x, y: p1.y - d1 });
      for (let k = j + 1; k < near.length; k++) {
        const p2 = circles.get(near[k].set)!;
        const d2 = distanceForOverlap(circle.radius, p2.radius, near[k].size);
        pushAll(points, crossings({ x: p1.x, y: p1.y, radius: d1 }, { x: p2.x, y: p2.y, radius: d2 }));
      }
    }
    let best = points[0], bestLoss = 1e50;
    for (const p of points) {
      circle.x = p.x; circle.y = p.y;
      const l = loss(circles, pairs);
      if (l < bestLoss) { bestLoss = l; best = p; }
    }
    place(set, best);
  }
  return circles;
}

/** Steps 1 to 3: the circles, before they're turned and scaled */
function solve(areas: readonly VennInput[]): Circles {
  const all = withMissingPairs(areas);
  const circles = greedyLayout(all);
  const ids = [...circles.keys()];
  const at = (x: number[]): Circles => new Map(ids.map((id, i) => [id, { x: x[2 * i], y: x[2 * i + 1], radius: circles.get(id)!.radius }]));
  const start = ids.flatMap(id => [circles.get(id)!.x, circles.get(id)!.y]);
  return at(nelderMead(x => loss(at(x), all), start, 500, 1e-6, 1e-5));
}

type Placed = Circle & { id: string };

interface Bounds { x0: number; x1: number; y0: number; y1: number }

function bounds(circles: readonly Circle[]): Bounds {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const c of circles) {
    b.x0 = Math.min(b.x0, c.x - c.radius); b.x1 = Math.max(b.x1, c.x + c.radius);
    b.y0 = Math.min(b.y0, c.y - c.radius); b.y1 = Math.max(b.y1, c.y + c.radius);
  }
  return b;
}

/** The groups of circles that overlap, each in the circles' order */
function clusters(circles: readonly Placed[]): Placed[][] {
  const parent = circles.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
    if (distance(circles[i], circles[j]) + SMALL < circles[i].radius + circles[j].radius) parent[find(j)] = find(i);
  }
  const groups = new Map<number, Placed[]>();
  circles.forEach((c, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(c);
  });
  return [...groups.values()];
}

/** A group turned so its largest circle is at the origin and its second
 *  at `orientation` from it (clockwise from straight down), mirrored so
 *  its third is on the side venn.js puts it */
function orient(group: Placed[], orientation: number): void {
  group.sort((a, b) => b.radius - a.radius);
  const { x: ox, y: oy } = group[0];
  for (const c of group) { c.x -= ox; c.y -= oy; }
  if (group.length === 2 && distance(group[0], group[1]) < Math.abs(group[1].radius - group[0].radius)) {
    // One inside the other: against its side
    group[1].x = group[0].x + group[0].radius - group[1].radius - SMALL;
    group[1].y = group[0].y;
  }
  if (group.length > 1) {
    const rotation = Math.atan2(group[1].x, group[1].y) - orientation;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    for (const c of group) {
      const { x, y } = c;
      c.x = cos * x - sin * y;
      c.y = sin * x + cos * y;
    }
  }
  if (group.length > 2) {
    let angle = Math.atan2(group[2].x, group[2].y) - orientation;
    while (angle < 0) angle += 2 * Math.PI;
    while (angle > 2 * Math.PI) angle -= 2 * Math.PI;
    if (angle > Math.PI) {
      const slope = group[1].y / (SMALL + group[1].x);
      for (const c of group) {
        const d = (c.x + slope * c.y) / (1 + slope * slope);
        c.x = 2 * d - c.x;
        c.y = 2 * d * slope - c.y;
      }
    }
  }
}

/** Step 4, before scaling: each group turned, the largest first, the
 *  others set out right of, below, and right of and below what's placed */
function normalize(solution: Circles): Placed[] {
  const circles: Placed[] = [...solution].map(([id, c]) => ({ id, ...c }));
  const groups = clusters(circles).map(group => {
    orient(group, Math.PI / 2);
    const b = bounds(group);
    return { group, bounds: b, size: (b.x1 - b.x0) * (b.y1 - b.y0) };
  });
  groups.sort((a, b) => b.size - a.size);
  const out = groups[0].group;
  let all = groups[0].bounds;
  const spacing = (all.x1 - all.x0) / 50;
  const add = (g: typeof groups[number] | undefined, right: boolean, below: boolean) => {
    if (!g) return;
    const b = g.bounds;
    let dx: number, dy: number;
    if (right) dx = all.x1 - b.x0 + spacing;
    else {
      dx = all.x1 - b.x1;
      const centering = (b.x1 - b.x0) / 2 - (all.x1 - all.x0) / 2;
      if (centering < 0) dx += centering;
    }
    if (below) dy = all.y1 - b.y0 + spacing;
    else {
      dy = all.y1 - b.y1;
      const centering = (b.y1 - b.y0) / 2 - (all.y1 - all.y0) / 2;
      if (centering < 0) dy += centering;
    }
    for (const c of g.group) { c.x += dx; c.y += dy; out.push(c); }
  };
  for (let i = 1; i < groups.length; i += 3) {
    add(groups[i], true, false);
    add(groups[i + 1], false, true);
    add(groups[i + 2], true, true);
    all = bounds(out);
  }
  return out;
}

/** Step 4's scaling: the circles fitted in width × height less `padding`
 *  all round, centered, in the order of `order` */
function scale(circles: readonly Placed[], order: readonly string[], width: number, height: number, padding: number): Circles {
  const w = width - 2 * padding, h = height - 2 * padding;
  const b = bounds(circles);
  const k = Math.min(w / (b.x1 - b.x0), h / (b.y1 - b.y0));
  const dx = (w - (b.x1 - b.x0) * k) / 2, dy = (h - (b.y1 - b.y0) * k) / 2;
  const byId = new Map(circles.map(c => [c.id, c]));
  return new Map(order.map(id => {
    const c = byId.get(id)!;
    return [id, { x: padding + dx + (c.x - b.x0) * k, y: padding + dy + (c.y - b.y0) * k, radius: c.radius * k }];
  }));
}

/** How far inside all `interior` and outside all `exterior` a point is:
 *  the least of those distances (below 0 where it's not) */
function margin(p: Point, interior: readonly Circle[], exterior: readonly Circle[]): number {
  let m = interior[0].radius - distance(interior[0], p);
  for (const c of interior) m = Math.min(m, c.radius - distance(c, p));
  for (const c of exterior) m = Math.min(m, distance(c, p) - c.radius);
  return m;
}

/** Step 5 for one part; undefined where its circles don't all overlap */
function textCentre(interior: readonly Circle[], exterior: readonly Circle[]): Point | undefined {
  const samples: Point[] = [];
  for (const c of interior) {
    samples.push({ x: c.x, y: c.y }, { x: c.x + c.radius / 2, y: c.y }, { x: c.x - c.radius / 2, y: c.y }, { x: c.x, y: c.y + c.radius / 2 }, { x: c.x, y: c.y - c.radius / 2 });
  }
  let start = samples[0], best = margin(samples[0], interior, exterior);
  for (const p of samples.slice(1)) {
    const m = margin(p, interior, exterior);
    if (m >= best) { start = p; best = m; }
  }
  const [x, y] = nelderMead(v => -margin({ x: v[0], y: v[1] }, interior, exterior), [start.x, start.y], 500, 1e-10, 1e-10);
  const found = { x, y };
  if (interior.every(c => distance(found, c) <= c.radius) && exterior.every(c => distance(found, c) >= c.radius)) return found;
  if (interior.length === 1) return { x: interior[0].x, y: interior[0].y };
  const { arcs } = intersectionArea(interior);
  if (arcs.length === 0) return undefined;
  if (arcs.length === 1) return { x: arcs[0].circle.x, y: arcs[0].circle.y };
  if (exterior.length) return textCentre(interior, []);
  return centroid(arcs.map(a => a.p1));
}

/** The key a part goes by: its sets' names, sorted, joined by line
 *  breaks, which no name holds */
export const areaKey = (sets: readonly string[]) => [...sets].sort().join('\n');

export interface VennLayout {
  /** Each set's circle, in the order of the areas given */
  circles: Map<string, Circle>;
  /** Each area's label point, by areaKey; none where its circles don't
   *  all overlap */
  centres: Map<string, Point>;
}

/** The layout of `areas` (sets, then unions of them; every name a union
 *  has is a set's) in a box of width × height, `padding` in from its
 *  edges. A set of size 0, and every union with it, is left out, as
 *  venn.js leaves it out */
export function layoutVenn(areas: readonly VennInput[], width: number, height: number, padding: number): VennLayout {
  const empty = new Set(areas.filter(a => a.sets.length === 1 && a.size === 0).map(a => a.sets[0]));
  const kept = areas.filter(a => !a.sets.some(s => empty.has(s)));
  if (!kept.some(a => a.sets.length === 1)) return { circles: new Map(), centres: new Map() };
  const order = kept.filter(a => a.sets.length === 1).map(a => a.sets[0]);
  const circles = scale(normalize(solve(kept)), order, width, height, padding);
  // A part's label is outside each other circle, but for one that holds
  // one of its circles
  const holders = new Map<string, string[]>(order.map(id => [id, []]));
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const a = circles.get(order[i])!, b = circles.get(order[j])!;
    const d = distance(a, b);
    if (d + b.radius <= a.radius + SMALL) holders.get(order[j])!.push(order[i]);
    else if (d + a.radius <= b.radius + SMALL) holders.get(order[i])!.push(order[j]);
  }
  const centres = new Map<string, Point>();
  for (const area of kept) {
    const inside = new Set(area.sets);
    const exclude = new Set(area.sets.flatMap(s => holders.get(s)!));
    const interior = area.sets.map(s => circles.get(s)!);
    const exterior = order.filter(id => !inside.has(id) && !exclude.has(id)).map(id => circles.get(id)!);
    const centre = textCentre(interior, exterior);
    if (centre) centres.set(areaKey(area.sets), centre);
  }
  return { circles, centres };
}
