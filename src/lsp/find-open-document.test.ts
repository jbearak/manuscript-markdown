import { describe, test, expect } from 'bun:test';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { canonicalCache, canonicalizeFsPathAsync, findOpenDocumentForPath, invalidateCanonicalCache } from './citekey-language';

function openDocuments(uris: string[]) {
	const docs = uris.map(uri => ({ uri }));
	return {
		get: (uri: string) => docs.find(doc => doc.uri === uri),
		all: () => docs,
	};
}

describe('findOpenDocumentForPath', () => {
	const fsPath = path.resolve('/no-such-dir/refs/a:b.bib');

	test('finds a document whose URI is the one fsPathToUri makes', async () => {
		const uri = pathToFileURL(fsPath).toString();
		expect((await findOpenDocumentForPath(openDocuments([uri]), fsPath))?.uri).toBe(uri);
	});

	test('finds a document whose URI encodes the path differently, keeping its URI', async () => {
		// VS Code encodes ':' in a path as %3A; pathToFileURL doesn't
		const uri = pathToFileURL(fsPath).toString().replace('a:b.bib', 'a%3Ab.bib');
		expect(uri).not.toBe(pathToFileURL(fsPath).toString());
		expect((await findOpenDocumentForPath(openDocuments([uri]), fsPath))?.uri).toBe(uri);
	});

	test('finds no document at another path', async () => {
		const other = pathToFileURL(path.resolve('/no-such-dir/refs/other.bib')).toString();
		expect(await findOpenDocumentForPath(openDocuments([other, 'untitled:Untitled-1']), fsPath)).toBeUndefined();
	});

	test('uses the remaining alias when the indexed document closes', async () => {
		const uri = pathToFileURL(fsPath).href;
		const first = uri.replace('a:b', 'a%3Ab');
		const second = uri.replace('a:b', '%61:b');
		const documents = openDocuments([first, second]);
		const index = {};
		expect((await findOpenDocumentForPath(documents, fsPath, index))?.uri).toBe(first);
		documents.all().shift();
		expect((await findOpenDocumentForPath(documents, fsPath, index))?.uri).toBe(second);
	});

	test('stops rebuilding the alias index when open editors keep changing', async () => {
		const alias = pathToFileURL(fsPath).href.replace('a:b', 'a%3Ab');
		const documents = openDocuments([alias]);
		const index = { membershipVersion: 0 };
		const found = await findOpenDocumentForPath({
			get: documents.get,
			all() {
				if (index.membershipVersion < 10) index.membershipVersion++;
				return documents.all();
			},
		}, fsPath, index);
		expect(found).toBeUndefined();
		expect(index.membershipVersion).toBeLessThan(10);
	});

	test('prefers an exact URI opened while resolving aliases', async () => {
		const uri = pathToFileURL(fsPath).href;
		const documents = openDocuments([uri.replace('a:b', 'a%3Ab')]);
		const index = { membershipVersion: 0 };
		const lookup = findOpenDocumentForPath({
			get: documents.get,
			all() {
				const snapshot = documents.all().slice();
				queueMicrotask(() => {
					documents.all().push({ uri });
					index.membershipVersion++;
				});
				return snapshot;
			},
		}, fsPath, index);
		expect((await lookup)?.uri).toBe(uri);
	});
});

test('a workspace search checks each open path once, including alternate URI spellings', async () => {
	const paths = Array.from({ length: 64 }, (_, i) => path.resolve('/no-such-dir/paper:' + i + '.bib'));
	const uris = paths.map(file => pathToFileURL(file).href.replace('paper:', 'paper%3A'));
	let reads = 0;
	const docs = new Map(uris.map(uri => [uri, { get uri() { reads++; return uri; } }]));
	const documents = { all: () => [...docs.values()], get: (uri: string) => docs.get(uri) };
	const index = {};
	for (const file of paths) {
		expect(await findOpenDocumentForPath(documents, file, index)).toBe(docs.get(pathToFileURL(file).href.replace('paper:', 'paper%3A')));
		expect(await findOpenDocumentForPath(documents, file + '.other', index)).toBeUndefined();
	}
	expect(reads).toBeLessThanOrEqual(2 * paths.length);
});

test('an invalidated path cannot be put back by a pending lookup', async () => {
	const file = path.resolve('/no-such-dir/changing.bib');
	const pending = canonicalizeFsPathAsync(file);
	invalidateCanonicalCache(file);
	await pending;
	expect(canonicalCache.get(file)).toBeUndefined();
});
