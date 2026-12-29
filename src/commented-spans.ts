// Which of a paragraph's links the paper has a comment or a highlight on part
// of, as [a {==b==}{>>c<<}](u), and which of its highlights a comment, as
// ==a {#1}b{/1}{#1>>c<<}==. Import writes the comment around that part of the
// link, which splits it in two, [a ](u){==[b](u)==}{>>c<<}, and export notes
// the links that are one, by which of the paragraph's they are, counting those
// to one place with no text between them once, and the highlights so too.
import { inlineReading, visitInline } from './inline-reading';

/** Each link or highlight that's one, by its number, with how many marks it
 *  has before its text, and after it */
export type CommentedSpans = Array<[span: number, before: number, after: number]>;

/** A link, `to` its address, or a highlight, in a color */
interface Span { to: string; opener: [number, number]; closer: [number, number] }
type SpanKind = 'link' | 'highlight';

/** The links in `markdown`, or its highlights, each with those to the same
 *  place, or of its color, right after it, and where each mark ends, by where
 *  it starts, and starts, by where it ends: one end of a comment's anchor or
 *  range, or a comment's text */
function spansIn(markdown: string, kind: SpanKind): { groups: Span[][]; ends: Map<number, number>; starts: Map<number, number> } {
  const spans: Span[] = [], ends = new Map<number, number>(), starts = new Map<number, number>();
  const mark = (start: number, end: number) => {
    ends.set(start, end);
    starts.set(end, start);
  };
  visitInline(markdown, (token, at) => {
    if (token.type === kind + '_open') spans.push({ to: kind === 'link' ? String(token.attrGet('href') ?? '') : ((token as typeof token & { color?: string }).color ?? '') + '==', opener: at, closer: at });
    else if (token.type === kind + '_close' && spans.length > 0) spans[spans.length - 1].closer = at;
    else if (token.type.startsWith('comment_')) mark(...at);
    else if (markdown.startsWith('{>>', at[0]) && token.type === 'critic_markup') mark(...at);
    else if (markdown.startsWith('{==', at[0]) && token.type === 'critic_markup') {
      mark(at[0], at[0] + 3);
      mark(at[1] - 3, at[1]);
    }
  }, true);
  const groups: Span[][] = [];
  for (const span of spans) {
    // Not a link that's its own text, as <https://a.b>, nor one that goes
    // nowhere, which import has as text
    if (kind === 'link' && markdown[span.closer[0]] !== ']' || !span.to) continue;
    const group = groups[groups.length - 1], last = group?.[group.length - 1];
    let at = last?.closer[1] ?? -1;
    while (at < span.opener[0] && ends.has(at)) at = ends.get(at)!;
    // One the paper has another title for, or none, is another link
    if (last?.to === span.to && at === span.opener[0] && markdown.slice(...last.closer) === markdown.slice(...span.closer)) group.push(span);
    else groups.push([span]);
  }
  return { groups, ends, starts };
}

const MAY_HOLD: Record<SpanKind, string> = { link: ']', highlight: '==' };

/** Which links, or highlights, of a paragraph's text, or a table's cells',
 *  have marks between their text, or undefined with none */
export function commentedSpans(texts: readonly string[], kind: SpanKind): CommentedSpans | undefined {
  if (!texts.some(text => /\{(?:==|#|>>)/.test(text))) return undefined;
  const forms: CommentedSpans = [];
  let count = 0;
  for (const text of texts) {
    if (!text.includes(MAY_HOLD[kind])) continue;
    const { groups, ends } = spansIn(text, kind);
    for (const [{ opener, closer }, ...others] of groups) {
      const number = count++;
      if (others.length > 0) continue;
      // The marks before its text, between it and after it
      let before = 0, between = 0, after = 0, hasText = false;
      for (let at = opener[1]; at < closer[0];) {
        const end = ends.get(at);
        if (end !== undefined) {
          if (hasText) after++;
          else before++;
          at = end;
          continue;
        }
        between += after;
        after = 0;
        hasText = true;
        at++;
      }
      if (between > 0) forms.push([number, before, after]);
    }
  }
  return forms.length > 0 ? forms : undefined;
}

/** Whether `read`, from a document, is CommentedSpans */
export const isCommentedSpans = (read: unknown): read is CommentedSpans => Array.isArray(read)
  && read.every(form => Array.isArray(form) && form.length === 3 && form.every(Number.isInteger));

/** Writes the links, or the highlights, of a paragraph's or table's text, in
 *  turn, as one where the paper does, and where that reads the same */
export function spanWriter(paper: CommentedSpans | undefined, kind: SpanKind): (markdown: string) => string {
  const forms = new Map(paper?.map(([span, before, after]) => [span, [before, after]]));
  let count = 0;
  return markdown => {
    if (forms.size === 0 || !markdown.includes(MAY_HOLD[kind])) return markdown;
    const own: Array<Array<[start: number, end: number, text: string]>> = [];
    const { groups, ends, starts } = spansIn(markdown, kind);
    for (const group of groups) {
      const form = forms.get(count++), first = group[0], last = group[group.length - 1];
      if (!form || group.length < 2) continue;
      let start = first.opener[0], end = last.closer[1];
      for (let k = 0; k < form[0] && starts.has(start); k++) start = starts.get(start)!;
      for (let k = 0; k < form[1] && ends.has(end); k++) end = ends.get(end)!;
      own.push([[start, start, markdown.slice(...first.opener)], ...group.flatMap(({ opener, closer }): Array<[number, number, string]> => [[...opener, ''], [...closer, '']]), [end, end, markdown.slice(...first.closer)]]);
    }
    if (own.length === 0) return markdown;
    const withForms = (some: typeof own) => {
      let out = '', from = 0;
      for (const [start, end, text] of some.flat()) {
        out += markdown.slice(from, start) + text;
        from = end;
      }
      return out + markdown.slice(from);
    };
    const { read } = inlineReading(markdown), all = withForms(own);
    if (inlineReading(all).read === read) return all;
    let kept: typeof own = [];
    for (const one of own.slice(0, MOST_TRIED)) if (inlineReading(withForms([...kept, one])).read === read) kept = [...kept, one];
    return withForms(kept);
  };
}

/** The most of a paragraph's links or highlights each tried apart */
const MOST_TRIED = 50;
