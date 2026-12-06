// An XY chart laid out as Mermaid lays one out. The picture is a fixed
// size (theme.ts), the plot taking what the title above, the axes and the
// legend right of it leave. Upright, the categories (or the numeric x
// range) run left to right along the bottom and values up the left;
// horizontal, the categories run top to bottom down the left and values
// left to right along the top. The axis on the left has its title turned a
// quarter turn, reading bottom to top.
//
// As in Mermaid: each axis line runs the plot's length, ticks out from it,
// labels beyond them and the title beyond those. A numeric axis's ticks
// fall at nice values inside its range (axis.ts), and its ends are kept in
// from the plot's by half a label, so the end labels sit inside the plot's
// span. Categories are spread evenly from one end of their axis to the
// other, kept in from the plot's ends by half the widest label (at most a
// fifth of the plot), or more where there are bars, so a category's bars
// fit; a lone category sits in the middle. Bars rise from the plot's edge,
// not from zero, so the lowest value of a range gives a short bar, not
// none. Lines join their points straight. A plot's color is the
// categorical palette's, by its place among all plots, bars and lines
// alike; the legend, right of the plot, lists the plots with titles.
//
// Unlike Mermaid: the bars of several plots stand side by side in their
// category, not over each other; category labels wrap to the room between
// them; values outside a given range are cut off at the plot's edge, not
// drawn over the axes; a line of one point is a dot; a point's label is
// in the text color, and kept inside the plot.

import { maxOf, pushAll } from '../arrays';
import { linearScale, niceTicks } from './axis';
import { num, type Scene, type Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';
import type { XYChart, XYSeries } from './xychart-parse';

const P = THEME.xychart;

type Text = Extract<Shape, { kind: 'text' }>;

/** The parts of the segment a–b inside the box, or none (Liang–Barsky) */
function clipSegment(a: readonly [number, number], b: readonly [number, number], x0: number, y0: number, x1: number, y1: number): [[number, number], [number, number]] | undefined {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]]) {
    if (p === 0) { if (q < 0) return undefined; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return undefined; t0 = Math.max(t0, t); } else { if (t < t0) return undefined; t1 = Math.min(t1, t); }
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}

/** A polyline's path, cut to the box: a new subpath wherever it leaves it */
function clippedPath(pts: Array<readonly [number, number]>, x0: number, y0: number, x1: number, y1: number): string {
  let d = '';
  let last: [number, number] | undefined;
  const at = (p: readonly [number, number]) => num(p[0]) + ' ' + num(p[1]);
  for (let i = 0; i + 1 < pts.length; i++) {
    const seg = clipSegment(pts[i], pts[i + 1], x0, y0, x1, y1);
    if (!seg) { last = undefined; continue; }
    if (!last || Math.abs(last[0] - seg[0][0]) > 1e-9 || Math.abs(last[1] - seg[0][1]) > 1e-9) d += (d ? ' ' : '') + 'M' + at(seg[0]);
    d += ' L' + at(seg[1]);
    last = seg[1];
  }
  return d;
}

const text = (x: number, y: number, lines: string[], size: number, lineHeight: number, anchor: Text['anchor'], extra: Partial<Text> = {}): Text =>
  ({ kind: 'text', x, y, lines, size, lineHeight, anchor, color: P.textColor, ...extra });

const tickLabel = (v: number) => String(v);

