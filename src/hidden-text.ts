// Whether the hidden text of a Word document stays hidden in the Markdown
// import writes. Export hides only an HTML comment or an image's Markdown, so
// other hidden text was made by hand, and is reported. So is a piece that may
// not be closed: one that holds what a later piece could end, or what ends
// the text it's in. As each piece before is closed, the next is read where
// import put it. The text of the paper isn't read back to find out, as a
// parse of what someone else wrote can take gigabytes: a comment is judged by
// its own text, and an image by what export reads of it in a paragraph of a
// few words. Only what turns on the start of a line is looked for in what
// import wrote, and only its blocks are read, by export's parser: a hidden
// directive (filesRead), or a comment that may stay hidden only as an HTML
// block (amidLines).
// imported-pictures.test.ts plants such text at random, and checks that
// export opens no file it names without a warning. No regular expression
// here repeats over text of any length, as over a picture's data, which
// overflows the stack of V8, which VS Code runs, at some millions.
import { LEADING_CRITIC_BREAK_RE, restoreCriticLineBreaks } from './critic-markup';
import { documentEmbeds, parseEmbedDirective } from './embed-preprocess';
import { frontmatterRange } from './frontmatter';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { literalBlocksRead, parseMd, type MdRun } from './md-to-docx-parse';

/** Where a paragraph's hidden text goes */
export interface HiddenPlace {
  cell?: boolean;
  /** In a heading or the title */
  oneLine?: boolean;
  /** In a code block, or after a {{< of Word's text that isn't closed, which
   *  takes what's after it as a shortcode's key, where it's read as text */
  code?: boolean;
  /** An image in a tracked change or a comment's range, which import
   *  writes no comment in */
  change?: boolean;
  /** With no text in the paragraph but comments */
  alone?: boolean;
  /** After Word's text with a [ that it doesn't close, which can start a
   *  citation that ends at a ] in what's hidden */
  bracket?: boolean;
  /** With an @ since that [ */
  cited?: boolean;
  /** Right after a word with a // in it, as a URL's, which can take the start
   *  of a comment for its user's name, up to an @ */
  url?: boolean;
  /** At the paragraph's start, but for spaces */
  start?: boolean;
  /** At the paragraph's start, with no spaces before it */
  first?: boolean;
  /** After a comment in the paragraph, which can have started an HTML block,
   *  one that ends at its line's end, or after a tracked paragraph break */
  after?: boolean;
  /** With only plain text after it in the paragraph, with nothing in it that
   *  could end what the piece leaves open */
  last?: boolean;
}

/** Whether export takes some of `text` for a mark of its own, as a grid
 *  table or a line end, or it's written with a line end that isn't here */
