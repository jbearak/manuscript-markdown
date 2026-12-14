import { describe, expect, it } from 'bun:test';
import { GifReader, GifWriter } from 'omggif';
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inflateSync } from 'zlib';
import { FontSet } from './fonts';
import { checkPngSize, gifPixels, gifToPng, imageFormat } from './images';
import { fastestRun } from '../test-timing';
import { compileSvg, documentSvgAllowance, fontFamilies, markerVertices, parseColor, parsePath, parseSvg, parseTransform } from './svg';

const enc = (s: string) => new TextEncoder().encode(s);
/** The installed fonts a finder gives: `file`, or none */
const fontAt = (file: string | undefined) => file ? [{ file, index: 0 }] : [];
const svg = (body: string, attrs = 'width="100" height="50" viewBox="0 0 100 50"') =>
  enc('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' + attrs + '>' + body + '</svg>');

async function compiled(body: string, attrs?: string, findSystemFont: ConstructorParameters<typeof FontSet>[1] = () => []) {
  const doc = await PDFDocument.create();
  const fonts = new FontSet(doc, findSystemFont);
  const result = await compileSvg(doc, svg(body, attrs), fonts);
  return { doc, fonts, result: result!, ops: result!.operators.map(String).join('\n') };
}

describe('SVG paths', () => {
  it('reads relative and shorthand commands as absolute moves, lines and curves', () => {
    expect(parsePath('m10 10 h5 v5 l-5 0 z')).toEqual([['M', 10, 10], ['L', 15, 10], ['L', 15, 15], ['L', 10, 15], ['Z']]);
    // Implicit lineto after a move, numbers run together
    expect(parsePath('M0,0 10-5.5.5-1')).toEqual([['M', 0, 0], ['L', 10, -5.5], ['L', 0.5, -1]]);
    // A smooth curve reflects the last control point; a quadratic becomes a cubic
    const s = parsePath('M0 0 C0 10 10 10 10 0 S20 -10 20 0');
    expect(s[2]).toEqual(['C', 10, -10, 20, -10, 20, 0]);
    expect(parsePath('M0 0 Q 3 3 6 0')[1]).toEqual(['C', 2, 2, 4, 2, 6, 0]);
  });

  it('reads arcs, with flags written without separators, as curves that end where the arc does', () => {
    const segs = parsePath('M0 0 a10 10 0 1110 0');
    expect(segs.length).toBeGreaterThan(2);
    expect(segs.every((seg, i) => i === 0 || seg[0] === 'C')).toBe(true);
    const last = segs[segs.length - 1];
    expect([last[5], last[6]]).toEqual([10, 0]);
    // The large arc bulges away: above the chord (negative y), a half circle and more
    const ys = segs.slice(1).flatMap(seg => seg[0] === 'C' ? [seg[2], seg[4], seg[6]] : []);
    expect(Math.min(...ys)).toBeLessThan(-10);
  });

  it('draws a nearly straight arc as one curve', () => {
    expect(parsePath('M0 0 A1e10 1e10 0 0 1 1 0 L1 10').map(seg => seg[0])).toEqual(['M', 'C', 'L']);
  });

  it("draws nothing of a path that doesn't start with a move", () => {
    expect(parsePath('L10 10 M0 0 L2 2')).toEqual([]);
  });

  it('draws a path up to its first error', () => {
    expect(parsePath('M0 0 L10 10 L 5 X 20 20')).toEqual([['M', 0, 0], ['L', 10, 10]]);
  });
});

