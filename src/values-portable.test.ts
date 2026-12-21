import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readValues, readsDependency, shownValue } from './values';
import { convertMdToDocx } from './md-to-docx';
import { resolvedMarkdown } from './value-resolve';
import { staleValues, staleValuesWarning, valueFieldsOfDocx } from './value-staleness';
import { main } from './cli';

const DOC = '/paper/paper.md';
/** Files by absolute path, and when each changed */
function resolver(files: Record<string, string>, times: Record<string, number> = {}) {
  return {
    resolveRelative: (base: string, relative: string) => path.posix.normalize(path.posix.join(path.posix.dirname(base), relative)),
    readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
    modifiedTime: (file: string) => times[file] ?? (file in files ? 1000 : undefined),
  };
}

describe('a Word file\'s values against the files now', () => {
  test('lists those whose text changed, each once, and none where all match', async () => {
    const markdown = '---\nvalues: m.csv\n---\n\nA {{< var age.estimate >}}, {{< var age format=est-ci >}} and {{< var age.estimate >}}; n {{< var n.estimate >}}, {{< var gone >}}.\n';
    const before = { '/paper/m.csv': 'term,estimate,conf.low,conf.high\nage,0.21,0.11,0.31\nn,1250,,\n' };
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver(before) });
    const fields = await valueFieldsOfDocx(docx);
    expect(fields.map(field => field.src)).toEqual(['{{< var age.estimate >}}', '{{< var age format=est-ci >}}', '{{< var age.estimate >}}', '{{< var n.estimate >}}', '{{< var gone >}}']);
    expect(staleValues(fields, readValues(markdown, DOC, resolver(before)))).toEqual([]);
    // A begin marker with a closing tag, as another writer may save it
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.split('<w:fldChar w:fldCharType="begin"/>').join("<w:fldChar w:fldCharType='begin'></w:fldChar>"));
    expect(await valueFieldsOfDocx(await zip.generateAsync({ type: 'uint8array' }))).toHaveLength(fields.length);
    const after = readValues(markdown, DOC, resolver({ '/paper/m.csv': 'term,estimate,conf.low,conf.high\nage,0.30,0.2,0.4\n' }));
    const stale = staleValues(fields, after);
    expect(stale).toEqual([
      { src: '{{< var age.estimate >}}', shown: '0.21', now: '0.30' },
      { src: '{{< var age format=est-ci >}}', shown: '0.21 (0.11 to 0.31)', now: '0.30 (0.2 to 0.4)' },
      { src: '{{< var n.estimate >}}', shown: '1250', now: undefined },
    ]);
    expect(staleValuesWarning(stale, 'paper.docx')).toBe('3 values in paper.docx differ from what the values files give now, so it was exported before the analysis changed: '
      + '{{< var age.estimate >}} shows 0.21, and the files give 0.30 now; {{< var age format=est-ci >}} shows 0.21 (0.11 to 0.31), and the files give 0.30 (0.2 to 0.4) now; {{< var n.estimate >}} shows 1250, and no file gives it now.');
  });
});

describe('the Markdown with its values filled in', () => {
  const set = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"n": 1250, "s": "a*b", "p": 0.0004, "e": "A &copy; B"}' }));

  test('each value as its text, escaped, but not in code, and a shortcode that shows none kept', () => {
    expect(resolvedMarkdown('R {{< var e >}}', set).markdown).toBe('R A \\&copy; B');
    const markdown = 'N {{< var n >}}, s {{< var s >}}, p {{< var p style=p >}}, `{{< var n >}}`, {{< var gone >}}, {{< VAR n >}}.\n\n```\n{{< var n >}}\n```\n';
    const { markdown: out, warnings } = resolvedMarkdown(markdown, set);
    expect(out).toBe('N 1250, s a\\*b, p \\< 0.001, `{{< var n >}}`, {{< var gone >}}, {{< VAR n >}}.\n\n```\n{{< var n >}}\n```\n');
    expect(warnings).toEqual([
      'Value `gone` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.',
      '{{< VAR n >}}: It isn\'t read as a value: a shortcode\'s name is lower case, as `var`.',
    ]);
  });
});

describe('from=', () => {
  const files = { '/paper/m.csv': 'term,estimate\nage,0.21\n', '/paper/analysis.R': 'x <- 1\n' };
  const markdown = '---\nvalues: m.csv from=analysis.R\n---\n';

  test('warns where the analysis changed after its results, at the file and each value it gives', () => {
    const set = readValues(markdown, DOC, resolver(files, { '/paper/m.csv': 1000, '/paper/analysis.R': 2000 }));
    const message = 'm.csv is older than analysis.R, which changed after it was written, so its values may be out of date. Rerun the analysis.';
    expect(set.warnings).toEqual([message]);
    expect(set.issues).toEqual([{ line: 1, message }]);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ text: '0.21', warning: message });
  });

  test('is quiet where the results are newer, and warns of a file it can\'t find', () => {
    expect(readValues(markdown, DOC, resolver(files, { '/paper/m.csv': 3000, '/paper/analysis.R': 2000 })).warnings).toEqual([]);
    expect(readValues('---\nvalues: m.csv from=gone.R,analysis.R\n---\n', DOC, resolver(files)).warnings).toEqual(['m.csv: from=gone.R isn\'t a file it can find.']);
  });

  test('reads the times again, though the files\' bytes are the same', () => {
    const times: Record<string, number> = { '/paper/m.csv': 3000, '/paper/analysis.R': 2000 };
    const read = resolver(files, times);
    expect(readValues(markdown, DOC, read).warnings).toEqual([]);
    times['/paper/analysis.R'] = 4000;
    expect(readValues(markdown, DOC, read).warnings).toHaveLength(1);
  });
});

