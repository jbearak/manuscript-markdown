// -----------------------------------------------------------
// Importing a .docx back into the paper it was exported from.
//
// Import writes all the Markdown anew, and Word's file doesn't hold all of
// what the author wrote: a section's own YAML, how a table or a comment is
// laid out, who made each tracked change. So the paper's files are not
// replaced by what import writes. Only what the coauthor changed goes into
// them, which is what import gives for the .docx that came back, but doesn't
// for one exported now from the same files. That needs the files as they were
// exported: export puts the ID of each one's text in the .docx (see sourceId),
// so they're the ones there now where the IDs agree, or else, as the author
// went on writing, those of a commit.
//
// The result is checked before anything is written: exported and imported,
// it has to give just what the coauthor's .docx does.
// -----------------------------------------------------------

import { lstatSync, readFileSync, writeFileSync } from 'fs';
import { dirname, posix, resolve } from 'path';
import { parseBibtex } from './bibtex-parser';
import type { ConvertResult } from './converter';
import { MARKDOWN_FILE_RE, sourceId } from './embed-preprocess';
import { frontmatterRange } from './frontmatter';
import type { MarkdownFileAvailable } from './markdown-embed-import';
import { matchLines, mergeLines, theirLines, theirWords } from './merge-lines';
import { normalizeNewlines } from './newlines';

export interface PaperHost {
  /** The paper, by its absolute path */
  path: string;
  /** The text of a file as the author has it, with each line end as \n and
   *  no byte order mark, or undefined where there's none that import may
   *  replace, as a link or one with unsaved edits */
  read(file: string): string | undefined;
  /** The text with this ID (see sourceId) in the paper's repository, if any */
  committed(id: string): string | undefined;
  /** Export the paper, whose text is `paper`, with those of `sections` by
   *  their absolute paths in place of its files' */
  toWord(paper: string, sections: ReadonlyMap<string, string>): Promise<Uint8Array>;
  /** Import `docx`, each section by the name it has, with the author and time
   *  of each tracked change if `credits` */
  fromWord(docx: Uint8Array, credits: boolean): Promise<ConvertResult>;
  available: MarkdownFileAvailable;
}

export interface IntoPaper {
  /** What the import of the .docx gave: its bibliography, pictures and warnings */
  result: ConvertResult;
  /** The text to give each of the paper's files that changes, by its path
   *  from the paper's folder, with the text it's to replace */
  changed: Map<string, { from: string; to: string }>;
  /** New files, by their paths from the paper's folder: copies of what the
   *  coauthor changed in files whose newer edits it can't be put in */
  created: Map<string, string>;
  /** Whether the coauthor cited works the paper didn't */
  hasNewWorks: boolean;
  warnings: string[];
}

