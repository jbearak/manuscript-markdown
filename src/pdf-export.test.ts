import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFImage, PDFName, PDFPage, type PDFRawStream } from 'pdf-lib';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';
import { convertDocxToPdf } from './pdf-export';
import { readColumns } from './pdf/docx-model';
import { parseOrdered } from './scoped-xml';
import JSZip from 'jszip';
import { GifWriter } from 'omggif';
import { formatNumber, MAX_MARKER_LENGTH, readDocx } from './pdf/docx-model';
import { bundledFamilyFor, type FaceStyle, FontSet, nameStrings, systemFontDirs, systemFontFinder } from './pdf/fonts';
import { Layout, renderPdf } from './pdf/layout';
import { fastestRun, fastestRunAsync, growthOverSixteenfold, growthOverSixteenfoldAsync, GROWTH_LIMIT } from './test-timing';
import fontkit from '@pdf-lib/fontkit';

/** The names of the fonts a PDF embeds */
function fontNames(doc: PDFDocument): string[] {
  const names: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('FontDescriptor')) {
      names.push(String(obj.get(PDFName.of('FontName'))));
    }
  }
  return names;
}

async function pdfOf(markdown: string) {
  const { docx } = await convertMdToDocx(markdown, {});
  const { pdf, warnings } = await convertDocxToPdf(docx);
  return { doc: await PDFDocument.load(pdf), bytes: pdf, warnings };
}

/** Where each page's runs of text start, as PDF points from the page's bottom left */
function textStarts(doc: PDFDocument): Array<Array<{ x: number; y: number }>> {
  return doc.getPages().map(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : [contents];
    const out: Array<{ x: number; y: number }> = [];
    for (const stream of streams) {
      const ops = new TextDecoder().decode(decodePDFRawStream(stream as PDFRawStream).decode());
      for (const m of ops.matchAll(/1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm/g)) out.push({ x: Number(m[1]), y: Number(m[2]) });
    }
    return out;
  });
}

/** The PDF of `markdown`, its document's w:cols replaced by `cols` and then edited by `edit` */
async function pdfWithColumns(markdown: string, cols: string, edit: (xml: string) => string = xml => xml) {
  const { docx } = await convertMdToDocx(markdown, { sourceDir: path.join(__dirname, '..') });
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const withCols = xml.replace(/<w:cols[^>]*\/>/, cols);
  expect(withCols).not.toBe(xml);
  zip.file('word/document.xml', edit(withCols));
  const { pdf, warnings } = await convertDocxToPdf(await zip.generateAsync({ type: 'uint8array' }));
  const doc = await PDFDocument.load(pdf);
  return { doc, starts: textStarts(doc), warnings };
}

/** `markdown` as a .docx, its first paragraph given `before` twips of space before */
async function docxWithSpaceBefore(markdown: string, before: number) {
  const zip = await JSZip.loadAsync((await convertMdToDocx(markdown, {})).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:p\b([^>]*)>/, '<w:p$1><w:pPr><w:spacing w:before="' + before + '"/></w:pPr>'));
  return zip.generateAsync({ type: 'uint8array' });
}

/** Each page's runs of text as drawn, where they start (PDF points from the bottom left) */
async function drawnText(docx: Uint8Array) {
  const drawn = new Map<PDFPage, Array<{ text: string; x: number; y: number }>>();
  const original = PDFPage.prototype.drawText;
  PDFPage.prototype.drawText = function (this: PDFPage, text: string, options?: Parameters<PDFPage['drawText']>[1]) {
    if (!drawn.has(this)) drawn.set(this, []);
    drawn.get(this)!.push({ text, x: options?.x ?? 0, y: options?.y ?? 0 });
    return original.call(this, text, options);
  };
  try {
    await convertDocxToPdf(docx);
  } finally {
    PDFPage.prototype.drawText = original;
  }
  return [...drawn.values()];
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
/** The lines, by baseline, that start at `x` */
const linesAt = (starts: Array<{ x: number; y: number }>, x: number) => new Set(starts.filter(s => near(s.x, x)).map(s => Math.round(s.y)));
const TWO = '<w:cols w:num="2" w:space="720"/>';
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit'][(i * 7 + seed) % 8]).join(' ');
const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => words(40 + (i % 5) * 9, i) + '.').join('\n\n') + '\n';

describe('the .docx a PDF is laid out from', () => {
  it('is Word export\'s, but not compressed, with the same warnings', async () => {
    // A character Word can't hold, in the .bib file, which the .docx has a copy of
    const markdown = '---\ntitle: T\n---\n\nText [@a].\n\n| a | b |\n|---|---|\n| 1 | 2 |\n', bibtex = '@book{a,\n author = {Smith, Ann},\n title = {A title},\n year = {2001},\n abstract = {One\f two}\n}\n';
    const exported = async (format?: 'pdf') => {
      const { docx, warnings } = await convertMdToDocx(markdown, { bibtex, format });
      const zip = await JSZip.loadAsync(docx);
      // But for the IDs each export makes up
      const parts = await Promise.all(Object.keys(zip.files).map(async name =>
        [name, (await zip.file(name)!.async('string')).replace(/w:rsid\w*="\w*"|<w:rsid\w* [^>]*>|<w1[45]:docId [^>]*>|citationID&quot;:&quot;\w*|\d{4}-\d\d-\d\dT[\d:.]*Z/g, '')]));
      return { docx: Buffer.from(docx), warnings, parts };
    };
    const word = await exported(), pdf = await exported('pdf');
    expect(pdf.parts).toEqual(word.parts);
    expect(pdf.warnings).toEqual(word.warnings);
    expect(pdf.warnings).toEqual([expect.stringContaining('Removed 1 character')]);
    expect(pdf.docx.includes('<w:body>')).toBe(true);
    expect(word.docx.includes('<w:body>')).toBe(false);
  });
});

describe('PDF export', () => {
  it('writes a PDF of the page size and fonts Word would use', async () => {
    const { doc, bytes } = await pdfOf('# Title\n\nHello PDF.\n');
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect([width, height]).toEqual([612, 792]);
    // Calibri is set in Carlito, which has its metrics
    expect(fontNames(doc).some(name => /Carlito/.test(name))).toBe(true);
  });

  it("breaks pages where Word's line height and paragraph spacing put them", async () => {
    // A one-line Normal paragraph is 11pt × 1.2207 (Calibri's Windows
    // ascent plus descent) × 1.15 = 15.45pt tall, and paragraphs are 10pt
    // apart: 25 fit in a 9in-high text area, so 50 take two pages and 51 three.
    const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => 'Line ' + i + '.').join('\n\n') + '\n';
    expect((await pdfOf(paragraphs(50))).doc.getPageCount()).toBe(2);
    expect((await pdfOf(paragraphs(51))).doc.getPageCount()).toBe(3);
  });

  it('puts a landscape section on landscape pages', async () => {
    const { doc } = await pdfOf('Before.\n\n<!-- landscape -->\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<!-- /landscape -->\n\nAfter.\n');
    const sizes = doc.getPages().map(p => { const s = p.getSize(); return [s.width, s.height]; });
    expect(sizes).toContainEqual([792, 612]);
    expect(sizes[0]).toEqual([612, 792]);
  });

  it('sets footnotes, lists, tables, math and tracked changes without error', async () => {
    const { doc } = await pdfOf([
      'Text with a note.[^1] {++added++} {--removed--}',
      '',
      '[^1]: The note.',
      '',
      '1. One',
      '2. Two',
      '   - Nested',
      '',
      '| A | B |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '$$\\frac{a}{b} + \\sqrt{x^2}$$',
      '',
      '> [!WARNING]',
      '> Careful.',
      '',
    ].join('\n'));
    expect(doc.getPageCount()).toBe(1);
  });

  it('warns about a font it has no file for', async () => {
    const { warnings } = await pdfOf('---\nfont: No Such Font Family\n---\n\nText.\n');
    expect(warnings.some(w => w.includes('No Such Font Family'))).toBe(true);
  });
});

