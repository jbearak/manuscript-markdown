// Shared grid table preprocessing — used by both md-to-docx and the preview plugin.

import { computeMarkdownRegions, endsListInPlace, isInsideCodeRegion, regionAt, type MarkdownRegions } from './code-regions';
import { criticSpanAt } from './inline-syntax';
import { countBlockTokens } from './parse-limits';

// A colon at either end of a column's dashes sets its alignment, as in +:==+==:+
export const GRID_TABLE_SEPARATOR_RE = /^\+:?[-=]+:?(\+:?[-=]+:?)*\+$/;
export const GRID_TABLE_PLACEHOLDER_PREFIX = '<!-- MANUSCRIPT_GRID_TABLE:';

export type TableAlign = 'left' | 'center' | 'right';

export interface GridTableData {
  rows: Array<{ cells: string[]; header: boolean }>;
  colWidths?: number[]; // inner character widths of each column, derived from +---+---+ separators
  aligns?: Array<TableAlign | null>; // each column's alignment, from the colons of the header's separator, or the top one
}

/** The table a placeholder's base64 JSON holds, or null when it isn't one
 * this file would write. A document may spell a placeholder itself, so its
 * shape is checked here, once, for every reader: a row without cells, or a
 * cell that isn't a string, threw out of the preview's render */
export function decodeGridPlaceholder(b64: string): GridTableData | null {
  // Only as base64 is written: Node and Bun skip or read other characters
  // differently, so an import in one could miss an image the other exports
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const { rows, colWidths, aligns } = data as Record<string, unknown>;
  // Rows of as many cells as it has columns, and a width for each, as
  // preprocessGridTables writes them: export indexed widths it wasn't given
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const columns = Array.isArray(rows[0]?.cells) ? rows[0].cells.length : 0;
  if (columns === 0) return null;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !Array.isArray(row.cells) || row.cells.length !== columns || typeof row.header !== 'boolean') return null;
    for (const cell of row.cells) if (typeof cell !== 'string') return null;
  }
  if (colWidths !== undefined
    && !(Array.isArray(colWidths) && colWidths.length === columns && colWidths.every(w => Number.isSafeInteger(w) && w >= 0))) return null;
  if (aligns !== undefined && !Array.isArray(aligns)) return null;
  return data as GridTableData;
}

// East Asian Wide / Fullwidth code-point ranges (UAX #11).  Characters in
// these ranges occupy two terminal columns, as do emoji (see getDisplayWidth).
function isFullWidth(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||  // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x303e) ||  // CJK Radicals, Kangxi, Symbols
    (cp >= 0x3040 && cp <= 0x33bf) ||  // Hiragana, Katakana, CJK compat
    (cp >= 0x3400 && cp <= 0x4dbf) ||  // CJK Extension A
    (cp >= 0x4e00 && cp <= 0xa4cf) ||  // CJK Unified, Yi
    (cp >= 0xac00 && cp <= 0xd7af) ||  // Hangul Syllables
    (cp >= 0xf900 && cp <= 0xfaff) ||  // CJK Compatibility Ideographs
    (cp >= 0xfe10 && cp <= 0xfe6f) ||  // Vertical forms, CJK compat forms
    (cp >= 0xff01 && cp <= 0xff60) ||  // Fullwidth Latin/Symbols
    (cp >= 0xffe0 && cp <= 0xffe6) ||  // Fullwidth Signs
    (cp >= 0x1f200 && cp <= 0x1f2ff) || // Enclosed Ideographic Supplement
    (cp >= 0x20000 && cp <= 0x2ffff) || // CJK Extension B–F
    (cp >= 0x30000 && cp <= 0x3ffff)    // CJK Extension G+
  );
}

const ZERO_WIDTH_RE = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const EMOJI_RE = /^\p{Emoji}$/u;
const EMOJI_PRESENTATION_RE = /^\p{Emoji_Presentation}$/u;
const MODIFIER_BASE_RE = /^\p{Emoji_Modifier_Base}$/u;

