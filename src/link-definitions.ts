// An escape, or a code span
const LITERAL_RE = /\\\S|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

/** Whether a link definition's `label` has a key where a citation has its
 *  first (see bracketEnd in citation-syntax.ts): right after its [, or after
 *  a space in its first item, but not in code. By the text alone, as a
 *  document's parsers differ in their inline rules but have to find the same
 *  blocks.
 *
 *  Such a label defines no link, as in Pandoc, whatever follows it. A
 *  paragraph such as `[@smith2020]: text`, of one word after the colon, would
 *  otherwise be a definition, which shows nothing, so it would be lost. An
 *  escaped `\@` is no key. */
export function isCitationLabel(label: string): boolean {
  return label.includes('@') && /^\s*-?@|^[^;]*\s-?@[\p{L}\p{N}_]/u.test(label.replace(LITERAL_RE, 'x'));
}
