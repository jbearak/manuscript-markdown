import { describe, expect, test } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import { writeDta } from '@jbearak/dta-parser';
import { readValues, roundedNumber, shownValue } from './values';
import { decimalsForSig, plainDecimal, specOf } from './value-styles';

// broom::tidy(model, conf.int = TRUE), with a share column
const CSV = 'term,estimate,std.error,statistic,p.value,conf.low,conf.high,share\n'
  + 'age,0.2134,0.05,4.1,2.56545851198374e-20,0.11,0.31,0.4123\n'
  + 'sex,-0.051,0.02,-2.5,0.0349,-0.09,-0.012,0.05\n'
  + 'hi,1.005,1,1,0.99996,0.125,2,1\n';
const files = (data: string | Uint8Array, name = 'm.csv') => ({
  resolveRelative: (_: string, relative: string) => relative,
  readFile: (file: string) => file === name ? (typeof data === 'string' ? new TextEncoder().encode(data) : data) : null,
});
const read = (frontmatter = '', data: string | Uint8Array = CSV, name = 'm.csv') =>
  readValues('---\nvalues: ' + name + '\n' + frontmatter + '---\n', '/paper/paper.md', files(data, name));

describe('style=p', () => {
  test.each([
    ['age.p.value', {}, '< 0.001'],
    ['sex.p.value', {}, '0.035'],
    ['hi.p.value', {}, '> 0.999'],
    ['sex.p.value', { digits: '2' }, '0.03'],
    ['age.p.value', { digits: '2' }, '< 0.01'],
    ['sex.p.value', { 'leading-zero': 'no' }, '.035'],
    ['age.p.value', { 'leading-zero': 'no' }, '< .001'],
  ])('%s %p is %s', (key: string, options: Record<string, string>, text: string) => {
    expect(shownValue(read(), key, { style: 'p', ...options })).toEqual({ text });
  });

  test('never shows a number that isn\'t a p-value', () => {
    expect(shownValue(read(), 'sex.estimate', { style: 'p' })).toEqual({ warning: '`-0.051` isn\'t a p-value, from 0 to 1, so it shows its shortcode.' });
  });
});

describe('style=percent and sig=', () => {
  test('a proportion as a percent, rounded after it\'s scaled', () => {
    expect(shownValue(read(), 'age.share', { style: 'percent' })).toEqual({ text: '41.23%' });
    expect(shownValue(read(), 'age.share', { style: 'percent', digits: '1' })).toEqual({ text: '41.2%' });
    expect(shownValue(read(), 'hi.share', { style: 'percent', digits: '0' })).toEqual({ text: '100%' });
  });

  test('significant digits', () => {
    expect(shownValue(read(), 'age.estimate', { sig: '2' })).toEqual({ text: '0.21' });
    expect(shownValue(read(), 'sex.conf.high', { sig: '1' })).toEqual({ text: '-0.01' });
    expect(decimalsForSig('12345', 2)).toBe(-3);
    expect(decimalsForSig('0.0012', 2)).toBe(4);
  });

  test('a workbook\'s and a data set\'s full value', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['term', 'share'], ['age', 0.41234]]), 'S');
    const xlsx = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    expect(shownValue(read('', xlsx, 'w.xlsx'), 'age.share', { style: 'percent', digits: '1' })).toEqual({ text: '41.2%' });
    const dta = writeDta({ variables: [{ name: 'term', type: 'str8', values: ['age'] }, { name: 'p', type: 'double', format: '%9.3f', values: [0.00004] }] });
    expect(shownValue(read('', dta, 'd.dta'), 'age.p', { style: 'p' })).toEqual({ text: '< 0.001' });
  });

  test('an option it can\'t read shows the shortcode', () => {
    expect(shownValue(read(), 'age.estimate', { style: 'pct' })).toEqual({ warning: '`style=pct` isn\'t p, p2, gtsummary, percent or sci, so `age.estimate` shows its shortcode.' });
    expect(shownValue(read(), 'age.estimate', { sig: '0' }).text).toBeUndefined();
    expect(shownValue(read(), 'age.estimate', { 'leading-zero': 'maybe' }).text).toBeUndefined();
  });

  test('on text, it doesn\'t apply', () => {
    expect(shownValue(read('', '{"label": "Women"}', 'r.json'), 'label', { style: 'p' })).toEqual({ text: 'Women', warning: '`label` is text, so `style=p` doesn\'t apply.' });
  });
});

describe('a number in scientific notation', () => {
  test('is warned of, unless digits or a style writes it as a decimal', () => {
    expect(shownValue(read(), 'age.p.value', {}).warning).toBe('`2.56545851198374e-20` is in scientific notation. Add digits=, or style=p for a p-value, to write it as a decimal.');
    const set = read('value-format-raw: "{est} ({p.value})"\n');
    expect(shownValue(set, 'age', { format: 'raw' }).warning).toContain('`2.56545851198374e-20` is in scientific notation.');
    expect(shownValue(read(), 'age.p.value', { digits: '3' })).toEqual({ text: '0.000', warning: '`2.56545851198374e-20` rounds to 0.000 with 3 digits. Add style=sci, or style=p for a p-value, to show it.' });
  });
});

