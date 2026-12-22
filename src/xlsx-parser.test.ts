import { describe, it, expect } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { renderHtmlTable } from './embed-preprocess';
import { formatTableNumbers } from './table-number-format';
import { generalShows } from './value-meet';
import { formattedCell, MAX_XLSX_INFLATED, parseXlsx, readWorkbook, valueCell, valueWorkbook, workbookNames } from './xlsx-parser';

/** Build an XLSX buffer from a 2D array of cell values. */
function buildXlsx(data: string[][], opts?: {
  sheetName?: string;
  merges?: XLSX.Range[];
  extraSheets?: Array<{ name: string; data: string[][] }>;
  definedNames?: Array<{ name: string; ref: string; sheet: string; scope?: number }>;
}): Uint8Array {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(data);
  if (opts?.merges) {
    ws['!merges'] = opts.merges;
  }
  XLSX.utils.book_append_sheet(wb, ws, opts?.sheetName ?? 'Sheet1');
  if (opts?.extraSheets) {
    for (const extra of opts.extraSheets) {
      const extraWs = XLSX.utils.aoa_to_sheet(extra.data);
      XLSX.utils.book_append_sheet(wb, extraWs, extra.name);
    }
  }
  if (opts?.definedNames) {
    wb.Workbook = wb.Workbook || {};
    wb.Workbook.Names = opts.definedNames.map(dn => ({
      Name: dn.name,
      Sheet: dn.scope,
      Ref: `'${dn.sheet}'!${dn.ref}`,
    }));
  }
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(buf);
}

describe('a number shown in General', () => {
  // Numbers of each size, with few digits and many
  let state = 7;
  const next = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const numbers = [0, -0, 1e-7, 1e10, 1e11, 99999999999.5, ...Array.from({ length: 30 }, (_, k) => 10 ** k), 2e22, 1e21, 5e-324, 1e300, -9.950033318814055e-10, 0.0001, 0.00012345678912, 123456789, 1234567890, 0.12345678];
  for (let i = 0; i < 20_000; i++) {
    const sign = next() < 0.5 ? -1 : 1;
    numbers.push(sign * next() * 10 ** Math.floor(next() * 40 - 20), sign * Math.round(next() * 10 ** Math.floor(next() * 11)) / 10 ** Math.floor(next() * 12));
  }
  const cellOf = (v: number, z?: string): XLSX.CellObject => ({ t: 'n', v, ...(z ? { z } : {}), w: XLSX.SSF.format('General', v) });

  it('is read as its format would have it, without a look at the format', () => {
    for (const v of numbers) for (const z of [undefined, 'General']) expect({ v, z, ...valueCell(cellOf(v, z)) }).toEqual({ v, z, ...formattedCell(cellOf(v, z)) });
  });

  it('is told the same as a text or not only where its own text is or isn\'t', () => {
    let same = 0, not = 0;
    for (const v of numbers) {
      const { value } = valueCell(cellOf(v));
      const shown = (value as { text: string }).text;
      for (const text of [shown, String(v), v.toFixed(3), v.toPrecision(5), String(v * 1.00001), String(v * 1.01), ' ' + v, 'NA', '']) {
        const told = generalShows(v, text, 0, text.length);
        if (told === undefined) continue;
        if (told) same++;
        else not++;
        expect({ v, shown, text, told }).toEqual({ v, shown, text, told: text === shown });
      }
    }
    // Of 40,000 numbers' nine texts, most told so
    expect(same).toBeGreaterThan(18_000);
    expect(not).toBeGreaterThan(60_000);
  });
});

