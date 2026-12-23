import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { main } from './cli';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { scanValues } from './lsp/crossref-language';
import { findValueProblems, valueCompletions, valueHoverMarkdown } from './lsp/value-language';
import { createMarkdownItWithPlugin } from './test-helpers';
import { locatedValueWarnings, resolvedMarkdown } from './value-resolve';
import { readTablesEagerly, readValues, shownValue, valueFilesOf } from './values';

const DOC = '/paper/paper.md';
const resolver = (files: Record<string, string | Uint8Array>) => ({
  resolveRelative: (_: string, relative: string) => '/paper/' + relative,
  readFile: (file: string) => {
    const found = files[file];
    return found === undefined ? null : typeof found === 'string' ? new TextEncoder().encode(found) : found;
  },
});
const CSV = 'term,estimate,conf.low,conf.high,p.value,note\nage,41.249,39.86,43,0.0342,text\nwt,2.45,1,4,0.5,\n';
const FILES = { '/paper/e.csv': CSV, '/paper/n.csv': 'key,value\nbirths,1472\n' };
const LIST = 'values:\n  - e.csv digits=1\n  - n.csv prefix=n\n';
const read = (frontmatter: string, files: Record<string, string | Uint8Array> = FILES) => readValues('---\n' + frontmatter + '\n---\n', DOC, resolver(files));

