// The preview and Word export read the same inline syntax in the same
// places (see inline-syntax.ts): each parser's tokens, as the kinds of span
// they read at the top of each paragraph's inline text, before the rules
// that rework them run, are the same.
import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import type Token from 'markdown-it/lib/token.mjs';
import { createMarkdownIt, parseMd, preprocessCriticMarkup } from './md-to-docx';
import { deLazifyBlockquotesWithLines, preprocessBlocks } from './block-preprocess';
import { createMarkdownItWithPlugin } from './test-helpers';
import { VALID_COLOR_IDS } from './highlight-colors';
import { formatHighlightAt, criticSpanAt } from './inline-syntax';

type Snapshot = Pick<Token, 'type' | 'content' | 'meta' | 'attrs'>;

/** A format highlight, with the color it names, where the preview knows
 *  it, as it shows only those (the default color being yellow) */
function highlightSpan(color: string | undefined): string {
  return color !== undefined && VALID_COLOR_IDS.includes(color) ? 'format_highlight:' + color : 'format_highlight';
}

const EXPORT_CRITIC_KINDS: Record<string, string> = {
  critic_add: 'addition',
  critic_del: 'deletion',
  critic_sub: 'substitution',
  critic_highlight: 'highlight',
  critic_comment: 'comment',
};

/** The spans export reads at the top of each paragraph's inline text */
function exportSpans(markdown: string): string[] {
  const tokens = createMarkdownIt().parse(preprocessCriticMarkup(preprocessBlocks(markdown).output), {});
  const spans: string[] = [];
  for (const block of tokens) {
    for (const token of block.type === 'inline' ? block.children ?? [] : []) {
      const fields = token as Token & { criticType?: string; commentId?: string; resolved?: boolean };
      if (token.type === 'critic_markup') spans.push(EXPORT_CRITIC_KINDS[fields.criticType!] + (fields.resolved ? '!' : ''));
      else if (token.type === 'comment_body_with_id') spans.push('comment#' + fields.commentId + (fields.resolved ? '!' : ''));
      else if (token.type === 'comment_range_start') spans.push('range_start#' + fields.commentId);
      else if (token.type === 'comment_range_end') spans.push('range_end#' + fields.commentId);
      else if (token.type === 'highlight_open') spans.push(highlightSpan((token as Token & { color?: string }).color));
      else if (token.type === 'citation') spans.push('citation');
      else if (token.type === 'cross_reference') spans.push('cross_reference');
      else if (token.type === 'manuscript_value') spans.push('value');
      else if (token.type === 'footnote_ref') spans.push('footnote_ref');
      else if (token.type === 'link_open') spans.push('link');
    }
  }
  return spans;
}

const PREVIEW_SPAN = /^manuscript_markdown_(addition|deletion|substitution|highlight|comment|format_highlight)_(open|close)$/;

/** The spans the preview reads at the top of each paragraph's inline text,
 *  as its inline rules leave them, before its core rules rework them, as
 *  into comments on the elements they follow. A substitution with one side
 *  empty is a change of the other, as export reads it. */
