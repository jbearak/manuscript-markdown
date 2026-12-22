import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { shares, SPLIT, testFiles, units } from '../scripts/test-shard';

describe('the shares CI runs the tests in', () => {
  test('hold every test file, and each part of a split one, once', () => {
    const files = testFiles();
    expect(files).toContain('test/test-shard.test.ts');
    const all = units(files);
    expect(new Set(all.map(unit => unit.file))).toEqual(new Set(files));
    const key = (unit: { file: string; pattern?: string }) => unit.file + ' ' + unit.pattern;
    for (const count of [1, 3, 10]) {
      expect(shares(all, count).flat().map(key).sort()).toEqual(all.map(key).sort());
    }
  });

  test.each(Object.keys(SPLIT))('run each test of %s in one part', file => {
    const patterns = units([file]).map(unit => new RegExp(unit.pattern!));
    const names = SPLIT[file].flatMap(part => part.describes ?? []);
    const source = readFileSync(file, 'utf8');
    for (const name of [...names, 'a describe block no part names', 'a']) {
      expect(patterns.filter(pattern => pattern.test(name + ' a test'))).toHaveLength(1);
    }
    // Bun fails a part none of whose blocks are there; this finds one of several renamed
    for (const name of names) expect(source).toContain(name.replaceAll("'", source.includes(name) ? "'" : "\\'"));
    expect(SPLIT[file].filter(part => !part.describes)).toHaveLength(1);
  });

  test('take about as long as each other', () => {
    const seconds = shares(units(testFiles()), 10).map(share => share.reduce((sum, unit) => sum + unit.seconds, 0));
    expect(Math.max(...seconds)).toBeLessThan(1.2 * Math.min(...seconds));
  });
});
