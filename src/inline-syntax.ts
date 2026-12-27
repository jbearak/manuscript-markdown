// Where Manuscript Markdown's inline syntax starts and ends, as the preview
// and Word export both read it. Each reader takes the inline state and an
// offset and gives the span there, or undefined for none; each side's rule
// makes its own tokens of it (see manuscript-markdown-plugin.ts and
// md-to-docx.ts). A span that one side read and the other didn't showed
// one thing in the preview and wrote another to Word, so neither side reads
// these spans any other way (see syntax-parity.test.ts).
import { revisionHeaderAt, type RevisionMetadata } from './revision-metadata';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import { normalizeReference } from 'markdown-it/lib/common/utils.mjs';
import { isCaptionLabelId, tableCaptionSource } from './captions';
import { citationEnd, crossRefAt, type CrossRefSource } from './citation-syntax';
import { criticCloserSearchOf, RESOLVED_MARKER, resolvedMarkerAt } from './critic-markup';

type InlineState = Pick<StateInline, 'src' | 'posMax'>;

/** A CriticMarkup span, a comment range's marker or a comment's body with
 *  an ID. Offsets are in the state's text; `contentStart` to `contentEnd`
 *  is the text between the span's opener and closer, and `end` is just
 *  past its closer, or past a change's credit right after it. */
export type CriticSpan =
  | { kind: 'addition' | 'deletion' | 'highlight'; metadata?: RevisionMetadata; contentStart: number; contentEnd: number; end: number }
  /** `separator` is where the first ~> is, which splits the old text from the new */
  | { kind: 'substitution'; metadata?: RevisionMetadata; contentStart: number; separator: number; contentEnd: number; end: number }
  /** `id` for {#id>>...<<}, the body of the comment whose range {#id} and
   *  {/id} mark; `resolved` for one with {x} right before it, where the span
   *  then starts */
  | { kind: 'comment'; id?: string; resolved?: true; contentStart: number; contentEnd: number; end: number }
  /** `id` as the comment's: a caption's label, as {#fig-map}, which no
   *  comment's range has (see captions.ts), gets a # before it, so it marks
   *  no range */
  | { kind: 'range_start'; id: string; end: number }
  | { kind: 'range_end'; id: string; end: number };

const ID_CHAR_RE = /[a-zA-Z0-9_-]/;

function idEnd(src: string, from: number, max: number): number {
  let end = from;
  while (end < max && ID_CHAR_RE.test(src.charAt(end))) end++;
  return end;
}

/** A note reference in Markdown or the source text of an HTML cell.
 *  Stop at the first non-label character so a run of [^[^[^ takes linear time. */
export function footnoteRefAt(src: string, start: number, max = src.length): { label: string; end: number } | undefined {
  if (start + 2 >= max || !src.startsWith('[^', start)) return undefined;
  const end = idEnd(src, start + 2, max);
  if (end >= max || end === start + 2 || src[end] !== ']') return undefined;
  return { label: src.slice(start + 2, end), end: end + 1 };
}

/** A tracked change can use the paper's reference links. Keep its notes
 * as notes even when a blockquote defines a link named ^n, which would
 * turn [text][^n] into a single link before the note reader sees it.
 * Shadow just those labels for this change, without copying every link. */
export function referencesInChange(src: string, references?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!references) return;
  let local: Record<string, unknown> | undefined;
  for (let at = src.indexOf('[^'); at !== -1; at = src.indexOf('[^', at + 2)) {
    const note = footnoteRefAt(src, at);
    if (!note) continue;
    const key = normalizeReference('^' + note.label);
    if (references[key]) (local ??= Object.create(references))[key] = undefined;
  }
  return local ?? references;
}

/** The CriticMarkup span, range marker or comment body with an ID at
 *  `start`, which ends by the state's posMax. A comment's closer is the
 *  <<} that matches its opener, past those of its replies. */
