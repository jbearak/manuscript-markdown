import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { commentPrint, exportedCommentIds } from './block-layout';
import { asExported, copiesOf, isLibreOffice, isSavedAddress, keepsAddress, undoLibreOffice } from './libreoffice';
import { changedFiles } from '../test/round-trip';

// A paper with each thing LibreOffice writes otherwise, as export wrote it
// and LibreOffice 26.8 saved it: with no edits (`saved.docx`), then again
// (`saved-again.docx`), and with some (`edited.docx`, whose Markdown is
// `edited.md`). To make them again, export paper.md and open and save it in
// LibreOffice.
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

  test('comes back as it was where LibreOffice saved its own file again', async () => {
    // But for the rule right before the section break, which LibreOffice drops
    expect((await convertDocx(read('saved-again.docx'))).markdown).toBe(text('paper.md').replace('* * *\n\n<!-- landscape -->', '<!-- landscape -->'));
  });

  test('comes back with only its edits', async () => {
    expect((await convertDocx(read('edited.docx'))).markdown).toBe(text('edited.md'));
  });

  // Links, comments, notes and equations with nothing between them, which it
  // writes in one another, or, at the start of a link to a place, four times.
  // The edits delete four, seven, eleven, thirteen, fourteen, seventeen,
  // eighteen and twenty, type more after twelve, and New. over More., in
  // touching.docx (touching-edited.docx), or as LibreOffice saved it
  // (touching-edited-again.docx).
  test('comes back with only its edits where they touch what\'s beside them', async () => {
    expect((await convertDocx(read('touching-saved-again.docx'))).markdown).toBe(text('touching.md'));
    const edited = text('touching.md').replace('{==four==}', '').replace('[seven](#methods)', '').replace('{==[eleven](g.md#p)==}', '').replace('{==[thirteen](g.md#p)==}', '').replace('[fourteen](g.md)', '').replace('More.', 'New.')
      .replace('[seventeen](g.md#p)', '').replace('eighteen ', '').replace('[twenty](g.md#p)', '');
    // LibreOffice puts what's typed at the end of a link in it only once it saved the note there
    expect((await convertDocx(read('touching-edited.docx'))).markdown).toBe(edited.replace('[twelve](g.md)', '[twelve](g.md) more'));
    expect((await convertDocx(read('touching-edited-again.docx'))).markdown).toBe(edited.replace('twelve', 'twelve more'));
  });

  test.each([
    // Someone's comment on an equation that's the same as the one before it
    ['Pi [$a + b$](g.md#p)[$a + b$](g.md#q){==$a + b$==}{>>@Bo | New.<<} or [$a + b$](g.md#p) is $a + b$ end.', (xml: string) => xml.replace(/(>Pi .*?"end"\/>.*?"end"\/>.*?<w:bookmarkStart [^>]*"_MdWritten.*?<w:bookmarkEnd [^>]*\/>)(?!<w:bookmark)(.*?<\/m:oMath>.*?<\/m:oMath>)/s, '$1<w:commentRangeStart w:id="99"/>$2<w:commentRangeEnd w:id="99"/><w:r><w:commentReference w:id="99"/></w:r>')],
    // The equations of an earlier version's export, which have no marks
    ['Pi [$a+b$](g.md#p)[$a+b$](g.md#q)$a+b$ or [$a+b$](g.md#p) is $a+b$ end.', (xml: string) => xml.replace(/>Pi .*?<\/w:p>/s, paragraph => paragraph.replace(/<w:bookmarkStart [^>]*"_MdWritten[^>]*>/g, ''))],
    // A line end in the text after a deleted link
    ['Iota follows,  on its\\\nown.', (xml: string) => xml.replace(' on its own.</w:t>', ' on its</w:t><w:br/><w:t>own.</w:t>')],
    ['Iota follows,  on its‑own.', (xml: string) => xml.replace(' on its own.</w:t>', ' on its</w:t><w:noBreakHyphen/><w:t>own.</w:t>')],
  ])('comes back with an edit of its text in Word too: %s', async (paragraph, edit) => {
    const zip = await JSZip.loadAsync(read('touching-edited.docx')), xml = await zip.file('word/document.xml')!.async('string'), edited = edit(xml), comments = await zip.file('word/comments.xml')!.async('string');
    expect(edited).not.toBe(xml);
    zip.file('word/document.xml', edited);
    zip.file('word/comments.xml', comments.replace('</w:comments>', '<w:comment w:id="99" w:author="Bo"><w:p><w:r><w:t>New.</w:t></w:r></w:p></w:comment></w:comments>'));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown.split('\n\n')).toContain(paragraph);
  });

  // german.docx is german.md's, which LibreOffice in German opened and saved six times
  test('comes back as it was in another language, however many times it\'s opened and saved', async () => {
    expect((await convertDocx(read('german.docx'))).markdown).toBe(text('german.md'));
    // And with a note typed over in it, once Word saves its file
    const zip = await JSZip.loadAsync(read('german.docx')), notes = await zip.file('word/footnotes.xml')!.async('string'), [first, second] = notes.match(/<w:footnote .*?<\/w:footnote>/gs)!.slice(-2);
    zip.file('docProps/app.xml', '<Properties><Application>Microsoft Office Word</Application></Properties>');
    zip.file('word/footnotes.xml', notes.replace(second, '').replace(first, () => first + second.slice(0, second.indexOf('<w:footnoteRef/>')) + '<w:footnoteRef/></w:r><w:r><w:t> New.</w:t></w:r></w:p></w:footnote>'));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('second[^b] go to notes, and third[^b] to');
    expect(markdown).toContain('[^b]: New.');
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

// Links' addresses in a Word file, each with what LibreOffice wrote for it
const ADDRESSES: Array<[address: string, saved: string]> = [
  ['https://e.org', 'https://e.org/'], ['https://e.org/', 'https://e.org/'], ['http://E.org/A', 'http://E.org/A'], ['https://e.org?q=1', 'https://e.org/?q=1'], ['https://e.org#x', 'https://e.org/#x'],
  ['https://e.org/a%20b', 'https://e.org/a%20b'], ['https://e.org/%C3%A9', 'https://e.org/é'], ['https://xn--9ca.org/a', 'https://xn--9ca.org/a'], ['a.md', 'a.md'], ['./a.md', 'a.md'],
  ['../a.md', '../a.md'], ['a/../b.md', 'b.md'], ['a.xlsx?raw=1', './a.xlsx%3Fraw=1'], ['a.md#x', 'a.md#x'], ['#x', '#x'], ['#a%20b', '#a_b'], ['#a%41%2Db', '#aA-b'], ['#a%5cb%40', '#a\\b@'], ['#a%2fb%23', '#a%252Fb%2523'], ['#%c3%a9', '#%25C3%25A9'], ['a%2Cb.md', './a%2Cb.md'], ['a,b.md', 'a,b.md'],
  ['a(b).md', 'a(b).md'], ['a%20b.md', './a%20b.md'], ['mailto:a@b.org', 'mailto:a@b.org'], ['a@b.org', 'a@b.org'], ['ftp://e.org', 'ftp://e.org/'], ['C:/a/b.md', 'C:/a/b.md'],
  ['doi:10.1/x', 'doi:10.1/x'], ['https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0.CO;2-A', 'https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0.CO;2-A'],
  ['https://e.org/a?b=c&d=e', 'https://e.org/a?b=c&d=e'], ['https://e.org/a%7Cb', 'https://e.org/a%7Cb'], ['https://e.org/a~b', 'https://e.org/a~b'], ['https://e.org/%7Eb', 'https://e.org/%7Eb'],
  ['https://e.org:443/a', 'https://e.org:443/a'], ['http://e.org:80', 'http://e.org:80/'], ['https://e.org/a%2fb', 'https://e.org/a%2Fb'], ['https://e.org/%25zz', 'https://e.org/%25zz'],
  ['https://e.org/it\'s', 'https://e.org/it\'s'], ['https://e.org/%22q%22', 'https://e.org/%22q%22'], ['https://e.org/%5Bx%5D', 'https://e.org/%5Bx%5D'],
  ['https://e.org/%7Bx%7D', 'https://e.org/%7Bx%7D'], ['https://e.org/%5Ex', 'https://e.org/%5Ex'], ['https://e.org/%60x', 'https://e.org/%60x'], ['x.pdf#page=2', 'x.pdf#page=2'],
  ['https://e.org/a//b', 'https://e.org/a//b'], ['https://e.org/a/./b', 'https://e.org/a/b'], ['https://e.org/a/../b', 'https://e.org/b'], ['vscode://x/y', 'vscode://x/y'], ['command:x', 'command:x'],
  ['https://e.org/a%5Cb', 'https://e.org/a%5Cb'], ['docs/', 'docs/'], ['..', '../'], ['../', '../'], ['https://user@e.org/a', 'https://user@e.org/a'],
  ['https://e.org/a#b%20c', 'https://e.org/a#b%20c'], ['HTTPS://e.org/a', 'https://e.org/a'], ['www.e.org', 'www.e.org'], ['tel:+1', 'tel:+1'], ['a:b.md', 'a:b.md'],
  ['https://e.org/a%23b', 'https://e.org/a%23b'], ['https://e.org/a%26b', 'https://e.org/a%26b'], ['https://e.org/a%3Fb', 'https://e.org/a%3Fb'],
  ['https://e.org/a%20b?c=%2F', 'https://e.org/a%20b?c=%2F'], ['https://e.org/a?q=a%20b', 'https://e.org/a?q=a%20b'], ['https://e.org/a?q=%C3%A9', 'https://e.org/a?q=é'],
  ['https://e.org/a?q=%c3%a9', 'https://e.org/a?q=é'], ['https://e.org/a#%C3%A9', 'https://e.org/a#%C3%A9'], ['https://e.org/%E2%80%93x', 'https://e.org/–x'],
  ['https://e.org/%ff', 'https://e.org/%FF'], ['https://e.org/a%C3', 'https://e.org/a%C3'], ['https://e.org/a;b', 'https://e.org/a;b'], ['https://e.org/(a)', 'https://e.org/(a)'],
  ['https://e.org/a,b', 'https://e.org/a,b'], ['https://e.org/$a', 'https://e.org/$a'], ['https://e.org/a!b*c', 'https://e.org/a!b*c'], ['https://e.org/a=b', 'https://e.org/a=b'],
  ['https://E.ORG:8080/a', 'https://E.ORG:8080/a'], ['https://e.org/A/B', 'https://e.org/A/B'], ['https://e.org/a/', 'https://e.org/a/'], ['https://e.org/a/..', 'https://e.org/'],
  ['https://e.org/a/.', 'https://e.org/a/'], ['https://e.org/../a', 'https://e.org/a'], ['https://e.org/a/b/../../c', 'https://e.org/c'], ['https://e.org//a', 'https://e.org//a'],
  ['https://www.jstor.org/stable/10.2307/1973', 'https://www.jstor.org/stable/10.2307/1973'], ['https://e.org/a?', 'https://e.org/a?'], ['https://e.org/a#', 'https://e.org/a'],
  ['https://e.org/?', 'https://e.org/?'], ['https://e.org/a?b#c?d', 'https://e.org/a?b#c?d'], ['https://e.org/a?b=c%20d', 'https://e.org/a?b=c%20d'],
  ['https://e.org/a?b=c%7Cd', 'https://e.org/a?b=c%7Cd'], ['https://e.org/a?b=%5Bc%5D', 'https://e.org/a?b=%5Bc%5D'], ['https://e.org/a_b_c', 'https://e.org/a_b_c'],
  ['https://e.org/a%5Fb', 'https://e.org/a%5Fb'], ['https://e.org/%41', 'https://e.org/%41'], ['https://e.org/a%2Eb', 'https://e.org/a%2Eb'], ['https://e.org/%E6%97%A5%E6%9C%AC', 'https://e.org/日本'],
  ['https://e.org/%E6%97%A5', 'https://e.org/日'], ['a%23b.md', './a%23b.md'], ['a&b.md', 'a&b.md'], ['a+b.md', 'a+b.md'], ['a=b.md', 'a=b.md'], ['a;b.md', './a%3Bb.md'], ['%C3%A9.md', './é.md'],
  ['a/b%20c/d.md', 'a/b%20c/d.md'], ['a/b.md?x', 'a/b.md%3Fx'], ['../a%20b.md', '../a%20b.md'], ['../a%2Cb.md', '../a%2Cb.md'], ['../../a.md', '../../a.md'], ['a/./b.md', 'a/b.md'],
  ['a//b.md', 'a//b.md'], ['a/', 'a/'], ['a/b/../c.md', 'a/c.md'], ['a.md#b%20c', 'a.md#b%20c'], ['a.md#%C3%A9', 'a.md#%C3%A9'], ['a.md#a%20b', 'a.md#a%20b'], ['a%20b.md#c', './a%20b.md#c'],
  ['a%5Bb%5D.md', './a%5Bb%5D.md'], ['a%7Bb%7D.md', './a%7Bb%7D.md'], ['a\'b.md', 'a\'b.md'], ['a%7Cb.md', './a%7Cb.md'], ['a%5Eb.md', './a%5Eb.md'], ['A/B.md', 'A/B.md'], ['a.md#', 'a.md'],
  ['a~b.md', 'a~b.md'], ['a@b.md', 'a@b.md'], ['a!b.md', 'a!b.md'], ['(a).md', '(a).md'], ['a$b.md', 'a$b.md'], ['a*b.md', 'a*b.md'], ['#a_b', '#a_b'], ['#a-b', '#a-b'], ['#a.b', '#a.b'],
  ['#A', '#A'], ['#a,b', '#a,b'], ['#a(b)', '#a(b)'], ['#a:b', '#a%3Ab'], ['#a/b', '#a%2Fb'], ['#a?b', '#a%3Fb'], ['#a&b', '#a&b'], ['#a+b', '#a+b'], ['#%C3%A9', '#%25C3%25A9'],
  ['#a%2Cb', '#a%252Cb'], ['#abcdefghijabcdefghijabcdefghijabcdefghi%C3%A9-and-more', '#abcdefghijabcdefghijabcdefghijabcdefghi%'], ['#a%2Fb', '#a%252Fb'],
  ['#%E6%97%A5%E6%9C%AC', '#%25E6%2597%25A5%25E6%259C%25AC'], ['#r%C3%A9sum%C3%A9-of-the-things-we-did-in-the-year-2026', '#r%25C3%25A9sum%25C3%25A9-of-the-things-w'], ['#a%20b%20c', '#a_b_c'],
  ['#a%25zz', '#a%2525zz'], ['#_Toc1', '#_Toc1'], ['#-', '#-'], ['#1', '#1'], ['#a%22b', '#a"b'], ['#a\'b', '#a\'b'], ['#a%7Cb', '#a|b'], ['#a%5Bb%5D', '#a%255Bb%255D'], ['#a%7Bb%7D', '#a{b}'],
  ['#a%25b', '#a%2525b'],
];

describe('addresses LibreOffice writes otherwise', () => {
  test('are the paper\'s, and one that has no mark is as it was', () => {
    expect(ADDRESSES.filter(([address, saved]) => !isSavedAddress(saved, address))).toEqual([]);
    expect(ADDRESSES.filter(([address, saved]) => keepsAddress(address) !== (address === saved))).toEqual([]);
  });

  // As someone changed the link
  test.each([
    ['https://e.org/a/b', 'https://e.org/a%2Fb'], ['https://e.org/a?b', 'https://e.org/a%3Fb'], ['https://e.org/a#b', 'https://e.org/a%23b'], ['https://e.org/a&b', 'https://e.org/a%26b'], ['https://e.org/a/b', 'https://e.org/a%2fb'],
    ['https://e.org/b', 'https://e.org/a'], ['https://e.org/a', 'https://e.org'], ['http://e.org/a', 'https://e.org/a'], ['https://e.org/a', 'https://e.org/A'], ['b.md', 'a.md'], ['a.md', '../a.md'], ['#y', '#x'], ['a.md', 'a.md#x'], ['../docs/x.md', '/docs/x.md'], ['../../../docs/x.md', '/docs/x.md'],
  ])('%s is not %s', (address, written) => {
    expect(isSavedAddress(address, written)).toBe(false);
  });

  test('are the paper\'s from the disk\'s root where they lead to it from the Word file\'s folder alone', () => {
    const saved: Array<[string, string]> = [['../data/x.csv', '/w/in/data/x.csv'], ['sub/y%20z.csv', '/w/in/a b/sub/y%20z.csv'], ['q.md', '/w/in/a%20b/q.md'], ['../../../docs/a.md#rates', '/docs/a.md#rates'], ['../', '/w/in/'], ['../../data/é.csv%3Fraw=1', '/w/x/../data/%C3%A9.csv?raw=1']];
    expect(saved.filter(([address, written]) => !isSavedAddress(address, written, '/w/in/a b') || keepsAddress(written))).toEqual([]);
    expect(saved.filter(([address, written]) => isSavedAddress(address, written, '/w/other/folder/b') || isSavedAddress(address, written))).toEqual([]);
    expect(isSavedAddress('../docs/x.md', '/docs/x.md', '/w/in')).toBe(false);
    for (const own of ['/w/in/', './', '.', 'a/..']) expect(isSavedAddress('file:///w/in/', own, '/w/in')).toBe(true);
    expect(isSavedAddress('file:///w/in/', '../', '/w/in')).toBe(false);
  });

  test('come back from the disk\'s root', async () => {
    const markdown = '[Rates](/w/data/x.csv) here.\n', zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx), links = 'word/_rels/document.xml.rels';
    zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
    zip.file(links, (await zip.file(links)!.async('string')).replace('"/w/data/x.csv"', '"../data/x.csv"'));
    zip.file('word/document.xml', withLinksStyled(await zip.file('word/document.xml')!.async('string')));
    const saved = await zip.generateAsync({ type: 'uint8array' });
    expect((await convertDocx(saved, undefined, { folder: '/w/paper' })).markdown).toBe(markdown);
    expect((await convertDocx(saved, undefined, { folder: '/moved' })).markdown).toBe(markdown.replace('/w', '..'));
  });

  test('those of most links need no mark', () => {
    for (const address of ['https://doi.org/10.1080/00324728.2020.1234567', 'https://www.example.org/reports/2024/a_b-c.html?x=1&y=2#part', 'guide.md', '../docs/guide.md#rates', '#methods']) expect(keepsAddress(address)).toBe(true);
  });
});

/** As LibreOffice writes links, with a style on all their text */
const withLinksStyled = (xml: string) => xml.replace(/<w:hyperlink .*?<\/w:hyperlink>/gs, link => link.replace(/<w:r>(?:<w:rPr>(?!<w:rStyle)|(?!<w:rPr>))/g, run => '<w:r><w:rPr><w:rStyle w:val="Style3"/>' + (run === '<w:r>' ? '</w:rPr>' : '')));

/** `markdown` in Word, with a part of its file edited, as if LibreOffice had
 *  saved it, and back */
async function throughLibreOffice(markdown: string, edit: (xml: string) => string = xml => xml, application = 'LibreOffice/26.8'): Promise<string> {
  const zip = await JSZip.loadAsync((await convertMdToDocx(markdown, { authorName: 'Ann' })).docx);
  zip.file('docProps/app.xml', '<Properties><Application>' + application + '</Application></Properties>');
  const written = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', edit(application.startsWith('LibreOffice') ? withLinksStyled(written) : written));
  return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
}
// As LibreOffice has none of the tracked changes an equation is in
const withoutChangesOfEquations = (xml: string) => xml.replace(/<w:(ins|del)( [^>]*)>((?:(?!<\/w:\1>).)*<m:oMath>.*?)<\/w:\1>/gs, (_, tag: string, credit: string, held: string) =>
  held.split(/((?:<w:bookmark[^>]*>)*<m:oMath>.*?<\/m:oMath>)/s).map(part => part && (part.includes('<m:oMath>') ? part : '<w:' + tag + credit + '>' + part + '</w:' + tag + '>')).join(''));

describe('an edit in a file LibreOffice saved stays', () => {
  test.each([
    ['another letter', '$\\ell$', 'ℓ', 'l', '$l$'],
    ['another form of phi', '$\\phi$', 'ϕ', 'φ', '$\\varphi$'],
    ['another form of epsilon', '$\\epsilon$', 'ϵ', 'ε', '$\\varepsilon$'],
    ['text over a letter, not under it', '$\\underset{a}{x}$', /limLow/g, 'limUpp', '$\\overset{a}{x}$'],
    ['text under a letter, not a subscript', '$x_a$', /<(\/?)m:sSub>(.*?)(?=<)|<(\/?)m:sub>/g, (_: string, end?: string, held?: string, lim?: string) => end === undefined ? '<' + lim + 'm:lim>' : '<' + end + 'm:limLow>' + held, '$\\underset{a}{x}$'],
    ['a space in text', '$\\text{foreach} x$', 'foreach', 'for each', '$\\text{for each} x$'],
    ['more under an exponent', '$a+b^2$', /(<m:r><m:t>a<\/m:t><\/m:r><m:r><m:t>\+<\/m:t><\/m:r>)<m:sSup><m:e>/, '<m:sSup><m:e>$1', '${a+b}^2$'],
    ['more space in text', '$\\text{for each}$', 'for each', 'for  each', '$\\text{for  each}$'],
    ['one matrix made two', '$\\begin{matrix} a \\\\ b \\end{matrix}$', '</m:mr><m:mr>', '</m:mr></m:m><m:m><m:mr>', '$\\begin{matrix} a \\end{matrix}\\begin{matrix} b \\end{matrix}$'],
    ['a matrix\'s cell made a row', '$\\begin{matrix} a & b \\end{matrix}$', /(<m:mr><m:e>(?:(?!<\/m:e>).)*<\/m:e>)<m:e>/, '$1</m:mr><m:mr><m:e>', '$\\begin{matrix} a \\\\ b \\end{matrix}$'],
    ['another set of numbers', '$\\mathbb{R}$', /<m:rPr>.*?<\/m:rPr><m:t>R/, '<m:t>ℂ', '$ℂ$'],
    ['what a union is over', '$\\bigcup_{i} A$', '<m:t>i<', '<m:t>j<', '$\\bigcup_jA$'],
    ['a sign in a formula', '$a=b$', /<m:t>=</, '<m:t>≠<', '$a\\neq b$'],
  ])('%s', async (_name, markdown, from, to, expected) => {
    expect(await throughLibreOffice(markdown + '\n')).toBe(markdown + '\n');
    expect(await throughLibreOffice(markdown + '\n', xml => { const now = xml.replace(from, to as string); expect(now).not.toBe(xml); return now; })).toBe(expected + '\n');
  });
});

describe('an equation LibreOffice took out of a tracked change', () => {
  test.each([
    ['is in the one it was in', 'A {++one $x$ two++} b.\n'], ['at its start', 'A {++$x$ two++} b.\n'], ['at its end', 'A {--one $x$--} b.\n'], ['with another beside it', 'A {++one $x$ $y$++} b.\n'],
    ['is in neither beside it, where it was in none', 'A {--big --}$x${-- here--} b.\n'], ['nor in additions', 'A {++big ++}$x${++ here++} b.\n'], ['is in that of its kind', 'A {--one--}{++$x$ two++} b.\n'],
    ['is in that of its author, before it', 'A {++one $x$++}{@Ann (2026-01-05 10:00)}{++ two++}{@Bo (2026-01-05 11:00)} b.\n'], ['is in that of its author, after it', 'A {++one++}{@Ann (2026-01-05 10:00)}{++$x$ two++}{@Bo (2026-01-05 11:00)} b.\n'],
    ['is in that of its time', 'A {--one--}{@Ann (2026-01-05 10:00)}{--$x$ two--}{@Ann (2026-01-05 11:00)} b.\n'], ['is in the second of two alike', 'A {++one++}{++$x$ two++} b.\n'], ['is in the first of two alike', 'A {++one $x$++}{++ two++} b.\n'],
  ])('%s', async (_name, markdown) => {
    expect(await throughLibreOffice(markdown, withoutChangesOfEquations)).toBe(markdown);
  });

  test('stays out once someone rejects that and makes another beside it', async () => {
    expect(await throughLibreOffice('A {--one $x$--}{@Ann (2026-01-05 10:00)} two.\n', xml => xml.replace(/<\/?w:del\b[^>]*>/g, '').replace(/w:delText/g, 'w:t')
      .replace(/<w:r><w:t xml:space="preserve"> two\.<\/w:t><\/w:r>/, '<w:del w:id="9" w:author="Cy" w:date="2026-02-01T10:00:00Z"><w:r><w:delText> two</w:delText></w:r></w:del><w:r><w:t>.</w:t></w:r>')))
      .toMatch(/^A one \$x\$\{-- two--\}\{@Cy \([^)]*\)\}\.\n$/);
  });

  test('leaves the next equation where it is once it\'s deleted, though its mark stays', async () => {
    expect(await throughLibreOffice('A {++one $x$++}$y$ b.\n', xml => withoutChangesOfEquations(xml).replace(/<m:oMath><m:r><m:t>x<\/m:t><\/m:r><\/m:oMath>/, ''))).toBe('A {++one ++}$y$ b.\n');
  });

  test('stays out once someone accepts the change', async () => {
    expect(await throughLibreOffice('A {++one $x$ two++} b.\n', xml => xml.replace(/<\/?w:ins\b[^>]*>/g, ''))).toBe('A one $x$ two b.\n');
  });
});

test('code in a link is code, where the paper has code unshaded', async () => {
  const markdown = '---\ncode-background-color: none\n---\n\nSee [the `x` file](https://e.org/a).\n';
  expect(await throughLibreOffice(markdown, xml => xml.replace('<w:rStyle w:val="CodeChar"/>', '<w:rStyle w:val="Style3"/><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>'))).toBe(markdown);
});

// As LibreOffice writes a link to a place in a page
const asCutLink = (xml: string) => xml.replace(/<w:hyperlink r:id="[^"]*">(.*?)<\/w:hyperlink>/s, (_, held: string) => {
  const run = (inside: string, look = '') => '<w:r><w:rPr><w:rStyle w:val="Style3"/>' + look + '</w:rPr>' + inside + '</w:r>', character = (type: string) => run('<w:fldChar w:fldCharType="' + type + '"/>');
  const styled = held.replace(/<w:r>(?:<w:rPr>(.*?)<\/w:rPr>)?(<w:t.*?)<\/w:r>/g, (_run, look: string | undefined, text: string) => run(text, look?.includes('<w:i/>') ? '<w:i/>' : '')).replace(/<m:oMath>/g, run('') + '$&'), end = styled.indexOf('</w:r>') + 6;
  return character('begin') + run('<w:instrText> HYPERLINK "https://e.org/p" \\l "a"</w:instrText>') + character('separate') + styled.slice(0, end) + character('end') + styled.slice(end);
});

test.each([['A [a $x$ b](https://e.org/p#a) c.\n'], ['A [a $x$](https://e.org/p#a) c.\n'], ['A [a b](https://e.org/p#a)$x$ c.\n'], ['A [a *b* c](https://e.org/p#a) *d* e.\n'], ['A [a $x$ $y$](https://e.org/p#a) $z$ e.\n']])('the link LibreOffice cut short in %s', async markdown => {
  expect(await throughLibreOffice(markdown, xml => { const now = asCutLink(xml); expect(now).not.toBe(xml); return now; })).toBe(markdown);
});

test('equations in each other\'s limits take time by their number', async () => {
  let equation = 'x';
  for (let k = 0; k < 28; k++) equation = '\\overset{' + equation + '}{x}';
  expect(await throughLibreOffice('$' + equation + '$\n', xml => { expect(xml.split('<m:limUpp>').length).toBe(29); return xml; })).toBe('$' + equation + '$\n');
}, 5000);

// A mark stays before what's typed right before its piece, in either program
test.each(['LibreOffice/26.8', 'Microsoft Office Word'])('text typed right before a piece leaves it as the paper has it, in %s', async application => {
  const typed = (markdown: string) => throughLibreOffice(markdown, xml => {
    const now = xml.replace(/(<w:t[^>]*>A word )<\/w:t><\/w:r>((?:<w:bookmark(?:Start|End)[^>]*>)*)/, '$1</w:t></w:r>$2<w:r><w:t xml:space="preserve">now </w:t></w:r>');
    expect(now).not.toBe(xml);
    return now;
  }, application);
  for (const piece of ['[a](g.md "t")', '[a *b*](g.md#p "t")', '<https://e.org/a>', '$a + b$', '[^n]', '[a][r]', '![a](test/fixtures/libreoffice/chart.png){width=1in}']) {
    const rest = piece === '[^n]' ? '\n\n[^n]: A note.' : piece === '[a][r]' ? '\n\n[r]: https://e.org/r' : '';
    expect(await typed('A word ' + piece + ' end.' + rest + '\n')).toBe('A word now ' + piece + ' end.' + rest + '\n');
  }
  // Not the next one's, whose address is another
  expect(await throughLibreOffice('A [a](g.md "t") or [b](h.md) end.\n', xml => xml.replace(/<w:hyperlink[^>]*>.*?<\/w:hyperlink>/s, ''), application)).toBe('A  or [b](h.md) end.\n');
  // Nor one to the same address
  expect(await throughLibreOffice('A [a](g.md "t") or [b](g.md) end.\n', xml => xml.replace(/<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s, '$1'), application)).toBe('A a or [b](g.md) end.\n');
});

// Its text stays, after its mark, with other links between or none
test('a link someone takes off its text leaves its title to no other link to the same address', async () => {
  const unlinked = (count: number) => (xml: string) => { let k = 0; return xml.replace(/<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/gs, (link, text: string) => k++ < count ? text : link); };
  for (const application of ['LibreOffice/26.8', 'Microsoft Office Word']) {
    expect(await throughLibreOffice('See [the report](r.pdf "Draft") and [the results](r.pdf).\n', unlinked(1), application)).toBe('See the report and [the results](r.pdf).\n');
    expect(await throughLibreOffice('See [the report](r.pdf "Draft"), [more](a.pdf) and [the results](r.pdf).\n', unlinked(2), application)).toBe('See the report, more and [the results](r.pdf).\n');
  }
  // Nor to one LibreOffice writes the same
  for (const [first, second, saved] of [['https://e.org', 'https://e.org/', 'https://e.org/'], ['./g.md', 'g.md', 'g.md'], ['#a%20b', '#a_b', '#a_b'], ['/w/data/x.csv', '../data/x.csv', '../data/x.csv']]) {
    const zip = await JSZip.loadAsync((await convertMdToDocx('See [the report](' + first + ' "Draft") and [the results](' + second + ').\n')).docx), links = 'word/_rels/document.xml.rels';
    zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
    zip.file(links, (await zip.file(links)!.async('string')).replaceAll('Target="' + first + '"', 'Target="' + saved + '"'));
    zip.file('word/document.xml', withLinksStyled(unlinked(1)(await zip.file('word/document.xml')!.async('string'))));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }), undefined, { folder: '/w/paper' })).markdown).toBe('See the report and [the results](' + second + ').\n');
  }
  // Nor in a file of an export that gave the second no mark of its own
  const zip = await JSZip.loadAsync((await convertMdToDocx('See [the report](r.pdf "Draft") and [the results](r.pdf).\n')).docx), xml = unlinked(1)(await zip.file('word/document.xml')!.async('string')), properties = await zip.file('docProps/custom.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:bookmarkStart [^>]*"_MdWritten1_1"[^>]*>/, ''));
  zip.file('docProps/custom.xml', properties.replace(/,(?:&quot;|")own(?:&quot;|"):true/, ''));
  expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('See the report and [the results](r.pdf).\n');
});

