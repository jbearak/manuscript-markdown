import { embedLineBreaks, MAX_EMBED_CELLS, type HtmlTableMeta, type HtmlTableRow, type HtmlTableCell, type HtmlTableRun } from './html-table-parser';

/**
 * RFC 4180-compliant CSV/TSV parser.
 * Handles quoted fields with embedded newlines, escaped quotes (""), and
 * fields containing the delimiter.
 */
export function parseCsv(content: string, delimiter: string, options?: {
  excelText?: (row: number, column: number) => void;
  /** Past this many cells, the rows that fit, with this called, in place
   *  of refusing the table past an embed's limit */
  truncate?: { cells: number; truncated: () => void };
}): string[][] {
  if (!content || content.trim() === '') return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  // The table's cells, rows times its widest row, as export pads each
  // row to it: refuse past the embed limit as soon as the parse gets there
  let widest = 0;
  const limit = options?.truncate?.cells ?? MAX_EMBED_CELLS;
  let over = false;
  const pushField = (field: string) => {
    row.push(field);
    if (row.length > widest) widest = row.length;
    if ((rows.length + 1) * widest > limit) {
      if (!options?.truncate) throw new Error('The table is too large to embed (limit ' + MAX_EMBED_CELLS + ' cells)');
      over = true;
    }
  };

  while (i < content.length && !over) {
    // esttab forces text with ="…". Only the values reader opts in.
    if (options?.excelText && content.startsWith('="', i)) {
      options.excelText(rows.length, row.length);
      i++;
    }
    if (content[i] === '"') {
      // Quoted field
      i++; // skip opening quote
      // Built of slices up to each quote, not a character at a time, whose
      // string takes some 35 times the field's length
      const parts: string[] = [];
      while (i < content.length) {
        const quote = content.indexOf('"', i);
        if (quote === -1) {
          parts.push(content.slice(i));
          i = content.length;
          break;
        }
        parts.push(content.slice(i, quote));
        if (quote + 1 < content.length && content[quote + 1] === '"') {
          // Escaped quote
          parts.push('"');
          i = quote + 2;
        } else {
          // End of quoted field
          i = quote + 1; // skip closing quote
          break;
        }
      }
      pushField(parts.join(''));
    } else {
      // Unquoted field — read until delimiter or newline
      const start = i;
      while (i < content.length && content[i] !== delimiter && content[i] !== '\n' && content[i] !== '\r') i++;
      pushField(content.slice(start, i));
    }
    if (content[i] === delimiter) {
      i++;
      // A delimiter at the end opens one last, empty field.
      if (i === content.length) pushField('');
    } else if (content[i] === '\r' || content[i] === '\n') {
      i += content[i] === '\r' && content[i + 1] === '\n' ? 2 : 1;
      rows.push(row);
      row = [];
    }
  }
  if (over) {
    options!.truncate!.truncated();
    // The rows whole within the limit, at the widest of those kept, not
    // of the row refused
    let kept = 0;
    let width = 0;
    for (const done of rows) {
      const next = Math.max(width, done.length);
      if ((kept + 1) * next > limit) break;
      width = next;
      kept++;
    }
    rows.length = kept;
    return rows;
  }
  if (row.length) rows.push(row);
  return rows;
}

/**
 * Convert a 2D string array into HtmlTableMeta.
 * Cell content is stored as raw text. Newlines within cells become hardbreak runs.
 */
export function csvToHtmlTableMeta(rows: string[][], headerCount: number): HtmlTableMeta {
  const countBreaks = embedLineBreaks();
  const tableRows: HtmlTableRow[] = rows.map((row, rowIdx) => {
    const cells: HtmlTableCell[] = row.map(cellText => {
      countBreaks(cellText);
      const lines = cellText.split(/\r\n?|\n/);
      const runs: HtmlTableRun[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) {
          runs.push({ type: 'hardbreak', text: '' });
        }
        runs.push({ type: 'text', text: lines[i] });
      }
      return { runs };
    });
    return { cells, header: rowIdx < headerCount };
  });
  return { rows: tableRows };
}

/**
 * A CSV or TSV text's cells as parseCsv reads them, with excelText and
 * truncate, but kept as where each is in the text, a few bytes a cell, of
 * which a cell's string is made only as it's asked for (see scanCsv).
 */
export interface CsvCells {
  /** Its rows, those kept where it was truncated */
  length: number;
  /** A row's cells, as parseCsv's row has them */
  width(row: number): number;
  /** A cell's text, as parseCsv gives it: a quoted cell's without its
   *  quotes, each "" in it one " */
  text(row: number, column: number): string;
  /** The line each row starts on, from 0: one per row before it, and one
   *  per line end, \r\n, \r or \n, inside its cells, which only a quoted
   *  cell holds */
  lines: Int32Array;
  /** Whether it had more cells than truncate allows, so only its rows
   *  whole within it were kept */
  truncated: boolean;
  /** The text read, and where a cell's text is in it, a quoted cell's
   *  inside its quotes, its "" each read as one " */
  source: string;
  start(row: number, column: number): number;
  end(row: number, column: number): number;
}

