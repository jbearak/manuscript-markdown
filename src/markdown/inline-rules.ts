/**
 * What a paragraph's text holds, each by a rule: whether it's at the state's
 * `pos`, which the rule then moves past it, and, but where `silent`, its
 * tokens. A `silent` rule only says where it ends, as for the end of a link's
 * label (see skipToken in index.ts).
 *
 * These are markdown-it 14's rules (MIT license, see NOTICE.txt), but for a
 * bare URL's, and what a code span of spaces and HTML with no end are. VS
 * Code's preview runs some of them too (see host.ts), so they use only what
 * its markdown-it's state has.
 */
import { decodeHTML } from 'entities';
import type { StateInline } from './state-inline';
import type { Token } from './token';
import { commentEnds, htmlTagEnd } from './html';
import { isMdAsciiPunct, isSpace, isValidEntityCode, normalizeReference } from './text';
import { emphasis, strikethrough } from './emphasis';
import { parseLinkDestination, parseLinkLabel, parseLinkTitle } from './link-parts';

export type RuleInline = (state: StateInline, silent: boolean) => boolean;

// The characters a rule may start at, where plain text ends, each as 1, all
// of them ASCII
const RULE_STARTS = new Uint8Array(128);
for (const ch of '\n!#$%&*+-:<=>@[\\]^_`{}~') RULE_STARTS[ch.charCodeAt(0)] = 1;

const text: RuleInline = (state, silent) => {
  const { src, pos, posMax } = state;
  let end = pos;
  for (; end < posMax; end++) {
    const code = src.charCodeAt(end);
    if (code < 128 && RULE_STARTS[code]) break;
  }
  if (end === pos) return false;
  if (!silent) state.pending += src.slice(pos, end);
  state.pos = end;
  return true;
};

function pushLink(state: StateInline, href: string, address: string, markup: string): void {
  const open = state.push('link_open', 'a', 1);
  open.attrs = [['href', href]];
  state.push('text', '', 0).content = state.md.normalizeLinkText(address);
  const close = state.push('link_close', 'a', -1);
  open.markup = close.markup = markup;
  open.info = close.info = 'auto';
}

// For each state's text, where the last bare URL that no link can have ends,
// and how many were refused by there. A URL within it may still be a link's,
// so it's read too, but only up to a limit, as each can go on to the same end.
const refusedUrls = new WeakMap<StateInline, { src: string; end: number; count: number }>();
const MAX_REFUSED_IN_ONE = 32;

// The marks open after the first `at` of a list of delimiters, the last the
// innermost, each with whether it's the first of those written together, as
// one of the _s of __ is, how many of each marker, and how many of those
// written together last are open
interface OpenMarks { at: number; open: Array<{ marker: number; first: boolean }>; count: Record<number, number>; opened: number }
const openMarks = new WeakMap<StateInline['delimiters'], OpenMarks>();
/** The most marks that end emphasis around a URL, as 3 in ***a*** */
const MOST_CLOSED = 12;

/** The marks open where `state` is. One that ends emphasis closes those
 *  inside it too, as they pair with none after it. */
function openMarksIn({ delimiters }: StateInline): OpenMarks['open'] {
  let marks = openMarks.get(delimiters);
  if (!marks) openMarks.set(delimiters, marks = { at: 0, open: [], count: {}, opened: 0 });
  const { open, count } = marks;
  for (; marks.at < delimiters.length; marks.at++) {
    const { marker, token, ...can } = delimiters[marks.at], before = delimiters[marks.at - 1];
    if (before?.marker !== marker || before.token !== token - 1) marks.opened = 0;
    // Not one written together with it
    if (can.close && count[marker] > marks.opened) {
      for (let closed = open.pop()!; ; closed = open.pop()!) {
        count[closed.marker]--;
        if (closed.marker === marker) break;
      }
    } else if (can.open) {
      open.push({ marker, first: marker === 0x7E || marks.opened === 0 });
      count[marker] = (count[marker] ?? 0) + 1;
      marks.opened++;
    }
  }
  return open;
}

