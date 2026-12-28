import { describe, expect, test } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import { valueNearMissAt, valueSpanAt } from './inline-syntax';
import { readValues, resolveValue, shownValue } from './values';
import { convertMdToDocx } from './md-to-docx';
import { locatedValueWarnings, resolvedMarkdown } from './value-resolve';

const DOC = '/paper/paper.md';
function resolver(files: Record<string, string>, times: Record<string, number> = {}, commits: Record<string, number> = {}) {
  return {
    resolveRelative: (_: string, relative: string) => '/paper/' + relative,
    readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
    modifiedTime: (file: string) => times[file] ?? (file in files ? 1000 : undefined),
    committedLater: (pairs: readonly (readonly [{ path: string }, { path: string }])[]) =>
      pairs.map(([{ path: file }, { path: script }]) => (commits[file] && commits[script] ? commits[script] > commits[file] : undefined)),
  };
}
const read = (name: string, text: string, frontmatter = '') => readValues('---\nvalues: ' + name + '\n' + frontmatter + '---\n', DOC, resolver({ ['/paper/' + name]: text }));

// jsonlite::write_json(broom::tidy(lm(mpg ~ wt, mtcars), conf.int = TRUE), digits = NA)
const TIDY = JSON.stringify([
  { term: '(Intercept)', estimate: 37.2851, 'std.error': 1.8776, statistic: 19.858, 'p.value': 8.24e-19, 'conf.low': 33.4505, 'conf.high': 41.1198 },
  { term: 'wt', estimate: -5.3445, 'std.error': 0.5591, statistic: -9.559, 'p.value': 0.0043, 'conf.low': -6.4863, 'conf.high': -4.2026 },
]);

describe('a JSON list of records, as jsonlite writes a data frame', () => {
  test('gives each record by its term, and by its place', () => {
    const set = read('m.json', TIDY);
    expect(shownValue(set, 'wt', { format: 'est-ci', digits: '2' })).toEqual({ text: '-5.34 (-6.49 to -4.20)' });
    expect(shownValue(set, '_Intercept_.estimate', {})).toEqual({ text: '37.2851' });
    expect(shownValue(set, '1.estimate', {})).toEqual({ text: '-5.3445' });
  });

  test('by parmest\'s parm too, but not where a record has no name', () => {
    expect(shownValue(read('p.json', '[{"parm":"mpg","estimate":1},{"parm":"wt","estimate":2}]'), 'wt.estimate', {})).toEqual({ text: '2' });
    expect(read('p.json', '[{"term":"a","estimate":1},{"estimate":2}]').values.has('a.estimate')).toBe(false);
  });
});

describe('the journal formats built in', () => {
  const set = read('m.json', TIDY);

  test.each([
    ['apa', '-5.34, 95% CI [-6.49, -4.20], p = .004'],
    ['apa-ci', '-5.34, 95% CI [-6.49, -4.20]'],
    ['nejm', '-5.34 (95% CI, -6.49 to -4.20); P=0.004'],
    ['nejm-ci', '-5.34 (95% CI, -6.49 to -4.20)'],
    ['p', 'p = 0.004'],
  ])('%s', (format: string, text: string) => {
    expect(shownValue(set, 'wt', { format })).toEqual({ text });
  });

  test('{p} is a p-value key itself, a JSON scalar, or the field p= names', () => {
    expect(shownValue(set, 'wt.p.value', { format: 'p' })).toEqual({ text: 'p = 0.004' });
    expect(shownValue(read('r.json', '{"pv": 0.0004}'), 'pv', { format: 'p' })).toEqual({ text: 'p < 0.001' });
    const two = read('t.csv', 'term,estimate,p.value,pval\nage,1,0.03,0.04\n');
    expect(shownValue(two, 'age', { format: 'p' }).warning).toBe('age: Several fields could be the p-value: p.value, pval. Choose one with p=.');
    expect(shownValue(two, 'age', { format: 'p', p: 'pval' })).toEqual({ text: 'p = 0.040' });
    expect(shownValue(read('n.csv', 'term,estimate,conf.low,conf.high\nage,1,0,2\n'), 'age', { format: 'apa' }).warning).toBe('age: No p-value field for {p}. Choose one with p=.');
  });

  test('a Stata layout\'s p, and its 90% interval labeled so', () => {
    const parm = read('p.csv', 'parm,estimate,p,min90,max90\nmpg,-49.5,0.567,-200,100\n');
    expect(shownValue(parm, 'mpg', { format: 'nejm' })).toEqual({ text: '-49.50 (90% CI, -200.00 to 100.00); P=0.57' });
  });
});

