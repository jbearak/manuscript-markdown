// A Git graph laid out as Mermaid lays one out. Left to right (LR, the
// default): each branch a dashed line across, top down in the branches'
// order, its name in a box of its color at the left; commits along them a
// step apart in the order written, or, with parallelCommits, each a step
// after the furthest of its parents. Top down (TB) and bottom up (BT):
// branches side by side left to right, their names at the top (TB) or the
// bottom (BT), commits down or up.
//
// A commit is a circle in its branch's color: a merge with a white circle
// inside, a reverse commit with a white cross, a highlight a square with a
// white square inside, a cherry-pick a dark circle with white cherries.
// A thick line in a branch's color joins each commit to its parents: one
// that starts a branch leaves its parent across to the new branch's line
// and curves along it; a merge's line from the merged branch runs along
// that branch and curves across into the merge. Where a commit of the
// branch it would curve along lies between its ends, the line goes round
// on a lane of its own between the branches, clear of their lines, as
// Mermaid's does. A commit's id is under it (turned 45 degrees, reading up
// to the right, unless rotateCommitLabel is false), or left of it top down
// or bottom up; its tags are above it, the last written nearest, or turned
// below right of it top down or bottom up. Branch colors are the shared
// categorical palette's, in the branches' order; a branch's name is in
// white or near-black, whichever reads on it.
//
// Mermaid's fixed steps are kept, but a commit goes further along where
// its id's or tags' outlines would cross those of an earlier commit, on any
// branch, every way; and branches are spaced further left to right where
// flat labels below one would meet tags above the next, and top down so
// their names and flat labels keep apart. Turned labels otherwise run as
// long as they are, as Mermaid's do.