/** `url` without what ends emphasis around it: the marks at its end that
 *  match those open before it, from the innermost, as many as were written
 *  together, and any *s there, as markdown-it takes off. So not the _ of
 *  https://a.org/ann_ where none is open, or where it's in a __ or a ** that
 *  is. The punctuation before or between them is text too, as in
 *  *see https://a.org.* */
function withoutClosers(state: StateInline, url: string): string {
  if (!/[*_~]$/.test(url.slice(-1))) return url;
  const open = openMarksIn(state);
  let end = url.length;
  while (url[end - 1] === '*') end--;
  // The marks at its end, from the last, and where each starts
  const marks: number[] = [];
  for (let at = url.length; marks.length < MOST_CLOSED && marks.length < open.length;) {
    while (marks.length > 0 && '.,:;!?'.includes(url[at - 1])) at--;
    const size = url[at - 1] === '*' || url[at - 1] === '_' ? 1 : url.endsWith('~~', at) ? 2 : 0;
    if (size === 0) break;
    at -= size;
    marks.push(url.charCodeAt(at));
    const count = marks.length;
    if (at < end && open[open.length - count].first && marks.every((marker, k) => open[open.length - count + k].marker === marker)) end = at;
  }
  return end === url.length ? url : state.md.linkify.matchAtStart(url.slice(0, end))?.url ?? url.slice(0, end);
}

/** A bare URL, at the :// after its scheme, which is text so far. Here
 *  rather than among the text's tokens (see core-rules.ts), so that its _ or *
 *  is no emphasis. Not in a link's label, where one is no link, and the label's
 *  own brackets end it. */
const linkify: RuleInline = (state, silent) => {
  const { src, pos, md } = state;
  if (src.charCodeAt(pos) !== 0x3A /* : */ || silent || !md.options.linkify || state.linkLevel > 0 || !src.startsWith('//', pos + 1)) return false;
  // The end of the text so far, from the source, as reading it from
  // `pending`, which grows a piece at a time, would copy all of it. It ends
  // after an escape or a token, as in {++https://a.org++}.
  const scheme = /(?:^|[^a-z0-9.+-])(https?|ftp)$/i.exec(src.slice(pos - Math.min(state.pending.length, 6), pos))?.[1];
  if (!scheme) return false;
  const last = refusedUrls.get(state);
  const around = last?.src === src && pos < last.end ? last : undefined;
  if (around && around.count >= MAX_REFUSED_IN_ONE) return false;
  const link = md.linkify.matchAtStart(src, pos - scheme.length, state);
  if (!link) return false;
  const url = withoutClosers(state, link.url);
  const { length } = url;
  const href = md.normalizeLink(url);
  if (!md.validateLink(href)) {
    const end = pos - scheme.length + length;
    refusedUrls.set(state, { src, end: Math.max(end, around?.end ?? 0), count: (around?.count ?? 0) + 1 });
    return false;
  }
  state.pending = state.pending.slice(0, -scheme.length);
  pushLink(state, href, url, 'linkify');
  state.pos += length - scheme.length;
  return true;
};

const newline: RuleInline = (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x0A) return false;
  if (!silent) {
    // Two spaces before it make it a hard break
    const { pending } = state;
    let end = pending.length;
    while (end > 0 && pending.charCodeAt(end - 1) === 0x20) end--;
    state.pending = pending.slice(0, end);
    state.push(pending.length - end >= 2 ? 'hardbreak' : 'softbreak', 'br', 0);
  }
  state.pos++;
  while (state.pos < state.posMax && isSpace(state.src.charCodeAt(state.pos))) state.pos++;
  return true;
};

const escape: RuleInline = (state, silent) => {
  const { src, pos, posMax } = state;
  if (src.charCodeAt(pos) !== 0x5C /* \ */ || pos + 1 >= posMax) return false;
  const code = src.charCodeAt(pos + 1);
  if (code === 0x0A) {
    if (!silent) state.push('hardbreak', 'br', 0);
    state.pos += 2;
    while (state.pos < posMax && isSpace(src.charCodeAt(state.pos))) state.pos++;
    return true;
  }
  const next = src.charCodeAt(pos + 2);
  const pair = code >= 0xD800 && code <= 0xDBFF && pos + 2 < posMax && next >= 0xDC00 && next <= 0xDFFF;
  const end = pos + (pair ? 3 : 2);
  if (!silent) {
    const token = state.push('text_special', '', 0);
    token.markup = src.slice(pos, end);
    // A backslash before any but punctuation is text
    token.content = isMdAsciiPunct(code) ? src[pos + 1] : token.markup;
    token.info = 'escape';
  }
  state.pos = end;
  return true;
};

