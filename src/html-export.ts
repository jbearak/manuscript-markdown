// HTML export: the paper as one web page, which opens in any browser with
// nothing else beside it.
//
// The page is what the preview shows (src/preview/), by the same parser and
// renderers, so captions, citations, notes, values, tables and diagrams are
// decided where they are for the preview. This module only makes that a page
// for others:
//
// - Comments, Word's and HTML's alike, are for the authors, so the page holds
//   none, nor what the preview keeps for its popups: a citation's place in
//   the .bib file and its attached files, or a value's in its file. A
//   citation's popup has its entries alone (see readerEntryHtml in
//   preview/preview-citations.ts).
// - Its images are in it, those export may embed (see paper-images.ts).
// - Its equations are those Word gets, as MathML (see html/mathml.ts), where
//   VS Code's preview has KaTeX of its own.
// - It runs no script: a Content-Security-Policy refuses any that raw HTML in
//   the Markdown brings, which can come from someone else's Word file.
//   So the way back from a figure, a table or a note is links and CSS alone (see
//   returnLinks), and a citation's popup CSS.

import { Markdown, Token, type StateBlock, type StateCore, type StateInline } from './markdown';
import type { BibtexEntry } from './bibtex-parser';
import { basename, dirname, extname, posix, resolve, win32 } from 'path';
import { getDefaultColorScheme } from './alert-colors';
import { crossRefLabel } from './citation-syntax';
import { restoreCriticLineBreaks } from './critic-markup';
import { splitCriticMarkupInMath, type CriticMathPart } from './critic-math';
import type { EmbedResolver } from './embed-preprocess';
import { MAX_NAME_LENGTH, parseFrontmatter, type ColorScheme, type Frontmatter } from './frontmatter';
import { escapeHtmlText, filterGfmDisallowedTags, isGfmDisallowedRawHtml } from './gfm';
import { extractHtmlTables, htmlAttribute, htmlPieceAt } from './html-table-parser';
import { fontCss, fontSettingsCss, titleLineCss } from './html/font-settings';
import { PAGE_CSS } from './html/styles';
import { ommlToMathml } from './html/mathml';
import { getImageContentType } from './image-utils';
import { DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt } from './math-delimiters';
import { titlePieces } from './md-to-docx';
import { equationViewLatex, generateMathXml, generateTrackedMathXml, trackedEquationLatex } from './md-to-docx-citations';
import { TABLE_FONT_RE, TABLE_FONT_SIZE_RE, isTrackedMathPart, parseMarkdownImageDimension } from './md-to-docx-parse';
import { mermaidRenderer } from './mermaid/load';
import { normalizeNewlines } from './newlines';
import { imageFileOf, readImageFile } from './paper-images';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './preview/manuscript-markdown-plugin';
import { renderHtmlCellReferences } from './preview/preview-footnotes';

export interface HtmlExportOptions {
  /** The Markdown file's path, which its files are found from */
  documentPath: string;
  /** The .bib file's text, as Word export takes it */
  bibtex?: string;
  /** The entries of `bibtex`, where Word export, run first, has read them */
  entries?: Map<string, BibtexEntry>;
  /** Where downloaded CSL styles are kept */
  cslCacheDir?: string;
  colors?: ColorScheme;
  embedResolver?: EmbedResolver;
  maxDtaFileSize?: number;
  /** Whether the page shows the paper with its tracked changes accepted, as
   *  the preview with no markup does, and not each change as marked */
  acceptChanges?: boolean;
}

/** The bytes of all the images in a page, each time it shows one, as each
 *  is written there: base64 takes a third more, and a string has a limit */
const MAX_PAGE_IMAGE_BYTES = 256 * 1_048_576;

/** No script, frame, form or stylesheet from anywhere, whatever raw HTML asks for */
const CONTENT_SECURITY_POLICY = "default-src 'none'; img-src * data:; media-src * data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/** The page's images: each file read once, and written in as a data URI */
class PageImages {
  private read = new Map<string, { data: Uint8Array; uri: string } | string>();
  private left = MAX_PAGE_IMAGE_BYTES;
  constructor(private options: HtmlExportOptions, private warnings: string[]) {}