describe('the document\'s settings', () => {
  const set = read('value-leading-zero: false\nvalue-minus-sign: minus\nvalue-rounding: half-even\n');

  test('drop a leading zero, write a true minus, and round a tie to even', () => {
    expect(shownValue(set, 'sex.estimate', {})).toEqual({ text: '\u2212.051' });
    expect(shownValue(set, 'hi.conf.low', { digits: '2' })).toEqual({ text: '.12' });
    expect(shownValue(set, 'sex.estimate', { 'leading-zero': 'yes' })).toEqual({ text: '\u22120.051' });
    expect(shownValue(set, 'sex', { format: 'est-ci' })).toEqual({ text: '\u2212.051 (\u2212.09 to \u2212.012)' });
  });

  test('half-up is the default, and a setting it can\'t read is warned of', () => {
    expect(shownValue(read(), 'hi.conf.low', { digits: '2' })).toEqual({ text: '0.13' });
    expect(read('value-rounding: bankers\nvalue-minus-sign: en\nvalue-leading-zero: no\n').warnings).toEqual([
      'value-rounding must be half-up or half-even.', 'value-minus-sign must be source, hyphen or minus.', 'value-leading-zero must be true or false.',
    ]);
  });

  test('round half-even only on an exact tie', () => {
    expect(roundedNumber('0.125', 2, true)).toBe('0.12');
    expect(roundedNumber('0.135', 2, true)).toBe('0.14');
    expect(roundedNumber('0.1251', 2, true)).toBe('0.13');
    expect(roundedNumber('2.5', 0, true)).toBe('2');
  });
});

describe('a placeholder\'s own format', () => {
  const templates = 'value-format-apa: "{est:2}, 95% CI [{lo:2}, {hi:2}], p = {p.value:p,leading-zero=no}"\n'
    + 'value-format-nejm: "{est:2} (95% CI, {lo:2} to {hi:2}); P={p.value:p}"\n'
    + 'value-format-both: "{est} or {est:1}"\n';

  test('APA and NEJM styles, an = before a p-value below what it shows becoming <', () => {
    const set = read(templates);
    expect(shownValue(set, 'age', { format: 'apa' })).toEqual({ text: '0.21, 95% CI [0.11, 0.31], p < .001' });
    expect(shownValue(set, 'sex', { format: 'apa' })).toEqual({ text: '-0.05, 95% CI [-0.09, -0.01], p = .035' });
    expect(shownValue(set, 'age', { format: 'nejm' })).toEqual({ text: '0.21 (95% CI, 0.11 to 0.31); P<0.001' });
    expect(shownValue(set, 'hi', { format: 'nejm' }).text).toBe('1.01 (95% CI, 0.13 to 2.00); P>0.999');
  });

  test('one placeholder in two formats', () => {
    expect(shownValue(read(templates), 'age', { format: 'both' })).toEqual({ text: '0.2134 or 0.2' });
  });

  test('a format it can\'t read is the template\'s error', () => {
    expect(specOf('p,2')).toEqual({ digits: 2, style: { style: 'p' } });
    expect(specOf('source,sig=3')).toEqual({ digits: 'source', style: { sig: 3 } });
    expect(typeof specOf('bold')).toBe('string');
    expect(typeof specOf('sig=2=bad')).toBe('string');
    const set = read('value-format-bad: "{est:bold}"\n');
    expect(set.warnings[0]).toStartWith('value-format-bad: {est:bold}: `bold` isn\'t a placeholder format');
  });

  test('a packed estimate takes a style signed, keeping its stars, and a percent takes none', () => {
    const packed = (cell: string, format: string) => shownValue(read('value-format-x: "' + format + '"\n', 'term,result\nage,' + cell + '\n'), 'age', { format: 'x' });
    expect(packed('0.0004** (0.0001 to 0.003)', '{est:p}')).toEqual({ text: '< 0.001**' });
    expect(packed('-0.04* (-0.1 to 0.3)', '{est:p}').text).toBeUndefined();
    expect(packed('12% (10% to 14%)', '{est:percent}').text).toBeUndefined();
    expect(packed('-1e-325* (-0.1 to 0.3)', '{est:p}').text).toBeUndefined();
    expect(packed('0.123 (0.1 to 0.3)', '{est:sig=2}')).toEqual({ text: '0.12' });
  });

  test('a p-value is judged as the decimal written', () => {
    const p = (text: string) => shownValue(read('', '{"p": ' + text + '}', 'r.json'), 'p', { style: 'p' });
    expect(p('1.00000000000000001').text).toBeUndefined();
    expect(p('0.00099999999999999999')).toEqual({ text: '< 0.001' });
    expect(p('0.001')).toEqual({ text: '0.001' });
    expect(p('0.9995')).toEqual({ text: '> 0.999' });
    expect(p('1')).toEqual({ text: '> 0.999' });
    expect(p('0')).toEqual({ text: '< 0.001' });
  });

  test('a packed cell takes the shortcode\'s style as an estimate column does', () => {
    const cell = (text: string, options: Record<string, string>, frontmatter = '') => shownValue(read(frontmatter, 'term,result\nq,"' + text + '"\n'), 'q', { format: 'est-ci', ...options });
    expect(cell('45% (40%, 50%)', { style: 'percent' }).text).toBeUndefined();
    expect(cell('\u22120.25 (\u22120.40, \u22120.10)', { style: 'p' }).text).toBeUndefined();
    expect(cell('-0.25 (-0.40, -0.10)', {}, 'value-minus-sign: minus\n')).toEqual({ text: '\u22120.25 (\u22120.40 to \u22120.10)' });
    expect(cell('\u22120.25 (\u22120.40, \u22120.10)', {}, 'value-minus-sign: hyphen\n')).toEqual({ text: '-0.25 (-0.40 to -0.10)' });
    expect(cell('.25 (.1, .4)', { 'leading-zero': 'yes' })).toEqual({ text: '0.25 (0.1 to 0.4)' });
  });

  test('an = after <, >, ! or = stays', () => {
    for (const [template, text] of [['p <= {p.value:p}', 'p <= < 0.001'], ['x != {p.value:p}', 'x != < 0.001'], ['{est:p}={p.value:p}', '< 0.001=< 0.001']]) {
      const set = read('value-format-x: "' + template + '"\n', 'term,estimate,p.value\nage,0,0\n');
      expect(shownValue(set, 'age', { format: 'x' })).toEqual({ text });
    }
  });

  test('half-even leaves a workbook\'s number to Excel\'s rounding, in a style too', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['term', 'v'], ['a', 0.125]]), 'S');
    const set = read('value-rounding: half-even\n', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'w.xlsx');
    expect(shownValue(set, 'a.v', { digits: '2' })).toEqual({ text: '0.13' });
    expect(shownValue(set, 'a.v', { sig: '2' })).toEqual({ text: '0.13' });
  });

  test('an = only of the template\'s own text becomes <', () => {
    const set = read('value-format-x: "{label}{p.value:p}"\n', 'term,label,p.value\nage,P=,0.0001\n');
    expect(shownValue(set, 'age', { format: 'x' })).toEqual({ text: 'P=< 0.001' });
  });

  test('a p-value that can\'t be one shows the shortcode', () => {
    const set = read('value-format-pp: "{est:p}"\n');
    expect(shownValue(set, 'sex', { format: 'pp' }).text).toBeUndefined();
  });
});

