import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import { deflateRawSync } from 'zlib';
import { checkZipWithinBudgetSync, loadZipWithinBudget } from './zip-budget';

async function zipOf(parts: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, data] of Object.entries(parts)) zip.file(path, data);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

describe('loadZipWithinBudget', () => {
  test('loads an archive within its limits', async () => {
    const data = await zipOf({ 'word/document.xml': '<w:document/>', 'word/media/a.png': new Uint8Array(1000) });
    const zip = await loadZipWithinBudget(data, { total: 10_000, part: 2_000 });
    expect(await zip.file('word/document.xml')!.async('string')).toBe('<w:document/>');
  });

  test('rejects a part that inflates past the part limit, stopping early', async () => {
    // 64 MiB of zeros compresses to about 64 KiB
    const data = await zipOf({ 'word/document.xml': new Uint8Array(64 * 1024 * 1024) });
    expect(data.length).toBeLessThan(200_000);
    await expect(loadZipWithinBudget(data, { total: 1 << 30, part: 1 << 20 })).rejects.toThrow(/too large/);
  });

  test('rejects parts that together inflate past the total limit', async () => {
    const data = await zipOf({ 'word/media/a.bin': new Uint8Array(600_000), 'word/media/b.bin': new Uint8Array(600_000) });
    await expect(loadZipWithinBudget(data, { total: 1_000_000, part: 1 << 30 })).rejects.toThrow(/too large/);
  });

  test('media parts count only toward the total', async () => {
    const data = await zipOf({ 'word/media/big.bin': new Uint8Array(3_000_000) });
    await loadZipWithinBudget(data, { total: 5_000_000, part: 1_000_000 });
  });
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
    // SheetJS reads such a field's size as NaN and allocates the header's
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
