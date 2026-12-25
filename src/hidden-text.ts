// What hidden text in a Word document would have the next export read.
// Export hides only an HTML comment or the Markdown of an image it couldn't
// embed, and import writes that in the Markdown as it is. Text made by hand
// can name a file there that isn't the paper's, which the next export would
// put in Word. Whether export reads it turns on all that's around it, as
// what an image before it leaves open, so import doesn't work that out: it
// has export's own parser read what import wrote, and imported-pictures.ts
// warns of the files it finds.
//
// A parse can take time in the square of a paragraph, and memory many times
// the text's, and someone else wrote this text. So the parser skips each
// paragraph and cell that holds no image, and reads none past MOST_STEPS, nor
// a paper that hides more than MOST_MARKS. Import then says to check all the
// text, as it does where what export reads turns on something import can't
// tell, as a table's file, which it doesn't read.
import type MarkdownIt from 'markdown-it';
import { readlinkSync, realpathSync, statSync } from 'fs';
import { dirname, extname, isAbsolute, join, parse as parsePath, posix, relative, resolve, sep } from 'path';
import { PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, isMarkdownEmbed, MAX_DOCUMENT_EMBED_CELLS, MAX_EMBED_FILE_BYTES, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { MAX_DOCUMENT_EMBED_INPUT } from './html-table-parser';
import { lineCount } from './line-map';
import { outOfSection } from './markdown-embed-paths';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';
import { normalizeNewlines } from './newlines';
import { readRegularFileSync } from './regular-file';

/** What every image starts with */
const IMAGE_START = /!\[|<img/i;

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

/** In a table in place of one whose file import doesn't read, which can have
 *  revisions, whose ends end one that starts before it */
const UNREAD = '++} --} ~~} ==} <<}';
/** Before it, for a Markdown file, which can have no tables, and so leave a
 *  list before it open: one that hidden text names, or a table's in Word,
 *  though a file made by hand can say so of any */
const MARK = 'manuscript-markdown-unread', OWN_MARK = 'manuscript-markdown-own';
const tableOf = (text: string) => '<table><tr><td>' + text + '</td></tr></table>';
/** Whether a line after one with such a file's, by its `mark`, could be in
 *  that list */
function isListOpen(text: string, mark: string): boolean {
  const indentedNext = /\n(?:[ \t]*\n)*[ \t]+\S/y;
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, indentedNext.lastIndex)) {
    const end = text.indexOf('\n', at);
    if (end === -1) return false;
    indentedNext.lastIndex = end;
    if (indentedNext.test(text)) return true;
    indentedNext.lastIndex = end;
  }
  return false;
}
const EMBEDDED_TABLE = /<table data-embed-idx="/i;
/** An embedded table, in CriticMarkup that starts before it */
const JOINED_TABLE = new RegExp(PARA_PLACEHOLDER + '[^<\\n' + PARA_PLACEHOLDER[0] + ']*<table data-embed-idx="', 'i');

/** The paths of the links that a text defines, by their labels */
const linksIn = (env: { references?: Record<string, { href: string }> }) => Object.entries(env.references ?? {}).map(([label, { href }]) => [label, outOfSection('', href, true)]);

/** Export's parser, but for paragraphs and cells without images. An embedded
 *  table is a block by itself, whatever is in its file, but not in
 *  CriticMarkup that starts before it, which joins it to a paragraph. */