import { maxOf, pushAll } from '../arrays';
import { legibleText } from './common';
import type { GitCommit, GitGraph } from './gitgraph-parse';
import { num, type Scene, type Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const G = THEME.git;
const K = 0.5523;
const SQRT1_2 = Math.SQRT1_2;

interface Point { x: number; y: number }

interface Layout {
  vertical: boolean;
  /** Each branch's line: its y left to right, its x top down */
  lane: Map<string, number>;
  /** Each branch's index in the palette */
  index: Map<string, number>;
  /** Each commit's center */
  at: Point[];
  /** Where branches' lines start and end along the way commits run */
  lineStart: number;
  lineEnd: number;
}

const colorOf = (L: Layout, branch: string) => THEME.categorical[(L.index.get(branch) ?? 0) % THEME.categorical.length];
const tagHeight = G.tagLineHeight + 4;
const btParallel = (graph: GitGraph) => graph.direction === 'BT' && graph.parallelCommits;
/** A branch's name in lines, broken where Mermaid breaks it: at a line
 *  break, a written \n or <br> */
const nameLines = (name: string) => name.split(/\\n|\n|<br\s*\/?>/i).map(l => l.trim());
/** The size of a branch's name box */
const nameBox = (name: string) => {
  const lines = nameLines(name);
  return { w: maxOf(lines.map(l => textWidth(l, G.branchFontSize)), 0) + 2 * G.branchPadX, h: lines.length * G.branchLineHeight + 2 * G.branchPadY };
};
const labelHeight = G.labelLineHeight + 2 * G.labelPad;

function layout(graph: GitGraph): Layout {
  const vertical = graph.direction !== 'LR';
  const rotate = graph.rotateCommitLabel;
  const labelled = (c: GitCommit) => graph.showCommitLabel && c.showLabel;
  const labelW = (c: GitCommit) => textWidth(c.id, G.labelFontSize);
  const index = new Map(graph.branches.map((b, i) => [b.name, i]));
  const onLane = graph.branches.map(b => graph.commits.filter(c => c.branch === b.name));

  // Branches' lanes
  const lane = new Map<string, number>();
  let pos = 0;
  graph.branches.forEach((b, i) => {
    lane.set(b.name, pos);
    const next = graph.branches[i + 1];
    if (!next) return;
    let step = G.laneStep + (rotate ? G.turnedLabelRoom : 0);
    if (vertical) {
      const boxW = (name: string) => nameBox(name).w;
      step += (boxW(b.name) - 2 * G.branchPadX) / 2;
      if (graph.showBranches) step = Math.max(step, (boxW(b.name) + boxW(next.name)) / 2 + G.gap);
      const flat = onLane[i + 1].filter(labelled);
      if (!rotate && flat.length) step = Math.max(step, maxOf(flat.map(labelW), 0) + 16 + G.labelPad + G.commitRadius + G.gap);
    } else {
      const below = !rotate && onLane[i].some(labelled) ? 13.5 + labelHeight : G.commitRadius;
      const tags = maxOf(onLane[i + 1].map(c => c.tags.length), 0);
      const above = tags ? 19.2 + (tags - 1) * G.tagStep + tagHeight / 2 : G.commitRadius;
      step = Math.max(step, below + above + G.gap);
    }
    pos += step;
  });

  // Commits' places along the way they run: in order, or a step after
  // their furthest parent
  const rank: number[] = [];
  for (let i = 0; i < graph.commits.length; i++) {
    const c = graph.commits[i];
    rank.push(graph.parallelCommits ? 1 + maxOf(c.parents.map(p => rank[p]), -1) : i);
  }
  const ranks = maxOf(rank, -1) + 1;
  // Each commit is a step along from the one before, or further where the
  // outlines of its marker, id or tags would cross those of a commit placed
  // before it, on any branch. Outlines are taken with the way commits run as x (bottom
  // up, flipped) and branches across as y.
  const turn = ([x, y]: readonly [number, number]): readonly [number, number] =>
    graph.direction === 'LR' ? [x, y] : graph.direction === 'TB' ? [y, x] : [-y, x];
  const outlines = graph.commits.map(c => {
    const b = lane.get(c.branch)!, x = vertical ? b : 0, y = vertical ? 0 : b;
    // Its marker too: a highlight's square, or an octagon round its circle
    const sides = c.shape === 'HIGHLIGHT' ? 4 : 8;
    const r = (c.shape === 'HIGHLIGHT' ? G.highlightOuter / 2 : G.commitRadius) / Math.cos(Math.PI / sides);
    const marker: Outline = Array.from({ length: sides }, (_, k) => {
      const a = (k + 0.5) * 2 * Math.PI / sides;
      return [x + r * Math.cos(a), y + r * Math.sin(a)] as const;
    });
    return [marker, ...marks(graph, c, x, y).outlines].map(o => {
      const pts = o.map(turn), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { pts, x0: -maxOf(xs.map(v => -v)), x1: maxOf(xs), y0: -maxOf(ys.map(v => -v)), y1: maxOf(ys) };
    });
  });
  const byRank: number[][] = Array.from({ length: ranks }, () => []);
  rank.forEach((r, i) => byRank[r].push(i));
  // Each commit's place along. A step's commits share one, clear of the
  // commits before them; one whose outlines would still cross those of a
  // commit of its own step before it (as parallel commits' ids and tags
  // can, or two at one step on one branch) moves on alone
  const placeOf: number[] = new Array(graph.commits.length);
  const placed: number[] = [];
  /** `at`, moved on past where outlines of commit `i`'s would cross those
   *  of `others`' */
  const clear = (i: number, at: number, others: readonly number[]): number => {
    for (let moved = true, passes = 0; moved && passes < 100; passes++) {
      moved = false;
      for (const a of outlines[i]) for (const j of others) for (const b of outlines[j]) {
        const from = placeOf[j];
        // Apart across, or already clear past it
        if (a.y0 >= b.y1 || b.y0 >= a.y1 || at + a.x0 >= from + b.x1 + G.gap) continue;
        const hit = crossing(b.pts, a.pts);
        // Moved past it, by more than rounding, or a pass would repeat
        // with nothing moving
        const past = from + (hit ? hit[1] : 0) + G.gap;
        if (hit && at - from > hit[0] - G.gap && past > at + 1e-6) {
          at = past;
          moved = true;
        }
      }
    }
    return at;
  };
  let next = vertical ? 40 : 10;
  for (let r = 0; r < ranks; r++) {
    let shared = next;
    for (const i of byRank[r]) shared = clear(i, shared, placed);
    for (const i of byRank[r]) {
      // Alone at its step, it's already clear
      placeOf[i] = byRank[r].length === 1 ? shared : clear(i, shared, placed);
      placed.push(i);
    }
    next = maxOf(byRank[r].map(i => placeOf[i])) + G.commitStep;
  }
  const first = vertical ? 40 : 10, last = next - G.commitStep;
  // Mermaid places commits bottom up with parallelCommits 20 px higher, the
  // newest above where the branches' lines start
  const lift = btParallel(graph) ? 20 : 0;
  const at = graph.commits.map((c, i) => {
    const a = graph.direction === 'BT' ? first + last - placeOf[i] - lift : placeOf[i], b = lane.get(c.branch)!;
    return vertical ? { x: b, y: a } : { x: a, y: b };
  });
  return { vertical, lane, index, at, lineStart: vertical ? 30 : 0, lineEnd: last + 40 - lift };
}

/** A path through `pts`, each turn between them rounded to radius `r` */
function rounded(pts: Point[], r: number): string {
  let d = 'M' + num(pts[0].x) + ' ' + num(pts[0].y);
  for (let k = 1; k < pts.length - 1; k++) {
    const p = pts[k - 1], c = pts[k], n = pts[k + 1];
    const lin = Math.hypot(c.x - p.x, c.y - p.y), lout = Math.hypot(n.x - c.x, n.y - c.y);
    if (lin < 1e-9 || lout < 1e-9) continue;
    const ix = (c.x - p.x) / lin, iy = (c.y - p.y) / lin, ox = (n.x - c.x) / lout, oy = (n.y - c.y) / lout;
    if (Math.abs(ix * oy - iy * ox) < 1e-9) continue;
    const rr = Math.min(r, lin * (k === 1 ? 1 : 0.5), lout * (k === pts.length - 2 ? 1 : 0.5));
    const a = { x: c.x - ix * rr, y: c.y - iy * rr }, b = { x: c.x + ox * rr, y: c.y + oy * rr };
    d += ' L' + num(a.x) + ' ' + num(a.y) + ' C' + num(a.x + ix * rr * K) + ' ' + num(a.y + iy * rr * K)
      + ' ' + num(b.x - ox * rr * K) + ' ' + num(b.y - oy * rr * K) + ' ' + num(b.x) + ' ' + num(b.y);
  }
  const e = pts[pts.length - 1];
  return d + ' L' + num(e.x) + ' ' + num(e.y);
}

/** The shapes of `graph`, moved by (ox, oy) */
function drawGraph(graph: GitGraph, L: Layout, ox: number, oy: number): Shape[] {
  const out: Shape[] = [];
  const P = (p: Point): Point => ({ x: p.x + ox, y: p.y + oy });
  const { vertical } = L;
  const rotate = graph.rotateCommitLabel;
  // Along: the way commits run; across: from branch to branch
  const alongOf = (p: Point) => vertical ? p.y : p.x;
  const acrossOf = (p: Point) => vertical ? p.x : p.y;
  const point = (along: number, across: number): Point => vertical ? { x: across, y: along } : { x: along, y: across };

  // Branches: their lines, then their names
  if (graph.showBranches) {
    for (const b of graph.branches) {
      const lane = L.lane.get(b.name)!;
      const s = P(point(L.lineStart, lane)), e = P(point(L.lineEnd, lane));
      out.push({ kind: 'line', x1: s.x, y1: s.y, x2: e.x, y2: e.y, paint: { stroke: G.branchLineColor, strokeWidth: G.branchLineWidth, dash: G.branchLineDash } });
    }
    for (const b of graph.branches) {
      const lane = L.lane.get(b.name)!, fill = colorOf(L, b.name);
      const { w, h } = nameBox(b.name);
      // Top down, a name over lines rises from where one line's box ends
      const box = graph.direction === 'LR' ? { x: -5 - (rotate ? 30 : 0) - w, y: lane - h / 2 }
        : { x: lane - w / 2, y: graph.direction === 'TB' ? G.branchLineHeight + 2 * G.branchPadY - h : L.lineEnd };
      const at = P(box);
      out.push({ kind: 'rect', x: at.x, y: at.y, w, h, r: G.branchRadius, paint: { fill } });
      out.push({
        kind: 'text', x: at.x + w / 2, y: at.y + h / 2, lines: nameLines(b.name), size: G.branchFontSize, lineHeight: G.branchLineHeight,
        anchor: 'middle', color: legibleText(fill, G.textColor, G.lightText),
      });
    }
  }

  // Edges from each commit's parents
  const lanes = graph.showBranches ? graph.branches.map(b => L.lane.get(b.name)!) : [];
  const findLane = (a: number, b: number, depth = 0): number => {
    const candidate = a + Math.abs(a - b) / 2;
    if (depth > 5) return candidate;
    if (lanes.every(l => Math.abs(l - candidate) >= G.laneClearance)) {
      lanes.push(candidate);
      return candidate;
    }
    return findLane(a, b - Math.abs(a - b) / 5, depth + 1);
  };
  const byBranch = new Map<string, number[]>();
  graph.commits.forEach((c, i) => { if (!byBranch.has(c.branch)) byBranch.set(c.branch, []); byBranch.get(c.branch)!.push(i); });
  graph.commits.forEach((child, ci) => {
    for (const pi of child.parents) {
      const parent = graph.commits[pi];
      const p1 = L.at[pi], p2 = L.at[ci];
      const mergeSide = child.kind === 'MERGE' && pi !== child.parents[0];
      let color = colorOf(L, mergeSide ? parent.branch : child.branch);
      // Round a commit of the branch it would curve along
      const curveOn = acrossOf(p1) < acrossOf(p2) ? child.branch : parent.branch;
      const reroute = (byBranch.get(curveOn) ?? []).some(k => k > pi && k < ci);
      let pts: Point[], r: number;
      if (reroute) {
        // Mermaid finds a lane both ways, each time
        const lineY = p1.y < p2.y ? findLane(p1.y, p2.y) : findLane(p2.y, p1.y);
        const lineX = p1.x < p2.x ? findLane(p1.x, p2.x) : findLane(p2.x, p1.x);
        const line = vertical ? lineX : lineY;
        if (acrossOf(p1) >= acrossOf(p2)) color = colorOf(L, parent.branch);
        pts = [p1, point(alongOf(p1), line), point(alongOf(p2), line), p2];
        r = G.reroutedRadius;
      } else {
        pts = acrossOf(p1) === acrossOf(p2) ? [p1, p2]
          : mergeSide ? [p1, point(alongOf(p2), acrossOf(p1)), p2]
            : [p1, point(alongOf(p1), acrossOf(p2)), p2];
        r = G.curveRadius;
      }
      out.push({ kind: 'path', d: rounded(pts.map(P), r), paint: { fill: 'none', stroke: color, strokeWidth: G.arrowWidth } });
    }
  });

  // Commits
  graph.commits.forEach((c, i) => {
    const { x, y } = P(L.at[i]);
    const fill = colorOf(L, c.branch);
    const circle = (rad: number, f: string): Shape => ({ kind: 'ellipse', cx: x, cy: y, rx: rad, ry: rad, paint: { fill: f } });
    switch (c.shape) {
      case 'HIGHLIGHT': {
        const o = G.highlightOuter, n = G.highlightInner;
        out.push({ kind: 'rect', x: x - o / 2, y: y - o / 2, w: o, h: o, paint: { fill } });
        out.push({ kind: 'rect', x: x - n / 2, y: y - n / 2, w: n, h: n, paint: { fill: G.innerFill } });
        break;
      }
      case 'CHERRY_PICK': {
        out.push(circle(G.commitRadius, G.cherryPickFill));
        for (const dx of [-3, 3]) {
          out.push({ kind: 'ellipse', cx: x + dx, cy: y + 2, rx: G.cherryRadius, ry: G.cherryRadius, paint: { fill: G.innerFill } });
          out.push({ kind: 'line', x1: x + dx, y1: y + 1, x2: x, y2: y - 5, paint: { stroke: G.innerFill, strokeWidth: 1 } });
        }
        break;
      }
      default: {
        out.push(circle(G.commitRadius, fill));
        if (c.shape === 'MERGE') out.push(circle(G.mergeInnerRadius, G.innerFill));
        if (c.shape === 'REVERSE') {
          const h = G.crossHalf;
          out.push({
            kind: 'path', d: 'M' + num(x - h) + ' ' + num(y - h) + ' L' + num(x + h) + ' ' + num(y + h) + ' M' + num(x - h) + ' ' + num(y + h) + ' L' + num(x + h) + ' ' + num(y - h),
            paint: { fill: 'none', stroke: G.innerFill, strokeWidth: G.crossWidth },
          });
        }
      }
    }
  });

  // Their ids and tags
  graph.commits.forEach((c, i) => {
    const { x, y } = P(L.at[i]);
    pushAll(out, marks(graph, c, x, y).shapes);
  });
  return out;
}

type Outline = ReadonlyArray<readonly [number, number]>;

/** The shifts s along x for which convex outline `a` moved by s meets `b`:
 *  where the line y = 0 crosses their difference b - a, or undefined */
function crossing(b: Outline, a: Outline): readonly [number, number] | undefined {
  const d = b.flatMap(([px, py]) => a.map(([qx, qy]) => [px - qx, py - qy] as const));
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < d.length; i++) for (let k = i; k < d.length; k++) {
    const [x1, y1] = d[i], [x2, y2] = d[k];
    if ((y1 > 0 && y2 > 0) || (y1 < 0 && y2 < 0)) continue;
    const xs = y1 === y2 ? [x1, x2] : [x1 + (x2 - x1) * (0 - y1) / (y2 - y1)];
    for (const x of xs) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  }
  return lo <= hi ? [lo, hi] : undefined;
}
const rectOutline = (x: number, y: number, w: number, h: number): Outline => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

