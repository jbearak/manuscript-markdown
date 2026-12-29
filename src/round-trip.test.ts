import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { readFileSync } from 'fs';
import JSZip from 'jszip';
import { join } from 'path';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import type { EmbedResolver } from './embed-preprocess';
import { randomPaper } from '../test/random-paper';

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

  it('random papers as a section of another', async () => {
    const paper = 'One.\n\n{{< include parts/section.md >}}\n\nTwo.\n';
    for (const section of fc.sample(randomPaper, { numRuns: 150, seed: 20261230 })) {
      const reads: EmbedResolver = { resolveRelative: (from, path) => join(from, '..', path).replace(/\\/g, '/'), readFile: path => path === '/paper/parts/section.md' ? new TextEncoder().encode(section) : embedResolver.readFile(path) };
      const { docx } = await convertMdToDocx(paper, { documentPath: '/paper/paper.md', sourceDir: '/paper', embedResolver: reads, bibtex, authorName: 'Ann', file: paper });
      const { markdown, markdownFiles } = await convertDocx(docx);
      expect([markdown, markdownFiles?.get('parts/section.md')]).toEqual([paper, section]);
    }
  }, 60_000);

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
    ['a row\'s cells past its header\'s, in some', '| a | b |\n|---|---|\n| `a | b` | c | d | e\n| x | y |'],
    ['the spaces before a cell\'s text in a grid table', '+-----+\n|  a  |\n+=====+\n| b   |\n+-----+'],
    ['a comment on no text, in some', 'a {#1>>c<<} b'],
    ['an equation of its own line in a heading', '# A $$x$$'],
    ['a \\ before the < of a URL in < and >', 'x \\<https://e.com>'],
    ['a list item that starts with an empty list', '- a\n  -\n- b'],
    ['a comment between two of a table\'s directives', '<!-- table-font-size: 9 -->\n<!-- a -->\n<!-- table-digits: 2 -->\n| a |\n|---|\n| b |'],
    ['a line of an HTML block of a picture', '<img src="a.png"/>\n</details>'],
    ['a script in emphasis next to one that isn\'t', '_e_<sup>_i_ t</sup>'],
    ['a tracked blank line apart from the changes beside it', '{++a++}{++\n\n++}{++b++}'],
    ['a line end after a \<br> after a picture over two lines', 'a ![x\ny](a.png)<br>\n b'],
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

  // Its mark is then before what came after it, which it says nothing of
  it.each([
    ['text', 'a $\\dfrac{a}{b}$ b', 'a  b'],
    ['a citation', 'a $\\dfrac{a}{b}$[@smith2020;\n@doe2021] b', 'a [@smith2020;\n@doe2021] b'],
    ['a picture', 'a $\\dfrac{a}{b}$![Alt](a.png){width=9} b', 'a ![Alt](a.png){width=9} b'],
    ['an equation', 'a $\\dfrac{a}{b}$ $\\dfrac{c}{d}$ b', 'a  $\\dfrac{c}{d}$ b'],
  ])('an equation deleted before %s', async (_name, before, after) => {
    expect(await back(await edited(await toWord(before), xml => xml.replace(/<m:oMath>.*?<\/m:oMath>/s, '')))).toBe(after);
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
  ])('is left out where it\'s %s', async (_name, json) => {
    const came = await back(await edited(await toWord(paper), xml => xml.replace(LAYOUT, (_all, open: string, _json, close: string) => open + json + close), 'docProps/custom.xml'));
    expect(came).toBe(usual);
  });

  it('is read in time in line with a paper\'s length', async () => {
    const block = 'Text __of__ a\nparagraph\\* with [a link][s], `code`, ==a highlight==, $x$ and {++a change++}.\n\n\n* a\n* b\n\n|a|b|\n|--|--|\n|c|d|\n\n';
    const of = async (n: number) => toWord(block.repeat(n) + '[s]: https://e.com\n');
    const [short, long] = [await of(60), await of(480)];
    const time = async (docx: Uint8Array) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const start = performance.now();
        await back(docx);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    };
    // 8 times as long takes some 8 times as long, and 64 if it's quadratic
    const [first, second] = [await time(short), await time(long)];
    expect(second).toBeLessThan(first * 24 + 200);
  }, 60_000);
});
