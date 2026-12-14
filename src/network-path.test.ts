import { describe, expect, test } from 'bun:test';
import { isForeignNetworkPath } from './network-path';

describe('isForeignNetworkPath', () => {
  const win = (target: string, doc?: string) => isForeignNetworkPath(target, doc, 'win32');

  test('a share other than the document\'s, in any spelling, is foreign', () => {
    expect(win('\\\\attacker\\share\\data.csv', 'C:\\docs\\paper.md')).toBe(true);
    expect(win('//attacker/share/data.csv', 'C:\\docs\\paper.md')).toBe(true);
    expect(win('\\\\?\\UNC\\attacker\\share\\data.csv', 'C:\\docs\\paper.md')).toBe(true);
    expect(win('\\\\.\\pipe\\x', 'C:\\docs\\paper.md')).toBe(true);
    expect(win('\\\\attacker\\share\\refs.bib', '\\\\server\\team\\paper.md')).toBe(true);
    expect(win('\\\\attacker\\share\\refs.bib', undefined)).toBe(true);
    // A document opened through the extended form is on its share only
    expect(win('\\\\?\\UNC\\attacker\\share\\x.csv', '\\\\?\\UNC\\server\\team\\paper.md')).toBe(true);
    expect(win('\\\\?\\GLOBALROOT\\Device\\x', '\\\\?\\UNC\\server\\team\\paper.md')).toBe(true);
  });

  test('the document\'s own share, a drive and a long drive path are not', () => {
    expect(win('\\\\Server\\Team\\data\\x.csv', '\\\\server\\team\\paper.md')).toBe(false);
    expect(win('\\\\server\\team\\x.csv', '\\\\server\\team')).toBe(false);
    expect(win('C:\\docs\\data.csv', '\\\\server\\team\\paper.md')).toBe(false);
    expect(win('\\\\?\\C:\\docs\\data.csv', 'C:\\docs\\paper.md')).toBe(false);
    expect(win('\\\\?\\UNC\\Server\\Team\\x.csv', '\\\\server\\team\\paper.md')).toBe(false);
    expect(win('//server/team/x.csv', '\\\\?\\UNC\\server\\team\\paper.md')).toBe(false);
  });

  test('no path is foreign off Windows', () => {
    expect(isForeignNetworkPath('//attacker/share/x.csv', '/home/u/paper.md', 'linux')).toBe(false);
  });
});