describe('style=p2 and style=sci', () => {
  const set = read('r.json', '{"a": 0.512, "b": 0.0312, "c": 0.0043, "d": 0.0004, "e": 0.00995, "f": 1, "t": 2.6e-20, "big": 1.2e6, "n": 9.96, "z": 0}');

  test.each([['a', '0.51'], ['b', '0.03'], ['c', '0.004'], ['d', '< 0.001'], ['e', '0.01'], ['f', '> 0.99']])('p2 of %s is %s', (key: string, text: string) => {
    expect(shownValue(set, key, { style: 'p2' })).toEqual({ text });
  });

  test('sci writes × 10 to a power, its first part rounded as asked', () => {
    expect(shownValue(set, 't', { style: 'sci' })).toEqual({ text: '2.6 \u00d7 10\u207b\u00b2\u2070' });
    expect(shownValue(set, 'big', { style: 'sci' })).toEqual({ text: '1.2 \u00d7 10\u2076' });
    expect(shownValue(set, 'n', { style: 'sci', digits: '1' })).toEqual({ text: '1.0 \u00d7 10\u00b9' });
    expect(shownValue(set, 'z', { style: 'sci' })).toEqual({ text: '0' });
  });

  test('a number digits round to zero shows, with a warning', () => {
    expect(shownValue(set, 't', { digits: '2' })).toEqual({ text: '0.00', warning: '`2.6e-20` rounds to 0.00 with 2 digits. Add style=sci, or style=p for a p-value, to show it.' });
    expect(shownValue(set, 'z', { digits: '2' })).toEqual({ text: '0.00' });
  });
});

describe('options that can\'t all be followed', () => {
  test('an option given twice keeps the shortcode from being read, with a warning', () => {
    expect(valueSpanAt('{{< var x digits=2 digits=1 >}}', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< var x digits=2 digits=1 >}}', 0)).toEqual({ end: 31, message: 'It isn\'t read as a value: `digits=` is given twice. Keep one.' });
  });

  test('sig= with a p-value style, or with digits=, shows the shortcode', () => {
    const set = read('r.json', '{"p": 0.03}');
    expect(shownValue(set, 'p', { style: 'p', sig: '2' }).text).toBeUndefined();
    expect(shownValue(set, 'p', { sig: '2', digits: '2' }).warning).toBe('Give `digits=` or `sig=`, not both, so `p` shows its shortcode.');
  });
});

