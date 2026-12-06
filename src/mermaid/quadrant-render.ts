// A quadrant chart laid out as Mermaid lays one out. The picture is a fixed
// size (theme.ts), the four quadrants taking what the title above and the
// axis labels leave: quadrant-1 top right, quadrant-2 top left, quadrant-3
// bottom left, quadrant-4 bottom right, each its own tint, with a border
// round the four and lines between them.
//
// As in Mermaid: where there are points, the x-axis's labels are below the
// quadrants and each quadrant's label at its top, centered; where there are
// none, the x-axis's labels are above and each quadrant's label in its
// middle. The y-axis's labels are left of the quadrants, turned to read
// bottom to top. An axis with two labels has each centered on its half (the
// left and right, or the bottom and top); one with one label starts it at
// the quadrants' left, or bottom. A point is a circle at its values across
// and up the quadrants, its label below it; points are drawn last written
// first, so the first written is on top. A point's stroke is drawn only
// where it has a width, in the default point color where it has no color
// of its own. The title is centered on the picture.
//
// Unlike Mermaid: every text wraps to the room it has (a quadrant, an
// axis's half, the picture's width; a point's label to pointLabelWrap), a
// word too long for it broken, in at most maxLines lines; a point's label
// sits below its circle, not over a large one, above it where it would
// leave the quadrants, and kept inside them across; a circle reaching past
// the quadrants' edge pushes the axis labels and the picture's edge out
// rather than covering them, its radius and stroke held to maxRadius and
// maxStrokeWidth, and points whose circles cover more than maxPointArea in
// all are refused; and the quadrants grow to hold their labels, and each
// point's label above or below it. An axis's arrow (a `-->` ending the
// line, see quadrant-parse.ts) is →, which Calibri has, not Mermaid's ⟶.

import { maxOf } from '../arrays';
import { MermaidError } from './common';
import type { QuadrantChart } from './quadrant-parse';
import type { Scene, Shape } from './scene';
import { linesWidth, textWidth, wrapTextBreakingWords } from './text-metrics';
import { THEME } from './theme';

const P = THEME.quadrant;

type Text = Extract<Shape, { kind: 'text' }>;

const text = (x: number, y: number, lines: string[], size: number, lineHeight: number, anchor: Text['anchor'], extra: Partial<Text> = {}): Text =>
  ({ kind: 'text', x, y, lines, size, lineHeight, anchor, color: P.textColor, ...extra });

/** `s` wrapped to `width`, in at most maxLines lines, the last ending in
 *  … where there's more */
function wrap(s: string, size: number, width: number, bold = false): string[] {
  if (!s) return [];
  const lines = wrapTextBreakingWords(s, size, Math.max(1, width), bold);
  if (lines.length <= P.maxLines) return lines;
  // Characters off its end till it fits with the …, its width taken down
  // by each one's, as textWidth sums them
  const last = [...lines[P.maxLines - 1]];
  let w = textWidth(last.join('') + '…', size, bold);
  while (last.length && w > width) w -= textWidth(last.pop()!, size, bold);
  return [...lines.slice(0, P.maxLines - 1), last.join('').trimEnd() + '…'];
}

/** An axis's labels wrapped to the quadrants' length along it: each to its
 *  half, where there are two */
function axisLines(first: string, second: string, length: number): [string[], string[]] {
  const room = second ? length / 2 - 2 * P.axisPad : length;
  return [wrap(first, P.axisFontSize, room), wrap(second, P.axisFontSize, room)];
}

