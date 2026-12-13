/**
 * The preview's preprocessors, which are export's, each with a LineMap from
 * the lines it writes back to the lines it read, so VS Code's data-line
 * scroll sync attributes name the source's lines.
 *
 * Each map is the line provenance the preprocessor itself keeps for export
 * (see line-map.ts in src), so the preview and export agree on where each
 * line comes from, and no diff of input and output has to guess it.
 */

import { LineMap } from './line-map';
import { preprocessGridTablesWithSourceMap, type GridSources } from '../grid-table-preprocess';
import { wrapBareLatexEnvironmentsWithLines } from '../latex-env-preprocess';
import { paragraphsExportEnds } from '../block-preprocess';
import { preprocessCriticMarkupWithLines } from '../critic-markup';
import { formatTableNumbers, type TableNumberFormat } from '../table-number-format';
import { lineCount, linesAfterEdits, sameLines } from '../line-map';
import { withNotesApart } from './preview-footnotes';
import { MAX_DOCUMENT_EMBED_CELLS, preprocessEmbedsTracked, type EmbedOptions, type EmbedResolver } from '../embed-preprocess';

/** A fence or HTML block in the body can't hide another note's embeds.
 * Keep the numbering and limits shared across all parts, as on export. */
export function preprocessEmbedsWithMap(src: string, resolver: EmbedResolver, documentPath: string,
  options?: EmbedOptions, bodyStart = 0): { output: string; map: LineMap } {
  if (!src.includes('embed:')) return { output: src, map: LineMap.identity() };
  const shared = { ...options, cellBudget: options?.cellBudget ?? { left: MAX_DOCUMENT_EMBED_CELLS } };
  let index = 0;
  return withNotesApart(src, (text, inNote) => {
    const head = inNote ? '' : text.slice(0, bodyStart);
    const part = preprocessEmbedsTracked(text.slice(head.length), resolver, documentPath, index, shared);
    index += part.embedDirectives.length;
    if (!head) return part;
    const first = lineCount(head) - 1;
    const lines = Array.from({ length: first }, (_, i) => i).concat(part.lines.map(i => first + i));
    return { output: head + part.output, lines };
  });
}

/** Export reads each note separately. An unclosed fence ends with its
 * block (CommonMark §4.5), so it can't hide the following note's grid. */
export function preprocessGridTablesWithMap(src: string, sources?: GridSources): { output: string; map: LineMap } {
  if (!src.includes('+')) return { output: src, map: LineMap.identity() };
  // The language server asks for cell positions with notes already
  // folded into the body by notesAsText.
  return withNotesApart(src, (text, inNote) => preprocessGridTablesWithSourceMap(text, inNote ? undefined : sources));
}

// A shortcut link like [12] is a number in another note or the body
// unless it is defined there too. Use export's scopes before rounding.
export function formatTableNumbersWithMap(src: string, format: TableNumberFormat): { output: string; map: LineMap } {
  if (!/[|<]/.test(src)) return { output: src, map: LineMap.identity() };
  let documentLinks: Record<string, unknown> | undefined;
  return withNotesApart(src, (text, inNote) => {
    if (inNote && !/[|<]/.test(text)) return { output: text, lines: sameLines(lineCount(text)) };
    const result = formatTableNumbers(text, format, undefined, documentLinks);
    if (!inNote) documentLinks = result.linkDefinitions;
    const lines = result.edits.length ? linesAfterEdits(text, result.edits) : sameLines(lineCount(text));
    return { output: result.output, lines };
  });
}

/** Preprocess bare LaTeX environments and return the output with a line
 *  map, leaving those in a quote's paragraph export ends the quote inside,
 *  which export leaves (see paragraphsExportEnds), in the body, and in each
 *  note's body on its own, as export reads a note's, whose quotes and items
 *  it reads as main does (see withNotesApart in preview-footnotes.ts) */
export function wrapBareLatexEnvironmentsWithMap(src: string): { output: string; map: LineMap } {
  if (!src.includes('\\begin{')) return { output: src, map: LineMap.identity() };
  return withNotesApart(src, (text, inNote) => wrapBareLatexEnvironmentsWithLines(text, inNote ? { inNote } : { lazy: paragraphsExportEnds(text) }));
}

/** Preprocess CriticMarkup and return the output with a line map, in the
 *  body and in each note's body on its own, as export preprocesses a note's,
 *  so no span goes from one to another (see withNotesApart) */
export function preprocessCriticMarkupWithMap(src: string): { output: string; map: LineMap } {
  return withNotesApart(src, text => preprocessCriticMarkupWithLines(text));
}
