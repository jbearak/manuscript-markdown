// The CLI's --word-count: a paper's words with its changes accepted, as the
// status bar counts them (see countAcceptedWords in word-tally.ts), overall
// and under each heading.
import { preprocessBlocks } from './block-preprocess';
import { type EmbedResolver, preprocessEmbedsTracked } from './embed-preprocess';
import { throughLines, withEnd } from './line-map';
import { blocksIn, citationTextParser, extractFootnoteDefinitions } from './md-to-docx-parse';
import { acceptedText, countWordsBetween } from './word-tally';

export interface SectionWords {
  /** The heading's text, or undefined for what's before the first */
  heading?: string;
  /** How many of the headings above it's under */
  depth: number;
  /** Its words, its heading's and its subsections' among them */
  words: number;
}

/** The headings of `accepted`, each with the line it starts on, as export
 *  finds its blocks, but those in a quote, a list or a note, which start no
 *  section */
function headingsOf(accepted: string): Array<{ line: number; level: number; heading: string }> {
  const notes = extractFootnoteDefinitions(accepted);
  const blocks = preprocessBlocks(notes.cleaned);
  const lines = throughLines(withEnd(blocks.lines, notes.cleaned.split('\n').length), notes.lines);
  const tokens = blocksIn(blocks.output);
  return tokens.flatMap((token, i) => {
    if (token.type !== 'heading_open' || token.level !== 0 || !token.map) return [];
    const inline = citationTextParser().parseInline(tokens[i + 1].content, {})[0].children ?? [];
    const text = inline.map(child => child.type === 'softbreak' || child.type === 'hardbreak' ? ' '
      : child.type === 'html_inline' ? '' : child.content).join('');
    // A control character, as a file from someone else can hold, could
    // write over the terminal
    const heading = text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    // One whose text was all deleted is no section
    return heading ? [{ line: lines[token.map[0]], level: Number(token.tag.slice(1)), heading }] : [];
  });
}

export function sectionWordCounts(markdown: string, documentPath: string, resolver: EmbedResolver): { total: number; sections: SectionWords[]; warnings: string[] } {
  const paper = preprocessEmbedsTracked(markdown, resolver, documentPath, 0, { wordCount: 'accepted' });
  const { accepted, offsetOf } = acceptedText(paper.output);
  const lineStarts = (text: string) => {
    const starts = [0];
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
    return starts;
  };
  // Each line that closes a file's block, one word that isn't the paper's
  const written = lineStarts(paper.output);
  const added = paper.addedBlockEnds.map(line => offsetOf(written[line])).filter(offset => offset !== -1);
  const wordsIn = (from: number, to: number) => countWordsBetween(accepted, from, to) - added.filter(at => at >= from && at < to).length;

  const starts = lineStarts(accepted);
  const headings = headingsOf(accepted).map(heading => ({ ...heading, from: starts[heading.line] }));
  const sections: SectionWords[] = [];
  const before = wordsIn(0, headings[0]?.from ?? accepted.length);
  let total = before;
  if (before && headings.length) sections.push({ depth: 0, words: before });
  const open: Array<{ level: number; section: SectionWords }> = [];
  headings.forEach(({ heading, level, from }, i) => {
    while (open.length && open[open.length - 1].level >= level) open.pop();
    const section = { heading, depth: open.length, words: 0 };
    sections.push(section);
    open.push({ level, section });
    const words = wordsIn(from, headings[i + 1]?.from ?? accepted.length);
    total += words;
    for (const { section } of open) section.words += words;
  });
  return { total, sections, warnings: paper.warnings };
}

/** The counts as lines of text, each a number and its section, indented under
 *  the one it's in */
export function wordCountLines({ total, sections }: { total: number; sections: SectionWords[] }): string[] {
  const width = String(total).length;
  return [{ heading: 'Total', depth: 0, words: total }, ...sections]
    .map(({ heading = '(before the first heading)', depth, words }) => String(words).padStart(width) + '  ' + '  '.repeat(depth) + heading);
}
