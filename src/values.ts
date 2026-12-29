// What a value shortcode, {{< var key >}}, shows: the files frontmatter
// `values:` lists, the keys each gives, and a value's text with its
// options applied. The preview, Word export and the language server all
// read values here, so each shows a key as the others do; each side only
// wraps the text in its own markup. Where a shortcode starts and ends is
// read in inline-syntax.ts (valueSpanAt), as other inline syntax is.
//
// It reads JSON, YAML, CSV, TSV, Excel workbooks and Stata data sets, and
// an .rds file as the JSON R writes of it, where the user lets R run (see
// rds-values.ts). A file's keys are its
// nested objects' names joined with dots, as {"m1": {"age": 1.2}} gives
// `m1.age`, and a table's row keys and column names, as `age.estimate`,
// before which a workbook's sheet's name, as `Results.age.estimate`, or
// none, for its first sheet. A table's cells are also read by address, as
// {{< cell Results.B2 >}} reads them (see ValueSet.cells).
import { blockListAfter, closingQuoteFrom, frontmatterRange } from './frontmatter';
import { templatesOf, type Template } from './value-templates';
import { formatOf, formattedValue, levelKey, rowFor, type ResolvedValue } from './value-intervals';
import { ESTIMATE_DIGITS, fieldName, isEstimateName } from './value-names';
import { numberPart } from './value-cell';
import { parseCsv, scanCsv, type CsvCells } from './csv-parser';
import { pushAll } from './arrays';
import { LruCache } from './lru-cache';
import { yamlScalar } from './yaml-scalar';
import { READ_MISSING, READ_NUMBER, READ_OTHER, READ_QUOTED, READ_STRING, TAPE_ARRAY, TAPE_OBJECT, TapeWriter, tapeTree, type ValueTape } from './value-tape';
import { samePlainText, TableFiles, type TableSource } from './table-meet';
import { HashFilter, isPlace, keyHash, Meeting, NO_HASH, NodeMarks, PlaceBits, rangeHash, ROW_OF_MANY, ROW_SAME, sameValue, treeOf, type TableTree, TapeTree } from './value-meet';
import { KeysTwice } from './value-twice';
import type { YamlNotPlain } from './yaml-values';
import type { ValueSheetIndex, ValueWorkbook } from './xlsx-parser';
import { normalizeNewlines } from './newlines';
import { embedOptionStart, MARKDOWN_FILE_RE, type EmbedResolver } from './embed-preprocess';
import { isRds, needsR, rdsJsonOf } from './rds-values';
import { isForeignNetworkPath } from './network-path';
import type { DatedFile } from './git-times';
import { inPapers } from './project-files';
import type { ValueShortcode } from './inline-syntax';
import type { HtmlTableCellSource } from './html-table-parser';
import { decimalsForSig, finishedNumber, isPStyle, plainDecimal, STYLE_OPTIONS, styleOfOptions, type NumberStyle } from './value-styles';

/** A value as a file gives it: a number, with its text as the file has
 *  it, so `1.50` shows as `1.50`, a string, or missing (JSON's null). A
 *  workbook's number's text is what Excel shows, as `41.2%`, with its
 *  value and format, from which it's rounded again (see formatTypedCell). */
export type Value =
  | { kind: 'number'; text: string; excel?: ExcelNumber }
  | { kind: 'string'; text: string }
  | { kind: 'missing' };

/** A workbook cell's number: its value, the kind of number its format
 *  shows, and the format, as an embedded table's cell has them. `stata`
 *  for a data set's, whose shown digits Stata rounded from its binary
 *  value, so a changed mark keeps them (see excelNumberText) */
export interface ExcelNumber { raw: number; kind: HtmlTableCellSource['kind']; sourceFormat?: string; stata?: true }

/** Where a key came from, for the editor's hover and go to definition: a
 *  text file's line, from 0, or a workbook's cell, as `Results!B2`, which
 *  has no line (-1); and its file's digits=, which formatOf reads */
export interface ValueSource { file: string; line: number; cell?: string; digits?: FileDigits }

/** How numbers show, from frontmatter `value-digits`, `value-decimal-mark`
 *  and `value-digit-grouping`, each as the table setting of its name:
 *  digits after the mark, and the characters of the mark and of the
 *  groups of three digits, where they're set and not `source` */
export interface ValueFormat extends NumberStyle { digits?: number; decimalMark?: string; grouping?: string }

/** A values file's digits=, as its line gives it: in place of the document's
 *  value-digits for that file's numbers, `source` for the file's own digits */
export type FileDigits = number | 'source';

export interface Mapping { est?: string; lo?: string; hi?: string; ci?: string; p?: string }
export interface Field {
  line: number;
  cell?: string;
  /** The table address behind a named value, as its own file indexes it.
   *  A CSV record can span lines, and a sheet's grid can skip blank rows. */
  address?: string;
  /** A physical cell's heading, as '90% CI' or 'p.value'. */
  heading?: string;
  /** A row label such as an age group can look like an interval. */
  rowLabel?: true;
  value: Value;
  date?: boolean;
  list?: Field[];
  below?: Field;
  duplicate?: boolean;
  span?: 'lo' | 'hi';
  alias?: 'format' | 'model';
  /** A cell whose key an earlier cell gives by design, which gives no value
   *  of its own, the first kept: `column`, where an earlier column of its
   *  row has its name, as a model's two columns under one spanned name,
   *  with a warning, or `layout`, a key modelsummary's layout repeats, as
   *  `estimates.term`, without one */
  repeated?: 'column' | 'layout';
}
export interface ValueRow {
  line: number;
  cell?: string;
  fields: Map<string, Field>;
  column?: boolean;
}
/** `level`: its file's level=, the confidence level its interval has;
 *  `digits`: its file's digits= */
export interface LoadedRow extends ValueRow { file: string; prefix: string; defaults: Mapping; level?: string; digits?: FileDigits }
interface IndexedField { field: Field; file: string; digits?: FileDigits; prefix: string; parent?: string; name?: string }
export interface ValueIssue { line: number; message: string; fix?: string }

export interface ValueSet {
  rows: Map<string, LoadedRow>;
  shadowedRows: Map<string, string>;
  entry(key: string): IndexedField | undefined;
  issues: ValueIssue[];
  templates: Map<string, Template>;
  values: Map<string, Value>;
  /** Each table's cells, by `{{< cell >}}`'s key lowercased, as Excel reads
   *  addresses and sheet names without regard to case: the sheet's name,
   *  a dot and the address, as `results.b2`, or the address alone in a CSV
   *  or TSV file or a workbook's first sheet, after the file's prefix,
   *  with the key as the file writes it, as `Results.B2` */
  cells: Map<string, { key: string; value: Value; source: ValueSource; field: Field; prefix: string;
    /** The files that give it, as written, where a later one than its own does too */
    files?: [string, string] }>;
  beside(file: string, prefix: string, address: string, step: -1 | 1): (Field & { address: string }) | undefined;
  format: ValueFormat;
  /** Keys given twice with different values, which show their shortcode,
   *  each with its warning, as a wrong number mustn't show silently */
  conflicts: Map<string, string>;
  /** Frontmatter `value-strict: true`: export stops at any value's warning */
  strict?: boolean;
  /** Each values file older than a file its from= names, with the warning
   *  each of its values gets where it's used */
  stale: Map<string, string>;
  /** The files values files' from= name, resolved, which the editor
   *  watches as it does the values files */
  dependencies: string[];
  /** The values files listed that couldn't be read, as written: not
   *  found, too large, on another machine, or not valid */
  unread: string[];
  /** Those files, with the prefix their keys would have, and whether they'd
   *  have cells. A key that no file gives may be in one (see unreadFor). */
  unreadFiles: { path: string; prefix: string; cells: boolean }[];
  /** Why each file listed that the user can have read gives no values, or
   *  none yet, as an .rds file or one outside the project, and the prefix its
   *  keys would have, which a key no file gives is warned with */
  waits: { prefix: string; message: string; isOutside?: boolean }[];
  sources: Map<string, ValueSource>;
  /** The files listed, resolved, in order */
  files: string[];
  warnings: string[];
  /** Each column name, as a key, of a table whose first row was taken to
   *  name its columns, with the file's path as written */
  headerNames?: Map<string, HeaderName>;
  /** Each file's level= as written, by its cells' prefix and resolved
   *  path (see levelKey), for {level} of its cells, which have no row to
   *  carry it */
  levels?: Map<string, string | undefined>;
  /** What it was read from, where readValues was given `open` sets, and
   *  the set itself, which a section's own has its paper's of */
  read?: SetRead & { set: ValueSet };
}

/** A file frontmatter lists, with its options: `prefix=`, and
 *  `header-row=`, a table's row of column names, and `digits=`, its
 *  numbers' default digits, as written */
export interface ValueFile extends Mapping { path: string; prefix?: string; headerRow?: string; line: number; from?: string[]; level?: string; digits?: string }

/** The most bytes a values file may have, which is read whole */
export const MAX_VALUES_FILE_BYTES = 16 * 1_048_576;

/** The most bytes a table, CSV, TSV or Stata, may have, whose 1,000,000
 *  cells (see MAX_TABLE_VALUES) bound what it takes, so R's write.csv of
 *  that many at 15 digits, some 18 MB, is read */
export const MAX_TABLE_FILE_BYTES = 32 * 1_048_576;

/** The most bytes the values file at `path` may have, by its extension */
function maxBytesOf(path: string): number {
  return /\.(?:csv|tsv|tab|dta)$/i.test(path) ? MAX_TABLE_FILE_BYTES : MAX_VALUES_FILE_BYTES;
}

/** The Word field a value is exported as, ADDIN MANUSCRIPT_VALUE {json} */
export const VALUE_FIELD = 'MANUSCRIPT_VALUE';

/** The payload of a value's Word field: its shortcode as written and the
 *  text export showed, by which import tells whether someone changed it */
/** `stray` is one that is no value's, but a mark's of what only the paper has (see strayMarkName) */
export interface ValueFieldPayload { src: string; shown: string; stray?: true }

/** The payload of a field's instruction, where it's a value's */
export function valueFieldPayload(instruction: string): ValueFieldPayload | undefined {
  const match = /^\s*ADDIN\s+MANUSCRIPT_VALUE\s+(\{[\s\S]*\})\s*$/.exec(instruction);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(match[1]);
    return typeof parsed?.src === 'string' && typeof parsed?.shown === 'string' ? { src: parsed.src, shown: parsed.shown } : undefined;
  } catch {
    return undefined;
  }
}

/** The files frontmatter `values:` lists: a path, a block list of them or
 *  an inline list, each a path then options, as an embed directive's */
export function valueFilesOf(markdown: string): ValueFile[] {
  const range = frontmatterRange(markdown);
  if (!range) return [];
  const yaml = markdown.slice(range.yamlStart, range.closingStart);
  const lines = yaml.split('\n');
  const firstLine = markdown.slice(0, range.yamlStart).split('\n').length - 1;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at].replace(/\r$/, '');
    const match = /^values:(.*)$/.exec(line);
    if (!match) continue;
    const rest = match[1].trim();
    if (!rest || rest.startsWith('#')) {
      const list = blockListAfter(lines, at);
      return list ? list.items.map(item => valueFileOf(item.text, firstLine + item.line)).filter(isFile) : [];
    }
    if (rest.startsWith('[')) return inlineItems(rest).map(item => valueFileOf(item, firstLine + at)).filter(isFile);
    const one = valueFileOf(rest, firstLine + at);
    return one ? [one] : [];
  }
  return [];
}

/** The items of an inline list, `[a.json, "b c.json" prefix=m]`, each as
 *  written, quotes and all, so valueFileOf can tell a quoted path from the
 *  options after it. A comma or `]` inside quotes is the path's. */
function inlineItems(text: string): string[] {
  const items: string[] = [];
  let item = 1;
  for (let at = 1; at < text.length; at++) {
    const c = text[at];
    if ((c === '"' || c === "'") && /^[ \t]*$/.test(text.slice(item, at))) {
      const close = closingQuoteFrom(text, at);
      if (close < 0) break;
      at = close;
    } else if (c === ',' || c === ']') {
      items.push(text.slice(item, at));
      item = at + 1;
      if (c === ']') return items;
    }
  }
  items.push(text.slice(item));
  return items;
}

function isFile(file: ValueFile | undefined): file is ValueFile {
  return file !== undefined;
}

/** A list item, `text`, as written: its path, in quotes, read as YAML
 *  reads them, where it holds text that reads as an option, then options
 *  as `prefix=m1`, to a comment, which a space and a # start */
function valueFileOf(text: string, line: number): ValueFile | undefined {
  const body = text.trim();
  if (!body) return undefined;
  let path: string | undefined;
  let options: string;
  if (body[0] === '"' || body[0] === "'") {
    const close = closingQuoteFrom(body, 0);
    if (close < 0) return undefined;
    path = yamlScalar(body.slice(0, close + 1));
    options = body.slice(close + 1).replace(/(^|[ \t])#.*$/s, '');
  } else {
    const plain = yamlScalar(body) ?? body;
    const end = embedOptionStart(plain);
    path = (end < 0 ? plain : plain.slice(0, end)).trim();
    options = end < 0 ? '' : plain.slice(end);
  }
  if (!path) return undefined;
  const file: ValueFile = { path, line };
  for (const word of options.split(/\s+/)) {
    const option = /^([\w-]+)=(\S+)$/.exec(word);
    if (option?.[1] === 'prefix') file.prefix = option[2];
    else if (option?.[1] === 'header-row') file.headerRow = option[2];
    else if (option?.[1] === 'from') file.from = option[2].split(',').filter(Boolean);
    else if (option?.[1] === 'level') file.level = option[2];
    // Empty too, as in `digits= 1`, so it's warned of
    else if (word.startsWith('digits=')) file.digits = word.slice('digits='.length);
    else if (option && /^(est|lo|hi|ci|p)$/.test(option[1])) file[option[1] as keyof Mapping] = option[2];
  }
  return file;
}

/** A values file's bytes as readValues read them, null where it couldn't
 *  be read, TOO_LARGE where the read refused it, or an .rds file's message
 *  where there's no JSON of it */
const TOO_LARGE = Symbol('too large');
type ValueFileRead = Uint8Array | null | string | typeof TOO_LARGE;

/** Why a file isn't read that the paper at `documentPath` may not show (see
 *  project-files.ts), or undefined */
const outsideProject = ({ project }: Pick<EmbedResolver, 'project'>, absolute: string, documentPath: string) =>
  project && !project.has(absolute, documentPath) ? 'is outside the project, so it wasn\'t read. ' + project.hint : undefined;

/** The file at `absolute`, listed as `file` by the paper at `documentPath` */
function readListed(resolver: EmbedResolver, absolute: string, file: string, documentPath: string): ValueFileRead {
  const outside = outsideProject(resolver, absolute, documentPath);
  if (outside) return 'Values file ' + file + ' ' + outside;
  try {
    if (!isRds(absolute)) return resolver.readFile(absolute, maxBytesOf(absolute));
    const json = rdsJsonOf(resolver, absolute);
    return !json ? null : 'data' in json ? json.data : 'file' in json ? resolver.readFile(json.file, MAX_VALUES_FILE_BYTES) : json.message;
  } catch {
    return TOO_LARGE;
  }
}

/** The .rds files `markdown`'s frontmatter lists, or the paper's it names
 *  does, resolved, that only R can read, which export waits for (see RdsReader) */
export function rdsFilesOf(markdown: string, documentPath: string, resolver: Pick<EmbedResolver, 'resolveRelative' | 'readFile' | 'project'>): string[] {
  const paper = paperOf(markdown, documentPath, resolver);
  if (paper) return paper.text === undefined ? [] : rdsFilesOf(paper.text, paper.path, inPapers(resolver, documentPath));
  return valueFilesOf(markdown).map(file => resolver.resolveRelative(documentPath, file.path))
    .filter((file, i, all) => isRds(file) && !isForeignNetworkPath(file, documentPath) && !outsideProject(resolver, file, documentPath) && all.indexOf(file) === i && needsR(resolver, file, 'values'));
}

/** The paper a section's `values:` names, as `values: ../paper.md`, whose
 *  settings it shows its values with, so it needn't repeat them */
export interface PaperOfSection {
  /** Its entry in `values:`, the others beside it, and its resolved path */
  file: ValueFile;
  others: ValueFile[];
  path: string;
  /** Its text, or why it isn't read. One whose `values:` names a paper in
   *  turn isn't followed, so what a section shows is found in one place. */
  text?: string;
  problem?: string;
  /** Whether the user can have it read (see ValueSet.waits) */
  waits?: boolean;
}

/** The paper `markdown`, a section at `documentPath`, names, if any */
export function paperOf(markdown: string, documentPath: string, resolver: Pick<EmbedResolver, 'resolveRelative' | 'readFile' | 'project'>): PaperOfSection | undefined {
  const files = valueFilesOf(markdown);
  const file = files.find(isPaper);
  if (!file) return undefined;
  const path = resolver.resolveRelative(documentPath, file.path);
  const paper: PaperOfSection = { file, others: files.filter(other => other !== file), path };
  const no = (problem: string) => ({ ...paper, problem });
  if (path === resolver.resolveRelative(documentPath, documentPath.replace(/^.*[\\/]/, ''))) return no('is this file, so it gives no values.');
  if (isForeignNetworkPath(path, documentPath)) return no('is on another computer, so it wasn\'t read.');
  const outside = outsideProject(resolver, path, documentPath);
  if (outside) return { ...no(outside), waits: true };
  let data: Uint8Array | null;
  try { data = resolver.readFile(path, MAX_VALUES_FILE_BYTES); } catch { return no('is too large to read.'); }
  if (!data) return no('couldn\'t be read.');
  const text = normalizeNewlines(new TextDecoder().decode(data));
  const next = valueFilesOf(text).find(isPaper);
  return next ? no('takes its own values from ' + next.path + ', and only one step is followed. Name that file here.') : { ...paper, text };
}

function isPaper(file: ValueFile): boolean {
  return MARKDOWN_FILE_RE.test(file.path);
}

/** The value-* settings in `markdown`'s frontmatter, each with its line */
function valueSettings(markdown: string): { name: string; line: number; text: string }[] {
  const range = frontmatterRange(markdown);
  if (!range) return [];
  const first = markdown.slice(0, range.yamlStart).split('\n').length - 1;
  return markdown.slice(range.yamlStart, range.closingStart).split('\n').flatMap((text, i) => {
    const name = /^(value-[\w-]+):/.exec(text)?.[1];
    return name && name !== 'value-strict' ? [{ name, line: first + i, text: text.trim() }] : [];
  });
}

/** The values of a section, `markdown`, whose `values:` names `paper`: those
 *  the paper itself reads, in its format. What the section sets beside that
 *  is ignored, with a warning, but value-strict, which either may turn on. */
function valuesOfPaper(markdown: string, paper: PaperOfSection, documentPath: string, resolver: EmbedResolver, uses: boolean, open?: readonly ValueSet[]): ValueSet {
  const given = paper.text === undefined ? readValuesUncached('', undefined, undefined, []) : readValues(paper.text, paper.path, inPapers(resolver, documentPath), uses, open);
  const issues: ValueIssue[] = [];
  const { file, others } = paper;
  const tell = (message: string, line = file.line) => { if (!issues.some(issue => issue.message === message && issue.line === line)) issues.push({ line, message }); };
  if (paper.problem) tell(file.path + ' ' + paper.problem);
  // Where a var may use one, as _variables.yml is looked for only then
  else if (uses && !given.files.length) tell(file.path + ' lists no values files.');
  const options = Object.keys(file).filter(key => key !== 'path' && key !== 'line');
  if (options.length) tell(file.path + ' gives its own files and settings, so the options after it are ignored.');
  for (const other of others) tell(other.path + ' isn\'t read, as ' + file.path + ' gives the values files. List it there.', other.line);
  for (const { name, line } of valueSettings(markdown)) tell(name + ' is ignored here, as ' + file.path + ' gives the settings. Set it there.', line);
  // The paper's own warnings, which name its files as it writes them
  for (const warning of given.warnings) tell('In ' + file.path + ': ' + warning);
  const own: ValueSet = { strict: undefined } as ValueSet;
  readValueFormat(markdown, Object.assign(own, { format: {}, warnings: [] }));
  for (const warning of own.warnings) if (warning.startsWith('value-strict')) tell(warning);
  // The paper's set, which others may share, under what is the section's own
  return Object.assign(Object.create(given) as ValueSet, {
    issues,
    warnings: issues.map(issue => issue.message),
    dependencies: [paper.path, ...given.dependencies],
    unread: paper.problem ? [file.path] : given.unread,
    waits: paper.waits ? [{ prefix: '', message: file.path + ' ' + paper.problem, isOutside: true }] : given.waits,
    unreadFiles: paper.problem ? [{ path: file.path, prefix: '', cells: true }] : given.unreadFiles,
    strict: given.strict || own.strict,
  });
}

/** What `markdown`, at `documentPath`, shows its values by, to tell whether
 *  two documents' settings are alike without reading their files */
export function valueSettingsKey(markdown: string, documentPath: string, resolver: Pick<EmbedResolver, 'resolveRelative'>): string {
  const at = (path: string) => resolver.resolveRelative(documentPath, path);
  return JSON.stringify([
    valueFilesOf(markdown).map(({ path, from, line: _, ...options }) => [at(path), from?.map(at), Object.entries(options).sort()]),
    valueSettings(markdown).map(setting => setting.text).sort(),
  ]);
}

/** The last set read, by its frontmatter, document and files' bytes, which
 *  a cached file's read gives again unchanged, so the preview and the
 *  editor, reading on each keystroke, rebuild no large file's index */
/** Whether two files' bytes are the same, as a file read again gives a
 *  new array of, as export's second read of a document's values does */
function sameBytes(a: Uint8Array, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!b || a.length !== b.length) return false;
  if (typeof Buffer !== 'undefined') return Buffer.compare(a, b) === 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameRead(a: Uint8Array | null | string, b: Uint8Array | null | string): boolean {
  return a === b || a instanceof Uint8Array && b instanceof Uint8Array && sameBytes(a, b);
}

/** What a set is read from, by which one read before is given again */
interface SetRead { frontmatter: string; documentPath?: string; paths: string[]; bytes: (Uint8Array | null | string)[]; times: (number | undefined)[] }

function sameSetRead(a: SetRead, b: SetRead): boolean {
  return a.frontmatter === b.frontmatter && a.documentPath === b.documentPath
    && a.paths.length === b.paths.length && a.paths.every((path, i) => path === b.paths[i])
    && a.bytes.length === b.bytes.length && a.bytes.every((bytes, i) => sameRead(bytes, b.bytes[i]))
    && a.times.length === b.times.length && a.times.every((time, i) => time === b.times[i]);
}

let lastRead: SetRead & { resolver?: EmbedResolver; set: ValueSet; at: number } | undefined;

/** The values of the files `markdown`'s frontmatter lists, read with
 *  `resolver` relative to `documentPath`. Of two files, or two places in
 *  one, that give a key the same value, the first is kept, with a warning;
 *  different values show the shortcode (see ValueSet.conflicts). A set
 *  read is never changed, so the last is given again where its frontmatter
 *  and files are the same. `uses`, whether a var shortcode is used, where
 *  `markdown` isn't all the text that may hold one, as a paper's sections
 *  or a .docx's fields, decides whether a Quarto project's _variables.yml
 *  is looked for. Where `values:` names a Markdown file, the set is that
 *  paper's (see valuesOfPaper). `open`, the sets of the documents open in
 *  the editor, are what's given again in place of the last read, so the
 *  sections of one paper share its set, and none outlives its documents. */
export function readValues(markdown: string, documentPath: string | undefined, resolver: EmbedResolver | undefined, uses = usesVar(markdown), open?: readonly ValueSet[]): ValueSet {
  const paper = documentPath && resolver && paperOf(markdown, documentPath, resolver);
  if (paper) {
    const set = valuesOfPaper(markdown, paper, documentPath, resolver, uses, open);
    noteDependencies(documentPath, set);
    return set;
  }
  const range = frontmatterRange(markdown);
  const frontmatter = range ? markdown.slice(0, range.closingStart) : '';
  let files = valueFilesOf(markdown);
  // Quarto's _variables.yml, looked for only where a var shortcode may use
  // it, as most documents have none
  if (!files.length && documentPath && resolver && !listsValues(markdown) && uses) files = quartoVariables(documentPath, resolver);
  let bytes: (Uint8Array | null | string)[] | undefined;
  // Each file's bytes, or that it was too large, which the reader uses
  // rather than read any file again
  let reads: ValueFileRead[] | undefined;
  // The times its files' from= files changed, which a stale warning reads
  let times: (number | undefined)[] = [];
  // Whether one is later than its values file's, so the stale check asks git
  let asksGit = false;
  if (documentPath && resolver) {
    reads = files.map(file => {
      const absolute = resolver.resolveRelative(documentPath, file.path);
      return isForeignNetworkPath(absolute, documentPath) ? null : readListed(resolver, absolute, file.path, documentPath);
    });
    // Kept only where every file was read, or not there
    if (!reads.includes(TOO_LARGE)) bytes = reads as (Uint8Array | null | string)[];
    try {
      // And the time of each file with a from=, which the stale check
      // compares with them, as a file written again with the same bytes
      const time = (relative: string) => {
        const absolute = resolver.resolveRelative(documentPath, relative);
        return isForeignNetworkPath(absolute, documentPath) ? undefined : resolver.modifiedTime?.(absolute);
      };
      times = files.flatMap(file => {
        if (!file.from) return [];
        const [written, ...changed] = [file.path, ...file.from].map(time);
        asksGit ||= written !== undefined && changed.some(at => at !== undefined && at > written);
        return [written, ...changed];
      });
    } catch {
      bytes = undefined;
    }
  }
  // The files read, by their paths, as Quarto's _variables.yml in place of
  // a _variables.yaml of the same bytes, whose warnings name it
  const paths = files.map(file => file.path);
  const read = bytes && { frontmatter, documentPath, paths, bytes, times };
  let again: ValueSet | undefined;
  // Not where git is asked, whose answer another document's set may have
  // from before a commit, which changes no time
  if (read && open) again = asksGit ? undefined : open.find(set => set.read && sameSetRead(set.read, read))?.read!.set;
  else if (read && lastRead && lastRead.resolver?.readFile === resolver?.readFile && sameSetRead(lastRead, read)
    // A stale file may since be committed, which changes no time, so
    // it's read again after as long as git's answers are kept
    && (!lastRead.set.stale.size || Date.now() - lastRead.at < 10_000)) again = lastRead.set;
  if (again) {
    noteDependencies(documentPath, again);
    return again;
  }
  const set = readValuesUncached(markdown, documentPath, resolver, files, reads, !!open);
  // One that can't be kept, or has no files to keep, as text with no
  // frontmatter export reads between a document's two reads, leaves the
  // last one kept; but not the document's own, whose values it no longer
  // lists, so a large set isn't kept for nothing
  if (open) {
    if (read?.bytes.length) set.read = { ...read, set };
  } else if (read?.bytes.length) lastRead = { ...read, resolver, set, at: Date.now() };
  else if (documentPath !== undefined && lastRead?.documentPath === documentPath) lastRead = undefined;
  noteDependencies(documentPath, set);
  return set;
}

/** The files a document's values come from, as its from= scripts, which
 *  readsDependency answers for, as of its last read, kept or not */
function noteDependencies(documentPath: string | undefined, set: ValueSet): void {
  if (documentPath !== undefined) {
    if (set.dependencies.length) readDependencies.set(documentPath, set.dependencies);
    else readDependencies.delete(documentPath);
  }
}

/** The file extensions of analysis scripts a from= names, which the
 *  editor and preview watch (see readsDependency) */
export const FROM_EXTENSIONS = ['R', 'r', 'Rmd', 'rmd', 'qmd', 'do', 'ado', 'py', 'jl', 'sas', 'sps', 'm', 'ipynb', 'sql', 'sh', 'smk', 'mk',
  // and the data an analysis reads, which a from= may name too
  'csv', 'tsv', 'txt', 'dat', 'dta', 'rds', 'RData', 'rda', 'parquet', 'feather', 'arrow', 'sav', 'xlsx', 'xls', 'json', 'yaml', 'yml'];
export const SCRIPT_GLOB = '**/*.{' + FROM_EXTENSIONS.join(',') + '}';
/** A path of a kind SCRIPT_GLOB watches */
export const FROM_FILE = new RegExp('\\.(?:' + FROM_EXTENSIONS.join('|') + ')$', 'i');

/** Whether any document's last read has `path` as a from= file, so a
 *  change to it may make its values out of date */
export function readsDependency(path: string): boolean {
  for (const dependencies of readDependencies.values()) if (dependencies.includes(path)) return true;
  return false;
}

/** Each document's from= files, as its last read found them, so a change
 *  to one refreshes its preview though another read since */
const readDependencies = new Map<string, string[]>();

/** Whether frontmatter has a `values:` key, even one listing nothing */
function listsValues(markdown: string): boolean {
  const range = frontmatterRange(markdown);
  return !!range && /^values:/m.test(markdown.slice(range.yamlStart, range.closingStart));
}

/**
 * Quarto's `_variables.yml`, where frontmatter has no `values:`: the one
 * in the Quarto project's folder, the nearest at or above the document's
 * with `_quarto.yml`, as Quarto reads it for `{{< var >}}`, and none
 * outside a project, as Quarto reads none there. None past eight folders up.
 */
/** Whether `markdown` has a var shortcode, which alone makes readValues
 *  look for a Quarto project's _variables.yml */
export function usesVar(markdown: string): boolean {
  return markdown.includes('{{<') && /\{\{<\s*var\b/.test(markdown);
}

function quartoVariables(documentPath: string, resolver: EmbedResolver): ValueFile[] {
  for (let up = 0; up <= 8; up++) {
    const folder = '../'.repeat(up);
    // Either spelling of each, as Quarto reads both
    const project = resolver.resolveRelative(documentPath, folder + '_quarto.yml');
    if (isForeignNetworkPath(project, documentPath)) return [];
    try {
      if (!resolver.readFile(project, 1_048_576) && !resolver.readFile(resolver.resolveRelative(documentPath, folder + '_quarto.yaml'), 1_048_576)) continue;
      for (const path of [folder + '_variables.yml', folder + '_variables.yaml']) {
        if (resolver.readFile(resolver.resolveRelative(documentPath, path), MAX_VALUES_FILE_BYTES)) return [{ path, line: -1 }];
      }
      return [];
    } catch {
      return [];
    }
  }
  return [];
}

function readValuesUncached(markdown: string, documentPath: string | undefined, resolver: EmbedResolver | undefined, files: ValueFile[], prefetched?: ValueFileRead[], shared = false): ValueSet {
  // Retain the reader's index. Only a format needs a field's parent,
  // so avoid copying every field into another map when loading large files.
  const loaded: { read: Pick<FlatValues, 'values' | 'lists' | 'rows'>; prefix: string; file: string; digits?: FileDigits }[] = [];
  // Each file's cells by address, in order, from which set.cells is built
  // the first time it's read, as a large table's are seldom all used
  const cellFiles: CellFile[] = [];
  // Look in the estimate's own table. The combined index may give the
  // address to a different file, even when the estimate's key is unique.
  function beside(file: string, prefix: string, address: string, step: -1 | 1) {
    const dot = address.lastIndexOf('.') + 1;
    const match = /^([A-Z]+)([1-9]\d*)$/.exec(address.slice(dot));
    if (!match) return;
    const column = columnIndex(match[1]) + step;
    if (column < 0) return;
    const key = address.slice(0, dot) + columnLetters(column) + match[2];
    const field = cellFiles.find(source => source.file === file && source.prefix === prefix)?.cells.get(key);
    if (field) return { ...field, address: key };
  }
  function entry(full: string): IndexedField | undefined {
    for (const { read, prefix, file, digits } of loaded) {
      if (!full.startsWith(prefix)) continue;
      const key = full.slice(prefix.length);
      // A two-item list is available only where no plain leaf won the
      // flattened key, regardless of which member was visited first.
      const field = read.values.get(key) ?? read.lists.get(key);
      if (field) return { field, file, digits, prefix, parent: field.parent && prefix + field.parent, name: field.name };
      if (read.rows.has(key)) return;
    }
  }
  // A lazily read table's values, sources and rows, after each file's own
  // given eagerly, as views on it, in the files' order (see LazyMap)
  const layers = { values: [] as Layer<Value>[], sources: [] as Layer<ValueSource>[], rows: [] as Layer<LoadedRow>[] };
  // Its values' view, which a comparison looks in without keeping what it finds
  const setValues = layered(layers.values);
  // Each file's conflicts, in the order a Map set key by key has them: its
  // rows that differ from an earlier file's, its values that do, then its
  // own (see ConflictMarks), of which the first that has a key gives its
  // message
  const conflictLayers: Layer<string>[] = [];
  // Where each file's layers of them start, by its place in rowFiles
  const conflictsFrom: number[] = [];
  // Whether a file so far gives a row or value an earlier one does with
  // another value
  let crossed = false;
  const set: ValueSet = { rows: layered(layers.rows), shadowedRows: new Map(), entry, issues: [], templates: new Map(), values: setValues, cells: new Map(), beside, conflicts: lazyTables ? layered(conflictLayers) : new Map<string, string>(), stale: new Map(), dependencies: [], unread: [], unreadFiles: [], waits: [], sources: layered(layers.sources), files: [], warnings: [], format: {} };
  let cells: ValueSet['cells'] | undefined;
  Object.defineProperty(set, 'cells', { enumerable: true, get: () => cells ??= cellIndex(cellFiles) });
  const range = frontmatterRange(markdown);
  const lines = range ? markdown.slice(range.yamlStart, range.closingStart).split('\n') : [];
  set.templates = templatesOf(lines, range ? markdown.slice(0, range.yamlStart).split('\n').length - 1 : 0, set.issues);
  for (const issue of set.issues) set.warnings.push(issue.message);
  readValueFormat(markdown, set);
  if (files.length === 0 || !documentPath || !resolver) return set;
  // The modelsummary terms' values each file adds after every file's own, as
  // a term may fill only a key none of them gives
  const later: (() => void)[] = [];
  // Each row's fields from every file that gives it, as the eager readers
  // find conflicts, which the lazy ones find from the files' own rows
  // (see rowConflict)
  const seenFields = new Map<string, Map<string, Field>>();
  // And the file of each field that a later file added, the first's the row's
  const seenFiles = new Map<string, Map<string, string>>();
  // Each file read so far, whose rows a later file's are compared with
  const rowFiles: RowFile[] = [];
  // The names of their rows' fields, and the last parts of their values'
  // keys, with the files that give each, made as a file is met by its keys
  const fieldsGiven = new FieldsGiven(rowFiles), endingsGiven = new EndingsGiven(rowFiles);
  // The files so far of tables, as waves or modules of one study are, or
  // workbooks of them, none of which a file of another kind before it, as a
  // JSON one, gives a key of, while no key of theirs is told by a row and a
  // column in two ways: by whose rows and columns a later such one is
  // compared; and the rest, by their places in rowFiles
  let tables = lazyTables ? new TableFiles() : undefined;
  const others: number[] = [];
  // Whether a file read so far gives a key of a first part (see
  // LazyTable), each file asked, as a lazy table tells it of its rows'
  // keys without a string each
  const earlierTops: { has(top: string, hash: number): boolean; all(): Iterable<string> }[] = [];
  // Past a few files, those parts' hashes, by which most of a later file's
  // are told none's without each asked: of all of them, and of `others`
  const allTops: TopHashes = { hashed: 0 }, otherTops: TopHashes = { hashed: 0 };
  // Those of the files `among`, in order, one of whose keys' first parts is
  // one of `tops`
  const nearOf = (tops: Iterable<string>, among: readonly number[], filtered: TopHashes): number[] => {
    const near: number[] = [];
    const rest = [...among];
    if (rest.length >= FILTERED_FILES) {
      const hashes = filtered.hashes ??= new HashFilter();
      for (; filtered.hashed < rest.length; filtered.hashed++) for (const top of earlierTops[rest[filtered.hashed]].all()) hashes.add(keyHash(top));
    }
    if (!rest.length) return near;
    for (const top of tops) {
      const hash = keyHash(top);
      if (filtered.hashes && !filtered.hashes.has(hash)) continue;
      for (let k = rest.length - 1; k >= 0; k--) {
        if (earlierTops[rest[k]].has(top, hash)) near.push(rest.splice(k, 1)[0]);
      }
      if (!rest.length) break;
    }
    return near.sort((a, b) => a - b);
  };
  // The hashes of the rows' keys that were found to differ by key, most
  // others' told none's
  let rowsKnown: HashFilter | undefined;
  const addValue = (key: string, field: Field, source: ValueSource) => {
    set.values.set(key, field.value);
    set.sources.set(key, source);
  };
  // Each file older than one its from= names, with its warning and that
  // warning's places, as git is asked about them all at once, after the last
  const older: OlderFile[] = [];
  for (const [index, file] of files.entries()) {
    const absolute = resolver.resolveRelative(documentPath, file.path);
    set.files.push(absolute);
    const unread = () => {
      set.unread.push(file.path);
      // Of a kind none reads, it may have cells
      const reader = valueReaderFor(file.path);
      set.unreadFiles.push({ path: file.path, prefix: file.prefix ? file.prefix + '.' : '', cells: !reader || !!reader.table });
    };
    const issue = (message: string) => {
      set.issues.push({ line: file.line, message });
      set.warnings.push(message);
    };
    // The first listing's, as a cell given twice is the first's
    const levelAt = levelKey(file.prefix ? file.prefix + '.' : '', absolute);
    // A listing with none kept too, so a later one's doesn't stand for it
    if (!set.levels?.has(levelAt)) (set.levels ??= new Map()).set(levelAt, file.level);
    // Its digits=, by which its numbers show, read as value-digits is
    let digits: FileDigits | undefined;
    if (file.digits !== undefined) {
      const given = file.digits.toLowerCase();
      if (given === 'source') digits = given;
      else if (/^\d{1,2}$/.test(given)) digits = Number(given);
      else issue(file.path + ': digits=' + file.digits + ' isn\'t source or a number from 0 to 99, so it\'s ignored.');
    }
    // Not a file of a format none reads, which isn't read at all
    const reader = valueReaderFor(file.path);
    if (!reader) {
      unread();
      set.warnings.push('Values file ' + file.path + ' isn\'t JSON, YAML, CSV, TSV, Excel (.xlsx), Stata (.dta) or R (.rds), by its extension, so it wasn\'t read.');
      continue;
    }
    // A table's row of column names, from 1, where it isn't its first
    let headerRow: number | undefined;
    if (file.headerRow !== undefined) {
      if (!reader.table) set.warnings.push('Values file ' + file.path + ' isn\'t a table, so header-row= doesn\'t apply.');
      else if (/^[1-9]\d{0,6}$/.test(file.headerRow)) headerRow = Number(file.headerRow) - 1;
      // A table with no row of names, as a Stata loop's `file write` of
      // key,value lines or write.csv(col.names = FALSE) writes
      else if (file.headerRow === 'none' || file.headerRow === '0') headerRow = NO_HEADER;
      else set.warnings.push('Values file ' + file.path + ': header-row=' + file.headerRow + ' isn\'t a row number or none, so its first row past any title names its columns.');
    }
    // Not a file on another machine, whose read would connect to it, as
    // an embed's isn't (see isForeignNetworkPath)
    if (isForeignNetworkPath(absolute, documentPath)) {
      unread();
      set.warnings.push('Values file ' + file.path + ' is on another machine, so it wasn\'t read.');
      continue;
    }
    // The bytes readValues read already
    const bytes = prefetched ? prefetched[index] : readListed(resolver, absolute, file.path, documentPath);
    if (bytes === TOO_LARGE) {
      unread();
      set.warnings.push('Values file ' + file.path + ' is larger than ' + maxBytesOf(absolute) / 1_048_576 + ' MB, so it wasn\'t read.');
      continue;
    }
    if (typeof bytes === 'string') {
      unread();
      set.warnings.push(bytes);
      set.waits.push({ prefix: file.prefix ? file.prefix + '.' : '', message: bytes, isOutside: !!outsideProject(resolver, absolute, documentPath) });
      continue;
    }
    if (!bytes) {
      unread();
      set.warnings.push('Values file ' + file.path + ' couldn\'t be read.');
      continue;
    }
    let read: FlatValues | { error: string };
    try {
      read = reader.read(bytes, headerRow, shared ? file.prefix ?? '' : undefined);
    } catch (error) {
      // As the embed reader's limit on a table's cells
      read = { error: (error as Error).message };
    }
    if ('error' in read) {
      unread();
      set.warnings.push('Values file ' + file.path + ' isn\'t valid ' + reader.name + ': ' + read.error);
      continue;
    }
    for (const warning of read.warnings) set.warnings.push(file.path + ': ' + warning);
    const fullKey = (key: string) => file.prefix ? file.prefix + '.' + key : key;
    const defaults: Mapping = { est: file.est, lo: file.lo, hi: file.hi, ci: file.ci, p: file.p };
    // Older than a file its from= names, as an analysis script edited since
    // it ran: its values may be out of date
    if (file.from?.length && resolver.modifiedTime) {
      const written = resolver.modifiedTime(absolute);
      for (const from of file.from) {
        const dependency = resolver.resolveRelative(documentPath, from);
        // Not one on another machine, whose time would connect to it
        if (isForeignNetworkPath(dependency, documentPath)) {
          issue(file.path + ': from=' + from + ' is on another machine, so it isn\'t checked.');
          continue;
        }
        set.dependencies.push(dependency);
        const changed = resolver.modifiedTime(dependency);
        if (changed === undefined) issue(file.path + ': from=' + from + ' isn\'t a file it can find.');
        else if (written !== undefined && changed > written) older.push({
          files: [{ path: absolute, modified: written }, { path: dependency, modified: changed }],
          line: file.line,
          message: file.path + ' is older than ' + from + ', which changed after it was written, so its values may be out of date. Rerun the analysis.',
          issueAt: set.issues.length,
          warningAt: set.warnings.length,
        });
      }
    }
    if (!!file.lo !== !!file.hi) {
      issue(file.path + ' needs lo= and hi= together. The incomplete mapping is ignored.');
      delete defaults.lo;
      delete defaults.hi;
    }
    for (const [part, name] of Object.entries(defaults)) {
      if (name && !(read.lazy ? read.lazy.columns.has(name) : [...read.rows.values()].some(row => row.fields.has(name)))) issue(file.path + ' has no field for ' + part + '=' + name + '.');
    }
    // Index rows alongside plain values. Only a format can encounter
    // a clash between the two, so resolveValue reports it at the use.
    // A lazy table's rows are a view, of which only those an earlier file
    // also gives, or that its values shadow, are looked at here
    const prefix = file.prefix ? file.prefix + '.' : '';
    // What each of its rows has of its file (see LoadedRow)
    const ofFile = { file: absolute, prefix, defaults, ...(file.level !== undefined ? { level: file.level } : {}), ...(digits !== undefined ? { digits } : {}) };
    const hidden = new Set<string>();
    // A lazy file's keys' first parts, its prefix's where it has one, from
    // which its keys are known to be none an earlier file gives, so they
    // aren't each looked for, as five tables of their own prefixes' aren't;
    // gone through only where there's an earlier file or a later one
    const lazy = read.lazy;
    const ownTops = lazy && (() => file.prefix ? [firstPart(file.prefix)] : lazy.tops());
    // Those earlier files, by their places in rowFiles
    let near: number[] = [];
    // How many files are earlier, as this one is among them once its rows are
    // compared
    const before = rowFiles.length;
    // Its tables, where it's one of `tables`, which it's where none of the
    // others may give one of its keys
    let sources = tables && files.length > 1 ? tableSources(lazy, prefix) : undefined;
    if (sources && others.length && nearOf(ownTops!(), others, otherTops).length) sources = undefined;
    if (sources && !tables!.takes(sources)) sources = tables = undefined;
    if (!sources) others.push(before);
    const byCells = !!sources && before > 0;
    if (ownTops && loaded.length && !byCells) near = nearOf(ownTops(), [...earlierTops.keys()], allTops);
    const meets = byCells || (lazy ? near.length > 0 : !!loaded.length);
    const rowMarks = new ConflictMarks(read, true);
    const givenBy = (full: string, by: string) => 'Row `' + full + '` is given by ' + by + ' and ' + file.path + ' with different values, so it shows its shortcode. Give one file a prefix=.';
    conflictsFrom.push(conflictLayers.length);
    if (lazyTables) conflictLayers.push(rowMarks.layer(prefix, (full, by) => givenBy(full, set.files[by - 1])));
    const mine: RowFile = { file: absolute, at: set.files.indexOf(absolute) + 1, prefix, rows: read.rows, values: read.values, ...(read.lazy ? { lazy: read.lazy } : {}) };
    // Where it's no such table (see TableFiles), but each file that may give
    // one of its keys has its keys as places, by those (see Meeting), its
    // rows here and its values below;
    // but a row an earlier file gives as a value or list, by its key
    const ownTree = meets && !byCells ? keyTree(lazy) : undefined;
    let nearTrees = ownTree ? near.map(i => keyTree(rowFiles[i].lazy)) : [];
    const meeting = ownTree && nearTrees.every(tree => !!tree)
      ? new Meeting(ownTree, file.prefix ?? '', near.map((i, k) => ({ tree: nearTrees[k]!, prefix: rowFiles[i].prefix.slice(0, -1), file: rowFiles[i].file })), near.length > 1 ? name => endingsGiven.among(name, near, before) : undefined, file.prefix ? undefined : allTops.hashes) : undefined;
    // Those of them that have conflicts of their own, the only ones where no
    // two files so far give a key differently (see crossed)
    const conflicted = nearTrees.flatMap((tree, k) => (tree?.conflicts ? [k] : []));
    // Whether the set has a conflict of a key: one of a file that gives it, so
    // of those near or this one, not each other's, which may be many
    const inConflict = (key: string) => {
      for (let k = 0; k <= near.length; k++) {
        const i = k < near.length ? near[k] : before;
        for (let l = conflictsFrom[i], end = conflictsFrom[i + 1] ?? conflictLayers.length; l < end; l++) if (layerHas(conflictLayers[l], key)) return true;
      }
      return false;
    };
    // Whether the set has one of the key met, kept by the place of the first
    // file's that gives it, so it's looked for once
    const isKnown = (meeting: Meeting) => {
      const { known } = rowFiles[near[meeting.first]];
      if (known?.has(meeting.slot)) return true;
      if (crossed ? !inConflict(meeting.key) : !conflicted.some(k => meeting.conflictsIn(k))) return false;
      keepKnown(meeting);
      return true;
    };
    const keepKnown = (meeting: Meeting) => { if (index < files.length - 1) (rowFiles[near[meeting.first]].known ??= new PlaceBits()).add(meeting.slot); };
    const metAsValues: string[] = [];
    meeting?.rows(meeting => {
      if (meeting.first < 0 || set.shadowedRows.size && set.shadowedRows.has(meeting.key)) {
        metAsValues.push(meeting.key.slice(prefix.length));
        return;
      }
      const first = rowFiles[near[meeting.first]];
      if (first.file === absolute || first.known?.has(meeting.slot)) return;
      const differs = meeting.rowDiffers();
      if (differs === ROW_SAME || isKnown(meeting)) return;
      const by = differs === ROW_OF_MANY ? rowConflict(rowFiles, fieldsGiven, mine, meeting.key) : rowFiles[near[differs]];
      if (!by) return;
      keepKnown(meeting);
      rowMarks.setCell(meeting.id, meeting.variant, by.at, meeting.source);
    });
    for (const key of read.lazy && !meets ? [] : byCells ? sources!.flatMap(source => [...source.view.columnRows.keys()].map(key => source.prefix.slice(prefix.length) + key)) : meeting ? metAsValues : read.rows.keys()) {
      const full = fullKey(key);
      if (lazyTables) {
        // No row of an earlier file made to tell whether there's one
        if (!set.rows.has(full)) {
          if (read.lazy) {
            if (set.shadowedRows.has(full)) hidden.add(full);
            else if (set.entry(full)) { set.shadowedRows.set(full, file.path); hidden.add(full); }
          } else if (!set.shadowedRows.has(full)) {
            if (set.entry(full)) set.shadowedRows.set(full, file.path);
            else set.rows.set(full, { ...read.rows.get(key)!, ...ofFile });
          }
          continue;
        }
        // One known first, where it may be, as looking for it in each file's
        // conflicts costs more than most rows' few fields
        const hash = crossed ? keyHash(full) : 0;
        if (rowsKnown?.has(hash) && set.conflicts.has(full)) continue;
        const by = rowConflict(rowFiles, fieldsGiven, mine, full);
        if (!by) continue;
        (rowsKnown ??= new HashFilter()).add(hash || keyHash(full));
        if (!set.conflicts.has(full)) rowMarks.set(key, by.at);
        continue;
      }
      const earlier = set.rows.get(full);
      if (read.lazy && !earlier) {
        if (set.shadowedRows.has(full)) hidden.add(full);
        else if (set.entry(full)) { set.shadowedRows.set(full, file.path); hidden.add(full); }
        continue;
      }
      const row = read.rows.get(key)!;
      // An earlier file's row of the key, a field of both with another
      // value: neither shows. Its field's own key is warned of below, so
      // the row's is warned of where it's used.
      const seen = earlier && earlier.file !== absolute && !earlier.column && !row.column ? seenFields.get(full) ?? earlier.fields : undefined;
      const differs = seen && !set.conflicts.has(full) ? disagreement(seen, row.fields) : undefined;
      if (differs !== undefined) {
        // The file that gave the field that differs, which may not be the first
        const by = seenFiles.get(full)?.get(differs) ?? earlier!.file;
        set.conflicts.set(full, givenBy(full, by));
      }
      // Every file's fields of the row, kept together, so a third file that
      // differs only from the second is found too
      if (seen) {
        const all = seenFields.get(full) ?? new Map(seen);
        const files = seenFiles.get(full) ?? new Map();
        for (const [field, value] of row.fields) {
          if (all.has(field)) continue;
          all.set(field, value);
          files.set(field, absolute);
        }
        seenFields.set(full, all);
        seenFiles.set(full, files);
      }
      if (earlier || set.shadowedRows.has(full)) continue;
      if (set.entry(full)) set.shadowedRows.set(full, file.path);
      else set.rows.set(full, { ...row, ...ofFile });
    }
    if (read.lazy) {
      const lazyRows = read.rows;
      const wrapped = new Map<string, LoadedRow>();
      layers.rows.push({
        find: full => {
          if (!full.startsWith(prefix) || hidden.has(full)) return undefined;
          const key = full.slice(prefix.length);
          let row = wrapped.get(key);
          if (!row) {
            const found = lazyRows.get(key);
            if (!found) return undefined;
            wrapped.set(key, row = { ...found, ...ofFile });
          }
          return row;
        },
        *list() { for (const key of lazyRows.keys()) if (!hidden.has(prefix + key)) yield prefix + key; },
        has: full => full.startsWith(prefix) && !hidden.has(full) && lazyRows.has(full.slice(prefix.length)),
      });
    }
    const { values, lists, rows } = read;
    loaded.push({ read: { values, lists, rows }, prefix, file: absolute, digits });
    // A lazy table's keys an earlier file also gives, the rest a view,
    // looked for only where an earlier file may give one (see keysApart)
    const earlierFiles = meets && !byCells && rowFiles.some(other => !keysApart(other, mine));
    rowFiles.push(mine);
    // Its keys' first parts, which a later file's are looked for in, as
    // none are after the last
    if (index < files.length - 1) {
      if (lazy && file.prefix) {
        const own = firstPart(file.prefix);
        earlierTops.push({ has: top => top === own, all: () => [own] });
      } else if (lazy?.hasTop) earlierTops.push({ has: (top, hash) => lazy.hasTop!(top, hash), all: () => lazy.tops() });
      else {
        // Made once, of a lazy file that lists them, the first time a later
        // file's are looked for, or of an eager file's keys
        let own: Set<string> | undefined;
        const made = () => {
          if (lazy) return new Set(lazy.tops());
          const set = new Set<string>();
          for (const map of [read.values, read.lists, read.rows]) for (const key of map.keys()) set.add(firstPart(prefix + key));
          return set;
        };
        if (!lazy) own = made();
        earlierTops.push({ has: top => (own ??= made()).has(top), all: () => own ??= made() });
      }
    }
    // Its values an earlier file gives alike, of which the first
    // MAX_REPEAT_WARNINGS are warned of each
    let given = 0;
    // And those it gives differently, each of which shows its shortcode
    let differ = 0;
    // Its values that an earlier file gives differently, the message of each
    // made as it's asked for, from the two files' values, which stay as
    // they are: the first file's that gives the key, and this one's, or
    // where this one gives two, `own`, those
    const valueMarks = new ConflictMarks(read, false);
    const DIFFERS = 1, OWN = 2;
    const messageOf = (full: string, mark: number) => {
      const key = full.slice(prefix.length);
      const had = shownText(setValues.peek(full)!), from = set.sources.get(full)!.file;
      return mark === OWN ? read.conflicts!.get(key)!.replace('`' + key + '`', '`' + full + '`').replace(', so it', ' in ' + file.path + ', and the earlier ' + from + ' gives ' + had + ', so it')
        : 'Value `' + full + '` is ' + had + ' in ' + from + ' but ' + shownText(read.lazy?.peekValue?.(key) ?? read.values.get(key)!.value) + ' in ' + file.path + ', so it shows its shortcode. Give one file a prefix=.';
    };
    if (lazyTables) conflictLayers.push(valueMarks.layer(prefix, messageOf));
    // Its rows and values by row and column (see TableFiles), its values in
    // its keys' order, as below, without a key made but for a warning, or a
    // value but where it differs
    if (sources) {
      tables!.meet(absolute, before, sources, index === files.length - 1, source => {
        const { prefix, view } = sources[source];
        const keyAt = (r: number, c: number) => prefix + view.key(r) + (c ? '.' + view.names[c - 1] : '');
        return {
          row: (r, by) => rowMarks.setCell(r, 0, rowFiles[by].at, source),
          same(r, c, by) {
            if (++given <= MAX_REPEAT_WARNINGS) set.warnings.push('Value `' + keyAt(r, c) + '` in ' + file.path + ' is already given by ' + rowFiles[by].file + ', which is used.');
          },
          differs(r, c, own) {
            const mark = own ? OWN : DIFFERS;
            valueMarks.setCell(r, c, mark, source);
            if (++differ <= MAX_REPEAT_WARNINGS) set.warnings.push(messageOf(keyAt(r, c), mark));
          },
        };
      });
    }
    meeting?.values(meeting => {
      const { id, variant, same } = meeting;
      // This file's own two values, as above; a one-column table's row's
      // key alone, its row's too, or a key given twice, may have its row's
      // conflict
      const view = lazy!.sources ? lazy!.sources[meeting.source].view : lazy!.view;
      const twice = meeting.differs || !!view?.conflictAt?.(id, variant);
      const known = (!same || twice) && (isKnown(meeting) || (meeting.twice || !!view && variant === 0) && inConflict(meeting.key));
      if (same && (!twice || known)) {
        if (++given <= MAX_REPEAT_WARNINGS) set.warnings.push('Value `' + meeting.key + '` in ' + file.path + ' is already given by ' + rowFiles[near[meeting.first]].file + ', which is used.');
        return;
      }
      if (known) return;
      const mark = twice ? OWN : DIFFERS;
      keepKnown(meeting);
      valueMarks.setCell(id, variant, mark, meeting.source);
      if (++differ <= MAX_REPEAT_WARNINGS) set.warnings.push(messageOf(meeting.key, mark));
    });
    // Those by key, of a lazy file only those a name of an earlier one's may
    // end
    const models: [string, Field][] = [];
    for (const key of !read.lazy ? read.values.keys() : !earlierFiles || byCells || meeting ? [] : read.lazy.keysEnding?.(name => endingsGiven.of(name, before).length > 0) ?? read.values.keys()) {
      const full = fullKey(key);
      if (read.lazy && !set.values.has(full)) continue;
      // A lazy file's value, and the earlier file's, made for the
      // comparison and not kept, as two copies of a large table give many
      const peeked = read.lazy?.peekValue?.(key);
      const entry = peeked ? undefined : read.values.get(key)!;
      if (entry?.alias === 'format') continue;
      if (entry?.alias === 'model') {
        models.push([full, entry]);
        continue;
      }
      const value = peeked ?? entry!.value;
      if (set.values.has(full)) {
        const had = setValues.peek(full)!;
        // As above, by key
        const own = !!read.conflicts?.has(key) && !set.conflicts.has(full);
        if (!own && sameValue(had, value)) {
          if (++given <= MAX_REPEAT_WARNINGS) set.warnings.push('Value `' + full + '` in ' + file.path + ' is already given by ' + set.sources.get(full)!.file + ', which is used.');
        } else if (own || !set.conflicts.has(full)) {
          const mark = own ? OWN : DIFFERS;
          if (lazyTables) valueMarks.set(key, mark);
          else set.conflicts.set(full, messageOf(full, mark));
          if (++differ <= MAX_REPEAT_WARNINGS) set.warnings.push(messageOf(full, mark));
        }
        continue;
      }
      addValue(full, entry!, sourceIn(absolute, digits, entry!));
    }
    if (models.length) later.push(() => { for (const [full, field] of models) if (!set.values.has(full)) addValue(full, field, sourceIn(absolute, digits, field)); });
    // What was as large as the earlier files are many let go, as what the set
    // keeps of this file, its conflicts' messages, holds what's named here
    near = [];
    nearTrees = [];
    if (differ > MAX_REPEAT_WARNINGS) set.warnings.push((differ - MAX_REPEAT_WARNINGS) + ' more values in ' + file.path + ' differ from an earlier file\'s, so each shows its shortcode. Give one file a prefix= to keep both.');
    if (given > MAX_REPEAT_WARNINGS) set.warnings.push((given - MAX_REPEAT_WARNINGS) + ' more values in ' + file.path + ' are already given by an earlier file, which is used. Give one file a prefix= to keep both.');
    if (read.lazy) {
      const lazyValues = read.values;
      // Its format aliases, which only entry() finds, as an eager file's
      // aren't set's values
      const { alias, valueKeys, peekValue } = read.lazy;
      const keyOf = (full: string) => full.startsWith(prefix) && !alias?.(full.slice(prefix.length)) ? full.slice(prefix.length) : undefined;
      const own = (full: string) => {
        const key = keyOf(full);
        return key === undefined ? undefined : lazyValues.get(key);
      };
      function* list() { for (const key of valueKeys ? valueKeys() : lazyValues.keys()) yield prefix + key; }
      const has = (full: string) => {
        const key = keyOf(full);
        return key !== undefined && lazyValues.has(key);
      };
      // peekValue gives no format alias's value, so a format alias is
      // found by get() where it's compared, and skipped, as an eager
      // file's is
      layers.values.push({ find: full => own(full)?.value, list, has, ...(peekValue ? { peek: (full: string) => full.startsWith(prefix) ? peekValue(full.slice(prefix.length)) : undefined } : {}) });
      layers.sources.push({ find: full => sourceIn(absolute, digits, own(full)), list, has });
      const { models } = read.lazy;
      if (models) later.push(() => {
        const model = (full: string) => (full.startsWith(prefix) ? models.get(full.slice(prefix.length)) : undefined);
        function* list() { for (const key of models!.keys()) yield prefix + key; }
        const has = (full: string) => full.startsWith(prefix) && models.has(full.slice(prefix.length));
        layers.values.push({ find: full => model(full)?.value, list, has });
        layers.sources.push({ find: full => sourceIn(absolute, digits, model(full)), list, has });
      });
    }
    // Its keys and rows given twice with different values, which conflict
    // whichever file gives the key, as one of its two values differs from
    // an earlier file's too
    for (const header of read.headers ?? []) {
      const key = fullKey((header.sheet ?? '') + header.name);
      if (!set.headerNames?.has(key)) (set.headerNames ??= new Map()).set(key, { ...header, file: file.path, ...(header.row ? { row: fullKey(header.row) } : {}) });
    }
    const { conflicts } = read;
    crossed ||= rowMarks.any || valueMarks.any;
    if (conflicts && lazyTables) {
      conflictLayers.push({
        find: full => {
          const key = full.startsWith(prefix) ? full.slice(prefix.length) : undefined;
          return key === undefined ? undefined : conflicts.get(key)?.replace('`' + key + '`', '`' + full + '`');
        },
        *list() { for (const key of conflicts.keys()) yield prefix + key; },
        has: full => full.startsWith(prefix) && conflicts.has(full.slice(prefix.length)),
      });
    } else for (const [key, message] of conflicts ?? []) {
      const full = fullKey(key);
      if (!set.conflicts.has(full)) set.conflicts.set(full, message.replace('`' + key + '`', '`' + full + '`'));
    }
    // Its cells by address, indexed only where a shortcode or completion
    // asks (see cellIndex)
    if (read.cells) cellFiles.push({ cells: read.cells, prefix, file: absolute, path: file.path, digits });
  }
  for (const add of later) add();
  if (older.length) warnStale(set, older, resolver.committedLater?.(older.map(({ files }) => files)));
  return set;
}

/** A values file older than one its from= names, in that order, each with its
 *  time, with its warning and where among a set's others it goes */
interface OlderFile { files: [DatedFile, DatedFile]; line: number; message: string; issueAt: number; warningAt: number }

/**
 * Puts into `set` the warning of each file of `older`, a file's first alone,
 * but those `later` has as false: git committed both unchanged, as in a fresh
 * clone, whose file times are the checkout's, and the values file last.
 * Commits only clear what the times say: a rerun that writes the same bytes
 * commits nothing, so a commit order alone could warn forever.
 */
function warnStale(set: ValueSet, older: OlderFile[], later: (boolean | undefined)[] | undefined): void {
  const stale = older.filter(({ files: [{ path }], message }, i) => {
    if (later?.[i] === false || set.stale.has(path)) return false;
    set.stale.set(path, message);
    return true;
  });
  // The last first, so each one's place is still where it was
  for (const { line, message, issueAt, warningAt } of stale.reverse()) {
    set.issues.splice(issueAt, 0, { line, message });
    set.warnings.splice(warningAt, 0, message);
  }
}

const DECIMAL_MARKS: Record<string, string> = { point: '.', comma: ',', midpoint: '\u00b7' };
const DIGIT_GROUPS: Record<string, string> = { none: '', comma: ',', period: '.', space: '\u00a0', 'thin-space': '\u202f' };

/** The frontmatter's number settings for values into `set.format`, with a
 *  warning for a setting it can't read */
function readValueFormat(markdown: string, set: ValueSet): void {
  const range = frontmatterRange(markdown);
  if (!range) return;
  for (const line of markdown.slice(range.yamlStart, range.closingStart).split('\n')) {
    const match = /^(value-digits|value-decimal-mark|value-digit-grouping|value-strict|value-leading-zero|value-minus-sign|value-rounding):(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const value = (yamlScalar(match[2]) ?? '').trim().toLowerCase();
    if (match[1] === 'value-strict') {
      if (value === 'true') set.strict = true;
      else if (value !== 'false' && value) set.warnings.push('value-strict must be true or false.');
      continue;
    }
    if (match[1] === 'value-leading-zero') {
      if (value === 'false' || value === 'true') set.format.leadingZero = value === 'true';
      else if (value) set.warnings.push('value-leading-zero must be true or false.');
      continue;
    }
    if (match[1] === 'value-minus-sign') {
      if (value === 'minus' || value === 'hyphen') set.format.minus = value;
      else if (value !== 'source' && value) set.warnings.push('value-minus-sign must be source, hyphen or minus.');
      continue;
    }
    if (match[1] === 'value-rounding') {
      if (value === 'half-even') set.format.rounding = 'half-even';
      else if (value !== 'half-up' && value) set.warnings.push('value-rounding must be half-up or half-even.');
      continue;
    }
    if (value === 'source' || !value) continue;
    if (match[1] === 'value-digits') {
      if (/^\d{1,2}$/.test(value)) set.format.digits = Number(value);
      else set.warnings.push('value-digits must be source or a number from 0 to 99.');
    } else if (match[1] === 'value-decimal-mark') {
      if (Object.hasOwn(DECIMAL_MARKS, value)) set.format.decimalMark = DECIMAL_MARKS[value];
      else set.warnings.push('value-decimal-mark must be source, point, comma or midpoint.');
    } else if (Object.hasOwn(DIGIT_GROUPS, value)) {
      set.format.grouping = DIGIT_GROUPS[value];
    } else {
      set.warnings.push('value-digit-grouping must be source, none, comma, period, space or thin-space.');
    }
  }
  // The mark is a point where none is set, as JSON writes one
  if (set.format.grouping !== undefined && (set.format.decimalMark ?? '.') === set.format.grouping) {
    set.warnings.push('value-decimal-mark and value-digit-grouping are the same character, so numbers show without either change.');
    delete set.format.decimalMark;
    delete set.format.grouping;
  }
}

/**
 * A number's text as JSON writes one, `text`, with `format` applied:
 * rounded to its digits, its decimal mark, and its integer's digits in
 * groups of three. A number with an exponent keeps it, and its mark and
 * groups, unless digits are set, which write it without one.
 */
export function formattedNumber(text: string, format: ValueFormat): string {
  let out = format.digits === undefined ? text : roundedNumber(text, format.digits, format.rounding === 'half-even');
  if (/[eE]/.test(out) || (format.decimalMark === undefined && format.grouping === undefined)) return out;
  const [, sign, integer, fraction] = /^(-?)(\d+|(?=\.\d))(?:\.(\d+))?$/.exec(out) ?? [];
  if (integer === undefined) return out;
  let grouped = integer;
  if (format.grouping) {
    const head = integer.length % 3 || 3;
    const groups = [integer.slice(0, head)];
    for (let k = head; k < integer.length; k += 3) groups.push(integer.slice(k, k + 3));
    grouped = groups.join(format.grouping);
  }
  out = sign + grouped + (fraction !== undefined ? (format.decimalMark ?? '.') + fraction : '');
  return out;
}

/** A values file's reader, of its bytes, and a table's row of column
 *  names, from 0, where the file is a table (`table`) and it's given; and
 *  its prefix=, or '', where other documents may share what's read (see
 *  cachedTree) */
interface ValueReader { name: string; table?: boolean; read: (bytes: Uint8Array, headerRow?: number, prefix?: string) => FlatValues | { error: string } }

const decoded = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** A CSV or TSV file's values as each delimiter and header row reads
 *  them, by its bytes, as workbookCache keeps a workbook's */
const tableCache = new WeakMap<Uint8Array, Map<string, FlatValues>>();

function cachedTable(bytes: Uint8Array, delimiter: ',' | '\t', headerRow?: number): FlatValues {
  const key = delimiter + (headerRow ?? '') + (lazyTables ? '' : ' eager');
  let byKey = tableCache.get(bytes);
  const cached = byKey?.get(key);
  if (cached) return cached;
  const result = flattenTable(decoded(bytes), delimiter, headerRow);
  if (!byKey) tableCache.set(bytes, byKey = new Map());
  byKey.set(key, result);
  return result;
}

/** A JSON or YAML file's values, by its bytes, as cachedTable keeps a
 *  table's, but only for documents open together, whose bytes go as they
 *  close, and where they're read lazily, as an eager read takes some 1.5 KB
 *  a value. By its prefix= too, as its tree holds what a key was last found
 *  to give (see TapeTree), which one file listed under two prefixes,
 *  compared with itself, would lose; but only its last two, as each letter
 *  of a prefix= is another one as it's typed. */
const treeCache = new WeakMap<Uint8Array, LruCache<string, FlatValues>>();

function cachedTree(bytes: Uint8Array, kind: 'json' | 'yaml', prefix?: string): FlatValues | { error: string } {
  const flatten = kind === 'json' ? flattenJson : flattenYaml;
  if (prefix === undefined || !lazyTables) return flatten(decoded(bytes));
  const key = kind + ' ' + prefix;
  let byKey = treeCache.get(bytes);
  const cached = byKey?.get(key);
  if (cached) return cached;
  const result = flatten(decoded(bytes));
  if ('error' in result || !result.lazy) return result;
  if (!byKey) treeCache.set(bytes, byKey = new LruCache(2));
  byKey.set(key, result);
  return result;
}

/** The reader of a values file, by its extension */
function valueReaderFor(path: string): ValueReader | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase();
  if (extension === 'json') return { name: 'JSON', read: (bytes, _, prefix) => cachedTree(bytes, 'json', prefix) };
  if (extension === 'yaml' || extension === 'yml') return { name: 'YAML', read: (bytes, _, prefix) => cachedTree(bytes, 'yaml', prefix) };
  if (extension === 'csv') return { name: 'CSV', table: true, read: (bytes, headerRow) => cachedTable(bytes, ',', headerRow) };
  if (extension === 'tsv' || extension === 'tab') return { name: 'TSV', table: true, read: (bytes, headerRow) => cachedTable(bytes, '\t', headerRow) };
  if (extension === 'xlsx') return { name: 'Excel', table: true, read: flattenWorkbook };
  if (extension === 'dta') return { name: 'Stata', table: true, read: flattenDta };
  // As the JSON of it (see readListed)
  if (extension === 'rds') return { name: 'R data', read: (bytes, _, prefix) => cachedTree(bytes, 'json', prefix) };
  return undefined;
}

/** A file's values before their keys are joined: an object's names, an
 *  array's elements, or a value with the line it's on */
export type ValueTree =
  | { kind: 'object'; entries: [string, ValueTree][]; line?: number; cell?: string; column?: boolean; container?: boolean; repeated?: boolean }
  | { kind: 'array'; items: ValueTree[] }
  | ({ kind: 'leaf' } & Field);

/** The most a file's objects and arrays may nest, past which reading one
 *  stops with an error, not the stack's */
export const MAX_VALUE_DEPTH = 256;

// Carry membership on the flattened value itself so ordinary reads do
// not need two more full-size indexes for fields and their parents.
interface FlatField extends Field { parent?: string; name?: string }

/** A file's keys and values, in its order, with a warning for each key it
 *  gives twice, of which the first is kept, and a table's cells by
 *  address (see ValueSet.cells), each with its line, or a workbook's its
 *  cell, as `Results!B2` */
/** A column's name a table's first row gave (see missingHint): whether
 *  that row looks like data, a number beside its key, as a key,value
 *  file's first line, and a row's key, for an example */
/** A column's name, as a key may be meant as (see missingHint): under
 *  `sheet`, a workbook's sheet's key with its ., where one is */
interface HeaderName { name: string; data: boolean; row?: string; file?: string; keys?: true; sheet?: string }

export interface FlatValues {
  /** A plain table read lazily (see lazyTable) */
  lazy?: LazyTable;
  values: Map<string, FlatField>;
  lists: Map<string, FlatField>;
  rows: Map<string, ValueRow>;
  warnings: string[];
  cells?: Map<string, Field>;
  /** Keys given twice with different values (see ValueSet.conflicts) */
  conflicts?: Map<string, string>;
  /** A table's column names, as keys, where its first row was taken to
   *  name them, which a missing key's warning tells of */
  headers?: HeaderName[];
}

/**
 * The keys of `tree`: nested objects' names joined with dots, an array's
 * elements by index, as `xs.0`, but a one-element array's element as the
 * array, as jsonlite writes 1.2 as [1.2] without auto_unbox, a top-level
 * one's keys without a dot before them. A name that holds a dot and a
 * nested path give one key twice, as `conf.low`, of which the first is
 * kept, with a warning. A name's characters no key can have are `_`.
 * Visits each node once.
 */
export function flattenTree(tree: ValueTree, uniqueLeaves = false): FlatValues {
  // The values given twice alike, of which the first MAX_REPEAT_WARNINGS
  // are warned of each
  let repeats = 0;
  // And those given twice differently, each of which shows its shortcode
  let differing = 0;
  const values = new Map<string, FlatField>();
  const rows = new Map<string, ValueRow>();
  const lists = new Map<string, FlatField>();
  const conflicts = new Map<string, string>();
  // The leaves visited, each of which is its own field the first time
  const claimed = new WeakSet<ValueTree>();
  // The keys, lists and rows a record's term or place gives, which yield to
  // the file's own (see visit), each by the record's key it came by, and
  // those records one of whose keys met the file's own, which give none
  const namedKeys = new Map<string, string>();
  const namedRows = new Map<string, string>();
  const namedLists = new Map<string, string>();
  const clashed = new Set<string>();
  let aliasOf = '';
  // A value, list or row about to be made at `key`: where a record's and the
  // file's own meet there, of any kind, in either order, the record's clash
  const meet = (key: string, named: boolean) => {
    if (named) {
      if (values.has(key) && !namedKeys.has(key) || lists.has(key) && !namedLists.has(key) || rows.has(key) && !namedRows.has(key)) clashed.add(aliasOf);
    } else {
      const by = namedKeys.get(key) ?? namedLists.get(key) ?? namedRows.get(key);
      if (by !== undefined) clashed.add(by);
    }
  };
  // The first row of each key a file writes as a row, not a layout's
  // repeat, with where it is
  const ordinary = new Map<string, { fields: Map<string, Field>; place: string; cell?: string }>();
  function fieldOf(node: ValueTree): Field | undefined {
    if (node.kind === 'leaf') return node;
    if (node.kind !== 'array') return;
    if (node.items.length === 1) return fieldOf(node.items[0]);
    if (node.items.length !== 2 || !node.items.every(item => item.kind === 'leaf')) return;
    const list = node.items as Field[];
    return { line: list[0].line, value: { kind: 'missing' }, list };
  }
  const warnings: string[] = [];
  // `named`: under a record visited by its term, nested records are not
  // named again, or each level of records would double the work
  const visit = (node: ValueTree, key: string, parent?: string, name?: string, named = false): void => {
    if (node.kind === 'leaf') {
      if (!key) return;
      const had = values.get(key);
      // A modelsummary term's own key wins over a statistic alias that
      // only formats read, as term `age.std.error` over `age`'s std.error
      if (had && node.alias && !(node.alias === 'model' && had.alias === 'format')) return;
      meet(key, named);
      // A record's key by its term or place yields to a key the file gives
      // itself, before or after it, as `m.x.estimate` beside `m`'s records
      if (had && named) {
        if (!namedKeys.has(key)) clashed.add(aliasOf);
        return;
      }
      // Nor the file's own list of the key
      if (named && lists.has(key) && !namedLists.has(key)) {
        clashed.add(aliasOf);
        return;
      }
      // The file's own value of a key a record's list gave
      if (!named && namedLists.has(key)) clashed.add(namedLists.get(key)!);
      const by = had !== undefined ? namedKeys.get(key) : undefined;
      if (by !== undefined) { clashed.add(by); namedKeys.delete(key); }
      const aliased = by !== undefined;
      if (had && !had.alias && !aliased) {
        const places = node.cell !== undefined && had.cell !== undefined ? had.cell + ' and ' + node.cell : 'lines ' + (had.line + 1) + ' and ' + (node.line + 1);
        if (node.repeated === 'layout') {
          // A layout's repeat, which nobody reads
        } else if (node.repeated || sameValue(had.value, node.value)) {
          if (++repeats <= MAX_REPEAT_WARNINGS) warnings.push('Value `' + key + '` is given twice, at ' + places + '; the first is used.');
        } else if (!conflicts.has(key)) {
          // Neither is surely the one meant, so neither shows
          const message = 'Value `' + key + '` is given twice, at ' + places + ', as ' + shownText(had.value) + ' and ' + shownText(node.value) + ', so it shows its shortcode.';
          conflicts.set(key, message);
          if (++differing <= MAX_REPEAT_WARNINGS) warnings.push(message);
        }
      } else {
        // JSON leaves have one path. Tables reuse leaves for shorthand
        // and sheet-qualified keys, which can have different parents: a
        // leaf is its own field the first time, and copied after
        // A record's leaf visited again by its term, as JSON's are, is copied
        // too, so its place keeps its own parent
        const field: FlatField = parent && (!uniqueLeaves || named) && claimed.has(node) ? { ...node } : node;
        claimed.add(node);
        if (parent) {
          field.parent = parent;
          field.name = name;
        }
        values.set(key, field);
        if (named) namedKeys.set(key, aliasOf);
      }
    } else if (node.kind === 'object') {
      // Only direct members belong to this row. Never reconstruct it by
      // scanning dotted keys, which can also name another row or file.
      const index = new Map<string, Field>();
      for (const [name, child] of node.entries) {
        const safe = keyName(name);
        const full = key ? key + '.' + safe : safe;
        const owner = key && !node.container ? key : undefined;
        if (owner) {
          const field = fieldOf(child);
          if (field) {
            const previous = index.get(safe);
            if (previous) index.set(safe, { ...previous, duplicate: true });
            else index.set(safe, field);
          }
        }
        if (!node.column) visit(child, full, owner, safe, named);
      }
      // Two ordinary rows of one key whose fields differ: neither shows
      const plain = key && index.size && !node.column && !node.repeated && !named;
      const earlier = plain ? ordinary.get(key) : undefined;
      if (plain && !earlier) ordinary.set(key, { fields: new Map(index), place: String((node.line ?? -1) + 1), cell: node.cell });
      // Its fields' own keys are warned of, so it's warned of where it's used
      const differs = earlier && !conflicts.has(key) ? disagreement(earlier.fields, index) : undefined;
      if (differs !== undefined) {
        // Where the field that differs was given, which may be a later row
        // than the first
        const was = earlier!.fields.get(differs)!;
        const is = index.get(differs)!;
        conflicts.set(key, 'Row `' + key + '` is given twice, at ' + (was.cell !== undefined && is.cell !== undefined ? was.cell + ' and ' + is.cell : 'lines ' + (was.line + 1) + ' and ' + (is.line + 1)) + ', with different values, so it shows its shortcode.');
      }
      // Every earlier row's fields, kept together, so a third row that
      // differs only from the second is found too
      if (earlier) for (const [field, value] of index) if (!earlier.fields.has(field)) earlier.fields.set(field, value);
      // A row by a record's term yields to the file's own row of its key
      if (key && index.size) meet(key, named);
      if (key && index.size && (named ? !rows.has(key) : !rows.has(key) || namedRows.has(key) || rows.get(key)?.column && !node.column)) {
        if (named) namedRows.set(key, aliasOf);
        else namedRows.delete(key);
        const first = index.values().next().value!;
        rows.set(key, { fields: index, line: node.line ?? first.line, cell: node.cell ?? first.cell, column: node.column });
      }
    } else if (node.items.length === 1) {
      visit(node.items[0], key, parent, name, named);
      // A one-row data frame, as broom::tidy() of a one-term model, also by
      // its place and its term, as a longer one is, but not where the term
      // is one of its own fields' names, whose keys it would take
      const field = named ? undefined : recordKeyField(node.items);
      const record = node.items[0] as Extract<ValueTree, { kind: 'object' }>;
      const term = field && keyName(((record.entries.find(([entry]) => entry === field)![1] as Field).value as { text: string }).text);
      if (term && !record.entries.some(([entry]) => keyName(entry) === term)) {
        for (const alias of [key ? key + '.0' : '0', key ? key + '.' + term : term]) {
          aliasOf = alias;
          visit(record, alias, undefined, undefined, true);
        }
        aliasOf = '';
      }
    } else {
      const list = fieldOf(node);
      if (key && list) meet(key, named);
      // Not where a value has the key, unless a record's term gave it, which
      // the file's own list beats
      const scalarBy = !named && key ? namedKeys.get(key) : undefined;
      if (key && list && (!values.has(key) || scalarBy !== undefined)) {
        // A list by a record's term yields to the file's own, as a key does
        const by = namedLists.get(key);
        if (!lists.has(key)) {
          lists.set(key, { ...list, parent, name });
          if (named) namedLists.set(key, aliasOf);
        } else if (named && by === undefined) clashed.add(aliasOf);
        else if (!named && by !== undefined) {
          clashed.add(by);
          namedLists.delete(key);
          lists.set(key, { ...list, parent, name });
        }
      }
      node.items.forEach((child, index) => visit(child, key ? key + '.' + index : String(index), undefined, undefined, named));
      // A data frame's records, as jsonlite writes broom::tidy(), each also by
      // its term, as a table's row is, so `wt.estimate` and `wt` with a format
      const field = named ? undefined : recordKeyField(node.items);
      if (field) {
        for (const child of node.items) {
          const term = (child as Extract<ValueTree, { kind: 'object' }>).entries.find(([name]) => name === field)![1] as Field;
          const name = keyName((term.value as { text: string }).text);
          aliasOf = key ? key + '.' + name : name;
          visit(child, aliasOf, undefined, undefined, true);
          aliasOf = '';
        }
      }
    }
  };
  visit(tree, '');
  if (repeats > MAX_REPEAT_WARNINGS) warnings.push(moreRepeats(repeats));
  if (differing > MAX_REPEAT_WARNINGS) warnings.push(moreDiffering(differing));
  // A record one of whose keys by its term or place met the file's own
  // gives none of them, so no two of its keys disagree
  if (clashed.size) {
    for (const [key, by] of namedKeys) if (clashed.has(by)) values.delete(key);
    for (const [key, by] of namedRows) if (clashed.has(by)) rows.delete(key);
    for (const [key, by] of namedLists) if (clashed.has(by)) lists.delete(key);
  }
  return { values, warnings, rows, lists, ...(conflicts.size ? { conflicts } : {}) };
}

/** The fields that name a data frame's records, as broom's `term`, Stata's
 *  `parm` and `var`, or jsonlite's `_row` for row names */
const RECORD_KEY_FIELDS = ['term', 'variable', 'parm', 'var', 'parameter', 'Parameter', 'Variable', 'rowname', '_row'];

/** The field that names each of `items`, records of a data frame: the
 *  first of RECORD_KEY_FIELDS each has as text, if each's is a name */
function recordKeyField(items: ValueTree[]): string | undefined {
  if (!items.length || !items.every(item => item.kind === 'object')) return undefined;
  const records = items as Extract<ValueTree, { kind: 'object' }>[];
  // Only where each record's term is its own key, and none reads as a
  // position, as a grouped model's repeated terms or a term `0` would
  return RECORD_KEY_FIELDS.find(field => {
    const keys = new Set<string>();
    return records.every(record => {
      const entry = record.entries.find(([name]) => name === field)?.[1];
      if (entry?.kind !== 'leaf' || entry.value.kind !== 'string' || entry.value.text.trim() === '') return false;
      const key = keyName(entry.value.text);
      if (/^\d+$/.test(key) || keys.has(key)) return false;
      keys.add(key);
      return true;
    });
  });
}

/** A file's cells by address, with its prefix, as cellIndex reads them,
 *  and their keys lowercased, found once as asked for */
interface CellFile { cells: Map<string, Field>; prefix: string; file: string; path: string; digits?: FileDigits; lower?: Map<string, string> }

/** Where `field` is in its file, `file`, whose digits= is `digits` */
function sourceIn(file: string, digits: FileDigits | undefined, field: Field): ValueSource;
function sourceIn(file: string, digits: FileDigits | undefined, field: Field | undefined): ValueSource | undefined;
function sourceIn(file: string, digits: FileDigits | undefined, field: Field | undefined): ValueSource | undefined {
  return field && { file, line: field.line, ...(field.cell ? { cell: field.cell } : {}), ...(digits !== undefined ? { digits } : {}) };
}

/** The key, as the file writes it, of the cell of `file` whose whole key
 *  lowercased is `lower`: a lazy table's by its address in capitals, which
 *  is all its keys are, and another's from its keys lowercased */
function cellKeyOf(file: CellFile, lower: string): string | undefined {
  const prefix = file.prefix.toLowerCase();
  if (!lower.startsWith(prefix)) return undefined;
  if (file.cells instanceof LazyMap) {
    const own = file.cells.ownKey(lower.slice(prefix.length));
    return own !== undefined && file.cells.has(own) ? own : undefined;
  }
  file.lower ??= new Map([...file.cells.keys()].map(key => [(file.prefix + key).toLowerCase(), key]));
  return file.lower.get(lower);
}

/** The cells of `files`, in order, by their keys lowercased, as Excel reads
 *  addresses without regard to case, the first file's where two give one
 *  (see ValueSet.cells), each found as it's asked for, as is whether
 *  another file gives it, as two CSV files' B2, which only a shortcode
 *  that names it is warned of (see resolveValue) */
function cellIndex(files: CellFile[]): ValueSet['cells'] {
  type Cell = ValueSet['cells'] extends Map<string, infer C> ? C : never;
  const found = new Map<string, Cell>();
  return new LazyMap<Cell>(lower => {
    let cell = found.get(lower);
    if (cell) return cell;
    for (const file of files) {
      const own = cellKeyOf(file, lower);
      if (own === undefined) continue;
      const field = file.cells.get(own)!;
      const other = files.slice(files.indexOf(file) + 1).find(later => {
        const key = cellKeyOf(later, lower);
        return key !== undefined && (later.file !== file.file || key !== own);
      });
      found.set(lower, cell = { key: file.prefix + own, field, prefix: file.prefix, value: field.value, source: sourceIn(file.file, file.digits, field),
        ...(other ? { files: [file.path, other.path] } : {}) });
      return cell;
    }
    return undefined;
  }, function* () {
    const seen = new Set<string>();
    for (const file of files) {
      for (const key of file.cells.keys()) {
        const lower = (file.prefix + key).toLowerCase();
        if (!seen.has(lower)) { seen.add(lower); yield lower; }
      }
    }
  });
}

/** A lazily read table's entries in a set's view (see layered), and
 *  whether it gives a key, where that's told without making its entry */
interface Layer<V> { find(key: string): V | undefined; list(): Iterable<string>; has?(key: string): boolean; peek?(key: string): V | undefined }

/** Whether a layer gives a key */
function layerHas<V>(layer: Layer<V>, key: string): boolean {
  return layer.has ? layer.has(key) : layer.find(key) !== undefined;
}

/**
 * A number for some of a table's cells, by their places, r * width + c,
 * where few of its rows have any, or most: a row's cells' together, in an
 * array grown as a row first has one, found by the row, so a table with
 * none takes nothing, and one with a number for each cell four bytes a
 * cell. c is 0 for a row's key's own, then 1 to `columns`.
 */
class CellMarks {
  private byRow: Int32Array | undefined;
  private marks = new Int32Array(0);
  private used = 0;
  constructor(private readonly rows: number, private readonly width: number, private readonly columns: number) {}
  get any(): boolean { return this.used > 0; }
  get(at: number): number {
    if (!this.byRow) return 0;
    const start = this.byRow[Math.floor(at / this.width)];
    return start ? this.marks[start - 1 + at % this.width] : 0;
  }
  set(at: number, mark: number): void {
    const byRow = this.byRow ??= new Int32Array(this.rows);
    const r = Math.floor(at / this.width);
    if (!byRow[r]) {
      byRow[r] = this.used + 1;
      this.used += this.columns + 1;
      if (this.used > this.marks.length) {
        // No more than a row's for each of the table's
        const grown = new Int32Array(Math.min(Math.max(this.used, this.marks.length * 2), this.rows * (this.columns + 1)));
        grown.set(this.marks);
        this.marks = grown;
      }
    }
    this.marks[byRow[r] - 1 + at % this.width] = mark;
  }
}

/** A number for some of a file's keys, each 0 but where it's set: a lazy
 *  table's by its cells' places (see CellMarks), or a JSON or YAML file's
 *  by its nodes' (see NodeMarks), `setCell` a row's column's, of a workbook's
 *  table of a source (see tableSources), or a node's and how its key names
 *  it, without its key */
interface KeyMarks { get(key: string): number | undefined; set(key: string, mark: number): void; setCell?(r: number, c: number, mark: number, source?: number): void }

/**
 * A file's rows, or its values, that an earlier file gives differently,
 * each marked with a number from which its message is made as it's asked
 * for, not kept, as two waves of a study may give a million; listed in the
 * file's order, in which they're marked
 */
class ConflictMarks {
  private marks: KeyMarks | undefined;
  constructor(private readonly read: FlatValues, private readonly rows: boolean) {}
  get any(): boolean { return this.marks !== undefined; }
  set(key: string, mark: number): void { this.made().set(key, mark); }
  setCell(r: number, c: number, mark: number, source?: number): void { this.made().setCell!(r, c, mark, source); }
  private made(): KeyMarks { return this.marks ??= this.read.lazy?.marks?.(this.rows) ?? new Map<string, number>(); }
  /** Its conflicts as a set's, each key after `prefix` */
  layer(prefix: string, message: (full: string, mark: number) => string): Layer<string> {
    const markOf = (full: string) => (this.marks && full.startsWith(prefix) ? this.marks.get(full.slice(prefix.length)) : 0);
    const keys = () => {
      if (!this.marks) return [];
      return this.marks instanceof Map ? this.marks.keys() as Iterable<string> : this.rows ? this.read.rows.keys() : this.read.values.keys();
    };
    return {
      find: full => {
        const mark = markOf(full);
        return mark ? message(full, mark) : undefined;
      },
      *list() { for (const key of keys()) if (markOf(prefix + key)) yield prefix + key; },
      has: full => !!markOf(full),
    };
  }
}

/** The files past which a later one's keys' first parts are looked for in
 *  all of theirs at once first (see HashFilter) */
const FILTERED_FILES = 8;

/** The hashes of some files' keys' first parts, of the first `hashed` of
 *  them, once they're many */
interface TopHashes { hashes?: HashFilter; hashed: number }

/** A values file's rows and values, after its prefix, by which a later
 *  file's are compared with it, and, where it's read lazily, its reader,
 *  which makes a row's fields for a comparison without keeping them. `at`:
 *  its path's place in the set's files, from 1. `names`: every field's name
 *  its rows give, made the first time it's asked for, and `shared`, those
 *  of them that an earlier file's rows give. `known`: its keys' places
 *  whose keys the set has a conflict of (see KeyTree.slot) */
interface RowFile { file: string; at: number; prefix: string; rows: Map<string, ValueRow>; values: Map<string, FlatField>; lazy?: LazyTable; names?: Set<string>; shared?: ReadonlySet<string>; known?: PlaceBits }

/** Whether two files are known to give no value of one key: two tables
 *  of one prefix, none of whose rows' keys has a dot (see LazyTable.split),
 *  so each key splits at its first dot into a row's and a column's, whose
 *  columns share no name, and not both of one column, whose rows' keys
 *  alone are keys too */
function keysApart(a: RowFile, b: RowFile): boolean {
  const x = a.lazy?.split, y = b.lazy?.split;
  if (!x || !y || a.prefix !== b.prefix || x.single && y.single) return false;
  for (const name of x.columns) if (y.columns.has(name)) return false;
  return true;
}

/** Whether a file gives a row, without making it */
function givesRow(file: RowFile, full: string): boolean {
  return full.startsWith(file.prefix) && file.rows.has(full.slice(file.prefix.length));
}

/** A file's row, made for a comparison, of which only its fields' values
 *  are read, and its fields as a lazy table's, not kept: those of `only`'s
 *  names, where it's given, and maybe others */
function rowToCompare(file: RowFile, full: string, only?: ReadonlySet<string>): ValueRow {
  const key = full.slice(file.prefix.length);
  return file.lazy?.peekRow?.(key, only) ?? file.rows.get(key)!;
}

/** Every field's name a file's rows give, a superset where it's lazy */
function fieldNames(file: RowFile): Set<string> {
  if (file.names) return file.names;
  if (file.lazy) return file.names = file.lazy.columns;
  const names = new Set<string>();
  for (const row of file.rows.values()) for (const name of row.fields.keys()) names.add(name);
  return file.names = names;
}

/** The files read so far whose rows give a field of each name */
class FieldsGiven {
  private readonly owners = new Map<string, number[]>();
  private read = 0;
  constructor(private readonly files: RowFile[]) {}
  /** The files of a name, in order */
  of(name: string): readonly number[] { return this.owners.get(name) ?? []; }
  /** A later file's rows' fields' names that they give */
  shared(file: RowFile): ReadonlySet<string> {
    if (file.shared) return file.shared;
    for (; this.read < this.files.length; this.read++) {
      for (const name of fieldNames(this.files[this.read])) {
        const files = this.owners.get(name);
        if (files) files.push(this.read);
        else this.owners.set(name, [this.read]);
      }
    }
    const shared = new Set<string>();
    for (const name of fieldNames(file)) if (this.owners.has(name)) shared.add(name);
    return file.shared = shared;
  }
}

/** The names a file's values' keys may end in past which they're not kept,
 *  as a flat file's, each a name of its own, may be 100,000 */
const MAX_ENDINGS = 4096;

/** A name's part after its last dot */
function lastPart(name: string): string {
  return name.slice(name.lastIndexOf('.') + 1);
}

/**
 * The files read so far one of whose values' keys, or rows' fields, may end
 * in each name, by the names' last parts, as two keys that are one end in
 * one part, wherever each file splits it; so a survey's module's own
 * variables are looked for in none of the others. A file whose keys may
 * end in any, as a one-column table's, whose rows' keys are values' too,
 * is one of each name's.
 */
class EndingsGiven {
  private readonly byPart = new Map<string, number[]>();
  private readonly any: number[] = [];
  private read = 0;
  constructor(private readonly files: RowFile[]) {}
  /** Those of a name of the first `before`, in order, which is no fewer
   *  than it was asked of before */
  of(name: string, before: number): readonly number[] {
    for (; this.read < before; this.read++) {
      const { lazy, values } = this.files[this.read];
      const endings = lazy ? lazy.endings?.() : endingsOf(values.keys());
      if (!endings) this.any.push(this.read);
      else for (const part of endings) {
        const files = this.byPart.get(part);
        if (files) files.push(this.read);
        else this.byPart.set(part, [this.read]);
      }
    }
    const part = lastPart(name);
    // A list's place, which no file keeps of its own
    if (/^\d+$/.test(part)) return Array.from({ length: this.read }, (_, i) => i);
    const files = this.byPart.get(part) ?? [];
    return this.any.length ? files.concat(this.any).sort((a, b) => a - b) : files;
  }
  /** Of the files `near`, in order, the places there of those of a name */
  among(name: string, near: readonly number[], before: number): readonly number[] {
    const files = this.of(name, before);
    if (near.length === before) return files;
    const out: number[] = [];
    let k = 0;
    for (const file of files) {
      while (k < near.length && near[k] < file) k++;
      if (near[k] === file) out.push(k);
    }
    return out;
  }
}

/** The last parts of keys, or undefined where they're many */
function endingsOf(keys: Iterable<string>): Set<string> | undefined {
  const endings = new Set<string>();
  for (const key of keys) if (endings.add(lastPart(key)).size > MAX_ENDINGS) return undefined;
  return endings;
}

/**
 * The file that gave a row's field that `file`'s row of the full key
 * `full` gives with another value, or undefined where none does, as an
 * eager read finds it of every file's fields of the row kept together:
 * the first file of `earlier` that gives the row, then each later one
 * that gives it as well, but one of the first's path or whose row is a
 * column's, each field the first file's to give it, of which the first,
 * as disagreement reads them, that `file` gives differently decides.
 * Only the fields an earlier file may give too are made or looked for, and
 * those only in the files that may give them (see FieldsGiven), but where
 * two files' differ, whose first the whole rows tell.
 */
function rowConflict(earlier: RowFile[], given: FieldsGiven, file: RowFile, full: string): RowFile | undefined {
  const shared = given.shared(file);
  if (!shared.size) return undefined;
  const at = earlier.findIndex(other => givesRow(other, full));
  const first = earlier[at];
  if (first.file === file.file) return undefined;
  const row = rowToCompare(file, full, shared);
  const firsts = row.column ? row : rowToCompare(first, full, shared);
  if (firsts.column) return undefined;
  // Each later file's row looked at, undefined where it gives none that's
  // compared
  let rows: Map<number, ValueRow | undefined> | undefined;
  const rowOf = (i: number) => {
    rows ??= new Map();
    if (!rows.has(i)) {
      const theirs = earlier[i].file !== first.file && givesRow(earlier[i], full) ? rowToCompare(earlier[i], full, shared) : undefined;
      rows.set(i, theirs?.column ? undefined : theirs);
    }
    return rows.get(i);
  };
  let by: RowFile | undefined;
  for (const [name, field] of row.fields) {
    if (!shared.has(name)) continue;
    let theirs = firsts.fields.get(name), from = first;
    if (!theirs) for (const i of given.of(name)) {
      theirs = i > at ? rowOf(i)?.fields.get(name) : undefined;
      if (!theirs) continue;
      from = earlier[i];
      break;
    }
    if (!theirs || sameField(theirs, field)) continue;
    if (by && by !== from) return firstToDiffer(earlier, at, file, full);
    by = from;
  }
  return by;
}

/** The file that gave the first field of a row that `file`'s gives with
 *  another value (see rowConflict), from every file's whole row, the first
 *  the `at`th's */
function firstToDiffer(earlier: RowFile[], at: number, file: RowFile, full: string): RowFile {
  const first = earlier[at];
  const all = new Map(rowToCompare(first, full).fields);
  // The file of each field a later file added
  const added = new Map<string, RowFile>();
  for (const other of earlier.slice(at + 1)) {
    if (other.file === first.file || !givesRow(other, full)) continue;
    const theirs = rowToCompare(other, full);
    if (theirs.column) continue;
    for (const [name, field] of theirs.fields) {
      if (all.has(name)) continue;
      all.set(name, field);
      added.set(name, other);
    }
  }
  return added.get(disagreement(all, rowToCompare(file, full).fields)!) ?? first;
}

/** A set's map, the files' entries given eagerly, set on it, then each
 *  layer's, in order, the first that gives a key (see LazyMap) */
function layered<V>(layers: Layer<V>[]): LayeredMap<V> {
  return new LayeredMap(layers);
}

/** The values given twice alike in one file, or by two files, warned of
 *  each, past which one warning counts the rest, as a panel data set's
 *  rows of one id, or a file listed twice, give a value for each cell */
const MAX_REPEAT_WARNINGS = 20;

/** The warning that counts a file's values given twice alike past those
 *  warned of each */
function moreRepeats(repeats: number): string {
  return (repeats - MAX_REPEAT_WARNINGS) + ' more values are given twice; the first of each is used.';
}

/** The warning that counts a file's values given twice differently past
 *  those warned of each */
function moreDiffering(differing: number): string {
  return (differing - MAX_REPEAT_WARNINGS) + ' more values are given twice, differently, so each shows its shortcode.';
}

/** The first field two rows give with different values, or none where
 *  they agree, as two tables of one term's different statistics do; by
 *  the smaller row's fields, as one row given often grows the other */
function disagreement(a: Map<string, Field>, b: Map<string, Field>): string | undefined {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [name, field] of small) {
    const other = large.get(name);
    if (other && !sameField(field, other)) return name;
  }
}

/** Whether two fields are the same, a list of two by each of its values */
function sameField(a: Field, b: Field): boolean {
  if (!a.list !== !b.list) return false;
  if (a.list) return a.list.length === b.list!.length && a.list.every((item, k) => sameValue(item.value, b.list![k].value));
  return sameValue(a.value, b.value);
}

/** Where two fields are, for a warning: their cells, or their lines */
function bothPlaces(a: { line: number; cell?: string }, b: { line: number; cell?: string }): string {
  return a.cell !== undefined && b.cell !== undefined ? a.cell + ' and ' + b.cell : 'lines ' + (a.line + 1) + ' and ' + (b.line + 1);
}

/** A value's text for a warning, as `1.2`, or `empty` */
function shownText(value: Value): string {
  return value.kind === 'missing' ? 'empty' : '`' + (value.text.length > 40 ? value.text.slice(0, 40) + '…' : value.text) + '`';
}

/** A name as a key's part: its characters a key can't have (see
 *  valueSpanAt) as _, so broom's `(Intercept)` gives `_Intercept_`, and
 *  `age 18-24` `age_18-24`, its dots at either end as _ too, and an empty
 *  name as _ */
export function keyName(name: string): string {
  // The same name where it's a key's already, without the copies a
  // replace makes, as a table's every row's key is read
  if (name && !/[^A-Za-z0-9_.-]/.test(name) && name.charCodeAt(0) !== 46 && name.charCodeAt(name.length - 1) !== 46) return name;
  const safe = name.replace(/[^A-Za-z0-9_.-]/g, '_');
  let start = 0, end = safe.length;
  while (start < end && safe[start] === '.') start++;
  while (end > start && safe[end - 1] === '.') end--;
  return '_'.repeat(start) + safe.slice(start, end) + '_'.repeat(safe.length - end) || '_';
}

/** A number as JSON writes one, which a YAML or CSV value also is where its
 *  text matches */
export const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * The values of a JSON text (see flattenTree), each number with its text
 * as written, true and false as strings, and null missing. Reads the text
 * once, without JSON.parse, which would lose a number's text.
 */
export function flattenJson(text: string): FlatValues | { error: string } {
  // Found as asked for (see lazyJson)
  const lazy = lazyTables ? lazyJson(text) : undefined;
  if (lazy && !('eager' in lazy)) return lazy;
  if (lazy) readEagerly(lazy.eager);
  const tree = jsonTree(text);
  return 'error' in tree ? tree : flattenTree(tree, true);
}

function jsonTree(text: string): ValueTree | { error: string } {
  let at = 0;
  let line = 0;
  const fail = (what: string): never => { throw new Error(what + ' at line ' + (line + 1)); };
  const space = () => {
    while (at < text.length) {
      const c = text[at];
      if (c === '\n') line++;
      else if (c !== ' ' && c !== '\t' && c !== '\r' && c !== '\uFEFF') break;
      at++;
    }
  };
  const string = (): string => {
    if (text[at] !== '"') fail('Expected a string');
    let out = '';
    at++;
    while (at < text.length && text[at] !== '"') {
      const c = text[at];
      if (c === '\n') fail('Unclosed string');
      if (c !== '\\') { out += c; at++; continue; }
      const e = text[at + 1];
      if (e === 'u') {
        const hex = text.slice(at + 2, at + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Bad escape');
        out += String.fromCharCode(parseInt(hex, 16));
        at += 6;
      } else {
        const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(e in simple)) fail('Bad escape');
        out += simple[e];
        at += 2;
      }
    }
    if (text[at] !== '"') fail('Unclosed string');
    at++;
    return out;
  };
  const value = (depth: number): ValueTree => {
    if (depth > MAX_VALUE_DEPTH) fail('Nested more than ' + MAX_VALUE_DEPTH + ' deep');
    space();
    const c = text[at];
    const valueLine = line;
    if (c === '{') {
      at++;
      const entries: [string, ValueTree][] = [];
      space();
      if (text[at] === '}') { at++; return { kind: 'object', entries, line: valueLine }; }
      for (;;) {
        space();
        const name = string();
        space();
        if (text[at] !== ':') fail('Expected :');
        at++;
        entries.push([name, value(depth + 1)]);
        space();
        if (text[at] === ',') { at++; continue; }
        if (text[at] === '}') { at++; return { kind: 'object', entries, line: valueLine }; }
        fail('Expected , or }');
      }
    }
    if (c === '[') {
      at++;
      const items: ValueTree[] = [];
      space();
      if (text[at] === ']') { at++; return { kind: 'array', items }; }
      for (;;) {
        items.push(value(depth + 1));
        space();
        if (text[at] === ',') { at++; continue; }
        if (text[at] === ']') { at++; return { kind: 'array', items }; }
        fail('Expected , or ]');
      }
    }
    if (c === '"') return { kind: 'leaf', value: { kind: 'string', text: string() }, line: valueLine };
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at, at + 400));
    if (number) { at += number[0].length; return { kind: 'leaf', value: { kind: 'number', text: number[0] }, line: valueLine }; }
    for (const word of ['true', 'false', 'null'] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return { kind: 'leaf', value: word === 'null' ? { kind: 'missing' } : { kind: 'string', text: word }, line: valueLine };
      }
    }
    return fail('Unexpected ' + (c === undefined ? 'end of file' : JSON.stringify(c)));
  };
  try {
    const tree = value(0);
    space();
    if (at < text.length) fail('Unexpected text after the value');
    return tree;
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** A JSON leaf's kind, as scanJson records it, each after TAPE_ARRAY: a
 *  string with no escape or with one, apart. A leaf's `first` is where it
 *  ends */
const J_STRING = 2, J_NUMBER = 3, J_TRUE = 4, J_FALSE = 5, J_NULL = 6, J_ESCAPED = 7;

/** How each kind's text is read, by the kind (see READ_OTHER) */
const JSON_READS = [READ_OTHER, READ_OTHER, READ_QUOTED, READ_NUMBER, READ_STRING, READ_STRING, READ_MISSING, READ_OTHER];

/** What scanJson throws where a text isn't JSON, with jsonTree's error */
class NotJson extends Error {}

/** A JSON string's escapes but \u, as jsonTree reads them */
const JSON_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

/** A tape's names as keys' parts (see keyName), and each array whose
 *  records are also keyed by their terms (see recordKeyField), each term
 *  with its record's place, in order; and whether two of its keys could be
 *  one, so its keys are gone through for those that are (see KeysTwice) */
interface TapeKeys {
  key: string[];
  terms: Map<number, Map<string, number>>;
  meet: boolean;
}

/** Whether `head` is a key's part `rest` starts with, itself or before a dot */
function startsName(rest: string, head: string): boolean {
  return rest === head || rest.length > head.length && rest.charCodeAt(head.length) === 46 && rest.startsWith(head);
}

/** Whether two parts of one key's place could give one key: the same
 *  part, or one the other's start before a dot, as `conf` and `conf.low` */
function partsMeet(a: string, b: string): boolean {
  return a.length <= b.length ? startsName(b, a) : startsName(a, b);
}

/** A JSON string's text, from its opening quote at `open`, which
 *  scanJson found valid */
function jsonString(text: string, open: number): string {
  let out = '';
  let at = open + 1;
  let run = at;
  for (;;) {
    const c = text.charCodeAt(at);
    if (c === 34) break;
    if (c !== 92) { at++; continue; }
    out += text.slice(run, at);
    const e = text[at + 1];
    if (e === 'u') {
      out += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16));
      at += 6;
    } else {
      out += JSON_ESCAPES[e];
      at += 2;
    }
    run = at;
  }
  return out + text.slice(run, at);
}

const isDigit = (c: number) => c >= 48 && c <= 57;
const isHex = (c: number) => c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102;

/** Where a JSON number that starts at `at` ends, as jsonTree's pattern
 *  reads one, or -1 where none starts there */
function jsonNumberEnd(text: string, at: number): number {
  let p = at;
  if (text.charCodeAt(p) === 45) p++;
  const c = text.charCodeAt(p);
  if (c === 48) p++;
  else if (c >= 49 && c <= 57) {
    p++;
    while (isDigit(text.charCodeAt(p))) p++;
  } else {
    return -1;
  }
  if (text.charCodeAt(p) === 46 && isDigit(text.charCodeAt(p + 1))) {
    p += 2;
    while (isDigit(text.charCodeAt(p))) p++;
  }
  const e = text.charCodeAt(p);
  if (e === 101 || e === 69) {
    let q = p + 1;
    const sign = text.charCodeAt(q);
    if (sign === 43 || sign === 45) q++;
    if (isDigit(text.charCodeAt(q))) {
      while (isDigit(text.charCodeAt(q))) q++;
      p = q;
    }
  }
  return p;
}

/**
 * The nodes of a JSON text, as jsonTree reads them, which lazyValues finds
 * keys in; or a NotJson thrown, with jsonTree's error. Allocates no object for a leaf:
 * a name is checked against the name in its place in the object before,
 * as a data frame's records repeat them (see TapeWriter.nameOf).
 */
function scanJson(text: string): ValueTape {
  const length = text.length;
  let at = 0;
  let line = 0;
  const tape = new TapeWriter(text);
  const fail = (what: string): never => { throw new NotJson(what + ' at line ' + (line + 1)); };
  const space = () => {
    while (at < length) {
      const c = text.charCodeAt(at);
      if (c === 10) line++;
      else if (c !== 32 && c !== 9 && c !== 13 && c !== 0xfeff) break;
      at++;
    }
  };
  // Past a string, from its opening quote, whether it has an escape
  const string = (): boolean => {
    at++;
    let escaped = false;
    for (;;) {
      if (at >= length) fail('Unclosed string');
      const c = text.charCodeAt(at);
      if (c === 34) break;
      if (c === 10) fail('Unclosed string');
      if (c !== 92) { at++; continue; }
      escaped = true;
      const e = text.charCodeAt(at + 1);
      if (e === 117) {
        for (let k = 2; k < 6; k++) if (!isHex(text.charCodeAt(at + k))) fail('Bad escape');
        at += 6;
      } else if (e === 34 || e === 92 || e === 47 || e === 98 || e === 102 || e === 110 || e === 114 || e === 116) {
        at += 2;
      } else {
        fail('Bad escape');
      }
    }
    at++;
    return escaped;
  };
  const memberName = (depth: number, place: number): number => {
    if (text.charCodeAt(at) !== 34) fail('Expected a string');
    const open = at;
    const escaped = string();
    return tape.nameOf(depth, place, open + 1, at - 1, escaped ? jsonString(text, open) : undefined);
  };
  const value = (depth: number): number => {
    if (depth > MAX_VALUE_DEPTH) fail('Nested more than ' + MAX_VALUE_DEPTH + ' deep');
    space();
    const c = text.charCodeAt(at);
    if (c === 123 || c === 91) {
      const object = c === 123;
      const id = tape.node(object ? TAPE_OBJECT : TAPE_ARRAY, at, line);
      const end = object ? 125 : 93;
      at++;
      const base = tape.top;
      space();
      if (text.charCodeAt(at) !== end) {
        for (;;) {
          let member = -1;
          if (object) {
            space();
            member = memberName(depth, tape.top - base);
            space();
            if (text.charCodeAt(at) !== 58) fail('Expected :');
            at++;
          }
          const item = value(depth + 1);
          if (object) tape.name[item] = member;
          tape.push(item);
          space();
          const next = text.charCodeAt(at);
          if (next === 44) { at++; continue; }
          if (next === end) break;
          fail(object ? 'Expected , or }' : 'Expected , or ]');
        }
      }
      at++;
      tape.close(id, base);
      return id;
    }
    if (c === 34) {
      const id = tape.node(J_STRING, at, line);
      if (string()) tape.kind[id] = J_ESCAPED;
      tape.first[id] = at;
      return id;
    }
    if (c === 45 || isDigit(c)) {
      let end = jsonNumberEnd(text, at);
      // jsonTree reads 400 characters of a number, and stops at the rest
      if (end - at > 400) end = at + jsonNumberEnd(text.slice(at, at + 400), 0);
      if (end < 0) fail('Unexpected ' + JSON.stringify(text[at]));
      const id = tape.leaf(J_NUMBER, at, end, line);
      at = end;
      return id;
    }
    for (const [word, k] of [['true', J_TRUE], ['false', J_FALSE], ['null', J_NULL]] as const) {
      if (text.startsWith(word, at)) {
        const id = tape.leaf(k, at, at + word.length, line);
        at += word.length;
        return id;
      }
    }
    return fail('Unexpected ' + (at < length ? JSON.stringify(text[at]) : 'end of file'));
  };
  value(0);
  space();
  if (at < length) fail('Unexpected text after the value');
  return tape.finish(jsonLeaf, JSON_READS);
}

/** A leaf's value, of a tape scanJson wrote: a number with its text as
 *  written, true and false as text, and null missing */
function jsonLeaf(tape: ValueTape, id: number): Value {
  const k = tape.kind[id];
  if (k === J_STRING) return { kind: 'string', text: tape.text.slice(tape.start[id] + 1, tape.first[id] - 1) };
  if (k === J_ESCAPED) return { kind: 'string', text: jsonString(tape.text, tape.start[id]) };
  if (k === J_NUMBER) return { kind: 'number', text: tape.text.slice(tape.start[id], tape.first[id]) };
  if (k === J_NULL) return { kind: 'missing' };
  return { kind: 'string', text: k === J_TRUE ? 'true' : 'false' };
}

/**
 * Names, each with what it names, and which of them a longer one starts
 * with, or start with it, before a dot: told in time in the longer one's
 * length, however many dots it has, and not in the names' number.
 */
class NameIndex {
  readonly at = new Map<string, number>();
  /** A name by its hash, one of those that share it */
  private byHash: Map<number, string> | undefined;
  private sorted: string[] | undefined;

  /** Each of the names that `name` starts with before a dot, shortest first */
  *startsOf(name: string): Generator<string> {
    let dot = name.indexOf('.');
    if (dot < 0) return;
    if (!this.byHash) {
      this.byHash = new Map();
      for (const own of this.at.keys()) this.byHash.set(rangeHash(own, 0, own.length), own);
    }
    let hash = NO_HASH;
    for (let k = 0; dot >= 0; dot = name.indexOf('.', dot + 1)) {
      hash = rangeHash(name, k, dot, hash);
      k = dot;
      const own = this.byHash.get(hash);
      if (own === undefined) continue;
      // A slice compared, as V8's startsWith takes ten times as long
      if (own.length === dot && name.slice(0, dot) === own) yield own;
      // Another of its hash may be the start, made only to tell so
      else if (this.at.has(name.slice(0, dot))) yield name.slice(0, dot);
    }
  }

  /** Whether one of the names starts with `name` and a dot */
  opens(name: string): boolean {
    const sorted = this.sorted ??= [...this.at.keys()].sort();
    const start = name + '.';
    let low = 0, high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid] < start) low = mid + 1;
      else high = mid;
    }
    return low < sorted.length && sorted[low].startsWith(start);
  }

  /** Whether one of them is `name`, or starts with it, or it with one */
  meets(name: string): boolean {
    return this.at.has(name) || !this.startsOf(name).next().done || this.opens(name);
  }
}

/**
 * A tape's names as keys' parts, and its data frames' records by their
 * terms, as flattenTree keys them, and whether two of its keys could be
 * one, which flattenTree would warn of, or keep the first of: two names of
 * one object that are the same, as `a` and `a`, or one the other's start
 * before a dot, as `conf` and `conf.low`, where the
 * shorter's member gives keys past its own; a record's term that starts
 * with another's or with a place's, as `x` and `x.y`, or `0.5`, where the
 * record there has a field whose name meets the rest; or, of a one-record
 * array, its `0` and term beside its record's fields' names.
 */
function tapeKeys(tape: ValueTape): TapeKeys {
  const { kind, name, first, children } = tape;
  const key = tape.raw.map(keyName);
  let meet = false;
  const terms = new Map<number, Map<string, number>>();
  // Each of RECORD_KEY_FIELDS' name's index, or -1 where no object has it
  const fieldIds = RECORD_KEY_FIELDS.map(field => tape.raw.indexOf(field));
  const count = (id: number) => children[first[id]];
  const child = (id: number, k: number) => children[first[id] + 1 + k];
  // Whether a node gives one key only, its own: a leaf, or one in arrays
  // of one item, as flattenTree passes over them
  const givesOne = (id: number) => {
    while (kind[id] === TAPE_ARRAY && count(id) === 1) id = child(id, 0);
    return kind[id] > TAPE_ARRAY;
  };
  // Whether a node has one, itself or below it, whose key past its own is
  // `rest`, or starts so before a dot, which a longer name of the object
  // it's a member of gives, as `x.1` beside an `x` of a field `1`, but not
  // `age.sq` beside an `age` of an estimate and its error
  const holds = (id: number, rest: string): boolean => {
    for (;;) {
      if (kind[id] > TAPE_ARRAY) return false;
      const n = count(id);
      if (kind[id] === TAPE_OBJECT) {
        const within = (member: number, length: number) => holds(member, rest.slice(length + 1));
        if (n <= 16) {
          for (let k = 0; k < n; k++) {
            const own = key[name[child(id, k)]];
            if (startsName(own, rest) || startsName(rest, own) && within(child(id, k), own.length)) return true;
          }
          return false;
        }
        const names = namesOf(id);
        if (names.at.has(rest) || names.opens(rest)) return true;
        for (const start of names.startsOf(rest)) if (within(names.at.get(start)!, start.length)) return true;
        return false;
      }
      if (n === 0) return false;
      const found = termsOf(id);
      if (n === 1) {
        if (found && (partsMeet('0', rest) || partsMeet(found.keys().next().value!, rest))) return true;
        id = child(id, 0);
        continue;
      }
      const head = firstPart(rest);
      if (isPlace(head, n) && (head === rest || holds(child(id, Number(head)), rest.slice(head.length + 1)))) return true;
      // By a record's term, not told further
      return !!found && termNames(id, found).meets(rest);
    }
  };
  // A large object's members by their names, an array's records by their
  // terms, and those terms, each found once
  const indexes = new Map<number, NameIndex>();
  const namesOf = (id: number) => {
    let found = indexes.get(id);
    if (!found) {
      indexes.set(id, found = new NameIndex());
      for (let k = 0, n = count(id); k < n; k++) found.at.set(key[name[child(id, k)]], child(id, k));
    }
    return found;
  };
  const termNames = (id: number, terms: Map<string, number>) => {
    let found = indexes.get(id);
    if (!found) {
      indexes.set(id, found = new NameIndex());
      for (const [term, k] of terms) found.at.set(term, k);
    }
    return found;
  };
  const termsFound = new Map<number, Map<string, number> | undefined>();
  const termsOf = (id: number) => {
    if (!termsFound.has(id)) termsFound.set(id, recordTerms(id));
    return termsFound.get(id);
  };
  // The names of the object checked last, which a record's are the same
  // as, and its members, by place, whose names another's starts with, each
  // with what that has past it, of no more than MOST_LONGER
  let lastNames: number[] = [];
  let lastHeads: number[] = [];
  let lastLonger: { head: number; rest: string }[] = [];
  const MOST_LONGER = 200_000;
  // Two names of one object give one key where they're the same, or where
  // one starts with the other before a dot, as `x` and `x.1`, and the
  // shorter's member gives one the longer's does past its own (see holds);
  // not where it's a leaf, as R's make.unique names a data frame's column
  // given twice
  const checkObject = (id: number) => {
    const n = count(id);
    if (n < 2) return;
    const base = first[id] + 1;
    let same = n === lastNames.length;
    for (let k = 0; k < n && same; k++) same = name[children[base + k]] === lastNames[k];
    if (!same) {
      const names = Array.from({ length: n }, (_, k) => name[children[base + k]]);
      const heads: number[] = [];
      const longer: { head: number; rest: string }[] = [];
      const pair = (head: number, part: string, length: number) => { if (longer.length <= MOST_LONGER) longer.push({ head, rest: part.slice(length + 1) }); };
      if (n <= 16) {
        for (let a = 0; a < n; a++) {
          let head = false;
          for (let b = 0; b < n; b++) {
            const shorter = key[names[a]], other = key[names[b]];
            if (a !== b && shorter === other) { meet = true; return; }
            if (other.length <= shorter.length || !startsName(other, shorter)) continue;
            head = true;
            pair(a, other, shorter.length);
          }
          if (head) heads.push(a);
        }
      } else {
        const index = new NameIndex();
        names.forEach((id, k) => index.at.set(key[id], k));
        if (index.at.size < n) { meet = true; return; }
        const isHead = new Set<number>();
        for (const part of index.at.keys()) {
          for (const start of index.startsOf(part)) {
            const head = index.at.get(start)!;
            isHead.add(head);
            pair(head, part, start.length);
          }
        }
        pushAll(heads, [...isHead].sort((a, b) => a - b));
      }
      lastNames = names;
      lastHeads = heads;
      lastLonger = longer;
    }
    if (lastHeads.every(k => givesOne(children[base + k]))) return;
    meet = lastLonger.length > MOST_LONGER || lastLonger.some(({ head, rest }) => holds(children[base + head], rest));
  };
  // An array's records' terms, as recordKeyField finds them: the first
  // field of RECORD_KEY_FIELDS each record has as text, each a name, and
  // none the same
  const recordTerms = (id: number): Map<string, number> | undefined => {
    const n = count(id);
    for (let k = 0; k < n; k++) if (kind[child(id, k)] !== TAPE_OBJECT) return undefined;
    for (const fieldId of fieldIds) {
      if (fieldId < 0) continue;
      const found = new Map<string, number>();
      for (let k = 0; k < n; k++) {
        const record = child(id, k);
        let entry = -1;
        for (let m = 0; m < count(record) && entry < 0; m++) if (name[child(record, m)] === fieldId) entry = child(record, m);
        const leaf = entry < 0 || kind[entry] <= TAPE_ARRAY ? undefined : tape.value(entry);
        if (leaf?.kind !== 'string' || leaf.text.trim() === '') break;
        const term = keyName(leaf.text);
        if (/^\d+$/.test(term) || found.has(term)) break;
        found.set(term, k);
      }
      if (found.size === n) return found;
    }
    return undefined;
  };
  // An array's records keyed by their terms too, where flattenTree keys
  // them so, and whether one of their keys may be another's (see
  // checkObject)
  const checkArray = (id: number) => {
    const n = count(id);
    if (n === 0) return;
    const found = termsOf(id);
    if (!found) return;
    if (n === 1) {
      const term = found.keys().next().value!;
      const record = child(id, 0);
      // No alias where a field of the record has its term's name
      for (let m = 0; m < count(record); m++) if (key[name[child(record, m)]] === term) return;
      // Its `0` and term beside its own fields' names
      meet ||= partsMeet('0', term);
      for (let m = 0; m < count(record) && !meet; m++) {
        const part = key[name[child(record, m)]];
        meet = partsMeet(part, '0') || partsMeet(part, term);
      }
    } else if (!meet) {
      // Its terms beside each other and its places: a term `h.r` whose
      // head `h` is a place's or another term's gives keys the record
      // there does where one of that record's fields' names meets `r`, as
      // `1.foreign` does beside a second record with a field `foreign`
      const meets = (at: number, rest: string) => {
        const holder = child(id, at);
        for (let m = 0, of = count(holder); m < of && !meet; m++) meet = partsMeet(key[name[child(holder, m)]], rest);
      };
      for (const term of found.keys()) {
        const first = term.indexOf('.');
        if (first < 0) continue;
        if (isPlace(term.slice(0, first), n)) meets(Number(term.slice(0, first)), term.slice(first + 1));
        // A long one's starts told in its length
        if (term.length > 200) for (const head of termNames(id, found).startsOf(term)) meets(found.get(head)!, term.slice(head.length + 1));
        else for (let dot = first; dot >= 0; dot = term.indexOf('.', dot + 1)) {
          const at = found.get(term.slice(0, dot));
          if (at !== undefined) meets(at, term.slice(dot + 1));
        }
        if (meet) break;
      }
    }
    terms.set(id, found);
  };
  for (let id = 0; id < tape.size; id++) {
    if (kind[id] === TAPE_OBJECT) { if (!meet) checkObject(id); }
    else if (kind[id] === TAPE_ARRAY) checkArray(id);
  }
  return { key, terms, meet };
}

/** A JSON text's values read lazily (see lazyValues), or why it isn't JSON */
function lazyJson(text: string): ReturnType<typeof lazyValues> | { error: string } {
  let tape: ValueTape;
  try {
    tape = scanJson(text);
  } catch (error) {
    if (error instanceof NotJson) return { error: error.message };
    throw error;
  }
  return lazyValues(tape);
}

/**
 * A JSON or plain YAML file's values, as flattenTree gives them of its
 * tree, found only as they're asked for, from its nodes (see ValueTape),
 * which hold it in a few bytes a value; or why not (see KeysTwice.tooMany).
 * A key two of its places give is told by flattenTree's rules (see
 * KeysTwice), where two could (see tapeKeys). Where no key is given twice,
 * flattenTree's values are each leaf by its path, its rows each object's fields and its lists each array of two, by
 * their paths, and a data frame's records by their terms too, in the
 * order it visits them, with no warning. flattenTree reads a YAML file's
 * leaves as not unique, which only a leaf it visits twice, as a tree that
 * holds a node twice, tells apart, and a tape holds each once.
 */
function lazyValues(tape: ValueTape): (FlatValues & { lazy: LazyTable }) | { eager: EagerReason } {
  const { kind, line, name } = tape;
  const { key: part, terms, meet } = tapeKeys(tape);
  // Its nodes, as an earlier or later file's keys are found beside its
  const tree = new TapeTree(tape, part, terms, key => locate(key));
  const count = (id: number) => tree.count(id);
  const child = (id: number, k: number) => tree.child(id, k);
  const join = (key: string, next: string) => key ? key + '.' + next : next;
  const isLeaf = (id: number) => tree.isLeafNode(id);
  const unwrapped = (id: number) => tree.unwrapped(id);
  const isList = (id: number) => tree.isListNode(id);
  const hasField = (id: number) => tree.hasField(id);
  // An object's fields, made for one comparison and not kept, the first of
  // each name, or those of `only`'s names
  const peekFields = (id: number, only?: ReadonlySet<string>): Map<string, Field> => {
    const peek = (id: number): Field => ({ value: tape.value(id), line: line[id] });
    const index = new Map<string, Field>();
    for (let k = 0, n = count(id); k < n; k++) {
      const member = child(id, k), own = part[name[member]];
      if (only && !only.has(own) || meet && index.has(own)) continue;
      const inner = unwrapped(member);
      if (isLeaf(inner)) index.set(own, peek(inner));
      else if (isList(inner)) index.set(own, { line: line[child(inner, 0)], value: { kind: 'missing' as const }, list: [peek(child(inner, 0)), peek(child(inner, 1))] });
    }
    return index;
  };
  // Its keys two of its places give, where two could, by which a key is
  // looked for then, as more than one name may start it
  const twice = meet ? new KeysTwice(tree, peekFields, disagreement, MAX_REPEAT_WARNINGS) : undefined;
  if (twice?.tooMany) return { eager: 'names-meet' };
  tree.twice = twice;
  // Each leaf's field, with the parent and name of its own place, which
  // the rows that hold it share, as flattenTree's leaf is one object
  const fields = new Map<number, FlatField>();
  const fieldAt = (id: number, parent?: string, member?: string): FlatField => {
    let field = fields.get(id);
    if (!field) {
      field = { value: tape.value(id), line: line[id] };
      const claim = twice?.claimOf(id);
      if (claim ? claim.parent : parent) {
        field.parent = claim ? claim.parent : parent;
        field.name = claim ? claim.member : member;
      }
      fields.set(id, field);
    }
    return field;
  };
  // An object's member's field, as flattenTree's fieldOf finds it
  const memberField = (id: number, parent: string | undefined, member: string): Field | undefined => {
    const inner = unwrapped(id);
    if (isLeaf(inner)) return fieldAt(inner, parent, member);
    if (!isList(inner)) return undefined;
    return { line: line[child(inner, 0)], value: { kind: 'missing' }, list: [fieldAt(child(inner, 0)), fieldAt(child(inner, 1))] };
  };
  /** A node lazyValues finds by its key (see locateFrom): `variant`, how
   *  its key names it, 0 where no record's term did (see NodeMarks) */
  interface Place { id: number; key: string; parent?: string; ownParent?: string; member?: string; own: string; variant: number }
  // Each of `names`, an object's members' or an array's terms, that `rest`
  // starts with, itself first, then by length, of which only one gives
  // the key, as no two of their keys are the same (see tapeKeys), as a
  // term `1.foreign` beside a record's place `1`, or a field `x.1` beside
  // a field `x`
  const headsIn = (terms: Map<string, number>, rest: string): string[] => {
    const out: string[] = [];
    if (terms.has(rest)) out.push(rest);
    for (let dot = rest.indexOf('.'); dot >= 0; dot = rest.indexOf('.', dot + 1)) {
      const head = rest.slice(0, dot);
      if (terms.has(head)) out.push(head);
    }
    return out;
  };
  const membersOf = (id: number, rest: string): number[] => {
    const n = count(id);
    if (n <= 16) {
      const out: number[] = [];
      for (let k = 0; k < n; k++) if (startsName(rest, part[name[child(id, k)]])) out.push(child(id, k));
      return out;
    }
    const whole = tree.member(id, rest, -1);
    return whole >= 0 ? [whole, ...tree.starting(id, rest)] : [...tree.starting(id, rest)];
  };
  /**
   * The node at `rest` from node `id`, at key `key`, as flattenTree visits
   * it: with the key's parent and the member's name there, and those of
   * its own place, `own`, which a record's term doesn't give, whether a
   * record's term gave it (`variant`, past `above` arrays keyed by them).
   * Where a key's part may be two names,
   * as a term `1.foreign` or a place `1` and a field `foreign`, each is
   * tried, of which only one gives the key.
   */
  const locateFrom = (id: number, rest: string, key: string, own: string, variant: number, above: number, parent?: string, ownParent?: string, member?: string): Place | undefined => {
    const past = (by: string) => (rest.length === by.length ? '' : rest.slice(by.length + 1));
    for (;;) {
      const k = kind[id];
      if (k === TAPE_ARRAY && count(id) === 1) {
        const record = child(id, 0);
        const alias = !variant && rest ? terms.get(id) : undefined;
        const term = alias?.keys().next().value;
        const by = term === undefined ? undefined : startsName(rest, '0') ? '0' : startsName(rest, term) ? term : undefined;
        // A one-record array's record by its place and term, whose own
        // place is the array's
        if (by !== undefined) return locateFrom(record, past(by), join(key, by), own, 1 + 2 * above + (by === '0' ? 0 : 1), above + 1);
        if (alias) above++;
        id = record;
        continue;
      }
      if (!rest) return { id, key, parent, ownParent, member, own, variant };
      if (k === TAPE_OBJECT) {
        for (const next of membersOf(id, rest)) {
          const m = part[name[next]];
          const found = locateFrom(next, past(m), join(key, m), join(own, m), variant, above, key || undefined, own || undefined, m);
          if (found) return found;
        }
        return undefined;
      }
      if (k !== TAPE_ARRAY) return undefined;
      const dot = rest.indexOf('.');
      const head = dot < 0 ? rest : rest.slice(0, dot);
      // A data frame's record by its place, or its term
      const alias = variant ? undefined : terms.get(id);
      if (isPlace(head, count(id))) {
        const found = locateFrom(child(id, Number(head)), past(head), join(key, head), join(own, head), variant, above + (alias ? 1 : 0));
        if (found) return found;
      }
      if (!alias) return undefined;
      for (const term of headsIn(alias, rest)) {
        const place = alias.get(term)!;
        const found = locateFrom(child(id, place), past(term), join(key, term), join(own, String(place)), 1 + 2 * above, above + 1);
        if (found) return found;
      }
      return undefined;
    }
  };
  const locate = (full: string) => {
    if (!full || full.charCodeAt(0) === 46 || full.charCodeAt(full.length - 1) === 46) return undefined;
    return locateFrom(0, full, '', '', 0, 0);
  };
  // The place that gives a key's value, list or row, one of a key two of its
  // places give found by flattenTree's rules
  const valuePlace = (key: string) => {
    if (twice) return twice.given(key)?.value;
    const place = locate(key);
    return place && isLeaf(place.id) ? place : undefined;
  };
  const listPlace = (key: string) => {
    if (twice) return twice.given(key)?.list;
    const place = locate(key);
    return place && isList(place.id) ? place : undefined;
  };
  const rowPlace = (key: string) => {
    if (twice) return twice.given(key)?.row;
    const place = locate(key);
    return place && kind[place.id] === TAPE_OBJECT && hasField(place.id) ? place : undefined;
  };
  // A record's leaf by its term, a copy whose parent is the term's, as
  // flattenTree copies it, but where that was the first to give its value
  const copies = new Map<string, FlatField>();
  const values = new LazyMap<FlatField>(key => {
    const place = valuePlace(key);
    if (!place) return undefined;
    const own = fieldAt(place.id, place.ownParent, place.member);
    if (!place.variant || !place.parent || twice?.claimOf(place.id)?.variant === place.variant) return own;
    let copy = copies.get(key);
    if (!copy) copies.set(key, copy = { ...own, parent: place.parent, name: place.member });
    return copy;
  }, () => walk(0, '', 0, 'values'), key => valuePlace(key) !== undefined);
  const rowCache = new Map<string, ValueRow>();
  const rows = new LazyMap<ValueRow>(key => {
    let row = rowCache.get(key);
    if (row) return row;
    const place = rowPlace(key);
    if (!place) return undefined;
    const index = new Map<string, Field>();
    for (let k = 0; k < count(place.id); k++) {
      const member = child(place.id, k), own = part[name[member]];
      const had = twice && index.get(own);
      const field = memberField(member, place.own || undefined, own);
      if (field) index.set(own, had ? { ...had, duplicate: true } : field);
    }
    rowCache.set(key, row = { fields: index, line: line[place.id] });
    return row;
  }, () => walk(0, '', 0, 'rows'), key => rowCache.has(key) || rowPlace(key) !== undefined);
  // A value's and a row's, made for one comparison and not kept
  const peekValue = (key: string): Value | undefined => {
    const place = valuePlace(key);
    return place ? fields.get(place.id)?.value ?? tape.value(place.id) : undefined;
  };
  const peekRow = (key: string, only?: ReadonlySet<string>): ValueRow | undefined => {
    const kept = rowCache.get(key);
    if (kept) return kept;
    const place = rowPlace(key);
    return place && { fields: peekFields(place.id, only), line: line[place.id] };
  };
  // Its keys' marks, by their nodes (see NodeMarks)
  const marks = (rows: boolean): KeyMarks => {
    const nodes = new NodeMarks(tape.size);
    const placeOf = rows ? rowPlace : valuePlace;
    return {
      get(key) {
        const place = placeOf(key);
        return place ? nodes.get(place.id, place.variant) : 0;
      },
      set(key, mark) {
        const place = placeOf(key)!;
        nodes.set(place.id, place.variant, mark);
      },
      setCell: (id, variant, mark) => nodes.set(id, variant, mark),
    };
  };
  const listCache = new Map<string, FlatField>();
  const lists = new LazyMap<FlatField>(key => {
    let list = listCache.get(key);
    if (list) return list;
    const place = listPlace(key);
    if (!place) return undefined;
    const items = [fieldAt(child(place.id, 0)), fieldAt(child(place.id, 1))];
    listCache.set(key, list = { line: items[0].line, value: { kind: 'missing' }, list: items, parent: place.parent, name: place.member });
    return list;
  }, () => walk(0, '', 0, 'lists'), key => listPlace(key) !== undefined);
  /** The keys of values, rows or lists, in the order flattenTree gives
   *  them, or those of conflicts, in the order it finds them: `variant` and
   *  `above`, as locateFrom's, and whether the record whose term names them
   *  gives none (see KeysTwice.drops) */
  function* walk(id: number, key: string, variant: number, of: 'values' | 'rows' | 'lists' | 'conflicts', may?: (name: number) => boolean, above = 0, dropped = false): Generator<string> {
    // Whether the key is listed here
    const lists = () => !twice || (of === 'conflicts' ? twice.differsAt(id, variant) : twice.lists(id, variant, dropped));
    if (isLeaf(id)) {
      if ((of === 'values' || of === 'conflicts') && key && lists()) yield key;
      return;
    }
    const n = count(id);
    if (kind[id] === TAPE_OBJECT) {
      for (let k = 0; k < n; k++) {
        const member = child(id, k);
        if (!may || !isLeaf(unwrapped(member)) || may(name[member])) yield* walk(member, join(key, part[name[member]]), variant, of, may, above, dropped);
      }
      if ((of === 'rows' || of === 'conflicts') && key && hasField(id) && lists()) yield key;
      return;
    }
    const alias = variant ? undefined : terms.get(id);
    const past = above + (alias ? 1 : 0), named = 1 + 2 * above;
    if (n === 1) {
      yield* walk(child(id, 0), key, variant, of, may, past, dropped);
      if (alias) for (const [k, by] of ['0', alias.keys().next().value!].entries()) yield* walk(child(id, 0), join(key, by), named + k, of, may, past, twice?.drops(join(key, by)));
      return;
    }
    if (of === 'lists' && key && isList(id) && lists()) yield key;
    for (let k = 0; k < n; k++) yield* walk(child(id, k), join(key, String(k)), variant, of, may, past, dropped);
    if (alias) for (const [term, k] of alias) yield* walk(child(id, k), join(key, term), named, of, may, past, twice?.drops(join(key, term)));
  }
  // The first parts of its first names that have a dot, made once
  let firstParts: Set<string> | undefined;
  const dottedTops = () => {
    if (!firstParts) {
      firstParts = new Set();
      for (let id = 0; !isLeaf(id); id = child(id, 0)) {
        const n = count(id);
        const object = kind[id] === TAPE_OBJECT;
        if (object) for (let k = 0; k < n; k++) if (part[name[child(id, k)]].includes('.')) firstParts.add(firstPart(part[name[child(id, k)]]));
        for (const term of terms.get(id)?.keys() ?? []) if (term.includes('.')) firstParts.add(firstPart(term));
        if (object || n !== 1) break;
      }
    }
    return firstParts;
  };
  // Its rows' fields' names, for a values file line's defaults: every
  // object's but the top level's, unless a one-record array's term keys it
  let columns: Set<string> | undefined;
  const lazy: LazyTable = {
    get columns() {
      if (columns) return columns;
      columns = new Set();
      let top = 0, wrapper = -1;
      while (kind[top] === TAPE_ARRAY && count(top) === 1) top = child(wrapper = top, 0);
      const skip = kind[top] === TAPE_OBJECT && !(wrapper >= 0 && terms.has(wrapper)) ? top : -1;
      // Where some object's own key gives another's row, only the rows it
      // gives, each by its key
      if (twice?.losesRows) {
        for (const key of rows.keys()) for (const name of peekRow(key)!.fields.keys()) columns.add(name);
        return columns;
      }
      for (let id = 0; id < tape.size; id++) {
        if (kind[id] !== TAPE_OBJECT || id === skip) continue;
        for (let k = 0; k < count(id); k++) {
          const member = unwrapped(child(id, k));
          if (isLeaf(member) || isList(member)) columns.add(part[name[child(id, k)]]);
        }
      }
      return columns;
    },
    // As walk keys them: an object's members, a one-record array's record's
    // keys with its place and term, a longer one's places and terms, each
    // once or more
    *tops() {
      for (let id = 0; !isLeaf(id); id = child(id, 0)) {
        const n = count(id);
        if (kind[id] === TAPE_OBJECT) {
          for (let k = 0; k < n; k++) yield firstPart(part[name[child(id, k)]]);
          return;
        }
        if (n !== 1) for (let k = 0; k < n; k++) yield String(k);
        const alias = terms.get(id);
        if (alias) {
          if (n === 1) yield '0';
          for (const term of alias.keys()) yield firstPart(term);
        }
        if (n !== 1) return;
      }
    },
    hasTop(top, hash) {
      for (let id = 0; !isLeaf(id); id = child(id, 0)) {
        const n = count(id);
        if (kind[id] === TAPE_OBJECT) return tree.member(id, top, -1, hash) >= 0 || dottedTops().has(top);
        const alias = terms.get(id);
        if (n === 1 ? !!alias && top === '0' : isPlace(top, n)) return true;
        if (alias && (alias.has(top) || dottedTops().has(top))) return true;
        if (n !== 1) return false;
      }
      return false;
    },
    peekValue,
    peekRow,
    keysEnding(may) {
      // Told once of each of its names
      const told = new Map<number, boolean>();
      return walk(0, '', 0, 'values', id => {
        let is = told.get(id);
        if (is === undefined) told.set(id, is = may(part[id]));
        return is;
      });
    },
    endings() {
      const endings = new Set<string>();
      const told = new Uint8Array(part.length);
      for (let id = 0; id < tape.size; id++) {
        if (kind[id] !== TAPE_OBJECT) continue;
        for (let k = 0, n = count(id); k < n; k++) {
          const member = child(id, k);
          if (told[name[member]]) continue;
          const inner = unwrapped(member);
          if (!isLeaf(inner) && !isList(inner)) continue;
          told[name[member]] = 1;
          if (endings.add(lastPart(part[name[member]])).size > MAX_ENDINGS) return undefined;
        }
      }
      return endings;
    },
    marks,
    tree,
  };
  if (!twice) return { values, lists, rows, warnings: [], lazy };
  const linesOf = ([a, b]: { line: number }[]) => 'lines ' + (a.line + 1) + ' and ' + (b.line + 1);
  const fieldOf = (place: { id: number }): Field => ({ value: tape.value(place.id), line: line[place.id] });
  const differing = (key: string, was: Field, is: Field) => 'Value `' + key + '` is given twice, at ' + linesOf([was, is]) + ', as ' + shownText(was.value) + ' and ' + shownText(is.value) + ', so it shows its shortcode.';
  const warnings = twice.told.map(({ key, same, places }) => {
    const [was, is] = places.map(fieldOf);
    return same ? 'Value `' + key + '` is given twice, at ' + linesOf([was, is]) + '; the first is used.' : differing(key, was, is);
  });
  if (twice.repeats > MAX_REPEAT_WARNINGS) warnings.push(moreRepeats(twice.repeats));
  if (twice.differing > MAX_REPEAT_WARNINGS) warnings.push(moreDiffering(twice.differing));
  if (!twice.differ) return { values, lists, rows, warnings, lazy };
  // Each key given twice differently, its message made as it's asked for
  const conflicts = new LazyMap<string>(key => {
    const differs = twice.given(key)?.differs;
    if (!differs) return undefined;
    if ('fields' in differs) return 'Row `' + key + '` is given twice, at ' + linesOf(differs.fields) + ', with different values, so it shows its shortcode.';
    const [was, is] = differs.values.map(fieldOf);
    return differing(key, was, is);
  }, () => walk(0, '', 0, 'conflicts'), key => !!twice.given(key)?.differs);
  return { values, lists, rows, warnings, conflicts, lazy };
}

/** A shortcode's options as valueSpanAt reads them */
export interface ValueOptions extends Mapping { digits?: string; format?: string; level?: string }

/** What a value shows, for the shortcode `shortcode` of key `key` and
 *  options `options`: its text, or undefined where `set` has no value for
 *  it, with any warning about the options */
export function shownValue(set: ValueSet | undefined, key: string, options: Record<string, string>, shortcode: ValueShortcode = 'var'): { text?: string; warning?: string } {
  const result = resolveValue(set, key, options, shortcode);
  const warning = result.missing && !options.format ? undefined : [...(result.unread ? [result.unread.message] : []), ...result.warnings].join(' ');
  return { ...(result.text !== undefined ? { text: result.text } : {}), ...(warning ? { warning } : {}) };
}

/** The files that couldn't be read that a key no file gives may be in,
 *  whose warnings then stand for the key's */
function unreadFor(set: ValueSet, key: string, shortcode: ValueShortcode): string[] {
  // A row, or a list, that a file gives, which shows nothing by its key alone
  if (shortcode === 'var' && (set.rows.has(key) || set.entry(key))) return [];
  return set.unreadFiles.filter(({ prefix, cells }) => shortcode === 'cell' ? cells && key.toLowerCase().startsWith(prefix.toLowerCase()) : key.startsWith(prefix))
    .map(({ path }) => path);
}

/** The one warning for the values that may be in files that couldn't be
 *  read, each with those files (see ResolvedValue.unread) */
export function unreadValuesWarning(values: readonly NonNullable<ResolvedValue['unread']>[]): string {
  const one = values.length === 1;
  return (one ? '1 value' : values.length + ' values') + ' may be in ' + [...new Set(values.flatMap(({ files }) => files))].join(' or ') + ', so '
    + (one ? 'it shows its shortcode.' : 'they show their shortcodes.');
}

const notGiven = (set: ValueSet | undefined, key: string, shortcode: ValueShortcode) => (shortcode === 'cell' ? 'Cell ' : 'Value ')
  + '`' + key + '` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.' + (shortcode === 'var' && set ? missingHint(set, key) : '');

function resolveWithoutHints(set: ValueSet | undefined, key: string, options: Record<string, string>, shortcode: ValueShortcode): ResolvedValue {
  const row = shortcode === 'var' ? set?.rows.get(key) : undefined;
  const entry = options.format && shortcode === 'var' ? set?.entry(key) : undefined;
  const direct = row && options.format && rowFor(set!, key, entry) === row;
  const plain = valueSourceOf(set, key, shortcode);
  const source = direct ? { file: row.file, line: row.line, cell: row.cell }
    : entry ? { file: entry.file, line: entry.field.line, cell: entry.field.cell } : plain;
  const result: ResolvedValue = { source, warnings: [], parts: new Map() };
  const template = set?.templates.get(options.format);
  if (options.format && !template && set) result.warnings.push('Unknown value format ' + options.format + '.');
  else if (options.format && plain && source && source.file !== plain.file) {
    result.source = plain;
    result.warnings.push('Value `' + key + '` comes from ' + plain.file + ' but the format would use ' + source.file + '. Give one file a prefix=.');
  } else if (options.format && shortcode === 'var' && plain && entry?.field.value !== set?.values.get(key)) {
    result.source = plain;
    result.warnings.push('The format would use a different value for `' + key + '` in ' + plain.file + '. Rename one of the keys.');
  } else if (options.format && set && template && source) {
    formattedValue(set, key, options, shortcode, template, result, displayValue);
    const later = shortcode === 'var' && result.text === undefined && set.shadowedRows.get(key);
    if (later) result.warnings.push(later + ' also has a row named `' + key + '`. Give one file a prefix= to use that row.');
  } else if (!valueOf(set, key, shortcode)) {
    result.missing = true;
    // Perhaps in an .rds file R hasn't read
    const waits = shortcode === 'var' && set?.waits.filter(wait => key.startsWith(wait.prefix)).map(wait => wait.message);
    const files = set ? unreadFor(set, key, shortcode) : [];
    if (files.length) {
      result.unread = { files, message: waits && waits.length ? [...new Set(waits)].join(' ')
        : (shortcode === 'cell' ? 'Cell ' : 'Value ') + '`' + key + '` isn\'t in a values file that could be read, so it shows its shortcode.' };
    } else result.warnings.push(notGiven(set, key, shortcode));
  } else {
    const shown = shownValueText(set, key, options, shortcode);
    result.text = shown.text;
    if (shown.warning) result.warnings.push(shown.warning);
  }
  // Word reads line breaks and tabs in a sentence as spaces.
  if (result.text !== undefined) result.text = result.text.replace(/[\r\n\t]+/g, ' ').replace(LONE_SURROGATE, '\uFFFD').replace(NON_XML_CHARACTER, '');
  return result;
}

// Check the document's actual templates. An estimate-only row, for
// example, needs a different suggestion from a row with both bounds.
export function rowExample(set: ValueSet, key: string) {
  for (const format of ['est-ci', 'ci', 'est']) {
    const { text, source } = resolveWithoutHints(set, key, { format }, 'var');
    if (text !== undefined) return { format, text, source };
  }
}

/** The options a value's shortcode reads */
export const VALUE_OPTIONS = ['digits', 'format', 'est', 'lo', 'hi', 'ci', 'p', 'level', ...STYLE_OPTIONS];

const validDigits = (digits: string) => digits === 'source' || /^\d{1,2}$/.test(digits);
const invalidDigits = (key: string, digits: string) => '`digits=' + digits + '` isn\'t source or a number from 0 to 99, so `' + key + '` shows its shortcode.';


/** The options by which a value reads its row's other fields */
const ROW_OPTIONS = new Set(['format', 'est', 'lo', 'hi', 'ci']);

/** The common result used by Word, preview and the language server: a
 *  key two places give differently, or a digits= it can't read, shows its
 *  shortcode, and an option it doesn't know is warned of */
export function resolveValue(set: ValueSet | undefined, key: string, options: Record<string, string>, shortcode: ValueShortcode = 'var'): ResolvedValue {
  const unknown = Object.keys(options).filter(name => !VALUE_OPTIONS.includes(name)).map(name => {
    // The nearest, within two edits, the first of those as near
    let near: string | undefined;
    let best = 3;
    for (const option of VALUE_OPTIONS) {
      const distance = editDistance(option, name);
      if (distance < best) { best = distance; near = option; }
    }
    return '`' + name + '=` isn\'t an option' + (near ? '; did you mean `' + near + '=`?' : '; the options are ' + VALUE_OPTIONS.map(option => '`' + option + '=`').join(', ') + '.');
  });
  // A format, or a part it reads, takes a key's parent row's fields too, so
  // the row's conflict is the key's
  const readsRow = Object.keys(options).some(name => ROW_OPTIONS.has(name));
  const parent = readsRow && shortcode === 'var' ? set?.entry(key)?.parent : undefined;
  const conflict = shortcode === 'var' ? set?.conflicts.get(key) ?? (parent !== undefined ? set?.conflicts.get(parent) : undefined) : undefined;
  if (conflict) return { source: set?.sources.get(key), warnings: [conflict, ...unknown], parts: new Map() };
  const result = resolveHinted(set, key, options, shortcode);
  if (options.digits !== undefined && !validDigits(options.digits)) {
    delete result.text;
    const warning = invalidDigits(key, options.digits);
    if (!result.warnings.includes(warning)) result.warnings.unshift(warning);
  }
  const styleError = styleOfOptions(options).error;
  if (styleError) {
    delete result.text;
    const warning = styleError + ', so `' + key + '` shows its shortcode.';
    if (!result.warnings.includes(warning)) result.warnings.unshift(warning);
  }
  for (const warning of unknown) result.warnings.push(warning);
  // An address two files have, which may be the other's cell that's meant
  // (those its format reads beside it, or that lo= and others name, are of
  // the same file)
  const files = shortcode === 'cell' ? set?.cells.get(key.toLowerCase())?.files : undefined;
  if (files) result.warnings.push('Cell `' + key + '` is in ' + files.join(' and in ') + '. The first is used; give one of them a prefix=.');
  // A value from a file older than its analysis, shown, with a warning
  const stale = result.text !== undefined && result.source ? set?.stale.get(result.source.file) : undefined;
  if (stale && !result.warnings.includes(stale)) result.warnings.push(stale);
  return result;
}

/** The edits, of one character each, from `a` to `b` */
/** Why a key no file gives may be missing: it names a table's column, as
 *  a key,value file's first row, taken to name the columns, would; or a
 *  key within two edits of it, as `wt.estimat` of `wt.estimate` */
function missingHint(set: ValueSet, key: string): string {
  const header = set.headerNames?.get(key);
  // Its first row read as names that look like data, as a key,value file's
  // first line; else a column of a table, whose values a row's key gives
  if (header?.data) return ' `' + key + '` names a column of ' + header.file + ', whose first row is read as its columns\' names. Add a row of names above it, or header-row=none.';
  if (header?.keys) return ' `' + key + '` names the column of ' + header.file + ' whose cells are its rows\' keys' + (header.row ? ', as `' + header.row + '`' : '') + '.';
  if (header) return ' `' + key + '` names a column of ' + header.file + '; a row\'s value in it is its key and the column\'s' + (header.row ? ', as `' + header.row + '.' + header.name + '`' : '') + '.';
  // The nearest of the set's first MAX_NEAR_KEYS keys, within edits that
  // grow with the key's length, so a short key, as `zz`, is matched to
  // nothing
  let near: string | undefined;
  const most = Math.min(2, Math.floor((key.length - 1) / 3));
  if (most === 0) return '';
  // The nearest, the first in order of the equally near, whatever order
  // the files list their keys in
  let best = most;
  for (const other of nearKeys(set)) {
    if (Math.abs(other.length - key.length) > best) continue;
    const distance = boundedDistance(other, key, best);
    if (distance < best || distance === best && (near === undefined || other < near)) { best = distance; near = other; }
  }
  return near ? ' Did you mean `' + near + '`?' : '';
}

/** The most keys a missing key's nearest is looked for among, its set's
 *  first, kept with the set's values, which a paper's sections share, so
 *  a document's every missing key, of a large table's, looks through the
 *  same few, not each through the table's every key */
const MAX_NEAR_KEYS = 50_000;
const nearKeysOf = new WeakMap<ValueSet['values'], string[]>();

function nearKeys(set: ValueSet): string[] {
  let keys = nearKeysOf.get(set.values);
  if (!keys) {
    keys = [];
    for (const key of set.values.keys()) if (keys.push(key) >= MAX_NEAR_KEYS) break;
    nearKeysOf.set(set.values, keys);
  }
  return keys;
}

/** The edit distance of `a` and `b` where it's at most `bound`, else
 *  bound + 1, from the cells within `bound` of the diagonal, stopping
 *  as soon as a row's best passes it */
function boundedDistance(a: string, b: string, bound: number): number {
  if (Math.abs(a.length - b.length) > bound) return bound + 1;
  const over = bound + 1;
  let previous = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j <= bound ? j : over;
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(over);
    current[0] = i <= bound ? i : over;
    let best = current[0];
    for (let j = Math.max(1, i - bound); j <= Math.min(b.length, i + bound); j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(over, previous[j - 1] + cost, previous[j] + 1, current[j - 1] + 1);
      if (current[j] < best) best = current[j];
    }
    if (best > bound) return over;
    previous = current;
  }
  return Math.min(previous[b.length], over);
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

function resolveHinted(set: ValueSet | undefined, key: string, options: Record<string, string>, shortcode: ValueShortcode): ResolvedValue {
  const result = resolveWithoutHints(set, key, options, shortcode);
  if (result.text !== undefined || shortcode !== 'var' || !set) return result;
  const row = set.rows.get(key);
  if (result.missing && row) {
    const example = rowExample(set, key);
    result.missing = false;
    result.warnings = [key + ' is a row.' + (example ? ' Try format=' + example.format + '.' : '')];
    result.source = { file: row.file, line: row.line, cell: row.cell };
  }
  // r(table)'s b.age is just the coefficient. Its interval belongs to
  // the virtual column key age, possibly qualified by a sheet or prefix.
  const match = /^(.*\.)?b\.(.+)$/.exec(key);
  if (match) {
    const column = (match[1] ?? '') + match[2];
    const example = set.rows.get(column)?.column && rowExample(set, column);
    if (example) {
      result.missing = false;
      // A file that was read gives the row, so the key is listed
      if (result.unread) result.warnings.unshift(notGiven(set, key, shortcode));
      delete result.unread;
      result.warnings.push('Try ' + column + ' with format=' + example.format + '.');
    }
  }
  return result;
}

// eslint-disable-next-line no-control-regex
const NON_XML_CHARACTER = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The value of the shortcode `shortcode` of key `key` in `set`: a key's,
 *  or a cell's, by its address, without regard to case */
export function valueOf(set: ValueSet | undefined, key: string, shortcode: ValueShortcode = 'var'): Value | undefined {
  return shortcode === 'cell' ? set?.cells.get(key.toLowerCase())?.value : set?.values.get(key);
}

/** A value's place in its file, after the file's name: its cell, its
 *  line, or none for an .rds file, whose lines are those of R's JSON */
export function placeInFile(source: ValueSource): string {
  return source.cell ? ', ' + source.cell : isRds(source.file) ? '' : ':' + (source.line + 1);
}

/** Where the shortcode `shortcode` of key `key` gets its value in `set` */
export function valueSourceOf(set: ValueSet | undefined, key: string, shortcode: ValueShortcode = 'var'): ValueSource | undefined {
  return shortcode === 'cell' ? set?.cells.get(key.toLowerCase())?.source : set?.sources.get(key);
}

function shownValueText(set: ValueSet | undefined, key: string, options: Record<string, string>, shortcode: ValueShortcode): { text?: string; warning?: string } {
  const value = valueOf(set, key, shortcode);
  if (!value || value.kind === 'missing') return { warning: value ? (shortcode === 'cell' ? 'Cell `' : 'Value `') + key + '` is empty in its file.' : undefined };
  const digits = options.digits;
  if (digits !== undefined && !validDigits(digits)) return { warning: invalidDigits(key, digits) };
  const styled = styleOfOptions(options);
  if (styled.error) return { warning: styled.error + ', so `' + key + '` shows its shortcode.' };
  const styling = STYLE_OPTIONS.filter(name => options[name] !== undefined).map(name => '`' + name + '=' + options[name] + '`');
  if (value.kind === 'string') {
    const used = [...(digits !== undefined ? ['`digits=' + digits + '`'] : []), ...styling];
    return { text: value.text, warning: used.length ? '`' + key + '` is text, so ' + used.join(' and ') + ' doesn\'t apply.' : undefined };
  }
  // A use's digits and style over its file's and the document's, and
  // `source` for as written. A p-value's style takes only the use's digits
  const format: ValueFormat = { ...formatOf(set!, valueSourceOf(set, key, shortcode)?.digits), ...styled.style };
  if (digits === 'source' || digits === undefined && isPStyle(format.style)) delete format.digits;
  else if (digits !== undefined) format.digits = Number(digits);
  return displayValue(value, format);
}

function displayValue(value: Value, format: ValueFormat): { text?: string; warning?: string } {
  if (value.kind === 'missing') return {};
  if (value.kind === 'string') return { text: value.text };
  const shown = format.style || format.sig !== undefined ? styledNumber(value, format)
    : value.excel ? excelNumberText(value.text, value.excel, format)
    : { text: formattedNumber(value.text, format) };
  if (shown.text === undefined) return shown;
  // A number not zero that its digits round to zero, as 2.6e-20 to 0.00,
  // which shows, with a warning: it reads as none
  const source = value.excel ? String(value.excel.raw) : value.text;
  if (!shown.warning && format.digits !== undefined && !isPStyle(format.style)
    && !/[1-9]/.test(shown.text) && /[1-9]/.test(source.replace(/[eE].*$/, ''))) {
    return { text: finishedNumber(shown.text, format), warning: '`' + value.text + '` rounds to ' + shown.text + ' with ' + format.digits + (format.digits === 1 ? ' digit' : ' digits') + '. Add style=sci, or style=p for a p-value, to show it.' };
  }
  // A number written with an exponent, as R writes a tiny p-value, which no
  // manuscript shows, unless its format is scientific
  if (!shown.warning && /\d[eE][+-]?\d/.test(shown.text) && value.excel?.kind !== 'scientific') {
    return { text: finishedNumber(shown.text, format), warning: '`' + shown.text + '` is in scientific notation. Add digits=, or style=p for a p-value, to write it as a decimal.' };
  }
  return { ...shown, text: finishedNumber(shown.text, format) };
}

/**
 * A number in a style (see NumberStyle), from its full value, a
 * workbook's or a data set's as well as a text file's: a p-value to
 * `digits`, 3 if none, as `0.035`, `< 0.001` below the smallest those
 * show and `> 0.999` where it rounds to 1, never `0.000`; a percent, times
 * 100, to `digits` if set, with %; or to `sig` significant digits.
 */
function styledNumber(value: Extract<Value, { kind: 'number' }>, format: ValueFormat): { text?: string; warning?: string } {
  // Excel and Stata numbers round as Excel does, a text file's as set
  const halfEven = format.rounding === 'half-even' && !value.excel;
  const marks: ValueFormat = { decimalMark: format.decimalMark, grouping: format.grouping };
  const source = value.excel ? String(value.excel.raw) : value.text;
  if (format.style === 'sci') return { text: scientific(source, format, marks, halfEven) };
  if (isPStyle(format.style)) {
    // Compared as the decimal written, not as a binary number, so
    // 1.00000000000000001 is past 1 and 0.00099999999999999999 below 0.001
    const plain = plainDecimal(source);
    const [integer, fraction = ''] = (plain ?? '').split('.');
    if (plain === undefined || plain.startsWith('-') || integer !== '0' && !(integer === '1' && /^0*$/.test(fraction))) {
      return { warning: '`' + value.text + '` isn\'t a p-value, from 0 to 1, so it shows its shortcode.' };
    }
    // gtsummary: as gtsummary::style_pvalue(digits = 2), rounding half up as
    // its round5 does: < 0.001; three digits until it rounds to 0.10 at two;
    // two to 0.99; > 0.99 past it
    if (format.style === 'gtsummary') {
      const digitsOf = (text: string) => text.split('.')[1] ?? '';
      const below = (bound: string) => integer === '0' && fraction.padEnd(digitsOf(bound).length, '0').slice(0, digitsOf(bound).length) < digitsOf(bound);
      if (below('0.001')) return { text: '< ' + formattedNumber('0.001', marks) };
      if (integer !== '0' || fraction.padEnd(3, '0') > '99' && !/^990*$/.test(fraction)) return { text: '> ' + formattedNumber('0.99', marks) };
      const two = roundedNumber(plain, 2, false);
      return { text: formattedNumber(roundedNumber(plain, two >= '0.10' ? 2 : 3, false), marks) };
    }
    // p2: three digits below 0.01, where 0.001 is the smallest it shows,
    // and two at or above it, a 0.00995 that rounds to 0.010 written 0.01
    const nejm = format.style === 'p2';
    const below = integer === '0' && /^0$|^00/.test(fraction.padEnd(2, '0'));
    const three = nejm && below && roundedNumber(plain, 3, halfEven) !== '0.010';
    const digits = nejm ? (three ? 3 : 2) : Math.max(1, format.digits ?? 3);
    const smallest = nejm ? '0.001' : '0.' + '0'.repeat(digits - 1) + '1';
    if (integer === '0' && /^0*$/.test(fraction.slice(0, smallest.length - 2))) return { text: '< ' + formattedNumber(smallest, marks) };
    const rounded = roundedNumber(plain, digits, halfEven);
    if (!rounded.startsWith('0')) return { text: '> ' + formattedNumber('0.' + '9'.repeat(digits), marks) };
    return { text: formattedNumber(rounded, marks) };
  }
  const percent = format.style === 'percent';
  let plain = plainDecimal(source, percent ? 2 : 0);
  if (plain === undefined) return { text: value.text };
  if (format.sig !== undefined) plain = significant(plain, format.sig, halfEven);
  else if (format.digits !== undefined) plain = roundedNumber(plain, format.digits, halfEven);
  return { text: formattedNumber(plain, marks) + (percent ? '%' : '') };
}

/** Superscript digits and minus, for an exponent */
const SUPERSCRIPT: Record<string, string> = { '-': '\u207b', 0: '\u2070', 1: '\u00b9', 2: '\u00b2', 3: '\u00b3', 4: '\u2074', 5: '\u2075', 6: '\u2076', 7: '\u2077', 8: '\u2078', 9: '\u2079' };

/** A number, its text `source`, in scientific notation, as 2.6 × 10⁻²⁰:
 *  its mantissa to `sig` significant digits or `digits` decimals, or as
 *  written, from 1 to under 10, and 0 as 0 */
function scientific(source: string, format: ValueFormat, marks: ValueFormat, halfEven: boolean): string {
  const plain = plainDecimal(source);
  if (plain === undefined) return source;
  if (!/[1-9]/.test(plain)) return '0';
  let exponent = -decimalsForSig(plain, 1);
  const round = (mantissa: string) => format.sig !== undefined ? significant(mantissa, format.sig, halfEven)
    : format.digits !== undefined ? roundedNumber(mantissa, format.digits, halfEven) : mantissa;
  // From the text as written, whose own exponent keeps the shift within
  // plainDecimal's, as 0.1e-400's
  const shifted = (by: number) => plainDecimal(source, by);
  const first = shifted(-exponent);
  if (first === undefined) return source;
  let mantissa = round(first);
  // Rounded up to 10, as 9.96 to 9.96 × 10⁰ to 1 decimal: 1.0 × 10¹
  if (/^-?10(?:\.|$)/.test(mantissa)) {
    exponent++;
    // The shifted mantissa by one place more, always within range
    mantissa = round(plainDecimal(first, -1)!);
  }
  return formattedNumber(mantissa, marks) + ' \u00d7 10' + String(exponent).split('').map(c => SUPERSCRIPT[c]).join('');
}

/** `plain`, a plain decimal, to `sig` significant digits: 0.012345 to 3 is
 *  0.0123, 9.99 to 2 is 10, and 12345 to 2 is 12000 */
function significant(plain: string, sig: number, halfEven: boolean): string {
  const decimals = decimalsForSig(plain, sig);
  if (decimals < 0) {
    // The integer's first digits rounded, then zeros, by text, as a shift
    // of more than plainDecimal's 400 places would refuse, as 10e400
    const negative = plain.startsWith('-');
    const [integer, fraction = ''] = plain.replace('-', '').split('.');
    const keep = integer.length + decimals;
    // Its fraction too, which decides a half-even tie, as 125.1 to 2 is 130
    const rounded = roundedNumber((negative ? '-' : '') + integer.slice(0, keep) + '.' + integer.slice(keep) + fraction, 0, halfEven);
    return rounded === '0' || rounded === '-0' ? rounded : rounded + '0'.repeat(-decimals);
  }
  const rounded = roundedNumber(plain, decimals, halfEven);
  // Rounding up a digit, as 9.99 to 10.0, gives one digit too many
  const count = rounded.replace(/[-.]/g, '').replace(/^0+/, '').length;
  return count > sig && decimals > 0 ? roundedNumber(plain, decimals - 1, halfEven) : rounded;
}

/** A workbook's number, `shown` as Excel shows it, with `format` applied:
 *  as shown where it sets nothing, and otherwise written again from its
 *  value in its number format (see excelText), so `41.2%` to 2 digits is
 *  `41.24%`, and `Fig.12` in "Fig."0 keeps its point, but as shown, with a
 *  warning, where its format can't show digits, as a fraction's */
function excelNumberText(shown: string, excel: ExcelNumber, format: ValueFormat): { text: string; warning?: string } {
  if (format.digits === undefined && format.decimalMark === undefined && format.grouping === undefined) return { text: shown };
  // Stata's digits with other marks, as 1234.0145, held as 1234.01449...,
  // shows 1234.014, which Excel's rounding of its decimals would make .015
  if (excel.stata && format.digits === undefined && !/e/i.test(shown)) {
    // Stata's comma groups become periods where the mark is a comma, as
    // excelText regroups a workbook's
    const grouping = format.grouping ?? (shown.includes(',') ? (format.decimalMark === ',' ? '.' : ',') : undefined);
    if (grouping && grouping === (format.decimalMark ?? '.')) return { text: shown, warning: 'Its grouping would be the decimal mark, so it shows as Stata shows it.' };
    return { text: formattedNumber(shown.replace(/,/g, '').replace(/^(-?)\./, (_, sign: string) => sign + '0.'), { decimalMark: format.decimalMark, grouping }) };
  }
  const text = xlsxParser().excelText(excel.raw, excel.sourceFormat, { digits: format.digits, decimalMark: format.decimalMark, grouping: format.grouping });
  return text === undefined ? { text: shown, warning: 'Its number format can\'t show it so, as a fraction can\'t show digits, or its grouping would be the decimal mark, so it shows as Excel shows it.' } : { text };
}


/**
 * A number's text as JSON writes one, `text`, rounded half up, away from
 * zero, to `digits` decimals, or padded with zeros to them, without an
 * exponent: `1.234` to 2 is `1.23`, `1e-5` to 2 is `0.00`, `-0.004` to 2
 * is `0.00`. JSON's `.` is always the decimal mark, so this doesn't guess
 * as a table cell's number does. The text if it isn't a JSON number.
 */
export function roundedNumber(text: string, digits: number, halfEven = false): string {
  // `.497`, as Stata writes a number below 1, too
  const match = /^(-?)(\d+|(?=\.\d))(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return text;
  const [, sign, integerPart, fractionPart = '', exponentPart = '0'] = match;
  const exponent = Number(exponentPart);
  // The digits without a point, and where the point goes in them
  let digitsText = integerPart + fractionPart;
  let point = integerPart.length + exponent;
  // An exponent past the number's few hundred characters isn't one to show
  if (Math.abs(exponent) > 400) return text;
  if (point < 0) { digitsText = '0'.repeat(-point) + digitsText; point = 0; }
  if (point > digitsText.length) digitsText = digitsText.padEnd(point, '0');
  let integer = digitsText.slice(0, point) || '0';
  let fraction = digitsText.slice(point);
  if (fraction.length > digits) {
    // A tie, exactly 5 past the digits kept, goes to an even digit half-even
    const tie = fraction[digits] === '5' && /^0*$/.test(fraction.slice(digits + 1));
    const last = (integer + fraction.slice(0, digits)).slice(-1);
    const up = tie && halfEven ? Number(last) % 2 === 1 : fraction.charCodeAt(digits) >= 53; // '5'
    const kept = BigInt(integer + fraction.slice(0, digits)) + (up ? 1n : 0n);
    const all = kept.toString().padStart(integer.length + digits, '0');
    integer = all.slice(0, all.length - digits) || '0';
    fraction = all.slice(all.length - digits);
  } else {
    fraction = fraction.padEnd(digits, '0');
  }
  integer = integer.replace(/^0+(?=\d)/, '');
  const zero = /^0*$/.test(integer + fraction);
  return (sign && !zero ? '-' : '') + integer + (digits > 0 ? '.' + fraction : '');
}

/** A cell's or a plain scalar's value: a number where its text is one as
 *  JSON writes it, or as Stata writes one below 1, as `.497` or `-.25`,
 *  missing where it's empty, and otherwise its text */
function plainValue(text: string): Value {
  if (!text) return { kind: 'missing' };
  return JSON_NUMBER_RE.test(text) || /^-?\.\d+(?:[eE][+-]?\d+)?$/.test(text) ? { kind: 'number', text } : { kind: 'string', text };
}

/** A table's cell: the text it shows, which names a column or a row, and
 *  its value */
interface TableCell { text: string; field: Field }

/** A table's row: the line it starts on, from 0, or -1 in a workbook, and
 *  its cells by column, from 0 */
interface TableRow { line: number; cells: Map<number, TableCell> }

/** header-row=none: a table whose every row is a row of values, its
 *  columns named as a column with no name is (see tableEntries) */
const NO_HEADER = -2;

/** The most values one table gives by row and column, past which the rest
 *  aren't read, with a warning */
export const MAX_TABLE_VALUES = 1_000_000;

/** A column's letters, as Excel writes them, from 0: A, B, ..., Z, AA */
export function columnLetters(column: number): string {
  let letters = '';
  for (let c = column + 1; c > 0; c = Math.floor((c - 1) / 26)) letters = String.fromCharCode(65 + (c - 1) % 26) + letters;
  return letters;
}

function columnIndex(letters: string): number {
  let c = 0;
  for (const letter of letters) c = c * 26 + letter.charCodeAt(0) - 64;
  return c - 1;
}

// Row labels often have a blank heading, as R writes them. An interval
// heading in the same place can name the limits themselves.
function labelsRows(heading: string): boolean {
  return !fieldName(keyName(heading)).interval && !/\b(?:bounds|limits)\b/i.test(heading);
}

/**
 * A table's values by row and column, from its rows by number, from 0: the
 * row `headerRow`, or its first past any title (see detectedHeader), names
 * the columns, and each row after it
 * gives its cells as `key.column`, its key the text of its cell in column
 * `keyColumn`. With one other column, the row's key alone gives its value
 * too, as a `name,value` table gives `n`. A row with no key is skipped, as
 * are the rows above the header. A column with no name is named by
 * `blankName`. Without `keyColumn`, it's the first column with something
 * in it in the header or a row below it, as a title above the header can
 * start left of the table. `sheet`, a workbook's sheet's name, makes each value's
 * cell, as `Results!B2`. Each value costs one of `budget`, past which the
 * rest aren't read, with `over` set.
 */
function tableEntries(rows: Map<number, TableRow>, headerRow: number | undefined, keyColumn: number | undefined, blankName: (column: number) => string,
  budget: { left: number; over: boolean; headers?: HeaderName[] }, sheet?: string): [string, ValueTree][] {
  if (headerRow === NO_HEADER) {
    // A row of names above the first, each column's as a nameless one's
    const names = new Map<number, TableCell>();
    for (const row of rows.values()) for (const c of row.cells.keys()) if (!names.has(c)) names.set(c, { text: '', field: { value: { kind: 'missing' }, line: -1 } });
    rows = new Map(rows).set(NO_HEADER, { line: -1, cells: names });
  }
  const numbers = [...rows.keys()].sort((a, b) => a - b);
  const header = headerRow ?? detectedHeader(rows, numbers);
  const names = rows.get(header)?.cells;
  if (!names) return [];
  if (keyColumn === undefined) {
    keyColumn = Infinity;
    for (const r of numbers) if (r >= header) for (const c of rows.get(r)!.cells.keys()) keyColumn = Math.min(keyColumn, c);
  }
  const text = (r: number, c: number) => rows.get(r)?.cells.get(c)?.text.trim() ?? '';
  const place = (r: number, c: number) => ({ line: rows.get(r)!.line, cell: sheet === undefined ? undefined : sheetCell(sheet, r, c) });
  const prefix = sheet === undefined ? '' : keyName(sheet) + '.';
  const leaf = (r: number, c: number): Extract<ValueTree, { kind: 'leaf' }> => ({
    kind: 'leaf', address: prefix + columnLetters(c) + (r + 1), ...place(r, c), ...(rows.get(r)!.cells.get(c)?.field ?? { value: { kind: 'missing' } }),
  });
  const columns = [...names.keys()].filter(c => c > keyColumn).sort((a, b) => a - b);
  const originalLast = columns.at(-1) ?? keyColumn;
  let last = originalLast;
  const entries: [string, ValueTree][] = [];
  // putexcel may split equation and variable across two header rows.
  // A repeated equation distinguishes this from esttab's model numbers.
  const headers = columns.map(c => text(header, c)).filter(Boolean);
  const stats = numbers.filter(r => r > header && text(r, keyColumn));
  // The names a row found to be the header gives, which a key meant as a
  // row's may be, as a key,value file with no header row's first
  if (headerRow === undefined && budget.headers) {
    // A key,value file's first line, one column of values beside the keys
    // with a number in it, not a wide table's years
    const data = columns.length === 1 && plainValue(text(header, columns[0])).kind === 'number';
    const row = stats.length ? keyName(text(stats[0], keyColumn)) : undefined;
    for (const c of names.keys()) {
      const name = text(header, c);
      // The column of the rows' keys, whose cells are keys, not values
      if (name) budget.headers.push({ name: keyName(name), data, ...(row ? { row } : {}), ...(c === keyColumn ? { keys: true as const } : {}) });
    }
  }
  const stata = /^(b|se|z|t|pvalue|ll|ul|df|crit|eform)$/i;
  const twoLevels = new Set(headers).size < headers.length && !text(header + 1, keyColumn)
    && columns.every(c => text(header + 1, c)) && stats.length > 0 && stats.every(r => stata.test(text(r, keyColumn)));
  const colon = headers.length > 0 && headers.every(name => name.includes(':'));
  const start = twoLevels ? header + 1 : header;
  const transpose = stats.some(r => {
    const key = text(r, keyColumn);
    return stata.test(key) || isEstimateName(key);
  });
  // Stata's last interval heading can span two cells, the second
  // completely absent from a sparse worksheet.
  const spans = (c: number) => {
    const name = fieldName(keyName(text(start, c)));
    return name.interval || name.words.at(-1) === 'conf';
  };
  // Empty CSV cells are present even when a whole column is blank.
  // Scan the populated cells once, even on a wide, sparse sheet.
  let populated: Set<number> | undefined;
  const hasData = (column: number) => {
    if (!populated) {
      populated = new Set();
      for (const r of stats) for (const [c, cell] of rows.get(r)!.cells) {
        if (cell.text.trim()) populated.add(c);
      }
    }
    return populated.has(column);
  };
  if (last > keyColumn && spans(last) && hasData(last + 1)) last++;
  // A spanning header assigns both roles to whole columns, even on
  // rows with an absent or unreadable partner. Keep the role on the
  // cell so aliases, addresses and row shorthands agree.
  const span = new Map<number, 'lo' | 'hi'>();
  const named: { c: number; name: string; variable: string; equation?: string; blank: boolean }[] = [];
  const counts = new Map<string, number>();
  for (let c = keyColumn + 1; c <= last; c++) {
    const raw = text(start, c);
    if (c > keyColumn + 1 && !span.has(c - 1) && spans(c - 1)
        && (!raw || fieldName(keyName(raw)).words.join(' ') === 'interval') && hasData(c)) {
      span.set(c - 1, 'lo');
      span.set(c, 'hi');
    }
    const blank = !raw && span.has(c);
    const name = raw || (blank ? '_' + columnLetters(c) : blankName(c));
    const equation = twoLevels ? text(header, c) : colon && raw ? name.split(':')[0] : undefined;
    const variable = !twoLevels && colon && raw ? name.slice(name.indexOf(':') + 1) : name;
    const safe = keyName(variable);
    counts.set(safe, (counts.get(safe) ?? 0) + 1);
    named.push({ c, name, variable, equation, blank });
  }
  // Keep blank-key continuations in order, including standard errors.
  // Share these between address and key lookups. A gap ends the run.
  const previous = new Map<number, Field>();
  const labelled = labelsRows(text(start, keyColumn));
  let lastRow = -1;
  for (const r of numbers) {
    if (lastRow !== r - 1 || text(r, keyColumn)) previous.clear();
    lastRow = r;
    for (const [c, cell] of rows.get(r)!.cells) {
      if (r > start && span.has(c)) cell.field.span = span.get(c);
      const heading = r > start && text(start, c);
      if (heading) cell.field.heading = heading;
      if (r > start && c === keyColumn && labelled) cell.field.rowLabel = true;
      const above = previous.get(c);
      if (above) above.below = cell.field;
      previous.set(c, cell.field);
    }
  }

  // Preserve the original header names and one-column shorthand. The
  // second header and spanned blank names add aliases only in free slots.
  const original = named.map(({ c }) => text(header, c) || blankName(c));
  const taken = new Set(original.slice(0, originalLast - keyColumn).map(keyName));
  const byColumn = new Map<number, [string, ValueTree][]>();
  // modelsummary writes the statistics down each model's column, its key
  // column the part, as estimates, which repeats by design, as do its
  // terms' rows below: of each, the first is kept, as it always was
  const part = keyColumn + (text(header, keyColumn) ? 0 : 1);
  const modelsummary = ['part', 'term', 'statistic'].every((label, i) => text(header, part + i) === label);
  for (const r of stats) {
    const key = text(r, keyColumn);
    const cells: [string, ValueTree][] = [];
    const seen = new Set<string>();
    for (const { c, name, blank } of named) {
      if (c <= originalLast) {
        if (budget.left === 0) { budget.over = true; break; }
        budget.left--;
      } else if (!text(r, c)) continue;
      const item = leaf(r, c);
      if (c <= originalLast) {
        const name = original[c - keyColumn - 1];
        const repeated = modelsummary ? 'layout' as const : seen.has(keyName(name)) ? 'column' as const : undefined;
        cells.push([name, repeated ? { ...item, repeated } : item]);
        seen.add(keyName(name));
      }
      if ((blank || twoLevels) && !taken.has(keyName(name))) cells.push([name, { ...item, alias: 'format' }]);
      if (transpose) {
        const column = byColumn.get(c) ?? [];
        column.push([key, item]);
        byColumn.set(c, column);
      }
    }
    if (originalLast === keyColumn + 1 && cells.length) entries.push([key, cells[0][1]]);
    entries.push([key, { kind: 'object', entries: cells, ...place(r, keyColumn), ...(modelsummary ? { repeated: true } : {}) }]);
    if (budget.over) break;
  }
  // Virtual rows share the leaves. They add no ordinary value keys.
  for (const { c, variable, equation } of named) {
    const column = byColumn.get(c);
    if (!column) continue;
    const row: ValueTree = { kind: 'object', entries: column, column: true, ...place(start, c) };
    if (counts.get(keyName(variable)) === 1) entries.push([variable, row]);
    if (equation) entries.push([keyName(equation) + '.' + keyName(variable), row]);
  }
  if (modelsummary) {
    let extraLeft = MAX_TABLE_VALUES;
    const modelCell = (r: number, c: number) => ({ ...leaf(r, c), alias: 'model' as const });
    const terms = new Map<string, number[]>();
    for (const r of numbers) {
      if (r <= header) continue;
      const term = text(r, part + 1);
      if (!term) continue;
      if (text(r, part) === 'estimates') {
        const group = terms.get(term) ?? [];
        group.push(r);
        terms.set(term, group);
      } else if (text(r, part) === 'gof') {
        const cells: [string, ValueTree][] = [];
        for (let c = part + 3; c <= originalLast; c++) {
          if (extraLeft-- <= 0) { budget.over = true; return entries; }
          cells.push([text(header, c), modelCell(r, c)]);
        }
        if (cells.length === 1) entries.push([term, cells[0][1]]);
        entries.push([term, { kind: 'object', entries: cells, ...place(r, part + 1), repeated: true }]);
      }
    }
    for (const [term, group] of terms) {
      const models: [string, ValueTree][] = [];
      for (let c = part + 3; c <= originalLast; c++) {
        const stats: [string, ValueTree][] = [];
        const model = text(header, c);
        for (const r of group) {
          if (extraLeft-- <= 0) { budget.over = true; return entries; }
          const stat = text(r, part + 2);
          const item = modelCell(r, c);
          // Only here does (0.030) mean 0.030.
          const parens = /^\((.*)\)$/.exec(text(r, c));
          if (parens && item.value.kind === 'string' && !item.date) {
            const inner = plainValue(parens[1]);
            if (numberPart(inner)) item.value = inner;
          }
          stats.push([stat, { ...item, alias: 'format' }]);
          if (stat === 'estimate') models.push([model, item]);
        }
        const row: ValueTree = { kind: 'object', entries: stats, ...place(group[0], c), repeated: true };
        models.push([model, row]);
        if (originalLast === part + 3) for (const [, entry] of models) entries.push([term, entry]);
      }
      entries.push([term, { kind: 'object', entries: models, ...place(group[0], part + 1), repeated: true }]);
    }
  }
  return entries;
}

/**
 * The row that names a table's columns where header-row= doesn't say, from
 * its rows by number, `numbers` sorted: the first past any title above it.
 * A title is a row with one cell with something in it, in the table's
 * first column or left of it, as `Table 2: Results`, and no cell right of
 * it, with a wider row below; a blank row of no more than one cell is
 * passed over too. Neither names a value column, so passing it over loses
 * no key. A row with cells after its one, even blank, as Excel saves
 * `Table 1,,` to CSV, can't be told from a header that names its value
 * columns by number, as `name,` or `,` does, so it's the header. A header
 * with its key column's name blank, as R's write.csv() gives `"","x"`, has
 * its one name right of the first column, so it isn't a title. Where no
 * row is wider than one cell, it's the first row.
 */
function detectedHeader(rows: Map<number, TableRow>, numbers: number[]): number {
  // Whether a row has two cells with something in them, in it or a row below
  const wideBelow: boolean[] = [];
  // The first column with something in it, in each row and the rows below
  const leftBelow: number[] = [];
  const filled = numbers.map(r => [...rows.get(r)!.cells].filter(([, cell]) => cell.text.trim() !== '').map(([c]) => c));
  for (let i = numbers.length - 1, left = Infinity, wide = false; i >= 0; i--) {
    for (const c of filled[i]) left = Math.min(left, c);
    wide ||= filled[i].length > 1;
    leftBelow[i] = left;
    wideBelow[i] = wide;
  }
  for (let i = 0; i < numbers.length && wideBelow[i]; i++) {
    const cells = rows.get(numbers[i])!.cells;
    if (filled[i].length === 0 && cells.size <= 1) continue;
    if (filled[i].length === 1 && filled[i][0] <= leftBelow[i] && cells.size === 1) continue;
    return numbers[i];
  }
  return numbers[0];
}

/**
 * The row that names a CSV's columns where header-row= doesn't say, as
 * detectedHeader finds it, from a grid whose rows' cells run from its
 * first column with none missing, as a CSV's do: the first row of two
 * cells or more, where a row has two with something in them, else the
 * first. A row of one cell, as a title or a blank line, is passed over,
 * as its one cell is in the first column, left of every other.
 */
function foundHeader(grid: TableGrid): number {
  let first = -1;
  for (let r = 0; r < grid.length; r++) {
    const width = grid.width(r);
    if (width < 2) continue;
    if (first < 0) first = r;
    let filled = 0;
    for (let c = 0; c < width && filled < 2; c++) if (grid.text(r, c)?.trim()) filled++;
    if (filled === 2) return first;
  }
  return 0;
}

/** A workbook cell's place, as Excel writes it in a formula: `Results!B2`,
 *  the sheet's name in quotes where it isn't letters, digits and _ */
function sheetCell(sheet: string, r: number, c: number): string {
  const name = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : "'" + sheet.replace(/'/g, "''") + "'";
  return name + '!' + columnLetters(c) + (r + 1);
}

/**
 * The values of a CSV or TSV text, of delimiter `delimiter` (see
 * tableEntries): the row `headerRow`, from 0, or the first past any title, names the
 * fields and the first column holds each row's key, so each other cell
 * gives `key.field`, as broom::tidy() output gives `age.estimate`. Its
 * cells by address too, as `B2`. A cell's line is its row's first,
 * counted from 0, past the line ends inside quoted cells of the rows
 * before it.
 */
/**
 * A Map whose entries are found as they're asked for, from `find`, and
 * listed from `list`, so a large table's values need no object each until
 * a shortcode, completion or check asks for one. What's set on it, as no
 * reader of a table does, is kept beside them and found first.
 */
export class LazyMap<V> extends Map<string, V> {
  private readonly own = new Map<string, V>();
  /** `holds`, where it's given, tells whether `find` would find a key
   *  without making its entry, which has() asks; `spelled`, the key, as
   *  it's written, of a key lowercased, as cellKeyOf looks a cell up,
   *  where it isn't the key in capitals, as a table's address is */
  constructor(private readonly find: (key: string) => V | undefined, private readonly list: () => Iterable<string>, private readonly holds?: (key: string) => boolean,
    private readonly spelled?: (lower: string) => string | undefined) {
    super();
  }
  /** A key as it's written, from the key lowercased, as `B2` from `b2` */
  ownKey(lower: string): string | undefined { return this.spelled ? this.spelled(lower) : lower.toUpperCase(); }
  override get(key: string): V | undefined { return this.own.get(key) ?? this.find(key); }
  override has(key: string): boolean { return this.own.has(key) || (this.holds ? this.holds(key) : this.find(key) !== undefined); }
  override set(key: string, value: V): this { this.own.set(key, value); return this; }
  override delete(key: string): boolean { return this.own.delete(key); }
  override get size(): number {
    let n = 0;
    for (const keys = this.keys(); !keys.next().done;) n++;
    return n;
  }
  override *keys(): MapIterator<string> {
    yield* this.own.keys();
    for (const key of this.list()) if (!this.own.has(key)) yield key;
  }
  override *values(): MapIterator<V> { for (const key of this.keys()) yield this.get(key)!; }
  override *entries(): MapIterator<[string, V]> { for (const key of this.keys()) yield [key, this.get(key)!]; }
  override [Symbol.iterator](): MapIterator<[string, V]> { return this.entries(); }
  override forEach(callback: (value: V, key: string, map: Map<string, V>) => void): void {
    for (const [key, value] of this.entries()) callback(value, key, this);
  }
}

/** A file's values set one by one, as a JSON file's are, kept as a layer
 *  in its place among the lazy files' (see layered) */
interface SetLayer<V> extends Layer<V> { map: Map<string, V> }

/**
 * The view layered() gives: what's set on it goes into a layer after the
 * files read so far, so its keys are listed in the files' order, as a
 * Map's would be, while a value set is found before a lazy file's, as a
 * Map's set replaces what it had.
 */
class LayeredMap<V> extends LazyMap<V> {
  private readonly sets: Map<string, V>[];
  constructor(private readonly layers: Layer<V>[]) {
    const sets: Map<string, V>[] = [];
    super(key => {
      for (const map of sets) {
        const value = map.get(key);
        if (value !== undefined) return value;
      }
      for (const layer of layers) {
        if ('map' in layer) continue;
        const value = layer.find(key);
        if (value !== undefined) return value;
      }
      return undefined;
    }, function* () {
      const seen = new Set<string>();
      for (const [i, layer] of layers.entries()) {
        for (const key of layer.list()) {
          // Each layer lists every key it has, so one listed before is one an
          // earlier layer has, told without a look in each, as 200 files'
          // completions took 7 seconds by; none is told after the last's
          if (i > 0 && seen.has(key)) continue;
          if (i < layers.length - 1) seen.add(key);
          yield key;
        }
      }
    }, key => {
      for (const map of sets) if (map.has(key)) return true;
      for (const layer of layers) if (!('map' in layer) && layerHas(layer, key)) return true;
      return false;
    });
    this.sets = sets;
  }
  override set(key: string, value: V): this {
    const had = this.sets.find(map => map.has(key));
    if (had) { had.set(key, value); return this; }
    let last = this.layers.at(-1) as SetLayer<V> | undefined;
    if (!last || !('map' in last)) {
      const map = new Map<string, V>();
      last = { map, find: key => map.get(key), list: () => map.keys() };
      this.layers.push(last);
      this.sets.push(map);
    }
    last.map.set(key, value);
    return this;
  }
  override delete(key: string): boolean {
    let deleted = false;
    for (const map of this.sets) deleted = map.delete(key) || deleted;
    return deleted;
  }
  /** A key's entry as get() gives it, but a lazy layer's made for one
   *  look and not kept, where the layer can make it so */
  peek(key: string): V | undefined {
    for (const map of this.sets) {
      const value = map.get(key);
      if (value !== undefined) return value;
    }
    for (const layer of this.layers) {
      if ('map' in layer) continue;
      const value = layer.peek ? layer.peek(key) : layer.find(key);
      if (value !== undefined) return value;
    }
    return undefined;
  }
}

/** Whether plain tables, JSON files and plain YAML files are read lazily,
 *  as they are but in a test that checks the lazy readers against the
 *  eager ones (see readTablesEagerly) */
let lazyTables = true;

/** For a test: read every table, JSON file and YAML file eagerly, as
 *  tableEntries and flattenTree do, or not */
export function readTablesEagerly(eager: boolean): void {
  lazyTables = !eager;
}

/**
 * Why a values file the lazy readers would read is read eagerly, its every
 * value made as tableEntries or flattenTree makes it, at about 1.5 KB a
 * cell, where R's own reader takes about a tenth of that:
 *
 * - `table-modelsummary`: a table of modelsummary's layout, its header
 *   part, term and statistic, of a workbook, or two of whose terms may give
 *   one key, as `x` and `x._1_` (see withTerms).
 * - `table-keys-collide`: two of its cells give one key, one of them a
 *   format alias's, as row `a` and column `x._C` and row `a.x` and the
 *   alias `_C` of a nameless interval bound's column C do, whose value
 *   the eager reader passes over silently for the other's, before it or
 *   after: a heading no writer names so (see lazyTable for the others,
 *   read lazily).
 * - `names-meet`: many of one object's members have one name, each an
 *   object some of whose names are given twice, so each such key is looked
 *   for in all of them (see KeysTwice for the rest, read lazily).
 * - `yaml-…`: a YAML text outside the subset plainYamlTape reads (see
 *   YamlNotPlain), which the `yaml` package reads.
 *
 * A workbook's sheet is read eagerly for a table's reason too.
 */
export type EagerReason = 'table-modelsummary' | 'table-keys-collide' | 'names-meet'
  | `yaml-${YamlNotPlain}`;

/** A test's record of each eager read and its reason, or none */
let eagerReads: ((reason: EagerReason) => void) | undefined;

/** For a test: be told of each values file read eagerly, and why, where
 *  the lazy readers are on (see readTablesEagerly), or no longer */
export function onEagerRead(record: ((reason: EagerReason) => void) | undefined): void {
  eagerReads = record;
}

/** A values file read eagerly, for `reason` */
function readEagerly(reason: EagerReason): void {
  if (lazyTables) eagerReads?.(reason);
}

/** A table, JSON file or YAML file read lazily (see lazyTable and
 *  lazyValues): its rows' fields' names, for a values file line's defaults */
export interface LazyTable {
  columns: Set<string>;
  /** A row's fields, made for one comparison and not kept, of which only
   *  their values are read, where the reader can make them so: of `only`'s
   *  names, where it's given, and maybe others */
  peekRow?(key: string, only?: ReadonlySet<string>): ValueRow | undefined;
  /** A value's key's value, made for one comparison and not kept */
  peekValue?(key: string): Value | undefined;
  /** Whether a key is a format alias's, as `x1._E` of an interval's
   *  nameless second column (see tableEntries), which a document's values
   *  don't list, though entry() finds it, told without making its value */
  alias?(key: string): boolean;
  /** Its values' keys but its format aliases', in its order, where it has
   *  any */
  valueKeys?(): Iterable<string>;
  /** Its modelsummary terms' own values, `age._1_`, by their keys, which are
   *  a set's only where no file gives them otherwise */
  models?: Map<string, FlatField>;
  /** Those keys, but those of a column or member whose name `may` tells
   *  none that's looked for ends in */
  keysEnding?(may: (name: string) => boolean): Iterable<string>;
  /** The last parts, past a last dot, of the names its values' keys, or a
   *  row's fields, end in, but a list's places; or undefined where any may
   *  be one, as a one-column table's rows' keys, or they're too many (see
   *  EndingsGiven) */
  endings?(): Set<string> | undefined;
  /** A table's columns' names, where none of its rows' keys has a dot,
   *  and whether it has one column, so each of its values' keys is a
   *  row's key, the key's first dot and a column's name, or, of one
   *  column, a row's key alone (see keysApart) */
  split?: { columns: Set<string>; single: boolean };
  /** The first part, to its first dot, of each of its keys, from which a
   *  later file's keys are found to be none of its, as a prefix= gives,
   *  without the keys themselves */
  tops(): Iterable<string>;
  /** Whether one of its keys' first parts is `top`, told without listing
   *  them, as a table's rows' keys are many, where the reader can tell;
   *  `hash`, its keyHash, made once for the files it's looked for in */
  hasTop?(top: string, hash: number): boolean;
  /** A table's rows and columns */
  view?: TableView;
  /** A workbook's tables' (see TableSource), in its keys' order, by whose
   *  places in it its marks are kept, where no two give one key */
  sources?: TableSource[];
  /** Its keys as places, by which a file's keys are found beside
   *  another's (see Meeting), a table's made as it's first asked for (see
   *  keyTree), or null where it's none */
  tree?: TapeTree | TableTree | null;
  /** Numbers for its rows' keys (`rows`), or its values', kept by their
   *  cells' or nodes' places, none set yet */
  marks?(rows: boolean): KeyMarks;
}

/** A file's tables, each with its keys' whole prefix, where each has a view
 *  and a column past its keys' (see TableFiles), else undefined */
function tableSources(lazy: LazyTable | undefined, prefix: string): TableSource[] | undefined {
  const sources = lazy?.sources ?? (lazy?.view && [{ prefix: '', view: lazy.view }]);
  if (!sources?.every(({ view }) => view.names.length)) return undefined;
  return sources.map(source => ({ prefix: prefix + source.prefix, view: source.view }));
}

/** A file's keys as places (see KeyTree), or undefined where it has none:
 *  a file read eagerly, or a table two of whose cells or rows may give one
 *  key (see treeOf), or a workbook two of whose tables do */
function keyTree(lazy: LazyTable | undefined): TapeTree | TableTree | undefined {
  if (!lazy) return undefined;
  if (lazy.tree === undefined) {
    const sources = lazy.sources ?? (lazy.view && [{ prefix: '', view: lazy.view }]);
    lazy.tree = sources && treeOf(sources) || null;
  }
  return lazy.tree ?? undefined;
}

/** For a test: whether a file's keys are found beside another's by their
 *  places, not each by its key (see Meeting) */
export function hasPlaces(flat: FlatValues): boolean {
  return !!keyTree(flat.lazy);
}

/** A key's part to its first dot */
function firstPart(key: string): string {
  const dot = key.indexOf('.');
  return dot < 0 ? key : key.slice(0, dot);
}

/**
 * A plain table's values, read as tableEntries reads them, but found only
 * as they're asked for, from its cells, a CSV's kept as their places in
 * its text, a few bytes a cell (see csvGrid and LazyMap); or why not (see
 * EagerReason). A row names its columns, the grid's row `headerRow`, or,
 * where that's undefined, a CSV's first past any title (see foundHeader),
 * or none, of header-row=none, and each row after it has a key in its first
 * column. A Stata matrix's two header rows are read as one whose columns
 * have a format alias each, and modelsummary's layout by withTerms. The
 * rows above it give no keys, but their cells are cells, and a cell's
 * run of cells below it, as tableEntries' are, starts in any row. A heading given twice, as two models' side by side,
 * an interval's heading spanning its bounds' two columns, and headings
 * each an equation and a variable, as `eq:var`, are read as tableEntries
 * reads them, in a table read by column too as well, as one of its keys
 * names a statistic. A key with a dot is read so too, and where two of its
 * cells give one key, as row `a` and column `b.c` and row `a.b` and column
 * `c` do, the first kept and the other warned of, as a later row of
 * either's key, as a long table's `bp` and `bp.mean` given for each
 * participant, or a later column of either's heading, is, but where one
 * is a format alias's.
 */
/**
 * A table lazyTable reads, one of its rows its header: a CSV's cells, each
 * made from its text as it's asked for (see csvGrid), or a .dta file's
 * variables' names above its observations, each formatted only as it's
 * asked for (see dtaGrid)
 */
export interface TableGrid {
  /** Its rows, the header's and any above it included */
  length: number;
  /** A column's name where its header's cell is blank, as tableEntries
   *  names it */
  blankName(c: number): string;
  /** The widest row's width, so two cells never share a cache's place */
  stride: number;
  width(r: number): number;
  /** Whether the row has a cell of the column, told without its text */
  has(r: number, c: number): boolean;
  /** A cell's text, as a key or a column's name is read from, or
   *  undefined where the row has no such cell */
  text(r: number, c: number): string | undefined;
  /** A cell's number where its text is the number as String writes it,
   *  told without making the text, as a .dta file's integer ids are, else
   *  undefined */
  whole?(r: number, c: number): number | undefined;
  value(r: number, c: number): Value;
  line(r: number): number;
  /** Whether two rows' cells of a column give the same value, where the
   *  grid can tell without making either, else undefined */
  same?(a: number, b: number, c: number): boolean | undefined;
  /** A cell's number where its value is a number compared by it, its
   *  excel.raw, as a .dta file's, told without making the value (see
   *  sameCell) */
  number?(r: number, c: number): number | undefined;
  /** Its number where that's shown in General, as a sheet's most are, whose
   *  text is mostly told by it (see generalShows) */
  general?(r: number, c: number): number | undefined;
  /** Whether a cell's value is plainValue's of its text in `source`,
   *  trimmed, as written, as a CSV's cell with no quote and not Excel's
   *  ="..." (see sameCell) */
  plain?(r: number, c: number): boolean;
  /** A field's more, as a .dta cell's address and whether it's a date */
  extra?(r: number, c: number): { cell?: string; date?: boolean };
  /** The row whose cells are A1, B1 and on: a CSV's first, a .dta
   *  file's first observation */
  firstCellRow: number;
  /** Where its cells' texts are in one text, a CSV's, by which its rows'
   *  keys are found without a string each (see textRowKeys) */
  source?: Pick<CsvCells, 'source' | 'start' | 'end'>;
  /** A column's letters, as an interval's nameless bound's format alias
   *  is named, `_E`, where they aren't columnLetters(c)'s, as a sheet's
   *  table's that starts right of column A (see sheetGrid) */
  letters?(c: number): string;
  /** A sheet's address in its workbook, translated from the grid. */
  address?(r: number, c: number): string;
  /** Whether a row has no cell at all, as a sheet's blank row, which ends
   *  the runs of cells above it, as the eager reader's gap between rows does */
  gap?(r: number): boolean;
  /** The cell a row's place has, as the eager reader gives a row its key's
   *  cell, `place(r, 0)`, and a column's row its heading's, `place(top, c)`,
   *  as a sheet's `Results!A2`, where it has one; else a row's is its first
   *  field's */
  place?(r: number, c: number): string;
}

/**
 * A lazily read table's keyed rows and columns, where none of its rows'
 * keys has a dot (see LazyTable.split), by which a later file's values
 * and rows are compared with an earlier one's by row and column, without
 * a key or a value made for each (see sameCell)
 */
export interface TableView {
  grid: TableGrid;
  /** Each key's first row, in order */
  order: Int32Array;
  keys: RowKeys;
  key(r: number): string;
  /** A key's first row */
  row(key: string): number | undefined;
  /** Each column's key, by column from 1 */
  names: string[];
  /** A column's first column of its key, a heading given twice's later
   *  columns their first's */
  firstCol: number[];
  /** Its first column of each key, by the key */
  column: Map<string, number>;
  /** A row's fields, in order: each key's first column's, and each format
   *  alias's, whose keys the values don't list, and whether a row gives one,
   *  as one past the header's is only where there's something, and, where
   *  the table's cut short in a row, `ragged`, any other */
  fields: { name: string; c: number; alias: boolean }[];
  gives(r: number, c: number): boolean;
  ragged: boolean;
  single: boolean;
  /** Whether one of its rows' keys has a dot */
  dotted: boolean;
  /** Whether one of its keys' first parts is `top` (see LazyTable.hasTop) */
  hasTop(top: string): boolean;
  /** Its format aliases' columns, as a nameless interval bound's, by name */
  aliases: Map<string, number>;
  /** Its columns' rows' keys, where it's read by column too, none of whose
   *  rows the view gives */
  columnRows: Map<string, number>;
  /** Whether the table gives the key of a row's column, or, of column 0,
   *  the row's key alone, twice with different values, where it gives any
   *  so: its own conflicts' places (see TableRepeats) */
  conflictAt?(r: number, c: number): boolean;
  /** A cell's value, made for one comparison where it isn't kept */
  value(r: number, c: number): Value;
}

/** A CSV's cells, kept as their places in its text, as a TableGrid, each
 *  cell's text made as it's asked for: its `forced` cells, Excel's ="..."
 *  text, as strings */
function csvGrid(cells: CsvCells, forced: Map<number, Set<number>>): TableGrid {
  let stride = 0;
  for (let r = 0; r < cells.length; r++) stride = Math.max(stride, cells.width(r));
  const has = (r: number, c: number) => c < cells.width(r);
  const plain = (r: number, c: number) => {
    if (!has(r, c) || forced.get(r)?.has(c)) return false;
    for (let k = cells.start(r, c), end = cells.end(r, c); k < end; k++) if (cells.source.charCodeAt(k) === 34) return false;
    return true;
  };
  return {
    length: cells.length,
    blankName: c => String(c),
    stride,
    width: r => cells.width(r),
    has,
    text: (r, c) => (has(r, c) ? cells.text(r, c) : undefined),
    value(r, c) {
      if (!has(r, c)) return { kind: 'missing' };
      const cell = cells.text(r, c);
      return forced.get(r)?.has(c) ? { kind: 'string', text: cell } : plainValue(cell.trim());
    },
    same(a, b, c) {
      // Two cells' texts, trimmed, as plainValue reads them, compared in
      // place where neither has a quote, which reads as written, or is
      // Excel's ="...", as a cell of a long table's rows of one key is
      // compared with its first's without a value made of each
      return plain(a, c) && plain(b, c) ? samePlainText(cells, a, c, cells, b, c) : undefined;
    },
    plain,
    line: r => cells.lines[r],
    firstCellRow: 0,
    source: cells,
  };
}

/**
 * A table's rows' keys, read from the cells of its first column below its
 * header: a cell's text, trimmed, as keyName writes it, none where it's
 * empty, which the eager reader skips; and each key's first row, which
 * gives its values, as a later row of the key gives none of its own.
 */
export interface RowKeys {
  keyed(r: number): boolean;
  /** A row's key, '' where it has none */
  key(r: number): string;
  /** A key's first row */
  get(key: string): number | undefined;
  /** The first row of a keyed row's key */
  first(r: number): number;
  /** A keyed row's key's hash, as keyHash's, and the first row of a key of
   *  a hash, told by whether a row of it `is` the key, or -1, by which
   *  another table's row is looked for without its key made */
  hash(r: number): number;
  seek(hash: number, is: (r: number) => boolean): number;
  /** Whether a keyed row's key is its cell's text, as it's written in the
   *  grid's source */
  written?(r: number): boolean;
  /** Each key's first row, in the table's order */
  order: Int32Array;
  /** How many rows have a key */
  rows: number;
  /** Whether a key is given again, or has a dot */
  repeated: boolean;
  dotted: boolean;
  /** Whether a key is a statistic's name, as a Stata matrix's rows' b and
   *  se, which makes the table one tableEntries also reads by column */
  transposed: boolean;
}

/** A statistic's name, as Stata's matrices name their rows */
const STATA_STATISTIC = /^(b|se|z|t|pvalue|ll|ul|df|crit|eform)$/i;

/** Whether a row's key, as written, is a statistic's name (see RowKeys) */
function isStatistic(text: string): boolean {
  return STATA_STATISTIC.test(text) || isEstimateName(text);
}

/** Whether a row's key, as written, could be a statistic's name, told
 *  without making a string: not where it has a digit no estimate's name
 *  has (see ESTIMATE_DIGITS), but where it ends in trend */
function mayBeStatistic(text: string): boolean {
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c >= 48 && c <= 57 && !ESTIMATE_DIGITS.has(text[k])) return endsInTrend(text, 0, text.length);
  }
  return true;
}

/** Whether the text from start to end ends in trend, but for characters
 *  other than letters and digits, as isEstimateName reads it */
function endsInTrend(text: string, start: number, end: number): boolean {
  let k = end, matched = 0;
  while (k > start && matched < 5) {
    const code = text.charCodeAt(--k);
    // A letter of either case as its lower one; a digit as it is, as a
    // control character is no digit
    const c = code | 32;
    if (c >= 97 && c <= 122 || code >= 48 && code <= 57) {
      if (c !== 'trend'.charCodeAt(4 - matched)) return false;
      matched++;
    }
  }
  return matched === 5;
}

/** An integer's digits, last first, as wholeHash reads them */
const digitsOfWhole = new Uint8Array(16);

/** An integer's hash, below 1e15, as keyHash hashes its text as String
 *  writes it, without making the text */
function wholeHash(value: number): number {
  let h = 0x811c9dc5;
  if (value < 0) h = Math.imul(h ^ 45, 0x01000193);
  let rest = Math.abs(value), n = 0;
  do {
    const digit = rest % 10;
    digitsOfWhole[n++] = digit;
    rest = (rest - digit) / 10;
  } while (rest > 0);
  while (n > 0) h = Math.imul(h ^ (48 + digitsOfWhole[--n]), 0x01000193);
  return h;
}

/**
 * A table's row keys (see RowKeys), from cells whose texts are made as
 * they're asked for, as a .dta file's: each key's first row and hash in a
 * table of slots, and a row's key made again from its cell where it's
 * asked for, or a key looked for has its hash, so no row keeps a string.
 * A cell whose text is an integer as String writes it (see
 * TableGrid.whole) is read without making its text.
 */
function hashedRowKeys(grid: TableGrid, header: number): RowKeys {
  const n = grid.length;
  const keyed = new Uint8Array(n);
  // Each key's first row, plus one, and its hash, the next free slot taken,
  // in at least twice as many slots as rows, made once, as a table grown
  // as keys come keeps its smaller ones till they're collected
  let size = 16;
  while (size < 2 * n) size *= 2;
  const mask = size - 1;
  const slots = new Int32Array(size);
  const hashes = new Int32Array(size);
  const order = new Int32Array(n);
  let count = 0, rows = 0;
  let repeated = false, dotted = false, transposed = false;
  const keyOf = (r: number) => (keyed[r] ? keyName(grid.text(r, 0)!.trim()) : '');
  // The key looked for: its text, or, where that's undefined, the integer
  // whose text it is
  let soughtKey: string | undefined;
  let soughtWhole = 0;
  const isSought = (r: number) => {
    if (soughtKey !== undefined) return keyOf(r) === soughtKey;
    const whole = grid.whole?.(r, 0);
    return whole !== undefined ? whole === soughtWhole : keyOf(r) === String(soughtWhole);
  };
  // The first row of the key sought, or -1, where `add`, the row's slot
  // taken where it's the first
  const find = (hash: number, add = -1) => {
    for (let slot = hash & mask; ; slot = (slot + 1) & mask) {
      const at = slots[slot];
      if (!at) {
        if (add >= 0) {
          slots[slot] = add + 1;
          hashes[slot] = hash;
        }
        return -1;
      }
      if (hashes[slot] === hash && isSought(at - 1)) return at - 1;
    }
  };
  // The first row of a key
  const findKey = (key: string) => {
    soughtKey = key;
    return find(keyHash(key));
  };
  // Whether a key's first row's text is its key, so a later row of the
  // same text is the same statistic's name or not
  const asWritten = new Uint8Array(n);
  for (let r = header + 1; r < n; r++) {
    const whole = grid.whole?.(r, 0);
    let hash: number;
    let text: string | undefined;
    // An integer's text, its digits, has no dot, and is no statistic's
    // name, each of which has a letter
    if (whole !== undefined) {
      soughtKey = undefined;
      soughtWhole = whole;
      hash = wholeHash(whole);
    } else {
      text = grid.text(r, 0)?.trim() ?? '';
      if (!text) continue;
      const key = keyName(text);
      if (key.includes('.')) dotted = true;
      soughtKey = key;
      hash = keyHash(key);
    }
    keyed[r] = 1;
    rows++;
    const first = find(hash, r);
    if (first >= 0) repeated = true;
    else order[count++] = r;
    if (text === undefined) continue;
    // Told a statistic's name or not once for each text a key's rows have,
    // as a long table's rows of a few measures, each given again, are many
    const plain = text === soughtKey;
    if (first < 0) asWritten[r] = plain ? 1 : 0;
    if ((first < 0 || !plain || !asWritten[first]) && mayBeStatistic(text) && isStatistic(text)) transposed = true;
  }
  return {
    keyed: r => keyed[r] === 1,
    key: keyOf,
    get(key) {
      const r = findKey(key);
      return r < 0 ? undefined : r;
    },
    first(r) {
      const whole = keyed[r] ? grid.whole?.(r, 0) : undefined;
      if (whole === undefined) return findKey(keyOf(r));
      soughtKey = undefined;
      soughtWhole = whole;
      return find(wholeHash(whole));
    },
    hash(r) {
      const whole = grid.whole?.(r, 0);
      return whole !== undefined ? wholeHash(whole) : keyHash(keyOf(r));
    },
    seek(hash, is) {
      for (let slot = hash & mask; slots[slot]; slot = (slot + 1) & mask) if (hashes[slot] === hash && is(slots[slot] - 1)) return slots[slot] - 1;
      return -1;
    },
    order: order.slice(0, count),
    rows,
    repeated,
    dotted,
    transposed,
  };
}

/**
 * A table's row keys, as hashedRowKeys reads them, from its text: a key that
 * is its cell's text, of letters, digits, _, - and dots inside it, as a
 * participant's id, by its place there, which makes no string, and found
 * by a table of rows by their keys' hashes; another kept as a string. A
 * key's string is made where it's asked for, and one that a statistic's
 * name could be, which has no digit but an estimate's or ends in trend
 * (see ESTIMATE_DIGITS), to tell whether it is one.
 */
function textRowKeys(grid: TableGrid, cells: NonNullable<TableGrid['source']>, header: number): RowKeys {
  const text = cells.source;
  const n = grid.length;
  const keyed = new Uint8Array(n);
  // The keys that aren't their cells' texts, by row
  const odd = new Map<number, string>();
  let size = 16;
  while (size < 2 * n) size *= 2;
  const mask = size - 1;
  // Each key's first row, plus one, by its hash, the next free slot taken
  const slots = new Int32Array(size);
  const order = new Int32Array(n);
  let count = 0, rows = 0;
  let repeated = false, dotted = false, transposed = false;
  const hashOf = (key: string | undefined, start: number, end: number) => {
    let h = 0x811c9dc5;
    if (key === undefined) for (let k = start; k < end; k++) h = Math.imul(h ^ text.charCodeAt(k), 0x01000193);
    else for (let k = 0; k < key.length; k++) h = Math.imul(h ^ key.charCodeAt(k), 0x01000193);
    return h;
  };
  // Whether row r's key is `key`, or the text from start to end
  const isKey = (r: number, key: string | undefined, start: number, end: number) => {
    const own = odd.get(r);
    const from = own === undefined ? cells.start(r, 0) : 0;
    const length = own === undefined ? cells.end(r, 0) - from : own.length;
    if (length !== (key === undefined ? end - start : key.length)) return false;
    for (let k = 0; k < length; k++) {
      const a = own === undefined ? text.charCodeAt(from + k) : own.charCodeAt(k);
      const b = key === undefined ? text.charCodeAt(start + k) : key.charCodeAt(k);
      if (a !== b) return false;
    }
    return true;
  };
  // The first row of a key, or -1, where `add`, the row r's slot taken
  // where it's the first
  const find = (key: string | undefined, start: number, end: number, add = -1) => {
    for (let slot = hashOf(key, start, end) & mask; ; slot = (slot + 1) & mask) {
      const at = slots[slot];
      if (!at) {
        if (add >= 0) slots[slot] = add + 1;
        return -1;
      }
      if (isKey(at - 1, key, start, end)) return at - 1;
    }
  };
  for (let r = header + 1; r < n; r++) {
    if (!grid.has(r, 0)) continue;
    const start = cells.start(r, 0), end = cells.end(r, 0);
    // Its cell's text is its key: letters, digits, _, - and dots, none
    // first or last
    let plain = end > start && text.charCodeAt(start) !== 46 && text.charCodeAt(end - 1) !== 46;
    let dot = false, digit = false;
    for (let k = start; plain && k < end; k++) {
      const c = text.charCodeAt(k);
      if (c === 46) dot = true;
      else if (c >= 48 && c <= 57) { if (!ESTIMATE_DIGITS.has(text[k])) digit = true; }
      else if (!(c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 45)) plain = false;
    }
    let key: string | undefined;
    if (plain) {
      if (dot) dotted = true;
    } else {
      const trimmed = grid.text(r, 0)!.trim();
      if (!trimmed) continue;
      if (isStatistic(trimmed)) transposed = true;
      key = keyName(trimmed);
      if (key.includes('.')) dotted = true;
      odd.set(r, key);
    }
    keyed[r] = 1;
    rows++;
    const first = find(key, start, end, r);
    if (first >= 0) repeated = true;
    else order[count++] = r;
    // A key as its cell's text, told a statistic's name or not once, at
    // its first row, where that's its text too, as a long table's rows of
    // a few measures, each given again, are many
    if (plain && (first < 0 || odd.has(first)) && (!digit || endsInTrend(text, start, end)) && isStatistic(text.slice(start, end))) transposed = true;
  }
  const keyOf = (r: number) => keyed[r] ? odd.get(r) ?? text.slice(cells.start(r, 0), cells.end(r, 0)) : '';
  return {
    keyed: r => keyed[r] === 1,
    key: keyOf,
    get(key) {
      const r = find(key, 0, 0);
      return r < 0 ? undefined : r;
    },
    first: r => find(odd.get(r), cells.start(r, 0), cells.end(r, 0)),
    hash: r => hashOf(odd.get(r), cells.start(r, 0), cells.end(r, 0)),
    seek(hash, is) {
      for (let slot = hash & mask; slots[slot]; slot = (slot + 1) & mask) if (is(slots[slot] - 1)) return slots[slot] - 1;
      return -1;
    },
    written: r => !odd.has(r),
    order: order.slice(0, count),
    rows,
    repeated,
    dotted,
    transposed,
  };
}

/** A table's row keys to its row `end`, `rows` of them, where its values are
 *  read no further (see lazyTableParts): a key's first row past it gives
 *  the key none */
function rowKeysTo(all: RowKeys, end: number, rows: number): RowKeys {
  let low = 0, high = all.order.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (all.order[mid] <= end) low = mid + 1;
    else high = mid;
  }
  return {
    ...all,
    keyed: r => r <= end && all.keyed(r),
    get(key) {
      const r = all.get(key);
      return r === undefined || r > end ? undefined : r;
    },
    seek(hash, is) {
      const r = all.seek(hash, is);
      return r > end ? -1 : r;
    },
    order: all.order.subarray(0, low),
    rows,
    repeated: low < rows,
  };
}

/** A table whose header-row= is past its last row: no keys, as the eager
 *  reader gives none, and its cells by address, each made as it's asked
 *  for, none continued by the cell below it, as the eager reader links
 *  none */
function cellsOnly(grid: TableGrid): FlatValues & { lazy: LazyTable } {
  const fields = new Map<number, Field>();
  const cells = new LazyMap<Field>(address => {
    const at = cellAt(address, grid);
    if (at < 0) return undefined;
    let field = fields.get(at);
    const r = Math.floor(at / grid.stride), c = at % grid.stride;
    if (!field) fields.set(at, field = { value: grid.value(r, c), line: grid.line(r), ...grid.extra?.(r, c) });
    return field;
  }, () => cellAddresses(grid));
  return { values: new Map(), lists: new Map(), rows: new Map(), warnings: [], cells, headers: [], lazy: { columns: new Set(), tops: () => [] } };
}

/** A cell's place in a grid, as r * stride + c, by its address, as `B2`,
 *  A1 the grid's first cell row's first, or -1 where it has no such cell */
function cellAt(address: string, grid: TableGrid): number {
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(address);
  if (!match) return -1;
  const c = columnIndex(match[1]);
  const r = Number(match[2]) - 1 + grid.firstCellRow;
  return r < grid.firstCellRow || r >= grid.length || !grid.has(r, c) ? -1 : r * grid.stride + c;
}

/** A grid's cells' addresses, by row, from its first cell row */
function* cellAddresses(grid: TableGrid): Generator<string> {
  for (let r = grid.firstCellRow; r < grid.length; r++) for (let c = 0; c < grid.width(r); c++) yield columnLetters(c) + (r - grid.firstCellRow + 1);
}

/** The values found twice so far, alike and not, of which the first
 *  MAX_REPEAT_WARNINGS of each are warned of, as a workbook's sheets
 *  share them (see flattenTree) */
interface RepeatCounts { repeats: number; differing: number }

/**
 * A lazy table's keys given twice: how many of its values alike and not,
 * the warnings of the first MAX_REPEAT_WARNINGS of each, in order, and its
 * keys whose values or rows differ, each kept as the later row that first
 * did, its message made as it's asked for; the keys all under no prefix,
 * which each message is made with, as a workbook's first sheet's are given
 * with its name and without
 */
interface TableRepeats extends RepeatCounts {
  told: { same: boolean; text(prefix: string): string }[];
  conflicts?: { has(key: string): boolean; at(r: number, c: number): boolean; message(key: string, prefix: string): string | undefined; keys(): Iterable<string> };
}

/** A table's warnings of its keys given twice, under `prefix`, counted in
 *  counts a workbook's sheets share, as flattenTree gives them of each
 *  sheet's keys with its name and the first's without, and its conflicts
 *  as a layer after those of `layers` */
function tellRepeats(found: TableRepeats, prefix: string, counts: RepeatCounts, warnings: string[], layers: Layer<string>[]): void {
  let { repeats, differing } = counts;
  for (const { same, text } of found.told) if ((same ? repeats++ : differing++) < MAX_REPEAT_WARNINGS) warnings.push(text(prefix));
  counts.repeats += found.repeats;
  counts.differing += found.differing;
  const { conflicts } = found;
  if (!conflicts) return;
  layers.push({
    find: full => (full.startsWith(prefix) ? conflicts.message(full.slice(prefix.length), prefix) : undefined),
    *list() { for (const key of conflicts.keys()) yield prefix + key; },
    has: full => full.startsWith(prefix) && conflicts.has(full.slice(prefix.length)),
  });
}

/** What an earlier table of its workbook gives of a table's own keys (see
 *  sharedKeys): the first value of each, and each row's fields so far, to
 *  which the table's rows' are added */
interface GivenBefore { values: Map<string, Field>; rows: Map<string, Map<string, Field>> }

/**
 * A table read lazily (see lazyTable), before its warnings: `repeats`
 * finds its keys given twice (see TableRepeats), once but where some key
 * is `taken`, one an earlier table of its workbook gives a conflict of, or
 * `given` before (see GivenBefore); `rowGiven` the fields of a key's rows,
 * each the first's that has it, as a later table's are compared with;
 * `cellField` a cell's field, of
 * which the cell below it, by its row and column; `cost` how many values
 * its keyed rows give by the eager reader's count (see tableEntries'
 * budget), a blank's too, and `over` whether they're more than it may
 * give, so it's cut short (see lazyTableParts)
 */
interface LazyTableParts {
  flat: FlatValues & { lazy: LazyTable };
  repeats(taken?: (key: string) => boolean, given?: GivenBefore): TableRepeats;
  rowGiven(key: string): Map<string, Field>;
  cellField(r: number, c: number): Field;
  cost: number;
  over: boolean;
  /** Whether its headings are modelsummary's, whose terms its keys here
   *  aren't (see withTerms) */
  modelsummary: boolean;
}

/** The most cells of modelsummary's terms kept as they're read for a
 *  comparison (see withTerms), which a test sets lower */
let recentTermCells = 250_000;

/** For a test: the most of modelsummary's terms' cells kept, or, with none,
 *  as many as are but for one */
export function setRecentTermCells(most = 250_000): void {
  recentTermCells = most;
}

/**
 * A table of modelsummary's layout read lazily, of its parts: its keys by
 * row and column, a part's or a row's number's, none of whose repeats is
 * warned of, and its terms' and goodness of fit's, `age._1_` and
 * `age._1_.std.error`, each term's read by tableEntries and flattenTree
 * from its own rows alone, as it's asked for; or why not, where two terms
 * may give one key, as `x` and `x._1_`.
 */
function withTerms(grid: TableGrid, { flat, cellField }: LazyTableParts, top: number): (FlatValues & { lazy: LazyTable }) | { eager: EagerReason } {
  const eager = { eager: 'table-modelsummary' } as const;
  const { values: ownValues, rows: ownRows, lazy: own } = flat;
  const view = own.view!;
  const text = (r: number, c: number) => grid.text(r, c)?.trim() ?? '';
  const part = text(top, 0) ? 0 : 1, first = part + 3, width = grid.width(top);
  if (view.columnRows.size || view.aliases.size) return eager;
  // Each term, the goodness of fit's before the estimates', as they're
  // given, its rows, and its key's place among them
  const terms: { text: string; rows: number[] }[] = [];
  const index = new NameIndex();
  const statistics = new Set<string>();
  for (const kind of width > first ? ['gof', 'estimates'] : []) {
    const from = terms.length;
    for (let r = top + 1; r < grid.length; r++) {
      const term = text(r, part) === kind ? text(r, part + 1) : '';
      if (!term) continue;
      const key = keyName(term);
      let at = index.at.get(key);
      if (at === undefined) index.at.set(key, at = terms.push({ text: term, rows: [] }) - 1);
      else if (at < from || terms[at].text !== term) return eager;
      terms[at].rows.push(r);
      if (kind === 'estimates') statistics.add(keyName(text(r, part + 2)));
    }
  }
  // What a term's keys have past it: a model, with its statistics past
  // that, whose keys the model starts, or, of one model, a statistic
  const models = Array.from({ length: Math.max(0, width - first) }, (_, m) => keyName(text(top, first + m)));
  const rests = new NameIndex();
  for (const model of models) rests.at.set(model, 0);
  if (models.length === 1) for (const statistic of statistics) rests.at.set(statistic, 0);
  for (const key of index.at.keys()) for (const start of index.startsOf(key)) if (rests.meets(key.slice(start.length + 1))) return eager;
  // The models' columns by their names, one or more each
  const columnsOf = new NameIndex();
  const modelColumns: number[][] = [];
  models.forEach((model, m) => {
    let at = columnsOf.at.get(model);
    if (at === undefined) columnsOf.at.set(model, at = modelColumns.push([]) - 1);
    modelColumns[at].push(first + m);
  });
  // A term's values and rows, `keep` where a field of them is given, its
  // cells' values then the addresses' own; else those read last, of no
  // more than recentTermCells cells, as another file may give one key of
  // each term in turn
  const kept = new Map<number, FlatValues>();
  const recent = new Map<number, FlatValues>();
  const cellsOf = (at: number) => terms[at].rows.length * width;
  let recentCells = 0;
  const cellOf = (r: number, c: number, keep: boolean): [number, TableCell] => [c, { text: grid.text(r, c)!, field: keep ? cellField(r, c) : { value: grid.value(r, c), line: grid.line(r) } }];
  const readRows = (at: number, cells: (r: number) => [number, TableCell][]): FlatValues => {
    const rows = new Map([top, ...terms[at].rows].map((r): [number, TableRow] => [r, { line: grid.line(r), cells: new Map(cells(r)) }]));
    return flattenTree({ kind: 'object', entries: tableEntries(rows, top, 0, c => grid.blankName(c), { left: Infinity, over: false }) });
  };
  // Where all the terms' cells are too many to be kept, a term's of the
  // models that what's past it in a key, `rest`, names alone, and of one
  // more, as a term of one model has other keys; or undefined where it
  // names none
  const allRecent = (grid.length - top) * width <= recentTermCells;
  let lastModels = '', lastRead: FlatValues | undefined;
  const readModels = (at: number, rest: string): FlatValues | undefined => {
    // Nor of a nameless model, whose name a column left out has too
    if (rest === '_' || rest.startsWith('_.')) return undefined;
    const own = columnsOf.at.get(rest);
    const columns = own === undefined ? [] : [...modelColumns[own]];
    for (const start of columnsOf.startsOf(rest)) pushAll(columns, modelColumns[columnsOf.at.get(start)!]);
    if (!columns.length || columns.length === models.length) return undefined;
    // The first column that's none of them, which they're in order to tell
    columns.sort((a, b) => a - b);
    let other = 0;
    while (columns[other] === first + other) other++;
    columns.splice(other, 0, first + other);
    // The last read, as a key is looked for a few times in turn
    const name = at + ' ' + columns.join(' ');
    if (name !== lastModels) {
      lastRead = readRows(at, r => [...Array(first).keys(), ...columns].filter(c => c < grid.width(r)).map(c => cellOf(r, c, false)));
      lastModels = name;
    }
    return lastRead;
  };
  const read = (at: number, keep: boolean, rest?: string): FlatValues => {
    const known = kept.get(at) ?? (keep ? undefined : recent.get(at) ?? (rest === undefined || allRecent ? undefined : readModels(at, rest)));
    if (known) return known;
    const found = readRows(at, r => Array.from({ length: grid.width(r) }, (_, c) => cellOf(r, c, keep)));
    if (keep) kept.set(at, found);
    else {
      recent.set(at, found);
      recentCells += cellsOf(at);
      for (const old of recent.keys()) {
        if (recentCells <= recentTermCells || old === at) break;
        recent.delete(old);
        recentCells -= cellsOf(old);
      }
    }
    return found;
  };
  // A term's field or row of a key that none of the table's own rows and
  // columns gives
  const termOf = (key: string, keep: boolean): FlatValues | undefined => {
    let at = index.at.get(key);
    if (at !== undefined) return read(at, keep);
    // The longest term it starts with, whose key none shorter gives (see
    // above)
    let length = 0;
    for (const start of index.startsOf(key)) {
      at = index.at.get(start);
      length = start.length;
    }
    return at === undefined ? undefined : read(at, keep, key.slice(length + 1));
  };
  const fieldOf = (key: string, keep: boolean) => {
    const field = ownValues.has(key) ? undefined : termOf(key, keep)?.values.get(key);
    return field?.alias ? field : undefined;
  };
  const rowOf = (key: string, keep: boolean) => termOf(key, keep)?.rows.get(key);
  function* termKeys(alias?: 'model'): Generator<string> {
    for (let at = 0; at < terms.length; at++) for (const [key, field] of read(at, false).values) if ((alias ? field.alias === alias : field.alias) && !ownValues.has(key)) yield key;
  }
  const rows = new LazyMap<ValueRow>(key => ownRows.get(key) ?? rowOf(key, true), function* () {
    yield* ownRows.keys();
    for (let at = 0; at < terms.length; at++) for (const key of read(at, false).rows.keys()) if (!ownRows.has(key)) yield key;
  }, key => ownRows.has(key) || rowOf(key, false) !== undefined);
  const values = new LazyMap<FlatField>(key => ownValues.get(key) ?? fieldOf(key, true), function* () {
    yield* ownValues.keys();
    yield* termKeys();
  }, key => ownValues.has(key) || fieldOf(key, false) !== undefined);
  // Its rows' fields' names, a model's or a statistic's only where a term's
  // row has it, most in the first's
  let columns: Set<string> | undefined;
  const fieldNamesOf = () => {
    const names = new Set(own.columns);
    const others = new Set([...models, ...statistics].filter(name => !names.has(name)));
    for (let at = 0; at < terms.length && others.size; at++) {
      for (const [key, row] of read(at, false).rows) if (!ownRows.has(key)) for (const name of row.fields.keys()) if (others.delete(name)) names.add(name);
    }
    return names;
  };
  const model = (key: string, keep: boolean) => {
    const field = fieldOf(key, keep);
    return field?.alias === 'model' ? field : undefined;
  };
  return {
    ...flat, values, rows,
    lazy: {
      get columns() { return columns ??= fieldNamesOf(); },
      peekRow: (key, only) => (ownRows.has(key) ? own.peekRow!(key, only) : rowOf(key, false)),
      peekValue: own.peekValue,
      alias: key => fieldOf(key, false) !== undefined,
      valueKeys: () => ownValues.keys(),
      keysEnding: own.keysEnding,
      endings: () => { const found = own.endings!(); return found && endingsOf([...found, ...models, ...statistics]); },
      *tops() {
        yield* own.tops();
        for (const key of index.at.keys()) yield firstPart(key);
      },
      models: new LazyMap<FlatField>(key => model(key, true), () => termKeys('model'), key => model(key, false) !== undefined),
    },
  };
}

function lazyTable(grid: TableGrid, headerRow: number | undefined): (FlatValues & { lazy: LazyTable }) | { eager: EagerReason } {
  const top = headerRow === NO_HEADER ? -1 : headerRow ?? foundHeader(grid);
  if (grid.length <= top) return cellsOnly(grid);
  const parts = lazyTableParts(grid, headerRow, top, Infinity, true);
  if ('eager' in parts) return parts;
  if (parts.modelsummary) return withTerms(grid, parts, top);
  const counts = { repeats: 0, differing: 0 };
  const { warnings } = parts.flat;
  const conflicts: Layer<string>[] = [];
  const found = parts.repeats();
  tellRepeats(found, '', counts, warnings, conflicts);
  const { view } = parts.flat.lazy;
  if (view && found.conflicts) view.conflictAt = found.conflicts.at;
  if (counts.repeats > MAX_REPEAT_WARNINGS) warnings.push(moreRepeats(counts.repeats));
  if (counts.differing > MAX_REPEAT_WARNINGS) warnings.push(moreDiffering(counts.differing));
  if (conflicts.length) parts.flat.conflicts = layered(conflicts);
  return parts.flat;
}

/**
 * A table read lazily, of `grid`, its header the row `top` (see
 * lazyTable), before its warnings (see LazyTableParts): its first `most`
 * values, past which it's cut short where the eager reader stops, partway
 * through a row, as one of a workbook of more values than are read. The
 * rows to there are read as any table's, the row it's cut in with its first
 * columns alone, and none past it, whose key it may be the first of, or a
 * key given again; but its cells, the runs of cells below them, its headers
 * and what its every row decides, as a span or whether it's read by column
 * too, are its own, as the eager reader reads those from every row first.
 */
function lazyTableParts(grid: TableGrid, headerRow: number | undefined, top: number, most = Infinity, layout = false): LazyTableParts | { eager: EagerReason } {
  // The header's row, and the rows above it, as a report's title; or, of
  // header-row=none, NO_HEADER, a row above the first, of which every
  // column, as wide as the widest row, is nameless, as tableEntries adds
  // one, on no line
  const none = headerRow === NO_HEADER;
  const letters = grid.letters ?? columnLetters;
  const header = none ? Array.from({ length: grid.stride }, () => '') : Array.from({ length: grid.width(top) }, (_, c) => grid.text(top, c) ?? '');
  const headerLine = none ? -1 : grid.line(top);
  const names = header.slice(1).map((cell, i) => cell.trim() || grid.blankName(i + 1));
  const colKeys = names.map(keyName);
  // Each column's first column of its key, by column, as a heading given
  // twice, as two models' side by side, gives its key once, the first
  // column's, and a row's field of it once, the first column's marked as
  // given twice (see tableEntries); and the columns whose key an earlier
  // column has, in order
  const firstCol: number[] = [0];
  const repeatedCols: number[] = [];
  const firstOfKey = new Map<string, number>();
  colKeys.forEach((key, i) => {
    const first = firstOfKey.get(key) ?? i + 1;
    if (!firstOfKey.has(key)) firstOfKey.set(key, first);
    else repeatedCols.push(i + 1);
    firstCol.push(first);
  });
  // Whether each heading is an equation and a variable, as `eq:var`, which
  // name a column row of a table read by column too twice (see columnRows)
  const filled = header.slice(1).map(cell => cell.trim()).filter(Boolean);
  const colon = filled.length > 0 && filled.every(name => name.includes(':'));
  const part = header[0]?.trim() ? 0 : 1;
  const modelsummary = ['part', 'term', 'statistic'].every((label, i) => header[part + i]?.trim() === label);
  if (modelsummary && !layout) return { eager: 'table-modelsummary' };
  // Each row's key and each key's first row (see RowKeys)
  const every = grid.source ? textRowKeys(grid, grid.source, top) : hashedRowKeys(grid, top);
  const { transposed } = every;
  // A Stata matrix's equations over its variables in two header rows, as
  // putexcel writes them: a heading given twice as written, the row below
  // the header, `start`, with no key and every column named, and every
  // keyed row's key a Stata statistic's, so with no dot. Its columns are
  // named by their equations, as any table's by its headings, and each by
  // its variable too, a format alias, but where that's a heading
  let twoLevels = false;
  if (transposed && repeatedCols.length && new Set(filled).size < filled.length && !grid.text(top + 1, 0)?.trim()
    && header.every((_, c) => c === 0 || !!grid.text(top + 1, c)?.trim())) {
    twoLevels = every.rows > 0;
    for (const r of every.order) if (!(twoLevels &&= STATA_STATISTIC.test(grid.text(r, 0)!.trim()))) break;
  }
  const start = twoLevels ? top + 1 : top;
  // The heading that names a column's variable, and an interval's
  const under = (c: number) => (twoLevels ? grid.text(start, c) : header[c])?.trim() ?? '';
  // An interval's heading spanning two columns, its bounds', as
  // tableEntries finds one: a heading that names an interval, as `95% CI`,
  // or ends in conf, with the column after it nameless or named interval,
  // or past the header, and something in it in a keyed row, the two not
  // already a pair's second and another; so a column named interval after
  // one that isn't such a heading, as a panel's period, is a column as any
  // other
  const spans = (c: number) => {
    const name = fieldName(keyName(under(c)));
    return name.interval || name.words.at(-1) === 'conf';
  };
  const hasData = (c: number) => {
    for (let r = top + 1; r < grid.length; r++) if (every.keyed(r) && grid.text(r, c)?.trim()) return true;
    return false;
  };
  const headerLast = header.length - 1;
  // The last column a row's cells are read from: the column past the
  // header, where the last heading, not the keys', spans it
  const last = headerLast > 0 && spans(headerLast) && hasData(headerLast + 1) ? headerLast + 1 : headerLast;
  // Each column's bound, by column, where its heading spans two, which
  // its every cell past the header has, as the eager reader's do
  const span: ('lo' | 'hi' | undefined)[] = [];
  for (let c = 2; c <= last; c++) {
    const raw = under(c);
    if (!span[c - 1] && spans(c - 1) && (!raw || fieldName(keyName(raw)).words.join(' ') === 'interval') && hasData(c)) {
      span[c - 1] = 'lo';
      span[c] = 'hi';
    }
  }
  // The rows read, to `end`, and, where the last of them is cut short, that
  // row and its columns read
  const cost = every.rows * colKeys.length;
  const over = cost > most;
  let end = grid.length - 1, cutRow = -1, cutColumns = 0;
  let keys = every;
  if (over) {
    const full = Math.floor(most / colKeys.length);
    cutColumns = most % colKeys.length;
    end = top;
    let read = 0;
    for (let r = top + 1; read < full + (cutColumns ? 1 : 0); r++) {
      if (!every.keyed(r)) continue;
      end = r;
      if (read++ === full) cutRow = r;
    }
    keys = rowKeysTo(every, end, read);
  }
  const { order, repeated, dotted } = keys;
  // How many of its columns a row's are read, and whether it's read of one
  const columnsOf = (r: number) => (r === cutRow ? cutColumns : colKeys.length);
  const isRead = (r: number, c: number) => r !== cutRow || c <= cutColumns;
  // The format alias of each bound's nameless column, as `_E`, or of a
  // column's variable, by column, but where it's a column's name: in each
  // keyed row, beside its value by the column's number, or, past the
  // header, `beyond`, its only value, in a row with something in it. And
  // each alias's first column, as two equations' variables may be the same
  const aliasName: (string | undefined)[] = [];
  const aliasCol = new Map<string, number>();
  for (let c = 1; c <= last; c++) {
    const raw = under(c);
    if (!twoLevels && (raw || !span[c])) continue;
    const name = raw ? keyName(raw) : span[c] ? '_' + letters(c) : keyName(grid.blankName(c));
    if (firstOfKey.has(name)) continue;
    aliasName[c] = name;
    if (!aliasCol.has(name)) aliasCol.set(name, c);
  }
  const firstAlias = (c: number) => aliasName[c] !== undefined && aliasCol.get(aliasName[c]!) === c;
  const beyond = last > headerLast && firstAlias(last) ? last : -1;
  const colIndex = firstOfKey;
  const rowIndex = keys;
  const single = colKeys.length === 1;
  // The keys two of its cells give, which the eager reader keeps the
  // first of, warning of the rest: a row `p.m` beside a row `p`, where `m`
  // and a column's name or a format alias's, `k`, are another's, `m.k`, as
  // row `a` and column `b.c` give `a.b.c` and so do row `a.b` and column
  // `c`, or, of one column, `m` is its name or alias's, as a row `a.b`
  // gives `a.b` and so does row `a`'s column `b`. Each such key's cells, by
  // the key, each its row and column, or column 0 of a one-column table's
  // row's key alone, of its keys' first rows, read lazily where none is a
  // format alias's, which the eager reader keeps the first of by another
  // rule, else eagerly. A key's later row, or a heading's later column,
  // gives the key again, which is compared with the first of its cells
  // (see findRepeats); one the row a table's cut in isn't read to is in the
  // last row read, so none's first
  let collide: Map<string, { r: number; c: number }[]> | undefined;
  if (dotted) {
    const names = new Set([...colKeys, ...aliasCol.keys()]);
    // Each `m` a name `m.k` starts with, with each such `k`
    const heads = new Map<string, string[]>();
    for (const name of names) {
      for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
        const tail = name.slice(dot + 1);
        if (!names.has(tail)) continue;
        const head = name.slice(0, dot);
        const tails = heads.get(head) ?? [];
        tails.push(tail);
        heads.set(head, tails);
      }
    }
    // Two cells that give one key, as a column's, of `first`'s key and
    // `name`, and r's of `tail`, or of its key alone where `tail` is ''
    const both = (key: string, first: number, name: string, r: number, tail: string): EagerReason | undefined => {
      if (aliasCol.has(name) || aliasCol.has(tail)) return 'table-keys-collide';
      const cells = (collide ??= new Map<string, { r: number; c: number }[]>()).get(key) ?? [];
      for (const cell of [{ r: first, c: colIndex.get(name)! }, { r, c: tail ? colIndex.get(tail)! : 0 }]) {
        if (!cells.some(at => at.r === cell.r && at.c === cell.c)) cells.push(cell);
      }
      collide.set(key, cells);
      return undefined;
    };
    if (heads.size || single) {
      for (const r of order) {
        const key = keys.key(r);
        for (let dot = key.indexOf('.'); dot >= 0; dot = key.indexOf('.', dot + 1)) {
          const m = key.slice(dot + 1);
          const p = rowIndex.get(key.slice(0, dot));
          if (p === undefined) continue;
          for (const tail of heads.get(m) ?? []) {
            const why = both(key + '.' + tail, p, m + '.' + tail, r, tail);
            if (why) return { eager: why };
          }
          if (single && names.has(m)) {
            const why = both(key, p, m, r, '');
            if (why) return { eager: why };
          }
        }
      }
    }
  }
  const values = new Map<number, Value>();
  // The widest row's, as a ragged row may run past the header, so two
  // cells never share a place in the caches
  const width = grid.stride;
  const valueAt = (r: number, c: number): Value => {
    const at = r * width + c;
    let value = values.get(at);
    if (!value) values.set(at, value = grid.value(r, c));
    return value;
  };
  // A cell's field by its address, the one the cells below it point to
  const cellFields = new Map<number, Field>();
  const labelled = labelsRows(under(0));
  const hasCell = (r: number, c: number) => r < grid.length && grid.has(r, c);
  // A cell's bound past the header, where its column's heading spans two
  // (see span), as a field has it, or nothing, as a row that lacks the
  // cell has none
  const spanOf = (r: number, c: number): { span?: 'lo' | 'hi' } => {
    const bound = span[c];
    return bound && r > start && hasCell(r, c) ? { span: bound } : {};
  };
  // Whether a row ends the runs of cells above it: a keyed row, or one
  // above it or the header with something in its first column, as a
  // title, as tableEntries ends a run at each row with a key's cell
  const endsRun = (r: number) => !!grid.gap?.(r) || (r > top ? every.keyed(r) : !!grid.text(r, 0)?.trim());
  // The row of the cell below a cell's that continues it, in a row with no
  // key, as an estimate's standard error under it, past rows with no key
  // that lack its column; or -1, as a keyed row ends the run
  const nextBelow = (r: number, c: number) => {
    if (!hasCell(r, c)) return -1;
    for (let k = r + 1; k < grid.length && !endsRun(k); k++) if (hasCell(k, c)) return k;
    return -1;
  };
  const cellField = (r: number, c: number): Field => {
    const known = cellFields.get(r * width + c);
    if (known) return known;
    // From the last of its run up, so a long run of rows with no key needs
    // no recursion as deep
    const run = [r];
    for (let k = nextBelow(r, c); k >= 0 && !cellFields.has(k * width + c); k = nextBelow(k, c)) run.push(k);
    const after = nextBelow(run.at(-1)!, c);
    let below = after >= 0 ? cellFields.get(after * width + c) : undefined;
    const heading = under(c);
    for (let i = run.length - 1; i >= 0; i--) {
      const k = run[i];
      const field: Field = { value: valueAt(k, c), line: grid.line(k), ...grid.extra?.(k, c), ...spanOf(k, c),
        ...(k > start && heading ? { heading } : {}),
        ...(k > start && c === 0 && labelled ? { rowLabel: true } : {}), ...(below ? { below } : {}) };
      cellFields.set(k * width + c, field);
      below = field;
    }
    return below!;
  };
  // What a field of a keyed row has beside its cell's: the cell below it
  const belowOf = (r: number, c: number) => {
    const k = nextBelow(r, c);
    return k >= 0 ? { below: cellField(k, c) } : {};
  };
  // Each field once, as the eager reader's are one object each
  const leaves = new Map<number, FlatField>();
  const leaf = (r: number, c: number): FlatField => {
    const at = r * width + c;
    let field = leaves.get(at);
    if (!field) leaves.set(at, field = { ...rowField(r, c), parent: keys.key(r), name: colKeys[c - 1] });
    return field;
  };
  // A format alias's field, its own object, as the eager reader's is a
  // copy of its cell's
  const aliasLeaves = new Map<number, FlatField>();
  const aliasLeaf = (r: number, c: number): FlatField => {
    const at = r * width + c;
    let field = aliasLeaves.get(at);
    if (!field) aliasLeaves.set(at, field = { ...rowField(r, c), alias: 'format', parent: keys.key(r), name: aliasName[c] });
    return field;
  };
  // A row's field of a column, its value's and its cell's below it
  function rowField(r: number, c: number): Field {
    const address = grid.address?.(r, c) ?? columnLetters(c) + (r - grid.firstCellRow + 1);
    return { value: valueAt(r, c), line: grid.line(r), address, ...grid.extra?.(r, c), ...spanOf(r, c), ...belowOf(r, c) };
  }
  // Whether a row has something in the column past the header, which one
  // cut short isn't read to
  const filledBeyond = (r: number, c = beyond) => r !== cutRow && !!grid.text(r, c)?.trim();
  // Each key's first row with something in the column past the header,
  // where a key is given again, by the key's first row, which gives its
  // format alias there, and those rows that aren't their keys' first, in
  // order, where the alias is listed, as the eager reader reads a table
  // row by row
  let beyondRows: { rows: Map<number, number>; later: number[] } | undefined;
  const beyondByKey = () => {
    if (beyondRows) return beyondRows;
    const rows = new Map<number, number>(), later: number[] = [];
    for (let r = top + 1; r <= end; r++) {
      if (!keys.keyed(r) || !filledBeyond(r)) continue;
      const first = keys.first(r);
      if (rows.has(first)) continue;
      rows.set(first, r);
      if (first !== r) later.push(r);
    }
    return beyondRows = { rows, later };
  };
  // The row whose cell past the header gives a key's format alias there,
  // by the key's first row, or -1
  const beyondRow = (first: number) => (repeated ? beyondByKey().rows.get(first) ?? -1 : filledBeyond(first) ? first : -1);
  // The dot between a row's key and a format alias's name: the last, as a
  // nameless column's has none, or the first, as a Stata matrix's rows'
  // keys have none
  const aliasDot = (key: string) => (twoLevels ? key.indexOf('.') : key.lastIndexOf('.'));
  // Whether a key is a format alias's: a row's key and the alias's name,
  // which no other cell's
  // key is (see above), but a key with a dot whose row isn't one, as row
  // `a._C`'s own or column `b._C`'s
  const isAlias = (key: string) => {
    const dot = aliasDot(key);
    return dot >= 0 && aliasCol.has(key.slice(dot + 1)) && rowIndex.get(key.slice(0, dot)) !== undefined;
  };
  // The cell a format alias's key names, as r * width + c, or -1
  const aliasOfKey = (key: string): number => {
    const dot = aliasDot(key);
    const c = dot < 0 ? undefined : aliasCol.get(key.slice(dot + 1));
    const first = c === undefined ? undefined : rowIndex.get(key.slice(0, dot));
    if (first === undefined) return -1;
    const r = c === beyond ? beyondRow(first) : isRead(first, c!) ? first : -1;
    return r < 0 ? -1 : r * width + c!;
  };
  // Its values' keys, in the eager reader's order, with the format
  // aliases' or not: each key's row's, each alias after its column's, and
  // one past the header after them, in the row that gives it
  function* valueKeys(aliases: boolean, may?: (name: string) => boolean): Generator<string> {
    // Its columns' names, those that may be looked for, where that's asked
    const columns: number[] = [];
    for (let c = 1; c <= colKeys.length; c++) if (firstCol[c] === c ? !may || may(colKeys[c - 1]) : aliases && firstAlias(c)) columns.push(c);
    if (may && !single && !columns.length) return;
    const later = aliases && beyond >= 0 && repeated ? beyondByKey().later : undefined;
    const beyondName = aliases && beyond >= 0 ? '.' + aliasName[beyond] : undefined;
    let next = 0;
    for (const r of order) {
      if (later) while (next < later.length && later[next] < r) yield keys.key(later[next++]) + beyondName;
      const key = keys.key(r);
      if (single && !lost.has(r * width)) yield key;
      for (const c of columns) {
        if (!isRead(r, c)) break;
        if (firstCol[c] === c && !lost.has(r * width + c)) yield key + '.' + colKeys[c - 1];
        if (aliases && firstAlias(c)) yield key + '.' + aliasName[c];
      }
      if (beyondName && beyondRow(r) === r) yield key + beyondName;
    }
    if (later) while (next < later.length) yield keys.key(later[next++]) + beyondName;
  }
  const shorthand = new Map<number, FlatField>();
  // Of each key two cells give, the first's, by the key, which the eager
  // reader keeps, as r * width + c, column 0 a row's key alone; and the
  // others, which it warns of, each with its key, in the eager reader's
  // order, row by row, a row's key alone before its columns
  const won = new Map<string, number>();
  const lost = new Map<number, string>();
  // And of each of those cells, the first's, by the cell, which a later
  // row of its key, or a later column of its heading, is compared with
  const winnerOf = new Map<number, number>();
  for (const [key, cells] of collide ?? []) {
    cells.sort((a, b) => a.r - b.r);
    const first = cells[0].r * width + cells[0].c;
    won.set(key, first);
    for (const { r, c } of cells) winnerOf.set(r * width + c, first);
    for (const { r, c } of cells.slice(1)) lost.set(r * width + c, key);
  }
  const lostInOrder = [...lost.keys()].sort((a, b) => a - b);
  // The cell a value's key names, as r * width + c, at each dot a row's
  // key before it and a column's after, of which only one can be both
  // (see above), or -1
  const cellOfKey = (key: string): number => {
    for (let dot = key.indexOf('.'); dot >= 0; dot = dotted ? key.indexOf('.', dot + 1) : -1) {
      const row = rowIndex.get(key.slice(0, dot));
      const c = colIndex.get(key.slice(dot + 1));
      if (row !== undefined && c !== undefined && isRead(row, c)) return row * width + c;
    }
    return -1;
  };
  // A key two cells give, as the first's (see won), its key alone's that
  // of its row's one column's cell
  const shorthandOf = (r: number) => {
    let field = shorthand.get(r);
    if (!field) shorthand.set(r, field = rowField(r, 1));
    return field;
  };
  const flatValues = new LazyMap<FlatField>(key => {
    const first = won.get(key);
    if (first !== undefined) return first % width ? leaf(Math.floor(first / width), first % width) : shorthandOf(first / width);
    const r = rowIndex.get(key);
    if (r !== undefined && single) return shorthandOf(r);
    const at = cellOfKey(key);
    if (at >= 0) return leaf(Math.floor(at / width), at % width);
    const alias = aliasCol.size ? aliasOfKey(key) : -1;
    return alias < 0 ? undefined : aliasLeaf(Math.floor(alias / width), alias % width);
  }, () => valueKeys(true), key => won.has(key) || (single && rowIndex.get(key) !== undefined) || cellOfKey(key) >= 0 || aliasCol.size > 0 && aliasOfKey(key) >= 0);
  // A table one of whose rows' keys is a statistic's name is read by
  // column too, as tableEntries reads a Stata matrix: each column, but
  // one a row's key names, a row of its own, its fields each keyed row's
  // cell in it, the first of a key given twice marked as given twice
  // Each column row's key and column, in order: by each column past the
  // keys', the bound's past the header too (see last), its variable, where no other column's is the same, and its
  // equation and variable, where its heading has both; the first of a key
  // given twice, but none a row's key gives
  const columnRows = new Map<string, number>();
  const beyondFilled = (c: number) => {
    for (let r = top + 1; r <= end; r++) if (keys.keyed(r) && filledBeyond(r, c)) return true;
    return false;
  };
  if (transposed) {
    const variables: { c: number; variable: string; equation?: string }[] = [];
    const counts = new Map<string, number>();
    for (let c = 1; c <= last; c++) {
      const raw = under(c);
      const name = raw || (span[c] ? '_' + letters(c) : grid.blankName(c));
      const split = !twoLevels && colon && raw ? name.indexOf(':') : -1;
      const variable = split < 0 ? name : name.slice(split + 1);
      counts.set(keyName(variable), (counts.get(keyName(variable)) ?? 0) + 1);
      variables.push({ c, variable, equation: twoLevels ? header[c]?.trim() : split < 0 ? undefined : name.slice(0, split) });
    }
    for (const { c, variable, equation } of variables) {
      // One of a cell read
      if (over && !(c > headerLast ? beyondFilled(c) : order.some(r => isRead(r, c)))) continue;
      for (const key of [counts.get(keyName(variable)) === 1 ? keyName(variable) : undefined, equation ? keyName(equation) + '.' + keyName(variable) : undefined]) {
        if (key !== undefined && !columnRows.has(key) && rowIndex.get(key) === undefined) columnRows.set(key, c);
      }
    }
  }
  const columnLine = twoLevels ? grid.line(start) : headerLine;
  const columnCache = new Map<number, ValueRow>();
  const columnRow = (c: number): ValueRow => {
    let row = columnCache.get(c);
    if (row) return row;
    const fields = new Map<string, Field>();
    // Its cells as the values' fields, but a column past the header's, which
    // gives no value, only in a row with something there
    const past = c > headerLast;
    for (let r = top + 1; r <= end; r++) {
      if (!keys.keyed(r) || (past ? !filledBeyond(r, c) : !isRead(r, c))) continue;
      const key = keys.key(r);
      const had = fields.get(key);
      fields.set(key, had ? { ...had, duplicate: true } : past ? rowField(r, c) : leaf(r, c));
    }
    const first = fields.values().next().value!;
    const cell = grid.place ? grid.place(start, c) : first.cell;
    columnCache.set(c, row = { fields, line: columnLine, ...(cell !== undefined ? { cell } : {}), column: true });
    return row;
  };
  // A key's first row's, r, fields, `field` making each from its column
  // and whether it's a format alias, in order: each column's, the first
  // of a key's marked as given twice where a later column has the key,
  // each alias after its column's, and the one past the header where the
  // row has something there, as the eager reader's row has where a later
  // row of its key gives it
  const rowFields = (r: number, fields: Map<string, Field>, field: (c: number, alias: boolean) => Field) => {
    for (let c = 1, n = columnsOf(r); c <= n; c++) {
      const name = colKeys[c - 1];
      fields.set(name, firstCol[c] === c ? field(c, false) : { ...fields.get(name)!, duplicate: true });
      if (aliasName[c]) fields.set(aliasName[c]!, firstAlias(c) ? field(c, true) : { ...fields.get(aliasName[c]!)!, duplicate: true });
    }
    if (beyond >= 0 && filledBeyond(r)) fields.set(aliasName[beyond]!, field(beyond, true));
    // One whose alias an earlier column has
    else if (last > headerLast && aliasName[last] && !firstAlias(last) && filledBeyond(r, last)) fields.set(aliasName[last]!, { ...fields.get(aliasName[last]!)!, duplicate: true });
  };
  // A row's fields, each made, a later row of a key's too
  const fieldsOf = (r: number) => {
    const fields = new Map<string, Field>();
    rowFields(r, fields, c => rowField(r, c));
    return fields;
  };
  const rowCache = new Map<number, ValueRow>();
  // A key's first row, which gives a row only where the header names a
  // column past the keys', as the eager reader gives none of no fields
  const rowOf = (key: string) => (colKeys.length ? rowIndex.get(key) : undefined);
  const flatRows = new LazyMap<ValueRow>(key => {
    const r = rowOf(key);
    if (r === undefined) {
      const c = columnRows.get(key);
      return c === undefined ? undefined : columnRow(c);
    }
    let row = rowCache.get(r);
    if (!row) {
      const fields = new Map<string, Field>();
      rowFields(r, fields, (c, alias) => (alias ? { ...rowField(r, c), alias: 'format' } : rowField(r, c)));
      // Its key's cell, as a sheet's, or its first field's, as a .dta
      // row's, as the eager reader's
      const cell = grid.place ? grid.place(r, 0) : fields.values().next().value?.cell;
      rowCache.set(r, row = { fields, line: grid.line(r), ...(cell !== undefined ? { cell } : {}) });
    }
    return row;
  }, function* () {
    if (colKeys.length) for (const r of order) yield keys.key(r);
    yield* columnRows.keys();
  }, key => rowOf(key) !== undefined || columnRows.has(key));
  // A value's, as peekRow's, none of a format alias's, which only entry()
  // finds (see readValues)
  const peekValue = (key: string): Value | undefined => {
    const first = won.get(key);
    const r = rowIndex.get(key);
    const at = first !== undefined ? first + (first % width ? 0 : 1) : r !== undefined && single ? r * width + 1 : cellOfKey(key);
    return at < 0 ? undefined : values.get(at) ?? grid.value(Math.floor(at / width), at % width);
  };
  // A keyed row's fields' values, for a comparison with another file's,
  // made without the objects a row kept has (see LazyTable.peekRow)
  let lastOnly: ReadonlySet<string> | undefined;
  let onlyColumns: number[] = [];
  const peekRow = (key: string, only?: ReadonlySet<string>): ValueRow | undefined => {
    const r = rowOf(key);
    if (r === undefined) {
      // A column's row only as one, as a comparison of rows skips it,
      // not its every keyed row's field
      if (columnRows.has(key)) return { fields: new Map(), line: columnLine, column: true };
      return flatRows.get(key);
    }
    const kept = rowCache.get(r);
    if (kept) return kept;
    const fields = new Map<string, Field>();
    const field = (c: number): Field => ({ value: values.get(r * width + c) ?? grid.value(r, c), line: grid.line(r) });
    if (only) {
      // The columns of those names, found once for the rows of one file's
      if (only !== lastOnly) {
        lastOnly = only;
        onlyColumns = [...colIndex.values(), ...aliasCol.values()].filter(c => only.has(aliasName[c] ?? '') || firstCol[c] === c && only.has(colKeys[c - 1])).sort((a, b) => a - b);
      }
      for (const c of onlyColumns) {
        if (c <= colKeys.length && !isRead(r, c)) break;
        if (firstCol[c] === c && only.has(colKeys[c - 1])) fields.set(colKeys[c - 1], field(c));
        if (firstAlias(c) && (c !== beyond || filledBeyond(r))) fields.set(aliasName[c]!, field(c));
      }
    } else rowFields(r, fields, field);
    return { fields, line: grid.line(r) };
  };
  // The cell of a value's key, as flatValues finds it, but a format
  // alias's, or -1: column 0 a one-column table's row's key alone, and of
  // a key two cells give, the first's
  const placeOf = (key: string): number => {
    const first = won.get(key);
    if (first !== undefined) return first;
    const r = single ? rowIndex.get(key) : undefined;
    return r === undefined ? cellOfKey(key) : r * width;
  };
  const marks = (rows: boolean): KeyMarks => {
    const cells = new CellMarks(grid.length, width, colKeys.length);
    const place = (key: string) => (rows ? (rowIndex.get(key) ?? -1) * width : placeOf(key));
    return {
      get(key) {
        const at = place(key);
        return at < 0 ? 0 : cells.get(at);
      },
      set: (key, mark) => cells.set(place(key), mark),
      setCell: (r, c, mark) => cells.set(r * width + c, mark),
    };
  };
  // Where a row's key is a value's too, of another row and a column, as
  // row `a.b` is row `a`'s column `b`, by the row's own place, the value's,
  // so the key has one conflict: looked for where a table has a conflict
  let rowMeets: Map<number, number> | undefined;
  const rowPlace = (r: number): number => {
    if (dotted && !rowMeets) {
      rowMeets = new Map();
      for (const r of order) {
        const key = keys.key(r);
        const at = key.includes('.') ? placeOf(key) : -1;
        if (at >= 0) rowMeets.set(r * width, at);
      }
    }
    return rowMeets?.get(r * width) ?? r * width;
  };
  // A key's later rows, and a heading's later columns, which the eager
  // reader warns of as it reads them, row by row, in its order: a value
  // the same as the first row's is warned of, one that differs shows its
  // shortcode, as does a row with a field that does; and a later column's
  // value of a key is warned of, the first column's used, the same or not
  let whole: TableRepeats | undefined;
  const repeatsOf: LazyTableParts['repeats'] = (taken, given) => (taken || given ? findRepeats(taken, given) : whole ??= findRepeats());
  const findRepeats = (taken?: (key: string) => boolean, given?: GivenBefore): TableRepeats => {
    const found: TableRepeats = { repeats: 0, differing: 0, told: [] };
    if (!repeated && !repeatedCols.length && !lost.size && !given) return found;
    // By its place, the value of a key an earlier table gives, with which
    // its every cell here is compared, and by its key's first row, the
    // fields so far of a row one does; and each such row that differs, by
    // its place, its fields that do
    const before = new Map<number, Field>();
    for (const [key, field] of given?.values ?? []) before.set(placeOf(key), field);
    const rowsBefore = new Map<number, Map<string, Field>>();
    for (const [key, fields] of given?.rows ?? []) rowsBefore.set(rowIndex.get(key)!, fields);
    const rowsDiffer = new Map<number, { was: Field; is: Field }>();
    // The cells of keys' first rows that give a key given before
    const givenBefore = before.size ? new Set([...lost.keys(), ...before.keys()]) : lost;
    const inOrder = before.size ? [...givenBefore.keys()].sort((a, b) => a - b) : lostInOrder;
    // The later row that first gave each key another value, or its row one
    // with a field that differs, by the place of the key: a value's as its
    // row plus one, a row's as less than 0
    const later = new CellMarks(grid.length, width, colKeys.length);
    // The cell that holds the key a key's first row's cell gives, by its
    // row and column, column 0 a one-column table's row's key alone: the
    // first cell of the key where two give it (see won), else its own, as
    // r * width + c
    const holder = (first: number, c: number) => {
      const at = first * width + c;
      return winnerOf.size ? winnerOf.get(at) ?? at : at;
    };
    const keyAt = (r: number, c: number) => keys.key(r) + (c ? '.' + colKeys[c - 1] : '');
    // Where the cell `held`, as holder gives it, and row r's of column c
    // give a key, by their cells' addresses, as a .dta file's, or lines; a
    // row's key alone by its one column's cell, as the eager reader's is
    const placed = (r: number, c: number) => ({ line: grid.line(r), cell: grid.extra?.(r, c || 1).cell });
    const places = (held: number, r: number, c: number) => bothPlaces(before.get(held) ?? placed(Math.floor(held / width), held % width), placed(r, c));
    const heldValue = (held: number) => before.get(held)?.value ?? grid.value(Math.floor(held / width), held % width || 1);
    const valueMessage = (prefix: string, held: number, r: number, c: number) => 'Value `' + prefix + keyAt(r, c) + '` is given twice, at ' + places(held, r, c)
      + ', as ' + shownText(heldValue(held)) + ' and ' + shownText(grid.value(r, c || 1)) + ', so it shows its shortcode.';
    // A value of a key given again alike, or a later column's, which a
    // heading given again gives
    const twice = (held: number, r: number, c: number) => { if (found.repeats++ < MAX_REPEAT_WARNINGS) tell(true, held, r, c); };
    // Its message, apart, as a function's variables that one made in it
    // reads are kept for each call, made or not
    const tell = (same: boolean, held: number, r: number, c: number) => {
      found.told.push({ same, text: prefix => (same ? 'Value `' + prefix + keyAt(r, c) + '` is given twice, at ' + places(held, r, c) + '; the first is used.' : valueMessage(prefix, held, r, c)) });
    };
    // Whether two cells give the same value, neither kept where the grid
    // can't tell, as a panel's are many
    const same = (first: number, r: number, c: number) => grid.same?.(first, r, c) ?? sameValue(grid.value(first, c), grid.value(r, c));
    // Whether the cell `held` and row r's of column c give the same value
    const sameAs = (held: number, r: number, c: number) => {
      const hr = Math.floor(held / width), hc = held % width || 1;
      return hc === c && !(before.size && before.has(held)) ? same(hr, r, c) : sameValue(heldValue(held), grid.value(r, c));
    };
    // A later cell's value of a key, row r's of column c, 0 its key alone,
    // compared with the cell `held` that gave it first
    const again = (held: number, r: number, c: number) => {
      if (sameAs(held, r, c || 1)) twice(held, r, c);
      else if (!later.get(held) && !taken?.(keyAt(r, c))) {
        later.set(held, r + 1);
        if (found.differing++ < MAX_REPEAT_WARNINGS) tell(false, held, r, c);
      }
    };
    // The cells of a field of a key's rows that differ, the key's first
    // row's or, of its format alias past the header, the first's with
    // something there, and row r's: of its fields, a heading's first
    // column's and each format alias's, a later column of a heading's own
    // key none of the row's, then the alias past the header, the last field
    // both rows give; or undefined where none does
    const differing = (first: number, r: number): { held: number; c: number } | undefined => {
      for (let c = 1, n = columnsOf(r); c <= n; c++) if ((firstCol[c] === c || firstAlias(c)) && !same(first, r, c)) return { held: first * width + c, c };
      if (beyond < 0 || !filledBeyond(r)) return undefined;
      const had = beyondRow(first);
      return had < r && !same(had, r, beyond) ? { held: had * width + beyond, c: beyond } : undefined;
    };
    // A key's first row's cells other than the first that give a key, and
    // its later columns of a heading given again, each warned of, in the
    // eager reader's order, its key alone before its columns
    let nextLost = 0;
    const firstRow = (r: number) => {
      const past = (r + 1) * width;
      const hasLost = nextLost < inOrder.length && inOrder[nextLost] < past;
      if (!hasLost) {
        if (found.repeats >= MAX_REPEAT_WARNINGS && r !== cutRow) found.repeats += repeatedCols.length;
        else for (const c of repeatedCols) if (isRead(r, c)) twice(holder(r, firstCol[c]), r, c);
        return;
      }
      let next = 0;
      for (let c = 0, n = columnsOf(r); c <= n; c++) {
        if (nextLost < inOrder.length && inOrder[nextLost] === r * width + c) {
          nextLost++;
          again(holder(r, c), r, c);
        } else if (next < repeatedCols.length && repeatedCols[next] === c) {
          next++;
          twice(holder(r, firstCol[c]), r, c);
        }
      }
    };
    // A row r of a key whose row an earlier table gives, `had` its fields so
    // far, by its place; apart, as tell is
    const rowAgain = (had: Map<string, Field>, at: number, r: number) => {
      const fields = fieldsOf(r);
      const differs = later.get(at) ? undefined : disagreement(had, fields);
      if (differs !== undefined) {
        rowsDiffer.set(at, { was: had.get(differs)!, is: fields.get(differs)! });
        later.set(at, -(r + 1));
      }
      for (const [name, field] of fields) if (!had.has(name)) had.set(name, field);
    };
    for (let r = top + 1; r <= end; r++) {
      if (!keys.keyed(r)) continue;
      const first = repeated ? keys.first(r) : r;
      if (first === r) firstRow(r);
      else {
        if (single) again(holder(first, 0), r, 0);
        for (let c = 1, n = columnsOf(r); c <= n; c++) {
          if (firstCol[c] === c) again(holder(first, c), r, c);
          else twice(holder(first, firstCol[c]), r, c);
        }
      }
      // One an earlier table's conflict has too is found there first
      const had = rowsBefore.size ? rowsBefore.get(first) : undefined;
      if (!had && first === r) continue;
      const at = rowPlace(first);
      if (had) {
        rowAgain(had, at, r);
        continue;
      }
      if (!later.get(at) && differing(first, r)) later.set(at, -(r + 1));
    }
    if (!later.any) return found;
    const markOf = (key: string) => {
      const at = placeOf(key);
      const r = at < 0 ? rowIndex.get(key) : undefined;
      return r !== undefined ? later.get(rowPlace(r)) : at < 0 ? 0 : later.get(at);
    };
    found.conflicts = {
      has: key => markOf(key) !== 0,
      at: (r, c) => later.get(holder(r, c)) !== 0,
      message(key, prefix) {
        const mark = markOf(key);
        if (!mark) return undefined;
        const r = Math.abs(mark) - 1, first = keys.first(r);
        if (mark < 0) {
          // Its own first row's, not one an earlier table gives as a value
          const both = rowsDiffer.get(rowPlace(first));
          const { held, c } = both ? { held: 0, c: 0 } : differing(first, r)!;
          return 'Row `' + prefix + key + '` is given twice, at ' + (both ? bothPlaces(both.was, both.is) : bothPlaces(placed(Math.floor(held / width), held % width), placed(r, c))) + ', with different values, so it shows its shortcode.';
        }
        const own = keys.key(r);
        const c = key === own ? 0 : colIndex.get(key.slice(own.length + 1))!;
        return valueMessage(prefix, holder(first, c), r, c);
      },
      // By the later row that first gave each another value, as the eager
      // reader finds them, its values' keys before its own
      *keys() {
        for (let r = top + 1; r <= end; r++) {
          if (!keys.keyed(r)) continue;
          const first = repeated ? keys.first(r) : r;
          if (first === r && !givenBefore.size && !rowsBefore.size) continue;
          for (let c = single ? 0 : 1; c <= colKeys.length; c++) {
            if ((first === r ? givenBefore.has(r * width + c) : firstCol[c] === c) && later.get(holder(first, c)) === r + 1) yield keyAt(r, c);
          }
          if (later.get(rowPlace(first)) === -(r + 1)) yield keys.key(r);
        }
      },
    };
    return found;
  };
  // Every cell by its address, the header's and the key column's too
  const cells = new LazyMap<Field>(address => {
    const at = cellAt(address, grid);
    return at < 0 ? undefined : cellField(Math.floor(at / grid.stride), at % grid.stride);
  }, () => cellAddresses(grid));
  // Its fields' names, a column row's its keyed rows' keys, for a values
  // file line's defaults, made the first time they're asked for
  let columns: Set<string> | undefined;
  // Its columns' names, for a missing key's warning (see missingHint), as
  // tableEntries gives them where it finds the header
  const headers: HeaderName[] = [];
  if (headerRow === undefined) {
    // Its one column past the keys' the header has a cell of, as a
    // key,value file's first line, where it has one
    const own = header.flatMap((_, c) => (c > 0 && grid.has(top, c) ? [c] : []));
    const data = own.length === 1 && plainValue(header[own[0]].trim()).kind === 'number';
    const row = every.rows ? every.key(every.order[0]) : undefined;
    header.forEach((cell, c) => {
      const name = cell.trim();
      if (name) headers.push({ name: keyName(name), data, ...(row ? { row } : {}), ...(c === 0 ? { keys: true as const } : {}) });
    });
  }
  // Its columns' keys, which a row gives, none where no row has a key, as
  // the eager reader's rows give none, with its format aliases', the one
  // past the header where a key's first row has something there
  const fieldNamesOf = () => {
    if (!order.length) return new Set<string>();
    // Of a table cut short in its first row, those read
    const read = (c: number) => order[0] !== cutRow || c <= cutColumns;
    const names = new Set([...colKeys.filter((_, i) => read(i + 1)), ...aliasName.filter((name, c): name is string => !!name && c !== beyond && read(c))]);
    if (beyond >= 0 && order.some(r => filledBeyond(r))) names.add(aliasName[beyond]!);
    // A column row's fields, each keyed row's, but the column past the
    // header's, only those with something there
    let least = 0;
    for (const c of new Set(columnRows.values())) {
      if (c > headerLast) for (const key of columnRow(c).fields.keys()) names.add(key);
      else if (!least || c < least) least = c;
    }
    // The first such column's, as a row cut short gives the first alone
    if (least) for (const r of order) if (isRead(r, least)) names.add(keys.key(r));
    return names;
  };
  // Whether one of its keys' first parts is `top` (see LazyTable.hasTop):
  // a row's key, where none has a dot, else the first part of one, those
  // made once, or a column row's
  let dottedTops: Set<string> | undefined, columnTops: Set<string> | undefined;
  const hasTop = (top: string) => {
    if (dotted ? (dottedTops ??= new Set(Array.from(order, r => firstPart(keys.key(r))))).has(top) : rowIndex.get(top) !== undefined) return true;
    return columnRows.size > 0 && (columnTops ??= new Set([...columnRows.keys()].map(firstPart))).has(top);
  };
  const fields: TableView['fields'] = [];
  for (let c = 1; c <= colKeys.length; c++) {
    if (firstCol[c] === c) fields.push({ name: colKeys[c - 1], c, alias: false });
    if (firstAlias(c)) fields.push({ name: aliasName[c]!, c, alias: true });
  }
  if (beyond >= 0) fields.push({ name: aliasName[beyond]!, c: beyond, alias: true });
  const flat: FlatValues & { lazy: LazyTable } = { values: flatValues, lists: new Map(), rows: flatRows, warnings: [], cells, headers, lazy: { get columns() { return columns ??= fieldNamesOf(); }, peekRow, peekValue, marks, ...(dotted ? {} : { split: { columns: new Set(colKeys), single } }), ...(aliasCol.size ? { alias: isAlias, valueKeys: () => valueKeys(false) } : {}), keysEnding: may => valueKeys(false, may), endings: () => (single ? undefined : endingsOf([...colKeys, ...aliasCol.keys()])), *tops() {
    for (const r of order) yield firstPart(keys.key(r));
    for (const key of columnRows.keys()) yield firstPart(key);
  }, hasTop, view: { grid, order, keys, key: keys.key, row: key => rowIndex.get(key), names: colKeys, firstCol, column: colIndex, fields, gives: (r, c) => (c === beyond ? filledBeyond(r) : isRead(r, c)), ragged: cutRow >= 0, single, dotted, hasTop, aliases: aliasCol, columnRows,
    value: (r, c) => values.get(r * width + c) ?? grid.value(r, c) } satisfies TableView } };
  const rowGiven = (key: string) => {
    const r = rowIndex.get(key)!;
    const fields = fieldsOf(r);
    // Its format alias past the header, of the first of its rows to give it
    const at = beyond >= 0 ? beyondRow(r) : -1;
    if (at > r) fields.set(aliasName[beyond]!, rowField(at, beyond));
    return fields;
  };
  return { flat, repeats: repeatsOf, rowGiven, cellField, cost, over, modelsummary };
}

export function flattenTable(text: string, delimiter: ',' | '\t', headerRow?: number): FlatValues {
  const content = text.replace(/^\uFEFF/, '');
  const forced = new Map<number, Set<number>>();
  const excelText = (r: number, c: number) => {
    const columns = forced.get(r) ?? new Set();
    columns.add(c);
    forced.set(r, columns);
  };
  let truncated = false;
  let parsed: string[][];
  let lines: Int32Array;
  if (lazyTables) {
    // A plain table, its cells kept as their places in its text, found
    // only as asked for; else its cells' strings, as parseCsv gives them
    const cells = scanCsv(content, delimiter, { excelText, truncate: { cells: MAX_TABLE_VALUES } });
    const lazy = lazyTable(csvGrid(cells, forced), headerRow);
    if ('eager' in lazy) readEagerly(lazy.eager);
    else {
      if (cells.truncated) lazy.warnings.push('The table has more than ' + MAX_TABLE_VALUES + ' cells, so its first ' + cells.length + ' rows, counting any header row, were read.');
      if (headerRow !== undefined && headerRow !== NO_HEADER && headerRow >= cells.length) lazy.warnings.push(noHeaderRow(headerRow));
      return lazy;
    }
    parsed = Array.from({ length: cells.length }, (_, r) => Array.from({ length: cells.width(r) }, (_, c) => cells.text(r, c)));
    lines = cells.lines;
    truncated = cells.truncated;
  } else {
    parsed = parseCsv(content, delimiter, { excelText, truncate: { cells: MAX_TABLE_VALUES, truncated: () => { truncated = true; } } });
    // The line each row starts on: one per row before it, and one per line
    // end inside its cells, which only a quoted cell holds
    lines = new Int32Array(parsed.length);
    for (let r = 1; r < parsed.length; r++) lines[r] = lines[r - 1] + 1 + lineEndsIn(parsed[r - 1]);
  }
  const rows = new Map<number, TableRow>();
  const cells = new Map<string, Field>();
  for (let r = 0; r < parsed.length; r++) {
    const line = lines[r];
    const row: TableRow = { line, cells: new Map() };
    parsed[r].forEach((cell, c) => {
      const value: Value = forced.get(r)?.has(c) ? { kind: 'string', text: cell } : plainValue(cell.trim());
      const field = { value, line };
      row.cells.set(c, { text: cell, field });
      cells.set(columnLetters(c) + (r + 1), field);
    });
    rows.set(r, row);
  }
  const budget = { left: MAX_TABLE_VALUES, over: false, headers: [] as HeaderName[] };
  const flat = flattenTree({ kind: 'object', entries: tableEntries(rows, headerRow, 0, c => String(c), budget) });
  flat.headers = budget.headers;
  if (truncated) flat.warnings.push('The table has more than ' + MAX_TABLE_VALUES + ' cells, so its first ' + parsed.length + ' rows, counting any header row, were read.');
  if (budget.over) flat.warnings.push('The table gives more than ' + MAX_TABLE_VALUES + ' values by row and column, so the rest weren\'t read.');
  if (headerRow !== undefined && headerRow !== NO_HEADER && !rows.has(headerRow)) flat.warnings.push(noHeaderRow(headerRow));
  return { ...flat, cells };
}

/** The warning of a header-row= past a table's last row, `headerRow` from 0 */
const noHeaderRow = (headerRow: number) => 'The table has no row ' + (headerRow + 1) + ', so header-row= gives no keys.';

/** How many line ends a row's cells hold, as \r\n, \r or \n */
function lineEndsIn(row: readonly string[]): number {
  let ends = 0;
  for (const cell of row) ends += cell.match(/\r\n?|\n/g)?.length ?? 0;
  return ends;
}

/** The .xlsx reader, of a bundle of its own (see xlsx-parser.ts),
 *  required the first time a document lists a workbook */
const xlsxParser = (): typeof import('./xlsx-parser') => require('./xlsx-parser');

/** A workbook's values as each header row reads them, by its bytes, which
 *  a cached file's read gives again unchanged, so the preview reads a
 *  workbook once, not on each keystroke; read lazily or not, as a test
 *  compares the two */
const workbookCache = new WeakMap<Uint8Array, Map<string, FlatValues>>();

/**
 * The values of an Excel workbook, `bytes`: each sheet's table (see
 * tableEntries), its first column holding each row's key, the row
 * `headerRow`, from 0, or its first past any title, naming its columns, as
 * `Results.age.estimate`, and its first sheet's also without the sheet's
 * name, as `age.estimate`. A number shows as Excel shows it (see
 * valueCell). Its cells by address too, as `Results.B2`, and the first
 * sheet's as `B2`. Read lazily where it can be (see lazyWorkbook).
 */
export function flattenWorkbook(bytes: Uint8Array, headerRow?: number): FlatValues | { error: string } {
  const cacheKey = String(headerRow) + (lazyTables ? '' : ' eager') + (workbookValues === MAX_TABLE_VALUES ? '' : ' ' + workbookValues);
  const cached = workbookCache.get(bytes)?.get(cacheKey);
  if (cached) return cached;
  let book: ValueWorkbook;
  try {
    book = xlsxParser().valueWorkbook(bytes);
  } catch (error) {
    return { error: (error as Error).message };
  }
  const keep = (result: FlatValues) => {
    let byHeader = workbookCache.get(bytes);
    if (!byHeader) workbookCache.set(bytes, byHeader = new Map());
    byHeader.set(cacheKey, result);
    return result;
  };
  if (lazyTables) {
    const lazy = lazyWorkbook(book, headerRow);
    if (!('eager' in lazy)) return keep(lazy);
    readEagerly(lazy.eager);
  }
  const read = xlsxParser().valueSheets(book);
  const budget = { left: workbookValues, over: false, headers: [] as HeaderName[] };
  const entries: [string, ValueTree][] = [];
  const warnings: string[] = [];
  const cells = new Map<string, { value: Value; line: number; cell: string }>();
  // The sheets by the name their keys have, lowercased, of which two
  // give the same keys, as `A B` and `A_B`, the first's used
  const sheetNames = new Map<string, string>();
  // The cells' keys lowercased, as readValues keeps them, of which the
  // first sheet's gives one where two sheets' names give the same key
  const seen = new Set<string>();
  const keepCell = (key: string, cell: { value: Value; line: number; cell: string }) => {
    if (seen.has(key.toLowerCase())) return;
    seen.add(key.toLowerCase());
    cells.set(key, cell);
  };
  read.sheets.forEach((sheet, index) => {
    const named = keyName(sheet.name).toLowerCase();
    const other = sheetNames.get(named);
    // The later sheet not read at all, so its keys and cells don't fill in
    // the first's blanks
    if (other !== undefined) {
      warnings.push(sameSheetKeys(other, sheet.name));
      return;
    }
    sheetNames.set(named, sheet.name);
    const rows = new Map<number, TableRow>();
    for (const cell of sheet.cells) {
      let row = rows.get(cell.r);
      if (!row) rows.set(cell.r, row = { line: -1, cells: new Map() });

      const at = sheetCell(sheet.name, cell.r, cell.c);
      const address = columnLetters(cell.c) + (cell.r + 1);
      const sheetKey = keyName(sheet.name) + '.' + address;
      const field = { value: cell.value, line: -1, cell: at, date: cell.date };
      row.cells.set(cell.c, { text: cell.display, field });
      keepCell(sheetKey, field);
      if (index === 0) keepCell(address, field);
    }
    if (rows.size === 0) return;
    const before = budget.headers.length;
    const table = tableEntries(rows, headerRow, undefined, columnLetters, budget, sheet.name);
    // Its column names under the sheet's name, as its keys are, and
    // without it for the first sheet only, whose keys are given so too
    const columns = budget.headers.splice(before);
    const prefix = keyName(sheet.name) + '.';
    pushAll(budget.headers, columns.map(header => ({ ...header, sheet: prefix, ...(header.row ? { row: prefix + header.row } : {}) })));
    if (index === 0) pushAll(budget.headers, columns);
    entries.push([sheet.name, { kind: 'object', entries: table, container: true }]);
    // The first sheet's keys without its name, before the other sheets',
    // so the first of two that give a key is the workbook's first
    if (index === 0) pushAll(entries, table);
  });
  const flat = flattenTree({ kind: 'object', entries });
  if (headerRow !== undefined && headerRow !== NO_HEADER && !read.sheets.some(sheet => sheet.cells.some(cell => cell.r === headerRow))) {
    warnings.push(noSheetRow(headerRow));
  }
  flat.warnings = [...warnings, ...flat.warnings];
  if (read.truncated) flat.warnings.push(workbookTruncated());
  if (budget.over) flat.warnings.push(workbookOverBudget());
  return keep({ ...flat, cells, headers: budget.headers });
}

/** The most values a workbook's sheets give by row and column, which a
 *  test sets lower (see setWorkbookValues) */
let workbookValues = MAX_TABLE_VALUES;

/** For a test: the most values a workbook gives, read eagerly or lazily,
 *  or, with none, MAX_TABLE_VALUES again */
export function setWorkbookValues(most = MAX_TABLE_VALUES): void {
  workbookValues = most;
}

/** A number format every number shows as a number in, as valueCell reads
 *  it: General, or 0 or 0.00, but not 00, an identifier's */
const PLAIN_NUMBER_FORMAT = /^(?:General|0(?:\.0+)?)$/;

/** A sheet's columns, A to XFD, by which a cell's place is r * this + c */
const MAX_XLSX_COLUMNS = 16384;

/** The warning of two sheets whose names give one key */
const sameSheetKeys = (first: string, later: string) => 'Sheets `' + first + '` and `' + later + '` give the same keys, as `' + keyName(later) + '`; the first\'s are used.';
/** The warning of a header-row= no sheet has a cell in, `headerRow` from 0 */
const noSheetRow = (headerRow: number) => 'No sheet has anything in row ' + (headerRow + 1) + ', so header-row= gives no keys.';
/** The warning of a workbook of more values than are read */
const workbookOverBudget = () => 'The workbook gives more than ' + workbookValues + ' values by row and column, so the rest weren\'t read.';
/** The warning of a workbook of more cells than are read */
const workbookTruncated = () => 'The workbook has more than ' + xlsxParser().MAX_VALUE_WORKBOOK_CELLS + ' cells, so the rest weren\'t read.';

/**
 * The row that names a sheet's columns where header-row= doesn't say, as
 * detectedHeader finds it of the eager reader's rows, each of whose cells
 * has something in it (see valueWorkbook): the first past any title, a
 * row of one cell, left of every cell below it, with a row of two below;
 * by its place among the sheet's rows that hold a cell (see sheetRowAt),
 * -1 of a sheet of none
 */
function sheetHeader(sheet: ValueSheetIndex): number {
  const { cellStart, cols } = sheet;
  const n = sheet.rowNumbers.length;
  // Whether a row has two cells, in it or a row below, and the first column
  // of a cell in it or a row below
  const wideBelow = new Uint8Array(n);
  const leftBelow = new Int32Array(n);
  for (let i = n - 1, left = Infinity, wide = false; i >= 0; i--) {
    const from = cellStart[i], to = cellStart[i + 1];
    left = Math.min(left, cols[from]);
    wide ||= to - from > 1;
    leftBelow[i] = left;
    wideBelow[i] = wide ? 1 : 0;
  }
  for (let i = 0; i < n; i++) {
    const from = cellStart[i], to = cellStart[i + 1];
    if (!wideBelow[i]) break;
    if (to - from === 1 && cols[from] <= leftBelow[i]) continue;
    return i;
  }
  return n ? 0 : -1;
}

/**
 * A sheet's table as a TableGrid (see lazyTable), its column `key`, that
 * of its rows' keys, the grid's first, so a column's letters, names and
 * cells' places are the sheet's, `key` columns right of the grid's; its
 * rows the sheet's that hold a cell, with one gap, a row of no cell,
 * between two the sheet has rows between, which ends a run of cells above
 * it, as the eager reader's gap between rows does, however many rows it
 * skips; so it takes a row or two a row that holds a cell, not one a row
 * of the sheet, of which a cell at A1048576 would make a million. A grid
 * row's cells' places are its row's in the sheet, and `gridRow` gives the
 * grid row of each row that holds a cell, by its place among them (see
 * sheetRowAt). Each cell's text and value made from the cell the reader keeps as
 * they're asked for (see valueCell).
 */
function sheetGrid(sheet: ValueSheetIndex, key: number): { grid: TableGrid; gridRow: Int32Array } {
  const parser = xlsxParser();
  const { rowNumbers, cellStart, cols } = sheet;
  const n = rowNumbers.length;
  // Each grid row's place among the sheet's rows that hold a cell, -1 of
  // a gap, and each of those rows' grid row
  const held = new Int32Array(2 * n);
  const gridRow = new Int32Array(n);
  let length = 0;
  let stride = 1;
  for (let i = 0; i < n; i++) {
    if (i > 0 && rowNumbers[i] > rowNumbers[i - 1] + 1) held[length++] = -1;
    gridRow[i] = length;
    held[length++] = i;
    stride = Math.max(stride, cols[cellStart[i + 1] - 1] - key + 1);
  }
  // A grid row's place among the sheet's rows that hold a cell, -1 of a
  // gap or a row past the last
  const rowOf = (r: number) => (r >= 0 && r < length ? held[r] : -1);
  // A grid row's row in the sheet, a gap's its first, a row past the
  // last's the one past the sheet's last, and header-row=none's row above
  // the first's, as tableEntries adds one, NO_HEADER
  const sheetRow = (r: number) => {
    if (r < 0) return NO_HEADER;
    if (r >= length) return rowNumbers[n - 1] + 1 + r - length;
    return held[r] >= 0 ? rowNumbers[held[r]] : rowNumbers[held[r - 1]] + 1;
  };
  // The last cell made, as its text, value and date are asked for in turn
  let last = -1;
  let made: ReturnType<typeof parser.valueCell> | undefined;
  const cell = (at: number) => {
    if (at !== last) {
      made = parser.valueCell(parser.cellObject(sheet.cells, at));
      last = at;
    }
    return made!;
  };
  const at = (r: number, c: number) => parser.rowCellAt(sheet, rowOf(r), c + key);
  // A cell's number where it shows as one whichever it is, in General or a
  // format of digits alone, told once of each format
  const { types, values, styles, formats } = sheet.cells;
  const plain: (boolean | undefined)[] = [];
  const numberOf = (i: number) => {
    if (types[i] !== 110 || !Number.isFinite(values[i])) return undefined;
    const { code } = formats[styles[i]];
    plain[styles[i]] ??= code === undefined || PLAIN_NUMBER_FORMAT.test(code);
    return plain[styles[i]] ? values[i] : undefined;
  };
  const isGeneral = formats.map(({ code }) => code === undefined || code === 'General');
  const letters = (c: number) => columnLetters(c + key);
  const prefix = keyName(sheet.name) + '.';
  const grid: TableGrid = {
    length,
    blankName: letters,
    letters,
    address: (r, c) => prefix + letters(c) + (sheetRow(r) + 1),
    stride,
    width(r) {
      const i = rowOf(r);
      return i < 0 ? 0 : Math.max(0, cols[cellStart[i + 1] - 1] - key + 1);
    },
    has: (r, c) => at(r, c) >= 0,
    text(r, c) {
      const i = at(r, c);
      return i < 0 ? undefined : cell(i).display;
    },
    value(r, c) {
      const i = at(r, c);
      return i < 0 ? { kind: 'missing' } : cell(i).value;
    },
    same(a, b, c) {
      const i = at(a, c), k = at(b, c);
      // None in either is one value, a missing one, which no cell's is
      if (i < 0 || k < 0) return i === k;
      const x = parser.cellObject(sheet.cells, i), y = parser.cellObject(sheet.cells, k);
      // Of one type and format, both the same, or two numbers that show as
      // numbers whichever they are, in General or a format of digits alone
      if (x.t !== y.t || x.z !== y.z) return undefined;
      if (x.v === y.v && x.w === y.w) return true;
      return x.t === 'n' && Number.isFinite(x.v) && Number.isFinite(y.v) && (x.z === undefined || PLAIN_NUMBER_FORMAT.test(x.z as string)) ? x.v === y.v : undefined;
    },
    number(r, c) {
      const i = at(r, c);
      return i < 0 ? undefined : numberOf(i);
    },
    general(r, c) {
      const i = at(r, c);
      return i >= 0 && isGeneral[styles[i]] ? numberOf(i) : undefined;
    },
    line: () => -1,
    extra(r, c) {
      const i = at(r, c);
      return { cell: sheetCell(sheet.name, sheetRow(r), c + key), ...(i >= 0 && cell(i).date ? { date: true } : {}) };
    },
    gap: r => rowOf(r) < 0,
    place: (r, c) => sheetCell(sheet.name, sheetRow(r), c + key),
    firstCellRow: 0,
  };
  return { grid, gridRow };
}

/** A workbook's keys that two or more of its sources give (see
 *  sharedKeys) */
interface SharedKeys {
  /** Whether two sources give one key, a value's or a row's of either */
  any: boolean;
  /** Whether an earlier source gives a source's key, so it's listed once */
  later(source: number, key: string, row: boolean): boolean;
  /** The source whose value or row a key two or more give has, or undefined
   *  of any other key */
  winner(key: string, row: boolean): number | undefined;
  /** Whether a source has a row whose key's row is another's */
  loses(source: number): boolean;
  /** Whether a key is a format alias's of one source and a value of another */
  aliased: boolean;
  /** A source's own keys that others give too: its values' that an earlier
   *  one gives, with that one's field, and its rows', but a column's */
  values(source: number): Map<string, Field>;
  rows(source: number): readonly string[];
}

/**
 * The keys two or more of a workbook's sources give, each source a table's
 * keys after its prefix, in the eager reader's order, as sheets `Trial` and
 * `Trial.2` both may give `Trial.2.x`, of the first's row `2` and the
 * second's `x`, or the first sheet without its name and a sheet `Notes`
 * both may give `Notes.source.n`. A key's first source gives it, as
 * flattenTree keeps the first, but a value before a format alias, and a row
 * before a column's; and each later one is warned of where the table's own
 * keys given twice are (see GivenBefore), as flattenTree warns of both as
 * it reaches them. Found without
 * listing a table's keys where no first part of its keys is the rest of a
 * longer prefix's start, as row `2` is of `Trial.2.`.
 */
function sharedKeys(sources: { flat: FlatValues & { lazy: LazyTable }; prefix: string }[]): SharedKeys {
  const none: SharedKeys = { any: false, later: () => false, winner: () => undefined, loses: () => false, aliased: false, values: () => new Map(), rows: () => [] };
  // Of each source, the first parts of its keys that would meet a longer
  // prefix's rest, as `2` of `Trial.` beside `Trial.2.`, each with those
  // sources
  const needs = new Map<number, Map<string, number[]>>();
  sources.forEach((longer, j) => sources.forEach((shorter, i) => {
    if (longer.prefix.length <= shorter.prefix.length || !longer.prefix.startsWith(shorter.prefix)) return;
    const top = firstPart(longer.prefix.slice(shorter.prefix.length));
    const tops = needs.get(i) ?? new Map<string, number[]>();
    needs.set(i, tops);
    const at = tops.get(top);
    if (at) at.push(j);
    else tops.set(top, [j]);
  }));
  // Each key two give, value's and row's, with its sources
  const values = new Map<string, Set<number>>();
  const rows = new Map<string, Set<number>>();
  const add = (map: Map<string, Set<number>>, key: string, i: number, j: number) => {
    const found = map.get(key) ?? new Set<number>();
    map.set(key, found.add(i).add(j));
  };
  let any = false;
  for (const [i, tops] of needs) {
    const { flat, prefix } = sources[i];
    // By their rest, which a key's start up to one of its dots is, so a key
    // is looked for only in the sources it meets, not in each of a thousand
    // sheets named as rows
    const met = new Map<string, number[]>();
    for (const top of flat.lazy.tops()) {
      for (const j of tops.get(top) ?? []) {
        const rest = sources[j].prefix.slice(prefix.length);
        const at = met.get(rest);
        if (at) at.push(j);
        else met.set(rest, [j]);
      }
      tops.delete(top);
      if (!tops.size) break;
    }
    if (!met.size) continue;
    // None of a key's dots past the longest rest's, as a key may have
    // thousands
    let longest = 0;
    for (const rest of met.keys()) longest = Math.max(longest, rest.length);
    for (const [own, map, row] of [[flat.values, values, false], [flat.rows, rows, true]] as const) {
      for (const key of own.keys()) {
        for (let dot = key.indexOf('.'); dot >= 0 && dot < longest; dot = key.indexOf('.', dot + 1)) {
          for (const j of met.get(key.slice(0, dot + 1)) ?? []) {
            const other = sources[j].flat;
            const rest = key.slice(dot + 1);
            const same = row ? other.rows.has(rest) : other.values.has(rest);
            if (same) add(map, prefix + key, i, j);
            any ||= same || (row ? other.values.has(rest) : other.rows.has(rest));
          }
        }
      }
    }
  }
  if (!values.size && !rows.size) return { ...none, any };
  // Each key's sources in order, and the one of them that gives it
  const winners = { values: new Map<string, number>(), rows: new Map<string, number>() };
  const given = sources.map(() => ({ values: new Map<string, Field>(), rows: [] as string[], loses: false }));
  const keyIn = (i: number, key: string) => key.slice(sources[i].prefix.length);
  let aliased = false;
  for (const [key, found] of values) {
    const all = [...found].sort((a, b) => a - b);
    const plain = all.filter(i => !sources[i].flat.lazy.alias?.(keyIn(i, key)));
    aliased ||= plain.length > 0 && plain.length < all.length;
    const winner = plain[0] ?? all[0];
    winners.values.set(key, winner);
    if (plain.length < 2) continue;
    const first = sources[winner].flat.values.get(keyIn(winner, key))!;
    for (const i of plain.slice(1)) given[i].values.set(keyIn(i, key), first);
  }
  for (const [key, found] of rows) {
    const all = [...found].sort((a, b) => a - b);
    const plain = all.filter(i => !sources[i].flat.lazy.view!.columnRows.has(keyIn(i, key)));
    const winner = plain[0] ?? all[0];
    winners.rows.set(key, winner);
    for (const i of all) given[i].loses ||= i !== winner;
    for (const i of plain) given[i].rows.push(keyIn(i, key));
  }
  return {
    any,
    aliased,
    loses: source => given[source].loses,
    winner: (key, row) => (row ? winners.rows : winners.values).get(key),
    later: (source, key, row) => {
      const found = (row ? rows : values).get(key);
      if (!found) return false;
      for (const other of found) if (other < source) return true;
      return false;
    },
    values: source => given[source].values,
    rows: source => given[source].rows,
  };
}

/**
 * A workbook's values (see flattenWorkbook), each sheet's table read
 * lazily (see lazyTable), its cells kept as the .xlsx reader read them (see
 * valueWorkbook), a few bytes a cell beside them; or why it's read
 * eagerly (see EagerReason): a sheet's table that isn't plain. Of more
 * values than MAX_TABLE_VALUES, the first are read, as the eager reader's
 * are, the table that has the last cut short there (see lazyTableParts),
 * and of a key two sheets give, the first's (see sharedKeys).
 */
function lazyWorkbook(book: ValueWorkbook, headerRow: number | undefined): (FlatValues & { lazy: LazyTable }) | { eager: EagerReason } {
  const parser = xlsxParser();
  const warnings: string[] = [];
  /** A sheet read: its name as a key's start, its column of keys, its
   *  table, where its header row has a cell, with the grid row of each of
   *  the sheet's rows that hold a cell (see sheetGrid), and its cells'
   *  fields of no table, by place */
  interface Part { sheet: ValueSheetIndex; key: string; first: boolean; column: number; table?: LazyTableParts; gridRow?: Int32Array; plain?: Map<number, Field>; left?: Map<number, Field>; empty?: boolean }
  const parts: Part[] = [];
  const sheetNames = new Map<string, string>();
  // The values the sheets may still give, and whether they give more, as
  // the eager reader stops partway through a row, its sheet's table cut
  // there (see lazyTableParts) and the later sheets' giving none
  let left = workbookValues;
  let over = false;
  for (const [index, sheet] of book.sheets.entries()) {
    const named = keyName(sheet.name).toLowerCase();
    const other = sheetNames.get(named);
    if (other !== undefined) {
      warnings.push(sameSheetKeys(other, sheet.name));
      continue;
    }
    sheetNames.set(named, sheet.name);
    if (!sheet.cols.length) continue;
    const part: Part = { sheet, key: keyName(sheet.name), first: index === 0, column: 0 };
    parts.push(part);
    const none = headerRow === NO_HEADER;
    // The header's place among the sheet's rows that hold a cell (see
    // sheetRowAt), -1 where header-row= names a row of none
    const top = none ? -1 : headerRow === undefined ? sheetHeader(sheet) : parser.sheetRowAt(sheet, headerRow);
    // No keys where header-row= names a row with no cell, as the eager
    // reader gives none, and links no cell to the one below it
    if (!none && top < 0) {
      part.plain = new Map();
      continue;
    }
    // Its keys' column: the first with a cell, in the header or below
    let column = Infinity;
    for (let i = Math.max(top, 0); i < sheet.rowNumbers.length; i++) column = Math.min(column, sheet.cols[sheet.cellStart[i]]);
    part.column = column;
    const { grid, gridRow } = sheetGrid(sheet, column);
    const table = lazyTableParts(grid, headerRow, none ? -1 : gridRow[top], left);
    if ('eager' in table) return table;
    part.table = table;
    part.gridRow = gridRow;
    part.empty = left === 0;
    over ||= table.over;
    left = Math.max(0, left - table.cost);
  }
  // The sheets that give keys, and the first, whose keys are given without
  // its name too
  const tables = parts.filter(part => part.table && !part.empty);
  const bare = tables.find(part => part.first);
  /** Where a key may come from: a sheet's table, its keys after `prefix`,
   *  its name and a dot, or the first's without; in the eager reader's
   *  order, as flattenTree keeps the first of two that give a key */
  interface Source { part: Part; prefix: string; order: number }
  const sources: Source[] = [];
  for (const part of tables) {
    sources.push({ part, prefix: part.key + '.', order: sources.length });
    if (part === bare) sources.push({ part, prefix: '', order: sources.length });
  }
  const bySheet = new Map(sources.filter(source => source.prefix).map(source => [source.prefix.slice(0, -1), source]));
  // None of a key's dots past the longest name's, as a key may have thousands
  let longestName = 0;
  for (const name of bySheet.keys()) longestName = Math.max(longestName, name.length);
  const bareSource = sources.find(source => !source.prefix);
  // The sources of a key, in order: the first sheet's, without its name,
  // and each sheet's whose name and a dot start it, as sheets `A` and
  // `A.b` both may give `A.b.c`
  const sourcesOf = (key: string): Source[] => {
    const found = bareSource ? [bareSource] : [];
    for (let dot = key.indexOf('.'); dot > 0 && dot <= longestName; dot = key.indexOf('.', dot + 1)) {
      const source = bySheet.get(key.slice(0, dot));
      if (source) found.push(source);
    }
    return found.length > 1 ? found.sort((a, b) => a.order - b.order) : found;
  };
  const shared = sharedKeys(sources.map(({ part, prefix }) => ({ flat: part.table!.flat, prefix })));
  // A key's source, that whose value or row it is where two or more give it
  // (see sharedKeys), and the key within its table
  const sourceOf = (key: string, gives: (flat: FlatValues, key: string) => boolean): Source | undefined => {
    const found = sourcesOf(key);
    if (found.length < 2) return found[0];
    const winner = shared.winner(key, gives === givesRow);
    return winner === undefined ? found.find(source => gives(source.part.table!.flat, key.slice(source.prefix.length))) : sources[winner];
  };
  const route = (key: string, gives: (flat: FlatValues, key: string) => boolean): [Part, string] | undefined => {
    const source = sourceOf(key, gives);
    return source && [source.part, key.slice(source.prefix.length)];
  };
  const givesValue = (flat: FlatValues, key: string) => flat.values.has(key);
  const givesRow = (flat: FlatValues, key: string) => flat.rows.has(key);
  // Each table's keys, each sheet's with its name, the first's without too
  // each key two give once, its first's
  function* listed(of: (table: FlatValues & { lazy: LazyTable }) => Iterable<string>, rows = false): Generator<string> {
    for (const [i, { part, prefix }] of sources.entries()) {
      for (const key of of(part.table!.flat)) if (!shared.later(i, prefix + key, rows)) yield prefix + key;
    }
  }
  // A value of a sheet's key with its name, its parent's with it too, made once
  const named = new Map<string, FlatField>();
  const values = new LazyMap<FlatField>(key => {
    const at = route(key, givesValue);
    const field = at && at[0].table!.flat.values.get(at[1]);
    if (!field || at![1] === key || field.parent === undefined) return field;
    let own = named.get(key);
    if (!own) named.set(key, own = { ...field, parent: at![0].key + '.' + field.parent });
    return own;
  }, () => listed(flat => flat.values.keys()), key => {
    const at = route(key, givesValue);
    return !!at && at[0].table!.flat.values.has(at[1]);
  });
  const rows = new LazyMap<ValueRow>(key => {
    const at = route(key, givesRow);
    return at && at[0].table!.flat.rows.get(at[1]);
  }, () => listed(flat => flat.rows.keys(), true), key => {
    const at = route(key, givesRow);
    return !!at && at[0].table!.flat.rows.has(at[1]);
  });
  // A cell's field, its value's, made once, by its row's place among the
  // sheet's rows that hold a cell (see sheetRowAt), as the rows below
  // are, and its column
  const made = (part: Part, row: number, c: number, i: number, below?: Field): Field => {
    const { value, date } = parser.valueCell(parser.cellObject(part.sheet.cells, i));
    return { value, line: -1, cell: sheetCell(part.sheet.name, part.sheet.rowNumbers[row], c), ...(date ? { date } : {}), ...(below ? { below } : {}) };
  };
  // A cell left of a table's keys' column, above its header, as a title,
  // and the cells below it in its column, to a row of no cell or one with
  // a cell in the keys' column, as the eager reader links them, each made
  // once, from the last of its run up
  const leftOf = (part: Part, row: number, c: number): Field => {
    const { sheet } = part;
    const left = part.left ??= new Map();
    const run: [number, number][] = [];
    for (let k = row, i = parser.rowCellAt(sheet, row, c); i >= 0 && !left.has(k * MAX_XLSX_COLUMNS + c);) {
      run.push([k, i]);
      i = -1;
      // Down the rows right below it, each the row after the last, as a
      // row of no cell ends the run
      while (++k < sheet.rowNumbers.length && sheet.rowNumbers[k] === sheet.rowNumbers[k - 1] + 1 && parser.rowCellAt(sheet, k, part.column) < 0) {
        i = parser.rowCellAt(sheet, k, c);
        if (i >= 0) break;
      }
      if (i < 0) break;
      if (left.has(k * MAX_XLSX_COLUMNS + c)) {
        run.push([k, -1]);
        break;
      }
    }
    let below: Field | undefined;
    for (const [k, i] of run.reverse()) {
      if (i < 0) below = left.get(k * MAX_XLSX_COLUMNS + c);
      else left.set(k * MAX_XLSX_COLUMNS + c, below = made(part, k, c, i, below));
    }
    return left.get(row * MAX_XLSX_COLUMNS + c)!;
  };
  // Each cell's field, by its row's place among the sheet's rows that hold
  // a cell: a table's, of which the cell below it, or one of a sheet with
  // no table, made once
  const fieldOf = (part: Part, row: number, c: number, i: number): Field => {
    if (part.table) return c < part.column ? leftOf(part, row, c) : part.table.cellField(part.gridRow![row], c - part.column);
    let field = part.plain!.get(i);
    if (!field) part.plain!.set(i, field = made(part, row, c, i));
    return field;
  };
  const byKey = new Map(parts.map(part => [part.key, part]));
  const byLower = new Map(parts.map(part => [part.key.toLowerCase(), part]));
  const firstSheet = parts.find(part => part.first);
  const cells = new LazyMap<Field>(key => {
    const dot = key.lastIndexOf('.');
    const part = dot < 0 ? firstSheet : byKey.get(key.slice(0, dot));
    const match = part && /^([A-Z]+)([1-9]\d*)$/.exec(key.slice(dot + 1));
    if (!match) return undefined;
    const c = columnIndex(match[1]);
    const row = parser.sheetRowAt(part!.sheet, Number(match[2]) - 1);
    const i = parser.rowCellAt(part!.sheet, row, c);
    return i < 0 ? undefined : fieldOf(part!, row, c, i);
  }, function* () {
    for (const part of parts) {
      const { sheet } = part;
      for (let row = 0; row < sheet.rowNumbers.length; row++) {
        const r = sheet.rowNumbers[row];
        for (let i = sheet.cellStart[row]; i < sheet.cellStart[row + 1]; i++) {
          const address = columnLetters(sheet.cols[i]) + (r + 1);
          yield part.key + '.' + address;
          if (part.first) yield address;
        }
      }
    }
  }, undefined, lower => {
    const dot = lower.lastIndexOf('.');
    if (dot < 0) return lower.toUpperCase();
    const part = byLower.get(lower.slice(0, dot));
    return part && part.key + '.' + lower.slice(dot + 1).toUpperCase();
  });
  // Each table's column names, a sheet's past the values read too, as the
  // eager reader finds them before it reads values
  const headers: HeaderName[] = [];
  for (const part of parts) {
    if (!part.table) continue;
    const own = part.table.flat.headers ?? [];
    const prefix = part.key + '.';
    pushAll(headers, own.map(header => ({ ...header, sheet: prefix, ...(header.row ? { row: prefix + header.row } : {}) })));
    if (part.first) pushAll(headers, own);
  }
  if (headerRow !== undefined && headerRow !== NO_HEADER && !book.sheets.some(sheet => parser.sheetRowAt(sheet, headerRow) >= 0)) {
    warnings.push(noSheetRow(headerRow));
  }
  // Its keys given twice, each sheet's with its name, then the first's
  // without, as flattenTree reads them, counted together
  const counts = { repeats: 0, differing: 0 };
  const conflictLayers: Layer<string>[] = [];
  const conflicts = layered(conflictLayers);
  // Each row two give's fields so far, by its key
  const rowsGiven = new Map<string, Map<string, Field>>();
  sources.forEach(({ part, prefix }, i) => {
    // A key an earlier table's conflict has, a value's of one and a row's of
    // the other, keeps it
    const taken = shared.any && conflictLayers.length ? (key: string) => conflicts.has(prefix + key) : undefined;
    const own = shared.values(i), rows = new Map<string, Map<string, Field>>();
    for (const key of shared.rows(i)) {
      const had = rowsGiven.get(prefix + key);
      if (had) rows.set(key, had);
      else rowsGiven.set(prefix + key, part.table!.rowGiven(key));
    }
    tellRepeats(part.table!.repeats(taken, own.size || rows.size ? { values: own, rows } : undefined), prefix, counts, warnings, conflictLayers);
  });
  if (counts.repeats > MAX_REPEAT_WARNINGS) warnings.push(moreRepeats(counts.repeats));
  if (counts.differing > MAX_REPEAT_WARNINGS) warnings.push(moreDiffering(counts.differing));
  if (book.truncated) warnings.push(workbookTruncated());
  if (over) warnings.push(workbookOverBudget());
  const isAlias = (key: string) => {
    const at = route(key, givesValue);
    return !!at && !!at[0].table!.flat.lazy.alias?.(at[1]);
  };
  // Its keys but its format aliases', one of which another source gives as
  // a value where the alias is, as flattenTree sets it there
  function* valueKeys(): Generator<string> {
    if (!shared.aliased) yield* listed(flat => flat.lazy.valueKeys?.() ?? flat.values.keys());
    else for (const key of values.keys()) if (!isAlias(key)) yield key;
  }
  let columns: Set<string> | undefined;
  // Each source's table as compared with another file's, but where two give
  // one key
  const met: TableSource[] = [];
  if (!shared.any) for (const { part, prefix } of sources) {
    const view = part.table!.flat.lazy.view!;
    const { conflicts } = part.table!.repeats();
    if (conflicts) view.conflictAt = conflicts.at;
    met.push({ prefix, view });
  }
  return { values, lists: new Map(), rows, warnings, ...(conflictLayers.length ? { conflicts } : {}), cells, headers, lazy: {
    get columns() {
      // A source's rows' fields, but those of a row another source gives
      return columns ??= new Set(sources.flatMap(({ part, prefix }, i) => {
        const { rows, lazy } = part.table!.flat;
        if (!shared.loses(i)) return [...lazy.columns];
        const names = new Set<string>();
        for (const key of rows.keys()) {
          if ((shared.winner(prefix + key, true) ?? i) !== i) continue;
          const { fields } = lazy.view!.columnRows.has(key) ? rows.get(key)! : lazy.peekRow!(key)!;
          for (const name of fields.keys()) names.add(name);
          if (names.size === lazy.columns.size) break;
        }
        return [...names];
      }));
    },
    ...(met.length === sources.length ? { sources: met } : {}),
    peekRow(key, only) {
      const at = route(key, givesRow);
      return at && (at[0].table!.flat.lazy.peekRow?.(at[1], only) ?? at[0].table!.flat.rows.get(at[1]));
    },
    peekValue(key) {
      const at = route(key, givesValue);
      return at && at[0].table!.flat.lazy.peekValue?.(at[1]);
    },
    alias: isAlias,
    valueKeys,
    keysEnding: may => (shared.aliased ? valueKeys() : listed(flat => flat.lazy.keysEnding!(may))),
    endings() {
      const endings = new Set<string>();
      for (const { table } of tables) {
        const own = table!.flat.lazy.endings!();
        if (!own) return undefined;
        for (const part of own) endings.add(part);
      }
      return endings;
    },
    marks(rows) {
      // Each source's own, as its keys are given by its table's places
      const own = new Map<Source, KeyMarks>();
      const gives = rows ? givesRow : givesValue;
      const marksOf = (source: Source) => {
        let made = own.get(source);
        if (!made) own.set(source, made = source.part.table!.flat.lazy.marks!(rows));
        return made;
      };
      return {
        get(key) {
          const source = sourceOf(key, gives);
          return source && own.get(source)?.get(key.slice(source.prefix.length));
        },
        set(key, mark) {
          const source = sourceOf(key, gives)!;
          marksOf(source).set(key.slice(source.prefix.length), mark);
        },
        setCell: (r, c, mark, source) => marksOf(sources[source!]).setCell!(r, c, mark),
      };
    },
    *tops() {
      for (const part of tables) yield firstPart(part.key);
      if (bare) yield* bare.table!.flat.lazy.tops();
    },
  } };
}

/** The .dta reader, of the bundle with @jbearak/dta-parser (see
 *  dta-parser.ts), required the first time a document lists a data set */
const dtaParser = (): typeof import('./dta-parser') => require('./dta-parser');

/** A data set's values as each header row reads them, by its bytes, as
 *  workbookCache keeps a workbook's */
const dtaCache = new WeakMap<Uint8Array, Map<string, FlatValues>>();

/**
 * The values of a Stata data set, `bytes`, as of a workbook's one sheet
 * (see tableEntries) whose columns its variables' names name, its first
 * variable holding each row's key, as `age.estimate`; or, with
 * `headerRow`, an observation, from 0, whose values name them, the
 * observations above it skipped. A number shows as Stata shows it, in its
 * variable's format (see valueTable). Its cells by address too, a row an
 * observation, so `B1` is the second variable's first value.
 */
export function flattenDta(bytes: Uint8Array, headerRow?: number): FlatValues | { error: string } {
  // Its variables name its columns, so none is its own names
  if (headerRow === NO_HEADER) headerRow = undefined;
  // Read lazily or not, as a test compares the two
  const cacheKey = String(headerRow) + (lazyTables ? '' : ' eager');
  const cached = dtaCache.get(bytes)?.get(cacheKey);
  if (cached) return cached;
  let read: ReturnType<typeof import('./dta-parser').lazyValueTable>;
  try {
    read = dtaParser().lazyValueTable(bytes, MAX_TABLE_VALUES);
  } catch (error) {
    return { error: (error as Error).message };
  }
  const keep = (result: FlatValues) => {
    let byHeader = dtaCache.get(bytes);
    if (!byHeader) dtaCache.set(bytes, byHeader = new Map());
    byHeader.set(cacheKey, result);
    return result;
  };
  const truncation = 'The data set has more than ' + MAX_TABLE_VALUES + ' values, so the observations past them weren\'t read.';
  // A plain data set, its variables naming its columns, or an observation
  // naming them, the grid's row past the variables' names, and its first
  // variable each observation's key, found only as asked for
  const lazy = lazyTables ? lazyTable(dtaGrid(read), headerRow === undefined ? 0 : headerRow + 1) : undefined;
  if (lazy && 'eager' in lazy) readEagerly(lazy.eager);
  else if (lazy) {
    if (headerRow !== undefined && headerRow >= read.length) lazy.warnings.push(pastObservations(headerRow, read));
    if (read.truncated) lazy.warnings.push(truncation);
    return keep(lazy);
  }
  const rows = new Map<number, TableRow>();
  const cells = new Map<string, Field>();
  // The variables' names as a row above the first observation's
  if (headerRow === undefined) {
    const names = new Map<number, TableCell>();
    read.names.forEach((name, c) => names.set(c, { text: name, field: { value: { kind: 'string', text: name }, line: -1 } }));
    rows.set(-1, { line: -1, cells: names });
  }
  for (let r = 0; r < read.length; r++) {
    const tableRow: TableRow = { line: -1, cells: new Map() };
    for (let c = 0; c < read.names.length; c++) {
      const cell = read.cell(r, c);
      const address = columnLetters(c) + (r + 1);
      const field: Field = { value: cell.value, line: -1, cell: address, ...(cell.date ? { date: true } : {}) };
      tableRow.cells.set(c, { text: cell.display, field });
      cells.set(address, field);
    }
    rows.set(r, tableRow);
  }
  const budget = { left: MAX_TABLE_VALUES, over: false };
  const flat = flattenTree({ kind: 'object', entries: tableEntries(rows, headerRow ?? -1, 0, columnLetters, budget) });
  if (headerRow !== undefined && headerRow >= read.length) flat.warnings.push(pastObservations(headerRow, read));
  if (read.truncated) flat.warnings.push(truncation);
  if (budget.over) flat.warnings.push('The data set gives more than ' + MAX_TABLE_VALUES + ' values by row and column, so the rest weren\'t read.');
  return keep({ ...flat, cells });
}

/** The warning of a header-row= past a data set's observations read,
 *  `headerRow` from 0 */
function pastObservations(headerRow: number, read: { length: number; truncated: boolean }): string {
  return read.truncated ? 'Observation ' + (headerRow + 1) + ' is past the ' + read.length + ' read, so header-row= gives no keys.'
    : 'The data set has no observation ' + (headerRow + 1) + ', so header-row= gives no keys.';
}

/** A .dta file's observations as a TableGrid, its variables' names a row
 *  above them, row 0, each cell formatted only as it's asked for; A1 the
 *  first observation's first, as its eager cells are */
function dtaGrid(read: ReturnType<typeof import('./dta-parser').lazyValueTable>): TableGrid {
  const width = read.names.length;
  // The last cell formatted, as its value and its date are asked for in turn
  let last: { r: number; c: number; cell: import('./dta-parser').ValueTableCell } | undefined;
  const cell = (r: number, c: number) => {
    if (last?.r !== r || last.c !== c) last = { r, c, cell: read.cell(r - 1, c) };
    return last.cell;
  };
  return {
    length: read.length + 1,
    blankName: columnLetters,
    stride: Math.max(width, 1),
    width: () => width,
    has: (_, c) => c < width,
    text: (r, c) => (c >= width ? undefined : r === 0 ? read.names[c] : last?.r === r && last.c === c ? last.cell.display : read.text(r - 1, c)),
    value: (r, c) => (c >= width ? { kind: 'missing' } : r === 0 ? { kind: 'string', text: read.names[c] } : cell(r, c).value),
    line: () => -1,
    extra: (r, c) => (r === 0 || c >= width ? {} : { cell: columnLetters(c) + r, ...(cell(r, c).date ? { date: true } : {}) }),
    whole: (r, c) => (r === 0 || c >= width ? undefined : read.whole(r - 1, c)),
    same: (a, b, c) => (a === 0 || b === 0 || c >= width ? undefined : read.same(a - 1, b - 1, c)),
    number: (r, c) => (r === 0 || c >= width ? undefined : read.number(r - 1, c)),
    firstCellRow: 1,
  };
}

/** The YAML reader, a bundle of its own (see yaml-values.ts), required the
 *  first time a document lists a YAML file */
const yamlValues = (): typeof import('./yaml-values') => require('./yaml-values');

/** The values of a YAML text, as flattenTree joins them (see
 *  yaml-values.ts): plain data's found as asked for (see lazyValues), from its nodes (see plainYamlTape) */
export function flattenYaml(text: string): FlatValues | { error: string } {
  const yaml = yamlValues();
  let notPlain: YamlNotPlain | undefined;
  const tape = lazyTables ? yaml.plainYamlTape(text, why => { notPlain = why; }) : undefined;
  if (tape && 'error' in tape) return tape;
  if (tape) {
    const lazy = lazyValues(tape);
    if (!('eager' in lazy)) return lazy;
    readEagerly(lazy.eager);
    return flattenTree(tapeTree(tape));
  }
  // Text that isn't plain, which the package reads, without a second look
  if (notPlain) readEagerly(`yaml-${notPlain}`);
  const read = lazyTables ? yaml.packageYamlTree(text) : yaml.yamlTree(text);
  if ('error' in read) return read;
  const flat = flattenTree(read.tree);
  return { ...flat, warnings: [...read.warnings, ...flat.warnings] };
}
