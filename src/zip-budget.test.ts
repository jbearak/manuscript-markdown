import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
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