describe('PDF export edge cases', () => {
  it('moves lines to the next page without shifting the rest of the section', async () => {
    const model = await readDocx((await convertMdToDocx('Line.')).docx);
    const section = model.sections[0];
    const paragraphs = 2000;
    section.blocks = Array(paragraphs).fill(section.blocks[0]);
    const original = Layout.prototype.items;
    let reads = 0;
    Layout.prototype.items = function (blocks, width, opts) {
      const items = original.call(this, blocks, width, opts);
      return blocks !== section.blocks ? items : new Proxy(items, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      });
    };
    try {
      const doc = await PDFDocument.load((await renderPdf(model)).pdf);
      expect(doc.getPageCount()).toBe(80);
      expect(textStarts(doc).every(page => page.length === 25)).toBe(true);
      expect(reads).toBeLessThan(10 * paragraphs);
    } finally {
      Layout.prototype.items = original;
    }
  });

  it('continues a footnote taller than the room left on its page', async () => {
    const long = Array.from({ length: 120 }, (_, i) => 'Footnote sentence ' + i + ' adds more words to the note.').join(' ');
    const { doc } = await pdfOf('Start.[^1]\n\nAfter.\n\n[^1]: ' + long + '\n');
    expect(doc.getPageCount()).toBe(2);
  });

  it('draws a value as the number its field shows, not its field\'s instruction', async () => {
    const embedResolver = {
      readFile: (p: string) => (p === '/paper/values.json' ? new TextEncoder().encode('{"x": 1.2345}') : null),
      resolveRelative: (base: string, relative: string) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
    };
    const { docx } = await convertMdToDocx('---\nvalues: values.json\n---\n\nOdds rose by {{< var x digits=2 >}} per year.\n', { documentPath: '/paper/paper.md', embedResolver });
    const text = (await drawnText(docx)).flat().map(run => run.text).join('').replace(/\s/g, '');
    expect(text).toContain('Oddsroseby1.23peryear.');
    expect(text).not.toContain('MANUSCRIPT_VALUE');
  });

  it('draws the local numbers of a diagram and appendix tables in captions and references', async () => {
    const source = [
      'See @fig-route, @tbl-jump and @tbl-next.',
      '```mermaid\n%%| label: fig-route\n%%| number: "Diagram #"\n%%| fig-cap: Route\nflowchart LR\n  A --> B\n```',
      '| Site |\n| --- |\n| West |\n\n: **Counts** {#tbl-jump number=A6}',
      '| Site |\n| --- |\n| East |\n\n: More {#tbl-next number=A#}',
    ].join('\n\n');
    const pages = await drawnText((await convertMdToDocx(source)).docx);
    const text = pages.flat().map(run => run.text).join('').replace(/\s/g, '');
    expect(text).toContain('SeeDiagram1,TableA6andTableA7.');
    expect(text).toContain('Diagram1:Route');
    expect(text).toContain('TableA6:Counts');
    expect(text).toContain('TableA7:More');
  });

  it('gives auto-sized tables distinct PDF columns with and without a grid', async () => {
    const pipe = '<!-- table-col-widths: auto -->\n\n|Alpha|Beta|Gamma|\n|---|---|---|\n|one|two|three|\n';
    const merged = '<table data-col-widths="auto"><tr><th colspan="2">Heading</th><th>Total</th></tr>'
      + '<tr><td>one</td><td>two</td><td>three</td></tr></table>';
    for (const md of [pipe, merged]) {
      const [page] = await drawnText((await convertMdToDocx(md)).docx);
      const [one, two, three] = page.slice(-3);
      expect(two.x - one.x).toBeCloseTo(156);
      expect(three.x - two.x).toBeCloseTo(156);
      expect(page.at(-4)!.x).toBeCloseTo(three.x);
    }
  });

  it('repeats only the consecutive header rows at the start of a table', async () => {
    const md = '<table><tr><th>Start</th></tr>' + '<tr><td>first</td></tr>'.repeat(50)
      + '<tr><th>Later</th></tr>' + '<tr><td>second</td></tr>'.repeat(50) + '</table>';
    const pages = await drawnText((await convertMdToDocx(md)).docx);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every(page => page[0].text === 'Start')).toBe(true);
    const body = pages.flatMap(page => page.slice(1).map(run => run.text));
    expect(body).toEqual([...Array(50).fill('first'), 'Later', ...Array(50).fill('second')]);
  });

  it('repeats a header row once a page, and only where a row fits below it', async () => {
    const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => p + i).join('<br>');
    // A tall header with a short row once overflowed the stack
    expect((await pdfOf('| ' + lines(50, 'H') + ' |\n|---|\n| Body |\n')).doc.getPageCount()).toBe(2);
    // A one-line header over a 120-line cell: three pages, not one per header copy
    expect((await pdfOf('| HEADER |\n|---|\n| ' + lines(120, 'L') + ' |\n')).doc.getPageCount()).toBe(3);
  });

  it('splits a tall table row without repeatedly copying and measuring the remaining lines', async () => {
    const model = await readDocx((await convertMdToDocx('|x|\n|-|\n|a|\n')).docx);
    const doc = await PDFDocument.create();
    const layout = new Layout(doc, new FontSet(doc, undefined, []), model);
    await layout.prepare();
    const table = model.sections[0].blocks.find(b => b.kind === 'table');
    if (table?.kind !== 'table') throw new Error('Expected a table');
    table.rows = table.rows.slice(1);
    const p = table.rows[0].cells[0].blocks[0];
    if (p.kind !== 'p') throw new Error('Expected a paragraph');
    const time = (n: number) => {
      p.inlines = Array(n).fill({ kind: 'break', type: 'line', props: p.markProps });
      const row = layout.items([table], 468)[0];
      return fastestRun(() => {
        let rest = row, pieces = 1;
        while (rest.type === 'row' && rest.split) {
          const parts = rest.split(300);
          if (!parts) break;
          rest = parts[1];
          pieces++;
        }
        expect(pieces).toBeGreaterThan(n / 30);
        expect(rest.type === 'row' && rest.height <= 300).toBe(true);
      });
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('moves a tall row to a fresh page without trying every split when no line fits', async () => {
    const model = await readDocx((await convertMdToDocx('Intro.\n\n|x|\n|-|\n|a|\n')).docx);
    const [intro, table] = model.sections[0].blocks;
    if (intro.kind !== 'p' || table.kind !== 'table') throw new Error('Expected a paragraph and table');
    intro.props.line = { rule: 'exact', value: 647 };
    intro.props.after = 0;
    table.rows = table.rows.slice(1);
    table.borders = {};
    const cell = table.rows[0].cells[0];
    const p = cell.blocks[0];
    if (p.kind !== 'p') throw new Error('Expected a paragraph');
    p.inlines = Array(500).fill({ kind: 'break', type: 'line', props: p.markProps });
    let reads = 0;
    cell.margins = new Proxy(cell.margins, {
      get(target, key, receiver) {
        if (key === 'top') reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const pages = (await PDFDocument.load((await renderPdf(model)).pdf)).getPageCount();
    expect(pages).toBe(11);
    expect(reads).toBeLessThan(20 * pages);
  });

  it('splits words in a narrow column without moving every following box', async () => {
    const model = await readDocx((await convertMdToDocx('xx '.repeat(500))).docx);
    const doc = await PDFDocument.create();
    const layout = new Layout(doc, new FontSet(doc, undefined, []), model);
    await layout.prepare();
    const boxes = layout['inlineBoxes'].bind(layout);
    let reads = 0;
    layout['inlineBoxes'] = (p, opts) => new Proxy(boxes(p, opts), {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(layout.items(model.sections[0].blocks, 6).filter(item => item.type === 'line')).toHaveLength(1000);
    expect(reads).toBeLessThan(10000);
  });

  it('starts body text below a footnote continued onto its page', async () => {
    const long = Array.from({ length: 300 }, (_, i) => 'Footnote sentence ' + i + ' adds more words to the note.').join(' ');
    const { doc } = await pdfOf('Start.[^1]\n\n# After\n\n' + Array.from({ length: 80 }, (_, i) => 'Body ' + i + '.').join('\n\n') + '\n\n[^1]: ' + long + '\n');
    // The note fills pages 1 to 3; the body resumes on page 4
    expect(doc.getPageCount()).toBe(7);
  });

  it('warns about characters no font has, and images it does not draw', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-img-'));
    try {
      // A GIF whose image data is cut off: not drawn
      writeFileSync(path.join(dir, 'pic.gif'), new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 10, 0, 0, 0, 0, 0x2c, 1, 2]));
      const { docx } = await convertMdToDocx('# 中文\n\n![pic](pic.gif){width=10px height=10px}\n', { sourceDir: dir });
      // Fonts are looked for only in `dir`, which has none
      const { warnings } = await renderPdf(await readDocx(docx), doc => new FontSet(doc, undefined, [dir]));
      expect(warnings.some(w => w.includes('中文') && w.includes('boxes'))).toBe(true);
      expect(warnings.some(w => w.includes("isn't drawn"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // pdf-lib decodes a PNG's pixels whole, and each APNG frame's, before it
  // refuses an animated one: a few bytes declaring 15000×15000 took 20 s
  // and 2 GB of the extension host's memory
  // Each line of a word wider than its line measured all the rest of it:
  // a 20,000-character word took 6 s, and 100,000 over a minute
  it('lays out a long word without breaks in linear time', async () => {
    const { docx } = await convertMdToDocx('x'.repeat(60000) + '\n');
    const start = performance.now();
    const { pdf } = await convertDocxToPdf(docx);
    expect(performance.now() - start).toBeLessThan(10000);
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(5);
  }, 120000);

  it('lays out a paragraph with many leading runs of spaces in linear time', async () => {
    const model = await readDocx((await convertMdToDocx('x')).docx);
    const doc = await PDFDocument.create();
    const layout = new Layout(doc, new FontSet(doc, undefined, []), model);
    await layout.prepare();
    const p = model.sections[0].blocks[0];
    if (p.kind !== 'p' || p.inlines[0].kind !== 'text') throw new Error('Expected a text paragraph');
    const space = { ...p.inlines[0], text: ' ' };
    const time = (n: number) => {
      const block = { ...p, inlines: [...Array(n).fill(space), ...p.inlines] };
      return fastestRun(() => {
        expect(layout.items([block], 468).filter(item => item.type === 'line')).toHaveLength(1);
      });
    };
    expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
  });

  // Characters with no width, as combining marks in Liberation Serif, kept
  // a split measuring ever longer prefixes: 4,000 of them took 20 s
  it('splits a word with a long run of characters with no width in linear time', async () => {
    const { docx } = await convertMdToDocx('---\nfont: Times New Roman\n---\n\n' + 'x'.repeat(60) + '\u0301'.repeat(20000) + 'x'.repeat(200) + '\n');
    const start = performance.now();
    await convertDocxToPdf(docx);
    expect(performance.now() - start).toBeLessThan(10000);
  }, 120000);

  // pdf-lib holds a PNG's decoded pixels until it saves, unless the image
  // is embedded: ten 7000 × 7000 PNGs, within the pixels allowed, held 2.6 GB
  it('embeds each PNG pdf-lib decodes at once, so its pixels are not held until the PDF is saved', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-png-'));
    try {
      // Of 16 bits a sample, which pdf-lib decodes (see src/pdf/png.ts)
      writeFileSync(path.join(dir, 'a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAAAAABq7kcWAAAAC0lEQVR4nGNoYAAAAQMAgT5MxZMAAAAASUVORK5CYII=', 'base64'));
      const { docx } = await convertMdToDocx('![a](a.png){width=10px height=10px}\n', { sourceDir: dir });
      const events: string[] = [];
      const embed = PDFImage.prototype.embed, save = PDFDocument.prototype.save;
      PDFImage.prototype.embed = function (this: PDFImage) { events.push('embed'); return embed.call(this); };
      PDFDocument.prototype.save = function (this: PDFDocument, ...args: Parameters<PDFDocument['save']>) { events.push('save'); return save.apply(this, args); };
      try {
        await convertDocxToPdf(docx);
      } finally {
        PDFImage.prototype.embed = embed;
        PDFDocument.prototype.save = save;
      }
      expect(events.indexOf('embed')).toBeGreaterThanOrEqual(0);
      expect(events.indexOf('embed')).toBeLessThan(events.indexOf('save'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("PNGs it doesn't decode", () => {
    const chunk = (type: string, body: Uint8Array) => {
      const out = Buffer.alloc(12 + body.length);
      out.writeUInt32BE(body.length, 0);
      out.write(type, 4, 'latin1');
      out.set(body, 8);
      out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
      return out;
    };
    const ihdr = (size: number) => {
      const body = Buffer.alloc(13);
      body.writeUInt32BE(size, 0);
      body.writeUInt32BE(size, 4);
      body[8] = 8; // bit depth
      body[9] = 6; // RGBA
      return chunk('IHDR', body);
    };
    const frame = (seq: number, size: number) => {
      const body = Buffer.alloc(26);
      body.writeUInt32BE(seq, 0);
      body.writeUInt32BE(size, 4);
      body.writeUInt32BE(size, 8);
      return chunk('fcTL', body);
    };
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const idat = chunk('IDAT', zlib.deflateSync(Buffer.alloc(1)));
    const iend = chunk('IEND', new Uint8Array(0));
    const frames: Buffer[] = [];
    for (let k = 0; k < 40; k++) frames.push(frame(k, 5000), idat);
    it.each([
      ['declaring more pixels than the budget', Buffer.concat([signature, ihdr(15000), idat, iend])],
      ['with a second IHDR that does', Buffer.concat([signature, ihdr(10), ihdr(15000), idat, iend])],
      ['animated', Buffer.concat([signature, ihdr(5000), chunk('acTL', Buffer.alloc(8)), ...frames, iend])],
      // Its decoder scanned past the file's end for the zero that ends a
      // text chunk's keyword, forever
      ['ending in a text chunk with no zero', (() => {
        const png = Buffer.concat([signature, ihdr(10), idat, chunk('tEXt', Buffer.from('abc'))]);
        png.fill(1, png.length - 4); // a CRC with no zero byte either
        return png;
      })()],
      // Its decoder read the next chunk's header as the size
      ['with an IHDR too short for its fields', Buffer.concat([signature, chunk('IHDR', new Uint8Array(0)), idat, iend])],
      ['with a chunk longer than the file', Buffer.concat([signature, ihdr(10), idat, Buffer.from([0x7f, 0xff, 0xff, 0xff]), Buffer.from('PLTE')])],
    ])('%s', async (_name, png) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-png-'));
      try {
        writeFileSync(path.join(dir, 'big.png'), png);
        const { docx } = await convertMdToDocx('![big](big.png){width=10px height=10px}\n', { sourceDir: dir });
        const start = performance.now();
        const { warnings } = await convertDocxToPdf(docx);
        expect(performance.now() - start).toBeLessThan(3000);
        expect(warnings.some(w => w.includes("isn't drawn"))).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 120000);
  });

  describe('SVG and GIF images', () => {
    const CHART = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><g transform="translate(10,10)">'
      + '<rect width="80" height="60" fill="#4c78a8" stroke="black"/><text x="40" y="80" text-anchor="middle" font-size="12">Label</text></g></svg>';
    const FILTERED = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="80" height="60" filter="url(#blur)"/></svg>';
    /** A 4×2 GIF: two frames, the first with a transparent color */
    function gif(): Uint8Array {
      const buf = new Uint8Array(2048);
      const writer = new GifWriter(buf, 4, 2, { palette: [0xffffff, 0xff0000] });
      writer.addFrame(0, 0, 4, 2, [0, 1, 1, 0, 1, 1, 1, 1], { transparent: 0 });
      writer.addFrame(0, 0, 4, 2, [1, 1, 1, 1, 1, 1, 1, 1]);
      return buf.slice(0, writer.end());
    }
    /** The PDF's image and form XObjects */
    function xobjects(doc: PDFDocument) {
      const found: { subtype: string; width?: number; height?: number; smask: boolean }[] = [];
      for (const [, obj] of doc.context.enumerateIndirectObjects()) {
        const dict = obj instanceof PDFDict ? obj : (obj as { dict?: PDFDict }).dict;
        if (!(dict instanceof PDFDict) || dict.get(PDFName.of('Type')) !== PDFName.of('XObject')) continue;
        const num = (key: string) => { const v = dict.get(PDFName.of(key)); return v ? Number(String(v)) : undefined; };
        found.push({ subtype: String(dict.get(PDFName.of('Subtype'))), width: num('Width'), height: num('Height'), smask: dict.has(PDFName.of('SMask')) });
      }
      return found;
    }
    async function exported(files: Record<string, string | Uint8Array>, markdown: string, edit?: (zip: JSZip) => Promise<void>) {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-svg-'));
      try {
        for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
        const { docx } = await convertMdToDocx(markdown, { sourceDir: dir });
        const zip = await JSZip.loadAsync(docx);
        if (edit) await edit(zip);
        const { pdf, warnings } = await convertDocxToPdf(await zip.generateAsync({ type: 'uint8array' }));
        return { doc: await PDFDocument.load(pdf), warnings };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    /** Word's pattern: the blip shows a PNG and keeps the SVG in asvg:svgBlip */
    async function addPngFallback(zip: JSZip) {
      zip.file('word/media/fallback.png', readFileSync(path.join(__dirname, '..', 'sample.png')));
      const relsPath = 'word/_rels/document.xml.rels';
      zip.file(relsPath, (await zip.file(relsPath)!.async('string')).replace('</Relationships>',
        '<Relationship Id="rIdPng9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fallback.png"/></Relationships>'));
      zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<a:blip r:embed="([^"]+)"\/>/,
        '<a:blip r:embed="rIdPng9"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="$1"/></a:ext></a:extLst></a:blip>'));
    }

    it('draws an SVG as vector graphics and a GIF as its first frame, without warnings', async () => {
      const { doc, warnings } = await exported({ 'chart.svg': CHART, 'dot.gif': gif() }, '![chart](chart.svg)\n\n![dot](dot.gif){width=40px}\n');
      expect(warnings).toEqual([]);
      const found = xobjects(doc);
      // The SVG is two forms, its drawing and the one placing it; the GIF a
      // 4×2 image with a soft mask (itself an image) for its transparency
      expect(found.filter(x => x.subtype === '/Form').length).toBe(2);
      expect(found.filter(x => x.subtype === '/Image').map(x => [x.width, x.height, x.smask])).toEqual(expect.arrayContaining([[4, 2, true], [4, 2, false]]));
      expect(found.filter(x => x.subtype === '/Image').length).toBe(2);
    });

    it('lays an SVG or GIF out in the room a PNG of its size takes', async () => {
      const filler = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + i + ' of text that fills the page.').join('\n\n');
      const pages = async (file: string, content: string | Uint8Array) =>
        (await exported({ [file]: content }, filler + '\n\n![a](' + file + '){width=6in height=4in}\n\n' + filler + '\n')).doc.getPageCount();
      const png = await pages('a.png', readFileSync(path.join(__dirname, '..', 'sample.png')));
      expect(await pages('a.svg', CHART)).toBe(png);
      expect(await pages('a.gif', gif())).toBe(png);
    });

    it("draws an SVG's PNG fallback where the SVG has what isn't drawn", async () => {
      const { doc, warnings } = await exported({ 'f.svg': FILTERED }, '![f](f.svg)\n', addPngFallback);
      expect(warnings).toEqual([]);
      const found = xobjects(doc);
      expect(found.filter(x => x.subtype === '/Form')).toEqual([]);
      expect(found.filter(x => x.subtype === '/Image').length).toBeGreaterThan(0);
    });

    it('draws an SVG it can draw in full rather than its fallback', async () => {
      const { doc, warnings } = await exported({ 'c.svg': CHART }, '![c](c.svg)\n', addPngFallback);
      expect(warnings).toEqual([]);
      const found = xobjects(doc);
      expect(found.filter(x => x.subtype === '/Form').length).toBe(2);
      expect(found.filter(x => x.subtype === '/Image')).toEqual([]);
    });

    it("draws what it can of an SVG with no fallback, and warns about the rest", async () => {
      const { doc, warnings } = await exported({ 'f.svg': FILTERED }, '![f](f.svg)\n');
      expect(xobjects(doc).filter(x => x.subtype === '/Form').length).toBe(2);
      expect(warnings.some(w => w.includes('SVG image') && w.includes('filter'))).toBe(true);
    });
  });

  it("reads a note's images through its own part's relationships", async () => {
    const { docx } = await convertMdToDocx('Body.[^1]\n\n[^1]: ![pic](sample.png){width=1in}\n', { sourceDir: path.join(__dirname, '..') });
    const note = [...(await readDocx(docx)).footnotes.values()][0];
    const images = note.flatMap(b => b.kind === 'p' ? b.inlines.filter(i => i.kind === 'image') : []);
    expect(images.map(i => i.kind === 'image' && !!i.data)).toEqual([true]);
  });

  it("reads a section's page numbering and even-page headers", async () => {
    const { docx } = await convertMdToDocx('Text.\n', {});
    const zip = await JSZip.loadAsync(docx);
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    // A template's header: in a folder of its own, in UTF-16, with a simple PAGE field
    const header = '<?xml version="1.0" encoding="UTF-16"?><w:hdr ' + W + '><w:p><w:r><w:t>EVEN</w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:b/></w:rPr><w:t>1</w:t></w:r></w:fldSimple><w:fldSimple w:instr=" NUMPAGES "><w:r><w:rPr><w:vanish/></w:rPr><w:t>9</w:t></w:r></w:fldSimple></w:p></w:hdr>';
    zip.file('word/headers/running-title.xml', new Uint8Array([0xFF, 0xFE, ...Array.from(header).flatMap(c => [c.charCodeAt(0) & 0xFF, c.charCodeAt(0) >> 8])]));
    const rels = (await zip.file('word/_rels/document.xml.rels')!.async('string'))
      .replace('</Relationships>', '<Relationship Id="rIdH9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headers/running-title.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', rels);
    const document = (await zip.file('word/document.xml')!.async('string'))
      .replace(/<w:sectPr([^>]*)>/, '<w:sectPr$1><w:headerReference w:type="even" r:id="rIdH9" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>')
      .replace(/(<w:pgMar[^>]*\/>)/, '$1<w:pgNumType w:fmt="lowerRoman" w:start="5"/>');
    zip.file('word/document.xml', document);
    zip.file('word/settings.xml', (await zip.file('word/settings.xml')!.async('string')).replace(/(<w:defaultTabStop[^>]*\/>)/, '<w:evenAndOddHeaders/>$1'));
    const model = await readDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect([model.sections[0].pageNumberStart, model.sections[0].pageNumberFormat, model.evenAndOddHeaders, !!model.sections[0].headers.even])
      .toEqual([5, 'lowerRoman', true, true]);
    const even = model.sections[0].headers.even![0];
    expect(even.kind === 'p' && even.inlines.map(i => i.kind === 'text' ? i.text : i.kind)).toEqual(['EVEN', 'field']);
    // The page number is set as the field's result run is: bold
    expect(even.kind === 'p' && even.inlines[1].kind === 'field' && even.inlines[1].props.bold).toBe(true);
  });
});

describe('list markers from a Word template', () => {
  async function markers(edit: (xml: string) => string, style = '') {
    const md = '- A\n- B\n\n1. One\n2. Two';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    zip.file('word/numbering.xml', edit(await zip.file('word/numbering.xml')!.async('string')));
    if (style) zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('</w:styles>', style + '</w:styles>'));
    const templateDocx = await zip.generateAsync({ type: 'uint8array' });
    const [page] = await drawnText((await convertMdToDocx(md, { templateDocx })).docx);
    return page.map(run => run.text).join('');
  }

  it('keeps the parent number in a template marker when a sublist starts at 5', async () => {
    const md = '3. Parent\n\n   5. Child\n   6. Child two\n4. Parent two\n   1. Child three';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const numbering = await zip.file('word/numbering.xml')!.async('string');
    zip.file('word/numbering.xml', numbering.replaceAll('%2.', '%1.%2.'));
    const templateDocx = await zip.generateAsync({ type: 'uint8array' });
    const { docx } = await convertMdToDocx(md, { templateDocx });
    const blocks = (await readDocx(docx)).sections[0].blocks;
    expect(blocks.map(p => p.kind === 'p' && p.props.numbering?.text)).toEqual(['3.', '3.5.', '3.6.', '4.', '4.1.']);
  });

  it('draws legal numbering in decimal only on the template level that requests it', async () => {
    const md = '1. Part\n   1. Clause\n2. Next\n   1. Last';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const numbering = (await zip.file('word/numbering.xml')!.async('string'))
      .replace('<w:numFmt w:val="decimal"/>', '<w:numFmt w:val="upperRoman"/>')
      .replace('<w:lvlText w:val="%2."/>', '<w:isLgl/><w:lvlText w:val="%1.%2."/>');
    for (const enabled of [true, false]) {
      const override = '<w:lvlOverride w:ilvl="1"><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/>'
        + (enabled ? '' : '<w:isLgl w:val="0"/>') + '</w:lvl></w:lvlOverride>';
      zip.file('word/numbering.xml', numbering.replace('<w:abstractNumId w:val="1"/>', match => match + override));
      const templateDocx = await zip.generateAsync({ type: 'uint8array' });
      const [page] = await drawnText((await convertMdToDocx(md, { templateDocx })).docx);
      expect(page.map(run => run.text).join('')).toBe(enabled ? 'I.Part1.1.ClauseII.Next2.1.Last' : 'I.PartI.a.ClauseII.NextII.a.Last');
    }
  });

  it('draws bullets defined through a numbering style', async () => {
    const style = '<w:style w:type="numbering" w:styleId="MyList"><w:name w:val="MyList"/>'
      + '<w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>';
    const result = await markers(xml => xml.replace('<w:num ', '<w:abstractNum w:abstractNumId="8"><w:numStyleLink w:val="MyList"/></w:abstractNum>'
      + '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num><w:num ')
      .replace(/(<w:num w:numId="1"[^>]*><w:abstractNumId w:val=")0/, (_, prefix) => prefix + '8'), style);
    expect(result).toBe('•A•B1.One2.Two');
  });

  it('matches list IDs by their numeric value', async () => {
    expect(await markers(xml => xml.replace('w:numId="2"', 'w:numId="+02"')
      .replace('w:abstractNumId="1"', 'w:abstractNumId="01"'))).toBe('•A•B1.One2.Two');
  });

  it('keeps the marker and start when an instance overrides just the number format', async () => {
    const result = await markers(xml => xml.replace(/(<w:num w:numId="2"[^>]*><w:abstractNumId w:val="1"\/>)/,
      '$1<w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="42"/><w:numFmt w:val="upperRoman"/></w:lvl></w:lvlOverride>'));
    expect(result).toBe('•A•BI.OneII.Two');
  });
});

describe('a template header or footer', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const para = (text: string) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
  /** A document of a few pages, its header's and footer's bodies `header` and `footer` */
  async function withHeaderAndFooter(header: string, footer: string, md = paragraphs(40)) {
    const { docx } = await convertMdToDocx(md, {});
    const zip = await JSZip.loadAsync(docx);
    zip.file('word/header9.xml', '<w:hdr ' + W + '>' + header + '</w:hdr>');
    zip.file('word/footer9.xml', '<w:ftr ' + W + '>' + footer + '</w:ftr>');
    const rels = (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('</Relationships>',
      '<Relationship Id="rIdH9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header9.xml"/>'
      + '<Relationship Id="rIdF9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer9.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', rels);
    const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string'))
      .replace(/<w:sectPr([^>]*)>(?![\s\S]*<w:sectPr\b)/, '<w:sectPr$1><w:headerReference w:type="default" r:id="rIdH9" ' + R + '/><w:footerReference w:type="default" r:id="rIdF9" ' + R + '/>'));
    return zip.generateAsync({ type: 'uint8array' });
  }
  const WARNING = 'A header or footer is too large to draw on every page; the PDF leaves it out';

  it('uses the supported choice in a template header before its fallback', async () => {
    const header = '<w:p><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
      + '<mc:Choice Requires="w"><w:r><w:t>Current</w:t></w:r></mc:Choice>'
      + '<mc:Fallback><w:r><w:t>Old</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>';
    const [page] = await drawnText(await withHeaderAndFooter(header, '', 'Body.'));
    expect(page.map(run => run.text)).toEqual(['Body.', 'Current']);
  });

  it('draws Symbol characters as Unicode and keeps Wingdings check marks', async () => {
    const header = '<w:p><w:r><w:sym w:font="Symbol" w:char="F0A3"/><w:sym w:font="Symbol" w:char="F061"/>'
      + '<w:sym w:font="SYMBOL" w:char="0062"/><w:sym w:font="Wingdings" w:char="F0FC"/></w:r></w:p>';
    const [page] = await drawnText(await withHeaderAndFooter(header, '', 'Body.'));
    expect(page.map(run => run.text).join('')).toBe('Body.≤αβ✓');
  });

  it('draws the legacy Word page number in a footer on each page', async () => {
    const footer = '<w:p><w:r><w:t>p.</w:t><w:pgNum/></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:pgNum/></w:r></w:p>';
    const pages = await drawnText(await withHeaderAndFooter('', footer, 'Body.\n\n'.repeat(50)));
    expect(pages.map(page => page.slice(-2).map(run => run.text))).toEqual([['p.', '1'], ['p.', '2']]);
  });

  it('draws the legacy page number in decimal and a PAGE field in the section\'s format', async () => {
    // ISO/IEC 29500-1 17.3.3.22: a page number block shows ascending
    // decimal numbers, whatever the section's page number format
    const footer = '<w:p><w:r><w:pgNum/><w:t>/</w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
    const zip = await JSZip.loadAsync(await withHeaderAndFooter('', footer, 'Body.\n\n'.repeat(50)));
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string'))
      .replace(/(<w:pgMar[^>]*\/>)(?![\s\S]*<w:pgMar\b)/, '$1<w:pgNumType w:fmt="lowerRoman"/>'));
    const pages = await drawnText(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages.map(page => page.slice(-3).map(run => run.text).join(''))).toEqual(['1/i', '2/ii']);
  });

  it('updates mixed-case page fields in a template instead of drawing cached numbers', async () => {
    const header = '<w:p><w:fldSimple w:instr=" page "><w:r><w:t>88</w:t></w:r></w:fldSimple></w:p>';
    const footer = '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> Num</w:instrText>'
      + '<w:instrText>Pages </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>99</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const pages = await drawnText(await withHeaderAndFooter(header, footer, 'Body.\n\n'.repeat(50)));
    expect(pages.map(page => page.slice(-2).map(run => run.text))).toEqual([['1', '2'], ['2', '2']]);
  });

  it('shares the remaining header width across unsized columns and counts skipped grid positions', async () => {
    const cell = (text: string) => '<w:tc>' + para(text) + '</w:tc>';
    const header = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol w:w="2400"/><w:gridCol/></w:tblGrid>'
      + '<w:tr>' + cell('A') + cell('B') + cell('C') + '</w:tr></w:tbl>';
    const footer = '<w:tbl><w:tr><w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="1"/></w:trPr>'
      + cell('Middle') + '</w:tr></w:tbl>';
    const [page] = await drawnText(await withHeaderAndFooter(header, footer, 'Body.'));
    const [, a, b, c, middle] = page;
    expect(b.x - a.x).toBeCloseTo(174);
    expect(c.x - b.x).toBeCloseTo(120);
    expect(middle.x - a.x).toBeCloseTo(156);
  });

  it('positions a header cell after the grid columns its row skips', async () => {
    const cell = (text: string) => '<w:tc>' + para(text) + '</w:tc>';
    const table = '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>'
      + '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' + cell('Age') + '</w:tr>'
      + '<w:tr>' + cell('Ann') + cell('30') + '</w:tr></w:tbl>';
    const [page] = await drawnText(await withHeaderAndFooter(table, '', 'Body.'));
    const [, age, ann, years] = page;
    expect(age.x).toBe(years.x);
    expect(age.x - ann.x).toBeCloseTo(120);
  });

  it('draws header table rows and cells inside content controls and custom XML', async () => {
    const control = (text: string) => '<w:sdt><w:sdtContent>' + text + '</w:sdtContent></w:sdt>';
    const custom = (text: string) => '<w:customXml w:element="cell">' + text + '</w:customXml>';
    const cell = (text: string) => '<w:tc>' + para(text) + '</w:tc>';
    const table = '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
      + control('<w:tr>' + custom(cell('First')) + cell('Second') + '</w:tr>')
      + '<w:tr>' + cell('Third') + control(cell('Fourth')) + '</w:tr></w:tbl>';
    const [page] = await drawnText(await withHeaderAndFooter(table, '', 'Body.'));
    expect(page.map(run => run.text)).toEqual(['Body.', 'First', 'Second', 'Third', 'Fourth']);
  });

  it('reads and prepares a shared header once whether referenced again or inherited', async () => {
    const zip = await JSZip.loadAsync(await withHeaderAndFooter(para('X'.repeat(3000)), '', 'Body.'));
    const xml = await zip.file('word/document.xml')!.async('string');
    const ref = xml.match(/<w:headerReference[^>]*\/>/)![0];
    const section = (reference: string) => '<w:p><w:pPr><w:sectPr>' + reference + '</w:sectPr></w:pPr></w:p>';
    zip.file('word/document.xml', xml.replace('<w:body>', '<w:body>' + section(ref) + section('').repeat(10)));
    const model = await readDocx(await zip.generateAsync({ type: 'uint8array' }));
    const headers = model.sections.map(section => section.headers.default);
    expect(headers).toHaveLength(12);
    expect(new Set(headers).size).toBe(1);
    const paragraph = headers[0]![0];
    if (paragraph.kind !== 'p') throw new Error('Missing header paragraph');
    const inlines = paragraph.inlines;
    let reads = 0;
    Object.defineProperty(paragraph, 'inlines', { get: () => { reads++; return inlines; } });
    expect((await renderPdf(model)).warnings).toContain(WARNING);
    // Once in preparation and once to check its size before drawing.
    expect(reads).toBeLessThanOrEqual(2);
  });

  // A template's header of 2,000 words, laid out and drawn on each of 200 pages, took 14 s and 2.3 GB
  it('is left out, with a warning, and a smaller one drawn', async () => {
    const edited = await withHeaderAndFooter(para('Large ' + 'header '.repeat(300)), para('Small ' + 'footer '.repeat(200)));
    const pages = await drawnText(edited);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.some(t => t.text.includes('Large'))).toBe(false);
      expect(page.some(t => t.text.includes('Small'))).toBe(true);
    }
    expect((await convertDocxToPdf(edited)).warnings).toContain(WARNING);
  });

  it('counts a table\'s rows, though they have no cells', async () => {
    const table = '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' + '<w:tr></w:tr>'.repeat(2500) + '</w:tbl>' + para('');
    expect((await convertDocxToPdf(await withHeaderAndFooter(table, para('Small')))).warnings).toContain(WARNING);
  });

  it('counts a paragraph\'s list marker, which lvlText gives', async () => {
    const edited = await JSZip.loadAsync(await withHeaderAndFooter('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>'.repeat(2), para('Small'), '1. a\n\n' + paragraphs(40)));
    const numbering = await edited.file('word/numbering.xml')!.async('string');
    edited.file('word/numbering.xml', numbering.replace(/(<w:abstractNum w:abstractNumId="1"[\s\S]*?<w:lvlText w:val=")[^"]*/, (_all, head: string) => head + 'M'.repeat(MAX_MARKER_LENGTH)));
    expect((await convertDocxToPdf(await edited.generateAsync({ type: 'uint8array' }))).warnings).toContain(WARNING);
  });
});

describe('a template\'s columns', () => {
  // A template says its page's width too, so a huge page let a huge w:num
  // through the half-inch check, and each column was laid out
  it('reads at most 44 columns and footnote columns, however wide the page', async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx('Text.\n', {})).docx);
    const document = (await zip.file('word/document.xml')!.async('string'))
      .replace(/<w:pgSz[^>]*\/>/, '<w:pgSz w:w="2000000000000" w:h="15840"/>')
      .replace(/<w:cols[^>]*\/>/, '<w:cols w:num="30000000" w:space="0"/><w15:footnoteColumns xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" w:val="30000000"/>');
    zip.file('word/document.xml', document);
    const section = (await readDocx(await zip.generateAsync({ type: 'uint8array' }))).sections[0];
    expect(section.columns.length).toBe(44);
    expect(section.footnoteColumns?.length).toBe(44);
  });
});

// Letter, one-inch margins: 468pt of text; two columns 36pt apart are 216pt wide, the second at x = 324
describe('columns', () => {
  it('flows text down the first column, then the second, then the next page', async () => {
    const { doc, starts, warnings } = await pdfWithColumns(paragraphs(40), TWO);
    expect(warnings).toEqual([]);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const [first] = starts;
    // Lines side by side, starting at each column's left
    const both = [...linesAt(first, 72)].filter(y => linesAt(first, 324).has(y));
    expect(both.length).toBeGreaterThan(20);
    // Nothing starts in the space between them
    expect(first.some(s => s.x > 288.5 && s.x < 323.5)).toBe(false);
    // The second column starts at the top, as the first does
    expect(Math.max(...linesAt(first, 324))).toBe(Math.max(...linesAt(first, 72)));
  });

  it('sets columns of their own widths, and a paragraph set again in a wider one', async () => {
    const cols = '<w:cols w:equalWidth="0"><w:col w:w="3000" w:space="720"/><w:col w:w="5640"/></w:cols>';
    const { starts } = await pdfWithColumns(paragraphs(40), cols);
    // The second column at 72 + 150 + 36; its lines reach past the first column's width
    const second = starts[0].filter(s => s.x >= 257.5);
    expect(linesAt(starts[0], 258).size).toBeGreaterThan(20);
    expect(Math.max(...second.map(s => s.x))).toBeGreaterThan(258 + 150 + 36);
    expect(starts[0].some(s => s.x > 222.5 && s.x < 257.5)).toBe(false);
  });

  it('starts the text after a column break at the next column\'s top, and after the last at the next page', async () => {
    const { doc, starts } = await pdfWithColumns('Before the break, after the break.\n\nNext paragraph.\n', TWO,
      xml => xml.replace(/Before the break, ([^<]*)<\/w:t><\/w:r>/, 'Before the break, </w:t></w:r><w:r><w:br w:type="column"/></w:r><w:r><w:t xml:space="preserve">$1</w:t></w:r>'));
    expect(doc.getPageCount()).toBe(1);
    const top = Math.max(...starts[0].map(s => s.y));
    expect(starts[0].some(s => near(s.x, 324) && near(s.y, top))).toBe(true);
    // In a section of one column, a column break starts a page
    const one = await pdfWithColumns('Before the break, after the break.\n', '<w:cols w:num="1" w:space="720"/>',
      xml => xml.replace(/Before the break, ([^<]*)<\/w:t><\/w:r>/, 'Before the break, </w:t></w:r><w:r><w:br w:type="column"/></w:r><w:r><w:t xml:space="preserve">$1</w:t></w:r>'));
    expect(one.doc.getPageCount()).toBe(2);
  });

  it('balances the columns above a continuous section break, and starts the next section below them', async () => {
    const body = Array.from({ length: 6 }, (_, i) => 'Column paragraph ' + i + '.').join('\n\n') + '\n\nAfter the columns, across the page.\n';
    const { doc, starts } = await pdfWithColumns(body, TWO, xml => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>').replace(TWO, '<w:cols w:space="720"/>');
      // The two-column section ends with the sixth paragraph; the last section, one column, follows on the same page
      let n = 0;
      return xml.replace(sectPr, last).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => ++n === 6 ? m + '<w:pPr>' + sectPr + '</w:pPr>' : m);
    });
    expect(doc.getPageCount()).toBe(1);
    const left = linesAt(starts[0], 72), right = linesAt(starts[0], 324);
    // Three paragraphs a column
    expect(right.size).toBe(3);
    const last = Math.min(...left);
    expect(Math.min(...right)).toBeGreaterThan(last);
    expect([...left].filter(y => y > last).length).toBe(3);
  });

  it("sets a footnote at the foot of the column that refers to it, or across the page where the section says so", async () => {
    const markdown = 'First column.\n\nSecond column.[^1]\n\n[^1]: The note.\n';
    const breakBefore = (xml: string) => xml.replace(/(<w:r><w:t[^>]*>Second column\.)/, '<w:r><w:br w:type="column"/></w:r>$1');
    const own = await pdfWithColumns(markdown, TWO, breakBefore);
    const foot = (starts: Array<{ x: number; y: number }>) => starts.filter(s => s.y < 150);
    expect(foot(own.starts[0]).length).toBeGreaterThan(0);
    expect(foot(own.starts[0]).every(s => s.x >= 323.5)).toBe(true);
    const across = await pdfWithColumns(markdown, TWO + '<w15:footnoteColumns w:val="1"/>', breakBefore);
    expect(foot(across.starts[0]).some(s => near(s.x, 72))).toBe(true);
  });

  it('sets footnotes in columns of their own across the page, balanced, where the section says so', async () => {
    const notes = ['alpha', 'bravo', 'charlie', 'delta'];
    const markdown = notes.map((n, i) => 'Mark ' + n + '[^n' + i + '].').join('\n\n') + '\n\n'
      + notes.map((n, i) => '[^n' + i + ']: Note ' + n + '.').join('\n\n') + '\n';
    const foot = (starts: Array<{ x: number; y: number }>) => starts.filter(s => s.y < 150);
    // One column of text, two of notes: (468 - 36) / 2 = 216 pt wide, the second at 72 + 216 + 36
    const { starts } = await pdfWithColumns(markdown, '<w:cols w:num="1" w:space="720"/><w15:footnoteColumns w:val="2"/>');
    const left = foot(starts[0]).filter(s => near(s.x, 72)), right = foot(starts[0]).filter(s => near(s.x, 324));
    // Each note's number, two notes to a column, side by side
    expect(left.length).toBe(2);
    expect(right.length).toBe(2);
    expect([...linesAt(left, 72)]).toEqual([...linesAt(right, 324)]);
    // A note too long for its column wraps at its width
    const long = await pdfWithColumns('Mark[^1].\n\n[^1]: ' + words(40, 1) + '.\n', '<w:cols w:num="1" w:space="720"/><w15:footnoteColumns w:val="2"/>');
    const wide = await pdfWithColumns('Mark[^1].\n\n[^1]: ' + words(40, 1) + '.\n', '<w:cols w:num="1" w:space="720"/><w15:footnoteColumns w:val="1"/>');
    expect(linesAt(foot(long.starts[0]), 72).size + linesAt(foot(long.starts[0]), 324).size).toBeGreaterThan(linesAt(foot(wide.starts[0]), 72).size);
    // Two columns of text with notes in two columns of their own: across the page, not under each column
    const both = await pdfWithColumns(markdown, TWO + '<w15:footnoteColumns w:val="2"/>');
    expect(foot(both.starts[0]).filter(s => near(s.x, 72)).length).toBe(2);
    expect(foot(both.starts[0]).filter(s => near(s.x, 324)).length).toBe(2);
  });

  it('keeps the lines widow control holds together in one footnote column', async () => {
    // A note of two lines at the columns' width: widow control keeps them together
    const { starts } = await pdfWithColumns('Mark[^1].\n\n[^1]: ' + words(14, 1) + '.\n', '<w:cols w:num="1" w:space="720"/><w15:footnoteColumns w:val="2"/>');
    const foot = starts[0].filter(s => s.y < 150);
    expect(linesAt(foot, 72).size + linesAt(foot, 77.5).size).toBeGreaterThan(0);
    expect(foot.filter(s => s.x > 300).length).toBe(0);
  });

  it('sets footnote columns as tall as their lines, whatever the space after the notes', async () => {
    const markdown = 'Mark alpha[^n0].\n\nMark bravo[^n1].\n\n[^n0]: Note alpha.\n\n[^n1]: Note bravo.\n';
    const noteBaselines = async (after: number) => {
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown, {})).docx);
      const styles = await zip.file('word/styles.xml')!.async('string');
      zip.file('word/styles.xml', styles.replace(/(<w:style [^>]*w:styleId="FootnoteText">[\s\S]*?)(<w:rPr>)/, '$1<w:pPr><w:spacing w:after="' + after + '"/></w:pPr>$2'));
      const xml = await zip.file('word/document.xml')!.async('string');
      zip.file('word/document.xml', xml.replace(/<w:cols[^>]*\/>/, '<w:cols w:space="720"/><w15:footnoteColumns w:val="2"/>'));
      return (await drawnText(await zip.generateAsync({ type: 'uint8array' })))[0].filter(r => r.text === 'Note').map(r => Math.round(r.y));
    };
    // One note to a column, each at the foot's bottom line: the space after the first falls between columns
    const without = await noteBaselines(0);
    expect(without.length).toBe(2);
    expect(without[0]).toBe(without[1]);
    expect(await noteBaselines(600)).toEqual(without);
  });

  it('keeps a table with header rows out of the balancing before a continuous break', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => '| row ' + i + ' | value ' + i + ' |').join('\n');
    const { docx } = await convertMdToDocx('| Name | Value |\n|---|---|\n' + rows + '\n\nEnd.\n\nAcross.\n', {});
    const zip = await JSZip.loadAsync(docx);
    const xml = (await zip.file('word/document.xml')!.async('string')).replace(/<w:cols[^>]*\/>/, TWO);
    const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
    const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>').replace(TWO, '<w:cols w:space="720"/>');
    // The two-column section ends with "End."; the last section, one column, follows on its page
    zip.file('word/document.xml', xml.replace(sectPr, last).replace(/(<w:p\b[^>]*>)(<w:r><w:t[^>]*>End\.)/, '$1<w:pPr>' + sectPr + '</w:pPr>$2'));
    const page = (await drawnText(await zip.generateAsync({ type: 'uint8array' })))[0];
    // No row in the second column without the header above it
    const right = page.filter(r => r.x > 300 && r.y > 400).map(r => r.text);
    if (right.some(t => t === 'row')) expect(right).toContain('Name');
  });

  it('keeps a column break, and lines set for one width, out of the balancing before a continuous break', async () => {
    // The two-column section ends with paragraph `n`; the last, one column, follows on its page
    const sections = (n: number, cols: string) => (xml: string) => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>').replace(cols, '<w:cols w:space="720"/>');
      let i = 0;
      return xml.replace(sectPr, last).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => ++i === n ? m + '<w:pPr>' + sectPr + '</w:pPr>' : m);
    };
    const six = Array.from({ length: 6 }, (_, i) => 'Column paragraph ' + i + '.').join('\n\n') + '\n\nAfter.\n';
    const broken = await pdfWithColumns(six, TWO, xml => sections(6, TWO)(xml.replace(/(<w:r><w:t[^>]*>Column paragraph 1\.)/, '<w:r><w:br w:type="column"/></w:r>$1')));
    expect(linesAt(broken.starts[0], 324).size).toBe(5);
    const unequal = '<w:cols w:equalWidth="0"><w:col w:w="7200" w:space="720"/><w:col w:w="1440"/></w:cols>';
    const wide = await pdfWithColumns(paragraphs(3) + '\nAfter.\n', unequal, sections(3, unequal));
    expect(Math.max(...wide.starts[0].map(s => s.x))).toBeLessThan(540);
  });

  it('keeps the text after a column break in the next column, and a note continued at a narrower foot inside it', async () => {
    const unequal = '<w:cols w:equalWidth="0"><w:col w:w="7200" w:space="720"/><w:col w:w="1440"/></w:cols>';
    const { doc } = await pdfWithColumns('First paragraph.\n\nBefore the break, after.\n', unequal,
      xml => xml.replace(/Before the break, ([^<]*)<\/w:t><\/w:r>/, 'Before the break, </w:t></w:r><w:r><w:br w:type="column"/></w:r><w:r><w:t xml:space="preserve">$1</w:t></w:r>'));
    expect(doc.getPageCount()).toBe(1);
    const long = Array.from({ length: 300 }, (_, i) => 'Footnote sentence ' + i + ' adds words.').join(' ');
    const note = await pdfWithColumns('Start.[^1]\n\n' + paragraphs(2) + '\n[^1]: ' + long + '\n', unequal);
    expect(Math.max(...note.starts.flat().map(s => s.x))).toBeLessThan(540);
  });

  it('sets a note below a section of columns apart from the notes under the columns', async () => {
    // One column, then two, then one again, each continuous, each with a note
    const md = 'Top.[^a]\n\nLeft.[^b]\n\nRight.\n\nBottom.[^c]\n\n[^a]: Note a.\n\n[^b]: Note b.\n\n[^c]: Note c.\n';
    const one = '<w:cols w:num="1" w:space="720"/>';
    const { starts } = await pdfWithColumns(md, one, xml => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const two = sectPr.replace(one, TWO).replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      let i = 0;
      return xml.replace(sectPr, last).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => ++i === 1 ? m + '<w:pPr>' + sectPr + '</w:pPr>' : i === 3 ? m + '<w:pPr>' + two + '</w:pPr>' : m);
    });
    // Each note a line apart from the others, none over another
    const foot = starts[0].filter(s => s.y < 200 && near(s.x, 72)).map(s => s.y).sort((a, b) => a - b);
    expect(foot.length).toBe(3);
    expect(Math.min(foot[1] - foot[0], foot[2] - foot[1])).toBeGreaterThan(10);
  });

  it('continues a long last footnote at the next column\'s foot before a new page', async () => {
    const long = Array.from({ length: 200 }, (_, i) => 'Footnote sentence ' + i + ' adds more words.').join(' ');
    const { starts } = await pdfWithColumns('Start.[^1]\n\n[^1]: ' + long + '\n', TWO);
    expect(linesAt(starts[0], 324).size).toBeGreaterThan(10);
  });

  it('keeps notes of the sections around a section of columns in one foot, in order', async () => {
    const md = 'Top.[^a]\n\nLeft.\n\nRight.\n\nBottom.[^c]\n\n[^a]: Note a.\n\n[^c]: Note c.\n';
    const one = '<w:cols w:num="1" w:space="720"/>';
    const { starts } = await pdfWithColumns(md, one, xml => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const two = sectPr.replace(one, TWO).replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      let i = 0;
      return xml.replace(sectPr, last).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => ++i === 1 ? m + '<w:pPr>' + sectPr + '</w:pPr>' : i === 3 ? m + '<w:pPr>' + two + '</w:pPr>' : m);
    });
    // Note a, drawn first, then note c below it, at the page's foot
    const [a, c] = starts[0].filter(s => s.y < 200 && near(s.x, 72)).map(s => s.y);
    expect(c).toBeLessThan(90);
    expect(a - c).toBeGreaterThan(10);
    expect(a - c).toBeLessThan(30);
  });

  it('stacks a note under columns above a note across the page, after sections of each without notes', async () => {
    // Four continuous sections, of one column, two, one and two; notes in the last two
    const md = 'One.\n\nTwo.\n\nThree.[^a]\n\nFour.[^b]\n\n[^a]: Note a.\n\n[^b]: Note b.\n';
    const { starts } = await pdfWithColumns(md, TWO, xml => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const continuous = (cols: string) => sectPr.replace(TWO, cols).replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      const one = '<w:cols w:num="1" w:space="720"/>';
      const own = [sectPr.replace(TWO, one), continuous(TWO), continuous(one)];
      let i = 0;
      return xml.replace(sectPr, continuous(TWO)).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => i < 3 ? m + '<w:pPr>' + own[i++] + '</w:pPr>' : m);
    });
    const foot = starts[0].filter(s => s.y < 200 && near(s.x, 72)).map(s => s.y);
    expect(foot.length).toBe(2);
    expect(Math.abs(foot[0] - foot[1])).toBeGreaterThan(10);
  });

  it("repeats a table's header rows at the top of each column it goes on in", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => '| row ' + i + ' | value ' + i + ' |').join('\n');
    const { docx } = await convertMdToDocx('Intro.\n\n| Name | Value |\n|---|---|\n' + rows + '\n', {});
    const zip = await JSZip.loadAsync(docx);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<w:cols[^>]*\/>/, TWO));
    const pages = await drawnText(await zip.generateAsync({ type: 'uint8array' }));
    // The header atop the first column's part and atop each column after it: 2 on page 1, 2 on page 2
    const headers = pages.map(page => page.filter(r => r.text === 'Name').map(r => r.x < 300 ? 'left' : 'right'));
    expect(headers).toEqual([['left', 'right'], ['left', 'right']]);
  });

  it('reads columns of their own widths in any unit, as Word does', async () => {
    const cols = '<w:cols w:equalWidth="0"><w:col w:w="150pt" w:space="0.5in"/><w:col w:w="5640"/></w:cols>';
    const { starts } = await pdfWithColumns(paragraphs(40), cols);
    expect(linesAt(starts[0], 258).size).toBeGreaterThan(20);
  });

  it('starts a continuous section on a new page where its first line has no room left on this one', async () => {
    // A page filled to its foot by the first section, then a heading in a continuous one
    const md = Array.from({ length: 25 }, (_, i) => 'Line ' + i + '.').join('\n\n') + '\n\n# After\n';
    const { doc, starts } = await pdfWithColumns(md, '<w:cols w:num="1" w:space="720"/>', xml => {
      const sectPr = /<w:sectPr\b[\s\S]*<\/w:sectPr>/.exec(xml)![0];
      const last = sectPr.replace(/<w:sectPr\b[^>]*>/, '$&<w:type w:val="continuous"/>');
      let i = 0;
      return xml.replace(sectPr, last).replace(/<w:p\b[^>]*>(?!<w:pPr>)/g, m => ++i === 25 ? m + '<w:pPr>' + sectPr + '</w:pPr>' : m);
    });
    // The heading goes on page 2, not below page 1's one-inch bottom margin
    expect(doc.getPageCount()).toBe(2);
    expect(Math.min(...starts[0].map(s => s.y))).toBeGreaterThan(72);
  });

  it('keeps going where something is taller or wider than a column', async () => {
    const narrow = '<w:cols w:equalWidth="0"><w:col w:w="720" w:space="360"/><w:col w:w="7920"/></w:cols>';
    const { doc } = await pdfWithColumns('Pneumonoultramicroscopicsilicovolcanoconiosis ' + paragraphs(4), narrow);
    expect(doc.getPageCount()).toBeLessThan(10);
    const tall = await pdfWithColumns('![pic](sample.png){width=2in height=12in}\n\n' + paragraphs(4), TWO);
    expect(tall.doc.getPageCount()).toBeLessThan(10);
  });
});

