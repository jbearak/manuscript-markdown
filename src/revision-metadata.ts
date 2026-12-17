// A header belongs to the span itself, just inside its opening delimiter.
// Moving the span or editing either side of a substitution keeps its credit.
// Leave ordinary names and Word's dateTime spelling readable. Quote Markdown
// punctuation, table pipes, field separators and anything that could end the
// span (including a name ending in -- before the header's closing brace).
export interface RevisionMetadata {
  author?: string;
  date?: string;
}

function field(value: string): string {
  return value.replace(/[^\p{L}\p{M}\p{N} .,:+-]|[+-](?=[+-]?$)/gu, c =>
    encodeURIComponent(c).replace(/[!'()*~_-]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase()));
}

// Validate the calendar date without parsing the timestamp into a JS Date,
// which would lose sub-millisecond digits and the original offset.
function validTimestamp(value: string): boolean {
  const match = /^(\d{4})-(0[1-9]|1[012])-(0[1-9]|[12]\d|3[01])T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?|24:00:00(?:\.0+)?)(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return year > 0 && Number(match[3]) <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(match[2]) - 1];
}

export function revisionHeader(revision?: RevisionMetadata): string {
  if (!revision?.author && !revision?.date) return '';
  const fields = [];
  if (revision.author) fields.push('by=' + field(revision.author));
  if (revision.date && validTimestamp(revision.date)) fields.push('at=' + revision.date);
  return fields.length ? '{' + fields.join(';') + '}' : '';
}

const HEADER = /\{(?:by=([^{};\r\n]+)(?:;at=([^{};\r\n]+))?|at=([^{};\r\n]+))\}/y;

export function revisionHeaderAt(src: string, start: number): { end: number; metadata: RevisionMetadata } | undefined {
  if (src[start] !== '{') return;
  HEADER.lastIndex = start;
  const match = HEADER.exec(src);
  if (!match) return;
  try {
    const author = decodeURIComponent(match[1] ?? '');
    const date = match[2] ?? match[3] ?? '';
    if (date && !validTimestamp(date)) return;
    return { end: HEADER.lastIndex, metadata: { author, date } };
  } catch {
    // An incomplete percent escape while editing is ordinary content.
    return;
  }
}

// A title takes no Markdown escapes. Only immediately before a literal
// header do we write one extra backslash and take it back on export.
export function titleHasLiteralHeader(text: string): boolean {
  let start = 0;
  while (text[start] === '\\') start++;
  return revisionHeaderAt(text, start) !== undefined;
}
