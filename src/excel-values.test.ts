import { describe, expect, test } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { flattenTable, flattenWorkbook, readValues, resolveValue, shownValue, type ValueSet } from './values';
import { valueSpanAt } from './inline-syntax';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { valueCompletions, valueHoverMarkdown, findValueProblems } from './lsp/value-language';
import { scanValues } from './lsp/crossref-language';

const DOC = '/paper/paper.md';

function resolver(files: Record<string, string | Uint8Array>): EmbedResolver {
  return {
    readFile: path => {
      const file = files[path];
      return file === undefined ? null : typeof file === 'string' ? new TextEncoder().encode(file) : file;
    },
    resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
  };
}

/** A workbook of sheets, each of rows of cells, a cell a value or a value
 *  with its number format */
function workbook(sheets: Array<[name: string, rows: Array<Array<string | number | boolean | null | [number, string]>>]>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows.map(row => row.map(cell => Array.isArray(cell) ? cell[0] : cell)));
    rows.forEach((row, r) => row.forEach((cell, c) => {
      if (Array.isArray(cell)) ws[XLSX.utils.encode_cell({ r, c })].z = cell[1];
    }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

const RESULTS = workbook([
  ['Results', [
    ['Table 1. Model results'],
    ['term', 'estimate', 'share', 'p'],
    ['age', [41.237, '0.0'], [0.41237, '0.0%'], [0.0004, '0.000']],
    ['income', [1234567.891, '#,##0.00'], [0.05, '0%'], 0.333333333333],
    ['(Intercept)', [-2.5, '0.00'], null, 'n/a'],
  ]],
  ['Table 2', [
    ['Table 2. Sample'],
    ['group', 'n'],
    ['women', 1250],
    ['men', [1190, '#,##0']],
  ]],
]);

function excelSet(front: string, files: Record<string, string | Uint8Array> = {}): ValueSet {
  return readValues('---\n' + front + '\n---\n', DOC, resolver({ '/paper/results.xlsx': RESULTS, ...files }));
}

describe('Excel values', () => {
  const set = excelSet('values: results.xlsx header-row=2');

  test.each([
    ['age.estimate', {}, '41.2'],
    ['age.share', {}, '41.2%'],
    ['age.p', {}, '0.000'],
    ['income.estimate', {}, '1,234,567.89'],
    ['income.share', {}, '5%'],
    ['_Intercept_.estimate', {}, '-2.50'],
    ['_Intercept_.p', {}, 'n/a'],
    ['Results.age.estimate', {}, '41.2'],
    ['Table_2.women.n', {}, '1250'],
    ['Table_2.men.n', {}, '1,190'],
    ['Table_2.men', {}, '1,190'],
  ])('shows %s as Excel shows it', (key, options, shown) => {
    expect(shownValue(set, key, options).text).toBe(shown);
  });

  test.each([
    ['age.estimate', { digits: '2' }, '41.24'],
    ['age.share', { digits: '2' }, '41.24%'],
    ['age.share', { digits: '0' }, '41%'],
    ['income.estimate', { digits: '0' }, '1,234,568'],
    ['age.p', { digits: '4' }, '0.0004'],
  ])('rounds %s again from its value with %p', (key, options, shown) => {
    expect(shownValue(set, key, options).text).toBe(shown);
  });

  test('value-digits overrides the digits Excel shows, and digits=source restores them', () => {
    const rounded = excelSet('values: results.xlsx header-row=2\nvalue-digits: 3');
    expect(shownValue(rounded, 'age.estimate', {}).text).toBe('41.237');
    expect(shownValue(rounded, 'age.share', {}).text).toBe('41.237%');
    expect(shownValue(rounded, 'age.estimate', { digits: 'source' }).text).toBe('41.2');
  });

  test('the decimal mark and grouping apply to what Excel shows', () => {
    const comma = excelSet('values: results.xlsx header-row=2\nvalue-decimal-mark: comma\nvalue-digit-grouping: period');
    expect(shownValue(comma, 'age.estimate', {}).text).toBe('41,2');
    expect(shownValue(comma, 'income.estimate', {}).text).toBe('1.234.567,89');
  });

  test('reads cells by address, in the first sheet without its name, without regard to case', () => {
    expect(shownValue(set, 'B3', {}, 'cell').text).toBe('41.2');
    expect(shownValue(set, 'c3', {}, 'cell').text).toBe('41.2%');
    expect(shownValue(set, 'results.b3', {}, 'cell').text).toBe('41.2');
    expect(shownValue(set, 'Table_2.B4', {}, 'cell').text).toBe('1,190');
    expect(shownValue(set, 'A1', {}, 'cell').text).toBe('Table 1. Model results');
    expect(shownValue(set, 'B3', { digits: '3' }, 'cell').text).toBe('41.237');
    expect(shownValue(set, 'C5', {}, 'cell')).toEqual({});
    expect(shownValue(set, 'B3', {}).text).toBeUndefined();
  });

  test('without header-row, each sheet\'s title is passed over, and its cells keep their addresses', () => {
    const found = excelSet('values: results.xlsx');
    expect([...found.values.keys()]).toEqual([...set.values.keys()]);
    expect(shownValue(found, 'age.share', {}).text).toBe('41.2%');
    expect(shownValue(found, 'Table_2.men.n', {}).text).toBe('1,190');
    expect(shownValue(found, 'B3', {}, 'cell').text).toBe('41.2');
    expect(found.warnings).toEqual([]);
  });

  test('header-row=1 reads a title as the names', () => {
    const top = excelSet('values: results.xlsx header-row=1');
    expect(top.values.size).toBe(0);
  });

  test('passes over each sheet\'s title on its own, left of a table that starts in a later column', () => {
    const bytes = workbook([
      ['Plain', [['k', 'v'], ['a', 1]]],
      ['Offset', [['Table 3'], [null, 'Subgroup results'], [], [null, 'group', 'n'], [null, 'women', 5]]],
    ]);
    const read = readValues('---\nvalues: w.xlsx\n---\n', DOC, resolver({ '/paper/w.xlsx': bytes }));
    expect(shownValue(read, 'a.v', {}).text).toBe('1');
    expect(shownValue(read, 'Offset.women.n', {}).text).toBe('5');
    expect(read.sources.get('Offset.women.n')?.cell).toBe('Offset!C5');
  });

  test('a prefix goes before a cell\'s key too', () => {
    const prefixed = excelSet('values: results.xlsx prefix=m1 header-row=2');
    expect(shownValue(prefixed, 'm1.age.estimate', {}).text).toBe('41.2');
    expect(shownValue(prefixed, 'm1.B3', {}, 'cell').text).toBe('41.2');
    expect(shownValue(prefixed, 'm1.Table_2.B4', {}, 'cell').text).toBe('1,190');
  });

  test('a value\'s source is its cell, which has no line', () => {
    expect(set.sources.get('age.estimate')).toEqual({ file: '/paper/results.xlsx', line: -1, cell: 'Results!B3' });
    expect(set.sources.get('Table_2.men.n')).toEqual({ file: '/paper/results.xlsx', line: -1, cell: "'Table 2'!B4" });
    expect(set.cells.get('b3')?.source).toEqual({ file: '/paper/results.xlsx', line: -1, cell: 'Results!B3' });
    expect(set.warnings).toEqual([]);
  });

  test('shows a date, a yes/no and an error as Excel shows them, as text', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['k', 'v'], ['when', 45658], ['ok', true], ['bad', 0]]);
    ws.B2.z = 'yyyy-mm-dd';
    ws.B4 = { t: 'e', v: 0x2a, w: '#N/A' };
    XLSX.utils.book_append_sheet(wb, ws, 'S');
    const misc = readValues('---\nvalues: m.xlsx\n---\n', DOC, resolver({ '/paper/m.xlsx': new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) }));
    expect(['when.v', 'ok.v', 'bad.v'].map(key => misc.values.get(key))).toEqual([
      { kind: 'string', text: '2025-01-01' }, { kind: 'string', text: 'TRUE' }, { kind: 'string', text: '#N/A' },
    ]);
    expect(shownValue(misc, 'when.v', { digits: '2' }).warning).toBe('`when.v` is text, so `digits=2` doesn\'t apply.');
  });

  test('warns of a workbook it can\'t read', () => {
    const bad = excelSet('values: bad.xlsx', { '/paper/bad.xlsx': 'not a workbook' });
    expect(bad.warnings.length).toBe(1);
    expect(bad.warnings[0]).toStartWith('Values file bad.xlsx isn\'t valid Excel');
  });
});

