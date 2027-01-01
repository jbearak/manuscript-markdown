import { describe, it, expect, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as XLSX from '@e965/xlsx';
import fc from 'fast-check';
import JSZip from 'jszip';
import { checkZipWithinBudgetSync } from './zip-budget';
import { renderHtmlTable, hasNonTableEmbedContent, MAX_EMBED_FILE_BYTES, parseEmbedDirective, preprocessEmbeds, preprocessEmbedsTracked, type EmbedResolver } from './embed-preprocess';
import { extractHtmlTables } from './html-table-parser';
import { openXlsx } from './xlsx-parser';

// ---------------------------------------------------------------------------
// parseEmbedDirective
// ---------------------------------------------------------------------------

describe('parseEmbedDirective', () => {
  it('parses a bare path with no params', () => {
    const result = parseEmbedDirective('<!-- embed: data/table.csv -->');
    expect(result).toEqual({ path: 'data/table.csv' });
  });

  it('parses a double-quoted path', () => {
    const result = parseEmbedDirective('<!-- embed: "my data/table.csv" -->');
    expect(result).toEqual({ path: 'my data/table.csv' });
  });

  it('parses a single-quoted path', () => {
    const result = parseEmbedDirective("<!-- embed: 'my data/table.csv' -->");
    expect(result).toEqual({ path: 'my data/table.csv' });
  });

  it('parses path with all XLSX params', () => {
    const result = parseEmbedDirective('<!-- embed: data/results.xlsx sheet=Demographics range=A1:F20 headers=2 -->');
    expect(result).toEqual({
      path: 'data/results.xlsx',
      sheet: 'Demographics',
      range: 'A1:F20',
      headers: 2,
    });
  });

  it('parses quoted sheet name', () => {
    const result = parseEmbedDirective('<!-- embed: data/results.xlsx sheet="Sheet One" -->');
    expect(result).toEqual({
      path: 'data/results.xlsx',
      sheet: 'Sheet One',
    });
  });

  it('parses single-quoted sheet name', () => {
    const result = parseEmbedDirective("<!-- embed: data/results.xlsx sheet='Sheet One' -->");
    expect(result).toEqual({
      path: 'data/results.xlsx',
      sheet: 'Sheet One',
    });
  });

  it('parses named range', () => {
    const result = parseEmbedDirective('<!-- embed: data/results.xlsx range=MyNamedRange -->');
    expect(result).toEqual({
      path: 'data/results.xlsx',
      range: 'MyNamedRange',
    });
  });

  it('parses headers param for CSV', () => {
    const result = parseEmbedDirective('<!-- embed: data/table.csv headers=3 -->');
    expect(result).toEqual({
      path: 'data/table.csv',
      headers: 3,
    });
  });

  it('parses headers=0', () => {
    const result = parseEmbedDirective('<!-- embed: data/table.csv headers=0 -->');
    expect(result).toEqual({
      path: 'data/table.csv',
      headers: 0,
    });
  });

  it('handles extra whitespace', () => {
    const result = parseEmbedDirective('<!--   embed:   data/table.csv   headers=1   -->');
    expect(result).toEqual({
      path: 'data/table.csv',
      headers: 1,
    });
  });

  it('returns null for non-embed comments', () => {
    expect(parseEmbedDirective('<!-- table-font-size: 12 -->')).toBeNull();
    expect(parseEmbedDirective('<!-- landscape -->')).toBeNull();
    expect(parseEmbedDirective('not a comment')).toBeNull();
  });

  it('returns null for empty embed path', () => {
    expect(parseEmbedDirective('<!-- embed: -->')).toBeNull();
  });

  it('handles quoted path with all quoted params', () => {
    const result = parseEmbedDirective('<!-- embed: "data/file.xlsx" sheet="My Sheet" range="A1:Z100" headers="2" -->');
    expect(result).toEqual({
      path: 'data/file.xlsx',
      sheet: 'My Sheet',
      range: 'A1:Z100',
      headers: 2,
    });
  });
});

// ---------------------------------------------------------------------------
// preprocessEmbeds
// ---------------------------------------------------------------------------

/** In-memory resolver for testing. */
function makeTestResolver(files: Record<string, string | Uint8Array>): EmbedResolver {
  return {
    readFile(absolutePath: string): Uint8Array | null {
      const content = files[absolutePath];
      if (content === undefined) return null;
      if (typeof content === 'string') return new TextEncoder().encode(content);
      return content;
    },
    resolveRelative(basePath: string, relativePath: string): string {
      // Simple path join for testing
      const baseDir = basePath.replace(/\/[^/]*$/, '');
      return baseDir + '/' + relativePath;
    },
  };
}

describe('preprocessEmbeds', () => {
  it('counts the lines and text of nested sections in the same budget as tables', () => {
    const parent = '<!-- include: intro.md -->\n\n<!-- embed: last.csv -->';
    const first = 'Intro.\n\n<!-- embed: part.md -->';
    const resolver = makeTestResolver({
      '/doc/intro.md': first, '/doc/part.md': 'This\nwill\nnot fit.', '/doc/last.csv': 'End.',
    });
    const cellBudget = { left: 3, text: 100 };
    const output = preprocessEmbeds(parent, resolver, '/doc/paper.md', { cellBudget });
    expect(output).toContain('Intro.');
    expect(output).toContain('could not embed part.md');
    expect(output).toContain('cells and line breaks');
    expect(output).toContain('End.');
    expect(cellBudget.left).toBe(0);
    expect(cellBudget.text).toBe(100 - first.length - 'End.'.length);
  });

  it('reads no file of a format none reads, nor one larger than its limit', () => {
    const asked: Array<[string, number | undefined]> = [];
    const resolver: EmbedResolver = {
      readFile(absolutePath, maxBytes) {
        asked.push([absolutePath, maxBytes]);
        if (absolutePath.endsWith('big.csv')) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
        return new TextEncoder().encode('a,b\n1,2');
      },
      resolveRelative: (base, rel) => base.replace(/\/[^/]*$/, '') + '/' + rel,
    };
    const unsupported = preprocessEmbeds('<!-- embed: archive.bin -->', resolver, '/doc/file.md');
    expect(unsupported).toContain('unsupported embed format: .bin');
    expect(asked).toEqual([]);
    const big = preprocessEmbeds('<!-- embed: big.csv -->', resolver, '/doc/file.md');
    expect(big).toContain('file exceeds maximum size (64.0 MB)');
    expect(asked).toEqual([['/doc/big.csv', MAX_EMBED_FILE_BYTES]]);
  });

  it.each(['xlsx', 'dta'])('keeps line breaks and following rows in a .%s cell in HTML and Word', async ext => {
    const { writeDta } = await import('@jbearak/dta-parser');
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const JSZip = (await import('jszip')).default;
    const values = ['North & West\n\nSouth', 'East'];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['region'], ...values.map(v => [v])]), 'S');
    const data = ext === 'xlsx' ? new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
      : writeDta({ variables: [{ name: 'region', type: 'str30', values }] });
    const resolver: EmbedResolver = { readFile: () => data, resolveRelative: (_base, rel) => '/doc/' + rel };
    const md = '<!-- embed: data.' + ext + ' -->';
    const documentPath = '/doc/test.md';
    const html = preprocessEmbeds(md, resolver, documentPath);
    expect(html).toContain('North &amp; West<br><br>South');
    expect(preprocessEmbeds(md, resolver, documentPath, { cellBudget: { left: 4 } })).toContain('cells and line breaks');
    const { docx } = await convertMdToDocx(md, { embedResolver: resolver, documentPath });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/<w:tr>/g)).toHaveLength(3);
    expect(xml.match(/<w:br\/>/g)).toHaveLength(2);
    expect(xml).toMatch(/North &amp; West.*South.*East.*<\/w:tbl>/s);
  });

  it.each(['xlsx', 'dta'])('keeps numeric-looking text and multiline labels in a formatted .%s embed', async ext => {
    const { writeDta } = await import('@jbearak/dta-parser');
    const { formatTableNumbers } = await import('./table-number-format');
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const JSZip = (await import('jszip')).default;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['group', 'id', 'value'], ['12\n34', '94501', 3.75]]), 'S');
    const data = ext === 'xlsx' ? new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
      : writeDta({
        valueLabels: { group: new Map([[1, '12\n34']]) },
        variables: [
          { name: 'group', type: 'byte', valueLabels: 'group', values: [1] },
          { name: 'id', type: 'str5', values: ['94501'] },
          { name: 'value', type: 'double', values: [3.75] },
        ],
      });
    const md = '<!-- table-digits: 1 -->\n<!-- embed: data.' + ext + ' -->';
    const embedResolver = makeTestResolver({ ['/doc/data.' + ext]: data });
    const documentPath = '/doc/test.md';
    const html = formatTableNumbers(preprocessEmbeds(md, embedResolver, documentPath)).output;
    expect(html).toContain('>94501</td>');
    expect(html).toContain('>12<br>34</td>');
    expect(html).toContain('>3.8</td>');
    const { docx } = await convertMdToDocx(md, { embedResolver, documentPath });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toMatch(/>12<.*<w:br\/>.*>34<.*>94501<.*>3\.8</s);
  });

  it('limits line breaks across shared workbook strings without charging a refused table', () => {
    const wb = XLSX.utils.book_new();
    const values = Array.from({ length: 5 }, () => ['a' + '\n'.repeat(25000)]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(values), 'S');
    const data = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', bookSST: true }));
    const resolver: EmbedResolver = { readFile: () => data, resolveRelative: () => '/doc/data.xlsx' };
    const cellBudget = { left: 200000, text: 200000 };
    expect(preprocessEmbeds('<!-- embed: data.xlsx -->', resolver, '/doc/test.md', { cellBudget })).toContain('too many line breaks');
    expect(cellBudget.text).toBe(200000);
  });

  it('replaces a CSV embed with an HTML table', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'Name,Age\nAlice,30\nBob,25',
    });
    const input = '# Title\n\n<!-- embed: data.csv -->\n\nMore text';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('Alice');
    expect(result).toContain('Bob');
    expect(result).not.toContain('<!-- embed:');
    // Should still have surrounding content
    expect(result).toContain('# Title');
    expect(result).toContain('More text');
  });

  it('replaces a TSV embed with an HTML table', () => {
    const resolver = makeTestResolver({
      '/doc/data.tsv': 'Name\tAge\nAlice\t30',
    });
    const input = '<!-- embed: data.tsv -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('Alice');
  });

  it('replaces an .md embed with extracted table content', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': 'Some text\n\n<table><tr><th>A</th></tr><tr><td>1</td></tr></table>\n\nMore text',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    // Non-table content should be dropped
    expect(result).not.toContain('Some text');
    expect(result).not.toContain('More text');
  });

  it('preserves table directives from embedded .md files', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<!-- table-font-size: 9 -->\n\n<table><tr><th>A</th></tr><tr><td>1</td></tr></table>',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('table-font-size: 9');
    expect(result).toContain('<table');
  });

  it('respects the headers parameter for CSV', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'A,B\nC,D\n1,2',
    });
    const input = '<!-- embed: data.csv headers=2 -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<th>');
    // Both A and C rows should be headers
    const thMatches = result.match(/<th>/g);
    expect(thMatches?.length).toBe(4); // 2 headers x 2 columns
  });

  it('emits an error placeholder for missing files', () => {
    const resolver = makeTestResolver({});
    const input = '<!-- embed: missing.csv -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('Error');
    expect(result).toContain('missing.csv');
    expect(result).not.toContain('<table>');
  });

  it('skips embed directives inside fenced code blocks', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'a,b\n1,2',
    });
    const input = '```\n<!-- embed: data.csv -->\n```';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    // Should remain unchanged
    expect(result).toBe(input);
  });

  it('handles multiple embeds in one document', () => {
    const resolver = makeTestResolver({
      '/doc/a.csv': 'x,y\n1,2',
      '/doc/b.csv': 'p,q\n3,4',
    });
    const input = '<!-- embed: a.csv -->\n\nSome text\n\n<!-- embed: b.csv -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('1');
    expect(result).toContain('3');
    expect(result).toContain('Some text');
  });

  it('ensures blank lines around the replacement', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'a,b\n1,2',
    });
    const input = 'Before\n<!-- embed: data.csv -->\nAfter';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');
    const lines = result.split('\n');

    // Find the table start
    const tableIdx = lines.findIndex(l => l.includes('<table'));
    expect(tableIdx).toBeGreaterThan(0);
    // Line before table should be blank
    expect(lines[tableIdx - 1].trim()).toBe('');
    // Find end of table
    const tableEndIdx = lines.findIndex(l => l.includes('</table>'));
    // Line after table should be blank
    if (tableEndIdx < lines.length - 1) {
      expect(lines[tableEndIdx + 1].trim()).toBe('');
    }
  });

  it('handles quoted path with spaces', () => {
    const resolver = makeTestResolver({
      '/doc/my data/table.csv': 'a,b\n1,2',
    });
    const input = '<!-- embed: "my data/table.csv" -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
  });

  it('handles CSV with headers=0 (no header rows)', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'a,b\n1,2',
    });
    const input = '<!-- embed: data.csv headers=0 -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).not.toContain('<th>');
    expect(result).toContain('<td>');
  });

  it('resolves paths relative to the markdown file', () => {
    const resolver = makeTestResolver({
      '/project/docs/data/table.csv': 'a,b\n1,2',
    });
    const input = '<!-- embed: data/table.csv -->';
    const result = preprocessEmbeds(input, resolver, '/project/docs/file.md');

    expect(result).toContain('<table');
  });
});