/** Commit `c`'s id and tags, its center at (x, y), and the outline of each */
function marks(graph: GitGraph, c: GitCommit, x: number, y: number): { shapes: Shape[]; outlines: Outline[] } {
  const out: Shape[] = [], outlines: Outline[] = [];
  const vertical = graph.direction !== 'LR', rotate = graph.rotateCommitLabel;
  if (graph.showCommitLabel && c.showLabel) {
    const w = textWidth(c.id, G.labelFontSize), pad = G.labelPad, lh = G.labelLineHeight;
    const text = { kind: 'text' as const, lines: [c.id], size: G.labelFontSize, lineHeight: lh, color: G.textColor };
    if (rotate) {
      // Its upper end just below the commit, reading up to the right
      const e = vertical ? { x: x - 14, y: y + 10 } : { x: x - 1, y: y + 17 };
      const u = { x: SQRT1_2, y: -SQRT1_2 }, n = { x: SQRT1_2, y: SQRT1_2 };
      const corner = (s: number, t: number): readonly [number, number] => [e.x + u.x * s + n.x * t, e.y + u.y * s + n.y * t];
      const hh = lh / 2 + pad;
      out.push({ kind: 'polygon', points: [corner(pad, -hh), corner(pad, hh), corner(-w - pad, hh), corner(-w - pad, -hh)], paint: { fill: G.labelFill } });
      outlines.push((out[out.length - 1] as Extract<Shape, { kind: 'polygon' }>).points);
      out.push({ ...text, x: e.x, y: e.y, anchor: 'end', rotate: -45 });
    } else if (vertical) {
      const right = x - 16;
      out.push({ kind: 'rect', x: right - w - pad, y: y - labelHeight / 2, w: w + 2 * pad, h: labelHeight, paint: { fill: G.labelFill } });
      outlines.push(rectOutline(right - w - pad, y - labelHeight / 2, w + 2 * pad, labelHeight));
      out.push({ ...text, x: right, y, anchor: 'end' });
    } else {
      const top = y + 13.5;
      out.push({ kind: 'rect', x: x - w / 2 - pad, y: top, w: w + 2 * pad, h: labelHeight, paint: { fill: G.labelFill } });
      outlines.push(rectOutline(x - w / 2 - pad, top, w + 2 * pad, labelHeight));
      out.push({ ...text, x, y: top + labelHeight / 2, anchor: 'middle' });
    }
  }
  if (c.tags.length) {
    const w = maxOf(c.tags.map(t => textWidth(t, G.tagFontSize)), 0);
    const body = w + 2 * G.tagPad, half = tagHeight / 2;
    // Each tag in a frame where it points left from (0, 0) along x: above
    // the commit left to right, turned below right of it otherwise
    // Turned about a point 10 px above the commit, or, bottom up with
    // parallelCommits, the commit itself, as Mermaid turns them
    const tagLift = btParallel(graph) ? 0 : 10;
    const place = (k: number): ((u: number, v: number) => readonly [number, number]) => {
      if (!vertical) {
        const tipX = x - body / 2 - G.tagPoint, ly = y - 19.2 - k * G.tagStep;
        return (u, v) => [tipX + u, ly + v];
      }
      return (u, v) => {
        const lv = v + k * G.tagStep;
        return [x + (u - lv) * SQRT1_2 + 12, y - tagLift + (u + lv) * SQRT1_2 + 12];
      };
    };
    [...c.tags].reverse().forEach((tag, k) => {
      const f = place(k), p = G.tagPoint;
      const points = [f(0, 2), f(0, -2), f(p, -half), f(p + body, -half), f(p + body, half), f(p, half)];
      out.push({ kind: 'polygon', points, paint: { fill: G.tagFill, stroke: G.tagStroke, strokeWidth: 1 } });
      outlines.push(points);
      const [hx, hy] = f(4, 0);
      out.push({ kind: 'ellipse', cx: hx, cy: hy, rx: 1.5, ry: 1.5, paint: { fill: G.tagHole } });
      const [tx, ty] = f(p + body / 2, 0);
      out.push({
        kind: 'text', x: tx, y: ty, lines: [tag], size: G.tagFontSize, lineHeight: G.tagLineHeight, anchor: 'middle', color: G.textColor,
        ...(vertical ? { rotate: 45 } : {}),
      });
    });
  }
  return { shapes: out, outlines };
}

