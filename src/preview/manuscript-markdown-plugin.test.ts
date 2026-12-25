import { describe, it, expect } from 'bun:test';
import * as fc from 'fast-check';
import { parseHTML } from 'linkedom';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { COMMENT_NOT_SHOWN, documentPathWithSource, frontmatterYamlForPreview, MAX_DOCUMENT_COMMENT_CHARS, manuscriptMarkdownPlugin } from './manuscript-markdown-plugin';
import type { EmbedResolver } from '../embed-preprocess';
import { VALID_COLOR_IDS, setDefaultHighlightColor, getDefaultHighlightColor } from '../highlight-colors';
import {
  createMarkdownItWithPlugin,
  escapeHtml,
  stripHtmlTags,
  hasNoSpecialSyntax,
  renderWithPlugin,
  withoutCitationMarkup,
  renderLikePreview,
  SIMPLE_CRITIC_TYPES,
  type CriticType,
} from '../test-helpers';
import { LINE_PLACEHOLDER, PARA_PLACEHOLDER, matchCriticHeadingPrefix } from '../critic-markup';
import { parseMd } from '../md-to-docx';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from '../grid-table-preprocess';
import * as fs from 'fs';
import * as path from 'path';

function startsWithNonemptyAtxHeading(text: string): boolean {
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0];
  const headingPrefix = matchCriticHeadingPrefix(firstLine);
  return headingPrefix !== undefined && firstLine.slice(headingPrefix.prefix.length).trim().length > 0;
}

const blockMapMarkdownIt = createMarkdownItWithPlugin();

function parseBlockMaps(input: string, slice?: [number, number]): Array<[number, number] | null> {
  const blockOpens = blockMapMarkdownIt.parse(input, {}).filter(token =>
    token.type === 'heading_open' || token.type === 'paragraph_open'
  );
  const selected = slice ? blockOpens.slice(slice[0], slice[1]) : blockOpens;
  return selected.map(token => token.map);
}

function criticLinesArbitrary(base: fc.Arbitrary<string[]>, type: CriticType): fc.Arbitrary<string[]> {
  const withoutHeadings = type.name === 'addition' || type.name === 'deletion'
    ? base.filter(lines => !startsWithNonemptyAtxHeading(lines[0]))
    : base;
  return type.name === 'comment'
    ? withoutHeadings.filter(lines => lines.every(line => !line.includes('<') && !line.includes('>')))
    : withoutHeadings;
}

function makeEmbedResolver(files: Record<string, string>): EmbedResolver {
  return {
    readFile(absolutePath: string): Uint8Array | null {
      const content = files[absolutePath];
      if (content === undefined) return null;
      return new TextEncoder().encode(content);
    },
    resolveRelative(basePath: string, relativePath: string): string {
      const baseDir = basePath.replace(/\/[^/]*$/, '');
      return baseDir + '/' + relativePath;
    },
  };
}

function renderWithEmbedSetup(
  input: string,
  resolver: EmbedResolver,
  env?: Record<string, unknown>,
  documentPath?: string,
  getDocumentPath?: (src: string) => string | undefined,
): string {
  const md = new MarkdownIt({ html: true });
  (md as any).manuscriptEmbedResolver = resolver;
  if (documentPath) {
    (md as any).manuscriptDocumentPath = documentPath;
  }
  if (getDocumentPath) {
    (md as any).manuscriptGetDocumentPath = getDocumentPath;
  }
  md.use(manuscriptMarkdownPlugin);
  return md.render(input, env);
}

