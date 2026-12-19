/**
 * Timing for the tests that check that work takes linear time. A test
 * compares the fastest of several runs, as one run alone can take a pause
 * for garbage collection, which in a large test file, or on a slower CI
 * runner, can decide the test by chance.
 */

/**
 * Work that takes under a millisecond runs again until its runs together take
 * this long, up to MOST_RUNS. Three runs of work that takes a hundredth of a
 * millisecond can all be slowed by one pause on a busy runner, which made
 * one sixteenfold growth over 64 where it was about 12
 */
const ENOUGH_MS = 5;
const MOST_RUNS = 100;

/** The fastest of `samples` runs of `work`, or more where they're quick (see
 *  ENOUGH_MS), in milliseconds */
export function fastestRun(work: () => unknown, samples = 3): number {
  let fastest = Infinity, total = 0;
  for (let k = 0; k < samples || total < ENOUGH_MS && k < MOST_RUNS; k++) {
    const start = performance.now();
    work();
    const took = performance.now() - start;
    fastest = Math.min(fastest, took);
    total += took;
  }
  return fastest;
}

/** As fastestRun, for `work` that is async */
export async function fastestRunAsync(work: () => Promise<unknown>, samples = 3): Promise<number> {
  let fastest = Infinity, total = 0;
  for (let k = 0; k < samples || total < ENOUGH_MS && k < MOST_RUNS; k++) {
    const start = performance.now();
    await work();
    const took = performance.now() - start;
    fastest = Math.min(fastest, took);
    total += took;
  }
  return fastest;
}

/**
 * How many times as long `time` takes on sixteen times `size` as on `size`,
 * where `time` gives how long some work takes on an input of a size, as the
 * fastest of a few runs. Work that takes linear time takes about 16 times as
 * long, or less where a fixed cost counts at the smaller size, and work that
 * takes time in the square of the size about 256 times. Tests want under
 * GROWTH_LIMIT, four times the linear ratio and a fourth of the quadratic
 * one. That leaves a busy machine's slower larger runs room the earlier
 * tests didn't, which timed four times the size and wanted under 8, the
 * geometric middle of 4 and 16, or twice the size and wanted under 3. The
 * first call warms up
 */
export function growthOverSixteenfold(time: (size: number) => number, size: number): number {
  time(size);
  const small = time(size);
  return logGrowth(time(16 * size) / small);
}

/** As growthOverSixteenfold, for `time` that is async */
export async function growthOverSixteenfoldAsync(time: (size: number) => Promise<number>, size: number): Promise<number> {
  await time(size);
  const small = await time(size);
  return logGrowth(await time(16 * size) / small);
}

/** The limit on growthOverSixteenfold of work that takes linear time */
export const GROWTH_LIMIT = 64;

function logGrowth(growth: number): number {
  if (process.env.LOG_TIMING_GROWTH) console.error('growth over sixteenfold: ' + growth.toFixed(1));
  return growth;
}