// For each state's text, where its runs of each number of backticks start
const backtickRuns = new WeakMap<StateInline, { src: string; runs: Map<number, number[]> }>();

/** Where the first run of exactly `length` backticks at or after `from`
 *  starts in the state's text, or -1. By an index of the runs, found once, as
 *  text is read ahead for a link's label, so in no order. */
export function nextBacktickRun(state: StateInline, length: number, from: number): number {
  const { src } = state;
  let found = backtickRuns.get(state);
  if (found?.src !== src) {
    const runs = new Map<number, number[]>();
    for (let at = src.indexOf('`'); at !== -1; at = src.indexOf('`', at)) {
      const start = at;
      while (src.charCodeAt(at) === 0x60) at++;
      const starts = runs.get(at - start);
      if (starts) starts.push(start);
      else runs.set(at - start, [start]);
    }
    backtickRuns.set(state, found = { src, runs });
  }
  const starts = found.runs.get(length) ?? [];
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle] < from) low = middle + 1;
    else high = middle;
  }
  return starts[low] ?? -1;
}

/** Code, or a run of backticks that no other as long ends, which is text */
const backticks: RuleInline = (state, silent) => {
  const { src, pos, posMax } = state;
  if (src.charCodeAt(pos) !== 0x60 /* ` */) return false;
  let start = pos;
  while (start < posMax && src.charCodeAt(start) === 0x60) start++;
  const markup = src.slice(pos, start);
  const close = nextBacktickRun(state, markup.length, start);
  if (close === -1 || close >= posMax) {
    if (!silent) state.pending += markup;
    state.pos = start;
    return true;
  }
  if (!silent) {
    const token = state.push('code_inline', 'code', 0);
    token.markup = markup;
    token.at = [pos, close + markup.length];
    // Its line ends are spaces, and one space at both ends isn't its text,
    // unless that's all spaces (CommonMark §6.1)
    const content = src.slice(start, close).replace(/\n/g, ' ');
    token.content = content.startsWith(' ') && content.endsWith(' ') && /[^ ]/.test(content) ? content.slice(1, -1) : content;
    // How many spaces are after each of its line ends, for export (see lineEndsOf in block-layout.ts)
    const lineEnds = src.slice(start, close).split('\n').slice(1).map(line => /^[ \t]*/.exec(line)![0].length);
    if (lineEnds.length > 0) token.meta = { lineEnds };
  }
  state.pos = close + markup.length;
  return true;
};

/** Where a link's or an image's address and title, in its parentheses, or
 *  its reference after its label, ends, or undefined where there's neither */
function linkTarget(state: StateInline, labelStart: number, labelEnd: number, image: boolean): { href: string; title: string; end: number; label?: string } | undefined {
  const { src, posMax: max, md } = state;
  const skipSpaces = (at: number) => {
    while (at < max && (isSpace(src.charCodeAt(at)) || src.charCodeAt(at) === 0x0A)) at++;
    return at;
  };
  let pos = labelEnd + 1;
  if (pos < max && src.charCodeAt(pos) === 0x28 /* ( */) {
    pos = skipSpaces(pos + 1);
    if (pos >= max) return undefined;
    let href = '';
    let title = '';
    const address = parseLinkDestination(src, pos, max);
    if (address.ok) {
      href = md.normalizeLink(address.str);
      if (md.validateLink(href)) pos = address.pos;
      else href = '';
    }
    if (address.ok || image) {
      const addressEnd = pos;
      pos = skipSpaces(pos);
      const part = parseLinkTitle(src, pos, max);
      if (pos < max && pos !== addressEnd && part.ok) {
        title = part.str;
        pos = skipSpaces(part.pos);
      }
    }
    if (pos < max && src.charCodeAt(pos) === 0x29 /* ) */) return { href, title, end: pos + 1 };
    // Not an address, so a [label] before a ( that's text
    if (image) return undefined;
    pos++;
  }

  const references: Record<string, { href: string; title: string } | undefined> | undefined = state.env.references;
  if (references === undefined) return undefined;
  let label = '';
  let end = labelEnd + 1;
  if (pos < max && src.charCodeAt(pos) === 0x5B /* [ */) {
    const close = parseLinkLabel(state, pos);
    if (close >= 0) {
      label = src.slice(pos + 1, close);
      end = close + 1;
    }
  }
  // [label][] and [label] name the text itself
  label ||= src.slice(labelStart, labelEnd);
  label = normalizeReference(label);
  const found = references[label];
  return found && { href: found.href, title: found.title, end, label };
}

