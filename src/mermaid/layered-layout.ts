// A layered (Sugiyama) layout of a directed graph with nested clusters, top
// to bottom; a caller wanting another direction transposes the result.
//
// 1. Cycles: edges DFS finds going back are laid out reversed.
// 2. Ranks: longest path, then each node moved, within what its edges
//    allow, to where its edges are shortest, a few passes over.
// 3. Long edges are split into chains of dummy nodes, one per rank, and an
//    edge's label is a dummy of the label's size halfway down (ranks are
//    doubled where any edge has a label, as dagre does, so a label gets a
//    rank of its own between its ends').
// 4. A cluster gets a left and right border node on each rank it spans,
//    chained down, so it is a column the ordering keeps whole.
// 5. Order within ranks: barycenter sweeps down and up, keeping each
//    cluster's members together between its borders, and the order with
//    the fewest crossings.
// 6. x: Brandes–Köpf (four alignments, balanced), which straightens long
//    edges. y: each rank as tall as its tallest node, with room for the
//    clusters' padding and titles between ranks.
//
// Everything is bounded by the caller's caps on graph size; no loop here
// runs more than a fixed number of passes.

import { maxOf } from '../arrays';
import { MermaidError } from './common';

/** The most dummy and border nodes a layout makes */
const MAX_DUMMIES = 20_000;

export interface LayoutNodeInput { id: string; width: number; height: number; cluster?: string }
export interface LayoutEdgeInput { from: string; to: string; minlen: number; weight: number; label?: { width: number; height: number } }
export interface LayoutClusterInput {
  id: string;
  parent?: string;
  titleWidth: number;
  titleHeight: number;
  /** Room to keep before and after its box across the ranks (left and
   *  right of it top to bottom), for what is drawn beside it */
  before?: number;
  after?: number;
}

export interface LayoutOptions {
  nodeSep: number;
  rankSep: number;
  edgeSep: number;
  clusterPad: number;
  /** Where clusters' titles go: before their first rank, after their last,
   *  or before their left border (the top of a left-to-right drawing) */
  titleSide: 'rank-start' | 'rank-end' | 'order-start';
}

export interface Point { x: number; y: number }
export interface LayoutResult {
  nodes: Map<string, Point>;
  /** Each edge's points, from its source's center to its target's, through
   *  its dummies, in the input's order */
  edges: Array<{ points: Point[]; label?: Point }>;
  clusters: Map<string, { x: number; y: number; width: number; height: number }>;
  width: number;
  height: number;
}

type Kind = 'node' | 'dummy' | 'label' | 'border-left' | 'border-right';
interface N {
  id: number;
  key: string;
  kind: Kind;
  width: number;
  height: number;
  cluster?: string;
  rank: number;
  order: number;
  x: number;
  y: number;
}

interface E { from: number; to: number; minlen: number; weight: number }

/** How many sweeps the ordering tries, at most */
const SWEEPS = 16;

