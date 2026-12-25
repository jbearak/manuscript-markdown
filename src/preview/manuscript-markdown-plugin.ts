import type MarkdownIt from 'markdown-it';
import { imagePathsWithSpaces } from '../image-paths';
import { codeSpansOfSpaces } from '../code-spans';
import { hardBreaksEndLinks } from '../link-breaks';
import { linearInlineComments } from '../inline-html-comments';
import type StateCore from 'markdown-it/lib/rules_core/state_core.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type Token from 'markdown-it/lib/token.mjs';
import { VALID_COLOR_IDS, getDefaultHighlightColor } from '../highlight-colors';
import {
  PARA_PLACEHOLDER,
  LINE_PLACEHOLDER,
  criticBreaksAreSpaces,
  criticBreaksEndLinks,
  criticBreaksInRawHtml,
  criticBreaksLeftOver,
  commentTooltipText,
  hasCriticBreak,
  iterateCriticBreaks,
  matchCriticBreakAt,
  matchCriticHeadingPrefix,
  restoreCriticLineBreaks,
  type CriticBreakKind,
} from '../critic-markup';
import { GRID_TABLE_PLACEHOLDER_PREFIX, decodeGridPlaceholder, gridColumnAlign, type GridSources } from '../grid-table-preprocess';
import { preprocessEmbedsWithMap, formatTableNumbersWithMap, preprocessGridTablesWithMap, wrapBareLatexEnvironmentsWithMap, preprocessCriticMarkupWithMap } from './preprocess-with-map';
import { LineMap } from './line-map';
import { previewSectionPaths, sectionReferenceLinks, type SectionFolders } from '../markdown-embed-paths';
import { pushAll, spliceAll } from '../arrays';
import { attributeValue, CaptionNumbering, captionOptions, captionSeparator, citedFigureAlt, DEFAULT_CAPTION_OPTIONS, isCaptionText, tableCaptionSource, type CaptionLabel, type CaptionOptions, type FigureAttributes } from '../captions';
import type { EmbedResolver, EmbedOptions } from '../embed-preprocess';
import { filterGfmDisallowedTags, isGfmDisallowedRawHtml, isHtmlLineBreak, escapeHtmlText, parseTaskListMarker, parseGfmAlertMarker, gfmAlertTitle, type GfmAlertType } from '../gfm';
import { blockListAfter, parseFrontmatter, type ColorScheme, type Frontmatter } from '../frontmatter';
import { styleFence } from '../style-fence';
import { htmlBlockKind } from '../html-blocks';
import { extractHtmlTables } from '../html-table-parser';
import { getDefaultColorScheme } from '../alert-colors';
import { splitCriticMarkupInMath, type CriticMathPart } from '../critic-math';
import { findDollarMathAt } from '../math-delimiters';
import { CITATION_ITEM_START_RE, citationPrefixText, crossRefLabel, readCitationCluster } from '../citation-syntax';
import { bibliographyHtml, citationHtml, citationPopups, previewCitations, type PreviewCitationOptions, type PreviewCitations } from './preview-citations';
import type { CitationCluster } from '../citation-engine';
import { HTML_FORMAT_TAG_RE, linkifyAtStartBounded, linkifyInPiecesRule, REFERENCES_RE, urlParenthesisBalance } from '../md-to-docx-parse';
import { citationSpanAt, criticSpanAt, crossRefSpanAt, formatHighlightAt, inLinkText, PAGE_BREAK_PROBLEM, pageBreakEnd, referencesInChange, valueNearMissAt, valueSpanAt, type ValueNearMiss } from '../inline-syntax';
import { placeInFile, readValues, resolveValue, type ValueSet } from '../values';
import { normalizeNewlines } from '../newlines';
import { type FootnoteEnvironment, footnotesPlugin, preprocessFootnotesWithMap, renderHtmlCellReferences } from './preview-footnotes';
import { diagramContext, diagramLink } from '../diagram-view';
import { diagramFigure, diagramSize, sizedScale, withoutOptionsBeforeFrontMatter } from '../mermaid/cell-options';
import { isMermaidInfo, MAX_DOCUMENT_DIAGRAM_SVG, TOO_MUCH_DIAGRAM_SVG } from '../mermaid/info';

export interface ManuscriptMarkdownIt extends MarkdownIt {
  manuscriptColors?: ColorScheme;
  manuscriptEmbedResolver?: EmbedResolver;
  manuscriptEmbedOptions?: EmbedOptions;
  manuscriptDocumentPath?: string;
  manuscriptGetDocumentPath?: (src: string) => string | undefined;
  manuscriptPreviewMarkup?: PreviewMarkup;
  /** How the preview finds a document's .bib file and CSL style, as export does */
  manuscriptCitationOptions?: PreviewCitationOptions;
  /** false for a parser that reads where the syntax is, not what it shows,
   *  as the language server's: its citations' spans, read as ever, with no
   *  .bib file read, no export pre-scan and no citation rendered */
  manuscriptCitations?: boolean;
  /** Where the preview's Open Diagram button links to: the extension's
   *  URI handler, as vscode://publisher.name (see diagram-view.ts) */
  manuscriptDiagramLinkBase?: string;
  /** Draws a Mermaid diagram's source as the SVG export writes, or says why
   *  it can't (see mermaid/index.ts). Set by the extension where the
   *  preview draws diagrams as exported, so a parser without it, as the
   *  language server's, or a preview whose diagrams VS Code's own renderer
   *  draws, leaves the fence to the host's fence rule and takes in no
   *  renderer; it takes a labeled diagram as drawn */
  manuscriptDiagrams?:(source: string, font?: string) => { ok: true; svg: string; kind: string } | { ok: false; error: string };
}

/** How much of the tracked changes the preview shows, as Word's markup
 *  views do: 'all' shows each change as marked; 'simple' the text as it
 *  reads with every change accepted, with a bar by each block that had one;
 *  'none' that text with no bars; and 'original' the text as it reads with
 *  every change rejected. Each shows its comments */
export type PreviewMarkup = 'all' | 'simple' | 'none' | 'original';

/** Which way a markup view resolves each change, or undefined where it
 *  shows each as marked */
function resolvedChanges(markup: PreviewMarkup | undefined): ChangeResolution | undefined {
  if (markup === 'simple' || markup === 'none') return ACCEPT_CHANGES;
  if (markup === 'original') return REJECT_CHANGES;
  return undefined;
}

interface PreviewEnvironment {
  /** The words and separator a caption shows, and where it goes (see captions.ts) */
  captions?: CaptionOptions;
  declaredStyles?: Frontmatter['styles'];
  calloutLabels?: boolean;
  colorScheme?: ColorScheme;
  currentDocument?: string | { fsPath?: unknown };
  lineMap?: LineMap;
  /** Applied only at scroll sync. Internally two paragraphs in a section
   * must still have distinct lines, e.g. when hiding missing-key notes. */
  parentLines?: LineMap;
  folders?: SectionFolders;
  sectionFolderAt?: (line: number, original?: boolean) => string | undefined;
  /** Requested by the language server, which parses without embeds or moving notes. */
  gridSources?: GridSources;
  /** The language server has already extracted the notes. A definition
   * inside a note is not another note. */
  manuscriptPart?: 'body' | 'note';
  manuscriptInlineSourceBase?: number;
  /** How many CriticMarkup bodies around the one being read (see addInlineContent) */
  manuscriptInlineDepth?: number;
  /** Whether that body is in a link's text (see inLinkText) */
  inLinkText?: boolean;
  /** The document's citations, as export shows them (see preview-citations.ts) */
  citations?: PreviewCitations;
  /** The frontmatter's diagram-font, which diagrams' text is in */
  diagramFont?: string;
  /** The values the frontmatter's `values:` files give (see values.ts) */
  values?: ValueSet;
}

function getPreviewEnvironment(state: StateCore): PreviewEnvironment {
  return state.env as PreviewEnvironment;
}

/** Escape HTML special characters for use in attribute values */
function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function alertOcticonSvg(type: GfmAlertType): string {
  const common = 'class="octicon markdown-alert-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"';
  switch (type) {
    case 'note':
      return '<svg ' + common + '><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>';
    case 'tip':
      return '<svg ' + common + '><path d="M8 1.5a4.5 4.5 0 0 0-2.106 8.478.75.75 0 0 1 .356.643v.629h3.5v-.63a.75.75 0 0 1 .356-.642A4.5 4.5 0 0 0 8 1.5ZM2 6a6 6 0 1 1 11.693 1.897 6.5 6.5 0 0 1-2.044 2.213c-.015.01-.024.024-.024.04v.85A1.5 1.5 0 0 1 10.125 12h-4.25a1.5 1.5 0 0 1-1.5-1.5v-.85c0-.015-.009-.03-.024-.04A6.501 6.501 0 0 1 2 6Zm3.75 7.5a.75.75 0 0 1 .75-.75h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1-.75-.75Z"/></svg>';
    case 'important':
      return '<svg ' + common + '><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>';
    case 'warning':
      return '<svg ' + common + '><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>';
    case 'caution':
      return '<svg ' + common + '><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>';
    default: {
      return '';
    }
  }
}

/**
 * Whether children[c] can hold a task's box or an alert's marker, as GFM
 * reads one: text, not code, formatting, a link or an escaped [, that starts
 * the paragraph, after any empty text, or with `afterBreak` a line.
 */
function holdsMarker(children: Token[], c: number, afterBreak = false): boolean {
  if (children[c]?.type !== 'text') return false;
  for (let k = c - 1; k >= 0; k--) {
    if (afterBreak && (children[k].type === 'softbreak' || children[k].type === 'hardbreak')) return true;
    if (children[k].type !== 'text' || children[k].content !== '') return false;
  }
  return true;
}

/** Only a paragraph directly in a quote can start an alert. Looking back
 *  for a paragraph from a heading or table cell could split the enclosing
 *  block, or even take the quote's opener as a paragraph. Write each
 *  paragraph once, starting a sibling quote at each subsequent marker. */
function alertBlockquoteRule(state: StateCore): void {
  const tokens = state.tokens;
  const out: Token[] = [];
  const quotes: Token[] = [];
  const hideLabels = getPreviewEnvironment(state).calloutLabels === false;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (open.type === 'blockquote_open') quotes.push(open);
    if (open.type === 'blockquote_close') quotes.pop();
    const quote = quotes[quotes.length - 1];
    const inline = tokens[i + 1], close = tokens[i + 2];
    if (!quote || open.type !== 'paragraph_open' || open.level !== quote.level + 1 ||
        inline?.type !== 'inline' || !inline.children || close?.type !== 'paragraph_close') {
      out.push(open);
      continue;
    }

    const children = inline.children;
    const markers: Array<{ at: number; line?: number; type: GfmAlertType; rest: string }> = [];
    // Formatting or a link open from an earlier line holds a marker as
    // text, as export reads an italic marker as text
    let formatting = 0;
    let line = open.map?.[0];
    for (let c = 0; c < children.length; c++) {
      if (line !== undefined && (children[c].type === 'softbreak' || children[c].type === 'hardbreak')) line++;
      formatting += children[c].nesting;
      if (formatting > 0 || !children[c].content || !holdsMarker(children, c, true)) continue;
      const marker = parseGfmAlertMarker(children[c].content);
      if (marker) markers.push({ at: c, line, ...marker });
    }
    i += 2;
    if (!markers.length) {
      out.push(open, inline, close);
      continue;
    }

    // markdown-it merges consecutive lines into one paragraph. Keep the
    // original tokens for a single intact paragraph, including its maps.
    const paragraph = (start: number, end: number, marker?: typeof markers[number]) => {
      if (end < children.length && (children[end - 1]?.type === 'softbreak' || children[end - 1]?.type === 'hardbreak')) end--;
      if (end <= start) return;
      const whole = start === 0 && end === children.length;
      const part = whole ? children : children.slice(start, end);
      const first = whole ? open : Object.assign(new state.Token('paragraph_open', 'p', 1), { level: open.level });
      const text = whole ? inline : Object.assign(new state.Token('inline', '', 0), {
        children: part, level: inline.level, content: part.map(c => c.content).join(''),
      });
      const last = whole ? close : Object.assign(new state.Token('paragraph_close', 'p', -1), { level: close.level });
      if (marker) {
        let alert = quote;
        if (out[out.length - 1] !== quote) {
          const endQuote = new state.Token('blockquote_close', 'blockquote', -1);
          alert = new state.Token('blockquote_open', 'blockquote', 1);
          endQuote.level = alert.level = quote.level;
          endQuote.markup = alert.markup = '>';
          // For scroll sync, from the line recorded when we read the marker.
          alert.map = marker.line !== undefined && quote.map ? [marker.line, quote.map[1]] : quote.map;
          out.push(endQuote, alert);
        }
        alert.meta = { ...alert.meta, gfmAlertType: marker.type, gfmAlertTitle: gfmAlertTitle(marker.type) };
        part[marker.at - start].content = marker.rest;
        if (hideLabels && !marker.rest) {
          // Keep comments on a hidden label's line, without a leading
          // break or an empty paragraph before the body.
          const invisible = (child: Token) => child.type === 'text' && !child.content.trim()
            || child.type === 'html_inline' && /^<!--[\s\S]*-->$/.test(child.content.trim());
          let separator = marker.at - start + 1;
          while (part[separator] && invisible(part[separator])) separator++;
          if (part[separator]?.type === 'softbreak' || part[separator]?.type === 'hardbreak') part.splice(separator, 1);
          if (part.every(invisible)) first.hidden = last.hidden = true;
        }
      }
      out.push(first, text, last);
    };
    const firstAt = holdsMarker(children, markers[0].at) ? 0 : markers[0].at;
    if (firstAt > 0) paragraph(0, firstAt);
    for (let m = 0; m < markers.length; m++) {
      paragraph(m === 0 ? firstAt : markers[m].at, markers[m + 1]?.at ?? children.length, markers[m]);
    }
  }
  tokens.length = 0;
  pushAll(tokens, out);
}

/** A display equation's fence, as VS Code's math extension reads one */
const DISPLAY_MATH_FENCE = '$'.repeat(2);

/**
 * Core rule: the text after a display equation's closing fence on its
 * line, as import writes the text that goes on in the equation's paragraph,
 * in a paragraph after the equation, as text on the next line is, or at the
 * start of the paragraph on the next line, which goes on from it, as export
 * writes both in the equation's Word paragraph. VS Code's math extension's
 * block rule ends the equation at that fence and leaves the rest of the line
 * out, so the preview showed none of that text. A $ right after the fence
 * stays text, as export opens no inline math there, after the fence's $.
 * In passes over the tokens, each once, for a document of many equations.
 */
function displayMathTailRule(state: StateCore): void {
  const tokens = state.tokens;
  let lines: string[] | undefined;
  // The text after each equation's closing fence, by its token's index
  const tails = new Map<number, { text: string; closing: number }>();
  // The line the block after the token at hand starts on
  let nextStart = Infinity;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    const after = nextStart;
    if (token.map) nextStart = token.map[0];
    if (token.type !== 'math_block' || token.markup !== DISPLAY_MATH_FENCE || !token.map) continue;
    // Its last line, which holds the closing fence, where the rule found
    // one: not the opening fence's, which ends with it if it closes there,
    // nor one the block after it starts on, as where it found none
    const closing = token.map[1] - 1;
    if (closing <= token.map[0] || after <= closing) continue;
    lines ??= state.src.split('\n');
    const line = lines[closing] ?? '';
    const fence = line.indexOf(DISPLAY_MATH_FENCE);
    // At the line's start, after a list item's indent or a quote's >, as
    // import writes it; a line that ends with a fence holds the equation's
    // text before it
    if (fence === -1 || !/^[ \t>]*$/.test(line.slice(0, fence)) || line.trimEnd().endsWith(DISPLAY_MATH_FENCE)) continue;
    const rest = line.slice(fence + DISPLAY_MATH_FENCE.length);
    // Without the spaces before it, as a paragraph's line, but with those
    // after it, a line break's before a line that goes on from it
    const text = (rest.startsWith('$') ? '\\' : '') + rest.replace(/^[ \t]+/, '');
    if (text.trim()) tails.set(i, { text, closing });
  }
  if (tails.size === 0) return;
  // Whether each list's paragraphs are hidden, as a tight list's are, by
  // the list's token: the block each token at a level is in is the last
  // one opened at the level before it. From its paragraphs, or, in a list
  // of equations alone, as markdown-it reads one tight: with no blank line
  // between its items' blocks, nor at the end of one that another follows
  const openAt: Token[] = [];
  const tight = new Map<Token, boolean>();
  const blocks = new Map<Token, { end: number; loose: boolean }>();
  const blank = (line: number) => /^[ \t>]*$/.test(lines![line] ?? '');
  for (const token of tokens) {
    const item = openAt[token.level - 1];
    if (item?.type === 'list_item_open' && token.map && token.nesting !== -1) {
      const list = openAt[token.level - 2];
      if (token.type === 'paragraph_open') tight.set(list, token.hidden);
      const before = blocks.get(list);
      let loose = before?.loose ?? false;
      for (let line = before ? before.end - 1 : token.map[0]; !loose && line < token.map[0]; line++) loose = blank(line);
      blocks.set(list, { end: token.map[1], loose });
    }
    if (token.nesting === 1) openAt[token.level] = token;
  }
  const output: Token[] = [];
  openAt.length = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    output.push(token);
    if (token.nesting === 1) openAt[token.level] = token;
    const tail = tails.get(i);
    if (!tail) continue;
    const { text, closing } = tail;
    // The paragraph on the next line, which goes on from the text
    const next = tokens[i + 1];
    if (next?.type === 'paragraph_open' && next.map?.[0] === closing + 1 && tokens[i + 2]?.type === 'inline') {
      const inline = tokens[i + 2];
      inline.content = text + '\n' + inline.content;
      next.map = [closing, next.map[1]];
      if (inline.map) inline.map = [closing, inline.map[1]];
      continue;
    }
    const list = openAt[token.level - 2];
    const hidden = openAt[token.level - 1]?.type === 'list_item_open' && (tight.get(list) ?? !blocks.get(list)?.loose);
    const open = new state.Token('paragraph_open', 'p', 1);
    const inline = new state.Token('inline', '', 0);
    const close = new state.Token('paragraph_close', 'p', -1);
    open.map = inline.map = [closing, closing + 1];
    open.level = close.level = token.level;
    inline.level = token.level + 1;
    open.block = inline.block = close.block = true;
    open.hidden = close.hidden = hidden;
    inline.content = text.trim();
    inline.children = [];
    output.push(open, inline, close);
  }
  state.tokens = output;
}

function autolinkLiteralsRule(state: StateCore): void {
  const urlPattern = /https?:\/\/[^\s<]+/g;
  for (const blockToken of state.tokens) {
    if (blockToken.type !== 'inline' || !blockToken.children) continue;
    const nextChildren: Token[] = [];
    let insideLink = false;
    for (const child of blockToken.children) {
      if (child.type === 'link_open') {
        insideLink = true;
        nextChildren.push(child);
        continue;
      }
      if (child.type === 'link_close') {
        insideLink = false;
        nextChildren.push(child);
        continue;
      }
      if (insideLink || child.type !== 'text' || !urlPattern.test(child.content)) {
        urlPattern.lastIndex = 0;
        nextChildren.push(child);
        continue;
      }
      urlPattern.lastIndex = 0;
      let cursor = 0;
      let match: RegExpExecArray | null;
      while ((match = urlPattern.exec(child.content)) !== null) {
        const start = match.index;
        // When linkify is off, keep the same balanced parentheses as
        // export. Trim the sentence punctuation outside them.
        let length = match[0].length;
        let balance: number | undefined;
        while (length > 0 && /[).,!?;:]/.test(match[0][length - 1])) {
          if (match[0][length - 1] === ')') {
            balance ??= urlParenthesisBalance(match[0]);
            if (balance >= 0) break;
            balance++;
          }
          length--;
        }
        const url = match[0].slice(0, length);
        const end = start + length;
        if (start > cursor) {
          const textBefore = new state.Token('text', '', 0);
          textBefore.content = child.content.slice(cursor, start);
          nextChildren.push(textBefore);
        }
        const open = new state.Token('link_open', 'a', 1);
        open.attrSet('href', url);
        nextChildren.push(open);
        const text = new state.Token('text', '', 0);
        text.content = url;
        nextChildren.push(text);
        nextChildren.push(new state.Token('link_close', 'a', -1));
        cursor = end;
      }
      if (cursor < child.content.length) {
        const textAfter = new state.Token('text', '', 0);
        textAfter.content = child.content.slice(cursor);
        nextChildren.push(textAfter);
      }
    }
    blockToken.children = nextChildren;
  }
}

/** Core rule: detect GFM task list markers at list item starts and mark list_item_open tokens. */
function taskListRule(state: StateCore): void {
  // Each open list item, and whether its first block has gone by, as GFM
  // reads a box only at the start of an item's first paragraph
  const stack: Array<{ index: number; started: boolean }> = [];
  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (token.type === 'list_item_open') {
      stack.push({ index: i, started: false });
      continue;
    }
    if (token.type === 'list_item_close') {
      stack.pop();
      continue;
    }
    const item = stack[stack.length - 1];
    if (!item || item.started || token.nesting === -1 || token.type === 'inline') continue;
    item.started = true;
    const inline = state.tokens[i + 1];
    if (token.type !== 'paragraph_open' || inline?.type !== 'inline' || !inline.children) continue;

    const listItemOpen = state.tokens[item.index];
    if (listItemOpen.meta?.taskChecked !== undefined) continue;
    const children = inline.children;

    const firstTextIdx = children.findIndex(child => child.type === 'text' && child.content.length > 0);
    if (!holdsMarker(children, firstTextIdx)) continue;
    const firstText = children[firstTextIdx];
    const parsed = parseTaskListMarker(firstText.content);
    if (!parsed) continue;

    listItemOpen.meta = { ...(listItemOpen.meta || {}), taskChecked: parsed.checked };
    firstText.content = parsed.rest;
  }
}

