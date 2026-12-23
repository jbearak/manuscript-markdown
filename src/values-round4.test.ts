import * as XLSX from '@e965/xlsx';
import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { main } from './cli';
import { valueNearMissAt } from './inline-syntax';
import { readValues, resolveValue, shownValue } from './values';
import { convertMdToDocx, ValueStrictError } from './md-to-docx';

const DOC = '/paper/paper.md';
function resolver(files: Record<string, string | Uint8Array>) {
  return {
    resolveRelative: (_: string, relative: string) => '/paper/' + relative,
    readFile: (file: string) => {
      const data = files[file] ?? null;
      return typeof data === 'string' ? new TextEncoder().encode(data) : data;
    },
  };
}
const read = (name: string, text: string, frontmatter = '') => readValues('---\nvalues: ' + name + '\n' + frontmatter + '---\n', DOC, resolver({ ['/paper/' + name]: text }));

describe('an unfinished shortcode', () => {
  test.each([
    ['{{< var wt.estimate >}', '{{< var wt.estimate >}}'],
    ['{{< var wt.estimate >', '{{< var wt.estimate >}}'],
    ['{{< var n digits=2', '{{< var n digits=2 >}}'],
    ['{{< cell B2 }}', '{{< cell B2 >}}'],
  ])('%s says it isn\'t closed, with the fix', (src: string, fix: string) => {
    expect(valueNearMissAt(src + '\nNext.', 0)).toEqual({ end: src.length, message: 'It isn\'t read as a value: it isn\'t closed with `>}}`.', fix });
  });

  test('ends before the text after it, which stays text to read', () => {
    const src = '{{< var n See **note**.';
    expect(valueNearMissAt(src, 0)).toEqual({ end: '{{< var n'.length, message: 'It isn\'t read as a value: it isn\'t closed with `>}}`.', fix: '{{< var n >}}' });
    expect(valueNearMissAt('{{< var n digits=2 > and **more**', 0)?.end).toBe('{{< var n digits=2 >'.length);
  });

  test('is not other text with {{< in it, nor a tracked change inside one', () => {
    expect(valueNearMissAt('{{< note this', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< var', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< var a {++x++} >}}', 0)).toBeUndefined();
  });

  test('stops a strict export', async () => {
    const markdown = '---\nvalues: n.json\n---\n\nN {{< var n >} people.\n';
    await expect(convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver({ '/paper/n.json': '{"n": 12}' }), strictValues: true })).rejects.toThrow(ValueStrictError);
  });
});

describe('digits= on a journal format', () => {
  const TIDY = JSON.stringify([
    { term: 'hp', estimate: -0.03177, 'conf.low': -0.05024, 'conf.high': -0.01331, 'p.value': 0.00145 },
    { term: 'tiny', estimate: 0.0012, 'conf.low': 0.0004, 'conf.high': 0.0020, 'p.value': 0.04 },
  ]);
  test('sets the estimate\'s and bounds\' digits, as sig= does, and leaves the p-value\'s style', () => {
    const set = read('m.json', TIDY);
    expect(shownValue(set, 'hp', { format: 'nejm', digits: '3' })).toEqual({ text: '-0.032 (95% CI, -0.050 to -0.013); P=0.001' });
    expect(shownValue(set, 'tiny', { format: 'apa', digits: '4' })).toEqual({ text: '0.0012, 95% CI [0.0004, 0.0020], p = .040' });
    expect(shownValue(set, 'tiny', { format: 'apa-ci', sig: '2' })).toEqual({ text: '0.0012, 95% CI [0.00040, 0.0020]' });
    expect(shownValue(set, 'hp', { format: 'apa' })).toEqual({ text: '-0.03, 95% CI [-0.05, -0.01], p = .001' });
  });

  test('doesn\'t set a template\'s own digits, which win', () => {
    const set = read('m.json', TIDY, 'value-format-mine: "{est:2} [{lo:2}, {hi:2}]"\n');
    expect(shownValue(set, 'hp', { format: 'mine', digits: '4' })).toEqual({ text: '-0.03 [-0.05, -0.01]' });
  });
});