describe('parseXlsx', () => {
  it('parses a simple table from the first sheet', () => {
    const data = [
      ['Name', 'Age'],
      ['Alice', '30'],
      ['Bob', '25'],
    ];
    const buf = buildXlsx(data);
    const meta = parseXlsx(buf, { headers: 1 });

    expect(meta.rows.length).toBe(3);
    expect(meta.rows[0].header).toBe(true);
    expect(meta.rows[1].header).toBe(false);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('Name');
    expect(meta.rows[0].cells[1].runs[0].text).toBe('Age');
    expect(meta.rows[1].cells[0].runs[0].text).toBe('Alice');
  });

  it('selects a sheet by name', () => {
    const buf = buildXlsx([['A']], {
      sheetName: 'First',
      extraSheets: [{ name: 'Second', data: [['B'], ['C']] }],
    });
    const meta = parseXlsx(buf, { sheet: 'Second', headers: 1 });

    expect(meta.rows[0].cells[0].runs[0].text).toBe('B');
    expect(meta.rows[1].cells[0].runs[0].text).toBe('C');
  });

  it('selects a sheet by 1-based index', () => {
    const buf = buildXlsx([['A']], {
      sheetName: 'First',
      extraSheets: [{ name: 'Second', data: [['B']] }],
    });
    const meta = parseXlsx(buf, { sheet: '2', headers: 0 });

    expect(meta.rows[0].cells[0].runs[0].text).toBe('B');
  });

  it('uses a version number as a sheet name for both cells and local names', () => {
    const data = buildXlsx([['First']], {
      sheetName: 'First', extraSheets: [{ name: '1.0', data: [['Version']] }],
      definedNames: [
        { name: 'Costs', ref: '$A$1', sheet: 'First', scope: 0 },
        { name: 'Costs', ref: '$A$1', sheet: '1.0', scope: 1 },
      ],
    });
    const read = (sheet: string, range?: string) => parseXlsx(data, { sheet, range }).rows[0].cells[0].runs[0].text;
    expect([read('1.0'), read('1.0', 'Costs'), read('1', 'Costs'), read('02')]).toEqual(['Version', 'Version', 'First', 'Version']);
    const index = workbookNames(readWorkbook(data));
    expect(index.rangeRef('Costs', '1.0')).toBe("'1.0'!$A$1");
    expect(() => read('1e0')).toThrow('Sheet "1e0" not found');
  });

  it('auto-detects the bounding rectangle when no range specified', () => {
    // Create a sheet with data not starting at A1
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([]);
    // Place data at C3:D4
    XLSX.utils.sheet_add_aoa(ws, [['X', 'Y'], ['1', '2']], { origin: 'C3' });
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));

    const meta = parseXlsx(buf, { headers: 1 });
    expect(meta.rows.length).toBe(2);
    expect(meta.rows[0].cells.length).toBe(2);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('X');
  });

  it('respects an explicit cell range', () => {
    const data = [
      ['A', 'B', 'C'],
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
    ];
    const buf = buildXlsx(data);
    const meta = parseXlsx(buf, { range: 'B2:C3', headers: 0 });

    expect(meta.rows.length).toBe(2);
    expect(meta.rows[0].cells.length).toBe(2);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('2');
    expect(meta.rows[0].cells[1].runs[0].text).toBe('3');
    expect(meta.rows[1].cells[0].runs[0].text).toBe('5');
  });

  it.each(['b1:c2', '$B$1:$c$2', 'Report'])('reads lowercase column letters in %s', range => {
    const buf = buildXlsx([['A', 'B', 'C'], ['1', '2', '3']], {
      definedNames: [{ name: 'Report', ref: '$b$1:$c$2', sheet: 'Sheet1' }],
    });
    const { rows } = parseXlsx(buf, { range });
    expect(rows.map(row => row.cells.map(cell => cell.runs[0].text))).toEqual([['B', 'C'], ['2', '3']]);
  });

  it.each(['C3:A1', 'C1:A3', 'A3:C1'])('reads the rectangle between either pair of corners in %s', range => {
    const buf = buildXlsx([['A', 'B', 'C'], ['1', '2', '3'], ['4', '5', '6']]);
    const { rows } = parseXlsx(buf, { range });
    expect(rows.map(row => row.cells.map(cell => cell.runs[0].text))).toEqual([
      ['A', 'B', 'C'], ['1', '2', '3'], ['4', '5', '6'],
    ]);
    expect(() => parseXlsx(buf, { range: 'XFE3:A1' })).toThrow(/too large/);
  });

  it('resolves a named range', () => {
    const data = [
      ['A', 'B', 'C'],
      ['1', '2', '3'],
      ['4', '5', '6'],
    ];
    const buf = buildXlsx(data, {
      definedNames: [{ name: 'MyRange', ref: '$B$1:$C$2', sheet: 'Sheet1' }],
    });
    const meta = parseXlsx(buf, { range: 'MyRange', headers: 1 });

    expect(meta.rows.length).toBe(2);
    expect(meta.rows[0].header).toBe(true);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('B');
    expect(meta.rows[0].cells[1].runs[0].text).toBe('C');
  });

  it.each([["O'Brien", "O''Brien"], ['Sales!Final', 'Sales!Final']])('reads a named range on the sheet %s', (sheet, quoted) => {
    const buf = buildXlsx([['wrong sheet']], {
      extraSheets: [{ name: sheet, data: [['right sheet']] }],
      definedNames: [{ name: 'Report', ref: '$A$1', sheet: quoted }],
    });
    expect(parseXlsx(buf, { range: 'Report' }).rows[0].cells[0].runs[0].text).toBe('right sheet');
  });

  it.each(['$A$1*2', '$A$1,$A$3'])('rejects a defined expression %s instead of decoding it as an unrelated cell', ref => {
    const data = buildXlsx([['Rate']], { definedNames: [{ name: 'Result', ref, sheet: 'Sheet1' }] });
    expect(() => parseXlsx(data, { range: 'Result' })).toThrow(/single cell or rectangular range/);
    const index = workbookNames(readWorkbook(data));
    expect(() => index.rangeRef('Result')).toThrow(/single cell or rectangular range/);
  });

  it('does not substitute the selected sheet for a missing named range target', () => {
    const buf = buildXlsx([['wrong sheet']], {
      definedNames: [{ name: 'Report', ref: '$A$1', sheet: 'Missing' }],
    });
    expect(() => parseXlsx(buf, { range: 'Report' })).toThrow('Sheet "Missing" not found in workbook');
  });

  it('resolves names in the selected worksheet before workbook names in embeds and diagnostics', () => {
    const data = buildXlsx([['Jan']], {
      sheetName: 'Jan',
      extraSheets: [{ name: 'Feb', data: [['Feb']] }, { name: 'Mar', data: [['Mar']] }],
      definedNames: [
        { name: 'Results', ref: '$A$1', sheet: 'Jan', scope: 0 },
        { name: 'Results', ref: '$A$1', sheet: 'Mar' },
        { name: 'Results', ref: '$A$1', sheet: 'Feb', scope: 1 },
        { name: 'Costs', ref: '$A$1', sheet: 'Jan', scope: 1 },
      ],
    });
    const read = (sheet?: string, range = 'Results') => parseXlsx(data, { sheet, range }).rows[0].cells[0].runs[0].text;
    expect([read(), read('Feb'), read('2'), read('Mar')]).toEqual(['Jan', 'Feb', 'Feb', 'Mar']);
    // The sheet a name belongs to can differ from the sheet its cells are on.
    expect(read('Feb', 'Costs')).toBe('Jan');
    expect(() => read('Jan', 'Costs')).toThrow('Named range "Costs" not found');
    const index = workbookNames(readWorkbook(data));
    expect(index.rangeRef('Results', '3')).toBeDefined();
    expect(index.rangeRef('Costs')).toBeUndefined();
    expect(index.rangeRef('Costs', 'Feb')).toBeDefined();
    expect(index.rangeRef('Costs', '2')).toBeDefined();
    expect(index.rangeRef('Costs', 'Mar')).toBeUndefined();
  });

  it('keeps a local name ahead of a workbook name even when their case differs', () => {
    const data = buildXlsx([['Jan']], {
      sheetName: 'Jan', extraSheets: [{ name: 'Feb', data: [['Feb']] }],
      definedNames: [
        { name: 'Results', ref: '$A$1', sheet: 'Jan' },
        { name: 'RESULTS', ref: '$A$1', sheet: 'Feb', scope: 1 },
        { name: 'Costs', ref: '$A$1', sheet: 'JAN', scope: 1 },
      ],
    });
    const read = (sheet: string, range: string) => parseXlsx(data, { sheet, range }).rows[0].cells[0].runs[0].text;
    expect(read('Feb', 'Results')).toBe('Feb');
    expect(read('FEB', 'results')).toBe('Feb');
    expect(read('2', 'costs')).toBe('Jan');
    const index = workbookNames(readWorkbook(data));
    expect(index.hasSheet('feb')).toBe(true);
    expect(index.rangeRef('costs', 'FEB')).toBeDefined();
    expect(index.rangeRef('costs', 'Jan')).toBeUndefined();
  });

  it('checks repeated embed directives without scanning the workbook names again', () => {
    let reads = 0;
    const names = Array.from({ length: 200 }, (_, i) => ({
      get name() { reads++; return 'Range_' + i; },
      ref: 'Data!A1',
    }));
    const sheets = new Proxy([{ name: 'Data' }, { name: 'Sales' }], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const index = workbookNames({ sheets, names: () => names });
    expect(index.sheetCount).toBe(2);
    for (let i = 0; i < 200; i++) {
      expect(index.rangeRef('Range_199')).toBeDefined();
      expect(index.hasSheet('Sales')).toBe(true);
    }
    expect(index.rangeRef('missing')).toBeUndefined();
    expect(index.hasSheet('missing')).toBe(false);
    expect(reads).toBeLessThan(410);
  });

  it('resolves a named range that points to a different sheet', () => {
    const buf = buildXlsx([['Wrong']], {
      sheetName: 'First',
      extraSheets: [{ name: 'Second', data: [['Right'], ['Data']] }],
      definedNames: [{ name: 'CrossSheet', ref: '$A$1:$A$2', sheet: 'Second' }],
    });
    const meta = parseXlsx(buf, { range: 'CrossSheet', headers: 1 });

    expect(meta.rows.length).toBe(2);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('Right');
    expect(meta.rows[1].cells[0].runs[0].text).toBe('Data');
  });

  it.each([
    ['B2:D4', 2, 2],
    ['B1:D4', 2, 3],
    ['A2:D4', 3, 2],
    ['C3:D4', 1, 1],
  ] as const)('keeps columns in place where %s starts inside a merged cell', (range, width, height) => {
    const buf = buildXlsx([
      ['outside', '', '', 'D1'],
      ['', 'covered', '', 'D2'],
      ['', '', 'covered', 'D3'],
      ['A4', 'B4', 'C4', 'D4'],
    ], { merges: [XLSX.utils.decode_range('A1:C3')] });
    const { rows } = parseXlsx(buf, { range, headers: 0 });
    const blank = rows[0].cells[0];
    expect(blank.runs).toEqual([{ type: 'text', text: '' }]);
    expect(blank.source).toBeUndefined();
    expect(blank.colspan ?? 1).toBe(width);
    expect(blank.rowspan ?? 1).toBe(height);
    expect(rows[0].cells[1].runs[0].text).toBe('D' + (4 - height));
    expect(rows.at(-1)!.cells).toHaveLength(width + 1);
  });

  it('handles merged cells with colspan', () => {
    const data = [
      ['Merged', '', 'C'],
      ['1', '2', '3'],
    ];
    const buf = buildXlsx(data, {
      merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }], // A1:B1 merged
    });
    const meta = parseXlsx(buf, { headers: 1 });

    expect(meta.rows[0].cells[0].colspan).toBe(2);
    expect(meta.rows[0].cells[0].runs[0].text).toBe('Merged');
    // The merged cell should only produce one cell in the row, not two
    // Total cells in header row: the merged cell + C = 2 logical cells
    expect(meta.rows[0].cells.length).toBe(2);
  });

  it('handles merged cells with rowspan', () => {
    const data = [
      ['Header', 'Value'],
      ['Span', '1'],
      ['', '2'],
    ];
    const buf = buildXlsx(data, {
      merges: [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }], // A2:A3 merged
    });
    const meta = parseXlsx(buf, { headers: 1 });

    expect(meta.rows[1].cells[0].rowspan).toBe(2);
    expect(meta.rows[1].cells[0].runs[0].text).toBe('Span');
    // Row 3 should not have the merged cell
    expect(meta.rows[2].cells.length).toBe(1); // only the Value column
  });

  it('handles merged cells with both colspan and rowspan', () => {
    const data = [
      ['Merged', '', 'C'],
      ['', '', 'D'],
      ['E', 'F', 'G'],
    ];
    const buf = buildXlsx(data, {
      merges: [{ s: { r: 0, c: 0 }, e: { r: 1, c: 1 } }], // A1:B2 merged
    });
    const meta = parseXlsx(buf, { headers: 0 });

    expect(meta.rows[0].cells[0].colspan).toBe(2);
    expect(meta.rows[0].cells[0].rowspan).toBe(2);
  });

  it('defaults to headers=1 when not specified', () => {
    const data = [
      ['Name', 'Age'],
      ['Alice', '30'],
    ];
    const buf = buildXlsx(data);
    const meta = parseXlsx(buf);

    expect(meta.rows[0].header).toBe(true);
    expect(meta.rows[1].header).toBe(false);
  });

  it('throws for non-existent sheet name', () => {
    const buf = buildXlsx([['A']]);
    expect(() => parseXlsx(buf, { sheet: 'NonExistent' })).toThrow();
  });

  it('throws for out-of-range sheet index', () => {
    const buf = buildXlsx([['A']]);
    expect(() => parseXlsx(buf, { sheet: '99' })).toThrow();
  });

  it('throws for non-existent named range', () => {
    const buf = buildXlsx([['A']]);
    expect(() => parseXlsx(buf, { range: 'DoesNotExist' })).toThrow();
  });

  it('handles numeric cell values', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['Count'], [42], [3.14]]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));

    const meta = parseXlsx(buf, { headers: 1 });
    expect(meta.rows[1].cells[0].runs[0].text).toBe('42');
    expect(meta.rows[2].cells[0].runs[0].text).toBe('3.14');
  });

  it('preserves Excel display text and typed numeric metadata', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Value', 'Percent'], [12.345, 0.12345]]);
    ws.A2.z = '#,##0.00';
    ws.B2.z = '0.00%';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const meta = parseXlsx(new Uint8Array(bytes));
    expect(meta.rows[1].cells[0].runs[0].text).toBe('12.35');
    expect(meta.rows[1].cells[0].source).toMatchObject({ kind: 'number', rawValue: 12.345, sourceFormat: '#,##0.00' });
    expect(meta.rows[1].cells[1].runs[0].text).toBe('12.35%');
    expect(meta.rows[1].cells[1].source).toMatchObject({ kind: 'percent', rawValue: 0.12345 });
  });

  it('rounds displayed Excel numbers without leaving a decimal point or duplicating a minus sign', () => {
    const ws = XLSX.utils.aoa_to_sheet([[0.5, -123, 0.145, 1234]]);
    ws.A1.z = '#.0';
    ws.B1.z = '$0.00';
    ws.C1.z = '0.0%';
    ws.D1.z = '0.000E+00';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    const html = renderHtmlTable(parseXlsx(bytes, { headers: 0 }));
    const displayed = (digits: number) => [...formatTableNumbers(html, { digits }).output.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1]);
    expect(displayed(0)).toEqual(['1', '-$123', '15%', '1E+3']);
    expect(displayed(2)).toEqual(['0.50', '-$123.00', '14.50%', '1.23E+3']);
  });

  it('keeps literal thresholds and group labels when rounding neighboring Excel values', () => {
    const ws = XLSX.utils.aoa_to_sheet([[2, 0.0007, 0, 12.345, 1.234]]);
    ws.A1.z = ws.D1.z = '[<5]"<5";0';
    ws.B1.z = '[<0.01]"p<0.01";0.00';
    ws.C1.z = '0;-0;"Group 1"';
    ws.E1.z = 'General';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stats');
    const bytes = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const html = renderHtmlTable(parseXlsx(bytes, { headers: 0 }));
    const output = formatTableNumbers(html, { digits: 2, decimalMark: 'comma' }).output;
    expect([...output.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1]))
      .toEqual(['&lt;5', 'p&lt;0.01', 'Group 1', '12,35', '1,23']);
    expect(html).not.toContain('data-mm-raw="2"');
  });

  it('keeps a decimal-looking Excel label when rounding a real number to zero digits', () => {
    const ws = XLSX.utils.aoa_to_sheet([[2, 1.5]]);
    ws.A1.z = '[<5]"1.5";0';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stats');
    const bytes = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const html = renderHtmlTable(parseXlsx(bytes, { headers: 0 }));
    const output = formatTableNumbers(html, { digits: 0 }).output;
    expect([...output.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1])).toEqual(['1.5', '2']);
  });

  it('classifies boolean and scientific cells', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Flag', 'Value'], [true, 12345]]);
    ws.B2.z = '0.00E+00';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
    expect(meta.rows[1].cells[0].source?.kind).toBe('boolean');
    expect(meta.rows[1].cells[1].source).toMatchObject({ kind: 'scientific', rawValue: 12345 });
  });

  it('preserves cell-kind precedence for overlapping formats', () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['Boolean', 'Date', 'Percent', 'Scientific', 'Currency', 'Identifier', 'Number'],
      [true, 2, 0.12, 1234, 12, 12, 12],
    ]);
    ws.A2.z = '0.00';
    ws.B2.z = 'mm-dd%';
    ws.C2.z = '0.00E+00%';
    ws.D2.z = '$0.00E+00';
    ws.E2.z = '$0000';
    ws.F2.z = '0000';
    ws.G2.z = '0';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
    expect(meta.rows[1].cells.map(cell => cell.source?.kind)).toEqual([
      'boolean',
      'date',
      'percent',
      'scientific',
      'currency',
      'identifier',
      'number',
    ]);
  });

	it('classifies multi-part zero masks as identifiers', () => {
    const ws = XLSX.utils.aoa_to_sheet([['ID'], [123456789]]);
    ws.A2.z = '000-00-0000';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
    expect(meta.rows[1].cells[0].source?.kind).toBe('identifier');
    expect(meta.rows[1].cells[0].source?.rawValue).toBeUndefined();
  });

	it('classifies active multi-section zero-padding masks as identifiers', () => {
		const ws = XLSX.utils.aoa_to_sheet([['ID'], [12]]);
		ws.A2.z = '0000;[Red]-0000';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('identifier');
	});

	it('classifies the standard integer zero format as numeric', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Value'], [12]]);
		ws.A2.z = '0';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source).toMatchObject({ kind: 'number', rawValue: 12, sourceFormat: '0' });
	});

	it('classifies Unicode currency formats as currency', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Value'], [12]]);
		ws.A2.z = '₹#,##0.00';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('currency');
	});

	it('does not classify Excel color directives as currency', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Value'], [0]]);
		ws.A2.z = '[RED]0.00;[RED]-0.00;[RED]-';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('number');
	});

	it('ignores quoted percent, scientific, and unit literals', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Percent literal', 'Scientific literal', 'Unit'], [0.1234, 12, 3]]);
		ws.A2.z = '0.00"%"';
		ws.B2.z = '0"E+00"';
		ws.C2.z = '0.00 "kg"';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		for (const cell of meta.rows[1].cells) expect(cell.source?.kind).toBe('number');
	});

	it('classifies semantics from the active numeric format section', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Positive', 'Negative'], [0.123, -0.123]]);
		ws.A2.z = '0.0;0.0%';
		ws.B2.z = '0.0;0.0%';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('number');
		expect(meta.rows[1].cells[1].source?.kind).toBe('percent');
	});

	it('supports leading-decimal conditional thresholds', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Value'], [0.25]]);
		ws.A2.z = '[>.5]0.0;0.0%';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('percent');
	});

	it('detects dates only from the active numeric format section', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Value'], [2]]);
		ws.A2.z = '[>=1]0.0;mm-dd';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source).toMatchObject({ kind: 'number', rawValue: 2 });
	});

	it('protects zero placeholders backed by date formats', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Date'], [0]]);
		ws.A2.z = 'mm-dd-yyyy;mm-dd-yyyy;-';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('date');
	});

	it('protects elapsed-time bracket formats', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Hours', 'Minutes', 'Seconds'], [1.5, 1.5, 1.5]]);
		ws.A2.z = '[h]'; ws.B2.z = '[m]'; ws.C2.z = '[s]';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		for (const cell of meta.rows[1].cells) expect(cell.source?.kind).toBe('date');
	});

	it('protects active conditional elapsed-time sections at zero', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Minutes'], [0]]);
		ws.A2.z = '[>=1]0.0;[m]';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('date');
	});

	it('classifies phone-style zero masks as identifiers', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Phone'], [1234567890]]);
		ws.A2.z = '(000) 000-0000';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('identifier');
	});

	it('classifies zero placeholders from the positive semantic section', () => {
		const ws = XLSX.utils.aoa_to_sheet([['Currency', 'Percent'], [0, 0]]);
		ws.A2.z = '$0.00;($0.00);-';
		ws.B2.z = '0.0%;(0.0%);-';
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
		const meta = parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
		expect(meta.rows[1].cells[0].source?.kind).toBe('currency');
		expect(meta.rows[1].cells[1].source?.kind).toBe('percent');
	});

  it('preserves raw cell content (escaping deferred to renderRuns)', () => {
    const data = [
      ['Header'],
      ['<0.05'],
      ['a & b'],
      ['"quoted"'],
    ];
    const buf = buildXlsx(data);
    const meta = parseXlsx(buf, { headers: 1 });

    expect(meta.rows[1].cells[0].runs[0].text).toBe('<0.05');
    expect(meta.rows[2].cells[0].runs[0].text).toBe('a & b');
    expect(meta.rows[3].cells[0].runs[0].text).toBe('"quoted"');
  });

  it('handles empty cells as empty text', () => {
    const data = [
      ['A', 'B'],
      ['', '1'],
      ['2', ''],
    ];
    const buf = buildXlsx(data);
    const meta = parseXlsx(buf, { headers: 1 });

    expect(meta.rows[1].cells[0].runs[0].text).toBe('');
    expect(meta.rows[2].cells[1].runs[0].text).toBe('');
  });
});