describe('a value\'s warning with where it is', () => {
  test('names the line and column of each shortcode, and of values: for a file\'s', () => {
    const markdown = '---\nvalues: [r.json, gone.json]\n---\n\nN = {{< var nope >}}.\n\nAnd {{< VAR n >}}.\n';
    const set = readValues(markdown, DOC, resolver({ '/paper/r.json': '{"n": 1}' }));
    expect(locatedValueWarnings(markdown, set, 'p.md').map(warning => warning.located)).toEqual([
      'p.md:2:1: Values file gone.json couldn\'t be read.',
      'p.md:7:5: {{< VAR n >}}: It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.',
      'p.md:2:1: 1 value may be in gone.json, so it shows its shortcode.',
    ]);
  });

  test('counts the keys that may be in a file that couldn\'t be read, and lists those that can\'t', async () => {
    const text = 'N = {{< var n >}}, {{< var m.a >}}, {{< var m.b zz=1 >}}, {{< cell m.B2 >}}, {{< var typo >}}, {{< cell B9 >}}.\n';
    const located = (values: string, files: Record<string, string>) => {
      const markdown = '---\nvalues:' + values + '\n---\n\n' + text;
      return locatedValueWarnings(markdown, readValues(markdown, DOC, resolver(files)), 'p.md').map(warning => warning.located.replace(/ isn't in any file.*/, ' missing'));
    };
    const files = { '/paper/r.json': '{"n": 1}' };
    const listed = located('\n  - r.json\n  - gone.csv prefix=m', files);
    expect(listed.map(warning => warning.replace(/^[^ ]* /, ''))).toEqual([
      'Values file gone.csv couldn\'t be read.', '`zz=` isn\'t an option; did you mean `lo=`?', 'Value `typo` missing', 'Cell `B9` missing',
      '3 values may be in gone.csv, so they show their shortcodes.',
    ]);
    // One not valid is as one not found, and with no prefix may hold any key,
    // but a JSON file no cell
    expect(located('\n  - r.json\n  - gone.csv', files).filter(warning => / missing$/.test(warning))).toEqual([]);
    expect(located('\n  - r.json\n  - bad.json', { ...files, '/paper/bad.json': '{' }).filter(warning => / missing$/.test(warning))).toEqual([expect.stringContaining('Cell `m.B2`'), expect.stringContaining('Cell `B9`')]);
    // Only the files each may be in are named
    expect(located('\n  - gone.csv prefix=m\n  - lost.csv prefix=z', files).at(-1)).toBe('p.md:2:1: 3 values may be in gone.csv, so they show their shortcodes.');
    // All read, so each is listed
    expect(located('\n  - r.json\n  - m.csv prefix=m', { ...files, '/paper/m.csv': 'k,value\nz,1\n' }).filter(warning => / missing$/.test(warning))).toHaveLength(4);
    // A row or a list that a file gives is told of as before
    const rows = readValues('---\nvalues: [t.json, gone.csv]\n---\n', DOC, resolver({ '/paper/t.json': '{"age": {"estimate": 41, "lo": 39, "hi": 42}, "ci": [1, 2]}' }));
    expect(resolveValue(rows, 'age', {})).toMatchObject({ warnings: ['age is a row. Try format=est-ci.'] });
    for (const key of ['age', 'ci']) expect(resolveValue(rows, key, {}).unread).toBeUndefined();
    const markdown = '---\nvalues:\n  - r.json\n  - gone.csv\n---\n\n' + text.repeat(100);
    const result = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver(files) });
    expect(result.valueWarnings).toEqual(['Values file gone.csv couldn\'t be read.', '`zz=` isn\'t an option; did you mean `lo=`?', '500 values may be in gone.csv, so they show their shortcodes.']);
  });
});

