// The cells of the pipe tables Markdown is parsed for, each three tokens. A
// row is filled up to as many as its header has, and a row of bars alone has
// one for each, so a few kilobytes of hidden text in a crafted Word file can
// ask for millions. Import reads back the Markdown it writes (see imagesRead
// in md-to-docx.ts), so it limits them there. Export and the preview read any
// number, as before.
import type MarkdownIt from 'markdown-it';
import table from 'markdown-it/lib/rules_block/table.mjs';

/** Thrown past the limit, with a message that reads as an embed's limits */
export class TooManyCells extends Error {
  constructor() { super('its tables would have more than the cells import reads'); }
}

let left: number | undefined;

/** What `read` returns, which throws TooManyCells where the tables it parses
 *  have more than `limit` cells in all, each counted at each parse */
export function withCellLimit<T>(limit: number, read: () => T): T {
  const outer = left;
  left = limit;
  try { return read(); } finally { left = outer; }
}

/** A markdown-it plugin that counts them, for every parser of whole tables */
export function countsCells(md: MarkdownIt): void {
  md.block.ruler.at('table', (state, startLine, endLine, silent) => {
    if (left === undefined || silent) return table(state, startLine, endLine, silent);
    // Each as the rule writes it, as one table alone can have millions
    const push = state.push;
    state.push = (type, tag, nesting) => {
      if ((type === 'th_open' || type === 'td_open') && --left! < 0) throw new TooManyCells();
      return push.call(state, type, tag, nesting);
    };
    try { return table(state, startLine, endLine, silent); } finally { state.push = push; }
  }, { alt: ['paragraph', 'reference'] });
}