const holdsMark = (text: string): boolean => text.includes('\r') || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX) || restoreCriticLineBreaks(text) !== text;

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
  let at = 0;
  while (line[at] === ' ' || line[at] === '\t') at++;
  if (line[at] === '[') return !line.startsWith(']:', line.indexOf(']', at));
  return line.trimEnd() !== 'Sources' && /^(?:[A-Za-z!("']|[^\p{ASCII}\s]|\d{1,15}(?:[.,)]\S|(?![\d.)]))|-->|$)/u.test(line.slice(at, at + 20));
}
const linesGoOn = (text: string): boolean => {
  const lines = text.split('\n').slice(1);
  return lines.every((line, k) => goesOn(line) && (/\S/.test(line) || k === lines.length - 1));
};

/** Whether each line of an image starts nothing that what's after it, what
 *  reads lines before the paragraph or a list it's in, as import indents none
 *  of them there, could make of it. Whether one ends a paragraph anywhere, as
 *  a - does, export's parser says (see imageJudge). */
const imageLinesGoOn = (source: string): boolean => {
  const lines = source.split('\n').slice(1);
  return lines.every((line, k) => {
    const text = line.trim();
    if (!text) return k === lines.length - 1;
    // Nor a table's border, or all its columns' lines
    return /[^|:+=\- \t]/.test(text) && text !== 'Sources'
      && !/^(?:\[[^\]]{0,1000}\]:|\\(?:begin|end)\{|\$\$|:::|~~~|```|\{\{<|<!--|\d{1,9}[.)](?:\s|$))/.test(text);
  });
};

/** Whether `text`'s last word, after others as `url` says, has a // in it */
export function endsInUrl(text: string, url = false): boolean {
  let from = text.length;
  while (from > 0 && /\S/.test(text[from - 1])) from--;
  return from === 0 && url || text.includes('//', from);
}

/** Whether `comment` hides what's in it amid a paragraph's text, or at the
 *  paragraph's start, where it `startsBlock` */
function commentStays(comment: string, place: HiddenPlace, startsBlock: boolean): boolean {
  const content = comment.slice(4).replace(/-->$/, '');
  // Inline Markdown reads past a ---> to the next -->, and reads a <!--a@b.c>
  // as an email's address
  const address = comment.slice(4, comment.indexOf('>'));
  if (place.code || content.endsWith('-') || address.length < content.length && address.includes('@') && !/[\s<]/.test(address)) return false;
  if (place.url && comment.split(/\s/, 1)[0].includes('@')) return false;
  const bracket = place.bracket ? comment.lastIndexOf(']') : -1;
  if (bracket !== -1 && (place.cited || comment.slice(0, bracket).includes('@'))) return false;
  // Over lines, it can end early, and leave == open
  if (plain(content) && !(content.includes('\n') && content.includes('=='))) return true;
  if (!pairsCriticMarkup(content) || place.cell && /\||--!>/.test(content)) return false;
  if (!content.includes('\n')) return true;
  if (place.cell || place.oneLine || LEADING_CRITIC_BREAK_RE.test(content)) return false;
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
 *  not stay hidden: the images between them, and other pieces. Or `block`, all
 *  of it, where it stays hidden only if it starts a line of what import
 *  writes (see amidLines). */
export function exposedText(text: string, place: HiddenPlace): { images: string[]; others: string[]; block?: string } {
  const images: string[] = [], others: string[] = [];
  // Which can end a fence
  if (place.code || holdsMark(text)) return { images, others: [text] };
  // An HTML block, which export hides whole where it ends with a comment (see
  // htmlBlockKind), to the end of the line its first comment ends on
  if (place.alone && place.first && !place.cell && !place.oneLine && pairsCriticMarkup(text) && /^<!--(?!-?>)/.test(text)) {
    const end = text.indexOf('-->', 4);
    if (end !== -1 && !text.includes('\n', end) && text.trimEnd().endsWith('-->')) {
      const amid = exposedText(text, { ...place, alone: false });
      return amid.images.length || amid.others.length ? { images, others, block: text } : amid;
    }
  }
  let { url, cited } = place;
  for (let at = 0; at < text.length;) {
    const open = text.indexOf('<!--', at);
    if (open !== -1) url = endsInUrl(text.slice(at, open), url);
    const space = text.slice(at, open === -1 ? text.length : open), between = trimmed(space);
    if (/^(?:!\[|<img\b)/i.test(between) && !between.includes('\u200B')) images.push(between);
    // Nor a line end, after which a comment starts a block
    else if (between || space.includes('\n')) others.push(between || text);
    if (open === -1) break;
    const empty = /^<!---?>/.exec(text.slice(open, open + 6));
    const close = text.indexOf('-->', open + 4);
    const end = empty ? open + empty[0].length : close === -1 ? text.length : close + 3;
    const comment = text.slice(open, end);
    if (!empty && (close === -1 || !commentStays(comment, { ...place, url, cited, after: place.after || at > 0 }, !!place.first && open === 0))) others.push(comment);
    url = endsInUrl(comment, url);
    cited ||= comment.includes('@');
    at = end;
  }
  return { images, others };
}

/** The runs export reads in `markdown`, those in its spans in their place */
function runsRead(markdown: string): MdRun[][] {
  const flat = (runs: MdRun[] = []): MdRun[] => runs.flatMap(run => run.type.startsWith('critic_') && run.type !== 'critic_comment' ? [...flat(run.innerRuns), ...flat(run.newRuns)] : [run]);
  return parseMd(markdown, []).map(token => token.type === 'paragraph' ? flat(token.runs) : []);
}

/** Text that could open or end something after an image's own start */
const SPECIAL = /[`$\n]|\[-?@|==|\{(?:\+\+|--|~~|>>|#|\/)|(?:\+\+|--|~~|<<)\}|~>|<[A-Za-z/!?]/;
/** The longest image import reads so, but for its data, and the most text in
 *  all, some seconds, where a parse can take time in the square of the text */
const LONGEST_READ = 20_000, MOST_READ = 2_000_000;

/** What a data URI can hold that opens or ends something out of it */
const LOUD_DATA = /[`$[\]\\\n]|==|\{[-+~=>#/{]|[-+~=<]\}|~>|-->|<(?:[!?]|img\b)/i;

/** `source` with each data URI's data as one word, but for the = at its end,
 *  where it can't open or end anything, and long stretches of words shorter */
function shortened(source: string): string {
  let out = '', from = 0;
  for (let at = source.indexOf('data:'); at !== -1; at = source.indexOf('data:', from)) {
    const quote = /["']/.test(source[at - 1] ?? '') ? source[at - 1] : undefined;
    let end = quote ? source.indexOf(quote, at) : at;
    if (end === -1) break;
    if (!quote) while (end < source.length && !/[\s)>]/.test(source[end])) end++;
    const data = at + source.slice(at, end).indexOf(',') + 1;
    let last = end;
    while (source[last - 1] === '=') last--;
    const quiet = data > at && data < last && !LOUD_DATA.test(source.slice(data, last));
    out += quiet ? source.slice(from, data) + 'A' + source.slice(last, end) : source.slice(from, end);
    from = end;
  }
  out += source.slice(from);
  return out.replace(/([\w .,;:%+/-]{20})[\w .,;:%+/-]{60,1000}(?=[\w .,;:%+/-]{20})/g, '$1');
}

/** Judges images' Markdown, for one import: whether each leaves nothing open
 *  that hidden text after it could end, and ends nothing it's in, by what
 *  export reads of it in a paragraph with a comment after it that holds such
 *  an end */
export function imageJudge(): (source: string, place: HiddenPlace, loose?: boolean) => boolean {
  let left = MOST_READ;
  const judged = new Map<string, boolean>();
  const spent = (length: number) => (left -= 100 + length + length * length / 5000) < 0;
  // As in a citation that ends at its ], whose text after that is the paper's
  const readsCited = (image: string, comment: string) => ['[@', '[@x '].every(start => {
    const runs = spent(image.length) ? [] : runsRead(start + image + comment + 'y').flat();
    return runs.some(run => run.type === 'html_comment' && run.text === comment);
  });
  const reads = (markdown: string, comment?: string) => {
    if (spent(markdown.length)) return false;
    const paragraphs = runsRead(markdown);
    const runs = paragraphs.flat().filter(run => run.type !== 'comment_range_start' && run.type !== 'comment_range_end');
    const shown = runs.filter(run => run.type === 'text').map(run => run.text).join('').replace(/\s+/g, '');
    const others = runs.filter(run => run.type !== 'text');
    return paragraphs.length === markdown.split('\n\n').length && shown === 'xy' && others[0]?.type === 'image'
      && (comment ? others.length === 2 && others[1].type === 'html_comment' && others[1].text === comment : others.length === 1);
  };
  const stays = (source: string, place: HiddenPlace): boolean => {
    if (place.code || holdsMark(source) || (place.cell || place.oneLine) && source.includes('\n') || place.cell && source.includes('|') || place.after && source.includes('\n')
      || !imageLinesGoOn(source) || !pairsCriticMarkup(source)) return false;
    // A shortcode it opens can take what's after it
    if (place.bracket && /!\[|<img\b/i.test(source.slice(1)) || /\{\{<(?![^{}\n]{0,1000}>\}\})/.test(source)) return false;
    if (!SPECIAL.test(source.slice(1))) return true;
    const image = shortened(source);
    if (image.length > LONGEST_READ) return false;
    const ends = new Set(image.match(/`+/g));
    if (ends.size > 20) return false;
    if (image.includes('$')) ends.add('$').add('$$');
    if (image.includes('==')) ends.add('==');
    if (/\[-?@/.test(image)) ends.add(']');
    if (/[{}]|~>/.test(image)) for (const end of ['++}', '--}', '~~}', '==}', '<<}', '~>', '{/1}']) ends.add(end);
    if (/<[A-Za-z/!?]/.test(image.slice(1))) for (const end of ['">', "'>", ' >', '?>', ']]>']) ends.add(end);
    for (const end of ends) {
      const comment = '<!-- ' + [end, 'a' + end, end + 'b', end].join(' ') + ' -->';
      if (!place.last && !reads('x' + image + comment + 'y', comment) || place.bracket && !readsCited(image, comment) || !reads('x\n\n' + image + '\n\ny' + comment, comment)) return false;
    }
    return !place.change || ['{++ ++}', '{-- --}', '{== ==}', '{~~a~> ~~}'].every(span => { const [start, end] = span.split(' '); return reads(start + 'x' + image + 'y' + end); });
  };
  return (source, place, loose = false) => {
    // One between comments is parsed after this, as export writes none there
    if (loose && (source.length > LONGEST_READ || spent(source.length))) return false;
    const key = [place.cell, place.oneLine, place.code, place.change, place.bracket, place.after, place.last].map(Number).join() + source;
    const known = judged.get(key) ?? stays(source, place);
    judged.set(key, known);
    return known;
  };
}

/** A line without the prefixes of the quotes, lists and notes it's in */
function unprefixed(line: string): string {
  const prefix = /[ \t>]{1,1000}|(?:[-*+]|\d{1,9}[.)]|\[\^[^\]]{1,1000}\]:)(?=[ \t])/y;
  let at = 0;
  while (prefix.test(line)) at = prefix.lastIndex;
  return line.slice(at).trimEnd();
}

/** How much of a block tells it from others, over how many lines */
const START = 500, START_LINES = 10;

/** Which of `blocks` export doesn't read as an HTML block, wherever they are
 *  in `texts`, the paper and its sections' files as import wrote them, so may
 *  not stay hidden (see exposedText): as where a tracked break puts one after
 *  the text of the paragraph before. Each has to be read as one as often as
 *  its start is there out of code, as another like it can be a block where it
 *  isn't. */
export function amidLines(blocks: ReadonlySet<string>, texts: Iterable<string>): string[] {
  if (!blocks.size) return [];
  const linesAfter = (lines: string[], k: number) => lines.slice(k + 1, k + START_LINES).map(line => '\n' + unprefixed(line).slice(0, START)).join('');
  const startOf = (line: string, after: string) => (line.slice(0, START).trimEnd() + after).slice(0, START);
  const lookedFor = new Map([...blocks].map(block => { const lines = block.split('\n', START_LINES); return [block, startOf(lines[0], linesAfter(lines, 0))]; }));
  // How many more of each start export reads as a block's, or code, than are there
  const starts = new Map([...lookedFor.values()].map(start => [start, 0]));
  const lengths = new Set([...starts.keys()].map(start => start.length));
  const count = (line: string, after: string, by: number) => {
    const start = startOf(line, after);
    const found = new Set([start]);
    // Or where more is after its end, as a Word comment on it
    for (let end = start.indexOf('-->'); end !== -1; end = start.indexOf('-->', end + 3)) if (lengths.has(end + 3)) found.add(start.slice(0, end + 3));
    for (const one of found) if (starts.has(one)) starts.set(one, starts.get(one)! + by);
  };
  const countEach = (text: string, by: number) => text.split('\n').forEach((line, k, lines) => {
    let at = line.indexOf('<!--');
    if (at === -1) return;
    const after = linesAfter(lines, k);
    for (; at !== -1; at = line.indexOf('<!--', at + 4)) count(line.slice(at), after, by);
  });
  const read = new Set<string>();
  for (const text of texts) {
    const body = text.slice(frontmatterRange(text)?.bodyStart ?? 0);
    countEach(body, -1);
    for (const { code, text: block } of literalBlocksRead(body)) {
      if (code) { countEach(block, 1); continue; }
      const lines = block.trimEnd().split('\n').map(unprefixed);
      if (!lines[0].startsWith('<!--')) continue;
      count(lines[0], linesAfter(lines, 0), 1);
      const whole = lines.join('\n');
      // To its end, and where a Word comment on it holds a --> too
      for (const end of [whole.indexOf('-->', 4), whole.lastIndexOf('-->')]) read.add(whole.slice(0, end + 3));
    }
  }
  return [...blocks].filter(block => starts.get(lookedFor.get(block)!)! < 0 || !read.has(block.split('\n').map(unprefixed).join('\n')));
}

/** The files that the include and embed directives in hidden text name, of
 *  those export reads in `text`, the paper or a section's file as import wrote
 *  it, where `isOwn` tells import's own */
export function filesRead(text: string, isOwn: (directive: string) => boolean): string[] {
  // Most papers have none, so aren't parsed for it
  const mayRead = (line: string) => {
    const note = line.startsWith('[^') ? line.indexOf(']') + 1 : 0;
    const source = line[note] === ':' ? line.slice(note + 1) : line;
    return /embed|include/i.test(source) && !isOwn(source.trim()) && parseEmbedDirective(source) !== null;
  };
  if (!text.split('\n').some(mayRead)) return [];
  return documentEmbeds(text).filter(({ source }) => !isOwn(source.trim())).map(({ directive }) => directive.path);
}
