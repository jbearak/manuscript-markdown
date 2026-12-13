/**
 * Pure helper functions for CSL YAML frontmatter language features.
 * Follows the pattern of citekey-language.ts and comment-language.ts.
 */

import { valueBounds } from './frontmatter-value';
import { frontmatterRange } from '../frontmatter';
import { splitLinesKeepingOffsets } from '../newlines';

export interface CslCompletionContext {
	prefix: string;
	valueStart: number;
	valueEnd: number;
}

export interface SuggestTriggerTextChangeLike {
	rangeLength: number;
	text: string;
}
export interface CslFieldInfo {
	value: string;
	valueStart: number;
	valueEnd: number;
}

interface CslLineMatch {
	lineStart: number;
	trimmedLine: string;
	cslPrefixLength: number;
}

/**
 * Find the `csl:` line in YAML frontmatter and return its position info.
 */
function findCslLine(text: string): CslLineMatch | undefined {
	const range = frontmatterRange(text);
	if (!range) return undefined;
	const fmBody = text.slice(range.yamlStart, range.closingStart);
	const lines = splitLinesKeepingOffsets(fmBody);
	let pos = range.yamlStart;
	for (const line of lines) {
		const trimmedLine = line.endsWith('\r') ? line.slice(0, -1) : line;
		const cslMatch = trimmedLine.match(/^csl:[ \t]*/);
		if (cslMatch) {
			return { lineStart: pos, trimmedLine, cslPrefixLength: cslMatch[0].length };
		}
		pos += line.length + 1;
	}
	return undefined;
}

/**
 * Returns true only for direct single-character typing/backspace edits or an
 * inserted line break with optional editor-generated indentation.
 * Used to avoid re-triggering suggestions when completion acceptance replaces text.
 */
export function shouldAutoTriggerSuggestFromChanges(changes: readonly SuggestTriggerTextChangeLike[]): boolean {
	if (changes.length === 0) return false;
	return changes.every(change => {
		const singleCharInsert = change.rangeLength === 0 && change.text.length === 1;
		const lineBreakInsert =
			change.rangeLength === 0 &&
			/^(?:\r\n|\n|\r)[ \t]*$/.test(change.text);
		const singleCharDelete = change.rangeLength === 1 && change.text.length === 0;
		return singleCharInsert || lineBreakInsert || singleCharDelete;
	});
}

/**
 * Detect if the cursor is positioned after `csl:` in YAML frontmatter.
 * Returns context for completions, or undefined if not in a CSL value position.
 *
 * Implementation note: returns valueStart/valueEnd for the full editable value
 * (excluding surrounding quotes) and returns undefined when cursor is in the
 * `csl:` key prefix, so LSP textEdit.range is never inverted.
 */
export function getCslCompletionContext(text: string, offset: number): CslCompletionContext | undefined {
	const cslLine = findCslLine(text);
	if (!cslLine) return undefined;

	const lineEnd = cslLine.lineStart + cslLine.trimmedLine.length;
	if (offset < cslLine.lineStart || offset > lineEnd) return undefined;
	const bounds = valueBounds(text, cslLine.lineStart + cslLine.cslPrefixLength, lineEnd);
	const { valueEnd } = bounds;
	let { valueStart } = bounds;
	// Let typing start a completion after just the opening quote.
	if (!bounds.valueQuote && (text[valueStart] === '"' || text[valueStart] === "'")) valueStart++;
	if (offset < valueStart || offset > valueEnd) return undefined;

	const prefix = text.slice(valueStart, Math.min(offset, valueEnd));

	return { prefix, valueStart, valueEnd };
}

/**
 * Extract the `csl:` field value and its character range from YAML frontmatter.
 */
export function getCslFieldInfo(text: string): CslFieldInfo | undefined {
	const cslLine = findCslLine(text);
	if (!cslLine) return undefined;

	const { valueStart, valueEnd } = valueBounds(text, cslLine.lineStart + cslLine.cslPrefixLength,
		cslLine.lineStart + cslLine.trimmedLine.length);
	const raw = text.slice(valueStart, valueEnd);
	const start = valueEnd - raw.trimStart().length;
	const value = raw.trim();
	return { value, valueStart: start, valueEnd: start + value.length };
}