describe('Quarto\'s _variables.yml', () => {
  test('is the project\'s, read where frontmatter lists no values, as Quarto reads it', () => {
    const files = { '/p/_quarto.yml': 'project: {}\n', '/p/_variables.yml': 'a: ROOT\n', '/p/ch/_variables.yml': 'a: CHAP\n' };
    expect(shownValue(readValues('A {{< var a >}}', '/p/ch/one/c.md', resolver(files)), 'a', {})).toEqual({ text: 'ROOT' });
    expect(shownValue(readValues('---\ntitle: T\n---\n\n{{< var a >}}', '/p/c.md', resolver(files)), 'a', {})).toEqual({ text: 'ROOT' });
  });

  test('isn\'t read outside a project, nor where frontmatter has values:', () => {
    expect(readValues('{{< var a >}}', '/s/sub/c.md', resolver({ '/s/_variables.yml': 'a: 1\n', '/s/sub/_variables.yml': 'a: 2\n' })).files).toEqual([]);
    const files = { '/p/_quarto.yml': 'project: {}\n', '/p/_variables.yml': 'n: 1250\n', '/p/r.json': '{"m": 1}' };
    expect(readValues('---\nvalues: r.json\n---\n', '/p/c.md', resolver(files)).values.has('n')).toBe(false);
    expect(readValues('---\nvalues:\n---\n', '/p/c.md', resolver(files)).files).toEqual([]);
  });

  test('is either spelling of each name', () => {
    expect(readValues('{{< var a >}}', '/p/sub/c.md', resolver({ '/p/_quarto.yaml': 'project: {}\n', '/p/_variables.yml': 'a: 1\n' })).files).toEqual(['/p/_variables.yml']);
    expect(readValues('{{< var a >}}', '/p/c.md', resolver({ '/p/_quarto.yml': 'project: {}\n', '/p/_variables.yaml': 'a: 1\n' })).files).toEqual(['/p/_variables.yaml']);
  });
});

describe('a Word file\'s values where its values files can\'t be read', () => {
  test('says so, in place of blaming the analysis', async () => {
    const { checkDocxValues } = await import('./value-staleness');
    const markdown = '---\nvalues: v.json\n---\n\nN {{< var n >}}.\n';
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver({ '/paper/v.json': '{"n": 12}' }) });
    expect(await checkDocxValues(docx, markdown, '/elsewhere/paper.md', resolver({ '/paper/v.json': '{"n": 12}' }), 'paper.docx'))
      .toEqual({ checked: 1, warning: 'The values in paper.docx weren\'t checked against the values files, as v.json can\'t be read from /elsewhere/paper.md.' });
  });
});

describe('Quarto\'s _variables.yml for a var only in a section', () => {
  const files = { '/p/_quarto.yml': 'project: {}\n', '/p/_variables.yml': 'n: 1250\n', '/p/intro.md': 'We had {{< var n >}} people.\n' };
  const paper = '# Paper\n\n<!-- include: intro.md -->\n';

  test('is found by export, and by a check of what it wrote', async () => {
    const { checkDocxValues } = await import('./value-staleness');
    const { docx, warnings } = await convertMdToDocx(paper, { documentPath: '/p/c.md', embedResolver: resolver(files) });
    expect(warnings.filter(warning => warning.includes('Value `n`'))).toEqual([]);
    expect(await checkDocxValues(docx, paper, '/p/c.md', resolver(files), 'c.docx')).toEqual({ checked: 1 });
  });
});

describe('the CLI', () => {
  test('--check fails where a .docx\'s values are out of date, and --to md fills them in', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-values-'));
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1250}');
    fs.writeFileSync(paper, '---\nvalues: r.json\n---\n\nN = {{< var n >}}.\n');
    const { argv } = process;
    const { log, error } = console;
    const out: string[] = [];
    try {
      console.log = (line: unknown) => { out.push(String(line)); };
      console.error = () => {};
      const run = (...args: string[]) => { process.argv = ['node', 'cli.js', ...args]; return main(); };
      await run(paper);
      await run(paper, '--check', path.join(dir, 'paper.docx'));
      expect(out.at(-1)).toBe('The value in paper.docx matches what the values files give now.');
      fs.writeFileSync(path.join(dir, 'r.json'), '{"n": 1300}');
      await expect(run(paper, '--check', path.join(dir, 'paper.docx'))).rejects.toThrow('1 value in paper.docx differs');
      await run(paper, '--to', 'md');
      expect(fs.readFileSync(path.join(dir, 'paper.resolved.md'), 'utf8')).toBe('---\nvalues: r.json\n---\n\nN = 1300.\n');
      await expect(run(paper, '--to', 'md', '--output', paper, '--force')).rejects.toThrow('--to md would overwrite the input');
      // Nor a hard link to it, nor an empty --check, which would export
      fs.linkSync(paper, path.join(dir, 'alias.md'));
      await expect(run(paper, '--to', 'md', '--output', path.join(dir, 'alias.md'), '--force')).rejects.toThrow('--to md would overwrite the input');
      expect(fs.readFileSync(paper, 'utf8')).toContain('{{< var n >}}');
      await expect(run(paper, '--check', '')).rejects.toThrow('--check requires a .docx file');
    } finally {
      process.argv = argv;
      console.log = log;
      console.error = error;
    }
  });
});