describe('Manuscript Markdown Plugin Property Tests', () => {
  it('ends a style at its first closing fence and leaves a stray closer alone', () => {
    const html = renderWithPlugin('<!-- style: X -->\n\ninside\n\n<!-- /style -->\n\noutside\n\n<!-- /style -->');
    expect(html).toMatch(/inside<\/p>\s*<\/div>\s*<p>outside<\/p>/);
    expect(html.slice(html.indexOf('outside'))).toContain('<!-- /style -->');
  });

  it.each([
    ['table captions', 'manuscript_figures', '|a|\n|---|\n|b|\n\n: Cap {#tbl-test}\n\n', 'manuscript-markdown-table-caption'],
    ['Mermaid figures', 'manuscript_figures', '```mermaid\n%%| label: fig-x\ngraph TD\nA-->B\n```\n\n', 'manuscript-markdown-figure'],
    ['missing citation notes', 'manuscript_citations', 'Citation data for @x was not found in the bibliography file.\n\nyes\n\n', 'yes'],
  ])('processes %s without shifting the rest of the document for each paragraph', (_name, rule, input, kept) => {
    const md = createMarkdownItWithPlugin();
    let reads = 0;
    let length = 0;
    let counting = false;
    md.core.ruler.before(rule, 'count_reads', state => {
      length = state.tokens.length;
      counting = true;
      state.tokens = new Proxy(state.tokens, {
        get(target, key, receiver) {
          if (counting && typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      });
    });
    md.core.ruler.after(rule, 'stop_counting', () => { counting = false; });
    const tokens = md.parse(input.repeat(150), {});
    expect(tokens.filter(token => token.attrGet('class') === kept || token.content === kept)).toHaveLength(150);
    expect(tokens.some(token => token.content.startsWith('Citation data for'))).toBe(false);
    expect(reads).toBeLessThan(12 * length);
  });

  it('maps successive alerts in one paragraph without recounting earlier line breaks', () => {
    const md = createMarkdownItWithPlugin();
    let reads = 0;
    md.core.ruler.before('manuscript_markdown_alert_blockquote', 'count_breaks', state => {
      const inline = state.tokens.find(token => token.type === 'inline')!;
      inline.children = new Proxy(inline.children!, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      });
    });
    const tokens = md.parse('> [!TIP] marker\n> body\n'.repeat(150), {});
    const alerts = tokens.filter(token => token.type === 'blockquote_open');
    expect(alerts.map(token => token.map?.[0])).toEqual(Array.from({ length: 150 }, (_, i) => i * 2));
    expect(reads).toBeLessThan(150 * 40);
  });

  it('checks style blocks once when rendering many Mermaid fences from cached tokens', () => {
    const md = createMarkdownItWithPlugin();
    const fence = '```mermaid\nx\n```\n';
    const inside = '```mermaid\ninside\n```\n';
    const tokens = md.parse('<!-- style: X -->\n\n' + inside + '\n<!-- /style -->\n\n' + fence.repeat(100), {});
    let draws = 0;
    const drawn: string[] = [];
    md.manuscriptDiagrams = (source: string) => { draws++; drawn.push(source); return { ok: false, error: 'example' }; };
    let reads = 0;
    const counted = new Proxy(tokens, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    md.renderer.render(counted, md.options, {});
    expect(draws).toBe(100);
    expect(drawn.some(source => source.includes('inside'))).toBe(false);
    expect(reads).toBeLessThan(10 * tokens.length);
  });

  it('pairs a style\'s closer only in its own container', () => {
    const html = renderWithPlugin('<!-- style: X -->\n\nfirst\n\n> <!-- /style -->\n\nsecond\n\n<!-- /style -->\n\nafter');
    expect(html).toMatch(/second<\/p>\s*<\/div>\s*<p>after<\/p>/);
    const quote = html.slice(html.indexOf('<blockquote'), html.indexOf('</blockquote>'));
    expect(quote).toContain('<!-- /style -->');
  });

  it('keeps an alert marker literal in formatting from the line before', () => {
    const html = renderWithPlugin('> *`x`\n> [!NOTE] body*');
    expect(html).toContain('[!NOTE]');
    expect(html).not.toContain('markdown-alert');
  });

  it('gives an alert split from a quote the line of its marker', () => {
    const md = createMarkdownItWithPlugin();
    const tokens = md.parse('> Plain.\n> [!NOTE] body', {});
    const quotes = tokens.filter(token => token.type === 'blockquote_open');
    expect(quotes.map(quote => quote.map?.[0])).toEqual([0, 1]);
  });

  describe('GFM alerts', () => {
    it('renders NOTE alert with title row and strips marker text', () => {
      const html = renderWithPlugin('> [!NOTE]\n> Useful information.');
      expect(html).toContain('markdown-alert markdown-alert-note');
      expect(html).toContain('markdown-alert-title');
      expect(html).toContain('octicon markdown-alert-icon');
      expect(html).toContain('Note');
      expect(html).toContain('Useful information.');
      expect(html).not.toContain('[!NOTE]');
    });

    it('omits alert title rows and injects the scoped fallback style when callout-labels is false', () => {
      const html = renderWithPlugin(
        '---\ncallout-labels: false\n---\n\n' +
        '> [!NOTE]\n> Useful information.'
      );
      expect(html).toContain('markdown-alert markdown-alert-note');
      expect(html).toContain('Useful information.');
      expect(html).not.toContain('<p class="markdown-alert-title">');
      expect(html).not.toContain('octicon markdown-alert-icon');
      expect(html).toContain('.markdown-alert > .markdown-alert-title { display: none !important; }');
      expect(html).not.toContain('[!NOTE]');
    });

    it('removes the marker line break when labels are hidden in breaks mode', () => {
      const html = renderWithPlugin(
        '---\ncallout-labels: false\nbreaks: true\n---\n\n' +
        '> [!NOTE] <!--a--> <!--b-->\n> Useful information.'
      );
      expect(html).toContain('<!--a--> <!--b-->');
      expect(html).toContain('Useful information.');
      const alertHtml = html.slice(html.indexOf('<blockquote'));
      expect(alertHtml).not.toContain('<br>');
    });

    it('removes an empty marker paragraph before block content', () => {
      const html = renderWithPlugin(
        '---\ncallout-labels: false\n---\n\n> [!NOTE] <!--a--> <!--b-->\n> - item'
      );
      const alertHtml = html.slice(html.indexOf('<blockquote'));
      expect(alertHtml).toContain('<!--a--> <!--b-->');
      expect(alertHtml).toContain('<li>item</li>');
      expect(alertHtml).not.toContain('<p><!--a--> <!--b--></p>');
      expect(alertHtml).not.toContain('<p></p>');
    });

    it('keeps alert labels enabled when callout-labels is true or omitted', () => {
      const explicit = renderWithPlugin('---\ncallout-labels: true\n---\n\n> [!TIP]\n> Explicit.');
      const omitted = renderWithPlugin('> [!TIP]\n> Default.');
      for (const html of [explicit, omitted]) {
        expect(html).toContain('<p class="markdown-alert-title">');
        expect(html).toContain('octicon markdown-alert-icon');
        expect(html).not.toContain('.markdown-alert > .markdown-alert-title { display: none !important; }');
      }
    });

    it('preserves alert colors, classes, and bodies when callout labels are disabled', () => {
      const html = renderWithPlugin(
        '---\ncallout-labels: false\ncolors: guttmacher\n---\n\n' +
        '> [!WARNING]\n> Colored warning.'
      );
      expect(html).toContain('markdown-alert-warning color-scheme-guttmacher');
      expect(html).toContain('Colored warning.');
      expect(html).not.toContain('<p class="markdown-alert-title">');
    });

    it('omits title rows for multiple adjacent alerts when callout labels are disabled', () => {
      const html = renderWithPlugin(
        '---\ncallout-labels: false\n---\n\n' +
        '> [!NOTE]\n> A note.\n> [!WARNING]\n> A warning.\n> [!TIP]\n> A tip.'
      );
      expect((html.match(/class="markdown-alert markdown-alert-/g) || []).length).toBe(3);
      expect(html).toContain('A note.');
      expect(html).toContain('A warning.');
      expect(html).toContain('A tip.');
      expect(html).not.toContain('<p class="markdown-alert-title">');
      expect(html).not.toContain('octicon markdown-alert-icon');
    });

    it('renders all alert variants with per-type classes and title case labels', () => {
      const html = renderWithPlugin(
        '> [!TIP]\n> tip text\n\n' +
        '> [!IMPORTANT]\n> important text\n\n' +
        '> [!WARNING]\n> warning text\n\n' +
        '> [!CAUTION]\n> caution text'
      );
      expect(html).toContain('markdown-alert-tip');
      expect(html).toContain('Tip</p>');
      expect(html).toContain('markdown-alert-important');
      expect(html).toContain('Important</p>');
      expect(html).toContain('markdown-alert-warning');
      expect(html).toContain('Warning</p>');
      expect(html).toContain('markdown-alert-caution');
      expect(html).toContain('Caution</p>');
    });

    it('keeps non-alert blockquotes unchanged', () => {
      const html = renderWithPlugin('> regular quote');
      expect(html).toContain('<blockquote>');
      expect(html).not.toContain('markdown-alert');
    });

    it('splits merged blockquote with multiple alert markers into separate alerts', () => {
      const src = '> [!NOTE]\n> A note.\n> [!WARNING]\n> A warning.\n> [!TIP]\n> A tip.';
      const html = renderWithPlugin(src);
      expect(html).toContain('markdown-alert-note');
      expect(html).toContain('markdown-alert-warning');
      expect(html).toContain('markdown-alert-tip');
      expect(html).toContain('Note</p>');
      expect(html).toContain('Warning</p>');
      expect(html).toContain('Tip</p>');
      expect(html).not.toContain('[!NOTE]');
      expect(html).not.toContain('[!WARNING]');
      expect(html).not.toContain('[!TIP]');
    });

    it('preserves plain blockquote content before first alert marker in merged blockquote', () => {
      const html = renderWithPlugin('> Plain text.\n> [!NOTE]\n> A note.');
      expect(html).toContain('Plain text.');
      expect(html).toContain('markdown-alert-note');
    });

    it('starts a single alert after the plain part of a quote and handles nested alerts independently', () => {
      const html = renderWithPlugin('> Plain.\n> [!NOTE] body\n> > [!TIP] nested');
      expect(html).toMatch(/Plain\.<\/p>\s*<\/blockquote>\s*<blockquote [^>]*markdown-alert-note/);
      expect(html).toContain('markdown-alert-tip');
      expect(html).not.toContain('[!TIP]');
    });

    it('leaves marker text in headings and lists inside a quote, and splits at a following paragraph', () => {
      const html = renderWithPlugin('> # [!NOTE] heading\n>\n> - [!TIP] a\n> - [!TIP] b\n>\n> [!WARNING] body');
      expect(html).toContain('[!NOTE] heading');
      expect(html).toContain('<li>[!TIP] a</li>');
      expect(html).toContain('<li>[!TIP] b</li>');
      expect(html).toMatch(/<\/ul>\s*<\/blockquote>\s*<blockquote [^>]*markdown-alert-warning/);
    });

    it('adds color-scheme-guttmacher class when frontmatter has colors: guttmacher', () => {
      const html = renderWithPlugin('---\ncolors: guttmacher\n---\n\n> [!NOTE]\n> Useful information.');
      expect(html).toContain('color-scheme-guttmacher');
      expect(html).toContain('markdown-alert-note');
    });

    it('adds color-scheme-guttmacher class by default (guttmacher is the default scheme)', () => {
      const html = renderWithPlugin('> [!NOTE]\n> Useful information.');
      expect(html).toContain('color-scheme-guttmacher');
      expect(html).toContain('markdown-alert-note');
    });

    it('does not add color-scheme class when frontmatter has colors: github', () => {
      const html = renderWithPlugin('---\ncolors: github\n---\n\n> [!NOTE]\n> Useful information.');
      expect(html).not.toContain('color-scheme-guttmacher');
      expect(html).toContain('markdown-alert-note');
    });

    it('applies color-scheme-guttmacher to all alert types', () => {
      const html = renderWithPlugin(
        '---\ncolors: guttmacher\n---\n\n' +
        '> [!NOTE]\n> note\n\n' +
        '> [!TIP]\n> tip\n\n' +
        '> [!IMPORTANT]\n> important\n\n' +
        '> [!WARNING]\n> warning\n\n' +
        '> [!CAUTION]\n> caution'
      );
      for (const type of ['note', 'tip', 'important', 'warning', 'caution']) {
        expect(html).toContain('markdown-alert-' + type + ' color-scheme-guttmacher');
      }
    });

    it('renders many quotes of two alerts in linear time', () => {
      // Each quote's alerts replace its tokens, which moved all the tokens
      // after them in the document, and a copy of those for each made four
      // times the quotes take about thirteen times as long
      const md = new MarkdownIt({ html: true });
      md.use(manuscriptMarkdownPlugin);
      const quotes = (n: number) => '> [!NOTE]\n> a\n> [!TIP]\n> b\n\n'.repeat(n);
      expect(md.render(quotes(3)).match(/class="markdown-alert markdown-alert-(?:note|tip)/g)).toHaveLength(6);
      const time = (n: number) => {
        const text = quotes(n);
        return fastestRun(() => md.render(text), 5);
      };
      expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
    }, 60000);
  });

  // Property 1: Manuscript Markdown pattern transformation (genuine property-based tests)
  describe('Property 1: Manuscript Markdown pattern transformation', () => {
    it('should transform addition patterns into HTML with correct CSS class', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 100 }).filter(s =>
            !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s) &&
            !startsWithNonemptyAtxHeading(s)
          ),
          (text) => {
            const output = renderWithPlugin('{++' + text + '++}');
            expect(output).toContain('manuscript-markdown-addition');
            expect(output).toContain(escapeHtml(text));
            expect(output).toContain('<ins');
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should transform deletion patterns into HTML with correct CSS class', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 100 }).filter(s =>
            !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s) &&
            !startsWithNonemptyAtxHeading(s)
          ),
          (text) => {
            const output = renderWithPlugin('{--' + text + '--}');
            expect(output).toContain('manuscript-markdown-deletion');
            expect(output).toContain(escapeHtml(text));
            expect(output).toContain('<del');
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should transform comment patterns into HTML with correct CSS class', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 100 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('<') && !s.includes('>') && hasNoSpecialSyntax(s)),
          (text) => {
            const output = renderWithPlugin('{>>' + text + '<<}');
            expect(output).toContain('manuscript-markdown-comment');
            expect(output).toContain(escapeHtml(text));
            expect(output).toContain('<span');
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should transform highlight patterns into HTML with correct CSS class', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 100 }).filter(s => !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s)),
          (text) => {
            const output = renderWithPlugin('{==' + text + '==}');
            expect(output).toContain('manuscript-markdown-highlight');
            expect(output).toContain(escapeHtml(text));
            expect(output).toContain('<mark');
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should transform substitution patterns into HTML with both deletion and addition styling', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          (oldText, newText) => {
            const output = renderWithPlugin('{~~' + oldText + '~>' + newText + '~~}');
            expect(output).toContain('manuscript-markdown-deletion');
            expect(output).toContain('manuscript-markdown-addition');
            expect(stripHtmlTags(output)).toContain(escapeHtml(oldText));
            expect(stripHtmlTags(output)).toContain(escapeHtml(newText));
            expect(output).toContain('<del');
            expect(output).toContain('<ins');
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Property 2: Multiple instance consistency — parameterized over CriticMarkup types
  describe('Property 2: Multiple instance consistency', () => {
    for (const type of SIMPLE_CRITIC_TYPES) {
      const charFilter = (s: string) => {
        if (s.includes('{') || s.includes('}')) return false;
        if (type.name === 'comment' && (s.includes('<') || s.includes('>'))) return false;
        if (!hasNoSpecialSyntax(s)) return false;
        // Comments with only whitespace are silently removed by the plugin
        if (type.name === 'comment' && s.trim().length === 0) return false;
        // Exclude chars that trigger block-level parsing when they appear in
        // the joined string (e.g. # at start → heading, ( ) → link matching)
        if (s.includes('#') || s.includes('(') || s.includes(')')) return false;
        return true;
      };

      it('should render multiple ' + type.name + 's with consistent HTML structure', () => {
        fc.assert(
          fc.property(
            fc.array(fc.string({ minLength: 1, maxLength: 50 }).filter(charFilter), { minLength: 2, maxLength: 5 }),
            (texts) => {
              const input = texts.map(t => type.open + t + type.close).join(' ');
              const output = renderWithPlugin(input);
              const classCount = (output.match(new RegExp(type.cssClass, 'g')) || []).length;
              expect(classCount).toBe(texts.length);
              texts.forEach(text => {
                const trimmed = escapeHtml(text.trim());
                if (trimmed.length > 0) {
                  // Comments store text in data-comment attrs; others use visible content
                  const searchTarget = (type.name === 'comment' || type.name === 'highlight') ? output : stripHtmlTags(output);
                  expect(searchTarget).toContain(trimmed);
                }
              });
            }
          ),
          { numRuns: 100 }
        );
      });
    }

    it('should render multiple substitutions with consistent HTML structure', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(
              fc.string({ minLength: 1, maxLength: 30 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
              fc.string({ minLength: 1, maxLength: 30 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s))
            ),
            { minLength: 2, maxLength: 5 }
          ),
          (pairs) => {
            const input = pairs.map(([old, newText]) => '{~~' + old + '~>' + newText + '~~}').join(' ');
            const output = renderWithPlugin(input);
            const deletionCount = (output.match(/manuscript-markdown-deletion/g) || []).length;
            const additionCount = (output.match(/manuscript-markdown-addition/g) || []).length;
            expect(deletionCount).toBe(pairs.length);
            expect(additionCount).toBe(pairs.length);
            pairs.forEach(([old, newText]) => {
              const oldTrimmed = escapeHtml(old.trim());
              const newTrimmed = escapeHtml(newText.trim());
              if (oldTrimmed.length > 0) expect(stripHtmlTags(output)).toContain(oldTrimmed);
              if (newTrimmed.length > 0) expect(stripHtmlTags(output)).toContain(newTrimmed);
            });
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Property 6: List structure preservation (unique list-specific logic, kept as-is)
  describe('Property 6: List structure preservation', () => {
    const validListItemContent = fc.stringMatching(/^[a-zA-Z0-9 ]+$/).filter(s => {
      if (!s || s.trim().length === 0) return false;
      if (s.trim().length < 1) return false;
      if (s.match(/^    /)) return false;
      if (s.trim().length === 0) return false;
      return true;
    });

    const manuscriptMarkdownPattern = fc.constantFrom(
      { type: 'addition', open: '{++', close: '++}', cssClass: 'manuscript-markdown-addition' },
      { type: 'deletion', open: '{--', close: '--}', cssClass: 'manuscript-markdown-deletion' },
      { type: 'comment', open: '{>>', close: '<<}', cssClass: 'manuscript-markdown-comment' },
      { type: 'highlight', open: '{==', close: '==}', cssClass: 'manuscript-markdown-highlight' }
    );

    const nonCommentPattern = fc.constantFrom(
      { type: 'addition', open: '{++', close: '++}', cssClass: 'manuscript-markdown-addition' },
      { type: 'deletion', open: '{--', close: '--}', cssClass: 'manuscript-markdown-deletion' },
      { type: 'highlight', open: '{==', close: '==}', cssClass: 'manuscript-markdown-highlight' }
    );

    it('should preserve unordered list structure with Manuscript Markdown', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(validListItemContent, manuscriptMarkdownPattern, validListItemContent),
            { minLength: 2, maxLength: 5 }
          ),
          (items) => {
            const input = items.map(([prefix, pattern, content]) =>
              '- ' + prefix + ' ' + pattern.open + content + pattern.close
            ).join('\n');
            const output = renderWithPlugin(input);
            expect(output).toContain('<ul>');
            expect(output).toContain('</ul>');
            const liCount = (output.match(/<li>/g) || []).length;
            expect(liCount).toBe(items.length);
            items.forEach(([prefix, pattern, content]) => {
              expect(output).toContain(pattern.cssClass);
              const trimmedContent = content.trim();
              const trimmedPrefix = prefix.trim();
              if (trimmedContent.length > 0) expect(output).toContain(escapeHtml(trimmedContent));
              if (trimmedPrefix.length > 0) expect(output).toContain(escapeHtml(trimmedPrefix));
            });
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should preserve ordered list structure with Manuscript Markdown', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(validListItemContent, manuscriptMarkdownPattern, validListItemContent),
            { minLength: 2, maxLength: 5 }
          ),
          (items) => {
            const input = items.map(([prefix, pattern, content], idx) =>
              (idx + 1) + '. ' + prefix + ' ' + pattern.open + content + pattern.close
            ).join('\n');
            const output = renderWithPlugin(input);
            expect(output).toContain('<ol>');
            expect(output).toContain('</ol>');
            const liCount = (output.match(/<li>/g) || []).length;
            expect(liCount).toBe(items.length);
            items.forEach(([prefix, pattern, content]) => {
              expect(output).toContain(pattern.cssClass);
              const trimmedContent = content.trim();
              const trimmedPrefix = prefix.trim();
              if (trimmedContent.length > 0) expect(output).toContain(escapeHtml(trimmedContent));
              if (trimmedPrefix.length > 0) expect(output).toContain(escapeHtml(trimmedPrefix));
            });
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should preserve list structure with multiple Manuscript Markdown patterns per item', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(
              validListItemContent,
              nonCommentPattern,
              validListItemContent,
              nonCommentPattern,
              validListItemContent
            ),
            { minLength: 2, maxLength: 4 }
          ),
          (items) => {
            const input = items.map(([text1, pattern1, text2, pattern2, text3]) =>
              '- ' + text1 + ' ' + pattern1.open + text2 + pattern1.close + ' ' + pattern2.open + text3 + pattern2.close
            ).join('\n');
            const output = renderWithPlugin(input);
            expect(output).toContain('<ul>');
            expect(output).toContain('</ul>');
            const liCount = (output.match(/<li>/g) || []).length;
            expect(liCount).toBe(items.length);
            items.forEach(([text1, pattern1, text2, pattern2, text3]) => {
              expect(output).toContain(pattern1.cssClass);
              expect(output).toContain(pattern2.cssClass);
              const trimmed1 = text1.trim();
              const trimmed2 = text2.trim();
              const trimmed3 = text3.trim();
              if (trimmed1.length > 0) expect(output).toContain(escapeHtml(trimmed1));
              if (trimmed2.length > 0) expect(output).toContain(escapeHtml(trimmed2));
              if (trimmed3.length > 0) expect(output).toContain(escapeHtml(trimmed3));
            });
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should preserve list structure with substitution patterns', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(
              validListItemContent,
              validListItemContent.filter(s => !s.includes('~') && !s.includes('>')),
              validListItemContent.filter(s => !s.includes('~') && !s.includes('>'))
            ),
            { minLength: 2, maxLength: 5 }
          ),
          (items) => {
            const input = items.map(([prefix, oldText, newText]) =>
              '- ' + prefix + ' {~~' + oldText + '~>' + newText + '~~}'
            ).join('\n');
            const output = renderWithPlugin(input);
            expect(output).toContain('<ul>');
            expect(output).toContain('</ul>');
            const liCount = (output.match(/<li>/g) || []).length;
            expect(liCount).toBe(items.length);
            items.forEach(([prefix, oldText, newText]) => {
              expect(output).toContain('manuscript-markdown-substitution');
              const trimmedPrefix = prefix.trim();
              const trimmedOld = oldText.trim();
              const trimmedNew = newText.trim();
              if (trimmedPrefix.length > 0) expect(output).toContain(escapeHtml(trimmedPrefix));
              if (trimmedOld.length > 0) expect(output).toContain(escapeHtml(trimmedOld));
              if (trimmedNew.length > 0) expect(output).toContain(escapeHtml(trimmedNew));
            });
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Property 3: Multiline content preservation — parameterized
  describe('Property 3: Multiline content preservation', () => {
    const isValidMultilineContent = (s: string) => {
      if (!s || s.trim().length === 0) return false;
      if (!hasNoSpecialSyntax(s)) return false;
      const trimmed = s.trim();
      if (trimmed.startsWith('#')) return false;
      if (trimmed.startsWith('>')) return false;
      if (trimmed.startsWith('-') || trimmed.startsWith('+')) return false;
      if (trimmed.match(/^\d+\./)) return false;
      if (trimmed.match(/^[=\-]+$/)) return false;
      return true;
    };

    for (const type of SIMPLE_CRITIC_TYPES) {
      const charFilter = (s: string) => !s.includes('{') && !s.includes('}') &&
        !s.includes('==') && !s.includes('~~') &&
        (type.name !== 'comment' ? true : !s.includes('<') && !s.includes('>')) &&
        isValidMultilineContent(s);

      it('should preserve line breaks in ' + type.name + ' patterns', () => {
        fc.assert(
          fc.property(
            fc.array(fc.string({ minLength: 1, maxLength: 50 }).filter(charFilter), { minLength: 2, maxLength: 4 }),
            (lines) => {
              const text = lines.join('\n');
              const output = renderWithPlugin(type.open + text + type.close);
              expect(output).toContain(type.cssClass);
              lines.forEach(line => {
                const trimmed = line.trim();
                if (trimmed.length > 0) expect(output).toContain(escapeHtml(trimmed));
              });
            }
          ),
          { numRuns: 100 }
        );
      });
    }

    it('should preserve line breaks in substitution patterns', () => {
      // An == on one line and an == on a later one make a format highlight
      const substitutionLines = fc.array(fc.string({ minLength: 1, maxLength: 30 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s) && s.trim().length > 0), { minLength: 2, maxLength: 3 })
        .filter(lines => hasNoSpecialSyntax(lines.join('\n')));
      fc.assert(
        fc.property(
          substitutionLines,
          substitutionLines,
          (oldLines, newLines) => {
            const output = renderWithPlugin('{~~' + oldLines.join('\n') + '~>' + newLines.join('\n') + '~~}');
            expect(output).toContain('manuscript-markdown-deletion');
            expect(output).toContain('manuscript-markdown-addition');
            oldLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
            newLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
          }
        ),
        { numRuns: 100 }
      );
    });

    it('renders an == and an == on a later line of a substitution as a format highlight of the line break, as export does', () => {
      // The property above once drew these lines, which its filter now leaves
      // out: Word's highlighted space imports as == ==, so the =='s are the
      // highlight's, not text
      const oldText = '== \n==\n(';
      expect(hasNoSpecialSyntax(oldText)).toBe(false);
      const input = '{~~' + oldText + '~>(\n#~~}';
      expect(renderWithPlugin(input)).toContain('<del class="manuscript-markdown-deletion"><mark class="manuscript-markdown-format-highlight"> \n</mark>\n(</del>'
        + '<ins class="manuscript-markdown-addition">(\n#</ins>');
      const [substitution] = parseMd(input)[0].runs;
      expect(substitution.oldRuns?.map(run => [run.type, run.text, !!run.highlight]))
        .toEqual([['softbreak', '\n', true], ['softbreak', '\n', false], ['text', '(', false]]);
    });
  });

  // Property 5: Substitution dual rendering
  describe('Property 5: Substitution dual rendering', () => {
    it('should render substitution with both old text (deletion styling) and new text (addition styling)', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          (oldText, newText) => {
            const output = renderWithPlugin('{~~' + oldText + '~>' + newText + '~~}');
            expect(output).toContain('manuscript-markdown-substitution');
            expect(output).toContain('manuscript-markdown-deletion');
            expect(output).toContain('<del');
            expect(output).toContain(escapeHtml(oldText));
            expect(output).toContain('manuscript-markdown-addition');
            expect(output).toContain('<ins');
            expect(output).toContain(escapeHtml(newText));
            const delIndex = output.indexOf('<del');
            const insIndex = output.indexOf('<ins');
            expect(delIndex).toBeLessThan(insIndex);
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle substitutions where old and new text are different lengths', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          fc.string({ minLength: 30, maxLength: 80 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          (shortText, longText) => {
            const output1 = renderWithPlugin('{~~' + shortText + '~>' + longText + '~~}');
            expect(output1).toContain(escapeHtml(shortText));
            expect(output1).toContain(escapeHtml(longText));
            expect(output1).toContain('manuscript-markdown-deletion');
            expect(output1).toContain('manuscript-markdown-addition');

            const output2 = renderWithPlugin('{~~' + longText + '~>' + shortText + '~~}');
            expect(output2).toContain(escapeHtml(longText));
            expect(output2).toContain(escapeHtml(shortText));
            expect(output2).toContain('manuscript-markdown-deletion');
            expect(output2).toContain('manuscript-markdown-addition');
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle substitutions with empty old or new text', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('{') && !s.includes('}') && !s.includes('~') && !s.includes('>') && hasNoSpecialSyntax(s)),
          (text) => {
            const output1 = renderWithPlugin('{~~' + text + '~>~~}');
            expect(output1).toContain('manuscript-markdown-substitution');
            const output2 = renderWithPlugin('{~~~>' + text + '~~}');
            expect(output2).toContain('manuscript-markdown-substitution');
          }
        ),
        { numRuns: 100 }
      );
    });
  });
});

describe('GFM behavior in preview plugin', () => {
  for (const linkify of [false, true]) {
    it('keeps balanced URL parentheses and leaves surrounding punctuation outside with linkify ' + linkify, () => {
      const md = new MarkdownIt({ html: true, linkify }).use(manuscriptMarkdownPlugin);
      for (const url of ['https://example.org/wiki/Function_(mathematics)', 'https://example.org/wiki/Model_(test_(A))']) {
        expect(md.render('(See ' + url + ').')).toContain('<a href="' + url + '">' + url + '</a>).');
      }
    });
  }

  it('renders bare URLs as links', () => {
    const output = renderWithPlugin('See https://example.com now.');
    expect(output).toContain('<a href="https://example.com">https://example.com</a>');
  });

  it.each([
    ['a line break', 'See https://e.com/a{++x\ny++} now.'],
    ['a paragraph break', 'See https://e.com/a{++x\n\ny++} now.'],
  ])('ends a bare URL before CriticMarkup with %s in it', (_name, md) => {
    // With linkify, as VS Code's preview has it, the break's placeholder
    // went on the URL, and the markup in it
    const output = new MarkdownIt({ html: true, linkify: true }).use(manuscriptMarkdownPlugin).render(md);
    expect(output).toContain('<a href="https://e.com/a">https://e.com/a</a><ins');
  });

  it.each([
    ['a comment', 'z <!-- {++x\ny++} -->', 'z <!-- {++x\ny++} -->'],
    ['a comment, with a paragraph break', 'z <!-- {--x\n\ny--} -->', 'z <!-- {--x\n\ny--} -->'],
    ['a tag\'s attribute', 'z <span title="{++x\ny++}">q</span>', '<span title="{++x\ny++}">'],
    ['a link\'s title', '[a](u "t {++x\ny++}")', '<a href="u" title="t {++x\ny++}">'],
    ['an image\'s title', '![a](p.png "t {++x\ny++}")', 'title="t {++x\ny++}"'],
  ])('writes the line break of CriticMarkup in %s, not its placeholder', (_name, md, html) => {
    // Raw HTML kept the placeholder the line break was written as before
    // markdown-it read the text
    const output = renderWithPlugin(md);
    expect(output).toContain(html);
    expect(output).not.toContain('\uE000');
  });

  it.each([
    ['a link', 'encoded', '[a](doc%EE%80%80.md)', '<a href="doc%EE%80%80.md">a</a>'],
    ['a link', 'as it is', '[a](doc\uE000.md)', '<a href="doc%EE%80%80.md">a</a>'],
    ['an image', 'encoded', '![a](p%EE%80%80.png)', 'src="p%EE%80%80.png"'],
    ['an autolink', 'encoded', 'z <http://e.com/%EE%80%80>', '<a href="http://e.com/%EE%80%80">'],
  ])('keeps %s whose URL holds the private-use character a placeholder starts with, %s', (_name, _form, md, html) => {
    // Read as text, as one with a placeholder in it
    expect(renderWithPlugin(md)).toContain(html);
  });

  it.each([
    ['in angle brackets', '[a](<u{++x\ny++}>)'],
    ['of an autolink', 'z <http://e.com/{++x\ny++}>'],
  ])('reads a link\'s destination with CriticMarkup over a line break %s as text', (_name, md) => {
    // As a link to a URL with the placeholder the line break was written as
    const output = renderWithPlugin(md);
    expect(output).not.toContain('%EE%80%80');
    expect(output).not.toContain('\uE000');
    expect(output).toContain('<ins');
  });

  it.each([
    ['- `[ ] a`', '<code>[ ] a</code>'], ['- **[ ] a**', '<strong>[ ] a</strong>'], ['- [[ ] a](https://e.com)', '>[ ] a</a>'],
    ['> **[!NOTE]**', '<strong>[!NOTE]</strong>'], ['> a\n> **[!TIP]**', '<strong>[!TIP]</strong>'],
    ['- first\n\n  [ ] second', '[ ] second'],
  ])('reads %s as text, as GFM does', (md, html) => {
    // A task's box or an alert's marker counts only in text that starts
    // the item or line, outside code, formatting and links
    const output = renderWithPlugin(md);
    expect(output).toContain(html);
    expect(output).not.toContain('task-list-item');
    expect(output).not.toContain('markdown-alert');
  });

  it('renders task list items with disabled checkbox inputs', () => {
    const output = renderWithPlugin('- [x] done\n- [ ] todo');
    expect(output).toContain('class="task-list-item"');
    expect(output).toContain('class="task-list-item-checkbox"');
    expect(output).toContain('type="checkbox"');
    expect(output).toContain('disabled checked');
    expect(output).toContain('done');
    expect(output).toContain('todo');
  });

  it('escapes GFM-disallowed raw HTML tags', () => {
    const output = renderWithPlugin('<script>alert(1)</script>');
    expect(output).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(output).not.toContain('<script>alert(1)</script>');
  });

  it('escapes a GFM-disallowed tag inside an HTML block, not only its first tag', () => {
    const output = renderWithPlugin('<div><textarea>x</textarea><script>alert(1)</script></div>');
    expect(output).toContain('<div>&lt;textarea>x&lt;/textarea>&lt;script>alert(1)&lt;/script></div>');
  });

  it('gives linkify\'s own scans at most 2048 characters of a long run of unclosed URLs', () => {
    // linkify-it's search, from each scheme to the run's end, made a run of
    // http://a.b/( over and over take 8 s for 24 KB. Its length is checked,
    // not its time, which Bun's regular expressions, not VS Code's, make long.
    // linkify-it's own, which the plugin's wrappers take when installed
    const own = Object.getPrototypeOf(new MarkdownIt().linkify) as Record<'test' | 'match' | 'matchAtStart', (text: string) => unknown>;
    const longest = { test: 0, match: 0, matchAtStart: 0 };
    const saved = { ...longest, test: own.test, match: own.match, matchAtStart: own.matchAtStart };
    let md: MarkdownIt;
    try {
      for (const name of ['test', 'match', 'matchAtStart'] as const) {
        own[name] = function (this: unknown, text: string) {
          longest[name] = Math.max(longest[name], text.length);
          return saved[name].call(this, text);
        };
      }
      md = new MarkdownIt({ html: true, linkify: true }).use(manuscriptMarkdownPlugin);
      md.linkify.set({ fuzzyLink: false });
      md.render('http://a.b/('.repeat(400));
    } finally {
      own.test = saved.test;
      own.match = saved.match;
      own.matchAtStart = saved.matchAtStart;
    }
    expect(longest.test).toBeGreaterThan(0);
    expect(longest.matchAtStart).toBeGreaterThan(0);
    expect(Math.max(longest.test, longest.match, longest.matchAtStart)).toBeLessThanOrEqual(2048);
    // Nor does a link a piece's cut parts throw, which linkify's test found
    // where its match, in pieces, found none
    for (let k = 2040; k < 2050; k++) expect(() => md.render('('.repeat(k) + 'a@b.com)')).not.toThrow();
  }, 30000);
});

describe('Preview color suffix parsing edge cases', () => {
  it('should not consume malformed suffix content with spaces', () => {
    const output = renderWithPlugin('==hello=={see note} world');
    expect(output).toContain('<mark');
    expect(output).toContain('hello');
    expect(output).toContain('{see note} world');
  });

  it('should consume valid unknown color suffix but fall back styling', () => {
    const output = renderWithPlugin('==hello=={unknowncolor} world');
    expect(output).toContain('manuscript-markdown-format-highlight');
    expect(output).toContain('<mark');
    expect(output).toContain('hello');
    expect(output).toContain(' world');
    expect(output).not.toContain('{unknowncolor}');
  });
});

// Edge case unit tests — parameterized where possible
describe('Edge Cases', () => {

  // Unclosed patterns — parameterized
  describe('Unclosed patterns', () => {
    const unclosedCases = [
      { name: 'addition', input: '{++unclosed text', cssClass: 'manuscript-markdown-addition', literal: '{++unclosed text' },
      { name: 'deletion', input: '{--unclosed text', cssClass: 'manuscript-markdown-deletion', literal: '{--unclosed text' },
      { name: 'substitution', input: '{~~old~>new', cssClass: 'manuscript-markdown-substitution', literal: '{~~old~&gt;new' },
      { name: 'comment', input: '{>>unclosed comment', cssClass: 'manuscript-markdown-comment', literal: '{&gt;&gt;unclosed comment' },
      { name: 'highlight', input: '{==unclosed text', cssClass: 'manuscript-markdown-highlight', literal: '{==unclosed text' },
    ];

    for (const tc of unclosedCases) {
      it('should treat unclosed ' + tc.name + ' pattern as literal text', () => {
        const output = renderWithPlugin(tc.input);
        expect(output).not.toContain(tc.cssClass);
        expect(output).toContain(tc.literal);
      });
    }
  });

  // Empty patterns — parameterized
  describe('Empty patterns', () => {
    const emptyCases = [
      { name: 'addition', input: '{++++}', cssClass: 'manuscript-markdown-addition', tag: 'ins' },
      { name: 'deletion', input: '{----}', cssClass: 'manuscript-markdown-deletion', tag: 'del' },
      { name: 'substitution', input: '{~~~>~~}', cssClass: 'manuscript-markdown-substitution', tags: ['del', 'ins'] },
      { name: 'highlight', input: '{====}', cssClass: 'manuscript-markdown-highlight', tag: 'mark' },
    ];

    for (const tc of emptyCases) {
      it('should render empty ' + tc.name + ' pattern as empty styled element', () => {
        const output = renderWithPlugin(tc.input);
        expect(output).toContain(tc.cssClass);
        if (tc.tags) {
          for (const tag of tc.tags) expect(output).toContain('<' + tag);
        } else {
          expect(output).toContain('<' + tc.tag);
          expect(output).toContain('</' + tc.tag + '>');
        }
      });
    }

    it('should remove empty comment pattern silently', () => {
      const output = renderWithPlugin('{>><<}', 'github');
      expect(output).not.toContain('manuscript-markdown-comment');
      expect(output).not.toContain('data-comment');
      expect(output).toContain('<p></p>\n');
    });
  });

  describe('Manuscript Markdown in code blocks', () => {
    it('should not process Manuscript Markdown in fenced code blocks', () => {
      const output = renderWithPlugin('```\n{++addition++}\n{--deletion--}\n```');
      expect(output).not.toContain('manuscript-markdown-addition');
      expect(output).not.toContain('manuscript-markdown-deletion');
      expect(output).toContain('<code>');
      expect(output).toContain('{++addition++}');
      expect(output).toContain('{--deletion--}');
    });

    it('should not process Manuscript Markdown in indented code blocks', () => {
      const output = renderWithPlugin('    {++addition++}\n    {--deletion--}');
      expect(output).not.toContain('manuscript-markdown-addition');
      expect(output).not.toContain('manuscript-markdown-deletion');
      expect(output).toContain('<code>');
    });
  });

  describe('Manuscript Markdown in inline code', () => {
    it('should not process Manuscript Markdown in inline code', () => {
      const output = renderWithPlugin('This is `{++addition++}` in inline code');
      expect(output).not.toContain('manuscript-markdown-addition');
      expect(output).toContain('<code>');
      expect(output).toContain('{++addition++}');
    });

    it('should not process multiple Manuscript Markdown patterns in inline code', () => {
      const output = renderWithPlugin('Code: `{++add++} {--del--} {==highlight==}`');
      expect(output).not.toContain('manuscript-markdown-addition');
      expect(output).not.toContain('manuscript-markdown-deletion');
      expect(output).not.toContain('manuscript-markdown-highlight');
      expect(output).toContain('<code>');
    });
  });

  describe('Nested same-type patterns', () => {
    it('should process first complete addition pattern when nested', () => {
      const output = renderWithPlugin('{++outer {++inner++} text++}');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('outer');
      expect(output).toContain('{++inner');
    });

    it('should process first complete deletion pattern when nested', () => {
      const output = renderWithPlugin('{--outer {--inner--} text--}');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('outer');
      expect(output).toContain('{--inner');
    });

    it('should process first complete highlight pattern when nested', () => {
      const output = renderWithPlugin('{==outer {==inner==} text==}');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('outer');
      expect(output).toContain('{==inner');
    });
  });

  describe('Manuscript Markdown in Markdown lists', () => {
    it('should process Manuscript Markdown in unordered list items', () => {
      const input = '- Item with {++addition++}\n- Item with {--deletion--}\n- Item with {==highlight==}';
      const output = renderWithPlugin(input);
      expect(output).toContain('<ul>');
      expect(output).toContain('<li>');
      expect(output).toContain('</ul>');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('Item with');
      expect(output).toContain('addition');
      expect(output).toContain('deletion');
      expect(output).toContain('highlight');
    });

    it('should process Manuscript Markdown in ordered list items', () => {
      const input = '1. First item with {++addition++}\n2. Second item with {--deletion--}\n3. Third item with {>>comment<<}';
      const output = renderWithPlugin(input);
      expect(output).toContain('<ol>');
      expect(output).toContain('<li>');
      expect(output).toContain('</ol>');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('manuscript-markdown-comment');
      expect(output).toContain('First item');
      expect(output).toContain('Second item');
      expect(output).toContain('Third item');
    });

    it('should process Manuscript Markdown substitution in list items', () => {
      const input = '- Item with {~~old text~>new text~~}\n- Another item with {~~before~>after~~}';
      const output = renderWithPlugin(input);
      expect(output).toContain('<ul>');
      expect(output).toContain('<li>');
      expect(output).toContain('manuscript-markdown-substitution');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('old text');
      expect(output).toContain('new text');
      expect(output).toContain('before');
      expect(output).toContain('after');
    });

    it('should process multiple Manuscript Markdown patterns in a single list item', () => {
      const output = renderWithPlugin('- Item with {++addition++} and {--deletion--} and {==highlight==}');
      expect(output).toContain('<ul>');
      expect(output).toContain('<li>');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('addition');
      expect(output).toContain('deletion');
      expect(output).toContain('highlight');
    });

    it('should preserve nested list structure with Manuscript Markdown', () => {
      const input = '- Parent item {++added++}\n  - Nested item {--deleted--}\n  - Another nested {==highlighted==}\n- Another parent {>>comment<<}';
      const output = renderWithPlugin(input);
      expect(output).toContain('<ul>');
      expect(output).toContain('<li>');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('manuscript-markdown-comment');
      expect(output).toContain('Parent item');
      expect(output).toContain('Nested item');
      expect(output).toContain('Another nested');
      expect(output).toContain('Another parent');
    });
  });
});

describe('CriticMarkup headings in preview', () => {
  it('renders a heading marker inside an addition as a heading', () => {
    const output = renderWithPlugin('{++## Section Name++}');

    expect(output).toContain('<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>');
    expect(output).not.toContain('## Section Name');
  });

  it('renders a heading marker inside a deletion as a heading', () => {
    const output = renderWithPlugin('{--### Old Section--}');

    expect(output).toContain('<h3><del class="manuscript-markdown-deletion">Old Section</del></h3>');
    expect(output).not.toContain('### Old Section');
  });

  it('does not promote a Critic heading marker in a partial paragraph', () => {
    const output = renderWithPlugin('Before {++## not a heading++}');

    expect(output).toContain('<p>Before <ins class="manuscript-markdown-addition">## not a heading</ins></p>');
    expect(output).not.toContain('<h2>');
  });

  it('does not promote mixed top-level Critic and plain content', () => {
    for (const input of [
      '{++## One++} plain {++Two++}',
      '{++## One++}{--Two--}{++Three++}',
    ]) {
      const output = renderWithPlugin(input);
      expect(output).toContain('## One');
      expect(output).not.toContain('<h2>');
    }
  });

  it('does not promote an empty internal Critic heading', () => {
    for (const input of ['{++## ++}', '{--## --}', '{++## \nParagraph++}', '{--## \nParagraph--}']) {
      const output = renderWithPlugin(input);
      expect(output).toContain('## ');
      expect(output).not.toContain('<h2>');
    }
  });

  it('promotes an internal heading whose content continues in an adjacent revision span', () => {
    const output = renderWithPlugin('{++## ++}{++Section Name++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition"></ins>' +
      '<ins class="manuscript-markdown-addition">Section Name</ins></h2>'
    );
  });

  it('does not promote an internal heading with an attached comment run', () => {
    for (const input of [
      '{++## Section Name++}{>>note<<}',
      '{++## Section Name++} {>>note<<}',
    ]) {
      const output = renderWithPlugin(input);
      expect(output).toContain('## Section Name');
      expect(output).not.toContain('<h2>');
    }
  });

  it('leaves internal Critic heading markers literal in quotes and lists', () => {
    for (const input of ['> {++## Quoted++}', '- {++## Listed++}']) {
      const output = renderWithPlugin(input);
      expect(output).toContain('## ');
      expect(output).not.toContain('<h2>');
    }
  });

  it('ends a heading before a multiline addition continues into a paragraph', () => {
    const output = renderWithPlugin('## {++Section Name\n\nParagraph text.\n++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">Paragraph text.\n</ins></p>'
    );
  });

  it('splits a paragraph-spanning addition after promoting its internal heading', () => {
    const output = renderWithPlugin('{++## Section Name\n\nParagraph text.\n++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">Paragraph text.\n</ins></p>'
    );
  });

  it('ends both heading forms at a single source newline', () => {
    for (const input of [
      '## {++Section Name\nParagraph text.++}',
      '{++## Section Name\nParagraph text.++}',
    ]) {
      const output = renderWithPlugin(input);
      expect(output).toContain(
        '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
        '<p><ins class="manuscript-markdown-addition">Paragraph text.</ins></p>'
      );
    }
  });

  it('keeps later soft line breaks inside the body paragraph', () => {
    const output = renderWithPlugin('## {++Section Name\nFirst line\nSecond line++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">First line\nSecond line</ins></p>'
    );
  });

  it('balances nested formatting and CriticMarkup across the heading boundary', () => {
    const output = renderWithPlugin('## {++Section Name\n\n**bold {--old--}**++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition"><strong>bold ' +
      '<del class="manuscript-markdown-deletion">old</del></strong></ins></p>'
    );
  });

  it('balances raw inline HTML across the heading boundary', () => {
    for (const [open, close] of [
      ['<em>', '</em>'],
      ['<span class="label">', '</span>'],
      ['<a href="/section">', '</a>'],
    ]) {
      const output = renderWithPlugin('## {++' + open + 'Section\n\nParagraph' + close + '++}');
      expect(output).toContain(
        '<h2><ins class="manuscript-markdown-addition">' + open + 'Section' + close + '</ins></h2>\n' +
        '<p><ins class="manuscript-markdown-addition">' + open + 'Paragraph' + close + '</ins></p>'
      );
    }
  });

  it('propagates an attached comment to every split Critic span', () => {
    const output = renderWithPlugin('## {++Section Name\n\nParagraph text.++}{>>note<<}');

    expect(output.match(/data-comment="note"/g)).toHaveLength(2);
  });

  it('ignores protected breaks inside an attached multiline comment when splitting', () => {
    const output = renderWithPlugin(
      '## {++Section Name\n\nParagraph text.++}{>>first\n\nsecond<<}'
    );

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition" data-comment="first\n\nsecond">' +
      'Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition" data-comment="first\n\nsecond">' +
      'Paragraph text.</ins></p>'
    );
  });

  it('uses emitted breaks when opaque inline content consumes a placeholder', () => {
    const output = renderWithPlugin('## {++`Section\nName`\n\nParagraph text.++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition"><code>Section Name</code></ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">Paragraph text.</ins></p>'
    );
  });

  it('splits at breaks after escaped comment and code delimiters', () => {
    for (const body of [
      'Section \\{>>literal\n\ntext<<}\n\nParagraph',
      'Section \\{#note>>literal\n\ntext<<}\n\nParagraph',
      'Section \\`literal\n\ntext`\n\nParagraph',
    ]) {
      for (const input of ['## {++' + body + '++}', '{++## ' + body + '++}']) {
        const output = renderWithPlugin(input);
        expect(output).toContain('</h2>\n<p>');
        expect(output).toContain('Paragraph</ins></p>');
        expect(output).not.toContain('Paragraph</ins></h2>');
      }
    }
  });

  it('maps a split after opaque HTML attributes and image labels', () => {
    for (const body of [
      '<span title="Section\n\nName">Visible</span>\n\nParagraph',
      '![Section\n\nName](image.png)\n\nParagraph',
    ]) {
      for (const input of ['## {++' + body + '++}', '{++## ' + body + '++}']) {
        expect(parseBlockMaps(input)).toEqual([[0, 3], [4, 5]]);
      }
    }
  });

  it('does not synthesize wrappers for GFM-disallowed raw HTML', () => {
    const output = renderWithPlugin('## {++<title>Section\n\nParagraph</title>++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">&lt;title&gt;Section</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">Paragraph&lt;/title&gt;</ins></p>'
    );
  });

  it('does not leak a protected newline after a Markdown escape', () => {
    const output = renderWithPlugin('## {++Section Name\\\nParagraph text.++}');

    expect(output).toContain(
      '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
      '<p><ins class="manuscript-markdown-addition">Paragraph text.</ins></p>'
    );
    expect(output).not.toContain(LINE_PLACEHOLDER);
    expect(output).not.toContain('\uE000');
  });

  it('does not leak an escaped protected paragraph break in either heading form', () => {
    for (const input of [
      '## {++Section Name\\\n\nParagraph text.++}',
      '{++## Section Name\\\n\nParagraph text.++}',
    ]) {
      const output = renderWithPlugin(input);
      expect(output).toContain(
        '<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>\n' +
        '<p><ins class="manuscript-markdown-addition">Paragraph text.</ins></p>'
      );
      expect(output).not.toContain('\uE000');
    }
  });

  it('assigns each generated block its own source map and standard token shape', () => {
    const tokens = createMarkdownItWithPlugin().parse(
      '## {++Section Name\n\nParagraph text.++}',
      {},
    );
    const blockOpens = tokens.filter(token =>
      token.type === 'heading_open' || token.type === 'paragraph_open'
    );
    const inlineTokens = tokens.filter(token => token.type === 'inline');

    expect(blockOpens.map(token => token.map)).toEqual([[0, 1], [2, 3]]);
    expect(blockOpens.every(token => token.block && token.level === 0)).toBe(true);
    expect(inlineTokens.map(token => token.map)).toEqual([[0, 1], [2, 3]]);
    expect(inlineTokens.every(token => token.block && token.level === 1)).toBe(true);
  });

  it('maps a visible split after hidden comment and code-span breaks', () => {
    const inputs = [
      '## {>>first\n\nsecond<<}{++Section\n\nParagraph++}',
      '## {++`Section\n\nName`\n\nParagraph++}',
    ];
    for (const input of inputs) {
      expect(parseBlockMaps(input)).toEqual([[0, 3], [4, 5]]);
    }
  });

  it('maps CRLF heading boundaries as one physical newline each', () => {
    for (const [input, expectedMaps] of [
      ['{++## Section\r\nParagraph++}', [[0, 1], [1, 2]]],
      ['{++## Section\r\n\r\nParagraph++}', [[0, 1], [2, 3]]],
    ] as const) {
      expect(parseBlockMaps(input)).toEqual(expectedMaps);
    }
  });

  it('maps bare-CR heading boundaries as physical newlines', () => {
    for (const [input, expectedMaps] of [
      ['{++## Section\rParagraph++}', [[0, 1], [1, 2]]],
      ['{++## Section\r\rParagraph++}', [[0, 1], [2, 3]]],
    ] as const) {
      expect(parseBlockMaps(input)).toEqual(expectedMaps);
    }
  });

  it('maps a CriticMarkup span of two lines, and the paragraph after it, with any line end', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      expect(parseBlockMaps('{++a' + eol + 'b++}' + eol + eol + 'After')).toEqual([[0, 2], [3, 4]]);
    }
  });

  it('maps headings exactly within surrounding content', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      for (const [open, close] of [['{++', '++}'], ['{--', '--}']]) {
        for (const [lineBreak, bodyStart] of [[eol, 3], [eol + eol, 4]] as const) {
          for (const revisedHeading of [
            '## ' + open + 'Section' + lineBreak + 'Paragraph' + close,
            open + '## Section' + lineBreak + 'Paragraph' + close,
          ]) {
            const input = 'Before' + eol + eol + revisedHeading + eol + eol + 'After';
            expect(parseBlockMaps(input, [1, 3])).toEqual([[2, 3], [bodyStart, bodyStart + 1]]);
          }
        }
      }
    }
  });

  it('maps adjacent collapsed Critic headings from their exact source starts', () => {
    const input =
      'Before\n\n{++## One\n\nBody1++}\n\n{++## Two\nBody2++}\n\nAfter';

    expect(parseBlockMaps(input, [1, 5])).toEqual([[2, 3], [4, 5], [6, 7], [7, 8]]);
  });

  it('counts protected breaks consumed by inline math before a visible split', () => {
    for (const mathCritic of [
      '{>>note\n\nmore<<}',
      '{--old\n\nmore--}',
      '{==marked\n\nmore==}',
      '{~~old\n\nmore~>new~~}',
    ]) {
      for (const input of [
        '## {++$x ' + mathCritic + ' y$\n\nParagraph++}',
        '{++## $x ' + mathCritic + ' y$\n\nParagraph++}',
      ]) {
        expect(parseBlockMaps(input)).toEqual([[0, 3], [4, 5]]);
      }
    }
  });

  it('does not attach consumed math breaks to preceding pending text', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      const body =
        'Section' + eol + 'Continuation $x {--old' + eol + eol + 'more--} y$' +
        eol + eol + 'Paragraph';
      for (const input of ['## {++' + body + '++}', '{++## ' + body + '++}']) {
        expect(parseBlockMaps(input)).toEqual([[0, 1], [1, 4], [5, 6]]);
      }
    }
  });

  it('does not emit an empty paragraph for a trailing blank segment', () => {
    const output = renderWithPlugin('## {++Section Name\n\n++}');

    expect(output).toContain('<h2><ins class="manuscript-markdown-addition">Section Name</ins></h2>');
    expect(output).not.toContain('<p>');
  });
});

// Property 4: Empty line preservation — parameterized
describe('Property 4: Empty line preservation', () => {
  it('renders paragraph breaks inside an addition without leaking the placeholder', () => {
    const output = renderWithPlugin(
      '{++First paragraph.\n\nSecond paragraph.\n\n++}## Statistical Model'
    );

    expect(output).toContain('First paragraph.');
    expect(output).toContain('Second paragraph.');
    expect(output).toContain('## Statistical Model');
    expect(output.match(/<p>/g)).toHaveLength(3);
    expect(output).not.toContain('<br>');
    expect(output).not.toContain('PARA');
    expect(output).not.toContain('\uE000');
  });

  it('preserves nested CriticMarkup across a paragraph break', () => {
    const output = renderWithPlugin('{++outer {--one\n\ntwo--} end++}');

    expect(output).toContain('<ins class="manuscript-markdown-addition">');
    expect(output).toContain('<del class="manuscript-markdown-deletion">one</del></ins></p>');
    expect(output).toContain('<p><ins class="manuscript-markdown-addition"><del class="manuscript-markdown-deletion">two</del>');
    expect(output).not.toContain('{--');
    expect(output).not.toContain('PARA');
  });

  it('preserves emphasis across a paragraph break inside CriticMarkup', () => {
    const output = renderWithPlugin('{++**one\n\ntwo**++}');

    expect(output).toContain('<strong>one</strong></ins></p>');
    expect(output).toContain('<p><ins class="manuscript-markdown-addition"><strong>two</strong>');
    expect(output).not.toContain('PARA');
  });

  const multilineTextWithEmptyLines = fc.array(
    fc.oneof(
      fc.string({ minLength: 1, maxLength: 50 }).filter(s =>
        !s.includes('{') && !s.includes('}') &&
        !s.includes('\n') &&
        hasNoSpecialSyntax(s) &&
        s.trim().length > 0
      ),
      fc.constant('')
    ),
    { minLength: 3, maxLength: 6 }
  ).filter(lines => lines.some(line => line === '') && lines.some(line => line.trim().length > 0) &&
    hasNoSpecialSyntax(lines.join('\n')));

  for (const type of SIMPLE_CRITIC_TYPES) {
    const arb = criticLinesArbitrary(multilineTextWithEmptyLines, type);

    it('should recognize ' + type.name + ' patterns containing empty lines as single patterns', () => {
      fc.assert(
        fc.property(arb, (lines) => {
          const text = lines.join('\n');
          const output = renderWithPlugin(type.open + text + type.close);
          expect(output).toContain(type.cssClass);
          expect(output).toContain('<' + type.tag);
          lines.forEach(line => {
            const trimmed = line.trim();
            if (trimmed.length > 0) expect(output).toContain(escapeHtml(trimmed));
          });
        }),
        { numRuns: 100 }
      );
    });
  }

  it('should recognize substitution patterns with empty lines in both old and new text', () => {
    const filtered = multilineTextWithEmptyLines.filter(lines =>
      lines.every(line => !line.includes('~') && !line.includes('>'))
    );
    fc.assert(
      fc.property(filtered, filtered, (oldLines, newLines) => {
        const output = renderWithPlugin('{~~' + oldLines.join('\n') + '~>' + newLines.join('\n') + '~~}');
        expect(output).toContain('manuscript-markdown-substitution');
        expect(output).toContain('manuscript-markdown-deletion');
        expect(output).toContain('manuscript-markdown-addition');
        oldLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
        newLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
      }),
      { numRuns: 100 }
    );
  });
});

// Property 3 (multiline-Manuscript Markdown-support): Multi-line preview rendering — parameterized
describe('Property 3: Multi-line preview rendering (multiline-Manuscript Markdown-support)', () => {
  const multilineText = fc.array(
    fc.string({ minLength: 1, maxLength: 50 }).filter(s =>
      !s.includes('{') && !s.includes('}') &&
      !s.includes('\n') &&
      hasNoSpecialSyntax(s) &&
      s.trim().length > 0
    ),
    { minLength: 2, maxLength: 5 }
  ).filter(lines => hasNoSpecialSyntax(lines.join('\n')));

  for (const type of SIMPLE_CRITIC_TYPES) {
    const arb = criticLinesArbitrary(multilineText, type);

    it('should render multi-line ' + type.name + ' patterns with correct HTML structure', () => {
      fc.assert(
        fc.property(arb, (lines) => {
          const text = lines.join('\n');
          const output = renderWithPlugin(type.open + text + type.close);
          expect(output).toContain(type.cssClass);
          expect(output).toContain('<' + type.tag);
          expect(output).toContain('</' + type.tag + '>');
          lines.forEach(line => {
            const trimmed = line.trim();
            if (trimmed.length > 0) expect(output).toContain(escapeHtml(trimmed));
          });
        }),
        { numRuns: 100 }
      );
    });
  }

  it('should render multi-line substitution patterns with correct HTML structure', () => {
    const filteredLines = multilineText.filter(lines =>
      lines.every(line => !line.includes('~') && !line.includes('>'))
    );
    fc.assert(
      fc.property(filteredLines, filteredLines, (oldLines, newLines) => {
        const output = renderWithPlugin('{~~' + oldLines.join('\n') + '~>' + newLines.join('\n') + '~~}');
        expect(output).toContain('manuscript-markdown-substitution');
        expect(output).toContain('manuscript-markdown-deletion');
        expect(output).toContain('manuscript-markdown-addition');
        expect(output).toContain('<del');
        expect(output).toContain('<ins');
        oldLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
        newLines.forEach(line => { const t = line.trim(); if (t.length > 0) expect(output).toContain(escapeHtml(t)); });
      }),
      { numRuns: 100 }
    );
  });
});

describe('Mid-line multi-line patterns', () => {
  it('should handle single-line patterns mid-line correctly', () => {
    const output = renderWithPlugin('Text {++add++} and {--del--} patterns');
    expect(output).toContain('manuscript-markdown-addition');
    expect(output).toContain('manuscript-markdown-deletion');
    expect(output).toContain('Text');
    expect(output).toContain('add');
    expect(output).toContain('and');
    expect(output).toContain('del');
    expect(output).toContain('patterns');
  });

  it('renders a mid-line pattern that continues across source lines', () => {
    const input = 'Text before {++multi\nline\naddition++}';
    const output = renderWithPlugin(input);
    expect(output).toContain('Text before');
    expect(output).toContain('<ins class="manuscript-markdown-addition">');
    expect(output).toContain('multi\nline\naddition');
    expect(output).not.toContain('{++');
  });
});

// Property 10: Preview ==highlight== rendering
describe('Property 10: Preview ==highlight== rendering', () => {
  it('should transform ==highlight== patterns into HTML with correct CSS class', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 50 }).filter(s => !s.includes('=') && !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s)),
        (text) => {
          const output = renderWithPlugin('==' + text + '==');
          expect(output).toContain('manuscript-markdown-format-highlight');
          expect(output).toContain(escapeHtml(text));
          expect(output).toContain('<mark');
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('A format highlight with a {== after its opening ==', () => {
  // The == of a {== is no closing ==, as export reads it: it opens a critic
  // highlight, whose ==} closes it, and one that never closes leaves the
  // format highlight unclosed. The preview took it for the closing ==.
  const hl = (text: string) => '<mark class="manuscript-markdown-format-highlight">' + text + '</mark>';
  const critic = (text: string) => '<mark class="manuscript-markdown-highlight">' + text + '</mark>';
  it.each([
    ['==a{=={=={>>==}b', '==a' + critic('{=={&gt;&gt;') + 'b',
      [['text', '==a', false], ['critic_highlight', '{=={>>', false], ['text', 'b', false]]],
    ['==a {==b==} c==', hl('a ' + critic('b') + ' c'),
      [['text', 'a ', true], ['critic_highlight', 'b', true], ['text', ' c', true]]],
    ['==a {==b==}{>>note<<} c==', hl('a <mark class="manuscript-markdown-highlight" data-comment="note">b</mark> c'),
      [['text', 'a ', true], ['critic_highlight', 'b', true], ['critic_comment', '', true], ['text', ' c', true]]],
    ['=={++a {==b==} c++}==', hl('<ins class="manuscript-markdown-addition">a ' + critic('b') + ' c</ins>'),
      [['critic_add', 'a {==b==} c', true]]],
    // The critic highlight's {== pairs with the first ==} after it, and the
    // format highlight's search with the ==} after the second
    ['==a {==b {==c==} d==} e==', hl('a ' + critic('b {==c') + ' d==} e'),
      [['text', 'a ', true], ['critic_highlight', 'b {==c', true], ['text', ' d==} e', true]]],
    // A {== that never closes
    ['==a {==b c', '==a {==b c', [['text', '==a {==b c', false]]],
    // A { after an escaped backslash opens one, and an escaped { none
    ['==a \\\\{==b==} c==', hl('a \\' + critic('b') + ' c'),
      [['text', 'a \\', true], ['critic_highlight', 'b', true], ['text', ' c', true]]],
    ['==a \\{==b==', hl('a {') + 'b==', [['text', 'a {', true], ['text', 'b==', false]]],
  ])('%j shows as export reads it', (markdown, html, runs) => {
    expect(renderWithPlugin(markdown, 'github').match(/<p>[\s\S]*<\/p>/)?.[0]).toBe('<p>' + html + '</p>');
    expect(parseMd(markdown)[0].runs.map(run => [run.type, run.text, !!run.highlight])).toEqual(runs);
  });
});

describe('A format highlight right after an escaped {', () => {
  // An == right after a { that an odd run of backslashes escapes opens a
  // highlight, as export reads it: the { is text, as in \{==x==\}, which
  // import writes for Word's literal braces around a highlight. The preview
  // read the { as a critic highlight's, which made the == none. One right
  // after a { no odd run escapes opens none, as before
  const hl = (text: string) => '<mark class="manuscript-markdown-format-highlight">' + text + '</mark>';
  const critic = (text: string) => '<mark class="manuscript-markdown-highlight">' + text + '</mark>';
  it.each([
    ['\\{==x==\\}', '{' + hl('x') + '}', [['text', '{', false], ['text', 'x', true], ['text', '}', false]]],
    ['\\\\\\{==x==\\}', '\\{' + hl('x') + '}', [['text', '\\{', false], ['text', 'x', true], ['text', '}', false]]],
    ['a \\{==x==\\} b', 'a {' + hl('x') + '} b', [['text', 'a {', false], ['text', 'x', true], ['text', '} b', false]]],
    ['a \\{==x=={red} b', 'a {<mark class="manuscript-markdown-format-highlight manuscript-markdown-highlight-red">x</mark> b',
      [['text', 'a {', false], ['text', 'x', true], ['text', ' b', false]]],
    ['a \\{==x== b', 'a {' + hl('x') + ' b', [['text', 'a {', false], ['text', 'x', true], ['text', ' b', false]]],
    // An == right before a } closes none (see the tests of export)
    ['a \\{==x==} b', 'a {==x==} b', [['text', 'a {==x==} b', false]]],
    ['a {==x==} b', 'a ' + critic('x') + ' b', [['text', 'a ', false], ['critic_highlight', 'x', false], ['text', ' b', false]]],
    ['a \\\\{==x==} b', 'a \\' + critic('x') + ' b', [['text', 'a \\', false], ['critic_highlight', 'x', false], ['text', ' b', false]]],
    ['a ==x== b', 'a ' + hl('x') + ' b', [['text', 'a ', false], ['text', 'x', true], ['text', ' b', false]]],
    ['a \\==x== b', 'a ==x== b', [['text', 'a ==x== b', false]]],
  ])('%j shows as export reads it', (markdown, html, runs) => {
    expect(renderWithPlugin(markdown, 'github').match(/<p>[\s\S]*<\/p>/)?.[0]).toBe('<p>' + html + '</p>');
    expect(parseMd(markdown)[0].runs.map(run => [run.type, run.text, !!run.highlight])).toEqual(runs);
  });

  it('shows one in an insertion and in a critic highlight, as export writes it', () => {
    expect(renderWithPlugin('{++a \\{==x==\\} b++}', 'github')).toContain('<ins class="manuscript-markdown-addition">a {' + hl('x') + '} b</ins>');
    expect(renderWithPlugin('{==a \\{==x==\\} b==}', 'github')).toContain(critic('a {' + hl('x') + '} b'));
  });

  // Export reads a highlight there, its { text, but the editor none, and
  // only a search past it for its ==} could tell the two apart
  it('shows no highlight after a {== that no ==} closes, as the editor does', () => {
    expect(renderWithPlugin('a {==x== b', 'github').match(/<p>[\s\S]*<\/p>/)?.[0]).toBe('<p>a {==x== b</p>');
  });
});

// Highlight color properties
describe('Property 2: Preview renders colored highlights with correct color class', () => {
  const colorIdGen = fc.constantFrom(...VALID_COLOR_IDS as string[]);
  const safeText = fc.string({ minLength: 1, maxLength: 50 }).filter(
    (s: string) => !s.includes('=') && !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s)
  );

  it('should render ==text=={color} with manuscript-markdown-highlight-{color} class', () => {
    fc.assert(
      fc.property(safeText, colorIdGen, (text: string, color: string) => {
        const output = renderWithPlugin('==' + text + '=={' + color + '}');
        expect(output).toContain('manuscript-markdown-highlight-' + color);
        expect(output).toContain('<mark');
        expect(output).toContain(escapeHtml(text));
      }),
      { numRuns: 100 }
    );
  });
});

describe('Property 3: Preview renders default highlights with yellow/amber', () => {
  const safeText = fc.string({ minLength: 1, maxLength: 50 }).filter(
    (s: string) => !s.includes('=') && !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s)
  );

  it('should render ==text== with manuscript-markdown-format-highlight class', () => {
    const originalDefault = getDefaultHighlightColor();
    try {
      setDefaultHighlightColor('yellow');
      fc.assert(
        fc.property(safeText, (text: string) => {
          const output = renderWithPlugin('==' + text + '==');
          expect(output).toContain('manuscript-markdown-format-highlight');
          expect(output).toContain('<mark');
          expect(output).toContain(escapeHtml(text));
        }),
        { numRuns: 100 }
      );
    } finally {
      setDefaultHighlightColor(originalDefault);
    }
  });
});

describe('Property 4: Preview renders CriticMarkup highlights with Comment_Gray', () => {
  const safeText = fc.string({ minLength: 1, maxLength: 50 }).filter(
    (s: string) => !s.includes('{') && !s.includes('}') && !s.includes('=') && hasNoSpecialSyntax(s)
  );

  it('should render {==text==} with manuscript-markdown-highlight class (not format-highlight)', () => {
    fc.assert(
      fc.property(safeText, (text: string) => {
        const output = renderWithPlugin('{==' + text + '==}');
        expect(output).toContain('class="manuscript-markdown-highlight"');
        expect(output).not.toContain('manuscript-markdown-format-highlight');
        expect(output).toContain('<mark');
      }),
      { numRuns: 100 }
    );
  });
});

describe('Property 5: Preview falls back for unrecognized colors', () => {
  const safeText = fc.string({ minLength: 1, maxLength: 50 }).filter(
    (s: string) => !s.includes('=') && !s.includes('{') && !s.includes('}') && hasNoSpecialSyntax(s)
  );
  const defaultColorGen = fc.constantFrom(...VALID_COLOR_IDS as string[]);
  const invalidColorGen = fc.stringMatching(/^[a-z][a-z0-9-]{1,9}$/).filter(
    (s: string) => !(VALID_COLOR_IDS as string[]).includes(s)
  );

  it('should render ==text=={invalid} using configured default color (yellow as second-level fallback)', () => {
    const originalDefault = getDefaultHighlightColor();
    try {
      fc.assert(
        fc.property(safeText, invalidColorGen, defaultColorGen, (text: string, badColor: string, defaultColor: string) => {
          setDefaultHighlightColor(defaultColor);
          const output = renderWithPlugin('==' + text + '=={' + badColor + '}');
          expect(output).toContain('manuscript-markdown-format-highlight');
          if (defaultColor !== 'yellow') {
            expect(output).toContain('manuscript-markdown-highlight-' + defaultColor);
          }
          expect(output).toContain('<mark');
        }),
        { numRuns: 100 }
      );
    } finally {
      setDefaultHighlightColor(originalDefault);
    }
  });

  it('should use yellow/amber fallback when configured default is invalid', () => {
    const originalDefault = getDefaultHighlightColor();
    try {
      setDefaultHighlightColor('not-a-color');
      fc.assert(
        fc.property(safeText, invalidColorGen, (text: string, badColor: string) => {
          const output = renderWithPlugin('==' + text + '=={' + badColor + '}');
          expect(output).toContain('manuscript-markdown-format-highlight');
          expect(output).not.toContain('manuscript-markdown-highlight-not-a-color');
        }),
        { numRuns: 100 }
      );
    } finally {
      setDefaultHighlightColor(originalDefault);
    }
  });
});

// Code region inertness — parameterized
describe('Code region inertness in preview', () => {
  const inlineCodeCases = [
    { name: 'CriticMarkup addition', input: '`{++added++}`', literal: '<code>{++added++}</code>', notContain: ['<ins', 'manuscript-markdown-addition'] },
    { name: 'CriticMarkup deletion', input: '`{--deleted--}`', literal: '<code>{--deleted--}</code>', notContain: ['<del', 'manuscript-markdown-deletion'] },
    { name: 'CriticMarkup substitution', input: '`{~~old~>new~~}`', literal: '<code>{~~old~&gt;new~~}</code>', notContain: ['manuscript-markdown-substitution'] },
    { name: 'CriticMarkup comment', input: '`{>>comment<<}`', literal: '<code>{&gt;&gt;comment&lt;&lt;}</code>', notContain: ['manuscript-markdown-comment'] },
    { name: 'CriticMarkup highlight', input: '`{==highlighted==}`', literal: '<code>{==highlighted==}</code>', notContain: ['manuscript-markdown-highlight'] },
    { name: 'format highlight', input: '`==highlighted==`', literal: '<code>==highlighted==</code>', notContain: ['<mark', 'manuscript-markdown-format-highlight'] },
    { name: 'colored highlight', input: '`==text=={red}`', literal: '<code>==text=={red}</code>', notContain: ['<mark'] },
    { name: 'citation', input: '`[@smith2020]`', literal: '<code>[@smith2020]</code>', notContain: [] },
  ];

  for (const tc of inlineCodeCases) {
    it('renders inline code with ' + tc.name + ' as literal text', () => {
      const output = renderWithPlugin(tc.input);
      expect(output).toContain(tc.literal);
      for (const nc of tc.notContain) {
        expect(output).not.toContain(nc);
      }
    });
  }

  it('renders fenced code block with CriticMarkup as literal text', () => {
    const output = renderWithPlugin('```\n{++added++}\n{--deleted--}\n{==highlighted==}\n==format==\n```');
    expect(output).toContain('<code>');
    expect(output).toContain('{++added++}');
    expect(output).toContain('{--deleted--}');
    expect(output).toContain('{==highlighted==}');
    expect(output).toContain('==format==');
    expect(output).not.toContain('<ins');
    expect(output).not.toContain('<del');
    expect(output).not.toContain('<mark');
    expect(output).not.toContain('manuscript-markdown');
  });

  it('renders multiline CriticMarkup in a fenced code block as literal text', () => {
    const html = renderWithPlugin('```markdown\n{++first\nsecond++}\n```');
    expect(html).toContain('{++first\nsecond++}');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
    expect(html).not.toContain('manuscript-markdown-addition');
  });

  it('renders multiline CriticMarkup in an indented code block as literal text', () => {
    const html = renderWithPlugin('    {++first\n    second++}');
    expect(html).toContain('{++first\nsecond++}');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
    expect(html).not.toContain('manuscript-markdown-addition');
  });

  it('keeps overlapping inline-code regions inert inside an indented code block', () => {
    const html = renderWithPlugin('    `x` `x` {++first\n    second++}');
    expect(html).toContain('`x` `x` {++first\nsecond++}');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
    expect(html).not.toContain('manuscript-markdown-addition');
  });

  it('renders fenced code block with language tag as literal text', () => {
    const output = renderWithPlugin('```markdown\n{++added++}\n```');
    expect(output).toContain('{++added++}');
    expect(output).not.toContain('<ins');
    expect(output).not.toContain('manuscript-markdown');
  });

  it('still processes CriticMarkup outside inline code', () => {
    const output = renderWithPlugin('Before `code` {++after++}');
    expect(output).toContain('<code>code</code>');
    expect(output).toContain('manuscript-markdown-addition');
    expect(output).toContain('<ins');
  });

  it('still processes CriticMarkup surrounding a code span', () => {
    const output = renderWithPlugin('{==`code`==}');
    expect(output).toContain('<code>code</code>');
    expect(output).toContain('manuscript-markdown-highlight');
  });

  it.each([
    ['`   `', '<code>   </code>'],
    ['``  `  ``', '<code> ` </code>'],
    ['` a `', '<code>a</code>'],
  ])('reads %j as CommonMark does, keeping spaces alone', (input, code) => {
    // markdown-it strips a space from each end of spaces alone too
    expect(renderWithPlugin('a ' + input + ' b')).toContain(code);
  });
});

// Comment association tests (unique logic, kept as-is)
describe('Comment association in preview', () => {

  describe('Standalone comments', () => {
    it('should render standalone comment as indicator with data-comment', () => {
      const output = renderWithPlugin('{>>note<<}');
      expect(output).toContain('manuscript-markdown-comment-indicator');
      expect(output).toContain('data-comment="note"');
      expect(output).not.toMatch(/>note</);
    });

    it('should render standalone comment with special chars escaped in data-comment', () => {
      const output = renderWithPlugin('{>>a "quote" & <tag><<}');
      expect(output).toContain('manuscript-markdown-comment-indicator');
      expect(output).toContain('data-comment="a &quot;quote&quot; &amp; &lt;tag&gt;"');
    });

    it('should render multiple standalone comments as separate indicators', () => {
      const output = renderWithPlugin('{>>first<<} {>>second<<}');
      const indicatorCount = (output.match(/manuscript-markdown-comment-indicator/g) || []).length;
      expect(indicatorCount).toBe(2);
      expect(output).toContain('data-comment="first"');
      expect(output).toContain('data-comment="second"');
    });
  });

  describe('Adjacent comment association', () => {
    it('should associate comment with preceding highlight via data-comment', () => {
      const output = renderWithPlugin('{==text==}{>>comment<<}');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('data-comment="comment"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
      expect(output).not.toMatch(/>comment</);
    });

    it('should associate comment with preceding addition via data-comment', () => {
      const output = renderWithPlugin('{++added++}{>>why<<}');
      expect(output).toContain('manuscript-markdown-addition');
      expect(output).toContain('data-comment="why"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    it('should associate comment with preceding deletion via data-comment', () => {
      const output = renderWithPlugin('{--removed--}{>>reason<<}');
      expect(output).toContain('manuscript-markdown-deletion');
      expect(output).toContain('data-comment="reason"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    it('should associate comment with preceding substitution via data-comment', () => {
      const output = renderWithPlugin('{~~old~>new~~}{>>reason<<}');
      expect(output).toContain('manuscript-markdown-substitution');
      expect(output).toContain('data-comment="reason"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    it('should associate comment with preceding format highlight via data-comment', () => {
      const output = renderWithPlugin('==text=={>>note<<}');
      expect(output).toContain('manuscript-markdown-format-highlight');
      expect(output).toContain('data-comment="note"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    it('should concatenate multiple sequential comments with newline separator', () => {
      const output = renderWithPlugin('{==text==}{>>first<<}{>>second<<}');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('data-comment="first\nsecond"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    // A comment can hold its replies, as import writes them, which export
    // reads as the replies written after it, so its tooltip shows them alike
    it.each<[string, string, string]>([
      ['after a critic highlight', '{==text==}{>>first\n  {>>second<<}\n<<}', 'data-comment="first\nsecond"'],
      ['in a heading', '## {==text==}{>>@a (2026-10-22 10:36) | first\n  {>>@b | second<<}\n<<}', 'data-comment="@a (2026-10-22 10:36) | first\n@b | second"'],
      ['on no text', 'a {>>first {>>second<<} {>>third<<}<<} b', 'data-comment="first\nsecond\nthird"'],
      // Word has no reply to a reply, so export writes the reply's text with
      // the {>>...<<} in it
      ['with a reply to a reply', '{==text==}{>>first {>>second {>>third<<}<<}<<}', 'data-comment="first\nsecond {&gt;&gt;third&lt;&lt;}"'],
    ])('shows the replies in a comment %s on lines of their own', (_name, input, expected) => {
      expect(renderWithPlugin(input)).toContain(expected);
    });

    // Export reads a comment after a highlight's comment and a space as one
    // of its own, not a reply
    it('shows a comment after a commented highlight and a space as one of its own', () => {
      const output = renderWithPlugin('{==text==}{>>first<<} {>>second<<}');
      expect(output).toContain('data-comment="first"');
      expect(output).toContain('manuscript-markdown-comment-indicator" data-comment="second"');
    });

    it('still gives a highlight its first comment after a space', () => {
      const output = renderWithPlugin('{==text==} {>>first<<}{>>second<<}');
      expect(output).toContain('data-comment="first\nsecond"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });

    it('renders a deep nest of replies in linear time', () => {
      const input = '{>>note ' + '{>>reply '.repeat(800) + '<<}'.repeat(800) + '<<}';
      // Pairing each comment's replies again for each comment in it took
      // seconds here
      expect(fastestRun(() => renderWithPlugin(input))).toBeLessThan(1000);
    }, 30000);
  });

  describe('ID-based comment ranges', () => {
    it('pairs ranges that end in the order they started in linear time', () => {
      const input = (n: number) => {
        let ranges = '', comments = '';
        for (let i = 0; i < n; i++) ranges = '{#c' + i + '}' + ranges + '{/c' + i + '}';
        for (let i = 0; i < n; i++) comments += '{#c' + i + '>>a<<}';
        // The starts in order, the ends in the same order: each end's start
        // the earliest still open
        let starts = '', ends = '';
        for (let i = 0; i < n; i++) { starts += '{#c' + i + '}'; ends += '{/c' + i + '}'; }
        return starts + 'x' + ends + '\n\n' + comments + '\n\n' + ranges;
      };
      // Searching back through every open start for each end, and taking
      // its start out of the middle, took time in the square of their number
      expect(growthOverSixteenfold(n => { const text = input(n); return fastestRun(() => renderLikePreview(text)); }, 2000)).toBeLessThan(GROWTH_LIMIT);
    }, 60000);

    it('ends a range at the start of its ID that came last', () => {
      const output = renderLikePreview('{#a}one {#b}two {#a}three{/a} four{/b} five{/a}\n\n{#a>>A<<}{#b>>B<<}');
      const span = (comment: string) => '<span class="manuscript-markdown-comment-range" data-comment="' + comment + '">';
      expect(output).toContain(span('A') + 'one ' + span('B') + 'two ' + span('A') + 'three</span> four</span> five</span>');
    });

    it('should create comment range span with data-comment for ID-based comments', () => {
      const output = renderLikePreview('{#1}text{/1}{#1>>comment<<}');
      expect(output).toContain('manuscript-markdown-comment-range');
      expect(output).toContain('data-comment="comment"');
      expect(output).toContain('>text</span>');
    });

    // Export reads the comments right after an ID's body as its replies, as
    // it reads those inside it, but one after a space as a comment of its own
    it.each<[string, string, string, number]>([
      ['inside it', '{#1}text{/1}\n\n{#1>>first\n  {>>second<<}\n<<}', 'data-comment="first\nsecond"', 0],
      ['after it', '{#1}text{/1}\n\n{#1>>first<<}{>>second<<}{>>third<<}', 'data-comment="first\nsecond\nthird"', 0],
      ['after it in its paragraph', '{#1}text{/1}{#1>>first<<}{>>second<<} after', 'data-comment="first\nsecond"', 0],
      ['after it and a space', '{#1}text{/1}\n\n{#1>>first<<} {>>second<<}', 'data-comment="first"', 1],
    ])('shows the replies of a comment body with an ID %s in its range\'s tooltip', (_name, input, expected, indicators) => {
      const output = renderLikePreview(input);
      expect(output).toContain('manuscript-markdown-comment-range');
      expect(output).toContain(expected);
      expect(output.split('manuscript-markdown-comment-indicator').length - 1).toBe(indicators);
    });

    it('should leave range markers without matching comment as empty renders', () => {
      const output = renderLikePreview('{#1}text{/1}');
      expect(output).not.toContain('manuscript-markdown-comment-range');
      expect(output).toContain('text');
    });

    it('should handle multiple ID-based ranges independently', () => {
      const output = renderLikePreview('{#a}alpha{/a}{#b}beta{/b}{#a>>note-a<<}{#b>>note-b<<}');
      expect(output).toContain('data-comment="note-a"');
      expect(output).toContain('data-comment="note-b"');
    });

    // The browser closes a span its cell or paragraph closes, so the cells or
    // paragraphs after it lost the highlight
    const range = (text: string, comment: string) => '<span class="manuscript-markdown-comment-range" data-comment="' + comment + '">' + text + '</span>';
    it.each([
      ['table cells', '| a | b |\n| --- | --- |\n| {#1}c | d{/1} |\n\n{#1>>note<<}', ['<td>' + range('c', 'note') + '</td>', '<td>' + range('d', 'note') + '</td>']],
      ['paragraphs', '{#1}a\n\nb\n\nc{/1}{#1>>note<<}', ['<p>' + range('a', 'note') + '</p>', '<p>' + range('b', 'note') + '</p>', '<p>' + range('c', 'note') + '</p>']],
      ['paragraphs and cells', 'a {#1}b\n\n| c | d |\n| --- | --- |\n| e | f{/1} g |\n\n{#1>>note<<}', ['<p>a ' + range('b', 'note') + '</p>', '<th>' + range('c', 'note') + '</th>', '<td>' + range('f', 'note') + ' g</td>']],
    ])('should write a span in each of the %s a range covers', (_, markdown, parts) => {
      const output = renderLikePreview(markdown);
      for (const part of parts) expect(output).toContain(part);
      // As many spans open as close, past those every render writes
      const count = (html: string, text: string) => html.split(text).length - 1;
      expect(count(output, '<span') - count(output, '</span>')).toBe(count(renderLikePreview('x'), '<span') - count(renderLikePreview('x'), '</span>'));
    });

    it('should end a range with no end after its paragraph at its paragraph', () => {
      const output = renderLikePreview('{#1}a\n\nb\n\n{#1>>note<<}');
      expect(output).toContain('<p>' + range('a', 'note') + '</p>');
      expect(output).toContain('<p>b</p>');
    });

    /** Whether no element of the HTML ends inside another that started after it */
    const nested = (html: string) => {
      const open: string[] = [];
      for (const [, closing, tag] of html.matchAll(/<(\/?)(span|del|ins|mark|em|strong|a|p|td|th|sup)\b[^>]*>/g)) {
        if (!closing) open.push(tag);
        else if (open.pop() !== tag) return false;
      }
      return open.length === 0;
    };
    const DEL = '<del class="manuscript-markdown-deletion">';
    it.each([
      ['ends in a tracked change in the paragraph after the one it started in', '{#1}a\n\n{--b{/1} c--}\n\n{#1>>note<<}',
        '<p>' + range(DEL + 'b</del>', 'note') + DEL + ' c</del></p>'],
      ['starts in a tracked change that ends inside it', '{--a {#1}b--} c{/1}{#1>>note<<}',
        DEL + 'a ' + range('b', 'note') + '</del>' + range(' c', 'note')],
      ['ends inside another range that started inside it', '{#1}a {#2}b{/1} c{/2}{#1>>one<<}{#2>>two<<}',
        range('a ' + range('b', 'two'), 'one') + range(' c', 'two')],
      ['ends in emphasis in a table\'s cell after the one it started in', '| a | b |\n| --- | --- |\n| {#1}c | **d{/1} e** |\n\n{#1>>note<<}',
        '<td>' + range('<strong>d</strong>', 'note') + '<strong> e</strong></td>'],
      ['ends in raw HTML in the paragraph after the one it started in', '{#1}a\n\n<sup>b{/1} c</sup>{#1>>note<<}',
        '<p>' + range('<sup>b</sup>', 'note') + '<sup> c</sup></p>'],
      ['ends in raw HTML in the paragraph it started in', '{#1}a <sup>b{/1} c</sup>{#1>>note<<}',
        '<p>' + range('a <sup>b</sup>', 'note') + '<sup> c</sup></p>'],
      ['starts in raw HTML that ends inside it', '<sup>a {#1}b</sup> c{/1}{#1>>note<<}',
        '<p><sup>a ' + range('b', 'note') + '</sup>' + range(' c', 'note') + '</p>'],
    ])('should nest the elements a range crosses where it %s', (_, markdown, part) => {
      // The browser ended the element the span started outside of with the
      // span, so the text after it lost its formatting
      const output = renderLikePreview(markdown);
      expect(output).toContain(part);
      expect(nested(output)).toBe(true);
    });

    it.each([
      ['an alert', '{#1}a\n\n> [!NOTE]\n> b{/1}\n\n{#1>>note<<}', 'markdown-alert-note', '[!NOTE]', '<p>' + range('\nb', 'note') + '</p>'],
      ['a task item', '{#1}a\n\n- [ ] b{/1}\n\n{#1>>note<<}', 'task-list-item-checkbox', '[ ]', ' ' + range('b', 'note') + '</li>'],
    ])('should keep the marker of %s a range goes on into', (_, markdown, kept, marker, part) => {
      // The span opened again before the marker kept it from being read
      const output = renderLikePreview(markdown);
      expect(output).toContain(kept);
      expect(output).not.toContain(marker);
      expect(output).toContain(part);
    });

    it('should leave raw HTML that crosses emphasis, with no range, as it\'s written', () => {
      // As Markdown writes it, which the browser reads as it would anywhere
      expect(renderLikePreview('**a <sup>b** c</sup>')).toContain('<p><strong>a <sup>b</strong> c</sup></p>');
      expect(renderLikePreview('<sup>a **b</sup> c**')).toContain('<p><sup>a <strong>b</sup> c</strong></p>');
    });

    it('should close and open again raw HTML a tracked change\'s paragraph break comes inside, around emphasis it crosses', () => {
      // The end of the emphasis took the raw HTML's start off the open
      // elements, so the break closed the emphasis again and not the HTML
      const output = renderLikePreview('{++**a <sup>b** c\n\nd</sup>++}');
      expect(output).toContain('<p><ins class="manuscript-markdown-addition"><strong>a <sup>b</strong> c</sup></ins></p>');
      expect(output).toContain('<p><ins class="manuscript-markdown-addition"><sup>d</sup></ins></p>');
    });

    it.each([
      ['alerts of a quote, with no blank line between them,', '{#1}a\n\n> [!NOTE]\n> b\n> [!TIP]\n> c{/1}\n\n{#1>>note<<}',
        ['<p>' + range('\nb', 'note') + '</p></blockquote>', '<p>' + range('\nc', 'note') + '</p></blockquote>']],
      ['paragraphs of a tracked change', '{#1}a {++b\n\nc++} d{/1}{#1>>note<<}',
        ['<p>' + range('a <ins class="manuscript-markdown-addition">b</ins>', 'note') + '</p>', '<p>' + range('<ins class="manuscript-markdown-addition">c</ins> d', 'note') + '</p>']],
    ])('should write a span in each of the %s that a range goes on into', (_, markdown, parts) => {
      // The span opened again before the alerts' quote was split read as text
      // before the first alert, in a quote of its own, and the alerts'
      // paragraphs had none
      const output = renderLikePreview(markdown);
      for (const part of parts) expect(output).toContain(part);
      expect(output).not.toContain('<blockquote><p>');
      expect(nested(output)).toBe(true);
    });

    it('should take a range\'s marker in a comment\'s body as its text', () => {
      // The body's {/1} ended the range, and the real end, with no span open,
      // wrote nothing, so the span had no end
      const output = renderLikePreview('{#1}a {#1>>use {/1} to close the range<<} b{/1}');
      expect(output).toContain('<p>' + range('a  b', 'use {/1} to close the range') + '</p>');
    });

    it('should write nothing for a range end with no span open', () => {
      const output = renderLikePreview('{#1}a{/1}\n\nb{/1}{#1>>note<<}');
      expect(output).toContain('<p>' + range('a', 'note') + '</p>');
      expect(output).toContain('<p>b</p>');
    });

    it('should leave a URL a range covers in a link\'s text as text, with linkify on, as the preview has it', () => {
      // The range's span had no level, so linkify took the text in it for
      // text outside the link and linked the URL, a link in a link (see
      // renderLikePreview)
      const output = renderLikePreview('[a {#1}example.org{/1}](https://host.test){#1>>note<<}');
      expect(output).toContain('<p><a href="https://host.test">a ' + range('example.org', 'note') + '</a></p>');
      expect(output).not.toContain('http://example.org');
    });

    const INS = '<ins class="manuscript-markdown-addition">';
    it.each([
      ['end', '{++{#1}a\n\nb\n\n{/1}++}{#1>>note<<}', ['<p>' + INS + range('a', 'note') + '</ins>', '<p>' + range(INS + 'b</ins>', 'note') + '</p>']],
      ['start', '{++a\n\n{#1}\n\nb{/1}++}{#1>>note<<}', ['<p>' + INS + 'a</ins></p>', '<p>' + INS + range('b', 'note') + '</ins></p>']],
    ])('should keep a range\'s %s in a tracked change\'s paragraph of its own', (_, markdown, parts) => {
      // The paragraph, which shows nothing, was left out with the marker, so
      // the range ended with the paragraph it started in, or had no span
      const output = renderLikePreview(markdown);
      for (const part of parts) expect(output).toContain(part);
      expect(nested(output)).toBe(true);
    });

    /** The text each range's spans cover in the HTML, by its comment, with no whitespace */
    const highlighted = (html: string) => {
      const covered = new Map<string, string>();
      const open: (string | undefined)[] = [];
      for (const [, closing, tag, attributes, text] of html.matchAll(/<(\/?)([a-z]+)\b([^>]*)>|([^<]+)/g)) {
        if (text !== undefined) {
          for (const comment of new Set(open)) if (comment !== undefined) covered.set(comment, (covered.get(comment) ?? '') + text.replace(/\s/g, ''));
        } else if (closing) {
          open.pop();
        } else if (!/\/$/.test(attributes) && !['br', 'hr', 'img', 'input'].includes(tag)) {
          open.push(/manuscript-markdown-comment-range/.test(attributes) ? /data-comment="([^"]*)"/.exec(attributes)?.[1] : undefined);
        }
      }
      return covered;
    };
    it('should cover the text between a range\'s markers in a tracked change\'s paragraphs, wherever its blank lines put them', () => {
      // A paragraph of a tracked change with nothing but a range's marker was
      // left out with it, so the range lost its end or its start
      const part = fc.oneof(
        fc.constantFrom('\n\n', '\n\n\n', ' '),
        fc.constantFrom(...'abcdefgh'.split('')),
      );
      fc.assert(fc.property(
        fc.constantFrom('++', '--'),
        fc.array(part, { minLength: 1, maxLength: 8 }).map(parts => ['x '].concat(parts, [' y'])),
        fc.array(fc.nat(), { minLength: 4, maxLength: 4 }),
        (kind, parts, at) => {
          // Each range's start and end among the parts, after the first, the
          // text before the tracked change, and before the last, after it
          const slots = parts.length - 1;
          const ranges = [1, 2].map(id => {
            const [start, end] = [at[id * 2 - 2] % slots, at[id * 2 - 1] % slots].sort((one, other) => one - other);
            return { id, start: start + 1, end: end + 1 };
          });
          let markdown = '';
          const expected = new Map<string, string>();
          for (let index = 0; index < parts.length; index++) {
            for (const range of ranges) if (range.end === index && range.start < index) markdown += '{/' + range.id + '}';
            for (const range of ranges) if (range.start === index) markdown += '{#' + range.id + '}' + (range.end === index ? '{/' + range.id + '}' : '');
            if (index === 1) markdown += '{' + kind;
            markdown += parts[index];
            if (index === parts.length - 2) markdown += kind + '}';
            for (const range of ranges) {
              if (index >= range.start && index < range.end) expected.set('n' + range.id, (expected.get('n' + range.id) ?? '') + parts[index].replace(/\s/g, ''));
            }
          }
          markdown += '{#1>>n1<<}{#2>>n2<<}';
          const covered = highlighted(renderLikePreview(markdown));
          for (const range of ranges) {
            expect([markdown, covered.get('n' + range.id) ?? '']).toEqual([markdown, expected.get('n' + range.id) ?? '']);
          }
        },
      ), { numRuns: 300 });
    });
  });

  describe('Empty and edge cases', () => {
    it('should remove empty comment silently with no indicator', () => {
      const output = renderWithPlugin('text{>><<}more');
      expect(output).not.toContain('manuscript-markdown-comment');
      expect(output).not.toContain('data-comment');
      expect(output).toContain('textmore');
    });

    it('should not affect text surrounding associated comments', () => {
      const output = renderWithPlugin('before {==text==}{>>note<<} after');
      expect(output).toContain('before');
      expect(output).toContain('after');
      expect(output).toContain('text');
      expect(output).toContain('data-comment="note"');
    });

    it('should handle comment after highlight in a list item', () => {
      const output = renderWithPlugin('- Item {==text==}{>>note<<}');
      expect(output).toContain('<ul>');
      expect(output).toContain('manuscript-markdown-highlight');
      expect(output).toContain('data-comment="note"');
      expect(output).not.toContain('manuscript-markdown-comment-indicator');
    });
  });
});

// Whitespace-separated comment association
describe('Property 1: Whitespace-Separated Comment Association (Bug Condition Exploration)', () => {
  const elementTypes = [
    { name: 'highlight',        open: '{==', close: '==}', tag: 'mark' },
    { name: 'addition',         open: '{++', close: '++}', tag: 'ins'  },
    { name: 'deletion',         open: '{--', close: '--}', tag: 'del'  },
    { name: 'substitution',     open: '{~~', close: '~~}', tag: 'span' },
    { name: 'format highlight', open: '==',  close: '==',  tag: 'mark' },
  ];

  const elementTypeArb = fc.constantFrom(...elementTypes);
  const whitespaceArb = fc.array(fc.constantFrom(' ', '\t'), { minLength: 1, maxLength: 5 }).map(arr => arr.join(''));
  const commentTextArb = fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z0-9 ]+$/.test(s) && s.trim().length > 0);

  it('should associate comment with preceding CriticMarkup element when separated by whitespace', () => {
    fc.assert(
      fc.property(elementTypeArb, whitespaceArb, commentTextArb, (elemType, ws, commentText) => {
        let input: string;
        if (elemType.name === 'substitution') {
          input = elemType.open + 'old~>new' + elemType.close + ws + '{>>' + commentText + '<<}';
        } else {
          input = elemType.open + 'text' + elemType.close + ws + '{>>' + commentText + '<<}';
        }
        const output = renderWithPlugin(input);
        expect(output).toContain('data-comment="' + escapeHtml(commentText) + '"');
        expect(output).not.toContain('manuscript-markdown-comment-indicator');
      }),
      { numRuns: 50 }
    );
  });
});

describe('Property 2: Preservation — Non-Whitespace-Separated Behavior', () => {
  const elementTypes = [
    { name: 'highlight',        open: '{==', close: '==}', tag: 'mark',  cssClass: 'manuscript-markdown-highlight' },
    { name: 'addition',         open: '{++', close: '++}', tag: 'ins',   cssClass: 'manuscript-markdown-addition' },
    { name: 'deletion',         open: '{--', close: '--}', tag: 'del',   cssClass: 'manuscript-markdown-deletion' },
    { name: 'substitution',     open: '{~~', close: '~~}', tag: 'span',  cssClass: 'manuscript-markdown-substitution' },
    { name: 'format highlight', open: '==',  close: '==',  tag: 'mark',  cssClass: 'manuscript-markdown-format-highlight' },
  ];

  const elementTypeArb = fc.constantFrom(...elementTypes);
  const commentTextArb = fc.stringMatching(/^[a-zA-Z0-9]+$/).filter(s => s.length >= 1 && s.length <= 10);
  const nonWsSeparatorArb = fc.stringMatching(/^[a-zA-Z0-9]+$/).filter(s => s.length >= 1 && s.length <= 10);

  function buildElementInput(elemType: typeof elementTypes[number]): string {
    if (elemType.name === 'substitution') return elemType.open + 'old~>new' + elemType.close;
    return elemType.open + 'text' + elemType.close;
  }

  describe('Direct adjacency association', () => {
    it('should set data-comment on element tag when comment is directly adjacent', () => {
      fc.assert(
        fc.property(elementTypeArb, commentTextArb, (elemType, commentText) => {
          const output = renderWithPlugin(buildElementInput(elemType) + '{>>' + commentText + '<<}');
          expect(output).toContain('data-comment="' + escapeHtml(commentText) + '"');
          expect(output).not.toContain('manuscript-markdown-comment-indicator');
          expect(output).toContain(elemType.cssClass);
        }),
        { numRuns: 50 }
      );
    });
  });

  describe('Non-whitespace separation renders standalone indicator', () => {
    it('should render comment as standalone indicator when non-whitespace text separates it from element', () => {
      fc.assert(
        fc.property(elementTypeArb, nonWsSeparatorArb, commentTextArb, (elemType, separator, commentText) => {
          const output = renderWithPlugin(buildElementInput(elemType) + separator + '{>>' + commentText + '<<}');
          expect(output).toContain('manuscript-markdown-comment-indicator');
          expect(output).toContain('data-comment="' + escapeHtml(commentText) + '"');
        }),
        { numRuns: 50 }
      );
    });
  });

  describe('Standalone comment with no preceding element', () => {
    it('should render comment as indicator when no CriticMarkup element precedes it', () => {
      fc.assert(
        fc.property(commentTextArb, (commentText) => {
          const output = renderWithPlugin('{>>' + commentText + '<<}');
          expect(output).toContain('manuscript-markdown-comment-indicator');
          expect(output).toContain('data-comment="' + escapeHtml(commentText) + '"');
        }),
        { numRuns: 50 }
      );
    });

    it('should render comment as indicator when preceded only by plain text', () => {
      fc.assert(
        fc.property(nonWsSeparatorArb, commentTextArb, (plainText, commentText) => {
          const output = renderWithPlugin(plainText + ' {>>' + commentText + '<<}');
          expect(output).toContain('manuscript-markdown-comment-indicator');
          expect(output).toContain('data-comment="' + escapeHtml(commentText) + '"');
        }),
        { numRuns: 50 }
      );
    });
  });

  describe('Empty comment removal', () => {
    it('should silently remove empty comments', () => {
      const output = renderWithPlugin('{>><<}', 'github');
      expect(output).not.toContain('manuscript-markdown-comment');
      expect(output).not.toContain('data-comment');
      expect(output).toContain('<p></p>\n');
    });

    it('should silently remove empty comment adjacent to element without affecting element', () => {
      fc.assert(
        fc.property(elementTypeArb, (elemType) => {
          const output = renderWithPlugin(buildElementInput(elemType) + '{>><<}');
          expect(output).toContain(elemType.cssClass);
          expect(output).not.toContain('data-comment');
          expect(output).not.toContain('manuscript-markdown-comment-indicator');
        }),
        { numRuns: 50 }
      );
    });
  });

  describe('Multiple comment concatenation', () => {
    it('should concatenate multiple adjacent comments with newline in data-comment', () => {
      fc.assert(
        fc.property(elementTypeArb, commentTextArb, commentTextArb, (elemType, commentA, commentB) => {
          const output = renderWithPlugin(buildElementInput(elemType) + '{>>' + commentA + '<<}{>>' + commentB + '<<}');
          const expectedAttr = 'data-comment="' + escapeHtml(commentA) + '\n' + escapeHtml(commentB) + '"';
          expect(output).toContain(expectedAttr);
          expect(output).not.toContain('manuscript-markdown-comment-indicator');
          expect(output).toContain(elemType.cssClass);
        }),
        { numRuns: 50 }
      );
    });
  });
});

// Stylesheet declaration tests (moved from extension.test.ts)
describe('Stylesheet declaration', () => {
  it('should declare preview stylesheet in package.json', () => {
    const packageJsonPath = path.join(__dirname, '..', '..', 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    expect(packageJson.contributes).toBeDefined();
    expect(packageJson.contributes['markdown.previewStyles']).toBeDefined();
    expect(Array.isArray(packageJson.contributes['markdown.previewStyles'])).toBe(true);
    expect(packageJson.contributes['markdown.previewStyles']).toContain('./media/manuscript-markdown.css');
  });

  it('should declare markdown.markdownItPlugins in package.json', () => {
    const packageJsonPath = path.join(__dirname, '..', '..', 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    expect(packageJson.contributes).toBeDefined();
    expect(packageJson.contributes['markdown.markdownItPlugins']).toBe(true);
  });

  it('should have CSS file at declared path', () => {
    const cssPath = path.join(__dirname, '..', '..', 'media', 'manuscript-markdown.css');
    expect(fs.existsSync(cssPath)).toBe(true);
    const cssContent = fs.readFileSync(cssPath, 'utf-8');
    expect(cssContent).toContain('.manuscript-markdown-addition');
    expect(cssContent).toContain('.manuscript-markdown-deletion');
    expect(cssContent).toContain('.manuscript-markdown-substitution');
    expect(cssContent).toContain('.manuscript-markdown-comment');
    expect(cssContent).toContain('.manuscript-markdown-highlight');
  });

  it('uses the bubble cursor for comments and leaves links and plain citations alone', () => {
    const media = path.join(__dirname, '..', '..', 'media');
    const css = fs.readFileSync(path.join(media, 'manuscript-markdown.css'), 'utf8');
    const body = renderWithPlugin('The {==highlight==}{>>one<<} uses {#a}a range{/a}{#a>>two<<}. {>>three<<}\n\n'
      + 'A [{==link==}{>>four<<}](#section) and [@cite].');
    const { document } = parseHTML('<html><head><style>' + css + '</style></head><body>' + body + '</body></html>');
    const rules = Array.from(document.querySelector('style')!.sheet!.cssRules).filter((rule): rule is CSSStyleRule => 'selectorText' in rule);
    const bubble = rules.find(rule => rule.style.cursor?.includes('comment-cursor.svg'));
    expect(bubble).toBeDefined();
    expect(fs.existsSync(path.join(media, 'comment-cursor.svg'))).toBe(true);
    const targets = [...document.querySelectorAll(bubble!.selectorText)];
    expect(targets.map(el => el.getAttribute('data-comment'))).toEqual(['one', 'two', 'three']);
    const citation = document.querySelector('.manuscript-markdown-citation')!;
    expect(rules.some(rule => rule.style.cursor === 'help' && citation.matches(rule.selectorText))).toBe(false);
  });
});

describe('Grid table preview', () => {
  it('renders grid table as HTML table', () => {
    const gridMd = [
      '+------+------+',
      '| H1   | H2   |',
      '+======+======+',
      '| A    | B    |',
      '+------+------+',
    ].join('\n');
    const html = renderWithPlugin(gridMd);
    expect(html).toContain('<table>');
    expect(html).toContain('<th>');
    expect(html).toContain('H1');
    expect(html).toContain('<td>');
    expect(html).toContain('A');
  });

  it('renders a grid table of many rows in time linear in their number', () => {
    // Each cell of a table without a header looked its row up among the
    // body's rows, which went quadratic in their number: four times as long
    // as the same table with a header row, which skipped the lookup. Timed
    // against that table, as a CI runner several times slower took an
    // absolute bound past its limit.
    const table = (header: boolean) => GRID_TABLE_PLACEHOLDER_PREFIX + Buffer.from(JSON.stringify({
      rows: Array.from({ length: 200000 }, (_, i) => ({ cells: ['x'], header: header && i === 0 })),
    })).toString('base64') + ' -->';
    const headerless = table(false);
    const headed = table(true);
    let html = '';
    const withHeader = fastestRun(() => renderWithPlugin(headed), 1);
    const withoutHeader = fastestRun(() => { html = renderWithPlugin(headerless); }, 1);
    expect(withoutHeader).toBeLessThan(2 * withHeader + 200);
    expect(html).not.toContain('<th>');
    expect(html.split('<td>').length - 1).toBe(200000);
  }, 120000);

  it('a grid table placeholder the document writes that holds no table stays a comment', () => {
    // One with no rows, or a cell that isn't text, threw out of the render
    // nor one whose widths aren't one a column, which export wrote as NaN
    for (const data of [{}, { rows: 5 }, { rows: [{ cells: [1], header: false }] }, { rows: [{ header: true }] },
      { rows: [] }, { rows: [{ cells: [], header: false }] }, { rows: [{ cells: ['a'], header: false }], colWidths: [] }]) {
      const placeholder = GRID_TABLE_PLACEHOLDER_PREFIX + Buffer.from(JSON.stringify(data)).toString('base64') + ' -->';
      const html = renderWithPlugin('Before\n\n' + placeholder + '\n\nAfter');
      expect(html).toContain('<p>After</p>');
      expect(html).not.toContain('<table');
    }
  });

  it('renders runs of three dollars, among others, in time linear in their number', () => {
    // Each run's last two looked for a display equation's close, a run of
    // two exactly, to the text's end: 160 KB took 8 s
    const d = (n: number) => '$'.repeat(n);
    for (const unit of [d(3) + ' ', d(3) + ' ' + d(1) + 'a ', 'a' + d(1) + ' ' + d(3) + ' ', d(3) + ' \\' + d(1) + ' ']) {
      const text = unit.repeat(Math.ceil(200000 / unit.length));
      expect(fastestRun(() => renderWithPlugin(text), 1)).toBeLessThan(2000);
    }
    expect(renderWithPlugin('a ' + d(1) + 'x' + d(1) + ' b')).toContain('x');
  }, 120000);

  it('keeps explicit line breaks and code text in grid cells as Word reads them', () => {
    const grid = ['+-----------+', '| A\\        |', '| B         |', '+===========+',
      '| `A        |', '| B`        |', '|           |', '| C         |', '+-----------+'].join('\n');
    const html = renderWithPlugin(grid);
    expect(html).toContain('<th>A<br>\nB</th>');
    expect(html).toContain('<td><code>A B</code><br>\n<br>\nC</td>');
  });

  it('renders grid table without header', () => {
    const gridMd = [
      '+------+------+',
      '| A    | B    |',
      '+------+------+',
      '| C    | D    |',
      '+------+------+',
    ].join('\n');
    const html = renderWithPlugin(gridMd);
    expect(html).toContain('<table>');
    expect(html).not.toContain('<th>');
    expect(html).toContain('<td>A</td>');
    expect(html).toContain('<td>D</td>');
  });

  it('renders a grid table\'s alignment', () => {
    // A separator with colons wasn't a grid table's
    const gridMd = [
      '+------+------+',
      '| H1   | H2   |',
      '+:=====+=====:+',
      '| A    | B    |',
      '+------+------+',
    ].join('\n');
    const html = renderWithPlugin(gridMd);
    expect(html).toContain('<th style="text-align:left">H1</th>');
    expect(html).toContain('<td style="text-align:right">B</td>');
  });

  it('shows a grid table\'s lines in an HTML block as its text, as a pipe table\'s', () => {
    // The grid table split the block, and its </div> closed the preview's
    const html = renderWithPlugin('<div>\n<table><tr><td>a</td></tr></table>\n+---+\n| g |\n+===+\n| b |\n+---+\n</div>\n');
    expect(html).toContain('<div data-line="0"><div>\n<table><tr><td>a</td></tr></table>\n+---+\n| g |\n+===+\n| b |\n+---+\n</div>\n</div>');
    expect(html).not.toContain('<th>');
  });
});

describe('Embed preview document resolution', () => {
  for (const quoting of ['"', "'"]) {
    it('renders a table with a quoted spaced path: ' + quoting, () => {
      const html = renderWithEmbedSetup(
        '<!-- embed: ' + quoting + 'my data/some table.csv' + quoting + ' headers=1 -->',
        makeEmbedResolver({ '/doc/my data/some table.csv': 'Name,Age\nAlice,30' }),
        { currentDocument: { fsPath: '/doc/file.md' } },
      );
      expect(html).toContain('<table');
      expect(html).toContain('Alice');
    });
  }

  it('preserves image titles, nested parentheses, and standard destinations', () => {
    for (const destination of [
      'my figures/some image.png "A title"',
      '<my figures/some image.png> "A title"',
      'my%20figures/some%20image.png "A title"',
    ]) {
      const html = renderWithPlugin('![description](' + destination + ')');
      expect(html).toContain('src="my%20figures/some%20image.png"');
      expect(html).toContain('title="A title"');
    }
    expect(renderWithPlugin('![](my figures/plot (final).png)')).toContain('src="my%20figures/plot%20(final).png"');
  });

  it('leaves code and malformed image destinations alone', () => {
    for (const input of [
      '`![alt](some image.png)`',
      '```md\n![alt](some image.png)\n```',
      '![alt](some image.png]',
      '![alt](some\nimage.png)',
      '![alt](javascript:alert (1))',
    ]) {
      expect(renderWithPlugin(input)).not.toContain('<img');
    }
    expect(renderWithPlugin('[link](some image.png)')).not.toContain('<a ');
  });

  it('renders a table whose bare path contains spaces', () => {
    const html = renderWithEmbedSetup(
      '<!-- embed: my data/some table.csv headers=1 -->',
      makeEmbedResolver({ '/doc/my data/some table.csv': 'Name,Age\nAlice,30' }),
      { currentDocument: { fsPath: '/doc/file.md' } },
    );
    expect(html).toContain('<table');
    expect(html).toContain('Alice');
  });

  it('renders an image whose bare path contains spaces', () => {
    const html = renderWithPlugin('![description of some image](my figures/some image.png)');
    expect(html).toContain('<img src="my%20figures/some%20image.png" alt="description of some image"');
  });

  it('reads a long run of spaces in an image\'s bare path in linear time', () => {
    // Each space of the run scanned the rest of it for a title
    const t0 = performance.now();
    const html = renderWithPlugin('![x](a' + ' '.repeat(100_000) + 'b.png "t")');
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(html).toContain('title="t"');
  });

  it('uses state.env.currentDocument to resolve embed paths', () => {
    const resolver = makeEmbedResolver({
      '/doc/data.csv': 'Name,Age\nAlice,30',
    });
    const html = renderWithEmbedSetup(
      '<!-- embed: data.csv -->',
      resolver,
      { currentDocument: { fsPath: '/doc/file.md' } },
    );

    expect(html).toContain('<table');
    expect(html).toContain('Alice');
  });

  it('prefers state.env.currentDocument over a stale manuscriptDocumentPath fallback', () => {
    const resolver = makeEmbedResolver({
      '/right/data.csv': 'Name,Age\nAlice,30',
      '/wrong/data.csv': 'Name,Age\nBob,25',
    });
    const html = renderWithEmbedSetup(
      '<!-- embed: data.csv -->',
      resolver,
      { currentDocument: { fsPath: '/right/file.md' } },
      '/wrong/file.md',
    );

    expect(html).toContain('Alice');
    expect(html).not.toContain('Bob');
  });

  it('finds the document of a source, the latched one of those with the same text', () => {
    // Two manuscripts of the same text in different folders, A's open
    // first: B's preview, in focus with no editor active, latched onto B
    const docs = [
      { path: '/A/paper.md', text: () => '<!-- embed: inputs.csv -->' },
      { path: '/B/paper.md', text: () => '<!-- embed: inputs.csv -->' },
      { path: '/C/other.md', text: () => 'Other' },
    ];
    expect(documentPathWithSource('<!-- embed: inputs.csv -->', docs, '/B/paper.md')).toBe('/B/paper.md');
    expect(documentPathWithSource('<!-- embed: inputs.csv -->', docs, undefined)).toBe('/A/paper.md');
    // A locked preview of a document whose text is its own alone
    expect(documentPathWithSource('Other', docs, '/B/paper.md')).toBe('/C/other.md');
    expect(documentPathWithSource('Missing', docs, '/B/paper.md')).toBeUndefined();
  });

  it('uses manuscriptGetDocumentPath to resolve embed paths', () => {
    const resolver = makeEmbedResolver({
      '/dynamic/data.csv': 'Name,Age\nCarol,40',
    });
    const html = renderWithEmbedSetup(
      '<!-- embed: data.csv -->',
      resolver,
      undefined,
      undefined,
      (src) => src.includes('embed') ? '/dynamic/file.md' : undefined,
    );

    expect(html).toContain('Carol');
  });

  it.each([['\\r\\n', '\r\n'], ['\\r', '\r']])('gives manuscriptGetDocumentPath the source as it is, with %s line ends', (_name, eol) => {
    // The extension finds the document whose text is the source, which the
    // preview had read with its line ends as \n by then, so it found none
    // and embedded nothing
    const resolver = makeEmbedResolver({
      '/dynamic/data.csv': 'Name,Age\nCarol,40',
    });
    const source = 'p' + eol + eol + '<!-- embed: data.csv -->' + eol;
    const html = renderWithEmbedSetup(source, resolver, undefined, undefined, src => src === source ? '/dynamic/file.md' : undefined);
    expect(html).toContain('Carol');
  });

  it('prefers the document whose text is the source over manuscriptDocumentPath', () => {
    // A locked preview of one document, rendered while another is focused
    const resolver = makeEmbedResolver({
      '/focused/data.csv': 'Name,Age\nDana,35',
      '/previewed/data.csv': 'Name,Age\nEvan,28',
    });
    const html = renderWithEmbedSetup(
      '<!-- embed: data.csv -->',
      resolver,
      undefined,
      '/focused/file.md',
      () => '/previewed/file.md',
    );

    expect(html).toContain('Evan');
    expect(html).not.toContain('Dana');
  });

  it('falls back to manuscriptDocumentPath when no open document has the source', () => {
    const resolver = makeEmbedResolver({
      '/cached/data.csv': 'Name,Age\nDana,35',
    });
    const html = renderWithEmbedSetup(
      '<!-- embed: data.csv -->',
      resolver,
      undefined,
      '/cached/file.md',
      () => undefined,
    );

    expect(html).toContain('Dana');
  });
});

describe('Table numeric formatting preview', () => {
  it('applies document defaults and per-table source cancellation', () => {
    const input = [
      '---', 'table-digits: 2', 'table-decimal-mark: midpoint', '---', '',
      '| Value |', '| --- |', '| 12.3 |', '',
      '<!-- table-digits: source -->', '| Value |', '| --- |', '| 4.50 |',
    ].join('\n');
    const html = renderWithPlugin(input);
    expect(html).toContain('12\u00b730');
    expect(html).toContain('4\u00b750');
  });

  it('honors HTML table data attributes', () => {
    const html = renderWithPlugin('<table data-digits="1" data-decimal-mark="comma"><tr><td>12.34</td></tr></table>');
    expect(html).toContain('12,3');
  });

  it('formats embedded CSV and honors per-table overrides', () => {
    const resolver = makeEmbedResolver({ '/doc/data.csv': 'Value\n12.30' });
    const input = [
      '---', 'table-digits: 1', 'table-decimal-mark: midpoint', '---', '',
      '<!-- table-digits: source -->', '<!-- embed: data.csv -->',
    ].join('\n');
    const html = renderWithEmbedSetup(input, resolver, { currentDocument: { fsPath: '/doc/file.md' } });
    expect(html).toContain('12\u00b730');
  });
});

// Import writes Word's highlight on part of an equation in {==...==} only at
// an inline equation's top level, so the preview, which splits an inline
// equation at CriticMarkup, gives KaTeX pieces that are each an equation. It
// leaves display math to the host's renderer, markers and all, so import
// writes none there
describe('a highlight inside an equation, as import writes it', () => {
  function render(markdown: string): string {
    const md = new MarkdownIt({ html: true });
    md.inline.ruler.after('escape', 'test_host_display_math', (state: any, silent: boolean) => {
      if (state.src.slice(state.pos, state.pos + 2) !== '$$') return false;
      const closePos = state.src.indexOf('$$', state.pos + 2);
      if (closePos === -1) return false;
      if (!silent) {
        const token = state.push('test_host_display_math', 'math', 0);
        token.content = state.src.slice(state.pos + 2, closePos);
      }
      state.pos = closePos + 2;
      return true;
    });
    md.renderer.rules.test_host_display_math = (tokens, idx) => '<katex-display>' + escapeHtml(tokens[idx].content) + '</katex-display>';
    md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + escapeHtml(tokens[idx].content) + '</katex>';
    md.use(manuscriptMarkdownPlugin);
    return md.render(markdown);
  }

  /** Whether `latex` closes each brace it opens, as an equation does */
  function whole(latex: string): boolean {
    let depth = 0;
    for (const [brace] of latex.matchAll(/\\.|[{}]/g)) {
      if (brace === '{') depth++;
      else if (brace === '}' && --depth < 0) return false;
    }
    return depth === 0;
  }

  const shapes = ['a{==b==}c', 'a{==b+c==}d', 'a{==\\frac{b}{c}==}d', 'a{===b==}c'];

  it.each(shapes)('gives KaTeX whole equations for $%s$, and highlights its part', latex => {
    const html = render('A $' + latex + '$ B.');
    const pieces = [...html.matchAll(/<katex>([\s\S]*?)<\/katex>/g)].map(match => match[1]);
    expect(pieces).toHaveLength(3);
    for (const piece of pieces) expect(whole(piece)).toBe(true);
    expect(html).toContain('<mark class="manuscript-markdown-highlight"><katex>');
  });

  // Why import writes none in a structure
  it('gives KaTeX pieces that aren\'t equations for a highlight in a fraction', () => {
    const pieces = [...render('A $\\frac{a}{{==b==}}$ B.').matchAll(/<katex>([\s\S]*?)<\/katex>/g)].map(match => match[1]);
    expect(pieces.some(piece => !whole(piece))).toBe(true);
  });

  // Why import writes none in display math
  it.each(shapes)('gives the host display math of %s with its markers as they are', latex => {
    const html = render('$$\n' + latex + '\n$$');
    expect([...html.matchAll(/<katex-display>([\s\S]*?)<\/katex-display>/g)].map(match => match[1])).toEqual(['\n' + latex + '\n']);
    expect(html).not.toContain('<katex>');
  });
});

// Import writes the text that goes on in a display equation's paragraph
// after its closing fence, on the fence's line, and export writes it in the
// equation's Word paragraph. VS Code's math extension's block rule left the
// rest of that line out of the preview
describe('text after a display equation\'s closing fence', () => {
  const fence = '$'.repeat(2);
  const x = fence + '\nx\n' + fence;
  const z = fence + '\nz\n' + fence;

  /** VS Code's math extension's rules (markdown-math), as they read these:
   *  display math in a block from a line that starts with a fence to the
   *  next line that holds one, leaving out the rest of that line where the
   *  fence doesn't end it, and inline math, not after a $, a \ or a word
   *  character */
  function host(md: MarkdownIt): void {
    md.block.ruler.after('blockquote', 'math_block', (state: any, startLine: number, endLine: number, silent: boolean) => {
      const start = state.bMarks[startLine] + state.tShift[startLine];
      const first = state.src.slice(start, state.eMarks[startLine]);
      if (!first.startsWith(fence) || first.slice(2).includes(fence)) return false;
      if (silent) return true;
      let line = startLine;
      let last = '';
      for (let found = false; !found;) {
        line++;
        const pos = state.bMarks[line] + state.tShift[line];
        const max = state.eMarks[line];
        if (line >= endLine || pos < max && state.tShift[line] < state.blkIndent) break;
        const text = state.src.slice(pos, max);
        found = text.includes(fence);
        if (text.trim().endsWith(fence)) last = text.slice(0, text.lastIndexOf(fence));
      }
      state.line = line + 1;
      const token = state.push('math_block', 'math', 0);
      token.block = true;
      token.content = state.getLines(startLine + 1, line, state.tShift[startLine], true) + last;
      token.map = [startLine, state.line];
      token.markup = fence;
      return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
    md.inline.ruler.after('escape', 'math_inline', (state: any, silent: boolean) => {
      if (state.src[state.pos] !== '$' || /[$\\\w]/.test(state.src[state.pos - 1] ?? '')) return false;
      const close = state.src.indexOf('$', state.pos + 1);
      if (close <= state.pos + 1) return false;
      if (!silent) state.push('math_inline', 'math', 0).content = state.src.slice(state.pos + 1, close);
      state.pos = close + 1;
      return true;
    });
    md.renderer.rules.math_block = (tokens, idx) => '<katex-display>' + escapeHtml(tokens[idx].content.trim()) + '</katex-display>\n';
    md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + escapeHtml(tokens[idx].content) + '</katex>';
  }

  /** `markdown` in the preview, with the math extension's rules registered
   *  before this plugin's or after them, as VS Code can load either first,
   *  without the color scheme's marker and the styles before the document */
  function render(markdown: string, hostFirst = true): string {
    const md = new MarkdownIt({ html: true });
    if (hostFirst) host(md);
    md.use(manuscriptMarkdownPlugin);
    if (!hostFirst) host(md);
    return md.render(markdown).replace(/^<span data-manuscript-color-scheme[^>]*><\/span>\n(<style>\n[\s\S]*?<\/style>\n)*/, '');
  }

  const comment = '<span class="manuscript-markdown-comment-indicator" data-comment="c"></span>';
  it.each([
    ['after &#32;', 'a\n' + x + '&#32;b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p> b.</p>\n'],
    ['after a space', 'a\n' + x + ' b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>b.</p>\n'],
    ['right after it', 'a\n' + x + 'b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>b.</p>\n'],
    ['with inline math after &#32;', 'a\n' + x + '&#32;$y$ b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p> <katex>y</katex> b.</p>\n'],
    // As export reads no inline math right after the fence's $, and as the
    // next import escapes it
    ['with a $ right after it', 'a\n' + x + '$y$ b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>$y$ b.</p>\n'],
    ['with an escaped $', 'a\n' + x + '\\$y$ b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>$y$ b.</p>\n'],
    ['with a comment after it', 'a\n' + x + '{>>c<<} b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>' + comment + ' b.</p>\n'],
    ['after a second equation, with inline math between them', 'a\n' + x + '\n$y$\n' + z + '&#32;b.\n',
      '<p>a</p>\n<katex-display>x</katex-display>\n<p><katex>y</katex></p>\n<katex-display>z</katex-display>\n<p> b.</p>\n'],
    // In a tight list's item, without a paragraph, as the item's text before
    ['in a list item', '- a\n  ' + x.replace(/\n/g, '\n  ') + '&#32;b.\n', '<ul>\n<li>a<katex-display>x</katex-display>\n b.</li>\n</ul>\n'],
    ['in a quote', '> a\n> ' + x.replace(/\n/g, '\n> ') + '&#32;b.\n',
      '<blockquote>\n<p>a</p>\n<katex-display>x</katex-display>\n<p> b.</p>\n</blockquote>\n'],
    // A space before a $, which opens inline math there, as export reads it
    ['with inline math after a space', 'a\n' + x + ' $y$ b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p><katex>y</katex> b.</p>\n'],
    // With the line after it, which goes on from it in the paragraph, as
    // export writes them in one Word paragraph: across a soft break, an
    // emphasis's span and a line break
    ['with the line after it', 'a\n' + x + ' b\nc\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>b\nc</p>\n'],
    ['with the line after it in a list item', '- a\n  ' + x.replace(/\n/g, '\n  ') + ' b\n  c\n',
      '<ul>\n<li>a<katex-display>x</katex-display>\nb\nc</li>\n</ul>\n'],
    ['with an emphasis across the line after it', 'a\n' + x + ' *b\nc*\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p><em>b\nc</em></p>\n'],
    ['with a line break before the line after it', 'a\n' + x + ' b  \nc\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>b<br>\nc</p>\n'],
    // A list of equations alone, which has no paragraphs to read its
    // tightness from, tight as markdown-it reads it, with no blank line
    // between its items' blocks, or loose
    ['in a tight list of equations alone', '- ' + x.replace(/\n/g, '\n  ') + ' b\n- ' + z.replace(/\n/g, '\n  ') + ' c\n',
      '<ul>\n<li>\n<katex-display>x</katex-display>\nb</li>\n<li>\n<katex-display>z</katex-display>\nc</li>\n</ul>\n'],
    ['in a loose list of equations alone', '- ' + x.replace(/\n/g, '\n  ') + ' b\n\n- ' + z.replace(/\n/g, '\n  ') + ' c\n',
      '<ul>\n<li>\n<katex-display>x</katex-display>\n<p>b</p>\n</li>\n<li>\n<katex-display>z</katex-display>\n<p>c</p>\n</li>\n</ul>\n'],
    ['in a list item of an equation alone', '- ' + x.replace(/\n/g, '\n  ') + ' b\n', '<ul>\n<li>\n<katex-display>x</katex-display>\nb</li>\n</ul>\n'],
  ])('shows the text %s', (_name, markdown, expected) => {
    expect(render(markdown)).toBe(expected);
    expect(render(markdown, false)).toBe(expected);
  });

  // As before: display math alone; text on the line after the closing
  // fence, as inline math there, which import writes after the fence; a
  // fence that ends its line, after spaces; text before a fence on its
  // line, which import doesn't write there; and an equation with no closing
  // fence, whose rule goes on to the end
  it.each([
    ['display math alone', x + '\n', '<katex-display>x</katex-display>\n'],
    ['text on the next line', 'a\n' + x + '\nb.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p>b.</p>\n'],
    ['inline math on the next line', 'a\n' + x + '\n$y$ b.\n', '<p>a</p>\n<katex-display>x</katex-display>\n<p><katex>y</katex> b.</p>\n'],
    ['a fence that ends its line', 'a\n' + x + '  \n', '<p>a</p>\n<katex-display>x</katex-display>\n'],
    ['text before the closing fence on its line', fence + '\nx\n\na ' + fence + ' b.\n', '<katex-display>x</katex-display>\n'],
    ['no closing fence', fence + '\nx\n', '<katex-display>x</katex-display>\n'],
  ])('shows %s as before', (_name, markdown, expected) => {
    expect(render(markdown)).toBe(expected);
    expect(render(markdown, false)).toBe(expected);
  });

  // Each equation's search for its block's paragraphs went back over the
  // tokens before it, and each paragraph it added moved those after it, so
  // a document of many equations with text after each took time in the
  // square of their number
  it('shows the text after many equations in time linear in their number', () => {
    const input = (n: number) => (x + ' b\n').repeat(n);
    expect(render(input(2))).toBe(('<katex-display>x</katex-display>\n<p>b</p>\n').repeat(2));
    const time = (n: number) => {
      const text = input(n);
      return fastestRun(() => render(text));
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);
});

describe('CriticMarkup inside inline equations', () => {
  it('recognizes a math opener preceded by an even run of backslashes', () => {
    const html = renderWithPlugin('\\\\$a{++b++}$');

    expect(html).toContain('\\');
    expect(html).toContain('<span class="manuscript-markdown-math-fallback">a</span>');
    expect(html).toContain('<ins class="manuscript-markdown-addition">');
    expect(html).not.toContain('$a');
  });

  it('keeps currency-like dollars literal when the text contains CriticMarkup', () => {
    const md = new MarkdownIt({ html: true });
    md.inline.ruler.after('escape', 'test_permissive_host_math', (state: any, silent: boolean) => {
      if (state.src.charAt(state.pos) !== '$') return false;
      const close = state.src.indexOf('$', state.pos + 1);
      if (close === -1) return false;
      if (!silent) {
        const token = state.push('math_inline', 'math', 0);
        token.content = state.src.slice(state.pos + 1, close);
      }
      state.pos = close + 1;
      return true;
    });
    md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + escapeHtml(tokens[idx].content) + '</katex>';
    md.use(manuscriptMarkdownPlugin);

    const html = md.render('Price $100 {++to $120++}');

    expect(html).toContain('Price $100 <ins class="manuscript-markdown-addition">to $120</ins>');
    expect(html).not.toContain('<katex>');
  });

  it('keeps the host math renderer and supplies boundary context for operator spacing', () => {
    const md = new MarkdownIt({ html: true });
    md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + escapeHtml(tokens[idx].content) + '</katex>';
    md.use(manuscriptMarkdownPlugin);

    const html = md.render('$u^2{+++v^2++}$');
    expect(html).toContain('<katex>u^2{}</katex>');
    expect(html).toContain('<ins class="manuscript-markdown-addition"><katex>{}+v^2</katex></ins>');
  });

  it('renders a changed equation fragment outside the opaque math token', () => {
    const html = renderWithPlugin('The variance is $u_j^2{+++\\tau_{g_j}^2++}$.');

    expect(html).toContain('<span class="manuscript-markdown-math-fallback">u_j^2</span>');
    expect(html).toContain(
      '<ins class="manuscript-markdown-addition"><span class="manuscript-markdown-math-fallback">+\\tau_{g_j}^2</span></ins>'
    );
    expect(html).not.toContain('{++');
    expect(html).not.toContain('++}');
  });

  it('renders both math sides of a substitution', () => {
    const html = renderWithPlugin('$a{~~+b~>+c~~}$');

    expect(html).toContain('<del class="manuscript-markdown-deletion"><span class="manuscript-markdown-math-fallback">+b</span></del>');
    expect(html).toContain('<ins class="manuscript-markdown-addition"><span class="manuscript-markdown-math-fallback">+c</span></ins>');
    expect(html).not.toContain('{~~');
  });

  it('associates an in-equation comment with the preceding changed fragment', () => {
    const html = renderWithPlugin('$a{++b++}{>>why<<}$');

    expect(html).toContain('class="manuscript-markdown-addition" data-comment="why"');
    expect(html).not.toContain('{>>');
  });

  it('keeps a multiline addition around display math intact when blank lines contain whitespace', () => {
    const input = 'Before {++Here with\n   \n$$\\begin{aligned}x &= 1\\end{aligned}$$\n\t\nwhere $x$ is defined.++}';
    const html = renderWithPlugin(input);

    expect(html).toContain('<ins class="manuscript-markdown-addition">');
    expect(html).toContain('Here with');
    expect(html).toContain('where $x$ is defined.');
    expect(html).not.toContain('{++');
    expect(html).not.toContain('PARA');
  });

  it('handles a multiline addition whose opener ends the preceding paragraph', () => {
    const input = 'Earlier text.{++\nAdded paragraph.\n\n$$x^2$$\n\nAdded conclusion.++}';
    const html = renderWithPlugin(input);

    expect(html).toContain('<p>Earlier text.</p>');
    expect(html).toContain('<ins class="manuscript-markdown-addition">Added paragraph.');
    expect(html).toContain('Added conclusion.</ins>');
    expect(html).not.toContain('{++');
    expect(html).not.toContain('PARA');
  });

  it('does not hoist an incomplete multiline Critic opener', () => {
    const html = renderWithPlugin('Before.{++\nAfter');

    expect(html).toContain('Before.{++\nAfter');
    expect(html).not.toContain('</p>\n<p>');
    expect(html).not.toContain('manuscript-markdown-addition');
  });

  it('keeps an escaped multiline opener literal', () => {
    const html = renderWithPlugin('Literal \\{++\ntext++}');

    expect(html).toContain('Literal {++\ntext++}');
    expect(html).not.toContain('manuscript-markdown-addition');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
  });

  it('keeps a multiline addition inside its list item', () => {
    const html = renderWithPlugin('- Earlier.{++\n  Added.++}');

    expect(html).toContain('<li>Earlier.<ins class="manuscript-markdown-addition">');
    expect(html.indexOf('Added.')).toBeLessThan(html.indexOf('</li>'));
  });

  it('keeps a multiline addition inside a nested list item', () => {
    const html = renderWithPlugin('- outer\n    - Earlier.{++\n      Added.++}');

    expect(html.match(/<ul>/g)).toHaveLength(2);
    expect(html).toContain('Earlier.<ins class="manuscript-markdown-addition">');
    expect(html.indexOf('Added.')).toBeLessThan(html.lastIndexOf('</li>'));
  });

  it('removes quote prefixes after nested-list indentation', () => {
    const input = '- outer\n    - inner\n      > {++before\n      >\n      > after++}';
    const html = renderWithPlugin(input);

    expect(html.match(/<ul>/g)).toHaveLength(2);
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<ins class="manuscript-markdown-addition">before');
    expect(html).toContain('after</ins>');
    expect(html).not.toContain('&gt;');
  });

  it('keeps a multiline addition on a list continuation line inside the list', () => {
    const html = renderWithPlugin('- Intro\n  Earlier.{++\n  Added.++}');

    expect(html).toContain('Earlier.<ins class="manuscript-markdown-addition">');
    expect(html.indexOf('Added.')).toBeLessThan(html.indexOf('</li>'));
  });

  it('keeps a hoisted multiline addition inside its blockquote', () => {
    const html = renderWithPlugin('> Earlier.{++\n> Added.++}');

    expect(html).toContain('<blockquote>\n<p>Earlier.</p>');
    expect(html).toContain('<p><ins class="manuscript-markdown-addition">Added.</ins></p>');
    expect(html).toContain('</p>\n</blockquote>');
    expect(html).not.toContain('&gt; Added.');
  });

  it('removes repeated blockquote prefixes from protected Critic content', () => {
    const html = renderWithPlugin('> {++before\n>\n> after++}');

    expect(html).toContain('<blockquote>');
    expect(html).toContain('<ins class="manuscript-markdown-addition">before');
    expect(html).toContain('after</ins>');
    expect(html).not.toContain('&gt;');
  });

  it('restores source newlines inside a revised inline-math fragment', () => {
    const html = renderWithPlugin('$a{++b\nc++}$');

    expect(html).toContain('<ins class="manuscript-markdown-addition"><span class="manuscript-markdown-math-fallback">b\nc</span></ins>');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
  });

  it('does not hoist a Critic opener out of multiline inline math', () => {
    const html = renderWithPlugin('$a+{++\n+b++}$');

    expect(html).toContain('<span class="manuscript-markdown-math-fallback">a+</span>');
    expect(html).toContain('<ins class="manuscript-markdown-addition"><span class="manuscript-markdown-math-fallback">\n+b</span></ins>');
    expect(html).not.toContain('{++');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
  });

  it('keeps Critic-shaped multiline text inside raw HTML blocks literal', () => {
    const input = '<pre>\n{++a\nb++}\n</pre>';
    const html = renderWithPlugin(input);

    expect(html).toContain(input);
    expect(html).not.toContain('manuscript-markdown-addition');
    expect(html).not.toContain(PARA_PLACEHOLDER);
    expect(html).not.toContain(LINE_PLACEHOLDER);
  });

  it('keeps malformed multiline substitutions in their original paragraph', () => {
    const html = renderWithPlugin('Before{~~\nliteral~~}');

    expect(html).toContain('<p>Before{~~\nliteral~~}</p>');
    expect(html.match(/<p>/g)).toHaveLength(1);
    expect(html).not.toContain('manuscript-markdown-substitution');
    expect(html).not.toContain(PARA_PLACEHOLDER);
    expect(html).not.toContain(LINE_PLACEHOLDER);
  });

  it('restores protected aligned-math newlines before the host math renderer runs', () => {
    const md = new MarkdownIt({ html: true });
    md.inline.ruler.after('escape', 'test_opaque_display_math', (state: any, silent: boolean) => {
      if (state.src.slice(state.pos, state.pos + 2) !== '$$') return false;
      const closePos = state.src.indexOf('$$', state.pos + 2);
      if (closePos === -1) return false;
      if (!silent) {
        const token = state.push('test_opaque_display_math', 'math', 0);
        token.content = state.src.slice(state.pos + 2, closePos);
      }
      state.pos = closePos + 2;
      return true;
    });
    md.renderer.rules.test_opaque_display_math = (tokens, idx) =>
      '<opaque-math>' + escapeHtml(tokens[idx].content) + '</opaque-math>';
    md.use(manuscriptMarkdownPlugin);

    const input = 'Earlier text.{++\nAdded paragraph.\n\n$$\n\\begin{aligned}\nx &= 1 \\\\\ny &= 2\n\\end{aligned}\n$$\n\nAdded conclusion.++}';
    const html = md.render(input);
    expect(html).toContain('<opaque-math>\n\\begin{aligned}\nx &amp;= 1 \\\\\ny &amp;= 2\n\\end{aligned}\n</opaque-math>');
    expect(html).not.toContain('PARA');
    expect(html).not.toContain('LINE');
    expect(html).not.toContain('{++');
  });
});

describe('Citations in the preview', () => {
  it.each([
    ['a tag in a key', 'P [@a<b>c] Q.', '<p>P [@a&lt;b&gt;c] Q.</p>'],
    ['a line break\'s tag in a key', 'P [@a<br>] Q.', '<p>P [@a&lt;br&gt;] Q.</p>'],
    ['a tag in a locator', 'P [@a, <i>passim</i>] Q.', '<p>P [@a, &lt;i&gt;passim&lt;/i&gt;] Q.</p>'],
    ['emphasis in a prefix after the first', 'P [@a; *see* @b] Q.', '<p>P [@a; *see* @b] Q.</p>'],
    ['a comment in a key', 'P [@a {>>c<<}] Q.', '<p>P [@a {&gt;&gt;c&lt;&lt;}] Q.</p>'],
    ['a URL in a prefix', 'P [see https://e.com @a] Q.', '<p>P [see https://e.com @a] Q.</p>'],
  ])('shows %s as text, as export reads it', (_name, md, html) => {
    // A tag showed as HTML, and emphasis as formatting, though export reads
    // a citation's keys and locators as they are, and its prefixes as text
    expect(withoutCitationMarkup(renderWithPlugin(md, 'github'))).toContain(html);
  });

  it.each([
    ['a prefix\'s escapes decoded', 'P [see \\*x\\* @a] Q.', '<p>P [see *x* @a] Q.</p>'],
    ['the Markdown around it', '[x](u) [@a] *y* [b]', '<p><a href="u">x</a> [@a] <em>y</em> [b]</p>'],
    ['one in an insertion', '{++see [@a<b>c]++}', '<ins class="manuscript-markdown-addition">see [@a&lt;b&gt;c]</ins>'],
    // Whose line break CriticMarkup protected, which the key after it
    // didn't start after, so the prefix kept its escapes; with no .bib
    // file, as export writes a missing key's item, the prefix's line break
    // a space
    ['a prefix before a key on the next line, in an insertion', '{++[@a; see \\*also\\*\n@b]++}', '[@a; see *also* @b]'],
    ['one in an image\'s alt text', '![see [@a<b>]](x.png)', 'alt="see [@a&lt;b&gt;]"'],
    ['one in the alt text of an image in an image\'s', '![![see [@a]](inner.png)](outer.png)', 'alt="see [@a]"'],
    ['a link around it', '[see [@a<b>]](x)', '<a href="x">see [@a&lt;b&gt;]</a>'],
    ['a reference link around it', '[see [@a]][r]\n\n[r]: x', '<a href="x">see [@a]</a>'],
    // Whose source, a placeholder, has no @, which showed none as <>
    ['a grid table around it, the only one', '+---------------+\n| [@smith2020]  |\n+---------------+\n', '<td>[@smith2020]</td>'],
  ])('shows a citation with %s', (_name, md, html) => {
    expect(withoutCitationMarkup(renderWithPlugin(md, 'github'))).toContain(html);
  });

  it('leaves a citation in a heading\'s text tokens, which the host makes its ID of', () => {
    const tokens = blockMapMarkdownIt.parse('# Results [@smith2020]', {});
    const inline = tokens[tokens.findIndex(token => token.type === 'heading_open') + 1];
    expect(inline.children!.filter(token => token.type === 'text').map(token => token.content).join('')).toBe('Results [@smith2020]');
  });

  it.each([
    ['## {++Cites [@a;\n@b]\nTail++}', [[0, 2], [2, 3]]],
    ['## {++Cites [@a;\n@b]\nTail [@c;\n@d]\nEnd++}', [[0, 2], [2, 5]]],
  ])('keeps the source lines after a citation across lines in CriticMarkup, in %j', (input, maps) => {
    // The line break its text took was the next break's, which mapped the
    // paragraph after it to a line before its own
    expect(parseBlockMaps(input)).toEqual(maps as Array<[number, number]>);
  });

  it('reads a long run of [ with no ] in linear time', () => {
    // Each [ searched to the end for its ]. Give the openers a long
    // common suffix so rescanning it dominates the cost of rendering.
    const time = (n: number) => {
      const input = '[@a '.repeat(n) + 'x'.repeat(24 * n);
      let html = '';
      const ms = fastestRun(() => { html = renderWithPlugin(input, 'github'); });
      expect(withoutCitationMarkup(html)).toContain(input);
      return ms;
    };
    expect(growthOverSixteenfold(time, 2048)).toBeLessThan(GROWTH_LIMIT);
  }, 20000);

  it('writes ranges that all cross in HTML linear in their number', () => {
    // Each span another's end crossed closed and opened again: 1,000
    // ranges wrote 36 MB. At most 64 are open at once, as import reads them
    const ranges = (n: number) => {
      const ids = Array.from({ length: n }, (_, i) => 'a' + i);
      return ids.map(id => '{#' + id + '}').join('') + 'x' + ids.map(id => '{/' + id + '}').join('') + ids.map(id => '{#' + id + '>>c<<}').join('');
    };
    const spans = (html: string) => html.match(/class="manuscript-markdown-comment-range"/g)?.length;
    // 64 crossing ranges: each end reopens the spans opened after it
    expect(spans(renderWithPlugin(ranges(64)))).toBe(64 * 65 / 2);
    const many = renderWithPlugin(ranges(1000));
    expect(many.length).toBeLessThan(1_000_000);
    expect(spans(many)).toBe(64 * 65 / 2);
    // Each range past them keeps its comment's indicator
    expect(many.match(/class="manuscript-markdown-comment-indicator"/g)?.length).toBe(1000 - 64);
  });

  it('reads comments nested thousands deep in bounded memory', () => {
    // Each level parsed its body again, which took gigabytes at 3,000
    const start = performance.now();
    const html = renderWithPlugin('{>>'.repeat(5000) + 'x' + '<<}'.repeat(5000));
    expect(html).toContain('x');
    expect(performance.now() - start).toBeLessThan(3000);
    // Shallow nesting is read as before
    expect(renderWithPlugin('{>>a {>>b {>>c<<}<<}<<}')).toContain('data-comment="a\nb {&gt;&gt;c&lt;&lt;}"');
  });

  describe('with an equation or code from a prefix past its ]', () => {
    // As VS Code's math extension reads $...$, before the rules that read
    // a citation
    const render = (markdown: string) => {
      const md = new MarkdownIt({ html: true });
      md.inline.ruler.after('escape', 'test_host_math', (state: any, silent: boolean) => {
        if (state.src.charAt(state.pos) !== '$') return false;
        const close = state.src.indexOf('$', state.pos + 1);
        if (close === -1) return false;
        if (!silent) {
          const token = state.push('math_inline', 'math', 0);
          token.content = state.src.slice(state.pos + 1, close);
        }
        state.pos = close + 1;
        return true;
      });
      md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + escapeHtml(tokens[idx].content) + '</katex>';
      md.use(manuscriptMarkdownPlugin);
      return withoutCitationMarkup(md.render(markdown));
    };

    it.each([
      ['an equation', 'P [$a @x]$](u) Q.', '<p>P <a href="u"><katex>a @x]</katex></a> Q.</p>'],
      ['an equation between text', 'P [see $a @x]$ b](u) Q.', '<p>P <a href="u">see <katex>a @x]</katex> b</a> Q.</p>'],
      ['code', 'P [`a @x]`](u) Q.', '<p>P <a href="u"><code>a @x]</code></a> Q.</p>'],
    ])('shows a link whose text holds %s, as export reads it', (_name, md, html) => {
      // It showed the citation's text, which took the token's start
      expect(render(md)).toContain(html);
    });

    it.each([
      ['before no link', 'P [$a @x]$ Q.', '<p>P [$a @x]$ Q.</p>'],
      ['from a locator', 'P [see @x, $a]$](u) Q.', '<p>P [see @x, $a]$](u) Q.</p>'],
      ['escaped', 'P [\\$a @x]$](u) Q.', '<p>P [$a @x]$](u) Q.</p>'],
    ])('shows a citation with an equation %s as text, as main does', (_name, md, html) => {
      expect(render(md)).toContain(html);
    });

    it.each([
      ['CriticMarkup', 'P [see {++a @x]++}](u) Q.', '<p>P [see {++a @x]++}](u) Q.</p>'],
      ['a tag', 'P [see <span title=" @x]">a](u) Q.', '<p>P [see &lt;span title=&quot; @x]&quot;&gt;a](u) Q.</p>'],
      ['an equation, then another in the link\'s text', 'P [see $a @x]$ $b$](u) Q.', '<p>P [see $a @x]'],
    ])('shows a citation whose prefix starts %s past its ] as text, as main does', (_name, md, html) => {
      expect(render(md)).toContain(html);
    });

    it.each([
      // Each scan ran markdown-it's rule for <? on the rest of the text
      ['a <? left open', (n: number) => '[see <?a @x] '.repeat(n)],
      ['a $ left open', (n: number) => '[see $a @x] '.repeat(n)],
      ['a ` left open', (n: number) => '[see `a @x] '.repeat(n)],
      ['a {++ left open', (n: number) => '[see {++a @x] '.repeat(n)],
    ])('renders citations whose prefix has %s in time linear in their number', (_name, input) => {
      expect(render(input(2))).toContain('[see ');
      const time = (n: number) => {
        const text = input(n);
        return fastestRun(() => render(text));
      };
      expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
    }, 60000);

    it.each([
      ['a citation whose prefix starts an equation past its ]', 'P [see $a @x]$ and `code` with `open', '<p>P [see $a @x]$ and <code>code</code> with `open</p>'],
      ['a link whose text holds such an equation', 'P [see $a @x]$](u) and `code` with `open', '<p>P <a href="u">see <katex>a @x]</katex></a> and <code>code</code> with `open</p>'],
      ['no citation', 'P and `code` with `open', '<p>P and <code>code</code> with `open</p>'],
    ])('keeps the code span after %s, before a ` left open', (_name, md, html) => {
      // The scan for a link's text past the equation read the ` left open,
      // which marked the code span before it as having no closer
      expect(render(md)).toContain(html);
    });
  });
});

describe('CriticMarkup without its closers in the preview', () => {
  // Each opener searched the rest of the text for its closer, a comment's
  // for its matching <<}, and a substitution's for its ~>, again where none
  // was, so a text of many took time in the square of their number
  const render = (text: string) => {
    const md = new MarkdownIt({ html: true });
    md.use(manuscriptMarkdownPlugin);
    return md.render(text);
  };
  it.each([
    // Which the block rule reads where they start a line
    ['paragraphs that start with them', (n: number) => '{++ a\n\n'.repeat(n) + '{>> b\n\n'.repeat(n), 2],
    ['spans in a paragraph', (n: number) => 'x {++ a {>> b {~~ c {#a>> d '.repeat(n) + '~~}\n', 0],
    // Each == read the rest of the text for its closing ==, past the {== after it
    ['format highlights before a {== that never closes', (n: number) => '==a {== '.repeat(n), 0],
  ])('renders %s in time linear in their number', (_name, input, paragraphs) => {
    expect(render(input(2)).split('<p>').length - 1).toBe(paragraphs * 2 || 1);
    const time = (n: number) => {
      const text = input(n);
      return fastestRun(() => render(text));
    };
    expect(growthOverSixteenfold(time, 2500)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);

  it('renders ==} repeated, highlights\' closers without their {==, in time linear in their number', () => {
    // Each == is a format highlight's opener, whose search for its closing
    // == read on past each ==} after it to the text's end. The emphasis
    // makes the time of the text's other rules some 20 ms, which the
    // searches took 13 times as long at 4 times the size
    const input = (n: number) => ('==} ' + '*a* '.repeat(18)).repeat(n);
    expect(render(input(2))).not.toContain('<mark');
    const time = (n: number) => {
      const text = input(n);
      return fastestRun(() => render(text));
    };
    expect(growthOverSixteenfold(time, 375)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);
});

// Import writes a number and a space of another kind at the start of an
// inline equation as 2{} and the space, which the currency rule reads as an
// equation, where 2 and the space read as currency
describe('a number and a no-break space at the start of an inline equation', () => {
  function render(markdown: string): string {
    const md = new MarkdownIt({ html: true });
    md.inline.ruler.after('escape', 'test_host_math', (state: any, silent: boolean) => {
      if (state.src.charAt(state.pos) !== '$') return false;
      const close = state.src.indexOf('$', state.pos + 1);
      if (close === -1) return false;
      if (!silent) {
        const token = state.push('math_inline', 'math', 0);
        token.content = state.src.slice(state.pos + 1, close);
      }
      state.pos = close + 1;
      return true;
    });
    md.renderer.rules.math_inline = (tokens, idx) => '<katex>' + tokens[idx].content + '</katex>';
    md.use(manuscriptMarkdownPlugin);
    return md.render(markdown);
  }

  it('gives KaTeX 2{} and the space as an equation', () => {
    expect(render('A $2{}\u00a0x$ B.')).toContain('<katex>2{}\u00a0x</katex>');
  });

  // As on main
  it('leaves $2 and the space as text', () => {
    expect(render('A $2\u00a0x$ B.')).not.toContain('<katex>');
  });
});

describe('frontmatter for VS Code\'s preview table', () => {
  it('looks ahead past comments without copying the rest of the frontmatter for each title', () => {
    const yaml = 'title: a\n'.repeat(120000) + '# comment\n\nfont: X';
    const start = performance.now();
    const result = frontmatterYamlForPreview(yaml);
    expect(result.startsWith('title:\n  - "a"')).toBe(true);
    expect(result.endsWith('# comment\n\nfont: X')).toBe(true);
    expect(performance.now() - start).toBeLessThan(2500);
  }, 30000);

  it('skips anchor lookups in frontmatter without a possible alias', () => {
    const yaml = 'text: a&b\n'.repeat(100000);
    const start = performance.now();
    expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    expect(performance.now() - start).toBeLessThan(1000);
  }, 30000);

  it('writes a title of several lines as one key holding a list', () => {
    expect(frontmatterYamlForPreview('title: A {--b--}\ntitle: {++C++}\nfont: X'))
      .toBe('title:\n  - "A {--b--}"\n  - "{++C++}"\nfont: X');
  });

  it('quotes a title line that starts with a brace, which YAML reads as a mapping', () => {
    expect(frontmatterYamlForPreview('csl: apa\ntitle: {++New++} title')).toBe('csl: apa\ntitle: "{++New++} title"');
    expect(frontmatterYamlForPreview('title:\n  - One\n  - {++Two++}\n\nfont: X'))
      .toBe('title:\n  - "One"\n  - "{++Two++}"\n\nfont: X');
  });

  it('takes a block list\'s items after a comment between them, as export reads them', () => {
    expect(frontmatterYamlForPreview('title:\n  - One\n# c\n  - {++Two++}\ntitle: Three\nfont: X'))
      .toBe('title:\n  - "One"\n  - "{++Two++}"\n  - "Three"\nfont: X');
    expect(frontmatterYamlForPreview('title:\n  - One\n# c\n  - {++Two++}'))
      .toBe('title:\n  - "One"\n  - "{++Two++}"');
  });

  it('leaves a title YAML reads of its own, a block scalar, an anchor, an alias or a tag, as it is', () => {
    for (const yaml of ['title: |\n  A {x}\n\n  B\nauthor: Me', 'title: &t "A {x}"\nauthor: *t', 'title:\n  - &t A {x}\nauthor: *t',
      'title: !!str {x}', 'title: >\n  A {x}\ntitle: B']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('leaves a title YAML reads over more lines, or an inline array with an anchor, as it is', () => {
    for (const yaml of ['title: "A {x}\n\n  B"\nauthor: Me', 'title: [\n  "A {++new++} title",\n  "Subtitle"\n]\nfont: X',
      'title: ["A {x}", &t Other]\nauthor: *t', 'title:\n  - A {x}\n    more\nfont: X', 'title: {short: &t Study}\nauthor: *t',
      'title: {short: "Study"\n}\nauthor: Me', 'title:\n  - {a: "b"\n}\nfont: X', 'title: ["{++Estimates++} on (0, 1]"\n]\nauthor: Me',
      'title: ["a]",\nb: c]\nfont: X']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('reads no title indented under another key, as export reads none', () => {
    expect(frontmatterYamlForPreview('author:\n  name: Jane Smith\n  title: Research fellow\ntitle: A\ntitle: {++New++} study'))
      .toBe('author:\n  name: Jane Smith\n  title: Research fellow\ntitle:\n  - "A"\n  - "{++New++} study"');
  });

  it('leaves YAML with an alias, or an anchor an alias refers to, as it is', () => {
    for (const yaml of ['title: {++A++}{--B--}\nauthor: *t', 'title: A\ntitle: B\nx: &t v\ny: *t', 'title: [A, {x}]\nauthor: [*t]']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('leaves frontmatter export reads no title from, as with a blank line first, as it is', () => {
    for (const yaml of ['\ntitle: A\ntitle: {++B++}', '\ntitle: Plain {--old--} title\nauthor: Jane Smith']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('quotes a title with a brace inside it, which reads the same quoted', () => {
    expect(frontmatterYamlForPreview('title: Plain {--old--} title\nfont: X')).toBe('title: "Plain {--old--} title"\nfont: X');
  });

  it('quotes a title with a colon and a space in it, which YAML reads as a mapping', () => {
    expect(frontmatterYamlForPreview('title: Purpose: methods and figures\nauthor: Jane Smith'))
      .toBe('title: "Purpose: methods and figures"\nauthor: Jane Smith');
    expect(frontmatterYamlForPreview('title: Purpose:\nauthor: Jane Smith')).toBe('title: "Purpose:"\nauthor: Jane Smith');
  });

  it('leaves a title with a colon only in its comment as it is, as YAML reads it', () => {
    for (const yaml of ['title: Fieldwork # draft: private\nauthor: Jane', 'title: # editor: remember\nauthor: Jane',
      'title: Fieldwork # draft:\nauthor: Jane', 'title: "Purpose: methods" # c: d\nauthor: Jane']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('quotes a title with a colon in it without the comment after it, which YAML reads without', () => {
    expect(frontmatterYamlForPreview('title: Example: notes # draft\nauthor: Jane')).toBe('title: "Example: notes"\nauthor: Jane');
    expect(frontmatterYamlForPreview('title: Example: notes # draft: x\nauthor: Jane')).toBe('title: "Example: notes"\nauthor: Jane');
    // A # with no space before it is the title's
    expect(frontmatterYamlForPreview('title: a: b#c\nauthor: Jane')).toBe('title: "a: b#c"\nauthor: Jane');
  });

  it('reads no brace or bracket in a title\'s comment, which YAML reads none in', () => {
    expect(frontmatterYamlForPreview('title: Example: notes # draft {private}\nauthor: Jane')).toBe('title: "Example: notes"\nauthor: Jane');
    expect(frontmatterYamlForPreview('title: Example: notes # draft [x\nauthor: Jane')).toBe('title: "Example: notes"\nauthor: Jane');
    // Where the colon needs no quoting, a brace in the comment quotes it
    // with the title, as export writes it, as before the colon was quoted
    expect(frontmatterYamlForPreview('title: Fieldwork # {x}\nauthor: Jane')).toBe('title: "Fieldwork # {x}"\nauthor: Jane');
    // A brace in the value quotes it with its comment, as export reads it
    expect(frontmatterYamlForPreview('title: Plain {--old--} title # c\nfont: X')).toBe('title: "Plain {--old--} title # c"\nfont: X');
    expect(frontmatterYamlForPreview('title: A {x}: b # c\nfont: X')).toBe('title: "A {x}: b # c"\nfont: X');
  });

  it('quotes no colon in the value of a key that only starts with title:, which YAML reads as another key', () => {
    for (const yaml of ['title:chapter: Methods\nauthor: Jane', 'title:A: b\nauthor: Jane']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
    expect(frontmatterYamlForPreview('title:\tA: b\nauthor: Jane')).toBe('title: "A: b"\nauthor: Jane');
  });

  it('leaves a title with a colon YAML reads as part of it as it is', () => {
    for (const yaml of ['title: At 07:53\nfont: X', 'title: https://example.org/a\nfont: X', 'title: "A: b"\nfont: X',
      'title: "A: \\"B\\""\nfont: X', 'title: ["A: B", "C"]\nfont: X',
      'title:\n  - One\n  - Two: three\nfont: X']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('quotes an inline array\'s titles that hold a brace', () => {
    expect(frontmatterYamlForPreview('title: [{++New++} title, Other]')).toBe('title:\n  - "{++New++} title"\n  - "Other"');
  });

  it('keeps the title where it was first, and the other keys as they are', () => {
    expect(frontmatterYamlForPreview('title: "A: b"\nfont: X\ntitle: C\ncsl: apa'))
      .toBe('title:\n  - "A: b"\n  - "C"\nfont: X\ncsl: apa');
  });

  it('leaves frontmatter YAML reads as export does as it is', () => {
    for (const yaml of ['title: Plain title\nfont: X', 'title:\n  - One\n  - Two', 'title: [A, B]', 'title-font-style: bold', 'font: X']) {
      expect(frontmatterYamlForPreview(yaml)).toBe(yaml);
    }
  });

  it('rewrites the front_matter token VS Code\'s rule makes after the plugin', () => {
    const md = new MarkdownIt();
    md.use(manuscriptMarkdownPlugin);
    // As VS Code's markdown-language-features adds its rule after extension plugins
    md.block.ruler.before('fence', 'front_matter', (state, start, _end, silent) => {
      if (start !== 0 || state.src.slice(state.bMarks[0], state.eMarks[0]) !== '---') return false;
      const close = state.src.indexOf('\n---', state.eMarks[0]);
      if (close < 0) return false;
      if (silent) return true;
      const token = state.push('front_matter', '', 0);
      token.block = true;
      token.meta = { content: state.src.slice(state.eMarks[0] + 1, close) };
      state.line = state.src.slice(0, close + 4).split('\n').length;
      return true;
    });
    md.renderer.rules.front_matter = (tokens, idx) => '<pre>' + tokens[idx].meta.content + '</pre>';
    expect(md.render('---\ntitle: A\ntitle: B\n---\n\nBody.')).toContain('<pre>title:\n  - "A"\n  - "B"</pre>');
  });
});

describe('No Markup preview', () => {
  function renderNoMarkup(input: string): string {
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = 'none';
    return md.render(input);
  }

  it('shows each change accepted', () => {
    const html = renderNoMarkup('Hello {++big ++}world{--old--}. A {~~cat~>dog~~} ran.');
    expect(html).toContain('<p>Hello big world. A dog ran.</p>');
    expect(html).not.toContain('<ins');
    expect(html).not.toContain('<del');
  });

  it('drops a change in deleted text, and deleted text in an addition', () => {
    expect(renderNoMarkup('Before {--outer {++new++}--} after')).toContain('<p>Before  after</p>');
    expect(renderNoMarkup('Before {++outer {--old--}++} after')).toContain('<p>Before outer  after</p>');
  });

  it('keeps nested formatting in added text', () => {
    expect(renderNoMarkup('a {++**b**++} c')).toContain('<p>a <strong>b</strong> c</p>');
  });

  it('drops a paragraph, heading or list item that held only deleted text', () => {
    const html = renderNoMarkup('One\n\n{--Gone--}\n\n{--# Old heading--}\n\n- a\n- {--b--}\n\n{--x\n\ny--}\n\nTwo');
    expect(html).toContain('<p>One</p>\n<ul>\n<li>a</li>\n</ul>\n<p>Two</p>');
    expect(html).not.toContain('<h1');
  });

  it('drops a list that held only deleted items', () => {
    expect(renderNoMarkup('- {--only--}\n\nText')).not.toContain('<ul');
  });

  it('keeps an added heading a heading', () => {
    expect(renderNoMarkup('{++# New++}\n\nText')).toContain('<h1>New</h1>');
  });

  it('keeps a table cell whose text was deleted', () => {
    const html = renderNoMarkup('| a | b |\n|---|---|\n| {--x--} | {++y++} |');
    expect(html).toContain('<td></td>\n<td>y</td>');
  });

  it('drops a table row whose text was all deleted, as export tracks its deletion', () => {
    expect(renderNoMarkup('| Head |\n|---|\n| {--x--} |\n| keep |'))
      .toContain('<tbody>\n<tr>\n<td>keep</td>\n</tr>\n</tbody>');
    expect(renderNoMarkup('| a | b |\n|---|---|\n| {--x--} |  |\n| k | l |')).not.toContain('<td></td>');
  });

  it('drops a deleted header row, and a table with no rows left', () => {
    const html = renderNoMarkup('| {--Head--} |\n|---|\n| keep |');
    expect(html).not.toContain('<thead');
    expect(html).toContain('<table>\n<tbody>\n<tr>\n<td>keep</td>');
    const gone = renderNoMarkup('One\n\n| {--a--} |\n|---|\n| {--x--} |\n\nTwo');
    expect(gone).not.toContain('<table');
    expect(gone).toContain('<p>One</p>\n<p>Two</p>\n');
  });

  it('drops a table row whose other cells hold only a line break or a space, as export tracks its deletion', () => {
    for (const blank of ['<br>', '<br/>', '<BR />', '&nbsp;', '&#9;', '&emsp;']) {
      expect(renderNoMarkup('| H | I |\n|---|---|\n| {--x--} | ' + blank + ' |\n| k | l |'))
        .toContain('<tbody>\n<tr>\n<td>k</td>\n<td>l</td>\n</tr>\n</tbody>');
    }
  });

  it('keeps a row of line breaks with no change in it, and a cell export writes as text', () => {
    expect(renderNoMarkup('| H | I |\n|---|---|\n| <br> | &nbsp; |\n| k | l |')).toContain('<td><br></td>');
    expect(renderNoMarkup('| H | I |\n|---|---|\n| {--x--} | <wbr> |\n| k | l |')).toContain('<td><wbr></td>');
    expect(renderNoMarkup('| H | I |\n|---|---|\n| {--x--} | \\* |\n| k | l |')).toContain('<td>*</td>');
    // A deletion of a break alone tracks no row in export, which shows nothing
    expect(renderNoMarkup('| H |\n|---|\n| {--<br>--} |\n| k |')).toContain('<td></td>');
    expect(renderNoMarkup('| H |\n|---|\n| {--&nbsp;--} |\n| k |')).toContain('<td></td>');
  });

  it('drops many rows in one pass over the tokens', () => {
    // Each row's removal from the tokens one at a time moved every token
    // after it, as many times as there are rows
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = 'none';
    const table = '| H |\n|---|\n' + Array(256).fill('| {--x--} |').join('\n') + '\n| keep |';
    const splice = Array.prototype.splice;
    let moved = 0;
    let tokens: Token[] = [];
    try {
      Array.prototype.splice = function (this: unknown[], start: number, deleteCount?: number, ...items: unknown[]) {
        const at = this[start] as Token | undefined;
        if (at?.type === 'tr_open' || at?.type === 'tbody_open') moved += this.length - start - (deleteCount ?? 0);
        return splice.call(this, start, deleteCount ?? this.length - start, ...items);
      } as typeof splice;
      tokens = md.parse(table, {});
    } finally {
      Array.prototype.splice = splice;
    }
    expect(tokens.filter(token => token.type === 'tr_open')).toHaveLength(2);
    expect(moved).toBeLessThanOrEqual(tokens.length);
  });

  it('keeps a table row with a cell that shows text or a comment', () => {
    expect(renderNoMarkup('| a | b |\n|---|---|\n| {--x--} | y |')).toContain('<td></td>\n<td>y</td>');
    expect(renderNoMarkup('| a |\n|---|\n| {--x--}{>>c<<} |')).toContain('data-comment="c"');
    // A comment on the line break or space the cell is left with
    expect(renderNoMarkup('| a |\n|---|\n| {=={--x--}<br>==}{>>c<<} |')).toContain('data-comment="c"><br></mark></td>');
    expect(renderNoMarkup('| a |\n|---|\n| {#n}{--x--}&nbsp;{/n}{#n>>c<<} |')).toContain('data-comment="c"');
    expect(renderNoMarkup('| a |\n|---|\n|  |\n| k |')).toContain('<td></td>');
  });

  it('keeps comments on changes', () => {
    const html = renderNoMarkup('A {~~cat~>dog~~}{>>why<<} and {--gone--}{>>note<<} and {++new++}{>>added<<}.');
    expect(html).toContain('<span class="manuscript-markdown-comment-range" data-comment="why">dog</span>');
    expect(html).toContain('<span class="manuscript-markdown-comment-indicator" data-comment="note"></span>');
    expect(html).toContain('<span class="manuscript-markdown-comment-range" data-comment="added">new</span>');
  });

  it('keeps a paragraph whose deletion had a comment', () => {
    expect(renderNoMarkup('{--gone--}{>>note<<}')).toContain('<p><span class="manuscript-markdown-comment-indicator" data-comment="note"></span></p>');
  });

  it('keeps a comment range that ends in a deletion', () => {
    expect(renderNoMarkup('x {#1}a {--b{/1} c--} d{#1>>cmt<<}'))
      .toContain('<p>x <span class="manuscript-markdown-comment-range" data-comment="cmt">a </span> d</p>');
  });

  it('shows a comment on deleted text as an indicator', () => {
    expect(renderNoMarkup('Before {--{#1}gone{/1}--} after{#1>>note<<}'))
      .toContain('<p>Before <span class="manuscript-markdown-comment-indicator" data-comment="note"></span> after</p>');
    expect(renderNoMarkup('a {--x {==y==}{>>hl<<} z--} b'))
      .toContain('<p>a <span class="manuscript-markdown-comment-indicator" data-comment="hl"></span> b</p>');
  });

  it('shows a comment on a highlight of deleted text as an indicator', () => {
    expect(renderNoMarkup('{=={--gone--}==}{>>note<<}'))
      .toContain('<p><span class="manuscript-markdown-comment-indicator" data-comment="note"></span><mark class="manuscript-markdown-highlight"></mark></p>');
  });

  it('drops a block of deleted text in raw HTML formatting', () => {
    const html = renderNoMarkup('<em>{--gone--}</em>\n\n# <b>{--old--}</b>\n\n- <i>{--x--}</i>\n\nKept <br> here');
    expect(html).not.toContain('<em>');
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('<ul');
    expect(html).toContain('<p>Kept <br> here</p>');
  });

  it('keeps raw HTML that shows content of its own beside deleted text', () => {
    expect(renderNoMarkup('{--old--}<video controls src="movie.mp4"></video>'))
      .toContain('<p><video controls src="movie.mp4"></video></p>');
  });

  it('reads an HTML comment as showing nothing', () => {
    expect(renderNoMarkup('{#1}<!-- why -->{--gone--}{/1}{#1>>note<<}'))
      .toContain('<span class="manuscript-markdown-comment-indicator" data-comment="note"></span>');
    expect(renderNoMarkup('- {--gone--}<!-- why -->\n\nText')).not.toContain('<ul');
  });

  it('shows a comment on a substitution with no new text as an indicator', () => {
    expect(renderNoMarkup('{~~gone~>~~}{>>note<<}'))
      .toContain('<p><span class="manuscript-markdown-comment-indicator" data-comment="note"></span></p>');
  });

  it('shows a comment on a deletion a range splits once', () => {
    const html = renderNoMarkup('x {#1}a {--b{/1} c--}{>>d<<} z{#1>>r<<}');
    expect(html.split('data-comment="d"').length - 1).toBe(1);
    expect(html).toContain('<p>x <span class="manuscript-markdown-comment-range" data-comment="r">a <span class="manuscript-markdown-comment-indicator" data-comment="d"></span></span> z</p>');
  });

  it('shows a comment on a deletion over paragraphs once', () => {
    const html = renderNoMarkup('{--one\n\ntwo--}{>>d<<}\n\nkept');
    expect(html.split('data-comment="d"').length - 1).toBe(1);
  });

  it('gives a caption whose text was all deleted no delimiter', () => {
    expect(renderNoMarkup('![{--old--}](a.png){#fig-a}')).toContain('<figcaption>Figure 1</figcaption>');
    expect(renderNoMarkup('![x {--old--}](a.png){#fig-a}')).toContain('<figcaption>Figure 1: x </figcaption>');
    expect(renderNoMarkup('| a |\n|---|\n| b |\n\n: {--old--} {#tbl-x}')).toContain('class="manuscript-markdown-table-caption">Table 1</p>');
  });

  it('accepts changes in an image alt text', () => {
    expect(renderNoMarkup('![{~~old~>new~~}](missing.png)')).toContain('alt="new"');
  });

  it('leaves standalone comments and highlights as they are', () => {
    const text = 'See {==this==}{>>hm<<} and ==that== here{>>note<<}.';
    const marked = renderWithPlugin(text);
    expect(renderNoMarkup(text)).toBe(marked);
  });

  it('shows all markup by default', () => {
    expect(renderWithPlugin('a {--b--}')).toContain('<del class="manuscript-markdown-deletion">b</del>');
  });
});

describe('Original preview', () => {
  function renderOriginal(input: string): string {
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = 'original';
    return md.render(input);
  }

  it('shows each change rejected', () => {
    const html = renderOriginal('Hello {++big ++}world{--old--}. A {~~cat~>dog~~} ran.');
    expect(html).toContain('<p>Hello worldold. A cat ran.</p>');
    expect(html).not.toContain('<ins');
    expect(html).not.toContain('<del');
  });

  it('keeps nested formatting in deleted text', () => {
    expect(renderOriginal('a {--**b**--} c')).toContain('<p>a <strong>b</strong> c</p>');
  });

  it('drops a paragraph, heading or list item that held only added text', () => {
    const html = renderOriginal('One\n\n{++New++}\n\n{++# New heading++}\n\n- a\n- {++b++}\n\nTwo');
    expect(html).toContain('<p>One</p>\n<ul>\n<li>a</li>\n</ul>\n<p>Two</p>');
    expect(html).not.toContain('<h1');
  });

  it('drops a table row whose text was all added', () => {
    expect(renderOriginal('| Head |\n|---|\n| {++x++} |\n| keep |'))
      .toContain('<tbody>\n<tr>\n<td>keep</td>\n</tr>\n</tbody>');
  });

  it('drops a table row whose other cells hold only a line break or a space, as export tracks its insertion', () => {
    for (const blank of ['<br>', '&nbsp;']) {
      expect(renderOriginal('| H | I |\n|---|---|\n| {++x++} | ' + blank + ' |\n| k | l |'))
        .toContain('<tbody>\n<tr>\n<td>k</td>\n<td>l</td>\n</tr>\n</tbody>');
    }
    // But not with a comment on the break, which every view shows
    expect(renderOriginal('| a |\n|---|\n| {=={++x++}<br>==}{>>c<<} |')).toContain('data-comment="c"><br></mark></td>');
  });

  it('keeps a change in deleted text, which export deletes with it', () => {
    expect(renderOriginal('Before {--outer {++new++}--} after')).toContain('<p>Before outer new after</p>');
    expect(renderOriginal('A {--a {~~b~>c~~} d--} B')).toContain('<p>A a bc d B</p>');
    expect(renderOriginal('A {~~old {++in++}~>rep~~} B')).toContain('<p>A old in B</p>');
    expect(renderOriginal('A {--a {++n++}{>>why<<}--} B'))
      .toContain('<p>A a <span class="manuscript-markdown-comment-range" data-comment="why">n</span> B</p>');
    expect(renderOriginal('Before {++outer {--old--}++} after')).toContain('<p>Before  after</p>');
  });

  it('keeps a deleted heading a heading', () => {
    expect(renderOriginal('{--# Old--}\n\nText')).toContain('<h1>Old</h1>');
  });

  it('keeps comments on changes, a comment on added text as an indicator', () => {
    const html = renderOriginal('A {~~cat~>dog~~}{>>why<<} and {--gone--}{>>note<<} and {++new++}{>>added<<}.');
    expect(html).toContain('<span class="manuscript-markdown-comment-range" data-comment="why">cat</span>');
    expect(html).toContain('<span class="manuscript-markdown-comment-range" data-comment="note">gone</span>');
    expect(html).toContain('<span class="manuscript-markdown-comment-indicator" data-comment="added"></span>');
  });

  it('shows a comment on added text as an indicator', () => {
    expect(renderOriginal('Before {++{#1}new{/1}++} after{#1>>note<<}'))
      .toContain('<p>Before <span class="manuscript-markdown-comment-indicator" data-comment="note"></span> after</p>');
  });

  it('shows a comment on an addition over paragraphs once', () => {
    const html = renderOriginal('{++one\n\ntwo++}{>>a<<}\n\nkept');
    expect(html.split('data-comment="a"').length - 1).toBe(1);
  });

  it('gives a caption whose text was all added no delimiter', () => {
    expect(renderOriginal('![{++new++}](a.png){#fig-a}')).toContain('<figcaption>Figure 1</figcaption>');
  });

  it('rejects changes in an image alt text', () => {
    expect(renderOriginal('![{~~old~>new~~}](missing.png)')).toContain('alt="old"');
  });

  it('leaves standalone comments and highlights as they are', () => {
    const text = 'See {==this==}{>>hm<<} and ==that== here{>>note<<}.';
    expect(renderOriginal(text)).toBe(renderWithPlugin(text));
  });
});

describe('Simple Markup preview', () => {
  function renderSimple(input: string): string {
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = 'simple';
    return md.render(input);
  }

  it('shows the text with every change accepted', () => {
    const html = renderSimple('Hello {++big ++}world{--old--}. A {~~cat~>dog~~} ran.');
    expect(html).toContain('>Hello big world. A dog ran.</p>');
    expect(html).not.toContain('<ins');
    expect(html).not.toContain('<del');
  });

  it('marks each block with a change, and no other', () => {
    const html = renderSimple('Same\n\nA {++b++}\n\n# H {--x--}\n\n| a |\n|---|\n| {~~p~>q~~} |\n\nAlso same');
    expect(html).toContain('<p>Same</p>');
    expect(html).toContain('<p class="manuscript-markdown-changed">A b</p>');
    expect(html).toContain('<h1 class="manuscript-markdown-changed">H </h1>');
    expect(html).toContain('<td class="manuscript-markdown-changed">q</td>');
    expect(html).toContain('<p>Also same</p>');
  });

  it('drops a table row whose text was all deleted, as No Markup does', () => {
    expect(renderSimple('| Head |\n|---|\n| {--x--} |\n| keep |'))
      .toContain('<tbody>\n<tr>\n<td>keep</td>\n</tr>\n</tbody>');
  });

  it('marks a tight list item, whose paragraph shows no tag', () => {
    expect(renderSimple('- a\n- {++b++}')).toContain('<li>a</li>\n<li class="manuscript-markdown-changed">b</li>');
  });

  it('marks the item, not a heading before its paragraph, in a tight list', () => {
    expect(renderSimple('- # h\n  {++x++}')).toContain('<li class="manuscript-markdown-changed">\n<h1>h</h1>\nx</li>');
    expect(renderSimple('- a\n\n- {++b++}')).toContain('<li>\n<p class="manuscript-markdown-changed">b</p>\n</li>');
    expect(renderSimple('> q {++b++}')).toContain('<blockquote>\n<p class="manuscript-markdown-changed">q b</p>');
  });

  it('marks each paragraph a change over paragraphs takes', () => {
    const html = renderSimple('{++one\n\ntwo++}');
    expect(html).toContain('<p class="manuscript-markdown-changed">one</p>');
    expect(html).toContain('<p class="manuscript-markdown-changed">two</p>');
  });

  it('marks the block of a change in an image alt text', () => {
    expect(renderSimple('![{~~old~>new~~}](missing.png)')).toContain('<p class="manuscript-markdown-changed"><img src="missing.png" alt="new"></p>');
  });

  it('marks no block for a comment or highlight alone', () => {
    const text = 'See {==this==}{>>hm<<} and ==that== here{>>note<<}.';
    expect(renderSimple(text)).toBe(renderWithPlugin(text));
  });

  it('keeps comments where No Markup puts them', () => {
    const html = renderSimple('A {~~cat~>dog~~}{>>why<<} and {--gone--}{>>note<<}.');
    expect(html).toContain('<span class="manuscript-markdown-comment-range" data-comment="why">dog</span>');
    expect(html).toContain('<span class="manuscript-markdown-comment-indicator" data-comment="note"></span>');
  });
});

describe('a paragraph mark a change tracks, in the resolved previews', () => {
  // Export tracks a paragraph break in an addition or deletion as the first
  // paragraph's mark, so Word joins the two where the view drops the mark
  function render(view: 'all' | 'none' | 'simple' | 'original', input: string): string {
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = view;
    return md.render(input).split('</style>\n').pop()!.trim();
  }

  it('joins the paragraphs a dropped mark separated', () => {
    expect(render('none', 'A{--\n\n--}B')).toBe('<p>AB</p>');
    expect(render('original', 'A{++\n\n++}B')).toBe('<p>AB</p>');
    expect(render('none', 'A {--gone\n\nalso gone--} B')).toBe('<p>A  B</p>');
    expect(render('original', 'A {++new\n\nmore++} B')).toBe('<p>A  B</p>');
  });

  it('keeps the paragraphs apart where the mark stays', () => {
    expect(render('original', 'A{--\n\n--}B')).toBe('<p>A</p>\n<p>B</p>');
    expect(render('none', 'A{++\n\n++}B')).toBe('<p>A</p>\n<p>B</p>');
    expect(render('all', 'A{--\n\n--}B')).toBe('<p>A<del class="manuscript-markdown-deletion"></del></p>\n<p><del class="manuscript-markdown-deletion"></del>B</p>');
  });

  it('joins at each mark of a change over several paragraphs', () => {
    expect(render('none', 'A{--x\n\ny\n\nz--}B')).toBe('<p>AB</p>');
    expect(render('none', 'A{--x\n\ny\n\n--}B')).toBe('<p>AB</p>');
    // A blank line's worth more is no other mark
    expect(render('none', 'A{--\n\n\n--}B')).toBe('<p>AB</p>');
    expect(render('none', 'A{--\n\n\n\n--}B')).toBe('<p>AB</p>');
  });

  it('joins at a mark after the last text in a change, to the paragraph after', () => {
    expect(render('none', 'A{--\n\n--}{++\n\ny++}B')).toBe('<p>AyB</p>');
    expect(render('original', 'A{++\n\n++}{--\n\ny--}B')).toBe('<p>AyB</p>');
    expect(render('original', 'A{++\n\n++}\n\nB')).toBe('<p>AB</p>');
    expect(render('none', 'A{++\n\n++}\n\nB')).toBe('<p>A</p>\n<p>B</p>');
    // Not to a heading, as for one in the change
    expect(render('original', 'A{++x\n\n++}\n\n# H')).toBe('<p>A</p>\n<h1>H</h1>');
  });

  it('joins only at the marks the view drops', () => {
    expect(render('none', 'A{--\n\n--}B{++\n\n++}C')).toBe('<p>AB</p>\n<p>C</p>');
    expect(render('original', 'A{--\n\n--}B{++\n\n++}C')).toBe('<p>A</p>\n<p>BC</p>');
  });

  it('tracks a mark as the innermost change, as export does', () => {
    expect(render('none', '{++a{--\n\n--}b++}')).toBe('<p>ab</p>');
    expect(render('original', 'x {--a{++\n\n++}b--} y')).toBe('<p>x ab y</p>');
  });

  it('splits and joins at a mark in a substitution as its side tracks it, as export does', () => {
    // Export tracks a mark in the old text as deleted and one in the new as
    // inserted
    const del = '<del class="manuscript-markdown-deletion">';
    const ins = '<ins class="manuscript-markdown-addition">';
    const sub = '<span class="manuscript-markdown-substitution">';
    expect(render('all', 'A {~~x\n\ny~>z~~} B')).toBe('<p>A ' + sub + del + 'x</del></span></p>\n<p>' + sub + del + 'y</del>' + ins + 'z</ins></span> B</p>');
    expect(render('none', 'A {~~x\n\ny~>z~~} B')).toBe('<p>A z B</p>');
    expect(render('original', 'A {~~x\n\ny~>z~~} B')).toBe('<p>A x</p>\n<p>y B</p>');
    expect(render('none', 'A {~~x~>y\n\nz~~} B')).toBe('<p>A y</p>\n<p>z B</p>');
    expect(render('original', 'A {~~x~>y\n\nz~~} B')).toBe('<p>A x B</p>');
    expect(render('none', 'A {~~x\n\ny~>z\n\nw~~} B')).toBe('<p>A z</p>\n<p>w B</p>');
    expect(render('original', 'A {~~x\n\ny~>z\n\nw~~} B')).toBe('<p>A x</p>\n<p>y B</p>');
    expect(render('simple', 'A {~~x\n\ny~>z~~} B')).toBe('<p class="manuscript-markdown-changed">A z B</p>');
    // The innermost change's, as for an addition in the old text
    expect(render('none', 'A {~~x {++p\n\nq++} y~>z~~} B')).toBe('<p>A </p>\n<p>z B</p>');
    expect(render('original', 'A {~~x {++p\n\nq++} y~>z~~} B')).toBe('<p>A x pq y B</p>');
  });

  it('keeps a figure apart, with its ID, where the mark before it is dropped', () => {
    const figure = '<figure id="fig-map" class="manuscript-markdown-figure"><img src="a.png" alt="map"><figcaption>Figure 1: map</figcaption></figure>';
    const link = '<p>See <a href="#fig-map" class="manuscript-markdown-cross-reference">Figure 1</a>.</p>';
    expect(render('none', 'A{--\n\n--}\n\n![map](a.png){#fig-map}\n\nSee @fig-map.')).toBe('<p>A</p>\n' + figure + '\n' + link);
    expect(render('original', 'A{++\n\n++}\n\n![map](a.png){#fig-map}\n\nSee @fig-map.')).toBe('<p>A</p>\n' + figure + '\n' + link);
    expect(render('simple', 'A{--\n\n--}\n\n![map](a.png){#fig-map}')).toBe('<p class="manuscript-markdown-changed">A</p>\n' + figure);
  });

  it('keeps a table\'s caption apart, with its ID, where it goes above the table after a dropped mark', () => {
    // Above the table where the frontmatter says nothing, as Quarto puts it
    const top = '---\ntbl-cap-location: top\n---\n\n';
    const caption = '<p>A</p>\n<p id="tbl-x" class="manuscript-markdown-table-caption">Table 1: Table</p>\n<table>';
    const link = '<p>See <a href="#tbl-x" class="manuscript-markdown-cross-reference">Table 1</a>.</p>';
    const none = render('none', 'A{--\n\n--}\n\n| H |\n|---|\n| b |\n\n: Table {#tbl-x}\n\nSee @tbl-x.');
    expect(none).toMatch(/^<p>A<\/p>\n<p id="tbl-x" class="manuscript-markdown-table-caption">Table 1: Table<\/p>\n<table>/);
    expect(none).toContain(link);
    expect(render('none', top + 'A{--\n\n--}\n\n| H |\n|---|\n| b |\n\n: Table {#tbl-x}')).toContain(caption);
    expect(render('original', top + 'A{++\n\n++}\n\n| H |\n|---|\n| b |\n\n: Table {#tbl-x}')).toContain(caption);
    // An HTML block's table, whose caption splits the block
    expect(render('none', top + 'A{--\n\n--}\n\n<table><tr><td>h</td></tr></table>\n\n: Table {#tbl-x}'))
      .toContain('<p>A</p>\n<p id="tbl-x" class="manuscript-markdown-table-caption">Table 1: Table</p>');
  });

  it('joins a paragraph that reads as a caption only where no table is before it, as export reads it', () => {
    expect(render('none', 'A{--\n\n--}\n\n: Table {#tbl-x}\n\n| H |\n|---|\n| b |')).toMatch(/^<p>A: Table <\/p>\n<table>/);
  });

  it('joins paragraphs in a list item or a quote', () => {
    expect(render('none', '- a{--\n\n--}b\n')).toBe('<ul>\n<li>\n<p>ab</p>\n</li>\n</ul>');
    expect(render('none', '> a{--\n\n--}b\n')).toBe('<blockquote>\n<p>ab</p>\n</blockquote>');
  });

  it('marks the joined block in Simple Markup, which otherwise reads as No Markup', () => {
    const input = 'One\n\nA {--gone\n\nalso gone--} B\n\nTwo';
    expect(render('simple', input)).toBe('<p>One</p>\n<p class="manuscript-markdown-changed">A  B</p>\n<p>Two</p>');
    expect(render('simple', input).replace(' class="manuscript-markdown-changed"', '')).toBe(render('none', input));
  });

  it('gives the joined paragraph its source lines, to the end of a paragraph of the document\'s own', () => {
    // The paragraph after the change is in the lines of the text as
    // preprocessed, where the change's blank line is no line
    const md = createMarkdownItWithPlugin();
    md.manuscriptPreviewMarkup = 'original';
    const tokens = md.parse('A{++\n\n++}\n\nB\n\nC', {});
    expect(tokens.filter(token => token.type === 'paragraph_open').map(token => token.map)).toEqual([[0, 5], [6, 7]]);
    expect(tokens.filter(token => token.type === 'inline').map(token => token.map)).toEqual([[0, 5], [6, 7]]);
  });

  it('joins many paragraphs in a row in linear time', () => {
    const time = (marks: number) => {
      const text = 'w{--\n\n--}'.repeat(marks) + 'end';
      return fastestRun(() => render('none', text));
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);

  it('shows a comment on the change, or on text either side, once', () => {
    const accepted = render('none', 'A{++x\n\ny++}{>>c<<}B');
    expect(accepted).toBe('<p>A<span class="manuscript-markdown-comment-range" data-comment="c">x</span></p>\n<p><span class="manuscript-markdown-comment-range" data-comment="c">y</span>B</p>');
    const rejected = render('original', 'A{++x\n\ny++}{>>c<<}B');
    expect(rejected).toBe('<p>A<span class="manuscript-markdown-comment-indicator" data-comment="c"></span>B</p>');
    const deleted = render('none', '{==A==}{>>a<<}{--x\n\ny--}{>>d<<}{==B==}{>>b<<}');
    expect(deleted.match(/<p>/g)).toHaveLength(1);
    for (const comment of ['a', 'd', 'b']) expect(deleted.split('data-comment="' + comment + '"').length - 1).toBe(1);
  });
});

describe('text over a blank line that is no CriticMarkup span', () => {
  it('keeps the text after the closer on its line', () => {
    // A substitution with no ~> is none, as export reads it: its opener
    // and closer stay text in paragraphs of their own, and the line's text
    // after the closer shows
    const html = renderWithPlugin('{~~a\n\nb~~} tail');
    expect(html).toContain('<p>{~~a</p>');
    expect(html).toContain('tail');
  });
});

describe('the source line of a table\'s caption above its table', () => {
  // Scroll sync reads each block's first line, its data-line, in the order
  // the preview shows the blocks, as ascending
  function blockLines(input: string): Array<[string, number]> {
    return createMarkdownItWithPlugin().parse(input, {})
      .filter(token => ['paragraph_open', 'table_open', 'html_block'].includes(token.type) && token.level === 0 && token.map)
      .map(token => [token.type, token.map![0]] as [string, number]);
  }

  it('is the table\'s first, so the lines the preview shows ascend', () => {
    expect(blockLines('P\n\n| H |\n|---|\n| b |\n\n: Cap {#tbl-x}\n\nQ'))
      .toEqual([['paragraph_open', 0], ['paragraph_open', 2], ['table_open', 2], ['paragraph_open', 8]]);
    // An HTML block's table, which the caption splits from the HTML before it
    expect(blockLines('<div>\n<table><tr><td>h</td></tr></table>\n\n: Cap {#tbl-x}\n\nQ'))
      .toEqual([['html_block', 0], ['paragraph_open', 1], ['html_block', 1], ['paragraph_open', 5]]);
  });

  it('is the table\'s first in the source, where the preview rewrote lines before it', () => {
    // A grid table, and a blank line more in a deletion, before; and a grid
    // table's own caption
    expect(blockLines('+---+\n| g |\n+===+\n| b |\n+---+\n\nP\n\n| H |\n|---|\n| b |\n\n: Cap {#tbl-x}\n\nQ').slice(1))
      .toEqual([['paragraph_open', 6], ['paragraph_open', 8], ['table_open', 8], ['paragraph_open', 14]]);
    expect(blockLines('A {--x\n\n\n\ny--} B\n\n| H |\n|---|\n| b |\n\n: Cap {#tbl-x}\n\nQ'))
      .toEqual([['paragraph_open', 0], ['paragraph_open', 4], ['paragraph_open', 6], ['table_open', 6], ['paragraph_open', 12]]);
    expect(blockLines('P\n\n+---+\n| g |\n+===+\n| b |\n+---+\n\n: Cap {#tbl-x}\n\nQ'))
      .toEqual([['paragraph_open', 0], ['paragraph_open', 2], ['table_open', 2], ['paragraph_open', 10]]);
  });

  it('stays the caption\'s own in its text, which the language server reads', () => {
    const tokens = createMarkdownItWithPlugin().parse('P\n\n| H |\n|---|\n| b |\n\n: Cap {#tbl-x}', {});
    const caption = tokens.findIndex(token => token.attrGet?.('id') === 'tbl-x');
    expect(tokens[caption + 1].map).toEqual([6, 7]);
  });

  it('is its own below the table', () => {
    // The frontmatter, which the plugin reads from the source, as no
    // frontmatter plugin is in this parser
    expect(blockLines('---\ntbl-cap-location: bottom\n---\n\n| H |\n|---|\n| b |\n\n: Cap {#tbl-x}'))
      .toEqual([['table_open', 4], ['paragraph_open', 8]]);
  });
});

describe('a cross-reference\'s source offset in a paragraph split at a change\'s paragraph break', () => {
  it('is where its source is in its own paragraph\'s text', () => {
    for (const text of [
      'A {~~x\n\n@fig-map~>x @fig-map~~} B',
      'A {--x\n\n@fig-map--} @fig-map B',
      '{++# H\n\n@fig-map++} @fig-map',
      '# H {--x\n\n@fig-map--} @fig-map',
    ]) {
      const refs: Array<[string, number]> = [];
      for (const inline of createMarkdownItWithPlugin().parse(text, {}).filter(token => token.type === 'inline')) {
        for (const child of inline.children ?? []) {
          if (child.type === 'manuscript_cross_reference') refs.push([inline.content.slice(child.meta.offset, child.meta.offset + 8), child.meta.offset]);
        }
      }
      expect(refs.map(([source]) => source)).toEqual(['@fig-map', '@fig-map']);
    }
  });
});

describe('comment text budget', () => {
  it('writes a comment used by many ranges at most MAX_DOCUMENT_COMMENT_CHARS in all, at each render', () => {
    // A comment is written in full at each range that uses its ID
    const body = 'w'.repeat(200_000);
    const src = '{#1}x{/1}'.repeat(100) + '\n\n{#1>>' + body + '<<}\n';
    const md = new MarkdownIt();
    md.use(manuscriptMarkdownPlugin);
    for (const _ of [0, 1]) {
      const html = md.render(src);
      expect(html.length).toBeLessThan(MAX_DOCUMENT_COMMENT_CHARS + 1_000_000);
      expect(html).toContain(body);
      expect(html).toContain(COMMENT_NOT_SHOWN);
    }
  });
});

it('reads embeds in each note independently of frontmatter and an unfinished body fence', () => {
  const text = [
    '---', 'title: |', '  <!-- embed: example.csv -->', '---', '',
    'See[^a] and [^b].', '',
    '[^a]: <!-- embed: first.csv -->', '',
    '[^b]: Second', '', '    <!-- embed: next.csv -->', '',
    '~~~', 'draft',
  ].join('\r\n');
  const resolver = makeEmbedResolver({
    '/doc/example.csv': 'Example', '/doc/first.csv': 'First', '/doc/next.csv': 'Next',
  });
  const html = renderWithEmbedSetup(text, resolver, undefined, '/doc/a.md');
  expect(html).not.toContain('<th>Example</th>');
  expect(html).toContain('data-line="7"><table data-embed-idx="0"');
  expect(html).toContain('data-line="11"><table data-embed-idx="1"');
  expect(html).toContain('<th>First</th>');
  expect(html).toContain('<th>Next</th>');
});

it('bold beside a line end in a change is bold, as in Word, and beside the character that stands for one too', () => {
  const md = createMarkdownItWithPlugin();
  for (const text of ['{++**x.**\n++}', '{--a\n**"x"**\nb--}', '**x\uE000**', '**\uE000** Warning', '~~\uE000 gone~~']) expect(md.render(text)).toMatch(/<(?:strong|s)>[^*~]*<\/(?:strong|s)>/);
  expect(md.render('{++a **\nb** c++}')).toContain('**');
});
