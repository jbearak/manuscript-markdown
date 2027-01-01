import { describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import { parseHTML } from 'linkedom';
import { convertMdToHtml } from './html-export';
import { convertMdToDocx } from './md-to-docx';
import { type Block, readDocx } from './pdf/docx-model';
import { childrenOf, nameOf, type XmlNode } from './scoped-xml';

// The PDF and the web page of a paper with its changes accepted, against those
// of the paper with its changes accepted by hand

const bibtex = ['a1, author={Ash, A}', 'b2, author={Bo, B}', 'c3, author={Cy, C}'].map(entry => '@article{' + entry + ', title={T}, year={2001}}').join('\n');
const documentPath = '/nowhere/paper.md';

const textOf = (node: XmlNode): string => nameOf(node) === '#text' ? String(node['#text']) : childrenOf(node).map(textOf).join('');
/** What blocks show: a line for each paragraph, with its marker and indent, and each row */
const linesOf = (blocks: Block[]): string[] => blocks.flatMap(block => block.kind === 'table'
  ? block.rows.map(row => row.cells.map(cell => linesOf(cell.blocks).join('/')).join(' | '))
  : [[block.props.styleId, block.props.numbering?.text, block.props.left, block.inlines.map(inline => inline.kind === 'text' ? (inline.change ?? '') + inline.text
    : inline.kind === 'math' ? textOf(inline.node) : inline.kind === 'noteRef' ? '[^' + inline.id + ']' : '<' + inline.kind + '>').join('').replace(/ +/g, ' ').trim()].join(' ')]);

async function pdfShows(markdown: string, acceptChanges: boolean) {
  const { docx, warnings } = await convertMdToDocx(markdown, { bibtex, format: 'pdf', acceptChanges });
  const { sections, footnotes } = await readDocx(docx, undefined, acceptChanges);
  return { body: sections.flatMap(section => linesOf(section.blocks)), notes: [...footnotes.values()].map(linesOf), warnings };
}

function pageShows(markdown: string, acceptChanges: boolean): string {
  const { document } = parseHTML(convertMdToHtml(markdown, { documentPath, bibtex, acceptChanges }).html) as unknown as { document: Document };
  for (const style of document.querySelectorAll('main style')) style.remove();
  return document.title + document.querySelector('main')!.innerHTML.replace(/\s+/g, ' ').replace(/ (?=<\/?(?:p|li|ul|ol)>)|(<(?:p|li)>) /g, '$1');
}

describe('a paper with its changes accepted', () => {
  for (const [what, changed, accepted] of [
    ['text', 'A {--gone--}{++new **b**++} {~~old~>text~~}, [l{--x--}](https://e.com) **b {--c--}d**.', 'A new **b** text, [l](https://e.com) **b d**.'],
    ['a comment on a change', '{==a {--gone--}==}{>>why<<} {--b--}{>>why<<}c', 'a c'],
    ['a deleted paragraph', 'One.\n\n{--Two.--}\n\n{--Three.\n\nFour.--}\n\nFive.', 'One.\n\nFive.'],
    ['paragraphs a deletion joins', 'One{--.\n\nTwo.\n\nThree--} rest.\n\nFour.', 'One rest.\n\nFour.'],
    ['a paragraph an addition splits', 'One{++.\n\nTwo++} rest.', 'One.\n\nTwo rest.'],
    ['headings', '{--# Gone--}\n\n{++# New++}\n\n## {--Old--}{++Now++}\n\na{--\n\n--}\n\n# Next', '# New\n\n## Now\n\na\n\n# Next'],
    ['a list\'s items', '1. {--a--}\n2. b\n3. {++c++}\n\nd{--\n\n--}\n- e', '1. b\n2. c\n\nd\n\n- e'],
    ['an item\'s paragraphs', '- a {--b.\n\n  c--} d\n\n  f\n- e', '- a d\n\n  f\n- e'],
    ['an item whose first paragraph is deleted', '1. {--a--}\n\n   b {--c.\n\n   d--} e\n2. f', '1. b e\n\n2. f'],
    ['the text after a deleted item', '- a\n- {--b--}\n\nc', '- a\n\nc'],
    ['tasks', '- [x] a\n- [ ] {--b--}\n- [ ] {--c--}\n\n  d\n\ne{--\n\n--}\n- [x] f', '- [x] a\n\n- [ ] d\n\ne\n\n- [x] f'],
    ['quotes', 'a\n\n> {--b--}\n\nc\n\n> d\n>\n> {--e--}\n\nf', 'a\n\nc\n\n> d\n\nf'],
    ['a table\'s rows and cells', '| a | b |\n|---|---|\n| {--c--} | {--d--} |\n| {--e--} | f |\n| {--[^n]--} |  |\n| ${--i--}$ |  |\n| {++g++} | h |\n\n[^n]: N','| a | b |\n|---|---|\n|  | f |\n| g | h |'],
    ['equations', '$a{--+b--}{++^2++}$ {--$c$--}{++$d$++}\n\n$$e{~~+f~>-g~~}$$\n\n{--$$h$$--}\n\n$${--i--}$$', '$a^2$ $d$\n\n$$e-g$$'],
    ['an equation\'s highlights', '$\\frac{ {==a==} }{b}$ $c{==d==}{--e--}{++\\alpha++}x$', '$\\frac{ {==a==} }{b}$ $c{==d==}\\alpha{}x$'],
    ['a deleted fraction', '$$x{--+\\frac{1}{2}--}$$', '$$x$$'],
    ['notes, numbered by what is left', 'a[^1] {--b[^2]--} c[^3] d[^3]\n\n[^1]: One {--old--}{++new++}\n\n[^2]: Two\n\n[^3]: Three', 'a[^1] c[^3] d[^3]\n\n[^1]: One new\n\n[^3]: Three'],
    ['a note whose first paragraph is deleted', 'a[^1]\n\n[^1]: {--One.--}\n\n    Two.', 'a[^1]\n\n[^1]: Two.'],
    ['a box that is no task\'s', '☐ {--a--}\n\nb', '☐\n\nb'],
    ['a note whose text moved','{--Moved.[^1]--}\n\na[^2]\n\n{++Moved.[^1]++}\n\n[^1]: One\n\n[^2]: Two', 'a[^2]\n\nMoved.[^1]\n\n[^1]: One\n\n[^2]: Two'],
    ['citations, in a deleted note too', '---\ncsl: nature\n---\n\n{--a[^1] [@a1]--}b [@c3]{++ [@b2]++}\n\n[^1]: See [@a1]', '---\ncsl: nature\n---\n\nb [@c3] [@b2]'],
    ['a caption', '| a |\n|---|\n| b |\n\n: Rates {--in--}{++of++} {#tbl-a}\n\nSee @tbl-a.', '| a |\n|---|\n| b |\n\n: Rates of {#tbl-a}\n\nSee @tbl-a.'],
    ['the title', '---\ntitle: Rates {--in--}{++of++} risk\n---\n\na', '---\ntitle: Rates of risk\n---\n\na'],
    ['code, which has no changes', '`{--a--}`\n\n```\n{++b++}\n```', '`{--a--}`\n\n```\n{++b++}\n```'],
  ]) {
    it('shows ' + what, async () => {
      expect(await pdfShows(changed, true)).toEqual(await pdfShows(accepted, false));
      expect(pageShows(changed, true)).toBe(pageShows(accepted, false));
      // Nor without being asked to
      if (!what.startsWith('code')) expect(await pdfShows(changed, false)).not.toEqual(await pdfShows(accepted, false));
    });
  }

  it('keeps the section a deleted paragraph ends, and a cell\'s last paragraph', async () => {
    const { docx } = await convertMdToDocx('x', { format: 'pdf' });
    const zip = await JSZip.loadAsync(docx);
    const deleted = '<w:del w:id="1" w:author="A"><w:r><w:delText>gone</w:delText></w:r></w:del>';
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:body>', '<w:body><w:p><w:pPr><w:rPr><w:del w:id="2" w:author="A"/></w:rPr><w:sectPr/></w:pPr>' + deleted + '</w:p>'
      + '<w:tbl><w:tr><w:tc><w:p>' + deleted + '</w:p><w:p>' + deleted + '</w:p></w:tc><w:tc><w:p><w:r><w:t>kept</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'));
    const { sections } = await readDocx(await zip.generateAsync({ type: 'uint8array' }), undefined, true);
    expect(sections.map(section => section.blocks.length)).toEqual([1, 2]);
    const [table] = sections[1].blocks;
    expect(table.kind === 'table' && table.rows[0].cells.map(cell => cell.blocks.length)).toEqual([1, 1]);
  });
});
