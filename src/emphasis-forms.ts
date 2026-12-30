// How a paper writes its emphasis: with * or _, or a tag, as <b>, and in
// which order where more than one is around the same text, as **[a](u)** or
// [**a**](u), or ==**a**== or **==a==**, with a highlight, a tracked change
// or a script too. Word has only which text is bold, so import writes one form,
// and export notes the emphasis the paper writes otherwise, by which of the
// paragraph's it is, counting each that starts and ends where another does
// once.
import { pushAll } from './arrays';
import { findMatchingClose } from './critic-markup';
import { inlineReading, visitInline } from './inline-reading';
import { HTML_FORMAT_TAG_RE } from './md-to-docx-parse';
import type { Token } from './markdown';
import { charactersOf, delimitersIn } from './written-characters';

/** The emphasis the paper has in another form, each by its number and what
 *  it starts with, from the outermost: *, _, **, __, ~~, a tag, a link's [,
 *  a highlight's == or {==, a change's {++ or {--, {>> for a comment's {==
 *  or {# for its {#1}, and after them a >> for each comment's text by its ID
 *  that the emphasis ends after, as **a {#1}b{/1}{#1>>c<<}**, which import
 *  writes after the emphasis. A change with no emphasis around the same text
 *  counts apart, from -1 down, so that one someone tracks in Word leaves the
 *  emphasis after it its numbers. One in emphasis of its own kind, as **b**
 *  in **a **b** c**, which Word doesn't have, is by the characters of the
 *  text it's from and up to. */
export type EmphasisForms = Array<[number, string[]] | [from: number, forms: [string], to: number]>;

/** The forms of most of the paper's emphasis, where that's not * */
export interface UsualEmphasis { italic?: '_'; bold?: '__' }

type Kind = 'range' | 'comment' | 'change' | 'link' | 'italic' | 'bold' | 'strikethrough' | 'underline' | 'highlight' | 'sup' | 'sub';