interface CriticBreakSource {
  kind: CriticBreakKind;
  sourceOffset: number;
}

interface CriticHeadingBoundary {
  kind: CriticBreakKind;
  sourceOffset?: number;
  // For a paragraph break, the open of the innermost addition or deletion,
  // or substitution's old or new text, it is in, whose paragraph mark export
  // tracks as that change: as deleted in the old text, inserted in the new
  revision?: string;
}

/** The opens whose paragraph breaks export tracks as the paragraph mark's
 *  deletion or insertion (see CriticHeadingBoundary) */
const TRACKED_MARK_OPENS = new Set([
  'manuscript_markdown_addition_open',
  'manuscript_markdown_deletion_open',
  'manuscript_markdown_substitution_old_open',
  'manuscript_markdown_substitution_new_open',
]);

/** Record absolute inline-source offsets so nested payload breaks retain their original positions. */
function collectProtectedBreaks(content: string, sourceBase: number): CriticBreakSource[] {
  const breaks: CriticBreakSource[] = [];
  for (const match of iterateCriticBreaks(content)) {
    breaks.push({ kind: match.kind, sourceOffset: sourceBase + match.index });
  }
  return breaks;
}

/** Copy mutable token attributes and metadata before reusing a wrapper in another paragraph. */
function cloneInlineToken(state: StateCore, source: Token): Token {
  const clone = Object.assign(new state.Token(source.type, source.tag, source.nesting), source);
  clone.attrs = source.attrs?.map(([name, value]) => [name, value]) ?? null;
  clone.map = source.map ? [...source.map] : null;
  clone.meta = source.meta ? { ...source.meta } : null;
  return clone;
}

/** Create a matching closing token when a paragraph boundary interrupts an open inline wrapper. */
function closeTokenFor(state: StateCore, open: Token): Token {
  const type = open.type.endsWith('_open')
    ? open.type.slice(0, -'_open'.length) + '_close'
    : open.type;
  const close = new state.Token(type, open.tag, -1);
  close.level = open.level;
  close.markup = open.markup;
  close.block = open.block;
  close.hidden = open.hidden;
  return close;
}

function isEntirelyCriticKind(children: Token[], criticType: 'addition' | 'deletion'): boolean {
  const openType = 'manuscript_markdown_' + criticType + '_open';
  const closeType = 'manuscript_markdown_' + criticType + '_close';
  let depth = 0;
  for (const child of children) {
    if (depth === 0) {
      if (child.type !== openType || child.markup !== children[0].markup) return false;
      depth = 1;
      continue;
    }
    if (child.nesting === 1) depth++;
    if (child.nesting === -1) {
      depth--;
      if (depth === 0 && child.type !== closeType) return false;
    }
  }
  return depth === 0;
}

function isVisibleInlineToken(token: Token, content = token.content): boolean {
  // A range's marker, which writes nothing, or only a span's tag (see
  // commentRangeSpansRule)
  if (token.nesting !== 0 || token.type === 'softbreak' || token.type === 'hardbreak' || token.type === 'manuscript_markdown_range_marker') return false;
  if (token.type === 'text' || token.type === 'html_inline') return content.trim().length > 0;
  return true;
}

function hasHeadingContent(children: Token[], firstTextIndex: number, markerLength: number): boolean {
  for (let index = firstTextIndex; index < children.length; index++) {
    const token = children[index];
    if (token.type === 'softbreak' || token.type === 'hardbreak') return false;
    const content = index === firstTextIndex ? token.content.slice(markerLength) : token.content;
    if (isVisibleInlineToken(token, content)) return true;
  }
  return false;
}

function promoteFullParagraphCriticHeading(tokens: Token[], index: number): void {
  const paragraphOpen = tokens[index];
  const inline = tokens[index + 1];
  const paragraphClose = tokens[index + 2];
  if (paragraphOpen?.type !== 'paragraph_open' || inline?.type !== 'inline' ||
      paragraphClose?.type !== 'paragraph_close' || paragraphOpen.level !== 0 ||
      !inline.children) return;

  const children = inline.children;
  const first = children[0];
  const criticType = first?.type === 'manuscript_markdown_addition_open'
    ? 'addition'
    : first?.type === 'manuscript_markdown_deletion_open'
      ? 'deletion'
      : undefined;
  if (!criticType) return;

  const openMarker = first.markup;
  if (!inline.content.startsWith(openMarker)) return;
  const body = inline.content.slice(openMarker.length);
  const headingPrefix = matchCriticHeadingPrefix(body);
  if (!headingPrefix || !isEntirelyCriticKind(children, criticType)) return;

  const firstTextIndex = children.findIndex((child, childIndex) =>
    childIndex > 0 && child.type === 'text' && child.content.length > 0
  );
  const firstText = children[firstTextIndex];
  if (!firstText?.content.startsWith(headingPrefix.prefix)) return;
  if (!hasHeadingContent(children, firstTextIndex, headingPrefix.prefix.length)) return;
  firstText.content = firstText.content.slice(headingPrefix.prefix.length);
  if (!firstText.content) children.splice(firstTextIndex, 1);

  paragraphOpen.type = 'heading_open';
  paragraphOpen.tag = 'h' + headingPrefix.level;
  paragraphOpen.markup = headingPrefix.marker;
  paragraphClose.type = 'heading_close';
  paragraphClose.tag = 'h' + headingPrefix.level;
  paragraphClose.markup = headingPrefix.marker;
  inline.content = openMarker + body.slice(headingPrefix.prefix.length);
  inline.meta = {
    ...(inline.meta || {}),
    manuscriptCriticHeadingRemovedPrefix: headingPrefix.prefix.length,
  };
}

interface CriticHeadingSourceSegment {
  content: string;
  // Where it starts in the inline token's content it was split from
  start: number;
  startLineOffset: number;
  endLineOffset: number;
}

/** Map rendered block boundaries to source segments, counting both protected and ordinary newlines. */
function splitCriticHeadingSource(
  content: string,
  boundaries: CriticHeadingBoundary[],
  sourceOffsetAdjustment: number,
): CriticHeadingSourceSegment[] {
  const segments: CriticHeadingSourceSegment[] = [];
  let segmentStart = 0;
  let segmentStartLine = 0;
  let currentLine = 0;
  let boundaryIndex = 0;
  let sourceCursor = 0;
  for (const match of iterateCriticBreaks(content)) {
    currentLine += (content.slice(sourceCursor, match.index).match(/\n/g) ?? []).length;
    const boundary = boundaries[boundaryIndex];
    const expectedOffset = boundary?.sourceOffset === undefined
      ? undefined
      : boundary.sourceOffset - sourceOffsetAdjustment;
    const shouldSplit = boundary !== undefined && match.kind === boundary.kind &&
      (expectedOffset === undefined || match.index === expectedOffset);
    if (shouldSplit) {
      segments.push({
        content: content.slice(segmentStart, match.index),
        start: segmentStart,
        startLineOffset: segmentStartLine,
        endLineOffset: currentLine + 1,
      });
    }
    currentLine += match.lineCount;
    sourceCursor = match.index + match.length;
    if (shouldSplit) {
      segmentStart = match.index + match.length;
      segmentStartLine = currentLine;
      boundaryIndex++;
    }
  }
  if (boundaryIndex !== boundaries.length) return [];
  currentLine += (content.slice(sourceCursor).match(/\n/g) ?? []).length;
  segments.push({
    content: content.slice(segmentStart),
    start: segmentStart,
    startLineOffset: segmentStartLine,
    endLineOffset: currentLine + 1,
  });
  return segments;
}

interface CriticHeadingChildSplit {
  segments: Token[][];
  boundaries: CriticHeadingBoundary[];
  // How many wrappers each segment opens again at its start, those open at
  // the break before it
  reopened: number[];
}

type ActiveInlineWrapper =
  | { kind: 'token'; open: Token }
  | { kind: 'html'; open: Token; tag: string };

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function rawHtmlTag(token: Token): { kind: 'open' | 'close'; tag: string } | undefined {
  if (token.type !== 'html_inline' || isGfmDisallowedRawHtml(token.content)) return undefined;
  const close = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>$/.exec(token.content);
  if (close) return { kind: 'close', tag: close[1].toLowerCase() };
  const open = /^<([A-Za-z][A-Za-z0-9-]*)(?:\s|>)/.exec(token.content);
  if (!open || /\/\s*>$/.test(token.content)) return undefined;
  const tag = open[1].toLowerCase();
  return VOID_HTML_TAGS.has(tag) ? undefined : { kind: 'open', tag };
}

/** Whether a token is the start or end of a range's span (see
 *  commentRangeSpansRule) */
function isRangeSpan(token: Token): boolean {
  return token.type === 'manuscript_markdown_comment_range_open' || token.type === 'manuscript_markdown_comment_range_close';
}

/**
 * What an inline token does to the elements open around the tokens after
 * it, for the rules that close and open them again where a paragraph break
 * (see splitInlineChildrenAtCriticBreaks) or an element's end (see
 * nestCrossedElements) comes inside them: opens one, as a token that nests
 * or a raw HTML start tag but a void element's (see rawHtmlTag), or closes
 * one that `closes` matches, by its type or tag, and a range's span by its
 * ID too, or neither.
 */
function inlineWrapperStep(token: Token):
  { kind: 'open'; wrapper: ActiveInlineWrapper } | { kind: 'close'; closes: (wrapper: ActiveInlineWrapper) => boolean } | undefined {
  if (token.nesting === 1) return { kind: 'open', wrapper: { kind: 'token', open: token } };
  if (token.nesting === -1) {
    const openType = token.type.replace(/_close$/, '_open');
    return { kind: 'close', closes: wrapper => wrapper.kind === 'token' && wrapper.open.type === openType
      && (!isRangeSpan(token) || wrapper.open.meta?.id === token.meta?.id) };
  }
  const htmlTag = rawHtmlTag(token);
  if (htmlTag?.kind === 'open') return { kind: 'open', wrapper: { kind: 'html', open: token, tag: htmlTag.tag } };
  if (htmlTag?.kind === 'close') return { kind: 'close', closes: wrapper => wrapper.kind === 'html' && wrapper.tag === htmlTag.tag };
  return undefined;
}

/** The index in `stack` of the nearest element `closes` matches (see
 *  inlineWrapperStep), or -1 */
function closedWrapperIndex(stack: ActiveInlineWrapper[], closes: (wrapper: ActiveInlineWrapper) => boolean): number {
  let at = stack.length - 1;
  while (at >= 0 && !closes(stack[at])) at--;
  return at;
}

function closeActiveWrapper(state: StateCore, wrapper: ActiveInlineWrapper): Token {
  if (wrapper.kind === 'token') return closeTokenFor(state, wrapper.open);
  const close = cloneInlineToken(state, wrapper.open);
  close.content = '</' + wrapper.tag + '>';
  return close;
}

function reopenActiveWrapper(state: StateCore, wrapper: ActiveInlineWrapper): Token {
  return cloneInlineToken(state, wrapper.open);
}

/** Balance inline wrappers across protected paragraph boundaries and a heading's first line break. */
function splitInlineChildrenAtCriticBreaks(state: StateCore, inline: Token, isHeading: boolean): CriticHeadingChildSplit {
  const children = inline.children ?? [];
  const segments: Token[][] = [];
  const boundaries: CriticHeadingBoundary[] = [];
  const openStack: ActiveInlineWrapper[] = [];
  const reopened = [0];
  let segment: Token[] = [];
  let splitFirstLineBreak = isHeading;
  let afterParagraphBreak = false;
  for (let index = 0; index < children.length; index++) {
    const token = children[index];
    const next = children[index + 1];
    const sourceOffset = token.meta?.manuscriptCriticBreakSourceOffset;
    const isParagraphBreak = (token.type === 'hardbreak' || token.type === 'softbreak') &&
      next?.type === token.type && typeof sourceOffset === 'number' &&
      next.meta?.manuscriptCriticBreakSourceOffset === sourceOffset;
    const isLineBreak = token.type === 'softbreak' || (token.type === 'hardbreak' && !isParagraphBreak);
    const revision = openStack.slice().reverse().find(wrapper => wrapper.kind === 'token' &&
      TRACKED_MARK_OPENS.has(wrapper.open.type))?.open.type;
    const insideRevision = revision !== undefined;
    const shouldSplit = (isParagraphBreak && (isHeading || insideRevision)) ||
      (splitFirstLineBreak && isLineBreak) ||
      (afterParagraphBreak && isLineBreak && typeof sourceOffset === 'number');
    if (shouldSplit) {
      for (let stackIndex = openStack.length - 1; stackIndex >= 0; stackIndex--) {
        segment.push(closeActiveWrapper(state, openStack[stackIndex]));
      }
      segments.push(segment);
      segment = openStack.map(wrapper => reopenActiveWrapper(state, wrapper));
      reopened.push(openStack.length);
      boundaries.push({
        kind: isParagraphBreak ? 'paragraph' : 'line',
        sourceOffset: typeof sourceOffset === 'number' ? sourceOffset : undefined,
        revision: isParagraphBreak ? revision : undefined,
      });
      splitFirstLineBreak = false;
      // Extra blank lines form empty segments, which are omitted below. Keep
      // their source boundaries so the next paragraph's line map skips them.
      afterParagraphBreak = isParagraphBreak || afterParagraphBreak;
      if (isParagraphBreak) index++;
      continue;
    }

    afterParagraphBreak = false;
    segment.push(token);
    // An element's end closes its own start, which the next segment opens
    // again only while it's open, whatever opened inside it
    const step = inlineWrapperStep(token);
    if (step?.kind === 'open') {
      openStack.push(step.wrapper);
    } else if (step?.kind === 'close') {
      const at = closedWrapperIndex(openStack, step.closes);
      if (at !== -1) openStack.splice(at, 1);
    }
  }
  segments.push(segment);
  return { segments, boundaries, reopened };
}

/** Exclude wrapper and break tokens when deciding whether a segment is blank padding. */
function hasVisibleInlineContent(children: Token[]): boolean {
  return children.some(token => isVisibleInlineToken(token));
}

/** Mark a source map as original so later preview synchronization does not remap it twice. */
function setOriginalTokenMap(token: Token, map: [number, number]): void {
  token.map = map;
  token.meta = { ...(token.meta || {}), manuscriptMapIsOriginal: true };
}

/** Build a block with its original source map, omitting empty continuation segments. */
function createCriticBlockSegment(
  state: StateCore,
  headingTokens: [Token, Token, Token],
  children: Token[],
  sourceSegment: CriticHeadingSourceSegment,
  originalStart: number,
  isHeading: boolean,
  // How far on in the source the inline rules read the inline token's
  // content starts, as a heading's marker it lost (see splitCriticHeadingSource)
  sourceOffsetAdjustment: number,
): [Token, Token, Token] | undefined {
  if (!isHeading && !hasVisibleInlineContent(children)) return undefined;

  const [headingOpen, headingInline, headingClose] = headingTokens;
  const blockOpen = isHeading ? headingOpen : new state.Token('paragraph_open', 'p', 1);
  const blockInline = isHeading ? headingInline : new state.Token('inline', '', 0);
  const blockClose = isHeading ? headingClose : new state.Token('paragraph_close', 'p', -1);
  const blockLevel = headingOpen.level;
  blockOpen.level = blockLevel;
  blockOpen.block = true;
  blockInline.level = blockLevel + 1;
  blockInline.block = true;
  blockClose.level = blockLevel;
  blockClose.block = true;

  const segmentMap: [number, number] = [
    originalStart + sourceSegment.startLineOffset,
    originalStart + sourceSegment.endLineOffset,
  ];
  setOriginalTokenMap(blockOpen, segmentMap);
  setOriginalTokenMap(blockInline, segmentMap);
  blockInline.content = sourceSegment.content;
  blockInline.children = children;
  rebaseSourceOffsets(children, sourceOffsetAdjustment + sourceSegment.start);
  return [blockOpen, blockInline, blockClose];
}

/** Moves each source offset the inline rules gave a token, as in the
 *  content of the inline token it was parsed from, back by `by`, to where
 *  it is in the content of the segment splitCriticBlocksRule made of it: a
 *  cross-reference's or a note's reference's, which the language server
 *  finds it at, and a paragraph break's. A token reopened at a segment's
 *  start, a clone, has its own meta (see cloneInlineToken) */
function rebaseSourceOffsets(children: Token[] | null, by: number): void {
  if (by === 0) return;
  for (const token of children ?? []) {
    const meta = token.meta;
    if (meta) {
      if ((token.type === 'manuscript_cross_reference' || token.type === 'footnote_ref') && typeof meta.offset === 'number') meta.offset -= by;
      if (typeof meta.manuscriptCriticBreakSourceOffset === 'number') meta.manuscriptCriticBreakSourceOffset -= by;
      if (Array.isArray(meta.manuscriptCriticConsumedBreakSourceOffsets)) {
        meta.manuscriptCriticConsumedBreakSourceOffsets = meta.manuscriptCriticConsumedBreakSourceOffsets
          .map((offset: unknown) => typeof offset === 'number' ? offset - by : offset);
      }
    }
    rebaseSourceOffsets(token.children, by);
  }
}

/**
 * Each range's start or end, as Pass 2 of associateCommentsRule paired them,
 * in a segment createCriticBlockSegment omits, as the blank lines of
 * `{++{#1}a` and a blank line before `b` and another before `{/1}++}` make
 * one, moved to a segment it keeps, where the range covers the same text: a
 * start to the start of the kept segment after it, after the wrappers it
 * opens again, as the start was in them, and an end, or a range that starts
 * and ends in the segments omitted between two kept ones, which covers no
 * text, to the end of the kept segment before it, after the wrappers it
 * closes, as the span opens again before them in the paragraph after (see
 * commentRangeSpansRule). Where no segment is kept on that side, to the
 * other. As the segment went with its markers, a range lost its end, so its
 * span ended with its start's paragraph, or its start, so it had none.
 */
function keepRangeMarkers(segments: Token[][], kept: boolean[], reopened: number[]): void {
  const paired = (token: Token) => token.type === 'manuscript_markdown_range_marker'
    && (token.meta?.commentText !== undefined || token.meta?.start !== undefined);
  // The last kept segment before the omitted ones
  let before = -1;
  for (let index = 0; index < segments.length;) {
    if (kept[index]) {
      before = index++;
      continue;
    }
    // The omitted segments from here, and the kept one after them
    let after = index;
    while (after < segments.length && !kept[after]) after++;
    const markers = segments.slice(index, after).flat().filter(paired);
    const omitted = new Set(markers);
    const forward = markers.filter(marker => marker.meta.type === 'start' && !omitted.has(marker.meta.end));
    if (after < segments.length) spliceAll(segments[after], reopened[after], 0, before === -1 ? markers : forward);
    if (before !== -1) pushAll(segments[before], after < segments.length ? markers.filter(marker => !forward.includes(marker)) : markers);
    index = after;
  }
}

function promoteCriticHeadingsRule(state: StateCore): void {
  if (!state.src.includes('{++#') && !state.src.includes('{--#')) return;
  const tokens = state.tokens;
  for (let index = 0; index < tokens.length - 2; index++) {
    promoteFullParagraphCriticHeading(tokens, index);
  }
}