describe('SVG values', () => {
  it('reads transform lists in order', () => {
    expect(parseTransform('translate(10,20) scale(2)')).toEqual([2, 0, 0, 2, 10, 20]);
    const r = parseTransform('rotate(90 10 10)')!;
    // (20, 10) turns about (10, 10) to (10, 20)
    expect(r[0] * 20 + r[2] * 10 + r[4]).toBeCloseTo(10);
    expect(r[1] * 20 + r[3] * 10 + r[5]).toBeCloseTo(20);
    expect(parseTransform('translate(1) bogus(2)')).toBeUndefined();
  });

  it('reads CSS colors', () => {
    expect(parseColor('#f00')).toEqual({ rgb: [1, 0, 0], alpha: 1 });
    expect(parseColor('rgba(0, 0, 255, 0.5)')).toEqual({ rgb: [0, 0, 1], alpha: 0.5 });
    expect(parseColor('steelblue')!.rgb.map(c => Math.round(c * 255))).toEqual([70, 130, 180]);
    expect(parseColor('nonsense')).toBeUndefined();
  });

  it('reads an SVG with a DOCTYPE without its entities, and nothing that is not an SVG', () => {
    const withDoctype = enc('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "boom">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>');
    const root = parseSvg(withDoctype);
    expect(root?.tag).toBe('svg');
    expect(JSON.stringify(root)).not.toContain('boom');
    expect(parseSvg(enc('<html/>'))).toBeUndefined();
  });

  // A regex that dropped it rescanned the text from each <!DOCTYPE [ that
  // had no ], in quadratic time
  it('drops a DOCTYPE in linear time', () => {
    // 350 KB, which the regex took minutes on
    const svg = enc('<svg xmlns="http://www.w3.org/2000/svg"/>' + '<!DOCTYPE ['.repeat(32000));
    expect(fastestRun(() => parseSvg(svg), 1)).toBeLessThan(2000);
    expect(parseSvg(enc('<!doctype svg [<!ENTITY x "a>b">] ><svg xmlns="http://www.w3.org/2000/svg"/>'))?.tag).toBe('svg');
  }, 60000);
});