export function renderQuadrantChart(chart: QuadrantChart): Scene {
  const m = P.margin, pad = P.quadrantPad;
  const hasPoints = chart.points.length > 0;
  const xOnTop = !hasPoints;
  const title = chart.title ? wrap(chart.title, P.titleFontSize, P.width - 2 * m, true) : [];
  const titleBlock = title.length ? title.length * P.titleLineHeight + P.titleGap : 0;
  const band = (labels: string[][]) => {
    const n = maxOf(labels.map(l => l.length), 0);
    return n ? n * P.axisLineHeight + 2 * P.axisPad : 0;
  };

  // The points' circles: none at radius 0, stroke or not, as Mermaid's
  // circle of radius 0 shows nothing
  const circles = chart.points.map(p => {
    const r = Math.min(p.style.radius ?? P.pointRadius, P.maxRadius);
    const strokeWidth = r > 0 ? Math.min(p.style.strokeWidth ?? 0, P.maxStrokeWidth) : 0;
    return { p, r, strokeWidth, reach: r + strokeWidth / 2 };
  });
  const area = circles.reduce((a, c) => a + Math.PI * (c.reach ** 2 + (c.strokeWidth > 0 ? Math.max(0, c.r - c.strokeWidth / 2) ** 2 : 0)), 0);
  if (area > P.maxPointArea) throw new MermaidError('Points too large to draw: their circles cover ' + Math.round(area) + ' px² in all (at most ' + P.maxPointArea + ')');

  // The quadrants' size, the axis labels', quadrants' labels' and points'
  // labels' wrapping and the bands the axis labels take, worked out
  // together: each band takes from the quadrants, whose size the labels
  // wrap to; the quadrants are high enough for their labels, and for each
  // point's label to fit above or below its circle
  let qw = P.width - 2 * m - 2 * pad, qh = P.height - 2 * m - titleBlock - 2 * pad;
  let xLabels: [string[], string[]] = [[], []], yLabels: [string[], string[]] = [[], []];
  let quadrantLabels: string[][] = [], pointLabels: string[][] = [];
  for (let pass = 0; pass < 10; pass++) {
    xLabels = axisLines(chart.x.left, chart.x.right, qw);
    yLabels = axisLines(chart.y.bottom, chart.y.top, qh);
    quadrantLabels = chart.quadrants.map(q => wrap(q, P.quadrantFontSize, qw / 2 - 2 * P.quadrantTextPad));
    const labelsHigh = maxOf(quadrantLabels.map(l => l.length), 0) * P.quadrantLineHeight + 2 * P.quadrantTextPad;
    pointLabels = circles.map(c => wrap(c.p.label, P.pointLabelFontSize, Math.min(P.pointLabelWrap, qw)));
    // Room below a point at y for its label: y of the height; above it, 1 - y
    const forPoints = maxOf(circles.map((c, i) => pointLabels[i].length
      ? (c.reach + P.pointLabelGap + pointLabels[i].length * P.pointLabelLineHeight) / Math.max(c.p.y, 1 - c.p.y) : 0), 0);
    const w = Math.max(P.minPlot, P.width - 2 * m - band(yLabels) - 2 * pad);
    const h = Math.max(P.minPlot, 2 * labelsHigh, forPoints, P.height - 2 * m - titleBlock - band(xLabels) - 2 * pad);
    if (w === qw && h === qh) break;
    [qw, qh] = [w, h];
  }
  const xBand = band(xLabels), yBand = band(yLabels);

  // How far past each edge of the quadrants the points' circles reach
  const past = (f: (c: typeof circles[number]) => number) => Math.max(pad, maxOf(circles.map(f), 0));
  const edgeL = past(c => c.reach - c.p.x * qw), edgeR = past(c => c.reach - (1 - c.p.x) * qw);
  const edgeT = past(c => c.reach - (1 - c.p.y) * qh), edgeB = past(c => c.reach - c.p.y * qh);

  const x0 = m + yBand + edgeL, y0 = m + titleBlock + (xOnTop ? xBand : 0) + edgeT;
  const x1 = x0 + qw, y1 = y0 + qh;
  const xm = x0 + qw / 2, ym = y0 + qh / 2;
  const width = x1 + edgeR + m, height = y1 + edgeB + (xOnTop ? 0 : xBand) + m;

  const shapes: Shape[] = [];
  // The quadrants, each with its label
  const boxes = [[xm, y0], [x0, y0], [x0, ym], [xm, ym]] as const;
  boxes.forEach(([x, y], i) => shapes.push({ kind: 'rect', x, y, w: qw / 2, h: qh / 2, paint: { fill: P.fills[i] } }));
  boxes.forEach(([x, y], i) => {
    const lines = quadrantLabels[i];
    if (!lines.length) return;
    const h = lines.length * P.quadrantLineHeight;
    const cy = hasPoints ? y + P.quadrantTextPad + h / 2 : y + qh / 4;
    shapes.push(text(x + qw / 4, cy, lines, P.quadrantFontSize, P.quadrantLineHeight, 'middle'));
  });

  // The borders
  shapes.push({ kind: 'rect', x: x0, y: y0, w: qw, h: qh, paint: { fill: 'none', stroke: P.borderColor, strokeWidth: P.outerBorderWidth } });
  const inner = { stroke: P.borderColor, strokeWidth: P.innerBorderWidth };
  shapes.push({ kind: 'line', x1: xm, y1: y0, x2: xm, y2: y1, paint: inner });
  shapes.push({ kind: 'line', x1: x0, y1: ym, x2: x1, y2: ym, paint: inner });

  // The points, last written first, each a circle and its label. A
  // stroked circle is drawn as the disc its stroke's outer edge bounds, in
  // the stroke's color, and its fill's disc inside the stroke's inner edge:
  // the same picture, but two fills the PNG draws quickly, where it would
  // build a large circle's stroke of hundreds of pieces
  for (let i = circles.length - 1; i >= 0; i--) {
    const { p, r, strokeWidth, reach } = circles[i];
    const cx = x0 + p.x * qw, cy = y1 - p.y * qh;
    const fill = p.style.color ?? P.pointFill;
    const disc = (radius: number, color: string): Shape => ({ kind: 'ellipse', cx, cy, rx: radius, ry: radius, paint: { fill: color } });
    if (strokeWidth > 0) {
      shapes.push(disc(reach, p.style.strokeColor ?? P.pointFill));
      if (r > strokeWidth / 2) shapes.push(disc(r - strokeWidth / 2, fill));
    } else if (r > 0) shapes.push(disc(r, fill));
    const lines = pointLabels[i];
    if (!lines.length) continue;
    const h = lines.length * P.pointLabelLineHeight, w = linesWidth(lines, P.pointLabelFontSize);
    const below = cy + reach + P.pointLabelGap, above = cy - reach - P.pointLabelGap;
    const ty = below + h <= y1 + 1e-9 || above - h < y0 - 1e-9 ? below + h / 2 : above - h / 2;
    const tx = Math.min(Math.max(cx, x0 + w / 2), x1 - w / 2);
    shapes.push(text(tx, ty, lines, P.pointLabelFontSize, P.pointLabelLineHeight, 'middle'));
  }

  // The axes' labels: two centered on their halves, or one at the start
  const [left, right] = xLabels;
  const xTop = (xOnTop ? y0 - edgeT - xBand : y1 + edgeB) + P.axisPad;
  const xAt = (lines: string[], x: number, anchor: Text['anchor']) => {
    if (lines.length) shapes.push(text(x, xTop + lines.length * P.axisLineHeight / 2, lines, P.axisFontSize, P.axisLineHeight, anchor));
  };
  if (chart.x.right) {
    xAt(left, x0 + qw / 4, 'middle');
    xAt(right, x0 + 3 * qw / 4, 'middle');
  } else xAt(left, x0, 'start');
  const [bottom, top] = yLabels;
  const yAt = (lines: string[], y: number, anchor: Text['anchor']) => {
    if (lines.length) shapes.push(text(m + P.axisPad + lines.length * P.axisLineHeight / 2, y, lines, P.axisFontSize, P.axisLineHeight, anchor, { rotate: -90 }));
  };
  if (chart.y.top) {
    yAt(bottom, y1 - qh / 4, 'middle');
    yAt(top, y0 + qh / 4, 'middle');
  } else yAt(bottom, y1, 'start');

  if (title.length) shapes.push(text(width / 2, m + title.length * P.titleLineHeight / 2, title, P.titleFontSize, P.titleLineHeight, 'middle', { bold: true }));

  return { width, height, background: THEME.background, shapes };
}
