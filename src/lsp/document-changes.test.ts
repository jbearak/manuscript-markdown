import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { spawn } from 'child_process';
import fc from 'fast-check';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type DocumentSymbol } from 'vscode-languageserver/node';
import { TextDocument, type Position, type TextDocumentContentChangeEvent } from 'vscode-languageserver-textdocument';
import { updateDocument } from './document-changes';

const library = TextDocument.update;
/** The changes each call gave the library, each of which has it make the whole text again */
const given = spyOn(TextDocument, 'update');
afterEach(() => { given.mockClear(); });
afterAll(() => { given.mockRestore(); });

const create = (text: string) => TextDocument.create('file:///a.bib', 'bibtex', 1, text);
const insertion = (line: number, character: number, text: string): TextDocumentContentChangeEvent => ({ range: { start: { line, character }, end: { line, character } }, rangeLength: 0, text });

/** All that shows of a document: where each line starts and ends too */
function shown(doc: TextDocument) {
	const lines = Array.from({ length: doc.lineCount + 1 }, (_, line) => [doc.offsetAt({ line, character: 0 }), doc.offsetAt({ line, character: 1e9 })]);
	return { uri: doc.uri, languageId: doc.languageId, version: doc.version, text: doc.getText(), lines };
}

/** Both documents after each of the lists of changes, one after another */
function expectSame(text: string, lists: TextDocumentContentChangeEvent[][]) {
	const ours = create(text), theirs = create(text);
	lists.forEach((changes, i) => {
		const before = JSON.stringify(changes);
		expect(updateDocument(ours, changes, i + 2)).toBe(ours);
		expect(JSON.stringify(changes)).toBe(before);
		library(theirs, changes, i + 2);
		expect(shown(ours)).toEqual(shown(theirs));
	});
}

const places = 500;
const paper = 'Smith and Jones\n'.repeat(places);
const replaceAll = Array.from({ length: places }, (_, line) => ({ range: { start: { line, character: 6 }, end: { line, character: 9 } }, rangeLength: 3, text: '&' })).reverse();

test('an edit of many places makes the text once', () => {
	const doc = create(paper);
	updateDocument(doc, replaceAll, 2);
	expect(doc.getText()).toBe('Smith & Jones\n'.repeat(places));
	expect(doc.version).toBe(2);
	expect(given.mock.calls.map(([, changes]) => changes.length)).toEqual([1]);
});

test('an edit of a few places leaves the library its line starts', () => {
	updateDocument(create(paper), replaceAll.slice(0, 2), 2);
	expect(given.mock.calls.map(([, changes]) => changes.length)).toEqual([2]);
});

test('changes at the same place, or side by side, keep their order', () => {
	const inserted = Array.from({ length: 30 }, (_, i) => insertion(0, 1, String.fromCharCode(97 + i)));
	expectSame('[]', [inserted]);
	const touching = Array.from({ length: 30 }, (_, i) => ({ range: { start: { line: 0, character: 29 - i }, end: { line: 0, character: 30 - i } }, text: i % 3 ? '<' + i + '>' : '' }));
	expectSame('abcdefghijklmnopqrstuvwxyz0123', [touching]);
	expect(given.mock.calls.map(([, changes]) => changes.length)).toEqual([1, 1]);
});

/** Descending insertions, few enough of them in the way of what a test is of */
const filler = Array.from({ length: 30 }, (_, i) => insertion(40 - i, 0, 'x'));
const lines = (count: number, eol = '\n') => ('ab' + eol).repeat(count);
test.each<[string, string, TextDocumentContentChangeEvent[]]>([
	['past the end of a line that the change before joined to the next', lines(50), [...filler, { range: { start: { line: 1, character: 2 }, end: { line: 2, character: 0 } }, text: '' }, insertion(1, 4, 'here')]],
	['past the end of the text', lines(50), [insertion(99, 3, 'end'), ...filler]],
	['before the start', lines(50), [...filler, insertion(0, -3, 'a'), insertion(-2, 5, 'b')]],
	['with their ends the wrong way round', lines(50), [...filler, { range: { start: { line: 1, character: 1 }, end: { line: 0, character: 1 } }, text: 'turned' }]],
	['from the first to the last', lines(50), [...filler].reverse()],
	['that overlap', lines(50), [...filler, { range: { start: { line: 3, character: 0 }, end: { line: 5, character: 1 } }, text: '' }, { range: { start: { line: 2, character: 0 }, end: { line: 3, character: 2 } }, text: '' }]],
	['with the whole text among them', lines(50), [...filler, { text: lines(45, '\r\n') }, ...filler]],
	['that bring a \\r and a \\n together', lines(50, '\r'), [...filler, insertion(5, 0, '\n')]],
	['that end in a \\r before a \\n', lines(50), [...filler, insertion(5, 2, '\r')]],
])('changes %s give what the library gives', (_, text, changes) => {
	expectSame(text, [changes, filler]);
});

