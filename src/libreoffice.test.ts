import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { commentPrint, exportedCommentIds } from './block-layout';
import { isLibreOffice, isSameAddress, keepsAddress } from './libreoffice';
import { changedFiles } from '../test/round-trip';

// A paper with each thing LibreOffice writes otherwise, as export wrote it
// and LibreOffice 26.8 saved it: with no edits, and with some
// (`edited.docx`, whose Markdown is `edited.md`). To make them again, export
// paper.md and open and save it in LibreOffice.
const FOLDER = join(import.meta.dir, '../test/fixtures/libreoffice');
const read = (name: string) => new Uint8Array(readFileSync(join(FOLDER, name)));
const text = (name: string) => readFileSync(join(FOLDER, name), 'utf8');

/** What import reads in the saved paper, with one of its parts edited */
async function afterEdit(edit: (xml: string) => string, path = 'word/document.xml'): Promise<string> {
  const zip = await JSZip.loadAsync(read('saved.docx')), before = await zip.file(path)!.async('string'), after = edit(before);
  expect(after).not.toBe(before);
  zip.file(path, after);
  return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
}

describe('a paper LibreOffice saved', () => {
  test('comes back as it was', async () => {
    expect(await changedFiles(join(FOLDER, 'paper.md'), text('paper.md'), async () => read('saved.docx'))).toEqual([]);
  });

  test('comes back with only its edits', async () => {
    expect((await convertDocx(read('edited.docx'))).markdown).toBe(text('edited.md'));
  });

  test('says which program saved it', () => {
    expect(isLibreOffice('<Properties><Application>LibreOffice/26.8.3.1$Linux_AARCH64 LibreOffice_project/680$Build-1</Application></Properties>')).toBe(true);
    expect(isLibreOffice('<Properties><Application>Microsoft Office Word</Application></Properties>')).toBe(false);
    expect(isLibreOffice(undefined)).toBe(false);
  });

  test('keeps the text alone of a link to a bookmark, in a note to one in the body too', async () => {
    const link = (anchor: string) => (xml: string) => xml.replace(/<w:hyperlink r:id="[^"]*"[^>]*>(?=(?:(?!<\/w:hyperlink>).)*>a link<)/s, '<w:hyperlink w:anchor="' + anchor + '">');
    expect(await afterEdit(link('fig_rates'), 'word/footnotes.xml')).toContain('and a link.');
    expect(await afterEdit(link('rates'), 'word/footnotes.xml')).toContain('and [a link](#rates).');
  });

  // Each in an equation whose spaces and styles LibreOffice left out, so
  // import mustn't put back the equation export wrote
  test.each([
    ['a digit', (xml: string) => xml.replace(/(<m:t[^>]*>)5(<\/m:t>)/, '$16$2'), '$p<.06$'],
    ['a sign', (xml: string) => xml.replace(/(<m:t[^>]*>)&lt;(<\/m:t>)/, '$1&gt;$2'), '$p>.05$'],
    ['a letter in a matrix', (xml: string) => xml.replace(/(<m:mr>(?:(?!<\/m:mr>).)*<m:t[^>]*>)b(<\/m:t>)/s, '$1e$2'), '$\\begin{pmatrix} a & e \\\\ c & d \\end{pmatrix}$'],
    ['the lower end of a sum', (xml: string) => xml.replace(/(<m:nary>.*?<m:sub>.*?<m:t[^>]*>)1(<\/m:t>)/s, '$12$2'), '\\sum_{i=2}^nx_i'],
  ])('keeps an edit of %s in an equation', async (_name, edit, expected) => {
    expect(await afterEdit(edit)).toContain(expected);
  });

  test('keeps an equation moved into a script', async () => {
    // $\bar{x}$'s x, with a 2 above it
    const markdown = await afterEdit(xml => xml.replace(/(<m:chr m:val="¯"\/>.*?<m:e>)(<m:r>.*?<\/m:r>)(<\/m:e>)/s, '$1<m:sSup><m:e>$2</m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>$3'));
    expect(markdown).toContain('$\\bar{x^2}$');
  });
});

