// A pie chart laid out as Mermaid lays one out: its slices clockwise from
// 12 o'clock in the order written, unsorted; on each, its share of the
// whole as a whole percent, on the slice's middle part way out
// (textPosition); a slice under 1% of the whole left out of the circle,
// the others filling it, but kept in the legend; the legend right of the
// circle and down its middle, a square of each slice's color and its
// label (with its value, where showData); and the title above, centered
// on the circle. A slice's color is the categorical palette's, by its
// place in the source, so a slice left out keeps its color in the legend.
// Arcs are cubic Béziers, as the PNG and PDF drawers read paths of M, L, C
// and Z only; a slice that is the whole circle is a circle, with no line
// in from the center.

import { maxOf, pushAll } from '../arrays';
import { legibleText } from './common';
import type { PieChart } from './pie-parse';
import { num, type Scene, type Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const P = THEME.pie;

/** The path of a slice from angle `a0` to `a1` (radians, clockwise from
 *  12 o'clock) of the circle at (cx, cy), radius r */
function slicePath(cx: number, cy: number, r: number, a0: number, a1: number, whole: boolean): string {
  const at = (a: number) => num(cx + r * Math.sin(a)) + ' ' + num(cy - r * Math.cos(a));
  let d = whole ? 'M' + at(a0) : 'M' + num(cx) + ' ' + num(cy) + ' L' + at(a0);
  // Each arc of a quarter turn or less as one Bézier, its handles along
  // the tangents at its ends
  const n = Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 2) - 1e-9));
  for (let i = 0; i < n; i++) {
    const a = a0 + (a1 - a0) * i / n, b = a0 + (a1 - a0) * (i + 1) / n;
    const k = 4 / 3 * Math.tan((b - a) / 4) * r;
    d += ' C' + num(cx + r * Math.sin(a) + k * Math.cos(a)) + ' ' + num(cy - r * Math.cos(a) + k * Math.sin(a))
      + ' ' + num(cx + r * Math.sin(b) - k * Math.cos(b)) + ' ' + num(cy - r * Math.cos(b) - k * Math.sin(b))
      + ' ' + at(b);
  }
  return d + ' Z';
}

export function renderPie(chart: PieChart): Scene {
  const colors = THEME.categorical;
  const raw = chart.slices.map(s => s.value);
  // Values whose sum is past a number's range, as a share of the largest
  const max = maxOf(raw);
  const values = Number.isFinite(raw.reduce((a, b) => a + b, 0)) ? raw : raw.map(v => v / max);
  const total = values.reduce((a, b) => a + b, 0);
  const percent = values.map(v => v / total * 100);
  // NaN, where all are 0, is under 1% too; a share a rounding error
  // under 1% (a hundred slices of 0.3) is 1%
  const drawn = chart.slices.map((_, i) => i).filter(i => percent[i] >= P.minPercent - 1e-9);
  const drawnTotal = drawn.reduce((a, i) => a + values[i], 0);

  const R = P.radius;
  const legend = chart.slices.map(s => chart.showData ? s.label + ' [' + s.value + ']' : s.label);
  const legendTextWidth = maxOf(legend.map(l => textWidth(l, P.legendFontSize)), 0);
  const legendHeight = legend.length * P.legendRow;
  const title = chart.title || undefined;
  const titleWidth = title ? textWidth(title, P.titleFontSize, true) : 0;

  const top = P.margin + (title ? P.titleLineHeight + P.titleGap : 0);
  const outer = R + P.ringWidth;
  const contentHeight = Math.max(2 * outer, legendHeight);
  const cy = top + contentHeight / 2;
  // A title wider than the circle reaches out both ways from its middle
  const cx = P.margin + Math.max(outer, titleWidth / 2);
  const legendX = cx + R + P.legendGap;
  const width = Math.max(legendX + P.legendSquare + P.legendTextGap + legendTextWidth, cx + titleWidth / 2) + P.margin;

  const shapes: Shape[] = [];
  const labels: Shape[] = [];
  let angle = 0;
  for (const i of drawn) {
    const a1 = angle + values[i] / drawnTotal * 2 * Math.PI;
    const fill = colors[i % colors.length];
    shapes.push({ kind: 'path', d: slicePath(cx, cy, R, angle, a1, drawn.length === 1), paint: { fill, stroke: P.sliceStroke, strokeWidth: P.sliceStrokeWidth } });
    const mid = (angle + a1) / 2, r = R * P.textPosition;
    labels.push({
      kind: 'text', x: cx + r * Math.sin(mid), y: cy - r * Math.cos(mid), lines: [percent[i].toFixed(0) + '%'],
      size: P.sliceFontSize, lineHeight: P.sliceLineHeight, color: legibleText(fill, P.textColor, P.lightText), anchor: 'middle',
    });
    angle = a1;
  }
  shapes.push({ kind: 'ellipse', cx, cy, rx: R + P.ringWidth / 2, ry: R + P.ringWidth / 2, paint: { fill: 'none', stroke: P.ringColor, strokeWidth: P.ringWidth } });
  pushAll(shapes, labels);
  if (title) {
    shapes.push({ kind: 'text', x: cx, y: P.margin + P.titleLineHeight / 2, lines: [title], size: P.titleFontSize, lineHeight: P.titleLineHeight, color: P.textColor, anchor: 'middle', bold: true });
  }
  legend.forEach((text, i) => {
    const rowTop = cy - legendHeight / 2 + i * P.legendRow;
    shapes.push({ kind: 'rect', x: legendX, y: rowTop + (P.legendRow - P.legendSquare) / 2, w: P.legendSquare, h: P.legendSquare, paint: { fill: colors[i % colors.length] } });
    shapes.push({
      kind: 'text', x: legendX + P.legendSquare + P.legendTextGap, y: rowTop + P.legendRow / 2, lines: [text],
      size: P.legendFontSize, lineHeight: P.legendLineHeight, color: P.textColor, anchor: 'start',
    });
  });

  return { width, height: top + contentHeight + P.margin, background: THEME.background, shapes };
}
