import { describe, expect, test } from 'bun:test';
import * as zlib from 'zlib';
import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib';
import { convertMdToDocx } from './md-to-docx';
import { convertDocxToPdf } from './pdf-export';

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
    await convertDocxToPdf((await convertMdToDocx('Text.')).docx);
    const data = Uint8Array.of(1, 2, 3);
    expect(new Uint8Array(zlib.inflateRawSync(pako.deflate(data, { raw: true })))).toEqual(data);
    expect(new Uint8Array(zlib.inflateSync(pako.deflate(data)))).toEqual(data);
  });
});