describe('parseXlsx size limits', () => {
  it('rejects a range larger than the cell limit before reading it', () => {
    const buf = buildXlsx([['a']]);
    const start = performance.now();
    expect(() => parseXlsx(buf, { range: 'A1:XFD1048576' })).toThrow(/too large/);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('rejects an auto-detected range spanning distant cells', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['a']]);
    ws['Z100000'] = { t: 's', v: 'z' };
    ws['!ref'] = 'A1:Z100000';
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    expect(() => parseXlsx(buf)).toThrow(/too large/);
  });

  it('reads a small range quickly despite a sheet-sized merge', () => {
    const buf = buildXlsx([['a', 'b'], ['c', 'd']], {
      merges: [{ s: { r: 0, c: 0 }, e: { r: 1048575, c: 16383 } }],
    });
    const start = performance.now();
    const meta = parseXlsx(buf, { range: 'A1:B2' });
    expect(performance.now() - start).toBeLessThan(2000);
    // The merge covers every other cell of the range
    expect(meta.rows.map(r => r.cells.length)).toEqual([1, 0]);
    // Spans are cut to the range, so export pads no row past it
    expect(meta.rows[0].cells[0].colspan).toBe(2);
    expect(meta.rows[0].cells[0].rowspan).toBe(2);
  });

  it('rejects a range past the last row or column a sheet can have', () => {
    const buf = buildXlsx([['a']]);
    expect(() => parseXlsx(buf, { range: 'A99999999999999999:A99999999999999999' })).toThrow(/too large/);
    expect(() => parseXlsx(buf, { range: 'XFE1:XFE1' })).toThrow(/too large/);
  });

  it('rejects a workbook that inflates past the budget', async () => {
    const zip = await JSZip.loadAsync(buildXlsx([['a']]));
    zip.file('xl/worksheets/sheet1.xml', new Uint8Array(MAX_XLSX_INFLATED + 1).fill(32));
    const buf = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
    expect(buf.length).toBeLessThan(2_000_000);
    expect(() => parseXlsx(buf)).toThrow(/too large/);
  }, 120_000);

  it('rejects a workbook whose stored parts pass the budget', async () => {
    const zip = await JSZip.loadAsync(buildXlsx([['a']]));
    zip.file('xl/worksheets/sheet1.xml', new Uint8Array(MAX_XLSX_INFLATED + 1).fill(32), { compression: 'STORE' });
    const buf = await zip.generateAsync({ type: 'uint8array' });
    expect(() => parseXlsx(buf)).toThrow(/too large/);
  }, 120_000);
});

