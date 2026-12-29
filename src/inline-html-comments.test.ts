import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { HTML_TAG_RE } from 'markdown-it/lib/common/html_re.mjs';
import { isWholeComment } from './inline-html-comments';
import { Markdown } from './markdown';
import { commentEnds, htmlTagEnd } from './markdown/html';
import { parseMd } from './md-to-docx';
import { manuscriptMarkdownPlugin } from './preview/manuscript-markdown-plugin';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

// The text after <!-- of markdown-it's comment regex (see html_re.mjs)
const COMMENT_TEXT_RE = /^(?:[^-]|-[^-]|--[^>])*-->/;

const pieces = ['<!--', '-->', '--->', '<!-->', '<!--->', '-', '--', '>', '<', '!', 'a', ' ', '\n', '`', '*', '[', ']', '(', ')', '<a>', '</a>'];
const texts = fc.array(fc.constantFrom(...pieces), { maxLength: 30 }).map(parts => parts.join(''));

describe('comments in a paragraph\'s text', () => {
  test('end where markdown-it\'s regex ends them, from each offset', () => {
    fc.assert(fc.property(texts, src => {
      const ends = commentEnds(src);
      for (let at = 0; at <= src.length; at++) {
        const match = COMMENT_TEXT_RE.exec(src.slice(at));
        expect(ends[at]).toBe(match ? at + match[0].length - 3 : -1);
      }
    }), { numRuns: 1000 });
  });

  test('and tags end where markdown-it\'s regex for both ends them', () => {
    fc.assert(fc.property(texts, src => {
      for (let at = src.indexOf('<'); at !== -1; at = src.indexOf('<', at + 1)) {
        const match = HTML_TAG_RE.exec(src.slice(at));
        expect(htmlTagEnd(src, at)).toBe(match ? at + match[0].length : -1);
      }
    }), { numRuns: 1000 });
  });

  test('are whole where one pattern for all of one matches, as the browser reads it', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('<!--', '-->', '--!>', '-', '!', '>', 'a', '\n'), { maxLength: 8 }).map(parts => '<!--' + parts.join('')), text => {
      expect(isWholeComment(text)).toBe(/^<!--(?:-?>|(?:(?!--!?>)[\s\S])*--!?>)$/.test(text));
      expect(isWholeComment(text, true)).toBe(/^<!--(?:-?>|(?!-?>)(?:(?!--!?>)[\s\S])*(?:--!?>)?)$/.test(text));
    }), { numRuns: 20_000 });
  });

  test('render as markdown-it renders them', () => {
    const plain = new MarkdownIt({ html: true });
    const linear = new Markdown({ html: true });
    fc.assert(fc.property(texts, src => {
      // Whose code after a [ that no ] ends it misses (see markdown.test.ts)
      fc.pre(!/\[[^\]]*`/.test(src));
      expect(linear.render(src)).toBe(plain.render(src));
    }), { numRuns: 1000 });
  });

  test.each([
    ['export', (text: string) => parseMd(text)],
    ['the preview', (text: string) => new MarkdownIt({ html: true }).use(manuscriptMarkdownPlugin).render(text)],
  ])('are read in %s in time linear in a paragraph of many that don\'t end', (_name, read) => {
    // markdown-it's regex read the rest of the paragraph from each <!--,
    // and markdown-it reads <!-- ---> as text, so a paragraph of many took
    // time past the square of their number. Among inline Markdown, so the
    // time is long enough that the timer's noise doesn't decide the ratio
    const time = (n: number) => {
      const text = ('a <!-- ---> ' + '*b* `c` [d](e) '.repeat(4)).repeat(n) + '\n';
      return fastestRun(() => read(text));
    };
    expect(growthOverSixteenfold(time, 125)).toBeLessThan(GROWTH_LIMIT);
  }, 120000);
});
