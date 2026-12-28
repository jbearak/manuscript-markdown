import { describe, expect, it, setSystemTime, spyOn } from 'bun:test';
import * as fs from 'fs';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createEmbedFileCache } from './embed-file-cache';
import { preprocessEmbeds } from './embed-preprocess';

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

  it('reads a forgotten file from disk, still as one a preview shows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-embed-cache-'));
    try {
      const file = join(dir, 'a.md');
      const write = (text: string) => { writeFileSync(file, text); utimesSync(file, 1, 1); };
      write('One.');
      const files = createEmbedFileCache();
      const read = () => Buffer.from(files.resolver.readFile(file)!).toString();
      expect(read()).toBe('One.');
      write('Two.');
      expect(read()).toBe('One.');
      files.forget(file);
      expect(files.hasRead(file)).toBe(true);
      expect(read()).toBe('Two.');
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

describe('a preview\'s tables', () => {
  /** Runs `test` in a folder with a paper's file cache, its time stopped */
  const inFolder = (test: (folder: { dir: string; write: (name: string, text: string) => void; show: (markdown: string) => string; files: ReturnType<typeof createEmbedFileCache>; wait: (ms: number) => void }) => void) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mm-embed-tables-')));
    let now = Date.now(), written = 0;
    const files = createEmbedFileCache();
    try {
      setSystemTime(now);
      test({
        dir, files,
        // Each at a time of its own, as an editor's saves are
        write: (name, text) => { writeFileSync(join(dir, name), text); const at = 1_700_000_000 + ++written; utimesSync(join(dir, name), at, at); },
        show: markdown => preprocessEmbeds(markdown, files.resolver, join(dir, 'paper.md')),
        wait: ms => setSystemTime(now += ms),
      });
    } finally {
      setSystemTime();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('show a changed file as its watcher tells of it, or, with none, once its time is looked at', () => {
    inFolder(({ dir, write, show, files, wait }) => {
      const paper = '<!-- embed: a.csv -->\n\n<!-- embed: b.md tables-only=true -->\n';
      write('a.csv', 'one');
      write('b.md', '| four |\n|---|\n');
      expect(show(paper)).toContain('one');
      write('a.csv', 'two');
      files.invalidate(join(dir, 'a.csv'));
      expect(show(paper)).toContain('two');
      write('a.csv', 'three');
      write('b.md', '| five |\n|---|\n');
      wait(1499);
      expect(show(paper)).toContain('two');
      wait(1);
      expect(show(paper)).toMatch(/three[^]*five/);
      rmSync(join(dir, 'a.csv'));
      wait(1500);
      expect(show(paper)).toContain('file not found');
    });
  });

  it.skipIf(process.platform === 'win32')('ask the disk where a file\'s links lead only as often as for its time, and follow none unchecked', () => {
    inFolder(({ dir, write, show, files, wait }) => {
      const at = join(dir, 'link.csv'), paper = Array.from({ length: 10 }, () => '<!-- embed: link.csv -->').join('\n\n');
      const relink = (name: string) => { unlinkSync(at); symlinkSync(join(dir, name), at); };
      write('a.csv', 'shown');
      write('key', 'SECRET');
      symlinkSync(join(dir, 'a.csv'), at);
      const native = spyOn(realpathSync, 'native'), stat = spyOn(fs, 'statSync');
      try {
        const calls = () => { const made = [native.mock.calls.length, stat.mock.calls.length]; native.mockClear(); stat.mockClear(); return made; };
        expect(show(paper).split('shown')).toHaveLength(11);
        // Before the first read, and once it's kept
        expect(calls()).toEqual([2, 1]);
        expect(show(paper).split('shown')).toHaveLength(11);
        expect(calls()).toEqual([0, 0]);
        wait(1500);
        expect(show(paper).split('shown')).toHaveLength(11);
        expect(calls()).toEqual([1, 1]);
      } finally {
        native.mockRestore();
        stat.mockRestore();
      }
      relink('key');
      expect(show(paper)).not.toContain('SECRET');
      wait(1500);
      const refused = show(paper);
      expect(refused).toContain('it links to a file that isn\u2019t .csv');
      expect(refused).not.toContain('SECRET');
      relink('a.csv');
      files.invalidate(at);
      expect(show(paper)).toContain('shown');
      relink('key');
      files.invalidate(at);
      expect(show(paper)).toBe(refused);
    });
  });

  it.skipIf(process.platform === 'win32')('follow no link unchecked where another paper goes on reading its file, or one has little left to read', () => {
    inFolder(({ dir, write, files, wait }) => {
      const at = join(dir, 'link.csv');
      const relink = (name: string) => { unlinkSync(at); symlinkSync(join(dir, name), at); };
      const show = () => preprocessEmbeds('<!-- embed: link.csv -->', files.resolver, join(dir, 'paper.md'));
      write('a.csv', 'shown');
      write('key', 'SECRET');
      const time = 1_600_000_000;
      for (const name of ['a.csv', 'key']) utimesSync(join(dir, name), time, time);
      symlinkSync(join(dir, 'a.csv'), at);
      expect(show()).toContain('shown');
      expect(show()).toContain('shown');
      relink('key');
      // As a values file of another paper is, whose kept bytes have this file's time
      for (let i = 0; i < 2; i++) { wait(1000); files.resolver.readFile(at); }
      expect(show()).toContain('it links to a file that isn\u2019t .csv');
      // Kept, but too large for what this one has left
      relink('a.csv');
      files.invalidate(at);
      expect(show()).toContain('shown');
      expect(show()).toContain('shown');
      relink('key');
      expect(() => files.resolver.readFile(at, 3)).toThrow('larger than its limit');
      write('key', 'BIT');
      expect(() => files.resolver.readFile(at, 3)).toThrow('larger than its limit');
    });
  });
});
