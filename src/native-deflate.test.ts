import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'crypto';
import JSZip from 'jszip';
import * as zlib from 'zlib';
import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib';
import { convertMdToDocx } from './md-to-docx';
import { stopInflating, useNativeDeflate } from './native-deflate';
import { convertDocxToPdf } from './pdf-export';
import { loadZipWithinBudget } from './zip-budget';

describe('the zip of an exported document', () => {
  test('is compressed by zlib, not by pako, and holds each part whole', async () => {
    const pako = require('pako');
    const image = new Uint8Array(300_000);
    let seed = 7;
    for (let i = 0; i < image.length; i++) image[i] = (seed = (seed * 48271) % 2147483647) & (i % 3 ? 255 : 7);
    const { docx } = await convertMdToDocx('# Résumé\n\nText.\n\n' + 'Another paragraph. '.repeat(3000));
    expect(pako.Deflate.name).toBe('NativeDeflate');

    const zip = await JSZip.loadAsync(docx, { checkCRC32: true });
    expect(await zip.file('word/document.xml')!.async('string')).toContain('Résumé');
    zip.file('image.png', image);
    const written = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    const read = await JSZip.loadAsync(written, { checkCRC32: true });
    expect(await read.file('image.png')!.async('uint8array')).toEqual(image);

    // Every entry of both is DEFLATE (method 8), as Word marks a document
    // with one stored as changed when it's opened
    for (const bytes of [docx, written]) {
      const view = Buffer.from(bytes);
      let entries = 0;
      for (let at = view.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0; at = view.indexOf('PK\x01\x02', at + 46, 'latin1')) {
        expect(view.readUInt16LE(at + 10)).toBe(8);
        entries++;
      }
      expect(entries).toBe(Object.keys((await JSZip.loadAsync(bytes)).files).length);
    }
    // About as small as zlib makes it
    expect(written.length - docx.length).toBeLessThan(zlib.deflateRawSync(image).length + 1000);
  });
});

