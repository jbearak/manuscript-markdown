// A workbook's sheets, number formats, strings and cells, read from its
// parts, adapted from Table Viewer
// (https://github.com/jbearak/table-viewer, GPL-3.0), src/parse-xlsx.ts and
// src/xlsx-rich-text.ts. A cell reads as SheetJS reads it, but where
// SheetJS misreads valid XML (see xlsx-workbook.test.ts, which compares the
// two and lists where they differ). What a cell's number shows as is left
// to its caller, which has its format.
import { releaseBytes } from './release-bytes';
import { XlsxPackage } from './xlsx-package';
import { XmlCursor, xstring } from './xlsx-xml';

/** The last row and column, from 0, an .xlsx sheet can have: 1048576, XFD */
export const MAX_XLSX_ROW = 1048575, MAX_XLSX_COL = 16383;

export interface XlsxSheet {
  name: string;
  /** Its cells, its part inflated as this is called, and not kept once
   *  they're read; `again`, right after, to read them from the first */
  cells: (again?: boolean) => SheetCells;
}

export interface XlsxWorkbook {
  /** In the workbook's order, hidden ones too; a chart's sheet has no cells */
  sheets: XlsxSheet[];
  /** The shared strings, which cells give by their place (see SheetCells) */
  strings: string[];
  /** Each cell style's number format, by a cell's `style` */
  formats: string[];
  /** Each cell style's font (see FONT), and the runs of each shared string
   *  that has them, by its place (see SheetCells' `runs`): of a workbook
   *  opened for its fonts, else none */
  fonts: number[];
  runs: Map<number, number[]>;
  /** Whether its dates count from 1904, not 1900 */
  date1904: boolean;
  /** The names it defines, in its order, read each time it's called */
  names: () => DefinedName[];
}

/** A defined name, what it stands for, as a range's reference, and the
 *  place of the one sheet it's for, or undefined where it's the workbook's */
export interface DefinedName { name: string; ref: string; sheet?: number }

/** Merged cells: their first and last rows and columns, from 0 */
export interface CellRange { r0: number; c0: number; r1: number; c1: number }

/** What a font is, a bit each. A string's run without properties of its own
 *  has its cell's font (`cell`); one with them has only those */
export const FONT = { bold: 1, italic: 2, underline: 4, strikethrough: 8, superscript: 16, subscript: 32, cell: 64 } as const;

const NO_BYTES = Buffer.alloc(0);
const WORKBOOK_TYPE = /(?:sheet|template|addin)(?:\.macroEnabled)?\.main\+xml$/i;
const STRINGS_TYPE = /sharedStrings\+xml$/i;
const STYLES_TYPE = /spreadsheetml\.styles\+xml$/i;

/** The workbook in a zip archive, its parts inflated to at most `most`
 *  bytes in all; undefined of an archive with no workbook in XML, as an
 *  .xlsb's is, or an .ods file's. Its fonts are read only if `withFonts` */
export function openWorkbook(data: Uint8Array, most: number, withFonts = false): XlsxWorkbook | undefined {
  const pack = new XlsxPackage(data, most);
  const types = partTypes(pack);
  const partOf = (type: RegExp) => [...types].find(([name, is]) => type.test(is) && pack.has(name))?.[0];
  const part = partOf(WORKBOOK_TYPE)
    ?? (pack.has('xl/workbook.xml') ? 'xl/workbook.xml' : undefined)
    ?? relatedPart(pack.relationships(''), 'officeDocument');
  const xml = part !== undefined && !part.endsWith('.bin') ? pack.read(part) : undefined;
  if (!xml) return undefined;
  const cursor = new XmlCursor(xml);
  const listed: { name: string; id: string }[] = [];
  let date1904 = false;
  while (cursor.next()) {
    if (cursor.closing) continue;
    if (cursor.is('workbookPr')) {
      // Not where it has none, as Excel's own x15:workbookPr, after it
      const from1904 = cursor.attribute('date1904');
      if (from1904 !== undefined) date1904 = isTrue(from1904);
    } else if (cursor.is('sheet')) {
      let name = '', id = '';
      while (cursor.nextAttribute()) {
        if (cursor.attributeIs('name')) name = xstring(cursor.value());
        else if (cursor.attributeIs('id', true)) id = cursor.value();
      }
      listed.push({ name, id });
    }
  }
  const related = pack.relationships(part!);
  const stringsPart = partOf(STRINGS_TYPE) ?? relatedPart(related, 'sharedStrings');
  const stylesPart = partOf(STYLES_TYPE) ?? relatedPart(related, 'styles');
  const runs = new Map<number, number[]>();
  const strings = stringsPart === undefined ? [] : sharedStrings(pack.read(stringsPart), withFonts ? runs : undefined);
  // As many as the workbook lists, as a reader may add cells' own past them
  const shared = strings.length;
  const { formats, fonts } = cellStyles(stylesPart === undefined ? undefined : pack.read(stylesPart), withFonts);
  const sheets = listed.map(({ name, id }, i): XlsxSheet => {
    const relationship = related.get(id);
    // By its place where it names no part, as SheetJS reads it
    const target = relationship?.target ?? 'xl/worksheets/sheet' + (i + 1) + '.xml';
    const isSheet = !relationship?.type || /\/worksheet$/.test(relationship.type);
    return { name, cells: again => new SheetCells((isSheet && pack.read(target, again)) || NO_BYTES, shared, formats.length, date1904, withFonts) };
  });
  return { sheets, strings, formats, fonts, runs, date1904, names: () => definedNames(xml) };
}

