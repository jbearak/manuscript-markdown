import { pushAll } from './arrays';
import { parseCsv, csvToHtmlTableMeta } from './csv-parser';
import { embedLineBreaks, embedWhitespaceStyle, MAX_DOCUMENT_EMBED_INPUT, MAX_DOCUMENT_EMBED_TEXT, MAX_EMBED_CELLS, TOO_MUCH_EMBED_INPUT, TOO_MUCH_EMBED_TEXT, htmlPieceAt, htmlTableEnd, withoutMarks, type HtmlTableCell, type HtmlTableMeta, type HtmlTableRun } from './html-table-parser';
import { isForeignNetworkPath } from './network-path';
import type { ProjectFiles } from './project-files';
import { preprocessGridTables, decodeGridPlaceholder, gridColumnAlign, gridTableEnd, gridPaddingOutgrowsContent, GRID_TABLE_PLACEHOLDER_PREFIX, GRID_TABLE_SEPARATOR_RE, type GridTableData } from './grid-table-preprocess';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { createHash } from 'crypto';
import { realpathSync } from 'fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'path';
import type { SectionFolders } from './markdown-embed-paths';
import { lineCount } from './line-map';
import { citationsDefineNoLinks } from './link-definitions';
import { criticSpanStarts, RESOLVED_MARKER } from './critic-markup';
import { criticSpanAt, includeShortcode, type CriticSpan } from './inline-syntax';
import { tableCaptionSource } from './captions';
import { closingBlockAtEnd, computeLineStarts, computeMarkdownRegions, endsListInPlace, isInsideCodeRegion, regionAt, mergeRegions } from './code-regions';
import { exportsLiterally } from './html-blocks';
import { normalizeNewlines } from './newlines';
import { frontmatterRange, maskFrontmatter } from './frontmatter';
import { extractFootnoteDefinitions, parseMd, type MdRun } from './md-to-docx-parse';
import { LruCache } from './lru-cache';
import { isRds, rdsBlocked, type RdsJson, type RdsPart } from './rds-values';
import { rdsTables } from './rds-tables';
import { DIRECTIVE_VALUE } from './style-fence';

const sharedMarkdownIt = new MarkdownIt({ html: true }).use(citationsDefineNoLinks);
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
   *  paths still use `absolutePath`. */
  readFile(absolutePath: string, maxBytes?: number, target?: string): Uint8Array | null;
  resolveRelative(basePath: string, relativePath: string): string;
  /** The files a paper may show (see project-files.ts), any where not given,
   *  as in tests. Checked by who asks for a file, with the paper it's for. */
  project?: ProjectFiles;
  /** When the file was last changed, in milliseconds, or undefined where
   *  it can't be found, for a values file's from= (see values.ts) */
  modifiedTime?(absolutePath: string): number | undefined;
  /** When git last committed the file, in milliseconds, where it's tracked
   *  and unchanged since, its time `modified` (see git-times.ts) */
  committedTime?(absolutePath: string, modified: number): number | undefined;
  /** An .rds file's values, or its tables, as JSON, which R writes, or why
   *  there's none (see rds-values.ts); undefined where the file isn't
   *  there. Without this, R is off. */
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
 *  and write `text` characters of Markdown and cell text (MAX_DOCUMENT_EMBED_TEXT) */
export interface EmbedBudget {
  left: number;
  input?: number;
  text?: number;
}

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
function asComment(directive: string): string {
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
  /** Closing lines added to keep unfinished blocks inside their own files. */
  addedBlockEnds: number;
  markdownEmbeds?: MarkdownEmbeds;
  folders?: SectionFolders;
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
  /** In a comment of CriticMarkup's that holds no section */
  inComment?: true;
}

/** Read the body and each note separately for preview, export, links and
 * diagnostics. Restore the label or indent removed from a note's line
 * when locating the directive in the editor. */
export function documentEmbeds(text: string): DocumentEmbed[] {
  if (!HAS_EMBED.test(text)) return [];
  return embedsInBody(maskFrontmatter(normalizeNewlines(text)));
}

/** Notes which of `embeds`, those of `text` by the lines `starts` starts,
 *  are in a comment, as export reads the text. Not in one with a section in
 *  it, which goes on each side of it (see changesAcrossSections) */
function noteEmbedsInComments(text: string, embeds: { embed: DocumentEmbed; at: number }[]): void {
  if (!embeds.length || !text.includes('>>')) return;
  const from = (at: number) => firstFrom(embeds, embed => embed.at >= at);
  const collect = ({ span, inner }: NestedSpan) => {
    const held = embeds.slice(from(span.contentStart), from(span.contentEnd));
    if (span.kind === 'comment' && !held.some(({ embed }) => isMarkdownEmbed(embed.directive))) for (const { embed } of held) embed.inComment = true;
    inner.forEach(collect);
  };
  spansWithin(text, 0, (start, end) => from(start) < from(end)).forEach(collect);
}

