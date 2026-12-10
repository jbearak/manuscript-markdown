import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createEmbedFileCache } from './embed-file-cache';

describe('the embed file cache', () => {
  it('keeps at most its bytes, dropping the least recently read first', () => {
    // Each file a preview embedded stayed in memory for the session
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      for (const name of ['a', 'b', 'c']) writeFileSync(join(dir, name + '.csv'), name.repeat(400));
      const files = createEmbedFileCache(1000);
      const read = (name: string) => files.resolver.readFile(join(dir, name + '.csv'));
      const first = read('a');
      read('b');
      // a read again, so b is the least recently read
      expect(read('a')).toBe(first);
      read('c');
      // b dropped, a and c still the same bytes
      expect(files.invalidate(join(dir, 'b.csv'))).toBe(false);
      expect(read('a')).toBe(first);
      expect(files.invalidate(join(dir, 'c.csv'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps no file larger than its bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      writeFileSync(join(dir, 'big.csv'), 'x'.repeat(2000));
      const files = createEmbedFileCache(1000);
      writeFileSync(join(dir, 'a.csv'), 'a');
      const a = files.resolver.readFile(join(dir, 'a.csv'));
      const big = files.resolver.readFile(join(dir, 'big.csv'));
      expect(big?.length).toBe(2000);
      expect(files.invalidate(join(dir, 'big.csv'))).toBe(false);
      expect(files.resolver.readFile(join(dir, 'a.csv'))).toBe(a);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('remembers at most its misses', () => {
    const files = createEmbedFileCache(1000, 2);
    for (const name of ['x', 'y', 'z']) files.resolver.readFile('/nonexistent/' + name + '.csv');
    expect(files.invalidate('/nonexistent/x.csv')).toBe(false);
    expect(files.invalidate('/nonexistent/z.csv')).toBe(true);
  });
});
