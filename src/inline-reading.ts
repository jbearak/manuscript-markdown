// What export reads a paragraph's Markdown as, to compare two ways to write
// it. It holds what the paper says, not how it's written: \* reads as * does
// where that starts no emphasis, and {++a++}{++b++} as {++ab++}.
import { VALID_COLOR_IDS } from './highlight-colors';
import type { Token } from './markdown';
import { citationTextParser, HTML_FORMAT_OPENER_RE, HTML_FORMAT_TAG_RE } from './md-to-docx-parse';
import { PAGE_BREAK } from './inline-syntax';
import { placeRevisionHeaders } from './revision-metadata';

// What of a token isn't what the paper says: where it is, and how what it
// says is written
const NOT_READ = new Set(['level', 'map', 'meta', 'info', 'block', 'hidden', 'references', 'inLinkText', 'oldText', 'newText', 'children', 'at']);

// The tags of each emphasis
const FORMATS: Record<string, string> = { b: 'strong', i: 'em', del: 's', strike: 's' };

// The labels of the links' definitions a paper has, while it's read or
// written, each with an address that's only its own
let references: Record<string, { href: string; title: string }> = {};
let hasReferences = false;
const REFERENCES = new WeakMap<Iterable<string>, typeof references>();
// And those of its notes, where they're known: [^1] for another is text
let notes: ReadonlySet<string> | undefined;

/** Reads the inline Markdown after as of a paper with definitions of links
 *  by `labels`, which [label] is a link to, and of notes by `noteLabels` */
export function readWithDefinitions(labels: Iterable<string>, noteLabels?: ReadonlySet<string>): void {
  notes = noteLabels;
  // Each note is read with the paper's, which can be many
  const known = REFERENCES.get(labels);
  references = known ?? Object.fromEntries(Array.from(labels, label => [label, { href: '#' + label, title: '' }]));
  if (!known) REFERENCES.set(labels, references);
  hasReferences = !labels[Symbol.iterator]().next().done;
}

/** `tokens` with each highlight in braces that has no comment on it, as
 *  {==a==}, as one without, ==a==, which says the same */
const withPlainHighlights = (tokens: Token[]): Token[] => tokens.flatMap((token, k) => {
  if (!isHighlight(token) || (tokens[k + 1] as { criticType?: string } | undefined)?.criticType === 'critic_comment') return token;
  const [open, close] = (citationTextParser().parseInline('==a==', {})[0].children ?? []).filter(part => part.type.startsWith('highlight'));
  return [open, ...withPlainHighlights(citationTextParser().parseInline(token.content, { references })[0].children ?? []), close];
});
const isHighlight = (token: Token): boolean => (token as { criticType?: string }).criticType === 'critic_highlight';

/** Whether a place in `markdown` is in the text of a change, a highlight or
 *  a comment in braces, asked in turn from its start */
export function criticSpansIn(markdown: string): (at: number) => boolean {
  const spans: Array<[number, number]> = [];
  let open: { mark: string; at: number } | undefined;
  for (const { 0: mark, index } of markdown.matchAll(/\{(?:\+\+|--|~~|==|>>)|(?:\+\+|--|~~|==|<<)\}/g)) {
    if (mark[0] === '{') open ??= { mark: mark.slice(1).replace('>>', '<<'), at: index };
    else if (open?.mark === mark.slice(0, 2)) {
      spans.push([open.at, index]);
      open = undefined;
    }
  }
  let k = 0;
  return at => {
    while (k < spans.length && spans[k][1] < at) k++;
    return k < spans.length && spans[k][0] < at;
  };
}

/** Says of each HTML tag of some text, in turn, whether it formats what's in
 *  it, or is text, as one with attributes, whose closing one is text too, as
 *  one that closes none is */
export function formatTags(): (html: string) => boolean {
  // By tag, whether each one open formats
  const tags: Record<string, boolean[]> = {};
  return html => {
    const applies = HTML_FORMAT_TAG_RE.test(html), opener = HTML_FORMAT_OPENER_RE.exec(html)?.[1].toLowerCase();
    if (opener) (tags[opener] ??= []).push(applies);
    return applies && (!!opener || tags[HTML_FORMAT_TAG_RE.exec(html)![2].toLowerCase()]?.pop() === true);
  };
}