// ---------------------------------------------------------------------------
// .md embeds — pipe, grid, and HTML table formats
// ---------------------------------------------------------------------------

describe('preprocessEmbeds — tables-only .md embed formats', () => {
  it('keeps the last table and its extra column when a grid separates two pipe tables', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const { convertDocx } = await import('./converter');
    const { renderWithPlugin } = await import('./test-helpers');
    const JSZip = (await import('jszip')).default;
    const source = '| A |\n|---|\n| 1 |\n+---+\n| B |\n+---+\n| C | D |\n|---|---|\n| 3 | 4 |';
    const embedResolver = makeTestResolver({ '/doc/a.md': source });
    const documentPath = '/doc/file.md';
    const directive = '<!-- embed: a.md tables-only=true -->';
    for (const html of [renderWithPlugin(source), preprocessEmbeds(directive, embedResolver, documentPath)]) {
      expect(html.match(/<table\b/g)).toHaveLength(3);
      expect(html).toContain('<td>4</td>');
    }
    for (const input of [source, directive]) {
      const { docx } = await convertMdToDocx(input + '\n\nAfter.', { embedResolver, documentPath });
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(xml.match(/<w:tbl>/g)).toHaveLength(3);
      expect(xml).toContain('>4</w:t>');
      zip.file('word/document.xml', xml.replace('After.', 'Edited.'));
      const back = await convertDocx(await zip.generateAsync({ type: 'nodebuffer' }));
      expect(back.markdown).toContain('Edited.');
      if (input === directive) expect(back.markdown.trim()).toBe(directive + '\n\nEdited.');
      else expect(renderWithPlugin(back.markdown)).toContain('<td>4</td>');
    }
  });

  it('keeps a grid immediately before a pipe table in embeds, preview and Word', async () => {
    const { parseMd } = await import('./md-to-docx');
    const { renderWithPlugin } = await import('./test-helpers');
    const source = '+-----+\n| foo |\n+-----+\n| A | B |\n|---|---|\n| 1 | 2 |';
    const resolver = makeTestResolver({ '/doc/a.md': source });
    const html = preprocessEmbeds('<!-- embed: a.md tables-only=true -->', resolver, '/doc/file.md');
    expect(html.match(/<table data-embed-idx="0">/g)).toHaveLength(2);
    expect(html).toContain('<td>foo</td>');
    expect(html).toContain('<td>2</td>');
    expect(renderWithPlugin(source).match(/<table\b/g)).toHaveLength(2);
    expect(parseMd(source).map(token => token.type)).toEqual(['table', 'table']);
  });

  it('uses each embedded file’s link definitions in pipe and grid tables', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const { convertDocx } = await import('./converter');
    const JSZip = (await import('jszip')).default;
    const tables = '| Key |\n| --- |\n| [Data][src] |\n\n+-------------+\n| [Data][src] |\n+-------------+';
    const embedResolver = makeTestResolver({
      '/doc/a.md': tables + '\n\n[src]: https://example.org/refs',
      '/doc/b.md': '[SRC]: https://example.org/other\n\n' + tables,
    });
    const documentPath = '/doc/file.md';
    const source = '<!-- embed: a.md tables-only=true -->\n\n<!-- embed: b.md tables-only=true -->\n\nAfter.';
    const html = preprocessEmbeds(source, embedResolver, documentPath);
    for (const path of ['refs', 'other']) {
      expect(html.split('<a href="https://example.org/' + path + '">Data</a>')).toHaveLength(3);
    }
    const { docx } = await convertMdToDocx(source, { embedResolver, documentPath });
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml.match(/<w:hyperlink /g)).toHaveLength(4);
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    for (const path of ['refs', 'other']) expect(rels).toContain('Target="https://example.org/' + path + '"');
    zip.file('word/document.xml', xml.replace('After.', 'Edited.'));
    const back = await convertDocx(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(back.markdown.trim()).toBe(source.replace('After.', 'Edited.'));
  });

  it('bounds repeated link destinations before rendering and leaves the allowance for later embeds', () => {
    const resolver = makeTestResolver({
      '/doc/a.md': '| Key |\n| --- |\n' + '| [src] |\n'.repeat(50) + '\n[src]: https://example.org/' + 'a'.repeat(1024),
      '/doc/b.md': '+-------+\n| [src] |\n+-------+\n\n[src]: https://example.org/b',
    });
    const cellBudget = { left: 1000, text: 8192 };
    const html = preprocessEmbeds('<!-- embed: a.md tables-only=true -->\n\n<!-- embed: b.md tables-only=true -->', resolver, '/doc/file.md', { cellBudget });
    expect(html).toContain('Error: could not embed a.md');
    expect(html).toContain('<a href="https://example.org/b">src</a>');
    expect(cellBudget.text).toBe(8192 - 'https://example.org/b'.length);
  });

  it('reports only the content outside embedded tables and their directives', () => {
    const tables = '<!-- table-digits: 2 -->\r\nName | Age\r\n--- | ---\r\nAlice | 30\r\n\r\n<TABLE><tr><td>End</td></tr></TABLE>';
    expect(hasNonTableEmbedContent(tables)).toBe(false);
    expect(hasNonTableEmbedContent(tables + '\r\n\r\nAfter.')).toBe(true);
    expect(hasNonTableEmbedContent('Left | Right')).toBe(true);
  });

  it('keeps the grid table immediately after a pipe table separate', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': 'A | B\n--- | ---\n1 | 2\n+---+---+\n| C | D |\n+===+===+\n| 3 | 4 |\n+---+---+',
    });
    const html = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(html.match(/<table data-embed-idx="0">/g)).toHaveLength(2);
    expect(html).toContain('<th>C</th>');
    expect(html).not.toContain('+---');
  });

  it('embeds pipe tables and rows without outer pipes', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': 'Intro.\n\n<!-- table-font-size: 10 -->\n\nName | Age\n--- | ---\nAlice | 30\n\n| Name | Age |\n|---|---|\nBob | 25\n| Eve | 40 |\n\nAfter.',
    });
    const html = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(html.match(/<table data-embed-idx="0">/g)).toHaveLength(2);
    expect(html).toContain('<!-- table-font-size: 10 -->');
    for (const name of ['Alice', 'Bob', 'Eve']) expect(html).toContain('<td>' + name + '</td>');
    expect(html).not.toContain('Intro.');
    expect(html).not.toContain('After.');
  });

  it.each([
    '<table>\n<!-- remove later: </table> -->\n<tr><td>First</td></tr>\n</table>',
    '<table>\n<tr><td title="</table>">First</td></tr>\n</table>',
    '<table>\n<tr><td>First</td></tr>\n</table >',
    '<table>\n<tr><td>First</td></tr>\n</table\n>',
    // A blank line ends markdown-it's HTML block before the real end tag
    '<table>\n<!-- </table > -->\n\n<tr><td>First</td></tr>\n</table>',
  ])('ends an embedded HTML table at its closing tag in %s', table => {
    const source = table + '\n\nSkip this.\n\nName | Age\n---|---\nAlice | 30\n\n';
    const resolver = makeTestResolver({ '/doc/table.md': source });
    const html = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(html).toContain('First</td></tr>');
    expect(html).toContain('<td>Alice</td>');
    expect(html).not.toContain('Skip this.');
    expect(hasNonTableEmbedContent(source)).toBe(true);
    expect(hasNonTableEmbedContent(table)).toBe(false);
  });

  it('embeds mixed-case HTML tables and stops at their closing tags', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<TABLE class="data">\n\n<TR><TD>First</TD></TR>\n</Table>\n\nSkip this.\n\n<table><tr><td>Second</td></tr></TABLE>\n\nSkip that.',
    });
    const html = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(html.match(/data-embed-idx="0"/g)).toHaveLength(2);
    expect(html).toContain('First');
    expect(html).toContain('Second');
    expect(html).not.toContain('Skip');
  });

  it.each(['<!-- was </table> -->', '<span title="</table>"></span>'])('keeps a pipe table past %s in a cell', async markup => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const JSZip = (await import('jszip')).default;
    const embedResolver = makeTestResolver({
      '/doc/table.md': '|Key|Reading|\n|---|---|\n|A|2 ' + markup + ' kg|\n|B|3 kg|',
    });
    const directive = '<!-- embed: table.md tables-only=true -->';
    const documentPath = '/doc/file.md';
    const html = preprocessEmbeds(directive, embedResolver, documentPath);
    expect(html).toContain(markup + ' kg</td>');
    expect(html).toContain('<td>3 kg</td>');
    const { docx } = await convertMdToDocx(directive, { embedResolver, documentPath });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/<w:tr>/g)).toHaveLength(3);
    expect(xml).toContain('3 kg');
  });

  it('tags only real tables in an embed and counts only real cells and breaks', () => {
    const cell = '<td title="Use <table> here">One<!-- <table><tr><td><br></td></tr></table> --></td>';
    const resolver = makeTestResolver({ '/doc/table.md': '<TABLE><tr>' + cell + '</tr></TABLE>' });
    const embed = (left: number) => preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md', { cellBudget: { left } });
    expect(embed(10)).toContain(cell);
    expect(embed(1)).toBe('<TABLE data-embed-idx="0"><tr>' + cell + '</tr></TABLE>');
  });

  it('exports both tables and recovers their shared embed directive once', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const { convertDocx } = await import('./converter');
    const JSZip = (await import('jszip')).default;
    const embedResolver = makeTestResolver({
      '/doc/table.md': 'Name | Age\n--- | ---\nAlice | 30\n\n<TABLE>\n<TR><TD>First cell</TD></TR>\n</Table>',
    });
    const directive = '<!-- embed: table.md tables-only=true -->';
    const { docx } = await convertMdToDocx(directive, { embedResolver, documentPath: '/doc/file.md' });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml).toContain('Alice');
    expect(xml).toContain('First cell');
    expect((await convertDocx(docx)).markdown.trim()).toBe(directive);
  });

  it('reports a grid that would need millions of empty cell lines in a Markdown embed', () => {
    const border = '+---'.repeat(1100) + '+';
    const grid = [border, ...Array(1100).fill('| a |'), border].join('\n');
    const resolver = makeTestResolver({ '/doc/table.md': grid });
    expect(preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md')).toContain('too many empty grid cells');
  });

  it('converts an embedded pipe table to HTML', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '| Name | Age |\n|------|-----|\n| Alice | 30 |\n| Bob | 25 |',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('<th>');
    expect(result).toContain('Alice');
    expect(result).toContain('Bob');
    expect(result).not.toContain('|');
  });

  it('keeps Markdown images in embedded pipe cells in Word, as in grid cells', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const JSZip = (await import('jszip')).default;
    const source = '| Chart | Value |\n| --- | --- |\n| ![North](north.png) | **12** |';
    const embedResolver = makeTestResolver({ '/doc/table.md': source });
    const directive = '<!-- embed: table.md tables-only=true -->';
    const documentPath = '/doc/file.md';
    const { docx } = await convertMdToDocx(directive, { embedResolver, documentPath });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t>![North](north.png)</w:t>');
    expect(xml).toContain('<w:t>12</w:t>');
    expect(preprocessEmbeds(directive, embedResolver, documentPath)).toContain('<td><strong>12</strong></td>');
  });

  it('renders ordinary Markdown in embedded grid cells with their line breaks', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const JSZip = (await import('jszip')).default;
    const source = ['+-------------+', '| *Area*      |', '+=============+',
      '| **North**\\  |', '| A &amp; B   |', '| [map](m)    |', '+-------------+', '| ![A](a.png) |', '+-------------+'].join('\n');
    const embedResolver = makeTestResolver({ '/doc/table.md': source });
    const directive = '<!-- embed: table.md tables-only=true -->';
    const documentPath = '/doc/file.md';
    const html = preprocessEmbeds(directive, embedResolver, documentPath);
    expect(html).toContain('<th><em>Area</em></th>');
    expect(html).toContain('<strong>North</strong><br>A &amp; B<br><a href="m">map</a>');
    const { docx } = await convertMdToDocx(directive, { embedResolver, documentPath });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t>![A](a.png)</w:t>');
    expect(xml).toContain('<w:t>North</w:t>');
    expect(xml).toContain('<w:t>A &amp; B</w:t>');
    expect(xml.match(/<w:br\/>/g)).toHaveLength(2);
    expect(xml).toContain('<w:hyperlink ');
  });

  it('converts an embedded grid table to HTML', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '+------+-----+\n| Name | Age |\n+======+=====+\n| Alice| 30  |\n+------+-----+',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('<thead>');
    expect(result).toContain('Name');
    expect(result).toContain('Alice');
    expect(result).not.toContain('+---');
  });

  it('converts an embedded grid table with alignment to HTML', () => {
    // A colon on a border made it no grid table, and the embed dropped it
    const resolver = makeTestResolver({
      '/doc/table.md': '+------+-----+\n| Name | Age |\n+:=====+====:+\n| Alice| 30  |\n+------+-----+',
    });
    const result = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(result).toContain('<th align="left">');
    expect(result).toContain('<td align="right">');
    expect(result).toContain('Alice');
  });

  it('passes through an embedded HTML table', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<table><tr><th>X</th><th>Y</th></tr><tr><td>1</td><td>2</td></tr></table>',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('</table>');
    expect(result).toContain('<th>X</th>');
    expect(result).toContain('<td>1</td>');
  });

  it('preserves table directives before a pipe table in .md', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<!-- table-font-size: 10 -->\n<!-- table-orientation: landscape -->\n\n| A | B |\n|---|---|\n| 1 | 2 |',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('table-font-size: 10');
    expect(result).toContain('table-orientation: landscape');
    expect(result).toContain('<table');
    expect(result).toContain('<th>');
  });

  it('preserves table directives before a grid table in .md', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<!-- table-font: Arial -->\n\n+---+---+\n| a | b |\n+===+===+\n| 1 | 2 |\n+---+---+',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('table-font: Arial');
    expect(result).toContain('<table');
  });

  it('discards non-table content from .md embeds', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '# Heading\n\nSome paragraph text.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nMore text after.',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).not.toContain('Heading');
    expect(result).not.toContain('paragraph');
    expect(result).not.toContain('More text');
  });

  it('discards directives not followed by a table', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<!-- table-font-size: 9 -->\n\nJust a paragraph, no table.\n\n| A | B |\n|---|---|\n| 1 | 2 |',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    // The directive before the paragraph should be discarded
    // Only the pipe table should survive
    expect(result).toContain('<table');
    expect(result).not.toContain('table-font-size');
    expect(result).not.toContain('paragraph');
  });

  it('handles multiple tables in a single .md embed', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '| A | B |\n|---|---|\n| 1 | 2 |\n\n| C | D |\n|---|---|\n| 3 | 4 |',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    // Both tables should be present as HTML
    const tableCount = (result.match(/<table/g) || []).length;
    expect(tableCount).toBe(2);
  });

  it('handles a grid table with multiline cells in .md', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '+--------+--------+\n| Header | Header |\n+========+========+\n| line1  | x      |\n| line2  |        |\n+--------+--------+',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('line1');
    expect(result).toContain('line2');
    // Multiline cell content should have <br>
    expect(result).toContain('<br>');
  });

  it('keeps an HTML table with blank lines in one block, which ends a list in it', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '<table>\n<tr><td>\n\n1. one\n \t\n</td><td>b</td></tr>\n\n</table>\n\n<TABLE><tr><td>c</td></tr>\n\n</TABLE>\n',
    });
    expect(preprocessEmbeds('a\n\n<!-- embed: table.md tables-only=true -->\n\n   b\n', resolver, '/doc/file.md')).toBe(
      'a\n\n<table data-embed-idx="0">\n<tr><td>&#10;&#10;1. one&#10; \t&#10;</td><td>b</td></tr>\n</table>\n\n<TABLE data-embed-idx="0"><tr><td>c</td></tr>\n</TABLE>\n\n   b\n');
  });

  it.each([
    ['a grid table\'s cell with line ends as references', '+-------------------+\n| a&#10;&#10;- one  |\n+-------------------+\n', '<table data-embed-idx="0"><tbody><tr><td>a&#10;&#10;- one</td></tr></tbody></table>'],
    ['a pipe table\'s', '| a |\n| - |\n| b&#13;&NewLine;&NewLine;1. c |\n', '<table data-embed-idx="0">\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>b&#10;&#10;1. c</td>\n</tr>\n</tbody>\n</table>'],
    ['an HTML table whose second line reads as a pipe table\'s delimiter row', '<table><tr><td>a | b\n--- | ---\n\n---\n- c</td></tr></table>\n', '<table data-embed-idx="0"><tr><td>a | b\n--- | ---&#10;&#10;---\n- c</td></tr></table>'],
    ['one whose tag its first line ends in then', '<table><tr><td>a | b\n--- | ---\n- c</td></tr></table>\n', '<table data-embed-idx="0"\n><tr><td>a | b\n--- | ---\n- c</td></tr></table>'],
  ])('keeps %s in one block', (_what, file, table) => {
    expect(preprocessEmbeds('- a\n\n<!-- embed: table.md tables-only=true -->\n\n   b\n', makeTestResolver({ '/doc/table.md': file }), '/doc/file.md')).toBe('- a\n\n' + table + '\n\n   b\n');
  });

  it('writes the marks of CriticMarkup and math in a table as references', () => {
    const resolver = makeTestResolver({ '/doc/t.csv': 'a\n$5 {++b++} \\end{align}\uE000\n', '/doc/t.md': '<table title="{>>"><tr><td title="~>">$x$</td></tr></table>\n' });
    expect(preprocessEmbeds('<!-- embed: t.csv -->\n\n<!-- embed: t.md tables-only=true -->\n\n<!-- embed: x$.csv -->\n', resolver, '/doc/file.md')).toBe(
      '<table data-embed-idx="0"><thead><tr><th>a</th></tr></thead><tbody><tr><td>&#00036;5 &#000123;++b++&#000125; &#00092;end&#000123;align&#000125;&#00057344;</td></tr></tbody></table>\n\n'
      + '<table data-embed-idx="1" title="&#000123;>>"><tr><td title="&#000126;>">&#00036;x&#00036;</td></tr></table>\n\n<p><strong>Error: could not embed x$.csv \u2014 file not found</strong></p>\n');
  });

  it('keeps the marks of a comment in a table\'s cell in the comment', () => {
    const comment = '<!-- cost $5 {x} a\\b ~> &#36; -->', resolver = makeTestResolver({ '/doc/t.md': '<table><tr><td>a ' + comment + '</td></tr></table>\n' });
    const table = preprocessEmbeds('<!-- embed: t.md tables-only=true -->\n', resolver, '/doc/file.md');
    expect(table).not.toMatch(/[$\\{}]|~>/);
    expect(extractHtmlTables(table)[0].rows[0].cells[0].runs.find(run => run.type === 'html_comment')?.text).toBe(comment);
    // A table of the paper's own holds none of the references that writes
    const own = '<!-- &#00036; &#0000; -->';
    expect(extractHtmlTables('<table><tr><td>a ' + own + '</td></tr></table>')[0].rows[0].cells[0].runs.find(run => run.type === 'html_comment')?.text).toBe(own);
  });

  it('writes a number format\'s line ends as references', () => {
    const cell = { text: '1', runs: [{ type: 'text' as const, text: '1' }], source: { kind: 'number' as const, sourceFormat: '0.0\n\r\n"- x"' } };
    expect(renderHtmlTable({ rows: [{ header: false, cells: [cell] }] } as unknown as Parameters<typeof renderHtmlTable>[0])).toContain('data-mm-format="0.0&#10;&#13;&#10;&quot;- x&quot;"');
  });

  it('returns empty for .md with no tables', () => {
    const resolver = makeTestResolver({
      '/doc/notatble.md': '# Just a heading\n\nSome text.\n',
    });
    const input = 'Before\n<!-- embed: notatble.md tables-only=true -->\nAfter';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    // No table content, so the embed produces nothing meaningful
    expect(result).not.toContain('<table');
    expect(result).toContain('Before');
    expect(result).toContain('After');
  });

  it('tags pipe table .md embeds with data-embed-idx', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '| A | B |\n|---|---|\n| 1 | 2 |',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('data-embed-idx="0"');
  });

  it('tags grid table .md embeds with data-embed-idx', () => {
    const resolver = makeTestResolver({
      '/doc/table.md': '+---+---+\n| a | b |\n+===+===+\n| 1 | 2 |\n+---+---+',
    });
    const input = '<!-- embed: table.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('data-embed-idx="0"');
  });

  it('assigns sequential data-embed-idx across mixed embed types', () => {
    const resolver = makeTestResolver({
      '/doc/a.csv': 'x,y\n1,2',
      '/doc/b.md': '| A | B |\n|---|---|\n| 3 | 4 |',
      '/doc/c.md': '+---+---+\n| p | q |\n+===+===+\n| 5 | 6 |\n+---+---+',
    });
    const input = '<!-- embed: a.csv -->\n\n<!-- embed: b.md tables-only=true -->\n\n<!-- embed: c.md tables-only=true -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('data-embed-idx="0"');
    expect(result).toContain('data-embed-idx="1"');
    expect(result).toContain('data-embed-idx="2"');
  });
});

