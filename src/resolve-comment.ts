import type * as vscode from 'vscode';
import { computeMarkdownRegions } from './code-regions';
import { RESOLVED_MARKER } from './critic-markup';
import { maskFrontmatter } from './frontmatter';
import { commentEnds } from './inline-html-comments';
import { type CriticSpan, criticSpanAt } from './inline-syntax';
import { readDocumentParts } from './lsp/notes-as-text';
import { isEscapedAt } from './math-delimiters';
import { type MdRun, type MdToken, parseMd } from './md-to-docx-parse';

/** A comment with its replies. `start` is its opener's offset, or its {x}'s
 *  where it's resolved, `contentStart` its text's, and `end` is past its last reply. `anchor` is where
 *  the highlight or change right before it starts, or `start` for none. */
interface Thread { id?: string; resolved: boolean; anchor: number; start: number; contentStart: number; end: number }

/** Whether export reads each of `threads` as a comment, and not as an
 *  equation's, where a {x} is LaTeX, or as raw HTML's text. A character no
 *  text has takes the place of the first of each one's text, so a grid
 *  table's lines keep their widths, and the comments of export's parse are
 *  searched for it. */
function readByExport(text: string, threads: readonly Thread[]): Thread[] {
  if (threads.length === 0) return [];
  const probes = new Map<string, Thread>();
  let code = 0xE800;
  let probed = '';
  let from = 0;
  for (const thread of [...threads].sort((a, b) => a.start - b.start)) {
    while (code < 0xF8FF && text.includes(String.fromCharCode(code))) code++;
    if (code >= 0xF8FF) break;
    const probe = String.fromCharCode(code++);
    probes.set(probe, thread);
    probed += text.slice(from, thread.contentStart) + probe;
    from = thread.contentStart + (/[\w@]/.test(text[thread.contentStart]) ? 1 : 0);
  }
  probed += text.slice(from);
  const read = new Set<Thread>();
  const visitRuns = (runs: readonly MdRun[] | undefined) => {
    for (const run of runs ?? []) {
      if (run.type === 'critic_comment' && !run.inEquation || run.type === 'comment_body_with_id') {
        for (const character of (run.author ?? '') + (run.commentText ?? '')) {
          const thread = probes.get(character);
          if (thread) read.add(thread);
        }
      }
      visitRuns(run.innerRuns);
      visitRuns(run.oldRuns);
      visitRuns(run.newRuns);
    }
  };
  const visit = (tokens: readonly MdToken[]) => {
    for (const token of tokens) {
      visitRuns(token.runs);
      for (const row of token.rows ?? []) for (const cell of row.cells) visitRuns(cell.runs);
    }
  };
  readDocumentParts(maskFrontmatter(probed), (source, _, inNote) => {
    if ([...probes.keys()].some(probe => source.includes(probe))) visit(parseMd(source, undefined, false, undefined, undefined, undefined, inNote));
  });
  return threads.filter(thread => read.has(thread));
}

/** The comment threads of the Markdown and the ranges of those with an ID,
 *  in the document and in its notes, but not those in code or an HTML comment */
function threadsOf(text: string): { threads: Thread[]; ranges: Array<{ id: string; start: number; end: number }> } {
  const spans: Array<{ span: CriticSpan; start: number; contentStart: number; end: number; blockEnd: number }> = [];
  readDocumentParts(maskFrontmatter(text), (source, offset, inNote) => {
    const state = { src: source, posMax: source.length };
    let htmlEnds: Int32Array | undefined;
    computeMarkdownRegions(source, {
      html: 'all', inlineBlocks: 'separate', exportQuotes: inNote,
      onInlineMarker(at, block) {
        if (!block) return;
        if (source[at] === '<') {
          // An HTML comment hides the syntax in it
          if (!source.startsWith('<!--', at) || /^<!---?>/.test(source.slice(at, at + 6))) return;
          const close = (htmlEnds ??= commentEnds(source))[at + 4];
          return close < 0 || close + 3 > block.end ? undefined : close + 3;
        }
        const span = criticSpanAt(state, at);
        if (!span) return;
        spans.push({ span, start: offset(at), end: offset(span.end), contentStart: span.kind === 'comment' ? offset(span.contentStart) : -1, blockEnd: offset(block.end) });
        return span.kind === 'comment' ? span.end : undefined;
      },
    });
  });
  spans.sort((a, b) => a.start - b.start);
  const threads: Thread[] = [];
  const ranges: Array<{ id: string; start: number; end: number }> = [];
  const open = new Map<string, { start: number; blockEnd: number }>();
  // The spans a comment can go on, by their end
  const anchors = new Map<number, { start: number; kind: string }>();
  // The last thread, while a comment right after it is its reply, as export
  // reads one after a highlight's comment or an ID's body
  let replyTo: Thread | undefined;
  for (const { span, start, contentStart, end, blockEnd } of spans) {
    if (span.kind === 'range_start') {
      if (!open.has(span.id)) open.set(span.id, { start, blockEnd });
    } else if (span.kind === 'range_end') {
      const from = open.get(span.id);
      if (from !== undefined) ranges.push({ id: span.id, start: from.start, end });
      open.delete(span.id);
    } else if (span.kind !== 'comment') {
      anchors.set(end, { start, kind: span.kind });
    } else if (replyTo?.end === start && span.id === undefined) {
      replyTo.end = end;
    } else {
      const anchor = span.id === undefined ? anchors.get(start) : undefined;
      const thread: Thread = { id: span.id, resolved: !!span.resolved, anchor: anchor?.start ?? start, start, contentStart, end };
      threads.push(thread);
      replyTo = span.id !== undefined || anchor?.kind === 'highlight' ? thread : undefined;
    }
  }
  // One with no end ends with its paragraph, as in export
  for (const [id, { start, blockEnd }] of open) ranges.push({ id, start, end: blockEnd });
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
  return readByExport(text, [...chosen]).map(({ start, resolved }) => {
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