describe('from= in a git checkout', () => {
  const files = { '/paper/m.csv': 'term,estimate\nage,1\n', '/paper/a.R': 'x\n' };
  const markdown = '---\nvalues: m.csv from=a.R\n---\n';

  test('compares commits where both are committed unchanged, as in a fresh clone', () => {
    const times = { '/paper/m.csv': 1000, '/paper/a.R': 2000 };
    expect(readValues(markdown, DOC, resolver(files, times, { '/paper/m.csv': 5000, '/paper/a.R': 4000 })).warnings).toEqual([]);
    expect(readValues(markdown, DOC, resolver(files, times, { '/paper/m.csv': 4000, '/paper/a.R': 5000 })).warnings).toHaveLength(1);
    // A script with changes since its commit has none, so its time decides
    expect(readValues(markdown, DOC, resolver(files, times, { '/paper/m.csv': 5000 })).warnings).toHaveLength(1);
  });

  test('asks git once of all the files older than theirs, and puts each warning where its file\'s others are', () => {
    const names = ['a', 'b', 'c', 'd'];
    const files = Object.fromEntries(names.flatMap(name => [['/paper/' + name + '.csv', 'term,estimate\n' + name + ',1\n'], ['/paper/' + name + '.R', 'x\n']]));
    const times = Object.fromEntries(Object.keys(files).map(file => [file, file.endsWith('.R') ? 2000 : 1000]));
    // b was committed after its script, and d is newer than one of its two
    const base = resolver(files, { ...times, '/paper/a.R': 500 }, { '/paper/b.R': 4000, '/paper/b.csv': 5000 });
    const asked: string[][] = [];
    const counted = { ...base, committedLater: (pairs: Parameters<typeof base.committedLater>[0]) => {
      asked.push(pairs.map(pair => pair.map(({ path }) => path.slice(7)).join()));
      return base.committedLater(pairs);
    } };
    const markdown = '---\nvalues:\n  - a.csv from=gone.R lo=x\n  - b.csv from=b.R lo=x\n  - c.csv from=c.R,gone.R,d.R lo=x\n  - d.csv from=a.R,d.R lo=x\n---\n';
    const set = readValues(markdown, DOC, counted);
    expect(asked).toEqual([['b.csv,b.R', 'c.csv,c.R', 'c.csv,d.R', 'd.csv,d.R']]);
    const older = (file: string, script: string) => file + ' is older than ' + script + ', which changed after it was written, so its values may be out of date. Rerun the analysis.';
    const incomplete = (file: string) => file + ' needs lo= and hi= together. The incomplete mapping is ignored.';
    const missing = (file: string) => file + ': from=gone.R isn\'t a file it can find.';
    // One for a file, though both its scripts are newer
    const warnings = [missing('a.csv'), incomplete('a.csv'), incomplete('b.csv'), older('c.csv', 'c.R'), missing('c.csv'), incomplete('c.csv'), older('d.csv', 'd.R'), incomplete('d.csv')];
    expect(set.warnings).toEqual(warnings);
    expect(set.issues.map(({ message }) => message)).toEqual(warnings);
    expect(set.issues.map(({ line }) => line)).toEqual([2, 2, 3, 4, 4, 4, 5, 5]);
    expect([...set.stale.keys()]).toEqual(['/paper/c.csv', '/paper/d.csv']);
  });
});

