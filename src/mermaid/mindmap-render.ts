// A mind map laid out and drawn. Mermaid 12 lays a mind map out with a
// force-directed layout (cose-bilkent) by default: the root in the middle,
// its branches spread round it, each subtree near its branch. This layout
// is our own, deterministic and overlap-free, and reads the same way:
//
// - The root's children are split into two runs, written order kept: the
//   first run down the right side, the rest up the left (clockwise from
//   the top right), the split the one that makes the sides most even.
// - Each side is a tree growing outward: a node's children in a column a
//   gap beyond its outer side, the column centered on it; each subtree in
//   a band of its own height, the bands stacked, so no two nodes overlap
//   (a band holds only its subtree, each level further out than the last).
// - The root's children sit on an arc round it: those far above or below
//   it move in toward the middle (never across it, nor onto the root), so
//   the branches fan out round the root as Mermaid's do.
// - Edges are curves from parent to child, under the nodes, in the child's
//   branch color, wide at the root and narrowing outward (Mermaid's
//   edge-depth widths): a filled outline, as strokes of varying width
//   aren't in the SVG subset.
// - Each of the root's children has a color of the categorical palette, in
//   order, its descendants and their edges sharing it; the root has its
//   own. Text is dark or white, whichever reads better on the fill.
// - Labels wrap at Mermaid's 200 px; where the map is then wider than a
//   6.5-inch column, at narrower widths in turn until it fits, or at the
//   narrowest (and Word shrinks the picture to the column).

import { maxOf, pushAll } from '../arrays';
import { legibleText, mixColor } from './common';
import type { MindMap, MindNode, MindShape } from './mindmap-parse';
import { num, type Scene, type Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const M = THEME.mindmap;

export interface PlacedNode {
  node: MindNode;
  depth: number;
  /** Center and size of what is drawn for it */
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
  textWidth: number;
  fill: string;
  /** +1 right of the root, -1 left, 0 the root */
  side: number;
}

export interface MindLayout {
  nodes: PlacedNode[];
  edges: Array<{ from: PlacedNode; to: PlacedNode }>;
  width: number;
  height: number;
  /** The width labels were wrapped at */
  wrap: number;
}

type Pt = readonly [number, number];

/** A shape's size round a label `tw` by `th`, and its outline drawn at a center */
interface Geometry {
  w: number;
  h: number;
  draw: (cx: number, cy: number, fill: string) => Shape[];
}

/** Points round a stadium (half sizes: straight part l, radius r) at even
 *  steps along it, clockwise from the top middle */
function stadiumPoints(l: number, r: number, n: number): Array<[number, number]> {
  const per = 4 * l + 2 * Math.PI * r;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    let s = per * i / n;
    if (s < l) { out.push([s, -r]); continue; }
    s -= l;
    if (s < Math.PI * r) { const a = -Math.PI / 2 + s / r; out.push([l + r * Math.cos(a), r * Math.sin(a)]); continue; }
    s -= Math.PI * r;
    if (s < 2 * l) { out.push([l - s, r]); continue; }
    s -= 2 * l;
    if (s < Math.PI * r) { const a = Math.PI / 2 + s / r; out.push([-l + r * Math.cos(a), r * Math.sin(a)]); continue; }
    s -= Math.PI * r;
    out.push([-l + s, -r]);
  }
  return out;
}

/** A closed outline through `pts`, each step a cubic bowed out from the
 *  middle by `k` times its length (in where k < 0), and its handles */
function bumpy(pts: Array<[number, number]>, k: number): { segs: Array<[Pt, Pt, Pt]>; extent: [number, number] } {
  const segs: Array<[Pt, Pt, Pt]> = [];
  let ex = 0, ey = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    let nx = dy / len, ny = -dx / len;
    if (nx * (a[0] + b[0]) + ny * (a[1] + b[1]) < 0) { nx = -nx; ny = -ny; }
    const c1: Pt = [a[0] + nx * k * len, a[1] + ny * k * len], c2: Pt = [b[0] + nx * k * len, b[1] + ny * k * len];
    segs.push([c1, c2, b]);
    for (const p of [a, c1, c2]) { ex = Math.max(ex, Math.abs(p[0])); ey = Math.max(ey, Math.abs(p[1])); }
  }
  return { segs, extent: [ex, ey] };
}