  /** What the page has in place of the image URL `url`: a data URI, `url`
   *  itself where it's elsewhere on the web or a file that isn't embedded,
   *  or nothing, for a file whose path says where the author's files are:
   *  an absolute one's, or one outside the project */
  source(url: string): string | undefined {
    if (/^(?:https?:|data:|\/\/)/i.test(url)) return url;
    let src = url;
    try { src = decodeURIComponent(url); } catch { /* a malformed escape is the path's own */ }
    const file = imageFileOf(src, this.options);
    const unread = (warning: string) => {
      this.warnings.push(warning);
      const { documentPath, embedResolver } = this.options;
      const outside = embedResolver?.project && !embedResolver.project.has(resolve(dirname(documentPath), src), documentPath);
      return outside || /^file:/i.test(src) || posix.isAbsolute(src) || win32.isAbsolute(src) ? undefined : url;
    };
    if (typeof file === 'string') return unread(file);
    let image = this.read.get(file.absPath);
    if (image === undefined || typeof image !== 'string' && image.data.length > this.left) {
      const data = readImageFile(src, file.absPath, this.left);
      image = typeof data === 'string' ? data
        : { data, uri: 'data:' + getImageContentType(file.ext) + ';base64,' + Buffer.from(data).toString('base64') };
      this.read.set(file.absPath, image);
    }
    if (typeof image === 'string') return unread(image);
    this.left -= image.data.length;
    return image.uri;
  }
}

/** The end of what a browser takes for a comment at `at`, a processing
 *  instruction or character data, or undefined where none starts there */
function bogusCommentEnd(html: string, at: number): number | undefined {
  if (!/^<[?!](?!--)/.test(html.slice(at, at + 4))) return undefined;
  const close = html.startsWith('<?', at) ? '?>' : html.startsWith('<![CDATA[', at) ? ']]>' : '>';
  const end = html.indexOf(close, at);
  return end < 0 ? html.length : end + close.length;
}

/** Where a comment starts in an HTML block's `html` that it doesn't end */
function openCommentIn(html: string): number | undefined {
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    if (piece.kind === 'comment' && piece.rest) return at;
    at = piece.end;
  }
  return undefined;
}

/** The rest of each comment that its HTML block leaves open, as at a blank
 *  line, taken out: markdown-it reads it as Markdown, to the --> in some
 *  block after. Before its headings, figures and notes are numbered, or a
 *  note it alone refers to is listed. One that ends nowhere in the text, or
 *  in its note, ends with its block. */
function openCommentsRule(state: StateCore): void {
  const { tokens } = state;
  const kept: Token[] = [];
  const endsIn = (token: Token) => token.content.includes('-->') || !!token.children?.some(child => child.content.includes('-->'));
  const isNote = (token: Token) => token.type === 'manuscript_footnote_open' || token.type === 'manuscript_footnote_close';
  // Where the last search for an end that found none stopped
  let searched = -1;
  // The block the comment at hand ends in, or -1 outside one
  let end = -1;
  // Where each block that starts in it is in `kept`: one that ends in it too
  // is hidden whole, as a list
  const opens: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (end >= 0 && token.nesting === 0) {
      if (token.type === 'inline') {
        let open = true;
        // What's around the text stays, without a link's address
        token.children = token.children!.filter(child => {
          if (!open) return true;
          const at = child.content.indexOf('-->');
          if (at >= 0) {
            open = false;
            child.content = child.content.slice(at + 3);
            return child.type === 'text';
          }
          child.attrs = null;
          return child.nesting !== 0;
        });
        const before = kept[kept.length - 1];
        if (!token.children.some(child => child.nesting === 0) && /^(?:paragraph|heading)_open$/.test(before.type)) {
          kept.pop();
          opens.pop();
          i++;
        } else kept.push(token);
      } else if (i === end) {
        token.content = token.content.slice(token.content.indexOf('-->') + 3);
        // A fence's language is on its first line, in the comment
        token.info = '';
        kept.push(token);
      }
      if (i < end) continue;
      end = -1;
      opens.length = 0;
    } else {
      if (end >= 0 && token.nesting === 1) opens.push(kept.length);
      kept.push(token);
      if (end >= 0 && token.nesting === -1 && opens.length) kept.length = opens.pop()!;
    }
    const start = token.type === 'html_block' ? openCommentIn(token.content) : undefined;
    if (start === undefined) continue;
    if (i >= searched) {
      let k = i + 1;
      while (k < tokens.length && !isNote(tokens[k]) && !endsIn(tokens[k])) k++;
      if (k < tokens.length && !isNote(tokens[k])) end = k;
      else searched = k;
    }
    token.content = token.content.slice(0, start);
  }
  state.tokens = kept;
}

