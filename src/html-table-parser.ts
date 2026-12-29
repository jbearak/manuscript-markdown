import { revisionHeaderAt, type RevisionMetadata } from './revision-metadata';
import { decodeHtmlAttribute, decodeHtmlCharacterReferences as decodeHtmlEntities } from './html-entities';
import {
  parseHtmlTableCellSourceKind,
  parseTableDigits,
  parseTableDecimalMark,
  parseTableDigitGrouping,
  type HtmlTableCellSourceKind,
  type TableDigits,
  type TableDecimalMark,
  type TableDigitGrouping,
} from './table-metadata';

/** Most cells a table embedded from a file (.xlsx range, .csv, .tsv,
 *  .dta) may have, blanks included: each one becomes a cell in the preview
 *  and in Word, so a small file of short rows could otherwise take seconds
 *  and gigabytes to embed */
export const MAX_EMBED_CELLS = 100_000;

// Each line break becomes a Word run. Count them across the table before
// splitting a field or expanding a shared workbook string or value label.
export function embedLineBreaks() {
  let breaks = 0;
  return (text: string) => {
    const newline = /\r\n?|\n/g;
    while (newline.test(text)) {
      if (++breaks > MAX_EMBED_CELLS) throw new Error('The table has too many line breaks to embed (limit ' + MAX_EMBED_CELLS + ')');
    }
  };
}

/** Most bytes all of a document's embeds may read, each time one is read
 *  again: a workbook's as it inflates, once while it's kept open for its next
 *  range (see openWorkbooks), which counts what that range takes. A table's cells are bounded, but a
 *  directive is a line, so one can repeat a file that costs seconds to read
 *  and gives few cells (a range of one), or none (an error), thousands of
 *  times. Twice the largest embed file (MAX_EMBED_FILE_BYTES) */
export const MAX_DOCUMENT_EMBED_INPUT = 128 * 1_048_576;

/** Why an embed past MAX_DOCUMENT_EMBED_INPUT isn't read */
export const TOO_MUCH_EMBED_INPUT = 'the document\u2019s embeds would read more than ' + (MAX_DOCUMENT_EMBED_INPUT / 1_048_576) + ' MB';

/** Most characters of cell text all of a document's embeds may write,
 *  before escaping. A workbook's shared string, or a .dta value label, is
 *  stored once but written in each cell that names it, so a small file
 *  within MAX_EMBED_CELLS could otherwise write gigabytes. As much as the
 *  largest embed file (MAX_EMBED_FILE_BYTES) holds, near enough */
export const MAX_DOCUMENT_EMBED_TEXT = 64_000_000;

/** An embed's HTML with what marks CriticMarkup and math as references, and
 *  \uE000, of critic-markup.ts's placeholders, which its cells and attributes
 *  read alike. The steps before the parse look for those across the paper, so a
 *  price in a table could pair with a $ outside it, or a mark there end a change. The
 *  number step's own text too, as a currency from an Excel format. With three
 *  zeros, and one more in the file's own that have as many, so that
 *  extractHtmlTables can tell them apart: a comment, which holds no
 *  references, has its characters back, and so has the text a tracked
 *  paragraph mark is read from (see cellParagraphMarkAt). */
