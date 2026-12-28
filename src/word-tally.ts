import { criticSpanStarts } from './critic-markup';
import { type CodeRegion, mergeRegions } from './code-regions';
import { frontmatterRange, parseFrontmatter } from './frontmatter';
import { type CriticSpan, criticSpanAt, shortcodeEnd } from './inline-syntax';
import { isEscapedAt } from './math-delimiters';
import { normalizeNewlines } from './newlines';
import { uncountedRegions } from './uncounted-text';

// How words are counted, for the status bar (wordcount.ts), and by section for
// its hover and the CLI's --word-count (section-word-counts.ts), which hold no
// count of their own.

// A count is of a text's words below its frontmatter, but those of tables,
// figures, captions and HTML comments (see uncounted-text.ts), and a shortcode, as
// {{< var n digits=1 >}}, is one word. The status bar counts the whole
// document again after each edit, so a text that can hold no such part isn't
// parsed. The count with changes accepted reads no CriticMarkup of its own:
// the spans are those preprocessing reads for the preview and Word export
// (see criticSpanStarts), each read with criticSpanAt (see inline-syntax.ts),
// and a text with no opener costs one more regex test.

/** Whether `c` is a character /\s/ matches */
function isSpace(c: number): boolean {
  if (c <= 0x20) return c === 0x20 || (c >= 0x09 && c <= 0x0D);
  if (c < 0xA0) return false;
  return c === 0xA0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200A) || c === 0x2028
    || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000 || c === 0xFEFF;
}

/** The number of words in `text` from `from` to `to`, a shortcode one word,
 *  but none of those in `out`, sorted: a word goes on past one, as text with
 *  no image between its ends */
function wordsIn(text: string, from: number, to: number, out: readonly CodeRegion[]): number {
  let words = 0;
  let inWord = false;
  // The first region that ends past `from`
  let next = 0;
  for (let hi = out.length; next < hi;) {
    const mid = (next + hi) >>> 1;
    if (out[mid].end <= from) next = mid + 1;
    else hi = mid;
  }
  for (let i = from; i < to; i++) {
    if (i >= (out[next]?.start ?? to)) {
      // One in a shortcode already read ends before `i`
      i = Math.max(i, out[next++].end) - 1;
      continue;
    }
    const c = text.charCodeAt(i);
    if (isSpace(c)) {
      inWord = false;
      continue;
    }
    if (!inWord) { inWord = true; words++; }
    if (c === 0x7B /* { */) i = (shortcodeEnd(text, i, to) ?? i + 1) - 1;
  }
  return words;
}

/** A text whose words are counted: below its frontmatter, with \n line ends
 *  and, for a count with changes accepted, as it reads with them accepted
 *  and comments out */
export interface CountedText {
  text: string;
  /** Its words from `from` to `to`, offsets of `text` */
  words(from?: number, to?: number): number;
}

/** The text of Markdown `written` that is counted, with changes `accepted`
 *  or as written. The lines `added`, which closed an included file's block
 *  and aren't the paper's, are left out: lines of `written`, whose line ends
 *  are \n alone where there are any. */
export function countedText(written: string, accepted: boolean, added: readonly number[] = []): CountedText {
  const bodyStart = frontmatterRange(written)?.bodyStart ?? 0;
  const body = normalizeNewlines(bodyStart > 0 ? written.slice(bodyStart) : written);
  const pieces = accepted ? acceptedPieces(body) : [{ text: body, from: 0 }];
  const text = pieces.map(piece => piece.text).join('');
  const out = uncountedRegions(text, () => bodyStart > 0 ? parseFrontmatter(written).metadata : undefined);
  if (added.length) {
    const starts = [0];
    for (let at = written.indexOf('\n'); at !== -1; at = written.indexOf('\n', at + 1)) starts.push(at + 1);
    for (const line of added) {
      const start = offsetIn(pieces, starts[line] - bodyStart);
      if (start === -1) continue;
      const end = text.indexOf('\n', start);
      out.push({ start, end: end === -1 ? text.length : end });
    }
  }
  const regions = mergeRegions(out);
  return { text, words: (from = 0, to = text.length) => wordsIn(text, from, to, regions) };
}

/**
 * Calculates the number of words in a given text string.
 *
 * Words are defined as sequences of non-whitespace characters separated by
 * whitespace boundaries (spaces, tabs, newlines). Consecutive whitespace
 * characters are treated as a single separator. Leading and trailing
 * whitespace is excluded from the count. A YAML frontmatter block at the
 * start is left out, as are tables, figures, captions and HTML comments, and
 * a shortcode is one word.
 *
 * @param text - The text string to count words in
 * @param added - Lines of it that closed an included file's block
 * @returns The number of words in the text
 *
 * @example
 * countWords("hello world") // returns 2
 * countWords("hello  world") // returns 2 (multiple spaces)
 * countWords("  hello  ") // returns 1 (leading/trailing whitespace ignored)
 * countWords("") // returns 0
 * countWords("hello-world") // returns 1 (hyphenated words count as one)
 * countWords("{{< var n digits=1 >}}") // returns 1
 */
export function countWords(text: string, added?: readonly number[]): number {
  return countedText(text, false, added).words();
}

/** The pieces of a text that a count reads, in order, as if joined: a word
 *  that runs to a piece's end goes on into the next, as foo{--x--}bar is
 *  one word once the deletion is accepted. `from` is where a piece was, or
 *  absent for a paragraph's break the count puts in. */
type Pieces = Array<{ text: string; from?: number }>;

function keep(text: string, from: number, to: number, pieces: Pieces): void {
  if (to > from) pieces.push({ text: text.slice(from, to), from });
}

