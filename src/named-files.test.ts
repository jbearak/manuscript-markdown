import { describe, expect, it } from 'bun:test';
import { NamedFiles } from './named-files';

// What renders a preview again is tested on the extension itself, in
// preview-reloads.isolated.ts
describe('the files documents name', () => {
  it('are each forgotten once changed, by every path of its name', () => {
    const files = new NamedFiles();
    for (const path of ['/p/r/a.csv', '/p/q/A.csv', '/p/b.csv']) files.add(path, '/p/paper.md');
    const forgotten: string[] = [];
    expect(files.changed('/p/r/other.csv', false, path => forgotten.push(path))).toBe(false);
    expect(files.changed('/p/r/a.csv', false, path => forgotten.push(path))).toBe(true);
    expect(forgotten).toEqual(['/p/r/a.csv', '/p/q/A.csv']);
    expect(files.changed('/p/r/a.csv')).toBe(false);
    files.add('/p/r/a.csv', '/p/paper.md');
    expect(files.changed('/p/r/a.csv')).toBe(true);
  });

  it('may be any, once there are too many to keep', () => {
    const files = new NamedFiles(2);
    files.add('/p/a.csv', '/p/paper.md');
    files.add('/p/b.csv', '/p/paper.md');
    expect(files.changed('/p/never.csv')).toBe(false);
    files.add('/p/c.csv', '/p/paper.md');
    expect(files.changed('/p/never.csv')).toBe(true);
  });

  it('are none on another machine, which looking at one would connect to', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const files = new NamedFiles();
      files.add('\\\\host\\share\\a.csv', 'C:\\p\\paper.md');
      expect(files.changed('\\\\host\\share\\a.csv')).toBe(false);
      files.add('C:\\p\\a.csv', 'C:\\p\\paper.md');
      expect(files.changed('C:\\p\\a.csv')).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