describe('the streams of an exported PDF', () => {
  test('are compressed by zlib, not by pako, and can be read', async () => {
    const pako = require('pako');
    const { docx } = await convertMdToDocx('# Heading\n\n' + 'Another paragraph. '.repeat(300));
    const { pdf } = await convertDocxToPdf(docx);
    expect(pako.deflate.name).toBe('nativeDeflate');
    const doc = await PDFDocument.load(pdf);
    const streams = doc.context.enumerateIndirectObjects().flatMap(([, o]) => o instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')] : []);
    expect(streams.filter(s => s.includes(' Tj')).length).toBe(doc.getPageCount());
  });

  test('leaves pako what is compressed with options', async () => {
    const pako = require('pako');
    await convertMdToDocx('Text.');
    const data = Uint8Array.of(1, 2, 3);
    expect(new Uint8Array(zlib.inflateRawSync(pako.deflate(data, { raw: true })))).toEqual(data);
    expect(new Uint8Array(zlib.inflateSync(pako.deflate(data)))).toEqual(data);
  });
});

describe('what JSZip inflates', () => {
  // pako's own, which JSZip's folder still has after useNativeDeflate
  const { Inflate } = require('pako/lib/inflate');
  const MB = 1024 * 1024;
  const noise = (length: number, seed: number) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (seed = (seed * 48271) % 2147483647) & (i % 3 ? 255 : 7);
    return bytes;
  };
  /** What `Class` gives for `data` in JSZip's pieces: how much, and its hash */
  const inflated = (Class: new (options: object) => { onData: (data: Uint8Array) => void; push(piece: unknown, last: boolean): void }, data: Uint8Array) => {
    const inflate = new Class({ raw: true, level: -1 });
    const hash = createHash('sha256');
    let length = 0, largest = 0;
    inflate.onData = piece => { hash.update(piece); length += piece.length; largest = Math.max(largest, piece.length); };
    for (let i = 0; i < data.length; i += 16384) inflate.push(data.subarray(i, i + 16384), false);
    inflate.push([], true);
    return { read: { length, hash: hash.digest('hex') }, largest };
  };
  const native = () => {
    useNativeDeflate();
    return require('pako').Inflate;
  };

  test('is inflated by zlib, not by pako, when a document is read', async () => {
    const { docx } = await convertMdToDocx('Text.\n\n' + 'Another paragraph. '.repeat(3000));
    const inflate = spyOn(zlib, 'inflateRawSync');
    try {
      const zip = await loadZipWithinBudget(docx);
      expect(inflate.mock.calls.length).toBe(Object.values(zip.files).filter(file => !file.dir).length);
      expect(inflate.mock.results.every(({ type }) => type === 'return')).toBe(true);
      expect(await zip.file('word/document.xml')!.async('string')).toContain('Another paragraph.');
    } finally {
      inflate.mockRestore();
    }
  });

  test('is what pako gives, of whole data, cut short, broken or with more after it', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const text = noise(seed * 700 % 90_000, seed);
      const data = new Uint8Array(zlib.deflateRawSync(text, { level: seed % 10 }));
      const broken = data.slice();
      broken[seed * 7919 % broken.length] ^= 1 << seed % 8;
      for (const form of [data, data.subarray(0, seed * 31 % data.length), broken, Buffer.concat([data, noise(seed, seed)]), noise(seed * 13, seed)]) {
        expect(inflated(native(), form).read).toEqual(inflated(Inflate, form).read);
      }
      expect(inflated(native(), data).read.length).toBe(text.length);
    }
  });

  // So that a part that a few kilobytes inflate to gigabytes is refused at
  // its reader's limit, having taken no more memory than the text of a
  // document may
  test('comes in small pieces past 64 MB', () => {
    const whole = inflated(native(), new Uint8Array(zlib.deflateRawSync(new Uint8Array(64 * MB))));
    expect([whole.read.length, whole.largest]).toEqual([64 * MB, 64 * MB]);
    const inflate = spyOn(zlib, 'inflateRawSync');
    try {
      const past = inflated(native(), new Uint8Array(zlib.deflateRawSync(new Uint8Array(64 * MB + 1))));
      expect([past.read.length, past.largest]).toEqual([64 * MB + 1, 16384]);
      expect(inflate.mock.calls.map(([, options]) => options!.maxOutputLength)).toEqual([64 * MB]);
    } finally {
      inflate.mockRestore();
    }
  });

  // As a picture of 48 MB otherwise took half as much memory again to import
  test('comes in small pieces from a file of over 16 MB', () => {
    const inflate = spyOn(zlib, 'inflateRawSync');
    try {
      // Stored, not compressed
      const [within, past] = [16 * MB - 16_384, 16 * MB].map(size => inflated(native(), new Uint8Array(zlib.deflateRawSync(new Uint8Array(size), { level: 0 }))));
      expect([within.read.length, within.largest]).toEqual([16 * MB - 16_384, 16 * MB - 16_384]);
      expect([past.read.length, past.largest]).toEqual([16 * MB, 16_384]);
      expect(inflate.mock.calls.length).toBe(1);
    } finally {
      inflate.mockRestore();
    }
  });

  test('past 64 MB, is inflated no further than its reader\'s limit', async () => {
    const zip = new JSZip();
    zip.file('a.xml', new Uint8Array(160 * MB), { createFolders: false });
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const pieces = spyOn(Inflate.prototype, 'push');
    const limits = { total: 1 << 30, ratio: Infinity, ratioFrom: 0 };
    try {
      // Of ten pieces of 16 KB, each of 16 MB
      await loadZipWithinBudget(data, { ...limits, text: 1 << 30 });
      expect(pieces.mock.calls.length).toBe(11);
      pieces.mockClear();
      await expect(loadZipWithinBudget(data, { ...limits, text: MB })).rejects.toThrow(/too large once decompressed/);
      expect(pieces.mock.calls.length).toBe(1);
    } finally {
      pieces.mockRestore();
    }
    // Only the file being read, not the next
    stopInflating();
    expect(inflated(native(), new Uint8Array(zlib.deflateRawSync(new Uint8Array(64 * MB + 1)))).read.length).toBe(64 * MB + 1);
  });
});

describe('a document whose sizes are false', () => {
  const zipOf = async (text: string) => {
    const zip = new JSZip();
    // With no folder, which would be the first part
    zip.file('word/document.xml', text, { createFolders: false });
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };
  /** With the size the part inflates to declared as `size`, in both headers */
  const declaring = (data: Uint8Array, size: number) => {
    const view = Buffer.from(data);
    view.writeUInt32LE(size, 22);
    view.writeUInt32LE(size, view.indexOf('PK\x01\x02', 0, 'latin1') + 24);
    return new Uint8Array(view);
  };

  test('is refused, or read as empty', async () => {
    const data = await zipOf('<w:p/>'.repeat(200_000));
    await loadZipWithinBudget(data);
    for (const size of [10, 1_199_999, 1_200_001, 0xf0000000]) {
      await expect(loadZipWithinBudget(declaring(data, size))).rejects.toThrow(/size mismatch/);
    }
    // JSZip reads none of a part that says it's empty
    const empty = await loadZipWithinBudget(declaring(data, 0));
    expect(await empty.file('word/document.xml')!.async('string')).toBe('');
    // At its limit by what it inflates to, not by what it says
    const limits = { total: 1 << 30, text: 1_000_000, ratio: Infinity, ratioFrom: 0 };
    await expect(loadZipWithinBudget(declaring(data, 10), limits)).rejects.toThrow(/too large once decompressed/);
  });
});
