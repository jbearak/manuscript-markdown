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
//   the .bib file, or a value's in its file.
// - Its images are in it, those export may embed (see paper-images.ts).
// - Its equations are those Word gets, as MathML (see html/mathml.ts), where
//   VS Code's preview has KaTeX of its own.
// - It runs no script: a Content-Security-Policy refuses any that raw HTML in
//   the Markdown brings, which can come from someone else's Word file.

import MarkdownIt from 'markdown-it';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type StateCore from 'markdown-it/lib/rules_core/state_core.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type Token from 'markdown-it/lib/token.mjs';
import { basename, extname } from 'path';
import { getDefaultColorScheme } from './alert-colors';
import { restoreCriticLineBreaks } from './critic-markup';
import { splitCriticMarkupInMath } from './critic-math';
import type { EmbedResolver } from './embed-preprocess';
import { parseFrontmatter, type ColorScheme } from './frontmatter';
import { escapeHtmlText, filterGfmDisallowedTags, isGfmDisallowedRawHtml } from './gfm';
import { htmlAttribute, htmlPieceAt } from './html-table-parser';
import { PAGE_CSS } from './html/styles';
import { ommlToMathml } from './html/mathml';
import { getImageContentType, parseImageDimension } from './image-utils';
import { DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt } from './math-delimiters';
import { titlePieces } from './md-to-docx';
import { generateMathXml, generateTrackedMathXml } from './md-to-docx-citations';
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
  /** Where downloaded CSL styles are kept */
  cslCacheDir?: string;
  colors?: ColorScheme;
  embedResolver?: EmbedResolver;
  maxDtaFileSize?: number;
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
   *  or nothing, for a file the paper may not show, whose path stays out too */
  source(url: string): string | undefined {
    if (/^(?:https?:|data:|\/\/)/i.test(url)) return url;
    let src = url;
    try { src = decodeURIComponent(url); } catch { /* a malformed escape is the path's own */ }
    const file = imageFileOf(src, this.options);
    if (typeof file === 'string') {
      this.warnings.push(file);
      const { project } = this.options.embedResolver ?? {};
      return project && file.endsWith(project.hint) ? undefined : url;
    }
    let image = this.read.get(file.absPath);
    if (image === undefined || typeof image !== 'string' && image.data.length > this.left) {
      const data = readImageFile(src, file.absPath, this.left);
      image = typeof data === 'string' ? data
        : { data, uri: 'data:' + getImageContentType(file.ext) + ';base64,' + Buffer.from(data).toString('base64') };
      this.read.set(file.absPath, image);
    }
    if (typeof image === 'string') {
      this.warnings.push(image);
      return url;
    }
    this.left -= image.data.length;
    return image.uri;
  }
}

/** Raw HTML as the page has it: without comments, nor a tag that says where
 *  the page goes or what else it loads, and with its images in it */
function pageHtml(html: string, images: PageImages): string {
  let out = '';
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    const text = html.slice(at, piece.end);
    at = piece.end;
    if (piece.kind === 'comment' || piece.kind === 'tag' && /^<(?:meta|base|link)(?=[\s/>])/i.test(text)) continue;
    const src = piece.kind === 'tag' && /^<img(?=[\s/>])/i.test(text) ? htmlAttribute(text, 'src') : undefined;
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
  if (!silent) state.line = state.src.slice(0, state.src.length - body.length).split('\n').length - 1;
  return true;
}

/** An equation, as Word export reads one (see mathRule in
 *  md-to-docx-parse.ts), but for inline math that a comment or a highlight
 *  splits, which the preview's own rule after this splits alike */
function mathRule(state: StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x24) return false;
  const match = findDollarMathAt(state.src, state.pos, DOCX_DOLLAR_MATH_OPTIONS);
  if (match?.kind !== 'math') return false;
  const content = state.src.slice(match.contentStart, match.contentEnd);
  const display = match.delimiterLength === 2;
  if (!display && splitCriticMarkupInMath(content)?.some(part => part.type === 'comment' || part.type === 'highlight')) return false;
  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = content;
    token.meta = { display };
  }
  state.pos = match.end;
  return true;
}

function equationHtml(token: Token): string {
  const display = !!token.meta?.display;
  const latex = restoreCriticLineBreaks(token.meta?.manuscriptMathSource ?? token.content);
  if (!latex.trim()) return '';
  // Its unsupported commands are in Word export's warnings, which HTML's hold.
  // A comment in display math splits nothing in Word, which has it as LaTeX.
  const parts = splitCriticMarkupInMath(latex)?.filter(part => part.type !== 'comment');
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
      for (const name of ['width', 'height']) {
        const value = new RegExp('(?:^|\\s)' + name + '=(?:"([^"]*)"|\'([^\']*)\'|(\\S+))', 'i').exec(block[1]);
        const size = value && parseImageDimension(value[1] ?? value[2] ?? value[3]);
        if (size) image.attrSet(name, String(size));
      }
    });
  }
}

/** A heading's ID, as VS Code's preview and GitHub make one of its text, so
 *  that a link to #methods goes to it */
function headingId(inline: Token, taken: Map<string, number>): string {
  const text = (inline.children ?? []).map(child => child.type === 'text' || child.type === 'code_inline' ? child.content : child.type === 'softbreak' ? ' ' : '').join('');
  const slug = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
  const count = taken.get(slug) ?? 0;
  taken.set(slug, count + 1);
  return count ? slug + '-' + count : slug;
}