test('a citation right after one import would write the same has a mark of its own', async () => {
  const xml = await (await JSZip.loadAsync((await convertMdToDocx('A [@a;@b] or [@a; @b] or [@a; @b].\n', { bibtex: '@book{a, title={A}}\n@book{b, title={B}}' })).docx)).file('word/document.xml')!.async('string');
  expect(xml.match(/_MdWritten\d+_\d+/g)).toHaveLength(3);
});

// A paper whose notes are referred to again, as LibreOffice saves it: with
// other numbers, _Copy_1 after the marks in the second, and none around its number
describe('a note and what refers to it again', () => {
  const PAPER = 'A[^a] b[^b] c[^b] d[^a] end.\n\n[^a]: Note a.\n\n[^b]: Note b.\n';
  const note = (id: number, mark: string, text: string) => '<w:footnote w:id="' + id + '"><w:p><w:r><w:footnoteRef/></w:r>' + (mark ? '<w:bookmarkStart w:id="9' + id + '" w:name="' + mark + '"/><w:bookmarkEnd w:id="9' + id + '"/>' : '') + '<w:r><w:t xml:space="preserve"> ' + text + '</w:t></w:r></w:p></w:footnote>';
  const reference = (id: number) => '<w:r><w:footnoteReference w:id="' + id + '"/></w:r>';
  async function saved(notes: string[], edit: (xml: string) => string = xml => xml, application = 'LibreOffice/26.8'): Promise<string> {
    const zip = await JSZip.loadAsync((await convertMdToDocx(PAPER)).docx);
    zip.file('docProps/app.xml', '<Properties><Application>' + application + '</Application></Properties>');
    zip.file('word/document.xml', edit((await zip.file('word/document.xml')!.async('string')).replace(/(<w:footnoteReference w:id=")(\d)/g, (_, start: string, id: string) => start + (Number(id) + 1))));
    zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:footnote w:id=.*<\/w:footnote>/s, notes.join('')));
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  }
  const A = note(2, '_MdNote1', 'Note a.'), B = note(3, '_MdNote2_Copy_1', 'Note b.');
  const later = (xml: string) => xml.replace(/(<w:footnoteReference w:id=")(\d)/g, (_, start: string, id: string) => start + (Number(id) + 1));

  test('come back as they were', async () => { expect(await saved([A, B])).toBe(PAPER); });

  test('are the original, not a copy of it someone pasted before it and changed', async () => {
    const pasted = (xml: string) => later(xml).replace('<w:r><w:t>A</w:t></w:r>', reference(2) + '$&'), copy = '[^1]' + PAPER.replace('[^a]: Note a.', '[^1]: A copy.\n\n[^a]: Note a.');
    expect(await saved([note(2, '_MdNote2_Copy_1_Copy_1', 'A copy.'), note(3, '_MdNote1', 'Note a.'), note(4, '_MdNote2_Copy_1', 'Note b.')], pasted)).toBe(copy);
    // Once it's saved again, the first keeps its name and the others get one more
    expect(await saved([note(2, '_MdNote2_Copy_1_Copy_1', 'A copy.'), note(3, '_MdNote1_Copy_1', 'Note a.'), note(4, '_MdNote2_Copy_1_Copy_1', 'Note b.')], pasted)).toBe(copy);
    expect(await saved([note(2, '_MdNote2_Copy_1_Copy_1', 'A copy.'), note(3, '_MdNote1_Copy_1_Copy_1_Copy_1', 'Note a.'), note(4, '_MdNote2_Copy_1_Copy_1_Copy_1_Copy_1', 'Note b.')], pasted)).toBe(copy);
  });

  test('stay the note\'s where someone typed over all of it, its mark too', async () => {
    expect(await saved([A, note(3, '', 'All new.')])).toBe(PAPER.replace('Note b.', 'All new.'));
  });

  test('keep a note\'s label where someone moved another\'s text into it, and go there with it', async () => {
    const both = note(2, '_MdNote1', 'Note a.').replace('</w:p>', '<w:bookmarkStart w:id="99" w:name="_MdNote2_Copy_1"/><w:bookmarkEnd w:id="99"/><w:r><w:t xml:space="preserve"> Note b.</w:t></w:r></w:p>');
    expect(await saved([both], xml => xml.replace(/<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>/s, ''))).toBe('A[^a] b c[^a] d[^a] end.\n\n[^a]: Note a. Note b.\n');
  });

  // In Word, whose bookmark around a note's number says which one a cross-reference goes to
  test('go to their note where someone moved its text into another and wrote more there', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A[^a] B[^b] C[^b].\n\n[^a]: One.\n\n[^b]: Two.\n')).docx), xml = await zip.file('word/footnotes.xml')!.async('string');
    const [moved] = /<w:bookmarkStart [^>]*"_MdNote2"[^>]*>.*?(?=<\/w:p>)/s.exec(xml)!;
    for (const text of [' New.', '']) {
      zip.file('word/footnotes.xml', xml.replace(moved, text && '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r>').replace(/(?<=One\.<\/w:t><\/w:r>)/, moved));
      expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('A[^a] B[^b] C[^b].\n\n[^a]: One. Two.\n\n[^b]:' + text + '\n');
    }
  });

  // Its mark goes with the first of its text, and what else says which it is stays
  test('go to their note, which keeps its label, where someone moved the start of its text into another or swapped two', async () => {
    const moved = '<w:bookmarkStart w:id="99" w:name="_MdNote2_Copy_1"/><w:bookmarkEnd w:id="99"/><w:r><w:t xml:space="preserve"> Note b.</w:t></w:r>', edited = (text: string) => PAPER.replace(': Note b.', ': Rest.').replace('Note a.', text);
    expect(await saved([note(2, '_MdNote1', 'Note a.').replace('</w:p>', moved + '</w:p>'), note(3, '', 'Rest.')])).toBe(edited('Note a. Note b.'));
    expect(await saved([note(2, '_MdNote1', 'Note a.').replace('<w:bookmarkStart', moved + '$&'), note(3, '', 'Rest.')])).toBe(edited('Note b. Note a.'));
    // With the bookmark that was around its number, which LibreOffice puts in the text
    const bookmark = '<w:bookmarkStart w:id="98" w:name="_Ref100000002"/><w:bookmarkEnd w:id="98"/>';
    expect(await saved([note(2, '_MdNote1', 'Note a.').replace('</w:p>', bookmark + moved + '</w:p>'), note(3, '', 'Rest.')])).toBe(edited('Note a. Note b.'));
    // Or over the start of the other's
    expect(await saved([note(2, '', 'Rest.'), note(3, '_MdNote1', 'Note a. More.')])).toBe(PAPER.replace('Note a.', 'Rest.').replace('Note b.', 'Note a. More.'));
    const zip = await JSZip.loadAsync((await convertMdToDocx('A[^a] B[^b] C[^b].\n\n[^a]: One.\n\n[^b]: Two.\n')).docx), xml = await zip.file('word/footnotes.xml')!.async('string');
    const [one, two] = [1, 2].map(id => new RegExp('<w:bookmarkStart [^>]*"_MdNote' + id + '"[^>]*>.*?(?=</w:p>)', 's').exec(xml)![0]);
    zip.file('word/footnotes.xml', xml.replace(one, '\0').replace(two, one).replace('\0', two));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('A[^a] B[^b] C[^b].\n\n[^a]: Two.\n\n[^b]: One.\n');
  });

  test('are left as they were, not another note\'s, where it was deleted', async () => {
    const deleted = PAPER.replace('b[^b]', 'b').replace('\n[^b]: Note b.\n', '');
    expect(await saved([A], xml => xml.replace(/<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>/s, ''))).toBe(deleted);
  });

  const without = (id: number) => (xml: string) => xml.replace(new RegExp('<w:r>(?:(?!</w:r>).)*<w:footnoteReference w:id="' + id + '"/></w:r>', 's'), '');
  test.each(['LibreOffice/26.8', 'Microsoft Office Word'])('keep their label where every note was deleted, in %s', async application => {
    expect(await saved([], xml => without(2)(without(3)(xml)), application)).toBe('A b c[^b] d[^a] end.\n');
    // And where someone added another, which takes neither's
    const added = (xml: string) => without(2)(without(3)(xml)).replace(' end.', reference => ' new' + reference).replace(/<w:r><w:t[^>]*> new end/, ref => '<w:r><w:footnoteReference w:id="2"/></w:r>' + ref);
    expect(await saved([note(2, '', 'New.')], added, application)).toBe('A b c[^b] d[^a][^1] new end.\n\n[^1]: New.\n');
  });

  test('give their label to no note someone added once they\'re deleted, but keep theirs where a program dropped every mark', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('One[^b] two.\n\n[^b]: Note b.\n')).docx), unmarked = (xml: string) => xml.replace(/<w:bookmark(?:Start|End)[^>]*>/g, '');
    zip.file('word/footnotes.xml', unmarked(await zip.file('word/footnotes.xml')!.async('string')));
    const body = await zip.file('word/document.xml')!.async('string'), back = async (xml: string) => {
      zip.file('word/document.xml', xml);
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    };
    const [reference] = /<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference[^>]*><\/w:r>/s.exec(body)!;
    expect(await back(body.replace(reference, '').replace('</w:p>', reference + '</w:p>'))).toBe('One two.[^1]\n\n[^1]: Note b.\n');
    expect(await back(unmarked(body))).toBe('One[^b] two.\n\n[^b]: Note b.\n');
  });

  test('are the original, not a copy of it, though it\'s the first note now', async () => {
    const pasted = (xml: string) => without(2)(xml).replace(/(<w:footnoteReference w:id=")3/, '$12').replace(/( end\.<\/w:t><\/w:r>)/, '$1' + reference(3));
    const notes = (marks: string[]) => [note(2, marks[0], 'Note b.'), note(3, marks[1], 'Note b. A changed copy.')], back = 'A b[^b] c[^b] d[^a] end.[^1]\n\n[^1]: Note b. A changed copy.\n\n[^b]: Note b.\n';
    expect(await saved(notes(['_MdNote2_Copy_1', '_MdNote2_Copy_1_Copy_1']), pasted)).toBe(back);
    // By the paper's mark before its reference, which a copy's has a suffix over, however many their own have
    for (const marks of [['_MdNote2_Copy_1_Copy_1', '_MdNote2_Copy_1_Copy_1'], ['_MdNote2_Copy_1_Copy_1', '_MdNote2_Copy_1']]) expect(await saved(notes(marks), pasted)).toBe(back);
    // But one that's moved, with a copy put after that mark, is the one with fewer
    const moved = await saved([A, note(3, '_MdNote2_Copy_1_Copy_1', 'Note b. A changed copy.'), note(4, '_MdNote2_Copy_1', 'Note b.')], xml => xml.replace(/( end\.<\/w:t><\/w:r>)/, '$1' + reference(4)));
    expect(moved).toBe('A[^a] b[^1] c[^b] d[^a] end.[^b]\n\n[^1]: Note b. A changed copy.\n\n[^a]: Note a.\n\n[^b]: Note b.\n');
    // And with no mark there, of as many suffixes, the later, as only a copy that was the first note has no more
    const swapped = await saved([note(2, '', 'New.'), note(3, '_MdNote2_Copy_1_Copy_1', 'Note b. A changed copy.'), note(4, '_MdNote2_Copy_1_Copy_1', 'Note b.')],
      xml => without(2)(xml).replace(/<w:bookmarkStart [^>]*"_MdWritten[^>]*>/g, '').replace(/(<w:footnoteReference w:id=")3/, '$14').replace('<w:r><w:t>A</w:t></w:r>', reference(2) + '$&' + reference(3)));
    expect(swapped).toBe('[^1]A[^2] b[^b] c[^b] d[^a] end.\n\n[^1]: New.\n\n[^2]: Note b. A changed copy.\n\n[^b]: Note b.\n');
  });

  test('are the original, not a copy of it right beside it, once LibreOffice saved the file more', async () => {
    // Right before the first note, whose name the copy keeps as the original's grows
    const first = [note(2, '_MdNote1_Copy_1', 'A changed copy.'), note(3, '_MdNote1_Copy_1_Copy_1_Copy_1', 'Note a.'), note(4, '_MdNote2_Copy_1_Copy_1_Copy_1', 'Note b.')];
    expect(await saved(first, xml => later(xml).replace(/(<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>)/s, reference(2) + '$1'))).toBe('A[^1][^a] b[^b] c[^b] d[^a] end.\n\n[^1]: A changed copy.\n\n[^a]: Note a.\n\n[^b]: Note b.\n');
    // Right after one, whose names it cuts at 40 characters, the copy's first
    const four = '_MdNote2_Copy_1_Copy_1_Copy_1_Copy_1', pasted = (xml: string) => xml.replace(/<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>/s, '$&' + reference(4));
    for (const marks of [[four, four + '_Cop'], [four + '_Cop', four + '_Co1']]) expect(await saved([A, note(3, marks[0], 'Note b.'), note(4, marks[1], 'A changed copy.')], pasted)).toBe('A[^a] b[^b][^1] c[^b] d[^a] end.\n\n[^1]: A changed copy.\n\n[^a]: Note a.\n\n[^b]: Note b.\n');
  });

  test('go to no note someone put in Word where they deleted theirs, but to the one they moved its text to', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A[^a] B[^b] C[^b] D[^a].\n\n[^a]: One.\n\n[^b]: Two.\n')).docx), xml = await zip.file('word/footnotes.xml')!.async('string');
    const [moved] = /<w:bookmarkStart [^>]*"_MdNote2"[^>]*>.*?(?=<\/w:p>)/s.exec(xml)!, back = async (notes: string) => {
      zip.file('word/footnotes.xml', notes.replace(/<w:footnote w:id="2".*?<\/w:footnote>/s, note(2, '', 'New.')));
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    };
    expect(await back(xml)).toBe('A[^a] B[^1] C[^b] D[^a].\n\n[^1]: New.\n\n[^a]: One.\n');
    expect(await back(xml.replace(/(?<=One\.<\/w:t><\/w:r>)/, moved))).toBe('A[^a] B[^1] C[^a] D[^a].\n\n[^1]: New.\n\n[^a]: One. Two.\n');
  });

  test('go to the note someone typed over in LibreOffice, which drops their bookmark, once Word saves its file', async () => {
    const zip = await JSZip.loadAsync(read('saved.docx')), notes = await zip.file('word/footnotes.xml')!.async('string'), all = notes.match(/<w:footnote .*?<\/w:footnote>/gs)!, same = all.filter(each => each.includes('The same text.'))[0];
    zip.file('docProps/app.xml', '<Properties><Application>Microsoft Office Word</Application></Properties>');
    zip.file('word/footnotes.xml', notes.replace(same, same.replace(/<w:bookmark[^>]*>/g, '').replace('The same text.', 'New.')));
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(markdown).toContain('births[^same] per person,[^same] and counts[^twin]');
    expect(markdown).toContain('[^same]: New.');
  });

  test('go to the note someone typed over whole in Word, its number too, wherever its reference is', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A[^a] B[^b] C[^b] D[^a] E.\n\n[^a]: One.\n\n[^b]: Two.\n')).docx), body = await zip.file('word/document.xml')!.async('string');
    for (const text of ['New.', '']) {
      zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:footnote w:id="2".*?<\/w:footnote>/s, '<w:footnote w:id="2"><w:p>' + (text && '<w:r><w:t>' + text + '</w:t></w:r>') + '</w:p></w:footnote>'));
      for (const moved of [false, true]) {
        const [reference] = /<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="2"[^>]*><\/w:r>/s.exec(body)!;
        zip.file('word/document.xml', moved ? body.replace(reference, '').replace('</w:p>', reference + '</w:p>') : body);
        expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe((moved ? 'A[^a] B C[^b] D[^a] E.[^b]' : 'A[^a] B[^b] C[^b] D[^a] E.') + '\n\n[^a]: One.\n\n[^b]:' + (text && ' ') + text + '\n');
      }
    }
  });

  test('go to the only note, which someone typed over whole in Word, its number too, and moved', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A[^a] B[^a] C.\n\n[^a]: One.\n')).docx), body = await zip.file('word/document.xml')!.async('string'), [reference] = /<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="1"[^>]*><\/w:r>/s.exec(body)!;
    zip.file('word/document.xml', body.replace(reference, '').replace('</w:p>', reference + '</w:p>'));
    zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:footnote w:id="1".*?<\/w:footnote>/s, '<w:footnote w:id="1"><w:p><w:r><w:t>New.</w:t></w:r></w:p></w:footnote>'));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('A B[^a] C.[^a]\n\n[^a]: New.\n');
  });

  test('are the original someone typed over, not the copy they pasted of it before', async () => {
    const pasted = (xml: string) => xml.replace(/( end\.<\/w:t><\/w:r>)/, '$1' + reference(5));
    expect(await saved([A, note(3, '', 'New.'), note(4, '_MdNote3_Copy_1', 'Note c.'), note(5, '_MdNote2_Copy_1_Copy_1', 'Note b.')], pasted)).toBe(PAPER.replace(' end.', ' end.[^1]').replace('Note b.', 'New.').replace('[^a]: ', '[^1]: Note b.\n\n[^a]: '));
  });

  test('go to the note someone pasted the start of another over, as LibreOffice copies its mark too', async () => {
    expect(await saved([note(2, '_MdNote1', 'Note a.'), note(3, '_MdNote1_Copy_1', 'Note a. Rest.')])).toBe(PAPER.replace('Note b.', 'Note a. Rest.'));
    expect(await saved([note(2, '_MdNote2', 'Note b. Rest.'), note(3, '_MdNote2_Copy_1', 'Note b.')])).toBe(PAPER.replace('Note a.', 'Note b. Rest.'));
  });

  test('go to the note they went to, not to one someone added right before it, or in its place where they moved it', async () => {
    const notes = [A, note(3, '', 'New.'), note(4, '_MdNote2_Copy_1', 'Note b.')], reference3 = /<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>/s;
    expect(await saved(notes, xml => xml.replace(reference3, reference(3) + reference(4)))).toBe('A[^a] b[^1][^b] c[^b] d[^a] end.\n\n[^1]: New.\n\n[^a]: Note a.\n\n[^b]: Note b.\n');
    expect(await saved(notes, xml => xml.replace(/( end\.<\/w:t><\/w:r>)/, '$1' + reference(4)))).toBe('A[^a] b[^1] c[^b] d[^a] end.[^b]\n\n[^1]: New.\n\n[^a]: Note a.\n\n[^b]: Note b.\n');
  });

  test('go to the note they went to, with another\'s text in it, not to one someone added right before it', async () => {
    const both = note(4, '_MdNote2_Copy_1', 'Note b.').replace('</w:p>', '<w:bookmarkStart w:id="99" w:name="_MdNote1_Copy_1"/><w:bookmarkEnd w:id="99"/><w:r><w:t xml:space="preserve"> Note a.</w:t></w:r></w:p>');
    const added = (xml: string) => xml.replace(/<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference w:id="3"\/><\/w:r>/s, reference(3) + reference(4));
    expect(await saved([note(2, '', 'Rest.'), note(3, '', 'New.'), both], added)).toBe('A[^a] b[^1][^b] c[^b] d[^a] end.\n\n[^1]: New.\n\n[^a]: Rest.\n\n[^b]: Note b. Note a.\n');
  });

  // As an earlier export wrote them, with only the marks before their references
  async function unmarkedNotes(markdown: string, notes: (xml: string) => string, body: (xml: string) => string): Promise<string> {
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
    zip.file('word/footnotes.xml', notes((await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:bookmarkStart [^>]*"_MdNote[^>]*>/g, '')));
    zip.file('word/document.xml', body(await zip.file('word/document.xml')!.async('string')));
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  }
  test('go to the note they went to, not one someone added right before it, where notes have no mark of their own', async () => {
    const renumbered = (xml: string) => xml.replace(/(<w:footnote(?:Reference)? w:id=")1"/g, '$12"');
    expect(await unmarkedNotes('One[^a] again[^a].\n\n[^a]: Original.\n', xml => renumbered(xml).replace(/(?=<w:footnote w:id="2")/, note(1, '', 'New.')), xml => renumbered(xml).replace(/(?=<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference)/s, reference(1))))
      .toBe('One[^1][^a] again[^a].\n\n[^1]: New.\n\n[^a]: Original.\n');
    // Nor where LibreOffice put the bookmark around the note's number in its text
    const inText = (xml: string) => xml.replace(/(<w:bookmarkStart [^>]*"_Ref[^>]*>)(.*?)(<w:bookmarkEnd [^>]*>)/s, '$2$1$3');
    expect(await unmarkedNotes('One[^a] again[^a].\n\n[^a]: Original.\n', xml => inText(renumbered(xml)).replace(/(?=<w:footnote w:id="2")/, note(1, '', 'New.')), xml => renumbered(xml).replace(/(?=<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference)/s, reference(1))))
      .toBe('One[^1][^a] again[^a].\n\n[^1]: New.\n\n[^a]: Original.\n');
    // An empty run is nothing between a mark and its note
    const paper = 'One[^a] two[^b] done.\n\n[^a]: Note a.\n\n[^b]: Note b.\n';
    expect(await unmarkedNotes(paper, xml => xml, xml => xml.replace(/(?=<w:r>(?:(?!<\/w:r>).)*<w:footnoteReference)/s, '<w:r><w:t></w:t></w:r>'))).toBe(paper);
  });

  test('are its own, not one\'s deleted right before it, where notes have no mark of their own', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('One[^a][^b] two.\n\n[^a]: Note a.\n\n[^b]: Note b.\n')).docx);
    zip.file('word/document.xml', without(1)(await zip.file('word/document.xml')!.async('string')));
    zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:footnote w:id="1".*?<\/w:footnote>/s, '').replace(/<w:bookmark(?:Start|End)[^>]*>/g, ''));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('One[^b] two.\n\n[^b]: Note b.\n');
  });

  test('aren\'t one\'s someone added at the start of the next paragraph, past the mark of one that was deleted', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('Start[^a] end.[^b]\n\nNext.\n\n[^a]: Note a.\n\n[^b]: Note b.\n')).docx);
    zip.file('word/document.xml', without(2)(await zip.file('word/document.xml')!.async('string')).replace(/(?=<w:r><w:t>Next)/, reference(2)));
    zip.file('word/footnotes.xml', (await zip.file('word/footnotes.xml')!.async('string')).replace(/<w:footnote w:id="2".*<\/w:footnote>/s, note(2, '', 'New.')));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('Start[^a] end.\n\n[^1]Next.\n\n[^1]: New.\n\n[^a]: Note a.\n');
  });

  test('are right in a file from Word whose notes have no mark of their own, only one before their references', async () => {
    const added = await saved([note(2, '', 'New.'), note(3, '', 'Note a.'), note(4, '', 'Note b.')], xml => later(xml).replace('<w:r><w:t>A</w:t></w:r>', reference(2) + '$&'), 'Microsoft Office Word');
    expect(added).toBe('[^1]' + PAPER.replace('[^a]: Note a.', '[^1]: New.\n\n[^a]: Note a.'));
  });
});

