import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import linkifyRule from 'markdown-it/lib/rules_inline/linkify.mjs';
import { deLazifyBlockquotesWithLines } from './block-preprocess';
import { convertDocx } from './converter';
import { preprocessEmbeds } from './embed-preprocess';
import { readAsExport } from './markdown/host';
import { convertMdToDocx, createMarkdownIt, parseMd } from './md-to-docx';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import { styleFence } from './style-fence';

// Text that a pattern read again from each of its spaces, blank lines or
// links, so that a paper of some hundred kilobytes, as a Word file made by
// hand can give, took minutes to export
describe('text of any length is read in time linear in it', () => {
  test.each<[string, (n: number) => string, (text: string) => unknown, number?]>([
    ['a style directive with a run of spaces', n => '<!-- style: a' + ' '.repeat(n) + 'b', styleFence],
    ['a table directive with a run of spaces', n => '<!-- table-font: a' + ' '.repeat(n) + 'b\n-->\n\n| a |\n| - |\n', text => parseMd(text)],
    ['an embedded file\'s', n => '<!-- table-digits: 1' + ' '.repeat(n) + 'b --> x\n| a |\n| - |\n',
      text => preprocessEmbeds('<!-- embed: t.md tables-only=true -->', { resolveRelative: (_, path) => path, readFile: () => Buffer.from(text) }, 'm.md')],
    // Where export ends the last quote
    ['quotes that end in HTML before a line of text', n => '> a\n>>>><p\n'.repeat(n) + 'b\n', deLazifyBlockquotesWithLines, 250],
    ['definitions at quotes\' ends', n => ('1. > # h\n' + '   a\n'.repeat(31) + '   > [a]: /u\n"title\ncontinued"\n\n').repeat(n), deLazifyBlockquotesWithLines, 20],
    // Long enough that a copy of the text at each tells
    ['links of a scheme there isn\'t', n => 'x://a('.repeat(n / 4), text => createMarkdownIt().parse(text, {}), 40_000],
    ['links with no address', n => 'http://('.repeat(n / 4), text => createMarkdownIt().parse(text, {}), 40_000],
    ['links of a scheme that runs on from a letter', n => 'xhttp://b.c '.repeat(n / 8), text => createMarkdownIt().parse(text, {}), 40_000],
    ['links in a label that never ends, after a word of a scheme\'s length', n => 'x '.repeat(n / 2) + 'here[' + 'xhttp://b.c '.repeat(n / 8), text => createMarkdownIt().parse(text, {}), 40_000],
    ['links in one after a long word', n => 'w'.repeat(4_000) + '[' + 'x://a('.repeat(n / 4), text => createMarkdownIt().parse(text, {}), 40_000],
    ['links of one that runs on from a hyphen', n => '-http://b.c '.repeat(n / 8), text => createMarkdownIt().parse(text, {}), 40_000],
  ])('%s', (_name, text, read, size = 4_000) => {
    expect(growthOverSixteenfold(n => { const given = text(n); return fastestRun(() => read(given)); }, size)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);

  test.each<[string, string, string, string, string]>([
    ['zero-width spaces in a comment hidden in a table\'s cell', '<table>\n<tr><td>a<!--c1--><!--c2--></td></tr>\n</table>\n', 'word/document.xml',
      '\u200B&lt;!--c1--&gt;', '\u200B&lt;!--' + '\u200B'.repeat(300_000) + 'x--&gt; y\u200B'],
    ['spaces in a hidden run in a grid table\'s', '+-------------+---+\n| a<!--c1-->\\ | b |\n| c           | d |\n+-------------+---+\n', 'word/document.xml',
      '&lt;!--c1--&gt;', '&lt;!--c1--&gt;' + ' '.repeat(150_000) + 'x'],
    ['line breaks before comments hidden in one run', 'TEXT\n', 'word/document.xml', '<w:t>TEXT</w:t>',
      '<w:rPr><w:vanish/></w:rPr><w:t>\u200B\u200B</w:t>' + '<w:br/>'.repeat(60_000) + '<w:t>' + '&lt;!-- d --&gt;'.repeat(60_000) + '</w:t>'],
    ['comments\' ends in a Word comment on a hidden one', 'a\n\n{#1}<!-- h -->{/1}<!-- i -->\n\n{#1>>TEXT<<}\n', 'word/comments.xml', 'TEXT', '--&gt;{/'.repeat(100_000)],
  ])('%s are imported in it', async (_name, markdown, part, from, to) => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
    const xml = await zip.file(part)!.async('string');
    expect(xml).toContain(from);
    zip.file(part, xml.replace(from, () => to));
    const crafted = await zip.generateAsync({ type: 'uint8array' });
    const start = performance.now();
    await convertDocx(crafted);
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);

  test('lines of code are imported in it', async () => {
    const { docx } = await convertMdToDocx('```\n' + 'x\n'.repeat(60_000) + '```\n');
    const start = performance.now();
    await convertDocx(docx);
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);

  test('blank lines', async () => {
    const start = performance.now();
    await convertMdToDocx('a' + '\n'.repeat(120_000) + 'b\n');
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);
});

// As the patterns before read each
const NAME = '((?:(?!-->).)+?)';
const INLINE_RE = new RegExp('^<!--\\s*style:\\s*' + NAME + '\\s*-->([\\s\\S]*?)<!--\\s*\\/style\\s*-->$', 'i');
const OPEN_RE = new RegExp('^<!--\\s*style:\\s*' + NAME + '\\s*-->$', 'i');
const CLOSE_RE = /^<!--\s*\/style\s*-->$/i;
const pieces = fc.array(fc.constantFrom('<!--', '-->', ' ', '\t', '\n', '\u2028', 'style:', '/style', 'Style:', 'a', 'b c', '-', '>', '<!-- style: a -->', '<!-- /style -->'), { maxLength: 12 }).map(all => all.join(''));

test('a style directive is read as before', () => {
  fc.assert(fc.property(fc.tuple(fc.constantFrom('', '<!-- style:', '<!-- style: x -->'), pieces, fc.constantFrom('', '-->', '<!-- /style -->')).map(all => all.join('')), comment => {
    const text = comment.trim(), inline = INLINE_RE.exec(text), open = OPEN_RE.exec(text);
    expect(styleFence(comment)).toEqual(inline ? { kind: 'inline', style: inline[1], content: inline[2] } : open ? { kind: 'open', style: open[1] } : CLOSE_RE.test(text) ? { kind: 'close' } : undefined);
  }), { numRuns: 20_000 });
});

const barelinks = (md: { parseInline(text: string, env: object): Array<{ children: Array<{ type: string; content: string; attrs: unknown }> | null }> }, text: string) =>
  md.parseInline(text, {})[0].children!.map(({ type, content, attrs }) => ({ type, content, attrs }));
const markdownIt = () => {
  const md = new MarkdownIt({ html: true, linkify: true });
  md.linkify.set({ fuzzyLink: false });
  md.linkify.add('//', null);
  return md;
};

test.each(['a http://b.c d', 'xhttp://b.c', 'x+http://b.c', '(http://b.c)', 'http://http://b.c', 'http://b.c*http://d.e', 'HTTPS://b.c', '//b.c', 'a://b.c', 'x'.repeat(40) + 'http://b.c', 'x'.repeat(40) + ' http://b.c', '-http://b.c', '1http://b.c', 'http://',
  'x\\hhttp://b.c', 'x'.repeat(40) + '\\hhttp://b.c', 'x{++http://b.c++}', 'x{--http://b.c--}', '{==http://b.c==}{>>x: http://b.c<<}', '{~~http://b.c~>http://d.e~~}', 'x&amp;http://b.c',
  'éhttp://a_b\uFEFFc@d.e', 'éhttp://a\uFEFFb-c.d', 'é'.repeat(40) + 'http://b.c', 'http://b.c/{++http://d.e++}'])('a link in %s is read as markdown-it reads it', text => {
  const plain = createMarkdownIt();
  plain.inline.ruler.at('linkify', linkifyRule as never);
  expect(barelinks(createMarkdownIt(), text)).toEqual(barelinks(plain, text));
});

// Where markdown-it looks for a label's ], it takes a URL's scheme to be as
// long as the word before the [, so it read past the ] of the first here, but
// not of the second. No URL ends a label for us, nor for the preview.
test.each(['here[http://a.b/\\](u)', 'so[http://a.b/\\](u)', 'note[http://a.b/`c](u) d`', 'data[http://a.b/[x](y)](u)', 'words http[xhttp://a.b/`c](u) d`', 'x '.repeat(40) + 'here[http://a.b/`c](u) d`', '![http://a.b/`c](u) d`', 'code[ftp://a.b//[x]](u)',
  ...[65, 2_000].map(n => 'w'.repeat(n) + '[http://a.b/' + 'x'.repeat(n - 11) + '://y`c](u) d`')])('a link in the label of %s is read the same after any word', text => {
  const after = (word: string) => barelinks(createMarkdownIt(), word + text.slice(text.search(/!?\[/))).slice(1);
  const read = after('so');
  expect(after('here')).toEqual(read);
  expect(after('w'.repeat(text.length))).toEqual(read);
  expect(barelinks(markdownIt().use(readAsExport as never), 'here' + text.slice(text.search(/!?\[/))).slice(1)).toEqual(read);
});
