import { afterAll, expect, spyOn, test } from 'bun:test';
// Not the default export, whose spies a named import never calls
import * as fs from 'fs';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { createEmbedFileCache } from './embed-file-cache';
import { MAX_EMBED_FILE_BYTES, preprocessEmbeds } from './embed-preprocess';
import { projectFiles } from './project-files';
import { SectionFiles } from './section-files';

const dir = mkdtempSync(join(tmpdir(), 'section-files-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const at = (name: string) => join(dir, name);
const write = (name: string, text: string) => { mkdirSync(dirname(at(name)), { recursive: true }); writeFileSync(at(name), text); };

/** The paper `text` at `name` as the language server puts it together, and
 *  how many times it did, and as it's put together with blocking reads */
async function assembled(files: SectionFiles, name: string, text: string) {
  const project = projectFiles(() => [], '');
  let runs = 0;
  const paper = await files.read(disk => {
    runs++;
    return preprocessEmbeds(text, { project, resolveRelative: (from, to) => resolve(dirname(from), to), ...disk }, at(name), { markdownOnly: true });
  }, () => false);
  expect(paper).toBe(preprocessEmbeds(text, createEmbedFileCache({ project }).resolver, at(name), { markdownOnly: true }));
  return { paper, runs };
}

test('puts a paper together as blocking reads do, once where nothing changed', async () => {
  write('p/a.md', '---\ntitle: A\n---\nA\n\n{{< include n/b.md >}}\n');
  write('p/n/b.md', 'B\n\n{{< include ../a.md >}}\n\n{{< include c.md >}}\n');
  write('p/n/c.md', 'C\n');
  write('p/refs.csv', 'a,b\n');
  symlinkSync(at('p/n/c.md'), at('p/link.md'));
  mkdirSync(at('p/folder.md'));
  const text = ['a.md', 'link.md', 'a.md', 'missing.md', 'folder.md', 'book.md', 'refs.csv'].map(name => '{{< include ' + name + ' >}}\n').join('\n');
  write('p/book.md', text);
  const files = new SectionFiles();
  const first = await assembled(files, 'p/book.md', text);
  expect(first.paper).toContain('circular');
  const { runs } = await assembled(files, 'p/book.md', 'More\n\n' + text.replace('{{< include folder.md >}}\n', ''));
  expect(runs).toBe(1);
  // A section that's new to the paper, and one it no longer has
  write('p/d.md', 'D\n');
  expect((await assembled(files, 'p/book.md', '{{< include d.md >}}\n')).runs).toBe(3);
  expect((await assembled(files, 'p/book.md', text)).paper).toBe(first.paper!);
});

test('reads a section again when its time, its size or what it links to changes, or when told', async () => {
  const text = '{{< include s.md >}}\n';
  const files = new SectionFiles();
  const time = new Date(1_700_000_000_000);
  const step = async (change: () => void) => { change(); return (await assembled(files, 't/book.md', text)).paper!.trim(); };
  write('t/book.md', text);
  expect(await step(() => write('t/s.md', 'one'))).toBe('one');
  expect(await step(() => write('t/s.md', 'three'))).toBe('three');
  // As a copy that keeps the time does, a few ticks of a coarse clock later
  expect(await step(() => { write('t/s.md', 'seven'); utimesSync(at('t/s.md'), time, time); })).toBe('seven');
  await Bun.sleep(30);
  expect(await step(() => { write('t/s.md', 'eight'); utimesSync(at('t/s.md'), time, time); })).toBe('eight');
  expect(await step(() => unlinkSync(at('t/s.md')))).toContain('file not found');
  expect(await step(() => { write('t/x.md', 'linked'); symlinkSync(at('t/x.md'), at('t/s.md')); })).toBe('linked');
  expect(await step(() => { write('t/y.md', 'another'); unlinkSync(at('t/s.md')); symlinkSync(at('t/y.md'), at('t/s.md')); })).toBe('another');
  // On a drive that shows no change in the time
  const { stat } = fs.promises;
  const same = await stat(at('t/s.md'));
  const drive = spyOn(fs.promises, 'stat').mockImplementation((async (path: string) => path === at('t/s.md') ? same : stat(path)) as never);
  const read = () => files.read(disk => {
    disk.identity(at('t/s.md'));
    return new TextDecoder().decode(disk.readFile(at('t/s.md')) ?? new Uint8Array());
  }, () => false);
  try {
    write('t/y.md', 'changed');
    expect(await read()).toBe('another');
    // Told of the file the link leads to, by its own path
    files.changed(fs.realpathSync.native(at('t/y.md')));
    expect(await read()).toBe('changed');
  } finally {
    drive.mockRestore();
  }
  // One that couldn't be read, as while another program holds it, may be now
  files.changed(at('t/s.md'));
  const open = spyOn(fs.promises, 'open').mockImplementationOnce(() => Promise.reject(new Error('busy')));
  try {
    expect(await read()).toBe('');
    expect(await read()).toBe('changed');
  } finally {
    open.mockRestore();
  }
});

test('gives no text from before a change it saw, when told of another file or overtaken by another look', async () => {
  const names = [at('r/a.md'), at('r/b.md')];
  const read = (files: SectionFiles, isStale = () => false) => files.read(disk => names.map(name => {
    disk.identity(name);
    return new TextDecoder().decode(disk.readFile(name) ?? new Uint8Array());
  }).join(), isStale);
  /** Holds what the next look at `name` found, until it's let go */
  const { stat } = fs.promises, spy = spyOn(fs.promises, 'stat');
  const held = new Map<string, Promise<void>>();
  spy.mockImplementation((async (path: string) => {
    const wait = held.get(path);
    held.delete(path);
    try { return await stat(path); } finally { await wait; }
  }) as never);
  const hold = (name: string) => {
    const { promise, resolve: letGo } = Promise.withResolvers<void>();
    held.set(name, promise);
    return letGo;
  };
  try {
    write('r/a.md', 'one');
    write('r/b.md', 'two');
    const files = new SectionFiles();
    expect(await read(files)).toBe('one,two');
    write('r/a.md', 'three');
    const letGo = hold(names[0]), reading = read(files);
    await Bun.sleep(5);
    files.changed(names[1]);
    letGo();
    expect(await reading).toBe('three,two');

    // A look that found no file ends after a later one found it
    unlinkSync(names[0]);
    let isStale = false;
    const letFirst = hold(names[0]), first = read(files, () => isStale);
    await Bun.sleep(5);
    isStale = true;
    write('r/a.md', 'back');
    const letSecond = hold(names[1]), second = read(files);
    await Bun.sleep(5);
    letFirst();
    expect(await first).toBeUndefined();
    letSecond();
    expect(await second).toBe('back,two');
  } finally {
    spy.mockRestore();
  }
});

test('looks at no file the paper may not show, and reads none that leads elsewhere', async () => {
  write('outside.md', 'Outside');
  write('q/secret.txt', 'Secret');
  symlinkSync(at('q/secret.txt'), at('q/notes.md'));
  const text = '{{< include ../outside.md >}}\n\n{{< include notes.md >}}\n';
  write('q/book.md', text);
  const spies = [spyOn(fs.promises, 'stat'), spyOn(fs.promises, 'open')];
  try {
    const project = projectFiles(() => [], '');
    const paper = await new SectionFiles().read(disk => preprocessEmbeds(text, { project, resolveRelative: (from, to) => resolve(dirname(from), to), ...disk }, at('q/book.md'), { markdownOnly: true }), () => false);
    expect(paper).toContain('it is outside the project');
    expect(paper).toContain('it links to a file that isn’t .md');
    expect(spies.map(spy => spy.mock.calls.map(([path]) => path))).toEqual([expect.arrayContaining([at('q/book.md'), at('q/notes.md')]), []]);
    expect(spies[0].mock.calls).toHaveLength(2);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test('reads no more of a paper’s files than it may, and asks the disk for three things at a time', async () => {
  const names = Array.from({ length: 8 }, (_, k) => at('big' + k + '.md'));
  for (const name of names) { writeFileSync(name, ''); truncateSync(name, 40 * 1_048_576); }
  const { open, stat } = fs.promises;
  let busy = 0, most = 0;
  const counted = (call: Function) => (async (...args: unknown[]) => {
    most = Math.max(most, ++busy);
    try { return await call.apply(fs.promises, args); } finally { busy--; }
  }) as never;
  const spies = [spyOn(fs.promises, 'open').mockImplementation(counted(open)), spyOn(fs.promises, 'stat').mockImplementation(counted(stat))];
  try {
    const read = await new SectionFiles().read(disk => {
      // As a paper's sections share a limit (see resolveEmbed)
      let left = 2 * MAX_EMBED_FILE_BYTES;
      return names.map(name => {
        if (!disk.identity(name)) return 'unknown';
        try {
          const data = disk.readFile(name, Math.min(MAX_EMBED_FILE_BYTES, left));
          left -= data?.length ?? 0;
          return data ? 'read' : 'not read';
        } catch (error) {
          return (error as NodeJS.ErrnoException).code;
        }
      });
    }, () => false);
    expect(read).toEqual([...Array(3).fill('read'), ...Array(5).fill('EFBIG')]);
    expect(spies[0]).toHaveBeenCalledTimes(3);
    expect(most).toBe(3);
  } finally {
    for (const spy of spies) spy.mockRestore();
    for (const name of names) unlinkSync(name);
  }
});

test('stops once the paper it is for has changed', async () => {
  write('s.md', 'S');
  let stale = false, runs = 0;
  const reading = new SectionFiles().read(disk => { runs++; return disk.identity(at('s.md')); }, () => stale);
  expect(runs).toBe(0);
  stale = true;
  expect(await reading).toBeUndefined();
  expect(runs).toBe(0);
});
