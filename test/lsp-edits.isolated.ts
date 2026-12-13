// Run in its own process because Bun's module mocks affect subsequent suites.
// Call the server's handlers directly so an edit can land at a specific await.
import { test, expect, mock, afterAll, spyOn } from 'bun:test';
import * as notes from '../src/lsp/notes-as-text';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as lsp from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

const directory = mkdtempSync(join(tmpdir(), 'manuscript-edits-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
writeFileSync(join(directory, 'refs.bib'), '@book{key, title={One}}');
const uri = pathToFileURL(join(directory, 'paper.md')).href;
const text = '---\nbibliography: refs.bib\ncsl: ap\n---\n\nSee [@ke]';
let doc: TextDocument;
const handlers: Record<string, Function> = {};
const sent: lsp.PublishDiagnosticsParams[] = [];
const connection = new Proxy({
	console,
	sendRequest: async () => ['refs.bib', 'other.bib'].map(name => pathToFileURL(join(directory, name)).href),
	sendDiagnostics: (params: lsp.PublishDiagnosticsParams) => sent.push(params),
	listen() {},
}, {
	get(target, name: string) {
		if (name.startsWith('on')) return (callback: Function) => { handlers[name] = callback; };
		return Reflect.get(target, name);
	},
});
mock.module('vscode-languageserver/node', () => ({
	...lsp,
	createConnection: () => connection,
	TextDocuments: class extends lsp.TextDocuments<TextDocument> {
		get(requested: string) { return requested === uri ? doc : super.get(requested); }
		all() { return [doc, ...super.all()]; }
		get onDidChangeContent() {
			return (listener: Function) => {
				handlers.change = listener;
				return { dispose() {} };
			};
		}
	},
}));
const server = await import('../src/lsp/server');
const edit = () => TextDocument.update(doc, [{ text: 'New' }], doc.version + 1);

for (const [what, method, line, character] of [
	['bibliography link', 'onDocumentLinks', 1, 15],
	['citation completion', 'onCompletion', 5, 8],
	['frontmatter completion', 'onCompletion', 2, 7],
] as const) {
	test(what + ' from an earlier version has no range in the edited document', async () => {
		doc = TextDocument.create(uri, 'markdown', 1, text);
		const request = () => handlers[method]({ textDocument: { uri }, position: { line, character } });
		const current = await request();
		expect((current.items ?? current).length).toBeGreaterThan(0);
		const pending = request();
		// Completion first awaits getTextDocument, then the style or bibliography.
		await Promise.resolve();
		edit();
		expect(await pending).toEqual([]);
	});
}

test('validation cannot pair the edited text with the previous bibliography', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, text);
	const pending = server._runValidationPipeline(doc);
	edit();
	await pending;
	expect(server._bibReverseMap.size).toBe(0);
	expect(sent).toEqual([]);
});

test('bibliography changes reuse the manuscript scan but refresh the missing keys', async () => {
	const file = join(directory, 'changing.bib');
	const source = '---\nbibliography: changing.bib\n---\n\nSee [@first] and [@second].';
	doc = TextDocument.create(uri, 'markdown', 1, source);
	const missing = () => sent.at(-1)!.diagnostics.filter(d => d.message.startsWith('Citation key')).map(d => doc.getText(d.range));
	writeFileSync(file, '@book{first}');
	await server._runValidationPipeline(doc);
	expect(missing()).toEqual(['@second']);
	const scans = spyOn(notes, 'notesAsText');
	try {
		writeFileSync(file, '@book{second, title={Now present}}');
		await server._runValidationPipeline(doc);
		expect(missing()).toEqual(['@first']);
		expect(scans).not.toHaveBeenCalled();
		TextDocument.update(doc, [{ text: source.replace('first', 'edited') }], 2);
		await server._runValidationPipeline(doc);
		expect(missing()).toEqual(['@edited']);
		expect(scans).toHaveBeenCalled();
	} finally {
		scans.mockRestore();
	}
});

test('checks real embeds in notes and skips examples in HTML', async () => {
	doc = TextDocument.create(uri, 'markdown', 3, '<pre>\n<!-- embed: example.csv -->\n</pre>\n\nBody[^a]\n\n[^a]: Note\n\n    <!-- embed: real.csv -->');
	await server._runValidationPipeline(doc);
	const errors = sent.at(-1)!.diagnostics.filter(d => d.message.startsWith('File not found'));
	expect(errors.map(d => [d.message, d.range.start.line])).toEqual([['File not found: real.csv', 8]]);
});

