/**
 * Notes in the preview, as Word export reads them: each [^label] reference
 * by export's own rule (footnoteRefRule), each definition as
 * extractFootnoteDefinitions takes it out of the body, and its body
 * parsed as export parses it, on its own, from column 0.
 *
 * The definitions move to the end of the source, each after a line of its
 * own that names it (NOTE_LINE), where a block rule reads them in the same
 * pass as the body, so CriticMarkup, citations and the markup views work in
 * them as in the body, and each line keeps the line of the source it came
 * from (see LineMap). Once changes are resolved, the notes the text refers
 * to are numbered in the order of their first references, as Word numbers
 * them, and listed at the end; a note nothing refers to, which Word doesn't
 * get, isn't. The preview script (media/manuscript-markdown-preview.js)
 * shows a note's text by its reference on hover, and moves between the
 * two on a click, with a choice of references where a note has several.
 */

import type MarkdownIt from 'markdown-it';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type StateCore from 'markdown-it/lib/rules_core/state_core.mjs';
import type Token from 'markdown-it/lib/token.mjs';
import { extractFootnoteDefinitions, footnoteRefRule, htmlTablesWithNotes } from '../md-to-docx-parse';
import { htmlBlockKind } from '../html-blocks';
import { parseFrontmatter } from '../frontmatter';
import { noteNumberText } from '../note-number-text';
import { LineMap } from './line-map';

/** The line before a definition's body, which names its label: a private
 *  use character no preprocessing step reads, then the label */
const NOTE_LINE_MARK = '';
const NOTE_LINE = /^([a-zA-Z0-9_-]+)$/;
// Only a source with a definition at a line's start has one
const HAS_DEFINITION = /^\[\^[a-zA-Z0-9_-]+\]:/m;
// One the document writes before a label, alone on a line, as each NOTE_LINE
// is: after a \n, which alone ends a line here, where ^ in a multiline
// expression ends one at U+2028 too
const WRITTEN_MARK = /(?<![^\n])\uE0F1(?=[a-zA-Z0-9_-]+(?![^\n]))/g;
// The line end before the first note's line
const FIRST_NOTE_LINE = /\n(?=\uE0F1[a-zA-Z0-9_-]+(?:\n|$))/;

export interface FootnoteEnvironment {
  /** Whether the notes are endnotes, which Word numbers in lowercase roman numerals */
  endnotes?: boolean;
}

/** The source with its notes' definitions after its body, each after its
 *  NOTE_LINE, and a map from its lines to the source's */
export function preprocessFootnotesWithMap(written: string): { output: string; map: LineMap } {
  // A line the document starts with NOTE_LINE_MARK itself is no note's: as
  // one, it took the lines after it, to the next note, out of the preview.
  // The mark is a private use character, which shows as nothing a reader
  // knows, so it shows as the replacement character instead, one for one
  const src = written.replace(WRITTEN_MARK, '\uFFFD');
  if (!HAS_DEFINITION.test(src)) return { output: src, map: LineMap.identity() };
  // After the frontmatter, as export takes them from the body
  const body = parseFrontmatter(src).body;
  const head = src.slice(0, src.length - body.length);
  const headLines = head.split('\n').length - 1;
  const { cleaned, definitions, lines, starts } = extractFootnoteDefinitions(body);
  if (definitions.size === 0) return { output: src, map: LineMap.identity() };
  const out: string[] = [];
  const from: number[] = [];
  for (let k = 0; k < headLines; k++) from.push(k);
  const cleanedLines = cleaned.split('\n');
  for (let k = 0; k < cleanedLines.length; k++) {
    out.push(cleanedLines[k]);
    from.push(headLines + lines[k]);
  }
  for (const [label, noteBody] of definitions) {
    const start = headLines + starts.get(label)!;
    // A blank line ends the text before, whatever it is, then the note's
    // line and its body, each of whose lines is one of the source's
    out.push('', NOTE_LINE_MARK + label);
    from.push(start, start);
    // A mark the definition's prefix or indent hid starts a line here
    noteBody.replace(WRITTEN_MARK, '\uFFFD').split('\n').forEach((line, j) => {
      out.push(line);
      from.push(start + j);
    });
  }
  from.push(src.split('\n').length);
  return { output: head + out.join('\n'), map: LineMap.fromLineMappings(from) };
}

