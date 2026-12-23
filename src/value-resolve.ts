// -----------------------------------------------------------
// A Markdown document with its values filled in (the CLI's --to md): each
// `{{< var >}}` and `{{< cell >}}` the preview and export read, outside
// code, replaced by the text it shows, so Quarto, pandoc or any other tool
// shows the same numbers without reading `values:`.
// -----------------------------------------------------------

import { computeLineStarts } from './code-regions';
import type { LineOrigin, MarkdownSection, PaperInSections } from './embed-preprocess';
import { lineCount } from './line-map';
import { scanValues } from './lsp/crossref-language';
import { resolveValue, unreadValuesWarning, type ValueSet } from './values';

/** Markdown's inline syntax characters, escaped in a value's text so it
 *  reads as the text it is */
function escapedText(text: string): string {
  // `!` too, which before a link makes it an image
  return text.replace(/[\\`*_[\]<>|~$&!]/g, c => '\\' + c);
}

/** `text`, escaped for inline syntax, with a block's marker at its start
 *  escaped too: a list's number or bullet, a heading's #, a quote's >, a
 *  setext underline or a thematic break */
function escapedLineStart(text: string): string {
  return text.replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, (_, digits: string, mark: string) => digits + '\\' + mark).replace(/^([#>+=-])/, (_, mark: string) => '\\' + mark);
}

/** Whether the line from `begin` to `end` is a grid table's row: it starts
 *  with |, and its block, the lines around it without a blank one, has a
 *  border of + and - or = */
function inGridTable(markdown: string, begin: number, end: number, blocks: Blocks): boolean {
  if (!/^[ \t]*\|/.test(markdown.slice(begin, end))) return false;
  // Its block's bounds by the blank lines found once, and its kind once
  let low = 0;
  let high = blocks.blanks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (blocks.blanks[middle] < begin) low = middle + 1;
    else high = middle;
  }
  const blockStart = low > 0 ? blocks.blanks[low - 1] : 0;
  const known = blocks.grid.get(blockStart);
  if (known !== undefined) return known;
  const next = low < blocks.blanks.length ? blocks.blanks[low] : markdown.length;
  const grid = /^[ \t]*\+(?:[-=:]+\+)+[ \t]*$/m.test(markdown.slice(blockStart, next));
  blocks.grid.set(blockStart, grid);
  return grid;
}

/** The places of a text's blank lines, and whether each block, by its
 *  start, is a grid table's, found as a value in it asks */
interface Blocks { blanks: number[]; grid: Map<number, boolean> }

/** A value's warning with where it is: `file:line:col: message`, the
 *  shortcode's start, its file's issue's line, or the `values:` key's */
export interface LocatedWarning { message: string; located: string }

/** A Markdown file, the name it's told of by, and as a paper's section, its
 *  own path and its conflict with the paper's values (see sectionConflict) */
export interface NamedText { file: string; text: string; path?: string; conflict?: { offset: number; message: string } }

/** `offset` in `source`, as a compiler gives it: `file:line:col` */
export function placeOf(source: NamedText, offset: number): string {
  const before = source.text.slice(0, offset);
  return source.file + ':' + before.split('\n').length + ':' + (offset - before.lastIndexOf('\n'));
}

/** Whether the paper `within` shows the shortcode at `start` to `end` of a
 *  section, by the file, line and text of each its assembled text shows, or
 *  of the paper itself, which has no `path` */
export function shownIn({ assembled, origins }: Pick<PaperInSections, 'assembled' | 'origins'>): (source: { path?: string; text: string }, usage: { start: number; end: number }) => boolean {
  let shown: Set<string> | undefined;
  const starts = new Map<string, number[]>();
  const keyOf = ({ path, line }: LineOrigin, src: string) => line + ' ' + src + ' ' + path;
  return ({ path, text }, { start, end }) => {
    if (path === undefined) return true;
    if (!shown) {
      shown = new Set();
      let line = 0, from = 0;
      for (const usage of scanValues(assembled)) {
        line += lineCount(assembled.slice(from, usage.start)) - 1;
        from = usage.start;
        if (origins[line]) shown.add(keyOf(origins[line], assembled.slice(usage.start, usage.end)));
      }
    }
    let lines = starts.get(path);
    if (!lines) starts.set(path, lines = computeLineStarts(text));
    // The last line that starts at or before it
    let low = 0, high = lines.length;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (lines[middle] <= start) low = middle;
      else high = middle;
    }
    return shown.has(keyOf({ path, line: low }, text.slice(start, end)));
  };
}

/** A paper's sections, each with the name it's told of by */
export type NamedSections = PaperInSections & { sections: (MarkdownSection & NamedText)[] };

/** The warnings of `markdown`'s values in `set`, and of those in the files
 *  it includes, `within.sections`, which show in the same set, each where it
 *  is, in its file, `file` for `markdown`, for the CLI and CI. Not one of a
 *  section where the paper doesn't show it (see shownIn). */
export function locatedValueWarnings(markdown: string, set: ValueSet, file: string, within?: NamedSections): LocatedWarning[] {
  const paper: NamedText = { file, text: markdown };
  const out: LocatedWarning[] = [];
  const seen = new Set<string>();
  const add = (offset: number, message: string, source: NamedText = paper) => {
    const located = placeOf(source, offset) + ': ' + message;
    if (seen.has(located)) return;
    seen.add(located);
    out.push({ message, located });
  };
  const lineStart = (line: number) => {
    let at = 0;
    for (let k = 0; k < line && at >= 0; k++) at = markdown.indexOf('\n', at) + 1 || -1;
    return Math.max(0, at);
  };
  const issued = new Set(set.issues.map(issue => issue.message));
  for (const issue of set.issues) add(lineStart(issue.line), issue.message);
  const key = /^values:/m.exec(markdown);
  for (const warning of set.warnings) if (!issued.has(warning)) add(key ? key.index : 0, warning);
  const shown = within && shownIn(within);
  const unread: NonNullable<ReturnType<typeof resolveValue>['unread']>[] = [];
  for (const source of [paper, ...within?.sections ?? []]) {
    if (source.conflict) add(source.conflict.offset, source.conflict.message, source);
    for (const usage of scanValues(source.text)) {
      if (shown && !shown(source, usage)) continue;
      if (usage.problem) { add(usage.start, source.text.slice(usage.start, usage.end) + ': ' + usage.problem, source); continue; }
      const result = resolveValue(set, usage.key, usage.options, usage.shortcode);
      if (result.unread) unread.push(result.unread);
      for (const warning of result.warnings) add(usage.start, warning, source);
    }
  }
  if (unread.length) add(key ? key.index : 0, unreadValuesWarning(unread));
  return out;
}

/** `markdown` with each value's shortcode as its text from `set`, and
 *  each warning, a value that shows its shortcode kept as written */
export function resolvedMarkdown(markdown: string, set: ValueSet): { markdown: string; warnings: string[] } {
  const warnings: string[] = [];
  const warn = (message: string) => { if (!warnings.includes(message)) warnings.push(message); };
  const parts: string[] = [];
  const blocks: Blocks = { blanks: [...markdown.matchAll(/\n(?=\n)/g)].map(match => match.index), grid: new Map() };
  let at = 0;
  for (const usage of scanValues(markdown)) {
    if (usage.start < at) continue;
    parts.push(markdown.slice(at, usage.start));
    const src = markdown.slice(usage.start, usage.end);
    at = usage.end;
    if (usage.problem) {
      warn(src + ': ' + usage.problem);
      parts.push(src);
      continue;
    }
    const { text, warnings: own } = resolveValue(set, usage.key, usage.options, usage.shortcode);
    for (const warning of own) warn(warning);
    if (text === undefined) { parts.push(src); continue; }
    // At a line's start, or after a quote's > or a list's marker, a value
    // mustn't read as a block's marker, as `1. million` would a list's, nor
    // a number with the text's . after it, as `{{< var n >}}. The` would
    const lineBegin = markdown.lastIndexOf('\n', usage.start - 1) + 1;
    const lineEnd = markdown.indexOf('\n', usage.end) < 0 ? markdown.length : markdown.indexOf('\n', usage.end);
    const grid = inGridTable(markdown, lineBegin, lineEnd, blocks);
    const before = markdown.slice(lineBegin, usage.start);
    // A grid table's cell is read as blocks, so its start is a line's too
    const lineStart = /^(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)])[ \t]+)*[ \t]*>?[ \t]*$/.test(before) || grid && /\|[ \t]*$/.test(before);
    let shown = lineStart ? escapedLineStart(escapedText(text)) : escapedText(text);
    // Its line as written out so far, values before it on it included, as
    // `{{< var n >}}{{< var n >}}. Results`, whose 1212. would be a list's
    if (/^\d{1,9}$/.test(shown) && /^[.)](?:[ \t]|\n|$)/.test(markdown.slice(usage.end))) {
      const out = parts.join('');
      const lead = lineStart ? undefined : /^(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)])[ \t]+)*[ \t]*>?[ \t]*(\d+)$/.exec(out.slice(out.lastIndexOf('\n') + 1));
      if (lineStart || lead && (lead[1] + shown).length <= 9) shown += '\\';
    }
    // In a grid table's row, the cell keeps its width, so its | stays under
    // the border's +: padded, or taking the spaces after it
    if (grid) {
      const after = markdown.slice(usage.end, lineEnd);
      const room = /^ */.exec(after)![0].length;
      const extra = shown.length - src.length;
      // The rest of its cell, to the next |, where text follows the value,
      // as `.5` after it, which the padding goes after
      const cellEnd = after.indexOf('|');
      const rest = cellEnd < 0 ? after : after.slice(0, cellEnd);
      const alone = !/\{\{</.test(rest);
      if (extra <= 0 && (room > 0 || after.startsWith('|'))) shown += ' '.repeat(-extra);
      else if (extra <= 0 && cellEnd > 0 && alone) {
        shown += rest.replace(/ *$/, spaces => spaces + ' '.repeat(-extra));
        at += cellEnd;
      } else if (extra > 0 && extra < room) at += extra;
      else {
        warn(src + (extra > 0 ? ' is wider than its grid table cell has room for' : ' can\'t be refitted in its grid table cell') + ', so it\'s kept as written. Widen the column.');
        shown = src;
      }
    }
    parts.push(shown);
  }
  parts.push(markdown.slice(at));
  return { markdown: parts.join(''), warnings };
}
