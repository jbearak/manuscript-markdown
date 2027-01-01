import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { randomPaper } from '../test/random-paper';
import { casesByTopic } from '../test/round-trip';

// Word for the web saves the text after a bookmark that starts a paragraph
// twice once someone edits the paragraph. It was seen to do so in each of
// these, but not with any of them as they're written now.

const PARTS = ['word/document.xml', 'word/footnotes.xml'];
const PARAGRAPH = /<w:p(?: [^>]*)?>(?:(?!<w:p[ >])[^])*?<\/w:p>/g;
/** A paragraph that starts with a bookmark: what's up to the first one's end, and what's after that */
const STARTS = /^(<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>)[^])*<\/w:pPr>)?(?:<w:commentRangeStart [^>]*\/>)*)<w:bookmarkStart [^]*?<w:bookmarkEnd [^>]*\/>([^]*<w:(?:t|delText)[ >][^]*)<\/w:p>$/;
const exported = async (paper: string) => JSZip.loadAsync((await convertMdToDocx(paper, { file: paper, authorName: 'Ann' })).docx);

/** `paper` once someone has added a 7 to each number a paragraph ends with in Word for the web */
async function editedInWordForTheWeb(paper: string): Promise<string> {
  const zip = await exported(paper);
  for (const part of PARTS) {
    const xml = await zip.file(part)?.async('string');
    if (!xml) continue;
    zip.file(part, xml.replace(PARAGRAPH, paragraph => {
      const edited = paragraph.replace(/(\d)<\/w:t>(?![^]*<w:t[ >])/, '$17</w:t>'), [, , old] = STARTS.exec(paragraph) ?? [];
      return edited === paragraph || old === undefined ? edited : edited.replace(/<\/w:p>$/, () => old + '</w:p>');
    }));
  }
  return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
}

describe('no paragraph of a Word file starts with a bookmark', () => {
  it.each([
    ['a heading', 'Title 11\n========\n'],
    ['list items', '* item 33\n* more 44\n'],
    ['a table\'s cells', '|Site|Visits|\n|---|---|\n|North|55|\n|South|66|\n'],
    ['a cell of a number alone', '|a|\n|-|\n|66|\n'],
    ['a caption', '| a |\n|---|\n| b |\n\n: Counts 71 {#tbl-c}\n\nSee @tbl-c.\n'],
    ['a link', '[Smith](https://e.com "A title") wrote 73\n'],
    ['a citation', '[@doe2020; @roe] found 75\n'],
    ['notes', 'Text[^a] and[^a] more[^b].\n\n[^a]: First 81\n\n[^b]: Second 82\n\n    _Its_ end 83\n'],
    ['a comment\'s range', '{==Marked 77==}{>>@Ann | Why?<<}\n=====\n'],
  ])('so edits in Word for the web come back once in %s', async (_name, paper) => {
    // But not the number that says which table or note it is
    expect(await editedInWordForTheWeb(paper)).toBe(paper.replace(/(?<=\w )\d\d|(?<=\|)\d\d(?=\|)/g, '$&7'));
  });

  it('whatever the paper', async () => {
    const papers = [...casesByTopic().flatMap(([, papers]) => papers).filter((_paper, k) => k % 5 === 0), ...fc.sample(randomPaper, { numRuns: 60, seed: 20_270_101 })];
    const found: string[] = [];
    for (const paper of papers) {
      const zip = await exported(paper);
      for (const part of PARTS) for (const [paragraph] of (await zip.file(part)?.async('string') ?? '').matchAll(PARAGRAPH)) {
        // Nor does it double any of a paper with an equation
        if (STARTS.test(paragraph) && !paragraph.includes('<m:oMath')) found.push(paper);
      }
    }
    expect(found).toEqual([]);
  }, 60_000);

  const TITLE = /(<w:r><w:t>)T(<\/w:t><\/w:r>)(<w:bookmarkStart [^>]*>)(<w:bookmarkEnd [^>]*>)(<w:r><w:t>)itle/;
  it.each([
    ['text typed before its first character', 'New Title', xml => xml.replace(TITLE, '<w:r><w:t xml:space="preserve">New </w:t></w:r>$&')],
    ['its first character deleted', 'itle', xml => xml.replace(TITLE, '$3$4$5itle')],
    ['its first word replaced with changes tracked', '{~~Title~>Name~~}', xml => xml.replace(/<w:r><w:t>T<.*?itle<\/w:t><\/w:r>/s, title => title.replace(/<w:r>.*?<\/w:r>/gs, run => '<w:del w:id="90" w:author="Ann">' + run.replace(/w:t>/g, 'w:delText>') + '</w:del>') + '<w:ins w:id="91" w:author="Ann"><w:r><w:t>Name</w:t></w:r></w:ins>')],
    ['where Word last broke a page', 'Title', xml => xml.replace(TITLE, whole => whole.replace('<w:r>', '<w:r><w:lastRenderedPageBreak/>'))],
  ] as Array<[string, string, (xml: string) => string]>)('with %s', async (_name, title, edit) => {
    const paper = 'Before.\n\n\n\nTitle\n===\n\nAfter.\n', zip = await exported(paper), xml = await zip.file(PARTS[0])!.async('string');
    expect(edit(xml)).not.toBe(xml);
    zip.file(PARTS[0], edit(xml));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.replace(/\{@Ann\}/g, '')).toBe(paper.replace('Title', title));
  });

  it('with its only character deleted', async () => {
    const zip = await exported('A\n\n\nX\n'), xml = await zip.file(PARTS[0])!.async('string'), now = xml.replace('<w:r><w:t>X</w:t></w:r>', '');
    expect(now).not.toBe(xml);
    zip.file(PARTS[0], now);
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.trimEnd()).toBe('A');
  });

  it('with text typed right after the character export put first', async () => {
    const paper = '[Smith](https://e.com "A title") wrote.\n', zip = await exported(paper), xml = await zip.file(PARTS[0])!.async('string');
    const now = xml.replace('<w:r><w:t>\u200B</w:t></w:r>', '$&<w:r><w:t xml:space="preserve">So </w:t></w:r>');
    expect(now).not.toBe(xml);
    zip.file(PARTS[0], now);
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('So ' + paper);
  });

  // As where someone joins two such paragraphs, and deletes the first one's text after its link
  it('with two such characters\' marks after one of them', async () => {
    const paper = '[Smith](https://e.com "A title") wrote.\n\nAfter.\n', zip = await exported(paper), xml = await zip.file(PARTS[0])!.async('string');
    const now = xml.replace(/<w:bookmarkStart w:id="(\d+)" w:name="_MdStart_\1"\/><w:bookmarkEnd w:id="\1"\/>/, '$&<w:bookmarkStart w:id="900" w:name="_MdStart_900"/><w:bookmarkEnd w:id="900"/>');
    expect(now).not.toBe(xml);
    zip.file(PARTS[0], now);
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(paper);
  });

  // LibreOffice puts a bookmark before a link in the link, and names those in notes otherwise
  it('with a link at its start that LibreOffice saved', async () => {
    const paper = '[Smith](https://e.com "A title") wrote.\n', zip = await exported(paper), xml = await zip.file(PARTS[0])!.async('string');
    const saved = xml.replace(/((?:<w:bookmark(?:Start|End) [^>]*>)+)(<w:hyperlink [^>]*>)/, (_all, marks: string, link: string) => link + marks.replace(/(_MdStart_\d+)/, '$1_Copy_1'));
    expect(saved).not.toBe(xml);
    zip.file(PARTS[0], saved);
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(paper);
  });
});
