// Counts the tokens markdown-it makes, and what it reads that V8 and Bun's
// engine may read differently, toward read-limits.ts's limits
import MarkdownIt from 'markdown-it';
import Token, { type Nesting } from 'markdown-it/lib/token.mjs';
import { cutsOf, fullLength } from './image-data';
import { commentEnds } from './inline-html-comments';
import { LONGEST_READ_ALIKE, couldNotRead, countBlockTokens, countInlineToken, readingBack, readsTags } from './read-limits';

/** Whether `text`, a paragraph's, has an HTML comment longer than both
 *  engines surely read */
function hasLongComment(text: string): boolean {
  if (!text.includes('<!--')) return false;
  const ends = commentEnds(text);
  // The base64 left out from each offset where some is to the text's end
  const cuts = cutsOf(text);
  for (let k = cuts.length - 2; k >= 0; k--) cuts[k].length += cuts[k + 1].length;
  const after = (at: number) => {
    let low = 0, high = cuts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cuts[middle].at < at) low = middle + 1; else high = middle;
    }
    return cuts[low]?.length ?? 0;
  };
  for (let at = text.indexOf('<!--'); at !== -1; at = text.indexOf('<!--', at + 4)) {
    const end = ends[at + 4];
    if (end !== -1 && end - at + after(at) - after(end) > LONGEST_READ_ALIKE) return true;
  }
  return false;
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
    countBlockTokens(this.tokens, 1);
    return super.push(type, tag, nesting);
  }
}
class CountedInline extends Inline {
  constructor(...args: ConstructorParameters<typeof Inline>) {
    super(...args);
    const [text] = args;
    if (!readingBack() || fullLength(text) <= LONGEST_READ_ALIKE) return;
    if (hasLongComment(text)) couldNotRead();
    readsTags(text, /<[A-Za-z][A-Za-z0-9-]*(?=\s)/g, 'attributes');
  }
  push(type: string, tag: string, nesting: Nesting) {
    // An image has its alt text's tokens too, in a list of their own
    countInlineToken(type === 'image' ? 2 : 1);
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
