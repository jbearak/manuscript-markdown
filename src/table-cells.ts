// The empty cells a pipe table's rows are filled up with, to as many as its
// header has: up to 65,536 a table, which a kilobyte of Markdown can ask for.
// Import reads back the Markdown it writes (see imagesRead in md-to-docx.ts),
// which a crafted Word file's hidden text can fill with such tables, so it
// limits them in all. The tables import writes have every cell, and export
// and the preview read any others as before.
import type MarkdownIt from 'markdown-it';
import table from 'markdown-it/lib/rules_block/table.mjs';

/** Thrown past the limit, with a message that reads as an embed's limits */
export class TooManyEmptyCells extends Error {
  constructor() { super('its tables would have more than the empty cells import reads'); }
}

let left: number | undefined;

/** What `read` returns, which throws TooManyEmptyCells where the tables it
 *  parses have more than `limit` empty cells added */
export function withEmptyCellLimit<T>(limit: number, read: () => T): T {
  const outer = left;
  left = limit;
  try { return read(); } finally { left = outer; }
}

/** A markdown-it plugin that counts them, in every parser of whole tables */
export function countsEmptyCells(md: MarkdownIt): void {
  md.block.ruler.at('table', (state, startLine, endLine, silent) => {
    if (left !== undefined && left < 0) throw new TooManyEmptyCells();
    const from = state.tokens.length;
    if (!table(state, startLine, endLine, silent)) return false;
    if (left !== undefined && !silent) {
      // Three tokens a cell, and a few a row, less those between bars
      const written = state.src.slice(state.bMarks[startLine], state.eMarks[state.line - 1]).split('|').length + state.line - startLine;
      left -= Math.max(0, (state.tokens.length - from) / 3 - 2 * (state.line - startLine) - 2 - written);
      if (left < 0) throw new TooManyEmptyCells();
    }
    return true;
  }, { alt: ['paragraph', 'reference'] });
}
