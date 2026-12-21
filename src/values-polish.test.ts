import { describe, expect, test } from 'bun:test';
import { valueNearMissAt, valueSpanAt } from './inline-syntax';
import { readValues, shownValue } from './values';
import { locatedValueWarnings } from './value-resolve';

const DOC = '/paper/paper.md';
function resolver(files: Record<string, string>, times: Record<string, number> = {}, commits: Record<string, number> = {}) {
  return {
    resolveRelative: (_: string, relative: string) => '/paper/' + relative,
    readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
    modifiedTime: (file: string) => times[file] ?? (file in files ? 1000 : undefined),
    committedTime: (file: string) => commits[file],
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

  test('a Stata layout\'s p, and its 90% interval warned of', () => {
    const parm = read('p.csv', 'parm,estimate,p,min90,max90\nmpg,-49.5,0.567,-200,100\n');
    expect(shownValue(parm, 'mpg', { format: 'nejm' })).toEqual({ text: '-49.50 (95% CI, -200.00 to 100.00); P=0.57', warning: 'mpg: The template says 95% CI but the interval is 90%.' });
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
      'p.md:5:5: Value `nope` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.',
      'p.md:7:5: {{< VAR n >}}: It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.',
    ]);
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
});
