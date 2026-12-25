// The fences of a custom style block, which export (top level and list
// items), import's checks of what export reads as a directive, and the
// preview all read with this one function, so they agree on what a fence is.

/** A comment that is a style block's fence: an opening one, a closing one,
 *  or a block on one line, with its text between its fences */
export type StyleFence =
  | { kind: 'open'; style: string }
  | { kind: 'close' }
  | { kind: 'inline'; style: string; content: string };

const START_RE = /^<!--\s*style:/i;
const CLOSE_RE = /^<!--\s*\/style\s*-->$/i;

/** The end of a pattern for a directive with a value, after its colon: as
 *  \s*(.+?)\s*-->$ reads it, but not each run of spaces from each of them */
export const DIRECTIVE_VALUE = String.raw`\s*(\S(?:.*\S)?|.(?=[\n\r\u2028\u2029]*-->$))\s*-->$`;

/** The style that `text`, from its `style:` to the --> after it, names, on
 *  one line, without the space around it, or where that's all there is, its
 *  last */
function styleName(text: string): string | undefined {
  const name = text.trim();
  return name ? /[\n\r\u2028\u2029]/.test(name) ? undefined : name : /[^\n\r\u2028\u2029](?=[\n\r\u2028\u2029]*$)/.exec(text)?.[0];
}

/** What fence of a style block `comment` is, with the space around it
 *  ignored, or undefined if none. Reads it once, as a pattern for all of it
 *  reads each run of spaces from each of its spaces, of which a comment can
 *  hold any number. */
export function styleFence(comment: string): StyleFence | undefined {
  const text = comment.trim();
  if (CLOSE_RE.test(text)) return { kind: 'close' };
  const start = START_RE.exec(text)?.[0].length;
  const end = start === undefined ? -1 : text.indexOf('-->', start);
  const style = end === -1 ? undefined : styleName(text.slice(start, end));
  if (style === undefined) return undefined;
  if (end + 3 === text.length) return { kind: 'open', style };
  const close = text.lastIndexOf('<!--');
  return close > end && CLOSE_RE.test(text.slice(close)) ? { kind: 'inline', style, content: text.slice(end + 3, close) } : undefined;
}
