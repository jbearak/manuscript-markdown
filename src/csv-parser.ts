import { MAX_EMBED_CELLS, type HtmlTableMeta, type HtmlTableRow, type HtmlTableCell, type HtmlTableRun } from './html-table-parser';

/**
 * RFC 4180-compliant CSV/TSV parser.
 * Handles quoted fields with embedded newlines, escaped quotes (""), and
 * fields containing the delimiter.
 */
export function parseCsv(content: string, delimiter: string): string[][] {
  if (!content || content.trim() === '') return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  // The table's cells, rows times its widest row, as export pads each
  // row to it: refuse past the embed limit as soon as the parse gets there
  let widest = 0;
  const pushField = (field: string) => {
    row.push(field);
    if (row.length > widest) widest = row.length;
    if ((rows.length + 1) * widest > MAX_EMBED_CELLS) {
      throw new Error('The table is too large to embed (limit ' + MAX_EMBED_CELLS + ' cells)');
    }
  };

  while (i < content.length) {
    // Skip \r in CRLF
    if (content[i] === '\r') {
      i++;
      continue;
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
      // After a quoted field, expect delimiter or newline or end
      if (i < content.length && content[i] === '\r') i++;
      if (i < content.length && content[i] === delimiter) {
        i++; // skip delimiter
        // One that ends the input opens an empty field, which the loop,
        // out of input, never reads
        if (i === content.length) pushField('');
      } else if (i < content.length && content[i] === '\n') {
        i++; // skip newline
        rows.push(row);
        row = [];
      } else {
        // end of input — handled after loop
      }
    } else {
      // Unquoted field — read until delimiter or newline
      const start = i;
      while (i < content.length && content[i] !== delimiter && content[i] !== '\n' && content[i] !== '\r') i++;
      pushField(content.slice(start, i));
      if (i < content.length && content[i] === '\r') i++;
      if (i < content.length && content[i] === delimiter) {
        i++; // skip delimiter
        // One that ends the input opens an empty field, which the loop,
        // out of input, never reads
        if (i === content.length) pushField('');
      } else if (i < content.length && content[i] === '\n') {
        i++; // skip newline
        rows.push(row);
        row = [];
      }
    }
  }

  // Push last row if it has content.
  // Suppress only if it's a single empty-string field caused by a trailing newline.
  if (row.length > 0) {
    const isTrailingNewline = row.length === 1 && row[0] === '' && rows.length > 0
      && (content.endsWith('\n') || content.endsWith('\r\n'));
    if (!isTrailingNewline) {
      rows.push(row);
    }
  }

  return rows;
}

/**
 * Convert a 2D string array into HtmlTableMeta.
 * Cell content is stored as raw text. Newlines within cells become hardbreak runs.
 */
export function csvToHtmlTableMeta(rows: string[][], headerCount: number): HtmlTableMeta {
  // A line break is two runs, and a quoted cell may hold any number of
  // them, which the cell limit doesn't see: count them, before any split,
  // against the same limit
  let breaks = 0;
  for (const row of rows) {
    for (const cellText of row) {
      for (let at = cellText.indexOf('\n'); at !== -1; at = cellText.indexOf('\n', at + 1)) {
        if (++breaks > MAX_EMBED_CELLS) {
          throw new Error('The table has too many line breaks to embed (limit ' + MAX_EMBED_CELLS + ')');
        }
      }
    }
  }
  const tableRows: HtmlTableRow[] = rows.map((row, rowIdx) => {
    const cells: HtmlTableCell[] = row.map(cellText => {
      const lines = cellText.split('\n');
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
