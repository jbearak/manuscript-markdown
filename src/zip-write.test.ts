import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import JSZip from 'jszip';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as zlib from 'zlib';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { valueFieldsOfDocx } from './value-staleness';
import { crc32InJavaScript, writeZip } from './zip-write';

/** Bytes DEFLATE can't shrink, as a compressed picture's */
function noise(size: number, seed = 7): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (seed = (seed * 48271) % 2147483647) >> 8;
  return bytes;
}
const PNG_START = Buffer.from('89504e470d0a1a0a0000000d49484452000000c80000006408020000', 'hex');
const png = (data: Uint8Array) => new Uint8Array(Buffer.concat([PNG_START, data]));
/** A picture with a margin at its top and bottom, as a plot's file has */
const plot = (seed: number) => png(Buffer.concat([Buffer.alloc(8000), noise(300_000, seed), Buffer.alloc(8000)]));

/** Each part's method and compressed size, from the archive's directory */
function entries(docx: Uint8Array): Map<string, { method: number; size: number }> {
  const bytes = Buffer.from(docx), found = new Map<string, { method: number; size: number }>();
  let at = bytes.readUInt32LE(bytes.length - 6);
  for (let left = bytes.readUInt16LE(bytes.length - 12); left > 0; left--) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
    const end = at + 46 + bytes.readUInt16LE(at + 28);
    found.set(bytes.toString('utf8', at + 46, end), { method: bytes.readUInt16LE(at + 10), size: bytes.readUInt32LE(at + 20) });
    at = end + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return found;
}

/** How many bytes `run` has zlib compress, as level 0 doesn't, and has JSZip inflate */
async function counted<T>(run: () => Promise<T>): Promise<{ result: T; compressed: number; inflated: number }> {
  const count = { compressed: 0, inflated: 0 };
  const { deflateRawSync } = zlib, pako = require('pako'), { Inflate } = pako;
  const spy = spyOn(zlib, 'deflateRawSync').mockImplementation((data, options) => {
    if (options?.level !== 0) count.compressed += (data as Uint8Array).length;
    return deflateRawSync(data, options);
  });
  pako.Inflate = class extends Inflate {
    push(data: Uint8Array, last: boolean) { count.inflated += data.length; return super.push(data, last); }
  };
  try {
    return { result: await run(), ...count };
  } finally {
    spy.mockRestore();
    pako.Inflate = Inflate;
  }
}

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }); });
/** Exports a paper that shows `pictures`, files by their names */
async function paperOf(pictures: Record<string, Uint8Array | string>) {
  const dir = mkdtempSync(join(tmpdir(), 'zip-write-'));
  dirs.push(dir);
  for (const [name, data] of Object.entries(pictures)) writeFileSync(join(dir, name), data);
  const markdown = 'Text.\n\n' + Object.keys(pictures).map(name => '![A figure](' + name + '){width=200}\n').join('\n');
  return { markdown, export: (options: { templateDocx?: Uint8Array; format?: 'pdf' } = {}) => convertMdToDocx(markdown, { sourceDir: dir, ...options }) };
}

describe('the archive of an exported document', () => {
  test('holds compressed pictures without compressing them again, as DEFLATE all the same', async () => {
    const pictures = { 'a.png': plot(3), 'b.jpg': new Uint8Array(Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), noise(400_000, 5)])), 'c.gif': new Uint8Array(Buffer.concat([Buffer.from('GIF89a'), noise(200_000, 11)])) };
    const { result: { docx, warnings }, compressed } = await counted((await paperOf(pictures)).export);
    expect(warnings.filter(warning => !warning.includes('dimensions'))).toEqual([]);
    // The XML's, and the pieces of each picture that say it's no use
    expect(compressed).toBeGreaterThan(0);
    expect(compressed).toBeLessThan(200_000);

    const zip = await JSZip.loadAsync(docx, { checkCRC32: true });
    expect(await zip.file('word/media/image0.png')!.async('uint8array')).toEqual(pictures['a.png']);
    expect(await zip.file('word/media/image1.jpg')!.async('uint8array')).toEqual(pictures['b.jpg']);
    expect(await zip.file('word/media/image2.gif')!.async('uint8array')).toEqual(pictures['c.gif']);
    // Word marks a document as changed when it's opened where a part is
    // STORE's, or a folder has an entry
    const parts = entries(docx);
    expect([...parts].filter(([name, { method }]) => method !== 8 || name.endsWith('/'))).toEqual([]);
    expect(parts.get('word/media/image1.jpg')!.size).toBeLessThan(400_100);
  });

  test('compresses a picture that shrinks, whatever its extension', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' + '<path d="M1 2L3 4"/>'.repeat(20_000) + '</svg>';
    // A PNG its writer left uncompressed, and one mostly so
    const { docx } = await (await paperOf({ 'a.svg': svg, 'b.png': png(new Uint8Array(500_000)), 'c.png': png(Buffer.concat([noise(100_000), new Uint8Array(400_000)])) })).export();
    const parts = entries(docx);
    expect(parts.get('word/media/image0.svg')!.size).toBeLessThan(5_000);
    expect(parts.get('word/media/image1.png')!.size).toBeLessThan(2_000);
    expect(parts.get('word/media/image2.png')!.size).toBeLessThan(110_000);
  });

  test('compresses a picture whose margins are to its sides, in rows that aren\'t compressed', async () => {
    // Rows with which samples at a regular step, or at the golden ratio's, all fell between the margins
    for (const rows of [1000, 1900]) {
      const picture = Buffer.concat(Array.from({ length: rows }, (_, i) => Buffer.concat([Buffer.alloc(2251, 255), noise(4500, i + 1), Buffer.alloc(2250, 255)])));
      const zip = new JSZip();
      zip.file('image.png', png(picture));
      expect(entries(await writeZip(zip, true)).get('image.png')!.size).toBeLessThan(picture.length * 0.6);
    }
  });

  test('is not compressed for a PDF, which reads it at once', async () => {
    const { result: { docx }, compressed } = await counted(async () => (await paperOf({ 'a.png': plot(3) })).export({ format: 'pdf' }));
    expect(compressed).toBe(0);
    expect([...entries(docx).values()].every(({ method }) => method === 0)).toBe(true);
    expect(await (await JSZip.loadAsync(docx, { checkCRC32: true })).file('word/media/image0.png')!.async('uint8array')).toEqual(plot(3));
  });

  test('keeps an emoji wherever it is in the part', async () => {
    // One is across each 16,384th character, by either half of the document
    for (const start of ['', 'x']) {
      const text = start + '😀'.repeat(20_000);
      const { docx } = await convertMdToDocx(text);
      expect((await convertDocx(docx)).markdown.trim()).toBe(text);
    }
  });
});

