import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { tests as spec } from 'commonmark-spec';
import MarkdownIt from 'markdown-it';
import { manuscriptMarkdownPlugin } from '../preview/manuscript-markdown-plugin';
import { hostMarkdownIt } from '../test-helpers';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { reference } from './block-rules';
import { readAsExport } from './host';
import { Markdown, type Token } from './index';

const OPTIONS = [{ html: true, linkify: true }, { html: true, linkify: false }, { html: false, linkify: false }];
const html = new Markdown({ html: true });

/** Tokens as plain objects. markdown-it gives a list's start as a number. */
function plain(tokens: Token[]): unknown[] {
  return tokens.map(({ type, tag, attrs, map, nesting, level, children, content, markup, info, block, hidden }) => ({
    type, tag, attrs: attrs?.map(attr => attr.map(String)) ?? null, map, nesting, level, children: children && plain(children), content, markup, info, block, hidden,
  }));
}
const read = (md: Markdown, text: string) => {
  const env = {};
  return { tokens: plain(md.parse(text, env)), env };
};

test('CommonMark\'s examples render as its spec says', () => {
  // Where the spec's HTML has a line end in an empty quote, as markdown-it
  // hasn't either, and with XHTML's tags
  const same = (text: string) => text.replace(/ \/>/g, '>').replace(/<blockquote>\n<\/blockquote>/g, '<blockquote></blockquote>');
  expect(spec.length).toBeGreaterThan(600);
  for (const example of spec) {
    // The spec writes a tab as →
    const markdown = example.markdown.replace(/→/g, '\t');
    expect({ markdown, html: same(html.render(markdown)) }).toEqual({ markdown, html: same(example.html.replace(/→/g, '\t')) });
  }
});

// Text of the pieces Markdown is made of, in lines that start as blocks do
const INLINE = ['*', '**', '***', '_', '__', '~~', '~', '~~~', '`', '``', '```', '\\', '\\\\', '[', ']', '](', '![', '](u)', '](<u v> "t")', '][a]', '[]', '[a]', '[b]', '(', ')', '<', '>', '<b>', '</b>', '<a href="x">', '</a>', '<!--', '-->', '<!-- c -->', '<?', '?>', '<!A', '<![CDATA[', ']]>', '&amp;', '&#35;', '&copy;', '&nope;', '&', ';', '"', '\'', ' ', '  ', 'a', 'b', 'word', 'é', '。', '!', '#', '$', ':', '://', 'http://e.org/x', 'https://e.org/a_(b)', 'x@y.com', '<http://e.org>', '<x@y.com>', '|', '\t', '.', ',', '=', '-', '+', '1', '\u00a0', '😀', '{', '}', '@', '%'];
const STARTS = ['', ' ', '  ', '   ', '    ', '     ', '\t', ' \t', '> ', '>', '>\t', '>  ', '- ', '-', '-\t', '-   ', '-      ', '* ', '+ ', '1. ', '1) ', '2. ', '10. ', '123456789. ', '1234567890. ', '# ', '## ', '#', '####### ', '```', '```js', '~~~', '````', '---', '***', '- - -', '===', '--', '=', '<div>', '</div>', '<pre>', '</pre>', '<!--', '-->', '<b>', '<script>', '</script>', '<?', '?>', '| a | b |', '|---|:-:|', '| - |', ':-:|-', '--|--', '|', '[a]: /u', '[a]:', '[b]: <u v> \'t\'', '[a]: b "t', 't"', '[a', ']: x', '"" x', '\\', '\u00a0', 'a | b'];
const joined = (pieces: string[], maxLength: number, by = '') => fc.array(fc.constantFrom(...pieces), { maxLength }).map(parts => parts.join(by));
const line = fc.tuple(joined(STARTS, 4), joined(INLINE, 6), fc.constantFrom('', '', '', ' ', '  ', ' #', '\\', '\t')).map(parts => parts.join(''));
const text = fc.oneof(
  { weight: 3, arbitrary: fc.array(line, { maxLength: 9 }).map(lines => lines.join('\n')) },
  { weight: 1, arbitrary: joined([...INLINE, '\n'], 24) },
  { weight: 1, arbitrary: joined([...STARTS, '\n', '\n', '\n', 'a'], 24) },
);