test('a table with cells in content controls beside others comes back, though LibreOffice saved it', async () => {
  const paper = '| a | b |\n| - | - |\n| 1 | $x$ |\n';
  expect(await throughLibreOffice(paper, xml => xml.replace(/(<w:tr\b[^>]*>(?:(?!<w:p[ >]).)*)(<w:p[ >].*?<\/w:p>)/gs, '$1<w:sdt><w:sdtContent>$2</w:sdtContent></w:sdt>'))).toBe(paper);
});

test('the mark of a link someone deleted changes no text in brackets after it', async () => {
  for (const address of ['g.md', 'guide/@ann.md', '@ann.md']) {
    expect(await throughLibreOffice('See [the guide](' + address + ' "Title"), file [' + address + '].\n', xml => xml.replace(/<w:hyperlink.*?<\/w:hyperlink>/s, ''))).toBe('See , file [' + address + '].\n');
  }
  expect(await throughLibreOffice('See [this][r], file \\[@ann.md].\n\n[r]: @ann.md\n', xml => xml.replace(/<w:hyperlink.*?<\/w:hyperlink>/s, ''))).toStartWith('See , file \\[@ann.md].\n');
});

// Where someone deletes a link's text, LibreOffice still writes the link,
// around the text after it, which has no style there
test('the text after a link someone deleted is in none', async () => {
  const inLink = (xml: string) => xml.replace(/(<w:hyperlink [^>]*>).*?<\/w:hyperlink>(.*?)(<w:r>(?:(?!<\/w:r>).)* end\.<\/w:t><\/w:r>)/s, '$1$2$3</w:hyperlink>');
  const inField = (xml: string) => inLink(xml).replace(/<w:hyperlink [^>]*>(.*?)<\/w:hyperlink>/s, '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>$1<w:r><w:fldChar w:fldCharType="end"/></w:r>');
  for (const edit of [inLink, inField]) expect(await throughLibreOffice('A word [l](g.md#p) end. More.\n'.replace(' More.', ''), edit)).toBe('A word  end.\n');
  // Where a line ends there too
  expect(await throughLibreOffice('A word [l](g.md)\nmore end.\n', xml => xml.replace(/(<w:hyperlink [^>]*>).*?<\/w:hyperlink>(.*?)(<w:r><w:rPr><w:rStyle w:val="ManuscriptLineEnd"\/><\/w:rPr>.*?<\/w:r>)/s, '$1$2$3</w:hyperlink>'))).toBe('A word  more end.\n');
  // Or what someone typed over a link of code
  expect(await throughLibreOffice('A [`c`](g.md) end.\n', xml => xml.replace(/(<w:hyperlink [^>]*>).*?<\/w:hyperlink>/s, '$1<w:r><w:rPr><w:rStyle w:val="CodeChar"/></w:rPr><w:t>new</w:t></w:r></w:hyperlink>'))).toBe('A `new` end.\n');
});

