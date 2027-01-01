import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';
import { emphasizedStyles, isWord, keepsAddressInWord, withEmphasisKept, wordAddresses } from './word';
import { changedFiles } from '../test/round-trip';

// A paper with each thing Word writes otherwise, as export wrote it and Word
// 16.118 for Mac saved it, with no edits: under another name (`saved.docx`),
// then again (`saved-again.docx`), and as itself twice (`in-place.docx`). To
// make them again, use scripts/round-trip.ts --to and scripts/word-save.ts.
const FOLDER = join(import.meta.dir, '../test/fixtures/word');
const read = (name: string) => new Uint8Array(readFileSync(join(FOLDER, name)));
const PAPER = readFileSync(join(FOLDER, 'paper.md'), 'utf8');

type Edit = (xml: string) => string;
const LIBREOFFICE = 'LibreOffice/26.8.3.1$MacOSX_AARCH64';
/** What import reads in a file, `docx`, with some of its parts edited, as
 *  Word, or the program `saved`, saved it */
async function afterEdit(docx: Uint8Array, edit: Edit | Record<string, Edit>, path = 'word/document.xml', saved = 'Microsoft Office Word'): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  for (const [part, change] of Object.entries(typeof edit === 'function' ? { [path]: edit } : edit)) {
    const before = await zip.file(part)!.async('string'), after = change(before);
    expect(after).not.toBe(before);
    zip.file(part, after);
  }
  zip.file('docProps/app.xml', `<Properties><Application>${saved}</Application></Properties>`);
  return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
}
const document = async (docx: Uint8Array, path = 'word/document.xml') => (await JSZip.loadAsync(docx)).file(path)!.async('string');

