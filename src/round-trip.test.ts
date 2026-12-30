import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { readFileSync } from 'fs';
import JSZip from 'jszip';
import { join } from 'path';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import type { EmbedResolver } from './embed-preprocess';
import { emphasisWriter } from './emphasis-forms';
import { fastestRunAsync, GROWTH_LIMIT, growthOverSixteenfoldAsync } from './test-timing';
import { blockPairs } from '../test/block-pairs';
import { randomPaper } from '../test/random-paper';
import { blocksOf, wordEdits, wordsShown } from '../test/word-edits';

// A paper that goes to Word and comes back with nothing changed there is the
// same file, to the last byte: Git shows no change. These compare the whole
// text, never its words or its structure alone, as each comparison that let
// something through let a change to people's papers through. The unedited
// papers of the docs are in docs-roundtrip.test.ts, files in cli.test.ts, and
// scripts/round-trip.ts checks papers anywhere, and random ones by the thousand.

const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const embedResolver: EmbedResolver = { resolveRelative: (_from, path) => '/paper/' + path, readFile: path => /^\/paper\/.*\.png$/.test(path) && !path.includes('none') ? PNG : null };
const bibtex = '@article{smith2020,\n  author = {Smith, Ann},\n  title = {One},\n  year = {2020}\n}\n\n@article{doe2021,\n  author = {Doe, Bob},\n  title = {Two},\n  year = {2021}\n}\n';

const toWord = async (markdown: string): Promise<Uint8Array> =>
  (await convertMdToDocx(markdown, { documentPath: '/paper/paper.md', sourceDir: '/paper', embedResolver, bibtex, authorName: 'Ann', file: markdown })).docx;
const back = async (docx: Uint8Array): Promise<string> => (await convertDocx(docx)).markdown;

/** `docx` with a part changed, as an edit in Word would */
async function edited(docx: Uint8Array, change: (xml: string) => string, path = 'word/document.xml'): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file(path)!.async('string'), now = change(xml);
  // An edit that changed nothing would show nothing
  expect(now).not.toBe(xml);
  zip.file(path, now);
  return zip.generateAsync({ type: 'uint8array' });
}

/** The cases of a fixture, by topic. A line is a paper, whose line ends are
 *  \n, and tabs ⇥. */
const topics = readFileSync(join(__dirname, '../test/fixtures/round-trip-cases.txt'), 'utf-8').split(/^#: /m).slice(1).map(text => {
  const [topic, ...lines] = text.split('\n');
  return [topic, lines.filter(line => line).map(line => line.replace(/\\n/g, '\n').replace(/⇥/g, '\t'))] as const;
});

/** Those of `papers` that come back otherwise, each with what came back */
async function changed(papers: readonly string[]): Promise<Array<{ paper: string; came: string }>> {
  const found: Array<{ paper: string; came: string }> = [];
  for (const paper of papers) {
    const came = await back(await toWord(paper));
    if (came !== paper) found.push({ paper, came });
  }
  return found;
}

describe('a paper comes back from Word as it was', () => {
  it.each(topics)('%s', async (_topic, papers) => {
    expect(papers.length).toBeGreaterThan(0);
    expect(await changed(papers)).toEqual([]);
  }, 30_000);

  // Of a set seed, as one of thousands can still find a paper no one wrote
  // that differs: `bun scripts/round-trip.ts --random` tries others
  it('random papers', async () => {
    expect(await changed(fc.sample(randomPaper, { numRuns: 400, seed: 20261229 }))).toEqual([]);
  }, 60_000);

  // `bun scripts/round-trip.ts --pairs` puts each pair everywhere
  it('every two kinds of block, one after the other', async () => {
    expect(await changed(blockPairs(false).map(([, paper]) => paper))).toEqual([]);
  }, 60_000);

  /** `paper`, and `section` it includes, as they come back */
  async function withSection(paper: string, section: string): Promise<[string, string | undefined]> {
    const reads: EmbedResolver = { resolveRelative: (from, path) => join(from, '..', path).replace(/\\/g, '/'), readFile: path => path === '/paper/parts/section.md' ? new TextEncoder().encode(section) : embedResolver.readFile(path) };
    const { docx } = await convertMdToDocx(paper, { documentPath: '/paper/paper.md', sourceDir: '/paper', embedResolver: reads, bibtex, authorName: 'Ann', file: paper });
    const { markdown, markdownFiles } = await convertDocx(docx);
    return [markdown, markdownFiles?.get('parts/section.md')];
  }
  const include = '{{< include parts/section.md >}}';

  it('random papers as a section of another', async () => {
    const paper = 'One.\n\n' + include + '\n\nTwo.\n';
    for (const section of fc.sample(randomPaper, { numRuns: 150, seed: 20261230 })) expect(await withSection(paper, section)).toEqual([paper, section]);
  }, 60_000);

  it.each([
    ['a list before a section that starts with one', '- a\n- b\n\n' + include + '\n', '- c\n- d\n'],
    ['a numbered list on both sides of a section', '1. a\n2. b\n\n' + include + '\n\n3. e\n4. f\n', '3. c\n4. d\n'],
    ['a numbered list that starts again in a section', '1. a\n2. b\n\n' + include + '\n\n1. e\n', '1. c\n2. d'],
    ['a section between blank lines', 'One.\n\n\n' + include + '\n\n\nTwo.\n', '\n\nText __b__.\n\n\n'],
    ['a section of a table without outer |', include + '\n', 'a|b\n-|-\n1|2\n'],
    ['a section of a picture by its label', include + '\n', 'See ![Alt][pic].\n\n[pic]: figures/a.png "Title"\n'],
    ['a section of only a comment', 'One.\n\n' + include + '\n\nTwo.\n', '<!-- nothing yet -->\n'],
    ['a section of only frontmatter', 'One.\n\n' + include + '\n\nTwo.\n', '---\ntitle: Later\n---\n'],
    ['a section of notes', 'A[^a].\n\n' + include + '\n\n[^a]: Of _a_.\n', 'B[^b].\n\n[^b]:  Of *b*.\n'],
  ])('%s', async (_name, paper, section) => {
    expect(await withSection(paper, section)).toEqual([paper, section]);
  });

  it('again after another trip, with the same Word file', async () => {
    const [paper] = fc.sample(randomPaper, { numRuns: 1, seed: 7 });
    const first = await back(await toWord(paper));
    expect(await back(await toWord(first))).toBe(paper);
  });
});

// What still comes back otherwise. One that comes back right goes with the
// cases above.
describe('a paper that doesn\'t come back as it was yet', () => {
  it.each([
    ['a definition of a link to a data: URL', 'See [a][b].\n\n[b]: data:image/png;base64,AAAA'],
    ['the spaces before a cell\'s text in a grid table', '+-----+\n|  a  |\n+=====+\n| b   |\n+-----+'],
    ['a link that goes nowhere in a tracked change', '{++[Smith]()++}'],
    ['an equation of its own line in a heading', '# A $$x$$'],
    ['a \\ before the < of a URL in < and >', 'x \\<https://e.com>'],
    ['an alert\'s marker over an underline, which makes it a heading\'s text', '> [!NOTE]\n> a\n> ---\n> b'],
    ['a line of = after a quote\'s list item', '> - a\n> ==='],
    ['a comment between two of a table\'s directives', '<!-- table-font-size: 9 -->\n<!-- a -->\n<!-- table-digits: 2 -->\n| a |\n|---|\n| b |'],
    ['a line of an HTML block of a picture', '<img src="a.png"/>\n</details>'],
    ['a script in emphasis next to one that isn\'t', '_e_<sup>_i_ t</sup>'],
    ['a tracked blank line apart from the changes beside it', '{++a++}{++\n\n++}{++b++}'],
    ['an e-mail address with a space between it and the <br> before it', 'a<br> a@b.org'],
    ['#s before a heading\'s label', '### a ## {#x}'],
  ])('%s', async (_name, paper) => {
    expect(await back(await toWord(paper))).not.toBe(paper);
  });
});

