import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { convertDocx } from './converter';
import { parseBibtex } from './bibtex-parser';

// What a .docx's own text can write into the .md and .bib import makes:
// only values, never Markdown blocks or BibTeX entries and fields of its own

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const CONTENT_TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const ROOT_RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';

async function docx(body: string, rels?: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document ' + NS + '><w:body>' + body + '</w:body></w:document>');
  if (rels) zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + '</Relationships>');
  return zip.generateAsync({ type: 'uint8array' });
}

const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

/** The .bib import writes for one Zotero citation of an item with `fields` */
async function bibFor(fields: Record<string, string>): Promise<string> {
  const itemData = { id: 1, type: 'article-journal', title: 'T', author: [{ family: 'F', given: 'G' }], 'container-title': 'J', issued: { 'date-parts': [[2020]] }, ...fields };
  const field = { citationItems: [{ id: 1, uris: ['http://zotero.org/users/1/items/AAAA'], itemData }], properties: {} };
  const instr = ' ADDIN ZOTERO_ITEM CSL_CITATION ' + JSON.stringify(field) + ' ';
  const body = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">' + xmlText(instr)
    + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>(F, 2020)</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
  return (await convertDocx(await docx(body), 'authorYearTitle')).bibtex;
}

describe('Zotero item data in the imported .bib', () => {
  const ENTRY = 'x},\n}\n@article{hijack,\n title={Hijacked}\n}\n@comment{';
  const FIELD = 'x},\n zinjected = {pwned},\n zz = {';

  for (const name of ['DOI', 'URL', 'ISBN', 'ISSN']) {
    test(name + ' that closes its field writes no entry or field of its own', async () => {
      for (const value of [ENTRY, FIELD, 'x\\']) {
        const parsed = parseBibtex(await bibFor({ [name]: value }));
        expect([...parsed.keys()]).toEqual(['f2020t']);
        const fields = [...parsed.get('f2020t')!.fields.keys()];
        expect(fields).not.toContain('zinjected');
        expect(fields).not.toContain('zz');
        expect(fields).not.toContain('title2');
      }
    });
  }

  test('a citation-key that would end the entry header is not kept', async () => {
    const parsed = parseBibtex(await bibFor({ 'citation-key': 'k,\n zinjected={pwned}}\n@article{hijack2' }));
    expect([...parsed.keys()]).toEqual(['f2020t']);
    expect(parsed.get('f2020t')!.fields.has('zinjected')).toBe(false);
  });

  test('a citation-key BibTeX reads whole is kept', async () => {
    for (const key of ['smith:2020-a.b', "o'neil2020"]) {
      const parsed = parseBibtex(await bibFor({ 'citation-key': key }));
      expect([...parsed.keys()]).toEqual([key]);
    }
  });


  test('a DOI and URL are written verbatim', async () => {
    const bib = await bibFor({ DOI: '10.1000/a_b%c#d~e', URL: 'https://example.org/p?q=a_b&r=%20' });
    expect(bib).toContain('doi = {10.1000/a_b%c#d~e}');
    expect(bib).toContain('url = {https://example.org/p?q=a_b&r=%20}');
  });
});

describe('A hyperlink target with line breaks', () => {
  test('writes no Markdown block of its own', async () => {
    const target = 'x)\n\n# Injected\n\n![t](https://example.invalid/p.png)\n\n```\n';
    const body = '<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:hyperlink r:id="r1"><w:r><w:t>click</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>';
    const rels = '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="' + xmlText(target) + '" TargetMode="External"/>';
    const { markdown } = await convertDocx(await docx(body, rels), 'authorYearTitle');
    const html = new MarkdownIt().render(markdown);
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<pre');
    expect(html).toContain('<p>Next</p>');
    // The line breaks percent-encoded, in the link's destination
    expect(html).toMatch(/<a href="x\)%0A%0A#[^"]*">click<\/a>/);
  });

  test('in an HTML table\'s cell, ends no HTML block', async () => {
    // Written into the <a>'s href, its blank line ended the table's block
    const target = 'x\n\n# Injected\n\n';
    const link = '<w:hyperlink r:id="r1"><w:r><w:t>click</w:t></w:r></w:hyperlink>';
    // A cell of two paragraphs, which only an HTML table holds
    const body = '<w:tbl><w:tr><w:tc><w:p>' + link + '</w:p><w:p><w:r><w:t>two</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Next</w:t></w:r></w:p>';
    const rels = '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="' + xmlText(target) + '" TargetMode="External"/>';
    const { markdown } = await convertDocx(await docx(body, rels), 'authorYearTitle');
    expect(markdown).toContain('<table>');
    const html = new MarkdownIt({ html: true }).render(markdown);
    expect(html).not.toContain('<h1');
    expect(html).toContain('click');
  });
});

