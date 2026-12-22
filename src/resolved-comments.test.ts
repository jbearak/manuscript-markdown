import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import JSZip from 'jszip';
import { navigationMatches } from './navigation-matches';
import { convertDocx } from './converter';
import { extractAllDecorationRanges, extractHighlightRanges } from './highlight-colors';
import { hoverText } from './lsp/comment-language';
import { convertMdToDocx } from './md-to-docx';
import { criticSpanStarts, resolvedMarkerAt } from './critic-markup';
import { toggleResolvedEdits } from './resolve-comment';
import { renderWithPlugin } from './test-helpers';
import { fastestRun } from './test-timing';

async function exported(markdown: string) {
  const { docx, warnings } = await convertMdToDocx(markdown);
  const zip = await JSZip.loadAsync(docx);
  const extended = await zip.file('word/commentsExtended.xml')?.async('string') ?? '';
  const document = await zip.file('word/document.xml')!.async('string');
  return {
    docx, warnings, zip, extended,
    done: [...extended.matchAll(/w15:done="(\d)"/g)].map(m => m[1]).join(''),
    text: [...document.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join(''),
  };
}

const roundTrip = async (markdown: string) => (await convertDocx((await exported(markdown)).docx)).markdown.trim();

describe('resolved comments in Word', () => {
  test.each([
    ['on text', 'A {==b==}{x}{>>@Al | note<<} c.', '1'],
    ['on no text', 'A{x}{>>@Al | note<<} c.', '1'],
    ['with a reply after it', 'A {==b==}{x}{>>@Al | note<<}{>>@Bo | reply<<} c.', '11'],
    ['with a reply in it', 'A {==b==}{x}{>>@Al | note\n  {>>@Bo | reply<<}\n<<} c.', '11'],
    ['among open ones', 'A {==b==}{x}{>>@Al | note<<} {==c==}{>>@Bo | open<<} d.', '10'],
    ['on no text, after another', 'A{>>@Al | open<<}{x}{>>@Bo | note<<} c.', '01'],
    ['with an ID', 'A {#1}b {#2}c{/1} d{/2}.\n\n{x}{#1>>@Al | note<<}\n{#2>>@Bo | open<<}', '10'],
    ['right after a highlight', 'A ==b=={x}{>>@Al | note<<} c.', '1'],
    ['on a change', 'A {++b++}{x}{>>@Al | note<<} c.', '1'],
    ['in a table', '| a | b |\n| --- | --- |\n| {==c==}{x}{>>@Al \\| note<<} | d |', '1'],
    ['in a note', 'A[^1].\n\n[^1]: Note {==b==}{x}{>>@Al | note<<}.', '1'],
    ['over lines', 'A {==b==}{x}{>>@Al | one\n\ntwo<<} c.', '1'],
    ['on a heading', '# A {==b==}{x}{>>@Al | note<<}', '1'],
  ])('%s, keeps its state', async (_, markdown, done) => {
    const out = await exported(markdown);
    expect(out.done).toBe(done);
    expect(out.text).not.toContain('{x}');
    expect(out.warnings).toEqual([]);
    const once = (await convertDocx(out.docx)).markdown.trim();
    expect(once.match(/\{x\}/g)).toHaveLength(1);
    expect((await exported(once)).done).toBe(done);
    expect(await roundTrip(once)).toBe(once);
  });

  test('come back as written', async () => {
    for (const markdown of ['A {==b==}{x}{>>@Al | note<<} c.', 'A{x}{>>@Al | note<<} c.', 'A {==b==}{x}{>>@Al | note<<}{>>@Bo | reply<<} c.']) {
      expect(await roundTrip(markdown)).toBe(markdown);
    }
  });

  test('a comment resolved in Word gets its {x}, by the first of its thread', async () => {
    const { zip, extended } = await exported('A {==b==}{>>@Al | note<<}{>>@Bo | reply<<} c.');
    const importWith = async (xml: string) => {
      zip.file('word/commentsExtended.xml', xml);
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.trim();
    };
    expect(await importWith(extended.replace('w15:done="0"', 'w15:done="1"'))).toBe('A {==b==}{x}{>>@Al | note<<}{>>@Bo | reply<<} c.');
    expect(await importWith(extended.replace(/w15:done="0"(?=\/><\/w15)/, 'w15:done="1"'))).toBe('A {==b==}{>>@Al | note<<}{>>@Bo | reply<<} c.');
  });

  test('an open comment with no reply writes no thread part, as before', async () => {
    expect((await exported('A {==b==}{>>@Al | note<<} c.')).extended).toBe('');
  });

  test.each([
    'A {==b==}{>>@Al | note<<}{x}{>>@Bo | reply<<} c.',
    'A {#1}b{/1}{#1>>@Al | note<<}{x}{>>@Bo | reply<<} c.',
  ])('before a reply it marks nothing, with a warning: %s', async markdown => {
    const { done, text, warnings } = await exported(markdown);
    expect(done).toBe('00');
    expect(text).toBe('A b c.');
    expect(warnings).toEqual([expect.stringContaining('before a reply')]);
  });

  test('after an image it is no attribute of it', async () => {
    const { done, text } = await exported('![i](missing.png){x}{>>@Al | note<<} c');
    expect(done).toBe('1');
    expect(text).not.toContain('{x}');
  });

  test('before a citation it adds no space', async () => {
    const bib = '@article{k, title={T}, author={Doe, Jane}, year={2020}}';
    for (const text of ['A {x}{>>note<<}[@k] b', '{x}{>>note<<}[@k] b']) {
      const { docx } = await convertMdToDocx('---\ncsl: apa\n---\n\n' + text, { bibtex: bib });
      expect((await convertDocx(docx)).markdown).toContain(text);
    }
  });

  test('text {x} stays text', async () => {
    for (const markdown of ['a {x} b', 'f{x}', 'a \\{x}{>>@Al | note<<} b', 'a {==b{x}==}{>>@Al | note<<}', '{x} {>>@Al | note<<}', 'a{x}{++b++}']) {
      const { text, done } = await exported(markdown);
      expect(text).toContain('{x}');
      expect(done).toBe('');
      expect(await roundTrip(markdown)).toBe(markdown);
    }
  });

  test('a comment on an equation keeps its {x} as LaTeX', async () => {
    const { zip } = await exported('$e^{x}{>>note<<}$');
    expect(await zip.file('word/document.xml')!.async('string')).toContain('<m:t>x</m:t>');
  });

  test('an opener stranded at a line\'s end takes its {x} with it', async () => {
    const { done, text } = await exported('Before.{x}{>>\nnote<<} After.');
    expect(done).toBe('1');
    expect(text).not.toContain('{x}');
  });
});

describe('resolved comments in the preview', () => {
  test.each([
    ['A {==b==}{x}{>>note<<}{>>reply<<} c', '\u2713 Resolved\nnote\nreply'],
    ['A{x}{>>note<<} c', '\u2713 Resolved\nnote'],
    ['A {#1}b{/1}{x}{#1>>note<<}{>>reply<<} c', '\u2713 Resolved\nnote\nreply'],
    ['A {==b==}{>>note<<}{x}{>>reply<<} c', 'note\nreply'],
  ])('%s', (markdown, comment) => {
    const html = renderWithPlugin(markdown);
    expect(html).toContain('data-comment="' + comment + '"');
    expect(html).not.toContain('{x}');
  });

  test('the stylesheet knows a resolved one by its state', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'manuscript-markdown.css'), 'utf8');
    expect(css).toContain('.manuscript-markdown-highlight[data-comment-resolved]');
    expect(renderWithPlugin('{==a==}{x}{>>b<<}')).toContain('data-comment="\u2713 Resolved\nb" data-comment-resolved=""');
    // Not one whose own text says so
    expect(renderWithPlugin('{==a==}{>>\u2713 Resolved\nb<<}')).not.toContain('data-comment-resolved');
  });
});