describe('line heights', () => {
  it("makes a table's rows taller by their borders, as LibreOffice does", async () => {
    // Three body rows under a header, then a paragraph; borders none, then 3pt all round
    const md = (borders: string) => '---\ntable-borders: ' + borders + '\n---\n\n| H | I |\n|---|---|\n| r1 | a |\n| r2 | b |\n| r3 | c |\n\nAfter.\n';
    const ys = async (borders: string, sz?: number) => {
      const zip = await JSZip.loadAsync((await convertMdToDocx(md(borders), {})).docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      zip.file('word/document.xml', sz ? xml.replace(/w:sz="4"/g, 'w:sz="' + sz + '"') : xml);
      const page = (await drawnText(await zip.generateAsync({ type: 'uint8array' })))[0];
      return Object.fromEntries(['H', 'r1', 'r2', 'After.'].map(t => [t, page.find(r => r.text === t)!.y]));
    };
    const none = await ys('none'), thick = await ys('solid', 24);
    // Each row's text below the border above it: 3pt for the header, 6 for the row under it
    expect(none.H - thick.H).toBeCloseTo(3, 1);
    expect(none.r1 - thick.r1).toBeCloseTo(6, 1);
    // A row 3pt taller, and the table by its bottom border too: 4 rows and 5 borders
    expect((thick.r1 - thick.r2) - (none.r1 - none.r2)).toBeCloseTo(3, 1);
    expect(none['After.'] - thick['After.']).toBeCloseTo(15, 1);
  });

  it('leaves room for the border at the break in a row a page break splits', async () => {
    // A long row that goes on to page 2, under the header shown again there
    const long = Array.from({ length: 900 }, (_, i) => 'line' + i).join(' ');
    const md = '---\ntable-borders: solid\n---\n\n| H | I |\n|---|---|\n| r1 | a |\n| ' + long + ' | b |\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md, {})).docx);
    const xml = (await zip.file('word/document.xml')!.async('string')).replace(/w:sz="4"/g, 'w:sz="24"');
    zip.file('word/document.xml', xml);
    const pages = await drawnText(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages.length).toBeGreaterThan(1);
    const y = (page: number, test: (t: string) => boolean) => pages[page].find(r => test(r.text))!.y;
    // The row's text as far below the header on page 2 as row 1's is on page 1
    const first = y(0, t => t === 'H') - y(0, t => t === 'r1');
    const continued = y(1, t => t === 'H') - y(1, t => t.startsWith('line'));
    expect(continued).toBeCloseTo(first, 1);
  });

  it('leaves room at the break for the top border the rest of a split row draws there', async () => {
    // The table's first row, no header, split: a 0.5pt border below its cells, and insideH, which its rest draws at the break, of `sz`
    const continued = async (sz: number) => {
      const long = Array.from({ length: 900 }, (_, i) => 'line' + i).join(' ');
      const zip = await JSZip.loadAsync((await convertMdToDocx('---\ntable-borders: none\n---\n\n| ' + long + ' | I |\n|---|---|\n| r1 | a |\n', {})).docx);
      const xml = (await zip.file('word/document.xml')!.async('string'))
        .replace('<w:tblHeader/>', '')
        .replace('<w:tblPr>', '<w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="' + sz + '" w:space="0" w:color="auto"/></w:tblBorders>')
        .replace(/<w:tcPr>/g, '<w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tcBorders>');
      zip.file('word/document.xml', xml);
      const pages = await drawnText(await zip.generateAsync({ type: 'uint8array' }));
      return pages[1].find(r => r.text.startsWith('line'))!.y;
    };
    // A 3pt insideH puts the rest's text 2.5pt lower than a 0.5pt one
    expect(await continued(4) - await continued(24)).toBeCloseTo(2.5, 1);
  });

  it('draws both sides of a border between rows as one line, beside a wider one', async () => {
    // insideH of 0.5pt, and a 3pt top border on the second column's cells
    const { docx } = await convertMdToDocx('---\ntable-borders: none\n---\n\n| H | I |\n|---|---|\n| r1 | a |\n| r2 | b |\n', {});
    const zip = await JSZip.loadAsync(docx);
    let k = 0;
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string'))
      .replace('<w:tblPr>', '<w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders>')
      .replace(/<w:tcPr>/g, () => (k++ % 2) ? '<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="24" w:space="0" w:color="auto"/></w:tcBorders>' : '<w:tcPr>'));
    const lines: Array<{ x: number; y: number; width: number }> = [];
    const original = PDFPage.prototype.drawLine;
    PDFPage.prototype.drawLine = function (this: PDFPage, options: Parameters<PDFPage['drawLine']>[0]) {
      if (options.start.y === options.end.y) lines.push({ x: options.start.x, y: options.start.y, width: options.thickness ?? 1 });
      return original.call(this, options);
    };
    let texts: Array<{ text: string; y: number }>;
    try {
      texts = (await drawnText(await zip.generateAsync({ type: 'uint8array' })))[0];
    } finally {
      PDFPage.prototype.drawLine = original;
    }
    const y = (t: string) => texts.find(r => r.text === t)!.y;
    // Between r1 and r2, the first column's two 0.5pt lines, r1's bottom and r2's top, at one height
    const first = lines.filter(l => l.x < 150 && l.width === 0.5 && l.y < y('r1') && l.y > y('r2'));
    expect(first.length).toBe(2);
    expect(first[0].y).toBeCloseTo(first[1].y, 2);
  });

  it('ends the page foot with its last note, not the space after it', async () => {
    const { doc } = await pdfOf('Text.[^1]\n\n[^1]: The note.\n');
    // The note's baseline just above the one-inch bottom margin, not a paragraph's space after above it
    expect(Math.min(...textStarts(doc)[0].map(s => s.y))).toBeLessThan(80);
  });

  it('keeps widow control on for a paragraph unless it turns it off, as Word does', async () => {
    const { docx } = await convertMdToDocx('On.\n\nOff.\n', {});
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace(/<w:p\b([^>]*)>(<w:r><w:t[^>]*>Off\.)/, '<w:p$1><w:pPr><w:widowControl w:val="0"/></w:pPr>$2'));
    const blocks = (await readDocx(await zip.generateAsync({ type: 'uint8array' }))).sections[0].blocks;
    expect(blocks.map(b => b.kind === 'p' && b.props.widowControl)).toEqual([true, false]);
  });

  it('sets a line with a superscript as tall as one without', async () => {
    const plain = textStarts((await pdfOf('a b\n\nc\n')).doc)[0];
    const raised = textStarts((await pdfOf('a<sup>2</sup> b\n\nc\n')).doc)[0];
    const lowest = (starts: Array<{ x: number; y: number }>) => Math.min(...starts.map(s => s.y));
    // Its top a little above the line's, at two thirds the size and raised a third of it
    expect(Math.abs(lowest(raised) - lowest(plain))).toBeLessThan(0.5);
  });
});