describe('the confidence level of a journal format', () => {
  // broom::tidy(m, conf.int = TRUE, conf.level = 0.9), whose columns don't say 90%
  const TIDY = '[{"term":"wt","estimate":-5.34,"conf.low":-6.29,"conf.high":-4.4,"p.value":1.3e-10},{"term":"x","estimate":1,"conf.low":0,"conf.high":2,"p.value":0.5}]';
  test('is 95 unless said, by level= on the shortcode or the file, or a conf.level field', () => {
    expect(shownValue(read('m.json', TIDY), 'wt', { format: 'apa-ci' })).toEqual({ text: '-5.34, 95% CI [-6.29, -4.40]' });
    expect(shownValue(read('m.json', TIDY), 'wt', { format: 'apa-ci', level: '90' })).toEqual({ text: '-5.34, 90% CI [-6.29, -4.40]' });
    const file = readValues('---\nvalues: m.json level=0.9\n---\n', DOC, resolver({ '/paper/m.json': TIDY }));
    expect(shownValue(file, 'wt', { format: 'nejm-ci' })).toEqual({ text: '-5.34 (90% CI, -6.29 to -4.40)' });
    // dplyr::mutate(conf.level = 0.9) before write_json
    const field = read('f.json', '[{"term":"wt","estimate":-5.34,"conf.low":-6.29,"conf.high":-4.4,"conf.level":0.9},{"term":"x","estimate":1,"conf.low":0,"conf.high":2,"conf.level":0.9}]');
    expect(shownValue(field, 'wt', { format: 'apa-ci' })).toEqual({ text: '-5.34, 90% CI [-6.29, -4.40]' });
  });

  test('of a cell is its file\'s level=, a cell having no row to carry it', () => {
    const set = readValues('---\nvalues: t.csv level=90\n---\n', DOC, resolver({ '/paper/t.csv': 'term,est\nwt,"-5.34 [-6.29, -4.40]"\n' }));
    expect(shownValue(set, 'B2', { format: 'apa-ci' }, 'cell')).toEqual({ text: '-5.34, 90% CI [-6.29, -4.40]' });
    // One file listed twice, under two prefixes, with two levels
    const twice = readValues('---\nvalues:\n  - t.csv prefix=a level=90\n  - t.csv prefix=b level=99\n---\n', DOC, resolver({ '/paper/t.csv': 'term,est\nwt,"-5.34 [-6.29, -4.40]"\n' }));
    expect(shownValue(twice, 'a.B2', { format: 'apa-ci' }, 'cell').text).toBe('-5.34, 90% CI [-6.29, -4.40]');
    expect(shownValue(twice, 'b.B2', { format: 'apa-ci' }, 'cell').text).toBe('-5.34, 99% CI [-6.29, -4.40]');
    // The first listing's, with no level=, as its cells are the first's
    const first = readValues('---\nvalues:\n  - t.csv prefix=a\n  - t.csv prefix=a level=99\n---\n', DOC, resolver({ '/paper/t.csv': 'term,est\nwt,"-5.34 [-6.29, -4.40]"\n' }));
    expect(shownValue(first, 'a.B2', { format: 'apa-ci' }, 'cell').text).toBe('-5.34, 95% CI [-6.29, -4.40]');
  });

  test('warns where one said differs from the interval\'s own, and refuses one that isn\'t a level', () => {
    const parm = read('p.csv', 'parm,estimate,min90,max90\nmpg,-49.5,-200,100\n');
    expect(shownValue(parm, 'mpg', { format: 'apa-ci', level: '95' })).toEqual({ text: '-49.50, 95% CI [-200.00, 100.00]', warning: 'mpg: The level is 95% but the interval is 90%.' });
    expect(shownValue(read('m.json', TIDY), 'wt', { format: 'apa-ci', level: '150' }).warning).toBe('wt: level=150 isn\'t a confidence level. Use a percent, as 90, or a share, as 0.9.');
    expect(shownValue(read('m.json', TIDY), 'wt', { format: 'apa-ci', level: '1' }).warning).toBe('wt: level=1 isn\'t a confidence level. Use a percent, as 90, or a share, as 0.9.');
    // A conf.level field is the interval's own level, which level= is checked against
    const field = read('f.json', '[{"term":"wt","estimate":-5.34,"conf.low":-6.29,"conf.high":-4.4,"conf.level":0.9},{"term":"x","estimate":1,"conf.low":0,"conf.high":2,"conf.level":0.9}]');
    expect(shownValue(field, 'wt', { format: 'apa-ci', level: '95' })).toEqual({ text: '-5.34, 95% CI [-6.29, -4.40]', warning: 'wt: The level is 95% but the interval is 90%.' });
  });
});

