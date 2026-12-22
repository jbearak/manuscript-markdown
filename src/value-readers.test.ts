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
  const yaml = (text: string): FlatValues => {
    const read = flattenYaml(text);
    if ('error' in read) throw new Error(read.error);
    return read;
  };

  test('joins nested mappings with dots, as Quarto\'s _variables.yml nests them', () => {
    const text = '# results\nm1:\n  age:\n    est: 1.50   # odds ratio\n    ci: "1.01-1.50"\n  n: 4512\ntitle: Survey\n';
    expect(flat(yaml(text))).toEqual({ 'm1.age.est': '1.50', 'm1.age.ci': '1.01-1.50', 'm1.n': '4512', title: 'Survey' });
  });

  test('reads plain values as JSON reads them, and quoted ones as text', () => {
    const read = yaml('a: no\nb: 007\nc: "1.5"\nd: 1.5\ne: ~\nf: null\ng:\nh: \'it\'\'s\'\nn: NULL\n');
    expect(flat(read)).toEqual({ a: 'no', b: '007', c: '1.5', d: '1.5', e: null, f: null, g: null, h: "it's", n: null });
    expect(read.values.get('b')!.value.kind).toBe('string');
    expect(read.values.get('c')!.value.kind).toBe('string');
    expect(read.values.get('d')!.value.kind).toBe('number');
  });

  test('reads block lists, a one-item list as its item, lists of mappings and nested lists', () => {
    const text = 'xs:\n  - 1\n  - 2\none:\n  - 3\nmodels:\n- name: m1\n  est: 1.2\n- name: m2\n  est: 1.3\nz:\n- - 1\n  - 2\n- - 3\n  - 4\n';
    expect(flat(yaml(text))).toEqual({
      'xs.0': '1', 'xs.1': '2', one: '3', 'models.0.name': 'm1', 'models.0.est': '1.2', 'models.1.name': 'm2', 'models.1.est': '1.3',
      'z.0.0': '1', 'z.0.1': '2', 'z.1.0': '3', 'z.1.1': '4',
    });
  });

  test('reads what all of YAML holds: flow collections, anchors, block scalars and values over lines', () => {
    const text = 'a: {b: 1, c: [2, 3]}\nbase: &b\n  x: 1\ncopy: *b\nd: |\n  text\ne: plain\n  continued\nlabel: "Model #2"  # note\nq: Class of \'99 # note: ok\n';
    expect(flat(yaml(text))).toEqual({ 'a.b': '1', 'a.c.0': '2', 'a.c.1': '3', 'base.x': '1', 'copy.x': '1', d: 'text\n', e: 'plain continued', label: 'Model #2', q: "Class of '99" });
  });

  test('reads quoted keys, with characters no key has as _, and keys with dots', () => {
    expect(flat(yaml('"age 18-24":\n  est: 2\nconf.low: 1\n'))).toEqual({ 'age_18-24.est': '2', 'conf.low': '1' });
  });

  test('warns of a key that\'s a list or a mapping, and reads the rest', () => {
    const read = yaml('[a, b]: 1\ny: 4\n');
    expect(flat(read)).toEqual({ y: '4' });
    expect(read.warnings).toEqual(['Line 1 has a key that\'s a list or a mapping, which values files don\'t read, so it was skipped.']);
  });

  test('gives an error naming the line of text that isn\'t YAML', () => {
    const read = flattenYaml('a: 1\nb: [2\n');
    expect('error' in read && read.error).toMatch(/at line \d/);
  });

  test('stops at aliases that stand for too many values, and at deep nesting', () => {
    const bomb = 'a: &a [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]\n' + Array.from({ length: 8 }, (_, i) => String.fromCharCode(98 + i) + ': &' + String.fromCharCode(98 + i) + ' [' + Array(10).fill('*' + String.fromCharCode(97 + i)).join(', ') + ']').join('\n') + '\n';
    expect(flattenYaml(bomb)).toEqual({ error: 'More than 1000000 values, or lists and mappings, counting each use of an alias' });
    expect(flattenYaml('x: ' + '['.repeat(300) + '1' + ']'.repeat(300) + '\n')).toEqual({ error: 'Nested more than 256 deep' });
  });

  test('gives an error for an alias with no anchor, keeps a tag\'s text, and gives a key with no value its line', () => {
    expect(flattenYaml('n: 1\nm: *absent\n')).toEqual({ error: 'Alias *absent has no anchor before it at line 2' });
    expect(flattenYaml('n: 1\n*absent : 2\n')).toEqual({ error: 'Alias *absent has no anchor before it at line 2' });
    expect(flat(yaml('d: !!timestamp "2020-01-01"\ns: !!binary SGVsbG8=\n'))).toEqual({ d: '2020-01-01', s: 'SGVsbG8=' });
    expect(yaml('a: 1\nz: {b, b}\n').warnings).toEqual(['Value `z.b` is given twice, at lines 2 and 2; the first is used.']);
    // A key a merged mapping gives twice is warned of, as one any mapping gives twice
    expect(yaml('stats: {<<: {n: 1, n: 2}}\n').warnings).toEqual(['Value `stats.n` is given twice, at lines 1 and 1, as `1` and `2`, so it shows its shortcode.']);
    expect(yaml('stats: {<<: [{n: 1}, {n: 2}], m: 3}\n').warnings).toEqual([]);
  });

  test('applies merge keys, the mapping\'s own keys first, reads a tagged plain scalar as text, and words its own errors', () => {
    const text = 'base: &b\n  x: 1\n  y: 1\nother: &o\n  y: 3\n  z: 3\nm:\n  <<: [*b, *o]\n  y: 2\nt: !!str 123\n';
    const read = yaml(text);
    expect(flat(read)).toMatchObject({ 'm.x': '1', 'm.y': '2', 'm.z': '3', t: '123' });
    expect(read.values.get('t')!.value.kind).toBe('string');
    expect(read.warnings).toEqual([]);
    expect(flat(yaml('bases: &b [{x: 1}, {x: 2, y: 3}]\nm: {<<: *b, z: 4}\n'))).toMatchObject({ 'm.x': '1', 'm.y': '3', 'm.z': '4' });
    expect(Object.keys(flat(yaml('m: {<<: {' + Array.from({ length: 150000 }, (_, i) => 'k' + i + ': 1').join(',') + '}}\n')))).toHaveLength(150000);
    expect(flattenYaml('[a, b]: *missing\nx: 1\n')).toEqual({ error: 'Alias *missing has no anchor before it at line 1' });
    expect(flattenYaml('a: 1\n---\nb: 2\n')).toEqual({ error: 'More than one YAML document (a second ---) at line 2' });
    expect(yaml('42\n').warnings).toEqual(['The file is one value with no key, which values files don\'t read.']);
  });

  test('resolves many aliases in linear time', () => {
    const time = (n: number) => { const text = 'x: &x 1\nlist:\n' + ' - *x\n'.repeat(n); return fastestRun(() => flattenYaml(text)); };
    expect(growthOverSixteenfold(time, 200)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);

  test('gives each value its line, for go to definition', () => {
    expect(yaml('\n# c\na:\n  b: 1\n').values.get('a.b')!.line).toBe(3);
  });

  test('holds the same number rule and depth as values.ts', async () => {
    const own = await import('./values');
    const reader = await import('./yaml-values');
    expect(reader.JSON_NUMBER_RE.source).toBe(own.JSON_NUMBER_RE.source);
    expect(reader.MAX_VALUE_DEPTH).toBe(own.MAX_VALUE_DEPTH);
  });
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

  test('reads a table past the embed reader\'s limit on cells, and the rows that fit past a values file\'s', () => {
    const rows = (n: number) => 'k,v\n' + Array.from({ length: n }, (_, i) => 'x' + i + ',' + i + '\n').join('');
    const set = readValues('---\nvalues: big.csv\n---\n', DOC, memoryResolver({ '/paper/big.csv': rows(60000) }));
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'x59999.v', {})).toEqual({ text: '59999' });
    const huge = readValues('---\nvalues: huge.csv\n---\n', DOC, memoryResolver({ '/paper/huge.csv': rows(500_000) }));
    expect(huge.warnings).toEqual(['huge.csv: The table has more than 1000000 cells, so its first 500000 rows, counting any header row, were read.']);
    expect(shownValue(huge, 'x499998.v', {})).toEqual({ text: '499998' });
    expect(shownValue(huge, 'x499999.v', {}).text).toBeUndefined();
    // A million cells, which a CI runner reads in several seconds
  }, 120_000);

  test('warns of a row key given twice', () => {
    expect(flattenTable('k,v\na,1\na,1\n', ',').warnings).toEqual(['Value `a` is given twice, at lines 2 and 3; the first is used.', 'Value `a.v` is given twice, at lines 2 and 3; the first is used.']);
    // A quoted cell over two lines puts the rows after it a line further down
    expect(flattenTable('key,value\na,"a\nb"\nn,1\nn,2', ',').warnings).toEqual(['Value `n` is given twice, at lines 4 and 5, as `1` and `2`, so it shows its shortcode.', 'Value `n.value` is given twice, at lines 4 and 5, as `1` and `2`, so it shows its shortcode.']);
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
    expect(set.warnings).toEqual(['Values file x.txt isn\'t JSON, YAML, CSV, TSV, Excel (.xlsx), Stata (.dta) or R (.rds), by its extension, so it wasn\'t read.']);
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
  }, 120_000);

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
