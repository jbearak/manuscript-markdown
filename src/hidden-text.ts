// Whether the hidden text of a Word document stays hidden in the Markdown
// import writes. Export hides only an HTML comment or an image's Markdown, so
// other hidden text was made by hand, and is reported. So is a piece that may
// not be closed: one that holds what a later piece could end, or what ends
// the text it's in. As each piece before is closed, the next is read where
// import put it. The paper isn't read back to find out, as a parse of what
// someone else wrote can take gigabytes: a comment is judged by its text,
// and an image by what export reads of it in a paragraph of a few words.
// imported-pictures.test.ts plants such text at random, and checks that
// export opens no file it names without a warning.
import { parseEmbedDirective } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { parseMd, type MdRun } from './md-to-docx-parse';

/** Where a paragraph's hidden text goes */
export interface HiddenPlace {
  cell?: boolean;
  /** In a heading or the title */
  oneLine?: boolean;
  code?: boolean;
  /** Its first line is after a quote's prefix or a list item's marker */
  marked?: boolean;
  /** Written on the line of the paragraph before, after a tracked break */
  goesOn?: boolean;
  /** An image in a tracked change or a comment's range, which import
   *  writes no comment in */
  change?: boolean;
  /** With no text in the paragraph but comments */
  alone?: boolean;
  /** At the paragraph's start, but for spaces */
  start?: boolean;
  /** At the paragraph's start, with no spaces before it */
  first?: boolean;
  /** After a comment in the paragraph, which can have started an HTML block,
   *  one that ends at its line's end */
  after?: boolean;
  /** At a line's start, but for spaces */
  line?: boolean;
  /** With something after it in the paragraph */
  followed?: boolean;
  /** With only plain text after it in the paragraph, with nothing in it that
   *  could end what the piece leaves open */
  last?: boolean;
}

