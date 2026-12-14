import { embedOptionStart, embedReader, parseEmbedDirective, type EmbedDirective } from './embed-preprocess';
import { maskFrontmatter } from './frontmatter';
import { extractFootnoteDefinitions } from './md-to-docx-parse';
import { normalizeNewlines } from './newlines';

// ---------------------------------------------------------------------------
// Pure helper — testable without VS Code
// ---------------------------------------------------------------------------

export interface EmbedPathRange {
  /** The unquoted file path */
  path: string;
  /** The directive's effective last-value-wins worksheet selector, when present. */
  sheet?: string;
  /** 0-based line number */
  line: number;
  /** Start column (inclusive) of the path text within the line */
  startCol: number;
  /** End column (exclusive) of the path text within the line */
  endCol: number;
}

export interface EmbedSheetRange {
  /** The workbook path from the embed directive */
  path: string;
  /** The decoded worksheet name */
  sheetName: string;
  /** 0-based line number */
  line: number;
  /** Start column (inclusive) of the worksheet name, excluding quotes */
  startCol: number;
  /** End column (exclusive) of the worksheet name, excluding quotes */
  endCol: number;
}

const PATH_OPEN_RE = /<!--\s*embed:\s*/;

/** Whether `\s+[\w-]+=` or `\s*-->` matches at `at` */
function endsPathAt(text: string, at: number): boolean {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text.startsWith('-->', i)) return true;
  if (i === at) return false;
  let k = i;
  while (k < text.length && /[\w-]/.test(text[k])) k++;
  return k > i && text[k] === '=';
}

/** Where `-->` first ends a path in `text` at or after `from`: the start of
 *  the whitespace before it, but not before `from`, or -1 */
function closeStart(text: string, from: number): number {
  const close = text.indexOf('-->', from);
  if (close < 0) return -1;
  let i = close;
  while (i > from && /\s/.test(text[i - 1])) i--;
  return i;
}

/**
 * The path text of an embed directive line, before any key=value options,
 * and its column: a quoted path's text within its quotes, as
 * `<!--\s*embed:\s*(?:"([^"]+)"|'([^']+)'|(.+?))(?=\s+[\w-]+=|\s*-->)`
 * reads it, but in one pass, where that regex retries the lookahead at each
 * character of a long whitespace run or key
 */
function embedPathSpan(line: string): { text: string; start: number } | null {
  const open = PATH_OPEN_RE.exec(line);
  if (!open) return null;
  const bodyStart = open.index + open[0].length;
  const quote = line[bodyStart];
  if (quote === '"' || quote === "'") {
    const end = line.indexOf(quote, bodyStart + 1);
    if (end > bodyStart + 1 && endsPathAt(line, end + 1)) {
      return { text: line.slice(bodyStart + 1, end), start: bodyStart + 1 };
    }
  }
  // The first end past one character of path
  const option = embedOptionStart(line, bodyStart + 1), close = closeStart(line, bodyStart + 1);
  if (option < 0 && close < 0) return null;
  const end = option < 0 ? close : close < 0 ? option : Math.min(option, close);
  // Nor past a line terminator, which the regex's . doesn't match
  const terminator = line.slice(bodyStart, end).search(/[\r\u2028\u2029]/);
  if (terminator >= 0) return null;
  return { text: line.slice(bodyStart, end), start: bodyStart };
}

interface DocumentEmbed {
  directive: EmbedDirective;
  line: number;
  startCol: number;
  source: string;
}

/** For links and diagnostics, read the body and each note separately as
 * export does. Restore the label or indent removed from a note's line
 * when locating the directive in the editor. */
export function documentEmbeds(text: string): DocumentEmbed[] {
  if (!text.includes('embed:')) return [];
  const markdown = maskFrontmatter(normalizeNewlines(text));
  const written = markdown.split('\n');
  const { cleaned, lines, definitions, starts } = extractFootnoteDefinitions(markdown);
  const embeds: DocumentEmbed[] = [];
  const scan = (part: string, original: (index: number) => number) => {
    if (!part.includes('embed:')) return;
    const rows = part.split('\n');
    const read = embedReader(rows);
    rows.forEach((source, index) => {
      const directive = read(index);
      if (!directive) return;
      const line = original(index);
      embeds.push({ directive, line, source, startCol: written[line].length - source.length });
    });
  };
  scan(cleaned, i => lines[i]);
  for (const [label, body] of definitions) scan(body, i => starts.get(label)! + i);
  return embeds.sort((a, b) => a.line - b.line);
}

export function findEmbedPathRanges(text: string): EmbedPathRange[] {
  const results: EmbedPathRange[] = [];
  for (const { directive, line, source, startCol } of documentEmbeds(text)) {
    const span = embedPathSpan(source);
    if (!span?.text) continue;
    const start = startCol + span.start;
    results.push({ path: directive.path, sheet: directive.sheet, line, startCol: start, endCol: start + span.text.length });
  }
  return results;
}

/** The worksheet names without quotes, each at its own occurrence. */
export function findEmbedSheetRanges(text: string): EmbedSheetRange[] {
  const results: EmbedSheetRange[] = [];
  for (const { directive, line, source, startCol } of documentEmbeds(text)) {
    if (!/\.xlsx$/i.test(directive.path)) continue;
    const sheets: Array<Pick<EmbedSheetRange, 'sheetName' | 'startCol' | 'endCol'>> = [];
    parseEmbedDirective(source, sheets);
    for (const sheet of sheets) results.push({
      path: directive.path, line, sheetName: sheet.sheetName,
      startCol: startCol + sheet.startCol, endCol: startCol + sheet.endCol,
    });
  }
  return results;
}

/** Apply the extension-availability policy used by the document-link provider. */
export function findAvailableEmbedSheetRanges(
  text: string,
  tableViewerAvailable: boolean,
): EmbedSheetRange[] {
  return tableViewerAvailable ? findEmbedSheetRanges(text) : [];
}

/** Build a command URI whose payload is exactly one open-at-sheet argument. */
export function buildOpenWorksheetCommandUri(uri: string, sheetName: string): string {
  const args = [{ uri, sheetName }];
  return 'command:tableViewer.openWorkbookAtSheet?' + encodeURIComponent(JSON.stringify(args));
}

/** Build the filepath link target, using the directive's effective worksheet when possible. */
export function buildEmbedPathTargetUri(
  workbookUri: string,
  embedPath: string,
  effectiveSheet: string | undefined,
  tableViewerAvailable: boolean,
): string {
  return tableViewerAvailable && effectiveSheet && /\.xlsx$/i.test(embedPath)
    ? buildOpenWorksheetCommandUri(workbookUri, effectiveSheet)
    : workbookUri;
}