export function renderXYChart(chart: XYChart): Scene {
  const colors = THEME.categorical;
  const horizontal = chart.horizontal;
  const x = chart.x;
  const n = x.kind === 'band' ? x.categories.length : 0;
  const [vMin, vMax] = Number.isFinite(chart.y.min) && Number.isFinite(chart.y.max) ? [chart.y.min, chart.y.max] : [0, 1];
  const valueTicks = niceTicks(vMin, vMax);
  const valueLabels = valueTicks.map(tickLabel);
  const xTicks = x.kind === 'linear' ? niceTicks(x.min, x.max) : [];
  const barSeries = chart.series.filter(s => s.type === 'bar');
  let width: number = P.width, height: number = P.height;
  const m = P.margin;

  // The legend: the plots with titles, each a row
  const legend = chart.series.map((s, i) => ({ s, i })).filter(e => e.s.title)
    .map(e => ({ ...e, lines: wrapText(e.s.title, P.legendFontSize, P.width * P.sideLabelShare) }));
  const rowHeight = (lines: string[]) => Math.max(P.legendRow, lines.length * P.legendLineHeight);
  const legendHeight = legend.reduce((h, e) => h + rowHeight(e.lines), 0);
  const legendWidth = legend.length ? P.legendGap + P.legendMarker + P.legendTextGap + maxOf(legend.map(e => linesWidth(e.lines, P.legendFontSize))) : 0;

  const title = chart.title ? wrapText(chart.title, P.titleFontSize, width - 2 * m, true) : [];
  const top = m + (title.length ? title.length * P.titleLineHeight + P.titleGap : 0);
  const axisTitleBlock = (lines: string[]) => lines.length ? lines.length * P.axisTitleLineHeight + 2 * P.axisTitlePad : 0;
  const tickBand = P.tickLength + 2 * P.labelPad;

  // Labels along the category axis: the categories, or a numeric axis's ticks
  const rawCategoryLabels = x.kind === 'band' ? x.categories : xTicks.map(tickLabel);

  const ticksAlong = x.kind === 'band' ? n : xTicks.length;
  /** The ends' room `p` along an axis `length` long, widened where there
   *  are bars so a category's bars fit, as Mermaid widens it */
  const forBars = (p: number, length: number) => {
    const tickDistance = (length - 2 * p) / Math.max(1, ticksAlong);
    return barSeries.length && P.barShare * tickDistance > 2 * p ? Math.floor(P.barShare * tickDistance / 2) : p;
  };

  let plotX0: number, plotX1: number, plotY0: number, plotY1: number;
  let categoryLabels: string[][];
  let xTitle: string[], yTitle: string[];
  let pad: number;            // the category axis's ends kept in from the plot's
  let valuePad: number;       // the value axis's

  if (!horizontal) {
    // Room below for the x-axis, taken first as one line of labels, so
    // the y-axis title can be wrapped to the plot's height
    xTitle = x.title ? wrapText(x.title, P.axisTitleFontSize, width - 2 * m) : [];
    const baseBelow = tickBand + P.labelLineHeight + axisTitleBlock(xTitle);
    yTitle = chart.y.title ? wrapText(chart.y.title, P.axisTitleFontSize, Math.max(P.minPlot, height - top - m - baseBelow)) : [];
    const left = axisTitleBlock(yTitle) + maxOf(valueLabels.map(l => textWidth(l, P.labelFontSize)), 0) + tickBand;
    plotX0 = m + left;
    plotX1 = Math.max(plotX0 + P.minPlot, width - m - legendWidth);
    width = plotX1 + legendWidth + m;
    const plotW = plotX1 - plotX0;
    // Categories wrapped to the room between them, with the ends' room
    // taken from the widest label as written, then from the wrapped ones
    const widest = (labels: string[][]) => maxOf(labels.map(l => linesWidth(l, P.labelFontSize)), 0);
    pad = Math.min(widest(rawCategoryLabels.map(l => [l])) / 2, 0.2 * plotW);
    if (x.kind === 'band') {
      const ends = forBars(pad, plotW);
      const step = n > 1 ? (plotW - 2 * ends) / (n - 1) : plotW;
      // Each label in its room, the end ones inside the picture
      const room = Math.max(1, Math.min(step - P.labelPad, 2 * (ends + plotX0 - m), 2 * (ends + width - m - plotX1)) + 0.01);
      categoryLabels = x.categories.map(c => wrapText(c, P.labelFontSize, room));
      pad = Math.min(widest(categoryLabels) / 2, 0.2 * plotW);
    } else {
      categoryLabels = rawCategoryLabels.map(l => [l]);
    }
    const lines = maxOf(categoryLabels.map(l => l.length), 1);
    const below = tickBand + lines * P.labelLineHeight + axisTitleBlock(xTitle);
    plotY0 = top;
    plotY1 = Math.max(plotY0 + P.minPlot, plotY0 + legendHeight, height - m - below);
    height = plotY1 + below + m;
    valuePad = Math.min(P.labelLineHeight / 2, 0.2 * (plotY1 - plotY0));
  } else {
    // The value axis along the top: its title, its labels and ticks
    yTitle = chart.y.title ? wrapText(chart.y.title, P.axisTitleFontSize, width - 2 * m) : [];
    const above = axisTitleBlock(yTitle) + P.labelLineHeight + tickBand;
    plotY0 = top + above;
    categoryLabels = x.kind === 'band'
      ? x.categories.map(c => wrapText(c, P.labelFontSize, width * P.sideLabelShare))
      : rawCategoryLabels.map(l => [l]);
    const block = maxOf(categoryLabels.map(l => l.length), 1) * P.labelLineHeight;
    plotY1 = Math.max(plotY0 + P.minPlot, plotY0 + legendHeight, plotY0 + n * block, height - m);
    height = plotY1 + m;
    const plotH = plotY1 - plotY0;
    xTitle = x.title ? wrapText(x.title, P.axisTitleFontSize, plotH) : [];
    const left = axisTitleBlock(xTitle) + maxOf(categoryLabels.map(l => linesWidth(l, P.labelFontSize)), 0) + tickBand;
    plotX0 = m + left;
    plotX1 = Math.max(plotX0 + P.minPlot, width - m - legendWidth);
    width = plotX1 + legendWidth + m;
    pad = Math.min(block / 2, 0.2 * plotH);
    valuePad = Math.min(maxOf(valueLabels.map(l => textWidth(l, P.labelFontSize)), 0) / 2, 0.2 * (plotX1 - plotX0));
  }

  // The category axis: from its start (left, or top) to its end
  const [c0, c1] = horizontal ? [plotY0, plotY1] : [plotX0, plotX1];
  pad = forBars(pad, c1 - c0);
  const groupWidth = Math.min(2 * pad, (c1 - c0 - 2 * pad) / Math.max(1, ticksAlong)) * (1 - P.barGap);
  const along: (v: number) => number = x.kind === 'band'
    ? (i => n > 1 ? c0 + pad + i * (c1 - c0 - 2 * pad) / (n - 1) : (c0 + c1) / 2)
    // A numeric x-axis on the left runs bottom to top, as Mermaid's does
    : horizontal ? linearScale(x.min, x.max, c1 - pad, c0 + pad) : linearScale(x.min, x.max, c0 + pad, c1 - pad);
  const value = horizontal ? linearScale(vMin, vMax, plotX0 + valuePad, plotX1 - valuePad) : linearScale(vMin, vMax, plotY1 - valuePad, plotY0 + valuePad);
  const clampValue = (v: number) => horizontal ? Math.min(plotX1, Math.max(plotX0, v)) : Math.min(plotY1, Math.max(plotY0, v));
  /** A point's place, as (x, y) */
  const place = (a: number, v: number): [number, number] => horizontal ? [v, a] : [a, v];
  const drawn = (s: XYSeries) => s.points.filter(p => s.on === x.kind && (x.kind !== 'band' || p.x < n));

  const shapes: Shape[] = [];
  if (title.length) {
    const w = linesWidth(title, P.titleFontSize, true);
    const cx = Math.min(Math.max((plotX0 + plotX1) / 2, m + w / 2), width - m - w / 2);
    shapes.push(text(cx, m + title.length * P.titleLineHeight / 2, title, P.titleFontSize, P.titleLineHeight, 'middle', { bold: true }));
  }

  // Bars, side by side in their category, in the order written
  barSeries.forEach((s, j) => {
    const fill = colors[chart.series.indexOf(s) % colors.length];
    const w = groupWidth / barSeries.length;
    for (const p of drawn(s)) {
      const start = along(p.x) - groupWidth / 2 + j * w;
      const end = clampValue(value(p.value));
      const base = horizontal ? plotX0 : plotY1;
      const length = Math.abs(end - base);
      if (length < 1e-9) continue;
      shapes.push(horizontal
        ? { kind: 'rect', x: base, y: start, w: length, h: w, paint: { fill } }
        : { kind: 'rect', x: start, y: end, w, h: length, paint: { fill } });
    }
  });

  // Lines, and their points' labels
  const pointLabels: Shape[] = [];
  chart.series.forEach((s, i) => {
    if (s.type !== 'line') return;
    const stroke = colors[i % colors.length];
    const pts = drawn(s).map(p => ({ at: place(along(p.x), value(p.value)), label: p.label }));
    const inside = ([px, py]: readonly [number, number]) => px >= plotX0 - 1e-9 && px <= plotX1 + 1e-9 && py >= plotY0 - 1e-9 && py <= plotY1 + 1e-9;
    if (pts.length === 1) {
      if (inside(pts[0].at)) shapes.push({ kind: 'ellipse', cx: pts[0].at[0], cy: pts[0].at[1], rx: P.lineWidth * 1.5, ry: P.lineWidth * 1.5, paint: { fill: stroke } });
    } else {
      const d = clippedPath(pts.map(p => p.at), plotX0, plotY0, plotX1, plotY1);
      if (d) shapes.push({ kind: 'path', d, paint: { stroke, strokeWidth: P.lineWidth } });
    }
    for (const { at: [px, py], label } of pts) {
      if (!label || !inside([px, py])) continue;
      const w = textWidth(label, P.pointLabelFontSize);
      if (horizontal) {
        const right = px + P.pointLabelOffset + w <= plotX1;
        pointLabels.push(text(right ? px + P.pointLabelOffset : px - P.pointLabelOffset, py, [label], P.pointLabelFontSize, P.pointLabelLineHeight, right ? 'start' : 'end'));
      } else {
        const cx = Math.min(Math.max(px, plotX0 + w / 2), plotX1 - w / 2);
        pointLabels.push(text(cx, py - P.pointLabelOffset, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'middle'));
      }
    }
  });
  pushAll(shapes, pointLabels);

  // The legend, down the plot's middle
  let rowTop = (plotY0 + plotY1) / 2 - legendHeight / 2;
  const legendX = plotX1 + P.legendGap;
  for (const e of legend) {
    const h = rowHeight(e.lines), mid = rowTop + h / 2;
    const color = colors[e.i % colors.length];
    shapes.push(e.s.type === 'bar'
      ? { kind: 'rect', x: legendX, y: mid - P.legendMarker / 2, w: P.legendMarker, h: P.legendMarker, paint: { fill: color } }
      : { kind: 'line', x1: legendX, y1: mid, x2: legendX + P.legendMarker, y2: mid, paint: { stroke: color, strokeWidth: P.lineWidth } });
    shapes.push(text(legendX + P.legendMarker + P.legendTextGap, mid, e.lines, P.legendFontSize, P.legendLineHeight, 'start'));
    rowTop += h;
  }

  // The axes: lines, ticks, labels and titles
  const axis = { stroke: P.axisColor, strokeWidth: P.axisWidth };
  const tickAt = rawCategoryLabels.map((_, k) => along(x.kind === 'band' ? k : xTicks[k]));
  const valueAt = valueTicks.map(value);
  const labelHalf = P.labelLineHeight / 2;
  if (!horizontal) {
    shapes.push({ kind: 'line', x1: plotX0, y1: plotY1, x2: plotX1, y2: plotY1, paint: axis });
    const labelTop = plotY1 + P.tickLength + P.labelPad;
    tickAt.forEach((a, k) => {
      shapes.push({ kind: 'line', x1: a, y1: plotY1, x2: a, y2: plotY1 + P.tickLength, paint: axis });
      const lines = categoryLabels[k];
      shapes.push(text(a, labelTop + lines.length * labelHalf, lines, P.labelFontSize, P.labelLineHeight, 'middle'));
    });
    if (xTitle.length) {
      const h = xTitle.length * P.axisTitleLineHeight;
      shapes.push(text((plotX0 + plotX1) / 2, height - m - P.axisTitlePad - h / 2, xTitle, P.axisTitleFontSize, P.axisTitleLineHeight, 'middle'));
    }
    shapes.push({ kind: 'line', x1: plotX0, y1: plotY0, x2: plotX0, y2: plotY1, paint: axis });
    valueAt.forEach((v, k) => {
      shapes.push({ kind: 'line', x1: plotX0, y1: v, x2: plotX0 - P.tickLength, y2: v, paint: axis });
      shapes.push(text(plotX0 - P.tickLength - P.labelPad, v, [valueLabels[k]], P.labelFontSize, P.labelLineHeight, 'end'));
    });
    if (yTitle.length) {
      const h = yTitle.length * P.axisTitleLineHeight;
      shapes.push(text(m + P.axisTitlePad + h / 2, (plotY0 + plotY1) / 2, yTitle, P.axisTitleFontSize, P.axisTitleLineHeight, 'middle', { rotate: -90 }));
    }
  } else {
    shapes.push({ kind: 'line', x1: plotX0, y1: plotY0, x2: plotX0, y2: plotY1, paint: axis });
    tickAt.forEach((a, k) => {
      shapes.push({ kind: 'line', x1: plotX0, y1: a, x2: plotX0 - P.tickLength, y2: a, paint: axis });
      shapes.push(text(plotX0 - P.tickLength - P.labelPad, a, categoryLabels[k], P.labelFontSize, P.labelLineHeight, 'end'));
    });
    if (xTitle.length) {
      const h = xTitle.length * P.axisTitleLineHeight;
      shapes.push(text(m + P.axisTitlePad + h / 2, (plotY0 + plotY1) / 2, xTitle, P.axisTitleFontSize, P.axisTitleLineHeight, 'middle', { rotate: -90 }));
    }
    shapes.push({ kind: 'line', x1: plotX0, y1: plotY0, x2: plotX1, y2: plotY0, paint: axis });
    valueAt.forEach((v, k) => {
      shapes.push({ kind: 'line', x1: v, y1: plotY0, x2: v, y2: plotY0 - P.tickLength, paint: axis });
      shapes.push(text(v, plotY0 - P.tickLength - P.labelPad - labelHalf, [valueLabels[k]], P.labelFontSize, P.labelLineHeight, 'middle'));
    });
    if (yTitle.length) {
      const h = yTitle.length * P.axisTitleLineHeight;
      shapes.push(text((plotX0 + plotX1) / 2, top + P.axisTitlePad + h / 2, yTitle, P.axisTitleFontSize, P.axisTitleLineHeight, 'middle'));
    }
  }

  return { width, height, background: THEME.background, shapes };
}