describe('a value filled in at a line\'s start', () => {
  test('doesn\'t read as a block\'s marker', () => {
    const set = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"n": "1. million", "h": "# x", "m": "-0.5"}' }));
    expect(resolvedMarkdown('{{< var n >}}\n\n> {{< var h >}}\n\n- {{< var m >}} and {{< var n >}}\n', set).markdown)
      .toBe('1\\. million\n\n> \\# x\n\n- \\-0.5 and 1. million\n');
    const twelve = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"n": 12}' }));
    expect(resolvedMarkdown('{{< var n >}}. The results were good.\n', twelve).markdown).toBe('12\\. The results were good.\n');
    const long = 'x'.repeat(300) + ' {{< var n >}}';
    expect(resolvedMarkdown(long, set).markdown).toBe('x'.repeat(300) + ' 1. million');
  });
});

describe('--to md', () => {
  test('won\'t overwrite the input through a link to it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-link-'));
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(paper, 'N.\n');
    fs.symlinkSync(paper, path.join(dir, 'alias.md'));
    const { argv } = process;
    try {
      process.argv = ['node', 'cli.js', path.join(dir, 'alias.md'), '--to', 'md', '--output', paper, '--force'];
      await expect(main()).rejects.toThrow('--to md would overwrite the input');
      expect(fs.readFileSync(paper, 'utf8')).toBe('N.\n');
    } finally {
      process.argv = argv;
    }
  });
});

describe('a value filled in in a grid table', () => {
  test('keeps its cell\'s width, or its shortcode where it can\'t', () => {
    const set = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"u": "a_b", "w": "a much wider value than this"}' }));
    const table = '+---------------+-----+\n| a             | b   |\n+===============+=====+\n| {{< var u >}} | b   |\n+---------------+-----+\n';
    expect(resolvedMarkdown(table, set).markdown).toBe(table.replace('{{< var u >}}', 'a\\_b' + ' '.repeat(9)));
    const wide = resolvedMarkdown(table.replace('var u', 'var w'), set);
    expect(wide.markdown).toBe(table.replace('var u', 'var w'));
    expect(wide.warnings).toEqual(['{{< var w >}} is wider than its grid table cell has room for, so it\'s kept as written. Widen the column.']);
    const twelve = readValues('---\nvalues: r.json\n---\n', DOC, resolver({ '/paper/r.json': '{"n": 12}' }));
    const joined = '+---------------------+\n| a                   |\n+=====================+\n| {{< var n >}}.5     |\n+---------------------+\n';
    expect(resolvedMarkdown(joined, twelve).markdown).toBe(joined.replace('{{< var n >}}.5     ', '12.5' + ' '.repeat(16)));
    const listy = '+---------------------+\n| a                   |\n+=====================+\n| {{< var n >}}. x    |\n+---------------------+\n';
    expect(resolvedMarkdown(listy, twelve).markdown).toBe(listy.replace('{{< var n >}}. x    ', '12\\. x' + ' '.repeat(14)));
  });
});

describe('review fixes', () => {
  test('a value of ! before a link stays text', () => {
    const set = readValues('---\nvalues: b.json\n---\n', DOC, resolver({ '/paper/b.json': '{"bang": "!"}' }));
    expect(resolvedMarkdown('---\nvalues: b.json\n---\n\n{{< var bang >}}[label](figure.png)\n', set).markdown).toContain('\\![label](figure.png)');
  });

  test('a script change refreshes a preview though another read values since', () => {
    const files = { '/paper/m.csv': 'term,estimate\nage,1\n', '/paper/own-script.R': 'x\n', '/other/n.csv': 'term,estimate\nage,2\n', '/other/b.R': 'y\n' };
    readValues('---\nvalues: m.csv from=own-script.R\n---\n', '/paper/one.md', resolver(files));
    readValues('---\nvalues: n.csv from=b.R\n---\n', '/other/two.md', resolver(files));
    expect(readsDependency('/paper/own-script.R')).toBe(true);
    expect(readsDependency('/other/b.R')).toBe(true);
    readValues('---\nvalues: m.csv\n---\n', '/paper/one.md', resolver(files));
    expect(readsDependency('/paper/own-script.R')).toBe(false);
  });
});
