import { describe, expect, spyOn, test } from 'bun:test';
import fc from 'fast-check';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import { convertDocx, extractBibData, extractBibKeyOrder, extractBibliographyPath } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { cutBibData } from './stored-bib-data';

const FMTID = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const ROOT = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">';
const property = (name: string, value: string, pid = 2) =>
  '<property fmtid="' + FMTID + '" pid="' + pid + '" name="' + name + '"><vt:lpwstr>' + value + '</vt:lpwstr></property>';
const part = (properties: string, root = ROOT) => DECLARATION + root + properties + '</Properties>';

/** What import reads of custom properties, `xml`, or why it can't */
async function read(xml: string | Uint8Array): Promise<unknown> {
  const zip = new JSZip();
  zip.file('docProps/custom.xml', xml);
  try {
    return [await extractBibData(zip), await extractBibKeyOrder(zip), await extractBibliographyPath(zip)];
  } catch (e) {
    return String(e);
  }
}

/** And with nothing cut, for the comment it starts with */
const parsed = (xml: string) => read(xml.replace(/^(\s*<\?xml[^>]*>)?/, '$&<!-- -->'));

describe('the .bib file stored in custom properties', () => {
  const others = property('MANUSCRIPT_BIB_KEY_ORDER_1', 'a,b') + property('MANUSCRIPT_BIBLIOGRAPHY_PATH', 'a &amp; b.bib');

  test.each([
    ['in another order', property('MANUSCRIPT_BIB_DATA_10', 'j') + property('MANUSCRIPT_BIB_DATA_2', 'b') + others + property('MANUSCRIPT_BIB_DATA_1', 'a'), 'abj'],
    ['with one index twice', property('MANUSCRIPT_BIB_DATA_2', 'c') + property('MANUSCRIPT_BIB_DATA_1', 'a') + property('MANUSCRIPT_BIB_DATA_1', 'b'), 'abc'],
    ['with every way to write a character', property('MANUSCRIPT_BIB_DATA_1', '&quot;"&apos;\'&amp;amp;&#x2019;&#8217;&#10;&lt;&gt;>&#0;&nope;_x000a_'), '""\'\'&amp;\u2019\u2019\n<>>&nope;_x000a_'],
    ['with line ends of each kind', property('MANUSCRIPT_BIB_DATA_1', ' a\r\nb\rc\n\td ') + '\r\n', ' a\nb\nc\n\td '],
    ['with an empty chunk', property('MANUSCRIPT_BIB_DATA_1', 'a') + property('MANUSCRIPT_BIB_DATA_2', '') + property('MANUSCRIPT_BIB_DATA_3', 'c'), 'ac'],
    // For which import looks for prefixes to rename in the whole part
    ['with a declaration in its text', property('MANUSCRIPT_BIB_DATA_1', 'a xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"') + others, 'a xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"'],
    ['on lines of their own', '\n  <property fmtid="' + FMTID + '"\n pid="2" name="MANUSCRIPT_BIB_DATA_1" >\n    <vt:lpwstr>a</vt:lpwstr>\n  </property>\n', 'a'],
    ['beside a template\'s of other types', '<property fmtid="' + FMTID + '" pid="2" name="R&amp;D" linkTarget="x"><vt:i4>3</vt:i4></property><property fmtid="' + FMTID + '" pid="3" name="E"><vt:lpwstr/></property>' + property('MANUSCRIPT_BIB_DATA_1', 'a'), 'a'],
  ])('is cut from chunks %s, and read as the parser reads it', async (_name, properties, bibtex) => {
    const xml = part(properties);
    const cut = cutBibData(xml)!;
    expect(cut.bibtex).toBe(bibtex);
    expect(cut.rest).not.toContain('MANUSCRIPT_BIB_DATA_');
    const all = await read(xml);
    expect((all as string[])[0]).toBe(bibtex);
    expect(all).toEqual(await parsed(xml));
  });

  // Each reads as it did, by the parser
  test.each([
    ['a comment', part('<!--' + property('MANUSCRIPT_BIB_DATA_1', 'no') + '-->' + property('MANUSCRIPT_BIB_DATA_1', 'a')), 'a'],
    ['a section', part(property('MANUSCRIPT_BIB_DATA_1', '<![CDATA[a & <b>]]>')), 'a & <b>'],
    ['an instruction', part('<?x ' + property('MANUSCRIPT_BIB_DATA_1', 'no') + '?>' + property('MANUSCRIPT_BIB_DATA_1', 'a')), 'a'],
    ['a prefix of its own', part(property('MANUSCRIPT_BIB_DATA_1', 'a').replace(/vt:/g, 'v:'), ROOT.replace('xmlns:vt', 'xmlns:v')), 'a'],
    ['attributes in another order', part('<property name="MANUSCRIPT_BIB_DATA_1" pid="2" fmtid="' + FMTID + '"><vt:lpwstr>a</vt:lpwstr></property>'), 'a'],
    ['a reference in a name', part(property('MANUSCRIPT_BIB&#95;DATA_1', 'a') + property('MANUSCRIPT_BIB_DATA_2', 'b')), 'ab'],
    ['a reference to no character in a name', part(property('MANUSCRIPT_BIB_DATA_1', 'a') + property('MANUSCRIPT_BIB&#0;_DATA_2', 'b')), 'ab'],
    ['a list of values', part('<property fmtid="' + FMTID + '" pid="2" name="L"><vt:vector size="1" baseType="lpwstr"><vt:lpwstr>x</vt:lpwstr></vt:vector></property>' + property('MANUSCRIPT_BIB_DATA_1', 'a')), 'a'],
    ['a chunk with no number', part(property('MANUSCRIPT_BIB_DATA_x', 'no') + property('MANUSCRIPT_BIB_DATA_1', 'a')), 'a'],
    ['a chunk of another type', part(property('MANUSCRIPT_BIB_DATA_2', 'no').replace(/lpwstr/g, 'lpstr') + property('MANUSCRIPT_BIB_DATA_1', 'a')), 'a'],
    ['no end', part(property('MANUSCRIPT_BIB_DATA_1', 'a')).replace('</Properties>', ''), 'a'],
  ])('is left to the parser in a part with %s', async (_name, xml, bibtex) => {
    expect(cutBibData(xml)).toBeUndefined();
    expect((await read(xml) as string[])[0]).toBe(bibtex);
  });

  test('reads the same as the parser reads it from any part', async () => {
    const value = fc.array(fc.constantFrom('a', ' ', '\n', '\r\n', '&amp;', '&#13;', '&#xD83D;', '&bad;', '&', '>', '"', '\'', '𝛼', '\ud83d', '\u0001', ']]>', '<vt:lpwstr>', '</property>'), { maxLength: 4 }).map(v => v.join(''));
    const name = fc.constantFrom('MANUSCRIPT_BIB_DATA_1', 'MANUSCRIPT_BIB_DATA_2', 'MANUSCRIPT_BIB_DATA_03', 'MANUSCRIPT_BIB_DATA_', 'MANUSCRIPT_BIB_DATA_1x', 'MANUSCRIPT_BIB&#x5F;DATA_4', 'MANUSCRIPT_BIB&#0;_DATA_6', 'manuscript_bib_data_1', 'MANUSCRIPT_BIB_KEY_ORDER_1', 'MANUSCRIPT_BIBLIOGRAPHY_PATH', 'Other &lt;', '');
    const usual = fc.tuple(name, fc.array(fc.constantFrom('b', '&lt;', '\n', '𝛼', '&#10;'), { maxLength: 4 })).map(([n, v]) => property(n, v.join('')));
    const odd = fc.oneof(
      fc.tuple(name, value).map(([n, v]) => property(n, v)),
      fc.tuple(name, value).map(([n, v]) => property(n, v).replace(/"/g, '\'')),
      fc.tuple(name, value).map(([n, v]) => '<property name="' + n + '" name="MANUSCRIPT_BIB_DATA_5"><vt:lpwstr>' + v + '</vt:lpwstr></property>'),
      fc.tuple(name, value).map(([n, v]) => '<x a=\'' + property(n, v) + '\'/>'),
      fc.tuple(name, value).map(([n, v]) => '<property name="' + n + '">' + v + '</property>'),
      fc.tuple(name, value).map(([n, v]) => property(n, v).replace('<vt:lpwstr>', '<vt:lpwstr xml:space="preserve">')),
      fc.constantFrom('<!-- -->', '<![CDATA[x]]>', '<?x?>', ' ', '\n', 'text', '<vt:lpwstr>x</vt:lpwstr>', '</Properties>', '<vt:i4>1</vt:i4>'),
    );
    let cut = 0;
    await fc.assert(fc.asyncProperty(fc.array(usual, { maxLength: 4 }), fc.option(odd, { freq: 1 }), fc.array(usual, { maxLength: 2 }), async (before, strange, after) => {
      const xml = part([...before, strange ?? '', ...after].join(''));
      if (cutBibData(xml)) cut++;
      expect(await read(xml)).toEqual(await parsed(xml));
    }), { numRuns: 400 });
    expect(cut).toBeGreaterThan(50);
  });

  test('is read from a part in UTF-16', async () => {
    const xml = part(property('MANUSCRIPT_BIB_DATA_1', 'caf\u00e9')).replace('UTF-8', 'UTF-16');
    expect((await read(new Uint8Array(Buffer.from('\ufeff' + xml, 'utf16le'))) as string[])[0]).toBe('caf\u00e9');
  });

  // A library of 20,000 entries is 37 MB of XML, of 9,000 properties, which
  // some sixty readers each walked
  test('isn\'t parsed as XML by an import, however long it is', async () => {
    const parsedCharacters = async (entries: number) => {
      const bibtex = Array.from({ length: entries }, (_, k) => '@article{k' + k + ',\n  title = {T & <' + k + '>},\n  abstract = {' + 'word '.repeat(200) + '}\n}\n').join('\n');
      const { docx } = await convertMdToDocx('Text [@k1].', { bibtex });
      const parse = spyOn(XMLParser.prototype, 'parse');
      try {
        expect((await convertDocx(docx)).bibtex).toBe(bibtex);
        return parse.mock.calls.reduce((sum, [xml]) => sum + xml.length, 0);
      } finally {
        parse.mockRestore();
      }
    };
    const short = await parsedCharacters(5), long = await parsedCharacters(200);
    // The keys, in order, are still
    expect(long - short).toBeLessThan(5_000);
  });
});
