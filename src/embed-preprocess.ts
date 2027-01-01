import { parseCsv, csvToHtmlTableMeta } from './csv-parser';
import { embedLineBreaks, embedWhitespaceStyle, MAX_DOCUMENT_EMBED_INPUT, MAX_DOCUMENT_EMBED_TEXT, MAX_EMBED_CELLS, TOO_MUCH_EMBED_INPUT, TOO_MUCH_EMBED_TEXT, htmlPieceAt, htmlTableEnd, marksIn, withoutMarks, type HtmlTableCell, type HtmlTableMeta, type HtmlTableRun } from './html-table-parser';
import { isForeignNetworkPath } from './network-path';
import type { DatedFile } from './git-times';
import type { ProjectFiles } from './project-files';
import { preprocessGridTables, decodeGridPlaceholder, gridColumnAlign, gridTableEnd, gridPaddingOutgrowsContent, GRID_TABLE_PLACEHOLDER_PREFIX, GRID_TABLE_SEPARATOR_RE, type GridTableData } from './grid-table-preprocess';
import { Markdown, type Token } from './markdown';
import { trimSpacesEnd } from './markdown/text';
import { createHash } from 'crypto';
import { realpath, realpathSync } from 'fs';
import { promisify } from 'util';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'path';
import type { SectionFolders } from './markdown-embed-paths';
import { lineCount } from './line-map';
import { criticSpanStarts, RESOLVED_MARKER } from './critic-markup';
import { criticSpanAt, includeShortcode } from './inline-syntax';
import { tableCaptionSource } from './captions';
import { closingBlockAtEnd, computeLineStarts, computeMarkdownRegions, endsListInPlace, isInsideCodeRegion, regionAt, mergeRegions } from './code-regions';
import { exportsLiterally } from './html-blocks';
import { type FileForm, fileFormOf, normalizeNewlines } from './newlines';
import { frontmatterRange, maskFrontmatter } from './frontmatter';
import { extractFootnoteDefinitions } from './md-to-docx-parse';
import { LruCache } from './lru-cache';
import { isRds, rdsJsonOf, type RdsJson, type RdsPart } from './rds-values';
import { rdsTables } from './rds-tables';
import { DIRECTIVE_VALUE } from './style-fence';

const sharedMarkdownIt = new Markdown({ html: true });
// An embedded grid cell reads ordinary inline Markdown like a pipe cell,
// but each line break starts a new line. Keep the generated HTML on one
// line even for consecutive breaks, which would end its Markdown block.
sharedMarkdownIt.renderer.rules.softbreak = sharedMarkdownIt.renderer.rules.hardbreak = () => '<br>';
// Word's HTML table reader has no image runs. Keep a pipe or grid
// cell's Markdown visible, including the image's alt text and path.
sharedMarkdownIt.core.ruler.push('embed_image_cells', state => {
  for (const token of state.tokens) {
    if (token.type !== 'inline' || !token.children?.some(child => child.type === 'image')) continue;
    const source = new state.Token('html_inline', '', 0);
    source.content = escapeHtml(token.content).replace(/\n/g, '<br>');
    token.children = [source];
  }
});

interface TableEnvironment {
  references?: Record<string, unknown>;
  linkCharsLeft: number;
}

// One short reference can copy a long URL and title into every cell.
// Charge those attributes before the renderer escapes and copies them.
sharedMarkdownIt.renderer.rules.link_open = (tokens, idx, options, env: TableEnvironment, renderer) => {
  for (const [, value] of tokens[idx].attrs ?? []) env.linkCharsLeft -= value.length;
  if (env.linkCharsLeft < 0) throw new Error(TOO_MUCH_EMBED_TEXT);
  return renderer.renderToken(tokens, idx, options);
};

// The .xlsx and .dta readers, the latter with @jbearak/dta-parser, load the
// first time a workbook or .dta file is embedded, not with the extension or
// the language server: in the bundles they're out/xlsx.js and out/dta.js
// (see esbuild.mjs).
const xlsxParser = (): typeof import('./xlsx-parser') => require('./xlsx-parser');
const dtaParser = (): typeof import('./dta-parser') => require('./dta-parser');

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface EmbedDirective {
  path: string;
  sheet?: string;
  range?: string;
  headers?: number;
  tablesOnly?: boolean;
  /** Whether an Excel table keeps its cells' bold, italics and the like */
  textFormatting?: boolean;
  /** False where a word count leaves a Markdown section out, and those it includes */
  wordCount?: boolean;
}

/** The most bytes an embedded file may have, which is read whole: more than
 *  a table of MAX_DOCUMENT_EMBED_CELLS needs, but not a file of any size a
 *  document names */
export const MAX_EMBED_FILE_BYTES = 64 * 1_048_576;

export interface EmbedResolver {
  /** The file's bytes, or null where it can't be read, but throws an error
   *  whose code is EFBIG, as readRegularFileSync's, for a file larger than
   *  `maxBytes`, which it doesn't read. For a Markdown section, `target`
   *  is its real path for watching edits and finding unsaved text. Nested
   *  paths still use `absolutePath`. An array given again is taken to hold
   *  what it did (see keptTables), so a changed file's is another. */
  readFile(absolutePath: string, maxBytes?: number, target?: string): Uint8Array | null;
  resolveRelative(basePath: string, relativePath: string): string;
  /** Where `absolutePath` leads (see fileIdentity), for a host that has
   *  looked (see section-files.ts) */
  identity?(absolutePath: string): string | undefined;
  /** As fileIdentity, for a table's file, but with no look at the disk while
   *  readFile gives the file's bytes without one */
  tableIdentity?(absolutePath: string): string | undefined;
  /** The files a paper may show (see project-files.ts), any where not given,
   *  as in tests. Checked by who asks for a file, with the paper it's for. */
  project?: ProjectFiles;
  /** When the file was last changed, in milliseconds, or undefined where
   *  it can't be found, for a values file's from= (see values.ts) */
  modifiedTime?(absolutePath: string): number | undefined;
  /** For each pair of files, whether git committed the second after the
   *  first, where both are tracked and unchanged since, else undefined (see
   *  git-times.ts). Given all of a paper's at once, as each run of git keeps
   *  the editor waiting */
  committedLater?(pairs: readonly (readonly [DatedFile, DatedFile])[]): (boolean | undefined)[];
  /** The values, or the tables, of an .rds file that only R can read, as
   *  JSON, which R writes, or why there's none; undefined where the file
   *  isn't there. Without this, R is off. Asked by rdsJsonOf (see
   *  rds-values.ts), which reads the others itself. */
  rdsJson?(absolutePath: string, part?: RdsPart): RdsJson | undefined;
}

/** The Markdown file and the line in it, from 0, that a line of the
 *  assembled paper comes from */
export interface LineOrigin { path: string; line: number }

export interface EmbedOptions {
  maxDtaFileSize?: number;
  /** The editor needs section labels without loading external data tables. */
  markdownOnly?: boolean;
  /** Count only Markdown sections, without generated error messages.
   *  Only the accepted count needs revisions split across sections. */
  wordCount?: 'written' | 'accepted';
  /** Put hidden section markers in the Markdown for Word import. */
  trackMarkdown?: boolean;
  /** Write Markdown for other tools (see resolvedPaper): each section, the
   *  file `path`, its frontmatter dropped, as `section` gives it; each table, HTML
   *  of the file `path`, as `table` gives it, `before` the few lines written before its
   *  directive, which may hold its table-digits; and a directive whose file
   *  can't be read, in `document`, as `unread` gives it, told why. */
  forOtherTools?: {
    section(markdown: string, path: string): string;
    table(html: string, before: string[], path: string): string;
    unread(directive: string, document: string, error: string): string;
  };
  /** What the document's embeds may still read and write, including all
   * nested documents, tables and notes. */
  cellBudget?: EmbedBudget;
  /** Filled in with where each line of the output is written, for those a
   *  Markdown file has */
  origins?: LineOrigin[];
}

/** What a document's embeds may still do: write `left` cells and line
 *  breaks, read `input` bytes (MAX_DOCUMENT_EMBED_INPUT where not given),
 *  and write `text` characters of Markdown and cell text (MAX_DOCUMENT_EMBED_TEXT),
 *  and `marks` characters as references (MAX_DOCUMENT_EMBED_MARKS) */
export interface EmbedBudget {
  left: number;
  input?: number;
  text?: number;
  marks?: number;
}

/** The most characters of a document's embeds that go as references (see
 *  withoutMarks), each eight or more. A table with more than are left keeps
 *  them as they are, as those of a file near MAX_DOCUMENT_EMBED_TEXT would
 *  take more memory than there is */
const MAX_DOCUMENT_EMBED_MARKS = 2_000_000;

/** The most table cells and line breaks all of a document's embeds
 *  write. Each table embed may hold
 *  MAX_EMBED_CELLS, but a directive is a line, so a document could repeat
 *  one a file at that limit thousands of times */
export const MAX_DOCUMENT_EMBED_CELLS = 2 * MAX_EMBED_CELLS;
const TOO_MANY_CELLS = 'the document’s embeds would hold more than ' + MAX_DOCUMENT_EMBED_CELLS + ' cells and line breaks';

// ---------------------------------------------------------------------------
// Directive parsing
// ---------------------------------------------------------------------------

