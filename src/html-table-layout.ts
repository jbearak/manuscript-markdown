// How a paper writes an HTML table's tags, which Word has no place for: the
// lines and indents they're on, their case, attributes and groups of rows.
// Import writes a table's tags its own way, so export notes the paper's, with
// none of the cells' content, and import puts what Word has in them, while
// the table they make is still the one Word has. A cell whose content isn't
// text alone has its HTML in a mark of its own (see cellMarkName in
// block-layout.ts), which import writes while it reads as what Word has.
import { extractHtmlTables, type HtmlTableMeta, htmlTablePlaces, type HtmlTableRun } from './html-table-parser';

export interface HtmlLayout {
  /** From the start of the table's line to its first row */
  open: string;
  /** Its rows, each kind once: what is before each cell's content and after
   *  the last's, from the row's start to its end */
  rows: string[][];
  /** The kind of each row, in order */
  of: number[];
  /** What is between each row and the next, where that isn't the same: each
   *  once, and the one after each */
  gaps: string[];
  after: number[];
  /** From its last row's end */
  close: string;
  /** A cell of one paragraph has it in no <p> */
  bare?: true;
}

/** Whether a cell's HTML is text alone, which import writes alike, in a <p>
 *  or in none, as most of the table's are (`bare`) */
export const isPlainCell = (html: string, bare = false): boolean => /^(?:[^\s<>&{}\\$`*_~[\]|=]+(?: [^\s<>&{}\\$`*_~[\]|=]+)*)?$/.test(bare ? html : /^<p>(.*)<\/p>$/.exec(html)?.[1] ?? '<');

const trimmed = (html: string, { from, end }: { from: number; end: number }) => {
  const content = html.slice(from, end), start = from + content.length - content.trimStart().length;
  return { from: start, end: Math.max(start, from + content.trimEnd().length) };
};

/** Each cell's HTML in a table's, without the spaces around it */
export const cellHtmlOf = (html: string): string[][] | undefined =>
  htmlTablePlaces(html)?.map(({ cells }) => cells.map(cell => { const { from, end } = trimmed(html, cell); return html.slice(from, end); }));

/** Each of `texts` once, in turn, and the number of each */
function numbered<T>(texts: readonly T[]): { each: T[]; of: number[] } {
  const numbers = new Map<string, number>(), each: T[] = [];
  const of = texts.map(text => {
    const key = JSON.stringify(text);
    let at = numbers.get(key);
    if (at === undefined) {
      numbers.set(key, at = each.length);
      each.push(text);
    }
    return at;
  });
  return { each, of };
}

/** How a table's tags are written, in `html`, after `indent` on its line */
export function htmlLayoutOf(html: string, indent: string): HtmlLayout | undefined {
  const places = htmlTablePlaces(html);
  if (!places?.length) return undefined;
  const contents = cellHtmlOf(html)!.flat();
  const inParagraphs = contents.filter(content => /^<p[\s>]/i.test(content)).length;
  const rows = places.map(row => {
    let at = row.from;
    const pieces = row.cells.map(cell => {
      const { from, end } = trimmed(html, cell), piece = html.slice(at, from);
      at = end;
      return piece;
    });
    return [...pieces, html.slice(at, row.end)];
  });
  const kinds = numbered(rows), gaps = numbered(places.slice(1).map((row, r) => html.slice(places[r].end, row.from)));
  return {
    open: indent + html.slice(0, places[0].from), rows: kinds.each, of: kinds.of, gaps: gaps.each, after: gaps.of,
    close: html.slice(places[places.length - 1].end), ...inParagraphs * 2 <= contents.length ? { bare: true } : {},
  };
}

const isTexts = (texts: unknown): texts is string[] => Array.isArray(texts) && texts.every(text => typeof text === 'string');
const isNumbers = (numbers: unknown, most: number) => Array.isArray(numbers) && numbers.every(n => Number.isInteger(n) && n >= 0 && n < most);

/** Whether an HTML table's layout, from a document, is one */
export const isHtmlLayout = ({ open, rows, of, gaps, after, close, bare }: HtmlLayout): boolean =>
  typeof open === 'string' && /^[ \t]*<table[\s>]/i.test(open) && typeof close === 'string' && Array.isArray(rows) && rows.every(row => isTexts(row) && row.length > 0)
  && isNumbers(of, rows.length) && of.length > 0 && isTexts(gaps) && isNumbers(after, gaps.length) && after.length === of.length - 1 && (bare === undefined || bare === true);

/** Runs of text in a row that look alike, as one, as Word has them */
function joined(runs: readonly HtmlTableRun[]): HtmlTableRun[] {
  const all: HtmlTableRun[] = [];
  for (const { note, ...run } of runs) {
    delete run.html;
    const last = all[all.length - 1], alike = (one: HtmlTableRun) => JSON.stringify({ ...one, text: undefined });
    if (last?.type === 'text' && run.type === 'text' && !run.linkStart && alike({ ...last, linkStart: undefined }) === alike({ ...run, linkStart: undefined })) last.text += run.text;
    else all.push({ ...run, ...note ? { note: { ...note, offset: 0 } } : {} });
  }
  return all;
}

/** What tables show and where, without how their HTML is written */
const shownBy = (tables: HtmlTableMeta[]): string => JSON.stringify(tables.map(({ start: _start, end: _end, comments: _comments, hasCaption: _caption, rows, ...table }) =>
  ({ ...table, rows: rows.map(row => ({ ...row, cells: row.cells.map(cell => ({ ...cell, runs: joined(cell.runs) })) })) })));
