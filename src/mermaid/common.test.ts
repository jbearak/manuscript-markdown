import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { joinLines } from './common';
import { renderMermaid } from './index';

describe('joinLines', () => {
  it('makes each run of blanks holding a line break one space, as the pattern it replaces does', () => {
    const piece = fc.constantFrom('a', 'b c', ' ', '\t', '\n', '\r', ' ', ' ', 'x\ny');
    fc.assert(fc.property(fc.array(piece, { maxLength: 20 }), parts => {
      const text = parts.join('');
      expect(joinLines(text)).toBe(text.replace(/\s*\n\s*/g, ' '));
    }), { numRuns: 2000 });
  });

  it('reads a label with a long run of blanks in linear time, in each type that joins its lines', () => {
    const cases = [
      (sp: string) => 'pie\n"A' + sp + 'B": 1',
      (sp: string) => 'sankey-beta\nA' + sp + 'B,C,1',
      (sp: string) => 'xychart-beta\nx-axis ["A' + sp + 'B"]\nbar [1]',
    ];
    for (const make of cases) {
      // Each size once: renderMermaid keeps what it drew
      const time = (n: number) => { const t = performance.now(); renderMermaid(make(' '.repeat(n))); return performance.now() - t; };
      time(1000);
      // Within the 50,000 characters a diagram may have
      const small = time(8000), large = time(32_000);
      expect(large).toBeLessThan(8 * small + 20);
    }
  }, 30000);
});
