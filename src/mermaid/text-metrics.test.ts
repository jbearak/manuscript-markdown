import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { textWidth, wrapText } from './text-metrics';

/** wrapText as it was, each line measured whole for each word, so the
 *  line grown a word at a time is checked against it */
function wrapWhole(text: string, size: number, maxWidth: number, bold: boolean): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const words = line.split(/ +/).filter(w => w !== '');
    if (words.length === 0) { out.push(''); continue; }
    let current: string | undefined;
    for (const word of words) {
      const next = current === undefined ? word : current + ' ' + word;
      if (current === undefined || textWidth(next, size, bold) <= maxWidth) current = next;
      else { out.push(current); current = word; }
    }
    out.push(current!);
  }
  return out;
}

describe('wrapText', () => {
  it('breaks lines where measuring each line whole would', () => {
    const word = fc.constantFrom('a', 'Wide', 'iii', 'MMM', 'é', '́', '中文', '😀', 'x.y', ' ', '  ', '\n', 'résumé');
    fc.assert(fc.property(fc.array(word, { maxLength: 40 }), fc.integer({ min: 1, max: 300 }), fc.constantFrom(9, 12.5, 14), fc.boolean(), (parts, maxWidth, size, bold) => {
      const text = parts.join('');
      expect(wrapText(text, size, maxWidth, bold)).toEqual(wrapWhole(text, size, maxWidth, bold));
    }), { numRuns: 3000 });
  });

  it('wraps a long line in linear time', () => {
    const time = (n: number) => {
      const text = 'a '.repeat(n);
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const t = performance.now();
        wrapText(text, 12, 1e9);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    time(1000);
    const small = time(5000), large = time(20_000);
    expect(large).toBeLessThan(8 * small + 10);
  }, 30000);
});