describe('a paper Word saved', () => {
  test.each(['saved.docx', 'saved-again.docx', 'in-place.docx'])('comes back as it was: %s', async name => {
    expect(await document(read(name), 'docProps/app.xml')).toContain('<Application>Microsoft');
    expect(await changedFiles(join(FOLDER, 'paper.md'), PAPER, async () => read(name))).toEqual([]);
  });

  // Each in what Word saved, so import mustn't put back what export wrote
  test.each([
    ['a letter in an equation', (xml: string) => xml.replace(/(<m:t[^>]*>)w(<\/m:t>)/, '$1u$2'), 'and *see $u$*$v$.'],
    ['a highlight on an equation', (xml: string) => xml.replace(/(<m:r>)(<w:rPr>)((?:(?!<\/m:r>).)*<m:t[^>]*>)w(<\/m:t>)/s, '$1$2<w:highlight w:val="yellow"/>$3w$4'), 'and *see ==$w$==*$v$.'],
    ['bold turned off in a heading', (xml: string) => xml.replace(/<w:bCs\/>(<\/w:rPr><w:t[^>]*>region)/, '<w:b w:val="0"/><w:bCs w:val="0"/>$1'), '# Rates *by* region and $x$'],
    ['a column aligned right', (xml: string) => xml.replaceAll('<w:textAlignment w:val="baseline"/>', '<w:jc w:val="right"/><w:textAlignment w:val="baseline"/>'), '| ---: | :---: | ---: | --- |'],
  ])('keeps an edit of %s', async (_name, edit, expected) => {
    expect(await afterEdit(read('in-place.docx'), edit)).toContain(expected);
  });

  test('keeps an equation someone made bold, where its paragraph isn\'t', async () => {
    expect(await afterEdit(read('in-place.docx'), xml => xml.replace(/<m:r>((?:(?!<\/m:r>).)*<m:t[^>]*>w<\/m:t>)/s, '<m:r><m:rPr><m:sty m:val="bi"/></m:rPr>$1'))).toContain('*see $\\boldsymbol{w}$*$v$');
  });

  test('keeps a link\'s address someone changed', async () => {
    expect(await afterEdit(read('saved.docx'), xml => xml.replace(/file:\/\/\/[^"]*?guide\.md/, 'file:///Users/author/Documents/other.md'))).toContain('file:///Users/author/Documents/other.md');
  });

  test('keeps the address of its link to a file someone changed, with the others as they were', async () => {
    const paper = '[one](a.md) [two](b.md)[^1].\n\n[^1]: [three](c.md)\n', { docx } = await convertMdToDocx(paper);
    const address = (from: string, to: string) => (xml: string) => xml.replace(`"${from}"`, `"file:///${to}"`), text = 'word/_rels/document.xml.rels', notes = 'word/_rels/footnotes.xml.rels';
    expect(await afterEdit(docx, { [text]: xml => address('b.md', 'paper/b.md')(address('a.md', 'other/d.md')(xml)), [notes]: address('c.md', 'paper/c.md') })).toBe(paper.replace('a.md', 'file:///other/d.md'));
    // In a file Word saved as itself, all the others are as the paper has them
    expect(await afterEdit(docx, { [text]: address('a.md', 'other/a.md') })).toBe(paper.replace('a.md', 'file:///other/a.md'));
    // And one in pieces, as with a comment on part of it, counts once
    const commented = await convertMdToDocx('[A {==B==}{>>c<<} C](a.md) [D](b.md) [E](c.md)\n');
    expect(await afterEdit(commented.docx, { [text]: address('a.md', 'other/a.md') })).toContain('(file:///other/a.md) [D](b.md) [E](c.md)');
  });

  test('says which program saved it', () => {
    expect(isWord('<Properties><Application>Microsoft Office Word</Application></Properties>')).toBe(true);
    expect(isWord('<Properties><Application>Microsoft Macintosh Word</Application></Properties>')).toBe(true);
    expect(isWord('<Properties><Application>LibreOffice/26.8.3.1</Application></Properties>')).toBe(false);
    expect(isWord(undefined)).toBe(false);
  });
});

// Links' addresses, each with what Word wrote for it in a file it saved under
// another name. It keeps any that isn't to a file.
const ABOVE = 'file:///Users/author/Documents/', SAVED = ABOVE + 'paper/', HERE = '/Users/author/Documents/paper/';
const ADDRESSES: Array<[address: string, saved: string]> = [
  ['a.md', SAVED + 'a.md'], ['./a.md', SAVED + 'a.md'], ['../a.md', ABOVE + 'a.md'], ['a/../b.md', SAVED + 'b.md'], ['a.xlsx?raw=1', HERE + 'a.xlsx?raw=1'],
  ['a.md#x', SAVED + 'a.md#x'], ['a%2Cb.md', HERE + 'a%2Cb.md'], ['a%20b.md', SAVED + 'a b.md'], ['a@b.org', SAVED + 'a@b.org'], ['docs/', SAVED + 'docs'],
  ['..', ABOVE], ['../', ABOVE], ['www.e.org', SAVED + 'www.e.org'], ['a%23b.md', HERE + 'a%23b.md'], ['a;b.md', SAVED + 'a%3Bb.md'], ['%C3%A9.md', HERE + '%C3%A9.md'],
  ['a/b%20c/d.md', SAVED + 'a/b c/d.md'], ['../a%2Cb.md', ABOVE + 'a,b.md'], ['../../a.md', ABOVE.replace('Documents/', '') + 'a.md'], ['a//b.md', SAVED + 'a/b.md'], ['a/', SAVED + 'a'],
  ['a.md#%C3%A9', SAVED + 'a.md#%C3%A9'], ['a.md#', SAVED + 'a.md'], ['https://e.org/a#', 'https://e.org/a'], ['a*b.md', SAVED + 'a*b.md'],
  ['https://e.org', 'https://e.org'], ['https://e.org/a/../b?c#d', 'https://e.org/a/../b?c#d'], ['#a%2Fb', '#a%2Fb'], ['mailto:a@b.org', 'mailto:a@b.org'], ['C:/a/b.md', 'C:/a/b.md'],
];

describe('addresses Word writes otherwise', () => {
  test('are the paper\'s, and one that has no mark is as it was', () => {
    const links = ADDRESSES.map(([address, saved]) => [saved, address] as const), isWordAddress = wordAddresses(links);
    expect(links.filter(([saved, address]) => !isWordAddress(saved, address) || !wordAddresses([[saved, address]])(saved, address))).toEqual([]);
    // LibreOffice writes one that ends with # otherwise too, so that has a mark
    expect(ADDRESSES.filter(([address, saved]) => keepsAddressInWord(address) !== (address === saved)).map(([address]) => address)).toEqual(['https://e.org/a#']);
  });

  // As someone changed the link
  test.each([
    ['other/a.md', 'a.md'], ['../a.md', 'a.md'], [SAVED + 'b.md', 'a.md'], [SAVED + 'ba.md', 'a.md'], [SAVED + 'a.md#y', 'a.md#x'], [SAVED + 'a.md', 'a.md#x'], ['https://e.org/a.md', 'a.md'], [SAVED + 'a.md', 'https://e.org/a.md'], ['#b', '#a'], [ABOVE + 'b.md', '..'], ['/data/a.md', '/a.md'],
  ])('%s isn\'t %s', (address, written) => {
    expect(wordAddresses([[address, written]])(address, written)).toBe(false);
  });

  // Word writes them all from the folder the document was in
  test.each([
    ['a file of the same name in another folder', [ABOVE + 'old/a.md', 'a.md'], [[SAVED + 'b.md', 'b.md'], [SAVED + 'd.md', 'd.md'], [ABOVE + 'c.md', '../c.md']]],
    ['one above the paper\'s', [SAVED + 'a.md', '../a.md'], [[SAVED + 'b.md', 'b.md'], [SAVED + 'c/d.md', 'c/d.md']]],
    ['another folder', ['file:///Users/author/', '..'], [[SAVED + 'b.md', 'b.md'], [SAVED + 'd.md', 'd.md']]],
    ['a file on another drive', ['D:\\paper\\a.md', 'a.md'], [['C:\\paper\\b.md', 'b.md'], ['file:///C:/paper/c.md', 'c.md'], ['/C:/paper/d.md', '/paper/d.md']]],
  ] as Array<[string, [string, string], Array<[string, string]>]>)('and a link changed to %s isn\'t', (_name, changed, links) => {
    const isWordAddress = wordAddresses([...links, changed]);
    expect(isWordAddress(...changed)).toBe(false);
    expect(links.filter(link => !isWordAddress(...link))).toEqual([]);
  });

  test('and none is that most of the others aren\'t in, though it\'s nearest the paper', () => {
    const changed = [ABOVE + 'old/c.md', 'c.md'] as const, links = [['file:///Users/author/a.md', '../a.md'], ['file:///Users/author/b.md', '../b.md']] as const, isWordAddress = wordAddresses([changed, ...links]);
    expect([changed, ...links].map(link => isWordAddress(...link))).toEqual([false, true, true]);
  });

  test('are the paper\'s beside one from the disk\'s root, which Word writes as it is', () => {
    const links = [[SAVED + 'a.md', 'a.md'], ['/x', '/x'], ['/y', '/y']] as const, isWordAddress = wordAddresses(links);
    expect(links.map(link => isWordAddress(...link))).toEqual([true, true, true]);
  });

  test('are the paper\'s in an HTML table', async () => {
    const paper = '<table>\n<tr><td><a href=\'a.md\'>x</a></td><td>b [c](d)</td><td><b><a href="../e f.md#g" title="h">i</a></b></td></tr>\n</table>\n', { docx } = await convertMdToDocx(paper);
    const saved = (xml: string) => xml.replace('"a.md"', `"${SAVED}a.md"`).replace('"../e%20f.md#g"', `"${ABOVE}e f.md#g"`).replace('"../e f.md#g"', `"${ABOVE}e f.md#g"`);
    expect(await afterEdit(docx, saved, 'word/_rels/document.xml.rels')).toBe(paper);
    expect(await afterEdit(docx, { 'word/_rels/document.xml.rels': saved, 'word/document.xml': xml => xml.replace('b [c]', 'NEW [c]') })).toBe(paper.replace('b [c]', 'NEW [c]'));
  });

  test('and neither of two is that don\'t agree', () => {
    const isWordAddress = wordAddresses([[SAVED + 'a.md', 'a.md'], [ABOVE + 'b.md', 'b.md']]);
    expect([isWordAddress(SAVED + 'a.md', 'a.md'), isWordAddress(ABOVE + 'b.md', 'b.md')]).toEqual([false, false]);
  });
});

describe('bold and italics that a style has too', () => {
  const style = (id: string, base: string, properties: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/>${base && `<w:basedOn w:val="${base}"/>`}<w:pPr><w:rPr><w:i/></w:rPr></w:pPr><w:rPr>${properties}</w:rPr></w:style>`;
  const styles = emphasizedStyles('<w:styles>' + style('Normal', '', '<w:sz w:val="22"/>') + style('Heading1', 'Normal', '<w:b/>') + style('Heading2', 'Heading1', '<w:i/><w:iCs/>') + style('Heading3', 'Heading2', '<w:b w:val="0"/>') + '<w:style w:type="character" w:styleId="Strong"><w:rPr><w:b/></w:rPr></w:style></w:styles>');

  test('are found in it and in what it\'s based on', () => {
    expect([...styles]).toEqual([['Heading1', { b: true }], ['Heading2', { b: true, i: true, iCs: true }], ['Heading3', { b: false, i: true, iCs: true }]]);
  });

  const paragraph = (id: string, text = 'a') => `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  test('are written for complex scripts as the style doesn\'t have them', () => {
    const written = withEmphasisKept(['Heading1', 'Heading2', 'Heading3', 'Other'].map(id => paragraph(id)).join(''), styles);
    expect(written.match(/<w:rPr>.*?<\/w:rPr>/g)).toEqual(['<w:rPr><w:b/><w:bCs/><w:i/></w:rPr>', '<w:rPr><w:b/><w:bCs/><w:i/><w:iCs w:val="0"/></w:rPr>', '<w:rPr><w:b/><w:i/><w:iCs w:val="0"/></w:rPr>', '<w:rPr><w:b/><w:i/></w:rPr>']);
    // Which would show there
    expect(withEmphasisKept(paragraph('Heading1', 'مرحبا'), styles)).toBe(paragraph('Heading1', 'مرحبا'));
  });
});

// Word drops a comment or a note in a note when it opens the file, and
// LibreOffice can't open one with either
describe('what Word can\'t have in a note', () => {
  const NOTE = 'A[^1].\n\n[^1]: ';
  test.each([
    'Seen {==b==}{>>@Bo (2026-01-05 10:00) | Why?<<} on.', 'Seen {>>c<<} on.', '{>>c<<} on.', 'Seen {==*b* c==}{x}{>>c<<}{>>d<<}', 'Seen {====b=={green}==}{>>c<<} on.', 'Seen {==b==}{>>c\n\n    d<<} on.',
    'Seen **{==b==}{>>c<<}** and *{>>c<<} a*.', 'Seen [{==a==}{>>c<<} b](u) and [a{>>c<<} d](u).', 'Seen {++a {==b==}{>>c<<} d++} and {=={--b--}==}{>>c<<}.', 'Seen {==$x$==}{>>c<<}, {==`b`==}{>>c<<}.',
    'See {--[^1]--}, [[^1]](u) and {==x[^1]==}{>>c<<}.', 'Seen <u>a {==b==}{>>c<<} d</u> {>>e<<} {>>f<<}', '**Seen {==$x$==}{>>c<<} and** ==a {==b==}{>>c<<}==.', 'x\n\n    | a | {==b==}{>>@Ann \\| c<<} |\n    |---|---|\n    | c | d |',
    '**{#1}a{/1} b** c\n    {#1>>x<<}\n\n    d', 'A {#1}{#2}t{/2}{/1}.\n\n{#1>>a<<}\n{#2>>b<<}', 'a {#1}b{/1}{#1>>note<<}{>>more<<} c', '{#2}b{/2}\n\n    {#2>>Y\n    Z<<}', 'x\n\n    | a | {==b==}{>>c<<} |\n    |---|---|\n    | c | d |',
  ])('is held in it, and comes back: %s', async note => {
    const { docx, warnings } = await convertMdToDocx(NOTE + note + '\n');
    expect(await document(docx, 'word/footnotes.xml')).not.toMatch(/<w:comment/);
    expect(warnings).toEqual([expect.stringContaining('Word can\'t hold a comment in a footnote')]);
    expect((await convertDocx(docx)).markdown).toBe(NOTE + note + '\n');
  });

  test('is a note only other notes refer to too, but not one the text refers to', async () => {
    const paper = 'A[^1] and[^3].\n\n[^1]: See[^2], or[^3].\n\n[^2]: Second[^4].\n\n[^3]: Third.\n\n[^4]: Fourth.\n';
    const { docx, warnings } = await convertMdToDocx(paper), notes = await document(docx, 'word/footnotes.xml');
    expect(notes.match(/<w:footnote w:id="[1-9]"/g)).toHaveLength(2);
    expect(notes).toContain('>[^2]</w:t>');
    expect(notes).not.toContain('<w:footnoteReference');
    expect(warnings).toEqual(['Word can\'t hold a note in a note, so your coauthors won\'t see [^2], [^4], which only other notes refer to. Refer to them in the text to have them in Word.']);
    expect((await convertDocx(docx)).markdown).toBe(paper);
  });

  test('is held for each of any number', async () => {
    const paper = NOTE + 'Seen {==b==}{>>c<<} on. '.repeat(300).trim() + '\n';
    expect((await convertDocx((await convertMdToDocx(paper)).docx)).markdown).toBe(paper);
  });

  test.each([
    ['stays in what it was in', 'See {--[^2]--}, **[^2]** and [l[^2] m](u).', undefined, undefined],
    ['is deleted with changes tracked', 'See[^2] on.', (xml: string) => xml.replace(/<w:r>((?:(?!<w:r>).)*)<w:t([^>]*)>(\[\^2\])<\/w:t><\/w:r>/s, '<w:del w:id="90" w:author="Bo" w:date="2026-01-05T15:00:00Z"><w:r>$1<w:delText$2>$3</w:delText></w:r></w:del>'), 'See{--[^2]--} on.'],
    ['is deleted', 'See[^2] on.', (xml: string) => xml.replace(/<w:t[^>]*>\[\^2\]<\/w:t>/, ''), 'See on.'],
    ['has text typed after it', 'See[^2] on.', (xml: string) => xml.replace('[^2]<', '[^2] here<'), 'See[^2] here on.'],
  ] as Array<[string, string, ((xml: string) => string)?, string?]>)('shows a reference as text, which %s', async (_name, note, edit, after) => {
    const end = '\n\n[^2]: Second.\n', { docx } = await convertMdToDocx(NOTE + note + end);
    if (edit) expect(await afterEdit(docx, edit, 'word/footnotes.xml')).toBe(NOTE + after + end);
    else expect((await convertDocx(docx)).markdown).toBe(NOTE + note + end);
  });

  test('stays with the text it\'s on where someone deletes that text\'s end', async () => {
    const { docx } = await convertMdToDocx(NOTE + 'Seen {==big cat==}{>>c<<} on.\n');
    expect(await afterEdit(docx, xml => xml.replace(/big cat<\/w:t><\/w:r>.*? on\.<\/w:t>/s, 'big.</w:t>'), 'word/footnotes.xml')).toBe(NOTE + 'Seen {>>c<<}big.\n');
  });

  // LibreOffice drops any bookmark at the end of a note, and in each but the
  // first any before its number, so the last paragraph of one that ends with a
  // comment starts with a mark of that, after the number
  test.each([
    'Seen {==b==}{>>c<<} {>>d<<}', 'Seen {++a {==b==}{>>c<<}++}', 'One.\n\n    **Seen** a {#1}b{/1}\n    {#1>>c<<}', 'Seen\n\n    | a | b |\n    |---|---|\n    | c | {==d==}{>>e<<} |',
    'Seen {>>c<<}', 'Seen {#1}b{/1}{#1>>c<<}', 'Seen {#1}b{/1} and {#1>>c<<}', 'Seen {#1}b{/1}{x}{#1>>c<<}', 'Seen {#lab}', 'See [file]()',
  ])('comes back where a note\'s end loses its marks: %s', async note => {
    const paper = 'A[^1] b[^2].\n\n[^1]: ' + note + '\n\n[^2]: ' + note.replaceAll('1', '2') + '\n', { docx } = await convertMdToDocx(paper);
    const written = (await convertDocx(docx)).markdown;
    expect(written).toContain('[^1]: ' + note + '\n');
    const atEnd = /(?:<w:bookmark(?:Start|End) [^>]*>)+(?=(?:<\/w:(?:ins|p|tc|tr|tbl)>)+<\/w:footnote>)/g;
    expect((await document(docx, 'word/footnotes.xml')).match(atEnd)).toHaveLength(2);
    const beforeNumber = /(?:<w:bookmark(?:Start|End) [^>]*>)+(?=<w:r>(?:(?!<\/w:r>).)*<w:footnoteRef\/>)/g;
    expect(await afterEdit(docx, xml => xml.replace(atEnd, '').replace(beforeNumber, ''), 'word/footnotes.xml', LIBREOFFICE)).toBe(written);
  });

  // LibreOffice adds "Copy 1" to the name of each mark in a note after the
  // first, in the language it's in, which Word keeps
  test.each([['English', '$1_Copy_1'], ['English, three times', '$1_Copy_1_Copy_1_Copy_1'], ['German', '$1_Kopie_1'], ['Italian', 'Copia_$1_1']])('comes back from later notes that LibreOffice saved in %s, before Word too', async (_language, name) => {
    const paper = 'A[^1] b[^2] c[^3].\n\n[^1]: x\n\n[^2]: Seen {==big cat==}{>>c<<}{>>d<<} and {>>e<<}\n\n[^3]: See[^4] {#a}that{/a} {#a>>f<<}\n\n[^4]: Fourth.\n', { docx } = await convertMdToDocx(paper);
    const renamed = (xml: string) => xml.replace(/(<w:footnote w:id="[23]")(.*?)(<\/w:footnote>)/gs, (_all, open: string, note: string, close: string) => open + note.replace(/(?<=w:name=")(_Md[^"]*)/g, name) + close);
    for (const saved of [LIBREOFFICE, undefined]) expect(await afterEdit(docx, renamed, 'word/footnotes.xml', saved)).toBe(paper);
  });

  test.each([undefined, LIBREOFFICE])('is gone where someone deletes it with its text at a note\'s end, in %s', async saved => {
    const { docx } = await convertMdToDocx(NOTE + 'Seen. {==cat==}{>>c<<}\n');
    expect(await afterEdit(docx, xml => xml.replace(/<w:bookmarkStart [^>]*_MdCommentS[^>]*><w:bookmarkEnd [^>]*><w:r><w:t[^>]*>cat<.*?(?=<\/w:p>)/s, ''), 'word/footnotes.xml', saved)).toBe(NOTE + 'Seen.\n');
  });

  // One Word has, and which LibreOffice gives a paraId of its own
  const without = (xml: string) => xml.replace(/ w14:paraId="[^"]*"/g, ''), others = (xml: string) => xml.replace(/ w14:paraId="[^"]*"/g, ' w14:paraId="01000000"');
  test.each([
    ['without paraIds', without, LIBREOFFICE, 'note'], ['with others', others, LIBREOFFICE, 'note'], ['edited in Word', xml => xml.replace('>note<', '>note, edited<'), undefined, 'note, edited'],
    ['edited in LibreOffice', xml => without(xml).replace('>note<', '>other<'), LIBREOFFICE, 'other'],
    ['with a paragraph more in Word', xml => xml.replace(/<w:p [^>]*>.*?<\/w:p>/s, '$&<w:p w14:paraId="0A000000"><w:r><w:t>More.</w:t></w:r></w:p>'), undefined, 'note\n\nMore.'],
  ] as Array<[string, Edit, string | undefined, string]>)('is on the text of the paper and of a note: %s', async (_name, edit, saved, text) => {
    const paper = (text: string) => 'A {#1}t{/1}{#1>>' + text + '<<}[^1].\n\n[^1]: a {#1}b{/1} c\n';
    expect(await afterEdit((await convertMdToDocx(paper('note'))).docx, edit, 'word/comments.xml', saved)).toBe(paper(text));
  });

  test('is gone from a note once someone deletes it in the text, though another says the same', async () => {
    const paper = 'A {#1}rate{/1}{#1>>@Bo | check<<} and {#2}model{/2}{#2>>@Bo | check<<}[^1].\n\n[^1]: n {#1}zz{/1} m\n';
    const gone = (xml: string) => xml.replace(/<w:comment(?:RangeStart|RangeEnd) w:id="0"\/>/g, '').replace(/<w:r>(?:(?!<\/w:r>).)*<w:commentReference w:id="0"\/><\/w:r>/s, '');
    expect(await afterEdit((await convertMdToDocx(paper)).docx, { 'word/document.xml': gone, 'word/comments.xml': xml => xml.replace(/<w:comment w:id="0".*?<\/w:comment>/s, '') })).toBe('A rate and {#2}model{/2}{#2>>@Bo | check<<}[^1].\n\n[^1]: n zz m\n');
  });

  // Whose text is in the note, though Word shows it on the paper's
  test.each(['n {#a}b{/a}{#a>>@Bo | one<<}{>>@Al | two<<} m', 'n {#a>>one<<}{>>two<<}{>>three<<}'])('has the replies to it in Word, written in a note: %s', async note => {
    const paper = 'A {#a}x{/a}[^1].\n\n[^1]: ' + note + '\n', { docx } = await convertMdToDocx(paper), text = await document(docx);
    const places = (kind: string) => Array.from(text.matchAll(new RegExp(`<w:comment${kind} w:id="(\\d+)"`, 'g')), ([, id]) => id), all = Array.from((await document(docx, 'word/comments.xml')).matchAll(/<w:comment w:id="(\d+)"/g), ([, id]) => id).sort();
    expect(all).toHaveLength(note.split('>>').length - 1);
    for (const kind of ['RangeStart', 'RangeEnd', 'Reference']) expect(places(kind).sort()).toEqual(all);
    const renamed = (xml: string) => xml.replace(/(paraId(?:Parent)?=")./g, '$1' + '7');
    expect(await afterEdit(docx, { 'word/comments.xml': renamed, 'word/commentsExtended.xml': renamed }, undefined, LIBREOFFICE)).toBe(paper);
  });

  test('is on the text of the paper and of a note, as another that says the same isn\'t', async () => {
    const paper = 'A {#1}t{/1}{#1>>@Bo (2026-01-05 10:00) | Why?<<} {#2}u{/2}{#2>>@Bo (2026-01-06 12:00) | Why?<<}[^1].\n\n[^1]: a {#2}b{/2} c\n';
    expect(await afterEdit((await convertMdToDocx(paper)).docx, without, 'word/comments.xml', LIBREOFFICE)).toBe(paper);
  });

  test('stays on its text where someone types after it, or presses Enter in it', async () => {
    const { docx } = await convertMdToDocx(NOTE + 'Seen {==big cat==}{>>c<<}\n');
    expect(await afterEdit(docx, xml => xml.replace(/<\/w:p>(?=<\/w:footnote><\/w:footnotes>)/, '<w:r><w:t xml:space="preserve"> on</w:t></w:r></w:p>'), 'word/footnotes.xml')).toBe(NOTE + 'Seen {==big cat==}{>>c<<} on\n');
    const enter = (xml: string) => xml.replace('big cat', 'big</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:t>cat');
    expect(await afterEdit(docx, enter, 'word/footnotes.xml')).toBe(NOTE + 'Seen {#1}big\n\n    cat{/1}\n    {#1>>c<<}\n');
    const text = 'The {#old}rate{/old} fell[^1].\n\n[^1]: ';
    expect(await afterEdit((await convertMdToDocx(text + 'Seen {==big cat==}{>>c<<}\n')).docx, enter, 'word/footnotes.xml')).toBe(text + 'Seen {#1}big\n\n    cat{/1}\n    {#1>>c<<}\n');
  });

  // Each with its own label and ID, whatever those of the notes and comments
  // Word doesn't have
  test('leaves its label and its ID to it', async () => {
    const { docx } = await convertMdToDocx('A[^1] b{>>q<<}.\n\n[^1]: See[^2] {#1}x{/1}{#1>>c<<}.\n\n[^2]: Second.\n\n[^3]: Unused.\n');
    const zip = await JSZip.loadAsync(docx);
    const note = '<w:footnote w:id="9"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> New.</w:t></w:r></w:p></w:footnote>';
    zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace('</w:footnotes>', note + '</w:footnotes>'));
    const overlapping = (id: number) => `<w:comment w:id="${id}" w:author=""><w:p><w:r><w:t>n${id}</w:t></w:r></w:p></w:comment>`;
    zip.file('word/comments.xml', (await zip.file('word/comments.xml')!.async('string')).replace('</w:comments>', overlapping(7) + overlapping(8) + '</w:comments>'));
    const runs = '<w:commentRangeStart w:id="7"/><w:r><w:t>one</w:t></w:r><w:commentRangeStart w:id="8"/><w:r><w:t>two</w:t></w:r><w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r><w:r><w:t>three</w:t></w:r><w:commentRangeEnd w:id="8"/><w:r><w:commentReference w:id="8"/></w:r>';
    const came = await afterEdit(await zip.generateAsync({ type: 'uint8array' }), xml => xml.replace(/(<\/w:p>)(?!.*<\/w:p>)/s, runs + '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="9"/></w:r>$1'));
    expect(came).toContain('[^1]: See[^2] {#1}x{/1}{#1>>c<<}.\n');
    expect(came).toContain('[^2]: Second.\n');
    expect(came).toContain('[^4]: New.\n');
    expect(came.match(/\{#1>>/g)).toHaveLength(1);
    expect((await convertDocx((await convertMdToDocx(came)).docx)).markdown).toBe(came);
  });

  test('stays the comment\'s alone where someone deletes the text it\'s on', async () => {
    const { docx } = await convertMdToDocx(NOTE + 'Seen {==b==}{>>c<<} on.\n');
    expect(await afterEdit(docx, xml => xml.replace(/<w:bookmarkStart [^>]*><w:bookmarkEnd [^>]*><w:r><w:t[^>]*>b<\/w:t><\/w:r>/, ''), 'word/footnotes.xml')).toBe(NOTE + 'Seen {>>c<<} on.\n');
  });
});

// Word moves the start of a comment, or a mark, out of a cell or a paragraph
// that starts with a field, as it writes a link that has a mark before it
test.each([
  ['a cell', '| h | i |\n|---|---|\n| c | {==a==}{>>c<<} b |\n', /(<w:tc>(?:(?!<w:tc>).)*?)(<w:commentRangeStart [^>]*>)/s],
  ['a row', '| h | i |\n|---|---|\n| {==a==}{>>c<<} b | c |\n', /(<w:tr>(?:(?!<w:tr>).)*?)(<w:commentRangeStart [^>]*>)/s],
  ['a table', 'x\n\n| {==a==}{>>c<<} b | i |\n|---|---|\n| b | c |\n', /(<w:tbl>(?:(?!<w:tbl>).)*?)(<w:commentRangeStart [^>]*>)/s],
])('keeps a comment that starts right before %s', async (_place, paper, from) => {
  for (const keepLayout of [undefined, false as const]) {
    const came = await afterEdit((await convertMdToDocx(paper, { keepLayout })).docx, xml => xml.replace(from, '$2$1'));
    expect(came.replace(/\| --- \| --- \|/, '|---|---|')).toBe(paper);
  }
});

// As Word wrote each, though no one edited it
test.each([
  ['a comment that ends between two equations', '{==a $x$==}{>>c<<}$y$\n', (xml: string) => xml.replace(/<\/m:oMath>(<w:commentRangeEnd [^>]*>)<w:r>.*?(<w:commentReference [^>]*>)<\/w:r>(<w:bookmarkStart [^>]*><w:bookmarkEnd [^>]*>)<m:oMath>/s, '$3$1<m:r><w:rPr><w:rStyle w:val="CommentReference"/><w:i/></w:rPr>$2</m:r>')],
  ['a matrix with text after it', '\\begin{bmatrix}\nc\n\\end{bmatrix}.\n', (xml: string) => xml.replace(/(<w:bookmarkStart [^>]*_MdWritten[^>]*><w:bookmarkEnd [^>]*>)<m:oMathPara>.*<\/m:oMathPara>/s, '<m:oMath><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/><m:ctrlPr><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr></m:ctrlPr></m:dPr><m:e><m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr><m:mr><m:e>$1<m:r><m:t xml:space="preserve"> c </m:t></m:r></m:e></m:mr></m:m></m:e></m:d></m:oMath>')],
])('puts back %s', async (_name, paper, edit) => {
  expect(await afterEdit((await convertMdToDocx(paper)).docx, edit)).toBe(paper);
});

// Word for the web leaves out spaces that are alone in a run of an equation
test.each([['as it leaves them', (xml: string) => xml], ['and Word then joins its runs', (xml: string) => xml.replace(/<m:r><m:t \/><\/m:r>/g, '').replace(/(?:<m:r><m:t>[^<]*<\/m:t><\/m:r>)+/g, runs => '<m:r><m:t>' + runs.replace(/<[^>]*>/g, '') + '</m:t></m:r>')]])('equations Word for the web saved are the paper\'s, %s', async (_name, then) => {
  const block = '$' + '$', paper = 'The $x = y$ of $z\t<\t1$ and $\\text{a b} = \\mathbf{c} d$.\n\n' + block + '\n\\begin{align*}\na &= b\n\\end{align*}\n' + block + '\n\nSo $a {++b++} = c$, $a = {==b==} + c$ and\n\n' + block + '\na {--b--} = c\n' + block + '\n', { docx } = await convertMdToDocx(paper);
  const saved = (xml: string) => then(xml.replace(/<m:t>[ \t\n]+<\/m:t>/g, '<m:t />'));
  expect(await afterEdit(docx, saved, undefined, 'Microsoft Word for the web')).toBe(paper);
  expect(await afterEdit(docx, xml => saved(xml).replace(/y(?=<\/m:t>)/, 'w'), undefined, 'Microsoft Word for the web')).toBe(paper.replace('x = y', 'x=w'));
  // A space someone changed isn't one of those
  const spaced = await convertMdToDocx('The $x\\,y = z$.\n');
  expect(await afterEdit(spaced.docx, saved, undefined, 'Microsoft Word for the web')).toBe('The $x\\,y = z$.\n');
  expect(await afterEdit(spaced.docx, xml => saved(xml).replace('\u2009', '\u2003'), undefined, 'Microsoft Word for the web')).toBe('The $x\u2003y=z$.\n');
});

// Each a file Word edited, with something Word wrote that isn't its rewriting
describe('what someone did in Word isn\'t undone', () => {
  const CHANGE = 'w:id="90" w:author="Bo" w:date="2026-01-05T15:00:00Z"', BLOCK = '$' + '$';
  const inField = (inside: string, after = '') => '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "u" </w:instrText></w:r>' + inside + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>$1<w:r><w:fldChar w:fldCharType="end"/>' + after + '</w:r>';
  test.each([
    ['a deletion of part of an equation', '$\\frac{a}{b}  c$ d\n', /<m:t>c<\/m:t>/, '<w:del ' + CHANGE + '>$&</w:del>', '$\\frac{a}{b}  {--c--}$ d\n'],
    ['an insertion around a displayed equation', BLOCK + 'x+y' + BLOCK + '\n', /<m:oMath>.*?<\/m:oMath>/s, '<w:ins ' + CHANGE + '>$&</w:ins>', BLOCK + '{++x+y++}' + BLOCK + '\n'],
    ['a bookmark in a displayed equation', BLOCK + 'x+y' + BLOCK + '\n', /<\/m:r>/, '$&<w:bookmarkStart w:id="99" w:name="_GoBack"/><w:bookmarkEnd w:id="99"/>', BLOCK + 'x+y' + BLOCK + '\n'],
    ['text pasted with properties for complex scripts', 'Pasted.\n', /<w:r>(?=<w:t[^>]*>Pasted)/, '<w:r><w:rPr><w:bCs/><w:iCs w:val="0"/></w:rPr>', 'Pasted.\n'],
    ['such text pasted into a heading, which isn\'t bold there', '# Pasted *it*\n', /<w:r>(?=<w:t[^>]*>Pasted)/, '<w:r><w:rPr><w:bCs w:val="0"/></w:rPr>', '# Pasted *it*\n'],
    ['a comment that starts in a link\'s field', 'A [b](u) {==c==}{>>d<<}\n', /<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>(.*?)(<w:commentRangeStart[^>]*>)/s, inField('$3') + '$2', 'A {==[b](u) c==}{>>d<<}\n'],
    ...['\\l "methods" "https://e.org/p" \\h', '\\l "methods" \\h "https://e.org/p"', '\\o "tip" "https://e.org/p" \\l "methods"', '\\t _blank \\l methods \\o "a \\"tip\\""'].map((code): [string, string, RegExp, string, string] => ['what someone typed in a link\'s field code, ' + code, '[b *c*](#methods)\n', /<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s, inField('').replace('"u"', code), `[b *c*](${code.includes('https') ? 'https://e.org/p' : ''}#methods)\n`]),
    ['a link\'s field code in pieces, one in the run that ends it', 'A [b](u) c\n', /<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s, inField('').replace('"u" ', '"https://e.org/p"').replace('<w:r><w:fldChar w:fldCharType="separate"', '<w:r><w:instrText xml:space="preserve"> \\l "q"</w:instrText><w:fldChar w:fldCharType="separate"'), 'A [b](https://e.org/p#q) c\n'],
    ['text typed in the run that ends a link\'s field', 'A [b](u) c\n', /<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s, inField('', '<w:t>, typed</w:t>'), 'A [b](u), typed c\n'],
  ])('%s', async (_name, paper, from, to, expected) => {
    expect(await afterEdit((await convertMdToDocx(paper)).docx, xml => xml.replace(from, to))).toBe(expected);
  });

  // Word displays an equation alone in its paragraph, and none beside text, and
  // makes one in a heading bold
  const inline = (xml: string) => xml.replace(/<m:oMathPara>(.*?)<\/m:oMathPara>/gs, '$1'), displayed = (xml: string) => xml.replace(/<m:oMath>.*?<\/m:oMath>/gs, '<m:oMathPara>$&</m:oMathPara>'), bold = (xml: string) => xml.replaceAll('<m:r>', '<m:r><m:rPr><m:sty m:val="bi"/></m:rPr>');
  test.each([
    ['displayed between two lines', 'The rate is\n' + BLOCK + '\nx\n' + BLOCK + '\nwhere it rose.\n', inline],
    ['alone in a cell', '| $x$ | b |\n|---|---|\n| c | $y$ |\n', displayed], ['in a heading', '# A $x$ and $y$\n', bold],
  ])('an equation someone edits, %s', async (_name, paper, rewritten) => {
    const { docx } = await convertMdToDocx(paper), edit = (xml: string) => xml.replace(/(<m:t[^>]*>)x</, '$1x+z<');
    expect(await afterEdit(docx, rewritten)).toBe(paper);
    const came = await afterEdit(docx, xml => edit(rewritten(xml)));
    expect(came).toBe(await afterEdit(docx, edit));
    expect(came).toBe(paper.replace('x\n', 'x+z\n').replace('$x$', '$x+z$'));
  });

  test('a link someone tracked adding to an equation displayed between two lines', async () => {
    const { docx } = await convertMdToDocx('The rate is\n' + BLOCK + '\nx+1\n' + BLOCK + '\nwhere it rose.\n'), added = (runs: string) => `<w:ins ${CHANGE}>${runs}</w:ins>`;
    const [start, end] = inField('').replace('"u"', '"https://e.org"').split('$1');
    for (const [edit, equation] of [[(xml: string) => xml, 'x+1'], [(xml: string) => xml.replace(/(<m:t[^>]*>)1</, '$12<'), 'x+2']] as const) {
      const came = await afterEdit(docx, xml => edit(inline(xml)).replace(/(<w:bookmarkStart [^>]*_MdWritten[^>]*><w:bookmarkEnd [^>]*>)(<m:oMath>)(.*?)<\/m:oMath>/s, (_all, mark: string, open: string, held: string) => added(start) + open + mark + held + '</m:oMath>' + added(end)));
      expect(came).toContain(`[$${equation}$](https://e.org)`);
    }
  });

  const lit = (xml: string) => inline(xml).replace(/<m:r>(?=<m:t)/g, '<m:r><w:rPr><w:highlight w:val="yellow"/></w:rPr>'), changed = (xml: string) => xml.replace(/(<m:t[^>]*>)1</, '$12<');
  test.each([
    ['on a line', 'The @ rose.\n'], ['between two lines', 'The\n@\nrose.\n'], ['in a cell', '| a @ b | c |\n|---|---|\n| d | e |\n'], ['in an item', '- The @ rose.\n'],
    ['with a comment on it', 'The {#1}@{/1}{#1>>c<<} rose.\n'], ['with one over it', '{#1}The @ rose.{/1}{#1>>c<<}\n'], ['with one from the paragraph before', '{#1}One.\n\nThe @ rose.{/1}\n{#1>>c<<}\n'],
    ['with one right after it', 'The @{==rose==}{>>c<<}.\n'], ['with one on nothing there', 'The @{#1}{/1}{#1>>c<<} rose.\n'], ['with one on a citation there', 'The @{==[@k] z==}{>>c<<}.\n'],
    ['with one on it in a cell', '| {#1}@{/1}{#1>>c<<} | c |\n|---|---|\n| d | e |\n'], ['with one over it in a note', 'A[^1].\n\n[^1]: {#1}The @ rose.{/1}{#1>>c<<}\n'], ['with one right after it in a note', 'A[^1].\n\n[^1]: The @{#1}{/1}{#1>>c<<} rose.\n'],
  ])('a highlight on, and an edit of, a displayed equation %s', async (place, paper) => {
    const equation = place === 'between two lines' ? BLOCK + '\nx+1\n' + BLOCK : BLOCK + 'x+1' + BLOCK, has = (own: string) => paper.replace('@ ', () => own + ' ').replace(/@(?=[\n{])/, () => own);
    const { docx } = await convertMdToDocx(has(equation)), part = paper.includes('[^1]') ? 'word/footnotes.xml' : 'word/document.xml';
    expect(await afterEdit(docx, inline, part)).toBe(has(equation));
    expect(await afterEdit(docx, xml => changed(inline(xml)), part)).toBe(has(equation.replace('1', '2')));
    expect(await afterEdit(docx, lit, part)).toBe(has('{==' + equation + '==}'));
    expect(await afterEdit(docx, xml => changed(lit(xml)), part)).toBe(has('{==' + equation.replace('1', '2') + '==}'));
  });

  // Which Word writes in each of its runs
  test.each([
    ['displayed on a line', `The ${BLOCK}{++x++}${BLOCK} rose.\n`, inline], ['displayed between two lines', `The\n${BLOCK}\nx{++y++}\n${BLOCK}\nrose.\n`, inline], ['a structure', `The ${BLOCK}{++x^{2}++}${BLOCK} rose.\n`, inline],
    ['alone in a cell', '| $x{--y--}$ | b |\n|---|---|\n| c | $x$ |\n', displayed], ['in a heading', '# A $x{++y++}$ b\n', bold],
    ...['{++@++}+x', '{--@--}x', '{++@++}', '{==@==}'].map((math): [string, string, Edit] => ['that starts with a matrix, ' + math, 'The $' + math.replace('@', '\\begin{pmatrix}a \\\\ b\\end{pmatrix}') + '$ is.\n', inline]),
  ])('an equation with tracked changes, %s', async (_name, paper, rewritten) => {
    const inRuns = (xml: string) => xml.replace(/<(w:ins|w:del)( [^>]*)>((?:<m:r>(?:(?!<\/m:r>).)*<\/m:r>)+)<\/\1>/gs, (_all, tag: string, credit: string, runs: string) => runs.replace(/<m:r>(.*?)<\/m:r>/gs, `<m:r><${tag}${credit}>$1</${tag}></m:r>`));
    // Some of which have nothing to rewrite
    expect(await afterEdit((await convertMdToDocx(paper)).docx, xml => rewritten(inRuns(xml)) + '\n')).toBe(paper);
  });

  test('who made a tracked change in an equation', async () => {
    const paper = (equation: string, credit: string) => `---\ntimezone: -05:00\n---\n\nSee ${equation.replace('@', () => credit)} below.\n`, credit = '{@Ann (2026-01-05 10:00)}';
    for (const equation of ['${++x^2++}@$', '$\\frac ab{++y++}@$', `${BLOCK}a{--b--}@${BLOCK}`, `${BLOCK}{++x^2++}@${BLOCK}`]) {
      expect(await afterEdit((await convertMdToDocx(paper(equation, credit))).docx, xml => xml.replace('below', 'above'))).toContain(credit);
    }
    // As where Ann rejects Bo's, and then makes the same one
    for (const equation of ['$x{++y++}+\\frac ab$', '${--x^2--}$', `${BLOCK}{--x^2--}${BLOCK}`]) {
      const { docx } = await convertMdToDocx(paper(equation, '').replace('See', '{++See++}{@Bo (2026-01-04 10:00)}'));
      expect(await afterEdit(docx, xml => xml.replaceAll('w:author="Unknown"', 'w:author="Ann" w:date="2026-01-05T15:00:00Z"'))).toContain(credit);
      expect(await afterEdit(docx, xml => xml.replace('below', 'above'))).toBe(paper(equation, '').replace('See', '{++See++}{@Bo (2026-01-04 10:00)}').replace('below', 'above'));
    }
  });

  // Whose mark doesn't say whether the paper displays it
  test('an equation with tracked changes that an older export wrote', async () => {
    const older = { 'docProps/custom.xml': (xml: string) => xml.replaceAll(/,\\"\${1,2}\\"(?=\])/g, '') }, edited = { ...older, 'word/document.xml': (xml: string) => xml.replace('>y<', '>z<') };
    for (const [start, end] of [[`One.\n\n${BLOCK}\n`, `\n${BLOCK}\n`], ['One $', '$ two.\n']]) {
      const { docx } = await convertMdToDocx(start + '\\frac ab{++y++}' + end);
      expect(await afterEdit(docx, older)).toBe(start + '\\frac ab{++y++}' + end);
      expect(await afterEdit(docx, edited)).toBe(start + '\\frac{a}{b}{++z++}' + end);
    }
    const matrix = 'See $\\begin{pmatrix}a \\\\ b\\end{pmatrix}{++x++}$ below.\n';
    expect(await afterEdit((await convertMdToDocx(matrix)).docx, { ...older, 'word/document.xml': xml => xml.replace('below', 'above') })).toBe(matrix.replace('below', 'above'));
  });

  // Which Word puts in the equation then
  test.each([
    ['the last character', '7', (xml: string, start: string, end: string) => xml.replace(end, '').replace(/<m:r>(?=<m:t[^>]*>1<)/, () => end + '<m:r>').replace('>1<', '>7<')],
    ['the last character, which has the reference in its run', '7', (xml: string, _start: string, end: string) => xml.replace(end, '').replace(/<m:r>(?=<m:t[^>]*>1<)/, () => end.replace('</m:r>', '')).replace('>1<', '>7<')],
    ['the first character', 'z', (xml: string, start: string) => xml.replace(start, '').replace(/>x<\/m:t><\/m:r>/, () => '>z</m:t></m:r>' + start)],
  ])('a comment on an equation where someone retypes %s', async (_name, typed, edit) => {
    for (const paper of [`The {#1}${BLOCK}x+1${BLOCK}{/1}{#1>>c<<} rose.\n`, `The {#1}${BLOCK}x+1${BLOCK}{/1} rose.\n{#1>>c<<}\n`, 'The {==$x+1$==}{>>c<<} rose.\n', 'The {==$a^{x+1}$==}{>>c<<} rose.\n', '| {==$x+1$==}{>>c<<} | b |\n|---|---|\n| c | d |\n']) {
      const { docx } = await convertMdToDocx(paper);
      const came = await afterEdit(docx, xml => {
        const [comment, start, end] = /(<w:commentRangeStart [^>]*>).*?(<w:commentRangeEnd .*?<w:commentReference [^>]*><\/w:r>)/s.exec(xml)!;
        return edit(inline(xml).replace(inline(comment), () => inline(comment).replace(end, () => end.replace('<w:r>', '<m:r>').replace('</w:r>', '</m:r>'))), start, end.replace('<w:r>', '<m:r>').replace('</w:r>', '</m:r>'));
      });
      expect(came).toBe(paper.replace(typed === '7' ? '+1' : 'x+', typed === '7' ? '+7' : 'z+'));
    }
  });

  test('a highlight on a displayed equation, with a comment on the link right after it', async () => {
    const { docx } = await convertMdToDocx(`The rate ${BLOCK}x+1${BLOCK}[b](https://e.org) {>>c<<}z.\n`);
    const both = (xml: string) => {
      const [comment, start] = /(<w:commentRangeStart [^>]*>).*?<w:commentReference [^>]*><\/w:r>/s.exec(xml)!;
      // Which Word starts in the link's field
      return lit(xml).replace(comment, '').replace(/<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s, inField(start).replace('"u"', '"https://e.org"') + comment.slice(start.length));
    };
    expect(await afterEdit(docx, both)).toBe(`The rate {==${BLOCK}x+1${BLOCK}==}{==[b](https://e.org)==}{>>c<<} z.\n`);
    expect(await afterEdit(docx, xml => changed(both(xml)))).toBe(`The rate {==${BLOCK}x+2${BLOCK}==}{==[b](https://e.org)==}{>>c<<} z.\n`);
  });

  test('a link from the paragraph before to an equation someone edits, displayed between two lines', async () => {
    const { docx } = await convertMdToDocx('One.\n\nThe rate\n' + BLOCK + '\nx+1\n' + BLOCK + '\nrose.\n'), [start, end] = inField('').replace('"u"', '"https://e.org"').split('$1');
    const came = await afterEdit(docx, xml => inline(xml).replace(/<w:r>(?=<w:t[^>]*>One)/, () => start + '<w:r>').replace('</m:oMath>', () => '</m:oMath>' + end).replace(/(<m:t[^>]*>)1</, '$12<'));
    expect(came).toMatch(/\[[^\]]*\$x\+2\$\]\(https:\/\/e\.org\)/);
  });

  test('an equation someone replaces with changes tracked, alone in a cell', async () => {
    const { docx } = await convertMdToDocx('| $x$ | b |\n|---|---|\n| c | d |\n');
    const came = await afterEdit(docx, xml => xml.replace(/<m:oMath>(.*?)<\/m:oMath>/s, `<m:oMathPara><w:del ${CHANGE}>$&</w:del><m:oMath><m:r><w:ins ${CHANGE.replace('90', '91')}><m:t>z</m:t></w:ins></m:r></m:oMath></m:oMathPara>`));
    expect(came).toMatch(/\{--[^{]*x/);
    expect(came).toMatch(/\{\+\+[^{]*z/);
  });

  test('a tracked change around an equation alone in a cell', async () => {
    const { docx } = await convertMdToDocx('| $x$ | b |\n|---|---|\n| c | d |\n');
    expect(await afterEdit(docx, xml => xml.replace(/<m:oMath>(.*?)<\/m:oMath>/s, '<m:oMathPara><w:ins ' + CHANGE + '><m:oMath>$1<m:r><m:t>+z</m:t></m:r></m:oMath></w:ins></m:oMathPara>'))).toContain('x+z');
  });

  // Which Markdown can't have on part of a displayed equation, or on one at all
  test.each([
    ['a highlight on part of', (xml: string) => xml.replace('<m:r>', '<m:r><w:rPr><w:highlight w:val="yellow"/></w:rPr>'), '${==x==}+1$'],
    ['a link on', (xml: string) => xml.replace(/<m:oMath>.*?<\/m:oMath>/s, inField('').replace('"u"', '"https://e.org"').replace('$1', () => '$&')), '[$x+1$](https://e.org)'],
  ])('%s an equation displayed between two lines', async (_name, edit, expected) => {
    const { docx } = await convertMdToDocx('The rate is\n' + BLOCK + '\nx+1\n' + BLOCK + '\nwhere it rose.\n');
    expect(await afterEdit(docx, xml => edit(inline(xml)))).toBe('The rate is\n' + expected + '\nwhere it rose.\n');
    expect(await afterEdit(docx, xml => edit(inline(xml)).replace(/(<m:t[^>]*>)1</, '$12<'))).toBe('The rate is\n' + expected.replace('1', '2') + '\nwhere it rose.\n');
  });

  // Whose mark Word has in it, before its text
  test('a link on an environment beside text', async () => {
    const { docx } = await convertMdToDocx('\\begin{align}\nx &= 1\n\\end{align} more\n');
    expect(await afterEdit(docx, inline)).toBe('\\begin{align}\nx &= 1\n\\end{align} more\n');
    const within = (xml: string) => inline(xml).replace(/(<w:bookmarkStart [^>]*_MdWritten[^>]*><w:bookmarkEnd [^>]*>)(<m:oMath>.*?)(?=<m:r>)/s, '$2$1');
    for (const saved of [inline, within]) expect(await afterEdit(docx, xml => saved(xml).replace(/<m:oMath>.*?<\/m:oMath>/s, inField('').replace('"u"', '"https://e.org"').replace('$1', () => '$&')))).toMatch(/^\[\$[^]*x &= 1[^]*\$\]\(https:\/\/e\.org\) more\n$/);
  });

  test('a comment on text in the run that has its reference', async () => {
    const { docx } = await convertMdToDocx('A {#1}{#2}{/1}{/2}{#1>>c<<}{#2>>d<<} b\n');
    const inRun = (xml: string) => xml.replace(/(<w:commentReference w:id="0"\/>)(<\/w:r>)/, '$1<w:t>text</w:t>$2');
    expect(await afterEdit(docx, inRun)).toMatch(/\{#2\}.*text.*\{\/2\}|\{==text==\}/);
  });

  test('an equation someone puts in the reference to a note Word can\'t have', async () => {
    const { docx } = await convertMdToDocx('A[^1].\n\n[^1]: See[^b] on.\n\n[^b]: Second.\n');
    expect(await afterEdit(docx, xml => xml.replace(/(<w:t[^>]*>)\[\^b\](<\/w:t><\/w:r>)/, '$1[^$2<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><w:r>$1b]$2'), 'word/footnotes.xml')).toContain('See[^$x$&#98;] on.');
  });

  // Each took time in the square of its size
  test('and long files are read in time', async () => {
    const styles = '<w:styles>' + Array.from({ length: 20_000 }, (_, k) => `<w:style w:type="paragraph" w:styleId="S${k}"><w:basedOn w:val="S${k + 1}"/><w:rPr><w:b/></w:rPr></w:style>`).join('') + '</w:styles>';
    expect(emphasizedStyles(styles).size).toBe(20_000);
    const { docx } = await convertMdToDocx('{++a++} b\n');
    const marked = (run: string) => Array.from({ length: 10_000 }, (_, k) => `<w:bookmarkStart w:id="${k + 100}" w:name="_MdChange_${k}"/><w:bookmarkEnd w:id="${k + 100}"/>` + run).join('');
    expect(await afterEdit(docx, xml => xml.replace(/(<w:ins [^>]*>)(.*?)(<\/w:ins>)/s, (_all, open: string, run: string, close: string) => open + marked(run) + close))).toBe('{++a++}'.repeat(10_000) + ' b\n');
    const typed = '<w:r><w:t>[^</w:t></w:r>' + '<w:r><w:t>x</w:t></w:r>'.repeat(20_000), { docx: noted } = await convertMdToDocx('A[^1].\n\n[^1]: See[^2] on.\n\n[^2]: Another.\n');
    expect(await afterEdit(noted, xml => xml.replace(/<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:t[^>]*>\[\^2\]<\/w:t><\/w:r>/s, typed), 'word/footnotes.xml')).toStartWith('A[^1].\n\n[^1]: See[^' + 'x'.repeat(20_000) + ' on.\n');
  });
});

describe('a tracked change made in Word', () => {
  const change = (attributes: string) => inPaper(xml => xml.replace('</w:p>', `<w:ins w:id="90" w:author="Bo" ${attributes}><w:r><w:t> New.</w:t></w:r></w:ins></w:p>`));
  const inPaper = async (edit: (xml: string) => string) => afterEdit((await convertMdToDocx('---\ntimezone: -05:00\n---\n\nText{++ too++}{@Ann (2026-01-05 10:00)}.\n')).docx, edit);

  test('has the time it was made, which Word gives in UTC beside its author\'s', async () => {
    expect(await change('w:date="2026-12-30T11:39:00Z" w16du:dateUtc="2026-12-30T16:39:00Z"')).toContain('{@Bo (2026-12-30 11:39)}');
    // An earlier Word gives only one, and export UTC's
    expect(await change('w:date="2026-12-30T16:39:00Z"')).toContain('{@Bo (2026-12-30 11:39)}');
  });
});

test('a list from 0 starts there in Word however often it saves it', async () => {
  const { docx } = await convertMdToDocx('0. a\n1. b\n\ntext\n\n0. c\n\n   3. d\n'), numbering = await document(docx, 'word/numbering.xml');
  // Word leaves out a w:startOverride of 0
  expect(numbering).not.toContain('<w:startOverride w:val="0"/>');
  expect(numbering.match(/<w:start w:val="0"\/>/g)).toHaveLength(2);
  expect(new Set(numbering.match(/<w:nsid w:val="[^"]*"/g)).size).toBe(4);
});

test('a table without a header row says so, as Word gives one that says nothing a header\'s look', async () => {
  const xml = await document((await convertMdToDocx('<table>\n<tr><td><b>a</b></td><td align="left">b</td></tr>\n</table>\n')).docx);
  expect(xml).toContain('<w:tblLook w:val="0000" w:firstRow="0"');
  expect(xml).toContain('<w:jc w:val="left"/><w:textAlignment w:val="baseline"/>');
});