const TAGS: Record<string, Kind> = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', s: 'strikethrough', del: 'strikethrough', strike: 'strikethrough', u: 'underline', sup: 'sup', sub: 'sub' };
const TYPES: Record<string, Kind> = { em: 'italic', strong: 'bold', s: 'strikethrough', link: 'link', highlight: 'highlight' };
// From the outermost, as import writes them around one text
const ORDER: Kind[] = ['range', 'comment', 'change', 'link', 'italic', 'bold', 'strikethrough', 'underline', 'highlight', 'sup', 'sub'];
// Those that are more than how text is written, so each has what import has
// for it, as a link's address
const OWN = new Set<Kind>(['range', 'comment', 'change', 'link', 'highlight', 'underline', 'sup', 'sub']);
const FORM = /^(?:\*\*?|__?|~~|\[|\{?==|\{\+\+|\{--|\{>>|\{#|>>|<(?:b|strong|i|em|s|del|strike|u|sup|sub)>)$/i;

const kindOf = (form: string): Kind => form === '[' ? 'link' : form === '{>>' ? 'comment' : form === '{#' ? 'range' : form.endsWith('==') ? 'highlight' : form[0] === '{' ? 'change' : form === '~~' ? 'strikethrough' : form[0] === '<' ? TAGS[form.slice(1, -1).toLowerCase()] : form.length === 2 ? 'bold' : 'italic';

/** Emphasis around the same text: what each starts with, from the
 *  outermost, and all of its opener and its closer, and where all their
 *  openers and all their closers are */
interface Group { forms: string[]; edges: Array<[string, string]>; opener: [number, number]; closer: [number, number] }

interface Span { form: string; opener: [number, number]; closer?: [number, number] }

/** The emphasis in `markdown`, but for that in emphasis of its own kind,
 *  which `again` gets, and where each comment's text by its ID starts and
 *  ends, which `bodies` does */
function groupsOf(markdown: string, again: Span[] = [], bodies: Array<[number, number]> = []): Group[] {
  const spans: Span[] = [];
  // Each kind that's open, which a change's text neither closes nor opens
  // outside it, as its delimiters pair within it
  const open: Array<{ kind: Kind; span: Span }> = [];
  const start = (kind: Kind, form: string, opener: [number, number]) => {
    const span: Span = { form, opener };
    (open.some(one => one.kind === kind) ? again : spans).push(span);
    open.push({ kind, span });
  };
  const end = (kind: Kind, closer: [number, number]) => {
    let k = open.length - 1;
    while (k >= 0 && open[k].kind !== kind) k--;
    if (k !== -1) open.splice(k, 1)[0].span.closer = closer;
  };
  // The comments' ranges that are open, by ID
  const ranges = new Map<string, Span>();
  let lastRange: { span: Span; id: string } | undefined;
  visitInline(markdown, (token, at) => {
    const { commentId = '' } = token as Token & { commentId?: string };
    if (token.type === 'comment_range_start') ranges.set(commentId, { form: '{#', opener: at });
    if (token.type === 'comment_range_end') {
      const range = ranges.get(commentId);
      if (range) {
        lastRange = { span: { ...range, closer: at }, id: commentId };
        spans.push(lastRange.span);
      }
      ranges.delete(commentId);
    }
    if (token.type === 'comment_body_with_id') bodies.push(at);
    // Its text goes with it
    if (token.type === 'comment_body_with_id' && lastRange?.id === commentId && lastRange.span.closer![1] === at[0]) lastRange.span.closer = [lastRange.span.closer![0], at[1]];
    if (token.type === 'critic_markup') {
      const form = markdown.slice(at[0], at[0] + 3), header = CHANGE_HEADER_AT;
      // One of these has emphasis on each side, or is in it (see
      // substitution-forms.ts)
      if (form === '{~~') return;
      header.lastIndex = at[0] + 3;
      // A comment on a highlight goes with it
      let end = at[1];
      if (form !== '{==') {
        CREDIT_AT.lastIndex = end;
        if (CREDIT_AT.test(markdown)) end = CREDIT_AT.lastIndex;
      }
      while (form === '{==' && markdown.startsWith('{>>', end)) {
        const close = findMatchingClose(markdown, end + 3);
        if (close === -1) break;
        end = close + 3;
      }
      spans.push({ form: form === '{==' && end > at[1] ? '{>>' : form, opener: [at[0], header.test(markdown) ? header.lastIndex : at[0] + 3], closer: [at[1] - 3, end] });
      return;
    }
    const kind = TYPES[token.type.replace(/_(?:open|close)$/, '')];
    if (kind) {
      // Import has a link that goes nowhere as text, with marks at its ends
      if (kind === 'link' && token.nesting === 1 && !token.attrGet('href')) open.push({ kind, span: { form: '[', opener: at } });
      else if (token.nesting === 1) start(kind, kind === 'link' ? '[' : kind === 'highlight' ? '==' : token.markup, at);
      else end(kind, at);
      return;
    }
    const tag = token.type === 'html_inline' ? HTML_FORMAT_TAG_RE.exec(token.content) : null, tagged = tag && TAGS[tag[2].toLowerCase()];
    if (!tagged) return;
    if (tag[1]) end(tagged, at);
    else start(tagged, token.content, at);
  });
  spans.sort((a, b) => a.opener[0] - b.opener[0]);
  const groups: Group[] = [];
  let last: Group | undefined;
  for (const { form, opener, closer } of spans) {
    if (!closer) continue;
    const edges: [string, string] = [markdown.slice(...opener), markdown.slice(...closer)];
    if (last && last.opener[1] === opener[0] && last.closer[0] === closer[1]) {
      last.forms.push(form);
      last.edges.push(edges);
      last.opener = [last.opener[0], opener[1]];
      last.closer = [closer[0], last.closer[1]];
    } else groups.push(last = { forms: [form], edges: [edges], opener, closer });
  }
  return groups.filter(({ forms }) => forms.some(form => form !== '{>>' && form !== '{#'));
}

/** Gives each of a paragraph's or table's groups, in turn, its number, or
 *  with `together` the one it had when the changes counted with the rest */
function numberer(together = false): (group: Group) => number {
  let emphasis = 0, changes = 0;
  return ({ forms }) => !together && forms.every(form => /^\{(?:>>|#|\+\+|--)/.test(form)) ? --changes : emphasis++;
}

// A change's credit after it, and after its opener, until all the Markdown
// is written
const CREDIT_AT = /\{@[^{}]*\}/y;
const CHANGE_HEADER_AT = /\{\u0010[^\u0012]*\u0012\}/y; // eslint-disable-line no-control-regex

/** What import writes around text in emphasis of `forms`' kinds */
const usualForms = (forms: readonly string[], { italic = '*', bold = '**' }: { italic?: string; bold?: string }): string[] =>
  [...forms].sort((a, b) => ORDER.indexOf(kindOf(a)) - ORDER.indexOf(kindOf(b))).map(form => ({ italic, bold, strikethrough: '~~' })[kindOf(form) as string] ?? form);

const holdsEmphasis = (text: string): boolean => /[*_~]|\[|==|\{[+-]|<[bdiesu]/i.test(text);

/** The forms of the emphasis of most of `texts` */
export function usualEmphasis(texts: readonly string[]): UsualEmphasis | undefined {
  let italic = 0, bold = 0;
  for (const text of texts) {
    if (!text.includes('_')) {
      // None of its is _, so only how many of * there are is wanted
      italic -= text.match(/(?<![\\*])\*(?![\s*])[^*]*\*/g)?.length ?? 0;
      bold -= text.match(/(?<![\\*])\*\*(?![\s*])[^*]*\*\*/g)?.length ?? 0;
      continue;
    }
    for (const { forms } of groupsOf(text)) {
      for (const form of forms) {
        if (form === '_' || form === '*') italic += form === '_' ? 1 : -1;
        else if (form === '__' || form === '**') bold += form === '__' ? 1 : -1;
      }
    }
  }
  return italic > 0 || bold > 0 ? { ...italic > 0 ? { italic: '_' } : {}, ...bold > 0 ? { bold: '__' } : {} } : undefined;
}

/** The emphasis of a paragraph's text, or a table's cells', that isn't in
 *  the form import gives it, or undefined with none */
export function emphasisForms(texts: readonly string[], usual: UsualEmphasis = {}): EmphasisForms | undefined {
  const found: EmphasisForms = [], within: EmphasisForms = [];
  const numberOf = numberer();
  let length = 0;
  for (const text of texts) {
    const again: Span[] = [], bodies: Array<[number, number]> = [], groups = holdsEmphasis(text) ? groupsOf(text, again, bodies) : [];
    const starts = new Map(bodies.map(([start, end]) => [end, start]));
    for (const group of groups) {
      const { forms, closer } = group, own = [...forms], number = numberOf(group);
      for (let at = starts.get(closer[0]); at !== undefined; at = starts.get(at)) own.push('>>');
      if (own.join() !== usualForms(forms, usual).join()) found.push([number, own]);
    }
    const at = charactersIn(text).map(character => character.at);
    for (const { form, opener, closer } of again) {
      const from = at.findIndex(one => one >= opener[1]), to = closer ? at.findIndex(one => one >= closer[0]) : -1;
      if (from !== -1 && closer && FORM.test(form) && form !== '[') within.push([length + from, [form], length + (to === -1 ? at.length : to)]);
    }
    length += at.length;
  }
  pushAll(found, within);
  return found.length > 0 ? found : undefined;
}

/** Whether `read`, from a document, is EmphasisForms */
export const isEmphasisForms = (read: unknown): read is EmphasisForms => Array.isArray(read)
  && read.every(entry => Array.isArray(entry) && (entry.length === 2 || entry.length === 3 && Number.isInteger(entry[2]) && entry[1]?.length === 1)
    && Number.isInteger(entry[0]) && Array.isArray(entry[1]) && entry[1].every(form => typeof form === 'string' && FORM.test(form)));

/** The characters of a text, without its delimiters, what's in code, and
 *  spaces and line breaks, which a line's end can have in another form */
const charactersIn = (text: string) => [...charactersOf(text, inlineReading(text).isVerbatim, delimitersIn(text))].filter(({ written, at }) => written.trim() && !(written === '\\' && text[at + 1] === '\n'));

/** Writes in a paragraph's or table's text, in turn, the emphasis the paper
 *  has in emphasis of its own kind, where it reads the same */
function emphasisAgainWriter(paper: EmphasisForms | undefined): (markdown: string) => string {
  const within = (paper ?? []).flatMap(entry => entry.length === 3 ? [entry] : []);
  if (within.length === 0) return markdown => markdown;
  let length = 0;
  return markdown => {
    const characters = charactersIn(markdown), start = length;
    length += characters.length;
    for (const [from, [form], to] of within) {
      if (from < start || to > length || to <= from) continue;
      // Where they are with those before in it
      const now = charactersIn(markdown), last = now[to - start - 1];
      if (!last) continue;
      const opener = now[from - start].at, closer = last.at + last.written.length;
      const next = markdown.slice(0, opener) + form + markdown.slice(opener, closer) + (form[0] === '<' ? '</' + form.slice(1) : form) + markdown.slice(closer);
      if (inlineReading(next).read === inlineReading(markdown).read) markdown = next;
    }
    return markdown;
  };
}

/** Writes the emphasis of a paragraph's or table's text, in turn, in the
 *  paper's forms, by their numbers (see numberer), where it reads the same */
export function emphasisWriter(paper: EmphasisForms | undefined, usual: UsualEmphasis = {}, together = false): (markdown: string) => string {
  const papers = new Map(paper?.flatMap(entry => entry.length === 2 ? [entry] : []));
  const numberOf = numberer(together);
  const writeAgain = emphasisAgainWriter(paper);
  const write = (markdown: string): string => {
    // Import writes tags where it has other emphasis beside, as in *a*<b>b</b>
    if (papers.size === 0 && !usual.italic && !usual.bold && !/<(?:b|i|del)>/.test(markdown) || !holdsEmphasis(markdown)) return markdown;
    const changes: Array<Array<[number, number, string]>> = [], bodies: Array<[number, number]> = [], groups = groupsOf(markdown, [], bodies);
    const ends = new Map(bodies);
    for (const group of groups) {
      const all = papers.get(numberOf(group)), own = all?.filter(form => form !== '>>');
      // Where the comments' text it ends after does
      let end = group.closer[1];
      for (let k = own?.length ?? 0; k < (all?.length ?? 0) && ends.has(end); k++) end = ends.get(end)!;
      // A cross-reference would go on in an _ after it
      const apart = REFERENCE_AT_END.test(markdown.slice(Math.max(group.opener[1], group.closer[0] - 3), group.closer[0]));
      const forms = (own ?? usualForms(group.forms, usual)).map(form => apart ? form.replaceAll('_', '*') : form);
      const kinds = (of: string[]) => of.map(kindOf).sort().join();
      if (forms.join() === group.forms.join() && end === group.closer[1] || kinds(forms) !== kinds(group.forms)) continue;
      const edges = forms.map((form): [string, string] => OWN.has(kindOf(form)) ? group.edges[group.forms.findIndex(one => kindOf(one) === kindOf(form))]
        : [form, form[0] === '<' ? '</' + form.slice(1) : form]);
      const close = edges.map(([, close]) => close).reverse().join('');
      changes.push([[...group.opener, edges.map(([open]) => open).join('')], ...end === group.closer[1] ? [[...group.closer, close] as [number, number, string]] : [[...group.closer, ''], [end, end, close]] as Array<[number, number, string]>]);
    }
    if (changes.length === 0) return markdown;
    const withChanges = (some: typeof changes) => {
      let out = '', from = 0;
      for (const [start, end, text] of some.flat().sort((a, b) => a[0] - b[0])) {
        out += markdown.slice(from, start) + text;
        from = end;
      }
      return out + markdown.slice(from);
    };
    const { read } = inlineReading(markdown);
    if (inlineReading(withChanges(changes)).read === read) return withChanges(changes);
    let kept: typeof changes = [];
    for (const change of changes.slice(0, MOST_TRIED)) if (inlineReading(withChanges([...kept, change])).read === read) kept = [...kept, change];
    return withChanges(kept);
  };
  return markdown => writeAgain(write(markdown));
}

// The last characters of a cross-reference as import holds it while it writes
// (see crossRefPlaceholder in converter.ts)
const REFERENCE_AT_END = /[\uE100-\uE17F]\S$/;

/** The most of a paragraph's emphasis each tried apart */
const MOST_TRIED = 50;
