import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import fc from 'fast-check';
import { deLazifyBlockquotesWithLines } from './block-preprocess';
import { convertMdToDocx, parseMd, type MdRun } from './md-to-docx';
import { createMarkdownItWithPlugin } from './test-helpers';
import { scanValues } from './lsp/crossref-language';

const BREAK = '{{< pagebreak >}}';
const PAGE = '<w:r><w:br w:type="page"/></w:r>';

async function bodyOf(markdown: string): Promise<{ xml: string; warnings: string[]; docx: Uint8Array }> {
  const { docx, warnings } = await convertMdToDocx(markdown);
  return { docx, warnings, xml: await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string') };
}
const pageBreaks = (xml: string) => xml.match(/<w:br w:type="page"\/>/g)?.length ?? 0;
const shown = (xml: string) => xml.replace(/<[^>]+>/g, '');

/** What import writes for a Word document of `paragraphs`, each its w:p's XML */
async function imported(...paragraphs: string[]): Promise<string> {
  const { docx } = await bodyOf('X\n');
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const first = xml.indexOf('<w:p ');
  zip.file('word/document.xml', xml.slice(0, first) + paragraphs.join('') + xml.slice(xml.indexOf('</w:p>', first) + 6));
  return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.trimEnd();
}
const text = (value: string) => '<w:p><w:r><w:t xml:space="preserve">' + value + '</w:t></w:r></w:p>';

describe('a page break', () => {
  test('is Word\'s, in a paragraph of its own', async () => {
    const { xml, warnings } = await bodyOf('One.\n\n' + BREAK + '\n\nTwo.\n');
    expect(xml).toMatch(/<w:p\b[^>]*><w:r><w:br w:type="page"\/><\/w:r><\/w:p>/);
    expect(shown(xml)).not.toContain('pagebreak');
    expect(warnings).toEqual([]);
  });

  test('shows in the preview as a line with its name', () => {
    const html = createMarkdownItWithPlugin().render('One.\n\n{{<pagebreak>}}\n\nTwo.');
    expect(html).toContain('<span class="manuscript-markdown-page-break">Page break</span>');
    expect(html).not.toContain('pagebreak');
  });

  test.each([
    ['between paragraphs', 'One.\n\n' + BREAK + '\n\nTwo.'],
    ['first and last', BREAK + '\n\nOne.\n\n' + BREAK],
    ['two in a row', 'One.\n\n' + BREAK + '\n\n' + BREAK + '\n\nTwo.'],
    ['after a heading and before one', '# A\n\n' + BREAK + '\n\n# B'],
    ['between a list\'s items', '1. a\n\n' + BREAK + '\n\n2. b'],
    ['between quotes', '> a\n\n' + BREAK + '\n\n> b'],
    ['after a table and its caption, and after code', '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n: Cap {#tbl-x}\n\n' + BREAK + '\n\n```\ncode\n```\n\n' + BREAK + '\n\nEnd.'],
    ['in a style block', '---\nstyles:\n  Box:\n    font: Arial\n---\n\n<!-- style: Box -->\n\nA.\n\n' + BREAK + '\n\nB.\n\n<!-- /style -->\n\nC.'],
    ['before a section', 'One.\n\n' + BREAK + '\n\n<!-- landscape -->\n\nWide.\n\n<!-- /landscape -->\n\nTwo.'],
    ['before a paragraph with an indent of its own', BREAK + '\n\n<!-- no-indent -->\nTwo.'],
    ['before a hidden comment', 'One.\n\n' + BREAK + '<!-- c -->\n\nTwo.'],
    ['inserted', 'One.\n\n{++' + BREAK + '++}{>>Ann (2026-01-01T00:00:00Z)<<}\n\nTwo.'],
    ['deleted', 'One.\n\n{--' + BREAK + '--}{>>Ann (2026-01-01T00:00:00Z)<<}\n\nTwo.'],
    ['inserted with its paragraph', 'One.\n\n{++' + BREAK + '\n\n++}Two.'],
    ['deleted with the paragraph before it', '{--One.\n\n' + BREAK + '--}\n\nTwo.'],
    ['commented on', 'One.\n\n{==' + BREAK + '==}{>>why<<}\n\nTwo.'],
  ])('%s comes back from Word, and the preview reads each', async (_name, markdown) => {
    const { docx, xml, warnings } = await bodyOf(markdown);
    expect(warnings).toEqual([]);
    expect(pageBreaks(xml)).toBe(markdown.split(BREAK).length - 1);
    expect((await convertDocx(docx)).markdown.trimEnd()).toBe(markdown);
    expect(createMarkdownItWithPlugin().render(markdown).match(/manuscript-markdown-page-break/g)).toHaveLength(pageBreaks(xml));
    expect(scanValues(markdown)).toEqual([]);
  });

  test.each([
    ['among text', 'One ' + BREAK + ' two.'],
    ['on a line of a paragraph', 'One.\n' + BREAK + '\ntwo.'],
    ['two on a line', BREAK + ' ' + BREAK],
    ['in a list item', '- a\n\n  ' + BREAK + '\n\n  b'],
    ['in a quote', '> ' + BREAK],
    ['in a heading', '# ' + BREAK],
    ['in a table', '| a |\n| --- |\n| ' + BREAK + ' |'],
    ['in a note', 'a[^1]\n\n[^1]: b\n\n    ' + BREAK],
    ['beside a no-break space', BREAK + '&nbsp;'],
    ['beside a <br>', BREAK + '<br>'],
    ['beside a ** that closes nothing', '{--**' + BREAK + '\n**--}'],
    ['in place of text', '{~~' + BREAK + '~>text~~}'],
    ['in place of a comment', '{~~' + BREAK + '~>{#1>>c<<}~~}'],
    ['on a line of a heading in a change', '# {++A\n' + BREAK + '++}'],
  ])('is text %s, with a warning in Word export, the preview and the editor', async (_name, markdown) => {
    const { xml, warnings } = await bodyOf(markdown);
    expect(pageBreaks(xml)).toBe(0);
    expect(warnings.filter(warning => warning.startsWith(BREAK + ': It\'s a page break only on a line of its own'))).toHaveLength(1);
    const html = createMarkdownItWithPlugin().render(markdown);
    expect(html).not.toContain('manuscript-markdown-page-break');
    expect(html).toContain('<span class="mm-missing-value" title="It\'s a page break only');
    expect(scanValues(markdown)[0].problem).toContain('page break only');
  });

  test.each([
    '{--\n' + BREAK + '\n\n--}', '{++\n' + BREAK + '\n++}', '{--One.\n\n' + BREAK + '\n--}', '{==' + BREAK + '\n\n==}{>>why<<}',
    '{++**' + BREAK + '**\n++}', '{--\n*' + BREAK + '*\n--}', '{==~~' + BREAK + '~~\n==}{>>why<<}', 'One.\n\n{--  \n' + BREAK + '\n--}', '{++' + BREAK + '  \n++}', '**' + BREAK + '**\\\n<b></b>',
    ...['{--\n' + BREAK + '\n--}', '{>>c<<}\n' + BREAK].map(body => '---\nbreaks: true\n---\n\n' + body),
  ])('is one with a line end beside it, as in %j, in the preview too', async markdown => {
    const { xml, warnings, docx } = await bodyOf(markdown);
    expect(pageBreaks(xml)).toBe(1);
    expect(warnings).toEqual([]);
    expect(createMarkdownItWithPlugin().render(markdown).match(/manuscript-markdown-page-break/g)).toHaveLength(1);
    expect(pageBreaks((await bodyOf((await convertDocx(docx)).markdown)).xml)).toBe(1);
  });

  test('in a change has no line end after it in Word, which would start the next page with an empty line', async () => {
    for (const lineEnd of ['\n', '  \n', '\n\n', '\\\n']) for (const change of ['{++' + BREAK + lineEnd + '++}', BREAK + '{++' + lineEnd + '++}', '{--' + lineEnd + '--}' + BREAK, '{==' + lineEnd + '==}{>>why<<}' + BREAK]) {
      const { xml, docx } = await bodyOf(change);
      expect(pageBreaks(xml)).toBe(1);
      const paragraph = xml.slice(xml.lastIndexOf('<w:p>', xml.indexOf('w:type="page"')), xml.indexOf('</w:p>', xml.indexOf('w:type="page"')));
      expect(paragraph.replace(/<w:t(?: [^>]*)?><\/w:t>|<w:delText(?: [^>]*)?><\/w:delText>/g, '')).not.toMatch(/<w:t[ >]|<w:delText|<w:br\/>/);
      expect((await convertDocx(docx)).markdown).toMatch(/(?<!\\)\{\{< pagebreak >\}\}/);
    }
  });

  test('is text in code and after a backslash, with no warning', async () => {
    for (const markdown of ['`' + BREAK + '`', '```\n' + BREAK + '\n```', '\\' + BREAK]) {
      const { docx, xml, warnings } = await bodyOf(markdown);
      expect(shown(xml)).toContain('{{&lt; pagebreak &gt;}}');
      expect(warnings).toEqual([]);
      expect((await convertDocx(docx)).markdown.trimEnd()).toBe(markdown);
      expect(createMarkdownItWithPlugin().render(markdown)).not.toContain('manuscript-markdown-page-break');
    }
  });
});

describe('the preview and export find the same page breaks', () => {
  const PIECES = [
    BREAK, BREAK, BREAK, '\n\n', '\n\n', '\n', ' ', 'a', '{++', '++}', '{--', '--}', '{==', '==}', '==', '{>>c<<}', '{>>', '<<}',
    '  \n', '\\\n', '<br>', '{~~', '~>', '~~}', '{#1}', '{/1}', '{#1>>c<<}', '<!-- c -->', '**', '> ', '- ', '# ', '\\', '`', '<b>', '</b>', '[', '](u)', '&nbsp;', '&#32;',
  ];
  const countRuns = (runs: MdRun[] = []): number => runs.reduce((sum, run) => sum + (run.value?.pageBreak && !run.value.problem ? 1 : 0)
    + countRuns(run.innerRuns) + countRuns(run.oldRuns) + countRuns(run.newRuns), 0);
  test('in any text', () => {
    const md = createMarkdownItWithPlugin();
    fc.assert(fc.property(fc.array(fc.constantFrom(...PIECES), { maxLength: 9 }), fc.boolean(), (pieces, breaks) => {
      const markdown = deLazifyBlockquotesWithLines(pieces.join('')).output;
      // Not a substitution over a blank line, which each splits into
      // paragraphs in its own way where a side has no text
      fc.pre(!/\{~~(?:(?!~~\})[\s\S])*\n[ \t]*\n/.test(markdown));
      // Nor a change or highlight over one in a heading, which only the
      // preview splits
      fc.pre(!/# .*\{(?:==|\+\+|--)[\s\S]*?\n[ \t]*\n/.test(markdown));
      const exported = parseMd(markdown, undefined, breaks).reduce((sum, token) => sum + countRuns(token.runs), 0);
      expect(md.render(markdown).split('manuscript-markdown-page-break').length - 1).toBe(exported);
    }), { numRuns: 5000 });
  }, 60_000);
});

describe('a page break someone made in Word', () => {
  test.each([
    ['in a paragraph of its own', '<w:p>' + PAGE + '</w:p>'],
    ['with its page\'s end, a bookmark and a space', '<w:p><w:bookmarkStart w:id="9" w:name="b"/><w:r><w:lastRenderedPageBreak/><w:br w:type="page"/><w:t xml:space="preserve"> </w:t></w:r><w:bookmarkEnd w:id="9"/></w:p>'],
    ['in bold', '<w:p><w:r><w:rPr><w:b/></w:rPr><w:br w:type="page"/></w:r></w:p>'],
    ['in an indented paragraph', '<w:p><w:pPr><w:ind w:left="720"/></w:pPr>' + PAGE + '</w:p>'],
  ])('%s is its shortcode', async (_name, paragraph) => {
    expect(await imported(text('One.'), paragraph, text('Two.'))).toBe('One.\n\n' + BREAK + '\n\nTwo.');
  });

  test('inserted with tracked changes is an insertion', async () => {
    const credit = 'w:id="90" w:author="Ann" w:date="2026-01-01T00:00:00Z"';
    expect(await imported(text('One.'), '<w:p><w:ins ' + credit + '>' + PAGE + '</w:ins></w:p>', text('Two.')))
      .toBe('One.\n\n{++' + BREAK + '++}\n\nTwo.');
  });

  test('deleted and inserted is one untracked, as there\'s one however the changes are taken', async () => {
    const credit = 'w:author="Ann" w:date="2026-01-01T00:00:00Z"';
    expect(await imported(text('One.'), '<w:p><w:del w:id="90" ' + credit + '>' + PAGE + '</w:del><w:ins w:id="91" ' + credit + '>' + PAGE + '</w:ins></w:p>', text('Two.')))
      .toBe('One.\n\n' + BREAK + '\n\nTwo.');
  });

  test('in a style block in a list item, or with a hidden image, is nothing, as it isn\'t alone at the top level', async () => {
    const { docx, xml } = await bodyOf('---\nstyles:\n  Box:\n    font: Arial\n---\n\n1. a\n\n   <!-- style: Box -->\n\n   b\n\n   c\n\n   <!-- /style -->\n\n2. d\n');
    const zip = await JSZip.loadAsync(docx);
    zip.file('word/document.xml', xml.replace('<w:r><w:t>b</w:t></w:r>', PAGE));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).not.toContain('pagebreak');
    expect(markdown).toContain('   c');
    const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>\u200B![a](a.png)\u200B</w:t></w:r>';
    expect(await imported(text('One.'), '<w:p>' + PAGE + hidden + '</w:p>', text('Two.'))).toBe('One.\n\n![a](a.png)\n\nTwo.');
  });

  test('beside text goes as it did before, a line break between words or nothing at their edge', async () => {
    expect(await imported('<w:p><w:r><w:t>a</w:t><w:br w:type="page"/><w:t>b</w:t></w:r></w:p>')).toBe('a\\\nb');
    expect(await imported('<w:p>' + PAGE + '<w:r><w:t>a</w:t></w:r></w:p>')).toBe('a');
  });

  test('is nothing in a heading or a list item, or as a column\'s', async () => {
    expect(await imported(text('One.'), '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + PAGE + '</w:p>', text('Two.'))).not.toContain('pagebreak');
    expect(await imported(text('One.'), '<w:p><w:r><w:br w:type="column"/></w:r></w:p>', text('Two.'))).toBe('One.\n\nTwo.');
  });

  test('typed as the shortcode is text', async () => {
    expect(await imported(text('{{&lt; pagebreak &gt;}}'))).toBe('\\' + BREAK);
  });
});
