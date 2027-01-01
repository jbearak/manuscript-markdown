import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { EmbedResolver } from './embed-preprocess';
import { convertMdToDocx } from '../test/paper';
import { parseArgs } from './cli';
import { countSections, sectionWordCounts, wordCountLines } from './section-word-counts';
import { countAcceptedWords, countedText } from './word-tally';

function count(markdown: string, files: Record<string, string> = {}) {
  const resolver: EmbedResolver = {
    resolveRelative: (base, file) => path.posix.resolve(path.posix.dirname(base), file),
    readFile: file => file in files ? new TextEncoder().encode(files[file]) : null,
  };
  return sectionWordCounts(markdown, '/paper/paper.md', resolver);
}
const lines = (markdown: string, files?: Record<string, string>) => wordCountLines(count(markdown, files));

describe('sectionWordCounts', () => {
  test('counts a section with its heading and subsections, under the total', () => {
    expect(lines('---\ntitle: A title\n---\nOpening words.\n\n# Methods\n\nOne two.\n\n## Data\n\nThree four five.\n\n# Results\n\nSix.')).toEqual([
      '14  Total',
      ' 2  (before the first heading)',
      ' 9  Methods',
      ' 5    Data',
      ' 3  Results',
    ]);
  });

  test('reads headings and words with every change accepted', () => {
    expect(lines([
      '# {--Old--}{++New++} title{>>why?<<}', 'a {--b c--} {~~d~>e f~~}',
      '{--## Gone\n\nold text--}', '{++## Added\n\nnew text++}', '## {--Emptied--}', 'x',
    ].join('\n\n'))).toEqual(['12  Total', '12  New title', ' 6    Added']);
  });

  test('names each section of a text counted as written, those added or deleted too', () => {
    const written = [
      '# {--Old--}{++New++} title{>>why?<<}', '{--## Gone', 'old text--}', '{++## Added++}', '{==## Kept {--x--}==}', '## {--Emptied--}', '```\n{++# code++}\n```',
    ].join('\n\n');
    expect(wordCountLines(countSections(countedText(written, false), false))).toEqual([
      '18  Total', '18  New title', ' 4    Gone', ' 2    Added', ' 3    Kept', ' 6    Emptied',
    ]);
  });

  test('names a heading as written without its changes\' authors, comments or neighbors', () => {
    const named = (written: string) => countSections(countedText(written, false), false).sections.flatMap(section => section.heading ?? []);
    for (const written of [
      '{++### New++}{@A}', '{++### ++}{++**New**++}', '{==## New==} {>>note<<}', '{++## ++}{++**N**ew++}', ' {++## New++}', '{--{++## New++}\n\ntext--}',
      '{++text\n\n## New++}', '{--text\n\n## New--}', '{--## New--}{>>why<<}', '{--## New--}{@A} {>>why<<}', '## {--**New**--} {>>why<<}',
      '## {#1}{--New--}{/1}\n{#1>>why<<}', '## {--New--}{#1}{/1}\n{#1>>why<<}', '{++text\n\n## New++} {>>why<<}', '{--text\n\n## New--}{@A (2026-01-02)} {>>why<<}',
    ]) expect(named(written)).toEqual(['New']);
  });

  test('takes no heading from code, a comment, a quote, a list or a note', () => {
    const { sections } = count('# One\n\n```\n# code\n```\n\n<!--\n# hidden\n-->\n\n> # quoted\n\n- # item\n\nText[^1].\n\n[^1]: Note.\n\n    # note\n\nTwo\n===\n');
    expect(sections.map(section => section.heading)).toEqual(['One', 'Two']);
  });

  test('puts included files where they are, without the lines that close their blocks', () => {
    const files = {
      '/paper/a.md': '---\ntitle: No\n---\n## Data\n\nOne.\n\n```\ncode',
      '/paper/b.md': '## More {--old--}\n\nTwo.\n\n<!-- c\n\nd',
    };
    expect(lines('# Methods\n\n<!-- include: a.md -->\n\n{>>note<<}<!-- x -->\n\n<!-- include: b.md -->\n\n# End', files)).toEqual([
      '12  Total', '10  Methods', ' 5    Data', ' 3    More', ' 2  End',
    ]);
    expect(count('<!-- include: none.md -->').warnings).toHaveLength(1);
  });

  test('leaves out a file included with word-count=false, and those it includes', () => {
    const files = {
      '/paper/a.md': '# Appendix\n\nOne two.\n\n<!-- include: b.md -->',
      '/paper/b.md': 'Three.',
      '/paper/c.md': 'Four.\n\n{{< include a.md word-count=false >}}\n\nFive.',
    };
    for (const directive of ['<!-- include: a.md word-count=false -->', '<!-- embed: "a.md" word-count="FALSE" -->', '{{< include a.md word-count=false >}}', '<!-- include: c.md word-count=false -->']) {
      expect(lines('# Methods\n\nText.\n' + directive + '\nMore {++text\n\n' + directive + '\n\nhere++}.[^1]\n\n[^1]: ' + directive, files)).toEqual(['7  Total', '7  Methods']);
    }
    expect(count('{{< include c.md >}}', files).total).toBe(2);
    expect(count('<!-- include: b.md word-count=true -->', files).total).toBe(1);
    // A shortcode is a block of its own, as in the preview, between lines it touches
    for (const directive of ['<!-- include: b.md word-count=false -->', '{{< include b.md word-count=false >}}']) {
      expect(lines('| a |\n|---|\n| b |\n' + directive + '\nFive words of real prose.', files)).toEqual(['5  Total']);
      expect(lines('# Intro\n\n' + directive + '\n---\n\nAfter.', files)).toEqual(['4  Total', '4  Intro']);
      expect(lines(directive + '\n: A caption {#tbl-a}', files)).toEqual(['0  Total']);
    }
    // Nothing of it is read
    expect(count('<!-- include: none.md word-count=false -->')).toEqual({ total: 0, sections: [], warnings: [] });
  });

  test('shows a heading\'s text without its formatting or control characters', () => {
    expect(lines('# *In  vitro* `x` [link](http://a.b)\u001b[2J')[1]).toBe('5  In vitro x link [2J');
  });

  test('has the status bar\'s total, which the top sections add up to', () => {
    const part = fc.constantFrom('a', 'word ', '\n', '\n\n', '# h\n', '## h\n', '\n===\n', '{++', '++}', '{--', '--}', '{~~', '~>', '~~}', '{>>', '<<}', '`', '```\n', '> ', '- ', '$', '---\n', '[^1]: ', '| a |\n');
    fc.assert(fc.property(fc.array(part, { maxLength: 30 }).map(parts => parts.join('')), text => {
      const { total, sections } = count(text);
      expect(total).toBe(countAcceptedWords(text));
      if (sections.length) expect(sections.filter(section => !section.depth).reduce((sum, section) => sum + section.words, 0)).toBe(total);
    }), { numRuns: 2000 });
  });
});