test.each(OPTIONS)('reads as markdown-it does with the rules the preview gives it, with %o', options => {
  // The preview runs on VS Code's markdown-it, so it shows what export
  // writes only where the two read the same
  const host = hostMarkdownIt(options).use(readAsExport);
  const ours = new Markdown(options);
  fc.assert(fc.property(text, given => {
    expect(read(ours, given)).toEqual(read(host, given));
    expect(ours.render(given)).toBe(host.render(given));
  }), { numRuns: 8_000 });
}, 60_000);

test('reads blocks as markdown-it\'s own rules do, but for a link\'s definition', () => {
  const host = hostMarkdownIt({ html: true });
  host.block.ruler.at('reference', reference);
  const blocks = (md: Markdown, given: string) => md.parse(given, {}).map(({ type, map, content }) => ({ type, map, content }));
  // It takes a no-break space for a space between a tag's attributes, and
  // for one at a paragraph's end
  fc.assert(fc.property(text.map(given => given.replaceAll('\u00a0', ' ')), given => {
    expect(blocks(html, given)).toEqual(blocks(host, given));
  }), { numRuns: 8_000 });
  // Quotes whose lines were found for one before (see blockquote)
  const quoted = fc.tuple(joined(['> ', '> ', '>> ', '>', '- ', '1.   ', '  ', '    ', '\t'], 3), fc.constantFrom('a', 'b', '', '# h', '---', '===', '```', '<p>', '<b>', '-->', '<!--', '| a |', '|---|', '[r]: /u', '    c')).map(parts => parts.join(''));
  const repeated = fc.tuple(fc.array(quoted, { minLength: 1, maxLength: 4 }), fc.integer({ min: 10, max: 60 }), fc.array(quoted, { maxLength: 6 }));
  fc.assert(fc.property(repeated, ([lines, times, end]) => {
    const given = [...Array.from({ length: times }, () => lines).flat(), ...end].join('\n');
    expect(blocks(html, given)).toEqual(blocks(host, given));
  }), { numRuns: 3_000 });
  // The last with blank lines after them, and in a list item, then after it
  for (const given of ['> # a\nb\n'.repeat(40) + '>\n\n\n> c', '- > <p>\na\n' + '  > <p>\nb\n'.repeat(40) + '  > <p>\n> c']) expect(blocks(html, given)).toEqual(blocks(host, given));
}, 60_000);

test('reads a quote in a block of a rule another extension adds to the preview as markdown-it\'s own rule does', () => {
  // As markdown-it-footnote reads a note's definition
  const notes = (md: Markdown) => md.block.ruler.before('reference', 'footnote_def', (state, startLine, endLine, silent) => {
    const start = state.bMarks[startLine] + state.tShift[startLine];
    if (!state.src.startsWith('[^1]:', start)) return false;
    if (silent) return true;
    const { bMarks, tShift, sCount, blkIndent } = state;
    const before = [bMarks[startLine], tShift[startLine], sCount[startLine]];
    bMarks[startLine] = start + 5;
    tShift[startLine] = 1;
    state.blkIndent += 4;
    sCount[startLine] = 1 + state.blkIndent;
    state.push('note_open', '', 1);
    state.md.block.tokenize(state, startLine, endLine);
    state.push('note_close', '', -1);
    [bMarks[startLine], tShift[startLine], sCount[startLine]] = before;
    state.blkIndent = blkIndent;
    return true;
  }, { alt: ['paragraph', 'reference'] });
  const host = hostMarkdownIt({ html: true });
  host.block.ruler.at('reference', reference);
  const preview = hostMarkdownIt({ html: true }).use(readAsExport);
  for (const md of [host, preview]) notes(md);
  const given = '1.  > # h\n [^1]: > note\n' + 'text\n'.repeat(40);
  expect(host.render(given)).toContain('<p>note\ntext');
  expect(read(preview, given)).toEqual(read(host, given));
});

