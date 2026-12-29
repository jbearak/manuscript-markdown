// How a paper writes its code in text: how many backticks are around it, a
// space inside each end that isn't its text's, and which of its spaces is
// the end of a line. Word has only the code, so export notes the code the
// paper writes otherwise than import, by which of the paragraph's it is.
import { visitInline } from './inline-reading';

/** The code the paper has in another form, each by its number, with its
 *  backticks, a space where it has one inside them, and where its line ends
 *  are in its text, with -1 and one past it for those spaces */
export type CodeForms = Array<[number, string, ...number[]]>;

interface Code { text: string; markup: string; start: number; end: number }

function codesOf(markdown: string): Code[] {
  const codes: Code[] = [];
  visitInline(markdown, (token, [start, end]) => { if (token.type === 'code_inline') codes.push({ text: token.content, markup: token.markup, start, end }); });
  return codes;
}

/** The code of a paragraph's text, or a table's cells', that isn't in the
 *  form import gives it, `usual`, or undefined with none */
export function codeForms(texts: readonly string[], usual: (code: string) => string): CodeForms | undefined {
  const found: CodeForms = [];
  let count = 0;
  for (const text of texts) {
    if (!text.includes('`')) continue;
    for (const { text: code, markup, start, end } of codesOf(text)) {
      if (text.slice(start, end) !== usual(code)) {
        const inside = text.slice(start + markup.length, end - markup.length);
        const pad = inside.length > code.length ? ' ' : '';
        found.push([count, markup + pad, ...Array.from(inside.matchAll(/\n/g), ({ index }) => index - pad.length)]);
      }
      count++;
    }
  }
  return found.length > 0 ? found : undefined;
}

/** Whether `read`, from a document, is CodeForms */
export const isCodeForms = (read: unknown): read is CodeForms => Array.isArray(read) && read.every(entry => Array.isArray(entry)
  && Number.isInteger(entry[0]) && typeof entry[1] === 'string' && /^`+ ?$/.test(entry[1]) && entry.slice(2).every(at => Number.isInteger(at) && at >= -1));

/** Writes the code of a paragraph's or table's text, in turn, in the paper's
 *  forms, where that holds it */
export function codeWriter(paper: CodeForms | undefined): (markdown: string) => string {
  const papers = new Map((paper ?? []).map(([k, ...form]) => [k, form]));
  let count = 0;
  return markdown => {
    if (papers.size === 0 || !markdown.includes('`')) return markdown;
    let out = '', from = 0;
    for (const { text, start, end } of codesOf(markdown)) {
      const form = papers.get(count++);
      if (!form) continue;
      const [opener, ...lineEnds] = form;
      const ticks = opener.trimEnd(), pad = opener.slice(ticks.length);
      const isEnd = new Set(lineEnds.every(at => (pad + text + pad)[at + pad.length] === ' ') ? lineEnds : []);
      const code = isEnd.size > 0 ? text.replace(/ /g, (space, at: number) => isEnd.has(at) ? '\v' : space) : text;
      const spaced = code.startsWith(' ') && code.endsWith(' ') && !!code.trim();
      // Code its backticks don't hold, or that reads without a space of its own
      if (new RegExp('(?<!`)' + ticks + '(?!`)').test(pad + code + pad) || !pad && (spaced || /^`|`$/.test(code)) || pad && !code.trim()) continue;
      out += markdown.slice(from, start) + ticks + (isEnd.has(-1) ? '\v' : pad) + code + (pad && isEnd.has(text.length) ? '\v' : pad) + ticks;
      from = end;
    }
    return out + markdown.slice(from);
  };
}