/** The font and size a raw HTML table's tag gives it, of those Word export
 *  reads there (see HtmlTableMeta in html-table-parser.ts) */
function tableTagFont(tag: string): { font?: string; size?: number } {
  const size = Number(/^\d+(?:\.\d+)?/.exec(htmlAttribute(tag, 'data-font-size')?.value.trim() ?? '')?.[0]);
  const font = htmlAttribute(tag, 'data-font')?.value.trim().replace(/\s+/g, ' ');
  return {
    font: font && font.length <= MAX_NAME_LENGTH ? font : undefined,
    size: Number.isFinite(size) && size > 0 ? size : undefined,
  };
}

const isTableTag = (tag: string) => /^<table(?=[\s/>])/i.test(tag);

/** Where the first table's tag starts in an HTML block, 'comments' for a block
 *  of nothing else, or undefined for any other */
function firstTable(html: string): number | 'comments' | undefined {
  let comments = true;
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    const text = html.slice(at, piece.end);
    if (piece.kind === 'tag' && isTableTag(text)) return at;
    if (piece.kind !== 'comment' && text.trim()) comments = false;
    at = piece.end;
  }
  return comments ? 'comments' : undefined;
}

/** Each table's own font and size, from the comments right before it, the
 *  nearest first, as Word export reads them (see applyTableDirectives in
 *  md-to-docx-parse.ts): the first table's of an HTML block, whose
 *  attributes hold over them, or a Markdown one's style. After block
 *  parsing, before a caption goes between the two. */
function tableFontsRule({ tokens }: StateCore): void {
  let table: { token: Token; start?: number; font?: string; size?: number } | undefined;
  const finish = () => {
    if (table?.font || table?.size) {
      const { token, font, size } = table;
      if (table.start !== undefined) {
        const { content } = token;
        // The first export reads, which one with no rows isn't
        const start = extractHtmlTables(content).find(({ rows }) => rows.length)?.start ?? table.start;
        const own = tableTagFont(content.slice(start, htmlPieceAt(content, start).end));
        // Before one it has with no value to read, as a browser reads the first
        const attributes = (font && !own.font ? ' data-font="' + escapeHtmlText(font) + '"' : '')
          + (size && !own.size ? ' data-font-size="' + size + '"' : '');
        const at = start + '<table'.length;
        token.content = content.slice(0, at) + attributes + content.slice(at);
      } else token.attrSet('style', fontCss(font, size).join('; '));
    }
    table = undefined;
  };
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    const first = token.type === 'html_block' ? firstTable(token.content) : undefined;
    if (first !== 'comments') {
      finish();
      if (token.type === 'table_open' || first !== undefined) table = { token, start: first };
    } else if (table) {
      const comment = token.content.trim();
      const size = parseFloat(TABLE_FONT_SIZE_RE.exec(comment)?.[1] ?? '');
      const font = TABLE_FONT_RE.exec(comment)?.[1].trim();
      if (Number.isFinite(size) && size > 0) table.size ??= size;
      else if (font && font.length <= MAX_NAME_LENGTH) table.font ??= font;
    }
  }
  finish();
}

