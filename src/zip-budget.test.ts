import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import { deflateRawSync } from 'zlib';
import { checkZipWithinBudgetSync, loadZipWithinBudget, MAX_ZIP_ENTRIES, readsAsText, type ZipBudget } from './zip-budget';
import { convertMdToDocx } from './md-to-docx';

async function zipOf(parts: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, data] of Object.entries(parts)) zip.file(path, data);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

describe('loadZipWithinBudget', () => {
  const budget = (b: Partial<ZipBudget>): ZipBudget => ({ total: 1 << 30, text: 1 << 30, ratio: Infinity, ratioFrom: 0, ...b });

  test('loads an archive within its limits', async () => {
    const data = await zipOf({ 'word/document.xml': '<w:document/>', 'word/media/a.png': new Uint8Array(1000) });
    const zip = await loadZipWithinBudget(data, budget({ total: 10_000, text: 2_000 }));
    expect(await zip.file('word/document.xml')!.async('string')).toBe('<w:document/>');
  });

  test('rejects parts read as text that inflate past their limit, stopping early', async () => {
    // 64 MiB of zeros compresses to about 64 KiB
    const data = await zipOf({ 'word/document.xml': new Uint8Array(64 * 1024 * 1024) });
    expect(data.length).toBeLessThan(200_000);
    await expect(loadZipWithinBudget(data, budget({ text: 1 << 20 }))).rejects.toThrow(/too large/);
    // In all, though each is within it
    const two = await zipOf({ 'word/document.xml': new Uint8Array(600_000), 'word/styles.xml': new Uint8Array(600_000) });
    await expect(loadZipWithinBudget(two, budget({ text: 1_000_000 }))).rejects.toThrow(/too large/);
  });

  test('rejects parts that together inflate past the total limit', async () => {
    const data = await zipOf({ 'word/media/a.bin': new Uint8Array(600_000), 'word/media/b.bin': new Uint8Array(600_000) });
    await expect(loadZipWithinBudget(data, budget({ total: 1_000_000 }))).rejects.toThrow(/too large/);
  });

  test('reads as text every part but a binary one, by its extension, which readers of XML follow no relationship to', () => {
    for (const name of ['word/document.xml', 'word/_rels/document.xml.rels', 'word/media/d.svg', 'word/header-cover.dat', 'customXml/item1']) expect(readsAsText(name)).toBe(true);
    for (const name of ['word/media/a.PNG', 'word/embeddings/s.xlsx', 'word/fonts/f.odttf', 'docProps/thumbnail.jpeg', 'word/header1.bin']) expect(readsAsText(name)).toBe(false);
  });

  test('binary parts outside word/media/ count only toward the total', async () => {
    const data = await zipOf({ 'word/embeddings/sheet.xlsx': new Uint8Array(3_000_000), 'docProps/thumbnail.jpeg': new Uint8Array(1_000) });
    await loadZipWithinBudget(data, budget({ total: 5_000_000, text: 1_000_000 }));
  });

  test('media parts count only toward the total, but for an SVG, which import reads as text', async () => {
    const data = await zipOf({ 'word/media/big.bin': new Uint8Array(3_000_000) });
    await loadZipWithinBudget(data, budget({ total: 5_000_000, text: 1_000_000 }));
    const svg = await zipOf({ 'word/media/big.svg': new Uint8Array(3_000_000) });
    await expect(loadZipWithinBudget(svg, budget({ total: 5_000_000, text: 1_000_000 }))).rejects.toThrow(/too large/);
  });

  test('rejects XML that inflates past its ratio to its compressed size, once past a size', async () => {
    const data = await zipOf({ 'word/document.xml': '<w:p/>'.repeat(500_000) });
    await expect(loadZipWithinBudget(data, budget({ ratio: 200, ratioFrom: 1 << 20 }))).rejects.toThrow(/times its compressed size/);
    await loadZipWithinBudget(data, budget({ ratio: 200, ratioFrom: 4 << 20 }));
  });

  test('the default budget loads a long manuscript export wrote, but not dense XML a few hundred kilobytes inflate to', async () => {
    // A table of 20,000 rows of one digit, the most repetitive XML export
    // writes, inflates to 80 times its size
    const rows = '| a | b | c | d |\n|---|---|---|---|\n' + '| 0 | 0 | 0 | 0 |\n'.repeat(20_000);
    const { docx } = await convertMdToDocx(rows);
    await loadZipWithinBudget(docx);
    const dense = await zipOf({ 'word/document.xml': '<w:p/>'.repeat(2_000_000) });
    expect(dense.length).toBeLessThan(100_000);
    await expect(loadZipWithinBudget(dense)).rejects.toThrow(/times its compressed size/);
  }, 30_000);
});

