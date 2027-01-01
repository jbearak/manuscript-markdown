import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { posix } from 'path';
import { convertDocx } from './converter';
import { findEmbedPathRanges, findEmbedSheetRanges } from './embed-link-provider';
import { documentEmbeds, preprocessEmbedsTracked, withEmbedPath, type EmbedResolver } from './embed-preprocess';
import { scanValues } from './lsp/crossref-language';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';
import { createMarkdownItWithPlugin } from './test-helpers';

const documentPath = '/paper/paper.md';
const FILES: Record<string, string> = {
  'intro.md': '# Introduction\n\nHello.\n',
  'chapter.qmd': '---\ntitle: Own\nformat: html\n---\n\nFrom R.\n\n```{r}\nplot(1)\n```\n',
  'parts/a.md': 'Part A.\n\n{{< include b.md >}}\n',
  'parts/b.md': 'Part B.\n',
  'visits.csv': 'Garden,Visits\nNorth,18\n',
  'my data/odd.csv': 'A\n1\n',
};
const embedResolver: EmbedResolver = {
  resolveRelative: (base, file) => posix.resolve(posix.dirname(base), file),
  readFile: path => {
    const source = FILES[posix.relative('/paper', path)];
    return source === undefined ? null : new TextEncoder().encode(source);
  },
};
const preview = (markdown: string) => {
  const md = createMarkdownItWithPlugin();
  md.manuscriptEmbedResolver = embedResolver;
  return md.render(markdown, { currentDocument: documentPath });
};
const exported = (markdown: string) => convertMdToDocx(markdown, { documentPath, embedResolver });
/** `markdown` with each include shortcode as the comment that does the same */
const asComments = (markdown: string) => markdown.replace(/\{\{< include (.*?) >\}\}/g, '<!-- include: $1 -->');
const bodyXml = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))
  // The sections' marks and the revision's ID are new each time
  .replace(/(?<=_Md(?:Sec|End))\d+/g, '').replace(/w:rsid\w+="\w+"/g, '');

