// An Ishikawa (fishbone) diagram laid out as Mermaid 12 lays one out: the
// effect in a head at the right end of a level spine; its causes on bones
// slanting back from the spine, the first above it, the second below, and
// so on in pairs right to left, each cause in a box at its bone's far end;
// a cause's causes on level bones off its bone, theirs on bones slanting
// off those, and so on, level and slanted in turn, each with its label
// left of its bone's end. Every bone has an arrowhead where it meets the
// spine or its parent's bone. A cause's causes, all its descendants, are
// spread evenly down its bone: level ones nearest the spine before their
// own causes, slanted ones after theirs, so each slanted bone holds its
// causes' level bones. A side's bones share its length; a cause with no
// causes has a short bone.
//
// Where it differs from Mermaid, it is to keep labels apart: a bone is
// long enough to space its causes' labels by their height (Mermaid spaces
// them by twice the font size), and a pair of bones starts left of
// everything the pair before drew (Mermaid starts it at that pair's
// leftmost text) and further left where its boxes would meet that pair's.
// The head is wide enough that each line of the effect fits inside its
// curve at that line's height (Mermaid's is as wide as the text's box,
// which a line at the top or bottom can cross). Its curve is two cubic
// Béziers, as the PNG and PDF drawers read paths of M, L, C and Z only.

