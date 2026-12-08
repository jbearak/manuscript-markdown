// A treemap laid out as Mermaid lays one out with d3's treemap: each
// section's rows sorted by value, the largest first, and tiled by the
// squarified algorithm (d3's treemapSquarify, ratio φ), which lays rows
// of boxes along the shorter side, adding a box to a row while that
// brings the row's boxes nearer square. A section keeps a band at its top
// for its header (25 px) and 10 px round its rows, which are `padding`
// apart; coordinates are rounded to whole pixels, as Mermaid's are. It's
// laid out on Mermaid's canvas, nodeWidth by nodeHeight times ten (1000 by
// 400 by default), with Mermaid's paddings, so its boxes are Mermaid's;
// then the boxes, their outlines and the header band are scaled down to
// fit a 6.5-inch column where the canvas is wider, the text not. The band
// is made taller on the canvas where, scaled, it would be shorter than a
// section's name needs (15 px), so the name is never under the rows. A
// section or leaf with a value above 0 that rounds to no width or height
// is drawn as a hairline, never left out. The picture is cropped to
// what's drawn, with diagramPadding (in the picture's px) round it, as
// Mermaid's viewBox is, and the title centered above.
//
// What's drawn, in Mermaid's order: each section (but the root, which is
// never drawn) as a box with its name in bold at the left of its header
// band, cut short with an ellipsis to leave room for its total at the
// right; then each leaf as a box with its name, at the largest size up to
// 24 px (14 px past 20 leaves) at which it fits, and its value below it at
// 0.6 of that size, left out where they don't fit. The name and value are
// centered together, where Mermaid centers the name and hangs the value
// below it, which in a short box leaves the value out. Where a name can't
// fit on one line at the least size, it's wrapped between words, where
// Mermaid would leave it out. Values are written with valueFormat and
// left out with showValues: false.
//
// Colors: sections take the categorical palette's colors in turn, in the
// order they're drawn (by depth, the larger first), a name used before
// taking its color again, as Mermaid's ordinal color scale gives them out;
// a leaf takes its section's color, and a leaf at the top level a plain
// one where Mermaid's is transparent. Mermaid draws sections at 60% and
// leaves at 30% opacity over pastel colors; here each color is mixed to
// what those opacities show on white, so the picture has no transparency.
// A class's fill, stroke, stroke width, dashes, text color and font
// weight or style override the palette's, its fill mixed as a palette
// color is. Text is in near-black or white, whichever reads better.

