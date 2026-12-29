// Where a note's reference is, as [^1]. Apart from inline-syntax.ts, which
// reads the parser's modules, so the parser's own can ask it: a bare address
// ends before one (see markdown/link-finder.ts).

const ID_CHAR_RE = /[a-zA-Z0-9_-]/;

/** Past the characters of a note's label, or of a comment's ID, from `from` */
export function idEnd(src: string, from: number, max: number): number {
  let end = from;
  while (end < max && ID_CHAR_RE.test(src.charAt(end))) end++;
  return end;
}

/** A note reference in Markdown or the source text of an HTML cell.
 *  Stop at the first non-label character so a run of [^[^[^ takes linear time. */
export function footnoteRefAt(src: string, start: number, max = src.length): { label: string; end: number } | undefined {
  if (start + 2 >= max || !src.startsWith('[^', start)) return undefined;
  const end = idEnd(src, start + 2, max);
  if (end >= max || end === start + 2 || src[end] !== ']') return undefined;
  return { label: src.slice(start + 2, end), end: end + 1 };
}
