import { describe, expect, test } from 'bun:test';
import { MISSING, writeDta } from '@jbearak/dta-parser';
import { readValues, shownValue, valueSourceOf } from './values';
import { valueTable } from './dta-parser';

function read(data: Uint8Array, extra = '') {
  return readValues('---\nvalues: r.dta' + extra + '\n---\n', '/paper/paper.md', {
    resolveRelative: (_: string, relative: string) => relative,
    readFile: (path: string) => (path === 'r.dta' ? data : null),
  });
}

// haven::write_dta(broom::tidy(model, conf.int = TRUE)), its names made
// valid for Stata
const broom = writeDta({
  valueLabels: { yn: new Map([[1, 'Yes'], [0, 'No']]) },
  variables: [
    { name: 'term', type: 'str12', values: ['age', 'female'] },
    { name: 'estimate', type: 'double', format: '%9.3f', values: [0.213456, -1.5] },
    { name: 'std_error', type: 'double', values: [0.05, 0.2] },
    { name: 'conf_low', type: 'float', format: '%9.2fc', values: [0.11, -2.25] },
    { name: 'conf_high', type: 'float', format: '%9.2f', values: [0.31, 1234.5] },
    { name: 'sig', type: 'byte', valueLabels: 'yn', values: [1, 0] },
  ],
});

describe('a .dta values file', () => {
  test('names its columns by its variables, its first variable holding the keys', () => {
    const set = read(broom);
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ text: '0.213' });
    expect(shownValue(set, 'female.std_error', {})).toEqual({ text: '0.2' });
    expect(shownValue(set, 'age.sig', {})).toEqual({ text: 'Yes' });
    expect(valueSourceOf(set, 'age.estimate')).toEqual({ file: 'r.dta', line: -1, cell: 'B1' });
  });

  test('shows a number as Stata does, and rounds it again from its value', () => {
    const set = read(broom);
    expect(shownValue(set, 'female.conf_high', {})).toEqual({ text: '1234.50' });
    expect(shownValue(set, 'female.estimate', { digits: '1' })).toEqual({ text: '-1.5' });
    // 0.213456 to two digits from its value, not from 0.213
    expect(shownValue(set, 'age.estimate', { digits: '4' })).toEqual({ text: '0.2135' });
    // A float's 0.11 is 0.10999999940395355
    expect(shownValue(set, 'age.conf_low', { digits: '3' })).toEqual({ text: '0.110' });
  });

  test('gives an estimate with its interval', () => {
    const set = read(broom);
    expect(shownValue(set, 'age', { format: 'est-ci' })).toEqual({ text: '0.213 (0.11 to 0.31)' });
    expect(shownValue(set, 'age', { format: 'ci', digits: '1' })).toEqual({ text: '0.1 to 0.3' });
  });

  test('pairs the bounds parmest and regsave write', () => {
    for (const [key, est, lo, hi] of [['parm', 'estimate', 'min95', 'max95'], ['var', 'coef', 'ci_lower', 'ci_upper']]) {
      const set = read(writeDta({ variables: [
        { name: key, type: 'str8', values: ['age'] },
        { name: est, type: 'double', values: [0.213456] },
        { name: lo, type: 'double', values: [0.11] },
        { name: hi, type: 'double', values: [0.31] },
      ] }));
      expect(shownValue(set, 'age', { format: 'est-ci', digits: '2' })).toEqual({ text: '0.21 (0.11 to 0.31)' });
    }
  });

  test('gives its cells by observation', () => {
    const set = read(broom);
    expect(shownValue(set, 'B1', {}, 'cell')).toEqual({ text: '0.213' });
    expect(shownValue(set, 'a2', {}, 'cell')).toEqual({ text: 'female' });
  });

  test('takes its column names from an observation with header-row=', () => {
    // As import excel without firstrow leaves a sheet's names in observation 1
    const set = read(writeDta({ variables: [
      { name: 'A', type: 'str8', values: ['term', 'age'] },
      { name: 'B', type: 'str8', values: ['estimate', '0.21'] },
    ] }), ' header-row=1');
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ text: '0.21' });
    expect(shownValue(set, 'age.B', {}).text).toBeUndefined();
    expect(shownValue(set, 'B2', {}, 'cell')).toEqual({ text: '0.21' });
  });

  test('warns where header-row= is past its observations', () => {
    expect(read(broom, ' header-row=3').warnings).toEqual(['r.dta: The data set has no observation 3, so header-row= gives no keys.']);
  });

  test('gives a missing value as empty, unless labelled, and a date as Stata shows it', () => {
    const set = read(writeDta({
      valueLabels: { why: new Map<number | typeof MISSING['.'], string>([[MISSING['.d'], 'Refused']]) },
      variables: [
        { name: 'term', type: 'str8', values: ['age', 'female'] },
        { name: 'n', type: 'double', valueLabels: 'why', values: [MISSING['.'], MISSING['.d']] },
        { name: 'when', type: 'long', format: '%td', values: [22000, 22001] },
      ],
    }));
    expect(shownValue(set, 'age.n', {})).toEqual({ warning: 'Value `age.n` is empty in its file.' });
    expect(shownValue(set, 'female.n', {})).toEqual({ text: 'Refused' });
    expect(shownValue(set, 'age.when', {})).toEqual({ text: '2020-03-26' });
  });

  test('reads only the observations that fit in its limit', () => {
    const read = valueTable(broom, 7);
    expect(read.rows).toHaveLength(1);
    expect(read.truncated).toBe(true);
    expect(valueTable(broom, 12).truncated).toBe(false);
  });

  test('warns that a file it can\'t read isn\'t a data set', () => {
    const set = read(new TextEncoder().encode('term,estimate\nage,0.21\n'));
    expect(set.warnings).toHaveLength(1);
    expect(set.warnings[0]).toStartWith('Values file r.dta isn\'t valid Stata: ');
  });
});

