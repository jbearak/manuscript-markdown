/**
 * Bare addresses in text, as https://example.com/a or ann@example.com, which
 * are links (GFM §6.9): URLs of http:, https:, ftp: and mailto:, and email
 * addresses with no scheme, whose domain ends in a top-level one. A URL needs
 * its scheme, as sd.ky or README.md would otherwise be a link to a country's
 * domain.
 *
 * What a URL or an address holds, and what's text after it, as the period
 * that ends its sentence, is as linkify-it decides it, which markdown-it reads
 * them with (see link-finder.test.ts), but that parentheses go on to balance,
 * as in https://e.org/a_(b_(c)), and that it ends at a note's reference, as in
 * https://e.org/a.[^1], with the period in the text, and never with
 * punctuation, as in (https://e.org/a.) linkify-it's regular expressions took time in
 * the cube of a text's length, as of http://a.b/( over and over. This reads
 * each part of a text once, or a fixed number of times.
 */

import { footnoteRefAt } from '../note-reference';
import { CRITIC_BREAK_RE, CRITIC_BREAK_SENTINEL, endsAtCriticBreak } from './critic-breaks';
import { characterBefore, isHighSurrogate, isLowSurrogate } from './text';

export interface BareLink {
  /** Its scheme, in lower case, as `https:`, or `mailto:` for an email address */
  schema: string;
  index: number;
  lastIndex: number;
  /** As written */
  raw: string;
  text: string;
  /** As written, but with mailto: before an email address without it */
  url: string;
}

const SPACE_OR_CONTROL_RE = /[\p{Z}\p{Cc}]/u;
const PUNCTUATION_RE = /\p{P}/u;

const enum Kind { Letter, Space, Punctuation, Separator }

/** The kind of the character at `at`, or, past the text, a space */
function kindAt(text: string, at: number): Kind {
  const code = text.charCodeAt(at);
  if (code < 0x80) {
    if (code >= 0x30 && code <= 0x39 || code >= 0x41 && code <= 0x5A || code >= 0x61 && code <= 0x7A) return Kind.Letter;
    if (code <= 0x20 || code === 0x7F) return Kind.Space;
    if (code === 0x3C /* < */ || code === 0x3E /* > */) return Kind.Separator;
    // Symbols, which are no punctuation to Unicode: $ + = ^ ` | ~
    return code === 0x24 || code === 0x2B || code === 0x3D || code === 0x5E || code === 0x60 || code === 0x7C || code === 0x7E ? Kind.Letter : Kind.Punctuation;
  }
  if (Number.isNaN(code)) return Kind.Space;
  if (code === 0xFF5C /* a fullwidth | */) return Kind.Separator;
  const ch = String.fromCodePoint(text.codePointAt(at)!);
  return SPACE_OR_CONTROL_RE.test(ch) ? Kind.Space : PUNCTUATION_RE.test(ch) ? Kind.Punctuation : Kind.Letter;
}

const isSpaceAt = (text: string, at: number) => kindAt(text, at) === Kind.Space;

/** Whether an address can end before `at`: at the text's end, a space or
 *  punctuation, but not where a host would go on, as before a hyphen, a dot
 *  and more or a colon and a digit */
function endsHost(text: string, at: number): boolean {
  if (at >= text.length) return true;
  if (kindAt(text, at) === Kind.Letter) return false;
  const ch = text[at];
  if (ch === '-' || ch === '_') return false;
  if (ch === ':') return !/[0-9]/.test(text[at + 1] ?? '');
  if (ch !== '.') return true;
  if (at + 1 >= text.length) return true;
  const next = kindAt(text, at + 1);
  return text[at + 1] !== '-' && (next === Kind.Space || next === Kind.Punctuation);
}

/** A host's label: up to 63 characters, no hyphen first or last, or in punycode */
function isLabel(label: string): boolean {
  if (!label) return false;
  if (/^xn--[a-z0-9-]{1,59}$/i.test(label)) return true;
  return !label.startsWith('-') && !label.endsWith('-') && (label.length <= 63 || Array.from(label).length <= 63);
}

/** The end of a port, a : and up to 65535, at `at`, or -1 */
function portEnd(text: string, at: number): number {
  const digits = /^:([0-9]{1,5})/.exec(text.slice(at, at + 6))?.[1];
  if (!digits || digits.length === 5 && (digits.startsWith('0') || Number(digits) > 65535)) return -1;
  return at + 1 + digits.length;
}

