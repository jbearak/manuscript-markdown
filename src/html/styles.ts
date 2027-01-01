// The page HTML export writes: a paper's typography, for a screen of any
// width and for print, with what the preview's stylesheet
// (media/manuscript-markdown.css) gives the same classes. That one follows
// VS Code's color theme; a page is on white, as paper is, so its colors are
// the light theme's.

import { alertColorsByScheme } from '../alert-colors';
import { FONT_STACKS } from '../font-family';
import type { ColorScheme } from '../frontmatter';
import { GFM_ALERT_TYPES } from '../gfm';

const alertCss = (scheme: ColorScheme, selector: string) => GFM_ALERT_TYPES.map(type => {
  const color = '#' + alertColorsByScheme(scheme)[type];
  return selector + '.markdown-alert-' + type + ' { border-left-color: ' + color + '; background: color-mix(in srgb, ' + color + ' 8%, transparent); }\n'
    + selector + '.markdown-alert-' + type + ' > .markdown-alert-title { color: ' + color + '; }\n';
}).join('');

const HIGHLIGHTS: Record<string, string> = {
  yellow: 'rgba(255, 255, 0, 0.4)', green: 'rgba(0, 255, 0, 0.3)', turquoise: 'rgba(0, 255, 255, 0.35)', pink: 'rgba(255, 0, 255, 0.25)',
  blue: 'rgba(0, 0, 255, 0.2)', red: 'rgba(255, 0, 0, 0.25)', 'dark-blue': 'rgba(0, 0, 128, 0.25)', teal: 'rgba(0, 128, 128, 0.25)',
  violet: 'rgba(128, 0, 128, 0.25)', 'dark-red': 'rgba(128, 0, 0, 0.25)', 'dark-yellow': 'rgba(128, 128, 0, 0.3)',
  'gray-50': 'rgba(128, 128, 128, 0.3)', 'gray-25': 'rgba(192, 192, 192, 0.4)', black: 'rgba(0, 0, 0, 0.15)',
};