describe('review fixes', () => {
  test('format=p on a key that is no part of an estimate takes its row\'s p-value', () => {
    const set = read('m.json', '[{"term":"a","n":0.2,"p.value":0.03},{"term":"b","n":0.4,"p.value":0.5}]');
    expect(shownValue(set, 'a.n', { format: 'p' })).toEqual({ text: 'p = 0.030' });
    const both = read('b.json', '[{"term":"a","estimate":1,"n":0.2,"p":0.04,"p.value":0.03},{"term":"b","estimate":2,"n":0.4,"p":0.5,"p.value":0.6}]');
    expect(shownValue(both, 'a', { format: 'p' })).toEqual({ text: 'p = 0.040' });
    expect(shownValue(both, 'a.n', { format: 'p' })).toEqual({ text: 'p = 0.040' });
    // p= names the parent row's field, whatever the row's names
    expect(shownValue(read('j.json', '{"m":{"estimate":1,"n":0.2,"adjusted":0.03}}'), 'm.n', { format: 'p', p: 'adjusted' })).toEqual({ text: 'p = 0.030' });
    // A key under a row with no p-value, or named as one, shows itself
    expect(shownValue(read('r.json', '{"results":{"p_interaction":0.03,"n":100}}'), 'results.p_interaction', { format: 'p' })).toEqual({ text: 'p = 0.030' });
    expect(shownValue(read('t.json', '{"m":{"estimate":1,"p.value":0.2,"p_trend":0.04}}'), 'm.p_trend', { format: 'p' })).toEqual({ text: 'p = 0.040' });
  });

  test('records within records are named once per level, not doubled', () => {
    let tree: unknown = { term: 'leaf', estimate: 1 };
    for (let depth = 0; depth < 24; depth++) tree = [{ term: 'x' + depth, kids: [tree, { term: 'y', estimate: 2 }] }, { term: 'z' + depth, estimate: 3 }];
    const started = performance.now();
    const set = read('deep.json', JSON.stringify(tree));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(shownValue(set, 'z23.estimate', {})).toEqual({ text: '3' });
  });

  test('records whose terms repeat or read as places are only positional', () => {
    const grouped = read('g.json', JSON.stringify([
      { term: '(Intercept)', y: 'a', estimate: 1 }, { term: 'x', y: 'a', estimate: 2 },
      { term: '(Intercept)', y: 'b', estimate: 3 }, { term: 'x', y: 'b', estimate: 4 },
    ]));
    expect(grouped.warnings).toEqual([]);
    expect(shownValue(grouped, '3.estimate', {})).toEqual({ text: '4' });
    const placed = read('n.json', '[{"term":"1","estimate":10},{"term":"0","estimate":20}]');
    expect(placed.warnings).toEqual([]);
    expect(shownValue(placed, '0.estimate', {})).toEqual({ text: '10' });
    expect(read('s.json', '[{"term":"a b","estimate":1},{"term":"a_b","estimate":2}]').warnings).toEqual([]);
  });

  test('p= on the file line chooses over a field named p', () => {
    const set = readValues('---\nvalues:\n  - t.csv p=pval\n---\n', DOC, resolver({ '/paper/t.csv': 'term,estimate,p,pval\nage,1,0.5,0.04\n' }));
    expect(shownValue(set, 'age', { format: 'p' })).toEqual({ text: 'p = 0.040' });
  });

  test('a sheet\'s cells clash with a prefixed file\'s of the same key', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['q']]), 'Other');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a', 'b'], [3, 4]]), 'Results');
    const files: Record<string, Uint8Array> = {
      '/paper/w.xlsx': new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })),
      '/paper/t.csv': new TextEncoder().encode('a,b\n5,6\n'),
    };
    const set = readValues('---\nvalues: [w.xlsx, t.csv prefix=Results]\n---\n', DOC, {
      resolveRelative: (_: string, relative: string) => '/paper/' + relative,
      readFile: (file: string) => files[file] ?? null,
    });
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'Results.B2', {}, 'cell').warning).toContain('is in w.xlsx and in t.csv');
  });

  test('a stale file is read again, as a commit since changes no time', () => {
    const files = { '/paper/m.csv': 'term,estimate\nage,1\n', '/paper/a.R': 'x\n' };
    const times = { '/paper/m.csv': 1000, '/paper/a.R': 2000 };
    const commits: Record<string, number> = {};
    const markdown = '---\nvalues: m.csv from=a.R\n---\n';
    // The same bytes each read, as the editor's file cache gives them
    const base = resolver(files, times, commits);
    const bytes = new Map<string, Uint8Array | null>();
    const same = { ...base, readFile: (file: string) => { if (!bytes.has(file)) bytes.set(file, base.readFile(file)); return bytes.get(file)!; } };
    expect(readValues(markdown, DOC, same).warnings).toHaveLength(1);
    commits['/paper/m.csv'] = 5000;
    commits['/paper/a.R'] = 4000;
    // Kept ten seconds, as git's own answers are
    expect(readValues(markdown, DOC, same).warnings).toHaveLength(1);
    const now = Date.now;
    Date.now = () => now() + 11_000;
    try {
      expect(readValues(markdown, DOC, same).warnings).toEqual([]);
    } finally {
      Date.now = now;
    }
  });
});

