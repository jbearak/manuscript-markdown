import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { main, nameBeside } from './cli';

// A paper whose values are in files it includes, through the CLI
let dir: string;
let out: string[], err: string[];
const saved = { argv: process.argv, log: console.log, error: console.error };

const write = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const run = async (...args: string[]) => {
  out = [];
  err = [];
  process.argv = ['node', 'cli.js', path.join(dir, args[0]), ...args.slice(1)];
  // The paths it prints, without the folder's
  try { await main(); } catch (error) { err.push((error as Error).message); }
  return err.join('\n').replaceAll(dir + path.sep, '').replaceAll('\\', '/');
};
const file = (name: string) => path.join(dir, name);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'value-sections-'));
  console.log = (line: string) => { out.push(line); };
  console.error = (line: string) => { err.push(line); };
});
afterEach(() => {
  process.argv = saved.argv;
  console.log = saved.log;
  console.error = saved.error;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a warning about a value in an included section', () => {
  beforeEach(() => {
    write('m.csv', 'term,estimate\nage,0.04\nwt,2.45\n');
    write('paper.md', '---\nvalues: m.csv digits=1\n---\n\nMain {{< var age.estimate >}} and {{< var none.x >}}.\n\n<!-- include: parts/s.md -->\n\n<!-- include: parts/s.md -->\n');
    write('parts/s.md', '---\ntitle: S\n---\n\nFine {{< var wt.estimate >}}, not {{< var age.estimate >}}.\n\n`{{< var code.x >}}`\n\n{{< include deep/t.md >}}\n');
    write('parts/deep/t.md', '| a |\n|---|\n| {{< var nope.x >}} |\n\nText[^n] {{< VAR x >}}.\n\n[^n]: Note {{< var age.estimate digts=2 >}}.\n');
  });
  const zero = '`0.04` rounds to 0.0 with 1 digit. Add style=sci, or style=p for a p-value, to show it.';
  const missing = (key: string) => 'Value `' + key + '` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.';
  const expected = [
    'paper.md:5:6: ' + zero,
    'paper.md:5:35: ' + missing('none.x'),
    'parts/s.md:5:35: ' + zero,
    'parts/deep/t.md:3:3: ' + missing('nope.x'),
    'parts/deep/t.md:5:10: {{< VAR x >}}: It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.',
    'parts/deep/t.md:7:12: ' + zero,
    'parts/deep/t.md:7:12: `digts=` isn\'t an option; did you mean `digits=`?',
  ];

  test.each(['docx', 'pdf'])('names the section\'s file, line and column, once, and nothing else does, in %s', async format => {
    expect((await run('paper.md', '--to', format)).split('\n').filter(line => !line.includes('[^n]'))).toEqual(expected.map(line => 'Warning: ' + line));
  });

  test('stops a strict export, naming each', async () => {
    expect((await run('paper.md', '--strict')).split('\n').slice(1)).toEqual(expected.map(line => '- ' + line));
    expect(fs.existsSync(file('paper.docx'))).toBe(false);
  });

  test('names where a value --check finds changed is', async () => {
    await run('paper.md');
    write('m.csv', 'term,estimate\nage,0.04\nwt,3.45\n');
    expect(await run('paper.md', '--check', file('paper.docx'))).toStartWith('parts/s.md:5:6: {{< var wt.estimate >}} shows 2.5 in paper.docx, and the files give 3.5 now\n');
  });
});

test('a section\'s value in a Quarto project\'s _variables.yml, which only sections use, has no warning', async () => {
  write('_quarto.yml', '');
  write('_variables.yml', 'n: 12\n');
  write('paper.md', '<!-- include: s.md -->\n');
  write('s.md', 'N = {{< var n >}}\n');
  expect(await run('paper.md', '--strict')).toBe('');
});

test('a value in a section that a comment\'s text holds, or in its frontmatter, has none', async () => {
  write('_quarto.yml', '');
  write('_variables.yml', 'n: 1\nn: 2\n');
  write('m.csv', 'term,estimate\nwt,2.45\n');
  write('s.md', '---\ntitle: "{{< var n >}}"\n---\n\nText.\n');
  write('paper.md', '<!-- include: s.md -->\n');
  expect(await run('paper.md', '--strict')).toBe('');
  write('s.md', 'Old {{< var gone.x >}}.\n');
  for (const include of ['<!-- include: s.md -->', '{{< include s.md >}}']) {
    write('paper.md', '---\nvalues: m.csv\n---\n\nMain {{< var wt.estimate >}}.\n\n{>>\n' + include + '\n<<}\n');
    expect(await run('paper.md', '--strict', '--force')).toBe('');
  }
});

test('a section in a comment is passed over for one that shows the same shortcode', async () => {
  write('m.csv', 'term,estimate\nwt,2.45\n');
  write('paper.md', '---\nvalues: m.csv\n---\n\n{>>\n<!-- include: old.md -->\n<<}\n\n<!-- include: new.md -->\n');
  write('old.md', 'Old {{< var gone.x >}} {{< var wt.estimate >}}.\n');
  write('new.md', '---\ntitle: New\n---\nNew {{< var gone.x >}}\nand {{< var wt.estimate >}}.\n');
  expect(await run('paper.md')).toStartWith('Warning: new.md:4:5: Value `gone.x`');
  write('m.csv', 'term,estimate\nwt,3.45\n');
  expect(await run('paper.md', '--check', file('paper.docx'))).toStartWith('new.md:5:5: {{< var wt.estimate >}} shows 2.45');
  write('new.md', 'New.\n');
  expect(await run('paper.md', '--check', file('paper.docx'))).toStartWith('paper.docx: {{< var wt.estimate >}} shows 2.45');
});

test.skipIf(process.platform === 'win32')('a section included by two paths, one in a comment, keeps its place', async () => {
  write('m.csv', 'term,estimate\nwt,2.45\n');
  write('sub/s.md', 'A {{< var gone.x >}}\n');
  fs.symlinkSync(file('sub/s.md'), file('link.md'));
  write('paper.md', '---\nvalues: m.csv\n---\n\n{>>\n<!-- include: link.md -->\n<<}\n\n<!-- include: sub/s.md -->\n');
  expect(await run('paper.md')).toStartWith('Warning: link.md:1:3: Value `gone.x`');
});

test('a section is named from the paper\'s folder, or in full where it\'s on another drive', () => {
  expect(nameBeside('a/paper.md', path.resolve('a/parts/s.md'))).toBe(path.join('a', 'parts', 's.md'));
  expect(nameBeside('paper.md', path.resolve('../s.md'))).toBe(path.join('..', 's.md'));
  expect(nameBeside('C:\\p\\paper.md', 'D:\\shared\\s.md', path.win32)).toBe('D:\\shared\\s.md');
  expect(nameBeside('C:\\p\\paper.md', 'C:\\p\\parts\\s.md', path.win32)).toBe('C:\\p\\parts\\s.md');
});
