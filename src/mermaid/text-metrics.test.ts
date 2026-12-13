import { describe, expect, it } from 'bun:test';
import { growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import fc from 'fast-check';
import { renderMermaid } from './index';
import { textWidth, wrapLabel, wrapText } from './text-metrics';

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
    expect(growthOverSixteenfold(time, 1250)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);
});

describe('wrapLabel', () => {
  it('wraps a label with no breaks of its own as wrapText does', () => {
    const text = 'Had she stopped all methods before she became pregnant?';
    expect(wrapLabel(text, 14, 130)).toEqual(wrapText(text, 14, 130));
  });

  it('keeps the lines of a label with breaks of its own, up to half again the wrap width', () => {
    // 201 px at 12.5 px, past the 200 px wrap width
    expect(wrapLabel('No method, and not asked whether she\nhad stopped: 1995 to 2017–19', 12.5, 200))
      .toEqual(['No method, and not asked whether she', 'had stopped: 1995 to 2017–19']);
    // Measured as drawn, a run of spaces as one
    expect(wrapLabel('No method,' + ' '.repeat(40) + 'and not asked whether she\nx', 12.5, 200))
      .toEqual(['No method, and not asked whether she', 'x']);
  });

  it('breaks a line of its own longer than that into even lines', () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen';
    expect(textWidth(long, 14)).toBeGreaterThan(300);
    const lines = wrapLabel('Head\n' + long, 14, 200);
    expect(lines[0]).toBe('Head');
    const rest = lines.slice(1);
    expect(rest).toHaveLength(wrapText(long, 14, 200).length);
    expect(rest.join(' ')).toBe(long);
    const widths = rest.map(l => textWidth(l, 14)).sort((a, b) => a - b);
    expect(widths[widths.length - 1] - widths[0]).toBeLessThan(textWidth('fourteen', 14) + 10);
    for (const l of rest) expect(l.includes(' ')).toBe(true);
  });

  it('spreads the words of such a line over its lines, leaving none alone on the last', () => {
    expect(wrapLabel('Head\nParticipants receive information about collaboration and clinical practice', 14, 200))
      .toEqual(['Head', 'Participants receive information', 'about collaboration', 'and clinical practice']);
  });

  it('draws the lines of a flowchart\'s <br> labels as written, in a diamond and on an edge', () => {
    const r = renderMermaid('flowchart LR\n  why{"Was the reason that she<br>wanted to become pregnant?"}\n  x(["Not planned"])\n'
      + '  why -->|"No method, and not asked whether she<br>had stopped: 1995 to 2017–19"| x\n');
    if (!r.ok) throw new Error(r.error);
    const lines = r.diagram.scene.shapes.flatMap(s => s.kind === 'text' ? [s.lines] : []);
    expect(lines).toContainEqual(['Was the reason that she', 'wanted to become pregnant?']);
    expect(lines).toContainEqual(['No method, and not asked whether she', 'had stopped: 1995 to 2017–19']);
  });
});