// Which it moves to the start of a field's result as it saves its own file again
test('a comment that ends right before a link someone deleted ends there', async () => {
  const character = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>', field = (held: string) => character('begin') + '<w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r>' + character('separate') + held + character('end');
  const emptied = (xml: string) => xml.replace(/(<w:commentRangeEnd [^>]*>.*?<\/w:r>)(.*?)<w:hyperlink [^>]*>.*?<\/w:hyperlink>(.*?)(<w:r><w:t[^>]*> end\.<\/w:t><\/w:r>)/s, (_, end: string, between: string, after: string, text: string) => between + after + field(end + text));
  const paper = (link: string) => 'A {==word==}{>>@Ann (2026-01-05 10:00) | Why?<<}' + link + ' end.\n\nSecond.\n\nThird {==one==}{>>@Bo (2026-01-05 11:00) | So.<<} here.\n';
  expect(await throughLibreOffice(paper('[l](g.md#p)'), emptied)).toBe(paper(''));
});

// Whose comment LibreOffice then writes three more times, each a new one, in one run of the same paragraph or the next
test('a comment on a link someone deleted is there once', async () => {
  const character = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>', reference = (id: number) => '<w:commentReference w:id="' + id + '"/>';
  const saved = async (markdown: string, change: (xml: string) => string, other = '') => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
    zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
    const comments = await zip.file('word/comments.xml')!.async('string'), copy = /<w:comment .*?<\/w:comment>/s.exec(comments)![0].replace(/<w:p [^>]*>/, '<w:p>');
    zip.file('word/comments.xml', comments.replace('</w:comments>', () => [7, 8, 9, 10, 11, 12].map(id => copy.replace(/w:id="\d+"/, 'w:id="' + id + '"')).join('') + other + '</w:comments>'));
    const xml = await zip.file('word/document.xml')!.async('string'), edited = change(xml);
    expect(edited).not.toBe(xml);
    zip.file('word/document.xml', edited);
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  };
  const copies = [7, 8, 9].map(reference).join(''), emptied = (after: string) => (_: string, comment: string) => character('begin') + '<w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r>' + character('separate') + comment + character('end') + after;
  const link = /<w:hyperlink [^>]*>.*?<\/w:hyperlink>(.*?<w:commentReference [^>]*>.*?<\/w:r>)/s, paper = (on: string) => 'A {==' + on + '==}{>>@Ann (2026-01-05 10:00) | Why?<<}';
  const alone = 'A {>>@Ann (2026-01-05 10:00) | Why?<<}';
  expect(await saved(paper('[l](g.md#p)') + '\n\nNext.\n', xml => xml.replace(link, emptied('<w:r>' + copies + '</w:r>')))).toBe(alone + '\n\nNext.\n');
  expect(await saved(paper('[l](g.md#p)') + '\n\nNext.\n', xml => xml.replace(link, emptied('')).replace('<w:t>Next.</w:t>', match => match + copies))).toBe(alone + '\n\nNext.\n');
  expect(await saved(paper('[l](g.md#p)') + ' end.\n', xml => xml.replace(link, emptied('')).replace(/<w:t[^>]*> end\.<\/w:t>/, match => match + copies))).toBe(alone + ' end.\n');
  // And three more once it saves that
  expect(await saved(paper('[l](g.md#p)') + ' end.\n', xml => xml.replace(link, emptied('')).replace(/(<w:t[^>]*> end\.<\/w:t>)(<\/w:r>)/, (_, text: string, end: string) => text + copies + end + [10, 11, 12].map(id => '<w:r>' + reference(id) + '</w:r>').join('')))).toBe(alone + ' end.\n');
  // But not one of the paper's that says the same, nor another's right after them
  expect(await saved(paper('[l](g.md#p)') + ' end.{>>@Ann (2026-01-05 10:00) | Why?<<}\n', xml => xml.replace(link, emptied('')).replace(/<w:t[^>]*> end\.<\/w:t>/, match => match + copies))).toBe(alone + ' end.{>>@Ann (2026-01-05 10:00) | Why?<<}\n');
  expect(await saved(paper('[l](g.md#p)') + ' end.\n', xml => xml.replace(link, emptied('')).replace(/(<w:t[^>]*> end\.<\/w:t>)(<\/w:r>)/, (_, text: string, end: string) => text + copies + end + '<w:r>' + reference(20) + '</w:r>'),
    '<w:comment w:id="20" w:author="Bo"><w:p><w:r><w:t>Keep this.</w:t></w:r></w:p></w:comment>')).toBe(alone + ' end.{>>@Bo | Keep this.<<}\n');
});

