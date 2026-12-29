// Links whose text in the paper is all or some of what says where they go,
// as [Guide], which names its definition, and **https://e.com**, which is
// its own address. Word has only the text and the address, and import writes
// the emphasis of a link's text in its brackets, so until that's as the paper
// has it, such a link says where it goes on its own, with characters no XML
// holds, so none of Word's, that say what it was.
import { inlineReading } from './inline-reading';
import { parseLinkDestination, parseLinkTitle } from './markdown/link-parts';
import { normalizeReference } from './markdown/text';
import { blocksIn } from './md-to-docx-parse';

/** Whether what's after a link's text, `tail`, leaves the text to name its
 *  definition, as [Guide] and [Guide][] do */
export const namesByText = (tail: string): boolean => tail === '' || tail === '[]';

// After a definition's label, where the text named it: a form feed, which
// Markdown reads there as a space, two with a [] after the text, or three
// where the paper has the label itself, to tell it from text of Word's
const NAMED = '\f';
/** What goes after the text of such a link, where its text in Word, as
 *  *Guide*, may not name `label` until its emphasis is around the link */
export const referenceByText = (tail: string, label: string): string => '[' + label + (tail ? NAMED + NAMED : NAMED) + ']';

/** What goes after the text of a link the paper has `tail` after */
export const linkTailAsWritten = (tail: string): string => tail.startsWith('[') ? tail.slice(0, -1) + NAMED + NAMED + NAMED + ']' : tail;

const BY_TEXT = /\[((?:[^[\]\\]|\\[^])*)\]\[((?:[^[\]\\\f]|\\[^])*)(\f{1,2})\]/g;

/** `markdown` with each link that has a referenceByText as the paper has it,
 *  where its text names its definition */
export const withReferencesByText = (markdown: string): string => markdown.includes(NAMED)
  ? markdown.replaceAll(NAMED + NAMED + NAMED + ']', ']').replace(BY_TEXT, (link, text: string, label: string, named: string, at: number, whole: string) => {
    const names = normalizeReference(text) === normalizeReference(label), own = '[' + text + ']';
    if (names && named.length > 1) return own + '[]';
    const end = at + link.length;
    // Brackets right after it would name its definition, as where someone
    // deletes in Word the space between two
    if (names && (whole[end] === '[' || whole.startsWith(NOWHERE_START, end))) return own + '[]';
    // Not where it would go to what's in parentheses after it
    return own + (names && !opensTarget(whole, end) ? '' : '[' + label + ']');
  }).replaceAll(NAMED, '')
  : markdown;
/** A paragraph's text whose start, a link with its text for its label or a
 *  note's reference, and the : after it would define one, as where someone
 *  deletes in Word what was before it, so that it doesn't */
export function notDefinition(markdown: string): string {
  const label = /^\[\^[^\]\s]+\](?=:)/.exec(markdown)?.[0];
  if (label) return label + '\\' + markdown.slice(label.length);
  // Its text may have brackets with a backslash, and the : is right after it
  const link = markdown[0] === '[' ? /^\[(?:[^[\]\\]|\\[^])+\](?=:)/.exec(markdown)?.[0] : undefined;
  const read: { references?: Record<string, unknown> } = {};
  if (link) blocksIn(markdown.replace(/\v/g, '\n'), read);
  return read.references ? link + '[]' + markdown.slice(link!.length) : markdown;
}
/** Whether a link's text would go to what's in the parentheses at `at`, as
 *  Markdown reads them there (see linkTarget in markdown/inline-rules.ts) */
function opensTarget(markdown: string, at: number): boolean {
  if (markdown[at] !== '(') return false;
  const skipSpaces = (from: number) => {
    while (from < markdown.length && ' \t\n\v'.includes(markdown[from])) from++;
    return from;
  };
  let pos = skipSpaces(at + 1);
  const address = parseLinkDestination(markdown, pos, markdown.length);
  if (address.ok) {
    pos = skipSpaces(address.pos);
    const title = pos > address.pos ? parseLinkTitle(markdown, pos, markdown.length) : undefined;
    if (title?.ok) pos = skipSpaces(title.pos);
  }
  return markdown[pos] === ')';
}