/** A raw HTML table's tag with its data-font and data-font-size as its style */
function styledTable(tag: string): string {
  const { font, size } = tableTagFont(tag);
  const css = fontCss(font, size);
  if (!css.length) return tag;
  const style = htmlAttribute(tag, 'style');
  // What its own style sets holds
  const attribute = ' style="' + escapeHtmlText([...css, ...style?.value ? [style.value] : []].join('; ')) + '"';
  const rest = style ? tag.slice(0, style.start) + tag.slice(style.end) : tag;
  return rest.slice(0, '<table'.length) + attribute + rest.slice('<table'.length);
}

/** Raw HTML as the page has it: without comments, nor a tag that says where
 *  the page goes or what else it loads, and with its images in it */
function pageHtml(html: string, images: PageImages): string {
  let out = '';
  for (let at = 0; at < html.length;) {
    const bogus = bogusCommentEnd(html, at);
    if (bogus !== undefined) {
      at = bogus;
      continue;
    }
    const piece = htmlPieceAt(html, at);
    let text = html.slice(at, piece.end);
    at = piece.end;
    if (piece.kind === 'comment' || piece.kind === 'tag' && /^<(?:meta|base|link)(?=[\s/>])/i.test(text)) continue;
    if (piece.kind === 'tag' && isTableTag(text)) text = styledTable(text);
    const isImage = piece.kind === 'tag' && /^<img(?=[\s/>])/i.test(text);
    // Its other sizes' files, which a browser would show in place of src
    const others = isImage ? htmlAttribute(text, 'srcset') : undefined;
    if (others) text = text.slice(0, others.start) + text.slice(others.end);
    const src = isImage ? htmlAttribute(text, 'src') : undefined;
    if (!src) {
      out += text;
      continue;
    }
    const source = images.source(src.value);
    out += text.slice(0, src.start) + (source === undefined ? '' : 'src="' + escapeHtmlText(source) + '"') + text.slice(src.end);
  }
  return out;
}

/** The frontmatter's lines, which show nothing: the page's title is written
 *  apart, and its settings are read where they're used */
function frontmatterRule(state: StateBlock, startLine: number, _endLine: number, silent: boolean): boolean {
  if (startLine !== 0 || state.level !== 0 || !state.src.startsWith('---')) return false;
  const { body } = parseFrontmatter(state.src);
  if (body.length === state.src.length) return false;
  // All of it where the paper has nothing else
  if (!silent) state.line = body ? state.src.slice(0, state.src.length - body.length).split('\n').length - 1 : state.lineMax;
  return true;
}

/** An equation, as Word export reads one (see mathRule in
 *  md-to-docx-parse.ts), but for inline math that a comment splits, or a
 *  highlight one equation can't hold, which the preview's own rule after
 *  this splits alike. One that `acceptChanges` leaves nothing of is in a
 *  deletion, which the preview drops with a paragraph or row it's alone in. */
function mathRule(state: StateInline, silent: boolean, acceptChanges = false): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x24) return false;
  const match = findDollarMathAt(state.src, state.pos, DOCX_DOLLAR_MATH_OPTIONS);
  if (match?.kind !== 'math') return false;
  const content = state.src.slice(match.contentStart, match.contentEnd);
  const display = match.delimiterLength === 2;
  const parts = display ? undefined : splitCriticMarkupInMath(content);
  if (parts && !(parts.every(isTrackedMathPart) && (!parts.some(part => part.type === 'highlight') || trackedEquationLatex(parts) !== undefined))) return false;
  if (!silent) {
    const changed = acceptChanges ? splitCriticMarkupInMath(content) : undefined;
    const deleted = !!changed && !equationViewLatex(changed, true).trim();
    if (deleted) state.push('manuscript_markdown_deletion_open', 'del', 1);
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = content;
    token.meta = { display };
    if (deleted) state.push('manuscript_markdown_deletion_close', 'del', -1);
  }
  state.pos = match.end;
  return true;
}

