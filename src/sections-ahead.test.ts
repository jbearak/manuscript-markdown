import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fc from 'fast-check';
import * as fs from 'fs';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { createEmbedFileCache, type EmbedFileCache } from './embed-file-cache';
import { preprocessEmbedsTracked } from './embed-preprocess';
import { SectionsAhead } from './sections-ahead';

let dir: string;
beforeEach(() => { dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sections-ahead-'))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const at = (name: string) => join(dir, name);
const write = (name: string, text: string) => writeFileSync(at(name), text);
const host = { fsPath: (path: string) => path, isWatched: () => true };
const modes = ['written', 'accepted'] as const;

/** The paper once its sections are read, and how often it was put together */
async function assembled(sections: SectionsAhead, markdown: string, mode: typeof modes[number] = 'written', version = 1) {
  for (let tries = 1; tries < 200; tries++) {
    const paper = sections.assemble(markdown, mode);
    if (paper) return { paper, tries };
    expect(await sections.read(version)).toBe(true);
  }
  throw new Error('still reading');
}

/** What was put together with each file waited for, as export does */
const blocking = (markdown: string, mode: typeof modes[number]) =>
  preprocessEmbedsTracked(markdown, createEmbedFileCache().resolver, at('paper.md'), 0, { wordCount: mode });

describe('SectionsAhead', () => {
  it('puts any paper together as the reader that waits for each file does', async () => {
    const names = ['a.md', 'b.md', 'sub/c.md', 'sub/d.qmd', 'link.md', 'gone.md', 'paper.md', 'notes.txt', 'astray.md', 'dir.md', 'table.csv'];
    const include = fc.constantFrom(...names, '../a.md', './b.md', 'sub/../a.md').chain(name => fc.constantFrom(
      '<!-- include: ' + name + ' -->', '{{< include ' + name + ' >}}', '- <!-- embed: "' + name + '" -->', '[^n]: <!-- include: ' + name + ' -->', '`<!-- include: ' + name + ' -->`'));
    const text = fc.array(fc.oneof({ weight: 2, arbitrary: include }, fc.constantFrom(
      '# Methods', '## Data', 'Two words.', '', '```', '~~~', '{--', '--}', '{++Added++}', '<div>', '---', 'title: T', '| a | b |\n|---|---|\n| 1 | 2 |', '![A caption](x.png)', '<!--', '-->', '\r')), { maxLength: 9 })
      .map(lines => lines.join('\n'));
    await fc.assert(fc.asyncProperty(text, text, text, text, text, fc.boolean(), async (paper, a, b, c, d, isLinked) => {
      rmSync(dir, { recursive: true });
      mkdirSync(at('sub'), { recursive: true });
      mkdirSync(at('dir.md'));
      write('paper.md', paper); write('a.md', a); write('b.md', b); write('sub/c.md', c); write('sub/d.qmd', d); write('notes.txt', 'Private.');
      if (process.platform !== 'win32' && isLinked) {
        symlinkSync(at('a.md'), at('link.md'));
        symlinkSync(at('notes.txt'), at('astray.md'));
      }
      const sections = new SectionsAhead(at('paper.md'), createEmbedFileCache(), host);
      for (const mode of modes) expect((await assembled(sections, paper, mode)).paper).toEqual(blocking(paper, mode));
    }), { numRuns: 150 });
  }, 60000);

  it('waits for no file, and puts a paper together three times however many sections it has', async () => {
    const names = Array.from({ length: 40 }, (_, i) => 's' + i + '.md');
    for (const name of names) write(name, '# ' + name + '\n\nTwo words.');
    const paper = names.map(name => '<!-- include: ' + name + ' -->').join('\n');
    const calls = [spyOn(fs.realpathSync, 'native'), ...(['realpathSync', 'statSync', 'lstatSync', 'existsSync', 'openSync', 'fstatSync', 'readSync', 'readFileSync'] as const).map(name => spyOn(fs, name))];
    try {
      const sections = new SectionsAhead(at('paper.md'), createEmbedFileCache(), host);
      expect((await assembled(sections, paper)).tries).toBe(3);
      // Looked at again, for the paper's next version, and none changed
      expect(await sections.read(2)).toBe(false);
      expect(calls.map(({ mock }) => mock.calls.length)).toEqual(calls.map(() => 0));
    } finally {
      for (const call of calls) call.mockRestore();
    }
  });

  it('looks at each file once for a version of the paper, three at once', async () => {
    for (let i = 0; i < 12; i++) write(i + '.md', 'One.');
    const cache = createEmbedFileCache();
    let running = 0, most = 0;
    const looked: string[] = [];
    const sections = new SectionsAhead(at('paper.md'), { ...cache, async readAhead(path, maxBytes) {
      looked.push(basename(path));
      most = Math.max(most, ++running);
      await Bun.sleep(1);
      running--;
      return cache.readAhead(path, maxBytes);
    } }, host);
    const paper = Array.from({ length: 12 }, (_, i) => '<!-- include: ' + i + '.md -->\n<!-- include: ' + i + '.md -->').join('\n');
    await assembled(sections, paper);
    expect(looked.length).toBe(12);
    expect(most).toBe(3);
    expect(await sections.read(1)).toBe(false);
    expect(looked.length).toBe(12);
    // A call during another is answered by that one, for the later version
    expect(await Promise.all([sections.read(2), sections.read(3)])).toEqual([false, false]);
    expect(looked.length).toBe(36);
  });

  it('finds a change no watcher told of, but not a file saved as it was', async () => {
    write('a.md', 'One.');
    const sections = new SectionsAhead(at('paper.md'), createEmbedFileCache(), host);
    const paper = '<!-- include: a.md -->';
    await assembled(sections, paper);
    write('a.md', 'One.');
    expect(await sections.read(2)).toBe(false);
    write('a.md', 'Two words.');
    expect(await sections.read(3)).toBe(true);
    expect(sections.assemble(paper, 'written')!.output).toBe('Two words.');
    rmSync(at('a.md'));
    expect(await sections.read(4)).toBe(true);
    // Gone, and then asked for by its path alone
    expect((await assembled(sections, paper, 'written', 4)).paper).toEqual(blocking(paper, 'written'));
    write('a.md', 'Back.');
    expect(await sections.read(5)).toBe(true);
    expect((await assembled(sections, paper, 'written', 5)).paper.output).toBe('Back.');
  });

  it('takes a file from the cache only where a watcher told of its changes while no paper had it', async () => {
    const paper = '<!-- include: a.md -->';
    for (const isWatched of [true, false]) {
      write('a.md', 'Before.');
      const cache = createEmbedFileCache();
      await cache.readAhead(at('a.md'), 100);
      // As long, and of the same time, as a drive's times can be to the second
      const { atime, mtime } = statSync(at('a.md'));
      utimesSync(at('a.md'), atime, mtime);
      cache.invalidate(at('a.md'));
      await cache.readAhead(at('a.md'), 100);
      write('a.md', 'Change.');
      utimesSync(at('a.md'), atime, mtime);
      const sections = new SectionsAhead(at('paper.md'), cache, { ...host, isWatched: () => isWatched });
      expect((await assembled(sections, paper)).paper.output).toBe(isWatched ? 'Before.' : 'Change.');
    }
  });

  it('reads a file again that changed while it was read', async () => {
    write('a.md', 'Before.');
    const cache = createEmbedFileCache();
    let during: (() => void) | undefined;
    const sections = new SectionsAhead(at('paper.md'), { ...cache, async readAhead(path, maxBytes) {
      const bytes = await cache.readAhead(path, maxBytes);
      during?.();
      during = undefined;
      return bytes;
    } }, host);
    during = () => {
      write('a.md', 'After it.');
      expect(sections.changed(at('a.md'), true)).toBe(true);
    };
    const paper = '<!-- include: a.md -->';
    await assembled(sections, paper);
    // Which the next look finds, for the same version of the paper
    expect(await sections.read(1)).toBe(true);
    expect((await assembled(sections, paper)).paper.output).toBe('After it.');
  });

  it.skipIf(process.platform === 'win32')('asks export\'s reader before it reads what a link leads to', async () => {
    write('a.md', 'One.');
    write('notes.txt', 'Private.');
    symlinkSync(at('a.md'), at('link.md'));
    const cache = createEmbedFileCache();
    const read: string[] = [];
    const sections = new SectionsAhead(at('paper.md'), { ...cache, readAhead(path, maxBytes) { read.push(realpathSync(path)); return cache.readAhead(path, maxBytes); } }, host);
    const paper = '<!-- include: link.md -->';
    expect((await assembled(sections, paper)).paper.output).toBe('One.');
    symlinkSync(at('notes.txt'), at('new.md'));
    renameSync(at('new.md'), at('link.md'));
    expect(await sections.read(2)).toBe(true);
    expect((await assembled(sections, paper, 'written', 2)).paper).toEqual(blocking(paper, 'written'));
    expect(read).toEqual([at('a.md')]);
    expect(sections.changed(at('notes.txt'), true)).toBe(false);
  });

  it('asks which files the paper may show, and looks at no other', async () => {
    const realPath = spyOn(fs.promises, 'realpath');
    try {
      write('a.md', 'One.');
      const cache = createEmbedFileCache({ project: { hint: '', has: path => path !== at('a.md') } });
      const sections = new SectionsAhead(at('paper.md'), cache, host);
      expect((await assembled(sections, '<!-- include: a.md -->\n\nText.')).paper.output.trim()).toBe('Text.');
      expect(realPath).not.toHaveBeenCalled();
    } finally {
      realPath.mockRestore();
    }
  });

  it('leaves a paper past the limits to the reader that knows them', async () => {
    write('a.md', 'One.');
    write('b.md', 'Two words.');
    const cache = createEmbedFileCache();
    const asked: string[] = [];
    const large: EmbedFileCache = { ...cache, readAhead: async (path, maxBytes) => path === at('b.md') ? 'large' : cache.readAhead(path, maxBytes),
      resolver: { ...cache.resolver, readFile(path, maxBytes, target) { asked.push(path); return cache.resolver.readFile(path, maxBytes, target); } } };
    const paper = '<!-- include: a.md -->\n<!-- include: b.md -->';
    expect((await assembled(new SectionsAhead(at('paper.md'), large, host), paper)).paper).toEqual(blocking(paper, 'written'));
    expect(asked).toEqual([at('b.md')]);
  });

  it('starts no read once closed', async () => {
    for (let i = 0; i < 12; i++) write(i + '.md', 'One.');
    const cache = createEmbedFileCache();
    const looked: string[] = [];
    const sections = new SectionsAhead(at('paper.md'), { ...cache, readAhead(path, maxBytes) { looked.push(path); return cache.readAhead(path, maxBytes); } }, host);
    const paper = Array.from({ length: 12 }, (_, i) => '<!-- include: ' + i + '.md -->').join('\n');
    sections.assemble(paper, 'written');
    await sections.read(1);
    sections.assemble(paper, 'written');
    const realPath = spyOn(fs.promises, 'realpath');
    try {
      const reading = sections.read(2);
      sections.close();
      expect(await reading).toBe(false);
      expect(realPath).toHaveBeenCalledTimes(3);
      expect(looked).toEqual([]);
    } finally {
      realPath.mockRestore();
    }
  });
});