test('any changes give what the library gives', () => {
	const piece = fc.constantFrom('', 'a', 'bc', '\n', '\r\n', '\r', '\n\n', 'é', '😀', 'x\ny', '\nz', 'w\r');
	// VS Code's own changes hold one kind of line end, that of the text
	const kinds = fc.constantFrom<((s: string) => string)[]>(s => s, s => s.replace(/\r\n?/g, '\n'), s => s.replace(/\r\n|\r|\n/g, '\r\n'));
	const text = fc.array(piece, { minLength: 10, maxLength: 90 }).map(pieces => pieces.join(''));
	const edit = fc.record({ at: fc.nat(1000), length: fc.oneof(fc.constant(0), fc.nat(4)), text: piece });
	// Mostly as VS Code sends them, with the odd one that isn't
	const oddity = fc.record({ index: fc.nat(60), kind: fc.constantFrom('past', 'before', 'turned', 'whole', 'swapped', 'below') });
	const batch = fc.record({ edits: fc.array(edit, { minLength: 1, maxLength: 45, size: 'max' }), oddities: fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.array(oddity, { minLength: 1, maxLength: 2 }) }) });
	let joined = 0, listed = 0;
	fc.assert(fc.property(text, kinds, fc.array(batch, { minLength: 1, maxLength: 4 }), (raw, eol, batches) => {
		const ours = create(eol(raw)), theirs = create(eol(raw));
		batches.forEach(({ edits, oddities }, i) => {
			const position = (offset: number): Position => theirs.positionAt(offset);
			const length = theirs.getText().length;
			const spans = edits.map(e => ({ from: Math.floor(e.at / 1000 * (length + 1)), ...e })).sort((a, b) => b.from - a.from);
			let limit = length;
			const changes: TextDocumentContentChangeEvent[] = [];
			for (const { from, length, text } of spans) {
				const start = Math.min(from, limit), end = Math.min(start + length, limit);
				changes.push({ range: { start: position(start), end: position(end) }, text: eol(text) });
				limit = theirs.offsetAt(position(start));
			}
			for (const { index, kind } of oddities) {
				const at = index % changes.length;
				const change = changes[at];
				if (!('range' in change)) continue;
				const { start, end } = change.range;
				if (kind === 'past') changes[at] = { ...change, range: { start, end: { line: end.line, character: end.character + 3 } } };
				if (kind === 'below') changes[at] = { ...change, range: { start, end: { line: end.line + 9, character: 1 } } };
				if (kind === 'before') changes[at] = { ...change, range: { start: { line: start.line, character: -1 }, end } };
				if (kind === 'turned') changes[at] = { ...change, range: { start: end, end: start } };
				if (kind === 'whole') changes[at] = { text: eol(raw) };
				if (kind === 'swapped') changes.push(...changes.splice(at, 1));
			}
			given.mockClear();
			updateDocument(ours, changes, i + 2);
			if (changes.length > 1) { listed++; if (given.mock.calls[0][1].length === 1) joined++; }
			library(theirs, changes, i + 2);
			expect(shown(ours)).toEqual(shown(theirs));
		});
	}), { numRuns: 1500 });
	// Else this would only compare the library with itself
	expect(joined).toBeGreaterThan(listed / 10);
	expect(joined).toBeLessThan(listed);
});

test('the server makes the text once for a Replace All, and reads it as edited', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'document-changes-'));
	const entry = join(dir, 'counted-server.ts');
	writeFileSync(entry, `
		import { TextDocument } from ${JSON.stringify(Bun.resolveSync('vscode-languageserver-textdocument', import.meta.dir))};
		const update = TextDocument.update;
		TextDocument.update = (doc, changes, version) => { process.stderr.write('changes: ' + changes.length + '\\n'); return update(doc, changes, version); };
		await import(${JSON.stringify(join(import.meta.dir, 'server.ts'))});
	`);
	const server = spawn(process.execPath, [entry, '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'] });
	let errors = '';
	server.stderr.on('data', data => { errors += data; });
	const connection = createMessageConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
	try {
		connection.listen();
		await connection.sendRequest('initialize', { processId: null, rootUri: null, capabilities: {}, initializationOptions: { readRds: 'off' } });
		const uri = pathToFileURL(join(dir, 'refs.bib')).href;
		const entries = Array.from({ length: places }, (_, i) => `@misc{smith${i}, title = {T}}\n`);
		await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'bibtex', version: 1, text: entries.join('') } });
		const contentChanges = entries.map((text, line) => {
			const character = text.indexOf('smith');
			return { range: { start: { line, character }, end: { line, character: character + 5 } }, rangeLength: 5, text: 'jones-' };
		}).reverse();
		await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 2 }, contentChanges });
		const symbols = await connection.sendRequest<DocumentSymbol[]>('textDocument/documentSymbol', { textDocument: { uri } });
		expect(symbols.map(symbol => symbol.name)).toEqual(entries.map((_, i) => 'jones-' + i));
		for (let i = 0; i < 200 && !errors; i++) await Bun.sleep(50);
		expect(errors).toBe('changes: 1\n');
	} finally {
		connection.dispose();
		server.kill();
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000);