describe('SVG compilation', () => {
  it('fills and strokes shapes in their colors, inside their transforms', async () => {
    const { ops, result } = await compiled('<g transform="translate(5,5)"><rect width="10" height="10" fill="#ff0000" stroke="blue" stroke-width="2"/></g>');
    expect(result.unsupported.size).toBe(0);
    expect(ops).toContain('1 0 0 1 5 5 cm');
    expect(ops).toContain('1 0 0 rg');
    expect(ops).toContain('0 0 1 RG');
    expect(ops).toContain('2 w');
    expect(ops).toContain('B'); // fill and stroke
  });

  it('applies style sheet rules and style attributes, and inherits paint from groups', async () => {
    const { ops } = await compiled('<style>.c{fill:lime}</style><g fill="red"><circle class="c" cx="5" cy="5" r="4"/><rect width="1" height="1"/></g><rect width="2" height="2" style="fill:blue"/>');
    expect(ops).toContain('0 1 0 rg');
    expect(ops).toContain('1 0 0 rg');
    expect(ops).toContain('0 0 1 rg');
  });

  it('draws opacity through a graphics state, even-odd fills, and dashes', async () => {
    const { ops, result } = await compiled('<path d="M0 0H10V10Z" fill-opacity="0.5" fill-rule="evenodd"/><line x2="10" stroke="black" stroke-dasharray="3 1"/>');
    expect(ops).toContain('/G0 gs');
    expect(Object.keys(result.resources.ExtGState)).toEqual(['G0']);
    expect(ops).toContain('f*');
    expect(ops).toContain('[3 1] 0 d');
  });

  it('sets text in a bundled face, anchored, flipped upright', async () => {
    const { ops, result } = await compiled('<text x="50" y="20" text-anchor="middle" font-family="Georgia" font-size="12">Hi</text>');
    expect(result.unsupported.size).toBe(0);
    expect(Object.keys(result.resources.Font)).toEqual(['F0']);
    expect(ops).toContain('/F0 12 Tf');
    const tm = /1 0 0 -1 ([\d.]+) 20 Tm/.exec(ops);
    expect(tm).not.toBeNull();
    expect(Number(tm![1])).toBeLessThan(50); // moved left by half its width
  });

  it('sets text in the first font of its font-family that is installed, as a browser does', async () => {
    // A made-up installed font, whose file is a bundled face
    const dejavu = path.join(__dirname, '..', 'pdf-fonts', 'DejaVuSans.ttf');
    const finder = (family: string) => fontAt(family.toLowerCase() === 'fancy sans' ? dejavu : undefined);
    const fontOf = async (family: string) => {
      const { doc, fonts, result } = await compiled('<text font-family="' + family + '" font-size="12">Hi</text>', undefined, finder);
      await doc.flush(); // pdf-lib writes a font's dict when it saves
      const dict = doc.context.lookup(Object.values(result.resources.Font)[0]) as PDFDict;
      return { base: String(dict.get(PDFName.of('BaseFont'))), warnings: [...fonts.warnings] };
    };
    expect(await fontOf('Missing, Fancy Sans, serif')).toEqual({ base: expect.stringContaining('DejaVuSans'), warnings: [] });
    expect((await fontOf("'FANCY  SANS'")).base).toContain('DejaVuSans');
    // A generic family is a bundled face, without a warning; quoted, it's a font's name
    expect(await fontOf('Missing, serif')).toEqual({ base: expect.stringContaining('LiberationSerif'), warnings: [] });
    expect(await fontOf("Missing, 'monospace', Fancy Sans")).toEqual({ base: expect.stringContaining('DejaVuSans'), warnings: [] });
    // A font with Word's metrics is its bundled face
    expect((await fontOf('Missing, Times New Roman')).base).toContain('LiberationSerif');
    // None installed: the first one's stand-in, with a warning
    const missing = await fontOf('Georgia, Missing');
    expect(missing.base).toContain('LiberationSerif');
    expect(missing.warnings).toEqual(['Font "Georgia" not found; the PDF uses Liberation Serif in its place']);
    // An installed font a PDF can't embed a subset of (no TrueType or CFF outlines) isn't used, even last
    const noGlyf = path.join(mkdtempSync(path.join(os.tmpdir(), 'svg-test-')), 'no-glyf.ttf');
    const bytes = new Uint8Array(readFileSync(dejavu));
    const at = Buffer.from(bytes).indexOf('glyf');
    bytes.set([0x78, 0x78, 0x78, 0x78], at); // the table directory's 'glyf' tag, renamed
    writeFileSync(noGlyf, bytes);
    const { doc, fonts, result } = await compiled('<text font-family="Fancy Sans, Missing">Hi</text>', undefined, family => fontAt(family === 'Fancy Sans' ? noGlyf : undefined));
    await doc.flush();
    const dict = doc.context.lookup(Object.values(result.resources.Font)[0]) as PDFDict;
    expect(String(dict.get(PDFName.of('BaseFont')))).toContain('Carlito');
    rmSync(path.dirname(noGlyf), { recursive: true });
    expect([...fonts.warnings]).toEqual(['Font "Fancy Sans" can\'t be embedded in a PDF (it has only symbols or variable PostScript outlines, or its license forbids it); the PDF uses Carlito in its place']);
    // A symbol font, whose characters the stand-in doesn't have, is warned of too
    expect((await fontOf('Wingdings, Missing')).warnings).toEqual(['Font "Wingdings" not found; the PDF uses Carlito in its place']);
    // A symbol font, whose cmap maps no Unicode text, isn't used: its glyphs aren't the text's
    const symbols = path.join(mkdtempSync(path.join(os.tmpdir(), 'svg-test-')), 'symbols.ttf');
    const font = Buffer.from(readFileSync(dejavu));
    const cmap = font.readUInt32BE(font.indexOf('cmap') + 8);
    for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
      const record = cmap + 4 + 8 * i;
      // Unicode's records labelled variation sequences (no base map), Windows Unicode's symbol
      font.writeUInt16BE(font.readUInt16BE(record) === 0 ? 5 : 0, record + 2);
    }
    writeFileSync(symbols, font);
    const symbolic = await compiled('<text font-family="Fancy Sans, serif">Hi</text>', undefined, family => fontAt(family === 'Fancy Sans' ? symbols : undefined));
    rmSync(path.dirname(symbols), { recursive: true });
    await symbolic.doc.flush();
    expect(String((symbolic.doc.context.lookup(Object.values(symbolic.result.resources.Font)[0]) as PDFDict).get(PDFName.of('BaseFont')))).toContain('LiberationSerif');
    // A name that is a property of every object isn't a generic family
    expect((await fontOf('Missing, constructor, serif')).base).toContain('LiberationSerif');
  });

  it('sets bold text in an installed font without a bold face in its regular face', async () => {
    const dejavu = path.join(__dirname, '..', 'pdf-fonts', 'DejaVuSans.ttf');
    const { doc, result } = await compiled('<text font-family="Fancy Sans, serif" font-weight="bold">Hi</text>', undefined,
      (family, style) => fontAt(family === 'Fancy Sans' && style === 'Regular' ? dejavu : undefined));
    await doc.flush();
    const dict = doc.context.lookup(Object.values(result.resources.Font)[0]) as PDFDict;
    expect(String(dict.get(PDFName.of('BaseFont')))).toContain('DejaVuSans');
  });

  it('reads a font-family list', () => {
    expect(fontFamilies(' "Helvetica Neue", Arial ,sans-serif')).toEqual([
      { name: 'Helvetica Neue', quoted: true }, { name: 'Arial', quoted: false }, { name: 'sans-serif', quoted: false }]);
    expect(fontFamilies("'serif'")).toEqual([{ name: 'serif', quoted: true }]);
  });

  it('clips to a clip path and draws what use refers to', async () => {
    const { ops, result } = await compiled('<defs><clipPath id="c"><rect width="5" height="5"/></clipPath><circle id="dot" r="2"/></defs><g clip-path="url(#c)"><use xlink:href="#dot" x="3" y="3"/></g>');
    expect(result.unsupported.size).toBe(0);
    expect(ops).toContain('W\nn');
    expect(ops).toContain('1 0 0 1 3 3 cm');
    expect(ops.match(/ c$/gm)?.length).toBe(4); // the circle's four curves
  });

  it('notes what it does not draw, or draws only approximately', async () => {
    const { result } = await compiled('<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>'
      + '<rect width="10" height="10" fill="url(#g)"/><rect width="1" height="1" filter="url(#f)"/><image href="x.png" width="1" height="1"/><foo:bar xmlns:foo="urn:x"/>');
    expect([...result.unsupported].sort()).toEqual(['filter', 'gradients', 'image elements']);
  });

  it('notes geometry and transforms set in CSS, a transformed root, and even-odd clips of several shapes', async () => {
    const css = await compiled('<style>.b{width:20px;height:20px} .t{transform:rotate(5deg)}</style><rect class="b"/>');
    expect([...css.result.unsupported].sort()).toEqual(['CSS transforms', 'geometry set in CSS']);
    const root = await compiled('<rect width="1" height="1"/>', 'viewBox="0 0 10 10" transform="scale(2)"');
    expect([...root.result.unsupported]).toEqual(['transforms or clip paths on the root svg']);
    const clipped = await compiled('<clipPath id="c" clip-rule="evenodd"><rect width="5" height="5"/><rect x="2" width="5" height="5"/></clipPath><rect width="9" height="9" clip-path="url(#c)"/>');
    expect([...clipped.result.unsupported]).toEqual(['even-odd clip paths of several shapes']);
  });

  it('reads percentage opacities', async () => {
    const { ops, result } = await compiled('<rect width="1" height="1" fill-opacity="50%"/>');
    expect(ops).toContain('/G0 gs');
    expect(String(result.resources.ExtGState.G0)).toContain('/ca 0.5');
  });

  it('fills the box with an SVG sized in percentages, without a viewBox', async () => {
    const { doc, result } = await compiled('<rect width="10" height="10"/>', 'width="100%" height="100%"');
    expect(result.size).toEqual({ width: undefined, height: undefined });
    const pct = await compiled('<rect width="20%" height="10"/>', 'width="100%" height="100%"');
    expect([...pct.result.unsupported]).toEqual(['percentage lengths in an SVG without a size']);
    const fine = await compiled('<rect width="10" height="10" fill-opacity="50%"/><svg width="10" height="10"><rect width="50%" height="50%"/></svg>', 'width="100%" height="100%"');
    expect([...fine.result.unsupported]).toEqual([]);
    const form = doc.context.lookup(result.form(30, 30)) as PDFRawStream;
    // User units are the box's px: 30pt is 40px, scaled by 0.75
    expect(new TextDecoder().decode(inflateSync(form.getContents()))).toContain('0.75 0 0 0.75 0 0 cm');
  });

  it('stops at an element budget when use repeats groups of uses', async () => {
    // Each level draws the one below ten times: 10^7 rectangles if expanded in full
    let defs = '<rect id="l0" width="1" height="1"/>';
    for (let i = 1; i <= 7; i++) defs += '<g id="l' + i + '">' + Array.from({ length: 10 }, () => '<use href="#l' + (i - 1) + '"/>').join('') + '</g>';
    const { result } = await compiled('<defs>' + defs + '</defs><use href="#l7"/>');
    expect([...result.unsupported]).toEqual(['more than the PDF draws of an SVG']);
  });

  it('writes the default miter limit for one it cannot read, and draws nothing in an empty viewBox', async () => {
    expect((await compiled('<path d="M0 0L5 5" stroke="black" style="stroke-miterlimit:initial"/>')).ops).toContain('4 M');
    expect((await compiled('<rect width="5" height="5"/>', 'width="10" height="10" viewBox="0 0 0 10"')).ops).toBe('');
    expect((await compiled('<rect width="5" height="5"/>', 'width="10" height="10" viewBox="0 0 -10 10"')).ops).not.toBe(''); // a negative viewBox is ignored
    expect((await compiled('<rect width="5" height="5"/>', 'width="10" height="10" viewBox="0 0 -10 0"')).ops).not.toBe('');
  });

  it('paints a fill and a translucent stroke apart, so the stroke blends over the fill', async () => {
    const { ops } = await compiled('<rect width="5" height="5" fill="red" stroke="blue" stroke-opacity="0.5"/>');
    expect(ops).not.toMatch(/^B$/m);
    expect(ops).toMatch(/^f$[\s\S]*^S$/m);
    // An element's opacity applies to fill and stroke together, as fill-and-stroke paints them
    expect((await compiled('<rect width="5" height="5" fill="red" stroke="blue" opacity="0.5"/>')).ops).toMatch(/^B$/m);
  });

  it("ignores a nested svg's negative viewBox, and notes non-scaling strokes", async () => {
    expect((await compiled('<svg width="20" height="20" viewBox="0 0 -10 10"><rect width="5" height="5"/></svg>')).ops).toMatch(/^f$/m);
    expect((await compiled('<svg width="20" height="20" viewBox="0 0 0 10"><rect width="5" height="5"/></svg>')).ops).not.toMatch(/^f$/m);
    expect([...(await compiled('<line x2="5" stroke="black" vector-effect="non-scaling-stroke"/>')).result.unsupported]).toEqual(['vector-effect']);
  });

  it('stops at a text budget when use repeats a text, as each character is shaped', async () => {
    // 9 × 10^4 copies of 24 characters: 2 million characters if set in full
    let defs = '<g id="l0"><text x="0" y="1" font-size="1">hello world this is text</text></g>';
    for (let i = 1; i <= 4; i++) defs += '<g id="l' + i + '">' + ('<use href="#l' + (i - 1) + '"/>').repeat(10) + '</g>';
    const { result, ops } = await compiled('<defs>' + defs + '</defs>' + '<use href="#l4"/>'.repeat(9));
    expect([...result.unsupported]).toEqual(['more than the PDF draws of an SVG']);
    const shown = ops.match(/ Tj$/gm)?.length ?? 0;
    expect(shown).toBeGreaterThan(0);
    expect(shown * 24).toBeLessThanOrEqual(50000);
  });

  it("shares a document's text and element allowance across its SVGs", async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc, () => []);
    const allowance = documentSvgAllowance();
    const text = svg('<text x="0" y="10">' + 'word '.repeat(9000) + '</text>');
    const results = [];
    for (let i = 0; i < 8; i++) results.push((await compileSvg(doc, text, fonts, allowance))!);
    // Each SVG alone is within its own limit; the document's runs out
    expect([...results[0].unsupported]).toEqual([]);
    expect([...results[7].unsupported]).toEqual(['more than the PDF draws of an SVG']);
    expect(allowance.characters).toBeGreaterThanOrEqual(0);
  });

  it('applies style sheet rules by specificity, then order, whichever id, class or tag files them', async () => {
    const fillOf = async (body: string) => /^([\d.]+ [\d.]+ [\d.]+) rg$/m.exec((await compiled(body)).ops)?.[1];
    expect(await fillOf('<style>#i{fill:blue} .a.b{fill:lime} rect.a{fill:red} *{fill:yellow}</style><rect id="i" class="a b" width="1" height="1"/>')).toBe('0 0 1');
    expect(await fillOf('<style>.a.b{fill:lime} rect.a{fill:red} *{fill:yellow}</style><rect class="b a" width="1" height="1"/>')).toBe('0 1 0');
    expect(await fillOf('<style>.b{fill:lime} .a{fill:red}</style><rect class="b a" width="1" height="1"/>')).toBe('1 0 0');
    expect(await fillOf('<style>rect{fill:lime} *{fill:red}</style><rect width="1" height="1"/>')).toBe('0 1 0');
    expect(await fillOf('<style>.a{fill:lime}</style><style>rect.b{fill:red}</style><rect class="a" width="1" height="1"/>')).toBe('0 1 0');
  });

  it('stops reading a style sheet whose rules, summed over elements, are too many', async () => {
    // 2,000 rules each matching 2,000 elements: 4 million weighed
    const { result } = await compiled('<style>' + '.c{fill:red}'.repeat(2000) + '</style>' + '<rect class="c" width="1" height="1"/>'.repeat(2000));
    expect([...result.unsupported]).toEqual(['more style sheet rules than the PDF reads']);
    // As many rules each matching one element are found by class, not weighed against all
    const indexed = await compiled('<style>' + Array.from({ length: 5000 }, (_, i) => '.c' + i + '{fill:red}').join('') + '</style>' + Array.from({ length: 5000 }, (_, i) => '<rect class="c' + i + '" width="1" height="1"/>').join(''));
    expect([...indexed.result.unsupported]).toEqual([]);
  });

  it('charges text as written, white space and all, and the classes a style sheet tests, each time use draws them', async () => {
    // 60,000 spaces collapse to one, but are read at each use
    const spaces = await compiled('<defs><text id="t">' + ' '.repeat(60000) + 'a</text></defs><use href="#t"/>');
    expect([...spaces.result.unsupported]).toEqual(['more than the PDF draws of an SVG']);
    // A class attribute of one class written 100,000 times, read at each of 30 uses
    const classes = await compiled('<style>.x{fill:red}</style><defs><rect id="r" class="' + 'x '.repeat(100000) + '" width="1" height="1"/></defs>' + '<use href="#r"/>'.repeat(30));
    expect([...classes.result.unsupported]).toEqual(['more style sheet rules than the PDF reads']);
  });

  it("charges a clip path's shapes each time an element is clipped by it", async () => {
    const { result } = await compiled('<clipPath id="c">' + '<rect width="1" height="1"/>'.repeat(1000) + '</clipPath>' + '<rect width="5" height="5" clip-path="url(#c)"/>'.repeat(200));
    expect([...result.unsupported]).toEqual(['more than the PDF draws of an SVG']);
    // Those it doesn't draw too, which it reads
    const unread = await compiled('<clipPath id="c">' + '<g/>'.repeat(1000) + '</clipPath>' + '<rect width="5" height="5" clip-path="url(#c)"/>'.repeat(200));
    expect([...unread.result.unsupported]).toContain('more than the PDF draws of an SVG');
  });

  it('stops at an operator budget when use repeats a long path', async () => {
    const d = 'M0 0' + ' L1 1'.repeat(5000);
    const { result } = await compiled('<defs><path id="p" d="' + d + '"/><g id="g">' + '<use href="#p"/>'.repeat(30) + '</g></defs>' + '<use href="#g"/>'.repeat(30));
    expect([...result.unsupported]).toEqual(['more than the PDF draws of an SVG']);
  });

  it('notes opacity on a group whose shapes overlap, however deep', async () => {
    const { result } = await compiled('<g><rect width="8" height="8"/><rect x="2" width="8" height="8"/></g>', 'width="10" height="10" opacity="0.5"');
    expect([...result.unsupported]).toEqual(['group opacity']);
    const viaUse = await compiled('<defs><g id="pair"><rect width="8" height="8"/><rect x="2" width="8" height="8"/></g></defs><use href="#pair"/>', 'width="10" height="10" opacity="0.5"');
    expect([...viaUse.result.unsupported]).toEqual(['group opacity']);
    const single = await compiled('<g><rect width="8" height="8"/></g>', 'width="10" height="10" opacity="0.5"');
    expect(single.result.unsupported.size).toBe(0);
  });

  it('hides what a clip path of hidden shapes clips', async () => {
    const { ops } = await compiled('<clipPath id="c"><rect width="5" height="5" visibility="hidden"/></clipPath><rect width="9" height="9" clip-path="url(#c)"/>');
    expect(ops).toContain('0 0 m\nh\nW');
  });

  it('fits the viewBox into the box it is drawn in, keeping its aspect ratio', async () => {
    const { doc, result } = await compiled('<rect width="100" height="50"/>');
    const ref = result.form(200, 200);
    const form = doc.context.lookup(ref);
    const text = new TextDecoder().decode(inflateSync((form as PDFRawStream).getContents()));
    // Flipped to y down, then scaled by 2 and centered: (200 - 100) / 2 from the top
    expect(text).toContain('1 0 0 -1 0 200 cm');
    expect(text).toContain('2 0 0 2 0 50 cm');
  });

  it('writes its drawing once, however many places and sizes show it', async () => {
    // Each place copied all its operators: one large SVG shown thousands of times
    const { doc, result } = await compiled('<rect width="100" height="50"/>');
    const drawingOf = (ref: ReturnType<typeof result.form>) => ((doc.context.lookup(ref) as PDFRawStream).dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('XObject'), PDFDict)).get(PDFName.of('D'));
    const a = drawingOf(result.form(200, 200)), b = drawingOf(result.form(30, 90));
    expect(a).toBeDefined();
    expect(b).toBe(a);
    const drawing = new TextDecoder().decode(inflateSync((doc.context.lookup(a as never) as PDFRawStream).getContents()));
    expect(drawing).toContain('100 50 l');
  });
});