describe('an edit in Word changes only what was edited', () => {
  // Written each of the ways that import wouldn't
  const paper = [
    '---', 'title: A paper', '# The authors', 'author:  Ann', '---', '',
    'Old title', '=========', '',
    'This starts', 'on __one__ line, and', 'goes on\\*.', '', '',
    '* item *one*', '* item two', '  that goes on', '',
    '1) first', '2) second', '',
    '|a|b|', '|:--|---|', '|c|d|', '|e|f|', '',
    '>A quote', '>goes on.', '',
    'See [the site][s] and a note.[^n]', '', '[s]: https://e.com "Site"', '[^n]: Of _this_.', '',
    '~~~r', 'x  <- 1', '~~~', '', '***', '',
    'Text {#c}with a comment{/c}, $a_{1}$, and @smith2020.', '', '{#c>>Check<<}', '',
    'The end.', '', '',
  ].join('\n');

  it('and nothing, where nothing was', async () => {
    expect(await back(await toWord(paper))).toBe(paper);
  });

  it.each([
    ['a paragraph on some lines', 'This starts', 'This now starts'],
    ['emphasis', 'on __one__', 'on __two__', '<w:rPr><w:b/></w:rPr><w:t>one</w:t>', '<w:rPr><w:b/></w:rPr><w:t>two</w:t>'],
    ['the last of its lines', 'goes on\\*.', 'goes further\\*.', 'goes on*.', 'goes further*.'],
    ['a heading', 'Old title', 'New title'],
    ['a list\'s item', 'item two', 'item 2'],
    ['a numbered item', 'second', 'last'],
    ['a table\'s cell', '|c|d|', '|C|d|', '<w:t>c</w:t>', '<w:t>C</w:t>'],
    ['a quote', '>A quote', '>One quote', '>A quote', '>One quote'],
    ['a link\'s text', '[the site][s]', '[our site][s]', 'the site', 'our site'],
    ['a line of code', 'x  <- 1', 'x  <- 2', 'x  &lt;- 1', 'x  &lt;- 2'],
    ['the text of a comment\'s range', 'with a comment', 'with one comment'],
    ['the end', 'The end.', 'The very end.'],
  ])('%s', async (_name, from, to, was = from, now = to) => {
    expect(paper.split(from)).toHaveLength(2);
    expect(await back(await edited(await toWord(paper), xml => {
      expect(xml.split(was)).toHaveLength(2);
      return xml.replace(was, now);
    }))).toBe(paper.replace(from, to));
  });

  it('a note', async () => {
    expect(await back(await edited(await toWord(paper), xml => xml.replace('Of ', 'All of '), 'word/footnotes.xml'))).toBe(paper.replace('Of _this_', 'All of _this_'));
  });

  /** The paragraph of the body that holds `text` */
  const paragraphOf = (xml: string, text: string): string => {
    const at = xml.indexOf(text), start = Math.max(xml.lastIndexOf('<w:p>', at), xml.lastIndexOf('<w:p ', at));
    return xml.slice(start, xml.indexOf('</w:p>', at) + '</w:p>'.length);
  };

  it('a paragraph deleted', async () => {
    expect(await back(await edited(await toWord(paper), xml => xml.replace(paragraphOf(xml, 'This starts'), ''))))
      .toBe(paper.replace('This starts\non __one__ line, and\ngoes on\\*.\n\n', ''));
  });

  it('a paragraph added', async () => {
    expect(await back(await edited(await toWord(paper), xml => xml.replace(paragraphOf(xml, 'This starts'), own => own + '<w:p><w:r><w:t>New text.</w:t></w:r></w:p>'))))
      .toBe(paper.replace('goes on\\*.\n', 'goes on\\*.\n\nNew text.\n'));
  });

  it('a row deleted from a table', async () => {
    expect(await back(await edited(await toWord(paper), xml => xml.replace(/<w:tr\b(?:(?!<\/w:tr>).)*<w:t>e<\/w:t>.*?<\/w:tr>/s, '')))).toBe(paper.replace('|e|f|\n', ''));
  });

  it('text added and deleted with changes tracked', async () => {
    expect(await back(await edited(await toWord(paper), xml => xml.replace('<w:r><w:t>The end.</w:t></w:r>',
      '<w:r><w:t xml:space="preserve">The </w:t></w:r><w:ins w:id="901" w:author="Bob"><w:r><w:t xml:space="preserve">very </w:t></w:r></w:ins><w:del w:id="902" w:author="Bob"><w:r><w:delText>end</w:delText></w:r></w:del><w:r><w:t>.</w:t></w:r>'))))
      .toBe(paper.replace('The end.', 'The {++very ++}{--end--}.'));
  });

  it('a word replaced by two equations with changes tracked', async () => {
    const paper = 'See rates and $x$ here.\n', by = ' w:id="901" w:author="Bo" w:date="2024-05-06T07:08:00Z">';
    const markdown = await back(await edited(await toWord(paper), xml => {
      const equation = xml.match(/<m:oMath>.*?<\/m:oMath>/s)![0];
      return xml.replace(/<w:r><w:t[^>]*>See rates and <\/w:t><\/w:r>/, () => '<w:r><w:t xml:space="preserve">See </w:t></w:r><w:del' + by + '<w:r><w:delText>rates</w:delText></w:r></w:del><w:ins' + by + equation + equation + '</w:ins><w:r><w:t xml:space="preserve"> and </w:t></w:r>');
    }));
    expect(markdown).toBe('See {~~rates~>$x$~~}{++$x$++} and $x$ here.\n');
    expect(await back(await toWord(markdown))).toBe(markdown);
  });

  it('a comma deleted with changes tracked, after an address, where changes say who made them', async () => {
    const deleted = '<w:del w:id="901" w:author="Bo"><w:r><w:delText>,</w:delText></w:r></w:del>';
    // Bare in the paper, and a link someone made in Word
    for (const address of ['https://e.com/b', 'https://e.com']) for (const link of [address, '[here](' + address + ')']) {
      const paper = await toWord('See ' + link + ', y {++a++}{@Ann}.\n');
      expect(await back(await edited(paper, xml => (link === address ? xml : xml.replace(/<w:bookmark(?:Start|End) [^>]*>/g, '').replace('>here<', '>' + address + '<'))
        .replace(/<w:r><w:t[^>]*>, y <\/w:t><\/w:r>/, () => deleted + '<w:r><w:t xml:space="preserve"> y </w:t></w:r>'))))
        .toBe('See [' + address + '](' + address + '){--,--}{@Bo} y {++a++}{@Ann}.\n');
    }
    // Before a change that ends past another address
    const paper = await toWord('See [here](https://e.com/b)[there](https://e.com) {++a++}{@Ann}.\n');
    expect(await back(await edited(paper, xml => xml.replace(/<w:bookmark(?:Start|End) [^>]*>/g, '').replace('>here<', '>https://e.com/b<').replace('>there<', '>https://e.com<')
      .replace(/<w:hyperlink (?:(?!<w:hyperlink ).)*https:\/\/e\.com<.*?<\/w:hyperlink>/s, link => '<w:ins w:id="901" w:author="Bo">' + link + '</w:ins>'))))
      .toBe('See [https://e.com/b](https://e.com/b){++https://e.com++}{@Bo} {++a++}{@Ann}.\n');
  });

  it('text added with changes tracked, before emphasis in other forms', async () => {
    const paper = 'Alpha __beta__ and <i>gamma</i>, **{++delta++}**, _x_ *y* **z**.\n';
    const change = '<w:ins w:id="901" w:author="Bo" w:date="2024-05-06T07:08:00Z"><w:r><w:t xml:space="preserve">New </w:t></w:r></w:ins>';
    expect(await back(await edited(await toWord(paper), xml => xml.replace(/<w:r>(?=<w:t[^>]*>Alpha )/, run => change + run)))).toBe('{++New ++}' + paper);
    // An export before changes counted apart, whose numbers have them too
    expect(emphasisWriter([[1, ['_']]], {}, true)('{++by++} *age* and *sex*')).toBe('{++by++} _age_ and *sex*');
    expect(emphasisWriter([[0, ['_']]])('{++by++} *age* and *sex*')).toBe('{++by++} _age_ and *sex*');
  });

  it('a note and a comment added before the others, which Word numbers again', async () => {
    const paper = 'A b.\n\nC[^x] {#ann}c{/ann} {==e==}{>>f<<}.\n\n{#ann>>x<<}\n\nD[^1] and[^x].\n\n[^1]: One.\n\n[^x]: Two.\n';
    const zip = await JSZip.loadAsync(await toWord(paper));
    const later = (xml: string, element: string) => xml.replace(new RegExp('(<w:' + element + '\\w* w:id=")(\\d+)', 'g'), (_all, start: string, id: string) => start + (Number(id) + 1));
    const change = async (path: string, edit: (xml: string) => string) => { zip.file(path, edit(await zip.file(path)!.async('string'))); };
    await change('word/document.xml', xml => later(later(xml, 'footnote'), 'comment').replace('<w:t>A b.</w:t></w:r>',
      '$&<w:r><w:footnoteReference w:id="1"/></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>new</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>'));
    await change('word/footnotes.xml', xml => later(xml, 'footnote').replace('<w:footnote w:id="2">', '<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> New note.</w:t></w:r></w:p></w:footnote>$&'));
    await change('word/comments.xml', xml => later(xml, 'comment').replace('<w:comment w:id="1"', '<w:comment w:id="0" w:author="Bob"><w:p w14:paraId="4AB1C2D3" w14:textId="77777777"><w:r><w:t>Hm</w:t></w:r></w:p></w:comment>$&'));
    expect(await back(await zip.generateAsync({ type: 'uint8array' })))
      .toBe(paper.replace('A b.', 'A b.[^2]{==new==}{>>@Bob | Hm<<}').replace('[^x]: Two.', '[^2]: New note.\n\n[^x]: Two.'));
  });

  it.each([
    ['whose text is after the paragraph', 'Text {#1}rates{/1} more {==a b==}{>>One<<}.\n\n{#1>>Gone<<}\n\nTwo.\n', 'Text rates more {==a b==}{>>One<<}.\n\nTwo.\n'],
    ['whose text is before another\'s', 'Text {#a}rates{/a} more {#b}of{/b}.\n\n{#a>>Gone<<} {#b>>Kept<<}\n\nTwo.\n', 'Text rates more {#b}of{/b}.\n\n{#b>>Kept<<}\n\nTwo.\n'],
    ['whose text is in a quote', '> Text {#a}rates{/a}.\n>\n> {#a>>Gone<<}\n>\n> Two.\n', '> Text rates.\n>\n> Two.\n'],
    ['whose text is in a note', 'Text.[^1]\n\n[^1]: A {#a}b{/a}.\n\n    {#a>>Gone<<}\n\n    More.\n', 'Text.[^1]\n\n[^1]: A b.\n\n    More.\n'],
    ['whose text is over another\'s', 'Text {#a}rates{/a} more {#b}of{/b}.\n\n{#a>>Gone<<}\n{#b>>Kept<<}\n\nTwo.\n', 'Text rates more {#b}of{/b}.\n\n{#b>>Kept<<}\n\nTwo.\n'],
  ])('a comment deleted, %s', async (_name, before, after) => {
    // The first, after which Word numbers the others again
    const zip = await JSZip.loadAsync(await toWord(before)), again = (xml: string) => xml.replace(/(<w:comment\w* w:id=")(\d+)/g, (_all, start: string, id: string) => start + (Number(id) - 1));
    const change = async (path: string, gone: RegExp) => { zip.file(path, again((await zip.file(path)!.async('string')).replace(gone, ''))); };
    await change('word/comments.xml', /<w:comment w:id="0".*?<\/w:comment>/s);
    for (const path of ['word/document.xml', 'word/footnotes.xml']) if (zip.file(path)) await change(path, /<w:commentRange(?:Start|End) w:id="0"\/>|<w:r><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:commentReference w:id="0"\/><\/w:r>/g);
    expect(await back(await zip.generateAsync({ type: 'uint8array' }))).toBe(after);
  });

  // Export says these in Word for who reads it, and import leaves them out
  it.each([
    ['a missing citation', 'See [@nope] {==here==}{>>One<<}.\n\nEnd.\n', 'Citation data for @nope was not found in the bibliography file.', 'See [@nope] {==here==}{>>One<<}.\n\nEnd.\n\n{==Citation data for @nope was not found in the bibliography file.==}{>>@Bob | Fix<<}\n'],
    ['a missing table', 'A {==b==}{>>One<<}.\n\n<!-- embed: gone.csv -->\n\nEnd.\n', 'could not embed', 'A {==b==}{>>One<<}.\n\n<!-- embed: gone.csv -->\n\n{==<p><strong&gt;Error: could not embed gone.csv — file not found</strong></p>==}{>>@Bob | Fix<<}\n\nEnd.\n'],
  ])('a comment on what export says of %s, which stays with it, and one on more, which stays without', async (_name, paper, said, commented) => {
    const docx = await toWord(paper), START = '<w:commentRangeStart w:id="7"/>', END = '<w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r>';
    const run = (text: string) => new RegExp('<w:r>(?:(?!</w:r>).)*' + text + '(?:(?!</w:r>).)*</w:r>', 's');
    const comment = async (from: string, to: string) => back(await edited(await edited(docx, xml => xml.replace(run(from), found => START + found).replace(run(to), found => found + END)),
      xml => xml.replace('</w:comments>', '<w:comment w:id="7" w:author="Bob"><w:p><w:r><w:t>Fix</w:t></w:r></w:p></w:comment>$&'), 'word/comments.xml'));
    expect(await comment(said, said)).toBe(commented);
    const [first, last] = paper.indexOf('embed') === -1 ? ['End', said] : [said, 'End'];
    expect(await comment(first, last)).toBe(paper.replace('End.', '{==End.==}{>>@Bob | Fix<<}'));
  });

  it('a line added to a comment on text in a grid table, whose columns stay as wide', async () => {
    const line = (c: string) => '+' + c.repeat(42) + '+' + c.repeat(14) + '+\n', row = (a: string, b: string) => '| ' + a.padEnd(40) + ' | ' + b.padEnd(12) + ' |\n';
    const table = (cell: string) => line('-') + row('Term', 'Model') + line('=') + row(cell, 'P(Y|X)') + line('-');
    expect(await back(await edited(await toWord(table('The {#1}rate{/1}{#1>>Check<<} rose')), xml => xml.replace('<w:t>Check</w:t>', '$&<w:br/><w:t>it</w:t>'), 'word/comments.xml')))
      .toBe(table('The {#1}rate{/1} rose') + '\n{#1>>Check\nit<<}\n');
  });

  it.each([
    ['an item right over the next', 'A.[^1]\n\n[^1]: A.\n\n    1. a\n    2. b\n', 'a', 'A.[^1]\n\n[^1]: A.\n\n    2. b\n'],
    ['an item between an HTML table and another', 'x[^n]\n\n[^n]: A.\n\n    <table>\n    <tr><td>c</td></tr>\n    </table>\n\n    - a\n    - b\n', 'a', 'x[^n]\n\n[^n]: A.\n\n    <table>\n    <tr><td>c</td></tr>\n    </table>\n\n    - b\n'],
    ['code right over text', 'x[^n]\n\n[^n]: Text:\n    ```r\n    a\n    ```\n    More.\n', 'a', 'x[^n]\n\n[^n]: Text:\n\n    More.\n'],
  ])('%s deleted in a note', async (_name, before, text, after) => {
    expect(await back(await edited(await toWord(before), xml => xml.replace(/<w:p[ >](?:(?!<\/w:p>).)*<\/w:p>/gs, paragraph => paragraph.includes('>' + text + '</w:t>') ? '' : paragraph), 'word/footnotes.xml'))).toBe(after);
  });

  it('keeps all of Word\'s text, whatever is edited in a random paper', async () => {
    const lost: Array<{ paper: string; edit: string; words: string[] }> = [];
    let n = 0;
    // Import leaves out the bibliography, which export writes, with what's typed
    // in it, and text joined to a cross-reference can go on its label
    const papers = fc.sample(randomPaper, { numRuns: 60, seed: 20_260 }).map(paper => paper.replace(/\[[^\[\]]*@[^\[\]]*\]/g, 'cited').replace(/@(?:tbl|fig)-a/g, 'it'));
    for (const paper of papers) {
      const zip = await JSZip.loadAsync(await toWord(paper)), xml = await zip.file('word/document.xml')!.async('string');
      const start = xml.indexOf('<w:body>') + '<w:body>'.length, end = xml.lastIndexOf('<w:sectPr');
      for (const [edit, blocks] of wordEdits(blocksOf(xml.slice(start, end)))) {
        // Some of the thousands there are, of every kind and place
        if (n++ % 17 !== 0) continue;
        const now = xml.slice(0, start) + blocks.join('') + xml.slice(end);
        zip.file('word/document.xml', now);
        const again = await JSZip.loadAsync(await toWord(await back(await zip.generateAsync({ type: 'uint8array' })))), shown = wordsShown(await again.file('word/document.xml')!.async('string'));
        const words = [...wordsShown(now)].filter(([word, times]) => (shown.get(word) ?? 0) < times).map(([word]) => word);
        if (words.length > 0) lost.push({ paper, edit, words });
      }
    }
    expect(lost).toEqual([]);
  }, 120_000);

  // Its mark is then before what came after it, which it says nothing of
  it.each([
    ['text', 'a $\\dfrac{a}{b}$ b', 'a  b'],
    ['a citation', 'a $\\dfrac{a}{b}$[@smith2020;\n@doe2021] b', 'a [@smith2020;\n@doe2021] b'],
    ['a picture', 'a $\\dfrac{a}{b}$![Alt](a.png){width=9} b', 'a ![Alt](a.png){width=9} b'],
    ['an equation', 'a $\\dfrac{a}{b}$ $\\dfrac{c}{d}$ b', 'a  $\\dfrac{c}{d}$ b'],
  ])('an equation deleted before %s', async (_name, before, after) => {
    expect(await back(await edited(await toWord(before), xml => xml.replace(/<m:oMath>.*?<\/m:oMath>/s, '')))).toBe(after);
  });

  /** The paragraphs and tables of a body, for an edit of whole ones */
  type Blocks = string[];
  async function editedBlocks(docx: Uint8Array, change: (blocks: Blocks) => void): Promise<Uint8Array> {
    return edited(docx, xml => {
      const start = xml.indexOf('<w:body>') + '<w:body>'.length, end = xml.lastIndexOf('<w:sectPr');
      const blocks = xml.slice(start, end).match(/<w:p [^>]*\/>|<w:p[ >].*?<\/w:p>|<w:tbl>.*?<\/w:tbl>/gs) ?? [];
      const before = blocks.join('');
      change(blocks);
      expect(blocks.join('')).not.toBe(before);
      return xml.slice(0, start) + blocks.join('') + xml.slice(end);
    });
  }
  const START = /^<w:p [^>]*>(?:<w:pPr>.*?<\/w:pPr>)?/s;
  const run = (text: string) => '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r>';
  const remove = (n: number) => (blocks: Blocks) => { blocks.splice(n, 1); };
  const swap = (n: number) => (blocks: Blocks) => { [blocks[n], blocks[n + 1]] = [blocks[n + 1], blocks[n]]; };
  /** Delete at the end of a paragraph */
  const join = (n: number) => (blocks: Blocks) => { blocks.splice(n, 2, blocks[n].replace(/<\/w:p>$/, '') + blocks[n + 1].replace(START, '')); };
  /** Enter at the end of a paragraph, and text. Word copies no bookmark. */
  const addAfter = (n: number, text: string) => (blocks: Blocks) => { blocks.splice(n + 1, 0, START.exec(blocks[n])![0] + run(text) + '</w:p>'); };
  const rows = (change: (rows: string[]) => void) => (blocks: Blocks) => {
    const n = blocks.findIndex(block => block.startsWith('<w:tbl>')), own = blocks[n].match(/<w:tr[ >].*?<\/w:tr>/gs)!, at = blocks[n].indexOf(own[0]);
    const end = blocks[n].slice(blocks[n].lastIndexOf('</w:tr>') + '</w:tr>'.length);
    change(own);
    blocks[n] = blocks[n].slice(0, at) + own.join('') + end;
  };
  const copyOf = (row: string, text: string) => row.replace(/<w:bookmark\w+ [^>]*>/g, '').replace(/<w:t[ >][^<]*<\/w:t>/g, '<w:t>' + text + '</w:t>');

  it.each<[string, string, (blocks: Blocks) => void, string]>([
    ['the first of three paragraphs deleted', 'One\n\n\nTwo __b__\n\nThree\n', remove(0), 'Two __b__\n\nThree\n'],
    ['the middle one deleted', 'One\n\n\nTwo\n\nThree\n', remove(1), 'One\n\nThree\n'],
    ['the last one deleted', 'One\n\nTwo\n\n\nThree', remove(2), 'One\n\nTwo'],
    ['a list between texts deleted', 'One\n* a\n\nTwo\n', remove(1), 'One\n\nTwo\n'],
    ['a rule deleted', 'One\n\n***\n\nTwo\n', remove(1), 'One\n\nTwo\n'],
    ['paragraphs swapped', 'One __a__\n\nTwo\\* *b*\n', swap(0), 'Two\\* *b*\n\nOne __a__\n'],
    ['the paragraph after a heading over = joined to it', 'Title\n=====\n\nText __b__.\n', join(0), 'TitleText __b__.\n=====\n'],
    ['the paragraph after a closed heading joined to it', '## Title ##\n\nText __b__.\n', join(0), '## TitleText __b__. ##\n'],
    ['two paragraphs joined', 'One\ntwo\\*\n\nthree __four__\nfive\n', join(0), 'One\ntwo\\*three __four__\nfive\n'],
    ['an equation\'s paragraph joined to the one before', 'A:\n\n$x$ is __b__\n', join(0), 'A:$x$ is __b__\n'],
    ['a row deleted', '|a|b|\n|-|-|\n|c|d|\n| e | f |\n', rows(own => own.splice(1, 1)), '|a|b|\n|-|-|\n| e | f |\n'],
    ['a row added', '|a|b|\n|-|-|\n|c|d|\n|e|f|\n', rows(own => own.splice(2, 0, copyOf(own[1], 'new'))), '|a|b|\n|-|-|\n|c|d|\n|new|new|\n|e|f|\n'],
    ['the first row of an HTML table deleted', '<table>\n<tr><td>a</td></tr>\n<tr><td>b</td></tr>\n</table>\n', rows(own => own.splice(0, 1)), '<table>\n<tr><td>b</td></tr>\n</table>\n'],
    ['a block of code deleted', 'One\n\n~~~r\na\nb\n~~~\n\nTwo\n', blocks => { blocks.splice(1, 3); }, 'One\n\nTwo\n'],
    ['the first line of code deleted', '~~~r\na\nb\nc\n~~~\n\nTwo\n', remove(0), '~~~r\nb\nc\n~~~\n\nTwo\n'],
    ['the last line of code deleted', '~~~r\na\nb\nc\n~~~\n\nTwo\n', remove(2), '~~~r\na\nb\n~~~\n\nTwo\n'],
    ['an item added to a list with tabs', '-\ta\n-\tb\n\nText\n', addAfter(0, 'new'), '-\ta\n-\tnew\n-\tb\n\nText\n'],
    ['an item added at the end of a list', '* a\n* b\n\nText\n', addAfter(1, 'new'), '* a\n* b\n* new\n\nText\n'],
    ['the first item deleted', '3) a\n4) b\n5) c\n', remove(0), '3) b\n4) c\n'],
    ['text typed in an item of only code', '-     x <- 1\n- b\n', blocks => { blocks[0] = blocks[0].replace('</w:p>', run('typed') + '</w:p>'); }, '- typed\n\n      x <- 1\n- b\n'],
    ['the paragraph with a note\'s reference deleted', 'A[^n] b.\n\nGone[^m].\n\n[^n]: Note.\n[^m]: M.\n\nC.\n', remove(1), 'A[^n] b.\n\n[^n]: Note.\n\nC.\n'],
    ['the paragraph before a note\'s definition deleted', 'A[^n] b.\n\nGone.\n\n[^n]: Note.\n\nC.\n', remove(1), 'A[^n] b.\n\n[^n]: Note.\n\nC.\n'],
    ['the space between two reference links deleted', '[a] [b]\n\n[a]: /one\n[b]: /two\n', blocks => { blocks[0] = blocks[0].replace(/<w:r><w:t xml:space="preserve"> <\/w:t><\/w:r>/, ''); }, '[a][][b]\n\n[a]: /one\n[b]: /two\n'],
    ['the text before a link that goes nowhere in bold deleted', '**See [Smith]() for more**\n', blocks => { blocks[0] = blocks[0].replace('See ', ''); }, '**[Smith]() for more**\n'],
    ['the text before a reference link and a : deleted', 'See [Smith]: yes\n\n[Smith]: https://e.com\n', blocks => { blocks[0] = blocks[0].replace('See ', ''); }, '[Smith][]: yes\n\n[Smith]: https://e.com\n'],
    ['the space between a reference link and a ( deleted', 'See [Smith] (a(b(c))).\n\n[Smith]: https://e.com\n', blocks => { blocks[0] = blocks[0].replace('> (', '>('); }, 'See [Smith][Smith](a(b(c))).\n\n[Smith]: https://e.com\n'],
    ['the same with much in the parentheses', 'See [Smith] (' + 'x'.repeat(1500) + ').\n\n[Smith]: https://e.com\n', blocks => { blocks[0] = blocks[0].replace('> (', '>('); }, 'See [Smith][Smith](' + 'x'.repeat(1500) + ').\n\n[Smith]: https://e.com\n'],
    ['a space deleted in an HTML table\'s cell that shows each', '<table>\n<tr><td style="white-space: pre-wrap">a  b</td></tr>\n</table>\n', blocks => { blocks[0] = blocks[0].replace('a  b', 'a b'); }, '<table>\n<tr><td style="white-space: pre-wrap">a b</td></tr>\n</table>\n'],
    ['the same in one whose tags are in capitals', '<table>\n<TR><TD style="white-space: pre-wrap">a  b</TD></TR>\n</table>\n', blocks => { blocks[0] = blocks[0].replace('a  b', 'a b'); }, '<table>\n<TR><TD style="white-space: pre-wrap">a b</TD></TR>\n</table>\n'],
    ['the text before a note and a : deleted', 'See[^1]: yes\n\n[^1]: N.\n', blocks => { blocks[0] = blocks[0].replace('See', ''); }, '[^1]\\: yes\n\n[^1]: N.\n'],
    ['the text before a line break of a tag deleted', 'a<br>\nb __c__\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t>a</w:t></w:r>', ''); }, '<br> b __c__\n'],
    ['the paragraph between an HTML table and a heading deleted', '<table>\n<tr><td>x</td></tr>\n</table>\n\nMid.\n# H\nb\n', blocks => blocks.splice(1, 1), '<table>\n<tr><td>x</td></tr>\n</table>\n\n# H\nb\n'],
    ['the item between an item\'s HTML table and another deleted', '- item\n\n  <table>\n  <tr><td>c</td></tr>\n  </table>\n\n  - gone\n  - b\n- c\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('gone')), 1), '- item\n\n  <table>\n  <tr><td>c</td></tr>\n  </table>\n\n  - b\n- c\n'],
    ['the same where the table is indented more', '- item\n\n    <table><tr><td>c</td></tr></table>\n\n  - gone\n  - b\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('gone')), 1), '- item\n\n    <table><tr><td>c</td></tr></table>\n\n  - b\n'],
    ['the paragraph between an HTML table and a comment deleted', '<table>\n<tr><td>x</td></tr>\n</table>\n\nMid.\n<!-- c -->\nText.\n', blocks => blocks.splice(1, 1), '<table>\n<tr><td>x</td></tr>\n</table>\n\n<!-- c -->\nText.\n'],
    ['an empty item that stands for code joined to the paragraph before', 'Text:\n\n- ```\n  x\n  ```\n\nMore __b__.\n', blocks => { blocks[0] = blocks[0].replace('</w:p>', blocks[1].replace(START, '')); blocks.splice(1, 1); }, 'Text:\n\nMore __b__.\n'],
    ['a paragraph added under a heading whose text is right under it', '# A\nb\n', blocks => { blocks.splice(1, 0, '<w:p>' + run('New.') + '</w:p>'); }, '# A\n\nNew.\n\nb\n'],
    ['one added in an item under a heading there', '- a\n\n  ## A\n  b\n', addAfter(1, 'New.'), '- a\n\n  ## A\n\n  New.\n\n  b\n'],
    ['text typed that starts with a | over an underline', 'a\n---\n\nb __c__\n', blocks => { blocks[0] = blocks[0].replace(START, start => start + run('| ')); }, '&#124; a\n---\n\nb __c__\n'],
    ['the text before a line break of two spaces deleted', 'a  \nb __c__\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t>a</w:t></w:r>', ''); }, '\\\nb __c__\n'],
    ['the plain text of a link that goes nowhere deleted', '[a **b**]() c\n', blocks => { blocks[0] = blocks[0].replace(run('a '), ''); }, '[**b**]() c\n'],
    ['a quote added after one in a style', '<!-- style: note -->\n> b\n<!-- /style -->\n\nEnd.\n', addAfter(1, 'New.'), '<!-- style: note -->\n> b\n\n<!-- /style -->\n\n> New.\n\nEnd.\n'],
    ['the text of a list\'s last item under text deleted', 'One.\n* Note\n', blocks => { blocks[1] = blocks[1].replace(/<w:r><w:t>Note<\/w:t><\/w:r>/, ''); }, 'One.\n\n*\n'],
    ['text typed after a label at a paragraph\'s end', 'end {#sec-a}\n', blocks => { blocks[0] = blocks[0].replace(/<\/w:p>$/, run(': more') + '</w:p>'); }, 'end{#sec-a}: more\n'],
    ['the first paragraph of a quote after an alert deleted', '> [!NOTE]\n> a:\n>\n\n> 1. b\n> 1. c\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('>b<')), 1), '> [!NOTE]\n> a:\n>\n\n> 1. c\n'],
    ['the paragraph between two lists deleted, the second with code under a paragraph', '-   a\n\nMid.\n\n- c\n\n  d\n\n  ```\n  y\n  ```\n- e\n', remove(1), '-   a\n\n-   c\n\n    d\n\n    ```\n    y\n    ```\n-   e\n'],
    ['the paragraph between two lists deleted, the second with code', '-   a\n\nMid.\n\n- ```\n  x\n  ```\n- b\n\nEnd.\n', remove(1), '-   a\n-   ```\n    x\n    ```\n-   b\n\nEnd.\n'],
    ['the space between a citation and a link that goes nowhere deleted', 'a [@smith2020] [b]() c\n', blocks => { blocks[0] = blocks[0].replace(/(<\/w:r>)<w:r><w:t xml:space="preserve"> <\/w:t><\/w:r>/, '$1'); }, 'a [@smith2020]b c\n'],
    ['the first paragraph of a quote after one in a quote deleted', 'a\n\n> b\n> > c\n\n> One.\n> ---\n> Two.\n> ---\n> d\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('One.')), 1), 'a\n\n> b\n> > c\n\n> Two.\n> ---\n> d\n'],
    ['a heading between a quote in an item and text deleted', '- a\n\n  > b\n\n### Gone\nc\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('Gone')), 1), '- a\n\n  > b\n\nc\n'],
    ['a quote between a style\'s block and a section deleted', '<!-- style: note -->\na\n<!-- /style -->\n\n> q\n\n<!-- landscape -->\n\nx\n\n<!-- /landscape -->\n', blocks => blocks.splice(blocks.findIndex(block => block.includes('>q<')), 1), '<!-- style: note -->\na\n<!-- /style -->\n\n<!-- landscape -->\n\nx\n\n<!-- /landscape -->\n'],
    ['a paragraph added after a quote\'s heading', '> # A\n> b\n', blocks => { blocks.splice(2, 0, blocks[2].replace(/<w:bookmark[^>]*>/g, '').replace('>b<', '>new<')); }, '> # A\n>\n> new\n>\n> b\n'],
    ['the space between a reference link and another deleted', '[a] [b](/u)\n\n[a]: /one\n', blocks => { blocks[0] = blocks[0].replace(/<w:r><w:t xml:space="preserve"> <\/w:t><\/w:r>/, ''); }, '[a][][b](/u)\n\n[a]: /one\n'],
    ['the space between one and a link that goes nowhere deleted', '[a] [b]()\n\n[a]: /one\n[b]: /two\n', blocks => { blocks[0] = blocks[0].replace(/<w:r><w:t xml:space="preserve"> <\/w:t><\/w:r>/, ''); }, '[a][][b]()\n\n[a]: /one\n[b]: /two\n'],
    ['a fence typed at a paragraph\'s start', 'One __a__.\n\nTwo.\n', blocks => { blocks[1] = blocks[1].replace(START, start => start + run('~~~ ')); }, 'One __a__.\n\n\\~~~ Two.\n'],
    ['the text before such a link and a : over a hard space deleted', 'See [A]: 10\u00A0mg\n\n[A]: /a\n', blocks => { blocks[0] = blocks[0].replace('See ', ''); }, '[A][]: 10\u00A0mg\n\n[A]: /a\n'],
    ['a heading between text that ends in a comment and text deleted', 'A <!--x-->\n\n# Remove\nB\n', remove(1), 'A <!--x-->\n\nB\n'],
    ['a cell of a row with no outer | that now starts as a quote does', 'a|b\n-|-\nc|d\n', rows(own => { own[1] = own[1].replace('<w:t>c</w:t>', '<w:t>&gt; 0.05</w:t>'); }), 'a|b\n-|-\n|> 0.05|d\n'],
    ['the first cell of a row with no outer | emptied', 'a|b\n-|-\nc|d\n', rows(own => { own[1] = own[1].replace(/<w:r><w:t>c<\/w:t><\/w:r>/, ''); }), 'a|b\n-|-\n||d\n'],
    ['the last cell of a header with no outer | emptied', 'a|b\n-|-\nc|d\n', rows(own => { own[0] = own[0].replace(/<w:t>b<\/w:t>/, ''); }), 'a||\n-|-\nc|d\n'],
    ['the end of a link that goes nowhere deleted', 'See [Ann *Smith*]() for more.\n', blocks => { blocks[0] = blocks[0].replace(/<w:r><w:rPr><w:i\/><\/w:rPr>.*(?=<\/w:p>)/s, ''); }, 'See Ann\n'],
    ['a word in one changed', 'See [Smith]() for more.\n', blocks => { blocks[0] = blocks[0].replace('Smith', 'Jones'); }, 'See [Jones]() for more.\n'],
    ['an item added to a list with blank lines between', '1. a\n\n2. b\n\n3. c\n', addAfter(0, 'new'), '1. a\n\n2. new\n\n3. b\n\n4. c\n'],
    ['the first item of one with some deleted', '- a\n- b\n\n- c\n- d\n', remove(0), '- b\n\n- c\n- d\n'],
    ['an item added to one with some', '- a\n- b\n\n- c\n- d\n', addAfter(0, 'new'), '- a\n- new\n- b\n\n- c\n- d\n'],
    ['a row added to an HTML table', '<table>\n  <tr><td>a</td></tr>\n  <tr><td>b</td></tr>\n</table>\n', rows(own => own.splice(1, 0, copyOf(own[0], 'new'))), '<table>\n  <tr><td>a</td></tr>\n  <tr><td>new</td></tr>\n  <tr><td>b</td></tr>\n</table>\n'],
    ['a cell of an HTML table emptied', '<table>\n  <tr>\n    <td>\n      a\n    </td>\n    <td>\n      b\n    </td>\n  </tr>\n</table>\n', rows(own => { own[0] = own[0].replace(/<w:r><w:t>a<\/w:t><\/w:r>/, ''); }), '<table>\n  <tr>\n    <td></td>\n    <td>\n      b\n    </td>\n  </tr>\n</table>\n'],
    ['a paragraph added to a cell that holds a comment\'s text', '{#1}a{/1}\n\n| b{#1>>note<<} |\n|---|\n\nAfter.\n', rows(own => { own[0] = own[0].replace('</w:tc>', '<w:p><w:r><w:t>new</w:t></w:r></w:p></w:tc>'); }),
      '{#1}a{/1}\n\n<table>\n  <tr>\n    <th>\n      <p>b</p>\n      <p>new</p>\n    </th>\n  </tr>\n</table>\n\n{#1>>note<<}\n\nAfter.\n'],
    ['the text between two equations deleted', 'a $x$ $\\alpha$ $y$ b\n', blocks => { blocks[0] = blocks[0].replaceAll('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, 'a $x\\alpha y$ b\n'],
    ['the same after a number, which then is no price', 'a $2$ $ x $ b\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, 'a $2{} x $ b\n'],
    ['the space between a link with a comment and one with a title deleted', '[a {==b==}{>>c<<}](u) [e](u "T")\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, '[a {==b==}{>>c<<}](u)[e](u "T")\n'],
    ['the space between a link with a title and one without deleted', '[a{>>c<<}b](u "t") [d](u)\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, '[a{>>c<<}b](u "t")[d](u)\n'],
    ['the space between an equation struck out and the next deleted', 'a ~~$2$~~ $3$ b\n', blocks => { blocks[0] = blocks[0].replace(/(<\/m:oMath>(?:<w:bookmark[^>]*>)*)<w:r><w:t xml:space="preserve"> <\/w:t><\/w:r>/, '$1'); }, 'a ~~$2$~~$3$ b\n'],
    ['a [^2] of no note typed after a web address', 'See https://e.org/x. More.\n', blocks => { blocks[0] = blocks[0].replace('. More', '.[^2] More'); }, 'See https://e.org/x.[^2] More.\n'],
    ['a [^1] typed after a web address, where there is such a note', 'See https://e.org/x. More.[^1]\n\n[^1]: N.\n', blocks => { blocks[0] = blocks[0].replace('. More', '.[^1] More'); }, 'See [https://e.org/x](https://e.org/x).\\[^1] More.[^1]\n\n[^1]: N.\n'],
    ['the space between an equation struck out with its text and the next deleted', 'a ~~of $2$~~ $3$ b\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, 'a ~~of $2$~~$3$ b\n'],
    ['the space between two equations in bold deleted', 'a **of $2$ $3$ c** b\n', blocks => { blocks[0] = blocks[0].replace(/(<\/m:oMath>)<w:r>(?:(?!<\/w:r>).)*> <\/w:t><\/w:r>(?=(?:<w:bookmark[^>]*>)*<m:oMath>)/, '$1'); }, 'a **of $23$ c** b\n'],
    ['the space after a number, before an equation with a < in it, deleted', 'a $2$ $ <x$ b\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, 'a $2{} <x$ b\n'],
    ['the space after an equation of two lines that ends in a command deleted', 'a $a\n\\alpha$ $x$ b\n', blocks => { blocks[0] = blocks[0].replace(/(<\/m:oMath>)(?:<w:bookmark[^>]*>)*<w:r>(?:(?!<\/w:r>).)*<\/w:r>(?=(?:<w:bookmark[^>]*>)*<m:oMath>)/, '$1'); }, 'a $a\n\\alpha x$ b\n'],
    ['the same between two of two lines', 'a $a\n\\alpha$ $x\n= y$ b\n', blocks => { blocks[0] = blocks[0].replace(/(<\/m:oMath>)(?:<w:bookmark[^>]*>)*<w:r>(?:(?!<\/w:r>).)*<\/w:r>(?=(?:<w:bookmark[^>]*>)*<m:oMath>)/, '$1'); }, 'a $a\n\\alpha x\n= y$ b\n'],
    ['the text between an equation and an exponent deleted', 'a $x$ $^2$ b\n', blocks => { blocks[0] = blocks[0].replace('<w:r><w:t xml:space="preserve"> </w:t></w:r>', ''); }, 'a $x{}^2$ b\n'],
    ['a word deleted that made text no definition', '[P]: A B:\n', blocks => { blocks[0] = blocks[0].replace('A B:', 'A:'); }, '\\[P]: A:\n'],
    ['a word before a link with a comment on part of it', 'See [the {==table==}{>>Which?<<} here](https://e.com).\n', blocks => { blocks[0] = blocks[0].replace('See ', 'Read '); }, 'Read [the {==table==}{>>Which?<<} here](https://e.com).\n'],
    ['the header of an HTML table deleted', '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>A</td></tr></tbody></table>\n', rows(own => own.splice(0, 1)), '<table><tbody><tr><td>A</td></tr></tbody></table>\n'],
    ['the last row of an HTML table\'s body deleted', '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>A</td></tr></tbody></table>\n', rows(own => own.splice(1, 1)), '<table><thead><tr><th>H</th></tr></thead></table>\n'],
    ['the first row under an HTML table\'s header deleted', '<table>\n<thead>\n<tr><th>h</th></tr>\n</thead>\n<tbody>\n  <tr class="x"><td>a</td></tr>\n  <tr><td>b</td></tr>\n</tbody>\n</table>\n', rows(own => own.splice(1, 1)), '<table>\n<thead>\n<tr><th>h</th></tr>\n</thead>\n<tbody>\n  <tr><td>b</td></tr>\n</tbody>\n</table>\n'],
    ['a word in a quoted title', '---\ntitle: "Rates: a study"\n---\n\nText.\n', blocks => { blocks[0] = blocks[0].replace('a study', 'a new study'); }, '---\ntitle: "Rates: a new study"\n---\n\nText.\n'],
    ['the same in single quotes', "---\ntitle: 'Ann''s rates: a study'\n---\n\nText.\n", blocks => { blocks[0] = blocks[0].replace('a study', 'a new study'); }, "---\ntitle: 'Ann''s rates: a new study'\n---\n\nText.\n"],
    ['a word before a citation the bibliography lacks', 'Rates rose.[@gone2020] More.\n', blocks => { blocks[0] = blocks[0].replace('[@gone2020]', ' They did.[@gone2020]'); }, 'Rates rose. They did.[@gone2020] More.\n'],
    ['the paper\'s first paragraph, with its note, deleted', 'A[^1].\n\n[^1]: One.\n\nC.\n', remove(0), 'C.\n'],
    ['a quote swapped with text', 'One.\n\n>a\n>b\n\nTwo.\n', blocks => { blocks.splice(4, 0, ...blocks.splice(0, 1)); }, '>a\n>b\n\nOne.\n\nTwo.\n'],
  ])('%s', async (_name, before, edit, after) => {
    expect(await back(await editedBlocks(await toWord(before), edit))).toBe(after);
  });

  // Whatever goes, import reads what's left, with no mark of its own in it
  it('parts of a random paper deleted', async () => {
    const parts = /<w:r>(?:(?!<\/w:r>).)*<\/w:r>|<m:oMath>(?:(?!<\/m:oMath>).)*<\/m:oMath>|<w:p [^>]*>(?:(?!<\/w:p>|<w:p[ >]).)*<\/w:p>(?!<\/w:tc>)|<w:tr>(?:(?!<\/w:tr>).)*<\/w:tr>/gs;
    let k = 0;
    for (const random of fc.sample(randomPaper, { numRuns: 120, seed: 43 })) {
      const zip = await JSZip.loadAsync(await toWord(random)), xml = await zip.file('word/document.xml')!.async('string');
      zip.file('word/document.xml', xml.replace(parts, part => (k = (k * 48271 + 11) % 2147483647) % 6 ? part : ''));
      // eslint-disable-next-line no-control-regex
      expect(await back(await zip.generateAsync({ type: 'uint8array' }))).not.toMatch(/[\0-\x08\v\f\x0E-\x1F\uFFFE\uFFFF\uE000-\uF8FF]/);
    }
  }, 60_000);

  // A word of each random paper's, in what block it's in
  it('a word in a random paper', async () => {
    const wrong: Array<{ paper: string; came: string }> = [];
    for (const random of fc.sample(randomPaper, { numRuns: 120, seed: 41 })) {
      const at = [...random.matchAll(/(?<=^|[ \n>|])(?:alpha|beta|gamma|rates)(?=[ ,.:\n]|$)/g)].map(match => match.index);
      if (at.length === 0) continue;
      const place = at[Math.floor(at.length / 2)], end = place + /^\w+/.exec(random.slice(place))![0].length;
      const own = 'q'.repeat(end - place), other = 'z'.repeat(end - place);
      const old = random.slice(0, place) + own + random.slice(end), now = random.slice(0, place) + other + random.slice(end);
      const docx = await toWord(old), zip = await JSZip.loadAsync(docx);
      let edits = 0;
      for (const path of ['word/document.xml', 'word/footnotes.xml', 'word/comments.xml']) {
        const xml = await zip.file(path)?.async('string');
        if (!xml?.includes(own)) continue;
        zip.file(path, xml.replaceAll(own, () => { edits++; return other; }));
      }
      if (edits !== 1) continue;
      const came = await back(await zip.generateAsync({ type: 'uint8array' }));
      if (came !== now) wrong.push({ paper: now, came });
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe('how a Word file says a paper is laid out', () => {
  const LAYOUT = /(name="MANUSCRIPT_LAYOUT_1"><vt:lpwstr>)([^<]*)(<\/vt:lpwstr>)/;
  const paper = '* a\n* b\n\n\n__c__\nd\\*\n';

  it('is in marks that Word doesn\'t show and keeps', async () => {
    const zip = await JSZip.loadAsync(await toWord(paper)), xml = await zip.file('word/document.xml')!.async('string');
    // A bookmark whose name starts with _ is hidden, and of at most 40 characters
    const names = [...xml.matchAll(/<w:bookmarkStart [^>]*w:name="([^"]*)"/g)].map(match => match[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name).toMatch(/^_\w{1,39}$/);
    expect(new Set(names).size).toBe(names.length);
    const ids = [...xml.matchAll(/<w:bookmarkStart [^>]*w:id="(\d+)"/g)].map(match => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...xml.matchAll(/<w:bookmarkEnd w:id="(\d+)"/g)].map(match => match[1]).sort()).toEqual([...ids].sort());
  });

  // As another program can save the file without them
  const usual = '- a\n- b\n\n**c**\nd\\*\n';
  it.each([
    ['gone', ''], ['not JSON', '{&quot;blocks'], ['of another shape', '[1]'], ['of no blocks', '{&quot;end&quot;:&quot;&quot;}'],
    ['holding text for between blocks', '{&quot;blocks&quot;:[{&quot;above&quot;:&quot;# Injected\\n&quot;}]}'],
    ['holding text for a line\'s start', '{&quot;blocks&quot;:[{&quot;first&quot;:&quot;Injected &quot;}]}'],
    ['holding text for a line\'s end', '{&quot;blocks&quot;:[{&quot;after&quot;:&quot; injected&quot;}]}'],
    ['holding text for the end', '{&quot;blocks&quot;:[],&quot;end&quot;:&quot;\\n\\nInjected&quot;}'],
    ['holding another character', '{&quot;blocks&quot;:[{&quot;characters&quot;:[[&quot;*&quot;,&quot;Injected&quot;,[0]]]}]}'],
    ['of no emphasis', '{&quot;blocks&quot;:[],&quot;emphasis&quot;:null}'],
    ['of another bullet', '{&quot;blocks&quot;:[],&quot;bullet&quot;:&quot;Injected&quot;}'],
    ['of a row of no cells', '{&quot;blocks&quot;:[{&quot;row&quot;:null}]}'],
    ['of a fence of two indents', '{&quot;blocks&quot;:[{&quot;fence&quot;:{&quot;indent&quot;:[&quot; &quot;,&quot; &quot;]}}]}'],
    ['of a table of no rule', '{&quot;blocks&quot;:[{&quot;table&quot;:{}}]}'],
  ])('is left out where it\'s %s', async (_name, json) => {
    const came = await back(await edited(await toWord(paper), xml => xml.replace(LAYOUT, (_all, open: string, _json, close: string) => open + json + close), 'docProps/custom.xml'));
    expect(came).toBe(usual);
  });

  it('is read in time in line with how many equations have nothing between them', async () => {
    const equation = '<m:oMath><m:r><m:t>' + 'x'.repeat(64) + '</m:t></m:r></m:oMath>', docx = await toWord('End.\n');
    expect(await growthOverSixteenfoldAsync(async n => {
      const joined = await edited(docx, xml => xml.replace('<w:r><w:t>End.</w:t></w:r>', () => equation.repeat(n)));
      return fastestRunAsync(() => back(joined));
    }, 1000)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);

  it.each([['is written', false], ['is read', true]])('%s in time in line with a paper\'s length', async (_name, reads) => {
    const block = 'Text __of__ a\nparagraph\\* with [a link][s], `code`, ==a highlight==, $x$ and {++a change++}.[^s]\n\n\n* a\n* b\n\n|a|b|\n|--|--|\n|c|d|\n\n';
    // Each with a link and a note of its own
    const of = (n: number) => Array.from({ length: n }, (_, k) => block.replace('[s]', '[s' + k + ']').replace('[^s]', '[^' + k + ']')).join('')
      + Array.from({ length: n }, (_, k) => '[s' + k + ']: https://e.com/' + k + '\n').join('') + '\n' + Array.from({ length: n }, (_, k) => '[^' + k + ']: Of __[it][s' + k + ']__.\n').join('');
    const time = async (n: number) => {
      const paper = of(n), docx = await toWord(paper);
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const start = performance.now();
        await (reads ? back(docx) : toWord(paper));
        best = Math.min(best, performance.now() - start);
      }
      return best;
    };
    // 8 times as long takes some 8 times as long, and 64 if it's quadratic
    const [first, second] = [await time(60), await time(480)];
    expect(second).toBeLessThan(first * 24 + 200);
  }, 60_000);

  it.each<[string, (n: number) => string]>([
    ['code and line breaks', n => '`a`<br> '.repeat(n) + 'end'],
    ['links', n => '[a] **https://e.com** [b]() [c][] '.repeat(n) + '\n\n[a]: /x\n[c]: /y\n'],
    ['many in one change', n => '{++' + Array(n).fill('{==a==} `b` \\* c').join('\n\n') + '++}\n'],
    ['spaces in a comment\'s range', n => '{#1}a' + ' '.repeat(20 * n) + 'b{/1}{#1>>c<<}\n'],
    ['headings in a note\'s item', n => 'x[^1]\n\n[^1]: - a\n' + '      # b\n'.repeat(n)],
    ['comments on part of links', n => '[a {==b==}{>>c<<} d](https://e.com) e '.repeat(n) + 'end'],
    ['a link by its text with comments', n => { const text = 'a{>>c<<}'.repeat(n); return '[' + text + ']\n\n[' + text + ']: /u\n'; }],
    ['a change with a comment', n => '{++{#1}x{/1}{#1>>c<<}' + ' *a* b'.repeat(n) + '++}'],
    ['spaces after a link', n => '[a]:' + ' '.repeat(20 * n) + 'b c\n\n[a]: /x\n'],
    ['cells of an HTML table', n => '<table>\n' + Array.from({ length: n }, (_, k) => '<tr><td>' + fc.sample(fc.string({ unit: fc.constantFrom(...'abcdefgh ') , minLength: 300, maxLength: 300 }), { numRuns: 1, seed: k })[0] + '</td></tr>\n').join('') + '</table>'],
  ])('is written and read in time in line with the length of a paragraph of %s', async (_name, of) => {
    expect(await growthOverSixteenfoldAsync(n => fastestRunAsync(() => toWord(of(n))), 200)).toBeLessThan(GROWTH_LIMIT);
    expect(await growthOverSixteenfoldAsync(async n => {
      const docx = await toWord(of(n));
      return fastestRunAsync(() => back(docx));
    }, 200)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);
});
