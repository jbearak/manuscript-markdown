// .xlsx embeds read with SheetJS, and values files' workbooks with our own
// reader (see xlsx-workbook.ts), their numbers shown by SheetJS's formatter.
// A bundle of its own, out/xlsx.js, required the first time a workbook is
// embedded, checked or listed as a values file (see `lazy` in esbuild.mjs).
import * as XLSX from '@e965/xlsx';
import { MAX_EMBED_CELLS, TOO_MUCH_EMBED_INPUT, type HtmlTableMeta, type HtmlTableRow, type HtmlTableCell, type HtmlTableRun, type HtmlTableCellSource } from './html-table-parser';
import { checkZipWithinBudgetSync } from './zip-budget';
import { isCurrencySourceFormat, selectExcelFormatSection, stripExcelFormatLiterals } from './table-number-format';
import type { Value } from './values';
import { CELL, MAX_XLSX_COL, MAX_XLSX_ROW, openWorkbook } from './xlsx-workbook';

export interface XlsxParseOptions {
  sheet?: string;   // sheet name or 1-based index
  range?: string;   // cell range (A1:F20) or named range
  headers?: number; // number of header rows (default 1)
  /** The bytes a document's embeds may still read, charged as readWorkbook does */
  input?: { left: number };
}

interface SpreadsheetFormatApi {
  is_date?: (format: string) => boolean;
}

/** Most cells an embedded range may hold, blanks included */
export const MAX_XLSX_CELLS = MAX_EMBED_CELLS;

/** Most bytes an embedded workbook's archive may inflate to. SheetJS
 *  inflates all of it inside XLSX.read and reads every cell of a sheet,
 *  before any cell limit applies, at about twenty times the sheet's XML in
 *  memory: a 409 KB workbook of 120 MB of short cells took 2.6 GB, and one
 *  of 30 MB takes 550 MB. 32 MiB holds a sheet of about a million cells,
 *  ten times what one embed writes (MAX_EMBED_CELLS). */
export const MAX_XLSX_INFLATED = 32 * 1024 * 1024;

/** Most bytes the parts of a values file's workbook that are read may
 *  inflate to, past an embed's MAX_XLSX_INFLATED, as one is inflated at a
 *  time and its cells kept in arrays (see valueWorkbook). It holds
 *  MAX_VALUE_WORKBOOK_CELLS cells, with their strings, at about 45 bytes
 *  each as openxlsx writes them, or 60 of 17 digits. The most a workbook of
 *  96 MiB takes to read is about 530 MB, of a million strings in their
 *  cells, where readxl takes 859: its shortest cells take 512, where readxl
 *  takes 2477, and as many shared strings 490, where it takes 2837 */
export const MAX_VALUE_XLSX_INFLATED = 96 * 1024 * 1024;

/** XLSX.read, on a workbook from a document, once its archive (if it is
 *  one, as SheetJS's own test for one reads it) is within `most` bytes,
 *  MAX_XLSX_INFLATED unless it's said, and within `input`'s bytes, which
 *  it is charged: its own, before it's checked, and as many more as it
 *  inflates to, which is what its read costs. Past `input`, all of
 *  `input` is spent, as checking it inflated that much; past `most`, what
 *  checking it inflated, so a workbook too large to read leaves later
 *  embeds what they had */
