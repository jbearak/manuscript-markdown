import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import MarkdownIt from 'markdown-it';

const guides = join(__dirname, '..', 'docs', 'guides', 'journals');
const markdown = new MarkdownIt();

for (const file of readdirSync(guides)) {
  if (!file.endsWith('.md') || file === 'README.md' || file === 'figures-and-tables.md') continue;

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
