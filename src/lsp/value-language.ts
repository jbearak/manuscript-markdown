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
import { placeInFile, resolveValue, rowExample, unreadValuesWarning, valueFilesOf, type ValueSet, type ValueSource } from '../values';
import { rowFor } from '../value-intervals';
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
	option?: string;
	key?: string;
	est?: string;
}

// A shortcode's start to a key typed so far at the end of the text before
// the cursor, on one line, as valueSpanAt reads keys (letters, digits,
// _ . -) and the spaces or tabs between
const VALUE_COMPLETION_RE = /\{\{<[ \t]*(var|cell)[ \t]+([A-Za-z0-9_.-]*)$/;

/** The most characters on either side of the cursor read for a completion's context,
 *  as a key and the shortcode's start before it are on its line */
const MAX_CONTEXT = 400;

export function getValueCompletionContext(text: string, offset: number): ValueCompletionContext | undefined {
	if (offset < 0 || offset > text.length) return undefined;
	const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
	const before = text.slice(Math.max(lineStart, offset - MAX_CONTEXT), offset);
	const match = VALUE_COMPLETION_RE.exec(before);
	if (!match) {
		const option = /\{\{<[ \t]*(var|cell)[ \t]+([\w.-]+)(?:[ \t]+[\w.-]+=[\w.-]+)*[ \t]+(format|est|lo|hi|ci)=([\w.-]*)$/.exec(before);
		if (!option) return undefined;
		// A direction is relative to est= even when it follows ci=. Read
		// only the rest of this value and the options immediately after it.
		const after = option[3] === 'ci' ? /^[\w.-]*(?:[ \t]+[\w.-]+=[\w.-]+)*/.exec(text.slice(offset, offset + MAX_CONTEXT))![0] : '';
		const est = /[ \t]est=([\w.-]+)/.exec(option[0] + after)?.[1];
		return { shortcode: option[1] as ValueShortcode, key: option[2], option: option[3], prefix: option[4], replaceStart: offset - option[4].length, ...(est ? { est } : {}) };
	}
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
export function valueCompletions(set: ValueSet, prefix: string, shortcode: ValueShortcode = 'var', context?: ValueCompletionContext): { items: ValueCompletion[]; incomplete: boolean } {
	const items: ValueCompletion[] = [];
	const lower = prefix.toLowerCase();
	function* suggestions(): Generator<ValueCompletion> {
		if (context?.option === 'ci' && context.key) {
			const row = shortcode === 'var' ? rowFor(set, context.key) : undefined;
			for (const key of ['left', 'right']) {
				if (!key.startsWith(prefix) || row?.fields.has(key)) continue;
				const result = resolveValue(set, context.key, { format: 'ci', ci: key, ...(context.est ? { est: context.est } : {}) }, shortcode);
				const part = result.parts.get('lo') ?? result.parts.get('hi');
				if (part && result.text !== undefined) yield { key, shown: result.text, where: whereOf(part.source) };
			}
		}
		if (context?.option === 'format') {
			for (const [key, template] of set.templates) if (key.startsWith(prefix)) yield { key, shown: template.text, where: undefined };
		} else if (shortcode === 'cell') {
			const origin = context?.key && set.cells.get(context.key.toLowerCase());
			const sheet = origin && origin.key.slice(0, origin.key.lastIndexOf('.') + 1);
			// By each cell's key, lowercased, before its cell, so a large table
			// makes no cell it won't suggest (see LazyMap): the typed text after
			// the origin's prefix, or after its sheet's for a sheet's address
			const starts = origin
				? [origin.prefix.toLowerCase() + lower, ...(sheet && sheet !== origin.prefix ? [sheet.toLowerCase() + lower] : [])]
				: [lower];
			for (const lowerKey of set.cells.keys()) {
				if (!starts.some(start => lowerKey.startsWith(start))) continue;
				const cell = set.cells.get(lowerKey)!;
				if (origin && (cell.prefix !== origin.prefix || cell.source.file !== origin.source.file)) continue;
				// A bare mapping is local to the origin sheet. Keep qualified
				// suggestions for every sheet with the same file and prefix.
				if (origin && sheet && sheet !== origin.prefix) {
					if (cell.key.startsWith(sheet)) {
						const address = cell.key.slice(sheet.length);
						if (!address.includes('.') && address.toLowerCase().startsWith(lower)) {
							yield { key: address, shown: resolveValue(set, cell.key, {}, shortcode).text, where: whereOf(cell.source) };
						}
					}
					if (!cell.key.slice(origin.prefix.length).includes('.')) continue;
				}
				const key = origin ? cell.key.slice(origin.prefix.length) : cell.key;
				if (key.toLowerCase().startsWith(lower)) yield { key, shown: resolveValue(set, cell.key, {}, shortcode).text, where: whereOf(cell.source) };
			}
		} else if (context?.option) {
			const row = rowFor(set, context.key!);
			if (row) for (const [key, field] of row.fields) {
				if (key.startsWith(prefix) && !field.duplicate) yield { key, shown: field.value.kind === 'missing' ? undefined : field.value.text, where: whereOf({ ...field, file: row.file }) };
			}
		} else {
			for (const key of set.values.keys()) {
				if (!key.startsWith(prefix)) continue;
				const { text, source } = resolveValue(set, key, {});
				const example = set.rows.has(key) && resolveValue(set, key, { format: 'est-ci' });
				if (example && example.text !== undefined) yield { key, shown: 'format=est-ci → ' + example.text, where: whereOf(example.source) };
				else yield { key, shown: text, where: whereOf(source) };
			}
			for (const key of set.rows.keys()) {
				if (!key.startsWith(prefix) || set.values.has(key)) continue;
				const example = rowExample(set, key);
				if (example) yield { key, shown: 'format=' + example.format + ' → ' + example.text, where: whereOf(example.source) };
			}
		}
	}
	for (const item of suggestions()) {
		if (items.length === MAX_VALUE_COMPLETIONS) return { items, incomplete: true };
		items.push(item);
	}
	return { items, incomplete: false };
}

function whereOf(source?: ValueSource): string | undefined {
	return source && fileName(source.file) + placeInFile(source);
}

function fileName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** The usage of `usages` whose shortcode holds `offset`, from its first {
 *  to just past its last }: of two side by side, the one that starts there */
export function valueUsageAt(usages: readonly ValueUsage[], offset: number): ValueUsage | undefined {
	const read = usages.filter(usage => !usage.problem);
	return read.find(usage => offset >= usage.start && offset < usage.end) ?? read.find(usage => offset === usage.end);
}

/** A hover's Markdown for `usage`: what it shows, or why it shows its
 *  shortcode, and the file and line its key comes from */
export function valueHoverMarkdown(set: ValueSet, usage: ValueUsage): string {
	const { text, warnings, template, parts, source, missing, unread } = resolveValue(set, usage.key, usage.options, usage.shortcode);
	const lines: string[] = [];
	if (text !== undefined) lines.push('**' + escapeMarkdown(text === '' ? '(empty text)' : text) + '**');
	if (unread) lines.push(unread.message);
	if (warnings.length) lines.push(warnings.map(message => template && !missing ? escapeMarkdown(message) : message).join(' '));
	const where = whereOf(source);
	if (where) lines.push('`' + usage.key + '` from ' + escapeMarkdown(where));
	if (template) lines.push(escapeMarkdown(template));
	for (const [role, part] of parts) lines.push('`' + role + '` from `' + part.name + '` in ' + escapeMarkdown(whereOf(part.source)!));
	return lines.join('\n\n');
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
	fix?: string;
	/** The quick fix's title, where it isn't quoting a template */
	fixTitle?: string;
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
export function findValueProblems(text: string, set: ValueSet, usages: readonly ValueUsage[], listed: boolean, own = !listed || listsValueFiles(text)): ValueProblem[] {
	const problems: ValueProblem[] = [];
	// Text nearly a shortcode, whether or not the document lists files
	for (const usage of usages) {
		if (usage.problem) problems.push({ start: usage.start, end: usage.end, message: usage.problem, severity: 'warning', ...(usage.fix ? { fix: usage.fix, fixTitle: 'Change to ' + usage.fix } : {}) });
	}
	if (listed) {
		// One problem for all that may be in a file that couldn't be read, at
		// the first, as the file's own is at the paper's `values:`
		let first: ValueUsage | undefined;
		const maybeUnread: NonNullable<ReturnType<typeof resolveValue>['unread']>[] = [];
		for (const usage of usages) {
			if (usage.problem) continue;
			const { warnings, unread } = resolveValue(set, usage.key, usage.options, usage.shortcode);
			if (unread) {
				first ??= usage;
				maybeUnread.push(unread);
			}
			if (warnings.length) problems.push({ start: usage.start, end: usage.end, message: warnings.join(' '), severity: 'warning' });
		}
		if (first) problems.push({ start: first.start, end: first.end, message: unreadValuesWarning(maybeUnread), severity: 'warning' });
	}
	// Not a decimal mark or grouping not known, which frontmatter's own
	// checks show at its value (see value-decimal-mark in frontmatter-language.ts)
	const placed = new Set(set.issues.map(issue => issue.message));
	// An included section can inherit its parent's set. Never place a
	// diagnostic or a quote edit at a parent offset in the section.
	if (!own) return problems;
	if (set.issues.length && frontmatterRange(text)) {
		const starts = [0];
		for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
		for (const { line, message, fix } of set.issues) {
			const start = starts[line];
			if (start === undefined) continue;
			const end = start + text.slice(start, starts[line + 1]).replace(/[\r\n]+$/, '').length;
			problems.push({ start, end, message, severity: 'warning', fix });
		}
	}
	const warnings = set.warnings.filter(warning => !placed.has(warning) && !/^value-(?:decimal-mark|digit-grouping) must be /.test(warning));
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
	const match = /^(values|value-digits|value-decimal-mark|value-digit-grouping|value-strict|value-leading-zero|value-minus-sign|value-rounding):/m.exec(text.slice(range.yamlStart, range.closingStart));
	return match ? { start: range.yamlStart + match.index, end: range.yamlStart + match.index + match[1].length } : undefined;
}

/** Whether `text`'s frontmatter lists values files */
export function listsValueFiles(text: string): boolean {
	return valueFilesOf(text).length > 0;
}
