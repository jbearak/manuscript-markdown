// Run in its own process because Bun's module mocks affect subsequent suites.
// Call the server's handlers directly so an edit can land at a specific await.
import { test, expect, mock, afterAll, spyOn } from 'bun:test';
import * as engine from '../src/citation-engine';
import * as parser from '../src/bibtex-parser';
import * as orientation from '../src/orientation-scan';
import * as tables from '../src/table-number-format';
import * as crossrefs from '../src/lsp/crossref-language';
import * as notes from '../src/lsp/notes-as-text';
import * as citekeys from '../src/lsp/citekey-language';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as lsp from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

const directory = mkdtempSync(join(tmpdir(), 'manuscript-edits-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
writeFileSync(join(directory, 'refs.bib'), '@book{key, title={One}}');
const uri = pathToFileURL(join(directory, 'paper.md')).href;
const text = '---\nbibliography: refs.bib\ncsl: ap\n---\n\nSee [@ke]';
let doc: TextDocument;
let editorScans = 0;
const chapters = new Map<string, TextDocument>();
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
		get(requested: string) { return requested === uri ? doc : chapters.get(requested) ?? super.get(requested); }
		all() { editorScans++; return [doc, ...chapters.values(), ...super.all()]; }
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
	const scans = spyOn(notes, 'readDocumentParts');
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

test('file changes refresh external checks without rescanning unchanged chapters', async () => {
	const other = pathToFileURL(join(directory, 'other.md')).href;
	const csv = join(directory, 'pending.csv');
	const source = '---\nbibliography: refs.bib\n---\n\nSee [@key] and @fig-missing.\n\n<!-- embed: pending.csv -->';
	doc = TextDocument.create(uri, 'markdown', 1, source);
	const second = TextDocument.create(other, 'markdown', 1, source + '\n');
	chapters.set(other, second);
	const validate = async () => {
		await server._runValidationPipeline(second);
		await server._runValidationPipeline(doc);
		return sent.at(-1)!.diagnostics.map(d => doc.getText(d.range));
	};
	const scans = [
		spyOn(orientation, 'scanOrientationDirectives'), spyOn(tables, 'formatTableNumbers'), spyOn(crossrefs, 'findCrossRefProblems'),
	];
	try {
		expect(await validate()).toEqual(['<!-- embed: pending.csv -->', '@fig-missing']);
		const counts = () => scans.map(scan => scan.mock.calls.length);
		const initial = counts();
		writeFileSync(csv, 'A,B\n1,2');
		const file = join(directory, 'refs.bib');
		writeFileSync(file, '@book{new}');
		handlers.onDidChangeWatchedFiles({ changes: [{ uri: pathToFileURL(file).href, type: lsp.FileChangeType.Changed }] });
		handlers.onShutdown();
		expect(await validate()).toEqual(['@key', '@fig-missing']);
		expect(counts()).toEqual(initial);
		edit();
		expect(await validate()).toEqual([]);
		expect(counts()).toEqual(initial.map(n => n + 1));
		doc = TextDocument.create(uri, 'markdown', doc.version, 'See @tbl-new.');
		expect(await validate()).toEqual(['@tbl-new']);
		expect(counts()).toEqual(initial.map(n => n + 2));
	} finally {
		for (const scan of scans) scan.mockRestore();
		writeFileSync(join(directory, 'refs.bib'), '@book{key, title={One}}');
		chapters.delete(other);
		handlers.onShutdown();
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

async function complete(file: string, prefix: string) {
	const source = '---\nbibliography: ' + file + '\n---\n\nSee [@' + prefix;
	doc = TextDocument.create(uri, 'markdown', 1, source);
	return handlers.onCompletion({ textDocument: { uri }, position: doc.positionAt(source.length) });
}

test('completions, outlines and hovers keep grouped organizations, particles, suffixes and given names', async () => {
	const file = 'authors.bib';
	const path = join(directory, file);
	writeFileSync(path, '@book{team, author={{Health, Science and Care} and van Doe, Jr., John~Paul}, year={2020}}');
	const [item] = await complete(file, 'tea');
	const detail = 'Health, Science and Care and John Paul van Doe, Jr. (2020)';
	expect(item.detail).toBe(detail);
	const textDocument = { uri: pathToFileURL(path).href };
	expect((await handlers.onDocumentSymbol({ textDocument }))[0].detail).toBe(detail);
	const hover = await handlers.onHover({ textDocument, position: { line: 0, character: 7 } });
	expect(hover.contents.value).toContain('**Health, Science and Care** and John Paul van Doe, Jr. (2020)');
});

test('large completion lists narrow to keys past the first page, including unsaved edits and a reopened file', async () => {
	const file = 'large.bib';
	const path = join(directory, file);
	const source = Array.from({ length: 1000 }, (_, i) => '@book{a' + i + '}').join('\n');
	writeFileSync(path, source + '\n@book{zSaved}');
	const all = await complete(file, '');
	expect(all.isIncomplete).toBe(true);
	expect(all.items).toHaveLength(1000);
	const keys = async () => (await complete(file, 'z')).map((item: lsp.CompletionItem) => item.label);
	expect(await keys()).toEqual(['zSaved']);
	const uri = pathToFileURL(path).href;
	const open = (key: string) => handlers.onDidOpenTextDocument({
		textDocument: { uri, languageId: 'bibtex', version: 1, text: '@book{' + key + '}' },
	});
	open('Znew');
	expect(await keys()).toEqual(['Znew']);
	handlers.onDidChangeTextDocument({
		textDocument: { uri, version: 2 }, contentChanges: [{ text: '@book{zEdit}' }],
	});
	expect(await keys()).toEqual(['zEdit']);
	handlers.onDidCloseTextDocument({ textDocument: { uri } });
	expect(await keys()).toEqual(['zSaved']);
	open('zReopened');
	expect(await keys()).toEqual(['zReopened']);
	handlers.onShutdown();
});

test('narrow completions reuse both open bibliographies without rescanning their keys', async () => {
	const dataOf = citekeys.bibDataOf;
	let reads = 0;
	const spy = spyOn(citekeys, 'bibDataOf').mockImplementation((...read) => {
		const data = dataOf(...read);
		for (const [key, entry] of data.entries) {
			Object.defineProperty(entry, 'key', { get() { reads++; return key; } });
		}
		return data;
	});
	try {
		const files = ['alpha.bib', 'beta.bib'];
		for (const file of files) {
			const path = join(directory, file);
			writeFileSync(path, '');
			const text = Array.from({ length: 512 }, (_, i) => '@book{Key' + i + '-' + file + '}').join('\n');
			handlers.onDidOpenTextDocument({ textDocument: { uri: pathToFileURL(path).href, version: 1, languageId: 'bibtex', text } });
			await complete(file, 'key0-');
		}
		expect(reads).toBeGreaterThan(0);
		reads = 0;
		for (let i = 1; i <= 64; i++) {
			const file = files[i % 2];
			const [item] = await complete(file, 'key' + i + '-');
			expect(item.textEdit.newText).toBe('Key' + i + '-' + file);
		}
		expect(reads).toBeLessThan(64 * 32);
	} finally {
		spy.mockRestore();
		handlers.onShutdown();
	}
});

test('an edit to an open bibliography is read once for its checks and every request, and only the entry it changes', async () => {
	const uri = pathToFileURL(join(directory, 'edited.bib')).href;
	const textDocument = { uri };
	let text = Array.from({ length: 200 }, (_, i) => '@book{key' + i + ',\n  title = {{Title}},\n  author = {Doe, J' + i + '},\n  year = 2020,\n  abstract = {Text}\n}\n').join('');
	const whole = spyOn(parser, 'parseBibtexWithRaw');
	const read = spyOn(parser, 'rereadBibtex');
	const names = spyOn(engine, 'entryNames');
	// Once for each field decoded, and for each name an entry shows
	const decoded = spyOn(String.prototype, 'normalize');
	const outline = () => handlers.onDocumentSymbol({ textDocument });
	const checked = async () => { while (server._validationTimers.has(uri)) await Bun.sleep(10); };
	let version = 1;
	/** Replaces `find` with `put`, each as one change of a didChange */
	const change = async (...edits: Array<[string, string]>) => {
		const contentChanges = edits.map(([find, put]) => {
			const from = TextDocument.create(uri, 'bibtex', 0, text);
			const at = text.indexOf(find);
			text = text.slice(0, at) + put + text.slice(at + find.length);
			return { range: { start: from.positionAt(at), end: from.positionAt(at + find.length) }, text: put };
		});
		whole.mockClear();
		read.mockClear();
		names.mockClear();
		decoded.mockClear();
		handlers.onDidChangeTextDocument({ textDocument: { uri, version: ++version }, contentChanges });
		handlers.change({ document: { uri, languageId: 'bibtex', version } });
		return outline();
	};
	const lastKeyWarnings = () => sent.findLast(event => event.uri === uri)!.diagnostics.map(d => [d.message.slice(0, 30), d.range]);
	try {
		handlers.onDidOpenTextDocument({ textDocument: { uri, version: 1, languageId: 'bibtex', text } });
		expect(await outline()).toHaveLength(200);
		expect(whole).not.toHaveBeenCalled();
		expect(read).toHaveBeenCalledTimes(1);
		for (const [edits, details] of [
			[[['J100}', 'Jane}']], 1],
			[[['key7,', 'key;7,'], ['key9,', 'key9,\n  title = {Again},']], 3],
			[[['@book{key50,', '@book{open,\n  title = {\n@book{key50,']], 1],
			[[['title = {\n', 'title = {}}\n']], 1],
		] as Array<[Array<[string, string]>, number]>) {
			const after = await change(...edits);
			await checked();
			expect(whole).not.toHaveBeenCalled();
			expect(read).toHaveBeenCalledTimes(1);
			expect(names.mock.calls.length).toBeLessThanOrEqual(details);
			// Its author and year, not its title or abstract
			expect(decoded.mock.calls.length).toBeLessThanOrEqual(2 * details);
			// And as a document opened with that text shows
			const fresh = { uri: pathToFileURL(join(directory, 'fresh' + version + '.bib')).href };
			handlers.onDidOpenTextDocument({ textDocument: { ...fresh, version: 1, languageId: 'bibtex', text } });
			expect(after).toEqual(await handlers.onDocumentSymbol({ textDocument: fresh }));
			expect(lastKeyWarnings()).toEqual(sent.findLast(event => event.uri === fresh.uri)!.diagnostics.map(d => [d.message.slice(0, 30), d.range]));
			handlers.onDidCloseTextDocument({ textDocument: fresh });
		}
		expect(lastKeyWarnings().map(([message]) => message)).toEqual(['Citation key "key;7" can\'t be ', 'Entry "key9" gives the field "']);
	} finally {
		for (const spy of [whole, read, names, decoded]) spy.mockRestore();
		handlers.onDidCloseTextDocument({ textDocument });
		handlers.onShutdown();
	}
});

test('the outline reuses completion details until the bibliography changes', async () => {
	const file = 'details.bib';
	const path = join(directory, file);
	writeFileSync(path, '@book{team, author={{Research \\textasciitilde{} Development}}}');
	const textDocument = { uri: pathToFileURL(path).href };
	const names = spyOn(engine, 'entryNames');
	try {
		const [item] = await complete(file, 'te');
		const detail = async () => (await handlers.onDocumentSymbol({ textDocument }))[0].detail;
		expect(await detail()).toBe(item.detail);
		expect(names).toHaveBeenCalledTimes(1);
		expect(item.detail).toBe('Research ~ Development');
		writeFileSync(path, '@book{team, author={New, Jane}}');
		expect(await detail()).toBe('Jane New');
		expect(names).toHaveBeenCalledTimes(2);
	} finally {
		names.mockRestore();
	}
});

test('the outline looks once for the credit of an entry that has none', async () => {
	const textDocument = { uri: pathToFileURL(join(directory, 'no-credit.bib')).href };
	const looks = spyOn(parser, 'bibtexEntryWith');
	try {
		handlers.onDidOpenTextDocument({ textDocument: { ...textDocument, version: 1, languageId: 'bibtex', text: '@misc{key, title={One}}\n'.repeat(20) + '@misc{other, title={Two}}' } });
		for (let i = 0; i < 2; i++) {
			const outline = await handlers.onDocumentSymbol({ textDocument });
			expect(outline.map((s: lsp.DocumentSymbol) => s.detail)).toEqual(Array(21).fill(undefined));
		}
		// The repeated key's last entry, and the other
		expect(looks).toHaveBeenCalledTimes(2);
	} finally {
		looks.mockRestore();
		handlers.onDidCloseTextDocument({ textDocument });
	}
});

test('a batch of watched bibliographies schedules one check for an unpaired manuscript', async () => {
	const source = '---\nbibliography: new.bib\n---\n\nSee [@missing].';
	doc = TextDocument.create(uri, 'markdown', 1, source);
	await server._runValidationPipeline(doc);
	const file = join(directory, 'new.bib');
	writeFileSync(file, '@book{present}');
	const changes = Array.from({ length: 64 }, (_, i) => ({
		uri: pathToFileURL(i ? join(directory, i + '.bib') : file).href, type: lsp.FileChangeType.Created,
	}));
	// Resolve each path immediately so any per-file searches reach the
	// manuscript before we check the read count.
	const canonical = spyOn(citekeys, 'canonicalizeFsPathAsync').mockImplementation(async path => path);
	const reads = spyOn(doc, 'getText');
	try {
		handlers.onDidChangeWatchedFiles({ changes });
		await Promise.resolve();
		expect(reads).not.toHaveBeenCalled();
		expect(server._validationTimers.has(uri)).toBe(true);
	} finally {
		canonical.mockRestore();
		reads.mockRestore();
		handlers.onShutdown();
	}
	await server._runValidationPipeline(doc);
	expect(server._getMarkdownUrisForBib(citekeys.canonicalizeFsPath(file)).has(uri)).toBe(true);
	expect(sent.at(-1)!.diagnostics.map(d => doc.getText(d.range))).toEqual(['@missing']);
});

test('concurrent chapter validations share one search for open bibliography aliases', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const file = join(directory, 'chapters.bib');
	writeFileSync(file, '@book{saved}');
	const alias = pathToFileURL(file).href.replace('chapters.bib', '%63hapters.bib');
	const source = '---\nbibliography: chapters.bib\n---\n\nSee [@saved] and [@edited].';
	for (let i = 0; i < 24; i++) {
		const uri = pathToFileURL(join(directory, 'chapter' + i + '.md')).href;
		chapters.set(uri, TextDocument.create(uri, 'markdown', 1, source));
	}
	const validate = async (...missing: string[]) => {
		sent.length = 0;
		editorScans = 0;
		await Promise.all([...chapters.values()].map(server._runValidationPipeline));
		for (const [uri, chapter] of chapters) {
			const messages = sent.findLast(event => event.uri === uri)!.diagnostics;
			expect(messages.map(d => chapter.getText(d.range))).toEqual(missing);
		}
		expect(editorScans).toBeLessThanOrEqual(2);
	};
	try {
		handlers.onDidChangeWatchedFiles({ changes: [{ uri: pathToFileURL(file).href, type: lsp.FileChangeType.Changed }] });
		await validate('@edited');
		handlers.onDidOpenTextDocument({ textDocument: { uri: alias, languageId: 'bibtex', version: 1, text: '@book{edited}' } });
		await validate('@saved');
		handlers.onDidChangeTextDocument({
			textDocument: { uri: alias, version: 2 }, contentChanges: [{ text: '@book{other}' }],
		});
		await validate('@saved', '@edited');
		handlers.onDidCloseTextDocument({ textDocument: { uri: alias } });
		await validate('@edited');
	} finally {
		chapters.clear();
		handlers.onShutdown();
	}
});

test('a Markdown edit keeps a pending bibliography lookup while a bib edit restarts it', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const file = join(directory, 'outline.bib');
	writeFileSync(file, '@book{saved}');
	const textDocument = { uri: pathToFileURL(file).href };
	const bib = TextDocument.create(pathToFileURL(join(directory, 'editing.bib')).href, 'bibtex', 1, '');
	const { promises } = await import('node:fs');
	const stat = promises.stat;
	const lookup = spyOn(promises, 'stat');
	try {
		for (const document of [doc, bib]) {
			lookup.mockClear();
			lookup.mockImplementationOnce(async path => {
				const result = await stat(path);
				TextDocument.update(document, [{ text: 'New' }], document.version + 1);
				handlers.change({ document });
				return result;
			});
			const outline = await handlers.onDocumentSymbol({ textDocument });
			expect(outline.map((s: lsp.DocumentSymbol) => s.name)).toEqual(['saved']);
			expect(lookup.mock.calls.filter(([path]) => path === file)).toHaveLength(document === doc ? 1 : 2);
		}
	} finally {
		lookup.mockRestore();
		handlers.onShutdown();
	}
});

test('an outline stops retrying when the bibliography changes throughout the lookup', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const file = join(directory, 'unstable.bib');
	writeFileSync(file, '@book{saved}');
	const textDocument = { uri: pathToFileURL(file).href };
	const { promises } = await import('node:fs');
	const stat = promises.stat;
	let attempts = 0;
	const lookup = spyOn(promises, 'stat').mockImplementation(async path => {
		const result = await stat(path);
		if (path === file && ++attempts <= 10) {
			handlers.onDidChangeWatchedFiles({ changes: [{ uri: textDocument.uri, type: lsp.FileChangeType.Changed }] });
		}
		return result;
	});
	try {
		expect(await handlers.onDocumentSymbol({ textDocument })).toEqual([]);
		expect(attempts).toBeLessThan(10);
	} finally {
		lookup.mockRestore();
		handlers.onShutdown();
	}
});

test('a bibliography opened while checking the disk supplies the outline', async () => {
	doc = TextDocument.create(uri, 'markdown', 1, '');
	const file = join(directory, 'opening.bib');
	writeFileSync(file, '@book{saved}');
	const bibUri = pathToFileURL(file).href;
	const { promises } = await import('node:fs');
	const stat = promises.stat;
	const lookup = spyOn(promises, 'stat').mockImplementationOnce(async path => {
		const result = await stat(path);
		handlers.onDidOpenTextDocument({ textDocument: { uri: bibUri, languageId: 'bibtex', version: 1, text: '@book{edited}' } });
		return result;
	});
	try {
		const outline = await handlers.onDocumentSymbol({ textDocument: { uri: bibUri } });
		expect(outline.map((s: lsp.DocumentSymbol) => s.name)).toEqual(['edited']);
	} finally {
		lookup.mockRestore();
		handlers.onDidCloseTextDocument({ textDocument: { uri: bibUri } });
		handlers.onShutdown();
	}
});

test('reference and note scans share each of two chapters’ parses until the text changes', () => {
	const a = 'Chapter A @fig-a [^a].\n\n[^a]: Note.';
	const b = 'Chapter B @fig-b [^b].\n\n[^b]: Another note.';
	const scans = spyOn(notes, 'readDocumentParts');
	try {
		for (const source of [a, b]) expect(crossrefs.scanCrossRefs(source)).toHaveLength(1);
		scans.mockClear();
		for (const source of [a, b]) expect(crossrefs.scanNoteReferences(source)).toHaveLength(1);
		expect(scans).not.toHaveBeenCalled();
		expect(crossrefs.scanNoteReferences('New ' + a)[0].start).toBe(a.indexOf('[^a]') + 4);
		expect(scans).toHaveBeenCalledTimes(1);
	} finally {
		scans.mockRestore();
	}
});

// A paper of the sections named, each open in an editor where `texts` has it
async function openPaper(name: string, sections: string[], body = '', frontmatter = '') {
	// Not its default export, whose spies a named import never calls
	const fs = await import('node:fs');
	const folder = join(directory, name);
	fs.mkdirSync(folder);
	const at = (file: string) => join(folder, file);
	const table = (label: string) => '| a |\n|---|\n| 1 |\n\n: A table {#tbl-' + label + '}\n';
	doc = TextDocument.create(uri, 'markdown', 1, frontmatter + sections.map(s => '{{< include ' + name + '/' + s + ' >}}\n\n').join('') + body);
	const editBook = () => TextDocument.update(doc, [{ text: doc.getText() + ' x' }], doc.version + 1);
	const unknown = () => sent.filter(event => event.uri === doc.uri).at(-1)!.diagnostics.filter(d => d.message.startsWith('No figure')).map(d => doc.getText(d.range));
	const told = (file: string) => handlers.onDidChangeWatchedFiles({ changes: [{ uri: pathToFileURL(at(file)).href, type: lsp.FileChangeType.Changed }] });
	const open = (file: string, text: string) => {
		const chapter = TextDocument.create(pathToFileURL(at(file)).href, 'markdown', 1, text);
		chapters.set(chapter.uri, chapter);
		return chapter;
	};
	const close = () => { chapters.clear(); handlers.onShutdown(); };
	return { fs, promises: fs.promises, at, table, editBook, unknown, told, open, close, check: () => server._runValidationPipeline(doc) };
}

test('an edit to a paper reads only the sections that changed, and never stops for the disk', async () => {
	const paper = await openPaper('reads', ['a.md', 'b.md', 'link.md', 'none.md'], '@tbl-a @tbl-b @tbl-c');
	const { fs, promises, at, table } = paper;
	writeFileSync(at('a.md'), table('a'));
	writeFileSync(at('b.md'), table('b'));
	writeFileSync(at('c.md'), table('c'));
	symlinkSync('c.md', at('link.md'));
	const inPaper = (path: unknown) => String(path).startsWith(at(''));
	// Ten seconds on, as one that just changed is read again
	const { now } = Date;
	const clock = spyOn(Date, 'now').mockImplementation(() => now() + 10_000);
	const spies = {
		opened: spyOn(promises, 'open'),
		blocking: [spyOn(fs, 'openSync'), spyOn(fs, 'statSync'), spyOn(fs.realpathSync, 'native')],
	};
	const opened = () => spies.opened.mock.calls.map(([path]) => path).filter(inPaper).map(path => String(path).slice(at('').length + 1));
	try {
		await paper.check();
		expect(paper.unknown()).toEqual([]);
		expect(opened().sort()).toEqual(['a.md', 'b.md', 'link.md']);
		for (const changed of [undefined, 'b.md', undefined, 'c.md']) {
			if (changed) writeFileSync(at(changed), table('new'));
			paper.editBook();
			spies.opened.mockClear();
			for (const spy of spies.blocking) spy.mockClear();
			await paper.check();
			expect(opened()).toEqual(changed ? [changed === 'c.md' ? 'link.md' : changed] : []);
			// No look at a section stops the server
			expect(spies.blocking.flatMap(spy => spy.mock.calls.map(([path]) => path)).filter(inPaper)).toEqual([]);
		}
		expect(paper.unknown()).toEqual(['@tbl-b', '@tbl-c']);
	} finally {
		for (const spy of [clock, spies.opened, ...spies.blocking]) spy.mockRestore();
		paper.close();
	}
});

test('a section that changes while its paper is read is checked as it is in the end', async () => {
	const paper = await openPaper('races', ['a.md', 'b.md'], '@tbl-old @tbl-new @tbl-typed');
	const { promises, at, table } = paper;
	writeFileSync(at('a.md'), table('old'));
	writeFileSync(at('b.md'), 'B\n');
	const b = paper.open('b.md', 'B\n');
	const change = (call: 'stat' | 'open', path: string, then: () => void) => {
		const original = promises[call] as Function;
		let done = false;
		return spyOn(promises, call).mockImplementation((async (...args: unknown[]) => {
			const result = original.apply(promises, args);
			// Missing or not
			await result.catch(() => {});
			if (args[0] === path && !done) {
				done = true;
				then();
			}
			return result;
		}) as never);
	};
	const rewrite = (label: string) => () => {
		writeFileSync(at('a.md'), table(label));
		paper.told('a.md');
	};
	const type = (text: string) => () => {
		TextDocument.update(b, [{ text }], b.version + 1);
		handlers.change({ document: b });
	};
	const check = async (spy: { mockRestore(): void }) => {
		try {
			await paper.check();
		} finally {
			spy.mockRestore();
		}
		// As the check that change asked for finds this one done
		await paper.check();
		return paper.unknown();
	};
	try {
		// The first read, before the server knows the paper's sections
		expect(await check(change('stat', at('a.md'), rewrite('new')))).toEqual(['@tbl-old', '@tbl-typed']);
		paper.editBook();
		// One with nothing to read again but what changed
		expect(await check(change('stat', at('b.md'), rewrite('old')))).toEqual(['@tbl-new', '@tbl-typed']);
		writeFileSync(at('a.md'), table('other'));
		paper.editBook();
		expect(await check(change('open', at('a.md'), rewrite('new')))).toEqual(['@tbl-old', '@tbl-typed']);
		// Typed in an open section, not saved
		paper.editBook();
		expect(await check(change('stat', at('a.md'), type(table('typed'))))).toEqual(['@tbl-old']);
		// Made as it's found missing
		rmSync(at('a.md'));
		paper.editBook();
		expect(await check(change('stat', at('a.md'), rewrite('old')))).toEqual(['@tbl-new']);
		rewrite('new')();
		paper.editBook();
		// Closed, so its text on disk counts
		paper.editBook();
		expect(await check(change('stat', at('a.md'), () => chapters.clear()))).toEqual(['@tbl-old', '@tbl-typed']);
	} finally {
		paper.close();
	}
});

test('a check that a change comes in is right in the end, though nothing else tells of it', async () => {
	const paper = await openPaper('meanwhile', ['a.md', 'b.md'], '@tbl-old @tbl-new');
	const { promises, at, table } = paper;
	writeFileSync(at('a.md'), table('old'));
	writeFileSync(at('b.md'), 'B\n');
	const a = { uri: pathToFileURL(at('a.md')).href, languageId: 'markdown', version: 1, text: table('old') };
	const { stat } = promises;
	const during = async (then: () => void) => {
		paper.editBook();
		// Once a.md's time is known
		const looks = spyOn(promises, 'stat').mockImplementation((async (path: string) => {
			const result = await stat(path);
			if (path === at('a.md')) {
				looks.mockRestore();
				then();
			}
			return result;
		}) as never);
		await paper.check();
		await paper.check();
		return paper.unknown();
	};
	try {
		await paper.check();
		expect(paper.unknown()).toEqual(['@tbl-new']);
		// Saved and closed, in a file opened with no folder, whose changes no
		// watcher tells of
		handlers.onDidOpenTextDocument({ textDocument: a });
		expect(await during(() => {
			writeFileSync(at('a.md'), table('new'));
			handlers.onDidCloseTextDocument({ textDocument: a });
		})).toEqual(['@tbl-old']);
		// Changed before the check, which is told of another file's change
		writeFileSync(at('a.md'), table('old') + '\nMore.\n');
		expect(await during(() => paper.told('b.md'))).toEqual(['@tbl-new']);
	} finally {
		paper.close();
	}
});

test('a paper is checked again where a section changed as it was read, not where another file did', async () => {
	const paper = await openPaper('mixed', ['a.md', 'b.md'], '@tbl-old @tbl-new');
	const { promises, at, table } = paper;
	writeFileSync(at('a.md'), table('old'));
	writeFileSync(at('b.md'), 'B\n');
	const b = paper.open('b.md', 'B\n'), letter = paper.open('letter.md', 'Dear reader\n');
	const { stat } = promises;
	const again = () => server._validationTimers.has(uri);
	// Once the time of a.md, which nothing tells of, is known
	const during = async (then: () => void) => {
		handlers.onShutdown();
		paper.editBook();
		const looks = spyOn(promises, 'stat').mockImplementation((async (path: string) => {
			const result = await stat(path);
			if (path === at('a.md')) {
				looks.mockRestore();
				then();
			}
			return result;
		}) as never);
		await paper.check();
	};
	const type = (chapter: TextDocument) => {
		TextDocument.update(chapter, [{ text: chapter.getText() + 'x' }], chapter.version + 1);
		handlers.change({ document: chapter });
	};
	const { now } = Date;
	const clock = spyOn(Date, 'now').mockImplementation(() => now() + 10_000);
	try {
		// The first check, before the server knows the paper's sections
		await during(() => type(b));
		expect(again()).toBe(true);
		await paper.check();
		expect(paper.unknown()).toEqual(['@tbl-new']);
		// One that has b.md as it is now, but a.md as it was
		await during(() => {
			writeFileSync(at('a.md'), table('new') + '\nMore.\n');
			type(b);
		});
		expect(paper.unknown()).toEqual(['@tbl-new']);
		expect(again()).toBe(true);
		await paper.check();
		expect(paper.unknown()).toEqual(['@tbl-old']);
		await during(() => type(letter));
		expect(again()).toBe(false);
		const looks = spyOn(promises, 'stat');
		await paper.check();
		expect(looks.mock.calls.filter(([path]) => path === at('a.md'))).toHaveLength(1);
		looks.mockRestore();
	} finally {
		clock.mockRestore();
		paper.close();
	}
});

test('checks asked for while a slow drive is read add one read more, not one each', async () => {
	const paper = await openPaper('backlog', ['a.md', 'b.md'], '@tbl-a');
	const { promises, at, table } = paper;
	writeFileSync(at('a.md'), table('a'));
	writeFileSync(at('b.md'), 'B\n');
	const b = paper.open('b.md', 'B\n');
	const { stat } = promises;
	let answer = () => {};
	const waiting = new Promise<void>(resolve => { answer = resolve; });
	const slow = spyOn(promises, 'stat').mockImplementation((async (path: string) => {
		await waiting;
		return stat(path);
	}) as never);
	// Not those of the check of each include, whose file it looks for too
	const { SectionFiles } = await import('../src/lsp/section-files');
	const looks = spyOn(SectionFiles.prototype as unknown as { look(path: string): Promise<void> }, 'look');
	try {
		const checks = [paper.check()];
		// As someone types in a section, stopping now and then
		for (let n = 0; n < 6; n++) {
			TextDocument.update(b, [{ text: b.getText() + 'x' }], b.version + 1);
			handlers.change({ document: b });
			checks.push(paper.check());
			await Bun.sleep(2);
		}
		answer();
		await Promise.all(checks);
		expect(looks.mock.calls.filter(([path]) => path === at('a.md'))).toHaveLength(2);
		expect(paper.unknown()).toEqual([]);
	} finally {
		slow.mockRestore();
		looks.mockRestore();
		paper.close();
	}
});

test('a section in a folder no longer in the workspace is looked at no more', async () => {
	const extra = directory + '-extra', section = join(extra, 's.md');
	const names = ['a.md', 'b.md', 'c.md'];
	const paper = await openPaper('own', ['../../' + basename(extra) + '/s.md', ...names]);
	const { fs, promises, at, table } = paper;
	fs.mkdirSync(extra);
	for (const file of [...names.map(at), section]) writeFileSync(file, table('s'));
	let changed!: Function;
	Object.assign(connection, { workspace: { onDidChangeWorkspaceFolders: (listener: Function) => { changed = listener; } } });
	const folder = { uri: pathToFileURL(extra).href, name: 'extra' };
	handlers.onInitialize({ capabilities: { workspace: { workspaceFolders: true } }, workspaceFolders: [folder] });
	handlers.onInitialized();
	const { open } = promises;
	const opened: string[] = [];
	const reads = spyOn(promises, 'open').mockImplementation((async (path: string, ...rest: []) => {
		opened.push(path);
		const file = await open(path, ...rest);
		// While the section still waits for its turn, last
		if (path !== section) changed({ added: [], removed: [folder] });
		return file;
	}) as never);
	const looks = spyOn(promises, 'stat');
	const outside = () => sent.filter(event => event.uri === uri).at(-1)!.diagnostics.some(d => d.message.includes('outside the project'));
	try {
		await paper.check();
		expect(opened.sort()).toEqual(names.map(at));
		expect(outside()).toBe(true);
		reads.mockRestore();
		changed({ added: [folder], removed: [] });
		await paper.check();
		expect(outside()).toBe(false);
		// One the last check had
		changed({ added: [], removed: [folder] });
		looks.mockClear();
		await paper.check();
		expect(outside()).toBe(true);
		expect(looks.mock.calls.map(([path]) => path)).not.toContain(section);
	} finally {
		reads.mockRestore();
		looks.mockRestore();
		paper.close();
		rmSync(extra, { recursive: true });
	}
});

test('a section of two papers shows the values of the one opened first, whichever is read first', async () => {
	const paper = await openPaper('two', ['shared.md', 'a.md', 'b.md', 'c.md', 'd.md'], '', '---\nvalues: two/one.json\n---\n\n');
	const { at } = paper;
	writeFileSync(at('one.json'), '{"n": 111}');
	writeFileSync(at('two.json'), '{"n": 222}');
	for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) writeFileSync(at(name), 'Words\n');
	const other = paper.open('other.md', '---\nvalues: two.json\n---\n\n{{< include shared.md >}}\n');
	const shared = paper.open('shared.md', '{{< var n >}}\n');
	const shown = async () => (await handlers.onHover({ textDocument: { uri: shared.uri }, position: { line: 0, character: 8 } })).contents.value.split('\n')[0];
	try {
		// The other has fewer files to read, so it's done first
		await Promise.all([doc, other, shared].map(server._runValidationPipeline));
		expect(await shown()).toBe('**111**');
		TextDocument.update(shared, [{ text: '{{< var n >}} x\n' }], 2);
		handlers.change({ document: shared });
		await Promise.all([doc, other, shared].map(server._runValidationPipeline));
		expect(await shown()).toBe('**111**');
		paper.editBook();
		await paper.check();
		expect(await shown()).toBe('**111**');
	} finally {
		paper.close();
	}
});

test('an edit to one section reads the other open ones, and their values file, once', async () => {
	const names = ['a.md', 'b.md', 'c.md', 'd.md'];
	const paper = await openPaper('open', names, '', '---\nvalues: open/v.json\n---\n\n');
	const { fs, at, table } = paper;
	writeFileSync(at('v.json'), '{"n": 1}');
	const text = (name: string) => 'Chapter ' + name + ' {{< var n >}} @tbl-' + name[0] + '\n\n' + table(name[0]);
	const open = names.map(name => (writeFileSync(at(name), text(name)), paper.open(name, text(name))));
	for (const chapter of [...open, doc]) await server._runValidationPipeline(chapter);
	const scans = spyOn(notes, 'readDocumentParts'), times = spyOn(fs, 'statSync'), papers = spyOn(crossrefs, 'scanCrossRefLabels');
	try {
		TextDocument.update(open[0], [{ text: 'Edited ' + text('a.md') }], 2);
		handlers.change({ document: open[0] });
		// As one that starts while another waits for a slow drive
		await Promise.all([server._runValidationPipeline(doc), server._runValidationPipeline(doc)]);
		expect(papers).toHaveBeenCalledTimes(1);
		// The paper, which has them all, but none of the others by itself
		const read = scans.mock.calls.map(([source]) => names.filter(name => source.includes('Chapter ' + name)).length);
		expect(read).toContain(4);
		expect(read).not.toContain(1);
		// Once for each check, not for each open section
		expect(times.mock.calls.filter(([path]) => path === at('v.json')).length).toBeLessThanOrEqual(2);
		expect(sent.filter(event => event.uri === open[3].uri).at(-1)!.diagnostics).toEqual([]);
	} finally {
		for (const spy of [scans, times, papers]) spy.mockRestore();
		paper.close();
	}
});