describe('header-row', () => {
  test('names a CSV table\'s columns from the row it gives, with lines as the file has them', () => {
    const read = flattenTable('Table 1\nterm,est\nage,1.2\n', ',', 1);
    expect([...read.values].map(([key, { value, line }]) => [key, value.kind === 'missing' ? null : value.text, line]))
      .toEqual([['age', '1.2', 2], ['age.est', '1.2', 2]]);
    expect(read.cells?.get('B3')).toEqual({ value: { kind: 'number', text: '1.2' }, line: 2, heading: 'est' });
    expect(read.cells?.get('A1')).toEqual({ value: { kind: 'string', text: 'Table 1' }, line: 0 });
  });

  test.each([
    ['a title', 'Table 1\nterm,est\nage,1.2\n'],
    ['a title and a blank row', 'Table 1\n\nterm,est\nage,1.2\n'],
    ['a title and a subtitle', 'Table 1\nModel A\nterm,est\nage,1.2\n'],
    ['a title over names whose key column has none', 'Table 1\n,est\nage,1.2\n'],
    ['a title over names, over text', 'Table 1\nterm,est\nage,1.2\nsex,n/a\n'],
  ])('without header-row, passes over %s above a CSV table', (_name, text) => {
    expect(flattenTable(text, ',').values.get('age.est')?.value).toEqual({ kind: 'number', text: '1.2' });
  });

  test.each([
    ['a header whose key column has no name, as R\'s write.csv() writes', '"","x"\n"1",5\n', '1.x', '5'],
    ['a header of two columns', 'name,value\nn,100\n', 'n.value', '100'],
    ['a table one column wide', 'Table 1\nage\n', 'age', undefined],
    ['a header whose value column has no name', 'name,\nage,10\nheight,5\n', 'age.1', '10'],
    ['a header whose value column has no name, over starred numbers', 'estimate,\nage,0.21***\nsex,0.3\n', 'age.1', '0.21***'],
    ['a header whose value column has no name, over percents', 'name,\nage,41.2%\nsex,0.3\n', 'age.1', '41.2%'],
    ['a header whose value column has no name, over NA', 'name,\nage,NA\nsex,0.3\n', 'age.1', 'NA'],
    ['a header whose value column has no name, over grouped numbers', 'name,\nage,"1,190"\nsex,5\n', 'age.1', '1,190'],
    ['a header whose value column has no name, over text', 'name,\nage,high\nsex,low\n', 'age.1', 'high'],
    ['a header whose value column has no name, over text and then numbers', 'name,\nsite,Boston\nn,100\n', 'site.1', 'Boston'],
    ['a header of no names', ',\nage,10\nheight,5\n', 'age.1', '10'],
    ['a title Excel saved with empty fields', 'Table 1,,\nterm,est,\nage,1.2,\n', 'term.1', 'est'],
  ])('without header-row, keeps the first row of %s', (_name, text, key, shown) => {
    const value = flattenTable(text, ',').values.get(key)?.value;
    expect(value && value.kind !== 'missing' ? value.text : undefined).toBe(shown);
  });

  test('reads a CSV file\'s cells with {{< cell >}}', () => {
    const set = readValues('---\nvalues: m.csv header-row=2\n---\n', DOC, resolver({ '/paper/m.csv': 'Table 1\nterm,est\nage,1.25\n' }));
    expect(shownValue(set, 'age.est', {}).text).toBe('1.25');
    expect(shownValue(set, 'b3', { digits: '1' }, 'cell').text).toBe('1.3');
  });

  test('warns where it isn\'t a row number or the file isn\'t a table', () => {
    const set = readValues('---\nvalues: [m.csv header-row=x, v.json header-row=2]\n---\n', DOC, resolver({ '/paper/m.csv': 'a,b\nc,1\n', '/paper/v.json': '{"n": 1}' }));
    expect(set.warnings).toEqual([
      'Values file m.csv: header-row=x isn\'t a row number or none, so its first row past any title names its columns.',
      'Values file v.json isn\'t a table, so header-row= doesn\'t apply.',
    ]);
    expect(shownValue(set, 'c.b', {}).text).toBe('1');
    expect(shownValue(set, 'n', {}).text).toBe('1');
  });

  test('warns of an address two files have only where a cell shortcode names it', () => {
    const set = readValues('---\nvalues: [a.csv, b.csv]\n---\n', DOC, resolver({ '/paper/a.csv': 'x,y\nr,1\n', '/paper/b.csv': 'x,z\ns,2\n' }));
    expect(set.warnings).toEqual([]);
    for (const key of ['r', 's.z', 's']) expect(shownValue(set, key, {}).warning).toBeUndefined();
    expect(shownValue(set, 'b2', {}, 'cell')).toEqual({ text: '1', warning: 'Cell `b2` is in a.csv and in b.csv. The first is used; give one of them a prefix=.' });
    // Nor of the cells beside one, which are of its own file
    const beside = readValues('---\nvalues:\n  - a.csv\n  - b.csv\n  - m.csv prefix=m\n---\n', DOC, resolver({
      '/paper/a.csv': 'x,y,z\nr,1,2\n', '/paper/b.csv': 'x,y,z,w\ns,3,"(1, 5)",4\n', '/paper/m.csv': 'name,estimate,ci\nage,2,"(1, 3)"\n' }));
    expect(shownValue(beside, 'm.B2', { format: 'est-ci' }, 'cell').warning).toBeUndefined();
    expect(shownValue(beside, 'D2', { format: 'est-ci' }, 'cell').warning ?? '').not.toContain('is in');
    expect(shownValue(beside, 'b2', { format: 'est' }, 'cell').warning?.match(/is in/g)).toHaveLength(1);
    // One only the second has
    const longer = readValues('---\nvalues: [a.csv, b.csv]\n---\n', DOC, resolver({ '/paper/a.csv': 'x,y\nr,1\n', '/paper/b.csv': 'x,z\ns,2\nt,3\n' }));
    expect(shownValue(longer, 'B3', {}, 'cell')).toEqual({ text: '3' });
  });
});

