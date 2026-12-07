// A radar chart laid out as Mermaid lays one out: the axes spokes from the
// center, the first straight up and the rest clockwise, evenly apart, each
// as long as the radius (half the smaller of width and height) times
// axisScaleFactor; its label out at axisLabelFactor of the radius, anchored
// away from the center (start on the right, end on the left, centered at
// top and bottom; hanging below the center, sitting above it). `ticks`
// rings, circles or polygons with a corner on each axis, evenly out to the
// radius. A curve's value on an axis lies its share of the way from min to
// max out along it, clipped to them; max is the largest value of all
// curves where none is given. Curves are closed: round through their
// points (Catmull-Rom with curveTension, as cubic Béziers) on circles,
// straight on polygons. A curve whose number of values isn't the number
// of axes isn't drawn, though the legend lists it. A curve's color is the
// categorical palette's, by its place. The legend is at the top right,
// the title above all, centered on the chart.
//
// Mermaid's rings and curves are see-through, which our SVG can't be: a
// ring's fill is what its stacked see-through layers show on white (so
// the middle is darkest, as Mermaid's is), a curve's fill is its color at
// curveOpacity on white; every curve's fill goes under every curve's line,
// and the rings' lines and the axes are drawn over the fills, so one curve
// never hides another's outline or the scale.
//
// Unlike Mermaid, nothing is cut off or drawn over: the picture grows to
// take the labels, legend and title, the config's margins being the least
// room round the chart's square; the legend moves right of whatever of the
// chart is level with it; long labels and legend names wrap; the outer
// ring is at the radius however many ticks there are.

import { maxOf } from '../arrays';
import { mixColor } from './common';
import { fitShapes, shapesBounds } from './drawing';
import type { RadarChart } from './radar-parse';
import { num, type Paint, type Scene, type Shape } from './scene';
import { wrapText } from './text-metrics';
import { THEME } from './theme';

const P = THEME.radar;

type Text = Extract<Shape, { kind: 'text' }>;
type Point = readonly [number, number];

/** The closed Catmull-Rom curve through `pts`, its handles `tension` of
 *  the way between each point's neighbours, as Mermaid draws it */
function closedRoundCurve(pts: readonly Point[], tension: number): string {
  const n = pts.length;
  const at = (p: Point) => num(p[0]) + ' ' + num(p[1]);
  let d = 'M' + at(pts[0]);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    const c1: Point = [p1[0] + (p2[0] - p0[0]) * tension, p1[1] + (p2[1] - p0[1]) * tension];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) * tension, p2[1] - (p3[1] - p1[1]) * tension];
    d += ' C' + at(c1) + ' ' + at(c2) + ' ' + at(p2);
  }
  return d + ' Z';
}

const text = (x: number, y: number, lines: string[], size: number, lineHeight: number, anchor: Text['anchor'], bold = false): Text =>
  ({ kind: 'text', x, y, lines, size, lineHeight, anchor, color: P.textColor, ...(bold ? { bold } : {}) });

