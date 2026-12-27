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
