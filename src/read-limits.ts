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
 *  time, and `inline`, of all the text in them, which export parses up to twice */
export interface ParseLimits { block: number; blocks: number; inline: number }

let limits: ParseLimits & { parses: WeakMap<object, number>; passed?: true; tags?: { text: string; lengths: Int32Array } } | undefined;

/** Says some of what `withParseLimits` reads couldn't be, where its error is
 *  caught. Another run of the same export might read it, as V8 and Bun's
 *  engine differ in how much a regex takes. */
export function couldNotRead(): void {
  if (limits) limits.passed = true;
}

/** The longest text both V8 and Bun's engine surely read the same with a
 *  regex that repeats a group. Past about 455,000 repeats Bun's finds no
 *  match, and V8's has an error, or reads on. */
export const LONGEST_READ_ALIKE = 300_000;

// An image's data URI in Markdown or a quoted src
const IMAGE_DATA_RE = /(\]\([ \t]*<?|<img\b(?:[^<>"']|"[^"]{0,2000}"|'[^']{0,2000}'){0,1000}?=\s*["'])data:[\w+/=%.;,:~!*'&?@#-]*/gi;

/** `text` without its images' data URIs, but for one that math or code may
 *  go on over, from its tag to the rest of its line */
function withoutImageData(text: string): string {
  const signOrLineEnd = /[$`\n]/g;
  return text.replace(IMAGE_DATA_RE, (image, before: string, at: number) => {
    if (!/[$`]/.test(before)) return before;
    signOrLineEnd.lastIndex = at + image.length;
    const [next] = signOrLineEnd.exec(text) ?? [];
    return next === '$' || next === '`' ? image : before;
  });
}

/** Whether a line of `text` is longer than that but for images' data URIs, as
 *  a long equation or a grid table's border, which only V8 reads as one */
export function hasEndlessLine(text: string): boolean {
  return text.length > LONGEST_READ_ALIKE && withoutImageData(text).split('\n').some(line => line.length > LONGEST_READ_ALIKE);
}

/** How many characters there are outside quotes from each offset of `text`
 *  to the next > outside them, each quoted value counted as one, as the
 *  regexes of a tag's attributes repeat a group, or -1 where there's none */
function tagLengths(text: string): Int32Array {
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
    else if (lengths[after] !== -1) lengths[at] = lengths[after] + 1;
  }
  return lengths;
}

/** Says a tag of `text` whose attributes start at `from` couldn't be read
 *  where it's longer than both engines read. Each regex that repeats a group
 *  for a tag's attributes needs this. */
export function readsTagFrom(text: string, from: number): void {
  if (!limits || text.length - from <= LONGEST_READ_ALIKE) return;
  if (limits.tags?.text !== text) limits.tags = { text, lengths: tagLengths(text) };
  // An equal string that's another object takes the time of all its text to
  // compare, at each of its tags, so the next is compared to this one
  else limits.tags.text = text;
  if (limits.tags.lengths[from] > LONGEST_READ_ALIKE) couldNotRead();
}

/** readsTagFrom for each tag of `text`, whose name `name` matches */
export function readsTags(text: string, name: RegExp): void {
  if (!limits || text.length <= LONGEST_READ_ALIKE) return;
  for (const tag of text.matchAll(name)) readsTagFrom(text, tag.index + tag[0].length);
}

function tooMuch(): never {
  couldNotRead();
  throw new TooMuchMarkdown();
}

/** What `read` returns. Throws TooMuchMarkdown past the limits, also where
 *  `read` caught that itself, or another error (see couldNotRead). */
export function withParseLimits<T>({ block, blocks, inline }: ParseLimits, read: () => T): T {
  const outer = limits;
  const own: typeof limits = limits = { block, blocks, inline, parses: new WeakMap() };
  try {
    const out = read();
    if (own.passed) throw new TooMuchMarkdown();
    return out;
  } finally { limits = outer; }
}

/** Counts `tokens` more of a parse of blocks, `parse`, any object that is
 *  that parse's alone, before they're made */
export function countBlockTokens(parse: object, tokens: number): void {
  if (!limits) return;
  const counted = (limits.parses.get(parse) ?? 0) + tokens;
  limits.parses.set(parse, counted);
  limits.blocks -= tokens;
  if (counted > limits.block || limits.blocks < 0) tooMuch();
}

/** Counts one more of the tokens of text */
export function countInlineToken(): void {
  if (limits && --limits.inline < 0) tooMuch();
}
