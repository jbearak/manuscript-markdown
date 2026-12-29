// Which of a paragraph's substitutions the paper has in emphasis, as
// **{~~a~>b~~}**. Word has only that both sides are bold, so import writes
// {~~**a**~>**b**~~}, and export notes the others, by which of the
// paragraph's substitutions they are.
import { inlineReading, visitInline } from './inline-reading';

interface Substitution { start: number; oldText: string; newText: string; end: number }

// A change's credit after it, and after its opener, until all the Markdown
// is written
const CREDIT_AT = /\{@[^{}]*\}/y;
const CHANGE_HEADER = /^\{\u0010[^\u0012]*\u0012\}/; // eslint-disable-line no-control-regex

/** The substitutions with text on both sides in `markdown`, in turn, each
 *  with its credit, and where emphasis starts and ends */
function substitutionsIn(markdown: string): { found: Substitution[]; opens: Map<number, string>; closes: Map<number, string> } {
  const found: Substitution[] = [], opens = new Map<number, string>(), closes = new Map<number, string>();
  visitInline(markdown, (token, [start, end]) => {
    const { oldText, newText } = token as typeof token & { oldText?: string; newText?: string };
    if (token.type === 'critic_markup' && oldText && newText && markdown.startsWith('{~~', start)) {
      CREDIT_AT.lastIndex = end;
      found.push({ start, oldText, newText, end: CREDIT_AT.test(markdown) ? CREDIT_AT.lastIndex : end });
    } else if (/^(?:em|strong|s)_open$/.test(token.type) || token.type === 'html_inline' && token.content === '<u>') opens.set(end, token.markup || '<u>');
    else if (/^(?:em|strong|s)_close$/.test(token.type) || token.type === 'html_inline' && token.content === '</u>') closes.set(start, token.markup || '<u>');
  });
  return { found, opens, closes };
}

/** Which substitutions of a paragraph's text, or a table's cells', are in
 *  emphasis, each with that as import writes it, or undefined with none */
export function emphasizedSubstitutions(texts: readonly string[]): Array<[number, string]> | undefined {
  if (!texts.some(text => text.includes('{~~'))) return undefined;
  const all = texts.flatMap(text => {
    if (!text.includes('{~~')) return [];
    const { found, opens, closes } = substitutionsIn(text);
    return found.map(({ start, end }) => opens.get(start) === closes.get(end) ? opens.get(start) : undefined);
  });
  const forms = all.flatMap((form, k): Array<[number, string]> => form ? [[k, form.replaceAll('_', '*')]] : []);
  return forms.length > 0 ? forms : undefined;
}

/** Whether `read`, from a document, is what emphasizedSubstitutions gives */
export const isEmphasizedSubstitutions = (read: unknown): read is Array<[number, string]> => Array.isArray(read)
  && read.every(form => Array.isArray(form) && form.length === 2 && Number.isInteger(form[0]) && ['*', '**', '~~', '<u>'].includes(form[1] as string));

/** Writes the substitutions of a paragraph's or table's text, in turn, in
 *  the emphasis both their sides have where the paper does, and where that
 *  reads the same */
export function substitutionWriter(paper: Array<[number, string]> | undefined): (markdown: string) => string {
  const forms = new Map(paper);
  let count = 0;
  return markdown => {
    if (forms.size === 0 || !markdown.includes('{~~')) return markdown;
    const { found } = substitutionsIn(markdown), first = count;
    count += found.length;
    const own: Array<[start: number, end: number, text: string]> = [];
    for (const [k, { start, oldText, newText, end }] of found.entries()) {
      const form = forms.get(first + k), written = markdown.slice(start, end);
      if (form === undefined || !written.startsWith('{~~' + oldText + '~>' + newText + '~~}')) continue;
      const close = form.replace('<', '</'), header = CHANGE_HEADER.exec(oldText)?.[0] ?? '';
      const inside = (text: string) => {
        const within = text.slice(form.length, -close.length);
        return within && text === form + within + close && !within.includes(form[0] === '<' ? close : form[0]) ? within : undefined;
      };
      const oldInside = inside(oldText.slice(header.length)), newInside = inside(newText);
      if (oldInside === undefined || newInside === undefined) continue;
      own.push([start, end, form + '{~~' + header + oldInside + '~>' + newInside + written.slice(3 + oldText.length + 2 + newText.length) + close]);
    }
    if (own.length === 0) return markdown;
    const withForms = (some: typeof own) => {
      let out = '', from = 0;
      for (const [start, end, text] of some) {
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

/** The most of a paragraph's substitutions each tried apart */
const MOST_TRIED = 50;
