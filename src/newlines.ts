// The line ends Markdown has, which our parser's normalize rule, by this, and
// markdown-it's turn into \n before they read any block: a \r\n, a \r alone
// or a \n.
const NEWLINES_RE = /\r\n?|\n/g;

/** `text` with each line end markdown-it reads as \n, as it reads it. Each
 *  step before markdown-it, on export and in the preview, reads the text
 *  after this, so it splits lines where markdown-it does. Line numbers stay
 *  the same, as each line end is one */
export function normalizeNewlines(text: string): string {
  return text.includes('\r') ? text.replace(NEWLINES_RE, '\n') : text;
}

/** Split at each line ending, keeping the CR of CRLF so a line's length
 *  plus one still advances to the next line in the original source. */
export function splitLinesKeepingOffsets(text: string): string[] {
  return text.split(/\n|\r(?!\n)/);
}
