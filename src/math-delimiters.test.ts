import { describe, expect, test } from 'bun:test';
import { computeDollarMathRegions, DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt } from './math-delimiters';
import { fastestRun } from './test-timing';

describe('dollar math in a long run of dollars', () => {
  // Each match in the run, four dollars long, counted the dollars to the
  // run's end, at its opening and at its close, which went quadratic
  test('finds the equations of a long run, as export reads them, in linear time', () => {
    const run = '$'.repeat(200000);
    let regions: ReturnType<typeof computeDollarMathRegions> = [];
    expect(fastestRun(() => { regions = computeDollarMathRegions(run, undefined, DOCX_DOLLAR_MATH_OPTIONS); }, 1)).toBeLessThan(1000);
    expect(regions.length).toBe(50000);
    expect(regions[1]).toEqual({ start: 4, end: 8 });
  }, 60000);

  test('reads each dollar of many runs of three, as the preview does, in linear time', () => {
    // A run's last two open a display equation, whose close, a run of two
    // exactly, none of the runs is, so each search went to the text's end:
    // 160 KB took 8 s in the preview
    const text = ('$'.repeat(3) + ' ').repeat(50000);
    expect(fastestRun(() => { for (let at = 0; at < text.length; at++) findDollarMathAt(text, at); }, 1)).toBeLessThan(1000);
    expect(findDollarMathAt(text, 1)).toBeUndefined();
    const closed = text + '$'.repeat(2);
    expect(findDollarMathAt(closed, 1)).toMatchObject({ kind: 'math', start: 1, end: closed.length });
    expect(findDollarMathAt(closed, 5)).toMatchObject({ kind: 'math', start: 5, end: closed.length });
  }, 60000);

  test('reads each dollar of a long run in linear time', () => {
    const run = '$'.repeat(100000);
    expect(fastestRun(() => { for (let at = 0; at < run.length; at++) findDollarMathAt(run, at); }, 1)).toBeLessThan(1000);
    expect(findDollarMathAt(run, 0)).toBeUndefined();
    const d = (n: number) => '$'.repeat(n);
    expect(findDollarMathAt(d(3) + 'x' + d(2), 0, DOCX_DOLLAR_MATH_OPTIONS)).toMatchObject({ kind: 'math', start: 0, contentStart: 2, contentEnd: 4, end: 6 });
    expect(findDollarMathAt(d(2) + 'x' + d(3), 0, DOCX_DOLLAR_MATH_OPTIONS)).toMatchObject({ kind: 'math', contentEnd: 3 });
    expect(findDollarMathAt(d(2) + 'x' + d(3), 0)).toBeUndefined();
  });
});