function previewSpans(markdown: string): string[] {
  const md = createMarkdownItWithPlugin('github');
  let inlines: Snapshot[][] = [];
  md.core.ruler.after('inline', 'parity_snapshot', state => {
    inlines = state.tokens.filter(token => token.type === 'inline').map(token =>
      (token.children ?? []).map(child => ({ type: child.type, content: child.content, meta: child.meta ? { ...child.meta } : child.meta, attrs: child.attrs?.map(([name, value]) => [name, value]) ?? null })));
  });
  md.parse(markdown, {});
  const spans: string[] = [];
  for (const children of inlines) {
    let depth = 0;
    let links = 0;
    for (let i = 0; i < children.length; i++) {
      const { type, meta } = children[i];
      const span = PREVIEW_SPAN.exec(type);
      if (span) {
        const [, kind, side] = span;
        if (side === 'open' && depth === 0) {
          if (kind === 'substitution') {
            let newOpen = i + 1;
            while (children[newOpen].type !== 'manuscript_markdown_substitution_new_open') newOpen++;
            const oldEmpty = children[i + 2].type === 'manuscript_markdown_substitution_old_close';
            const newEmpty = children[newOpen + 1].type === 'manuscript_markdown_substitution_new_close';
            spans.push(oldEmpty === newEmpty ? 'substitution' : oldEmpty ? 'addition' : 'deletion');
          } else {
            spans.push(kind === 'comment' ? 'comment' + (meta?.id !== undefined ? '#' + meta.id : '') + (meta?.resolved ? '!' : '')
              : kind === 'format_highlight' ? highlightSpan(/manuscript-markdown-highlight-(\S+)/.exec(children[i].attrs?.find(([name]) => name === 'class')?.[1] ?? '')?.[1])
              : kind);
          }
        }
        // A format highlight's text is read with the paragraph's, as export
        // reads it, but CriticMarkup's is its own
        if (kind !== 'format_highlight') depth += side === 'open' ? 1 : -1;
        continue;
      }
      if (depth > 0 || type.startsWith('manuscript_markdown_substitution_')) continue;
      if (type === 'link_open') links++;
      else if (type === 'link_close') links--;
      if (type === 'manuscript_markdown_range_marker') spans.push((meta.type === 'start' ? 'range_start#' : 'range_end#') + meta.id);
      else if (type === 'manuscript_citation') spans.push(links > 0 ? CITATION_IN_LINK : 'citation');
      else if (type === 'manuscript_cross_reference') spans.push('cross_reference');
      else if (type === 'manuscript_value') spans.push('value');
      else if (type === 'footnote_ref') spans.push('footnote_ref');
      else if (type === 'link_open') spans.push('link');
    }
  }
  return spans;
}

/** A citation in a link's text, which export reads where the preview
 *  doesn't (see citationSpanAt) */
const CITATION_IN_LINK = 'citation_in_link';

// Pieces of inline syntax, whole and in part, and of the blocks around it.
// Not $, which
// export reads as math and the preview leaves to VS Code's math extension.
const PIECES = [
  '{++', '++}', '{--', '--}', '{~~', '~>', '~~}', '{==', '==}', '==', '{>>', '<<}', '[see @k]', '[a](u)',
  '{x}', '{#a}', '{/a}', '{#a>>', '{#fig-a}', '{red}', '{yellow}', '{', '}', '\\',
  '[@k]', '[see @k, p. 2]', '[', '](u)', ']', '@fig-a', '[@fig-a]', '[^1]', '[^',
  '*', '`', '<!--', '-->', '<b>', '</b>', 'a', 'b', ' ', '\n', '\n\n', '> ', '- ', '# ',
  '{{< var x >}}', '{{< var x digits=2 >}}', '{{<', '>}}',
];

describe('preview and export read the same inline syntax', () => {
  test.each([
    // A critic highlight's opener with no closer opens no format highlight
    ']{==b==',
    '{=={--[<b>==](u)',
    // A link around a cross-reference stays a link
    '[a [@fig-a] b](u)',
    // A highlight's color, whose name the export keeps
    '==a=={red} ==b=={yellow} ==c=={nocolor}',
    // CriticMarkup only within a link's text
    '[a {++b](u) c++}',
    // A span over a blank line, which preprocessing joins, or which, with no
    // ~> in it, is none, and the text after it on its line
    '{++a\n\nb++} c',
    '{~~b\n\n<b>{~~}@fig-a{',
    '{~~{red}\n==}~~}@fig-a',
    // A cross-reference in a highlight in a link is the link's text
    '[==[@fig-a]==](u)',
    // In a quote, each of whose lines has its >
    '> [\n> ](u) {++a\n>\n> b++}',
    // A note's reference in a link's text, and one before a (
    '[a[^1] b](u)',
    '[^1](x)',
    // A citation with a prefix right before one, but not in a link's text
    '[see @k][^1]',
    '[see @k][see @k][^1]',
    // Whose key is a cross-reference's, which is read alone
    '[see @fig-a][^1]',
    '[a [see @k][^1] b](u)',
    '[a ==[see @k][^1]== b](u)',
    '[see @k][^1]\n\n> [^1]: u',
    // And right before a link, but where its text names one
    '[see @k][a](u)',
    '[see @k][a](u v w)',
    '[see @k][a [b] `]`](u)',
    '[see @k][see @k](u)',
    '[see @k][a](u)\n\n[a]: v',
    '[a [see @k][b](u) c](v)',
    // A value in a change, a link and a comment's range, and an escaped one
    '{~~{{< var x >}}~>1.25~~} [{{< var x >}}](u) {#a}{{< var x >}}{/a}{#a>>c<<} \\{{< var x >}}',
    // Each kind, whole
    '{++a++} {--b--} {~~c~>d~~} {==e==}{>>f<<} {#x}g{/x}{#x>>h<<} ==i=={red} [@k] [@fig-a]',
  ])('%s', (markdown: string) => {
    expect(previewSpans(markdown)).toEqual(exportSpans(markdown));
  });

  test('in any text', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom(...PIECES), { maxLength: 12 }), pieces => {
      // With each quote's lines marked, as export ends a quote before a line
      // without a >, where the preview, as VS Code's, goes on with it: a
      // difference of blocks, by design (see deLazifyBlockquotesWithLines)
      const markdown = deLazifyBlockquotesWithLines(pieces.join('')).output;
      const spans = previewSpans(markdown);
      // But for a citation in a link's text (see citationSpanAt)
      fc.pre(!spans.includes(CITATION_IN_LINK));
      expect(spans).toEqual(exportSpans(markdown));
    }), { numRuns: 3000 });
  }, 60_000);
});