/** Restore paragraph boundaries hidden from block parsing by CriticMarkup placeholders. */
function splitCriticBlocksRule(state: StateCore): void {
  if (!hasCriticBreak(state.src)) return;
  const tokens = state.tokens;
  let rewritten: Token[] | undefined;
  for (let index = 0; index < tokens.length; index++) {
    const headingOpen = tokens[index];
    const inline = tokens[index + 1];
    const headingClose = tokens[index + 2];
    const isHeading = headingOpen?.type === 'heading_open';
    if ((!isHeading && headingOpen?.type !== 'paragraph_open') || inline?.type !== 'inline' ||
        headingClose?.type !== (isHeading ? 'heading_close' : 'paragraph_close') ||
        !hasCriticBreak(inline.content)) {
      if (rewritten) rewritten.push(headingOpen);
      continue;
    }

    const childSplit = splitInlineChildrenAtCriticBreaks(state, inline, isHeading);
    const childSegments = childSplit.segments;
    if (childSegments.length < 2 || (!isHeading && !childSegments.some(hasVisibleInlineContent))) {
      if (rewritten) rewritten.push(headingOpen);
      continue;
    }
    const removedPrefix = inline.meta?.manuscriptCriticHeadingRemovedPrefix;
    const sourceOffsetAdjustment = typeof removedPrefix === 'number' ? removedPrefix : 0;
    const sourceSegments = splitCriticHeadingSource(
      inline.content,
      childSplit.boundaries,
      sourceOffsetAdjustment,
    );
    if (sourceSegments.length !== childSegments.length) {
      if (rewritten) rewritten.push(headingOpen);
      continue;
    }

    if (!rewritten) rewritten = tokens.slice(0, index);
    const lineMap = getPreviewEnvironment(state).lineMap;
    const originalStart = inline.map ? (lineMap?.remap(inline.map[0]) ?? inline.map[0]) : 0;
    const headingTokens: [Token, Token, Token] = [headingOpen, inline, headingClose];
    keepRangeMarkers(childSegments, childSegments.map((children, segmentIndex) => (isHeading && segmentIndex === 0) || hasVisibleInlineContent(children)), childSplit.reopened);
    // The last paragraph kept, and where it ends
    let kept: { close: Token; index: number } | undefined;
    // The marks from the paragraph kept last to the block after it, before
    // `end`, for joinParagraphsAtDroppedMarks: as export writes them, those
    // of the paragraph breaks between, the ones omitted with their empty
    // paragraphs too. Export tracks those after the last text in the
    // block as well, so they join it to the block after
    const markUntil = (end: number) => {
      if (!kept || kept.index >= end) return;
      kept.close.meta = {
        ...(kept.close.meta || {}),
        manuscriptParagraphMarks: childSplit.boundaries.slice(kept.index, end)
          .filter(boundary => boundary.kind === 'paragraph').map(boundary => boundary.revision),
      };
    };
    for (let segmentIndex = 0; segmentIndex < childSegments.length; segmentIndex++) {
      const segment = createCriticBlockSegment(
        state,
        headingTokens,
        childSegments[segmentIndex],
        sourceSegments[segmentIndex],
        originalStart,
        isHeading && segmentIndex === 0,
        sourceOffsetAdjustment,
      );
      if (!segment) continue;
      // Export reads a line end in a change in a heading as the heading's
      if (isHeading && segmentIndex === 1 && childSplit.boundaries[0].kind === 'line') segment[0].meta = { ...segment[0].meta, manuscriptHeadingLine: true };
      markUntil(segmentIndex);
      kept = segment[0].type === 'paragraph_open' ? { close: segment[2], index: segmentIndex } : undefined;
      // eslint-disable-next-line no-restricted-syntax -- a segment's three tokens
      rewritten.push(...segment);
    }
    markUntil(childSegments.length - 1);
    index += 2;
  }
  if (rewritten) state.tokens = rewritten;
}

/**
 * Defines a Manuscript Markdown pattern configuration
 */
interface manuscriptMarkdownPattern {
  name: string;           // Pattern identifier (e.g., 'addition', 'deletion')
  regex: RegExp;          // Regular expression to match the pattern
  cssClass: string;       // CSS class to apply to rendered HTML
  htmlTag: string;        // HTML tag to use for wrapping content
}

/**
 * Pattern configurations for all five Manuscript Markdown types
 * Note: Using .*? instead of .+? to allow empty patterns
 */
const patterns: manuscriptMarkdownPattern[] = [
  { 
    name: 'addition', 
    regex: /\{\+\+(.*?)\+\+\}/gs, 
    cssClass: 'manuscript-markdown-addition', 
    htmlTag: 'ins' 
  },
  { 
    name: 'deletion', 
    regex: /\{--(.*?)--\}/gs, 
    cssClass: 'manuscript-markdown-deletion', 
    htmlTag: 'del' 
  },
  { 
    name: 'substitution', 
    regex: /\{~~(.*?)~>(.*?)~~\}/gs, 
    cssClass: 'manuscript-markdown-substitution', 
    htmlTag: 'span' 
  },
  { 
    name: 'comment', 
    regex: /\{>>(.*?)<<\}/gs, 
    cssClass: 'manuscript-markdown-comment', 
    htmlTag: 'span' 
  },
  { 
    name: 'highlight', 
    regex: /\{==(.*?)==\}/gs, 
    cssClass: 'manuscript-markdown-highlight', 
    htmlTag: 'mark' 
  }
];

/**
 * Helper function to add parsed inline content tokens to the state
 * @param state - The inline parsing state
 * @param content - The content to parse
 */
function inlineSourceOffset(state: StateInline, localOffset: number): number {
  const env = state.env as PreviewEnvironment;
  const base = env.manuscriptInlineSourceBase;
  return (typeof base === 'number' ? base : 0) + localOffset;
}

function pushParsedInlineTokens(state: StateInline, childTokens: Token[]): void {
  for (const childToken of childTokens) {
    const token = state.push(childToken.type, childToken.tag, childToken.nesting);
    token.content = childToken.content;
    token.markup = childToken.markup;
    token.meta = childToken.meta ? { ...childToken.meta } : null;
    if (childToken.attrs) {
      for (const [key, value] of childToken.attrs) {
        token.attrSet(key, value);
      }
    }
    if (childToken.children) token.children = childToken.children;
  }
}

function setCriticBreakSourceOffset(token: Token, sourceOffset: number | undefined): void {
  if (sourceOffset === undefined) return;
  token.meta = { ...(token.meta || {}), manuscriptCriticBreakSourceOffset: sourceOffset };
}

/** The most CriticMarkup bodies nested, each read as Markdown (see addInlineContent) */
const MAX_INLINE_DEPTH = 32;

function addInlineContent(state: StateInline, content: string, sourceStart?: number, inLink = false): void {
  // Handle empty content - no tokens to add
  if (content.length === 0) {
    return;
  }

  // Parse the entire body before expanding protected paragraph breaks. Splitting
  // the source first would prevent delimiters that cross a blank line (such as
  // nested CriticMarkup or emphasis) from matching.
  const childTokens: Token[] = [];
  const env = state.env as PreviewEnvironment;
  // A body nested deeper than any author writes is its text: each level
  // parses its body again, so {>> nested thousands deep took gigabytes
  const depth = env.manuscriptInlineDepth ?? 0;
  if (depth >= MAX_INLINE_DEPTH) {
    state.push('text', '', 0).content = content;
    return;
  }
  const previousSourceBase = env.manuscriptInlineSourceBase;
  const nestedSourceBase = sourceStart ?? inlineSourceOffset(state, 0);
  if (sourceStart !== undefined) env.manuscriptInlineSourceBase = sourceStart;
  env.manuscriptInlineDepth = depth + 1;
  const previousInLinkText = env.inLinkText;
  // With `inLink`, the text is read at the state's linkLevel, which goes down
  // where a link ends in it
  if (!inLink) env.inLinkText = inLinkText(state);
  try {
    if (inLink) {
      // In a link around it, as a format highlight's text, where export reads
      // it so too (see coloredHighlightRule in md-to-docx.ts): as
      // md.inline.parse would, but where a URL or a cross-reference is the
      // link's text
      const inner = new state.md.inline.State(content, state.md, state.env, childTokens);
      // markdown-it's types leave out linkLevel, which linkify reads
      type LinkState = StateInline & { linkLevel: number };
      (inner as LinkState).linkLevel = (state as LinkState).linkLevel;
      state.md.inline.tokenize(inner);
      for (const rule of state.md.inline.ruler2.getRules('')) rule(inner);
    } else {
      const references = referencesInChange(content, state.env.references);
      const inner = references === state.env.references ? state.env : { ...state.env, references };
      state.md.inline.parse(content, state.md, inner, childTokens);
    }
  } finally {
    env.inLinkText = previousInLinkText;
    if (previousSourceBase === undefined) delete env.manuscriptInlineSourceBase;
    else env.manuscriptInlineSourceBase = previousSourceBase;
    if (depth === 0) delete env.manuscriptInlineDepth;
    else env.manuscriptInlineDepth = depth;
  }

  const protectedBreaks = collectProtectedBreaks(content, nestedSourceBase);
  if (protectedBreaks.length === 0) {
    pushParsedInlineTokens(state, childTokens);
    return;
  }
  let protectedBreakIndex = 0;
  const claimProtectedBreak = (kind: CriticBreakKind): CriticBreakSource | undefined => {
    for (; protectedBreakIndex < protectedBreaks.length; protectedBreakIndex++) {
      const candidate = protectedBreaks[protectedBreakIndex];
      if (candidate.kind !== kind) continue;
      protectedBreakIndex++;
      return candidate;
    }
    return undefined;
  };
  const claimThroughSourceOffset = (sourceOffset: number): void => {
    while (protectedBreakIndex < protectedBreaks.length &&
        protectedBreaks[protectedBreakIndex].sourceOffset <= sourceOffset) {
      protectedBreakIndex++;
    }
  };
  const claimTokenBreak = (token: Token): void => {
    const sourceOffsets = token.meta?.manuscriptCriticConsumedBreakSourceOffsets;
    if (Array.isArray(sourceOffsets)) {
      for (const sourceOffset of sourceOffsets) {
        if (typeof sourceOffset === 'number') claimThroughSourceOffset(sourceOffset);
      }
      return;
    }
    const ownSourceOffset = token.meta?.manuscriptCriticBreakSourceOffset;
    if (typeof ownSourceOffset === 'number') claimThroughSourceOffset(ownSourceOffset);
  };
  const claimContentBreaks = (tokenContent: string): void => {
    for (const match of iterateCriticBreaks(tokenContent)) {
      claimProtectedBreak(match.kind);
    }
  };

  const expandParagraphBreaks = (tokens: Token[]): Token[] => {
    const expanded: Token[] = [];
    for (const token of tokens) {
      claimTokenBreak(token);
      const hasChildren = token.children !== null && token.children !== undefined;
      if (token.children) {
        token.children = expandParagraphBreaks(token.children);
      }

      if (token.type === 'text' && hasCriticBreak(token.content)) {
        let textStart = 0;
        for (const match of iterateCriticBreaks(token.content)) {
          if (match.index > textStart) {
            const textToken = new state.Token('text', '', 0);
            textToken.content = token.content.slice(textStart, match.index);
            expanded.push(textToken);
          }
          const sourceBreak = claimProtectedBreak(match.kind);
          const tokenType = match.kind === 'paragraph' ? 'hardbreak' : 'softbreak';
          for (let count = 0; count < match.lineCount; count++) {
            const breakToken = new state.Token(tokenType, 'br', 0);
            setCriticBreakSourceOffset(breakToken, sourceBreak?.sourceOffset);
            expanded.push(breakToken);
          }
          textStart = match.index + match.length;
        }
        if (textStart < token.content.length) {
          const textToken = new state.Token('text', '', 0);
          textToken.content = token.content.slice(textStart);
          expanded.push(textToken);
        }
        continue;
      }

      // Code and other opaque inline tokens do not expose their content as text
      // children, but the implementation placeholder must never reach HTML.
      if (hasCriticBreak(token.content)) {
        if (!hasChildren) claimContentBreaks(token.content);
        token.content = token.type === 'code_inline'
          ? token.content.split(PARA_PLACEHOLDER).join(' ').split(LINE_PLACEHOLDER).join(' ')
          : restoreCriticLineBreaks(token.content);
      }
      expanded.push(token);
    }
    return expanded;
  };

  pushParsedInlineTokens(state, expandParagraphBreaks(childTokens));
}

function pushInlineMathToken(state: StateInline, content: string, hasBefore = false, hasAfter = false): void {
  if (!content) return;
  const token = state.push('math_inline', 'math', 0);
  token.markup = '$';
  token.meta = { ...(token.meta || {}), manuscriptMathSource: content };
  // KaTeX classifies a leading/trailing binary operator as unary when an
  // equation is split across several tokens. Invisible empty groups retain
  // the original operator spacing at CriticMarkup boundaries.
  token.content = (hasBefore ? '{}' : '') + content + (hasAfter ? '{}' : '');
}

function pushCriticMathParts(state: StateInline, parts: CriticMathPart[]): void {
  const hasVisibleMath = (part: CriticMathPart): boolean => {
    if (part.type === 'comment') return false;
    if (part.type === 'substitution') return part.oldContent.length > 0 || part.newContent.length > 0;
    return part.content.length > 0;
  };

  let remainingVisible = parts.reduce((count, part) => count + (hasVisibleMath(part) ? 1 : 0), 0);
  let hasBefore = false;
  for (const part of parts) {
    const partIsVisible = hasVisibleMath(part);
    if (partIsVisible) remainingVisible--;
    const hasAfter = remainingVisible > 0;
    if (part.type === 'math') {
      pushInlineMathToken(state, part.content, hasBefore, hasAfter);
      if (partIsVisible) hasBefore = true;
      continue;
    }

    if (part.type === 'comment') {
      const tokenOpen = state.push('manuscript_markdown_comment_open', 'span', 1);
      tokenOpen.attrSet('class', 'manuscript-markdown-comment');
      tokenOpen.meta = { commentText: commentTooltipText(part.content) };
      addInlineContent(state, part.content);
      state.push('manuscript_markdown_comment_close', 'span', -1);
      continue;
    }

    if (part.type === 'substitution') {
      const tokenOpen = state.push('manuscript_markdown_substitution_open', 'span', 1);
      tokenOpen.attrSet('class', 'manuscript-markdown-substitution');
      const oldOpen = state.push('manuscript_markdown_substitution_old_open', 'del', 1);
      oldOpen.attrSet('class', 'manuscript-markdown-deletion');
      pushInlineMathToken(state, part.oldContent, hasBefore, hasAfter);
      state.push('manuscript_markdown_substitution_old_close', 'del', -1);
      const newOpen = state.push('manuscript_markdown_substitution_new_open', 'ins', 1);
      newOpen.attrSet('class', 'manuscript-markdown-addition');
      pushInlineMathToken(state, part.newContent, hasBefore, hasAfter);
      state.push('manuscript_markdown_substitution_new_close', 'ins', -1);
      state.push('manuscript_markdown_substitution_close', 'span', -1);
      if (partIsVisible) hasBefore = true;
      continue;
    }

    const tokenType = part.type === 'addition'
      ? 'addition'
      : part.type === 'deletion'
        ? 'deletion'
        : 'highlight';
    const tag = part.type === 'addition' ? 'ins' : part.type === 'deletion' ? 'del' : 'mark';
    const tokenOpen = state.push('manuscript_markdown_' + tokenType + '_open', tag, 1);
    tokenOpen.attrSet('class', 'manuscript-markdown-' + tokenType);
    pushInlineMathToken(state, part.content, hasBefore, hasAfter);
    state.push('manuscript_markdown_' + tokenType + '_close', tag, -1);
    if (partIsVisible) hasBefore = true;
  }
}

/** Parse CriticMarkup inside a single-dollar inline equation before VS Code's math rule consumes it. */
function parseCriticMarkupInInlineMath(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  // A display equation's $$, which this rule leaves, before its close is
  // looked for: of text of runs of three, with no run of two to close one,
  // each run's last two looked to the end of the text, quadratic in them
  if (state.src.charCodeAt(start + 1) === 0x24) return false;
  const match = findDollarMathAt(state.src, start);
  if (!match) return false;
  if (match.kind !== 'math') {
    // The DOCX parser leaves this opening dollar literal. Consume it here as
    // text so VS Code's later, more permissive math rule cannot swallow a
    // following Critic span or pair it with another currency amount, or
    // with a dollar in code.
    if (!silent) state.pending += '$';
    state.pos = start + 1;
    return true;
  }
  if (match.delimiterLength !== 1) return false;

  const mathContent = state.src.slice(match.contentStart, match.contentEnd);
  const parts = splitCriticMarkupInMath(mathContent);
  if (!parts) return false;
  if (!silent) {
    if (state.pending) state.pushPending();
    const firstTokenIndex = state.tokens.length;
    pushCriticMathParts(state, parts);
    const consumedBreakSourceOffsets = collectProtectedBreaks(
      mathContent,
      inlineSourceOffset(state, match.contentStart),
    ).map(sourceBreak => sourceBreak.sourceOffset);
    const firstToken = state.tokens[firstTokenIndex];
    if (firstToken && consumedBreakSourceOffsets.length > 0) {
      firstToken.meta = {
        ...(firstToken.meta || {}),
        manuscriptCriticConsumedBreakSourceOffsets: consumedBreakSourceOffsets,
      };
    }
  }
  state.pos = match.end;
  return true;
}

/** A citation, as export reads one (see citationEnd), as the text export
 *  takes it for: its keys and locators as they are, and each prefix with
 *  its escapes decoded, so a tag, emphasis or CriticMarkup in one shows as
 *  written, as in Word, not as HTML or formatting */
function citationRule(state: StateInline, silent: boolean): boolean {
  // Not where markdown-it scans a link's label, which it alone does
  // silently, and which a token that takes a [ in it ends: a link around a
  // citation stays a link
  const start = state.pos;
  const end = citationSpanAt(state, start, silent, false);
  if (end === -1) return false;
  // With the line breaks CriticMarkup protected in it, before which a key
  // starts as after a space
  const items = restoreCriticLineBreaks(state.src.slice(start + 1, end)).split(';').map(item => {
    const key = CITATION_ITEM_START_RE.exec(item);
    return key ? citationPrefixText(state, item.slice(0, key.index)) + item.slice(key.index) : item;
  });
  // Text once the rules that read text tokens, as linkify, have run (see
  // manuscript_citation_text)
  const token = state.push('manuscript_citation', '', 0);
  token.content = '[' + items.join(';') + ']';
  // Its keys, locators and prefixes, as export reads them, which the
  // citations rule renders as export does (see manuscript_citations)
  token.meta = { manuscriptCitation: readCitationCluster(state, restoreCriticLineBreaks(state.src.slice(start + 1, end))) };
  // The line breaks CriticMarkup protected in it, which its text no longer
  // holds, for the source lines after it (see addInlineContent)
  const consumedBreakSourceOffsets = collectProtectedBreaks(state.src.slice(start, end + 1), inlineSourceOffset(state, start))
    .map(sourceBreak => sourceBreak.sourceOffset);
  if (consumedBreakSourceOffsets.length > 0) token.meta.manuscriptCriticConsumedBreakSourceOffsets = consumedBreakSourceOffsets;
  state.pos = end + 1;
  return true;
}

/** A value's shortcode, as export reads one (see valueSpanAt), which
 *  shows the value its file gives (see values.ts), or text nearly one
 *  (see valueNearMissAt), shown as text marked with why it isn't, or a
 *  page break's (see pageBreaksRule) */
function valueRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const span = valueSpanAt(state.src, start, state.posMax);
  if (!span) {
    const breakEnd = pageBreakEnd(state.src, start, state.posMax);
    const nearMiss: ValueNearMiss | undefined = breakEnd !== undefined ? { end: breakEnd, message: PAGE_BREAK_PROBLEM } : valueNearMissAt(state.src, start, state.posMax);
    if (!nearMiss) return false;
    if (!silent) {
      const token = state.push('manuscript_value', '', 0);
      token.content = state.src.slice(start, nearMiss.end);
      token.meta = { offset: inlineSourceOffset(state, start), problem: nearMiss.message, fix: nearMiss.fix, title: nearMiss.message, ...(breakEnd !== undefined ? { pageBreak: true } : {}) };
    }
    state.pos = nearMiss.end;
    return true;
  }
  if (!silent) {
    const token = state.push('manuscript_value', '', 0);
    token.content = state.src.slice(start, span.end);
    // What it shows, read here, from the parse's environment, as the host
    // renders with another (see manuscript_markdown_preprocess)
    const values = (state.env as PreviewEnvironment | undefined)?.values;
    const { text, source, warnings, missing, unread } = resolveValue(values, span.key, span.options, span.shortcode);
    token.meta = {
      shortcode: span.shortcode, key: span.key, options: span.options, offset: inlineSourceOffset(state, start), shown: text,
      title: missing ? (unread?.message ?? warnings[0]).replace('`' + span.key + '`', span.key).replace(', so it shows its shortcode.', '')
        : warnings.length ? warnings.join(' ')
        : span.key + (source ? ' — ' + source.file.split(/[\\/]/).pop() + placeInFile(source) : ''),
    };
  }
  state.pos = span.end;
  return true;
}

/** Whether `html`, an HTML tag in a paragraph, is one export reads as
 *  formatting and not as text (see applyFormatTag in md-to-docx-parse.ts),
 *  given the names of those open, which it adds to or takes from */
function formatTagShowsNothing(html: string, openTags: string[]): boolean {
  const tag = HTML_FORMAT_TAG_RE.exec(html);
  if (!tag) return false;
  const name = tag[2].toLowerCase();
  if (!tag[1]) return openTags.push(name) > 0;
  const at = openTags.lastIndexOf(name);
  if (at !== -1) openTags.splice(at, 1);
  return at !== -1;
}

/** Makes the page break's shortcode in each paragraph at the top level that
 *  shows nothing else a page break, where export does (see markPageBreaks
 *  in md-to-docx-parse.ts). The others stay text, marked with why. */
function pageBreaksRule(state: StateCore): void {
  for (const [index, open] of state.tokens.entries()) {
    const children = state.tokens[index + 1]?.children;
    if (open.type !== 'paragraph_open' || open.level !== 0 || open.meta?.manuscriptHeadingLine || !children) continue;
    const breaks = children.filter(child => child.type === 'manuscript_value' && child.meta?.pageBreak);
    if (breaks.length !== 1) continue;
    // A change's, a highlight's and a comment's own tokens, in which a
    // comment's text is, show nothing of the document's
    let inComment = 0;
    // The formatting tags open, as one closing none is text to export, in
    // the paragraph and in each change or highlight open in it, whose text
    // is read apart, and in which an HTML comment is text too
    const openTags: string[][] = [[]];
    // The sides of the substitution open that hold anything: one with an
    // empty side is a change of the other, as export reads it
    let sides = 0;
    const alone = children.every((child, k) => {
      if (child.type === 'manuscript_markdown_comment_open') inComment++;
      else if (child.type === 'manuscript_markdown_comment_close') inComment--;
      if (child.type === 'manuscript_markdown_substitution_open') sides = 0;
      if (/^manuscript_markdown_substitution_(?:old|new)_open$/.test(child.type)
          && (child.meta?.manuscriptHeldComment || children[k + 1]?.type !== child.type.replace('_open', '_close'))) sides++;
      if (sides > 1 || child.type === 'manuscript_markdown_substitution_close' && sides === 0) return false;
      const change = /^manuscript_markdown_(?:addition|deletion|highlight|substitution_old|substitution_new)_(open|close)$/.exec(child.type);
      if (change?.[1] === 'open') openTags.push([]);
      else if (change && openTags.length > 1) openTags.pop();
      return inComment > 0 || child === breaks[0] || child.type === 'softbreak' || child.type === 'hardbreak'
        || (child.type === 'text' || child.type === 'text_special') && /^[ \t\r\n]*$/.test(child.content)
        || child.type === 'html_inline' && (child.content.startsWith('<!--') ? openTags.length === 1 : formatTagShowsNothing(child.content, openTags[openTags.length - 1]))
        || /^(?:strong|em|s|link)_(?:open|close)$/.test(child.type)
        || child.type.startsWith('manuscript_markdown_');
    });
    if (alone) breaks[0].type = 'manuscript_page_break';
  }
}

