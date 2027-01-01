// The parts of a paper that a word count leaves out (see word-tally.ts):
// tables, whatever their format, with the directives of embedded ones and of
// sections the paper says not to count, and figures, Mermaid diagrams among
// them, and captions, and HTML comments, which no reader sees. What is one is
// what export reads as one, from its own block parser and readers. A figure
// is its image, whose alt text is its caption, with its path and attributes,
// and so is an image without a caption, whose alt text Word shows nowhere in
// the text.
//
// The status bar counts again after edits, so a text that can hold none of
// these is not parsed, and only paragraphs with an image or a comment in
// them are read inside.

import { preprocessBlocks } from './block-preprocess';
import { captionOptions, nextIndexFinder, parseAttributeBlock, tableCaptionSource } from './captions';
import { computeLineStarts, inlineLines, mergeRegions, type CodeRegion } from './code-regions';
import { documentEmbeds, isMarkdownEmbed } from './embed-preprocess';
import type { Frontmatter } from './frontmatter';
import { htmlBlockKind } from './html-blocks';
import { noteLinks, readDocumentParts } from './lsp/notes-as-text';
import { blocksIn, citationTextParser } from './md-to-docx-parse';
import { isMermaidInfo } from './mermaid/info';
import { styleFence } from './style-fence';

/** What a text with a part to leave out holds: a pipe, a grid's border,
 *  a diagram, HTML's table, image or comment, as a style block's fences, an
 *  image, a table's caption's label or an embed */