describe('footnotes at the foot', () => {
  const sentence = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ';

  it("lets text come as close to the separator as LibreOffice's does", async () => {
    // Text starting a point lower each time, so some page fills to within a point of the foot
    const markdown = 'Mark alpha[^n0]. ' + sentence.repeat(60) + '\n\n[^n0]: Note alpha.\n';
    let closest = Infinity;
    for (let before = 0; before <= 320; before += 20) {
      const page = (await drawnText(await docxWithSpaceBefore(markdown, before)))[0];
      const note = page.find(r => r.text === 'Note')!.y;
      // The lowest body line, above the note (its raised number aside)
      closest = Math.min(closest, Math.min(...page.filter(r => r.y > note + 8).map(r => r.y)) - note);
    }
    // Baseline to baseline: the body line's descent (3.6 pt), the separator
    // (9.1 pt), the note line's height to its baseline (11.7 pt), and under a point
    // to spare; a separator one 11 pt line tall left at least 28.5 pt
    expect(closest).toBeGreaterThan(24);
    expect(closest).toBeLessThan(26);
  });

  it("keeps a line whose note's first line fits at a foot with notes, the note going on to the next foot whole", async () => {
    const note = 'Note bravo ' + 'more words here to make it longer, '.repeat(4) + 'end.';
    const markdown = 'Mark alpha[^n0].\n\n' + sentence.repeat(36) + 'Mark bravo[^n1].\n\nAfter.\n\n[^n0]: Note alpha.\n\n[^n1]: ' + note + '\n';
    const pages = (await drawnText(await docxWithSpaceBefore(markdown, 0))).map(p => p.map(r => r.text));
    const page = (test: (texts: string[], i: number) => boolean) => pages.findIndex(texts => texts.some((_, i) => test(texts, i)));
    // The mark on page 1, its note's two lines (kept together) both on page 2
    expect(page((t, i) => t[i] === 'bravo' && t[i - 1] === 'Mark')).toBe(0);
    expect(page((t, i) => t[i] === 'bravo' && t[i - 1] === 'Note')).toBe(1);
    expect(page((t, i) => t[i] === 'end.')).toBe(1);
  });

  it('sets a note once where its reference moves on to the next page after its note was to continue there', async () => {
    const note = 'Note bravo ' + 'more words here to make it longer, '.repeat(4) + 'end.';
    // Widow control takes the reference's line to page 2 with the line after it
    const markdown = 'Mark alpha[^n0].\n\n' + sentence.repeat(36) + 'Mark bravo[^n1].<br>Bodytail.\n\nAfter.\n\n[^n0]: Note alpha.\n\n[^n1]: ' + note + '\n';
    const texts = (await drawnText(await docxWithSpaceBefore(markdown, 0))).flat().map(r => r.text);
    expect(texts.filter(t => t === 'end.').length).toBe(1);
  });

  it('sets a note once where its reference moves on to a wider column after its note continued at that column\'s foot', async () => {
    const note = 'Note bravo ' + 'more words here to make it longer, '.repeat(14) + 'end.';
    const markdown = 'Mark alpha[^n0].\n\n' + sentence.repeat(6) + 'Mark bravo[^n1].<br>Bodytail words enough to wrap the narrow column.\n\nAfter.\n\n[^n0]: Note alpha.\n\n[^n1]: ' + note + '\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(markdown, {})).docx);
    // Columns 150 pt and 282 pt wide; the bottom margin puts the reference's line at the narrow column's foot
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string'))
      .replace(/<w:cols[^>]*\/>/, '<w:cols w:equalWidth="0"><w:col w:w="3000" w:space="720"/><w:col w:w="5640"/></w:cols>')
      .replace(/w:bottom="1440"/, 'w:bottom="2220"'));
    const texts = (await drawnText(await zip.generateAsync({ type: 'uint8array' }))).flat().map(r => r.text);
    expect(texts.filter(t => t === 'end.').length).toBe(1);
  });
});

