import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import JSZip from 'jszip';
import { convertDocx, extractZoteroCitations } from './converter';
import { findCrossRefProblems } from './lsp/crossref-language';
import { convertMdToDocx } from '../test/paper';
import { createMarkdownItWithPlugin, renderWithPlugin, withoutCitationMarkup } from './test-helpers';

const dir = mkdtempSync(join(tmpdir(), 'caption-numbers-'));
writeFileSync(join(dir, 'chart.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const table = (caption: string) => '| Site |\n| --- |\n| West |\n\n: ' + caption;
const route = '```mermaid\n%%| label: fig-route\n%%| fig-cap: "Routing *plan*"\n%%| number: "Diagram #"\nflowchart LR\n  A --> B\n```';
const chart = (id: string) => '![**Chart**](chart.png){#fig-' + id + '}';
const withImageSize = (source: string) => source.replace(/(\{#fig-[\w-]+)/g, '$1 width=1 height=1');
const paper = [
  'See @fig-main, @fig-route, @fig-A2 and @tbl-rates.',
  chart('main'), route, '# Appendix A', chart('A2 number=A#'), table('**Rates** {#tbl-rates number=A#}'),
  chart('more'), table('Next {#tbl-more}'),
].join('\n\n') + '\n';

const documentPath = join(dir, 'paper.md');
const resolver = (supplement?: string) => ({
  resolveRelative: (base: string, file: string) => resolve(dirname(base), file),
  readFile: (path: string) => supplement && path === join(dir, 'supplement.md') ? Buffer.from(supplement) : null,
});

async function exported(md: string, supplement?: string) {
  const { docx, warnings } = await convertMdToDocx(md, { documentPath, embedResolver: resolver(supplement) });
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  return { docx, warnings, xml, zip };
}

// A caption's bookmark must enclose exactly what a REF field will show after an update.
function bookmarks(xml: string) {
  return [...xml.matchAll(/<w:bookmarkStart [^>]*w:name="(?!_Md)([^"]+)"[^>]*>([\s\S]*?)<w:bookmarkEnd/g)]
    .map(([, name, body]) => [name, body.replace(/<w:instrText[^>]*>[^<]*|<[^>]*>/g, '')]);
}

test('native figures, diagrams and tables share the numbering shown in references and survive import', async () => {
  const html = renderWithPlugin(paper);
  expect(html).toContain('<figcaption>Diagram 1: Routing <em>plan</em></figcaption>');
  expect(html).toContain('<figcaption>Figure A1: <strong>Chart</strong></figcaption>');
  expect(html).toContain('>Table A1: <strong>Rates</strong></p>');
  expect(findCrossRefProblems(paper)).toEqual([]);
  const { xml, docx, warnings } = await exported(paper);
  expect(warnings).toEqual([]);
  const labels = [['fig_main', 'Figure 1'], ['fig_route', 'Diagram 1'], ['fig_A2', 'Figure A1'], ['tbl_rates', 'Table A1']];
  expect(bookmarks(xml)).toEqual([...labels, ['fig_more', 'Figure 2'], ['tbl_more', 'Table 1']]);
  for (const [name, text] of labels) {
    expect(html).toContain('href="#' + name.replace('_', '-') + '" class="manuscript-markdown-cross-reference">' + text + '</a>');
    expect(xml).toContain(' REF ' + name + ' \\h ');
    expect(xml).toContain('<w:t>' + text + '</w:t>');
  }
  expect([...xml.matchAll(/ SEQ (\w+) /g)].map(m => m[1])).toEqual(['Figure', 'Diagram', 'Figure_A', 'Table_A', 'Figure', 'Table']);
  const back = await convertDocx(docx, 'pandoc', { imageFolder: '' });
  expect(back.markdown).toBe(withImageSize(paper));
  expect(bookmarks((await exported(back.markdown)).xml)).toEqual(bookmarks(xml));
});

test('appendix numbers and live citations keep independent sequences through preview and Word import', async () => {
  const source = [
    '---\ncsl: ieee\n---',
    'See @fig-visits and @tbl-counts.',
    '![**Visits.** Estimates.[@survey]](chart.png){#fig-visits number=A2}',
    table('Counts.[@registry] {#tbl-counts number=A6}'),
    table('Comparison.[@survey] {#tbl-next number=A#}'),
  ].join('\n\n') + '\n';
  const bibtex = '@book{registry, title={Registry totals}}\n@book{survey, title={Household survey}}';
  const preview = createMarkdownItWithPlugin();
  preview.manuscriptCitationOptions = { readBibliography: () => ({ path: join(dir, 'paper.bib'), text: bibtex }) };
  const html = withoutCitationMarkup(preview.render(source, { currentDocument: documentPath }));
  expect(html).toContain('<figcaption>Figure A2: <strong>Visits.</strong> Estimates.[1]</figcaption>');
  expect(html).toContain('>Table A6: Counts.[2]</p>');
  expect(html).toContain('>Table A7: Comparison.[1]</p>');
  const { docx, warnings } = await convertMdToDocx(source, { documentPath, bibtex });
  expect(warnings).toEqual([]);
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
  expect(bookmarks(xml)).toEqual([['fig_visits', 'Figure A2'], ['tbl_counts', 'Table A6'], ['tbl_next', 'Table A7']]);
  expect(xml).toContain(' SEQ Figure_A \\r 2 ');
  expect(xml).toContain(' SEQ Table_A \\r 6 ');
  expect(xml).toContain('descr="Visits. Estimates."');
  expect((await extractZoteroCitations(docx)).map(c => c.plainCitation)).toEqual(['[1]', '[2]', '[1]']);
  expect((await convertDocx(docx)).markdown).toBe(withImageSize(source));
});

test('headings, IDs and diagrams alone never opt in', async () => {
  const original = paper.replaceAll(' number=A#', '').replace('%%| number: "Diagram #"\n', '');
  const { xml, docx } = await exported(original);
  expect(bookmarks(xml).map(([, text]) => text)).toEqual(['Figure 1', 'Figure 2', 'Figure 3', 'Table 1', 'Figure 4', 'Table 2']);
  expect(renderWithPlugin(original)).toContain('>Figure 3: <strong>Chart</strong>');
  expect((await convertDocx(docx)).markdown).not.toContain('number=');
});

test('a supplement keeps its order, continuation and gaps both on its own and included', async () => {
  const supplement = [
    'See @fig-later before @fig-first. Compare @tbl-data and @tbl-cont.',
    chart('later number=A2'), chart('first number=A1'),
    table('First {#tbl-intro number=A#}'), table('Data {#tbl-data number=A#}'),
    table('Data *(continued)* {#tbl-cont number=A2}'), table('Next {#tbl-next number=A#}'),
    table('After the workbook {#tbl-rest number=A6}'), table('Last {#tbl-last number=A#}'),
  ].join('\n\n') + '\n';
  const parent = ['See @fig-first and @tbl-last.', chart('main'), table('Counts {#tbl-main}'), '<!-- include: supplement.md -->'].join('\n\n') + '\n';
  const expected = ['Figure A2', 'Figure A1', 'Table A1', 'Table A2', 'Table A2', 'Table A3', 'Table A6', 'Table A7'];
  for (const source of [parent, supplement]) {
    const preview = createMarkdownItWithPlugin();
    preview.manuscriptEmbedResolver = resolver(supplement);
    const html = preview.render(source, { currentDocument: documentPath });
    const { warnings, xml, docx } = await exported(source, supplement);
    expect(warnings).toEqual([]);
    const all = source === parent ? ['Figure 1', 'Table 1', ...expected] : expected;
    expect(bookmarks(xml).map(([, text]) => text)).toEqual(all);
    expect([...html.matchAll(/(?:<figcaption>|class="manuscript-markdown-table-caption">)([^:]+):/g)].map(m => m[1])).toEqual(all);
    expect(html).toContain('href="#tbl-cont" class="manuscript-markdown-cross-reference">Table A2</a>');
    expect([...xml.matchAll(/ SEQ (\w+) \\r (\d+) /g)].map(m => m.slice(1))).toEqual([
      ['Figure_A', '2'], ['Figure_A', '1'], ['Table_A', '2'], ['Table_A', '6'],
    ]);
    const back = await convertDocx(docx, 'pandoc', { imageFolder: '' });
    if (source === parent) expect(back.markdown).toBe(withImageSize(parent));
    const section = source === parent ? back.markdownFiles?.get('supplement.md') : back.markdown;
    expect(section).toBe(withImageSize(supplement));
    expect(bookmarks((await exported(back.markdown, section)).xml)).toEqual(bookmarks(xml));
  }
});

test('a fixed main number resumes automatically and a local title stays local with custom styles and delimiter', async () => {
  const source = [
    '---\ncrossref:\n  fig-title: Fig.\n  title-delim: "."\nstyles:\n  figure-caption:\n    font-size: 10\n  table-caption:\n    font-style: italic\nfig-cap-location: top\ntbl-cap-location: bottom\n---',
    'See @fig-b and @tbl-a.', chart('a'), chart('b number=5'), chart('c'),
    chart('d number="Diagram S#"'), table('**Group** {#tbl-a number="Diagram S#"}'), chart('e number="Diagram S#"'),
  ].join('\n\n') + '\n';
  const { xml, docx, warnings } = await exported(source);
  expect(warnings).toEqual([]);
  expect(bookmarks(xml).map(([, text]) => text)).toEqual(['Fig. 1', 'Fig. 5', 'Fig. 6', 'Diagram S1', 'Diagram S1', 'Diagram S2']);
  expect(xml).toContain(' SEQ Fig \\r 5 \\* ARABIC ');
  expect(xml).toContain('w:val="MsCustomTableCaption"');
  expect(xml).toContain('w:val="MsCustomFigureCaption"');
  expect(renderWithPlugin(source)).toContain('>Diagram S1. <strong>Group</strong>');
  const back = (await convertDocx(docx, 'pandoc', { imageFolder: '' })).markdown;
  expect(back).toContain('fig-title: Fig.');
  expect(back).toContain('number="Diagram S#"');
  expect(back).toContain('See @fig-b and @tbl-a.');
  expect(bookmarks((await exported(back)).xml)).toEqual(bookmarks(xml));
});

test('an editor can preserve the fixed result without its reset, but stale metadata cannot change a label', async () => {
  const source = ['Compare @tbl-main and @tbl-late.', table('Main {#tbl-main}'),
    table('Supplement {#tbl-late number=A6}'), table('More {#tbl-next number=A#}')].join('\n\n') + '\n';
  const { xml, zip } = await exported(source);
  async function read(changed: string) {
    zip.file('word/document.xml', changed);
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  }
  const saved = xml.replace('SEQ Table_A \\r 6', 'SEQ Table_A');
  expect(saved).not.toBe(xml);
  expect(await read(saved.replace('>Supplement<', '>Edited<'))).toBe(source.replace('Supplement', 'Edited'));
  const moved = await read(xml.replace('SEQ Table_A \\r 6', 'SEQ Other \\r 6'));
  expect(moved).toContain('Table A6: Supplement');
  expect(moved).not.toContain('number=A6');
  for (const changed of [saved.replace('>6</w:t>', '>4</w:t>'), xml.replace('SEQ Table_A \\r 6', 'SEQ Table_A \\r 7'),
    xml.replace('SEQ Table_A \\r 6', 'SEQ Table_A \\c')]) {
    const back = await read(changed);
    expect(back).toContain('{#tbl-main}');
    expect(back).not.toContain('number=');
    expect(back).toContain('Table A7: More');
  }
});

test('distinct series survive case, punctuation and truncation collisions in Word identifiers', async () => {
  const long = 'X'.repeat(39) + '𐐀';
  const source = [chart('local number="Table #"'), table('Main {#tbl-main}'),
    chart('lower number="table. #"'), chart('one number="' + long + ' A#"'), chart('two number="' + long + ' B#"'),
    chart('again number="Table #"')].join('\n\n') + '\n';
  const { xml, docx } = await exported(source);
  const ids = [...xml.matchAll(/ SEQ (\S+) /g)].map(m => m[1]);
  expect(ids[1]).toBe('Table');
  expect(ids[0]).toBe(ids[5]);
  expect(new Set(ids.map(id => id.toLowerCase())).size).toBe(5);
  for (const id of ids) expect(id).toMatch(/^\p{L}[\p{L}\p{N}_]{0,39}$/u);
  const back = (await convertDocx(docx, 'pandoc', { imageFolder: '' })).markdown;
  expect(back).toBe(withImageSize(source));
});

test('an ordinary caption between a plain image and a table keeps its kind even when both titles match', async () => {
  const source = [
    '---\ncrossref:\n  fig-title: Exhibit\n  tbl-title: Exhibit\n---',
    'See @tbl-main and @fig-extra.', '![Plain](chart.png)', table('Rates {#tbl-main}'), chart('extra number=A#'),
  ].join('\n\n') + '\n';
  const { docx } = await exported(source);
  const back = (await convertDocx(docx, 'pandoc', { imageFolder: '' })).markdown;
  expect(back).toContain('See @tbl-main and @fig-extra.');
  expect(back).toContain(': Rates {#tbl-main}');
  expect(back).toContain('#fig-extra width=1 height=1 number=A#');
});

test('invalid numbers warn and use the ordinary counter, unrelated attributes remain text', async () => {
  const source = [chart('bad number=A0'), table('Rates {#tbl-rates number=invalid}'),
    chart('long number="' + 'a'.repeat(65) + ' #"'), table('Other {#tbl-plain other=1}'),
    route.replace('"Diagram #"', '"A6')].join('\n\n');
  const { warnings, xml } = await exported(source);
  expect(warnings.filter(w => w.includes('Invalid number'))).toHaveLength(4);
  expect(warnings.join(' ')).toContain('Invalid number for {#fig-route}');
  expect(bookmarks(xml).map(([, text]) => text)).toEqual(['Figure 1', 'Table 1', 'Figure 2', 'Figure 3']);
  const html = renderWithPlugin(source);
  expect(html).toContain('>Table 1: Rates');
  expect(html).toContain('>Figure 2: ');
  expect(html).toContain('>Figure 3: Routing');
  expect(html).toContain(': Other {#tbl-plain other=1}');
});