describe('the cell shortcode', () => {
  test.each([
    ['{{< cell B2 >}}', 'B2', {}],
    ['{{< cell Results.b2 digits=1 >}}', 'Results.b2', { digits: '1' }],
  ])('reads %s', (src, key, options) => {
    expect(valueSpanAt(src, 0)).toEqual({ shortcode: 'cell', key, options, end: src.length });
  });

  test.each(['{{< cells B2 >}}', '{{< cellB2 >}}', '{{< cel B2 >}}'])('reads no shortcode in %s', src => {
    expect(valueSpanAt(src, 0)).toBeUndefined();
  });
});

describe('Excel values in Word', () => {
  const FRONT = '---\nvalues: results.xlsx header-row=2\n---\n\n';
  const files = resolver({ '/paper/results.xlsx': RESULTS });

  test('exports what Excel shows and imports the shortcodes back', async () => {
    const body = 'Age {{< var age.estimate >}}, share {{< var age.share digits=2 >}}, cell {{< cell Table_2.B4 >}}.';
    const { docx } = await convertMdToDocx(FRONT + body + '\n', { documentPath: DOC, embedResolver: files });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('41.2<');
    expect(xml).toContain('41.24%');
    expect(xml).toContain('1,190');
    expect((await convertDocx(docx)).markdown).toBe(FRONT + body + '\n');
  });
});

