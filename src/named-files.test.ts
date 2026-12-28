import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { NamedFiles } from './named-files';

// What renders a preview again is tested on the extension itself, in
// preview-reloads.isolated.ts
describe('the files documents name', () => {
  it('are each like a change to one of its name, or with byPath to itself or a folder it is in', () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'named-files-')));
    const [one, other, within] = [join(folder, 'r', 'a.csv'), join(folder, 'q', 'A.csv'), join(folder, 'b.csv', 'a.json')];
    try {
      const files = new NamedFiles();
      for (const path of [one, other, within]) {
        mkdirSync(dirname(path));
        files.add(path, join(folder, 'paper.md'));
      }
      expect(files.like(join(folder, 'r', 'c.csv'))).toEqual([]);
      // Each time, as nothing says that a render named them again
      for (let n = 0; n < 2; n++) expect(files.like(one)).toEqual([one, other]);
      expect(files.like(one, true)).toEqual([one]);
      for (const byPath of [false, true]) expect(files.like(join(folder, 'b.csv'), byPath)).toEqual([within]);
      expect(files.like(join(folder, 'b.cs'), true)).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('may be more than are kept, so a change to any counts', () => {
    const files = new NamedFiles(2);
    files.add('/p/a.csv', '/p/paper.md');
    files.add('/p/b.csv', '/p/paper.md');
    files.add('/p/b.csv', '/p/paper.md');
    expect(files.full).toBe(false);
    files.add('/p/c.csv', '/p/paper.md');
    expect(files.full).toBe(true);
  });

  it('are none on another machine, which looking at one would connect to', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const files = new NamedFiles();
      files.add('\\\\host\\share\\a.csv', 'C:\\p\\paper.md');
      expect(files.like('\\\\host\\share\\a.csv')).toEqual([]);
      files.add('C:\\p\\a.csv', 'C:\\p\\paper.md');
      expect(files.like('C:\\p\\a.csv')).toEqual(['C:\\p\\a.csv']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