/** A cross-reference, as export reads one (see crossRefAt), which shows
 *  its figure's or table's title and number once captionsRule numbers
 *  them, or a citation's brackets with one in them, which are their text,
 *  as in Word */
function crossRefRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  // As a citation, none where markdown-it scans a link's label
  const ref = crossRefSpanAt(state, start, silent);
  if (!ref) return false;
  if (!silent) {
    const token = state.push('manuscript_cross_reference', '', 0);
    const source = restoreCriticLineBreaks(state.src.slice(start, ref.end));
    token.content = ref.form === 'literal' ? state.md.utils.unescapeAll(source).replace(/\r\n?|\n/g, ' ') : source;
    // Its source and where it starts in its inline token's text, by which
    // the language server finds it in the document (see crossref-language.ts)
    token.meta = { key: ref.key, form: ref.form, source, offset: inlineSourceOffset(state, start) };
    const consumedBreakSourceOffsets = collectProtectedBreaks(state.src.slice(start, ref.end), inlineSourceOffset(state, start))
      .map(sourceBreak => sourceBreak.sourceOffset);
    if (consumedBreakSourceOffsets.length > 0) token.meta.manuscriptCriticConsumedBreakSourceOffsets = consumedBreakSourceOffsets;
  }
  state.pos = ref.end;
  return true;
}

/**
 * Inline rule for ==highlight== patterns (not CriticMarkup), where
 * formatHighlightAt reads one
 * @param state - The inline parsing state
 * @param silent - Whether to only check without creating tokens
 * @returns true if a pattern was found and processed
 */
function parseFormatHighlight(state: StateInline, silent: boolean): boolean {
  const span = formatHighlightAt(state, state.pos);
  if (!span) return false;
  if (!silent) {
    const resolveDefaultColor = (): string => {
      const color = getDefaultHighlightColor();
      return VALID_COLOR_IDS.includes(color) ? color : 'yellow';
    };
    // The color it names, or else, for one it doesn't know or none, the
    // configured default, which is the stylesheet's own where it's yellow
    const named = span.color !== undefined && VALID_COLOR_IDS.includes(span.color);
    const color = named ? span.color! : resolveDefaultColor();
    const tokenOpen = state.push('manuscript_markdown_format_highlight_open', 'mark', 1);
    tokenOpen.attrSet('class', named || color !== 'yellow'
      ? 'manuscript-markdown-format-highlight manuscript-markdown-highlight-' + color
      : 'manuscript-markdown-format-highlight');
    // Add parsed inline content to allow nested Markdown processing
    addInlineContent(state, state.src.slice(span.contentStart, span.contentEnd), inlineSourceOffset(state, span.contentStart), true);
    state.push('manuscript_markdown_format_highlight_close', 'mark', -1);
  }
  state.pos = span.end;
  return true;
}

/** The tokens of a CriticMarkup span whose text is parsed inline, by kind */
const CRITIC_SPAN_TOKENS = {
  addition: { name: 'addition', tag: 'ins', cssClass: 'manuscript-markdown-addition' },
  deletion: { name: 'deletion', tag: 'del', cssClass: 'manuscript-markdown-deletion' },
  highlight: { name: 'highlight', tag: 'mark', cssClass: 'manuscript-markdown-highlight' },
} as const;

/**
 * Inline rule function that reads Manuscript Markdown's CriticMarkup spans,
 * range markers and comments, where criticSpanAt reads one, and creates tokens
 * @param state - The inline parsing state
 * @param silent - Whether to only check without creating tokens
 * @returns true if a pattern was found and processed
 */
function parseManuscriptMarkdown(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const src = state.src;
  const span = criticSpanAt(state, start);
  if (!span) return false;
  state.pos = span.end;
  if (silent) return true;

  switch (span.kind) {
    case 'addition':
    case 'deletion':
    case 'highlight': {
      const { name, tag, cssClass } = CRITIC_SPAN_TOKENS[span.kind];
      const tokenOpen = state.push('manuscript_markdown_' + name + '_open', tag, 1);
      tokenOpen.attrSet('class', cssClass);
      tokenOpen.markup = src.slice(start, span.contentStart);
      // Add parsed inline content to allow nested Markdown processing
      addInlineContent(state, src.slice(span.contentStart, span.contentEnd), inlineSourceOffset(state, span.contentStart));
      state.push('manuscript_markdown_' + name + '_close', tag, -1);
      break;
    }
    case 'substitution': {
      const tokenOpen = state.push('manuscript_markdown_substitution_open', 'span', 1);
      tokenOpen.attrSet('class', 'manuscript-markdown-substitution');

      // Old text with deletion styling
      const tokenOldOpen = state.push('manuscript_markdown_substitution_old_open', 'del', 1);
      tokenOldOpen.attrSet('class', 'manuscript-markdown-deletion');
      addInlineContent(state, src.slice(span.contentStart, span.separator), inlineSourceOffset(state, span.contentStart));
      state.push('manuscript_markdown_substitution_old_close', 'del', -1);

      // New text with addition styling
      const tokenNewOpen = state.push('manuscript_markdown_substitution_new_open', 'ins', 1);
      tokenNewOpen.attrSet('class', 'manuscript-markdown-addition');
      addInlineContent(state, src.slice(span.separator + 2, span.contentEnd), inlineSourceOffset(state, span.separator + 2));
      state.push('manuscript_markdown_substitution_new_close', 'ins', -1);

      state.push('manuscript_markdown_substitution_close', 'span', -1);
      break;
    }
    case 'comment': {
      // {>>text<<}, or {#id>>text<<}, the body of the comment whose range
      // {#id} and {/id} mark
      const content = src.slice(span.contentStart, span.contentEnd);
      const tokenOpen = state.push('manuscript_markdown_comment_open', 'span', 1);
      tokenOpen.attrSet('class', 'manuscript-markdown-comment');
      const commentText = commentTooltipText(restoreCriticLineBreaks(content));
      tokenOpen.meta = { ...(span.id === undefined ? {} : { id: span.id }), commentText, ...(span.resolved ? { resolved: true } : {}) };
      // Add parsed inline content to allow nested Markdown processing
      addInlineContent(state, content, inlineSourceOffset(state, span.contentStart));
      state.push('manuscript_markdown_comment_close', 'span', -1);
      break;
    }
    case 'range_start':
    case 'range_end': {
      // A caption's label marks no range (see criticSpanAt), its ID one no
      // comment has, which shows nothing
      const token = state.push('manuscript_markdown_range_marker', 'span', 0);
      token.attrSet('class', 'manuscript-markdown-range-marker');
      token.meta = { id: span.id, type: span.kind === 'range_start' ? 'start' : 'end' };
      break;
    }
  }
  return true;
}

/** Check if a token type is a CriticMarkup or format highlight close token */
function isCriticMarkupClose(type: string): boolean {
  return type === 'manuscript_markdown_highlight_close' ||
    type === 'manuscript_markdown_addition_close' ||
    type === 'manuscript_markdown_deletion_close' ||
    type === 'manuscript_markdown_substitution_close' ||
    type === 'manuscript_markdown_format_highlight_close';
}