export function readWorkbook(data: Uint8Array, options: XLSX.ParsingOptions, input?: { left: number }, most = MAX_XLSX_INFLATED): XLSX.WorkBook {
  const raw = data.byteLength;
  if (input) {
    if (raw > input.left) { input.left = 0; throw new Error(TOO_MUCH_EMBED_INPUT); }
    input.left -= raw;
  }
  if (data[0] === 0x50 && data[1] === 0x4b && data[2] < 0x09 && data[3] < 0x09) {
    const limit = input ? Math.min(most, input.left + raw) : most;
    let size: number;
    try {
      size = checkZipWithinBudgetSync(data, limit);
    } catch (e) {
      if (input && e instanceof Error && e.message.includes('too large once decompressed') && limit < most) {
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
  }
  // A Buffer over the same bytes, whose slices SheetJS's unzip takes as
  // views: a Uint8Array's it copies, per directory entry, which entries
  // naming the same part, or many small parts, multiply past the archive
  return XLSX.read(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { ...options, type: 'buffer' });
}

// SheetJS's decode_range assumes cell addresses. Given a formula such
// as A1*2 it can silently read A12. Check the whole definition once,
// including the optional sheet name, before any directive uses it.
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
export function workbookNames(book: XLSX.WorkBook) {
  // Excel compares sheet and defined names without regard to case. Do
  // that within each scope so a differently cased local name still wins.
  const sheets = new Map(book.SheetNames.map((name, i) => [name.toLowerCase(), i]));
  // A local definition that isn't a rectangle still hides a global one.
  const scopes = new Map<number | undefined, Map<string, string | null>>();
  const defined = book.Workbook?.Names;
  for (const entry of Array.isArray(defined) ? defined : []) {
    const written = entry?.Name;
    if (typeof written !== 'string') continue;
    const name = written.toLowerCase();
    let names = scopes.get(entry.Sheet);
    if (!names) scopes.set(entry.Sheet, names = new Map());
    if (!names.has(name)) {
      const ref = entry.Ref?.trim();
      names.set(name, ref && NAMED_CELLS.test(ref) ? ref : null);
    }
  }
  const rangeRef = (range: string, sheet = '1') => {
    const idx = sheetIndex(sheet);
    const scope = idx === undefined ? sheets.get(sheet.toLowerCase()) : idx - 1;
    const name = range.toLowerCase();
    const local = scopes.get(scope)?.get(name);
    const ref = local === undefined ? scopes.get(undefined)?.get(name) : local;
    if (ref === null) throw new Error('Named range "' + range + '" must refer to a single cell or rectangular range');
    return ref;
  };
  return {
    sheetCount: book.SheetNames.length,
    hasSheet: (sheet: string) => sheets.has(sheet.toLowerCase()),
    rangeRef,
  };
}

const spreadsheetFormatApi = XLSX.SSF as unknown as SpreadsheetFormatApi;

function isDateFormat(format: string): boolean {
  return spreadsheetFormatApi.is_date?.(format) ?? false;
}

function classifyXlsxCellKind(cell: XLSX.CellObject, display: string, sourceFormat: string | undefined): HtmlTableCellSource['kind'] {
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

  if (cell.t === 'd' || (cell.t === 'n' && semanticSourceFormat && isDateFormat(semanticSourceFormat))) {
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

/** Read the workbook once. Each directive still chooses its own sheet,
 * named range (in that sheet's scope), header rows and merge boundaries. */
export function openXlsx(data: Uint8Array, input?: { left: number }) {
  const wb = readWorkbook(data, { cellNF: true, cellDates: false }, input);
  let names: ReturnType<typeof workbookNames> | undefined;
  const index = () => names ??= workbookNames(wb);
  return (options?: Omit<XlsxParseOptions, 'input'>) => workbookTable(wb, index, options);
}

function workbookTable(wb: XLSX.WorkBook, index: () => ReturnType<typeof workbookNames>, options?: XlsxParseOptions): HtmlTableMeta {
  const headerCount = options?.headers ?? 1;

  // --- Sheet resolution ---
  let ws = resolveSheet(wb, options?.sheet);

  // --- Range resolution (may switch ws if named range points to another sheet) ---
  const rangeResult = resolveRange(wb, ws, index, options?.range, options?.sheet);
  const rangeRef = rangeResult.range;
  if (rangeResult.ws) ws = rangeResult.ws;

  // --- Parse cells within range ---
  // SheetJS reads column letters only in uppercase. Normalize the cell
  // coordinates after resolving the sheet and any defined name. Either
  // corner may come first, so order both axes before checking the area.
  const { s, e } = XLSX.utils.decode_range(rangeRef.toUpperCase());
  const range = {
    s: { r: Math.min(s.r, e.r), c: Math.min(s.c, e.c) },
    e: { r: Math.max(s.r, e.r), c: Math.max(s.c, e.c) },
  };
  const merges = ws['!merges'] || [];

  // The range comes from the manuscript or the workbook, and each position
  // in it, blank or not, becomes a table cell; so a range like A1:XFD1048576
  // would hang the extension host. Cap it before reading any cell.
  // A coordinate past the sheet's last row or column (or past 2^53, where
  // r++ stops counting) is no cell at all.
  const cellCount = (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
  const inSheet = range.s.r >= 0 && range.s.c >= 0 && range.e.r <= MAX_XLSX_ROW && range.e.c <= MAX_XLSX_COL;
  if (!(inSheet && cellCount > 0 && cellCount <= MAX_XLSX_CELLS)) {
    throw new Error('Range ' + rangeRef + ' is too large to embed (limit ' + MAX_XLSX_CELLS + ' cells)');
  }

  // Build a set of cells that are "covered" by a merge (not the top-left origin)
  const coveredCells = new Set<string>();
  const mergeMap = new Map<string, { colspan: number; rowspan: number; clippedStart: boolean }>();
  let mergeWork = 0;

  for (const merge of merges) {
    // Only cells inside the range are read, so mark only those: a merge the
    // size of the sheet costs no more than the range. Merges don't overlap
    // in a valid workbook, so together they cover at most the range.
    const r0 = Math.max(merge.s.r, range.s.r), r1 = Math.min(merge.e.r, range.e.r);
    const c0 = Math.max(merge.s.c, range.s.c), c1 = Math.min(merge.e.c, range.e.c);
    if (r0 > r1 || c0 > c1) continue;
    mergeWork += (r1 - r0 + 1) * (c1 - c0 + 1);
    if (mergeWork > MAX_XLSX_CELLS) {
      throw new Error('Merged cells overlap too much to embed');
    }
    // Keep the intersection even where the merge starts above or left
    // of the range. Its blank origin holds the columns open without
    // showing an unselected value or a covered cell's hidden contents.
    mergeMap.set(XLSX.utils.encode_cell({ r: r0, c: c0 }), {
      colspan: c1 - c0 + 1, rowspan: r1 - r0 + 1,
      clippedStart: r0 !== merge.s.r || c0 !== merge.s.c,
    });
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r === r0 && c === c0) continue;
        coveredCells.add(XLSX.utils.encode_cell({ r, c }));
      }
    }
  }

  const rows: HtmlTableRow[] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cells: HtmlTableCell[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cellRef = XLSX.utils.encode_cell({ r, c });
      if (coveredCells.has(cellRef)) continue;

      const mergeInfo = mergeMap.get(cellRef);
      const cell = mergeInfo?.clippedStart ? undefined : ws[cellRef];
      const text = cell ? (cell.w ?? XLSX.utils.format_cell(cell) ?? String(cell.v ?? '')) : '';
      const runs: HtmlTableRun[] = [{ type: 'text', text }];
      const tableCell: HtmlTableCell = { runs };

      if (cell) {
        const sourceFormat = typeof cell.z === 'string' ? cell.z : undefined;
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

    const rowIdx = r - range.s.r;
    rows.push({ cells, header: rowIdx < headerCount });
  }

  return { rows };
}

function resolveSheet(wb: XLSX.WorkBook, sheet?: string): XLSX.WorkSheet {
  if (sheet === undefined) {
    return wb.Sheets[wb.SheetNames[0]];
  }

  // Try as 1-based index
  const idx = sheetIndex(sheet);
  if (idx !== undefined) {
    if (idx > wb.SheetNames.length) {
      throw new Error('Sheet index ' + idx + ' out of range (workbook has ' + wb.SheetNames.length + ' sheets)');
    }
    return wb.Sheets[wb.SheetNames[idx - 1]];
  }

  return namedSheet(wb, sheet);
}

// A qualifier in a defined name is always a name, even when numeric.
function namedSheet(wb: XLSX.WorkBook, sheet: string): XLSX.WorkSheet {
  const key = sheet.toLowerCase();
  const actual = wb.SheetNames.find(name => name.toLowerCase() === key);
  if (actual === undefined || !Object.hasOwn(wb.Sheets, actual)) {
    throw new Error('Sheet "' + sheet + '" not found in workbook');
  }
  return wb.Sheets[actual];
}

function resolveRange(wb: XLSX.WorkBook, ws: XLSX.WorkSheet, index: () => ReturnType<typeof workbookNames>, range?: string, sheetName?: string): { range: string; ws?: XLSX.WorkSheet } {
  if (!range) {
    // Auto-detect bounding rectangle by scanning actual cell keys
    let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue;
      const cell = XLSX.utils.decode_cell(key);
      if (cell.r < minR) minR = cell.r;
      if (cell.r > maxR) maxR = cell.r;
      if (cell.c < minC) minC = cell.c;
      if (cell.c > maxC) maxC = cell.c;
    }
    if (maxR < 0) throw new Error('Sheet is empty');
    return { range: XLSX.utils.encode_range({ s: { r: minR, c: minC }, e: { r: maxR, c: maxC } }) };
  }

  // Check if it's a cell reference (contains a colon with letter-number patterns)
  if (/^[A-Z]+\d+:[A-Z]+\d+$/i.test(range.replace(/\$/g, ''))) {
    return { range };
  }

  // Try as named range
  const ref = index().rangeRef(range, sheetName);
  if (ref) {
    // A quoted sheet name may contain ! and doubles its apostrophes.
    // Only an unqualified range uses the selected sheet. Falling back
    // to it for an unknown target can silently embed unrelated cells.
    const bang = ref.lastIndexOf('!');
    const refPart = ref.slice(bang + 1).replace(/\$/g, '');
    if (bang < 0) return { range: refPart };
    const qualifier = ref.slice(0, bang);
    const sheet = qualifier.startsWith("'") && qualifier.endsWith("'")
      ? qualifier.slice(1, -1).replace(/''/g, "'") : qualifier;
    return { range: refPart, ws: namedSheet(wb, sheet) };
  }

  throw new Error('Named range "' + range + '" not found in workbook');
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
  /** The workbook's strings, shared by its sheets */
  strings: string[];
  /** The workbook's number formats, each once */
  formats: CellFormat[];
  /** The text SheetJS shows of a cell where it isn't its value's in its
   *  format, by its place, of a workbook SheetJS read (see otherWorkbook) */
  shown?: Map<number, string>;
}

/** A number format, and what it shows of a number and of text */
class CellFormat {
  /** Whether text shows as it is */
  readonly plainText: boolean;
  /** Whether each number, or, of a date, each to the year 9999, shows as
   *  more than blanks */
  private readonly showsNumber: boolean;
  private readonly showsDate: boolean;

  constructor(readonly code: string, private readonly date1904: boolean) {
    // Text in letters and in digits, which SheetJS tells apart in a section
    // for text that has a 0
    this.plainText = ['x', '5'].every(text => this.show(text) === text);
    // Its sections for numbers each have a 0, whose digit is always shown,
    // and no letter, or each a date's letter
    const sections = formatSections(code).slice(0, 3);
    const every = (shows: (token: FormatToken) => boolean) => code.trim() !== '' && sections.every(tokens => tokens.some(shows));
    const letters = sections.some(tokens => tokens.some(token => token.type === 'other' && /^(?:[^\W\d_]|\[[hms])/i.test(token.text)));
    this.showsNumber = !letters && every(token => token.type === 'general' || token.type === 'place' && token.text === '0');
    this.showsDate = this.showsNumber || every(token => token.type === 'other' && /^[ymdhs]$/i.test(token.text));
  }

  /** A value's text in the format, as SheetJS writes it, undefined where it
   *  can't read the format */
  show(value: number | string | boolean): string | undefined {
    try {
      return (XLSX.SSF as unknown as { format: (format: string, value: unknown, options: object) => string }).format(this.code, value, { date1904: this.date1904 });
    } catch {
      return undefined;
    }
  }

  /** Whether a cell of the type `type` shows as blank */
  isBlank(type: number, value: number, text: string | undefined): boolean {
    if (type === CELL.error) return !text!.trim();
    if (type === CELL.number) {
      if (this.showsNumber || this.showsDate && value >= 0 && value < LAST_DATE) return false;
    } else if (this.plainText) {
      // Most strings start with a character of their own, so none is trimmed
      return type === CELL.string && !(text!.charCodeAt(0) > 0x20 && text!.charCodeAt(0) < 0x7f) && !text!.trim();
    }
    const shown = this.show(type === CELL.string ? text! : type === CELL.boolean ? value === 1 : value);
    // General's where the format can't be read, as shownText has it
    return !(shown ?? (type === CELL.string ? text! : '0')).trim();
  }
}

/** The last day SheetJS shows a date of, December 31, 9999, from 1904 */
const LAST_DATE = 2957003;

/** An error's code, as SheetJS gives it as its cell's value, by its name */
const ERROR_CODES = new Map([['#NULL!', 0], ['#DIV/0!', 7], ['#VALUE!', 15], ['#REF!', 23], ['#NAME?', 29], ['#NUM!', 36], ['#N/A', 42], ['#GETTING_DATA', 43], ['#WTF?', 255]]);

/** A sheet's cell by its place among its cells, as SheetJS makes it, its
 *  t, v, w and z, which valueCell reads */
export function cellObject(cells: ValueSheetCells, i: number): XLSX.CellObject {
  const type = cells.types[i], value = cells.values[i];
  const format = cells.formats[cells.styles[i]];
  const cell = { t: String.fromCharCode(type), z: format.code } as XLSX.CellObject;
  let shown: string | undefined;
  if (type === CELL.error) {
    shown = cells.strings[value];
    cell.v = ERROR_CODES.get(shown);
  } else {
    cell.v = type === CELL.string ? cells.strings[value] : type === CELL.boolean ? value === 1 : value;
    shown = type === CELL.string && format.plainText ? cells.strings[value] : format.show(cell.v);
  }
  shown = cells.shown?.get(i) ?? shown;
  if (shown !== undefined) cell.w = shown;
  return cell;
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

/** The text a cell shows, as SheetJS writes it, '' of a cell it gives
 *  none, which a values file skips */
function shownText(cell: XLSX.CellObject): string {
  return cell.w ?? XLSX.utils.format_cell(cell) ?? String(cell.v ?? '');
}

/**
 * A cell of a workbook used as a values file, as valueSheets gives it: a
 * number in a number, percent, scientific or currency format is a number,
 * with the text Excel shows, its value and its format, so values.ts can
 * show it as Excel does or round it again (see formatTypedCell); any
 * other cell, a date, a boolean or an error as #N/A among them, is the
 * text Excel shows
 */
export function valueCell(cell: XLSX.CellObject): { display: string; value: Value; date?: boolean } {
  // A number in General, as most are, shows as SheetJS writes it, which it
  // has: its format's sections aren't looked for in each cell. Not one of no
  // format, whose text SheetJS may have written in another
  if (cell.t === 'n' && cell.w && cell.z === 'General' && Number.isFinite(cell.v)) {
    const text = cell.w.trim();
    return { display: text, value: { kind: 'number', text, excel: { raw: cell.v as number, kind: 'number', sourceFormat: cell.z } } };
  }
  return formattedCell(cell);
}

/** A cell as valueCell reads it, by its format (see
 *  classifyXlsxCellKind) */
export function formattedCell(cell: XLSX.CellObject): ReturnType<typeof valueCell> {
  const display = shownText(cell);
  const sourceFormat = typeof cell.z === 'string' ? cell.z : undefined;
  const kind = classifyXlsxCellKind(cell, display, sourceFormat);
  let shown = display.trim();
  let value: Value;
  if (typeof cell.v === 'number' && Number.isFinite(cell.v) && (kind === 'number' || kind === 'percent' || kind === 'scientific' || kind === 'currency')) {
    const excel = { raw: cell.v, kind, ...(sourceFormat ? { sourceFormat } : {}) };
    shown = excelText(cell.v, sourceFormat) ?? shown;
    value = { kind: 'number', text: shown, excel };
  } else {
    value = { kind: 'string', text: shown };
  }
  return { display: shown, value, ...(kind === 'date' ? { date: true } : {}) };
}

/** A sheet's cells as they're read, in any order, to be kept by row, then
 *  column, the last of two at one place, without those that show nothing.
 *  Its arrays, as long as a sheet's XML could have cells, are used again
 *  for each of a workbook's sheets, whose own are made as long as theirs */
class SheetStore {
  private rows = new Int32Array(0);
  private cols = new Uint16Array(0);
  private types = new Uint8Array(0);
  private values = new Float64Array(0);
  private styles = new Uint16Array(0);
  /** The text SheetJS gives, of cells it read, which are in order */
  private shown = new Map<number, string>();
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

  constructor(private readonly formats: CellFormat[], private readonly strings: string[]) {
    const { types, values, styles, cols } = this;
    this.none = { rowNumbers: new Int32Array(0), cellStart: new Int32Array(1), cols, cells: { types, values, styles, strings, formats } };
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
    }
    if (this.shown.size) this.shown = new Map();
    this.n = 0;
    this.most = most;
    this.last = -1;
    this.inOrder = true;
    this.full = false;
  }

  add(row: number, col: number, type: number, value: number, text: string | undefined, style: number, shown?: string): void {
    const at = row * (MAX_XLSX_COL + 1) + col;
    const past = at > this.last;
    if (past) this.last = at;
    else this.inOrder = false;
    const ofText = type === CELL.string || type === CELL.error;
    const string = ofText ? text ?? this.strings[value] : undefined;
    const blank = shown === undefined ? this.formats[style].isBlank(type, value, string) : !shown.trim();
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
    if (ofText && text !== undefined && !blank) value = this.strings.push(text) - 1;
    this.values[n] = value;
    this.styles[n] = style;
    if (shown !== undefined) this.shown.set(n, shown);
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
      cells: { types: this.types.slice(0, n), values: this.values.slice(0, n), styles: this.styles.slice(0, n), strings: this.strings, formats: this.formats, ...(this.shown.size ? { shown: this.shown } : {}) },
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
  // A workbook is a zip archive, without which SheetJS would read text as
  // a sheet of its own
  if (!(data[0] === 0x50 && data[1] === 0x4b)) throw new Error('It isn\'t an .xlsx workbook.');
  const book = openWorkbook(data, MAX_VALUE_XLSX_INFLATED);
  if (!book) return otherWorkbook(data);
  const { formats, placeOf } = formatPlaces(book.date1904);
  const styles = Uint16Array.from(book.formats, placeOf);
  const store = new SheetStore(formats, book.strings);
  return readSheets(store, book.sheets.map(sheet => ({
    name: sheet.name,
    read(most, again) {
      const cells = sheet.cells(again);
      store.start(cells.most, most, again);
      while (cells.next()) store.add(cells.row, cells.col, cells.type, cells.value, cells.text, cells.style < 0 ? 0 : styles[cells.style]);
    },
  })));
}

/** The number formats given to `placeOf`, each once, the first General */
function formatPlaces(date1904: boolean): { formats: CellFormat[]; placeOf: (code: string) => number } {
  const formats: CellFormat[] = [];
  const places = new Map<string, number>();
  const placeOf = (code: string) => {
    let place = places.get(code);
    // As many as a cell's place among them can be, more than Excel's most
    if (place === undefined) places.set(code, place = formats.length > 0xffff ? 0 : formats.push(new CellFormat(code, date1904)) - 1);
    return place;
  };
  placeOf('General');
  return { formats, placeOf };
}

/** Sheets read in order, to MAX_VALUE_WORKBOOK_CELLS cells in all, each by
 *  its `read` to `store`, which keeps as many cells as it's given */
function readSheets(store: SheetStore, sheets: { name: string; read: (most: number, again: boolean) => void }[]): ValueWorkbook {
  const read: ValueSheetIndex[] = [];
  let left = MAX_VALUE_WORKBOOK_CELLS;
  for (const { name, read: readSheet } of sheets) {
    readSheet(left, false);
    // One with more, not in order, may have one of its first past those kept
    if (store.full && !store.inOrder) readSheet(Infinity, true);
    const sheet = store.sheet(name, left);
    read.push(sheet);
    if (store.full) return { sheets: read, truncated: true };
    left -= sheet.cols.length;
  }
  return { sheets: read, truncated: false };
}

/** A workbook with no XML for our reader, as an .xlsb or .ods file named
 *  .xlsx, as SheetJS reads it, within an embed's limits, as it reads it all
 *  first; or SheetJS's reason it's no workbook */
function otherWorkbook(data: Uint8Array): ValueWorkbook {
  const book = readWorkbook(data, { cellNF: true, cellDates: false, dense: true });
  const { formats, placeOf } = formatPlaces(false);
  const store = new SheetStore(formats, []);
  return readSheets(store, book.SheetNames.map(name => ({
    name,
    read(most) {
      const rows = (book.Sheets[name] as { '!data'?: (XLSX.CellObject | undefined)[][] } | undefined)?.['!data'] ?? [];
      let size = 0;
      for (const r in rows) size += rows[r].length;
      store.start(size, most);
      // Its rows that are there, as one far down leaves the rest holes
      for (const r in rows) {
        for (const c in rows[r]) {
          const cell = rows[r][c];
          if (!cell || cell.t === 'z' || cell.v === undefined && cell.w === undefined || Number(r) > MAX_XLSX_ROW || Number(c) > MAX_XLSX_COL) continue;
          const text = cell.t === 'e' ? shownText(cell) : typeof cell.v === 'string' ? cell.v : undefined;
          const type = cell.t === 'e' ? CELL.error : text !== undefined ? CELL.string : typeof cell.v === 'boolean' ? CELL.boolean : CELL.number;
          store.add(Number(r), Number(c), type, Number(cell.v), text, placeOf(typeof cell.z === 'string' ? cell.z : 'General'), shownText(cell));
        }
      }
    },
  })));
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

/** A number's display options, as values set them: digits after the
 *  point, and the characters of the decimal mark and of the groups */
export interface ExcelTextOptions { digits?: number; decimalMark?: string; grouping?: string }

/**
 * A number, `raw`, in the number format `format`, as Excel shows it,
 * with `options`: the format's own digits, or `options.digits`, written
 * by SheetJS's formatter, which reads Excel's format language, from a
 * format whose digits after the point are rewritten to them, as 0.0% to
 * 0.00% for 2, so its literal text, signs, fractions and padding are the
 * format's own. Before it's written, the number is rounded half up on its
 * decimal digits, in the units the format shows (times 100 for a %, a
 * thousandth for each comma after its last digit), as Excel rounds, where
 * the formatter rounds the binary number, so 0.145 in 0% is 15%, not
 * 14%. The decimal mark and grouping, where set, take the place of the
 * number's own . and , and not the literal text's, which is masked while
 * they're swapped. Undefined where digits are asked of a fraction, as
 * # ?/?, which can't show them. A section with no 0 or # place, as an
 * accounting zero's "-", shows as it is, with any digits. General shows as SheetJS writes it, but with
 * digits, as 0 with that many after the point.
 */
export function excelText(raw: number, format: string | undefined, options: ExcelTextOptions = {}): string | undefined {
  const sections = formatSections(format && format.trim() ? format : 'General');
  // The section Excel picks by the cell's value, before any rounding, alone,
  // without its condition, so SheetJS doesn't pick another for the number
  // rounded, as -0.004 in 0.00;(0.00) is (0.00), not 0.00
  const index = activeSectionIndex(sections, raw);
  let section = sections[index].filter(token => !(token.type === 'other' && /^\[[<>=]/.test(token.text)));
  // A negative number in a section of its own shows without its minus,
  // which the section writes as it wants, as (2.50)
  const conditional = sections.some(tokens => tokens.some(token => token.type === 'other' && /^\[[<>=]/.test(token.text)));
  let value = index === 1 && !conditional && raw < 0 ? -raw : raw;
  const fraction = section.some(token => token.type === 'other' && token.text === '/');
  if (options.digits !== undefined && fraction) return undefined;
  // General with digits as 0 with that many after the point, in place of
  // the General, so text around it stays
  if (section.some(token => token.type === 'general') && options.digits !== undefined) {
    section = section.flatMap(token => token.type === 'general' ? withDecimals([{ type: 'place', text: '0', value: '0' }], options.digits!) : [token]);
  }
  // Shows digits where it has a 0 or #, or a ? and isn't the zero's, as an
  // accounting zero's "-"?? is, whose ? places pad its dash
  const showsDigits = section.some(token => token.type === 'place' && (token.text !== '?' || index !== 2));
  const scientific = section.some(token => token.type === 'exponent');
  const digits = fraction || !showsDigits ? undefined : options.digits ?? decimalsOf(section);
  if (digits !== undefined && options.digits !== undefined) section = withDecimals(section, digits);
  // Rounded half up on its decimal digits in the units shown: times 100 for
  // a %, a thousandth for each comma after its last place, or a scientific
  // number's mantissa, as Excel rounds, where SheetJS rounds the binary number
  let fixed: string | undefined;
  let scaled: { mantissa: string; exponent: number } | undefined;
  if (digits !== undefined && scientific && value === 0) {
    // As many zeros before the point as the section's 0 places, as 00.0E+0
    // shows zero as 00.0E+0
    const zeros = Math.max(1, section.slice(0, section.findIndex(token => token.type === 'point' || token.type === 'exponent')).filter(token => token.type === 'place' && token.text === '0').length);
    scaled = { mantissa: '0'.repeat(zeros) + (digits > 0 ? '.' + '0'.repeat(digits) : ''), exponent: 0 };
  } else if (digits !== undefined && value !== 0) {
    if (scientific) {
      // The exponent as Excel picks it: with k places before the point, a
      // multiple of k where they're #, as ##0.0E+0 shows 1.6E+3 as 1.6E+3,
      // or the mantissa's k digits where they're 0, as 00.0E+0 shows 15.7E+2
      const places = Math.max(1, integerPlaces(section));
      const engineering = section.some(token => token.type === 'place' && token.text !== '0' && section.indexOf(token) < section.findIndex(t => t.type === 'point' || t.type === 'exponent'));
      const step = engineering ? places : 1;
      const exponentOf = (magnitude: number) => engineering ? Math.floor(magnitude / step) * step : magnitude - (places - 1);
      // In the units shown, as 0.00E+00% shows 0.1234 as 1.23E+01%
      const scale = scaleOf(section);
      const shown = value * scale;
      let shift = exponentOf(Math.floor(Math.log10(Math.abs(shown))));
      let mantissa = roundedDecimal(Number((shown / 10 ** shift).toPrecision(15)).toString(), digits);
      if (Math.abs(Number(mantissa)) >= 10 ** (engineering ? step : places)) {
        shift += step;
        mantissa = roundedDecimal(Number((shown / 10 ** shift).toPrecision(15)).toString(), digits);
      }
      value = Number(mantissa + 'e' + shift) / scale;
      scaled = { mantissa: mantissa.replace(/^-/, ''), exponent: shift };
    } else {
      const scale = scaleOf(section);
      fixed = roundedDecimal(Number((value * scale).toPrecision(15)).toString(), digits);
      value = Number(fixed) / scale;
    }
  }
  // The literal text, as private-use characters, so the number in what
  // SheetJS writes is told from it
  const literals: string[] = [];
  const masked = section.map(token => {
    if (token.type !== 'literal') return token.text;
    literals.push(token.value);
    return '"' + String.fromCharCode(0xE000 + literals.length - 1) + '"';
  }).join('');
  let out: string;
  try {
    out = SSF().format(masked || 'General', value);
  } catch {
    return undefined;
  }
  // The number's digits from the decimal rounded where it has more than 15
  // significant digits, which a binary number can't hold: digit for digit
  // where SheetJS wrote as many, so its groups stay, as 123 456.789000000000000
  // in # ##0.00; and the run SheetJS writes with JavaScript's exponent past
  // its range, as 1e-8.00000000, in place
  if (fixed !== undefined) {
    const digitsText = fixed.startsWith('-') ? fixed.slice(1) : fixed;
    const span = numberSpan(section).exec(out);
    if (/\de,?[+-]?\d/.test(out)) {
      out = out.replace(/\d[\d.,]*(?:e,?[+-]?\d+(?:\.\d*)?)?|\.\d+/, run => digitsText.replace(/^(\d+)/, integer => run.includes(',') ? grouped(integer, ',') : integer));
    } else if (span && significantDigits(fixed) > 15) {
      const want = digitsText.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
      const have = span[0].replace(/\D/g, '');
      const from = have.length - want.length;
      if (from >= 0 && /^0*$/.test(have.slice(0, from))) {
        let next = 0;
        const text = span[0].replace(/\d/g, digit => next++ < from ? digit : want[next - 1 - from]);
        out = out.slice(0, span.index) + text + out.slice(span.index + span[0].length);
      }
    }
  }
  // A scientific number's mantissa and exponent as rounded here, as SheetJS
  // writes some mantissas with other digits, as 0E+00 as 1.2E+03, and
  // ##0.00E+0 as 1.24E+4, not 12.35E+3
  if (scaled) {
    const at = section.findIndex(token => token.type === 'exponent');
    let places = 0;
    for (let next = at + 1; next < section.length && section[next].type === 'place'; next++) places++;
    const marker = section[at].text;
    const exponent = (scaled.exponent < 0 ? '-' : marker[1] === '+' ? '+' : '') + String(Math.abs(scaled.exponent)).padStart(places, '0');
    out = out.replace(/\d[\d.,]*[Ee][+-]?\d+/, scaled.mantissa + marker[0] + exponent);
  }
  // No 0 before the point where the format shows none, as #.00 and ?.00
  // show .15, which SheetJS writes as 0.15 for ? and -0.15 for a negative
  if (!scientific && lacksIntegerZero(section) && Math.abs(value) < 1) out = out.replace(/(^|\D)0(?=\.)/, (_match, before: string) => before);
  // The number's decimal mark and grouping, where they're set: its digits,
  // with the points, commas and single blanks between them, which the
  // literal text, masked, can't be part of
  // A fraction's whole number grouped, as it has no mark, with its fraction
  // shown or not, as 12345 in # ?/? is
  if (fraction && options.grouping !== undefined) {
    // Its first digits, unless they're a numerator, as 1/2's
    const whole = /\d[\d,]*/.exec(out);
    if (whole && !/^ *\//.test(out.slice(whole.index + whole[0].length))) out = out.slice(0, whole.index) + grouped(whole[0].replace(/,/g, ''), options.grouping) + out.slice(whole.index + whole[0].length);
  }
  if (!fraction && (options.decimalMark !== undefined || options.grouping !== undefined)) {
    const span = numberSpan(section).exec(out);
    if (span) {
      const point = span[0].lastIndexOf('.');
      const integer = point < 0 ? span[0] : span[0].slice(0, point);
      const fraction = point < 0 ? '' : span[0].slice(point + 1);
      // A format's own groups, where grouping isn't set: its blanks, or its
      // commas, as a period where the mark is a comma, as 1.234,50
      const own = integer.includes(',') ? (options.decimalMark === ',' ? '.' : ',') : integer.includes(' ') ? ' ' : '';
      const group = options.grouping ?? own;
      const mark = options.decimalMark ?? '.';
      if (fraction && group && group === mark) return undefined;
      const text = grouped(integer.replace(/[, ]/g, ''), group) + (point < 0 ? '' : mark + fraction);
      out = out.slice(0, span.index) + text + out.slice(span.index + span[0].length);
    }
  }
  return out.replace(/[\uE000-\uF8FF]/g, c => literals[c.charCodeAt(0) - 0xE000] ?? c).trim();
}

/** How many significant digits a decimal's text has */
function significantDigits(text: string): number {
  return text.replace(/[^\d]/g, '').replace(/^0+/, '').length;
}

/** A number in SheetJS's text, for a section: digits with the points and
 *  commas between them, or a point and digits, as .15, and single blanks
 *  between digits where the section groups digits with them, as # ##0.00
 *  does, and not a mixed fraction's, as # ?/? writes 2 3/4 */
function numberSpan(tokens: FormatToken[]): RegExp {
  const end = tokens.findIndex(token => token.type === 'point' || token.type === 'exponent');
  const integer = end < 0 ? tokens : tokens.slice(0, end);
  const blankGroups = integer.some((token, at) => token.type === 'other' && token.text === ' '
    && integer.slice(0, at).some(t => t.type === 'place') && integer.slice(at + 1).some(t => t.type === 'place'))
    && !tokens.some(token => token.type === 'other' && token.text === '/');
  return blankGroups ? /\d(?:[\d.,]| (?=\d))*|\.\d+/ : /\d[\d.,]*|\.\d+/;
}

/** Digits in groups of three, joined by `mark` */
function grouped(integer: string, mark: string): string {
  if (!mark) return integer;
  const head = integer.length % 3 || 3;
  const groups = [integer.slice(0, head)];
  for (let at = head; at < integer.length; at += 3) groups.push(integer.slice(at, at + 3));
  return groups.join(mark);
}

/** How many digit places a section has before its point or exponent */
function integerPlaces(tokens: FormatToken[]): number {
  let count = 0;
  for (const token of tokens) {
    if (token.type === 'point' || token.type === 'exponent') break;
    if (token.type === 'place') count++;
  }
  return count;
}

const SSF = (): { format: (format: string, value: number) => string } => XLSX.SSF as unknown as { format: (format: string, value: number) => string };

/** A number format's token: a literal (quoted or escaped) with its text, a
 *  digit's place (0, # or ?), the decimal point, a comma, a percent sign,
 *  an exponent (E+), General, or anything else, as a bracket, a width or
 *  fill code, a sign or a blank, as written */
type FormatToken = { type: 'literal' | 'place' | 'point' | 'comma' | 'percent' | 'exponent' | 'general' | 'other'; text: string; value: string };

/** A format's sections, split at its semicolons, each as tokens */
function formatSections(format: string): FormatToken[][] {
  const sections: FormatToken[][] = [];
  let tokens: FormatToken[] = [];
  for (const token of formatTokens(format, true)) {
    if (token.type === 'other' && token.text === ';') { sections.push(tokens); tokens = []; } else tokens.push(token);
  }
  sections.push(tokens);
  return sections;
}

function formatTokens(format: string, semicolons = false): FormatToken[] {
  const tokens: FormatToken[] = [];
  for (let at = 0; at < format.length; at++) {
    const c = format[at];
    const push = (type: FormatToken['type'], text: string, value = text) => { tokens.push({ type, text, value }); at += text.length - 1; };
    if (c === '"') {
      const close = format.indexOf('"', at + 1);
      const end = close < 0 ? format.length : close + 1;
      push('literal', format.slice(at, end), format.slice(at + 1, close < 0 ? format.length : close));
    } else if (c === '\\') push('literal', format.slice(at, at + 2), format[at + 1] ?? '');
    else if (c === '[') { const close = format.indexOf(']', at); push('other', format.slice(at, close < 0 ? format.length : close + 1)); }
    else if (c === '_' || c === '*') push('other', format.slice(at, at + 2));
    else if (c === '0' || c === '#' || c === '?') push('place', c);
    else if (c === '.') push('point', c);
    else if (c === ',') push('comma', c);
    else if (c === '%') push('percent', c);
    else if ((c === 'E' || c === 'e') && (format[at + 1] === '+' || format[at + 1] === '-')) push('exponent', format.slice(at, at + 2));
    else if (/^general/i.test(format.slice(at, at + 7))) push('general', format.slice(at, at + 7));
    else if (c === ';' && !semicolons) push('other', c);
    else push('other', c);
  }
  return tokens;
}

/** The index of the section of `sections` that shows `raw`, as Excel
 *  picks it: the first for a positive number, the second for a negative
 *  one, the third for zero, where there are, or one a condition, as [<5],
 *  picks */
function activeSectionIndex(sections: FormatToken[][], raw: number): number {
  // By its sign, unless a section has a condition, as two sections the same
  // can't be told apart by their text
  if (!sections.some(tokens => tokens.some(token => token.type === 'other' && /^\[[<>=]/.test(token.text)))) {
    if (raw > 0 || Number.isNaN(raw)) return 0;
    if (raw < 0) return sections.length >= 2 ? 1 : 0;
    return sections.length >= 3 ? 2 : 0;
  }
  const text = sections.map(tokens => tokens.map(token => token.text).join('')).join(';');
  const chosen = selectExcelFormatSection(text, raw);
  const index = sections.findIndex(tokens => tokens.map(token => token.text).join('') === chosen);
  return index < 0 ? 0 : index;
}

/** Whether a section shows no 0 before its point, as #.00, ?.00 and .00 */
function lacksIntegerZero(tokens: FormatToken[]): boolean {
  const point = tokens.findIndex(token => token.type === 'point');
  return point >= 0 && !tokens.slice(0, point).some(token => token.type === 'place' && token.text === '0');
}

/** The digits a section shows after its point, of its mantissa where it's
 *  scientific */
function decimalsOf(tokens: FormatToken[]): number {
  const point = tokens.findIndex(token => token.type === 'point');
  if (point < 0 || tokens.slice(0, point).some(token => token.type === 'exponent')) return 0;
  let count = 0;
  for (let at = point + 1; at < tokens.length && tokens[at].type === 'place'; at++) count++;
  return count;
}

/** `tokens` with `digits` zeros after the point, which is added after the
 *  last digit's place before any exponent where there's none, or taken out
 *  for 0 */
function withDecimals(tokens: FormatToken[], digits: number): FormatToken[] {
  const zeros: FormatToken[] = digits > 0 ? [{ type: 'point', text: '.', value: '.' }, ...Array.from({ length: digits }, (): FormatToken => ({ type: 'place', text: '0', value: '0' }))] : [];
  const exponent = tokens.findIndex(token => token.type === 'exponent');
  const mantissaEnd = exponent < 0 ? tokens.length : exponent;
  const point = tokens.findIndex((token, at) => token.type === 'point' && at < mantissaEnd);
  if (point >= 0) {
    let end = point + 1;
    while (end < tokens.length && tokens[end].type === 'place') end++;
    // A 0 before the point where none is left, as .00 to 0 digits is 0
    const lead: FormatToken[] = digits > 0 || tokens.slice(0, point).some(token => token.type === 'place') ? [] : [{ type: 'place', text: '0', value: '0' }];
    return [...tokens.slice(0, point), ...lead, ...zeros, ...tokens.slice(end)];
  }
  let last = -1;
  for (let at = 0; at < mantissaEnd; at++) if (tokens[at].type === 'place') last = at;
  return [...tokens.slice(0, last + 1), ...zeros, ...tokens.slice(last + 1)];
}

/** What a section multiplies a number by to show it: 100 for each percent
 *  sign, and a thousandth for each comma after its last digit's place */
function scaleOf(tokens: FormatToken[]): number {
  let scale = 1;
  let last = -1;
  tokens.forEach((token, at) => { if (token.type === 'place') last = at; });
  tokens.forEach((token, at) => {
    if (token.type === 'percent') scale *= 100;
    else if (token.type === 'comma' && at > last) scale /= 1000;
  });
  return scale;
}

/** A decimal's text, rounded half up, away from zero, to `digits` after
 *  its point, or padded with zeros to them, as values.ts's roundedNumber
 *  rounds */
function roundedDecimal(text: string, digits: number): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return text;
  const [, sign, integerPart, fractionPart = '', exponentPart = '0'] = match;
  const exponent = Number(exponentPart);
  if (Math.abs(exponent) > 400) return text;
  let all = integerPart + fractionPart;
  let point = integerPart.length + exponent;
  if (point < 0) { all = '0'.repeat(-point) + all; point = 0; }
  if (point > all.length) all = all.padEnd(point, '0');
  const integer = all.slice(0, point) || '0';
  const fraction = all.slice(point);
  if (fraction.length <= digits) return sign + integer + (digits > 0 ? '.' + fraction.padEnd(digits, '0') : '');
  const up = fraction.charCodeAt(digits) >= 53;
  const kept = (BigInt(integer + fraction.slice(0, digits)) + (up ? 1n : 0n)).toString().padStart(integer.length + digits, '0');
  return sign + (kept.slice(0, kept.length - digits) || '0') + (digits > 0 ? '.' + kept.slice(kept.length - digits) : '');
}

/** The most cells of a workbook read as values, all its sheets together */
export const MAX_VALUE_WORKBOOK_CELLS = 1_000_000;
