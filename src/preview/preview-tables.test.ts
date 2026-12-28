// What an update of the preview reads again. VS Code parses the whole paper
// for each edit, so these count the work an edit takes, not its time.
import { describe, expect, spyOn, test } from 'bun:test';
import MarkdownIt from 'markdown-it';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './manuscript-markdown-plugin';
import * as tables from '../html-table-parser';
import * as numbers from '../table-number-format';
import * as exportParse from '../md-to-docx-parse';

const BIB = '@article{smith2020, author = {Smith, Alice}, title = {Effects}, year = {2020}}\n@book{doe2019, author = {Doe, Jane}, title = {A Book}, year = {2019}}\n';

function preview(): (markdown: string) => string {
  const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
  md.manuscriptCitationOptions = { readBibliography: () => ({ path: '/project/refs.bib', text: BIB }) };
  md.use(manuscriptMarkdownPlugin);
  return markdown => md.render(markdown, { currentDocument: '/project/paper.md' });
}

/** How many times `work` reads the tables of some HTML, formats the numbers
 *  of a text's tables, and parses a text as export does */
function workOf(work: () => void): { tables: number; numbers: number; parses: number } {
  const spies = { tables: spyOn(tables, 'extractHtmlTables'), numbers: spyOn(numbers, 'formatTableNumbers'), parses: spyOn(exportParse, 'parseMd') };
  try {
    work();
    return { tables: spies.tables.mock.calls.length, numbers: spies.numbers.mock.calls.length, parses: spies.parses.mock.calls.length };
  } finally {
    for (const spy of Object.values(spies)) spy.mockRestore();
  }
}

/** A paper of `n` HTML tables, each with a caption, after a paragraph of `prose` */
const paper = (name: string, prose: string, n = 6) => '# Paper\n\n' + prose + '\n\n' + Array.from({ length: n }, (_, t) =>
  '<table>\n' + Array.from({ length: 10 }, (_row, r) => '<tr><td>' + name + ' ' + t + '.' + r + '</td><td>12.3456</td></tr>\n').join('')
  + '</table>\n\n: Caption ' + t + ' {#tbl-' + t + '}\n').join('\n');

describe('an update of the preview', () => {
  test('reads no table again that the edit left as it was, with citations or without', () => {
    for (const [name, prose] of [['plain', 'As shown before.'], ['cited', 'As shown [@smith2020; @nokey].']]) {
      const render = preview();
      const before = render(paper(name, prose));
      let after = '';
      const work = workOf(() => { after = render(paper(name, prose + ' And more.')); });
      expect([name, work.tables]).toEqual([name, 0]);
      expect(after).toBe(before.replace(/(<p[^>]*>As shown.*)(<\/p>)/, '$1 And more.$2'));
    }
  });

  test('reads the one table an edit changed once', () => {
    const render = preview();
    const source = paper('edited', 'As shown [@smith2020].');
    render(source);
    let html = '';
    expect(workOf(() => { html = render(source.replace('edited 3.4', 'edited 3.4x')); }).tables).toBe(1);
    expect(html).toContain('<td>edited 3.4x</td>');
  });

  test('formats no numbers where nothing sets a format', () => {
    const source = paper('numbers', 'As shown [@smith2020].[^1]') + '\n[^1]: A note.\n';
    expect(workOf(() => preview()(source)).numbers).toBe(0);
    const html = preview()(source.replace('As shown', '<!-- table-digits: 1 -->\n\nAs shown').replace('<table>', '<table data-digits="1">'));
    expect(html.match(/<td>12\.3<\/td>/g)).toHaveLength(10);
  });

  test('isn\'t parsed as export for its keys where nothing can cite', () => {
    const prose = 'See [a link](https://example.org), @tbl-1, @fig-a and me@example.org.[^1] - [ ] {>>@Reviewer | Why?<<}';
    const note = '\n[^1]: A note.\n';
    expect(workOf(() => preview()(paper('uncited', prose) + note)).parses).toBe(0);
    // One citation, in the body or in a note
    for (const source of [paper('uncited', prose + ' [@doe2019]') + note, paper('uncited', prose) + note.replace('note', 'note [see @doe2019]')]) {
      let html = '';
      expect(workOf(() => { html = preview()(source); }).parses).toBeGreaterThan(0);
      expect(html).toContain('data-citekeys="doe2019">');
      expect(html).toContain('manuscript-markdown-bibliography-entry');
    }
  });
});
