// Excel workbooks as embedded tables and as values files, both read by our
// own reader (see xlsx-workbook.ts), their numbers shown by our own
// formatter (see excel-number-format.ts). A bundle of its own,
// out/xlsx.js, required the first time a workbook is embedded, checked or
// listed as a values file (see `lazy` in esbuild.mjs).
import { formatNumber, formatSections, formatText, type ExcelTextOptions, type FormatSection } from './excel-number-format';
import { MAX_DOCUMENT_EMBED_TEXT, MAX_EMBED_CELLS, TOO_MUCH_EMBED_TEXT, TOO_MUCH_EMBED_INPUT, type HtmlTableMeta, type HtmlTableRow, type HtmlTableCell, type HtmlTableRun, type HtmlTableCellSource } from './html-table-parser';
import { checkZipWithinBudgetSync } from './zip-budget';
import { isCurrencySourceFormat, selectExcelFormatSection, stripExcelFormatLiterals } from './table-number-format';
import type { Value } from './values';
import { CELL, cellRange, FONT, MAX_XLSX_COL, MAX_XLSX_ROW, openWorkbook, type CellRange, type SheetCells, type XlsxWorkbook } from './xlsx-workbook';

export interface XlsxParseOptions {
  sheet?: string;   // sheet name or 1-based index
  range?: string;   // cell range (A1:F20) or named range
  headers?: number; // number of header rows (default 1)
  textFormatting?: boolean; // whether cells keep their bold, italics and the like (default true)
  /** The bytes a document's embeds may still read, charged as readWorkbook does */
  input?: { left: number };
}

/** Most cells an embedded range may hold, blanks included */
export const MAX_XLSX_CELLS = MAX_EMBED_CELLS;

/** Most bytes a workbook may inflate to: all its parts, for an embed, and,
 *  for a values file, those that are read. One sheet is inflated at a time,
 *  and its cells kept in arrays (see SheetStore). It holds
 *  MAX_VALUE_WORKBOOK_CELLS cells, with their strings, at about 45 bytes
 *  each as openxlsx writes them, or 60 of 17 digits. The most a values file
 *  of 96 MiB takes to read is about 530 MB, of a million strings in their
 *  cells, where readxl takes 859: its shortest cells take 512, where readxl
 *  takes 2477, and as many shared strings 490, where it takes 2837. An
 *  embed of a few of a sheet's cells takes as much, and half a second */
export const MAX_XLSX_INFLATED = 96 * 1024 * 1024;

/** A workbook an embed names, once its archive is within MAX_XLSX_INFLATED
 *  bytes, and within `input`'s bytes, which it is charged: its own, before
 *  it's checked, and as many more as all its parts inflate to, whichever
 *  are read. Past `input`, all of `input` is spent, as checking it inflated
 *  that much; past MAX_XLSX_INFLATED, what checking it inflated, so a
 *  workbook too large to read leaves later embeds what they had. Its fonts
 *  are read only if `withFonts` */
export function readWorkbook(data: Uint8Array, input?: { left: number }, withFonts = false): XlsxWorkbook {
  const raw = data.byteLength;
  if (input) {
    if (raw > input.left) { input.left = 0; throw new Error(TOO_MUCH_EMBED_INPUT); }
    input.left -= raw;
  }
  if (!isZip(data)) throw notWorkbook(data);
  const limit = input ? Math.min(MAX_XLSX_INFLATED, input.left + raw) : MAX_XLSX_INFLATED;
  let size: number;
  try {
    size = checkZipWithinBudgetSync(data, limit);
  } catch (e) {
    if (input && e instanceof Error && e.message.includes('too large once decompressed') && limit < MAX_XLSX_INFLATED) {
      input.left = 0;
      throw new Error(TOO_MUCH_EMBED_INPUT, { cause: e });
    }
    // What it inflated before it failed
    if (input) input.left = Math.max(0, input.left - Math.max(0, ((e as { counted?: number }).counted ?? 0) - raw));
    throw e;
  }
  if (input) {
    const more = Math.max(0, size - raw);
    if (more > input.left) { input.left = 0; throw new Error(TOO_MUCH_EMBED_INPUT); }
    input.left -= more;
  }
  const book = openWorkbook(data, MAX_XLSX_INFLATED, withFonts);
  if (!book) throw notWorkbook(data);
  return book;
}

const isZip = (data: Uint8Array) => data[0] === 0x50 && data[1] === 0x4b;

/** Why a file that holds no .xlsx workbook, whatever its name, isn't read:
 *  one with a password, or an .xls, are each in a compound file, whose
 *  parts' names are in UTF-16 */
function notWorkbook(data: Uint8Array): Error {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const holds = (part: string) => bytes.includes(Buffer.from(part, 'utf16le'));
  if (bytes.length > 3 && bytes.readUInt32BE(0) === 0xd0cf11e0) {
    if (holds('EncryptedPackage')) return new Error('The workbook has a password. Save it without one in Excel.');
    if (holds('Workbook') || holds('Book')) return new Error('It\'s an older Excel workbook (.xls). Save it as .xlsx in Excel.');
  }
  return new Error('It isn\'t an Excel .xlsx workbook. Save it as .xlsx in Excel.');
}

