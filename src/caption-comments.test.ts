import { afterAll, describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';

// A comment on a caption goes in its Markdown as a range, {#1}…{/1}, whose
// body comes after the figure or table, as a caption is one line. Export
// writes the same Word caption from it, with its comment.

const dir = mkdtempSync(join(tmpdir(), 'caption-comments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'p.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
mkdirSync(join(dir, 'media'));
const embedResolver: EmbedResolver = { readFile: path => path.endsWith('v.csv') ? new TextEncoder().encode('key,estimate\nx,45.8\n') : null, resolveRelative: (_base, relative) => join(dir, relative) };
const exported = async (markdown: string) => (await convertMdToDocx(markdown, { documentPath: join(dir, 'paper.md'), sourceDir: dir, embedResolver })).docx;

const FRONT = '---\nvalues: v.csv\ntimezone: +00:00\n---\n\n';
const paper = ({ one = '![Rates by region.](p.png){#fig-a width=1 height=1}', two = '![Two of {{< var x.estimate >}}.](p.png){#fig-b width=1 height=1}', table = ': A table {#tbl-c}' } = {}) =>
  'See @fig-a, @fig-b and @tbl-c.\n\n' + one + '\n\n' + two + '\n\n| a |\n| --- |\n| 1 |\n\n' + table + '\n\nEnd.\n';
const BODY = '{#1>>@Bo (2026-01-02 10:00) | Why ] this [one?\n\nSecond.<<}';

const bodyOf = async (docx: Uint8Array) => (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
/** Each paragraph's text, with « and » where a comment starts and ends */
const shown = (xml: string) => xml.replace(/<w:pPr>.*?<\/w:pPr>|<w:instrText.*?<\/w:instrText>/gs, '').replace(/<w:drawing>.*?<\/w:drawing>/gs, 'PICTURE')
  .replace(/<w:commentRangeStart[^>]*>/g, '«').replace(/<w:commentRangeEnd[^>]*>/g, '»').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').trim().split('\n');

const START = '<w:commentRangeStart w:id="7"/>';
const END = '<w:commentRangeEnd w:id="7"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="7"/></w:r>';
/** The .docx with a comment of Word's where `edit` puts one in its body */
async function commented(docx: Uint8Array, edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const xml = edit(await zip.file('word/document.xml')!.async('string'));
  expect(xml).toContain(START);
  expect(xml).toContain(END);
  zip.file('word/document.xml', xml);
  zip.file('word/comments.xml', '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="7" w:author="Bo" w:date="2026-01-02T10:00:00Z">'
    + '<w:p><w:r><w:t>Why ] this [one?</w:t></w:r></w:p><w:p><w:r><w:t>Second.</w:t></w:r></w:p></w:comment></w:comments>');
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'));
  return zip.generateAsync({ type: 'uint8array' });
}
const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
const LABEL = '<w:r><w:t xml:space="preserve">Figure </w:t></w:r>';
const PICTURE = /<w:r>(?:(?!<\/w:r>).)*<w:drawing>.*?<\/w:drawing><\/w:r>/s;
const VALUE = /<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText xml:space="preserve"> ADDIN MANUSCRIPT.*?<w:fldChar w:fldCharType="end"\/><\/w:r>/s;
const around = (from: string | RegExp, to = from) => (xml: string) => {
  const at = xml.search(typeof from === 'string' ? from.replace(/[.()]/g, '\\$&') : from);
  return xml.slice(0, at) + START + xml.slice(at).replace(to, end => end + END);
};

describe('a comment on a caption', () => {
  const figure = (caption: string) => ({ one: '![' + caption + '](p.png){#fig-a width=1 height=1}\n\n' + BODY });
  test.each<[string, (xml: string) => string, Parameters<typeof paper>[0], string]>([
    ['its text', around(run('Rates by region.')), figure('{#1}Rates by region.{/1}'), 'Figure 1: «Rates by region.»'],
    ['a word of it', xml => xml.replace(run('Rates by region.'), run('Rates ') + START + run('by') + END + run(' region.')), figure('Rates {#1}by{/1} region.'), 'Figure 1: Rates «by» region.'],
    // Markdown has no label to comment on, nor a figure's picture
    ['all of it', around(LABEL, run('Rates by region.')), figure('{#1}Rates by region.{/1}'), 'Figure 1: «Rates by region.»'],
    ['its label', around(LABEL), figure('{#1}{/1}Rates by region.'), 'Figure 1: «»Rates by region.'],
    ['its picture', around(PICTURE), figure('{#1}{/1}Rates by region.'), 'Figure 1: «»Rates by region.'],
    ['a value', around(VALUE), { two: '![Two of {#1}{{< var x.estimate >}}{/1}.](p.png){#fig-b width=1 height=1}\n\n' + BODY }, 'Figure 2: Two of «45.8».'],
    ['a table\'s', around(run('A table')), { table: ': {#1}A table{/1} {#tbl-c}\n\n' + BODY }, 'Table 1: «A table»'],
  ])('on %s keeps the captions, their references and the comment', async (_name, edit, parts, caption) => {
    const word = await commented(await exported(FRONT + paper()), edit);
    const { markdown, warnings } = await convertDocx(word);
    expect(markdown).toBe(FRONT + paper(parts));
    expect(warnings).toEqual([]);
    const again = await convertMdToDocx(markdown, { documentPath: join(dir, 'paper.md'), sourceDir: dir, embedResolver });
    expect(again.warnings).toEqual([]);
    const before = shown(await bodyOf(word)).map(line => line.replace(/[«»]/g, ''));
    const after = shown(await bodyOf(again.docx));
    expect(after).toContain(caption);
    expect(after.map(line => line.replace(/[«»]/g, ''))).toEqual(before);
    expect((await convertDocx(again.docx)).markdown).toBe(markdown);
  });

  test('goes in a diagram\'s fence, and comes back with its replies, from a paper written with them', async () => {
    const markdown = '---\ntimezone: +00:00\n---\n\n```{mermaid}\n%%| label: fig-a\n%%| fig-cap: \'A {#note}flow{/note}.\'\nflowchart LR\n  A --> B\n```\n\n'
      + '{#note>>@Al (2026-01-02 10:00) | Which?\n  {>>@Bo (2026-01-02 11:00) | This.<<}\n<<}\n\n@fig-a.\n';
    const docx = await exported(markdown);
    expect(shown(await bodyOf(docx))[1]).toBe('Figure 1: A ««flow»».');
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test('written inline goes to Word as a comment too', async () => {
    const docx = await exported('![A {==flow==}{>>Which?<<} of [^n]{>>Point<<} two.](p.png){#fig-a}\n\n[^n]: Note.\n');
    expect(shown(await bodyOf(docx))[1]).toBe('Figure 1: A «flow» of [^n]«» two.');
    expect(await (await JSZip.loadAsync(docx)).file('word/comments.xml')!.async('string')).toContain('Which?');
  });

  test('of a figure Word gets no picture for leaves no comment without a range', async () => {
    const { docx, warnings } = await convertMdToDocx('![A {#1}flow{/1}](none.png){#fig-a}\n\n{#1>>Which?<<}\n', { sourceDir: dir });
    expect((await JSZip.loadAsync(docx)).file('word/comments.xml')).toBeNull();
    expect(warnings.some(warning => warning.includes('{#1>>...<<} has no matching range'))).toBe(true);
  });

  test('of a figure Word gets no picture for stays on the text beside it', async () => {
    const { docx } = await convertMdToDocx('Text {#1}w{/1}\n\n![{#1}A b{/1}](none.png){#fig-1}\n\n{#1>>@Bo | Check<<}\n', { sourceDir: dir });
    expect(shown(await bodyOf(docx))[0]).toBe('Text «w»');
    expect(await (await JSZip.loadAsync(docx)).file('word/comments.xml')!.async('string')).toContain('Check');
  });

  test('from a cell through the caption below its table is one range', async () => {
    const markdown = '---\ntbl-cap-location: bottom\n---\n\n| a | b |\n| --- | --- |\n| c | {#1}d{/1} |\n\n: {#1}A table{/1} {#tbl-c}\n\n{#1>>@Bo | Check<<}\n';
    const docx = await exported(markdown);
    expect(shown(await bodyOf(docx)).slice(3, 5)).toEqual(['«d', 'Table 1: A table»']);
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test('leaves the alt text the caption\'s, with neither the comment nor its marks', async () => {
    for (const [caption, alt, back] of [
      ['Has {==own==}{>>@Me | note<<} words', 'Has own words', 'Has {#1}own{/1} words'],
      ['Of {==**all** {{< var x.estimate >}}==}{>>@Me | note<<}{>>@Bo | reply<<}.', 'Of all 45.8.', 'Of {#1}**all** {{< var x.estimate >}}{/1}.'],
    ]) {
      const docx = await exported(FRONT + '![' + caption + '](p.png){#fig-1 width=1 height=1}\n');
      expect(/ descr="([^"]*)"/.exec(await bodyOf(docx))![1]).toBe(alt);
      expect((await convertDocx(docx)).markdown).toContain('![' + back + '](p.png){#fig-1 width=1 height=1}\n');
    }
  });

  test('into code after it adds no paragraph after the code', async () => {
    const docx = await commented(await exported('![Rates by region.](p.png){#fig-a width=1 height=1}\n\n```\ncode\n```\n\nEnd.\n'), around(run('Rates by region.'), /<w:t>code<\/w:t><\/w:r>/));
    const { markdown, warnings } = await convertDocx(docx);
    expect(markdown).toContain('```\ncode\n```\n\nEnd.');
    expect(warnings).toEqual([]);
  });

  test('beside a picture with no caption stays there', async () => {
    for (const plain of ['![Map](p.png){width=1 height=1}{>>@Al | Crop<<}', '{>>@Al | Near<<}![Map](p.png){width=1 height=1}', '{==![Map](p.png){width=1 height=1}==}{>>@Al | On<<}']) {
      for (const markdown of [plain + '\n\n![Trend](p.png){#fig-t width=1 height=1}\n', '![Trend](p.png){#fig-t width=1 height=1}\n\n' + plain + '\n']) {
        expect((await convertDocx(await exported(markdown))).markdown).toBe(markdown);
      }
    }
  });

  // Which side a caption's picture is on, in a paper of Word's own, which
  // doesn't say, as it was with no comment on the picture that takes none
  test('on a picture with no caption leaves each caption with its own', async () => {
    const zip = await JSZip.loadAsync(await commented(await exported('![Trend](p.png){#fig-t width=1 height=1}\n\n![Map](p.png){width=1 height=1}\n'), xml => {
      const at = xml.lastIndexOf('<w:r><w:drawing>');
      return xml.slice(0, at) + START + xml.slice(at).replace(PICTURE, picture => picture + END);
    }));
    zip.remove('docProps/custom.xml');
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('![Trend](p.png){#fig-t');
    expect(markdown).toContain('{==![Map](p.png)');
  });

  test('on any stretch of the paper keeps the captions and Word\'s text', async () => {
    const docx = await exported(FRONT + paper());
    const xml = await bodyOf(docx);
    const plain = shown(xml);
    // Where a comment can start and end, between a paragraph's runs, and
    // not in a field, whose reference or value a comment on part of leaves text
    const inField = (at: number) => xml.lastIndexOf('fldCharType="begin"', at) > xml.lastIndexOf('fldCharType="end"', at);
    const places = [...xml.matchAll(/<\/w:r>|<\/w:pPr>(?=<w:(?:r|bookmarkStart)[ >])/g)].map(match => match.index! + match[0].length)
      .filter(at => xml.lastIndexOf('<w:pPr>', at) <= xml.lastIndexOf('</w:pPr>', at) && !inField(at));
    for (const [k, from] of places.entries()) for (const to of places.slice(k)) {
      // Not from the end of one cell to the start of the next, on nothing
      if (from !== to && !shown(xml.slice(from, to)).join('')) continue;
      const { markdown, warnings } = await convertDocx(await commented(docx, text => text.slice(0, from) + START + text.slice(from, to) + END + text.slice(to)));
      for (const label of ['See ', '{#fig-a ', '{#fig-b ', '{#tbl-c}']) expect(markdown).toContain(label);
      expect(markdown.match(/@(?:fig-[ab]|tbl-c)/g)).toEqual(['@fig-a', '@fig-b', '@tbl-c']);
      expect(markdown.split('@Bo (2026-01-02 10:00) | Why ] this [one?\n\nSecond.<<}')).toHaveLength(2);
      expect(warnings).toEqual([]);
      const again = await bodyOf(await exported(markdown));
      expect(shown(again).map(line => line.replace(/[«»]/g, ''))).toEqual(plain);
      expect(again.match(/<w:commentRange(?:Start|End) /g)).toHaveLength(2);
    }
  }, 60_000);
});