/**
 * The cells of `content` as parseCsv(content, delimiter, options) reads
 * them, each by where it starts and ends in the text, a quoted one's start
 * stored as -1 - start, so a large table holds no string a cell. It reads
 * as parseCsv does, character for character: a quoted cell to its closing
 * quote, past each "", or to the end of the text, then a new cell where
 * anything but a delimiter or line end follows it; ="..." reported to
 * excelText; a delimiter that ends the text opening one last, empty cell;
 * and past truncate's cells, the rows whole within it, by the widest of
 * those kept.
 */
export function scanCsv(content: string, delimiter: string, options: {
  excelText?: (row: number, column: number) => void;
  truncate: { cells: number };
}): CsvCells {
  let capacity = 1024;
  let starts = new Int32Array(capacity);
  let ends = new Int32Array(capacity);
  // Each row's first cell's number, and the line it starts on
  let rowStarts = new Int32Array(256);
  let lines = new Int32Array(256);
  let cells = 0;
  let rows = 0;
  // The cells of the row being read, and the line ends inside them
  let rowCells = 0;
  let rowEnds = 0;
  let line = 0;
  let widest = 0;
  let over = false;
  const limit = options.truncate.cells;
  const pushCell = (start: number, end: number) => {
    if (cells === capacity) {
      // As many as the text will have at the cells it's had so far, and a
      // few more, not twice as many, whose arrays outgrown are kept till
      // they're collected; by its end, as a quoted cell's start is negative
      capacity = Math.max(Math.ceil(capacity * 1.25), Math.min(Math.ceil(cells * (content.length / Math.max(end, 1)) * 1.02), capacity * 64, limit + widest));
      const moreStarts = new Int32Array(capacity);
      moreStarts.set(starts);
      starts = moreStarts;
      const moreEnds = new Int32Array(capacity);
      moreEnds.set(ends);
      ends = moreEnds;
    }
    starts[cells] = start;
    ends[cells++] = end;
    rowCells++;
    if (rowCells > widest) widest = rowCells;
    if ((rows + 1) * widest > limit) over = true;
  };
  const pushRow = () => {
    if (rows + 1 >= rowStarts.length) {
      const moreStarts = new Int32Array(rowStarts.length * 2);
      moreStarts.set(rowStarts);
      rowStarts = moreStarts;
      const moreLines = new Int32Array(lines.length * 2);
      moreLines.set(lines);
      lines = moreLines;
    }
    lines[rows] = line;
    line += 1 + rowEnds;
    rows++;
    rowStarts[rows] = cells;
    rowCells = 0;
    rowEnds = 0;
  };
  if (content && content.trim() !== '') {
    let i = 0;
    while (i < content.length && !over) {
      if (options.excelText && content.startsWith('="', i)) {
        options.excelText(rows, rowCells);
        i++;
      }
      if (content.charCodeAt(i) === 34) {
        // Quoted: to the first quote not followed by another, the line
        // ends inside it counted
        const start = ++i;
        for (;;) {
          const quote = content.indexOf('"', i);
          const stop = quote < 0 ? content.length : quote;
          for (let k = i; k < stop; k++) {
            const c = content.charCodeAt(k);
            if (c === 10 || c === 13 && content.charCodeAt(k + 1) !== 10) rowEnds++;
          }
          if (quote < 0) {
            i = content.length;
            pushCell(-1 - start, i);
            break;
          }
          if (quote + 1 < content.length && content.charCodeAt(quote + 1) === 34) {
            i = quote + 2;
            continue;
          }
          i = quote + 1;
          pushCell(-1 - start, quote);
          break;
        }
      } else {
        const start = i;
        while (i < content.length && content[i] !== delimiter && content[i] !== '\n' && content[i] !== '\r') i++;
        pushCell(start, i);
      }
      if (content[i] === delimiter) {
        i++;
        if (i === content.length) pushCell(i, i);
      } else if (content[i] === '\r' || content[i] === '\n') {
        i += content[i] === '\r' && content[i + 1] === '\n' ? 2 : 1;
        pushRow();
      }
    }
    if (!over && rowCells) pushRow();
  }
  let kept = rows;
  if (over) {
    // The rows whole within the limit, at the widest of those kept, not
    // of the row refused
    let width = 0;
    kept = 0;
    for (let r = 0; r < rows; r++) {
      const next = Math.max(width, rowStarts[r + 1] - rowStarts[r]);
      if ((kept + 1) * next > limit) break;
      width = next;
      kept++;
    }
  }
  const used = rowStarts[kept];
  const at = starts.slice(0, used);
  const to = ends.slice(0, used);
  const first = rowStarts.slice(0, kept + 1);
  return {
    length: kept,
    width: r => first[r + 1] - first[r],
    text(r, c) {
      const k = first[r] + c;
      const start = at[k];
      if (start >= 0) return content.slice(start, to[k]);
      const quoted = content.slice(-1 - start, to[k]);
      return quoted.includes('"') ? quoted.replaceAll('""', '"') : quoted;
    },
    lines: lines.slice(0, kept),
    truncated: over,
    source: content,
    start(r, c) {
      const start = at[first[r] + c];
      return start >= 0 ? start : -1 - start;
    },
    end: (r, c) => to[first[r] + c],
  };
}
