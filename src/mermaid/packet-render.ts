// A packet diagram laid out as Mermaid lays one out: rows of bitsPerRow
// bits, each bitWidth wide, top to bottom; each part of a field on a row
// a box from its first bit's column, as wide as its bits less paddingX
// (the room between boxes), rowHeight tall, its label centered in it.
// Rows are paddingY apart, plus a band of 10 px above each for its bit
// numbers where showBits: the first and last bit over a box's left and
// right edges, a single bit's centered over it. With bitOrder descending
// each row is mirrored, its highest bit at the left, and a short last
// row keeps its lowest bit at the right edge. The title is below the
// rows, centered, in a band a row high. The picture is bitsPerRow ×
// bitWidth + 2 px wide, as Mermaid's is.
//
// Unlike Mermaid, whose labels run past narrow boxes, a label wraps, and
// shrinks to no less than minLabelFontSize, to fit its box; one that
// still doesn't is cut short with an ellipsis, and one whose box can't
// hold even a character at that size is left out. A title wider than the
// picture wraps, its band growing, and a single bit's number wider than
// its column stays inside the picture. A bit number that would run into
// another on its row is left out, a box's first bit kept over its last.

import { shapesBounds, translate } from './drawing';
import type { PacketChart } from './packet-parse';
import type { Scene, Shape } from './scene';
import { linesWidth, textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const K = THEME.packet;

/** `text` in lines that fit a box `w` by `h`, at the largest size from
 *  labelFontSize down that fits it without breaking a word, else the
 *  largest that fits it with words broken; none where even a character
 *  at the least size doesn't fit */
function fitLabel(text: string, w: number, h: number): { lines: string[]; size: number; lineHeight: number } | undefined {
  const maxW = Math.max(1, w - 2 * K.labelPadX), maxH = h - 2 * K.labelPadY;
  for (const breakWords of [false, true]) {
    for (let size = K.labelFontSize; size >= K.minLabelFontSize; size -= 0.5) {
      const lineHeight = size * K.labelLeading;
      // Not even a line of it fits: none to wrap
      if (lineHeight > maxH) continue;
      const lines = wrapText(text, size, maxW, false, breakWords);
      if (lines.length * lineHeight <= maxH && linesWidth(lines, size) <= maxW) return { lines, size, lineHeight };
    }
  }
  // As many lines as fit, the last cut short with an ellipsis
  const size = K.minLabelFontSize, lineHeight = size * K.labelLeading;
  const all = wrapText(text, size, maxW, false, true);
  const lines = all.slice(0, Math.max(1, Math.floor(maxH / lineHeight)));
  if (lines.length < all.length) {
    // The longest start of its last line that fits with the ellipsis,
    // found by halves: a longer start is never narrower
    const chars = Array.from(lines[lines.length - 1]);
    const cut = (n: number) => chars.slice(0, n).join('') + '…';
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (textWidth(cut(mid), size) <= maxW) lo = mid; else hi = mid - 1;
    }
    lines[lines.length - 1] = cut(lo);
  }
  if (size > maxH || linesWidth(lines, size) > maxW) return undefined;
  return { lines, size, lineHeight };
}

export function renderPacket(chart: PacketChart): Scene {
  const { bitsPerRow, bitWidth, rowHeight, showBits, bitOrder, paddingX, paddingY } = chart.settings;
  // Room above each row for its bit numbers, which Mermaid adds to paddingY
  const gapY = showBits ? Math.max(paddingY + K.bitBand, K.bitLineHeight + 1) : paddingY;
  const rowStep = rowHeight + gapY;
  let width = bitWidth * bitsPerRow + 2;
  const shapes: Shape[] = [];
  // A field's parts on full rows share a box size: each size fitted once
  const fits = new Map<string, ReturnType<typeof fitLabel>>();
  const fitted = (text: string, w: number, h: number) => {
    const key = w + ' ' + h + ' ' + text;
    if (!fits.has(key)) fits.set(key, fitLabel(text, w, h));
    return fits.get(key);
  };

  chart.rows.forEach((row, r) => {
    const top = r * rowStep + gapY;
    const numbers: Array<Extract<Shape, { kind: 'text' }> & { x0: number; x1: number; first: boolean }> = [];
    for (const part of row) {
      const bits = part.end - part.start + 1;
      const first = part.start % bitsPerRow;
      const column = bitOrder === 'descending' ? bitsPerRow - first - bits : first;
      const x = column * bitWidth + 1;
      const w = bits * bitWidth - paddingX;
      shapes.push({ kind: 'rect', x, y: top, w, h: rowHeight, paint: { fill: K.blockFill, stroke: K.blockStroke, strokeWidth: K.blockStrokeWidth } });
      if (part.label.trim()) {
        const fit = fitted(part.label, w, rowHeight);
        if (fit) shapes.push({ kind: 'text', x: x + w / 2, y: top + rowHeight / 2, lines: fit.lines, size: fit.size, lineHeight: fit.lineHeight, color: K.textColor, anchor: 'middle' });
      }
      if (!showBits) continue;
      const y = top - 1 - K.bitLineHeight / 2;
      const number = (bit: number, at: number, anchor: 'start' | 'middle' | 'end') => {
        const text = String(bit), tw = textWidth(text, K.bitFontSize);
        const x0 = anchor === 'start' ? at : anchor === 'middle' ? at - tw / 2 : at - tw;
        numbers.push({ kind: 'text', x: at, y, lines: [text], size: K.bitFontSize, lineHeight: K.bitLineHeight, color: K.bitColor, anchor, x0, x1: x0 + tw, first: bit === part.start });
      };
      if (bits === 1) {
        const half = textWidth(String(part.start), K.bitFontSize) / 2;
        number(part.start, Math.min(Math.max(x + w / 2, half), width - half), 'middle');
      } else {
        const [left, right] = bitOrder === 'descending' ? [part.end, part.start] : [part.start, part.end];
        number(left, x, 'start');
        number(right, x + w, 'end');
      }
    }
    // A number that would run into one kept before it is left out, boxes'
    // first bits taken before their last: a box too narrow for both its
    // numbers shows its first bit's only
    const order = numbers.filter(n => n.first).concat(numbers.filter(n => !n.first));
    const kept: typeof numbers = [];
    for (const n of order) {
      if (kept.some(k => Math.min(k.x1, n.x1) - Math.max(k.x0, n.x0) > -K.bitGap)) continue;
      kept.push(n);
    }
    for (const n of numbers) if (kept.includes(n)) shapes.push({ kind: 'text', x: n.x, y: n.y, lines: n.lines, size: n.size, lineHeight: n.lineHeight, color: n.color, anchor: n.anchor });
  });

  let height = chart.rows.length * rowStep;
  if (chart.title) {
    const lines = wrapText(chart.title, K.titleFontSize, width - 4, true, true);
    const band = Math.max(rowStep, lines.length * K.titleLineHeight + gapY);
    shapes.push({ kind: 'text', x: width / 2, y: height + band / 2, lines, size: K.titleFontSize, lineHeight: K.titleLineHeight, color: K.textColor, anchor: 'middle', bold: true });
    height += band;
  } else {
    height += gapY;
  }
  // Wider where a bit number or the title's character is wider than the
  // columns, so nothing is cut off
  const { minX, maxX } = shapesBounds(shapes);
  if (minX < 0) { for (const sh of shapes) translate(sh, -minX, 0); width -= minX; }
  width = Math.max(width, maxX - Math.min(0, minX));
  return { width, height, background: THEME.background, shapes };
}
