import { describe, expect, it } from 'bun:test';
import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'fs';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream, type PDFRef } from 'pdf-lib';
import * as path from 'path';
import { convertMdToDocx } from '../md-to-docx';
import { readDocx } from './docx-model';
import { bundledFontPath, FontSet, mappedChars, searchOnce, systemFontFinder } from './fonts';
import { renderPdf } from './layout';

// A font with PostScript (CFF) outlines, made for the tests (see its build script)
const fixtures = path.join(__dirname, '..', '..', 'test', 'fixtures', 'fonts');
const cffFont = path.join(fixtures, 'test-cff.otf');

/** The font file `file` with its CFF table `cff` in its place, as fontkit
 *  reads an embedded CFF program only in a font file */
function withCff(file: string, cff: Uint8Array): Buffer {
  const font = readFileSync(file);
  const count = font.readUInt16BE(4);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 12 + 16 * i, tag = font.toString('latin1', at, at + 4);
    const offset = font.readUInt32BE(at + 8), length = font.readUInt32BE(at + 12);
    return { tag, bytes: tag === 'CFF ' ? Buffer.from(cff) : font.subarray(offset, offset + length) };
  });
  const header = Buffer.alloc(12 + 16 * count);
  font.copy(header, 0, 0, 12);
  let offset = header.length;
  const bodies = tables.map(({ tag, bytes }, i) => {
    header.write(tag, 12 + 16 * i, 'latin1');
    header.writeUInt32BE(offset, 12 + 16 * i + 8);
    header.writeUInt32BE(bytes.length, 12 + 16 * i + 12);
    const padded = Buffer.alloc((bytes.length + 3) & ~3);
    bytes.copy(padded);
    offset += padded.length;
    return padded;
  });
  return Buffer.concat([header, ...bodies]);
}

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

  it('gives each glyph of a CID-keyed CFF face its own font dict, after another font dict\'s glyph too', async () => {
    // A and C use one font dict, B another (see the fixture's build script)
    const cidFont = path.join(fixtures, 'test-cid-cff.otf');
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, () => [{ file: cidFont, index: 0 }], []);
    const face = await fonts.face('Test CID Sans', 'Regular');
    doc.addPage().drawText('ABC', { font: face.pdf, size: 12 });
    await doc.save();
    const subset = fontkit.create(withCff(cidFont, embedded(doc, 'TestCIDSans').program!)) as unknown as { getGlyph(gid: number): { path: { commands: unknown[] } } };
    // The subset's glyphs 1-3 are A, B and C: A and C blocks, B a triangle
    const [a, b, c] = [1, 2, 3].map(gid => subset.getGlyph(gid).path.commands);
    expect(a).toHaveLength(5);
    expect(b).toHaveLength(4);
    expect(c).toEqual(a);
  });
});

describe('PDF text', () => {
  it('shapes a text once, however often it is measured and drawn', async () => {
    // Shaping was most of the time PDF export took: once to measure a word,
    // then again each time it was drawn
    const prototype = Object.getPrototypeOf(fontkit.create(readFileSync(bundledFontPath('Carlito-Regular.ttf'))));
    const layout = prototype.layout, shaped: string[] = [];
    prototype.layout = function (text: string, ...rest: unknown[]) { shaped.push(text); return layout.call(this, text, ...rest); };
    try {
      const doc = await PDFDocument.create();
      const fonts = new FontSet(doc, () => [], []);
      const face = await fonts.face('Calibri', 'Regular');
      const page = doc.addPage();
      for (let i = 0; i < 3; i++) {
        expect(fonts.width(face, 'office', 10)).toBeCloseTo(fonts.width(face, 'office', 20) / 2);
        page.drawText('office', { font: face.pdf, size: 10 });
        page.drawText('unmeasured', { font: face.pdf, size: 10 });
      }
      expect(shaped).toEqual(['office', 'unmeasured']);
    } finally {
      prototype.layout = layout;
    }
  });

  it('draws the glyphs pdf-lib gives a text, whether it is measured first, after, or is too long to keep', async () => {
    const texts = ['office', 'AVATAR', 'Tö', 'long-'.repeat(40), 'office'];
    const bytes = readFileSync(bundledFontPath('Carlito-Regular.ttf'));
    const plain = await PDFDocument.create();
    plain.registerFontkit(fontkit);
    const expected = await plain.embedFont(bytes, { subset: true });
    const codes = texts.map(t => String(expected.encodeText(t)));
    for (const measured of [[], texts, texts.slice(2)]) {
      const fonts = new FontSet(await PDFDocument.create(), () => [], []);
      const face = await fonts.face('Calibri', 'Regular');
      for (const t of measured) fonts.width(face, t, 1);
      expect(texts.map(t => { const code = String(face.pdf.encodeText(t)); fonts.width(face, t, 1); return code; })).toEqual(codes);
    }
  });
});