describe('digits= on a values file', () => {
  test('is read from its line, in a list of either kind', () => {
    expect(valueFilesOf('---\n' + LIST + '---\n')).toEqual([{ path: 'e.csv', digits: '1', line: 2 }, { path: 'n.csv', prefix: 'n', line: 3 }]);
    expect(valueFilesOf('---\nvalues: ["e.csv" digits=source prefix=m]\n---\n')).toEqual([{ path: 'e.csv', digits: 'source', prefix: 'm', line: 1 }]);
  });

  test('is warned of with a space after its =, and the number after it not read', () => {
    const set = read('values: e.csv digits= 1 est=estimate');
    expect(set.warnings).toEqual(['e.csv: digits= isn\'t source or a number from 0 to 99, so it\'s ignored.']);
    expect(shownValue(set, 'age', { format: 'est' })).toEqual({ text: '41.249' });
    expect(read('values: e.csv # digits= is off').warnings).toEqual([]);
  });

  test('rounds and pads its numbers, and no other file\'s', () => {
    const set = read(LIST);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ text: '41.2' });
    expect(shownValue(set, 'age.conf.high', {})).toEqual({ text: '43.0' });
    expect(shownValue(set, 'n.births', {})).toEqual({ text: '1472' });
    expect(shownValue(set, 'B2', {}, 'cell')).toEqual({ text: '41.2' });
    expect(shownValue(set, 'n.B2', {}, 'cell')).toEqual({ text: '1472' });
    // Text stays, with no warning, as under value-digits
    expect(shownValue(set, 'age.note', {})).toEqual({ text: 'text' });
  });

  test('loses to the shortcode\'s own digits= and sig=, which round the file\'s number', () => {
    const set = read(LIST);
    // 2.45 to one digit is 2.5, which would round to 3
    expect(shownValue(set, 'wt.estimate', {}).text).toBe('2.5');
    expect(shownValue(set, 'wt.estimate', { digits: '0' }).text).toBe('2');
    expect(shownValue(set, 'age.estimate', { digits: '2' }).text).toBe('41.25');
    expect(shownValue(set, 'age.estimate', { digits: 'source' }).text).toBe('41.249');
    expect(shownValue(set, 'age.estimate', { sig: '4' }).text).toBe('41.25');
    expect(shownValue(set, 'wt', { format: 'est-ci', digits: '2' }).text).toBe('2.45 (1.00 to 4.00)');
    expect(shownValue(set, 'wt', { format: 'est-ci', digits: 'source' }).text).toBe('2.45 (1 to 4)');
  });

  test('beats value-digits, which the other files keep', () => {
    const set = read(LIST + 'value-digits: 2');
    expect(shownValue(set, 'age.estimate', {}).text).toBe('41.2');
    expect(shownValue(set, 'age', { format: 'ci' }).text).toBe('39.9 to 43.0');
    expect(shownValue(set, 'n.births', {}).text).toBe('1472.00');
    const source = read('values: e.csv digits=source\nvalue-digits: 0\nvalue-decimal-mark: comma');
    expect(shownValue(source, 'age.estimate', {}).text).toBe('41,249');
    expect(shownValue(source, 'age', { format: 'ci' }).text).toBe('39,86 to 43');
  });

  // Every way a number shows, the same as with the document's setting
  test.each(['1', '0', 'source', '12'])('%s shows what value-digits does', digits => {
    const templates = '\nvalue-format-mine: "{est} [{lo}, {hi}] {p.value} {est:3}"';
    const byFile = read('values: e.csv digits=' + digits + templates);
    const byDocument = read('values: e.csv\nvalue-digits: ' + digits + templates);
    for (const key of ['age', 'wt', 'age.estimate', 'age.p.value', 'age.note']) {
      for (const options of [{}, { style: 'p' }, { style: 'percent' }, { style: 'sci' }, { sig: '2' }, { digits: '2' },
        ...['est', 'lo', 'hi', 'ci', 'est-ci', 'apa', 'nejm', 'p', 'mine'].flatMap(format => [{ format }, { format, digits: '2' }])] as Record<string, string>[]) {
        expect({ key, options, ...shownValue(byFile, key, options) }).toEqual({ key, options, ...shownValue(byDocument, key, options) });
      }
    }
    for (const options of [{}, { format: 'est' }, { format: 'ci', lo: 'C2', hi: 'D2' }] as Record<string, string>[]) {
      expect(shownValue(byFile, 'B2', options, 'cell')).toEqual(shownValue(byDocument, 'B2', options, 'cell'));
    }
  });

  test('is each listing\'s own, where one file is listed twice', () => {
    const set = read('values:\n  - e.csv prefix=a digits=1\n  - e.csv prefix=b digits=0\n  - e.csv');
    for (const [prefix, shown, ci] of [['a.', '41.2', '39.9 to 43.0'], ['b.', '41', '40 to 43'], ['', '41.249', '39.86 to 43']]) {
      expect(shownValue(set, prefix + 'age.estimate', {}).text).toBe(shown);
      expect(shownValue(set, prefix + 'age', { format: 'ci' }).text).toBe(ci);
      expect(shownValue(set, prefix + 'B2', {}, 'cell').text).toBe(shown);
    }
  });

  test.each([false, true])('is that of the file a value comes from, where two give its row (eager: %p)', eager => {
    readTablesEagerly(eager);
    try {
      const files = { '/paper/a.csv': 'id,x,y\nk,1.25,2\n', '/paper/b.csv': 'id,x,z\nk,1.25,3.456\n' };
      const set = read('values: [a.csv digits=0, b.csv digits=2]', files);
      expect(shownValue(set, 'k.x', {}).text).toBe('1');
      expect(shownValue(set, 'k.y', {}).text).toBe('2');
      expect(shownValue(set, 'k.z', {}).text).toBe('3.46');
      expect(shownValue(set, 'k.z', { format: 'est' }).text).toBe('3.46');
    } finally {
      readTablesEagerly(false);
    }
  });

  test.each([false, true])('reaches a modelsummary table\'s model keys (eager: %p)', eager => {
    readTablesEagerly(eager);
    try {
      const set = read('values: s.csv digits=2\nvalue-digits: 0', { '/paper/s.csv': 'part,term,statistic,(1),(2)\nestimates,age,estimate,1.23456,2.34567\nestimates,age,conf.int,"[0.98765, 1.5]","[2, 3]"\ngof,R2,,0.71234,0.8\n' });
      expect(shownValue(set, 'age._1_', {}).text).toBe('1.23');
      expect(shownValue(set, 'age._2_', { format: 'est-ci' }).text).toBe('2.35 (2.00 to 3.00)');
      expect(shownValue(set, 'R2._2_', {}).text).toBe('0.80');
    } finally {
      readTablesEagerly(false);
    }
  });

  test('leaves a p-value its own digits by the forms the guide gives', () => {
    const set = read('values: e.csv digits=1\nvalue-format-mine: "{est}, p = {p.value:p,3}"');
    expect(shownValue(set, 'age.p.value', { style: 'p', digits: '3' })).toEqual({ text: '0.034' });
    expect(shownValue(set, 'age', { format: 'mine' })).toEqual({ text: '41.2, p = 0.034' });
    expect(shownValue(set, 'age', { format: 'p', digits: '3' })).toEqual({ text: 'p = 0.034' });
  });

  // The default is for estimates, and would show 0.0342 and 0.0004 alike,
  // as < 0.1
  test.each(['values: e.csv digits=1', 'values: e.csv\nvalue-digits: 1', 'values: e.csv digits=0\nvalue-digits: 1'])('leaves a p-value shown as one its digits: %s', settings => {
    const set = read(settings + '\nvalue-format-mine: "{est} {p.value:p} {p.value:p2} {p.value:gtsummary} {p.value:p,1}"\nvalue-format-bare: "{p.value}"');
    const tiny = read(settings, { '/paper/e.csv': CSV.replace('0.0342', '0.0004') });
    for (const style of ['p', 'p2', 'gtsummary']) {
      expect(shownValue(tiny, 'age.p.value', { style })).toEqual({ text: '< 0.001' });
      expect(shownValue(tiny, 'E2', { style }, 'cell')).toEqual({ text: '< 0.001' });
    }
    expect(shownValue(set, 'age.p.value', { style: 'p' })).toEqual({ text: '0.034' });
    expect(shownValue(set, 'age.p.value', { style: 'p', digits: '1' })).toEqual({ text: '< 0.1' });
    expect(shownValue(set, 'age', { format: 'p' })).toEqual({ text: 'p = 0.034' });
    expect(shownValue(tiny, 'age', { format: 'p' })).toEqual({ text: 'p < 0.001' });
    expect(shownValue(set, 'age', { format: 'apa' })).toEqual({ text: '41.25, 95% CI [39.86, 43.00], p = .034' });
    expect(shownValue(set, 'age', { format: 'apa', digits: '0' })).toEqual({ text: '41, 95% CI [40, 43], p = .034' });
    expect(shownValue(set, 'age', { format: 'nejm' }).text).toBe('41.25 (95% CI, 39.86 to 43.00); P=0.03');
    expect(shownValue(set, 'age', { format: 'mine', digits: '2' })).toEqual({ text: '41.25 0.034 0.03 0.034 < 0.1' });
    // With no style, nothing says it's a p-value, so it rounds, with a warning at zero
    expect(shownValue(set, 'age.p.value', {}).warning).toContain('rounds to 0');
    expect(shownValue(set, 'age', { format: 'bare' }).warning).toContain('rounds to zero');
  });

  test('reaches JSON, YAML and Excel files, a list of two limits, and an Excel cell\'s format', () => {
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['k', 'v'], ['share', 0.41237]]);
    sheet.B2.z = '0%';
    XLSX.utils.book_append_sheet(wb, sheet, 'S');
    const files = { '/paper/j.json': '{"age": {"est": 1.249, "ci": [0.949, 1.5]}, "n": 12}', '/paper/y.yaml': 'm: 2.345\n', '/paper/w.xlsx': new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) };
    const set = read('values: [j.json digits=1, y.yaml digits=2, w.xlsx digits=1]', files);
    expect(shownValue(set, 'n', {}).text).toBe('12.0');
    expect(shownValue(set, 'age.ci', { format: 'ci' }).text).toBe('0.9 to 1.5');
    expect(shownValue(set, 'age', { format: 'est-ci' }).text).toBe('1.2 (0.9 to 1.5)');
    expect(shownValue(set, 'm', {}).text).toBe('2.35');
    expect(shownValue(set, 'share.v', {}).text).toBe('41.2%');
    expect(shownValue(set, 'B2', {}, 'cell').text).toBe('41.2%');
  });

  test.each(['x', '100', '-1', '1.5', ''])('`%s`, which it can\'t read, is ignored, with a warning at its line', digits => {
    const markdown = '---\nvalues:\n  - n.csv prefix=n\n  - e.csv digits=' + digits + '\nvalue-digits: 2\n---\n\n{{< var age.estimate >}}\n';
    const set = readValues(markdown, DOC, resolver(FILES));
    const message = 'e.csv: digits=' + digits + ' isn\'t source or a number from 0 to 99, so it\'s ignored.';
    expect(set.warnings).toEqual([message]);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ text: '41.25' });
    expect(locatedValueWarnings(markdown, set, 'p.md').map(warning => warning.located)).toEqual(['p.md:4:1: ' + message]);
    const line = '  - e.csv digits=' + digits;
    expect(findValueProblems(markdown, set, scanValues(markdown), true)).toMatchObject([{ start: markdown.indexOf(line), end: markdown.indexOf(line) + line.length, message, severity: 'warning' }]);
  });
});