/**
 * A string's width in the columns of a monospace editor, as Pandoc counts
 * them in a grid table: two for a wide character, as a CJK one, or an emoji,
 * and none for a combining mark or a format character, as a soft hyphen. A
 * variation selector-16 after an emoji makes it wide, as ✔️, as does a skin
 * tone after an emoji it modifies, as ☝🏽, where a skin tone after another
 * character counts two. A joiner after an emoji, or after either of these,
 * takes the emoji's width away, so a sequence it joins counts as its last
 * emoji, as 🏳‍🌈, which counts two, as 🌈 does. A regional indicator counts
 * one, so a flag, two of them, counts two.
 */
export function getDisplayWidth(str: string): number {
  let width = 0;
  for (const w of characterWidths(str)) width += w;
  return width;
}

/** The width of each character of `str`, by code point, as getDisplayWidth
 *  counts it in its sequence, as a skin tone counts none after an emoji */
function characterWidths(str: string): number[] {
  const widths: number[] = [];
  // The last character, and the first of those whose widths a joiner after
  // them takes away: the last one that modifies none, and those modifying it
  let last = '';
  let start = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0)!;
    let w: number;
    if (cp < 0x7f) {
      // ASCII, which is most text, without the tests of its properties
      w = 1;
      start = widths.length;
    } else if (cp === 0xfe0f && EMOJI_RE.test(last) && !EMOJI_PRESENTATION_RE.test(last)
      || cp >= 0x1f3fb && cp <= 0x1f3ff && MODIFIER_BASE_RE.test(last)) {
      // A variation selector-16 after a narrow emoji, or a skin tone after
      // an emoji it modifies, makes it wide
      w = 2 - widths[widths.length - 1];
    } else if (cp === 0x200d && (EMOJI_RE.test(last) || last === '\ufe0f')) {
      // A joiner after an emoji, or a variation selector or skin tone after
      // one, takes its width away
      for (let k = start; k < widths.length; k++) widths[k] = 0;
      w = 0;
      start = widths.length;
    } else {
      w = ZERO_WIDTH_RE.test(ch) ? 0
        : cp >= 0x1f1e6 && cp <= 0x1f1ff ? 1
          : isFullWidth(cp) || EMOJI_PRESENTATION_RE.test(ch) ? 2 : 1;
      start = widths.length;
    }
    last = ch;
    widths.push(w);
  }
  return widths;
}

/** The alignment a column's dashes in a separator set: :-- left, :-: center, --: right */
export function separatorAlign(dashes: string): TableAlign | null {
  const left = dashes.startsWith(':');
  const right = dashes.endsWith(':');
  return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
}

/** A decoded table's alignment of a column, if it's one a separator gives:
 *  the placeholder is an HTML comment, which the Markdown can also hold, so
 *  its JSON can hold anything */
export function gridColumnAlign(data: { aligns?: unknown }, ci: number): TableAlign | null {
  const align: unknown = Array.isArray(data.aligns) ? data.aligns[ci] : undefined;
  return align === 'left' || align === 'center' || align === 'right' ? align : null;
}

export interface GridTableSourceMapEntry {
  outputStart: number;
  outputEnd: number;
  sourceStart: number;
  sourceEnd: number;
}

/** A grid row's first line relative to the top border, and the UTF-16
 * column where each cell's text starts on each line. Only the language
 * server needs these, keyed by the top border's line. */
export interface GridRowSource {
  line: number;
  columns: number[][];
}
export type GridSources = Map<number, GridRowSource[]>;

/** The entry of `sourceMap` whose placeholder holds `start` to `end` in
 *  the output, found by bisection: its entries are in order and apart, one
 *  placeholder line each, so a long document's many tables' warnings
 *  don't each scan them all */
export function gridTableSourceAt(sourceMap: readonly GridTableSourceMapEntry[], start: number, end: number): GridTableSourceMapEntry | undefined {
  let lo = 0;
  let hi = sourceMap.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sourceMap[mid].outputStart <= start) lo = mid + 1;
    else hi = mid;
  }
  const entry = sourceMap[lo - 1];
  return entry && end <= entry.outputEnd ? entry : undefined;
}

/** `text` without the spaces and tabs at its end, found from the end, as
 *  /[ \t]+$/ rescanned a run of them inside a cell from each of its
 *  characters */
function withoutTrailingBlanks(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  return text.slice(0, end);
}

/** Only spaces and tabs pad a grid cell. Keep all but one leading
 * space or tab on continuation lines, where a comment can use them.
 * When tracking positions, record the start after removing padding. */