/** An equation's `parts` with its changes accepted, and its highlights */
function acceptedParts(parts: CriticMathPart[]): CriticMathPart[] {
  const accepted: CriticMathPart[] = [];
  for (let at = 0; at < parts.length;) {
    let end = at;
    while (end < parts.length && parts[end].type !== 'highlight') end++;
    if (end > at) accepted.push({ type: 'math', content: equationViewLatex(parts.slice(at, end), true) });
    if (end < parts.length) accepted.push(parts[end]);
    at = end + 1;
  }
  return accepted;
}

function equationHtml(token: Token, acceptChanges = false): string {
  const display = !!token.meta?.display;
  const latex = restoreCriticLineBreaks(token.meta?.manuscriptMathSource ?? token.content);
  if (!latex.trim()) return '';
  // Its unsupported commands are in Word export's warnings, which HTML's hold.
  // A comment in display math splits nothing in Word, which has it as LaTeX.
  const written = splitCriticMarkupInMath(latex)?.filter(part => part.type !== 'comment');
  const parts = written && acceptChanges ? acceptedParts(written) : written;
  const omml = parts
    ? generateTrackedMathXml(parts, (element, content) => '<' + element + '>' + content + '</' + element + '>', undefined, display)
    : generateMathXml(latex, display);
  const math = ommlToMathml(omml, display);
  return display ? '<span class="equation">' + math + '</span>' : math;
}

const hasComment = (token: Token) => token.attrIndex('data-comment') >= 0;

/** `children` without comments, nor the marks that show where one is. Text highlighted for a comment alone, as
 *  `{==text==}{>>comment<<}`, isn't, as Word has none there. */
function withoutComments(children: Token[]): Token[] {
  const kept: Token[] = [];
  let depth = 0;
  // Whether each highlight open is a comment's
  const highlights: boolean[] = [];
  for (const child of children) {
    if (child.type === 'manuscript_markdown_comment_open') depth++;
    else if (child.type === 'manuscript_markdown_comment_close') depth--;
    else if (depth === 0) {
      if (/^manuscript_markdown_(?:comment_indicator|range_marker|comment_range_open|comment_range_close)$/.test(child.type)) continue;
      if (child.type === 'html_inline' && /^<[!?]/.test(child.content)) continue;
      if (child.type === 'manuscript_markdown_highlight_open') {
        highlights.push(hasComment(child));
        if (hasComment(child)) continue;
      } else if (child.type === 'manuscript_markdown_highlight_close' && highlights.pop()) continue;
      if (child.attrs) child.attrs = child.attrs.filter(([name]) => !name.startsWith('data-comment'));
      if (child.children) child.children = withoutComments(child.children);
      kept.push(child);
    }
  }
  return kept;
}

/** The size a `{width=300}` after an image gives it, which the image takes,
 *  as in Word export (see processInlineChildren in md-to-docx-parse.ts).
 *  Before markdown-it joins an escaped brace, which is text, to the rest. */
function imageSizesRule(state: StateCore): void {
  for (const { children } of state.tokens) {
    if (!children) continue;
    children.forEach((image, k) => {
      const next = children[k + 1];
      if (image.type !== 'image' || image.meta?.figure || next?.type !== 'text') return;
      const block = /^\{([^}]+)\}/.exec(next.content);
      if (!block) return;
      next.content = next.content.slice(block[0].length);
      for (const name of ['width', 'height'] as const) {
        const size = parseMarkdownImageDimension(block[1], name);
        if (size) image.attrSet(name, String(size));
      }
    });
  }
}

/** A heading's ID, as VS Code's preview and GitHub make one of its text, so
 *  that a link to #methods goes to it */
function headingId(inline: Token, taken: Set<string>): string {
  const text = (inline.children ?? []).map(child => child.type === 'text' || child.type === 'code_inline' ? child.content : child.type === 'softbreak' ? ' ' : '').join('');
  const slug = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
  let id = slug;
  for (let k = 1; taken.has(id); k++) id = slug + '-' + k;
  taken.add(id);
  return id;
}

/** Gives each link to a figure, a table or a note a place of its own to go to
 *  there, with a link back to that one, which the page's CSS shows only while
 *  that place is where the page is (`:target`), so that a reader gets back to
 *  the one they followed, of any number, without a script. `ids` are those
 *  the page has. */
