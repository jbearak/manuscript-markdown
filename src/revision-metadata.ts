// Who made a tracked change and when, written right after the change as
// a comment's credit is written in it: {++weekly++}{@Jo Kim (2025-04-01 09:08)}.
// The change's text stays everything between its delimiters, and the credit
// reads after the words it's for. The date is to the minute in the paper's
// timezone, as a comment's is (formatLocalIsoMinute, normalizeToUtcIso).
// A name keeps its letters. What would end the credit early, split a
// table's cell, end an equation, read differently in a cell's HTML, close a
// span around the change or read as the credit's date is percent-escaped
// (see encodeName and docs/specification.md).
import { AsyncLocalStorage } from 'node:async_hooks';
import { formatLocalIsoMinute } from './local-time';

export interface RevisionMetadata {
  author?: string;
  date?: string;
  /** Which of changes alike this is one of, where the paper has them apart
   *  (see changeMarkName) */
  span?: number;
}

// A character as its UTF-8 percent escapes, which reading decodes
const escapeChar = (c: string) => c.charCodeAt(0) < 0x80 ? '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0') : encodeURIComponent(c);

function encodeName(name: string): string {
  // An &, a tab and a space before another, which a table's HTML cell
  // would read as a reference and as one space
  return name.replace(/[%{}|\\\r\n\t\f`$<>&]| (?= )/g, escapeChar)
    // A pair of delimiter characters, as ~~ or ==, which could close a span
    // or, to Next Change, open one
    .replace(/([=+~-])(?=\1)/g, escapeChar)
    // Whitespace at its edges, which reading it trims
    .replace(/^\s+|\s+$/g, spaces => spaces.replace(/[\s\S]/g, escapeChar))
    // A last character that, with the credit's }, would close a span the
    // change is in, as == does a comment's anchor
    .replace(/[=+~-]$/, escapeChar)
    // A last group that reads as a date, which would be the credit's own
    .replace(/\(([^()]*)\)[ \t]*$/, (group, inner: string) => validDate(inner.trim()) ? '%28' + group.slice(1) : group);
}

// A date to the minute, as a comment's is written, or with seconds and an
// offset as hand-written ones can be, on a day the calendar has
const DATE = /^(\d{4})-(0[1-9]|1[012])-(0[1-9]|[12]\d|3[01])[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/;

function validDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return year > 0 && Number(match[3]) <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(match[2]) - 1];
}

// Import writes credits only when asked (trackedChangeAttribution), in the
// paper's timezone. One store for every place import writes one, as
// equations do in omml.ts, which a conversion reaches through many awaits.
// Reading a credit, as export and the preview do, is the same either way,
// and so is quoting text after a change that would read as one. Outside a
// conversion, as when a test calls ommlToLatex itself, credits are written
// in the system's timezone; convertDocx always sets it.
interface Attribution { on: boolean; timezone?: string; dates?: Record<string, string> }
const attribution = new AsyncLocalStorage<Attribution>();

/** `convert` writing a credit for each change only if `on` */
export function withRevisionHeaders<T>(on: boolean, convert: () => Promise<T>): Promise<T> {
  return attribution.run({ on }, convert);
}

/** What `read` gives where changes' credits aren't written */
export const withoutRevisionHeaders = <T>(read: () => T): T => attribution.run({ on: false }, read);

/** Has this conversion write each of `dates`, as Word has it, as the paper does */
export function writeDatesAs(dates: Record<string, string>): void {
  const store = attribution.getStore();
  if (store) store.dates = dates;
}

/** A comment's or a change's date from Word as the paper has it, or to the
 *  minute in `timezone` */
export const paperDate = (date: string, timezone?: string): string => attribution.getStore()?.dates?.[date] ?? formatLocalIsoMinute(date, timezone);

/** Has this conversion write credits, as for a paper that has some */
export function writeRevisionHeaders(): void {
  const store = attribution.getStore();
  if (store) store.on = true;
}

/** Whether this conversion writes credits, as revisionHeader does */
export function revisionHeadersOn(): boolean {
  return attribution.getStore()?.on !== false;
}

/** The paper's timezone, once the conversion has read it */
export function setRevisionTimezone(timezone: string | undefined): void {
  const store = attribution.getStore();
  if (store) store.timezone = timezone;
}

/** The credit written after a change of `revision`, or '' for none */
export function revisionHeader(revision?: RevisionMetadata): string {
  const store = attribution.getStore();
  if (store?.on === false || !revision?.author?.trim()) return '';
  let date = '';
  if (revision.date) {
    try { date = ' (' + paperDate(revision.date, store?.timezone) + ')'; } catch { /* no date */ }
  }
  return '{@' + encodeName(revision.author) + date + '}';
}

/** Whether changes of `a` and `b` are credited alike as written, which
 *  decides whether they join: two edits in the same minute read as one */
export function sameCredit(a: RevisionMetadata, b: RevisionMetadata): boolean {
  if (a.span !== b.span) return false;
  if (attribution.getStore()?.on) return revisionHeader(a) === revisionHeader(b);
  return a.author === b.author && a.date === b.date;
}

const HEADER = /\{@([^{}\r\n]*?)(?:[ \t]*\(([^(){}\r\n]*)\))?[ \t]*\}/y;

/** The credit `{@Name (date)}` at `start`, as written after a change */
export function revisionHeaderAt(src: string, start: number): { end: number; metadata: RevisionMetadata } | undefined {
  if (src.charCodeAt(start) !== 0x7B || src.charCodeAt(start + 1) !== 0x40) return;
  HEADER.lastIndex = start;
  const match = HEADER.exec(src);
  if (!match) return;
  let name = match[1];
  let date: string | undefined = match[2]?.trim();
  // A group that isn't a date is the name's, as in {@Kim (Editor)}
  if (date !== undefined && !validDate(date)) {
    name = src.slice(start + 2, HEADER.lastIndex - 1);
    date = undefined;
  }
  name = name.trim();
  if (!name) return;
  let author = name;
  // A % that escapes nothing, or bytes that aren't UTF-8, stay as written
  try { author = decodeURIComponent(name.replace(/%(?![0-9A-Fa-f]{2})/g, '%25')); } catch { /* as written */ }
  return { end: HEADER.lastIndex, metadata: { author, ...(date ? { date } : {}) } };
}

/** Where the credit at `at`, right after a change's closer, ends, or -1:
 *  text whose % escapes are a name's, which a LaTeX comment's % isn't */
export function creditAfterChangeAt(text: string, at: number): number {
  if (text.charCodeAt(at) !== 0x7B || !/(?:\+\+|--|~~)\}$/.test(text.slice(Math.max(0, at - 3), at))) return -1;
  return revisionHeaderAt(text, at)?.end ?? -1;
}

// While a conversion builds its Markdown, a change with a credit carries it
// right after its opener, in a group between these marks, where the
// converter's passes over spans see a group of the change's text, as they
// did a header written there. Once a cell or the whole Markdown is
// written, placeRevisionHeaders moves each credit after its change's
// closer. The marks' control characters are ones a Word document can't
// hold, which XML excludes.
const MARK_OPEN = '{\u0010';
const MARK_CLOSE = '\u0012}';
// eslint-disable-next-line no-control-regex
export const REVISION_MARKS_RE = /\{\u0010[^\u0012]*\u0012\}/g;

/** What a conversion writes after a change's opener for `revision`: its
 *  credit, marked, or nothing for none, but for `always`, as a title and an
 *  equation have, whose text after a change with none placeRevisionHeaders
 *  quotes, where text elsewhere is escaped as it's written */
export function markedRevisionHeader(revision?: RevisionMetadata, always = false): string {
  // A name's % escapes as a character no pass before placeRevisionHeaders
  // reads, as an equation's does a % as a LaTeX comment
  const header = revisionHeader(revision).replace(/%/g, '\u0011');
  return header || always ? MARK_OPEN + header + MARK_CLOSE : '';
}

/** Whether `text` starts with what would read as a credit, past any
 *  backslashes, as a title, which takes no escapes, has one quoted (see
 *  placeRevisionHeaders) */
export function startsWithLiteralHeader(text: string, at = 0): boolean {
  while (text.charCodeAt(at) === 0x5C) at++;
  return revisionHeaderAt(text, at) !== undefined;
}

/**
 * `markdown` with each change's credit moved from after its opener to after
 * its closer, the first of its kind after the opener, where export ends it
 * too. Text right after a change with no credit that would read as one is
 * quoted: in Markdown with a backslash, in an equation with an empty group
 * before it, and in a title, which takes no escapes, with a backslash that
 * export takes back, as before backslashes there.
 */
export function placeRevisionHeaders(markdown: string, mode: 'markdown' | 'math' | 'title' = 'markdown'): string {
  if (!markdown.includes(MARK_OPEN)) return markdown;
  let out = '';
  let from = 0;
  for (let at = markdown.indexOf(MARK_OPEN); at !== -1; at = markdown.indexOf(MARK_OPEN, from)) {
    const close = markdown.indexOf(MARK_CLOSE, at + 2) + 1;
    // A stored property can supply an opener without its closer.
    if (close === 0) break;
// eslint-disable-next-line no-control-regex
    const header = markdown.slice(at + 2, close - 1).replace(/\u0011/g, '%');
    const opener = markdown.slice(at - 3, at);
    const closer = opener === '{++' ? '++}' : opener === '{--' ? '--}' : opener === '{~~' ? '~~}' : '';
    out += markdown.slice(from, at);
    const end = closer ? markdown.indexOf(closer, close + 1) : -1;
    // A change whose closer isn't in this piece of the Markdown keeps its
    // credit's marks for the pass over the whole of it
    if (end === -1) {
      out += markdown.slice(at, close + 1);
      from = close + 1;
      continue;
    }
    // Any marks of changes in this one's text, which import doesn't write,
    // go with it
    out += markdown.slice(close + 1, end + 3).replace(REVISION_MARKS_RE, '');
    from = end + 3;
    const literal = mode === 'title' ? startsWithLiteralHeader(markdown, from) : revisionHeaderAt(markdown, from) !== undefined;
    out += header || (literal ? (mode === 'math' ? '{}' : '\\') : '');
  }
  return out + markdown.slice(from);
}