describe('a values file\'s workbook', () => {
  // A workbook of four cells, `name` padded with `size` bytes
  const padded = async (size: number, name = 'xl/worksheets/sheet1.xml') => {
    const zip = await JSZip.loadAsync(buildXlsx([['key', 'value'], ['x', '1']]));
    const part = await zip.file(name)?.async('uint8array') ?? new Uint8Array();
    const data = new Uint8Array(part.length + size).fill(32);
    data.set(part);
    zip.file(name, data);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
  };

  it('may inflate to MAX_XLSX_INFLATED, as an embed\'s may', async () => {
    const data = await padded(MAX_XLSX_INFLATED - 100_000);
    expect(parseXlsx(data).rows.length).toBe(2);
    expect(valueWorkbook(data).sheets[0].cols.length).toBe(4);
  }, 120_000);

  it('is refused past it, counting only the parts that are read', async () => {
    const data = await padded(MAX_XLSX_INFLATED + 1);
    expect(() => valueWorkbook(data)).toThrow(/too large/);
    const picture = await padded(MAX_XLSX_INFLATED + 1, 'xl/media/image1.png');
    expect(valueWorkbook(picture).sheets[0].cols.length).toBe(4);
  }, 120_000);
});

describe('readWorkbook\'s charge to a document\'s input', () => {
  const tryRead = (data: Uint8Array, input: { left: number }) => { try { readWorkbook(data, input); } catch { /* charged either way */ } };

  it('leaves later embeds the input a workbook past its own limit didn\'t take', async () => {
    // Refused past MAX_XLSX_INFLATED, it spent all of the document's input
    const zip = await JSZip.loadAsync(buildXlsx([['a']]));
    zip.file('xl/worksheets/sheet1.xml', new Uint8Array(MAX_XLSX_INFLATED + 1).fill(32));
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
    const input = { left: 512 * 1024 * 1024 };
    tryRead(data, input);
    expect(input.left).toBeGreaterThan(400 * 1024 * 1024);
  }, 120_000);

  it('charges stored parts with inflated ones', async () => {
    // Stored parts weren't counted, so a workbook of both cost about half
    const zip = new JSZip();
    zip.file('a.xml', new Uint8Array(1_000_000).fill(32), { compression: 'STORE' });
    zip.file('b.xml', new Uint8Array(1_000_000).fill(32), { compression: 'DEFLATE' });
    const data = await zip.generateAsync({ type: 'uint8array' });
    const input = { left: 10_000_000 };
    tryRead(data, input);
    expect(10_000_000 - input.left).toBeGreaterThanOrEqual(2_000_000);
  });

  it('charges what an archive inflated before a part of it failed', async () => {
    // Its first part inflated, then its second failed: only its own bytes
    // were charged, so each copy inflated the first again
    const zip = new JSZip();
    zip.file('a.xml', new Uint8Array(2_000_000).fill(32));
    zip.file('b.xml', 'x'.repeat(1000));
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    // b.xml's data, past its local header, made an invalid deflate block
    const second = Buffer.from(data).indexOf(Buffer.from('PK\x03\x04', 'latin1'), 4);
    const start = second + 30 + data[second + 26] + data[second + 28];
    data.fill(0xff, start, start + 4);
    const input = { left: 10_000_000 };
    tryRead(data, input);
    expect(10_000_000 - input.left).toBeGreaterThanOrEqual(2_000_000);
  });

  it('charges an archive it can\'t read its own bytes', () => {
    // An unreadable archive cost nothing, so each copy was checked again
    const data = new Uint8Array(5000).fill(1);
    data.set([0x50, 0x4b, 0x03, 0x04]);
    const input = { left: 10_000_000 };
    tryRead(data, input);
    expect(input.left).toBe(10_000_000 - 5000);
  });
});