export const withoutMarks = (html: string): string => html.replace(/[$\\{}\uE000]|~(?=>)|&#000(?=0*(?:36|92|123|125|126|57344);)/g, mark => mark.length > 1 ? mark + '0' : '&#000' + mark.charCodeAt(0) + ';');
/** How many characters of `html` withoutMarks writes as references, up to one
 *  more than `most` */
export function marksIn(html: string, most: number): number {
  let count = 0;
  for (let at = 0; at < html.length && count <= most; at++) {
    const code = html.charCodeAt(at);
    if (code === 0x24 || code === 0x5C || code === 0x7B || code === 0x7D || code === 0xE000 || code === 0x7E && html.charCodeAt(at + 1) === 0x3E) count++;
  }
  return count;
}
const withMarks = (html: string) => html.replace(/&#000(?:(36|92|123|125|126|57344);|0(?=0*(?:36|92|123|125|126|57344);))/g, (_ref, code: string | undefined) => code ? String.fromCharCode(+code) : '&#000');

/** Why an embed past MAX_DOCUMENT_EMBED_TEXT isn't written */
export const TOO_MUCH_EMBED_TEXT = 'the document\u2019s embeds would write more than ' + (MAX_DOCUMENT_EMBED_TEXT / 1_000_000) + ' million characters';

// Spreadsheet indentation and tabs belong to the data. Mark just the
// cells that need them, so the preview and Word keep the same whitespace
// without expanding every space in a shared string to a character reference.
const EMBED_WHITESPACE = 'white-space: pre-wrap';
export function embedWhitespaceStyle(html: string): string {
  return /\t| {2}|^ | $| <br>|<br> /.test(html) ? ' style="' + EMBED_WHITESPACE + '"' : '';
}

export interface HtmlTableRun {
  type: 'text' | 'softbreak' | 'hardbreak' | 'paragraph' | 'html_comment' | 'footnote_ref'; // paragraph: the gap between two of a cell's <p>s
  text: string;
  note?: { label: string; offset: number; inLink: boolean }; // offset in the original HTML block, before whitespace and entities change
  html?: string; // a text run's text as the HTML writes it, where a character reference makes the two differ, but for a <pre>'s
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  href?: string; // the <a> a text run or line break is in
  linkStart?: true; // the first run of an <a>, which a run of one before to the same place doesn't join
}

export interface HtmlTableCell {
  runs: HtmlTableRun[];
  colspan?: number;
  rowspan?: number;
  source?: HtmlTableCellSource;
  align?: 'left' | 'center' | 'right';
}

export interface HtmlTableCellSource {
  kind: HtmlTableCellSourceKind;
  display: string;
  rawValue?: number;
  sourceFormat?: string;
}

export interface HtmlTableRow {
  cells: HtmlTableCell[];
  header: boolean;
}

export interface HtmlTableMeta {
  rows: HtmlTableRow[];
  fontSize?: number;   // from data-font-size attribute
  font?: string;       // from data-font attribute
  orientation?: 'landscape' | 'portrait'; // from data-orientation attribute
  colWidths?: number[] | 'equal' | 'auto'; // from data-col-widths attribute
  embedIdx?: number;   // from data-embed-idx attribute (set by embed preprocessing)
  digits?: TableDigits;
  decimalMark?: TableDecimalMark;
  digitGrouping?: TableDigitGrouping;
  hasCaption?: true; // it has a <caption> with text, which Word's table can't hold
  comments?: string[]; // the comments between its rows or cells, which hide what's in them
  start?: number;      // the table's offset in the HTML searched, from its <table
  end?: number;        // and past its </table>
}

/** Parse data-col-widths attribute value (inline to avoid circular dependency with frontmatter.ts). */
function parseColWidthsAttr(raw: string): number[] | 'equal' | 'auto' | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === 'equal') return 'equal';
  if (trimmed === 'auto') return 'auto';
  let inner = trimmed;
  if (inner.startsWith('[') && inner.endsWith(']')) inner = inner.slice(1, -1);
  const parts = inner.split(/[\s,]+/).filter(s => s.length > 0);
  if (parts.length === 0) return undefined;
  const nums = parts.map(s => Number(s));
  if (nums.some(n => !Number.isFinite(n) || n <= 0)) return undefined;
  return nums;
}

// A comment: to its --> or --!>, at which the browser ends one too, or an
// empty one that the browser and markdown-it end sooner, <!--> or <!--->;
// or else, where none ends it, to the end
const HTML_COMMENT = '<!--(?:-?>|[\\s\\S]*?--!?>)';
const HTML_COMMENT_OR_REST = '<!--(?:-?>|[\\s\\S]*?--!?>|[\\s\\S]*$)';
// A tag's attributes, whose quoted values can hold a > or a <!--. A < out
// of quotes ends them, so that the search for a > from a < with none goes
// no further than the next <, and each < is looked past once.
const HTML_ATTRS = '(?:"[^"]*"|\'[^\']*\'|[^\'"<>])*';
// A tag: its name, and then its attributes, which start where it ends, so
// the search has one way to split them
const HTML_TAG_BODY = '\\/?[A-Za-z][^\\s/<>]*(?:[\\s/]' + HTML_ATTRS + ')?>';
const HTML_TAG = '<' + HTML_TAG_BODY;
// An element whose text the browser reads as no HTML, as a <script>'s, in
// which a <!-- or a </td> is text, to its end tag
const RAW_TEXT_NAME = '(?:script|style|textarea|title|xmp|iframe|noembed|noframes)';

// Its start tag, with its name a group of the search's
const RAW_TEXT_START = '<(' + RAW_TEXT_NAME + ')(?=[\\s/>])' + HTML_ATTRS + '>';

const COMMENT_AT = new RegExp(HTML_COMMENT, 'y');

// A tag's attributes, each its name and its value, quoted or not
// (an unquoted value to the next space or >, an = in it too, as a browser reads it)
const HTML_ATTR_RE = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g;
// The schemes markdown-it's validateLink refuses a link, but an image's data
const BAD_LINK_RE = /^(?:vbscript|javascript|file|data):/;
const GOOD_DATA_RE = /^data:image\/(?:gif|png|jpeg|webp);/;

/** The href of an <a> whose attributes are `attrs`, as an attribute of that
 *  name, not one whose name ends with it, as data-href, where its scheme is
 *  one a Markdown link may have, as markdown-it's validateLink reads it */
