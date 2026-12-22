#!/usr/bin/env bun
/**
 * Asks LibreOffice what it shows of numbers in Excel's number formats,
 * where our formatter (src/excel-number-format.ts) shows other than
 * SheetJS's: each of the DIFFERENCES in test/fixtures/excel-formats.ts, and
 * a sample of the formats real files have. It exports a workbook of them as
 * CSV with each cell as it's shown.
 *
 * Usage:
 *   bun scripts/excel-format-parity.ts [--soffice <path>]
 * Needs LibreOffice (soffice; or MANUSCRIPT_MARKDOWN_SOFFICE). Exits 1
 * where SheetJS and LibreOffice agree against us, which is when we're
 * wrong, but for the minus of a condition's section (see DIFFERENCES).
 * LibreOffice's General shows more digits than Excel's 11
 * characters, so it says nothing of those.
 */
import * as XLSX from '@e965/xlsx';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { DATE_FORMATS, DIFFERENCES, NUMBER_FORMATS } from '../test/fixtures/excel-formats';
import { parseCsv } from '../src/csv-parser';
import { formatNumber, formatSections } from '../src/excel-number-format';

const at = process.argv.indexOf('--soffice');
const soffice = at > 0 ? process.argv[at + 1] : process.env.MANUSCRIPT_MARKDOWN_SOFFICE ?? 'soffice';

const NUMBERS = [0, 1, -1, 0.5, -0.004, 1.005, -12.345, 1234.5, -1234567.891, 0.0001234, 999.96];
const DATES = [0, 0.75, 1, 59, 60, 61, 45000, 45000.123456, 0.52131];
const cases: [format: string, value: number][] = [
  ...DIFFERENCES.flatMap(([, listed]) => listed.map(([format, value]): [string, number] => [format, value])),
  ...NUMBER_FORMATS.flatMap(([format]) => NUMBERS.map((value): [string, number] => [format, value])),
  ...DATE_FORMATS.flatMap(format => DATES.map((value): [string, number] => [format, value])),
];

/** What LibreOffice shows of each, in the column after a 1, so none is a
 *  blank line */
function libreOffice(): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'excel-formats-'));
  try {
    const sheet = XLSX.utils.aoa_to_sheet(cases.map(([, value]) => [1, value]));
    cases.forEach(([format], r) => { sheet['B' + (r + 1)].z = format; });
    sheet['!cols'] = [{ wch: 5 }, { wch: 200 }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'S');
    const file = join(dir, 'formats.xlsx');
    writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array);
    // Comma, quote, UTF-8, from row 1, in English (United States), cells as shown
    const run = spawnSync(soffice, ['-env:UserInstallation=' + pathToFileURL(join(dir, 'profile')).href, '--headless', '--norestore',
      '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76,1,,1033,false,true,true', '--outdir', dir, file], { encoding: 'utf8', timeout: 120_000 });
    if (run.status !== 0) throw new Error(soffice + ' didn\'t run (' + (run.error?.message ?? run.signal ?? 'exit ' + run.status) + '). ' + run.stderr);
    return parseCsv(readFileSync(join(dir, 'formats.csv'), 'utf8'), ',').map(row => row[1] ?? '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const theirs = (format: string, value: number) => {
  try {
    return (XLSX.SSF as unknown as { format: (format: string, value: number) => string }).format(format, value);
  } catch {
    return undefined;
  }
};

const rows = libreOffice();
if (rows.length !== cases.length) throw new Error('LibreOffice gave ' + rows.length + ' rows of ' + cases.length);
let agree = 0, against = 0;
cases.forEach(([format, value], i) => {
  // Without the blanks around it, which each pads otherwise
  const [own, sheetJs, libre] = [formatNumber(formatSections(format), value), theirs(format, value), rows[i]].map(text => text?.trim());
  if (own === libre) {
    agree++;
    return;
  }
  const settled = formatSections(format)[0].condition && own === '-' + sheetJs;
  if (sheetJs === libre && !settled) against++;
  console.log((sheetJs === libre && !settled ? 'WRONG ' : '      ') + JSON.stringify({ format, value, own, sheetJs, libreOffice: libre }));
});
console.log(agree + ' of ' + cases.length + ' as LibreOffice shows them; ' + against + ' where it and SheetJS agree against ours.');
process.exitCode = against ? 1 : 0;