describe('Excel values in the editor', () => {
  const text = '---\nvalues: results.xlsx header-row=2\n---\n\nShare {{< cell c3 >}} and {{< cell Z9 >}}.\n';
  const set = readValues(text, DOC, resolver({ '/paper/results.xlsx': RESULTS }));

  test('completes cells by address without regard to case', () => {
    expect(valueCompletions(set, 'table_2.b', 'cell').items.map(item => [item.key, item.shown, item.where]))
      .toEqual([['Table_2.B2', 'n', "results.xlsx, 'Table 2'!B2"], ['Table_2.B3', '1250', "results.xlsx, 'Table 2'!B3"], ['Table_2.B4', '1,190', "results.xlsx, 'Table 2'!B4"]]);
  });

  test('hovers with the cell a value comes from', () => {
    const [usage] = scanValues(text);
    expect(usage).toMatchObject({ shortcode: 'cell', key: 'c3' });
    expect(valueHoverMarkdown(set, usage)).toBe('**41\\.2%**\n\n`c3` from results\\.xlsx, Results\\!C3');
  });

  test('warns of a cell no file gives', () => {
    expect(findValueProblems(text, set, scanValues(text), true).map(problem => problem.message))
      .toEqual(['Cell `Z9` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.']);
  });
});

describe('Excel values in the preview', () => {
  test('shows what Excel shows, with the cell it comes from on hover', async () => {
    const { createMarkdownItWithPlugin } = await import('./test-helpers');
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = resolver({ '/paper/results.xlsx': RESULTS });
    const text = '---\nvalues: results.xlsx header-row=2\n---\n\nShare {{< var age.share >}}, n {{< cell table_2.b4 >}}, gone {{< cell Q1 >}}.\n';
    const html = md.render(text, { currentDocument: DOC });
    expect(html).toContain('<span class="manuscript-markdown-value" title="age.share — results.xlsx, Results!C3">41.2%</span>');
    expect(html).toContain('<span class="manuscript-markdown-value" title="table_2.b4 — results.xlsx, \'Table 2\'!B4">1,190</span>');
    expect(html).toContain('title="Cell Q1 isn\'t in any file frontmatter `values:` lists"');
  });

  test('reads a workbook\'s bytes once, as the file cache gives them again unchanged on each render', () => {
    expect(flattenWorkbook(RESULTS, 1)).toBe(flattenWorkbook(RESULTS, 1));
    expect(flattenWorkbook(RESULTS)).not.toBe(flattenWorkbook(RESULTS, 1));
  });
});

