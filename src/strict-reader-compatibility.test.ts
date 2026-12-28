// src/strict-reader-compatibility.test.ts — every XML part export writes
// keeps markup compatibility's rules (ECMA-376 Part 3) for a reader that
// understands only the standard's own namespaces, as a converter other than
// Word may (Send to Kindle, for one, wouldn't open an export whose notes
// carried w14:paraId with w14 not ignorable). Word understands w14, so it
// opened such a file anyway.

import { describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import { convertMdToDocx } from './md-to-docx';
import { documentCompatibilityProblems } from './markup-compatibility-check';
import { WORD_UNDERSTOOD_NAMESPACES } from './scoped-xml';

// The namespaces of ECMA-376 itself, Parts 1 to 4, which a reader of the
// standard understands, and none of Microsoft's extensions: those Word
// understands that the standard defines, and those of the package (OPC)
const STANDARD_NAMESPACES: ReadonlySet<string> = new Set([
  ...[...WORD_UNDERSTOOD_NAMESPACES].filter(namespace => /^(http:\/\/schemas\.openxmlformats\.org\/|http:\/\/purl\.oclc\.org\/ooxml\/|urn:schemas-microsoft-com:)/.test(namespace)),
  'http://schemas.openxmlformats.org/package/2006/content-types',
  'http://schemas.openxmlformats.org/package/2006/relationships',
  'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
  'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties',
  'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
  'http://purl.org/dc/dcmitype/',
  'http://www.w3.org/2001/XMLSchema-instance',
]);

const BODY = [
  '# A heading',
  '',
  'Text with a note[^1] and a {==comment==}{>>@A (2025-01-01 00:00) | Remark.<<} and $x^2$.',
  '',
  '1. One',
  '   - nested',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '> A quote.[^2]',
  '',
  '[^1]: A note with a [link](https://example.com).',
  '[^2]: Another note.',
  '',
].join('\n');

async function partProblems(md: string, notesPart: string): Promise<string[]> {
  const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
  const problems: string[] = zip.file(notesPart) ? [] : ['no ' + notesPart];
  // But for the parts Word adds beside comments.xml, by relationships of
  // Microsoft's own, which a reader of the standard doesn't follow
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  const own = new Set([...rels.matchAll(/<Relationship [^>]*>/g)].filter(([rel]) => / Type="http:\/\/schemas\.microsoft\.com\//.test(rel)).map(([rel]) => 'word/' + / Target="([^"]*)"/.exec(rel)![1]));
  for (const path of Object.keys(zip.files).filter(path => /\.(xml|rels)$/.test(path) && !own.has(path))) {
    const xml = await zip.file(path)!.async('string');
    problems.push(...documentCompatibilityProblems(xml, STANDARD_NAMESPACES).map(problem => path + ': ' + problem));
  }
  return problems;
}

describe('export for a reader of the standard alone', () => {
  it.each([
    ['footnotes', ''],
    ['endnotes', '---\nnotes: endnotes\n---\n\n'],
  ])('writes no part it must reject, with %s', async (notes, frontmatter) => {
    expect(await partProblems(frontmatter + BODY, 'word/' + notes + '.xml')).toEqual([]);
  });
});
