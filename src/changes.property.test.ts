// Feature: lsp-performance-phase2, Property 6: Navigation cache correctness and idempotence

import { describe, test, expect } from 'bun:test';
import fc from 'fast-check';
import { findRangeTextForId } from './lsp/comment-language';
import { getCompletionContextAtOffset } from './lsp/citekey-language';
import { getCrossRefCompletionContext } from './lsp/crossref-language';
import { editorDecorations } from './highlight-colors';
import { documentCodeRegions } from './lsp/notes-as-text';
import { changeCommands } from './changes';
import { navigationMatches } from './navigation-matches';
import { blankCodeRegions, overlapsCodeRegion } from './code-regions';

let comparisons = 0;
class Position {
	constructor(readonly offset: number) {}
	compareTo(other: Position) { comparisons++; return this.offset - other.offset; }
}
class Range {
	constructor(readonly start: Position, readonly end: Position = start) {}
	get isEmpty() { return this.start.offset === this.end.offset; }
}
const window: { activeTextEditor?: unknown } = {};
const { getAllMatches, next, prev } = changeCommands({ window, Range, Selection: Range } as never);

function open(text: string, uri = 'file:///paper.md', version = 1) {
	const document = { uri, version, text, reads: 0, getText() { this.reads++; return this.text; },
		positionAt: (offset: number) => new Position(offset) };
	const editor = { document, selection: new Range(new Position(0)), revealRange() {} };
	window.activeTextEditor = editor;
	return { editor, document, matches: () => getAllMatches(document as never) };
}

test('Next Change visits a comment touching a highlight and wraps around', () => {
	const { editor } = open(' {==x==}{>>note<<}');
	next();
	expect(editor.selection.start.offset).toBe(1);
	next();
	expect(editor.selection.start.offset).toBe(8);
	next();
	expect(editor.selection.start.offset).toBe(1);
	prev();
	expect(editor.selection.start.offset).toBe(8);
});

test.each([
	['Use `~~` for ~~deletion~~', '~~deletion~~'],
	['Use `{++` to start {++an addition++}', '{++an addition++}'],
	['`<!--` before <!-- keep -->', '<!-- keep -->'],
])('a delimiter in code leaves the following change available in %s', (text, change) => {
	const { matches } = open(text, text);
	expect(matches().map(range => text.slice(range.start.offset, range.end.offset))).toEqual([change]);
});

test('reopening a changed file with the same version discards old ranges', () => {
	expect(open('{++x++}', 'reopened').matches()).toHaveLength(1);
	expect(open('No changes', 'reopened').matches()).toHaveLength(0);
});

for (const command of [next, prev]) {
	test(command.name + ' searches the cached changes in logarithmic time', () => {
		const { matches, editor } = open(' {++x++}'.repeat(1024), command.name);
		expect(matches()).toHaveLength(1024);
		comparisons = 0;
		for (let i = 0; i < 1024; i++) command();
		expect(comparisons).toBeLessThan(12 * 1024);
		expect(editor.selection.start.offset).toBe(command === next ? 1023 * 8 + 1 : 1);
	});
}

// Same combined pattern from changes.ts
const combinedPattern = /\{(?<!(?<!\\)(?:\\\\)*\\\{)(?:\+\+([\s\S]*?)\+\+\}|--([\s\S]*?)--\}|\~\~([\s\S]*?)\~\~\}|(?:x\}\{)?#[a-zA-Z0-9_-]+>>([\s\S]*?)<<\}|(?:x\}\{)?>>([\s\S]*?)<<\}|#(?!(?:fig|tbl)-[a-zA-Z0-9_-])[a-zA-Z0-9_-]+\}|\/[a-zA-Z0-9_-]+\}|==([\s\S]*?)==\})|(?<!=)==(?<!(?<!\\)(?:\\\\)*\\==)(?<!(?<!\\)(?:\\\\)*\{==)([^}=]+)==(?<!(?<!\\)(?:\\\\)*\{==)\{(?!x\}\{(?:#[a-zA-Z0-9_-]+)?>>)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\}|(?<!=)==(?<!(?<!\\)(?:\\\\)*\\==)(?<!(?<!\\)(?:\\\\)*\{==)([^}=]+)==(?<!(?<!\\)(?:\\\\)*\{==)(?![}=])|\~\~([\s\S]*?)\~\~|<!--([\s\S]*?)-->/g;

// Generators
const safeTextGen = fc.string({ minLength: 0, maxLength: 40 }).filter(
	(s: string) => !s.includes('{') && !s.includes('}') && !s.includes('~') &&
		!s.includes('>') && !s.includes('<') && !s.includes('=')
);

const patternGen = fc.oneof(
	safeTextGen.map(t => `{++${t}++}`),
	safeTextGen.map(t => `{--${t}--}`),
	safeTextGen.map(t => `{>>${t}<<}`),
	safeTextGen.map(t => `{==${t}==}`),
	safeTextGen.filter(t => t.length > 0).map(t => `==${t}==`),
);

const documentTextGen = fc.array(
	fc.oneof(safeTextGen, patternGen),
	{ minLength: 0, maxLength: 8 }
).map(parts => parts.join(' '));

