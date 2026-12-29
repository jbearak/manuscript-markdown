import { afterAll, describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import * as fs from 'fs';
import JSZip from 'jszip';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { join } from 'path';
import { citationEnd, crossRefAt, isCitableKey, isCrossRefKey } from './citation-syntax';
import { convertDocx } from './converter';
import { createMarkdownIt, parseMd, type MdRun } from './md-to-docx';
import { convertMdToDocx } from '../test/paper';
import { renderWithPlugin } from './test-helpers';
import { fastestRun, fastestRunAsync, growthOverSixteenfold, growthOverSixteenfoldAsync, GROWTH_LIMIT } from './test-timing';
import { crossRefCompletions, findCrossRefDefinition, findCrossRefProblems, getCrossRefCompletionContext, scanCrossRefLabels, scanCrossRefs, scanNoteReferences } from './lsp/crossref-language';
import { findCitekeyAtOffset, findUsagesForKey, getCompletionContextAtOffset, scanCitationUsages } from './lsp/citekey-language';

// A cross-reference to a figure or a table, as Quarto writes one: @fig-map
// or @tbl-rates, @Fig-map for its title capitalized, and [@fig-map], which
// reads as @fig-map. Export writes Word's REF field to the caption's
// bookmark, which shows its title and number, as Word's Cross-reference
// dialog writes one of "Only label and number"; import reads one back
// where it shows what the caption does; the preview shows its title and
// number, linked to it; the LSP completes, checks and finds the labels.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(tmpdir(), 'cross-references-'));
writeFileSync(join(dir, 'map.png'), PNG);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const FIGURES = '\n\n![A map](map.png){#fig-map}\n\n![B](map.png){#fig-a--b}\n\n![C](map.png){#fig-under_}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n: Rates {#tbl-x}\n';

async function exported(md: string) {
  const { docx, warnings } = await convertMdToDocx(md, { sourceDir: dir });
  const zip = await JSZip.loadAsync(docx);
  const document = await zip.file('word/document.xml')!.async('string');
  const body = document.slice(document.indexOf('<w:body>'), document.indexOf('<w:sectPr'))
    .replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '<TABLE/>')
    .replace(/<w:drawing>[\s\S]*?<\/w:drawing>/g, '<DRAWING/>')
    .replace(/ w14:paraId="[^"]*" w14:textId="[^"]*" w:rsidR="[^"]*" w:rsidRDefault="[^"]*"/g, '');
  const footnotes = await zip.file('word/footnotes.xml')?.async('string');
  return { docx, body, footnotes, warnings };
}

const imported = async (docx: Uint8Array) => (await convertDocx(docx)).markdown;
/** Markdown `md`, with the figures and the table it refers to, as it comes back, to the figures */
async function trip(md: string): Promise<string> {
  const back = await imported((await convertMdToDocx(md + FIGURES, { sourceDir: dir })).docx);
  return back.slice(0, back.indexOf('![A map]')).trimEnd();
}

/** The Markdown `md` comes back as after each of two round trips, with
 *  the figures and the table it refers to, and the text Word shows of it
 *  each time, as its first paragraph's runs, the result of a REF field as
 *  `<REF bookmark: result>` */
async function twoTrips(md: string): Promise<Array<{ md: string; word: string }>> {
  const trips: Array<{ md: string; word: string }> = [];
  let source = md + FIGURES;
  for (let k = 0; k < 2; k++) {
    const { docx } = await convertMdToDocx(source, { sourceDir: dir });
    const document = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const paragraph = /<w:p[ >][\s\S]*?<\/w:p>/.exec(document.slice(document.indexOf('<w:body>')))![0];
    const word = paragraph.replace(/<w:instrText[^>]*> REF (\S+)[^<]*<\/w:instrText>/g, '\u0002REF $1: ').replace(/<w:fldChar w:fldCharType="end"\/>/g, '\u0003')
      .replace(/<[^>]+>/g, '').replace(/\u0002/g, '<').replace(/\u0003/g, '>');
    source = await imported(docx);
    trips.push({ md: source.slice(0, source.indexOf('![A map]')).trimEnd(), word: decodeXml(word) });
  }
  return trips;
}
const decodeXml = (xml: string) => xml.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** A REF field to `bookmark`, showing `shown` */
function refField(bookmark: string, shown: string, switches = ' \\h', rPr = ''): string {
  return '<w:r>' + rPr + '<w:fldChar w:fldCharType="begin"/></w:r><w:r>' + rPr + '<w:instrText xml:space="preserve"> REF ' + bookmark + switches + ' </w:instrText></w:r><w:r>' + rPr + '<w:fldChar w:fldCharType="separate"/></w:r><w:r>' + rPr + '<w:t>' + shown + '</w:t></w:r><w:r>' + rPr + '<w:fldChar w:fldCharType="end"/></w:r>';
}

