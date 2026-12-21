import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import JSZip from 'jszip';
import { valueNearMissAt } from './inline-syntax';
import { convertDocx } from './converter';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import { readValues, shownValue } from './values';
import { convertMdToDocx, ValueStrictError } from './md-to-docx';
import { createMarkdownItWithPlugin } from './test-helpers';
import { scanValues } from './lsp/crossref-language';
import { parseCsv } from './csv-parser';
import { findValueProblems } from './lsp/value-language';
import { main } from './cli';

const DOC = '/paper/paper.md';
const resolver = (files: Record<string, string>) => ({
  resolveRelative: (_: string, relative: string) => '/paper/' + relative,
  readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
});
const files = { '/paper/r.json': '{"n": 1250, "age": {"estimate": 41.237}}' };
const front = '---\nvalues: r.json\n---\n\n';

async function exported(markdown: string, strict = false): Promise<{ text: string; warnings: string[] }> {
  const { docx, warnings } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver(files), strictValues: strict });
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
  return { text: xml.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>/g, '').replace(/<[^>]+>/g, ''), warnings };
}

describe('text nearly a value\'s shortcode', () => {
  test.each([
    ['{{< VAR n >}}', 'It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.', '{{< var n >}}'],
    ['{{< var (Intercept).p.value >}}', 'It isn\'t read as a value: a key has only letters, digits, `_`, `.` and `-`, other characters as `_`, as `_Intercept_.p.value`.', '{{< var _Intercept_.p.value >}}'],
    ['{{< var n digits="2" >}}', 'It isn\'t read as a value: an option\'s value isn\'t in quotes.', '{{< var n digits=2 >}}'],
    ['{{< Var "age 18-24" >}}', 'It isn\'t read as a value: a shortcode\'s name is lower case, as `var`; a key isn\'t in quotes; a key has only letters, digits, `_`, `.` and `-`, other characters as `_`, as `age_18-24`.', '{{< var age_18-24 >}}'],
    ['{{< cell "B2" >}}', 'It isn\'t read as a value: a key isn\'t in quotes.', '{{< cell B2 >}}'],
  ])('%s says why, with the shortcode it may have meant', (src: string, message: string, fix: string) => {
    expect(valueNearMissAt(src, 0)).toEqual({ end: src.length, message, fix });
  });

  test('names no fix where none would be read', () => {
    expect(valueNearMissAt('{{< var n digits=2= >}}', 0)?.fix).toBeUndefined();
    expect(valueNearMissAt('{{< var >}}', 0)).toEqual({ end: 11, message: 'It names no key, so it isn\'t read as a value.' });
  });

  test('is none where no var or cell starts it, or no >}} ends it on its line', () => {
    expect(valueNearMissAt('{{< pagebreak >}}', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< VAR n\n>}}', 0)).toBeUndefined();
  });

  test('shows as text, marked, in the preview, and Word gets it as text, with a warning', async () => {
    const md = createMarkdownItWithPlugin();
    const html = md.render('N = {{< VAR n >}}.');
    expect(html).toContain('<span class="mm-missing-value" title="It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.">{{&lt; VAR n &gt;}}</span>');
    const { text, warnings } = await exported(front + 'N = {{< VAR n >}}.');
    expect(text).toContain('N = {{&lt; VAR n &gt;}}.');
    expect(warnings).toContain('{{< VAR n >}}: It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.');
  });

  test('is an editor warning with a quick fix, whether or not the document lists files', () => {
    const text = 'N = {{< VAR n >}} and {{< var n >}}.';
    const set = readValues(text, undefined, undefined);
    expect(findValueProblems(text, set, scanValues(text).filter(usage => usage.problem), false)).toEqual([
      { start: 4, end: 17, message: 'It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.', severity: 'warning', fix: '{{< var n >}}', fixTitle: 'Change to {{< var n >}}' },
    ]);
  });

  test('leaves other syntax inside it to read, and takes linear time on many {{<', () => {
    expect(valueNearMissAt('{{< var a {++x++} >}}', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< VAR a {{< var b >}}', 0)).toBeUndefined();
    const md = createMarkdownItWithPlugin();
    expect(md.render('{{< VAR a {{< var b >}}')).toContain('{{&lt; var b &gt;}}');
    const growth = growthOverSixteenfold(size => {
      const text = '{{<'.repeat(size);
      return fastestRun(() => { for (let i = 0; i < text.length; i += 3) valueNearMissAt(text, i); });
    }, 2000);
    expect(growth).toBeLessThan(GROWTH_LIMIT);
  });

  test('still warns after a trip through Word', async () => {
    const markdown = front + 'A {{< VAR n >}} b.\n';
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver(files) });
    const back = (await convertDocx(docx)).markdown;
    expect(back).toBe(markdown);
    await expect(exported(back, true)).rejects.toThrow('lower case');
  });

  test('isn\'t read in code', () => {
    expect(scanValues('`{{< VAR n >}}`\n\n```\n{{< VAR n >}}\n```\n')).toEqual([]);
  });
});

