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

export function revisionHeader(revision?: RevisionMetadata): string {
  if (!revision?.author && !revision?.date) return '';
  const fields = [];
  if (revision.author) fields.push('by=' + field(revision.author));
  if (revision.date) fields.push('at=' + field(revision.date));
  return '{' + fields.join(';') + '}';
}

const HEADER = /\{(?:by=([^{};\r\n]+)(?:;at=([^{};\r\n]+))?|at=([^{};\r\n]+))\}/y;

export function revisionHeaderAt(src: string, start: number): { end: number; metadata: RevisionMetadata } | undefined {
  if (src[start] !== '{') return;
  HEADER.lastIndex = start;
  const match = HEADER.exec(src);
  if (!match) return;
  try {
    const author = decodeURIComponent(match[1] ?? '');
    const date = decodeURIComponent(match[2] ?? match[3] ?? '');
    return { end: HEADER.lastIndex, metadata: { author, date } };
  } catch {
    // An incomplete percent escape while editing is ordinary content.
    return;
  }
}
