import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { canonicalPrefixes, needsCanonicalPrefixes } from './import-prefixes';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { xmlParser } from './xml-parser';

const WML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WML = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const OPTIONS = { ignoreAttributes: false, attributeNamePrefix: '@_', preserveOrder: true, trimValues: false, parseTagValue: false };

/** Export's .docx of `md` with its document.xml as `documentXml` gives it */
async function withDocument(md: string, documentXml: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
  zip.file('word/document.xml', documentXml(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'uint8array' });
}

describe('needsCanonicalPrefixes', () => {
  test('passes the parts of an export and of a document of Word\'s prefixes', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('# Title\n\nText with $x$, a note[^1] and a {==comment==}{>>@A | c<<}.\n\n[^1]: Note.\n')).docx);
    for (const name of Object.keys(zip.files)) {
      if (/\.(?:xml|rels)$/.test(name)) expect(needsCanonicalPrefixes(await zip.file(name)!.async('string'))).toBe(false);
    }
    // Strict's namespace under w: too, and another namespace under its own
    expect(needsCanonicalPrefixes('<w:document xmlns:w="' + STRICT_WML + '" xmlns:foo="urn:foo"/>')).toBe(false);
  });

  test('finds a namespace import reads bound to another prefix, or as the default', () => {
    expect(needsCanonicalPrefixes('<ns0:document xmlns:ns0="' + WML + '"/>')).toBe(true);
    expect(needsCanonicalPrefixes('<document xmlns=\'' + WML + '\'/>')).toBe(true);
  });
});

describe('canonicalPrefixes', () => {
  test('renames by the declaration in scope, an element\'s and its attributes\', and leaves another namespace as it is', () => {
    const xml = '<x:document xmlns:x="' + WML + '"><x:body><x:p x:rsidR="1"><x:r xmlns:x="urn:other"><x:t>a</x:t></x:r></x:p>'
      + '<p xmlns="' + WML + '" val="v"><r><t>b</t></r></p><w:p xmlns:w="urn:junk"/></x:body></x:document>';
    const [document] = canonicalPrefixes(xmlParser(OPTIONS).parse(xml));
    const body = (document['w:document'] as Record<string, unknown>[])[0]['w:body'] as Record<string, unknown>[];
    expect(Object.keys(body[0])).toEqual(['w:p', ':@']);
    expect(body[0][':@']).toEqual({ '@_w:rsidR': '1' });
    // Bound to another namespace inside, as it is
    expect(Object.keys((body[0]['w:p'] as object[])[0])).toEqual(['x:r', ':@']);
    // The default namespace's, whose attribute of no prefix is in none
    expect(body[1][':@']).toEqual({ '@_xmlns': WML, '@_val': 'v' });
    expect(Object.keys((body[1]['w:p'] as object[])[0])).toEqual(['w:r']);
    // w: bound to another namespace where x: is WordprocessingML's is no
    // WordprocessingML, but alone it's read as it was
    expect(Object.keys(body[2])).toEqual(['~w:p', ':@']);
    const [alone] = canonicalPrefixes(xmlParser(OPTIONS).parse('<w:p xmlns:w="urn:junk"/>'));
    expect(Object.keys(alone)).toEqual(['w:p', ':@']);
  });

  test('keeps a name of another namespace under w: from taking the place of WordprocessingML\'s', () => {
    const xml = '<x:pStyle xmlns:x="' + WML + '" xmlns:w="urn:extension" x:val="Heading1" w:val="Heading2"/>';
    const [style] = canonicalPrefixes(xmlParser(OPTIONS).parse(xml));
    expect(Object.keys(style)[0]).toBe('w:pStyle');
    expect(style[':@']!['@_w:val']).toBe('Heading1');
    expect(style[':@']!['@_~w:val']).toBe('Heading2');
  });
});

describe('canonicalPrefixes on many declarations', () => {
  test('takes time linear in a part whose many elements each declare a prefix under one of many', () => {
    // Each element's declaration copied the scope around it, of the root's
    // thousands of declarations
    const n = 20_000;
    let decls = '';
    for (let i = 0; i < n; i++) decls += ' xmlns:p' + i + '="urn:' + i + '"';
    const xml = '<x:body xmlns:x="' + WML + '"' + decls + '>' + '<x:p xmlns:q="urn:q"><w:r xmlns:w="urn:other"/></x:p>'.repeat(n) + '</x:body>';
    const nodes = xmlParser(OPTIONS).parse(xml);
    const start = performance.now();
    const [body] = canonicalPrefixes(nodes);
    expect(performance.now() - start).toBeLessThan(2000);
    const first = (body['w:body'] as Record<string, unknown>[])[0];
    expect(Object.keys((first['w:p'] as object[])[0])[0]).toBe('~w:r');
  });
});

describe('import of WordprocessingML under other prefixes', () => {
  test('reads a document whose WordprocessingML has another prefix, or is the default namespace', async () => {
    const md = 'Some **bold** text.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    const expected = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    // Each w: as ns0:, as Python's ElementTree writes it
    const ns0 = await withDocument(md, xml => xml.replace(/xmlns:w="/, 'xmlns:ns0="').replace(/(<\/?)w:/g, '$1ns0:').replace(/ w:/g, ' ns0:'));
    expect((await convertDocx(ns0)).markdown).toBe(expected);
    // The body's WordprocessingML as the default namespace
    const bare = await withDocument(md, xml => xml.replace(/<w:body>([\s\S]*)<\/w:body>/, (_all, body: string) =>
      '<body xmlns="' + WML + '">' + body.replace(/(<\/?)w:/g, '$1') + '</body>'));
    expect((await convertDocx(bare)).markdown).toBe(expected);
  });

  test('reads relationships under a prefix', async () => {
    const md = '[a link](https://example.com)\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', rels.replace(/<Relationships xmlns="/, '<pr:Relationships xmlns:pr="').replace(/<Relationship /g, '<pr:Relationship ').replace('</Relationships>', '</pr:Relationships>'));
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown).toBe(md);
  });
});
