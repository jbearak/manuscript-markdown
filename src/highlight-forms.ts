// Which of a paragraph's highlights with no comment the paper writes in
// braces, as {==a==}, or with the color it has without one, as
// ==a=={yellow}, and not as ==a==. Word holds these alike, so import writes
// the last, and export notes the others, by which of the paragraph's
// highlights they are.
import { inlineReading, visitInline } from './inline-reading';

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

/** Which highlights of a paragraph's text, or a table's cells', are in
 *  braces, and, counted from -1 down, which name the color, or undefined
 *  with none */
export function bracedHighlights(texts: readonly string[]): number[] | undefined {
  if (!texts.some(text => text.includes('{==') || text.includes(YELLOW))) return undefined;
  const found = texts.flatMap(text => text.includes('==') ? highlightsIn(text).map(({ braced, closer }) => ({ braced, named: text.slice(...closer) === YELLOW })) : [])
    .flatMap(({ braced, named }, k) => braced ? [k] : named ? [-1 - k] : []);
  return found.length > 0 ? found : undefined;
}

/** Whether `read`, from a document, is which highlights are in braces */
export const isBracedHighlights = (read: unknown): read is number[] => Array.isArray(read) && read.every(k => Number.isInteger(k));

const YELLOW = '=={yellow}';

/** Writes the highlights of a paragraph's or table's text, in turn, in
 *  braces, or with the color, where the paper does, and where that reads the
 *  same */
export function highlightWriter(paper: number[] | undefined): (markdown: string) => string {
  const forms = new Set(paper);
  let count = 0;
  return markdown => {
    if (forms.size === 0 || !markdown.includes('==')) return markdown;
    const readingOf = (text: string) => inlineReading(text).read.replaceAll('markyellow', 'mark');
    const highlights = highlightsIn(markdown), first = count;
    count += highlights.length;
    const own = highlights.map((highlight, k) => ({ ...highlight, named: forms.has(-1 - first - k), inBraces: forms.has(first + k) }))
      .filter(({ closer, braced, named, inBraces }) => !braced && (inBraces || named) && ['==', YELLOW].includes(markdown.slice(...closer)));
    if (own.length === 0) return markdown;
    const withForms = (some: typeof own) => {
      let out = '', from = 0;
      for (const [start, end, text] of some.flatMap(({ opener, closer, inBraces }): Array<[number, number, string]> => [[...opener, inBraces ? '{==' : '=='], [...closer, inBraces ? '==}' : YELLOW]]).sort((a, b) => a[0] - b[0])) {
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
