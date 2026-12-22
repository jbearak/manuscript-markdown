import type * as vscode from 'vscode';
import { type CodeRegion, computeMarkdownRegions, isInsideCodeRegion, mergeRegions } from './code-regions';
import { RESOLVED_MARKER } from './critic-markup';
import { maskFrontmatter } from './frontmatter';
import type { CriticSpan } from './inline-syntax';
import { DISPLAY_MATH_ENVIRONMENTS } from './latex-env-preprocess';
import { codeOutsideComments, readDocumentParts } from './lsp/notes-as-text';
import { DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt, isEscapedAt } from './math-delimiters';

/** A comment with its replies. `start` is its opener's offset, or its {x}'s
 *  where it's resolved, and `end` is past its last reply. `anchor` is where
 *  the highlight or change right before it starts, or `start` for none. */
interface Thread { id?: string; resolved: boolean; anchor: number; start: number; end: number }

interface Found { span: CriticSpan; at: number }

/** `found`, in order, but for the spans in an equation, where a {x} is
 *  LaTeX, or in an HTML comment. A dollar sign in a comment or in code opens
 *  no equation, and inline math ends in its paragraph. */
function outsideEquations(source: string, found: Found[], code: readonly CodeRegion[], inNote: boolean): Found[] {
  const html = computeMarkdownRegions(source, { html: 'all', inlineHtml: true, exportQuotes: inNote });
  const inert = mergeRegions([...code, ...[...html.htmlRegions, ...html.inlineHtmlRegions].filter(({ start }) => source.startsWith('<!--', start))]);
  const opener = /\$|\\begin\{([a-zA-Z]+\*?)\}/g;
  const equationAt = (match: RegExpExecArray): number | undefined => {
    if (isInsideCodeRegion(match.index, inert)) return undefined;
    if (match[1] !== undefined) {
      const close = DISPLAY_MATH_ENVIRONMENTS.has(match[1]) ? source.indexOf('\\end{' + match[1] + '}', opener.lastIndex) : -1;
      return close === -1 ? undefined : close;
    }
    const math = findDollarMathAt(source, match.index, DOCX_DOLLAR_MATH_OPTIONS);
    return math?.kind === 'math' && (math.delimiterLength === 2 || !/\n[ \t>]*\r?\n/.test(source.slice(match.index, math.end))) ? math.end : undefined;
  };
  // Where the text is read to, and the next opener from there
  let pos = 0;
  let next = opener.exec(source);
  return found.filter(({ span, at }) => {
    while (next && next.index < at) {
      if (next.index >= pos) pos = equationAt(next) ?? pos;
      opener.lastIndex = Math.max(opener.lastIndex, pos);
      next = opener.exec(source);
    }
    if (at < pos || isInsideCodeRegion(at, inert)) return false;
    if (span.kind === 'comment') pos = span.end;
    return true;
  });
}

/** The comment threads of the Markdown and the ranges of those with an ID,
 *  in the document and in its notes, but not those in code or an equation */
function threadsOf(text: string): { threads: Thread[]; ranges: Array<{ id: string; start: number; end: number }> } {
  const spans: Array<{ span: CriticSpan; start: number; end: number }> = [];
  readDocumentParts(maskFrontmatter(text), (source, offset, inNote) => {
    const found: Found[] = [];
    const code = codeOutsideComments(source, (span, at) => found.push({ span, at }), inNote);
    for (const { span, at } of outsideEquations(source, found, code, inNote)) spans.push({ span, start: offset(at), end: offset(span.end) });
  });
  spans.sort((a, b) => a.start - b.start);
  const threads: Thread[] = [];
  const ranges: Array<{ id: string; start: number; end: number }> = [];
  const open = new Map<string, number>();
  // The spans a comment can go on, by their end
  const anchors = new Map<number, { start: number; kind: string }>();
  // The last thread, while a comment right after it is its reply, as export
  // reads one after a highlight's comment or an ID's body
  let replyTo: Thread | undefined;
  for (const { span, start, end } of spans) {
    if (span.kind === 'range_start') {
      if (!open.has(span.id)) open.set(span.id, start);
    } else if (span.kind === 'range_end') {
      const from = open.get(span.id);
      if (from !== undefined) ranges.push({ id: span.id, start: from, end });
      open.delete(span.id);
    } else if (span.kind !== 'comment') {
      anchors.set(end, { start, kind: span.kind });
    } else if (replyTo?.end === start && span.id === undefined) {
      replyTo.end = end;
    } else {
      const anchor = span.id === undefined ? anchors.get(start) : undefined;
      const thread: Thread = { id: span.id, resolved: !!span.resolved, anchor: anchor?.start ?? start, start, end };
      threads.push(thread);
      replyTo = span.id !== undefined || anchor?.kind === 'highlight' ? thread : undefined;
    }
  }
  return { threads, ranges };
}

/** The edits that resolve the comment at each of `offsets`, or reopen it
 *  where it's resolved: the comment the offset is in, or else the one on
 *  the text it's in, the innermost of those that overlap. */
export function toggleResolvedEdits(text: string, offsets: readonly number[]): Array<{ start: number; end: number; text: string }> {
  const { threads, ranges } = threadsOf(text);
  const byId = new Map<string, Thread>();
  for (const thread of threads) if (thread.id !== undefined && !byId.has(thread.id)) byId.set(thread.id, thread);
  // The last to start of those that hold the offset is the innermost
  const at = (offset: number): Thread | undefined => {
    const holds = ({ start, end }: { start: number; end: number }) => start <= offset && offset <= end;
    const inside = threads.filter(holds).at(-1);
    if (inside) return inside;
    let best: { start: number; thread: Thread } | undefined;
    const consider = (start: number, thread: Thread | undefined) => {
      if (thread && (!best || start >= best.start)) best = { start, thread };
    };
    for (const range of ranges) if (holds(range)) consider(range.start, byId.get(range.id));
    for (const thread of threads) if (thread.anchor < thread.start && holds({ start: thread.anchor, end: thread.start })) consider(thread.anchor, thread);
    return best?.thread;
  };
  const chosen = new Set(offsets.map(at).filter(thread => thread !== undefined));
  return [...chosen].map(({ start, resolved }) => {
    if (!resolved) return { start, end: start, text: RESOLVED_MARKER };
    // Text {x} before the marker taken out would become one
    const end = start + RESOLVED_MARKER.length;
    const before = start - RESOLVED_MARKER.length;
    return text.startsWith(RESOLVED_MARKER, before) && before >= 0 && !isEscapedAt(text, before)
      ? { start: before, end, text: '\\' + RESOLVED_MARKER } : { start, end, text: '' };
  });
}

/** Resolve or reopen the comment at each cursor */
export async function toggleResolved({ window, Range }: Pick<typeof vscode, 'window' | 'Range'>): Promise<void> {
  const editor = window.activeTextEditor;
  if (!editor) return;
  const { document } = editor;
  const edits = toggleResolvedEdits(document.getText(), editor.selections.map(selection => document.offsetAt(selection.active)));
  if (edits.length === 0) {
    window.showInformationMessage('Put the cursor in a comment, or in the text it’s on, to resolve or reopen it.');
    return;
  }
  await editor.edit(builder => {
    for (const { start, end, text } of edits) builder.replace(new Range(document.positionAt(start), document.positionAt(end)), text);
  });
}
