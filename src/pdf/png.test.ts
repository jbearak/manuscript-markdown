import { describe, expect, it } from 'bun:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PngEmbedder, type PDFRef } from 'pdf-lib';
import * as zlib from 'zlib';
import { embedPngData } from './png';

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** What a filter predicts of a byte from those left of it, above it, and above that one */
function predict(filter: number, a: number, b: number, c: number): number {
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return (a + b) >> 1;
  if (filter === 0) return 0;
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const chunk = (type: string, body: Uint8Array) => {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  out.set(body, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
  return out;
};

interface PngOptions { interlaced?: boolean; opaque?: boolean; extra?: Buffer[]; level?: number; edit?: (idat: Buffer) => Buffer }

/** A PNG of random samples, 13 × 11, its rows filtered each way in turn from `firstFilter`, its data in two chunks */
function png(colorType: number, depth: number, firstFilter = 0, { interlaced, opaque, extra = [], level, edit = b => b }: PngOptions = {}): Buffer {
  const width = 13, height = 11, channels = CHANNELS[colorType];
  const bpp = Math.max(1, channels * depth >> 3), length = Math.ceil(width * channels * depth / 8);
  let seed = 7 + colorType * 31 + depth;
  const random = () => (seed = seed * 48271 % 2147483647) & 255;
  const pixels = Array.from({ length: height }, () => Buffer.from(Array.from({ length }, (_, i) => opaque && i % channels === channels - 1 ? 255 : random())));
  const rows = pixels.map((row, y) => {
    const filter = (firstFilter + y) % 5;
    return Buffer.from([filter, ...row.map((v, i) => v - predict(filter, row[i - bpp] ?? 0, pixels[y - 1]?.[i] ?? 0, pixels[y - 1]?.[i - bpp] ?? 0))]);
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([depth, colorType, 0, 0, interlaced ? 1 : 0], 8);
  const idat = edit(zlib.deflateSync(Buffer.concat(rows), { level }));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    ...(colorType === 3 ? [chunk('PLTE', Buffer.from(Array.from({ length: 3 * (1 << depth) }, random)))] : []),
    ...extra, chunk('IDAT', idat.subarray(0, 40)), chunk('IDAT', idat.subarray(40)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The samples of an image a PDF holds with a PNG predictor, as a reader decodes them, 8 bits each */
function samples(doc: PDFDocument, image: PDFRawStream) {
  const number = (dict: PDFDict, key: string) => dict.lookup(PDFName.of(key), PDFNumber).asNumber();
  const parms = image.dict.lookup(PDFName.of('DecodeParms'), PDFDict);
  const width = number(image.dict, 'Width'), height = number(image.dict, 'Height'), depth = number(image.dict, 'BitsPerComponent'), colors = number(parms, 'Colors');
  expect([String(image.dict.get(PDFName.of('Filter'))), number(parms, 'Predictor'), number(parms, 'Columns'), number(parms, 'BitsPerComponent')]).toEqual(['/FlateDecode', 15, width, depth]);
  const raw = zlib.inflateSync(image.contents), length = Math.ceil(width * colors * depth / 8), bpp = Math.max(1, colors * depth >> 3);
  expect(raw.length).toBe(height * (length + 1));
  const out: number[] = [];
  let above = Buffer.alloc(length);
  for (let y = 0; y < height; y++) {
    const row = Buffer.from(raw.subarray(y * (length + 1) + 1, (y + 1) * (length + 1)));
    for (let i = 0; i < length; i++) row[i] += predict(raw[y * (length + 1)], row[i - bpp] ?? 0, above[i], above[i - bpp] ?? 0);
    for (let i = 0; i < width * colors; i++) out.push(row[i * depth >> 3] >> (8 - depth - (i * depth & 7)) & ((1 << depth) - 1));
    above = row;
  }
  const space = image.dict.lookup(PDFName.of('ColorSpace'));
  if (space instanceof PDFArray) {
    const palette = space.lookup(3, PDFHexString).asBytes();
    expect([String(space.get(0)), String(space.get(1)), space.lookup(2, PDFNumber).asNumber()]).toEqual(['/Indexed', '/DeviceRGB', palette.length / 3 - 1]);
    return out.flatMap(i => [...palette.subarray(3 * i, 3 * i + 3)]);
  }
  expect(String(space)).toBe(colors === 3 ? '/DeviceRGB' : '/DeviceGray');
  return out.map(v => v * 255 / ((1 << depth) - 1));
}

const decoded = async (data: Uint8Array) => (await PngEmbedder.for(data) as unknown as { image: { rgbChannel: Uint8Array; alphaChannel?: Uint8Array } }).image;

describe('a PNG in a PDF', () => {
  const types: [name: string, colorType: number, depth: number][] = [
    ['gray, 1 bit', 0, 1], ['gray, 2 bits', 0, 2], ['gray, 4 bits', 0, 4], ['gray', 0, 8], ['RGB', 2, 8],
    ['palette, 1 bit', 3, 1], ['palette, 2 bits', 3, 2], ['palette, 4 bits', 3, 4], ['palette', 3, 8], ['gray with alpha', 4, 8], ['RGB with alpha', 6, 8],
  ];
  it.each(types)('has the pixels pdf-lib decodes: %s', async (_name, colorType, depth) => {
    for (let filter = 0; filter < 5; filter++) for (const opaque of colorType >= 4 ? [false, true] : [false]) {
      const data = png(colorType, depth, filter, { opaque });
      const doc = await PDFDocument.create();
      const ref = embedPngData(doc.context, data) as PDFRef;
      expect(ref).toBeDefined();
      const image = doc.context.lookup(ref) as PDFRawStream;
      const { rgbChannel, alphaChannel } = await decoded(data);
      const got = samples(doc, image);
      expect(got.length === rgbChannel.length ? got : got.flatMap(v => [v, v, v])).toEqual([...rgbChannel]);
      const mask = image.dict.lookup(PDFName.of('SMask')) as PDFRawStream | undefined;
      expect(mask && samples(doc, mask)).toEqual(alphaChannel && [...alphaChannel]);
      // pdf-lib finds the same images opaque
      expect(!!mask).toBe(colorType >= 4 && !opaque);
    }
  });

  it("holds an opaque PNG's data as it is, but compresses data stored without it", async () => {
    const doc = await PDFDocument.create();
    const image = (data: Uint8Array) => doc.context.lookup(embedPngData(doc.context, data)!) as PDFRawStream;
    const flat = { edit: () => zlib.deflateSync(Buffer.alloc(11 * 40)) };
    expect(Buffer.from(image(png(2, 8, 0, flat)).contents)).toEqual(zlib.deflateSync(Buffer.alloc(11 * 40)));
    const stored = image(png(2, 8, 0, { edit: () => zlib.deflateSync(Buffer.alloc(11 * 40), { level: 0 }) }));
    expect(stored.contents.length).toBeLessThan(100);
    expect(zlib.inflateSync(stored.contents)).toEqual(Buffer.alloc(11 * 40));
  });

  it.each([
    ['interlaced', png(2, 8, 0, { interlaced: true })],
    ['of 16 bits a sample', png(2, 16)],
    ['with a transparent color', png(2, 8, 0, { extra: [chunk('tRNS', Buffer.alloc(6))] })],
    ['animated', png(2, 8, 0, { extra: [chunk('acTL', Buffer.alloc(8))] })],
    ['with a damaged signature', (() => { const data = png(2, 8); data[4] = 0x0a; return data; })()],
    ['cut short', png(2, 8, 0, { edit: b => b.subarray(0, 100) })],
    ['with damaged data', png(2, 8, 0, { edit: b => { b[60] ^= 255; return b; } })],
    ['with a filter there is none of', png(2, 8, 0, { edit: () => zlib.deflateSync(Buffer.alloc(11 * 40, 9)) })],
    ['with fewer rows than it says', png(2, 8, 0, { edit: () => zlib.deflateSync(Buffer.alloc(10 * 40)) })],
    ['with more data than it says', png(2, 8, 0, { edit: () => zlib.deflateSync(Buffer.alloc(1 << 26)) })],
  ])('is left to pdf-lib: %s', async (_name, data) => {
    const doc = await PDFDocument.create();
    expect(embedPngData(doc.context, data)).toBeUndefined();
    expect(doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream)).toEqual([]);
  });
});
