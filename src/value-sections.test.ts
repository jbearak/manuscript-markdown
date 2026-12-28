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
  // A section on its own is given the paper's folder, which is no project
  process.argv = ['node', 'cli.js', path.join(dir, args[0]), ...args.slice(1), ...args[0].startsWith('parts/') ? ['--root', dir] : []];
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
    expect(await run('paper.md', '--check', file('paper.docx'))).toStartWith('parts/s.md:5:6: {{< var wt.estimate >}} shows 2.5 in paper.docx, and the files give 3.5 now\n    Fine 3.5, not 0.0.\n1 value in paper.docx differs');
  });
});

describe('--to md of a paper in sections', () => {
  const read = (name: string) => fs.readFileSync(file(name), 'utf8');
  beforeEach(() => {
    write('m.csv', 'term,estimate,conf.low,conf.high\nage,0.041,0.01,0.09\nwt,2.45,1,4\n');
    write('refs.bib', '');
    write('parts/deep/t.csv', 'Group,Share\nA *x*,0.41234\n"B | [^n]",0.5\n');
    write('paper.md', '---\nvalues: m.csv\nbibliography: refs\ntable-digits: 2\n---\n\nMain {{< var wt.estimate >}} ![m](main.png).\n\n<!-- include: parts/s.md -->\n\nAfter.\n');
    write('parts/s.md', '---\ntitle: S\nvalues: other.csv\n---\n\n## Effect {{< var wt format=est-ci >}}\n\n![Fig](fig.png){#fig-a} and <img src="fig.png"> [r] [^1] [web](https://a.org/b) [here](#x)\n\n[r]: deep/t.md "T"\n\n[^1]: Note [n](<deep/a b.md>).\n\n    {{< include deep/t.csv >}}\n\n`[no](fig.png)`\n\n```md\n![no](fig.png) {{< var wt >}}\n```\n\n<!-- include: deep/t.md -->\n');
    write('parts/deep/t.md', 'Deep [up](../fig.png?x#y) {{< var age.estimate digits=2 >}}\n\n<!-- table-digits: 1 -->\n{{< include t.csv >}}\n\n: Shares {#tbl-t}\n\n<!-- include: ../s.md -->\n');
  });

  test('puts each section and table in place, with values and paths that work from beside the paper', async () => {
    expect(await run('paper.md', '--to', 'md')).toBe('Warning: parts/deep/t.md: Couldn\'t include ../s.md \u2014 circular Markdown include');
    const text = read('paper.resolved.md');
    expect(text).toStartWith('---\nvalues: m.csv\nbibliography: "refs.bib"\ntable-digits: 2\n---\n\nMain 2.45 ![m](main.png).\n');
    expect(text).not.toContain('title: S');
    for (const part of [
      '\n## Effect 2.45 (1 to 4)\n',
      '\n![Fig](parts/fig.png){#fig-a} and <img src="parts/fig.png"> [r] [^1] [web](https://a.org/b) [here](#x)\n',
      '\n[r]: parts/deep/t.md "T"\n',
      '\n[^1]: Note [n](<parts/deep/a b.md>).\n',
      // By the paper's table-digits, in the note
      '\n    | Group | Share |\n    | --- | --- |\n    | A \\*x\\* | 0.41 |\n    | B \\| [\\^n] | 0.50 |\n',
      '\n`[no](fig.png)`\n\n```md\n![no](fig.png) {{< var wt >}}\n```\n',
      '\nDeep [up](parts/fig.png?x#y) 0.04\n',
      // By its own
      '\n| Group | Share |\n| --- | --- |\n| A \\*x\\* | 0.4 |\n| B \\| [\\^n] | 0.5 |\n\n: Shares {#tbl-t}\n',
      '\n<!-- include: parts/s.md -->\n',
      '\nAfter.\n',
    ]) expect(text).toContain(part);
  });

  test('writes paths that work from another output folder, the frontmatter\'s too', async () => {
    fs.mkdirSync(file('out'));
    await run('paper.md', '--to', 'md', '--output', file('out/o.md'));
    const text = read('out/o.md');
    for (const part of ['\nbibliography: "../refs.bib"\n', '![m](../main.png)', '![Fig](../parts/fig.png)', '<img src="../parts/fig.png">', '\n[r]: ../parts/deep/t.md "T"\n', '[n](<../parts/deep/a b.md>)', '[up](../parts/fig.png?x#y)', '`[no](fig.png)`']) expect(text).toContain(part);
  });

  test('keeps an include it can\'t read, a table with an image as HTML, and a grid table\'s columns', async () => {
    write('paper.md', '<!-- include: parts/a.md -->\n');
    write('parts/a.md', '{{< include gone.csv sheet=2 >}}\n\n<!-- include: h.md tables-only=true -->\n\n+-----------+\n| [a](b.md) |\n+===========+\n| x         |\n+-----------+\n');
    write('parts/h.md', '<table><tr><td>1</td><td><img src="q.png"></td></tr></table>\n');
    expect((await run('paper.md', '--to', 'md')).split('\n')).toEqual([
      'Warning: parts/a.md: The path b.md in a grid table is kept as written, though it starts from another folder.',
      'Warning: parts/a.md: Couldn\'t include gone.csv \u2014 file not found',
    ]);
    const text = read('paper.resolved.md');
    expect(text).toContain('{{< include parts/gone.csv sheet=2 >}}\n');
    expect(text).toContain('<table><tr><td>1</td><td><img src="parts/q.png"></td></tr></table>\n');
    expect(text).toContain('| [a](b.md) |\n');
  });

  test('leaves equations and text after a note alone, and reads every block of a note', async () => {
    const same = 'Is $\\left[1-F(t)\\right](1-p)$, $[a+b](c+d)$ and fell[^a](n=12), as [c+d](x.md).\n\n$$\nE[Y](t)\n$$\n\n\\begin{align*}\nE[Z](t)\n\\end{align*}\n\n{--[gone](g.md)--}\n';
    write('paper.md', '<!-- include: parts/a.md -->\n');
    write('parts/a.md', same + '\n[^a]: First [one](n1.md).\n\n    Then [two](n2.md) and ![p](f.png), $[a](n2.md)$.\n\n    - <img src="i.png">\n\n[^b]: [link](x1.md)\n');
    await run('paper.md', '--to', 'md');
    expect(read('paper.resolved.md').trim()).toBe((same.replace('x.md', 'parts/x.md').replace('g.md', 'parts/g.md') + '\n[^a]: First [one](parts/n1.md).\n\n    Then [two](parts/n2.md) and ![p](parts/f.png), $[a](n2.md)$.\n\n    - <img src="parts/i.png">\n\n[^b]: [link](parts/x1.md)').trim());
  });

  test('writes a merged cell\'s text in its first cell, and a cell\'s @, ^ and ~ as text', async () => {
    write('t.csv', 'a,b\n@smith2020 x^2^,H~2~O\n"two\nlines ^",*p*\n');
    write('h.md', '<table><tr><th rowspan="2">Who</th><th colspan="2">Both</th></tr><tr><th>N</th><th>%</th></tr><tr><td><p>A</p><p>B</p></td><td>1</td><td>2</td></tr></table>\n');
    write('paper.md', '<!-- include: t.csv -->\n\n<!-- include: h.md tables-only=true -->\n\n: Results {#tbl-r}\n');
    await run('paper.md', '--to', 'md');
    expect(read('paper.resolved.md')).toBe([
      '+--------------------+---------+', '| a                  | b       |', '+====================+=========+',
      '| \\@smith2020 x\\^2\\^ | H\\~2\\~O |', '+--------------------+---------+',
      '| two                | \\*p\\*   |', '| lines \\^           |         |', '+--------------------+---------+', '',
      '| Who | Both | |', '| --- | --- | --- |', '| | N | % |', '| A<br><br>B | 1 | 2 |', '', ': Results {#tbl-r}', '',
    ].join('\n'));
  });

  test('reads an equation within one block or cell, not between two dollar signs of money', async () => {
    write('parts/a.md', '# Costs ($)\n\nSee [a](a.md) at US$5.\n\n| Cost ($) | Price ($) |\n|---|---|\n| [b](b.md) | $[c](c.md)$ |\n\n- US$ [d](d.md)\n- In ($)\n\n`$` [e](e.md) `$`\n');
    write('t.csv', 'Item,Cost ($),Price ($)\n\\beta,1.50,3.25\n');
    write('h.md', '| Cost ($) | Price ($) |\n|---|---|\n| $x$ | `df$a \\d` |\n');
    write('paper.md', '<!-- include: parts/a.md -->\n\n<!-- include: t.csv -->\n\n<!-- include: h.md tables-only=true -->\n');
    await run('paper.md', '--to', 'md');
    const text = read('paper.resolved.md');
    expect([...text.matchAll(/\]\(([^)]*)\)/g)].map(match => match[1])).toEqual(['parts/a.md', 'parts/b.md', 'c.md', 'parts/d.md', 'parts/e.md']);
    expect(text).toContain('| Item | Cost (\\$) | Price (\\$) |\n| --- | --- | --- |\n| \\\\beta | 1.50 | 3.25 |\n');
    expect(text).toContain('| Cost (\\$) | Price (\\$) |\n| --- | --- |\n| \\$x\\$ | `df$a \\d` |\n');
  });

  test.each([
    ['Cost ($) z[^zz](b=1) `$` [e](a%20b.md)\n$[a+b](k.md)$ \\$3\n', ['parts/a%20b.md', 'k.md']],
    ['> Cost ($) `$` [s](x\\(1\\).md) [link3](a4.md)\n\n| Cost ($) | word4 |\n', ['parts/x\\(1\\).md', 'parts/a4.md']],
    ['> Cost ($) {--[del](d.md)--} `$` {--[del](d.md)--}\n> [an1](<my file.md>) [own2][own] Cost ($)\n', ['parts/d.md', 'parts/d.md', '<parts/my file.md>']],
  ])('writes the paths of links after a dollar sign and one in code: %j', async (section, paths) => {
    write('parts/a.md', section);
    write('paper.md', '<!-- include: parts/a.md -->\n');
    await run('paper.md', '--to', 'md');
    expect([...read('paper.resolved.md').matchAll(/\]\((<[^>]*>|(?:\\.|[^)\\])*)\)/g)].map(match => match[1]).filter(path => path !== 'b=1' && path !== 'parts/b=1')).toEqual(paths);
  });

  test('escapes what pandoc reads as a list in a grid table\'s cell, but not in a pipe table\'s', async () => {
    write('t.csv', 'Term,(1),(2) OLS\n"a) x\nivy",(0.05),iv.\nA.,b. c,<b>\n');
    write('p.csv', 'Term,(1)\nx,a)\n');
    write('paper.md', '<!-- include: t.csv -->\n\n<!-- include: p.csv -->\n');
    await run('paper.md', '--to', 'md');
    expect(read('paper.resolved.md')).toBe([
      '+-------+--------+----------+', '| Term  | \\(1)   | \\(2) OLS |', '+=======+========+==========+',
      '| a\\) x | (0.05) | iv\\.     |', '| ivy   |        |          |', '+-------+--------+----------+',
      '| A\\.   | b\\. c  | \\<b>     |', '+-------+--------+----------+', '',
      '| Term | (1) |', '| --- | --- |', '| x | a) |', '',
    ].join('\n'));
  });

  test('reads a table\'s settings from before the include of its section, past a comment that names a tag', async () => {
    write('n.csv', 'N\n1.2345\n');
    write('s.md', '<!-- include: n.csv -->\n');
    write('paper.md', '<!-- table-digits: 1 -->\n<!-- the <table> Stata writes -->\n<!-- include: s.md -->\n');
    await run('paper.md', '--to', 'md');
    expect(read('paper.resolved.md')).toContain('\n\n| N |\n| --- |\n| 1.2 |\n');
  });

  test('tells of a note two sections define, numbers it can\'t format, and an empty file', async () => {
    write('e.csv', '');
    write('t.csv', 'a\n1.234\n');
    write('paper.md', '---\ntable-digits: 1\n---\n\n<!-- include: a.md -->\n\n<!-- include: b.md -->\n\n<!-- include: e.csv -->\n\n<!-- include: t.csv -->\n');
    write('a.md', 'A[^1].\n\n[^1]: One\n');
    write('b.md', 'B[^1].\n\n[^1]: Two\n');
    const warnings = await run('paper.md', '--to', 'md', '--strict');
    expect(warnings).toContain('The paper defines [^1] more than once.');
    expect(warnings).toContain('Warning: paper.md: Couldn\'t include e.csv \u2014 file is empty');
    expect(warnings).toContain('Warning: t.csv: Ambiguous numeric');
    expect(read('paper.resolved.md')).toContain('<!-- include: e.csv -->');
  });

  test.each([
    ['bibliography:\n  - refs.bib\n  - "more refs.bib" # b\ncsl: my.csl\ntitle: refs.bib\n', 'bibliography:\n  - "../refs.bib"\n  - "../more refs.bib" # b\ncsl: "../my.csl"\ntitle: refs.bib\n'],
    ['bib: [refs, gone.bib]\ncsl: apa\n', 'bib: ["../refs.bib", gone.bib]\ncsl: apa\n'],
  ])('moves the bibliography\'s and style\'s files in %j', async (before, after) => {
    write('more refs.bib', '');
    write('my.csl', '');
    write('paper.md', '---\n' + before + '---\n\nText.\n');
    fs.mkdirSync(file('out'));
    await run('paper.md', '--to', 'md', '--output', file('out/o.md'));
    expect(read('out/o.md')).toBe('---\n' + after + '---\n\nText.\n');
  });

  test('gives a table\'s own digits to that table alone', async () => {
    write('n.csv', 'N\n1.2345\n');
    write('paper.md', '<!-- table-digits: 1 -->\n<!-- include: n.csv -->\n\n<!-- include: n.csv -->\n');
    await run('paper.md', '--to', 'md');
    expect(read('paper.resolved.md').match(/1\.2\d*/g)).toEqual(['1.2', '1.2345']);
  });

  test('stops under --strict at a section\'s warning, naming its place', async () => {
    write('paper.md', '---\nvalues: m.csv\n---\n\n<!-- include: parts/a.md -->\n');
    write('parts/a.md', 'Is {{< var nope.x >}}.\n');
    expect(await run('paper.md', '--to', 'md', '--strict')).toContain('\n- parts/a.md:1:4: Value `nope.x` isn\'t in any file');
    expect(fs.existsSync(file('paper.resolved.md'))).toBe(false);
  });
});