describe('export reads the spans as the preview shows them', () => {
  test('an unclosed critic highlight is text', () => {
    expect(parseMd(']{==b==')[0].runs).toEqual([expect.objectContaining({ type: 'text', text: ']{==b==' })]);
  });

  test('a citation in a link\'s text keeps its field, where the preview keeps the link', () => {
    // The one place the two read differently (see citationSpanAt)
    expect(previewSpans('[see [@k]](u)')).toEqual(['link', CITATION_IN_LINK]);
    expect(exportSpans('[see [@k]](u)')).toEqual(['citation']);
  });
});

describe('a citation with a prefix right before a note\'s reference', () => {
  test.each([
    ['S [see @k][^1]', true],
    ['S {++[see @k][^1]++}', true],
    // Text in a link's text, in changes in it too
    ['S [a [see @k][^1]](u)', false],
    ['S [a {++[see @k][^1]++}](u)', false],
    ['S [a {==b {++[see @k][^1]++}==}{>>c<<}](u)', false],
    ['S [a {~~b~>[see @k][^1]~~}](u)', false],
    // And one after the link, in a highlight around its end too
    ['S <a href="x">==</a> [see @k][^1]==', true],
    ['S [a {++b++}](u) {++[see @k][^1]++}', true],
  ])('reads one in %s: %p', (markdown, cited) => {
    const md = createMarkdownItWithPlugin();
    const shown = md.parse(markdown, {}).flatMap(token => token.children ?? []).some(token => token.meta?.manuscriptCitation);
    expect(shown).toBe(cited);
    expect(/"type":"citation"/.test(JSON.stringify(parseMd(markdown)))).toBe(cited);
  });
});

describe('a span ends by the end of the text read', () => {
  test('a color past it is none', () => {
    expect(formatHighlightAt({ src: '==a=={red}', posMax: 9 }, 0)).toEqual({ contentStart: 2, contentEnd: 3, color: undefined, end: 5 });
    expect(formatHighlightAt({ src: '==a=={red}', posMax: 10 }, 0)).toEqual({ contentStart: 2, contentEnd: 3, color: 'red', end: 10 });
  });

  test('CriticMarkup whose closer is past it is none', () => {
    expect(criticSpanAt({ src: '{++a++}', posMax: 6 }, 0)).toBeUndefined();
    expect(criticSpanAt({ src: '{>>a<<}', posMax: 6 }, 0)).toBeUndefined();
    expect(criticSpanAt({ src: '{#a>>b<<}', posMax: 8 }, 0)).toBeUndefined();
    expect(criticSpanAt({ src: '{#a}', posMax: 3 }, 0)).toBeUndefined();
    expect(criticSpanAt({ src: '{++a++}', posMax: 7 }, 0)).toEqual({ kind: 'addition', contentStart: 3, contentEnd: 4, end: 7 });
  });
});
