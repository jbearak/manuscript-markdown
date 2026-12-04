import { describe, expect, it } from 'bun:test';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream, type PDFRef } from 'pdf-lib';
import * as path from 'path';
import { convertMdToDocx } from '../md-to-docx';
import { readDocx } from './docx-model';
import { FontSet, systemFontFinder } from './fonts';
import { renderPdf } from './layout';

// A font with PostScript (CFF) outlines, made for the tests (see its build script)
const fixtures = path.join(__dirname, '..', '..', 'test', 'fixtures', 'fonts');
const cffFont = path.join(fixtures, 'test-cff.otf');

/** The CIDFont dict, font descriptor and font program a PDF holds for its font named like `name` */
function embedded(doc: PDFDocument, name: string) {
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || String(obj.get(PDFName.of('Subtype'))) !== '/Type0' || !String(obj.get(PDFName.of('BaseFont'))).includes(name)) continue;
    const cidFont = doc.context.lookup((obj.get(PDFName.of('DescendantFonts')) as PDFArray).get(0), PDFDict);
    const descriptor = doc.context.lookup(cidFont.get(PDFName.of('FontDescriptor')), PDFDict);
    const file = descriptor.get(PDFName.of('FontFile3')) as PDFRef | undefined;
    const stream = file && doc.context.lookup(file) as PDFRawStream;
    return { cidFont, descriptor, stream, program: stream && decodePDFRawStream(stream).decode() };
  }
  throw new Error('no font ' + name);
}

describe('PDF fonts with PostScript (CFF) outlines', () => {
  it('embeds an installed CFF face as a CIDFontType0 whose CFF program readers take', async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, systemFontFinder([fixtures]), []);
    const face = await fonts.face('Test CFF Sans', 'Regular');
    expect([...fonts.warnings]).toEqual([]);
    doc.addPage().drawText('Hello', { font: face.pdf, size: 12 });
    await doc.save();
    const { cidFont, descriptor, stream, program } = embedded(doc, 'TestCFFSans');
    expect(String(cidFont.get(PDFName.of('Subtype')))).toBe('/CIDFontType0');
    // A CIDToGIDMap is a TrueType CIDFont's only
    expect(cidFont.get(PDFName.of('CIDToGIDMap'))).toBeUndefined();
    expect(descriptor.get(PDFName.of('FontFile2'))).toBeUndefined();
    expect(String(stream!.dict.get(PDFName.of('Subtype')))).toBe('/CIDFontType0C');
    // A CFF header (version 1.0, 4 bytes) whose offset size is 1-4, as poppler requires: fontkit writes another number
    expect([...program!.subarray(0, 3)]).toEqual([1, 0, 4]);
    expect(program![3]).toBe(program!.length < 256 ? 1 : 2);
  });

  it('embeds a CFF face it draws nothing in, as a page whose text is all spaces would', async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, systemFontFinder([fixtures]), []);
    await fonts.face('Test CFF Sans', 'Regular');
    await doc.save();
    const { program } = embedded(doc, 'TestCFFSans');
    expect(program![3]).toBeGreaterThanOrEqual(1);
    expect(program![3]).toBeLessThanOrEqual(4);
  });

  it('sets SVG text in an installed CFF face', async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, family => family === 'Test CFF Sans' ? [{ file: cffFont, index: 0 }] : [], []);
    const face = await fonts.installed('Test CFF Sans', 'Bold');
    expect(face?.key).toBe(cffFont + '#0');
  });

  it('sets CJK text in an installed CFF face that has it', async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, () => [], [fixtures]);
    const faces = await fonts.systemFallbackFaces(['一']);
    expect(faces.map(f => f.key)).toEqual([cffFont + '#0']);
  });

  it('sets a document\'s body text, bold headings and blank lines in an installed CFF face', async () => {
    const { docx } = await convertMdToDocx('---\nfont: Test CFF Sans\n---\n\n# Heading\n\nBody text.\n\n&nbsp;\n', {});
    const { pdf, warnings } = await renderPdf(await readDocx(docx), doc => new FontSet(doc, systemFontFinder([fixtures]), []));
    // No bold face: the regular one, with a warning that says so
    expect(warnings).toEqual(['Font "Test CFF Sans" has no bold face; the PDF uses Carlito for it']);
    const doc = await PDFDocument.load(pdf);
    const { cidFont, program } = embedded(doc, 'TestCFFSans');
    expect(String(cidFont.get(PDFName.of('Subtype')))).toBe('/CIDFontType0');
    expect(program![3]).toBeLessThanOrEqual(4);
  });
});
