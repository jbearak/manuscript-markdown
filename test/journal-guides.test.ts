import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import MarkdownIt from 'markdown-it';
import { BUNDLED_STYLES } from '../src/csl-loader';

const guides = join(__dirname, '..', 'docs', 'guides', 'journals');
const markdown = new MarkdownIt();
const files = readdirSync(guides)
  .filter(file => file.endsWith('.md') && file !== 'README.md' && file !== 'figures-and-tables.md')
  .sort();

test('the journal index links each journal name to its guide in alphabetical order', () => {
  const intro = readFileSync(join(guides, 'README.md'), 'utf8').split(/^## /m)[0];
  const { document } = parseHTML(markdown.render(intro));
  const entries = [...document.querySelectorAll('li')].map(item => [
    item.textContent.trim(), item.querySelector('a')?.getAttribute('href'),
  ]);
  // The Economic Journal guide remains available by direct link.
  const expected = files.filter(file => file !== 'economic-journal.md').map(file => {
    const title = readFileSync(join(guides, file), 'utf8').split('\n')[0].replace(/^# /, '').trim();
    return [title, file];
  });
  expect(entries).toEqual(expected.sort(([a], [b]) => a.localeCompare(b, 'en')));
});

for (const file of files) {
  test(`${file} uses a bundled citation style, so its starter works without a download`, () => {
    const style = readFileSync(join(guides, file), 'utf8').match(/^csl: (.+)$/m)?.[1];
    expect(BUNDLED_STYLES).toContain(style!);
  });

  test(`${file} gives submission limits before the manuscript starter`, () => {
    const intro = readFileSync(join(guides, file), 'utf8').split('```markdown')[0];
    const { document } = parseHTML(markdown.render(intro));
    const table = document.querySelector('table');
    if (!table) throw new Error('Missing submission limits table');
    expect([...table.querySelectorAll('th')].map(cell => cell.textContent)).toEqual([
      'Article type', 'Manuscript length', 'Abstract', 'Tables and figures',
    ]);
    const rows = table.querySelectorAll('tbody tr');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const [type, length, abstract, displays] = [...row.querySelectorAll('td')].map(cell => cell.textContent.trim());
      expect(type).not.toBe('');
      expect(length).toMatch(/\d.*(?:words|pages)|no .*limit stated/i);
      expect(abstract).toMatch(/\d.*(?:words|characters)|no .*limit stated/i);
      expect(displays).toMatch(/\d|no .*limit stated/i);
    }
  });
}
