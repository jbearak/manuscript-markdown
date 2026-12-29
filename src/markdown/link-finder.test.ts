import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { LinkFinder } from './link-finder';

const finder = new LinkFinder();
// markdown-it's, as VS Code's preview sets it
const { linkify } = new MarkdownIt({ linkify: true });
linkify.set({ fuzzyLink: false });
linkify.add('//', null);

interface Link { schema: string; index: number; lastIndex: number; raw: string; url: string }

/** A link linkify-it finds, without the punctuation and emphasis's marks its
 *  path ends in, which linkify-it leaves out only before a space, and past
 *  the )s right after it that balance its own, which it leaves out */
function balanced(found: Link, text: string): Link {
  // Its scheme, user and host, which it has whole
  // From the first /, ? or # that a URL can end before
  const from = [...found.raw.matchAll(/(?<!:\/?)[/?#]/g)].find(({ index }) => linkify.matchAtStart(found.raw.slice(0, index))?.lastIndex === index)?.index;
  const path = /^mailto:/i.test(found.schema) || from === undefined ? '' : found.raw.slice(from);
  const ending = (/^[?#][.,:;!?*_~]*$/.exec(path) ?? /[.,:;!?*_~]*$/.exec(path))![0];
  const without = (part: string) => part.slice(0, part.length - ending.length);
  const link = { ...found, raw: without(found.raw), url: without(found.url), lastIndex: found.lastIndex - ending.length };
  const { schema, index, url } = link;
  let { lastIndex } = link;
  let open = /^https?:$/.test(schema) ? [...link.raw].reduce((sum, ch) => sum + (ch === '(' ? 1 : ch === ')' ? -1 : 0), 0) : 0;
  for (; open > 0 && text[lastIndex] === ')'; open--) lastIndex++;
  const more = text.slice(link.lastIndex, lastIndex);
  return { schema, index, lastIndex, raw: link.raw + more, url: url + more };
}
const plain = ({ schema, index, lastIndex, raw, url }: Link): Link => ({ schema, index, lastIndex, raw, url });

// A note's reference ends one for us
const withoutNotes = (text: string): string => text.replace(/\[\^+/g, '[');
const text = fc.array(fc.constantFrom('http://', 'https://', 'ftp://', 'mailto:', 'HTTP://', 'http:', '//', '@', 'a', 'b.c', '.com', '.org', 'e.uk', 'xn--', 'xn--a-', '-', '--', '.', '..', '...', ',', ';', ':', ':80', ':99999', ':65535', ':00080', '/', '?', '#', '!', '!!', '(', ')', '[', ']', '{', '}', '"', '\'', '<', '>', '|', '｜', ' ', '\n', '_', '*', '%20', '&', '=', '+', '$', '~', 'é', '中', '。', '，', '\u00a0', '\u200b', '\ufeff', '1.2.3.4', '256.1.1.1', 'x@y.com', 'рф', '😀', 'x'.repeat(62), 'x'.repeat(64), '`', '^', '\\', '0'), { maxLength: 14 })
  .map(parts => withoutNotes(parts.join('')));

describe('bare addresses', () => {
  test('are those linkify-it finds', () => {
    let found = 0;
    fc.assert(fc.property(text, given => {
      const links = (linkify.match(given) as Link[] | null ?? []).map(link => balanced(link, given));
      found += links.length;
      expect((finder.match(given) ?? []).map(plain)).toEqual(links);
      expect(finder.test(given)).toBe(links.length > 0);
    }), { numRuns: 40_000 });
    expect(found).toBeGreaterThan(1000);
  });

  test('are those linkify-it finds at a text\'s start, wherever it is in another', () => {
    fc.assert(fc.property(fc.constantFrom('http:', 'https:', 'FTP:', 'mailto:', 'x:', ''), text, text, (scheme, rest, before) => {
      // A backslash that ends a line is a hard break, which ends one for us
      const given = withoutNotes((scheme + rest).replaceAll('\\', ''));
      const link = /^[a-z]/i.test(given) ? linkify.matchAtStart(given) as Link | null : null;
      const want = link && balanced(link, given);
      const got = /^[a-z]/i.test(given) ? finder.matchAtStart(before + given, before.length) : null;
      expect(got && plain(got)).toEqual(want && { ...want, index: before.length, lastIndex: before.length + want.lastIndex });
    }), { numRuns: 40_000 });
  });

  test.each([
    ['https://e.org/a_(b_(c))) d', 'https://e.org/a_(b_(c))'],
    ['https://e.org/𐄀', 'https://e.org/𐄀'],
    ['http://𐄀', undefined],
    ['https://e.org/a.[^1]', 'https://e.org/a'],
    ['https://e.org/a[^note], b', 'https://e.org/a'],
    ['https://e.org/a?b=[c],[^1]', 'https://e.org/a?b=[c]'],
    ['https://e.org[^1]', 'https://e.org'],
    ['https://e.org/a[1]', 'https://e.org/a[1]'],
    ['https://e.org/a.*', 'https://e.org/a'],
    ['https://e.org/a_b_', 'https://e.org/a_b'],
    ['https://e.org/a~~ b', 'https://e.org/a'],
    ['(https://e.org/a.)', 'https://e.org/a'],
    ['https://e.org/a: b', 'https://e.org/a'],
    ['https://e.org/~a/*b?c=.d', 'https://e.org/~a/*b?c=.d'],
    ['https://e.org/a_(b.c).', 'https://e.org/a_(b.c)'],
    ['https://e.org/?', 'https://e.org/'],
    ['https://e.org/?q=[^.]', 'https://e.org/?q=[^.]'],
  ])('in %s', (given, url) => {
    // linkify-it ends the first at its second ), goes on past the characters
    // of the next two, or in the middle of one, and takes in a note's reference
    expect(finder.match(given)?.[0].url).toBe(url as string);
  });

  test.each<[string, (n: number) => string]>([
    ['unclosed parentheses', n => 'http://a.b/('.repeat(n)],
    ['unclosed quotes', n => 'http://a.b/"\''.repeat(n)],
    ['email addresses', n => 'a@b.com '.repeat(n)],
    ['quoted names with no address', n => 'a"'.repeat(n) + '@'],
    ['URLs before an email address', n => 'http://a.b '.repeat(n) + 'a@b.com'],
    ['email addresses before a URL', n => 'a@b.com '.repeat(n) + 'http://a.b'],
    ['schemes with no address', n => 'http://'.repeat(n)],
    ['a host of many labels', n => 'http://' + 'a.'.repeat(n) + '_'],
    ['users with no host', n => 'http://' + 'a@'.repeat(n)],
    ['mailto:s in one name', n => 'mailto:a;'.repeat(n)],
    ['mailto:s in the name of a host that has no end', n => 'mailto:a;'.repeat(n) + '@' + 'a.'.repeat(n) + '-'],
    ['URLs with a name after them that no address has', n => 'mailto:x@y,foo@invalid '.repeat(n)],
    ['URLs with an address right after them', n => 'mailto:a@b,c@d.org '.repeat(n)],
  ])('are found in %s in time linear in the text', (_name, repeat) => {
    expect(growthOverSixteenfold(n => { const given = repeat(n); return fastestRun(() => new LinkFinder().match(given)); }, 1_000)).toBeLessThan(GROWTH_LIMIT);
  }, 60_000);
});
