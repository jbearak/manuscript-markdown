import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import * as zlib from 'zlib';
import { convertMdToDocx } from './md-to-docx';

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