describe('loadZipWithinBudget, of parts counted when read', () => {
  const load = (data: Uint8Array, total = 1 << 30) => loadZipWithinBudget(data, { total, text: 1 << 20, ratio: Infinity, ratioFrom: 0 }, { binaryWhenRead: true });
  const picture = (size: number, value = 7) => new Uint8Array(size).fill(value);

  test('counts a picture only when it is read, and once however often', async () => {
    const zip = await load(await zipOf({ 'word/document.xml': '<w:document/>', 'word/media/a.png': picture(600_000), 'word/media/b.png': picture(600_000), 'word/media/c.png': picture(300_000) }), 1_000_000);
    const a = zip.file('word/media/a.png')!;
    expect(await a.async('uint8array')).toEqual(picture(600_000));
    expect((await a.async('nodebuffer')).length).toBe(600_000);
    await expect(zip.file('word/media/b.png')!.async('uint8array')).rejects.toThrow('"word/media/b.png" is too large once decompressed');
    // Refused each time, and what is left is still there for another
    await expect(zip.file('word/media/b.png')!.async('uint8array')).rejects.toThrow(/too large/);
    expect((await zip.file('word/media/c.png')!.async('uint8array')).length).toBe(300_000);
  });

  test('counts them all where they are read at the same time', async () => {
    const zip = await load(await zipOf({ 'a.png': picture(600_000), 'b.png': picture(600_000), 'c.png': picture(600_000) }), 1_000_000);
    const read = await Promise.allSettled(['a.png', 'b.png', 'c.png'].map(name => zip.file(name)!.async('uint8array')));
    expect(read.filter(r => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
  });

  test('counts what a picture inflates to, not the size the archive gives', async () => {
    const data = await zipOf({ 'a.png': picture(64 * 1024 * 1024) });
    const view = Buffer.from(data.buffer, data.byteOffset, data.length);
    view.writeUInt32LE(5, view.indexOf('PK\x01\x02', 0, 'latin1') + 24);
    const zip = await load(data, 1_000_000);
    await expect(zip.file('a.png')!.async('uint8array')).rejects.toThrow(/too large/);
  });

  test('still counts what is read as text at once, an SVG too', async () => {
    await expect(load(await zipOf({ 'word/media/big.svg': picture(3_000_000) }))).rejects.toThrow(/too large/);
  });
});

describe('the parts of an archive', () => {
  // JSZip keeps an object for each, which no inflation counts: a 90 MB
  // archive of a million empty parts took 3.4 GB to load
  const archive = async (parts: number) => {
    const zip = new JSZip();
    for (let i = 0; i < parts; i++) zip.file('p' + i, '');
    return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  };

  test('loads one of 50,000 and refuses one of more before reading it', async () => {
    expect(Object.keys((await loadZipWithinBudget(await archive(MAX_ZIP_ENTRIES))).files).length).toBe(MAX_ZIP_ENTRIES);
    await expect(loadZipWithinBudget(await archive(MAX_ZIP_ENTRIES + 1))).rejects.toThrow('The document has more than 50000 parts');
  }, 60000);

  test('refuses one whose count says fewer than it holds, as JSZip reads them all', async () => {
    const data = await archive(MAX_ZIP_ENTRIES + 1);
    const eocd = data.length - 22;
    expect([data[eocd], data[eocd + 1], data[eocd + 2], data[eocd + 3]]).toEqual([0x50, 0x4b, 0x05, 0x06]);
    data[eocd + 8] = data[eocd + 10] = 1;
    data[eocd + 9] = data[eocd + 11] = 0;
    await expect(loadZipWithinBudget(data)).rejects.toThrow('more than 50000 parts');
  }, 60000);
});

describe('checkZipWithinBudgetSync', () => {
  test('passes an archive within its limit', async () => {
    const data = await zipOf({ 'a.xml': new Uint8Array(1000), 'b.xml': 'text' });
    checkZipWithinBudgetSync(data, 10_000);
  });

  test('rejects parts that together inflate past the limit', async () => {
    const data = await zipOf({ 'a.xml': new Uint8Array(600_000), 'b.xml': new Uint8Array(600_000) });
    expect(data.length).toBeLessThan(10_000);
    expect(() => checkZipWithinBudgetSync(data, 1_000_000)).toThrow(/too large/);
  });

  test('counts each directory entry, though many name the same data', async () => {
    const data = await zipOf({ 'a.xml': new Uint8Array(600_000) });
    checkZipWithinBudgetSync(data, 1_000_000);
    expect(() => checkZipWithinBudgetSync(repeatCentralEntry(data, 3), 1_000_000)).toThrow(/too large/);
  });

  test('counts the size a part declares, which a reader allocates', async () => {
    const data = await zipOf({ 'a.xml': 'small' });
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    view.setUint32(22, 0xF0000000, true); // the local header's uncompressed size
    expect(() => checkZipWithinBudgetSync(data, 1_000_000)).toThrow(/too large/);
  });

  test('keeps the declared size where a ZIP64 field is too short to hold one', () => {
    // The header's size stands
    const short = new Uint8Array([0x01, 0x00, 0x04, 0x00, 0x05, 0x00, 0x00, 0x00]);
    expect(() => checkZipWithinBudgetSync(oneDeflatedPart(0xF0000000, short), 1_000_000)).toThrow(/too large/);
    checkZipWithinBudgetSync(oneDeflatedPart(5, short), 1_000_000);
  });

  test('rejects an archive it cannot walk', () => {
    const data = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    expect(() => checkZipWithinBudgetSync(data, 1_000_000)).toThrow();
  });
});

/** `data`, a one-part archive, with its central directory entry `n` times */
function repeatCentralEntry(data: Uint8Array, n: number): Uint8Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const eocd = data.length - 22;
  const cdSize = view.getUint32(eocd + 12, true), cdStart = view.getUint32(eocd + 16, true);
  const entry = data.slice(cdStart, cdStart + cdSize);
  const out = new Uint8Array(cdStart + cdSize * n + 22);
  out.set(data.subarray(0, cdStart));
  for (let k = 0; k < n; k++) out.set(entry, cdStart + cdSize * k);
  out.set(data.subarray(eocd), cdStart + cdSize * n);
  const outView = new DataView(out.buffer);
  const outEocd = out.length - 22;
  outView.setUint16(outEocd + 8, n, true);
  outView.setUint16(outEocd + 10, n, true);
  outView.setUint32(outEocd + 12, cdSize * n, true);
  return out;
}

/** A one-part archive by hand: 'small' deflated, its local header declaring
 *  `size` uncompressed and holding the extra field `extra` */
function oneDeflatedPart(size: number, extra: Uint8Array): Uint8Array {
  const body = deflateRawSync(Buffer.from('small'));
  const name = Buffer.from('a.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(extra.length, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(name.length, 28);
  const localPart = Buffer.concat([local, name, extra, body]);
  const centralPart = Buffer.concat([central, name]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralPart.length, 12);
  eocd.writeUInt32LE(localPart.length, 16);
  return new Uint8Array(Buffer.concat([localPart, centralPart, eocd]));
}
