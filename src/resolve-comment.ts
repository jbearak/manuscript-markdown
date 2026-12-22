import type * as vscode from 'vscode';
import { RESOLVED_MARKER } from './critic-markup';
import { maskFrontmatter } from './frontmatter';
import type { CriticSpan } from './inline-syntax';
import { codeOutsideComments, readDocumentParts } from './lsp/notes-as-text';

/** A comment with its replies. `start` is its opener's offset, or its {x}'s
 *  where it's resolved, and `end` is past its last reply. `anchor` is where
 *  the highlight or change right before it starts, or `start` for none. */
interface Thread { id?: string; resolved: boolean; anchor: number; start: number; end: number }

/** The comment threads of the Markdown and the ranges of those with an ID,
 *  in the document and in its notes, but not those in code */
function threadsOf(text: string): { threads: Thread[]; ranges: Array<{ id: string; start: number; end: number }> } {
  const spans: Array<{ span: CriticSpan; start: number; end: number }> = [];
  readDocumentParts(maskFrontmatter(text), (source, offset, inNote) => {
    codeOutsideComments(source, (span, at) => spans.push({ span, start: offset(at), end: offset(span.end) }), inNote);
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
  return [...chosen].map(({ start, resolved }) => resolved
    ? { start, end: start + RESOLVED_MARKER.length, text: '' }
    : { start, end: start, text: RESOLVED_MARKER });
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