describe('a value\'s options', () => {
  const set = () => readValues(front, DOC, resolver(files));

  test('an option it doesn\'t know is warned of, with the one meant', () => {
    expect(shownValue(set(), 'age.estimate', { digts: '1' })).toEqual({ text: '41.237', warning: '`digts=` isn\'t an option; did you mean `digits=`?' });
    expect(shownValue(set(), 'n', { cii: '95' }).warning).toBe('`cii=` isn\'t an option; did you mean `ci=`?');
    expect(shownValue(set(), 'n', { colour: 'red' }).warning).toBe('`colour=` isn\'t an option; the options are `digits=`, `format=`, `est=`, `lo=`, `hi=`, `ci=`, `p=`, `level=`, `style=`, `sig=`, `leading-zero=`.');
  });

  test('a digits= it can\'t read shows the shortcode, not an unrounded number', () => {
    expect(shownValue(set(), 'age.estimate', { digits: 'x' })).toEqual({ warning: '`digits=x` isn\'t source or a number from 0 to 99, so `age.estimate` shows its shortcode.' });
    expect(shownValue(set(), 'age', { digits: 'x', format: 'est' }).text).toBeUndefined();
  });
});

describe('a key two places give differently', () => {
  const read = (frontmatter: string, given: Record<string, string>) => readValues('---\n' + frontmatter + '\n---\n', DOC, resolver(given));

  test('a row given twice with different fields shows its shortcode with a format', () => {
    const set = read('values: m.csv', { '/paper/m.csv': 'term,estimate,se\nage,1,3\nage,2,3' });
    expect(shownValue(set, 'age', { format: 'est' })).toEqual({ warning: 'Row `age` is given twice, at lines 2 and 3, with different values, so it shows its shortcode.' });
    const same = read('values: m.csv', { '/paper/m.csv': 'term,estimate,se\nage,1,3\nage,1,3' });
    expect(shownValue(same, 'age', { format: 'est' })).toEqual({ text: '1' });
  });

  test('a later file\'s own row conflict counts though its first row is the earlier file\'s', () => {
    const set = read('values: [a.csv, b.csv]', { '/paper/a.csv': 'term,estimate,se\nage,1,0.1', '/paper/b.csv': 'term,estimate,se\nage,1,0.1\nage,2,0.2' });
    expect(shownValue(set, 'age', { format: 'est' }).text).toBeUndefined();
  });

  test('a row two files give differently shows its shortcode with a format', () => {
    const set = read('values: [a.csv, b.csv]', { '/paper/a.csv': 'term,estimate,conf.low,conf.high\nage,1.5,1,2', '/paper/b.csv': 'term,estimate,conf.low,conf.high\nage,2.5,2,3' });
    for (const format of ['est-ci', 'est', 'ci']) {
      expect(shownValue(set, 'age', { format })).toEqual({ warning: 'Row `age` is given by /paper/a.csv and b.csv with different values, so it shows its shortcode. Give one file a prefix=.' });
    }
  });

  test('a later file\'s own two values conflict though one is the earlier file\'s', () => {
    const set = read('values: [a.csv, b.csv]', { '/paper/a.csv': 'term,estimate\nage,1', '/paper/b.csv': 'term,estimate\nage,1\nage,2' });
    expect(shownValue(set, 'age.estimate', {}).text).toBeUndefined();
  });

  test('modelsummary\'s repeated parts and terms are no conflict', async () => {
    const body = 'part,term,statistic,(1)\nestimates,wt,estimate,-3.878\nestimates,wt,conf.int,"[-5.172, -2.584]"\nestimates,hp,estimate,-0.032\nestimates,hp,conf.int,"[-0.05, -0.01]"\ngof,Num.Obs.,,32\n';
    const set = read('values: m.csv', { '/paper/m.csv': body });
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'wt', { format: 'est-ci' })).toEqual({ text: '-3.878 (-5.172 to -2.584)' });
    const { docx } = await convertMdToDocx('---\nvalues: m.csv\n---\n\nB = {{< var wt format=est-ci >}}.', { documentPath: DOC, embedResolver: resolver({ '/paper/m.csv': body }), strictValues: true });
    expect(docx.length).toBeGreaterThan(0);
  });
});