/** Find the index of the matching open token in an array, searching backwards from closeIdx */
function findMatchingOpenIdx(tokens: Token[], closeIdx: number): number {
  const closeType = tokens[closeIdx].type;
  const openType = closeType.replace('_close', '_open');
  let depth = 1;
  for (let i = closeIdx - 1; i >= 0; i--) {
    if (tokens[i].type === closeType) depth++;
    if (tokens[i].type === openType) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The index of the comment_close of the comment_open at `open` in
 *  `children`, past those of the comments in it, or the last index where
 *  it has none */
function matchingCommentClose(children: Token[], open: number): number {
  let closeIdx = open + 1;
  let depth = 1;
  while (closeIdx < children.length) {
    if (children[closeIdx].type === 'manuscript_markdown_comment_open') depth++;
    if (children[closeIdx].type === 'manuscript_markdown_comment_close') {
      depth--;
      if (depth === 0) break;
    }
    closeIdx++;
  }
  return closeIdx;
}

/** What marks the text of a resolved thread's comment on a token, a
 *  character no text has, which goes wherever the text is copied, as to a
 *  range's spans. The renderer writes data-comment-resolved for it, by which
 *  the stylesheet dims what the comment is on, and a line in the tooltip. */
const RESOLVED_COMMENT = '\uE0FE';

/** The texts of the comments with no ID right after the comment_close at
 *  `close`, each right after the one before, as {#1>>note<<}{>>a<<}{>>b<<},
 *  which export reads as replies to the comment that closes there, and the
 *  index of the last one's comment_close, or `close` where none is. A space
 *  between them makes the next a comment of its own, as export reads it */
function repliesAfter(children: Token[], close: number): { texts: string[]; end: number } {
  const texts: string[] = [];
  let end = close;
  while (children[end + 1]?.type === 'manuscript_markdown_comment_open' && !children[end + 1].meta?.id) {
    texts.push(children[end + 1].meta?.commentText || '');
    end = matchingCommentClose(children, end + 1);
  }
  return { texts: texts.filter(text => text.length > 0), end };
}

/**
 * Core rule that associates comment tokens with their annotated elements.
 * Runs after inline parsing to post-process the token stream.
 *
 * Pass 1: Build a map of comment ID → comment text
 * Pass 2: Pair range markers ({#id}/{/id}) into ranges, which commentRangeSpansRule writes as spans
 * Pass 3: Process inline comments — associate with preceding CriticMarkup elements or create indicators
 */
function associateCommentsRule(state: StateCore): void {
  // Pass 1: Build comment ID → text map from all inline tokens, with the
  // replies written right after an ID's body, which export reads as its
  // replies, as {#1>>note<<}{>>reply<<} (see repliesAfter)
  const commentIdMap = new Map<string, string>();
  for (const blockToken of state.tokens) {
    if (blockToken.type !== 'inline' || !blockToken.children) continue;
    const children = blockToken.children;
    for (let at = 0; at < children.length; at++) {
      const child = children[at];
      if (child.type !== 'manuscript_markdown_comment_open') continue;
      // A body quoted inside another comment is its text, even if its
      // ID also occurs in the manuscript. Skip the whole comment.
      at = matchingCommentClose(children, at);
      if (!child.meta?.id) continue;
      const { texts, end } = repliesAfter(children, at);
      const thread = [child.meta.commentText, ...texts].filter(Boolean).join('\n');
      if (thread) commentIdMap.set(child.meta.id, child.meta.resolved ? RESOLVED_COMMENT + thread : thread);
      at = end;
    }
  }

  // Pass 2: Pair range markers with matching comments into ranges. An end
  // ends the range of its ID that started last before it, in its paragraph
  // or table cell or an earlier one, and one where none is open writes
  // nothing. A marker in a comment's body, which Pass 3 takes out with the
  // body, is its text, not a range's start or end. Each range's markers stay
  // markers, which the rules that split a paragraph, as an alert's quote or
  // a CriticMarkup paragraph break does, move as they do text, until
  // commentRangeSpansRule writes the spans.
  // The range markers outside comments' bodies
  const rangeMarkers = (children: Token[]): Set<Token> => {
    const markers = new Set<Token>();
    let depth = 0;
    for (const child of children) {
      if (child.type === 'manuscript_markdown_comment_open') depth++;
      else if (child.type === 'manuscript_markdown_comment_close') depth = Math.max(0, depth - 1);
      else if (depth === 0 && child.type === 'manuscript_markdown_range_marker' && child.meta?.id) markers.add(child);
    }
    return markers;
  };
  // The starts of ranges with no end yet, by ID, in the order they started:
  // an end finds its start in one lookup, where a search back through all
  // open starts, of every ID, took time in the square of their number
  const started = new Map<string, Token[]>();
  for (const blockToken of state.tokens) {
    if (blockToken.type !== 'inline' || !blockToken.children) continue;
    const markers = rangeMarkers(blockToken.children);
    blockToken.children = blockToken.children.filter(child => {
      if (!markers.has(child)) return true;
      const commentText = commentIdMap.get(child.meta.id);
      if (commentText === undefined) return true;
      if (child.meta.type === 'start') {
        child.meta = { ...child.meta, commentText };
        const open = started.get(child.meta.id);
        if (open) open.push(child);
        else started.set(child.meta.id, [child]);
        return true;
      }
      const start = started.get(child.meta.id)?.pop();
      if (!start) return false;
      start.meta.end = child;
      child.meta = { ...child.meta, start };
      return true;
    });
  }

  // Pass 3: Process inline comments — associate with preceding elements or create indicators
  for (const blockToken of state.tokens) {
    if (blockToken.type !== 'inline' || !blockToken.children) continue;

    const children = blockToken.children;
    const newChildren: Token[] = [];
    // The element the last comment went on, while nothing has come after it
    let replyTo: Token | undefined;
    let i = 0;

    while (i < children.length) {
      if (children[i].type === 'manuscript_markdown_comment_open') {
        const commentText: string = children[i].meta?.commentText || '';
        const commentId: string | undefined = children[i].meta?.id;

        const closeIdx = matchingCommentClose(children, i);

        // A substitution's side that starts with a comment holds something,
        // to export, though the comment is taken out (see pageBreaksRule)
        const side = newChildren[newChildren.length - 1];
        if (side && /^manuscript_markdown_substitution_(?:old|new)_open$/.test(side.type)) side.meta = { ...side.meta, manuscriptHeldComment: true };

        // ID-based comment — already handled by Pass 2, just remove tokens,
        // and those of the replies right after it, which Pass 1 gave its ID
        if (commentId) {
          i = repliesAfter(children, closeIdx).end + 1;
          replyTo = undefined;
          continue;
        }

        // Empty comment — remove silently
        if (commentText.length === 0) {
          i = closeIdx + 1;
          continue;
        }

        // A reply's {x} marks nothing, as its thread's first comment has it
        const shownText = children[i].meta?.resolved ? RESOLVED_COMMENT + commentText : commentText;

        // Right after a comment on an element, a reply to it
        if (replyTo) {
          replyTo.attrSet('data-comment', replyTo.attrGet('data-comment') + '\n' + commentText);
          i = closeIdx + 1;
          continue;
        }

        // Check for adjacent CriticMarkup close token, skipping whitespace-only text tokens
        let candidateIdx = newChildren.length - 1;
        while (candidateIdx >= 0 && newChildren[candidateIdx].type === 'text' && /^\s+$/.test(newChildren[candidateIdx].content)) {
          candidateIdx--;
        }
        const candidateToken = candidateIdx >= 0 ? newChildren[candidateIdx] : null;
        if (candidateToken && isCriticMarkupClose(candidateToken.type)) {
          const openIdx = findMatchingOpenIdx(newChildren, candidateIdx);
          if (openIdx !== -1) {
            const openToken = newChildren[openIdx];
            // A comment on an element that has one is a reply to it only
            // right after it, as export reads it (replyTo): after a space,
            // it's one of its own
            if (!openToken.attrGet('data-comment')) {
              openToken.attrSet('data-comment', shownText);
              replyTo = openToken;
              i = closeIdx + 1;
              continue;
            }
          }
        }

        // Standalone comment — create indicator token
        const indicator = new state.Token('manuscript_markdown_comment_indicator', 'span', 0);
        indicator.attrSet('data-comment', shownText);
        newChildren.push(indicator);
        i = closeIdx + 1;
        continue;
      }

      newChildren.push(children[i]);
      replyTo = undefined;
      i++;
    }

    blockToken.children = newChildren;
  }
}

/** The most ranges whose spans are open at once (see commentRangeSpansRule) */
const MOST_OPEN_RANGE_SPANS = 64;

/**
 * Core rule that writes each range Pass 2 of associateCommentsRule paired as
 * a span in each paragraph or table cell it covers: a range that goes on
 * past its paragraph or cell, to a later one, closes its span at the end of
 * each and opens one at the start of each after it, up to its end, as the
 * browser ends a span the first cell's end closes, so the cells after it
 * lost the highlight. A range with no end ends with its own paragraph or
 * cell. It runs after the rules that split a paragraph, as an alert's quote
 * or a CriticMarkup paragraph break does, so a span opens again at the start
 * of each paragraph they make, as at any other. Then the elements a span
 * crosses nest (see nestCrossedElements), and each token takes its level
 * (see withLevels).
 */
function commentRangeSpansRule(state: StateCore): void {
  // A range's start or end, as Pass 2 paired them
  const inRange = (token: Token) => token.type === 'manuscript_markdown_range_marker'
    && (token.meta?.commentText !== undefined || token.meta?.start !== undefined);
  // The ends still in the document, but for any a rule dropped with its paragraph
  const ends = new Set<Token>();
  for (const blockToken of state.tokens) {
    for (const child of blockToken.type === 'inline' && blockToken.children ? blockToken.children : []) {
      if (inRange(child) && child.meta.type === 'end') ends.add(child);
    }
  }
  const spanOpen = (start: Token) => {
    const open = new state.Token('manuscript_markdown_comment_range_open', 'span', 1);
    open.attrSet('class', 'manuscript-markdown-comment-range');
    open.attrSet('data-comment', start.meta.commentText);
    open.meta = { id: start.meta.id, type: 'start' };
    return open;
  };
  const spanClose = (start: Token) => {
    const close = new state.Token('manuscript_markdown_comment_range_close', 'span', -1);
    close.meta = { id: start.meta.id, type: 'end' };
    return close;
  };
  // The starts of the ranges open from an earlier paragraph or cell, in the
  // order they started
  let active: Token[] = [];
  for (const blockToken of state.tokens) {
    if (blockToken.type !== 'inline' || !blockToken.children) continue;
    // The starts of the ranges whose span is open here
    const open = [...active];
    const children = active.map(spanOpen);
    for (const child of blockToken.children) {
      if (!inRange(child)) {
        children.push(child);
      } else if (child.meta.type === 'start') {
        // At most 64 open at once, as import reads them (see
        // MOST_OPEN_COMMENT_RANGES in converter.ts): each span another's
        // end crosses closes and opens again, so ranges that all cross
        // wrote HTML in the square of their number. The rest show as
        // their comments' indicators only, where they start, as a comment
        // with no range does
        if (open.length >= MOST_OPEN_RANGE_SPANS) {
          const indicator = new state.Token('manuscript_markdown_comment_indicator', 'span', 0);
          indicator.attrSet('data-comment', child.meta.commentText);
          children.push(indicator);
          continue;
        }
        open.push(child);
        if (ends.has(child.meta.end)) active.push(child);
        children.push(spanOpen(child));
      } else {
        const at = open.indexOf(child.meta.start);
        if (at === -1) continue;
        open.splice(at, 1);
        active = active.filter(start => start !== child.meta.start);
        children.push(spanClose(child.meta.start));
      }
    }
    for (const start of open.reverse()) children.push(spanClose(start));
    blockToken.children = withLevels(nestCrossedElements(children, state));
  }
}

/**
 * Inline tokens with the level markdown-it's inline parser gives each, by
 * the elements open around it, as the ones a rule writes have none: linkify,
 * which runs after, skips a link's text from its end back to the first
 * token at the link's level, so a span's end inside the link stopped it
 * there, the text before read as outside the link, and a URL in it became
 * a link in the link.
 */
function withLevels(children: Token[]): Token[] {
  let level = 0;
  for (const child of children) {
    if (child.nesting === -1) level--;
    child.level = level;
    if (child.nesting === 1) level++;
  }
  return children;
}

/**
 * An inline token's children with no element ending inside another that
 * started after it, where either is a range's span: a span, which can end
 * inside a tracked change, emphasis or raw HTML, as `{--b{/1} c--}` or
 * `<sup>b{/1} c</sup>`, or start in one that ends inside it, or one
 * reopened at the start of a paragraph or cell (see commentRangeSpansRule)
 * that ends in one, or another range's span, as the browser would end the
 * inner one there, so the text after it lost its formatting. The elements
 * inside the one that ends end before it and open again after it. What
 * counts as an element, and which start an end closes, is
 * inlineWrapperStep's, as for a CriticMarkup paragraph break. Elements that
 * cross with no range's span among them, as raw HTML around emphasis's end
 * in `**a <sup>b** c</sup>`, are the author's, which the preview writes as
 * Markdown does.
 */
function nestCrossedElements(children: Token[], state: StateCore): Token[] {
  const out: Token[] = [];
  const stack: ActiveInlineWrapper[] = [];
  for (const child of children) {
    out.push(child);
    const step = inlineWrapperStep(child);
    if (step?.kind === 'open') stack.push(step.wrapper);
    if (step?.kind !== 'close') continue;
    const at = closedWrapperIndex(stack, step.closes);
    if (at === -1) continue;
    const inside = stack.splice(at + 1);
    stack.pop();
    if (!isRangeSpan(child) && !inside.some(wrapper => isRangeSpan(wrapper.open))) {
      // As written, the elements inside still open
      pushAll(stack, inside);
      continue;
    }
    out.pop();
    for (const wrapper of [...inside].reverse()) out.push(closeActiveWrapper(state, wrapper));
    out.push(child);
    for (const wrapper of inside) {
      const reopened = reopenActiveWrapper(state, wrapper);
      out.push(reopened);
      stack.push({ ...wrapper, open: reopened });
    }
  }
  return out;
}

/** How a markup view resolves each change: `dropped` are the opens whose
 *  element, and everything in it, it drops, and `unwrapped` the opens and
 *  closes whose element it unwraps, keeping what's in it */
interface ChangeResolution {
  dropped: ReadonlySet<string>;
  unwrapped: ReadonlySet<string>;
}

/** Every change accepted: a deletion and a substitution's old text go, and
 *  an addition and a substitution's new text stay */
const ACCEPT_CHANGES: ChangeResolution = {
  dropped: new Set([
    'manuscript_markdown_deletion_open',
    'manuscript_markdown_substitution_old_open',
  ]),
  unwrapped: new Set([
    'manuscript_markdown_addition_open',
    'manuscript_markdown_addition_close',
    'manuscript_markdown_substitution_open',
    'manuscript_markdown_substitution_close',
    'manuscript_markdown_substitution_new_open',
    'manuscript_markdown_substitution_new_close',
  ]),
};

/** Every change rejected: an addition and a substitution's new text go,
 *  and a deletion and a substitution's old text stay */
const REJECT_CHANGES: ChangeResolution = {
  dropped: new Set([
    'manuscript_markdown_addition_open',
    'manuscript_markdown_substitution_new_open',
  ]),
  unwrapped: new Set([
    'manuscript_markdown_deletion_open',
    'manuscript_markdown_deletion_close',
    'manuscript_markdown_substitution_open',
    'manuscript_markdown_substitution_close',
    'manuscript_markdown_substitution_old_open',
    'manuscript_markdown_substitution_old_close',
  ]),
};

/** The opens and closes of an addition and a substitution's new text,
 *  which in deleted text export deletes with the rest (see resolveChanges) */
const ADDED_TEXT_TOKENS = new Set([
  'manuscript_markdown_addition_open',
  'manuscript_markdown_addition_close',
  'manuscript_markdown_substitution_new_open',
  'manuscript_markdown_substitution_new_close',
]);

/** The opens of a change, which simple markup marks the block of */
const CHANGE_OPENS = new Set([
  'manuscript_markdown_addition_open',
  'manuscript_markdown_deletion_open',
  'manuscript_markdown_substitution_open',
]);

/**
 * Core rule that, with simple markup, marks each block whose text has a
 * change, as Word's bar in the margin does: the block that shows its tag,
 * which in a tight list is the item, as its paragraph shows none. Runs
 * before resolveChangesRule takes the changes out. A change in an image's
 * alt text, in the image's children, counts.
 */
function markChangedBlocks(state: StateCore): void {
  const tokens = state.tokens;
  const hasChange = (children: Token[]): boolean =>
    children.some(child => CHANGE_OPENS.has(child.type) || (child.children !== null && hasChange(child.children)));
  tokens.forEach((token, at) => {
    if (token.type !== 'inline' || !token.children || !hasChange(token.children)) return;
    // The nearest open that holds the inline token and shows, past the
    // blocks before it, as a heading before an item's paragraph
    let open = at - 1;
    for (let depth = 0; open >= 0; open--) {
      depth -= tokens[open].nesting;
      if (depth < 0 && !tokens[open].hidden) break;
      depth = Math.max(depth, 0);
    }
    if (open >= 0) tokens[open].attrJoin('class', 'manuscript-markdown-changed');
  });
}

/**
 * Core rule that, where the preview resolves each change, gives each element
 * with a comment on it, as a change or a highlight, a key of its own,
 * before the rules that split one over paragraphs or a range's span copy
 * its open (see cloneInlineToken), so its comment shows once however many
 * pieces it's in (see commentsOnResolvedText). Runs after
 * associateCommentsRule puts each comment on its element.
 */
function keyElementCommentsRule(state: StateCore): void {
  for (const token of state.tokens) {
    for (const child of token.type === 'inline' && token.children ? token.children : []) {
      if (child.nesting === 1 && child.attrGet('data-comment')) {
        child.meta = { ...(child.meta || {}), manuscriptCommentKey: {} };
      }
    }
  }
}

/** A range's span for a comment, keyed by the comment it shows (see
 *  commentsOnResolvedText) */
function commentSpanOpen(state: StateCore, comment: string, key: unknown): Token {
  const span = new state.Token('manuscript_markdown_comment_range_open', 'span', 1);
  span.attrSet('class', 'manuscript-markdown-comment-range');
  span.attrSet('data-comment', comment);
  span.meta = { manuscriptCommentKey: key };
  return span;
}

function commentSpanClose(state: StateCore): Token {
  return new state.Token('manuscript_markdown_comment_range_close', 'span', -1);
}

/** Whether a token shows a comment, which a dropped change keeps (see resolveChanges) */
function isCommentToken(token: Token): boolean {
  return isRangeSpan(token) || token.type === 'manuscript_markdown_comment_indicator';
}

/** An inline token's children as they read with every change resolved,
 *  accepted or rejected. A comment on a change is a range's span over the
 *  text the change leaves, none for a dropped one, as is a comment on an
 *  element or a range's span in dropped text, which commentsOnResolvedText
 *  shows as an indicator where all its text went. An image's alt text
 *  reads the same. Added text in a deletion or a substitution's old text,
 *  as `{--a {++b++}--}`'s, is
 *  deleted text, as export writes all of it in the deletion, so it stays
 *  where the deletion does */
function resolveChanges(children: Token[], state: StateCore, resolution: ChangeResolution): Token[] {
  const out: Token[] = [];
  // For each unwrapped open still open, by its type, the range span it
  // became, or undefined where it wrote nothing
  const opened = new Map<string, Array<Token | undefined>>();
  const inDeletion = (): boolean => ['manuscript_markdown_deletion', 'manuscript_markdown_substitution_old']
    .some(kind => (opened.get(kind)?.length ?? 0) > 0);
  for (let i = 0; i < children.length; i++) {
    const token = children[i];
    const deleted = ADDED_TEXT_TOKENS.has(token.type) && inDeletion();
    if (resolution.dropped.has(token.type) && !deleted) {
      const comment = token.attrGet('data-comment');
      if (comment) out.push(commentSpanOpen(state, comment, token.meta?.manuscriptCommentKey ?? token));
      const closeType = token.type.slice(0, -'_open'.length) + '_close';
      let depth = 1;
      while (depth > 0 && ++i < children.length) {
        if (children[i].type === token.type) depth++;
        else if (children[i].type === closeType) depth--;
        else if (isCommentToken(children[i])) out.push(children[i]);
        else if (children[i].nesting === 1 && children[i].attrGet('data-comment')) {
          // A comment on an element in the dropped text
          const inner = children[i];
          out.push(commentSpanOpen(state, inner.attrGet('data-comment')!, inner.meta?.manuscriptCommentKey ?? inner), commentSpanClose(state));
        }
      }
      if (comment) out.push(commentSpanClose(state));
      continue;
    }
    if (!resolution.unwrapped.has(token.type) && !deleted) {
      if (token.children) token.children = resolveChanges(token.children, state, resolution);
      out.push(token);
      continue;
    }
    const kind = token.type.slice(0, token.type.lastIndexOf('_'));
    const stack = opened.get(kind) ?? [];
    opened.set(kind, stack);
    if (token.nesting === 1) {
      const comment = token.attrGet('data-comment');
      const span = comment
        ? commentSpanOpen(state, comment, token.meta?.manuscriptCommentKey ?? token)
        : undefined;
      if (span) out.push(span);
      stack.push(span);
    } else if (stack.pop()) {
      out.push(commentSpanClose(state));
    }
  }
  return withLevels(out);
}

/** The raw HTML elements that only format the text in them, so show
 *  nothing of their own where it's all dropped */
const TEXT_FORMATTING_HTML_TAGS = new Set([
  'a', 'abbr', 'b', 'big', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i',
  'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'tt', 'u', 'var',
]);

/** Whether a token shows anything once every change is resolved: as
 *  isVisibleInlineToken, but for an HTML comment, or a raw HTML tag that
 *  only formats text, as <em> or </em>. Another element, as <video>, shows
 *  what it is */
function isResolvedTextVisible(token: Token): boolean {
  if (!isVisibleInlineToken(token)) return false;
  if (token.type !== 'html_inline') return true;
  if (/^<!--[\s\S]*-->$/.test(token.content)) return false;
  const tag = rawHtmlTag(token);
  return tag === undefined || !TEXT_FORMATTING_HTML_TAGS.has(tag.tag);
}

/** Whether a table cell's token shows anything once every change is
 *  resolved, as export reads a row's cells to track the row (see
 *  rowRevision in md-to-docx.ts): as isResolvedTextVisible, but a line
 *  break's tag, `<br>`, shows nothing, as export writes it as a break, and
 *  an entity or escape, which markdown-it hasn't yet joined to the text,
 *  as `&nbsp;`, shows only what isn't whitespace, as text does */
function isResolvedCellTextVisible(token: Token): boolean {
  if (token.type === 'text_special') return token.content.trim().length > 0;
  if (token.type === 'html_inline' && isHtmlLineBreak(token.content)) return false;
  return isResolvedTextVisible(token);
}

/** The index of the close of the element that opens at `open` */
function elementClose(children: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < children.length; i++) {
    depth += children[i].nesting;
    if (depth === 0) return i;
  }
  return children.length;
}

/**
 * A comment whose elements, in every paragraph or piece they're in, hold no
 * text once every change is resolved, as one on a dropped change, on text
 * it drops, or on a highlight of such text, shows as an indicator where
 * its first element was, once. A range's span with no text goes in its
 * place; another element stays, with no comment. An element's key is its
 * comment's ID, for a range's span, or the key of the element the comment
 * is on (see keyElementCommentsRule).
 */
function commentsOnResolvedText(inlines: Token[], state: StateCore): void {
  const keyOf = (open: Token): unknown => open.meta?.manuscriptCommentKey ?? open.meta?.id ?? open;
  const carries = (token: Token): boolean => token.nesting === 1 && !!token.attrGet('data-comment');
  const shown = new Set<unknown>();
  for (const inline of inlines) {
    const children = inline.children!;
    children.forEach((child, at) => {
      if (!carries(child)) return;
      const inside = children.slice(at + 1, elementClose(children, at));
      if (inside.some(isResolvedTextVisible)) shown.add(keyOf(child));
    });
  }
  const placed = new Set<unknown>();
  for (const inline of inlines) {
    const out: Token[] = [];
    // For each range's span open, whether it stays
    const kept: boolean[] = [];
    for (const child of inline.children!) {
      const isSpan = child.type === 'manuscript_markdown_comment_range_open';
      if (child.type === 'manuscript_markdown_comment_range_close') {
        if (kept.pop()) out.push(child);
        continue;
      }
      if (!carries(child) || shown.has(keyOf(child))) {
        if (isSpan) kept.push(true);
        out.push(child);
        continue;
      }
      const key = keyOf(child);
      if (!placed.has(key)) {
        placed.add(key);
        const indicator = new state.Token('manuscript_markdown_comment_indicator', 'span', 0);
        indicator.attrSet('data-comment', child.attrGet('data-comment') || '');
        out.push(indicator);
      }
      if (isSpan) {
        kept.push(false);
      } else {
        child.attrs = child.attrs?.filter(([name]) => name !== 'data-comment') ?? null;
        out.push(child);
      }
    }
    inline.children = withLevels(out);
  }
}

/** The containers a paragraph's or table row's removal can leave with
 *  nothing in them */
const EMPTIABLE_CONTAINERS = new Set(['list_item', 'bullet_list', 'ordered_list', 'blockquote', 'thead', 'tbody', 'table']);

/**
 * Core rule that, where the preview resolves each change, writes the
 * document as it reads with every change accepted or rejected (see
 * resolveChanges), with each comment still shown (see
 * commentsOnResolvedText). A paragraph or heading that held only dropped
 * text goes, as Word drops a paragraph whose text and mark are deleted, and
 * so does a list item, list or quote that held only such paragraphs. So
 * does a table row whose cells held only dropped text, but for line
 * breaks and whitespace (see isResolvedCellTextVisible) with no comment
 * on them, as export tracks
 * the row's insertion or deletion (see rowRevision in md-to-docx.ts), the
 * header row too, and a table with no rows left.
 */
function resolveChangesRule(state: StateCore, resolution: ChangeResolution): void {
  const inlines = state.tokens.filter(token => token.type === 'inline' && token.children);
  const hasText = (inline: Token): boolean => inline.children!.some(isResolvedTextVisible);
  // A comment on what a cell still holds, a line break say, keeps the row
  // too, as every view shows a comment
  const cellHasText = (inline: Token): boolean =>
    inline.children!.some(child => isResolvedCellTextVisible(child) || (child.nesting === 1 && !!child.attrGet('data-comment')));
  const hadContent = new Set(inlines.filter(hasText));
  const cellHadContent = new Set(inlines.filter(cellHasText));
  for (const inline of inlines) inline.children = resolveChanges(inline.children!, state, resolution);
  commentsOnResolvedText(inlines, state);
  // A caption's label, its delimiter only where it still has text to show
  // (see captionsRule): the text after the label, to the figure's caption's
  // close or the table's caption's end
  for (const inline of inlines) {
    const children = inline.children!;
    children.forEach((label, at) => {
      if (label.meta?.captionLabel === undefined) return;
      const close = children.findIndex((child, after) => after > at && child.type === 'manuscript_figcaption_close');
      if (!captionHasText(children.slice(at + 1, close < 0 ? children.length : close))) label.content = label.meta.captionLabel;
    });
  }
  joinParagraphsAtDroppedMarks(state, resolution);
  // The tokens kept, in one pass, as a document can have many rows to
  // take. For each container open, where its open is in `out`, which goes
  // too where nothing in it is left and something in it was taken
  const tokens = state.tokens;
  const out: Token[] = [];
  const containers: Array<{ at: number; lost: boolean }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // Where the paragraph, heading or row that starts here and goes ends
    let end: number | undefined;
    if (token.type === 'tr_open') {
      let close = i + 1;
      while (tokens[close].type !== 'tr_close') close++;
      const cells = tokens.slice(i, close).filter(cell => cell.type === 'inline' && cell.children);
      if (cells.some(cell => cellHadContent.has(cell)) && !cells.some(cellHasText)) end = close + 1;
    } else if ((token.type === 'paragraph_open' || token.type === 'heading_open') && tokens[i + 1]?.type === 'inline' &&
        hadContent.has(tokens[i + 1]) && !hasText(tokens[i + 1])) {
      // Its open, inline and close
      end = i + 3;
    }
    if (end !== undefined) {
      if (containers.length > 0) containers[containers.length - 1].lost = true;
      i = end - 1;
      continue;
    }
    const container = token.type.slice(0, token.type.lastIndexOf('_'));
    if (EMPTIABLE_CONTAINERS.has(container) && token.nesting === 1) {
      containers.push({ at: out.length, lost: false });
    } else if (EMPTIABLE_CONTAINERS.has(container) && token.nesting === -1 && containers.length > 0) {
      const { at, lost } = containers.pop()!;
      if (lost && out.length === at + 1) {
        out.length = at;
        if (containers.length > 0) containers[containers.length - 1].lost = true;
        continue;
      }
    }
    out.push(token);
  }
  state.tokens = out;
}

/**
 * Joins each paragraph to the next where the view drops every paragraph
 * mark between them, as splitCriticBlocksRule records them: a deletion's
 * or a substitution's old text's, accepted, or an addition's or a
 * substitution's new text's, rejected. Export tracks a paragraph break in
 * a change as the mark of the paragraph before it, so Word joins the two
 * there. A heading's mark stays, as which style Word gives the paragraph
 * it joins is not known. So does the mark before or after a figure or a
 * table's caption (see captionsRule), whose element and ID, which a
 * cross-reference links to, a paragraph of text can't hold: it shows apart.
 */
function joinParagraphsAtDroppedMarks(state: StateCore, resolution: ChangeResolution): void {
  const tokens = state.tokens;
  // A paragraph of its own text, not one captionsRule made a figure or a
  // caption of, which it gives its tag and ID
  const isTextParagraph = (open: Token | undefined): boolean =>
    open?.type === 'paragraph_open' && open.tag === 'p' && !open.attrGet('id');
  const lineMap = getPreviewEnvironment(state).lineMap;
  // A token's source line as the source has it, which the map of a
  // paragraph splitCriticBlocksRule made is in already
  const sourceLine = (token: Token, line: number): number =>
    token.meta?.manuscriptMapIsOriginal || !lineMap ? line : lineMap.remap(line);
  const out: Token[] = [];
  // The paragraph the last join went into, and the children and content of
  // each paragraph joined to it, which it takes together once no more join
  // it, so a run of joins reads each paragraph once
  let joined: { inline: Token; children: Token[][]; content: string[] } | undefined;
  const endJoined = (): void => {
    if (!joined) return;
    joined.inline.children = withLevels(joined.children.flat());
    joined.inline.content = joined.content.join('');
    joined = undefined;
  };
  for (let i = 0; i < tokens.length; i++) {
    const close = tokens[i];
    const marks: Array<string | undefined> | undefined = close.meta?.manuscriptParagraphMarks;
    const first = out[out.length - 1];
    const second = tokens[i + 2];
    if (close.type !== 'paragraph_close' || !marks?.length ||
        !marks.every(mark => mark !== undefined && resolution.dropped.has(mark)) ||
        first?.type !== 'inline' || !isTextParagraph(out[out.length - 2]) || !isTextParagraph(tokens[i + 1]) ||
        second?.type !== 'inline' || tokens[i + 3]?.type !== 'paragraph_close') {
      out.push(close);
      continue;
    }
    if (joined?.inline !== first) {
      endJoined();
      joined = { inline: first, children: [first.children ?? []], content: [first.content] };
    }
    joined.children.push(second.children ?? []);
    joined.content.push(second.content);
    // From the first's start to the second's end, in the source's lines,
    // which the second's, a paragraph of the document's own, aren't in yet
    for (const token of [out[out.length - 2], first]) {
      if (token?.map && second.map) setOriginalTokenMap(token, [sourceLine(token, token.map[0]), sourceLine(second, second.map[1])]);
    }
    // The second paragraph's close, with the marks after it, ends the two
    i += 2;
  }
  endJoined();
  tokens.length = 0;
  for (const token of out) tokens.push(token);
}

/** Inline rule that converts the paragraph placeholder back into line breaks in the token stream. */
function paraPlaceholderRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== 0xE000) return false; // \uE000
  const sourceBreak = matchCriticBreakAt(state.src, start);
  if (sourceBreak?.kind !== 'paragraph') return false;

  if (!silent) {
    const sourceOffset = inlineSourceOffset(state, start);
    for (let count = 0; count < sourceBreak.lineCount; count++) {
      setCriticBreakSourceOffset(state.push('softbreak', 'br', 0), sourceOffset);
    }
  }
  state.pos = start + sourceBreak.length;
  return true;
}

/** Preserve Markdown breaks whose source newlines were protected inside CriticMarkup. */
function escapedCriticBreakPlaceholderRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== 0x5C /* \ */) return false;
  const sourceBreak = matchCriticBreakAt(state.src, start + 1);
  if (!sourceBreak) return false;

  if (!silent) {
    const sourceOffset = inlineSourceOffset(state, start + 1);
    for (let count = 0; count < sourceBreak.lineCount; count++) {
      setCriticBreakSourceOffset(state.push('hardbreak', 'br', 0), sourceOffset);
    }
  }
  state.pos = start + 1 + sourceBreak.length;
  return true;
}


/**
 * Block rule that detects grid table placeholder comments and emits
 * standard markdown-it table tokens. Runs before the built-in paragraph
 * rule so placeholders are consumed before they become paragraphs.
 */
function gridTableBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  const lineText = state.src.slice(pos, max);

  if (!lineText.startsWith(GRID_TABLE_PLACEHOLDER_PREFIX)) return false;
  if (!lineText.endsWith(' -->')) return false;

  // One the document spells itself, and that holds no table, stays a comment
  const gridData = decodeGridPlaceholder(lineText.slice(GRID_TABLE_PLACEHOLDER_PREFIX.length, -4));
  if (!gridData) return false;
  if (silent) return true;

  const tableOpen = state.push('table_open', 'table', 1);
  tableOpen.map = [startLine, startLine + 1];
  const env = state.env as PreviewEnvironment;
  const top = env.lineMap?.remap(startLine) ?? startLine;
  const sources = env.gridSources?.get(top);
  let rowIndex = 0;

  // Only the rows above an = separator are headers, as in Word.
  for (const [group, tag] of [['thead', 'th'], ['tbody', 'td']] as const) {
    const rows = gridData.rows.filter(row => row.header === (group === 'thead'));
    if (!rows.length) continue;
    state.push(group + '_open', group, 1);
    for (const row of rows) {
      const source = sources?.[rowIndex++];
      state.push('tr_open', 'tr', 1);
      for (const [ci, cellText] of row.cells.entries()) {
        const open = state.push(tag + '_open', tag, 1);
        const align = gridColumnAlign(gridData, ci);
        if (align) open.attrSet('style', 'text-align:' + align);
        const inline = state.push('inline', '', 0);
        inline.content = cellText;
        if (cellText.includes('\n')) inline.meta = { gridCell: true };
        if (source && (cellText.includes('@') || cellText.includes('[^'))) {
          inline.meta = { ...inline.meta, gridSource: { line: top + source.line, columns: source.columns.map(line => line[ci]) } };
        }
        inline.children = [];
        state.push(tag + '_close', tag, -1);
      }
      state.push('tr_close', 'tr', -1);
    }
    state.push(group + '_close', group, -1);
  }

  state.push('table_close', 'table', -1);
  state.line = startLine + 1;
  return true;
}

