import { expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from '../test/paper';

const row = '<tr><td>a</td><td>b</td></tr>';
const merged = '<table><tr><th colspan="2">Group</th></tr>' + row + '</table>';

for (const kind of ['footnote', 'endnote']) {
  for (const nested of [false, true]) {
    test('keeps a Word ' + kind + ' in a ' + (nested ? 'nested table’s enclosing cell' : 'table with a merged header'), async () => {
      const table = nested ? '<table>' + row + '</table>' : merged;
      const mode = kind === 'endnote' ? '---\nnotes: endnotes\n---\n\n' : '';
      const { docx } = await convertMdToDocx(mode + table + '\n\nText.[^label]\n\n[^label]: Note one.\n');
      const zip = await JSZip.loadAsync(docx);
      const path = 'word/document.xml';
      const body = await zip.file(path)!.async('string');
      const mark = '<w:' + kind + 'Reference w:id="1"/>';
      const run = body.slice(body.lastIndexOf('<w:r>', body.indexOf(mark)), body.indexOf('</w:r>', body.indexOf(mark)) + 6);
      expect(run).toContain(mark);
      // Move the reference in Word. Import flattens a nested table into
      // paragraphs of the outer cell.
      const after = '<w:t>a</w:t></w:r>';
      const inside = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>inner</w:t></w:r>' + run + '</w:p></w:tc></w:tr></w:tbl><w:p/>';
      zip.file(path, body.replace(run, '').replace(after + '</w:p>', after + (nested ? '</w:p>' + inside : run + '</w:p>')));
      const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
      expect(imported.warnings).toEqual([]);
      expect(imported.markdown).toContain('<p>' + (nested ? 'inner' : 'a') + '[^label]</p>');
      const result = await convertMdToDocx(imported.markdown);
      expect(result.warnings).toEqual([]);
      const exported = await JSZip.loadAsync(result.docx);
      const xml = await exported.file(path)!.async('string');
      const cell = xml.match(/<w:tc>[\s\S]*?<\/w:tc>/g)!.find(tc => tc.includes('<w:t>a</w:t>'))!;
      expect(cell).toContain(mark);
      expect(cell).not.toContain('[^label]');
      expect(await exported.file('word/' + kind + 's.xml')!.async('string')).toContain('Note one.');
    });
  }
}

test('names the note when an embed directive replaces the cells edited in Word', async () => {
  const embedResolver = { readFile: () => new TextEncoder().encode('H\na\n'), resolveRelative: (_base: string, relative: string) => relative };
  const md = '<!-- embed: t.csv headers=1 -->\n\nText.[^label]\n\n[^label]: Note one.\n';
  const { docx } = await convertMdToDocx(md, { embedResolver, documentPath: '/doc/paper.md' });
  const zip = await JSZip.loadAsync(docx);
  const path = 'word/document.xml';
  const body = await zip.file(path)!.async('string');
  const mark = '<w:footnoteReference w:id="1"/>';
  zip.file(path, body.replace(mark, '').replace('<w:t>a</w:t>', '<w:t>a</w:t>' + mark));
  const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(imported.markdown).toContain('<!-- embed: t.csv headers=1 -->');
  expect(imported.warnings.join(' ')).toContain('[^label]');
});