export function criticSpanAt(state: InlineState, start: number): CriticSpan | undefined {
  const { src, posMax: max } = state;
  if (src.charCodeAt(start) !== 0x7B /* { */) return undefined;
  if (resolvedMarkerAt(src, start)) {
    const comment = criticSpanAt(state, start + RESOLVED_MARKER.length);
    return comment?.kind === 'comment' ? { ...comment, resolved: true } : undefined;
  }
  const closers = criticCloserSearchOf(state);
  const marker = src.slice(start + 1, start + 3);
  const closed = (closerAt: number) => closerAt !== -1 && closerAt + 3 <= max;
  // A change's credit, {@Name (date)} right after its closer, is part of it
  const change = (contentEnd: number) => {
    const header = marker === '==' ? undefined : revisionHeaderAt(src, contentEnd + 3);
    return header && header.end <= max ? { end: header.end, metadata: header.metadata } : { end: contentEnd + 3 };
  };
  if (marker === '++' || marker === '--' || marker === '==') {
    const contentEnd = closers.next(marker + '}', start + 3);
    if (!closed(contentEnd)) return undefined;
    const kind = marker === '++' ? 'addition' : marker === '--' ? 'deletion' : 'highlight';
    return { kind, contentStart: start + 3, contentEnd, ...change(contentEnd) };
  }
  if (marker === '~~') {
    const contentEnd = closers.next('~~}', start + 3);
    if (!closed(contentEnd)) return undefined;
    // Only CriticMarkup with a ~> in it, before its closer
    const separator = closers.next('~>', start + 3);
    if (separator === -1 || separator >= contentEnd) return undefined;
    return { kind: 'substitution', contentStart: start + 3, separator, contentEnd, ...change(contentEnd) };
  }
  if (marker === '>>') {
    const contentEnd = closers.matching(start + 3);
    if (!closed(contentEnd)) return undefined;
    return { kind: 'comment', contentStart: start + 3, contentEnd, end: contentEnd + 3 };
  }
  const sign = src.charAt(start + 1);
  if (sign !== '#' && sign !== '/') return undefined;
  const end = idEnd(src, start + 2, max);
  if (end === start + 2) return undefined;
  const id = src.slice(start + 2, end);
  if (sign === '#' && end + 1 < max && src.charAt(end) === '>' && src.charAt(end + 1) === '>') {
    const contentEnd = closers.matching(end + 2);
    if (!closed(contentEnd)) return undefined;
    return { kind: 'comment', id, contentStart: end + 2, contentEnd, end: contentEnd + 3 };
  }
  if (end >= max) return undefined;
  if (src.charAt(end) !== '}') {
    // An extended table label is still one marker. Only try the last
    // opening brace, so a line of incomplete labels is scanned once.
    if (sign === '#' && id.startsWith('tbl-') && max === src.length && closers.next('{', end) < 0
      && tableCaptionSource(src)?.label === id) return { kind: 'range_start', id: '#' + id, end: max };
    return undefined;
  }
  if (sign === '/') return { kind: 'range_end', id, end: end + 1 };
  return { kind: 'range_start', id: isCaptionLabelId(id) ? '#' + id : id, end: end + 1 };
}

/** A format highlight, ==text==, with the color its {color} after it
 *  names, if any: an identifier that doesn't start or end with a -, so the
 *  { of CriticMarkup after the highlight, as {--x--}, isn't one. */
export interface FormatHighlightSpan {
  contentStart: number;
  contentEnd: number;
  color?: string;
  end: number;
}