export function layeredLayout(nodesIn: readonly LayoutNodeInput[], edgesIn: readonly LayoutEdgeInput[], clustersIn: readonly LayoutClusterInput[], opt: LayoutOptions): LayoutResult {
  const nodes: N[] = [];
  const index = new Map<string, number>();
  const add = (key: string, kind: Kind, width: number, height: number, cluster?: string): N => {
    const n: N = { id: nodes.length, key, kind, width, height, cluster, rank: 0, order: 0, x: 0, y: 0 };
    nodes.push(n);
    return n;
  };
  for (const n of nodesIn) index.set(n.id, add(n.id, 'node', n.width, n.height, n.cluster).id);

  const clusters = new Map(clustersIn.map(c => [c.id, c]));
  const ancestors = (c: string | undefined): string[] => {
    const out: string[] = [];
    for (let cur = c; cur !== undefined; cur = clusters.get(cur)?.parent) out.push(cur);
    return out;
  };
  const commonCluster = (a: string | undefined, b: string | undefined): string | undefined => {
    const as = new Set(ancestors(a));
    return ancestors(b).find(c => as.has(c));
  };

  // --- 1. Cycles ---
  const realEdges = edgesIn.map(e => ({ from: index.get(e.from)!, to: index.get(e.to)!, minlen: Math.max(1, e.minlen), weight: e.weight }));
  const reversed = realEdges.map(() => false);
  {
    const out: number[][] = nodes.map(() => []);
    realEdges.forEach((e, i) => { if (e.from !== e.to) out[e.from].push(i); });
    const state = new Uint8Array(nodes.length); // 0 new, 1 on stack, 2 done
    for (const start of nodes.map(n => n.id)) {
      if (state[start]) continue;
      // Iterative DFS: a stack of (node, next out-edge to look at)
      const stack: Array<[number, number]> = [[start, 0]];
      state[start] = 1;
      while (stack.length) {
        const top = stack[stack.length - 1];
        const [v, k] = top;
        if (k >= out[v].length) { state[v] = 2; stack.pop(); continue; }
        top[1]++;
        const ei = out[v][k];
        const w = realEdges[ei].to;
        if (state[w] === 1) reversed[ei] = true;
        else if (state[w] === 0) { state[w] = 1; stack.push([w, 0]); }
      }
    }
  }
  const hasLabels = edgesIn.some(e => e.label);
  const scale = hasLabels ? 2 : 1;
  const edges: E[] = realEdges.map((e, i) => reversed[i]
    ? { from: e.to, to: e.from, minlen: e.minlen * scale, weight: e.weight }
    : { from: e.from, to: e.to, minlen: e.minlen * scale, weight: e.weight });
  const layoutEdges = edges.filter(e => e.from !== e.to);

  // --- 2. Ranks ---
  {
    const ins: E[][] = nodes.map(() => []), outs: E[][] = nodes.map(() => []);
    for (const e of layoutEdges) { outs[e.from].push(e); ins[e.to].push(e); }
    // Longest path from the sources, in topological order
    const indeg = nodes.map(n => ins[n.id].length);
    const queue = nodes.filter(n => indeg[n.id] === 0).map(n => n.id);
    const topo: number[] = [];
    while (queue.length) {
      const v = queue.shift()!;
      topo.push(v);
      for (const e of outs[v]) {
        nodes[e.to].rank = Math.max(nodes[e.to].rank, nodes[v].rank + e.minlen);
        if (--indeg[e.to] === 0) queue.push(e.to);
      }
    }
    // Each node, within its edges' bounds, where the sum of its edges'
    // weighted lengths is least: a weighted median of where its
    // neighbors would have it
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (const v of pass % 2 ? [...topo].reverse() : topo) {
        let lo = -Infinity, hi = Infinity;
        const wants: Array<[number, number]> = [];
        for (const e of ins[v]) { lo = Math.max(lo, nodes[e.from].rank + e.minlen); wants.push([nodes[e.from].rank + e.minlen, e.weight]); }
        for (const e of outs[v]) { hi = Math.min(hi, nodes[e.to].rank - e.minlen); wants.push([nodes[e.to].rank - e.minlen, e.weight]); }
        if (!wants.length) continue;
        wants.sort((a, b) => a[0] - b[0]);
        const total = wants.reduce((s, w) => s + w[1], 0);
        let acc = 0, target = wants[0][0];
        for (const [r, w] of wants) { acc += w; if (acc * 2 >= total) { target = r; break; } }
        const r = Math.min(hi, Math.max(lo, target));
        if (r !== nodes[v].rank && Number.isFinite(r)) { nodes[v].rank = r; moved = true; }
      }
      if (!moved) break;
    }
    const min = -maxOf(nodes.map(n => -n.rank));
    for (const n of nodes) n.rank -= min;
  }

  // The dummies long edges take, and the border nodes clusters take, past
  // which layout's passes would take too long: counted from the ranks
  // before any is made
  let dummies = 0;
  for (const e of edges) if (e.from !== e.to) dummies += Math.max(0, Math.abs(nodes[e.to].rank - nodes[e.from].rank) - 1);
  if (dummies > MAX_DUMMIES) throw new MermaidError('Edges too long to draw');

  // --- 3. Dummies ---
  const chains: number[][] = []; // per edge: the nodes from its (layout) source to target
  const labelOf = new Map<number, number>(); // edge index -> label dummy
  edges.forEach((e, i) => {
    if (e.from === e.to) { chains.push([e.from, e.to]); return; }
    const a = nodes[e.from], b = nodes[e.to];
    const chain = [a.id];
    const label = edgesIn[i].label;
    const labelRank = a.rank + Math.round((b.rank - a.rank) / 2);
    const cluster = commonCluster(a.cluster, b.cluster);
    for (let r = a.rank + 1; r < b.rank; r++) {
      const isLabel = label && r === labelRank;
      const d = add('e' + i + ':' + r, isLabel ? 'label' : 'dummy', isLabel ? label.width : 0, isLabel ? label.height : 0, cluster);
      d.rank = r;
      if (isLabel) labelOf.set(i, d.id);
      chain.push(d.id);
    }
    chain.push(b.id);
    chains.push(chain);
  });

  // --- 4. Cluster borders ---
  const clusterRanks = new Map<string, [number, number]>();
  // A dummy is in the clusters its edge runs inside, so widens only those
  for (const n of nodes) {
    for (const c of ancestors(n.cluster)) {
      const cur = clusterRanks.get(c);
      clusterRanks.set(c, cur ? [Math.min(cur[0], n.rank), Math.max(cur[1], n.rank)] : [n.rank, n.rank]);
    }
  }
  let borderCount = 0;
  for (const [, [r0, r1]] of clusterRanks) borderCount += 2 * (r1 - r0 + 1);
  if (borderCount > MAX_DUMMIES) throw new MermaidError('Subgraphs too deep to draw');
  const borders = new Map<string, { left: number[]; right: number[] }>();
  const chainEdges: Array<[number, number]> = []; // border to the next rank's
  for (const c of clustersIn) {
    const range = clusterRanks.get(c.id);
    if (!range) continue;
    const left: number[] = [], right: number[] = [];
    for (let r = range[0]; r <= range[1]; r++) {
      const l = add(c.id + ':L' + r, 'border-left', 0, 0, c.id); l.rank = r;
      const rt = add(c.id + ':R' + r, 'border-right', 0, 0, c.id); rt.rank = r;
      if (left.length) { chainEdges.push([left[left.length - 1], l.id]); chainEdges.push([right[right.length - 1], rt.id]); }
      left.push(l.id); right.push(rt.id);
    }
    borders.set(c.id, { left, right });
  }

  // Adjacency between consecutive ranks, segments of chains
  const preds: number[][] = nodes.map(() => []), succs: number[][] = nodes.map(() => []);
  const segWeight = new Map<string, number>();
  chains.forEach((chain, i) => {
    for (let k = 0; k + 1 < chain.length; k++) {
      const u = chain[k], v = chain[k + 1];
      if (u === v) continue;
      succs[u].push(v); preds[v].push(u);
      const key = u + ',' + v;
      segWeight.set(key, (segWeight.get(key) ?? 0) + edges[i].weight);
    }
  });
  const bPreds: number[][] = nodes.map(() => []), bSuccs: number[][] = nodes.map(() => []);
  for (const [u, v] of chainEdges) { bSuccs[u].push(v); bPreds[v].push(u); }

  const maxRank = maxOf(nodes.map(n => n.rank), 0);
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);

  // --- 5. Order ---
  // First order: a DFS from the real nodes in input order, so a graph
  // with no crossings to fix draws as written
  {
    const seen = new Uint8Array(nodes.length);
    const visit = (start: number) => {
      const stack = [start];
      while (stack.length) {
        const v = stack.pop()!;
        if (seen[v]) continue;
        seen[v] = 1;
        layers[nodes[v].rank].push(v);
        for (let k = succs[v].length - 1; k >= 0; k--) if (!seen[succs[v][k]]) stack.push(succs[v][k]);
      }
    };
    for (const n of nodes) if (n.kind === 'node' && preds[n.id].length === 0) visit(n.id);
    for (const n of nodes) if (n.kind !== 'border-left' && n.kind !== 'border-right') visit(n.id);
  }
  // A cluster tree per rank orders the layer: each cluster's members
  // between its borders, nested
  const childClusters = new Map<string | undefined, string[]>();
  for (const c of clustersIn) {
    const list = childClusters.get(c.parent) ?? [];
    list.push(c.id);
    childClusters.set(c.parent, list);
  }
  /** The layer, ordered by `bary` (undefined keeps a node's place) within
   *  each cluster, clusters ordered by their members' mean */
  const arrange = (rank: number, layer: number[], bary: Map<number, number>): number[] => {
    const byCluster = new Map<string | undefined, number[]>();
    for (const v of layer) {
      const n = nodes[v];
      if (n.kind === 'border-left' || n.kind === 'border-right') continue;
      const list = byCluster.get(n.cluster) ?? [];
      list.push(v);
      byCluster.set(n.cluster, list);
    }
    const posOf = new Map(layer.map((v, i) => [v, i]));
    const build = (cluster: string | undefined): { items: number[]; bary: number; pos: number } => {
      type Item = { items: number[]; bary?: number; pos: number };
      const entries: Item[] = [];
      for (const v of byCluster.get(cluster) ?? []) entries.push({ items: [v], bary: bary.get(v), pos: posOf.get(v)! });
      for (const c of childClusters.get(cluster) ?? []) {
        const b = borders.get(c);
        const range = clusterRanks.get(c);
        if (!b || !range || rank < range[0] || rank > range[1]) continue;
        const sub = build(c);
        const l = b.left[rank - range[0]], r = b.right[rank - range[0]];
        entries.push({ items: [l, ...sub.items, r], bary: Number.isNaN(sub.bary) ? undefined : sub.bary, pos: sub.pos });
      }
      // Those with a barycenter sorted by it; the others stay where they
      // were among them
      const fixed = entries.filter(e => e.bary === undefined).sort((a, b) => a.pos - b.pos);
      const sortable = entries.filter(e => e.bary !== undefined).sort((a, b) => a.bary! - b.bary! || a.pos - b.pos);
      const result: Item[] = [];
      const all = [...entries].sort((a, b) => a.pos - b.pos);
      let si = 0, fi = 0;
      for (const e of all) {
        if (e.bary === undefined) result.push(fixed[fi++]);
        else result.push(sortable[si++]);
      }
      const items = result.flatMap(e => e.items);
      const withBary = entries.filter(e => e.bary !== undefined);
      const meanBary = withBary.length ? withBary.reduce((s, e) => s + e.bary!, 0) / withBary.length : NaN;
      const meanPos = entries.length ? entries.reduce((s, e) => s + e.pos, 0) / entries.length : 0;
      return { items, bary: meanBary, pos: meanPos };
    };
    return build(undefined).items;
  };
  const setOrders = () => layers.forEach(l => l.forEach((v, i) => { nodes[v].order = i; }));
  // Keep clusters whole in the first order too
  layers.forEach((l, r) => { layers[r] = arrange(r, l, new Map()); });
  setOrders();

  const crossings = (): number => {
    let total = 0;
    for (let r = 0; r < maxRank; r++) {
      const segs: Array<[number, number, number]> = [];
      for (const u of layers[r]) for (const v of succs[u]) segs.push([nodes[u].order, nodes[v].order, segWeight.get(u + ',' + v) ?? 1]);
      segs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
        if (segs[j][0] > segs[i][0] && segs[j][1] < segs[i][1]) total += segs[i][2] * segs[j][2];
      }
    }
    return total;
  };
  let best = layers.map(l => [...l]);
  let bestCross = crossings();
  for (let sweep = 0; sweep < SWEEPS && bestCross > 0; sweep++) {
    const down = sweep % 2 === 0;
    const ranks = down ? [...Array(maxRank + 1).keys()].slice(1) : [...Array(maxRank).keys()].reverse();
    for (const r of ranks) {
      const bary = new Map<number, number>();
      for (const v of layers[r]) {
        const ns = down ? preds[v] : succs[v];
        if (!ns.length) continue;
        let sum = 0, wsum = 0;
        for (const u of ns) {
          const w = down ? segWeight.get(u + ',' + v) ?? 1 : segWeight.get(v + ',' + u) ?? 1;
          sum += nodes[u].order * w; wsum += w;
        }
        bary.set(v, sum / wsum);
      }
      layers[r] = arrange(r, layers[r], bary);
      layers[r].forEach((v, i) => { nodes[v].order = i; });
    }
    const c = crossings();
    if (c < bestCross) { bestCross = c; best = layers.map(l => [...l]); }
  }
  best.forEach((l, r) => { layers[r] = l; });
  setOrders();

  // --- 6. Coordinates ---
  const titleExtra = (n: N, side: 'left' | 'right'): number =>
    opt.titleSide === 'order-start' && side === 'left' && n.kind === 'border-left' ? clusters.get(n.cluster!)!.titleHeight : 0;
  /** The space `u`, left of `v` in a layer, must keep from it, center to center */
  const sep = (u: N, v: N): number => {
    const right = (n: N) => n.kind === 'border-left' ? opt.clusterPad + titleExtra(n, 'left') : n.kind === 'border-right' ? opt.nodeSep / 2 + (clusters.get(n.cluster!)!.after ?? 0) : n.kind === 'dummy' ? opt.edgeSep / 2 : opt.nodeSep / 2;
    const left = (n: N) => n.kind === 'border-right' ? opt.clusterPad : n.kind === 'border-left' ? opt.nodeSep / 2 + (clusters.get(n.cluster!)!.before ?? 0) : n.kind === 'dummy' ? opt.edgeSep / 2 : opt.nodeSep / 2;
    return u.width / 2 + right(u) + left(v) + v.width / 2;
  };
  const isInner = (n: N) => n.kind !== 'node';
  const allPreds = (v: number) => [...preds[v], ...bPreds[v]];
  const allSuccs = (v: number) => [...succs[v], ...bSuccs[v]];

  // Type 1 conflicts: a segment that isn't between two dummies crossing
  // one that is; alignment leaves it out so the long edge stays straight
  const conflicts = new Set<string>();
  const conflictKey = (a: number, b: number) => a < b ? a + ',' + b : b + ',' + a;
  for (let r = 1; r <= maxRank; r++) {
    const prev = layers[r - 1], layer = layers[r];
    let k0 = 0, scan = 0;
    layer.forEach((v, i) => {
      const inner = isInner(nodes[v]) ? allPreds(v).find(u => isInner(nodes[u])) : undefined;
      const k1 = inner !== undefined ? nodes[inner].order : prev.length;
      if (inner !== undefined || i === layer.length - 1) {
        for (const s of layer.slice(scan, i + 1)) {
          for (const u of allPreds(s)) {
            const p = nodes[u].order;
            if ((p < k0 || k1 < p) && !(isInner(nodes[u]) && isInner(nodes[s]))) conflicts.add(conflictKey(u, s));
          }
        }
        scan = i + 1;
        k0 = k1;
      }
    });
  }

  const runs: Array<Map<number, number>> = [];
  for (const vert of ['up', 'down'] as const) {
    for (const horiz of ['left', 'right'] as const) {
      let lyr = vert === 'up' ? layers.map(l => [...l]) : [...layers].reverse().map(l => [...l]);
      if (horiz === 'right') lyr = lyr.map(l => [...l].reverse());
      const pos = new Map<number, number>();
      lyr.forEach(l => l.forEach((v, i) => pos.set(v, i)));
      const neighbors = vert === 'up' ? allPreds : allSuccs;
      const root = new Map<number, number>(), align = new Map<number, number>();
      for (const l of lyr) for (const v of l) { root.set(v, v); align.set(v, v); }
      for (const l of lyr) {
        let prevIdx = -1;
        for (const v of l) {
          const ws = neighbors(v).sort((a, b) => pos.get(a)! - pos.get(b)!);
          if (!ws.length) continue;
          const mp = (ws.length - 1) / 2;
          for (let i = Math.floor(mp); i <= Math.ceil(mp); i++) {
            const w = ws[i];
            if (align.get(v) === v && prevIdx < pos.get(w)! && !conflicts.has(conflictKey(v, w))) {
              align.set(w, v);
              root.set(v, root.get(w)!);
              align.set(v, root.get(v)!);
              prevIdx = pos.get(w)!;
            }
          }
        }
      }
      // Compaction: blocks as nodes, each placed as far left as the blocks
      // left of it in any layer allow (no pass pulling blocks back right,
      // as dagre's, which drags a dummy aligned with nothing across to the
      // far side)
      const blockPreds = new Map<number, Array<[number, number]>>(), blockSuccs = new Map<number, Array<[number, number]>>();
      for (const l of lyr) {
        for (let i = 1; i < l.length; i++) {
          const u = l[i - 1], v = l[i];
          const ru = root.get(u)!, rv = root.get(v)!;
          const s = horiz === 'right' ? sep(nodes[v], nodes[u]) : sep(nodes[u], nodes[v]);
          const bp = blockPreds.get(rv) ?? []; bp.push([ru, s]); blockPreds.set(rv, bp);
          const bs = blockSuccs.get(ru) ?? []; bs.push([rv, s]); blockSuccs.set(ru, bs);
        }
      }
      const roots = [...new Set(root.values())];
      const xs = new Map<number, number>();
      // Topological order of the block graph (acyclic, as layers' orders agree)
      const indeg = new Map(roots.map(r => [r, (blockPreds.get(r) ?? []).length]));
      const queue = roots.filter(r => indeg.get(r) === 0);
      const topo: number[] = [];
      while (queue.length) {
        const b = queue.shift()!;
        topo.push(b);
        for (const [s] of blockSuccs.get(b) ?? []) { indeg.set(s, indeg.get(s)! - 1); if (indeg.get(s) === 0) queue.push(s); }
      }
      for (const b of topo) xs.set(b, maxOf((blockPreds.get(b) ?? []).map(([p, s]) => xs.get(p)! + s), 0));
      const result = new Map<number, number>();
      for (const l of lyr) for (const v of l) result.set(v, (horiz === 'right' ? -1 : 1) * xs.get(root.get(v)!)!);
      runs.push(result);
    }
  }
  // Align the four to the narrowest, then take each node's median
  const extent = (m: Map<number, number>) => {
    let lo = Infinity, hi = -Infinity;
    for (const [v, x] of m) { lo = Math.min(lo, x - nodes[v].width / 2); hi = Math.max(hi, x + nodes[v].width / 2); }
    return [lo, hi] as const;
  };
  const widths = runs.map(extent);
  let narrow = 0;
  widths.forEach((w, i) => { if (w[1] - w[0] < widths[narrow][1] - widths[narrow][0]) narrow = i; });
  runs.forEach((m, i) => {
    const delta = i % 2 === 0 ? widths[narrow][0] - widths[i][0] : widths[narrow][1] - widths[i][1];
    for (const [v, x] of m) m.set(v, x + delta);
  });
  for (const n of nodes) {
    const xs = runs.map(m => m.get(n.id)!).sort((a, b) => a - b);
    n.x = (xs[1] + xs[2]) / 2;
  }

  // A cluster as wide as its title, where the title runs across it: one
  // narrower is widened, those inside it first, and what is beside it
  // moved apart to make room
  if (opt.titleSide !== 'order-start') {
    const byDepth = [...clustersIn].sort((a, b) => ancestors(b.id).length - ancestors(a.id).length);
    for (const c of byDepth) {
      const b = borders.get(c.id);
      if (!b) continue;
      const left = -maxOf(b.left.map(v => -nodes[v].x)), right = maxOf(b.right.map(v => nodes[v].x));
      const short = c.titleWidth + 2 * opt.clusterPad - (right - left);
      if (short <= 0) continue;
      for (const n of nodes) {
        if (n.x >= right - 1e-6) n.x += short / 2;
        else if (n.x <= left + 1e-6) n.x -= short / 2;
      }
    }
  }

  // y: ranks' heights, and the room clusters need where they start and end
  const rankHeight = layers.map(l => maxOf(l.map(v => nodes[v].height), 0));
  // Where the title runs along the ranks (a left-to-right drawing's), a
  // cluster deep enough for it: its first and last ranks deepened to make
  // room, those inside it first
  if (opt.titleSide === 'order-start') {
    const byDepth = [...clustersIn].sort((a, b) => ancestors(b.id).length - ancestors(a.id).length);
    for (const c of byDepth) {
      const range = clusterRanks.get(c.id);
      if (!range) continue;
      let depth = 0;
      for (let r = range[0]; r <= range[1]; r++) depth += rankHeight[r] + (r > range[0] ? opt.rankSep / scale : 0);
      // The box pads both ends of its ranks, so its ranks need only the title's width
      const short = c.titleWidth - depth;
      if (short <= 0) continue;
      if (range[0] === range[1]) rankHeight[range[0]] += short;
      else { rankHeight[range[0]] += short / 2; rankHeight[range[1]] += short / 2; }
    }
  }
  const startExtra = new Array(maxRank + 2).fill(0), endExtra = new Array(maxRank + 2).fill(0);
  const titleRoom = (c: LayoutClusterInput) => opt.clusterPad + (opt.titleSide === 'order-start' ? 0 : c.titleHeight);
  for (const c of clustersIn) {
    const range = clusterRanks.get(c.id);
    if (!range) continue;
    // Room for it and each ancestor that starts (ends) on the same rank
    let start = 0, end = 0;
    for (const a of ancestors(c.id)) {
      const ar = clusterRanks.get(a)!;
      const ac = clusters.get(a)!;
      if (ar[0] === range[0]) start += opt.titleSide === 'rank-start' ? titleRoom(ac) : opt.clusterPad;
      if (ar[1] === range[1]) end += opt.titleSide === 'rank-end' ? titleRoom(ac) : opt.clusterPad;
    }
    startExtra[range[0]] = Math.max(startExtra[range[0]], start);
    endExtra[range[1]] = Math.max(endExtra[range[1]], end);
  }
  const rankY: number[] = [];
  let y = startExtra[0] + rankHeight[0] / 2;
  for (let r = 0; r <= maxRank; r++) {
    if (r > 0) y += rankHeight[r - 1] / 2 + Math.max(opt.rankSep / scale, endExtra[r - 1] + startExtra[r] + opt.rankSep / scale / 2) + rankHeight[r] / 2;
    rankY.push(y);
  }
  for (const n of nodes) n.y = rankY[n.rank];

  // Clusters' boxes
  const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
  const nest = (c: string): number => ancestors(c).length;
  for (const c of clustersIn) {
    const b = borders.get(c.id), range = clusterRanks.get(c.id);
    if (!b || !range) continue;
    const left = -maxOf(b.left.map(v => -nodes[v].x)), right = maxOf(b.right.map(v => nodes[v].x));
    // Its top: above its first rank by its padding and title, and those of
    // the clusters inside it starting on that rank
    let top = rankY[range[0]] - rankHeight[range[0]] / 2, bottom = rankY[range[1]] + rankHeight[range[1]] / 2;
    let innerStart = 0, innerEnd = 0;
    for (const d of clustersIn) {
      const dr = clusterRanks.get(d.id);
      if (!dr || d.id === c.id || !ancestors(d.id).includes(c.id)) continue;
      const depth = nest(d.id) - nest(c.id);
      if (dr[0] === range[0]) innerStart = Math.max(innerStart, depth);
      if (dr[1] === range[1]) innerEnd = Math.max(innerEnd, depth);
    }
    const startRoom = (d: number) => {
      // The room the clusters inside take, nested d deep, and this one's own
      let s = 0;
      for (let k = 0; k <= d; k++) s += opt.titleSide === 'rank-start' ? opt.clusterPad + c.titleHeight : opt.clusterPad;
      return s;
    };
    const endRoom = (d: number) => {
      let s = 0;
      for (let k = 0; k <= d; k++) s += opt.titleSide === 'rank-end' ? opt.clusterPad + c.titleHeight : opt.clusterPad;
      return s;
    };
    top -= startRoom(innerStart);
    bottom += endRoom(innerEnd);
    boxes.set(c.id, { x: left, y: top, width: right - left, height: bottom - top });
  }

  // Shift everything to start at 0, 0
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    if (n.kind === 'border-left' || n.kind === 'border-right') continue;
    minX = Math.min(minX, n.x - n.width / 2); maxX = Math.max(maxX, n.x + n.width / 2);
    minY = Math.min(minY, n.y - n.height / 2); maxY = Math.max(maxY, n.y + n.height / 2);
  }
  for (const b of boxes.values()) {
    minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x + b.width);
    minY = Math.min(minY, b.y); maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX)) { minX = minY = 0; maxX = maxY = 0; }
  for (const n of nodes) { n.x -= minX; n.y -= minY; }
  for (const b of boxes.values()) { b.x -= minX; b.y -= minY; }

  const result: LayoutResult = { nodes: new Map(), edges: [], clusters: boxes, width: maxX - minX, height: maxY - minY };
  for (const n of nodesIn) { const v = nodes[index.get(n.id)!]; result.nodes.set(n.id, { x: v.x, y: v.y }); }
  chains.forEach((chain, i) => {
    let points = chain.map(v => ({ x: nodes[v].x, y: nodes[v].y }));
    if (reversed[i]) points = points.reverse();
    const l = labelOf.get(i);
    result.edges.push({ points, label: l !== undefined ? { x: nodes[l].x, y: nodes[l].y } : undefined });
  });
  return result;
}