test('plainDecimal moves the point exactly', () => {
  expect(plainDecimal('0.4123', 2)).toBe('41.23');
  expect(plainDecimal('2.5e-3')).toBe('0.0025');
  expect(plainDecimal('-1e2', -3)).toBe('-0.1');
  expect(plainDecimal('abc')).toBeUndefined();
});

describe('review fixes', () => {
  test('a written + stays under a style', () => {
    const set = read('value-format-pe: "{est:p}"\n', 'term,v\na,+0.05*\nb,-0.05*\n', 'p.csv');
    expect(shownValue(set, 'a', { format: 'est' })).toEqual({ text: '+0.05*' });
    expect(shownValue(set, 'a', { format: 'pe' }).text).toBe('+0.050*');
  });

  test('value-leading-zero: true puts back a zero the file dropped', () => {
    const set = read('value-leading-zero: true\n', 'term,v\na,"0.1 (.05, .15)"\n', 'z.csv');
    expect(shownValue(set, 'a', { format: 'ci' }).text).toBe('0.05 to 0.15');
  });

  test('two cells a format shows alike are different numbers', () => {
    const book = (raw: number) => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([['term', 'share'], ['age', raw]]);
      ws.B2.z = '0.00';
      XLSX.utils.book_append_sheet(wb, ws, 'S');
      return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    };
    const books: Record<string, Uint8Array> = { 'a.xlsx': book(0.12341), 'b.xlsx': book(0.12449) };
    const set = readValues('---\nvalues: [a.xlsx, b.xlsx]\n---\n', '/paper/paper.md', { resolveRelative: (_: string, relative: string) => relative, readFile: (file: string) => books[file] ?? null });
    expect(shownValue(set, 'age.share', { style: 'percent', digits: '2' }).text).toBeUndefined();
  });

  test('sig= on a number of more than 400 digits', () => {
    const set = read('', '{"n": 10e400, "m": 12345}', 'big.json');
    expect(shownValue(set, 'n', { sig: '1' })).toEqual({ text: '1' + '0'.repeat(401) });
    expect(shownValue(set, 'm', { sig: '2' })).toEqual({ text: '12000' });
    // A fraction past the tie decides it
    const even = read('value-rounding: half-even\n', '{"a": 125.1, "b": 125, "c": 135}', 'even.json');
    expect([shownValue(even, 'a', { sig: '2' }).text, shownValue(even, 'b', { sig: '2' }).text, shownValue(even, 'c', { sig: '2' }).text]).toEqual(['130', '120', '140']);
  });
});