test('a link right after one someone deleted keeps its own address', async () => {
  const character = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>';
  const emptied = (xml: string) => xml.replace(/<w:hyperlink [^>]*>.*?<\/w:hyperlink>(.*?)(<w:hyperlink .*?<\/w:hyperlink>)/s, (_, between: string, next: string) => between + character('begin') + '<w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r>' + character('separate') + next + character('end'));
  expect(await throughLibreOffice('A [l](g.md#p)[m](h.md) end.\n', emptied)).toBe('A [m](h.md) end.\n');
  // And the first where it's the second that's gone, which LibreOffice writes the same way round
  const second = (xml: string) => xml.replace(/(<w:bookmarkStart [^>]*"_MdLinkText[^>]*>)<w:hyperlink [^>]*>(.*?)<\/w:hyperlink>(.*?)(<w:hyperlink [^>]*>).*?<\/w:hyperlink>/s, (_, bookmark: string, held: string, between: string, next: string) =>
    character('begin') + '<w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r>' + character('separate') + next + bookmark + held + '</w:hyperlink>' + character('end') + between);
  expect(await throughLibreOffice('A [l](g.md#p)[m](h.md) end.\n', second)).toBe('A [l](g.md#p) end.\n');
});

test('a link in a deletion is whole, to its own address, where LibreOffice wrote its first run in the next', async () => {
  const run = (text: string) => '<w:del w:id="9" w:author="Bob" w:date="2026-01-05T10:00:00Z"><w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr><w:delText xml:space="preserve">' + text + '</w:delText></w:r></w:del>';
  const field = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>';
  const nested = (xml: string) => xml.replace(/<w:hyperlink [^>]*>.*?<\/w:hyperlink>(.*?)(<w:hyperlink [^>]*>)/s, (_, between: string, next: string) =>
    field('begin') + '<w:r><w:delInstrText> HYPERLINK "g.md" \\l "p"</w:delInstrText></w:r>' + field('separate') + next + run('l ') + '</w:hyperlink>' + field('end') + run('i') + between + next);
  expect(await throughLibreOffice('A [l i](g.md#p) and [m](h.md) end.\n', nested)).toBe('A {--[l i](g.md#p)--} and [m](h.md) end.\n');
});

test('a link right after another is whole past the end of a comment in a deletion', async () => {
  const deleted = (held: string) => '<w:del w:id="9" w:author="Bob" w:date="2026-01-05T10:00:00Z">' + held + '</w:del>', run = (text: string) => '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr><w:delText>' + text + '</w:delText></w:r>';
  const cut = (xml: string) => {
    const [link, start, end, reference] = [/<w:hyperlink [^>]*>(?=(?:(?!<w:hyperlink ).)*>ab<)/s, /<w:commentRangeStart [^>]*>/, /<w:commentRangeEnd [^>]*>/, /<w:r>(?:(?!<\/w:r>).)*<w:commentReference [^>]*>.*?<\/w:r>/s].map(part => part.exec(xml)![0]);
    return xml.replace(start, '').replace(end, '').replace(reference, '').replace(new RegExp(link + '.*?</w:hyperlink>', 's'), link + deleted(run('a')) + '</w:hyperlink>' + start + deleted(run('b')) + deleted(end + reference) + deleted(run('c')));
  };
  expect(await throughLibreOffice('A [x](h.md)[ab](g.md) {==c==}{>>@Ann (2026-01-05 10:00) | Why?<<} end.\n', cut)).toContain('A [x](h.md){--[a](g.md){==[b](g.md)==}{>>@Ann (2026-01-05 10:00) | Why?<<}[c](g.md)--}');
});

test('what someone types at a line\'s end in another\'s change starts no paragraph there', async () => {
  // Bob's word between two of Ann's, whose second is on a line of its own
  const typed = (xml: string) => {
    const now = xml.replace(/(<w:ins [^>]*>)<w:r><w:t>one<\/w:t><\/w:r>/, (one, ins: string) => one + '</w:ins>' + ins.replace('Ann', 'Bob').replace(/w:id="\d+"/, 'w:id="99"') + '<w:r><w:t>new</w:t></w:r></w:ins>' + ins);
    expect(now).not.toBe(xml);
    return now;
  };
  const markdown = await throughLibreOffice('A {++one\ntwo++}{@Ann (2026-01-05 10:00)} b.\n', typed);
  expect(markdown).toMatch(/^A \{\+\+one\+\+\}.*\{\+\+new\+\+\}.*\{\+\+ two\+\+\}\{@Ann \(.*\)\} b\.\n$/);
  expect(await throughLibreOffice(markdown)).toBe(markdown);
});

test('a paragraph joined to the bibliography is still apart from the one before it', async () => {
  const bibtex = '@article{smith2020, author={Smith, J}, title={T}, year={2020}}';
  const zip = await JSZip.loadAsync((await convertMdToDocx('---\ncsl: apa\n---\n\nOne.\n\nA [@smith2020] end.\n', { bibtex })).docx);
  zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
  const xml = await zip.file('word/document.xml')!.async('string'), joined = xml.replace(/( end\.<\/w:t><\/w:r>)<\/w:p><w:p [^>]*>(?:<w:pPr>.*?<\/w:pPr>)?/s, '$1');
  expect(joined).not.toBe(xml);
  zip.file('word/document.xml', joined);
  expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toContain('\n\nOne.\n\nA [@smith2020] end.\n');
});

test('a mark in a note after the first is the one export wrote, however many times LibreOffice saved it', () => {
  expect(['_MdNote2', '_MdLayout0_6_Copy_1', '_MdNote2_Copy_1_Copy_3', '_Ref12_Copy_1', 'My_Copy_1'].map(asExported)).toEqual(['_MdNote2', '_MdLayout0_6', '_MdNote2', '_Ref12_Copy_1', 'My_Copy_1']);
  // In German, Italian, Russian and Catalan, and cut at 40 characters
  const names = ['_MdNote12_Kopie_1', 'Copia_Copia__MdNote12_1_1', '_MdNote12_Копия_1_Копия_2', '_MdNote12_Copy_1_Copy_1_Copy_1_Copy_1_C1', 'Copia_Copia_Copia_Copia_Copia__MdNote12_', 'Còpia_de_Còpia_de_Còpia_de__MdNote12_1_1'];
  expect(names.map(asExported)).toEqual(names.map(() => '_MdNote12'));
  expect(['_MdNote12', ...names].map(copiesOf)).toEqual([0, 1, 2, 2, 40, 70, 67]);
  // Saved in two or three languages, and cut there, or in the mark's own name
  const mixed = ['Copia__MdNote2_Copy_1_1', 'Copia__MdNote2_1_Copy_1_Copy_1', 'Còpia_de_Copia__MdNote2_Kopie_1_1_1', 'Copia_Copia__MdNote2_1_1_Copy_1_Copy_1_C', 'Copia_Copia_Copia__MdNote2_1_1_1_Copy_1_'];
  expect(mixed.map(name => [asExported(name), copiesOf(name)])).toEqual([['_MdNote2', 2], ['_MdNote2', 3], ['_MdNote2', 3], ['_MdNote2', 52], ['_MdNote2', 58]]);
  // A copy's and its original's, which it cut alike, but for a number to tell them apart
  for (const [first, second] of [['_MdNote12_Kopie_1_Kopie_1_Kopie_1_Kopie_', '_MdNote12_Kopie_1_Kopie_1_Kopie_1_Kopie1'], ['_MdNote2_másolat_1_másolat_1_másolat_1_m', '_MdNote2_másolat_1_másolat_1_másolat_1_1']]) expect(copiesOf(second)).toBe(copiesOf(first));
  expect(asExported('Còpia_de_Còpia_de_Còpia_de__MdWritten0_1')).toBe('Còpia_de_Còpia_de_Còpia_de__MdWritten0_1');
  for (const name of ['_MdWritten3_14', '_MdLineEnd_3', '_MdLinkText5', '_MdLinkTextPlace5', '_MdAdded_ab12c_3', '_MdAlone010_3']) expect([name, name + '_Kopie_1', 'Copia_' + name + '_1'].map(asExported)).toEqual([name, name, name]);
});

test('a comment on the start of a link LibreOffice cut short leaves the rest of it a link', async () => {
  const comment = '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>';
  expect(await throughLibreOffice('A {==[a](https://e.org/p#a)==}{>>@Cy | Why?<<} end.\n', xml => asCutLink(xml).replace(comment, '').replace(/<w:r>(?:<w:rPr>[^/]*\/><\/w:rPr>)?<w:t[^>]*> end/, match => comment + '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr><w:t xml:space="preserve"> b</w:t></w:r>' + match)))
    .toBe('A {==[a](https://e.org/p#a)==}{>>@Cy | Why?<<}[ b](https://e.org/p#a) end.\n');
});

// Where a link ends once LibreOffice has put what's right after it at its end
test('a note typed at the end of a link\'s text there is after it, and what\'s typed there is in it', async () => {
  const note = '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>', inLink = (xml: string) => xml.replace(/<w:hyperlink r:id="[^"]*">.*?<\/w:hyperlink>/s, held => held.replace(/<w:r>/g, '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr>'));
  const saved = (held: string) => throughLibreOffice('A [link](g.md) b.[^n]\n\n[^n]: A note.\n', xml => inLink(xml.replace(/<w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteReference [^>]*\/><\/w:r>/, '')).replace('</w:hyperlink>', () => held + '</w:hyperlink>'));
  expect(await saved(note)).toStartWith('A [link](g.md)[^');
  expect(await saved('<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr><w:t>ed</w:t></w:r>' + note)).toStartWith('A [linked](g.md)[^');
  expect(await saved('<w:r><w:t>ed</w:t></w:r>')).toStartWith('A [linked](g.md) b.');
});

test('a link LibreOffice cut short is whole where someone split its paragraph after it, and one before it that\'s gone takes no text', async () => {
  // What it writes of a link to a place once it has saved its file twice
  const cut = (xml: string) => xml.replace(/<w:hyperlink r:id="[^"]*">(.*?)<\/w:hyperlink>/s, (_, held: string) => {
    const [first, ...others] = held.split(/(?=<w:r>)/), character = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>', own = '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr>';
    return character('begin') + '<w:r><w:instrText> HYPERLINK "g.md" \\l "p"</w:instrText></w:r>' + character('separate') + first.replace('<w:r>', own) + character('end') + others.join('');
  });
  const paper = 'A [l *i* k](g.md#p) end.\n';
  expect(await throughLibreOffice(paper, cut)).toBe(paper);
  expect(await throughLibreOffice(paper, xml => cut(xml).replace(/<w:bookmarkEnd w:id="\d+"\/>(?=<w:r>(?:(?!<\/w:r>).)* end)/s, '</w:p><w:p>$&'))).toBe('A [l *i* k](g.md#p)\n\n&#32;end.\n');
  expect(await throughLibreOffice('A [l *i*](g.md#p)[m](h.md) *n* o.\n', xml => xml.replace(/<w:hyperlink.*?<\/w:hyperlink>/s, ''))).toBe('A [m](h.md) *n* o.\n');
});

