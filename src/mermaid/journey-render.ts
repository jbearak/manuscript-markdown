// A user journey laid out as Mermaid lays one out: its tasks left to right
// in one row, in the order written, all one size; over them each section
// as a box spanning its tasks, in its own color, which its tasks take too
// (tasks before the first section have no box and a plain gray); a
// section written again right after itself one box, as in Mermaid. On
// the top edge of each task, a dot for each of its actors, in the actor's
// color; at the left, the legend of actors, sorted, each a dot and its
// name; above, the title, from the tasks' left edge. Under the tasks, a
// thick arrow across, and under it each task's face: higher the better its
// score, one step for each point from 5 down to 1 (a score past them at
// the nearer), smiling for more than 3, frowning for less, a straight
// mouth for 3, on a dashed line down from its task. Sections take the
// categorical palette's colors in order, actors its colors from the end
// back, so the first few of each differ. A task's dots that would overrun
// its box stand closer. Mouths are cubic Béziers, as the PNG and PDF
// drawers read paths of M, L, C and Z only.

import { maxOf } from '../arrays';
import { legibleText } from './common';
import type { JourneyChart } from './journey-parse';
import { num, type Scene, type Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const J = THEME.journey;
// A quarter circle's handles, as a share of its radius
const KAPPA = 4 / 3 * Math.tan(Math.PI / 8);

/** A half circle's path, round (cx, cy) radius r: from its right end
 *  under the middle to its left end (a smile, bulge 1), or from its left
 *  end over the middle to its right end (a frown, bulge -1) */
function halfCircle(cx: number, cy: number, r: number, bulge: 1 | -1): string {
  const p = (x: number, y: number) => num(x) + ' ' + num(y);
  const s = bulge, k = KAPPA * r;
  return 'M' + p(cx + s * r, cy)
    + ' C' + p(cx + s * r, cy + s * k) + ' ' + p(cx + s * k, cy + s * r) + ' ' + p(cx, cy + s * r)
    + ' C' + p(cx - s * k, cy + s * r) + ' ' + p(cx - s * r, cy + s * k) + ' ' + p(cx - s * r, cy);
}

/** A face at (cx, cy) for `score`, as Mermaid draws one: its features
 *  where Mermaid's are on a face of radius 15, scaled to ours */
function face(cx: number, cy: number, score: number): Shape[] {
  const r = J.faceRadius, k = r / 15;
  const feature = { stroke: J.featureColor, strokeWidth: J.mouthWidth, fill: 'none' };
  const out: Shape[] = [
    { kind: 'ellipse', cx, cy, rx: r, ry: r, paint: { fill: J.faceFill, stroke: J.faceStroke, strokeWidth: J.faceStrokeWidth } },
    { kind: 'ellipse', cx: cx - r / 3, cy: cy - r / 3, rx: J.eyeRadius, ry: J.eyeRadius, paint: { fill: J.featureColor } },
    { kind: 'ellipse', cx: cx + r / 3, cy: cy - r / 3, rx: J.eyeRadius, ry: J.eyeRadius, paint: { fill: J.featureColor } },
  ];
  // Mermaid's mouth is an arc of radius 7.5 or so, round a point 2 below
  // the face's middle for a smile and 7 below for a frown
  const mouth = 7.2 * k;
  if (score > 3) out.push({ kind: 'path', d: halfCircle(cx, cy + 2 * k, mouth, 1), paint: feature });
  else if (score < 3) out.push({ kind: 'path', d: halfCircle(cx, cy + 7 * k, mouth, -1), paint: feature });
  else out.push({ kind: 'line', x1: cx - 5 * k, y1: cy + 7 * k, x2: cx + 5 * k, y2: cy + 7 * k, paint: feature });
  return out;
}

export function renderJourney(chart: JourneyChart): Scene {
  const colors = THEME.categorical;
  const actorColor = new Map(chart.actors.map((a, i) => [a, colors[colors.length - 1 - (i % colors.length)]]));
  const tasks = chart.tasks;

  // Runs of tasks in one section, each a box where it's in one
  const groups: Array<{ section?: string; first: number; count: number; fill: string }> = [];
  let sectionNumber = 0;
  tasks.forEach((t, i) => {
    const last = groups[groups.length - 1];
    if (last && last.section === t.section) last.count++;
    else groups.push({ section: t.section, first: i, count: 1, fill: t.section === undefined ? J.plainFill : colors[sectionNumber++ % colors.length] });
  });
  const hasSections = groups.some(g => g.section !== undefined);

  // Every task as wide as the widest word of a task's or section's name
  const words = (s: string) => s.split(/\s+/).filter(w => w !== '');
  const widestWord = maxOf([...tasks.map(t => t.name), ...groups.map(g => g.section ?? '')].flatMap(words).map(w => textWidth(w, J.fontSize)), 0);
  const taskW = Math.max(J.taskWidth, widestWord + 2 * J.padX);
  const taskLines = tasks.map(t => wrapText(t.name, J.fontSize, taskW - 2 * J.padX));
  const taskH = Math.max(J.taskMinHeight, maxOf(taskLines.map(l => l.length), 1) * J.lineHeight + 2 * J.padY);
  const spanOf = (count: number) => count * taskW + (count - 1) * J.taskGap;
  const sectionLines = groups.map(g => g.section === undefined ? [] : wrapText(g.section, J.fontSize, spanOf(g.count) - 2 * J.padX));
  const sectionH = hasSections ? Math.max(J.sectionMinHeight, maxOf(sectionLines.map(l => l.length), 1) * J.lineHeight + 2 * J.sectionPadY) : 0;

  const legend = chart.actors.map(a => wrapText(a, J.legendFontSize, J.legendWrap));
  const legendTextW = maxOf(legend.map(l => linesWidth(l, J.legendFontSize)), 0);
  const tasksLeft = J.margin + (legend.length ? 2 * J.actorRadius + J.legendTextGap + legendTextW + J.legendGap : 0);
  const taskX = (i: number) => tasksLeft + i * (taskW + J.taskGap);
  const tasksRight = taskX(tasks.length - 1) + taskW;

  const title = chart.title;
  const top = J.margin + (title ? J.titleLineHeight + J.titleGap : 0);
  const taskTop = top + sectionH + J.rowGap;
  const axisY = taskTop + taskH + J.axisGap;
  const bestFace = axisY + J.faceGap + J.faceRadius;
  const faceY = (score: number) => bestFace + (5 - Math.min(5, Math.max(1, score))) * J.faceStep;
  const lineBottom = faceY(1) + J.faceRadius + J.lineOverrun;
  const tip = tasksRight + J.axisOverrun;

  const shapes: Shape[] = [];
  groups.forEach((g, i) => {
    if (g.section === undefined) return;
    const x = taskX(g.first), w = spanOf(g.count);
    shapes.push({ kind: 'rect', x, y: top, w, h: sectionH, r: J.radius, paint: { fill: g.fill } });
    shapes.push({
      kind: 'text', x: x + w / 2, y: top + sectionH / 2, lines: sectionLines[i], size: J.fontSize, lineHeight: J.lineHeight,
      color: legibleText(g.fill, J.textColor, J.lightText), anchor: 'middle',
    });
  });
  tasks.forEach((_, i) => {
    const cx = taskX(i) + taskW / 2;
    shapes.push({ kind: 'line', x1: cx, y1: taskTop + taskH, x2: cx, y2: lineBottom, paint: { stroke: J.lineColor, strokeWidth: J.lineWidth, dash: J.lineDash } });
  });
  shapes.push({ kind: 'line', x1: tasksLeft, y1: axisY, x2: tip - J.arrowLength, y2: axisY, paint: { stroke: J.axisColor, strokeWidth: J.axisWidth } });
  shapes.push({ kind: 'polygon', points: [[tip - J.arrowLength, axisY - J.arrowWidth / 2], [tip, axisY], [tip - J.arrowLength, axisY + J.arrowWidth / 2]], paint: { fill: J.axisColor } });
  tasks.forEach((t, i) => { for (const s of face(taskX(i) + taskW / 2, faceY(t.score), t.score)) shapes.push(s); });
  groups.forEach(g => {
    for (let i = g.first; i < g.first + g.count; i++) {
      const x = taskX(i), t = tasks[i];
      shapes.push({ kind: 'rect', x, y: taskTop, w: taskW, h: taskH, r: J.radius, paint: { fill: g.fill } });
      shapes.push({
        kind: 'text', x: x + taskW / 2, y: taskTop + taskH / 2, lines: taskLines[i], size: J.fontSize, lineHeight: J.lineHeight,
        color: legibleText(g.fill, J.textColor, J.lightText), anchor: 'middle',
      });
      // Mermaid's step, or closer where the dots would overrun the box
      const n = t.actors.length;
      const step = n > 1 ? Math.min(J.dotStep, (taskW - 2 * J.dotInset) / (n - 1)) : 0;
      t.actors.forEach((a, k) => {
        shapes.push({
          kind: 'ellipse', cx: x + J.dotInset + k * step, cy: taskTop, rx: J.actorRadius, ry: J.actorRadius,
          paint: { fill: actorColor.get(a)!, stroke: J.actorStroke, strokeWidth: J.actorStrokeWidth },
        });
      });
    }
  });

  let rowTop = top;
  chart.actors.forEach((a, i) => {
    const lines = legend[i];
    const cy = rowTop + J.legendRow / 2;
    shapes.push({ kind: 'ellipse', cx: J.margin + J.actorRadius, cy, rx: J.actorRadius, ry: J.actorRadius, paint: { fill: actorColor.get(a)!, stroke: J.actorStroke, strokeWidth: J.actorStrokeWidth } });
    // The first line beside the dot, the rest under it
    shapes.push({
      kind: 'text', x: J.margin + 2 * J.actorRadius + J.legendTextGap, y: cy + (lines.length - 1) * J.legendLineHeight / 2, lines,
      size: J.legendFontSize, lineHeight: J.legendLineHeight, color: J.legendTextColor, anchor: 'start',
    });
    rowTop += J.legendRow + (lines.length - 1) * J.legendLineHeight;
  });

  const titleW = title ? textWidth(title, J.titleFontSize, true) : 0;
  if (title) {
    shapes.push({ kind: 'text', x: tasksLeft, y: J.margin + J.titleLineHeight / 2, lines: [title], size: J.titleFontSize, lineHeight: J.titleLineHeight, color: J.textColor, anchor: 'start', bold: true });
  }

  return {
    width: Math.max(tip, tasksLeft + titleW) + J.margin,
    height: Math.max(lineBottom, rowTop) + J.margin,
    background: THEME.background,
    shapes,
  };
}