describe('a font\'s lists of glyphs', () => {
  it('are searched once for each glyph, which finds the same', () => {
    // fontkit as it comes, which no other test's fonts have changed
    const file = require.resolve('@pdf-lib/fontkit'), cached = require.cache[file];
    delete require.cache[file];
    const fresh = require('@pdf-lib/fontkit');
    require.cache[file] = cached;
    const open = () => (fresh.default ?? fresh).create(readFileSync(bundledFontPath('LiberationSerif-Regular.ttf')));
    const texts = ['AVATAR', 'To. fi ffl', 'Ty\u0301po, 1,234', 'ΑΥΤΌ', 'Те\u0301ма', '“Wa”'];
    const shaped = (font: any) => texts.map(text => {
      const { glyphs, positions } = font.layout(text);
      return [glyphs.map((glyph: any) => glyph.id), positions.map((p: any) => ({ ...p }))];
    });
    const expected = shaped(open());
    expect(expected[0][1].some((p: any, i: number) => p.xAdvance !== open().layout('AVATAR').glyphs[i].advanceWidth)).toBe(true);

    const font = open(), shared = Object.getPrototypeOf(Object.getPrototypeOf(font._layoutEngine.engine.GPOSProcessor));
    const seen = new Map<object, Set<number>>();
    let again = 0;
    const once = (list: object, glyph: number) => {
      if (!seen.has(list)) seen.set(list, new Set());
      if (seen.get(list)!.has(glyph)) again++;
      seen.get(list)!.add(glyph);
    };
    const { coverageIndex, getClassID } = shared;
    shared.coverageIndex = function (list: object, glyph: number) { once(list, glyph); return coverageIndex.call(this, list, glyph); };
    shared.getClassID = function (glyph: number, list: object) { once(list, glyph); return getClassID.call(this, glyph, list); };
    searchOnce(font);
    expect(shaped(font)).toEqual(expected);
    expect(seen.size).toBeGreaterThan(0);
    expect(again).toBe(0);
  });
});

describe('the characters copied from PDF text', () => {
  /** The characters each glyph `texts` draw stands for, in the order they're first drawn in */
  const standsFor = (pdf: unknown) => (pdf as { embedder: { glyphs: { codePoints: number[] }[] } }).embedder.glyphs.map(g => String.fromCodePoint(...g.codePoints));

  // Shaping a text once had the text measured first decide: a footnote's "five"
  // copied as its ligature's own character where a later page's text had that
  it('are those of the text drawn first, whatever was measured before it', async () => {
    const fonts = new FontSet(await PDFDocument.create(), () => [], []);
    const face = await fonts.face('Calibri', 'Regular');
    for (const text of ['\uFB01rst', 'Table\u00a01', '\u00b5m', 'five', 'a b', '\u03bc']) fonts.width(face, text, 10);
    for (const text of ['five', 'a b', '\u03bc', '\uFB01rst', 'Table\u00a01', '\u00b5m']) face.pdf.encodeText(text);
    const plain = await PDFDocument.create();
    plain.registerFontkit(fontkit);
    const expected = await plain.embedFont(readFileSync(bundledFontPath('Carlito-Regular.ttf')), { subset: true });
    for (const text of ['five', 'a b', '\u03bc', '\uFB01rst', 'Table\u00a01', '\u00b5m']) expected.encodeText(text);
    expect(standsFor(face.pdf)).toEqual(standsFor(expected));
    expect(standsFor(face.pdf)).toContain('fi');
    expect(standsFor(face.pdf)).not.toContain('\uFB01');
  });
});

describe('a hyphen in a font that has one glyph for it and the soft hyphen', () => {
  // As Arial has. fontkit hides a soft hyphen, and then each glyph it first made for one
  it('is drawn, whatever is measured or drawn before it', async () => {
    const fonts = new FontSet(await PDFDocument.create(), () => [], []);
    const face = await fonts.face('Calibri', 'Regular');
    const { _cmapProcessor: cmap } = face.font as unknown as { _cmapProcessor: { lookup(cp: number, selector?: number): number } };
    const lookup = cmap.lookup.bind(cmap), hyphen = lookup(0x2d), space = lookup(0x20);
    cmap.lookup = (cp, selector) => cp === 0xad ? hyphen : lookup(cp, selector);
    fonts.width(face, 'co\u00adoperate', 1);
    fonts.width(face, 'well-known', 1);
    face.pdf.encodeText('co\u00adoperate');
    const code = String(face.pdf.encodeText('well-known')).slice(17, 21);
    const { glyphs } = (face.pdf as unknown as { embedder: { glyphs: { id: number }[] } }).embedder;
    expect(glyphs[parseInt(code, 16) - 1].id).toBe(hyphen);
    expect(glyphs[parseInt(code, 16) - 1].id).not.toBe(space);
    expect(fonts.width(face, 'well-known', 1)).toBeGreaterThan(fonts.width(face, 'wellknown', 1));
  });
});