describe('a .dta number in a %g format', () => {
  const set = (frontmatter: string) => readValues('---\nvalues: r.dta\n' + frontmatter + '---\n', '/paper/paper.md', {
    resolveRelative: (_: string, relative: string) => relative,
    readFile: () => writeDta({ variables: [
      { name: 'term', type: 'str8', values: ['a', 'b'] },
      { name: 'v', type: 'double', format: '%9.0g', values: [1234.56789123, 123456789] },
    ] }),
  });

  test('keeps the digits Stata shows when only its marks change', () => {
    expect(shownValue(set(''), 'a.v', {})).toEqual({ text: '1234.568' });
    expect(shownValue(set('value-decimal-mark: comma\n'), 'a.v', {})).toEqual({ text: '1234,568' });
    expect(shownValue(set('value-decimal-mark: comma\nvalue-digit-grouping: period\n'), 'a.v', {})).toEqual({ text: '1.234,568' });
  });

  test('keeps the last digit Stata rounded from its binary value', () => {
    const held = readValues('---\nvalues: r.dta\nvalue-decimal-mark: comma\n---\n', '/paper/paper.md', {
      resolveRelative: (_: string, relative: string) => relative,
      readFile: () => writeDta({ variables: [
        { name: 'term', type: 'str8', values: ['a', 'b'] },
        { name: 'v', type: 'double', format: '%9.0g', values: [1234.0145, 0.5] },
      ] }),
    });
    expect(shownValue(held, 'a.v', {})).toEqual({ text: '1234,014' });
    expect(shownValue(held, 'b.v', {})).toEqual({ text: '0,5' });
  });

  test('rounds again to digits= from its value', () => {
    expect(shownValue(set(''), 'a.v', { digits: '5' })).toEqual({ text: '1234.56789' });
  });

  test('keeps a %gc format\'s groups when its marks change', () => {
    const grouped = readValues('---\nvalues: r.dta\nvalue-decimal-mark: comma\nvalue-digit-grouping: period\n---\n', '/paper/paper.md', {
      resolveRelative: (_: string, relative: string) => relative,
      readFile: () => writeDta({ variables: [
        { name: 'term', type: 'str8', values: ['a'] },
        { name: 'v', type: 'double', format: '%12.0gc', values: [1234567] },
      ] }),
    });
    expect(shownValue(grouped, 'a.v', {})).toEqual({ text: '1.234.567' });
  });

  test('regroups Stata\'s commas with periods under a comma mark alone', () => {
    const european = readValues('---\nvalues: r.dta\nvalue-decimal-mark: comma\n---\n', '/paper/paper.md', {
      resolveRelative: (_: string, relative: string) => relative,
      readFile: () => writeDta({ variables: [
        { name: 'term', type: 'str8', values: ['a'] },
        { name: 'money', type: 'double', format: '%12.2fc', values: [1234567.891] },
        { name: 'n', type: 'double', format: '%9.0gc', values: [1234567] },
      ] }),
    });
    expect(shownValue(european, 'a.money', {})).toEqual({ text: '1.234.567,89' });
    expect(shownValue(european, 'a.n', {})).toEqual({ text: '1.234.567' });
  });
});

test('a .dta number in e-notation takes the document\'s decimal mark', () => {
  const set = readValues('---\nvalues: r.dta\nvalue-decimal-mark: comma\n---\n', '/paper/paper.md', {
    resolveRelative: (_: string, relative: string) => relative,
    readFile: () => writeDta({ variables: [
      { name: 'term', type: 'str8', values: ['a'] },
      { name: 'v', type: 'double', format: '%10.3e', values: [0.3] },
    ] }),
  });
  expect(shownValue(set, 'a.v', {})).toEqual({ text: '3,000E-01' });
});