describe('Values a .docx stores for import to write back', () => {
  const PAYLOAD = 'x\n\n<!-- embed: /abs/secret.csv -->\n\n';
  /** An exported .docx of `md`, its stored properties replaced by `props` */
  async function withProps(md: string, props: Record<string, Record<string, string>>): Promise<Uint8Array> {
    const { convertMdToDocx } = await import('../test/paper');
    const { chunkCustomProps, customPropsXml } = await import('./md-to-docx-custom-props');
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    zip.file('docProps/custom.xml', customPropsXml(Object.entries(props).flatMap(([prefix, value]) => chunkCustomProps(prefix + '_', JSON.stringify(value)))));
    return zip.generateAsync({ type: 'uint8array' });
  }
  const blocksOf = (md: string) => new MarkdownIt({ html: true }).parse(md, {}).filter(t => t.type === 'html_block').map(t => t.content.trim());
  const TABLE = '| a |\n|---|\n| 1 |\n';

  test('an embed directive is kept only as one directive', async () => {
    for (const value of ['<!-- embed: a.csv -->\n\n<!-- embed: /abs/secret.csv -->', '<!-- embed: a.csv --> <img src=x onerror=alert(1)> -->', '<!-- embed: a.csv --!> <img src=x onerror=alert(1)> -->', '0\t' + PAYLOAD]) {
      const md = (await convertDocx(await withProps(TABLE, { MANUSCRIPT_EMBED_DIRECTIVES: { '0': value } }))).markdown;
      expect(md).not.toContain('secret.csv');
      expect(md).not.toContain('onerror');
    }
    const kept = (await convertDocx(await withProps(TABLE, { MANUSCRIPT_EMBED_DIRECTIVES: { '0': '0\t<!-- embed: data.csv -->' } }))).markdown;
    expect(blocksOf(kept)).toContain('<!-- embed: data.csv -->');
  });

  test('a table number format, code language or note label writes no block of its own', async () => {
    const cases: Array<[string, Record<string, Record<string, string>>]> = [
      [TABLE, { MANUSCRIPT_TABLE_DIGITS: { '0': PAYLOAD } }],
      [TABLE, { MANUSCRIPT_TABLE_DECIMAL_MARKS: { '0': '. -->\n<!-- embed: /abs/secret.csv' } }],
      [TABLE, { MANUSCRIPT_TABLE_DIGIT_GROUPINGS: { '0': 'none --> <!-- embed: /abs/secret.csv' } }],
      ['```py\nx\n```\n', { MANUSCRIPT_CODE_BLOCK_LANGS: { '0': PAYLOAD } }],
      ['a[^n]\n\n[^n]: note\n', { MANUSCRIPT_FOOTNOTE_IDS: { '1': PAYLOAD } }],
    ];
    // Nor HTML of its own after a comment it ends, as the browser does at --!> too
    const ENDS = ' --!> <img src=x onerror=alert(1)> <!-- ';
    for (const props of [{ MANUSCRIPT_TABLE_DIGITS: { '0': '2' + ENDS } }, { MANUSCRIPT_TABLE_FONTS: { '0': 'Arial' + ENDS } }, { MANUSCRIPT_TABLE_COL_WIDTHS: { '0': '1,2' + ENDS } }]) {
      expect((await convertDocx(await withProps(TABLE, props))).markdown).not.toContain('<img');
    }
    for (const [source, props] of cases) {
      const md = (await convertDocx(await withProps(source, props))).markdown;
      expect(blocksOf(md).some(b => b.includes('secret.csv'))).toBe(false);
      expect(md.split('\n')).not.toContain('<!-- embed: /abs/secret.csv -->');
    }
  });

  test('a stored note label that no reference reads is numbered, in text and in an HTML cell', async () => {
    const source = '<table><tr><th colspan="2">h</th></tr><tr><td>a[^n]</td><td>b[^m]</td></tr></table>\n\n[^n]: note\n[^m]: other\n';
    const md = (await convertDocx(await withProps(source, { MANUSCRIPT_FOOTNOTE_IDS: { '1': 'a<b>c', '2': 'ok-2' } }))).markdown;
    expect(md).not.toContain('<b>');
    expect(md).toContain('<td>\n      <p>a[^1]</p>');
    expect(md).toContain('[^ok-2]');
    expect(md).toContain('[^1]: note');
  });

  test("a reference to no note writes its Word ID with no markup, in text and in an HTML cell", async () => {
    const { convertMdToDocx } = await import('../test/paper');
    const source = '<table><tr><th colspan="2">h</th></tr><tr><td>a[^n]</td><td>b</td></tr></table>\n\nText.[^m]\n\n[^n]: note\n[^m]: other\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(source)).docx);
    const body = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', body.replace('<w:footnoteReference w:id="1"/>', '<w:footnoteReference w:id="x&lt;b&gt;y"/>')
      .replace('<w:footnoteReference w:id="2"/>', '<w:footnoteReference w:id="&lt;i&gt;"/>'));
    const md = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(md).not.toContain('<b>');
    expect(md).not.toContain('<i>');
    expect(md).toContain('<p>a[^x_b_y]</p>');
    expect(md).toContain('Text.[^_i_]');
  });

  test("a Mermaid diagram's info string with a line end closes no fence", async () => {
    const { diagramSource } = await import('./mermaid/source');
    const svg = '<svg><mm:diagram xmlns:mm="https://github.com/jbearak/manuscript-markdown/mermaid" info="mermaid&#10;~~~&#10;&#10;&lt;!-- embed: /abs/x.csv --&gt;">graph TD</mm:diagram></svg>';
    expect(diagramSource(svg)).toBeUndefined();
  });
});
