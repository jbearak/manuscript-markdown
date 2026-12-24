// How much Markdown is parsed when import reads back what it writes (see
// imagesRead in md-to-docx.ts). What a crafted Word file hides can make a few
// kilobytes of it gigabytes of tokens: a row is filled up to as many cells as
// its table's header has, and a name the file has once, as a note's label,
// can be written, and then read as Markdown, hundreds of times. Export and
// the preview parse any amount, as before.
import MarkdownIt from 'markdown-it';
import { commentEnds } from './inline-html-comments';
import Token, { type Nesting } from 'markdown-it/lib/token.mjs';

/** Thrown past a limit, with a message that reads as an embed's limits */
export class TooMuchMarkdown extends Error {
  constructor() { super('it would have more than the Markdown import reads'); }
}

/** `block`, the most tokens of one parse of blocks, `blocks`, of all of them,
 *  as export parses a paper's blocks up to about 40 times, which bounds the
 *  time, and `inline`, of all the text in them, which export parses up to twice */
export interface ParseLimits { block: number; blocks: number; inline: number }

let limits: ParseLimits & { parses: WeakMap<object, number>; passed?: true } | undefined;

/** Says some of what `withParseLimits` reads couldn't be, where its error is
 *  caught. Another run of the same export might read it, as V8 and Bun's
 *  engine differ in how much a regex takes. */
export function couldNotRead(): void {
  if (limits) limits.passed = true;
}

/** The longest text both V8 and Bun's engine surely read the same with a
 *  regex that repeats a group. Past about 455,000 repeats Bun's finds no
 *  match, and V8's has an error, or reads on. */
const LONGEST_READ_ALIKE = 300_000;

/** Whether `text`, a line or a paragraph's text, may have an HTML tag longer
 *  than that, besides its quoted values and data URIs, which both read whole.
 *  A quoted value can have a < or a >, which end the tag here, so text with
 *  one is taken for a tag's too. */
export function mayReadUnlike(text: string): boolean {
  if (text.length <= LONGEST_READ_ALIKE) return false;
  const rest = text.replace(/=\s*(?:"[^"<>]*"|'[^'<>]*')|\bdata:[\w/+.;=-]{0,100},[\w+/=%]*/g, '');
  const quoted = /=\s*["']/.test(rest);
  return rest.split('<').some((run, k) => (k > 0 || quoted) && (quoted ? run.split('>') : [run.split('>', 1)[0]]).some(tag => tag.length > LONGEST_READ_ALIKE));
}

/** Whether `text`, a paragraph's, has an HTML comment longer than that */
function hasLongComment(text: string): boolean {
  if (text.length <= LONGEST_READ_ALIKE || !text.includes('<!--')) return false;
  const ends = commentEnds(text);
  for (let at = text.indexOf('<!--'); at !== -1; at = text.indexOf('<!--', at + 4)) if (ends[at + 4] - at > LONGEST_READ_ALIKE) return true;
  return false;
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
function countInlineToken(): void {
  if (limits && --limits.inline < 0) tooMuch();
}

// The parsers' states, which count each token they push, or that a rule makes
// itself, as markdown-it's own does for each URL and address it links. Each
// parser's are the same, so one of each does.
const { core: { State: Core }, block: { State: Block }, inline: { State: Inline } } = new MarkdownIt();
class CountedToken extends Token {
  constructor(type: string, tag: string, nesting: Nesting) {
    countInlineToken();
    super(type, tag, nesting);
  }
}
class CountedCore extends Core {}
class CountedBlock extends Block {
  push(type: string, tag: string, nesting: Nesting) {
    if (limits) countBlockTokens(this.tokens, 1);
    return super.push(type, tag, nesting);
  }
}
class CountedInline extends Inline {
  constructor(...args: ConstructorParameters<typeof Inline>) {
    super(...args);
    if (limits && (mayReadUnlike(args[0]) || hasLongComment(args[0]))) couldNotRead();
  }
  push(type: string, tag: string, nesting: Nesting) {
    countInlineToken();
    return super.push(type, tag, nesting);
  }
}
CountedCore.prototype.Token = CountedInline.prototype.Token = CountedToken;

/** A markdown-it plugin that counts its tokens, for each parser that reads a
 *  whole paper */
export function countsTokens(md: MarkdownIt): void {
  md.core.State = CountedCore;
  md.block.State = CountedBlock;
  md.inline.State = CountedInline;
}
