import { afterAll, describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import fc from 'fast-check';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildMarkdown, convertDocx, DEFAULT_FORMATTING, extractZoteroCitations } from './converter';
import { convertMdToDocx, hasCitations, parseMd } from './md-to-docx';
import { renderWithPlugin } from './test-helpers';
import { fastestRun, fastestRunAsync, growthOverSixteenfold, growthOverSixteenfoldAsync, GROWTH_LIMIT } from './test-timing';

// A figure is an image alone in its paragraph with a label after it, as
// ![Caption](map.png){#fig-map}. Export writes Word's caption for it, and
// import reads Word's captions back as figures (see captions.ts).

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(tmpdir(), 'figure-captions-'));
writeFileSync(join(dir, 'map.png'), PNG);
writeFileSync(join(dir, 'plain.png'), PNG);
// Where import puts a Word document's image, for its Markdown's export
mkdirSync(join(dir, 'media'));
writeFileSync(join(dir, 'media', 'image1.png'), PNG);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function exported(md: string, templateDocx?: Uint8Array) {
  const { docx, warnings } = await convertMdToDocx(md, { sourceDir: dir, ...(templateDocx ? { templateDocx } : {}) });
  const zip = await JSZip.loadAsync(docx);
  const document = await zip.file('word/document.xml')!.async('string');
  const body = document.slice(document.indexOf('<w:body>'), document.indexOf('<w:sectPr'))
    .replace(/<w:drawing>[\s\S]*?<\/w:drawing>/g, '<DRAWING/>')
    .replace(/ w14:paraId="[^"]*" w14:textId="[^"]*" w:rsidR="[^"]*" w:rsidRDefault="[^"]*"/g, '');
  const styles = await zip.file('word/styles.xml')!.async('string');
  const custom = await zip.file('docProps/custom.xml')?.async('string');
  return { docx, document, body, styles, custom, warnings };
}

const imported = async (docx: Uint8Array) => (await convertDocx(docx, 'pandoc', { imageFolder: 'media' })).markdown;

/** The paragraphs of a document body, one to a line */
const paragraphs = (body: string) => body.match(/<w:p>[\s\S]*?<\/w:p>|<w:p\/>/g) ?? [];

/** Word's caption, as Word writes it with Insert Caption, with its number's field */
function seqField(n: number, id = 'Figure', rPr = ''): string {
  const r = rPr ? '<w:rPr>' + rPr + '</w:rPr>' : '';
  return '<w:r>' + r + '<w:fldChar w:fldCharType="begin"/></w:r><w:r>' + r + '<w:instrText xml:space="preserve"> SEQ ' + id + ' \\* ARABIC </w:instrText></w:r><w:r>' + r + '<w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr>' + rPr + '<w:noProof/></w:rPr><w:t>' + n + '</w:t></w:r><w:r>' + r + '<w:fldChar w:fldCharType="end"/></w:r>';
}

interface CaptionOptions { title?: string; id?: string; sep?: string; bookmark?: string; simple?: boolean; labelRPr?: string; style?: string; after?: string }

function caption(n: number, text: string, opts: CaptionOptions = {}): string {
  const title = opts.title ?? 'Figure';
  const id = opts.id ?? 'Figure';
  const rPr = opts.labelRPr ? '<w:rPr>' + opts.labelRPr + '</w:rPr>' : '';
  const field = opts.simple
    ? '<w:fldSimple w:instr=" SEQ ' + id + ' \\* ARABIC "><w:r><w:rPr><w:noProof/></w:rPr><w:t>' + n + '</w:t></w:r></w:fldSimple>'
    : seqField(n, id, opts.labelRPr);
  const bookmarkStart = opts.bookmark ? '<w:bookmarkStart w:id="' + n + '" w:name="' + opts.bookmark + '"/>' : '';
  const bookmarkEnd = opts.bookmark ? '<w:bookmarkEnd w:id="' + n + '"/>' : '';
  const rest = text || opts.sep ? '<w:r><w:t xml:space="preserve">' + (opts.sep ?? ': ') + text + '</w:t></w:r>' : '';
  return '<w:p><w:pPr><w:pStyle w:val="' + (opts.style ?? 'Caption') + '"/></w:pPr>' + bookmarkStart
    + '<w:r>' + rPr + '<w:t xml:space="preserve">' + title + ' </w:t></w:r>' + field + bookmarkEnd + rest + (opts.after ?? '') + '</w:p>';
}

let pictureId = 0;
function picture(descr = ''): string {
  const id = ++pictureId;
  return '<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="952500" cy="952500"/><wp:docPr id="' + id + '" name="Picture ' + id + '" descr="' + descr + '"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="' + id + '" name="Picture ' + id + '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

const para = (text: string) => '<w:p><w:r><w:t xml:space="preserve">' + text + '</w:t></w:r></w:p>';

/** A run of the text and run properties given */
const run = (text: string, rPr = '') => '<w:r>' + (rPr ? '<w:rPr>' + rPr + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';

/** A caption whose text after its separator is the runs given */
const captionOf = (inner: string) => caption(1, '', { sep: ': ', after: inner });

const NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';

function stylesXml(captionStyle: string | undefined): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' + (captionStyle ?? '') + '</w:styles>';
}

const wordCaptionStyle = (id = 'Caption', color = '44546A') => '<w:style w:type="paragraph" w:styleId="' + id + '"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="35"/><w:unhideWhenUsed/><w:qFormat/><w:pPr><w:spacing w:after="200" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="' + color + '"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>';

/** A .docx as Word writes one, with the body given */
async function wordDocx(body: string, opts: { captionStyle?: string | null; footnotes?: string; parts?: Record<string, string>; relationships?: string } = {}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/><Relationship Id="rId20" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/a" TargetMode="External"/>' + (opts.relationships ?? '') + '</Relationships>');
  zip.file('word/styles.xml', stylesXml(opts.captionStyle === null ? undefined : opts.captionStyle ?? wordCaptionStyle()));
  zip.file('word/media/image1.png', PNG);
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ' + NS + '><w:body>' + body + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>');
  if (opts.footnotes) zip.file('word/footnotes.xml', opts.footnotes);
  for (const [path, xml] of Object.entries(opts.parts ?? {})) zip.file(path, xml);
  return zip.generateAsync({ type: 'uint8array' });
}