describe('preprocessEmbeds — code fences in HTML blocks and list items', () => {
  // A fence's line in an HTML block opens no code block, nor does one in a
  // list item past the item's end, as markdown-it reads them. Export read
  // it as opening one that no line closed, so it read no directive, or no
  // table in an embedded file, after it
  const fences: Array<[string, string]> = [
    ['in an HTML block', '<div>\n```\n</div>\n\n'],
    ['in an HTML block, of tildes', '<div>\n~~~\n</div>\n\n'],
    ['in a list item', '- i\n\n  ```\n  x\n\n'],
  ];

  it.each(fences)('embeds a file after a code fence %s', (_name, before) => {
    const resolver = makeTestResolver({ '/doc/data.csv': 'A\n1' });
    const result = preprocessEmbeds(before + '<!-- embed: data.csv -->\n', resolver, '/doc/file.md');
    expect(result).toContain('<table');
    expect(result).not.toContain('<!-- embed:');
  });

  it.each(fences)('embeds a table of a Markdown file after a code fence %s', (_name, before) => {
    const resolver = makeTestResolver({ '/doc/table.md': before + '| A |\n|---|\n| 1 |\n' });
    expect(preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md')).toContain('<table');
  });

  it.each([
    ['a fenced example in a <pre>', '<pre>\n```\n<!-- embed: data.csv -->\n```\n</pre>'],
    ['a <pre>', '<pre>\n<!-- embed: data.csv -->\n</pre>'],
    ['a <div>', '<div>\n<!-- embed: data.csv -->\n</div>'],
    ['a <script>', '<script>\n<!-- embed: data.csv -->\n</script>'],
    ['a comment', '<!--\n<!-- embed: data.csv -->'],
  ])('embeds no directive in %s, which export writes as text, but one after it', (_name, block) => {
    // A fence in the block opens no code block, as markdown-it reads it, and
    // export reads no directive in a block it writes as text
    const resolver = makeTestResolver({ '/doc/data.csv': 'A\n1' });
    const result = preprocessEmbeds(block + '\n\n<!-- embed: data.csv -->\n', resolver, '/doc/file.md');
    expect(result).toStartWith(block + '\n\n<table');
    expect(result.match(/<table/g)).toHaveLength(1);
  });

  it('embeds a directive after a comment of its own, and a table in an embedded file after a <pre>, but none in it', () => {
    const resolver = makeTestResolver({ '/doc/data.csv': 'A\n1', '/doc/table.md': '<pre>\n| A |\n|---|\n| 1 |\n</pre>\n\n| B |\n|---|\n| 2 |\n' });
    expect(preprocessEmbeds('<!-- a -->\n<!-- embed: data.csv -->\n', resolver, '/doc/file.md')).toContain('<table');
    const table = preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md');
    expect(table).toContain('B');
    expect(table).not.toContain('A');
  });

  it('embeds no directive or table in a code block', () => {
    const resolver = makeTestResolver({ '/doc/data.csv': 'A\n1', '/doc/table.md': '```\n| A |\n|---|\n| 1 |\n```\n\n    | B |\n    |---|\n    | 2 |\n' });
    const input = '```\n<!-- embed: data.csv -->\n```\n\n    <!-- embed: data.csv -->\n';
    expect(preprocessEmbeds(input, resolver, '/doc/file.md')).toBe(input);
    expect(preprocessEmbeds('<!-- embed: table.md tables-only=true -->', resolver, '/doc/file.md')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// preprocessEmbedsTracked — startIdx offset
// ---------------------------------------------------------------------------

describe('preprocessEmbedsTracked — startIdx offset', () => {
  it('assigns data-embed-idx starting from startIdx', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'Name,Age\nAlice,30',
    });
    const input = '<!-- embed: data.csv -->';
    const result = preprocessEmbedsTracked(input, resolver, '/doc/file.md', 3);

    expect(result.output).toContain('data-embed-idx="3"');
    expect(result.output).not.toContain('data-embed-idx="0"');
    expect(result.embedDirectives).toEqual(['<!-- embed: data.csv -->']);
  });

  it('defaults startIdx to 0', () => {
    const resolver = makeTestResolver({
      '/doc/data.csv': 'A\n1',
    });
    const input = '<!-- embed: data.csv -->';
    const result = preprocessEmbedsTracked(input, resolver, '/doc/file.md');

    expect(result.output).toContain('data-embed-idx="0"');
  });
});

// ---------------------------------------------------------------------------
// .dta embeds
// ---------------------------------------------------------------------------

describe('preprocessEmbeds — .dta embeds', () => {
  const dtaFixture = new Uint8Array(
    readFileSync(join(__dirname, '..', 'test', 'fixtures', 'tables', 'embed.dta'))
  );

  it('replaces a .dta embed with an HTML table', () => {
    const resolver = makeTestResolver({
      '/doc/data.dta': dtaFixture,
    });
    const input = '# Title\n\n<!-- embed: data.dta -->\n\nMore text';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    expect(result).toContain('<table');
    expect(result).toContain('Apple');
    expect(result).toContain('Autumn');
    expect(result).not.toContain('<!-- embed:');
  });

  it('passes headers param through to parseDta', () => {
    const resolver = makeTestResolver({
      '/doc/data.dta': dtaFixture,
    });
    const input = '<!-- embed: data.dta headers=1 -->';
    const result = preprocessEmbeds(input, resolver, '/doc/file.md');

    // With headers=1, first data row becomes header
    expect(result).toContain('<th>Apple</th>');
    expect(result).not.toContain('<th>Fruit</th>');
  });
});

describe('the cells a document embeds', () => {
  // A directive is a line, so a document could repeat an embed of a file
  // at the cell limit thousands of times: 20 copies took gigabytes
  const csv = Array.from({ length: 300 }, (_, r) => Array.from({ length: 100 }, (_, c) => r + '.' + c).join(',')).join('\n') + '\n';
  const resolver: EmbedResolver = {
    readFile: () => new TextEncoder().encode(csv),
    resolveRelative: (_base, rel) => '/docs/' + rel,
  };
  const copies = (n: number) => Array.from({ length: n }, () => '<!-- embed: a.csv -->').join('\n\n') + '\n';
  const tables = (html: string) => html.match(/<table/g)?.length ?? 0;
  const refused = (html: string) => html.match(/would hold more than 200000 cells and line breaks/g)?.length ?? 0;

  it('embeds up to 200,000 cells, and none past them', () => {
    // 30,000 cells each: six fit
    const out = preprocessEmbeds(copies(20), resolver, '/docs/paper.md');
    expect([tables(out), refused(out)]).toEqual([6, 14]);
  });

  it('counts an embedded .md\'s HTML cells in any case', () => {
    const md: EmbedResolver = {
      readFile: () => new TextEncoder().encode('<table>\n<TR><TD>a</TD><Th>b</Th></TR>\n</table>\n'),
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds('<!-- embed: t.md tables-only=true -->\n\n<!-- embed: t.md tables-only=true -->\n', md, '/docs/paper.md', { cellBudget: { left: 3 } });
    expect(refused(out)).toBe(1);
  });

  it('counts the bytes a document\'s embeds read, and parses none past them', () => {
    // One cell each, but a long one: each copy would read all of it again
    const long: EmbedResolver = {
      readFile: () => new TextEncoder().encode('h\n' + 'x'.repeat(1000) + '\n'),
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds(copies(5), long, '/docs/paper.md', { cellBudget: { left: 1000, input: 2500 } });
    expect([tables(out), out.match(/embeds would read more than 128 MB/g)?.length]).toEqual([2, 3]);
  });

  it('asks for no more bytes than the document has left', () => {
    const asked: number[] = [];
    const sized: EmbedResolver = {
      readFile: (_p, maxBytes = Infinity) => {
        asked.push(maxBytes);
        const data = new TextEncoder().encode('h\n' + 'x'.repeat(1000) + '\n');
        if (data.byteLength > maxBytes) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
        return data;
      },
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds(copies(3), sized, '/docs/paper.md', { cellBudget: { left: 1000, input: 2500 } });
    expect(asked).toEqual([2500, 1497, 494]);
    expect([tables(out), out.match(/embeds would read more than 128 MB/g)?.length]).toEqual([2, 1]);
  });

  it('counts a file\'s bytes where it gives no table', () => {
    // A refused cell charged nothing, so each copy split it again
    const breaks: EmbedResolver = {
      readFile: () => new TextEncoder().encode('h\n"' + 'a\n'.repeat(100_001) + '"\n'),
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds(copies(3), breaks, '/docs/paper.md', { cellBudget: { left: 1000, input: 300_000 } });
    expect(out.match(/too many line breaks/g)?.length).toBe(1);
    expect(out.match(/embeds would read more than 128 MB/g)?.length).toBe(2);
  });

  it('reads each workbook once for successive ranges and refreshes both on the next render', () => {
    const book = (label: string) => {
      const wb = XLSX.utils.book_new();
      for (const name of ['East', 'West']) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[label + name], ['total']]), name);
      }
      wb.Workbook = { Names: wb.SheetNames.map((name, Sheet) => ({ Name: 'Region', Sheet, Ref: name + '!A1' })) };
      return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    };
    const data = new Map<string, Uint8Array>();
    let reads = 0;
    const resolver: EmbedResolver = {
      resolveRelative: (_base, rel) => '/docs/' + rel,
      readFile: path => { reads++; return data.get(path)!; },
    };
    const source = Array.from({ length: 64 }, (_, i) => [
      '<!-- embed: a.xlsx sheet=' + (i % 2 ? 'West' : 'East') + ' range=Region -->',
      '<!-- embed: b.xlsx sheet=2 range=A1:A2 headers=0 -->',
    ]).flat().join('\n\n');
    for (const version of ['old', 'new']) {
      reads = 0;
      for (const name of ['a', 'b']) data.set('/docs/' + name + '.xlsx', book(version + name));
      const out = preprocessEmbeds(source, resolver, '/docs/paper.md');
      expect(tables(out)).toBe(128);
      expect(out.split(version + 'aEast')).toHaveLength(33);
      expect(out.split(version + 'aWest')).toHaveLength(33);
      expect(out.split(version + 'bWest')).toHaveLength(65);
      expect(out.split('total')).toHaveLength(65);
      expect(reads).toBe(2);
    }
  });

  describe('of workbooks', () => {
    const range = (name: string, k = 1) => '<!-- embed: ' + name + ' range=A' + k + ':A' + k + ' headers=0 -->';
    const encode = (made: XLSX.WorkBook) => new Uint8Array(XLSX.write(made, { type: 'array', bookType: 'xlsx', compression: true }));
    const small = () => {
      const made = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet(Array.from({ length: 20 }, (_, r) => ['cell ' + r])), 'S');
      return encode(made);
    };
    // A small file that inflates to more than `megabytes`
    const padded = async (megabytes: number) => {
      const zip = await JSZip.loadAsync(small());
      zip.file('xl/media/pad.bin', new Uint8Array(megabytes * 2 ** 20));
      return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    };
    /** Which of `directives` show a table, as t, or run out of bytes to read, as -.
     *  Each name's bytes are its own, as they'd be from a disk. */
    const shown = (directives: string[], book: Uint8Array, input?: number) => {
      const files = new Map<string, Uint8Array>();
      const xlsx: EmbedResolver = {
        readFile: path => files.get(path) ?? files.set(path, book.slice()).get(path)!,
        resolveRelative: (_base, rel) => '/docs/' + rel,
      };
      const render = () => preprocessEmbeds(directives.join('\n\n'), xlsx, '/docs/paper.md', { cellBudget: { left: 200_000, input } });
      const out = render();
      // And the next time, from the tables kept
      expect(render()).toBe(out);
      return (out.match(/<table|would read more than 128 MB/g) ?? []).map(found => found === '<table' ? 't' : '-').join('');
    };

    it('counts one once, however many ranges of it', async () => {
      // 40 MB, of which a paper can read three
      expect(shown(Array.from({ length: 10 }, (_, k) => range('a.xlsx', k + 1)), await padded(40))).toBe('tttttttttt');
    });

    it('counts each of many files, and a file by another path', async () => {
      expect(shown(['a', 'b', './a', 'c', 'a'].map(name => range(name + '.xlsx')), await padded(40))).toBe('ttt--');
    });

    it('counts one again that\'s read again', async () => {
      // As it's too large to keep, or others took its place: too many, or too large
      expect(shown([range('a.xlsx'), range('a.xlsx', 2)], await padded(70))).toBe('t-');
      const book = small(), size = checkZipWithinBudgetSync(book, 2 ** 20);
      const names = Array.from({ length: 9 }, (_, k) => k + '.xlsx');
      const twice = (n: number) => [...names.slice(0, n), names[0]].map((name, k) => range(name, k + 1));
      expect(shown(twice(8), book, 8 * size + 2000)).toBe('t'.repeat(9));
      expect(shown(twice(9), book, 9 * size + 2000)).toBe('t'.repeat(9) + '-');
      expect(shown(['a', 'b', 'a'].map((name, k) => range(name + '.xlsx', k + 1)), await padded(40), 100 * 2 ** 20)).toBe('tt-');
    });

    it('counts what a range takes, so many of one workbook can\'t take long', () => {
      const made = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: 2000 }, (_, r) => ['x'.repeat(50) + r]));
      // Each a cell shown, of 1000 looked at
      sheet['!merges'] = [XLSX.utils.decode_range('A1:A1000')];
      XLSX.utils.book_append_sheet(made, sheet, 'S');
      const book = encode(made), size = checkZipWithinBudgetSync(book, 2 ** 20);
      expect(size).toBeGreaterThan(32_000);
      expect(shown(Array.from({ length: 6 }, (_, k) => '<!-- embed: a.xlsx range=A1:A' + (1000 - k) + ' -->'), book, size + 3 * 31_000)).toBe('tttt--');
    });

    it('charges the same whether or not its tables were kept', () => {
      const book = small(), size = checkZipWithinBudgetSync(book, 2 ** 20);
      fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 10 }), fc.integer({ min: 1, max: 25 }), fc.constantFrom('', ' sheet=None')), { maxLength: 40 }), fc.integer({ min: 0, max: 14 * size }), (embeds, input) => {
        // Bytes of each file that an earlier paper showed some of
        const files = new Map<string, Uint8Array>();
        const xlsx: EmbedResolver = { readFile: path => files.get(path) ?? files.set(path, book.slice()).get(path)!, resolveRelative: (_base, rel) => '/docs/' + rel };
        const directives = embeds.map(([name, k, sheet]) => range(name + '.xlsx', k).replace(' headers', sheet + ' headers'));
        const render = (some: string[], cellBudget?: { left: number; input: number }) => preprocessEmbeds(some.join('\n\n'), xlsx, '/docs/paper.md', { cellBudget });
        const fresh = { left: 1000, input }, kept = { left: 1000, input };
        const first = render(directives, fresh);
        files.clear();
        render(directives.filter((_, k) => k % 3).reverse());
        expect(render(directives, kept)).toBe(first);
        expect(kept).toEqual(fresh);
      }), { numRuns: 60 });
    });

    it('reads a sheet once that can\'t be read', async () => {
      const made = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['a']]), 'S');
      const workbooks = await import('./xlsx-workbook'), { openXlsx } = await import('./xlsx-parser');
      const { openWorkbook } = workbooks;
      let reads = 0;
      const open = spyOn(workbooks, 'openWorkbook').mockImplementation((...given) => {
        const book = openWorkbook(...given)!;
        book.sheets[0].cells = () => { reads++; throw new Error('broken'); };
        return book;
      });
      try {
        const table = openXlsx(encode(made));
        for (const cells of ['A1:A1', 'A1:B2']) expect(() => table({ range: cells })).toThrow('broken');
        expect(reads).toBe(1);
      } finally {
        open.mockRestore();
      }
    });
  });

  it('refuses a cell of more line breaks than the cell limit, before splitting it', () => {
    // Each line break is two runs: one quoted cell of 32 MB of them took 4.5 GB
    const breaks: EmbedResolver = {
      readFile: () => new TextEncoder().encode('h\n"' + 'a\n'.repeat(100_001) + '"\n'),
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds('<!-- embed: a.csv -->\n', breaks, '/docs/paper.md');
    expect(out).toContain('too many line breaks to embed');
    expect(tables(out)).toBe(0);
  });

  it('counts the line breaks in a document\'s embeds with its cells', () => {
    const breaks: EmbedResolver = {
      readFile: () => new TextEncoder().encode('h\n"' + 'a\n'.repeat(60_000) + '"\n'),
      resolveRelative: (_base, rel) => '/docs/' + rel,
    };
    const out = preprocessEmbeds(copies(5).replace(/a\.csv/g, 'b.csv'), breaks, '/docs/paper.md');
    expect([tables(out), refused(out)]).toEqual([3, 2]);
  });

  it('counts the body\'s and the notes\' embeds alike in export', async () => {
    const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
    const markdown = copies(4) + '\nNote[^1].\n\n[^1]: Text.\n\n    ' + copies(4).trim().split('\n\n').join('\n\n    ') + '\n';
    const { docx } = await convertMdToDocx(markdown, { embedResolver: resolver, documentPath: '/docs/paper.md' });
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = (await zip.file('word/document.xml')!.async('string')) + (await zip.file('word/footnotes.xml')?.async('string') ?? '');
    expect(xml.match(/would hold more than 200000 cells and line breaks/g)?.length).toBe(2);
  }, 60000);
});

