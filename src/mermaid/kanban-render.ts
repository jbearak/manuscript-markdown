// A kanban board laid out as Mermaid lays one out: its columns side by
// side in the order written, each the section width wide with a small gap
// between, its title centered at its top. The titles share one band, as
// tall as the tallest title needs, and each column's cards are stacked in
// order below it, inset from the column's sides, the column ending a
// little below its last card, so columns differ in height. Each column
// is filled with the next categorical color, tinted toward white; cards
// are white with a border.
//
// A card holds its label, left-aligned and wrapped to the card, a word too
// wide for it broken across lines; under the label, the ticket at the left
// and the assignee at the right, on one row, as Mermaid places them, or on
// rows of their own where they'd meet. Its priority is a line down its
// left edge in Mermaid's color for it. Cards keep their width; a long label
// makes its card taller.

import { maxOf } from '../arrays';
import { mixColor } from './common';
import type { KanbanBoard, KanbanTask } from './kanban-parse';
import type { Scene, Shape } from './scene';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const K = THEME.kanban;

/** A card's shapes for `task`, its top-left at (x, y), and its height */
function card(out: Shape[], task: KanbanTask, x: number, y: number, w: number): number {
  const room = Math.max(1, w - K.padX - K.padRight);
  const title = wrapText(task.label, K.fontSize, room, false, true);
  const ticket = task.ticket ? wrapText(task.ticket, K.fontSize, room, false, true) : [];
  const assigned = task.assigned ? wrapText(task.assigned, K.fontSize, room, false, true) : [];
  // One row where both fit on it, as Mermaid has them
  const shared = ticket.length === 1 && assigned.length === 1
    && linesWidth(ticket, K.fontSize) + K.metaGap + linesWidth(assigned, K.fontSize) <= room;
  const metaRows = shared ? 1 : ticket.length + assigned.length;
  const metaH = metaRows * K.lineHeight;
  const pad = K.padY - Math.min(metaH, K.lineHeight) / 4;
  const titleH = title.length * K.lineHeight;
  const h = 2 * pad + titleH + metaH;

  out.push({ kind: 'rect', x, y, w, h, r: K.cardRadius, paint: { fill: K.cardFill, stroke: K.cardStroke, strokeWidth: K.cardStrokeWidth } });
  // Only a priority it has a color for: not a name every object has
  const color = task.priority !== undefined && Object.hasOwn(K.priority, task.priority) ? K.priority[task.priority as keyof typeof K.priority] : undefined;
  if (color) {
    const lx = x + K.priorityInset;
    out.push({ kind: 'line', x1: lx, y1: y + K.priorityInset, x2: lx, y2: y + h - K.priorityInset, paint: { stroke: color, strokeWidth: K.priorityWidth } });
  }
  const text = (lines: string[], top: number, right: boolean) => out.push({
    kind: 'text', x: right ? x + w - K.padRight : x + K.padX, y: top + lines.length * K.lineHeight / 2, lines,
    size: K.fontSize, lineHeight: K.lineHeight, color: K.textColor, anchor: right ? 'end' : 'start',
  });
  text(title, y + pad, false);
  const metaTop = y + pad + titleH;
  if (ticket.length) text(ticket, metaTop, false);
  if (assigned.length) text(assigned, shared ? metaTop : metaTop + ticket.length * K.lineHeight, true);
  return h;
}

export function renderKanban(board: KanbanBoard): Scene {
  const w = board.sectionWidth;
  const cardW = w - 2 * K.cardInset;
  const titles = board.columns.map(c => wrapText(c.label, K.titleFontSize, w - 2 * K.titlePadX, false, true));
  const band = maxOf(titles.map(t => t.length * K.titleLineHeight + 2 * K.titlePadY), K.titleBand);
  const columns: Shape[] = [], cards: Shape[] = [];
  const top = K.margin;
  let bottom: number = top;
  board.columns.forEach((column, i) => {
    const x = K.margin + i * (w + K.columnGap);
    let y = top + band;
    for (const task of column.tasks) y += card(cards, task, x + K.cardInset, y, cardW) + K.cardGap;
    const h = column.tasks.length ? y - K.cardGap + K.columnPadBottom - top : band + K.emptyHeight;
    bottom = Math.max(bottom, top + h);
    const fill = mixColor(THEME.categorical[i % THEME.categorical.length], '#ffffff', K.columnTint);
    columns.push({ kind: 'rect', x, y: top, w, h, r: K.columnRadius, paint: { fill } });
    columns.push({
      kind: 'text', x: x + w / 2, y: top + K.titlePadY + titles[i].length * K.titleLineHeight / 2, lines: titles[i],
      size: K.titleFontSize, lineHeight: K.titleLineHeight, color: K.textColor, anchor: 'middle',
    });
  });
  const n = board.columns.length;
  return {
    width: 2 * K.margin + n * w + Math.max(0, n - 1) * K.columnGap,
    height: bottom + K.margin,
    background: THEME.background,
    shapes: [...columns, ...cards],
  };
}
