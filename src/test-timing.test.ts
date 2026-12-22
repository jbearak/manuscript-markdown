import { describe, expect, it } from 'bun:test';
import { fastestRun, growthOverSixteenfold, growthOverSixteenfoldAsync, GROWTH_LIMIT } from './test-timing';

describe('growthOverSixteenfold', () => {
  it('finds work that takes time in the square of its size', () => {
    let calls = 0;
    expect(growthOverSixteenfold(n => { calls++; return n * n; }, 100)).toBeGreaterThan(GROWTH_LIMIT);
    // It tried every round, at both sizes, after the warm-up
    expect(calls).toBe(7);
  });

  // At a size that takes about a millisecond, so a pause in its first run
  // can't slow it the 4 times that would pass it
  it('finds work that took time in the square of its size by its real times', () => {
    const quadratic = (n: number) => fastestRun(() => { let s = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) s += i ^ j; return s; });
    // Compiled first, as the smaller size's few runs before it is take up to
    // four times as long on CI, whose growth was then 55 and 63
    for (let k = 0; k < 50; k++) quadratic(1000);
    expect(growthOverSixteenfold(quadratic, 1000)).toBeGreaterThan(GROWTH_LIMIT);
  }, 60000);

  it('passes linear work where a pause slowed its first time at the larger size', () => {
    let large = 0;
    const time = (n: number) => n === 1600 && large++ === 0 ? 100 * n : n;
    expect(growthOverSixteenfold(time, 100)).toBe(16);
  });

  it('passes linear work where a pause slowed it, as async', async () => {
    let large = 0;
    const time = async (n: number) => n === 1600 && large++ === 0 ? 100 * n : n;
    expect(await growthOverSixteenfoldAsync(time, 100)).toBe(16);
  });

  it('keeps each size\'s fastest time over the rounds', () => {
    // The small size's one fast time stays, so a pause at the larger size
    // in a later round can't pass work that grew too much
    const times = [10, 10, 2000, 20, 3000, 20, 4000];
    let k = 0;
    expect(growthOverSixteenfold(() => times[k++], 1)).toBe(200);
  });
});
