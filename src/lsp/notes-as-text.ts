import { computeLineStarts, computeMarkdownRegions, type CodeRegion } from '../code-regions';
import { criticSpanAt, type CriticSpan } from '../inline-syntax';
import { extractFootnoteDefinitions } from '../md-to-docx-parse';
import { normalizeNewlines } from '../newlines';

type PartReader = (source: string, offset: (at: number) => number, inNote: boolean) => void;

/** Read the body first (it supplies link definitions), then each note
 * separately, including earlier copies of a repeated definition while
 * editing. Map offsets back past CRLF and the label or continuation
 * indent removed by export's reader (CommonMark §§2.1, 4.4–4.7, 6.1). */
export function readDocumentParts(text: string, read: PartReader): void {
	if (!/^\[\^[a-zA-Z0-9_-]+\]:/m.test(text)) return read(text, at => at, false);
	const written = normalizeNewlines(text);
	const notes: { body: string; first: number }[] = [];
	const { cleaned, lines } = extractFootnoteDefinitions(written, (_, body, first) => notes.push({ body, first }));
	if (!notes.length) return read(text, at => at, false);
	const starts = computeLineStarts(text);
	const rows = written.split('\n');
	const part = (source: string, original: (line: number) => number, inNote: boolean) => {
		const local = computeLineStarts(source);
		read(source, at => {
			let lo = 0, hi = local.length;
			while (lo + 1 < hi) {
				const mid = (lo + hi) >>> 1;
				if (local[mid] <= at) lo = mid;
				else hi = mid;
			}
			const line = original(lo);
			const length = (local[lo + 1] ?? source.length + 1) - local[lo] - 1;
			const indent = inNote ? rows[line].length - length : 0;
			return starts[line] + indent + at - local[lo];
		}, inNote);
	};
	part(cleaned, line => lines[line], false);
	for (const { body, first } of notes) part(body, line => first + line, true);
}

// A note can override a document link. Never copy all of a manuscript's
// definitions into every note (CommonMark §§4.7, 6.3).
export function noteLinks(local?: Record<string, unknown>, document?: Record<string, unknown>) {
	return document && local ? Object.setPrototypeOf(local, document) : local ?? document;
}

// Whichever opens first wins. A code span can quote comment markers, and
// a complete comment (including its replies) can quote unmatched backticks.
// Code stays within a block or pipe cell (CommonMark §§3.1, 6.1 and GFM §4.10).
export function codeOutsideComments(src: string, visit?: (span: CriticSpan, at: number) => void, inNote = false): CodeRegion[] {
	// As export reads a note, a quote ends before an unmarked code
	// block, and a fence inside HTML starts no code block.
	const options = { inlineBlocks: 'separate', html: inNote ? 'all' : undefined, exportQuotes: inNote } as const;
	if (!visit && (!src.includes('`') || !src.includes('<<}'))) {
		return computeMarkdownRegions(src, options).codeRegions;
	}
	const state = { src, posMax: src.length };
	return computeMarkdownRegions(src, {
		...options,
		onInlineMarker(at) {
			const span = criticSpanAt(state, at);
			if (span) visit?.(span, at);
			if (span?.kind === 'comment') return span.end;
		},
	}).codeRegions;
}

/** For completion, navigation and decorations. A note's four-space
 * continuation indent alone doesn't make its prose code. */
export function documentCodeRegions(text: string): CodeRegion[] {
	const blocks: CodeRegion[] = [];
	readDocumentParts(text, (source, offset, inNote) => {
		// A one-line note of plain prose has no code. One whose container
		// (a list item or quote) leads four more spaces or a tab can hold an
		// indented code block (CommonMark example 273), so read that too.
		if (inNote && !/[\n`\t]|^ | {4}|~~~/.test(source)) return;
		for (const { start, end } of codeOutsideComments(source, undefined, inNote)) {
			// Removing a definition can join two lines of one code span.
			// Its source range must leave that definition editable.
			let from = offset(start);
			if (!inNote && source !== text) {
				for (let i = start; i < end; i++) {
					if (source[i] !== '\n') continue;
					const before = offset(i), after = offset(i + 1);
					if (after - before <= 2) continue; // LF or CRLF
					blocks.push({ start: from, end: before });
					from = after;
				}
			}
			blocks.push({ start: from, end: offset(end) });
		}
	});
	return blocks.sort((a, b) => a.start - b.start);
}