export function gridCellText(text: string, first = true, starts?: number[], column = 0): string {
  const unpadded = text.replace(first ? /^[ \t]+/ : /^[ \t]/, '');
  starts?.push(column + text.length - unpadded.length);
  return withoutTrailingBlanks(unpadded);
}

export interface GridTablePreprocessResult {
  output: string;
  sourceMap: GridTableSourceMapEntry[];
  /** For each line of `output`, the line of the Markdown it comes from: a
   *  placeholder's, and the blank lines around it, the table's first */
  lines: number[];
}

/**
 * Detect Pandoc-style grid tables in markdown and replace them with
 * HTML-comment placeholders carrying JSON-encoded table data.
 * This runs before markdown-it tokenization so the grid table blocks
 * don't confuse the parser.
 */
export function preprocessGridTables(markdown: string): string {
  return preprocessGridTablesWithSourceMap(markdown).output;
}

/** The first line past a possible grid. A pipe table immediately below
 *  its last border can look like more grid cells. Only split there when
 *  the block parser found a table, so an unfinished row stays with its grid. */
export function gridTableEnd(lines: string[], start: number, startsPipeTable: (line: number) => boolean): number {
  let end = start + 1;
  let pastBorder = end;
  for (; end < lines.length; end++) {
    const line = lines[end].trim();
    if (GRID_TABLE_SEPARATOR_RE.test(line)) pastBorder = end + 1;
    else if (!line.startsWith('|') || !line.endsWith('|')) break;
  }
  return pastBorder >= start + 3 && pastBorder < end && startsPipeTable(pastBorder) ? pastBorder : end;
}

/** Preprocess grid tables and retain placeholder-to-source ranges for diagnostics. */
export function preprocessGridTablesWithSourceMap(markdown: string, sources?: GridSources): GridTablePreprocessResult {
  const lines = markdown.split('\n');
  const lineOffsets: number[] = [];
  let inputOffset = 0;
  for (const line of lines) { lineOffsets.push(inputOffset); inputOffset += line.length + 1; }
  const result: string[] = [];
  const sourceLines: number[] = [];
  const push = (line: string, from: number) => { result.push(line); sourceLines.push(from); };
  const replacements: Array<{ resultIndex: number; sourceStart: number; sourceEnd: number }> = [];
  let i = 0;
  // The code blocks and HTML blocks markdown-it reads, as a fence and the
  // lines after it to one that closes it or to the end of the list item
  // it's in, or a <div> and the lines after it to a blank line, which a
  // grid table's lines in are text of, as a pipe table's are, found once,
  // where there's a grid table. A fence's line in an HTML block opens no
  // code block. And the list items, where a placeholder, at a line's start,
  // ends the list, which goes on past the table in the Markdown, so the
  // table stays text where a block after it in the item would go on past
  // the list (see endsListInPlace)
  let parsed: MarkdownRegions | undefined;
  const regions = () => parsed ??= computeMarkdownRegions(markdown,
    { inlineCode: false, html: 'all', includeLists: true, includeTables: true, exportQuotes: true, gridBorder: GRID_TABLE_SEPARATOR_RE });
  const inBlock = (start: number, end: number) => {
    const found = regions();
    return isInsideCodeRegion(start, found.codeRegions) || isInsideCodeRegion(start, found.htmlRegions) || !endsListInPlace(start, end, found);
  };

  while (i < lines.length) {
    if (GRID_TABLE_SEPARATOR_RE.test(lines[i].trim()) && !/^(?: {4}|\t)/.test(lines[i])) {
      // Potential grid table start — collect all lines until we leave the table
      const start = i;
      i = gridTableEnd(lines, start, line => regionAt(lineOffsets[line], regions().tableRegions)?.start === lineOffsets[line]);
      const tableLines = lines.slice(start, i);

      // Validate: must start and end with separator, have at least 3 lines
      if (tableLines.length >= 3 && GRID_TABLE_SEPARATOR_RE.test(tableLines[tableLines.length - 1].trim())) {
        const rows: GridRowSource[] | undefined = sources && [];
        // Before it's read, in a code block too, as each of its lines takes a
        // string for each column, about four of them as much as a token, as
        // much as one for each other | in it, and some for each character
        const columns = tableLines[0].split('+').length - 2;
        for (const line of tableLines) if (line.trimStart().startsWith('|')) countBlockTokens(result, columns / 4 + line.length / (/[^\0-\x7f]/.test(line) ? 8 : 16) + Math.max(0, line.split('|').length - 2 - columns));
        const parsed = parseGridTable(tableLines, rows);
        if (parsed && parsed.rows.length > 0 && !inBlock(lineOffsets[start], lineOffsets[i - 1] + lines[i - 1].length)) {
          countBlockTokens(result, 3 * parsed.rows.length * parsed.rows[0].cells.length);
          if (rows) sources?.set(start, rows);
          const json = JSON.stringify(parsed);
          // Base64-encode to prevent cell content containing '-->' from
          // breaking the HTML comment wrapper.
          const encoded = Buffer.from(json).toString('base64');
          // Ensure blank lines around the placeholder so markdown-it treats
          // it as an html_block (Type 2: HTML comment).
          if (result.length > 0 && result[result.length - 1].trim() !== '') {
            push('', start);
          }
          const placeholder = GRID_TABLE_PLACEHOLDER_PREFIX + encoded + ' -->';
          const resultIndex = result.length;
          push(placeholder, start);
          replacements.push({
            resultIndex,
            sourceStart: lineOffsets[start],
            sourceEnd: lineOffsets[start] + tableLines.join('\n').length,
          });
          push('', start);
          continue;
        }
      }

      // Not a valid grid table — emit lines as-is
      for (let j = start; j < i; j++) {
        push(lines[j], j);
      }
    } else {
      push(lines[i], i);
      i++;
    }
  }

  const output = result.join('\n');
  const sourceMap: GridTableSourceMapEntry[] = [];
  const outputLineOffsets: number[] = [];
  let outputOffset = 0;
  for (const line of result) { outputLineOffsets.push(outputOffset); outputOffset += line.length + 1; }
  for (const replacement of replacements) {
    const outputStart = outputLineOffsets[replacement.resultIndex];
    const outputEnd = outputStart + result[replacement.resultIndex].length;
    sourceMap.push({ outputStart, outputEnd, sourceStart: replacement.sourceStart, sourceEnd: replacement.sourceEnd });
  }
  return { output, sourceMap, lines: sourceLines };
}

