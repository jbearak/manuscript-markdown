// A Sankey diagram drawn as Mermaid draws one, from d3-sankey's layout
// (sankey-layout.ts) in Mermaid's 600 by 400 extent or the config's: each
// node a bar in a color of the categorical palette, by its place in the
// order first named (a node with its own color in `nodeColors` takes none
// of the palette's, as in Mermaid); each link a band as thick as its value,
// from its source's right side to its target's left, its edges cubic
// Béziers whose handles reach halfway across, as d3's horizontal link has
// them; and each node's label beside it, at its middle: right of it in the
// left half of the extent, left of it in the right half, or, with
// labelStyle outlined, left of it before the column of the node of most
// value and right of it from there on. Where values are shown, a label is
// the name, then the value (rounded to two decimals, with the prefix and
// suffix) on the same line, as Mermaid's shows it.
//
// Links are drawn under the nodes, as filled shapes (not wide strokes),
// so PDF and PNG draw them alike; their edges are offset up and down from
// the link's middle, so a band is as thick as its value measured up and
// down along its length. Mermaid draws links at half opacity, blended
// over what's under them; here each is opaque, its color mixed half with
// white, so where two cross the later covers the earlier. A gradient link
// (Mermaid's default, from the source's color to the target's) is drawn
// as slices across its length, each a step of the gradient, as the
// subset has no gradients. An outlined label, which Mermaid gives a white
// halo, sits on a white box.

import { maxOf, pushAll } from '../arrays';
import { mixColor } from './common';
import { fitShapes } from './drawing';
import { layoutSankey, type SankeyLinkBand } from './sankey-layout';
import type { SankeyChart } from './sankey-parse';
import { num, type Scene, type Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const S = THEME.sankey;

interface Point { x: number; y: number }

/** The x of a link's middle `t` of the way along its Bézier, as a share of
 *  the way across: its handles are halfway across, so this is
 *  3t(1-t)/2 + t³ */
const acrossAt = (t: number) => 1.5 * t - 1.5 * t * t + t * t * t;

/** The t at which a link's Bézier is `u` of the way across */
function tAcross(u: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (acrossAt(mid) < u) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The part from t0 to t1 of the cubic Bézier `c` */
function subCurve(c: readonly Point[], t0: number, t1: number): Point[] {
  const lerp = (a: Point, b: Point, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  /** The curve from t on, as its four points */
  const after = (p: readonly Point[], t: number): Point[] => {
    const ab = lerp(p[0], p[1], t), bc = lerp(p[1], p[2], t), cd = lerp(p[2], p[3], t);
    const abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t);
    return [lerp(abc, bcd, t), bcd, cd, p[3]];
  };
  const tail = after(c, t0);
  // The tail, from t0, cut at t1: the part before t1 is the reverse's after
  const s = t0 >= 1 ? 1 : (t1 - t0) / (1 - t0);
  return after([tail[3], tail[2], tail[1], tail[0]], 1 - s).reverse();
}

/** A band whose middle is the cubic `c` and whose edges are `half` above
 *  and below it */
function bandPath(c: readonly Point[], half: number): string {
  const at = (p: Point, dy: number) => num(p.x) + ' ' + num(p.y + dy);
  return 'M' + at(c[0], -half) + ' C' + at(c[1], -half) + ' ' + at(c[2], -half) + ' ' + at(c[3], -half)
    + ' L' + at(c[3], half) + ' C' + at(c[2], half) + ' ' + at(c[1], half) + ' ' + at(c[0], half) + ' Z';
}

/** The shapes of `link`: one band in one color, or slices of the gradient
 *  from `from` to `to` */
function linkShapes(link: SankeyLinkBand, from: string, to: string): Shape[] {
  const xs = link.source.x1, xt = link.target.x0;
  const xm = (xs + xt) / 2;
  const curve: Point[] = [{ x: xs, y: link.y0 }, { x: xm, y: link.y0 }, { x: xm, y: link.y1 }, { x: xt, y: link.y1 }];
  const half = Math.max(S.minThickness, link.width) / 2;
  const span = xt - xs;
  const fill = (c: string) => mixColor(c, '#ffffff', S.linkWhite);
  if (from === to || !(span > S.sliceWidth)) return [{ kind: 'path', d: bandPath(curve, half), paint: { fill: fill(mixColor(from, to, 0.5)) } }];
  // As many slices as keep each step of color too small to see, and each
  // slice no narrower than sliceWidth
  const a = fill(from), b = fill(to);
  const diff = maxOf([1, 3, 5].map(i => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))));
  const n = Math.max(1, Math.min(S.maxSlices, Math.ceil(span / S.sliceWidth), Math.ceil(diff / S.sliceStep)));
  const shapes: Shape[] = [];
  for (let k = 0; k < n; k++) {
    // Each slice reaches a little into the next, which covers it there,
    // so no seam shows between them
    const u0 = k / n, u1 = k + 1 === n ? 1 : Math.min(1, (k + 1) / n + S.sliceOverlap / span);
    const part = subCurve(curve, k === 0 ? 0 : tAcross(u0), k + 1 === n ? 1 : tAcross(u1));
    shapes.push({ kind: 'path', d: bandPath(part, half), paint: { fill: fill(mixColor(from, to, (k + 0.5) / n)) } });
  }
  return shapes;
}