/** The path of the document of `candidates`, in the order given, whose
 *  text is `src`, for manuscriptGetDocumentPath. Where more than one has
 *  it, as two manuscripts of the same text in different folders, the one at
 *  `preferred`, the path the preview latched onto, which a preview in
 *  focus, with no editor active, still shows: the text alone can't tell
 *  them apart. */
export function documentPathWithSource(
  src: string,
  candidates: Iterable<{ path: string; text: () => string }>,
  preferred?: string,
): string | undefined {
  let first: string | undefined;
  for (const candidate of candidates) {
    if (candidate.text() !== src) continue;
    if (!preferred || candidate.path === preferred) return candidate.path;
    first ??= candidate.path;
  }
  return first;
}

function getEmbedDocumentPath(md: ManuscriptMarkdownIt, state: StateCore): string | undefined {
  const env = getPreviewEnvironment(state);
  const currentDocument = env?.currentDocument;
  if (currentDocument && typeof currentDocument === 'object' && typeof currentDocument.fsPath === 'string') {
    return currentDocument.fsPath;
  }
  if (typeof currentDocument === 'string' && currentDocument.length > 0) {
    return currentDocument;
  }

  // VS Code parses with no currentDocument (its engine passes it only when
  // rendering), so the document is the open one whose text is the source.
  // The path the preview latched onto, the last Markdown editor focused, is
  // only a fallback: a locked preview of one document, rendered while
  // another is focused, would read the other's .bib file and embeds.
  const getDocPath = md.manuscriptGetDocumentPath;
  if (typeof getDocPath === 'function') {
    const resolved = getDocPath(state.src);
    if (typeof resolved === 'string' && resolved.length > 0) {
      return resolved;
    }
  }

  const fallbackPath = md.manuscriptDocumentPath;
  if (typeof fallbackPath === 'string' && fallbackPath.length > 0) {
    return fallbackPath;
  }

  return undefined;
}

/** Whether a caption's inline tokens, `children`, have text to show, which
 *  takes the delimiter before it (see isCaptionText): an equation or an
 *  image, which export writes as its Markdown, is some, and a tag, as <b>
 *  or <br>, which export reads as formatting or a break, is none */
function captionHasText(children: Token[]): boolean {
  return children.some(child => child.type.includes('math') || child.type === 'image'
    || child.type !== 'html_inline' && isCaptionText(child.content));
}

/**
 * The tokens of a table's caption in a paragraph's inline tokens,
 * `children`, whose text, `content`, reads as one (see tableCaptionSource),
 * as `: Caption {#tbl-x}`, and its label: those between the colon, with
 * the whitespace after it as written, and the label, which is the last
 * token, without the whitespace and line ends before the label, as export
 * reads it (see tableCaptionOf in md-to-docx.ts)
 */
function tableCaptionTokens(content: string, children: Token[]): CaptionLabel & { children: Token[] } | undefined {
  const source = tableCaptionSource(content);
  const first = children[0];
  const last = children[children.length - 1];
  if (!source || children.length < 2 || last.type !== 'manuscript_markdown_range_marker' || last.meta?.id !== '#' + source.label
    || first.type !== 'text' || !first.content.startsWith(':') || first.content.length < source.lead) return undefined;
  const caption = children.slice(0, -1);
  const rest = first.content.slice(source.lead);
  if (rest) caption[0] = Object.assign(Object.create(Object.getPrototypeOf(first)), first, { content: rest });
  else caption.shift();
  while (caption.length > 0) {
    const end = caption[caption.length - 1];
    if (end.type === 'softbreak' || end.type === 'hardbreak') {
      caption.pop();
    } else if (end.type === 'text' && /\s$/.test(end.content)) {
      const text = end.content.trimEnd();
      if (text) {
        caption[caption.length - 1] = Object.assign(Object.create(Object.getPrototypeOf(end)), end, { content: text });
        break;
      }
      caption.pop();
    } else {
      break;
    }
  }
  return { label: source.label, number: source.number, children: caption };
}

// Where a citation is text in Word, not a field: in what's deleted, which
// export writes as deleted text, as written
const DELETED_OPEN = new Set(['manuscript_markdown_deletion_open', 'manuscript_markdown_substitution_old_open']);
const DELETED_CLOSE = new Set(['manuscript_markdown_deletion_close', 'manuscript_markdown_substitution_old_close']);

/** Marks each citation in a paragraph's tokens with whether it starts its
 *  line or has whitespace before it, as export does (see markCitationSpaces
 *  in md-to-docx.ts), passing over what's deleted, and comments */
function markCitationSpaces(children: Token[]): void {
  let space = true;
  let hidden = 0;
  for (const child of children) {
    if (DELETED_OPEN.has(child.type) || child.type === 'manuscript_markdown_comment_open') hidden++;
    else if (DELETED_CLOSE.has(child.type) || child.type === 'manuscript_markdown_comment_close') hidden = Math.max(0, hidden - 1);
    else if (hidden) continue;
    // An escape or entity is text_special until markdown-it joins its text
    else if (child.type === 'text' || child.type === 'text_special' || child.type === 'code_inline') {
      if (child.content) space = /\s$/.test(child.content);
    } else if (child.type === 'softbreak' || child.type === 'hardbreak') space = true;
    else if (child.type === 'manuscript_citation' && child.meta?.manuscriptCitation) {
      child.meta = { ...child.meta, manuscriptCitation: { ...child.meta.manuscriptCitation, afterSpace: space } };
      space = false;
    } else if (child.type === 'html_inline') {
      if (/^<br\b/i.test(child.content)) space = true;
    } else if (['math_inline', 'image', 'footnote_ref', 'manuscript_value', 'manuscript_cross_reference'].includes(child.type)) space = false;
  }
}

/** Each citation as export shows it (see preview-citations.ts), with its
 *  popup, and the bibliography where export writes it: at the first
 *  <!-- references --> or <!-- bibliography --> comment, or else at the
 *  end. Citations in deleted text, unsupported CriticMarkup in captions
 *  and image alt text stay as written (see manuscript_citation_text).
 *  Export regenerates missing-key notes, so hide any in the source. */
function citationsRule(state: StateCore): void {
  const env = getPreviewEnvironment(state);
  const citations = env.citations;
  if (!citations) return;
  const tokens = state.tokens;
  // Each citation's HTML, made when the first is rendered, as citeproc's
  // work is the most of a parse's and a parse for the editor's outline and
  // folding renders none: the bibliography first, then each citation in
  // order, as they were made when they were made here
  const clusters: CitationCluster[] = [];
  let htmls: string[] | undefined;
  const html = (at: number) => () => {
    if (!htmls) {
      void citations.bibliography;
      // As written, where export's pre-scan can't read the document
      // Their popups made with one budget, each key's item once (see
      // MAX_DOCUMENT_POPUP_CHARS)
      const popups = citationPopups();
      htmls = citations.readable ? clusters.map(cluster => citationHtml(cluster, citations, popups)) : [];
    }
    return htmls[at];
  };
  const render = (children: Token[] | null, inCaption = false): void => {
    let literal = 0;
    for (const child of children ?? []) {
      if (child.meta?.captionLabel !== undefined) inCaption = true;
      else if (child.type === 'manuscript_figcaption_close') inCaption = false;
      else if (DELETED_OPEN.has(child.type)) literal++;
      else if (DELETED_CLOSE.has(child.type)) literal = Math.max(0, literal - 1);
      else if (inCaption && /^manuscript_markdown_(addition|substitution_new|highlight|comment)_(open|close)$/.test(child.type)) {
        literal = Math.max(0, literal + child.nesting);
      } else if (literal || child.type === 'image') continue;
      else if (child.type === 'manuscript_citation' && child.meta?.manuscriptCitation) {
        clusters.push(child.meta.manuscriptCitation);
        child.meta = { ...child.meta, manuscriptCitationHtml: html(clusters.length - 1) };
      } else if (child.children) render(child.children, inCaption);
    }
  };
  for (const token of tokens) {
    if (token.type !== 'inline') continue;
    markCitationSpaces(token.children ?? []);
    render(token.children);
  }

  // Compact once, skipping each missing-key note's paragraph. Removing
  // them one at a time shifted all following paragraphs at every note.
  if (citations.noteLines.size) {
    const lineMap = env.lineMap;
    let kept = 0;
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i];
      if (open.type === 'paragraph_open' && open.level === 0 && open.map && open.map[1] - open.map[0] === 1 && tokens[i + 2]?.type === 'paragraph_close') {
        const line = open.meta?.manuscriptMapIsOriginal || !lineMap ? open.map[0] : lineMap.remap(open.map[0]);
        if (citations.noteLines.has(line)) {
          i += 2;
          continue;
        }
      }
      tokens[kept++] = open;
    }
    tokens.length = kept;
  }

  // Whether it shows anything is export's pre-scan's to say, which reads
  // the whole document, so that waits for a render too
  if (!citations.mayCite) return;
  // Its HTML, made when it is rendered, empty where it shows nothing
  const bibliography = new state.Token('manuscript_style', '', 0);
  bibliography.meta = { manuscriptStyleHtml: () => bibliographyHtml(citations) };
  const marker = tokens.findIndex(token => token.type === 'html_block' && token.level === 0 && REFERENCES_RE.test((token.content || '').trim()));
  if (marker >= 0) tokens.splice(marker + 1, 0, bibliography);
  else tokens.push(bibliography);
}

/**
 * Each figure and each table's caption, as Quarto's, which export gives a
 * caption in Word (see figureImageOf and attachTableCaptions in
 * md-to-docx.ts), at the top level, in no style block. A figure is a
 * paragraph whose one inline token is an image with a figure's label after
 * it, as `![A map](map.png){#fig-map}`, which the image took (see
 * imagePathsWithSpaces). The paragraph is a figure, with the label as its
 * ID, and its caption, `Figure 1: A map`, numbered in order, below or above
 * the image, as the frontmatter says. The image's alt text is its fig-alt,
 * where it has one, and its width and height its attributes'. A table's
 * caption is the paragraph right after the table, as `: A map {#tbl-map}`,
 * which shows `Table 1: A map`, with the label as its ID, numbered in
 * order apart from the figures, and goes above the table or stays below
 * it, as the frontmatter says. An HTML block's table is one where export
 * reads the block as tables, and the last, which the caption goes with,
 * isn't an embed's, which export gives none. The caption goes above that
 * table, which starts a block of its own where HTML is before it, as
 * another table.
 */
/**
 * What a Mermaid fence's cell options make of it of a figure, as export
 * reads them (see promoteMermaidDiagrams in md-to-docx.ts): its label, a
 * figure's, the index of its line in the code, and its caption's tokens,
 * read as an image's alt text. None where it has no label, where its
 * caption doesn't read as alt text, or where it doesn't draw, which
 * export writes as code; the language server's parser, which has no
 * renderer, takes it as drawn.
 */
function mermaidFigureTokens(state: StateCore, fence: Token): CaptionLabel & { labelLine: number; caption: Token[] } | undefined {
  const figure = diagramFigure(fence.content);
  if (figure.label === undefined || figure.labelLine === undefined) return undefined;
  const draw = (state.md as ManuscriptMarkdownIt).manuscriptDiagrams;
  if (draw && !draw(fence.content, getPreviewEnvironment(state).diagramFont).ok) return undefined;
  const text = figure.caption ?? '';
  if (/[\r\n]/.test(text)) return undefined;
  const parsed: Token[] = [];
  state.md.inline.parse('![' + text + '](x.png)', state.md, state.env, parsed);
  const image = parsed.length === 1 && parsed[0].type === 'image' ? parsed[0] : undefined;
  return image && { label: figure.label, labelLine: figure.labelLine, number: figure.number, caption: image.children ?? [] };
}

function captionsRule(state: StateCore): void {
  const { captions: options = DEFAULT_CAPTION_OPTIONS, declaredStyles } = getPreviewEnvironment(state);
  const tokens = state.tokens;
  // Only build a new sequence when a figure or caption changes the
  // order. Copy the unchanged spans once, keeping all indices in the
  // original sequence until every table has its caption.
  const out: Token[] = [];
  let copied = 0;
  const copyTo = (end: number) => {
    while (copied < end) out.push(tokens[copied++]);
  };
  let styleDepth = 0;
  let styledImage = false;
  const numbering = new CaptionNumbering(options);
  // Where the last table at the top level starts, in no style block, while
  // nothing has come after it, and in an HTML block, where the line of its
  // last table starts, where HTML is before it
  let tableStart: number | undefined;
  let tableLine: number | undefined;
  // What each label's first figure or table shows of its title and number,
  // which a cross-reference to it shows
  const targets = new Map<string, string>();
  const captionLabel = (kind: 'figure' | 'table', { label, number }: CaptionLabel, children: Token[]): Token => {
    const { text } = numbering.next(kind, number);
    if (!targets.has(label)) targets.set(label, text);
    const shown = new state.Token('text', '', 0);
    shown.content = text + captionSeparator(options.titleDelim, captionHasText(children));
    shown.meta = { captionLabel: text };
    return shown;
  };
  const figureCaption = (label: Token, children: Token[]): Token[] => {
    const caption = [new state.Token('manuscript_figcaption_open', 'figcaption', 1), label];
    for (const child of children) caption.push(Object.assign(new state.Token(child.type, child.tag, child.nesting), child));
    caption.push(new state.Token('manuscript_figcaption_close', 'figcaption', -1));
    return caption;
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const afterTable = tableStart;
    const lastTableLine = tableLine;
    tableStart = tableLine = undefined;
    if (token.type === 'html_block' && token.level === 0) {
      const content = token.content || '';
      const fence = styleFence(content);
      if (fence?.kind === 'open') {
        styleDepth++;
        // Tables and diagrams are excluded at parse time. An image gets
        // a caption unless Word actually applies the style directive.
        if (!declaredStyles || declaredStyles[fence.style]) styledImage = true;
      } else if (fence?.kind === 'close') {
        styleDepth = Math.max(0, styleDepth - 1);
        if (!styleDepth) styledImage = false;
      } else if (styleDepth === 0 && /<table[\s>]/i.test(content) && htmlBlockKind(content) === 'tables') {
        const shown = extractHtmlTables(content).filter(meta => meta.rows.length > 0);
        const last = shown[shown.length - 1];
        if (last.embedIdx === undefined) {
          tableStart = i;
          const line = content.lastIndexOf('\n', (last.start ?? 0) - 1) + 1;
          if (/\S/.test(content.slice(0, line))) tableLine = line;
        }
      }
      continue;
    }
    if (token.type === 'table_open' && token.level === 0 && styleDepth === 0) {
      let close = i + 1;
      while (close < tokens.length && !(tokens[close].type === 'table_close' && tokens[close].level === 0)) close++;
      if (close < tokens.length) tableStart = i;
      i = close;
      continue;
    }
    if (token.type === 'fence' && token.level === 0 && styleDepth === 0 && isMermaidInfo(token.info)) {
      const figure = mermaidFigureTokens(state, token);
      if (!figure) continue;
      const label = captionLabel('figure', figure, figure.caption);
      const caption = figureCaption(label, figure.caption);
      // Its tab's title, as Open Diagram opens it
      token.meta = { ...(token.meta || {}), diagramTitle: label.meta.captionLabel };
      // The diagram, drawn by the fence's rule, in the figure, whose lines
      // are the fence's
      const open = Object.assign(new state.Token('paragraph_open', 'figure', 1), { map: token.map, block: true, meta: { ...(token.meta || {}), mermaidLabelLine: figure.labelLine } });
      open.attrSet('id', figure.label);
      open.attrJoin('class', 'manuscript-markdown-figure');
      const inline = Object.assign(new state.Token('inline', '', 0), { map: token.map, block: true, content: '' });
      token.map = null;
      inline.children = options.figCapLocation === 'top' ? [...caption, token] : [token, ...caption];
      copyTo(i);
      out.push(open, inline, Object.assign(new state.Token('paragraph_close', 'figure', -1), { block: true }));
      copied = i + 1;
      continue;
    }
    if (token.type !== 'paragraph_open' || token.level !== 0 || token.hidden || styledImage) continue;
    const inline = tokens[i + 1];
    const table = afterTable !== undefined && inline?.type === 'inline' && tokens[i + 2]?.type === 'paragraph_close'
      ? tableCaptionTokens(inline.content, inline.children ?? []) : undefined;
    if (table) {
      token.attrSet('id', table.label);
      token.attrJoin('class', 'manuscript-markdown-table-caption');
      const label = captionLabel('table', table, table.children);
      inline.children = [label, ...table.children];
      if (options.tblCapLocation === 'top') {
        copyTo(afterTable!);
        // Its paragraph's source line the table's first, as scroll sync
        // reads the blocks' lines in the order shown, as ascending; its
        // text's, which the language server reads, its own
        const startsAt = (table: Token): void => {
          token.map = table.map ? [table.map[0], table.map[0]] : null;
          token.meta = { ...(token.meta || {}), manuscriptMapIsOriginal: table.meta?.manuscriptMapIsOriginal };
        };
        if (lastTableLine === undefined) {
          startsAt(tokens[afterTable!]);
          out.push(token, inline, tokens[i + 2]);
          copyTo(i);
        } else {
          // The block's HTML before the table, then the caption, then the
          // table, each a block of its own, from the lines they were on
          const block = tokens[afterTable!];
          const content = block.content;
          const before = Object.assign(new state.Token('html_block', '', 0), block, { content: content.slice(0, lastTableLine) });
          const rest = Object.assign(new state.Token('html_block', '', 0), block, { content: content.slice(lastTableLine) });
          if (block.map) {
            const split = block.map[0] + (before.content.match(/\n/g) ?? []).length;
            before.map = [block.map[0], split];
            rest.map = [split, block.map[1]];
          }
          startsAt(rest);
          out.push(before, token, inline, tokens[i + 2], rest);
        }
        copied = i + 3;
      }
      i += 2;
      continue;
    }
    const image = inline?.type === 'inline' && inline.children?.length === 1 ? inline.children[0] : undefined;
    const figure: FigureAttributes | undefined = image?.type === 'image' ? image.meta?.figure : undefined;
    if (!image || !figure || tokens[i + 2]?.type !== 'paragraph_close') continue;
    const children = image.children ?? [];
    const caption = figureCaption(captionLabel('figure', figure, children), children);
    token.tag = 'figure';
    tokens[i + 2].tag = 'figure';
    token.attrSet('id', figure.label);
    token.attrJoin('class', 'manuscript-markdown-figure');
    const alt = attributeValue(figure.block, 'fig-alt') ?? citedFigureAlt(image.children ?? []);
    if (alt !== undefined) {
      const text = new state.Token('text', '', 0);
      text.content = alt;
      image.children = [text];
    }
    const style: string[] = [];
    for (const name of ['width', 'height'] as const) {
      const value = attributeValue(figure.block, name);
      if (value === undefined) continue;
      if (/^\d+(?:\.\d+)?$/.test(value)) image.attrSet(name, value);
      else if (/^\d*\.?\d+(?:px|in|cm|mm|pt|pc)$/.test(value)) style.push(name + ': ' + value);
    }
    if (style.length > 0) image.attrSet('style', style.join('; '));
    inline.children = options.figCapLocation === 'top' ? [...caption, image] : [image, ...caption];
  }
  if (copied) {
    copyTo(tokens.length);
    state.tokens = out;
  }
  // Each cross-reference's text, its first letter a capital for `@Fig-`
  const shownIn = (children: Token[] | null): void => {
    for (const child of children ?? []) {
      if (child.type === 'manuscript_cross_reference' && child.meta?.form !== 'literal') {
        const shown = targets.get(crossRefLabel(child.meta.key));
        if (shown !== undefined) child.meta.shown = crossRefLabel(child.meta.key) === child.meta.key ? shown : shown.charAt(0).toUpperCase() + shown.slice(1);
      }
      shownIn(child.children);
    }
  };
  for (const token of state.tokens) if (token.type === 'inline') shownIn(token.children);
}

/**
 * Main plugin function that registers Manuscript Markdown parsing with markdown-it
 * @param md - The MarkdownIt instance to extend
 */
/** A title's value, or a block list's item, of one line that YAML reads
 *  as export does but for the quoting, which can go on it: not a block
 *  scalar, an anchor, an alias or a tag (`|`, `>`, `&`, `*`, `!`), nor one
 *  that opens more braces or brackets than it closes, which YAML reads on
 *  into the lines after it, whatever their indent */