describe('Quarto\'s include shortcode', () => {
  test.each([
    ['a section', 'One.\n\n{{< include intro.md >}}\n\nTwo.\n'],
    ['a table', 'One.\n\n{{< include visits.csv >}}\n\nTwo.\n'],
    ['a table with options and a quoted path', '{{< include "my data/odd.csv" headers=0 >}}\n'],
    ['a section that includes another, from its own folder', '{{< include parts/a.md >}}\n'],
    ['two sections and a table', '{{< include intro.md >}}\n\n{{< include visits.csv >}}\n\n{{< include parts/b.md >}}\n'],
    ['a section in a note', 'a[^1]\n\n[^1]: {{< include parts/b.md >}}\n'],
    ['a table after a list and in a style block', '---\nstyles:\n  Box:\n    font: Arial\n---\n\n- a\n\n<!-- style: Box -->\n\nB.\n\n{{< include visits.csv >}}\n\n<!-- /style -->\n'],
  ])('reads as the comment does, and comes back from Word as written: %s', async (_name, markdown) => {
    const { docx, warnings } = await exported(markdown);
    const comment = await exported(asComments(markdown));
    expect(warnings).toEqual([]);
    expect(await bodyXml(docx)).toBe(await bodyXml(comment.docx));
    expect(preview(markdown)).toBe(preview(asComments(markdown)));
    const back = await convertDocx(docx), same = await convertDocx(comment.docx);
    expect(asComments(back.markdown)).toBe(same.markdown);
    expect(back.markdown).toBe(markdown);
    for (const [path, text] of back.markdownFiles ?? []) expect(text).toBe(FILES[path]);
  });

  test.each([
    'Text\n{{< include visits.csv >}}\nmore.', '> quote\n{{< include visits.csv >}}\nmore.', '- item\n{{< include visits.csv >}}\nmore.',
    '- item\n\n  {{< include visits.csv >}}\n\n  more', '1. a\n{{< include visits.csv >}}\n2. b', '# H\n{{< include visits.csv >}}\n# I',
    '| a |\n| - |\n| 1 |\n{{< include visits.csv >}}', '    {{< include visits.csv >}}', '{++a\n\n{{< include intro.md >}}\n\nb++}',
    '<div>\n{{< include visits.csv >}}\n</div>', '```\n{{< include visits.csv >}}\n```\n\n{{< include visits.csv >}}',
  ])('is read beside other blocks where the comment is: %j', markdown => {
    const read = (text: string) => preprocessEmbedsTracked(text, embedResolver, documentPath).output;
    expect(asComments(read(markdown))).toBe(read(asComments(markdown)));
  });

  test('is read where the comment is in any text', () => {
    const PIECES = ['\n', '\n', '\n\n', '{{< include visits.csv >}}', '{{< include visits.csv >}}', '{{< include intro.md >}}', 'a', '- ', '1. ', '> ', '  ', '    ',
      '# ', '| a |\n| - |\n', '+---+\n| a |\n+---+\n', '```\n', '$$\n', '<div>', '</div>', '<pre>', '</pre>', '<table>', '</table>', '{++', '++}', '{>>', '<<}', '[^1]', '[^1]: ', '\\', '===\n', '---\n'];
    fc.assert(fc.property(fc.array(fc.constantFrom(...PIECES), { maxLength: 12 }), pieces => {
      const read = (text: string) => preprocessEmbedsTracked(text, embedResolver, documentPath);
      const markdown = pieces.join('');
      // Text before other text is a paragraph's, where a comment is a block
      // And one in a code span over lines, as of ``` in a line, is its text
      fc.pre(!/>\}\}[ ]*[^ \n]|[^ \n][ ]*```/.test(markdown));
      const shortcodes = read(markdown), comments = read(asComments(markdown));
      expect(asComments(shortcodes.output)).toBe(comments.output);
      expect(shortcodes.lines).toEqual(comments.lines);
    }), { numRuns: 2000 });
  });

  test('is text in a comment, whichever of several it is', () => {
    const markdown = '<!--\n{{< include intro.md >}}\n\n{{< include parts/b.md >}}\n-->\n\n{{< include visits.csv >}}';
    expect(documentEmbeds(markdown).map(embed => embed.directive.path)).toEqual(['visits.csv']);
  });

  test('takes a .qmd file, its chunks as code, and gives it back', async () => {
    const { docx } = await exported('{{< include chapter.qmd >}}\n');
    expect(await bodyXml(docx)).toContain('plot(1)');
    const back = await convertDocx(docx);
    expect(back.markdown).toBe('{{< include chapter.qmd >}}\n');
    expect(back.markdownFiles?.get('chapter.qmd')).toBe('---\ntitle: Own\nformat: html\n---\n\nFrom R.\n\n```{r}\nplot(1)\n```\n');
  });

  test('of a missing file is hidden in Word, with a warning, as the comment is, and comes back', async () => {
    const { docx, warnings } = await exported('One.\n\n{{< include gone.md >}}\n');
    expect(warnings.join()).toContain('gone.md');
    expect((await convertDocx(docx)).markdown).toBe('One.\n\n{{< include gone.md >}}\n');
  });

  test.each([
    ['a comment in a paragraph', 'a <!-- old\n{{< include visits.csv >}}\n--> b'],
    ['a tag', '<span title="a\n{{< include visits.csv >}}\nb">x</span>'],
    ['a code span', '`a\n{{< include visits.csv >}}\nb`'],
  ])('is text over lines in %s, and one after it is read', (_name, markdown) => {
    expect(documentEmbeds(markdown)).toEqual([]);
    expect(documentEmbeds(markdown + '\n\n{{< include intro.md >}}').map(embed => embed.directive.path)).toEqual(['intro.md']);
  });

  test.each([
    'Stata\'s `name\' macro.\n\n{{< include visits.csv >}}\n\nAnd `other\' too.', 'Costs `5\n\n{{< include visits.csv >}}\n\nand `6', 'A ``gap\'\'\n\n{{< include visits.csv >}}\n\nand ``more\'\'',
    '# H `a\n\n{{< include visits.csv >}}\n\n# K `b', '- a `b\n\n{{< include visits.csv >}}\n\n- c `d', 'a <b\n\n{{< include visits.csv >}}\n\nc> d', 'a <!-- b\n\n{{< include visits.csv >}}\n\nc --> d',
  ])('is read between paragraphs that each have half of a pair: %j', markdown => {
    expect(documentEmbeds(markdown).map(embed => embed.directive.path)).toEqual(['visits.csv']);
  });

  test('is read alone between blank lines, whatever is in the paragraphs around it', () => {
    const inline = fc.array(fc.constantFrom('`', '``', '\'', 'a', ' ', '<b', '<b>', '>', '"', '$', '$$', '{++', '++}', '{>>', '<<}', '[', '](', '<!--', '-->', '\\', '*', '\nx'), { maxLength: 8 }).map(pieces => 'x' + pieces.join(''));
    fc.assert(fc.property(inline, inline, (before, after) => {
      expect(documentEmbeds(before + '\n\n{{< include visits.csv >}}\n\n' + after)).toHaveLength(1);
    }), { numRuns: 2000 });
  });

  test('gives the editor its path and sheet to link, on lines that end either way', () => {
    const line = '{{< include "my data/r.xlsx" sheet=\'Table 1\' >}}';
    for (const end of ['\n', '\r\n']) {
      const text = 'A' + end + end + line + end;
      const at = (range: { startCol: number; endCol: number }) => line.slice(range.startCol, range.endCol);
      expect(findEmbedPathRanges(text).map(at)).toEqual(['my data/r.xlsx']);
      expect(findEmbedSheetRanges(text).map(at)).toEqual(['Table 1']);
      expect(scanValues(text + end + '{{< meta x >}}').map(usage => usage.problem)).toEqual([expect.stringContaining('`meta` shortcode isn\'t supported')]);
    }
  });

  test('keeps its spelling with another path, but as a comment where that has a brace', () => {
    expect(withEmbedPath('  {{< include a.csv headers=2 >}}', 'b c/a.csv')).toBe('  {{< include b c/a.csv headers=2 >}}');
    expect(withEmbedPath('{{<include "a b.csv">}}', 'c d=e.csv')).toBe('{{<include "c d=e.csv">}}');
    expect(withEmbedPath('{{< include include.csv >}}', 'x.csv')).toBe('{{< include x.csv >}}');
    // No quote fits, and it returns
    for (const directive of ['<!-- include: a.md -->', '{{< include a.md >}}']) expect(withEmbedPath(directive, '\'90s "final"/a.md')).toContain('final');
    expect(withEmbedPath('{{< include a.csv >}}', '{x}/a.csv')).toBe('<!-- include: {x}/a.csv -->');
  });
});

describe('a shortcode that isn\'t read', () => {
  test.each([
    ['an include in a sentence', 'See {{< include intro.md >}} here.', 'only on a line of its own'],
    ['an include in a quote', '> {{< include intro.md >}}', 'only on a line of its own'],
    ['an include in upper case', '{{< Include intro.md >}}', 'lower case'],
    ['an include of nothing', '{{< include >}}', 'names no file'],
    ['Quarto\'s meta', 'By {{< meta author >}}.', 'write `{{< var key >}}`'],
    ['Quarto\'s embed', '{{< embed notebook.ipynb#fig-a >}}', 'Save the notebook\'s figure'],
    ['any other', '{{< video https://example.org/a_b_c >}}', 'The `video` shortcode isn\'t supported'],
    ['a page break with more in it', '{{< pagebreak now >}}', 'A page break is written'],
  ])('is text, with a warning in Word export, the preview and the editor: %s', async (_name, markdown, reason) => {
    const shortcode = /\{\{<.*?>\}\}/.exec(markdown)![0];
    const { docx, warnings } = await exported(markdown);
    expect(warnings).toEqual([expect.stringContaining(reason)]);
    expect((await bodyXml(docx)).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')).toContain(shortcode);
    expect(preview(markdown)).toContain('class="mm-missing-value"');
    expect(scanValues(markdown).map(({ start, end, problem }) => [markdown.slice(start, end), problem])).toEqual([[shortcode, expect.stringContaining(reason)]]);
    // Import keeps it as the text it is, the same each time
    const back = (await convertDocx(docx)).markdown;
    expect((await convertDocx((await exported(back)).docx)).markdown).toBe(back);
  });

  test('has no warning in code or after a backslash', async () => {
    for (const markdown of ['`{{< meta x >}}`', '\\{{< meta x >}}', '```\n{{< include intro.md >}}\n```']) {
      expect((await exported(markdown)).warnings).toEqual([]);
      expect(scanValues(markdown)).toEqual([]);
    }
  });
});

describe('an include someone typed in Word', () => {
  const INCLUDE = '{{< include /abs/secret.csv >}}';
  const run = (text: string, properties = '') => '<w:r><w:rPr>' + properties + '</w:rPr><w:t xml:space="preserve">'
    + text.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</w:t></w:r>';
  async function imported(paragraph: string): Promise<string> {
    const zip = await JSZip.loadAsync((await convertMdToDocx('X\n')).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:p ', '<w:p>' + paragraph + '</w:p><w:p '));
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  }

  test('is text, so the next export reads no file for it', async () => {
    expect(await imported(run(INCLUDE))).toBe('\\' + INCLUDE + '\n\nX\n');
    expect(await imported(run('a') + '<w:r><w:br/></w:r>' + run(INCLUDE))).toContain('\n\\' + INCLUDE);
  });

  test('in a comment too, as the comment form is, on whichever of its lines, or in its author', async () => {
    const { docx } = await convertMdToDocx('X {==y==}{>>Ann (2026-01-01T00:00:00Z) | first<<}\n');
    for (const include of [INCLUDE, '\u00A0' + INCLUDE, '<!-- include: /abs/secret.csv -->', '<!--embed: /abs/secret.csv -->']) {
      const typed = include.replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const after = (paragraphs: string) => (xml: string) => xml.replace('</w:comment>', paragraphs + '</w:comment>');
      for (const edit of [
        after('<w:p><w:r><w:t>' + typed + '</w:t></w:r></w:p><w:p><w:r><w:t>last</w:t></w:r></w:p>'),
        after('<w:p><w:r><w:t>a</w:t><w:br/><w:t>' + typed + '</w:t><w:br/><w:t>b</w:t></w:r></w:p>'),
        (xml: string) => xml.replace(/w:author="[^"]*"/, 'w:author="A&#10;&#10;' + typed + '&#10;&#10;B"'),
      ]) {
        const zip = await JSZip.loadAsync(docx);
        const comments = await zip.file('word/comments.xml')!.async('string');
        expect(edit(comments)).not.toBe(comments);
        zip.file('word/comments.xml', edit(comments));
        const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
        expect(markdown).toContain('/abs/secret.csv');
        expect(documentEmbeds(markdown)).toEqual([]);
        // Nor after another trip
        const { docx: again } = await convertMdToDocx(markdown);
        expect(documentEmbeds((await convertDocx(again)).markdown)).toEqual([]);
      }
    }
  });

  test('typed on after a hidden comment, but not in one', async () => {
    const hidden = async (markdown: string, edit: (xml: string) => string) => {
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(edit(xml)).not.toBe(xml);
      zip.file('word/document.xml', edit(xml));
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    };
    const typed = INCLUDE.replace('<', '&lt;').replace('>', '&gt;');
    for (const [markdown, comment] of [
      ['Results. <!-- check -->\n', true], ['# H <!-- check -->\n', true], ['<!-- a --> <!-- check -->\n', true], ['- a <!-- check -->\n', true],
      ['| a |\n| --- |\n| b <!-- check --> |\n', true], ['a[^1]\n\n[^1]: b <!-- check -->\n', true], ['![check](missing.png)\n', false], ['a ![check](missing.png) b\n', false],
    ] as const) for (const breaks of ['<w:br/>', '<w:br/><w:br/>']) {
      const at = breaks + '<w:t>' + typed + '</w:t>' + breaks;
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
      let edits = 0;
      for (const part of ['word/document.xml', 'word/footnotes.xml']) {
        const xml = await zip.file(part)?.async('string');
        if (xml?.includes('check')) zip.file(part, xml.replace('check', (edits++, 'check</w:t>' + at + '<w:t xml:space="preserve">')));
      }
      expect(edits).toBe(1);
      const { markdown: back } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
      expect(back).toContain('/abs/secret.csv');
      expect(comment || back.includes('![check')).toBe(true);
      expect(documentEmbeds(back)).toEqual([]);
    }
    const VANISH = '<w:rPr><w:vanish/><w:color w:val="FFFFFF"/></w:rPr>';
    for (const markdown of ['Results. <!-- check -->\n\nNext.\n', '<!-- check -->\n\nNext.\n', 'a <!-- check --> b\n']) {
      for (const [from, to] of [
        ['check --&gt;</w:t>', 'check --&gt;</w:t><w:br/><w:t>' + typed + '</w:t><w:br/><w:t>x</w:t>'],
        ['check --&gt;</w:t>', 'check --&gt;</w:t><w:br/><w:br/><w:t>' + typed + '</w:t>'],
        ['check --&gt;</w:t></w:r>', 'check --&gt;</w:t></w:r><w:r>' + VANISH + '<w:br/><w:t>' + typed.slice(0, 12) + '</w:t></w:r><w:r>' + VANISH + '<w:t>' + typed.slice(12) + '</w:t></w:r>'],
        ['check --&gt;</w:t>', 'check --&gt;</w:t><w:br/><w:t>&lt;!--</w:t><w:br/><w:t>' + typed + '</w:t>'],
        ['check --&gt;</w:t>', 'check</w:t><w:br/><w:t>' + typed + '</w:t><w:br/><w:t>--&gt;</w:t>'],
      ]) expect(documentEmbeds(await hidden(markdown, xml => xml.replace(from, to)))).toEqual([]);
    }
    const commentedOut = '<!--\n{{< include intro.md >}}\n-->\n\nNext.\n';
    expect((await convertDocx((await convertMdToDocx(commentedOut)).docx)).markdown).toBe(commentedOut);
  });

  test('has no zero-width space in a comment where it isn\'t read', async () => {
    const markdown = 'X {==y==}{>>{{< include a.csv >}}\n\nUse {{< include a.csv >}} here.\n\n{{< include >}}<<}\n';
    const { markdown: back, warnings } = await convertDocx((await convertMdToDocx(markdown)).docx);
    expect(back).toBe(markdown);
    expect(warnings).toEqual([]);
  });

  test('wherever Word splits it into runs', async () => {
    for (let at = 1; at < INCLUDE.length; at++) {
      for (const properties of ['<w:b/>', '<w:lang w:val="fr-FR"/>', '<w:color w:val="FF0000"/>']) {
        const markdown = await imported(run(INCLUDE.slice(0, at)) + run(INCLUDE.slice(at), properties));
        expect(documentEmbeds(markdown)).toEqual([]);
      }
    }
  });
});