function linkHref(attrs: string): string | undefined {
  for (const attr of attrs.matchAll(HTML_ATTR_RE)) {
    if (attr[1].toLowerCase() !== 'href') continue;
    const value = attr[2] ?? attr[3] ?? attr[4];
    if (value === undefined) return undefined;
    const href = decodeHtmlAttribute(value);
    // Without the tabs and line ends a browser drops from a URL
    const scheme = href.replace(/[\t\n\r]/g, '').trim().toLowerCase();
    return BAD_LINK_RE.test(scheme) && !GOOD_DATA_RE.test(scheme) ? undefined : href;
  }
  return undefined;
}
const RAW_TEXT_AT = new RegExp(RAW_TEXT_START + '[\\s\\S]*?<\\/\\1\\s*>', 'iy');
const RAW_TEXT_START_AT = new RegExp(RAW_TEXT_START, 'iy');
const TAG_AT = new RegExp(HTML_TAG, 'y');

/** The piece of `html` at `at`, as the browser reads it: a comment, or an
 *  element whose text is no HTML, whole, to its end, so that a tag in it is
 *  none; a tag; or else text, to the next <, or a < that starts none. One
 *  with no end is `rest`, which runs to the end, past the end tag of what
 *  holds it, which the browser ends there. */
export function htmlPieceAt(html: string, at: number): { end: number; kind: 'comment' | 'raw' | 'tag' | 'text'; rest?: true } {
  if (html[at] !== '<') {
    const next = html.indexOf('<', at + 1);
    return { end: next === -1 ? html.length : next, kind: 'text' };
  }
  COMMENT_AT.lastIndex = at;
  if (COMMENT_AT.test(html)) return { end: COMMENT_AT.lastIndex, kind: 'comment' };
  if (html.startsWith('<!--', at)) return { end: html.length, kind: 'comment', rest: true };
  RAW_TEXT_AT.lastIndex = at;
  if (RAW_TEXT_AT.test(html)) return { end: RAW_TEXT_AT.lastIndex, kind: 'raw' };
  RAW_TEXT_START_AT.lastIndex = at;
  if (RAW_TEXT_START_AT.test(html)) return { end: html.length, kind: 'raw', rest: true };
  TAG_AT.lastIndex = at;
  if (TAG_AT.test(html)) return { end: TAG_AT.lastIndex, kind: 'tag' };
  return { end: at + 1, kind: 'text' };
}

// A cell, row or header group can end at the next one's start or
// the end of its parent. A row also ends where its row group ends.
const NEXT_CELL = /^<t[dh](?=[\s/>])/i;
const NEXT_ROW = /^<(?:tr|\/?t(?:head|body|foot))(?=[\s/>])/i;
const NEXT_GROUP = /^<t(?:body|foot)(?=[\s/>])/i;
const END_TAG = /^<\/(table|thead|tr|th|td)[ \t\n\r\f]*>$/i;

/** The end of a flat table starting at `start` in an embedded Markdown
 *  file. As in htmlElements, a comment or a quoted attribute may contain
 *  </table> without ending the table. */
export function htmlTableEnd(html: string, start: number): number | undefined {
  for (let at = start; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    if (piece.kind === 'tag' && END_TAG.exec(html.slice(at, piece.end))?.[1].toLowerCase() === 'table') return piece.end;
    at = piece.end;
  }
  return undefined;
}

/** Whether `html`, a Markdown HTML block's, ends in a table, as at a blank
 *  line, past which the browser reads on. Not one in a <pre> that starts out
 *  of a table, whose tags are there to show, nor one a comment with no end
 *  runs out of, which ends there. */
export function endsInTable(html: string): boolean {
  let open = 0, inPre = false;
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    const tag = piece.kind === 'tag' ? /^<(\/?)(table|pre)(?=[\s/>])/i.exec(html.slice(at, piece.end)) : null;
    if (piece.rest) return false;
    if (tag?.[2].toLowerCase() === 'pre') inPre = !tag[1] && open === 0;
    else if (tag && !inPre) open = Math.max(0, open + (tag[1] ? -1 : 1));
    at = piece.end;
  }
  return open > 0;
}

/** Whether `html` shows text or an image */
function showsContent(html: string): boolean {
  for (let at = 0; at < html.length;) {
    const { kind, end } = htmlPieceAt(html, at);
    if (kind === 'text' && /\S/.test(html.slice(at, end)) || kind === 'tag' && /^<img[\s/>]/i.test(html.slice(at, end))) return true;
    at = end;
  }
  return false;
}

interface HtmlElement { name: string; attrs: string; content: string; start: number; from: number; end: number }

/** Read one level of a flat table in order. Only tags that htmlPieceAt
 *  reads on their own can end an element, so a <td> in a comment, a
 *  script or a quoted attribute starts no new cell. A table itself still
 *  needs its end tag unless a comment or raw text runs to the end. */