test('the preview\'s plugin renders this project\'s documents the same on markdown-it and on ours', () => {
  const docs = join(import.meta.dir, '../../docs');
  const files = [...readdirSync(docs).filter(name => name.endsWith('.md')).map(name => join(docs, name)), ...['../../README.md', '../../sample.md', '../../test/fixtures/draft.md', '../../test/fixtures/tables.md'].map(name => join(import.meta.dir, name))];
  const host = hostMarkdownIt({ html: true, linkify: true }).use(manuscriptMarkdownPlugin);
  const ours = new Markdown({ html: true, linkify: true }).use(manuscriptMarkdownPlugin);
  expect(files.length).toBeGreaterThan(10);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    expect(ours.render(source)).toBe(host.render(source));
  }
}, 60_000);

describe('where markdown-it 14.1 reads otherwise', () => {
  const linked = new Markdown({ html: true, linkify: true });
  test.each([
    ['code after a [ that no ] ends, with a longer run of backticks after it', '[`a` ``b', '<p>[<code>a</code> ``b</p>'],
    ['code of spaces alone', '`   `', '<p><code>   </code></p>'],
    ['a URL before a backslash that ends its line', 'https://e.org/a\\\nb', '<p><a href="https://e.org/a">https://e.org/a</a><br>\nb</p>'],
    ['a definition\'s empty title with text after it', '[a]: /u\n"" b\n\n[a]', '<p>&quot;&quot; b</p>\n<p><a href="/u">a</a></p>'],
    ['a citation before a colon', '[@smith2020]: text', '<p>[@smith2020]: text</p>'],
    ['emphasis before an emoji', 'a _v_😀', '<p>a <em>v</em>😀</p>'],
    ['asterisks around an emoji between letters', 'a**😀**b', '<p>a**😀**b</p>'],
    ['a paragraph\'s no-break spaces', '\u00a0a\u00a0', '<p>\u00a0a\u00a0</p>'],
    ['a heading\'s', '# a\u00a0', '<h1>a\u00a0</h1>'],
    ['an underlined heading\'s', 'a\u00a0\n---', '<h2>a\u00a0</h2>'],
  ])('reads %s', (_name, markdown, rendered) => {
    expect(linked.render(markdown).trimEnd()).toBe(rendered);
    expect(hostMarkdownIt({ html: true, linkify: true }).use(readAsExport).render(markdown).trimEnd()).toBe(rendered);
    const plainly = new MarkdownIt({ html: true, linkify: true });
    plainly.linkify.set({ fuzzyLink: false });
    expect(plainly.render(markdown).trimEnd()).not.toBe(rendered);
  });
});

// Each took time in the square of its length, or worse, in markdown-it, or
// may in a parser written otherwise
test.each<[string, (n: number) => string, number?]>([
  ['open brackets', n => '['.repeat(n)],
  ['images in one another', n => '!['.repeat(n) + '](u)'.repeat(n), 500],
  ['links with no end', n => '[a](<b "'.repeat(n)],
  ['a definition\'s label over lines', n => '[' + 'a\n'.repeat(n) + ']: u'],
  ['a definition\'s title over lines', n => '[a]: b "\n' + 'c\n'.repeat(n)],
  ['definitions in a title with no end', n => '[a]: b\n"\n' + '[a]: b\n'.repeat(n)],
  ['runs of backticks of every length', n => Array.from({ length: n }, (_, i) => '`'.repeat(i % 60 + 1) + 'a').join(' '), 500],
  ['emphasis that nothing ends', n => '*a _b **c '.repeat(n), 500],
  ['emphasis that nothing starts', n => 'a* b_ c** '.repeat(n), 500],
  ['comments with no end', n => 'a <!-- '.repeat(n)],
  ['tags with no end', n => '<a b="'.repeat(n)],
  ['addresses of a scheme there isn\'t', n => 'x://'.repeat(n)],
  ['a quote\'s paragraph that goes on without its marker', n => '> a\n' + 'b\n'.repeat(n)],
  ['lists in one another', n => Array.from({ length: n }, (_, i) => '  '.repeat(i % 60) + '- a').join('\n'), 250],
  ['URLs in images after other URLs', n => 'http://a/{![http://b](pic)'.repeat(n), 250],
  ['a table\'s short rows', n => '|a'.repeat(100) + '|\n' + '|-'.repeat(100) + '|\n' + 'x\n'.repeat(n), 250],
])('reads %s in time linear in the text', (_name, repeat, size = 1_000) => {
  const md = new Markdown({ html: true, linkify: true });
  expect(growthOverSixteenfold(n => { const given = repeat(n); return fastestRun(() => md.parse(given, {})); }, size)).toBeLessThan(GROWTH_LIMIT);
}, 60_000);

