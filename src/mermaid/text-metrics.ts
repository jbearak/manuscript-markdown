// How wide a diagram's text is, in the typeface it's drawn in (see
// typeface.ts): Calibri by default, whose metrics Carlito has (Word draws
// Calibri, PDF export Carlito), so a box fits the text both draw. Widths
// come from tables generated from the faces (font-widths.ts); a character
// outside them is taken as an average letter, or as 1 em where it's wide
// (CJK, emoji). The typeface is the one of the render under way, which
// withTypeface sets for it.

import { FONT_RANGES } from './font-widths';
import { DEFAULT_TYPEFACE, type Typeface } from './typeface';

let active: Typeface = DEFAULT_TYPEFACE;

/** `draw`'s result, with text measured in `typeface` while it runs */
export function withTypeface<T>(typeface: Typeface, draw: () => T): T {
  const before = active;
  active = typeface;
  try {
    return draw();
  } finally {
    active = before;
  }
}

const INDEX = new Map<number, number>();
{
  let i = 0;
  for (const [a, b] of FONT_RANGES) for (let c = a; c <= b; c++) INDEX.set(c, i++);
}

function isWide(c: number): boolean {
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60)
    || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd);
}

function isCombining(c: number): boolean {
  return (c >= 0x300 && c <= 0x36f) || (c >= 0x1ab0 && c <= 0x1aff) || (c >= 0x1dc0 && c <= 0x1dff)
    || (c >= 0x20d0 && c <= 0x20ff) || (c >= 0xfe20 && c <= 0xfe2f) || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f);
}

/** The width of `text` in px, at `size` px, bold or not */
export function textWidth(text: string, size: number, bold = false): number {
  const { metrics, slack } = active;
  const table = bold ? metrics.bold : metrics.regular;
  let total = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    const i = INDEX.get(c);
    const w = i === undefined ? -1 : table[i];
    total += w >= 0 ? w : isCombining(c) ? 0 : isWide(c) ? 1000 : metrics.average;
  }
  return total * slack * size / 1000;
}

/** `text`'s lines: its own, split at newlines, each broken between words
 *  to fit `maxWidth` where it can be (a word wider than that stays whole) */
export function wrapText(text: string, size: number, maxWidth: number, bold = false): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const words = line.split(/ +/).filter(w => w !== '');
    if (words.length === 0) { out.push(''); continue; }
    let current = words[0];
    for (const word of words.slice(1)) {
      const next = current + ' ' + word;
      if (textWidth(next, size, bold) <= maxWidth) current = next;
      else { out.push(current); current = word; }
    }
    out.push(current);
  }
  return out;
}

/** The width of the widest of `lines` */
export function linesWidth(lines: readonly string[], size: number, bold = false): number {
  let max = 0;
  for (const l of lines) max = Math.max(max, textWidth(l, size, bold));
  return max;
}
