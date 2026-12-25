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
import { realpathSync } from 'fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'path';
import { PARA_PLACEHOLDER } from './critic-markup';
import { documentEmbeds, MAX_EMBED_FILE_BYTES, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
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

/** In place of a table whose file import doesn't read, which can have
 *  revisions, whose ends end one that starts before it */
const UNREAD_TABLE = '<table><tr><td>++} --} ~~} ==} <<}</td></tr></table>';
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
    if (JOINED_TABLE.test(text)) cannotTell(spend);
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

/** What a Markdown file in the paper's folder has that import didn't write,
 *  and the next export reads: but for its images, which are the author's. Or
 *  null where there's none to read, and undefined where a link leads out of
 *  the folder. */
function textThere(path: string, root: string): string | null | undefined {
  const isIn = (folder: string, file: string) => !/^\.\.(?:[\\/]|$)/.test(relative(folder, file)) && !isAbsolute(relative(folder, file));
  if (!isIn(root, path)) return null;
  try {
    const file = realpathSync.native(path);
    if (!isIn(realpathSync.native(root), file)) return undefined;
    return readRegularFileSync(file, MAX_EMBED_FILE_BYTES).toString().replace(/!(?=\[)/g, '.').replace(/<img/gi, '<imx');
  } catch {
    return null;
  }
}

/** How one read of the paper takes what import can't tell */
interface Reading {
  /** Whether the disk folds names, as macOS and Windows do, so that a file
   *  spelled otherwise, as M.md for m.md, is that file */
  folds: boolean;
  /** Whether a Markdown file whose tables alone are embedded has some, or an
   *  error for them, and not nothing, which leaves a list before it open */
  hasTables: boolean;
}

/** The files of the paper at `parent`, as export reads them. `onOther` says
 *  that the other way of one of `reading` would read otherwise. A small file
 *  can have thousands of includes of one, so each read of it after the first
 *  takes work, for its length too. */
function sectionsIn(texts: Written['texts'], parent: string, spend: Spend, reading: Reading, onOther: (way: keyof Reading) => void): EmbedResolver {
  const files = new Map<string, { text: string | null | undefined; again?: number; read: boolean }>();
  for (const [path, text] of texts) files.set(path ? resolve(dirname(parent), path) : parent, { text, read: !path });
  // See key in imported-pictures.ts. Windows takes the dots and spaces that end a name off.
  const keyOf = (path: string) => (sep === '\\' ? path.replace(/[. ]+(?=\\|$)/g, '') : path).normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>();
  for (const path of files.keys()) spelled.set(keyOf(path), [...spelled.get(keyOf(path)) ?? [], path]);
  const written = new Set(files.keys());
  const fileAt = (path: string) => {
    let file = files.get(path);
    if (!file) files.set(path, file = { text: textThere(path, dirname(parent)), read: false });
    return file;
  };
  return {
    resolveRelative: (base, relative) => {
      const path = resolve(dirname(base), relative);
      if (written.has(path)) return path;
      const paths = spelled.get(keyOf(path));
      // As a name Windows shortened, which can be any section's
      if (paths ? paths.length > 1 || paths[0].toLowerCase() !== path.toLowerCase() : sep === '\\' && /~\d.*\.q?md$/i.test(path)) cannotTell(spend);
      if (!paths) return path;
      onOther('folds');
      return reading.folds ? paths[0] : path;
    },
    readFile: (path, maxBytes) => {
      const file = fileAt(path);
      if (file.text === undefined) cannotTell(spend);
      if (typeof file.text !== 'string') return null;
      if (file.read) spend(0, file.again ??= marksIn(file.text) + file.text.length / 50);
      file.read = true;
      const data = Buffer.from(file.text);
      if (data.length > maxBytes!) cannotTell(spend);
      return data;
    },
    unread: {
      table: (directive, path) => {
        // Which export can show in an error, where CriticMarkup's ends count
        if (Object.values(directive).some(value => /\{[-+~=>#/]|[-+~=<]\}/.test(String(value)))) cannotTell(spend);
        if (!/\.q?md$/i.test(path) || typeof fileAt(path).text !== 'string') return UNREAD_TABLE;
        onOther('hasTables');
        return reading.hasTables ? UNREAD_TABLE : undefined;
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
export function filesRead({ texts, directives }: Written, parent: string, hidden: readonly string[]): { images?: Set<string>; files: Set<string> } {
  const isOwn = (file: string, directive: string) => !!directives.get(posix.dirname(file))?.has(directive.trim());
  const holdsImage = [...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX));
  // Most papers have none, so aren't parsed for them
  const withDirectives = [...texts].filter(([file, text]) => normalizeNewlines(text).split('\n').some(line => {
    const note = line.startsWith('[^') ? line.indexOf(']') + 1 : 0;
    const source = line[note] === ':' ? line.slice(note + 1) : line;
    return /embed|include/i.test(source) && !isOwn(file, source) && parseEmbedDirective(source) !== null;
  }));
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
    const images = new Set<string>(), others = new Set<keyof Reading>();
    const read = (reading: Reading) => {
      for (const image of imagesRead(texts.get('')!, sectionsIn(texts, parent, spend, reading, way => { others.add(way); }), parent, imageParser(spend))) images.add(image);
    };
    read({ folds: true, hasTables: false });
    if (others.has('folds')) read({ folds: false, hasTables: false });
    if (others.has('hasTables')) for (const folds of others.has('folds') ? [true, false] : [true]) read({ folds, hasTables: true });
    // But where export's parser goes on past an error, as in a grid table
    return steps < 0 || marks < 0 ? { files } : { images, files };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return { files };
  }
}