describe('more edge cases', () => {
  it('splits a row before a line whose note falls on the next page', async () => {
    const cell = Array.from({ length: 70 }, (_, i) => 'L' + i).join('<br>') + '[^1]';
    const note = Array.from({ length: 30 }, (_, i) => 'Note sentence ' + i + ' words.').join(' ');
    expect((await pdfOf('Intro.\n\n| H |\n|---|\n| ' + cell + ' |\n\n[^1]: ' + note + '\n')).doc.getPageCount()).toBe(2);
  });

  it('splits a row that fits without its note but not with it', async () => {
    // 45 lines fit a page; the first line's long note doesn't fit beside them all
    const cell = 'FIRST[^1]<br>' + Array.from({ length: 44 }, (_, i) => 'L' + i).join('<br>');
    const note = Array.from({ length: 20 }, (_, i) => 'Note sentence ' + i + ' words.').join(' ');
    const { doc } = await pdfOf('| H |\n|---|\n| ' + cell + ' |\n\n[^1]: ' + note + '\n');
    expect(doc.getPageCount()).toBe(2);
  });

  it("keeps a row's lines down to a long note's reference on their page, the note continuing below them", async () => {
    // Each page's text, `markdown`'s document.xml edited by `edit`; a blank page too
    const pageTexts = async (markdown: string, edit: (xml: string) => string = xml => xml) => {
      const zip = await JSZip.loadAsync((await convertMdToDocx(markdown, {})).docx);
      zip.file('word/document.xml', edit(await zip.file('word/document.xml')!.async('string')));
      const docx = await zip.generateAsync({ type: 'uint8array' });
      const texts = (await drawnText(docx)).map(page => page.map(r => r.text));
      expect(texts.length).toBe((await PDFDocument.load((await convertDocxToPdf(docx)).pdf)).getPageCount());
      return texts;
    };
    const note = (n: number) => Array.from({ length: n }, (_, i) => 'Note sentence ' + i + ' words.').join(' ');
    // A0–A19 and MID on page 1, its note starting below them; the rest of B on page 2, as LibreOffice sets it
    const cell = Array.from({ length: 20 }, (_, i) => 'A' + i).join('<br>') + '<br>MID[^1]<br>' + Array.from({ length: 20 }, (_, i) => 'B' + i).join('<br>');
    const row = await pageTexts('| H |\n|---|\n| ' + cell + ' |\n\n[^1]: ' + note(120) + '\n');
    expect(row.length).toBe(2);
    expect([row[0].includes('MID'), row[0].includes('Note'), row[0].includes('B0'), row[1].includes('B0')]).toEqual([true, true, false, true]);
    const intro = Array.from({ length: 10 }, (_, i) => 'Intro ' + i + '.').join('\n\n');
    // A row that can't split, its reference in its middle: on the next page with all its note
    const kept = await pageTexts(intro + '\n\n| H |\n|---|\n| ' + Array.from({ length: 20 }, (_, i) => 'A' + i).join('<br>') + '<br>MID[^1]<br>B0 |\n\n[^1]: ' + note(80) + '\n',
      xml => xml.replace(/<w:tr>(?=<w:tc>)/g, '<w:tr><w:trPr><w:cantSplit/></w:trPr>'));
    expect(kept.length).toBe(2);
    expect([kept[0].includes('MID'), kept[1].includes('MID'), kept[1].includes('Note')]).toEqual([false, true, true]);
    // Nor one taller than its text (an at-least height), with a line after the reference
    const tall = await pageTexts(intro + '\n\n| H |\n|---|\n| A<br>MID[^1]<br>B |\n\n[^1]: ' + note(80) + '\n',
      xml => xml.replace(/<w:tr>(?=<w:tc>)/g, '<w:tr><w:trPr><w:trHeight w:val="4000" w:hRule="atLeast"/></w:trPr>'));
    expect(tall.length).toBe(2);
    expect([tall[0].includes('MID'), tall[1].includes('MID')]).toEqual([false, true]);
    // A reference cell with space after its paragraph, beside a cell whose text goes on below
    // the reference: the row splits there, the lines below it on the next page
    const spaced = await pageTexts(intro + '\n\n| H | I |\n|---|---|\n| MID[^1] | Z0<br>Z1<br>Z2 |\n\n[^1]: ' + note(120) + '\n',
      xml => { const at = xml.lastIndexOf('w:after="0"', xml.indexOf('>MID<')); return xml.slice(0, at) + 'w:after="900"' + xml.slice(at + 11); });
    expect([spaced[0].includes('MID'), spaced[0].includes('Z2'), spaced[1].includes('Z2')]).toEqual([true, false, true]);
    // Each note starts on its reference's page: a second note, which waits for a first that
    // continues; and a note after one already at the foot, whose kept lines don't part
    const first = Array.from({ length: 120 }, (_, i) => 'First sentence ' + i + ' words.').join(' ');
    const lines = (n: number) => Array.from({ length: n }, (_, i) => 'A' + i).join('<br>');
    const two = await pageTexts(intro + '\n\n| H |\n|---|\n| ' + lines(10) + '<br>MID[^1][^2] |\n\n[^1]: ' + first + '\n[^2]: Secondnote.\n');
    const after = await pageTexts(intro + '\n\nSHORT[^0]\n\n| H |\n|---|\n| ' + lines(22) + '<br>MID[^1] |\n\n[^0]: Existingnote.\n[^1]: ' + first + '\n');
    // An empty cell beside the reference, its top margin deeper than the reference's line: not text below it
    const empty = await pageTexts(Array.from({ length: 20 }, (_, i) => 'Intro ' + i + '.').join('\n\n') + '\n\n| H | I |\n|---|---|\n| MID[^1] |  |\n\n[^1]: ' + first + '\n',
      xml => xml.replace(/(<w:tc><w:tcPr>)(<w:tcW[^>]*\/><\/w:tcPr><w:p [^>]*><w:pPr><w:pStyle w:val="TableParagraph"\/><w:spacing w:after="0"\/><\/w:pPr><\/w:p><\/w:tc>)/, '$1<w:tcMar><w:top w:w="800" w:type="dxa"/></w:tcMar>$2'));
    const refPage = (pages: string[][]) => pages.find(texts => texts.includes('MID'))!;
    expect([empty.indexOf(refPage(empty)), refPage(empty).includes('First')]).toEqual([0, true]);
    expect([refPage(two).includes('First'), refPage(two).includes('Secondnote.'), refPage(after).includes('First')]).toEqual([true, true, true]);
  });

  it("repeats a table's header rows above a row whose note continues on the next page", async () => {
    // The text each page draws, page by page
    const drawn = new Map<PDFPage, string[]>();
    const original = PDFPage.prototype.drawText;
    PDFPage.prototype.drawText = function (this: PDFPage, text, options) {
      drawn.set(this, [...(drawn.get(this) ?? []), text]);
      return original.call(this, text, options);
    };
    try {
      const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => p + i).join('<br>');
      const note = (n: number) => '\n\n[^1]: ' + Array.from({ length: n }, (_, i) => 'Note sentence ' + i + ' adds words.').join(' ') + '\n';
      const documents = [
        // A row split near the foot of page 1, its note pushing the split back
        '| ' + lines(38, 'P') + ' |\n| ' + lines(35, 'A') + '[^1]<br>' + lines(40, 'B') + ' |\n| ' + lines(30, 'C') + ' |' + note(100),
        // The rest of that row with a note longer than a page
        '| ' + lines(43, 'P') + ' |\n| ' + lines(20, 'A') + '[^1]<br>' + lines(40, 'B') + ' |\n| ' + lines(30, 'C') + ' |' + note(300),
        // One-line rows below the end of a note continued from the page before
        Array.from({ length: 80 }, (_, i) => '| X' + i + (i === 20 ? '[^1]' : '') + ' |').join('\n') + note(300),
      ];
      for (const md of documents) {
        drawn.clear();
        await pdfOf('| HEADER |\n|---|\n' + md);
        const pages = [...drawn.values()];
        expect(pages.length).toBeGreaterThan(2);
        // Every page with a body row's text starts with the header row
        for (const texts of pages) if (texts.some(t => /^[PABCX]\d/.test(t))) expect(texts[0]).toBe('HEADER');
      }
    } finally {
      PDFPage.prototype.drawText = original;
    }
  });

  it('starts no page for the space after the last line', async () => {
    // 24 paragraphs and a code block end at the foot of the first page
    const md = Array.from({ length: 24 }, (_, i) => 'Paragraph ' + i + '.').join('\n\n') + '\n\n```\ncode\n```\n';
    expect((await pdfOf(md)).doc.getPageCount()).toBe(1);
  });

  it("doesn't set a LaTeX comment, and sets an & outside an equation array", async () => {
    const { MathSetter } = await import('./pdf/math');
    const { parseOrdered } = await import('./scoped-xml');
    const widths: string[] = [];
    const face = {} as never;
    const setter = new MathSetter({ regular: face, italic: face, bold: face, width: (_f, text) => { widths.push(text); return text.length; } });
    const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const math = parseOrdered('<m:oMath ' + M + '><m:r><m:t>R&amp;D</m:t></m:r><m:r><m:rPr><m:nor/></m:rPr><w:rPr><w:vanish/></w:rPr><m:t>% hidden</m:t></m:r></m:oMath>')![0];
    setter.set(math, 11);
    expect(widths).toEqual(['R', '&', 'D']);
    // In a matrix inside an equation array, an & in a cell is an &
    widths.length = 0;
    setter.set(parseOrdered('<m:oMath ' + M + '><m:eqArr><m:e><m:r><m:t>x&amp;=</m:t></m:r><m:m><m:mr><m:e><m:r><m:t>a&amp;b</m:t></m:r></m:e></m:mr></m:m></m:e></m:eqArr></m:oMath>')![0], 11);
    expect(widths).toEqual(['x', '=', 'a', '&', 'b']);
    // Text in an equation array, as \text{R\&D} writes it, keeps its &
    widths.length = 0;
    setter.set(parseOrdered('<m:oMath ' + M + '><m:eqArr><m:e><m:r><m:rPr><m:nor/></m:rPr><m:t>R&amp;D</m:t></m:r></m:e></m:eqArr></m:oMath>')![0], 11);
    expect(widths).toEqual(['R', '&', 'D']);
    // As export writes it: \text{R\&D} keeps its &, the alignment mark aligns
    const { latexToOmml } = await import('./latex-to-omml');
    widths.length = 0;
    const exported = parseOrdered('<m:oMath ' + M + '>' + latexToOmml('\\begin{aligned} \\text{R\\&D} &= x \\end{aligned}') + '</m:oMath>')![0];
    const box = setter.set(exported, 11);
    expect(widths.join('')).toContain('R&D');
    expect(widths.filter(w => w === '&')).toHaveLength(1);
    expect(box.width).toBeGreaterThan(0);
  });
});

