// The cells of the pipe and grid tables Markdown is parsed for, each a few
// tokens. A row is filled up to as many as its header has, and a row of bars
// alone has one for each, so a few kilobytes of hidden text in a crafted Word
// file can ask for millions. Import reads back the Markdown it writes (see
// imagesRead in md-to-docx.ts), so it limits them there. Export and the
// preview read any number, as before.
import type MarkdownIt from 'markdown-it';
import table from 'markdown-it/lib/rules_block/table.mjs';

/** Thrown past the limit, with a message that reads as an embed's limits */
export class TooManyCells extends Error {
  constructor() { super('its tables would have more than the cells import reads'); }
}

let limits: { each: number; left: number; parses: WeakMap<object, number> } | undefined;

/** What `read` returns, which throws TooManyCells where the tables of one
 *  parse have more than `each` cells, or of all its parses more than `all` */
export function withCellLimits<T>(each: number, all: number, read: () => T): T {
  const outer = limits;
  limits = { each, left: all, parses: new WeakMap() };
  try { return read(); } finally { limits = outer; }
}

/** Counts `cells` more of `parse`, any object that is that parse's alone,
 *  before they're made */
export function countCells(parse: object, cells: number): void {
  if (!limits) return;
  const counted = (limits.parses.get(parse) ?? 0) + cells;
  limits.parses.set(parse, counted);
  limits.left -= cells;
  if (counted > limits.each || limits.left < 0) throw new TooManyCells();
}

/** A markdown-it plugin that counts those of pipe tables, for every parser of whole tables */
export function countsCells(md: MarkdownIt): void {
  md.block.ruler.at('table', (state, startLine, endLine, silent) => {
    if (!limits || silent) return table(state, startLine, endLine, silent);
    // Each as the rule writes it, as one table alone can have millions
    const push = state.push;
    state.push = (type, tag, nesting) => {
      if (type === 'th_open' || type === 'td_open') countCells(state.tokens, 1);
      return push.call(state, type, tag, nesting);
    };
    try { return table(state, startLine, endLine, silent); } finally { state.push = push; }
  }, { alt: ['paragraph', 'reference'] });
}
