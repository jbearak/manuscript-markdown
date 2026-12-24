// How much Markdown is parsed when import reads back what it writes (see
// imagesRead in md-to-docx.ts). What a crafted Word file hides can make a few
// kilobytes of it gigabytes of tokens: a row is filled up to as many cells as
// its table's header has, and a name the file has once, as a note's label,
// can be written, and then read as Markdown, hundreds of times. Export and
// the preview parse any amount, as before.
import MarkdownIt from 'markdown-it';

/** Thrown past a limit, with a message that reads as an embed's limits */
export class TooMuchMarkdown extends Error {
  constructor() { super('it would have more than the Markdown import reads'); }
}

/** `block`, the most tokens of one parse of blocks, `blocks`, of all of them,
 *  as export parses a paper's blocks up to about 40 times, which bounds the
 *  time, and `inline`, of all the text in them, which export parses twice */
export interface ParseLimits { block: number; blocks: number; inline: number }

let limits: ParseLimits & { parses: WeakMap<object, number> } | undefined;

/** What `read` returns, which throws TooMuchMarkdown past the limits */
export function withParseLimits<T>({ block, blocks, inline }: ParseLimits, read: () => T): T {
  const outer = limits;
  limits = { block, blocks, inline, parses: new WeakMap() };
  try { return read(); } finally { limits = outer; }
}

/** Counts `tokens` more of a parse of blocks, `parse`, any object that is
 *  that parse's alone, before they're made */
export function countBlockTokens(parse: object, tokens: number): void {
  if (!limits) return;
  const counted = (limits.parses.get(parse) ?? 0) + tokens;
  limits.parses.set(parse, counted);
  limits.blocks -= tokens;
  if (counted > limits.block || limits.blocks < 0) throw new TooMuchMarkdown();
}

// The parsers' states, which count each token pushed. Each parser's are the
// same, so one of each does.
const { block: { State: Block }, inline: { State: Inline } } = new MarkdownIt();
class CountedBlock extends Block {
  push(type: string, tag: string, nesting: -1 | 0 | 1) {
    if (limits) countBlockTokens(this.tokens, 1);
    return super.push(type, tag, nesting);
  }
}
class CountedInline extends Inline {
  push(type: string, tag: string, nesting: -1 | 0 | 1) {
    if (limits && --limits.inline < 0) throw new TooMuchMarkdown();
    return super.push(type, tag, nesting);
  }
}

/** A markdown-it plugin that counts its tokens, for each parser that reads a
 *  whole paper */
export function countsTokens(md: MarkdownIt): void {
  md.block.State = CountedBlock;
  md.inline.State = CountedInline;
}
