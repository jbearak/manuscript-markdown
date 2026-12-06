// What charts with a numeric axis share: where its ticks go and how a value
// maps onto it. Ticks fall at "nice" values, as d3's scale.ticks() puts
// them (and so as Mermaid's charts do): a step of 1, 2 or 5 times a power
// of ten, about `count` of them across the range, each inside it. A tick
// is computed as a whole number of steps divided or multiplied out, never
// summed, so 0.1 steps give 0.3, not 0.30000000000000004.

const E10 = Math.sqrt(50), E5 = Math.sqrt(10), E2 = Math.sqrt(2);

/** The first and last tick as whole numbers of steps, and the step: a
 *  negative step -k means 1/k, so a fraction of a power of ten is exact */
function tickSpec(start: number, stop: number, count: number): [number, number, number] {
  const step = (stop - start) / Math.max(0, count);
  const power = Math.floor(Math.log10(step));
  const error = step / Math.pow(10, power);
  const factor = error >= E10 ? 10 : error >= E5 ? 5 : error >= E2 ? 2 : 1;
  let i1: number, i2: number, inc: number;
  if (power < 0) {
    inc = Math.pow(10, -power) / factor;
    i1 = Math.round(start * inc);
    i2 = Math.round(stop * inc);
    if (i1 / inc < start) ++i1;
    if (i2 / inc > stop) --i2;
    inc = -inc;
  } else {
    inc = Math.pow(10, power) * factor;
    i1 = Math.round(start / inc);
    i2 = Math.round(stop / inc);
    if (i1 * inc < start) ++i1;
    if (i2 * inc > stop) --i2;
  }
  if (i2 < i1 && 0.5 <= count && count < 2) return tickSpec(start, stop, count * 2);
  return [i1, i2, inc];
}

/** The nice values from `start` to `stop` (either way round, ticks then
 *  running the same way), about `count` of them; the one value where the
 *  two are equal, none where the range isn't a finite one */
export function niceTicks(start: number, stop: number, count = 10): number[] {
  if (!(count > 0) || !Number.isFinite(start) || !Number.isFinite(stop)) return [];
  if (start === stop) return [start];
  const reverse = stop < start;
  const [lo, hi] = reverse ? [stop, start] : [start, stop];
  if (!Number.isFinite(hi - lo)) return [];
  const [i1, i2, inc] = tickSpec(lo, hi, count);
  if (!(i2 >= i1) || i2 - i1 > 10 * count + 10) return [];
  const n = i2 - i1 + 1;
  const at = (k: number) => inc < 0 ? k / -inc : k * inc;
  return Array.from({ length: n }, (_, i) => at(reverse ? i2 - i : i1 + i));
}

/** The map from domain [d0, d1] onto range [r0, r1], linear; a domain of
 *  one value maps to the range's middle */
export function linearScale(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  // Halved, so a domain as wide as numbers reach doesn't overflow
  const span = d1 / 2 - d0 / 2;
  if (span === 0 || !Number.isFinite(span)) return () => (r0 + r1) / 2;
  return v => r0 + (v / 2 - d0 / 2) / span * (r1 - r0);
}
