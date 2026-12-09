// How wide a diagram's text is, in the typeface it's drawn in (see
// typeface.ts): Calibri by default, whose metrics Carlito has (Word draws
// Calibri, PDF export Carlito), so a box fits the text both draw. Widths
// come from tables generated from the faces (font-widths.ts); a character
// outside them is taken as an average letter, or as 1 em where it's wide
// (CJK, emoji). The typeface is the one of the render under way, which
// withTypeface sets for it.

import { pushAll } from '../arrays';
import { FONT_RANGES } from './font-widths';
import type { TextRun } from './scene';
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

/** The cap height of the typeface of the render under way, in ems */
export function capHeight(): number {
  return active.metrics.capHeight;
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

/** `total`, the width in font units of some text, with `text`'s added
 *  after it, character by character, as textWidth adds them: so a line
 *  grown a word at a time has the width textWidth gives it whole */
function unitsAfter(total: number, text: string, bold: boolean, italic = false): number {
  const { metrics } = active;
  const table = italic ? (bold ? metrics.boldItalic : metrics.italic) : bold ? metrics.bold : metrics.regular;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    const i = INDEX.get(c);
    const w = i === undefined ? -1 : table[i];
    total += w >= 0 ? w : isCombining(c) ? 0 : isWide(c) ? 1000 : metrics.average;
  }
  return total;
}

/** A width in font units in px, at `size` px */
const unitsToPx = (units: number, size: number) => units * active.slack * size / 1000;

/** The width of `text` in px, at `size` px, bold or not, italic or not */
export function textWidth(text: string, size: number, bold = false, italic = false): number {
  return unitsToPx(unitsAfter(0, text, bold, italic), size);
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// Where a word too wide for its line breaks best: after these, as in a URL
const BREAK_AFTER = new Set(['/', '-', '.', '_', '?', '&', '=', '#']);

/** `word` in pieces that each fit `maxWidth` (a character wider than that
 *  is a piece alone), each broken after the last of BREAK_AFTER in it where
 *  one is past its middle, else between characters */
function breakWord(word: string, size: number, maxWidth: number, bold: boolean, italic: boolean): string[] {
  // Characters as drawn (grapheme clusters), so an emoji sequence or a
  // letter with its combining marks is never split
  const chars = Array.from(GRAPHEMES.segment(word), g => g.segment);
  const out: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = start, width = 0;
    while (end < chars.length) {
      const w = textWidth(chars[end], size, bold, italic);
      if (end > start && width + w > maxWidth) break;
      width += w;
      end++;
    }
    if (end < chars.length) {
      for (let k = end - 1; k > start && k + 1 > start + (end - start) / 2; k--) {
        if (BREAK_AFTER.has(chars[k])) { end = k + 1; break; }
      }
    }
    out.push(chars.slice(start, end).join(''));
    start = end;
  }
  return out;
}

/** The words of one line of `text` that wrapText breaks between: split
 *  at plain spaces only, so a non-breaking space holds its words together */
function lineWords(line: string): string[] {
  return line.split(/ +/).filter(w => w !== '');
}

/** The width of the widest word wrapText keeps whole in `text`, in px */
export function widestWord(text: string, size: number, bold = false, italic = false): number {
  let max = 0;
  for (const line of text.split('\n')) for (const w of lineWords(line)) max = Math.max(max, textWidth(w, size, bold, italic));
  return max;
}

/** The width of the widest character (grapheme cluster) in `text`, in
 *  px: the least a line can be where wrapText breaks words */
export function widestGrapheme(text: string, size: number, bold = false): number {
  let max = 0;
  for (const { segment } of GRAPHEMES.segment(text)) if (segment !== '\n') max = Math.max(max, textWidth(segment, size, bold));
  return max;
}

/** `text`'s lines: its own, split at newlines, each broken between words
 *  to fit `maxWidth` where it can be. A word wider than that stays whole,
 *  or with `breakWords` is broken across lines (see breakWord) */
export function wrapText(text: string, size: number, maxWidth: number, bold = false, breakWords = false, italic = false): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const words = lineWords(line);
    if (words.length === 0) { out.push(''); continue; }
    // The line so far, and its width in font units, grown a word at a
    // time rather than measured whole for each word
    let current: string | undefined, units = 0;
    for (const word of words) {
      if (breakWords && textWidth(word, size, bold, italic) > maxWidth) {
        if (current !== undefined) out.push(current);
        const pieces = breakWord(word, size, maxWidth, bold, italic);
        for (const piece of pieces.slice(0, -1)) out.push(piece);
        current = pieces[pieces.length - 1];
        units = unitsAfter(0, current, bold, italic);
        continue;
      }
      if (current === undefined) { current = word; units = unitsAfter(0, word, bold, italic); continue; }
      const next = unitsAfter(units, ' ' + word, bold, italic);
      if (unitsToPx(next, size) <= maxWidth) { current += ' ' + word; units = next; }
      else { out.push(current); current = word; units = unitsAfter(0, word, bold, italic); }
    }
    out.push(current!);
  }
  return out;
}

