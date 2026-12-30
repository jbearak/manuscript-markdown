import { afterAll, describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { renderWithPlugin } from './test-helpers';

// A change someone tracks in a caption in Word comes back in its Markdown, as
// ![Rates by {++sub++}region.](a.png){#fig-rates}, and goes to Word again as
// a tracked change. The paper's other captions stay as they are.

const dir = mkdtempSync(join(tmpdir(), 'tracked-captions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
for (const name of ['a.png', 'b.png']) writeFileSync(join(dir, name), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

const bibtex = [['smith2020', 'Smith, A'], ['doe2021', 'Doe, B']].map(([key, author]) => '@article{' + key + ', author={' + author + '}, title={T}, journal={J}, year={' + key.slice(-4) + '}}\n').join('');
const toWord = (markdown: string) => convertMdToDocx(markdown, { sourceDir: dir, bibtex });
const documentOf = async (docx: Uint8Array) => (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');

const PAPER = 'Before.\n\n![Rates by region [@smith2020].](a.png){#fig-rates}\n\nBetween.\n\n![Rates by age.](b.png){#fig-age}\n\n| a |\n|---|\n| b |\n\n: Counts by year {#tbl-a}\n\nMore.\n\n| c |\n|---|\n| d |\n\n: Counts by month {#tbl-b}\n\nSee @fig-age and @tbl-a.\n';

const BY = 'w:id="901" w:author="Bo" w:date="2026-12-01T10:00:00Z"';
const run = (text: string, properties = '') => '<w:r>' + properties + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
const added = (text: string) => '<w:ins ' + BY + '>' + run(text) + '</w:ins>';
const deleted = (text: string) => '<w:del ' + BY + '>' + run(text).replace(/w:t(?=[ >])/g, 'w:delText') + '</w:del>';
const paragraph = (inner: string, mark = '') => '<w:p>' + (mark && '<w:pPr>' + mark + '</w:pPr>') + inner + '</w:p>';
const ADDED_MARK = '<w:rPr><w:ins ' + BY + '/></w:rPr>';
/** The paragraph of the caption with `text` in it, in its properties and all */
const captionWith = (xml: string, text: string) => xml.match(/<w:p [^>]*>.*?<\/w:p>/gs)!.find(p => p.includes('"Caption"') && p.includes(text))!;
/** The paper after `edit` of its Word file's body */
async function edited(edit: (xml: string) => string, paper = PAPER) {
  const { docx } = await toWord(paper);
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string'), now = edit(xml);
  expect(now).not.toBe(xml);
  zip.file('word/document.xml', now);
  return convertDocx(await zip.generateAsync({ type: 'uint8array' }));
}
const replaced = (text: string, by: string) => (xml: string) => {
  const caption = captionWith(xml, text), at = new RegExp('<w:r><w:t[^>]*>' + text.replace(/[.()]/g, '\\$&') + '</w:t></w:r>');
  return xml.replace(caption, () => caption.replace(at, () => by));
};

describe('a change tracked in Word in a caption', () => {
  test.each<[string, (xml: string) => string, string, string]>([
    ['a word added to a figure\'s', replaced('Rates by age.', run('Rates by ') + added('mean ') + run('age.')), 'Rates by age.', 'Rates by {++mean ++}age.'],
    ['a word replaced in a table\'s', replaced('Counts by year', deleted('Counts') + added('Rates') + run(' by year')), 'Counts by year', '{~~Counts~>Rates~~} by year'],
    ['all of its text', replaced('Counts by month', deleted('Counts by month')), 'Counts by month', '{--Counts by month--}'],
    ['words moved', replaced('Rates by age.', '<w:moveFromRangeStart w:id="7" w:name="m"/><w:moveFrom ' + BY + '>' + run('Rates ') + '</w:moveFrom><w:moveFromRangeEnd w:id="7"/>' + run('by age.')
      + '<w:moveToRangeStart w:id="8" w:name="m"/><w:moveTo ' + BY + '>' + run(' Rates') + '</w:moveTo><w:moveToRangeEnd w:id="8"/>'), 'Rates by age.', '{--Rates --}by age.{++ Rates++}'],
    ['a word\'s formatting', replaced('Counts by year', run('Counts', '<w:rPr><w:b/><w:rPrChange ' + BY + '><w:rPr/></w:rPrChange></w:rPr>') + run(' by year')), 'Counts by year', '**Counts** by year'],
  ])('%s changes that caption alone', async (_name, edit, was, now) => {
    const { markdown } = await edited(edit);
    expect(markdown).toBe(PAPER.replace(was, () => now));
    // And goes to Word and back as it is
    const { docx, warnings } = await toWord(markdown);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  const besideColon = (text: string, paper = PAPER) => edited(xml => {
    const caption = captionWith(xml, 'Rates by age.');
    return xml.replace(caption, () => caption.replace(/<w:r><w:t[^>]*>: (?:<\/w:t><\/w:r><w:r><w:t[^>]*>)?Rates by age\.<\/w:t><\/w:r>/, () => run(':') + text));
  }, paper);
  // Each has the space after it, not before, so that Word shows one after the
  // colon whichever of them someone accepts
  test.each([
    ['a word', deleted(' Rates') + added(' Counts') + run(' by age.'), '{~~Rates ~>Counts ~~}by age.'],
    ['all of its text', deleted(' Rates by age.') + added(' Counts'), '{~~Rates by age. ~>Counts~~}'],
    ['a word it deletes', deleted(' Rates') + run(' by age.'), '{--Rates --}by age.'],
    ['a word it adds', added(' Mean') + run(' Rates by age.'), '{++Mean ++}Rates by age.'],
    ['a word in bold', added(' Mean').replace('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>') + run(' Rates by age.'), '{++**Mean** ++}Rates by age.'],
  ])('one that takes in the space after the colon, and %s, is in the caption', async (_name, text, now) => {
    expect((await besideColon(text)).markdown).toBe(PAPER.replace('Rates by age.', now));
  });

  test('two people\'s that take in that space each keep one', async () => {
    const paper = PAPER + '\nMore {++x++}{@Ann}.\n';
    const { markdown } = await besideColon(added(' Mean').replace('"Bo"', '"Ann"') + added(' yearly') + run(' Rates by age.'), paper);
    expect(markdown.replace(/ \([^)]*\)\}/g, '}')).toBe(paper.replace('Rates by age.', '{++Mean ++}{@Ann}{++yearly ++}{@Bo}Rates by age.'));
  });

  test('a comment after one that takes in that space isn\'t in it, so it stays where the change is rejected', async () => {
    const paper = PAPER + '\nMore {==here==}{>>Why?<<}.\n';
    const anchor = /<w:commentRangeStart [^>]*\/>|<w:commentRangeEnd [^>]*\/>|<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:commentReference [^>]*\/><\/w:r>/g;
    const { markdown } = await edited(xml => {
      const caption = captionWith(xml, 'Rates by age.'), comment = xml.match(anchor)!.join('');
      return xml.replace(anchor, '').replace(caption, () => caption.replace(/<w:r><w:t[^>]*>: (?:<\/w:t><\/w:r><w:r><w:t[^>]*>)?Rates by age\.<\/w:t><\/w:r>/, () => run(':') + added(' Mean') + comment + run(' Rates by age.')));
    }, paper);
    expect(markdown).toBe(paper.replace('Rates by age.', '{++Mean ++}{#1}{/1}Rates by age.').replace('{#fig-age}\n', '{#fig-age}\n\n{#1>>Why?<<}\n').replace('{==here==}{>>Why?<<}', 'here'));
  });

  test('one that would leave none there, once accepted, is in the text Word has', async () => {
    const { markdown } = await besideColon(deleted(' Rates') + added('Counts') + run(' by age.'));
    expect(markdown).toContain('![Rates by age.](b.png)\n\nFigure 2:{~~ Rates~>Counts~~} by age.\n');
    expect(markdown.match(/by age/g)).toHaveLength(2);
  });

  test('keeps how the paper writes the rest of the caption', async () => {
    const paper = '![Rates _by_ __region__ &mdash; and\nyear `` a `` [x][ref]](a.png){#fig-a}\n\n[ref]: https://e.com/a\n';
    const { markdown } = await edited(replaced('Rates ', deleted('Rates') + added('Counts') + run(' ')), paper);
    expect(markdown).toBe(paper.replace('Rates', '{~~Rates~>Counts~~}'));
    const indented = '![Rates by\n  _region_](a.png){#fig-a}\n';
    expect((await edited(replaced('Rates by', run('Counts by')), indented)).markdown).toBe(indented.replace('Rates', 'Counts'));
  });

  test('keeps who made each change, in a diagram\'s caption too', async () => {
    const fence = '`'.repeat(3), diagram = fence + 'mermaid\n%%| label: fig-a\n%%| fig-cap: \'Rates by {++age group++}{@Ann}\'\nflowchart LR\n  a --> b\n' + fence + '\n';
    for (const paper of [diagram, '![Rates by {++age group++}{@Ann}](a.png){#fig-a}\n']) {
      const { markdown } = await edited(xml => xml.replace(/(<w:ins [^>]*><w:r><w:t)>age group<\/w:t><\/w:r><\/w:ins>/, (_all, start) => start + ' xml:space="preserve">age </w:t></w:r></w:ins>' + added('group').replace(/ w:date="[^"]*"/, '')), paper);
      expect(markdown).toBe(paper.replace('{++age group++}{@Ann}', '{++age ++}{@Ann}{++group++}{@Bo}'));
    }
    const equation = diagram.replace(' by {++age group++}{@Ann}', ' $x{++y++}{@Ann}$');
    expect((await edited(xml => xml.replace('w:author="Ann"', 'w:author="Bo"'), equation)).markdown).toBe(equation.replace('@Ann', '@Bo'));
    // And a highlight someone puts on one
    const highlighted = await edited(xml => xml.replace(/(<m:r>(?:<m:rPr>.*?<\/m:rPr>)?)(?:<w:rPr>.*?<\/w:rPr>)?/s, '$1<w:rPr><w:highlight w:val="yellow"/></w:rPr>'), diagram.replace(' by {++age group++}{@Ann}', ' $x$ __by__'));
    expect(highlighted.markdown).toContain("fig-cap: 'Rates ==$x$== **by**'");
    // And how the paper writes the rest, where nobody changed it
    for (const caption of ['A [l](https://e.com/a "T") {++n++}{@Ann}', 'A `` c `` {++n++}', 'A {==h {++n++} ==}[@smith2020;@doe2021]', '{==a $x$ ==}{==[@smith2020]==}', 'A ==$x = y$== __b__', '==$\\frac{a}{b}$=={green} {++==$z$==++}', '{~~a~>b~~} ~~$2$~~$3$', '[l][r] {++n++}']) {
      const paper = diagram.replace('Rates by {++age group++}{@Ann}', caption) + (caption.includes('[r]') ? '\n[r]: https://e.com/a\n' : '');
      expect((await convertDocx((await toWord(paper)).docx)).markdown).toBe(paper);
    }
  });

  test('a citation deleted with its caption\'s text is the text it showed, as anywhere', async () => {
    const { markdown } = await edited(xml => {
      const caption = captionWith(xml, 'Rates by region'), at = caption.lastIndexOf('<w:r>', caption.indexOf('Rates by region'));
      return xml.replace(caption, () => caption.slice(0, at) + caption.slice(at).replace(/w:t(?=[ >])/g, 'w:delText').replace(/instrText/g, 'delInstrText').replace(/<w:r>.*?<\/w:r>/gs, one => '<w:del ' + BY + '>' + one + '</w:del>'));
    });
    expect(markdown).toBe(PAPER.replace('Rates by region [@smith2020].', '{--Rates by region (Smith, 2020).--}'));
  });

  test('a citation deleted in the Markdown is one again where the change is rejected', async () => {
    for (const caption of ['Rates {--[@smith2020]--}', 'Rates {~~by [@smith2020] year~>*now*~~}', '{--*[@smith2020]*--} by', 'Rates *{--[@smith2020]--}*', 'Rates {--**by [@smith2020] [**--}']) {
      for (const paper of ['![' + caption + '](a.png){#fig-a}\n', '| a |\n|---|\n| b |\n\n: ' + caption + ' {#tbl-a}\n']) expect((await convertDocx((await toWord(paper)).docx)).markdown).toBe(paper);
    }
  });

  test('a paragraph added after a caption, or before a figure or a caption, is that paragraph\'s change', async () => {
    const marked = (p: string) => p.replace('</w:pPr>', ADDED_MARK + '</w:pPr>');
    const NEW = '{++New one.++}\n\n';
    for (const [edit, now] of [
      [(xml: string) => xml.replace(captionWith(xml, 'Rates by region'), p => marked(p) + paragraph(added('New one.'))), PAPER.replace('Between.', NEW + 'Between.')],
      [(xml: string) => xml.replace(captionWith(xml, 'Rates by region'), p => marked(p) + paragraph('')), PAPER],
      [(xml: string) => xml.replace(captionWith(xml, 'Counts by year'), p => paragraph(added('New one.'), ADDED_MARK) + p), PAPER.replace('| a |', NEW + '| a |')],
      [(xml: string) => { const at = xml.indexOf('<w:p ', xml.indexOf('Between.')); return xml.slice(0, at) + paragraph(added('New one.'), ADDED_MARK) + xml.slice(at); }, PAPER.replace('![Rates by age', NEW + '![Rates by age')],
    ] as const) expect((await edited(edit)).markdown).toBe(now);
  });
});

test('a paragraph added after a picture whose caption is above it is that paragraph\'s change', async () => {
  const paper = '---\nfig-cap-location: top\n---\n\n![A](a.png){#fig-a}\n\nMore on @fig-a.\n';
  const { markdown } = await edited(xml => xml.replace(/<w:p [^>]*>(?:(?!<\/w:p>).)*<w:drawing>.*?<\/w:p>/s, picture => (picture.includes('<w:pPr>') ? picture.replace('</w:pPr>', ADDED_MARK + '</w:pPr>') : picture.replace('>', '><w:pPr>' + ADDED_MARK + '</w:pPr>')) + paragraph(added('New one.'))), paper);
  expect(markdown).toBe(paper.replace('More', '{++New one.++}\n\nMore'));
});

test('a caption in a section keeps a link from the section\'s folder as it was', async () => {
  const section = '![S [l $x$ m](data.csv "T") one\nwrapped, [r] and _two_](a.png){#fig-s}\n\n| a |\n|---|\n| b |\n\n: S [l](data.csv) _one_\nwrapped {#tbl-s}\n\n' + '`'.repeat(3) + 'mermaid\n%%| label: fig-d\n%%| fig-cap: \'D [l](data.csv "T") _one_\'\nflowchart LR\n  a --> b\n' + '`'.repeat(3) + '\n\n[r]: other.csv\n';
  mkdirSync(join(dir, 'parts'));
  writeFileSync(join(dir, 'parts', 'one.md'), section);
  writeFileSync(join(dir, 'parts', 'a.png'), readFileSync(join(dir, 'a.png')));
  const embedResolver = { resolveRelative: (from: string, path: string) => resolve(dirname(from), path), readFile: (path: string) => existsSync(path) ? new Uint8Array(readFileSync(path)) : null };
  const { docx } = await convertMdToDocx('Intro.\n\n<!-- include: parts/one.md -->\n\nEnd.\n', { documentPath: join(dir, 'paper.md'), sourceDir: dir, embedResolver });
  const zip = await JSZip.loadAsync(docx), xml = await documentOf(docx);
  expect(captionWith(xml, 'S ')).toContain('SEQ Figure');
  expect([...(await convertDocx(docx)).markdownFiles!].map(([, text]) => text)).toEqual([section]);
  zip.file('word/document.xml', xml.replace(run('S '), run('The ')));
  expect([...(await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdownFiles!].map(([, text]) => text)).toEqual([section.replace('![S ', '![The ')]);
});

describe('a caption import can\'t read as one', () => {
  const texts = PAPER.replace('![Rates by region [@smith2020].](a.png){#fig-rates}', '![Rates by region.](a.png)\n\n{++Figure ++}1: Rates by region [@smith2020].')
    .replace('![Rates by age.](b.png){#fig-age}', '![Rates by age.](b.png)\n\nFigure 2: Rates by age.').replace('@fig-age', 'Figure 2');

  test('comes back once, as text, not in its image too', async () => {
    const { markdown } = await edited(xml => { const caption = captionWith(xml, 'Rates by region'); return xml.replace(caption, () => caption.replace(run('Figure '), added('Figure '))); });
    expect(markdown).toBe(texts);
  });

  test('stays deleted, and its image keeps its size', async () => {
    const paper = '![A](a.png){#fig-a .wide width=2in fig-alt="A \\"map\\""}\n\n![B](b.png){#fig-b}\n';
    const { markdown } = await edited(xml => xml.replace(captionWith(xml, '>A<'), ''), paper);
    expect(markdown).toBe('![A "map"](a.png){.wide width=2in}\n\n![B](b.png){#fig-b}\n');
  });

  test('stays deleted, and its image keeps what a title in quotes says', async () => {
    const { markdown } = await edited(xml => xml.replace(captionWith(xml, '>A<'), ''), '![A](a.png){#fig-a title="Chart number=1 or 2" number=A1 width=2in}\n');
    expect(markdown).toBe('![A](a.png){title="Chart number=1 or 2" width=2in}\n');
  });

  test('and an image export gave no caption keeps its label', async () => {
    const paper = '- ![A](a.png){#fig-a}\n\n![B](b.png){#fig-b}\n';
    expect((await convertDocx((await toWord(paper)).docx)).markdown).toBe(paper);
  });
});

describe('a caption with CriticMarkup', () => {
  const FIGURE = '![Rates {--of--}{++*for*++} {~~old~>new~~} years, $x{++y++}$.{>>Why?<<}](a.png){#fig-a}\n';

  test('is tracked in Word, with the figure\'s alt text as it was before', async () => {
    const xml = await documentOf((await toWord(FIGURE)).docx), caption = captionWith(xml, 'Rates ');
    expect(caption.match(/<w:(?:ins|del) /g)).toHaveLength(5);
    expect(caption).toMatch(/<w:ins [^>]*><w:r><w:rPr><w:i\/><\/w:rPr><w:t>for<\/w:t><\/w:r><\/w:ins>/);
    expect(xml).toContain('descr="Rates of old years, x."');
    expect(renderWithPlugin(FIGURE)).toContain('alt="Rates of old years, ."');
    // In a highlight too
    expect(await documentOf((await toWord('![Rates {==by {++new ++}[@smith2020] *age*==}](a.png){#fig-a}\n')).docx)).toContain('descr="Rates by age"');
  });

  test('and has what a caption can\'t hold as text, in the change it\'s in', async () => {
    const { docx, warnings } = await toWord('![A {++b[^n]\n\nc++}](a.png){#fig-a}\n\nText.[^n]\n\n[^n]: Note.\n');
    expect(captionWith(await documentOf(docx), 'A ').match(/<w:ins .*<\/w:ins>/s)![0].replace(/<[^>]+>/g, '')).toBe('b[^n] c');
    expect(warnings).toEqual(['The caption of figure {#fig-a} has a cross-reference, a note, a line break or an image, which Word gets as its Markdown, as text, in its caption.']);
  });

  test('with only a comment in a change has the comment', async () => {
    const { docx } = await toWord('![{++ {>>Why?<<}++}](a.png){#fig-a}\n');
    expect(captionWith(await documentOf(docx), 'Figure')).toContain('<w:commentReference ');
  });

  test('and alt text taken from the caption stays so after a change is accepted', async () => {
    const { markdown } = await edited(xml => xml.replace(/<w:del .*?<\/w:del>/s, '').replace(/<w:ins [^>]*>(.*?)<\/w:ins>/s, '$1'), '![Rates {~~of~>for~~} years](a.png){#fig-a}\n');
    expect(markdown).toBe('![Rates for years](a.png){#fig-a}\n');
  });
});

test('a link or a line end in a caption leaves every caption as it was', async () => {
  for (const caption of ['By [link](https://e.com/a)', 'By\nyear', 'See https://e.com/b.', '*A **b** c*', 'By [link](https://e.com/a\n"Title") a', 'By [@smith2020;\n@doe2021]', '[l](https://e.com/a "T") a[^n]', '&nbsp;By&nbsp;', 'By [_odd_ x] _y_', 'By a@b.org']) {
    const paper = '![' + caption + '](a.png){#fig-a}\n\n![B](b.png){#fig-b}\n\n| a |\n|---|\n| b |\n\n: ' + caption + ' {#tbl-a}\n\nSee @fig-b and @tbl-a.\n\n[_odd_ x]: https://e.com/o\n';
    expect((await convertDocx((await toWord(paper)).docx)).markdown).toBe(paper);
  }
});