// The countries' domains, and those linkify-it reads besides
const COUNTRY_RE = /^(?:a[cdefgilmnoqrstuwxz]|b[abdefghijmnorstvwyz]|c[acdfghiklmnoruvwxyz]|d[ejkmoz]|e[cegrstu]|f[ijkmor]|g[abdefghilmnpqrstuwy]|h[kmnrtu]|i[delmnoqrst]|j[emop]|k[eghimnprwyz]|l[abcikrstuvy]|m[acdeghklmnopqrstuvwxyz]|n[acefgilopruz]|om|p[aefghklmnrstwy]|qa|r[eosuw]|s[abcdeghijklmnortuvxyz]|t[cdfghjklmnortvwz]|u[agksyz]|v[aceginu]|w[fs]|y[et]|z[amw])$/i;
const TOP_LEVEL = new Set(['biz', 'com', 'edu', 'gov', 'net', 'org', 'pro', 'web', 'xxx', 'aero', 'asia', 'coop', 'info', 'museum', 'name', 'shop', 'рф']);
const isTopLevel = (label: string) => COUNTRY_RE.test(label) || TOP_LEVEL.has(label.toLowerCase()) || /^xn--[a-z0-9-]{1,59}$/i.test(label);
const isByte = (label: string) => /^(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/.test(label);

/** Where the host at `start` ends, with its port where `port`, or -1: the
 *  longest that something can follow (see endsHost). With `topLevel`, one
 *  that ends in a top-level domain, or an IPv4 address. */
function hostEnd(text: string, start: number, { port = false, topLevel = false } = {}): number {
  let end = -1;
  let bytes = 0;
  for (let from = start, count = 1; ; count++) {
    let at = from;
    while (at < text.length && (text[at] === '-' || kindAt(text, at) === Kind.Letter)) at += isHighSurrogate(text.charCodeAt(at)) && isLowSurrogate(text.charCodeAt(at + 1)) ? 2 : 1;
    const label = text.slice(from, at);
    if (topLevel && bytes === count - 1 && isByte(label)) {
      bytes++;
      if (count === 4 && endsHost(text, at)) return at;
    }
    if (!topLevel || count > 1 && isTopLevel(label)) {
      if (isLabel(label) || topLevel) {
        const withPort = port ? portEnd(text, at) : -1;
        if (withPort !== -1 && endsHost(text, withPort)) end = withPort;
        else if (endsHost(text, at)) end = at;
      }
    }
    if (!isLabel(label) || text[at] !== '.') return end;
    from = at + 1;
  }
}

/** How many more (s than )s a URL has */
export function parenthesisBalance(url: string): number {
  let balance = 0;
  for (const ch of url) balance += ch === '(' ? 1 : ch === ')' ? -1 : 0;
  return balance;
}

const isNameCharacter = (ch: string | undefined) => ch !== undefined && /[-;:&=+$,".a-zA-Z0-9_]/.test(ch);

/** The links in one text, whose searches of it go on from one another */
class Search {
  // Where the next of each bracket or quote is, or a space before it, from
  // where it was looked for last
  private readonly closers = new Map<string, { from: number; at: number }>();
  // The last name after a mailto:, and where the host after it ends, or -1
  private mailto = { from: 0, nameEnd: 0, end: -1 };

  readonly text: string;

  constructor(readonly source: string) {
    // A break in CriticMarkup's text ends a link, as the line end it stands for
    this.text = source.includes(CRITIC_BREAK_SENTINEL) ? source.replace(CRITIC_BREAK_RE, found => ' '.repeat(found.length)) : source;
  }

  /** The `close` that ends what opens before `from`, with no space before
   *  it, or -1 */
  private closer(close: string, from: number): number {
    const { text } = this;
    let found = this.closers.get(close);
    if (!found || from < found.from || from > found.at) {
      let at = from;
      while (at < text.length && text[at] !== close && !isSpaceAt(text, at)) at++;
      this.closers.set(close, found = { from, at });
    }
    return text[found.at] === close ? found.at : -1;
  }

  /** Past what a URL's path has at `at`, or -1 where it ends there */
  private pathStep(at: number): number {
    const { text } = this;
    const ch = text[at];
    if (ch === undefined) return -1;
    // Whether text goes on after the character before `next`
    const goesOn = (next: number) => !isSpaceAt(text, next) && !footnoteRefAt(text, next);
    let run = at + 1;
    let end: number;
    switch (ch) {
      case '(': case '[': case '{':
        if (footnoteRefAt(text, at)) return -1;
        end = this.closer(ch === '(' ? ')' : ch === '[' ? ']' : '}', at + 1);
        return end === -1 ? -1 : end + 1;
      case ')': case ']': case '}':
        return -1;
      case '"': case '\'':
        end = this.closer(ch, at + 1);
        if (end > at + 1) return end + 1;
        return ch === '\'' && goesOn(at + 1) && (text[at + 1] === '-' || kindAt(text, at + 1) === Kind.Letter) ? at + 1 : -1;
      case '.':
        while (text[run] === '.') run++;
        if (run > at + 1) return /[a-zA-Z0-9%/&]/.test(text[run] ?? '') ? run + 1 : -1;
        return goesOn(run) ? run : -1;
      case ',': case ';':
        return goesOn(run) ? run : -1;
      case '?':
        return goesOn(run) && text[run] !== '?' ? run : -1;
      case '!':
        while (text[run] === '!') run++;
        return goesOn(run) ? run : -1;
      default: {
        const kind = kindAt(text, at);
        return kind === Kind.Space || kind === Kind.Separator ? -1 : at + 1;
      }
    }
  }

  /** Where the path, query and fragment at `start` end. The punctuation at
   *  their end is the text's, whatever is after it (GFM §6.9), as in
   *  (see https://e.org/a.) but not before a ) that balances one in it. */
  private pathEnd(start: number): { end: number; punctuated: number } {
    const { text } = this;
    if (text[start] !== '/' && text[start] !== '?' && text[start] !== '#') return { end: start, punctuated: start };
    let end = text[start] === '/' ? start + 1 : start, punctuated = end;
    for (let next = this.pathStep(start + 1); next !== -1; next = this.pathStep(next)) {
      punctuated = next;
      if (!'.,:;!?'.includes(text[next - 1])) end = next;
    }
    return { end, punctuated };
  }

  /** Where the URL whose `scheme` ends before `at` ends, or -1 for none */
  urlEnd(scheme: string, at: number): number {
    const { text } = this;
    if (scheme === 'mailto:') {
      if (!isNameCharacter(text[at]) || text[at] === '"') return -1;
      // A name can hold another mailto:, whose own name ends with it
      if (at < this.mailto.from || at >= this.mailto.nameEnd) {
        const from = at;
        while (isNameCharacter(text[at])) at++;
        this.mailto = { from, nameEnd: at, end: text[at] === '@' ? hostEnd(text, at + 1) : -1 };
      }
      return this.mailto.end;
    }
    if (!text.startsWith('//', at)) return -1;
    at += 2;
    let user = at;
    while (user < text.length && !'@/[]()'.includes(text[user]) && !isSpaceAt(text, user)) user++;
    let host = text[user] === '@' && user > at ? hostEnd(text, user + 1, { port: true }) : -1;
    if (host === -1) host = hostEnd(text, at, { port: true });
    if (host === -1) return -1;
    const { end, punctuated } = this.pathEnd(host);
    if (scheme === 'ftp:' || text[punctuated] !== ')') return end;
    // GFM §6.9: a ) at a URL's end is the text's only where it's one too many
    let past = punctuated;
    for (let open = parenthesisBalance(text.slice(at, punctuated)); open > 0 && text[past] === ')'; open--) past++;
    return past > punctuated ? past : end;
  }

  link(schema: string, index: number, lastIndex: number): BareLink {
    const raw = this.text.slice(index, lastIndex);
    return { schema, index, lastIndex, raw, text: raw, url: schema === 'mailto:' && !/^mailto:/i.test(raw) ? 'mailto:' + raw : raw };
  }

  /** The first URL at or after `start`, where a word starts: at `start`,
   *  or after a space or punctuation but a _ */
  private nextUrl(start: number): BareLink | undefined {
    const { text } = this;
    const schemes = /(?:mailto|https?|ftp):/gi;
    let from = start;
    schemes.lastIndex = start;
    for (let found = schemes.exec(text); found; found = schemes.exec(text)) {
      const { index } = found;
      if (index !== start) {
        const previous = characterBefore(text, index);
        if (previous < from || text[previous] === '_' || kindAt(text, previous) === Kind.Letter) {
          schemes.lastIndex = index + 1;
          continue;
        }
      }
      const scheme = found[0].toLowerCase();
      const end = this.urlEnd(scheme, index + scheme.length);
      if (end !== -1) return this.link(scheme, index, end);
      from = index + scheme.length;
    }
    return undefined;
  }

  /** The first email address at or after `start`, where a word starts: at
   *  `start`, or after a space, a quote, a ( or a < */
  private nextEmail(start: number): BareLink | undefined {
    const { text } = this;
    for (let at = text.indexOf('@', start); at !== -1; at = text.indexOf('@', at + 1)) {
      let from = at;
      while (from > start && isNameCharacter(text[from - 1])) from--;
      if (from > start && text[from - 1] !== '(' && !isSpaceAt(text, from - 1) && kindAt(text, from - 1) !== Kind.Separator) {
        // The word starts after a quote in it
        while (from < at && text[from] !== '"') from++;
      }
      const email = this.email(from, at);
      if (email) return email;
    }
    return undefined;
  }

  /** The email address whose name is from `from`, past its quotes, to the @
   *  at `at` */
  private email(from: number, at: number): BareLink | undefined {
    while (this.text[from] === '"') from++;
    const end = from < at ? hostEnd(this.text, at + 1, { topLevel: true }) : -1;
    return end === -1 ? undefined : this.link('mailto:', from, end);
  }

  /** The email address that starts right at `start`, or past its quotes */
  private emailAt(start: number): BareLink | undefined {
    let at = start;
    while (isNameCharacter(this.text[at])) at++;
    return this.text[at] === '@' ? this.email(start, at) : undefined;
  }

  all(): BareLink[] {
    const links: BareLink[] = [];
    let url = this.nextUrl(0);
    // The first found by a search of the text ahead, apart from one right at a
    // link's end, as undefined says there's none ahead to search for again
    let ahead = this.nextEmail(0);
    let email = ahead;
    while (url || email) {
      const link = !url || email && (email.index < url.index || email.index === url.index && email.lastIndex > url.lastIndex) ? email! : url;
      links.push(link);
      const start = link.lastIndex;
      if (url && url.index < start) url = this.nextUrl(start);
      // A word starts at a link's end too, where the search before had none,
      // as at the comma of mailto:a@b.com,c@d.com. No URL is missed so, as a
      // letter only comes after another URL, which is searched after anyway.
      if (ahead && ahead.index < start) ahead = this.nextEmail(start);
      email = this.emailAt(start) ?? ahead;
    }
    return links;
  }
}

/** Finds bare addresses, with the methods of markdown-it's linkify that its
 *  rules call */
export class LinkFinder {
  private last: Search | undefined;
  private readonly searches = new WeakMap<object, Search>();

  private search(text: string, reader?: object): Search {
    const last = reader ? this.searches.get(reader) : this.last;
    if (last?.source === text) return last;
    const search = new Search(text);
    if (reader) this.searches.set(reader, search);
    else this.last = search;
    return search;
  }

  /** The links in `text`, or null for none */
  match(text: string): BareLink[] | null {
    if (!this.pretest(text)) return null;
    const links = this.search(text).all();
    return links.length > 0 ? links : null;
  }

  test(text: string): boolean {
    return this.match(text) !== null;
  }

  /** Whether `text` may hold a link */
  pretest(text: string): boolean {
    return /[:@]/.test(text);
  }

  /**
   * The URL that starts at `index` in Markdown `text`, with its scheme, or
   * null. It ends before a backslash that ends its line, a hard break
   * (CommonMark §6.7), as the backslash's escape isn't read yet, but not an
   * escaped one, as in https://e.com/a\\
   *
   * What it found out of `text` is kept for `reader`, as an image's label is
   * read while the text around it is.
   */
  matchAtStart(text: string, index = 0, reader?: object): BareLink | null {
    const scheme = /^(?:mailto|https?|ftp):/i.exec(text.slice(index, index + 7))?.[0].toLowerCase();
    if (!scheme) return null;
    const search = this.search(text, reader);
    const end = search.urlEnd(scheme, index + scheme.length);
    if (end === -1) return null;
    if (text[end] === '\n' || endsAtCriticBreak(text, end)) {
      let backslashes = 0;
      while (text[end - 1 - backslashes] === '\\') backslashes++;
      // Found again without it, as what's text at a URL's end, as a period, is
      // before the backslash too
      if (backslashes % 2 === 1) {
        const line = new Search(text.slice(index, end - 1));
        const lineEnd = line.urlEnd(scheme, scheme.length);
        return lineEnd === -1 ? null : search.link(scheme, index, index + lineEnd);
      }
    }
    return search.link(scheme, index, end);
  }
}