test('a line end\'s space can be after an empty text element', async () => {
  const zip = await JSZip.loadAsync(read('saved-again.docx')), xml = await zip.file('word/document.xml')!.async('string'), edited = xml.replace('<w:t xml:space="preserve"> the next line</w:t>', match => '<w:t/><w:tab/>' + match);
  expect(edited).not.toBe(xml);
  zip.file('word/document.xml', edited);
  expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toContain('the next line');
});

test('a link of thousands of lines takes time by their number', () => {
  const time = (lines: number) => {
    const held = Array.from({ length: lines }, (_, k) => [{ 'w:bookmarkStart': [], ':@': { '@_w:id': String(k), '@_w:name': '_MdLineEnd_' + k } }, { 'w:bookmarkEnd': [], ':@': { '@_w:id': String(k) } }, { 'w:r': [{ 'w:rPr': [{ 'w:rStyle': [], ':@': { '@_w:val': 'Style3' } }] }, { 'w:t': [{ '#text': ' line' }] }] }]).flat();
    const start = performance.now();
    undoLibreOffice([{ 'w:p': [{ 'w:hyperlink': held, ':@': { '@_r:id': 'rId1' } }] }], new Set(), undefined, new Map(), new Map(), () => undefined);
    return performance.now() - start;
  };
  time(1000);
  expect(time(24_000)).toBeLessThan(Math.max(Math.min(time(3000), time(3000)) * 25, 300));
});

