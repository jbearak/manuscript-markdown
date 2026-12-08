// Mermaid pie chart source (`pie`) read into its slices, as Mermaid 12's
// pie grammar reads it: the header, with showData after it; a title, on the
// header line or its own; and `"label" : value` lines, one to a line, the
// label in double or single quotes (with backslash escapes) and the value
// digits, with or without a decimal part (no exponent, sign or leading
// point). A value below zero is refused; a label written again keeps its
// first value, as Mermaid keeps it. Accessibility lines (accTitle,
// accDescr, which may run over lines in braces), %% comments and
// %%{…}%% directives are read and dropped. Anything else is an error, with
// its line.

import { decodeLabel, joinLines, MermaidError } from './common';

export interface PieSlice {
  label: string;
  value: number;
}

export interface PieChart {
  title?: string;
  /** Each slice's value after its label in the legend */
  showData: boolean;
  /** In the order written, each label once */
  slices: PieSlice[];
}

/** The most slices a pie chart may have */
export const MAX_SLICES = 100;

// What Mermaid's grammar reads where a statement starts, each from where
// it's tried (sticky)
const TITLE = /title(?:[\t ][^\n]*?(?=%%)|[\t ][^\n]*|)/y;
const ACC_TITLE = /accTitle[\t ]*:(?:[^\n]*?(?=%%)|[^\n]*)/y;
const ACC_DESCR = /accDescr(?:[\t ]*:(?:[^\n]*?(?=%%)|[^\n]*)|\s*\{[^}]*\})/y;
const STRING = /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/y;
const NUMBER = /-?(?:[0-9]+\.[0-9]+(?!\.)|(?:0|[1-9][0-9]*)(?![.0-9]))/y;
const BLANKS = /[\t ]+/y;
const COMMENT = /%%[^\n]*/y;
// A keyword: a whole word, before a blank, a comment or the end
const keyword = (word: string) => new RegExp(word + '(?=%%|\\s|$)', 'y');
const PIE = keyword('pie');
const SHOW_DATA = keyword('showData');

const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '0': '\0' };

/** A quoted label as Mermaid reads it: its quotes dropped and its escapes
 *  read. Slices are told apart by this, not by what they show */
function unquote(quoted: string): string {
  return quoted.slice(1, -1).replace(/\\([\s\S])/g, (_, c: string) => ESCAPES[c] ?? c);
}

/** A label as drawn: its entity codes read, and its line breaks as
 *  spaces, as a legend's line is one */
function display(label: string): string {
  return joinLines(decodeLabel(label));
}

/** The pie chart `source` holds, its header on line `firstLine` */
export function parsePie(source: string, firstLine = 1): PieChart {
  const src = source.replace(/\r\n?/g, '\n');
  const chart: PieChart = { showData: false, slices: [] };
  const seen = new Set<string>();
  let pos = 0, line = firstLine;

  /** The cursor moved on to `to`, its lines counted */
  const moveTo = (to: number) => {
    for (let i = pos; i < to; i++) if (src.charCodeAt(i) === 10) line++;
    pos = to;
  };
  /** What `re` reads at the cursor, which moves past it */
  const take = (re: RegExp): string | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    moveTo(re.lastIndex);
    return m[0];
  };
  // The first }%% at or after where last asked with a blank or the end
  // after it (-2: none), found once for every place before it
  let close = -1;
  const closeFrom = (from: number): number => {
    if (close === -2 || close >= from) return close;
    for (let at = src.indexOf('}%%', from); ; at = src.indexOf('}%%', at + 1)) {
      if (at < 0) return close = -2;
      if (at + 3 === src.length || /\s/.test(src[at + 3])) return close = at;
    }
  };
  /** Past blanks, comments to their line's end, and directives with the
   *  line break after each, which Mermaid's lexer reads as one: a %%{ up
   *  to the first }%% after it with a blank or the end after that, or
   *  else a comment */
  const skipHidden = () => {
    for (;;) {
      if (take(BLANKS) !== undefined) continue;
      if (src.startsWith('%%{', pos)) {
        const end = closeFrom(pos + 3);
        if (end >= 0) { moveTo(src[end + 3] === '\n' ? end + 4 : end + 3); continue; }
      }
      if (take(COMMENT) === undefined) return;
    }
  };
  const unexpected = (): never => {
    const end = src.indexOf('\n', pos);
    throw new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).trim() + '"', line);
  };
  // A statement's end: its line's, or the source's
  const endOfLine = () => {
    skipHidden();
    if (pos < src.length && src[pos] !== '\n') unexpected();
  };

  take(/\s*/y);
  skipHidden();
  if (take(PIE) === undefined) unexpected();
  skipHidden();
  if (take(SHOW_DATA) !== undefined) chart.showData = true;
  for (;;) {
    skipHidden();
    if (pos >= src.length) break;
    if (src[pos] === '\n') { take(/\n/y); continue; }
    let m: string | undefined;
    if ((m = take(TITLE)) !== undefined) {
      chart.title = decodeLabel(m.slice(5).trim().replace(/[\t ]{2,}/g, ' '));
    } else if (take(ACC_TITLE) === undefined && take(ACC_DESCR) === undefined) {
      const at = line;
      const quoted = take(STRING);
      if (quoted === undefined) unexpected();
      const written = unquote(quoted!);
      const label = display(written);
      skipHidden();
      if (take(/:/y) === undefined) throw new MermaidError('Expected a colon and a value after "' + label + '"', at);
      skipHidden();
      const value = take(NUMBER);
      if (value === undefined) throw new MermaidError('Expected a value after "' + label + '" :', line);
      if (!Number.isFinite(Number(value))) throw new MermaidError('"' + label + '" has a value too large to draw', line);
      if (Number(value) < 0) throw new MermaidError('"' + label + '" has a negative value, ' + value + '; a slice\'s value must be 0 or more', line);
      if (!seen.has(written)) {
        if (chart.slices.length >= MAX_SLICES) throw new MermaidError('Too many slices to draw (at most ' + MAX_SLICES + ')', line);
        seen.add(written);
        chart.slices.push({ label, value: Number(value) });
      }
    }
    endOfLine();
  }
  return chart;
}