test('a section\'s value in a Quarto project\'s _variables.yml, which only sections use, has no warning', async () => {
  write('_quarto.yml', '');
  write('_variables.yml', 'n: 12\n');
  write('paper.md', '<!-- include: s.md -->\n');
  write('s.md', 'N = {{< var n >}}\n');
  expect(await run('paper.md', '--strict')).toBe('');
  expect(await run('paper.md', '--to', 'md', '--strict')).toBe('');
  expect(fs.readFileSync(file('paper.resolved.md'), 'utf8')).toContain('N = 12');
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

describe('a section whose values: names the paper', () => {
  beforeEach(() => {
    write('data/m.csv', 'term,estimate,p.value\nr,0.2149,0.03\nq,0.5,0.4\n');
    write('paper.md', '---\nvalues: data/m.csv digits=1\nvalue-format-mine: "{est}!"\nvalue-decimal-mark: comma\n---\n\n<!-- include: parts/s.md -->\n');
    write('parts/s.md', '---\nvalues: ../paper.md\n---\n\nA {{< var r.estimate >}} {{< var r format=mine >}}\n');
  });
  const alone = async (...args: string[]) => {
    const warnings = await run('parts/s.md', '--to', 'md', '--force', ...args);
    return { warnings, text: fs.readFileSync(file('parts/s.resolved.md'), 'utf8').split('\n').filter(Boolean).pop() };
  };

  test('shows what the paper shows, alone and in it, with no warning', async () => {
    expect(await alone('--strict')).toEqual({ warnings: '', text: 'A 0,2 0,2\\!' });
    expect(await run('paper.md', '--strict')).toBe('');
    expect(await run('parts/s.md', '--strict')).toBe('');
    expect(await run('parts/s.md', '--check', file('parts/s.docx'))).toBe('');
  });

  test('uses a Quarto project\'s _variables.yml where the paper does', async () => {
    write('_quarto.yml', '');
    write('_variables.yml', 'n: 12\n');
    write('paper.md', '---\nvalue-digits: 1\n---\n');
    write('parts/s.md', '---\nvalues: ../paper.md\n---\n\nN {{< var n >}}\n');
    expect(await alone()).toEqual({ warnings: '', text: 'N 12.0' });
    // Nor a warning of none in a section with no value to show
    write('parts/s.md', '---\nvalues: ../paper.md\n---\n\nNone.\n');
    expect(await alone('--strict')).toEqual({ warnings: '', text: 'None.' });
  });

  test('gives the paper\'s own warnings, as of the paper', async () => {
    write('paper.md', '---\nvalues: gone.csv\nvalue-digits: x\n---\n');
    expect((await alone()).warnings.split('\n').slice(0, 2)).toEqual([
      'Warning: parts/s.md:2:1: In ../paper.md: value-digits must be source or a number from 0 to 99.',
      'Warning: parts/s.md:2:1: In ../paper.md: Values file gone.csv couldn\'t be read.',
    ]);
  });

  test('ignores other settings beside it, with a warning --strict stops at, but value-strict', async () => {
    write('parts/s.md', '---\nvalues:\n  - ../paper.md digits=3\n  - n.csv\nvalue-digits: 4\n---\n\nA {{< var r.estimate >}}\n');
    expect(await alone()).toEqual({ warnings: [
      'Warning: parts/s.md:3:1: ../paper.md gives its own files and settings, so the options after it are ignored.',
      'Warning: parts/s.md:4:1: n.csv isn\'t read, as ../paper.md gives the values files. List it there.',
      'Warning: parts/s.md:5:1: value-digits is ignored here, as ../paper.md gives the settings. Set it there.',
    ].join('\n'), text: 'A 0,2' });
    expect(await run('parts/s.md', '--strict')).toStartWith('Export stopped');
    write('parts/s.md', '---\nvalues: ../paper.md\nvalue-strict: yes\n---\n\nA {{< var r.estimate >}}\n');
    expect((await alone()).warnings).toBe('Warning: parts/s.md:2:1: value-strict must be true or false.');
    write('parts/s.md', '---\nvalues: ../paper.md\nvalue-strict: true\n---\n\nA {{< var gone >}}\n');
    expect(await run('parts/s.md')).toStartWith('Export stopped');
  });

  test.each([
    ['../gone.md', '../gone.md couldn\'t be read.'],
    ['s.md', 's.md is this file, so it gives no values.'],
    ['other.md', 'other.md takes its own values from ../paper.md, and only one step is followed. Name that file here.'],
    ['none.md', 'none.md lists no values files.'],
  ])('says why %s gives none', async (named, why) => {
    write('parts/other.md', '---\nvalues: ../paper.md\n---\n');
    write('parts/none.md', 'Text\n');
    write('parts/s.md', '---\nvalues: ' + named + '\n---\n\nA {{< var r.estimate >}}\n');
    const { warnings, text } = await alone();
    expect(warnings.split('\n')[0]).toBe('Warning: parts/s.md:2:1: ' + why);
    expect(text).toBe('A {{< var r.estimate >}}');
  });
});

describe('a section with values files of its own', () => {
  const paper = (section: string) => {
    write('data/m.csv', 'term,estimate\nr,0.2149\nq,0.5\n');
    write('data/n.csv', 'k,v\nz,1\n');
    write('paper.md', '---\nvalues: data/m.csv digits=1\n---\n\n<!-- include: parts/s.md -->\n');
    write('parts/s.md', section);
  };
  const warning = (count: string, line: string, shows = '{{< var r.estimate >}} (line ' + line + ') shows 0.2, and 0.21') =>
    count + ' otherwise in paper.md, whose settings are used: ' + shows + ' with this file\'s own. Write values: ../paper.md to use the paper\'s.';

  test('is warned of once where its settings show values otherwise, those in files it includes too', async () => {
    paper('---\ntitle: S\nvalues: ../data/m.csv digits=2\n---\n\n<!-- include: t.md -->\n\nS {{< var q.estimate >}} {{< var q.estimate digits=1 >}}\n');
    write('parts/t.md', 'T {{< var r.estimate >}}\n');
    const message = warning('2 values here show', '1', '{{< var q.estimate >}} (line 8) shows 0.5, and 0.50');
    expect(await run('paper.md', '--to', 'docx')).toBe('Warning: parts/s.md:3:1: ' + message);
    expect(await run('paper.md', '--to', 'pdf')).toBe('Warning: parts/s.md:3:1: ' + message);
    expect(await run('paper.md', '--to', 'md')).toBe('Warning: parts/s.md:3:1: ' + message);
    expect(await run('paper.md', '--strict', '--force')).toContain('\n- parts/s.md:3:1: ' + message);
    // As VS Code exports, which has no places
    const { convertMdToDocx } = await import('./md-to-docx');
    const { createEmbedFileCache } = await import('./embed-file-cache');
    const { warnings } = await convertMdToDocx(fs.readFileSync(file('paper.md'), 'utf8'), { documentPath: file('paper.md'), embedResolver: createEmbedFileCache().resolver });
    expect(warnings).toEqual(['parts/s.md: ' + message]);
  });

  test.each([
    ['the same settings', '---\nvalues: ../data/m.csv digits=1\n---\n\n{{< var r.estimate >}}\n'],
    ['others that show the same', '---\nvalues:\n  - ../data/m.csv\n  - ../data/n.csv prefix=n\nvalue-digits: 1\nvalue-rounding: half-even\n---\n\n{{< var r.estimate >}}\n'],
    ['a file it can\'t read alone', '---\nvalues: gone.csv\n---\n\n{{< var r.estimate >}}\n'],
    ['no files, but a setting', '---\nvalue-digits: 2\n---\n\n{{< var r.estimate >}}\n'],
  ])('isn\'t with %s', async (_, section) => {
    paper(section);
    expect(await run('paper.md', '--strict')).toBe('');
  });

  test('isn\'t for a value the paper doesn\'t show, as in a comment', async () => {
    paper('---\nvalues: ../data/m.csv digits=2\n---\n\n{{< var r.estimate >}}\n');
    write('paper.md', '---\nvalues: data/m.csv digits=1\n---\n\nText.\n\n{>>\n<!-- include: parts/s.md -->\n<<}\n');
    expect(await run('paper.md', '--strict')).toBe('');
  });

  test('is told to name the paper that a section around it names, not that section', async () => {
    paper('---\nvalues: ../paper.md\n---\n\n<!-- include: t.md -->\n');
    write('parts/t.md', '---\nvalues: ../data/m.csv digits=2\n---\n\n{{< var r.estimate >}}\n');
    expect(await run('parts/s.md')).toEndWith('Write values: ../paper.md to use the paper\'s.');
  });

  test('is said not to be compared where they are outside the paper\'s project', async () => {
    write('paper/m.csv', 'term,estimate\nr,0.2149\n');
    write('out/m.csv', 'term,estimate\nr,0.3\n');
    write('out/other.md', '---\nvalues: m.csv\n---\n');
    write('paper/paper.md', '---\nvalues: m.csv digits=1\n---\n\n<!-- include: parts/s.md -->\n');
    for (const named of ['../../out/m.csv', '../../out/other.md']) {
      write('paper/parts/s.md', '---\nvalues: ' + named + '\n---\n\n{{< var r.estimate >}}\n');
      const why = 'paper/parts/s.md:2:1: ' + (named.endsWith('.csv') ? 'Values file ' : '') + named + ' is outside the project, so it wasn\'t read. To use it, pass --root with a folder it is in.';
      expect(await run('paper/paper.md', '--force')).toBe('Warning: ' + why);
      expect(await run('paper/paper.md', '--force', '--strict')).toContain(why);
      expect(await run('paper/paper.md', '--force', '--root', dir)).toContain('1 value here shows otherwise in paper.md');
    }
  });

  test('is compared where it names another paper', async () => {
    paper('---\nvalues: ../other.md\n---\n\n{{< var r.estimate >}}\n');
    write('other.md', '---\nvalues: data/m.csv digits=2\n---\n');
    expect(await run('paper.md')).toBe('Warning: parts/s.md:2:1: ' + warning('1 value here shows', '5'));
  });
});

test('R reads the .rds files a section\'s own settings list, or its paper\'s, once each', async () => {
  const { paperRdsFiles } = await import('./value-sections');
  const { createEmbedFileCache } = await import('./embed-file-cache');
  const { onlyR } = await import('../test/fixtures/rds/only-r');
  write('paper.md', '---\nvalues: [a.rds, m.csv]\n---\n\n<!-- include: parts/s.md -->\n\n<!-- include: parts/t.md -->\n');
  write('parts/s.md', '---\nvalues: [../a.rds, ../b.rds digits=1]\n---\n');
  write('parts/t.md', '---\nvalues: ../paper.md\n---\n');
  const read = (name: string) => paperRdsFiles({ path: file(name), text: fs.readFileSync(file(name), 'utf8') }, onlyR(createEmbedFileCache().resolver));
  expect(read('paper.md')).toEqual([file('a.rds'), file('b.rds')]);
  expect(read('parts/t.md')).toEqual([file('a.rds')]);
});

test('the preview shows a section\'s values by the paper it names, and follows an edit to that', async () => {
  const { createMarkdownItWithPlugin } = await import('./test-helpers');
  const { createEmbedFileCache } = await import('./embed-file-cache');
  const { readsDependency } = await import('./values');
  write('m.csv', 'term,estimate\nr,0.2149\n');
  write('paper.md', '---\nvalues: m.csv digits=1\n---\n');
  // The paper's unsaved text, as the editor holds it
  let unsaved: string | undefined;
  const cache = createEmbedFileCache({ openMarkdown: path => path === file('paper.md') ? unsaved : undefined });
  const md = createMarkdownItWithPlugin();
  md.manuscriptEmbedResolver = cache.resolver;
  md.manuscriptGetDocumentPath = () => file('parts/s.md');
  const shown = () => md.render('---\nvalues: ../paper.md\n---\n\nA {{< var r.estimate >}}\n').replace(/<[^>]+>/g, '').trim();
  expect(shown()).toContain('A 0.2');
  // Which refreshes the preview when the paper changes
  expect(readsDependency(file('paper.md'))).toBe(true);
  expect(cache.hasRead(file('paper.md'))).toBe(true);
  unsaved = '---\nvalues: m.csv digits=3\n---\n';
  expect(shown()).toContain('A 0.215');
});
