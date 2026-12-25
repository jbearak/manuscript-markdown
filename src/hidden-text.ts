// What hidden text in a Word document would have the next export read.
// Export hides only an HTML comment or the Markdown of an image it couldn't
// embed, and import writes that in the Markdown as it is. Text made by hand
// can name a file there that isn't the paper's, which the next export would
// put in Word. Import says to check any on other lines than a comment's, as
// export writes none (isOneComment). For the rest, as a comment can come apart
// by where it is or by one before it, import has export's own parser read what
// it wrote, and imported-pictures.ts warns of the files it finds.
//
// Import reads no other file. A data file's is a table or an error, which
// end a list the same way. A Markdown file it didn't write can leave a list
// open or not, so it reads the paper both ways, and says to check a comment
// that the list's levels, which it doesn't know, could bring apart. What else
// such a file has is the author's.
//
// A parse can take time in the square of a paragraph, and memory many times
// the text's, and someone else wrote this text. So the parser skips each
// paragraph and cell that holds no image, and reads none past MOST_STEPS, nor
// a paper that hides more than MOST_MARKS. Import then says to check all the
// text, as it does where what export reads turns on something else it can't
// tell.
import type MarkdownIt from 'markdown-it';
import { dirname, posix, resolve, sep } from 'path';
import { PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';
import { normalizeNewlines } from './newlines';

/** What every image starts with */
const IMAGE_START = /!\[|<img/i;

/** Whether hidden text is as export writes a comment: up to its first -->,
 *  or a block's, up to the end of that line, or one in a paragraph, whose
 *  lines go on past a --->. Import finds what else is on its line, as text a
 *  coauthor typed there, but not what a line break outside it does by a file
 *  it doesn't read. Word can join several, each after a ZWSP. */
export function isOneComment(hidden: string): boolean {
  return hidden.split(/(?<=-->)\u200B+(?=<!--)/).every(text => {
    const start = text.indexOf('<!--'), end = text.indexOf('-->', start + 2), last = text.lastIndexOf('-->');
    if (text.lastIndexOf('\n', start) !== -1) return false;
    if (end === -1 || !text.includes('\n', end)) return true;
    let inline = text.indexOf('--', start + 4);
    while (inline !== -1 && text[inline + 2] !== '>') inline = text.indexOf('--', inline + 3);
    return inline === last && !text.includes('\n', last) && !/\n[ \t]*\n/.test(text);
  });
}

/** The characters that Markdown or HTML can give a meaning, for each of
 *  which a parser may go over all the text after it, or make a block. Not
 *  those in the data of a picture in the Markdown itself, which can be most
 *  of a paper; and `-`, `+` and `.` only before a space, as in a list's marker. */
const MARKS = new Uint8Array(128);
for (const mark of '\n!"#$&\'()*:<=>@[\\]^_`{|}~') MARKS[mark.charCodeAt(0)] = 1;
for (const mark of '-+.') MARKS[mark.charCodeAt(0)] = 2;

function marksIn(text: string): number {
  let count = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at), mark = code < 128 ? MARKS[code] : 0;
    if (mark === 1 || mark === 2 && text.charCodeAt(at + 1) <= 32) count++;
  }
  return count;
}

/** The most marks import reads that a paper hides, some megabytes of prose,
 *  and that sections have where the paper includes one again */
const MOST_MARKS = 250_000;
/** The most a paper's parse can go over, some seconds: each mark of a
 *  paragraph with an image by its length */
const MOST_STEPS = 3e9;

/** Takes from the work reading a paper may be, and throws past that */
type Spend = (steps: number, marks: number) => void;
/** What no work is enough for: what turns on a file import doesn't read */
const cannotTell = (spend: Spend) => spend(Infinity, 0);

/** What a file import doesn't read can have: CriticMarkup's closing marks,
 *  as of a revision, which end one that starts before it */
const UNREAD_MARK = 'manuscript-markdown-unread', UNREAD = UNREAD_MARK + ' ++} --} ~> ~~} ==} <<}';
const UNREAD_TABLE = '<table><tr><td>' + UNREAD + '</td></tr></table>';
/** A list that a file import doesn't read can leave open, at each level,
 *  past any that import writes a list's text at. What comes after it, before
 *  a paragraph at the margin, goes on with it, so none is indented code. */
const OPEN_LIST = '- '.repeat(24) + 'x';

/** The column of a line's text */
function columnOf(line: string): number {
  let column = 0;
  for (const space of /^[ \t]*/.exec(line)![0]) column += space === '\t' ? 4 - column % 4 : 1;
  return column;
}

/** Whether a comment that goes on with such a list, and not with one that
 *  import knows, can come apart by its levels, with an image or a file after
 *  that: one that starts in a line, or has a line before the column it starts
 *  at. Import indents the lines alike of one that is a list item's. */