function imageParser(spend: Spend, found: Found): MarkdownIt {
  const md = createMarkdownIt();
  // The definitions of links in the text it's reading, and the longest path
  let references: unknown, longest = 0;
  const parseBlocks = md.parse.bind(md);
  md.parse = (text, env) => {
    if (JOINED_TABLE.test(text) || isListOpen(text, MARK)) cannotTell(spend);
    if (isListOpen(text, OWN_MARK)) found.isListOpen = true;
    const tokens = parseBlocks(text, env);
    // Export takes only these for URLs, and no image's path that starts with #
    for (const [label, path] of linksIn(env)) if (!/^(?:https?:|data:|#)/i.test(path)) found.links.add(label + ' ' + path);
    return tokens;
  };
  const parse = md.inline.parse.bind(md.inline);
  md.inline.parse = (text, parser, env, tokens) => {
    if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
    if (!IMAGE_START.test(text)) return;
    if (env.references !== references) {
      references = env.references;
      longest = linksIn(env).reduce((most, [, path]) => Math.max(most, path.length), 0);
    }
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

/** Where `path` leads by the links in it, though the file, or a folder it's
 *  in, may not be there yet: past the first that isn't, there are none */
function realPathOf(path: string, links = 0): string {
  try {
    return realpathSync.native(path);
  } catch { /* Not all there */ }
  let there = parsePath(path).root;
  const names = path.slice(there.length).split(sep);
  for (let k = 0; k < names.length; k++) {
    const next = join(there, names[k]), rest = names.slice(k + 1);
    try {
      there = realpathSync.native(next);
    } catch {
      let link: string | undefined;
      try { link = readlinkSync(next); } catch { /* None */ }
      return link !== undefined && links < 32 ? realPathOf([resolve(there, link), ...rest].join(sep), links + 1) : [next, ...rest].join(sep);
    }
  }
  return there;
}

/** A file as a read of the paper has it: its `text`, or that it's out of the
 *  folder, so import doesn't read it, or neither, where there's none */
interface PaperFile { text?: string; isUnread?: true; read?: boolean; again?: number }

/** What a read of the paper finds out */
interface Found {
  /** Whether a file is spelled otherwise, as M.md for m.md */
  isRespelled?: true;
  /** Whether one of the document's own tables could leave a list open */
  isListOpen?: true;
  /** Whether it has tables of a Markdown file that import doesn't read */
  hasUnreadTables?: true;
  /** The links to files that it defines, which an image in a raw table's cell
   *  can have, as ![a][b] with a blank line before it */
  links: Set<string>;
  /** The author's own files that were read, and whether for their tables
   *  alone: not one that can be import's by another spelling */
  authors: Map<string, { path: string; tablesOnly: boolean }>;
}

/** How a read takes what import can't know: whether the disk `folds` names,
 *  as on macOS and Windows, so that a file spelled otherwise is that file,
 *  and whether the document's own tables of files that aren't read `have` any */
interface Guess { folds: boolean; have: boolean }

/** The files of the paper at `parent`, as export reads them: those import
 *  wrote, and the Markdown files in the paper's folder, but none out of it,
 *  also by a link. A small file can have thousands of includes of one, so
 *  each read of one takes work, for its length too, but for the first of one
 *  import wrote. */
function sectionsIn({ texts, directives }: Written, parent: string, spend: Spend, { folds, have }: Guess, found: Found): EmbedResolver {
  const root = dirname(parent), files = new Map<string, PaperFile>(), byRealPath = new Map<string, PaperFile>();
  for (const [path, text] of texts) files.set(path ? resolve(root, path) : parent, { text, ...path ? {} : { read: true } });
  // See key in imported-pictures.ts
  const keyOf = (path: string) => (sep === '\\' ? path.split(sep).map(nameOnWindows).join(sep) : path).normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>();
  for (const path of files.keys()) spelled.set(keyOf(path), [...spelled.get(keyOf(path)) ?? [], path]);
  const written = new Set(files.keys());
  const ownTables = new Set([...directives].flatMap(([folder, sources]) => [...sources].flatMap(source => {
    const directive = parseEmbedDirective(source);
    return directive && !isMarkdownEmbed(directive) ? [resolve(root, folder, directive.path)] : [];
  })));
  // The file readFile reads next for its tables alone
  let tablesOf: string | undefined;
  // Export reads no more Markdown than that, and which it then leaves out
  // turns on each file's size
  let left = MAX_DOCUMENT_EMBED_INPUT;
  const take = (bytes: number) => { if ((left -= bytes) < 0) cannotTell(spend); };
  const sizeOf = (path: string) => { try { return statSync(path).size; } catch { return 0; } };
  const isIn = (folder: string, path: string) => !/^\.\.(?:[\\/]|$)/.test(relative(folder, path)) && !isAbsolute(relative(folder, path));
  const keyOfReal = (path: string) => keyOf(realPathOf(path));
  let writtenReal: Set<string> | undefined;
  const fileThere = (path: string): PaperFile => {
    // By a link, one that import writes, whose text there isn't this
    writtenReal ??= new Set([...written].map(keyOfReal));
    if (!spelled.has(keyOf(path)) && writtenReal.has(keyOfReal(path))) return { isUnread: true };
    try {
      const real = realpathSync.native(path);
      if (!isIn(root, path) || !isIn(realpathSync.native(root), real)) return { isUnread: true };
      let file = byRealPath.get(real);
      if (!file) {
        const text = readRegularFileSync(real, MAX_EMBED_FILE_BYTES).toString();
        // Export refuses a section of more lines before it parses them
        byRealPath.set(real, file = { text, read: lineCount(text) <= MAX_DOCUMENT_EMBED_CELLS });
      }
      return file;
    } catch {
      return {};
    }
  };
  const fileAt = (path: string) => {
    const file = files.get(path) ?? fileThere(path);
    files.set(path, file);
    return file;
  };
  return {
    resolveRelative: (base, name) => {
      const path = resolve(dirname(base), name);
      if (written.has(path)) return path;
      const paths = spelled.get(keyOf(path));
      // As a name Windows shortened, which can be any section's
      if (paths ? paths.length > 1 || paths[0].toLowerCase() !== path.toLowerCase() : sep === '\\' && /~\d/.test(path) && /\.q?md$/i.test(path)) cannotTell(spend);
      if (!paths) return path;
      found.isRespelled = true;
      return folds ? paths[0] : path;
    },
    readFile: (path, maxBytes) => {
      const file = fileAt(path);
      if (file.isUnread) cannotTell(spend);
      if (file.text === undefined) return null;
      const tablesOnly = tablesOf === path;
      tablesOf = undefined;
      if (!spelled.has(keyOf(path))) found.authors.set(path + (tablesOnly ? ' tables' : ''), { path, tablesOnly });
      if (file.read || tablesOnly) spend(0, file.again ??= marksIn(file.text) + file.text.length / 50);
      file.read = true;
      const data = Buffer.from(file.text);
      take(data.length);
      if (data.length > maxBytes!) cannotTell(spend);
      return data;
    },
    unread: {
      table: (directive, path) => {
        // Which export can show in an error, where CriticMarkup's ends count
        if (Object.values(directive).some(value => /\{[-+~=>#/]|[-+~=<]\}/.test(String(value)))) cannotTell(spend);
        if (!/\.q?md$/i.test(path)) return tableOf(UNREAD);
        const file = fileAt(path), isOwn = ownTables.has(path);
        if (file.isUnread) found.hasUnreadTables = true;
        // One whose tables Word has only has to be read for images
        const isRead = file.text !== undefined && (!isOwn || written.has(path) || IMAGE_START.test(file.text));
        tablesOf = isRead ? path : undefined;
        if (isRead) return undefined;
        take(sizeOf(path));
        // Not there, it's an error, which ends a list too
        if (file.text === undefined && !file.isUnread) return tableOf(UNREAD);
        return isOwn && !have ? '' : tableOf((isOwn ? OWN_MARK : MARK) + ' ' + UNREAD);
      },
      change: (text, spans) => {
        if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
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
  // Or a link's definition, for an image of a file the paper then includes
  const includes = withDirectives.length > 0 || [...directives.values()].some(sources => [...sources].some(source => /\.q?md\b/i.test(source)));
  const holdsImage = [...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX) || includes && text.includes(']:'));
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
    const images = new Set<string>(), found: Found = { links: new Set(), authors: new Map() };
    const read = (guess: Guess) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(written, parent, spend, guess, found), parent, imageParser(spend, found))) images.add(image);
    };
    read({ folds: true, have: true });
    const readAgain = (guess: Guess) => { spend(0, hides); read(guess); };
    if (found.isRespelled) readAgain({ folds: false, have: true });
    if (found.isListOpen) for (const folds of found.isRespelled ? [true, false] : [true]) readAgain({ folds, have: false });
    // But for what the author's own files bring in by themselves, and the
    // links they define, without the text of a section import wrote, which one
    // of them can include
    const authors = [...found.authors.values()], theirs: Found = { links: new Set(), authors: new Map() };
    if ((images.size || found.hasUnreadTables && found.links.size) && authors.length) {
      const blank = { directives, texts: new Map([...texts.keys()].map(path => [path, ''])) };
      const resolver = sectionsIn(blank, parent, spend, { folds: true, have: true }, theirs);
      const alone = authors.map(({ path, tablesOnly }, k) => '<!-- embed: ' + k + extname(path) + (tablesOnly ? ' tables-only=true' : '') + ' -->').join('\n\n');
      const resolveRelative = (base: string, name: string) => base === parent ? authors[parseInt(name)].path : resolver.resolveRelative(base, name);
      for (const image of imagesRead(alone, { ...resolver, resolveRelative }, parent, imageParser(spend, theirs))) images.delete(image);
    }
    if (found.hasUnreadTables && [...found.links].some(link => !theirs.links.has(link))) cannotTell(spend);
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