// A name can stand for a formula, as A1*2, or for more than one range.
// Check the whole definition once, including the optional sheet name,
// before any directive uses it.
const NAMED_CELLS = /^(?:(?:'(?:[^']|'')*'|[^'!\s,:+*/^&=<>%()\-]+)!)?\$?[a-z]+\$?\d+(?::\$?[a-z]+\$?\d+)?$/i;

/** An embed's 1-based index is written in digits. Number alone would
 *  also turn worksheet names such as "1.0" and "1E2" into indexes. */
export function sheetIndex(sheet: string): number | undefined {
  const index = /^\d+$/.test(sheet) ? Number(sheet) : 0;
  return index > 0 ? index : undefined;
}

/** A defined name belongs to one sheet (zero-based Sheet), or to the
 *  workbook. Its Ref may point to a different sheet. Keep the scopes
 *  separate so a sheet's own name wins regardless of declaration order,
 *  both on export and when checking repeated embeds in the language server. */
export function workbookNames(book: Pick<XlsxWorkbook, 'names'> & { sheets: { name: string }[] }) {
  // Excel compares sheet and defined names without regard to case. Do
  // that within each scope so a differently cased local name still wins.
  const sheets = new Map<string, number>();
  book.sheets.forEach(({ name }, i) => { if (!sheets.has(name.toLowerCase())) sheets.set(name.toLowerCase(), i); });
  // A local definition that isn't a rectangle still hides a global one.
  const scopes = new Map<number | undefined, Map<string, string | null>>();
  for (const entry of book.names()) {
    const name = entry.name.toLowerCase();
    let names = scopes.get(entry.sheet);
    if (!names) scopes.set(entry.sheet, names = new Map());
    if (!names.has(name)) {
      const ref = entry.ref.trim();
      names.set(name, NAMED_CELLS.test(ref) ? ref : null);
    }
  }
  // A qualifier in a defined name is always a name, even when numeric.
  const namedSheet = (sheet: string): number => {
    const index = sheets.get(sheet.toLowerCase());
    if (index === undefined) throw new Error('Sheet "' + sheet + '" not found in workbook');
    return index;
  };
  const rangeRef = (range: string, sheet = '1') => {
    const idx = sheetIndex(sheet);
    const scope = idx === undefined ? sheets.get(sheet.toLowerCase()) : idx - 1;
    const name = range.toLowerCase();
    const local = scopes.get(scope)?.get(name);
    const ref = local === undefined ? scopes.get(undefined)?.get(name) : local;
    if (ref === null) throw new Error('Named range "' + range + '" must refer to a single cell or rectangular range');
    return ref;
  };
  // Not `book` in what's returned, which the language server keeps, as
  // that holds the whole file
  const sheetCount = book.sheets.length;
  return {
    sheetCount,
    hasSheet: (sheet: string) => sheets.has(sheet.toLowerCase()),
    /** A sheet's place by its name, or by its number, from 1 */
    sheetAt: (sheet: string): number => {
      const index = sheetIndex(sheet);
      if (index === undefined) return namedSheet(sheet);
      if (index > sheetCount) throw new Error('Sheet index ' + index + ' out of range (workbook has ' + sheetCount + ' sheets)');
      return index - 1;
    },
    namedSheet,
    rangeRef,
  };
}

/** A workbook's cell: its type, as an .xlsx file writes it (see CELL), its
 *  value, the text it shows, and its number format */
export interface SheetCell { t: string; v?: unknown; w?: string; z?: unknown }

const isDateFormat = (format: string) => formatSections(format).some(section => section.isDate);

