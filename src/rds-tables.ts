// The tables of an embedded .rds file, from the JSON of them that rds-read.ts
// writes, or R where it's needed (see rds-script.ts, which decides what a table
// is). This module decides which
// one an embed names, and what each cell shows:
// - A number to 7 significant digits, as R prints one, but with every digit
//   of its whole part, and never as 1e+05. `table-digits` rounds the number
//   itself, which is kept to the 17 digits that tell each apart.
// - A labelled number, as haven reads from Stata, as its label.
// - NA as NA, colored in the preview, as a .dta file's missing values are.
// - Text as it is, which the number formats leave alone, as a .dta file's.
import type { EmbedDirective } from './embed-preprocess';
import type { HtmlTableCell, HtmlTableMeta, HtmlTableRow } from './html-table-parser';

export interface RdsColumn {
  name: string;
  /** A number's text is of 17 significant digits, or NA, NaN, Inf or -Inf */
  type: 'number' | 'text';
  values: (string | null)[];
  /** The label shown in place of each value that has one */
  labels?: (string | null)[];
}

export type RdsTable = {
  /** Its name in its list, or its names joined with dots in lists in it,
   *  and '' where the file is the table */
  name: string;
  /** Its place in the file's own list, from 1 */
  place?: number;
  /** Its list, or one that's in, has no name for it, so its name has a place */
  numbered?: true;
  /** Not a table, as a number in a list of tables isn't */
  other?: true;
} & ({ error: string } | {
  /** R alone can show it, as a model (see rds-read.ts) */
  needsR: true;
} | { header: boolean; rows: number; columns: RdsColumn[] });

const text = (shown: string): HtmlTableCell => ({
  runs: [{ type: 'text', text: shown }],
  // Which only a digit could be formatted in
  ...(/\d/.test(shown) ? { source: { kind: 'text' as const, display: shown } } : {}),
});

function numberCell(written: string): HtmlTableCell {
  // Nor -0, as round(-0.3) is
  const value = Number(written) + 0;
  if (!Number.isFinite(value)) return written === 'NaN' ? missing('NaN') : text(written);
  // A 64-bit integer may have more digits than a number holds
  const whole = /^-?\d+$/.test(written);
  const shown = whole ? written.replace(/^-0$/, '0') : String(Math.abs(value) >= 1e7 ? Math.round(value) : Number(value.toPrecision(7)));
  return {
    runs: [{ type: 'text', text: shown }],
    source: { kind: /e/.test(shown) ? 'scientific' : 'number', display: shown, ...(whole && !Number.isSafeInteger(value) ? {} : { rawValue: value }) },
  };
}

const missing = (shown = 'NA'): HtmlTableCell => ({ runs: [{ type: 'text', text: shown }], source: { kind: 'missing', display: shown } });

function cellAt({ type, values, labels }: RdsColumn, row: number): HtmlTableCell {
  const label = labels?.[row];
  if (label != null) return { runs: [{ type: 'text', text: label }], source: { kind: 'label', display: label } };
  const value = values[row];
  if (value === null || type === 'number' && value === 'NA') return missing();
  return type === 'number' ? numberCell(value) : text(value);
}

/** The table `sheet` names: by the name its list gives it, then by its place in the list, as
 *  a list split by year has names that are numbers, then by its name in any
 *  case. The first where it isn't given. */
function named(tables: RdsTable[], sheet: string | undefined): RdsTable {
  const real = tables.filter(table => !table.other);
  if (!sheet) {
    if (!real.length) throw new Error('it holds no data frame, matrix or model');
    return real[0];
  }
  const found = tables.find(table => table.name === sheet && !table.numbered)
    ?? (/^\d+$/.test(sheet) ? tables.find(table => table.place === Number(sheet)) : undefined)
    ?? tables.find(table => table.name === sheet)
    ?? tables.find(table => table.name.toLowerCase() === sheet.toLowerCase());
  if (found) return found;
  const names = real.map(table => table.name).filter(Boolean);
  const more = names.length - 10;
  throw new Error('it has no table "' + sheet + '". ' + (names.length ? 'Its tables: ' + names.slice(0, 10).join(', ') + (more > 0 ? ' and ' + more + ' more' : '') : real.length ? 'It holds one table, with no name' : 'It holds none'));
}

/** Whether the table that `sheet` names is one that R alone can show, in the
 *  JSON of a file's tables */
export function tableNeedsR(json: Uint8Array, sheet: string | undefined): boolean {
  const text = new TextDecoder().decode(json);
  if (!text.includes('"needsR":true')) return false;
  try {
    return 'needsR' in named((JSON.parse(text) as { tables: RdsTable[] }).tables, sheet);
  } catch {
    // None has the name, which its reader says
    return false;
  }
}

/** Reads the JSON once; each directive then names its table and its header
 *  rows, which take the place of the columns' names, as a .dta file's do */
export function rdsTables(json: Uint8Array): (directive: Pick<EmbedDirective, 'sheet' | 'headers'>) => HtmlTableMeta {
  const { tables } = JSON.parse(new TextDecoder().decode(json)) as { tables: RdsTable[] };
  return ({ sheet, headers }) => {
    const table = named(tables, sheet);
    // Asked of R instead (see rdsJsonOf in rds-values.ts)
    if ('needsR' in table) throw new Error('only R can read it');
    if ('error' in table) throw new Error((table.name ? 'table "' + table.name + '": ' : '') + table.error);
    const rows: HtmlTableRow[] = [];
    if (headers === undefined && table.header) rows.push({ header: true, cells: table.columns.map(({ name }) => text(name)) });
    for (let r = 0; r < table.rows; r++) rows.push({ header: r < (headers ?? 0), cells: table.columns.map(column => cellAt(column, r)) });
    return { rows };
  };
}
