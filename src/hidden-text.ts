// What hidden text in a Word document would have the next export read.
// Export hides only an HTML comment or the Markdown of an image it couldn't
// embed, and import writes that in the Markdown as it is. Text made by hand
// can name a file there that isn't the paper's, which the next export would
// put in Word. As a comment can come apart by where it is or by one before it,
// import has export's own parser read what it wrote, and imported-pictures.ts
// warns of the files it finds.
//
// Import reads no other file. Where hidden text has export read a Markdown
// file, which can have anything, and a comment has an image, it says to check
// them. A table of the document's own is one HTML block with no mark that pairs
// with one outside it, whatever its file has (see embed-preprocess.ts), but
// there's none if its Markdown file has none by then. So import reads the paper
// both ways.
//
// A parse can take time in the square of a paragraph, and memory many times
// the text's, and someone else wrote this text. So the parser skips each
// paragraph and cell that holds no image, and reads none past MOST_STEPS, nor
// a paper that hides more than MOST_MARKS. Import then says to check all the
// text, as it does where what export reads turns on something else it can't
// tell.
import type MarkdownIt from 'markdown-it';
import { existsSync, lstatSync, readlinkSync, statSync, type BigIntStats } from 'fs';
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from 'path';
import { LINE_PLACEHOLDER, PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, isMarkdownEmbed, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { MAX_DOCUMENT_EMBED_INPUT } from './html-table-parser';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';
import { isForeignNetworkPath } from './network-path';
import { normalizeNewlines } from './newlines';

/** What every image starts with */
const IMAGE_START = /!\[|<img/i;

/** What can give an image its path, as a grid table's data does in base64 */
const HOLDS_IMAGE = new RegExp('!\\[|<img|\\]:|' + GRID_TABLE_PLACEHOLDER_PREFIX, 'i');
/** What starts it at the end of hidden text, where text that shows goes on
 *  with it, as a link after an exclamation mark, or after one that import
 *  escapes, after a backslash */
const STARTS_IMAGE = /(?:[!\\]|<(?:im?)?|\])\u200B*$/i;

/** Whether hidden text can give an image its path, also by a comment it leaves
 *  open */
export const holdsImage = (hidden: string) => HOLDS_IMAGE.test(hidden) || STARTS_IMAGE.test(hidden) || hidden.lastIndexOf('<!--') > hidden.lastIndexOf('-->');

/** Whether hidden text is as export writes a comment, up to the end of the line
 *  with its first -->, where one that starts a block ends, and with any text on
 *  its line or line breaks at its end, as a coauthor can type. Word can join
 *  several, each after a ZWSP. */
function isOneComment(hidden: string): boolean {
  return hidden.trimEnd().split(/(?<=-->)\n*\u200B+(?=<!--)/).every(text => {
    const start = text.indexOf('<!--'), end = text.indexOf('-->', start + 2);
    return text.lastIndexOf('\n', start) === -1 && (end === -1 || !text.includes('\n', end));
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
 *  and that sections have where the paper includes one again, with some for
 *  each table, of which it reads thousands */
const MOST_MARKS = 250_000;
/** The most a paper's parse can go over, some seconds: the text after each
 *  place it reads a paragraph with an image from, and each rule it tries for
 *  a block */
const MOST_STEPS = 3e9;
/** What each try of a rule for blocks takes of them */
const RULE_STEPS = 75;

/** Takes from the work reading a paper may be, and throws past that */
type Spend = (steps: number, marks: number) => void;
/** What no work is enough for: what turns on a file import doesn't read */
const cannotTell = (spend: Spend) => spend(Infinity, 0);

/** In place of a table whose file import doesn't read */
const SOME_TABLE = '<table><tr><td>x</td></tr></table>';
const EMBEDDED_TABLE = /<table data-embed-idx="/i;
/** An embedded table, in CriticMarkup that starts before it */
const JOINED_TABLE = new RegExp('(?:' + PARA_PLACEHOLDER + '|' + LINE_PLACEHOLDER + ')[^<\\n' + PARA_PLACEHOLDER[0] + ']*<table data-embed-idx="', 'i');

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
    for (const { href } of Object.values(links ?? {})) longest = Math.max(longest, href.length);
  };
  const parseBlocks = md.parse.bind(md);
  md.parse = (text, env) => {
    if (found.hasTable && JOINED_TABLE.test(text)) cannotTell(spend);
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
  // And a paragraph's, all the text after each place it reads from, which a
  // tag's data isn't, as of a picture in the Markdown itself
  const inlineRulesOf = md.inline.ruler.getRules.bind(md.inline.ruler), inlineRules = new Map<string, ReturnType<typeof inlineRulesOf>>();
  md.inline.ruler.getRules = chain => {
    if (!inlineRules.has(chain)) inlineRules.set(chain, inlineRulesOf(chain).map((rule, k) => k ? rule : (state, silent) => {
      spend(2 * (state.posMax - state.pos), 0);
      return rule(state, silent);
    }));
    return inlineRules.get(chain)!;
  };
  const parse = md.inline.parse.bind(md.inline);
  // Whether it's reading a paragraph, whose rules read parts of it alone, as
  // a citation's, and go by what's in them
  let isWithin = false;
  md.inline.parse = (text, parser, env, tokens) => {
    if (isWithin) return parse(text, parser, env, tokens);
    if (found.hasTable && EMBEDDED_TABLE.test(text)) cannotTell(spend);
    if (!IMAGE_START.test(text)) return;
    measure(env);
    // Each image has a copy of its path, which one definition can give to
    // thousands, also in CriticMarkup, which another parser reads
    spend((/\{[-+~=>#]/.test(text) ? text.length * marksIn(text) : 0) + 10 * longest * (text.split('![').length - 1), 0);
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
 *  and whether Markdown files it doesn't read have `tables` */
interface Guess { folds: boolean; tables: boolean }

/** Where a path leads (see linksFrom) */
type Real = (path: string) => string | undefined;

/** What a read of the paper finds out */
interface Found {
  /** Whether a file is spelled otherwise, as M.md for m.md */
  isRespelled?: true;
  /** Whether it has a table of a file that import doesn't read, and whether
   *  of a Markdown file */
  hasTable?: true;
  hasMarkdownTable?: true;
  /** What the directives in a section name where hidden text includes it by
   *  another path, as they can be other files from there */
  files?: Set<string>;
}

/** The files of the paper at `parent`, as export reads them. A small file can
 *  have thousands of includes of one, so each read of one takes work, for its
 *  length too, but for the first of a section. */
function sectionsIn(texts: ReadonlyMap<string, string>, parent: string, spend: Spend, { folds, tables }: Guess, found: Found, real: Real): EmbedResolver {
  const files = new Map<string, PaperFile>();
  for (const [path, text] of texts) files.set(path ? resolve(dirname(parent), path) : parent, { text, read: !path });
  // See key in imported-pictures.ts
  const keyOf = (path: string) => (sep === '\\' ? path.split(sep).map(nameOnWindows).join(sep) : path).normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>(), same = new Map<string, string>();
  for (const path of files.keys()) {
    const key = keyOf(real(path) ?? path);
    spelled.set(key, [...spelled.get(key) ?? [], path]);
  }
  // The file readFile reads next for its tables alone
  let tablesOf: string | undefined, left = MAX_DOCUMENT_EMBED_INPUT;
  // Whether the last path read is one that a section names from another folder
  let isMoved = false;
  return {
    resolveRelative: (base, name) => {
      const path = resolve(dirname(base), name);
      isMoved = same.has(base);
      if (isMoved) found.files?.add(path);
      if (files.has(path) || !/\.q?md$/i.test(path)) return path;
      const to = real(path);
      if (to === undefined) return path;
      const paths = spelled.get(keyOf(to)), written = paths && (real(paths[0]) ?? paths[0]);
      // As a name Windows shortened, which can be any section's, though the
      // paper's own folder can have one
      if (paths ? paths.length > 1 || written!.toLowerCase() !== to.toLowerCase() : sep === '\\' && /~\d/.test(relative(dirname(parent), path))) cannotTell(spend);
      if (!paths) return path;
      if (written !== to) found.isRespelled = true;
      // Whose images are then in the folder of this path
      if (written === to || folds) {
        files.set(path, files.get(paths[0])!);
        same.set(path, written!);
      }
      return path;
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
      // As the disk will tell once import wrote them, so that a section in itself
      // is refused by any path
      identity: path => {
        if (isMoved && !files.has(path) && !isForeignNetworkPath(path, parent) && existsSync(path)) cannotTell(spend);
        return same.get(path) ?? real(path) ?? path;
      },
      tooMuch: () => cannotTell(spend),
      table: (_directive, path) => {
        if (files.has(path)) {
          tablesOf = path;
          return undefined;
        }
        found.hasTable = true;
        // A paper can have thousands, each of which takes a parse too
        spend(0, 20);
        if (!/\.q?md$/i.test(path)) return SOME_TABLE;
        found.hasMarkdownTable = true;
        // Export reads no more Markdown than that, with the sections'
        if ((left -= statSync(path, { throwIfNoEntry: false })?.size ?? 0) < 0) cannotTell(spend);
        return tables ? SOME_TABLE : '';
      },
      change: (text, spans) => {
        if (found.hasTable && EMBEDDED_TABLE.test(text)) cannotTell(spend);
        // Which looks for a paragraph's or heading's text at each place in its line
        if (spans) for (const line of text.split('\n')) spend(line.length ** 2 / 50, 0);
      },
    },
  };
}

/** Where a path leads by symbolic links, name by name as the disk follows them,
 *  also to what isn't there, as import has yet to write the files of the paper
 *  at `parent`. Its folder is itself by another path to it, as
 *  ~/Library/CloudStorage/Dropbox is to ~/Dropbox, and so is the paper if it's a
 *  link, which a file can take the place of. Undefined for what export doesn't
 *  read: a file of another format, or on another machine, or links without end. */
function linksFrom(parent: string): Real {
  const root = dirname(parent);
  const known = new Map<string, BigIntStats | undefined>(), targets = new Map<string, string | undefined>();
  let top: { stat?: BigIntStats; path?: string; file?: string } = {};
  const at = (path: string) => {
    if (!known.has(path)) {
      let stat: BigIntStats | undefined;
      // None where the disk doesn't say, as for a name too long
      try { stat = lstatSync(path, { bigint: true, throwIfNoEntry: false }); } catch { stat = undefined; }
      known.set(path, stat);
    }
    return known.get(path);
  };
  const follow = (path: string, from: string, links: number): string | undefined => {
    const whole = resolve(from, path);
    if (links > 40 || isForeignNetworkPath(whole, root)) return undefined;
    let folder: string | undefined = from;
    const names = path.slice(parse(path).root.length).split(sep === '\\' ? /[\\/]/ : sep);
    if (isAbsolute(path)) names.unshift(parse(whole).root);
    for (const [k, name] of names.entries()) {
      const next: string = isAbsolute(name) ? name : join(folder, name), stat = at(next);
      if (!stat) {
        // Nor is what's in it, but for a folder of the paper's, which import can make
        if (!names.includes('..', k + 1)) return join(next, ...names.slice(k + 1));
        if (!top.path || !next.startsWith(join(top.path, sep))) return undefined;
      }
      if (stat?.isSymbolicLink() && next !== top.file) {
        if (!targets.has(next)) targets.set(next, follow(readlinkSync(next), folder, links + 1));
        folder = targets.get(next);
        if (folder === undefined) return undefined;
      } else folder = stat && stat.ino === top.stat?.ino && stat.dev === top.stat?.dev ? top.path! : next;
    }
    return folder;
  };
  const paper = follow(root, root, 0) ?? root;
  top = { path: paper, file: join(paper, basename(parent)), stat: statSync(root, { bigint: true, throwIfNoEntry: false }) };
  return path => {
    const to = follow(path, root, 0);
    if (!to?.toLowerCase().endsWith(path.toLowerCase().replace(/^.*\./s, '.'))) return undefined;
    return (to + sep).startsWith(join(paper, sep)) ? join(root, relative(paper, to)) : to;
  };
}

/** Whether hidden text includes a Markdown file that import doesn't read,
 *  beside a comment with an image, which what's in the file could bring out, or
 *  by a link in the paper's folder, from whose folder the file's own images can
 *  be others */
function hasUnread(files: readonly { path: string; isIncluded: boolean }[], texts: ReadonlyMap<string, string>, parent: string, hidden: readonly string[], real: Real): boolean {
  const hasImage = hidden.some(text => holdsImage(text) && text.trimStart().startsWith('<!--'));
  const root = dirname(parent), written = new Set([...texts.keys()].map(path => real(path ? resolve(root, path) : parent)));
  return files.some(({ path, isIncluded }) => {
    if (!isIncluded || isForeignNetworkPath(path, root) || !existsSync(path)) return false;
    const to = real(path);
    return to !== undefined && !written.has(to) && (hasImage || to !== path && path.startsWith(join(root, sep)));
  });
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
    const real = linksFrom(parent);
    if (hasUnread(named, texts, parent, hidden, real)) return { files };
    if (!hasImages && !named.some(({ isIncluded }) => isIncluded)) return { images: new Set(), files };
    const images = new Set<string>(), found: Found = { files };
    const read = (guess: Guess) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(texts, parent, spend, guess, found, real), parent, imageParser(spend, found))) images.add(image);
    };
    read({ folds: true, tables: true });
    // Which take as much work again
    const readAgain = (guess: Guess) => { spend(0, hides); read(guess); };
    if (found.isRespelled) readAgain({ folds: false, tables: true });
    if (found.hasMarkdownTable) for (const folds of found.isRespelled ? [true, false] : [true]) readAgain({ folds, tables: false });
    // One Markdown file can have tables by then, and another none, by which
    // text on other lines than a comment's can be in a list or not
    if (found.hasMarkdownTable && hidden.some(holdsImage) && hidden.some(text => text.trimStart().startsWith('<!--') && !isOneComment(text))) cannotTell(spend);
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
