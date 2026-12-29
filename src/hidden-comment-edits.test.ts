import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from '../test/paper';
import { withoutHiddenStarts } from './test-helpers';

// Export hides a paper's HTML comments in Word, where an edit can type before
// one in its hidden run, or join its paragraph to the one before. Import keeps
// the comment, and the next export hides all of it.

const MATH = '$' + '$';
const HIDDEN = '<w:rPr><w:vanish/></w:rPr>';
const lines = (text: string) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;').split('\n').join('</w:t><w:br/><w:t xml:space="preserve">');
const hiddenRun = (text: string, before = '') => '<w:r>' + HIDDEN + before + '<w:t xml:space="preserve">' + lines(text) + '</w:t></w:r>';
const hidden = (text: string, before = '') => hiddenRun('\u200B' + text, before);
const shown = (text: string) => '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r>';
const paragraph = (runs: string, mark = '') => '<w:p>' + (mark && '<w:pPr><w:rPr><w:' + mark + ' w:id="90" w:author="" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>') + runs + '</w:p>';

/** `xml` with the paragraph of its hidden comment joined to the next */
function joinedToNext(xml: string): string {
  const end = xml.indexOf('</w:p>', xml.indexOf('&lt;!-- c --'));
  return xml.slice(0, end) + xml.slice(end + '</w:p>'.length).replace(/^<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '');
}

/** The Markdown of a Word file with `paragraphs` in it, and what Word shows
 *  of the next export */
async function imported(paragraphs: string): Promise<{ markdown: string; shown: string }> {
  const zip = await JSZip.loadAsync((await convertMdToDocx('First.\n\nPLACE\n\nLast.\n')).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:p (?:(?!<w:p )[^])*?PLACE[^]*?<\/w:p>/, () => paragraphs));
  const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.replace(/^---\n[^]*?\n---\n\n/, '');
  const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file('word/document.xml')!.async('string');
  return { markdown, shown: next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<\/w:p>/g, '\n').replace(/<[^>]*>/g, '').trim() };
}

