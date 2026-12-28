// A paper's words, overall and under each heading, counted as word-tally.ts
// counts them: for the CLI's --word-count, with its changes accepted, and for
// the status bar's hover, with them accepted or as written.
import { preprocessBlocks } from './block-preprocess';
import { computeLineStarts } from './code-regions';
import { type EmbedResolver, preprocessEmbedsTracked } from './embed-preprocess';
import { throughLines, withEnd } from './line-map';
import { blocksIn, citationTextParser, extractFootnoteDefinitions } from './md-to-docx-parse';
import { type CountedText, acceptedText, countedText } from './word-tally';

export interface SectionWords {
  /** The heading's text, or undefined for what's before the first */
  heading?: string;
  /** How many of the headings above it's under */
  depth: number;
  /** Its words, its heading's and its subsections' among them */
  words: number;
}

/** What opens a change or highlight around a whole heading, as in
 *  {++# New++}, then the heading's own marker. The preview and export show one
 *  added or deleted as a heading. */
const AROUND_HEADING_RE = /^( {0,3})((?:\{(?:\+\+|--|==))+)(#{1,6} )/gm;

/** A heading's text in Markdown as written: with its changes accepted, or its
 *  deleted text where that leaves none, as its words still count */
function writtenHeading(content: string): string {
  // An opener or closer of a change that runs on past the heading is left, a
  // closer with its author
  const accepted = (text: string) => acceptedText(text).replace(/^(?:\{(?:\+\+|--|==))+|(?:(?:\+\+|--|==)\}(?:\{@[^{}]*\})?)+\s*$/g, '');
  // The markers of a comment's range aren't text
  const holdsText = (text: string) => text.replace(/\{[#/][^{}]*\}/g, '').trim() !== '';
  return [accepted(content), accepted(content.replace(/\{--/g, '{++').replace(/--\}/g, '++}'))].find(holdsText) ?? content;
}

/** The headings of `text`, with changes `accepted` or as written, each with
 *  the line it starts on, as export finds its blocks, but those in a quote, a
 *  list or a note, which start no section */
function headingsOf(text: string, accepted: boolean): Array<{ line: number; level: number; heading: string }> {
  const notes = extractFootnoteDefinitions(accepted ? text
    // Read as # {++New++}, with each line where it was
    : text.replace(AROUND_HEADING_RE, '$1$3$2'));
  const blocks = preprocessBlocks(notes.cleaned);
  const lines = throughLines(withEnd(blocks.lines, notes.cleaned.split('\n').length), notes.lines);
  const tokens = blocksIn(blocks.output);
  return tokens.flatMap((token, i) => {
    if (token.type !== 'heading_open' || token.level !== 0 || !token.map) return [];
    const content = tokens[i + 1].content;
    const inline = citationTextParser().parseInline(accepted ? content : writtenHeading(content), {})[0].children ?? [];
    const shown = inline.map(child => child.type === 'softbreak' || child.type === 'hardbreak' ? ' '
      : child.type === 'html_inline' ? '' : child.content).join('');
    // A control character, as a file from someone else can hold, could
    // write over the terminal
    const heading = shown.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    // One whose text was all deleted is no section
    return heading ? [{ line: lines[token.map[0]], level: Number(token.tag.slice(1)), heading }] : [];
  });
}

/** The words of `counted`, a text with its changes `accepted` or as written */
export function countSections({ text, words: wordsIn }: CountedText, accepted: boolean): { total: number; sections: SectionWords[] } {
  const starts = computeLineStarts(text);
  const headings = headingsOf(text, accepted).map(heading => ({ ...heading, from: starts[heading.line] }));
  const sections: SectionWords[] = [];
  const before = wordsIn(0, headings[0]?.from ?? text.length);
  let total = before;
  if (before && headings.length) sections.push({ depth: 0, words: before });
  const open: Array<{ level: number; section: SectionWords }> = [];
  headings.forEach(({ heading, level, from }, i) => {
    while (open.length && open[open.length - 1].level >= level) open.pop();
    const section = { heading, depth: open.length, words: 0 };
    sections.push(section);
    open.push({ level, section });
    const words = wordsIn(from, headings[i + 1]?.from ?? text.length);
    total += words;
    for (const { section } of open) section.words += words;
  });
  return { total, sections };
}

export function sectionWordCounts(markdown: string, documentPath: string, resolver: EmbedResolver): { total: number; sections: SectionWords[]; warnings: string[] } {
  const paper = preprocessEmbedsTracked(markdown, resolver, documentPath, 0, { wordCount: 'accepted' });
  return { ...countSections(countedText(paper.output, true, paper.addedBlockEnds), true), warnings: paper.warnings };
}

/** The counts as lines of text, each a number and its section, indented under
 *  the one it's in */
export function wordCountLines({ total, sections }: { total: number; sections: SectionWords[] }): string[] {
  const width = String(total).length;
  return [{ heading: 'Total', depth: 0, words: total }, ...sections]
    .map(({ heading = '(before the first heading)', depth, words }) => String(words).padStart(width) + '  ' + '  '.repeat(depth) + heading);
}
