import { afterAll, afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test';
// Not the default export, whose spies a named import never calls
import * as fs from 'fs';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { createEmbedFileCache } from '../embed-file-cache';
import { MAX_EMBED_FILE_BYTES, preprocessEmbeds } from '../embed-preprocess';
import { projectFiles } from '../project-files';
import { SectionFiles } from './section-files';

const dir = mkdtempSync(join(tmpdir(), 'section-files-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const at = (name: string) => join(dir, name);
const write = (name: string, text: string) => { mkdirSync(dirname(at(name)), { recursive: true }); writeFileSync(at(name), text); };

// Ten seconds on, by when a file's time shows any change after a look at it
const { now } = Date;
let clock: Mock<typeof Date.now>;
beforeEach(() => { clock = spyOn(Date, 'now').mockImplementation(() => now() + 10_000); });
afterEach(() => { clock.mockRestore(); });

/** The paper `text` at `name` as the language server puts it together, and
 *  how many times it did, and as it's put together with blocking reads */
async function assembled(files: SectionFiles, name: string, text: string) {
  const project = projectFiles(() => [], '');
  let runs = 0;
  const paper = await files.read(disk => {
    runs++;
    return preprocessEmbeds(text, { project, resolveRelative: (from, to) => resolve(dirname(from), to), ...disk }, at(name), { markdownOnly: true });
  }, () => true, () => false);
  expect(paper).toBe(preprocessEmbeds(text, createEmbedFileCache({ project }).resolver, at(name), { markdownOnly: true }));
  return { paper, runs };
}

test('puts a paper together as blocking reads do, with one run to say what it has where nothing changed', async () => {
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
  expect(runs).toBe(2);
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
  // By another folder, where the file and its times are the same
  mkdirSync(at('t/v1'));
  write('t/v1/s.md', 'in a folder');
  symlinkSync('v1', at('t/v'));
  const linked = new SectionFiles();
  const target = () => linked.read(disk => disk.identity(at('t/v/s.md')), () => true, () => false);
  expect(await target()).toBe(fs.realpathSync.native(at('t/v1/s.md')));
  renameSync(at('t/v1'), at('t/v2'));
  unlinkSync(at('t/v'));
  symlinkSync('v2', at('t/v'));
  expect(await target()).toBe(fs.realpathSync.native(at('t/v2/s.md')));
  // On a drive that shows no change in the time
  const { stat } = fs.promises;
  const same = await stat(at('t/s.md'));
  const drive = spyOn(fs.promises, 'stat').mockImplementation((async (path: string) => path === at('t/s.md') ? same : stat(path)) as never);
  const read = () => files.read(disk => {
    disk.identity(at('t/s.md'));
    return new TextDecoder().decode(disk.readFile(at('t/s.md')) ?? new Uint8Array());
  }, () => true, () => false);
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

test('reads a section that had just changed again, as its time may not show the next change', async () => {
  clock.mockRestore();
  const files = new SectionFiles();
  const path = at('ticks.md');
  const { stat } = fs.promises;
  // A drive that keeps times to a second, and two changes within one
  const second = Math.floor(now() / 1000) * 1000;
  const drive = spyOn(fs.promises, 'stat').mockImplementation((async (file: string) => Object.assign(await stat(file), { mtimeMs: second, ctimeMs: second })) as never);
  const opened = spyOn(fs.promises, 'open');
  const read = () => files.read(disk => {
    disk.identity(path);
    return new TextDecoder().decode(disk.readFile(path) ?? new Uint8Array());
  }, () => true, () => false);
  try {
    write('ticks.md', 'old');
    expect(await read()).toBe('old');
    write('ticks.md', 'new');
    expect(await read()).toBe('new');
    // Once more when its time is well past, and then no more
    clock = spyOn(Date, 'now').mockImplementation(() => now() + 10_000);
    for (const reads of [3, 3]) {
      expect(await read()).toBe('new');
      expect(opened).toHaveBeenCalledTimes(reads);
    }
  } finally {
    drive.mockRestore();
    opened.mockRestore();
  }
});

test('looks at a section once, whatever other files change meanwhile, and again where it did', async () => {
  const files = new SectionFiles();
  write('r/s.md', 'one');
  symlinkSync('s.md', at('r/link.md'));
  const { stat } = fs.promises;
  let meanwhile: () => void;
  const looks = spyOn(fs.promises, 'stat').mockImplementation((async (path: string) => {
    const found = await stat(path);
    meanwhile();
    return found;
  }) as never);
  const read = () => files.read(disk => {
    disk.identity(at('r/link.md'));
    return new TextDecoder().decode(disk.readFile(at('r/link.md')) ?? new Uint8Array());
  }, () => true, () => false);
  try {
    meanwhile = () => files.changed(at('r/letter.md'));
    expect(await read()).toBe('one');
    expect(looks).toHaveBeenCalledTimes(1);
    // Told of the file the link leads to
    meanwhile = () => {
      meanwhile = () => {};
      write('r/s.md', 'two');
      files.changed(fs.realpathSync.native(at('r/s.md')));
    };
    expect(await read()).toBe('two');
    expect(looks).toHaveBeenCalledTimes(3);
    // One that's made as it's found missing
    unlinkSync(at('r/link.md'));
    looks.mockImplementationOnce((async (path: string) => {
      const missing = stat(path);
      await missing.catch(() => {});
      write('r/link.md', 'three');
      files.changed(path);
      return missing;
    }) as never);
    expect(await read()).toBe('three');
  } finally {
    looks.mockRestore();
  }
});

test('looks no more at a section taken out of the paper, or out of another section, whose drive may be gone', async () => {
  write('g/drive/s.md', 'S\n');
  write('g/a.md', 'A\n\n{{< include drive/s.md >}}\n');
  write('g/b.md', 'B\n');
  const files = new SectionFiles(), [a, b] = ['{{< include a.md >}}\n', '{{< include b.md >}}\n'];
  const { stat } = fs.promises;
  for (const [text, without] of [[a, () => { write('g/a.md', 'A alone\n'); files.changed(at('g/a.md')); return a; }], ['{{< include drive/s.md >}}\n', () => b]] as const) {
    expect((await assembled(files, 'g/book.md', text)).paper).toContain('S');
    const gone = spyOn(fs.promises, 'stat').mockImplementation(((path: string) => path.includes('drive') ? new Promise(() => {}) : stat(path)) as never);
    try {
      expect((await assembled(files, 'g/book.md', without())).paper).not.toContain('S');
    } finally {
      gone.mockRestore();
    }
  }
});

test('gives the answers of two reads in the order they were asked for', async () => {
  const files = new SectionFiles();
  const path = at('slow.md');
  const { stat } = fs.promises;
  let found = () => {};
  const waiting = new Promise<void>(resolve => { found = resolve; });
  // Missing as the first looks, which hears of it late
  const slow = spyOn(fs.promises, 'stat').mockImplementationOnce((async (file: string) => {
    const missing = stat(file);
    await missing.catch(() => {});
    await waiting;
    return missing;
  }) as never);
  const answers: (string | undefined)[] = [];
  const read = async () => { answers.push(await files.read(disk => disk.identity(path) ? 'there' : 'missing', () => true, () => false)); };
  try {
    const reads = [read()];
    await Bun.sleep(5);
    write('slow.md', 'S');
    reads.push(read());
    await Bun.sleep(20);
    found();
    await Promise.all(reads);
    expect(answers).toEqual(['missing', 'there']);
  } finally {
    slow.mockRestore();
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
    const paper = await new SectionFiles().read(disk => preprocessEmbeds(text, { project, resolveRelative: (from, to) => resolve(dirname(from), to), ...disk }, at('q/book.md'), { markdownOnly: true }), () => true, () => false);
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
    }, () => true, () => false);
    expect(read).toEqual([...Array(3).fill('read'), ...Array(5).fill('EFBIG')]);
    expect(spies[0]).toHaveBeenCalledTimes(3);
    expect(most).toBe(3);
  } finally {
    for (const spy of spies) spy.mockRestore();
    for (const name of names) unlinkSync(name);
  }
});

test('stops once the paper it is for has changed', async () => {
  // At the looks it's at, as the next check has its own
  const names = Array.from({ length: 20 }, (_, k) => at('many/' + k + '.md'));
  names.forEach((_, k) => write('many/' + k + '.md', 'S'));
  const files = new SectionFiles();
  const all = (disk: { identity(path: string): string | undefined }) => names.map(disk.identity);
  await files.read(all, () => true, () => false);
  let changed = false;
  const { stat } = fs.promises;
  const looks = spyOn(fs.promises, 'stat').mockImplementation((async (path: string) => { changed = true; return stat(path); }) as never);
  try {
    expect(await files.read(all, () => true, () => changed)).toBeUndefined();
    expect(looks.mock.calls.length).toBeLessThanOrEqual(3);
  } finally {
    looks.mockRestore();
  }
  write('s.md', 'S');
  let stale = false, runs = 0;
  const reading = new SectionFiles().read(disk => { runs++; return disk.identity(at('s.md')); }, () => true, () => stale);
  expect(runs).toBe(0);
  stale = true;
  expect(await reading).toBeUndefined();
  expect(runs).toBe(0);
});
