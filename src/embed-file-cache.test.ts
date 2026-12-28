import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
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

describe('readAhead', () => {
  const inFolder = async (test: (at: (name: string) => string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-ahead-'));
    try { await test(name => join(dir, name)); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const text = (bytes: Uint8Array | null | 'large') => bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : bytes;

  it('gives the bytes readFile does, the same as long as the file is unchanged', () => inFolder(async at => {
    writeFileSync(at('a.md'), 'One.');
    const files = createEmbedFileCache();
    const first = await files.readAhead(at('a.md'), 100);
    expect(text(first)).toBe('One.');
    expect(files.hasRead(at('a.md'))).toBe(true);
    expect(files.resolver.readFile(at('a.md'))).toBe(first as Uint8Array);
    expect(await files.readAhead(at('a.md'), 100)).toBe(first);
    expect(await files.readAhead(at('a.md'), 3)).toBe('large');
    expect(await files.readAhead(at('gone.md'), 100)).toBeNull();
    // As a preview shows it once it's there
    expect(files.invalidate(at('gone.md'))).toBe(true);
    // Within a time to the second, as some drives keep
    const { atime, mtime } = statSync(at('a.md'));
    writeFileSync(at('a.md'), 'Two words.');
    utimesSync(at('a.md'), atime, mtime);
    files.invalidate(at('a.md'));
    utimesSync(at('a.md'), atime, mtime);
    expect(text(await files.readAhead(at('a.md'), 100))).toBe('Two words.');
    writeFileSync(at('a.md'), 'Three of them.');
    utimesSync(at('a.md'), atime, mtime);
    expect(text(await files.readAhead(at('a.md'), 100))).toBe('Three of them.');
  }));

  it('keeps no text from before a change it was told of', () => inFolder(async at => {
    writeFileSync(at('a.md'), 'Before.');
    const files = createEmbedFileCache();
    const reading = files.readAhead(at('a.md'), 100);
    files.invalidate(at('a.md'));
    const before = await reading;
    // A preview refreshed on the change reads the file, not what the cache got since
    expect(files.resolver.readFile(at('a.md'))).not.toBe(before as Uint8Array);
  }));

  it('gives the file on disk, and says whether an editor has other text', () => inFolder(async at => {
    writeFileSync(at('a.md'), 'Saved.');
    let draft: string | undefined = 'Not saved.';
    const files = createEmbedFileCache({ openMarkdown: path => path === at('a.md') ? draft : undefined });
    expect(text(await files.readAhead(at('a.md'), 100))).toBe('Saved.');
    expect(files.isUnsaved(at('a.md'))).toBe(true);
    expect(files.isUnsaved(at('link.md'), at('a.md'))).toBe(true);
    draft = undefined;
    expect(files.isUnsaved(at('a.md'))).toBe(false);
  }));
});