describe('exporting a figure', () => {
  it('writes Word\'s caption below the image, numbered, with a bookmark of its label', async () => {
    const { body, styles, custom, warnings } = await exported('Intro.\n\n![A *map* of rates](map.png){#fig-map}\n\n![Second](map.png){#fig-b}\n');
    expect(warnings).toEqual([]);
    expect(paragraphs(body)).toEqual([
      '<w:p><w:r><w:t>Intro.</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:keepNext/></w:pPr><w:r><DRAWING/></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:bookmarkStart w:id="0" w:name="fig_map"/><w:r><w:t xml:space="preserve">Figure </w:t></w:r>' + seqField(1) + '<w:bookmarkEnd w:id="0"/><w:r><w:t xml:space="preserve">: </w:t></w:r><w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>map</w:t></w:r><w:r><w:t xml:space="preserve"> of rates</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:keepNext/></w:pPr><w:r><DRAWING/></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:bookmarkStart w:id="1" w:name="fig_b"/><w:r><w:t xml:space="preserve">Figure </w:t></w:r>' + seqField(2) + '<w:bookmarkEnd w:id="1"/><w:r><w:t xml:space="preserve">: </w:t></w:r><w:r><w:t>Second</w:t></w:r></w:p>',
    ]);
    expect(styles).toContain('<w:style w:type="paragraph" w:styleId="Caption">');
    // Each bookmark's name gives its label back, so no property maps them
    expect(custom ?? '').not.toContain('MANUSCRIPT_CAPTION_LABELS_');
  });

  it('gives the image its caption\'s text as alt text, or fig-alt\'s', async () => {
    const { document } = await exported('![A *map*](map.png){#fig-map}\n\n![B](map.png){#fig-b fig-alt="The \\"alt\\""}\n\n![C](map.png){#fig-c fig-alt=""}\n');
    expect(document.match(/descr="[^"]*"/g)).toEqual(['descr="A map"', 'descr="The &quot;alt&quot;"', 'descr=""']);
  });

  it('omits citations only from derived figure descriptions in Word and preview', async () => {
    const markdown = [
      '![**Annual visits.** Estimates from a survey.[@first]](map.png){#fig-a}',
      '![By year [@first, p. 3] and group [@second].](map.png){#fig-b}',
      '![Map [@first]](map.png){#fig-c fig-alt="My @description"}',
      '![Map [@second]](map.png){#fig-d fig-alt=""}',
      '![Ordinary [@first]](plain.png)',
    ].join('\n\n');
    const { document, docx } = await exported(markdown);
    const descriptions = ['Annual visits. Estimates from a survey.', 'By year and group.', 'My @description', ''];
    expect([...document.matchAll(/descr="([^"]*)"/g)].map(m => m[1])).toEqual([...descriptions, 'Ordinary @first']);
    expect([...renderWithPlugin(markdown).matchAll(/alt="([^"]*)"/g)].map(m => m[1])).toEqual([...descriptions, 'Ordinary [@first]']);
    const back = await imported(docx);
    expect(back).toContain('#fig-c width=1 height=1 fig-alt="My @description"');
    expect(back).toContain('#fig-d width=1 height=1 fig-alt=""');
  });

  it('writes the title and delimiter crossref: gives, and the caption above where fig-cap-location: top', async () => {
    const { body } = await exported('---\ncrossref:\n  fig-title: Supplementary Fig.\n  title-delim: "."\nfig-cap-location: top\n---\n\n![A map](map.png){#fig-map}\n\n![](map.png){#fig-e}\n');
    expect(paragraphs(body)).toEqual([
      '<w:p><w:pPr><w:pStyle w:val="Caption"/><w:keepNext/></w:pPr><w:bookmarkStart w:id="0" w:name="fig_map"/><w:r><w:t xml:space="preserve">Supplementary Fig. </w:t></w:r>' + seqField(1, 'Supplementary_Fig') + '<w:bookmarkEnd w:id="0"/><w:r><w:t xml:space="preserve">. </w:t></w:r><w:r><w:t>A map</w:t></w:r></w:p>',
      '<w:p><w:r><DRAWING/></w:r></w:p>',
      // A caption with no text takes no delimiter
      '<w:p><w:pPr><w:pStyle w:val="Caption"/><w:keepNext/></w:pPr><w:bookmarkStart w:id="1" w:name="fig_e"/><w:r><w:t xml:space="preserve">Supplementary Fig. </w:t></w:r>' + seqField(2, 'Supplementary_Fig') + '<w:bookmarkEnd w:id="1"/></w:p>',
      '<w:p><w:r><DRAWING/></w:r></w:p>',
    ]);
  });

  it('writes no delimiter for a caption of whitespace alone, which shows no text', async () => {
    const { body } = await exported('![ ](map.png){#fig-s}\n\n![\t](map.png){#fig-t}\n\n![<b> </b>](map.png){#fig-b}\n\n![A](map.png){#fig-a}\n');
    expect(paragraphs(body).filter(p => p.includes('Caption')).map(p => p.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>|<[^>]+>/g, ''))).toEqual(['Figure 1', 'Figure 2', 'Figure 3', 'Figure 4: A']);
  });

  it('keeps in a property each label its bookmark\'s name doesn\'t give back', async () => {
    const { body, custom } = await exported('![A](map.png){#fig-a_b}\n\n![B](map.png){#fig-a-b}\n\n![C](map.png){#fig-c}\n');
    expect(body.match(/w:name="[^"]*"/g)).toEqual(['w:name="fig_a_b"', 'w:name="fig_a_b_2"', 'w:name="fig_c"']);
    const json = custom!.match(/MANUSCRIPT_CAPTION_LABELS_1"><vt:lpwstr>([^<]*)/)![1].replace(/&quot;/g, '"');
    expect(JSON.parse(json)).toEqual({ fig_a_b: 'fig-a_b', fig_a_b_2: 'fig-a-b' });
  });

  it('writes no caption for an image that\'s no figure, and warns', async () => {
    const md = 'Text and ![inline](map.png){#fig-in} here.\n\n> ![Quoted](map.png){#fig-q}\n\n- ![Listed](map.png){#fig-l}\n\n[![Linked](map.png){#fig-k}](https://example.com)\n';
    const { body, styles, warnings } = await exported(md);
    expect(body).not.toContain('Caption');
    expect(body).not.toContain('SEQ');
    expect(styles).not.toContain('w:styleId="Caption"');
    for (const label of ['fig-in', 'fig-q', 'fig-l', 'fig-k']) {
      expect(warnings.some(w => w.startsWith('The image labeled {#' + label + '} is no figure'))).toBe(true);
    }
  });

  it('warns of a label that labels no figure, and writes nothing of it, as of a comment range\'s start', async () => {
    const { body, warnings } = await exported('Text {#fig-x} and {#tbl-y} here.\n');
    expect(paragraphs(body).map(p => p.replace(/<[^>]+>/g, ''))).toEqual(['Text and here.']);
    expect(warnings).toEqual([
      'The label {#fig-x} labels no figure: a label goes right after an image alone in its paragraph, as ![Caption](map.png){#fig-x}. Word gets no label there.',
      'The label {#tbl-y} labels no table: a label ends a paragraph right after a table at the top level that starts with a colon, as : Caption {#tbl-y}. Word gets no label there.',
    ]);
  });

  it('round-trips Zotero fields beside styled text and the closing image bracket in numbered captions', async () => {
    const bibtex = [
      '@article{second, author={Beta, B}, title={Counting visits}, year={2026}}',
      '@article{first, author={Alpha, A}, title={Estimating visits}, year={2025}}',
    ].join('\n');
    const figure = '![**Annual visits.** Estimates.[@first]](map.png){#fig-trend}';
    const table = '| Year |\n| --- |\n| 2025 |\n\n: **Visits.** Counts.[@second] {#tbl-visits}';
    const refs = 'See @fig-trend and @tbl-visits.';
    const source = ['---\ncsl: american-medical-association\n---', refs, figure, table].join('\n\n');
    expect(hasCitations(figure)).toBe(true);
    expect(hasCitations(table)).toBe(true);
    const { docx, warnings } = await convertMdToDocx(source, { sourceDir: dir, bibtex });
    expect(warnings).toEqual([]);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    for (const [kind, label] of [['Figure', 'fig_trend'], ['Table', 'tbl_visits']]) {
      const paragraph = xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)!.find(p => p.includes(' SEQ ' + kind + ' '))!;
      expect(paragraph).toContain('w:name="' + label + '"');
      expect(paragraph).toMatch(/<w:bookmarkEnd [^>]*\/>[\s\S]*<w:b\/>[\s\S]*ADDIN ZOTERO_ITEM CSL_CITATION[\s\S]*w:vertAlign w:val="superscript"/);
      expect(xml).toContain(' REF ' + label + ' ');
    }
    const fields = async (data: Uint8Array) => (await extractZoteroCitations(data)).map(c => [c.plainCitation, c.items[0].citationKey]);
    expect(await fields(docx)).toEqual([['1', 'first'], ['2', 'second']]);
    const bibliography = xml.split('ZOTERO_BIBL')[1];
    expect(bibliography).toMatch(/Estimating visits[\s\S]*Counting visits/);
    const back = await convertDocx(docx);
    expect(back.markdown).toContain(refs);
    expect(back.markdown).not.toContain('fig-alt');
    expect(back.markdown).toContain('![**Annual visits.** Estimates.[@first]](map.png){#fig-trend');
    expect(back.markdown).toContain(': **Visits.** Counts.[@second] {#tbl-visits}');
    const again = await convertMdToDocx(back.markdown, { sourceDir: dir, bibtex: back.bibtex });
    expect(again.warnings).toEqual([]);
    expect(await fields(again.docx)).toEqual(await fields(docx));
  });

  it('keeps a group with prefixes and locators distinct from literal brackets and missing keys', async () => {
    const group = '[see @a, p. 2; compare -@a, chap. 3, emphasis added]';
    const caption = '![Map \\[draft\\] ' + group + ' and [@absent]](map.png){#fig-x}';
    const bibtex = '@book{a, author={A, Alex}, title={Maps}, year={2026}}';
    const { docx, warnings } = await convertMdToDocx(caption, { sourceDir: dir, bibtex });
    expect(warnings).toEqual(['Citation key not found: absent']);
    const [field] = await extractZoteroCitations(docx);
    expect(field.items.map(item => [item.citationKey, item.locator])).toEqual([['a', '2'], ['a', '3']]);
    expect(field.items[1].suppressAuthor).toBe(true);
    const back = await imported(docx);
    expect(back).toContain('![Map \\[draft\\] ' + group + ' and [@absent]](media/map.png){#fig-x');
    expect(back).toContain('Citation data for @absent was not found');
  });

  it('skips citations in alt text and in captions that Word cannot display', async () => {
    const bibtex = '@book{a,title={Uncited}}\n@book{b,title={Cited}}';
    const alt = '![Ordinary [@a]](map.png)\n\nInline ![Map [@a]](map.png){#fig-x}';
    expect(hasCitations(alt)).toBe(false);
    const markdown = '---\ncsl: ieee\n---\n\n' + alt + '\n\n![Missing [@a]](absent.png){#fig-y}\n\nText [@b].';
    const { docx } = await convertMdToDocx(markdown, { sourceDir: dir, bibtex });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).not.toContain(' SEQ ');
    expect(xml).not.toContain('Uncited');
    expect((await extractZoteroCitations(docx)).map(c => c.plainCitation)).toEqual(['[1]']);
  });

  it('counts a figure when export ignores an undeclared style directive', async () => {
    const source = [
      '---\ncsl: ieee\nstyles:\n  declared: Caption\n---',
      '<!-- style: unknown -->', '![Map [@a]](map.png){#fig-x}', '<!-- /style -->', 'Text [@b].',
    ].join('\n\n');
    const bibtex = '@book{a,title={First}}\n@book{b,title={Second}}';
    const { docx, warnings } = await convertMdToDocx(source, { sourceDir: dir, bibtex });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('not declared');
    expect((await extractZoteroCitations(docx)).map(c => c.plainCitation)).toEqual(['[1]', '[2]']);
    expect(renderWithPlugin(source)).toContain('<figcaption>Figure 1: Map ');
  });

  it('writes as its Markdown each part of a caption Word\'s caption can\'t hold, and warns', async () => {
    const { body, warnings } = await exported('![A *b* [@key, p. 3] {>>@me | note<<} {++ins++} {--del--} {~~old~>new~~} {==hl==}{>>c<<} [^n] {#1}r{/1}{#1>>body<<} x\\\ny](map.png){#fig-x}\n\n[^n]: Note.\n');
    const captionParagraph = paragraphs(body).find(p => p.includes('Caption'))!;
    expect(captionParagraph.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>|<[^>]+>/g, '')).toBe('Figure 1: A b [@key, p. 3] {&gt;&gt;@me | note&lt;&lt;} {++ins++} {--del--} {~~old~&gt;new~~} {==hl==}{&gt;&gt;c&lt;&lt;} [^n] {#1}r{/1}{#1&gt;&gt;body&lt;&lt;} x y');
    // Its formatting, where it has some, stays
    expect(captionParagraph).toContain('<w:r><w:rPr><w:i/></w:rPr><w:t>b</w:t></w:r>');
    expect(warnings).toContain('The caption of figure {#fig-x} has a cross-reference, a note, a comment, a tracked change, a line break or an image, which Word gets as its Markdown, as text, in its caption.');
  });

  it('writes a comment\'s replies and an equation\'s CriticMarkup in a caption as their Markdown', async () => {
    const { body } = await exported('![A $x{++y++}$ $p{==q==}$ {>>@me (2024-01-02 10:00) | parent {>>@you | reply<<} {>>second<<}<<} {#1>>body<<}{>>r2<<}](map.png){#fig-a}\n');
    const captionParagraph = paragraphs(body).find(p => p.includes('Caption'))!;
    expect(captionParagraph).not.toContain('<w:ins ');
    expect(captionParagraph.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>|<[^>]+>/g, '')).toBe('Figure 1: A $x{++y++}$ $p{==q==}$ {&gt;&gt;@me (2024-01-02 10:00) | parent {&gt;&gt;@you | reply&lt;&lt;} {&gt;&gt;second&lt;&lt;}&lt;&lt;} {#1&gt;&gt;body&lt;&lt;}{&gt;&gt;r2&lt;&lt;}');
  });

  it('adds no Caption style to a document with no figure, and keeps where its figures\' captions go', async () => {
    const { styles, custom } = await exported('![Plain](map.png)\n');
    expect(styles).not.toContain('w:styleId="Caption"');
    expect(custom ?? '').not.toContain('MANUSCRIPT_FIG_CAP_LOCATION');
    expect((await exported('![A](map.png){#fig-a}\n')).custom).toContain('name="MANUSCRIPT_FIG_CAP_LOCATION"><vt:lpwstr>bottom</vt:lpwstr>');
    expect((await exported('---\nfig-cap-location: top\n---\n\n![A](map.png){#fig-a}\n')).custom).toContain('name="MANUSCRIPT_FIG_CAP_LOCATION"><vt:lpwstr>top</vt:lpwstr>');
  });

  it('gives the Caption style it adds no size its base gives it (dirty-flag invariant #5)', async () => {
    const caption = (styles: string) => styles.match(/<w:style w:type="paragraph" w:styleId="Caption">[\s\S]*?<\/w:style>/)![0];
    expect(caption((await exported('---\nfont-size: 9\n---\n\n![A](map.png){#fig-a}\n')).styles)).not.toMatch(/<w:sz(?:Cs)? /);
    expect(caption((await exported('![A](map.png){#fig-a}\n')).styles)).toContain('<w:sz w:val="18"/><w:szCs w:val="18"/>');
  });

  it('keeps a template\'s Caption style, and adds Word\'s where the template has none', async () => {
    const red = await exported('![A](map.png){#fig-a}\n', await wordDocx(para('x'), { captionStyle: wordCaptionStyle('Caption', 'FF0000') }));
    expect(red.styles).toContain('<w:color w:val="FF0000"/>');
    expect(red.styles.match(/w:styleId="Caption"/g)).toHaveLength(1);
    const none = await exported('![A](map.png){#fig-a}\n', await wordDocx(para('x'), { captionStyle: null }));
    expect(none.styles).toContain('w:styleId="Caption"');
    expect(none.body).toContain('<w:pStyle w:val="Caption"/>');
  });
});

