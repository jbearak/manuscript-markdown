import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';

const bibtex = '@article{a, author={Smith, Jane}, title={T}, journal={J}, year={2020}}\n@article{b, author={Doe, Ann}, title={U}, journal={K}, year={2021}}\n';
const shown = async (docx: Uint8Array) => {
  const zip = await JSZip.loadAsync(docx);
  const xml = (await zip.file('word/document.xml')!.async('string')).split('ZOTERO_BIBL')[0] + (await zip.file('word/footnotes.xml')?.async('string') ?? '');
  return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map(match => match[1]).join('');
};

// Import put a space before every citation that had none, so the next
// export showed "health. 1" where Word had "health.1"
describe('the space before a citation comes back from Word as it was', () => {
  test.each(['american-medical-association', 'apa', 'american-physics-society', 'chicago-notes-bibliography'].flatMap(csl => [
    'Public health.[@a]', 'Public health. [@a]', 'Two[@a][@b] and [@a] [@b].', 'Wow\\![@a](y) and wow![@a] so.', 'Two[see @a][@b], [see @a, p. 3][see @b] {++and[see @a][@b]++}.',
    '**Bold**[@a], `code`[@a], [link](https://e.com)[@a]', 'A list:\n\n- one.[@a]\n- two. [@b]',
    'Note.[^1]\n\n[^1]: In a note.[@a] And [@b].', 'New{++.[@a]++}{--.[@b]--} {==x.[@a]==}{>>c<<}',
    '| h[@a] |\n| --- |\n| c [@b] |', '| h |\n| --- |\n| c |\n\n: Rates.[@a] By area. [@b] {#tbl-x}',
  ].map(text => [csl, text] as const)))('%s: %s', async (csl, text) => {
    const { docx } = await convertMdToDocx('---\ncsl: ' + csl + '\nbibliography: x.bib\n---\n\n' + text + '\n', { bibtex });
    const citations = async (file: Uint8Array) => (await (await JSZip.loadAsync(file)).file('word/document.xml')!.async('string')).split('ZOTERO_ITEM').length - 1;
    // Each a citation, but in the note, and a deleted one, which goes as text
    expect(await citations(docx)).toBe((text.replace(/\[\^1\]:.*|\{--.*?--\}/s, '').match(/(?<!\\)@[ab]\b/g) ?? []).length);
    const { markdown } = await convertDocx(docx);
    expect(markdown.replace(/^---\n[^]*?\n---\n+/, '').trim()).toBe(text);
    const again = (await convertMdToDocx(markdown, { bibtex })).docx;
    expect(await shown(again)).toBe(await shown(docx));
    expect(await citations(again)).toBe(await citations(docx));
  });
});