/** Where the character at `offset` of the text `pieces` are from is in the
 *  text they join to, or -1 where it was left out */
function offsetIn(pieces: Pieces, offset: number): number {
  let at = 0;
  for (const { text, from } of pieces) {
    const within = from === undefined ? -1 : offset - from;
    if (within >= 0 && within < text.length) return at + within;
    at += text.length;
  }
  return -1;
}

/** The markdown's state for criticSpanAt, one for the whole count, as its
 *  closer search is made once for each state (see criticCloserSearchOf):
 *  a span's text is read with posMax at its end */
type SpanState = { src: string; posMax: number };

/** Keep the text of `span` as it reads with it accepted */
function keepSpan(state: SpanState, span: CriticSpan, pieces: Pieces): void {
  if (span.kind === 'range_start' || span.kind === 'range_end') return;
  const text = state.src;
  // An opener at a line's end starts a new paragraph, as preprocessing moves
  // it to one (see moveLeadingBreakOutsideCritic in critic-markup.ts), but
  // for a span of the line end alone
  const opener = span.kind === 'comment' && span.id !== undefined ? -1 : text.charCodeAt(span.contentStart);
  if (opener === 0x0A /* \n */ && text.slice(span.contentStart, span.contentEnd).trim() !== '') {
    pieces.push({ text: '\n\n' });
  }
  switch (span.kind) {
    case 'addition':
    case 'highlight':
      keepSpanText(state, span.contentStart, span.contentEnd, pieces);
      break;
    case 'substitution':
      keepSpanText(state, span.separator + 2, span.contentEnd, pieces);
      break;
    // A deletion and a comment leave no words
  }
}

/** The starts of the runs of backticks from `from` to `to`, by their length */
function backtickRuns(text: string, from: number, to: number): Map<number, number[]> {
  const runs = new Map<number, number[]>();
  for (let i = text.indexOf('`', from); i !== -1 && i < to; i = text.indexOf('`', i)) {
    const start = i;
    while (i < to && text.charCodeAt(i) === 0x60 /* ` */) i++;
    const at = runs.get(i - start);
    if (at) at.push(start);
    else runs.set(i - start, [start]);
  }
  return runs;
}

/** The first of `starts`, in order, at or after `from`, or -1 */
function firstFrom(starts: readonly number[] | undefined, from: number): number {
  if (!starts) return -1;
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < starts.length ? starts[lo] : -1;
}

/** Keep a span's text from `from` to `to`, read on its own, as the
 *  preview reads it: a code span closed in it, or a { after a
 *  backslash, is text, and the CriticMarkup in it is read as in a span */
function keepSpanText(state: SpanState, from: number, to: number, pieces: Pieces): void {
  const text = state.src;
  let runs: Map<number, number[]> | undefined;
  let pos = from;
  let i = from;
  while (i < to) {
    const c = text.charCodeAt(i);
    if (c === 0x60 /* ` */) {
      let open = i;
      while (i < to && text.charCodeAt(i) === 0x60) i++;
      if (isEscapedAt(text, open)) open++;
      if (open === i) continue;
      // Its closer: the next run of as many backticks, which runs finds
      // once for the text, as the parser's own rule does
      runs ??= backtickRuns(text, from, to);
      const close = firstFrom(runs.get(i - open), i);
      if (close !== -1) i = close + (i - open);
      continue;
    }
    if (c === 0x7B /* { */ && !isEscapedAt(text, i)) {
      state.posMax = to;
      const span = criticSpanAt(state, i);
      if (span && span.kind !== 'range_start' && span.kind !== 'range_end') {
        keep(text, pos, i, pieces);
        keepSpan(state, span, pieces);
        pos = i = span.end;
        continue;
      }
    }
    i++;
  }
  keep(text, pos, to, pieces);
}

/**
 * The number of words in `text` as countWords counts them once every change
 * in it is accepted: an addition's text and a substitution's new text in,
 * a deletion's and a substitution's old text out, and comments out too, as
 * Word leaves them out of its count. The spans are those preprocessing
 * reads for the preview and Word export (see criticSpanStarts), so
 * CriticMarkup in code, an HTML block or an equation, or after a
 * backslash, is text. A comment's range's markers are, as where they are
 * written.
 *
 * The inline parse that follows preprocessing reads a span on one line
 * differently in two places, which only a parse of the whole document,
 * at 7 times the cost, would match: a span in raw HTML in a paragraph, as
 * in a <!-- comment -->, which is text there, is read here as a change, and
 * one after a backtick that pairs with another past a span or a blank
 * line, which is a change there, is read here as code.
 */
export function countAcceptedWords(text: string, added?: readonly number[]): number {
  return countedText(text, true, added).words();
}

/** `text`, Markdown with no frontmatter, with its changes accepted */
export function acceptedText(text: string): string {
  return acceptedPieces(text).map(piece => piece.text).join('');
}

/** `body`, Markdown with \n line ends, as preprocessing reads, and without
 *  its frontmatter, with its changes accepted (see countAcceptedWords) */
function acceptedPieces(body: string): Pieces {
  const pieces: Pieces = [];
  const state: SpanState = { src: body, posMax: body.length };
  let pos = 0;
  for (const start of criticSpanStarts(body)) {
    state.posMax = body.length;
    const span = criticSpanAt(state, start);
    if (!span || start < pos) continue;
    keep(body, pos, start, pieces);
    keepSpan(state, span, pieces);
    pos = span.end;
  }
  keep(body, pos, body.length, pieces);
  return pieces;
}