describe('the text a document embeds', () => {
  // A workbook stores a string once and names it from each cell, so a small
  // file within the cell limit could write gigabytes
  const shared = (cells: number, length: number) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: cells }, () => ['x'.repeat(length)])), 'S');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true, bookSST: true }));
  };
  const tables = (html: string) => html.match(/<table/g)?.length ?? 0;
  const refused = (html: string) => html.match(/embeds would write more than 64 million characters/g)?.length ?? 0;

  it.each(['md', 'csv', 'tsv', 'xlsx', 'dta'] as const)('keeps only input charges for a .%s embed rejected by the cell limit', async ext => {
    const { writeDta } = await import('@jbearak/dta-parser');
    const files = {
      md: '| Key |\n| --- |\n| [src] |\n\n[src]: https://example.org/a',
      csv: 'a,b',
      tsv: 'a\tb',
      xlsx: shared(2, 5),
      dta: writeDta({ variables: [{ name: 'region', type: 'str5', values: ['East'] }] }),
    };
    const last = 'z'.repeat(64);
    const resolver = makeTestResolver({
      '/doc/first.csv': 'ok',
      ['/doc/large.' + ext]: files[ext],
      '/doc/last.csv': last,
    });
    const doc = '<!-- embed: first.csv -->\n\n<!-- embed: large.' + ext + (ext === 'md' ? ' tables-only=true' : '') + ' -->\n\n<!-- embed: last.csv -->';
    const cellBudget = { left: 2, text: 66, input: 100_000 };
    const out = preprocessEmbeds(doc, resolver, '/doc/paper.md', { cellBudget });
    expect(out).toContain('cells and line breaks');
    expect(out).toContain(last);
    expect(cellBudget.left).toBe(0);
    expect(cellBudget.text).toBe(0);
    expect(cellBudget.input).toBeLessThan(100_000 - 66);
  });

  it('refuses a workbook whose shared string fills more than 64 million characters', () => {
    // 2,100 cells of one 32,000-character string: 67 million
    const book = shared(2100, 32_000);
    expect(book.byteLength).toBeLessThan(1_048_576);
    const xlsx: EmbedResolver = { readFile: () => book, resolveRelative: (_base, rel) => '/docs/' + rel };
    const out = preprocessEmbeds('<!-- embed: a.xlsx headers=0 -->\n', xlsx, '/docs/paper.md');
    expect([tables(out), refused(out)]).toEqual([0, 1]);
    expect(out.length).toBeLessThan(1000);
  });

  it('counts the text of all of a document\'s embeds, and charges none refused', () => {
    // 60,000 characters each: one fits, the next doesn't, a smaller one does
    const book = shared(60, 1000);
    const small = shared(2, 1000);
    const xlsx: EmbedResolver = { readFile: (p) => (p.endsWith('small.xlsx') ? small : book), resolveRelative: (_base, rel) => '/docs/' + rel };
    const doc = '<!-- embed: a.xlsx headers=0 -->\n\n<!-- embed: a.xlsx headers=0 -->\n\n<!-- embed: small.xlsx headers=0 -->\n';
    const budget = { left: 1000, text: 100_000 };
    const out = preprocessEmbeds(doc, xlsx, '/docs/paper.md', { cellBudget: budget });
    expect([tables(out), refused(out)]).toEqual([2, 1]);
    // Each cell's text and its format, General
    expect(budget.text).toBe(100_000 - 62 * (1000 + 'General'.length));
  });

  it('counts a delimited file\'s text too', () => {
    const csv: EmbedResolver = { readFile: () => new TextEncoder().encode('h\n' + 'y'.repeat(500) + '\n'), resolveRelative: (_base, rel) => '/docs/' + rel };
    const out = preprocessEmbeds('<!-- embed: a.csv -->\n\n<!-- embed: a.csv -->\n', csv, '/docs/paper.md', { cellBudget: { left: 1000, text: 800 } });
    expect([tables(out), refused(out)]).toEqual([1, 1]);
  });
});

