import { expect, test } from 'bun:test';
import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import * as urls from './urls';

const markdownIt = new MarkdownIt();
const url = fc.array(fc.constantFrom('http://', 'https:', 'HTTP:', 'mailto:', 'javascript:', 'ftp://', 'x:', '//', '/', '@', ':', '::', ':80', '.', '..', '?', '#', '%', '%20', '%E4%B8%AD', '%ff', '%C3', '%ed%a0%80', '%f0%80%80%80', '%F4%90%80%80', '%F0%9F%98%80', '%2f', '%0a', '[::1]', '[a]', '[', ']', 'xn--fiqs8s', 'xn--', 'xn--a-ecp.ru', 'xn--é', '中国', 'é', 'ß', 'ẞ', '😀', '\ud800', '\udc00', ' ', '\n', '\t', '{', '}', '|', '\\', '^', '`', '<', '>', '"', '\'', 'a', 'b.c', 'x'.repeat(63), 'x'.repeat(64), 'y'.repeat(130), '\u2028', '。', '+', '&', '=', ';', '\u00a0', '\u0000', '\u007f', '*'), { maxLength: 9 }).map(parts => parts.join(''));

test.each(['normalizeLink', 'normalizeLinkText', 'validateLink'] as const)('%s is markdown-it\'s', name => {
  fc.assert(fc.property(url, given => { expect(urls[name](given)).toBe(markdownIt[name](given) as never); }), { numRuns: 40_000 });
});

test.each([
  ['http://例え.テスト/ア?b#c', 'http://xn--r8jz45g.xn--zckzah/%E3%82%A2?b#c'],
  ['https://e.org/a b', 'https://e.org/a%20b'],
  ['mailto:ann@bücher.example', 'mailto:ann@xn--bcher-kva.example'],
])('%s is %s in a link, and shown as it is', (shown, href) => {
  expect(urls.normalizeLink(shown)).toBe(href);
  expect(urls.normalizeLinkText(href)).toBe(shown);
});