const link: RuleInline = (state, silent) => {
  const { src, pos, posMax, md } = state;
  if (src.charCodeAt(pos) !== 0x5B /* [ */) return false;
  const labelEnd = parseLinkLabel(state, pos, true);
  if (labelEnd < 0) return false;
  const target = linkTarget(state, pos + 1, labelEnd, false);
  if (!target) return false;
  if (!silent) {
    // Its text is read in place, so its emphasis pairs within it
    state.pos = pos + 1;
    state.posMax = labelEnd;
    const open = state.push('link_open', 'a', 1);
    open.attrs = [['href', target.href]];
    if (target.title) open.attrs.push(['title', target.title]);
    // What's after its text's ], as written, for export (see linkTail in
    // md-to-docx-parse.ts), and the definition that's from
    open.meta = { tail: src.slice(labelEnd + 1, target.end), definition: target.label };
    open.at = [pos, pos + 1];
    state.linkLevel++;
    md.inline.tokenize(state);
    state.linkLevel--;
    state.push('link_close', 'a', -1).at = [labelEnd, target.end];
  }
  state.pos = target.end;
  state.posMax = posMax;
  return true;
};

const image: RuleInline = (state, silent) => {
  const { src, pos, md } = state;
  if (src.charCodeAt(pos) !== 0x21 /* ! */ || src.charCodeAt(pos + 1) !== 0x5B /* [ */) return false;
  const labelEnd = parseLinkLabel(state, pos + 1, false);
  if (labelEnd < 0) return false;
  const target = linkTarget(state, pos + 2, labelEnd, true);
  if (!target) return false;
  if (!silent) {
    const content = src.slice(pos + 2, labelEnd);
    const children: Token[] = [];
    md.inline.parse(content, md, state.env, children);
    const token = state.push('image', 'img', 0);
    token.at = [pos, target.end];
    // Its alt is its children's text, once they're written (see renderer.ts)
    token.attrs = [['src', target.href], ['alt', '']];
    if (target.title) token.attrs.push(['title', target.title]);
    token.children = children;
    token.content = content;
    if (target.label !== undefined) token.meta = { reference: src.slice(pos, target.end), definition: target.label };
  }
  state.pos = target.end;
  return true;
};

const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
// eslint-disable-next-line no-control-regex
const ADDRESS_RE = /^[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^<>\x00-\x20]*$/;

/** An address in < and > */
const autolink: RuleInline = (state, silent) => {
  const { src, pos, posMax, md } = state;
  if (src.charCodeAt(pos) !== 0x3C /* < */) return false;
  let end = pos + 1;
  while (end < posMax && src.charCodeAt(end) !== 0x3E /* > */) if (src.charCodeAt(end++) === 0x3C) return false;
  if (end >= posMax) return false;
  const address = src.slice(pos + 1, end);
  const url = ADDRESS_RE.test(address) ? address : EMAIL_RE.test(address) ? 'mailto:' + address : undefined;
  if (url === undefined) return false;
  const href = md.normalizeLink(url);
  if (!md.validateLink(href)) return false;
  if (!silent) pushLink(state, href, address, 'autolink');
  state.pos = end + 1;
  return true;
};

