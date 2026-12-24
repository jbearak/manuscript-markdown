// The base64 of data URIs, which import leaves most of out of the Markdown it
// reads back (see addHiddenImages in converter.ts). It can't name a file, and
// a paper's images can have tens of millions of characters of it.

/** The fewest characters of a line, but the last, that base64 is wrapped to */
export const BASE64_LINE = 20;

/** What stands for the middle of some base64, with how much was there: of
 *  letters and digits, so it reads as the base64 does */
const CUT = /cutBase64x(\d{1,9})x/g;

/** How much of each end is kept. A line or a path with some is still longer
 *  than any that is one's of a table, or than import resolves (see
 *  LONGEST_PATH), and nothing before or after it reads otherwise. */
const KEPT = 2500;

const BASE64 = /\bdata:[\w/.+;=-]{0,200};base64,/gi;
const RUN = /[A-Za-z0-9+/\n]+/y;
const LINE = new RegExp('[A-Za-z0-9+/]{' + BASE64_LINE + ',}', 'y');

/** Where base64 from `from` ends: at its line's end, or that of the last of
 *  the lines it's wrapped to, each of BASE64_LINE characters or more, but its last */
function base64End(text: string, from: number): number {
  RUN.lastIndex = from;
  if (!RUN.test(text)) return from;
  const last = RUN.lastIndex;
  let end = text.indexOf('\n', from);
  while (end !== -1 && end < last) {
    LINE.lastIndex = end + 1;
    if (!LINE.test(text)) return end;
    end = LINE.lastIndex;
    if (text[end] !== '\n') return end;
  }
  return last;
}

/** The longest line of `text` that is a grid table's border, as a cell of
 *  one is read by where its characters are */
function widestBorder(text: string): number {
  let widest = 0;
  for (const [line] of text.matchAll(/\+[-=:+]{3,}/g)) widest = Math.max(widest, line.length);
  return widest;
}

/** `text` without the middle of its data URIs' base64, where that is long */
export function withoutBase64(text: string): string {
  const parts: string[] = [];
  let from = 0;
  const kept = Math.max(KEPT, widestBorder(text));
  for (const { 0: { length }, index } of text.matchAll(BASE64)) {
    const start = index + length;
    if (start < from) continue;
    const end = base64End(text, start);
    if (end - start <= 2 * kept + 100) continue;
    parts.push(text.slice(from, start + kept), 'cutBase64x' + (end - start - 2 * kept) + 'x');
    from = end - kept;
  }
  return parts.length ? parts.join('') + text.slice(from) : text;
}

/** Whether base64 was left out of `text` */
const isCut = (text: string): boolean => text.includes('cutBase64x');

/** The places in `text` where base64 was left out, and how much more was
 *  there, as V8 and Bun's engine read a long tag, comment or equation apart.
 *  A paper can have the same words of its own, which make it no shorter. */
export function cutsOf(text: string): Array<{ at: number; length: number }> {
  return Array.from(text.matchAll(CUT), ({ 0: cut, 1: length, index }) => ({ at: index, length: Math.max(0, Number(length) - cut.length) }));
}

/** How long `text` was with its base64 */
export function fullLength(text: string): number {
  let length = text.length;
  if (isCut(text)) for (const cut of cutsOf(text)) length += cut.length;
  return length;
}
