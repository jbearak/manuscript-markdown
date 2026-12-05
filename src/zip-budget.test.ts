import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import { loadZipWithinBudget } from './zip-budget';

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
