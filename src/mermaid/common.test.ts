import { describe, expect, it } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import fc from 'fast-check';
import { blankDirectives, joinLines } from './common';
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
      // Vary trailing spaces so renderMermaid cannot reuse a drawing.
      let sample = 0;
      const time = (n: number) => fastestRun(() => renderMermaid(make(' '.repeat(n)) + ' '.repeat(sample++)));
      expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
    }
  }, 30000);
});

describe('blankDirectives', () => {
  it('blanks what the pattern it replaces matches, keeping its line breaks', () => {
    const piece = fc.constantFrom('%%{', '}%%', '%', '{', '}', 'a', ' ', '\n', 'init: {}');
    fc.assert(fc.property(fc.array(piece, { maxLength: 20 }), parts => {
      const text = parts.join('');
      expect(blankDirectives(text)).toBe(text.replace(/%%\{[\s\S]*?\}%%/g, d => d.replace(/[^\n]/g, '')));
    }), { numRuns: 3000 });
  });

  it('reads many unclosed directives in linear time, in each type that drops them so', () => {
    const cases = [
      (n: number) => 'quadrantChart\n' + '%%{\n'.repeat(n),
      (n: number) => 'timeline\n' + '%%{\n'.repeat(n),
      (n: number) => 'quadrantChart\n' + '%%{'.repeat(n),
      (n: number) => 'timeline\n' + '%%{'.repeat(n),
      // A comment, a %%{ with no }%% before a blank or the end after it
      (n: number) => 'pie\n' + '%%{\n'.repeat(n),
      (n: number) => 'pie\n' + '%%{a}%%x\n'.repeat(Math.floor(n / 3)),
    ];
    for (const make of cases) {
      // Vary trailing spaces so renderMermaid cannot reuse a drawing. Each
      // sample draws 8 times, as one drawing of the smaller text takes well
      // under a millisecond, where a slower runner's timer noise decided
      // the ratio. The larger text is near MAX_SOURCE_LENGTH, so no larger.
      let sample = 0;
      const time = (n: number) => fastestRun(() => {
        for (let k = 0; k < 8; k++) renderMermaid(make(n) + ' '.repeat(sample++));
      });
      expect(growthOverSixteenfold(time, 750)).toBeLessThan(GROWTH_LIMIT);
    }
  }, 30000);
});
