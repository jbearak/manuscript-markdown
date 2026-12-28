import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { matchLines, mergeLines, theirLines, theirWords } from './merge-lines';

const line = fc.constantFrom('', '', 'a', 'b', ...Array.from({ length: 20 }, (_, i) => 'line ' + i));
const lines = fc.array(line, { maxLength: 20 });
/** A text and two that come from it, each with some lines taken out and others put in */
const edits = fc.array(fc.record({ at: fc.nat(20), out: fc.nat(2), in: fc.array(line, { maxLength: 2 }) }), { maxLength: 3 });
const three = fc.record({ origin: lines, first: edits, second: edits }).map(({ origin, first, second }) => {
  const [mine, theirs] = [first, second].map(list => list.reduce((text, edit) => text.toSpliced(edit.at, edit.out, ...edit.in), origin));
  return { origin, mine, theirs };
});

describe('merging lines', () => {
  test('matches lines that are the same, in order', () => {
    fc.assert(fc.property(three, ({ mine, theirs }) => {
      const pairs = [...matchLines(mine, theirs)].map((to, at) => [at, to]).filter(([, to]) => to >= 0);
      for (const [k, [at, to]] of pairs.entries()) expect(mine[at] === theirs[to] && (!k || to > pairs[k - 1][1])).toBe(true);
    }));
  });

  test('gives either version where the other changed nothing, and the same whichever is mine', () => {
    fc.assert(fc.property(three, ({ origin, mine, theirs }) => {
      expect(mergeLines(origin, mine, origin)).toEqual(mine);
      expect(mergeLines(origin, origin, theirs)).toEqual(theirs);
      expect(mergeLines(origin, mine, mine)).toEqual(mine);
      expect(mergeLines(origin, mine, theirs)).toEqual(mergeLines(origin, theirs, mine));
      for (const clash of [theirLines, theirWords]) expect(mergeLines(origin, mine, theirs, clash)).toBeDefined();
    }));
  });

  test('puts both versions\' changes in, and refuses lines both changed', () => {
    const origin = ['One.', '', 'Two.', '', 'Three.'];
    expect(mergeLines(origin, ['One!', '', 'Two.', '', 'Three.'], ['One.', '', 'Two.', '', 'New.', '', 'Three.'])).toEqual(['One!', '', 'Two.', '', 'New.', '', 'Three.']);
    expect(mergeLines(origin, ['One!', '', 'Two.', '', 'Three.'], ['One?', '', 'Two.', '', 'Three.'])).toBeUndefined();
  });

  test('sets aside what both added alike beside what one changed', () => {
    const origin = ['One.'], first = ['New.', '', 'One.', '', 'Two.'];
    expect(mergeLines(origin, first, ['New.', '', 'One!', '', 'Two.'])).toEqual(['New.', '', 'One!', '', 'Two.']);
    expect(mergeLines(origin, ['New.', '', 'One!', '', 'Two.'], first)).toEqual(['New.', '', 'One!', '', 'Two.']);
    expect(mergeLines(origin, ['New.', '', 'One!', '', 'Two.'], ['New.', '', 'One?', '', 'Two.'])).toBeUndefined();
  });

  test.each([
    ['how mine lays out what didn\'t change', '| a | b |', '|a|b|', '| c | b |', '| c |b|'],
    ['what mine has around a changed word', 'title: Old bees', "title: 'Old bees'", 'title: New bees', "title: 'New bees'"],
    ['what theirs adds beside a word of mine', 'See x.', 'See y.', 'See x, now.', 'See y, now.'],
  ])('keeps %s', (_what, origin, mine, theirs, merged) => {
    expect(mergeLines([origin], [mine], [theirs], theirWords)).toEqual([merged]);
  });

  test('takes time that grows with the text, however much changed', () => {
    const text = (n: number, k: number) => Array.from({ length: n }, (_, i) => i % 2 ? '' : 'line ' + (i % k ? i : -i));
    let reads = 0;
    const counted = (list: string[]) => new Proxy(list, { get: (target, key) => { if (typeof key === 'string' && /^\d/.test(key)) reads++; return Reflect.get(target, key); } });
    const readsFor = (n: number) => { reads = 0; matchLines(counted(text(n, 3)), counted(text(n, 5))); return reads; };
    expect(readsFor(16_000) / readsFor(1_000)).toBeLessThan(32);
  });
});
