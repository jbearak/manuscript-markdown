// -----------------------------------------------------------
// Synchronous .dta parser facade
//
// Reads a .dta Uint8Array and returns an HTML <table> string.
// @jbearak/dta-parser's reader is synchronous, which the embed
// pipeline needs. A bundle of its own, out/dta.js, required the first
// time a .dta file is embedded (see `lazy` in esbuild.mjs).
// -----------------------------------------------------------

import { formatValue, isMissing, missingCodes, missingValue, openDta } from '@jbearak/dta-parser';
import type { Cell, Column, EncodingName, ValueLabels, Variable } from '@jbearak/dta-parser';
import type { EmbedDirective } from './embed-preprocess';
import { pushAll } from './arrays';
import { embedLineBreaks, embedWhitespaceStyle, MAX_EMBED_CELLS, TOO_MUCH_EMBED_TEXT } from './html-table-parser';
import type { Value } from './values';

const DEFAULT_MAX_DTA_FILE_SIZE = 10_485_760; // 10 MB

/** Text as HTML, the same text where it has nothing to escape, as a
 *  number's, without the copies a replace makes */
function escapeHtml(text: string): string {
  if (!/[&<>"]/.test(text)) return text;
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Parse a .dta file from a Uint8Array and return an HTML
 * <table> string.
 *
 * @param data - The full .dta file contents
 * @param directive - Embed directive (path and optional
 *   headers param)
 * @param maxFileSize - Maximum allowed file size in bytes
 *   (default 10 MB)
 * @param text - Characters of cell text the document's embeds may still
 *   write, charged as each cell is formatted: a value label is stored once
 *   but written in each cell that holds its value (see
 *   MAX_DOCUMENT_EMBED_TEXT)
 */
export function parseDta(
  data: Uint8Array,
  directive: EmbedDirective,
  maxFileSize: number = DEFAULT_MAX_DTA_FILE_SIZE,
  text?: { left: number }
): string {
  if (data.byteLength > maxFileSize) {
    const limitMb = (maxFileSize / 1_048_576).toFixed(1);
    return '<p><strong>Error: .dta file exceeds maximum'
      + ' size (' + limitMb + ' MB)</strong></p>';
  }

  // --- Read all observation rows, with value label sets ---
  const { variables, rows, valueLabelTables } = readTable(data);

  // --- Determine header and body rows ---
  const headerCount = directive.headers;
  // Charged once the table is built, so one refused leaves the rest
  const countBreaks = embedLineBreaks();
  let written = 0;
  const format = (cell: Cell, c: number): FormattedCell => {
    const formatted = formatCell(cell, variables[c], valueLabelTables[c]);
    written += formatted.chars + (formatted.sourceFormat?.length ?? 0);
    if (text && written > text.left) throw new Error(TOO_MUCH_EMBED_TEXT);
    countBreaks(formatted.html);
    formatted.html = formatted.html.replace(/\r\n?|\n/g, '<br>');
    return formatted;
  };

  let headerRows: FormattedCell[][];
  let bodyStartIdx: number;

  if (headerCount !== undefined) {
    // Use first N data rows as headers
    headerRows = [];
    const limit = Math.min(headerCount, rows.length);
    for (let r = 0; r < limit; r++) {
      headerRows.push(
        rows[r].map(format)
      );
    }
    bodyStartIdx = headerCount;
  } else {
    // Default: variable names as header, charged as cells are
    headerRows = [
      variables.map(v => ({ html: escapeHtml(v.name), chars: v.name.length, kind: 'text' }))
    ];
    for (const cell of headerRows[0]) written += cell.chars;
    if (text && written > text.left) throw new Error(TOO_MUCH_EMBED_TEXT);
    bodyStartIdx = 0;
  }

  // Build body rows
  const bodyRows: FormattedCell[][] = [];
  for (let r = bodyStartIdx; r < rows.length; r++) {
    bodyRows.push(
      rows[r].map(format)
    );
  }

  // --- Render HTML table ---
  const parts: string[] = [];
  parts.push('<table>');

  if (headerRows.length > 0) {
    parts.push('<thead>');
    for (const row of headerRows) {
      parts.push('<tr>');
      for (const cell of row) {
        parts.push('<th' + sourceAttrs(cell) + embedWhitespaceStyle(cell.html) + '>' + cell.html + '</th>');
      }
      parts.push('</tr>');
    }
    parts.push('</thead>');
  }

  if (bodyRows.length > 0) {
    parts.push('<tbody>');
    for (const row of bodyRows) {
      parts.push('<tr>');
      for (const cell of row) {
        parts.push('<td' + sourceAttrs(cell) + embedWhitespaceStyle(cell.html) + '>' + cell.html + '</td>');
      }
      parts.push('</tr>');
    }
    parts.push('</tbody>');
  }

  parts.push('</table>');
  if (text) text.left -= written;
  return parts.join('');
}

interface DtaTable {
  release: number;
  variables: readonly Variable[];
  rows: Cell[][];
  valueLabelTables: (ValueLabels | undefined)[];
  /**
   * Text the file holds that the table doesn't show: the data label,
   * timestamp, sort order and characteristics (which include the notes).
   * Read only before release 118, where it is evidence of the encoding.
   */
  otherText: string[];
  /** Whether observations past `limit` cells weren't read (see readTableAs) */
  truncated?: boolean;
  /** Each variable's values, read by variable (see readTableAs's
   *  `byColumn`), where `rows` is empty */
  columns?: Column[];
  /** The observations read, which a file with no variables has too */
  observations: number;
}

/**
 * The file's table, its text as `encoding`. Past MAX_EMBED_CELLS cells
 * it's refused, as an embedded table may have no more; with `limit`, the
 * observations that fit in that many cells are read instead, with
 * `truncated` set.
 */
function readTableAs(data: Uint8Array, encoding: EncodingName, limit?: number, byColumn = false): DtaTable {
  const reader = openDta(data, { encoding });
  try {
    const { info, variables } = reader;
    // One lookup per set, so variables sharing a set share its object.
    const sets = new Map<string, ValueLabels | undefined>();
    const labelsOf = (name: string): ValueLabels | undefined => {
      if (!sets.has(name)) sets.set(name, reader.valueLabels(name));
      return sets.get(name);
    };
    const otherText: string[] = [];
    if (info.release < 118) {
      otherText.push(info.label, info.timestamp);
      pushAll(otherText, info.sortedBy);
      // Only evidence, so characteristics the library can't read, as
      // damaged ones, don't keep the table from being read.
      try {
        for (const c of reader.characteristics()) otherText.push(c.variable, c.name, c.value);
      } catch {
        // No more evidence from them.
      }
    }
    // Each value becomes a table cell: refuse a file with more than an
    // embedded table may have before reading any. A row with no variables
    // still becomes a row, and takes no bytes, so counts as a cell.
    const width = Math.max(variables.length, 1);
    if (limit === undefined && info.nobs * width > MAX_EMBED_CELLS) {
      throw new Error('The data set is too large to embed (limit ' + MAX_EMBED_CELLS + ' cells)');
    }
    const nobs = limit === undefined ? info.nobs : Math.min(info.nobs, Math.floor(limit / width));
    return {
      release: info.release,
      observations: nobs,
      variables,
      // By variable, a number's values in one array of numbers, as a large
      // table's values file reads them; else by observation
      ...(byColumn ? { rows: [], columns: reader.readColumns(variables.map((_, c) => c), { start: 0, count: nobs }) as Column[] } : { rows: reader.readRows(0, nobs) }),
      ...(nobs < info.nobs ? { truncated: true } : {}),
      valueLabelTables: variables.map(v => (v.valueLabels ? labelsOf(v.valueLabels) : undefined)),
      otherText,
    };
  } finally {
    reader.close();
  }
}

/**
 * Every piece of text the reader decoded but the table's string cells,
 * which readTable checks one by one.
 */
function otherTableText(table: DtaTable): string[] {
  const text: string[] = [...table.otherText];
  for (const v of table.variables) text.push(v.name, v.label, v.format, v.valueLabels);
  // Visit each value label set once: wide files share one across many variables.
  for (const labels of new Set(table.valueLabelTables)) {
    if (labels) for (const label of labels.values()) text.push(label);
  }
  return text;
}

const NON_ASCII = /[\u0080-\uffff]/;
const REPLACEMENT = '\ufffd';

/**
 * How many U+FFFD the UTF-8 read of a string has beyond those the file
 * holds itself: a U+FFFD the file holds is valid UTF-8 (EF BF BD), which
 * reads as these three characters in windows-1252 or latin1.
 */
function unreadableCount(utf8: string, singleByte: string): number {
  return utf8.split(REPLACEMENT).length - singleByte.split('\u00ef\u00bf\u00bd').length;
}

/**
 * Whether a strN value, as latin1 (one character per byte), fills its
 * width and ends in the first bytes of a UTF-8 character: the value was
 * cut mid-character to fit. UTF-8 reads that tail as one U+FFFD.
 */
function endsCutMidCharacter(bytes: string, type: string): boolean {
  const width = /^str(\d+)$/.exec(type);
  if (!width || bytes.length !== Number(width[1])) return false;
  let lead = bytes.length - 1;
  while (lead >= 0 && bytes.length - lead <= 3 && (bytes.charCodeAt(lead) & 0xc0) === 0x80) lead--;
  if (lead < 0) return false;
  const b = bytes.charCodeAt(lead);
  const needs = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
  return bytes.length - lead < needs;
}

/**
 * Read a .dta file, choosing how to decode text in files before
 * release 118. Those files name no encoding: Stata 13 and earlier wrote
 * the platform's code page, while R's foreign::write.dta and other tools
 * write UTF-8. Read all text as windows-1252 for the comparison,
 * including labels that the library would otherwise decode individually.
 * Where that read has non-ASCII text, read again as UTF-8
 * and keep that read when all its text was valid UTF-8: no U+FFFD but
 * one the file holds itself (see unreadableCount).
 * All the file's text counts, shown in the table or not: one string
 * UTF-8 can't read proves the file isn't UTF-8. Where every string reads
 * as UTF-8, nothing settles the question and the UTF-8 read wins.
 * One exception: a strN value that fills its width and ends in a UTF-8
 * character cut short (endsCutMidCharacter) was cut to fit by a writer
 * that sized it in characters, not bytes, so its one trailing U+FFFD is forgiven and dropped, leaving the text up to the
 * last whole character. A Latin-1 value ending in an accented letter
 * looks the same, so cut tails are no evidence for UTF-8: the UTF-8 read
 * wins only if some other non-ASCII text reads as UTF-8.
 * Release 118 and later declare UTF-8 and are read once, as is.
 */
function readTable(data: Uint8Array, limit?: number): DtaTable {
  const table = readTableAs(data, 'windows-1252', limit);
  if (table.release >= 118) return table;
  const text = otherTableText(table);
  const isText = (cell: Cell): cell is string => typeof cell === 'string' && NON_ASCII.test(cell);
  if (!text.some(t => NON_ASCII.test(t)) && !table.rows.some(row => row.some(isText))) return table;
  const utf8 = readTableAs(data, 'utf-8', limit);
  const utf8Text = otherTableText(utf8);
  if (utf8Text.length !== text.length || utf8Text.some((t, i) => unreadableCount(t, text[i]) > 0)) return table;
  let evidence = utf8Text.some(t => NON_ASCII.test(t));
  // The bytes of the string cells, read only once a cell has a U+FFFD.
  let bytes: Cell[][] | undefined;
  const cut: [number, number][] = [];
  for (let r = 0; r < utf8.rows.length; r++) {
    const row = utf8.rows[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (typeof cell !== 'string') continue;
      const unreadable = unreadableCount(cell, table.rows[r][c] as string);
      if (unreadable > 0) {
        bytes ??= readTableAs(data, 'latin1', limit).rows;
        if (unreadable > 1 || !cell.endsWith(REPLACEMENT)
          || !endsCutMidCharacter(bytes[r][c] as string, utf8.variables[c].type)) return table;
        cut.push([r, c]);
        if (!evidence) evidence = NON_ASCII.test(cell.slice(0, -1));
      } else if (!evidence) {
        evidence = NON_ASCII.test(cell);
      }
    }
  }
  if (!evidence) return table;
  for (const [r, c] of cut) utf8.rows[r][c] = (utf8.rows[r][c] as string).slice(0, -1);
  return utf8;
}

/** A data set's cell as a values file gives it (see values.ts): the text
 *  Stata shows, which names a column or a row, and its value */
export interface ValueTableCell { display: string; value: Value; date?: boolean }

/**
 * A .dta file read as a values file: its variables' names and its
 * observations, each cell as Stata shows it, read as an embedded table's
 * cells are (see formatCell). A number shown in a %f, %g or %e format is a
 * number, with the text Stata shows, its value and its format in Excel's
 * terms (see excelFormatOf), so values.ts can show it as Stata does or
 * round it again from its value, as a workbook's; a labelled value shows
 * its label, a date its date, and a missing value, unless labelled, is
 * missing. Past `limit` cells, the rest of the observations aren't read,
 * with `truncated` set.
 */
export function valueTable(data: Uint8Array, limit: number): { names: string[]; rows: ValueTableCell[][]; truncated: boolean } {
  // By observation, as readTable reads every file, which a test holds
  // lazyValueTable's reading by variable to
  const { variables, rows, valueLabelTables, truncated } = readTable(data, limit);
  return {
    names: variables.map(v => v.name),
    rows: rows.map(row => row.map((cell, c) => valueCell(cell, variables[c], valueLabelTables[c]))),
    truncated: truncated ?? false,
  };
}

/**
 * A .dta file read as a values file, as valueTable reads it, but each cell
 * formatted only as it's asked for, from the observations as the library
 * reads them, numbers and strings, so a large data set's cells need no
 * objects each until a shortcode asks for one (see values.ts's lazyTable)
 */
export function lazyValueTable(data: Uint8Array, limit: number): { names: string[]; length: number; cell(r: number, c: number): ValueTableCell; text(r: number, c: number): string; whole(r: number, c: number): number | undefined; same(a: number, b: number, c: number): boolean | undefined; number(r: number, c: number): number | undefined; truncated: boolean } {
  const { variables, valueLabelTables, truncated, length, at } = columnTable(data, limit);
  // Each variable's digits an integer its format shows as String writes it
  // may have (see wholeDigits), 0 for a labelled one's
  const digits = variables.map((v, c) => (valueLabelTables[c] ? 0 : wholeDigits(v.format)));
  return {
    names: variables.map(v => v.name),
    length,
    // A cell's number where its text is the number as String writes it,
    // an integer its format shows in full, told without making the text,
    // as a key column of ids is read; else undefined. Below 1e15, whose
    // digits values.ts's wholeHash reads exactly, as past 2^53 it can't
    whole(r, c) {
      if (!digits[c]) return undefined;
      const cell = at(r, c);
      return typeof cell === 'number' && Number.isInteger(cell) && Math.abs(cell) < 1e15 && showsWhole(cell, digits[c]) ? cell : undefined;
    },
    cell: (r, c) => valueCell(at(r, c), variables[c], valueLabelTables[c]),
    // A cell's text as Stata shows it, as valueCell gives it, as a key
    // column's every cell is read: a string's trimmed, and a number's
    // that no label names formatted as formatCell formats it, neither
    // with the objects valueCell makes
    text(r, c) {
      const cell = at(r, c);
      if (typeof cell === 'string') return cell.trim();
      const variable = variables[c];
      const labels = valueLabelTables[c];
      if (typeof cell === 'number' && !isMissing(cell) && labels?.get(cell) === undefined) {
        return escapeHtml(formatClock(cell, variable.format) ?? formatValue(cell, variable.format)).trim();
      }
      return valueCell(cell, variable, labels).display;
    },
    // Whether two observations' cells of a variable give the same value,
    // from what the file holds, without formatting either, where that
    // settles it: two numbers of a variable with no labels shown as
    // numbers, whose values are their numbers, or one string twice; else
    // undefined, as two numbers may show one label
    same(a, b, c) {
      const x = at(a, c);
      const y = at(b, c);
      if (typeof x === 'string' && x === y) return true;
      if (typeof x !== 'number' || typeof y !== 'number' || valueLabelTables[c] || /^%-?t/i.test(variables[c].format)) return undefined;
      if (isMissing(x) || isMissing(y) || !Number.isFinite(x) || !Number.isFinite(y)) return undefined;
      return x === y;
    },
    // A cell's number where its value is a number compared by it, as
    // values.ts's sameValue compares two whose excel.raw both have, as
    // same reads them, told without formatting it; else undefined, as of
    // a labelled variable, a date's or a missing value
    number(r, c) {
      const x = at(r, c);
      if (typeof x !== 'number' || valueLabelTables[c] || /^%-?t/i.test(variables[c].format) || isMissing(x) || !Number.isFinite(x)) return undefined;
      return x;
    },
    truncated: truncated ?? false,
  };
}

/**
 * The file's table as readTable reads it, its cells as `at` gives them,
 * read by variable, a number's values in one array of numbers, which a
 * large data set's values take a few bytes each in; but a file before
 * release 118 with text that isn't ASCII, whose encoding readTable reads
 * its cells to tell, is read by observation, as readTable reads it
 */
function columnTable(data: Uint8Array, limit: number): Pick<DtaTable, 'variables' | 'valueLabelTables' | 'truncated'> & { length: number; at(r: number, c: number): Cell } {
  const table = readTableAs(data, 'windows-1252', limit, true);
  const columns = table.columns!;
  const plain = table.release >= 118 || !otherTableText(table).some(t => NON_ASCII.test(t))
    && !columns.some(column => column.kind === 'string' && column.values.some(value => typeof value === 'string' && NON_ASCII.test(value)));
  if (!plain) {
    const read = readTable(data, limit);
    return { ...read, length: read.rows.length, at: (r, c) => read.rows[r][c] };
  }
  // Each number variable's missing codes, `.` and `.a` to `.z`, read from
  // its bytes, which every engine keeps (see missingCodes), the first
  // time one of its cells is asked for
  const codes: (Uint8Array | undefined)[] = [];
  return {
    variables: table.variables,
    valueLabelTables: table.valueLabelTables,
    truncated: table.truncated,
    length: table.observations,
    at(r, c) {
      const column = columns[c];
      if (column.kind !== 'number') return column.values[r];
      const code = (codes[c] ??= missingCodes(column))[r];
      return code ? missingValue(code) : column.values[r];
    },
  };
}

/**
 * The significant digits an integer, below 1e15, may have where a number
 * format shows it as String writes it, as the library formats it (see its
 * general and fixed): a %W.Dg format's D, or, where D is 0, its width
 * less 2, from 7 to 15, as %10.0g's 8; a %W.0f format's any; 0 for any
 * other, as one with commas, a %t date's or a %e's, which values.ts reads
 * by its text.
 */
function wholeDigits(format: string): number {
  const match = /^%-?([1-9]\d*)\.(\d+)([fg])$/.exec(format);
  if (!match) return 0;
  const [, width, digits, type] = match;
  if (type === 'f') return digits === '0' ? Infinity : 0;
  const given = Number(digits);
  return given > 101 ? 0 : given || Math.min(15, Math.max(7, Number(width) - 2));
}

/**
 * Whether a %g format of `digits` significant digits shows an integer,
 * below 1e15, as String writes it, as the library's general does: where
 * its digits but its trailing zeros fit them, and it's no longer than
 * the same number shown with an exponent, as 1e+06 is shorter than
 * 1000000
 */
function showsWhole(value: number, digits: number): boolean {
  if (digits === Infinity || value === 0) return true;
  let rest = Math.abs(value), zeros = 0, significant = 0;
  while (rest % 10 === 0) {
    rest /= 10;
    zeros++;
  }
  for (; rest > 0; significant++) rest = (rest - rest % 10) / 10;
  return significant <= digits && significant + zeros <= (significant > 1 ? significant + 1 : 1) + 4;
}

/** A data set's cell as a values file gives it (see ValueTableCell) */
function valueCell(cell: Cell, variable: Variable, labels: ValueLabels | undefined): ValueTableCell {
  const formatted = formatCell(cell, variable, labels);
  const display = formatted.kind === 'missing' ? formatValue(cell, variable.format, labels) : formatted.html;
  if (formatted.kind === 'missing') {
    // A missing value shows its label where it has one, as .a "refused"
    const label = typeof cell !== 'string' && labels ? display.trim() : '';
    return label && !/^\.[a-z]?$/.test(label) ? { display: label, value: { kind: 'string', text: label } } : { display: '', value: { kind: 'missing' } };
  }
  const shown = (formatted.kind === 'text' || formatted.kind === 'label' ? plainText(cell, variable, labels) : display).trim();
  if (formatted.rawValue !== undefined && Number.isFinite(formatted.rawValue)) {
    const sourceFormat = excelFormatOf(variable.format, shown);
    const excel = { raw: formatted.rawValue, kind: formatted.kind as 'number' | 'scientific', ...(sourceFormat ? { sourceFormat } : {}), stata: true as const };
    return { display: shown, value: { kind: 'number', text: shown, excel } };
  }
  if (!shown) return { display: '', value: { kind: 'missing' } };
  return { display: shown, value: { kind: 'string', text: shown }, ...(formatted.kind === 'date' || formatted.kind === 'time' ? { date: true } : {}) };
}

/** A cell's text before escaping: its label, string or display */
function plainText(cell: Cell, variable: Variable, labels: ValueLabels | undefined): string {
  if (typeof cell === 'number' && labels) {
    const label = labels.get(cell);
    if (label !== undefined) return label;
  }
  return typeof cell === 'string' ? cell : formatValue(cell, variable.format);
}

/**
 * A Stata number format as Excel's, so a number in it can be written again
 * to other digits or marks as a workbook's is: %9.2f as 0.00, %9.2fc as
 * #,##0.00, and %10.3e as 0.000E+00. A %g format's digits depend on the
 * number, so it's the format of what Stata shows, `shown`: 1234.568 as
 * 0.000, 1.23e+08 as 0.00E+00, so a changed mark keeps the digits shown.
 * Undefined for any other, which values.ts reads as General.
 */
export function excelFormatOf(format: string, shown: string): string | undefined {
  const match = /^%-?0?\d*[.,](\d+)([fge])(c?)$/.exec(format);
  if (!match) return undefined;
  const comma = match[3];
  let [, digits, type] = match;
  if (type === 'g') {
    const parts = /^-?[\d,]*(?:[.,](\d*))?(e[+-]\d+)?$/i.exec(shown.trim());
    if (!parts) return undefined;
    digits = String(parts[1]?.length ?? 0);
    type = parts[2] ? 'e' : 'f';
  }
  const decimals = Number(digits) > 0 ? '.' + '0'.repeat(Math.min(Number(digits), 30)) : '';
  if (type === 'e') return '0' + decimals + 'E+00';
  return (comma ? '#,##0' : '0') + decimals;
}

interface FormattedCell {
  html: string;
  /** Its text's length before escaping, which the document's limit counts */
  chars: number;
  kind: 'text' | 'number' | 'scientific' | 'date' | 'time' | 'label' | 'missing';
  rawValue?: number;
  sourceFormat?: string;
}

function sourceAttrs(cell: FormattedCell): string {
  // Strings such as postal codes must stay text even when they look
  // numeric. Omit the extra attribute only where there's no digit to format.
  if (cell.kind === 'text' && !/\d/.test(cell.html)) return '';
  let attrs = ' data-mm-kind="' + cell.kind + '"';
  if (cell.rawValue !== undefined) attrs += ' data-mm-raw="' + cell.rawValue + '"';
  if (cell.sourceFormat) attrs += ' data-mm-format="' + escapeHtml(cell.sourceFormat) + '"';
  return attrs;
}

function formatCell(
  cell: Cell,
  variable: Variable,
  labelTable: ValueLabels | undefined
): FormattedCell {
  // Missing values (formatValue shows the label of a labelled one)
  if (isMissing(cell)) {
    const display = formatValue(cell, variable.format, labelTable);
    return { html: '<span class="mm-missing-value">' + escapeHtml(display) + '</span>', chars: display.length, kind: 'missing' };
  }

  // Value label lookup (numeric values only)
  if (typeof cell === 'number' && labelTable) {
    const label = labelTable.get(cell);
    if (label !== undefined) {
      return { html: escapeHtml(label), chars: label.length, kind: 'label' };
    }
  }

  // Display format
  if (typeof cell === 'number') {
    const display = formatClock(cell, variable.format) ?? formatValue(cell, variable.format);
    const kind = /^%-?t/i.test(variable.format) ? (/^%-?tc/i.test(variable.format) ? 'time' : 'date')
      : /e/i.test(variable.format) ? 'scientific' : 'number';
    return {
      html: escapeHtml(display),
      chars: display.length,
      kind,
      ...(kind === 'number' || kind === 'scientific' ? { rawValue: cell } : {}),
      sourceFormat: variable.format,
    };
  }

  // String values; formatValue describes a binary strL by its length
  const text = typeof cell === 'string' ? cell : formatValue(cell, variable.format);
  return { html: escapeHtml(text), chars: text.length, kind: 'text' };
}

// -----------------------------------------------------------
// %tc masks
//
// The library shows %tc values as 2022-10-31 13:05:09 whatever their
// mask, so 1 and 2 under %tcHH:MM:SS.sss both read 00:00:00.
// formatClock follows the mask instead, with every code in Stata's
// "Datetime display formats" manual entry. As there, times are
// truncated, not rounded. %tC values, which count leap seconds, stay
// the library's, which doesn't count them, rather than show a mask
// some seconds off. A mask with a character that isn't a code, a year
// outside 100 to 9999 (Stata's own range; JavaScript reads years below
// 100 as 19xx) or a value past JavaScript's dates leaves the whole
// value to the library. %td masks, and all other formats, are the
// library's.
// -----------------------------------------------------------

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATA_EPOCH = Date.UTC(1960, 0, 1);
// Longest first, so DAYNAME isn't read as Da, nor .sss as .s.
const CLOCK_CODE = /^(?:DAYNAME|Dayname|Month|month|A\.M\.|a\.m\.|\.sss|JJJ|jjj|Mon|mon|Day|day|\.ss|CC|cc|YY|yy|NN|nn|DD|dd|Da|da|WW|ww|HH|Hh|hH|hh|MM|mm|SS|ss|\.s|am|AM|![^]|[hq.,:\-_/\\+])/;

/** A %tc value shown by its mask; undefined to leave it to the library. */
function formatClock(value: number, format: string): string | undefined {
  const mask = /^%-?tc(.+)$/.exec(format)?.[1];
  if (mask === undefined) return undefined;
  const ms = Math.floor(value);
  const date = new Date(STATA_EPOCH + ms);
  const year = date.getUTCFullYear();
  if (Number.isNaN(year) || year < 100 || year > 9999) return undefined;
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  const dayOfYear = (Date.UTC(year, month, day) - Date.UTC(year, 0, 1)) / 86_400_000 + 1;
  const milli = date.getUTCMilliseconds();
  const two = (n: number) => String(n).padStart(2, '0');
  const pm = hour >= 12;
  let out = '';
  for (let rest = mask; rest.length > 0;) {
    const code = CLOCK_CODE.exec(rest)?.[0];
    if (code === undefined) return undefined;
    rest = rest.slice(code.length);
    switch (code) {
      case 'CC': out += two(Math.floor(year / 100)); break;
      case 'cc': out += Math.floor(year / 100); break;
      case 'YY': out += two(year % 100); break;
      case 'yy': out += year % 100; break;
      case 'JJJ': out += String(dayOfYear).padStart(3, '0'); break;
      case 'jjj': out += dayOfYear; break;
      case 'Mon': out += MONTH_NAMES[month].slice(0, 3); break;
      case 'mon': out += MONTH_NAMES[month].slice(0, 3).toLowerCase(); break;
      case 'Month': out += MONTH_NAMES[month]; break;
      case 'month': out += MONTH_NAMES[month].toLowerCase(); break;
      case 'NN': out += two(month + 1); break;
      case 'nn': out += month + 1; break;
      case 'DD': out += two(day); break;
      case 'dd': out += day; break;
      // Aligned: padded to the longest name, Wednesday.
      case 'DAYNAME': out += DAY_NAMES[date.getUTCDay()].padEnd(9); break;
      case 'Dayname': out += DAY_NAMES[date.getUTCDay()]; break;
      case 'Day': out += DAY_NAMES[date.getUTCDay()].slice(0, 3); break;
      case 'Da': out += DAY_NAMES[date.getUTCDay()].slice(0, 2); break;
      case 'day': out += DAY_NAMES[date.getUTCDay()].slice(0, 3).toLowerCase(); break;
      case 'da': out += DAY_NAMES[date.getUTCDay()].slice(0, 2).toLowerCase(); break;
      case 'h': out += month < 6 ? 1 : 2; break;
      case 'q': out += Math.floor(month / 3) + 1; break;
      // Stata's weeks: 52 a year, the last one 8 or 9 days long.
      case 'WW': out += two(Math.min(52, Math.floor((dayOfYear - 1) / 7) + 1)); break;
      case 'ww': out += Math.min(52, Math.floor((dayOfYear - 1) / 7) + 1); break;
      case 'HH': out += two(hour); break;
      case 'hH': out += hour; break;
      // 12-hour clock, 0 to 12 as the manual lists it.
      case 'Hh': out += two(hour > 12 ? hour - 12 : hour); break;
      case 'hh': out += hour > 12 ? hour - 12 : hour; break;
      case 'MM': out += two(date.getUTCMinutes()); break;
      case 'mm': out += date.getUTCMinutes(); break;
      case 'SS': out += two(date.getUTCSeconds()); break;
      case 'ss': out += date.getUTCSeconds(); break;
      case '.s': out += '.' + Math.floor(milli / 100); break;
      case '.ss': out += '.' + two(Math.floor(milli / 10)); break;
      case '.sss': out += '.' + String(milli).padStart(3, '0'); break;
      case 'am': out += pm ? 'pm' : 'am'; break;
      case 'a.m.': out += pm ? 'p.m.' : 'a.m.'; break;
      case 'AM': out += pm ? 'PM' : 'AM'; break;
      case 'A.M.': out += pm ? 'P.M.' : 'A.M.'; break;
      case '_': out += ' '; break;
      case '+': break;
      default: out += code.startsWith('!') ? code.slice(1) : code;
    }
  }
  return out;
}