function bumpyPath(start: Pt, segs: Array<[Pt, Pt, Pt]>, cx: number, cy: number): string {
  const p = (q: Pt) => num(q[0] + cx) + ' ' + num(q[1] + cy);
  return 'M' + p(start) + segs.map(([c1, c2, b]) => ' C' + p(c1) + ' ' + p(c2) + ' ' + p(b)).join('') + ' Z';
}

function geometry(shape: MindShape, tw: number, th: number): Geometry {
  const rectAt = (w: number, h: number, r: number) => (cx: number, cy: number, fill: string): Shape[] =>
    [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r: r || undefined, paint: { fill } }];
  switch (shape) {
    case 'default': {
      const w = Math.max(M.minWidth, tw + 2 * M.padX), h = th + 2 * M.padY;
      return {
        w, h, draw: (cx, cy, fill) => [
          ...rectAt(w, h, M.defaultRadius)(cx, cy, fill),
          {
            kind: 'line', x1: cx - w / 2, y1: cy + h / 2 - M.underlineWidth / 2, x2: cx + w / 2, y2: cy + h / 2 - M.underlineWidth / 2,
            paint: { stroke: mixColor(fill, '#000000', M.underlineShade), strokeWidth: M.underlineWidth },
          },
        ],
      };
    }
    case 'rect': case 'rounded': {
      const w = Math.max(M.minWidth, tw + 2 * M.padX), h = th + 2 * M.padY + 4;
      return { w, h, draw: rectAt(w, h, shape === 'rect' ? 0 : Math.min(M.roundedRadius, h / 2)) };
    }
    case 'circle': {
      const r = Math.max(M.minCircleRadius, Math.hypot(tw / 2 + M.circlePad, th / 2 + M.circlePad / 2));
      return { w: 2 * r, h: 2 * r, draw: (cx, cy, fill) => [{ kind: 'ellipse', cx, cy, rx: r, ry: r, paint: { fill } }] };
    }
    case 'hexagon': {
      const h = th + 2 * M.padY + 4, i = h / 4, w = Math.max(M.minWidth, tw + 2 * M.padX) + 2 * i;
      const pts: Pt[] = [[-w / 2 + i, -h / 2], [w / 2 - i, -h / 2], [w / 2, 0], [w / 2 - i, h / 2], [-w / 2 + i, h / 2], [-w / 2, 0]];
      return { w, h, draw: (cx, cy, fill) => [{ kind: 'polygon', points: pts.map(([x, y]) => [x + cx, y + cy] as const), paint: { fill } }] };
    }
    case 'cloud': case 'bang': {
      // A stadium round the label (its half sizes a, b): radius r, and
      // half width a + 0.3r, which holds the label's corners
      // (a bang's a little wider, clear of the scallops at its ends)
      const a = tw / 2 + (shape === 'bang' ? 6 : 0), b = th / 2;
      const r0 = b + Math.max(6, 0.45 * b);
      const l = Math.max(0, a - 0.7 * r0);
      const bump = shape === 'cloud' ? M.cloudBump : M.bangBump;
      // A bang's points stand out from the stadium by as much as its
      // scallops dip in from them
      const r = shape === 'cloud' ? r0 : r0 + 0.32 * bump + 1.5;
      const n = Math.max(8, Math.round((4 * l + 2 * Math.PI * r) / bump));
      const pts = stadiumPoints(l, r, n);
      const { segs, extent } = bumpy(pts, shape === 'cloud' ? 0.6 : -0.4);
      return { w: 2 * extent[0], h: 2 * extent[1], draw: (cx, cy, fill) => [{ kind: 'path', d: bumpyPath(pts[0], segs, cx, cy), paint: { fill } }] };
    }
  }
}

/** A node measured, with its children's, and the band its subtree needs */
interface Sized {
  node: MindNode;
  depth: number;
  lines: string[];
  textWidth: number;
  geo: Geometry;
  children: Sized[];
  /** Its subtree's height, and its width from the node's inner side */
  band: number;
  extent: number;
}

function size(node: MindNode, depth: number, wrap: number): Sized {
  const lines = wrapText(node.label, M.fontSize, node.shape === 'circle' ? wrap * M.circleWrap : wrap);
  const textWidth = linesWidth(lines, M.fontSize);
  const geo = geometry(node.shape, textWidth, lines.length * M.lineHeight);
  const children = node.children.map(c => size(c, depth + 1, wrap));
  const span = children.reduce((s, c) => s + c.band, 0) + M.siblingGap * Math.max(0, children.length - 1);
  const extent = geo.w + (children.length ? M.levelGap + maxOf(children.map(c => c.extent)) : 0);
  return { node, depth, lines, textWidth, geo, children, band: Math.max(geo.h, span), extent };
}