describe('review fixes', () => {
  const book = (sheets: Parameters<typeof workbook>[0]) => (front: string) =>
    readValues('---\n' + front + '\n---\n', DOC, resolver({ '/paper/w.xlsx': workbook(sheets) }));

  test.each([
    [0.145, '0%', '15%'], [1.005, '0.00', '1.01'], [1.005, '0.00" mg/dL"', '1.01 mg/dL'], [0.145, '#.00', '.15'], [-0.145, '#.00', '-.15'], [0.999, '#.00', '1.00'], [12, '"Fig."0', 'Fig.12'], [0.145, '.00', '.15'], [0.145, '?.00', '.15'], [0.25, '"v."0.0', 'v.0.3'], [2.675, '0.00', '2.68'], [2.5, '0', '3'], [1234.565, '"$"#,##0.00', '$1,234.57'], [-1.005, '0.00;(0.00)', '(1.01)'],
  ])('shows %p in %s as Excel and LibreOffice do, %s', (raw, format, shown) => {
    const set = book([['S', [['k', 'v'], ['x', [raw, format]]]]])('values: w.xlsx');
    expect(shownValue(set, 'x.v', {}).text).toBe(shown);
  });

  test('keeps a format\'s literal text with digits=', () => {
    const set = book([['S', [['k', 'v'], ['x', [12, '"Fig."0']]]]])('values: w.xlsx');
    expect(shownValue(set, 'x.v', { digits: '2' })).toEqual({ text: 'Fig.12.00' });
    const escaped = book([['S', [['k', 'v'], ['x', [12, '"Fig"\\.0']]]]])('values: w.xlsx');
    expect(shownValue(escaped, 'x.v', { digits: '2' }).text).toBe('Fig.12.00');
    const nested = book([['S', [['k', 'v'], ['x', [12, '"Fig."??']]]]])('values: w.xlsx');
    expect(shownValue(nested, 'x.v', { digits: '2' }).text).toBe('Fig.12.00');
    const currency = book([['S', [['k', 'v'], ['x', [9.995, '0.00 $ "net"']]]]])('values: w.xlsx');
    expect(shownValue(currency, 'x.v', {}).text).toBe('10.00 $ net');
    expect(shownValue(currency, 'x.v', { digits: '3' })).toEqual({ text: '9.995 $ net' });
    expect(shownValue(currency, 'x.v', { digits: '1' })).toEqual({ text: '10.0 $ net' });
  });

  test('rounds a number with a unit that has blanks around it, and an accounting zero as its dash with any digits', () => {
    const set = book([['S', [['k', 'v', 'w'], ['x', [1.005, '0.00" kg "'], [0, '$#,##0.00;($#,##0.00);"-"']]]]])('values: w.xlsx');
    expect(shownValue(set, 'x.v', {}).text).toBe('1.01 kg');
    expect(shownValue(set, 'x.v', { digits: '3' }).text).toBe('1.005 kg');
    expect(shownValue(set, 'x.w', {}).text).toBe('-');
    expect(shownValue(set, 'x.w', { digits: '2' })).toEqual({ text: '-' });
    const more = book([['S', [['k', 'v', 'w'], ['x', [9.995, '0.00" kg" "net"'], [0, '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)']]]]])('values: w.xlsx');
    expect(shownValue(more, 'x.v', {}).text).toBe('10.00 kg net');
    expect(shownValue(more, 'x.v', { digits: '3' })).toEqual({ text: '9.995 kg net' });
    expect(shownValue(more, 'x.w', { digits: '2' })).toEqual({ text: '$-' });
    const fraction = book([['S', [['k', 'v'], ['x', [0.5, '# ?/?']]]]])('values: w.xlsx');
    expect(shownValue(fraction, 'x.v', { digits: '2' })).toEqual({ text: '1/2', warning: 'Its number format can\'t show it so, as a fraction can\'t show digits, or its grouping would be the decimal mark, so it shows as Excel shows it.' });
  });

  test('of two sheets whose names give the same keys, warns and uses the first\'s', () => {
    const set = book([['S', [['k', 'v']]], ['A B', [['k', 'v'], ['x', 1]]], ['A_B', [['k', 'v'], ['x', 2]]]])('values: w.xlsx');
    expect(shownValue(set, 'A_B.x.v', {}).text).toBe('1');
    expect(shownValue(set, 'A_B.B2', {}, 'cell').text).toBe('1');
    expect(set.warnings[0]).toBe('w.xlsx: Sheets `A B` and `A_B` give the same keys, as `A_B`; the first\'s are used.');
  });

  test('reads nothing of the later of two sheets whose names give the same keys', () => {
    const set = book([['S', [['k', 'v']]], ['A B', [['k', 'v'], ['item', null]]], ['A_B', [['k', 'v'], ['item', 42]]]])('values: w.xlsx');
    expect(shownValue(set, 'A_B.B2', {}, 'cell')).toEqual({});
    expect(set.values.has('A_B.item.v')).toBe(true);
    expect(shownValue(set, 'A_B.item.v', {}).text).toBeUndefined();
  });

  test.each([[0.5, '# ?/?', '1/2'], [0.25, '#.00', '.25'], [1.75, '# ?/?', '1 3/4']])('keeps %p in %s as Excel shows it, %s', (raw, format, shown) => {
    const set = book([['S', [['k', 'v'], ['x', [raw, format]]]]])('values: w.xlsx');
    expect(shownValue(set, 'x.v', {}).text).toBe(shown);
    expect(shownValue(set, 'x.v', { digits: 'source' }).text).toBe(shown);
  });

  test('the first sheet\'s keys without its name and a later sheet\'s that differ show the shortcode', () => {
    const set = book([['First', [['k', 'estimate'], ['age', 1]]], ['age', [['k', 'v'], ['estimate', 2]]]])('values: w.xlsx');
    expect(shownValue(set, 'age.estimate', {})).toEqual({ warning: 'Value `age.estimate` is given twice, at First!B2 and age!B2, as `1` and `2`, so it shows its shortcode.' });
    expect(shownValue(set, 'First.age.estimate', {}).text).toBe('1');
  });

  test('a title left of the table doesn\'t move the column of row keys', () => {
    const set = book([['S', [['Title'], [null, 'k', 'v'], [null, 'x', 7]]]])('values: w.xlsx header-row=2');
    expect(shownValue(set, 'x.v', {}).text).toBe('7');
  });

  test('warns where no sheet or table has the header row', () => {
    expect(book([['S', [['k', 'v'], ['x', 1]]]])('values: w.xlsx header-row=9').warnings).toEqual(['w.xlsx: No sheet has anything in row 9, so header-row= gives no keys.']);
    expect(flattenTable('k,v\nx,1\n', ',', 8).warnings).toEqual(['The table has no row 9, so header-row= gives no keys.']);
  });

  test('an empty CSV cell in the table is empty, not missing', () => {
    const set = readValues('---\nvalues: m.csv\n---\n', DOC, resolver({ '/paper/m.csv': 'k,v,w\nx,,1\n' }));
    expect(shownValue(set, 'B2', {}, 'cell')).toEqual({ warning: 'Cell `B2` is empty in its file.' });
  });

  test('export warns of a cell no file gives, though a key of its name is given', async () => {
    const { warnings } = await convertMdToDocx('---\nvalues: v.json\n---\n\nA {{< cell B2 >}}.\n', { documentPath: DOC, embedResolver: resolver({ '/paper/v.json': '{"B2": 1}' }) });
    expect(warnings).toContain('Cell `B2` isn\'t in any file frontmatter `values:` lists, so Word gets its shortcode as text.');
  });
});