describe('a hidden comment', () => {
  test('from v2.1.0 keeps both halves and the rest of the sentence after Enter', async () => {
    const first = paragraph(shown('Rates ') + hidden('<!-- Check source'));
    const second = paragraph(hiddenRun(' for 2019 -->') + shown(' fell.'));
    const back = await imported(first + second);
    expect(back.markdown).toBe('First.\n\nRates <!-- Check source\n for 2019 --> fell.\n\nLast.\n');
    expect(back.shown).toBe('First.\nRates  fell.\nLast.');
  });

  test('keeps hidden lines across tracked and empty paragraph breaks inside it', async () => {
    const first = paragraph(shown('Rates ') + hidden('<!') + hiddenRun('-- Check source'), 'ins');
    const middle = paragraph('') + paragraph(hiddenRun('(ask Ann)'));
    const end = paragraph(hiddenRun(' for 2019 --') + hiddenRun('>') + shown(' fell.'));
    expect((await imported(first + middle + end)).markdown).toBe('First.\n\nRates <!-- Check source\n(ask Ann)\n for 2019 --> fell.\n\nLast.\n');
  });

  test('keeps the author\'s zero-width space at the start of the next line', async () => {
    const first = paragraph(shown('Rates ') + hidden('<!-- Check'));
    const next = paragraph(hiddenRun('\u200Bsource -->') + shown(' fell.'));
    expect((await imported(first + next)).markdown).toContain('Rates <!-- Check\n\u200Bsource --> fell.');
  });

  test.each([
    ['visible text', shown('After.') + hiddenRun(' end -->'), 'After.'],
    ['another comment', hidden('') + hiddenRun('<!') + hiddenRun('-- next -->'), '<!-- next -->'],
    ['a picture', hidden('![Fig](missing.png)\u200B'), '![Fig](missing.png)'],
    ['the start marker of a new comment or picture', hiddenRun('\u2064') + hiddenRun(' end -->') + shown('After.'), 'After.'],
  ])('without its end stays apart from the next paragraph starting with %s', async (_what, runs, after) => {
    const back = await imported(paragraph(shown('Rates ') + hidden('<!-- Check')) + paragraph(runs));
    expect(back.markdown).toBe('First.\n\nRates <!-- Check -->\n\n' + after + '\n\nLast.\n');
  });

  test.each([['', '# Head'], ['', '# <!-- b -->Head'], ['its end deleted, ', '# <!-- b -->Head']])('%stakes no heading that starts with a hidden space after it: %s', async (deleted, heading) => {
    const space = (xml: string) => (deleted ? xml.replace('a --&gt;', 'a') : xml).replace(/(<w:pStyle w:val="Heading1"\/>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)/, '$1' + hiddenRun(' '));
    expect(await edited('Text.\n\n<!-- a -->\n\n' + heading + '\n', undefined, space)).toMatch(new RegExp('^Text\\.\n\n<!-- a -->\n\n# ?' + heading.slice(1) + '\n$'));
  });

  test.each([['a heading', '## Methods', '## <!-- Ann: rename? -->Methods'], ['a list item', '1. one\n2. two', '1. one<!-- Ann: rename? -->\n2. two'], ['a paragraph', 'Text.', '<!-- Ann: rename? -->\n\nText.']])('takes in no comment that a coauthor typed at the start of %s after it', async (_what, block, back) => {
    const typed = (xml: string) => xml.replace(/(<\/w:pPr>|<w:p(?: [^>]*)?>)(?=<w:r><w:t>(?:Methods|one|Text\.))/, '$1' + hiddenRun('<!-- Ann: rename? -->'));
    expect(await edited('Intro.\n\n<!-- a -->\n\n' + block + '\n', undefined, typed)).toBe('Intro.\n\n<!-- a -->\n\n' + back + '\n');
  });

  test('keeps Enter inside it in a list item whose number is a tracked change', async () => {
    const item = (id: number) => '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/><w:ins w:id="' + id + '" w:author="A" w:date="2024-01-01T00:00:00Z"/></w:numPr></w:pPr>';
    const items = (enter: string) => edited('- Next.\n', undefined, xml => xml.replace(/<w:body>/, '$&' + item(91) + shown('Rates ') + hidden('<!-- Check') + enter + hiddenRun(' source -->') + shown(' fell.') + '</w:p>'));
    const line = await items('<w:r>' + HIDDEN + '<w:br/></w:r>');
    expect(line).toContain('- Rates <!-- Check\n   source --> fell.');
    expect(await items('</w:p>' + item(92))).toBe(line);
  });

  test('that ended takes in no hidden text left of a comment whose start a coauthor deleted', async () => {
    const paper = (second: string) => '1. <!-- Verify counts. -->\n2. ' + second + '\n3. Costs.\n';
    const start = (xml: string) => xml.replace(/<w:r>(?:(?!<\/w:r>)[^])*\u2064<\/w:t><\/w:r>(?=(?:(?!<\/w:p>)[^])*Ann)/, '').replace(/\u200B+&lt;!-- Ann: /, 'Lee: ');
    expect(await edited(paper('<!-- Ann: check the data. -->'), undefined, start)).toBe(paper(''));
  });

  test('keeps the hidden lines typed in it past an arrow', async () => {
    const typed = '</w:t></w:r></w:p><w:p>' + hiddenRun('(ask Ann)') + '</w:p><w:p><w:r>' + HIDDEN + '<w:t xml:space="preserve">', at = (xml: string) => xml.replace('source', 'source' + typed);
    expect(await edited('Rates <!-- Phase I ---> Check source here --> fell.\n', undefined, at)).toBe('Rates <!-- Phase I ---> Check source\n(ask Ann)\n here --> fell.\n');
  });

  test('stops at a section break or its own end, even one split across runs', async () => {
    const end = paragraph(hiddenRun(' end -->') + shown('After.'));
    const start = shown('Rates ') + hidden('<!-- Check');
    for (const first of [paragraph('<w:pPr><w:sectPr/></w:pPr>' + start), paragraph(start + hiddenRun(' --') + hiddenRun('>'))]) {
      expect((await imported(first + end)).markdown).toBe('First.\n\nRates <!-- Check -->\n\nAfter.\n\nLast.\n');
    }
  });

  test('from v2.1.0 keeps the figure between comments only in a block of its own', async () => {
    const block = '<!-- old --> ![O](gone.png) <!-- /old -->', p = paragraph(hidden(block));
    expect((await imported(p)).markdown).toBe('First.\n\n' + block + '\n\nLast.\n');
    const cell = '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' + p + '</w:tc></w:tr></w:tbl>';
    expect((await imported(cell)).markdown).toContain('<!-- old ![O](gone.png) /old -->');
    const split = paragraph(hidden(block.replace(' ![O]', '\n![O]')));
    expect((await imported(split)).markdown).toContain('<!-- old \n![O](gone.png) /old -->');
  });

  test('from v2.1.0 stays hidden where a tracked change or a Word comment joins its line', async () => {
    const text = '<!-- cut -->Old text.<!-- /cut -->';
    const joined = await imported(paragraph(shown('Rates fell.'), 'del') + paragraph(hidden(text)));
    expect(joined.shown).not.toContain('Old text');
    expect(joined.markdown).toContain('Old text');
    const zip = await JSZip.loadAsync((await convertMdToDocx('Rates {==fell==}{>>@A (2024-01-15 10:30) | note<<}\n\nLast.\n')).docx);
    const xml = await zip.file('word/document.xml')!.async('string'), end = /<w:commentRangeEnd w:id="0"\/><w:r>(?:(?!<w:r>)[^])*?<w:commentReference w:id="0"\/><\/w:r>/;
    zip.file('word/document.xml', xml.replace(end, '').replace('</w:p>', () => '</w:p>' + paragraph(hidden(text) + end.exec(xml)![0])));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('note');
    const next = await convertDocx((await convertMdToDocx(markdown)).docx);
    expect(next.markdown.replace(/<!--[^]*?-->/g, '')).not.toContain('Old text');
  });

  test.each([
    ['<!-- a -->![S](old.png)', '<!-- a ![S](old.png) -->'],
    ['<!-- a --><!-- ![S](old.png)', '<!-- a  ![S](old.png) -->'],
    ['<!-- a --->![S](old.png)', '<!-- a - ![S](old.png) -->'],
    ['<!--->![S](old.png)', '<!-- ![S](old.png) -->'],
    ['<!-->![S](old.png) -->', '<!-- ![S](old.png) -->'],
    ['<!-- Phase I ---> Phase II -->', '<!-- Phase I ---> Phase II -->'],
  ])('keeps the rest of its run hidden in a paragraph: %s', async (text, comment) => {
    const back = await imported(paragraph(shown('Before ') + hidden(text) + shown(' after.')));
    expect(back.markdown).toBe('First.\n\nBefore ' + comment + ' after.\n\nLast.\n');
    expect(back.shown).toBe('First.\nBefore  after.\nLast.');
  });

  test.each([
    ['<!-- --> include: other.md', '<!-- --><!-- include: other.md -->'],
    ['<!-- --> references', '<!-- --><!-- references -->'],
    ['<!-- a --> references', '<!-- a references -->'],
    ['<!-- include: a.md --> x', '<!-- --><!-- include: a.md x -->'],
  ])('alone in a paragraph keeps its whole run hidden without making a directive: %s', async (text, comment) => {
    const { markdown } = await imported(paragraph(hidden(text)));
    expect(markdown).toBe('First.\n\n' + comment + '\n\nLast.\n');
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  test.each([
    ['a line break typed before it', paragraph(shown('Text') + hidden('<!-- c -->', '<w:br/>') + shown(' more')), 'Text<!-- c --> more', 'Text more'],
    ['a line break typed before it in a paragraph of its own', paragraph(hidden('<!-- c -->', '<w:br/>')), '<!-- c -->', ''],
    ['zero-width spaces before it', paragraph(shown('Text') + hidden('<!-- c -->', '<w:t>x\u200B\u200B\u200B</w:t>') + shown(' more')), 'Text<!-- c --> more', 'Text more'],
    ['a word typed before it', paragraph(shown('Text') + hidden('<!-- c -->', '<w:t>x </w:t>') + shown(' more')), 'Text<!-- c --> more', 'Text more'],
  ])('stays with %s', async (_what, xml, markdown, text) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', ...text ? [text] : [], 'Last.']);
  });

  test.each([
    ['joined to the paragraph before it', paragraph(shown('Text ') + hidden('<!-- one\n\n- two\n\nthree -->') + shown(' more')), 'Text <!-- one\n    - two\nthree --> more', ['Text  more']],
    ['after a paragraph break a tracked change adds', paragraph(shown('Text'), 'ins') + paragraph(hidden('<!-- one\n\ntwo -->')), 'Text{++\n\n++}<!-- one\ntwo -->', ['Text']],
    ['after a paragraph break a tracked change deletes', paragraph(shown('Text'), 'del') + paragraph(hidden('<!-- one\n\ntwo -->') + shown('Next')), 'Text{--\n\n--}<!-- one\ntwo -->Next', ['Text', 'Next']],
    ['joined to a tab alone', paragraph('<w:r><w:tab/></w:r>' + hidden('<!-- one\n\ntwo -->')), '&#9;<!-- one\ntwo -->', []],
    ['after a space', paragraph(shown(' ') + hidden('<!-- one\n\ntwo -->') + shown('Text')), '&#32;<!-- one\ntwo -->Text', [' Text']],
    ['after a space, with a table in it', paragraph(shown(' ') + hidden('<!-- one\n\nb | c\n--|--\n-->') + shown('Text')), '&#32;<!-- one\n    b | c\n    --|--\n    -->Text', [' Text']],
    ['joined to an empty heading', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + hidden('<!-- one\n![S](s.png)\n-->') + '</w:p>', '# <!-- one ![S](s.png) -->', []],
    ['joined to a heading', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + shown('Text') + hidden('<!-- one\n\n- two\nthree -->') + shown(' more') + '</w:p>', '# Text<!-- one - two three --> more', ['Text more']],
    ['after a paragraph break a tracked change deletes at a heading\'s end', '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:rPr><w:del w:id="90" w:author="" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>' + shown('Text') + '</w:p>' + paragraph(hidden('<!-- one\ntwo -->') + shown('Next')), '# Text{--\n\n--}<!-- one two -->Next', ['Text', 'Next']],
    ['with a line of dashes and spaces', paragraph(shown('Text') + hidden('<!-- a  b\n\n--  --\n1  2 -->')), 'Text<!-- a  b\n    --  --\n    1  2 -->', ['Text']],
    // Which inline Markdown reads on past
    ['ending in three hyphens', paragraph(shown('Text') + hidden('<!--- one\ntwo --->')), 'Text<!--- one\ntwo - -->', ['Text']],
    ['ending in three hyphens in a heading', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + shown('Text') + hidden('<!-- one\n---->') + '</w:p>', '# Text<!-- one -- -->', ['Text']],
    ['ending in five hyphens, which it does not', paragraph(shown('Text') + hidden('<!-- one\ntwo ----->')), 'Text<!-- one\ntwo ----->', ['Text']],
  ])('with a line end in it stays hidden %s', async (_what, xml, markdown, text) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', ...text, 'Last.']);
  });

  test.each([
    ['a paragraph of its own', '', ''],
    ['a block of its own after a line break', shown('Text') + '<w:r><w:br/></w:r>', 'Text<br>\n\n'],
  ])('keeps its blank lines in %s', async (_what, before, markdown) => {
    expect((await imported(paragraph(before + hidden('<!-- one\n\n- two -->')))).markdown).toBe('First.\n\n' + markdown + '<!-- one\n\n- two -->\n\nLast.\n');
  });

  test('beside a Word comment of quoted lines of HTML is read in time linear in them', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('Some {==text==}{>>COMMENT<<} here <!-- a\nb --> more.\n')).docx);
    const xml = await zip.file('word/comments.xml')!.async('string');
    zip.file('word/comments.xml', xml.replace('COMMENT', () => lines('> a\n>>>><p\n'.repeat(1_600))));
    const file = await zip.generateAsync({ type: 'uint8array' });
    const start = performance.now();
    expect((await convertDocx(file)).markdown).toContain('>>>><p\n> a\n');
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);

  test('is found in time linear in the hidden text before it', async () => {
    const start = performance.now();
    expect((await imported(paragraph(shown('Text') + hidden('<!-- c -->', '<w:t>' + '\u200B'.repeat(300_000) + 'x</w:t>')))).markdown).toContain('Text<!-- c -->\n');
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);

  // Which starts an HTML block in Markdown, so export showed it with the text
  test.each([
    ['the paragraph after it', paragraph(shown('One.')) + paragraph(hidden('<!-- c -->') + shown('Text')), 'One.\n\n<!-- c -->\n\nText', ['One.', 'Text']],
    ['the paragraph after it, over lines, the first an embed', paragraph(shown('One.')) + paragraph(hidden('<!-- embed: t.csv\nonce done -->') + shown('Text')), 'One.\n\n<!-- embed: t.csv\nonce done -->\n\nText', ['One.', 'Text']],
    ['one over lines after it, itself with an empty one at its end', paragraph(shown('One.')) + paragraph(hidden('<!-- c <!-->') + hidden('<!-- d\nb -->')), 'One.\n\n<!-- c <!-->\n\n<!-- d\nb -->', ['One.']],
    ['a paragraph after it that starts with a line break, itself ending in three hyphens', paragraph(shown('One.')) + paragraph(hidden('<!-- c --->') + '<w:r><w:br/></w:r>' + shown('Text')), 'One.\n\n<br><!-- c - -->Text', ['One.', 'Text']],
    ['one after it that a line break is before, itself ending in three hyphens', paragraph(shown('One.')) + paragraph(hidden('<!-- c --->') + '<w:r><w:br/></w:r>' + hidden('<!-- d -->')), 'One.\n\n<br><!-- c - --><!-- d -->', ['One.']],
    ['the paragraph after it, with a blank line in it', paragraph(hidden('<!-- a\n\nb -->') + shown('Text ') + hidden('<!-- c -->') + shown('more')), '<!-- a\n\nb -->\n\nText <!-- c -->more', ['Text more']],
    ['another over lines, and to text', paragraph(hidden('<!-- a -->') + hidden('<!-- b\nc -->') + shown('Text')), '<!-- a -->\n\n<!-- b\nc -->\n\nText', ['Text']],
    ['an equation', paragraph(hidden('<!-- c -->') + '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>' + shown(' is y')), '<!-- c -->\n\n$x$ is y', ['x is y']],
    ['bold text after a space', paragraph(hidden('<!-- c -->') + shown(' ') + '<w:r><w:rPr><w:b/></w:rPr><w:t>b</w:t></w:r>'), '<!-- c -->\n\n&#32;**b**', [' b']],
    ['text that starts with a backslash', paragraph(hidden('<!-- c -->') + shown('\\beta')), '<!-- c -->\n\n\\beta', ['\\beta']],
    ['text, though it starts as a directive does', paragraph(hidden('<!-- references to check -->') + shown('Text')), '<!-- references to check -->\n\nText', ['Text']],
    ['a line break', paragraph(hidden('<!-- c\n\nd -->') + '<w:r><w:br/></w:r>' + shown('Text')), '<!-- c\n\nd -->\n\n\\\nText', ['Text']],
    ['a line break and underlined text', paragraph(hidden('<!-- c -->') + '<w:r><w:br/></w:r><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>u</w:t></w:r>'), '<!-- c -->\n\n\\\n<u>u</u>', ['u']],
    ['a comment of its own after a space', paragraph(hidden('<!-- c -->') + shown(' ') + hidden('<!-- d -->') + shown('Text')), '<!-- c -->\n\n&#32;<!-- d -->Text', [' Text']],
    ['text, after a space and with a blank line in it', paragraph(hidden('  <!-- c\n\nd -->') + shown('Text')), '  <!-- c\n\nd -->\n\nText', ['Text']],
    ['a quote', '<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>' + hidden('<!-- c -->') + shown('Text') + '</w:p>', '> <!-- c -->\n>\n> Text', ['Text']],
    ['a heading', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + hidden('<!-- c -->') + shown('Text') + '</w:p>', '# <!-- c -->Text', ['Text']],
  ])('goes in a paragraph of its own, but in a heading, where its paragraph is joined to %s', async (_what, xml, markdown, text) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', ...text, 'Last.']);
  });

  test.each([
    ['a citation', '[@doe] found it.'], ['a note\'s mark', '[^1] is y.\n\n[^1]: Note.'], ['an image', '![alt](gone.png) text'],
  ])('goes in a paragraph of its own where its paragraph is joined to one that starts with %s', async (_what, next) => {
    const paper = 'One.\n\n<!-- c -->\n\n' + next + '\n', options = { bibtex: '@book{doe, title={T}, author={Doe, J}, year={2020}}\n' };
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper, options)).docx), xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', joinedToNext(xml));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown.replace(/^---\n[^]*?\n---\n\n/, '').replace(/\n+## Sources[^]*$/, '\n').replace(/@doe\w*/, '@doe')).toBe(paper);
  });

  test.each([
    ['from the paragraph before', '{#1}One\n\n<!-- c -->\n\ntwo{/1} x\n'], ['from before a table', '{#1}One\n\n| a |\n| --- |\n| b |\n\n<!-- c -->\n\ntwo{/1} x\n'],
    ['from a comment after it', 'One\n\n<!-- c -->\n\n{#1}<!-- d --> two{/1} x\n'],
  ])('goes in a paragraph of its own where a Word comment goes on over the join, or starts at it, %s', async (_where, paper) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper + '\n{#1>>n<<}\n')).docx), xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', joinedToNext(xml));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toContain(paper);
  });

  test.each([
    ['text after it', 'A.\n\n<!-- c -->\n\nB.', 'A.\n\n<!-- c -->\n\nB.', 0], ['text before it', 'A.\n\n<!-- c -->\n\nB.', 'A.<!-- c -->\n\nB.', -1],
    ['another', 'A.\n\n<!-- c -->\n\n<!-- c2\nx -->\n\nB.', 'A.\n\n<!-- c -->\n\n<!-- c2\nx -->\n\nB.', 0],
  ])('leaves the comments after it their own blank lines where its paragraph is joined to %s', async (_what, start, markdown, before) => {
    const rest = '\n\nC.\n<!-- d -->\nD.\n\n\n<!-- e -->\n\nE.\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(start + rest)).docx), xml = await zip.file('word/document.xml')!.async('string');
    // Or the paragraph before's end, for text before it
    const end = before ? xml.lastIndexOf('</w:p>', xml.indexOf('&lt;!-- c --')) : 0;
    zip.file('word/document.xml', before ? xml.slice(0, end) + xml.slice(end + '</w:p>'.length).replace(/^<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '') : joinedToNext(xml));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(markdown + rest);
  });

  test.each(['`<!-- ![S](s.png) -->`', '\\<!-- ![S](s.png) -->', '{>>Drop <!-- ![S](s.png) -->.<<}', '$<!-- ![S](s.png) -->$', '<!-->'])('over lines in a heading goes on one line after the same characters as text: %j', async text => {
    const { docx } = await convertMdToDocx('T ' + text + ' <!--\n![S](s.png)\n-->\n===\n');
    expect((await convertDocx(docx)).markdown).toBe('# T ' + text + ' <!-- ![S](s.png) -->\n');
  });

  test.each([
    ['T.\n\n<!-- a -->![S](s.png)<!-- b -->\n', 'T.<!-- a ![S](s.png) b -->\n'], ['T.\n\n<!-- a\n\nb -->![S](s.png)<!-- c -->\n', 'T.<!-- a\nb ![S](s.png) c -->\n'],
    ['T <!-->\n\n<!-- a\n\n![S](s.png)\n-->\n', 'T <!--><!-- a\n![S](s.png)\n-->\n'],
    ['T.\n\n<!-->![S](s.png)<!-- b -->\n', 'T.<!-- ![S](s.png) b -->\n'],
    ['- T.\n\n  <!-- a -->![S](s.png)<!-- b -->\n', '- T.<!-- a ![S](s.png) b -->\n'],
    // With backticks in it that pair with one before, as code
    ['T {>>A stray `<<}\n\n<!-- `y`\n\n![S](s.png) -->\n', 'T {>>A stray `<<}<!-- `y`\n![S](s.png) -->\n'],
    ['T <!-- was ``a\'\' --> t.\n\n<!-- hc: ``b\'\'\n\n![S](s.png) -->\n', 'T <!-- was ``a\'\' --> t.<!-- hc: ``b\'\'\n![S](s.png) -->\n'],
    ['Fit with `lm()`.\n\n<!-- hc\n\n- ask --> <!-- done -->\n', 'Fit with `lm()`.<!-- hc\n    - ask --><!-- done -->\n'],
  ])('in one block with an image or after an empty one stays hidden joined to text: %j', async (paper, markdown) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), xml = await zip.file('word/document.xml')!.async('string');
    const joined = xml.replace(/<\/w:p><w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '');
    zip.file('word/document.xml', joined);
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(markdown);
  });

  test.each([
    ['T <!-- a ---> b\n![S](s.png) -->\n===\n', '# T <!-- a ---> b ![S](s.png) -->\n'], ['T <!-- was ``a\'\' --> <!-- ``b\'\'\nc -->\n===\n', '# T <!-- was ``a\'\' --> <!-- ``b\'\' c -->\n'],
  ])('over lines in a heading goes on one line, as Markdown reads it: %j', async (paper, markdown) => {
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(markdown);
  });

  test.each(['', 'First.\n\n    '])('that starts a note\'s text on one line with its style comes back the same: %j', async before => {
    const paper = 'N[^1]\n\n[^1]: ' + before + '<!-- style: source --><!-- c -->T.<!-- /style -->\n';
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test('joined to a list item\'s backslash goes after it', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A.\n\n<!-- c -->\n\n- &#92;\n- /\n')).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/(--&gt;<\/w:t><\/w:r>)<\/w:p><w:p(?: [^>]*)?>(<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)/, '$1').replace(/<w:p(?: [^>]*)?>(?=(?:(?!<w:p[ >])[^])*--&gt;)/, start => start + '<w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toContain('- \\\\<!-- c -->\n');
  });

  test('is found in time linear in the comments in code before it', async () => {
    const { docx } = await convertMdToDocx('T `' + '<!-- a --> '.repeat(16_000) + '` <!-- b\n' + 'word '.repeat(16_000) + '-->\n'), start = performance.now();
    await convertDocx(docx);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test('of lines that start as a note or a table does comes back the same from a paper no one edited', async () => {
    for (const paper of [
      'One <!-- x\n+= 1 --> two.\n', 'One <!-- x\n+--+\n+-5 c --> two.\n', '- One <!-- x\n+- y --> two.\n', '> One <!-- x\n> [^z]: y --> two.\n',
      '> [!NOTE]\n>     <!-- c\n> [^z]: y -->**bold** text\n', '{>>a | b\n--- | ---\nc | d<<} after <!-- x -->.\n', 'One.[^1]\n\n[^1]:\n\n    Two <!-- x\n    [^z]: y --> three.\n', 'One <!-- x | y\n--- z --> two.\n',
    ]) expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test('that holds a table in a list item comes back the same from a paper no one edited', async () => {
    // Export reads one only from the line a list starts on
    for (const paper of [
      '1. One\n2. Two <!-- b | c\n--- | ---\n1 | 2 -->\n', '- One\n- Two <!--\nWave | N\n:--- | ---:\n1 | 20\n--> after.\n', '- One\n  - Two <!-- b | c\n--- | ---\n1 | 2 -->\n',
      '- One\n\n  Two <!-- b | c\n--- | ---\n1 | 2 -->\n', '- One <!-- x\nb | c\n--- | ---\n1 | 2 -->\n',
    ]) expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test.each([
    ['formatting', '**<!-- h -->One** two.', '**One** two.'], ['a link', '[<!-- h -->One](https://e.com)', '[One](https://e.com)'],
  ])('in %s at a paragraph\'s start leaves the blank lines of the comments after it as they are', async (_where, paragraph, text) => {
    const rest = '\n\nA.\n<!-- c -->\nB.\n\n\n<!-- d -->\n\nC.\n';
    expect((await convertDocx((await convertMdToDocx(paragraph + rest)).docx)).markdown).toBe('<!-- h -->\n\n' + text + rest);
  });

  test('over lines, tens of thousands in a paragraph, is kept in time linear in them', async () => {
    const start = performance.now();
    await imported(paragraph((shown('x ') + hidden('<!-- a\n\nb -->')).repeat(60_000)));
    expect(performance.now() - start).toBeLessThan(20_000);
  }, 60_000);

  test.each(['landscape', 'style: X', 'references', 'embed: t.csv'])('that reads as a directive alone, <!-- %s -->, goes on the line of the text it was before', async directive => {
    // Alone it would turn the page, or bring the file in
    const back = await imported(paragraph(hidden('<!-- ' + directive + ' -->') + shown('two.')));
    expect(back.markdown).toBe('First.\n\ntwo.<!-- ' + directive + ' -->\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', 'two.', 'Last.']);
  });

  test.each([
    ['a note\'s definition', '<!-- a\n\n[^1]: b -->', '<!-- a\n    [^1]: b -->'],
    ['a grid table', '<!-- a\n\n+---+\n| b |\n+---+\n-->', '<!-- a\n    +---+\n    | b |\n    +---+\n    -->'],
    ['a table with no bars around it', '<!-- a\n\nb | c\n--|--\n1 | 2 -->', '<!-- a\n    b | c\n    --|--\n    1 | 2 -->'],
  ])('that holds %s stays hidden where it\'s joined to the paragraph before it', async (_what, comment, markdown) => {
    const back = await imported(paragraph(shown('Text') + hidden(comment)));
    expect(back.markdown).toBe('First.\n\nText' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', 'Text', 'Last.']);
  });

  test.each([
    ['a quote', '> TEXT\n>\n> Next.\n', 'document', '    --|--'], ['an alert', '> [!NOTE]\n> TEXT\n', 'document', '    --|--'],
    ['a note', 'x[^1]\n\n[^1]: TEXT\n', 'footnotes', '    --|--'], ['a note\'s second paragraph', 'x[^1]\n\n[^1]: One\n\n    TEXT\n', 'footnotes', '    --|--'],
  ])('that holds a table with no bars around it stays hidden where it\'s joined to the paragraph before it in %s', async (_where, paper, part, dashes) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), file = 'word/' + part + '.xml';
    zip.file(file, (await zip.file(file)!.async('string')).replace(/<w:r>(?:(?!<w:r>)[^])*TEXT<\/w:t><\/w:r>/, run => run + hidden('<!-- a\n\nb | c\n--|--\n1 | 2 -->')));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('TEXT<!-- a\n');
    expect(markdown).toContain(dashes + '\n');
    const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file(file)!.async('string');
    expect(next).not.toContain('<w:tbl>');
    expect(next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '')).not.toContain('&lt;!--');
  });

  // At an <!-- in it, as Word may split a run anywhere
  test.each([
    ['joined to the paragraph before it, with a line end at each side', paragraph(shown('Text') + hidden('<!-- a\n') + hidden('\n<!-- b -->') + shown(' more')), 'Text<!-- a\n    <!-- b --> more', ['Text more']],
    ['with a line end in the second part', paragraph(hidden('<!-- a') + hidden('<!-- b\nc -->')), '<!-- a<!-- b\nc -->', []],
    ['with a line end in the second part, joined to the paragraph after it', paragraph(hidden('<!-- a') + hidden('<!-- b\nc -->') + shown('Text')), '<!-- a<!-- b\nc -->\n\nText', ['Text']],
  ])('that Word split in two stays one, %s', async (_what, xml, markdown, text) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', ...text, 'Last.']);
  });

  test.each([
    ['a line break in a paragraph\'s text, a blank line in it', paragraph(shown('a') + '<w:r><w:br/></w:r>' + hidden('<!-- c\n\nd | e\n--|--\n-->') + shown('b')), 'a<br><!-- c\n    d | e\n    --|--\n    -->b', ['ab']],
    ['a line break in a paragraph\'s text, a change over a blank line in it', paragraph(shown('a') + '<w:r><w:br/></w:r>' + hidden('<!-- c\n\n{++d\n\ne++} -->') + shown('b')), 'a<br><!-- c\n{++d\ne++} -->b', ['ab']],
    ['a line break in a heading', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + shown('a') + '<w:r><w:br/></w:r>' + hidden('<!-- c\n\nd -->') + shown('b') + '</w:p>', '# a<br><!-- c d -->b', ['ab']],
    ['a paragraph\'s start, before a line break a tracked change deletes', paragraph(hidden('<!-- c\nd -->') + '<w:del w:id="90" w:author="" w:date="2024-01-01T00:00:00Z"><w:r><w:br/></w:r></w:del>'), '<!-- c\nd -->\n\n{--\\\n--}', []],
  ])('over lines stays hidden after %s', async (_what, xml, markdown, text) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown.split(/\n+/)).toEqual(['First.', ...text, 'Last.']);
  });

  // As a paper no one edited has it
  test.each([
    '&#32;<!-- a\n| b | -->t', '&#9;<!-- a\n' + '$' + '$\nx\n' + '$' + '$ -->t', '- &#32;<!-- a\n{++a\n  b++} -->t', '- z\n- &#32;<!-- a\n| b | --><br>',
  ])('after a space comes back as it was where it stays hidden so: %j', async paper => {
    expect((await convertDocx((await convertMdToDocx(paper + '\n')).docx)).markdown).toBe(paper + '\n');
  });

  const CODE = '<w:p><w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr>';
  test.each([
    ['before its first line', CODE + hidden('<!-- c\n\nd -->') + shown('x') + '</w:p>' + CODE + shown('y') + '</w:p>', '<!-- c\n\nd -->\n\n```\nx\ny\n```'],
    ['before its first line, split in two', CODE + hidden('<!-- c') + '<w:r>' + HIDDEN + '<w:t xml:space="preserve"> d --&gt;</w:t></w:r>' + shown('x') + '</w:p>', '<!-- c d -->\n\n```\nx\n```'],
    ['after its last line', CODE + shown('x') + '</w:p>' + CODE + shown('y') + hidden('<!-- c -->') + '</w:p>', '```\nx\ny\n```\n\n<!-- c -->'],
    ['before and after a line between', CODE + shown('x') + '</w:p>' + CODE + hidden('<!-- c -->') + shown('y') + hidden('<!-- d -->') + '</w:p>' + CODE + shown('z') + '</w:p>', '```\nx\ny\nz\n```\n\n<!-- c --><!-- d -->'],
  ])('joined to a code block goes in a paragraph of its own, as code holds none: %s', async (_where, xml, markdown) => {
    const back = await imported(xml);
    expect(back.markdown).toBe('First.\n\n' + markdown + '\n\nLast.\n');
    expect(back.shown).not.toContain('--');
    expect(back.shown).not.toContain('`');
  });

  test('between two code blocks, joined to the second, goes back between them', async () => {
    const paper = '```r\nx\n```\n\n<!-- c -->\n\n```r\ny\n```\n\nLast.\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<w:p (?:(?!<w:p )[^])*?(<w:r>(?:(?!<w:p )[^])*?&lt;!-- c --&gt;<\/w:t><\/w:r>)<\/w:p>\s*(<w:p [^>]*><w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)/, (_m, run, start) => start + run));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(paper);
  });

  test.each(['- i', '1. i', '10. i'])('joined to a tab alone in a list\'s second paragraph stays hidden: %j', async item => {
    const indent = ' '.repeat(item.length - 1);
    const zip = await JSZip.loadAsync((await convertMdToDocx('F.\n\n' + item + '\n\n' + indent + 'TAB\n\nL.\n')).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<w:r>(?:(?!<w:r>)[^])*TAB<\/w:t><\/w:r>/, () => '<w:r><w:tab/></w:r>' + hidden('<!-- one\n\ntwo -->')));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toBe('F.\n\n' + item + '\n\n' + indent + '&#9;<!-- one\ntwo -->\n\nL.\n');
  });

  const EQUATION = '$' + '$\nx\n$' + '$';
  test.each([
    ['a quote', '> P\n>\n> ' + EQUATION.replace(/\n/g, '\n> ') + '\n>\n> COMMENT\n', '<!-- c\n\nd -->', '> <!-- c'],
    ['a list', '- P\n\n  ' + EQUATION.replace(/\n/g, '\n  ') + '\n\n  COMMENT\n', '<!-- c\n+--+\n| b |\n+--+\n-->', undefined],
    ['a note', 'x[^1]\n\n[^1]: P\n\n    ' + EQUATION.replace(/\n/g, '\n    ') + '\n\n    COMMENT\n', '<!-- c\n\n+--+\n| b |\n+--+\n-->', undefined],
    ['the body', 'P\n\n' + EQUATION + '\n\nCOMMENT\n', '<!-- c\n\nd -->', undefined],
  ])('stays hidden where it\'s joined to an equation\'s paragraph in %s', async (_where, paper, comment, _line) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), file = 'word/' + (paper.includes('[^1]') ? 'footnotes' : 'document') + '.xml';
    const xml = await zip.file(file)!.async('string');
    const at = xml.lastIndexOf('</w:p>', xml.indexOf('COMMENT')), end = xml.indexOf('</w:p>', at + 1);
    zip.file(file, xml.slice(0, at) + hidden(comment) + xml.slice(end));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('<!-- c\n');
    const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file(file)!.async('string');
    expect(next).not.toContain('<w:tbl>');
    expect(next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '')).not.toMatch(/&lt;!--|--&gt;/);
  });

  // One Backspace at the start of the comment's paragraph
  test.each([
    ['> a<br><!-- z -->\n>\n> <!-- c --\n>\n> q -->\n', '> a<br><!-- z --><!-- c --\n> q -->\n'],
    ['- a<br><!-- z -->\n\n<!-- c --\n\nq -->\n', '- a<br><!-- z --><!-- c --\nq -->\n'],
    ['a `c`<br><!-- z -->\n\n<!-- c --\n\nq -->\n', 'a `c`<br><!-- z --><!-- c --\nq -->\n'],
    ['- a<br>&#32;&#32;\n\n<!-- c --\n\nq -->\n', '- a\\\n&#32;&#32;<!-- c --\nq -->\n'],
  ])('with a blank line in it, joined to a paragraph that ends in a line break and a comment or spaces, stays hidden: %j', async (paper, markdown) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const at = xml.lastIndexOf('<w:p ', xml.indexOf('&lt;!-- c --'));
    zip.file('word/document.xml', xml.slice(0, xml.lastIndexOf('</w:p>', at)) + xml.slice(at).replace(/^<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, ''));
    const back = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(back).toBe(markdown);
    const next = await (await JSZip.loadAsync((await convertMdToDocx(back)).docx)).file('word/document.xml')!.async('string');
    expect(next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '')).not.toMatch(/&lt;!--|--&gt;|\\/);
  });

  test.each([
    // A change that starts in one comment and ends in another or in the text
    'a <!-- {++b\n\nc --> d <!-- e++} --> f\n',
    'a <!-- {==b\n\nc --> d ==} e\n',
    'a <!-- {>>b\n\nc --> **d <<} e**\n',
    '# a <!-- {++b --> d <!-- e++} -->\n',
    'a <!-- {++b\n\nc --> d {++e++} f\n',
    'a <!-- {~~b\n\nc --> d {~~e~>g~~} f\n',
    'a <!-- {==b\n\nc --> d {==e==}{>>n<<} f\n',
    '> a <!-- {++b\n>\n> c --> d <!-- e++} -->\n',
    // On the line of an equation, where a line after it starts no block
    MATH + '\nx\n' + MATH + '&#32;<!-- c\n2. d --> e\n',
    '> ' + MATH + '\n> x\n> ' + MATH + '&#32;<!-- c\n> | d | --> e\n',
    'x[^9]\n\n[^9]:\n\n    ' + MATH + '\n    x\n    ' + MATH + '&#32;<!-- c\n    2) d --> e\n',
  ])('goes as it is where export hides it so, as in a paper no one edited: %j', async paper => {
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test('over lines after a line break and spaces comes back the same', async () => {
    for (const paper of ['a\\\n&#32;<!-- c\nz -->t\n', '- a\\\n&#32;&#32;<!-- c\nz -->\n']) expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test.each(['# T<br><!-- c {++b\nc++} -->u', '# T<br><!-- c {==b\n\nc==} -->'])('with a change over lines in it stays hidden after a line break in a heading: %j', async heading => {
    // An underlined heading can hold it
    const paper = heading.slice(2) + '\n===\n\nz\n';
    if (heading.includes('\n\n')) return expect((await convertDocx((await convertMdToDocx(heading + '\n\nz\n')).docx)).markdown).toContain('<!-- c');
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(heading + '\n\nz\n');
  });

  test('that Word split keeps a line end in its last part\'s text no line break', async () => {
    const back = await imported(paragraph(shown('a') + hidden('<!-- x') + '<w:r>' + HIDDEN + '<w:t xml:space="preserve">\u200B&lt;!-- y --&gt;\n</w:t></w:r>' + shown('b')));
    expect(back.markdown).toBe('First.\n\na<!-- x<!-- y -->\nb\n\nLast.\n');
  });

  test('goes in a paragraph of its own where the document\'s first paragraph starts with it', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('First.\n')).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace('<w:r><w:t>First.', () => hidden('<!-- c -->') + '<w:r><w:t>First.'));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('<!-- c -->\n\nFirst.\n');
  });

  test('over lines in a heading goes on one line, as a line end would end the heading', async () => {
    const { markdown } = await convertDocx((await convertMdToDocx('a <!-- b\nc --> d\n===\n\nx\n')).docx);
    expect(markdown).toBe('# a <!-- b c --> d\n\nx\n');
  });

  const table = '<!-- hc\n    Wave | N\n    --- | ---\n    1 | 20 -->', bibtex = '@book{doe, title={T}, author={Doe, J}, year={2020}}\n';
  // Each hidden comment, joined to the paragraph it's beside
  test.each([
    ['before', 'with a change over lines, to a heading that ends in a line break', '# A<br>\n\n<!-- hc {++\ny++} -->\n'],
    ['before', 'with a line of hyphens at its end', 'A.\n\n<!-- hc\n\n--->\n'],
    ['before', 'with a line of hyphens at its end', 'Text.\n\n<!---\nhc\n--->\n'],
    ['before', 'with a table in it, to an equation in a list item', '10. P\n\n    ' + MATH + '\n    x\n    ' + MATH + '\n\n    ' + table + '\n'],
    ['before', 'with a line break after it, to an equation', 'A.\n\n' + MATH + '\nx\n' + MATH + '\n\n<!-- hc\n\nb --><br>\n'],
    ['before', 'with an embed in it', 'A.\n\n<!-- hc\n\n<!-- embed: t.csv -->\n'],
    ['before', 'with a mark that one in the next paragraph would end', 'A.\n\n<!-- hc {==\nb -->\n\nC {==x==}{>>n<<} d.\n'],
    ['after', 'after a space', ' <!-- hc --->\n\nText.\n'],
    ['after', 'with a line of hyphens at its end, to a line break', 'One.\n\n<!---\nhc\n--->\n\n<br>Next.\n'],
    ['after', 'to a line break and a citation of a work that isn\'t there', 'A.\n\n<!-- hc -->\n\n<br>[@gone] cites.\n'],
    ['after', 'to one with a Word comment on it', 'A.\n\n<!-- hc -->\n\n{#1}<!-- hc2 -->{/1}\n{#1>>note<<}\n'],
    ['after', 'to a list item\'s text', '- <!-- hc\n  | b -->\n\n  Text.\n'],
  ])('joined to the paragraph %s it stays hidden %s: %j', async (where, _what, paper) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper, { bibtex })).docx), xml = await zip.file('word/document.xml')!.async('string');
    const at = xml.indexOf('hc'), end = where === 'after' ? xml.indexOf('</w:p>', at) : xml.lastIndexOf('</w:p>', at);
    zip.file('word/document.xml', xml.slice(0, end) + xml.slice(end + '</w:p>'.length).replace(/^(?:<w:bookmark[^>]*>)*<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, ''));
    const joined = await zip.generateAsync({ type: 'uint8array' });
    // What Word shows, but whitespace, as a space goes at a line's end
    const shownIn = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))
      .replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<w:instrText[^]*?<\/w:instrText>/g, '').replace(/<[^>]*>|\s+/g, '');
    const markdown = (await convertDocx(joined)).markdown;
    const next = (await convertMdToDocx(markdown, { bibtex })).docx;
    expect(await shownIn(next)).toBe(await shownIn(joined));
    expect(await shownIn(next)).not.toContain('hc');
    expect(markdown).toContain('hc');
    expect((await convertDocx(next)).markdown).toBe(markdown);
  });

  /** The Word file of `paper` with its paragraph of `text` joined to the
   *  next, whose style it takes */
  async function joinedInNext(paper: string, text: string): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), xml = await zip.file('word/document.xml')!.async('string');
    const start = xml.lastIndexOf('<w:p ', xml.indexOf(text)), end = xml.indexOf('</w:p>', start) + '</w:p>'.length;
    const runs = xml.slice(start, end - '</w:p>'.length).replace(/^<w:p [^>]*>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '');
    zip.file('word/document.xml', xml.slice(0, start) + xml.slice(end).replace(/^(<w:p [^>]*>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?)/, own => own + runs));
    return zip.generateAsync({ type: 'uint8array' });
  }
  const code = '```r\nprint(x)\n```\n';
  test.each([
    ['a list item that starts with a >', '<!-- hc -->\n\n- \\> 50% responded.\n', '- \\> 50% responded.<!-- hc -->\n'],
    ['a list item that starts with a number', '<!-- hc -->\n\n- 2020\\. was a year.\n', '- 2020\\. was a year.<!-- hc -->\n'],
    ['a list item that starts with a tag in text', '<!-- hc -->\n\n- &lt;section&gt; defines a section.\n', '- \\<section> defines a section.<!-- hc -->\n'],
    ['code, with text and an equation before it', 'For $x$, <!-- hc -->\n\n' + code, '```r\nFor $x$, print(x)\n```\n\n<!-- hc -->\n'],
    ['code, with text before it, where it alone would be a directive', 'Run <!-- embed: hc.csv -->\n\n' + code, '```r\nRun print(x)\n```\n\n<!-- --><!-- embed: hc.csv -->\n'],
  ])('joined to %s stays hidden, and brings nothing in', async (_what, paper, markdown) => {
    const read: string[] = [], back = (await convertDocx(await joinedInNext(paper, 'hc'))).markdown;
    expect(back).toBe(markdown);
    const { docx } = await convertMdToDocx(back, { documentPath: '/doc/p.md', embedResolver: { resolveRelative: (_from: string, path: string) => '/doc/' + path, readFile: (path: string) => { read.push(path); return Buffer.from('h\n1\n'); } } });
    expect(read).toEqual([]);
    expect((await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '')).not.toContain('hc');
  });

  test('before a note\'s mark in code goes before the block, whose fence the mark ends', async () => {
    const back = (await convertDocx(await joinedInNext('See[^1] <!-- hc -->\n\n' + code + '\n[^1]: Note.\n', 'hc'))).markdown;
    expect(back).toStartWith('<!-- hc -->\n\n```r\n');
  });

  test('and another in one block, with a tag between them, stays hidden joined to text', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('Findings.\n\n<!-- hc\n\nCheck --><br><!-- end -->\n\nDone.\n')).docx), xml = await zip.file('word/document.xml')!.async('string');
    const end = xml.lastIndexOf('</w:p>', xml.indexOf('hc'));
    zip.file('word/document.xml', xml.slice(0, end) + xml.slice(end + '</w:p>'.length).replace(/^<w:p [^>]*>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, ''));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('Findings.<!-- hc\nCheck <br> end -->\n\nDone.\n');
  });

  test('pasted into text again leaves the blank lines of those after it as they were', async () => {
    const paper = 'Alpha.\n\n<!-- hc -->\n\nBeta.\n\nGamma.\n<!-- d -->\nDelta.\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), xml = await zip.file('word/document.xml')!.async('string');
    const copy = /<w:r>(?:(?!<w:r>)[^])*?hc --&gt;<\/w:t><\/w:r>/.exec(xml)![0];
    zip.file('word/document.xml', xml.replace(/(>Alpha\.<\/w:t><\/w:r>)/, run => run + copy));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(paper.replace('Alpha.', 'Alpha.<!-- hc -->'));
  });

  test('joined to an empty heading leaves the blank lines of those after it as they were', async () => {
    const paper = '##\n\n<!-- hc -->\n\nX.\n<!-- d1 -->\nY.\n\n\n<!-- d2 -->\nZ.\n', zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<\/w:p><w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, ''));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(paper.replace('##\n\n', '## '));
  });

  test('with thousands of <!-- after its end in its run is read in time linear in them', async () => {
    const start = performance.now();
    await imported(paragraph(shown('Text') + hidden('<!-- a\n\nb --> ' + '<!-- '.repeat(64_000)) + shown('b')));
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  test('that Word split into many runs is read in time linear in them', async () => {
    const paper = 'One.\n\n<!-- hc\n' + 'The cat sat on the mat.\n'.repeat(16_000) + '-->\n\nLast.\n', zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replaceAll('<w:br/>', '</w:r><w:r>' + HIDDEN + '<w:br/>'));
    const docx = await zip.generateAsync({ type: 'uint8array' }), start = performance.now();
    expect((await convertDocx(docx)).markdown).toBe(paper);
    expect(performance.now() - start).toBeLessThan(3_000);
  }, 60_000);

  // The document with the hidden paragraph that holds `mark` joined to the one
  // before it, or as `edit` has it
  const edited = async (paper: string, mark: string | undefined, edit: (xml: string) => string, part = 'word/document.xml') => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(paper)).docx), xml = await zip.file(part)!.async('string');
    const end = mark === undefined ? -1 : xml.lastIndexOf('</w:p>', xml.indexOf(mark));
    zip.file(part, edit(end < 0 ? xml : xml.slice(0, end) + xml.slice(end + '</w:p>'.length).replace(/^<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '')));
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  };
  const splitBefore = (text: string) => (xml: string) => xml.replace(/<w:t>(?=\u200B)/g, '<w:t xml:space="preserve">').replace(text, () => '</w:t></w:r><w:r>' + HIDDEN + '<w:t xml:space="preserve">' + text);

  test.each([
    ['a list item', '- Rates <!-- Check source --> fell.\n- Next.\n'],
    ['a note', 'Text.[^1]\n\n[^1]: Rates <!-- Check source --> fell.\n'],
    ['a cell', '| A |\n| --- |\n| Rates <!-- Check source --> fell. |\n'],
    ['a Word comment', 'Rates {#1}<!-- Check source -->{/1} fell.\n\n{#1>>Why?<<}\n'],
    ['a comment with an arrow', 'Rates <!-- Phase I ---> Check source --> fell.\n'],
    ['a block with an arrow', '<!-- Phase I ---> Check source -->\n'],
  ])('keeps Enter like Shift+Enter inside it in %s', async (_where, paper) => {
    const part = paper.includes('[^1]') ? 'word/footnotes.xml' : 'word/document.xml';
    // ⏎ is Enter, after which Word gives the new paragraph the same style and list
    const split = (at: string) => edited(paper, undefined, xml => {
      const style = /^<w:p(?: [^>]*)?>(?:<w:pPr>((?:<w:pStyle [^>]*>|<w:numPr>.*?<\/w:numPr>)*))?/.exec(xml.slice(xml.lastIndexOf('<w:p ', xml.indexOf('Check'))))?.[1] ?? '';
      return xml.replace('Check', () => 'Check</w:t>' + at.replace(/⏎/g, () => '</w:r></w:p><w:p><w:pPr>' + style + HIDDEN + '</w:pPr><w:r>' + HIDDEN) + '<w:t xml:space="preserve">');
    }, part);
    const line = await split('<w:br/>');
    expect(line).toMatch(paper.startsWith('<!--') ? /Check source/ : /Check\n(?: {2,4})? source/);
    expect(await split('⏎')).toBe(line);
    expect(await split('⏎⏎')).toBe(await split('<w:br/><w:br/>'));
  });

  test('from v2.1.0 keeps the figure between comments with an indent in a paragraph or note', async () => {
    const block = '<!-- old --> ![O](gone.png) <!-- /old -->', indent = (xml: string) => withoutHiddenStarts(xml).replace(/\u200B+(?=&lt;!-- old)/, '\u200B ');
    expect(await edited(block + '\n', undefined, indent)).toBe(' ' + block + '\n');
    expect(await edited('- ' + block + '\n', undefined, indent)).toBe('- <!-- old ![O](gone.png) /old -->\n');
    expect(await edited('N[^1]\n\n[^1]: ' + block + '\n', undefined, indent, 'word/footnotes.xml')).toBe('N[^1]\n\n[^1]: ' + block + '\n');
  });

  test('drops the hidden indent of a block in a note\'s first and later paragraphs', async () => {
    const paper = 'N[^1]\n\n[^1]:   <!-- a --> x <!-- b -->\n\n     <!-- c -->\n';
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe('N[^1]\n\n[^1]: <!-- a --> x <!-- b -->\n\n    <!-- c -->\n');
    // Word shows this one, with its space
    const shown = 'N[^1]\n\n[^1]: &#32;\\<!-- a --> x\n';
    expect((await convertDocx((await convertMdToDocx(shown)).docx)).markdown).toBe(shown);
  });

  test('in a block with text between comments, and a Word comment on it, keeps the text hidden and the Word comment', async () => {
    const over = (block: string) => '{#1}\n' + block + '\n{/1}\n{#1>>@Alice (2024-01-15 10:30) | Review<<}', written = '{#1}<!-- hide\nx PRIVATE end -->{/1}\n{#1>>@Alice (2024-01-15 10:30) | Review<<}';
    const inNote = (text: string) => 'N[^1]\n\n[^1]: Start.\n\n    ' + text.replace(/\n(?=.)/g, '\n    ') + '\n';
    for (const block of ['<!-- hide\n\nx --> PRIVATE <!-- end -->', '  <!-- hide\nx --> PRIVATE <!-- end -->']) {
      const { markdown } = await convertDocx((await convertMdToDocx(inNote(over(block)))).docx);
      expect(markdown).toBe(inNote(written));
      const { docx } = await convertMdToDocx(markdown), zip = await JSZip.loadAsync(docx);
      const shown = (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '');
      expect(shown).not.toContain('PRIVATE');
      expect(await zip.file('word/comments.xml')!.async('string')).toContain('Review');
      expect((await convertDocx(docx)).markdown).toBe(markdown);
    }
    // Nor does a line of it that would start a list show it
    const list = (await convertDocx((await convertMdToDocx(inNote(over('<!-- hide\n- x --> PRIVATE <!-- end -->')))).docx)).markdown;
    expect(list).toBe('N[^1]\n\n[^1]: Start.\n\n    {#1}<!-- hide\n        - x PRIVATE end -->{/1}\n    {#1>>@Alice (2024-01-15 10:30) | Review<<}\n');
    // In the body, the paragraphs before and after it stay apart from it
    const paper = 'A.\n\n' + over('<!-- hide\nx --> PRIVATE <!-- end -->') + '\n\nZ.\n';
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe('A.\n\n' + written + '\n\nZ.\n');
  });

  test('in a block that Word moves into a cell keeps the figure between its comments hidden', async () => {
    const paper = 'Text.\n\n<!-- old --> ![Old](sample.png) <!-- /old -->\n\nEnd.\n';
    expect(await edited(paper, undefined, xml => xml)).toBe(paper);
    const markdown = await edited(paper, undefined, xml => xml.replace(/<w:p[ >](?:(?!<\/w:p>)[^])*?&lt;!-- old[^]*?<\/w:p>/,
      p => '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' + p + '</w:tc></w:tr></w:tbl>'));
    expect(markdown).toContain('<!-- old ![Old](sample.png) /old -->');
    const { docx } = await convertMdToDocx(markdown, { sourceDir: process.cwd() });
    expect((await JSZip.loadAsync(docx)).file(/^word\/media\//)).toHaveLength(0);
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test.each([
    ['one', 'Results.\n\n<!-- hc\n\nLine two. -->\n\nLast.\n'], ['one after another', 'Results. <!-- one -->\n\n<!-- hc\n\nTwo. -->\n\nLast.\n'],
    ['a block with an image', 'Results.\n\n <!-- hc\n\n-->![M](m.png)<!-- end -->\n\nLast.\n'], ['a block in a quote', '> Q.\n>\n> <!-- hc -->text<!-- end -->\n>\n> End.\n'],
    ['two in one block', 'Results.\n\n<!-- hc --><!-- c -->\n\nLast.\n'],
  ])('that Word splits in two anywhere comes back as with its run whole: %s', async (_what, paper) => {
    const RUN = /(?:<w:r><w:rPr><w:vanish\/>(?:(?!<\/w:r>)[^])*<\/w:r>)+(?=(?:(?!<w:r>)[^])*$|(?:(?!hc)[^])*$)/;
    const run = (units: string[]) => '<w:r>' + HIDDEN + units.map(unit => unit === '<w:br/>' ? unit : '<w:t xml:space="preserve">' + unit + '</w:t>').join('') + '</w:r>';
    const typed = ['n', 'o'];
    // As it is, and with a word typed before it or after its zero-width spaces
    for (const type of [(units: string[]) => units, (units: string[]) => [...typed, ...units], (units: string[]) => { const at = units.findIndex(unit => unit !== '\u200B'); return [...units.slice(0, at), ...typed, ...units.slice(at)]; }]) {
      const withCut = (cut?: (length: number) => number) => edited(paper, 'hc', xml => xml.replace(RUN, runs => {
        const units: string[] = type([...runs.matchAll(/<w:br\/>|(?<=<w:t(?: [^>]*)?>(?:&[a-z]+;|[^<])*)(?:&[a-z]+;|[^<&])/g)].map(([unit]) => unit)), at = cut?.(units.length);
        length = units.length;
        return at === undefined ? run(units) : at === length ? units.map(unit => run([unit])).join('') : run(units.slice(0, at)) + run(units.slice(at));
      }));
      let length = 0;
      const whole = (await withCut()).replace(/\s+/g, '');
      expect(whole).toContain('hc');
      for (let at = 1; at < length; at++) expect({ at, back: (await withCut(() => at)).replace(/\s+/g, '') }).toEqual({ at, back: whole });
      // And in one run for each character
      expect((await withCut(length => length)).replace(/\s+/g, '')).toBe(whole);
    }
  });

  test('in text with many zero-width spaces, or many runs, in a block is read in time linear in them', async () => {
    const start = performance.now();
    await imported(paragraph(shown('A') + hidden('\u0E01\u200B\u0E02 '.repeat(100_000) + '\u200B<!-- hc -->')) + paragraph(hidden('\u200B<!-- hc -->') + ('<w:r>' + HIDDEN + '<w:t>Rates fell. </w:t></w:r>').repeat(30_000) + shown('b')));
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 30_000);

  test('between two Word comments that hold the same text stays hidden', async () => {
    const hc = '<!-- hc\n![a](m.png) -->', paper = 'A {>>Use ' + hc + ' here<<} b ' + hc + ' c {#1}d{/1} {#1>>Not ' + hc + '<<}\n===\n';
    expect(await edited(paper, undefined, xml => xml)).toContain('here<<} b <!-- hc ![a](m.png) --> c');
  });

  test.each([
    ['before its <!--, after a space', '&lt;!-- draft', 'Results.<!-- draft\n ![Map](m.png) check -->\n\nDone.\n'],
    ['after its first -->', '![Map]', 'Results.<!-- draft\n ![Map](m.png) check -->\n\nDone.\n'],
  ])('in a block with an image, joined to text and split %s, stays hidden', async (_where, text, markdown) => {
    expect(await edited('Results.\n\n <!-- draft\n\n-->![Map](m.png)<!-- check -->\n\nDone.\n', 'draft', splitBefore(text))).toBe(markdown);
  });

  test('whose run has a word before its zero-width spaces, or after them, is kept', async () => {
    const paper = 'Results.\n\n <!-- hc\n\nPlease check. -->\n\nDone.\n';
    expect(await edited(paper, undefined, xml => splitBefore('!-- hc')(xml).replace('\u200B', 'note\u200B'))).toBe(paper);
    expect(await edited(paper, undefined, xml => xml.replace(/(\u200B+) &lt;/, '$1note&lt;'))).toBe(paper.replace(' <!--', '<!--'));
  });

  test('pasted after another in its paragraph leaves the blank lines of those after it as they were', async () => {
    const paper = 'A.\n\n<!-- one -->\n\nB.\n\n<!-- two -->\n\nC.\n<!-- three -->\nD.\n', run = /<w:r>(?:(?!<w:r>)[^])*?(?:one|two) --&gt;<\/w:t><\/w:r>/g;
    for (const [pasted, both] of [[(one: string, two: string) => two + one, '<!-- two --><!-- one -->'], [(one: string, two: string) => one + two, '<!-- one --><!-- two -->']] as const) {
      expect(await edited(paper, undefined, xml => { const [one, two] = xml.match(run)!; return xml.replace(two, () => pasted(one, two)); })).toBe(paper.replace('<!-- two -->', both));
    }
  });

  const runOf = (text: string) => new RegExp('<w:r>(?:(?!<w:r>)[^])*?&lt;!-- ' + text + ' --&gt;</w:t></w:r>');
  test.each<[string, string, string | undefined, (xml: string) => string, (paper: string) => string]>([
    ['cut and pasted at the end of an earlier paragraph', 'Methods.\n\nSample.\n<!-- a -->\nResults.\n\n\n\n<!-- b -->\n\nBy year.\n\n<!-- c -->\n\nEnd.\n',
      undefined, xml => { const run = runOf('c').exec(xml)![0]; return xml.replace(run, '').replace('>Methods.</w:t></w:r>', end => end + run); }, paper => paper.replace('<!-- c -->\n\n', '').replace('Methods.', '$&<!-- c -->')],
    ['joined to the paragraph of the next one', 'Methods.\n\n<!-- check dates -->\n\n<!-- ask Jane -->\n\nResults.\n<!-- Table 2 -->\nBy year.\n\n\n\n<!-- cut? -->\n\nEnd.\n',
      'ask Jane', xml => xml, paper => paper.replace('dates -->\n\n', 'dates -->')],
    ['joined to text', 'A.\n\n<!-- a -->\n\nB.\n<!-- b -->\nC.\n\n\n<!-- c -->\nD.\n', ' a ', xml => xml, paper => paper.replace('A.\n\n', 'A.')],
    ['that others have the text of, joined to text', 'A.\n\n<!-- T -->\n\nB.\n<!-- T -->\nC.\n\n\n<!-- T -->\nD.\n', ' T ', xml => xml, paper => paper.replace('A.\n\n', 'A.')],
    ['deleted', 'A.\n<!-- a -->\nB.\n\n\n<!-- b -->\nC.\n\n<!-- c -->\n\nD.\n', undefined, xml => xml.replace(runOf('a'), ''), paper => paper.replace('\n<!-- a -->\n', '\n\n')],
    ['whose text changes to that of others', 'Intro.\n<!-- draft -->\nStart.\n\n<!-- done -->\nEnd.\n\n\n<!-- done -->\n\n\nNext.\n', undefined, xml => xml.replace('-- draft --', '-- done --'), paper => paper.replace('draft', 'done')],
    ['pasted after others it has the text of one of', '<!-- a -->\nOne.\n\n<!-- T -->\nTwo.\n\n<!-- b -->\n\nThree.\n\n<!-- T -->\n\nFour.\n', undefined, xml => xml.replace('>Three.</w:t></w:r>', end => end + runOf('a').exec(xml)![0]), paper => paper.replace('Three.', '$&<!-- a -->')],
    ['pasted again at the end', 'A.\n<!-- a -->\nB.\n\n\n<!-- b -->\nC.\n\nD.\n', undefined, xml => xml.replace('>D.</w:t></w:r>', end => end + runOf('a').exec(xml)![0]), paper => paper.replace('D.', '$&<!-- a -->')],
  ])('%s leaves the blank lines of the others as they were', async (_what, paper, joined, edit, after) => {
    expect(await edited(paper, joined, edit)).toBe(after(paper));
  });

  test('in a block with text between two, which only comments share a paragraph with, stays hidden', async () => {
    const block = '<!-- was: --> Rates fell. <!-- cut -->', after = '<!-- hc:\n- which year? -->';
    const joined = '<!-- was: Rates fell. cut --><!-- hc: - which year? -->';
    expect(await edited('> [!NOTE]\n> Rose.\n>\n> ' + block + '\n>\n> ' + after.replace('\n', '\n> ') + '\n>\n> End.\n', 'hc:', xml => xml)).toBe('> [!NOTE]\n> Rose.\n>\n> ' + joined + '\n>\n> End.\n');
    expect(await edited('N[^1]\n\n[^1]: ' + block + '\n\n    ' + after.replace('\n', '\n    ') + '\n\n    End.\n', 'hc:', xml => xml, 'word/footnotes.xml')).toBe('N[^1]\n\n[^1]: ' + joined + '\n\n    End.\n');
    // Or made a heading
    expect(await edited('> Rose.\n>\n> <!-- old -->![Draft](g.png)<!-- end -->\n', undefined, xml => xml.replace(/<w:pStyle w:val="GitHubBlockquote"\/>(?=(?:(?!<w:pStyle)[^])*old)/, '<w:pStyle w:val="Heading2"/>'))).toContain('## <!-- old ![Draft](g.png) end -->');
  });

  test('whose run Word joins to that of a block of them, or to that of one with a word typed after it, stays hidden', async () => {
    const joinRuns = (xml: string) => xml.replace(/<\/w:t><\/w:r><w:r><w:rPr><w:noProof\/>(?:(?!<\/w:r>)[^])*<\/w:r><w:r><w:rPr><w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr><w:t(?: [^>]*)?>(?=\u200B+&lt;!-- draft)/, '\u2064');
    const quote = '> <!-- check --> <!-- todo -->\n>\n> <!-- draft\n> ![Map](m.png)\n> -->\n\nLast.\n';
    expect(await edited(quote, 'draft', joinRuns)).toBe(quote);
    const heading = 'Results <!-- check --><!-- draft\n![Map](m.png) -->\n===\n\nEnd.\n';
    expect(await edited(heading, undefined, xml => joinRuns(xml).replace(/check --&gt;(?=\u2064)/, '$&ask'))).toBe('# Results <!-- check ask --><!-- draft ![Map](m.png) -->\n\nEnd.\n');
  });

  test('with zero-width spaces of its own keeps them, whole or split, and hides an image after one', async () => {
    const split = (xml: string) => xml.replace(/--&gt;(?=(?:(?!<w:r>)[^])*?(?:Hide|\u0E2A))/, end => end + '</w:t></w:r><w:r>' + HIDDEN + '<w:t xml:space="preserve">');
    for (const paper of ['<!-- draft --> \u200B![Map](m.png)<!-- end -->\n', '<!-- draft --><!-- Hide \u200B![Map](m.png) for now -->\n', 'Text <!-- draft --><!-- \u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35\u200B\u0E42\u0E25\u0E01 --> on.\n']) {
      expect(await edited(paper, undefined, xml => xml)).toBe(paper);
      if (/Hide|\u0E2A/.test(paper)) expect(await edited(paper, undefined, split)).toBe(paper);
      // And in a file exported before they were held apart
      expect(await edited(paper, undefined, xml => xml.replace(/\u200B+(?=&lt;!--)/g, '\u200B').replace(/\uF20B/g, '\u200B'))).toBe(paper);
    }
  });

  test.each([['a quote', '> Quote.\n>\n> BLOCK\n>\n> More.\n'], ['a list item', '- Item.\n\n  BLOCK\n\n  More.\n'], ['a note', 'N[^1]\n\n[^1]: Note.\n\n    BLOCK\n\n    More.\n']])('in a block in %s that a hidden word is typed after stays hidden', async (_where, paper) => {
    for (const block of ['<!-- draft --> old <!-- end -->', '<!-- draft --> ![Map](m.png) <!-- end -->']) for (const typed of [' check', '.']) {
      const part = paper.startsWith('N') ? 'word/footnotes.xml' : 'word/document.xml', run = (text: string) => '<w:r w:rsidR="00B71234">' + HIDDEN + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
      for (const edit of [(xml: string) => xml.replace(/end --&gt;<\/w:t><\/w:r>/, end => end + run(typed)), (xml: string) => xml.replace('end --&gt;', end => end + typed)]) {
        const markdown = await edited(paper.replace('BLOCK', block), undefined, edit, part);
        expect(markdown).toContain(block.slice(0, 10));
        const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file(part)!.async('string');
        expect(next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<[^>]*>/g, '')).not.toMatch(/draft|old|check|end/);
      }
    }
  });

  test('in a block of them that Word split anywhere, also in the start of one, stays hidden', async () => {
    const run = (text: string) => '<w:r w:rsidR="00B71234">' + HIDDEN + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
    for (const [paper, part] of [['> <!-- draft --> <!-- check -->\n>\n> Results.\n', 'word/document.xml'], ['- Item.\n\n  <!-- draft --><!-- check -->\n\n  Results.\n', 'word/document.xml'], ['N[^1]\n\n[^1]: Note.\n\n    <!-- draft --> <!-- check -->\n\n    Results.\n', 'word/footnotes.xml']]) {
      const block = /<!-- draft -->.*?-->/.exec(paper)![0];
      for (let at = 1; at < block.length; at++) {
        // In two there, and in one each past it
        for (const pieces of [[block.slice(0, at), block.slice(at)], [block.slice(0, at), ...block.slice(at)]]) {
          const markdown = await edited(paper, undefined, xml => xml.replace(/<w:r><w:rPr><w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr><w:t(?: [^>]*)?>(\u200B+)&lt;!-- draft[^<]*<\/w:t><\/w:r>/, (_run, marks: string) => pieces.map((piece, k) => run((k === 0 ? marks : '') + lines(piece))).join('')), part);
          expect({ paper, pieces: pieces.length, at, markdown }).toEqual({ paper, pieces: pieces.length, at, markdown: paper });
        }
      }
    }
  }, 60_000);

  test('with a ---> in it keeps an image after it apart where Word splits off the end of its run', async () => {
    const paper = 'See <!-- Phase I ---> Phase II -->![Flow](missing.png) below.\n';
    const markdown = await edited(paper, undefined, xml => xml.replace(/<\/w:t><\/w:r><w:r>(?:(?!<w:t)[^])*<w:t(?: [^>]*)?>(?=\u200B!)/, '').replace(/(missing\.png\))(\u200B)/, (_mark, image: string, end: string) => image + '</w:t></w:r><w:r>' + HIDDEN + '<w:t>' + end));
    expect(markdown).toBe(paper);
  });

  test('with zero-width spaces of its author\'s stays whole in a file exported before those were held', async () => {
    const asBefore = (xml: string) => xml.replace(/\u200B+(?=&lt;!--)/g, '\u200B').replace(/\uF20B/g, '\u200B'), image = '\u200B![Map](m.png)\u200B';
    for (const paper of ['See <!-- Phase I ---> Phase II ' + image + ' draft --> below.\n', '<!-- check --> ' + image + ' <!-- draft -->\n', '> Quote.\n>\n> <!-- check --> ' + image + ' <!-- draft -->\n', 'See <!-- one \u200B<!-- two --> below.\n']) {
      expect(await edited(paper, undefined, asBefore)).toBe(paper);
      // And where a line break is typed before it
      expect(await edited(paper, undefined, xml => asBefore(xml).replace(/<w:t(?: [^>]*)?>(?=\u200B&lt;!--)/, '<w:br/>$&'))).toBe(paper);
    }
    // Where Word splits one after a --->, in two or more, its rest is still its
    // own, and a comment after it another
    const paper = 'See <!-- Phase I ---> Phase II. Hide \u200B![Map](m.png) for now. --><!-- end --> below.\n', split = '</w:t></w:r><w:r>' + HIDDEN + '<w:t xml:space="preserve">';
    for (const places of [[' Phase II'], [' Hide'], [' Phase II', ' for now'], ['![Map]', 'now. '], [' for now. --'], ['->\u200B'], ['-->\u200B', '->\u200B']]) {
      expect(await edited(paper, undefined, xml => places.reduce((xml, place) => xml.replace(place === ' for now. --' ? '--&gt;\u200B' : place.replace('>', '&gt;'), found => split + found), asBefore(xml)))).toBe(paper);
    }
  });

  test.each(['T <!--- a ---><!--><!-- b -->\n', '<table>\n  <tr>\n    <td>\n      <p><!-- a <!---><!-- b --></p>\n    </td>\n  </tr>\n</table>\n'])(
    'that ends in <!--> or <!---> leaves the invisible plus sign of the next comment out: %s', async paper => {
      expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
    });

  test('with an invisible plus sign of its author\'s keeps it, also where Word splits its run there and in a file exported before', async () => {
    const paper = 'It took 2½ years.\n\n<!-- Was <mn>2</mn><mo>\u2064</mo><mfrac> here -->\n\nSee <!-- 2\u2064 -->![Map \u2064](m.png) below.\n';
    const asBefore = (xml: string) => withoutHiddenStarts(xml).replace(/\u200B+(?=&lt;!--)/g, '\u200B'), split = '</w:t></w:r><w:r>' + HIDDEN + '<w:t xml:space="preserve">';
    for (const file of [(xml: string) => xml, asBefore]) {
      expect(await edited(paper, undefined, file)).toBe(paper);
      for (const [found, parts] of [[/\u2064(?=&lt;|\]| --)/g, split + '$&'], [/\u2064(?=&lt;|\]| --)/g, '$&' + split], [/\u2064(?=&lt;|\]| --)/g, split + '$&' + split]] as const) expect(await edited(paper, undefined, xml => file(xml).replace(found, parts))).toBe(paper);
    }
  });

  test('joined to an include that found no file goes back apart from it', async () => {
    const include = '<!-- include: methods.md -->';
    for (const comment of ['<!-- draft -->', '<!-- draft\n\nthe numbers -->']) for (const [first, second, mark] of [[include, comment, 'draft'], [comment, include, 'methods']]) {
      const paper = 'Rates fell.\n\n' + first + '\n\n' + second + '\n\nThey rose.\n';
      expect(await edited(paper, mark, xml => xml)).toBe(paper);
    }
    // And in a list item or a note, where a comment has no number
    for (const [paper, part] of [['- Results.\n\n  ' + include + '\n\n  <!-- draft\n  the numbers -->\n\n  Text.\n', 'word/document.xml'], ['N[^1]\n\n[^1]: Note.\n\n    ' + include + '\n\n    <!-- draft -->\n\n    Text.\n', 'word/footnotes.xml']]) expect(await edited(paper, 'draft', xml => xml, part)).toBe(paper);
    // And with a space before it
    for (const [first, second, mark] of [[' ' + include, '<!-- draft -->', 'draft'], ['<!-- draft -->', ' ' + include, 'methods'], [' <!-- draft -->', include, 'methods']]) {
      const paper = 'Rates fell.\n\n' + first + '\n\n' + second + '\n\nThey rose.\n';
      expect((await edited(paper, mark, xml => xml)).replace(/^ (?=<)/gm, '')).toBe(paper.replace(/^ (?=<)/gm, ''));
    }
  });

  test('stays as it is with a space or a word typed among its zero-width spaces', async () => {
    const include = '<!-- include: methods.md -->', papers = ['One.\n\n<!-- c\u200Bd -->\n\nTwo.\n', '> Quote.\n>\n> <!-- c\u200Bd -->\n>\n> More.\n', 'One <!-- c\u200Bd --> two.\n', 'One.\n\n~~<!-- draft -->' + include + '~~\n\nTwo.\n', 'One.\n\n~~' + include + '~~\n\nTwo.\n', 'One.\n\n' + include + '\n\nTwo.\n'];
    for (const paper of papers) {
      const unedited = await edited(paper, undefined, xml => xml);
      for (let at = 1; at < 5; at++) for (const typed of [' ', 'x', '</w:t></w:r><w:r w:rsidR="00B71234">' + HIDDEN + '<w:t xml:space="preserve">x</w:t></w:r><w:r>' + HIDDEN + '<w:t xml:space="preserve">']) {
        // In the last of its runs of comments, as it's typed in the include's
        const type = (xml: string) => xml.replace(/(<w:t)(?: [^>]*)?>(\u200B+)(?=&lt;!--(?!.*\u200B&lt;!--))/s, (_run, tag: string, marks: string) => tag + ' xml:space="preserve">' + (at < marks.length ? marks.slice(0, at) + typed + marks.slice(at) : marks));
        expect({ paper, at, typed, markdown: await edited(paper, undefined, type) }).toEqual({ paper, at, typed, markdown: unedited });
      }
    }
  });

  test('that is all of a paragraph\'s text and a directive is none where it goes out of code', async () => {
    const include = '<!-- include: methods.md -->', join = (xml: string) => xml.replace(/<w:p (?:(?!<w:p )[^])*?(<w:r>(?:(?!<w:p )[^])*?&lt;!-- include: methods.md --&gt;<\/w:t><\/w:r>)<\/w:p>\s*(<w:p [^>]*><w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)/, (_run, run: string, start: string) => start + run);
    const markdown = await edited('~~' + include + '~~\n\n```r\nx <- 1\n```\n', undefined, join);
    expect(markdown).toBe('<!-- -->' + include + '\n\n```r\nx <- 1\n```\n');
  });

  test('with many runs of hidden spaces after it is read in time linear in them', async () => {
    const space = '<w:r>' + HIDDEN + '<w:t xml:space="preserve">' + ' '.repeat(32) + '</w:t></w:r>', start = performance.now();
    expect(await edited('Intro.\n\n<!-- draft -->\n\nLast.\n', undefined, xml => xml.replace('draft --&gt;</w:t></w:r>', end => end + '<w:r>' + HIDDEN + '<w:br/></w:r>' + space.repeat(16_000)))).toBe('Intro.\n\n<!-- draft -->\n\nLast.\n');
    expect(performance.now() - start).toBeLessThan(2_000);
  }, 60_000);

  test('stays as it is with a hidden line break typed after it', async () => {
    const papers = ['> [!NOTE]\n> Text.\n>\n> <!-- c -->\n>\n> More.\n', '> Quote.\n>\n> <!-- c -->\n>\n> More.\n', '- a\n\n  > Quote.\n  >\n  > <!-- c -->\n  >\n  > More.\n', '- <!-- c -->\n- b\n', 'One.\n\n<!-- c -->\n\nTwo.\n', 'N[^1]\n\n[^1]: Note.\n\n    <!-- c -->\n\n    More.\n', '> <!-- c --> text <!-- d -->\n>\n> More.\n'];
    for (const paper of papers) for (const breaks of ['<w:br/>', '<w:br/><w:br/>', '<w:br w:type="page"/>', '<w:br w:type="column"/>']) {
      const part = paper.startsWith('N') ? 'word/footnotes.xml' : undefined, last = /--&gt;<\/w:t><\/w:r>(?!.*--&gt;<\/w:t><\/w:r>)/s;
      // In a run of its own, and in the comment's
      for (const typed of ['--&gt;</w:t></w:r><w:r w:rsidR="00B71234">' + HIDDEN + breaks + '</w:r>', '--&gt;</w:t>' + breaks + '</w:r>']) expect({ paper, typed, markdown: await edited(paper, undefined, xml => xml.replace(last, () => typed), part) }).toEqual({ paper, typed, markdown: paper });
    }
  });

  test('that opens the paper has a blank line before it where something else comes to', async () => {
    const moved = (text: string) => (xml: string) => { const paragraph = xml.match(/<w:p[ >](?:(?!<\/w:p>)[^])*<\/w:p>/g)!.find(p => p.includes(text))!; return xml.replace(paragraph, '').replace('<w:body>', () => '<w:body>' + paragraph); };
    const paper = '<!-- note -->\n\nIntro.\n\n<!-- methods -->\n\nMethods.\n';
    expect(await edited(paper, undefined, moved('methods'))).toBe('<!-- methods -->\n\n<!-- note -->\n\nIntro.\n\nMethods.\n');
    expect(await edited(paper, undefined, moved('Methods'))).toBe('Methods.\n\n<!-- note -->\n\nIntro.\n\n<!-- methods -->\n');
    for (const same of [paper, '---\ntitle: T\n---\n' + paper, '# Methods\n<!-- note -->\n\nIntro.\n']) expect(await edited(same, undefined, xml => xml)).toBe(same);
  });

  test('that would be a directive, but wasn\'t where it was, is none where an edit leaves it', async () => {
    const gone = (text: string) => (xml: string) => xml.replace(new RegExp('<w:r>(?:(?!</w:r>)[^])*' + text + '</w:t></w:r>'), '');
    for (const directive of ['<!-- include: methods.md -->', '<!-- embed: t.csv -->', '<!-- landscape -->', '<!-- table-digits: 2 -->']) {
      const name = directive.slice(5, 14), inert = '<!-- -->' + directive;
      // In a quote or a list item, joined to a paragraph before it, or to code
      expect(await edited('> Quoted.\n>\n> ' + directive + '\n\nLast.\n', undefined, xml => xml.replace(/<w:pStyle w:val="GitHubBlockquote"\/>(?=(?:(?!<w:pStyle)[^])*<!--|(?:(?!<w:pStyle)[^])*&lt;!--)/, ''))).toBe('> Quoted.\n\n' + inert + '\n\nLast.\n');
      expect(await edited('<!-- draft -->\n\n- ' + directive + '\n\nLast.\n', name, xml => xml)).toBe('<!-- draft -->' + directive + '\n\nLast.\n');
      for (const item of ['- ', '> ']) {
        expect(await edited(item + directive + '\n\nLast.\n', undefined, xml => xml)).toBe(item + directive + '\n\nLast.\n');
      }
      expect(await edited('```r\nx <- 1\n```\n\n- ' + directive + '\n\nLast.\n', undefined, xml => xml.replace(/<w:pPr>(?:(?!<\/w:pPr>)[^])*<w:numPr>(?:(?!<\/w:pPr>)[^])*/, '<w:pPr><w:pStyle w:val="CodeBlock"/>'))).toContain(inert);
      // In a paragraph's text that goes, or of which it was all
      expect(await edited('Rates fell.\n\nMethods.' + directive + '\n\nLast.\n', undefined, gone('Methods\\.'))).toBe('Rates fell.\n\n' + inert + '\n\nLast.\n');
      if (name !== 'landscape') for (const next of [undefined, name]) expect(await edited('~~' + directive + '~~\n\nLast.\n', next, xml => xml)).toBe(inert + '\n\nLast.\n');
      // Or joined in its quote, where it still is none
      expect(await edited('> ' + directive + '\n>\n> Two.\n\nLast.\n', 'Two.', xml => xml)).toBe('> ' + directive + '\n>\n> Two.\n\nLast.\n');
    }
  });

  test('beside others, or before a line break, that no line reads as a directive comes back as it was', async () => {
    const include = '<!-- include: methods.md -->';
    for (const paper of ['- Protocol\n\n  <!-- draft --> ' + include + '\n- Analysis\n', 'Methods.\n\n' + include + '<br>\n\nResults.\n', '- Protocol\n\n  <!--\u00A0include: methods.md -->\n', '- ' + include + '\n\n  ' + include + '\n\n  <img src="flow.png">\n- Results\n', '> ' + include + '\n>\n> ' + include + '\n']) {
      expect(await edited(paper, undefined, xml => xml)).toBe(paper);
    }
    // But one with another comment after it on its line is, or a style's around
    // text, or one between two rules that start the paper
    const check = '<!-- include: "methods.md" --> <!-- check -->', chart = '<!-- style: Abstract -->![Flow](flow.png)<!-- /style -->';
    const apart = (xml: string) => xml.replace(/<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?((?:(?!<\/w:p>)[^])*&lt;!--(?:(?!<\/w:p>)[^])*)<\/w:p>(?:<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?<\/w:p>)?(<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?)/, '$2$1');
    for (const [block, after] of [[check, check], [chart, '<!-- style: Abstract ![Flow](flow.png) /style -->']]) {
      expect(await edited('A.\n\n- ' + block + '\n\nResults.\n', undefined, apart)).toBe('A.\n\n<!-- -->' + after + '\n\nResults.\n');
    }
    expect(await edited('****\n<!-- Cover -->\n\n**' + include + 'Methods.**\n\n---\n\nResults.\n', undefined, xml => xml)).toBe('---\n\n<!-- Cover -->\n\n<!-- -->' + include + '\n\n**Methods.**\n\n---\n\nResults.\n');
    // Nor does another trip add to one that has an empty comment before it
    for (const paper of ['- Item.\n\n  <!-- -->' + include + '\n\n  More.\n', '- Item.\n\n  <!-- was:\n  landscape --> <!-- landscape -->\n\n  More.\n', '<!-- -->' + include + '\n\nMore.\n']) expect(await edited(paper, undefined, xml => xml)).toBe(paper);
    // Nor is one that an image after it in its item kept from being one, joined
    // to the comment before it, in the next paragraph's style
    const taking = (xml: string) => xml.replace(/<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?((?:(?!<\/w:p>)[^])*draft(?:(?!<\/w:p>)[^])*)<\/w:p>(<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?)/, '$2$1');
    expect(await edited('- <!-- draft -->\n  ' + include + '\n\n  <img src="flow.png">\n- Results\n', undefined, taking)).toStartWith('<!-- draft -->' + include + '\n');
    // Nor is one in a note's first paragraph, without its text
    expect(await edited('N[^1]\n\n[^1]: Methods.' + include + '\n', undefined, xml => xml.replace(/<w:r>(?:(?!<\/w:r>)[^])*Methods\.<\/w:t><\/w:r>/, ''), 'word/footnotes.xml')).toBe('N[^1]\n\n[^1]: <!-- -->' + include + '\n');
  });

  test('that would be a directive, thousands of them on lines of their own, is found in time linear in them', async () => {
    const list = (n: number) => Array.from({ length: n }, (_, k) => '~~<!-- include: s' + k + '.md -->~~').join('\n\n') + '\n', start = performance.now();
    const { markdown } = await convertDocx((await convertMdToDocx(list(8_000))).docx);
    expect(markdown.split('<!-- --><!-- include: s')).toHaveLength(8_001);
    expect(performance.now() - start).toBeLessThan(30_000);
  }, 60_000);

  test('that would be a directive goes below a table\'s settings, and stays there on each trip', async () => {
    const settings = '<!-- table-font: Arial -->\n', table = '| a |\n| --- |\n| 1 |\n';
    for (const directive of ['include: m.md', 'embed: t.csv', 'landscape', 'style: Lead']) {
      const paper = '> Quote.\n\n' + settings + '<!-- --><!-- ' + directive + ' -->\n' + table;
      expect(await edited(paper, undefined, xml => xml)).toBe(paper);
    }
    for (const directive of ['include: m.md', 'embed: t.csv']) {
      const once = await edited('> Quote.\n\n~~<!-- ' + directive + ' -->~~\n\n' + settings + table, undefined, xml => xml);
      expect(once).toBe('> Quote.\n\n' + settings + '\n<!-- --><!-- ' + directive + ' -->\n\n' + table);
      expect(await edited(once, undefined, xml => xml)).toBe(once);
    }
  });

  test('that would be a directive takes no file in once its list item\'s number or bullet is taken off', async () => {
    for (const directive of ['include: methods.md', 'embed: sample.csv']) for (const indent of ['  ', '    ']) {
      const item = '- Recruitment\n\n' + indent + '<!-- ' + directive + ' -->\n\n' + indent + '<img src="flow.svg">\n- Analysis\n';
      expect(await edited(item, undefined, xml => xml)).toMatch(new RegExp('\\n +<!-- ' + directive + ' -->\\n'));
      expect(await edited('Study design\n\n' + item, undefined, xml => xml.replace(/<w:numPr>[^]*?<\/w:numPr>/, ''))).toMatch(new RegExp('\\n *<!-- --><!-- ' + directive + ' -->\\n'));
      // Or once the image after it is gone
      expect(await edited(item, undefined, xml => xml.replace(/<w:p [^>]*>(?:(?!<w:p )[^])*?flow\.svg[^]*?<\/w:p>/, ''))).toMatch(new RegExp('\\n +<!-- --><!-- ' + directive + ' -->\\n'));
    }
  });

  test('with a line break typed before it, after what it starts with, stays hidden', async () => {
    const BREAK = '</w:t><w:br/><w:t xml:space="preserve">';
    for (const start of ['', '- ', '1. ', '> ', '> [!NOTE]\n> ', '# ', 'One\\\n', 'Study.[^1]\n\n[^1]: ']) {
      const paper = start + '**<!-- check -->Results.** Mortality fell.\n', part = start.startsWith('Study') ? 'word/footnotes.xml' : undefined;
      const unedited = await edited(paper, undefined, xml => xml);
      for (const breaks of [BREAK, BREAK.repeat(2), BREAK + ' ' + BREAK, BREAK + '    ']) expect(await edited(paper, undefined, xml => xml.replace(/\u200B+(?=&lt;!-- check)/, marks => marks + breaks), part)).toBe(unedited);
    }
  });

  test('with whitespace typed before it in a run of its own stays as it was', async () => {
    for (const typed of ['<w:br/>', '<w:tab/>', '<w:t xml:space="preserve">  </w:t>', '<w:br/><w:tab/>']) for (const paper of ['Rates <!-- check --> fell.\n', '- <!-- check -->Rates fell.\n', '<!-- check -->\n\nRates fell.\n']) {
      const split = (xml: string) => xml.replace(/<w:r>(<w:rPr>(?:(?!<\/w:rPr>)[^])*<w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr>)<w:t(?: [^>]*)?>(\u200B+)(?=&lt;!-- check)/, (_all, props: string, marks: string) => '<w:r>' + props + '<w:t>' + marks + '</w:t></w:r><w:r>' + props + typed + '</w:r><w:r>' + props + '<w:t xml:space="preserve">');
      expect(await edited(paper, undefined, split)).toBe(await edited(paper, undefined, xml => xml));
    }
  });

  test('or an image keeps to its own zero-width spaces after those left of one deleted before it', async () => {
    const run = (text: string) => '<w:r w:rsidR="00B71234">' + HIDDEN + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
    // A comment's or an image's run and the mark's before it
    const RUNS = /<w:r><w:rPr><w:noProof\/>(?:(?!<\/w:r>)[^])*<\/w:r><w:r><w:rPr><w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr><w:t(?: [^>]*)?>(\u200B+)((?:(?!<\/w:r>)[^])*)<\/w:t><\/w:r>/;
    for (const next of ['<!-- include: methods.md -->', '<!-- draft -->', '<!-- draft\n\nnumbers -->', '![Map](missing.png)']) for (const [start, indent] of [['Intro.\n\n', ''], ['- Item.\n\n', '  '], ['> Quote.\n>\n', '> ']]) {
      const written = (blocks: string[]) => start + blocks.map(block => block.replace(/^/gm, indent).replace(/ +$/gm, '')).join('\n' + indent.trimEnd() + '\n') + '\n\nLast.\n';
      const paper = written(['<!-- check -->', next]), alone = await edited(written([next]), undefined, xml => xml);
      // Its marks, or those there once Backspace has taken some, in runs of their own or in one with the next's, as Word may join them
      for (const kept of [10, 2, 1, 0]) for (const oneRun of [false, true]) {
        const join = (xml: string) => {
          const [all, marks] = RUNS.exec(xml)!, at = xml.indexOf(all), left = '\u2064' + marks.slice(0, kept);
          const rest = xml.slice(xml.indexOf('</w:p>', at) + 6).replace(/^\s*<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '');
          return xml.slice(0, at) + (oneRun ? rest.replace(RUNS, (_all, own: string, text: string) => run(left + '\u2064' + own + text)) : run(left) + rest);
        };
        expect({ next, start, kept, oneRun, markdown: await edited(paper, undefined, join) }).toEqual({ next, start, kept, oneRun, markdown: alone });
      }
    }
  });

  test('in a block joined to an equation before it stays hidden, with the image in it', async () => {
    const shown = (xml: string) => xml.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<w:drawing>/g, 'IMAGE').replace(/<[^>]*>/g, '').replace(/\s+/g, ''), end = ' Verify counts -->![Flow](sample.png)<!-- end -->\n';
    for (const [before, after] of [['', ''], ['==', '=='], ['{++', '++}'], ['{#1}', '{/1}']]) for (const [paper, part] of [
      ['> EQUATION\n>\n> <!-- Draft\n>\n>' + end, 'word/document.xml'], ['- Item.\n\n  EQUATION\n\n  <!-- Draft' + end, 'word/document.xml'],
      ['N[^1]\n\n[^1]: Note.\n\n    EQUATION\n\n    <!-- Draft\n\n   ' + end, 'word/footnotes.xml'],
    ].map(([paper, part]) => [paper.replace('EQUATION', () => before + MATH + 'y = 2' + MATH + after) + (before === '{#1}' ? '\n{#1>>note<<}\n' : ''), part])) {
      const markdown = await edited(paper, undefined, xml => {
        const at = xml.lastIndexOf('</w:p>', xml.indexOf('&lt;!-- Draft'));
        return xml.slice(0, at) + xml.slice(at).replace(/^<\/w:p>\s*<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?/, '');
      }, part);
      expect(markdown).toContain('Verify counts');
      const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown, { sourceDir: process.cwd() })).docx)).file(part)!.async('string');
      expect({ markdown, shown: shown(next).match(/Verify|IMAGE|--/g) }).toEqual({ markdown, shown: null });
    }
  });

  test('after a highlighted equation in a note stays before the text after it', async () => {
    for (const [before, after] of [['==', '=='], ['{++', '++}'], ['', '']]) {
      const paper = 'Rates.[^1]\n\n[^1]: ' + before + MATH + 'y = 2' + MATH + after + '<!-- check units --> kg.\n', markdown = await edited(paper, undefined, xml => xml);
      expect(markdown).toMatch(/\n {4}\$\$\S*<!-- check units --> kg\.\n/);
    }
  });

  test('stays in its quote or list item above a table with settings', async () => {
    const table = '\n\n<!-- table-font: Arial -->\n| a |\n| --- |\n| 1 |\n';
    for (const before of ['> <!-- c -->', '> Q.\n>\n> <!-- c -->', '> <!-- landscape -->', '> <!-- embed: t.csv -->', '- <!-- c -->', '- a\n\n  <!-- c -->']) {
      expect(await edited(before + table, undefined, xml => xml)).toBe(before + table);
    }
  });

  test('after thousands of empty hidden runs is read in time linear in them', async () => {
    const empty = '<w:r>' + HIDDEN + '<w:t/></w:r>', space = hidden(' '.repeat(32)), start = performance.now();
    for (const runs of [hidden('\u200B\u200B') + (space + empty).repeat(16_000) + hidden('<!-- c -->'), hidden('\u200B\u200B<!-- c -->') + '<w:r>' + HIDDEN + '<w:br/></w:r>' + (space + empty).repeat(16_000)]) {
      expect((await imported(paragraph(runs))).markdown).toMatch(/^First\.\n\n\s*<!-- c -->/);
    }
    expect(performance.now() - start).toBeLessThan(4_000);
  }, 60_000);

  test('beside an include in a paragraph\'s text stays beside it where that text goes', async () => {
    const include = '<!-- draft --><!-- include: methods.md -->';
    for (const paper of ['Rates fell.\n\nMethods.' + include + '\n\nThey rose.\n', 'N[^1]\n\n[^1]: Note.\n\n    Methods.' + include + '\n\n    More.\n', '- Item.\n\n  Methods.' + include + '\n\n  More.\n']) {
      expect(await edited(paper, undefined, xml => xml.replace(/<w:r>(?:(?!<w:r>)[^])*Methods\.<\/w:t><\/w:r>/, ''), paper.startsWith('N') ? 'word/footnotes.xml' : undefined)).toBe(paper.replace('Methods.', ''));
    }
    expect(await edited('Rates fell.\n\n~~' + include + '~~\n\nThey rose.\n', undefined, xml => xml)).toContain(include);
    // Nor one alone in a paragraph's text, joined to a comment
    expect(await edited('<!-- draft -->\n\n~~<!-- include: methods.md -->~~\n\nThey rose.\n', 'include', xml => xml)).toBe(include + '\n\nThey rose.\n');
  });

  test('in a block with text between two in a note stays hidden with a space typed before it', async () => {
    const paper = 'N[^1]\n\n[^1]: Note.\n\n    <!-- draft --> and <!-- check -->\n\n    More.\n', run = /<w:r><w:rPr><w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr><w:t(?: [^>]*)?>\u200B+&lt;!-- draft/;
    const markdown = await edited(paper, undefined, xml => xml.replace(run, start => shown(' ') + start), 'word/footnotes.xml');
    const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file('word/footnotes.xml')!.async('string');
    expect(markdown).toContain('<!-- draft and check -->');
    expect(next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<[^>]*>/g, '')).not.toMatch(/draft|and|check/);
  });

  test('after thousands of runs of zero-width spaces alone is read in time linear in them', async () => {
    const start = performance.now();
    const { markdown } = await imported(paragraph(shown('Text') + ('<w:r>' + HIDDEN + '<w:t>' + '\u200B'.repeat(64) + '</w:t></w:r>').repeat(40_000) + hidden('<!-- c -->')));
    expect(markdown).toBe('First.\n\nText<!-- c -->\n\nLast.\n');
    expect(performance.now() - start).toBeLessThan(8_000);
  }, 60_000);

  test('whose run Word joins to that of a block with an empty one stays hidden', async () => {
    const quote = '> <!-- check --> <!-->\n>\n> <!-- draft\n> ![Map](m.png)\n> -->\n\nLast.\n';
    expect(await edited(quote, 'draft', xml => xml.replace(/<\/w:t><\/w:r><w:r><w:rPr><w:noProof\/>(?:(?!<\/w:r>)[^])*<\/w:r><w:r><w:rPr><w:vanish\/>(?:(?!<\/w:rPr>)[^])*<\/w:rPr><w:t(?: [^>]*)?>(?=\u200B+&lt;!-- draft)/, '\u2064'))).toBe(quote);
  });

  test('after spaces in many runs is read in time linear in them', async () => {
    const start = performance.now();
    const spaces = (text: string) => ('<w:r>' + HIDDEN + text + '</w:r>').repeat(32_000);
    for (const text of ['<w:t xml:space="preserve">                </w:t>', '<w:br/>']) expect((await imported(paragraph(shown('Text') + '<w:r>' + HIDDEN + '<w:t>\u200B</w:t></w:r>' + spaces(text) + '<w:r>' + HIDDEN + '<w:t>&lt;!-- c --&gt;</w:t></w:r>'))).shown).not.toContain('c');
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 30_000);

  test('after many words with a zero-width space each is read in time linear in them, in a run or in many', async () => {
    const start = performance.now();
    for (const words of [hidden('ask<!-- a -->\u200B'.repeat(40_000)), hidden('ask').repeat(40_000)]) await imported(paragraph(words + hidden('<!-- hc -->') + shown('Text')));
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 30_000);

  test('in a block of spaces, or many with a ---> in them, is read in time linear in them', async () => {
    const start = performance.now();
    await imported(paragraph(hidden('\u200B<!-- a -->b' + ' '.repeat(128_000) + 'c<!-- d -->') + shown('Text')) + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + hidden('<!-- a ---> b -->').repeat(16_000) + shown('Text') + '</w:p>');
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  test.each([
    'a <!-- hc {++V\n-- --\nY++} --> t', 'a <!-- hc {++b\n\nc --> d {>>e++}<<}', 'a <!-- hc {++b\n\nc --> d `++}`', '1. One\n2. Two <!-- b | c\n--- | ---\n1 | 2 -->',
  ])('comes back the same from a paper no one edited: %j', async paper => {
    expect((await convertDocx((await convertMdToDocx(paper + '\n')).docx)).markdown).toBe(paper + '\n');
  });
});