function htmlElements(html: string, name: RegExp, comments?: string[], implicitEnd?: RegExp): HtmlElement[] {
  const elements: HtmlElement[] = [];
  let open: { name: string; start: number; from: number } | undefined;
  const close = (to: number, end: number) => {
    if (!open) return;
    const { name, start, from } = open;
    elements.push({ name, attrs: html.slice(start + 1 + name.length, from - 1), content: html.slice(from, to), start, from, end });
    open = undefined;
  };
  for (let at = 0; at < html.length;) {
    const start = at;
    const piece = htmlPieceAt(html, at);
    at = piece.end;
    if (open && piece.rest) {
      close(at, at);
      break;
    }
    if (!open && piece.kind === 'comment') comments?.push(html.slice(start, at));
    if (piece.kind !== 'tag') continue;
    const tag = html.slice(start, at);
    if (open) {
      if (END_TAG.exec(tag)?.[1].toLowerCase() === open.name.toLowerCase()) {
        close(start, at);
        continue;
      }
      if (!implicitEnd?.test(tag)) continue;
      close(start, start);
    }
    const match = name.exec(tag);
    if (match) open = { name: match[1], start, from: at };
  }
  if (implicitEnd) close(html.length, html.length);
  return elements;
}

// Only manuscript source has notes. Readers of data and rendered HTML
// (including the spreadsheet bundles) need no Markdown parser.
type CellNoteReader = (text: string, start: number) => { label: string; end: number } | undefined;

export function extractHtmlTables(html: string, readNote?: CellNoteReader): HtmlTableMeta[] {
  const tables: HtmlTableMeta[] = [];
  // Regex-based extraction intentionally does not support nested <table> blocks.
  // This parser targets simple manuscript tables (<table>/<tr>/<th>/<td>).
  // Not one in a comment, which the browser and Word's export of it hide,
  // nor in an element whose text is no HTML, as a <script>, nor a quoted
  // attribute, and no </table> in one of them ends one (see htmlElements).
  for (const table of htmlElements(html, /^<(table)(?=[\s/>])/i)) {
    const attrs = table.attrs;
    const comments: string[] = [];
    // A spreadsheet or other embed holds data, even when it looks like a note.
    const embed = extractAttr(attrs, 'data-embed-idx')?.trim();
    const embedIdx = embed && /^\d+$/.test(embed) && Number.isSafeInteger(Number(embed)) ? Number(embed) : undefined;
    const rows = extractHtmlTableRows(table.content, comments, table.from, embedIdx === undefined ? readNote : undefined);
    if (embedIdx !== undefined) for (const row of rows) for (const cell of row.cells) for (const run of cell.runs) {
      if (run.type === 'html_comment') run.text = withMarks(run.text);
      else if (run.type === 'text' && run.html !== undefined) run.html = withMarks(run.html);
    }
    // Invariant: only tables with rows are returned to callers, or with
    // comments that hide all of them, which a caller can't drop unseen.
    if (rows.length > 0 || comments.length > 0) {
      const meta: HtmlTableMeta = { rows, start: table.start, end: table.end };
      if (comments.length > 0) meta.comments = comments;
      if (htmlElements(table.content, /^<(caption)(?=[\s/>])/i, undefined, NEXT_ROW).some(({ content }) => showsContent(content))) meta.hasCaption = true;
      const attr = (name: string) => extractAttr(attrs, name);
      const size = Number(/^\d+(?:\.\d+)?/.exec(attr('data-font-size')?.trim() ?? '')?.[0]);
      if (Number.isFinite(size) && size > 0) meta.fontSize = size;
      const font = attr('data-font')?.trim().replace(/\s+/g, ' ');
      if (font) meta.font = font;
      const orientation = attr('data-orientation')?.trim().toLowerCase();
      if (orientation === 'landscape' || orientation === 'portrait') meta.orientation = orientation;
      const widths = attr('data-col-widths')?.trim();
      const parsed = widths && parseColWidthsAttr(widths);
      if (parsed) meta.colWidths = parsed;
      if (embedIdx !== undefined) meta.embedIdx = embedIdx;
      const digits = parseTableDigits(attr('data-digits') ?? '');
      if (digits !== undefined) meta.digits = digits;
      const decimal = parseTableDecimalMark(attr('data-decimal-mark') ?? '');
      if (decimal) meta.decimalMark = decimal;
      const grouping = parseTableDigitGrouping(attr('data-digit-grouping') ?? '');
      if (grouping) meta.digitGrouping = grouping;
      tables.push(meta);
    }
  }
  return tables;
}

/** Where the rows extractHtmlTables reads in `html`, a table's, are, and
 *  each of their cells' content, from its start tag to its end tag, or
 *  undefined where it isn't one table */