import { pushAll } from '../arrays';
import type { IshikawaDiagram, IshikawaNode } from './ishikawa-parse';
import { fitShapes, translate } from './drawing';
import { num, type Scene, type Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const K = THEME.ishikawa;
const COS = Math.cos(K.angle * Math.PI / 180);
const SIN = Math.sin(K.angle * Math.PI / 180);

type Box = { x0: number; y0: number; x1: number; y1: number };

/** The box `s` covers, as drawn */
function boxOf(s: Shape): Box | undefined {
  switch (s.kind) {
    case 'rect': return { x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h };
    case 'line': return { x0: Math.min(s.x1, s.x2), y0: Math.min(s.y1, s.y2), x1: Math.max(s.x1, s.x2), y1: Math.max(s.y1, s.y2) };
    case 'text': {
      const w = linesWidth(s.lines, s.size, s.bold), h = s.lines.length * s.lineHeight;
      const x0 = s.anchor === 'middle' ? s.x - w / 2 : s.anchor === 'end' ? s.x - w : s.x;
      return { x0, y0: s.y - h / 2, x1: x0 + w, y1: s.y + h / 2 };
    }
    default: return undefined;
  }
}

const text = (x: number, y: number, lines: string[], anchor: 'start' | 'middle' | 'end', bold = false): Shape =>
  ({ kind: 'text', x, y, lines, size: K.fontSize, lineHeight: K.lineHeight, anchor, color: K.textColor, bold: bold || undefined });

const line = (x1: number, y1: number, x2: number, y2: number, width: number): Shape =>
  ({ kind: 'line', x1, y1, x2, y2, paint: { stroke: K.lineColor, strokeWidth: width } });

/** An arrowhead with its tip at (x, y), its back toward (tx, ty) */
function arrow(x: number, y: number, tx: number, ty: number, size: number): Shape {
  const len = Math.hypot(tx - x, ty - y) || 1;
  const ux = (tx - x) / len, uy = (ty - y) / len;
  const bx = x + ux * size, by = y + uy * size;
  return {
    kind: 'polygon', points: [[x, y], [bx - uy * size / 2, by + ux * size / 2], [bx + uy * size / 2, by - ux * size / 2]],
    paint: { fill: K.lineColor },
  };
}

const causeLines = (n: IshikawaNode) => wrapText(n.text, K.fontSize, K.labelWrap);

/** How many causes `n` has, all its descendants */
const descendants = (n: IshikawaNode): number => n.children.reduce((sum, c) => sum + 1 + descendants(c), 0);

/** The least room down a bone each of `n`'s causes' labels needs */
function spacing(n: IshikawaNode): number {
  let tallest = 0;
  const walk = (m: IshikawaNode) => { for (const c of m.children) { tallest = Math.max(tallest, causeLines(c).length); walk(c); } };
  walk(n);
  return Math.max(2 * K.fontSize, tallest * K.lineHeight + K.labelGap);
}

interface Entry { node: IshikawaNode; depth: number; parent: number; lines: string[] }

/** A cause's bone from (x, 0) on the spine, up (dir -1) or down (1), of
 *  length `len`, with its box and its causes */
function drawBranch(cause: IshikawaNode, x: number, dir: 1 | -1, len: number): Shape[] {
  const shapes: Shape[] = [];
  const boneLen = len * (cause.children.length ? 1 : K.leafShare);
  const dx = -COS * boneLen, dy = SIN * boneLen * dir;
  shapes.push(line(x, 0, x + dx, dy, K.boneWidth), arrow(x, 0, x + dx, dy, K.boneArrow));
  // The box's near side on the bone's end
  const label = cause.text.split('\n');
  const w = linesWidth(label, K.fontSize) + 2 * K.boxPadX, h = label.length * K.lineHeight + 2 * K.boxPadY;
  const boxY = dir < 0 ? dy - h : dy;
  shapes.push(
    { kind: 'rect', x: x + dx - w / 2, y: boxY, w, h, paint: { fill: K.fill, stroke: K.lineColor, strokeWidth: K.boneWidth } },
    text(x + dx, boxY + h / 2, label, 'middle'),
  );
  if (!cause.children.length) return shapes;

  // Its descendants in drawing order (above the spine, each one's causes
  // last first), and the order they're spaced down the bone in
  const entries: Entry[] = [];
  const order: number[] = [];
  const walk = (nodes: IshikawaNode[], parent: number, depth: number) => {
    for (const node of dir < 0 ? [...nodes].reverse() : nodes) {
      const i = entries.length;
      entries.push({ node, depth, parent, lines: causeLines(node) });
      if (depth % 2 === 0) order.push(i);
      walk(node.children, i, depth + 1);
      if (depth % 2 === 1) order.push(i);
    }
  };
  walk(cause.children, -1, 0);
  const ys: number[] = [];
  order.forEach((i, slot) => { ys[i] = dy * (slot + 1) / (entries.length + 1); });

  interface Bone { x0: number; y0: number; x1: number; y1: number; count: number; drawn: number }
  const bones = new Map<number, Bone>([[-1, { x0: x, y0: 0, x1: x + dx, y1: dy, count: cause.children.length, drawn: 0 }]]);
  entries.forEach((e, i) => {
    const y = ys[i], par = bones.get(e.parent)!;
    const count = e.node.children.length;
    let x0: number, y0: number, x1: number;
    if (e.depth % 2 === 0) {
      // Level, from where its parent's slanted bone is at its height
      x0 = par.x0 + (par.x1 - par.x0) * (par.y1 !== par.y0 ? (y - par.y0) / (par.y1 - par.y0) : 0.5);
      y0 = y;
      // Long enough that the slanted bone nearest its label, a share of it
      // from the end, clears the label, however tall
      const clear = (count + 1) * (e.lines.length * K.lineHeight / 2 + K.labelGap) * COS / SIN;
      x1 = x0 - (count ? Math.max(K.boneBase + count * K.bonePerCause, clear) : K.stub);
      shapes.push(line(x0, y, x1, y, K.causeWidth), arrow(x0, y, x1, y, K.causeArrow), text(x1, y, e.lines, 'end'));
    } else {
      // Slanted, from a point along its parent's level bone, the first
      // drawn furthest out, up or down to its height
      const k = par.drawn++;
      x0 = par.x0 + (par.x1 - par.x0) * (par.count - k) / (par.count + 1);
      y0 = par.y0;
      x1 = x0 - COS * (y - y0) / (SIN * dir);
      // Its label beside the bone's end, on the far side of it
      shapes.push(line(x0, y0, x1, y, K.causeWidth), arrow(x0, y0, x1, y, K.causeArrow), text(x1, y + dir * K.lineHeight / 2, e.lines, 'end'));
    }
    if (count) bones.set(i, { x0, y0, x1, y1: y, count, drawn: 0 });
  });
  return shapes;
}

export function renderIshikawa(diagram: IshikawaDiagram): Scene {
  const root = diagram.root!;
  const shapes: Shape[] = [];

  // The head: a flat side on the spine's end, curved to the right
  const headLines = wrapText(root.text, K.fontSize, K.headWrap, true);
  const tw = linesWidth(headLines, K.fontSize, true), th = headLines.length * K.lineHeight;
  const h = Math.max(K.headMinHeight, 2 * th + K.headPadY);
  // Wide enough that each line, centered at w/2 + 3, ends inside the
  // curve, which at height y is 1.2w (1 - (2y/h)^2) across, at the line's
  // edge furthest from the spine, clear of the outline's stroke
  const inset = K.spineWidth / 2 + 0.5;
  let w = Math.max(K.headMinWidth, tw + 6);
  headLines.forEach((l, i) => {
    const edge = Math.abs((i + 0.5) * K.lineHeight - th / 2) + K.lineHeight / 2;
    const k = 1 - (2 * edge / h) ** 2;
    w = Math.max(w, (3 + textWidth(l, K.fontSize, true) / 2 + inset) / (1.2 * k - 0.5));
  });
  const head: Shape[] = [
    {
      kind: 'path',
      // Mermaid's quadratic curve through (1.2w, 0), as two cubic halves
      d: 'M0 ' + num(-h / 2) + ' L0 ' + num(h / 2)
        + ' C' + num(0.8 * w) + ' ' + num(h / 3) + ' ' + num(1.2 * w) + ' ' + num(h / 6) + ' ' + num(1.2 * w) + ' 0'
        + ' C' + num(1.2 * w) + ' ' + num(-h / 6) + ' ' + num(0.8 * w) + ' ' + num(-h / 3) + ' 0 ' + num(-h / 2) + ' Z',
      paint: { fill: K.fill, stroke: K.lineColor, strokeWidth: K.spineWidth },
    },
    text(w / 2 + 3, 0, headLines, 'middle', true),
  ];

  // Each side's bones' length: shared by how many causes each side has,
  // and long enough for the most any one bone on it holds
  const causes = root.children;
  const sides = [causes.filter((_, i) => i % 2 === 0), causes.filter((_, i) => i % 2 === 1)];
  const totals = sides.map(s => s.reduce((sum, c) => sum + descendants(c), 0));
  const all = totals[0] + totals[1];
  const lengths = sides.map((side, k) => {
    let len = all ? Math.max(K.boneLength * K.minShare, 2 * K.boneLength * totals[k] / all) : K.boneLength;
    for (const c of side) {
      const n = descendants(c);
      len = Math.max(len, n * 2 * K.fontSize, (n + 1) * spacing(c) / SIN);
    }
    return len;
  });

  // Pairs right to left, each left of the last
  let spineX = -K.headGap;
  const placed: Box[] = [{ x0: 0, y0: -h / 2, x1: 1.2 * w, y1: h / 2 }];
  for (let p = 0; p * 2 < causes.length; p++) {
    const pair = [
      ...drawBranch(causes[2 * p], 0, -1, lengths[0]),
      ...(causes[2 * p + 1] ? drawBranch(causes[2 * p + 1], 0, 1, lengths[1]) : []),
    ];
    const own = pair.map(boxOf).filter((b): b is Box => !!b);
    let x = spineX;
    for (const b of own) {
      for (const a of placed) {
        if (a.y0 < b.y1 + K.pairGap && b.y0 < a.y1 + K.pairGap) x = Math.min(x, a.x0 - K.pairGap - b.x1);
      }
    }
    for (const s of pair) translate(s, x, 0);
    for (const b of own) {
      placed.push({ x0: b.x0 + x, y0: b.y0, x1: b.x1 + x, y1: b.y1 });
      spineX = Math.min(spineX, b.x0 + x);
    }
    pushAll(shapes, pair);
  }
  if (causes.length) shapes.unshift(line(spineX, 0, 0, 0, K.spineWidth));
  pushAll(shapes, head);

  const margin = diagram.padding ?? K.margin;
  const { width, height } = fitShapes(shapes, margin);
  return { width, height, background: THEME.background, shapes };
}