describe('SVG markers', () => {
  const arrow = '<marker id="m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10Z" fill="#ff0000"/></marker>';

  it('turns each vertex of a path the way into it, out of it, or between', () => {
    const angles = (d: string) => markerVertices(parsePath(d)).map(v => [v.x, v.y, Math.round(v.angle)]);
    expect(angles('M20 60 H150 V110')).toEqual([[20, 60, 0], [150, 60, 45], [150, 110, 90]]);
    expect(angles('M250 110 V20')).toEqual([[250, 110, -90], [250, 20, -90]]);
    // A curve leaves toward its first control point and arrives from its second
    expect(angles('M0 0 C0 10 10 10 10 0')).toEqual([[0, 0, 90], [10, 0, -90]]);
    // A closed subpath's start and end bisect its closing segment and its first
    expect(angles('M0 0 H10 V10 Z')).toEqual([[0, 0, -67], [10, 0, 45], [10, 10, 158], [0, 0, -67]]);
    // A bisector across the ±180° seam points the right way
    expect(angles('M0 0 L-10 1 L-20 0')).toEqual([[0, 0, 174], [-10, 1, 180], [-20, 0, -174]]);
    // An arc drawn as several curves is still one segment
    expect(angles('M0 0 A10 10 0 0 1 20 0 L30 0')).toEqual([[0, 0, -90], [20, 0, 45], [30, 0, 0]]);
  });

  it('draws marker-end set by a style sheet class, scaled by the stroke width, at the end of the path', async () => {
    const { ops, result } = await compiled('<defs>' + arrow + '<style>.r{stroke:black;stroke-width:2;marker-end:url( #m )}</style></defs><path class="r" d="M10 10 V40"/>');
    expect(result.unsupported.size).toBe(0);
    // Turned down onto (10, 40), scaled by the stroke width, its ref point (6.3, 3.5 in the box) on the vertex
    expect(ops).toContain('0 1 -1 0 10 40 cm\n2 0 0 2 -12.6 -7 cm');
    expect(ops).toContain('0 0 m\n7 0 l\n7 7 l\n0 7 l\nh\nW\nn\n0.7 0 0 0.7 0 0 cm');
    expect(ops).toContain('1 0 0 rg');
  });

  it('reverses a start marker for auto-start-reverse, and reads the marker shorthand, units in user space and a fixed angle', async () => {
    const rev = await compiled('<defs>' + arrow.replace('"auto"', '"auto-start-reverse"') + '</defs><path d="M10 10 H40" stroke="black" marker-start="url(#m)" marker-end="url(#m)"/>');
    expect(rev.ops).toContain('-1 0 0 -1 10 10 cm');
    expect(rev.ops).toContain('1 0 0 1 40 10 cm');
    const short = await compiled('<defs><marker id="d" markerUnits="userSpaceOnUse" orient="90deg" overflow="visible"><circle r="1"/></marker><style>line{marker:url(#d)}</style></defs><line x2="10" y2="10" stroke="black" stroke-width="4"/>');
    expect(short.result.unsupported.size).toBe(0);
    expect(short.ops.match(/^0 1 -1 0 (0 0|10 10) cm\n1 0 0 1 -?0 -?0 cm$/gm)?.length).toBe(2);
    expect(short.ops).not.toContain('W\nn');
  });

  it('draws markers on paths, lines and polylines only, a mid marker at each vertex between, and none in a marker', async () => {
    const { ops } = await compiled('<defs><marker id="d" markerWidth="2" markerHeight="2" marker-end="url(#d)"><path d="M0 0 H1" stroke="lime" marker-end="url(#d)"/></marker></defs>'
      + '<polyline points="0,0 10,0 10,10 20,10" stroke="black" marker-mid="url(#d)"/><rect width="5" height="5" marker-end="url(#d)"/><path d="M0 0 H5" stroke="black" marker-end="url(#nope)"/>');
    expect(ops.match(/0 1 0 RG/g)?.length).toBe(2);
  });
});