/** One side's branches stacked about the root's middle: each one's band's
 *  top, and its distance out from the root's center */
interface Side {
  branches: Sized[];
  tops: number[];
  offsets: number[];
  height: number;
  width: number;
}

function arrangeSide(branches: Sized[], root: Sized): Side {
  const height = branches.reduce((s, b) => s + b.band, 0) + M.branchGap * Math.max(0, branches.length - 1);
  const tops: number[] = [];
  let y = -height / 2;
  for (const b of branches) { tops.push(y); y += b.band + M.branchGap; }
  const centers = branches.map((b, i) => tops[i] + b.band / 2);
  const base = root.geo.w / 2 + M.rootGap;
  // An ellipse a little taller than the side: branches far above or below
  // come in toward the middle
  const reach = maxOf(centers.map(Math.abs), 0) * 1.3;
  const clear = root.geo.h / 2 + M.branchGap;
  const offsets = branches.map((b, i) => {
    const overRoot = tops[i] < clear && tops[i] + b.band > -clear;
    if (overRoot || reach === 0) return base;
    return Math.max(M.centerGap / 2, base * Math.sqrt(Math.max(0, 1 - (centers[i] / reach) ** 2)));
  });
  const width = maxOf(branches.map((b, i) => offsets[i] + b.extent), 0);
  return { branches, tops, offsets, height, width };
}

/** The mind map laid out: each node's place and color, and its edges */
export function layoutMindmap(map: MindMap): MindLayout {
  const tree = map.root!;
  type Plan = { root: Sized; right: Side; left: Side; width: number; height: number; wrap: number };
  // Per wrap width, the best split: the one narrowest past the column (a
  // width within it counts as the column's), then the least tall. Of those,
  // the widest wrap that fits the column; where none does, the widest
  // whose picture Word shrinks no more than 2% beyond the least any wrap
  // allows: so labels wrap narrower only where that makes the text in the
  // column larger.
  const shown = (p: Plan) => Math.max(M.width, p.width + 2 * M.margin);
  const perWrap: Plan[] = M.wrapWidths.map(wrap => {
    const root = size(tree, 0, wrap);
    const n = root.children.length;
    let pick: Plan | undefined;
    // Both sides used where there are two branches or more; more on the
    // right where two splits are as good
    for (let k = n < 2 ? n : n - 1; k >= (n < 2 ? n : 1); k--) {
      const right = arrangeSide(root.children.slice(0, k), root);
      const left = arrangeSide(root.children.slice(k).reverse(), root);
      const plan: Plan = {
        root, right, left, wrap,
        width: Math.max(root.geo.w / 2, right.width) + Math.max(root.geo.w / 2, left.width),
        height: Math.max(root.geo.h, right.height, left.height),
      };
      if (!pick || shown(plan) < shown(pick) - 0.01 || (shown(plan) < shown(pick) + 0.01 && plan.height < pick.height - 0.01)) pick = plan;
    }
    return pick!;
  });
  const least = -maxOf(perWrap.map(p => -shown(p)));
  const plan = perWrap.find(p => p.width + 2 * M.margin <= M.width) ?? perWrap.find(p => shown(p) <= least * 1.02)!;

  const nodes: PlacedNode[] = [];
  const edges: MindLayout['edges'] = [];
  const colors = THEME.categorical;
  const place = (s: Sized, side: number, inner: number, top: number, fill: string, parent: PlacedNode): void => {
    const p: PlacedNode = {
      node: s.node, depth: s.depth, x: side * (inner + s.geo.w / 2), y: top + s.band / 2, w: s.geo.w, h: s.geo.h,
      lines: s.lines, textWidth: s.textWidth, fill, side,
    };
    nodes.push(p);
    edges.push({ from: parent, to: p });
    const span = s.children.reduce((t, c) => t + c.band, 0) + M.siblingGap * Math.max(0, s.children.length - 1);
    let y = top + (s.band - span) / 2;
    for (const c of s.children) {
      place(c, side, inner + s.geo.w + M.levelGap, y, fill, p);
      y += c.band + M.siblingGap;
    }
  };
  const r = plan.root;
  const root: PlacedNode = { node: r.node, depth: 0, x: 0, y: 0, w: r.geo.w, h: r.geo.h, lines: r.lines, textWidth: r.textWidth, fill: M.rootFill, side: 0 };
  nodes.push(root);
  // Colors by the order written, whichever side a branch is on
  const order = new Map(r.children.map((c, i) => [c, i]));
  for (const [side, sign] of [[plan.right, 1], [plan.left, -1]] as const) {
    side.branches.forEach((b, i) => place(b, sign, side.offsets[i], side.tops[i], colors[order.get(b)! % colors.length], root));
  }
  // Into the picture
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of nodes) {
    x0 = Math.min(x0, p.x - p.w / 2); x1 = Math.max(x1, p.x + p.w / 2);
    y0 = Math.min(y0, p.y - p.h / 2); y1 = Math.max(y1, p.y + p.h / 2);
  }
  for (const p of nodes) { p.x += M.margin - x0; p.y += M.margin - y0; }
  // Nodes and edges in the order written
  const at = new Map(nodes.map(p => [p.node, p]));
  const written: PlacedNode[] = [];
  const visit = (n: MindNode) => { written.push(at.get(n)!); n.children.forEach(visit); };
  visit(tree);
  const parentOf = new Map(edges.map(e => [e.to, e.from]));
  return { nodes: written, edges: written.slice(1).map(p => ({ from: parentOf.get(p)!, to: p })), width: x1 - x0 + 2 * M.margin, height: y1 - y0 + 2 * M.margin, wrap: plan.wrap };
}

