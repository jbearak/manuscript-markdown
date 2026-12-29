// Which of a paragraph's highlights with no comment the paper writes in
// braces, as {==a==}, or with the color it has without one, as
// ==a=={yellow}, or a color Word has none of, as ==a=={orange}, and not as
// ==a==. Word holds these alike, so import writes the last, and export notes
// the others, by which of the paragraph's highlights they are.
import { VALID_COLOR_IDS } from './highlight-colors';
import { inlineReading, visitInline } from './inline-reading';

/** A highlight in braces, by its number, one that names the color, counted
 *  from -1 down, or one that names another, with the name */
export type HighlightForm = number | [number, string];

interface Highlight { opener: [number, number]; closer: [number, number]; braced: boolean }

/** The highlights in `markdown` with no comment on them, in turn */
function highlightsIn(markdown: string): Highlight[] {
  const found: Highlight[] = [], open: Highlight[] = [];
  visitInline(markdown, (token, [start, end]) => {
    if (token.type === 'highlight_close') {
      const highlight = open.pop();
      if (highlight) highlight.closer = [start, end];
    } else if (token.type === 'highlight_open') {
      const highlight: Highlight = { opener: [start, end], closer: [end, end], braced: false };
      open.push(highlight);
      found.push(highlight);
    } else if (token.type === 'critic_markup' && markdown.startsWith('{==', start) && !markdown.startsWith('{>>', end)) found.push({ opener: [start, start + 3], closer: [end - 3, end], braced: true });
  });
  return found;
}

/** How a paragraph's text, or a table's cells', writes the highlights it
 *  writes otherwise than import, or undefined with none */
export function bracedHighlights(texts: readonly string[]): HighlightForm[] | undefined {
  if (!texts.some(text => text.includes('{==') || text.includes('=={'))) return undefined;
  const found = texts.flatMap(text => text.includes('==') ? highlightsIn(text).map(({ braced, closer }) => ({ braced, named: text.slice(closer[0] + 3, closer[1] - 1) })) : [])
    .flatMap(({ braced, named }, k): HighlightForm[] => braced ? [k] : named === 'yellow' ? [-1 - k] : named && !VALID_COLOR_IDS.includes(named) ? [[k, named]] : []);
  return found.length > 0 ? found : undefined;
}

/** Whether `read`, from a document, is what bracedHighlights gives */
export const isBracedHighlights = (read: unknown): read is HighlightForm[] => Array.isArray(read)
  && read.every(form => Number.isInteger(Array.isArray(form) ? form[0] : form) && (!Array.isArray(form) || form.length === 2 && typeof form[1] === 'string' && /^[a-z0-9-]+$/i.test(form[1])));

const YELLOW = '=={yellow}';

/** Writes the highlights of a paragraph's or table's text, in turn, in
 *  braces, or with the color, where the paper does, and where that reads the
 *  same */
export function highlightWriter(paper: HighlightForm[] | undefined): (markdown: string) => string {
  const forms = new Map(paper?.map(form => Array.isArray(form) ? form : [form, '']));
  let count = 0;
  return markdown => {
    if (forms.size === 0 || !markdown.includes('==')) return markdown;
    const readingOf = (text: string) => inlineReading(text).read;
    const highlights = highlightsIn(markdown), first = count;
    count += highlights.length;
    const own = highlights.map((highlight, k) => ({ ...highlight, form: forms.has(-1 - first - k) ? 'yellow' : forms.get(first + k) }))
      .filter(({ closer, braced, form }) => !braced && form !== undefined && ['==', YELLOW].includes(markdown.slice(...closer)));
    if (own.length === 0) return markdown;
    const withForms = (some: typeof own) => {
      let out = '', from = 0;
      for (const [start, end, text] of some.flatMap(({ opener, closer, form }): Array<[number, number, string]> => [[...opener, form ? '==' : '{=='], [...closer, form ? '=={' + form + '}' : '==}']]).sort((a, b) => a[0] - b[0])) {
        out += markdown.slice(from, start) + text;
        from = end;
      }
      return out + markdown.slice(from);
    };
    const read = readingOf(markdown), all = withForms(own);
    if (readingOf(all) === read) return all;
    let kept: typeof own = [];
    for (const highlight of own.slice(0, MOST_TRIED)) if (readingOf(withForms([...kept, highlight])) === read) kept = [...kept, highlight];
    return withForms(kept);
  };
}

/** The most of a paragraph's highlights each tried apart */
const MOST_TRIED = 50;
