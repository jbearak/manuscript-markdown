// How much Markdown is parsed when import reads back what it writes (see
// imagesRead in md-to-docx.ts). What a crafted Word file hides can make a few
// kilobytes of it gigabytes of tokens: a row is filled up to as many cells as
// its table's header has, and a name the file has once, as a note's label,
// can be written, and then read as Markdown, hundreds of times. Export and
// the preview parse any amount, as before. parse-limits.ts counts the tokens.
// This has no markdown-it, as the bundles that read embeds have none.

/** Thrown past a limit, with a message that reads as an embed's limits */
export class TooMuchMarkdown extends Error {
  constructor() { super('it would have more than the Markdown import reads'); }
}

/** `block`, the most tokens of one parse of blocks, `blocks`, of all of them,
 *  as export parses a paper's blocks up to about 40 times, which bounds the
 *  time, `inline`, of all the text in them, which export parses up to twice,
 *  and `tables`, of what reading tables, and writing text again, takes. Those
 *  are apart, as a table's cell takes some 20 of these to read as an embed,
 *  whose room text would take a gigabyte more in. And `notes`, the most
 *  notes, each of which takes a parser of its own, so as long as some 200
 *  tokens, `data`, how much base64 of images the Markdown has, and
 *  `characters`, how long the rest is, where a line end takes as much as some
 *  more. */
export interface ParseLimits { block: number; blocks: number; inline: number; tables: number; notes?: number; data?: number; characters?: number }

/** What a tag's regex repeats a group for: each of its characters, a quoted
 *  value as one, or each attribute, as markdown-it's do */
type TagRepeats = 'characters' | 'attributes';

let limits: ParseLimits & { left: number; largest: number; parses: WeakMap<object, number>; passed?: true; tags: Partial<Record<TagRepeats, { text: string; lengths: Int32Array }>> } | undefined;

/** Whether this is within withParseLimits */
export const readingBack = (): boolean => limits !== undefined;

/** Says some of what `withParseLimits` reads couldn't be, where its error is
 *  caught. Another run of the same export might read it, as V8 and Bun's
 *  engine differ in how much a regex takes. */
export function couldNotRead(): void {
  if (limits) limits.passed = true;
}

/** The longest path import resolves of what hidden text brings in, more than
 *  most disks take. Node takes as long as the square of one's length, as of
 *  x/../x/../ again and again. */
export const LONGEST_PATH = 4096;

/** The longest text both V8 and Bun's engine surely read the same with a
 *  regex that repeats a group. Past about 455,000 repeats Bun's finds no
 *  match, and V8's has an error, or reads on. */
export const LONGEST_READ_ALIKE = 300_000;

/** How many times at most a tag's regex repeats a group from each offset of
 *  `text`, outside quotes, to the next > outside them, or -1 where there's
 *  none. Whitespace is before each attribute. */
function tagLengths(text: string, repeats: TagRepeats): Int32Array {
  const lengths = new Int32Array(text.length + 1).fill(-1);
  const next: Record<string, number> = { '"': -1, "'": -1 };
  for (let at = text.length - 1; at >= 0; at--) {
    const character = text[at];
    let after = at + 1;
    if (character === '"' || character === "'") {
      after = next[character] === -1 ? text.length : next[character] + 1;
      next[character] = at;
    }
    if (character === '>') lengths[at] = 0;
    else if (lengths[after] !== -1) lengths[at] = lengths[after] + (repeats === 'characters' || /\s/.test(character) ? 1 : 0);
  }
  return lengths;
}

/** Says a tag of `text` whose attributes start at `from` couldn't be read
 *  where its regex repeats a group more than both engines read. Each regex
 *  that repeats a group for a tag's attributes needs this. */
export function readsTagFrom(text: string, from: number, repeats: TagRepeats): void {
  if (!limits || text.length - from <= LONGEST_READ_ALIKE) return;
  let tags = limits.tags[repeats];
  if (tags?.text !== text) tags = limits.tags[repeats] = { text, lengths: tagLengths(text, repeats) };
  // An equal string that's another object takes the time of all its text to
  // compare, at each of its tags, so the next is compared to this one
  else tags.text = text;
  if (tags.lengths[from] > LONGEST_READ_ALIKE) couldNotRead();
}

/** readsTagFrom for each tag of `text`, whose name `name` matches */
export function readsTags(text: string, name: RegExp, repeats: TagRepeats): void {
  if (!limits || text.length <= LONGEST_READ_ALIKE) return;
  for (const tag of text.matchAll(name)) readsTagFrom(text, tag.index + tag[0].length, repeats);
}

/** Says there's too much to read, and stops */
export function tooMuch(): never {
  couldNotRead();
  throw new TooMuchMarkdown();
}

/** What `read` returns. Throws TooMuchMarkdown past the limits, also where
 *  `read` caught that itself, or another error (see couldNotRead). */