// And once it has saved its own file again, by the bookmark around the link's text
test('what\'s typed at the end of a link right before a note is in it, after LibreOffice saved the file twice', async () => {
  const inLink = (typed: string, after = '') => (xml: string) => xml.replace(/<w:hyperlink r:id="[^"]*">(.*?)<\/w:hyperlink>(<w:bookmarkEnd [^>]*\/>)(?:<w:bookmark[^>]*\/>)*<w:r>(<w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr>.*?<\/w:r>)/s, (link, text, end, note) => link.replace(/<\/w:hyperlink>.*/s, '').replace(text, () => text.replace(/<w:r>/g, '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr>') + end + typed + '<w:r><w:rPr><w:rStyle w:val="Style3"/></w:rPr>' + note.replace(/<w:rPr>.*?<\/w:rPr>/s, '') + after + '</w:hyperlink>'));
  const saved = (...typed: [string, string?]) => throughLibreOffice('A [link](g.md)[^n] b.\n\n[^n]: A note.\n', inLink(...typed)), run = (text: string, style = '') => '<w:r>' + style + '<w:t>' + text + '</w:t></w:r>', own = '<w:rPr><w:rStyle w:val="Style3"/></w:rPr>';
  expect(await saved('')).toStartWith('A [link](g.md)[^n] b.');
  expect(await saved(run('ed', own))).toStartWith('A [linked](g.md)[^n] b.');
  expect(await saved(run('ed'))).toStartWith('A [linked](g.md)[^n] b.');
  expect(await saved('', run('s', own))).toStartWith('A [link](g.md)[^n]s b.');
});

