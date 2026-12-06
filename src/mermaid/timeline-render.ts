// A timeline laid out as Mermaid lays one out. Left to right (the default):
// the periods in a row in the order written, all one size; each one's
// events in a column below it, in order, joined to it by a dashed line
// down its middle that ends, with an arrowhead, alike for all below the
// deepest column; a line across with an arrowhead between the periods and
// the events; and each section's box above its periods, across them (an
// empty section takes one period's room). Boxes are as narrow as it takes,
// down to a least width, for the row to fit a 6.5-inch column, so that
// Word draws text at its size or close to it. Top down (TD): the periods in a
// column left of a line down with an arrowhead, each one's events right of
// it, each joined to the line by a dashed line with an arrowhead, and each
// section's box across the whole width above its periods.
//
// Boxes are Mermaid's: square at the bottom, rounded at the top, with a
// darker band along the bottom where Mermaid draws a line. A section's
// periods and events are in its color; without sections each period and
// its events have their own; both from the categorical palette, in turn.
// Periods before the first section, which Mermaid leaves out, are drawn
// in a plain color with no section box. Text is wrapped to its box, and a
// word too wide to break widens all boxes of its kind. The lines are drawn
// before the boxes, so none crosses a box's text.

import { maxOf } from '../arrays';
import { legibleText, mixColor } from './common';
import { num, type Scene, type Shape } from './scene';
import { textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';
import type { Timeline, TimelineSection } from './timeline-parse';

const T = THEME.timeline;

/** The height of a box of `n` lines */
const boxHeight = (n: number) => n * T.lineHeight + 2 * T.padY + T.accentHeight;

/** The widest word of `texts`, and the room a box needs around it */
function widestWord(texts: Iterable<string>): number {
  let max = 0;
  for (const t of texts) for (const w of t.split(/\s+/)) max = Math.max(max, textWidth(w, T.fontSize));
  return max + 2 * T.padX;
}

/** A box of `lines`, filled with `fill`, and its text */
function box(out: Shape[], x: number, y: number, w: number, h: number, lines: string[], fill: string): void {
  const r = Math.min(T.cornerRadius, w / 2, h / 2), k = 0.5523 * r;
  out.push({
    kind: 'path', paint: { fill },
    d: 'M' + num(x) + ' ' + num(y + h) + ' L' + num(x) + ' ' + num(y + r)
      + ' C' + num(x) + ' ' + num(y + r - k) + ' ' + num(x + r - k) + ' ' + num(y) + ' ' + num(x + r) + ' ' + num(y)
      + ' L' + num(x + w - r) + ' ' + num(y)
      + ' C' + num(x + w - r + k) + ' ' + num(y) + ' ' + num(x + w) + ' ' + num(y + r - k) + ' ' + num(x + w) + ' ' + num(y + r)
      + ' L' + num(x + w) + ' ' + num(y + h) + ' Z',
  });
  out.push({ kind: 'rect', x, y: y + h - T.accentHeight, w, h: T.accentHeight, paint: { fill: mixColor(fill, '#000000', T.accentShade) } });
  out.push({
    kind: 'text', x: x + w / 2, y: y + (h - T.accentHeight) / 2, lines, size: T.fontSize, lineHeight: T.lineHeight,
    color: legibleText(fill, T.textColor, T.lightText), anchor: 'middle',
  });
}

/** An arrowhead whose tip is at (x, y), pointing along (dx, dy) */
function arrowhead(x: number, y: number, dx: number, dy: number, length: number, width: number, fill: string): Shape {
  const bx = x - dx * length, by = y - dy * length, hx = -dy * width / 2, hy = dx * width / 2;
  return { kind: 'polygon', points: [[x, y], [bx + hx, by + hy], [bx - hx, by - hy]], paint: { fill } };
}

/** Each period's color, by section, and each titled section's */
function colors(sections: TimelineSection[]): { section: string[]; period: string[][] } {
  const palette = THEME.categorical;
  const titled = sections.some(s => s.title !== undefined);
  let k = 0, p = 0;
  const section: string[] = [], period: string[][] = [];
  for (const s of sections) {
    const own = s.title === undefined ? T.plainFill : palette[k++ % palette.length];
    section.push(own);
    period.push(s.periods.map(() => titled ? own : palette[p++ % palette.length]));
  }
  return { section, period };
}

export function renderTimeline(t: Timeline): Scene {
  const title = t.title ? t.title.split('\n') : undefined;
  const titleWidth = title ? maxOf(title.map(l => textWidth(l, T.titleFontSize, true)), 0) : 0;
  const top = T.margin + (title ? title.length * T.titleLineHeight + T.titleGap : 0);
  const draw = (dx: number) => t.direction === 'TD' ? drawDown(t.sections, top, dx) : drawAcross(t.sections, top, dx);
  let drawn = draw(0);
  // A title wider than the diagram: the diagram moved right, under its middle
  if (titleWidth + 2 * T.margin > drawn.width) drawn = draw((titleWidth + 2 * T.margin - drawn.width) / 2);
  const { width, height, shapes } = drawn;
  const w = Math.max(width, titleWidth + 2 * T.margin);
  if (title) {
    shapes.push({
      kind: 'text', x: w / 2, y: T.margin + title.length * T.titleLineHeight / 2, lines: title,
      size: T.titleFontSize, lineHeight: T.titleLineHeight, color: T.textColor, anchor: 'middle', bold: true,
    });
  }
  return { width: w, height, background: THEME.background, shapes };
}

interface Drawn { width: number; height: number; shapes: Shape[] }

/** The diagram left to right, `dx` right of where it would be */
function drawAcross(sections: TimelineSection[], top: number, dx: number): Drawn {
  const periods = sections.flatMap(s => s.periods);
  const titled = sections.filter(s => s.title !== undefined);
  const slots = sections.reduce((n, s) => n + Math.max(1, s.periods.length), 0);
  const fit = (T.fitWidth - 2 * T.margin - T.axisLead - T.axisTail - T.axisArrowLength + T.gap) / slots - T.gap;
  const W = Math.max(Math.min(T.boxWidth, Math.max(T.minBoxWidth, fit)), widestWord(periods.flatMap(p => [p.label, ...p.events]).concat(titled.map(s => s.title!))));
  const step = W + T.gap;
  const wrap = (text: string, width = W) => wrapText(text, T.fontSize, width - 2 * T.padX);
  const fills = colors(sections);

  const sectionHeight = maxOf(titled.map(s => boxHeight(wrap(s.title!, Math.max(1, s.periods.length) * step - T.gap).length)), 0);
  const periodsY = top + (titled.length ? sectionHeight + T.sectionGap : 0);
  const periodHeight = maxOf(periods.map(p => boxHeight(wrap(p.label).length)), 0);
  const axisY = periodsY + periodHeight + T.axisGap;
  const eventsY = axisY + T.axisGap;
  const stack = (events: string[]) => events.reduce((h, e, i) => h + boxHeight(wrap(e).length) + (i ? T.eventGap : 0), 0);
  const connectorEnd = eventsY + maxOf(periods.map(p => stack(p.events)), 0) + T.connectorTail;

  const lines: Shape[] = [], boxes: Shape[] = [];
  const left = dx + T.margin + T.axisLead;
  let x = left;
  sections.forEach((s, si) => {
    const span = Math.max(1, s.periods.length) * step - T.gap;
    if (s.title !== undefined) box(boxes, x, top, span, sectionHeight, wrap(s.title, span), fills.section[si]);
    s.periods.forEach((p, pi) => {
      const px = x + pi * step, fill = fills.period[si][pi];
      box(boxes, px, periodsY, W, periodHeight, wrap(p.label), fill);
      let y = eventsY;
      for (const e of p.events) {
        const ls = wrap(e), h = boxHeight(ls.length);
        box(boxes, px, y, W, h, ls, fill);
        y += h + T.eventGap;
      }
      const cx = px + W / 2;
      lines.push({ kind: 'line', x1: cx, y1: periodsY + periodHeight, x2: cx, y2: connectorEnd, paint: { stroke: T.connectorColor, strokeWidth: T.connectorWidth, dash: T.connectorDash } });
      lines.push(arrowhead(cx, connectorEnd + T.connectorArrowLength, 0, 1, T.connectorArrowLength, T.connectorArrowWidth, T.connectorColor));
    });
    x += span + T.gap;
  });
  const axisEnd = x - T.gap + T.axisTail;
  lines.push({ kind: 'line', x1: dx + T.margin, y1: axisY, x2: axisEnd, y2: axisY, paint: { stroke: T.axisColor, strokeWidth: T.axisWidth } });
  lines.push(arrowhead(axisEnd + T.axisArrowLength, axisY, 1, 0, T.axisArrowLength, T.axisArrowWidth, T.axisColor));
  return {
    width: axisEnd + T.axisArrowLength + T.margin,
    // With no periods, sections' boxes over the line across, as Mermaid draws them
    height: (periods.length ? connectorEnd + T.connectorArrowLength : axisY + T.axisArrowWidth / 2) + T.margin,
    shapes: lines.concat(boxes),
  };
}

/** The diagram top down, `dx` right of where it would be */
function drawDown(sections: TimelineSection[], top: number, dx: number): Drawn {
  const periods = sections.flatMap(s => s.periods);
  const titled = sections.filter(s => s.title !== undefined);
  const PW = Math.max(T.periodWidth, widestWord(periods.map(p => p.label)));
  let EW = Math.max(T.eventWidth, widestWord(periods.flatMap(p => p.events)));
  const across = () => PW + T.periodToAxis + T.axisToEvent + EW;
  EW += Math.max(0, widestWord(titled.map(s => s.title!)) - across());
  const full = across();
  const wrap = (text: string, width: number) => wrapText(text, T.fontSize, width - 2 * T.padX);
  const fills = colors(sections);

  const sectionHeight = maxOf(titled.map(s => boxHeight(wrap(s.title!, full).length)), 0);
  const periodHeight = maxOf(periods.map(p => boxHeight(wrap(p.label, PW).length)), 0);
  const axisX = dx + T.margin + PW + T.periodToAxis;
  const eventX = axisX + T.axisToEvent;
  const contentTop = top + T.axisLead;

  const lines: Shape[] = [], boxes: Shape[] = [];
  let y = contentTop, bottom = contentTop;
  sections.forEach((s, si) => {
    if (s.title !== undefined) {
      box(boxes, dx + T.margin, y, full, sectionHeight, wrap(s.title, full), fills.section[si]);
      bottom = y + sectionHeight;
      y = bottom + T.sectionGap;
    }
    s.periods.forEach((p, pi) => {
      const fill = fills.period[si][pi];
      box(boxes, dx + T.margin, y, PW, periodHeight, wrap(p.label, PW), fill);
      let ey = y;
      for (const e of p.events) {
        const ls = wrap(e, EW), h = boxHeight(ls.length);
        box(boxes, eventX, ey, EW, h, ls, fill);
        const my = ey + h / 2;
        lines.push({ kind: 'line', x1: axisX, y1: my, x2: eventX - T.connectorArrowLength, y2: my, paint: { stroke: T.connectorColor, strokeWidth: T.connectorWidth, dash: T.connectorDash } });
        lines.push(arrowhead(eventX, my, 1, 0, T.connectorArrowLength, T.connectorArrowWidth, T.connectorColor));
        ey += h + T.eventGap;
      }
      bottom = Math.max(y + periodHeight, ey - (p.events.length ? T.eventGap : 0));
      y = bottom + T.rowGap;
    });
  });
  const axisEnd = bottom + T.axisTail;
  // Under everything, as section boxes cross it
  lines.unshift(
    { kind: 'line', x1: axisX, y1: top, x2: axisX, y2: axisEnd, paint: { stroke: T.axisColor, strokeWidth: T.axisWidth } },
    arrowhead(axisX, axisEnd + T.axisArrowLength, 0, 1, T.axisArrowLength, T.axisArrowWidth, T.axisColor),
  );
  return {
    width: dx + T.margin + full + T.margin,
    height: axisEnd + T.axisArrowLength + T.margin,
    shapes: lines.concat(boxes),
  };
}