describe('an embed on another machine', () => {
  it('keeps a mapped drive when native realpath spells it as a network share on Windows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'embed-drive-'));
    const section = join(dir, 'part.md');
    const missing = join(dir, 'missing.md');
    writeFileSync(section, 'Section text.');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const native = realpathSync.native;
    const local = realpathSync(section);
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      Object.defineProperty(realpathSync, 'native', { value: (file: string) =>
        file === section || file === missing ? '\\\\server\\team\\part.md' : native(file) });
      const resolver: EmbedResolver = {
        resolveRelative: () => section,
        readFile(file, _limit, target) {
          expect(target).toBe(local);
          return readFileSync(file);
        },
      };
      const source = '<!-- include: part.md -->';
      expect(preprocessEmbeds(source, resolver, join(dir, 'paper.md'))).toBe('Section text.');
      // If the second lookup fails, the network path still needs checking.
      resolver.resolveRelative = () => missing;
      expect(preprocessEmbeds(source, resolver, join(dir, 'paper.md'))).toContain('it is on another machine');
    } finally {
      Object.defineProperty(realpathSync, 'native', { value: native });
      Object.defineProperty(process, 'platform', platform);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // On Windows a read of \\host\share\... connects to that host, which
  // can ask for the user's credentials
  it('is not read on Windows, but one on the document\'s own share is', () => {
    const read: string[] = [];
    const resolver: EmbedResolver = {
      readFile: (p) => { read.push(p); return new TextEncoder().encode('a,b\n1,2\n'); },
      resolveRelative: (_base, rel) => rel,
    };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const out = preprocessEmbeds('<!-- embed: \\\\evil\\s\\a.csv -->\n\n<!-- embed: \\\\team\\docs\\b.csv -->\n', resolver, '\\\\team\\docs\\paper.md');
      expect(out).toContain('could not embed \\\\evil\\s\\a.csv \u2014 it is on another machine');
      expect(read).toEqual(['\\\\team\\docs\\b.csv']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe.skipIf(process.platform === 'win32')('an embed through a symlink', () => {
  // A folder a document comes in can hold data.csv linking to a key or a
  // credentials file, whose text reads as a table of one column
  const resolver: EmbedResolver = {
    readFile: (p) => { try { return new Uint8Array(readFileSync(p)); } catch { return null; } },
    resolveRelative: (base, rel) => join(base, '..', rel),
  };

  it('embeds a link to a file of its format, and refuses one to a file of another', () => {
    const dir = mkdtempSync(join(tmpdir(), 'embed-link-'));
    try {
      writeFileSync(join(dir, 'secret'), 'TOKEN=abc123\n');
      writeFileSync(join(dir, 'real.CSV'), 'h\nvalue\n');
      symlinkSync(join(dir, 'secret'), join(dir, 'data.csv'));
      symlinkSync(join(dir, 'real.CSV'), join(dir, 'ok.csv'));
      symlinkSync(join(dir, 'gone.csv'), join(dir, 'dangling.csv'));
      const doc = join(dir, 'paper.md');
      const refused = preprocessEmbeds('<!-- embed: data.csv -->\n', resolver, doc);
      expect(refused).toContain('could not embed data.csv \u2014 it links to a file that isn\u2019t .csv');
      expect(refused).not.toContain('abc123');
      expect(preprocessEmbeds('<!-- embed: ok.csv -->\n', resolver, doc)).toContain('<td>value</td>');
      expect(preprocessEmbeds('<!-- embed: dangling.csv -->\n', resolver, doc)).toContain('file not found');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('worksheet selectors', () => {
  it('keeps an apostrophe in a bare worksheet name when another sheet lacks it', () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Wrong']]), 'OBrien');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Right']]), "O'Brien");
    const resolver = makeTestResolver({ '/dir/a.xlsx': XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) });
    const output = preprocessEmbeds("<!-- embed: a.xlsx sheet=O'Brien -->", resolver, '/dir/paper.md');
    expect(output).toContain('Right');
    expect(output).not.toContain('Wrong');
  });

  it('reads options separated by tabs after a quoted path', () => {
    expect(parseEmbedDirective('<!-- embed: "a.xlsx"\tsheet=OBrien\trange=B2:B2\theaders=0 -->'))
      .toEqual({ path: 'a.xlsx', sheet: 'OBrien', range: 'B2:B2', headers: 0 });
  });
});

it('keeps indentation, repeated spaces and tabs in embedded data, including after line breaks', async () => {
  const { writeDta } = await import('@jbearak/dta-parser');
  const { convertMdToOlderDocx: convertMdToDocx } = await import('../test/paper');
  const JSZip = (await import('jszip')).default;
  const text = '  East  branch \n South\tA & B ';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Group'], [text]]), 'Data');
  const embedResolver = makeTestResolver({
    '/doc/data.csv': 'Group\n"' + text + '"',
    '/doc/data.tsv': 'Group\n"' + text + '"',
    '/doc/data.xlsx': new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })),
    '/doc/data.dta': writeDta({ variables: [{ name: 'Group', type: 'strL', values: [text] }] }),
  });
  const documentPath = '/doc/file.md';
  const markdown = 'Before\n\n' + ['csv', 'tsv', 'xlsx', 'dta'].map(ext => '<!-- embed: data.' + ext + ' -->').join('\n\n');
  const { docx } = await convertMdToDocx(markdown, { embedResolver, documentPath });
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  for (const part of ['>  East  branch </w:t>', '> South</w:t>', '<w:tab/>', '>A &amp; B </w:t>']) {
    expect(xml.split(part)).toHaveLength(5);
  }
  expect(preprocessEmbeds(markdown, embedResolver, documentPath).match(/white-space: pre-wrap/g)).toHaveLength(4);
  zip.file('word/document.xml', xml.replace('Before', 'Edited'));
  const { convertDocx } = await import('./converter');
  const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(back.markdown.trim()).toBe(markdown.replace('Before', 'Edited'));
});

describe('a table shown again', () => {
  // The preview renders the paper at each pause in typing, and read and
  // formatted each table again, inflating each workbook, though none changed
  const workbook = (rows: unknown[][], sheet = 'Data') => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
    return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
  };
  const encode = (text: string) => new TextEncoder().encode(text);
  const { writeDta } = require('@jbearak/dta-parser') as typeof import('@jbearak/dta-parser');
  /** The resolver of `files`, whose arrays it gives again, and how often it's read */
  const reader = (files: Record<string, Uint8Array>) => {
    const asked = { reads: 0 };
    const resolver: EmbedResolver = {
      resolveRelative: (_base, rel) => '/docs/' + rel,
      readFile: path => { asked.reads++; return files[path.slice('/docs/'.length)] ?? null; },
    };
    return { asked, resolver };
  };
  const formats = {
    'a.csv': () => encode('h,n\nEast,1\n'),
    'a.tsv': () => encode('h\tn\nEast\t1\n'),
    'a.md': () => encode('| h | n |\n|---|---|\n| East | [k] |\n\n[k]: https://example.org/\n'),
    'a.xlsx': () => workbook([['h', 'n'], ['East', 1]]),
    'a.dta': () => writeDta({ variables: [{ name: 'region', type: 'str5', values: ['East'] }] }),
  };
  const embed = (name: string, options = '') => '<!-- embed: ' + name + (name.endsWith('.md') ? ' tables-only=true' : '') + options + ' -->';

  it.each(Object.keys(formats) as (keyof typeof formats)[])('is not read again from the same bytes of %s, and is charged the same', name => {
    const data = formats[name]();
    const { resolver } = reader({ [name]: data });
    const render = () => {
      const cellBudget = { left: 1000, input: 1_000_000, text: 10_000 };
      return { ...preprocessEmbedsTracked(embed(name) + '\n\n' + embed(name), resolver, '/docs/paper.md', 0, { cellBudget }), cellBudget };
    };
    const first = render();
    expect(first.output.split('East')).toHaveLength(3);
    // Which no reader could read a table from
    data.fill(0);
    expect(render()).toEqual(first);
    // A changed file's bytes are another array
    expect(preprocessEmbeds(embed(name), reader({ [name]: new Uint8Array(data) }).resolver, '/docs/paper.md')).not.toContain('East');
  });

  it.each(Object.keys(formats) as (keyof typeof formats)[])('is refused where the document has less left than %s took', name => {
    const { resolver } = reader({ [name]: formats[name]() });
    const all = { left: 1000, input: 1_000_000, text: 10_000 };
    preprocessEmbeds(embed(name), resolver, '/docs/paper.md', { cellBudget: all });
    const took = { input: 1_000_000 - all.input, text: 10_000 - all.text };
    const refused = (cellBudget: { left: number; input: number; text: number }) => /would (?:read|write|hold) more than/.exec(preprocessEmbeds(embed(name), resolver, '/docs/paper.md', { cellBudget }))?.[0];
    expect(refused({ left: 1000, ...took })).toBeUndefined();
    expect(refused({ left: 1000, input: took.input - 1, text: took.text })).toBe('would read more than');
    expect(refused({ left: 1000, input: took.input, text: took.text - 1 })).toBe('would write more than');
    expect(refused({ left: 1, ...took })).toBe('would hold more than');
  });

  it('is charged the same of an .rds file, whose own bytes are charged once', () => {
    const { resolver } = reader({ 'a.rds': new Uint8Array(readFileSync(join(import.meta.dir, '../test/fixtures/rds/by.rds'))) });
    const render = () => {
      const cellBudget = { left: 1000, input: 1_000_000, text: 10_000 };
      return { output: preprocessEmbeds(embed('a.rds', ' sheet=1') + '\n\n' + embed('a.rds', ' sheet=2'), resolver, '/docs/paper.md', { cellBudget }), cellBudget };
    };
    const first = render();
    expect(first.output.split('<table')).toHaveLength(3);
    expect(first.cellBudget.input).toBeLessThan(1_000_000);
    expect(render()).toEqual(first);
  });

  it('counts a range\'s formatting too, so many of a workbook in long formatted text stop as soon as its reads would', async () => {
    // Each cell shows a string of 400 letters, in bold and italic in turn
    const runs = '<r><rPr><b/></rPr><t>A</t></r><r><rPr><i/></rPr><t>B</t></r>'.repeat(200);
    const zip = await JSZip.loadAsync(XLSX.write({ SheetNames: ['Data'], Sheets: { Data: XLSX.utils.aoa_to_sheet(Array.from({ length: 200 }, () => ['shared'])) } }, { type: 'buffer', bookType: 'xlsx', bookSST: true }));
    zip.file('xl/sharedStrings.xml', (await zip.file('xl/sharedStrings.xml')!.async('string')).replace('<t>shared</t>', runs));
    const table = openXlsx(await zip.generateAsync({ type: 'uint8array' })), work = { done: 0 };
    table({}, work);
    expect(work.done).toBeGreaterThan(200 * 399 * 32);
  });

  it('opens a large workbook once for ten ranges, then not until its bytes change', async () => {
    const parser = await import('./xlsx-parser');
    const open = spyOn(parser, 'openXlsx');
    try {
      // More than the 4 MiB inflated that was once the most a pass shared
      const rows = Array.from({ length: 1200 }, (_, r) => ['row ' + r, ...Array.from({ length: 4 }, (_, c) => (r + '.' + c + ' ').repeat(200))]);
      const files = { 'big.xlsx': workbook(rows) };
      expect(checkZipWithinBudgetSync(files['big.xlsx'], 128 * 1_048_576)).toBeGreaterThan(4 * 1_048_576);
      const { asked, resolver } = reader(files);
      const range = (k: number) => '<!-- embed: big.xlsx range=A' + (k + 1) + ':A' + (k + 1) + ' headers=0 -->';
      const ten = Array.from({ length: 10 }, (_, k) => range(k)).join('\n\n');
      const first = preprocessEmbeds(ten, resolver, '/docs/paper.md');
      expect([open.mock.calls.length, asked.reads]).toEqual([1, 1]);
      expect(preprocessEmbeds('Edited.\n\n' + ten, resolver, '/docs/paper.md')).toBe('Edited.\n\n' + first);
      expect([open.mock.calls.length, asked.reads]).toEqual([1, 2]);
      // One more, of the bytes the pass read for the others
      expect(preprocessEmbeds(ten + '\n\n' + range(10), resolver, '/docs/paper.md')).toContain('row 10');
      expect([open.mock.calls.length, asked.reads]).toEqual([2, 3]);
      files['big.xlsx'] = workbook([['new']]);
      expect(preprocessEmbeds(range(0), resolver, '/docs/paper.md')).toContain('new');
      expect(open).toHaveBeenCalledTimes(3);
    } finally {
      open.mockRestore();
    }
  });

  it('is another for each option, format and size limit that changes it', () => {
    const book = XLSX.utils.book_new();
    for (const name of ['East', 'West']) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[name + 1], [name + 2]]), name);
    const data = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
    const both = encode('a,b\tc\n');
    const { resolver } = reader({ 'b.xlsx': data, 'x.csv': both, 'x.tsv': both, 'a.dta': formats['a.dta']() });
    const show = (directive: string, maxDtaFileSize?: number) => preprocessEmbeds('<!-- embed: ' + directive + ' -->', resolver, '/docs/paper.md', { maxDtaFileSize });
    for (let again = 0; again < 2; again++) {
      expect(show('b.xlsx')).toContain('East1');
      expect(show('b.xlsx sheet=West')).toContain('West1');
      expect(show('b.xlsx range=A2:A2')).not.toContain('East1');
      expect(show('b.xlsx headers=0')).not.toContain('<th');
      expect(show('x.csv')).toContain('b\tc</th>');
      expect(show('x.tsv')).toContain('>a,b</th>');
      expect(show('a.dta')).toContain('East');
      expect(show('a.dta', 1)).toContain('exceeds maximum');
    }
  });

  it('keeps why there is none, but not for a document with less left', async () => {
    const parser = await import('./xlsx-parser');
    const open = spyOn(parser, 'openXlsx');
    try {
      const { resolver } = reader({ 'a.xlsx': workbook([['h']]), 'breaks.dta': writeDta({ variables: [{ name: 'h', type: 'strL', values: ['a\n'.repeat(100_001)] }] }) });
      const show = (directive: string, cellBudget?: { left: number; input?: number; text?: number }) => preprocessEmbeds('<!-- embed: ' + directive + ' -->', resolver, '/docs/paper.md', { cellBudget });
      const error = show('a.xlsx sheet=Dtaa');
      expect(error).toContain('Sheet &quot;Dtaa&quot; not found');
      expect(show('a.xlsx sheet=Dtaa')).toBe(error);
      expect(open).toHaveBeenCalledTimes(1);
      expect(show('a.xlsx sheet=Dtaa', { left: 1000, input: 100 })).toContain('would read more than');
      // A .dta file's text is counted before its line breaks
      expect(show('breaks.dta')).toContain('too many line breaks');
      expect(show('breaks.dta', { left: 1000, text: 10 })).toContain('would write more than');
      expect(show('breaks.dta')).toContain('too many line breaks');
    } finally {
      open.mockRestore();
    }
  });

  it('is asked for of the project each time, for the paper that shows it', () => {
    const { resolver } = reader({ 'a.csv': formats['a.csv']() });
    let allowed = true;
    const asked: string[] = [];
    resolver.project = { hint: '', has: (path, paper) => { asked.push(path + ' in ' + paper); return allowed; } };
    expect(preprocessEmbeds(embed('a.csv'), resolver, '/docs/paper.md')).toContain('East');
    allowed = false;
    expect(preprocessEmbeds(embed('a.csv'), resolver, '/other/paper.md')).toContain('it is outside the project');
    expect(asked).toEqual(['/docs/a.csv in /docs/paper.md', '/docs/a.csv in /other/paper.md']);
  });
});