test('a link changed in Word is the new one, in each form LibreOffice takes for the old', async () => {
  for (const [markdown, target, expected] of [['[a](https://e.org "T")', 'https://e.org/', '[a](https://e.org/)'], ['[a](/docs/x.md)', '../docs/x.md', '[a](../docs/x.md)']]) {
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown + '\n')).docx), path = 'word/_rels/document.xml.rels', rels = await zip.file(path)!.async('string');
    zip.file(path, rels.replace(/(\/hyperlink" Target=")[^"]*/, '$1' + target));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(expected + '\n');
  }
});

describe('comments without the IDs export gave their paragraphs', () => {
  const comment = (author: string, date: string, text: string, paraId?: string) => ({ author, date, text, paraId });
  const [one, two, three] = [comment('Ann', '2026-01-05T10:00:00Z', 'One.'), comment('Ann', '2026-01-05T10:00:00Z', 'Two.'), comment('Bo', '2026-01-06T10:00:00Z', 'One.')];
  const prints = { 10000000: commentPrint(one), 10000001: commentPrint(two), 10000002: commentPrint(three) };
  const idsIn = (keepsIds: boolean, comments: ReturnType<typeof comment>[]) => Object.fromEntries(exportedCommentIds(new Map(comments.map((each, k) => [String(k), each])), prints, keepsIds));
  const ids = (...comments: ReturnType<typeof comment>[]) => idsIn(false, comments);

  test('are told apart by who wrote them, when, and their text', () => {
    expect(ids(three, two, one)).toEqual({ 0: '10000002', 1: '10000001', 2: '10000000' });
  });

  test('are, where another has the ID now', () => {
    expect(ids({ ...two, paraId: '10000000' }, { ...one, paraId: '10000002' })).toEqual({ 0: '10000001', 1: '10000000' });
  });

  test('are in the paper\'s order where they\'re alike, though only one has a layout to keep', async () => {
    const markdown = 'A {==one==}{>>@Ann | Why?<<}.\n\nB {==two==}{>>@Ann | Why?<<}{>>@Bo | Because.<<}.\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
    zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(markdown);
  });

  test('are in the paper\'s order where they\'re alike, past ten', () => {
    const alike = Array.from({ length: 20 }, (_, k) => k), id = (k: number) => (0x10000000 + k).toString(16).toUpperCase();
    const found = exportedCommentIds(new Map(alike.map(k => [k, one])), Object.fromEntries(alike.map(k => [id(k), commentPrint(one)])), false);
    expect(alike.map(k => found.get(k))).toEqual(alike.map(id));
  });

  test('keep their IDs and places where someone edits one of two alike in LibreOffice', async () => {
    const markdown = 'A {#1}one{/1}.\n\n{#1>>Source?<<}\n\nB {=={++two++}==}{>>Source?<<}.\n';
    for (const edited of [0, 1]) {
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx), edit = (text: string, k = 0) => text.replace(/Source\?/g, own => k++ === edited ? 'Cite it.' : own);
      zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
      zip.file('word/comments.xml', edit((await zip.file('word/comments.xml')!.async('string')).replace(/ w14:paraId="[^"]*"/g, '')));
      expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(edit(markdown));
    }
  });

  test('are in the order they\'re on the text, as LibreOffice puts them, not the one their own is in', async () => {
    const markdown = 'A {#7}one{/7} and {==two==}{>>Source?<<}.\n\n{#7>>Source?<<}\n';
    for (const edited of [undefined, 0, 1]) {
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx), xml = await zip.file('word/comments.xml')!.async('string'), all = xml.match(/<w:comment .*?<\/w:comment>/gs)!;
      const placed = [...(await zip.file('word/document.xml')!.async('string')).matchAll(/<w:commentReference (w:id="\d+")/g)].map(([, id], k) => all.find(comment => comment.includes(id))!.replace('Source?', own => k === edited ? 'Cite it.' : own));
      zip.file('docProps/app.xml', '<Properties><Application>LibreOffice/26.8</Application></Properties>');
      zip.file('word/comments.xml', xml.replace(/<w:comment .*<\/w:comment>/s, () => placed.join('')).replace(/ w14:paraId="[^"]*"/g, ''));
      // The first on the text is the second written
      let k = 1;
      expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(markdown.replace(/Source\?/g, own => k-- === edited ? 'Cite it.' : own));
    }
    // And in a file LibreOffice saved, whose two by Bo in one minute are so too
    expect(await afterEdit(xml => xml.replace('<w:t>Which?</w:t>', '<w:t>Say why?</w:t>'), 'word/comments.xml')).toBe(text('paper.md').replace('Which?', 'Say why?'));
  });

  test('keep how each is written where someone deletes another of the same person and minute', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('A {++{==one==}{>>First.<<}++}.\n\nB {=={++two++}==}{>>Second.<<}.\n')).docx);
    for (const [path, first] of [['word/comments.xml', /<w:comment .*?<\/w:comment>/s], ['word/document.xml', /<w:commentRangeStart w:id="0"\/>|<w:commentRangeEnd w:id="0"\/>|<w:r>(?:(?!<\/w:r>).)*<w:commentReference w:id="0"\/><\/w:r>/gs]] as const) {
      const xml = await zip.file(path)!.async('string');
      expect(xml.replace(first, '')).not.toBe(xml);
      zip.file(path, xml.replace(first, ''));
    }
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe('A {++one++}.\n\nB {=={++two++}==}{>>Second.<<}.\n');
  });

  test('are by who wrote them and when, once their text is edited, but for two at once', () => {
    expect(ids({ ...three, text: 'Another.' })).toEqual({ 0: '10000002' });
    expect(ids({ ...one, text: 'Another.' })).toEqual({});
  });

  test('are by their ID where Word kept it, whatever their text is now', () => {
    expect(idsIn(true, [{ ...one, text: 'Another.', paraId: '10000000' }])).toEqual({ 0: '10000000' });
    // The first with the text the second had
    expect(idsIn(true, [{ ...one, text: 'Two.', paraId: '10000000' }, { ...two, text: 'Three.', paraId: '10000001' }])).toEqual({ 0: '10000000', 1: '10000001' });
    expect(idsIn(true, [{ ...three, paraId: undefined }])).toEqual({ 0: '10000002' });
  });

  test('a new one is none of them', () => {
    expect(ids(comment('Cy', '2026-02-01T10:00:00Z', 'New.'), three)).toEqual({ 1: '10000002' });
  });
});

test('a hat is the character Word writes, which LibreOffice shows as one', async () => {
  const zip = await JSZip.loadAsync((await convertMdToDocx('$\\hat{x}$\n')).docx);
  expect(await zip.file('word/document.xml')!.async('string')).toContain('<m:chr m:val="\u0302"/>');
});