/** After a tracked change, who made it */
const CREDIT_RE = /(?:\+\+|--|~~)\}\{@/;
const DATES_RE = /\(\d{4}-\d\d-\d\d \d\d:\d\d\)/g;
/** `theirs` with the dates `untouched` has in each line that's otherwise the
 *  same: a paper with no `timezone` has its dates in the computer's, so they
 *  move where it was exported in another. No one edits a comment's date. */
function withOurDates(theirs: string, untouched: string): string {
  const [ours, lines] = [untouched, theirs].map(text => text.split('\n'));
  const [a, b] = [ours, lines].map(list => list.map(line => line.replace(DATES_RE, '()')));
  matchLines(a, b).forEach((to, at) => { if (to >= 0) lines[to] = ours[at]; });
  return lines.join('\n');
}

/** What `texts` name, each of which a paper may have only once: a comment's
 *  ID, a note's label, or a figure's, a table's or an equation's */
const namesIn = (texts: Iterable<string>) => new Set([...texts].flatMap(text =>
  [...text.matchAll(/\{#([\w-]+)>>|^(\[\^[\w-]+\]):|\{#((?:fig|tbl|eq)-[\w-]+)/gm)].map(match => match[1] ?? match[2] ?? match[3])));

const withoutFrontmatter = (text: string): [string, string] => {
  const start = frontmatterRange(text)?.bodyStart ?? 0;
  const body = text.slice(start).replace(/^\n+/, '');
  return [text.slice(0, text.length - body.length), body];
};

/** What the coauthor changed, put in the paper's own files, or undefined
 *  where that can't be told: the .docx doesn't say what it was exported from,
 *  or the sections' places in it are lost, so import puts them all in the
 *  paper; or the paper is one import may not replace (see PaperHost.read). A
 *  file whose text at export is nowhere to be found is kept as it is. */
export async function importIntoPaper(docx: Uint8Array, host: PaperHost): Promise<IntoPaper | undefined> {
  const folder = dirname(host.path), name = posix.basename(host.path.replace(/\\/g, '/'));
  const absolute = (file: string) => file === name ? host.path : resolve(folder, file);
  let result = await host.fromWord(docx, false);
  const { sources } = result;
  const textsOf = (imported: ConvertResult) => new Map([[name, imported.markdown], ...imported.markdownFiles ?? []]);
  if (!sources || textsOf(result).size !== (result.markdownFiles?.size ?? 0) + 1) return undefined;

  // The files as they are, and as they were exported
  const now = new Map<string, string>(), then = new Map<string, string>();
  for (const [file, id] of [[name, sources.paper], ...sources.sections]) {
    const text = host.read(absolute(file));
    if (text !== undefined) now.set(file, text);
    const source = text !== undefined && sourceId(text) === id ? text : host.committed(id);
    if (source !== undefined) then.set(file, source);
  }
  if (!now.has(name)) return undefined;

  const imported = async (texts: ReadonlyMap<string, string>, credits: boolean) => {
    const sections = new Map([...texts].filter(([file]) => file !== name).map(([file, text]) => [absolute(file), text]));
    return host.fromWord(await host.toWord(texts.get(name)!, sections), credits);
  };
  const credits = [...then.values()].some(text => CREDIT_RE.test(text));
  if (credits) result = await host.fromWord(docx, true);
  const exported = await imported(new Map([...now, ...then]), credits);
  const untouched = textsOf(exported);
  const theirs = new Map([...textsOf(result)].map(([file, text]) => [file, withOurDates(text, untouched.get(file) ?? '')]));

  // Each changed file with the changes in it, its YAML and the rest as they were
  const merged = new Map(then);
  const edited = [...theirs].filter(([file, text]) => untouched.get(file) !== text).map(([file]) => file);
  // The author's text but for the words that changed, or where those don't
  // read there as they do in the coauthor's file, for the lines, or for all
  // of it: import writes a list or a comment its own way
  let left = edited.filter(file => then.has(file));
  for (const clash of [theirWords, theirLines, undefined]) {
    for (const file of left) {
      const [head, body] = file === name ? ['', then.get(file)!] : withoutFrontmatter(then.get(file)!);
      const text = theirs.get(file)!;
      merged.set(file, head + (clash ? mergeLines((untouched.get(file) ?? '').split('\n'), body.split('\n'), text.split('\n'), clash)!.join('\n') : text));
    }
    if (!left.length || !clash) break;
    const check = textsOf(await imported(new Map([...now, ...merged]), credits));
    left = left.filter(file => check.get(file) !== theirs.get(file));
  }

  const works = parseBibtex(exported.bibtex);
  const into: IntoPaper = {
    result, changed: new Map(), created: new Map(), warnings: [],
    hasNewWorks: [...parseBibtex(result.bibtex).keys()].some(key => !works.has(key)),
  };
  const taken = new Set<string>();
  const copy = (file: string, text: string) => {
    let copied = file;
    for (let k = 1; taken.has(copied.toLowerCase()) || copied === file || host.available(copied) !== true; k++) {
      if (k > 1000) throw new Error('Cannot find a name for a copy of ' + file + '.');
      copied = file.replace(MARKDOWN_FILE_RE, extension => '.imported' + (k > 1 ? '-' + k : '') + extension.toLowerCase());
    }
    taken.add(copied.toLowerCase());
    into.created.set(copied, text);
    return copied;
  };
  // What the author named since, which would mean the coauthor's of that name
  const before = namesIn(then.values()), since = namesIn(now.values());
  for (const file of edited) {
    const text = merged.get(file) ?? theirs.get(file)!, isNamedTwice = [...namesIn([text])].some(id => since.has(id) && !before.has(id));
    const mine = now.get(file), was = then.get(file);
    if (mine === undefined) {
      // One no longer there, or a second copy of one the paper has twice
      if (host.available(file) === true) into.created.set(file, text);
      else into.warnings.push(file + ' has unsaved edits, or is a link or another file import can\'t change, so it was kept as it is. The coauthor\'s version is in ' + copy(file, text) + '.');
    } else if (mine === was && !isNamedTwice) into.changed.set(file, { from: mine, to: text });
    else {
      const both = was === undefined ? undefined : mergeLines(was.split('\n'), mine.split('\n'), text.split('\n'))?.join('\n');
      if (both === mine) continue; // in it already
      if (both !== undefined && !isNamedTwice) into.changed.set(file, { from: mine, to: both });
      else {
        const why = isNamedTwice ? 'A comment, note or label new in the paper has the same name as one new in ' + file
          : file + ' has changed since it was exported' + (was === undefined ? '' : ', in the same places');
        into.warnings.push(why + ', so it was kept as it is. The coauthor\'s version is in ' + copy(file, text) + '.');
      }
    }
  }
  return into;
}

/** How a file ends its lines and starts, which an edited one keeps */
const asRead = (raw: string) => ({ bom: raw.startsWith('\uFEFF') ? '\uFEFF' : '', crlf: raw.includes('\r\n') });
const rewritten = (text: string, { bom, crlf }: ReturnType<typeof asRead>) => bom + (crlf ? text.replace(/\n/g, '\r\n') : text);

/** PaperHost's read, of the disk. Not a file whose lines end in more than one
 *  way, which writing it again would change. */
export function readPaperFile(file: string): string | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  const raw = readFileSync(file, 'utf8'), text = normalizeNewlines(raw.replace(/^\uFEFF/, ''));
  return rewritten(text, asRead(raw)) === raw ? text : undefined;
}

/** Gives a file the text import has for it, unless it changed since it was read */
export function writePaperFile(file: string, { from, to }: { from: string; to: string }): void {
  if (readPaperFile(file) !== from) throw new Error(file + ' changed while the Word document was imported. Import it again.');
  writeFileSync(file, rewritten(to, asRead(readFileSync(file, 'utf8'))));
}