describe.each<[string, Markdown]>([['export', html], ['the preview', hostMarkdownIt({ html: true }).use(readAsExport)]])('%s', (_name, md) => {
  test.each<[string, (n: number) => string, number?]>([
    // Which markdown-it takes twice as long to read with each more
    ['a tag whose attributes no-break spaces part', n => '<a ' + 'x=a\u00a0b '.repeat(n)],
    ['quotes that end in HTML before a line that goes on none', n => '> a\n>>>> <p>b</p>\n'.repeat(n), 250],
    ['quotes that end in a heading before text', n => 'a\n> # b\n'.repeat(n), 250],
  ])('reads %s in time linear in the text', (_what, repeat, size = 1_000) => {
    expect(growthOverSixteenfold(n => { const given = repeat(n); return fastestRun(() => md.parse(given, {})); }, size)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);
});

describe.each<[string, Markdown]>([['export', new Markdown({ html: true, linkify: true })], ['the preview', hostMarkdownIt({ html: true, linkify: true }).use(readAsExport)]])('a bare URL in %s', (_name, md) => {
  test.each([
    ['*see https://e.org/x.* z', '<em>see U</em> z', 'https://e.org/x'],
    ['_see https://e.org/x._ z', '<em>see U</em> z', 'https://e.org/x'],
    ['__see https://e.org/x__, z', '<strong>see U</strong>, z', 'https://e.org/x'],
    ['~~see https://e.org.~~ z', '<s>see U</s> z', 'https://e.org'],
    ['**_see https://e.org/x._** z', '<strong><em>see U</em></strong> z', 'https://e.org/x'],
    // The mark is its own, where it closes nothing
    ['see https://e.org/ann_ z', 'see U z', 'https://e.org/ann_'],
    ['_a_ https://e.org/ann_ z', '<em>a</em> U z', 'https://e.org/ann_'],
    ['_see https://e.org/ann__ z', '<em>see U</em> z', 'https://e.org/ann_'],
    ['see https://e.org/x~~ z', 'see U z', 'https://e.org/x~~'],
    ['(see https://e.org/x.) z', '(see U) z', 'https://e.org/x'],
    // Nor does one open in emphasis that ended
    ['*_id* https://e.org/ann_ z', '<em>_id</em> U z', 'https://e.org/ann_'],
    ['__see https://e.org/ann_, b__ z', '<strong>see U, b</strong> z', 'https://e.org/ann_'],
    ['___see https://e.org/x___ z', '<em><strong>see U</strong></em> z', 'https://e.org/x'],
    ['_a __see https://e.org/x.___ z', '<em>a <strong>see U</strong></em> z', 'https://e.org/x'],
    ['_**https://e.org/ann_** b_ z', '<em><strong>U</strong> b</em> z', 'https://e.org/ann_'],
    ['**_see https://e.org/x_.** z', '<strong><em>see U</em>.</strong> z', 'https://e.org/x'],
    ['~~*see https://e.org/x*~~ z', '<s><em>see U</em></s> z', 'https://e.org/x'],
    ['_See (__"T" https://e.org/x__) z._', '<em>See (<strong>&quot;T&quot; U</strong>) z.</em>', 'https://e.org/x'],
    ['___https://e.org/x__ y_ z', '<em><strong>U</strong> y</em> z', 'https://e.org/x'],
    ['**https://e.org/?q=cat*.** z', '<strong>U</strong> z', 'https://e.org/?q=cat*'],
  ])('ends before what closes emphasis around it: %s', (markdown, html, url) => {
    // The period before that is after the link
    const link = '<a href="' + url + '">' + url + '</a>';
    expect(md.renderInline(markdown).replace('</a>.', '</a>')).toBe(html.replace('U', () => link));
  });

  test('leaves the emphasis around it as a word would', () => {
    // Each text with the HTML meant
    type Text = { md: string; html: string };
    const joined = (parts: Text[]): Text => ({ md: parts.map(part => part.md).join(' '), html: parts.map(part => part.html).join(' ') });
    const tags: Record<string, [string, string]> = {
      '*': ['<em>', '</em>'], '**': ['<strong>', '</strong>'], '***': ['<em><strong>', '</strong></em>'],
      _: ['<em>', '</em>'], __: ['<strong>', '</strong>'], ___: ['<em><strong>', '</strong></em>'], '~~': ['<s>', '</s>'],
    };
    const punctuation = fc.constantFrom('', '', '.', ',', ':', '!');
    const { text } = fc.letrec<{ text: Text }>(tie => ({
      text: fc.oneof({ maxDepth: 3, withCrossShrink: true },
        fc.tuple(fc.constantFrom('see', '“b”', '"b"', 'U', 'U'), punctuation).map(parts => parts.join(''))
          .map(md => ({ md, html: md.replaceAll('"', '&quot;') })),
        fc.tuple(fc.constantFrom(...Object.keys(tags)), fc.boolean(), fc.array(tie('text'), { minLength: 1, maxLength: 3 }), punctuation)
          .map(([mark, brackets, parts, end]) => {
            const inner = joined(parts), [open, close] = brackets ? ['(', ')'] : ['', ''];
            return { md: open + mark + inner.md + mark + close + end, html: open + tags[mark].join(inner.html) + close + end };
          })),
    }));
    let all = 0;
    fc.assert(fc.property(fc.array(text, { minLength: 1, maxLength: 3 }).map(joined), ({ md: given, html }) => {
      const read = (address: string) => md.renderInline(given.replaceAll('U', address)).replace(/<\/?a\b[^>]*>/g, '').replaceAll(address, 'U');
      // Not where a word isn't read as meant either, nor where one _ alone
      // of a __ ends it, which may be the address's own
      if (!given.includes('U') || read('word') !== html || /__/.test(given) && /U[.,:!]?_(?!_)/.test(given)) return;
      all++;
      expect(read('https://e.org/x')).toBe(html);
    }), { numRuns: 6000 });
    expect(all).toBeGreaterThan(2000);
  });

  test.each<[string, (n: number) => string]>([
    ['many that each end emphasis', n => '_a https://e.org/x._ '.repeat(n)],
    ['many that end in a mark of their own', n => '_a_ https://e.org/x_ '.repeat(n)],
    ['many after one long mark', n => '_'.repeat(n) + 'a' + ' https://e.org/x_'.repeat(n)],
    ['many after marks that never close', n => '_a *b ~~c https://e.org/x_ '.repeat(n)],
    ['one that ends in many marks', n => '_a https://e.org/x' + '_.*'.repeat(n)],
  ])('is read in time linear in the text of %s', (_what, repeat) => {
    expect(growthOverSixteenfold(n => { const given = repeat(n); return fastestRun(() => md.parse(given, {})); }, 1_000)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);
});

describe('a URL no link can have', () => {
  const md = new Markdown({ linkify: true });
  const { validateLink } = md;
  md.validateLink = url => !url.includes('refused') && validateLink(url);

  test.each([
    ['http://a.org/refused/https://e.org', 'http://a.org/refused/<a href="https://e.org">https://e.org</a>'],
    ['http://a.org/(https://e.org)refused', '<a href="http://a.org/">http://a.org/</a>(<a href="https://e.org">https://e.org</a>)refused'],
    ['http://a.org/http://b.org/refused https://e.org', 'http://a.org/http://b.org/refused <a href="https://e.org">https://e.org</a>'],
  ])('leaves others a link in %s', (given, rendered) => {
    expect(md.render(given)).toBe('<p>' + rendered + '</p>\n');
  });

  test('is read in time linear in the text, with others in it', () => {
    expect(growthOverSixteenfold(n => { const given = 'http://a/'.repeat(n) + 'refused'; return fastestRun(() => md.parse(given, {})); }, 1_000)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);
});