/** A diagram's label's lines: as wrapText has them, except that where the
 *  label has line breaks of its own, as `<br>`, its lines are its author's,
 *  who has wrapped it already. Each is kept whole up to half again
 *  `maxWidth`, a guard against a line that runs on rather than a width to
 *  wrap at, and one longer is broken into as few lines as wrapText gives it
 *  at `maxWidth`, as even as they can be, which seldom leaves a word alone
 *  on a line of its own. */
export function wrapLabel(text: string, size: number, maxWidth: number, bold = false, italic = false): string[] {
  if (!text.includes('\n')) return wrapText(text, size, maxWidth, bold, false, italic);
  const out: string[] = [];
  for (const line of text.split('\n')) {
    // Measured as drawn, its runs of spaces one
    if (textWidth(lineWords(line).join(' '), size, bold, italic) <= maxWidth * 1.5) { pushAll(out, wrapText(line, size, Infinity, bold, false, italic)); continue; }
    const lines = wrapText(line, size, maxWidth, bold, false, italic);
    if (lines.length < 2) { pushAll(out, lines); continue; }
    // The narrowest width that breaks it into no more lines, found by
    // halves: a narrower width never gives fewer
    let lo = widestWord(line, size, bold, italic), hi = Math.max(lo, maxWidth);
    for (let i = 0; i < 16 && hi - lo > 0.5; i++) {
      const mid = (lo + hi) / 2;
      if (wrapText(line, size, mid, bold, false, italic).length <= lines.length) hi = mid; else lo = mid;
    }
    pushAll(out, evenLines(lineWords(line), lines.length, hi, size, bold, italic) ?? lines);
  }
  return out;
}

/** `words` broken into `count` lines no wider than `width`, as even as
 *  they can be: the least sum of the squares of each line's room left,
 *  so the words spread over the lines rather than filling the first ones,
 *  as wrapText does, and leaving a word alone on the last. Undefined for
 *  more words than a label has, which keeps wrapText's lines. */
function evenLines(words: readonly string[], count: number, width: number, size: number, bold: boolean, italic: boolean): string[] | undefined {
  const n = words.length;
  if (n > 64) return undefined;
  // best[k][j]: the least cost of the first j words in k lines, and where
  // its last line starts
  const best: Array<Array<{ cost: number; from: number }>> = [[{ cost: 0, from: 0 }]];
  for (let k = 1; k <= count; k++) {
    const row: Array<{ cost: number; from: number }> = [];
    for (let j = 0; j <= n; j++) {
      row.push({ cost: Infinity, from: 0 });
      for (let i = k - 1; i < j; i++) {
        const before = best[k - 1][i]?.cost ?? Infinity;
        if (before === Infinity) continue;
        const w = textWidth(words.slice(i, j).join(' '), size, bold, italic);
        if (w > width) continue;
        const cost = before + (width - w) ** 2;
        if (cost < row[j].cost) row[j] = { cost, from: i };
      }
    }
    best.push(row);
  }
  if (best[count][n].cost === Infinity) return undefined;
  const lines: string[] = [];
  for (let k = count, j = n; k > 0; k--) {
    const i = best[k][j].from;
    lines.unshift(words.slice(i, j).join(' '));
    j = i;
  }
  return lines;
}

/** `text` cut short with an ellipsis to fit `room`, or '' where not even
 *  that fits */
export function ellipsize(text: string, size: number, room: number, bold = false): string {
  if (textWidth(text, size, bold) <= room) return text;
  const chars = Array.from(text);
  const cut = (n: number) => chars.slice(0, n).join('').trimEnd() + '…';
  // The longest cut that fits, found by halves: a longer one is never
  // narrower, so this is the one trying each from the longest finds
  let lo = -1, hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(cut(mid), size, bold) <= room) lo = mid; else hi = mid - 1;
  }
  return lo < 0 ? '' : cut(lo);
}

/** The width of the widest of `lines` */
export function linesWidth(lines: readonly string[], size: number, bold = false, italic = false): number {
  let max = 0;
  for (const l of lines) max = Math.max(max, textWidth(l, size, bold, italic));
  return max;
}

/** The width of a line's runs, each in its own face and size */
export function runsWidth(runs: readonly TextRun[]): number {
  let w = 0;
  for (const r of runs) w += textWidth(r.text, r.size, r.bold, r.italic);
  return w;
}
