// A paragraph that starts with a citation and a colon, as `[@smith2020]:
// text`, is no link definition (see link-definitions.ts)
import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { computeMarkdownRegions } from './code-regions';
import { convertDocx } from './converter';
import { scanCitationUsages } from './lsp/citekey-language';
import { convertMdToDocx } from '../test/paper';
import { renderWithPlugin } from './test-helpers';

const bibtex = '@article{smith2020, author={Smith, A}, title={T}, journal={J}, year={2020}}\n'
  + '@article{doe2021, author={Doe, B}, title={U}, journal={J}, year={2021}}\n';

/** The text Word shows, of the body and the notes, a line for each paragraph */
async function wordText(docx: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const parts = await Promise.all(['word/document.xml', 'word/footnotes.xml'].map(name => zip.file(name)?.async('string') ?? ''));
  return parts.join('').replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');
}

describe('a paragraph that starts with a citation and a colon', () => {
  test.each([
    ['one word', '[@smith2020]: text', '(Smith, 2020): text'],
    ['no space', '[@smith2020]:text', '(Smith, 2020):text'],
    ['a word and quoted text, as a definition\'s title', '[@smith2020]: text "title"', '(Smith, 2020): text "title"'],
    ['a URL', '[@smith2020]: https://example.com', '(Smith, 2020): https://example.com'],
    ['no author', '[-@smith2020]: text', '(2020): text'],
    ['a prefix', '[see @smith2020]: text', '(see Smith, 2020): text'],
    ['a prefix and a URL', '[see @smith2020]: https://example.com', '(see Smith, 2020): https://example.com'],
    ['escaped backticks in a prefix', '[\\`x\\` in @smith2020]: text', '(`x` in Smith, 2020): text'],
    ['a locator', '[@smith2020, p. 3]: text', '(Smith, 2020, p. 3): text'],
    ['two citations', '[see @smith2020; also @doe2021]: text', '(see Smith, 2020; also Doe, 2021): text'],
    ['a list', '- [@smith2020]: text', '(Smith, 2020): text'],
    ['a list item\'s second paragraph', '1. One\n\n   [@smith2020]: text', '(Smith, 2020): text'],
    ['a quote', '> [@smith2020]: text', '(Smith, 2020): text'],
    ['a note', 'One.[^1]\n\n[^1]: [@smith2020]: text', '(Smith, 2020): text'],
    ['a note\'s second paragraph', 'One.[^1]\n\n[^1]: Two.\n\n    [@smith2020]: text', '(Smith, 2020): text'],
    ['a section', '<!-- landscape -->\n\n[@smith2020]: text\n\n<!-- /landscape -->', '(Smith, 2020): text'],
  ])('is kept, with %s', async (_name, markdown, shown) => {
    const { docx, warnings } = await convertMdToDocx(markdown + '\n', { bibtex });
    expect(warnings).toEqual([]);
    expect(await wordText(docx)).toContain(shown);
    const back = (await convertDocx(docx)).markdown.replace(/^---\n[\s\S]*?\n---\n+/, '');
    expect(back.trim()).toBe(markdown);
    expect(renderWithPlugin(markdown)).toContain('data-citekeys="smith2020');
    expect(scanCitationUsages(markdown)[0]?.key).toBe('smith2020');
  });

  test('is kept with a lone backtick in a prefix', () => {
    expect(renderWithPlugin('[see ` @smith2020]: text')).toContain('data-citekeys="smith2020');
  });

  test('is kept as text with code in a prefix, which makes it no citation', () => {
    expect(renderWithPlugin('[`git` @smith2020]: https://example.com')).toContain('<code>git</code> @smith2020]: <a href="https://example.com">');
  });

  test('is kept with a cross-reference', () => {
    expect(renderWithPlugin('[@fig-map]: text')).toContain('@fig-map');
    expect(computeMarkdownRegions('[@fig-map]: text', { inlineBlocks: true }).inlineBlocks).toHaveLength(1);
  });

  test('is kept as written by --to md, from another folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-citation-colon-'));
    try {
      mkdirSync(join(dir, 'out'));
      writeFileSync(join(dir, 'paper.md'), '[@smith2020]: page.html\n\nA [link][lab].\n\n[lab]: page.html\n');
      const { exitCode, stderr } = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli.ts'), join(dir, 'paper.md'), '--to', 'md', '--output', join(dir, 'out', 'paper.md')]);
      expect(stderr.toString()).toBe('');
      expect(exitCode).toBe(0);
      expect(readFileSync(join(dir, 'out', 'paper.md'), 'utf8')).toBe('[@smith2020]: page.html\n\nA [link][lab].\n\n[lab]: ../page.html\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a link definition', () => {
  test.each([
    ['a plain label', '[lab]', '[lab]: https://example.com'],
    ['an email address in its label', '[write me@example.com]', '[write me@example.com]: https://example.com'],
    ['an escaped @ in its label', '[follow \\@jane]', '[follow \\@jane]: https://example.com'],
    ['an @ in its label\'s code', '[use `git show @x`]', '[use `git show @x`]: https://example.com'],
  ])('with %s stays one', async (_name, link, definition) => {
    const markdown = 'See ' + link + '.\n\n' + definition;
    const { docx } = await convertMdToDocx(markdown, { bibtex });
    expect((await convertDocx(docx)).markdown).toContain('](https://example.com).');
    expect(await wordText(docx)).not.toContain('https://');
    expect(renderWithPlugin(markdown)).toContain('<a href="https://example.com">');
    expect(scanCitationUsages(markdown)).toEqual([]);
  });
});
