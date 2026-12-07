// A Sankey diagram's nodes and links laid out as d3-sankey 0.12 (which
// Mermaid uses) lays them out, step for step, so a node lands where
// Mermaid puts it: each node's value the larger of what flows in and out;
// its depth (links from the first nodes) and height (links to the last);
// its column by the alignment (justify, left, right or center) from those;
// columns spread evenly across the width, nodes as tall as their value at
// one scale for all, spaced by the padding; then six passes of relaxation,
// right to left and left to right, each moving a node toward where its
// links would run level, by their values, and pushing apart nodes that
// overlap; and last, each link's place on its two nodes, ordered by where
// the node at its other end is. A loop of links can't be laid out this
// way, as d3-sankey can't: it's an error naming a link of it. Sorts are
// stable, as JavaScript's are, so the layout is the same each time. Values
// whose sums are past a number's range are an error, as no scale draws them.
//
// The method, and the shape of its steps (targetTop, sourceTop, the
// collision passes), are adapted from d3-sankey 0.12.3, Copyright 2015
// Mike Bostock, under the BSD 3-Clause License (see NOTICE.txt).

import { maxOf } from '../arrays';
import { MermaidError } from './common';
import type { SankeyAlignment, SankeyLink } from './sankey-parse';
import { THEME } from './theme';

export interface SankeyNodeBox {
  name: string;
  /** Its place in the order first named */
  index: number;
  value: number;
  depth: number;
  height: number;
  /** Its column, from 0 */
  layer: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Links leaving it, in order down its right side */
  sourceLinks: SankeyLinkBand[];
  /** Links reaching it, in order down its left side */
  targetLinks: SankeyLinkBand[];
}

export interface SankeyLinkBand {
  source: SankeyNodeBox;
  target: SankeyNodeBox;
  value: number;
  /** Its place in the source */
  index: number;
  line: number;
  /** Its thickness, and the middle of its ends, on its source and target */
  width: number;
  y0: number;
  y1: number;
}

export interface SankeyLayoutOptions {
  width: number;
  height: number;
  nodeWidth: number;
  nodePadding: number;
  align: SankeyAlignment;
}

export interface SankeyLayout {
  nodes: SankeyNodeBox[];
  links: SankeyLinkBand[];
}

const byBreadth = (a: SankeyNodeBox, b: SankeyNodeBox) => a.y0 - b.y0;
const bySourceBreadth = (a: SankeyLinkBand, b: SankeyLinkBand) => byBreadth(a.source, b.source) || a.index - b.index;
const byTargetBreadth = (a: SankeyLinkBand, b: SankeyLinkBand) => byBreadth(a.target, b.target) || a.index - b.index;

/** A loop among `links`, as an error naming the link that closes it */
function loopError(nodes: SankeyNodeBox[]): MermaidError {
  const state = new Map<SankeyNodeBox, 1 | 2>();
  const path: SankeyLinkBand[] = [];
  const visit = (n: SankeyNodeBox): SankeyLinkBand | undefined => {
    state.set(n, 1);
    for (const link of n.sourceLinks) {
      const s = state.get(link.target);
      if (s === 1) { path.push(link); return link; }
      if (s === undefined) {
        path.push(link);
        const found = visit(link.target);
        if (found) return found;
        path.pop();
      }
    }
    state.set(n, 2);
    return undefined;
  };
  for (const n of nodes) {
    if (state.has(n)) continue;
    const closing = visit(n);
    if (!closing) continue;
    if (closing.source === closing.target) return new MermaidError('A link can\'t run from ' + closing.source.name + ' to itself', closing.line);
    const from = path.findIndex(l => l.source === closing.target);
    const names = path.slice(from).map(l => l.source.name);
    return new MermaidError('Links can\'t run in a loop: ' + names.join(' → ') + ' → ' + closing.target.name, closing.line);
  }
  return new MermaidError('Links can\'t run in a loop');
}

/** How far each node is from the first (`forward`) or last nodes, in links */
function distances(nodes: SankeyNodeBox[], forward: boolean): void {
  let current = new Set(nodes);
  let x = 0;
  while (current.size) {
    const next = new Set<SankeyNodeBox>();
    for (const node of current) {
      if (forward) node.depth = x; else node.height = x;
      for (const link of forward ? node.sourceLinks : node.targetLinks) next.add(forward ? link.target : link.source);
    }
    if (++x > nodes.length) throw loopError(nodes);
    current = next;
  }
}