describe('a small workbook with one long shared string in many cells', () => {
  const book = (cells: number, format: string) => {
    const sheet: XLSX.WorkSheet = { '!ref': 'A1:A' + cells };
    for (let r = 1; r <= cells; r++) sheet['A' + r] = { t: 's', v: 'x'.repeat(32_767), z: format };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'S');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true, bookSST: true }));
  };

  it('shows it as it is where its format would write it hundreds of times', () => {
    const table = parseXlsx(book(8, '0;0;0;' + '@'.repeat(240)));
    expect(table.rows.map(({ cells }) => cells[0].runs[0].text.length)).toEqual(Array(8).fill(32_767));
  });

  it('is refused as its cells are made, past the characters a document\'s embeds may write', () => {
    for (const format of ['0;0;0;' + '@'.repeat(240), '"n"@', 'General']) {
      const data = book(20_000, format);
      expect(data.length).toBeLessThan(400_000);
      const start = performance.now();
      expect(() => parseXlsx(data)).toThrow('would write more than 64 million characters');
      expect(performance.now() - start).toBeLessThan(6000);
    }
  });
});

it('gives a table\'s numbers their digits in time in their formats\' lengths', () => {
  for (const code of [','.repeat(900) + '0a', '['.repeat(900) + '0', '[$'.repeat(450) + '0,', '[$'.repeat(449) + '-]0;0;"-"']) {
    const sheet: XLSX.WorkSheet = { '!ref': 'A1:A300' };
    for (let r = 1; r <= 300; r++) sheet['A' + r] = { t: 'n', v: code.endsWith('"') ? 0 : r + 0.25, z: code };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'S');
    const table = renderHtmlTable(parseXlsx(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))));
    const start = performance.now();
    formatTableNumbers(table, { digits: 1 });
    // Under 0.1 s, where the commas read again from each took over 10
    expect(performance.now() - start).toBeLessThan(6000);
  }
});