describe('--word-count', () => {
  const cli = (args: string[]) => {
    const { spawnSync } = require('child_process') as typeof import('child_process');
    return spawnSync(process.execPath, [path.join(__dirname, 'cli.ts'), ...args], { encoding: 'utf8' });
  };

  test('prints a .md\'s and a .docx\'s counts and writes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-words-'));
    try {
      const markdown = '# Intro\n\nOne {++two++} {--three--}\n\n<!-- include: part.md -->\n';
      const paper = path.join(dir, 'paper.md');
      // With a byte order mark, as some editors write
      fs.writeFileSync(paper, '\uFEFF' + markdown);
      fs.writeFileSync(path.join(dir, 'part.md'), '## Part\n\nFour.\n');
      const { docx } = await convertMdToDocx(markdown, {
        documentPath: paper,
        embedResolver: { resolveRelative: (base, file) => path.resolve(path.dirname(base), file), readFile: file => fs.readFileSync(file) },
      });
      fs.writeFileSync(path.join(dir, 'review.docx'), docx);
      const before = fs.readdirSync(dir);
      const expected = '7  Total\n7  Intro\n3    Part\n';
      expect(cli([paper, '--word-count'])).toMatchObject({ status: 0, stdout: expected, stderr: '' });
      // The .docx's own section, not the file of its name beside it
      fs.writeFileSync(path.join(dir, 'part.md'), 'Changed since.\n');
      expect(cli([path.join(dir, 'review.docx'), '--word-count'])).toMatchObject({ status: 0, stdout: expected, stderr: '' });
      expect(fs.readdirSync(dir)).toEqual(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  test('refuses options that ask for an output', () => {
    for (const other of [['--to', 'pdf'], ['--output', 'x.docx'], ['--check', 'x.docx']]) {
      expect(() => parseArgs(['node', 'cli', 'a.md', '--word-count', ...other])).toThrow('Run it without ' + other[0]);
    }
  });
});