/** The outline of a cubic from p0 to p3 drawn `w0` wide at its start and
 *  `w1` at its end, as a polygon: down one side and back up the other */
function taper(p0: Pt, p1: Pt, p2: Pt, p3: Pt, w0: number, w1: number): Array<[number, number]> {
  const steps = 16;
  const left: Array<[number, number]> = [], right: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    let dx = 3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]);
    let dy = 3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]);
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) { dx = p3[0] - p0[0]; dy = p3[1] - p0[1]; }
    const l = Math.hypot(dx, dy) || 1, half = (w0 + (w1 - w0) * t) / 2;
    left.push([x - dy / l * half, y + dx / l * half]);
    right.push([x + dy / l * half, y - dx / l * half]);
  }
  return [...left, ...right.reverse()];
}

export function renderMindmap(map: MindMap): Scene {
  const layout = layoutMindmap(map);
  const shapes: Shape[] = [];
  const widths = M.edgeWidths;
  const widthAt = (depth: number) => widths[Math.min(depth, widths.length - 1)];
  for (const { from, to } of layout.edges) {
    const s = to.side;
    const inset = (p: PlacedNode) => Math.min(p.w / 2, M.edgeInset);
    const p3: Pt = [to.x - s * (to.w / 2 - inset(to)), to.y];
    let p0: Pt, p1: Pt, p2: Pt;
    if (from.depth === 0) {
      // Out of the root toward the child, into it level
      p0 = [from.x, from.y];
      p1 = [p0[0] + (p3[0] - p0[0]) / 2, p0[1] + (p3[1] - p0[1]) / 2];
      p2 = [p3[0] - (p3[0] - p0[0]) * 0.35, p3[1]];
    } else {
      p0 = [from.x + s * (from.w / 2 - inset(from)), from.y];
      p1 = [(p0[0] + p3[0]) / 2, p0[1]];
      p2 = [(p0[0] + p3[0]) / 2, p3[1]];
    }
    shapes.push({ kind: 'polygon', points: taper(p0, p1, p2, p3, widthAt(from.depth), widthAt(from.depth + 1)), paint: { fill: to.fill } });
  }
  for (const p of layout.nodes) {
    const geo = geometry(p.node.shape, p.textWidth, p.lines.length * M.lineHeight);
    pushAll(shapes, geo.draw(p.x, p.y, p.fill));
    shapes.push({
      kind: 'text', x: p.x, y: p.y, lines: p.lines, size: M.fontSize, lineHeight: M.lineHeight,
      color: legibleText(p.fill, M.textColor, M.lightText), anchor: 'middle',
    });
  }
  return { width: layout.width, height: layout.height, background: THEME.background, shapes };
}