export function withParseLimits<T>({ block, blocks, inline, tables, notes, data = 0, characters = 0 }: ParseLimits, read: () => T): T {
  const outer = limits;
  const own: typeof limits = limits = { block, blocks, inline, tables, notes, left: MOST - characters * TEXT_TOKENS.character - data * TEXT_TOKENS.data, largest: 0, parses: new WeakMap(), tags: {} };
  try {
    if (own.left < 0) tooMuch();
    const out = read();
    if (own.passed) throw new TooMuchMarkdown();
    return out;
  } finally { limits = outer; }
}

/** The most tokens read back together, however much the document shows: some
 *  2 GB, of the 4 GB Node has. A token of text takes as much as four of a
 *  table's, or two of text that's written again, or of blocks, of which the
 *  largest parse's count, or 20 characters, as export keeps several copies. */
const MOST = 2_000_000;
const TEXT_TOKENS = { text: 1, table: 0.25, block: 0.5, copy: 0.5, character: 0.05, data: 0.01 };

/** Counts `tokens` more of a parse of blocks, `parse`, any object that is
 *  that parse's alone, before they're made */
export function countBlockTokens(parse: object, tokens: number): void {
  if (!limits) return;
  const counted = (limits.parses.get(parse) ?? 0) + tokens;
  limits.parses.set(parse, counted);
  limits.blocks -= tokens;
  if (counted > limits.largest) {
    limits.left -= (counted - limits.largest) * TEXT_TOKENS.block;
    limits.largest = counted;
  }
  if (counted > limits.block || limits.blocks < 0 || limits.left < 0) tooMuch();
}

function count(limit: 'inline' | 'tables', tokens: number, of: keyof typeof TEXT_TOKENS): void {
  if (!limits) return;
  limits[limit] -= tokens;
  limits.left -= tokens * TEXT_TOKENS[of];
  if (limits[limit] < 0 || limits.left < 0) tooMuch();
}

/** Says there's too much to read where there are more than `notes` */
export function countNotes(notes: number): void {
  if (notes > (limits?.notes ?? Infinity)) tooMuch();
}

/** Counts `tokens` more of the tokens of text */
export function countInlineToken(tokens = 1): void {
  count('inline', tokens, 'text');
}

/** Counts `tokens` more for a table: 1.5 for a cell, and half of one for a
 *  run in it, each time its HTML is read, some four times */
export function countTable(tokens: number): void {
  count('tables', tokens, 'table');
}

/** Counts a path or a URL made of `length` characters, as each link in a
 *  section takes a copy of its folder's name */
export function countPath(length: number): void {
  count('tables', length / 64, 'copy');
}

/** Characters written again that take as much as a token, as the parse takes
 *  some 20 times as much as they do */
const COPIED = 12;

/** Counts `length` characters that are written again before the parse */
export function countCopied(length: number): void {
  count('tables', length / COPIED, 'copy');
}

/** The base64 of a data URI, on one line or more, which reads as one word.
 *  Not the = at its end, as text such as ==a== takes more. */
const IMAGE_DATA = /\bdata:[\w/.+;=-]{0,200};base64,([A-Za-z0-9+/\n]+)/gi;

/** How much base64 of data URIs `text` has. It takes far less to read than
 *  other text does, and a paper's images can have tens of millions. */
export function dataLength(text: string): number {
  let length = 0;
  for (const [, data] of text.matchAll(IMAGE_DATA)) length += data.length;
  return length;
}

/** How many characters `text` counts as where it's written again, 20 of its
 *  base64 as one */
export const copiedLength = (text: string): number => limits ? text.length - 0.95 * dataLength(text) : text.length;

/** Counts the HTML an embed writes: each line and each tag takes as much as a
 *  token */
export function countHtml(html: string): void {
  if (!limits) return;
  let tokens = 0;
  for (let k = 0; k < html.length; k++) {
    if (html[k] === '<' || html[k] === '\n') tokens++;
  }
  count('tables', tokens, 'table');
  limits.left -= dataLength(html) * TEXT_TOKENS.data;
  countCopied(copiedLength(html));
}

/** How many more characters countCopied takes */
export const copiesLeft = (): number => limits ? COPIED * Math.min(limits.tables, limits.left / TEXT_TOKENS.copy) : Infinity;

/** Counts a table's cell of a value, formatted as `length` characters */
export function countValue(length: number): void {
  count('tables', 1 + length / 8, 'table');
}

/** Counts the numbers of a table's cell, `text`, before each is formatted to
 *  `digits`, which can be 1,000. Two take as much as a token, and so do some
 *  sixteen characters before, or eight digits after. Regexes repeat a group
 *  for each number too. */
export function countNumbers(text: string, digits: number): void {
  if (!limits) return;
  let numbers = 0;
  for (let k = 0, digit = false; k < text.length; k++) {
    const was = digit;
    digit = text[k] >= '0' && text[k] <= '9';
    if (digit && !was) numbers++;
  }
  if (numbers > LONGEST_READ_ALIKE) tooMuch();
  count('tables', numbers * (0.5 + digits / 8) + text.length / 16, 'table');
}