/** What the placeholder of the [ of a link that goes nowhere starts with, and
 *  no other, while import writes (see strayItems in converter.ts) */
export const NOWHERE_START = '{\uE209';

/** What export notes for the target of a link that's its address alone,
 *  where import would write one with brackets */
export const BARE_TARGET = '=';

// In the title of a link that's its address alone, and of one in < and >
const BARE = '\u0018';
/** What goes after the text of such a link, where it's in < and >,
 *  `bracketed`, or alone */
export const bareTarget = (address: string, bracketed = false): string => '(' + address + ' "' + BARE + (bracketed ? '<' : '') + '")';

// eslint-disable-next-line no-control-regex
const BARE_LINK = /\[((?:[*_~]|==|<(?:[bisu]|su[bp]|del|strike|strong|em)>)*)((?:[^[\]\\]|\\[^])*?)((?:[*_~]|==(?:\{[a-z0-9-]+\})?|<\/(?:[bisu]|su[bp]|del|strike|strong|em)>)*)\]\((<[^<>\n]*>|[^\s()<>]*) "\u0018(<?)"\)/g;
// eslint-disable-next-line no-control-regex
const BARE_TITLE = / "\u0018<?"(?=\))/g;
/** The most times a paragraph is read to tell which of its links read alone,
 *  where not all do */
const MOST_READ = 40;

/** `after`, the text after an address, with no backslash before a [^2] that no
 *  note has, right after it, as an address goes on up to one */
export function noteAsText(after: string): string {
  // Not in code or a comment after it, whose backslash is its text
  const [, before, label] = /^([.,;:!?)\]}'"’”…*_~=+-]{0,20})\\(\[\^[\w-]{1,100}\])/.exec(after.slice(0, 130)) ?? [];
  return label !== undefined && inlineReading(label).read === inlineReading('\\' + label).read ? before + after.slice(before.length + 1) : after;
}

/** `markdown` with each link that has a bareTarget as its address alone,
 *  where that reads as the link */
export function withBareLinks(markdown: string): string {
  if (!markdown.includes(BARE)) return markdown;
  if (markdown.includes('\\[^')) {
    let out = '', from = 0;
    for (const { index, 0: link } of markdown.matchAll(BARE_LINK)) {
      out += (from ? noteAsText(markdown.slice(from, index)) : markdown.slice(0, index)) + link;
      from = index + link.length;
    }
    markdown = out + (from ? noteAsText(markdown.slice(from)) : markdown);
  }
  const links = Array.from(markdown.matchAll(BARE_LINK), match => {
    const [link, open, text, close, target, angle] = match, full = link.replace(BARE_TITLE, '');
    const own = text.replace(/\\([!-/:-@[-`{-~])/g, '$1'), address = target.replace(/^<|>$/g, ''), { read } = inlineReading(full);
    const alone = (one: string) => open + (angle && '<') + one + (angle && '>') + close;
    // One that ends in its own * is read so only beside what's after it
    return { at: match.index, end: match.index + link.length, full, bare: [own, address].map(alone).find(one => inlineReading(one).read === read) ?? (own.endsWith('*') && !close ? alone(own) : undefined) };
  });
  const written = (alone: (k: number) => boolean) => links.map(({ at, full, bare }, k) => markdown.slice(k ? links[k - 1].end : 0, at) + (alone(k) ? bare : full)).join('') + markdown.slice(links[links.length - 1]?.end ?? 0);
  const { read } = inlineReading(written(() => false).replace(BARE_TITLE, ''));
  const alone = new Set<number>();
  let reads = 0;
  // Those of `some` that read as links beside the rest, all at once, or else
  // each half of them
  const add = (some: number[]): void => {
    if (some.length === 0 || reads++ >= MOST_READ) return;
    const now = new Set([...alone, ...some]);
    if (inlineReading(written(k => now.has(k)).replace(BARE_TITLE, '')).read === read) for (const k of some) alone.add(k);
    else if (some.length > 1) {
      const half = some.length >> 1;
      add(some.slice(0, half));
      add(some.slice(half));
    }
  };
  add(links.flatMap(({ bare }, k) => bare === undefined ? [] : [k]));
  return written(k => alone.has(k)).replace(BARE_TITLE, '');
}
