import { describe, expect, test } from 'bun:test';
import { commentNumbers } from './comment-numbers';

const of = (keys: string, stored: string) => commentNumbers([...keys], [...stored]).map(found => found ? (found.isMoved ? '~' : '') + found.number : '-').join(' ');

describe('commentNumbers', () => {
  test.each([
    ['as they were', 'abc', 'abc', '0 1 2'],
    ['with one deleted', 'ac', 'abc', '0 2'],
    ['with one moved up', 'cab', 'abc', '~2 0 1'],
    ['with one moved down', 'bca', 'abc', '1 2 ~0'],
    ['with a copy of one', 'abca', 'abc', '0 1 2 ~0'],
    ['with the text of one changed', 'axc', 'abc', '0 1 2'],
    ['with the text of one changed to that of others', 'ttt', 'att', '0 1 2'],
    ['with a new one', 'abxc', 'abc', '0 1 - 2'],
    ['with a stretch copied down over ones with the same text', 'atmat', 'atmt', '0 1 2 ~0 3'],
    ['with one of the same deleted', 'atbt', 'atbtt', '0 1 2 3'],
    ['with ones between two of the same', 'xtaytbz', 'xtatbz', '0 1 2 - 3 4 5'],
    ['with all of them pasted again', 'atbtctatbtct', 'atbtct', '0 1 2 3 4 5 ~0 ~1 ~2 ~3 ~4 ~5'],
    ['with none left', '', 'abc', ''],
  ])('finds each %s', (_what, keys, stored, expected) => {
    expect(of(keys, stored)).toBe(expected);
  });

  test('takes time linear in them, whatever their order', () => {
    const n = 60_000, numbers = Array.from({ length: n }, (_, k) => String(k));
    const start = performance.now();
    for (const [keys, stored] of [
      [[...numbers].reverse(), numbers], [numbers.map(k => +k % 2 ? 'a' : k), numbers.map(k => +k % 3 ? 'a' : k)], [Array(n).fill('a'), Array(n / 2).fill('a')],
      [numbers.flatMap(k => [k, 'a']), numbers.flatMap(k => ['a', k])], [numbers.map(k => 'a' + +k % 300), numbers.map(k => 'a' + +k % 299)],
      // The only ones of each stretch in the next
      [[...numbers, ...[...numbers].reverse()], [...[...numbers].reverse(), ...numbers]],
    ]) commentNumbers(keys, stored);
    expect(performance.now() - start).toBeLessThan(3_000);
  }, 30_000);
});