describe('a values file read once', () => {
  test('each file is read once on a cache miss', () => {
    const reads: string[] = [];
    const base = resolver({ '/paper/a.csv': 'term,estimate\nage,1\n', '/paper/b.json': '{"n": 5}' });
    const counting = { ...base, readFile: (file: string) => { reads.push(file); return base.readFile(file); } };
    const set = readValues('---\nvalues: [a.csv, b.json, gone.csv]\n---\n', '/paper/once.md', counting);
    expect(shownValue(set, 'n', {})).toEqual({ text: '5' });
    expect(set.warnings).toEqual(['Values file gone.csv couldn\'t be read.']);
    expect(reads.sort()).toEqual(['/paper/a.csv', '/paper/b.json', '/paper/gone.csv']);
  });

  test('and once where one is too large to read', () => {
    const reads: string[] = [];
    const base = resolver({ '/paper/a.csv': 'term,estimate\nage,1\n' });
    const counting = { ...base, readFile: (file: string) => {
      reads.push(file);
      if (file === '/paper/big.csv') throw new Error('too large');
      return base.readFile(file);
    } };
    const set = readValues('---\nvalues: [a.csv, big.csv]\n---\n', '/paper/once-big.md', counting);
    expect(shownValue(set, 'age', {})).toEqual({ text: '1' });
    expect(set.warnings[0]).toContain('big.csv is larger than');
    expect(reads.sort()).toEqual(['/paper/a.csv', '/paper/big.csv']);
  });
});

describe('the memo and a values file\'s own time', () => {
  test('a values file older than its script again, with the same bytes, warns', () => {
    const files = { '/paper/m.csv': 'term,estimate\nage,1\n', '/paper/a.R': 'x\n' };
    const times: Record<string, number> = { '/paper/m.csv': 3000, '/paper/a.R': 2000 };
    const base = resolver(files, times);
    const bytes = new Map<string, Uint8Array | null>();
    const same = { ...base, readFile: (file: string) => { if (!bytes.has(file)) bytes.set(file, base.readFile(file)); return bytes.get(file)!; } };
    const markdown = '---\nvalues: m.csv from=a.R\n---\n';
    expect(readValues(markdown, '/paper/memo-time.md', same).warnings).toEqual([]);
    times['/paper/m.csv'] = 1000;
    expect(readValues(markdown, '/paper/memo-time.md', same).warnings).toHaveLength(1);
  });
});