function quotableTitleValue(value: string): boolean {
  if (/^[|>&*!]/.test(value)) return false;
  // Not those in quotes, as in `["on (0, 1]"`, which close nothing
  const unquoted = value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '');
  const count = (pattern: RegExp) => unquoted.match(pattern)?.length ?? 0;
  return count(/\{/g) <= count(/\}/g) && count(/\[/g) <= count(/\]/g);
}

/**
 * The frontmatter's YAML, `content`, with its title as YAML reads it as
 * export does, for VS Code's preview, which parses the frontmatter as YAML
 * for its table and shows "Failed to parse frontmatter" where it can't. YAML
 * holds a key once, so a title of several lines, `title:` repeated, failed,
 * and it reads a value that starts with a brace, as `{++New++} title`, as a
 * mapping, in a value, a list's item or an inline array's. So where the
 * title has several lines, or a brace in any of them, it's one key, before
 * the other keys where it was first, holding each line quoted, in a list
 * where it has several. Only where each of its entries is as export writes
 * them, a value of one line or a block list of such items (see
 * quotableTitleValue), in YAML with no anchor an alias refers to, so the
 * YAML that parsed still does.
 * Otherwise the YAML stays as it is, which the preview's code block of it
 * shows.
 */
/** A plain scalar's text, as a value YAML reads without quotes, `value`,
 *  without the comment after it, which starts at a `#` first in it or
 *  after a space or tab, and the whitespace before that, as `Fieldwork` of
 *  `Fieldwork # draft` */