const uriGen = fc.string({ minLength: 1, maxLength: 20 }).map(s => `file:///${s.replace(/[^a-zA-Z0-9]/g, 'x')}`);
const versionGen = fc.integer({ min: 0, max: 1000 });

describe('Property 6: Navigation cache correctness and idempotence', () => {
	test('reads each version once and recomputes ranges on a new version or document', () => {
		fc.assert(fc.property(uriGen, versionGen, documentTextGen, documentTextGen, (uri, version, before, after) => {
			const { document, matches } = open(before, uri, version);
			const first = matches();
			expect(matches()).toBe(first);
			expect(document.reads).toBe(1);

			document.version++;
			document.text = after;
			const second = matches();
			expect(document.reads).toBe(2);
			const code = documentCodeRegions(after);
			const expected = navigationMatches(combinedPattern, blankCodeRegions(after, code))
				.filter(({ start, end }) => !overlapsCodeRegion(start, end, code))
				.map(({ start, end }) => new Range(new Position(start), new Position(end)));
			expect(second).toEqual(expected);
			expect(open(after, uri + '/other', version + 1).matches()).toEqual(expected);
		}));
	});
});

test('navigates to and decorates changes in a note continuation outside its fenced example', () => {
	const text = 'A[^n]\r\n\r\n[^n]: Example\r\n\r\n    ~~~\r\n    {++sample++}\r\n    ~~~\r\n\r\n    {++change++}';
	expect(open(text).matches().map(r => text.slice(r.start.offset, r.end.offset))).toEqual(['{++change++}']);
	const decorations = editorDecorations(text, 'yellow', documentCodeRegions(text));
	expect(decorations.additions.map(r => text.slice(r.start, r.end))).toEqual(['change']);
});

test.each([
	'Type ` here.\n\n{#a}text{/a}{#a>>Check<<} {++added++} [@fig-abc]\n\nUse ` now.',
	'| A | B | C |\r\n|---|---|---|\r\n| ` | {#a}text{/a}{#a>>Check<<} {++added++} [@fig-abc] | ` |',
])('separate backticks leave the intervening change, hover and completion visible in %s', text => {
	const { matches } = open(text);
	expect(matches().map(r => text.slice(r.start.offset, r.end.offset))).toContain('{++added++}');
	expect(findRangeTextForId(text, 'a')).toBe('text');
	const offset = text.indexOf('@') + 5;
	expect(getCompletionContextAtOffset(text, offset)?.prefix).toBe('fig-');
	expect(getCrossRefCompletionContext(text, offset)?.prefix).toBe('fig-');
});

test('an opener in code cannot take the decoration of the real change', () => {
	const text = 'Try `{++` here. Then {++added++}';
	const decorations = editorDecorations(text, 'yellow', documentCodeRegions(text));
	expect(decorations.additions.map(r => text.slice(r.start, r.end))).toEqual(['added']);
	expect(decorations.additionDelimiters.map(r => r.start)).toEqual([text.lastIndexOf('{++'), text.indexOf('++}')]);
});

test('a reviewer quoting backticks cannot hide an intervening edit or reference', () => {
	const first = '{>>Insert a ` here<<}';
	const last = '{#b>>Or a ` here<<}';
	const text = '`{>>example<<}` ' + first + ' {++term++} [@fig-abc] ' + last;
	expect(open(text).matches().map(r => text.slice(r.start.offset, r.end.offset))).toEqual([first, '{++term++}', last]);
	const decorations = editorDecorations(text, 'yellow', documentCodeRegions(text));
	expect(decorations.additions.map(r => text.slice(r.start, r.end))).toEqual(['term']);
	const offset = text.indexOf('@') + 5;
	expect(getCompletionContextAtOffset(text, offset)?.prefix).toBe('fig-');
	expect(getCrossRefCompletionContext(text, offset)?.prefix).toBe('fig-');
});

test('Next Change selects a change with its attribution after it', () => {
	const text = 'a {++b++}{@Jo (2025-04-01 09:08)} c {~~d~>e~~}{@Kim} {==f==}{@Jo} {++g++} {@Jo}';
	const { matches } = open(text, 'file:///credits.md');
	expect(matches().map(range => text.slice(range.start.offset, range.end.offset)))
		.toEqual(['{++b++}{@Jo (2025-04-01 09:08)}', '{~~d~>e~~}{@Kim}', '{==f==}', '{++g++}']);
});

test('Next Change reads a hand-typed credit with a delimiter pair in it as the change\'s', () => {
	const text = '{++x++}{@Jo~~Kim} {~~old~>new~~}{@A} {==y==}{@Jo==}';
	const { matches } = open(text, 'file:///typed-credits.md');
	expect(matches().map(range => text.slice(range.start.offset, range.end.offset)))
		.toEqual(['{++x++}{@Jo~~Kim}', '{~~old~>new~~}{@A}', '{==y==}']);
	// Text that only looks like a credit, in another span, is that span's
	for (const other of ['{==a++}{@Jo==} tail', '{>>note ++}{@Jo<<}', '<!-- a ++}{@Jo -->}']) {
		const found = open(other, 'file:///other-' + other.length + '.md').matches();
		expect(found.map(range => other.slice(range.start.offset, range.end.offset)))
			.toEqual([other.startsWith('<') ? '<!-- a ++}{@Jo -->' : other.replace(' tail', '')]);
	}
});