/** Drawn about the chart's center at (0, 0), then moved into the picture */
export function renderRadar(chart: RadarChart): Scene {
  const cfg = chart.config;
  const colors = THEME.categorical;
  const n = chart.axes.length;
  const R = Math.min(cfg.width, cfg.height) / 2;
  const angle = (i: number) => 2 * Math.PI * i / n - Math.PI / 2;
  const onAxis = (i: number, r: number): Point => [r * Math.cos(angle(i)), r * Math.sin(angle(i))];

  const min = chart.min;
  // Where none is given, the largest value, as Mermaid has it, even below
  // min (each value is then clipped to the rim); min where there are none
  const values = chart.curves.flatMap(c => c.values);
  const max = chart.max ?? (values.length ? maxOf(values) : min);
  const span = max - min;
  // Where max is under min every value is at max, the rim, as in Mermaid
  // The share first, so a value near the largest number doesn't overflow
  const radiusOf = (v: number) => span > 0 ? R * ((Math.min(Math.max(v, min), max) - min) / span) : span < 0 ? R : 0;

  // Rings: as many as Mermaid's loop up to `ticks` makes, evenly out to
  // the radius; Mermaid spaces them by `ticks` itself, so where it's a
  // fraction the last runs past the radius (ten times it at 0.1)
  const ringCount = chart.ticks > 0 ? Math.ceil(chart.ticks) : 0;
  const ring = (i: number, paint: Paint): Shape | undefined => {
    const r = R * (i + 1) / ringCount;
    if (chart.graticule === 'circle') return { kind: 'ellipse', cx: 0, cy: 0, rx: r, ry: r, paint };
    return n ? { kind: 'polygon', points: chart.axes.map((_, j) => onAxis(j, r)), paint } : undefined;
  };
  const geometry: Shape[] = [];
  const push = (s: Shape | undefined) => { if (s) geometry.push(s); };
  for (let i = ringCount - 1; i >= 0; i--) {
    // The ith ring from the middle lies under the ringCount - i layers of those as large or larger
    push(ring(i, { fill: mixColor('#ffffff', P.graticuleFill, 1 - Math.pow(1 - P.graticuleOpacity, ringCount - i)) }));
  }

  const curveShapes = chart.curves.map((c, i) => {
    if (!n || c.values.length !== n) return undefined;
    const pts = c.values.map((v, j) => onAxis(j, radiusOf(v)));
    const color = colors[i % colors.length];
    const fill = mixColor(color, '#ffffff', 1 - P.curveOpacity);
    const line = { fill: 'none', stroke: color, strokeWidth: P.curveWidth };
    if (chart.graticule === 'polygon') {
      return { fill: { kind: 'polygon', points: pts, paint: { fill } } as Shape, line: { kind: 'polygon', points: pts, paint: line } as Shape };
    }
    const d = closedRoundCurve(pts, cfg.curveTension);
    return { fill: { kind: 'path', d, paint: { fill } } as Shape, line: { kind: 'path', d, paint: line } as Shape };
  });
  for (const c of curveShapes) push(c?.fill);
  for (let i = 0; i < ringCount; i++) push(ring(i, { fill: 'none', stroke: P.graticuleColor, strokeWidth: P.graticuleWidth }));
  chart.axes.forEach((_, i) => {
    const [x, y] = onAxis(i, R * cfg.axisScaleFactor);
    push({ kind: 'line', x1: 0, y1: 0, x2: x, y2: y, paint: { stroke: P.axisColor, strokeWidth: P.axisWidth } });
  });
  for (const c of curveShapes) push(c?.line);

  // Axis labels, out past their spot, anchored away from the center; each
  // in turn moved further out along its axis till it's clear of those
  // placed before it, as axes spread apart further out
  const labels: Text[] = [];
  const boxes: Array<ReturnType<typeof shapesBounds>> = [];
  const clear = (b: ReturnType<typeof shapesBounds>) => boxes.every(o =>
    b.maxX + P.labelGap <= o.minX || o.maxX + P.labelGap <= b.minX || b.maxY + P.labelGap <= o.minY || o.maxY + P.labelGap <= b.minY);
  chart.axes.forEach((a, i) => {
    const cos = Math.cos(angle(i)), sin = Math.sin(angle(i));
    const lines = wrapText(a.label, P.labelFontSize, P.labelWrap);
    const h = lines.length * P.labelLineHeight;
    const anchor = cos > 0.01 ? 'start' : cos < -0.01 ? 'end' : 'middle';
    const at = (r: number) => text(r * cos, r * sin + (sin > 0.01 ? h / 2 : sin < -0.01 ? -h / 2 : 0), lines, P.labelFontSize, P.labelLineHeight, anchor);
    let r = R * cfg.axisLabelFactor + P.labelPad;
    let label = at(r);
    for (let step = 0; step < 2000 && !clear(shapesBounds([label])); step++) label = at(r += 2);
    labels.push(label);
    boxes.push(shapesBounds([label]));
  });
  const chartShapes: Shape[] = [...geometry, ...labels];
  const contentTop = shapesBounds(chartShapes).minY;

  // The legend: where Mermaid puts it, top right, but no higher than the
  // chart and right of whatever of it is level with the legend's rows
  const legend: Shape[] = [];
  if (chart.showLegend && chart.curves.length) {
    const rows = chart.curves.map(c => wrapText(c.label, P.legendFontSize, P.legendWrap));
    const rowHeight = (lines: string[]) => Math.max(P.legendRow, lines.length * P.legendLineHeight);
    const height = rows.reduce((h, l) => h + rowHeight(l), 0);
    const top = Math.max(-(cfg.height / 2 + cfg.marginTop) * 3 / 4, contentTop);
    const bottom = top + height;
    // The rings, axes and curves lie within this far of the center
    let reach = 0;
    for (const s of geometry) {
      const pts: Point[] = s.kind === 'ellipse' ? [[s.rx, 0]] : s.kind === 'line' ? [[s.x2, s.y2]] : s.kind === 'polygon' ? s.points
        : s.kind === 'path' ? [...s.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const) : [];
      for (const [x, y] of pts) reach = Math.max(reach, Math.hypot(x, y));
    }
    reach += Math.max(P.curveWidth, P.axisWidth) / 2;
    const level = top < 0 && bottom > 0 ? 0 : Math.min(Math.abs(top), Math.abs(bottom));
    let right = level < reach ? Math.sqrt(reach * reach - level * level) : -Infinity;
    for (const l of labels) {
      const b = shapesBounds([l]);
      if (b.minY < bottom && b.maxY > top) right = Math.max(right, b.maxX);
    }
    const x = Math.max((cfg.width / 2 + cfg.marginRight) * 3 / 4, right + P.legendGap);
    let rowTop = top;
    chart.curves.forEach((_, i) => {
      const lines = rows[i], h = rowHeight(lines);
      const firstLine = rowTop + (h - lines.length * P.legendLineHeight) / 2 + P.legendLineHeight / 2;
      const color = colors[i % colors.length];
      legend.push({ kind: 'rect', x, y: firstLine - P.legendBox / 2, w: P.legendBox, h: P.legendBox, paint: { fill: mixColor(color, '#ffffff', 1 - P.curveOpacity), stroke: color, strokeWidth: 1 } });
      legend.push(text(x + P.legendBox + P.legendTextGap, rowTop + h / 2, lines, P.legendFontSize, P.legendLineHeight, 'start'));
      rowTop += h;
    });
  }

  // The title above all, centered on the chart: at the top of the top
  // margin, as Mermaid's is, or higher where the chart reaches past it
  const shapes: Shape[] = [...chartShapes, ...legend];
  if (chart.title) {
    const b = shapesBounds(shapes);
    const lines = wrapText(chart.title, P.titleFontSize, Math.max(b.maxX - b.minX, 2 * R, 200), true);
    const h = lines.length * P.titleLineHeight;
    const top = Math.min(-cfg.height / 2 - cfg.marginTop, b.minY - P.titleGap - h);
    shapes.push(text(0, top + h / 2, lines, P.titleFontSize, P.titleLineHeight, 'middle', true));
  }

  // The chart's square and its margins are inside the picture too
  const square: Shape = {
    kind: 'rect', x: -cfg.width / 2 - cfg.marginLeft, y: -cfg.height / 2 - cfg.marginTop,
    w: cfg.width + cfg.marginLeft + cfg.marginRight, h: cfg.height + cfg.marginTop + cfg.marginBottom, paint: { fill: 'none' },
  };
  const { width, height } = fitShapes([...shapes, square], P.margin);
  return { width, height, background: THEME.background, shapes };
}