function returnLinks(tokens: Token[], ids: Set<string>): void {
  const unique = (id: string) => {
    while (ids.has(id)) id += '-';
    ids.add(id);
    return id;
  };
  // The links back at each figure's or table's label, whose first its links go to
  const captioned = new Map<string, { inline: Token; places: Token[] }>();
  const notes = new Map<string, { references: string[]; places: Token[] }>();
  tokens.forEach((token, i) => {
    const label = token.type === 'paragraph_open' ? token.attrGet('id') : undefined;
    if (label && !captioned.has(label)) captioned.set(label, { inline: tokens[i + 1], places: [] });
    if (token.type === 'manuscript_footnote_open') {
      notes.set(token.meta.label, { references: [], places: [] });
      ids.add('mm-fn-' + token.meta.label);
    }
  });
  // A place for the link `reference`, whose ID is there already for a note's
  const placeFor = (places: Token[], label: string, reference?: string): { id: string; reference: string } => {
    const n = places.length + 1;
    const place = new Token('html_return', '', 0);
    place.meta = { id: unique(label + '-from-' + n), reference: reference ?? unique(label + '-ref-' + n) };
    places.push(place);
    return place.meta;
  };
  for (const { children } of tokens) {
    for (const child of children ?? []) {
      if (child.type === 'footnote_ref') {
        const note = child.meta?.number === undefined ? undefined : notes.get(child.meta.label);
        if (!note) continue;
        note.references.push(child.meta.id);
        // One in a link's text is no link
        if (!child.meta.inLink) child.meta = { ...child.meta, place: placeFor(note.places, 'mm-fn-' + child.meta.label, child.meta.id).id };
        continue;
      }
      const href = child.type === 'link_open' ? child.attrGet('href') : undefined;
      const label = href?.startsWith('#') ? href.slice(1)
        : child.type === 'manuscript_cross_reference' && child.meta?.shown !== undefined ? crossRefLabel(child.meta.key) : undefined;
      const target = label === undefined ? undefined : captioned.get(label);
      if (!target) continue;
      const { id, reference } = placeFor(target.places, label!);
      if (href) {
        child.attrSet('href', '#' + id);
        child.attrSet('id', reference);
      } else child.meta = { ...child.meta, id: reference, place: id };
    }
  }
  for (const { inline, places } of captioned.values()) if (places.length) inline.children = [...places, ...inline.children!];
  for (const token of tokens) {
    if (token.type !== 'manuscript_footnote_open' && token.type !== 'manuscript_footnote_close') continue;
    const { references, places } = notes.get(token.meta.label)!;
    // Without those in comments, which the page hasn't
    if (references.length) token.meta = { ...token.meta, references };
    if (token.type === 'manuscript_footnote_close') token.children = places;
  }
}

/** The preview's tokens as the page has them, the last of the core rules */
function pageRule(state: StateCore): void {
  const kept: Token[] = [];
  const { tokens } = state;
  // A figure's or a table's, which cross-references go to
  const ids = new Set(tokens.flatMap(token => token.attrGet('id') ?? []));
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // The line it's on, which the preview scrolls by
    token.map = null;
    if (token.type === 'html_block' && token.content.startsWith('<span data-manuscript-color-scheme=')) continue;
    const inline = tokens[i + 1];
    if (token.nesting === 1 && inline?.type === 'inline' && inline.children) {
      inline.children = withoutComments(inline.children);
      // A paragraph of comments alone
      if (token.type === 'paragraph_open' && inline.children.every(child => child.type === 'softbreak' || child.type === 'hardbreak' || child.type === 'text' && /^[ \t\n]*$/.test(child.content))) {
        i += 2;
        continue;
      }
      if (token.type === 'heading_open') token.attrSet('id', headingId(inline, ids));
    }
    kept.push(token);
  }
  returnLinks(kept, ids);
  state.tokens = kept;
}