/** The column `node` goes in of `n`, by `align`, as d3-sankey's do */
function column(node: SankeyNodeBox, n: number, align: SankeyAlignment): number {
  switch (align) {
    case 'left': return node.depth;
    case 'right': return n - 1 - node.height;
    case 'center':
      return node.targetLinks.length ? node.depth
        : node.sourceLinks.length ? -maxOf(node.sourceLinks.map(l => -l.target.depth)) - 1
          : 0;
    case 'justify': return node.sourceLinks.length ? node.depth : n - 1;
  }
}

export function layoutSankey(names: readonly string[], input: readonly SankeyLink[], opts: SankeyLayoutOptions): SankeyLayout {
  const { width: x1, height: y1, align } = opts;
  const x0 = 0, y0 = 0;
  // Passes of relaxation, as d3-sankey makes
  const iterations = 6;
  const nodes: SankeyNodeBox[] = names.map((name, index) => ({
    name, index, value: 0, depth: 0, height: 0, layer: 0, x0: 0, x1: 0, y0: 0, y1: 0, sourceLinks: [], targetLinks: [],
  }));
  const byName = new Map(nodes.map(n => [n.name, n]));
  const links: SankeyLinkBand[] = input.map((l, index) => {
    const link: SankeyLinkBand = { source: byName.get(l.source)!, target: byName.get(l.target)!, value: l.value, index, line: l.line, width: 0, y0: 0, y1: 0 };
    link.source.sourceLinks.push(link);
    link.target.targetLinks.push(link);
    return link;
  });
  const sum = (ls: SankeyLinkBand[]) => ls.reduce((a, l) => a + l.value, 0);
  for (const node of nodes) {
    node.value = Math.max(sum(node.sourceLinks), sum(node.targetLinks));
    if (!Number.isFinite(node.value)) {
      const own = sum(node.sourceLinks) === Infinity ? node.sourceLinks : node.targetLinks;
      throw new MermaidError('The links of ' + node.name + ' add up to more than can be drawn', own[own.length - 1].line);
    }
  }
  // Values so large that weighing them by the columns a link spans, or by
  // a position, would pass a number's range are laid out as shares of the
  // largest, which gives the same layout; they're put back after
  const values = nodes.map(n => n.value), linkValues = links.map(l => l.value);
  const largest = maxOf(values, 0);
  if (largest > 1e100) {
    for (const node of nodes) node.value /= largest;
    for (const link of links) link.value /= largest;
  }
  distances(nodes, true);
  distances(nodes, false);

  // Columns, spread across the width, the nodes narrowed where the width
  // leaves too little room between them for links
  const n = maxOf(nodes.map(d => d.depth), 0) + 1;
  const gap = Math.min(THEME.sankey.minColumnGap, (x1 - x0) / (2 * n - 1));
  const dx = Math.min(opts.nodeWidth, (x1 - x0 - (n - 1) * gap) / n);
  const kx = (x1 - x0 - dx) / (n - 1);
  const columns: SankeyNodeBox[][] = Array.from({ length: n }, () => []);
  for (const node of nodes) {
    const i = Math.max(0, Math.min(n - 1, Math.floor(column(node, n, align))));
    node.layer = i;
    node.x0 = x0 + i * kx;
    node.x1 = node.x0 + dx;
    columns[i].push(node);
  }
  const filled = columns.filter(c => c.length > 0);
  // The padding, narrowed where a full column's nodes would take less than
  // minNodeShare of the height (d3-sankey only keeps them above none)
  const spaces = maxOf(filled.map(c => c.length), 0) - 1;
  const py = Math.min(opts.nodePadding, (y1 - y0) * (1 - THEME.sankey.minNodeShare) / spaces);

  const reorderLinks = (ns: SankeyNodeBox[]) => {
    for (const { sourceLinks, targetLinks } of ns) {
      sourceLinks.sort(byTargetBreadth);
      targetLinks.sort(bySourceBreadth);
    }
  };
  const reorderNodeLinks = ({ sourceLinks, targetLinks }: SankeyNodeBox) => {
    for (const { source } of targetLinks) source.sourceLinks.sort(byTargetBreadth);
    for (const { target } of sourceLinks) target.targetLinks.sort(bySourceBreadth);
  };

  // Each column stacked from the top at one scale, then spread down
  let ky = Infinity;
  for (const c of filled) {
    // A column of no value has no scale (NaN, or Infinity) to give
    const k = (y1 - y0 - (c.length - 1) * py) / c.reduce((a, d) => a + d.value, 0);
    if (k < ky) ky = k;
  }
  // Where every value is 0 there's no scale: nodes and links have none
  if (!Number.isFinite(ky)) ky = 0;
  for (const c of filled) {
    let y = y0;
    for (const node of c) {
      node.y0 = y;
      node.y1 = y + node.value * ky;
      y = node.y1 + py;
      for (const link of node.sourceLinks) link.width = link.value * ky;
    }
    const spread = (y1 - y + py) / (c.length + 1);
    c.forEach((node, i) => { node.y0 += spread * (i + 1); node.y1 += spread * (i + 1); });
    reorderLinks(c);
  }

  /** Where `target`'s top would be for its link from `source` to run level */
  const targetTop = (source: SankeyNodeBox, target: SankeyNodeBox) => {
    let y = source.y0 - (source.sourceLinks.length - 1) * py / 2;
    for (const { target: node, width } of source.sourceLinks) { if (node === target) break; y += width + py; }
    for (const { source: node, width } of target.targetLinks) { if (node === source) break; y -= width; }
    return y;
  };
  /** Where `source`'s top would be for its link to `target` to run level */
  const sourceTop = (source: SankeyNodeBox, target: SankeyNodeBox) => {
    let y = target.y0 - (target.targetLinks.length - 1) * py / 2;
    for (const { source: node, width } of target.targetLinks) { if (node === source) break; y += width + py; }
    for (const { target: node, width } of source.sourceLinks) { if (node === target) break; y -= width; }
    return y;
  };
  const pushDown = (c: SankeyNodeBox[], y: number, i: number, alpha: number) => {
    for (; i < c.length; ++i) {
      const node = c[i];
      const d = (y - node.y0) * alpha;
      if (d > 1e-6) { node.y0 += d; node.y1 += d; }
      y = node.y1 + py;
    }
  };
  const pushUp = (c: SankeyNodeBox[], y: number, i: number, alpha: number) => {
    for (; i >= 0; --i) {
      const node = c[i];
      const d = (node.y1 - y) * alpha;
      if (d > 1e-6) { node.y0 -= d; node.y1 -= d; }
      y = node.y0 - py;
    }
  };
  // Apart from the middle node out, then within the extent
  const resolveCollisions = (c: SankeyNodeBox[], alpha: number) => {
    const i = c.length >> 1;
    const subject = c[i];
    pushUp(c, subject.y0 - py, i - 1, alpha);
    pushDown(c, subject.y1 + py, i + 1, alpha);
    pushUp(c, y1, c.length - 1, alpha);
    pushDown(c, y0, 0, alpha);
  };
  /** Each node of `c` moved toward where its links (in, or out) run level */
  const relax = (c: SankeyNodeBox[], incoming: boolean, alpha: number, beta: number) => {
    for (const node of c) {
      let y = 0, w = 0;
      for (const link of incoming ? node.targetLinks : node.sourceLinks) {
        const v = link.value * (link.target.layer - link.source.layer);
        y += (incoming ? targetTop(link.source, node) : sourceTop(node, link.target)) * v;
        w += v;
      }
      if (!(w > 0)) continue;
      const d = (y / w - node.y0) * alpha;
      node.y0 += d;
      node.y1 += d;
      reorderNodeLinks(node);
    }
    c.sort(byBreadth);
    resolveCollisions(c, beta);
  };
  for (let i = 0; i < iterations; ++i) {
    const alpha = Math.pow(0.99, i);
    const beta = Math.max(1 - alpha, (i + 1) / iterations);
    for (let k = columns.length - 2; k >= 0; --k) if (columns[k].length) relax(columns[k], false, alpha, beta);
    for (let k = 1; k < columns.length; ++k) if (columns[k].length) relax(columns[k], true, alpha, beta);
  }

  for (const node of nodes) {
    let ys = node.y0, yt = node.y0;
    for (const link of node.sourceLinks) { link.y0 = ys + link.width / 2; ys += link.width; }
    for (const link of node.targetLinks) { link.y1 = yt + link.width / 2; yt += link.width; }
  }
  nodes.forEach((n, i) => { n.value = values[i]; });
  links.forEach((l, i) => { l.value = linkValues[i]; });
  return { nodes, links };
}
