// The frontmatter's font, size, style and code color settings, as the CSS of
// the page HTML export writes. What the paper doesn't set stays as PAGE_CSS
// has it, whose other sizes are in proportion to the text's, so this follows
// Word's defaults (see resolveFontOverrides) in none of them. A page names
// its fonts and holds none, so each has others of its kind after it.

import { fontFamily, fontStyleCss } from '../font-family';
import type { Frontmatter } from '../frontmatter';
import { resolveAtIndex } from '../md-to-docx-styles';

/** A font and a size in points as declarations, of those given */
export function fontCss(font: string | undefined, size: number | undefined): string[] {
  return [...font ? ['font-family: ' + fontFamily(font)] : [], ...size === undefined ? [] : ['font-size: ' + size + 'pt']];
}

/** The declarations of the title's paragraph `index` */
export function titleLineCss({ titleFont, titleFontSize, titleFontStyle }: Frontmatter, index: number): string[] {
  const style = resolveAtIndex(titleFontStyle, index);
  return [...fontCss(resolveAtIndex(titleFont, index), resolveAtIndex(titleFontSize, index)), ...style ? fontStyleCss(style) : []];
}

/** The rules that go after PAGE_CSS. The preview writes header-font-style's. */
export function fontSettingsCss(settings: Frontmatter): string {
  let css = '';
  const rule = (selector: string, declarations: string[]) => {
    if (declarations.length) css += selector + ' { ' + declarations.join('; ') + '; }\n';
  };
  rule('body', fontCss(settings.font, settings.fontSize));
  for (let i = 0; i < 6; i++) {
    rule('h' + (i + 1) + ':not(.title)', fontCss(resolveAtIndex(settings.headerFont, i), resolveAtIndex(settings.headerFontSize, i)));
  }
  rule('table', fontCss(settings.tableFont, settings.tableFontSize));
  // A code block's size alone, as in Word: code in a line is in proportion to its text
  rule('pre', fontCss(undefined, settings.codeFontSize));
  const { codeBackgroundColor: background, codeBlockInset } = settings;
  const shaded = background !== 'none' && background !== 'transparent';
  rule('pre, code', [
    ...settings.codeFont ? ['font-family: ' + fontFamily(settings.codeFont, 'monospace')] : [],
    ...settings.codeFontColor ? ['color: #' + settings.codeFontColor] : [],
    ...background ? ['background: ' + (shaded ? '#' + background : 'none')] : [],
  ]);
  // Word's border, in eighths of a point, and its space to the text
  if (codeBlockInset && shaded) rule('pre', ['padding: ' + (codeBlockInset / 8 + 8) + 'pt']);
  return css;
}
