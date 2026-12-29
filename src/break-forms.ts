// How a paper writes the line breaks in a table's cells: <br>, as import
// does, or <br/> or <br />.
import { visitInline } from './inline-reading';

export const BREAK = /^<br\s*\/?>$/i;

/** Whether `read`, from a document, is the tags of line breaks */
export const isBreaks = (read: unknown): read is string[] => Array.isArray(read) && read.length > 0 && read.every(tag => typeof tag === 'string' && BREAK.test(tag));

function breaksOf(markdown: string): Array<[number, number]> {
  const breaks: Array<[number, number]> = [];
  if (/<br/i.test(markdown)) visitInline(markdown, (token, at) => { if (token.type === 'html_inline' && BREAK.test(token.content)) breaks.push(at); });
  return breaks;
}

/** Each line break in a table's cells, where one isn't <br> */
export function breaksAsWritten(texts: readonly string[]): string[] | undefined {
  const breaks = texts.flatMap(text => breaksOf(text).map(([start, end]) => text.slice(start, end)));
  return breaks.some(tag => tag !== '<br>') ? breaks : undefined;
}

/** Writes the line breaks of a table's cells, in turn, as the paper does,
 *  and one past those it has as its last */
export function breakWriter(paper: string[] | undefined): (markdown: string) => string {
  let count = 0;
  return markdown => {
    if (!paper) return markdown;
    let out = '', from = 0;
    for (const [start, end] of breaksOf(markdown)) {
      out += markdown.slice(from, start) + (paper[count++] ?? paper[paper.length - 1]);
      from = end;
    }
    return out + markdown.slice(from);
  };
}