describe('resolved comments in the editor', () => {
  test('navigation selects the {x} with its comment', () => {
    const source = fs.readFileSync(path.join(__dirname, 'changes.ts'), 'utf8');
    const literal = /const combinedPattern = \/(.*)\/g;/.exec(source)![1];
    const at = (text: string) => navigationMatches(new RegExp(literal, 'g'), text).map(({ start, end }) => text.slice(start, end));
    expect(at('a {==b==}{x}{>>c<<} {x}{#1>>d {>>e<<}<<} {x}')).toEqual(['{==b==}', '{x}{>>c<<}', '{x}{#1>>d {>>e<<}<<}']);
    expect(at('==b=={x}{>>c<<}')).toEqual(['==b==', '{x}{>>c<<}']);
    expect(at('\\{x}{>>c<<}')).toEqual(['{>>c<<}']);
  });

  test('decorations take it for a delimiter, not a color', () => {
    const text = 'a ==b=={x}{>>c<<} ==d{x}{>>e<<}==';
    const { highlights, commentDelimiters } = extractAllDecorationRanges(text, 'yellow');
    expect(highlights.get('yellow')).toEqual([{ start: 2, end: 7 }, { start: 18, end: 33 }]);
    expect(extractHighlightRanges(text, 'yellow')).toEqual(highlights);
    expect(commentDelimiters.map(({ start, end }) => text.slice(start, end))).toEqual(['{x}', '{>>', '<<}', '{x}', '{>>', '<<}']);
  });

  test('hovers leave it out', () => {
    expect(hoverText('a {==b==}{x}{>>c<<} d')).toBe('a b d');
  });

  test('only the {x} right before the comment is a marker', () => {
    expect(resolvedMarkerAt('{x}{x}{>>a<<}', 0)).toBe(false);
    expect(resolvedMarkerAt('{x}{x}{>>a<<}', 3)).toBe(true);
  });
});