type Reading = { type: string; content: unknown; [field: string]: unknown };

/** A highlight's color, or none where it's as one without, as with a color there is none of */
const shownColor = (color: string | undefined): string => color !== undefined && color !== 'yellow' && VALID_COLOR_IDS.includes(color) ? color : '';

const isComment = (reading: Reading): boolean => reading.type.startsWith('comment_');

/** What export reads inline Markdown as, as text to compare with another's,
 *  and whether some of its text is code or math, delimiters and all */
export function inlineReading(markdown: string): { read: string; isVerbatim: (text: string) => boolean } {
  const verbatim = new Set<string>();
  const inlineOf = (text: string, outside: string[] = [], linked?: string): Reading[] => describe(citationTextParser().parseInline(text, { references })[0].children ?? [], outside, linked);
  const describe = (tokens: Token[], outside: string[] = [], linked?: string): Reading[] => {
    const read: Reading[] = [];
    // The emphasis, highlights and links around a token, whatever they're
    // written with, and in whichever order
    const around: string[] = [...outside];
    const leave = (format: string) => {
      const k = around.lastIndexOf(format);
      if (k !== -1) around.splice(k, 1);
    };
    const isTag = formatTags();
    let link = linked;
    const push = (next: Reading) => {
      // What's around a change, or a comment on a highlight, is around its text
      next.around = /^critic_/.test(String(next.criticType)) || next.type.startsWith('comment_') ? '' : [...new Set(around)].sort().join() + (link === undefined ? '' : ' ' + link);
      const last = read[read.length - 1];
      const alike = last && last.type === next.type && last.criticType === next.criticType && last.author === next.author && last.date === next.date && last.around === next.around;
      if (alike && next.type === 'text') last.content = String(last.content) + String(next.content);
      // A comment in a change is as one beside it
      else if ((next.criticType === 'critic_add' || next.criticType === 'critic_del') && (next.content as Reading[]).some(isComment)) {
        let text: Reading[] = [];
        const pushText = () => {
          if (text.length > 0) push({ ...next, content: text });
          text = [];
        };
        for (const part of next.content as Reading[]) {
          if (!isComment(part)) text.push(part);
          else {
            pushText();
            push(part);
          }
        }
        pushText();
      }
      // A change goes on in one right after it
      else if (alike && (next.criticType === 'critic_add' || next.criticType === 'critic_del')) last.content = joined(last.content as Reading[], next.content as Reading[]);
      else read.push(next);
    };
    for (const token of withPlainHighlights(tokens)) {
      const { type, content } = token;
      const format = /^(em|strong|s)_(open|close)$/.exec(type), tag = type === 'html_inline' && isTag(content) ? HTML_FORMAT_TAG_RE.exec(content) : null;
      if (format || tag) {
        const name = format ? format[1] : FORMATS[tag![2].toLowerCase()] ?? tag![2].toLowerCase();
        if (format ? format[2] === 'open' : !tag![1]) around.push(name);
        else leave(name);
        continue;
      }
      if (type === 'link_open' || type === 'link_close') {
        link = type === 'link_open' ? JSON.stringify(token.attrs) : linked;
        continue;
      }
      if (type === 'highlight_open' || type === 'highlight_close') {
        if (type === 'highlight_open') around.push('mark' + shownColor((token as Token & { color?: string }).color));
        else leave(around.filter(name => name.startsWith('mark')).pop() ?? '');
        continue;
      }
      if (type === 'code_inline' || type === 'math') verbatim.add(content.trim());
      const { criticType, oldText, newText } = token as Token & { criticType?: string; oldText?: string; newText?: string };
      const noteLabel = type === 'footnote_ref' ? (token as Token & { footnoteLabel?: string }).footnoteLabel : undefined;
      if (noteLabel !== undefined && notes && !notes.has(noteLabel)) {
        push({ type: 'text', tag: '', nesting: 0, attrs: null, content: '[^' + noteLabel + ']', markup: '' });
        continue;
      }
      const own = { ...Object.fromEntries(Object.entries(token).filter(([name]) => !NOT_READ.has(name))), type, content };
      // A tag Word has as text, and a citation with a cross-reference in it
      const isText = type === 'html_inline' && /^<\/?[a-z]/i.test(content) && !/^<(?:br|img)\b/i.test(content)
        || type === 'cross_reference' && (token as Token & { crossRef?: { form: string } }).crossRef?.form === 'literal'
        // And a shortcode that isn't read, which shows as typed, but a page
        // break alone, which can be one on a line of its own
        || type === 'manuscript_value' && !!(token as Token & { value?: { problem?: string } }).value?.problem && (tokens.length > 1 || content !== PAGE_BREAK);
      if (type === 'text' || isText) {
        if (content) push({ type: 'text', tag: '', nesting: 0, attrs: null, content, markup: '' });
      } else if (type === 'image') push({ ...own, content: describe(token.children ?? []) });
      // The text of a change or a highlight is Markdown, and a comment's isn't
      else if (criticType === 'critic_sub') {
        push({ ...own, markup: '', criticType: 'critic_del', content: inlineOf(oldText ?? '', around, link) });
        push({ ...own, markup: '', criticType: 'critic_add', content: inlineOf(newText ?? '', around, link) });
      } else if (criticType && criticType !== 'critic_comment') push({ ...own, markup: '', content: inlineOf(content, around, link) });
      else push(own);
    }
    return read;
  };
  const joined = (before: Reading[], after: Reading[]): Reading[] => {
    const last = before[before.length - 1], first = after[0];
    return last?.type === 'text' && first?.type === 'text' && last.around === first.around ? [...before.slice(0, -1), { ...last, content: String(last.content) + String(first.content) }, ...after.slice(1)] : [...before, ...after];
  };
  const read = JSON.stringify(inlineOf(placeRevisionHeaders(markdown).replace(/\v/g, '\n')));
  return { read, isVerbatim: text => verbatim.has(text.replace(/^(`+|\$+)([^]*)\1$/, '$2').replace(/[\n\v]/g, ' ').trim()) };
}

/** `markdown`, a paragraph's as import wrote it, where each link says where
 *  it goes (see referenceByText), with a backslash before each other [ that
 *  a definition of the paper's makes a link, as [1] is with [1]: there */
export function withoutLinksByText(markdown: string): string {
  if (!markdown.includes('[') || !hasReferences) return markdown;
  const text: number[] = [];
  visitInline(markdown, (token, [start]) => {
    const { tail, definition, reference } = (token.meta ?? {}) as { tail?: string; definition?: string; reference?: string };
    // A picture's reference too, as text after a !
    if (definition !== undefined && reference !== undefined && !reference.includes('\f')) text.push(start + 1);
    if (token.type !== 'link_open' || definition === undefined || tail === undefined || tail.includes('\f')) return;
    text.push(start);
    // And one a label after it would be in turn
    if (tail) text.push(markdown.indexOf(']' + tail, start) + 1);
  });
  return text.reverse().reduce((out, at) => out.slice(0, at) + '\\' + out.slice(at), markdown);
}

/** Calls `visit` with each token of inline Markdown that says where it is,
 *  in turn, those in a change's or a highlight's text too, after it, and
 *  where in `markdown` that is, and a comment only `withComments` */
export function visitInline(markdown: string, visit: (token: Token, at: [number, number]) => void, withComments = false): void {
  const read = (text: string, base: number): void => {
    for (const token of citationTextParser().parseInline(text, { references })[0].children ?? []) {
      if (!token.at) continue;
      if (token.type !== 'critic_markup') {
        visit(token, [base + token.at[0], base + token.at[1]]);
        continue;
      }
      const { criticType, oldText = '', newText = '' } = token as Token & { criticType?: string; oldText?: string; newText?: string };
      const start = base + token.at[0];
      if (criticType === 'critic_sub') {
        if (token.type === 'critic_markup') visit(token, [start - 3, base + token.at[1] + 3]);
        read(oldText, start);
        read(newText, start + oldText.length + 2);
      // A substitution with one side is a change of that side
      } else if (criticType !== 'critic_comment') {
        if (criticType === 'critic_highlight' || markdown.startsWith(token.type === 'critic_markup' && criticType === 'critic_add' ? '{++' : '{--', start - 3)) visit(token, [start - 3, base + token.at[1] + 3]);
        read(token.content, start + (text.startsWith('~>', token.at[0]) ? 2 : 0));
      } else if (withComments) visit(token, [start - 3, base + token.at[1] + 3]);
    }
  };
  read(markdown.replace(/\v/g, '\n'), 0);
}
