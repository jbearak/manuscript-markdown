// Whether the hidden text of a Word document stays hidden in the Markdown
// import writes. Judged by what it holds and where it goes, without a parse:
// export hides only an HTML comment or an image's Markdown, so other hidden
// text was made by hand. What makes one piece at a time enough is that each
// is closed: it holds nothing that a later one could end, or that ends what
// it's in, so the next is read where import put it. A piece that may not be
// is reported, not parsed to find out, as a parse of what someone else wrote
// can take gigabytes. imported-pictures.test.ts plants such text at random,
// and checks that export opens no file it names without a warning.
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';

/** Where a paragraph's hidden text goes */
export interface HiddenPlace {
  cell?: boolean;
  /** In a heading or the title */
  oneLine?: boolean;
  code?: boolean;
  /** In a note, a list item or a quote, or after one, where the spaces a
   *  paragraph starts with are written as &#32;, or put it in the item */
  indented?: boolean;
  /** In a paragraph with a tracked change, a highlight or a comment's range */
  change?: boolean;
  /** With no text in the paragraph but comments */
  alone?: boolean;
  /** At the paragraph's start */
  first?: boolean;
}

/** Text that opens and ends nothing, wherever it's read */
const plain = (text: string): boolean => !/[`${<[|\\]|==|~~~/.test(text);

/** What ends a tracked change, a highlight or a comment's range */
const CLOSER = /(?:\+\+|--|~~|==|<<)\}|~>|\{\/|==/;

/** Whether `text` ends each CriticMarkup span it starts, and starts each it
 *  ends, as export can pair one's start with an end in another paragraph
 *  before it reads the comments they're in */
function pairsCriticMarkup(text: string): boolean {
  const open: string[] = [];
  let ranges = 0;
  for (const [, start, end] of text.matchAll(/\{(\+\+|--|~~|==|>>|#|\/)|(\+\+|--|~~|==|<<)\}/g)) {
    // A heading's {#sec-x} starts no range
    if (start === '#') ranges++;
    else if (start === '/') { if (--ranges < 0) return false; }
    else if (start) open.push(start === '>>' ? '<<' : start);
    else if (open.pop() !== end) return false;
  }
  return open.length === 0;
}

/** A line of a comment amid a paragraph's text that starts no block, table,
 *  definition or equation. import indents one that would end the paragraph
 *  (see keepCommentInParagraph), but what reads lines before the paragraph,
 *  as a note's definition, can take that. */
const GOES_ON = /^[ \t]*(?:[\p{L}!("'\u2018\u201c]|\d+(?:[.,)]\S|(?![\d.)]))|-->|$)/u;

/** Whether `comment` hides what's in it: as an HTML block, where it
 *  `startsBlock` and is on the text's last line at its end (`endsText`), or
 *  in a paragraph's text */
function commentStays(comment: string, place: HiddenPlace, startsBlock: boolean, endsText: boolean): boolean {
  const content = comment.slice(4).replace(/-->$/, '');
  if (plain(content)) return true;
  if (!pairsCriticMarkup(content) || place.code || place.change && CLOSER.test(content) || place.cell && /\||--!>/.test(content)) return false;
  if (!content.includes('\n')) return true;
  if (place.cell || place.oneLine) return false;
  if (place.alone && startsBlock && endsText) return true;
  // After a comment that starts the line, whose block ends at the line's end
  if (place.first && !startsBlock) return false;
  const lines = content.split('\n').slice(1);
  return lines.every((line, k) => GOES_ON.test(line) && (/\S/.test(line) || k === lines.length - 1));
}

/** What of `text`, hidden comments side by side as import writes them, may
 *  not stay hidden: the images between them, and other pieces */
export function exposedText(text: string, place: HiddenPlace): { images: string[]; others: string[] } {
  const images: string[] = [], others: string[] = [];
  // Which export reads as the table it stands for
  if (text.includes(GRID_TABLE_PLACEHOLDER_PREFIX)) return { images, others: [text] };
  const starts = place.indented ? /^<!--/ : /^ {0,3}<!--/;
  // An HTML block, which export hides whole where it ends with a comment (see
  // htmlBlockKind), to the end of the line its first comment ends on
  if (place.alone && !place.cell && !place.oneLine && !place.code && !(place.change && CLOSER.test(text)) && pairsCriticMarkup(text) && starts.test(text) && !/^\s*<!---?>/.test(text)) {
    const end = text.indexOf('-->', text.indexOf('<!--') + 4);
    if (end !== -1 && !text.includes('\n', end) && text.trimEnd().endsWith('-->')) return { images, others };
  }
  const lastLine = text.lastIndexOf('\n');
  for (let at = 0; at < text.length;) {
    const open = text.indexOf('<!--', at);
    const between = text.slice(at, open === -1 ? text.length : open).trim();
    if (/^(?:!\[|<img\b)/i.test(between)) images.push(between);
    else if (!plain(between) || between.includes('\n')) others.push(between);
    if (open === -1) break;
    const empty = /^<!---?>/.exec(text.slice(open, open + 6));
    const close = text.indexOf('-->', open + 4);
    const end = empty ? open + empty[0].length : close === -1 ? text.length : close + 3;
    const comment = text.slice(open, end);
    if (!empty && (close === -1 ? !plain(comment.slice(4)) : !commentStays(comment, place, at === 0 && starts.test(text), lastLine < end))) others.push(comment);
    at = end;
  }
  return { images, others };
}

/** Whether an image's Markdown, `source`, leaves nothing open that hidden
 *  text after it could end */
export function closesItself(source: string, { cell, oneLine }: HiddenPlace): boolean {
  if ((cell || oneLine) && source.includes('\n') || cell && source.includes('|')) return false;
  if (/\{(?:\+\+|--|~~|==|>>|#)/.test(source)) return false;
  // Its attributes are its own
  if (/^<img\b/i.test(source)) return true;
  const left = source.replace(/\\[!-/:-@[-`{-~]/g, '').replace(/(?<!`)(`+)(?!`)[^`]*(?<!`)\1(?!`)/g, '')
    .replace(/(?<![\w$])\$(?![\s\d$])[^$]*\$(?![\w$])/g, '').replace(/\]\(\s*<[^<>\n]*>/, '');
  return !/`|(?<![\w$])\$(?![\s\d])|\$\$|==|<[A-Za-z/!?]/.test(left);
}

/** The files that directives in hidden `text` name, which export puts in the
 *  paper, by each name a directive's options could end */
export function filesNamed(text: string): string[] {
  const files: string[] = [];
  for (const [, quoted, bare] of text.matchAll(/<!--\s*(?:include|embed):[ \t]*(?:"([^"\n]{1,4096})"|([^\s">][^\n]{0,4096}))/gi)) {
    if (quoted) { files.push(quoted); continue; }
    const rest = bare.split('-->')[0].trim();
    files.push(rest, rest.split(/\s+(?=[\w-]+=)/)[0], rest.split(/\s/)[0]);
  }
  return files;
}
