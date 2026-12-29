// Links whose text in the paper is all or some of what says where they go,
// as [Guide], which names its definition, and **https://e.com**, which is
// its own address. Word has only the text and the address, and import writes
// the emphasis of a link's text in its brackets, so until that's as the paper
// has it, such a link says where it goes on its own, with spaces that say
// what it was.
import { inlineReading } from './inline-reading';
import { normalizeReference } from './markdown/text';

/** Whether what's after a link's text, `tail`, leaves the text to name its
 *  definition, as [Guide] and [Guide][] do */
export const namesByText = (tail: string): boolean => tail === '' || tail === '[]';

/** What goes after the text of such a link, where its text in Word, as
 *  *Guide*, may not name `label` until its emphasis is around the link: the
 *  label, with spaces that say which of the two it was */
export const referenceByText = (tail: string, label: string): string => '[' + label + (tail ? '   ' : '  ') + ']';

const BY_TEXT = /\[((?:[^[\]\\]|\\[^])*)\]\[((?:[^[\]\\]|\\[^])*?)( {2,3})\](?!\()/g;

/** `markdown` with each link that has a referenceByText as the paper has it,
 *  where its text names its definition */
export const withReferencesByText = (markdown: string): string => markdown.includes('  ]')
  ? markdown.replace(BY_TEXT, (_link, text: string, label: string, spaces: string) => '[' + text + ']' + (normalizeReference(text) !== normalizeReference(label) ? '[' + label + ']' : spaces.length > 2 ? '[]' : ''))
  : markdown;

/** What export notes for the target of a link that's its address alone,
 *  where import would write one with brackets */
export const BARE_TARGET = '=';

/** What goes after the text of such a link */
export const bareTarget = (address: string): string => '(' + address + '  )';

const BARE_LINK = /\[([*_~]*)((?:[^[\]\\]|\\[^])*?)([*_~]*)\]\((<[^<>\n]*>|[^\s()<>]*) {2}\)/g;

/** `markdown` with each link that has a bareTarget as its address alone,
 *  where that reads as the link */
export function withBareLinks(markdown: string): string {
  if (!markdown.includes('  )')) return markdown;
  let out = '', from = 0;
  const { read } = inlineReading(markdown);
  for (const match of markdown.matchAll(BARE_LINK)) {
    const [link, open, text, close, target] = match, end = match.index + link.length;
    const address = target.replace(/^<|>$/g, '');
    const before = out + markdown.slice(from, match.index), after = markdown.slice(end);
    const bare = [text.replace(/\\([!-/:-@[-`{-~])/g, '$1'), address].map(one => open + one + close).find(one => inlineReading(before + one + after).read === read);
    out = before + (bare ?? link.slice(0, -3) + ')');
    from = end;
  }
  return out + markdown.slice(from);
}
