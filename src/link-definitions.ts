import type MarkdownIt from 'markdown-it';
import type { RuleBlock } from 'markdown-it/lib/parser_block.mjs';
import reference from 'markdown-it/lib/rules_block/reference.mjs';

// An escape, or a code span
const LITERAL_RE = /\\\S|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

/** Whether a link definition's `label` has a key where a citation has its
 *  first (see bracketEnd in citation-syntax.ts): right after its [, or after
 *  a space in its first item, but not in code. By the text alone, as a
 *  document's parsers differ in their inline rules but have to find the same
 *  blocks. */
export function isCitationLabel(label: string): boolean {
  return label.includes('@') && /^\s*-?@|^[^;]*\s-?@[\p{L}\p{N}_]/u.test(label.replace(LITERAL_RE, 'x'));
}

/** markdown-it's rule for a link definition, `[label]: url`, which shows
 *  nothing, but for a label with a citation's key in it, which defines no
 *  link, as in Pandoc, whatever follows. It took a paragraph such as
 *  `[@smith2020]: text`, of one word after the colon, for a definition, so
 *  the paragraph was lost. An escaped `\@` is no key. */
export const linkDefinition: RuleBlock = (state, line, end, silent) => {
  const previous = state.env.references;
  const found: Record<string, unknown> = {};
  state.env.references = found;
  let read: boolean;
  try {
    read = reference(state, line, end, silent);
  } finally {
    state.env.references = previous;
  }
  if (!read) return false;
  for (const [label, definition] of Object.entries(found)) {
    if (isCitationLabel(label)) {
      state.line = line;
      return false;
    }
    (state.env.references ??= {})[label] ??= definition;
  }
  return true;
};

/** For each parser that finds a document's blocks. Export's and the
 *  preview's have it from sectionReferenceLinks. */
export function citationsDefineNoLinks(md: MarkdownIt): void {
  md.block.ruler.at('reference', linkDefinition);
}