describe('fonts', () => {
  it("draws a font in the bundled face of its kind", () => {
    expect(bundledFamilyFor('Calibri')).toBe('Carlito');
    expect(bundledFamilyFor('Consolas')).toBe('LiberationMono');
    expect(bundledFamilyFor('Times New Roman')).toBe('LiberationSerif');
    expect(bundledFamilyFor('Fira Code')).toBe('LiberationMono');
    expect(bundledFamilyFor('Georgia')).toBe('LiberationSerif');
    expect(bundledFamilyFor('Helvetica')).toBe('Carlito');
  });

  it('finds an installed font by the family and style its names give, in a collection too, those a PDF can embed first', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fonts-'));
    const bundled = (file: string) => readFileSync(path.join(__dirname, 'pdf-fonts', file));
    try {
      // Files not named for their family, as Arial Black's Ariblk.ttf
      writeFileSync(path.join(dir, 'c1.ttf'), bundled('Carlito-Regular.ttf'));
      writeFileSync(path.join(dir, 'x.ttc'), collection([bundled('LiberationMono-Regular.ttf'), bundled('Carlito-Bold.ttf')]));
      // A font without TrueType or CFF outlines (its glyf tag renamed) comes after one with them
      const noGlyf = Buffer.from(bundled('DejaVuSans.ttf'));
      noGlyf.write('xxxx', noGlyf.indexOf('glyf'), 'latin1');
      writeFileSync(path.join(dir, 'a.ttf'), noGlyf);
      writeFileSync(path.join(dir, 'b.ttf'), bundled('DejaVuSans.ttf'));
      const find = systemFontFinder([dir]);
      expect(await find('Carlito', 'Regular')).toEqual([{ file: path.join(dir, 'c1.ttf'), index: 0 }]);
      expect(await find('carlito', 'Bold')).toEqual([{ file: path.join(dir, 'x.ttc'), index: 1 }]);
      expect(await find('Carlito', 'Italic')).toEqual([]);
      expect(await find('DejaVu Sans', 'Regular')).toEqual([{ file: path.join(dir, 'b.ttf'), index: 0 }, { file: path.join(dir, 'a.ttf'), index: 0 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sets body text in an installed font from a collection, and not in one a PDF cannot embed', async () => {
    const bundled = (file: string) => readFileSync(path.join(__dirname, 'pdf-fonts', file));
    /** The faces body text in DejaVu Sans is drawn in, with `files` installed */
    const facesOf = async (files: Record<string, Buffer>) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'fonts-'));
      try {
        for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(dir, name), bytes);
        const { docx } = await convertMdToDocx('---\nfont: DejaVu Sans\n---\n\nText.\n', {});
        const keys: string[] = [];
        const { pdf, warnings } = await renderPdf(await readDocx(docx), doc => new class extends FontSet {
          async face(name: string, style: FaceStyle) {
            const face = await super.face(name, style);
            if (name === 'DejaVu Sans') keys.push(path.basename(face.key));
            return face;
          }
        }(doc, systemFontFinder([dir]), [dir]));
        expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
        return { keys: [...new Set(keys)], warnings };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(await facesOf({ 'fonts.ttc': collection([bundled('Carlito-Bold.ttf'), bundled('DejaVuSans.ttf')]) })).toEqual({ keys: ['fonts.ttc#1'], warnings: [] });
    const noGlyf = Buffer.from(bundled('DejaVuSans.ttf'));
    noGlyf.write('xxxx', noGlyf.indexOf('glyf'), 'latin1');
    expect(await facesOf({ 'd.ttf': noGlyf })).toEqual({ keys: ['Carlito-Regular.ttf'],
      warnings: ['Font "DejaVu Sans" can\'t be embedded in a PDF (it has only symbols or variable PostScript outlines, or its license forbids it); the PDF uses Carlito in its place'] });
  });

  it("reads a font's family from its English name, Windows or Mac, before another language's", () => {
    /** A name table of [platform, encoding, language, name ID, text] records */
    const table = (records: [number, number, number, number, string][]) => {
      const strings = records.map(([platform, , , , text]) => platform === 1 ? Buffer.from(text, 'latin1') : Buffer.from(text, 'utf16le').swap16());
      const head = Buffer.alloc(6 + 12 * records.length);
      head.writeUInt16BE(records.length, 2); head.writeUInt16BE(head.length, 4);
      let at = 0;
      records.forEach(([platform, encoding, language, id], i) => {
        [platform, encoding, language, id, strings[i].length, at].forEach((v, j) => head.writeUInt16BE(v, 6 + 12 * i + 2 * j));
        at += strings[i].length;
      });
      return Buffer.concat([head, ...strings]);
    };
    // As Farisi on macOS: its Windows name is in Arabic only
    expect(nameStrings(table([[3, 1, 0x0401, 1, 'فارسي'], [1, 0, 0, 1, 'Farisi']])).get(1)).toBe('Farisi');
    expect(nameStrings(table([[1, 0, 0, 1, 'Mac'], [3, 1, 0x0409, 1, 'Windows']])).get(1)).toBe('Windows');
    // A Mac name is in Mac Roman: 0x8E is é
    const mac = table([[1, 0, 0, 1, 'Caf?']]);
    mac[mac.length - 1] = 0x8e;
    expect(nameStrings(mac).get(1)).toBe('Café');
    // A name cut short in one language leaves the font its others
    const cut = table([[3, 1, 0x0409, 1, 'Windows'], [3, 1, 0x040c, 1, 'Fenêtres']]);
    cut.writeUInt16BE(15, 6 + 12 + 8);
    expect(nameStrings(cut).get(1)).toBe('Windows');
  });

  it('looks in the folders fonts install to', () => {
    expect(systemFontDirs('darwin', {}, '/Users/me')).toContain('/Users/me/Library/Fonts');
    expect(systemFontDirs('win32', { WINDIR: 'C:\\Windows' }, 'C:\\Users\\me')[0]).toBe('C:\\Windows\\Fonts');
  });

  it('bundles every face it draws in', () => {
    for (const f of ['Carlito', 'LiberationSerif', 'LiberationMono']) {
      for (const s of ['Regular', 'Bold', 'Italic', 'BoldItalic']) expect(existsSync(path.join(__dirname, 'pdf-fonts', f + '-' + s + '.ttf'))).toBe(true);
    }
    expect(existsSync(path.join(__dirname, 'pdf-fonts', 'DejaVuSans.ttf'))).toBe(true);
  });
});

/** A bundled face whose cmap maps each of `chars`, and nothing else, to
 *  its glyph for "A": a stand-in for an installed CJK font */
function cjkStandIn(file: string, chars: string): Buffer {
  const source = readFileSync(path.join(__dirname, 'pdf-fonts', file));
  const glyph = (fontkit.create(source) as unknown as { glyphForCodePoint(cp: number): { id: number } }).glyphForCodePoint(0x41).id;
  const cps = [...new Set([...chars].map(c => c.codePointAt(0)!))].sort((a, b) => a - b).concat(0xFFFF);
  const n = cps.length;
  const sub = Buffer.alloc(16 + 8 * n);
  sub.writeUInt16BE(4, 0); sub.writeUInt16BE(sub.length, 2); sub.writeUInt16BE(2 * n, 6);
  const search = 2 ** Math.floor(Math.log2(n));
  sub.writeUInt16BE(2 * search, 8); sub.writeUInt16BE(Math.log2(search), 10); sub.writeUInt16BE(2 * n - 2 * search, 12);
  cps.forEach((cp, i) => {
    sub.writeUInt16BE(cp, 14 + 2 * i); // end
    sub.writeUInt16BE(cp, 16 + 2 * n + 2 * i); // start
    sub.writeUInt16BE(cp === 0xFFFF ? 1 : (glyph - cp + 0x10000) & 0xFFFF, 16 + 4 * n + 2 * i); // delta
  });
  const cmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12]), sub]);
  // The same font with that cmap
  const count = source.readUInt16BE(4);
  const header = Buffer.from(source.subarray(0, 12 + 16 * count));
  const tables: Buffer[] = [];
  let offset = header.length;
  for (let i = 0; i < count; i++) {
    const r = 12 + 16 * i;
    const tag = source.toString('latin1', r, r + 4);
    const data = tag === 'cmap' ? cmap : source.subarray(source.readUInt32BE(r + 8), source.readUInt32BE(r + 8) + source.readUInt32BE(r + 12));
    header.writeUInt32BE(offset, r + 8);
    header.writeUInt32BE(data.length, r + 12);
    const padded = Buffer.alloc((data.length + 3) & ~3);
    data.copy(padded);
    tables.push(padded);
    offset += padded.length;
  }
  return Buffer.concat([header, ...tables]);
}

/** A font collection (.ttc) of `fonts`, each font's tables its own */
function collection(fonts: Buffer[]): Buffer {
  const head = Buffer.alloc(12 + 4 * fonts.length);
  head.write('ttcf', 0, 'latin1'); head.writeUInt32BE(0x10000, 4); head.writeUInt32BE(fonts.length, 8);
  let at = head.length;
  const parts = fonts.map((font, i) => {
    head.writeUInt32BE(at, 12 + 4 * i);
    const count = font.readUInt16BE(4);
    const copy = Buffer.from(font);
    for (let t = 0; t < count; t++) copy.writeUInt32BE(copy.readUInt32BE(12 + 16 * t + 8) + at, 12 + 16 * t + 8);
    at += copy.length;
    return copy;
  });
  return Buffer.concat([head, ...parts]);
}

describe('CJK text', () => {
  const chinese = '你好世界';
  const withFonts = async (run: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cjk-fonts-'));
    try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  /** The docx export writes for `markdown`, with `eastAsia` as its default East Asian font */
  const docxOf = async (markdown: string, eastAsia?: string) => {
    const { docx } = await convertMdToDocx(markdown, {});
    if (!eastAsia) return docx;
    const zip = await JSZip.loadAsync(docx);
    const styles = await zip.file('word/styles.xml')!.async('string');
    zip.file('word/styles.xml', styles.replace('w:eastAsiaTheme="minorHAnsi"', 'w:eastAsia="' + eastAsia + '"'));
    return zip.generateAsync({ type: 'uint8array' });
  };

  it('shows as boxes, with a warning, where no installed font has it', async () => {
    await withFonts(async dir => {
      const { warnings } = await renderPdf(await readDocx(await docxOf('Text ' + chinese + '.\n')), doc => new FontSet(doc, undefined, [dir]));
      expect(warnings.some(w => /show as boxes/.test(w) && w.includes('你'))).toBe(true);
    });
  });

  it('is set in an installed font that has it, from a collection too, preferring the East Asian font the docx names', async () => {
    await withFonts(async dir => {
      writeFileSync(path.join(dir, 'a.ttf'), cjkStandIn('Carlito-Regular.ttf', chinese));
      writeFileSync(path.join(dir, 'b.ttc'), collection([readFileSync(path.join(__dirname, 'pdf-fonts', 'Carlito-Bold.ttf')), cjkStandIn('LiberationSerif-Regular.ttf', chinese)]));
      for (const [eastAsia, file] of [[undefined, 'a.ttf#0'], ['Liberation Serif', 'b.ttc#1']] as const) {
        const used: string[] = [];
        const { pdf, warnings } = await renderPdf(await readDocx(await docxOf('Text ' + chinese + '.\n', eastAsia)), doc => new class extends FontSet {
          async systemFallbackFaces(chars: string[], preferred?: string) {
            const faces = await super.systemFallbackFaces(chars, preferred);
            used.push(...faces.map(f => path.basename(f.key)));
            return faces;
          }
        }(doc, undefined, [dir]));
        expect(warnings.filter(w => /show as boxes/.test(w))).toEqual([]);
        expect(used).toEqual([file]);
        expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
      }
    });
  });

  // Word on a Mac can name a font as macOS does, by the name its Mac record gives in Chinese
  it("prefers the East Asian font the docx names by a name in a Mac encoding", async () => {
    const font = cjkStandIn('LiberationSerif-Regular.ttf', chinese);
    const directory = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + 16 * i);
    const names = font.readUInt32BE(directory.find(r => font.toString('latin1', r, r + 4) === 'name')! + 8);
    // Its Mac family name (platform 1, name ID 1) made 华文宋体 in Simplified Chinese (encoding 25), as STSong has it
    const record = Array.from({ length: font.readUInt16BE(names + 2) }, (_, i) => names + 6 + 12 * i).find(r => font.readUInt16BE(r) === 1 && font.readUInt16BE(r + 6) === 1)!;
    const name = Buffer.from('bbaacec4cbceccE5', 'hex');
    name.copy(font, names + font.readUInt16BE(names + 4) + font.readUInt16BE(record + 10));
    font.writeUInt16BE(25, record + 2);
    font.writeUInt16BE(33, record + 4);
    font.writeUInt16BE(name.length, record + 8);
    await withFonts(async dir => {
      writeFileSync(path.join(dir, 'a.ttf'), cjkStandIn('Carlito-Regular.ttf', chinese));
      writeFileSync(path.join(dir, 'b.ttf'), font);
      const fonts = new FontSet(await PDFDocument.create(), undefined, [dir]);
      expect((await fonts.systemFallbackFaces([...chinese], '华文宋体')).map(f => path.basename(f.key))).toEqual(['b.ttf#0']);
      expect((await fonts.systemFallbackFaces([...chinese])).map(f => path.basename(f.key))).toEqual(['a.ttf#0']);
      // Nor does an empty name match a docx that names none
      font.writeUInt16BE(0, record + 8);
      writeFileSync(path.join(dir, 'b.ttf'), font);
      const again = new FontSet(await PDFDocument.create(), undefined, [dir]);
      expect((await again.systemFallbackFaces([...chinese])).map(f => path.basename(f.key))).toEqual(['a.ttf#0']);
    });
  });

  it('breaks a line between CJK characters', async () => {
    await withFonts(async dir => {
      writeFileSync(path.join(dir, 'a.ttf'), cjkStandIn('Carlito-Regular.ttf', chinese + '。'));
      // Latin text, then one long run of CJK: it starts on the first line rather than the second
      const text = 'Short. ' + chinese.repeat(60) + '。\n';
      const doc = await PDFDocument.load((await renderPdf(await readDocx(await docxOf(text)), doc => new FontSet(doc, undefined, [dir]))).pdf);
      expect(doc.getPageCount()).toBe(1);
      const contents = doc.getPage(0).node.Contents()!;
      const streams = (contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : [contents]) as PDFRawStream[];
      const ops = streams.map(stream => new TextDecoder().decode(decodePDFRawStream(stream).decode())).join('\n');
      // Each piece of text drawn, by the baseline it's drawn on
      const baselines = [...ops.matchAll(/1 0 0 1 [\d.]+ ([\d.]+) Tm/g)].map(m => Number(m[1]));
      expect(baselines.length).toBeGreaterThan(60);
      expect(baselines[1]).toBe(baselines[0]);
      // and the run fills each line before it goes on to the next
      expect(new Set(baselines).size).toBeLessThan(6);
    });
  });
});

describe('list numbers', () => {
  it('formats a level as its numFmt says', () => {
    expect(formatNumber(4, 'decimal')).toBe('4');
    expect(formatNumber(4, 'lowerRoman')).toBe('iv');
    expect(formatNumber(28, 'lowerLetter')).toBe('bb');
    expect(formatNumber(3, 'upperLetter')).toBe('C');
  });

  // A w:start of 10^9 in roman numerals took 6 s and 1.7 GB; letters for
  // one below 1 threw. Both are decimal, as note numbers are past 32767.
  it('writes a number below 1 or past 32767 in decimal', () => {
    expect(formatNumber(1000000000, 'lowerRoman')).toBe('1000000000');
    expect(formatNumber(10000000000, 'lowerLetter')).toBe('10000000000');
    expect(formatNumber(-100, 'lowerLetter')).toBe('-100');
    expect(formatNumber(32767, 'upperRoman')).toBe('MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMDCCLXVII');
    // (other formats as before)
    expect(formatNumber(0, 'decimalZero')).toBe('00');
    expect(formatNumber(40000, 'none')).toBe('');
  });
});

// Footnote numbering a template's w:footnotePr sets, as each page shows it:
// the text drawn on it, a run at a time, by note name
const NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];

async function templateWith(footnotePr: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync((await convertMdToDocx('x\n', {})).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:sectPr[^>]*>/, m => m + '<w:footnotePr>' + footnotePr + '</w:footnotePr>'));
  return zip.generateAsync({ type: 'uint8array' });
}

/** Each page's note marks: the number after each name in the body, and
 *  the number before each note's name at the foot */
async function noteMarks(docx: Uint8Array) {
  const drawn = new Map<PDFPage, string[]>();
  const original = PDFPage.prototype.drawText;
  PDFPage.prototype.drawText = function (this: PDFPage, text: string, options?: Parameters<PDFPage['drawText']>[1]) {
    if (!drawn.has(this)) drawn.set(this, []);
    drawn.get(this)!.push(text);
    return original.call(this, text, options);
  };
  let warnings: string[], pdf: Uint8Array;
  try {
    ({ warnings, pdf } = await convertDocxToPdf(docx));
  } finally {
    PDFPage.prototype.drawText = original;
  }
  // Each page has text: none is left blank
  expect((await PDFDocument.load(pdf)).getPageCount()).toBe(drawn.size);
  const pages = [...drawn.values()].map(texts => {
    const body: string[] = [], notes: string[] = [];
    texts.forEach((text, i) => {
      // A name with the full stop after it, in the note, where it's the same run
      const t = text.replace(/\.$/, '');
      if (NAMES.includes(t) && texts[i - 1] === 'Mark') body.push(t + ':' + texts[i + 1]);
      if (NAMES.includes(t) && texts[i - 1] === 'Note') notes.push(t + ':' + texts[i - 2]);
    });
    return { body, notes };
  });
  return { pages, warnings };
}

