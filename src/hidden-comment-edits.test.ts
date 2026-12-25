import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';

// Export hides a paper's HTML comments in Word, where an edit can type before
// one in its hidden run, or join its paragraph to the one before. Import keeps
// the comment, and the next export hides all of it.

const HIDDEN = '<w:rPr><w:vanish/></w:rPr>';
const lines = (text: string) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;').split('\n').join('</w:t><w:br/><w:t xml:space="preserve">');
const hidden = (text: string, before = '') => '<w:r>' + HIDDEN + before + '<w:t xml:space="preserve">\u200B' + lines(text) + '</w:t></w:r>';
const shown = (text: string) => '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r>';
const paragraph = (runs: string, mark = '') => '<w:p>' + (mark && '<w:pPr><w:rPr><w:' + mark + ' w:id="90" w:author="" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>') + runs + '</w:p>';

/** The Markdown of a Word file with `paragraphs` in it, and what Word shows
 *  of the next export */
async function imported(paragraphs: string): Promise<{ markdown: string; shown: string }> {
  const zip = await JSZip.loadAsync((await convertMdToDocx('First.\n\nPLACE\n\nLast.\n')).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:p (?:(?!<w:p )[^])*?PLACE[^]*?<\/w:p>/, () => paragraphs));
  const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  const next = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file('word/document.xml')!.async('string');
  return { markdown, shown: next.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>[^]*?<\/w:r>/g, '').replace(/<\/w:p>/g, '\n').replace(/<[^>]*>/g, '').trim() };
}

describe('a hidden comment', () => {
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
  ])('with a blank line in it stays hidden %s', async (_what, xml, markdown, text) => {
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

  test('is found in time linear in the hidden text before it', async () => {
    const start = performance.now();
    expect((await imported(paragraph(shown('Text') + hidden('<!-- c -->', '<w:t>' + '\u200B'.repeat(300_000) + 'x</w:t>')))).markdown).toContain('Text<!-- c -->\n');
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);
});
