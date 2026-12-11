import { embedOptionStart, parseEmbedDirective } from './embed-preprocess';
import { computeCodeRegions, overlapsCodeRegion } from './code-regions';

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

/**
 * Scan document text and return the location of each embed-directive file path.
 * Skips directives inside fenced code blocks / inline code spans.
 */
export function findEmbedPathRanges(text: string): EmbedPathRange[] {
  const results: EmbedPathRange[] = [];
  const codeRegions = computeCodeRegions(text);
  const lines = text.split('\n');

  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineEnd = offset + line.length;

    if (!overlapsCodeRegion(offset, lineEnd, codeRegions)) {
      const trimmed = line.trim();
      const directive = parseEmbedDirective(trimmed);
      if (directive) {
        const span = embedPathSpan(line);
        if (span) {
          const pathText = span.text;
          if (pathText) {
            const startCol = span.start;
            const endCol = startCol + pathText.length;
            results.push({
              path: directive.path,
              sheet: directive.sheet,
              line: i,
              startCol,
              endCol,
            });
          }
        }
      }
    }

    offset = lineEnd + 1; // +1 for newline
  }

  return results;
}

interface SourceToken {
  value: string;
  start: number;
  end: number;
  /** Source ranges for quoted portions, excluding their quote characters. */
  quotedParts: Array<{ start: number; end: number }>;
}

/**
 * Tokenize a directive body while retaining source locations. This mirrors the
 * embed parser's space-delimited, quote-aware grammar, but rejects an
 * unterminated quoted value so malformed directives do not become links.
 */
function tokenizeWithRanges(body: string, bodyStart: number): SourceToken[] | null {
  const tokens: SourceToken[] = [];
  let i = 0;

  while (i < body.length) {
    while (i < body.length && body[i] === ' ') i++;
    if (i >= body.length) break;

    const start = i;
    let value = '';
    const quotedParts: Array<{ start: number; end: number }> = [];

    while (i < body.length && body[i] !== ' ') {
      if (body[i] === '"' || body[i] === "'") {
        const quote = body[i];
        i++;
        const quotedStart = i;
        while (i < body.length && body[i] !== quote) {
          value += body[i];
          i++;
        }
        if (i >= body.length) return null;
        quotedParts.push({
          start: bodyStart + quotedStart,
          end: bodyStart + i,
        });
        i++;
      } else {
        value += body[i];
        i++;
      }
    }

    if (value) {
      tokens.push({ value, start: bodyStart + start, end: bodyStart + i, quotedParts });
    }
  }

  return tokens;
}

/**
 * Scan document text and return source ranges for worksheet names in embed
 * directives. Only the value text is ranged, so quotes remain ordinary text.
 */
export function findEmbedSheetRanges(text: string): EmbedSheetRange[] {
  const results: EmbedSheetRange[] = [];
  const codeRegions = computeCodeRegions(text);
  const lines = text.split('\n');

  let offset = 0;
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
    const line = lines[lineNumber];
    const lineEnd = offset + line.length;

    if (!overlapsCodeRegion(offset, lineEnd, codeRegions)) {
      const directive = parseEmbedDirective(line.trim());
      const prefix = /<!--\s*embed:\s*/.exec(line);
      const close = line.lastIndexOf('-->');

      if (directive?.path && /\.xlsx$/i.test(directive.path) && prefix?.index !== undefined && close >= 0) {
        const bodyStart = prefix.index + prefix[0].length;
        const bodyEnd = close;
        const body = line.slice(bodyStart, bodyEnd).trimEnd();
        const tokens = tokenizeWithRanges(body, bodyStart);

        // tokens[0] is the workbook path; remaining tokens are parameters.
        for (const token of tokens?.slice(1) ?? []) {
          const equalIndex = token.value.indexOf('=');
          if (equalIndex <= 0 || token.value.slice(0, equalIndex).toLowerCase() !== 'sheet') {
            continue;
          }

          const sheetName = token.value.slice(equalIndex + 1);
          // Numeric selectors are 1-based worksheet indexes in embed syntax,
          // while Table Viewer's public command resolves exact sheet names.
          if (!sheetName || /^\d+$/.test(sheetName)) continue;

          const source = line.slice(token.start, token.end);
          const sourceEqualIndex = source.indexOf('=');
          if (sourceEqualIndex < 0) continue;

          const valueStart = token.start + sourceEqualIndex + 1;
          const quotedValue = token.quotedParts.find((part) => part.start === valueStart + 1);
          // Quotes are supported only when they wrap the whole value, matching
          // the documented sheet="Sheet Name" form. Reject ambiguous partial
          // quoting instead of producing a misleading source range.
          if (
            token.quotedParts.length > 0 &&
            (!quotedValue || token.quotedParts.length !== 1 || quotedValue.end !== token.end - 1)
          ) {
            continue;
          }
          const startCol = quotedValue?.start ?? valueStart;
          const endCol = quotedValue?.end ?? token.end;
          if (startCol >= endCol) continue;

          results.push({
            path: directive.path,
            sheetName,
            line: lineNumber,
            startCol,
            endCol,
          });
        }
      }
    }

    offset = lineEnd + 1;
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
