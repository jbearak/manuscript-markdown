import { describe, expect, it } from 'bun:test';
import { readImageDimensions } from './image-utils';
import { fastestRun } from './test-timing';

const enc = (s: string) => new TextEncoder().encode(s);

describe('readImageDimensions', () => {
  it("reads an SVG's size from its root tag", () => {
    expect(readImageDimensions(enc('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"\n  width="200" height="100">'), 'svg')).toEqual({ width: 200, height: 100 });
    expect(readImageDimensions(enc('<svg viewBox="0 0 30 20"></svg>'), 'svg')).toEqual({ width: 30, height: 20 });
    expect(readImageDimensions(enc('<svg width="1" height="1"'), 'svg')).toBeNull();
  });

  // A regex that found the tag rescanned the text from each <svg with no >,
  // in quadratic time, as export read an SVG with no size given
  it('finds the root tag in linear time', () => {
    // 1 MB, which the regex took minutes on
    const svg = enc('<svg'.repeat(250000));
    expect(fastestRun(() => readImageDimensions(svg, 'svg'), 1)).toBeLessThan(1000);
  }, 60000);
});