/** `src`, as preprocessFootnotesWithMap writes it, with `step` run on its
 *  body and on each note's body apart, as export runs it on each (see
 *  ContainerOptions in latex-env-preprocess.ts), and a map of its lines.
 *  `step` gives, for each line it writes, the line of its text it comes from. */
export function withNotesApart(src: string, step: (text: string, inNote: boolean) => { output: string; lines: number[] }): { output: string; map: LineMap } {
  const lines = src.split('\n');
  const noteLines: number[] = [];
  lines.forEach((line, k) => { if (line.charAt(0) === NOTE_LINE_MARK && NOTE_LINE.test(line)) noteLines.push(k); });
  const out: string[] = [];
  const from: number[] = [];
  const run = (first: number, end: number, inNote: boolean) => {
    if (first >= end) return;
    const result = step(lines.slice(first, end).join('\n'), inNote);
    result.output.split('\n').forEach((line, k) => {
      out.push(line);
      from.push(first + result.lines[k]);
    });
  };
  run(0, noteLines[0] ?? lines.length, false);
  noteLines.forEach((at, k) => {
    out.push(lines[at]);
    from.push(at);
    run(at + 1, noteLines[k + 1] ?? lines.length, true);
  });
  const output = out.join('\n');
  if (output === src) return { output, map: LineMap.identity() };
  from.push(lines.length);
  return { output, map: LineMap.fromLineMappings(from) };
}

function noteLabelAt(state: StateBlock, line: number): string | undefined {
  if (state.sCount[line] !== 0) return undefined;
  const start = state.bMarks[line] + state.tShift[line];
  if (state.src.charAt(start) !== NOTE_LINE_MARK) return undefined;
  return NOTE_LINE.exec(state.src.slice(start, state.eMarks[line]))?.[1];
}

/** A note's definition, its NOTE_LINE and the blocks of its body, to the
 *  next note's line, between tokens that name it */
function footnoteDefinitionRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.blkIndent !== 0 || state.level !== 0) return false;
  const label = noteLabelAt(state, startLine);
  if (label === undefined) return false;
  if (silent) return true;
  let next = startLine + 1;
  while (next < endLine && noteLabelAt(state, next) === undefined) next++;
  const open = state.push('manuscript_footnote_open', '', 1);
  open.meta = { label };
  open.map = [startLine, next];
  open.block = true;
  // As on export, each note has its own link definitions. Collect them
  // before looking up the document's, so a note can override a label.
  const documentLinks = state.env.references;
  state.env.references = undefined;
  try {
    state.md.block.tokenize(state, startLine + 1, next);
    open.meta.links = state.env.references;
  } finally {
    state.env.references = documentLinks;
  }
  state.push('manuscript_footnote_close', '', -1).block = true;
  state.line = next;
  return true;
}

/** A reference's label, from its text as written, [^label], which a copy
 *  of the token keeps, as CriticMarkup's content's are (see
 *  pushParsedInlineTokens in manuscript-markdown-plugin.ts) */
function labelOf(token: Token): string {
  return (token as Token & { footnoteLabel?: string }).footnoteLabel ?? token.content.slice(2, -1);
}

const noteId = (label: string) => 'mm-fn-' + label;
const referenceId = (label: string, k: number) => 'mm-fnref-' + label + '-' + k;

/** Each note's reference in `tokens`, in order, with whether it's in a link's text */
function referencesIn(tokens: Token[], found: Array<{ token: Token; inLink: boolean }>): void {
  for (const token of tokens) {
    if (!token.children) continue;
    let links = 0;
    for (const child of token.children) {
      if (child.type === 'link_open') links++;
      else if (child.type === 'link_close') links--;
      else if (child.type === 'footnote_ref') found.push({ token: child, inLink: links > 0 || !!child.meta?.inLink });
    }
  }
}

/** Only tables export reads, outside lists and quotes. A note's blocks
 *  are one level deeper. Keep the HTML intact for the language server's
 *  source mapping and replace just the references at render time. */
function readCellReferences(state: StateCore, block: Token, level: number): void {
  if (block.level !== level || !block.content.includes('[^') || htmlBlockKind(block.content) !== 'tables') return;
  for (const table of htmlTablesWithNotes(block.content)) {
    for (const row of table.rows) for (const cell of row.cells) for (const run of cell.runs) {
      if (!run.note) continue;
      const child = new state.Token('footnote_ref', '', 0);
      child.content = run.text;
      child.meta = run.note;
      (block.children ??= []).push(child);
    }
  }
}