describe('style=gtsummary', () => {
  // gtsummary::style_pvalue(x, digits = 2) in gtsummary 2.6.1, its < and > with a space after
  const R: [string, string][] = [['0.0004', '< 0.001'], ['0.00099', '< 0.001'], ['0.001', '0.001'], ['0.0095', '0.010'], ['0.00999', '0.010'], ['0.01', '0.010'],
    ['0.0499', '0.050'], ['0.05', '0.050'], ['0.0995', '0.10'], ['0.09951', '0.10'], ['0.1', '0.10'], ['0.104', '0.10'], ['0.105', '0.11'], ['0.5', '0.50'],
    ['0.985', '0.99'], ['0.99', '0.99'], ['0.991', '> 0.99'], ['0.994', '> 0.99'], ['0.995', '> 0.99'], ['1', '> 0.99']];
  test.each(R)('%s is %s, as gtsummary writes it', (x: string, text: string) => {
    expect(shownValue(read('g.json', '{"p": ' + x + '}'), 'p', { style: 'gtsummary' })).toEqual({ text });
  });
});

describe('a key,value file with no row of names', () => {
  // Stata: file write h "n," (e(N)) _n "mean_price," (r(mean)) _n
  const KV = 'n,74\nmean_price,6165.257\n';
  test('reads with header-row=none, each row its key\'s value', () => {
    const set = readValues('---\nvalues: s.csv header-row=none\n---\n', DOC, resolver({ '/paper/s.csv': KV }));
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'n', {})).toEqual({ text: '74' });
    expect(shownValue(set, 'mean_price', { digits: '1' })).toEqual({ text: '6165.3' });
  });

  test('without it, a key that names a column says why it\'s missing', () => {
    expect(resolveValue(read('s.csv', KV), 'n', {}).warnings[0]).toBe('Value `n` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode. `n` names a column of s.csv, whose first row is read as its columns\' names. Add a row of names above it, or header-row=none.');
    // A table's real header, whose column a row's key names
    const table = readValues('---\nvalues: t.csv prefix=m\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,std.error\nage,1,0.1\nsex,2,0.2\n' }));
    // A wide table's years are its columns' names, not data
    const wide = readValues('---\nvalues: y.csv prefix=y\n---\n', DOC, resolver({ '/paper/y.csv': 'country,2019,2020\nUS,1,2\nUK,3,4\n' }));
    expect(resolveValue(wide, 'y.2019', {}).warnings[0]).toContain('a row\'s value in it is its key and the column\'s, as `y.US.2019`.');
    expect(resolveValue(table, 'm.term', {}).warnings[0]).toBe('Value `m.term` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode. `m.term` names the column of t.csv whose cells are its rows\' keys, as `m.age`.');
    expect(resolveValue(table, 'm.estimate', {}).warnings[0]).toBe('Value `m.estimate` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode. `m.estimate` names a column of t.csv; a row\'s value in it is its key and the column\'s, as `m.age.estimate`.');
  });

  test('a key a typo away from one a file gives is suggested', () => {
    const set = read('m.json', '{"wt": {"estimate": 1}}');
    expect(resolveValue(set, 'wt.estimat', {}).warnings[0]).toBe('Value `wt.estimat` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode. Did you mean `wt.estimate`?');
    // A short key is too short to guess at
    const short = read('s.json', '{"n": 1, "p": 2, "a": {"1": 3}, "wt": {"estimate": 1}}');
    for (const key of ['zz', 'pp', 'p.v']) expect(resolveValue(short, key, {}).warnings[0]).not.toContain('Did you mean');
    expect(resolveValue(short, 'wt.estmate', {}).warnings[0]).toContain('Did you mean `wt.estimate`?');
    expect(resolveValue(set, 'unrelated', {}).warnings[0]).toBe('Value `unrelated` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.');
  });
});

