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

/** A link linkify-it finds, past the )s right after it that balance its own,
 *  which it leaves out, or else without the punctuation its path ends in,
 *  which it leaves out only before a space */
function balanced(found: Link, text: string): Link {
  const { schema, index, raw, url } = found;
  let { lastIndex } = found;
  let open = /^https?:$/.test(schema) ? [...raw].reduce((sum, ch) => sum + (ch === '(' ? 1 : ch === ')' ? -1 : 0), 0) : 0;
  for (; open > 0 && text[lastIndex] === ')'; open--) lastIndex++;
  if (lastIndex > found.lastIndex) {
    const more = text.slice(found.lastIndex, lastIndex);
    return { schema, index, lastIndex, raw: raw + more, url: url + more };
  }
  let end = raw.length - (schema === 'mailto:' ? 0 : /[.,:;!?]*$/.exec(raw)![0].length);
  // Nor with a # alone after its host, which linkify-it leaves out too
  if (end < raw.length && raw[end - 1] === '#' && linkify.matchAtStart(raw.slice(0, end))?.raw !== raw.slice(0, end)) end--;
  return { schema, index, lastIndex: index + end, raw: raw.slice(0, end), url: url.slice(0, url.length - (raw.length - end)) };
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
      const all = linkify.match(given) as Link[] | null ?? [], links = all.map(link => balanced(link, given));
      // The punctuation left out can start an email address right after it
      fc.pre(!links.some((link, k) => link.lastIndex < all[k].lastIndex && all[k + 1]?.index === all[k].lastIndex));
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
    ['(https://e.org/a.)', 'https://e.org/a'],
    ['https://e.org/a: b', 'https://e.org/a'],
    ['https://e.org/~a/*b?c=.d', 'https://e.org/~a/*b?c=.d'],
    ['https://e.org/a_(b.c).', 'https://e.org/a_(b.c)'],
    ['https://e.org/a_(b_(c).).', 'https://e.org/a_(b_(c).)'],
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