describe('Resolve or Reopen Comment', () => {
  test.each([
    ['a pipe table', '| Cost ($) | {==Price==}{>>@Al \\| note<<} ($) |\n| --- | --- |\n| a | b |'],
    ['a grid table', '+----------+--------------------+\n| Cost ($) | {==P==}{>>note<<}  |\n+==========+====================+\n| a        | b ($)              |\n+----------+--------------------+'],
  ])('in %s, between dollar signs', (_, markdown) => {
    const at = markdown.indexOf('{>>');
    expect(toggleResolvedEdits(markdown, [markdown.indexOf('note')])).toEqual([{ start: at, end: at, text: '{x}' }]);
  });

  test('reads a long run of markers, comments and dollar signs in linear time', () => {
    for (const piece of ['{x}', '{x}{>>a<<}', '{x}{>>', '$x ']) {
      const text = piece.repeat(20_000);
      expect(fastestRun(() => { criticSpanStarts(text); toggleResolvedEdits(text, [text.length]); })).toBeLessThan(2000);
    }
  }, 60_000);

  /** The text with the command run at each | of `marked` */
  const toggled = (marked: string): string => {
    const offsets: number[] = [];
    const text = marked.replace(/\|/g, (_, at: number) => { offsets.push(at - offsets.length); return ''; });
    let out = text;
    for (const { start, end, text: replacement } of toggleResolvedEdits(text, offsets).sort((a, b) => b.start - a.start)) {
      out = out.slice(0, start) + replacement + out.slice(end);
    }
    return out;
  };

  test.each([
    ['in a comment', 'a {==b==}{>>no|te<<} c', 'a {==b==}{x}{>>note<<} c'],
    ['in its text', 'a {==b|==}{>>note<<} c', 'a {==b==}{x}{>>note<<} c'],
    ['in a reply after it', 'a {==b==}{>>note<<}{>>re|ply<<} c', 'a {==b==}{x}{>>note<<}{>>reply<<} c'],
    ['in a reply in it', 'a {==b==}{>>note {>>re|ply<<}<<} c', 'a {==b==}{x}{>>note {>>reply<<}<<} c'],
    ['again, to reopen it', 'a {==b==}{x}{>>no|te<<} c', 'a {==b==}{>>note<<} c'],
    ['in its {x}', 'a {==b==}{x|}{>>note<<} c', 'a {==b==}{>>note<<} c'],
    ['in a change it is on', 'a {++b|++}{>>note<<} c', 'a {++b++}{x}{>>note<<} c'],
    ['in the second on no text', 'a{>>b<<}{>>c|<<}', 'a{>>b<<}{x}{>>c<<}'],
    ['in the innermost range', '{#1}a {#2}b|{/2}{/1}\n\n{#1>>c<<}\n{#2>>d<<}', '{#1}a {#2}b{/2}{/1}\n\n{#1>>c<<}\n{x}{#2>>d<<}'],
    ['at two places in one', 'a {==b|==}{>>no|te<<}', 'a {==b==}{x}{>>note<<}'],
    ['at two comments', '{==a|==}{>>b<<} {==c|==}{x}{>>d<<}', '{==a==}{x}{>>b<<} {==c==}{>>d<<}'],
    ['in a note, with CRLF', 'a[^1]\r\n\r\n[^1]: b {==c|==}{>>d<<}\r\n', 'a[^1]\r\n\r\n[^1]: b {==c==}{x}{>>d<<}\r\n'],
    ['in no comment', 'a| {==b==}{>>note<<}', 'a {==b==}{>>note<<}'],
    ['after a text {x}', 'a{x}{x}{>>no|te<<}', 'a\\{x}{>>note<<}'],
    ['in an equation, with an exponent', '$e^{x}{>>no|te<<}$', '$e^{x}{>>note<<}$'],
    ['in an equation', '$y{>>no|te<<}$', '$y{>>note<<}$'],
    ['in a display equation', '$$\ne^{x}{>>no|te<<}\n$$', '$$\ne^{x}{>>note<<}\n$$'],
    ['in an environment', '\\begin{equation}\ne^{x}{>>no|te<<}\n\\end{equation}', '\\begin{equation}\ne^{x}{>>note<<}\n\\end{equation}'],
    ['after an equation', '$a$ {==b|==}{>>note<<} $c$', '$a$ {==b==}{x}{>>note<<} $c$'],
    ['between comments with dollar signs', 'a{>>$x<<} {==b|==}{>>y$<<}', 'a{>>$x<<} {==b==}{x}{>>y$<<}'],
    ['between dollar signs in two paragraphs', 'a $x\n\n{==b|==}{>>c<<} y$', 'a $x\n\n{==b==}{x}{>>c<<} y$'],
    ['in a list, between dollar signs', '- Cost ($)\n- {==Price==}{>>no|te<<} ($)', '- Cost ($)\n- {==Price==}{x}{>>note<<} ($)'],
    ['under a heading, between dollar signs', '# Cost ($)\n{==Price==}{>>no|te<<} ($)', '# Cost ($)\n{==Price==}{x}{>>note<<} ($)'],
    ['on text with a dollar sign', '{==US $ amounts==}{>>no|te<<} (in $)', '{==US $ amounts==}{x}{>>note<<} (in $)'],
    ['after a link with a dollar sign', '[a](http://e/$x) {>>no|te<<} y$', '[a](http://e/$x) {x}{>>note<<} y$'],
    ['in an indented HTML comment', '  <!-- a{>>no|te<<} -->', '  <!-- a{>>note<<} -->'],
    ['in an HTML comment in text', 'a <!-- a{>>no|te<<} -->', 'a <!-- a{>>note<<} -->'],
    ['with no text of its own', 'a{>>|<<}', 'a{x}{>><<}'],
    ['in a change', '{++a {==b|==}{>>note<<}++}', '{++a {==b==}{x}{>>note<<}++}'],
    ['whose opener ends its line', 'Before.{>>\nno|te<<}', 'Before.{x}{>>\nnote<<}'],
    ['in an HTML comment', '<!-- a{>>no|te<<} -->', '<!-- a{>>note<<} -->'],
    ['in an HTML table, which holds it as text', '<table><tr><td>{==b==}{>>no|te<<}</td></tr></table>', '<table><tr><td>{==b==}{>>note<<}</td></tr></table>'],
    ['in a range an HTML comment hides', '<!-- {#1}wo|rd{/1} -->\n\n{#1}real{/1}\n\n{#1>>note<<}', '<!-- {#1}word{/1} -->\n\n{#1}real{/1}\n\n{#1>>note<<}'],
    ['in one in text', 'a <!-- {#1}wo|rd{/1} --> {#1}real{/1}{#1>>note<<}', 'a <!-- {#1}word{/1} --> {#1}real{/1}{#1>>note<<}'],
    ['on a range whose ID a hidden body has', '<!-- {#1>>old<<} -->\n\n{#1}wo|rd{/1}\n\n{#1>>real<<}', '<!-- {#1>>old<<} -->\n\n{#1}word{/1}\n\n{x}{#1>>real<<}'],
    ['over a blank line', '{==a|==}{>>one\n\ntwo<<}{>>b<<}', '{==a==}{x}{>>one\n\ntwo<<}{>>b<<}'],
    ['in a table\'s caption, which export writes as text', '$C\n\n: Rates{>>no|te<<} {#tbl-a}', '$C\n\n: Rates{>>note<<} {#tbl-a}'],
    ['in a range with no end', '{#a}wo|rd\n\n{#a>>note<<}', '{#a}word\n\n{x}{#a>>note<<}'],
    ['past a range with no end', '{#a}word\n\nmo|re\n\n{#a>>note<<}', '{#a}word\n\nmore\n\n{#a>>note<<}'],
    ['in code', '`{==b==}{>>no|te<<}`', '`{==b==}{>>note<<}`'],
  ])('%s', (_, before, after) => {
    const table = '<table><tr><td>a</td></tr></table>';
    expect(toggled(before.replace('$C', table))).toBe(after.replace('$C', table));
  });
});