describe('a number below 1 as Stata writes it', () => {
  test('reads `.497` and `-.25` as numbers, kept as written, rounded from their values', () => {
    const set = readValues('---\nvalues: s.csv header-row=none\n---\n', DOC, resolver({ '/paper/s.csv': 'r2_adj,.4970\nb,-.25\nmean_price, 6165.257\n' }));
    expect(shownValue(set, 'r2_adj', {})).toEqual({ text: '.4970' });
    expect(shownValue(set, 'r2_adj', { digits: '2' })).toEqual({ text: '0.50' });
    expect(shownValue(set, 'b', { digits: '1', 'leading-zero': 'no' })).toEqual({ text: '-.3' });
    expect(shownValue(set, 'mean_price', { digits: '0' })).toEqual({ text: '6165' });
  });
});

describe('a format whose parts round to zero', () => {
  test('warns once, with advice that applies in a format', () => {
    const set = read('t.json', '[{"term":"x","estimate":0.0012,"conf.low":0.0004,"conf.high":0.002},{"term":"y","estimate":1,"conf.low":0,"conf.high":2}]');
    expect(shownValue(set, 'x', { format: 'apa-ci' })).toEqual({ text: '0.00, 95% CI [0.00, 0.00]', warning: 'x: `0.0012` and 2 more round to zero in this format. Add digits= or sig= to the shortcode for more digits.' });
    expect(shownValue(set, 'x', { format: 'apa-ci', sig: '2' })).toEqual({ text: '0.0012, 95% CI [0.00040, 0.0020]' });
  });

  // The advice for each placeholder, and what following it shows
  test.each([
    ['{p.value}', '0.0', '0.0041', '{p.value:p,3}', '0.004'],
    ['{p}', '0.0', '0.0041', '{p:p,3}', '0.004'],
    ['{std.error}', '0.0', '0.0021', '{std.error:3}', '0.002'],
    ['{std.error:percent,0}', '0%', '0.0021', '{std.error:percent,1}', '0.2%'],
    ['{p.value:percent,0}', '0%', '0.0041', '{p.value:percent,1}', '0.4%'],
    ['{est:2}', '0.00', '0.0012', '{est:3}', '0.001'],
  ])('%s is told to take its own digits, as the shortcode\'s don\'t reach it', (placeholder, zero, number, advised, fixed) => {
    const shown = (template: string, options = {}) => shownValue(
      readValues('---\nvalues: t.csv digits=1\nvalue-format-f: "' + template + '"\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,std.error,p.value\nx,0.0012,0.0021,0.0041\n' })),
      'x', { format: 'f', ...options });
    const warned = { text: zero, warning: 'x: `' + number + '` rounds to zero in this format. Give it its own digits in the template, as `' + advised + '`.' };
    expect(shown(placeholder)).toEqual(warned);
    expect(shown(placeholder, { digits: '4' })).toEqual(warned);
    expect(shown(advised)).toEqual({ text: fixed });
  });

  test.each([
    // A negative number is no p-value, whatever its field's name
    ['p_diff', '-0.004', '{p_diff}', {}, '{p_diff:3}', '-0.004'],
    ['p_diff', '-0.004', '{est:1}', { est: 'p_diff' }, '{est:3}', '-0.004'],
    // Nor is a proportion, which `< 0.001` would misreport
    ['p_lo', '0.0004', '{p_lo}', {}, '{p_lo:4}', '0.0004'],
    // {p} is the p-value, whatever its field's name
    ['q.value', '4.1e-13', 'p = {p}', { p: 'q.value' }, 'p = {p:p,3}', 'p < 0.001'],
    ['p.value', '0.0041', '{p.value:1,leading-zero=no}', {}, '{p.value:p,3,leading-zero=no}', '.004'],
  ])('field %s of %s in %s', (field, number, placeholder, options, advised, fixed) => {
    const shown = (template: string) => shownValue(
      readValues('---\nvalues: t.csv digits=1\nvalue-format-f: "' + template + '"\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,' + field + '\nx,1.2,' + number + '\n' })),
      'x', { format: 'f', ...options });
    expect(shown(placeholder).warning).toEndWith('as `' + advised.replace('p = ', '') + '`.');
    expect(shown(advised)).toEqual({ text: fixed });
  });

  test.each([
    ['0.0%', 0.0004, '{v}', '{v:2}', '0.04%'],
    ['0.0%', 0.0004, '{est:1}', '{est:2}', '0.04%'],
    ['"$"0.00', 0.0041, '{v}', '{v:3}', '$0.004'],
    ['0.00" kg"', 0.0041, '{v}', '{v:3}', '0.004 kg'],
    ['0.00', 1e-20, '{v}', '{v:sig=2}', '0.000000000000000000010'],
  ])('a workbook\'s number in %s keeps its format: %d in %s', (z, number, placeholder, advised, fixed) => {
    const sheet = XLSX.utils.aoa_to_sheet([['term', 'v'], ['x', number], ['other', 31.25]]);
    sheet.B2.z = z;
    sheet.B3.z = '0.00';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'A');
    const files = { '/paper/w.xlsx': new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })) };
    const shown = (template: string, key = 'x') => shownValue(
      readValues('---\nvalues: w.xlsx digits=1\nvalue-format-f: "' + template + '"\n---\n', DOC, resolver(files)),
      key, { format: 'f', est: 'v' });
    expect(shown(placeholder).warning).toEndWith('as `' + advised + '`.');
    expect(shown(advised)).toEqual({ text: fixed });
    // Another row in the same template is never multiplied
    expect(Number(shown(advised, 'other').text)).toBeCloseTo(31.25, 0);
  });

  test('advice for a p-value shown as {est} suits the other rows\' estimates', () => {
    const shown = (template: string, key: string, options = {}) => shownValue(
      readValues('---\nvalues: t.csv\nvalue-format-f: "' + template + '"\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,std.error,p.value\nage,0.0012,0.0021,0.0041\nref,1,0,\ncons,1234.5,125.4,0.0001\n' })),
      key, { format: 'f', ...options });
    expect(shown('{est:2}', 'age', { est: 'p.value' }).warning).toEndWith('as `{est:3}`.');
    expect(shown('{est:3}', 'age', { est: 'p.value' })).toEqual({ text: '0.004' });
    expect(shown('{est:3}', 'ref')).toEqual({ text: '1.000' });
    expect(shown('{est:3}', 'cons')).toEqual({ text: '1234.500' });
    expect(shown('{est:0}', 'age', { est: 'p.value', style: 'percent' }).warning).toEndWith('as `{est:1}`.');
    expect(shown('{est:1}', 'age', { est: 'p.value', style: 'percent' })).toEqual({ text: '0.4%' });
  });

  test('the estimate is still told of the shortcode\'s digits= beside a field that isn\'t', () => {
    const set = readValues('---\nvalues: t.csv digits=1\nvalue-format-f: "{est} {p.value}"\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,p.value\nx,0.0012,0.034\n' }));
    const { warning } = shownValue(set, 'x', { format: 'f' });
    expect(warning).toContain('`0.0012` rounds to zero in this format. Add digits= or sig= to the shortcode');
    expect(warning).toContain('`0.034` rounds to zero in this format. Give it its own digits in the template, as `{p.value:p,3}`.');
  });
});