test('a new validation never publishes another source’s old ranges while checking a file', async () => {
	doc = TextDocument.create(uri, 'markdown', 4, 'Results\n\n<!-- embed: missing.csv -->');
	await server._runValidationPipeline(doc);
	expect(sent.at(-1)!.diagnostics.map(d => d.message)).toContain('File not found: missing.csv');
	sent.length = 0;
	TextDocument.update(doc, [{ text: 'Results\n\n<!-- embed: revised.csv -->' }], doc.version + 1);
	handlers.change({ document: doc });
	await server._runValidationPipeline(doc);
	handlers.onShutdown();
	const messages = sent.flatMap(event => event.diagnostics.map(d => d.message));
	expect(messages).toContain('File not found: revised.csv');
	expect(messages).not.toContain('File not found: missing.csv');
});

test('workspace symbols use an unsaved alias opened between bibliography lookups', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const file = join(directory, 'other.bib');
	writeFileSync(file, '@book{saved, title={Saved}}');
	const alias = pathToFileURL(file).href.replace('other.bib', '%6Fther.bib');
	let lookups = 0;
	const symbols = await handlers.onWorkspaceSymbol({ query: '' }, {
		// The server checks cancellation before each bibliography.
		get isCancellationRequested() {
			if (++lookups === 2) {
				handlers.onDidOpenTextDocument({
					textDocument: { uri: alias, languageId: 'bibtex', version: 1, text: '@book{unsaved, title={New}}' },
				});
			}
			return false;
		},
	});
	expect(symbols.map((s: lsp.SymbolInformation) => s.name)).toEqual(['key', 'unsaved']);
	expect(symbols[1].location.uri).toBe(alias);
});

test('two open paths to the same bibliography can have different edits at the same version', async () => {
	if (process.platform === 'win32') return;
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const path = join(directory, 'source.bib');
	const alias = join(directory, 'alias.bib');
	writeFileSync(path, '@book{saved, title={Saved}}');
	symlinkSync(path, alias);
	const open = (file: string, key: string) => handlers.onDidOpenTextDocument({
		textDocument: { uri: pathToFileURL(file).href, languageId: 'bibtex', version: 1, text: '@book{' + key + ', title={' + key + '}}' },
	});
	const hover = async (file: string) => (await handlers.onHover({
		textDocument: { uri: pathToFileURL(file).href }, position: { line: 0, character: 7 },
	})).contents.value;
	open(path, 'original');
	open(alias, 'alternate');
	expect(await hover(path)).toContain('original');
	expect(await hover(alias)).toContain('alternate');
	expect(await hover(path)).toContain('original');
	handlers.onShutdown();
});

for (const eol of ['\r\n', '\r']) {
	test('number warnings point to each original table in notes and the body ' + JSON.stringify(eol), async () => {
		const lines = [
			'---', 'table-digits: 2', '---', '', 'Study[^a][^b]', '',
			'[^a]: Example', '', '    ~~~', '    | V |', '    |---|', '    | 9,8,7 |', '    ~~~', '',
			'    | V |', '    |---|', '    | 1,2,3 |',
			'    +-------+', '    | Value |', '    +=======+', '    | 4,5,6 |', '    +-------+', '',
			'[^b]: <table><tr><td>2,3,4</td></tr></table>', '',
			'| Body |', '|---|', '| 7,8,9 |',
		];
		doc = TextDocument.create(uri, 'markdown', 10, lines.join(eol));
		await server._runValidationPipeline(doc);
		const warnings = sent.at(-1)!.diagnostics.filter(d => d.message.startsWith('Ambiguous numeric')).sort((a, b) => a.range.start.line - b.range.start.line);
		expect(warnings.map(d => [d.message.slice(-5), doc.getText(d.range)])).toEqual([
			['1,2,3', lines.slice(14, 17).join(eol).slice(4)],
			['4,5,6', lines.slice(17, 22).join(eol).slice(4)],
			['2,3,4', lines[23].slice(6)],
			['7,8,9', lines.slice(25).join(eol)],
		]);
	});
}
