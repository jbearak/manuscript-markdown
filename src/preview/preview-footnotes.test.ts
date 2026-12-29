import JSZip from 'jszip';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../../test/paper';
import { describe, expect, test } from 'bun:test';
import { createMarkdownItWithPlugin } from '../test-helpers';
import type { PreviewMarkup } from './manuscript-markdown-plugin';

function render(markdown: string, markup?: PreviewMarkup): string {
  const md = createMarkdownItWithPlugin('github');
  if (markup) md.manuscriptPreviewMarkup = markup;
  return md.render(markdown).replace(/<style>[\s\S]*?<\/style>\n/g, '');
}

/** The notes the preview lists, as [number, label] */
function listed(html: string): Array<[string, string]> {
  return [...html.matchAll(/<div class="manuscript-markdown-footnote" id="mm-fn-([^"]+)"><a [^>]*>([^<]+)<\/a>/g)].map(m => [m[2], m[1]]);
}

describe('notes in the preview', () => {
  test('a definition quoted in a comment stays in the comment through a Word edit', async () => {
    const example = 'Please consider\n[^a]: Alternate text\nThanks';
    const markdown = 'Study[^a]\n\n[^a]: Original text\n\n{>>' + example + '<<}';
    const html = render(markdown);
    expect(html).toContain('data-comment="' + example + '"');
    expect(html).toContain('<p>Original text</p>');
    const { docx } = await convertMdToDocx(markdown);
    const zip = await JSZip.loadAsync(docx);
    const notes = await zip.file('word/footnotes.xml')!.async('string');
    expect(notes).toContain('Original text');
    expect(notes).not.toContain('Alternate text');
    zip.file('word/footnotes.xml', notes.replace('Original text', 'Revised text'));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).toContain('{>>' + example + '<<}');
    expect(back.markdown).toContain('[^a]: Revised text');
    expect(render(back.markdown)).toContain('<p>Revised text</p>');
  });

  test.each(['https://doi.org/x.[^1]', 'https://doi.org/x[^1] b', 'https://doi.org/a_(b),[^1]', '(https://doi.org/x).[^1]'])('come after a web address, in Word too: %s', async text => {
    const markdown = 'See ' + text + '\n\n[^1]: Note.\n', html = render(markdown);
    expect(listed(html)).toEqual([['1', '1']]);
    const href = /https:\/\/doi\.org\/(?:a_\(b\)|x)/.exec(text)![0];
    expect(html).toContain('<a href="' + href + '">');
    const { docx, warnings } = await convertMdToDocx(markdown);
    expect(warnings).toEqual([]);
    const zip = await JSZip.loadAsync(docx);
    expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('Target="' + href + '"');
    expect(await zip.file('word/document.xml')!.async('string')).toContain('<w:footnoteReference ');
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test('keeps reference links local to each note through a Word edit', async () => {
    const markdown = [
      '[Body][local] and [Global][site]. A[^a] B[^b].',
      '[site]: https://body.net',
      '[^a]: [Alpha][site] [First][local] ![pic][local]',
      '    [site]: https://alpha.net\n    [local]: https://one.net',
      '[^b]: [Beta][site] [Second][local]',
      '    [local]: https://two.net',
    ].join('\n\n');
    const html = render(markdown.replaceAll('\n', '\r\n'));
    expect(html).toContain('[Body][local] and <a href="https://body.net">Global</a>');
    expect(html).toContain('<a href="https://alpha.net">Alpha</a> <a href="https://one.net">First</a>');
    expect(html).toContain('<img src="https://one.net" alt="pic">');
    expect(html).toContain('<a href="https://body.net">Beta</a> <a href="https://two.net">Second</a>');

    const { docx } = await convertMdToDocx(markdown.replace(' ![pic][local]', ''));
    const zip = await JSZip.loadAsync(docx);
    const notes = await zip.file('word/footnotes.xml')!.async('string');
    zip.file('word/footnotes.xml', notes.replace('Second', 'Revised'));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).toContain('[Alpha](https://alpha.net) [First](https://one.net)');
    expect(back.markdown).toContain('[Beta](https://body.net) [Revised](https://two.net)');
  });

  test('formats bracketed numbers only where the table’s own note or the body defines no link', () => {
    const markdown = [
      '---\ntable-digits: 1\n---',
      'See A[^a] and B[^b].',
      '| A | B |\n|---|---|\n| [12] | [34] |',
      '[34]: https://global.net',
      '[^a]: Data',
      '    | A | B |\n    |---|---|\n    | [12] | [34] |',
      '    [12]: https://local.net',
      '[^b]: More',
      '    | A | B |\n    |---|---|\n    | [12] | [34] |',
    ].join('\n\n');
    const html = render(markdown);
    expect(html.match(/<td>\[12\.0\]<\/td>/g)).toHaveLength(2);
    expect(html.match(/href="https:\/\/local.net">12/g)).toHaveLength(1);
    expect(html.match(/href="https:\/\/global.net">34/g)).toHaveLength(3);
  });

  test('keeps the text after Unicode separators in a note', () => {
    const note = 'First\u2028second\u2029third.';
    expect(render('Text[^n].\n\n[^n]: ' + note)).toContain('<p>' + note + '</p>');
  });

  test('a reference is a link to its note, listed at the end, and back', () => {
    const html = render('Text[^1].\n\n[^1]: The *note*.\n');
    expect(html).toContain('<p>Text<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-1-1" data-footnote="mm-fn-1"><a href="#mm-fn-1">1</a></sup>.</p>');
    expect(html).toContain('<a class="manuscript-markdown-footnote-backref" href="#mm-fnref-1-1" data-references="mm-fnref-1-1"');
    expect(html).toContain('<p>The <em>note</em>.</p>');
    expect(html).not.toContain('[^1]');
  });

  test('notes are numbered by their first references, as Word numbers them', () => {
    const html = render('A[^z] b[^a] c[^z].\n\n[^a]: Alpha.\n[^z]: Zed.\n');
    expect(listed(html)).toEqual([['1', 'z'], ['2', 'a']]);
    expect(html).toContain('id="mm-fnref-z-2" data-footnote="mm-fn-z"><a href="#mm-fn-z">1</a>');
  });

  test('numbers HTML cell references with those around the table, in Word and the preview', async () => {
    const md = 'Before[^z].\n\n<table><tr><th colspan="2">Group[^b]</th></tr>\n'
      + '<tr><td><p>a<b>[^c]</b></p></td><td><a href="u">b[^b]</a></td></tr></table>\n\nAfter[^a].\n\n'
      + '[^a]: Last.\n[^b]: Header.\n[^c]: Cell.\n[^z]: First.';
    const html = render(md);
    expect(listed(html)).toEqual([['1', 'z'], ['2', 'b'], ['3', 'c'], ['4', 'a']]);
    expect(html).toContain('href="#mm-fn-b">2</a></sup></th>');
    expect(html).toContain('href="#mm-fn-c">3</a></sup></b>');
    expect(html).toContain('id="mm-fnref-b-2" data-footnote="mm-fn-b">2</sup></a>');
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    const zip = await JSZip.loadAsync(docx);
    const body = await zip.file('word/document.xml')!.async('string');
    expect([...body.matchAll(/<w:footnoteReference w:id="(\d+)"/g)].map(m => m[1])).toEqual(['1', '2', '3', '4']);
    const notes = await zip.file('word/footnotes.xml')!.async('string');
    expect(notes).toMatch(/<w:footnote w:id="2">[^]*?Header\.[^]*?<w:footnote w:id="3">[^]*?Cell\./);
  });

  test('only unescaped notes in HTML cell text are live, even after Word import', async () => {
    const literal = '<code>[^x]</code><pre>[^x]</pre><!-- [^x] -->\\[^x] &#91;^x] [^x&#93;';
    const md = '<table><tr><td colspan="2" title="> [^x]">' + literal + ' live[^x]</td></tr></table>\n\n[^x]: Real.';
    const html = render(md);
    expect(html).toContain(literal + ' live<sup');
    expect(html).toContain('title="> [^x]"');
    expect(html).toContain('data-references="mm-fnref-x-1"');
    const { docx } = await convertMdToDocx(md);
    const zip = await JSZip.loadAsync(docx);
    const body = await zip.file('word/document.xml')!.async('string');
    expect(body).toContain('<w:footnoteReference w:id="1"/>');
    expect(body).not.toContain('NOTEREF');
    const back = render((await convertDocx(docx)).markdown);
    expect(back).toContain('live<sup');
    expect(back).toContain('data-references="mm-fnref-x-1"');
  });

  test('numbers endnotes across a cell and a table in a note, keeping a backslash before a real note', async () => {
    const md = '---\nnotes: endnotes\n---\n\n<table><tr><td>&#92;[^a]</td></tr></table>\n\nAfter[^b].\n\n'
      + '[^a]: <table><tr><td>Nested[^c]</td></tr></table>\n[^b]: Two.\n[^c]: Three.';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    for (const source of [md, (await convertDocx(docx)).markdown]) {
      const html = render(source);
      expect(html).toContain('&#92;<sup');
      expect(listed(html)).toEqual([['i', 'a'], ['ii', 'b'], ['iii', 'c']]);
    }
  });

  test('a note with several references lists each to go back to', () => {
    const html = render('A[^n] b[^n] c[^n].\n\n[^n]: Note.\n');
    expect(html).toContain('href="#mm-fnref-n-1" data-references="mm-fnref-n-1 mm-fnref-n-2 mm-fnref-n-3" title="Back to one of its 3 references"');
  });

  test('a line the document starts with the note line mark is no note', () => {
    // As one, it took what followed it out of the preview, with or without notes
    for (const notes of ['', '\n\n[^a]: Note.']) {
      const html = render('First' + (notes ? '[^a]' : '') + '.\n\n\uE0F1sample\n\nClosing.' + notes + '\n');
      expect(html).toContain('<p>\uFFFDsample</p>');
      expect(html).toContain('<p>Closing.</p>');
    }
    // A mark that can't start a note's line stays as written
    expect(render('```\n\uE0F1!\n```\n\nA\u2028\uE0F1b\n')).toContain('\uE0F1!');
    expect(render('A\u2028\uE0F1b\n')).toContain('A\u2028\uE0F1b');
    // Nor one a note's definition starts, or a line it indents
    const html = render('First[^a].\n\n[^a]: \uE0F1x\n\n    \uE0F1y\n\n    Rest of note.\n');
    expect(html).toContain('<p>Rest of note.</p>');
  });

  test('a definition is not a link definition', () => {
    // markdown-it read [^b]: Bee. as a link definition, and [^b] as its link
    const html = render('A[^b].\n\n[^b]: Bee.\n');
    expect(html).not.toContain('href="Bee."');
    expect(html).toContain('<p>Bee.</p>');
  });

  test('a note ends with a ↩ back, outside its text', () => {
    const html = render('A[^1] b[^1].\n\n[^1]: Note.\n');
    expect(html).toContain('<p>Note.</p>\n</div><a class="manuscript-markdown-footnote-backref manuscript-markdown-footnote-backref-arrow" href="#mm-fnref-1-1" data-references="mm-fnref-1-1 mm-fnref-1-2"');
  });

  test('an unclosed fence after the definitions doesn\'t take the notes in', () => {
    const html = render('A[^1].\n\n[^1]: The note.\n\n```\nopen\n');
    expect(html).toContain('<a href="#mm-fn-1">1</a>');
    expect(html).toContain('<p>The note.</p>');
    expect(html).not.toContain('\uE0F1');
  });

  test('a reference in an image\'s alt text stays as written, as export writes it', () => {
    expect(render('![See[^a]](a.png)\n\n[^a]: Note.\n')).toContain('alt="See[^a]"');
  });

  test('a note goes on over indented paragraphs', () => {
    const html = render('A[^1].\n\n[^1]: One.\n\n    Two.\n\nAfter.\n');
    expect(html).toMatch(/<p>One\.<\/p>\n<p>Two\.<\/p>\n<\/div><a class="manuscript-markdown-footnote-backref manuscript-markdown-footnote-backref-arrow"/);
    expect(html.indexOf('<p>After.</p>')).toBeLessThan(html.indexOf('manuscript-markdown-footnotes'));
  });

  test('a reference with no definition is marked missing, and a note with no reference is not listed', () => {
    const html = render('A[^gone].\n\n[^spare]: Spare.\n');
    expect(html).toContain('<span class="mm-missing-value" title="No note is defined as [^gone]">[^gone]</span>');
    expect(html).not.toContain('Spare.');
    expect(html).not.toContain('manuscript-markdown-footnotes');
  });

  test('a note\'s references to notes are numbered after the body\'s', () => {
    const html = render('A[^1].\n\n[^1]: See[^2].\n[^2]: Inner.\n');
    expect(listed(html)).toEqual([['1', '1'], ['2', '2']]);
  });

  test('notes that refer to each other are each listed once', () => {
    const html = render('A[^1].\n\n[^1]: See[^2].\n[^2]: See[^1].\n');
    expect(listed(html)).toEqual([['1', '1'], ['2', '2']]);
  });

  test('endnotes are numbered in lowercase roman numerals, as Word numbers them', () => {
    const html = render('---\nnotes: endnotes\n---\n\nA[^a] b[^b].\n\n[^a]: One.\n[^b]: Two.\n');
    expect(listed(html)).toEqual([['i', 'a'], ['ii', 'b']]);
  });

  test('a reference in a link\'s text holds no link of its own', () => {
    const html = render('[see[^1] this](https://example.com)\n\n[^1]: Note.\n');
    expect(html).toContain('<a href="https://example.com">see<sup class="manuscript-markdown-footnote-ref" id="mm-fnref-1-1" data-footnote="mm-fn-1">1</sup> this</a>');
  });

  test('a definition in fenced code stays code', () => {
    const html = render('A[^1].\n\n```\n[^1]: code\n```\n');
    expect(html).toContain('<code>[^1]: code\n</code>');
    expect(html).toContain('[^1]</span>');
  });

  test('a markup view numbers the references it shows', () => {
    const markdown = 'A{++[^new]++} b{--[^old]--}.\n\n[^new]: New.\n[^old]: Old.\n';
    expect(listed(render(markdown, 'all'))).toEqual([['1', 'new'], ['2', 'old']]);
    expect(listed(render(markdown, 'simple'))).toEqual([['1', 'new']]);
    expect(listed(render(markdown, 'none'))).toEqual([['1', 'new']]);
    expect(listed(render(markdown, 'original'))).toEqual([['1', 'old']]);
  });

  test('an unclosed CriticMarkup opener in the body reaches no note', () => {
    const html = render('A[^n] {++open.\n\n[^n]: Note ++}.\n');
    expect(html).toContain('<a href="#mm-fn-n">1</a>');
    expect(html).toContain('Note ++}.');
  });

  test('a tracked change in a note shows as one', () => {
    const html = render('A[^1].\n\n[^1]: Note {++added++}.\n');
    expect(html).toContain('<p>Note <ins class="manuscript-markdown-addition">added</ins>.</p>');
  });

  test('a note\'s blocks keep the lines they have in the source', () => {
    const md = createMarkdownItWithPlugin('github');
    const markdown = '---\ntitle: x\n---\n\nOne[^a].\n\n[^a]: Note\n    goes on\n\n    Second.\n\nTwo.\n';
    const lines = md.parse(markdown, {}).filter(token => token.type === 'paragraph_open').map(token => token.map![0]);
    // One, Two, then the note's paragraphs, on the source's lines 6 and 9
    expect(lines).toEqual([4, 11, 6, 9]);
  });
});

test('a fence in the body or one note leaves a grid in another note as a table, as Word does', async () => {
  const grid = '[^b]: +-----+\n    | abc |\n    +-----+';
  for (const markdown of [
    'See B[^b].\n\n' + grid + '\n\n```\nexample',
    'See A[^a] and B[^b].\n\n[^a]: ```\n    example\n\n' + grid,
  ]) {
    const { docx } = await convertMdToDocx(markdown);
    const notes = await (await JSZip.loadAsync(docx)).file('word/footnotes.xml')!.async('string');
    expect(notes).toMatch(/<w:tbl>[\s\S]*?>abc<\/w:t>[\s\S]*?<\/w:tbl>/);
    const html = render(markdown);
    expect(html).toContain('<code>example');
    expect(html).toContain('<td>abc</td>');
  }
});