describe('value-strict', () => {
  test('stops export at a value\'s warning, and exports a document without one', async () => {
    const bad = front + 'N = {{< var nn >}}.';
    await expect(exported(bad, true)).rejects.toThrow(ValueStrictError);
    await expect(exported('---\nvalues: r.json\nvalue-strict: true\n---\n\nN = {{< var n digts=2 >}}.')).rejects.toThrow('Export stopped because value-strict is on and a value has a warning:\n- `digts=` isn\'t an option; did you mean `digits=`?');
    expect((await exported(front + 'N = {{< var n >}}.', true)).text).toContain('N = 1250.');
    expect((await exported(bad)).text).toContain('N = {{&lt; var nn &gt;}}.');
  });

  test('stops at a file\'s warning and at text nearly a shortcode', async () => {
    await expect(exported('---\nvalues: [r.json, gone.json]\n---\n\nN = {{< var n >}}.', true)).rejects.toThrow('Values file gone.json couldn\'t be read.');
    await expect(exported(front + 'N = {{< VAR n >}}.', true)).rejects.toThrow('lower case');
  });

  test('stops at a value in a caption', async () => {
    const table = '| a |\n| --- |\n| 1 |\n\n: Rates {{< VAR n >}} {#tbl-rates}\n';
    await expect(exported(front + table, true)).rejects.toThrow('lower case');
    await expect(exported(front + table.replace('VAR n', 'var nn'), true)).rejects.toThrow('Value `nn`');
    expect((await exported(front + table.replace('VAR n', 'var n'), true)).text).toContain('Rates 1250');
  });

  test('stops at a value within a caption\'s tracked change', async () => {
    const table = '| a |\n| --- |\n| 1 |\n\n: Rates {~~old~>{{< VAR n >}}~~} {#tbl-rates}\n';
    await expect(exported(front + table, true)).rejects.toThrow('lower case');
  });

  test('stops at an unknown option of a value within a caption\'s tracked change', async () => {
    const table = '| a |\n| --- |\n| 1 |\n\n: Rates {++{{< var n digts=2 >}}++} {#tbl-rates}\n';
    await expect(exported(front + table, true)).rejects.toThrow('digts=');
  });

  test('is a frontmatter setting of true or false', () => {
    expect(readValues('---\nvalue-strict: true\n---\n', DOC, undefined).strict).toBe(true);
    expect(readValues('---\nvalue-strict: yes\n---\n', DOC, undefined).warnings).toEqual(['value-strict must be true or false.']);
  });

  test('--strict stops the CLI, writing nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-strict-'));
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1250}');
    fs.writeFileSync(paper, '---\nvalues: r.json\n---\n\nN = {{< var nn >}}.\n');
    const { argv } = process;
    const { log, error } = console;
    try {
      process.argv = ['node', 'cli.js', paper, '--strict'];
      console.log = () => {};
      console.error = () => {};
      await expect(main()).rejects.toThrow('Export stopped because value-strict is on');
      expect(fs.existsSync(path.join(dir, 'paper.docx'))).toBe(false);
      process.argv = ['node', 'cli.js', paper];
      await main();
      expect(fs.existsSync(path.join(dir, 'paper.docx'))).toBe(true);
    } finally {
      process.argv = argv;
      console.log = log;
      console.error = error;
    }
  });
});

describe('review fixes', () => {
  test('a third row of a key that differs from the second conflicts', () => {
    const set = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"r": {"estimate": 1}, "r": {"lo": 0}, "r": {"lo": 9}}' }));
    expect(set.conflicts.get('r')).toContain('lines 1 and 1');
    // Named by the rows that differ, the second and third
    const lines = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{\n"r": {"estimate": 1},\n"r": {"lo": 0},\n"r": {"lo": 9}\n}' }));
    expect(lines.conflicts.get('r')).toContain('lines 3 and 4');
  });

  test('a CSV cut at its limit keeps the rows that fit, by their own width', () => {
    let cut = false;
    expect(parseCsv('k,v\na,1\nb,2\nc,3,4\n', ',', { truncate: { cells: 8, truncated: () => { cut = true; } } })).toEqual([['k', 'v'], ['a', '1'], ['b', '2']]);
    expect(cut).toBe(true);
  });

  test('rows whose intervals differ conflict', () => {
    const set = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"r": {"estimate": 1, "ci": [0, 2]}, "r": {"estimate": 1, "ci": [0, 9]}}' }));
    expect(set.conflicts.has('r')).toBe(true);
  });

  test('a third file\'s row that differs from the second\'s conflicts', () => {
    const set = readValues('---\nvalues: [a.json, b.json, c.json]\n---\n', DOC, resolver({
      '/paper/a.json': '{"r": {"estimate": 1}}', '/paper/b.json': '{"r": {"lo": 0}}', '/paper/c.json': '{"r": {"lo": 9}}',
    }));
    expect(set.conflicts.get('r')).toContain('/paper/b.json and c.json');
  });

  test('a format on a key reads its row\'s conflict', () => {
    const set = readValues('---\nvalues: [a.json, b.json]\n---\n', DOC, resolver({
      '/paper/a.json': '{"age": {"estimate": 1, "lo": 0, "hi": 2}}', '/paper/b.json': '{"age": {"lo": 9}}',
    }));
    expect(shownValue(set, 'age.estimate', { format: 'est-ci' }).text).toBeUndefined();
    expect(shownValue(set, 'age.estimate', {}).text).toBe('1');
  });
});