describe('--check', () => {
  test('lists each value that differs on its own line, where its shortcode is', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-located-'));
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1250, "m": 3}');
    fs.writeFileSync(paper, '---\nvalues: r.json\n---\n\nN = {{< var n >}}.\n\nM = {{< var m >}}.\n');
    const { argv } = process;
    const { log, error } = console;
    const errors: string[] = [];
    try {
      console.log = () => {};
      console.error = (line: unknown) => { errors.push(String(line)); };
      const run = (...args: string[]) => { process.argv = ['node', 'cli.js', ...args]; return main(); };
      await run(paper);
      fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1300, "m": 4}');
      await expect(run(paper, '--check', path.join(dir, 'paper.docx'))).rejects.toThrow('2 values in paper.docx differ from what the values files give now, so it was exported before the analysis changed.');
      expect(errors).toEqual([paper + ':5:5: {{< var n >}} shows 1250 in paper.docx, and the files give 1300 now', '    N = 1300.', paper + ':7:5: {{< var m >}} shows 3 in paper.docx, and the files give 4 now', '    M = 4.']);
    } finally {
      process.argv = argv;
      console.log = log;
      console.error = error;
    }
  });
});

describe('review fixes', () => {
  test('{level} is the confidence level though a row has a level field', () => {
    const set = read('l.json', '[{"term":"a","estimate":2,"conf.low":1,"conf.high":3,"level":"control"},{"term":"b","estimate":4,"conf.low":3,"conf.high":5,"level":"treated"}]');
    expect(shownValue(set, 'a', { format: 'apa-ci' })).toEqual({ text: '2.00, 95% CI [1.00, 3.00]' });
    expect(shownValue(set, 'a', { format: 'apa-ci', level: '90' })).toEqual({ text: '2.00, 90% CI [1.00, 3.00]' });
  });

  test('a missing key\'s suggestion among 200,000 keys is quick', () => {
    const json = '{' + Array.from({ length: 200_000 }, (_, k) => '"key' + String(k).padStart(6, '0') + '":' + k).join(',') + '}';
    const set = read('big.json', json);
    const started = performance.now();
    const warning = resolveValue(set, 'kez000123x', {}).warnings[0];
    expect(performance.now() - started).toBeLessThan(400);
    expect(warning).toContain('isn\'t in any file');
  }, 30_000);

  test('--check places a value at the shortcode read, not one in code', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-code-'));
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1250}');
    fs.writeFileSync(paper, '---\nvalues: r.json\n---\n\nWrite `{{< var n >}}`.\n\nN = {{< var n >}}.\n');
    const { argv } = process;
    const { log, error } = console;
    const errors: string[] = [];
    try {
      console.log = () => {};
      console.error = (line: unknown) => { errors.push(String(line)); };
      const run = (...args: string[]) => { process.argv = ['node', 'cli.js', ...args]; return main(); };
      await run(paper);
      fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1300}');
      await expect(run(paper, '--check', path.join(dir, 'paper.docx'))).rejects.toThrow('1 value in paper.docx differs');
      expect(errors).toEqual([paper + ':7:5: {{< var n >}} shows 1250 in paper.docx, and the files give 1300 now', '    N = 1300.']);
    } finally {
      process.argv = argv;
      console.log = log;
      console.error = error;
    }
  });
});