describe('a text in scripts its font has rules for only some of', () => {
  // fontkit shapes a script a font has no rules for by those of the text it
  // shaped before. A word over 64 characters was shaped again to be drawn, by
  // then without the Arabic forms it was measured with, over the text after it
  it('is drawn as it was measured, however long it is and whatever is measured after it', async () => {
    const fonts = new FontSet(await PDFDocument.create(), () => [], []);
    const face = await fonts.symbols(); // DejaVu Sans
    const { font } = face as unknown as { font: { _layoutEngine: { engine: { GSUBProcessor: { findScript(script: unknown): unknown } } } } };
    fonts.width(face, 'x', 1);
    // With rules for Arabic alone, as Arial Unicode MS has
    const processor = font._layoutEngine.engine.GSUBProcessor;
    const findScript = processor.findScript.bind(processor);
    processor.findScript = script => [script].flat().includes('arab') ? findScript('arab') : [script].flat().includes('hebr') ? findScript('hebr') : null;
    const arabic = '\u0633\u0644\u0627\u0645', url = 'https://example.org/' + 'archive/'.repeat(8) + arabic + '.html';
    for (const text of [arabic, url, '\u05d0']) fonts.width(face, text, 1);
    const { glyphs } = (face.pdf as unknown as { embedder: { glyphs: { id: number }[] } }).embedder;
    const drawn = (text: string) => String(face.pdf.encodeText(text)).slice(1, -1).match(/.{4}/g)!.map(code => glyphs[parseInt(code, 16) - 1].id);
    // Seen, lam-alef and meem, each in the form that joins the next: right to left alone, left to right in the address
    const joined = drawn(arabic);
    expect(joined).toHaveLength(3);
    expect(drawn(url).slice(-8, -5)).toEqual(joined.reverse());
  });
});

describe("a font's characters, read from its cmap table alone", () => {
  /** A cmap table of one subtable, which maps U+4E00-4E0F and U+20000-2000F where its format can */
  function cmap(format: number, platform = 3, encoding = 10): Buffer {
    const wide = format === 12 || format === 13;
    const body = Buffer.alloc(wide ? 16 + 24 : 14 + 2 * 8 + 2);
    body.writeUInt16BE(format, 0);
    if (wide) {
      body.writeUInt32BE(2, 12);
      [0x4e00, 0x4e0f, 1, 0x20000, 0x2000f, 17].forEach((v, i) => body.writeUInt32BE(v, 16 + 4 * i));
    } else {
      body.writeUInt16BE(4, 6); // two segments, twice
      [0x4e0f, 0xffff, 0, 0x4e00, 0xffff].forEach((v, i) => body.writeUInt16BE(v, 14 + 2 * i));
    }
    const head = Buffer.alloc(12);
    [0, 1, platform, encoding].forEach((v, i) => head.writeUInt16BE(v, 2 * i));
    head.writeUInt32BE(12, 8);
    return Buffer.concat([head, body]);
  }
  const chars = ['a', '一', '丏', '丐', '\u{20005}'];

  it('finds those a subtable of format 4 or 12 maps', () => {
    expect(mappedChars(cmap(4), chars)).toEqual(['一', '丏']);
    expect(mappedChars(cmap(12), chars)).toEqual(['一', '丏', '\u{20005}']);
  });

  it("finds none in a last-resort font's, or one that isn't of Unicode text", () => {
    // macOS's LastResort maps every character, to a box that names its script
    expect(mappedChars(cmap(13), chars)).toEqual([]);
    expect(mappedChars(cmap(4, 3, 0), chars)).toEqual([]);
    expect(mappedChars(cmap(4, 0, 5), chars)).toEqual([]);
  });

  it('rules out none where it does not read the format', () => {
    expect(mappedChars(cmap(6), chars)).toEqual(chars);
  });

  it('finds what fontkit finds in a bundled font', () => {
    const bytes = readFileSync(bundledFontPath('DejaVuSans.ttf'));
    const font = fontkit.create(bytes) as unknown as { hasGlyphForCodePoint(cp: number): boolean; directory: { tables: Record<string, { offset: number; length: number }> } };
    const { offset, length } = font.directory.tables['cmap'];
    const all = Array.from({ length: 0x3000 }, (_, i) => String.fromCodePoint(i + 0x20)).concat('\u{1D538}', '\u{1F600}', '\u{20000}');
    expect(mappedChars(bytes.subarray(offset, offset + length), all)).toEqual(all.filter(ch => font.hasGlyphForCodePoint(ch.codePointAt(0)!)));
  });
});
