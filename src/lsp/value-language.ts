// The editor's view of values' shortcodes, {{< var key >}} and
// {{< cell Sheet.B2 >}}: the keys to
// complete, what a shortcode shows on hover, where its key is defined, and
// the problems export would warn of. What a key shows and each warning's
// text come from values.ts, as the preview and export read them; where a
// shortcode is, from scanValues (crossref-language.ts), as the preview's
// parser reads it. The completion context alone is read here, as the auto
// suggest policy (auto-suggest.ts) loads with the extension and asks it on
// each keystroke.
import { frontmatterRange } from '../frontmatter';
import { shownValue, valueFilesOf, valueOf, valueSourceOf, type ValueSet } from '../values';
import type { ValueShortcode } from '../inline-syntax';
import type { ValueUsage } from './crossref-language';

/** The most keys one completion lists, filtered by what's typed, so a large
 *  values file doesn't send them all on each keystroke; past it the list
 *  is incomplete, and VS Code asks again as more is typed */
export const MAX_VALUE_COMPLETIONS = 500;

/** Where a key completes at `offset`: after `{{<`, `var` or `cell`
 *  (`shortcode`) and a space on its line, and what's typed of the key so
 *  far, `prefix`, from `replaceStart` */
export interface ValueCompletionContext {
	shortcode: ValueShortcode;
	replaceStart: number;
	prefix: string;
}

