import { criticSpanStarts } from './critic-markup';
import { frontmatterRange } from './frontmatter';
import { type CriticSpan, criticSpanAt } from './inline-syntax';
import { isEscapedAt } from './math-delimiters';
import { normalizeNewlines } from './newlines';

// How words are counted, for the status bar (wordcount.ts) and the CLI's
// --word-count (section-word-counts.ts), which hold no count of their own.

// The count as written reads each character once and allocates nothing, as
// the status bar counts the whole document again after each edit: the
// split(/\s+/) it was counted with made an array of every word. The count
// with changes accepted reads no CriticMarkup of its own: the spans are
// those preprocessing reads for the preview and Word export (see
// criticSpanStarts), each read with criticSpanAt (see inline-syntax.ts), and
// a text with no opener costs one more regex test.

/** Whether `c` is a character /\s/ matches */
function isSpace(c: number): boolean {
  if (c <= 0x20) return c === 0x20 || (c >= 0x09 && c <= 0x0D);
  if (c < 0xA0) return false;
  return c === 0xA0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200A) || c === 0x2028
    || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000 || c === 0xFEFF;
}

/** A count of words over pieces of text read in order, as if joined: a word
 *  that runs to a piece's end goes on into the next, as foo{--x--}bar is
 *  one word once the deletion is accepted */
interface Tally {
  words: number;
  inWord: boolean;
  /** The pieces read, where the text they join to is wanted too: `from` is
   *  where one was, or absent for a paragraph's break the count puts in */
  pieces?: Array<{ text: string; from?: number }>;
}

function tally(text: string, from: number, to: number, t: Tally): void {
  let { words, inWord } = t;
  for (let i = from; i < to; i++) {
    if (isSpace(text.charCodeAt(i))) inWord = false;
    else if (!inWord) { inWord = true; words++; }
  }
  if (t.pieces && to > from) t.pieces.push({ text: text.slice(from, to), from });
  t.words = words;
  t.inWord = inWord;
}

/**
 * Calculates the number of words in a given text string.
 *
 * Words are defined as sequences of non-whitespace characters separated by
 * whitespace boundaries (spaces, tabs, newlines). Consecutive whitespace
 * characters are treated as a single separator. Leading and trailing
 * whitespace is excluded from the count. A YAML frontmatter block at the
 * start is left out.
 *
 * @param text - The text string to count words in
 * @returns The number of words in the text
 *
 * @example
 * countWords("hello world") // returns 2
 * countWords("hello  world") // returns 2 (multiple spaces)
 * countWords("  hello  ") // returns 1 (leading/trailing whitespace ignored)
 * countWords("") // returns 0
 * countWords("hello-world") // returns 1 (hyphenated words count as one)
 */
export function countWords(text: string): number {
  const t: Tally = { words: 0, inWord: false };
  tally(text, frontmatterRange(text)?.bodyStart ?? 0, text.length, t);
  return t.words;
}

/** The markdown's state for criticSpanAt, one for the whole count, as its
 *  closer search is made once for each state (see criticCloserSearchOf):
 *  a span's text is read with posMax at its end */
type SpanState = { src: string; posMax: number };

/** Tally the words of `span` as they read with it accepted */
function tallySpan(state: SpanState, span: CriticSpan, t: Tally): void {
  if (span.kind === 'range_start' || span.kind === 'range_end') return;
  const text = state.src;
  // An opener at a line's end starts a new paragraph, as preprocessing moves
  // it to one (see moveLeadingBreakOutsideCritic in critic-markup.ts), but
  // for a span of the line end alone
  const opener = span.kind === 'comment' && span.id !== undefined ? -1 : text.charCodeAt(span.contentStart);
  if (opener === 0x0A /* \n */ && text.slice(span.contentStart, span.contentEnd).trim() !== '') {
    t.inWord = false;
    t.pieces?.push({ text: '\n\n' });
  }
  switch (span.kind) {
    case 'addition':
    case 'highlight':
      tallySpanText(state, span.contentStart, span.contentEnd, t);
      break;
    case 'substitution':
      tallySpanText(state, span.separator + 2, span.contentEnd, t);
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

/** Tally the words of a span's text from `from` to `to`, read on its own, as
 *  the preview reads it: a code span closed in it, or a { after a
 *  backslash, is text, and the CriticMarkup in it is read as in a span */
function tallySpanText(state: SpanState, from: number, to: number, t: Tally): void {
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
      // once for the text, as markdown-it's backtick rule does
      runs ??= backtickRuns(text, from, to);
      const close = firstFrom(runs.get(i - open), i);
      if (close !== -1) i = close + (i - open);
      continue;
    }
    if (c === 0x7B /* { */ && !isEscapedAt(text, i)) {
      state.posMax = to;
      const span = criticSpanAt(state, i);
      if (span && span.kind !== 'range_start' && span.kind !== 'range_end') {
        tally(text, pos, i, t);
        tallySpan(state, span, t);
        pos = i = span.end;
        continue;
      }
    }
    i++;
  }
  tally(text, pos, to, t);
}

/** The number of words in `text` from `from` to `to`, with none of it read
 *  as frontmatter */
export function countWordsBetween(text: string, from: number, to: number): number {
  const t: Tally = { words: 0, inWord: false };
  tally(text, from, to, t);
  return t.words;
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
export function countAcceptedWords(text: string): number {
  return tallyAccepted(text, { words: 0, inWord: false }).words;
}

/** Markdown `text` below its frontmatter as countAcceptedWords reads it, with
 *  every change accepted and comments out, and where the character at an
 *  offset of `text`, whose line ends are \n alone, is in it, or -1 where it
 *  was left out */
export function acceptedText(text: string): { accepted: string; offsetOf(offset: number): number } {
  const bodyStart = frontmatterRange(text)?.bodyStart ?? 0;
  const pieces: NonNullable<Tally['pieces']> = [];
  tallyAccepted(text, { words: 0, inWord: false, pieces });
  return {
    accepted: pieces.map(piece => piece.text).join(''),
    offsetOf(offset) {
      let at = 0;
      for (const { text: piece, from } of pieces) {
        const within = from === undefined ? -1 : offset - bodyStart - from;
        if (within >= 0 && within < piece.length) return at + within;
        at += piece.length;
      }
      return -1;
    },
  };
}

function tallyAccepted(text: string, t: Tally): Tally {
  const from = frontmatterRange(text)?.bodyStart ?? 0;
  let body = from > 0 ? text.slice(from) : text;
  // Preprocessing reads \n line ends alone; a \r\n is as much a space
  body = normalizeNewlines(body);
  const state: SpanState = { src: body, posMax: body.length };
  let pos = 0;
  for (const start of criticSpanStarts(body)) {
    state.posMax = body.length;
    const span = criticSpanAt(state, start);
    if (!span || start < pos) continue;
    tally(body, pos, start, t);
    tallySpan(state, span, t);
    pos = span.end;
  }
  tally(body, pos, body.length, t);
  return t;
}