describe('the last export, as the template of the next', () => {
  test('has none of its pictures inflated, which the paper gives', async () => {
    const paper = await paperOf({ 'a.png': plot(3), 'b.png': plot(5), 'c.png': plot(9) });
    const { docx } = await paper.export();
    const { result, inflated } = await counted(() => paper.export({ templateDocx: docx }));
    expect(inflated).toBeGreaterThan(0);
    expect(inflated).toBeLessThan(100_000);
    expect(await (await JSZip.loadAsync(result.docx)).file('word/media/image2.png')!.async('uint8array')).toEqual(plot(9));
  });

  test('has none inflated to check its values', async () => {
    const { docx } = await (await paperOf({ 'a.png': plot(3), 'b.png': plot(5) })).export();
    const { result, inflated } = await counted(() => valueFieldsOfDocx(docx));
    expect(result).toEqual([]);
    expect(inflated).toBeLessThan(100_000);
  });
});

describe('writeZip', () => {
  test('writes parts JSZip and others read, of any size and name, and no folder', async () => {
    const zip = new JSZip(), parts = new Map<string, Uint8Array>();
    // Around where a part is tried first, and where level 0 starts another block
    for (const size of [0, 1, 65_534, 65_535, 65_536, 65_537, 131_070, 131_071, 262_140, 1_000_000]) {
      parts.set('word/noise' + size + '.png', noise(size));
      parts.set('word/zeros' + size + '.png', new Uint8Array(size));
    }
    parts.set('word/médias/图.png', noise(100_000));
    for (const [name, data] of parts) zip.file(name, data);
    zip.file('word/text.xml', 'Résumé 😀');
    expect(zip.files['word/'].dir).toBe(true);
    for (const compress of [true, false]) {
      const written = await writeZip(zip, compress);
      expect([...entries(written).keys()]).toEqual([...parts.keys(), 'word/text.xml']);
      expect([...entries(written).values()].every(({ method }) => method === (compress ? 8 : 0))).toBe(true);
      const read = await JSZip.loadAsync(written, { checkCRC32: true });
      for (const [name, data] of parts) expect(Buffer.from(await read.file(name)!.async('uint8array')).equals(data)).toBe(true);
      expect(await read.file('word/text.xml')!.async('string')).toBe('Résumé 😀');
    }
  });

  test('writes an archive whatever the year the computer\'s clock is set to', async () => {
    for (const date of ['1970-01-01', '1979-12-31T23:59:59', '1980-01-01', '2107-12-31', '2108-01-01']) {
      const zip = new JSZip();
      zip.file('a.xml', '<a/>', { date: new Date(date) });
      expect(await (await JSZip.loadAsync(await writeZip(zip, true))).file('a.xml')!.async('string')).toBe('<a/>');
    }
  });

  test('takes the parts of an archive that was loaded', async () => {
    const zip = new JSZip();
    zip.file('a.png', noise(100_000)).file('b.xml', '<b/>');
    const again = await JSZip.loadAsync(await writeZip(await JSZip.loadAsync(await writeZip(zip, true)), true), { checkCRC32: true });
    expect(await again.file('a.png')!.async('uint8array')).toEqual(noise(100_000));
    expect(await again.file('b.xml')!.async('string')).toBe('<b/>');
  });

  test('has the same checksums where Node has none of its own', () => {
    for (const bytes of [new Uint8Array(), Uint8Array.of(0), noise(100_001), new Uint8Array(70_000).fill(255)]) {
      expect(crc32InJavaScript(bytes)).toBe(zlib.crc32(bytes));
    }
  });
});
