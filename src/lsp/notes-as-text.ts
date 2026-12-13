import { computeLineStarts, computeMarkdownRegions, mergeRegions, type CodeRegion } from '../code-regions';
import { criticSpanAt, type CriticSpan } from '../inline-syntax';
import { extractFootnoteDefinitions } from '../md-to-docx-parse';
import { normalizeNewlines, splitLinesKeepingOffsets } from '../newlines';

/**
 * Read the blocks of each note from column zero, as export does. A fence
 * can start on the definition line and ends at the latest with its note
 * (CommonMark §§4.4–4.5). Mask code before replacing the label and indent
 * with no-break spaces, which would make a fence ordinary paragraph text.
 * For reference lookups, also mask HTML blocks (CommonMark §4.6).
 * The padding would turn a note's <pre> or table into inline Markdown.
 * Change navigation still needs to see HTML comments.
 * Keep every line's length, including the CR of CRLF.
 */
export function notesAsText(text: string, { code, skipHtml }: { code?: CodeRegion[]; skipHtml?: boolean } = {}): string {
	if (!/^\[\^[a-zA-Z0-9_-]+\]:/m.test(text)) return text;
	const lines = splitLinesKeepingOffsets(text);
	const offsets = code && computeLineStarts(text);
	extractFootnoteDefinitions(normalizeNewlines(text), (label, body, first) => {
		const regions = /\n|^[ \t]|~~~|```/.test(body) || (skipHtml && body.includes('<'))
			? computeMarkdownRegions(body, { inlineCode: false, html: 'all', exportQuotes: true })
			: undefined;
		const blocks = skipHtml && regions?.htmlRegions.length
			? mergeRegions([...regions.blockCodeRegions, ...regions.htmlRegions])
			: regions?.blockCodeRegions ?? [];
		let block = 0;
		let at = 0;
		let line = first;
		for (const row of body.split('\n')) {
			while (block < blocks.length && blocks[block].end <= at) block++;
			const source = lines[line];
			if (block < blocks.length && blocks[block].start <= at) {
				const width = source.length - (source.endsWith('\r') ? 1 : 0);
				if (code && offsets && width) code.push({ start: offsets[line], end: offsets[line] + width });
				lines[line] = ' '.repeat(width) + source.slice(width);
			} else if (line === first) {
				const length = label.length + 4; // [^label]:
				lines[line] = '\u00A0'.repeat(length) + source.slice(length);
			} else if (lines[line - 1].trim() === '') {
				// Leave the line's own indentation before the note's.
				const indent = /^(?: {4}|\t)/.exec(source);
				if (indent) {
					const rest = source.slice(indent[0].length);
					const own = /^[ \t]*/.exec(rest)![0];
					lines[line] = own + '\u00A0'.repeat(indent[0].length) + rest.slice(own.length);
				}
			}
			at += row.length + 1;
			line++;
		}
	});
	return lines.join('\n');
}

// Whichever opens first wins. A code span can quote comment markers, and
// a complete comment (including its replies) can quote unmatched backticks.
// Code stays within a block or pipe cell (CommonMark §§3.1, 6.1 and GFM §4.10).
export function codeOutsideComments(src: string, visit?: (span: CriticSpan, at: number) => void): CodeRegion[] {
	if (!visit && (!src.includes('`') || !src.includes('<<}'))) {
		return computeMarkdownRegions(src, { inlineBlocks: 'separate' }).codeRegions;
	}
	const state = { src, posMax: src.length };
	return computeMarkdownRegions(src, {
		inlineBlocks: 'separate',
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
	const regions = codeOutsideComments(notesAsText(text, { code: blocks }));
	return blocks.length ? mergeRegions([...regions, ...blocks]) : regions;
}