// Addresses, each as LibreOffice wrote it
const ADDRESSES: Array<[address: string, saved: string]> = [
  ['https://e.org', 'https://e.org/'], ['https://e.org/', 'https://e.org/'], ['https://e.org?q=1', 'https://e.org/?q=1'], ['https://e.org#x', 'https://e.org/#x'],
  ['https://e.org/a b', 'https://e.org/a%20b'], ['https://e.org/a%20b', 'https://e.org/a%20b'], ['https://e.org/%C3%A9', 'https://e.org/é'], ['https://e.org/é', 'https://e.org/é'],
  ['https://é.org/a', 'https://xn--9ca.org/a'], ['HTTPS://e.org/a', 'https://e.org/a'], ['http://e.org:80', 'http://e.org:80/'], ['ftp://e.org', 'ftp://e.org/'],
  ['https://doi.org/10.1002/(SICI)1097<1::AID>3.0.CO;2-A', 'https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0.CO;2-A'], ['https://e.org/a|b', 'https://e.org/a%7Cb'], ['https://e.org/{x}', 'https://e.org/%7Bx%7D'],
  ['https://e.org/a%2fb', 'https://e.org/a%2Fb'], ['https://e.org/a%2Fb', 'https://e.org/a%2Fb'], ['https://e.org/a/./b', 'https://e.org/a/b'], ['https://e.org/a/../b', 'https://e.org/b'], ['https://e.org/a//b', 'https://e.org/a//b'],
  ['https://e.org/a?b=c&d=e', 'https://e.org/a?b=c&d=e'], ['https://e.org/a~b', 'https://e.org/a~b'], ['https://user@e.org/a', 'https://user@e.org/a'], ['mailto:a@b.org', 'mailto:a@b.org'],
  ['a.md', 'a.md'], ['./a.md', 'a.md'], ['../a.md', '../a.md'], ['a/../b.md', 'b.md'], ['a.md#x', 'a.md#x'], ['a.xlsx?raw=1', './a.xlsx%3Fraw=1'], ['a%2Cb.md', './a%2Cb.md'], ['a,b.md', 'a,b.md'], ['a b.md', './a%20b.md'], ['docs/', 'docs/'], ['..', '../'],
  ['/abs/p.md', '../../../abs/p.md'], ['#x', '#x'], ['#a%20b', '#a_b'], ['#résumé', '#r%25C3%25A9sum%25C3%25A9'], ['#audit-of-the-working-draft-december-15-2026', '#audit-of-the-working-draft-december-15-2'],
];

describe('addresses LibreOffice writes otherwise', () => {
  test.each(ADDRESSES)('%s', (address, saved) => {
    expect(isSameAddress(saved, address)).toBe(true);
    // A mark says how the paper has it wherever that isn't as saved
    if (address !== saved) expect(keepsAddress(address)).toBe(false);
  });

  test.each([['https://e.org/a', 'https://e.org/b'], ['https://e.org', 'https://e.org/a'], ['https://e.org/a', 'http://e.org/a'], ['a.md', 'b.md'], ['../a.md', 'a.md'], ['#x', '#y'], ['/abs/p.md', '../../q.md'], ['https://e.org/A', 'https://e.org/a'], ['a.md#x', 'a.md']])('%s is not %s', (one, other) => {
    expect(isSameAddress(one, other)).toBe(false);
  });

  test('those of most links need no mark', () => {
    for (const address of ['https://doi.org/10.1080/00324728.2020.1234567', 'https://www.example.org/reports/2024/a_b-c.html?x=1&y=2#part', 'guide.md', '../docs/guide.md#rates', '#methods']) expect(keepsAddress(address)).toBe(true);
  });
});

describe('comments without the IDs export gave their paragraphs', () => {
  const comment = (author: string, date: string, text: string, paraId?: string) => ({ author, date, text, paraId });
  const [one, two, three] = [comment('Ann', '2026-01-05T10:00:00Z', 'One.'), comment('Ann', '2026-01-05T10:00:00Z', 'Two.'), comment('Bo', '2026-01-06T10:00:00Z', 'One.')];
  const prints = { 10000000: commentPrint(one), 10000001: commentPrint(two), 10000002: commentPrint(three) };
  const ids = (...comments: ReturnType<typeof comment>[]) => Object.fromEntries(exportedCommentIds(new Map(comments.map((each, k) => [String(k), each])), prints));

  test('are told apart by who wrote them, when, and their text', () => {
    expect(ids(three, two, one)).toEqual({ 0: '10000002', 1: '10000001', 2: '10000000' });
  });

  test('are, where another has the ID now', () => {
    expect(ids({ ...two, paraId: '10000000' }, { ...one, paraId: '10000002' })).toEqual({ 0: '10000001', 1: '10000000' });
  });

  test('are by who wrote them and when, once their text is edited, but for two at once', () => {
    expect(ids({ ...three, text: 'Another.' })).toEqual({ 0: '10000002' });
    expect(ids({ ...one, text: 'Another.' })).toEqual({});
  });

  test('are by their ID where Word kept it, once their text is edited', () => {
    expect(ids({ ...one, text: 'Another.', paraId: '10000000' })).toEqual({ 0: '10000000' });
  });

  test('a new one is none of them', () => {
    expect(ids(comment('Cy', '2026-02-01T10:00:00Z', 'New.'), three)).toEqual({ 1: '10000002' });
  });
});

test('a hat is the character Word writes, which LibreOffice shows as one', async () => {
  const zip = await JSZip.loadAsync((await convertMdToDocx('$\\hat{x}$\n')).docx);
  expect(await zip.file('word/document.xml')!.async('string')).toContain('<m:chr m:val="\u0302"/>');
});