describe('excelText', () => {
  const one = (raw: number, format: string, front = '', options: Record<string, string> = {}) => {
    const set = readValues('---\nvalues: w.xlsx\n' + front + '---\n', DOC, resolver({ '/paper/w.xlsx': workbook([['S', [['k', 'v'], ['x', [raw, format]]]]]) }));
    return shownValue(set, 'x.v', options);
  };
  const ACCOUNTING = '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)';

  test.each([
    [-0.001, ACCOUNTING, '$(0.00)'], [-0.004, '0.00;(0.00)', '(0.00)'], [-0.4, '0;(0)', '(0)'], [0.004, '0.00;-0.00;"zero"', '0.00'],
    [99.96, '[>=100]0;0.0', '100.0'], [4.999, '[<5]0.00" low";0.00" high"', '5.00 low'], [1e-8, '0.00000000', '0.00000001'],
    [1.005, '0.00E+00', '1.01E+00'], [1.25, '"Fig."General', 'Fig.1.25'],
  ])('picks the section by %p in %s before rounding, as Excel does: %s', (raw, format, shown) => {
    expect(one(raw, format).text).toBe(shown);
  });

  test.each([
    [1.4, '.00', { digits: '0' }, '1'],
    [1234.5, '#,##0.00', { digits: '25' }, '1,234.5000000000000000000000000'],
    [1.25, '"Fig."General', { digits: '1' }, 'Fig.1.3'],
    [1234.5, '0.00E+00', { digits: '0' }, '1E+03'],
    [0.145, '.00', { digits: '2' }, '.15'],
  ])('writes %p in %s with %p as %s', (raw, format, options, shown) => {
    expect(one(raw, format, '', options as Record<string, string>).text).toBe(shown);
  });

  test('sets the decimal mark and grouping on the number alone, adding groups a format lacks', () => {
    expect(one(1.25, '"Fig."General', 'value-decimal-mark: comma\n').text).toBe('Fig.1,25');
    expect(one(1234.2, '0.00', 'value-digit-grouping: space\n').text).toBe('1\u00a0234.20');
    expect(one(1234.2, '#,##0.00', 'value-digit-grouping: none\n').text).toBe('1234.20');
    expect(one(12345.67, '# ##0.00', 'value-decimal-mark: comma\n').text).toBe('12 345,67');
    expect(one(2.75, '# ?/?', 'value-decimal-mark: comma\n').text).toBe('2 3/4');
    expect(one(1.75, '# ?/?', 'value-digit-grouping: none\n').text).toBe('1 3/4');
    expect(one(12345.75, '# ?/?', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('12.345 3/4');
    expect(one(12345, '# ?/?', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('12.345');
    expect(one(0.5, '# ?/?', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('1/2');
    expect(one(0.9998, '# ???? / ????', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('4999 / 5000');
    expect(one(1234.5, '?/?', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('2469/2');
    expect(one(-2.75, '# ?/?', 'value-decimal-mark: comma\nvalue-digit-grouping: period\n').text).toBe('-2 3/4');
    expect(one(1234.5, '0.0 "x" 0', 'value-decimal-mark: comma\n').text).toBe(one(1234.5, '0.0 "x" 0').text!.replace('.', ','));
  });

  test('groups with a period where the decimal mark is a comma and grouping isn\'t set', () => {
    expect(one(1234.2, '#,##0.00', 'value-decimal-mark: comma\n')).toEqual({ text: '1.234,20' });
  });

  test.each([
    [-3.14, '0.00;0.00', {}, '3.14'],
    [0.1451, '#.0000', {}, ',1451'],
    [1567, '##0.0E+0', { digits: '0' }, '2E+3'],
    [12345, '##0.0E+0', { digits: '2' }, '12.35E+3'],
    [0.145, '0.00%', { digits: '15' }, '14.500000000000000%'],
    [1e24, '#,##0.00', {}, '1,000,000,000,000,000,000,000,000.00'],
    [12345, '# ##0.00', {}, '12 345.00'],
    [123456.789, '# ##0.00', { digits: '15' }, '123 456.789000000000000'],
    [1234567890123.456, '#,##0.000', { digits: '5' }, '1,234,567,890,123.46000'],
    [0.1234, '0.00E+00%', {}, '1.23E+01%'],
    [0, '0.00E+00', { digits: '0' }, '0E+00'],
    [0, '00.0E+0', {}, '00.0E+0'],
    [0, '##0.0E+0', {}, '0.0E+0'],
    [0, '##.0E+0', {}, '0.0E+0'],
  ])('writes %p in %s with %p as %s', (raw, format, options, shown) => {
    const front = format === '#.0000' ? 'value-decimal-mark: comma\nvalue-digit-grouping: period\n' : '';
    expect(one(raw, format, front, options as Record<string, string>).text).toBe(shown);
  });
});

describe('a workbook\'s conf.level cell', () => {
  test('gives its number, not its shown percent, as the level', () => {
    const book = workbook([['Results', [
      ['term', 'estimate', 'conf.low', 'conf.high', 'conf.level'],
      ['wt', -5.34, -6.29, -4.4, [0.9, '0%']],
      ['x', 1, 0, 2, [0.9, '0%']],
    ]]]);
    const set = readValues('---\nvalues: m.xlsx\n---\n', DOC, resolver({ '/paper/m.xlsx': book }));
    expect(shownValue(set, 'wt', { format: 'apa-ci' })).toEqual({ text: '-5.34, 90% CI [-6.29, -4.40]' });
    expect(shownValue(set, 'wt', { format: 'apa-ci', level: '95' }).warning).toBe('wt: The level is 95% but the interval is 90%.');
  });
});

describe('a workbook\'s column name given as a key', () => {
  test('is hinted under its sheet\'s name, and without it for the first sheet only', () => {
    const book = workbook([
      ['Results', [['term', 'estimate'], ['age', 41.2], ['income', 3.1]]],
      ['Table 2', [['group', 'n'], ['women', 1250], ['men', 1190]]],
    ]);
    const set = readValues('---\nvalues: m.xlsx\n---\n', DOC, resolver({ '/paper/m.xlsx': book }));
    const hint = (key: string) => resolveValue(set, key, {}).warnings[0];
    expect(hint('Results.estimate')).toContain('a row\'s value in it is its key and the column\'s, as `Results.age.estimate`.');
    expect(hint('estimate')).toContain('as `age.estimate`.');
    expect(hint('Table_2.n')).toContain('as `Table_2.women.n`.');
    expect(hint('n')).not.toContain('names a column');
  });
});
