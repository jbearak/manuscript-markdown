// An XY chart laid out as Mermaid lays one out. The picture is a fixed size
// (theme.ts), the plot taking what the title above, the axes and the legend
// right of it leave. Upright, the categories (or the numeric x range) run
// left to right along the bottom and values up the left; horizontal, the
// categories run top to bottom down the left and values left to right along
// the top. The axis on the left has its title turned a quarter turn,
// reading bottom to top.
//
// As in Mermaid: each axis line runs the plot's length, ticks out from it,
// labels beyond them and the title beyond those. A numeric axis's ticks
// fall at nice values inside its range (axis.ts), and its ends are kept in
// from the plot's by half a label, so the end labels sit inside the plot's
// span. Categories are spread evenly from one end of their axis to the
// other, kept in from the plot's ends by half the widest label (at most a
// fifth of the plot), or more where there are bars, so a category's bars
// fit; a lone category sits in the middle. Plots are drawn in the order
// written, each over those before: every bar plot's bars stand at their
// category, all the same width, so a later plot's bars cover an earlier
// one's. Bars rise from the plot's edge, not from zero, so the lowest value
// of a range gives a short bar, not none. Lines join their points straight.
// A plot's color is the categorical palette's, by its place among all
// plots, bars and lines alike; the legend, right of the plot, lists the
// plots with titles.
//
// Unlike Mermaid, an axis's labels never overlap each other: category labels wrap to the
// room between them, all turn a quarter turn where a word is still too wide
// (as Mermaid's labelRotation turns them), and only every so many are shown
// where even turned ones can't stand apart; a numeric axis takes fewer than
// Mermaid's ten ticks where their labels wouldn't fit; a horizontal chart
// grows taller to fit its categories. Also: values outside a given range
// are cut off at the plot's edge, not drawn over the axes; a line of one
// point is a dot; a point's label is in the text color, and kept inside the
// plot (unless wider than it), beside or below its point where there's no
// room above it.