import { maxOf } from '../arrays';
import { legibleText, MermaidError, mixColor } from './common';
import { numberFormat } from './number-format';
import type { Scene, Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';
import type { TreemapChart, TreemapNode } from './treemap-parse';

const T = THEME.treemap;
const PHI = (1 + Math.sqrt(5)) / 2;

/** A node laid out: its box, in px of Mermaid's canvas, and its palette color */
export interface PlacedNode {
  node: TreemapNode;
  /** 1 for the rows indented least */
  depth: number;
  /** A leaf's value; a section's leaves' total */
  value: number;
  parent?: PlacedNode;
  children: PlacedNode[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
}

export interface TreemapLayout {
  /** Sections by depth, the larger first at each, then leaves in the order
   *  of the tree: the order they're drawn in */
  nodes: PlacedNode[];
  /** Where a canvas point (x, y) is in the picture: (x * scale + dx,
   *  y * scale + dy) */
  scale: number;
  /** A section's header band, in px of the canvas */
  band: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
  titleLines: string[];
}

/** A section as d3 has it: a node with rows (an empty one is a leaf) */
const isSection = (p: PlacedNode) => p.children.length > 0;

/** `node` and its rows as placed nodes, values summed and rows sorted */
function place(node: TreemapNode, depth: number, parent: PlacedNode | undefined): PlacedNode {
  const p: PlacedNode = { node, depth, value: 0, parent, children: [], x0: 0, y0: 0, x1: 0, y1: 0, color: T.plainColor };
  if (node.children) {
    p.children = node.children.map(c => place(c, depth + 1, p));
    // Stable, so rows of equal value keep the order written
    p.children.sort((a, b) => b.value - a.value);
    p.value = p.children.reduce((s, c) => s + c.value, 0);
  } else {
    p.value = node.value ?? 0;
  }
  return p;
}

/** Lays `row` (whose values total `total`) across the box, left to right */
function dice(row: PlacedNode[], total: number, x0: number, y0: number, x1: number, y1: number): void {
  const k = total ? (x1 - x0) / total : 0;
  for (const p of row) { p.y0 = y0; p.y1 = y1; p.x0 = x0; p.x1 = x0 += p.value * k; }
}

/** Lays `row` down the box, top to bottom */
function slice(row: PlacedNode[], total: number, x0: number, y0: number, x1: number, y1: number): void {
  const k = total ? (y1 - y0) / total : 0;
  for (const p of row) { p.x0 = x0; p.x1 = x1; p.y0 = y0; p.y1 = y0 += p.value * k; }
}

/** Tiles `parent`'s rows over the box, squarified: rows of them along
 *  its shorter side, each as long as keeps its boxes nearest square */
function squarify(parent: PlacedNode, x0: number, y0: number, x1: number, y1: number): void {
  const nodes = parent.children, n = nodes.length;
  let value = parent.value, i0 = 0, i1 = 0;
  while (i0 < n) {
    const dx = x1 - x0, dy = y1 - y0;
    // The row starts at the next box with a value
    let sum: number;
    do sum = nodes[i1++].value; while (!sum && i1 < n);
    let min = sum, max = sum;
    const alpha = Math.max(dy / dx, dx / dy) / (value * PHI);
    let beta = sum * sum * alpha;
    let best = Math.max(max / beta, beta / min);
    for (; i1 < n; i1++) {
      const v = nodes[i1].value;
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
      beta = sum * sum * alpha;
      const ratio = Math.max(max / beta, beta / min);
      if (ratio > best) { sum -= v; break; }
      best = ratio;
    }
    const row = nodes.slice(i0, i1);
    if (dx < dy) {
      const y = value ? y0 + dy * sum / value : y1;
      dice(row, sum, x0, y0, x1, y);
      y0 = y;
    } else {
      const x = value ? x0 + dx * sum / value : x1;
      slice(row, sum, x0, y0, x, y1);
      x0 = x;
    }
    value -= sum;
    i0 = i1;
  }
}

/** Places every node below `root` (whose box is set) in it, as d3's
 *  treemap does with Mermaid's paddings, then rounds every box */
function tile(root: PlacedNode, padding: number, band: number): void {
  const all: PlacedNode[] = [];
  const todo = [root];
  while (todo.length) {
    const p = todo.pop()!;
    all.push(p);
    // Half the gap between rows on each box's sides; none round the root
    const half = p.depth === 0 ? 0 : padding / 2;
    let { x0, y0, x1, y1 } = p;
    x0 += half; y0 += half; x1 -= half; y1 -= half;
    if (x1 < x0) x0 = x1 = (x0 + x1) / 2;
    if (y1 < y0) y0 = y1 = (y0 + y1) / 2;
    Object.assign(p, { x0, y0, x1, y1 });
    if (!isSection(p)) continue;
    const inner = padding / 2;
    x0 += T.sectionPad - inner;
    y0 += band + T.sectionPad - inner;
    x1 -= T.sectionPad - inner;
    y1 -= T.sectionPad - inner;
    // Where the header and paddings leave no room, the rows collapse to a
    // line, kept within the section
    const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    if (x1 < x0) x0 = x1 = within((x0 + x1) / 2, p.x0, p.x1);
    if (y1 < y0) y0 = y1 = within((y0 + y1) / 2, p.y0, p.y1);
    squarify(p, x0, y0, x1, y1);
    for (let i = p.children.length - 1; i >= 0; i--) todo.push(p.children[i]);
  }
  for (const p of all) { p.x0 = Math.round(p.x0); p.y0 = Math.round(p.y0); p.x1 = Math.round(p.x1); p.y1 = Math.round(p.y1); }
}

/** The most the values may total, and the least above 0 */
const MAX_TOTAL = 1e150, MIN_TOTAL = 1e-150;

/** The treemap's nodes laid out, and where they go in the picture */
export function layoutTreemap(chart: TreemapChart): TreemapLayout {
  const root = place({ name: '', children: chart.nodes, style: {} }, 0, undefined);
  for (const c of root.children) c.parent = undefined;
  // Squarifying squares a row's total: past 1e150 it overflows
  if (!(root.value <= MAX_TOTAL)) throw new MermaidError('The treemap\'s values are too large to draw');
  // and dividing by one too small does
  if (root.value > 0 && root.value < MIN_TOTAL) throw new MermaidError('The treemap\'s values are too small to draw');
  const canvasW = chart.nodeWidth * 10, canvasH = chart.nodeHeight * 10;
  // Laid out at Mermaid's size, with its paddings, then scaled, so that the
  // boxes are Mermaid's; a picture at most 2000 px tall
  root.x1 = Math.max(60, canvasW);
  const scale = Math.min(1, T.fitWidth / root.x1);
  root.y1 = Math.max(60, Math.min(2000 / scale, canvasH));
  // A header band no shorter, once scaled, than its name needs
  const band = Math.max(T.headerHeight, T.minBand / scale);
  tile(root, chart.padding, band);

  // Sections breadth first, each depth's the larger first, as d3 gives them
  const sections: PlacedNode[] = [], leaves: PlacedNode[] = [];
  for (let level = root.children; level.length; level = level.flatMap(p => p.children)) {
    for (const p of level) if (isSection(p)) sections.push(p);
  }
  const visit = (p: PlacedNode) => { if (isSection(p)) p.children.forEach(visit); else leaves.push(p); };
  root.children.forEach(visit);
  const colors = new Map<string, string>();
  for (const p of sections) {
    if (!colors.has(p.node.name)) colors.set(p.node.name, THEME.categorical[colors.size % THEME.categorical.length]);
    p.color = colors.get(p.node.name)!;
  }
  for (const p of leaves) p.color = p.parent ? p.parent.color : T.plainColor;

  const nodes = [...sections, ...leaves];
  const drawn = nodes.filter(p => p.value > 0);
  const box = drawn.length
    ? { x0: -maxOf(drawn.map(p => -p.x0)), y0: -maxOf(drawn.map(p => -p.y0)), x1: maxOf(drawn.map(p => p.x1)), y1: maxOf(drawn.map(p => p.y1)) }
    : { x0: 0, y0: 0, x1: root.x1, y1: root.y1 };
  // Room for the outlines, which reach half their width past their boxes
  const reach = maxOf(drawn.map(p => (p.node.style.strokeWidth ?? (isSection(p) ? T.sectionStrokeWidth : T.leafStrokeWidth)) * scale / 2), 0);
  const pad = Math.max(chart.diagramPadding, reach + T.hairline / 2);
  const mapW = (box.x1 - box.x0) * scale;
  // Within the map, and within its margins where the padding is less than
  // them, a word wider broken, so the title never widens the picture
  const titleRoom = Math.max(1, Math.min(mapW, mapW + 2 * pad - 2 * T.margin));
  const titleLines = chart.title ? wrapText(chart.title, T.titleFontSize, titleRoom, true, true) : [];
  const titleW = linesWidth(titleLines, T.titleFontSize, true);
  const width = Math.max(mapW + 2 * pad, titleW + 2 * T.margin);
  const top = titleLines.length ? Math.max(pad, T.margin) + titleLines.length * T.titleLineHeight + T.titleGap : pad;
  const height = top + (box.y1 - box.y0) * scale + pad;
  if (![width, height, ...nodes.flatMap(p => [p.x0, p.y0, p.x1, p.y1])].every(Number.isFinite)) throw new MermaidError('The treemap could not be laid out');
  return { nodes, scale, band, dx: (width - mapW) / 2 - box.x0 * scale, dy: top - box.y0 * scale, width, height, titleLines };
}

/** How a valueFormat writes a value: d3-format's specifier, or one of
 *  Mermaid's own: `$0,0` for dollars with thousands grouped, and `$`
 *  before any other, which Mermaid writes before what the rest gives
 *  (so `$.1%` is $35.0%). One d3 doesn't read is `,`, as in Mermaid */
function valueFormatter(spec: string): (n: number) => string {
  try {
    if (spec === '$0,0') spec = '$,';
    if (spec.startsWith('$')) {
      const rest = numberFormat(spec.slice(1));
      return n => '$' + rest(n);
    }
    return numberFormat(spec);
  } catch {
    return numberFormat(',');
  }
}

/** `text` cut short with an ellipsis to fit `room`, or '' where not even
 *  that fits */
function ellipsize(text: string, size: number, bold: boolean, room: number): string {
  if (textWidth(text, size, bold) <= room) return text;
  const chars = Array.from(text);
  const cut = (n: number) => chars.slice(0, n).join('').trimEnd() + '…';
  // The longest cut that fits, found by halves: a longer one is never
  // narrower, so this is the one trying each from the longest finds
  let lo = -1, hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(cut(mid), size, bold) <= room) lo = mid; else hi = mid - 1;
  }
  return lo < 0 ? '' : cut(lo);
}