/** The preview's tokens as the page has them, the last of the core rules */
function pageRule(state: StateCore): void {
  const kept: Token[] = [];
  const headings = new Map<string, number>();
  const { tokens } = state;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // The line it's on, which the preview scrolls by
    token.map = null;
    if (token.type === 'html_block' && (/^\s*<[?!](?!--)/.test(token.content) || token.content.startsWith('<span data-manuscript-color-scheme='))) continue;
    const inline = tokens[i + 1];
    if (token.nesting === 1 && inline?.type === 'inline' && inline.children) {
      inline.children = withoutComments(inline.children);
      // A paragraph of comments alone
      if (token.type === 'paragraph_open' && inline.children.every(child => child.type === 'softbreak' || child.type === 'hardbreak' || child.type === 'text' && /^[ \t\n]*$/.test(child.content))) {
        i += 2;
        continue;
      }
      if (token.type === 'heading_open') token.attrSet('id', headingId(inline, headings));
    }
    kept.push(token);
  }
  state.tokens = kept;
}

function pageParser(options: HtmlExportOptions, images: PageImages): ManuscriptMarkdownIt {
  // As export's parser and the preview's are set
  const md: ManuscriptMarkdownIt = new MarkdownIt({ html: true, linkify: true });
  md.linkify.set({ fuzzyLink: false });
  md.linkify.add('//', null);
  manuscriptMarkdownPlugin(md);
  md.manuscriptColors = options.colors ?? getDefaultColorScheme();
  md.manuscriptEmbedResolver = options.embedResolver;
  md.manuscriptEmbedOptions = { maxDtaFileSize: options.maxDtaFileSize };
  md.manuscriptDocumentPath = options.documentPath;
  md.manuscriptCitationOptions = {
    cslCacheDir: options.cslCacheDir,
    popups: false,
    readBibliography: () => options.bibtex === undefined ? undefined : { path: 'references.bib', text: options.bibtex },
  };
  md.manuscriptDiagrams = (source, font) => {
    const result = mermaidRenderer().renderMermaid(source, font);
    return result.ok ? { ok: true, svg: result.diagram.svg, kind: result.diagram.kind } : result;
  };

  md.block.ruler.before('table', 'html_frontmatter', frontmatterRule);
  md.inline.ruler.before('manuscript_markdown_critic_math', 'html_math', mathRule);
  md.core.ruler.before('text_join', 'html_image_sizes', imageSizesRule);
  md.core.ruler.push('html_page', pageRule);

  const { rules } = md.renderer;
  rules.math_inline = (tokens, idx) => equationHtml(tokens[idx]);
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
    return isGfmDisallowedRawHtml(content) ? '<p>' + escapeHtmlText(content) + '</p>\n' : pageHtml(filterGfmDisallowedTags(content), images);
  };
  const valueHtml = rules.manuscript_value!;
  rules.manuscript_value = (tokens, idx, ...rest) => {
    const { shown } = tokens[idx].meta;
    return shown === undefined ? valueHtml(tokens, idx, ...rest) : escapeHtmlText(shown);
  };
  rules.manuscript_page_break = () => '<span class="page-break"></span>';
  rules.table_open = (tokens, idx, renderOptions, _env, self) => '<div class="table">' + self.renderToken(tokens, idx, renderOptions);
  rules.table_close = () => '</table></div>\n';
  return md;
}

/** A title line's HTML, its changes marked as the text's are */
function titleHtml(line: string): string {
  return titlePieces(line).map(piece => 'text' in piece ? escapeHtmlText(piece.text)
    : (piece.deleted && '<del class="manuscript-markdown-deletion">' + escapeHtmlText(piece.deleted) + '</del>')
      + (piece.inserted && '<ins class="manuscript-markdown-addition">' + escapeHtmlText(piece.inserted) + '</ins>')).join('');
}

/**
 * The paper `markdown` as a web page, and warnings of its images. What else
 * may be wrong with it, Word export's warnings say, which the caller gives
 * too, having made that first: it downloads a missing CSL style, and stops
 * at a value's warning where the paper asks it to.
 */
export function convertMdToHtml(markdown: string, options: HtmlExportOptions): { html: string; warnings: string[] } {
  const source = normalizeNewlines(markdown);
  const { metadata } = parseFrontmatter(source);
  const warnings: string[] = [];
  const images = new PageImages(options, warnings);
  const body = pageParser(options, images).render(source, { currentDocument: options.documentPath });
  const title = metadata.title?.filter(line => line.trim()) ?? [];
  const name = title.map(line => titlePieces(line).map(piece => 'text' in piece ? piece.text : piece.inserted).join('').trim()).join(' ')
    || basename(options.documentPath, extname(options.documentPath));
  const html = '<!DOCTYPE html>\n<html' + (metadata.locale ? ' lang="' + escapeHtmlText(metadata.locale) + '"' : '') + '>\n<head>\n<meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="' + CONTENT_SECURITY_POLICY + '">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + escapeHtmlText(name) + '</title>\n<style>\n' + PAGE_CSS + '</style>\n</head>\n<body>\n<main>\n'
    + (title.length ? '<h1 class="title">' + title.map(titleHtml).join('<br>\n') + '</h1>\n' : '')
    + body + '</main>\n</body>\n</html>\n';
  return { html, warnings: [...new Set(warnings)] };
}