/** The notes the text refers to, numbered in the order of their first
 *  references, the body's, then those of the notes they reach in turn,
 *  listed after the rest; each reference with its number and its place
 *  among its note's */
function footnotesRule(state: StateCore): void {
  let level = state.env.manuscriptPart === 'note' ? 1 : 0;
  for (const token of state.tokens) {
    if (token.type === 'manuscript_footnote_open') level++;
    else if (token.type === 'manuscript_footnote_close') level--;
    else if (token.type === 'html_block') readCellReferences(state, token, level);
  }
  const notes = new Map<string, Token[]>();
  const rest: Token[] = [];
  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (token.type !== 'manuscript_footnote_open') {
      rest.push(token);
      continue;
    }
    let depth = 0;
    let end = i;
    for (; end < state.tokens.length; end++) {
      if (state.tokens[end].type === 'manuscript_footnote_open') depth++;
      else if (state.tokens[end].type === 'manuscript_footnote_close' && --depth === 0) break;
    }
    notes.set(token.meta.label, state.tokens.slice(i, end + 1));
    i = end;
  }
  if (notes.size === 0 && !state.src.includes('[^')) return;
  const env = state.env as { manuscriptFootnotes?: FootnoteEnvironment };
  const format = env.manuscriptFootnotes?.endnotes ? 'lowerRoman' : 'decimal';
  const numbers = new Map<string, string>();
  const references = new Map<string, string[]>();
  const order: string[] = [];
  const number = (tokens: Token[]) => {
    const found: Array<{ token: Token; inLink: boolean }> = [];
    referencesIn(tokens, found);
    for (const { token, inLink } of found) {
      const label = labelOf(token);
      if (!notes.has(label)) {
        token.meta = { ...token.meta, label, missing: true };
        continue;
      }
      if (!numbers.has(label)) {
        numbers.set(label, noteNumberText(numbers.size + 1, format));
        order.push(label);
        references.set(label, []);
      }
      const ids = references.get(label)!;
      const id = referenceId(label, ids.length + 1);
      ids.push(id);
      token.meta = { ...token.meta, label, number: numbers.get(label), id, inLink };
    }
  };
  number(rest);
  // A note's references to notes, once those before it are numbered
  for (let k = 0; k < order.length; k++) number(notes.get(order[k])!);
  if (order.length === 0) {
    state.tokens = rest;
    return;
  }
  const list: Token[] = [new state.Token('manuscript_footnotes_open', 'section', 1)];
  for (const label of order) {
    const tokens = notes.get(label)!;
    tokens[0].meta = tokens[tokens.length - 1].meta = { label, number: numbers.get(label), references: references.get(label) };
    for (const token of tokens) list.push(token);
  }
  list.push(new state.Token('manuscript_footnotes_close', 'section', -1));
  state.tokens = [...rest, ...list];
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderReference(token: Token): string {
  const meta = token.meta ?? {};
  const written = '[^' + labelOf(token) + ']';
  if (meta.number === undefined) {
    return '<span class="mm-missing-value" title="' + escapeHtml('No note is defined as ' + written) + '">' + escapeHtml(written) + '</span>';
  }
  // In a link's text, no link in it, which would end that one; the
  // script still shows and goes to the note from it
  const number = escapeHtml(meta.number);
  const inner = meta.inLink ? number : '<a href="#' + noteId(meta.label) + '">' + number + '</a>';
  return '<sup class="manuscript-markdown-footnote-ref" id="' + meta.id + '" data-footnote="' + noteId(meta.label) + '">' + inner + '</sup>';
}

export function renderHtmlCellReferences(block: Token): string {
  if (!block.children) return block.content;
  let html = '';
  let from = 0;
  for (const child of block.children) {
    if (child.type !== 'footnote_ref') continue;
    const start = child.meta.offset;
    html += block.content.slice(from, start) + renderReference(child);
    from = start + child.content.length;
  }
  return html + block.content.slice(from);
}

/** Read notes in the preview (see the file's header). `afterResolution`
 *  is the core rule after which the notes are numbered: the one that
 *  resolves changes, so a reference a markup view drops gets no number. */