export function htmlTablePlaces(html: string): { from: number; end: number; cells: { from: number; end: number }[] }[] | undefined {
  const [table, another] = htmlElements(html, /^<(table)(?=[\s/>])/i);
  if (!table || another || table.end !== html.length) return undefined;
  const rows: { from: number; end: number; cells: { from: number; end: number }[] }[] = [];
  let spanEnd = 0;
  for (const row of htmlElements(table.content, /^<(tr)(?=[\s/>])/i, undefined, NEXT_ROW)) {
    const at = table.from + row.from;
    const cells = htmlElements(row.content, /^<(th|td)(?=[\s/>])/i, undefined, NEXT_CELL);
    if (cells.length === 0 && rows.length >= spanEnd) continue;
    for (const { attrs } of cells) spanEnd = Math.max(spanEnd, rows.length + (parseInt(extractAttr(attrs, 'rowspan') ?? '', 10) || 0));
    rows.push({ from: table.from + row.start, end: table.from + row.end, cells: cells.map(({ from, content }) => ({ from: at + from, end: at + from + content.length })) });
  }
  return rows;
}

function extractHtmlTableRows(tableHtml: string, comments: string[], base: number, readNote?: CellNoteReader): HtmlTableRow[] {
  const rows: HtmlTableRow[] = [];
  let spanEnd = 0;
  // Where the table's <thead> groups are, whose rows are its header rows
  // though a merge leaves one no cells of its own to say so
  const heads = htmlElements(tableHtml, /^<(thead)(?=[\s/>])/i, undefined, NEXT_GROUP);
  // Similarly, nested <tr> structures are out of scope for this lightweight parser.
  // Not one in a comment, as for a table (see extractHtmlTables).
  for (const row of htmlElements(tableHtml, /^<(tr)(?=[\s/>])/i, comments, NEXT_ROW)) {
    const cells = extractHtmlTableCells(row.content, comments, base + row.from, readNote);
    // A row with no cells of its own still counts toward a rowspan.
    // Dropping it would move the merge into the following row.
    if (cells.length > 0 || rows.length < spanEnd) {
      for (const cell of cells) if (cell.rowspan) spanEnd = Math.max(spanEnd, rows.length + cell.rowspan);
      rows.push({
        cells: cells.map(cell => ({
          runs: cell.runs,
          ...(cell.source ? { source: cell.source } : {}),
          ...(cell.colspan && cell.colspan > 1 ? { colspan: cell.colspan } : {}),
          ...(cell.rowspan && cell.rowspan > 1 ? { rowspan: cell.rowspan } : {}),
          ...(cell.align ? { align: cell.align } : {}),
        })),
        header: cells.some(c => c.isHeader) || cells.length === 0 && heads.some(head => head.start <= row.start && row.end <= head.end)
      });
    }
  }
  // A row a merge covers entirely, between header rows, is a header row
  // too, so the header rows stay together and Word repeats them all
  for (let i = 1; i < rows.length - 1; i++) {
    if (rows[i].cells.length > 0 || !rows[i - 1].header) continue;
    let next = i + 1;
    while (next < rows.length && rows[next].cells.length === 0) next++;
    if (rows[next]?.header) for (let k = i; k < next; k++) rows[k].header = true;
    i = next - 1;
  }
  return rows;
}

function extractHtmlTableCells(rowHtml: string, comments: string[], base: number, readNote?: CellNoteReader): Array<HtmlTableCell & { isHeader: boolean }> {
  const cells: Array<HtmlTableCell & { isHeader: boolean }> = [];
  // Nested table-cell tags are not supported; this matches flat <th>/<td> content only.
  // Not one in a comment, as for a table (see extractHtmlTables).
  for (const cell of htmlElements(rowHtml, /^<(th|td)(?=[\s/>])/i, comments, NEXT_CELL)) {
    const isHeader = cell.name.toLowerCase() === 'th';
    const attrs = cell.attrs;
    const style = extractAttr(attrs, 'style');
    const runs = parseHtmlCellRuns(cell.content, style === EMBED_WHITESPACE, base + cell.from, readNote);
    const colspan = parseInt(extractAttr(attrs, 'colspan') ?? '', 10) || undefined;
    const rowspan = parseInt(extractAttr(attrs, 'rowspan') ?? '', 10) || undefined;
    const kind = parseHtmlTableCellSourceKind(extractAttr(attrs, 'data-mm-kind'));
    const rawValueText = extractAttr(attrs, 'data-mm-raw');
    const rawValue = rawValueText !== undefined ? Number(rawValueText) : undefined;
    const sourceFormat = extractAttr(attrs, 'data-mm-format');
    // A text-align style, as markdown-it writes one, or else an align
    // attribute, which the style overrides in HTML: the last declaration,
    // as CSS reads it, but an !important one over the others
    const declarations = [...(style ?? '').matchAll(/(?:^|;)\s*text-align\s*:\s*([^;!]*?)\s*(!\s*important\s*)?(?=;|$)/gi)];
    const declaration = declarations.filter(d => d[2]).pop() ?? declarations.pop();
    const alignMatch = declaration
      ? /^(left|center|right)$/i.exec(declaration[1])
      : /^\s*(left|center|right)\s*$/i.exec(extractAttr(attrs, 'align') ?? '');
    cells.push({
      runs,
      isHeader,
      ...(alignMatch ? { align: alignMatch[1].toLowerCase() as HtmlTableCell['align'] } : {}),
      ...(colspan && colspan > 1 ? { colspan } : {}),
      ...(rowspan && rowspan > 1 ? { rowspan } : {}),
      ...(kind ? { source: { kind, display: runs.map(run => run.text).join(''), ...(rawValue !== undefined && Number.isFinite(rawValue) ? { rawValue } : {}), ...(sourceFormat ? { sourceFormat } : {}) } } : {}),
    });
  }
  return cells;
}