describe('CodeRabbit on #954', () => {
  test('a one-row data frame is keyed by its term and place, with no new warnings', () => {
    const one = read('one.json', '[{"term":"wt","estimate":-5.3,"conf.low":-6.3,"conf.high":-4.3,"p.value":0.0001}]');
    expect(one.warnings).toEqual([]);
    expect(shownValue(one, 'wt', { format: 'apa' })).toEqual({ text: '-5.30, 95% CI [-6.30, -4.30], p < .001' });
    expect(shownValue(one, '0.estimate', {})).toEqual({ text: '-5.3' });
    expect(shownValue(one, 'estimate', {})).toEqual({ text: '-5.3' });
    // A term that is a field's name, a number, or none at all, as glance()'s
    for (const json of ['[{"term":"estimate","estimate":1}]', '[{"term":"1","estimate":2}]', '[{"r.squared":0.75,"nobs":32}]']) {
      expect(read('x.json', json).warnings).toEqual([]);
    }
    expect(read('t.json', '[{"term":"estimate","estimate":1}]').values.has('estimate.estimate')).toBe(false);
    expect(read('n.json', '[{"term":"1","estimate":2}]').values.has('1.estimate')).toBe(false);
  });

  test('a record\'s place keeps its own row, though its term gives it again', () => {
    const files = { '/paper/a.json': '[{"term":"a","estimate":1,"lo":0,"hi":2},{"term":"b","estimate":3,"lo":2,"hi":4}]', '/paper/b.json': '{"0":{"estimate":1,"lo":0.5,"hi":1.5}}' };
    const set = readValues('---\nvalues: [a.json, b.json]\n---\n', DOC, resolver(files));
    expect(shownValue(set, '0.estimate', { format: 'est-ci' }).text).toBeUndefined();
  });

  test('commits only clear what the times say, as a rerun with the same bytes commits nothing', () => {
    const files = { '/paper/m.csv': 'term,estimate\nage,1\n', '/paper/a.R': 'x\n' };
    const markdown = '---\nvalues: m.csv from=a.R\n---\n';
    expect(readValues(markdown, '/paper/commit-order.md', resolver(files, { '/paper/m.csv': 2000, '/paper/a.R': 1000 }, { '/paper/m.csv': 4000, '/paper/a.R': 5000 })).warnings).toEqual([]);
  });

  test('a record\'s term or place yields to the file\'s own key', () => {
    expect(read('e.json', '{"m":[{"term":"x","estimate":2}],"m.x.estimate":9}').warnings).toEqual([]);
    expect(shownValue(read('e.json', '{"m":[{"term":"x","estimate":2}],"m.x.estimate":9}'), 'm.x.estimate', {})).toEqual({ text: '9' });
    expect(read('f.json', '[{"term":"x","estimate":2,"0":{"estimate":9}}]').warnings).toEqual([]);
    expect(shownValue(read('f.json', '[{"term":"x","estimate":2,"0":{"estimate":9}}]'), '0.estimate', {})).toEqual({ text: '9' });
    // None of the record's term keys, its row too, where one met the file's own
    const flat = read('h.json', '{"m":[{"term":"x","estimate":1},{"term":"y","estimate":2}],"m.x.estimate":9}');
    expect(flat.warnings).toEqual([]);
    expect(shownValue(flat, 'm.x.estimate', {})).toEqual({ text: '9' });
    expect(shownValue(flat, 'm.x', { format: 'est' }).text).toBeUndefined();
    expect(shownValue(flat, 'm.y', { format: 'est' })).toEqual({ text: '2' });
    const row = read('i.json', '{"m":[{"term":"x","estimate":1,"se":3},{"term":"y","estimate":2}],"m.x":{"estimate":9}}');
    expect(shownValue(row, 'm.x', { format: 'est' })).toEqual({ text: '9' });
    expect(row.values.has('m.x.se')).toBe(false);
    expect(shownValue(row, 'm.0.se', {})).toEqual({ text: '3' });
    // The file's own list stays, and an empty row of the key is no clash, first or last
    for (const json of ['{"m":[{"term":"x","estimate":1},{"term":"y","estimate":2}],"m.x.estimate":9,"m.x.ci":[3,4]}', '{"m.x.ci":[3,4],"m.x.estimate":9,"m":[{"term":"x","estimate":1},{"term":"y","estimate":2}]}',
      '{"m":[{"term":"x","ci":[0,1]},{"term":"y","ci":[1,2]}],"m.x.ci":[3,4]}',
      '{"m":[{"term":"x","estimate":1,"ci":0},{"term":"y","estimate":2,"ci":1}],"m.x.estimate":9,"m.x.ci":[3,4]}']) {
      expect(shownValue(read('j.json', json), 'm.x.ci', { format: 'ci' })).toEqual({ text: '3 to 4' });
    }
    // A record's scalar of a key the file gives as a list, or its list of one
    // the file gives as a value, in either order: none of its term keys
    for (const json of ['{"m.x.ci":[3,4],"m":[{"term":"x","estimate":1,"ci":0},{"term":"y","estimate":2,"ci":1}]}', '{"m":[{"term":"x","estimate":1,"ci":0},{"term":"y","estimate":2,"ci":1}],"m.x.ci":[3,4]}',
      '{"m.x.ci":5,"m":[{"term":"x","estimate":1,"ci":[0,1]},{"term":"y","estimate":2,"ci":[1,2]}]}', '{"m":[{"term":"x","estimate":1,"ci":[0,1]},{"term":"y","estimate":2,"ci":[1,2]}],"m.x.ci":5}']) {
      const set = read('o.json', json);
      expect(set.values.has('m.x.estimate')).toBe(false);
      expect(shownValue(set, 'm.0.estimate', {})).toEqual({ text: '1' });
    }
    for (const json of ['{"m.x":{},"m":[{"term":"x","estimate":1},{"term":"y","estimate":2}]}', '{"m":[{"term":"x","estimate":1},{"term":"y","estimate":2}],"m.x":{}}']) {
      expect(shownValue(read('k.json', json), 'm.x', { format: 'est' })).toEqual({ text: '1' });
    }
    expect(shownValue(read('g.json', '{"x":{"estimate":7},"m":[{"term":"x","estimate":2},{"term":"y","estimate":3}]}'), 'x.estimate', {})).toEqual({ text: '7' });
  });

  test('style=sci of a number whose shift is past 400 places', () => {
    expect(shownValue(read('s.json', '{"n": 0.1e-400}'), 'n', { style: 'sci', sig: '3' })).toEqual({ text: '1.00 \u00d7 10\u207b\u2074\u2070\u00b9' });
    // Rounded up to 10, its exponent past 400
    expect(shownValue(read('nines.csv', 'k,v\nn,' + '9'.repeat(401) + '\n'), 'n.v', { style: 'sci', sig: '3' })).toEqual({ text: '1.00 \u00d7 10\u2074\u2070\u00b9' });
    expect(shownValue(read('nine.json', '{"n": 9.996}'), 'n', { style: 'sci', sig: '3' })).toEqual({ text: '1.00 \u00d7 10\u00b9' });
  });

  test('two values that make a number before a . are escaped', () => {
    const set = read('n.json', '{"n": 12}');
    expect(resolvedMarkdown('---\nvalues: n.json\n---\n\n{{< var n >}}{{< var n >}}. Results\n', set).markdown).toContain('1212\\. Results');
  });
});

