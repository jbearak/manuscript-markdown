// A Gantt chart laid out and drawn as a scene, as Mermaid lays one out: a
// band across the width for each row, its color alternating by section,
// with the section's name in a column at the left as wide as the names
// (wrapped past a limit); time running left to right over the rest, with
// a grid line at each tick and the date under the axis (and over the
// chart with topAxis); excluded days shaded; each task's bar on its row,
// colored for done, active and critical, its name inside where it fits,
// else right of it, else left; a milestone as a diamond at its start and
// half its duration; a vert as a line across the rows with its name under
// the axis; and a line at the current time. The drawing is a fixed width
// (see THEME.gantt.width); its height grows with the rows.

import { maxOf } from '../arrays';
import { parseColor, parseStyle } from './common';
import { DAY_MS, startOfDay } from './gantt-dates';
import { excludedDays, type GanttChart, type GanttTask } from './gantt-parse';
import type { Paint, Scene, Shape } from './scene';
import { ellipsize, linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';
import { formatTime, intervalTicks, timeTicks } from './time-scale';

const G = THEME.gantt;

/** Excluded days are shaded where the chart spans less than this, as
 *  Mermaid skips them past five years */
const SHADE_SPAN = 6 * 365 * DAY_MS;

/** A bar's paint and the color of its name inside it */
function taskLook(t: GanttTask): { paint: Paint; text: string } {
  const [fill, stroke, text] = t.active ? [G.activeFill, t.crit ? G.critStroke : G.activeStroke, G.darkTextColor]
    : t.done ? [G.doneFill, t.crit ? G.critStroke : G.doneStroke, G.darkTextColor]
      : t.crit ? [G.critFill, G.critStroke, G.taskTextColor]
        : [G.taskFill, G.taskStroke, G.taskTextColor];
  return { paint: { fill, stroke, strokeWidth: G.barStrokeWidth }, text };
}

/** The today marker's paint: todayMarker's style over the default, an
 *  opacity drawn as the color shows on white; none where it shows nothing
 *  (no stroke, no width, or no opacity) */
function todayPaint(style: string): Paint | undefined {
  const s = parseStyle(style);
  if (s.stroke === 'none' || s.strokeWidth === 0) return undefined;
  let stroke = s.stroke ?? G.todayColor;
  // CSS's last declaration wins, its name read in any case
  const opacity = [...style.matchAll(/(?:^|[;,])\s*opacity\s*:\s*([\d.]+)/gi)].pop();
  if (opacity) {
    const a = Math.max(0, Math.min(1, Number(opacity[1])));
    if (!(a > 0)) return undefined;
    const rgb = parseColor(stroke) ?? G.todayColor;
    stroke = '#' + [1, 3, 5].map(i => Math.round(parseInt(rgb.slice(i, i + 2), 16) * a + 255 * (1 - a)).toString(16).padStart(2, '0')).join('');
  }
  return { stroke, strokeWidth: s.strokeWidth ?? G.todayWidth, ...(s.dash ? { dash: s.dash } : {}) };
}

/** `line` in pieces no wider than `max`, broken between characters where
 *  it's one word wider than that (as a name in a script without spaces) */
function breakWord(line: string, size: number, max: number): string[] {
  if (textWidth(line, size) <= max) return [line];
  const out: string[] = [];
  let current = '';
  for (const ch of line) {
    if (current && textWidth(current + ch, size) > max) { out.push(current); current = ''; }
    current += ch;
  }
  out.push(current);
  return out;
}

export function renderGantt(chart: GanttChart): Scene {
  const W = G.width;
  const tasks = chart.tasks;
  const plain = tasks.filter(t => !t.vert);
  const rows = maxOf(plain.map(t => t.row), -1) + 1;

  // The time domain, earliest start to latest end, as Mermaid's scale has
  let d0 = Infinity, d1 = -Infinity;
  for (const t of tasks) { d0 = Math.min(d0, t.start); d1 = Math.max(d1, t.end); }
  if (d1 < d0) d1 = d0;

  // Rows in groups of a section, each group's band one color
  const rowSection: number[] = [];
  for (const t of plain) rowSection[t.row] = t.section;
  const groups: Array<{ section: number; from: number; to: number }> = [];
  for (let r = 0; r < rows; r++) {
    const last = groups[groups.length - 1];
    if (last && last.section === rowSection[r]) last.to = r + 1;
    else groups.push({ section: rowSection[r] ?? -1, from: r, to: r + 1 });
  }
  const labels = groups.map(g => {
    const name = g.section >= 0 ? chart.sections[g.section] : '';
    const max = G.sectionMaxWidth - 2 * G.sectionPadX;
    return name.trim() ? wrapText(name, G.sectionFontSize, max).flatMap(l => breakWord(l, G.sectionFontSize, max)) : [];
  });
  const labelWidth = maxOf(labels.map(l => linesWidth(l, G.sectionFontSize)), 0);
  const labelColumn = labelWidth > 0 ? labelWidth + 2 * G.sectionPadX : 0;
  const axisFormat = chart.axisFormat ?? (chart.dateFormat === 'D' ? '%d' : '%Y-%m-%d');

  // Ticks: at the tickInterval, or where d3's time scale puts them, as
  // many (up to its ten) as leave each date room beside the next
  let ticks: number[] = [], tickLabels: string[] = [], plotLeft = 0, plotRight = W, widest = 0, closest = Infinity;
  const given = chart.tickInterval && intervalTicks(d0, d1, chart.tickInterval.every, chart.tickInterval.unit, chart.weekday);
  for (let count = 10; count >= 1; count--) {
    ticks = given || timeTicks(d0, d1, count);
    tickLabels = ticks.map(t => formatTime(t, axisFormat));
    widest = maxOf(tickLabels.map(l => textWidth(l, G.axisFontSize)), 0);
    const tickHalf = Math.min(100, widest / 2);
    plotLeft = Math.max(labelColumn, G.margin + tickHalf, 16);
    plotRight = W - Math.max(G.margin + tickHalf, 16);
    const room = d1 > d0 ? (plotRight - plotLeft) / (d1 - d0) : 0;
    closest = ticks.slice(1).reduce((least, t, i) => Math.min(least, (t - ticks[i]) * room), Infinity);
    if (given || closest >= widest + 8) break;
  }
  // A given interval's grid lines all drawn, but only every labelStep-th
  // date, so they don't run into each other
  const labelStep = closest >= widest + 8 ? 1 : Math.ceil((widest + 8) / closest);
  const x = (t: number): number => plotLeft + Math.round(d1 > d0 ? (t - d0) / (d1 - d0) * (plotRight - plotLeft) : (plotRight - plotLeft) / 2);
  // Down the page: the title, the top axis's dates, the rows, the axis
  // and its dates, and verts' names
  let y = G.margin;
  const title = chart.title ? wrapText(chart.title, G.titleFontSize, W - 2 * G.margin, true, true) : [];
  const titleY = y + title.length * G.titleLineHeight / 2;
  if (title.length) y += title.length * G.titleLineHeight + G.titleGap;
  const topLabelY = y + G.axisLineHeight / 2;
  if (chart.topAxis) y += G.axisLineHeight + G.axisGap;
  const gridTop = y;
  const rowsTop = gridTop + G.rowsGap;
  // Each row's top, and the rows' bottom last: a section's rows taller
  // where its wrapped name needs the room
  const rowTop: number[] = [rowsTop];
  groups.forEach((g, k) => {
    const height = Math.max(G.rowHeight, (labels[k].length * G.sectionLineHeight + 6) / (g.to - g.from));
    for (let r = g.from; r < g.to; r++) rowTop[r + 1] = rowTop[r] + height;
  });
  const axisY = rowTop[rows] + 4;
  const labelY = axisY + G.axisGap + G.axisLineHeight / 2;
  const bottomLabels = axisY + G.axisGap + G.axisLineHeight;
  let bottom = bottomLabels;
  const verts = tasks.filter(t => t.vert);
  const vertLabelY = bottom + 4 + G.vertLineHeight / 2;
  if (verts.length) bottom += 4 + G.vertLineHeight;
  const height = bottom + G.margin;

  const shapes: Shape[] = [];
  const text = (tx: number, ty: number, lines: readonly string[], size: number, lineHeight: number, color: string, anchor: 'start' | 'middle' | 'end', extra: { bold?: boolean; italic?: boolean } = {}) =>
    shapes.push({ kind: 'text', x: tx, y: ty, lines, size, lineHeight, color, anchor, ...extra });

  // Bands
  groups.forEach((g, k) => {
    for (let r = g.from; r < g.to; r++) {
      shapes.push({ kind: 'rect', x: 0, y: rowTop[r], w: W, h: rowTop[r + 1] - rowTop[r], paint: { fill: G.sectionFills[k % G.sectionFills.length] } });
    }
  });

  // Excluded days, a day at a time from the domain's start, as Mermaid
  if ((chart.excludes.length || chart.includes.length) && d1 - d0 < SHADE_SPAN) {
    const isExcluded = excludedDays(chart);
    let from: number | undefined, to = 0;
    const shade = () => {
      if (from === undefined) return;
      const a = Math.max(plotLeft, x(startOfDay(from))), b = Math.min(plotRight, x(startOfDay(to) + DAY_MS - 1));
      if (b > a) shapes.push({ kind: 'rect', x: a, y: gridTop, w: b - a, h: axisY - gridTop, paint: { fill: G.excludeFill } });
      from = undefined;
    };
    for (let d = d0; d <= d1; d += DAY_MS) {
      if (isExcluded(d)) { from ??= d; to = d; } else shade();
    }
    shade();
  }

  // Grid lines at the ticks
  const tickXs = ticks.map(x);
  for (const tx of tickXs) {
    if (tx < plotLeft - 0.5 || tx > plotRight + 0.5) continue;
    shapes.push({ kind: 'line', x1: tx, y1: gridTop, x2: tx, y2: axisY, paint: { stroke: G.gridColor, strokeWidth: G.gridWidth } });
  }

  // Tasks, earliest first; then their names, over every bar
  const half = G.barHeight * G.milestoneScale * Math.SQRT2 / 2;
  const placed = [...plain].sort((a, b) => a.start - b.start).map(t => {
    const look = taskLook(t);
    const top = (rowTop[t.row] + rowTop[t.row + 1] - G.barHeight) / 2;
    const cy = top + G.barHeight / 2;
    let startX = x(t.start), endX = x(t.renderEnd ?? t.end), x0 = startX, x1 = endX;
    if (t.milestone) {
      const cx = x(t.start) + (x(t.end) - x(t.start)) / 2;
      shapes.push({ kind: 'polygon', points: [[cx, cy - half], [cx + half, cy], [cx, cy + half], [cx - half, cy]], paint: look.paint });
      startX = cx - G.barHeight / 2;
      endX = cx + G.barHeight / 2;
      x0 = cx - half;
      x1 = cx + half;
    } else {
      shapes.push({ kind: 'rect', x: startX, y: top, w: Math.max(0, endX - startX), h: G.barHeight, r: G.barRadius, paint: look.paint });
    }
    return { t, look, cy, startX, endX, x0, x1 };
  });
  /** Whether a name from a to b on `row` is clear of the bars there but `self`'s */
  const clear = (row: number, a: number, b: number, self: typeof placed[number]) =>
    placed.every(p => p === self || p.t.row !== row || p.x1 <= a || p.x0 >= b);
  for (const p of placed) {
    const { t, look, cy, startX, endX } = p;
    // Cut short where wider than the picture, which it's drawn in
    const name = ellipsize(t.name, G.fontSize, W - 4);
    const tw = textWidth(name, G.fontSize);
    const style = t.milestone ? { italic: true } : {};
    const right = endX + G.textGap, left = startX - G.textGap;
    const rightFits = right + tw <= W - 2, leftFits = left - tw >= Math.max(2, labelColumn);
    if (tw + 2 * G.textPad <= endX - startX) text((startX + endX) / 2, cy, [name], G.fontSize, G.lineHeight, look.text, 'middle', style);
    else if (rightFits && clear(t.row, right, right + tw, p)) text(right, cy, [name], G.fontSize, G.lineHeight, G.outsideTextColor, 'start', style);
    else if (leftFits && clear(t.row, left - tw, left, p)) text(left, cy, [name], G.fontSize, G.lineHeight, G.outsideTextColor, 'end', style);
    else if (rightFits || left - tw < 2) text(Math.min(right, W - 2 - tw), cy, [name], G.fontSize, G.lineHeight, G.outsideTextColor, 'start', style);
    else text(left, cy, [name], G.fontSize, G.lineHeight, G.outsideTextColor, 'end', style);
  }

  // Verts: a line across the rows to its name under the axis
  for (const t of verts) {
    const vx = x(t.start);
    // Across the rows, and on under the axis's dates to its name
    shapes.push({ kind: 'rect', x: vx - G.vertWidth / 2, y: gridTop, w: G.vertWidth, h: axisY - gridTop, paint: { fill: G.vertColor } });
    shapes.push({ kind: 'rect', x: vx - G.vertWidth / 2, y: bottomLabels, w: G.vertWidth, h: vertLabelY - G.vertLineHeight / 2 - bottomLabels, paint: { fill: G.vertColor } });
    const name = ellipsize(t.name, G.vertFontSize, W - 4);
    const tw = textWidth(name, G.vertFontSize);
    text(Math.min(Math.max(vx, tw / 2 + 2), W - tw / 2 - 2), vertLabelY, [name], G.vertFontSize, G.vertLineHeight, G.vertColor, 'middle');
  }

  // Section names
  groups.forEach((g, k) => {
    if (labels[k].length) text(G.sectionPadX, (rowTop[g.from] + rowTop[g.to]) / 2, labels[k], G.sectionFontSize, G.sectionLineHeight, G.sectionTextColor, 'start');
  });

  // The axis's dates
  tickXs.forEach((tx, i) => {
    if (tx < plotLeft - 0.5 || tx > plotRight + 0.5 || i % labelStep !== 0) return;
    text(tx, labelY, [tickLabels[i]], G.axisFontSize, G.axisLineHeight, G.axisTextColor, 'middle');
    if (chart.topAxis) text(tx, topLabelY, [tickLabels[i]], G.axisFontSize, G.axisLineHeight, G.axisTextColor, 'middle');
  });

  // Now, where it's in the chart
  if (chart.todayMarker !== 'off' && chart.now >= d0 && chart.now <= d1) {
    const nx = x(chart.now), paint = todayPaint(chart.todayMarker);
    if (paint) shapes.push({ kind: 'line', x1: nx, y1: gridTop - 4, x2: nx, y2: axisY + 4, paint });
  }

  if (title.length) text(W / 2, titleY, title, G.titleFontSize, G.titleLineHeight, G.sectionTextColor, 'middle', { bold: true });

  return { width: W, height, background: THEME.background, shapes };
}
