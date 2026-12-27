// The HTML Markdown reads in a paragraph and as a block (CommonMark §§4.6, 6.6).

// Not \s, whose no-break space an unquoted value can hold, so a run of them
// could be read in more ways than there's time to try
const SPACE = '[ \\t\\n\\r\\f\\v]';
const VALUE = '(?:[^"\'=<>`\\x00-\\x20]+|\'[^\']*\'|"[^"]*")';
const ATTRIBUTE = '(?:' + SPACE + '+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:' + SPACE + '*=' + SPACE + '*' + VALUE + ')?)';
const OPEN_TAG = '<[A-Za-z][A-Za-z0-9\\-]*' + ATTRIBUTE + '*' + SPACE + '*\\/?>';
const CLOSE_TAG = '<\\/[A-Za-z][A-Za-z0-9\\-]*' + SPACE + '*>';
const COMMENT = '<!---?>|<!--(?:[^-]|-[^-]|--[^>])*-->';
const PROCESSING = '<[?][\\s\\S]*?[?]>';
const DECLARATION = '<![A-Za-z][^>]*>';
const CDATA = '<!\\[CDATA\\[[\\s\\S]*?\\]\\]>';

/** A tag, a comment, a processing instruction, a declaration or a CDATA
 *  section at a text's start */
export const HTML_TAG_RE = new RegExp('^(?:' + [OPEN_TAG, CLOSE_TAG, COMMENT, PROCESSING, DECLARATION, CDATA].join('|') + ')');
/** A tag alone */
export const HTML_OPEN_CLOSE_TAG_RE = new RegExp('^(?:' + OPEN_TAG + '|' + CLOSE_TAG + ')');

/** The names of the tags that start a block wherever they start a line */
export const HTML_BLOCK_NAMES = [
  'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption', 'center', 'col', 'colgroup',
  'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frame',
  'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr', 'html', 'iframe', 'legend', 'li', 'link',
  'main', 'menu', 'menuitem', 'nav', 'noframes', 'ol', 'optgroup', 'option', 'p', 'param', 'search', 'section',
  'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'title', 'tr', 'track', 'ul',
];

const HTML_TAG_AT = new RegExp(HTML_TAG_RE.source.replace(/^\^/, ''), 'y');

/** Where the comment, tag or the like that starts at `at` in `text` ends, as
 *  Markdown reads one, or -1 for none */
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

/**
 * For each offset of `src`, the offset of the `-->` that ends a comment
 * whose text starts there, as HTML_TAG_RE's pattern for a comment reads it, or -1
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