function classifyXlsxCellKind(cell: SheetCell, display: string, sourceFormat: string | undefined): HtmlTableCellSource['kind'] {
  if (cell.t === 'b') return 'boolean';
  if (cell.t === 's') return 'text';

  const activeFormat = sourceFormat && typeof cell.v === 'number'
    ? selectExcelFormatSection(sourceFormat, cell.v)
    : sourceFormat ?? '';
  let semanticSourceFormat = activeFormat;
  let semanticFormat = stripExcelFormatLiterals(semanticSourceFormat);
  let semanticValue = typeof cell.v === 'number' ? cell.v : 1;
  const activeIsDate = Boolean(activeFormat && isDateFormat(activeFormat));

  // A format can show just a label, as [<5]"<5";0 does for 2. Any
  // digits then belong to the label. Check before inheriting a zero
  // section's semantics, but keep accounting dashes eligible for rounding.
  // MS-OI29500 §2.1.712 (ISO/IEC 29500-1 §18.8.30, numFmt).
  if (cell.t === 'n' && activeFormat && !activeIsDate && /\d/.test(display)
    && !/[0#?]|General/i.test(semanticFormat.replace(/\[\$[^\]]*\]/g, ''))) return 'text';

  // A placeholder-only zero section retains the positive section's semantics.
  if (cell.v === 0 && !activeIsDate && !/[0#?]/.test(semanticFormat) && sourceFormat) {
    semanticValue = 1;
    semanticSourceFormat = selectExcelFormatSection(sourceFormat, semanticValue);
    semanticFormat = stripExcelFormatLiterals(semanticSourceFormat);
  }

  if (cell.t === 'n' && semanticSourceFormat && isDateFormat(semanticSourceFormat)) {
    return 'date';
  }
  if (cell.t !== 'n') return 'text';
  if (sourceFormat && /%/.test(semanticFormat)) return 'percent';
  if (sourceFormat && /[Ee][+-]?0+/.test(semanticFormat)) return 'scientific';
  if (sourceFormat && isCurrencySourceFormat(sourceFormat, semanticValue)) return 'currency';
  if (sourceFormat) {
    const mask = semanticFormat.trim().replace(/[()]/g, '').replace(/^[+-]+|[+-]+$/g, '');
    if (/^0{2,}$/.test(mask) || /^0+(?:[- /]0+)+$/.test(mask)) return 'identifier';
  }
  return 'number';
}

/**
 * Parse an XLSX buffer into HtmlTableMeta.
 *
 * Sheet resolution: 1-based index if numeric, name match otherwise, first sheet if omitted.
 * Range resolution: explicit cell ref, named range, or auto-detect bounding rectangle.
 * Merged cells produce colspan/rowspan on the top-left cell.
 */
export function parseXlsx(data: Uint8Array, options?: XlsxParseOptions): HtmlTableMeta {
  return openXlsx(data, options?.input)(options);
}

/** An embedded workbook's sheet: its cells, those that show nothing too,
 *  and its merged ones */
interface EmbedSheet extends ValueSheetIndex { merges: CellRange[]; used?: CellRange }

/** Read the workbook once, and a sheet's cells once, the first time a
 * directive names it. Each directive still chooses its own sheet,
 * named range (in that sheet's scope), header rows and merge boundaries. */
export function openXlsx(data: Uint8Array, input?: { left: number }) {
  const book = readWorkbook(data, input, true);
  const index = workbookNames(book);
  const { formats, styles } = bookFormats(book);
  const store = new SheetStore(formats, book.strings, book);
  const read = new Map<number, EmbedSheet | { failed: unknown }>();
  const sheetAt = (i: number) => {
    let sheet = read.get(i);
    if (!sheet) {
      const { name, cells } = book.sheets[i];
      try {
        const own = readCells(store, cells(), styles, Infinity);
        const merges = own.merges();
        own.release();
        sheet = { ...store.sheet(name, Infinity), merges };
      } catch (failed) {
        // Not read again for each range of it
        sheet = { failed };
      }
      read.set(i, sheet);
    }
    if ('failed' in sheet) throw sheet.failed;
    return sheet;
  };
  return (options?: Omit<XlsxParseOptions, 'input'>, work?: { done: number }) => workbookTable(index, sheetAt, book.runs, options, work);
}

/** What a cell of a range takes to show, as bytes of a workbook take to read:
 *  about as many as a cell is written in */
const CELL_WORK = 32;

/** What a cell's run beyond its first counts as, in characters, toward
 *  MAX_DOCUMENT_EMBED_TEXT: a string of many short runs, in many cells, is
 *  one string, but an object for each run in each */
const RUN_TEXT = 32;

/** A cell's text as runs, each in its font: the cell's own, or, of a string
 *  with `runs` (see SheetCells), each run's */
function styledRuns(text: string, font: number, runs?: number[]): HtmlTableRun[] {
  const run = (text: string, font: number): HtmlTableRun => ({
    type: 'text', text,
    ...(font & FONT.bold ? { bold: true } : {}),
    ...(font & FONT.italic ? { italic: true } : {}),
    ...(font & FONT.underline ? { underline: true } : {}),
    ...(font & FONT.strikethrough ? { strikethrough: true } : {}),
    ...(font & FONT.superscript ? { superscript: true } : {}),
    ...(font & FONT.subscript ? { subscript: true } : {}),
  });
  if (!runs) return [run(text, font)];
  const styled: HtmlTableRun[] = [];
  for (let i = 0, from = 0; i < runs.length; from = runs[i], i += 2) {
    styled.push(run(text.slice(from, runs[i]), runs[i + 1] === FONT.cell ? font : runs[i + 1]));
  }
  return styled;
}

function workbookTable(index: ReturnType<typeof workbookNames>, sheetAt: (i: number) => EmbedSheet, stringRuns: Map<number, number[]>, options?: XlsxParseOptions, work = { done: 0 }): HtmlTableMeta {
  const headerCount = options?.headers ?? 1;
  if (!index.sheetCount) throw new Error('The workbook has no sheets');
  // A named range may be on another sheet than the one it's looked up from
  let at = options?.sheet === undefined ? 0 : index.sheetAt(options.sheet);
  const named = options?.range ? resolveRange(index, options.range, options.sheet) : undefined;
  if (named?.sheet !== undefined) at = named.sheet;
  const sheet = sheetAt(at);
  const range = named?.range ?? (sheet.used ??= usedRange(sheet));

  // The range comes from the manuscript or the workbook, and each position
  // in it, blank or not, becomes a table cell; so a range like A1:XFD1048576
  // would hang the extension host. Cap it before making any cell.
  // A coordinate past the sheet's last row or column (or past 2^53, where
  // r++ stops counting) is no cell at all.
  const cellCount = (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
  const inSheet = range.r0 >= 0 && range.c0 >= 0 && range.r1 <= MAX_XLSX_ROW && range.c1 <= MAX_XLSX_COL;
  if (!(inSheet && cellCount <= MAX_XLSX_CELLS)) {
    throw new Error('Range ' + (named?.written ?? rangeText(range)) + ' is too large to embed (limit ' + MAX_XLSX_CELLS + ' cells)');
  }

  work.done += cellCount * CELL_WORK + sheet.merges.length;

  // Cells by their place in the sheet: those "covered" by a merge (not its
  // top-left one), and each merge by its top-left one
  const place = (r: number, c: number) => r * (MAX_XLSX_COL + 1) + c;
  const coveredCells = new Set<number>();
  const mergeMap = new Map<number, { colspan: number; rowspan: number; clippedStart: boolean }>();
  let mergeWork = 0;

  for (const merge of sheet.merges) {
    // Only cells inside the range are read, so mark only those: a merge the
    // size of the sheet costs no more than the range. Merges don't overlap
    // in a valid workbook, so together they cover at most the range.
    const r0 = Math.max(merge.r0, range.r0), r1 = Math.min(merge.r1, range.r1);
    const c0 = Math.max(merge.c0, range.c0), c1 = Math.min(merge.c1, range.c1);
    if (r0 > r1 || c0 > c1) continue;
    mergeWork += (r1 - r0 + 1) * (c1 - c0 + 1);
    if (mergeWork > MAX_XLSX_CELLS) {
      throw new Error('Merged cells overlap too much to embed');
    }
    // Keep the intersection even where the merge starts above or left
    // of the range. Its blank origin holds the columns open without
    // showing an unselected value or a covered cell's hidden contents.
    mergeMap.set(place(r0, c0), {
      colspan: c1 - c0 + 1, rowspan: r1 - r0 + 1,
      clippedStart: r0 !== merge.r0 || c0 !== merge.c0,
    });
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) if (r !== r0 || c !== c0) coveredCells.add(place(r, c));
    }
  }

  // Its cells' text, counted as it's made: a small workbook's one shared
  // string can be long in each of many cells
  let written = 0;
  const rows: HtmlTableRow[] = [];
  for (let r = range.r0; r <= range.r1; r++) {
    const cells: HtmlTableCell[] = [];
    const rowAt = sheetRowAt(sheet, r);
    for (let c = range.c0; c <= range.c1; c++) {
      if (coveredCells.has(place(r, c))) continue;

      const mergeInfo = mergeMap.get(place(r, c));
      const cellAt = mergeInfo?.clippedStart ? -1 : rowCellAt(sheet, rowAt, c);
      const cell = cellAt < 0 ? undefined : cellObject(sheet.cells, cellAt);
      const text = cell?.w ?? '';
      const before = written;
      written += text.length;
      const styled = cell && options?.textFormatting !== false;
      // Not where its format adds text to a string's own
      const own = styled && cell.t === 's' && text === cell.v ? stringRuns.get(sheet.cells.values[cellAt]) : undefined;
      if (own) written += (own.length / 2 - 1) * RUN_TEXT;
      work.done += written - before;
      if (written > MAX_DOCUMENT_EMBED_TEXT) throw new Error(TOO_MUCH_EMBED_TEXT);
      const runs = styledRuns(text, styled ? sheet.cells.fonts![cellAt] : 0, own);
      const tableCell: HtmlTableCell = { runs };

      if (cell) {
        const sourceFormat = cell.z as string;
        const kind = classifyXlsxCellKind(cell, text, sourceFormat);
        tableCell.source = {
          kind,
          display: text,
          ...(typeof cell.v === 'number' && kind !== 'date' && kind !== 'identifier' && kind !== 'text' ? { rawValue: cell.v } : {}),
          ...(sourceFormat ? { sourceFormat } : {}),
        };
      }

      if (mergeInfo) {
        if (mergeInfo.colspan > 1) tableCell.colspan = mergeInfo.colspan;
        if (mergeInfo.rowspan > 1) tableCell.rowspan = mergeInfo.rowspan;
      }

      cells.push(tableCell);
    }

    rows.push({ cells, header: r - range.r0 < headerCount });
  }

  return { rows };
}

/** The smallest rectangle that holds a sheet's cells */
function usedRange({ rowNumbers, cellStart, cols }: ValueSheetIndex): CellRange {
  if (!rowNumbers.length) throw new Error('Sheet is empty');
  let c0 = MAX_XLSX_COL, c1 = 0;
  for (let i = 0; i < rowNumbers.length; i++) {
    c0 = Math.min(c0, cols[cellStart[i]]);
    c1 = Math.max(c1, cols[cellStart[i + 1] - 1]);
  }
  return { r0: rowNumbers[0], c0, r1: rowNumbers[rowNumbers.length - 1], c1 };
}

/** A range as Excel writes it, as A1:B2 */
function rangeText({ r0, c0, r1, c1 }: CellRange): string {
  const letters = (c: number): string => (c < 0 ? '' : letters(Math.floor(c / 26) - 1) + String.fromCharCode(65 + c % 26));
  return letters(c0) + (r0 + 1) + ':' + letters(c1) + (r1 + 1);
}

/** The cells `range` names, a range or a defined name, and the sheet they're
 *  on where the name says */
function resolveRange(index: ReturnType<typeof workbookNames>, range: string, sheetName?: string): { range: CellRange; written: string; sheet?: number } {
  // Check if it's a cell reference (contains a colon with letter-number patterns)
  if (/^[A-Z]+\d+:[A-Z]+\d+$/i.test(range.replace(/\$/g, ''))) {
    return { range: cellRange(range.replace(/\$/g, ''))!, written: range };
  }

  // Try as named range
  const ref = index.rangeRef(range, sheetName);
  if (!ref) throw new Error('Named range "' + range + '" not found in workbook');
  // A quoted sheet name may contain ! and doubles its apostrophes.
  // Only an unqualified range uses the selected sheet. Falling back
  // to it for an unknown target can silently embed unrelated cells.
  const bang = ref.lastIndexOf('!');
  const written = ref.slice(bang + 1).replace(/\$/g, '');
  const cells = { range: cellRange(written)!, written };
  if (bang < 0) return cells;
  const qualifier = ref.slice(0, bang);
  return { ...cells, sheet: index.namedSheet(qualifier.startsWith("'") && qualifier.endsWith("'")
    ? qualifier.slice(1, -1).replace(/''/g, "'") : qualifier) };
}

/** A workbook cell as a values file gives it (see values.ts): its row and
 *  column, from 0, the text Excel shows, and its value */
export interface ValueSheetCell { r: number; c: number; display: string; value: Value; date?: boolean }

/** A sheet's cells that hold something, in row then column order */
export interface ValueSheet { name: string; cells: ValueSheetCell[] }

/**
 * A sheet's cells that hold something, as valueWorkbook keeps them: what
 * valueCell reads of each, in arrays of about 15 bytes a cell and the
 * workbook's strings, in row then column order, by their places, so a
 * cell's text and value are made only as they're asked for (see
 * cellObject). Only its rows that hold a cell are kept, so a sheet of a
 * cell at A1 and one at A1048576 takes two rows, not 1048576; a row's place
 * among them, from 0, isn't its row in the sheet, which `rowNumbers` gives
 * (see sheetRowAt).
 */
export interface ValueSheetIndex {
  name: string;
  /** Each of its rows that hold a cell, in order, by its row in the
   *  sheet, from 0 */
  rowNumbers: Int32Array;
  /** Each of those rows' first cell's place in `cols` and `cells`, and,
   *  past the last's, their length */
  cellStart: Int32Array;
  /** Each cell's column, from 0 */
  cols: Uint16Array;
  cells: ValueSheetCells;
}

/** A sheet's cells' types, values and formats, by their places */
export interface ValueSheetCells {
  /** Each cell's type (see CELL) */
  types: Uint8Array;
  /** Each cell's number, a boolean's as 1 or 0, or its string's place in
   *  `strings`, or its error's name's */
  values: Float64Array;
  /** Each cell's number format's place in `formats` */
  styles: Uint16Array;
  /** Each cell's font (see FONT), of an embed's */
  fonts?: Uint8Array;
  /** The workbook's strings, shared by its sheets */
  strings: string[];
  /** The workbook's number formats, each once */
  formats: CellFormat[];
}

/** A number format, and what it shows of a number and of text */
class CellFormat {
  /** Whether text shows as it is */
  readonly plainText: boolean;
  /** Whether each number, or, of a date, each to the year 9999, shows as
   *  more than blanks */
  private readonly showsNumber: boolean;
  private readonly showsDate: boolean;
  /** Whether text shows as nothing but itself and blanks, and whether it
   *  shows at all */
  private readonly addsNoText: boolean;
  private readonly showsText: boolean;
  private readonly sections: FormatSection[];

  constructor(readonly code: string, private readonly date1904: boolean) {
    const sections = this.sections = formatSections(code);
    // A text that a format's own can't be, as a file's has no such character
    const shown = formatText(sections, '\0');
    this.plainText = shown === '\0';
    this.showsText = shown.includes('\0');
    this.addsNoText = !shown.replaceAll('\0', '').trim();
    // Each of its sections for numbers, and one for text, which may show one
    const every = (shows: (section: FormatSection) => boolean) => sections.slice(0, 3).every(shows);
    const visible = ({ isDate, tokens }: FormatSection) => !isDate && tokens.some(({ type, text }) => type === 'general' || type === 'text' || type === 'place' && text === '0');
    this.showsNumber = every(visible);
    this.showsDate = this.showsNumber || every(section => visible(section) || section.isDate && section.tokens.some(({ type, text }) => type === 'date' && /^[ymdhs]/i.test(text)));
  }

  /** A value's text in the format */
  show(value: number | string | boolean): string {
    if (typeof value === 'number') return formatNumber(this.sections, value, this.date1904)!;
    return formatText(this.sections, typeof value === 'string' ? value : value ? 'TRUE' : 'FALSE');
  }

  /** Whether a cell of the type `type` shows as blank */
  isBlank(type: number, value: number, text: string | undefined): boolean {
    if (type === CELL.error) return !text!.trim();
    if (type === CELL.number) {
      if (this.showsNumber || this.showsDate && value >= 0 && value < LAST_DATE) return false;
      return !this.show(value).trim();
    }
    if (type === CELL.boolean) return this.addsNoText && !this.showsText;
    // Most strings start with a character of their own, so none is trimmed
    if (this.plainText && text!.charCodeAt(0) > 0x20 && text!.charCodeAt(0) < 0x7f) return false;
    return text === '' || this.addsNoText && !(this.showsText && text!.trim());
  }
}

/** The day December 31, 9999, the last Excel shows, is from 1904, which is
 *  before the last from 1900 */
const LAST_DATE = 2957003;

/** A sheet's cell by its place among its cells, with the text it shows,
 *  which valueCell reads */
export function cellObject(cells: ValueSheetCells, i: number): SheetCell {
  const type = cells.types[i], value = cells.values[i];
  const format = cells.formats[cells.styles[i]];
  const t = String.fromCharCode(type), z = format.code;
  if (type === CELL.number) return { t, v: value, w: format.show(value), z };
  if (type === CELL.boolean) return { t, v: value === 1, w: format.show(value === 1), z };
  const text = cells.strings[value];
  return { t, v: text, w: type === CELL.error || format.plainText ? text : format.show(text), z };
}

/** A workbook read as a values file: its sheets' cells that hold
 *  something, past MAX_VALUE_WORKBOOK_CELLS none, with `truncated` set */
export interface ValueWorkbook { sheets: ValueSheetIndex[]; truncated: boolean }

/** The place, among a sheet's rows that hold a cell, of its row `r`, from
 *  0, or -1 where that row holds none */
export function sheetRowAt(sheet: ValueSheetIndex, r: number): number {
  let lo = 0, hi = sheet.rowNumbers.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = sheet.rowNumbers[mid];
    if (at === r) return mid;
    if (at < r) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** A cell's place among its sheet's cells, by its row and column in the
 *  sheet, from 0, or -1 */
export function sheetCellAt(sheet: ValueSheetIndex, r: number, c: number): number {
  return rowCellAt(sheet, sheetRowAt(sheet, r), c);
}

/** A cell's place among its sheet's cells, by its row's place among those
 *  that hold a cell (see sheetRowAt) and its column, or -1 */
export function rowCellAt(sheet: ValueSheetIndex, i: number, c: number): number {
  if (i < 0 || i >= sheet.rowNumbers.length) return -1;
  let lo = sheet.cellStart[i], hi = sheet.cellStart[i + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = sheet.cols[mid];
    if (at === c) return mid;
    if (at < c) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * A cell of a workbook used as a values file, as valueSheets gives it: a
 * number in a number, percent, scientific or currency format is a number,
 * with the text Excel shows, its value and its format, so values.ts can
 * show it as Excel does or round it again (see formatTypedCell); any
 * other cell, a date, a boolean or an error as #N/A among them, is the
 * text Excel shows
 */
export function valueCell(cell: SheetCell): { display: string; value: Value; date?: boolean } {
  // Most numbers are in General, whose sections aren't looked for in each
  if (cell.t === 'n' && cell.w && cell.z === 'General' && Number.isFinite(cell.v)) {
    const text = cell.w.trim();
    return { display: text, value: { kind: 'number', text, excel: { raw: cell.v as number, kind: 'number', sourceFormat: cell.z } } };
  }
  return formattedCell(cell);
}

/** A cell as valueCell reads it, by its format (see
 *  classifyXlsxCellKind) */
export function formattedCell(cell: SheetCell): ReturnType<typeof valueCell> {
  const display = cell.w ?? String(cell.v ?? '');
  const sourceFormat = typeof cell.z === 'string' ? cell.z : undefined;
  const kind = classifyXlsxCellKind(cell, display, sourceFormat);
  const shown = display.trim();
  let value: Value;
  if (typeof cell.v === 'number' && Number.isFinite(cell.v) && (kind === 'number' || kind === 'percent' || kind === 'scientific' || kind === 'currency')) {
    const excel = { raw: cell.v, kind, ...(sourceFormat ? { sourceFormat } : {}) };
    value = { kind: 'number', text: shown, excel };
  } else {
    value = { kind: 'string', text: shown };
  }
  return { display: shown, value, ...(kind === 'date' ? { date: true } : {}) };
}

/** A sheet's cells as they're read, in any order, to be kept by row, then
 *  column, the last of two at one place, without those that show nothing,
 *  unless it's for an embed, whose range they're in, and which has their
 *  fonts too, from `embedded`, to whose runs those of cells' own strings
 *  are added.
 *  Its arrays, as long as a sheet's XML could have cells, are used again
 *  for each of a workbook's sheets, whose own are made as long as theirs */
class SheetStore {
  private rows = new Int32Array(0);
  private cols = new Uint16Array(0);
  private types = new Uint8Array(0);
  private values = new Float64Array(0);
  private styles = new Uint16Array(0);
  private fonts = new Uint8Array(0);
  /** How many are kept, those a later one takes the place of too */
  private n = 0;
  private most = 0;
  /** How many strings there were before the sheet's own */
  private stringsBefore = 0;
  /** The furthest one's place in the sheet, row * 16384 + column */
  private last = -1;
  /** Whether each came after those before it in the sheet */
  inOrder = true;
  /** Whether there was one past the most to keep */
  full = false;

  private readonly none: Omit<ValueSheetIndex, 'name'>;

  constructor(private readonly formats: CellFormat[], private readonly strings: string[], private readonly embedded?: Pick<XlsxWorkbook, 'fonts' | 'runs'>) {
    const { types, values, styles, fonts, cols } = this;
    this.none = { rowNumbers: new Int32Array(0), cellStart: new Int32Array(1), cols, cells: { types, values, styles, fonts, strings, formats } };
  }

  /** For a sheet of `size` cells, at most, of which `most` are kept; or
   *  the same sheet `again`, whose strings kept before are let go */
  start(size: number, most: number, again = false): void {
    if (again) this.strings.length = this.stringsBefore;
    else this.stringsBefore = this.strings.length;
    size = Math.min(size, most);
    if (size > this.rows.length) {
      this.rows = new Int32Array(size);
      this.cols = new Uint16Array(size);
      this.types = new Uint8Array(size);
      this.values = new Float64Array(size);
      this.styles = new Uint16Array(size);
      if (this.embedded) this.fonts = new Uint8Array(size);
    }
    this.n = 0;
    this.most = most;
    this.last = -1;
    this.inOrder = true;
    this.full = false;
  }

  /** Adds a cell, whose format's place is `format` and whose style's `style` */
  add({ row, col, type, value, text, runs, style }: SheetCells, format: number): void {
    const at = row * (MAX_XLSX_COL + 1) + col;
    const past = at > this.last;
    if (past) this.last = at;
    else this.inOrder = false;
    const ofText = type === CELL.string || type === CELL.error;
    const string = ofText ? text ?? this.strings[value] : undefined;
    const blank = !this.embedded && this.formats[format].isBlank(type, value, string);
    // A blank one takes the place of another there, as nothing
    if (blank && past) return;
    if (this.n === this.most) {
      this.full = true;
      return;
    }
    const { n } = this;
    this.rows[n] = row;
    this.cols[n] = col;
    this.types[n] = blank ? 0 : type;
    if (ofText && text !== undefined && !blank) {
      value = this.strings.push(text) - 1;
      if (runs) this.embedded?.runs.set(value, runs);
    }
    this.values[n] = value;
    this.styles[n] = format;
    // One that names no style has the first
    if (this.embedded) this.fonts[n] = this.embedded.fonts[Math.max(0, style)] ?? 0;
    this.n++;
  }

  /** The sheet, of `most` cells at most, setting `full` where it has more */
  sheet(name: string, most: number): ValueSheetIndex {
    if (!this.inOrder) this.sort();
    if (this.n > most) {
      this.full = true;
      this.n = most;
    }
    const { n, rows } = this;
    // One of none, of which a workbook can list a million, takes no arrays
    if (n === 0) return { ...this.none, name };
    let held = 0;
    for (let i = 0; i < n; i++) if (i === 0 || rows[i] !== rows[i - 1]) held++;
    const rowNumbers = new Int32Array(held), cellStart = new Int32Array(held + 1);
    for (let i = 0, k = 0; i < n; i++) {
      if (i > 0 && rows[i] === rows[i - 1]) continue;
      rowNumbers[k] = rows[i];
      cellStart[k++] = i;
    }
    cellStart[held] = n;
    return {
      name, rowNumbers, cellStart, cols: this.cols.slice(0, n),
      cells: { types: this.types.slice(0, n), values: this.values.slice(0, n), styles: this.styles.slice(0, n), ...(this.embedded ? { fonts: this.fonts.slice(0, n) } : {}), strings: this.strings, formats: this.formats },
    };
  }

  private sort(): void {
    const { rows, cols, types, values, styles } = this;
    // By row, column and then order, so the last at a place is the one kept
    const order = Uint32Array.from({ length: this.n }, (_, i) => i).sort((a, b) => rows[a] - rows[b] || cols[a] - cols[b] || a - b);
    const kept = order.filter((i, k) => types[i] !== 0 && !(k + 1 < order.length && rows[order[k + 1]] === rows[i] && cols[order[k + 1]] === cols[i]));
    const by = <T extends Uint8Array | Uint16Array | Int32Array | Float64Array>(array: T): T => {
      const sorted = new (array.constructor as new (length: number) => T)(kept.length);
      for (let k = 0; k < kept.length; k++) sorted[k] = array[kept[k]];
      return sorted;
    };
    this.rows = by(rows);
    this.cols = by(cols);
    this.types = by(types);
    this.values = by(values);
    this.styles = by(styles);
    if (this.embedded) this.fonts = by(this.fonts);
    this.n = kept.length;
  }
}

/**
 * A workbook used as a values file, its sheets in its order, each with
 * its cells that hold something, in row then column order; past
 * MAX_VALUE_WORKBOOK_CELLS cells, so counted, the rest aren't read, with
 * `truncated` set. Its sheets are inflated and read one at a time, straight
 * into the arrays that are kept (see xlsx-workbook.ts).
 */
export function valueWorkbook(data: Uint8Array): ValueWorkbook {
  const book = isZip(data) ? openWorkbook(data, MAX_XLSX_INFLATED) : undefined;
  if (!book) throw notWorkbook(data);
  const { formats, styles } = bookFormats(book);
  const store = new SheetStore(formats, book.strings);
  const sheets: ValueSheetIndex[] = [];
  let left = MAX_VALUE_WORKBOOK_CELLS;
  for (const { name, cells } of book.sheets) {
    readCells(store, cells(), styles, left).release();
    // One with more, not in order, may have one of its first past those kept
    if (store.full && !store.inOrder) readCells(store, cells(true), styles, Infinity, true).release();
    const sheet = store.sheet(name, left);
    sheets.push(sheet);
    if (store.full) return { sheets, truncated: true };
    left -= sheet.cols.length;
  }
  return { sheets, truncated: false };
}

/** Reads a sheet's cells to `store`, to keep `most`, each cell's style's
 *  format its place in `styles`; and gives them, past the last */
function readCells(store: SheetStore, cells: SheetCells, styles: Uint16Array, most: number, again = false): SheetCells {
  store.start(cells.most, most, again);
  while (cells.next()) store.add(cells, cells.style < 0 ? 0 : styles[cells.style]);
  return cells;
}

/** A workbook's number formats, each once, the first General, and each cell
 *  style's place among them */
function bookFormats(book: XlsxWorkbook): { formats: CellFormat[]; styles: Uint16Array } {
  const formats = [new CellFormat('General', book.date1904)];
  const places = new Map([['General', 0]]);
  const styles = Uint16Array.from(book.formats, code => {
    let place = places.get(code);
    // As many as a cell's place among them can be, more than Excel's most
    if (place === undefined) places.set(code, place = formats.length > 0xffff ? 0 : formats.push(new CellFormat(code, book.date1904)) - 1);
    return place;
  });
  return { formats, styles };
}

/** A workbook's sheets as valueWorkbook reads them, each with its cells
 *  made, as the eager reader reads them (see values.ts) */
export function valueSheets(book: ValueWorkbook): { sheets: ValueSheet[]; truncated: boolean } {
  const sheets = book.sheets.map(sheet => {
    const cells: ValueSheetCell[] = [];
    for (let i = 0; i < sheet.rowNumbers.length; i++) {
      const r = sheet.rowNumbers[i];
      for (let k = sheet.cellStart[i]; k < sheet.cellStart[i + 1]; k++) cells.push({ r, c: sheet.cols[k], ...valueCell(cellObject(sheet.cells, k)) });
    }
    return { name: sheet.name, cells };
  });
  return { sheets, truncated: book.truncated };
}

/** A number, `raw`, in the number format `format`, as Excel shows it, with
 *  `options` (see formatNumber), without the blanks around it */
export function excelText(raw: number, format: string | undefined, options?: ExcelTextOptions): string | undefined {
  return formatNumber(formatSections(format ?? 'General'), raw, false, options)?.trim();
}

/** The most cells of a workbook read as values, all its sheets together */
export const MAX_VALUE_WORKBOOK_CELLS = 1_000_000;
