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