describe('importing Word\'s captions', () => {
  it('reads each caption, with its image, as a figure with a label', async () => {
    const md = await imported(await wordDocx(para('Intro.') + picture() + caption(1, 'Rates by region', { bookmark: '_Ref1' }) + picture('alt words') + caption(2, 'Second one') + para('After.')));
    expect(md).toBe('Intro.\n\n![Rates by region](media/image1.png){#fig-rates-by-region width=100 height=100}\n\n![Second one](media/image1.png){#fig-second-one width=100 height=100 fig-alt="alt words"}\n\nAfter.\n');
  });

  it('keeps the caption\'s separator, title and place in the frontmatter', async () => {
    expect(await imported(await wordDocx(picture() + caption(1, 'Rates', { simple: true, sep: '. ' }) + picture() + caption(2, 'More', { simple: true, sep: '. ' }))))
      .toBe('---\ncrossref:\n  title-delim: "."\n---\n\n![Rates](media/image1.png){#fig-rates width=100 height=100}\n\n![More](media/image1.png){#fig-more width=100 height=100}\n');
    expect(await imported(await wordDocx(para('Intro.') + caption(1, 'Top one') + picture() + caption(2, 'Top two') + picture())))
      .toBe('---\nfig-cap-location: top\n---\n\nIntro.\n\n![Top one](media/image1.png){#fig-top-one width=100 height=100}\n\n![Top two](media/image1.png){#fig-top-two width=100 height=100}\n');
    expect(await imported(await wordDocx(picture() + caption(1, 'Karte', { title: 'Abbildung', id: 'Abbildung', style: 'Beschriftung' }), { captionStyle: wordCaptionStyle('Beschriftung') })))
      .toBe('---\ncrossref:\n  fig-title: Abbildung\n---\n\n![Karte](media/image1.png){#fig-karte width=100 height=100}\n');
    expect(await imported(await wordDocx(picture() + caption(1, 'Dashed', { sep: ' \u2014 ' }))))
      .toContain('crossref:\n  title-delim: " \u2014"\n---\n\n![Dashed]');
    expect(await imported(await wordDocx(picture() + caption(1, 'Tabbed', { title: 'Fig.', id: 'Fig', sep: '\t' }))))
      .toContain('crossref:\n  fig-title: Fig.\n  title-delim: "\\t"\n---\n\n![Tabbed]');
  });

  it('takes the label of a bookmark export named, and numbers the figures afresh', async () => {
    expect(await imported(await wordDocx(picture() + caption(7, 'Map', { bookmark: 'fig_map' }) + picture() + caption(3, 'Map'))))
      .toBe('![Map](media/image1.png){#fig-map width=100 height=100}\n\n![Map](media/image1.png){#fig-map-2 width=100 height=100}\n');
    expect(await imported(await wordDocx(picture() + caption(1, '')))).toBe('![](media/image1.png){#fig-1 width=100 height=100}\n');
  });

  it('reads a caption\'s formatting, math and links', async () => {
    const formatted = captionOf('<w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>map</w:t></w:r><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>rates</w:t></w:r><w:r><w:t xml:space="preserve"> and H</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>2</w:t></w:r><w:r><w:t xml:space="preserve">O </w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>hi</w:t></w:r><w:r><w:t xml:space="preserve"> [see] *star*</w:t></w:r>');
    expect(await imported(await wordDocx(picture() + formatted)))
      .toBe('![A *map* of **rates** and H<sub>2</sub>O ==hi== \\[see\\] \\*star\\*](media/image1.png){#fig-a-map-of-rates-and width=100 height=100}\n');
    expect(await imported(await wordDocx(picture() + captionOf('<w:r><w:t xml:space="preserve">Rate </w:t></w:r><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>'))))
      .toBe('![Rate $x$](media/image1.png){#fig-rate width=100 height=100}\n');
    expect(await imported(await wordDocx(picture() + captionOf('<w:hyperlink r:id="rId20"><w:r><w:t>link</w:t></w:r></w:hyperlink>'))))
      .toBe('![[link](https://example.com/a)](media/image1.png){#fig-link width=100 height=100}\n');
  });

  // Markdown writes some text and formatting its own way, which reads back
  // as Word has it all the same: whitespace out of emphasis, a bracket or a
  // backslash escaped, a highlight's color by its name
  it.each([
    ['whitespace in bold', run('Rates') + run(' by region', '<w:b/>'), 'Rates **by region**', 'rates-by-region'],
    ['whitespace in bold at its end', run('Rates ', '<w:b/>') + run('by region'), '**Rates** by region', 'rates-by-region'],
    ['emphasis in bold', run('A ', '<w:b/>') + run('B', '<w:b/><w:i/>'), '**A** ***B***', 'a-b'],
    ['a bracket in bold after a letter', run('Lead') + run('[:', '<w:b/>'), 'Lead<b>\\[:</b>', 'lead'],
    ['a backslash before a bracket', run('a \\] b'), 'a \\\\\\] b', 'a-b'],
    ['a highlight\'s color', run('A ') + run('hi', '<w:highlight w:val="darkYellow"/>'), 'A ==hi=={dark-yellow}', 'a-hi'],
  ])('reads a caption with %s, which Markdown writes its own way', async (_name, inner, md, label) => {
    expect(await imported(await wordDocx(picture() + captionOf(inner)))).toBe('![' + md + '](media/image1.png){#fig-' + label + ' width=100 height=100}\n');
  });

  it('reads a caption of whitespace alone as one with no text', async () => {
    expect(await imported(await wordDocx(picture() + caption(1, '', { sep: '  ' }) + picture() + caption(2, 'B'))))
      .toBe('![](media/image1.png){#fig-1 width=100 height=100}\n\n![B](media/image1.png){#fig-b width=100 height=100}\n');
  });

  // A caption export can't write as Word has it stays as it is, as text, and
  // so do the others of its numbers' series, which otherwise would number
  // from 1 again, and show a number twice
  const header = (name: string) => ({
    parts: { ['word/' + name]: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>' + seqField(2) + '</w:p></w:hdr>' },
    relationships: '<Relationship Id="rId21" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="' + name + '"/>',
  });
  const unread: [string, string, { footnotes?: string; parts?: Record<string, string>; relationships?: string }][] = [
    ['an unrelated field after the number', picture() + captionOf(seqField(1).replace('SEQ Figure', 'PAGE')), {}],
    ['an unreadable Zotero field', picture() + captionOf(seqField(1).replace('SEQ Figure \\* ARABIC', 'ADDIN ZOTERO_ITEM CSL_CITATION {}')), {}],
    ['a tracked change', picture() + captionOf('<w:ins w:id="5" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r><w:t>New</w:t></w:r></w:ins>'), {}],
    ['a comment', picture() + captionOf('<w:commentRangeStart w:id="1"/><w:r><w:t>Commented</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>'), {}],
    ['a line break', picture() + captionOf('<w:r><w:t>A</w:t><w:br/><w:t>B</w:t></w:r>'), {}],
    ['a chapter\'s number', picture() + '<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:r><w:t xml:space="preserve">Figure </w:t></w:r><w:fldSimple w:instr=" STYLEREF 1 \\s "><w:r><w:t>2</w:t></w:r></w:fldSimple><w:r><w:t>-</w:t></w:r>' + seqField(1) + '<w:r><w:t xml:space="preserve">: Chapter</w:t></w:r></w:p>', {}],
    ['a label in bold', picture() + caption(1, 'Bold label', { labelRPr: '<w:b/>' }), {}],
    ['separators that differ', picture() + caption(1, 'A', { sep: '. ' }) + picture() + caption(2, 'B'), {}],
    ['no separator', picture() + caption(1, 'Joined', { sep: '' }), {}],
    ['a separator alone', picture() + caption(1, '', { sep: ':' }), {}],
    ['a separator and whitespace alone', picture() + caption(1, '  ', { sep: ': ' }), {}],
    ['a paragraph between', picture() + '<w:p/>' + caption(1, 'Gap'), {}],
    ['a paragraph between it and the picture below it', caption(1, 'Gap') + '<w:p/>' + picture() + para('After.'), {}],
    ['text by the image', '<w:p><w:r><w:t>x</w:t></w:r>' + picture().slice('<w:p>'.length) + caption(1, 'Mixed'), {}],
    ['a caption in a table', picture() + caption(1, 'Body') + '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>' + caption(2, 'In a cell') + '</w:tc></w:tr></w:tbl>', {}],
    ['a caption in a header named as Word names one', picture() + caption(1, 'Body'), header('header1.xml')],
    ['a caption in a header of another name', picture() + caption(1, 'Body'), header('header-cover.xml')],
    ['a caption in a note', picture() + caption(1, 'Body'), { footnotes: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p>' + seqField(2) + '</w:p></w:footnote></w:footnotes>' }],
  ];
  it.each(unread)('leaves a caption with %s as text', async (_name, body, opts) => {
    const md = await imported(await wordDocx(body, opts));
    expect(md).not.toContain('{#fig-');
    expect(md).toContain('![](media/image1.png){width=100 height=100}');
    expect(md).not.toContain('crossref');
  });

  it('leaves as text captions each between two pictures, where nothing says which is theirs', async () => {
    const md = await imported(await wordDocx(picture() + caption(1, 'A') + picture() + caption(2, 'B') + picture()));
    expect(md).not.toContain('{#fig-');
    expect(md).toContain('Figure 1: A');
  });

  it('reads a caption whose text starts with a space, its separator as the others\'', async () => {
    expect(await imported(await wordDocx(picture() + caption(1, 'A') + picture() + caption(2, ' B'))))
      .toBe('![A](media/image1.png){#fig-a width=100 height=100}\n\n![&#32;B](media/image1.png){#fig-b width=100 height=100}\n');
  });

  it('reads the series with the most captions, and leaves the others as text', async () => {
    const md = await imported(await wordDocx(picture() + caption(1, 'S', { title: 'Supplementary Figure', id: 'SFig' }) + picture() + caption(1, 'A') + picture() + caption(2, 'B')));
    expect(md).toBe('![](media/image1.png){width=100 height=100}\n\nSupplementary Figure 1: S\n\n![A](media/image1.png){#fig-a width=100 height=100}\n\n![B](media/image1.png){#fig-b width=100 height=100}\n');
  });

  it('gives a comment named as a caption\'s label a number, as its {#fig-map} would start no range', () => {
    const comments = new Map([['0', { author: 'alice', text: 'note', date: '' }]]);
    const content = [{ type: 'text' as const, text: 'A', commentIds: new Set(['0']), formatting: DEFAULT_FORMATTING }];
    const md = buildMarkdown(content, comments, { alwaysUseCommentIds: true, commentIdMapping: new Map([['0', 'fig-map']]) });
    expect(md).toContain('{#1}');
    expect(md).not.toContain('fig-map');
  });
});

describe('figures\' round trips', () => {
  const trip = async (md: string) => imported((await convertMdToDocx(md, { sourceDir: dir })).docx);

  it('reads back each figure export writes, as it was', async () => {
    for (const [md, back] of [
      ['Intro.\n\n![A *map* of rates](map.png){#fig-map}\n\nAfter.\n', 'Intro.\n\n![A *map* of rates](media/map.png){#fig-map width=1 height=1}\n\nAfter.\n'],
      ['---\ncrossref:\n  fig-title: Fig.\n  title-delim: "."\nfig-cap-location: top\n---\n\n![A map](map.png){#fig-map}\n\n![Second $x^2$ **bold**](map.png){#fig-two}\n',
        '---\ncrossref:\n  fig-title: Fig.\n  title-delim: "."\nfig-cap-location: top\n---\n\n![A map](media/map.png){#fig-map width=1 height=1}\n\n![Second $x^2$ **bold**](media/map.png){#fig-two width=1 height=1}\n'],
      ['![](map.png){#fig-a_b}\n\n![Rates [2010] \\*](map.png){#fig-rates fig-alt="A \\"map\\""}\n', '![](media/map.png){#fig-a_b width=1 height=1}\n\n![Rates \\[2010\\] \\*](media/map.png){#fig-rates width=1 height=1 fig-alt="A \\"map\\""}\n'],
      // A bracket with no other, which import escapes, as the image's label would end at a ] or not at a [
      ['![95% CI \\[0, 1)](map.png){#fig-ci}\n\n![a \\] b $[0, 1)$](map.png){#fig-b}\n', '![95% CI \\[0, 1)](media/map.png){#fig-ci width=1 height=1}\n\n![a \\] b $[0, 1)$](media/map.png){#fig-b width=1 height=1}\n'],
      // A caption that starts with a space, whose separator is the delimiter export wrote
      ['![A](map.png){#fig-a}\n\n![ B](map.png){#fig-b}\n', '![A](media/map.png){#fig-a width=1 height=1}\n\n![&#32;B](media/map.png){#fig-b width=1 height=1}\n'],
      ['---\ncrossref:\n  title-delim: "."\n---\n\n![A](map.png){#fig-a}\n\n![  B](map.png){#fig-b}\n', '---\ncrossref:\n  title-delim: "."\n---\n\n![A](media/map.png){#fig-a width=1 height=1}\n\n![&#32;&#32;B](media/map.png){#fig-b width=1 height=1}\n'],
      // A delimiter of any characters, which import reads as export stored it
      ['---\ncrossref:\n  title-delim: ")"\n---\n\n![A](map.png){#fig-a}\n', '---\ncrossref:\n  title-delim: ")"\n---\n\n![A](media/map.png){#fig-a width=1 height=1}\n'],
      ['---\ncrossref:\n  title-delim: "::"\n---\n\n![A](map.png){#fig-a}\n\n![](map.png){#fig-e}\n', '---\ncrossref:\n  title-delim: "::"\n---\n\n![A](media/map.png){#fig-a width=1 height=1}\n\n![](media/map.png){#fig-e width=1 height=1}\n'],
      // A plain picture next to a figure's, which either place of the
      // captions would pair them with, where export stored their place
      ['---\nfig-cap-location: top\n---\n\n![](plain.png)\n\n![A](map.png){#fig-a}\n\n![B](map.png){#fig-b}\n', '---\nfig-cap-location: top\n---\n\n![](media/plain.png){width=1 height=1}\n\n![A](media/map.png){#fig-a width=1 height=1}\n\n![B](media/map.png){#fig-b width=1 height=1}\n'],
      ['![A](map.png){#fig-a}\n\n![B](map.png){#fig-b}\n\n![](plain.png)\n', '![A](media/map.png){#fig-a width=1 height=1}\n\n![B](media/map.png){#fig-b width=1 height=1}\n\n![](media/plain.png){width=1 height=1}\n'],
      ['![Caption](map.png){#fig-x}\n\n![Caption](map.png){#fig-x}\n', '![Caption](media/map.png){#fig-x width=1 height=1}\n\n![Caption](media/map.png){#fig-x-2 width=1 height=1}\n'],
      ['![[link](https://example.com/a) and ==hi==](map.png){#fig-k}\n', '![[link](https://example.com/a) and ==hi==](media/map.png){#fig-k width=1 height=1}\n'],
      // Formatting Markdown writes its own way, as it reads back as Word has it
      ['![**A *B***](map.png){#fig-a}\n\n![a\\\\\\] b **\\[c** ==hi=={dark-yellow}](map.png){#fig-b}\n', '![**A** ***B***](media/map.png){#fig-a width=1 height=1}\n\n![a\\\\\\] b **\\[c** ==hi=={dark-yellow}](media/map.png){#fig-b width=1 height=1}\n'],
      // A caption of whitespace alone, with no delimiter, as one with no text
      ['![ ](map.png){#fig-s}\n\n![B](map.png){#fig-b}\n', '![](media/map.png){#fig-s width=1 height=1}\n\n![B](media/map.png){#fig-b width=1 height=1}\n'],
      // An equation with a tracked change, which goes as text, so the series reads back
      ['![A](map.png){#fig-a}\n\n![B $x{++y++}$](map.png){#fig-b fig-alt="B"}\n', '![A](media/map.png){#fig-a width=1 height=1}\n\n![B \\$x\\{++y+\\+}$](media/map.png){#fig-b width=1 height=1 fig-alt="B"}\n'],
    ]) {
      const once = await trip(md);
      expect(once).toBe(back);
      expect(await trip(once)).toBe(once);
    }
  });

  it('reads a caption ending in a brace and spaces the same as one ending in the brace', async () => {
    // The spaces are trimmed, so the brace ends the caption either way
    for (const after of ['{', '{ ', '{  ', '*{ ']) {
      const md = await imported(await wordDocx(picture() + caption(1, 'Lead', { after: run(after) })));
      expect(md).toContain('\\{](');
      expect((await trip(md)).replace('](media/media/', '](media/')).toBe(md);
    }
  });

  it('leaves a brace that text after spaces follows, in the next run, as it is, each time', async () => {
    for (const next of [run(' text', '<w:b/>'), run('  text'), run(' ', '<w:i/>') + run('x')]) {
      const md = await imported(await wordDocx(picture() + caption(1, 'Lead', { after: run('{ ') + next })));
      expect(md).not.toContain('\\{');
      const once = (await trip(md)).replace('](media/media/', '](media/');
      expect(once).toBe(md);
    }
  });

  it('reads a Word caption in any formatting, with Markdown\'s punctuation, as a figure, and back the same', async () => {
    const piece = fc.record({
      text: fc.stringMatching(/^[ab *_[\]`~=<>&$\\#{}!^.:|-]{1,5}$/),
      rPr: fc.subarray(['<w:b/>', '<w:i/>', '<w:strike/>', '<w:highlight w:val="darkYellow"/>', '<w:u w:val="single"/>', '<w:vertAlign w:val="superscript"/>']),
    });
    await fc.assert(fc.asyncProperty(fc.array(piece, { minLength: 1, maxLength: 4 }), async pieces => {
      const inner = pieces.map(({ text, rPr }) => run(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), rPr.join(''))).join('');
      const md = await imported(await wordDocx(picture() + caption(1, 'Lead', { after: inner })));
      expect(md).toContain('{#fig-');
      // Import puts the picture, from media/, in a media/ of its own
      expect((await trip(md)).replace('](media/media/', '](media/')).toBe(md);
    }), { numRuns: 40 });
  });

  it('reads back a caption that starts a section, or the text after a code block, quote, heading, page break or style block, the same each time', async () => {
    const styles = 'styles:\n  wide:\n    font: Arial\n';
    const bodies = [
      '<!-- landscape -->\n\nFIG\n<!-- /landscape -->\n\nAfter.\n',
      '<!-- landscape -->\nFIG<!-- /landscape -->\n',
      'Intro.\n\n<!-- portrait -->\n\nFIG\n<!-- /portrait -->\n',
      'Intro.\n\n<!-- pagebreak -->\n\nFIG',
      'Intro.\n\n\\newpage\n\nFIG',
      '# Head\n\nFIG',
      '```\ncode\n```\n\nFIG',
      '> quote\n\nFIG',
      '<!-- style: wide -->\n\nText.\n\n<!-- /style -->\n\nFIG',
      'FIG\n![B](map.png){#fig-b}\n',
    ];
    for (const location of ['top', 'bottom']) {
      for (const body of bodies) {
        const md = '---\nfig-cap-location: ' + location + '\n' + styles + '---\n\n' + body.replace('FIG', '![A](map.png){#fig-a}\n');
        const back = md.replace(/\]\(map\.png\)\{(#fig-[ab])\}/g, (_match, label: string) => '](media/map.png){' + label + ' width=1 height=1}');
        const once = await trip(md);
        expect(once).toBe(back);
        const twice = await trip(once);
        expect(twice).toBe(once);
        expect(await trip(twice)).toBe(once);
      }
    }
  });

  it('writes Word\'s caption back as Word had it', async () => {
    const word = await wordDocx(picture() + caption(1, 'Rates by region', { bookmark: '_Ref1', sep: '. ' }) + picture('Alt') + caption(2, 'More', { sep: '. ' }));
    const { body } = await exported(await imported(word));
    expect(paragraphs(body).filter(p => p.includes('Caption')).map(p => p.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>|<[^>]+>/g, ''))).toEqual(['Figure 1. Rates by region', 'Figure 2. More']);
    const { document } = await exported(await imported(word));
    // Word's picture with no alt text takes its caption's, as export gives a figure
    expect(document.match(/descr="[^"]*"/g)).toEqual(['descr="Rates by region"', 'descr="Alt"']);
  });
});

describe('previewing a figure', () => {
  it('shows a figure with its caption, numbered', () => {
    const html = renderWithPlugin('Intro.\n\n![A *map* of rates](map.png){#fig-map width=2in}\n\n![Second](b.png){#fig-b fig-alt="Alt &amp; text"}\n\nSee ![inline](c.png){#fig-c}.\n');
    expect(html).toContain('<figure id="fig-map" class="manuscript-markdown-figure"><img src="map.png" alt="A map of rates" style="width: 2in"><figcaption>Figure 1: A <em>map</em> of rates</figcaption></figure>');
    expect(html).toContain('<figure id="fig-b" class="manuscript-markdown-figure"><img src="b.png" alt="Alt &amp; text"><figcaption>Figure 2: Second</figcaption></figure>');
    expect(html).toContain('<p>See <img src="c.png" alt="inline">.</p>');
  });

  it('shows the title, delimiter and place the frontmatter gives, and no figure in a quote or style block', () => {
    const html = renderWithPlugin('---\ncrossref:\n  fig-title: Fig.\n  title-delim: "."\nfig-cap-location: top\n---\n\n![A map](map.png){#fig-map width=300}\n\n<!-- style: wide -->\n\n![Styled](s.png){#fig-s}\n\n<!-- /style -->\n\n> ![Quoted](q.png){#fig-q}\n\n![](e.png){#fig-e}\n');
    expect(html).toContain('<figure id="fig-map" class="manuscript-markdown-figure"><figcaption>Fig. 1. A map</figcaption><img src="map.png" alt="A map" width="300"></figure>');
    expect(html).toContain('<p><img src="s.png" alt="Styled"></p>');
    expect(html).toContain('<p><img src="q.png" alt="Quoted"></p>');
    expect(html).toContain('<figure id="fig-e" class="manuscript-markdown-figure"><figcaption>Fig. 2</figcaption><img src="e.png" alt=""></figure>');
  });

  it('shows no delimiter after the number of a caption of whitespace alone', () => {
    const html = renderWithPlugin('![ ](s.png){#fig-s}\n\n![<b> </b>](b.png){#fig-b}\n\n![A](a.png){#fig-a}\n\n![![](i.png)](c.png){#fig-c}\n');
    expect(html).toContain('<figcaption>Figure 1 </figcaption>');
    expect(html).toContain('<figcaption>Figure 2<b> </b></figcaption>');
    expect(html).toContain('<figcaption>Figure 3: A</figcaption>');
    // An image, which export writes as its Markdown, is text
    expect(html).toContain('<figcaption>Figure 4: <img src="i.png" alt=""></figcaption>');
  });
});

describe('figures in linear time', () => {
  const figures = (n: number) => Array.from({ length: n }, (_, i) => '![Caption ' + i + ' of *rates*](map.png){#fig-c' + i + '}\n\nText.\n').join('\n');

  it('exports and imports many figures in time linear in their number', async () => {
    const exportTime = (n: number) => {
      const text = figures(n);
      return fastestRunAsync(() => convertMdToDocx(text, { sourceDir: dir }));
    };
    const importTime = async (n: number) => {
      const { docx } = await convertMdToDocx(figures(n), { sourceDir: dir });
      return fastestRunAsync(() => convertDocx(docx));
    };
    expect(await growthOverSixteenfoldAsync(exportTime, 25)).toBeLessThan(GROWTH_LIMIT);
    expect(await growthOverSixteenfoldAsync(importTime, 25)).toBeLessThan(GROWTH_LIMIT);
  });

  it('reads images with labels that never close in time linear in their length', () => {
    for (const unit of ['![a](b){#fig-a ', '![a](b){#fig-a fig-alt="', '![a](b){#fig-a {']) {
      const text = (n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
      expect(growthOverSixteenfold(n => fastestRun(() => parseMd(text(n))), 4000)).toBeLessThan(GROWTH_LIMIT);
    }
  });
});

describe('named styles for automatic captions', () => {
  const body = 'See @fig-map and @tbl-visits.\n\n![A **map**](map.png){#fig-map}\n\n| Site |\n| --- |\n| West |\n\n: Visits {#tbl-visits}\n';
  const styles = 'styles:\n  figure-caption:\n    font-size: 13\n  table-caption:\n    line-spacing: double\n  legend:\n    font-style: bold\n';
  const manuscript = (settings = '', defs = styles) => '---\n' + settings + defs + '---\n\n' + body;

  it.each([
    ['', 'MsCustomFigureCaption', 'MsCustomTableCaption'],
    ['fig-cap-style: legend\ntbl-cap-style: figure-caption\nfig-cap-location: top\ntbl-cap-location: bottom\n', 'MsCustomLegend', 'MsCustomFigureCaption'],
    ['fig-cap-style: legend\ntbl-cap-style: legend\n', 'MsCustomLegend', 'MsCustomLegend'],
  ])('keeps caption styles, labels and references through Word with %s', async (settings, fig, tbl) => {
    const md = manuscript(settings) + '\n<!-- style: legend -->\n\nOther text.\n\n<!-- /style -->\n';
    const first = await exported(md);
    // The fixture lives beside the source, outside import's media folder.
    const again = (await imported(first.docx)).replace('media/map.png', 'map.png');
    for (const result of [first, await exported(again, first.docx)]) {
      expect(result.warnings).toEqual([]);
      for (const [kind, id] of [['Figure', fig], ['Table', tbl]]) {
        const caption = paragraphs(result.body).find(p => p.includes(' SEQ ' + kind + ' '));
        expect(caption).toContain('<w:pStyle w:val="' + id + '"/>');
        expect(result.styles).toContain('w:styleId="' + id + '"');
      }
      const back = await imported(result.docx);
      expect(back).toContain('See @fig-map and @tbl-visits.');
      expect(back).toContain('![A **map**]');
      expect(back).toContain(': Visits {#tbl-visits}');
      expect(back).toContain('<!-- style: legend -->');
      expect(back.match(/<!-- style:/g)).toHaveLength(1);
      expect(back.includes('fig-cap-style:')).toBe(!!settings);
      expect(back.includes('tbl-cap-style:')).toBe(!!settings);
    }
  });

  it('also accepts figured-caption and keeps the normal table fallback', async () => {
    const result = await exported(manuscript('', 'styles:\n  figured-caption:\n    font-size: 10\n'));
    expect(result.body).toContain('w:val="MsCustomFiguredCaption"');
    expect(result.body).toContain('w:val="Caption"');
    expect(await imported(result.docx)).toContain('![A **map**]');
  });

  it('warns for an undefined explicit style and preserves the requested name', async () => {
    const result = await exported(manuscript('fig-cap-style: missing\n'));
    expect(result.warnings.join(' ')).toContain('missing');
    expect(result.body).toContain('w:val="Caption"');
    expect(await imported(result.docx)).toContain('fig-cap-style: missing');
  });

  it('keeps references when an earlier style shares the caption’s Word ID', async () => {
    const md = manuscript('', 'styles:\n  table_caption:\n    font-size: 14\n  table-caption:\n    font-size: 10\n');
    const result = await exported(md);
    expect(result.warnings.join(' ')).toContain('same Word style ID');
    const back = await imported(result.docx);
    expect(back).toContain('See @fig-map and @tbl-visits.');
    expect(back).toContain(': Visits {#tbl-visits}');
  });

  it('keeps the style on a caption separated from its image in Word', async () => {
    const first = await exported(manuscript('', styles).replace(/\| Site \|[\s\S]*/, ''));
    const zip = await JSZip.loadAsync(first.docx);
    const xml = first.document.replace(/<w:p\b[^>]*><w:pPr><w:pStyle w:val="MsCustomFigureCaption"/, match =>
      '<w:p><w:r><w:t>Intervening text.</w:t></w:r></w:p>' + match);
    zip.file('word/document.xml', xml);
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back).toContain('Intervening text.');
    expect(back).toContain('<!-- style: figure-caption -->');
  });

  it('keeps quoted explicit names even without captions and prefers figure-caption when both names exist', async () => {
    const names = styles + '  figured-caption:\n    font-size: 10\n';
    expect((await exported(manuscript('', names))).body).toContain('w:val="MsCustomFigureCaption"');
    const md = '---\nfig-cap-style: "my legend"\nstyles:\n  my legend:\n    font-style: bold\n---\n\nText.\n';
    expect(await imported((await exported(md)).docx)).toContain('fig-cap-style: my legend');
  });

  it('styles preview captions independently, including an override', () => {
    const html = renderWithPlugin(manuscript('fig-cap-style: legend\n'));
    expect(html).toMatch(/figcaption\s*\{[^}]*font-weight: bold/);
    expect(html).toMatch(/\.manuscript-markdown-table-caption\s*\{[^}]*line-height: 2/);
  });
});