const MAY_LEAVE_OUT = /\||mermaid|<table|<img|<!--|!\[|\{#tbl-|include/i;
/** The styles a caption with a number typed by hand has (see "Figure and
 *  table captions in a working draft" in docs/specification.md) */
const CAPTION_STYLES = ['figure-caption', 'figured-caption', 'table-caption'];

/** The images in a paragraph's text, each with the attributes after it, and
 *  its comments, as offsets of `content`. It goes into links, highlights and
 *  changes, but not code, equations or other HTML, as export's inline parser skips each. */
function uncountedIn(content: string, env: object): CodeRegion[] {
  const md = citationTextParser();
  const state = new md.inline.State(content, md, env, []);
  const next = nextIndexFinder(content);
  const found: CodeRegion[] = [];
  while (state.pos < state.posMax) {
    const start = state.pos;
    const isImage = content.startsWith('![', start);
    if (!isImage && !'\\`$<'.includes(content[start])) {
      state.pos++;
      continue;
    }
    md.inline.skipToken(state);
    if (state.pos === start + 1 || !isImage && !/^<(?:!--|img\s)/i.test(content.slice(start, start + 5))) continue;
    if (isImage && content[state.pos] === '{') {
      const close = next('}', state.pos), open = next('{', state.pos + 1);
      if (close > 0 && !(open > 0 && open < close) && parseAttributeBlock(content.slice(state.pos + 1, close))) state.pos = close + 1;
    }
    found.push({ start, end: state.pos });
  }
  return found;
}

/** The comments in an HTML block's text, which holds no Markdown, and its
 *  images if `images`, as offsets of `content`. A comment without its end goes on to the block's. */
function uncountedInHtml(content: string, images: boolean): CodeRegion[] {
  const found: CodeRegion[] = [];
  // A tag whole, so an attribute's <!-- starts no comment
  const part = /<!---?>|<!--|<[a-z](?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
  for (let match = part.exec(content); match; match = part.exec(content)) {
    const start = match.index;
    if (match[0] === '<!--') {
      const close = content.indexOf('-->', part.lastIndex);
      part.lastIndex = close < 0 ? content.length : close + 3;
    } else if (!(images ? /^<(?:!--|img\s)/i : /^<!--/).test(match[0])) continue;
    found.push({ start, end: part.lastIndex });
  }
  return found;
}

/** The parts of `text`, Markdown without its frontmatter, `metadata`, whose
 *  line ends are \n alone, that a word count leaves out, sorted */
export function uncountedRegions(text: string, metadata: () => Frontmatter | undefined): CodeRegion[] {
  if (!MAY_LEAVE_OUT.test(text)) return [];
  const regions: CodeRegion[] = [];
  let styles: Set<string> | undefined;
  const isCaptionStyle = (style: string) => {
    if (!styles) {
      const { figCapStyle, tblCapStyle } = captionOptions(metadata());
      styles = new Set([...CAPTION_STYLES, figCapStyle, tblCapStyle].filter(name => name !== undefined));
    }
    return styles.has(style);
  };
  let documentLinks: Record<string, unknown> | undefined;
  readDocumentParts(text, (source, offset, inNote) => {
    const blocks = preprocessBlocks(source, inNote);
    const env: { references?: Record<string, unknown> } = {};
    const tokens = blocksIn(blocks.output, env);
    if (inNote) env.references = noteLinks(env.references, documentLinks);
    else documentLinks = env.references;
    const starts = computeLineStarts(source), parsedStarts = computeLineStarts(blocks.output);
    // The first line end from `lineFrom` on, kept as one line can hold many parts
    let lineFrom = 0, lineEnd = -1;
    // Each line on its own, as a note's definition can be between two
    const leaveOut = (start: number, end: number) => {
      for (let at = start; at < end;) {
        if (at < lineFrom || at > lineEnd) {
          lineFrom = at;
          const found = source.indexOf('\n', at);
          // None, not the text's end, which an offset can be past
          lineEnd = found < 0 ? Infinity : found;
        }
        const next = Math.min(end, lineEnd + 1);
        regions.push({ start: offset(at), end: offset(next - 1) + 1 });
        at = next;
      }
    };
    /** Leave out lines `from` to before `to` of those the parser read */
    const leaveOutLines = (from: number, to: number) => {
      // A grid table's placeholder and the blank line after it, all of which
      // come from the table's first line
      while (to < blocks.lines.length && blocks.lines[to] === blocks.lines[from]) to++;
      leaveOut(starts[blocks.lines[from]], starts[blocks.lines[to]] ?? source.length);
    };
    /** Leave out `parts` of a block's `content`, from line `from` of those the
     *  parser read, where its lines aren't the ends of theirs, as in a heading
     *  with #s after it or past a tab the parser cut: each line is found whole
     *  in its own, but for the spaces around it */
    const leaveOutFound = (parts: CodeRegion[], content: string, from: number) => {
      let next = 0, start = 0;
      for (const [k, line] of content.split('\n').entries()) {
        const end = start + line.length, text = line.trim();
        const found = blocks.output.slice(parsedStarts[from + k], parsedStarts[from + k + 1]).indexOf(text);
        if (found >= 0) {
          const textStart = start + line.indexOf(text), lineStart = starts[blocks.lines[from + k]], at = lineStart + found - textStart;
          for (let i = next; i < parts.length && parts[i].start < end; i++) {
            const { start: partStart, end: partEnd } = parts[i];
            // With the quote's > before a line a part goes on to, also a blank one
            const last = partEnd > end ? (starts[blocks.lines[from + k] + 1] ?? source.length) : at + Math.min(partEnd, textStart + text.length);
            const first = partStart < start ? lineStart : at + Math.max(partStart, textStart);
            if (first < last) leaveOut(first, last);
          }
        }
        while (next < parts.length && parts[next].end <= end) next++;
        start = end + 1;
      }
    };
    // The first line of an open style block that is a caption
    let caption: number | undefined;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token.map) continue;
      const [from, to] = token.map;
      if (token.type === 'table_open') {
        leaveOutLines(from, to);
        while (tokens[i].type !== 'table_close') i++;
      } else if (token.type === 'html_block') {
        const { content } = token;
        const fence = styleFence(content);
        const kind = fence ? undefined : htmlBlockKind(content);
        if (fence?.kind === 'open') caption = isCaptionStyle(fence.style) ? from : undefined;
        else if (fence?.kind === 'close') {
          if (caption !== undefined) leaveOutLines(caption, to);
          caption = undefined;
        } else if (fence ? isCaptionStyle(fence.style) : kind === 'tables' || kind === 'grid') leaveOutLines(from, to);
        // Export keeps the text around an image, and in HTML it writes as
        // text, as a <script>, the image's tag
        if (kind !== 'grid' && /<!--|<img\s/i.test(content)) leaveOutFound(uncountedInHtml(content, kind !== 'raw'), content, from);
      } else if (token.type === 'fence' && isMermaidInfo(token.info)) {
        // Its caption is among the options its code starts with
        leaveOutLines(from, to);
      } else if (token.type === 'inline') {
        const { content } = token;
        // Its label says it's a table's caption, also where export captions no
        // table with it, as after an embedded one, which the text doesn't hold
        if (tokens[i - 1].type === 'paragraph_open' && tableCaptionSource(content)) leaveOutLines(from, to);
        else if (/!\[|<!--|<img\s/i.test(content)) {
          const lines = inlineLines(token, blocks.output, parsedStarts);
          const parts = uncountedIn(content, env);
          if (!lines) {
            leaveOutFound(parts, content, from);
            continue;
          }
          // Of indices that only grow
          let k = 0;
          const at = (index: number) => {
            while (k + 1 < lines.length && lines[k + 1].content <= index) k++;
            return starts[blocks.lines[from + k]] + lines[k].source - parsedStarts[from + k] + index - lines[k].content;
          };
          for (const { start, end } of parts) leaveOut(at(start), at(end - 1) + 1);
        }
      }
    }
  });
  // The tables of a data file, and a section left out with word-count=false,
  // whose directive is all the text has of them
  const embeds = documentEmbeds(text).filter(({ directive }) => !isMarkdownEmbed(directive) || directive.wordCount === false);
  if (embeds.length) {
    const starts = computeLineStarts(text);
    for (const { line, startCol, source } of embeds) regions.push({ start: starts[line] + startCol, end: starts[line] + startCol + source.length });
  }
  return mergeRegions(regions);
}
