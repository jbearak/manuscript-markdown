// A line end in CriticMarkup's text, while Markdown is read, which would
// otherwise end the paragraph the change is in (see preprocessCriticMarkup in
// critic-markup.ts). In private use characters, as Markdown's reading turns
// \u0000 into \uFFFD. Here, as the parser ends a bare link at one, too.
export const CRITIC_BREAK_SENTINEL = '\uE000';
/** A blank line in it */
export const PARA_PLACEHOLDER = CRITIC_BREAK_SENTINEL + 'PARA' + CRITIC_BREAK_SENTINEL;
/** A line end in it */
export const LINE_PLACEHOLDER = CRITIC_BREAK_SENTINEL + 'LINE' + CRITIC_BREAK_SENTINEL;
export const CRITIC_BREAK_RE = new RegExp(CRITIC_BREAK_SENTINEL + '(?:PARA|LINE)' + CRITIC_BREAK_SENTINEL, 'g');

export function endsAtCriticBreak(text: string, at: number): boolean {
  return text.startsWith(LINE_PLACEHOLDER, at) || text.startsWith(PARA_PLACEHOLDER, at);
}
