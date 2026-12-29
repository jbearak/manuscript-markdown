import { isInsideCodeRegion, type CodeRegion } from './code-regions';

export type DollarDelimiterLength = 1 | 2;

export interface DollarMathOptions {
  excludedRegions?: readonly CodeRegion[];
  /** DOCX compatibility accepts display delimiters whose dollar run exceeds two. */
  displayRun?: 'exact' | 'at-least';
  /** Where the paragraph ends, in a text of more than one: a code span ends
   *  in its paragraph, so a backtick in it pairs with none past it */
  paragraphEnd?: number;
  /** Whether a $ in a code span closes inline math that opened before the
   *  span, for a reader of the whole document that wants every span of text
   *  an equation may hold */
  closesInCode?: boolean;
}

export type DollarMathMatch =
  | {
    kind: 'math';
    start: number;
    end: number;
    contentStart: number;
    contentEnd: number;
    delimiterLength: DollarDelimiterLength;
  }
  /** A $ that's text, as in $5, a line break after it too, or before a $ in code (see closesInCodeSpan) */
  | { kind: 'currency' | 'code' };

/** The display delimiters DOCX export reads (see mathRule in md-to-docx.ts):
 *  a run of more than two dollars too (see DollarMathOptions) */
export const DOCX_DOLLAR_MATH_OPTIONS = { displayRun: 'at-least' } as const;

export function isEscapedAt(content: string, offset: number): boolean {
  let backslashes = 0;
  for (let i = offset - 1; i >= 0 && content.charCodeAt(i) === 0x5C; i--) backslashes++;
  return backslashes % 2 === 1;
}

/** The length of the run of dollars at `offset`, counted to `max` at most */
function dollarRunLength(content: string, offset: number, max = Infinity): number {
  let length = 0;
  while (length < max && offset + length < content.length && content.charCodeAt(offset + length) === 0x24) length++;
  return length;
}

function isExcluded(offset: number, regions?: readonly CodeRegion[]): boolean {
  return regions !== undefined && regions.length > 0 && isInsideCodeRegion(offset, regions);
}

function findDollarMathClose(
  content: string,
  start: number,
  delimiterLength: DollarDelimiterLength,
  options?: DollarMathOptions,
): number {
  const exactRun = delimiterLength === 1 || options?.displayRun !== 'at-least';
  for (let i = start; i < content.length; i++) {
    if (content.charCodeAt(i) !== 0x24 || isEscapedAt(content, i) ||
        isExcluded(i, options?.excludedRegions)) continue;
    // A run at least as long as the delimiter, counted no further, which
    // went over the rest of a long run at each of its closes
    const runLength = dollarRunLength(content, i, exactRun ? Infinity : delimiterLength);
    if ((exactRun && runLength === delimiterLength) || (!exactRun && runLength >= delimiterLength)) return i;
    i += runLength - 1;
  }
  return -1;
}

/** The run of backticks at or after `from`, before `end`, or undefined */
function backtickRun(content: string, from: number, end: number): { start: number; end: number } | undefined {
  // No further than `end`, as an indexOf from each of many equations read
  // the rest of the text each time
  let start = from;
  while (start < end && content.charCodeAt(start) !== 0x60) start++;
  if (start >= end) return undefined;
  let runEnd = start + 1;
  while (runEnd < end && content.charCodeAt(runEnd) === 0x60) runEnd++;
  return { start, end: runEnd };
}

/** The last search for a run of each length, in the last text searched: from
 *  where, and the start of the run it found, or Infinity */
let searched: { content: string; end: number; runs: Map<number, { from: number; at: number }> } | undefined;

/** Where the code span that the run of backticks `open` starts ends, or -1
 *  for a run with no other as long after it, which is text. A search from
 *  between where the last for that length started and what it found finds
 *  the same, as each of many runs whose first backtick is escaped, as \``,
 *  read the rest of the text for a run as long as its rest */
function codeSpanEnd(content: string, open: { start: number; end: number }, end: number): number {
  const length = open.end - open.start;
  if (searched?.content !== content || searched.end !== end) searched = { content, end, runs: new Map() };
  let last = searched.runs.get(length);
  if (!last || open.end < last.from || open.end > last.at) {
    let run = backtickRun(content, open.end, end);
    while (run && run.end - run.start !== length) run = backtickRun(content, run.end, end);
    searched.runs.set(length, last = { from: open.end, at: run?.start ?? Infinity });
  }
  return last.at === Infinity ? -1 : last.at + length;
}

/** An inline equation's `latex` with each run of backticks that no other in
 *  it pairs with, and no group holds, in a group, as x{`}y, which shows the
 *  same: with code after the equation, the $ that closes it would be read
 *  as code (see closesInCodeSpan) */
export function groupLoneBackticks(latex: string): string {
  let out = '';
  let depth = 0;
  let from = 0;
  // Past the last run read, or the one it pairs with, whose braces between
  // them still count
  let read = 0;
  for (let at = 0; at < latex.length; at++) {
    const code = latex.charCodeAt(at);
    if (code === 0x5C) at++;
    else if (code === 0x7B) depth++;
    else if (code === 0x7D) depth = Math.max(0, depth - 1);
    else if (code === 0x60 && at >= read) {
      const run = backtickRun(latex, at, latex.length)!;
      const end = codeSpanEnd(latex, run, latex.length);
      if (end === -1 && depth === 0) {
        out += latex.slice(from, at) + '{' + latex.slice(at, run.end) + '}';
        from = run.end;
      }
      read = end === -1 ? run.end : end;
    }
  }
  return out + latex.slice(from);
}