function pageParser(options: HtmlExportOptions, images: PageImages): ManuscriptMarkdownIt {
  // As export's parser and the preview's are set
  const md: ManuscriptMarkdownIt = new Markdown({ html: true, linkify: true });
  manuscriptMarkdownPlugin(md);
  md.manuscriptColors = options.colors ?? getDefaultColorScheme();
  md.manuscriptEmbedResolver = options.embedResolver;
  md.manuscriptEmbedOptions = { maxDtaFileSize: options.maxDtaFileSize };
  md.manuscriptDocumentPath = options.documentPath;
  md.manuscriptCitationOptions = {
    cslCacheDir: options.cslCacheDir,
    forReaders: true,
    readBibliography: () => options.bibtex === undefined ? undefined : { path: 'references.bib', text: options.bibtex },
    entries: options.entries,
    acceptChanges: options.acceptChanges,
  };
  if (options.acceptChanges) md.manuscriptPreviewMarkup = 'none';
  md.manuscriptDiagrams = (source, font) => {
    const result = mermaidRenderer().renderMermaid(source, font);
    return result.ok ? { ok: true, svg: result.diagram.svg, kind: result.diagram.kind } : result;
  };

  md.block.ruler.before('table', 'html_frontmatter', frontmatterRule);
  md.inline.ruler.before('manuscript_markdown_critic_math', 'html_math', (state, silent) => mathRule(state, silent, options.acceptChanges));
  md.core.ruler.after('block', 'html_table_fonts', tableFontsRule);
  md.core.ruler.after('inline', 'html_open_comments', openCommentsRule);
  md.core.ruler.before('text_join', 'html_image_sizes', imageSizesRule);
  md.core.ruler.push('html_page', pageRule);

  const { rules } = md.renderer;
  rules.math_inline = (tokens, idx) => equationHtml(tokens[idx], options.acceptChanges);
  const imageHtml = rules.image!;
  rules.image = (tokens, idx, ...rest) => {
    const source = images.source(tokens[idx].attrGet('src') ?? '');
    if (source === undefined) tokens[idx].attrs = tokens[idx].attrs!.filter(([name]) => name !== 'src');
    else tokens[idx].attrSet('src', source);
    return imageHtml(tokens, idx, ...rest);
  };
  rules.html_inline = (tokens, idx) => {
    const { content } = tokens[idx];
    return isGfmDisallowedRawHtml(content) ? escapeHtmlText(content) : pageHtml(content, images);
  };
  rules.html_block = (tokens, idx) => {
    const content = renderHtmlCellReferences(tokens[idx]);
    return isGfmDisallowedRawHtml(content) ? '<p>' + escapeHtmlText(content.replace(/<!--[\s\S]*?(?:-->|$)/g, '')) + '</p>\n' : pageHtml(filterGfmDisallowedTags(content), images);
  };
  const valueHtml = rules.manuscript_value!;
  rules.manuscript_value = (tokens, idx, ...rest) => {
    const { shown } = tokens[idx].meta;
    return shown === undefined ? valueHtml(tokens, idx, ...rest) : escapeHtmlText(shown);
  };
  const crossReferenceHtml = rules.manuscript_cross_reference!;
  rules.manuscript_cross_reference = (tokens, idx, ...rest) => {
    const { id, place, shown } = tokens[idx].meta ?? {};
    return id === undefined ? crossReferenceHtml(tokens, idx, ...rest)
      : '<a id="' + escapeHtmlText(id) + '" href="#' + escapeHtmlText(place) + '" class="manuscript-markdown-cross-reference">' + escapeHtmlText(shown) + '</a>';
  };
  // Hidden by its attribute too, for a reader that drops the page's CSS
  const returnHtml = (tokens: Token[], idx: number) => '<span class="return" id="' + escapeHtmlText(tokens[idx].meta.id) + '"><a hidden href="#' + escapeHtmlText(tokens[idx].meta.reference)
    + '" title="Back to where you were in the text">\u21A9\uFE0E Back</a></span>';
  rules.html_return = returnHtml;
  // A \u21A9 for each of its references, where the preview's script has a choice of them
  rules.manuscript_footnote_close = (tokens, idx) => {
    const { children, meta } = tokens[idx];
    const { references } = meta as { references: string[] };
    return '</div>' + children!.map((_, k) => returnHtml(children!, k)).join('') + '<span class="backrefs">' + references.map((id, k) => {
      const title = references.length > 1 ? 'Back to reference ' + (k + 1) : 'Back to its reference';
      return '<a class="manuscript-markdown-footnote-backref" href="#' + escapeHtmlText(id) + '" title="' + title + '" aria-label="' + title + '">\u21A9\uFE0E' + (k ? '<sup>' + (k + 1) + '</sup>' : '') + '</a>';
    }).join(' ') + '</span></div>\n';
  };
  rules.manuscript_page_break = () => '<span class="page-break"></span>';
  rules.table_open = (tokens, idx, renderOptions, _env, self) => '<div class="table">' + self.renderToken(tokens, idx, renderOptions);
  rules.table_close = () => '</table></div>\n';
  return md;
}