export function renderTreemap(chart: TreemapChart): Scene {
  const layout = layoutTreemap(chart);
  const { nodes, scale, dx, dy } = layout;
  const format = valueFormatter(chart.valueFormat);
  const shapes: Shape[] = [];
  const fills = new Map<PlacedNode, string>();
  const pastel = (c: string) => mixColor(THEME.background, c, T.pastel);
  const textColor = (fill: string, own?: string) => own ?? legibleText(fill, T.textColor, T.lightText);
  const leafCount = nodes.filter(p => !isSection(p)).length;
  const complex = leafCount > T.complexLeaves;

  layout.titleLines.forEach((line, i) => shapes.push({
    kind: 'text', x: layout.width / 2, y: Math.max(chart.diagramPadding, T.margin) + (i + 0.5) * T.titleLineHeight, lines: [line],
    size: T.titleFontSize, lineHeight: T.titleLineHeight, bold: true, anchor: 'middle', color: T.textColor,
  }));

  for (const p of nodes) {
    const behind = p.parent ? fills.get(p.parent)! : THEME.background;
    const { style } = p.node;
    const section = isSection(p);
    const base = style.fill ?? pastel(p.color);
    // A class's fill with its own alpha, at the section's or leaf's opacity
    const fill = base === 'none' ? behind : mixColor(behind, base, (section ? T.sectionTint : T.leafTint) * (p.node.fillAlpha ?? 1));
    fills.set(p, fill);
    if (!(p.value > 0)) continue;
    // One too small to round to a pixel is a hairline, never left out
    let w = (p.x1 - p.x0) * scale, h = (p.y1 - p.y0) * scale;
    let x = p.x0 * scale + dx, y = p.y0 * scale + dy;
    if (w < T.hairline) { x -= (T.hairline - w) / 2; w = T.hairline; }
    if (h < T.hairline) { y -= (T.hairline - h) / 2; h = T.hairline; }
    const ownStroke = style.stroke && style.stroke !== 'none' ? style.stroke : undefined;
    const stroke = section
      ? mixColor(behind, ownStroke ?? mixColor(pastel(p.color), '#000000', T.peerShade), T.sectionStrokeTint)
      : ownStroke ?? pastel(p.color);
    shapes.push({
      kind: 'rect', x, y, w, h,
      paint: { fill, stroke: style.stroke === 'none' ? 'none' : stroke, strokeWidth: (style.strokeWidth ?? (section ? T.sectionStrokeWidth : T.leafStrokeWidth)) * scale, dash: style.dash?.map(d => d * scale) },
    });
    const color = textColor(fill, style.color);
    const value = chart.showValues && p.value ? format(p.value) : '';

    if (section) {
      // No header in a section too short for its band
      const band = layout.band * scale, labelX = T.sectionLabelX * scale, valueRight = T.sectionValueRight * scale;
      if (h < band) continue;
      const cy = y + band / 2;
      const valueW = value ? textWidth(value, T.sectionValueFontSize) : 0;
      const showValue = value !== '' && labelX + valueRight + valueW <= w;
      const room = w - labelX - (showValue ? valueRight + valueW + T.labelValueGap * scale : labelX);
      const bold = style.bold ?? true;
      const label = ellipsize(p.node.name, T.sectionFontSize, bold, room);
      if (label) {
        shapes.push({ kind: 'text', x: x + labelX, y: cy, lines: [label], size: T.sectionFontSize, lineHeight: T.sectionFontSize * 1.25, bold, italic: style.italic, anchor: 'start', color });
      }
      if (showValue) {
        shapes.push({ kind: 'text', x: x + w - valueRight, y: cy, lines: [value], size: T.sectionValueFontSize, lineHeight: T.sectionValueFontSize * 1.25, italic: true, bold: style.bold, anchor: 'end', color });
      }
      continue;
    }

    // A leaf's name and value, at the largest size that fits
    const pad = complex ? T.complexPad : T.leafPad;
    const roomW = w - 2 * pad, roomH = h - 2 * pad;
    if (roomW < (complex ? T.complexMinRoom : T.leafMinRoom) || roomH < (complex ? T.complexMinRoom : T.leafMinRoom)) continue;
    const maxSize = complex ? T.complexFontSize : T.leafFontSize;
    const minSize = complex ? T.complexMinFontSize : T.leafMinFontSize;
    const spacing = complex ? T.complexSpacing : T.leafSpacing;
    const valueMax = complex ? T.complexValueMax : T.leafValueMax;
    const valueSize = (size: number) => Math.max(T.minValueFontSize, Math.min(valueMax, Math.round(size * T.valueShare)));
    const bold = style.bold ?? false;
    const name = p.node.name;
    const blockHeight = (lines: number, size: number) => lines * size * 1.2 - size * 0.2 + (value ? spacing + valueSize(size) : 0);
    let size = maxSize;
    let lines = [name];
    while (size > minSize && textWidth(name, size, bold) > roomW) size--;
    while (size > minSize && blockHeight(1, size) > roomH) size--;
    if (textWidth(name, size, bold) > roomW || size > roomH) {
      // Too wide for one line: wrapped between words, the largest that fits
      lines = [];
      for (let s = maxSize; s >= minSize; s--) {
        const wrapped = wrapText(name, s, roomW, bold);
        if (linesWidth(wrapped, s, bold) <= roomW && wrapped.length * s * 1.2 - s * 0.2 <= roomH) { lines = wrapped; size = s; break; }
      }
      if (!lines.length) continue;
    }
    const lineHeight = size * 1.2;
    const labelH = lines.length * lineHeight - size * 0.2;
    // The name and its value below it, centered together where both fit
    const vSize = valueSize(size);
    const showValue = value !== '' && textWidth(value, vSize, bold) <= roomW && labelH + spacing + vSize <= roomH;
    const top = y + h / 2 - (labelH + (showValue ? spacing + vSize : 0)) / 2;
    if (name !== '') {
      shapes.push({ kind: 'text', x: x + w / 2, y: top + labelH / 2, lines, size, lineHeight, bold, italic: style.italic, anchor: 'middle', color });
    }
    if (showValue) {
      shapes.push({ kind: 'text', x: x + w / 2, y: top + labelH + spacing + vSize / 2, lines: [value], size: vSize, lineHeight: vSize * 1.2, bold, italic: style.italic, anchor: 'middle', color });
    }
  }
  return { width: layout.width, height: layout.height, background: THEME.background, shapes };
}