import { maxOf } from '../arrays';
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
  const hasBars = chart.series.some(s => s.type === 'bar');
  let width: number = P.width, height: number = P.height;
  const m = P.margin;
  const lh = P.labelLineHeight;
  const labelWidth = (l: string) => textWidth(l, P.labelFontSize);
  const widest = (labels: readonly string[][]) => maxOf(labels.map(l => linesWidth(l, P.labelFontSize)), 0);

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

  /** The ends' room `p` along an axis `length` long with `count` ticks,
   *  widened where there are bars so a category's bars fit, as Mermaid
   *  widens it */
  const forBars = (p: number, length: number, count: number) => {
    const tickDistance = (length - 2 * p) / Math.max(1, count);
    return hasBars && P.barShare * tickDistance > 2 * p ? Math.floor(P.barShare * tickDistance / 2) : p;
  };
  /** A numeric axis's ticks from lo to hi: the most, up to Mermaid's ten,
   *  whose labels, `extent` px along the axis, stand apart over the
   *  length `usable` gives for them; one where none do */
  const fittingTicks = (lo: number, hi: number, extent: (label: string) => number, usable: (labels: string[], count: number) => number): number[] => {
    let ticks: number[] = [];
    for (let count = 10; count >= 1; count--) {
      ticks = niceTicks(lo, hi, count);
      if (ticks.length < 2) return ticks;
      const labels = ticks.map(tickLabel);
      const spacing = Math.abs(ticks[1] / 2 - ticks[0] / 2) / Math.abs(hi / 2 - lo / 2) * usable(labels, ticks.length);
      if (spacing >= maxOf(labels.map(extent), 0) + P.labelPad) return ticks;
    }
    return ticks.slice(0, 1);
  };

  let plotX0: number, plotX1: number, plotY0: number, plotY1: number;
  let xTicks: number[] = [];
  let valueTicks: number[];
  let categoryLabels: string[][];
  let xTitle: string[], yTitle: string[];
  let pad: number;            // the category axis's ends kept in from the plot's
  let valuePad: number;       // the value axis's
  // Category labels turned a quarter turn, and which of them are shown
  let turned = false, labelEvery = 1;

  // Bars are as wide as Mermaid's ten ticks of a numeric x-axis make
  // them, however few of those are labelled
  const barTicks = x.kind === 'band' ? n : niceTicks(x.min, x.max).length;

  if (!horizontal) {
    // The y-axis title wrapped to the plot's height, first taken as all
    // but one line of labels below, then as it comes out, as turned or
    // wrapped labels take more room, until its lines fit
    xTitle = x.title ? wrapText(x.title, P.axisTitleFontSize, width - 2 * m) : [];
    const baseBelow = tickBand + lh + axisTitleBlock(xTitle);
    const [startWidth, startHeight] = [width, height];
    let wrapTo = Math.max(P.minPlot, height - top - m - baseBelow);
    for (let pass = 0; ; pass++) {
      [width, height, turned, labelEvery] = [startWidth, startHeight, false, 1];
      yTitle = chart.y.title ? wrapText(chart.y.title, P.axisTitleFontSize, wrapTo) : [];
      // As wide as the widest of Mermaid's ten ticks' labels, the most shown
      const left = axisTitleBlock(yTitle) + maxOf(niceTicks(vMin, vMax).map(t => labelWidth(tickLabel(t))), 0) + tickBand;
      plotX0 = m + left;
      plotX1 = Math.max(plotX0 + P.minPlot, width - m - legendWidth);
      width = plotX1 + legendWidth + m;
      const plotW = plotX1 - plotX0;
      if (x.kind === 'band') {
        // Categories wrapped to the room between them, the end ones inside
        // the picture; where a word is still too wide, all turned a quarter
        // turn, as Mermaid's labelRotation turns them, and where even those
        // can't stand apart, every so many shown
        const ends = forBars(Math.min(widest(x.categories.map(c => [c])) / 2, 0.2 * plotW), plotW, n);
        const step = n > 1 ? (plotW - 2 * ends) / (n - 1) : plotW;
        const room = Math.max(1, Math.min(step - P.labelPad, 2 * (ends + plotX0 - m), 2 * (ends + width - m - plotX1)) + 0.01);
        const level = x.categories.map(c => wrapText(c, P.labelFontSize, room));
        if (widest(level) <= room) {
          categoryLabels = level;
          pad = Math.min(widest(level) / 2, 0.2 * plotW);
        } else {
          turned = true;
          categoryLabels = x.categories.map(c => wrapText(c, P.labelFontSize, P.height * P.turnedLabelShare));
          const thick = maxOf(categoryLabels.map(l => l.length), 1) * lh;
          pad = Math.min(thick / 2, 0.2 * plotW);
          const end = forBars(pad, plotW, n);
          const finalStep = n > 1 ? (plotW - 2 * end) / (n - 1) : plotW;
          labelEvery = Math.max(1, Math.ceil((thick + P.labelPad) / finalStep));
        }
      } else {
        const padFor = (labels: string[]) => Math.min(maxOf(labels.map(labelWidth), 0) / 2, 0.2 * plotW);
        xTicks = fittingTicks(x.min, x.max, labelWidth, labels => plotW - 2 * forBars(padFor(labels), plotW, barTicks));
        categoryLabels = xTicks.map(t => [tickLabel(t)]);
        pad = padFor(xTicks.map(tickLabel));
      }
      const labelsBelow = turned ? widest(categoryLabels) : maxOf(categoryLabels.map(l => l.length), 1) * lh;
      const below = tickBand + labelsBelow + axisTitleBlock(xTitle);
      plotY0 = top;
      const natural = Math.max(P.minPlot, legendHeight, height - m - below - plotY0);
      const titleLength = linesWidth(yTitle, P.axisTitleFontSize);
      if (titleLength > natural + 0.01 && pass < 3) { wrapTo = natural; continue; }
      // A word of the title longer than the plot is high: the plot grows to it
      plotY1 = plotY0 + Math.max(natural, titleLength);
      height = plotY1 + below + m;
      break;
    }
    valuePad = Math.min(lh / 2, 0.2 * (plotY1 - plotY0));
    const plotH = plotY1 - plotY0;
    valueTicks = fittingTicks(vMin, vMax, () => lh, () => plotH - 2 * valuePad);
  } else {
    // The value axis along the top: its title, its labels and ticks
    yTitle = chart.y.title ? wrapText(chart.y.title, P.axisTitleFontSize, width - 2 * m) : [];
    const above = axisTitleBlock(yTitle) + lh + tickBand;
    plotY0 = top + above;
    plotY1 = Math.max(plotY0 + P.minPlot, plotY0 + legendHeight, height - m);
    if (x.kind === 'band') {
      categoryLabels = x.categories.map(c => wrapText(c, P.labelFontSize, width * P.sideLabelShare));
      // Tall enough that the categories' labels stand apart, with the
      // ends widened for bars
      const block = maxOf(categoryLabels.map(l => l.length), 1) * lh;
      const need = block + 2;
      const stepFor = (h: number) => n > 1 ? (h - 2 * forBars(Math.min(block / 2, 0.2 * h), h, n)) / (n - 1) : Infinity;
      let h = Math.max(plotY1 - plotY0, n * need);
      for (let i = 0; i < 30 && stepFor(h) < need; i++) h = Math.max(h + 1, h * need / stepFor(h));
      plotY1 = plotY0 + h;
    } else {
      const plotH = plotY1 - plotY0;
      const base = Math.min(lh / 2, 0.2 * plotH);
      xTicks = fittingTicks(x.min, x.max, () => lh, () => plotH - 2 * forBars(base, plotH, barTicks));
      categoryLabels = xTicks.map(t => [tickLabel(t)]);
    }
    xTitle = x.title ? wrapText(x.title, P.axisTitleFontSize, plotY1 - plotY0) : [];
    // A word of the title longer than the plot is high: the plot grows to it
    plotY1 = Math.max(plotY1, plotY0 + linesWidth(xTitle, P.axisTitleFontSize));
    height = plotY1 + m;
    const plotH = plotY1 - plotY0;
    pad = Math.min((x.kind === 'band' ? maxOf(categoryLabels.map(l => l.length), 1) : 1) * lh / 2, 0.2 * plotH);
    const left = axisTitleBlock(xTitle) + widest(categoryLabels) + tickBand;
    plotX0 = m + left;
    plotX1 = Math.max(plotX0 + P.minPlot, width - m - legendWidth);
    width = plotX1 + legendWidth + m;
    const plotW = plotX1 - plotX0;
    const padFor = (labels: string[]) => Math.min(maxOf(labels.map(labelWidth), 0) / 2, 0.2 * plotW);
    valueTicks = fittingTicks(vMin, vMax, labelWidth, labels => plotW - 2 * padFor(labels));
    valuePad = padFor(valueTicks.map(tickLabel));
  }
  const valueLabels = valueTicks.map(tickLabel);

  // The category axis: from its start (left, or top) to its end
  const [c0, c1] = horizontal ? [plotY0, plotY1] : [plotX0, plotX1];
  pad = forBars(pad, c1 - c0, barTicks);
  let barWidth = Math.min(2 * pad, (c1 - c0 - 2 * pad) / Math.max(1, barTicks)) * (1 - P.barGap);
  const along: (v: number) => number = x.kind === 'band'
    ? (i => n > 1 ? c0 + pad + i * (c1 - c0 - 2 * pad) / (n - 1) : (c0 + c1) / 2)
    // A numeric x-axis on the left runs bottom to top, as Mermaid's does
    : horizontal ? linearScale(x.min, x.max, c1 - pad, c0 + pad) : linearScale(x.min, x.max, c0 + pad, c1 - pad);
  const value = horizontal ? linearScale(vMin, vMax, plotX0 + valuePad, plotX1 - valuePad) : linearScale(vMin, vMax, plotY1 - valuePad, plotY0 + valuePad);
  const clampValue = (v: number) => horizontal ? Math.min(plotX1, Math.max(plotX0, v)) : Math.min(plotY1, Math.max(plotY0, v));
  /** A point's place, as (x, y) */
  const place = (a: number, v: number): [number, number] => horizontal ? [v, a] : [a, v];
  const drawn = (s: XYSeries) => s.points.filter(p => s.on === x.kind && (x.kind !== 'band' || p.x < n));
  // On a numeric axis, no wider than a plot's bars are apart, so they
  // don't run into each other where it has more values than ticks
  if (x.kind === 'linear') {
    for (const sr of chart.series) {
      if (sr.type !== 'bar') continue;
      const at = drawn(sr).map(p => along(p.x));
      for (let i = 1; i < at.length; i++) {
        // Points at one place (an axis of one value) are drawn over each other, at full width
        const gap = Math.abs(at[i] - at[i - 1]);
        if (gap > 1e-9) barWidth = Math.min(barWidth, gap * (1 - P.barGap));
      }
    }
  }

  const shapes: Shape[] = [];
  if (title.length) {
    const w = linesWidth(title, P.titleFontSize, true);
    const cx = Math.min(Math.max((plotX0 + plotX1) / 2, m + w / 2), width - m - w / 2);
    shapes.push(text(cx, m + title.length * P.titleLineHeight / 2, title, P.titleFontSize, P.titleLineHeight, 'middle', { bold: true }));
  }

  // The plots in the order written, each over those before it: a bar
  // plot's bars at its category, the same width for every plot, as
  // Mermaid draws them; a line and its points' labels
  const inside = ([px, py]: readonly [number, number]) => px >= plotX0 - 1e-9 && px <= plotX1 + 1e-9 && py >= plotY0 - 1e-9 && py <= plotY1 + 1e-9;
  chart.series.forEach((s, i) => {
    const color = colors[i % colors.length];
    if (s.type === 'bar') {
      for (const p of drawn(s)) {
        const start = along(p.x) - barWidth / 2;
        const end = clampValue(value(p.value));
        const base = horizontal ? plotX0 : plotY1;
        const length = Math.abs(end - base);
        if (length < 1e-9) continue;
        // Cut off at the plot's ends along the axis too, where a numeric
        // x-axis given after a plot leaves some of its values outside
        const from = Math.max(start, horizontal ? plotY0 : plotX0), to = Math.min(start + barWidth, horizontal ? plotY1 : plotX1);
        if (to - from < 1e-9) continue;
        shapes.push(horizontal
          ? { kind: 'rect', x: base, y: from, w: length, h: to - from, paint: { fill: color } }
          : { kind: 'rect', x: from, y: end, w: to - from, h: length, paint: { fill: color } });
      }
      return;
    }
    const pts = drawn(s).map(p => ({ at: place(along(p.x), value(p.value)), label: p.label }));
    if (pts.length === 1) {
      if (inside(pts[0].at)) shapes.push({ kind: 'ellipse', cx: pts[0].at[0], cy: pts[0].at[1], rx: P.lineWidth * 1.5, ry: P.lineWidth * 1.5, paint: { fill: color } });
    } else {
      const d = clippedPath(pts.map(p => p.at), plotX0, plotY0, plotX1, plotY1);
      if (d) shapes.push({ kind: 'path', d, paint: { stroke: color, strokeWidth: P.lineWidth } });
    }
    for (const { at: [px, py], label } of pts) {
      if (!label || !inside([px, py])) continue;
      const w = textWidth(label, P.pointLabelFontSize);
      if (horizontal) {
        if (px + P.pointLabelOffset + w <= plotX1) shapes.push(text(px + P.pointLabelOffset, py, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'start'));
        else if (px - P.pointLabelOffset - w >= plotX0) shapes.push(text(px - P.pointLabelOffset, py, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'end'));
        else {
          // Above or below a point with room on neither side, inside the plot
          const cx = Math.min(Math.max(px, plotX0 + w / 2), plotX1 - w / 2);
          const above = py - P.pointLabelOffset - P.pointLabelLineHeight / 2 >= plotY0;
          shapes.push(text(cx, above ? py - P.pointLabelOffset : py + P.pointLabelOffset, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'middle'));
        }
      } else {
        if (py - P.pointLabelOffset - P.pointLabelLineHeight / 2 >= plotY0) {
          const cx = Math.min(Math.max(px, plotX0 + w / 2), plotX1 - w / 2);
          shapes.push(text(cx, py - P.pointLabelOffset, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'middle'));
        } else {
          // Beside a point too near the plot's top for a label above it,
          // or below it where neither side has room
          const cy = Math.max(py, plotY0 + P.pointLabelLineHeight / 2);
          if (px + P.pointLabelOffset + w <= plotX1) shapes.push(text(px + P.pointLabelOffset, cy, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'start'));
          else if (px - P.pointLabelOffset - w >= plotX0) shapes.push(text(px - P.pointLabelOffset, cy, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'end'));
          else {
            const cx = Math.min(Math.max(px, plotX0 + w / 2), plotX1 - w / 2);
            shapes.push(text(cx, py + P.pointLabelOffset, [label], P.pointLabelFontSize, P.pointLabelLineHeight, 'middle'));
          }
        }
      }
    }
  });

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
  const tickAt = categoryLabels.map((_, k) => along(x.kind === 'band' ? k : xTicks[k]));
  const valueAt = valueTicks.map(value);
  const labelHalf = P.labelLineHeight / 2;
  if (!horizontal) {
    shapes.push({ kind: 'line', x1: plotX0, y1: plotY1, x2: plotX1, y2: plotY1, paint: axis });
    const labelTop = plotY1 + P.tickLength + P.labelPad;
    tickAt.forEach((a, k) => {
      shapes.push({ kind: 'line', x1: a, y1: plotY1, x2: a, y2: plotY1 + P.tickLength, paint: axis });
      const lines = categoryLabels[k];
      if (k % labelEvery) return;
      // A turned label hangs down from below its tick, ending there
      shapes.push(turned
        ? text(a, labelTop, lines, P.labelFontSize, P.labelLineHeight, 'end', { rotate: -90 })
        : text(a, labelTop + lines.length * labelHalf, lines, P.labelFontSize, P.labelLineHeight, 'middle'));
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