export function extractAttr(attrs: string, name: string): string | undefined {
  return htmlAttribute(attrs, name)?.value;
}

/** The whole named attribute and its decoded value. The preview replaces
 * it when a section's link or image needs a different relative path. */
export function htmlAttribute(attrs: string, name: string): { value: string; start: number; end: number } | undefined {
  // Attribute by attribute, so a name is a whole one, not the end of
  // another's, as data-align's, nor in another's value
  for (const match of attrs.matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    if (match[1].toLowerCase() !== name.toLowerCase()) continue;
    const value = match[2] ?? match[3] ?? match[4];
    return value === undefined ? undefined : { value: decodeHtmlAttribute(value), start: match.index, end: match.index + match[0].length };
  }
  return undefined;
}

/**
 * A cell's source text with its whitespace collapsed, as HTML lays it out.
 * A space or tab written as a character reference stays, since import
 * writes them for whitespace a cell would otherwise lose; a line break so
 * written is the end of a line like any other, however it's written, as
 * &#10;, &#xA, without its ;, as the browser reads one, or &NewLine;.
 */
function collapseHtmlWhitespace(rawText: string): string {
  return rawText.replace(/&#(?:0*1[03](?![0-9])|[xX]0*[aAdD](?![0-9a-fA-F]));?|&NewLine;/g, ' ').replace(/[ \t\r\n]+/g, ' ');
}

// A carriage return by reference, which HTML's parser reads after it reads
// one written as itself as a line feed, and which a browser shows as nothing,
// with its ; or without, where its number ends, as in &#13b, but not &#130
const CARRIAGE_RETURN_REFERENCE = /&#(?:0*13(?![0-9])|x0*d(?![0-9a-f]));?/i;

/** The runs of a <pre>'s text, whose references parseHtmlCellRuns reads
 *  before it splits its lines, so their text as the HTML writes it isn't
 *  known (see HtmlTableRun.html) */
const preformattedRuns = new WeakSet<HtmlTableRun>();

/** The spans of CriticMarkup a break between two of a cell's paragraphs
 *  reads as a tracked mark in, by their delimiters */
const CELL_MARK_SPANS = [['{++', '++}', 'addition'], ['{--', '--}', 'deletion']] as const;

/**
 * The tracked paragraph mark the break between two of a cell's paragraphs at
 * `runs[i]` reads as, if any: where the text before it ends with a span's
 * opener and the text after starts with its closer, as the HTML writes them,
 * not with a character reference in them, past the whitespace the cell's
 * paragraphs lose at their edges (see parseHtmlCellRuns), and not in code
 * or a <pre>, whose text is as it is. Export reads the mark so, and import
 * checks the text it writes with it.
 */
export function cellParagraphMarkAt(runs: HtmlTableRun[], i: number): { opener: string; closer: string; type: 'addition' | 'deletion'; metadata?: RevisionMetadata } | undefined {
  const [before, after] = [runs[i - 1], runs[i + 1]];
  if (runs[i]?.type !== 'paragraph' || before?.type !== 'text' || after?.type !== 'text' || before.code || after.code
    || preformattedRuns.has(before) || preformattedRuns.has(after)) return undefined;
  for (const [opener, close, type] of CELL_MARK_SPANS) {
    // The mark's credit, after its closer, read as text, but for a { the
    // HTML writes as a reference, which is text
    const raw = after.html ?? after.text;
    const header = after.text.startsWith(close) && raw.startsWith(close + '{@') ? revisionHeaderAt(after.text, close.length) : undefined;
    const closer = header ? after.text.slice(0, header.end) : close;
    if (before.text.endsWith(opener) && after.text.startsWith(closer)
        && (before.html ?? before.text).endsWith(opener) && raw.startsWith(close)) {
      return { opener, closer, type, metadata: header?.metadata };
    }
  }
}

export function parseHtmlCellRuns(cellHtml: string, preserveSpaces = false, base = 0, readNote?: CellNoteReader): HtmlTableRun[] {
  const runs: HtmlTableRun[] = [];
  // Count tags that give the same format, so </b> inside <strong>
  // leaves the rest of the strong text bold.
  let bold = 0;
  let italic = 0;
  let underline = 0;
  let strikethrough = 0;
  let code = 0;
  let superscript = 0;
  let subscript = 0;
  let href: string | undefined;
  let inLink = false;
  // Whether the next text starts an <a>
  let linkStart = false;

  // Each <p> starts a paragraph of the cell, as does content before any <p>
  // or after a </p>. A paragraph run separates two of them, so an empty <p>
  // is an empty paragraph. Whitespace between paragraphs, or at the start of
  // one or of a line, is the HTML's layout.
  let paragraphs = 0;
  let paragraphClosed = false;
  let atParagraphStart = true;
  // A <br> at the end of a <p>, which stays, unlike one at the end of a cell
  const closedBreaks = new Set<HtmlTableRun>();
  // In a <pre>, whose text keeps its whitespace, which doesn't collapse or
  // trim, as code's doesn't, and whose line feeds end its lines; and right
  // after its start tag, where HTML drops a line feed
  let pre = false;
  let preStart = false;
  const preformatted = new Set<HtmlTableRun>();
  const keepsWhitespace = (run: HtmlTableRun | undefined) => !!run && (preserveSpaces || !!run.code || preformatted.has(run));
  // The index of the last run that shows, before any comments after it,
  // which don't, kept as each run is added, as a cell can hold many comments
  let shown = -1;
  const pushRun = (run: HtmlTableRun) => {
    runs.push(run);
    if (run.type !== 'html_comment') shown = runs.length - 1;
  };
  const startParagraph = () => {
    if (paragraphs > 0) {
      const last = runs[shown];
      if (last?.type === 'text' && !keepsWhitespace(last)) {
        last.text = last.text.replace(/[ \t\r\n]+$/, '');
        if (!last.text) runs.splice(shown, 1);
      }
      pushRun({ type: 'paragraph', text: '\n\n' });
    }
    paragraphs++;
    paragraphClosed = false;
    atParagraphStart = true;
  };
  const startContent = () => {
    if (paragraphs === 0 || paragraphClosed) startParagraph();
    atParagraphStart = false;
  };
  const formatting = (): Partial<HtmlTableRun> => ({
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(underline ? { underline: true } : {}),
    ...(strikethrough ? { strikethrough: true } : {}),
    ...(code ? { code: true } : {}),
    ...(superscript ? { superscript: true } : {}),
    ...(subscript ? { subscript: true } : {}),
  });
  const emitText = (rawText: string, note?: HtmlTableRun['note']) => {
    if (pre) {
      emitPreformatted(rawText);
      return;
    }
    let text = code || preserveSpaces ? rawText : collapseHtmlWhitespace(rawText);
    // Whitespace runs together with a space the text before ends with, as
    // HTML has it, past tags and comments, which show nothing
    const before = runs[shown];
    if (!code && !preserveSpaces && (paragraphClosed || atParagraphStart || before?.type === 'softbreak' || before?.type === 'text' && !keepsWhitespace(before) && before.text.endsWith(' '))) {
      text = text.replace(/^ /, '');
    }
    if (!text) return;
    startContent();
    pushRun({
      type: note ? 'footnote_ref' : 'text', text,
      ...(note ? { note } : {}),
      ...formatting(),
      ...(href ? { href } : {}),
      ...(href && linkStart ? { linkStart: true as const } : {}),
    });
    linkStart = false;
  };
  // Read notes only in ordinary cell text, before decoding entities. Raw
  // elements, comments and attributes never pass here. Split before trimming
  // so the spaces on either side belong to their respective text runs.
  const emitCellText = (from: number, end: number) => {
    const text = cellHtml.slice(from, end);
    let last = 0;
    if (readNote && !code && !pre) {
      for (let at = text.indexOf('[^'); at !== -1; at = text.indexOf('[^', at + 2)) {
        const ref = readNote(text, at);
        if (!ref) continue;
        if (last < at) emitText(text.slice(last, at));
        emitText(text.slice(at, ref.end), { label: ref.label, offset: base + from + at, inLink });
        last = ref.end;
      }
    }
    if (last < text.length) emitText(text.slice(last));
  };
  // A line break, in the formatting around it, as text, which Word shows on
  // it, as an underline, as export reads a line break in Markdown, and in an
  // <a>, the link's, as Word's hyperlink holds it
  const pushLineBreak = () => {
    startContent();
    pushRun({ type: 'softbreak', text: '\n', ...formatting(), ...(href ? { href } : {}), ...(href && linkStart ? { linkStart: true as const } : {}) });
    linkStart = false;
  };
  const emitPreformatted = (rawText: string) => {
    // Its references read apart where a carriage return's goes, so the text
    // around it can't join into one, as &&#13;#10; would into &#10;, and
    // its line feeds, as characters or references, end its lines
    const pieces = rawText.replace(/\r\n?/g, '\n').split(CARRIAGE_RETURN_REFERENCE);
    const text = pieces.map(piece => decodeHtmlEntities(piece)).join('');
    // HTML drops a line feed right after the start tag, but not one after a
    // carriage return there
    const lines = (preStart && pieces[0] && text.startsWith('\n') ? text.slice(1) : text).split('\n');
    lines.forEach((line, i) => {
      if (i > 0) pushLineBreak();
      if (!line) return;
      startContent();
      // As HTML, as the cell's other text, whose references are read last
      const run: HtmlTableRun = { type: 'text', text: line.replace(/&/g, '&amp;'), ...formatting(), ...(href ? { href } : {}), ...(href && linkStart ? { linkStart: true as const } : {}) };
      preformatted.add(run);
      preformattedRuns.add(run);
      pushRun(run);
      linkStart = false;
    });
  };

  // Tokenize the HTML into tags, comments, and text segments. A tag's
  // quoted attribute can hold a > or a <!--. An element whose text is no
  // HTML, as a <script>, is text, as its tags were, and a <!-- in it too.
  const tagRegex = new RegExp(HTML_COMMENT_OR_REST + '|' + RAW_TEXT_START + '([\\s\\S]*?)(?:<\\/\\1\\s*>|$)|<(\\/?)(\\w+)\\b(' + HTML_ATTRS + ')>', 'gi');
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(cellHtml)) !== null) {
    // Emit any text before this tag
    if (match.index > lastIndex) emitCellText(lastIndex, match.index);
    lastIndex = match.index + match[0].length;
    preStart = false;

    // A comment, which the browser hides, as Word's export of it does. It
    // goes in the paragraph before it, or else the one after it, as it
    // starts none, which would show as an empty one.
    if (match[0].startsWith('<!--')) {
      pushRun({ type: 'html_comment', text: match[0] });
      continue;
    }
    if (match[1] !== undefined) {
      emitText(match[2]);
      continue;
    }
    const isClose = match[3] === '/';
    const change = isClose ? -1 : 1;
    const tag = match[4].toLowerCase();
    const attrs = match[5];

    if (tag === 'br') {
      pushLineBreak();
    } else if (tag === 'b' || tag === 'strong') {
      bold = Math.max(0, bold + change);
    } else if (tag === 'i' || tag === 'em') {
      italic = Math.max(0, italic + change);
    } else if (tag === 'u') {
      underline = Math.max(0, underline + change);
    } else if (tag === 's' || tag === 'del' || tag === 'strike') {
      strikethrough = Math.max(0, strikethrough + change);
    } else if (tag === 'code') {
      code = Math.max(0, code + change);
    } else if (tag === 'sup') {
      superscript = Math.max(0, superscript + change);
    } else if (tag === 'sub') {
      subscript = Math.max(0, subscript + change);
    } else if (tag === 'a') {
      inLink = !isClose;
      if (!isClose) {
        href = linkHref(attrs);
        linkStart = true;
      } else {
        href = undefined;
      }
    } else if (tag === 'p') {
      const last = runs[shown];
      if (!isClose) startParagraph();
      else {
        if (last?.type === 'softbreak') closedBreaks.add(last);
        paragraphClosed = true;
      }
    } else if (tag === 'pre') {
      // A block, as a <p> is, whose last line break, by <br> or line feed,
      // shows nothing, as it starts no line with anything on it. One before
      // it stays, as one at a <p>'s end does.
      if (!isClose) {
        startParagraph();
        preStart = true;
      } else {
        if (runs[shown]?.type === 'softbreak') {
          runs.splice(shown--, 1);
          while (shown >= 0 && runs[shown].type === 'html_comment') shown--;
        }
        if (runs[shown]?.type === 'softbreak') closedBreaks.add(runs[shown]);
        paragraphClosed = true;
      }
      pre = !isClose;
    }
  }

  // Emit any trailing text
  if (lastIndex < cellHtml.length) emitCellText(lastIndex, cellHtml.length);

  // Trim leading/trailing whitespace from the run sequence. Runs hold the
  // source text until here, so whitespace written as a character reference,
  // such as &#9; or &nbsp;, neither collapses nor trims.
  if (runs.length > 0) {
    const k = runs.findIndex(run => run.type !== 'html_comment');
    const first = runs[k];
    if (first?.type === 'text' && !keepsWhitespace(first)) {
      first.text = first.text.replace(/^[ \t\r\n]+/, '');
      if (!first.text) runs.splice(k, 1);
    }
  }
  if (runs.length > 0) {
    let k = runs.length - 1;
    while (k >= 0 && runs[k].type === 'html_comment') k--;
    const last = runs[k];
    if (last?.type === 'softbreak' && !closedBreaks.has(last)) runs.splice(k, 1);
    else if (last?.type === 'text' && !keepsWhitespace(last)) {
      last.text = last.text.replace(/[ \t\r\n]+$/, '');
      if (!last.text) runs.splice(k, 1);
    }
  }
  for (const run of runs) {
    if (run.type !== 'text') continue;
    const text = decodeHtmlEntities(run.text);
    if (text !== run.text && !preformatted.has(run)) run.html = run.text;
    run.text = text;
  }

  // Keep shape stable for callers expecting at least one run per cell.
  if (runs.length === 0) {
    runs.push({ type: 'text', text: '' });
  }

  return runs;
}
