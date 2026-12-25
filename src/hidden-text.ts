// What hidden text in a Word document would have the next export read.
// Export hides only an HTML comment or the Markdown of an image it couldn't
// embed, and import writes that in the Markdown as it is. Text made by hand
// can name a file there that isn't the paper's, which the next export would
// put in Word. Import says to check any on other lines than a comment's, as
// export writes none (isOneComment). For the rest, as a comment can come apart
// by where it is or by one before it, import has export's own parser read what
// it wrote, and imported-pictures.ts warns of the files it finds.
//
// Import reads no other file. Where hidden text has export read a Markdown
// file, which can have anything, and a comment has an image, it says to check
// them. A table of the document's own can have marks that close one before it,
// or not, and a Markdown file's can leave a list open, so import reads the
// paper both ways, and says to check a comment that the list's levels, which
// it doesn't know, could bring apart. What else such a file has is the author's.
//
// A parse can take time in the square of a paragraph, and memory many times
// the text's, and someone else wrote this text. So the parser skips each
// paragraph and cell that holds no image, and reads none past MOST_STEPS, nor
// a paper that hides more than MOST_MARKS. Import then says to check all the
// text, as it does where what export reads turns on something else it can't
// tell.
import type MarkdownIt from 'markdown-it';
import { existsSync, lstatSync, statSync } from 'fs';
import { dirname, posix, relative, resolve, sep } from 'path';
import { PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, isMarkdownEmbed, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { MAX_DOCUMENT_EMBED_INPUT } from './html-table-parser';
import { DISPLAY_MATH_ENVIRONMENTS } from './latex-env-preprocess';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';
import { isForeignNetworkPath } from './network-path';
import { normalizeNewlines } from './newlines';

/** What every image starts with */
const IMAGE_START = /!\[|<img/i;

/** What can give an image its path, as a grid table's data does in base64 */
const HOLDS_IMAGE = new RegExp('!\\[|<img|\\]:|' + GRID_TABLE_PLACEHOLDER_PREFIX, 'i');
/** What starts it at the end of hidden text, where text that shows goes on
 *  with it, as a link after an exclamation mark */
const STARTS_IMAGE = /(?:!|<(?:im?)?|\])\u200B*$/i;

/** Whether hidden text can give an image its path, also by a comment it leaves
 *  open */
export const holdsImage = (hidden: string) => HOLDS_IMAGE.test(hidden) || STARTS_IMAGE.test(hidden) || hidden.lastIndexOf('<!--') > hidden.lastIndexOf('-->');

/** Whether hidden text is as export writes a comment: up to its first -->,
 *  or a block's, up to the end of that line, or one in a paragraph, whose
 *  lines go on past a --->. Import finds what else is on its line, as text a
 *  coauthor typed there, but not what a line break outside it does by a file
 *  it doesn't read, but for one typed at its end. Word can join several, each
 *  after a ZWSP. */
export function isOneComment(hidden: string): boolean {
  return hidden.trimEnd().split(/(?<=-->)\n*\u200B+(?=<!--)/).every(text => {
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
 *  and that sections have where the paper includes one again, and those it
 *  puts in place of tables, of a thousand or more */
const MOST_MARKS = 250_000;
/** The most a paper's parse can go over, some seconds: each mark of a
 *  paragraph with an image by its length, and each rule tried for a block */
const MOST_STEPS = 3e9;
/** What each try of a rule for blocks takes of them */
const RULE_STEPS = 75;

/** Takes from the work reading a paper may be, and throws past that */
type Spend = (steps: number, marks: number) => void;
/** What no work is enough for: what turns on a file import doesn't read */
const cannotTell = (spend: Spend) => spend(Infinity, 0);

/** A table in place of one whose file import doesn't read, with these in it */
const tableOf = (text: string) => '<table><tr><td>' + text + '</td></tr></table>';
/** What a table can have that ends what starts before it: the closing marks of
 *  CriticMarkup, as of a revision, and the ends of equations */
const CLOSING = '++} --} ~> ~~} ==} <<} ' + [...DISPLAY_MATH_ENVIRONMENTS].map(name => '\\end{' + name + '}').join(' ');
/** A list that a table's file can leave open, at each level, past any that
 *  import writes a list's text at. What comes after it, before a paragraph at
 *  the margin, goes on with it, so none is indented code. */
const OPEN_LIST = '- '.repeat(24) + 'x';

/** The column of a line's text */
function columnOf(line: string): number {
  let column = 0;
  for (const space of /^[ \t]*/.exec(line)![0]) column += space === '\t' ? 4 - column % 4 : 1;
  return column;
}

/** What can go on past the blocks after it, as code or a revision */
const OPENS = /`{3}|~{3}|<|\{[-+~=>#]|\$\$|\\begin|:::|\[\^/;

/** Whether a comment that goes on with such a list, and not with one that
 *  import knows, can come apart by its levels, with an image or a link's path
 *  after that: one that starts in a line, or has a line before the column it
 *  starts at. Import indents alike the lines of one in a list's item. What it
 *  then opens can end in another comment, past the list. */
function canComeApart(text: string): boolean {
  if (!text.includes(OPEN_LIST)) return false;
  let isInList = false, isAfterBlank = false, isApart = false, isOpen = false, comment: number | undefined;
  for (let from = 0, end = 0; end !== -1; from = end + 1) {
    end = text.indexOf('\n', from);
    const line = end === -1 ? text.slice(from) : text.slice(from, end);
    if (comment === undefined && isAfterBlank && /^ ?[^ \t]/.test(line)) {
      isInList = false;
      isApart = isOpen;
    }
    isAfterBlank = !line.trim();
    if (line.includes(OPEN_LIST)) isInList = true;
    if (!isInList && !isApart) continue;
    if (comment !== undefined && columnOf(line) < comment) isApart = true;
    if (isApart && HOLDS_IMAGE.test(line)) return true;
    if (isApart && OPENS.test(line)) isOpen = true;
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
  // A quote tries rules on each line after it up to a blank one
  const rulesOf = md.block.ruler.getRules.bind(md.block.ruler), rules = new Map<string, ReturnType<typeof rulesOf>>();
  md.block.ruler.getRules = chain => {
    if (!rules.has(chain)) rules.set(chain, rulesOf(chain).map(rule => (...block) => {
      spend(RULE_STEPS, 0);
      return rule(...block);
    }));
    return rules.get(chain)!;
  };
  const parse = md.inline.parse.bind(md.inline);
  // Whether it's reading a paragraph, whose rules read parts of it alone, as
  // a citation's, and go by what's in them
  let isWithin = false;
  md.inline.parse = (text, parser, env, tokens) => {
    if (isWithin) return parse(text, parser, env, tokens);
    if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
    if (!IMAGE_START.test(text)) return;
    measure(env);
    // Each image has a copy of its path, which one definition can give to
    // thousands, also in CriticMarkup, which another parser reads
    spend(text.length * marksIn(text) + 10 * longest * (text.split('![').length - 1), 0);
    isWithin = true;
    try { parse(text, parser, env, tokens); } finally { isWithin = false; }
  };
  return md;
}

/** What import wrote: the paper, by '', and its sections' files, by their
 *  paths from the paper's folder; by folder, the directives that it wrote
 *  itself for sections in the files there; and by file, the lines it wrote
 *  tables' on, which hidden text can have export read as text */
export interface Written { texts: ReadonlyMap<string, string>; directives: ReadonlyMap<string, ReadonlySet<string>>; tables?: ReadonlyMap<string, ReadonlySet<number>> }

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
 *  and whether a table of a file it doesn't read `isPlain`, or has what closes
 *  marks before it and, from a Markdown file, leaves a list open */
interface Guess { folds: boolean; isPlain: boolean }

/** What a read of the paper finds out */
interface Found {
  /** Whether a file is spelled otherwise, as M.md for m.md */
  isRespelled?: true;
  /** Whether it has a table of a file that import doesn't read, and whether
   *  of a Markdown file */
  hasTable?: true;
  hasMarkdownTable?: true;
  /** Whether it defines links, as import never does, which an image in such a
   *  file can have for its path, as ![a][b] */
  hasLinks?: true;
}

/** The files of the paper at `parent`, as export reads them. A small file can
 *  have thousands of includes of one, so each read of one takes work, for its
 *  length too, but for the first of a section. */
function sectionsIn(texts: ReadonlyMap<string, string>, parent: string, spend: Spend, { folds, isPlain }: Guess, found: Found): EmbedResolver {
  const files = new Map<string, PaperFile>();
  for (const [path, text] of texts) files.set(path ? resolve(dirname(parent), path) : parent, { text, read: !path });
  // See key in imported-pictures.ts
  const keyOf = (path: string) => (sep === '\\' ? path.split(sep).map(nameOnWindows).join(sep) : path).normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>();
  for (const path of files.keys()) spelled.set(keyOf(path), [...spelled.get(keyOf(path)) ?? [], path]);
  // The file readFile reads next for its tables alone
  let tablesOf: string | undefined, left = MAX_DOCUMENT_EMBED_INPUT;
  // A paper can have thousands of tables, each of which takes a parse too
  const given = (text: string) => { spend(0, marksIn(text)); return text; };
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
      // Not there, or no comment has an image it could bring out (see hasUnread)
      if (!file) return null;
      if (file.read || tablesOf === path) spend(0, file.again ??= marksIn(file.text) + file.text.length / 50);
      if (tablesOf !== path) file.read = true;
      tablesOf = undefined;
      const data = Buffer.from(file.text);
      if (data.length > maxBytes! || (left -= data.length) < 0) cannotTell(spend);
      return data;
    },
    unread: {
      table: (directive, path) => {
        // Which export can show in an error, where CriticMarkup's ends count
        if (Object.values(directive).some(value => /\{[-+~=>#/]|[-+~=<]\}/.test(String(value)))) cannotTell(spend);
        if (files.has(path)) {
          tablesOf = path;
          return undefined;
        }
        found.hasTable = true;
        if (!/\.q?md$/i.test(path)) return given(tableOf(isPlain ? 'x' : CLOSING));
        found.hasMarkdownTable = true;
        // Export reads no more Markdown than that, with the sections'
        if ((left -= statSync(path, { throwIfNoEntry: false })?.size ?? 0) < 0) cannotTell(spend);
        return given(isPlain ? tableOf('x') : tableOf(CLOSING) + '\n\n' + OPEN_LIST);
      },
      change: (text, spans) => {
        if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
        // Which looks for a paragraph's or heading's text at each place in its line
        if (spans) for (const line of text.split('\n')) spend(line.length ** 2 / 50, 0);
      },
    },
  };
}

/** Whether hidden text includes a Markdown file that import doesn't read,
 *  beside a comment with an image, which what's in the file could bring out;
 *  or has one read by a symbolic link, by which it can be a section that
 *  import writes, whose images are then in another folder. */
function hasUnread(files: readonly { path: string; isIncluded: boolean }[], texts: ReadonlyMap<string, string>, parent: string, hidden: readonly string[]): boolean {
  const root = dirname(parent), written = new Set([...texts.keys()].map(path => path ? resolve(root, path) : parent));
  const others = files.filter(({ path }) => /\.q?md$/i.test(path) && !written.has(path) && !isForeignNetworkPath(path, root));
  // From the paper's folder, up to what isn't there, as text made by hand can
  // name thousands of folders
  const isByLink = (path: string) => {
    let at = root;
    for (const name of relative(root, path).split(sep)) {
      at = resolve(at, name);
      const there = name === '..' || lstatSync(at, { throwIfNoEntry: false });
      if (!there) return false;
      if (there !== true && there.isSymbolicLink()) return true;
    }
    return false;
  };
  const withImages = hidden.filter(holdsImage);
  return withImages.some(text => text.trimStart().startsWith('<!--')) && others.some(({ path, isIncluded }) => isIncluded && existsSync(path))
    || withImages.length > 0 && others.some(({ path }) => isByLink(path));
}

/** The images and other files the next export of the paper at `parent` reads
 *  in what import wrote, `texts`, with the text the document had `hidden` in
 *  it: the images' paths, from the paper's folder, but for undefined where
 *  import can't tell, and the absolute paths of the files that include and
 *  embed directives name, but for import's own, `directives`. */
export function filesRead(written: Written, parent: string, hidden: readonly string[]): { images?: Set<string>; files: Set<string> } {
  const { texts, directives, tables } = written;
  const isOwn = (file: string, directive: string) => !!directives.get(posix.dirname(file))?.has(directive.trim());
  // Most papers have none, so aren't parsed for them
  const hasDirectives = [...texts].some(([file, text]) => normalizeNewlines(text).split('\n').some((line, k) => {
    if (tables?.get(file)?.has(k)) return false;
    const note = line.startsWith('[^') ? line.indexOf(']') + 1 : 0;
    const source = line[note] === ':' ? line.slice(note + 1) : line;
    return /embed|include/i.test(source) && !isOwn(file, source) && parseEmbedDirective(source) !== null;
  }));
  // Or a link's path, for an image in another file
  const hasImages = [...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX) || text.includes(']:'));
  if (!hasImages && !hasDirectives) return { images: new Set(), files: new Set() };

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
    // Before any other parse, which takes about as long
    const parser = imageParser(spend, {});
    for (const text of texts.values()) parser.block.parse(normalizeNewlines(text), parser, {}, []);
    const embeds = !hasDirectives ? [] : [...texts].flatMap(([file, text]) => documentEmbeds(text).map(embed => ({ ...embed, file, folder: posix.dirname(file) })));
    const own = new Set(embeds.filter(({ file, line }) => tables?.get(file)?.has(line)).map(({ folder, source }) => folder + '\n' + source.trim()));
    const named = embeds.filter(({ file, folder, source }) => !isOwn(file, source) && !own.has(folder + '\n' + source.trim()))
      .map(({ directive, folder }) => ({ path: resolve(dirname(parent), folder, directive.path), isIncluded: isMarkdownEmbed(directive) }));
    files = new Set(named.map(({ path }) => path));
    if (hasUnread(named, texts, parent, hidden)) return { files };
    if (!hasImages) return { images: new Set(), files };
    const images = new Set<string>(), found: Found = {};
    const read = (guess: Guess) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(texts, parent, spend, guess, found), parent, imageParser(spend, found))) images.add(image);
    };
    read({ folds: true, isPlain: true });
    // Which take as much work again
    const readAgain = (guess: Guess) => { spend(0, hides); read(guess); };
    if (found.isRespelled) readAgain({ folds: false, isPlain: true });
    if (found.hasTable) for (const folds of found.isRespelled ? [true, false] : [true]) readAgain({ folds, isPlain: false });
    if (found.hasMarkdownTable && found.hasLinks) cannotTell(spend);
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