/** A value as a label shows it: rounded to two decimals (one too large
 *  to have any, as it is) */
function valueText(v: number): string {
  return v >= 1e15 ? String(v) : String(Math.round(v * 100) / 100);
}

export function renderSankey(chart: SankeyChart): Scene {
  const cfg = chart.config;
  const { nodes, links } = layoutSankey(chart.nodes, chart.links, {
    width: cfg.width, height: cfg.height, nodeWidth: cfg.nodeWidth,
    nodePadding: cfg.nodePadding + (cfg.showValues ? S.valuePadding : 0), align: cfg.nodeAlignment,
  });

  // The palette's colors go to nodes without one of their own, in order
  let next = 0;
  const colors = nodes.map(n => cfg.nodeColors.get(n.name) ?? THEME.categorical[next++ % THEME.categorical.length]);
  const colorOf = (i: number) => colors[i];

  const shapes: Shape[] = [];
  for (const link of links) {
    const from = colorOf(link.source.index), to = colorOf(link.target.index);
    const ends = cfg.linkColor === 'gradient' ? [from, to]
      : cfg.linkColor === 'source' ? [from, from] : cfg.linkColor === 'target' ? [to, to] : [cfg.linkColor, cfg.linkColor];
    pushAll(shapes, linkShapes(link, ends[0], ends[1]));
  }
  for (const node of nodes) {
    const h = Math.max(S.minThickness, node.y1 - node.y0);
    shapes.push({ kind: 'rect', x: node.x0, y: (node.y0 + node.y1 - h) / 2, w: node.x1 - node.x0, h, paint: { fill: colorOf(node.index) } });
  }

  // The layer of the node of most value, which outlined labels turn at
  let most = 0, centralLayer = 0;
  for (const node of nodes) if (node.value > most) { most = node.value; centralLayer = node.layer; }
  const backs: Shape[] = [];
  const labels: Shape[] = [];
  for (const node of nodes) {
    const name = node.name.replace(/\s*\n\s*/g, ' ');
    const text = cfg.showValues ? name + ' ' + cfg.prefix + valueText(node.value) + cfg.suffix : name;
    const leftOfNode = cfg.labelStyle === 'outlined' ? node.layer < centralLayer : node.x0 >= cfg.width / 2;
    const x = leftOfNode ? node.x0 - S.labelGap : node.x1 + S.labelGap;
    const y = (node.y0 + node.y1) / 2;
    if (cfg.labelStyle === 'outlined') {
      const w = textWidth(text, S.fontSize);
      backs.push({
        kind: 'rect', x: (leftOfNode ? x - w : x) - S.outlinePadX, y: y - S.lineHeight / 2 - S.outlinePadY,
        w: w + 2 * S.outlinePadX, h: S.lineHeight + 2 * S.outlinePadY, r: S.outlineRadius, paint: { fill: S.outlineFill },
      });
    }
    labels.push({ kind: 'text', x, y, lines: [text], size: S.fontSize, lineHeight: S.lineHeight, color: S.textColor, anchor: leftOfNode ? 'end' : 'start' });
  }
  pushAll(shapes, backs);
  pushAll(shapes, labels);

  const { width, height } = fitShapes(shapes, S.margin);
  return { width, height, background: THEME.background, shapes };
}
