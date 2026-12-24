// What hidden text in a Word document would have the next export read.
// Export hides only an HTML comment or the Markdown of an image it couldn't
// embed, and import writes that in the Markdown as it is. Text made by hand
// can name a file there that isn't the paper's, which the next export would
// put in Word. Whether export reads it turns on all that's around it, as
// what an image before it leaves open, so import doesn't work that out: it
// has export's own parser read what import wrote, and imported-pictures.ts
// warns of the files it finds.
//
// A parse can take time in the square of a paragraph, or of a run of spaces,
// and memory many times the text's, and someone else wrote this text. So the
// parser skips each paragraph and cell that holds no image, and reads none
// past MOST_STEPS, nor a paper that hides more than MOST_MARKS. Import then
// says it didn't look.
import type MarkdownIt from 'markdown-it';
import { dirname, posix, resolve } from 'path';
import { documentEmbeds, parseEmbedDirective, type EmbedResolver } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';
import { normalizeNewlines } from './newlines';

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

/** What `text`'s runs of spaces and line ends take the few patterns that look
 *  for the end of one from each space in it, as those of directives do */
function spaceSteps(text: string): number {
  let steps = 0, run = 0;
  for (let at = 0; at <= text.length; at++) {
    const code = text.charCodeAt(at);
    if (code <= 32 || code > 127 && /\s/.test(text[at])) run++;
    else { steps += 3 * run * run; run = 0; }
  }
  return steps;
}

/** The most marks import reads that a paper hides, some megabytes of prose,
 *  and that sections have where the paper includes one again */
const MOST_MARKS = 250_000;
/** The most a paper's parse can go over, some seconds: each mark of a
 *  paragraph with an image by its length, and spaceSteps */
const MOST_STEPS = 3e9;

/** Takes from the work reading a paper may be, and throws past that */
type Spend = (steps: number, marks: number) => void;

/** Export's parser, but for paragraphs and cells without images */
function imageParser(spend: Spend): MarkdownIt {
  const md = createMarkdownIt();
  const parse = md.inline.parse.bind(md.inline);
  md.inline.parse = (text, ...rest) => {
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

/** The files of the paper at `parent`, as export reads them, but no other
 *  from the disk. A small file can have thousands of includes of one, so each
 *  read of it after the first takes work, for its length too. */
function sectionsIn(texts: Written['texts'], parent: string, spend: Spend): EmbedResolver {
  const files = new Map([...texts].map(([path, text]) => [path ? resolve(dirname(parent), path) : parent, { text, again: undefined as Parameters<Spend> | undefined, read: !path }]));
  // As macOS and Windows take a path (see key in imported-pictures.ts), but
  // for those of two files, as i.md and \u0131.md, where the disk decides
  const keyOf = (path: string) => path.normalize().toLowerCase().toUpperCase().normalize();
  const spelled = new Map<string, string[]>();
  for (const path of files.keys()) spelled.set(keyOf(path), [...spelled.get(keyOf(path)) ?? [], path]);
  return {
    resolveRelative: (base, path) => resolve(dirname(base), path),
    readFile: path => {
      const paths = files.has(path) ? [path] : spelled.get(keyOf(path)) ?? [];
      if (paths.length > 1) spend(Infinity, 0);
      const file = files.get(paths[0]);
      if (!file) return null;
      if (file.read) spend(...file.again ??= [spaceSteps(file.text), marksIn(file.text) + file.text.length / 50]);
      file.read = true;
      return Buffer.from(file.text);
    },
  };
}

/** The images and other files the next export of the paper at `parent` reads
 *  in what import wrote, `texts`, with the text the document had `hidden` in
 *  it: the images' paths, from the paper's folder, and the absolute paths of
 *  the files that include and embed directives name, but for import's own,
 *  `directives`. Or undefined where import can't tell. */
export function filesRead({ texts, directives }: Written, parent: string, hidden: readonly string[]): { images: Set<string>; files: Set<string> } | undefined {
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
  try {
    for (const text of hidden) spend(0, marksIn(text));
    for (const text of texts.values()) spend(spaceSteps(text), 0);
    const images = holdsImage ? imagesRead(texts.get('')!, sectionsIn(texts, parent, spend), parent, imageParser(spend)) : new Set<string>();
    // Where export's parser goes on past an error, as in a grid table
    if (steps < 0 || marks < 0) return undefined;
    const files = withDirectives.flatMap(([file, text]) => documentEmbeds(text).filter(({ source }) => !isOwn(file, source))
      .map(({ directive }) => resolve(dirname(parent), posix.dirname(file), directive.path)));
    return { images, files: new Set(files) };
  } catch {
    // Too much, or the stack's end, which V8's regular expressions reach at
    // some millions of characters. Export fails there too, but import needn't.
    return undefined;
  }
}