/** A title line's text with its changes accepted */
const acceptedTitle = (line: string) => titlePieces(line).map(piece => 'text' in piece ? piece.text : piece.inserted).join('');

/** A title line's HTML, its changes marked as the text's are */
function titleHtml(line: string): string {
  return titlePieces(line).map(piece => 'text' in piece ? escapeHtmlText(piece.text)
    : (piece.deleted && '<del class="manuscript-markdown-deletion">' + escapeHtmlText(piece.deleted) + '</del>')
      + (piece.inserted && '<ins class="manuscript-markdown-addition">' + escapeHtmlText(piece.inserted) + '</ins>')).join('');
}

/** The title's paragraphs, each on a line, in its own font where the frontmatter gives one */
function titleBlockHtml(settings: Frontmatter): string {
  // A blank one shows nothing, but counts, as in Word
  const lines = settings.title!.map((line, i) => ({ line, css: titleLineCss(settings, i).join('; ') })).filter(({ line }) => line.trim());
  return '<h1 class="title">' + (lines[0].css
    ? lines.map(({ line, css }) => '<span style="display: block; ' + escapeHtmlText(css) + '">' + titleHtml(line) + '</span>').join('\n')
    : lines.map(({ line }) => titleHtml(line)).join('<br>\n')) + '</h1>\n';
}

/**
 * The paper `markdown` as a web page, and warnings of its images. What else
 * may be wrong with it, Word export's warnings say, which the caller gives
 * too, having made that first: it downloads a missing CSL style, and stops
 * at a value's warning where the paper asks it to.
 */
export function convertMdToHtml(markdown: string, options: HtmlExportOptions): { html: string; warnings: string[] } {
  // Without a byte order mark, which would hide the frontmatter's fence
  const source = normalizeNewlines(markdown.replace(/^\uFEFF/, ''));
  const { metadata } = parseFrontmatter(source);
  const warnings: string[] = [];
  const images = new PageImages(options, warnings);
  const body = pageParser(options, images).render(source, { currentDocument: options.documentPath });
  // Each line, a blank one too, as the fonts go by line
  const settings = options.acceptChanges ? { ...metadata, title: metadata.title?.map(acceptedTitle) } : metadata;
  const title = settings.title?.filter(line => line.trim()) ?? [];
  const name = title.map(line => acceptedTitle(line).trim()).join(' ')
    || basename(options.documentPath, extname(options.documentPath));
  const html = '<!DOCTYPE html>\n<html' + (metadata.locale ? ' lang="' + escapeHtmlText(metadata.locale) + '"' : '') + '>\n<head>\n<meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="' + CONTENT_SECURITY_POLICY + '">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + escapeHtmlText(name) + '</title>\n<style>\n' + PAGE_CSS + fontSettingsCss(metadata) + '</style>\n</head>\n<body>\n<main>\n'
    + (title.length ? titleBlockHtml(settings) : '')
    + body + '</main>\n</body>\n</html>\n';
  return { html, warnings: [...new Set(warnings)] };
}