export const PAGE_CSS = `:root { color-scheme: light; --addition: #008800; --deletion: #cc0000; --rule: #c8ccd1; --vscode-editorError-foreground: #b00020; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #1a1a1a; font: 1.0625rem/1.6 ${FONT_STACKS.serif}; overflow-wrap: break-word; }
main { max-width: 46rem; margin: 0 auto; padding: 3rem 1.25rem 5rem; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.8em 0 0.6em; }
h1 { font-size: 1.6em; } h2 { font-size: 1.35em; } h3 { font-size: 1.15em; } h4, h5, h6 { font-size: 1em; }
.title { font-size: 2em; margin: 0 0 1.2em; font-weight: bold; font-style: normal; font-variant: normal; text-decoration: none; text-transform: none; text-align: left; }
a { color: #0b5cad; }
img, svg { max-width: 100%; }
img { height: auto; }
hr { border: none; border-top: 1px solid var(--rule); margin: 2em 0; }
pre, code { font-family: ${FONT_STACKS.monospace}; font-size: 0.875em; }
pre { overflow-x: auto; padding: 0.8em 1em; background: #f5f6f7; border-radius: 4px; line-height: 1.45; }
pre code { font-size: 1em; }
.table { overflow-x: auto; margin: 1.2em 0; }
/* An embedded table's or a raw HTML one's, which .table isn't around */
main > table { display: block; width: fit-content; max-width: 100%; overflow-x: auto; }
table { font-size: 0.92em; line-height: 1.4; }
th, td { padding: 6px 8px; text-align: left; vertical-align: top; }
figure { margin: 1.8em 0; }
figure img, figure svg { display: block; }
figcaption, .manuscript-markdown-table-caption { font-size: 0.92em; line-height: 1.45; }
figcaption { margin-top: 0.6em; }
.manuscript-markdown-table-caption { margin: 1.8em 0 0.4em; }
.task-list-item { list-style: none; }
.task-list-item-checkbox { margin: 0 0.4em 0 -1.4em; }
blockquote { margin: 1em 0; padding: 0.5rem 1rem; border-left: 0.25rem solid #d0d7de; background: rgba(175, 184, 193, 0.1); }
blockquote > p { margin: 0.5em 0; }
.markdown-alert-title { display: flex; align-items: center; gap: 0.5rem; font-weight: 600; }
.markdown-alert-icon { fill: currentcolor; flex: none; }
${alertCss('github', '')}${alertCss('guttmacher', '.color-scheme-guttmacher')}ins { text-decoration: none; }
.manuscript-markdown-addition { color: var(--addition); background: rgba(0, 136, 0, 0.1); }
.manuscript-markdown-deletion { color: var(--deletion); background: rgba(204, 0, 0, 0.1); text-decoration: line-through; }
mark { color: inherit; background: #ffeb3b; }
.manuscript-markdown-highlight { background: rgba(200, 200, 200, 0.35); }
${Object.entries(HIGHLIGHTS).map(([name, color]) => '.manuscript-markdown-highlight-' + name + ' { background: ' + color + '; }\n').join('')}.manuscript-markdown-bibliography { margin-top: 1em; }
.manuscript-markdown-bibliography-entry { margin-bottom: 0.7em; white-space: pre-wrap; tab-size: 4; }
.manuscript-markdown-bibliography-hanging .manuscript-markdown-bibliography-entry { padding-left: 2em; text-indent: -2em; }
/* A citation's entries, over the page while the pointer or the focus, as of a
   tap, is on it or them. The pointer has a moment to cross to them: by
   visibility, as what display is hiding takes no pointer. A browser that
   can't place them beside the citation has them at the window's bottom. */
.manuscript-markdown-citation[tabindex] { border-bottom: 1px dotted #7d94ad; }
.manuscript-markdown-citation { anchor-name: --citation; anchor-scope: --citation; }
.manuscript-markdown-citation-popup { display: block; visibility: hidden; position: fixed; z-index: 2; inset: auto 0.5rem 0.5rem; margin: 0 auto; width: max-content; max-width: min(32rem, calc(100vw - 1rem)); max-height: min(20rem, calc(50vh - 2.5rem)); overflow: auto; overscroll-behavior: contain; padding: 0.6em 0.8em; color: #1a1a1a; background: #fff; border: 1px solid var(--rule); border-radius: 4px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18); font-size: 0.9rem; font-style: normal; font-weight: normal; font-variant: normal; line-height: 1.45; text-align: left; text-indent: 0; text-transform: none; white-space: normal; overflow-wrap: anywhere; transition: visibility 0s 0.25s; }
@supports (anchor-scope: --citation) and (position-area: block-end) {
  .manuscript-markdown-citation-popup { inset: auto; margin: 4px 0.5rem; position-anchor: --citation; position-area: block-end; position-try: most-block-size flip-block; max-height: min(20rem, calc(100% - 8px)); }
}
.manuscript-markdown-citation:hover > .manuscript-markdown-citation-popup, .manuscript-markdown-citation:focus-within > .manuscript-markdown-citation-popup, a:focus-visible .manuscript-markdown-citation-popup { visibility: visible; transition-delay: 0s; }
.manuscript-markdown-citation:hover > .manuscript-markdown-citation-popup { z-index: 3; }
.manuscript-markdown-citation-item, .manuscript-markdown-citation-entry, .manuscript-markdown-citation-access { display: block; }
.manuscript-markdown-citation-item + .manuscript-markdown-citation-item { margin-top: 0.6em; padding-top: 0.6em; border-top: 1px solid var(--rule); }
.manuscript-markdown-citation-entry { white-space: pre-wrap; tab-size: 4; }
.manuscript-markdown-footnote-ref { line-height: 0; }
.manuscript-markdown-footnote-ref a, .manuscript-markdown-footnote-backref { text-decoration: none; }
.manuscript-markdown-footnotes { margin-top: 3em; font-size: 0.9em; }
.manuscript-markdown-footnotes-rule { width: 33%; margin: 0 0 1em; }
.manuscript-markdown-footnote { display: flex; gap: 0.5em; margin-top: 0.4em; }
.manuscript-markdown-footnote-backref { flex: none; min-width: 1.5em; text-align: right; }
.backrefs { align-self: flex-end; max-width: 30%; margin-bottom: 1em; }
.backrefs a { min-width: 0; }
.backrefs sup { line-height: 0; }
.manuscript-markdown-footnote-body { flex: 1; min-width: 0; }
.manuscript-markdown-footnote-body > :first-child { margin-top: 0; }
:target { scroll-margin-top: 1em; background: #fff6d6; }
/* Where a link to a figure, a table or a note goes: its top, or its
   caption's, which is marked as if the page were at it, with a link back in the window's corner,
   in reach however long the table is */
figure, .manuscript-markdown-table-caption, .manuscript-markdown-footnote { position: relative; }
.return { position: absolute; top: 0; left: 0; }
:has(> .return:target) { background: #fff6d6; }
.return:target > a { display: block; position: fixed; right: 1.25rem; bottom: 1.25rem; z-index: 1; padding: 0.4em 0.9em; font: 1rem/1.4 ${FONT_STACKS['sans-serif']}; text-decoration: none; background: #fff; border: 1px solid var(--rule); border-radius: 2em; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18); }
/* Back in the text, with what's before it in view */
a[href]:target, .manuscript-markdown-footnote-ref:target { scroll-margin-top: 40vh; }
.page-break { display: block; break-after: page; }
.manuscript-mermaid { margin: 1.2em 0; overflow-x: auto; }
.manuscript-mermaid svg { height: auto; }
.manuscript-mermaid-error { font-size: 0.9em; color: #9a6700; }
math { font-family: "Latin Modern Math", "STIX Two Math", "Cambria Math", math; font-size: 1.08em; }
.equation { display: block; overflow-x: auto; overflow-y: hidden; padding: 0.3em 0; }
.math-rows mtd { padding-left: 0; padding-right: 0; }
.math-rows .math-apart { padding-left: 1.5em; }
.math-rows .math-right { text-align: right; text-align: -webkit-right; }
.math-rows .math-left { text-align: left; text-align: -webkit-left; }
.math-rows .math-number { padding-left: 2.5em; }
.math-box { border: 1px solid; padding: 0.2em; }
.math-addition { color: var(--addition); background: rgba(0, 136, 0, 0.1); }
.math-deletion { color: var(--deletion); background: linear-gradient(currentcolor, currentcolor) center / 100% 1px no-repeat, rgba(204, 0, 0, 0.1); }
.math-highlight { background: rgba(255, 255, 0, 0.4); }
.math-strike-across { background: linear-gradient(currentcolor, currentcolor) center / 100% 1px no-repeat; }
.math-strike-up { background: linear-gradient(to bottom right, transparent calc(50% - 0.6px), currentcolor calc(50% - 0.5px), currentcolor calc(50% + 0.5px), transparent calc(50% + 0.6px)); }
.math-strike-down { background: linear-gradient(to top right, transparent calc(50% - 0.6px), currentcolor calc(50% - 0.5px), currentcolor calc(50% + 0.5px), transparent calc(50% + 0.6px)); }
.math-strike-both { background: linear-gradient(to bottom right, transparent calc(50% - 0.6px), currentcolor calc(50% - 0.5px), currentcolor calc(50% + 0.5px), transparent calc(50% + 0.6px)), linear-gradient(to top right, transparent calc(50% - 0.6px), currentcolor calc(50% - 0.5px), currentcolor calc(50% + 0.5px), transparent calc(50% + 0.6px)); }
@media print {
  @page { margin: 1in; }
  main { max-width: none; padding: 0; }
  .return:target > a, .manuscript-markdown-citation-popup { display: none; }
  .manuscript-markdown-citation[tabindex] { border-bottom: none; }
  body { font-size: 11pt; }
  figure, .equation, tr { break-inside: avoid; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; }
}
`;