function withoutComment(value: string): string {
  return value.replace(/(?:^|[ \t])#.*$/, '').trim();
}

/** A title key's line's value, `line` past `title:`, without the comment
 *  after it where YAML reads it without quotes, as `Fieldwork` of
 *  `title: Fieldwork # draft {x}`, but as it is where it starts with a
 *  quote or a collection's opener, which quotableTitleValue reads. Only
 *  where the colon needs quoting (see colonRepair) */
function titleValue(line: string): string {
  const value = line.replace(/^title\s*:/, '');
  return /^\s*["'[{]/.test(value) ? value.trim() : withoutComment(value);
}

/** Whether a title key's line, `line`, holds a colon before a space or the
 *  line's end in its value, not quoted nor an inline array, as in
 *  `title: Purpose: methods`, which YAML reads as a mapping in a mapping's
 *  value, and fails on, so quoting it reads it as export does. Not one in a
 *  comment after it, as in `title: Fieldwork # draft: private`, which YAML
 *  reads as `Fieldwork`, nor so one in a comment alone, `title: # a: b`,
 *  which it reads as no title. Only where the key is `title`, its colon
 *  before a space or the line's end, not `title:chapter: Methods`, whose
 *  key YAML reads as `title:chapter` */
function colonRepair(line: string): boolean {
  return /^title:(?:[ \t]|$)/.test(line) && /^[^\s"'[].*:(?:[ \t]|$)/.test(titleValue(line));
}

export function frontmatterYamlForPreview(content: string): string {
  // Not YAML with an alias, as `author: *t`, a value or item that starts
  // with one, or an anchor one refers to, as `x: &t v`, which quoting the
  // title could take away, or move after the alias, or show an alias that
  // a title YAML read on into took in, as after `title: {a}{b}`
  if (content.includes('*')) {
    if (/(?:^|[:,[{-])[ \t]*\*[^\s,[\]{}]/m.test(content)) return content;
    const checked = new Set<string>();
    for (const [, name] of content.matchAll(/&([^\s,[\]{}]+)/g)) {
      if (checked.has(name)) continue;
      if (content.includes('*' + name)) return content;
      checked.add(name);
    }
  }
  const lines = content.split('\n');
  // Each title entry's lines: its key's, and its block list's, with the
  // blank lines and comments between its items, as parseFrontmatter reads
  // it (see blockListAfter)
  const entries: Array<{ start: number; end: number }> = [];
  for (let k = 0; k < lines.length; k++) {
    if (!/^title\s*:/.test(lines[k])) continue;
    const list = blockListAfter(lines, k);
    if (list) {
      if (list.items.some(item => item.more.length > 0 || !quotableTitleValue(item.text))) return content;
    } else if (!quotableTitleValue(colonRepair(lines[k]) ? titleValue(lines[k]) : lines[k].replace(/^title\s*:/, '').trim())) return content;
    const end = list ? list.last + 1 : k + 1;
    // Not a value YAML reads over more lines: the line after it, past blank
    // lines and comments, is another key's, or there's none, not one
    // indented, as a block scalar's, nor a collection's closer, as `]`
    let next = end;
    while (next < lines.length && (lines[next].trim() === '' || lines[next].startsWith('#'))) next++;
    const after = lines[next];
    if (after !== undefined && !/^[^\s#\-[\]{}?:,][^:]*:(?:[ \t]|$)/.test(after)) return content;
    entries.push({ start: k, end });
    k = end - 1;
  }
  // A brace anywhere in the title, which YAML can read as a mapping's, in a
  // value, a list's item or an inline array's: in the key's line where the
  // colon needs quoting, in its value, not its comment, which a brace or a
  // bracket in it would otherwise quote with it, or keep from quoting, as
  // in `title: A: b # {c}`, and otherwise in all of it, as before the colon
  // was quoted, so `title: A # {b}` shows `A # {b}`, as export writes it
  const holdsBrace = entries.some(({ start, end }) =>
    (colonRepair(lines[start]) ? titleValue(lines[start]) : lines[start]).includes('{')
    || lines.slice(start + 1, end).some(line => line.includes('{')));
  const holdsColon = entries.some(({ start }) => colonRepair(lines[start]));
  if (entries.length < 2 && !holdsBrace && !holdsColon) return content;
  // The title lines its entries give, which must be those export reads from
  // the whole frontmatter: not where it reads others, as from a `title:`
  // indented under another key, nor none, as from frontmatter with a blank
  // line first, which it doesn't read
  const titleYaml = entries.map(({ start, end }) => lines.slice(start, end).join('\n')).join('\n');
  const titles = parseFrontmatter('---\n' + titleYaml + '\n---\n').metadata.title ?? [];
  const exported = parseFrontmatter('---\n' + content + '\n---\n').metadata.title ?? [];
  if (titles.length === 0 || JSON.stringify(exported) !== JSON.stringify(titles)) return content;
  // Where only the colon needs quoting, the title YAML reads, without its
  // comment, as `Purpose: methods` of `title: Purpose: methods # draft`,
  // which export reads all of, and the preview read before quoting it. A
  // title of several lines, or a brace, is quoted with its comment, as
  // export reads it, as it was before
  if (entries.length === 1 && !holdsBrace) titles[0] = withoutComment(titles[0]);
  const title = titles.length === 1 ? ['title: ' + JSON.stringify(titles[0])]
    : ['title:', ...titles.map(line => '  - ' + JSON.stringify(line))];
  const out: string[] = [];
  let next = 0;
  for (const [n, { start, end }] of entries.entries()) {
    pushAll(out, lines.slice(next, start));
    if (n === 0) pushAll(out, title);
    next = end;
  }
  pushAll(out, lines.slice(next));
  return out.join('\n');
}

/** The comment text one render's data-comment attributes may hold. A comment
 *  is written in full at each range that uses its ID, so 245 KB of Markdown,
 *  one long comment and thousands of {#1}x{/1}, wrote 1 GB of HTML; past
 *  this, a range's tooltip says its comment isn't shown. */
export const MAX_DOCUMENT_COMMENT_CHARS = 16_000_000;
export const COMMENT_NOT_SHOWN = '(Not shown: the document\'s comments are too long to show them all)';

export function manuscriptMarkdownPlugin(md: ManuscriptMarkdownIt): void {
  // Before criticBreaksEndLinks, which wraps it, as in export
  md.use(linkifyInPiecesRule);
  md.use(imagePathsWithSpaces);
  md.use(sectionReferenceLinks);
  md.use(codeSpansOfSpaces);
  md.use(linearInlineComments);
  md.use(criticBreaksAreSpaces);
  md.use(criticBreaksEndLinks);
  md.use(hardBreaksEndLinks);
  md.use(linkifyAtStartBounded);
  md.use(criticBreaksInRawHtml);
  // Standalone markdown-it consumers (including unit tests) do not load VS
  // Code's math extension. Keep CriticMarkup-in-math output readable there;
  // VS Code's KaTeX renderer wins when it is already registered or loads later.
  if (!md.renderer.rules.math_inline) {
    md.renderer.rules.math_inline = (tokens, idx) => {
      const source = typeof tokens[idx].meta?.manuscriptMathSource === 'string'
        ? tokens[idx].meta.manuscriptMathSource
        : tokens[idx].content;
      return '<span class="manuscript-markdown-math-fallback">' + escapeHtmlText(source) + '</span>';
    };
  }

  // Preprocess source before block parsing to handle multi-paragraph CriticMarkup
  md.core.ruler.before('normalize', 'manuscript_markdown_preprocess', (state: StateCore) => {
    // The document's path, before its line ends change, as the extension's
    // fallback finds the document whose text is the source as it is (see
    // manuscriptGetDocumentPath in extension.ts)
    const docPath = getEmbedDocumentPath(md, state);
    // Each line end as markdown-it's normalize rule, after this one, reads
    // it, as \n, so each step splits lines where markdown-it does. The lines
    // keep their numbers, so the line map needs no step for it.
    state.src = normalizeNewlines(state.src);
    // Parse frontmatter to extract color scheme before preprocessing.
    // Priority: frontmatter > md.manuscriptColors (set by extension) > module-level default
    const { metadata } = parseFrontmatter(state.src);
    const defaultScheme = md.manuscriptColors ?? getDefaultColorScheme();
    const env = getPreviewEnvironment(state);
    env.calloutLabels = metadata.calloutLabels ?? true;
    env.captions = captionOptions(metadata);
    env.declaredStyles = metadata.styles;
    env.diagramFont = metadata.diagramFont;
    env.colorScheme = metadata.colors || defaultScheme;
    md.set({ breaks: metadata.breaks ?? false });
    const assembled = md.manuscriptEmbedResolver && docPath
      ? preprocessEmbedsWithMap(state.src, md.manuscriptEmbedResolver, docPath, md.manuscriptEmbedOptions)
      : { output: state.src, map: LineMap.identity() };
    state.src = assembled.output;
    env.parentLines = assembled.map;
    env.folders = assembled.folders;
    // The document's citations, including those in its Markdown sections
    try {
      env.citations = md.manuscriptCitations === false ? undefined : previewCitations(state.src, docPath, md.manuscriptCitationOptions ?? {});
    } catch {
      // Citations show as written, as before, where they can't be read
      env.citations = undefined;
    }
    // The values the frontmatter's files give, read as export reads them
    try {
      env.values = readValues(state.src, docPath, md.manuscriptEmbedResolver);
    } catch {
      // Values show as missing where their files can't be read
      env.values = undefined;
    }
    (env as { manuscriptFootnotes?: FootnoteEnvironment }).manuscriptFootnotes = { endnotes: metadata.notes === 'endnotes' };
    const rNotes = env.manuscriptPart ? { output: state.src, map: LineMap.identity() } : preprocessFootnotesWithMap(state.src);
    const r1 = preprocessGridTablesWithMap(rNotes.output, env.gridSources);
    // The language server needs source columns. Formatting a number in
    // one HTML cell would shift every reference after it on that line.
    const rNumber = env.manuscriptPart ? { output: r1.output, map: LineMap.identity() } : formatTableNumbersWithMap(r1.output, {
      digits: metadata.tableDigits,
      decimalMark: metadata.tableDecimalMark,
      digitGrouping: metadata.tableDigitGrouping,
    });
    const r2 = wrapBareLatexEnvironmentsWithMap(rNumber.output);
    const r3 = preprocessCriticMarkupWithMap(r2.output);
    state.src = r3.output;
    env.lineMap = LineMap.chain(LineMap.chain(LineMap.chain(LineMap.chain(rNotes.map, r1.map), rNumber.map), r2.map), r3.map);
    env.sectionFolderAt = env.folders ? (line, original) => env.folders!.get(original ? line : env.lineMap!.remap(line)) : undefined;
  });

  // The frontmatter VS Code's preview reads, as YAML it can parse (see
  // frontmatterYamlForPreview). VS Code adds its rule for frontmatter, and
  // its renderer, after this plugin, so this rewrites the token its rule
  // made, which its renderer reads
  md.core.ruler.push('manuscript_front_matter_yaml', (state: StateCore) => {
    const token = state.tokens[0];
    if (token?.type === 'front_matter' && typeof token.meta?.content === 'string') {
      token.meta.content = frontmatterYamlForPreview(token.meta.content);
    }
  });

  // Inject <style> block for header-font-style and custom styles preview
  md.core.ruler.push('manuscript_header_font_style', (state: StateCore) => {
    const { metadata } = parseFrontmatter(state.src);
    let css = '';
    // Header font style CSS (gated on headerFontStyle being set)
    const styles = metadata.headerFontStyle;
    if (styles && styles.length > 0) {
      for (let i = 0; i < 6; i++) {
        const style = i < styles.length ? styles[i] : styles[styles.length - 1];
        const rules: string[] = [];
        if (style === 'normal') {
          rules.push('font-weight: normal', 'font-style: normal', 'text-decoration: none', 'font-variant: normal', 'text-transform: none', 'text-align: left');
        } else {
          rules.push(style.includes('bold') ? 'font-weight: bold' : 'font-weight: normal');
          rules.push(style.includes('italic') ? 'font-style: italic' : 'font-style: normal');
          rules.push(style.includes('underline') ? 'text-decoration: underline' : 'text-decoration: none');
          // smallcaps/allcaps: check smallcaps first since 'smallcaps' contains 'allcaps' as substring
          if (style.includes('smallcaps')) {
            rules.push('font-variant: small-caps', 'text-transform: none');
          } else if (style.includes('allcaps')) {
            rules.push('font-variant: normal', 'text-transform: uppercase');
          } else {
            rules.push('font-variant: normal', 'text-transform: none');
          }
          rules.push(style.includes('center') ? 'text-align: center' : 'text-align: left');
        }
        css += 'h' + (i + 1) + ' { ' + rules.join('; ') + '; }\n';
      }
    }
    // Custom named styles CSS (independent of headerFontStyle)
    if (metadata.styles) {
      const captions = captionOptions(metadata);
      for (const [name, def] of Object.entries(metadata.styles)) {
        const safeName = name.replace(/[^a-zA-Z0-9-]/g, '-');
        const csRules: string[] = [];
        if (def.font) csRules.push('font-family: ' + cssString(def.font));
        if (def.fontSize !== undefined) csRules.push('font-size: ' + def.fontSize + 'pt');
        const fs = def.fontStyle ?? '';
        if (fs.includes('bold')) csRules.push('font-weight: bold');
        if (fs.includes('italic')) csRules.push('font-style: italic');
        if (fs.includes('underline')) csRules.push('text-decoration: underline');
        if (fs.includes('smallcaps')) csRules.push('font-variant: small-caps');
        else if (fs.includes('allcaps')) csRules.push('text-transform: uppercase');
        if (fs.includes('center')) csRules.push('text-align: center');
        if (def.lineSpacing !== undefined) {
          const height = def.lineSpacing === 'single' ? 1 : def.lineSpacing === 'double' ? 2 : def.lineSpacing;
          csRules.push('line-height: ' + height);
        }
        if (def.spacingBefore !== undefined) csRules.push('margin-top: ' + def.spacingBefore + 'pt');
        if (def.spacingAfter !== undefined) csRules.push('margin-bottom: ' + def.spacingAfter + 'pt');
        if (def.paragraphIndent !== undefined) csRules.push('text-indent: ' + (def.paragraphIndent === 'none' ? '0' : def.paragraphIndent + 'in'));
        if (csRules.length > 0) {
          const declarations = ' { ' + csRules.join('; ') + '; }\n';
          css += '.ms-custom-style-' + safeName + ' p' + declarations;
          if (name === captions.figCapStyle) css += '.manuscript-markdown-figure > figcaption' + declarations;
          if (name === captions.tblCapStyle) css += 'p.manuscript-markdown-table-caption' + declarations;
        }
      }
    }
    if (!css) return;
    const token = new state.Token('manuscript_style', '', 0);
    token.content = '<style>\n' + css + '</style>\n';
    state.tokens.unshift(token);
  });

  // Inject <style> block for table-borders preview
  md.core.ruler.push('manuscript_table_borders', (state: StateCore) => {
    const { metadata } = parseFrontmatter(state.src);
    const borders = metadata.tableBorders ?? 'horizontal';
    const css = borders === 'none'
      ? 'table { border-collapse: collapse; }\n'
        + 'table th, table td { border: none; }\n'
      : borders === 'solid'
        ? 'table { border-collapse: collapse; }\n'
          + 'table th, table td { border: 1px solid var(--vscode-editor-foreground, currentColor); }\n'
        // 'horizontal': light separators between body rows, stronger header underline, no vertical borders
        : 'table { border-collapse: collapse; }\n'
          + 'table th, table td { border: none; border-bottom: 1px solid color-mix(in srgb, var(--vscode-editor-foreground, currentColor) 25%, transparent); padding: 6px 8px; }\n'
          + 'table thead th { border-bottom: 1px solid var(--vscode-editor-foreground, currentColor); }\n';
    const token = new state.Token('manuscript_style', '', 0);
    token.content = '<style>\n' + css + '</style>\n';
    state.tokens.unshift(token);
  });

  // Inject <style> block for missing-value colorization in embedded .dta tables
  md.core.ruler.push('manuscript_missing_value_style', (state: StateCore) => {
    const token = new state.Token('manuscript_style', '', 0);
    token.content = '<style>\n.mm-missing-value { color: var(--vscode-editorError-foreground); }\n</style>\n';
    state.tokens.unshift(token);
  });

  // Register grid table block rule before html_block so the placeholder comment
  // is consumed before markdown-it's html_block rule can swallow it (VS Code's
  // preview enables html: true).
  md.block.ruler.before('html_block', 'manuscript_grid_table_block', gridTableBlockRule);


  // After block parsing, where VS Code's math extension's block rule, which
  // can register before or after this plugin, has made its tokens
  md.core.ruler.after('block', 'manuscript_display_math_tail', displayMathTailRule);

  // Register inline rule for paragraph placeholder (before other inline rules)
  md.inline.ruler.before('emphasis', 'para_placeholder', paraPlaceholderRule);
  md.inline.ruler.before('escape', 'critic_escaped_break_placeholder', escapedCriticBreakPlaceholderRule);

  // VS Code's math extension registers its inline rule immediately after
  // `escape`, before our general CriticMarkup rule. Intercept only equations
  // that contain complete CriticMarkup spans before that opaque math token is
  // created; ordinary equations continue through VS Code's normal rule.
  md.inline.ruler.before('escape', 'manuscript_markdown_critic_math', parseCriticMarkupInInlineMath);

  // Register the inline rule for Manuscript Markdown parsing
  // Run before emphasis and other inline rules to handle Manuscript Markdown first
  md.inline.ruler.before('emphasis', 'manuscript_markdown', parseManuscriptMarkdown);
  
  // Register the inline rule for ==highlight== patterns
  // Run after Manuscript Markdown to avoid conflicts with {==...==}
  md.inline.ruler.after('manuscript_markdown', 'manuscript_markdown_format_highlight', parseFormatHighlight);

  // A citation is text to export, as it is here, where export reads one
  md.inline.ruler.before('emphasis', 'manuscript_markdown_citation', citationRule);
  // A cross-reference, before a citation, whose brackets it can take
  md.inline.ruler.before('manuscript_markdown_citation', 'manuscript_markdown_cross_reference', crossRefRule);
  // A value's shortcode, which no other rule starts with {{<
  md.inline.ruler.before('emphasis', 'manuscript_markdown_value', valueRule);
  // The value its file gives, or else the shortcode, marked as missing
  md.renderer.rules.manuscript_value = (tokens, idx) => {
    const { content, meta } = tokens[idx];
    if (meta.shown === undefined) return '<span class="mm-missing-value" title="' + escapeHtmlAttr(meta.title) + '">' + escapeHtmlText(content) + '</span>';
    return '<span class="manuscript-markdown-value" title="' + escapeHtmlAttr(meta.title) + '">' + escapeHtmlText(meta.shown) + '</span>';
  };
  md.renderer.rules.manuscript_page_break = () => '<span class="manuscript-markdown-page-break">Page break</span>';
  // A link to its figure or table, by its label, showing its title and
  // number, as Word's field does, or else, where none has its label, the
  // reference, marked as missing, as a value of a .dta table's is
  md.renderer.rules.manuscript_cross_reference = (tokens, idx) => {
    const token = tokens[idx];
    if (token.meta?.form === 'literal') return escapeHtmlText(token.content);
    const label = crossRefLabel(token.meta?.key ?? '');
    if (token.meta?.shown === undefined) return '<span class="mm-missing-value" title="No figure or table is labeled ' + escapeHtmlAttr('{#' + label + '}') + '">?@' + escapeHtmlText(token.meta?.key ?? '') + '</span>';
    return '<a href="#' + escapeHtmlAttr(label) + '" class="manuscript-markdown-cross-reference">' + escapeHtmlText(token.meta.shown) + '</a>';
  };

  // Promote line breaks after inline parsing, as Word export does.
  // Inserting two spaces before each newline changed code spans and
  // turned a backslash that ends a line into a literal backslash.
  md.core.ruler.after('inline', 'manuscript_grid_breaks', (state: StateCore) => {
    for (const token of state.tokens) {
      if (!token.meta?.gridCell) continue;
      for (const child of token.children ?? []) if (child.type === 'softbreak') child.type = 'hardbreak';
    }
  });

  // Register core rule to associate comments with annotated elements
  // Runs after inline parsing to post-process the token stream
  md.core.ruler.after('manuscript_grid_breaks', 'manuscript_markdown_autolink_literals', autolinkLiteralsRule);
  md.core.ruler.after('manuscript_markdown_autolink_literals', 'manuscript_markdown_promote_critic_headings', promoteCriticHeadingsRule);
  md.core.ruler.after('manuscript_markdown_promote_critic_headings', 'manuscript_markdown_associate_comments', associateCommentsRule);
  md.core.ruler.after('manuscript_markdown_associate_comments', 'manuscript_markdown_key_element_comments', (state: StateCore) => {
    if (resolvedChanges(md.manuscriptPreviewMarkup)) keyElementCommentsRule(state);
  });
  md.core.ruler.after('manuscript_markdown_key_element_comments', 'manuscript_markdown_split_critic_blocks', splitCriticBlocksRule);
  md.core.ruler.after('manuscript_markdown_split_critic_blocks', 'manuscript_page_breaks', pageBreaksRule);
  md.core.ruler.after('manuscript_page_breaks', 'manuscript_markdown_task_list', taskListRule);
  md.core.ruler.after('manuscript_markdown_task_list', 'manuscript_markdown_alert_blockquote', alertBlockquoteRule);

  // Figures and tables' captions, before the style blocks' fences are divs
  md.core.ruler.after('manuscript_markdown_alert_blockquote', 'manuscript_figures', captionsRule);
  // After diagram captions get their links, before footnotes record
  // character offsets in HTML tables that a longer URL would shift.
  md.core.ruler.after('manuscript_figures', 'manuscript_section_paths', state => {
    const { sectionFolderAt } = getPreviewEnvironment(state);
    if (sectionFolderAt) previewSectionPaths(state.tokens, sectionFolderAt);
  });

  // Core rule: wrap <!-- style: X -->...<!-- /style --> blocks in <div class="ms-custom-style ms-custom-style-{name}">
  md.core.ruler.after('manuscript_section_paths', 'manuscript_custom_style_wrap', (state: StateCore) => {
    const tokens = state.tokens;
    // Pair each close with the nearest unmatched opener. Searching all
    // closes in reverse took quadratic time and let a stray later close
    // extend a block past its own end.
    // Each container's openers on their own, so a closer in a quote or
    // list item leaves an opener outside it for its own closer
    const containers: Array<Array<{ at: number; style: string }>> = [[]];
    for (const [i, token] of tokens.entries()) {
      if (token.nesting === 1) containers.push([]);
      else if (token.nesting === -1 && containers.length > 1) containers.pop();
      if (token.type !== 'html_block') continue;
      const opens = containers[containers.length - 1];
      const fence = styleFence(token.content || '');
      if (fence?.kind === 'open') opens.push({ at: i, style: fence.style });
      if (fence?.kind !== 'close') continue;
      const open = opens.pop();
      if (!open) continue;
      const safeName = open.style.replace(/[^a-zA-Z0-9-]/g, '-');
      const divOpen = new state.Token('html_block', '', 0);
      divOpen.content = '<div class="ms-custom-style ms-custom-style-' + safeName + '">\n';
      divOpen.meta = { manuscriptStyleBlock: 'open' };
      tokens[open.at] = divOpen;
      const divClose = new state.Token('html_block', '', 0);
      divClose.content = '</div>\n';
      divClose.meta = { manuscriptStyleBlock: 'close' };
      tokens[i] = divClose;
    }
    // A cached parse can be rendered again, with or without a diagram
    // renderer. Remember the matched blocks here so each Mermaid fence
    // needn't scan every token before it on each render.
    let depth = 0;
    for (const token of tokens) {
      if (token.meta?.manuscriptStyleBlock === 'open') depth++;
      else if (token.meta?.manuscriptStyleBlock === 'close') depth--;
      else if (depth && token.type === 'fence') token.meta = { ...token.meta, inStyleBlock: true };
    }
  });

  // Comment ranges' spans, after the rules that split a paragraph
  md.core.ruler.after('manuscript_custom_style_wrap', 'manuscript_markdown_comment_range_spans', commentRangeSpansRule);
  // Without markup, the text with every change accepted or rejected, once
  // each comment has gone on its element and each range is a span (see
  // resolveChangesRule); with simple markup, each block with a change
  // marked first, while its changes show
  md.core.ruler.after('manuscript_markdown_comment_range_spans', 'manuscript_markdown_resolve_changes', (state: StateCore) => {
    const resolution = resolvedChanges(md.manuscriptPreviewMarkup);
    if (!resolution) return;
    if (md.manuscriptPreviewMarkup === 'simple') markChangedBlocks(state);
    resolveChangesRule(state, resolution);
  });

  // Citations as export shows them, and the bibliography, once captions
  // are made, in their display order, and before a markup
  // view resolves the changes, as a deleted citation is deleted text in
  // Word whichever way it's resolved
  md.core.ruler.before('manuscript_markdown_resolve_changes', 'manuscript_citations', citationsRule);

  // Notes, each reference by export's rule, numbered once a markup view has
  // resolved the changes, and listed at the end (see preview-footnotes.ts)
  footnotesPlugin(md, 'manuscript_markdown_resolve_changes');

  // Inject a hidden marker element so the preview script can apply the color scheme
  // class to alert elements (needed because VS Code's built-in GFM alert renderer
  // overrides our blockquote_open renderer and doesn't include our color class).
  // Keep in sync with ColorScheme in frontmatter.ts and CSS in manuscript-markdown.css.
  const ALLOWED_PREVIEW_SCHEMES = new Set<ColorScheme>(['guttmacher']);
  // Each Mermaid fence keeps the frontmatter's diagram-font, as VS Code
  // draws the tokens with an environment of its own, not the one they were
  // parsed with
  md.core.ruler.push('manuscript_diagram_font', (state: StateCore) => {
    const font = getPreviewEnvironment(state).diagramFont;
    if (font === undefined) return;
    // A figure's in its inline token's children
    for (const token of state.tokens.flatMap(t => t.type === 'inline' && t.children ? t.children : [t])) {
      if (token.type === 'fence' && isMermaidInfo(token.info)) token.meta = { ...token.meta, manuscriptDiagramFont: font };
    }
  });
  md.core.ruler.push('manuscript_color_scheme_marker', (state: StateCore) => {
    const scheme = getPreviewEnvironment(state).colorScheme;
    if (scheme && ALLOWED_PREVIEW_SCHEMES.has(scheme)) {
      const token = new state.Token('html_block', '', 0);
      token.content = '<span data-manuscript-color-scheme="' + scheme + '" style="display:none"></span>\n';
      state.tokens.unshift(token);
    }
  });

  // A Mermaid fence as the diagram export draws, inline, on its white
  // ground, as the printed figure, where the extension hands a renderer.
  // One that doesn't draw shows as the code it is, which export writes
  // too, with why: not handed to the host's fence rule, so a preview drawn
  // as exported never shows a diagram export can't write. Without a
  // renderer, the host's rule has it, which VS Code 1.121 and later's own
  // Mermaid extension draws in the color theme (manuscriptMarkdown.
  // previewDiagrams); a figure's caption is around it either way.
  const hostFence = md.renderer.rules.fence;
  // The SVG this render's diagrams may still draw, fresh at each render,
  // as a host renders a parse's tokens again from its cache
  let diagramSvgLeft = MAX_DOCUMENT_DIAGRAM_SVG;
  // The comment text this render's data-comment attributes may still hold
  // (see MAX_DOCUMENT_COMMENT_CHARS), fresh at each render as the SVG's is
  let commentCharsLeft = MAX_DOCUMENT_COMMENT_CHARS;
  const render = md.renderer.render;
  md.renderer.render = function (tokens, options, env) {
    diagramSvgLeft = MAX_DOCUMENT_DIAGRAM_SVG;
    commentCharsLeft = MAX_DOCUMENT_COMMENT_CHARS;
    return render.call(this, tokens, options, env);
  };
  // A comment's data-comment attribute, charged against the render's
  // budget; past it, the span keeps a short note in place of the text
  const dataCommentAttr = (marked: string): string => {
    const resolved = marked.startsWith(RESOLVED_COMMENT);
    const comment = resolved ? '\u2713 Resolved\n' + marked.slice(RESOLVED_COMMENT.length) : marked;
    const shown = comment.length <= commentCharsLeft ? comment : COMMENT_NOT_SHOWN;
    commentCharsLeft -= Math.min(commentCharsLeft, comment.length);
    return ` data-comment="${escapeHtmlAttr(shown)}"` + (resolved ? ' data-comment-resolved=""' : '');
  };
  // Codicon's open-preview, as VS Code's own diagrams' button has
  const OPEN_DIAGRAM_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9h-1v4H3V3h4V2H3zm6 0v1h3.3L7.15 8.15l.7.7L13 3.7V7h1V2H9z"/></svg>';
  // The SVG at the size its fence's fig-width and fig-height give it, as
  // export has it, which the preview's width still bounds
  const svgSized = (svg: string, code: string): string => {
    const m = /^<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/.exec(svg);
    const scale = m ? sizedScale(Number(m[1]), Number(m[2]), diagramSize(code)) : undefined;
    if (!m || scale === undefined) return svg;
    const px = (n: number) => String(Math.round(n * scale * 100) / 100);
    return svg.replace(/^(<svg [^>]*?)width="[\d.]+" height="[\d.]+"/, (_, start: string) => start + 'width="' + px(Number(m[1])) + '" height="' + px(Number(m[2])) + '"');
  };
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const draw = md.manuscriptDiagrams;
    if (!draw || !isMermaidInfo(token.info)) {
      if (!hostFence) return self.renderToken(tokens, idx, options);
      // The host's Mermaid reads front matter only at the start of the
      // code: hand it the code without a figure's options before it, as
      // Quarto does, the token as parsed again after
      const content = isMermaidInfo(token.info) ? withoutOptionsBeforeFrontMatter(token.content) : token.content;
      if (content === token.content) return hostFence(tokens, idx, options, env, self);
      const parsed = token.content;
      token.content = content;
      try {
        return hostFence(tokens, idx, options, env, self);
      } finally {
        token.content = parsed;
      }
    }
    const line = token.map ? ' data-line="' + token.map[0] + '"' : '';
    let result = token.level === 0 && !token.meta?.inStyleBlock ? draw(token.content, token.meta?.manuscriptDiagramFont as string | undefined)
      : { ok: false as const, error: 'diagrams are drawn only outside lists, quotes, notes and style blocks' };
    // The SVG this render's diagrams may still draw, as export's (see
    // MAX_DOCUMENT_DIAGRAM_SVG): a cached diagram is drawn again in each
    // place
    if (result.ok) {
      if (result.svg.length > diagramSvgLeft) result = { ok: false as const, error: TOO_MUCH_DIAGRAM_SVG };
      else diagramSvgLeft -= result.svg.length;
    }
    if (result.ok) {
      const kind = result.kind[0].toUpperCase() + result.kind.slice(1);
      // Open Diagram, on its right-click menu and as a button, where the
      // extension can open it (see diagram-view.ts)
      const request = { source: token.content, font: token.meta?.manuscriptDiagramFont as string | undefined, title: token.meta?.diagramTitle ?? kind };
      const context = md.manuscriptDiagramLinkBase !== undefined ? ' data-vscode-context="' + md.utils.escapeHtml(diagramContext(request)) + '"' : '';
      const open = md.manuscriptDiagramLinkBase !== undefined
        ? '<a class="manuscript-mermaid-open" href="' + md.utils.escapeHtml(diagramLink(md.manuscriptDiagramLinkBase, request)) + '" title="Open Diagram" aria-label="Open diagram">' + OPEN_DIAGRAM_ICON + '</a>'
        : '';
      // In a figure, whose element has the fence's line, none of its own
      return '<div class="manuscript-mermaid' + (line ? ' code-line' : '') + '"' + line + context + '><div role="img" aria-label="' + md.utils.escapeHtml(diagramFigure(token.content).alt ?? kind) + '">' + svgSized(result.svg, token.content) + '</div>' + open + '</div>\n';
    }
    return '<pre class="code-line"' + line + '><code class="language-mermaid">' + md.utils.escapeHtml(token.content) + '</code></pre>\n'
      + '<div class="manuscript-mermaid-error">Mermaid: ' + md.utils.escapeHtml(result.error) + '</div>\n';
  };

  // VS Code's built-in GFM renderer may replace our blockquote renderer, so use
  // a trusted, narrowly-scoped style token as a fallback when labels are disabled.
  md.core.ruler.push('manuscript_callout_labels_style', (state: StateCore) => {
    if (getPreviewEnvironment(state).calloutLabels !== false) return;
    const token = new state.Token('manuscript_style', '', 0);
    token.content = '<style>\n.markdown-alert > .markdown-alert-title { display: none !important; }\n</style>\n';
    state.tokens.unshift(token);
  });

  // Remap token .map values from preprocessed line numbers back to original
  // source line numbers so VS Code's data-line scroll sync attributes are correct.
  // Must run after all other core rules that create or modify tokens.
  md.core.ruler.push('manuscript_scroll_sync_remap', (state: StateCore) => {
    const { lineMap, parentLines } = getPreviewEnvironment(state);
    if (!lineMap || !parentLines || (lineMap.isIdentity && parentLines.isIdentity)) return;
    const combined = LineMap.chain(parentLines, lineMap);
    for (const token of state.tokens) {
      if (!token.map) continue;
      const map = token.meta?.manuscriptMapIsOriginal ? parentLines : combined;
      token.map = [map.remap(token.map[0]), map.remap(token.map[1])];
    }
  });

  // A citation is text, as to export, once linkify and the rules that read
  // text tokens, which export runs on none in one, are done: the host's
  // heading IDs and an image's alt text are made of text tokens alone.
  // Whatever the source holds, as a grid table's cells, which preprocessing
  // writes as a placeholder, have tokens of their own. So is a
  // cross-reference, a value or a note's reference in an image's alt text, its
  // content as written, which export writes there too, as of
  // `![See @fig-map](map.png)`, though not
  // in a figure's caption, which captionsRule copied from it.
  md.core.ruler.push('manuscript_citation_text', (state: StateCore) => {
    const citationsAsText = (tokens: Token[] | null, inImage: boolean): void => {
      for (const token of tokens ?? []) {
        if (token.type === 'manuscript_citation' || inImage && (token.type === 'manuscript_cross_reference' || token.type === 'manuscript_value' || token.type === 'footnote_ref')) token.type = 'text';
        citationsAsText(token.children, inImage || token.type === 'image');
      }
    };
    citationsAsText(state.tokens, false);
  });
  md.use(criticBreaksLeftOver);
  // A citation, a text token to the host's rules (see manuscript_citation_text),
  // as the citations rule rendered it
  const renderText = md.renderer.rules.text;
  md.renderer.rules.text = (tokens, idx, options, env, self) => {
    const lazy = tokens[idx].meta?.manuscriptCitationHtml;
    const html = typeof lazy === 'function' ? lazy() : lazy;
    if (typeof html === 'string') return html;
    return renderText ? renderText(tokens, idx, options, env, self) : escapeHtmlText(tokens[idx].content);
  };

  // Register renderers for each Manuscript Markdown token type
  for (const pattern of patterns) {
    md.renderer.rules[`manuscript_markdown_${pattern.name}_open`] = (tokens, idx) => {
      const token = tokens[idx];
      const className = token.attrGet('class') || pattern.cssClass;
      const dataComment = token.attrGet('data-comment');
      let attrs = `class="${className}"`;
      if (dataComment) {
        attrs += dataCommentAttr(dataComment);
      }
      return `<${pattern.htmlTag} ${attrs}>`;
    };
    
    md.renderer.rules[`manuscript_markdown_${pattern.name}_close`] = (tokens, idx) => {
      const token = tokens[idx];
      return `</${token.tag}>`;
    };
  }
  
  // Special renderers for substitution sub-parts
  md.renderer.rules['manuscript_markdown_substitution_old_open'] = (tokens, idx) => {
    const token = tokens[idx];
    const className = token.attrGet('class') || '';
    return `<del class="${className}">`;
  };
  
  md.renderer.rules['manuscript_markdown_substitution_old_close'] = () => {
    return '</del>';
  };
  
  md.renderer.rules['manuscript_markdown_substitution_new_open'] = (tokens, idx) => {
    const token = tokens[idx];
    const className = token.attrGet('class') || '';
    return `<ins class="${className}">`;
  };
  
  md.renderer.rules['manuscript_markdown_substitution_new_close'] = () => {
    return '</ins>';
  };
  
  // Renderer for ==highlight== patterns
  md.renderer.rules['manuscript_markdown_format_highlight_open'] = (tokens, idx) => {
    const token = tokens[idx];
    const className = token.attrGet('class') || 'manuscript-markdown-format-highlight';
    const dataComment = token.attrGet('data-comment');
    let attrs = `class="${className}"`;
    if (dataComment) {
      attrs += dataCommentAttr(dataComment);
    }
    return `<mark ${attrs}>`;
  };
  
  md.renderer.rules['manuscript_markdown_format_highlight_close'] = () => {
    return '</mark>';
  };

  // A figure's caption, around its title, number and text (see figuresRule)
  md.renderer.rules['manuscript_figcaption_open'] = () => '<figcaption>';
  md.renderer.rules['manuscript_figcaption_close'] = () => '</figcaption>';

  // Renderer for range markers ({#id} and {/id}) without matching comments — render as empty string
  md.renderer.rules['manuscript_markdown_range_marker'] = () => {
    return '';
  };

  // Renderers for ID-based comment ranges (range markers with matching comments)
  md.renderer.rules['manuscript_markdown_comment_range_open'] = (tokens, idx) => {
    const token = tokens[idx];
    const className = token.attrGet('class') || 'manuscript-markdown-comment-range';
    const dataComment = token.attrGet('data-comment');
    let attrs = `class="${className}"`;
    if (dataComment) {
      attrs += dataCommentAttr(dataComment);
    }
    return `<span ${attrs}>`;
  };

  md.renderer.rules['manuscript_markdown_comment_range_close'] = () => {
    return '</span>';
  };

  // Renderer for standalone comment indicators (comments not associated with annotated text)
  md.renderer.rules['manuscript_markdown_comment_indicator'] = (tokens, idx) => {
    const token = tokens[idx];
    const dataComment = token.attrGet('data-comment') || '';
    return '<span class="manuscript-markdown-comment-indicator"' + dataCommentAttr(dataComment) + '></span>';
  };

  // GFM disallowed raw HTML tags must be rendered as escaped text, not live HTML.
  md.renderer.rules.html_inline = (tokens, idx) => {
    const content = tokens[idx].content || '';
    return isGfmDisallowedRawHtml(content) ? escapeHtmlText(content) : content;
  };
  md.renderer.rules.html_block = (tokens, idx) => {
    const token = tokens[idx];
    const content = renderHtmlCellReferences(token);
    if (isGfmDisallowedRawHtml(content)) {
      return '<p>' + escapeHtmlText(content) + '</p>\n';
    }
    if (token.map) {
      return '<div data-line="' + token.map[0] + '">' + filterGfmDisallowedTags(content) + '</div>\n';
    }
    return filterGfmDisallowedTags(content);
  };

  // Trusted internal style blocks injected by manuscript rules — bypass GFM filtering.
  md.renderer.rules.manuscript_style = (tokens, idx) => {
    const lazy = tokens[idx].meta?.manuscriptStyleHtml;
    return (typeof lazy === 'function' ? lazy() : tokens[idx].content) || '';
  };

  // GFM task list rendering.
  md.renderer.rules.list_item_open = (tokens, idx, options, env, self) => {
    const checked = tokens[idx].meta?.taskChecked;
    if (checked !== undefined) {
      tokens[idx].attrJoin('class', 'task-list-item');
    }
    const rendered = self.renderToken(tokens, idx, options);
    if (checked === undefined) return rendered;
    const checkbox = `<input class="task-list-item-checkbox" type="checkbox" disabled${checked ? ' checked' : ''}> `;
    return rendered + checkbox;
  };

  md.renderer.rules.blockquote_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const alertType: GfmAlertType | undefined = token.meta?.gfmAlertType;
    if (!alertType) {
      return self.renderToken(tokens, idx, options);
    }
    const dataLine = token.map ? ' data-line="' + token.map[0] + '"' : '';
    const previewEnv = env as PreviewEnvironment;
    const colorScheme = previewEnv.colorScheme;
    const schemeClass = colorScheme && ALLOWED_PREVIEW_SCHEMES.has(colorScheme) ? ' color-scheme-' + colorScheme : '';
    const blockquote = '<blockquote' + dataLine + ' class="markdown-alert markdown-alert-' + alertType + schemeClass + '">';
    if (previewEnv.calloutLabels === false) return blockquote + '\n';
    const title = token.meta?.gfmAlertTitle || gfmAlertTitle(alertType);
    return blockquote + '<p class="markdown-alert-title">' + alertOcticonSvg(alertType) + ' ' + escapeHtmlText(title) + '</p>\n';
  };

}

/** `text` as a CSS string, in quotes: a frontmatter value, which could
 *  otherwise end the declaration, or the <style> element, it's written in */
function cssString(text: string): string {
  return '"' + text.replace(/[^\p{L}\p{N} _.,'-]/gu, ch => '\\' + ch.codePointAt(0)!.toString(16) + ' ') + '"';
}