describe('GIF images', () => {
  it('refuses a GIF that declares a screen past its pixel budget', () => {
    const buf = new Uint8Array(256);
    const writer = new GifWriter(buf, 16384, 16384, { palette: [0, 0xffffff] });
    writer.addFrame(0, 0, 1, 1, [1]);
    expect(() => gifToPng(buf.subarray(0, writer.end()))).toThrow('GIF too large');
    // Before its pixels are charged to the document's
    expect(() => gifPixels(buf.subarray(0, writer.end()))).toThrow('GIF too large');
  });

  it('charges the first frame\'s pixels as well as the screen\'s, as the decoder allocates both', () => {
    // A 1x1 screen with a frame of 100x100 was charged one pixel
    const buf = new Uint8Array(4096);
    const writer = new GifWriter(buf, 1, 1, { palette: [0, 0xffffff] });
    writer.addFrame(0, 0, 100, 100, new Array(10000).fill(1));
    expect(gifPixels(buf.subarray(0, writer.end()))).toBe(1 + 10000);
  });

  it('charges a PNG\'s APNG frame as well as its header\'s canvas', () => {
    const chunk = (type: string, body: number[]) => {
      const out = [0, 0, 0, 0, ...[...type].map(c => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
      const length = body.length;
      out[0] = length >>> 24; out[1] = (length >>> 16) & 255; out[2] = (length >>> 8) & 255; out[3] = length & 255;
      return out;
    };
    const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10,
      ...chunk('IHDR', [...u32(1), ...u32(1), 8, 6, 0, 0, 0]),
      ...chunk('acTL', [...u32(1), ...u32(0)]),
      ...chunk('fcTL', [...u32(0), ...u32(100), ...u32(100), ...u32(0), ...u32(0), 0, 1, 0, 1, 0, 0]),
      ...chunk('IEND', [])]);
    expect(checkPngSize(png)).toBe(1 + 10000);
  });

  it('reads the first frame as a PNG, with its transparency', async () => {
    const buf = new Uint8Array(2048);
    const writer = new GifWriter(buf, 4, 2, { palette: [0xffffff, 0xff0000] });
    writer.addFrame(0, 0, 4, 2, [0, 1, 1, 0, 1, 1, 1, 1], { transparent: 0 });
    writer.addFrame(0, 0, 4, 2, [1, 1, 1, 1, 1, 1, 1, 1]);
    const gif = buf.subarray(0, writer.end());
    expect(new GifReader(gif).numFrames()).toBe(2);
    expect(imageFormat(gif)).toBe('gif');
    const png = gifToPng(gif);
    expect(imageFormat(png)).toBe('png');
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(png);
    expect([image.width, image.height]).toEqual([4, 2]);
    // The first frame's pixels: transparent, then red (the second frame is all red and opaque)
    const idat = png.indexOf(0x49, 33); // 'I' of IDAT, after the 33-byte signature and IHDR
    const length = new DataView(png.buffer, png.byteOffset + idat - 4, 4).getUint32(0);
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + length));
    expect([...raw.subarray(1, 9)]).toEqual([0, 0, 0, 0, 255, 0, 0, 255]);
  });
});