describe('a .docx field with no separator', () => {
  test('ends at its own end, not the next field\'s separator', async () => {
    const { convertMdToDocx } = await import('./md-to-docx');
    const { valueFieldsOfDocx } = await import('./value-staleness');
    const JSZip = (await import('jszip')).default;
    const markdown = '---\nvalues: n.json\n---\n\nN {{< var n >}}.\n';
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver({ '/paper/n.json': '{"n": 12}' }) });
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const bare = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const at = xml.indexOf('<w:r><w:fldChar w:fldCharType="begin"');
    expect(at).toBeGreaterThan(0);
    zip.file('word/document.xml', xml.slice(0, at) + bare + xml.slice(at));
    const fields = await valueFieldsOfDocx(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
    expect(fields.map(field => field.src)).toEqual(['{{< var n >}}']);
  });
});

describe('a record\'s keys by its term against the file\'s own, every kind and order', () => {
  const kinds = { leaf: ['1', '5'], list: ['[0,1]', '[3,4]'], row: ['{"a":1}', '{"b":2}'] } as const;
  for (const alias of Object.keys(kinds) as (keyof typeof kinds)[]) {
    for (const own of Object.keys(kinds) as (keyof typeof kinds)[]) {
      for (const first of ['record', 'file']) {
        test(alias + ' against ' + own + ', ' + first + ' first', () => {
          const records = '"m":[{"term":"x","estimate":1,"k":' + kinds[alias][0] + '},{"term":"y","estimate":2,"k":' + kinds[alias][0] + '}]';
          const file = '"m.x.k":' + kinds[own][1];
          const set = read('g.json', '{' + (first === 'record' ? records + ',' + file : file + ',' + records) + '}');
          expect(set.values.has('m.x.estimate')).toBe(false);
          expect(shownValue(set, 'm.y.estimate', {})).toEqual({ text: '2' });
          expect(shownValue(set, 'm.0.estimate', {})).toEqual({ text: '1' });
          if (own === 'leaf') expect(shownValue(set, 'm.x.k', {})).toEqual({ text: '5' });
          if (own === 'list') expect(shownValue(set, 'm.x.k', { format: 'ci' })).toEqual({ text: '3 to 4' });
          if (own === 'row') expect(set.rows.get('m.x.k')?.fields.has('b')).toBe(true);
        });
      }
    }
  }
});