/** What ends the HTML that looks for its end over all the text after it, each
 *  found once for a state's text: where the next of each is, as found last
 *  from where, and each comment's end */
interface HtmlEnds {
  src: string;
  next: Map<string, { from: number; at: number }>;
  comments?: Int32Array;
}
const htmlEnds = new WeakMap<StateInline, HtmlEnds>();

/** Where the tag, comment or the like at `pos` ends, or -1. Each of many
 *  comments or instructions with no end, as 1<?<3 has, would read all the
 *  text after it again. */
function htmlEnd(state: StateInline, pos: number): number {
  const { src } = state;
  let ends = htmlEnds.get(state);
  if (ends?.src !== src) htmlEnds.set(state, ends = { src, next: new Map() });
  const { next } = ends;
  const past = (close: string, from: number) => {
    let found = next.get(close);
    if (!found || from < found.from || found.at !== -1 && from > found.at) next.set(close, found = { from, at: src.indexOf(close, from) });
    return found.at === -1 ? -1 : found.at + close.length;
  };
  if (src.startsWith('<?', pos)) return past('?>', pos + 2);
  if (!src.startsWith('<!', pos) || src.startsWith('<!-->', pos) || src.startsWith('<!--->', pos)) return htmlTagEnd(src, pos);
  if (src.startsWith('<!--', pos)) {
    const end = (ends.comments ??= commentEnds(src))[pos + 4];
    return end === -1 ? -1 : end + 3;
  }
  if (src.startsWith('<![CDATA[', pos)) return past(']]>', pos + 9);
  return /[A-Za-z]/.test(src[pos + 2] ?? '') ? past('>', pos + 3) : -1;
}

const htmlInline: RuleInline = (state, silent) => {
  const { src, pos, posMax, md } = state;
  if (src.charCodeAt(pos) !== 0x3C /* < */ || !md.options.html || pos + 2 >= posMax || !/[a-z!?/]/i.test(src[pos + 1])) return false;
  const end = htmlEnd(state, pos);
  if (end === -1) return false;
  if (!silent) {
    const tag = src.slice(pos, end);
    const token = state.push('html_inline', '', 0);
    token.content = tag;
    token.at = [pos, end];
    // A bare address in HTML's link is none
    if (/^<a[>\s]/i.test(tag)) state.linkLevel++;
    if (/^<\/a\s*>/i.test(tag)) state.linkLevel--;
  }
  state.pos = end;
  return true;
};

const ENTITY_RE = /&(?:#(?:[xX]([a-fA-F0-9]{1,6})|([0-9]{1,7}))|[a-zA-Z][a-zA-Z0-9]{1,31});/y;

/** A character reference, as &amp; or &#38; */
const entity: RuleInline = (state, silent) => {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x26 /* & */) return false;
  ENTITY_RE.lastIndex = pos;
  const match = ENTITY_RE.exec(src);
  if (!match) return false;
  const [markup, hex, decimal] = match;
  let content: string;
  if (hex || decimal) {
    const code = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
    content = isValidEntityCode(code) ? String.fromCodePoint(code) : '\uFFFD';
  } else {
    content = decodeHTML(markup);
    // No name HTML has
    if (content === markup) return false;
  }
  if (!silent) {
    const token = state.push('text_special', '', 0);
    token.content = content;
    token.markup = markup;
    token.info = 'entity';
  }
  state.pos += markup.length;
  return true;
};

export { backticks, htmlInline, image, linkify };

/** Each rule, in the order they're tried, with the characters it starts at.
 *  The text rule comes first, as it reads up to where another may start. */
export const INLINE_RULES: Array<[name: string, read: RuleInline, starts?: string]> = [
  ['text', text],
  ['linkify', linkify, ':'],
  ['newline', newline, '\n'],
  ['escape', escape, '\\'],
  ['backticks', backticks, '`'],
  ['strikethrough', strikethrough, '~'],
  ['emphasis', emphasis, '*_'],
  ['link', link, '['],
  ['image', image, '!'],
  ['autolink', autolink, '<'],
  ['html_inline', htmlInline, '<'],
  ['entity', entity, '&'],
];