function canComeApart(text: string): boolean {
  if (!text.includes(OPEN_LIST)) return false;
  let isInList = false, isAfterBlank = false, isApart = false, comment: number | undefined;
  for (let from = 0, end = 0; end !== -1; from = end + 1) {
    end = text.indexOf('\n', from);
    const line = end === -1 ? text.slice(from) : text.slice(from, end);
    if (comment === undefined && isAfterBlank && /^[^ \t]/.test(line)) isInList = isApart = false;
    isAfterBlank = !line.trim();
    if (line.includes(OPEN_LIST)) isInList = true;
    if (!isInList) continue;
    if (comment !== undefined && columnOf(line) < comment) isApart = true;
    if (isApart && /!\[|<img|\]:|embed|include/i.test(line)) return true;
    const closed = line.lastIndexOf('-->'), opened = line.indexOf('<!--', closed + 1);
    if (closed !== -1) comment = undefined;
    if (opened !== -1 && comment === undefined) comment = line.slice(0, opened).trim() ? Infinity : columnOf(line);
  }
  return false;
}
const EMBEDDED_TABLE = /<table data-embed-idx="/i;
/** An embedded table, in CriticMarkup that starts before it */
const JOINED_TABLE = new RegExp(PARA_PLACEHOLDER + '[^<\\n' + PARA_PLACEHOLDER[0] + ']*<table data-embed-idx="', 'i');

/** Export's parser, but for paragraphs and cells without images. An embedded
 *  table is a block by itself, whatever is in its file, but not in
 *  CriticMarkup that starts before it, which joins it to a paragraph. */
function imageParser(spend: Spend, found: Found): MarkdownIt {
  const md = createMarkdownIt();
  // The links that the text it's reading defines, and the longest path of
  // any so far, as a note can use the paper's
  let links: Record<string, { href: string }> | undefined, longest = 0;
  const measure = ({ references }: { references?: typeof links }) => {
    if (references === links) return;
    links = references;
    for (const { href } of Object.values(links ?? {})) {
      longest = Math.max(longest, href.length);
      found.hasLinks = true;
    }
  };
  const parseBlocks = md.parse.bind(md);
  md.parse = (text, env) => {
    if (JOINED_TABLE.test(text) || canComeApart(text)) cannotTell(spend);
    const tokens = parseBlocks(text, env);
    measure(env);
    return tokens;
  };
  const parse = md.inline.parse.bind(md.inline);
  md.inline.parse = (text, parser, env, tokens) => {
    if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
    if (!IMAGE_START.test(text)) return;
    measure(env);
    // Each image has a copy of its path, which one definition can give to
    // thousands, also in CriticMarkup, which another parser reads
    spend(text.length * marksIn(text) + 10 * longest * (text.split('![').length - 1), 0);
    parse(text, parser, env, tokens);
  };
  return md;
}

/** What import wrote: the paper, by '', and its sections' files, by their
 *  paths from the paper's folder; and by folder, each file's there, the
 *  directives that it wrote itself, for tables and sections */
export interface Written { texts: ReadonlyMap<string, string>; directives: ReadonlyMap<string, ReadonlySet<string>> }

/** A file's or folder's name as Windows takes it, without the dots and spaces
 *  that end it */
function nameOnWindows(name: string): string {
  let end = name.length;
  while (name[end - 1] === '.' || name[end - 1] === ' ') end--;
  return name.slice(0, end);
}

/** A file import wrote, as a read of the paper has it */
interface PaperFile { text: string; read?: boolean; again?: number }

/** How a read takes what import can't know: whether the disk `folds` names,
 *  as on macOS and Windows, so that a file spelled otherwise is that file,
 *  and whether a Markdown file that import didn't write `closes` a list */
interface Guess { folds: boolean; closes: boolean }

/** What a read of the paper finds out */
interface Found {
  /** Whether a file is spelled otherwise, as M.md for m.md */
  isRespelled?: true;
  /** Whether it has a Markdown file that import didn't write */
  hasOther?: true;
  /** Whether it defines links, as import never does, which an image in such a
   *  file can have for its path, as ![a][b] */
  hasLinks?: true;
}

/** The files of the paper at `parent`, as export reads them. A small file can
 *  have thousands of includes of one, so each read of one takes work, for its
 *  length too, but for the first of a section. */
