// Emphasis around emphasis, as **Lee (2020), *Bees*.** has it. Word holds
// each stretch of text alike in its formatting as a run of its own, and import
// writes a run in delimiters of its own, which would be **Lee (2020),**
// ***Bees***<b>.</b>. So before it writes a paragraph, each stretch of its
// items that's all in one of the styles below, but not alike otherwise, gets
// one pair of delimiters around it, or tags, as items of their own, and its
// items go without that formatting.
import type { Emphasis } from './block-layout';
import type { ContentItem, RunFormatting } from './converter';

export type Style = Emphasis | 'underline' | 'superscript' | 'subscript';
type TextItem = Extract<ContentItem, { type: 'text' }>;

/** What stands for each opening delimiter in the text of its item, and for
 *  a closing one: characters no XML holds, so none of Word's, the last half
 *  of one */
const OPENERS: Record<Style, string> = { bold: '\u0019', italic: '\u001a', strikethrough: '\u001b', underline: '\b', superscript: '\u001f', subscript: '\uDFFF' };
const CLOSER = '\u001c';
// Those Markdown has only tags for
const IN_TAGS = new Set<Style>(['underline', 'superscript', 'subscript']);
const STYLES: readonly Style[] = ['bold', 'italic', 'strikethrough', 'underline', 'superscript', 'subscript'];
// By character, as the last half of one alone isn't that of a whole one, as
// of the skin tone in an emoji
// eslint-disable-next-line no-control-regex
const DELIMITERS_RE = /[\b\u0019-\u001c\u001f\uDFFF]/gu;
const DELIMITER = new RegExp('^' + DELIMITERS_RE.source + '$', 'u');

/** Whether a text item is one of these delimiters */
export const isEmphasisDelimiter = (item: ContentItem): boolean => item.type === 'text' && item.text.length === 1 && DELIMITER.test(item.text);

/** How many more of these are open after a text item than before it */
export const emphasisOpened = (item: ContentItem): number => !isEmphasisDelimiter(item) ? 0 : (item as { text: string }).text === CLOSER ? -1 : 1;

/** `markdown` with each of these delimiters as `write` writes it, but for one
 *  whose other an edit or a later step took away, which goes */
export function withEmphasisDelimiters(markdown: string, write: (style: Style, opens: boolean) => string): string {
  if (markdown.search(DELIMITERS_RE) === -1) return markdown;
  const open: Array<{ style: Style; at: number }> = [];
  const pairs = new Map<number, string>();
  for (const match of markdown.matchAll(DELIMITERS_RE)) {
    if (match[0] !== CLOSER) {
      open.push({ style: STYLES.find(style => OPENERS[style] === match[0])!, at: match.index });
      continue;
    }
    const opener = open.pop();
    if (!opener) continue;
    pairs.set(opener.at, write(opener.style, true));
    pairs.set(match.index, write(opener.style, false));
  }
  return markdown.replace(DELIMITERS_RE, (_delimiter, at: number) => pairs.get(at) ?? '');
}

/** What an item is in, which delimiters go wholly in or around: its tracked
 *  change, each comment's range, its link and its highlight */
function contextsOf(item: ContentItem): string[] {
  const contexts: string[] = [];
  if ('revision' in item && item.revision) contexts.push(['r' + item.revision.type, item.revision.author, item.revision.date, item.revision.span].join('\0'));
  if ('commentIds' in item) for (const id of item.commentIds ?? []) contexts.push('c' + id);
  if ('href' in item && item.href !== undefined) contexts.push('l' + item.link + '\0' + item.href);
  if (item.type === 'text' && item.formatting.highlight) contexts.push('h' + (item.formatting.highlightColor ?? ''));
  return contexts;
}

/** Whether an item can be inside emphasis without showing it, as a citation */
const goesInside = (item: ContentItem): boolean => item.type === 'citation' || item.type === 'footnote_ref' || item.type === 'math' && !item.display
  || item.type === 'html_comment' || item.type === 'image' && (item.markdown === undefined || !!item.alone) || item.type === 'text' && item.text === '';

/** What import can tell of an equation, citation or note's reference beside
 *  text in emphasis, `before` it or `after` it: whether it's in that, as
 *  Word shows no emphasis on it. An equation or a citation is where the
 *  space beside it is, as in **where $x = 1$**, and an equation after its
 *  text, but not after a letter or a digit, where Markdown reads none. */
export function showsInEmphasis(type: 'math' | 'citation' | 'footnote_ref', before: string | undefined, after: string | undefined): boolean {
  if (type === 'math' && (/[A-Za-z0-9]$/.test(before ?? '') || /^[A-Za-z0-9]/.test(after ?? ''))) return false;
  if (before && after) return true;
  return type === 'math' && !!before || type !== 'footnote_ref' && (/\s$/.test(before ?? '') || /^\s/.test(after ?? ''));
}

/** The spans of consecutive items in one context, by the context: each its
 *  first item, and the one past its last */