/** Text that opens nothing and names nothing, wherever it's read */
const plain = (text: string): boolean => !/[`${<[|\\]|~~~/.test(text);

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

/** Whether a line amid a paragraph's text, in a comment or an image, starts
 *  no block, table, definition or equation. import indents a comment's that
 *  would end the paragraph (see keepCommentInParagraph), but what reads lines
 *  before the paragraph, as a note's definition, can take that. Nor the
 *  heading that import takes a bibliography from (see SOURCES_HEADING_RE). */
function goesOn(line: string): boolean {
  return !/^Sources\s*$/.test(line) && /^[ \t]*(?:[A-Za-z!("']|\[(?![^\]]*\]:)|[^\p{ASCII}\s]|\d+(?:[.,)]\S|(?![\d.)]))|-->|$)/u.test(line);
}
const linesGoOn = (text: string): boolean => {
  const lines = text.split('\n').slice(1);
  return lines.every((line, k) => goesOn(line) && (/\S/.test(line) || k === lines.length - 1));
};

/** Whether `comment` hides what's in it: as an HTML block, where it
 *  `startsBlock` and is on the text's last line at its end (`endsText`), or
 *  in a paragraph's text */
function commentStays(comment: string, place: HiddenPlace, startsBlock: boolean, endsText: boolean): boolean {
  const content = comment.slice(4).replace(/-->$/, '');
  // Inline Markdown reads past a ---> to the next -->
  if (place.code || content.endsWith('-') && !(place.alone && startsBlock)) return false;
  // Over lines, it can end early, and leave == open
  if (plain(content) && !(content.includes('\n') && content.includes('=='))) return true;
  if (!pairsCriticMarkup(content) || place.cell && /\||--!>/.test(content)) return false;
  if (!content.includes('\n')) return true;
  if (place.cell || place.oneLine) return false;
  if (place.alone && startsBlock && endsText) return true;
  // Spaces before it can be written as &#32;, or put it in a list before
  if (place.after || place.start && !startsBlock) return false;
  return linesGoOn(content);
}

/** `text` without the whitespace and zero-width spaces around it, from each
 *  end, as a regex would read each run of them from each of its characters */
function trimmed(text: string): string {
  let from = 0, to = text.length;
  while (from < to && /[\s\u200B]/.test(text[from])) from++;
  while (to > from && /[\s\u200B]/.test(text[to - 1])) to--;
  return text.slice(from, to);
}

/** What of `text`, hidden comments side by side as import writes them, may
 *  not stay hidden: the images between them, and other pieces */
export function exposedText(text: string, place: HiddenPlace): { images: string[]; others: string[] } {
  const images: string[] = [], others: string[] = [];
  // Which export reads as the table it stands for, or which can end a fence
  if (place.code || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX)) return { images, others: [text] };
  // An HTML block, which export hides whole where it ends with a comment (see
  // htmlBlockKind), to the end of the line its first comment ends on
  if (place.alone && place.first && !place.cell && !place.oneLine && !DIRECTIVE.test(text) && pairsCriticMarkup(text) && /^<!--(?!-?>)/.test(text)) {
    const end = text.indexOf('-->', 4);
    if (end !== -1 && !text.includes('\n', end) && text.trimEnd().endsWith('-->')) return { images, others };
  }
  const lastLine = text.lastIndexOf('\n');
  for (let at = 0; at < text.length;) {
    const open = text.indexOf('<!--', at);
    const space = text.slice(at, open === -1 ? text.length : open), between = trimmed(space);
    if (/^(?:!\[|<img\b)[^\u200B]*$/i.test(between)) images.push(between);
    // Nor a line end, after which a comment starts a block
    else if (between || space.includes('\n')) others.push(between || text);
    if (open === -1) break;
    const empty = /^<!---?>/.exec(text.slice(open, open + 6));
    const close = text.indexOf('-->', open + 4);
    const end = empty ? open + empty[0].length : close === -1 ? text.length : close + 3;
    const comment = text.slice(open, end);
    // A directive ends with its line, whatever --> is before that
    const directive = at === 0 && place.line && DIRECTIVE.test(comment) && (place.followed || /^[^\S\n]*\S/.test(text.slice(end)));
    if (!empty && (close === -1 || directive || !commentStays(comment, at === 0 ? place : { ...place, after: true }, !!place.first && open === 0, lastLine < end))) others.push(comment);
    at = end;
  }
  return { images, others };
}

/** What export reads as a directive, on a line of its own */
const DIRECTIVE = /^<!--\s*(?:embed|include):/;

/** The runs export reads in `markdown`, those in its spans in their place */
function runsRead(markdown: string): MdRun[][] {
  const flat = (runs: MdRun[] = []): MdRun[] => runs.flatMap(run => run.type.startsWith('critic_') && run.type !== 'critic_comment' ? [...flat(run.innerRuns), ...flat(run.newRuns)] : [run]);
  return parseMd(markdown, []).map(token => token.type === 'paragraph' ? flat(token.runs) : []);
}

/** Text that could open or end something after an image's own start */
const SPECIAL = /[`$\n]|==|\{(?:\+\+|--|~~|>>|#|\/)|(?:\+\+|--|~~|<<)\}|~>|<[A-Za-z/!?]/;
/** The longest image import reads so, but for its data, and the most text in
 *  all, some seconds */
const LONGEST_READ = 5000, MOST_READ = 2_000_000;

/** Judges images' Markdown, for one import: whether each leaves nothing open
 *  that hidden text after it could end, and ends nothing it's in, by what
 *  export reads of it in a paragraph with a comment after it that holds such
 *  an end */
export function imageJudge(): (source: string, place: HiddenPlace, loose?: boolean) => boolean {
  let left = MOST_READ;
  const judged = new Map<string, boolean>();
  const reads = (markdown: string, comment?: string) => {
    left -= markdown.length + 100;
    if (left < 0) return false;
    const paragraphs = runsRead(markdown);
    const runs = paragraphs.flat().filter(run => run.type !== 'comment_range_start' && run.type !== 'comment_range_end');
    const shown = runs.filter(run => run.type === 'text').map(run => run.text).join('').replace(/\s+/g, '');
    const others = runs.filter(run => run.type !== 'text');
    return paragraphs.length === markdown.split('\n\n').length && shown === 'xy' && others[0]?.type === 'image'
      && (comment ? others.length === 2 && others[1].type === 'html_comment' && others[1].text === comment : others.length === 1);
  };
  const stays = (source: string, place: HiddenPlace): boolean => {
    if (place.code || (place.cell || place.oneLine) && source.includes('\n') || place.cell && source.includes('|') || place.after && source.includes('\n')
      || !linesGoOn(source) || !pairsCriticMarkup(source)) return false;
    if (!SPECIAL.test(source.slice(1))) return true;
    // An image's data is one word, but for the = at its end
    const image = source.replace(/(;base64,)[A-Za-z0-9+/]{100,}/g, '$1A');
    if (image.length > LONGEST_READ) return false;
    const ends = new Set(image.match(/`+/g));
    if (ends.size > 20) return false;
    if (image.includes('$')) ends.add('$').add('$$');
    if (image.includes('==')) ends.add('==');
    if (/[{}]|~>/.test(image)) for (const end of ['++}', '--}', '~~}', '==}', '<<}', '~>', '{/1}']) ends.add(end);
    if (/<[A-Za-z/!?]/.test(image.slice(1))) for (const end of ['">', "'>", ' >', '?>', ']]>']) ends.add(end);
    for (const end of ends) {
      const comment = '<!-- ' + [end, 'a' + end, end + 'b', end].join(' ') + ' -->';
      if (!place.last && !reads('x' + image + comment + 'y', comment) || !reads('x\n\n' + image + '\n\ny' + comment, comment)) return false;
    }
    return !place.change || ['{++ ++}', '{-- --}', '{== ==}', '{~~a~> ~~}'].every(span => { const [start, end] = span.split(' '); return reads(start + 'x' + image + 'y' + end); });
  };
  return (source, place, loose = false) => {
    // One between comments is parsed after this, as export writes none there
    if (loose && (source.length > LONGEST_READ || (left -= source.length + 100) < 0)) return false;
    const key = [place.cell, place.oneLine, place.code, place.change, place.after, place.last].map(Number).join() + source;
    const known = judged.get(key) ?? stays(source, place);
    judged.set(key, known);
    return known;
  };
}

/** The files that directives in hidden `text` name, which export puts in the
 *  paper: those that start a line of it, the first if that starts the line it
 *  goes on (`line`), to its first --> or the line's end */
export function filesNamed(text: string, line = true): string[] {
  const files: string[] = [];
  for (const written of (line ? text : text.slice((text.indexOf('\n') + 1 || text.length))).split('\n')) {
    const directive = written.trim();
    if (!DIRECTIVE.test(directive)) continue;
    const close = directive.indexOf('-->');
    for (const comment of new Set([(close === -1 ? directive : directive.slice(0, close)) + '-->', directive.replace(/(?:-->)?$/, '-->')])) {
      const path = parseEmbedDirective(comment)?.path;
      if (path) files.push(path);
    }
  }
  return files;
}