/** A grid table's line by characters, with each one's display column and
 *  its | signs, and the indices of those under the separator's + signs, by
 *  display columns and by characters, -1 where none is */
interface GridLine {
  chars: string[];
  columns: number[];
  pipes: Array<{ k: number; column: number }>;
  display: number[];
  index: number[];
}

function gridLine(line: string, boundaries: number[]): GridLine {
  const chars: string[] = [];
  const columns: number[] = [];
  const display = new Map<number, number>();
  const index = new Map<number, number>();
  const pipes: Array<{ k: number; column: number }> = [];
  // Each character's width in its sequence, as the padding counts it
  const widths = characterWidths(line);
  let width = 0;
  let offset = 0;
  for (const ch of line) {
    const k = chars.length;
    chars.push(ch);
    columns.push(width);
    if (ch === '|') {
      display.set(width, k);
      index.set(offset, k);
      pipes.push({ k, column: width });
    }
    width += widths[k];
    offset += ch.length;
  }
  const at = (columns: Map<number, number>) => boundaries.map(b => columns.get(b) ?? -1);
  const result = { chars, columns, pipes, display: at(display), index: at(index) };
  // Adding a comment can move the next divider past its border's +.
  // Keep aligned rows as written. On a shifted row, prefer the pipes
  // outside complete comments when they account for every divider.
  if (pipes.length > boundaries.length && line.includes('>>') && !fitsLine(result, result.display) && !fitsLine(result, result.index)) {
    const state = { src: line, posMax: line.length };
    const inside = new Set<number>();
    computeMarkdownRegions(line, {
      onInlineMarker(start) {
        const span = criticSpanAt(state, start);
        if (span?.kind !== 'comment') return;
        for (let i = span.contentStart; i < span.contentEnd; i++) {
          if (line[i] === '|') inside.add(index.get(i)!);
        }
        return span.end;
      },
    });
    if (pipes.length - inside.size === boundaries.length) result.pipes = pipes.filter(pipe => !inside.has(pipe.k));
  }
  return result;
}

