import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { parseEmbedDirective } from './embed-preprocess';
import { findEmbedPathRanges } from './embed-link-provider';

// The regexes these scans replaced, which were quadratic in a long run of
// whitespace or key characters, kept to check the scans read as they did
const OLD_EMBED_RE = /^<!--\s*embed:\s*([\s\S]+?)\s*-->$/;
const OLD_OPTION_RE = /\s+(?=[\w-]+=)/;
const OLD_PATH_RE = /<!--\s*embed:\s*(?:"([^"]+)"|'([^']+)'|(.+?))(?=\s+[\w-]+=|\s*-->)/;

const piece = fc.constantFrom(' ', '  ', '\t', 'a', 'b.csv', 'x=', 'sheet=1', '-', '_', '"', "'", '-->', '=', 'é', '<!--', 'embed:');
const body = fc.array(piece, { maxLength: 12 }).map(p => p.join(''));
const line = fc.tuple(fc.constantFrom('<!-- embed: ', '<!--embed:', '<!--  embed:  '), body, fc.constantFrom(' -->', '-->', '  -->', ''))
  .map(([a, b, c]) => a + b + c);

describe('embed directives read in linear time', () => {
  test('parseEmbedDirective finds the directive and its path as the regexes did', () => {
    fc.assert(fc.property(line, l => {
      const m = l.trim().match(OLD_EMBED_RE);
      const d = parseEmbedDirective(l);
      const oldBody = m ? m[1].trim() : '';
      if (!m || !oldBody) { expect(d).toBeNull(); return; }
      const quoted = oldBody[0] === '"' || oldBody[0] === "'";
      if (!quoted) {
        const s = oldBody.search(OLD_OPTION_RE);
        const path = (s < 0 ? oldBody : oldBody.slice(0, s)).trim();
        expect(d?.path ?? '').toBe(path);
      }
    }), { numRuns: 3000 });
  });

  test('findEmbedPathRanges places the path as the regex did', () => {
    fc.assert(fc.property(line, l => {
      const ranges = findEmbedPathRanges(l);
      if (!parseEmbedDirective(l.trim())) { expect(ranges).toEqual([]); return; }
      const m = l.match(OLD_PATH_RE);
      const pathText = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
      if (!pathText) { expect(ranges).toEqual([]); return; }
      const start = m!.index! + m![0].lastIndexOf(pathText);
      expect(ranges.map(r => [r.startCol, r.endCol])).toEqual([[start, start + pathText.length]]);
    }), { numRuns: 3000 });
  });

  test('a directive with a long run of spaces or key characters reads at once', () => {
    for (const filler of [' '.repeat(200_000) + 'x', ' x'.repeat(100_000), ' ' + 'k'.repeat(200_000)]) {
      const l = '<!-- embed: a.csv' + filler + ' -->';
      const t = performance.now();
      parseEmbedDirective(l);
      findEmbedPathRanges(l);
      expect(performance.now() - t).toBeLessThan(500);
    }
  });
});
