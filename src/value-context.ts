// -----------------------------------------------------------
// The words around a value, for the CLI's --check: the sentence that shows
// it, or its table row, with the numbers the files give now, so its author
// sees where the words, as "rose" or "either way", may no longer be true.
// -----------------------------------------------------------

import { scanValues } from './lsp/crossref-language';
import { shownIn, type NamedSections, type NamedText } from './value-resolve';
import { resolveValue, type ValueSet } from './values';
import type { StaleValue } from './value-staleness';

/** A line that starts a block of its own: a heading, a list item, a note, a
 *  table's caption, or a container's or code's fence */
const BLOCK_START = /^[ \t]*(?:#{1,6}[ \t]|[-+*][ \t]|\d{1,9}[.)][ \t]|\[\^[^\]\s]+\]:|:[ \t]|:::|```|~~~|<!--|\{\{<[ \t]*(?:include|pagebreak)\b)/;
/** A pipe or grid table's line, which no paragraph goes on from or into */
const TABLE_LINE = /^[ \t]*(?:\||\+[-=:+]+\+[ \t]*$)/;
/** The marks before a block's words, a figure's caption's too */
const MARKERS = /^(?:[ \t]*(?:>|#{1,6}[ \t]+|[-+*][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+|\[\^[^\]\s]+\]:[ \t]*|:[ \t]+))+/;
/** What a period may end without ending the sentence, before a capital or a
 *  number: an abbreviation, or an initial */
const ABBREVIATION = /(?:^|[\s([])(?:[A-Z]|vs|cf|al|e\.g|i\.e|etc|ca|approx|no|nos|vol|pp?|figs?|tab|eqs?|refs?|dr|mr|mrs|ms|prof|st|jr|sr|u\.s|u\.k|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.$/i;

/** The block of `text` around `at`, as offsets: the lines of its paragraph,
 *  or a table row's one line */
function blockAt(text: string, at: number): { start: number; end: number; row: boolean } {
  const lineStart = (from: number) => from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  const lineEnd = (from: number) => { const end = text.indexOf('\n', from); return end < 0 ? text.length : end; };
  const words = (start: number) => text.slice(start, lineEnd(start)).replace(/^(?:[ \t]*>)+[ \t]?/, '');
  let start = lineStart(at), end = lineEnd(at);
  // A line with a | of its own, as a pipe or grid table's row
  if (TABLE_LINE.test(words(start)) || isPipeRow(text, start, lineStart, words)) return { start, end, row: true };
  while (start > 0 && !BLOCK_START.test(words(start))) {
    const before = lineStart(start - 1);
    if (!words(before).trim() || TABLE_LINE.test(words(before)) || /^[ \t]*(?:#{1,6}[ \t]|```|~~~|:::|<!--)/.test(words(before))) break;
    start = before;
  }
  // A heading is one line
  if (/^[ \t]*#{1,6}[ \t]/.test(words(start))) return { start, end, row: false };
  while (end < text.length && words(end + 1).trim() && !BLOCK_START.test(words(end + 1)) && !TABLE_LINE.test(words(end + 1))) end = lineEnd(end + 1);
  return { start, end, row: false };
}

/** Whether the line at `start` is a row of a pipe table written without a |
 *  at its start: one with a |, whose block has a line of dashes and | */
function isPipeRow(text: string, start: number, lineStart: (from: number) => number, words: (start: number) => string): boolean {
  if (!words(start).includes('|')) return false;
  for (let at = start; ;) {
    const line = words(at);
    if (!line.trim()) return false;
    if (line.includes('|') && /^[ \t|:-]*-[ \t|:-]*$/.test(line)) return true;
    if (at === 0) break;
    at = lineStart(at - 1);
  }
  // The header row, whose dashes are on the next line
  const next = text.indexOf('\n', start);
  return next >= 0 && /^[ \t|:-]*-[ \t|:-]*$/.test(words(next + 1)) && words(next + 1).includes('|');
}

/** The sentences of `text`, as offsets, where no period in a bracket ends
 *  one, as a citation's `p. 4` */
function sentencesOf(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = 0;
  let from = 0;
  let depth = 0;
  for (const match of text.matchAll(/[.!?]["'\u201d\u2019)\]*_]*(?=\s+["'\u201c\u2018([*_]*[\p{Lu}\d])/gu)) {
    const end = match.index + match[0].length;
    for (const c of text.slice(from, end)) depth = c === '(' || c === '[' ? depth + 1 : c === ')' || c === ']' ? Math.max(0, depth - 1) : depth;
    from = end;
    if (depth || match[0] === '.' && ABBREVIATION.test(text.slice(start, end))) continue;
    out.push({ start, end });
    start = end;
  }
  out.push({ start, end: text.length });
  return out;
}

/** Values out of date in one sentence or table row, each with its place in
 *  its file, and the sentence with the numbers the files give now */
export interface ChangedSentence { values: { source: NamedText; offset: number; value: StaleValue }[]; sentence: string }

/** The sentences of `paper` and its sections, `within`, that show a value
 *  of `stale`, in order, each with every such value in it, once, and the
 *  values of `stale` in none, as in a section since taken out */
export function changedSentences(paper: NamedText, stale: readonly StaleValue[], set: ValueSet, within?: NamedSections): { sentences: ChangedSentence[]; elsewhere: StaleValue[] } {
  const bySrc = new Map<string, StaleValue[]>();
  for (const value of stale) bySrc.set(value.src, [...bySrc.get(value.src) ?? [], value]);
  const found = new Set<string>();
  const sentences: ChangedSentence[] = [];
  const shown = within && shownIn(within);
  for (const source of [paper, ...within?.sections ?? []]) {
    const { text } = source;
    const usages = scanValues(text);
    // Each shortcode as a number, so none of its characters end a sentence
    let masked = '', from = 0;
    for (const { start, end } of usages) {
      masked += text.slice(from, start) + '0'.repeat(end - start);
      from = end;
    }
    masked += text.slice(from);
    let done = 0;
    // The last block's sentences, as a paragraph's values share them
    let last: { start: number; end: number; sentences: { start: number; end: number }[] } | undefined;
    usages.forEach((usage, i) => {
      if (usage.start < done || !bySrc.has(text.slice(usage.start, usage.end)) || shown && !shown(source, usage)) return;
      const block = blockAt(masked, usage.start);
      const { row } = block;
      let { start, end } = block;
      if (!row) {
        start += MARKERS.exec(masked.slice(start, end))?.[0].length ?? 0;
        // A figure's caption, without its path
        const figure = /^[ \t]*!\[([\s\S]*)\]\([^()]*\)(?:\{[^{}]*\})?[ \t]*$/.exec(masked.slice(start, end));
        if (figure && usage.end <= masked.lastIndexOf('](', end)) {
          start = masked.indexOf('![', start) + 2;
          end = start + figure[1].length;
        }
        if (last?.start !== start || last.end !== end) last = { start, end, sentences: sentencesOf(masked.slice(start, end)) };
        const sentence = last.sentences.find(part => usage.start < start + part.end)!;
        end = start + sentence.end;
        start += sentence.start;
      }
      done = end;
      const values: ChangedSentence['values'] = [];
      const listed = new Set<string>();
      let words = '', at = start;
      for (let k = usages.findIndex(other => other.start >= start); k < usages.length && usages[k].end <= end; k++) {
        const other = usages[k];
        const src = text.slice(other.start, other.end);
        words += text.slice(at, other.start) + (other.problem ? src : resolveValue(set, other.key, other.options, other.shortcode).text ?? src);
        at = other.end;
        if (k < i || listed.has(src)) continue;
        listed.add(src);
        for (const value of bySrc.get(src) ?? []) values.push({ source, offset: other.start, value });
        if (bySrc.has(src)) found.add(src);
      }
      words += text.slice(at, end);
      if (row) words = words.replace(/^[ \t>]*\|?|\|[ \t]*$/g, '');
      sentences.push({ values, sentence: words.replace(/\n(?:[ \t]*>)+/g, '\n').replace(/\s+/g, ' ').replace(/ \{[#.][^{}]*\} *$/, '').trim() });
    });
  }
  return { sentences, elsewhere: stale.filter(value => !found.has(value.src)) };
}