// The directive's opening, read from its start. Its body runs to the closing
// `-->`, sliced rather than matched: a lazy body before `\s*-->$` retries the
// whitespace run at each of its characters, quadratic in a long one
const EMBED_OPEN_RE = /^<!--\s*(?:embed|include):\s*/;
export const HAS_EMBED = /(?:embed|include):|\{\{<[ \t]*include[ \t]/;

/** Where a directive's path starts in `text`, which starts with it, and
 *  what it has from there: a comment's, or Quarto's shortcode's, as
 *  `{{< include methods.md >}}`, which reads the same */
function directiveBody(text: string): { body: string; start: number } | undefined {
  const open = EMBED_OPEN_RE.exec(text);
  if (!open) return includeShortcode(text);
  return text.endsWith('-->') && text.length - 3 >= open[0].length ? { body: text.slice(open[0].length, -3), start: open[0].length } : undefined;
}

const isShortcodeLine = (line: string): boolean => /^\s*\{\{</.test(line) && !!includeShortcode(line.trim());

/** `line`, an include shortcode, as an HTML block of its length, so
 *  Markdown's blocks are read around it as around the comment, which ends a
 *  paragraph, a list or a quote before it. Not as a comment, whose --> would
 *  end one around it. */
function shortcodeAsBlock(line: string): string {
  const text = line.trim();
  return line.replace(text, '<?' + ' '.repeat(text.length - 4) + '?>');
}

/** Whether each line is an include shortcode, but not one in a code span, or
 *  a comment or tag in a paragraph, over lines, which is their text, as the
 *  comment form, which starts a block, ends the paragraph instead */
function shortcodeLines(lines: string[]): boolean[] {
  const found = lines.map(isShortcodeLine);
  const text = lines.join('\n');
  if (!found.includes(true) || !/`|<(?!\s)/.test(text.replace(/\{\{</g, ''))) return found;
  const { codeRegions, inlineHtmlRegions } = computeMarkdownRegions(text, { html: 'all', inlineHtml: true, inlineBlocks: 'separate' });
  const inline = mergeRegions([...codeRegions, ...inlineHtmlRegions]);
  let start = 0;
  return found.map((is, i) => {
    const at = start;
    start += lines[i].length + 1;
    return is && !isInsideCodeRegion(at, inline);
  });
}

/** `text` with each include shortcode export reads as an HTML block (see
 *  shortcodeAsBlock), its offsets kept, for the editor to parse the rest */
export function withoutIncludes(text: string): string {
  if (!/\{\{<[ \t]*include/.test(text)) return text;
  const lines = text.split(/(\r\n?|\n)/);
  for (const { line, source, startCol } of documentEmbeds(text)) {
    if (isShortcodeLine(source)) lines[2 * line] = lines[2 * line].slice(0, startCol) + shortcodeAsBlock(source);
  }
  return lines.join('');
}

const isOptionKeyChar = (c: string): boolean => /[\w-]/.test(c);

/** Where an option begins in `text` at or after `from`: the start of a
 *  whitespace run followed by `key=`, or -1. As `/\s+(?=[\w-]+=)/` reads it,
 *  but in one pass, where that regex retries each run and key from each of
 *  their characters */
export function embedOptionStart(text: string, from = 0): number {
  let i = from;
  while (i < text.length) {
    if (!/\s/.test(text[i])) { i++; continue; }
    const runStart = i;
    while (i < text.length && /\s/.test(text[i])) i++;
    let k = i;
    while (k < text.length && isOptionKeyChar(text[k])) k++;
    if (k > i && text[k] === '=') return runStart;
    i = k > i ? k : i;
  }
  return -1;
}

/**
 * Parse an embed directive from an HTML comment string, or an include
 * shortcode's (see directiveBody).
 * Returns null if the string is not an embed directive.
 */
export function parseEmbedDirective(comment: string, sheets?: Array<{ sheetName: string; startCol: number; endCol: number }>): EmbedDirective | null {
  const trimmed = comment.trim();
  const written = directiveBody(trimmed);
  const body = written?.body.trim();
  if (!written || !body) return null;

  // A bare path ends at the first key=value option, not at its first space.
  // Quote paths containing text that itself looks like an option.
  const quotedPath = body[0] === '"' || body[0] === "'";
  const end = quotedPath ? body.indexOf(body[0], 1) : embedOptionStart(body);
  const path = body.slice(quotedPath ? 1 : 0, end < 0 ? body.length : end);
  if (!path) return null;

  const result: EmbedDirective = { path };
  if (end < 0) return result;
  const bodyStart = comment.length - comment.trimStart().length + written.start;
  let i = quotedPath ? end + 1 : end;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i++;
    const keyStart = i;
    while (i < body.length && !/[\s=]/.test(body[i])) i++;
    if (body[i] !== '=') continue;
    const key = body.slice(keyStart, i).toLowerCase();
    i++;
    // Quotes wrap a whole value. An apostrophe inside a bare worksheet
    // name such as O'Brien is part of the name, even before another option.
    const quote = body[i] === '"' || body[i] === "'" ? body[i++] : undefined;
    const start = i;
    while (i < body.length && (quote ? body[i] !== quote : !/\s/.test(body[i]))) i++;
    const value = body.slice(start, i);
    const closed = !quote || i < body.length;
    if (quote && closed) i++;
    const whole = i === body.length || /\s/.test(body[i]);
    if (key === 'sheet') {
      result.sheet = value;
      // A link covers just the name. Skip malformed or partially quoted
      // selectors and leave numeric indexes to the workbook path link.
      if (sheets && value && closed && whole && (quote || !value.includes('"')) && !/^\d+$/.test(value)) {
        sheets.push({ sheetName: value, startCol: bodyStart + start, endCol: bodyStart + start + value.length });
      }
    } else if (key === 'range') {
      result.range = value;
    } else if (key === 'headers' && /^\d+$/.test(value)) {
      result.headers = Number(value);
    } else if (key === 'tables-only') {
      result.tablesOnly = value.toLowerCase() === 'true';
    } else if (key === 'text-formatting') {
      result.textFormatting = value.toLowerCase() !== 'false';
    } else if (key === 'word-count') {
      result.wordCount = value.toLowerCase() !== 'false';
    }
  }
  return result;
}

/** Before restoring a directive from Word, check that it is a single
 * comment, or shortcode, which is text where it isn't read. A browser
 * also reads --!> as a comment's closing delimiter. */
export function storedEmbedDirective(text: string): EmbedDirective | null {
  if (/[\r\n]/.test(text)) return null;
  if (includeShortcode(text)) return parseEmbedDirective(text);
  const piece = htmlPieceAt(text, 0);
  return piece.kind === 'comment' && !piece.rest && piece.end === text.length ? parseEmbedDirective(text) : null;
}

/** Keep the directive's spelling and options. A new folder may require
 * quotes, for example when it contains a space followed by key=value. */
export function withEmbedPath(comment: string, path: string): string {
  const old = parseEmbedDirective(comment)!.path;
  if (old === path) return comment;
  const indent = comment.length - comment.trimStart().length;
  const at = comment.indexOf(old, indent + directiveBody(comment.trim())!.start);
  const before = comment.slice(0, at), after = comment.slice(at + old.length);
  const result = before + path + after;
  if (parseEmbedDirective(result)?.path === path) return result;
  const quoted = /["']$/.test(before);
  const quote = path.includes('"') ? "'" : '"';
  const requoted = (quoted ? before.slice(0, -1) : before) + quote + path + quote + (quoted ? after.slice(1) : after);
  // A shortcode takes no brace, as of a folder's name
  return comment.trimStart().startsWith('{{<') && !parseEmbedDirective(requoted) ? withEmbedPath(asComment(comment), path) : requoted;
}

/** An include shortcode as the comment that does the same */
export function asComment(directive: string): string {
  const text = directive.trim(), written = includeShortcode(text);
  return written ? directive.replace(text, () => '<!-- include: ' + written.body.trim() + ' -->') : directive;
}

// ---------------------------------------------------------------------------
// HTML table rendering
// ---------------------------------------------------------------------------

/**
 * Render HtmlTableMeta as an HTML <table> string. Its cells' text is
 * checked against `text` first, and a table with more than is left throws
 * (see MAX_DOCUMENT_EMBED_TEXT): a workbook's shared string is one string
 * in each cell's run until it's written. Its formatting's tags count too.
 */
export function renderHtmlTable(meta: HtmlTableMeta, text?: { left: number }): string {
  const countBreaks = embedLineBreaks();
  let chars = 0;
  if (text) {
    for (const row of meta.rows) {
      for (const cell of row.cells) {
        for (const run of cell.runs) chars += run.text.length + runTags(run).reduce((sum, tag) => sum + 2 * tag.length + 5, 0);
        chars += cell.source?.sourceFormat?.length ?? 0;
      }
    }
    if (chars > text.left) throw new Error(TOO_MUCH_EMBED_TEXT);
  }
  const headerRows = meta.rows.filter(r => r.header);
  const bodyRows = meta.rows.filter(r => !r.header);
  // HTML ends a rowspan at its row group's boundary. Keep the th cells
  // in the same group as the data where an Excel merge crosses that line.
  const sharedGroup = bodyRows.length > 0 && headerRows.some((row, i) =>
    row.cells.some(cell => i + (cell.rowspan ?? 1) > headerRows.length));

  let html = '<table>';

  if (headerRows.length > 0) {
    html += sharedGroup ? '<tbody>' : '<thead>';
    for (const row of headerRows) {
      html += '<tr>';
      for (const cell of row.cells) {
        const content = renderCell(cell, countBreaks);
        html += '<th' + cellAttrs(cell) + embedWhitespaceStyle(withoutRunTags(content)) + '>' + content + '</th>';
      }
      html += '</tr>';
    }
    if (!sharedGroup) html += '</thead>';
  }

  if (bodyRows.length > 0) {
    if (!sharedGroup) html += '<tbody>';
    for (const row of bodyRows) {
      html += '<tr>';
      for (const cell of row.cells) {
        const content = renderCell(cell, countBreaks);
        html += '<td' + cellAttrs(cell) + embedWhitespaceStyle(withoutRunTags(content)) + '>' + content + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody>';
  }

  html += '</table>';
  if (text) text.left -= chars;
  return html;
}

function cellAttrs(cell: { colspan?: number; rowspan?: number }): string {
  let attrs = '';
  if (cell.colspan && cell.colspan > 1) attrs += ' colspan="' + cell.colspan + '"';
  if (cell.rowspan && cell.rowspan > 1) attrs += ' rowspan="' + cell.rowspan + '"';
  const source = (cell as HtmlTableCell).source;
  if (source) {
    attrs += ' data-mm-kind="' + escapeHtml(source.kind) + '"';
    if (source.rawValue !== undefined) attrs += ' data-mm-raw="' + source.rawValue + '"';
    if (source.sourceFormat) attrs += ' data-mm-format="' + escapeHtml(source.sourceFormat).replace(/[\r\n]/g, end => '&#' + end.charCodeAt(0) + ';') + '"';
  }
  return attrs;
}

/** A missing value is colored in the preview, as a .dta file's is */
function renderCell(cell: HtmlTableCell, countBreaks: (text: string) => void): string {
  const content = renderRuns(cell.runs, countBreaks);
  return cell.source?.kind === 'missing' && content ? '<span class="mm-missing-value">' + content + '</span>' : content;
}

const RUN_TAGS = [['bold', 'b'], ['italic', 'i'], ['underline', 'u'], ['strikethrough', 's'], ['superscript', 'sup'], ['subscript', 'sub']] as const;
const RUN_TAG_RE = /<\/?(?:[bius]|su[bp])>/g;

/** The names of the tags a run's formatting is written in, the outer first */
function runTags(run: HtmlTableRun): string[] {
  if (!run.text) return [];
  return RUN_TAGS.filter(([key]) => run[key]).map(([, tag]) => tag);
}

/** A cell's content without those tags: a < of its text is written &lt; */
const withoutRunTags = (html: string) => html.replace(RUN_TAG_RE, '');

function renderRuns(runs: HtmlTableRun[], countBreaks: (text: string) => void): string {
  let html = '';
  for (const run of runs) {
    if (run.type === 'hardbreak' || run.type === 'softbreak') {
      html += '<br>';
    } else if (run.type === 'paragraph') {
      html += '<br><br>';
    } else {
      countBreaks(run.text);
      const tags = runTags(run);
      html += tags.map(tag => '<' + tag + '>').join('') + escapeHtml(run.text).replace(/\r\n?|\n/g, '<br>')
        + tags.reverse().map(tag => '</' + tag + '>').join('');
    }
  }
  return html;
}

// ---------------------------------------------------------------------------
// Embed preprocessing
// ---------------------------------------------------------------------------

const TABLE_DIRECTIVE_RE = new RegExp('^<!--\\s*table-(font-size|font|orientation|col-widths|digits|decimal-mark|digit-grouping):' + DIRECTIVE_VALUE);
const TABLE_START = /^<table(?=[\s>]|$)/i;

/**
 * Result of embed preprocessing, including the list of embed directives
 * found and their original comment text (in document order).
 */
export interface PreprocessEmbedsResult {
  output: string;
  /** The lines of `output` added to close unfinished blocks inside their own files. */
  addedBlockEnds: number[];
  markdownEmbeds?: MarkdownEmbeds;
  folders?: SectionFolders;
  /** The lines of the output that no line of the paper has a block for: the
   *  blank lines around an embed, where the paper has none, and the error
   *  of one that couldn't be read */
  addedLines?: Set<number>;
  /** The include shortcodes of files that couldn't be read, which Word gets
   *  hidden as comments that do the same */
  hiddenShortcodes?: string[];
  warnings: string[];
  /** Original directive text for each table embed, in order of appearance. */
  embedDirectives: string[];
  /** For each line of `output`, and one past the last, the line of the
   *  Markdown it comes from: an embed's, and the blank lines put in around
   *  it, its directive's, but the one after it, the line after (see
   *  line-map.ts) */
  lines: number[];
}

export function preprocessEmbeds(markdown: string, resolver: EmbedResolver, documentPath: string, options?: EmbedOptions): string {
  return preprocessEmbedsTracked(markdown, resolver, documentPath, 0, options).output;
}

/**
 * Tag every table from the same directive with its index and count the
 * cells and breaks it adds. A tag in a comment or an attribute is text:
 * inserting the index there could even close the attribute's quotes.
 */
function tagEmbeddedTables(html: string, index: number, path: string): { output: string; cells: number } {
  const attribute = ' data-embed-idx="' + index + '"';
  // The other readers write one table with all text and attributes
  // escaped. Count its tags directly, without parsing every cell again.
  if (!MARKDOWN_FILE_RE.test(path)) {
    return {
      output: html.replace(/^<table>/, '<table' + attribute + '>'),
      cells: html.match(/<(?:t[dh]|br)[ >]/g)?.length ?? 0,
    };
  }
  let cells = 0, from = 0;
  let output = '';
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    if (piece.kind === 'tag') {
      const tag = html.slice(at, piece.end);
      if (TABLE_START.test(tag)) {
        const end = at + '<table'.length;
        output += html.slice(from, end) + attribute;
        from = end;
      } else if (/^<(?:t[dh]|br)[\s>/]/i.test(tag)) cells++;
    }
    at = piece.end;
  }
  return { output: output + html.slice(from), cells };
}

/** Read only directives export expands. A standalone comment can be an
 * embed, one in a code or HTML block cannot (CommonMark §§4.4–4.6).
 * In a list the expansion must leave the following blocks in place. */
function embedReader(lines: string[]) {
  let literal: LiteralLines | undefined;
  let shortcodes: boolean[] = [];
  return (line: number) => {
    const directive = parseEmbedDirective(lines[line]);
    if (!directive) return null;
    if (!literal) {
      shortcodes = shortcodeLines(lines);
      literal = literalLines(lines.map((text, i) => shortcodes[i] ? shortcodeAsBlock(text) : text));
    }
    if (!shortcodes[line] && isShortcodeLine(lines[line])) return null;
    const where = literal.at(line);
    return (where === undefined || where === 'alone') && literal.inPlace(line) ? directive : null;
  };
}

/** `markdown`, which import writes, with each include shortcode the next
 *  export would read escaped, but those in `written`, which import wrote as
 *  a file's. The others are Word's text, as one typed in a hidden comment,
 *  which is written as it is, and would read a file the author never named */
export function escapeOtherIncludes(markdown: string, written: ReadonlySet<string>): string {
  if (!/\{\{<[ \t]*include[ \t]/.test(markdown)) return markdown;
  const typed = (source: string) => isShortcodeLine(source) && !written.has(source.trim());
  const live = (text: string) => documentEmbeds(text).filter(embed => typed(embed.source));
  const found = live(markdown);
  if (!found.length) return markdown;
  const escape = (line: string) => line.replace('{{<', '\\{{<');
  const lines = markdown.split(/(\r\n?|\n)/);
  for (const { line } of found) lines[2 * line] = escape(lines[2 * line]);
  const output = lines.join('');
  // One that was text can be live once the one before it is
  return live(output).length ? lines.map(line => typed(line) ? escape(line) : line).join('') : output;
}

interface DocumentEmbed {
  directive: EmbedDirective;
  line: number;
  startCol: number;
  source: string;
  note?: string;
}

/** Read the body and each note separately for preview, export, links and
 * diagnostics. Restore the label or indent removed from a note's line
 * when locating the directive in the editor. */
export function documentEmbeds(text: string): DocumentEmbed[] {
  if (!HAS_EMBED.test(text)) return [];
  return embedsInBody(maskFrontmatter(normalizeNewlines(text)));
}

function embedsInBody(markdown: string, noteLabels?: Map<number, string>): DocumentEmbed[] {
  const hasNotes = markdown.includes('[^');
  if (!HAS_EMBED.test(markdown) && !(noteLabels && hasNotes)) return [];
  const written = markdown.split('\n');
  const embeds: DocumentEmbed[] = [];
  const scan = (part: string, original: (index: number) => number, note?: string) => {
    if (!HAS_EMBED.test(part)) return;
    const rows = part === markdown ? written : part.split('\n');
    const read = embedReader(rows);
    rows.forEach((source, index) => {
      const directive = read(index);
      if (!directive) return;
      const line = original(index);
      embeds.push({ directive, line, source, startCol: written[line].length - source.length, note });
    });
  };
  if (!hasNotes) {
    scan(markdown, i => i);
    return embeds;
  }
  const { cleaned, lines, definitions, starts } = extractFootnoteDefinitions(markdown);
  scan(cleaned, i => lines[i]);
  for (const [label, body] of definitions) {
    noteLabels?.set(starts.get(label)!, label);
    scan(body, i => starts.get(label)! + i, label);
  }
  return embeds.sort((a, b) => a.line - b.line);
}

/** An .xlsx workbook, or an .rds file's tables, that a pass has read */
interface CachedWorkbook {
  data: Uint8Array;
  /** What reading it is charged, as is each table of an .rds file's JSON */
  bytes: number;
  /** Its tables, once one is asked for that isn't in keptTables */
  table?: (directive: EmbedDirective, work?: { done: number }) => HtmlTableMeta;
}

/** The workbooks a pass has open. A range of one isn't charged its bytes
 *  again, but one no longer here is, as it's read again. A workbook's cells
 *  take about as much memory as its bytes, so it keeps at most half of what a
 *  document may read, and a larger workbook is read for each of its ranges.
 *  The language server counts by it too. */
export function openWorkbooks<T extends { bytes: number }>(): Pick<LruCache<string, T>, 'get' | 'set'> {
  const most = MAX_DOCUMENT_EMBED_INPUT / 2;
  const open = new LruCache<string, T>(8, book => book.bytes, most);
  // One too large to keep would push out all the others
  return { get: file => open.get(file), set: (file, book) => { if (book.bytes <= most) open.set(file, book); } };
}

/** A Markdown file, or Quarto's, whose code chunks show as code */
export const MARKDOWN_FILE_RE = /\.q?md$/i;

/** An ordinary .md file joins the manuscript before notes and citations
 * are read. Only explicit tables-only imports go through the HTML reader. */
export function isMarkdownEmbed(directive: EmbedDirective): boolean {
  return MARKDOWN_FILE_RE.test(directive.path) && !directive.tablesOnly;
}

// Also bound repeated empty files and trees of many tiny files, which
// don't run out of input bytes before running out of stack or file reads.
const MAX_MARKDOWN_DEPTH = 32;
export const MAX_MARKDOWN_EMBEDS = 4096;

/** What is after the text of the last line of `body` that has some, or
 *  undefined with none */
function afterLastLine(body: string): string | undefined {
  let last = body.length;
  while (last > 0 && ' \t\n'.includes(body[last - 1])) last--;
  return last ? body.slice(last).replace(/^[ \t]+/, '') : undefined;
}

/** A section's file: its form, and the blank lines it starts with, where it
 *  has no frontmatter, and what is after its last line's text */
export interface SectionFile extends FileForm { start?: string; end?: string }

export interface MarkdownEmbeds {
  parentNotes: string[];
  /** `frontmatter` is the file's own YAML, with the blank lines after it, or
   *  '' for a file without any, which export leaves out of the paper. Import
   *  writes it back. Word files by older versions have none. `file` is what
   *  else of the file its text doesn't say, as its last line's end. */
  sections: { id: string; directive: string; notes: string[]; inNote?: string; frontmatter?: string; file?: SectionFile }[];
  /** With this property, hidden unresolved sources use the parent's
   * folder. The tables' targets, by occurrence, share that base. */
  parentPaths?: { tables: string[] };
  /** Visible text of the generated references, to recognize an unlinked Word field. */
  bibliographyHash?: string;
  /** File boundaries that fall between a table and its caption. */
  beforeCaptions?: string[];
}

export function bibliographyHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Export already carries standalone HTML comments through Word in
 * hidden paragraphs. Pair two around a section so adding and removing
 * paragraphs in Word never shifts an index into the next file. */
export function sectionMarker(id: string, end = false): string {
  return '<!-- ' + (end ? '/' : '') + 'mm-section-' + id + ' -->';
}

interface FileBoundary { line: number; indent: string }

/** Parts of an included block that can carry inline changes. Leave
 * list and heading markers in place. Wrapping a whole section in {++ ++}
 * would turn its tables into text and put the closer inside a note. */
function sectionProse(text: string, indent: string): Array<{ from: number; to: number }> {
  if (!text.trim()) return [];
  const original = text.split('\n');
  const lines = original.map(line => indent && line.startsWith(indent) ? line.slice(indent.length) : line);
  if (text.includes('[^')) extractFootnoteDefinitions(lines.join('\n'), (_label, body, line) => {
    lines.fill('', line, line + lineCount(body));
  });
  const starts = computeLineStarts(text);
  const tokens: Token[] = [];
  sharedMarkdownIt.block.parse(lines.join('\n'), sharedMarkdownIt, {}, tokens);
  const parts = [];
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.map || !token.content || tableCaptionSource(token.content)) continue;
    const [first, after] = token.map;
    const left = original[first].lastIndexOf(token.content.split('\n', 1)[0]);
    if (left < 0) continue;
    const last = after - 1;
    // An ATX heading can end with closing hashes outside its inline text.
    const from = starts[first] + left;
    const to = first === last ? from + token.content.length : starts[last] + trimSpacesEnd(original[last]).length;
    parts.push({ from, to });
  }
  return parts;
}

/** Keep a change spanning an include on the corresponding text in each
 * file. A boundary is between lines in preview and a hidden line of its
 * own in Word. Joining that line into the revision would print its ID.
 * Keep all line ends for preview scroll sync and file-relative links. */
function changesAcrossSections(src: string, lines: string[], boundaries: FileBoundary[], tracked: boolean): string {
  if (!boundaries.length || !src.includes('{')) return src;
  const state = { src: maskFrontmatter(src), posMax: src.length };
  const starts = criticSpanStarts(state.src);
  if (!starts.length) return src;
  let line = 0, offset = 0;
  const cuts = boundaries.map(({ line: i, indent }) => {
    while (line < i) offset += lines[line++].length + 1;
    return { indent, start: offset, end: offset + (tracked ? lines[i].length : 0) };
  });
  let next = 0, copied = 0;
  const output: string[] = [];
  let comment = 0;
  let usedIds: Set<string> | undefined;
  for (const start of starts) {
    const span = criticSpanAt(state, start);
    if (!span || !('contentStart' in span) || start < copied) continue;
    while (next < cuts.length && cuts[next].start < span.contentStart) next++;
    if (next === cuts.length || cuts[next].start >= span.contentEnd) continue;

    const parts: { from: number; to: number }[] = [];
    let from = span.contentStart, indent = '';
    const collect = (end: number) => {
      const text = src.slice(from, end);
      const prose = sectionProse(text, indent);
      for (const part of prose) {
        // Keep spaces at the author's original opener and closer inside
        // the change, as in "a{++ word++}".
        parts.push({
          from: from === span.contentStart && part === prose[0] && !text.slice(0, part.from).trim() ? from : from + part.from,
          to: end === span.contentEnd && part === prose[prose.length - 1] && !text.slice(part.to).trim() ? end : from + part.to,
        });
      }
    };
    while (next < cuts.length && cuts[next].start < span.contentEnd) {
      collect(cuts[next].start);
      indent = cuts[next].indent;
      from = cuts[next++].end;
    }
    collect(span.contentEnd);
    output.push(src.slice(copied, start));
    copied = span.contentStart;
    // A comment on a highlight has a single range across all its files.
    // Use the existing multi-paragraph syntax to keep the whole selection.
    const body = span.kind === 'highlight' && parts.length ? criticSpanAt(state, span.end) : undefined;
    let id: string | undefined;
    if (body && body.kind === 'comment' && !body.id) {
      if (!usedIds) {
        usedIds = new Set();
        for (let at = src.indexOf('{'); at >= 0; at = src.indexOf('{', at + 1)) {
          const marker = criticSpanAt(state, at);
          if (marker && 'id' in marker && marker.id) usedIds.add(marker.id);
        }
      }
      do { id = String(++comment); } while (usedIds.has(id));
    }
    for (const piece of parts) {
      output.push(src.slice(copied, piece.from));
      const text = src.slice(piece.from, piece.to);
      if (id) {
        output.push(piece === parts[0] ? '{#' + id + '}' : '', text, piece === parts[parts.length - 1] ? '{/' + id + '}' : '');
      } else {
        // A one-sided substitution reads as a deletion or insertion.
        const separator = span.kind === 'substitution' ? span.separator : undefined;
        output.push(src.slice(start, span.contentStart), separator !== undefined && separator < piece.from ? '~>' : '',
          text, separator !== undefined && separator >= piece.to ? '~>' : '', src.slice(span.contentEnd, span.end));
      }
      copied = piece.to;
    }
    output.push(src.slice(copied, span.contentEnd));
    copied = span.end;
    if (id && body && 'contentStart' in body) {
      output.push(('resolved' in body && body.resolved ? RESOLVED_MARKER : '') + '{#' + id + '>>');
      copied = body.contentStart;
    }
  }
  return copied ? output.join('') + src.slice(copied) : src;
}

/** The first of `ranges`, in order, that `past` is true of, by its index */
function firstFrom<T>(ranges: readonly T[], past: (range: T) => boolean): number {
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (past(ranges[mid])) high = mid; else low = mid + 1;
  }
  return low;
}

/** The lines of the assembled paper an embed's tables are on, and whether
 *  they're in a note, a list or a quote */
interface EmbeddedTables { line: number; lines: number; isInBlock: boolean }

// Text that reads the same with a change around it as without, a part at a
// time: words and punctuation, *emphasis*, [@citations], @labels and the
// marks of notes
const WORDS = String.raw`(?:[\p{L}\p{M}\p{N} .,;:!?'"()%/\u00A0\u00A7\u00B0\u00B1\u00D7\u2013\u2014\u2018\u2019\u201C\u201D\u2026\u2212\n]|(?<![-+])[-+](?![-+])|(?<= )[<>=](?=[ =\d.]))`;
const CITED = String.raw`-?@[\p{L}\p{N}_](?:[\p{L}\p{N}_:.-]*[\p{L}\p{N}_])?`;
const PLAIN_RE = new RegExp([
  WORDS + '+',
  String.raw`(?<![\p{L}\p{N}*_])(\*\*?|__?)(?=[\p{L}\p{N}])` + WORDS + String.raw`+(?<=[\p{L}\p{N}.%])\1(?![\p{L}\p{N}*_])`,
  String.raw`\[(?:\^[\p{L}\p{N}_-]+|(?:[\p{L}., ]+ )?` + CITED + String.raw`(?:,[\p{L}\p{N}., –-]*)?(?:; ?` + CITED + String.raw`(?:,[\p{L}\p{N}., –-]*)?)*)\](?![([:{])`,
  String.raw`(?<![\p{L}\p{N}.@])` + CITED,
].join('|'), 'uy');
/** A web address, which would take in a mark after it */
const ADDRESS_RE = /:\/\/|www\.|(?<!\S)(?=\S*\p{L}\.\p{L})\S*\//iu;
/** The most characters the credits of changes take where each goes on many
 *  stretches of paragraphs */
const MAX_COPIED_CREDITS = 4_000_000;
function isPlain(text: string): boolean {
  PLAIN_RE.lastIndex = 0;
  while (PLAIN_RE.lastIndex < text.length) if (!PLAIN_RE.test(text)) return false;
  return !ADDRESS_RE.test(text);
}
/** Whether Markdown reads `line` as a blank one, as it doesn't one with a
 *  nonbreaking space alone, which goes on with a table's HTML */
const isBlankLine = (line: string): boolean => !/[^ \t]/.test(line);
/** A paragraph's line that could start another block, or a caption */
const BLOCK_LINE_RE = /^(?:[ \t]|\d{1,9}[.)](?:\s|$)|[-+*:<>=](?:\s|$)|[-+=:<>]|table:)/i;

/** Puts a tracked insertion or deletion over embedded tables on each stretch
 *  of paragraphs around them, as it would turn a table's HTML into text. Only
 *  where all of those are plain (see isPlain) in the body, outside any list
 *  or quote, where each reads alone as in the change. Any other change, or
 *  one over a section, goes as it is. Returns whether one over no section
 *  does, but a comment. */
function changesAroundTables(lines: string[], tables: EmbeddedTables[], boundaries: FileBoundary[]): boolean {
  if (!tables.length) return false;
  // Each embed as a word, which the change can go on over
  const words = lines.slice();
  for (const { line, lines: count } of tables) words.fill('', line + 1, line + count)[line] = 'x';
  const src = maskFrontmatter(words.join('\n')), state = { src, posMax: src.length }, starts = computeLineStarts(src);
  const rows = src.split('\n');
  const lineOf = (at: number) => firstFrom(starts, start => start > at) - 1;
  const blank = rows.map(isBlankLine), isBlank = (line: number) => blank[line] ?? true;
  // The first and last line of the stretch without a blank one each is in
  const firstOf = new Int32Array(rows.length), lastOf = new Int32Array(rows.length);
  for (let line = 0; line < rows.length; line++) firstOf[line] = line > 0 && !isBlank(line) && !isBlank(line - 1) ? firstOf[line - 1] : line;
  for (let line = rows.length - 1; line >= 0; line--) lastOf[line] = line + 1 < rows.length && !isBlank(line) && !isBlank(line + 1) ? lastOf[line + 1] : line;
  let isLeft = false, copied = 0;
  for (const start of criticSpanStarts(src)) {
    const span = criticSpanAt(state, start);
    if (!span || !('contentStart' in span) || span.kind === 'comment') continue;
    let first = lineOf(start), last = lineOf(span.contentEnd);
    let table = firstFrom(tables, ({ line }) => line > first);
    if (!(tables[table]?.line < last)) continue;
    // Its paragraphs, whole, where a blank line it starts or ends on is one's
    // edge
    if (!isBlank(first - 1)) first = firstOf[first - 1];
    if (!isBlank(last + 1)) last = lastOf[last + 1];
    table = firstFrom(tables, ({ line }) => line >= first);
    const boundary = boundaries[firstFrom(boundaries, ({ line }) => line > first)];
    if (boundary && boundary.line <= last) {
      // One the change isn't over, on the line after it
      if (boundary.line > lineOf(span.contentEnd)) isLeft = true;
      continue;
    }
    // The paragraphs, and those of each stretch between tables that have text
    // in the change
    const parts: { line: number; before: string; text: string; after: string }[] = [], stretches: (typeof parts)[] = [[]];
    let allPlain = span.kind === 'addition' || span.kind === 'deletion';
    for (let line = first; allPlain && line <= last; line++) {
      if (tables[table]?.line === line) {
        const next = line + tables[table].lines;
        allPlain = !tables[table++].isInBlock && isBlank(line - 1) && isBlank(next);
        line = next - 1;
        stretches.push([]);
        continue;
      }
      if (isBlank(line)) {
        // Whose spaces and tabs, in the change, show where they are
        allPlain = rows[line] === '';
        continue;
      }
      const from = line;
      line = lastOf[line];
      if (tables[table]?.line <= line) {
        allPlain = false;
        break;
      }
      // A table's settings
      if (rows.slice(from, line + 1).every(row => TABLE_DIRECTIVE_RE.test(row) && row.search(/--!?>/) === row.trimEnd().length - 3)) {
        stretches.push([]);
        continue;
      }
      // To its text's end, past a tab, which shows there in a change
      const at = starts[from], end = starts[line] + rows[line].replace(/(?<! ) +$/, '').length;
      const opens = start >= at, closes = span.contentEnd < end;
      const before = opens ? src.slice(at, start) : '', after = closes ? src.slice(span.end, end) : '';
      const text = src.slice(opens ? span.contentStart : at, closes ? span.contentEnd : end), whole = before + text + after;
      // A mark on a line of its own beside the text, or beside nothing but a
      // line end or a nonbreaking space, keeps those from the paragraph's
      // edge, where they'd show, or not, without it
      allPlain = [before, text, after].every(isPlain) && !/^[ \t]/.test(before) && !/^[-+=]|[-+=]$/.test(text)
        && !(opens && /^[ \t]*\n/.test(text)) && !(closes && /\n[ \t]*$/.test(text))
        && (/[^ \t\n]/.test(text) || !/^[ \t]*[^\S \t]|[^\S \t][ \t]*$/.test(whole))
        && !(opens ? whole.replace(/^[ \t\n]+/, '') : whole).split('\n').some(row => BLOCK_LINE_RE.test(row));
      parts.push({ line: from, before, text, after });
      if (/[^ \t\n]/.test(text)) stretches[stretches.length - 1].push(parts[parts.length - 1]);
    }
    const marked = stretches.filter(({ length }) => length > 0), closer = src.slice(span.contentEnd, span.end);
    // One over tables alone has nowhere to go, and a long credit no room on
    // each of many
    copied += marked.length * closer.length;
    if (allPlain && marked.length > 0 && copied <= MAX_COPIED_CREDITS) {
      for (const stretch of marked) {
        stretch[0].text = src.slice(start, span.contentStart) + stretch[0].text;
        stretch[stretch.length - 1].text += closer;
      }
      for (const { line, before, text, after } of parts) (before + text + after).split('\n').forEach((row, k) => { lines[line + k] = row; });
    }
    else isLeft = true;
  }
  return isLeft;
}

/** Where the links on `path` lead, or undefined where no file is there */
export function fileIdentity(path: string): string | undefined {
  let target: string | undefined;
  try {
    // Native realpath gives the spelling on disk, but can turn a mapped
    // Windows drive into a UNC path. In that case keep the drive letter
    // while still resolving links before the network and format checks.
    target = realpathSync.native(path);
    if (isForeignNetworkPath(target, path)) target = realpathSync(path);
  } catch {
    // Missing or virtual file. If only the second lookup failed, keep
    // the native path for the network check.
  }
  return target;
}

const realpathNative = promisify(realpath.native), realpathByLinks = promisify(realpath);
/** As fileIdentity, without stopping the process for the disk */
export async function fileIdentityAsync(path: string): Promise<string | undefined> {
  let target: string | undefined;
  try {
    target = await realpathNative(path);
    if (isForeignNetworkPath(target, path)) target = await realpathByLinks(path);
  } catch { /* as there */ }
  return target;
}

/**
 * Assemble one manuscript. A table has its own index for import. Every
 * line of a Markdown section (including its children) belongs to the
 * directive's line in the parent for preview scroll sync. All reads share
 * the document's budget, including embeds in notes.
 */
export function preprocessEmbedsTracked(markdown: string, resolver: EmbedResolver, documentPath: string, startIdx = 0, options?: EmbedOptions): PreprocessEmbedsResult {
  const result: string[] = [];
  const sourceLines: number[] = [];
  const boundaries: FileBoundary[] = [], tables: EmbeddedTables[] = [];
  const folderOf = (file: string) => relative(dirname(documentPath), dirname(file)).split(sep).join('/');
  const push = (line: string, from: number, folder?: string) => {
    if (folder) (folders ??= new Map()).set(result.length, folder);
    result.push(line);
    sourceLines.push(from);
  };
  const embedDirectives: string[] = [], hiddenShortcodes: string[] = [];
  const addedBlockEnds: number[] = [];
  const tablePaths: string[] = [];
  const warnings: string[] = [];
  let metadata: MarkdownEmbeds | undefined;
  let folders: SectionFolders | undefined;
  const addedLines = new Set<number>();
  const separateBlocks = (from: number) => {
    addedLines.add(result.length);
    push('', from);
  };
  const budget = options?.cellBudget ?? { left: MAX_DOCUMENT_EMBED_CELLS };
  // Only this synchronous pass shares workbooks. A new preview or export
  // reads fresh files.
  const context: EmbedContext = {
    resolver, budget, maxDtaFileSize: options?.maxDtaFileSize, paper: documentPath,
    rdsRead: new Set(), active: new Set(), markdownCount: 0,
    workbooks: openWorkbooks(),
  };

  const parentNotes: string[] = [];
  const noteOwners = new Map<string, string[]>();
  const duplicates = new Set<string>();
  const append = (source: string, path: string, notes: string[], parent?: { line: number; indent: string; note?: string; firstLine: number }) => {
    const { line: parentLine, indent = '' } = parent ?? {};
    const lines = source.split('\n');
    const folder = parentLine === undefined ? '' : folderOf(path);
    const labels = options?.trackMarkdown || options?.forOtherTools ? new Map<number, string>() : undefined;
    const embeds = embedsInBody(parentLine === undefined ? maskFrontmatter(source) : source, labels);
    let next = 0;
    for (let i = 0; i < lines.length; i++) {
      const from = parentLine ?? i;
      // The assembled paper reads the last definition. Record its owner
      // in that order, including parent definitions after a directive.
      const label = labels?.get(i);
      if (label) {
        if (noteOwners.has(label)) duplicates.add(label);
        noteOwners.set(label, notes);
      }
      if (embeds[next]?.line !== i) {
        push(indent + lines[i], from, folder);
        if (options?.origins) options.origins[result.length - 1] = { path, line: (parent?.firstLine ?? 0) + i };
        continue;
      }
      const { directive, startCol, source: comment, note } = embeds[next++];
      const full = isMarkdownEmbed(directive);
      if ((options?.markdownOnly || options?.wordCount) && !full) {
        push(indent + lines[i], from);
        continue;
      }
      if (options?.wordCount && directive.wordCount === false) {
        // A comment, which isn't counted, as a shortcode would join the
        // paragraph or table it touches
        push(indent + lines[i].slice(0, startCol) + asComment(comment), from);
        continue;
      }
      // In a note, retain the label on its first line and indent each
      // subsequent line of the inserted block as a continuation.
      const prefix = indent + lines[i].slice(0, startCol);
      const continuation = startCol ? indent + '    ' : indent;
      // A hidden marker is a block on its own, even without a blank
      // line. Preserve the parent’s original gaps between directives.
      const separate = !(full && options?.trackMarkdown);
      if (separate && result.length && !isBlankLine(result[result.length - 1])) separateBlocks(from);
      const textBefore = budget.text;
      const loaded = resolveEmbed(context, path, directive);
      if ('markdown' in loaded) {
        const { absolutePath, identity, markdown: child, closed, firstLine, frontmatter, file } = loaded;
        const begin = result.length;
        const childNotes: string[] = [];
        const inNote = parent?.note ?? note;
        boundaries.push({ line: begin, indent: inNote ? continuation : '' });
        const id = options?.trackMarkdown ? crypto.randomUUID() : undefined;
        if (id) {
          metadata ??= { parentNotes, sections: [], parentPaths: { tables: tablePaths } };
          metadata.sections.push({ id, directive: comment.trim(), notes: childNotes, inNote, frontmatter, file });
          push(continuation + sectionMarker(id), from);
          push('', from);
        }
        context.active.add(identity);
        append(options?.forOtherTools?.section(child, absolutePath) ?? child, absolutePath, childNotes, { line: from, indent: continuation, note: inNote, firstLine });
        if (closed) addedBlockEnds.push(result.length - 1);
        context.active.delete(identity);
        if (id && result[result.length - 1].trim()) push('', from);
        boundaries.push({ line: result.length, indent: inNote ? continuation : '' });
        if (id) push(continuation + sectionMarker(id, true), from);
        if (startCol) result[begin] = prefix + result[begin].slice(continuation.length);
      } else {
        let expanded: string;
        if ('error' in loaded) {
          if (!folder && includeShortcode(comment.trim())) hiddenShortcodes.push(comment.trim());
          // R not being allowed is easily missed in a long paper
          if ((full || isRds(directive.path) || loaded.hint) && !options?.forOtherTools) warnings.push(loaded.error + (loaded.hint ? '. ' + loaded.hint : ''));
          // Preserve a missing section as a hidden directive. An error
          // message should never become a new section file on import.
          if (options?.forOtherTools) {
            expanded = options.forOtherTools.unread(comment.trim(), path, loaded.error + (loaded.hint ? '. ' + loaded.hint : ''));
          } else if (full && options?.trackMarkdown) {
            // A shortcode would show in Word, so it goes as the comment
            const hidden = asComment(comment);
            expanded = folder && !isAbsolute(directive.path) ? withEmbedPath(hidden, folder + '/' + directive.path) : hidden;
          } else {
            // In Word after the directive, hidden, which import writes back
            // without the error (see withoutEmbedErrors in converter.ts)
            expanded = options?.wordCount ? '' : (options?.trackMarkdown ? asComment(comment).trim() + '\n\n' : '') + errorHtml(loaded.error);
            if (options?.trackMarkdown) for (const line of [1, 2]) addedLines.add(result.length + line);
          }
        } else {
          const index = startIdx + embedDirectives.push(comment.trim()) - 1;
          if (options?.trackMarkdown) tablePaths[index] = !isAbsolute(directive.path)
            ? posix.join(folder, directive.path.split(sep).join('/')) : '';
          const { output, cells } = tagEmbeddedTables(MARKDOWN_FILE_RE.test(directive.path) ? loaded.html : asOneBlock(loaded.html), index, directive.path);
          if (cells > budget.left) {
            // None of this file's rendered text enters the document.
            budget.text = textBefore;
            const { error } = embedError(directive, TOO_MANY_CELLS);
            expanded = options?.forOtherTools ? options.forOtherTools.unread(comment.trim(), path, error) : errorHtml(error);
          } else {
            budget.left -= cells;
            const left = budget.marks ?? MAX_DOCUMENT_EMBED_MARKS, marks = options?.forOtherTools ? 0 : marksIn(output, left);
            if (marks <= left) budget.marks = left - marks;
            // Not in the directives before a table, which is one block
            expanded = options?.forOtherTools ? options.forOtherTools.table(output, result.slice(-20), resolver.resolveRelative(path, directive.path))
              : marks > left ? output : output.split('\n\n').map(part => /^ {0,3}<!--/.test(part) ? part : withoutMarks(part)).join('\n\n');
          }
        }
        const tableFolder = 'html' in loaded && loaded.absolutePath ? folderOf(loaded.absolutePath) : undefined;
        const lines = expanded.split('\n');
        if ('html' in loaded && !options?.forOtherTools && expanded) tables.push({ line: result.length, lines: lines.length, isInBlock: prefix !== '' });
        lines.forEach((line, k) => push((k ? continuation : prefix) + line, from, tableFolder));
      }
      if (separate && i + 1 < lines.length && !isBlankLine(lines[i + 1]) && !isBlankLine(result[result.length - 1] ?? '')) separateBlocks(parentLine ?? i + 1);
    }
  };
  const source = normalizeNewlines(markdown);
  append(source, documentPath, parentNotes);
  for (const [label, owner] of noteOwners) owner.push(label);
  for (const label of duplicates) warnings.push('The paper defines [^' + label + '] more than once. Only the last definition is used.');
  sourceLines.push(lineCount(source));
  if (changesAroundTables(result, tables, boundaries)) warnings.push('A tracked change or highlight over an embedded table shows the table\'s HTML in Word as text. End it before the table and start another after it.');
  let output = result.join('\n');
  if (options?.wordCount !== 'written') output = changesAcrossSections(output, result, boundaries, !!options?.trackMarkdown);
  // An initial thematic break from a section can look like YAML once
  // another section supplies a closing rule. Four dashes stay a rule.
  if (!frontmatterRange(source)) {
    const start = frontmatterRange(output)?.start;
    if (start !== undefined) output = output.slice(0, start) + '-' + output.slice(start);
  }
  return { output, addedBlockEnds, embedDirectives, lines: sourceLines, markdownEmbeds: metadata, folders, addedLines, hiddenShortcodes, warnings };
}

interface EmbedContext {
  resolver: EmbedResolver;
  /** The paper's path, whose project a section's files are in too */
  paper: string;
  maxDtaFileSize?: number;
  budget: EmbedBudget;
  workbooks: ReturnType<typeof openWorkbooks<CachedWorkbook>>;
  /** The .rds files whose bytes are charged to the budget */
  rdsRead: Set<string>;
  active: Set<string>;
  markdownCount: number;
}

type ResolvedEmbed = { html: string; absolutePath?: string } | { markdown: string; frontmatter: string; file: SectionFile; closed: boolean; firstLine: number; absolutePath: string; identity: string } | { error: string; hint?: string };

/** Why a file isn't read that the paper may not show (see project-files.ts) */
export const OUTSIDE_PROJECT = 'it is outside the project';

function embedError(directive: EmbedDirective, message: string) {
  return { error: 'Error: could not embed ' + directive.path + ' \u2014 ' + message };
}

/** The .rds files `markdown` embeds, and the sections it includes do, once
 *  each, for a table only R can read, which export waits for (see RdsReader) */
export function rdsEmbedsOf(markdown: string, documentPath: string, resolver: EmbedResolver): string[] {
  if (!HAS_EMBED.test(markdown)) return [];
  const found = new Set<string>();
  // As export finds them, but reading no other tables
  preprocessEmbedsTracked(markdown, {
    ...resolver,
    readFile: (path, maxBytes, target) => MARKDOWN_FILE_RE.test(path) || isRds(path) ? resolver.readFile(path, maxBytes, target) : null,
    rdsJson: path => { found.add(path); return undefined; },
  }, documentPath);
  return [...found];
}

/** A Markdown file a document includes, by its absolute path, and its text
 *  as written, its frontmatter too */
export interface MarkdownSection { path: string; text: string }

/** A paper's sections, once each, and the paper with them in place, each of
 *  its lines with where it's written, which tells what it shows of them, as
 *  an include in a comment's text shows nothing */
export interface PaperInSections { sections: MarkdownSection[]; assembled: string; origins: LineOrigin[] }

/** The Markdown files `markdown` includes, and those they do, in the order
 *  export reads them, so a problem in one is told of there */
export function markdownSectionsOf(markdown: string, documentPath: string, resolver: EmbedResolver): PaperInSections {
  const origins: LineOrigin[] = [];
  if (!HAS_EMBED.test(markdown)) return { sections: [], assembled: markdown, origins };
  const found = new Map<string, MarkdownSection>();
  // Each path read, with its section's, the first by which its file was
  // included, as a link to it or another case may name it too
  const pathOf = new Map<string, string>();
  const assembled = preprocessEmbeds(markdown, {
    ...resolver,
    readFile: (path, maxBytes, target) => {
      const data = resolver.readFile(path, maxBytes, target);
      if (data && !found.has(target ?? path)) found.set(target ?? path, { path, text: normalizeNewlines(new TextDecoder().decode(data)) });
      if (data) pathOf.set(path, found.get(target ?? path)!.path);
      return data;
    },
  }, documentPath, { markdownOnly: true, origins });
  // forEach passes over the gaps, the lines no file has
  origins.forEach(origin => { origin.path = pathOf.get(origin.path) ?? origin.path; });
  return { sections: [...found.values()], assembled, origins };
}

function errorHtml(message: string): string {
  // On one line, as a table's name in the file can have more
  return '<p><strong>' + escapeHtml(message.replace(/[\r\n]+/g, ' ')) + '</strong></p>';
}

export const EMBED_FORMATS: ReadonlySet<string> = new Set(['.csv', '.tsv', '.xlsx', '.md', '.qmd', '.dta', '.rds']);

function resolveEmbed(context: EmbedContext, documentPath: string, directive: EmbedDirective): ResolvedEmbed {
  const { resolver, budget, workbooks, active, maxDtaFileSize } = context;
  const full = isMarkdownEmbed(directive);
  if (full && ++context.markdownCount > MAX_MARKDOWN_EMBEDS) return embedError(directive, 'too many Markdown sections');
  const absolutePath = resolver.resolveRelative(documentPath, directive.path);
  // Not a file on another machine, whose read would connect to it (see
  // isForeignNetworkPath)
  if (isForeignNetworkPath(absolutePath, documentPath)) {
    return embedError(directive, 'it is on another machine');
  }
  if (resolver.project && !resolver.project.has(absolutePath, context.paper)) {
    return { ...embedError(directive, OUTSIDE_PROJECT), hint: resolver.project.hint };
  }
  const ext = directive.path.toLowerCase().replace(/^.*\./, '.');
  // Not read in a format none reads
  if (!EMBED_FORMATS.has(ext)) {
    return { error: 'Error: unsupported embed format: ' + ext };
  }
  const identityOf = (path: string) => resolver.identity ? resolver.identity(path) : fileIdentity(path);
  // Nor through a symlink to a file of another format: the folder a
  // document comes in can hold data.csv linking to ~/.ssh/id_rsa, whose
  // text reads as a table of one column, shown and exported
  const target = !full && resolver.tableIdentity ? resolver.tableIdentity(absolutePath) : identityOf(absolutePath);
  if (target && isForeignNetworkPath(target, documentPath)) {
    return embedError(directive, 'it is on another machine');
  }
  if (target && !target.toLowerCase().endsWith(ext)) {
    return embedError(directive, 'it links to a file that isn’t ' + ext);
  }
  const identity = full ? target ?? resolve(absolutePath) : undefined;
  if (identity !== undefined) {
    if (!active.size) active.add(identityOf(documentPath) ?? resolve(documentPath));
    if (active.has(identity)) return embedError(directive, 'circular Markdown include');
    if (active.size > MAX_MARKDOWN_DEPTH) return embedError(directive, 'Markdown includes are nested too deeply');
  }
  const maxBytes = ext === '.dta' ? Math.max(MAX_EMBED_FILE_BYTES, maxDtaFileSize ?? 0) : MAX_EMBED_FILE_BYTES;
  // Each read charged, before it's parsed, whatever it gives, a workbook as
  // it inflates (see readWorkbook), and none read past what's left: twice
  // the largest .dta, where a setting allows a larger one
  const input = { left: budget.input ?? Math.max(MAX_DOCUMENT_EMBED_INPUT, 2 * (maxDtaFileSize ?? 0)) };
  const text = { left: budget.text ?? MAX_DOCUMENT_EMBED_TEXT };
  // The JSON of an .rds file's tables is read in its place, R's from its own file
  let file = absolutePath;
  let json: RdsJson | undefined;
  if (ext === '.rds') {
    const own = { left: input.left, read: context.rdsRead };
    json = rdsJsonOf(resolver, absolutePath, 'tables', directive.sheet, own);
    budget.input = input.left = own.left;
    if (!json) return embedError(directive, 'file not found');
    if ('message' in json) return json.pending ? { error: json.message } : embedError(directive, json.message);
    if ('file' in json) file = json.file;
  }
  const kept = ext === '.xlsx' || ext === '.rds' ? workbooks.get(file) : undefined;
  // If it doesn't fit, use the normal read to distinguish a file too large to
  // read from one that runs out of space partway through inflation
  const cached = kept && (ext === '.xlsx' ? input.left > 0 : kept.bytes <= input.left) ? kept : undefined;
  let data: Uint8Array | null;
  try {
    data = cached?.data ?? (json && 'data' in json ? json.data : resolver.readFile(file, Math.min(maxBytes, input.left), full ? target : undefined));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EFBIG') throw e;
    return embedError(directive, input.left < maxBytes ? TOO_MUCH_EMBED_INPUT : 'file exceeds maximum size (' + (maxBytes / 1_048_576).toFixed(1) + ' MB)');
  }

  if (!data) return embedError(directive, 'file not found');

  try {
    if (identity === undefined) {
      const html = tableHtml(data, file, ext, directive, { input, text, workbooks, maxDtaFileSize });
      return MARKDOWN_FILE_RE.test(ext) ? { html, absolutePath } : { html };
    }
    chargeInput(data, input);
    const whole = new TextDecoder('utf-8', { ignoreBOM: true }).decode(data), markdown = normalizeNewlines(whole.replace(/^\uFEFF/, ''));
    const bodyStart = frontmatterRange(markdown)?.bodyStart ?? 0;
    const body = markdown.slice(bodyStart);
    // Its frontmatter too, which the Word file keeps
    if (markdown.length > text.left) throw new Error(TOO_MUCH_EMBED_TEXT);
    // Each line needs a source map entry. Count before splitting so
    // even a file of just newlines fits the same document budget.
    const breaks = lineCount(body) - 1;
    if (breaks > budget.left) throw new Error(TOO_MANY_CELLS);
    budget.left -= breaks;
    text.left -= markdown.length;
    const end = closingBlockAtEnd(body);
    const section = end ? body + (body.endsWith('\n') ? '' : '\n') + end : body;
    const yaml = markdown.slice(0, bodyStart);
    const frontmatter = yaml && (yaml.endsWith('\n') ? yaml + /^(?:[ \t]*\n)*/.exec(body)![0] : yaml);
    const start = yaml ? '' : /^(?:[ \t]*\n)*/.exec(body)![0], after = afterLastLine(body) ?? '\n';
    const form: SectionFile = { ...fileFormOf(whole), ...start ? { start } : {}, ...after !== '\n' ? { end: after } : {} };
    return { markdown: section, frontmatter, file: form, closed: !!end, firstLine: lineCount(markdown.slice(0, bodyStart)) - 1, identity, absolutePath };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return embedError(directive, msg);
  } finally {
    budget.input = input.left;
    budget.text = text.left;
  }
}

function chargeInput(data: Uint8Array, input: { left: number }): void {
  if (data.byteLength > input.left) throw new Error(TOO_MUCH_EMBED_INPUT);
  input.left -= data.byteLength;
}

/** What a directive showed of a file's bytes, its HTML or why there's none,
 *  and what it was charged. It shows and is charged the same again only
 *  where the document has `needs` left, as what's left can be the error. */
interface KeptTable {
  html?: string;
  error?: string;
  charge: { input: number; text: number };
  needs: { input: number; text: number };
  /** Of a workbook that was opened, what a range is charged in place of
   *  charge.input where the document has the workbook open */
  range?: number;
  size: number;
}

/** The most characters keptTables keeps, of one byte each, or two in a table
 *  that holds any past U+00FF: 32 or 64 MB */
const MAX_KEPT_TABLE_TEXT = 32_000_000;

// The tables shown, so the preview, which renders the paper at each pause in
// typing, reads and formats again only those whose file or directive changed.
// By the file's bytes, not its path or time: whoever reads the file (see
// embed-file-cache.ts) decides alone when it changed, and gives the same bytes
// until then. So the key must hold all else that a table's HTML comes from.
const keptTables = new LruCache<string, KeptTable>(5000, ({ size }) => size, MAX_KEPT_TABLE_TEXT);
const bytesIds = new WeakMap<Uint8Array, number>();
let nextBytesId = 0;

function tableKey(data: Uint8Array, ext: string, { sheet, range, headers, textFormatting }: EmbedDirective, maxDtaFileSize?: number): string {
  let id = bytesIds.get(data);
  if (id === undefined) bytesIds.set(data, id = nextBytesId++);
  // headers as text, as JSON has none for one too large for a number
  return JSON.stringify([id, ext, sheet, range, String(headers), textFormatting, ext === '.dta' ? maxDtaFileSize : undefined]);
}

interface TableContext {
  input: { left: number };
  text: { left: number };
  workbooks: EmbedContext['workbooks'];
  maxDtaFileSize?: number;
}

/** The HTML of what `directive` shows of `data`, the bytes of the file
 *  `file`, charged the same whether or not it's kept. A range of a workbook
 *  the document has open is charged its own work, so many can't take long,
 *  but never more than reading the workbook. Throws why there's none. */
function tableHtml(data: Uint8Array, file: string, ext: string, directive: EmbedDirective, context: TableContext): string {
  const { input, text, workbooks } = context;
  const key = tableKey(data, ext, directive, context.maxDtaFileSize);
  const kept = keptTables.get(key);
  const open = ext === '.xlsx' && input.left > 0 ? workbooks.get(file) : undefined;
  const chargeRange = (work: number) => { input.left = Math.max(0, input.left - work); };
  if (kept && (open || kept.needs.input <= input.left) && kept.needs.text <= text.left) {
    // For the pass's next range of it, so all are of the same bytes
    if ((ext === '.rds' || kept.range !== undefined) && !workbooks.get(file)) workbooks.set(file, { data, bytes: kept.charge.input });
    if (open) chargeRange(kept.range ?? 0);
    else input.left -= kept.charge.input;
    text.left -= kept.charge.text;
    if (kept.html === undefined) throw new Error(kept.error);
    return kept.html;
  }
  const before = { input: input.left, text: text.left };
  const work = { done: 0 };
  const rangeCharge = (bytes: number) => Math.min(bytes, work.done);
  const keep = (shown: { html: string } | { error: string }): void => {
    const book = ext === '.xlsx' ? workbooks.get(file) : undefined;
    const charge = { input: book?.bytes ?? before.input - input.left, text: before.text - text.left };
    // A copy, as a string cut from the paper's or a file's text would keep
    // all of that in memory
    const copy = (' ' + ('html' in shown ? shown.html : shown.error)).slice(1);
    const size = key.length + copy.length;
    if (size > MAX_KEPT_TABLE_TEXT) return;
    const range = book && rangeCharge(book.bytes);
    keptTables.set(key, 'html' in shown ? { html: copy, charge, needs: charge, range, size }
      : { error: copy, charge, needs: { input: book?.bytes ?? before.input, text: before.text }, range, size });
  };
  try {
    const html = readTable(data, file, ext, directive, context, open, work);
    keep({ html });
    return html;
  } catch (e) {
    // Only what's wrong with the file or the directive, as a sheet that isn't
    // there: not what this document has left, nor this computer, as its
    // memory, whose errors have a class or a code
    if (e instanceof Error && e.constructor === Error && !('code' in e) && input.left > 0
      && e.message !== TOO_MUCH_EMBED_INPUT && e.message !== TOO_MUCH_EMBED_TEXT) keep({ error: e.message });
    throw e;
  } finally {
    if (open) chargeRange(rangeCharge(open.bytes));
  }
}

function readTable(data: Uint8Array, file: string, ext: string, directive: EmbedDirective, { input, text, workbooks, maxDtaFileSize }: TableContext, open: CachedWorkbook | undefined, work: { done: number }): string {
  if (ext !== '.xlsx') chargeInput(data, input);
  switch (ext) {
    case '.csv':
      return resolveDelimited(data, ',', directive, text);
    case '.tsv':
      return resolveDelimited(data, '\t', directive, text);
    case '.xlsx': {
      const before = input.left;
      // Charged already, where only its tables in keptTables were shown
      const table = open?.table ?? xlsxParser().openXlsx(data, open ? undefined : input);
      if (open) open.table = table;
      else workbooks.set(file, { data, table, bytes: before - input.left });
      return renderHtmlTable(table(directive, work), text);
    }
    case '.rds': {
      const book = workbooks.get(file);
      const table = book?.data === data && book.table || rdsTables(data);
      workbooks.set(file, { data, table, bytes: data.byteLength });
      return renderHtmlTable(table(directive), text);
    }
    case '.md':
    case '.qmd': {
      const markdown = normalizeNewlines(new TextDecoder().decode(data));
      return resolveMdTables(markdown.slice(frontmatterRange(markdown)?.bodyStart ?? 0), text);
    }
    case '.dta':
      return dtaParser().parseDta(data, directive, maxDtaFileSize, text);
    default:
      throw new Error('unsupported embed format: ' + ext);
  }
}

function resolveDelimited(data: Uint8Array, delimiter: string, directive: EmbedDirective, text: { left: number }): string {
  const content = new TextDecoder().decode(data);
  const rows = parseCsv(content, delimiter);
  if (rows.length === 0) {
    throw new Error('file is empty');
  }
  const headerCount = directive.headers ?? 1;
  const meta = csvToHtmlTableMeta(rows, headerCount);
  return renderHtmlTable(meta, text);
}

/** A table's HTML as one block (CommonMark §4.6), without its blank lines, as
 *  written in the file, or as a cell's &#10;&#10; gives. Otherwise its tags show
 *  as text, and a list in it takes in what's after it in the document. In a
 *  cell's text, which a <pre> or a style shows as it is, those line ends are
 *  references, which read as they do. Where its first two lines could be a pipe
 *  table's, which is one before a block of HTML is, its first ends in its
 *  <table tag, which has no pipe before it. */
function asOneBlock(html: string): string {
  const text = normalizeNewlines(html), cells = cellTextRanges(text);
  let block = '', afterBlank = false, at = 0, cell = 0;
  for (const line of text.split('\n')) {
    const end = at - 1, blank = !/[^ \t]/.test(line);
    at += line.length + 1;
    while (cell < cells.length && cells[cell].end <= end) cell++;
    if (block && cell < cells.length && cells[cell].start <= end && (blank || afterBlank)) {
      block += '&#10;' + line;
      afterBlank = blank;
    } else if (!blank) {
      block += (block ? '\n' : '') + line;
      afterBlank = false;
    }
  }
  const second = block.indexOf('\n') + 1;
  return second > 0 && block.lastIndexOf('|', second - 1) !== -1 && /^[-:| \t]+$/.test(block.slice(second).split('\n', 1)[0]) ? block.replace(/^\s*<table(?=[ \t>])/i, '$&\n') : block;
}

/** Where the text of the cells of `html` starts and ends, out of its tags */
function cellTextRanges(html: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  if (!/\n[ \t]*(?:\n|$)/.test(html)) return ranges;
  let inCell = false;
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    const tag = piece.kind === 'tag' ? /^<(\/?)(?:(t[dh])|tr|table|thead|tbody|tfoot)(?=[\s/>])/i.exec(html.slice(at, piece.end)) : null;
    if (tag) inCell = !tag[1] && !!tag[2];
    else if (inCell && piece.kind === 'text') ranges.push({ start: at, end: piece.end });
    at = piece.end;
  }
  return ranges;
}

/**
 * Resolve an embedded .md file by extracting table blocks (pipe, grid, HTML)
 * with their preceding table directives, converting all tables to HTML format
 * so they can be tagged with data-embed-idx for round-trip tracking.
 *
 * Returns a string of directive comments and HTML tables.
 */
function resolveMdTables(content: string, text: { left: number }): string {
  // Phase 1: Extract table blocks and their preceding directives.
  // A "block" is a sequence of: optional directives, optional blank lines,
  // then a table (pipe, grid, or HTML). Non-table content is discarded.
  const { blocks, references } = extractTableBlocks(content);
  if (blocks.length === 0) return '';

  // Phase 2: Convert each block's table content to HTML.
  // CommonMark §§4.7 and 6.3. A definition anywhere in the embedded
  // file can supply a cell's link, even after the last table.
  const env: TableEnvironment = { references, linkCharsLeft: text.left };
  const outputParts: string[] = [];
  for (const block of blocks) {
    if (GRID_TABLE_SEPARATOR_RE.test(block.tableLines[0].trim()) && gridPaddingOutgrowsContent(block.tableLines)) {
      throw new Error('too many empty grid cells');
    }
    const html = tableContentToHtml(block.tableLines.join('\n'), env);
    if (html) {
      // Only emit directives when the block produced a valid table
      if (block.directives.length > 0) {
        outputParts.push(block.directives.join('\n'));
      }
      outputParts.push(asOneBlock(html));
    }
  }

  text.left = env.linkCharsLeft;
  return outputParts.join('\n\n');
}

/** Where each of `lines` is in text export reads no Markdown in: 'code' in
 *  a fenced or indented code block, as markdown-it reads them, with HTML
 *  blocks, a fence's line in which opens no code, and a fence in a list
 *  item, which the item's end closes, or in an HTML block export writes as
 *  text, as a <pre> or a <div> (see exportsLiterally), 'alone' where it is
 *  the line alone, as a directive's is, and 'within' where it holds more.
 *  But 'table' for a line that starts a table, <table, in such a block that
 *  a blank line ends before the table's </table>, and whose opener isn't
 *  one that only its end ends, as a <pre>'s, which holds the table as text
 *  even where markdown-it ends it at a blank line in a list item, by the
 *  opener markdown-it reads past the prefixes of the list items and quotes
 *  it's in (see HtmlBlockRegion): export reads a block as
 *  text where the block holds no table, as a <table> line alone before a
 *  blank line and the table's rows, but extractTableBlocks reads an embedded
 *  file's table to its </table>, past blank lines, as it did before it read
 *  HTML blocks. And whether an embed, at a line's start, in place of a
 *  line, which ends the list the line is in, leaves the code and HTML
 *  blocks after it as they are (see endsListInPlace) */
function literalLines(lines: string[], includeTables = false): LiteralLines {
  const text = lines.join('\n');
  const regions = computeMarkdownRegions(text,
    { inlineCode: false, html: 'all', literalHtml: exportsLiterally, includeLists: true, includeTables, exportQuotes: true,
      gridBorder: includeTables ? GRID_TABLE_SEPARATOR_RE : undefined });
  const { blockCodeRegions, literalHtmlRegions } = regions;
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1);
  const at = (line: number): Literal => {
    if (isInsideCodeRegion(starts[line], blockCodeRegions)) return 'code';
    const region = regionAt(starts[line], literalHtmlRegions);
    if (region && TABLE_START.test(lines[line].trim())) {
      // An end tag as the table reader finds one, not one in a comment
      if (!region.endsAtItsEnd && htmlTableEnd(text.slice(starts[line], region.end), 0) === undefined) return 'table';
    }
    return !region ? undefined : region.start === starts[line] && region.end <= starts[line + 1] ? 'alone' : 'within';
  };
  // The outer pipes are optional on each row. Use the table markdown-it
  // already read, up to a grid table, whose border it reads as a row too.
  const pipeTableEnd = (line: number): number => {
    const table = regionAt(starts[line], regions.tableRegions);
    if (!table || table.start !== starts[line]) return line;
    let end = line + 2;
    while (starts[end] < table.end && !GRID_TABLE_SEPARATOR_RE.test(lines[end].trim())) end++;
    return end;
  };
  const pastHtmlTable = (line: number): number => {
    const end = htmlTableEnd(text, starts[line]) ?? text.length;
    while (starts[line] < end) line++;
    return line;
  };
  return { at, pipeTableEnd, pastHtmlTable, references: regions.linkDefinitions, inPlace: line => endsListInPlace(starts[line], starts[line] + lines[line].length, regions) };
}

type Literal = 'code' | 'alone' | 'within' | 'table' | undefined;
interface LiteralLines {
  references?: Record<string, unknown>;
  at: (line: number) => Literal;
  inPlace: (line: number) => boolean;
  pipeTableEnd: (line: number) => number;
  pastHtmlTable: (line: number) => number;
}

interface TableBlock {
  directives: string[];
  tableLines: string[];
}

/**
 * Scan markdown content and extract table blocks with their preceding directives.
 */
function extractTableBlocks(content: string): { blocks: TableBlock[]; hasNonTableContent: boolean; references?: Record<string, unknown> } {
  const lines = content.split('\n');
  const blocks: TableBlock[] = [];
  let pendingDirectives: string[] = [];
  const literal = literalLines(lines, true);
  let hasNonTableContent = false;
  let i = 0;

  while (i < lines.length) {
    // Skip the lines of code blocks and of HTML blocks export writes as
    // text, but a directive's own, which hold no table, and which part a
    // directive from a table after them, and the start of a table that such
    // a block holds only part of, which the HTML table's case below reads
    const where = literal.at(i);
    if (where === 'code' || where === 'within' || (where === 'alone' && !TABLE_DIRECTIVE_RE.test(lines[i].trim()))) {
      if (lines[i].trim()) hasNonTableContent = true;
      pendingDirectives = [];
      i++;
      continue;
    }

    const trimmed = lines[i].trim();

    // Skip blank lines between directives and tables
    if (trimmed === '') {
      i++;
      continue;
    }

    // Collect table directives
    if (TABLE_DIRECTIVE_RE.test(trimmed)) {
      pendingDirectives.push(lines[i]);
      i++;
      continue;
    }

    // HTML table block
    if (TABLE_START.test(trimmed)) {
      const end = literal.pastHtmlTable(i);
      blocks.push({ directives: pendingDirectives, tableLines: lines.slice(i, end) });
      i = end;
      pendingDirectives = [];
      continue;
    }

    // Grid table (starts with +---+)
    if (GRID_TABLE_SEPARATOR_RE.test(trimmed)) {
      const start = i;
      i = gridTableEnd(lines, start, line => literal.pipeTableEnd(line) > line);
      const tableLines = lines.slice(start, i);
      if (tableLines.length >= 3) {
        blocks.push({ directives: pendingDirectives, tableLines });
        pendingDirectives = [];
      } else {
        hasNonTableContent = true;
      }
      continue;
    }

    const end = literal.pipeTableEnd(i);
    if (end > i) {
      blocks.push({ directives: pendingDirectives, tableLines: lines.slice(i, end) });
      pendingDirectives = [];
      i = end;
      continue;
    }

    // Non-table content — discard any pending directives
    hasNonTableContent = true;
    pendingDirectives = [];
    i++;
  }

  return { blocks, references: literal.references, hasNonTableContent: hasNonTableContent || pendingDirectives.length > 0 };
}

/** Use the same table boundaries for the editor's diagnostic and the embed. */
export function hasNonTableEmbedContent(content: string): boolean {
  const source = normalizeNewlines(content);
  return extractTableBlocks(source.slice(frontmatterRange(source)?.bodyStart ?? 0)).hasNonTableContent;
}

/**
 * Convert table content (pipe, grid, or HTML) to an HTML <table> string.
 * Uses preprocessGridTables + the Markdown parser to handle all formats uniformly.
 */
function tableContentToHtml(tableContent: string, env: TableEnvironment): string | null {
  // If already HTML, return as-is
  if (TABLE_START.test(tableContent.trim())) {
    return tableContent.trim();
  }

  // Run through grid table preprocessor (converts grid tables to placeholders)
  const processed = preprocessGridTables(tableContent);

  // Check if a grid table placeholder was generated
  const placeholderMatch = processed.match(new RegExp(GRID_TABLE_PLACEHOLDER_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([A-Za-z0-9+/=]+)\\s*-->'));
  // Decode the grid table data and render to HTML
  const data = placeholderMatch ? decodeGridPlaceholder(placeholderMatch[1]) : null;
  if (data) return gridTableDataToHtml(data, env);

  // Must be a pipe table — render it as Markdown
  const html = sharedMarkdownIt.render(processed, env);

  // A cell's inline HTML may include </table> in a comment or a
  // quoted value, just as in an embedded HTML table.
  const start = html.indexOf('<table>');
  const end = start < 0 ? undefined : htmlTableEnd(html, start);
  return end === undefined ? null : html.slice(start, end);
}

/**
 * Convert GridTableData to an HTML <table> string.
 */
function gridTableDataToHtml(data: GridTableData, env: TableEnvironment): string {
  const alignAttr = (ci: number) => gridColumnAlign(data, ci) ? ' align="' + gridColumnAlign(data, ci) + '"' : '';
  const headerRows = data.rows.filter(r => r.header);
  const bodyRows = data.rows.filter(r => !r.header);

  let html = '<table>';

  if (headerRows.length > 0) {
    html += '<thead>';
    for (const row of headerRows) {
      html += '<tr>';
      for (const [ci, cell] of row.cells.entries()) {
        const formatted = sharedMarkdownIt.renderInline(cell, env);
        html += '<th' + alignAttr(ci) + '>' + formatted + '</th>';
      }
      html += '</tr>';
    }
    html += '</thead>';
  }

  if (bodyRows.length > 0) {
    html += '<tbody>';
    for (const row of bodyRows) {
      html += '<tr>';
      for (const [ci, cell] of row.cells.entries()) {
        const formatted = sharedMarkdownIt.renderInline(cell, env);
        html += '<td' + alignAttr(ci) + '>' + formatted + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody>';
  }

  html += '</table>';
  return html;
}