/** The box `shapes` cover, turned text too */
function extent(shapes: Shape[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const s of shapes) {
    switch (s.kind) {
      case 'rect': add(s.x, s.y); add(s.x + s.w, s.y + s.h); break;
      case 'ellipse': add(s.cx - s.rx, s.cy - s.ry); add(s.cx + s.rx, s.cy + s.ry); break;
      case 'line': add(s.x1, s.y1); add(s.x2, s.y2); break;
      case 'polygon': for (const [x, y] of s.points) add(x, y); break;
      case 'path': {
        // Thick lines reach half their width past their points
        const n = s.d.match(/-?[\d.]+/g)!.map(Number), h = (s.paint.strokeWidth ?? 1) / 2;
        for (let i = 0; i + 1 < n.length; i += 2) { add(n[i] - h, n[i + 1] - h); add(n[i] + h, n[i + 1] + h); }
        break;
      }
      case 'text': {
        const w = maxOf(s.lines.map(l => textWidth(l, s.size, s.bold)), 0), hh = s.lines.length * s.lineHeight / 2;
        const left = s.anchor === 'start' ? 0 : s.anchor === 'middle' ? -w / 2 : -w;
        const a = (s.rotate ?? 0) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
        for (const [u, v] of [[left, -hh], [left + w, -hh], [left + w, hh], [left, hh]]) add(s.x + u * c - v * sn, s.y + u * sn + v * c);
        break;
      }
    }
  }
  return { x0, y0, x1, y1 };
}

export function renderGitGraph(graph: GitGraph): Scene {
  const L = layout(graph);
  const box = extent(drawGraph(graph, L, 0, 0));
  const m = G.margin;
  const titleW = graph.title ? textWidth(graph.title, G.titleFontSize, true) : 0;
  const top = graph.title ? G.titleLineHeight + G.titleGap : 0;
  const contentW = box.x1 - box.x0;
  const width = Math.max(contentW, titleW) + 2 * m;
  const shapes = drawGraph(graph, L, m - box.x0 + (width - 2 * m - contentW) / 2, m + top - box.y0);
  if (graph.title) {
    shapes.push({
      kind: 'text', x: width / 2, y: m + G.titleLineHeight / 2, lines: [graph.title], size: G.titleFontSize, lineHeight: G.titleLineHeight,
      bold: true, anchor: 'middle', color: G.textColor,
    });
  }
  return { width, height: box.y1 - box.y0 + top + 2 * m, background: THEME.background, shapes };
}
