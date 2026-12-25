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
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'path';
import { PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, isMarkdownEmbed, MAX_DOCUMENT_EMBED_CELLS, MAX_EMBED_FILE_BYTES, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { MAX_DOCUMENT_EMBED_INPUT } from './html-table-parser';
import { lineCount } from './line-map';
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
/** With it, for a Markdown file, which can have no tables, and so leave a
 *  list before it open */
const MARK = 'manuscript-markdown-unread', UNREAD_MARKDOWN = MARK + ' ' + UNREAD;
const tableOf = (text: string) => '<table><tr><td>' + text + '</td></tr></table>';
/** Such a file's, and a line after it that could be in the list */
const UNREAD_THEN_INDENTED = new RegExp(MARK + '.*\\n(?:[ \\t]*\\n)*[ \\t]+\\S');
const EMBEDDED_TABLE = /<table data-embed-idx="/i;
/** An embedded table, in CriticMarkup that starts before it */
const JOINED_TABLE = new RegExp(PARA_PLACEHOLDER + '[^<\\n' + PARA_PLACEHOLDER[0] + ']*<table data-embed-idx="', 'i');

/** Export's parser, but for paragraphs and cells without images. An embedded
 *  table is a block by itself, whatever is in its file, but not in
 *  CriticMarkup that starts before it, which joins it to a paragraph. */
function imageParser(spend: Spend): MarkdownIt {
  const md = createMarkdownIt();
  const parseBlocks = md.parse.bind(md);
  md.parse = (text, env) => {
    if (JOINED_TABLE.test(text) || UNREAD_THEN_INDENTED.test(text)) cannotTell(spend);
    return parseBlocks(text, env);
  };
  const parse = md.inline.parse.bind(md.inline);
  md.inline.parse = (text, ...rest) => {
    if (EMBEDDED_TABLE.test(text)) cannotTell(spend);
    if (!IMAGE_START.test(text)) return;
    spend(text.length * marksIn(text), 0);
    parse(text, ...rest);
  };
  return md;
}

/** What import wrote: the paper, by '', and its sections' files, by their
 *  paths from the paper's folder; and by folder, each file's there, the
 *  directives that it wrote itself, for tables and sections */
export interface Written { texts: ReadonlyMap<string, string>; directives: ReadonlyMap<string, ReadonlySet<string>> }

/** Where `path` leads by the links in it, of which some file or folder may not
 *  be there yet */
function realPathOf(path: string, links = 0): string {
  try {
    return realpathSync.native(path);
  } catch {
    try {
      if (links < 32) return realPathOf(resolve(dirname(path), readlinkSync(path)), links + 1);
    } catch { /* No link */ }
    return dirname(path) === path ? path : join(realPathOf(dirname(path), links), basename(path));
  }
}

/** A file as a read of the paper has it: its `text`, or that it's out of the
 *  folder, so import doesn't read it, or neither, where there's none */
interface PaperFile { text?: string; isUnread?: true; read?: boolean; again?: number }

/** What a read of the paper finds out */
interface Found {
  /** Whether a file is spelled otherwise, as M.md for m.md */
  isRespelled?: true;
  /** The author's own files that were read, and whether for their tables
   *  alone: not one that can be import's by another spelling */
  authors: Map<string, { path: string; tablesOnly: boolean }>;
}

/** The files of the paper at `parent`, as export reads them: those import
 *  wrote, and the Markdown files in the paper's folder, but none out of it,
 *  also by a link. One spelled otherwise is that file where the disk `folds`
 *  names, as on macOS and Windows. A small file can have thousands of
 *  includes of one, so each read of one takes work, for its length too, but
 *  for the first of one import wrote. */
function sectionsIn({ texts, directives }: Written, parent: string, spend: Spend, folds: boolean, found: Found): EmbedResolver {
  const root = dirname(parent), files = new Map<string, PaperFile>(), byRealPath = new Map<string, PaperFile>();
  for (const [path, text] of texts) files.set(path ? resolve(root, path) : parent, { text, ...path ? {} : { read: true } });
  // See key in imported-pictures.ts. Windows takes the dots and spaces that end a name off.
  const keyOf = (path: string) => (sep === '\\' ? path.replace(/[. ]+(?=\\|$)/g, '') : path).normalize().toLowerCase().toUpperCase().normalize();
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
      if (paths ? paths.length > 1 || paths[0].toLowerCase() !== path.toLowerCase() : sep === '\\' && /~\d.*\.q?md$/i.test(path)) cannotTell(spend);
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
        // One whose table is in Word has some
        const file = ownTables.has(path) ? {} : fileAt(path);
        tablesOf = file.text === undefined ? undefined : path;
        if (tablesOf) return undefined;
        take(sizeOf(path));
        return tableOf(file.isUnread ? UNREAD_MARKDOWN : UNREAD);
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
  const holdsImage = [...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX) || withDirectives.length > 0 && text.includes(']:'));
  if (!holdsImage && !withDirectives.length) return { images: new Set(), files: new Set() };

  let steps = MOST_STEPS, marks = MOST_MARKS;
  const spend: Spend = (someSteps, someMarks) => {
    steps -= someSteps;
    marks -= someMarks;
    if (steps < 0 || marks < 0) throw new RangeError('Too much to read');
  };
  let files = new Set<string>();
  try {
    for (const text of hidden) spend(0, marksIn(text));
    files = new Set(withDirectives.flatMap(([file, text]) => documentEmbeds(text).filter(({ source }) => !isOwn(file, source))
      .map(({ directive }) => resolve(dirname(parent), posix.dirname(file), directive.path))));
    if (!holdsImage) return { images: new Set(), files };
    const images = new Set<string>(), found: Found = { authors: new Map() };
    const read = (folds: boolean) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(written, parent, spend, folds, found), parent, imageParser(spend))) images.add(image);
    };
    read(true);
    if (found.isRespelled) read(false);
    // But for what the author's own files bring in by themselves, without
    // the text of a section import wrote, which one of them can include
    const authors = [...found.authors.values()];
    if (images.size && authors.length) {
      const blank = { directives, texts: new Map([...texts.keys()].map(path => [path, ''])) };
      const resolver = sectionsIn(blank, parent, spend, true, found);
      const alone = authors.map(({ tablesOnly }, k) => '<!-- embed: ' + k + '.md' + (tablesOnly ? ' tables-only=true' : '') + ' -->').join('\n\n');
      const resolveRelative = (base: string, name: string) => base === parent ? authors[parseInt(name)].path : resolver.resolveRelative(base, name);
      for (const image of imagesRead(alone, { ...resolver, resolveRelative }, parent, imageParser(spend))) images.delete(image);
    }
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