/** Both edges must be the outer pipes. A pipe inside the last cell can
 *  line up with the final + after an edit that lengthens the cell. */
function fitsLine(line: GridLine, cuts: number[]): boolean {
  return !cuts.includes(-1) && cuts[0] === line.pipes[0].k && cuts[cuts.length - 1] === line.pipes[line.pipes.length - 1].k;
}

/**
 * The text of each column of a grid table's line, between its | signs under
 * the separator's + signs: by display columns, a wide character taking two,
 * as Pandoc reads a table and import pads one. Expand Table pads a table by
 * characters, so a line whose | signs are under the + signs by their
 * indices, and not by display columns, is read by indices. A line neither
 * lines up, as with a character whose width an editor counts otherwise, is
 * cut at its edges and at the | nearest each + between by display columns,
 * or with too few, as a cell spanning columns, at the + signs' display
 * columns.
 *
 * A line can line up both ways, as with narrow characters outside the BMP
 * and wide ones in it, where a | in a cell's text is under a +. The way that
 * fits it (see fitsLine) wins, and where both do, the table's `layout`, the
 * way its lines that fit one way alone are padded, and without one, the way
 * whose edges have a space or the line's end on each side, as import and
 * Expand Table write them, where a | in a cell's text can have text, and
 * else characters, as a table was read before display columns were. Import
 * checks that a table it writes reads back so (see readGridTableCells).
 */
function gridLineCells(line: GridLine, boundaries: number[], first: boolean, layout?: 'display' | 'characters', starts?: number[]): string[] {
  const { chars, columns, pipes } = line;
  // The cuts are code point indices. Count UTF-16 offsets once, even
  // where a wide character or an extra pipe changes which cuts win.
  let counted = 0, offset = 0;
  const cell = (start: number, end: number) => {
    if (starts) while (counted < start) offset += chars[counted++].length;
    return gridCellText(chars.slice(start, end).join(''), first, starts, offset);
  };
  const padded = (cuts: number[]) => cuts.filter(k => (k === 0 || /[ \t]/.test(chars[k - 1]))
    && (k === chars.length - 1 || /[ \t]/.test(chars[k + 1]))).length;
  let cuts = line.display;
  const byIndex = line.index;
  const displayFits = fitsLine(line, cuts);
  const indexFits = fitsLine(line, byIndex) && (!displayFits
    || (layout ? layout === 'characters' : padded(byIndex) >= padded(cuts)));
  if (indexFits) {
    cuts = byIndex;
  } else if (!displayFits && pipes.length >= boundaries.length) {
    const last = boundaries.length - 1;
    let next = 1;
    cuts = boundaries.map((b, c) => {
      // The line's first and last | are its edges, and between them, the
      // nearest | that leaves one for each + after
      if (c === 0) return pipes[0].k;
      if (c === last) return pipes[pipes.length - 1].k;
      // The pipes are in column order. Once the next one is no
      // closer, none after it can win. Keep the earlier pipe on a tie.
      while (next + 1 < pipes.length - (last - c)
        && Math.abs(pipes[next + 1].column - b) < Math.abs(pipes[next].column - b)) next++;
      return pipes[next++].k;
    });
  }
  if (cuts.includes(-1)) {
    // Too few pipes. Walk the display columns once, skipping every
    // character on a boundary, including zero-width characters there.
    let k = 0;
    return boundaries.slice(0, -1).map((b, c) => {
      while (k < chars.length && columns[k] <= b) k++;
      const start = k;
      while (k < chars.length && columns[k] < boundaries[c + 1]) k++;
      return cell(start, k);
    });
  }
  return boundaries.slice(0, -1).map((_b, c) => cell(cuts[c] + 1, cuts[c + 1]));
}

/** The text of each cell of each row of the grid table `lines`, as export
 *  reads them, or null where they don't form one */
export function readGridTableCells(lines: string[]): string[][] | null {
  return parseGridTable(lines)?.rows.map(row => row.cells) ?? null;
}

/** A grid too sparse to pad. An embed reports it because it would
 *  otherwise discard the plain text left in place of the table. */