function embedsInBody(markdown: string, noteLabels?: Map<number, string>): DocumentEmbed[] {
  const hasNotes = markdown.includes('[^');
  if (!HAS_EMBED.test(markdown) && !(noteLabels && hasNotes)) return [];
  const written = markdown.split('\n');
  const embeds: DocumentEmbed[] = [];
  const scan = (part: string, original: (index: number) => number, note?: string) => {
    if (!HAS_EMBED.test(part)) return;
    const rows = part === markdown ? written : part.split('\n'), first = embeds.length, starts: number[] = [];
    const read = embedReader(rows);
    let at = 0;
    rows.forEach((source, index) => {
      const directive = read(index), start = at;
      at += source.length + 1;
      if (!directive) return;
      const line = original(index);
      starts.push(start);
      embeds.push({ directive, line, source, startCol: written[line].length - source.length, note });
    });
    noteEmbedsInComments(part, starts.map((at, k) => ({ embed: embeds[first + k], at })));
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

/** An .xlsx workbook, or an .rds file's tables */
interface CachedWorkbook {
  table: (directive: EmbedDirective) => HtmlTableMeta;
  bytes: number;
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

export interface MarkdownEmbeds {
  parentNotes: string[];
  sections: { id: string; directive: string; notes: string[]; inNote?: string }[];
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

/** Where a line of the assembled paper starts a section, or its end is
 *  before one (`isEnd`), with the line it starts on where it's in a note
 *  (`inNote`), or starts a table of `table` lines, after `before` characters
 *  of the first and `indent` of the others, or where a change goes into a
 *  note or out of one, over `note` lines, which none of its marks go on */
interface FileBoundary { line: number; isEnd?: boolean; inNote?: number; table?: number; before?: number; indent?: number; note?: number }

/** The body of the paper or of a note, as export reads each on its own: its
 *  text, a note's without the indent of its lines, with where each line
 *  starts in it and in the paper, and where a section or a table cuts it */
interface PaperText {
  text: string;
  starts: number[];
  offsets: number[];
  cuts: { start: number; end: number; isSection: boolean; isDefinition: boolean }[];
  /** Where the marks in it that another text takes out start, in the paper */
  others: ReadonlySet<number>;
  isNote: boolean;
}

/** `src` with a word in place of each embedded table, as long as it was */
function withoutTables(src: string, boundaries: readonly FileBoundary[]): string {
  const lines = src.split('\n');
  for (const { line, table = 0, before = 0, indent = 0 } of boundaries) for (let k = line; k < line + table; k++) {
    const at = k > line ? indent : before;
    lines[k] = (lines[k].slice(0, at) + (k > line ? '' : 'x')).padEnd(lines[k].length);
  }
  return lines.join('\n');
}

/** What export reads of `markdown`, its body and its notes: the words it and
 *  its comments show, but those that are Markdown's in one text and none in
 *  another, as a list's numbers, the comments, the images, and how many
 *  tables it has */
function shownIn(markdown: string): { words: Map<string, number>; comments: Map<string, number>; images: Map<string, number>; tables: number } {
  const words = new Map<string, number>(), comments = new Map<string, number>(), images = new Map<string, number>();
  const add = (found: Map<string, number>, key: string) => { found.set(key, (found.get(key) ?? 0) + 1); };
  const addWords = (text: string) => {
    for (const [word] of text.replace(/<\/?[A-Za-z][^<>]*>|\{#[^{}]*\}|\[(?:![A-Za-z]+|[ xX])\]|^[ \t]*\d{1,9}[.)](?=[ \t])/gm, ' ').matchAll(/[\p{L}\p{N}]+/gu)) add(words, word);
  };
  const read = (runs: readonly MdRun[]): string => {
    let text = '';
    for (const run of runs) {
      if (run.commentText !== undefined) for (const body of [run.commentText, ...run.replies?.map(reply => reply.text) ?? []]) {
        add(comments, body.replace(/\s+/g, ' ').trim());
        addWords(body);
      }
      if (run.type === 'image') add(images, run.imageSrc ?? '');
      else if (run.type === 'softbreak' || run.type === 'hardbreak') text += '\n';
      else if (run.type === 'html_comment' || run.type === 'critic_comment') continue;
      else text += run.oldRuns || run.newRuns ? read(run.oldRuns ?? []) + ' ' + read(run.newRuns ?? []) : run.innerRuns ? read(run.innerRuns) : run.text + ' ' + (run.newText ?? '');
    }
    return text;
  };
  let tables = 0;
  const texts: [string, boolean][] = [];
  const { cleaned } = extractFootnoteDefinitions(maskFrontmatter(markdown), (_label, body) => { texts.push([body, true]); });
  for (const [text, inNote] of [[cleaned, false] as [string, boolean], ...texts]) for (const { type, runs, rows, language, tableCaption } of parseMd(preprocessGridTables(text), [], false, undefined, undefined, undefined, inNote)) {
    if (type === 'table') tables++;
    addWords((language ?? '') + '\n' + read(runs) + '\n' + read(tableCaption?.runs ?? []));
    for (const row of rows ?? []) for (const cell of row.cells) addWords(read(cell.runs));
  }
  return { words, comments, images, tables };
}

/** Whether `after` shows the words `before` does, with each comment whole, no
 *  image that hasn't, and as many tables or more, as a change can hold one
 *  only as text */
function showsAsMuch(after: ReturnType<typeof shownIn>, before: ReturnType<typeof shownIn>): boolean {
  const holds = (all: Map<string, number>, some: Map<string, number>) => [...some].every(([key, count]) => (all.get(key) ?? 0) >= count);
  return after.tables >= before.tables && holds(after.words, before.words) && holds(before.words, after.words) && holds(after.comments, before.comments) && holds(before.images, after.images);
}

/** The paper's texts that a section or a table cuts. A cut is between lines
 *  in the preview, and a hidden line of its own in Word (`tracked`). A change
 *  over one that goes into, out of or over a note, as over the end of the
 *  paper and its notes, has all its marks in the paper's and in the note's,
 *  and a cut where it starts or ends in the note. A note's definition in it
 *  stays out of it, but not its later paragraphs, in one it only goes over
 *  from its first section. */
function cutTexts(src: string, lines: string[], boundaries: FileBoundary[], tracked: boolean): PaperText[] {
  const offsets = computeLineStarts(src);
  // As one in a change isn't yet a block of its own, so a line in it, as of a
  // note, a fence or the YAML's end, would be the paper's
  const masked = maskFrontmatter(withoutTables(src, boundaries)), body = masked.split('\n');
  // Its lines, and by their number in the paper the marks it has from
  // others' lines, with where those start that others take out
  interface Mark { at: number; text: string }
  interface OwnText { first: number; after: number; lines: string[]; cuts: FileBoundary[]; marks: Map<number, Mark[]>; others: Set<number> }
  const own = (first: number, lines: string[]): OwnText => ({ first, after: first + lines.length, lines, cuts: [], marks: new Map(), others: new Set() });
  const notes: OwnText[] = [];
  if (src.includes('[^')) extractFootnoteDefinitions(masked, (_label, text, first) => { notes.push(own(first, text.split('\n'))); });
  const paper = own(0, body);
  const noteFrom = (line: number) => firstFrom(notes, ({ after }) => after > line);
  const noteOf = (line: number) => {
    const note = notes[noteFrom(line)];
    return note && note.first <= line ? note : undefined;
  };
  // Each in the text its directive is in, not one its own text or the line
  // after it is in. And each note's first section
  const sectionIn = new Map<OwnText, FileBoundary>();
  for (const cut of boundaries) {
    const line = cut.table ? cut.line : cut.inNote, note = line === undefined ? undefined : noteOf(line);
    (note ?? paper).cuts.push(cut);
    if (note && !cut.table && !sectionIn.has(note)) sectionIn.set(note, cut);
  }
  for (const { first, after } of notes) body.fill('', first, after);
  if (notes.length) {
    const lineOf = (at: number) => firstFrom(offsets, start => start > at) - 1;
    const across = ({ start, end }: { start: number; end: number }) => noteFrom(lineOf(start)) < firstFrom(notes, ({ first }) => first > lineOf(end - 1))
      && firstFrom(boundaries, cut => lineIn(cut) >= lineOf(start)) < firstFrom(boundaries, cut => lineIn(cut) > lineOf(end - 1));
    const lineIn = ({ line, isEnd }: FileBoundary) => isEnd ? line - 1 : line;
    const state = { src: masked, posMax: masked.length };
    // The changes that are whole in one of the texts, read alone as export
    // does, by where they start, and where they end. Not one over another's
    // opener, whose closer may be that one's
    const whole = new Map<number, NestedSpan['span']>(), wholeEnds = new Set<number>();
    const readAlone = (text: string, inPaper: (at: number) => number) => {
      const add = ({ start, span, inner }: NestedSpan) => {
        inner.forEach(add);
        if (text.slice(span.contentStart, span.contentEnd).includes(text.slice(start, start + 3))) return;
        const { contentStart, contentEnd, end } = span;
        whole.set(inPaper(start), { ...span, contentStart: inPaper(contentStart), contentEnd: inPaper(contentEnd), end: inPaper(end), ...'separator' in span ? { separator: inPaper(span.separator) } : {} });
        wholeEnds.add(inPaper(contentEnd));
      };
      spansWithin(text).forEach(add);
    };
    const readTexts = () => {
      readAlone(body.map((line, k) => line.padEnd(lines[k].length)).join('\n'), at => at);
      for (const { first, lines: own } of notes) {
        const text = own.join('\n'), begins = computeLineStarts(text);
        readAlone(text, at => {
          const line = firstFrom(begins, start => start > at) - 1;
          return offsets[first + line] + lines[first + line].length - own[line].length + at - begins[line];
        });
      }
    };
    let isRead = false;
    for (const { start, span: read } of spansWithin(masked, 0, (start, end) => across({ start, end }))) {
      let span = read;
      const starts = noteOf(lineOf(start));
      // A change of the body's over a note, or of a note's, whose closer or
      // ~> comes after one of the other's
      if (starts !== noteOf(lineOf(span.contentEnd)) || span.kind === 'substitution' && starts !== noteOf(lineOf(span.separator))) {
        if (!isRead) readTexts();
        isRead = true;
        const own = whole.get(start);
        if (own ? !across({ start, end: own.end }) : wholeEnds.has(span.contentEnd)) continue;
        span = own ?? span;
      }
      const ends = noteOf(lineOf(span.contentEnd));
      if (starts && starts === ends) continue;
      const after = span.kind === 'highlight' ? criticSpanAt(state, span.end) : undefined;
      const marks: [number, number][] = [[start, span.contentStart], ...span.kind === 'substitution' ? [[span.separator, span.separator + 2] satisfies [number, number]] : [], [span.contentEnd, span.end]];
      const cutNotes = new Set<OwnText | undefined>([starts]);
      for (let k = noteFrom(lineOf(start)) + (starts ? 1 : 0); k < notes.length && offsets[notes[k].first] < span.contentEnd; k++) {
        const note = notes[k], section = sectionIn.get(note);
        // From its first section, where the change goes on over it, or else
        // its second paragraph
        const cutBySection = note !== ends && section;
        const paragraph = cutBySection ? section.line - note.first : note.lines.indexOf('', note.lines.findIndex(line => line !== ''));
        // Its definition too, where a substitution's ~> is in it
        const all = span.kind === 'substitution' && noteOf(lineOf(span.separator)) === note;
        const isCut = after?.kind !== 'comment' && paragraph >= 0 && offsets[note.first + paragraph] < span.contentEnd && (note === ends || cutBySection);
        // One the change only goes over leaves the paper's as it is, as one
        // with a paragraph in a table's place does, but where a section in it
        // cuts both or the ~> is out of the paper's
        if (note === ends || all || section) paper.cuts.push({ line: note.first, note: 0 });
        if (!all && !isCut) continue;
        cutNotes.add(note);
        note.cuts.push({ line: note.first, note: all ? 0 : paragraph });
        if (note !== ends) note.cuts.push({ line: note.after, note: 0 });
      }
      if (starts) for (const text of [paper, starts]) text.cuts.push({ line: starts.after, note: 0 });
      /** Puts the marks on others' lines in `text`. Each text takes out its
       *  own, where the change is cut in it, and the paper's those of a note
       *  it isn't cut in */
      const keep = (text: OwnText, marked = marks) => {
        for (const [begin, end] of marked) for (let line = lineOf(begin); line < offsets.length && offsets[line] < end; line++) {
          const note = noteOf(line);
          if (text === paper ? !note : note === text) continue;
          if (text !== paper || cutNotes.has(note)) text.others.add(begin);
          const at = Math.max(0, begin - offsets[line]), kept = text.marks.get(line);
          const mark = { at, text: lines[line].slice(at, end - offsets[line]) };
          if (kept) kept.push(mark); else text.marks.set(line, [mark]);
        }
      };
      // The comment on a highlight stays the body's
      keep(paper, after?.kind === 'comment' ? [...marks, [span.end, after.end]] : marks);
      for (const note of cutNotes) if (note) keep(note);
    }
  }
  return [paper, ...notes].filter(({ cuts }) => cuts.length).map(({ first, lines: ownLines, cuts, marks, others }) => {
    // The marks' lines before and after its own, a blank line between those
    // that aren't next to each other
    const order: { line: number; at: number; text: string }[] = [];
    const add = (line: number, at: number, text: string) => {
      const last = order.length ? order[order.length - 1].line : line - 1;
      if (last < line - 1) order.push({ line: line - 1, at: 0, text: '' });
      order.push({ line, at, text });
    };
    // After a space that makes no code, so a cut where the line starts is
    // before the mark
    const addMarks = ({ line, marks }: { line: number; marks: Mark[] }) => { for (const { at, text } of marks) add(line, at - 1, '\u00a0' + text); };
    const kept = [...marks].sort(([a], [b]) => a - b).map(([line, marks]) => ({ line, marks: marks.sort((a, b) => a.at - b.at) }));
    const isPaper = ownLines === body;
    let k = 0;
    for (; k < kept.length && kept[k].line < first; k++) addMarks(kept[k]);
    ownLines.forEach((text, at) => add(first + at, lines[first + at].length - text.length, text));
    for (; k < kept.length && !isPaper; k++) addMarks(kept[k]);
    // The paper's go on the notes' lines, after such spaces
    if (isPaper) for (const { line, marks } of kept) order[line] = { line, at: 0, text: marks.reduce((text, mark) => text.padEnd(mark.at, '\u00a0') + mark.text, '') };
    const text = order.map(({ text }) => text).join('\n'), starts = computeLineStarts(text);
    return {
      text, starts, others, isNote: !isPaper,
      offsets: order.map(({ line, at }) => offsets[line] + at),
      // Not a section's end at the end of a note
      cuts: cuts.filter(({ line }) => line <= order[order.length - 1].line).sort((a, b) => a.line - b.line).map(({ line, table, note }) => {
        const at = firstFrom(order, ({ line: number }) => number >= line), last = at + (table || note || 1) - 1;
        return { start: starts[at], end: table || note || tracked && note === undefined ? starts[last] + order[last].text.length : starts[at], isSection: !table && note === undefined, isDefinition: !!note };
      }),
    };
  });
}

/** A block of `text` that is no paragraph or heading, by the lines it starts
 * on and ends before: a table, code, HTML or a rule, and whether it's whole,
 * a table with all its lines hold in its cells, code with the fence that ends
 * it, and HTML that ends in a tag */
interface LeafBlock { first: number; after: number; isWhole: boolean }

/** Where the paragraphs' text of `text` starts and ends, which can carry
 * inline changes, and the blocks between. Leave list and heading markers in
 * place. Wrapping a whole section in {++ ++} would turn its tables into
 * text. */
function proseRanges(text: string): { prose: Array<{ from: number; to: number }>; blocks: LeafBlock[] } {
  const lines = text.split('\n');
  const starts = computeLineStarts(text);
  const tokens: Token[] = [];
  sharedMarkdownIt.block.parse(text, sharedMarkdownIt, {}, tokens);
  const prose = [], blocks: LeafBlock[] = [];
  // The row of the table being read, and what its cells hold
  let row: number | undefined, cells = '';
  const shown = (text: string) => text.replace(/[\s|\\]+/g, '');
  for (const token of tokens) {
    if (token.map && /^(?:table_open|fence|code_block|html_block|hr)$/.test(token.type)) {
      const [first, after] = token.map, isWhole = token.type === 'fence' ? after - first - 2 === lineCount(token.content) - 1 : token.type !== 'html_block' || token.content.trimEnd().endsWith('>');
      blocks.push({ first, after, isWhole });
    } else if (token.type === 'tr_open') [row, cells] = [token.map?.[0], ''];
    else if (token.type === 'tr_close') {
      // Not what's in a cell the header has none of
      if (row !== undefined && !shown(lines[row]).endsWith(shown(cells))) blocks[blocks.length - 1].isWhole = false;
      row = undefined;
    } else if (row !== undefined && token.type === 'inline') cells += token.content;
    if (token.type !== 'inline' || !token.map || !token.content || tableCaptionSource(token.content)) continue;
    let first = token.map[0], last = token.map[1] - 1;
    // Not a line of another text's marks alone, as of a note's definition
    // right under the paragraph (see cutTexts)
    while (first < last && !lines[first].trim()) first++;
    while (last > first && !lines[last].trim()) last--;
    const left = lines[first].lastIndexOf(token.content.split('\n', 1)[0]);
    if (left < 0) continue;
    // An ATX heading can end with closing hashes outside its inline text.
    const from = starts[first] + left;
    const to = first === last ? from + token.content.length : starts[last] + lines[last].trimEnd().length;
    prose.push({ from, to });
  }
  return { prose, blocks };
}

/** A CriticMarkup span with text in it, where it starts, and the ones in
 *  that text */
interface NestedSpan { start: number; span: Extract<CriticSpan, { contentStart: number }>; inner: NestedSpan[] }

/** The spans in `text`, at `offset` in the one it's of, as export reads
 *  them, with those in them, but not in a comment, which has none. As each
 *  kind ends at its first closer, none is in another of its kind. */
function spansWithin(text: string, offset = 0, wanted: (from: number, to: number) => boolean = () => true): NestedSpan[] {
  const state = { src: text, posMax: text.length };
  return criticSpanStarts(text).flatMap(at => {
    const span = criticSpanAt(state, at);
    if (!span || !('contentStart' in span) || !wanted(offset + at, offset + span.end)) return [];
    const inner = span.kind === 'comment' ? [] : spansWithin(text.slice(span.contentStart, span.contentEnd), offset + span.contentStart);
    return [{ start: offset + at, inner, span: {
      ...span, contentStart: offset + span.contentStart, contentEnd: offset + span.contentEnd, end: offset + span.end,
      ...'separator' in span ? { separator: offset + span.separator } : {},
    } }];
  });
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

/** Keep a change spanning an include on the corresponding text in each
 * file, and one spanning a table on the text around it. Joining the hidden
 * line of a boundary into the revision would print its ID. A change in
 * another goes on the same text. Keep all line ends for preview scroll sync
 * and file-relative links. */
function changesAcrossSections(src: string, lines: string[], boundaries: FileBoundary[], tracked: boolean): string {
  if (!boundaries.length || !src.includes('{')) return src;
  const state = { src, posMax: src.length };
  let comment = 0;
  let usedIds: Set<string> | undefined;
  const newId = () => {
    if (!usedIds) {
      usedIds = new Set();
      for (let at = src.indexOf('{'); at >= 0; at = src.indexOf('{', at + 1)) {
        const marker = criticSpanAt(state, at);
        if (marker && 'id' in marker && marker.id) usedIds.add(marker.id);
      }
    }
    let id;
    do { id = String(++comment); } while (usedIds.has(id));
    return id;
  };
  const texts = cutTexts(src, lines, boundaries, tracked).map(({ starts, offsets, others, ...text }) => ({ text, others, inPaper: (at: number) => {
    const line = firstFrom(starts, start => start > at) - 1;
    return offsets[line] + at - starts[line];
  } }));
  // Those over a section in the paper itself, which can't stay in a note either
  const fixed = new Set<number>();
  for (const { text, inPaper } of texts) changesAcrossCuts(text, newId, (start, canStay) => {
    if (!canStay) fixed.add(inPaper(start));
    return true;
  });
  /** What goes on each change's text, with those that start at one of `stays`
   *  in the paper as they are, or all that can stay (see changesInBlocks), and
   *  where the others of those start */
  const editsWith = (stays: ReadonlySet<number>, round = 1): { edits: Edit[]; stays: ReadonlySet<number>; placed: number[] } => {
    comment = 0;
    // All where one that stays has others stay each time
    const all = round === 5;
    const edits: Edit[] = [], stuck: number[] = [], placed = new Set<number>();
    for (const { text, others, inPaper } of texts) {
      const read = changesAcrossCuts(text, newId, (start, canStay) => {
        const isStuck = canStay && (all || stays.has(inPaper(start)));
        if (canStay && !isStuck) placed.add(inPaper(start));
        return isStuck;
      }, start => fixed.has(inPaper(start)));
      for (const start of read.stuck) stuck.push(inPaper(start));
      for (const edit of read.edits) if (!others.has(inPaper(edit.at))) edits.push({ ...edit, at: inPaper(edit.at), end: inPaper(edit.end) });
    }
    return stuck.length ? editsWith(new Set([...stays, ...stuck]), round + 1) : { edits, stays, placed: [...placed].sort((a, b) => a - b) };
  };
  const edited = (text: string, edits: readonly Edit[]): string => {
    const order = edits.map((_, k) => k).sort((a, b) => edits[a].at - edits[b].at || a - b);
    const output: string[] = [];
    // Whether the line holds only whitespace so far, to which the spaces after
    // a closer taken out of it would add, four of them making code
    let at = 0, isBlank = true;
    const push = (text: string) => {
      output.push(text);
      isBlank = /^[ \t]*$/.test(text.slice(text.lastIndexOf('\n') + 1)) && (isBlank || text.includes('\n'));
    };
    for (const k of order) {
      push(text.slice(at, edits[k].at));
      push(edits[k].text);
      at = Math.max(at, edits[k].end);
      if (edits[k].closes && isBlank) while (text[at] === ' ' || text[at] === '\t') at++;
    }
    return output.join('') + text.slice(at);
  };
  let placed = editsWith(new Set());
  // Those stay as they are where the paper would show less, or more, as a mark
  // an address takes in, which only export's own reading of it can tell, with
  // a word in each table's place. By halves, as one leaves the others as they
  // were
  if (placed.placed.length) {
    const masked = withoutTables(src, boundaries), before = shownIn(edited(masked, editsWith(new Set(), 5).edits));
    const { stays, placed: starts } = placed, lost = new Set(stays);
    let reads = 0;
    const loses = (some: readonly number[]) => ++reads > 40 || !showsAsMuch(shownIn(edited(masked, editsWith(new Set([...stays, ...starts.filter(start => !some.includes(start))])).edits)), before);
    const check = (some: readonly number[]) => {
      if (!some.length || !loses(some)) return;
      if (some.length === 1) lost.add(some[0]);
      else for (const half of [some.slice(0, some.length >> 1), some.slice(some.length >> 1)]) check(half);
    };
    check(starts);
    if (lost.size > stays.size) placed = editsWith(lost);
  }
  return placed.edits.length ? edited(src, placed.edits) : src;
}

/** What goes at `at` in place of the text up to `end`, those at the same
 *  place in order, and whether that's a span's closer */
interface Edit { at: number; end: number; text: string; closes?: true }

/** A mark of the change that starts at `of`, where it was in what's read
 *  without it, and whether the comment on a highlight went with its closer */
interface TakenMark { of: number; at: number; kind: 'opener' | 'separator' | 'closer'; hasComment: boolean }

/** The most text the marks of changes over tables add to a paper */
const MAX_COPIED_MARKS = 16_000_000;

/** Where the changes start that can't go on the text around their tables
 *  alone, by `marks`, theirs in order in `read`: those with a mark in a block
 *  that's no paragraph (see proseRanges) but at its start or its end, with
 *  nothing beside it, as a table would take in what goes on after its last
 *  row, or over one that isn't whole, as with a comment after that */
function changesInBlocks(read: string, marks: TakenMark[], { prose, blocks }: ReturnType<typeof proseRanges>): number[] {
  const starts = computeLineStarts(read), stuck = new Set<number>();
  const lineOf = (at: number) => firstFrom(starts, start => start > at) - 1;
  const isProse = (at: number) => { const range = prose[firstFrom(prose, ({ to }) => to >= at)]; return !!range && range.from <= at; };
  // Where a line's text starts and ends, once for the many marks it can have
  const texts = new Map<number, { from: number; to: number }>();
  const textOf = (line: number) => {
    let found = texts.get(line);
    if (!found) {
      const start = starts[line] ?? 0, text = line in starts ? read.slice(start, (starts[line + 1] ?? read.length + 1) - 1) : '', { length } = text.trim();
      const from = length ? start + text.length - text.trimStart().length : start;
      texts.set(line, found = { from, to: from + length });
    }
    return found;
  };
  const isBlank = (line: number) => textOf(line).from === textOf(line).to;
  // The lines each goes over
  const spans = new Map<number, { first: number; last: number }>();
  for (const { of, at, kind, hasComment } of marks) {
    const line = lineOf(at), span = spans.get(of);
    if (span) span.last = line;
    else spans.set(of, { first: line, last: line });
    if (stuck.has(of) || isProse(at)) continue;
    if (isBlank(line)) {
      // Its comment goes on in the paragraph before it, or starts one
      if (hasComment && !isBlank(line - 1) && !isProse(textOf(line - 1).to)) stuck.add(of);
      continue;
    }
    const block = blocks[firstFrom(blocks, ({ after }) => after > line)], { from, to } = textOf(line);
    if (!block || block.first > line) continue;
    const isStart = from >= at && block.first === line, isEnd = to <= at && !hasComment && block.after === line + 1;
    if (!isStart && (kind === 'opener' || !isEnd)) stuck.add(of);
  }
  for (const [of, { first, last }] of spans) for (let k = firstFrom(blocks, ({ after }) => after > first); blocks[k]?.first <= last; k++) if (!blocks[k].isWhole) stuck.add(of);
  return [...stuck];
}

/** The edits that put each span over one of `cuts` in `text` on the prose
 *  around it, with an ID of `newId`'s where one needs it, but not one that
 *  `stays`, and where those start that can't go so and can stay, over tables
 *  alone or in a note (see changesInBlocks) */
function changesAcrossCuts({ text, cuts, isNote }: Pick<PaperText, 'text' | 'cuts' | 'isNote'>, newId: () => string, stays: (start: number, canStay: boolean) => boolean, isFixed: (start: number) => boolean = () => false): { edits: Edit[]; stuck: number[] } {
  const cutsIn = ({ contentStart, contentEnd }: { contentStart: number; contentEnd: number }) =>
    cuts.slice(firstFrom(cuts, cut => cut.start >= contentStart), firstFrom(cuts, cut => cut.start >= contentEnd));
  // Each span a cut is in, and the comments in it that none is in
  const spans = spansWithin(text, 0, (from, to) => cutsIn({ contentStart: from, contentEnd: to }).length > 0).flatMap(nested => {
    const within = cutsIn(nested.span), canStay = (isNote || !within.some(({ isSection }) => isSection)) && !isFixed(nested.start), whole = new Set<NestedSpan['span']>();
    if (!within.length || stays(nested.start, canStay)) return [];
    const collect = ({ span, inner }: NestedSpan) => {
      if (span.kind === 'comment' && !cutsIn(span).length) whole.add(span);
      inner.forEach(collect);
    };
    collect(nested);
    return [{ nested, within, whole, canStay }];
  });
  if (!spans.length) return { edits: [], stuck: [] };
  // As export reads it once they're cut: without the marks of those, which go
  // on the text, so a block right after an opener or before a closer is one,
  // and with a comment that stays whole on one line, a paragraph's
  let from = 0, length = 0, startsLine = true;
  const pieces: string[] = [];
  // Read from each piece, as reading the end of all of them would take time
  // in their length
  const push = (piece: string) => {
    pieces.push(piece);
    length += piece.length;
    let k = piece.length;
    while (k > 0 && (piece[k - 1] === ' ' || piece[k - 1] === '\t')) k--;
    if (k > 0) startsLine = piece[k - 1] === '\n';
  };
  const removed: { at: number; length: number; mark: number }[] = [];
  // Those marks of the change being read, where it's over tables alone
  const marks: TakenMark[] = [];
  let of: number | undefined;
  const state = { src: text, posMax: text.length };
  const without = (start: number, end: number, kind: TakenMark['kind'], hasComment = false) => {
    push(text.slice(from, start));
    if (of !== undefined) marks.push({ of, at: length, kind, hasComment });
    from = end;
    // Nor do the spaces after one at a line's start make code
    if (startsLine) while (text[from] === ' ' || text[from] === '\t') from++;
    removed.push({ at: length, length: from - start, mark: end - start });
  };
  const readSpan = ({ start, span, inner }: NestedSpan, whole: ReadonlySet<NestedSpan['span']>) => {
    if (start < from) return;
    if (whole.has(span)) {
      push(text.slice(from, span.contentStart) + text.slice(span.contentStart, span.contentEnd).replace(/\n/g, ' '));
      from = span.contentEnd;
    } else if (cutsIn(span).length) {
      without(start, span.contentStart, 'opener');
      let separator = span.kind === 'substitution' ? span.separator : Infinity;
      for (const nested of [...inner, undefined]) {
        if (separator < (nested?.start ?? span.contentEnd)) {
          if (separator >= from) without(separator, separator + 2, 'separator');
          separator = Infinity;
        }
        if (nested) readSpan(nested, whole);
      }
      // And the comment on a highlight
      const after = span.kind === 'highlight' ? criticSpanAt(state, span.end) : undefined;
      const hasComment = after?.kind === 'comment' && !after.id;
      without(span.contentEnd, hasComment ? after.end : span.end, 'closer', hasComment);
    }
  };
  for (const { nested, whole, canStay } of spans) {
    of = canStay ? nested.start : undefined;
    readSpan(nested, whole);
  }
  push(text.slice(from));
  let read = pieces.join('');
  if (read.includes('[^')) {
    const lines = read.split('\n');
    extractFootnoteDefinitions(read, (_label, body, first) => {
      for (let k = first; k < first + lineCount(body); k++) lines[k] = ' '.repeat(lines[k].length);
    });
    read = lines.join('\n');
  }
  let before = 0, gone = 0;
  const inText = (at: number, isEnd: boolean) => {
    for (; before < removed.length && removed[before].at < at; before++) gone += removed[before].length;
    // Right after the first mark there was, before spaces and marks after it
    return at + gone + (!isEnd && removed[before]?.at === at ? removed[before].mark : 0);
  };
  const readable = proseRanges(read), stuck = changesInBlocks(read, marks, readable);
  if (stuck.length) return { edits: [], stuck };
  const prose = readable.prose.map(({ from, to }) => ({ from: inText(from, false), to: inText(to, true) }));

  const edits: Edit[] = [];
  let copied = 0;
  // Where the comments on a highlight whose range has an ID start
  const bodies = new Set<number>();
  /** The parts of the prose from `from` to `to` that show something */
  const proseIn = (from: number, to: number) => {
    const first = firstFrom(prose, range => range.to > from), after = Math.max(first, firstFrom(prose, range => range.from >= to));
    return prose.slice(first, after).map(range => ({ from: Math.max(range.from, from), to: Math.min(range.to, to) })).filter(part => /\S/.test(text.slice(part.from, part.to)));
  };
  /** Puts a span on each of `parts`, the text it goes on, and so those in it,
   *  one that starts in a note's text that's left out of it (`definitions`)
   *  there too, as are then those in that one */
  const cut = ({ start, span, inner }: NestedSpan, parts: { from: number; to: number }[], definitions: PaperText['cuts']) => {
    // A comment on a highlight has a single range across all its files.
    // Use the existing multi-paragraph syntax to keep the whole selection.
    const after = span.kind === 'highlight' && parts.length ? criticSpanAt(state, span.end) : undefined;
    const body = after?.kind === 'comment' && !after.id ? after : undefined;
    const id = body && newId();
    // A one-sided substitution reads as a deletion or insertion.
    const separator = span.kind === 'substitution' ? span.separator : undefined;
    edits.push({ at: start, end: span.contentStart, text: '' });
    // Which goes with each side's text, unless a part has it, or text that's
    // in none, as code, is on both its sides
    if (separator !== undefined && !parts.some(({ from, to }) => from <= separator && separator + 2 <= to)) {
      let before = Math.max(span.contentStart, text.lastIndexOf('\n', separator) + 1), after = text.indexOf('\n', separator);
      after = after < 0 ? span.contentEnd : Math.min(span.contentEnd, after);
      for (const { from, to } of parts) {
        if (to <= separator) before = Math.max(before, to);
        else if (from > separator) after = Math.min(after, from);
      }
      if (!text.slice(before, separator).trim() || !text.slice(separator + 2, after).trim()) edits.push({ at: separator, end: separator + 2, text: '' });
    }
    if (id) edits.push({ at: parts[0].from, end: parts[0].from, text: '{#' + id + '}' });
    else for (const { from } of parts) edits.push({ at: from, end: from, text: text.slice(start, span.contentStart) + (separator !== undefined && separator < from ? '~>' : '') });
    let first = 0;
    for (const nested of inner) {
      while (first < parts.length && parts[first].to <= nested.start) first++;
      if (bodies.has(nested.start)) continue;
      // One whole in a part goes with it, and one out of them all, as in a
      // table of a section, stays
      const touches = first < parts.length && parts[first].from < nested.span.end;
      if (touches ? parts[first].from <= nested.start && nested.span.end <= parts[first].to : !cutsIn(nested.span).length) continue;
      const definition = definitions.find(({ start, end }) => start <= nested.start && nested.start < end);
      const within = definition ? proseIn(nested.span.contentStart, Math.min(nested.span.contentEnd, definition.end)) : [];
      for (let k = first; k < parts.length && parts[k].from < nested.span.contentEnd; k++) {
        const from = Math.max(parts[k].from, nested.span.contentStart), to = Math.min(parts[k].to, nested.span.contentEnd);
        if (from < to && /\S/.test(text.slice(from, to))) within.push({ from, to });
      }
      cut(nested, within, definition ? [] : definitions);
    }
    if (id) edits.push({ at: parts[parts.length - 1].to, end: parts[parts.length - 1].to, text: '{/' + id + '}' });
    else for (const { to } of parts) edits.push({ at: to, end: to, text: (separator !== undefined && separator >= to ? '~>' : '') + text.slice(span.contentEnd, span.end) });
    edits.push({ at: span.contentEnd, end: span.end, text: '', closes: true });
    if (id && body) {
      bodies.add(span.end);
      edits.push({ at: span.end, end: body.contentStart, text: (body.resolved ? RESOLVED_MARKER : '') + '{#' + id + '>>' });
    }
  };

  for (const { nested, within, canStay } of spans) {
    const { contentStart, contentEnd } = nested.span;
    if (bodies.has(nested.start)) continue;
    const before = edits.length;
    const parts: { from: number; to: number }[] = [];
    let from = contentStart;
    for (const { start: to, end } of [...within, { start: contentEnd, end: contentEnd }]) {
      const own = proseIn(from, to);
      // Keep spaces at the author's original opener and closer inside
      // the change, as in "a{++ word++}".
      if (own.length && from === contentStart && !text.slice(from, own[0].from).trim()) own[0].from = from;
      if (own.length && to === contentEnd && !text.slice(own[own.length - 1].to, to).trim()) own[own.length - 1].to = to;
      pushAll(parts, own);
      from = end;
    }
    cut(nested, parts, within.filter(({ isDefinition }) => isDefinition));
    // Nor one whose marks, as with a long credit, on each part would take
    // more memory than there is
    if (canStay) for (let k = before; k < edits.length; k++) copied += edits[k].text.length;
    if (canStay && copied > MAX_COPIED_MARKS) stuck.push(nested.start);
  }
  return stuck.length ? { edits: [], stuck } : { edits, stuck };
}

function fileIdentity(path: string): string | undefined {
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

/**
 * Assemble one manuscript. A table has its own index for import. Every
 * line of a Markdown section (including its children) belongs to the
 * directive's line in the parent for preview scroll sync. All reads share
 * the document's budget, including embeds in notes.
 */
export function preprocessEmbedsTracked(markdown: string, resolver: EmbedResolver, documentPath: string, startIdx = 0, options?: EmbedOptions): PreprocessEmbedsResult {
  const result: string[] = [];
  const sourceLines: number[] = [];
  const boundaries: FileBoundary[] = [];
  const folderOf = (file: string) => relative(dirname(documentPath), dirname(file)).split(sep).join('/');
  const push = (line: string, from: number, folder?: string) => {
    if (folder) (folders ??= new Map()).set(result.length, folder);
    result.push(line);
    sourceLines.push(from);
  };
  const embedDirectives: string[] = [];
  const tablePaths: string[] = [];
  const warnings: string[] = [];
  let metadata: MarkdownEmbeds | undefined;
  let folders: SectionFolders | undefined;
  const budget = options?.cellBudget ?? { left: MAX_DOCUMENT_EMBED_CELLS };
  // Only this synchronous pass shares workbooks. A new preview or export
  // reads fresh files. A workbook's cells take about as much as its bytes,
  // so keep at most 4 MiB of input here, even across many small ranges.
  const context: EmbedContext = {
    resolver, budget, maxDtaFileSize: options?.maxDtaFileSize, paper: documentPath,
    active: new Set(), markdownCount: 0, addedBlockEnds: 0,
    workbooks: new LruCache(8, book => book.bytes, 4 * 1_048_576),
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
      const { directive, startCol, source: comment, note, inComment } = embeds[next++];
      const full = isMarkdownEmbed(directive);
      // Nor in a comment, which would show the table's HTML, as it shows any
      // HTML in it
      if (!full && (options?.markdownOnly || options?.wordCount || !options?.forOtherTools && inComment)) {
        push(indent + lines[i], from);
        continue;
      }
      // In a note, retain the label on its first line and indent each
      // subsequent line of the inserted block as a continuation.
      const prefix = indent + lines[i].slice(0, startCol);
      const continuation = startCol ? indent + '    ' : indent;
      // A hidden marker is a block on its own, even without a blank
      // line. Preserve the parent’s original gaps between directives.
      const separate = !(full && options?.trackMarkdown);
      if (separate && result.length && result[result.length - 1].trim() !== '') push('', from);
      const textBefore = budget.text;
      const loaded = resolveEmbed(context, path, directive);
      if ('markdown' in loaded) {
        const { absolutePath, identity, markdown: child, firstLine } = loaded;
        const begin = result.length;
        const childNotes: string[] = [];
        const inNote = parent?.note ?? note, boundariesBefore = boundaries.length;
        const inNoteAt = inNote === undefined ? undefined : begin;
        boundaries.push({ line: begin, inNote: inNoteAt });
        const id = options?.trackMarkdown ? crypto.randomUUID() : undefined;
        if (id) {
          metadata ??= { parentNotes, sections: [], parentPaths: { tables: tablePaths } };
          metadata.sections.push({ id, directive: comment.trim(), notes: childNotes, inNote });
          push(continuation + sectionMarker(id), from);
          push('', from);
        }
        context.active.add(identity);
        append(options?.forOtherTools?.section(child, absolutePath) ?? child, absolutePath, childNotes, { line: from, indent: continuation, note: inNote, firstLine });
        context.active.delete(identity);
        if (id && result[result.length - 1].trim()) push('', from);
        boundaries.push({ line: result.length, isEnd: true, inNote: inNoteAt });
        if (id) push(continuation + sectionMarker(id, true), from);
        if (startCol) {
          result[begin] = prefix + result[begin].slice(continuation.length);
          // Where a table it starts with is on that line
          for (let k = boundariesBefore; k < boundaries.length && boundaries[k].line === begin; k++) {
            const { before } = boundaries[k];
            if (before !== undefined) boundaries[k].before = before + prefix.length - continuation.length;
          }
        }
      } else {
        let expanded: string;
        if ('error' in loaded) {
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
            expanded = options?.wordCount ? '' : errorHtml(loaded.error);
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
            // Not in the directives before a table, which is one block
            expanded = options?.forOtherTools ? options.forOtherTools.table(output, result.slice(-20), resolver.resolveRelative(path, directive.path)) : output.split('\n\n').map(part => /^ {0,3}<!--/.test(part) ? part : withoutMarks(part)).join('\n\n');
          }
        }
        const tableFolder = 'html' in loaded && loaded.absolutePath ? folderOf(loaded.absolutePath) : undefined;
        const lines = expanded.split('\n');
        // A change goes on after a table, which it would turn into text
        if ('html' in loaded && !options?.forOtherTools) boundaries.push({ line: result.length, table: lines.length, before: prefix.length, indent: continuation.length });
        lines.forEach((line, k) => push((k ? continuation : prefix) + line, from, tableFolder));
      }
      if (separate && i + 1 < lines.length && lines[i + 1].trim() && result[result.length - 1]?.trim()) push('', parentLine ?? i + 1);
    }
  };
  const source = normalizeNewlines(markdown);
  append(source, documentPath, parentNotes);
  for (const [label, owner] of noteOwners) owner.push(label);
  for (const label of duplicates) warnings.push('The paper defines [^' + label + '] more than once. Only the last definition is used.');
  sourceLines.push(lineCount(source));
  let output = result.join('\n');
  if (options?.wordCount !== 'written') output = changesAcrossSections(output, result, boundaries, !!options?.trackMarkdown);
  // An initial thematic break from a section can look like YAML once
  // another section supplies a closing rule. Four dashes stay a rule.
  if (!frontmatterRange(source)) {
    const start = frontmatterRange(output)?.start;
    if (start !== undefined) output = output.slice(0, start) + '-' + output.slice(start);
  }
  return { output, addedBlockEnds: context.addedBlockEnds, embedDirectives, lines: sourceLines, markdownEmbeds: metadata, folders, warnings };
}

interface EmbedContext {
  resolver: EmbedResolver;
  /** The paper's path, whose project a section's files are in too */
  paper: string;
  maxDtaFileSize?: number;
  budget: EmbedBudget;
  workbooks: LruCache<string, CachedWorkbook>;
  active: Set<string>;
  markdownCount: number;
  addedBlockEnds: number;
}

type ResolvedEmbed = { html: string; absolutePath?: string } | { markdown: string; firstLine: number; absolutePath: string; identity: string } | { error: string; hint?: string };

/** Why a file isn't read that the paper may not show (see project-files.ts) */
export const OUTSIDE_PROJECT = 'it is outside the project';

function embedError(directive: EmbedDirective, message: string) {
  return { error: 'Error: could not embed ' + directive.path + ' \u2014 ' + message };
}

/** The .rds files `markdown` embeds, and the sections it includes do, once
 *  each, which export waits for R to read (see RdsReader) */
export function rdsEmbedsOf(markdown: string, documentPath: string, resolver: EmbedResolver): string[] {
  if (!HAS_EMBED.test(markdown)) return [];
  const found = new Set<string>();
  // As export finds them, but reading no other tables
  preprocessEmbedsTracked(markdown, {
    ...resolver,
    readFile: (path, maxBytes, target) => MARKDOWN_FILE_RE.test(path) ? resolver.readFile(path, maxBytes, target) : null,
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
  // Nor through a symlink to a file of another format: the folder a
  // document comes in can hold data.csv linking to ~/.ssh/id_rsa, whose
  // text reads as a table of one column, shown and exported
  const target = fileIdentity(absolutePath);
  if (target && isForeignNetworkPath(target, documentPath)) {
    return embedError(directive, 'it is on another machine');
  }
  if (target && !target.toLowerCase().endsWith(ext)) {
    return embedError(directive, 'it links to a file that isn’t ' + ext);
  }
  const identity = full ? target ?? resolve(absolutePath) : undefined;
  if (identity !== undefined) {
    if (!active.size) active.add(fileIdentity(documentPath) ?? resolve(documentPath));
    if (active.has(identity)) return embedError(directive, 'circular Markdown include');
    if (active.size > MAX_MARKDOWN_DEPTH) return embedError(directive, 'Markdown includes are nested too deeply');
  }
  const maxBytes = ext === '.dta' ? Math.max(MAX_EMBED_FILE_BYTES, maxDtaFileSize ?? 0) : MAX_EMBED_FILE_BYTES;
  // Each read charged, before it's parsed, whatever it gives, a workbook as
  // it inflates (see readWorkbook), and none read past what's left: twice
  // the largest .dta, where a setting allows a larger one
  const input = { left: budget.input ?? Math.max(MAX_DOCUMENT_EMBED_INPUT, 2 * (maxDtaFileSize ?? 0)) };
  const text = { left: budget.text ?? MAX_DOCUMENT_EMBED_TEXT };
  // Each range still pays the full input cost. If it doesn't fit, use
  // the normal read to distinguish a file too large to read from one
  // that runs out of space partway through inflation.
  const kept = ext === '.xlsx' || ext === '.rds' ? workbooks.get(absolutePath) : undefined;
  const cached = kept && kept.bytes <= input.left ? kept : undefined;
  let data: Uint8Array | CachedWorkbook | null;
  // R's JSON of its tables is read in its place
  let file = absolutePath;
  if (ext === '.rds' && !cached) {
    const json: RdsJson | undefined = resolver.rdsJson ? resolver.rdsJson(absolutePath, 'tables') : rdsBlocked('off', absolutePath, 'tables');
    if (!json) return embedError(directive, 'file not found');
    if ('message' in json) return json.pending ? { error: json.message } : embedError(directive, json.message);
    file = json.file;
  }
  try {
    data = cached ?? resolver.readFile(file, Math.min(maxBytes, input.left), full ? target : undefined);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EFBIG') throw e;
    return embedError(directive, input.left < maxBytes ? TOO_MUCH_EMBED_INPUT : 'file exceeds maximum size (' + (maxBytes / 1_048_576).toFixed(1) + ' MB)');
  }

  if (!data) return embedError(directive, 'file not found');

  try {
    if ('table' in data) {
      input.left -= data.bytes;
      return { html: renderHtmlTable(data.table(directive), text) };
    }
    if (ext !== '.xlsx') {
      if (data.byteLength > input.left) throw new Error(TOO_MUCH_EMBED_INPUT);
      input.left -= data.byteLength;
    }
    switch (ext) {
      case '.csv':
        return { html: resolveDelimited(data, ',', directive, text) };
      case '.tsv':
        return { html: resolveDelimited(data, '\t', directive, text) };
      case '.xlsx': {
        const before = input.left;
        const table = xlsxParser().openXlsx(data, input);
        workbooks.set(absolutePath, { table, bytes: before - input.left });
        return { html: renderHtmlTable(table(directive), text) };
      }
      case '.rds': {
        const table = rdsTables(data);
        workbooks.set(absolutePath, { table, bytes: data.byteLength });
        return { html: renderHtmlTable(table(directive), text) };
      }
      case '.md':
      case '.qmd': {
        const markdown = normalizeNewlines(new TextDecoder().decode(data));
        const bodyStart = frontmatterRange(markdown)?.bodyStart ?? 0;
        const body = markdown.slice(bodyStart);
        if (identity === undefined) return { html: resolveMdTables(body, text), absolutePath };
        if (body.length > text.left) throw new Error(TOO_MUCH_EMBED_TEXT);
        // Each line needs a source map entry. Count before splitting so
        // even a file of just newlines fits the same document budget.
        const breaks = lineCount(body) - 1;
        if (breaks > budget.left) throw new Error(TOO_MANY_CELLS);
        budget.left -= breaks;
        text.left -= body.length;
        const end = closingBlockAtEnd(body);
        if (end) context.addedBlockEnds++;
        const section = end ? body + (body.endsWith('\n') ? '' : '\n') + end : body;
        return { markdown: section, firstLine: lineCount(markdown.slice(0, bodyStart)) - 1, identity, absolutePath };
      }
      case '.dta':
        return { html: dtaParser().parseDta(data, directive, maxDtaFileSize, text) };
      default:
        return { error: 'Error: unsupported embed format: ' + ext };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return embedError(directive, msg);
  } finally {
    budget.input = input.left;
    budget.text = text.left;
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
 *  written in the file, or as a cell's &#10;&#10; gives, and with the lines after
 *  its first that could be a pipe table's delimiter row on that line. Otherwise
 *  its tags show as text, and a list in it takes in what's after it in the
 *  document. In a cell's text, which a <pre> or a style shows as it is, those
 *  line ends are references, which read as they do. */
function asOneBlock(html: string): string {
  const text = normalizeNewlines(html), cells = cellTextRanges(text);
  let block = '', first = true, afterBlank = false, at = 0, cell = 0;
  for (const line of text.split('\n')) {
    const end = at - 1, blank = !/[^ \t]/.test(line), delimiter = first && /^[-:| \t]+$/.test(line);
    at += line.length + 1;
    while (cell < cells.length && cells[cell].end <= end) cell++;
    if (block && cell < cells.length && cells[cell].start <= end && (blank || afterBlank || delimiter)) {
      block += '&#10;' + line;
      afterBlank = blank;
    } else if (!blank) {
      if (block && !delimiter) first = false;
      block += (block ? delimiter ? ' ' : '\n' : '') + line;
      afterBlank = false;
    }
  }
  return block;
}

/** Where the text of the cells of `html` starts and ends, out of its tags */
function cellTextRanges(html: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  if (!/\n[-:| \t]*(?:\n|$)/.test(html)) return ranges;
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
 * Uses preprocessGridTables + markdown-it to handle all formats uniformly.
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

  // Must be a pipe table — render via markdown-it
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