function sectionsIn(texts: ReadonlyMap<string, string>, parent: string, spend: Spend, { folds, closes }: Guess, found: Found): EmbedResolver {
  const files = new Map<string, PaperFile>();
  for (const [path, text] of texts) files.set(path ? resolve(dirname(parent), path) : parent, { text, read: !path });
  // See key in imported-pictures.ts
  const keyOf = (path: string) => (sep === '\\' ? path.split(sep).map(nameOnWindows).join(sep) : path).normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>();
  for (const path of files.keys()) spelled.set(keyOf(path), [...spelled.get(keyOf(path)) ?? [], path]);
  // The file readFile reads next for its tables alone
  let tablesOf: string | undefined;
  return {
    resolveRelative: (base, name) => {
      const path = resolve(dirname(base), name);
      if (files.has(path)) return path;
      const paths = spelled.get(keyOf(path));
      // As a name Windows shortened, which can be any section's
      if (paths ? paths.length > 1 || paths[0].toLowerCase() !== path.toLowerCase() : sep === '\\' && /~\d/.test(path) && /\.q?md$/i.test(path)) cannotTell(spend);
      if (!paths) return path;
      found.isRespelled = true;
      return folds ? paths[0] : path;
    },
    readFile: (path, maxBytes) => {
      const file = files.get(path);
      if (!file) {
        found.hasOther = true;
        return closes ? null : Buffer.from(UNREAD + '\n\n' + OPEN_LIST);
      }
      if (file.read || tablesOf === path) spend(0, file.again ??= marksIn(file.text) + file.text.length / 50);
      if (tablesOf !== path) file.read = true;
      tablesOf = undefined;
      const data = Buffer.from(file.text);
      if (data.length > maxBytes!) cannotTell(spend);
      return data;
    },
    unread: {
      table: (directive, path) => {
        // Which export can show in an error, where CriticMarkup's ends count
        if (Object.values(directive).some(value => /\{[-+~=>#/]|[-+~=<]\}/.test(String(value)))) cannotTell(spend);
        if (!/\.q?md$/i.test(path)) return UNREAD_TABLE;
        if (files.has(path)) {
          tablesOf = path;
          return undefined;
        }
        found.hasOther = true;
        return closes ? UNREAD_TABLE : UNREAD_TABLE + '\n\n' + OPEN_LIST;
      },
      change: (text, spans) => {
        if (EMBEDDED_TABLE.test(text) || text.includes(UNREAD_MARK)) cannotTell(spend);
        // Which looks for a paragraph's or heading's text at each place in its line
        if (spans) for (const line of text.split('\n')) spend(line.length ** 2 / 50, 0);
      },
    },
  };
}

/** The images and other files the next export of the paper at `parent` reads
 *  in what import wrote, `texts`, with the text the document had `hidden` in
 *  it: the images' paths, from the paper's folder, but for undefined where
 *  import can't tell, and the absolute paths of the files that include and
 *  embed directives name, but for import's own, `directives`. */
export function filesRead(written: Written, parent: string, hidden: readonly string[]): { images?: Set<string>; files: Set<string> } {
  const { texts, directives } = written;
  const isOwn = (file: string, directive: string) => !!directives.get(posix.dirname(file))?.has(directive.trim());
  // Most papers have none, so aren't parsed for them
  const withDirectives = [...texts].filter(([file, text]) => normalizeNewlines(text).split('\n').some(line => {
    const note = line.startsWith('[^') ? line.indexOf(']') + 1 : 0;
    const source = line[note] === ':' ? line.slice(note + 1) : line;
    return /embed|include/i.test(source) && !isOwn(file, source) && parseEmbedDirective(source) !== null;
  }));
  // Or a link's path, for an image in another file
  const holdsImage = [...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX) || text.includes(']:'));
  if (!holdsImage && !withDirectives.length) return { images: new Set(), files: new Set() };

  let steps = MOST_STEPS, marks = MOST_MARKS;
  const spend: Spend = (someSteps, someMarks) => {
    steps -= someSteps;
    marks -= someMarks;
    if (steps < 0 || marks < 0) throw new RangeError('Too much to read');
  };
  let files = new Set<string>();
  try {
    const hides = hidden.reduce((sum, text) => sum + marksIn(text), 0);
    spend(0, hides);
    files = new Set(withDirectives.flatMap(([file, text]) => documentEmbeds(text).filter(({ source }) => !isOwn(file, source))
      .map(({ directive }) => resolve(dirname(parent), posix.dirname(file), directive.path))));
    if (!holdsImage) return { images: new Set(), files };
    const images = new Set<string>(), found: Found = {};
    const read = (guess: Guess) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(texts, parent, spend, guess, found), parent, imageParser(spend, found))) images.add(image);
    };
    read({ folds: true, closes: true });
    // Which take as much work again
    const readAgain = (guess: Guess) => { spend(0, hides); read(guess); };
    if (found.isRespelled) readAgain({ folds: false, closes: true });
    if (found.hasOther) for (const folds of found.isRespelled ? [true, false] : [true]) readAgain({ folds, closes: false });
    if (found.hasOther && found.hasLinks) cannotTell(spend);
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
