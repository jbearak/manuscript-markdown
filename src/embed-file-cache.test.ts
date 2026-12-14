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
      const files = createEmbedFileCache({ maxBytes: 1000 });
      const read = (name: string) => files.resolver.readFile(join(dir, name + '.csv'));
      const first = read('a');
      const b = read('b');
      // a read again, so b is the least recently read
      expect(read('a')).toBe(first);
      const c = read('c');
      // b dropped, so read again from disk, a and c still the same bytes
      expect(read('a')).toBe(first);
      expect(read('c')).toBe(c);
      expect(read('b')).not.toBe(b);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps no file larger than its bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      writeFileSync(join(dir, 'big.csv'), 'x'.repeat(2000));
      const files = createEmbedFileCache({ maxBytes: 1000 });
      writeFileSync(join(dir, 'a.csv'), 'a');
      const a = files.resolver.readFile(join(dir, 'a.csv'));
      const big = files.resolver.readFile(join(dir, 'big.csv'));
      expect(big?.length).toBe(2000);
      expect(files.resolver.readFile(join(dir, 'big.csv'))).not.toBe(big);
      expect(files.resolver.readFile(join(dir, 'a.csv'))).toBe(a);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says a file it read changed, though it dropped it for room', () => {
    // A preview showed its embed's old text once another's reads dropped it
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      for (const name of ['a', 'b']) writeFileSync(join(dir, name + '.csv'), name.repeat(800));
      const files = createEmbedFileCache({ maxBytes: 1000 });
      files.resolver.readFile(join(dir, 'a.csv'));
      files.resolver.readFile(join(dir, 'b.csv'));
      expect(files.invalidate(join(dir, 'a.csv'))).toBe(true);
      expect(files.invalidate(join(dir, 'never.csv'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps a current file a read with a smaller limit refuses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      writeFileSync(join(dir, 'a.csv'), 'a'.repeat(500));
      const files = createEmbedFileCache({ maxBytes: 1000 });
      const a = files.resolver.readFile(join(dir, 'a.csv'));
      expect(() => files.resolver.readFile(join(dir, 'a.csv'), 100)).toThrow();
      expect(files.resolver.readFile(join(dir, 'a.csv'))).toBe(a);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('remembers at most its misses', () => {
    const files = createEmbedFileCache({ maxMisses: 2 });
    for (const name of ['x', 'y', 'z']) files.resolver.readFile('/nonexistent/' + name + '.csv');
    // Past its misses, any path may be an embed it read, so each is one
    expect(files.invalidate('/nonexistent/x.csv')).toBe(true);
    expect(files.invalidate('/nonexistent/never.csv')).toBe(true);
    expect(createEmbedFileCache({ maxMisses: 2 }).invalidate('/nonexistent/never.csv')).toBe(false);
  });
});

it('reads unsaved Markdown for preview and export without caching a discarded edit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mm-embed-edits-'));
  try {
    const child = join(dir, 'section.md');
    writeFileSync(child, 'Saved.');
    let draft: string | undefined;
    const files = createEmbedFileCache({ openMarkdown: path => path === child ? draft : undefined });
    const read = () => new TextDecoder().decode(files.resolver.readFile(child)!);
    expect(files.hasRead(child)).toBe(false);
    expect(read()).toBe('Saved.');
    expect(files.hasRead(child)).toBe(true);
    draft = 'Edited.';
    expect(read()).toBe('Edited.');
    draft = '';
    expect(read()).toBe('');
    draft = 'ééé';
    expect(() => files.resolver.readFile(child, 4)).toThrow();
    draft = undefined;
    expect(read()).toBe('Saved.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