function definedNames(xml: Buffer): DefinedName[] {
  const names: DefinedName[] = [];
  const cursor = new XmlCursor(xml);
  while (cursor.next()) {
    if (cursor.closing || !cursor.is('definedName')) continue;
    let name = '', sheet: number | undefined;
    while (cursor.nextAttribute()) {
      if (cursor.attributeIs('name')) name = xstring(cursor.value());
      else if (cursor.attributeIs('localSheetId')) sheet = cursor.number();
    }
    cursor.readText();
    names.push({ name, ref: cursor.value(), ...(sheet === undefined ? {} : { sheet }) });
  }
  return names;
}

/** Each part [Content_Types].xml gives a type of its own, with it */
function partTypes(pack: XlsxPackage): Map<string, string> {
  const types = new Map<string, string>();
  const xml = pack.read('[Content_Types].xml');
  if (!xml) return types;
  const cursor = new XmlCursor(xml);
  while (cursor.next()) {
    if (cursor.closing || !cursor.is('Override')) continue;
    let name = '', type = '';
    while (cursor.nextAttribute()) {
      if (cursor.attributeIs('PartName')) name = cursor.value();
      else if (cursor.attributeIs('ContentType')) type = cursor.value();
    }
    // Without its leading /, as relationships' targets are
    name = name.replace(/^\//, '');
    if (!types.has(name)) types.set(name, type);
  }
  return types;
}

/** The part of a relationship whose type ends in `type`, in transitional or
 *  strict OOXML */
const relatedPart = (related: ReturnType<XlsxPackage['relationships']>, type: string) => [...related.values()].find(is => is.type.endsWith('/' + type))?.target;

const isTrue = (value: string | undefined) => value === '1' || value === 'true';

/** The number formats Excel has without their being in the workbook, by
 *  their ids, as SheetJS writes them for the US: those it lists, and those
 *  it takes others for */
const BUILTIN_FORMATS = new Map<number, string>([
  [0, 'General'], [1, '0'], [2, '0.00'], [3, '#,##0'], [4, '#,##0.00'],
  [5, '"$"#,##0_);\\("$"#,##0\\)'], [6, '"$"#,##0_);[Red]\\("$"#,##0\\)'], [7, '"$"#,##0.00_);\\("$"#,##0.00\\)'], [8, '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'],
  [9, '0%'], [10, '0.00%'], [11, '0.00E+00'], [12, '# ?/?'], [13, '# ??/??'],
  [14, 'm/d/yy'], [15, 'd-mmm-yy'], [16, 'd-mmm'], [17, 'mmm-yy'], [18, 'h:mm AM/PM'], [19, 'h:mm:ss AM/PM'], [20, 'h:mm'], [21, 'h:mm:ss'], [22, 'm/d/yy h:mm'],
  [27, 'm/d/yy'], [28, 'm/d/yy'], [29, 'm/d/yy'], [30, 'm/d/yy'], [31, 'm/d/yy'], [32, 'h:mm:ss'], [33, 'h:mm:ss'], [34, 'h:mm:ss'], [35, 'h:mm:ss'], [36, 'm/d/yy'],
  [37, '#,##0 ;(#,##0)'], [38, '#,##0 ;[Red](#,##0)'], [39, '#,##0.00;(#,##0.00)'], [40, '#,##0.00;[Red](#,##0.00)'],
  [41, '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)'], [42, '_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"_);_(@_)'],
  [43, '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)'], [44, '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)'],
  [45, 'mm:ss'], [46, '[h]:mm:ss'], [47, 'mmss.0'], [48, '##0.0E+0'], [49, '@'],
  [50, 'm/d/yy'], [51, 'm/d/yy'], [52, 'm/d/yy'], [53, 'm/d/yy'], [54, 'm/d/yy'], [55, 'm/d/yy'], [56, '"上午/下午 "hh"時"mm"分"ss"秒 "'], [57, 'm/d/yy'], [58, 'm/d/yy'],
  [59, '0'], [60, '0.00'], [61, '#,##0'], [62, '#,##0.00'],
  [63, '"$"#,##0_);\\("$"#,##0\\)'], [64, '"$"#,##0_);[Red]\\("$"#,##0\\)'], [65, '"$"#,##0.00_);\\("$"#,##0.00\\)'], [66, '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'],
  [67, '0%'], [68, '0.00%'], [69, '# ?/?'], [70, '# ??/??'], [71, 'm/d/yy'], [72, 'm/d/yy'], [73, 'd-mmm-yy'], [74, 'd-mmm'], [75, 'mmm-yy'],
  [76, 'h:mm'], [77, 'h:mm:ss'], [78, 'm/d/yy h:mm'], [79, 'mm:ss'], [80, '[h]:mm:ss'], [81, 'mmss.0'],
]);

/** The most characters of a number format that's read as it is: Excel takes
 *  255, some of which its files write as two. The text of one of a megabyte
 *  would be in every cell in it. It's General, as Table Viewer has it */
const MAX_FORMAT = 1000;

/** Each cell style's number format, General where it names none there is,
 *  and, if `withFonts`, its font */
function cellStyles(xml: Buffer | undefined, withFonts: boolean): { formats: string[]; fonts: number[] } {
  const formats: string[] = [], fonts: number[] = [];
  if (!xml) return { formats, fonts };
  const listed: number[] = [];
  let inFonts = false;
  const own = new Map<number, string>();
  const cursor = new XmlCursor(xml);
  let inCells = false;
  while (cursor.next()) {
    if (cursor.is('cellXfs')) inCells = !cursor.closing && !cursor.empty;
    else if (cursor.is('fonts')) inFonts = !cursor.closing && !cursor.empty;
    else if (cursor.closing) continue;
    else if (cursor.is('numFmt')) {
      let id = NaN, code: string | undefined;
      while (cursor.nextAttribute()) {
        if (cursor.attributeIs('numFmtId')) id = parseInt(cursor.value(), 10);
        else if (cursor.attributeIs('formatCode')) code = xstring(cursor.value());
      }
      // A format some exports from Google Sheets have, whose . isn't a
      // decimal point, as SheetJS reads it. 0 is General whatever it's given
      if (id > 0 && code !== undefined && !inCells) own.set(id, code === 'd.m' ? 'd\\.m' : code.length > MAX_FORMAT ? 'General' : code);
    } else if (inCells && cursor.is('xf')) {
      let id = 0, font = 0;
      while (cursor.nextAttribute()) {
        if (cursor.attributeIs('numFmtId')) id = parseInt(cursor.value(), 10);
        else if (cursor.attributeIs('fontId')) font = parseInt(cursor.value(), 10);
      }
      formats.push(own.get(id) ?? BUILTIN_FORMATS.get(id) ?? 'General');
      if (withFonts) fonts.push(listed[font] ?? 0);
    } else if (withFonts && inFonts && cursor.is('font')) listed.push(fontOf(cursor, 'font'));
  }
  return { formats, fonts };
}

/** The font (see FONT) whose properties are in `element`, whose start tag
 *  `cursor` is at, to its end tag */
function fontOf(cursor: XmlCursor, element: string): number {
  let font = 0;
  if (cursor.empty) return font;
  const set = (bits: number, on: boolean) => { font = on ? font | bits : font & ~bits; };
  while (cursor.next() && !(cursor.closing && cursor.is(element))) {
    if (cursor.closing) continue;
    const bit = cursor.is('b') ? FONT.bold : cursor.is('i') ? FONT.italic : cursor.is('u') ? FONT.underline : cursor.is('strike') ? FONT.strikethrough : 0;
    if (bit) {
      const value = cursor.attribute('val');
      set(bit, value !== '0' && value !== 'false' && !(bit === FONT.underline && value === 'none'));
    } else if (cursor.is('vertAlign')) {
      const value = cursor.attribute('val');
      set(FONT.superscript, value === 'superscript');
      set(FONT.subscript, value === 'subscript');
    }
  }
  return font;
}

/** The text of each of the shared strings, and, in `runs`, the runs of each
 *  that has them */
function sharedStrings(xml: Buffer | undefined, runs?: Map<number, number[]>): string[] {
  const strings: string[] = [];
  if (!xml) return strings;
  const cursor = new XmlCursor(xml);
  let own: number[] | undefined = runs && [];
  while (cursor.next()) {
    if (cursor.closing || !cursor.is('si')) continue;
    strings.push(stringItem(cursor, 'si', own));
    if (!own?.length) continue;
    runs!.set(strings.length - 1, own);
    own = [];
  }
  return strings;
}

/** The text of a string, plain or in runs, without its phonetic guide, to
 *  the end tag of `element`, whose start tag `cursor` is at; and its runs,
 *  where they give it a font, added to `runs` (see SheetCells' `runs`) */
function stringItem(cursor: XmlCursor, element: string, runs?: number[]): string {
  if (cursor.empty) return '';
  let text = '';
  let font: number = FONT.cell;
  let plain = false, phonetic = false;
  for (let first = true; cursor.next() && !(cursor.closing && cursor.is(element)); first = false) {
    if (cursor.is('rPh')) phonetic = !cursor.closing && !cursor.empty;
    else if (!cursor.closing && cursor.is('t') && !phonetic && !plain) {
      cursor.readText();
      const added = cursor.value();
      text += added;
      plain = first;
      if (!runs || !added) continue;
      if (runs.length && runs[runs.length - 1] === font) runs[runs.length - 2] = text.length;
      else runs.push(text.length, font);
    } else if (runs && !cursor.closing && cursor.is('r')) font = FONT.cell;
    else if (runs && !cursor.closing && cursor.is('rPr')) font = fontOf(cursor, 'rPr');
  }
  const shown = xstring(text);
  if (runs && shown !== text) {
    // Where each run ends in the text as it's shown, unless a character
    // written _xHHHH_, or as two of those, or a CR LF, is in two of them
    let from = 0, joined = '', split = false;
    for (let i = 0; i < runs.length; i += 2) {
      joined += xstring(text.slice(from, runs[i]));
      from = runs[i];
      runs[i] = joined.length;
      split ||= shown.codePointAt(joined.length - 1)! > 0xffff;
    }
    if (split || joined !== shown) runs.length = 0;
  }
  if (runs?.length === 2 && runs[1] === FONT.cell) runs.length = 0;
  return shown;
}

const LETTER_A = 0x41, DOLLAR = 0x24;

/** What a cell holds: a number, a string, a boolean, or an error */
export const CELL = { number: 0x6e, string: 0x73, boolean: 0x62, error: 0x65 } as const;

/**
 * A sheet's cells that hold a value, moved through in the sheet's order,
 * which is by row, then column, but for a sheet out of order, or with a
 * cell given twice. A formula without the value it last gave holds none,
 * and a boolean without one is false, as SheetJS reads them. A cell of a
 * string the workbook hasn't, or at no place a sheet has, isn't given.
 */
export class SheetCells {
  /** The cell's row and column, from 0 */
  row = -1;
  col = -1;
  /** What it holds (see CELL) */
  type: number = CELL.number;
  /** Its number, a boolean's as 1 or 0, or its string's place among the
   *  workbook's, where `text` is undefined */
  value = 0;
  /** Its string, where it has its own, or an error's name, as #N/A */
  text: string | undefined;
  /** The runs of `text`, where they give it a font: each one's end in it,
   *  and then its font (see FONT), in turn */
  runs: number[] | undefined;
  /** Its style's place in the workbook's `formats`, or -1 */
  style = -1;
  /** The most cells there can be, of the shortest, <c t=b>,
   *  which isn't closed */
  readonly most: number;
  private readonly cursor: XmlCursor;
  private inData = false;
  /** Whether the cursor is at a tag that's yet to be read */
  private pending = false;
  /** The last row and cell's place, which one with no reference is after */
  private rowAt = -1;
  private colAt = -1;
  /** Where the reference last read is */
  private refRow = -1;
  private refCol = -1;

  constructor(xml: Buffer, private readonly strings: number, private readonly styles: number, private readonly date1904: boolean, private readonly withFonts = false) {
    this.cursor = new XmlCursor(xml);
    this.most = Math.ceil(xml.length / 7);
  }

  /** To the next cell, false past the last */
  next(): boolean {
    const { cursor } = this;
    while (this.pending || cursor.next()) {
      this.pending = false;
      if (cursor.closing) {
        if (this.inData && cursor.is('sheetData')) break;
      } else if (!this.inData) {
        if (cursor.is('sheetData')) {
          this.inData = true;
          if (cursor.empty) break;
        }
      } else if (cursor.is('c')) {
        if (this.readCell()) return true;
      } else if (cursor.is('row')) {
        this.rowAt++;
        this.colAt = -1;
        while (cursor.nextAttribute()) {
          if (!cursor.attributeIs('r')) continue;
          const row = Math.trunc(cursor.number());
          if (!Number.isNaN(row)) this.rowAt = row - 1;
        }
      }
    }
    return false;
  }

  /** The sheet's merged cells, which come after its cells, once next() has
   *  given the last of those; one whose reference isn't a range is left out */
  merges(): CellRange[] {
    const { cursor } = this;
    const found: CellRange[] = [];
    while (cursor.next()) {
      if (cursor.closing || !cursor.is('mergeCell')) continue;
      const range = cellRange(cursor.attribute('ref') ?? '');
      if (range) found.push(range);
    }
    return found;
  }

  /** Frees the sheet's part, once its cells, and merges, are read, after which
   *  there are none. The strings read from it are copies */
  release(): void {
    releaseBytes(this.cursor.bytes);
  }

  /** Reads the cell whose tag the cursor is at, to its end tag; whether it
   *  holds a value */
  private readCell(): boolean {
    const { cursor } = this;
    this.refRow = this.rowAt;
    this.refCol = this.colAt + 1;
    this.style = -1;
    this.text = this.runs = undefined;
    let type = '';
    while (cursor.nextAttribute()) {
      if (cursor.attributeIs('r')) this.readReference();
      else if (cursor.attributeIs('s')) {
        const style = cursor.number();
        this.style = style >= 0 && style < this.styles ? Math.floor(style) : -1;
      } else if (cursor.attributeIs('t')) type = this.typeOf();
    }
    this.row = this.refRow;
    this.col = this.colAt = this.refCol;
    let held = false;
    if (!cursor.empty) {
      while (cursor.next()) {
        if (cursor.closing) {
          if (cursor.is('c')) break;
        } else if (cursor.is('v')) {
          if (held || type === 'inlineStr') continue;
          cursor.readText();
          held = !cursor.blank && this.readValue(type);
        } else if (cursor.is('is')) {
          const runs: number[] | undefined = this.withFonts ? [] : undefined;
          const text = stringItem(cursor, 'is', runs);
          if (type !== 'inlineStr') continue;
          this.runs = runs?.length ? runs : undefined;
          this.type = CELL.string;
          this.text = text;
          held = true;
        }
        // A cell that isn't closed ends where the next, or its row, does
        if (!cursor.closing && (cursor.is('c') || cursor.is('row')) || cursor.closing && (cursor.is('row') || cursor.is('sheetData'))) {
          this.pending = true;
          break;
        }
      }
    }
    // One of a type that holds no number, with no value, is false or an empty
    // string, which takes the place of a cell given before it
    if (!held && type && type !== 'n' && type !== 's' && type !== 'd') {
      this.type = type === 'b' ? CELL.boolean : CELL.string;
      this.value = 0;
      if (type !== 'b') this.text = '';
      held = true;
    }
    return held && this.row >= 0 && this.row <= MAX_XLSX_ROW && this.col >= 0 && this.col <= MAX_XLSX_COL;
  }

  /** The type in the attribute the cursor is at, as a string of its own,
   *  so none is made for each cell */
  private typeOf(): string {
    const { cursor } = this;
    if (cursor.valueIs('s')) return 's';
    if (cursor.valueIs('n')) return 'n';
    if (cursor.valueIs('str')) return 'str';
    return cursor.value();
  }

  /** Reads the text of the cursor's v, not blank, as a cell's of `type`;
   *  whether it's a value */
  private readValue(type: string): boolean {
    const { cursor } = this;
    switch (type) {
      case '': case 'n':
        this.type = CELL.number;
        this.value = cursor.number();
        return true;
      case 's':
        this.type = CELL.string;
        this.value = Math.trunc(cursor.number());
        return this.value >= 0 && this.value < this.strings;
      case 'b':
        this.type = CELL.boolean;
        this.value = isTrue(cursor.value()) ? 1 : 0;
        return true;
      case 'd':
        this.type = CELL.number;
        this.value = dateSerial(xstring(cursor.value()), this.date1904);
        return true;
      default:
        this.type = type === 'e' ? CELL.error : CELL.string;
        this.text = xstring(cursor.value());
        return true;
    }
  }

  /** Reads the reference in the attribute the cursor is at, as B12, to
   *  refRow and refCol, a row or column it hasn't as -1 */
  private readReference(): void {
    const { cursor } = this;
    if (cursor.asWritten) this.readReferenceIn(cursor.bytes, cursor.valueStart, cursor.valueEnd);
    else this.readReferenceIn(Buffer.from(cursor.value()));
  }

  private readReferenceIn(bytes: Buffer, from = 0, to = bytes.length): void {
    let row = 0, col = 0;
    for (let i = from; i < to; i++) {
      const c = bytes[i];
      const letter = (c & ~0x20) - LETTER_A;
      if (letter >= 0 && letter < 26 && row === 0) col = Math.min(col * 26 + letter + 1, MAX_XLSX_COL + 2);
      else if (c >= 0x30 && c <= 0x39) row = Math.min(row * 10 + c - 0x30, MAX_XLSX_ROW + 2);
      else if (c !== DOLLAR) {
        row = col = 0;
        break;
      }
    }
    this.refRow = row - 1;
    this.refCol = col - 1;
  }
}

/** The cells a reference names, as B2, $A$1:B2 or b2:a1, from the first row
 *  and column to the last, which may be past a sheet's; undefined of text
 *  that isn't one */
export function cellRange(reference: string): CellRange | undefined {
  const match = /^\$?([a-z]+)\$?(\d+)(?::\$?([a-z]+)\$?(\d+))?$/i.exec(reference);
  if (!match) return undefined;
  const column = (letters: string) => {
    let c = 0;
    for (let i = 0; i < letters.length && c <= MAX_XLSX_COL; i++) c = c * 26 + (letters.charCodeAt(i) & ~0x20) - LETTER_A + 1;
    return c - 1;
  };
  const [, fromLetters, fromRow, toLetters = fromLetters, toRow = fromRow] = match;
  const c = column(fromLetters), d = column(toLetters), r = Number(fromRow) - 1, s = Number(toRow) - 1;
  return { r0: Math.min(r, s), c0: Math.min(c, d), r1: Math.max(r, s), c1: Math.max(c, d) };
}

/** A date in ISO 8601, as a cell of type d has it, as the number of days
 *  Excel gives it, as SheetJS reads it: a time alone on day 0, and a date
 *  before March 1900 a day less, for Excel's February 29 of that year */
function dateSerial(text: string, date1904: boolean): number {
  const time = /^(\d+):(\d+)(:\d+)?(\.\d+)?$/.exec(text);
  const date = /^(\d+)-(\d+)-(\d+)(?:[T ](\d+):(\d+)(:\d+)?(\.\d+)?)?$/.exec(text);
  const ms = (fraction: string | undefined) => (fraction ? parseInt((fraction + '000').slice(1, 4), 10) : 0);
  const seconds = (part: string | undefined) => (part ? parseInt(part.slice(1), 10) : 0);
  let at: number;
  if (time) at = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)) + ((Number(time[1]) * 60 + Number(time[2])) * 60 + seconds(time[3])) * 1000 + ms(time[4]);
  else if (date) at = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]), Number(date[4] ?? 0), Number(date[5] ?? 0), seconds(date[6]), ms(date[7]));
  else at = new Date(text).getTime();
  const days = (at - Date.UTC(1899, 11, 30)) / 86400000;
  if (date1904) return days - 1462 < -1402 ? days - 1463 : days - 1462;
  return days < 60 ? days - 1 : days;
}
