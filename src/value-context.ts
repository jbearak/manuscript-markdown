// -----------------------------------------------------------
// The words around a value, for the CLI's --check: the sentence that shows
// it, or its table row, with the numbers the files give now, so its author
// sees where the words, as "rose" or "either way", may no longer be true.
//
// Where a paragraph, a cell or a note starts and ends is what export's block
// parser says (computeMarkdownRegions). Where a sentence ends is a guess that
// prefers to join two sentences than to cut one short.
// -----------------------------------------------------------

import { computeMarkdownRegions, type CodeRegion } from './code-regions';
import { maskFrontmatter } from './frontmatter';
import { criticSpanAt } from './inline-syntax';
import { scanValues } from './lsp/crossref-language';
import { readDocumentParts } from './lsp/notes-as-text';
import { shownIn, type NamedSections, type NamedText } from './value-resolve';
import { resolveValue, type ValueSet } from './values';
import type { StaleValue } from './value-staleness';

/** A line that's no text of the paragraph it touches */
const NO_TEXT = /^[ \t]*(?::::|<!--|\{\{<[ \t]*(?:include|pagebreak)\b)/;
const GRID_BORDER = /^[ \t]*\+(?:[-=:]+\+)+[ \t]*$/;
/** The marks before a block's words, a figure's caption's too */
const MARKERS = /^(?:[ \t]*(?:>|#{1,6}[ \t]+|[-+*][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+|\[\^[^\]\s]+\]:[ \t]*|\[![A-Za-z]+\]|:[ \t]+))+/;
/** What a period may end without ending the sentence: an abbreviation, as
 *  p.m. or Fig., or an initial */
const ABBREVIATION = /(?:^|[\s([{*_"'\u201c\u2018\u2013\u2014/-])(?:(?:[A-Z][a-z]?\.)*[A-Z]|vs|cf|al|etc|ca|approx|avg|incl|viz|resp|mt|max|min|nos?|vol|pp?|figs?|tab|eqn?s?|refs?|secs?|sect|arts?|paras?|chap|ch|app|suppl?|eds?|est|inc|ltd|co|corp|dept|univ|govt|dr|mr|mrs|ms|prof|st|jr|sr|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.$/i;

/** A paragraph, a cell or a table's row, as offsets, `row` with the parts of
 *  it that aren't one after another, as a grid table's cells of many lines */
interface Block { start: number; end: number; row?: boolean; sentences?: CodeRegion[] }

/** The blocks of `text` that hold words, in order. `text` has its comments
 *  and shortcodes masked, so that nothing in them ends or starts one. */
function blocksOf(text: string): { blocks: Block[]; code: CodeRegion[] } {
  const blocks: Block[] = [];
  const code: CodeRegion[] = [];
  readDocumentParts(text, (source, offset) => {
    const regions = computeMarkdownRegions(source, { html: 'all', inlineBlocks: 'separate', includeTables: true });
    const add = (start: number, end: number, row?: boolean) => { if (end > start) blocks.push({ start: offset(start), end: offset(end), row }); };
    for (const { start, end } of regions.codeRegions) code.push({ start: offset(start), end: offset(end) });
    const lineEnd = (at: number, max: number) => { const end = source.indexOf('\n', at); return end < 0 || end > max ? max : end; };
    for (const table of regions.tableRegions) {
      for (let at = table.start, end; at < table.end; at = end + 1) {
        end = lineEnd(at, table.end);
        // A caption right below its table, which export takes from it
        add(at, end, !/^[ \t]*:[ \t]/.test(source.slice(at, end)));
      }
    }
    let table = 0;
    for (const block of regions.inlineBlocks) {
      while (table < regions.tableRegions.length && regions.tableRegions[table].end <= block.start) table++;
      if (regions.tableRegions[table]?.start <= block.start) continue;
      // Its text, and each row of a grid table, which touch no others
      let from = block.start, border = -1;
      for (let at = block.start, end; at < block.end; at = end + 1) {
        end = lineEnd(at, block.end);
        const line = source.slice(at, end).replace(/^(?:[ \t]*>)+/, '');
        const isBorder = GRID_BORDER.test(line);
        if (!isBorder && !NO_TEXT.test(line) && !(border >= 0 && !line.trimStart().startsWith('|'))) continue;
        if (isBorder) {
          add(from, at, border >= 0);
          border = at;
          from = end + 1;
        } else if (border >= 0) {
          // Past the grid's last border
          border = -1;
          from = NO_TEXT.test(line) ? end + 1 : at;
        } else {
          add(from, at);
          from = end + 1;
        }
      }
      add(from, block.end);
    }
  });
  return { blocks: blocks.sort((a, b) => a.start - b.start), code };
}

/** The comments of `text`, HTML's in a line too, and the marks of the text
 *  they're on, outside code */
function commentsIn(text: string): (CodeRegion & { html?: boolean })[] {
  const out: (CodeRegion & { html?: boolean })[] = [];
  if (!/\{(?:>>|[#/])|<!--/.test(text)) return out;
  const state = { src: text, posMax: text.length };
  const code = computeMarkdownRegions(text, {
    html: 'all', inlineBlocks: true,
    onInlineMarker(at) {
      const span = criticSpanAt(state, at);
      return span?.kind === 'comment' ? span.end : undefined;
    },
  }).codeRegions;
  let next = 0;
  for (const { index, 0: opener } of text.matchAll(/\{(?=>>|[#/]|x\})|<!--/g)) {
    if (index < (out.at(-1)?.end ?? 0)) continue;
    while (next < code.length && code[next].end <= index) next++;
    if (code[next]?.start <= index) continue;
    if (opener === '<!--') {
      // One that starts its line can be an include or a table's setting
      const end = text.indexOf('-->', index);
      if (end >= 0 && text.slice(text.lastIndexOf('\n', index) + 1, index).trim()) out.push({ start: index, end: end + 3, html: true });
      continue;
    }
    const span = criticSpanAt(state, index);
    if (span?.kind === 'comment' || span?.kind === 'range_end' || span?.kind === 'range_start' && !span.id.startsWith('#')) out.push({ start: index, end: span.end });
  }
  return out;
}

/** A table row's cells, each joined over its lines */
function rowText(row: string): string {
  const cells: string[] = [];
  for (const line of row.split('\n')) {
    line.replace(/^[ \t]*\||(?<!\\)\|[ \t]*$/g, '').split(/(?<!\\)\|/).forEach((cell, k) => { cells[k] = ((cells[k] ?? '') + ' ' + cell.trim()).trim(); });
  }
  return cells.join(' | ');
}

/** The sentences of `text`, as offsets, where no period in a bracket ends
 *  one, as a citation's `p. 4` or a tracked change's */
function sentencesOf(text: string): CodeRegion[] {
  const out: CodeRegion[] = [];
  let start = 0;
  let from = 0;
  let depth = 0;
  for (const match of text.matchAll(/[.!?]["'\u201d\u2019)\]}*_]*(?:\[\^[^\]\s]+\])*(?=\s+["'\u201c\u2018([{*_]*[\p{Lu}\d])/gu)) {
    const end = match.index + match[0].length;
    for (const c of text.slice(from, end)) depth = '([{'.includes(c) ? depth + 1 : ')]}'.includes(c) ? Math.max(0, depth - 1) : depth;
    from = end;
    // A quoted question, `"More?" 40% said`, goes on
    if (depth || /^[?!].*["'\u201d\u2019]/.test(match[0]) && /^\s+\d/.test(text.slice(end, end + 9)) || match[0][0] === '.' && ABBREVIATION.test(text.slice(Math.max(start, match.index - 40), match.index + 1))) continue;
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
    // Each comment as a word, or as spaces where sentences are told apart,
    // and each shortcode as a number, so nothing in them ends a sentence
    const comments = text.includes('{{<') ? commentsIn(text) : [];
    let masked = maskFrontmatter(text);
    const mask = (regions: readonly CodeRegion[], by: string) => {
      let out = '', from = 0;
      for (const { start, end } of regions) {
        if (start < from) continue;
        out += masked.slice(from, start) + by.repeat(end - start);
        from = end;
      }
      masked = out + masked.slice(from);
    };
    mask(comments.filter(({ html }) => !html), 'x');
    // Before HTML's comments go, as one can start HTML that shows no value
    const usages = scanValues(masked);
    if (!usages.some(({ start, end }) => bySrc.has(text.slice(start, end)))) continue;
    mask(usages, '0');
    mask(comments, 'x');
    const { blocks, code } = blocksOf(masked);
    mask(comments, ' ');
    mask(code.sort((a, b) => a.start - b.start), '0');
    /** `text` from `start` to `end` without its comments, or the > of a
     *  quote's next line, which a value, as >0.9, can start with too */
    let nextComment = 0;
    const words = (start: number, end: number) => {
      let out = '';
      while (nextComment > 0 && comments[nextComment - 1].end > start) nextComment--;
      for (; nextComment < comments.length && comments[nextComment].start < end; nextComment++) {
        const comment = comments[nextComment];
        if (comment.end <= start) continue;
        out += text.slice(start, Math.max(start, comment.start));
        start = Math.min(end, comment.end);
        if (/^[\s.,;:!?)\]]/.test(text.slice(start, start + 1))) out = out.replace(/[ \t]+$/, '');
      }
      return (out + text.slice(start, end)).replace(/\n(?:[ \t]*>)+/g, '\n');
    };
    let done = 0;
    let first = 0;
    let next = 0;
    usages.forEach((usage, i) => {
      if (usage.start < done || !bySrc.has(text.slice(usage.start, usage.end)) || shown && !shown(source, usage)) return;
      while (next < blocks.length && blocks[next].end <= usage.start) next++;
      // One in raw HTML has only its line
      const block = blocks[next]?.start <= usage.start ? blocks[next]
        : { start: text.lastIndexOf('\n', usage.start) + 1, end: text.indexOf('\n', usage.end) < 0 ? text.length : text.indexOf('\n', usage.end), row: true };
      let { start, end } = block;
      if (!block.row) {
        if (!block.sentences) {
          start += MARKERS.exec(masked.slice(start, end))?.[0].length ?? 0;
          // A figure's caption, without its path
          const figure = /^[ \t]*!\[([\s\S]*)\]\((?:[^()]|\([^()]*\))*\)(?:\{[^{}]*\})?\s*$/.exec(masked.slice(start, end));
          if (figure && usage.end <= masked.lastIndexOf('](', end)) {
            start = masked.indexOf('![', start) + 2;
            end = start + figure[1].length;
          }
          const from = start;
          // Without the > of a quote's next line
          block.sentences = sentencesOf(masked.slice(start, end).replace(/\n(?:[ \t]*>)+/g, quote => '\n' + ' '.repeat(quote.length - 1)))
            .map(part => ({ start: from + part.start, end: from + part.end }));
        }
        ({ start, end } = block.sentences.find(part => usage.start < part.end) ?? block);
      }
      done = end;
      const values: ChangedSentence['values'] = [];
      const listed = new Set<string>();
      let sentence = '', at = start + (block.row ? /^(?:[ \t]*>)*/.exec(text.slice(start, end))![0].length : 0);
      while (usages[first].start < start) first++;
      for (let k = first; k < usages.length && usages[k].end <= end; k++) {
        const other = usages[k];
        const src = text.slice(other.start, other.end);
        sentence += words(at, other.start) + (other.problem ? src : resolveValue(set, other.key, other.options, other.shortcode).text ?? src);
        at = other.end;
        if (k < i || listed.has(src)) continue;
        listed.add(src);
        for (const value of bySrc.get(src) ?? []) values.push({ source, offset: other.start, value });
        if (bySrc.has(src)) found.add(src);
      }
      sentence += words(at, end);
      sentences.push({ values, sentence: (block.row ? rowText(sentence) : sentence).replace(/\s+/g, ' ').replace(/ \{[#.][^{}]*\} *$/, '').trim() });
    });
  }
  return { sentences, elsewhere: stale.filter(value => !found.has(value.src)) };
}