/** Markdown with a note on each name, `filler` sentences before each */
function notesMarkdown(names: string[], filler = 0) {
  const sentence = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ';
  return names.map((n, i) => sentence.repeat(filler) + 'Mark ' + n + '[^n' + i + '].').join('\n\n') + '\n\n'
    + names.map((n, i) => '[^n' + i + ']: Note ' + n + '.').join('\n') + '\n';
}

describe('footnote numbering', () => {
  it('matches footnote and endnote IDs by number when the reference and body spell them differently', async () => {
    const zip = new JSZip();
    const ns = ' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    zip.file('word/document.xml', '<w:document' + ns + '><w:body><w:p><w:r><w:t>Body</w:t>'
      + '<w:footnoteReference w:id="+01"/><w:endnoteReference w:id="2"/></w:r></w:p></w:body></w:document>');
    for (const [name, id] of [['footnote', '1'], ['endnote', '002']]) {
      zip.file('word/' + name + 's.xml', '<w:' + name + 's' + ns + '><w:' + name + ' w:id="' + id + '">'
        + '<w:p><w:r><w:' + name + 'Ref/><w:t>' + name + 'body</w:t></w:r></w:p></w:' + name + '></w:' + name + 's>');
    }
    const text = (await drawnText(await zip.generateAsync({ type: 'uint8array' }))).flat().map(run => run.text);
    expect(text).toContain('footnotebody');
    expect(text).toContain('endnotebody');
  });

  for (const endnotes of [false, true]) {
    it('draws ' + (endnotes ? 'endnotes' : 'footnotes') + ' reached only through another note, once each', async () => {
      const md = (endnotes ? '---\nnotes: endnotes\n---\n\n' : '') + 'Mark alpha[^a].\n\n'
        + '[^a]: Note alpha. Mark bravo[^b].\n[^b]: Note bravo. Mark charlie[^c].\n[^c]: Note charlie. Mark alpha[^a].\n';
      const { pages } = await noteMarks((await convertMdToDocx(md, { format: 'pdf' })).docx);
      const names = endnotes ? ['alpha:i', 'bravo:ii', 'charlie:iii'] : ['alpha:1', 'bravo:2', 'charlie:3'];
      expect(pages).toEqual([{ body: [...names, names[0]], notes: names }]);
    });
  }

  const exported = async (md: string, footnotePr: string) => (await convertMdToDocx(md, { templateDocx: await templateWith(footnotePr) })).docx;

  it("reads each section's numbering, over the document's settings", async () => {
    const docx = await exported('Before.[^a]\n\n<!-- landscape -->\n\nWide.\n\n<!-- /landscape -->\n\n[^a]: Note.\n', '<w:numFmt w:val="upperRoman"/><w:numRestart w:val="eachSect"/>');
    const zip = await JSZip.loadAsync(docx);
    const settings = await zip.file('word/settings.xml')!.async('string');
    // The document's own numbering, which each section's overrides a property at a time
    zip.file('word/settings.xml', settings.replace('<w:footnotePr>', '<w:footnotePr><w:numFmt w:val="decimal"/><w:numStart w:val="7"/>'));
    const model = await readDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(model.sections.length).toBeGreaterThan(1);
    for (const s of model.sections) {
      expect(s.footnoteNumbering).toEqual({ format: 'upperRoman', start: 7, restart: 'eachSect' });
      expect(s.endnoteNumbering).toEqual({ format: 'lowerRoman', start: 1, restart: 'continuous' });
    }
  });

  it('starts at w:numStart in the format w:numFmt says, in the body and the notes', async () => {
    const { pages } = await noteMarks(await exported(notesMarkdown(NAMES.slice(0, 3)), '<w:numFmt w:val="upperLetter"/><w:numStart w:val="4"/>'));
    expect(pages).toEqual([{ body: ['alpha:D', 'bravo:E', 'charlie:F'], notes: ['alpha:D', 'bravo:E', 'charlie:F'] }]);
  });

  it("draws the Chicago Manual of Style's symbols, which the bundled faces have", async () => {
    const { pages, warnings } = await noteMarks(await exported(notesMarkdown(NAMES.slice(0, 5)), '<w:numFmt w:val="chicago"/>'));
    const marks = ['*', '\u2020', '\u2021', '\u00A7', '**'];
    expect(pages[0].body).toEqual(NAMES.slice(0, 5).map((n, i) => n + ':' + marks[i]));
    expect(pages[0].notes).toEqual(pages[0].body);
    expect(warnings).toEqual([]);
  });

  it('numbers from w:numStart again in each section', async () => {
    const md = 'Mark alpha[^a]. Mark bravo[^b].\n\n<!-- landscape -->\n\nMark charlie[^c].\n\n<!-- /landscape -->\n\nMark delta[^d]. Mark echo[^e].\n\n'
      + ['a', 'b', 'c', 'd', 'e'].map((l, i) => '[^' + l + ']: Note ' + NAMES[i] + '.').join('\n') + '\n';
    const { pages } = await noteMarks(await exported(md, '<w:numFmt w:val="lowerRoman"/><w:numStart w:val="2"/><w:numRestart w:val="eachSect"/>'));
    expect(pages.map(p => p.body)).toEqual([['alpha:ii', 'bravo:iii'], ['charlie:ii'], ['delta:ii', 'echo:iii']]);
    expect(pages.map(p => p.notes)).toEqual(pages.map(p => p.body));
  });

  it('numbers from w:numStart again on each page, where the pages break', async () => {
    // Paragraphs of six lines, which take more than one page in one section
    const { pages } = await noteMarks(await exported(notesMarkdown(NAMES, 6), '<w:numStart w:val="3"/><w:numRestart w:val="eachPage"/>'));
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) {
      expect(p.body.length).toBeGreaterThan(0);
      // Each page's references count from 3, and its notes show the same numbers
      expect(p.body.map(m => m.split(':')[1])).toEqual(p.body.map((_, i) => String(3 + i)));
      expect(p.notes).toEqual(p.body);
    }
    expect(pages.flatMap(p => p.body.map(m => m.split(':')[0]))).toEqual(NAMES);
  });

  it('counts on, on a page a split table row goes back to', async () => {
    // A note on page 1, then a row split over pages 1 and 2, whose first
    // cell's note is on page 2 and second cell's on page 1
    const filler = Array.from({ length: 16 }, (_, i) => 'Line ' + i + '.').join('\n\n');
    const tall = Array.from({ length: 12 }, (_, i) => 'row ' + i).join('<br>');
    const md = 'Mark alpha[^a].\n\n' + filler + '\n\n| A | B |\n|---|---|\n| ' + tall + '<br>Mark bravo[^b]. | Mark charlie[^c]. |\n\n'
      + '[^a]: Note alpha.\n[^b]: Note bravo.\n[^c]: Note charlie.\n';
    const { pages } = await noteMarks(await exported(md, '<w:numStart w:val="3"/><w:numRestart w:val="eachPage"/>'));
    expect(pages.map(p => p.body.sort())).toEqual([['alpha:3', 'charlie:4'], ['bravo:3']]);
    expect(pages.map(p => p.notes.sort())).toEqual(pages.map(p => p.body));
  });

  it('starts numbering as the section of the first note says', async () => {
    const docx = await exported('No note here.\n\n<!-- landscape -->\n\nMark alpha[^a]. Mark bravo[^b].\n\n<!-- /landscape -->\n\n[^a]: Note alpha.\n[^b]: Note bravo.\n', '<w:numStart w:val="7"/>');
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    // The first section, which has no notes, starts at 2
    zip.file('word/document.xml', xml.replace('<w:numStart w:val="7"/>', '<w:numStart w:val="2"/>'));
    const { pages } = await noteMarks(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages.flatMap(p => p.body)).toEqual(['alpha:7', 'bravo:8']);
  });

  it('counts on after a section that restarts on each page', async () => {
    const md = 'Mark alpha[^a]. Mark bravo[^b].\n\n<!-- landscape -->\n\nMark charlie[^c].\n\n<!-- /landscape -->\n\n'
      + '[^a]: Note alpha.\n[^b]: Note bravo.\n[^c]: Note charlie.\n';
    const zip = await JSZip.loadAsync(await exported(md, '<w:numStart w:val="3"/><w:numRestart w:val="continuous"/>'));
    const xml = await zip.file('word/document.xml')!.async('string');
    // The first section restarts on each page; the landscape one after it doesn't
    zip.file('word/document.xml', xml.replace('<w:numRestart w:val="continuous"/>', '<w:numRestart w:val="eachPage"/>'));
    const { pages } = await noteMarks(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages.map(p => p.body)).toEqual([['alpha:3', 'bravo:4'], ['charlie:5']]);
  });

  it('keeps the note of a mark too wide for its cell, split between lines', async () => {
    const zip = await JSZip.loadAsync(await exported('| A |\n|---|\n| Mark alpha[^a]. |\n\n[^a]: Note alpha.\n', '<w:numFmt w:val="upperRoman"/><w:numStart w:val="38"/>'));
    const xml = await zip.file('word/document.xml')!.async('string');
    // A column 12pt wide, whose text is 1pt wide inside its margins
    zip.file('word/document.xml', xml.replace(/<w:gridCol w:w="\d+"\/>/, '<w:gridCol w:w="240"/>').replace(/<w:tcW w:w="\d+" w:type="dxa"\/>/g, '<w:tcW w:w="240" w:type="dxa"/>'));
    const { pages } = await noteMarks(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages.flatMap(p => p.notes)).toEqual(['alpha:XXXVIII']);
  });

  it('reads a w:numStart that is no integer as unset, and shows one too large to spell out in decimal', async () => {
    const { pages } = await noteMarks(await exported(notesMarkdown(NAMES.slice(0, 2)), '<w:numFmt w:val="chicago"/><w:numStart w:val="1.5"/>'));
    expect(pages).toEqual([{ body: ['alpha:*', 'bravo:\u2020'], notes: ['alpha:*', 'bravo:\u2020'] }]);
    const huge = await noteMarks(await exported(notesMarkdown(NAMES.slice(0, 2)), '<w:numFmt w:val="upperRoman"/><w:numStart w:val="100000000000000000000"/>'));
    expect(huge.pages[0].body).toEqual(['alpha:100000000000000000000', 'bravo:100000000000000000000']);
    expect(huge.pages[0].notes).toEqual(huge.pages[0].body);
  });

  it("numbers as the document's settings say where no section does", async () => {
    const zip = await JSZip.loadAsync((await convertMdToDocx(notesMarkdown(NAMES.slice(0, 2)), {})).docx);
    const settings = await zip.file('word/settings.xml')!.async('string');
    zip.file('word/settings.xml', settings.replace('<w:footnotePr>', '<w:footnotePr><w:numFmt w:val="upperRoman"/><w:numStart w:val="3"/>'));
    const { pages } = await noteMarks(await zip.generateAsync({ type: 'uint8array' }));
    expect(pages).toEqual([{ body: ['alpha:III', 'bravo:IV'], notes: ['alpha:III', 'bravo:IV'] }]);
  });
});

// Page counts held to LibreOffice's, given its soffice program in
// MANUSCRIPT_MARKDOWN_SOFFICE (CI has none)
const soffice = process.env.MANUSCRIPT_MARKDOWN_SOFFICE;
describe('a long equation', () => {
  it('names each font once in its page\'s resources', async () => {
    // pdf-lib names the font anew on each draw it's given, and copies every
    // name to find a new one: an equation of n glyphs on one page took n²
    const { doc } = await pdfOf('$' + '$' + 'a+'.repeat(5000) + 'b' + '$' + '$\n');
    const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    expect(fonts.keys().length).toBeLessThan(10);
  });
});

