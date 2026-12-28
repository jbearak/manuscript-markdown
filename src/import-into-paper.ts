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
import { basename, dirname, posix, resolve } from 'path';
import { BibtexReader } from './bibtex-parser';
import { computeCodeRegions, isInsideCodeRegion } from './code-regions';
import type { ConvertResult } from './converter';
import { criticSpanStarts } from './critic-markup';
import { MARKDOWN_FILE_RE, sourceId, type MarkdownSection } from './embed-preprocess';
import { criticSpanAt } from './inline-syntax';
import { frontmatterRange } from './frontmatter';
import type { KeepsPicture } from './imported-pictures';
import type { MarkdownFileAvailable } from './markdown-embed-import';
import { citationKeysAsExported } from './md-to-docx';
import { blocksIn, extractFootnoteDefinitions } from './md-to-docx-parse';
import { isAddedTwice, matchLines, mergeLines, theirLines, theirWords } from './merge-lines';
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
   *  their absolute paths in place of its files', `pictures` too, and
   *  `bibtex` in place of its .bib file's, whatever problems its values have */
  toWord(paper: string, sections: ReadonlyMap<string, string>, bibtex: string, pictures: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array>;
  /** Import `docx`, each section by the name it has, with the author and time
   *  of each tracked change if `credits`, and the author's own pictures (see
   *  convertDocx's keepsPicture) */
  fromWord(docx: Uint8Array, credits: boolean, keepsPicture: KeepsPicture): Promise<ConvertResult>;
  /** The files the paper, whose text is `paper`, includes now */
  sections(paper: string): Promise<MarkdownSection[]>;
  /** The text of the .bib file the paper cites from, if any */
  bibtex?: string;
  available: MarkdownFileAvailable;
}

export interface IntoPaper {
  /** What the import of the .docx gave, for its pictures and warnings */
  result: ConvertResult;
  /** The text to give each of the paper's files that changes, by its path
   *  from the paper's folder, with the text it's to replace */
  changed: Map<string, { from: string; to: string }>;
  /** New files, by their paths from the paper's folder: copies of what the
   *  coauthor changed in files whose newer edits it can't be put in */
  created: Map<string, string>;
  /** The works the coauthor cited that the paper's .bib file lacks, if any,
   *  as BibTeX to merge into it */
  works?: string;
  warnings: string[];
}

