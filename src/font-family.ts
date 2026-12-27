// Fonts as CSS names them, from the names a paper's settings give, with
// others of the same kind after each, for a computer that doesn't have it.

// Serif and monospaced fonts' names, without spaces, in lower case
const SERIF = /serif|roman|georgia|cambria|caladea|garamond|palatino|baskerville|bookantiqua|bookman|centuryschoolbook|constantia|didot|minion|charter|sabon|caslon|bodoni|hoefler|newyork|literata|merriweather|sourceserif|notoserif|ptserif|crimson|lora/;
const MONO = /mono|courier|consol|menlo|monaco|code|inconsolata|lucidaconsole|andale/;

export type FontKind = 'serif' | 'sans-serif' | 'monospace';

/** The kind of the font named `name`, by its name, which says so of few sans-serif ones */
export function fontKind(name: string): FontKind {
  const key = name.toLowerCase().replace(/[\s_-]+/g, '');
  if ((SERIF.test(key) || /^times(?:$|new)/.test(key)) && !/sansserif|sans$/.test(key)) return 'serif';
  return MONO.test(key) ? 'monospace' : 'sans-serif';
}

/** What each kind falls back on */
export const FONT_STACKS: Record<FontKind, string> = {
  serif: 'Charter, "Bitstream Charter", "Source Serif 4", Cambria, "Times New Roman", serif',
  'sans-serif': '"Helvetica Neue", Arial, "Liberation Sans", sans-serif',
  monospace: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

/** `text` as a CSS string, which nothing in it ends, nor a <style> it's in */
export function cssString(text: string): string {
  return '"' + text.replace(/[^\p{L}\p{N} _.,'-]/gu, ch => '\\' + ch.codePointAt(0)!.toString(16) + ' ') + '"';
}

/** A font-family's value for the font named `name` */
export function fontFamily(name: string, kind = fontKind(name)): string {
  return cssString(name) + ', ' + FONT_STACKS[kind];
}

/** What a header-font-style or title-font-style value, normalized (see
 *  normalizeFontStyle), sets: all of the style, on or off, as in Word */
export function fontStyleCss(style: string): string[] {
  // 'smallcaps' has 'allcaps' in it
  const small = style.includes('smallcaps');
  return [
    'font-weight: ' + (style.includes('bold') ? 'bold' : 'normal'),
    'font-style: ' + (style.includes('italic') ? 'italic' : 'normal'),
    'text-decoration: ' + (style.includes('underline') ? 'underline' : 'none'),
    'font-variant: ' + (small ? 'small-caps' : 'normal'),
    'text-transform: ' + (!small && style.includes('allcaps') ? 'uppercase' : 'none'),
    'text-align: ' + (style.includes('center') ? 'center' : 'left'),
  ];
}