describe('a file\'s digits= wherever values show', () => {
  const markdown = '---\n' + LIST + '---\n\nMean {{< var age.estimate >}} (95% CI {{< var age format=ci >}}) of {{< var n.births >}}, or {{< var age.estimate digits=2 >}}.\n';
  const shown = 'Mean 41.2 (95% CI 39.9 to 43.0) of 1472, or 41.25.';

  test('the preview, the filled-in Markdown, hover and completion', () => {
    const set = readValues(markdown, DOC, resolver(FILES));
    const md = createMarkdownItWithPlugin();
    md.manuscriptEmbedResolver = resolver(FILES);
    md.manuscriptGetDocumentPath = () => DOC;
    expect(md.render(markdown).replace(/<[^>]+>/g, '')).toContain(shown);
    expect(resolvedMarkdown(markdown, set)).toEqual({ markdown: expect.stringContaining(shown), warnings: [] });
    const usages = scanValues(markdown);
    expect(valueHoverMarkdown(set, usages[0])).toContain('**41\\.2**');
    expect(valueCompletions(set, 'age.est').items[0]).toMatchObject({ key: 'age.estimate', shown: '41.2' });
  });

  test('Word, and back, the values: lines and shortcodes as written', async () => {
    const { docx, warnings } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver(FILES) });
    expect(warnings).toEqual([]);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>/g, '').replace(/<[^>]+>/g, '')).toContain(shown);
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test('--to md and --check, which finds a .docx whose digits have since changed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-digits-'));
    const { argv } = process;
    const { log, error } = console;
    try {
      console.log = console.error = () => {};
      const run = (...args: string[]) => { process.argv = ['node', 'cli.js', ...args]; return main(); };
      const paper = path.join(dir, 'paper.md');
      const docx = path.join(dir, 'paper.docx');
      fs.writeFileSync(path.join(dir, 'e.csv'), CSV);
      fs.writeFileSync(path.join(dir, 'n.csv'), FILES['/paper/n.csv']);
      fs.writeFileSync(paper, markdown);
      await run(paper, '--to', 'md', '--output', path.join(dir, 'out.md'));
      expect(fs.readFileSync(path.join(dir, 'out.md'), 'utf8')).toContain(shown);
      await run(paper, '--output', docx);
      await run(paper, '--check', docx);
      fs.writeFileSync(paper, markdown.replace('digits=1', 'digits=0'));
      await expect(run(paper, '--check', docx)).rejects.toThrow('differ');
    } finally {
      process.argv = argv;
      Object.assign(console, { log, error });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
