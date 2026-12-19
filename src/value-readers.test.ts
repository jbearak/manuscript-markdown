import { describe, expect, test } from 'bun:test';
import { flattenTable, flattenYaml, formattedNumber, readValues, shownValue, type FlatValues } from './values';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

function memoryResolver(files: Record<string, string>): EmbedResolver {
  return {
    readFile: path => (path in files ? new TextEncoder().encode(files[path]) : null),
    resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
  };
}

const DOC = '/paper/paper.md';

function flat(read: FlatValues): Record<string, string | null> {
  return Object.fromEntries([...read.values].map(([key, { value }]) => [key, value.kind === 'missing' ? null : value.text]));
}

describe('flattenYaml', () => {
  test('joins nested mappings with dots, as Quarto\'s _variables.yml nests them', () => {
    const yaml = '# results\nm1:\n  age:\n    est: 1.50   # odds ratio\n    ci: "1.01-1.50"\n  n: 4512\ntitle: Survey\n';
    expect(flat(flattenYaml(yaml))).toEqual({ 'm1.age.est': '1.50', 'm1.age.ci': '1.01-1.50', 'm1.n': '4512', title: 'Survey' });
  });

  test('reads plain values as JSON reads them, and quoted ones as text', () => {
    const read = flattenYaml('a: no\nb: 007\nc: "1.5"\nd: 1.5\ne: ~\nf: null\ng:\nh: \'it\'\'s\'\n');
    expect(flat(read)).toEqual({ a: 'no', b: '007', c: '1.5', d: '1.5', e: null, f: null, g: null, h: "it's" });
    expect(read.values.get('b')!.value.kind).toBe('string');
    expect(read.values.get('c')!.value.kind).toBe('string');
    expect(read.values.get('d')!.value.kind).toBe('number');
  });

  test('reads block lists, a one-item list as its item, and lists of mappings', () => {
    const yaml = 'xs:\n  - 1\n  - 2\none:\n  - 3\nmodels:\n- name: m1\n  est: 1.2\n- name: m2\n  est: 1.3\n';
    expect(flat(flattenYaml(yaml))).toEqual({ 'xs.0': '1', 'xs.1': '2', one: '3', 'models.0.name': 'm1', 'models.0.est': '1.2', 'models.1.name': 'm2', 'models.1.est': '1.3' });
  });

  test('keeps a list\'s indexes where an item isn\'t read, and reads nested lists and comments with colons', () => {
    const read = flattenYaml('x:\n- 1\n- [2]\n- 3\ny:\n- 1 # note: ok\n- 2\nz:\n- - 1\n  - 2\n- - 3\n  - 4\nw: 5 # a: b\nv # c: d\n');
    expect(flat(read)).toEqual({ 'x.0': '1', 'x.1': null, 'x.2': '3', 'y.0': '1', 'y.1': '2', 'z.0.0': '1', 'z.0.1': '2', 'z.1.0': '3', 'z.1.1': '4', w: '5' });
    expect(read.warnings).toEqual([
      'Line 3 has a flow collection, which values files don\'t read, so it was skipped.',
      'Line 14 has text that isn\'t a key and a value, which values files don\'t read, so it was skipped.',
    ]);
  });

  test('reads a quoted value with a # in it, and Null as missing', () => {
    expect(flat(flattenYaml('label: "Model #2"  # note\nj: \'a #b\'\nxs:\n- k: "x # y"\n  j: 1\nn: NULL\n'))).toEqual({ label: 'Model #2', j: 'a #b', 'xs.k': 'x # y', 'xs.j': '1', n: null });
  });

  test('reads an apostrophe in a plain value as text, warns of a flow collection on an item\'s next line, and stops deep compact lists', () => {
    const read = flattenYaml('xs:\n- Class of \'99 # note: ok\n- next\nys:\n-\n  {a: 1}\n- 2\n');
    expect(flat(read)).toEqual({ 'xs.0': "Class of '99", 'xs.1': 'next', 'ys.0': null, 'ys.1': '2' });
    expect(read.warnings).toEqual(['Line 6 has a flow collection, which values files don\'t read, so it was skipped.']);
    expect(flat(flattenYaml('ys:\n-\n  {a: 1,\n  b: 2}\n- 3\nz: 4\n'))).toEqual({ 'ys.0': null, 'ys.1': '3', z: '4' });
    expect(flat(flattenYaml('xs:\n-\n  {a: 1,\n b: 2}\n- 3\ny: 4\n'))).toEqual({ 'xs.0': null, 'xs.1': '3', y: '4' });
    expect(flat(flattenYaml('a:\n  {b: 1,\n c: 2}\nz: 4\n'))).toEqual({ a: null, z: '4' });
    expect(flat(flattenYaml('xs:\n-\n  [1,\n 2]\n- 3\nz: 4\n'))).toEqual({ 'xs.0': null, 'xs.1': '3', z: '4' });
    const key = flattenYaml('[a, b]: 1\ny: 4\n');
    expect(flat(key)).toEqual({ y: '4' });
    expect(key.warnings).toEqual(['Line 1 has a complex key, which values files don\'t read, so it was skipped.']);
    const flow = flattenYaml('xs:\n-\n  [\n    1,\n    2\n  ]\n- 3\ny: 4\n');
    expect(flat(flow)).toEqual({ 'xs.0': null, 'xs.1': '3', y: '4' });
    expect(flow.warnings).toHaveLength(1);
    expect(flat(flattenYaml('xs:\n- he said "hi # x: y"\n- a-\'b # c: d\n'))).toEqual({ 'xs.0': 'he said "hi', 'xs.1': "a-'b" });
    const deep = flattenYaml('x:\n' + '- '.repeat(5000) + '1\ny: 9\n');
    expect(flat(deep).y).toBe('9');
    expect(deep.warnings.some(warning => warning.includes('nesting more than'))).toBe(true);
  });

  test('reads quoted keys, with characters no key has as _, and keys with dots', () => {
    expect(flat(flattenYaml('"age 18-24":\n  est: 2\nconf.low: 1\n'))).toEqual({ 'age_18-24.est': '2', 'conf.low': '1' });
  });

  test('warns of what it doesn\'t read, naming the line, and reads the rest', () => {
    const yaml = 'a: {b: 1}\nc: &x 2\nd: |\n  text\ne: plain\n  continued\nf: 3\n';
    const read = flattenYaml(yaml);
    expect(flat(read)).toEqual({ f: '3' });
    expect(read.warnings).toEqual([
      'Line 1 has a flow collection, which values files don\'t read, so it was skipped.',
      'Line 2 has an anchor or alias, which values files don\'t read, so it was skipped.',
      'Line 3 has a block scalar, which values files don\'t read, so it was skipped.',
      'Line 6 has a value that goes on past its line, which values files don\'t read, so it was skipped.',
    ]);
  });

  test('gives each value its line, for go to definition', () => {
    expect(flattenYaml('\n# c\na:\n  b: 1\n').values.get('a.b')!.line).toBe(3);
  });

  test('reads deeply nested mappings in linear time', () => {
    const time = (n: number) => {
      const depth = Math.min(n, 200);
      const block = Array.from({ length: depth }, (_, d) => ' '.repeat(d) + 'k' + d + ':').join('\n') + '\n' + ' '.repeat(depth) + 'v: 1\n';
      const yaml = Array.from({ length: Math.ceil(n / depth) }, (_, i) => block.replace('k0:', 'r' + i + ':')).join('');
      return fastestRun(() => flattenYaml(yaml));
    };
    expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);
});

describe('flattenTable', () => {
  test('reads broom::tidy() output as row key and column', () => {
    const csv = 'term,estimate,conf.low,conf.high\n(Intercept),0.5,0.1,0.9\nage,1.23,1.01,1.50\n';
    expect(flat(flattenTable(csv, ','))).toEqual({
      '_Intercept_.estimate': '0.5', '_Intercept_.conf.low': '0.1', '_Intercept_.conf.high': '0.9',
      'age.estimate': '1.23', 'age.conf.low': '1.01', 'age.conf.high': '1.50',
    });
  });

  test('gives a two-column table\'s keys alone too, and reads quoted cells and empty ones', () => {
    expect(flat(flattenTable('name,value\nn_women,4512\nlabel,"Women, 15-49"\nmissing,\n', ','))).toEqual({
      n_women: '4512', 'n_women.value': '4512', label: 'Women, 15-49', 'label.value': 'Women, 15-49', missing: null, 'missing.value': null,
    });
  });

  test('reads a TSV', () => {
    expect(flat(flattenTable('term\testimate\nage\t1.2\n', '\t'))).toEqual({ age: '1.2', 'age.estimate': '1.2' });
  });

  test('warns, without stopping, of a table past the embed reader\'s limit on cells', () => {
    const set = readValues('---\nvalues: big.csv\n---\n', DOC, memoryResolver({ '/paper/big.csv': 'k,v\n' + 'x,1\n'.repeat(60000) }));
    expect(set.values.size).toBe(0);
    expect(set.warnings).toHaveLength(1);
    expect(set.warnings[0]).toStartWith('Values file big.csv isn\'t valid CSV: ');
  });

  test('warns of a row key given twice', () => {
    expect(flattenTable('k,v\na,1\na,2\n', ',').warnings).toEqual(['Value `a` is given twice, at lines 2 and 3; the first is used.', 'Value `a.v` is given twice, at lines 2 and 3; the first is used.']);
  });
});

describe('readValues by format', () => {
  test('reads each file by its extension, with prefixes', () => {
    const resolver = memoryResolver({
      '/paper/v.yml': 'n: 10\n',
      '/paper/m1.csv': 'term,estimate\nage,1.2\n',
      '/paper/m2.tsv': 'term\testimate\nage\t1.3\n',
    });
    const set = readValues('---\nvalues:\n  - v.yml\n  - m1.csv prefix=m1\n  - m2.tsv prefix=m2\n  - x.txt\n---\n', DOC, resolver);
    expect(Object.fromEntries([...set.values].map(([k, v]) => [k, v.kind === 'missing' ? null : v.text]))).toEqual({ n: '10', 'm1.age': '1.2', 'm1.age.estimate': '1.2', 'm2.age': '1.3', 'm2.age.estimate': '1.3' });
    expect(set.warnings).toEqual(['Values file x.txt isn\'t JSON, YAML, CSV or TSV, by its extension, so it wasn\'t read.']);
  });
});

describe('number settings', () => {
  test.each([
    ['1234.5', { digits: 2 }, '1234.50'],
    ['1234.5', { grouping: ',' }, '1,234.5'],
    ['1234.5', { decimalMark: ',', grouping: ' ' }, '1 234,5'],
    ['-1234567.891', { digits: 1, decimalMark: '·', grouping: ' ' }, '-1 234 567·9'],
    ['1e-5', { grouping: ',' }, '1e-5'],
    ['1e-5', { digits: 3, decimalMark: ',' }, '0,000'],
    ['123', { grouping: ',' }, '123'],
    ['1234567', { grouping: ',' }, '1,234,567'],
  ])('%s with %p', (text, format, out) => {
    expect(formattedNumber(text, format)).toBe(out);
  });

  test('frontmatter settings apply to every number, and a use\'s digits over them, or source for as written', () => {
    const resolver = memoryResolver({ '/paper/v.json': '{"x": 1234.5678, "s": "text"}' });
    const set = readValues('---\nvalues: v.json\nvalue-digits: 2\nvalue-decimal-mark: comma\nvalue-digit-grouping: period\n---\n', DOC, resolver);
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'x', {})).toEqual({ text: '1.234,57' });
    expect(shownValue(set, 'x', { digits: '0' })).toEqual({ text: '1.235' });
    expect(shownValue(set, 'x', { digits: 'source' })).toEqual({ text: '1.234,5678' });
    expect(shownValue(set, 's', {})).toEqual({ text: 'text' });
  });

  test('groups many digits in linear time', () => {
    const time = (n: number) => { const text = '7'.repeat(n); return fastestRun(() => formattedNumber(text, { grouping: ',' })); };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  test.each([['value-digit-grouping: period'], ['value-digit-grouping: valueOf'], ['value-decimal-mark: toString']])('warns of %s, which numbers can\'t show', setting => {
    const set = readValues('---\n' + setting + '\n---\n', DOC, memoryResolver({}));
    expect(set.warnings).toHaveLength(1);
    expect(formattedNumber('1234.5', set.format)).toBe('1234.5');
  });

  test('warns of a setting it can\'t read, and of a mark the same as the groups', () => {
    const set = readValues('---\nvalue-digits: two\nvalue-decimal-mark: comma\nvalue-digit-grouping: comma\n---\n', DOC, memoryResolver({}));
    expect(set.warnings).toEqual([
      'value-digits must be source or a number from 0 to 99.',
      'value-decimal-mark and value-digit-grouping are the same character, so numbers show without either change.',
    ]);
  });
});

describe('Word round trip by format', () => {
  test('values from YAML and CSV, with settings, come back as their shortcodes, and the settings as written', async () => {
    const resolver = memoryResolver({ '/paper/v.yaml': 'n: 4512\n', '/paper/m1.csv': 'term,estimate\nage,1.2345\n' });
    const front = '---\nvalues:\n  - v.yaml\n  - m1.csv prefix=m1\nvalue-digits: 2\nvalue-digit-grouping: comma\n---\n\n';
    const body = 'We surveyed {{< var n digits=0 >}} women; the odds rose by {{< var m1.age.estimate >}}.\n';
    const { docx } = await convertMdToDocx(front + body, { documentPath: DOC, embedResolver: resolver });
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t>4,512</w:t>');
    expect(xml).toContain('<w:t>1.23</w:t>');
    expect((await convertDocx(docx)).markdown).toBe(front + body);
  });
});
