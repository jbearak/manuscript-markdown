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
import { dirname, isAbsolute, join, posix, resolve } from 'path';
import { documentEmbeds, parseEmbedDirective } from './embed-preprocess';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';
import { imagesRead } from './md-to-docx';
import { createMarkdownIt } from './md-to-docx-parse';

/** What every image starts with */
const IMAGE_START = /!\[|<img/i;

/** The characters that Markdown or HTML can give a meaning, for each of
 *  which a parser may go over all the text after it. Not those in the data of
 *  a picture in the Markdown itself, which can be most of a paper. */
const MARKS = new Uint8Array(128);
for (const mark of '\n!"#$&\'()*:<=>@[\\]^_`{|}~') MARKS[mark.charCodeAt(0)] = 1;

function marksIn(text: string): number {
  let count = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 128) count += MARKS[code];
  }
  return count;
}

/** What `text`'s runs of spaces and line ends take a pattern that looks for
 *  the end of one from each space in it, as those of directives do */
function spaceSteps(text: string): number {
  let steps = 0, run = 0;
  for (let at = 0; at <= text.length; at++) {
    const code = text.charCodeAt(at);
    if (code <= 32 || code > 127 && /\s/.test(text[at])) run++;
    else { steps += run * run; run = 0; }
  }
  return steps;
}

/** The most marks a paper hides that import reads, some megabytes of prose */
const MOST_MARKS = 500_000;
/** The most a paper's parse can go over, some seconds: each mark of a
 *  paragraph with an image by its length, and spaceSteps */
const MOST_STEPS = 3e9;

/** Export's parser, but for paragraphs and cells without images, and
 *  whether it skipped one that would take more than the steps `left` */
function imageParser(left: number) {
  const md = createMarkdownIt();
  const parse = md.inline.parse.bind(md.inline);
  const parser = { md, skipped: false };
  md.inline.parse = (text, ...rest) => {
    if (!IMAGE_START.test(text)) return;
    left -= text.length * marksIn(text);
    if (left < 0) parser.skipped = true;
    else parse(text, ...rest);
  };
  return parser;
}

/** What import wrote: the paper, by '', and its sections' files, by their
 *  paths from the paper's folder; and by folder, each file's there, the
 *  directives that it wrote itself, for tables and sections */
export interface Written { texts: ReadonlyMap<string, string>; directives: ReadonlyMap<string, ReadonlySet<string>> }

/** The files of the paper at `parent`, as export reads them, but no other
 *  from the disk */
function sectionsIn(texts: Written['texts'], parent: string) {
  // As macOS and Windows take a path
  const keyOf = (path: string) => path.normalize().toLowerCase();
  const files = new Map([...texts].map(([path, text]) => [keyOf(path ? resolve(dirname(parent), path) : parent), text]));
  // Each a few times, as a small file can have thousands of includes of one
  const cost = (text: string) => marksIn(text) + text.length / 100;
  let left = 500_000;
  for (const text of texts.values()) left += 4 * cost(text);
  const sections = {
    skipped: false,
    resolver: {
      resolveRelative: (base: string, path: string) => resolve(dirname(base), path),
      readFile: (path: string) => {
        const text = files.get(keyOf(path));
        if (text === undefined) return null;
        left -= cost(text);
        if (left < 0) sections.skipped = true;
        return left < 0 ? null : Buffer.from(text);
      },
    },
  };
  return sections;
}

/** The images the next export reads in `texts`, or undefined where that's too
 *  much to read */
function imagesIn(texts: Written['texts'], parent: string, hidden: readonly string[]): Set<string> | undefined {
  if (![...texts.values()].some(text => IMAGE_START.test(text) || text.includes(GRID_TABLE_PLACEHOLDER_PREFIX))) return new Set();
  let marks = 0, left = MOST_STEPS;
  for (const text of hidden) marks += marksIn(text);
  for (const text of texts.values()) left -= spaceSteps(text);
  if (marks > MOST_MARKS || left < 0) return undefined;
  const parser = imageParser(left), sections = sectionsIn(texts, parent);
  const images = imagesRead(texts.get('')!, sections.resolver, parent, parser.md);
  return parser.skipped || sections.skipped ? undefined : images;
}

/** The files that include and embed directives in hidden text name, of those
 *  the next export reads in what import wrote: all but its own */
function filesIn({ texts, directives }: Written): Set<string> {
  const files = new Set<string>();
  for (const [file, text] of texts) {
    const folder = posix.dirname(file);
    const isOwn = (directive: string) => !!directives.get(folder)?.has(directive.trim());
    // Most papers have none, so aren't parsed for it
    const mayRead = (line: string) => {
      const note = line.startsWith('[^') ? line.indexOf(']') + 1 : 0;
      const source = line[note] === ':' ? line.slice(note + 1) : line;
      return /embed|include/i.test(source) && !isOwn(source) && parseEmbedDirective(source) !== null;
    };
    if (!text.split('\n').some(mayRead)) continue;
    for (const { source, directive: { path } } of documentEmbeds(text)) if (!isOwn(source)) files.add(isAbsolute(path) ? path : join(folder, path));
  }
  return files;
}

/** The paths, from the folder of the paper, `parent`, of the images and other
 *  files the next export reads in what import wrote, with the text the
 *  document had `hidden` in it, or undefined where import can't tell */
export function filesRead(written: Written, parent: string, hidden: readonly string[]): { images: Set<string>; files: Set<string> } | undefined {
  try {
    const images = imagesIn(written.texts, parent, hidden);
    return images && { images, files: filesIn(written) };
  } catch {
    // As at the stack's end, which V8's regular expressions reach at some
    // millions of characters. Export fails there too, but import needn't.
    return undefined;
  }
}
