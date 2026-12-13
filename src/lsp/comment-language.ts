import { computeMarkdownRegions, mergeRegions } from '../code-regions';
import { criticCloserSearch } from '../critic-markup';
import { maskFrontmatter } from '../frontmatter';
import { criticSpanAt } from '../inline-syntax';
import { LruCache } from '../lru-cache';
import { notesAsText } from './notes-as-text';

interface Comments {
	bodies: Array<{ id: string; start: number; end: number }>;
	ranges: Map<string, { start: number; end?: number }>;
}

// Keep positions, not copies of the text in potentially overlapping
// ranges. Editing changes the key. Switching manuscripts can reuse it.
const recent = new LruCache<string, Comments>(4);

// Whichever opens first wins. A code span can quote comment markers, and
// a complete comment (including its replies) can quote unmatched backticks.
function codeOutsideComments(src: string, comments?: Comments) {
	const state = { src, posMax: src.length };
	return computeMarkdownRegions(src, {
		inlineBlocks: 'separate',
		onInlineMarker(at) {
			const span = criticSpanAt(state, at);
			if (span?.kind === 'comment') {
				if (span.id) comments?.bodies.push({ id: span.id, start: at, end: span.end });
				return span.end;
			}
			if (!comments) return;
			if (span?.kind === 'range_start') {
				if (!comments.ranges.has(span.id)) comments.ranges.set(span.id, { start: span.end });
			} else if (span?.kind === 'range_end') {
				const range = comments.ranges.get(span.id);
				if (range) range.end ??= at;
			}
		},
	}).codeRegions;
}

function commentsOf(text: string): Comments {
	const cached = recent.get(text);
	if (cached) return cached;
	const comments: Comments = { bodies: [], ranges: new Map() };
	if (text.includes('{#')) codeOutsideComments(notesAsText(maskFrontmatter(text)), comments);
	recent.set(text, comments);
	return comments;
}

/** The disjoint comment bodies are in source order, including their delimiters. */
export function findCommentIdAtOffset(text: string, offset: number): string | undefined {
	const { bodies } = commentsOf(text);
	let lo = 0, hi = bodies.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (bodies[mid].end <= offset) lo = mid + 1;
		else hi = mid;
	}
	const body = bodies[lo];
	return body && body.start <= offset ? body.id : undefined;
}

/** The text from the first start marker to the first matching end after it. */
export function findRangeTextForId(text: string, id: string): string | undefined {
	const range = commentsOf(text).ranges.get(id);
	return range?.end === undefined ? undefined : text.slice(range.start, range.end);
}

/**
 * Remove complete plain and ID-based comment blocks, including nested replies.
 * Unmatched openers are preserved without preventing later complete blocks from being removed.
 */
function stripCommentBlocks(text: string): string {
	// The matching <<} of each comment, found for all at once in the text, as
	// each unclosed one searched the rest of it. The search goes on after a
	// comment's <<}, and the text kept between comments is joined once at
	// the end, as cutting each out of the whole made it again for each
	const closers = criticCloserSearch(text);
	const kept: string[] = [];
	let from = 0;
	const openRe = /\{(?:>>|#[a-zA-Z0-9_-]+>>)/g;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(text)) !== null) {
		const close = closers.matching(match.index + match[0].length);
		if (close === -1) continue;
		kept.push(text.slice(from, match.index));
		from = openRe.lastIndex = close + 3;
	}
	kept.push(text.slice(from));
	return kept.join('');
}

export function hoverText(text: string): string {
	if (!text.includes('{')) return text.trim();
	// Code is literal (CommonMark §§4.4, 4.5, 6.1). Keep its place while
	// removing markup that can span it, including whole comment bodies.
	const code = mergeRegions(codeOutsideComments(text));
	if (!code.length) return stripCriticMarkup(text);
	const parts: string[] = [];
	let from = 0;
	// No CriticMarkup delimiter can consume the dot of an escaped NUL.
	const prose = (end: number) => text.slice(from, end).replaceAll('\0', '\0.');
	for (const [i, { start, end }] of code.entries()) {
		parts.push(prose(start), '\0' + i + ':');
		from = end;
	}
	parts.push(prose(text.length));
	return stripCriticMarkup(parts.join('')).replace(/\0(?:\.|(\d+):)/g, (_, id: string | undefined) => {
		if (id === undefined) return '\0';
		const { start, end } = code[Number(id)];
		return text.slice(start, end);
	}).trim();
}

/**
 * Strip all CriticMarkup tags from text.
 * Complete comment bodies are removed entirely; other delimiters are unwrapped (content kept).
 */
export function stripCriticMarkup(text: string): string {
	let result = stripCommentBlocks(text);
	// Remove ID range markers
	result = result.replace(/\{#[a-zA-Z0-9_-]+\}/g, '');
	result = result.replace(/\{\/[a-zA-Z0-9_-]+\}/g, '');
	// Unwrap highlight delimiters (keep content)
	result = unwrapSpans(result, '{==', '==}');
	// Unwrap addition delimiters (keep content)
	result = unwrapSpans(result, '{++', '++}');
	// Unwrap deletion delimiters (keep content)
	result = unwrapSpans(result, '{--', '--}');
	// Unwrap substitution (keep content)
	result = unwrapSpans(result, '{~~', '~~}');
	return result.trim();
}

/**
 * `text` with each span from `open` to the first `close` after it unwrapped,
 * its content kept, as a lazy regex from one to the other replaced with its
 * content does. An opener with no closer after it has none after any later
 * opener either, so the search ends there, where the regex searched the rest
 * of the text again from each later opener.
 */
function unwrapSpans(text: string, open: string, close: string): string {
	const parts: string[] = [];
	let from = 0;
	for (let at = text.indexOf(open); at !== -1; at = text.indexOf(open, from)) {
		const end = text.indexOf(close, at + open.length);
		if (end === -1) break;
		parts.push(text.slice(from, at), text.slice(at + open.length, end));
		from = end + close.length;
	}
	parts.push(text.slice(from));
	return parts.join('');
}
