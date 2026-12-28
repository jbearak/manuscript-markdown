// The characters and character references of Markdown's text.
import { decodeHTML } from 'entities';

/** A space or a tab */
export function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

/** Whitespace beside emphasis, by CommonMark §2.1: a tab, a line end, a form
 *  feed or a space of any kind (Zs), and a vertical tab */
export function isWhiteSpace(code: number): boolean {
  return code === 0x20 || code >= 0x09 && code <= 0x0D || code === 0xA0 || code === 0x1680
    || code >= 0x2000 && code <= 0x200A || code === 0x202F || code === 0x205F || code === 0x3000;
}

/** ASCII punctuation, which alone a backslash escapes */
export function isMdAsciiPunct(code: number): boolean {
  return code >= 0x21 && code <= 0x2F || code >= 0x3A && code <= 0x40 || code >= 0x5B && code <= 0x60 || code >= 0x7B && code <= 0x7E;
}

const PUNCTUATION_RE = /[\p{P}\p{S}]/u;

/** Unicode's punctuation or a symbol, as an emoji, by CommonMark §2.1 */
export function isPunctuation(code: number): boolean {
  return code < 0x80 ? isMdAsciiPunct(code) : PUNCTUATION_RE.test(String.fromCodePoint(code));
}

/** Where the character that ends before `at` in `text` starts, two back for
 *  one past U+FFFF, as an emoji */
export function characterBefore(text: string, at: number): number {
  return at > 1 && isLowSurrogate(text.charCodeAt(at - 1)) && isHighSurrogate(text.charCodeAt(at - 2)) ? at - 2 : at - 1;
}

export const isHighSurrogate = (code: number) => code >= 0xD800 && code <= 0xDBFF;
export const isLowSurrogate = (code: number) => code >= 0xDC00 && code <= 0xDFFF;

/** `text` without the spaces, tabs and line ends around it, but with any
 *  other whitespace, as a no-break space, which is a paragraph's text
 *  (CommonMark §4.8) */
export function trimSpaces(text: string): string {
  let start = 0;
  while (start < text.length && isTrimmed(text.charCodeAt(start))) start++;
  return trimSpacesEnd(text.slice(start));
}

/** The same, at its end alone */
export function trimSpacesEnd(text: string): string {
  let end = text.length;
  while (end > 0 && isTrimmed(text.charCodeAt(end - 1))) end--;
  return text.slice(0, end);
}

const isTrimmed = (code: number) => isSpace(code) || code === 0x0A || code === 0x0D;

/** Whether a character reference can give `code`: a character, but no
 *  control but a tab or a line end, which would be U+FFFD */
export function isValidEntityCode(code: number): boolean {
  return !(code >= 0xD800 && code <= 0xDFFF || code >= 0xFDD0 && code <= 0xFDEF || (code & 0xFFFE) === 0xFFFE
    || code <= 0x08 || code === 0x0B || code >= 0x0E && code <= 0x1F || code >= 0x7F && code <= 0x9F || code > 0x10FFFF);
}

const ESCAPE_OR_ENTITY_RE = /\\([!-/:-@[-`{-~])|&([a-zA-Z#][a-zA-Z0-9]{1,31});/g;
const NUMERIC_RE = /^#(?:[xX]([a-fA-F0-9]{1,8})|([0-9]{1,8}))$/;

/** `text`, a link's address or title or a fence's info, with its backslash
 *  escapes and character references read */
export function unescapeAll(text: string): string {
  if (!text.includes('\\') && !text.includes('&')) return text;
  return text.replace(ESCAPE_OR_ENTITY_RE, (match: string, escaped: string | undefined, name: string) => {
    if (escaped) return escaped;
    const numeric = NUMERIC_RE.exec(name);
    if (!numeric) return decodeHTML(match);
    const code = numeric[1] ? parseInt(numeric[1], 16) : parseInt(numeric[2], 10);
    return isValidEntityCode(code) ? String.fromCodePoint(code) : match;
  });
}

const HTML_CHARACTERS: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, ch => HTML_CHARACTERS[ch]);
}

/** A link definition's label as every reference to it is compared:
 *  its whitespace as one space, and its case folded. To upper case last, so
 *  that no label is a name of Object.prototype. */
export function normalizeReference(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
}