describe('exporting a cross-reference', () => {
  it('writes a REF field to the caption\'s bookmark, showing its title and number, in the reference\'s formatting', async () => {
    const { body, warnings } = await exported('See @fig-map, **[@tbl-x]** and @Fig-map.' + FIGURES);
    expect(warnings).toEqual([]);
    expect(body).toContain('<w:r><w:t xml:space="preserve">See </w:t></w:r>' + refField('fig_map', 'Figure 1') + '<w:r><w:t xml:space="preserve">, </w:t></w:r>');
    expect(body).toContain(refField('tbl_x', 'Table 1', ' \\h', '<w:rPr><w:b/></w:rPr>'));
    expect(body).toContain(refField('fig_map', 'Figure 1', ' \\h \\* FirstCap'));
    // The caption's bookmark covers its title and number
    expect(body).toContain('<w:bookmarkStart w:id="0" w:name="fig_map"/><w:r><w:t xml:space="preserve">Figure </w:t></w:r>');
  });

  it('refers to a figure after it, as to one before, by the document\'s order of figures', async () => {
    const { body } = await exported('![First](map.png){#fig-one}\n\nSee @fig-two and @fig-one.\n\n![Second](map.png){#fig-two}\n');
    expect(body).toContain(refField('fig_two', 'Figure 2'));
    expect(body).toContain(refField('fig_one', 'Figure 1'));
  });

  it('shows the frontmatter\'s title, capitalized for @Fig-', async () => {
    const { body } = await exported('---\ncrossref:\n  fig-title: fig.\n---\n\n@Fig-map and @fig-map.\n\n![A map](map.png){#fig-map}\n');
    expect(body).toContain(refField('fig_map', 'Fig. 1', ' \\h \\* FirstCap'));
    expect(body).toContain(refField('fig_map', 'fig. 1'));
  });

  it('writes a reference to a label no figure or table has as text, and warns', async () => {
    const { body, warnings } = await exported('See @fig-none and [@tbl-none].' + FIGURES);
    expect(body).toContain('<w:r><w:t>@fig-none</w:t></w:r>');
    expect(body).toContain('<w:r><w:t>[@tbl-none]</w:t></w:r>');
    expect(warnings).toEqual([
      'Cross-reference @fig-none has no figure or table labeled {#fig-none}, so Word gets it as text.',
      'Cross-reference @tbl-none has no figure or table labeled {#tbl-none}, so Word gets it as text.',
    ]);
  });

  it('writes a citation\'s brackets with a cross-reference among other text as text, and warns', async () => {
    const { body, warnings } = await exported('A [-@fig-map], [see @fig-map, p. 2] and [@a; @fig-map].' + FIGURES);
    expect(body).toContain('<w:r><w:t>[-@fig-map]</w:t></w:r>');
    expect(body).toContain('<w:r><w:t>[see @fig-map, p. 2]</w:t></w:r>');
    expect(body).toContain('<w:r><w:t>[@a; @fig-map]</w:t></w:r>');
    expect(body).not.toContain('REF ');
    expect(body).not.toContain('ZOTERO');
    expect(warnings).toContain('The citation [-@fig-map] has a cross-reference in it, which Word gets as text: a cross-reference is @fig-label or [@fig-label] alone, of a figure, or @tbl-label of a table.');
    expect(warnings).toHaveLength(3);
  });

  it('keeps an email address, an escaped @, code and a link\'s text as text', async () => {
    const { body, warnings } = await exported('Mail me@fig-map.org, \\@fig-map, `@fig-map`, [see @fig-map](https://x.org), a/@fig-map and x.@fig-map.' + FIGURES);
    expect(body).not.toContain('REF ');
    expect(warnings).toEqual([]);
  });

  it('reads a key as Pandoc does, to its last letter or digit, and a label after an opening mark', async () => {
    const { body } = await exported('(@fig-map). "@fig-map" @fig-map\'s, @fig-map: and @tbl-x.' + FIGURES);
    expect(body.match(/REF fig_map \\h/g)).toHaveLength(4);
    expect(body).toContain('REF tbl_x \\h');
  });

  it('reads a reference after a paragraph break in a substitution, which the preview splits at', () => {
    const md = 'A {~~x\n\ny~>z~~} see @fig-map.\n\n![m](a.png){#fig-map}\n';
    expect(scanCrossRefs(md).map(usage => [usage.start, md.slice(usage.start, usage.end)])).toEqual([[md.indexOf('@fig-map'), '@fig-map']]);
  });

  it('reads each reference in a paragraph the preview splits at a change\'s paragraph break where it is', () => {
    // As the same reference after it, past where the split moved the
    // first, would otherwise take its place
    for (const text of [
      'A {~~x\n\n@fig-map~>x @fig-map~~} B',
      'A {--x\n\n@fig-map--} @fig-map B',
      'A {++x\n\n@fig-map++} @fig-map B',
      '{++# H\n\n@fig-map++} @fig-map',
    ]) {
      const md = text + '\n\n![m](a.png){#fig-map}\n';
      const expected = [...text.matchAll(/@fig-map/g)].map(match => match.index);
      expect(scanCrossRefs(md).map(usage => usage.start)).toEqual(expected);
    }
  });

  it('reads a key no label can be as text, as Markdown reads it, and the rest of its line so', async () => {
    const md = '@fig-a.b and @fig-map<sup>2</sup> and @fig-caf\u00e9 and [@fig-a.b] and [@fig-a\\_b] and @fig-map.';
    const { body, warnings } = await exported(md + FIGURES);
    expect(body.match(/REF fig_map \\h/g)).toHaveLength(1);
    expect(body).toContain('<w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t>');
    expect(warnings.filter(warning => warning.startsWith('Cross-reference '))).toEqual([]);
    expect(warnings).toContain('The citation [@fig-a.b] has a cross-reference in it, which Word gets as text: a cross-reference is @fig-label or [@fig-label] alone, of a figure, or @tbl-label of a table.');
    // Its escapes read, as in other text
    expect(body).toContain('[@fig-a_b]');
    expect(scanCrossRefs(md).map(usage => usage.form + ' ' + md.slice(usage.start, usage.end))).toEqual(['literal [@fig-a.b]', 'literal [@fig-a\\_b]', 'bare @fig-map']);
    expect(renderWithPlugin(md + FIGURES).match(/manuscript-markdown-cross-reference/g)).toHaveLength(1);
  });

  it('writes a tracked one\'s field in the change, its instruction deleted in a deletion', async () => {
    const { body } = await exported('Added {++@fig-map++} and cut {--@tbl-x--}.' + FIGURES);
    expect(body).toMatch(/<w:ins [^>]*>(?:<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r>)<w:r><w:instrText xml:space="preserve"> REF fig_map \\h <\/w:instrText><\/w:r>/);
    expect(body).toContain('<w:delInstrText xml:space="preserve"> REF tbl_x \\h </w:delInstrText>');
    expect(body).toContain('<w:delText>Table 1</w:delText>');
  });

  it('records a quote\'s start, with a reference to a label nothing has, as the text Word shows', async () => {
    const identities = async (md: string) => {
      const { docx } = await convertMdToDocx(md, { sourceDir: dir });
      const custom = await (await JSZip.loadAsync(docx)).file('docProps/custom.xml')!.async('string');
      return custom.match(/MANUSCRIPT_BLOCKQUOTE_IDENTITIES_1"><vt:lpwstr>([^<]*)/)?.[1];
    };
    const recorded = await identities('> [!NOTE]\n> @tbl-none here\n\nText.\n\n> [!NOTE]\n> @fig-none\n>\n> Second.\n');
    expect(recorded).toBeDefined();
    expect(recorded).toBe(await identities('> [!NOTE]\n> \\@tbl-none here\n\nText.\n\n> [!NOTE]\n> \\@fig-none\n>\n> Second.\n'));
  });

  it('goes to the first of two figures labeled alike, and warns', async () => {
    const { body, warnings } = await exported('@fig-map\n\n![One](map.png){#fig-map}\n\n![Two](map.png){#fig-map}\n');
    expect(body).toContain(refField('fig_map', 'Figure 1'));
    expect(warnings).toContain('More than one figure or table is labeled {#fig-map}; its cross-references go to the first.');
  });

  it('writes one in a note, and one in a table\'s cell', async () => {
    const { body, footnotes } = await exported('Text.[^1]\n\n[^1]: See @fig-map.\n\n| h |\n|---|\n| @tbl-x |\n' + FIGURES);
    expect(footnotes).toContain(refField('fig_map', 'Figure 1'));
    expect(body).toContain('<TABLE/>');
    const { docx } = await exported('| h |\n|---|\n| @tbl-x |\n' + FIGURES);
    const document = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(document).toContain(' REF tbl_x \\h ');
  });

  it('writes one in a caption as its Markdown, which Word reads no field in, and warns', async () => {
    const { body, warnings } = await exported('![As @fig-map](map.png){#fig-b}' + FIGURES);
    expect(body).not.toContain('REF ');
    expect(warnings).toContain('The caption of figure {#fig-b} has a cross-reference, a note, a tracked change, a line break or an image, which Word gets as its Markdown, as text, in its caption.');
  });

  it('cites no key of a cross-reference\'s', () => {
    expect(isCrossRefKey('fig-map')).toBe(true);
    expect(isCrossRefKey('Tbl-x')).toBe(true);
    expect(isCrossRefKey('fig-')).toBe(false);
    expect(isCrossRefKey('figure')).toBe(false);
    expect(isCitableKey('fig-map')).toBe(false);
    expect(isCitableKey('smith2020')).toBe(true);
    const md = createMarkdownIt();
    const state = { src: '[@fig-map] [see @tbl-x] [@smith]', md, env: {} };
    expect(citationEnd(state, 0)).toBe(-1);
    expect(citationEnd(state, 11)).toBe(-1);
    expect(citationEnd(state, 24)).toBe(31);
    const runs = parseMd('[@fig-map] and [@smith]')[0].runs;
    expect(runs.map(run => run.type)).toEqual(['text', 'text', 'citation']);
    expect(runs[0].crossRef).toEqual({ key: 'fig-map', form: 'bracket' });
  });
});

describe('importing a cross-reference', () => {
  it.each([
    ['a bare one', 'See @fig-map, and @tbl-x.'],
    ['a capitalized one', '@Fig-map shows it.'],
    ['one in formatting', '**see @fig-map** and *@tbl-x* and <u>@fig-map</u>, ~~@fig-map~~, ==@fig-map==.'],
    ['one in tracked changes', 'Added {++@fig-map++}, cut {--@fig-map--} and {~~@fig-map~>@tbl-x~~}.'],
    ['one in a comment\'s range', '{==@fig-map==}{>>Which?<<} and {==see @tbl-x==}{>>Yes<<}.'],
    ['one in punctuation', 'See (@fig-map) and "@fig-map", @fig-map\'s, @fig-map: x.'],
    ['one whose label isn\'t a whole key, in brackets', 'See [@fig-a--b] and [@fig-under_].'],
    ['one in a list and a heading', '# On @tbl-x\n\n- item @fig-map'],
    ['one in a quote', '> Quote @fig-map here.'],
    ['one in a pipe table\'s cell', '| a | b |\n| --- | --- |\n| @fig-map | x [@fig-map]a |'],
    ['one in a grid table\'s cell', '+----------+-----+\n| a        | b   |\n+==========+=====+\n| @fig-map | x   |\n|          |     |\n| more     |     |\n+----------+-----+'],
    ['one in an HTML table\'s cell, which is text', '<table>\n  <tr>\n    <td>\n      <p>See @fig-map</p>\n    </td>\n  </tr>\n</table>'],
    ['an escaped @ and an email address', 'Not \\@fig-map, nor [\\@fig-map], nor a@fig-map.org.'],
    ['one in code and a link\'s text', '`@fig-map` and [link @fig-map](https://x.org).'],
    ['an unknown label and a citation\'s brackets with one', '@fig-none and [-@fig-map].'],
  ])('round trips %s', async (_name, md) => {
    expect(await trip(md)).toBe(md);
  });

  it('keeps a reference in brackets of Word\'s text bracketed, which export would read in a citation\'s otherwise', async () => {
    for (const md of ['[a [@tbl-x] b]', '[see [@fig-map] more]', '[[@fig-map]]']) {
      const trips = await twoTrips(md);
      expect(trips.map(trip => trip.md)).toEqual([md, md]);
      expect(trips[1].word).toBe(trips[0].word);
      expect(trips[0].word).toContain('<REF ');
    }
  });

  it('keeps references side by side bracketed, as export reads them, with no bracket of their own escaped', async () => {
    for (const md of ['[@tbl-x][@tbl-x]', 'See [@fig-map][@tbl-x].']) {
      const trips = await twoTrips(md);
      expect(trips.map(trip => trip.md)).toEqual([md, md]);
      expect(trips[0].word.match(/<REF /g)?.length).toBe(2);
      expect(trips[1].word).toBe(trips[0].word);
    }
  });

  it('brackets a reference whose key the Markdown after it would go on with, or whose @ the code before it would take', async () => {
    for (const md of ['[@fig-map]<u>u</u>', '[@fig-map]<sup>2</sup> x', '`c`[@fig-map]', 'a\\\\[@fig-map]', '*a*[@fig-map]*b*']) {
      const trips = await twoTrips(md);
      expect(trips.map(trip => trip.md)).toEqual([md, md]);
      expect(trips[0].word).toContain('<REF fig_map: Figure 1>');
    }
  });

  it('keeps a reference beside a comment that marks a point, whose mark ends any text before it', async () => {
    for (const md of ['me{>>c<<}@tbl-x', '@tbl-x{>>c<<}abc', '- a{>>c<<}@fig-map and `c`{>>d<<}@tbl-x']) {
      const trips = await twoTrips(md);
      expect(trips.map(trip => trip.md)).toEqual([md, md]);
      expect(trips[1].word).toBe(trips[0].word);
      expect(trips[0].word).toContain('<REF ');
    }
  });

  it('escapes the @ of text whose key, once its escapes are written, is a label the document has', async () => {
    for (const [md, back] of [['@tbl-x_ and @tbl-x.y', '\\@tbl-x\\_ and @tbl-x.y'], ['[@tbl-x_]', '[\\@tbl-x\\_]']]) {
      const trips = await twoTrips(md);
      expect(trips.map(trip => trip.md)).toEqual([back, back]);
      expect(trips.map(trip => trip.word)).toEqual([md, md]);
    }
  });

  it('escapes the @ of text with the label of a caption Word has no bookmark in', async () => {
    const { docx } = await convertMdToDocx('See \\@tbl-rates.\n\n| a |\n|---|\n| 1 |\n\n: Rates {#tbl-x}\n', { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    const document = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', document.replace(/<w:bookmark(?:Start|End) [^>]*\/>/g, ''));
    const custom = await zip.file('docProps/custom.xml')?.async('string');
    if (custom) zip.file('docProps/custom.xml', custom.replace(/<property [^>]*name="MANUSCRIPT_CAPTION_LABELS[^"]*">[\s\S]*?<\/property>/g, ''));
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back).toContain(': Rates {#tbl-rates}');
    expect(back.slice(0, back.indexOf('\n'))).toBe('See \\@tbl-rates.');
    const again = await exported(back);
    expect(again.body).not.toContain('REF ');
    expect(again.body).toContain('See @tbl-rates.');
  });

  it('reads [@fig-map] back as @fig-map, and brackets one whose text would take its @', async () => {
    expect(await trip('See [@fig-map].')).toBe('See @fig-map.');
    expect(await trip('A word@fig-map is text.')).toBe('A word@fig-map is text.');
  });

  it('writes Word\'s REF field in a cell only an HTML table holds as its text, and one in another\'s as a reference', async () => {
    const md = '<table>\n  <tr>\n    <td colspan="2"><p>X</p></td>\n  </tr>\n  <tr>\n    <td><p>See Y</p></td>\n    <td><p>b</p></td>\n  </tr>\n</table>\n';
    const { docx } = await convertMdToDocx(md + FIGURES, { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    const document = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', document.replace('<w:r><w:t>X</w:t></w:r>', refField('fig_map', 'Figure 1')));
    const merged = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(merged).toContain('<td colspan="2">\n      <p>Figure 1</p>');
    // A table that merges no cells is one that holds the reference
    const { docx: plain } = await convertMdToDocx('<table>\n  <tr>\n    <td><p>See Y</p></td>\n    <td><p>b</p></td>\n  </tr>\n</table>\n' + FIGURES, { sourceDir: dir });
    const plainZip = await JSZip.loadAsync(plain);
    const plainDocument = await plainZip.file('word/document.xml')!.async('string');
    plainZip.file('word/document.xml', plainDocument.replace('<w:r><w:t>See Y</w:t></w:r>', '<w:r><w:t xml:space="preserve">See </w:t></w:r>' + refField('fig_map', 'Figure 1')));
    const back = await imported(await plainZip.generateAsync({ type: 'uint8array' }));
    expect(back).toContain('| See @fig-map | b   |');
  });

  it('reads one in a note back', async () => {
    const back = await imported((await convertMdToDocx('Text.[^1]\n\n[^1]: See @fig-map and [@tbl-x].' + FIGURES, { sourceDir: dir })).docx);
    expect(back).toContain('[^1]: See @fig-map and @tbl-x.');
  });

  it('reads one back in a note with a picture, which import reads again with its images', async () => {
    const back = await imported((await convertMdToDocx('Text.[^1]\n\n[^1]: ![dot](map.png) See @fig-map.' + FIGURES, { sourceDir: dir })).docx);
    expect(back).toContain('See @fig-map.');
  });

  it('escapes Word\'s text that reads as a reference to a label the document has, but no other', async () => {
    const md = 'See @fig-map and @fig-none.' + FIGURES;
    const { docx } = await convertMdToDocx(md, { sourceDir: dir });
    // Word's text, with the field taken out
    const zip = await JSZip.loadAsync(docx);
    const document = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', document.replace(/<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r>[\s\S]*?<w:fldChar w:fldCharType="end"\/><\/w:r>(?=<w:r><w:t xml:space="preserve"> and)/, '<w:r><w:t>@fig-map</w:t></w:r>'));
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.slice(0, back.indexOf('\n'))).toBe('See \\@fig-map and @fig-none.');
  });

  it('leaves a REF field\'s result as text where it shows other than its caption\'s title and number', async () => {
    const { docx } = await convertMdToDocx('See @fig-map.' + FIGURES, { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    const document = await zip.file('word/document.xml')!.async('string');
    // As Word shows a field not updated since the figures moved
    zip.file('word/document.xml', document.replace('<w:t>Figure 1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>', '<w:t>Figure 2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'));
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.slice(0, back.indexOf('\n'))).toBe('See Figure 2.');
  });

  it('reads a REF field to a Word bookmark in the caption, as Word\'s dialog writes one, and its switches', async () => {
    const { docx } = await convertMdToDocx('See X and Y and Z.' + FIGURES, { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    let document = await zip.file('word/document.xml')!.async('string');
    // Word's own bookmark around the caption's title and number
    document = document.replace('<w:bookmarkStart w:id="0" w:name="fig_map"/>', '<w:bookmarkStart w:id="0" w:name="fig_map"/><w:bookmarkStart w:id="90" w:name="_Ref123456"/>')
      .replace('<w:bookmarkEnd w:id="0"/>', '<w:bookmarkEnd w:id="0"/><w:bookmarkEnd w:id="90"/>')
      .replace('<w:t>See X and Y and Z.</w:t></w:r>', '<w:t xml:space="preserve">See </w:t></w:r>' + refField('_Ref123456', 'Figure 1', ' \\h  \\* MERGEFORMAT')
        + '<w:r><w:t xml:space="preserve"> and </w:t></w:r>' + refField('_Ref123456', 'Figure 1', ' \\p \\h') + '<w:r><w:t xml:space="preserve"> and </w:t></w:r>' + refField('_REF123456', 'Figure 1', '') + '<w:r><w:t>.</w:t></w:r>');
    zip.file('word/document.xml', document);
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    // \p, which adds "above" or "below", isn't one
    expect(back.slice(0, back.indexOf('\n'))).toBe('See @fig-map and Figure 1 and @fig-map.');
  });
});

describe('previewing a cross-reference', () => {
  it('shows its title and number, linked to its figure or table', () => {
    const html = renderWithPlugin('See @fig-map, [@tbl-x], @Fig-map and @fig-none.' + FIGURES);
    expect(html).toContain('See <a href="#fig-map" class="manuscript-markdown-cross-reference">Figure 1</a>, <a href="#tbl-x" class="manuscript-markdown-cross-reference">Table 1</a>, <a href="#fig-map" class="manuscript-markdown-cross-reference">Figure 1</a> and <span class="mm-missing-value" title="No figure or table is labeled {#fig-none}">?@fig-none</span>.');
  });

  it('shows a citation\'s brackets with one among other text as text, and the frontmatter\'s title', () => {
    expect(renderWithPlugin('A [-@fig-map] b' + FIGURES)).toContain('<p>A [-@fig-map] b</p>');
    expect(renderWithPlugin('---\ncrossref:\n  fig-title: fig.\n---\n\n@Fig-map and @fig-map\n\n![A](map.png){#fig-map}\n')).toContain('>Fig. 1</a> and <a href="#fig-map" class="manuscript-markdown-cross-reference">fig. 1</a>');
  });

  it('writes one in an image\'s alt text as export does, as written, but links one in a figure\'s caption', async () => {
    for (const alt of ['See @fig-map', 'See [@fig-map] and @tbl-none', 'See [see @fig-map] x']) {
      const md = '![' + alt + '](map.png)' + FIGURES;
      const { docx } = await convertMdToDocx(md, { sourceDir: dir });
      const document = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
      expect(document).toContain('descr="' + alt + '"');
      expect(renderWithPlugin(md)).toContain('alt="' + alt + '"');
    }
    const html = renderWithPlugin('![As @fig-map](map.png){#fig-x}' + FIGURES);
    expect(html).toContain('alt="As @fig-map"');
    expect(html).toContain('As <a href="#fig-map" class="manuscript-markdown-cross-reference">Figure 2</a>');
  });

  it('reads them as export does', () => {
    const reads = (runs: MdRun[] | undefined): boolean => !!runs?.some(run => run.crossRef && run.crossRef.form !== 'literal' || reads(run.innerRuns));
    for (const md of ['Mail me@fig-map.org', '`@fig-map`', '[see @fig-map](https://x.org)', '\\@fig-map', 'x.@fig-map', '{++@fig-map++}', '==@fig-map==']) {
      const exportReads = reads(parseMd(md)[0].runs);
      expect(renderWithPlugin(md + FIGURES).includes('cross-reference')).toBe(exportReads);
    }
  });
});

describe('the LSP and cross-references', () => {
  const doc = '---\ntitle: "@fig-map"\n---\n\nSee @fig-map, [@tbl-x], @fig-none, [-@fig-map] and `@fig-code`.\n\n![A](map.png){#fig-map}\n\n![B](map.png){#fig-map width=50%}\n\n| a |\n|---|\n| 1 |\n\n: Rates {#tbl-x}\n';

  it('reads the labels and the references outside code and the frontmatter', () => {
    expect(scanCrossRefLabels(doc).map(label => label.label)).toEqual(['fig-map', 'fig-map', 'tbl-x']);
    expect(scanCrossRefs(doc).map(usage => [usage.form, usage.key, doc.slice(usage.start, usage.end)])).toEqual([
      ['bare', 'fig-map', '@fig-map'],
      ['bracket', 'tbl-x', '@tbl-x'],
      ['bare', 'fig-none', '@fig-none'],
      ['literal', '', '[-@fig-map]'],
    ]);
  });

  it('warns of a label no figure or table has, one more than one has, and a citation\'s brackets with one', () => {
    expect(findCrossRefProblems(doc).map(problem => [doc.slice(problem.start, problem.end), problem.message])).toEqual([
      ['@fig-none', 'No figure or table is labeled {#fig-none}, so Word gets @fig-none as text.'],
      ['[-@fig-map]', 'A cross-reference in a citation\'s brackets with other text, as [-@fig-x], [see @fig-x] or [@fig-a; @fig-b], is text in Word: write @fig-x or [@fig-x] alone.'],
      ['fig-map', 'Another figure or table is labeled {#fig-map} before this one; its cross-references go to the first.'],
    ]);
  });

  it('completes a label after an @ that can start a reference, capitalized after @Fig-', () => {
    const at = (text: string) => getCrossRefCompletionContext(text, text.length);
    // In a paragraph of its own, after the table's caption
    const labels = (text: string) => { const context = at(doc + '\n' + text); return context ? crossRefCompletions(doc + '\n' + text, context) : undefined; };
    expect(labels('See @')).toEqual(['fig-map', 'tbl-x']);
    expect(labels('See @fig-')).toEqual(['fig-map']);
    expect(labels('See [@t')).toEqual(['tbl-x']);
    expect(labels('See @Fig-m')).toEqual(['Fig-map']);
    expect(labels('{++@fig')).toEqual(['fig-map']);
    expect(labels('me@fig-')).toBeUndefined();
    expect(labels('See @smith')).toBeUndefined();
  });

  it('reads a label only where export captions a figure or a table with it', () => {
    const md = 'See @fig-x, @fig-l, @tbl-q and @fig-ok.\n\nText {#fig-x}\n\n- ![In a list](map.png){#fig-l}\n\n> | a |\n> |---|\n> | 1 |\n>\n> : In a quote {#tbl-q}\n\n![Alt {#fig-ok}](map.png){#fig-ok}\n';
    expect(scanCrossRefLabels(md).map(label => [label.label, md.slice(label.start - 2, label.end + 1)])).toEqual([['fig-ok', '{#fig-ok}']]);
    expect(scanCrossRefLabels(md)[0].start).toBe(md.lastIndexOf('{#fig-ok}') + 2);
    expect(findCrossRefProblems(md).map(problem => md.slice(problem.start, problem.end))).toEqual(['@fig-x', '@fig-l', '@tbl-q']);
    const context = getCrossRefCompletionContext(md + '\n@', md.length + 2)!;
    expect(crossRefCompletions(md + '\n@', context)).toEqual(['fig-ok']);
    expect(findCrossRefDefinition(md, md.indexOf('@fig-x') + 2)).toBeUndefined();
  });

  it('finds a reference\'s figure', () => {
    const offset = doc.indexOf('@fig-map,') + 3;
    const definition = findCrossRefDefinition(doc, offset)!;
    expect(doc.slice(definition.start - 2, definition.end + 1)).toBe('{#fig-map}');
    expect(definition.start).toBe(doc.indexOf('{#fig-map}') + 2);
    expect(findCrossRefDefinition(doc, doc.indexOf('@fig-none') + 2)).toBeUndefined();
  });

  it('uses the source line of a caption after CR as well as CRLF', () => {
    const md = 'See @fig-a.\r\r![A](a.png){#fig-a}\r\n';
    expect(findCrossRefProblems(md)).toEqual([]);
    expect(findCrossRefDefinition(md, 5)?.start).toBe(md.lastIndexOf('fig-a'));
  });

  it('looks up successive definitions without walking the manuscript for each', () => {
    const time = (n: number) => {
      const md = Array.from({ length: n }, (_, i) => 'See @fig-' + i + '.\n\n![A](a.png){#fig-' + i + '}\n\n').join('');
      const offsets = [...md.matchAll(/@fig-/g)].map(m => m.index);
      findCrossRefDefinition(md, offsets[0]);
      let found = 0;
      const ms = fastestRun(() => {
        found = 0;
        for (const offset of offsets) if (findCrossRefDefinition(md, offset)) found++;
      });
      expect(found).toBe(n);
      return ms;
    };
    expect(growthOverSixteenfold(time, 32)).toBeLessThan(GROWTH_LIMIT);
  });

  it('reads no citation key in a cross-reference, nor in brackets with one, wherever it is in them and over lines', () => {
    expect(scanCitationUsages('[@fig-map] [@smith; @tbl-x] [@jones]').map(usage => usage.key)).toEqual(['jones']);
    expect(getCompletionContextAtOffset('See @', 5)).toBeDefined();
    // Export reads each as text, as it reads a citation's brackets with a
    // cross-reference's key where a citation reads a key
    for (const md of ['[@smith, see @fig-map]', '[@smith; @jones, p. 2 @fig-a]', '[@smith, see [@fig-map]]', '[text [@smith, @fig-a]', '[@smith;\n@fig-a]', '- [@smith;\n  @fig-a]']) {
      expect(parseMd(md).flatMap(token => token.runs ?? []).some(run => run.type === 'citation')).toBe(false);
      expect(scanCitationUsages(md)).toEqual([]);
      expect(findUsagesForKey(md, 'smith')).toEqual([]);
      expect(findCitekeyAtOffset(md, md.indexOf('smith'))).toBeUndefined();
    }
    expect(scanCitationUsages('[@smith] [@jones, see @fig-a]').map(usage => usage.key)).toEqual(['smith']);
    expect(scanCitationUsages('[@smith;\n\n@fig-a]').map(usage => usage.key)).toEqual(['smith']);
  });

  it('reads none where export reads none: in HTML, an equation or an image\'s alt text', () => {
    for (const md of ['<!-- @fig-old -->', 'x <!-- @fig-old --> y', '<table><tr><td>@fig-old</td></tr></table>', '<span title="@fig-old">x</span>',
      'A $@fig-old$ b', '$$\n@fig-old\n$$', '\\begin{equation}\n@fig-old\n\\end{equation}', '![See @fig-old](map.png)', '<a href="x">@fig-old</a>', 'A {>>see @fig-old<<} b']) {
      expect(scanCrossRefs(md)).toEqual([]);
      expect(findCrossRefProblems(md)).toEqual([]);
    }
    expect(findCrossRefProblems('<u>@fig-old</u>').map(problem => problem.message)).toEqual(['No figure or table is labeled {#fig-old}, so Word gets @fig-old as text.']);
  });

  it('reads one in a note\'s definition, as export does, though markdown-it would read a link\'s definition there', () => {
    const md = 'Text.[^1]\n\n[^1]: @fig-a and [@tbl-b;\n    @tbl-c]\n\n    Then @fig-d.\n\n        code @fig-e\n\nAfter @fig-f\n';
    expect(scanCrossRefs(md).map(usage => [usage.form, md.slice(usage.start, usage.end)])).toEqual([
      ['bare', '@fig-a'], ['literal', '[@tbl-b;\n    @tbl-c]'], ['bare', '@fig-d'], ['bare', '@fig-f'],
    ]);
  });

  it('reads a citation\'s brackets over lines as export does, and the quote export ends', () => {
    const literal = (md: string) => scanCrossRefs(md).map(usage => [usage.form, md.slice(usage.start, usage.end)]);
    expect(literal('See [@tbl-a;\n@tbl-b].')).toEqual([['literal', '[@tbl-a;\n@tbl-b]']]);
    expect(literal('- See [@tbl-a;\n  @tbl-b].')).toEqual([['literal', '[@tbl-a;\n  @tbl-b]']]);
    expect(literal('> See [@tbl-a;\r\n> @tbl-b].')).toEqual([['literal', '[@tbl-a;\r\n> @tbl-b]']]);
    expect(findCrossRefProblems('See [@tbl-a;\n@tbl-b].').map(problem => problem.message)).toEqual(['A cross-reference in a citation\'s brackets with other text, as [-@fig-x], [see @fig-x] or [@fig-a; @fig-b], is text in Word: write @fig-x or [@fig-x] alone.']);
    // Export ends the quote before the line with no >
    expect(literal('> See [@tbl-a;\nb @tbl-b]')).toEqual([['bare', '@tbl-a'], ['bare', '@tbl-b']]);
  });

  it('locates repeated references in pipe cells in order even without a final pipe', () => {
    const table = 'A | B | C\r\n---|---|---\r\n';
    const figures = table + '@fig-a | @fig-b | See @fig-a';
    const notes = table + '[^a] | [^b] | See [^a]';
    expect(scanCrossRefs(figures).map(ref => ref.start)).toEqual([0, 9, 22].map(i => table.length + i));
    expect(scanNoteReferences(notes).map(ref => ref.start)).toEqual([0, 7, 18].map(i => table.length + i));
    const pipes = table + 'A \\| B | $@fig-a$ \\| @fig-a | @fig-b';
    expect(scanCrossRefs(pipes).map(ref => ref.start)).toEqual([pipes.lastIndexOf('@fig-a'), pipes.indexOf('@fig-b')]);
    const literal = table + 'x | [see @fig-a; a \\| b] | y';
    expect(scanCrossRefs(literal).map(ref => literal.slice(ref.start, ref.end))).toEqual(['[see @fig-a; a \\| b]']);
  });

  it('limits the search for a pipe cell with an escape to its row', () => {
    const time = (n: number) => {
      const text = 'See @fig-map\n\n|Header|Values|\n|---|---|\n' + '|Drug A \\| Drug B | Open label, random assignment |\n'.repeat(n);
      scanCrossRefs(text); // Reuse the parse, as when looking up references on hover.
      return fastestRun(() => scanCrossRefs(text));
    };
    expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('finds each reference where it is, not where the same text is in code, HTML or another cell', () => {
    const at = (md: string) => scanCrossRefs(md).map(usage => usage.start);
    expect(at('`@fig-a` and @fig-a')).toEqual([13]);
    expect(at('x <!-- @fig-a --> @fig-a')).toEqual([18]);
    expect(at('![@fig-a](map.png) @fig-a')).toEqual([19]);
    expect(at('[x @fig-a](y) @fig-a')).toEqual([14]);
    expect(at('$@fig-a$ @fig-a')).toEqual([9]);
    expect(at('| a | b |\n|---|---|\n| `@fig-a` | @fig-a |\n| @fig-a | @fig-a |')).toEqual([33, 44, 53]);
    expect(at('# `@fig-a` @fig-a ##')).toEqual([11]);
    expect(at('> > @fig-a\r\n> > b @fig-a')).toEqual([4, 18]);
  });
});

describe('the grammar and cross-references', () => {
  const grammar = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'syntaxes', 'manuscript-markdown.json'), 'utf-8'));
  const patterns = ['cross_reference', 'cross_reference_in_citation', 'cross_reference_bare']
    .map(name => grammar.repository[name] as { match: string; captures?: Record<string, { name?: string }> })
    .map(pattern => ({ regex: new RegExp(pattern.match, 'gdu'), captures: pattern.captures ?? {} }));
  const KEY_SCOPE = 'support.function.cross-reference.manuscript-markdown';

  /** The keys the grammar colors in `line`, as vscode-textmate scans its
   *  patterns: from where the last match ended, the earliest match, of
   *  the patterns in their order where they tie. A citation's brackets
   *  are no matter, as the grammar is injected into them before their own
   *  patterns, and begin none with a cross-reference's key in them. */
  const coloredKeys = (line: string): string[] => {
    const keys: string[] = [];
    for (let at = 0; at < line.length;) {
      let best: RegExpExecArray | null = null;
      let bestPattern: (typeof patterns)[number] | undefined;
      for (const pattern of patterns) {
        pattern.regex.lastIndex = at;
        const match = pattern.regex.exec(line);
        if (match && (!best || match.index < best.index)) {
          best = match;
          bestPattern = pattern;
        }
      }
      if (!best || !bestPattern) break;
      const key = Object.entries(bestPattern.captures).filter(([, capture]) => capture.name === KEY_SCOPE)
        .map(([group]) => best![Number(group)] ?? '').join('').replace(/^@/, '');
      if (key) keys.push(key);
      at = best.index + Math.max(best[0].length, 1);
    }
    return keys;
  };
  /** The keys export reads as references in `line` */
  const readKeys = (line: string): string[] => parseMd(line).flatMap(token => token.runs ?? [])
    .flatMap((run: MdRun) => run.crossRef && run.crossRef.form !== 'literal' ? [run.crossRef.key] : []);

  it.each([
    ['bare', 'See @fig-map and @Tbl-x.'],
    ['bracketed', 'See [@fig-a--b] and [@fig-map].'],
    ['after punctuation', '(@fig-map) "@tbl-x"'],
    ['an email address', 'me@fig-map.org'],
    ['a citation\'s brackets with one', '[-@fig-map] [see @tbl-x] [@a; @fig-b]'],
    ['a link\'s text', '[see @fig-map](https://x.org)'],
    ['a key as Pandoc reads one', '@fig-a.b. @fig-c-'],
    ['an escaped bracket', '\\[see @fig-map] \\[@tbl-x]'],
    ['a bracket with no key first', '[;@fig-map] [@a [@fig-b x]'],
  ])('colors a %s reference as export reads it', (_name, line) => {
    expect(coloredKeys(line)).toEqual(readKeys(line));
  });

  it('colors each reference of a line as export reads it', () => {
    // Not a backtick, as the grammar is injected in no code
    const piece = fc.constantFrom('@', '@fig-', '@Fig-', '@tbl-', 'fig-', '[', ']', ' ', 'a', 'B', '1', '-', '.', ';', ',', '_', '/', ':', 'x@', '-@', '\u00E9',
      '*', '(', ')', '\\', '!', '{', '}', '+', '=', '~', '<', '>', '#', '"');
    const markdownIt = createMarkdownIt();
    fc.assert(
      fc.property(fc.array(piece, { minLength: 1, maxLength: 12 }), pieces => {
        const line = pieces.join('');
        // A link's or a reference's brackets, which export reads by the
        // document's definitions and destinations, which the grammar can't,
        // an HTML link's text, after an <a> tag, or an email address's in
        // an autolink, as <me@fig-map>, which export reads none in either,
        // and a citation, whose text the grammar is injected into too, as
        // into all text, which it can't tell from its own; and what
        // Markdown reads as a definition, code, HTML or an HTML comment, in
        // a block quote or list item too, which export reads none in either
        const env: { references?: Record<string, unknown> } = {};
        const blocks = markdownIt.parse(line, env);
        if (/\][([]/.test(line) || /^\s*\[[^\]]*\]:/.test(line) || /<a[\s>]/i.test(line) || /<[^<>\s]*@[^<>\s]*>/.test(line)
          || Object.keys(env.references ?? {}).length > 0 || blocks.some(token => ['fence', 'code_block', 'html_block'].includes(token.type))
          || parseMd(line).some(token => token.runs?.some(run => run.type === 'citation' || run.type === 'html_comment' || run.rawHtml))) return true;
        const colored = coloredKeys(line);
        const read = readKeys(line);
        if (JSON.stringify(colored) !== JSON.stringify(read)) throw new Error(JSON.stringify(line) + ' colored ' + JSON.stringify(colored) + ', not ' + JSON.stringify(read));
        return true;
      }),
      // Lines the property once drew at random
      { numRuns: 3000, examples: [['>', '[', '@', ']', ':', '@Fig-', 'a'], ['~', '~', '~', '@', 'fig-', 'fig-', '@'], ['<', '!', 'B', '=', '@Fig-', 'x@', '@'], ['>', '~', '~', '~', '@tbl-', 'a'],
        ['-', ' ', '[', '@', ']', ':', '@fig-', 'a'], ['-', ' ', '~', '~', '~', '@fig-', 'a'],
        ['a', '<', 'B', ' ', 'a', '=', '@fig-', 'a', '>'], ['a', '<', '!', '-', '-', ' ', '@fig-', 'a', ' ', '-', '-', '>'],
        // Brackets with a [ in them, which a citation's hold only where
        // they open with @ or -@
        ['[', ' ', '@fig-', '1', '[', ']'], ['[', 'a', ' ', '@fig-', '1', ' ', '[', 'B', ']', ']'], ['[', '@fig-', '1', '[', ']'], ['[', '-', '@fig-', '1', ' ', '[', ']']].map(pieces => [pieces]) }
    );
  });
});

describe('cross-references in linear time', () => {
  it('reads many references, and brackets with one, in time linear in their length', () => {
    // Vary the text on every call to miss the language server's parse cache.
    let runs = 0;
    for (const unit of ['@fig-a ', '[@fig-a ', '[@a [@fig-a', '[@fig-a', '[see @fig-a ', '@fig-a-', '$ @fig-a', '[@fig-a;\n', '> @fig-a\n', '| @fig-a | `@fig-a` @fig-a |\n', '[^a]: @fig-a\n\n    @fig-b\n\n']) {
      const text = (n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n) + ']\n' + ' '.repeat(runs++);
      expect(growthOverSixteenfold(n => fastestRun(() => parseMd(text(n))), 4000)).toBeLessThan(GROWTH_LIMIT);
      expect(growthOverSixteenfold(n => fastestRun(() => renderWithPlugin(text(n))), 4000)).toBeLessThan(GROWTH_LIMIT);
      expect(growthOverSixteenfold(n => fastestRun(() => findCrossRefProblems(text(n))), 4000)).toBeLessThan(GROWTH_LIMIT);
    }
    // Each preview render also reads the document as export does, for its
    // citations' order (see citationKeysAsExported), which a slow runner
    // took past the default 5s over all the units; the bounds above are the test
  }, 60000);

  it('reads a label given many times in time linear in its number', () => {
    // Each of a label's matches scanned all its captions, which took 9 s
    // on 64,000 figures of one label
    const text = '![x](a.png){#fig-a}\n\n'.repeat(80000);
    let problems: ReturnType<typeof findCrossRefProblems> = [];
    expect(fastestRun(() => { problems = findCrossRefProblems(text); }, 1)).toBeLessThan(4000);
    expect(problems.length).toBe(79999);
  }, 120000);

  it('reads many labels on one line in time linear in their number', () => {
    // Each match searched for the line's end from the line's start
    const text = '![x](a.png){#fig-a}\n\nx ' + '{#fig-a} '.repeat(200000) + '\n';
    let labels: ReturnType<typeof scanCrossRefLabels> = [];
    expect(fastestRun(() => { labels = scanCrossRefLabels(text); }, 1)).toBeLessThan(2000);
    expect(labels.length).toBe(1);
  }, 120000);

  it('reads a long run of dollars in time linear in its length', () => {
    // Each of the run's dollars was counted to the run's end, as an
    // equation's opening and its close, which took 3.5 s on 80,000
    const text = '$'.repeat(200000) + '\n\n@fig-a\n';
    let problems: ReturnType<typeof findCrossRefProblems> = [];
    expect(fastestRun(() => { problems = findCrossRefProblems(text); }, 1)).toBeLessThan(2000);
    expect(problems.map(problem => problem.message)).toEqual(['No figure or table is labeled {#fig-a}, so Word gets @fig-a as text.']);
  }, 120000);

  it('respects intervening closing brackets when searching in either direction', () => {
    const state = { src: '[@a] [@b [@c] [@d', md: createMarkdownIt(), env: {} };
    for (const at of [14, 9, 5, 0, 5, 9, 14, 0]) {
      expect(citationEnd(state, at)).toBe(state.src.indexOf(']', at));
    }
    state.src = '[@changed]';
    expect(citationEnd(state, 0)).toBe(9);
  });

  it('finds a citation\'s end in a run of brackets in time linear in its length', () => {
    const md = createMarkdownIt();
    // Word import also searches from right to left. A search from each
    // opener to the same closing bracket rereads the growing suffix.
    for (const unit of ['[@a ', '[@fig-a ', '[@a @fig-b ']) {
      const time = (count: number) => {
        const src = unit.repeat(count) + ']';
        return fastestRun(() => {
          const state = { src, md, env: {} };
          let found = 0;
          for (let at = src.length - 1; at >= 0; at--) {
            if (src[at] !== '[') continue;
            const citation = citationEnd(state, at);
            const reference = crossRefAt(state, at);
            if (unit === '[@a ' ? citation === src.length - 1 && !reference : citation === -1 && reference?.end === src.length) found++;
          }
          expect(found).toBe(count);
        });
      };
      expect(growthOverSixteenfold(time, 4096)).toBeLessThan(GROWTH_LIMIT);
    }
  });

  it('exports and imports many references in time linear in their number', async () => {
    const doc = (n: number) => Array.from({ length: n }, (_, i) => 'See @fig-f' + i + ' and @fig-f' + (n - 1 - i) + '.\n\n![F](map.png){#fig-f' + i + '}\n').join('\n');
    const exportTime = (n: number) => {
      const text = doc(n);
      return fastestRunAsync(() => convertMdToDocx(text, { sourceDir: dir }));
    };
    const importTime = async (n: number) => {
      const { docx } = await convertMdToDocx(doc(n), { sourceDir: dir });
      return fastestRunAsync(() => convertDocx(docx));
    };
    expect(await growthOverSixteenfoldAsync(exportTime, 13)).toBeLessThan(GROWTH_LIMIT);
    expect(await growthOverSixteenfoldAsync(importTime, 13)).toBeLessThan(GROWTH_LIMIT);
    const { docx } = await convertMdToDocx(doc(200), { sourceDir: dir });
    expect((await convertDocx(docx)).markdown).toContain('See @fig-f199 and @fig-f0.');
  });
});

it('locates mixed citation groups across lone CR, LF and CRLF in the source', () => {
  const groups = ['[@doe;\r@fig-a]', '[@doe;\n@fig-a]', '[@doe;\r\n@fig-a]'];
  const text = groups.join(' and ') + ' then [@doe]';
  expect(scanCrossRefs(text).map(ref => text.slice(ref.start, ref.end))).toEqual(groups);
  expect(scanCitationUsages(text)).toEqual([{ key: 'doe', keyStart: text.length - 4, keyEnd: text.length - 1 }]);
});

it('does not search the rest of the paragraph again for each wrapped group', () => {
  const time = (n: number) => {
    const text = '[@doe;\r@fig-a] '.repeat(n);
    scanCrossRefs(text);
    return fastestRun(() => scanCrossRefs(text), 5);
  };
  expect(growthOverSixteenfold(time, 128)).toBeLessThan(GROWTH_LIMIT);
}, 30000);

describe('references in grid cells', () => {
  const border = '+--------------------------+--------------------------+';
  const line = (a: string, b: string) => '| ' + a.padEnd(24) + ' | ' + b.padEnd(24) + ' |';

  it('locates references by cell even when the right reference comes first in the source', () => {
    const md = [
      '> Quote', 'Body', '', border,
      line('Region', '@fig-map [^b]'),
      line('🌍 @tbl-x [^a]', 'Total'),
      border, '', '[^a]: Source', '[^b]: Second',
    ].join('\r\n');
    expect(scanCrossRefs(md).map(ref => ref.start)).toEqual([md.indexOf('@fig-map'), md.indexOf('@tbl-x')]);
    expect(scanNoteReferences(md).map(ref => ref.start)).toEqual([md.indexOf('[^b]'), md.indexOf('[^a]')]);
  });

  it('skips identical text in an earlier image, a definition and an equation in the same grid', () => {
    const md = [
      '![See @fig-map](a.png)', '', '[^a]: Source', '', border,
      line('$@fig-map$ and `[^a]`', '🌍 | @fig-map [^a]'),
      border,
    ].join('\n');
    expect(scanCrossRefs(md).map(ref => ref.start)).toEqual([md.lastIndexOf('@fig-map')]);
    expect(scanNoteReferences(md).map(ref => ref.start)).toEqual([md.lastIndexOf('[^a]')]);
  });

  it('does not search the rest of the manuscript for each right-hand reference', () => {
    const time = (n: number) => {
      const text = [border, ...Array.from({ length: n }, (_, k) => [
        line('Region', '@fig-b' + k), line('@fig-a' + k, 'Total'), border,
      ].join('\n'))].join('\n');
      scanCrossRefs(text);
      return fastestRun(() => scanCrossRefs(text));
    };
    expect(growthOverSixteenfold(time, 200)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);
});

it('a labeled image in a note is no target for a figure reference', async () => {
  const md = 'See @fig-map[^a].\n\n[^a]: ![Map](map.png){#fig-map}';
  expect((await exported(md)).warnings.some(w => w.includes('Cross-reference @fig-map has no figure'))).toBe(true);
  expect(findCrossRefDefinition(md, md.indexOf('@fig-map'))).toBeUndefined();
  expect(findCrossRefProblems(md).map(p => p.start)).toEqual([md.indexOf('@fig-map')]);
  const withFigure = md + '\n\n![Body map](other.png){#fig-map}';
  expect(findCrossRefDefinition(withFigure, md.indexOf('@fig-map'))?.start).toBe(withFigure.lastIndexOf('fig-map'));
});