/** After a tracked change, who made it */
const CREDIT_RE = /(?:\+\+|--|~~)\}\{@/;
/** When a comment or a tracked change was made, after who made it */
const DATES_RE = /((?:>>|\{)@[^\n|{}>]* )\(\d{4}-\d\d-\d\d \d\d:\d\d\)(?= \||\})/g;
/** `theirs` with the dates `untouched` has in each line that's otherwise the
 *  same: a paper with no `timezone` has its dates in the computer's, so they
 *  move where it was exported in another. No one edits a comment's date. */
function withOurDates(theirs: string, untouched: string): string {
  const [ours, lines] = [untouched, theirs].map(text => text.split('\n'));
  const [a, b] = [untouched, theirs].map(text => {
    const code = computeCodeRegions(text);
    return text.replace(DATES_RE, (all, who, at) => isInsideCodeRegion(at, code) ? all : who + '()').split('\n');
  });
  matchLines(a, b).forEach((to, at) => { if (to >= 0) lines[to] = ours[at]; });
  return lines.join('\n');
}

/** What `texts` define, each of which a paper may have only once: a comment's
 *  ID, a note's label, or a figure's, a table's or an equation's. With each,
 *  what it's defined as: its comment, or its line. */
const namesIn = (texts: Iterable<string>) => new Map([...texts].flatMap(text =>
  [...text.matchAll(/\{#([\w-]+)>>|^(\[\^[\w-]+\]):|\{#((?:fig|tbl|eq)-[\w-]+)/gm)].map(match => {
    const end = text.indexOf('\n', match.index), line = text.slice(match.index, end < 0 ? undefined : end);
    return [match[1] ?? match[2] ?? match[3], match[3] ? text.slice(text.lastIndexOf('\n', match.index) + 1, match.index) + line : match[1] ? line.split('<<}', 1)[0] : line] as const;
  })));

/** Those of the same that `text` refers to */
const namesUsedIn = (text: string) => new Set([...text.matchAll(/\{#([\w-]+)\}|((?!^\[\^[\w-]+\]:)\[\^[\w-]+\])|@([Ff]ig|[Tt]bl|[Ee]q)(-[\w-]*\w)/gm)].map(match => match[1] ?? match[2] ?? match[3].toLowerCase() + match[4]));

/** A file's folder and its text, as written and with its escapes read, as in
 *  plot%281%29.png, to look for pictures in (see namesPicture) */
const toSearch = ({ path, text }: MarkdownSection) => ({ folder: dirname(path), texts: [text, text.replace(/\\([!-/:-@[-`{-~])/g, (_, char) => char)
  .replace(/(?:%[\da-f]{2})+/gi, escaped => { try { return decodeURIComponent(escaped); } catch { return escaped; } })].map(read => read.replace(/\\/g, '/').normalize()) });

/** Whether one of `files` names the picture at `path`, which is absolute: its
 *  file's name is there, and what comes before it leads to its folder */
function namesPicture(path: string, files: readonly ReturnType<typeof toSearch>[]): boolean {
  const name = basename(path).normalize();
  return files.some(({ folder, texts }) => texts.some(text => {
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      // From each place it may start at, as a folder's name can have a space
      const [line] = /[^\n]*$/.exec(text.slice(Math.max(0, at - 1024), at))!;
      if ([0, ...[...line.matchAll(/[\s()<>"'=]/g)].slice(-50).map(({ index }) => index + 1)].some(start => {
        const before = line.slice(start);
        return (!before || before.endsWith('/')) && resolve(folder, before, name).normalize() === path.normalize();
      })) return true;
    }
    return false;
  }));
}

const withoutFrontmatter = (text: string): [string, string] => {
  const start = frontmatterRange(text)?.bodyStart ?? 0;
  const body = text.slice(start).replace(/^\n+/, '');
  return [text.slice(0, text.length - body.length), body];
};

/** A definition taken out of a text's lines: a note's or a comment's, with the
 *  blank line before it, or, with no label, a link's */
interface Definition { label?: string; lines: string[] }

/** The comments whose text has lines of its own in `text`, by their IDs after
 *  {#, each with its first line and the one after its last */
function commentsApart(text: string): Map<string, [number, number]> {
  const found = new Map<string, [number, number]>(), state = { src: text, posMax: text.length };
  let line = 0, at = 0;
  const lineOf = (offset: number) => {
    for (let next = text.indexOf('\n', at); next >= 0 && next < offset; next = text.indexOf('\n', at)) { at = next + 1; line++; }
    return line;
  };
  for (const start of criticSpanStarts(text)) {
    if (start > 0 && text[start - 1] !== '\n') continue;
    const span = criticSpanAt(state, start);
    if (span?.kind !== 'comment' || span.id === undefined || !/^[ \t]*(?:\n|$)/.test(text.slice(span.end, span.end + 80))) continue;
    found.set('{#' + span.id, [lineOf(start), lineOf(span.end) + 1]);
  }
  return found;
}

/** The lines of `text`, and among them its notes' definitions, and those of
 *  the comments in `comments`, and its links' if `links` */
function withDefinitions(text: string, comments: ReadonlySet<string>, links = false): (string | Definition)[] {
  const all = text.split('\n'), parts: (string | Definition)[] = [], seen = new Set<string>();
  const found = [...commentsApart(text)].flatMap(([label, [start, end]]) => comments.has(label) ? [{ label, start, end }] : []);
  extractFootnoteDefinitions(text, (label, body, start) => { found.push({ label, start, end: start + body.split('\n').length }); });
  let at = 0;
  for (const { label, start, end } of found.sort((a, b) => a.start - b.start)) {
    if (start < at || seen.has(label)) continue;
    seen.add(label);
    const from = start > at && !all[start - 1] ? start - 1 : start;
    for (; at < from; at++) parts.push(all[at]);
    parts.push({ label, lines: all.slice(from, end) });
    at = end;
  }
  for (; at < all.length; at++) parts.push(all[at]);
  if (links && /^ {0,3}\[/m.test(text)) {
    // A link's definition shows nothing, so no block has its lines
    const lines = parts.flatMap((part, i) => typeof part === 'string' ? i : []), shown = new Set<number>();
    for (const { level, map } of blocksIn(lines.map(i => parts[i]).join('\n'))) {
      if (level === 0 && map) for (let k = map[0]; k < map[1]; k++) shown.add(k);
    }
    lines.forEach((i, k) => { if (!shown.has(k) && (parts[i] as string).trim()) parts[i] = { lines: [parts[i] as string] }; });
  }
  return parts;
}

/** How the author's text can take the coauthor's changes, which import writes
 *  its own way, as it does a list or a wrapped line: by the words of the
 *  whole text, by those of the lines both changed, or by the lines */
type Merge = (was: readonly string[], mine: readonly string[], theirs: readonly string[]) => readonly string[];
const MERGES: Merge[] = [(...texts) => theirWords(...texts)!, ...[theirWords, theirLines].map((clash): Merge => (...texts) => mergeLines(...texts, clash)!)];

/** `mine`, the author's text, with what `theirs` changed of `untouched`, both
 *  as import writes them, which puts the notes' definitions after the text,
 *  wherever the author has them, a comment's text after its paragraph, and
 *  no link's. So those are merged apart, each with the one of its label, and
 *  go back to their places. A note new in `theirs`, or one whose place is in
 *  what the coauthor deleted, goes last. A comment whose range is gone, as
 *  import writes a changed one in the text, goes too. */
function withChanges(untouched: string, mine: string, theirs: string, merge: Merge): string {
  // Each has a character that's in neither text for its place
  const places: Definition[] = [], isPlace = (char: string) => char.codePointAt(0)! >= first;
  let first = 0x100000;
  for (const [char] of (mine + theirs).matchAll(/[\u{100000}-\u{10FFFF}]/gu)) first = Math.max(first, char.codePointAt(0)! + 1);
  const comments = new Set(commentsApart(mine).keys()), shared = new Set([untouched, theirs].flatMap(text => [...commentsApart(text).keys()]).filter(label => comments.has(label)));
  const here = withDefinitions(mine, comments, true).map(part => typeof part === 'string' ? part : String.fromCodePoint(first + places.push(part) - 1));
  const [was, there] = [untouched, theirs].map(text => {
    const lines: string[] = [], notes = new Map<string, Definition>();
    for (const part of withDefinitions(text, shared)) if (typeof part === 'string') lines.push(part); else notes.set(part.label!, part);
    return { lines, notes };
  });
  const merged = merge(was.lines, here, there.lines);
  // The comments with a range in the text, whose own import can write in it
  const [ranges, rangesLeft] = [here, merged].map(lines => new Set(lines.flatMap(line => [...line.matchAll(/\{#[\w-]+(?=\})/g)].map(match => match[0]))));
  const left = new Set(places);
  const linesOf = (own: Definition): readonly string[] => {
    left.delete(own);
    if (own.label === undefined) return own.lines;
    if (ranges.has(own.label) && !rangesLeft.has(own.label)) return [];
    const before = was.notes.get(own.label), after = there.notes.get(own.label);
    there.notes.delete(own.label);
    // A comment import writes in the text, but for the ones that overlap it
    if (!before && after && own.label.startsWith('{#')) return own.lines[0] || !after.lines[0] ? after.lines : ['', ...after.lines];
    // One the coauthor deleted, with its references, goes
    return !before ? own.lines : after ? merge(before.lines, own.lines, after.lines) : [];
  };
  const lines: string[] = [];
  for (const line of merged) {
    const found = /[\u{100000}-\u{10FFFF}]/u.test(line) ? [...line].filter(isPlace) : [];
    const text = found.length ? [...line].filter(char => !isPlace(char)).join('') : line;
    if (text || !found.length) lines.push(text);
    for (const place of found) for (const own of linesOf(places[place.codePointAt(0)! - first])) lines.push(own);
  }
  const last = [...[...left].map(linesOf), ...[...there.notes.values()].map(note => note.lines)].filter(own => own.length);
  if (last.length) {
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    for (const own of last) {
      if (own[0]) lines.push('');
      for (const line of own) lines.push(line);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** What the coauthor changed, put in the paper's own files, or undefined
 *  where that can't be told: the .docx doesn't say what it was exported from,
 *  or the sections' places in it are lost, so import puts them all in the
 *  paper; or the paper is one import may not replace (see PaperHost.read). A
 *  file whose text at export is nowhere to be found is kept as it is. */
export async function importIntoPaper(docx: Uint8Array, host: PaperHost): Promise<IntoPaper | undefined> {
  const folder = dirname(host.path), name = posix.basename(host.path.replace(/\\/g, '/'));
  const absolute = (file: string) => file === name ? host.path : resolve(folder, file);
  const paper = host.read(host.path);
  if (paper === undefined) return undefined;
  const files = [{ path: host.path, text: paper }, ...await host.sections(paper)], current = files.map(({ text }) => text), searched = files.map(toSearch);
  // The pictures of the .docx that aren't their files' now, for the exports to
  // compare with it, as import gives each picture's size
  const pictures = new Map<string, Uint8Array>();
  const keepsPicture: KeepsPicture = (path, data, isThere) => {
    pictures.set(resolve(folder, path), data);
    return isThere && namesPicture(resolve(folder, path), searched);
  };
  let result = await host.fromWord(docx, false, keepsPicture);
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

  const imported = async (texts: ReadonlyMap<string, string>, credits: boolean) => {
    const sections = new Map([...texts].filter(([file]) => file !== name).map(([file, text]) => [absolute(file), text]));
    // With the works each side has, as one that's missing reads otherwise
    const exported = await host.toWord(texts.get(name)!, sections, result.bibtex, pictures).catch(error => {
      throw new Error('Import can\'t tell what the coauthor changed, as ' + name + ' can\'t be exported now. ' + (error instanceof Error ? error.message : error), { cause: error });
    });
    return host.fromWord(exported, credits, keepsPicture);
  };
  const credits = [...then.values()].some(text => CREDIT_RE.test(text));
  if (credits) result = await host.fromWord(docx, true, keepsPicture);
  // As the coauthor's .docx has it where its text at export is nowhere to be
  // found, as the file now may no longer include a section that's in there
  const base = new Map([...textsOf(result), ...then]);
  const untouched = textsOf(await imported(base, credits));
  // For what the coauthor changed in one of those, the file now is all
  // there is to tell by
  for (const file of untouched.keys()) if (!then.has(file)) untouched.delete(file);
  const newer = [...now].filter(([file]) => !then.has(file));
  if (newer.length) {
    const today = textsOf(await imported(new Map([...base, ...newer]), credits));
    for (const [file] of newer) if (today.has(file)) untouched.set(file, today.get(file)!);
  }
  const theirs = new Map([...textsOf(result)].map(([file, text]) => [file, withOurDates(text, untouched.get(file) ?? '')]));

  // Each changed file with the changes in it, its YAML and the rest as they were
  const merged = new Map([...then].filter(([file]) => theirs.has(file)));
  const edited = [...theirs].filter(([file, text]) => untouched.get(file) !== text).map(([file]) => file);
  // The ways to put them in, the one that keeps most of the author's lines
  // first, until one reads there as it does in the coauthor's file
  const ways = new Map(edited.filter(file => then.has(file)).map(file => {
    const [head, body] = file === name ? ['', then.get(file)!] : withoutFrontmatter(then.get(file)!), lines = body.split('\n');
    const texts = [...new Set(MERGES.map(merge => withChanges(untouched.get(file) ?? '', body, theirs.get(file)!, merge)))];
    const kept = new Map(texts.map(text => [text, matchLines(lines, text.split('\n')).filter(at => at >= 0).length]));
    return [file, texts.sort((a, b) => kept.get(b)! - kept.get(a)!).map(text => head + text)];
  }));
  while ([...ways.values()].some(texts => texts.length)) {
    const tried = [...ways].filter(([, texts]) => texts.length);
    for (const [file, texts] of tried) merged.set(file, texts.shift()!);
    const check = textsOf(await imported(new Map([...base, ...merged]), credits));
    for (const [file] of tried) if (check.get(file) === theirs.get(file)) ways.delete(file);
  }

  const into: IntoPaper = {
    result, changed: new Map(), created: new Map(), warnings: [],
    works: worksAdded(host.bibtex ?? '', result.bibtex, [...theirs.values()], [...untouched.values()]),
  };
  const taken = new Set([...theirs.keys()].map(file => file.toLowerCase()));
  const copy = (file: string, text: string) => {
    let copied = file;
    // Not again where it's there, as from the last time this was imported
    for (let k = 1; taken.has(copied.toLowerCase()) || copied === file || host.available(copied) !== true && host.read(absolute(copied)) !== text; k++) {
      if (k > 1000) throw new Error('Cannot find a name for a copy of ' + file + '.');
      copied = file.replace(MARKDOWN_FILE_RE, extension => '.imported' + (k > 1 ? '-' + k : '') + extension.toLowerCase());
    }
    taken.add(copied.toLowerCase());
    if (host.available(copied) === true) into.created.set(copied, text);
    return copied;
  };
  // What the author named since, which would mean the coauthor's of that name,
  // but where it's the coauthor's, from a copy imported before
  const before = namesIn(then.values()), since = namesIn([...current, ...now.values()]);
  for (const file of edited) {
    const mine = now.get(file), was = then.get(file), isMerged = was !== undefined && !ways.has(file);
    const text = isMerged ? merged.get(file)! : theirs.get(file)!, isNamedTwice = [...namesIn([text])].some(([id, as]) => since.has(id) && !before.has(id) && since.get(id) !== as);
    if (mine === undefined) {
      // A second copy of one the paper has twice, or one no longer there
      if (host.available(file) === true) {
        into.created.set(file, text);
        if (sources.sections.has(file)) into.warnings.push(file + ' is no longer there, so import wrote it again, with what the coauthor changed.');
      } else into.warnings.push(file + ' has unsaved edits, isn\'t UTF-8, or is a link or another file import can\'t change, so it was kept as it is. The coauthor\'s version is in ' + copy(file, text) + '.');
      continue;
    }
    const both = !isMerged ? undefined : mine === was ? text.split('\n') : mergeLines(was.split('\n'), mine.split('\n'), text.split('\n'));
    if (both?.join('\n') === mine) continue; // in it already
    if (both && !isNamedTwice && !isAddedTwice(both, mine.split('\n'), text.split('\n'))) into.changed.set(file, { from: mine, to: both.join('\n') });
    else {
      const why = was === undefined ? file + ' has changed since it was exported'
        : isNamedTwice ? 'A comment, note or label new in the paper has the same name as one new in ' + file
        : !isMerged ? 'Import can\'t put the coauthor\'s changes in ' + file + ' without changing more of it'
        : file + ' has changed since it was exported, in the same places';
      into.warnings.push(why + ', so it was kept as it is. The coauthor\'s version is in ' + copy(file, text) + '.');
    }
  }
  // Nor may one side's text refer to a note, a figure or the like that the
  // other deleted
  const usedIn = (texts: readonly string[]) => new Set(texts.flatMap(text => [...namesUsedIn(text)]));
  const defined = namesIn(theirs.values()), usedInTheirs = usedIn([...theirs.values()]);
  for (;;) {
    const replaced = new Set([...into.changed.values()].map(({ from }) => from));
    const texts = [...[...into.changed.values()].map(({ to }) => to), ...current.filter(text => !replaced.has(text)), ...[...into.created].flatMap(([file, text]) => theirs.has(file) ? text : [])];
    // But one the coauthor's own text lacks, as of a figure they deleted
    const still = namesIn(texts), lost = [...usedIn(texts)].filter(id => !still.has(id) && (defined.has(id) || !usedInTheirs.has(id)));
    const broken = [...into.changed].filter(([, { from, to }]) => lost.some(id =>
      defined.has(id) && namesUsedIn(to).has(id) && !namesUsedIn(from).has(id) || namesIn([from]).has(id) && !namesIn([to]).has(id)));
    if (!broken.length) break;
    for (const [file] of broken) {
      into.changed.delete(file);
      into.warnings.push('With the coauthor\'s changes in ' + file + ', the paper would refer to a comment, note or label that one of you has deleted, so it was kept as it is. The coauthor\'s version is in ' + copy(file, theirs.get(file)!) + '.');
    }
  }
  // Without the pictures no file names now, as the author has since renamed or
  // dropped a figure
  const written = [...searched, ...[...[...into.changed].map(([file, { to }]) => [file, to] as const), ...into.created].map(([file, text]) => toSearch({ path: absolute(file), text }))];
  const unnamed = [...result.images ?? []].filter(([path]) => !namesPicture(resolve(folder, path), written)).map(([, data]) => Buffer.from(data));
  if (unnamed.length) into.result = await host.fromWord(docx, credits, (path, data, isThere) => keepsPicture(path, data, isThere) || unnamed.some(picture => picture.equals(data)));
  return into;
}

/** The works of `imported`, the .bib file import gives, that `theirs` cite,
 *  `untouched` don't and `bibtex`, the paper's own, lacks, with the macros
 *  declared there. The rest of `imported` is as the paper was exported, so
 *  what the author has changed or deleted since stays so. */
function worksAdded(bibtex: string, imported: string, theirs: readonly string[], untouched: readonly string[]): string | undefined {
  const reader = new BibtexReader(), has = reader.parse(bibtex), works = reader.parse(imported);
  if ([...works.keys()].every(key => has.has(key))) return undefined;
  // In each, and in all as one, as a note may be defined in another file
  const citedIn = (texts: readonly string[]) => new Set([...texts, [...texts].join('\n\n')].flatMap(text => citationKeysAsExported(text, works).citedKeys));
  const before = citedIn(untouched), cited = citedIn(theirs);
  const { ranges, strings } = reader.scan(imported);
  const added = ranges.filter(({ key }) => cited.has(key) && !before.has(key) && !has.has(key));
  if (!added.length) return undefined;
  return [...strings, ...added].sort((a, b) => a.start - b.start).map(({ start, end }) => imported.slice(start, end))
    .filter(text => !/^@\s*preamble/i.test(text)).join('\n\n');
}

const LINE_END_RE = /\r\n|\r|\n/g;
/** `text` as the file whose text is `raw` starts and ends its lines: each it
 *  has as it's there, and a new one as the one before it */
function writtenAs(raw: string, text: string): string {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '', ends = raw.match(LINE_END_RE) ?? [];
  let end = ends[0] ?? '\n';
  if (ends.every(other => other === end)) return bom + text.replaceAll('\n', end);
  const lines = text.split('\n'), endOf = new Map<number, string | undefined>();
  matchLines(raw.slice(bom.length).split(/\r\n|\r|\n/), lines).forEach((to, at) => endOf.set(to, ends[at]));
  return bom + lines.map((line, i) => i === lines.length - 1 ? line : line + (end = endOf.get(i) ?? end)).join('');
}

const rawText = (file: string) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));

/** PaperHost's read, of the disk. Not a file that isn't UTF-8, which writing
 *  it again would damage. */
export function readPaperFile(file: string): string | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  try {
    return normalizeNewlines(rawText(file).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

/** Gives the paper's files, by their paths from `folder`, the text import has
 *  for them, or none if one changed since it was read */
export function writePaperFiles(folder: string, changed: IntoPaper['changed']): void {
  for (const [file, { from }] of changed) {
    if (readPaperFile(resolve(folder, file)) !== from) throw new Error(file + ' changed while the Word document was imported. Import it again.');
  }
  for (const [file, { to }] of changed) writeFileSync(resolve(folder, file), writtenAs(rawText(resolve(folder, file)), to));
}

/** What to say where the .bib file is a link, which import doesn't change */
export function linkedBibliographyWarning(bibliography: string, docx: string, works: string): string {
  return bibliography + ' is a link, which import doesn\'t change. Add the new works cited in ' + docx + ' to it:\n\n' + works + '\n';
}