describe.if(!!soffice)('page counts against LibreOffice', () => {
  it('matches the sample and the docs within tolerance', async () => {
    const { libreOfficePdf, pageCount, tolerance } = await import('../scripts/pdf-page-parity');
    const out = mkdtempSync(path.join(os.tmpdir(), 'parity-'));
    try {
      for (const md of ['sample.md', 'docs/specification.md', 'docs/converter.md', 'test/fixtures/draft.md']) {
        const file = path.join(__dirname, '..', md);
        const markdown = readFileSync(file, 'utf8');
        const bibFile = file.replace(/\.md$/, '.bib');
        const { docx } = await convertMdToDocx(markdown, { bibtex: existsSync(bibFile) ? readFileSync(bibFile, 'utf8') : undefined, sourceDir: path.dirname(file) });
        const docxPath = path.join(out, path.basename(md, '.md') + '.docx');
        writeFileSync(docxPath, docx);
        const lo = pageCount(libreOfficePdf(soffice!, docxPath, out));
        const ours = (await PDFDocument.load((await convertDocxToPdf(docx)).pdf)).getPageCount();
        expect({ md, diff: Math.abs(ours - lo) <= tolerance(lo) }).toEqual({ md, diff: true });
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 600_000);

  it('matches a two-column document with footnotes page for page, each page starting on the same line', async () => {
    const { libreOfficePdf, firstLines } = await import('../scripts/pdf-page-parity');
    const out = mkdtempSync(path.join(os.tmpdir(), 'parity-columns-'));
    try {
      const body = Array.from({ length: 60 }, (_, i) => words(30 + (i * 13) % 80, i) + '.' + (i % 11 === 5 ? '[^n' + i + ']' : '')).join('\n\n');
      const notes = Array.from({ length: 60 }, (_, i) => i % 11 === 5 ? '[^n' + i + ']: ' + words(10 + (i * 5) % 30, i + 3) + '.' : '').filter(Boolean).join('\n\n');
      const { docx } = await convertMdToDocx(body + '\n\n' + notes + '\n', {});
      const zip = await JSZip.loadAsync(docx);
      zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/<w:cols[^>]*\/>/, TWO));
      const twoColumns = await zip.generateAsync({ type: 'uint8array' });
      const docxPath = path.join(out, 'columns.docx');
      writeFileSync(docxPath, twoColumns);
      const ours = path.join(out, 'ours.pdf');
      writeFileSync(ours, (await convertDocxToPdf(twoColumns)).pdf);
      const lo = firstLines(libreOfficePdf(soffice!, docxPath, out));
      expect(lo.length).toBeGreaterThan(5);
      expect(firstLines(ours)).toEqual(lo);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 600_000);
});

// Template parts and documents a hostile file supplies, whose cost once
// followed a number they declare or the square of their size. Each bound is
// absolute and generous: each input took 10 to 100 times longer before.
describe('hostile document parts', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  async function docxOfParts(body: string, parts: Record<string, string> = {}): Promise<Uint8Array> {
    const zip = new JSZip();
    zip.file('word/document.xml', '<?xml version="1.0"?><w:document ' + W + '><w:body>' + body + SECT + '</w:body></w:document>');
    for (const [name, xml] of Object.entries(parts)) zip.file(name, xml);
    return zip.generateAsync({ type: 'uint8array' });
  }

  it('keeps text after a hidden field end and respects fields around it', async () => {
    const begin = '<w:fldChar w:fldCharType="begin"/>';
    const separate = '<w:fldChar w:fldCharType="separate"/>';
    const end = '<w:fldChar w:fldCharType="end"/>';
    const page = begin + '<w:instrText>PAGE</w:instrText>' + separate;
    const hidden = (text: string) => '</w:r><w:r><w:rPr><w:vanish/></w:rPr>' + text + '</w:r><w:r>';
    const body = '<w:p><w:r>' + begin + '<w:instrText>REF x</w:instrText>' + page + end + separate
      + page + '<w:t>cached</w:t>' + hidden(end + '<w:t>hidden</w:t>') + '<w:t>after</w:t>'
      + hidden(begin) + '<w:t>instruction</w:t>' + separate + '<w:t>result</w:t>' + end + end
      + '<w:t>outside</w:t></w:r></w:p>';
    const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
    expect(p.kind === 'p' && p.inlines.map(i => i.kind === 'field' ? i.field : i.kind === 'text' && i.text))
      .toEqual(['PAGE', 'after', 'result', 'outside']);
  });

  it('computes a visible page number after a hidden separator and skips hidden results', async () => {
    const page = '<w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/>';
    const end = '<w:fldChar w:fldCharType="end"/>';
    const hidden = (text: string) => '<w:r><w:rPr><w:vanish/></w:rPr>' + text + '</w:r>';
    const body = '<w:p>' + hidden(page) + '<w:r><w:t>9</w:t></w:r>' + hidden(end)
      + hidden(page + '<w:t>8</w:t>' + end) + '<w:r><w:t>after</w:t></w:r></w:p>';
    const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
    expect(p.kind === 'p' && p.inlines.map(i => i.kind === 'field' ? i.field : i.kind === 'text' && i.text)).toEqual(['PAGE', 'after']);
  });

  it('shows a page number a hidden separator left to a legacy page number result', async () => {
    const page = '<w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/>';
    const hidden = (text: string) => '<w:r><w:rPr><w:vanish/></w:rPr>' + text + '</w:r>';
    const body = '<w:p>' + hidden(page) + '<w:r><w:pgNum/></w:r>' + hidden('<w:fldChar w:fldCharType="end"/>') + '<w:r><w:t>after</w:t></w:r></w:p>';
    const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
    expect(p.kind === 'p' && p.inlines.map(i => i.kind === 'field' ? i.field : i.kind === 'text' && i.text)).toEqual(['PAGE', 'after']);
  });

  it('shows a page number after a hidden separator whose result has no text', async () => {
    const page = '<w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/>';
    const end = '<w:fldChar w:fldCharType="end"/>';
    const hidden = (text: string) => '<w:r><w:rPr><w:vanish/></w:rPr>' + text + '</w:r>';
    for (const result of ['<w:r><w:t></w:t></w:r>', '<w:r><w:tab/></w:r>', '']) {
      const body = '<w:p>' + hidden(page) + result + '<w:r>' + end + '<w:t>after</w:t></w:r></w:p>';
      const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
      expect(p.kind === 'p' && p.inlines.map(i => i.kind === 'field' ? i.field : i.kind === 'text' && i.text)).toEqual(['PAGE', 'after']);
    }
  });

  it('closes a field whose end is in a hidden run\'s alternate content, and keeps that content hidden', async () => {
    const page = '<w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/>';
    const body = '<w:p xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:r><w:rPr><w:vanish/></w:rPr>' + page
      + '<mc:AlternateContent><mc:Fallback><w:fldChar w:fldCharType="end"/><w:t>hidden</w:t></mc:Fallback></mc:AlternateContent></w:r>'
      + '<w:r><w:t>after</w:t></w:r></w:p>';
    const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
    // All of the field hidden, it shows nothing, and the text after it shows
    expect(p.kind === 'p' && p.inlines.map(i => i.kind === 'field' ? i.field : i.kind === 'text' && i.text)).toEqual(['after']);
  });

  it('omits a display equation in field instructions just like inline math', async () => {
    const body = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
      + '<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath/></m:oMathPara>'
      + '<w:r><w:fldChar w:fldCharType="separate"/><w:t>result</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const p = (await readDocx(await docxOfParts(body))).sections[0].blocks[0];
    expect(p.kind === 'p' && p.inlines.map(i => i.kind)).toEqual(['text']);
    expect(p.kind === 'p' && p.displayMath).toBeUndefined();
  });

  it('reads text inside nested field results without walking the stack for each run', async () => {
    // Growth, not a time, as CI's runners are some times slower: a check
    // of every open field for each run grew 256-fold here
    const field = '<w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="separate"/>';
    const time = async (n: number) => {
      const docx = await docxOfParts('<w:p><w:r>' + field.repeat(n) + '<w:t>x</w:t>'.repeat(n)
        + '<w:fldChar w:fldCharType="end"/>'.repeat(n) + '</w:r></w:p>');
      const start = performance.now();
      const p = (await readDocx(docx)).sections[0].blocks[0];
      const elapsed = performance.now() - start;
      expect(p.kind === 'p' && p.inlines.length).toBe(n);
      return elapsed;
    };
    expect(await growthOverSixteenfoldAsync(time, 5000)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);

  it('honors a level without a start and a child that never restarts', async () => {
    // ECMA-376 Part 1 §17.9.25 and §17.9.10
    const numbering = '<w:numbering ' + W + '><w:abstractNum w:abstractNumId="1">'
      + '<w:lvl w:ilvl="0"><w:lvlText w:val="%1."/></w:lvl>'
      + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%1.%2."/></w:lvl>'
      + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
    const body = [0, 1, 0, 1].map(l => '<w:p><w:pPr><w:numPr><w:ilvl w:val="' + l + '"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>').join('');
    const docx = await docxOfParts(body, { 'word/numbering.xml': numbering });
    const blocks = (await readDocx(docx)).sections[0].blocks;
    expect(blocks.map(p => p.kind === 'p' && p.props.numbering?.text)).toEqual(['0.', '0.1.', '1.', '1.2.']);
  });

  it('ignores the restart of a level an override adds', async () => {
    // [MS-OI29500] 2.1.282 b: Word ignores lvlRestart in an override
    const numbering = '<w:numbering ' + W + '><w:abstractNum w:abstractNumId="1">'
      + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:lvlText w:val="%1."/></w:lvl>'
      + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/>'
      + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%1.%2."/></w:lvl></w:lvlOverride></w:num></w:numbering>';
    const body = [0, 1, 0, 1].map(l => '<w:p><w:pPr><w:numPr><w:ilvl w:val="' + l + '"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>').join('');
    const blocks = (await readDocx(await docxOfParts(body, { 'word/numbering.xml': numbering }))).sections[0].blocks;
    expect(blocks.map(p => p.kind === 'p' && p.props.numbering?.text)).toEqual(['1.', '1.1.', '2.', '2.1.']);
  });

  it('continues a list across the notes of one notes part', async () => {
    const paragraph = '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:p>';
    const numbering = '<w:numbering ' + W + '><w:abstractNum w:abstractNumId="1">'
      + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:lvlText w:val="%1."/></w:lvl>'
      + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
    const docx = await docxOfParts('<w:p/>', {
      'word/numbering.xml': numbering,
      'word/footnotes.xml': '<w:footnotes ' + W + '><w:footnote w:id="1">' + paragraph + '</w:footnote><w:footnote w:id="2">' + paragraph + '</w:footnote></w:footnotes>',
    });
    const { footnotes } = await readDocx(docx);
    expect(['1', '2'].map(id => { const p = footnotes.get(id)![0]; return p.kind === 'p' && p.props.numbering?.text; })).toEqual(['1.', '2.']);
  });

  it('counts a note apart from the body and honors section restarts', async () => {
    const paragraph = '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:p>';
    const numbering = '<w:numbering ' + W + ' xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">'
      + '<w:abstractNum w:abstractNumId="1" w15:restartNumberingAfterBreak="1">'
      + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:lvlText w:val="%1."/></w:lvl>'
      + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
    const docx = await docxOfParts(paragraph + '<w:p><w:pPr>' + SECT + '</w:pPr></w:p>' + paragraph, {
      'word/numbering.xml': numbering,
      'word/footnotes.xml': '<w:footnotes ' + W + '><w:footnote w:id="1">' + paragraph + '</w:footnote></w:footnotes>',
    });
    const { sections, footnotes } = await readDocx(docx);
    const items = [sections[0].blocks[0], sections[1].blocks[0], footnotes.get('1')![0]];
    expect(items.map(p => p.kind === 'p' && p.props.numbering?.text)).toEqual(['1.', '1.', '1.']);
  });

  it('reads shared list levels once and keeps formatting local while numbering across instances', async () => {
    const level = (label: string) => '<w:lvl w:ilvl="0"><w:lvlText w:val="' + label + '%1."/></w:lvl>';
    const time = async (n: number) => {
      const lists = Array.from({ length: n }, (_, i) => '<w:num w:numId="' + (i + 1) + '"><w:abstractNumId w:val="1"/>'
        + (i === 0 ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/>' + level('A') + '</w:lvlOverride>' : '') + '</w:num>');
      const numbering = '<w:numbering ' + W + '><w:abstractNum w:abstractNumId="1">' + level('X').repeat(n) + level('B')
        + '</w:abstractNum>' + lists.join('') + '</w:numbering>';
      const body = [1, 2, 1, n].map(id => '<w:p><w:pPr><w:numPr><w:numId w:val="' + id + '"/></w:numPr></w:pPr></w:p>').join('');
      const docx = await docxOfParts(body, { 'word/numbering.xml': numbering });
      return fastestRunAsync(async () => {
        const blocks = (await readDocx(docx)).sections[0].blocks;
        expect(blocks.map(p => p.kind === 'p' && p.props.numbering?.text)).toEqual(['A4.', 'B5.', 'A6.', 'B7.']);
      });
    };
    expect(await growthOverSixteenfoldAsync(time, 250)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('shares inherited tab stops and applies local clears and replacements only to their paragraph', async () => {
    const tab = (pos: number | string, align: string) => '<w:tab w:pos="' + pos + '" w:val="' + align + '"/>';
    const styles = '<w:styles ' + W + '><w:style w:styleId="X"><w:pPr><w:tabs>'
      + tab(720, 'left') + tab(360, 'right') + '</w:tabs></w:pPr></w:style></w:styles>';
    const para = (own = '') => '<w:p><w:pPr><w:pStyle w:val="X"/>' + own + '</w:pPr></w:p>';
    const body = para() + para('<w:tabs>' + tab('0.25in', 'clear') + tab('36pt', 'center') + '</w:tabs>') + para();
    const { blocks } = (await readDocx(await docxOfParts(body, { 'word/styles.xml': styles }))).sections[0];
    const tabs = blocks.map(p => p.kind === 'p' && p.props.tabs);
    expect(tabs[0]).toEqual([{ pos: 18, align: 'right' }, { pos: 36, align: 'left' }]);
    expect(tabs[1]).toEqual([{ pos: 36, align: 'center' }]);
    expect(tabs[2]).toBe(tabs[0]);
  });

  it('indexes tab positions when reading and laying out a long row of stops', async () => {
    const n = 75000;
    const stops = Array.from({ length: n }, (_, i) => '<w:tab w:pos="' + i + '" w:val="left"/>').join('');
    const docx = await docxOfParts('<w:p><w:pPr><w:tabs>' + stops + '</w:tabs></w:pPr><w:r>' + '<w:tab/>'.repeat(500) + '</w:r></w:p>');
    const start = performance.now();
    const model = await readDocx(docx);
    expect(performance.now() - start).toBeLessThan(1500);
    const p = model.sections[0].blocks[0];
    if (p.kind !== 'p') throw new Error('Expected a paragraph');
    expect(p.props.tabs.length).toBe(n);
    let reads = 0;
    p.props.tabs = new Proxy(p.props.tabs, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const doc = await PDFDocument.create();
    const layout = new Layout(doc, new FontSet(doc, undefined, []), model);
    await layout.prepare();
    expect(layout.items([p], 468).filter(item => item.type === 'line')).toHaveLength(1);
    expect(reads).toBeLessThan(500 * 25);
  }, 30000);

  // Each cell's place summed the grid's columns before it: a row of 64,000 took 8 s
  it('lays out a table row of 150,000 cells in linear time', async () => {
    const n = 150000;
    const docx = await docxOfParts('<w:tbl><w:tblGrid>' + '<w:gridCol w:w="10"/>'.repeat(n) + '</w:tblGrid><w:tr>' + '<w:tc><w:p/></w:tc>'.repeat(n) + '</w:tr></w:tbl>');
    const start = performance.now();
    await convertDocxToPdf(docx);
    // (under 1 s here, about 45 s before; CI runs several times slower)
    expect(performance.now() - start).toBeLessThan(20000);
  }, 120000);

  // and each row's cell spanning them all added up every column it spans
  it('lays out 100,000 rows of a cell spanning 500,000 columns in linear time', async () => {
    const docx = await docxOfParts('<w:tbl><w:tblGrid>' + '<w:gridCol w:w="1"/>'.repeat(500000) + '</w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="500000"/></w:tcPr><w:p/></w:tc></w:tr>'.repeat(100000) + '</w:tbl>');
    const start = performance.now();
    await convertDocxToPdf(docx);
    // (1.8 s here, over 200 s before; CI runs several times slower)
    expect(performance.now() - start).toBeLessThan(20000);
  }, 120000);

  it('reads a cell spanning part of a column, or fewer than none, as whole columns', async () => {
    const docx = await docxOfParts('<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>'
      + '<w:tc><w:tcPr><w:gridSpan w:val="1.5"/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:gridSpan w:val="-3"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>');
    const table = (await readDocx(docx)).sections[0].blocks.find(b => b.kind === 'table');
    expect(table?.kind === 'table' && table.rows[0].cells.map(c => c.span)).toEqual([1, 0]);
  });

  // pdf-lib's drawText with a font named it in the page's resources again,
  // and the font before it, on every call, after copying all the names so far
  it('names each font once in a page\'s resources', async () => {
    const { doc } = await pdfOf(Array.from({ length: 200 }, (_, i) => i % 2 ? '**bold**' : '*italic*').join(' plain ') + '\n');
    const fonts = doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    expect(fonts?.keys().length).toBeGreaterThan(1);
    expect(fonts?.keys().length).toBeLessThanOrEqual(4);
  });

  // Each paragraph walked its style's whole w:basedOn chain: 20,000 deep
  // took 46 s for 2,000 paragraphs
  it('reads paragraphs styled at the end of a 20,000-deep chain quickly', async () => {
    const depth = 20000;
    let styles = '<w:style w:type="paragraph" w:styleId="s0"><w:name w:val="s0"/></w:style>';
    for (let i = 1; i < depth; i++) styles += '<w:style w:type="paragraph" w:styleId="s' + i + '"><w:basedOn w:val="s' + (i - 1) + '"/></w:style>';
    const paragraph = '<w:p><w:pPr><w:pStyle w:val="s' + (depth - 1) + '"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>';
    const docx = await docxOfParts(paragraph.repeat(2000), { 'word/styles.xml': '<?xml version="1.0"?><w:styles ' + W + '>' + styles + '</w:styles>' });
    const start = performance.now();
    await convertDocxToPdf(docx);
    expect(performance.now() - start).toBeLessThan(5000);
  }, 120000);

  // A list's number counted every level up to the paragraph's: a level of
  // 3 × 10^8 took 7 s and 4 GB
  it('numbers list levels 0 to 8 only', async () => {
    const numbering = (ilvl: number) => '<?xml version="1.0"?><w:numbering ' + W + '><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="' + ilvl + '"><w:start w:val="1"/>'
      + '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
    const numbered = async (ilvl: number) => {
      const docx = await docxOfParts('<w:p><w:pPr><w:numPr><w:ilvl w:val="' + ilvl + '"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>',
        { 'word/numbering.xml': numbering(ilvl) });
      const p = (await readDocx(docx)).sections[0].blocks[0];
      return p.kind === 'p' ? p.props.numbering?.text : undefined;
    };
    expect(await numbered(8)).toBe('1.');
    expect(await numbered(9)).toBeUndefined();
    expect(await numbered(1000000000)).toBeUndefined();
  });

  // Each paragraph of a list repeats its marker: a template's lvlText of
  // 7 MB on 10 items took minutes
  it('draws no list marker longer than MAX_MARKER_LENGTH', async () => {
    const marker = async (start: number, format: string, text: string) => {
      const numbering = '<?xml version="1.0"?><w:numbering ' + W + '><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="' + start + '"/>'
        + '<w:numFmt w:val="' + format + '"/><w:lvlText w:val="' + text + '"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
      const docx = await docxOfParts('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>',
        { 'word/numbering.xml': numbering });
      const p = (await readDocx(docx)).sections[0].blocks[0];
      return p.kind === 'p' ? p.props.numbering?.text : undefined;
    };
    expect(await marker(1, 'bullet', 'M'.repeat(MAX_MARKER_LENGTH))).toBe('M'.repeat(MAX_MARKER_LENGTH));
    expect(await marker(1, 'bullet', 'M'.repeat(MAX_MARKER_LENGTH + 1))).toBe('');
    // Nor one its numbers make longer: 15,575 is 600 letters
    expect(await marker(15575, 'lowerLetter', '%1')).toBe('a'.repeat(600));
    expect(await marker(15575, 'lowerLetter', '%1.%1')).toBe('');
    // Each number counted as written, not its %n too
    expect(await marker(1, 'decimal', 'M'.repeat(MAX_MARKER_LENGTH - 1) + '%1')).toBe('M'.repeat(MAX_MARKER_LENGTH - 1) + '1');
  });
});

describe('section columns past the most laid out', () => {
  // The cap of 44 was taken before the half-inch check, which then passed
  // on the first 44 where the section's own columns were narrower
  const cols = (xml: string) => parseOrdered('<w:cols xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' + xml)![0];
  it('reads a section as one column where a declared column past the 44th is narrower than half an inch', () => {
    const own = '<w:col w:w="800" w:space="0"/>'.repeat(44) + '<w:col w:w="500" w:space="0"/>';
    expect(readColumns(cols('w:equalWidth="0">' + own + '</w:cols>'), 2000)).toHaveLength(1);
    // 45 equal columns of 35.2pt in 22 inches, with no space between
    expect(readColumns(cols('w:num="45" w:space="0"/>'), 1584)).toHaveLength(1);
    expect(readColumns(cols('w:num="45" w:space="0"/>'), 1700)).toHaveLength(44);
  });
});

describe('combining marks in a PDF', () => {
  it('lays out at most 30 marks in a row, as fontkit places marks in time that grows with the run', async () => {
    const { docx } = await convertMdToDocx('a' + '́'.repeat(10_000) + ' b́̂ c\n', {});
    const measured: string[] = [];
    const { pdf } = await renderPdf(await readDocx(docx), doc => new class extends FontSet {
      width(face: Parameters<FontSet['width']>[0], text: string, size: number) {
        measured.push(text);
        return super.width(face, text, size);
      }
    }(doc, undefined, []));
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    expect(Math.max(...measured.map(text => [...text].length))).toBeLessThanOrEqual(31);
    // A letter's few marks are kept
    expect(measured).toContain('\u0301\u0302');
  });
});