export function gridPaddingOutgrowsContent(lines: string[], numCols = lines[0].split('+').length - 2): boolean {
  if (numCols * lines.length <= 1_000_000) return false;
  // Each content line takes two arrays of cuts and a string per column,
  // even a short line like "| a |" under a border thousands of columns
  // wide. Bound that padding before allocating it, as on Word import.
  let positions = 0, characters = 0;
  for (const line of lines) {
    if (!line.trimStart().startsWith('|')) continue;
    positions += numCols;
    characters += line.length;
  }
  return positions > 1_000_000 + 4 * characters;
}

/**
 * Parse a block of grid table lines into structured data.
 * Returns null if the lines don't form a valid grid table.
 */
function parseGridTable(lines: string[], sources?: GridRowSource[]): GridTableData | null {
  // Find column boundaries from the first separator line.
  // Compute leading indent so we offset boundary indices when slicing
  // content from untrimmed lines.
  const indent = lines[0].length - lines[0].trimStart().length;
  const firstSep = lines[0].trim();
  const colBoundaries: number[] = [];
  for (let c = 0; c < firstSep.length; c++) {
    if (firstSep[c] === '+') {
      colBoundaries.push(c);
    }
  }
  if (colBoundaries.length < 2) return null;
  const numCols = colBoundaries.length - 1;

  if (gridPaddingOutgrowsContent(lines, numCols)) return null;

  const boundaries = colBoundaries.map(b => b + indent);
  const gridLines = lines.map((line, li) => li > 0 && !GRID_TABLE_SEPARATOR_RE.test(line.trim()) ? gridLine(line, boundaries) : undefined);
  // A table is padded one way: by display columns, as Pandoc and import pad
  // one, or by characters, as Expand Table does, which its lines that fit
  // one way alone show
  let byDisplay = 0;
  let byCharacters = 0;
  for (const line of gridLines) {
    if (!line) continue;
    const display = fitsLine(line, line.display);
    const index = fitsLine(line, line.index);
    if (display && !index) byDisplay++;
    if (index && !display) byCharacters++;
  }

  // Collect rows: content lines between separator lines form a logical row.
  // The '=' separator marks all rows above it as header rows.
  const rows: Array<{ cells: string[]; header: boolean }> = [];
  let currentContent: GridLine[] = [];

  for (let li = 1; li < lines.length; li++) {
    const trimmed = lines[li].trim();
    if (GRID_TABLE_SEPARATOR_RE.test(trimmed)) {
      // This separator ends the current row
      if (currentContent.length > 0) {
        const layout = byCharacters > byDisplay ? 'characters' : byDisplay > byCharacters ? 'display' : undefined;
        const columns = sources && currentContent.map((): number[] => []);
        const lineCells = currentContent.map((line, k) => gridLineCells(line, boundaries, k === 0, layout, columns?.[k]));
        if (columns) sources?.push({ line: li - currentContent.length, columns });
        const cells: string[] = [];
        for (let col = 0; col < numCols; col++) {
          // Blank lines at a cell's end pad it to its row's height, as Pandoc
          // reads them, and aren't line breaks, but a backslash before them
          // ends its line in one
          const text = lineCells.map(cells => cells[col]).join('\n');
          const trimmed = text.replace(/\n+$/, '');
          cells.push(trimmed !== text && /(?<!\\)(?:\\\\)*\\$/.test(trimmed) ? trimmed + '\n' : trimmed);
        }
        // header=false initially; we'll retroactively mark header rows below
        rows.push({ cells, header: false });
      }
      // If this separator uses '=', all rows above it are header rows
      if (/=/.test(trimmed)) {
        for (const row of rows) {
          row.header = true;
        }
      }
      currentContent = [];
    } else if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      currentContent.push(gridLines[li]!);
    } else {
      return null;
    }
  }

  const colWidths: number[] = [];
  for (let c = 0; c < numCols; c++) {
    colWidths.push(colBoundaries[c + 1] - colBoundaries[c] - 1);
  }
  // Alignment, as Pandoc reads it: from the separator under the header, or
  // for a table without one, from the top line
  const headerSep = lines.slice(1).find(line => GRID_TABLE_SEPARATOR_RE.test(line.trim()) && line.includes('='));
  const aligns = (headerSep ?? lines[0]).trim().slice(1, -1).split('+').map(separatorAlign);
  if (rows.length === 0) return null;
  return aligns.length === numCols && aligns.some(Boolean) ? { rows, colWidths, aligns } : { rows, colWidths };
}