/** Whether the $ at `close`, which would close the inline math whose text
 *  starts at `start`, is in a code span that starts in that text. Such a $
 *  is code, so the one before it is a dollar sign, as in Cost ($) `$`.
 *  Pandoc reads an equation there, holding ) and the backtick.
 *  An equation can hold a backtick too, as a quote in \text{`a'}, which
 *  pairs with one after the equation, though it starts no code. TeX tells
 *  that one: it's in a group, whose } comes before the $. */
function closesInCodeSpan(content: string, start: number, close: number, end: number): boolean {
  // How many groups are open at `at`, and at the first of the backticks read
  // that no } has closed the group of since
  let depth = 0;
  let held = Infinity;
  let at = start;
  const readTo = (to: number): void => {
    for (; at < to; at++) {
      const code = content.charCodeAt(at);
      if (code === 0x5C) at++;
      else if (code === 0x7B) depth++;
      else if (code === 0x7D && depth > 0 && --depth < held) held = Infinity;
    }
  };
  for (let run = backtickRun(content, start, close); run;) {
    // A \` is no code's, but the backticks after it can be
    const open = isEscapedAt(content, run.start) ? { start: run.start + 1, end: run.end } : run;
    const spanEnd = open.start < open.end ? codeSpanEnd(content, open, end) : -1;
    if (spanEnd > close) {
      readTo(open.start);
      held = Math.min(held, depth);
    }
    run = backtickRun(content, spanEnd === -1 || spanEnd > close ? run.end : spanEnd, close);
  }
  readTo(close);
  return held !== Infinity;
}

/** Classify a dollar-delimited math span beginning at `start`. */
export function findDollarMathAt(
  content: string,
  start: number,
  options?: DollarMathOptions,
): DollarMathMatch | undefined {
  if (content.charCodeAt(start) !== 0x24 || isEscapedAt(content, start) ||
      isExcluded(start, options?.excludedRegions)) return undefined;

  // Whether it's one, two or more, counted no further, as markdown-it
  // tries each dollar of a long run
  const openingRunLength = dollarRunLength(content, start, 3);
  let delimiterLength: DollarDelimiterLength;
  if (openingRunLength === 1) delimiterLength = 1;
  else if (openingRunLength === 2 || (openingRunLength > 2 && options?.displayRun === 'at-least')) delimiterLength = 2;
  else return undefined;

  if (delimiterLength === 1) {
    const before = content.charAt(start - 1);
    if ((before === '$' && !isEscapedAt(content, start - 1)) || /\w/.test(before)) return undefined;
    const next = content.charCodeAt(start + 1);
    if (next >= 0x30 && next <= 0x39 &&
        /^\d[\d,.]*(?:\s|$|\\(?:\r?\n|$))/.test(content.slice(start + 1))) return { kind: 'currency' };
  }

  const close = findDollarMathClose(content, start + delimiterLength, delimiterLength, options);
  if (close === -1) return undefined;
  if (delimiterLength === 1) {
    if (/\w/.test(content.charAt(close + 1))) return undefined;
    // A reader that passes its code and the like as `excludedRegions` has
    // looked past every $ in them
    if (!options?.excludedRegions && !options?.closesInCode &&
        closesInCodeSpan(content, start + 1, close, options?.paragraphEnd ?? content.length)) return { kind: 'code' };
  }

  return {
    kind: 'math',
    start,
    end: close + delimiterLength,
    contentStart: start + delimiterLength,
    contentEnd: close,
    delimiterLength,
  };
}

/** Find all recognized dollar-math spans outside excluded Markdown regions,
 *  or, with none given, outside code spans, as a paragraph's text is read,
 *  with display delimiters read as `displayRun` says, as DOCX export reads
 *  them with DOCX_DOLLAR_MATH_OPTIONS. */
export function computeDollarMathRegions(
  content: string,
  excludedRegions?: readonly CodeRegion[],
  { displayRun, closesInCode }: Pick<DollarMathOptions, 'displayRun' | 'closesInCode'> = {},
): CodeRegion[] {
  const regions: CodeRegion[] = [];
  const options = { excludedRegions, displayRun, closesInCode };
  const readsCode = !excludedRegions && !closesInCode;
  for (let i = 0; i < content.length; i++) {
    if (readsCode && content.charCodeAt(i) === 0x60 && !isEscapedAt(content, i)) {
      const run = backtickRun(content, i, content.length)!;
      const end = codeSpanEnd(content, run, content.length);
      i = (end === -1 ? run.end : end) - 1;
      continue;
    }
    if (content.charCodeAt(i) !== 0x24) continue;
    const runLength = displayRun === 'at-least' ? 0 : dollarRunLength(content, i);
    if (runLength > 2) {
      i += runLength - 1;
      continue;
    }
    const match = findDollarMathAt(content, i, options);
    if (!match || match.kind !== 'math') continue;
    regions.push({ start: match.start, end: match.end });
    i = match.end - 1;
  }
  return regions;
}