// A shortcode's start to a key typed so far at the end of the text before
// the cursor, on one line, as valueSpanAt reads keys (letters, digits,
// _ . -) and the spaces or tabs between
const VALUE_COMPLETION_RE = /\{\{<[ \t]*(var|cell)[ \t]+([A-Za-z0-9_.-]*)$/;

/** The most characters before the cursor read for a completion's context,
 *  as a key and the shortcode's start before it are on its line */
const MAX_CONTEXT = 400;

export function getValueCompletionContext(text: string, offset: number): ValueCompletionContext | undefined {
	if (offset < 0 || offset > text.length) return undefined;
	const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
	const before = text.slice(Math.max(lineStart, offset - MAX_CONTEXT), offset);
	const match = VALUE_COMPLETION_RE.exec(before);
	if (!match) return undefined;
	return { shortcode: match[1] as ValueShortcode, replaceStart: offset - match[2].length, prefix: match[2] };
}

/** A key to complete, with what it shows and where its file gives it */
export interface ValueCompletion {
	key: string;
	/** What it shows, with the document's number settings */
	shown: string | undefined;
	/** Its file's name and line, from 1, as `results.json:12` */
	where: string | undefined;
}

/** The keys of `set` that start with `prefix`, in their files' order, at
 *  most MAX_VALUE_COMPLETIONS, and whether there were more: a `cell`
 *  shortcode's cells, by address, without regard to case, as Excel reads
 *  them, or a `var` shortcode's keys */
export function valueCompletions(set: ValueSet, prefix: string, shortcode: ValueShortcode = 'var'): { items: ValueCompletion[]; incomplete: boolean } {
	const items: ValueCompletion[] = [];
	const lower = prefix.toLowerCase();
	const keys = shortcode === 'cell' ? (function* () { for (const cell of set.cells.values()) yield cell.key; })() : set.values.keys();
	for (const key of keys) {
		if (shortcode === 'cell' ? !key.toLowerCase().startsWith(lower) : !key.startsWith(prefix)) continue;
		if (items.length === MAX_VALUE_COMPLETIONS) return { items, incomplete: true };
		items.push({ key, shown: shownValue(set, key, {}, shortcode).text, where: whereOf(set, key, shortcode) });
	}
	return { items, incomplete: false };
}

/** Where a key's value comes from: its file's name and line, from 1, or
 *  a workbook's and its cell */
function whereOf(set: ValueSet, key: string, shortcode: ValueShortcode): string | undefined {
	const source = valueSourceOf(set, key, shortcode);
	return source && fileName(source.file) + (source.cell ? ', ' + source.cell : ':' + (source.line + 1));
}

function fileName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** The usage of `usages` whose shortcode holds `offset`, from its first {
 *  to just past its last }: of two side by side, the one that starts there */
export function valueUsageAt(usages: readonly ValueUsage[], offset: number): ValueUsage | undefined {
	return usages.find(usage => offset >= usage.start && offset < usage.end) ?? usages.find(usage => offset === usage.end);
}

/** A hover's Markdown for `usage`: what it shows, or why it shows its
 *  shortcode, and the file and line its key comes from */
export function valueHoverMarkdown(set: ValueSet, usage: ValueUsage): string {
	const { text, warning } = shownValue(set, usage.key, usage.options, usage.shortcode);
	const lines: string[] = [];
	if (text !== undefined) lines.push('**' + escapeMarkdown(text === '' ? '(empty text)' : text) + '**');
	const message = warning ?? (text === undefined ? missingMessage(set, usage.key, usage.shortcode) : undefined);
	if (message) lines.push(message);
	const where = whereOf(set, usage.key, usage.shortcode);
	if (where) lines.push('`' + usage.key + '` from ' + escapeMarkdown(where));
	return lines.join('\n\n');
}

function missingMessage(set: ValueSet, key: string, shortcode: ValueShortcode): string {
	const what = shortcode === 'cell' ? 'Cell `' : 'Value `';
	return valueOf(set, key, shortcode)
		? what + key + '` is empty in its file, so it shows its shortcode.'
		: what + key + '` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.';
}

function escapeMarkdown(text: string): string {
	return text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');
}

/** A problem to show at `start`..`end` of the document's text */
export interface ValueProblem {
	start: number;
	end: number;
	message: string;
	/** A key that isn't given, which export writes as its shortcode */
	severity: 'warning' | 'information';
}

/**
 * The problems export warns of in the document `text`, whose values are
 * `set` and whose shortcodes are `usages`: a key no file gives, or one its
 * file gives as empty (null), at its shortcode, an option that doesn't
 * apply, and each of the set's own warnings (a file not found or not read,
 * a key given twice, a number setting not known) at frontmatter's
 * `values:` key. `listed` is whether the document, or the one it's a
 * section of, lists files, without which no key is checked, since a
 * section's parent may give them.
 */
export function findValueProblems(text: string, set: ValueSet, usages: readonly ValueUsage[], listed: boolean): ValueProblem[] {
	const problems: ValueProblem[] = [];
	if (listed) {
		for (const usage of usages) {
			const { text: shown, warning } = shownValue(set, usage.key, usage.options, usage.shortcode);
			const message = warning ?? (shown === undefined ? missingMessage(set, usage.key, usage.shortcode) : undefined);
			if (message) problems.push({ start: usage.start, end: usage.end, message, severity: 'warning' });
		}
	}
	// Not a decimal mark or grouping not known, which frontmatter's own
	// checks show at its value (see value-decimal-mark in frontmatter-language.ts)
	const warnings = set.warnings.filter(warning => !/^value-(?:decimal-mark|digit-grouping) must be /.test(warning));
	if (warnings.length > 0) {
		const at = frontmatterKeyRange(text);
		if (at) for (const warning of warnings) problems.push({ ...at, message: warning, severity: 'warning' });
	}
	return problems;
}

/** Where frontmatter's `values:` key is written, or its first value-*
 *  setting's, where the document lists no files */
function frontmatterKeyRange(text: string): { start: number; end: number } | undefined {
	const range = frontmatterRange(text);
	if (!range) return undefined;
	const match = /^(values|value-digits|value-decimal-mark|value-digit-grouping):/m.exec(text.slice(range.yamlStart, range.closingStart));
	return match ? { start: range.yamlStart + match.index, end: range.yamlStart + match.index + match[1].length } : undefined;
}

/** Whether `text`'s frontmatter lists values files */
export function listsValueFiles(text: string): boolean {
	return valueFilesOf(text).length > 0;
}
