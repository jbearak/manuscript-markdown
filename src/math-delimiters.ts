import { isInsideCodeRegion, type CodeRegion } from './code-regions';

export type DollarDelimiterLength = 1 | 2;

export interface DollarMathOptions {
  excludedRegions?: readonly CodeRegion[];
  /** DOCX compatibility accepts display delimiters whose dollar run exceeds two. */
  displayRun?: 'exact' | 'at-least';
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
  | { kind: 'currency' };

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

// The last search for an exact run's close: where it started, at no $, and
// what it found. A search from a later start at no $, which the earlier
// one passed through, as it went to every character but a run's later $s,
// finds the same close, if that's not before its start. The preview tries
// each $ of a text, and a run of three's last two open a display equation
// whose close is a run of two exactly, so text of runs of three with no
// run of two had each search go to its end, quadratic in its runs.
let lastExactClose: { content: string; start: number; delimiterLength: number; excluded: readonly CodeRegion[] | undefined; close: number } | undefined;

function findDollarMathClose(
  content: string,
  start: number,
  delimiterLength: DollarDelimiterLength,
  options?: DollarMathOptions,
): number {
  const exactRun = delimiterLength === 1 || options?.displayRun !== 'at-least';
  const reusable = exactRun && content.charCodeAt(start) !== 0x24;
  const last = lastExactClose;
  if (reusable && last && last.content === content && last.delimiterLength === delimiterLength &&
      last.excluded === options?.excludedRegions && last.start <= start && (last.close === -1 || last.close >= start)) {
    return last.close;
  }
  const close = searchDollarMathClose(content, start, delimiterLength, exactRun, options);
  if (reusable) lastExactClose = { content, start, delimiterLength, excluded: options?.excludedRegions, close };
  return close;
}

function searchDollarMathClose(
  content: string,
  start: number,
  delimiterLength: DollarDelimiterLength,
  exactRun: boolean,
  options?: DollarMathOptions,
): number {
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
        /^\d[\d,.]*(?:\s|$)/.test(content.slice(start + 1))) return { kind: 'currency' };
  }

  const close = findDollarMathClose(content, start + delimiterLength, delimiterLength, options);
  if (close === -1) return undefined;
  if (delimiterLength === 1 && /\w/.test(content.charAt(close + 1))) return undefined;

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
 *  with display delimiters read as `displayRun` says, as DOCX export reads
 *  them with DOCX_DOLLAR_MATH_OPTIONS. */
export function computeDollarMathRegions(
  content: string,
  excludedRegions?: readonly CodeRegion[],
  { displayRun }: Pick<DollarMathOptions, 'displayRun'> = {},
): CodeRegion[] {
  const regions: CodeRegion[] = [];
  const options = excludedRegions?.length || displayRun ? { excludedRegions, displayRun } : undefined;
  for (let i = 0; i < content.length; i++) {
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
