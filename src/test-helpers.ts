import MarkdownIt from 'markdown-it';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './preview/manuscript-markdown-plugin';
import type { ColorScheme } from './frontmatter';

/** Escape HTML entities the same way markdown-it does. */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strip all HTML tags from a string. */
export function stripHtmlTags(str: string): string {
  return str.replace(/<[^>]+>/g, '');
}

/** Filter out strings with Markdown or HTML special characters that would be transformed.
 *  An == with a later == is a format highlight, whatever lies between them (a
 *  space or a line break too), so a test that joins lines checks the joined text. */
export const hasNoSpecialSyntax = (s: string) => {
  return !/[\\`*_\[\]&<>"']/.test(s) && !/==[\s\S]*==/.test(s);
};

/** A markdown-it as VS Code's preview gives the extension, whose classes have
 *  the fields and methods of ours that a plugin uses (see markdown/index.ts) */
export function hostMarkdownIt(options: { html?: boolean; linkify?: boolean }): ManuscriptMarkdownIt {
  return new MarkdownIt(options) as unknown as ManuscriptMarkdownIt;
}

/** Create a MarkdownIt instance with the Manuscript Markdown plugin. */
export function createMarkdownItWithPlugin(colorScheme?: ColorScheme): ManuscriptMarkdownIt {
  const md = hostMarkdownIt({ html: true });
  if (colorScheme !== undefined) md.manuscriptColors = colorScheme;
  md.use(manuscriptMarkdownPlugin);
  return md;
}

/** Render input with the Manuscript Markdown plugin.
 *  Pass colorScheme to override the module-level default (e.g. 'github' to suppress the
 *  color marker span in tests that don't care about color scheme behavior). */
export function renderWithPlugin(input: string, colorScheme?: ColorScheme): string {
  return createMarkdownItWithPlugin(colorScheme).render(input);
}

/** `html` as the preview shows it without its citations' markup: each
 *  citation's text alone, without the span around it or its popup, and no
 *  bibliography or notes of missing keys after the body (see
 *  preview-citations.ts) */
export function withoutCitationMarkup(html: string): string {
  const bibliography = html.indexOf('<div class="manuscript-markdown-bibliography');
  if (bibliography >= 0) html = html.slice(0, bibliography);
  let out = '';
  // Each open span, as whether it's a citation's, its popup's, or another
  const spans: Array<'citation' | 'popup' | 'other'> = [];
  let popupDepth = 0;
  let at = 0;
  for (const tag of html.matchAll(/<(\/?)span\b([^>]*)>/g)) {
    if (popupDepth === 0) out += html.slice(at, tag.index);
    at = tag.index! + tag[0].length;
    if (tag[1]) {
      const kind = spans.pop();
      if (kind === 'popup') popupDepth--;
      else if (kind === 'other' && popupDepth === 0) out += tag[0];
      continue;
    }
    const kind = popupDepth > 0 || /class="manuscript-markdown-citation-popup"/.test(tag[2]) ? 'popup'
      : /class="manuscript-markdown-citation"/.test(tag[2]) ? 'citation' : 'other';
    spans.push(kind);
    if (kind === 'popup') popupDepth++;
    else if (kind === 'other') out += tag[0];
  }
  return out + (popupDepth === 0 ? html.slice(at) : '');
}

/** Render input as VS Code's preview does by default, with linkify on too,
 *  which reads the levels of the tokens the plugin's rules write. Tests of
 *  random text keep it off (see renderWithPlugin), as linkify links text
 *  that looks like a domain, as "a.co". */
export function renderLikePreview(input: string): string {
  const md = hostMarkdownIt({ html: true, linkify: true });
  md.use(manuscriptMarkdownPlugin);
  return md.render(input);
}

/** CriticMarkup type definitions for parameterized tests. */
export interface CriticType {
  name: string;
  open: string;
  close: string;
  cssClass: string;
  tag: string;
  /** For substitution: the separator between old and new text */
  separator?: string;
}

/** The 5 CriticMarkup types used in parameterized tests. */
export const CRITIC_TYPES: CriticType[] = [
  { name: 'addition', open: '{++', close: '++}', cssClass: 'manuscript-markdown-addition', tag: 'ins' },
  { name: 'deletion', open: '{--', close: '--}', cssClass: 'manuscript-markdown-deletion', tag: 'del' },
  { name: 'highlight', open: '{==', close: '==}', cssClass: 'manuscript-markdown-highlight', tag: 'mark' },
  { name: 'comment', open: '{>>', close: '<<}', cssClass: 'manuscript-markdown-comment', tag: 'span' },
  { name: 'substitution', open: '{~~', close: '~~}', cssClass: 'manuscript-markdown-substitution', tag: 'span', separator: '~>' },
];

/** CriticMarkup types excluding substitution (for simpler parameterized loops). */
export const SIMPLE_CRITIC_TYPES = CRITIC_TYPES.filter(t => t.name !== 'substitution');

/** Build a CriticMarkup pattern string from a type and content. */
export function buildCriticPattern(type: CriticType, content: string, newContent?: string): string {
  if (type.separator) {
    if (newContent === undefined) {
      throw new Error(
        'buildCriticPattern: newContent is required when CriticType.separator is set (type: ' + type.name + ')'
      );
    }
    return type.open + content + type.separator + newContent + type.close;
  }
  return type.open + content + type.close;
}

/** Typed CriticMarkup pattern extracted from markdown text. */
export interface CriticMarkupMatch {
  type: 'addition' | 'deletion' | 'substitution' | 'highlight' | 'comment';
  full: string;
  content: string;
  /** For substitution: the old text */
  oldText?: string;
  /** For substitution: the new text */
  newText?: string;
}

/**
 * Extract all CriticMarkup patterns from markdown text.
 * Returns typed objects with type, full match, and content.
 */
export function extractCriticMarkupPatterns(md: string): CriticMarkupMatch[] {
  const patterns: CriticMarkupMatch[] = [];
  const regex = /\{\+\+([\s\S]*?)\+\+\}|\{--([\s\S]*?)--\}|\{~~([\s\S]*?)~>([\s\S]*?)~~\}|\{==([\s\S]*?)==\}|\{>>([\s\S]*?)<<\}/g;
  let match;
  while ((match = regex.exec(md)) !== null) {
    if (match[1] !== undefined) {
      patterns.push({ type: 'addition', full: match[0], content: match[1] });
    } else if (match[2] !== undefined) {
      patterns.push({ type: 'deletion', full: match[0], content: match[2] });
    } else if (match[3] !== undefined) {
      patterns.push({ type: 'substitution', full: match[0], content: match[3] + '~>' + match[4], oldText: match[3], newText: match[4] });
    } else if (match[5] !== undefined) {
      patterns.push({ type: 'highlight', full: match[0], content: match[5] });
    } else if (match[6] !== undefined) {
      patterns.push({ type: 'comment', full: match[0], content: match[6] });
    }
  }
  return patterns;
}

/** A document's XML without the runs export puts before each hidden comment and
 *  image, as a file of an earlier version has it, or one in which Word joined
 *  the hidden runs beside them (see HIDDEN_START) */
export const withoutHiddenStarts = (xml: string): string => xml.replace(/<w:r><w:rPr><w:noProof\/><w:vanish\/>(?:(?!<\/w:r>)[^])*<\/w:r>/g, '');

/** How many times `work` calls a method of a string, `method`, with a string
 *  and arguments `counts` takes, for a test of how often it does something
 *  to a text that only shows as such calls */
export async function stringCalls(method: 'indexOf' | 'normalize', counts: (text: string, args: unknown[]) => boolean, work: () => unknown): Promise<number> {
  const prototype = String.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const original = prototype[method];
  let calls = 0;
  prototype[method] = function (this: string, ...args: unknown[]) {
    if (counts(String(this), args)) calls++;
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    prototype[method] = original;
  }
  return calls;
}

/** A .docx's custom properties, as `custom.xml`, but for the ID of the text it
 *  was exported from, which two papers that give Word the same don't share */
export function withoutSourceId(custom: string | undefined): string | undefined {
  return custom?.replace(/(name="MANUSCRIPT_SOURCE_1"><vt:lpwstr>)[0-9a-f]{40}/, '$1');
}