export function footnotesPlugin(md: MarkdownIt, afterResolution: string): void {
  // Before cross-references and citations, as export reads it
  md.inline.ruler.before('manuscript_markdown_cross_reference', 'manuscript_footnote_ref', (state, silent) => {
    const start = state.pos;
    if (!footnoteRefRule(state, silent)) return false;
    // Where it starts in its inline token's text, as a cross-reference's
    // (see inlineSourceOffset in manuscript-markdown-plugin.ts), by which
    // the language server finds it in the document (see crossref-language.ts)
    if (!silent) {
      const base = (state.env as { manuscriptInlineSourceBase?: number }).manuscriptInlineSourceBase;
      state.tokens[state.tokens.length - 1].meta = { offset: (typeof base === 'number' ? base : 0) + start };
    }
    return true;
  });
  md.block.ruler.before('table', 'manuscript_footnote_definition', footnoteDefinitionRule);
  // The body's blocks end where the notes start, as an unclosed fence or
  // comment would otherwise go on over them, as export parses each apart.
  // Otherwise markdown-it's own block rule, which this takes the place of.
  md.core.ruler.at('block', (state: StateCore) => {
    const at = state.inlineMode ? -1 : state.src.search(FIRST_NOTE_LINE);
    if (at < 0) {
      if (state.inlineMode) {
        const token = new state.Token('inline', '', 0);
        token.content = state.src;
        token.map = [0, 1];
        token.children = [];
        state.tokens.push(token);
      } else {
        state.md.block.parse(state.src, state.md, state.env, state.tokens);
      }
      return;
    }
    const blocks = new state.md.block.State(state.src, state.md, state.env, state.tokens);
    const noteLine = state.src.slice(0, at + 1).split('\n').length - 1;
    state.md.block.tokenize(blocks, 0, noteLine);
    state.md.block.tokenize(blocks, noteLine, blocks.lineMax);
  });
  // markdown-it's inline rule with the note's definitions in scope for
  // its text, images and table cells (CommonMark §§4.7, 6.3–4). Inherit
  // the body's definitions without copying all of them for every note.
  md.core.ruler.at('inline', (state: StateCore) => {
    const documentLinks = state.env.references;
    try {
      for (const token of state.tokens) {
        if (token.type === 'manuscript_footnote_open' && token.meta.links) {
          const links = token.meta.links;
          state.env.references = documentLinks ? Object.setPrototypeOf(links, documentLinks) : links;
        } else if (token.type === 'manuscript_footnote_close') {
          state.env.references = documentLinks;
        } else if (token.type === 'inline') {
          state.md.inline.parse(token.content, state.md, state.env, token.children!);
        }
      }
    } finally {
      state.env.references = documentLinks;
    }
  });
  md.core.ruler.after(afterResolution, 'manuscript_footnotes', footnotesRule);

  md.renderer.rules.footnote_ref = (tokens, idx) => renderReference(tokens[idx]);
  md.renderer.rules.manuscript_footnotes_open = () => '<section class="manuscript-markdown-footnotes">\n<hr class="manuscript-markdown-footnotes-rule">\n';
  md.renderer.rules.manuscript_footnotes_close = () => '</section>\n';
  // The note's number, and a ↩ after its text, each a link back to its
  // reference, or, by the script, to a choice of its references (see
  // media/manuscript-markdown-preview.js); the ↩ outside the note's text,
  // which the hover shows
  const backref = (meta: { number: string; references?: string[] }, arrow: boolean): string => {
    const refs = meta.references ?? [];
    const title = refs.length > 1 ? 'Back to one of its ' + refs.length + ' references' : 'Back to its reference';
    return '<a class="manuscript-markdown-footnote-backref' + (arrow ? ' manuscript-markdown-footnote-backref-arrow' : '') + '" href="#' + refs[0] + '" data-references="' + refs.join(' ') + '" title="' + title + '"'
      + (arrow ? ' aria-label="' + title + '">\u21A9' : '>' + escapeHtml(meta.number)) + '</a>';
  };
  md.renderer.rules.manuscript_footnote_open = (tokens, idx) => {
    const meta = tokens[idx].meta;
    return '<div class="manuscript-markdown-footnote" id="' + noteId(meta.label) + '">' + backref(meta, false) + '<div class="manuscript-markdown-footnote-body">\n';
  };
  md.renderer.rules.manuscript_footnote_close = (tokens, idx) => '</div>' + backref(tokens[idx].meta, true) + '</div>\n';
}