const readsAlike = (a: string, b: string): boolean => a === b || shownBy(extractHtmlTables(a)) === shownBy(extractHtmlTables(b));

/** A table as import writes it, `usual`, laid out as the paper's, or
 *  undefined where that would be another table. `cells` has each of its
 *  cells' paragraphs, and its HTML in the paper and as export wrote it,
 *  where it has a mark of them, and `rows` which of the paper's each row is,
 *  where its mark says, and whether it's a header's. */
export function layOutHtmlTable(usual: string, cells: readonly (readonly { paragraphs: readonly string[]; written?: readonly [string, string] }[])[], layout: HtmlLayout, rows: ReadonlyArray<{ place?: number; isHeader: boolean }>): string | undefined {
  const count = layout.of.length, piecesOf = (template: number) => layout.rows[layout.of[template]];
  // A row added in Word is as the one before it, or after it where that's the
  // header. Rows have no marks where they're all alike.
  const marked = rows.some(({ place }) => place !== undefined);
  const after: number[] = [];
  for (let r = rows.length - 1, next = count - 1; r >= 0; r--) after[r] = next = rows[r].place ?? next;
  const templates: number[] = [];
  rows.forEach(({ place, isHeader }, r) => {
    const fits = (template: number) => piecesOf(template)?.length === cells[r].length + 1 && piecesOf(template).some(piece => /<th[\s>]/i.test(piece)) === isHeader;
    templates.push(!marked ? Math.min(r, count - 1) : place ?? [templates[r - 1] ?? 0, after[r]].find(fits) ?? templates[r - 1] ?? 0);
  });
  // What goes between two rows, and before the first and after the last: each
  // </thead> or the like once, as the row beside it can be gone, but for
  // those of a group that then has no row
  const [apart] = /\n[ \t]*$/.exec(layout.gaps.find(gap => !gap.includes('<')) ?? layout.gaps[0] ?? layout.open) ?? ['\n'];
  let past = 0;
  const gapUpTo = (end: number, usual: string): string => {
    const own = layout.after.slice(past, Math.max(past, end)).map(gap => layout.gaps[gap]), groups = own.filter(gap => gap.includes('<'));
    past += own.length;
    return groups.length > 0 ? groups.join('') : usual || (own[own.length - 1] ?? apart);
  };
  const withoutEmptyGroups = (tags: string) => tags.replace(/<(thead|tbody|tfoot)(?:\s[^<>]*)?>\s*<\/\1>\s*/gi, '').replace(/\n[ \t]*(?=\n)/g, '');
  // The rows of a table whose rows are alike have no marks, so no group either
  const first = marked && rows[0].place ? withoutEmptyGroups(layout.open + gapUpTo(rows[0].place, '\0')).replace('\0', '') : layout.open;
  // With each cell as the paper has it, and as Word does
  let html = first, plain = html;
  // The last line end and the spaces after it, where nothing else is, as
  // reading them off all of it each time would take time in its square
  let indent = /\n[ \t]*$/.exec(first)?.[0] ?? '';
  const add = (own: string, now = own) => {
    html += own;
    plain += now;
    if (own) indent = /\n[ \t]*$/.exec(own)?.[0] ?? (indent && /^[ \t]*$/.test(own) ? indent + own : '');
  };
  // With no blank line, which would end the table
  const addGap = (gap: string) => add(indent ? gap.replace(/^[ \t]*\n/, '') : gap);
  for (const [r, row] of cells.entries()) {
    const pieces = piecesOf(templates[r])?.slice();
    // A cell emptied in Word is on one line, as a blank line would end the table's HTML
    for (let c = 0; pieces?.[c + 1] !== undefined && c < row.length; c++) {
      if (layout.bare && row[c].paragraphs.every(text => !text.trim()) && /\n[ \t]*$/.test(pieces[c]) && /^[ \t]*\n/.test(pieces[c + 1])) [pieces[c], pieces[c + 1]] = [pieces[c].trimEnd(), pieces[c + 1].trimStart()];
    }
    if (!pieces || pieces.length !== row.length + 1) return undefined;
    if (r > 0) addGap(withoutEmptyGroups(gapUpTo(rows[r].place ?? (marked ? templates[r - 1] + 1 : r), '')));
    for (const [c, { paragraphs, written }] of row.entries()) {
      add(pieces[c]);
      const now = paragraphs.length < 2 && layout.bare ? paragraphs[0] ?? '' : (paragraphs.length ? paragraphs : ['']).map(text => '<p>' + text + '</p>').join(indent);
      // Which shows each of its spaces where its style says so
      const spaces = /white-space:\s*(?:pre|break-spaces)/i.test(pieces[c].slice(pieces[c].lastIndexOf('<t'))) ? ' style="white-space: pre-wrap"' : '';
      const inCell = (text: string) => '<table><tr><td' + spaces + '>' + text + '</td></tr></table>';
      add(written && readsAlike(inCell(written[1]), inCell(now)) ? written[0] : now, now);
    }
    add(pieces[row.length]);
  }
  add(marked && past < layout.after.length ? withoutEmptyGroups(gapUpTo(layout.after.length, '\0').replace('\0', '') + layout.close) : layout.close);
  const tables = extractHtmlTables(plain);
  return tables.length === 1 && shownBy(tables) === shownBy(extractHtmlTables(usual)) ? html : undefined;
}