const COLOR_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Whether the == at `at` is a {=='s, whose { no backslash escapes, so
 *  that \{==x==\} is a {, the highlighted x and a }, as import writes
 *  Word's literal braces around a highlight */
export function opensCriticHighlight(src: string, at: number): boolean {
  if (src.charCodeAt(at - 1) !== 0x7B /* { */) return false;
  let slashes = 0;
  while (src.charCodeAt(at - 2 - slashes) === 0x5C /* \ */) slashes++;
  return slashes % 2 === 0;
}

/**
 * Where the critic highlight that the {== at `at` (its ==) opens in a
 * format highlight ends: just past the ==} that closes it, once each {== in
 * it is closed in turn, or -1 if none does before `max`. Each {=='s end is
 * kept in `ends`, for the text and `max`, so a search from each == before
 * a {== that never closes doesn't read the rest of the text again.
 */
function criticHighlightEnd(src: string, at: number, max: number, ends: Map<number, number>): number {
  const known = ends.get(at);
  if (known !== undefined) return known;
  // The {=='s still open, innermost last
  const open = [at];
  let pos = at + 2;
  while (open.length > 0) {
    if (pos >= max - 1) {
      // None closes, nor any that holds it
      for (const opener of open) ends.set(opener, -1);
      return -1;
    }
    if (src.charCodeAt(pos) === 0x3D /* = */ && src.charCodeAt(pos + 1) === 0x3D /* = */) {
      if (opensCriticHighlight(src, pos)) {
        const end = ends.get(pos);
        if (end === undefined) {
          open.push(pos);
          pos += 2;
        } else {
          pos = end === -1 ? max : end;
        }
        continue;
      }
      // Its closing ==}
      if (pos + 2 < max && src.charCodeAt(pos + 2) === 0x7D /* } */) {
        ends.set(open.pop()!, pos + 3);
        pos += 3;
        continue;
      }
    }
    pos++;
  }
  return ends.get(at)!;
}

/** The offsets of the ==s in `src` that a format highlight's search for its
 *  closing == stops at: each but one with a } right after it, though one
 *  that opens a critic highlight stops it */
function unbracedEquals(src: string): number[] {
  const at: number[] = [];
  for (let k = src.indexOf('=='); k !== -1; k = src.indexOf('==', k + 1)) {
    if (src.charCodeAt(k + 2) !== 0x7D /* } */ || opensCriticHighlight(src, k)) at.push(k);
  }
  return at;
}

/** The first == at or after `from` that a format highlight's search for its
 *  closing == stops at, of `unbraced` (see unbracedEquals), or one right
 *  before `max`, whose } is past it, or `max` if none is */
function nextUnbracedEquals(src: string, from: number, max: number, unbraced: number[]): number {
  let lo = 0;
  let hi = unbraced.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (unbraced[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  let next = lo < unbraced.length && unbraced[lo] + 1 < max ? unbraced[lo] : max;
  const last = max - 2;
  if (last >= from && last < next && src.charCodeAt(last) === 0x3D /* = */ && src.charCodeAt(last + 1) === 0x3D /* = */) next = last;
  return next;
}

/** The closing == of a format highlight whose text starts at `from`: the
 *  first == outside the critic highlights in it, each {== opening one that
 *  its ==} closes (see criticHighlightEnd), or -1 if none is before `max`.
 *  An == right before a } closes none, so \{==x==} is text, its { escaped:
 *  the search goes on to the next == (see nextUnbracedEquals), which
 *  `unbraced` gives, found once for the text, as reading on past each ==}
 *  read the rest of the text again for each == before it, as in ==}
 *  repeated. Import writes a } right after a highlight's closing == as \}. */
function closingHighlightMarker(src: string, from: number, max: number, ends: Map<number, number>, unbraced: () => number[]): number {
  let pos = from;
  while (pos < max - 1) {
    if (src.charCodeAt(pos) === 0x3D /* = */ && src.charCodeAt(pos + 1) === 0x3D /* = */) {
      if (!opensCriticHighlight(src, pos)) {
        if (pos + 2 >= max || src.charCodeAt(pos + 2) !== 0x7D /* } */) return pos;
        pos = nextUnbracedEquals(src, pos + 2, max, unbraced());
        continue;
      }
      pos = criticHighlightEnd(src, pos, max, ends);
      if (pos === -1) return -1;
      continue;
    }
    pos++;
  }
  return -1;
}

// What a format highlight's search finds in a state's text, found once for
// it: the ends of its critic highlights, for each posMax, and its ==s
const highlightSearches = new WeakMap<object, { src: string; endsByMax: Map<number, Map<number, number>>; unbraced?: number[] }>();

/** The format highlight at `start`, which ends by the state's posMax. The
 *  == of a {== is CriticMarkup's, which opens none, and in a highlight
 *  opens a critic highlight, read past to the ==} that closes it. */
export function formatHighlightAt(state: InlineState, start: number): FormatHighlightSpan | undefined {
  const { src, posMax: max } = state;
  if (start + 2 >= max || src.charCodeAt(start) !== 0x3D /* = */ || src.charCodeAt(start + 1) !== 0x3D /* = */) return undefined;
  if (opensCriticHighlight(src, start)) return undefined;
  let memo = highlightSearches.get(state);
  if (!memo || memo.src !== src) highlightSearches.set(state, memo = { src, endsByMax: new Map() });
  let ends = memo.endsByMax.get(max);
  if (!ends) memo.endsByMax.set(max, ends = new Map());
  const search = memo;
  const contentEnd = closingHighlightMarker(src, start + 2, max, ends, () => search.unbraced ??= unbracedEquals(src));
  if (contentEnd === -1) return undefined;
  let end = contentEnd + 2;
  let color: string | undefined;
  // The {x} of a resolved comment right after it is no color
  if (end < max && src.charCodeAt(end) === 0x7B /* { */ && !resolvedMarkerAt(src, end)) {
    const closeBrace = src.indexOf('}', end + 1);
    if (closeBrace !== -1 && closeBrace < max && COLOR_RE.test(src.slice(end + 1, closeBrace))) {
      color = src.slice(end + 1, closeBrace);
      end = closeBrace + 1;
    }
  }
  return { contentStart: start + 2, contentEnd, color, end };
}

/** Whether `state` reads a link's text, or a change's or a comment's range in
 *  one, whose own parse has it in its env */
export function inLinkText(state: StateInline): boolean {
  // markdown-it's types leave out linkLevel
  return (state as StateInline & { linkLevel: number }).linkLevel > 0 || state.env?.inLinkText === true;
}

/** Where the citation at `start` ends: the offset of its ], or -1 for
 *  none (see citationEnd), which ends by the state's posMax.
 *
 *  `inLinkLabel` is whether one is read where markdown-it scans a link's
 *  label, which it alone does silently. A token that takes a [ in the label
 *  ends it, so the link around the citation is lost, as in [see [@a]](u).
 *  The preview doesn't read one there, so the link stays and shows the
 *  citation as its text. Export does: Word keeps a citation's field, and its
 *  entry in the bibliography, but not in a link, whose hyperlink import
 *  would take it out of, so the link's brackets are text. The one place the
 *  two read differently (see syntax-parity.test.ts). Neither reads one with
 *  a prefix right before a note's reference in a link's text, which stays
 *  the link's. */
export function citationSpanAt(state: StateInline, start: number, silent: boolean, inLinkLabel: boolean): number {
  if (silent && !inLinkLabel || start + 2 >= state.posMax) return -1;
  const end = citationEnd(state, start, silent || inLinkText(state));
  return end !== -1 && end < state.posMax ? end : -1;
}

/** The cross-reference at `start` (see crossRefAt). As a citation, none
 *  with brackets where markdown-it scans a link's label. */
export function crossRefSpanAt(state: StateInline, start: number, silent: boolean): CrossRefSource | undefined {
  if (silent && state.src.charCodeAt(start) === 0x5B /* [ */) return undefined;
  return crossRefAt(state, start);
}

/** A value's shortcode, as `{{< var m1.age.est digits=2 >}}` or a table
 *  cell's, as `{{< cell Results.B2 >}}`: which of the two it is, its key,
 *  its options and the offset past its `>}}`. See values.ts. */
export interface ValueSpan { shortcode: ValueShortcode; key: string; options: Record<string, string>; end: number }

/** A value's shortcode's name: `var` for a key a file gives, `cell` for a
 *  table cell by its address */
export type ValueShortcode = 'var' | 'cell';

const VALUE_KEY_CHAR_RE = /[A-Za-z0-9_.-]/;
const VALUE_OPTION_CHAR_RE = /[A-Za-z0-9_.-]/;

/**
 * The value shortcode at `start`, which ends by `max`: `{{<`, optional
 * spaces or tabs, as Quarto reads `{{<var n>}}`, `var` or `cell`, spaces
 * or tabs, a key, options as `name=value`, then
 * optional spaces or tabs and `>}}`, all on one line. A key is letters,
 * digits, `_`, `-` and `.`, not starting or ending with `.`, none of which
 * is syntax anywhere a shortcode can be, as a table's cell or a tracked
 * change (values.ts gives a file's other characters in names as `_`). An
 * option's name and value are of the key's characters, each name once. A backslash before the first { makes it text, which
 * markdown-it's escape rule reads before this does.
 *
 * Linear time: it reads forward once from `start`, and none of the
 * characters it reads before failing can start another shortcode.
 */
export function valueSpanAt(src: string, start: number, max = src.length): ValueSpan | undefined {
  if (!src.startsWith('{{<', start)) return undefined;
  let at = start + 3;
  const blanks = (): number => { const from = at; while (at < max && (src[at] === ' ' || src[at] === '\t')) at++; return at - from; };
  blanks();
  const shortcode: ValueShortcode | undefined = src.startsWith('var', at) ? 'var' : src.startsWith('cell', at) ? 'cell' : undefined;
  if (!shortcode) return undefined;
  at += shortcode.length;
  if (blanks() === 0) return undefined;
  const from = at;
  while (at < max && VALUE_KEY_CHAR_RE.test(src[at])) at++;
  const key = src.slice(from, at);
  if (!key || key.startsWith('.') || key.endsWith('.')) return undefined;
  const options: Record<string, string> = {};
  for (;;) {
    const gap = blanks();
    if (src.startsWith('>}}', at) && at + 3 <= max) return { shortcode, key, options, end: at + 3 };
    if (gap === 0) return undefined;
    const nameFrom = at;
    while (at < max && VALUE_OPTION_CHAR_RE.test(src[at])) at++;
    if (at === nameFrom || src[at] !== '=') return undefined;
    const name = src.slice(nameFrom, at++);
    // An option given twice is two instructions, neither surely meant
    if (Object.hasOwn(options, name)) return undefined;
    const valueFrom = at;
    while (at < max && VALUE_OPTION_CHAR_RE.test(src[at])) at++;
    if (at === valueFrom) return undefined;
    options[name] = src.slice(valueFrom, at);
  }
}

/** A page break, Quarto's shortcode, as import writes one */
export const PAGE_BREAK = '{{< pagebreak >}}';

/** Why a page break's shortcode is text where it isn't alone in a paragraph
 *  at the top level, which each side finds once it has the paragraph */
export const PAGE_BREAK_PROBLEM = 'It\'s a page break only on a line of its own, with a blank line before and after it, and not in a list, quote, table or note.';

const PAGE_BREAK_AT_RE = /\{\{<[ \t]*pagebreak[ \t]*>\}\}/y;

/** The end of the page break's shortcode at `start`, before `max`, with the
 *  blanks Quarto allows in one, or undefined where there's none */
export function pageBreakEnd(src: string, start: number, max = src.length): number | undefined {
  PAGE_BREAK_AT_RE.lastIndex = start;
  return PAGE_BREAK_AT_RE.test(src) && PAGE_BREAK_AT_RE.lastIndex <= max ? PAGE_BREAK_AT_RE.lastIndex : undefined;
}

/** Where the shortcode that `{{<` at `start` opens closes: the line's first
 *  >}}, within a shortcode's reach, before any { or } that may start other
 *  syntax, as a tracked change, which it leaves to read, so a run of {{<
 *  scans each once. Or -1, and where the scan stopped. */
function shortcodeClose(src: string, start: number, max: number): { close: number; stop: number; limit: number } {
  const limit = Math.min(max, start + 1000);
  for (let i = start + 3; i < limit; i++) {
    const c = src[i];
    if (c === '\n' || c === '\r' || c === '{' || c === '}') return { close: -1, stop: i, limit };
    if (i + 3 <= limit && src.startsWith('>}}', i)) return { close: i, stop: i, limit };
  }
  return { close: -1, stop: limit, limit };
}

/** The end of the shortcode of any name at `start`, before `max`, or
 *  undefined where its line doesn't close one, for a count of words, which
 *  counts one as a word (see word-tally.ts) */
export function shortcodeEnd(src: string, start: number, max = src.length): number | undefined {
  if (!src.startsWith('{{<', start)) return undefined;
  const { close } = shortcodeClose(src, start, max);
  return close < 0 ? undefined : close + 3;
}

/** What Quarto's include shortcode, all of `text`, as
 *  `{{< include methods.md >}}`, has after its name, and where that starts,
 *  or undefined where `text` isn't one. parseEmbedDirective reads it. */
export function includeShortcode(text: string): { body: string; start: number } | undefined {
  const open = /^\{\{<[ \t]*include[ \t]+/.exec(text);
  if (!open || shortcodeClose(text, 0, text.length).close !== text.length - 3) return undefined;
  return { body: text.slice(open[0].length, -3), start: open[0].length };
}

/** What to write in place of a shortcode of Quarto's that isn't read */
const INSTEAD: Record<string, string> = {
  embed: ' Save the notebook\'s figure or table to a file, and add that.',
  meta: ' To show a value from a file, write `{{< var key >}}`.',
};

/** A shortcode that isn't a value's, in text, which shows as written, with
 *  why: an include or a page break that isn't read as one here, or one of
 *  Quarto's or an extension's that never is, named in `words` */
function otherShortcode(end: number, name: string, words: string[]): ValueNearMiss | undefined {
  if (name === 'include') {
    if (words[0] !== name) return { end, message: 'It isn\'t read: a shortcode\'s name is lower case, as `include`.' };
    return { end, message: words.length < 2 ? 'It names no file to include.' : 'It includes a file only on a line of its own, not in a quote or a table, in a document saved as a file.' };
  }
  if (name === 'pagebreak') return { end, message: 'A page break is written `' + PAGE_BREAK + '`.', fix: PAGE_BREAK };
  if (!/^[a-z][\w-]*$/.test(name)) return undefined;
  return { end, message: 'The `' + words[0] + '` shortcode isn\'t supported, so it shows as typed.' + (Object.hasOwn(INSTEAD, name) ? INSTEAD[name] : '') };
}

/** Text that is nearly a value's shortcode but isn't one (see
 *  valueNearMissAt): the offset past its `>}}`, why it isn't read, and the
 *  shortcode it may have meant, where one would be read */
export interface ValueNearMiss { end: number; message: string; fix?: string }

/**
 * Text at `start`, before `max`, that a writer meant as a value's
 * shortcode but valueSpanAt doesn't read: `{{<`, `var` or `cell` in any
 * case, and a `>}}` later on the line, as `{{< VAR n >}}`,
 * `{{< var (Intercept).estimate >}}` (broom's term as written) or
 * `{{< var n digits="2" >}}`, with no { or } inside. The preview and
 * export show it as text, with the reason, so a typo is never silent. So
 * does any other shortcode there (see otherShortcode). Only
 * where valueSpanAt reads none. Each { or } ends the scan, so text of many
 * `{{<` takes linear time.
 */
/** A var or cell shortcode from `start` that its line, or a brace, ends
 *  before any >}}, as `{{< var n >}` or `{{< var n`, which reads as text.
 *  Its span is the name, the key, any name=value options and the closing
 *  it has, a > and up to two }, so text after it, as `See **note**.`,
 *  stays text to read */
function unfinishedAt(src: string, start: number, stop: number, limit: number): ValueNearMiss | undefined {
  // Not where a { starts other syntax inside it, as a tracked change
  if (src[stop] === '{') return undefined;
  let at = start + 3;
  const blanks = () => { while (at < stop && (src[at] === ' ' || src[at] === '\t')) at++; };
  const word = (fits: (text: string) => boolean): string | undefined => {
    const from = at;
    let to = from;
    while (to < stop && src[to] !== ' ' && src[to] !== '\t' && src[to] !== '>') to++;
    const text = src.slice(from, to);
    if (!text || !fits(text)) return undefined;
    at = to;
    return text;
  };
  blanks();
  const name = word(text => text === 'var' || text === 'cell');
  if (!name) return undefined;
  blanks();
  const key = word(() => true);
  if (!key) return undefined;
  const words = [name, key];
  let end = at;
  for (;;) {
    blanks();
    const option = word(text => /^[A-Za-z0-9_.-]+=/.test(text));
    if (!option) break;
    words.push(option);
    end = at;
  }
  if (src[at] === '>') end = ++at;
  blanks();
  // A closing } ends the scan, as `{{< cell B2 }}`
  if (at === stop) {
    end = stop;
    while (src[end] === '}' && end < stop + 2 && end < limit) end++;
  }
  const fix = '{{< ' + words.join(' ') + ' >}}';
  const fixed = valueSpanAt(fix, 0);
  return { end, message: 'It isn\'t read as a value: it isn\'t closed with `>}}`.', ...(fixed && fixed.end === fix.length ? { fix } : {}) };
}

export function valueNearMissAt(src: string, start: number, max = src.length): ValueNearMiss | undefined {
  if (!src.startsWith('{{<', start)) return undefined;
  const { close, stop, limit } = shortcodeClose(src, start, max);
  if (close < 0) return unfinishedAt(src, start, stop, limit);
  // Words, a quoted one with its spaces, as `"age 18-24"`
  const words = src.slice(start + 3, close).match(/[^ \t"']*(?:"[^"]*"|'[^']*')[^ \t]*|[^ \t]+/g) ?? [''];
  const name = words[0].toLowerCase();
  const end = close + 3;
  if (name !== 'var' && name !== 'cell') return otherShortcode(end, name, words);
  if (words.length < 2) return { end, message: 'It names no key, so it isn\'t read as a value.' };
  const reasons: string[] = [];
  if (words[0] !== name) reasons.push('a shortcode\'s name is lower case, as `' + name + '`');
  // A name's other characters, as values.ts gives them in keys
  const unquoted = /^(["'])(.*)\1$/.exec(words[1])?.[2];
  if (unquoted !== undefined) reasons.push('a key isn\'t in quotes');
  const written = unquoted ?? words[1];
  const key = written.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+|\.+$/g, dots => '_'.repeat(dots.length));
  if (key !== written) reasons.push('a key has only letters, digits, `_`, `.` and `-`, other characters as `_`, as `' + key + '`');
  const options = words.slice(2).map(option => option.replace(/^([A-Za-z0-9_.-]+)=(["'])(.*)\2$/, (_, optionName: string, _quote: string, value: string) => optionName + '=' + value));
  if (options.some((option, i) => option !== words[i + 2])) reasons.push('an option\'s value isn\'t in quotes');
  // An option given twice, which no fix can choose between
  const names = options.map(option => option.split('=')[0]);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) return { end, message: 'It isn\'t read as a value: `' + twice + '=` is given twice. Keep one.' };
  const fix = '{{< ' + [name, key, ...options].join(' ') + ' >}}';
  const fixed = valueSpanAt(fix, 0);
  if (!reasons.length || !fixed || fixed.end !== fix.length) {
    return { end, message: 'It isn\'t read as a value: a key and each option\'s name and value have only letters, digits, `_`, `.` and `-`, as `{{< var age.estimate digits=2 >}}`.' };
  }
  return { end, message: 'It isn\'t read as a value: ' + reasons.join('; ') + '.', fix };
}