function contextSpans(items: readonly ContentItem[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const open = new Map<string, number>();
  for (let k = 0; k <= items.length; k++) {
    const contexts = new Set(k < items.length ? contextsOf(items[k]) : []);
    for (const [context, start] of open) {
      if (contexts.has(context)) continue;
      spans.push([start, k]);
      open.delete(context);
    }
    for (const context of contexts) if (!open.has(context)) open.set(context, k);
  }
  return spans;
}

interface Stretch { style: Style; start: number; end: number }

/** The most work a paragraph's stretches may take, as each is read against
 *  every span around it */
const MOST_COMPARED = 4_000_000;

/** A paragraph's `items` with delimiters around each stretch that is all in
 *  one of the styles, and isn't one run alike (see above). `edges` gives the
 *  whitespace a text starts and ends with, which delimiters go inside, and
 *  `isAround` whether a comment, by its ID, goes around emphasis where it
 *  starts or ends. */
export function nestEmphasis(items: ContentItem[], edges: (text: string) => [string, string, string], isAround: (id: string) => boolean = () => false): ContentItem[] {
  const isIn = (item: ContentItem | undefined, style: Style): item is TextItem => item?.type === 'text' && item.text !== '' && item.formatting[style];
  // Whether it's in emphasis that no text beside it is in
  const isAlone = (item: ContentItem | undefined, style: Style) => !!(item as { alone?: Style[] } | undefined)?.alone?.includes(style);
  if (!items.some(item => STYLES.some(style => items.length > 1 && isIn(item, style) || isAlone(item, style)))) return items;
  const isBlank = (item: ContentItem) => item.type === 'text' && !edges(item.text)[1];
  // Whether an equation, a citation or a note's reference is in the
  // emphasis beside it, as its mark says, or as it shows
  const isInside = (k: number, style: Style, before = true, after = true): boolean => {
    const item = items[k];
    if (isAlone(item, style)) return true;
    if (item?.type !== 'citation' && item?.type !== 'footnote_ref' && (item?.type !== 'math' || item.display)) return false;
    const textOf = (one: ContentItem | undefined) => isIn(one, style) ? one.text : undefined;
    const [own, next] = [before ? textOf(items[k - 1]) : undefined, after ? textOf(items[k + 1]) : undefined];
    return own === undefined && next === undefined ? false : item.edge ? item.edge === 'in' : showsInEmphasis(item.type, own, next);
  };
  const canStart = (k: number, style: Style) => isIn(items[k], style) ? IN_TAGS.has(style) || !isBlank(items[k]) : isInside(k, style, false);
  const canEnd = (k: number, style: Style) => isIn(items[k], style) ? IN_TAGS.has(style) || !isBlank(items[k]) : isInside(k, style, true, false);
  // Whether one is out of the emphasis on both its sides
  const isApart = (k: number, style: Style) => isIn(items[k - 1], style) && isIn(items[k + 1], style) && ['math', 'citation', 'footnote_ref'].includes(items[k].type) && !isInside(k, style);
  const around = (item: ContentItem) => 'commentIds' in item ? [...item.commentIds ?? []].filter(isAround).join() : '';
  const stretches: Stretch[] = [];
  for (const style of STYLES) {
    for (let start = 0; start < items.length; start++) {
      if (!canStart(start, style)) continue;
      let end = start + 1;
      for (let k = end; k < items.length && (isIn(items[k], style) || goesInside(items[k]) && !isApart(k, style)) && around(items[k]) === around(items[k - 1]); k++) if (canEnd(k, style)) end = k + 1;
      if (end > start + 1 || isAlone(items[start], style)) stretches.push({ style, start, end });
      start = end - 1;
    }
  }
  if (stretches.length === 0) return items;
  // A stretch goes wholly in each of these, or around it
  const spans = contextSpans(items);
  if (stretches.length * (spans.length + stretches.length) > MOST_COMPARED) return items;
  const placed: Stretch[] = [];
  // The longest first, which goes around the others in it
  const longestFirst = (a: Stretch, b: Stretch) => (b.end - b.start) - (a.end - a.start) || a.start - b.start || STYLES.indexOf(a.style) - STYLES.indexOf(b.style);
  stretches.sort(longestFirst);
  while (stretches.length > 0) {
    const { style, ...stretch } = stretches.shift()!;
    let { start, end } = stretch;
    for (let across: [number, number] | undefined; ;) {
      while (start < end && !canStart(start, style)) start++;
      while (end > start && !canEnd(end - 1, style)) end--;
      across = spans.find(([from, to]) => from < end && to > start && !(from <= start && to >= end) && !(from >= start && to <= end));
      if (!across) break;
      // Cut where one starts or ends inside it, in two
      const [from, to] = across;
      const rest: Stretch = from > start ? { style, start: from, end } : { style, start, end: to };
      if (rest.end > rest.start + 1 || isAlone(items[rest.start], style)) stretches.push(rest);
      if (from > start) end = from;
      else start = to;
    }
    if (end < start + 2 && !(end > start && isAlone(items[start], style))) continue;
    // All in tracked changes, as in {~~*a*~>*b*~~}, it's in each of them
    const change = (item: ContentItem) => 'revision' in item && item.revision ? contextsOf(item)[0] : undefined;
    const changes = items.slice(start, end).map(change);
    if (changes.every(key => key !== undefined) && changes.some(key => key !== changes[0])) {
      for (let from = start, k = start + 1; k <= end; k++) {
        if (k < end && changes[k - start] === changes[from - start]) continue;
        if (k > from + 1 || isAlone(items[from], style)) stretches.push({ style, start: from, end: k });
        from = k;
      }
      stretches.sort(longestFirst);
      continue;
    }
    // Word shows a strikethrough on the spaces at its ends, which ~~ can't
    const spaced = (item: ContentItem, side: 0 | 2) => item.type === 'text' && edges(item.text)[side] !== '';
    if (style === 'strikethrough' && (spaced(items[start], 0) || spaced(items[end - 1], 2))) continue;
    placed.push({ style, start, end });
    spans.push([start, end]);
    stretches.sort(longestFirst);
  }
  if (placed.length === 0) return items;
  return withDelimiters(items, placed, edges);
}

/** `items` with a delimiter at each end of the stretches `placed`, each after
 *  those around it, and their items without the style each has */
function withDelimiters(items: ContentItem[], placed: Stretch[], edges: (text: string) => [string, string, string]): ContentItem[] {
  const starts = new Map<number, Stretch[]>();
  const ends = new Map<number, Stretch[]>();
  const plain = new Map<number, Style[]>();
  for (const stretch of placed) {
    starts.set(stretch.start, [...starts.get(stretch.start) ?? [], stretch]);
    ends.set(stretch.end - 1, [stretch, ...ends.get(stretch.end - 1) ?? []]);
    for (let k = stretch.start; k < stretch.end; k++) plain.set(k, [...plain.get(k) ?? [], stretch.style]);
  }
  const out: ContentItem[] = [];
  items.forEach((item, k) => {
    const without = plain.get(k);
    const opened = starts.get(k) ?? [], closed = ends.get(k) ?? [];
    if (item.type !== 'text' || !without) {
      for (const stretch of opened) out.push(delimiter(items, stretch, OPENERS[stretch.style]));
      out.push(item);
      for (const stretch of closed) out.push(delimiter(items, stretch, CLOSER));
      return;
    }
    const formatting = { ...item.formatting, ...Object.fromEntries(without.map(style => [style, false])) } as RunFormatting;
    const [before, core, after] = edges(item.text);
    // The whitespace at an end goes outside delimiters, which it would keep
    // from being read as those, but not outside a tag
    const lead = before ? opened.findIndex(({ style }) => !IN_TAGS.has(style)) : -1, trail = after ? closed.reduce((last, { style }, n) => IN_TAGS.has(style) ? last : n, -1) : -1;
    const space = (text: string, tags: Stretch[]): ContentItem => ({ ...item, formatting: { ...formatting, ...Object.fromEntries(tags.filter(({ style }) => IN_TAGS.has(style)).map(({ style }) => [style, true])) }, text });
    opened.forEach((stretch, n) => {
      if (n === lead) out.push(space(before, opened.slice(n)));
      out.push(delimiter(items, stretch, OPENERS[stretch.style]));
    });
    out.push({ ...item, formatting, text: (lead === -1 ? before : '') + core + (trail === -1 ? after : '') });
    closed.forEach((stretch, n) => {
      out.push(delimiter(items, stretch, CLOSER));
      if (n === trail) out.push(space(after, closed.slice(0, n)));
    });
  });
  return out;
}

/** A delimiter's item, in what all of its stretch is in */
function delimiter(items: ContentItem[], { start, end }: Stretch, text: string): ContentItem {
  const inside = items.slice(start, end);
  const first = inside.find((item): item is TextItem => item.type === 'text' && item.text !== '') ?? inside[0] as Exclude<ContentItem, { type: 'para' }> & Partial<TextItem>;
  const [contexts, ...others] = inside.map(item => new Set(contextsOf(item)));
  const shared = new Set([...contexts].filter(context => others.every(other => other.has(context))));
  const around = [items[start - 1], items[end]].some(item => item !== undefined && contextsOf(item).some(context => context.startsWith('h') && shared.has(context)));
  const formatting: RunFormatting = {
    bold: false, italic: false, underline: false, strikethrough: false, highlight: false, superscript: false, subscript: false, code: false,
    ...around ? { highlight: true, highlightColor: first.formatting.highlightColor } : {},
  };
  const has = (kind: string) => [...shared].some(context => context.startsWith(kind));
  return {
    type: 'text', text, formatting,
    commentIds: new Set([...first.commentIds].filter(id => shared.has('c' + id))),
    ...has('r') ? { revision: first.revision } : {},
    ...has('l') ? { href: first.href, link: first.link } : {},
  };
}
