import type MarkdownIt from 'markdown-it';
import { HTML_TAG_RE } from 'markdown-it/lib/common/html_re.mjs';
import html_inline from 'markdown-it/lib/rules_inline/html_inline.mjs';

/** What a zero-width space of the author's in a comment is in the comment's
 *  hidden run in Word, a private-use character no one sees there, as one of
 *  its own starts each comment, which import tells them by */
const HELD_SPACE = '\uF20B';
/** What export writes before each comment and image it hides, an invisible plus
 *  sign, before the zero-width spaces that start it, and one it reads as that
 *  (see readHiddenText in converter.ts). The author's own, as MathML has
 *  between a number and its fraction, has none after it. */
export const HIDDEN_START = '\u2064', HIDDEN_START_RE = /\u2064(?=\u200B|$)/;
export const holdZeroWidthSpaces = (text: string): string => text.replace(/\u200B/g, HELD_SPACE);
export const zeroWidthSpacesHeld = (text: string): string => text.replaceAll(HELD_SPACE, '\u200B');

/**
 * Read a comment in a paragraph's text, `<!-- ... -->`, as markdown-it's
 * html_inline does, in time linear in the text. Its regex reads the text
 * after each `<!--` to the end where no comment ends, and to read a comment
 * that ends in a paragraph of many that don't, as `a <!-- --->` many times,
 * which markdown-it reads as text, took time past the square of their
 * number. And V8's runs out of stack in a comment of some ten million
 * characters, as one with a picture's data. So did a `<?` or `<!A` that
 * nothing ends, as in 1<?<3. Preview and Word export must install the same
 * rule.
 */
export function linearInlineComments(md: MarkdownIt): void {
  const ends = new WeakMap<object, { src: string; last: Map<string, number> }>();
  md.inline.ruler.at('html_inline', (state, silent) => {
    const pos = state.pos;
    // Look for the end of each kind of tag once per inline state.
    const other = /^<(?:\?|!(?:[A-Za-z]|\[CDATA\[))/.exec(state.src.slice(pos, pos + 9))?.[0];
    if (other) {
      const end = other[1] === '?' ? '?>' : other[2] === '[' ? ']]>' : '>';
      let found = ends.get(state);
      if (found?.src !== state.src) ends.set(state, found = { src: state.src, last: new Map() });
      if (!found.last.has(end)) found.last.set(end, state.src.lastIndexOf(end));
      if (found.last.get(end)! < pos + other.length) return false;
    }
    // markdown-it's own rule reads anything else
    if (!state.md.options.html || pos + 2 >= state.posMax || !state.src.startsWith('<!--', pos)
      || state.src.startsWith('<!-->', pos) || state.src.startsWith('<!--->', pos)) return html_inline(state, silent);
    // Where no comment ends, html_inline reads none, as its regex matches
    // nothing else at a <!--
    const end = commentEndsOf(state)[pos + 4];
    if (end === -1) return false;
    if (!silent) state.push('html_inline', '', 0).content = state.src.slice(pos, end + 3);
    state.pos = end + 3;
    return true;
  });
}

/** Where the comment, tag or the like that starts at `at` in `text` ends, as
 *  markdown-it reads one, or -1 for none */
export function htmlTagEnd(text: string, at: number): number {
  if (!text.startsWith('<!--', at) || text.startsWith('<!-->', at) || text.startsWith('<!--->', at)) {
    HTML_TAG_AT.lastIndex = at;
    return HTML_TAG_AT.test(text) ? HTML_TAG_AT.lastIndex : -1;
  }
  // By the steps of commentEnds, from its start on
  for (let k = text.indexOf('-', at + 4); k !== -1; k = text.indexOf('-', k)) {
    if (text[k + 1] !== '-') k += 2;
    else if (text[k + 2] === '>') return k + 3;
    else k += 3;
  }
  return -1;
}

/** Whether `text` is one HTML comment as the browser reads one, to its first
 *  --> or --!>, or, where `open`, one with no end */
export function isWholeComment(text: string, open = false): boolean {
  if (!text.startsWith('<!--')) return false;
  const empty = /^<!---?>/.exec(text)?.[0];
  if (empty && (empty === text || open)) return empty === text;
  const end = /--!?>/g;
  end.lastIndex = 4;
  return end.test(text) ? end.lastIndex === text.length : open;
}

/** What `text`, hidden comments as Markdown has them, holds outside them:
 *  nothing, or as an HTML block can, text and images. Past the last -->,
 *  where no comment ends, a <!-- isn't searched for one */
export function outsideHiddenComments(text: string): string {
  const end = text.lastIndexOf('-->') + 3;
  return end < 3 ? text : text.slice(0, end).replace(/<!--(?:-?>|[^]*?-->)/g, '') + text.slice(end);
}

const HTML_TAG_AT = new RegExp(HTML_TAG_RE.source.replace(/^\^/, ''), 'y');

const statesEnds = new WeakMap<object, { src: string; ends: Int32Array }>();

/** commentEnds of an inline state's text, all of it, which html_inline
 *  reads past the state's end, found once for the state */
function commentEndsOf(state: { src: string }): Int32Array {
  let found = statesEnds.get(state);
  if (!found || found.src !== state.src) statesEnds.set(state, found = { src: state.src, ends: commentEnds(state.src) });
  return found.ends;
}

/**
 * For each offset of `src`, the offset of the `-->` that ends a comment
 * whose text starts there, as markdown-it's comment regex reads it, or -1
 * for none. The regex, `<!--(?:[^-]|-[^-]|--[^>])*-->`, takes a character
 * that isn't a -, a - and one that isn't, or two and one that isn't a >,
 * and which it takes from an offset is the only one it can, so the steps
 * from each offset are one path, which ends at the first --> it starts a
 * step at, as none of the three takes a --> there, or at a - it can't take,
 * at the text's end. So each offset's end is its next step's, found from
 * the text's end back.
 */
export function commentEnds(src: string): Int32Array {
  const length = src.length;
  const ends = new Int32Array(length + 1);
  ends[length] = -1;
  for (let at = length - 1; at >= 0; at--) {
    if (src.charCodeAt(at) !== 0x2D) ends[at] = ends[at + 1];
    else if (at + 1 >= length) ends[at] = -1;
    else if (src.charCodeAt(at + 1) !== 0x2D) ends[at] = ends[at + 2];
    else if (at + 2 >= length) ends[at] = -1;
    else if (src.charCodeAt(at + 2) === 0x3E) ends[at] = at;
    else ends[at] = ends[at + 3];
  }
  return ends;
}
