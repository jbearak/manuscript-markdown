import { TextDocument } from 'vscode-languageserver-textdocument';
import { describe, test, expect } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseMd } from '../md-to-docx';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import {
	buildBibFieldLink,
	escapeMarkdownLinks,
	canonicalizeFsPath,
	fileEntryDisplayName,
	findBibFieldLinkAtLine,
	findBibFileFieldAtLine,
	findBibKeyAtOffset,
	findRepeatedBibFields,
	findCitekeyAtOffset,
	findUncitableBibKeys,
	findUsagesForKey,
	formatFileEntryMarkdown,
	fsPathToUri,
	getAccessLinksForEntry,
	getCompletionContextAtOffset,
	getFileEntriesForEntry,
	getRevealLabel,
	isInsideCitationSegmentAtOffset,
	parseFileFieldValue,
	parseBibDataFromText,
	pathsEqual,
	resolveFileEntryPath,
	resolveBibliographyPath,
	resolveBibliographyPathAsync,
	resolveWrittenBibliographyPathAsync,
	scanCitationUsages,
	writtenBibliographyCandidates,
} from './citekey-language';
import type { BibtexEntry } from '../bibtex-parser';

describe('scanCitationUsages', () => {
	test('extracts citekeys from grouped citations with locators', () => {
		const text = 'See [@smith2020, p. 12; @jones2019] for details.';
		const usages = scanCitationUsages(text);
		expect(usages.map((u) => u.key)).toEqual(['smith2020', 'jones2019']);
	});

	test('extracts citekeys from citations with prefixes', () => {
		const text = 'See [e.g., @smith2020; see also @jones2019] for details.';
		const usages = scanCitationUsages(text);
		expect(usages.map((u) => u.key)).toEqual(['smith2020', 'jones2019']);
		expect(text.slice(usages[0].keyStart, usages[0].keyEnd)).toBe('smith2020');
	});

	test('returns unique offsets for the same key cited in separate brackets', () => {
		const text = 'See [@smith2020] and later [@smith2020].';
		const usages = scanCitationUsages(text);
		expect(usages.map((u) => u.key)).toEqual(['smith2020', 'smith2020']);
		// Offsets must differ – each usage is a distinct location
		const offsets = usages.map((u) => u.keyStart);
		expect(new Set(offsets).size).toBe(offsets.length);
	});

	test('does not produce duplicates within a single bracket group', () => {
		const text = 'Reference [@smith2020; @jones2019].';
		const usages = scanCitationUsages(text);
		expect(usages).toHaveLength(2);
		expect(usages.map((u) => u.key)).toEqual(['smith2020', 'jones2019']);
	});

	test('handles same key repeated with locator variants', () => {
		const text = '[@smith2020, p. 1] and [@smith2020, ch. 3] and [@smith2020].';
		const usages = scanCitationUsages(text);
		expect(usages.map((u) => u.key)).toEqual(['smith2020', 'smith2020', 'smith2020']);
		const offsets = usages.map((u) => u.keyStart);
		expect(new Set(offsets).size).toBe(3);
	});
});

describe('citation keys as export reads them', () => {
	// Which the LSP read as letters, digits, _, : and -, where export reads a
	// key to its comma (see readCitationItem): so it reported part of a key
	// as missing, or none of one, took an e-mail address's domain for a key,
	// and found a key in a longer one
	test.each([
		['a key with a period', '[@smith.2020]', ['smith.2020']],
		['a key in letters of another language', '[@\u00E9t\u00E92020]', ['\u00E9t\u00E92020']],
		['a key with a slash, after a prefix and before a locator', '[see @a/b, p. 3]', ['a/b']],
		['a key with a space in it, which export reads to its comma', '[@smith 2020]', ['smith 2020']],
		['an e-mail address', '[write to me@example.com]', []],
		// Guard: keys of letters and digits, one with its author suppressed
		['keys of letters and digits', '[@a1; -@b2, p. 3]', ['a1', 'b2']],
	])('reads %s as export does', (_name, text, keys) => {
		expect(scanCitationUsages(text).map(usage => [usage.key, text.slice(usage.keyStart, usage.keyEnd)])).toEqual(keys.map(key => [key, key]));
	});

	// Which read from a segment's first [ to its ], so in `[text [@smith2020]]`
	// it read `text [@smith2020` as the citation, and the @ after a [, not a
	// space, as no key's. A citation starts at the [ export's citationEnd
	// reads it from: the first whose text starts with an @ or a -@, or has no
	// other [ before the ]
	test.each([
		['a citation in brackets, after text', '[text [@smith2020]]', ['smith2020']],
		['a citation two brackets deep', '[t [u [@a; @b]]]', ['a', 'b']],
		['a citation in brackets, after a prefixed one', '[see [see @a]]', ['a']],
		['a citation after an @ in text and a [', '[mail a@b [@c]]', ['c']],
		['a citation after an escaped [', '\\[x [@a]', ['a']],
		// Guards: a [ in a locator, which export reads as text in the item,
		// a [ in a key, and a citation after bracketed text; and brackets over
		// more than one line, whose keys are read as main read them, where
		// export reads the same: a citation over a line end, with CRLF, CR
		// alone, and in a blockquote
		['a [ in a locator', '[@a, see [@b]]', ['a']],
		['a [ in a key', '[@a[b]', ['a[b']],
		['a citation after bracketed text', '[a] [@b]', ['b']],
		['a citation over a line end', '[see\n@a, p.\n3]', ['a']],
		['items on two lines, with CRLF', '[@a;\r\n@b]', ['a', 'b']],
		['items on two lines, with CR', '[@a;\r@b]', ['a', 'b']],
		['a citation in a blockquote, its ] on the next line', '> [@smith2020\n> ]', ['smith2020']],
		['items on two lines of a blockquote in a blockquote', '> > [@a;\n> > @b]', ['a', 'b']],
	])('reads %s as export does', (_name, text, keys) => {
		expect(scanCitationUsages(text).map(usage => [usage.key, text.slice(usage.keyStart, usage.keyEnd)])).toEqual(keys.map(key => [key, key]));
		const runs = parseMd(text).flatMap(token => token.runs ?? []).filter(item => item.type === 'citation');
		expect(runs.flatMap(item => item.keys ?? [])).toEqual(keys);
	});

	// Brackets over more than one line, whose keys are read as main read
	// them, where export, which reads a block at a time, reads others: no
	// citation across a blank line, and none from an unfinished [@draft
	// across a heading
	test.each([
		['brackets with a blank line between', '[@a\n\nb]', ['a'], []],
		['brackets with a line of spaces between', '[@a\n  \nb]', ['a'], []],
		['brackets with a blank line between, with CRLF', '[@a\r\n\r\nb]', ['a'], []],
		['brackets with a blockquote\'s blank line between', '> [@a\n>\n> b]', ['a'], []],
		['a citation after a blank line in brackets', '[@a\n\n[@b]', ['a', 'b'], ['b']],
		['a citation after a heading, after an unfinished one', '[@draft\n# Heading\n[@smith2020]', ['draft', 'smith2020'], ['smith2020']],
	])('reads %s as main did', (_name, text, keys, exportKeys) => {
		expect(scanCitationUsages(text).map(usage => [usage.key, text.slice(usage.keyStart, usage.keyEnd)])).toEqual(keys.map(key => [key, key]));
		const runs = parseMd(text).flatMap(token => token.runs ?? []).filter(item => item.type === 'citation');
		expect(runs.flatMap(item => item.keys ?? [])).toEqual(exportKeys);
	});

	test('resolves complete keys across lines in diagnostics, hovers and references', () => {
		const text = '> [@one;\r\n> see @smith.2020, p. 3;\r\n> -@été/21; @a+b] and [write to\r\n> me@example.org]';
		const keys = ['one', 'smith.2020', 'été/21', 'a+b'];
		expect(parseMd(text).flatMap(t => t.runs ?? []).flatMap(r => r.keys ?? [])).toEqual(keys);
		expect(scanCitationUsages(text).map(u => u.key)).toEqual(keys);
		for (const key of keys) {
			const keyStart = text.indexOf(key);
			expect(findCitekeyAtOffset(text, keyStart + key.length)).toBe(key);
			expect(findUsagesForKey(text, key)).toEqual([{ key, keyStart, keyEnd: keyStart + key.length }]);
		}
		expect(findUsagesForKey(text, 'smith')).toEqual([]);
	});

	test('finds a key in the middle of a long wrapped citation, including after edits', () => {
		const group = '[@first;\n' + '@previous2020; '.repeat(40) + '\n@middle;\n' + '@later2021; '.repeat(45) + '@last]';
		const offset = group.indexOf('middle');
		expect(findCitekeyAtOffset(group, offset)).toBe('middle');
		expect(findCitekeyAtOffset(group.replace('middle', 'edited'), offset)).toBe('edited');
		expect(findCitekeyAtOffset(group, offset)).toBe('middle');
	});

	test('finds references for successive keys across two manuscripts without rescanning either', () => {
		const time = (n: number) => {
			const body = Array.from({ length: n }, (_, i) => 'See [@key' + i + '].\n\n').join('');
			const other = 'Other ' + body;
			let found = 0;
			const ms = fastestRun(() => {
				found = 0;
				for (let i = 0; i < n; i++) {
					found += findUsagesForKey(body, 'key' + i).length;
					found += findUsagesForKey(other, 'key' + i).length;
				}
			});
			expect(found).toBe(2 * n);
			return ms;
		};
		expect(growthOverSixteenfold(time, 32)).toBeLessThan(GROWTH_LIMIT);
		const before = '[@a; @b; @a]';
		expect(findUsagesForKey(before, 'a').map(u => u.keyStart)).toEqual([2, 10]);
		expect(findUsagesForKey(before.replace('@a', '@c'), 'a').map(u => u.keyStart)).toEqual([10]);
	});

	test('looks up successive citations in two open manuscripts without rescanning each', () => {
		const time = (n: number) => {
			const body = Array.from({ length: n }, (_, i) => 'Text [@key' + i + '] and `code`.\n\n').join('');
			const other = 'Other ' + body;
			const offsets = [...body.matchAll(/@key/g)].map(m => m.index);
			findCitekeyAtOffset(body, 0);
			findCitekeyAtOffset(other, 0);
			let found = 0;
			const ms = fastestRun(() => {
				found = 0;
				for (const at of offsets) {
					if (findCitekeyAtOffset(body, at)) found++;
					if (findCitekeyAtOffset(other, at + 6)) found++;
				}
			});
			expect(found).toBe(2 * n);
			return ms;
		};
		expect(growthOverSixteenfold(time, 64)).toBeLessThan(GROWTH_LIMIT);
	});

	test('finds the key of a citation in brackets after text at the cursor', () => {
		const text = '[text [@smith2020]]';
		expect(findCitekeyAtOffset(text, text.indexOf('smith') + 2)).toBe('smith2020');
	});

	// A guard: the key after a heading, after an unfinished citation, as main
	// found it, at the cursor and among the key's usages
	test('finds the key of a citation after a heading, after an unfinished one', () => {
		const text = '[@draft\n# Heading\n[@smith2020]';
		const at = text.indexOf('smith2020');
		expect(findCitekeyAtOffset(text, at + 2)).toBe('smith2020');
		expect(findUsagesForKey(text, 'smith2020')).toEqual([{ key: 'smith2020', keyStart: at, keyEnd: at + 'smith2020'.length }]);
	});

	// Each [ before a citation's own, and each line, is read once
	test.each([
		['a citation in brackets nested deep', (n: number) => '[x '.repeat(n) + '[@a]' + ']'.repeat(n)],
		['brackets over many lines', (n: number) => '[@a\n\n'.repeat(n) + ']'],
	])('reads %s in linear time', (_name, text) => {
		const time = (n: number) => {
			const input = text(n);
			return fastestRun(() => scanCitationUsages(input), 5);
		};
		expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
	}, 30000);

	// A regex's [^\]]*@[^\]]* tried from each [ ran in cubic time here,
	// which hung the server on a few KB of text
	test('reads many [@ with no ] in linear time', () => {
		// 90 KB, which the regex would have taken hours on
		const input = '[@a'.repeat(30000);
		expect(fastestRun(() => scanCitationUsages(input), 1)).toBeLessThan(1000);
	}, 60000);

	test('finds no usage of a key in a longer one', () => {
		expect(findUsagesForKey('[@smith.2020]', 'smith')).toEqual([]);
		expect(findUsagesForKey('[@smith.2020]', 'smith.2020')).toHaveLength(1);
	});

	test('completes a key with a period from all of it', () => {
		expect(getCompletionContextAtOffset('[@smith.20', 10)?.prefix).toBe('smith.20');
	});

	// A key with a ; or a ], which ends the citation's item or the citation
	// there, or a backtick, which can start code, so no citation can cite
	// it, and a guard, a key of other characters, which one can
	test.each([
		['a ;', '@article{a;b, title = {T}}', ['a;b']],
		['a ]', '@article{a]b, title = {T}}', ['a]b']],
		['a backtick', '@article{a`b, title = {T}}', ['a`b']],
		['other characters', "@article{a:b.c/d'e, title = {T}}", []],
	])('reports a .bib key with %s as one no citation can cite', (_name, text, keys) => {
		expect(findUncitableBibKeys(parseBibDataFromText('/tmp/test.bib', text).ranges).map(range => range.key)).toEqual(keys);
	});

	// BibTeX reads the first of a field given twice, but biber and this
	// extension the last, so the entry's key reports which fields
	test.each([
		['a field given twice', '@article{a, title = {A}, title = {B}}', [['a', 'title']]],
		['fields given twice, in other cases', '@article{a, Year = 1, title = {A}, YEAR = 2, Title = {B}}', [['a', 'year, title']]],
		['no field given twice', '@article{a, title = {A}}\n@book{a, title = {B}}', []],
	])('reports an entry with %s', (_name, text, entries) => {
		const reported = findRepeatedBibFields(parseBibDataFromText('/tmp/test.bib', text).ranges);
		expect(reported.map(range => [range.key, range.repeatedFields.join(', ')])).toEqual(entries);
	});
});

describe('path canonicalization', () => {
	test('pathsEqual treats symlink and real path as equal', () => {
		if (process.platform === 'win32') {
			return;
		}
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-lsp-paths-'));
		try {
			const realDir = path.join(tmpDir, 'real');
			const aliasDir = path.join(tmpDir, 'alias');
			fs.mkdirSync(realDir, { recursive: true });
			fs.symlinkSync(realDir, aliasDir, 'dir');
			const realBib = path.join(realDir, 'paper.bib');
			const aliasBib = path.join(aliasDir, 'paper.bib');
			fs.writeFileSync(realBib, '@article{smith2020, title={A}}');

			expect(pathsEqual(realBib, aliasBib)).toBe(true);
			expect(canonicalizeFsPath(realBib)).toBe(canonicalizeFsPath(aliasBib));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe('findCitekeyAtOffset', () => {
	test('finds key when cursor is on @ or key characters', () => {
		const text = 'See [@smith2020] and [@jones2019].';
		const atOffset = text.indexOf('@smith2020');
		const keyOffset = atOffset + 4;
		expect(findCitekeyAtOffset(text, atOffset)).toBe('smith2020');
		expect(findCitekeyAtOffset(text, keyOffset)).toBe('smith2020');
	});

	test('reads no citation whose ] or [ is in code, as scanCitationUsages does', () => {
		// A [ or ] in code bounds no citation, which a scan of the text from
		// the [ to the ] alone, whose ` it didn't close, read as one
		for (const [text, offset] of [['[@a` ]`', 1], ['`a [`@b ]', 5]] as const) {
			expect(scanCitationUsages(text)).toEqual([]);
			expect(findCitekeyAtOffset(text, offset)).toBeUndefined();
			expect(findCitekeyAtOffset(text, offset + 1)).toBeUndefined();
		}
	});

	test('finds a key that code follows with the cursor just past it, as scanCitationUsages does', () => {
		// The cursor is in the code, but on the key's end, as just before a ]
		const text = '[@n`x`]';
		expect(scanCitationUsages(text).map((u) => [u.key, u.keyEnd])).toEqual([['n', 3]]);
		expect(findCitekeyAtOffset(text, 3)).toBe('n');
		expect(findCitekeyAtOffset(text, 4)).toBeUndefined();
	});
});

describe('getCompletionContextAtOffset', () => {
	test('returns completion context inside citation lists', () => {
		const text = 'Text [@smi]';
		const offset = text.indexOf(']'); // cursor after "smi"
		const ctx = getCompletionContextAtOffset(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx?.prefix).toBe('smi');
	});

	test('returns completion context when citation bracket is not closed yet', () => {
		const text = 'Text [@smi';
		const offset = text.length;
		const ctx = getCompletionContextAtOffset(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx?.prefix).toBe('smi');
	});

	test('returns completion context for bare citation after space', () => {
		const text = 'see @smi';
		const offset = text.length;
		const ctx = getCompletionContextAtOffset(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx?.prefix).toBe('smi');
	});

	test('does not return completion context for email address', () => {
		const text = 'user@domain';
		const offset = text.length;
		expect(getCompletionContextAtOffset(text, offset)).toBeUndefined();
	});

	test('does not return completion context when letter directly precedes @', () => {
		const text = 'first-last@domain';
		const offset = text.length;
		expect(getCompletionContextAtOffset(text, offset)).toBeUndefined();
	});

	test('does not return completion context when hyphen directly precedes @', () => {
		expect(getCompletionContextAtOffset('-@key', 5)).toBeUndefined();
	});

	test('returns completion context for unclosed bracket when ] exists on later line', () => {
		const text = 'See [@smi\nOther text [@key2]';
		const offset = text.indexOf('\n'); // end of first line
		const ctx = getCompletionContextAtOffset(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx?.prefix).toBe('smi');
	});

	test('returns completion context just before semicolon delimiter in citation list', () => {
		const text = 'Text [@smith2020; @jones2019]';
		const semicolonOffset = text.indexOf(';');
		const ctx = getCompletionContextAtOffset(text, semicolonOffset);
		expect(ctx).toBeDefined();
		expect(ctx?.prefix).toBe('smith2020');
	});

	test('returns undefined immediately after semicolon delimiter in citation list', () => {
		const text = 'Text [@smith2020; @jones2019]';
		const semicolonOffset = text.indexOf(';');
		const ctx = getCompletionContextAtOffset(text, semicolonOffset + 1);
		expect(ctx).toBeUndefined();
	});
});
describe('isInsideCitationSegmentAtOffset', () => {
	test('returns true for semicolon delimiter in grouped citation', () => {
		const text = 'Text [@smith2020; @jones2019]';
		const semicolonOffset = text.indexOf(';');
		expect(isInsideCitationSegmentAtOffset(text, semicolonOffset)).toBe(true);
	});
	test('returns true for semicolon delimiter after locator text', () => {
		const text = 'Text [@smith2020, p. 12; @jones2019]';
		const semicolonOffset = text.indexOf(';');
		expect(isInsideCitationSegmentAtOffset(text, semicolonOffset)).toBe(true);
	});
});

describe('resolveBibliographyPath', () => {
	test('resolves frontmatter bibliography path and normalizes .bib extension', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-lsp-bib-'));
		try {
			const markdownPath = path.join(tmpDir, 'paper.md');
			const bibPath = path.join(tmpDir, 'refs', 'library.bib');
			fs.mkdirSync(path.dirname(bibPath), { recursive: true });
			fs.writeFileSync(
				markdownPath,
				'---\n' +
					'bibliography: refs/library\n' +
					'---\n\n' +
					'Body [@smith2020].\n'
			);
			fs.writeFileSync(bibPath, '@article{smith2020,\n  title={A}\n}\n');
			const markdownText = fs.readFileSync(markdownPath, 'utf8');
			const resolved = resolveBibliographyPath(fsPathToUri(markdownPath), markdownText, [tmpDir]);
			expect(resolved).toBe(bibPath);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('falls back to same-base .bib when frontmatter is absent', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-lsp-fallback-'));
		try {
			const markdownPath = path.join(tmpDir, 'draft.md');
			const bibPath = path.join(tmpDir, 'draft.bib');
			fs.writeFileSync(markdownPath, 'Body [@smith2020].\n');
			fs.writeFileSync(bibPath, '@article{smith2020,\n  title={A}\n}\n');
			const markdownText = fs.readFileSync(markdownPath, 'utf8');
			const resolved = resolveBibliographyPath(fsPathToUri(markdownPath), markdownText, [tmpDir]);
			expect(resolved).toBe(bibPath);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe('the bibliography files the server tries', () => {
	test('tries a relative path beside the document, then in each workspace root', () => {
		const dir = path.join(os.tmpdir(), 'docs');
		const roots = [path.join(os.tmpdir(), 'a'), path.join(os.tmpdir(), 'b')];
		expect(writtenBibliographyCandidates('refs/library', dir, roots)).toEqual([
			path.join(dir, 'refs', 'library.bib'), path.join(roots[0], 'refs', 'library.bib'), path.join(roots[1], 'refs', 'library.bib'),
		]);
		expect(writtenBibliographyCandidates('refs.bib', dir, [])).toEqual([path.join(dir, 'refs.bib')]);
	});

	test('tries a path that starts with / in each workspace root, then as written', () => {
		const roots = [path.join(os.tmpdir(), 'a'), path.join(os.tmpdir(), 'b')];
		expect(writtenBibliographyCandidates('/shared', 'docs', roots)).toEqual([
			path.join(roots[0], 'shared.bib'), path.join(roots[1], 'shared.bib'), '/shared.bib',
		]);
	});

	test('resolves each frontmatter the same way, sync and async, and as written without the fallback', async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-lsp-candidates-'));
		try {
			const root = path.join(tmpDir, 'root');
			const docDir = path.join(root, 'doc');
			for (const file of [path.join(docDir, 'paper.bib'), path.join(docDir, 'local.bib'), path.join(root, 'local.bib'), path.join(root, 'shared.bib')]) {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, '@article{a,\n  title={A}\n}\n');
			}
			const uri = fsPathToUri(path.join(docDir, 'paper.md'));
			const fallback = path.join(docDir, 'paper.bib');
			for (const [bibliography, written] of [
				[undefined, undefined],
				['local', path.join(docDir, 'local.bib')],
				['shared.bib', path.join(root, 'shared.bib')],
				['/local', path.join(root, 'local.bib')],
				['missing', undefined],
				['/missing', undefined],
			] as const) {
				const text = bibliography === undefined ? 'Text.\n' : '---\nbibliography: ' + bibliography + '\n---\n';
				expect(resolveBibliographyPath(uri, text, [root])).toBe(written ?? fallback);
				expect(await resolveBibliographyPathAsync(uri, text, [root])).toBe(written ?? fallback);
				if (bibliography !== undefined) {
					expect(await resolveWrittenBibliographyPathAsync(uri, bibliography, [root])).toBe(written);
				}
			}
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe('parseBibDataFromText / findBibKeyAtOffset', () => {
	test('maps citation keys to declaration offsets in BibTeX', () => {
		const text =
			'@article{smith2020,\n  title = {One},\n}\n\n' +
			'@book{jones2019,\n  title = {Two},\n}\n';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.entries.has('smith2020')).toBe(true);
		expect(parsed.entries.has('jones2019')).toBe(true);

		const smithOffset = parsed.keyOffsets.get('smith2020');
		expect(smithOffset).toBeDefined();
		expect(findBibKeyAtOffset(parsed, (smithOffset ?? 0) + 2)).toBe('smith2020');
	});

	test('maps key offset after opening brace when key appears in entry type', () => {
		const text = '@book{book,\n  title = {One},\n}\n';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.keyOffsets.get('book')).toBe(text.indexOf('{book') + 1);
	});

	test('does not record an offset for an @type{key, inside a field value', () => {
		// `ref1` is prose inside a note, not a declaration — jumping to it would
		// land the user in the middle of another entry's field.
		const text = '@article{key1,\n  note = {see @book{ref1, p.5}},\n  year = {2020}\n}\n';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.keyOffsets.has('key1')).toBe(true);
		expect(parsed.keyOffsets.has('ref1')).toBe(false);
	});

	test('does not record an offset for an entry with no closing brace', () => {
		// The entry never parses, so there is no declaration to navigate to.
		const text = '@article{broken,\n  title = {no close brace';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.entries.size).toBe(0);
		expect(parsed.keyOffsets.has('broken')).toBe(false);
	});

	test('still locates an entry recovered after a malformed one', () => {
		// A user mid-edit with a brace temporarily missing must not lose
		// go-to-definition on every entry below the damage. The parser marks
		// these ranges untrusted for mutation, but navigation still uses them.
		const text = '@article{broken,\n  title = {unterminated\n\n@article{good,\n  year = {2021}\n}';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.entries.has('good')).toBe(true);
		expect(parsed.keyOffsets.get('good')).toBe(text.lastIndexOf('{good') + 1);
		expect(parsed.ranges.every(r => !r.trusted)).toBe(true);
	});

	test('reuses line offsets for definitions until that bibliography changes', () => {
		const text = '@book{old, title={Old}}\r\n@book{new, title={New}}';
		const bib = parseBibDataFromText('test.bib', text);
		const positions = bib.positions;
		expect(positions.positionAt(bib.keyOffsets.get('new')!)).toEqual({ line: 1, character: 6 });
		const other = parseBibDataFromText('other.bib', text);
		expect(other.positions.offsetAt({ line: 1, character: 6 })).toBe(text.indexOf('new'));
		expect(bib.positions).toBe(positions);
		const edited = parseBibDataFromText('test.bib', '\n' + text);
		expect(edited.positions.positionAt(edited.keyOffsets.get('new')!)).toEqual({ line: 2, character: 6 });
	});

	test('locates declaration keys without iterating over the bibliography per hover', () => {
		const text = Array.from({ length: 1024 }, (_, i) => '@book{key' + i + ', title={T}}\n').join('');
		const parsed = parseBibDataFromText('test.bib', text);
		let reads = 0;
		const ranges = parsed.ranges;
		parsed.ranges = new Proxy(ranges, {
			get(target, key, receiver) {
				if (key !== 'length') reads++;
				return Reflect.get(target, key, receiver);
			},
		});
		const offsets = parsed.keyOffsets;
		parsed.keyOffsets[Symbol.iterator] = function* () {
			for (const pair of offsets.entries()) {
				reads++;
				yield pair;
			}
		};
		for (const range of ranges) expect(findBibKeyAtOffset(parsed, range.keyStart)).toBe(range.key);
		expect(reads).toBeLessThan(16 * ranges.length);
	});

	test('keeps the first declaration when a key is repeated', () => {
		const text = '@article{dup, doi = {10.1/a}}\n@article{dup, doi = {10.2/b}}\n';
		const parsed = parseBibDataFromText('/tmp/test.bib', text);
		expect(parsed.keyOffsets.get('dup')).toBe(text.indexOf('{dup') + 1);
		// Both occurrences remain visible via ranges, even though entries collapses.
		expect(parsed.ranges).toHaveLength(2);
		expect(findBibKeyAtOffset(parsed, text.lastIndexOf('dup') + 3)).toBe('dup');
		expect(findBibKeyAtOffset(parsed, text.indexOf('doi'))).toBeUndefined();
	});
});


describe('findBibFieldLinkAtLine', () => {
	// A lazy value between runs of whitespace backtracked cubically on a
	// line with no } or " to end it: 4,000 spaces took 8 s on each hover
	test('reads a line of spaces with no } or " in linear time', () => {
		// (enough that the cubic regex took seconds)
		const spaces = ' '.repeat(4000);
		for (const line of ['doi={' + spaces, 'url = "' + spaces, 'doi={' + spaces + 'x' + spaces + '}']) {
			expect(fastestRun(() => findBibFieldLinkAtLine(line), 1)).toBeLessThan(1000);
		}
		expect(fastestRun(() => findBibFileFieldAtLine('file={' + spaces), 1)).toBeLessThan(1000);
		expect(findBibFieldLinkAtLine('doi={' + spaces + '}')).toBeUndefined();
		expect(findBibFieldLinkAtLine('  doi = { 10.1234/test \t},')?.value).toBe('10.1234/test');
		expect(findBibFileFieldAtLine('  file = { :a.pdf:PDF }')?.[0].filePath).toBe('a.pdf');
	}, 60000);

	test('detects DOI with brace delimiters', () => {
		const result = findBibFieldLinkAtLine('  doi = {10.1234/test},');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('doi');
		expect(result!.value).toBe('10.1234/test');
		expect(result!.url).toBe('https://doi.org/10.1234/test');
		expect(result!.label).toBe('Access via DOI');
	});

	test('detects DOI with quote delimiters', () => {
		const result = findBibFieldLinkAtLine('  doi = "10.1234/test",');
		expect(result).toBeDefined();
		expect(result!.url).toBe('https://doi.org/10.1234/test');
	});

	test('detects ISBN with brace delimiters', () => {
		const result = findBibFieldLinkAtLine('  isbn = {978-0-306-40615-7},');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('isbn');
		expect(result!.value).toBe('978-0-306-40615-7');
		expect(result!.url).toBe('https://search.worldcat.org/isbn/978-0-306-40615-7');
		expect(result!.label).toBe('Look up ISBN');
	});

	test('detects ISSN with brace delimiters', () => {
		const result = findBibFieldLinkAtLine('  issn = {0028-0836},');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('issn');
		expect(result!.value).toBe('0028-0836');
		expect(result!.url).toBe('https://portal.issn.org/resource/ISSN/0028-0836');
		expect(result!.label).toBe('Look up ISSN');
	});

	test('is case-insensitive for field name', () => {
		const result = findBibFieldLinkAtLine('  DOI = {10.1234/test},');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('doi');
	});

	test('returns undefined for empty value', () => {
		expect(findBibFieldLinkAtLine('  doi = {},')).toBeUndefined();
	});

	test('returns undefined for non-link fields', () => {
		expect(findBibFieldLinkAtLine('  title = {Some Title},')).toBeUndefined();
		expect(findBibFieldLinkAtLine('  author = {Smith, John},')).toBeUndefined();
	});

	test('returns undefined for entry header lines', () => {
		expect(findBibFieldLinkAtLine('@article{smith2020,')).toBeUndefined();
	});

	test('returns invalid for malformed DOI', () => {
		const result = findBibFieldLinkAtLine('  doi = {not-a-doi},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
		expect(result!.url).toBeUndefined();
		expect(result!.label).toContain('Invalid DOI');
	});

	test('accepts DOI with parentheses and percent-encodes them in URL', () => {
		const result = findBibFieldLinkAtLine('  doi = {10.1002/(SICI)1097-0258},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBeUndefined();
		expect(result!.url).toBe('https://doi.org/10.1002/%28SICI%291097-0258');
	});

	test('returns invalid for malformed ISBN', () => {
		const result = findBibFieldLinkAtLine('  isbn = {abc-not-isbn},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
		expect(result!.url).toBeUndefined();
		expect(result!.label).toContain('Invalid ISBN');
	});

	test('returns invalid for malformed ISSN', () => {
		const result = findBibFieldLinkAtLine('  issn = {not-an-issn},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
		expect(result!.url).toBeUndefined();
		expect(result!.label).toContain('Invalid ISSN');
	});

	test('accepts ISSN without hyphen', () => {
		const result = findBibFieldLinkAtLine('  issn = {00280836},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBeUndefined();
		expect(result!.url).toBe('https://portal.issn.org/resource/ISSN/00280836');
	});

	test('accepts unhyphenated ISBN-10 with X check digit', () => {
		const result = findBibFieldLinkAtLine('  isbn = {030640615X},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBeUndefined();
		expect(result!.url).toBe('https://search.worldcat.org/isbn/030640615X');
	});

	test('handles doubly-braced DOI value', () => {
		const result = findBibFieldLinkAtLine('  doi = {{10.1234/test}},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBeUndefined();
		expect(result!.value).toBe('10.1234/test');
		expect(result!.url).toBe('https://doi.org/10.1234/test');
	});

	test('accepts ISBN-10', () => {
		const result = findBibFieldLinkAtLine('  isbn = {0-306-40615-2},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBeUndefined();
		expect(result!.url).toBe('https://search.worldcat.org/isbn/0-306-40615-2');
	});
});

describe('code-region filtering', () => {
	test('scanCitationUsages returns no usages for citation inside inline code', () => {
		const text = 'Some text `[@smith2020]` more text';
		const usages = scanCitationUsages(text);
		expect(usages).toEqual([]);
	});

	test('scanCitationUsages returns usage for citation outside code', () => {
		const text = 'See [@smith2020] for details.';
		const usages = scanCitationUsages(text);
		expect(usages).toHaveLength(1);
		expect(usages[0].key).toBe('smith2020');
	});

	test('scanCitationUsages returns only outside usages when citations are both inside and outside code', () => {
		const text = '`[@inside]` some text [@outside]';
		const usages = scanCitationUsages(text);
		expect(usages).toHaveLength(1);
		expect(usages[0].key).toBe('outside');
	});

	test('scanCitationUsages returns no usages for citation inside fenced code block', () => {
		const text = '```\n[@smith2020]\n```';
		const usages = scanCitationUsages(text);
		expect(usages).toEqual([]);
	});

	test('findCitekeyAtOffset returns undefined for position inside inline code', () => {
		const text = 'Some `@key` here';
		// offset pointing to 'k' in @key inside backticks
		const offset = text.indexOf('@key') + 1;
		expect(findCitekeyAtOffset(text, offset)).toBeUndefined();
	});

	test('findCitekeyAtOffset returns key for position outside code', () => {
		const text = 'See [@key] here';
		const offset = text.indexOf('@key') + 1;
		expect(findCitekeyAtOffset(text, offset)).toBe('key');
	});

	test('scanCitationUsages finds citation when code span contains [ that could anchor greedy match', () => {
		const text = '`[ ` [@a]';
		const usages = scanCitationUsages(text);
		expect(usages).toHaveLength(1);
		expect(usages[0].key).toBe('a');
	});

	test('findCitekeyAtOffset finds citation after code span with bracket', () => {
		const text = '`[ ` [@a]';
		const offset = text.indexOf('@a') + 1;
		expect(findCitekeyAtOffset(text, offset)).toBe('a');
	});
});

function makeEntry(fields: Record<string, string>): BibtexEntry {
	return { type: 'article', key: 'test2020', fields: new Map(Object.entries(fields)) };
}

describe('buildBibFieldLink', () => {
	test('builds DOI link', () => {
		const result = buildBibFieldLink('doi', '10.1234/test');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('doi');
		expect(result!.url).toBe('https://doi.org/10.1234/test');
		expect(result!.label).toBe('Access via DOI');
		expect(result!.invalid).toBeUndefined();
	});

	test('builds ISBN link', () => {
		const result = buildBibFieldLink('isbn', '978-0-306-40615-7');
		expect(result).toBeDefined();
		expect(result!.url).toBe('https://search.worldcat.org/isbn/978-0-306-40615-7');
		expect(result!.label).toBe('Look up ISBN');
	});

	test('builds ISSN link', () => {
		const result = buildBibFieldLink('issn', '0028-0836');
		expect(result).toBeDefined();
		expect(result!.url).toBe('https://portal.issn.org/resource/ISSN/0028-0836');
		expect(result!.label).toBe('Look up ISSN');
	});

	test('builds URL link for valid http URL', () => {
		const result = buildBibFieldLink('url', 'https://example.com/paper');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('url');
		expect(result!.url).toBe('https://example.com/paper');
		expect(result!.label).toBe('Access via URL');
		expect(result!.invalid).toBeUndefined();
	});

	test('builds URL link for http URL', () => {
		const result = buildBibFieldLink('url', 'http://example.com');
		expect(result).toBeDefined();
		expect(result!.url).toBe('http://example.com');
	});

	test('returns invalid for non-http URL', () => {
		const result = buildBibFieldLink('url', 'ftp://example.com');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
		expect(result!.label).toContain('Invalid URL');
	});

	test('returns invalid for scheme-only URL with no host', () => {
		const result = buildBibFieldLink('url', 'https://');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
	});

	test('returns invalid for URL containing whitespace', () => {
		const result = buildBibFieldLink('url', 'https://example.com bad');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
	});

	test.each(['https://doi.org/10.1234/a_B', 'http://dx.doi.org/10.1234/a_B', 'doi:10.1234/a_B', '10.1234/a\\_B', '10.1234/a{\\_}B'])('links the DOI of %s', written => {
		expect(buildBibFieldLink('doi', written)).toMatchObject({ url: 'https://doi.org/10.1234/a_B', label: 'Access via DOI' });
	});

	test.each(['https://e.org/a\\_b', 'https://e.org/a{\\_}b', '\\url{https://e.org/a_b}'])('links the URL of %s', written => {
		expect(buildBibFieldLink('url', written)).toMatchObject({ value: written, url: 'https://e.org/a_b', label: 'Access via URL' });
	});

	test('returns invalid for a link that holds no DOI', () => {
		expect(buildBibFieldLink('doi', 'https://doi.org/')?.label).toBe('Invalid DOI: https://doi.org/');
	});

	test('returns invalid for malformed DOI', () => {
		const result = buildBibFieldLink('doi', 'not-a-doi');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
	});

	test('returns undefined for unknown field', () => {
		expect(buildBibFieldLink('title', 'Some Title')).toBeUndefined();
	});

	test('returns undefined for empty value', () => {
		expect(buildBibFieldLink('doi', '')).toBeUndefined();
		expect(buildBibFieldLink('doi', '  ')).toBeUndefined();
	});

	test('strips outer braces from value', () => {
		const result = buildBibFieldLink('doi', '{10.1234/test}');
		expect(result).toBeDefined();
		expect(result!.value).toBe('10.1234/test');
	});

	test('is case-insensitive for field name', () => {
		const result = buildBibFieldLink('DOI', '10.1234/test');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('doi');
	});
});

describe('getAccessLinksForEntry', () => {
	test('returns empty array when entry has no link fields', () => {
		const entry = makeEntry({ title: 'Some Paper', author: 'Smith' });
		expect(getAccessLinksForEntry(entry)).toEqual([]);
	});

	test('returns single link for entry with DOI only', () => {
		const entry = makeEntry({ doi: '10.1234/test' });
		const links = getAccessLinksForEntry(entry);
		expect(links).toHaveLength(1);
		expect(links[0].fieldName).toBe('doi');
	});

	test('returns multiple links in order: doi, isbn, issn, url', () => {
		const entry = makeEntry({
			url: 'https://example.com',
			issn: '0028-0836',
			doi: '10.1234/test',
		});
		const links = getAccessLinksForEntry(entry);
		expect(links).toHaveLength(3);
		expect(links.map(l => l.fieldName)).toEqual(['doi', 'issn', 'url']);
	});

	test('skips invalid fields', () => {
		const entry = makeEntry({
			doi: 'not-a-doi',
			isbn: '978-0-306-40615-7',
		});
		const links = getAccessLinksForEntry(entry);
		expect(links).toHaveLength(1);
		expect(links[0].fieldName).toBe('isbn');
	});

	test('returns all four link types when present', () => {
		const entry = makeEntry({
			doi: '10.1234/test',
			isbn: '978-0-306-40615-7',
			issn: '0028-0836',
			url: 'https://example.com',
		});
		const links = getAccessLinksForEntry(entry);
		expect(links).toHaveLength(4);
		expect(links.map(l => l.fieldName)).toEqual(['doi', 'isbn', 'issn', 'url']);
	});

	test('requires lowercase field keys (bibtex parser normalizes these)', () => {
		const entry = makeEntry({
			DOI: '10.1234/test',
			ISBN: '978-0-306-40615-7',
			ISSN: '0028-0836',
			URL: 'https://example.com',
		});
		const links = getAccessLinksForEntry(entry);
		expect(links).toHaveLength(0);
	});
});

describe('findBibFieldLinkAtLine — url field', () => {
	test('keeps a quoted search and a final brace group in the URL just as on the entry', () => {
		const field = 'url = {https://example.org/search?q="study"&id={23}},';
		const entry = parseBibDataFromText('/project/paper.bib', '@misc{k, ' + field + '}').entries.get('k')!;
		const link = findBibFieldLinkAtLine(field);
		expect(link?.value).toBe('https://example.org/search?q="study"&id={23}');
		expect(getAccessLinksForEntry(entry)).toEqual([link!]);
		expect(findBibFieldLinkAtLine('url = {https://example.org/{unfinished}')).toBeUndefined();
	});

	test('detects url with brace delimiters', () => {
		const result = findBibFieldLinkAtLine('  url = {https://example.com/paper},');
		expect(result).toBeDefined();
		expect(result!.fieldName).toBe('url');
		expect(result!.url).toBe('https://example.com/paper');
		expect(result!.label).toBe('Access via URL');
	});

	test('detects url with quote delimiters', () => {
		const result = findBibFieldLinkAtLine('  url = "https://example.com/paper",');
		expect(result).toBeDefined();
		expect(result!.url).toBe('https://example.com/paper');
	});

	test('returns invalid for non-http url field', () => {
		const result = findBibFieldLinkAtLine('  url = {ftp://files.example.com},');
		expect(result).toBeDefined();
		expect(result!.invalid).toBe(true);
		expect(result!.label).toContain('Invalid URL');
	});
});

// --- File field tests ---

describe('parseFileFieldValue', () => {
	test('keeps a drive letter and unescapes colons in attachments without a type', () => {
		const field = 'file = {C:\\Research\\paper.pdf;D\\:/Documents/notes.pdf;docs/title\\:part.pdf;paper.pdf:PDF}';
		const entry = parseBibDataFromText('/project/paper.bib', '@misc{k, ' + field + '}').entries.get('k')!;
		for (const files of [findBibFileFieldAtLine(field), getFileEntriesForEntry(entry)]) {
			expect(files?.map(file => [file.filePath, file.fileType])).toEqual([
				['C:\\Research\\paper.pdf', ''], ['D:/Documents/notes.pdf', ''],
				['docs/title:part.pdf', ''], ['paper.pdf', 'PDF'],
			]);
		}
	});

	test('parses single file entry with standard format', () => {
		const entries = parseFileFieldValue('Paper.pdf:/path/to/paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].description).toBe('Paper.pdf');
		expect(entries[0].filePath).toBe('/path/to/paper.pdf');
		expect(entries[0].fileType).toBe('PDF');
		expect(entries[0].fileName).toBe('paper.pdf');
	});

	test('parses multiple file entries separated by semicolons', () => {
		const entries = parseFileFieldValue('Paper.pdf:/path/to/paper.pdf:PDF;Supplement:/path/to/supp.pdf:PDF');
		expect(entries).toHaveLength(2);
		expect(entries[0].description).toBe('Paper.pdf');
		expect(entries[0].filePath).toBe('/path/to/paper.pdf');
		expect(entries[1].description).toBe('Supplement');
		expect(entries[1].filePath).toBe('/path/to/supp.pdf');
	});

	test('handles empty description (JabRef format)', () => {
		const entries = parseFileFieldValue(':/path/to/paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].description).toBe('');
		expect(entries[0].filePath).toBe('/path/to/paper.pdf');
		expect(entries[0].fileType).toBe('PDF');
	});

	test('handles relative paths', () => {
		const entries = parseFileFieldValue(':paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('paper.pdf');
		expect(entries[0].fileName).toBe('paper.pdf');
	});

	test('handles paths with spaces', () => {
		const entries = parseFileFieldValue('My Paper:/path/to/my paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('/path/to/my paper.pdf');
	});

	test('handles escaped colons in paths', () => {
		const entries = parseFileFieldValue(':C\\:/Users/test/paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('C:/Users/test/paper.pdf');
	});

	test('handles bare Windows drive-letter path without description', () => {
		const entries = parseFileFieldValue('C:/Users/test/paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].description).toBe('');
		expect(entries[0].filePath).toBe('C:/Users/test/paper.pdf');
		expect(entries[0].fileType).toBe('PDF');
	});

	test('does not treat multi-char first segment as drive letter', () => {
		const entries = parseFileFieldValue('Paper:/path/to/file.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].description).toBe('Paper');
		expect(entries[0].filePath).toBe('/path/to/file.pdf');
	});

	test('handles escaped semicolons', () => {
		const entries = parseFileFieldValue(':path/to/file\\;v2.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('path/to/file;v2.pdf');
	});

	test('returns empty array for empty value', () => {
		expect(parseFileFieldValue('')).toEqual([]);
		expect(parseFileFieldValue('  ')).toEqual([]);
	});

	test('strips outer braces', () => {
		const entries = parseFileFieldValue('{Paper.pdf:/path/to/paper.pdf:PDF}');
		expect(entries).toHaveLength(1);
		expect(entries[0].description).toBe('Paper.pdf');
	});

	test('skips empty segments from trailing semicolons', () => {
		const entries = parseFileFieldValue(':paper.pdf:PDF;');
		expect(entries).toHaveLength(1);
	});

	test('handles two-part format as Path:Type', () => {
		const entries = parseFileFieldValue('paper.pdf:PDF');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('paper.pdf');
		expect(entries[0].fileType).toBe('PDF');
	});

	test('handles single value with no colons', () => {
		const entries = parseFileFieldValue('/path/to/paper.pdf');
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('/path/to/paper.pdf');
		expect(entries[0].description).toBe('');
		expect(entries[0].fileType).toBe('');
	});

	test('handles application/pdf file type', () => {
		const entries = parseFileFieldValue('Paper:/path/to/paper.pdf:application/pdf');
		expect(entries).toHaveLength(1);
		expect(entries[0].fileType).toBe('application/pdf');
	});
});

describe('findBibFileFieldAtLine', () => {
	test('keeps attachments after quoted titles and grouped characters in the file field', () => {
		for (const field of [
			'file = {Doe - "Study":docs/Study.pdf:PDF;Appendix:docs/Methods {2}.pdf:PDF},',
			'file = "Doe - {"Study"}:docs/Study.pdf:PDF;Appendix:docs/Methods {2}.pdf:PDF",',
		]) {
			const entry = parseBibDataFromText('/project/paper.bib', '@misc{k, ' + field + '}').entries.get('k')!;
			const files = findBibFileFieldAtLine(field);
			expect(files?.map(f => f.filePath)).toEqual(['docs/Study.pdf', 'docs/Methods {2}.pdf']);
			expect(files).toEqual(getFileEntriesForEntry(entry));
		}
		expect(findBibFileFieldAtLine('file = {Missing "end"')).toBeUndefined();
	});

	test('detects file field with brace delimiters', () => {
		const result = findBibFileFieldAtLine('  file = {Paper.pdf:/path/to/paper.pdf:PDF},');
		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
		expect(result![0].filePath).toBe('/path/to/paper.pdf');
	});

	test('detects file field with quote delimiters', () => {
		const result = findBibFileFieldAtLine('  file = "Paper.pdf:/path/to/paper.pdf:PDF",');
		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
	});

	test('is case-insensitive for field name', () => {
		const result = findBibFileFieldAtLine('  File = {:/path/to/paper.pdf:PDF},');
		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
	});

	test('returns undefined for empty file field', () => {
		expect(findBibFileFieldAtLine('  file = {},')).toBeUndefined();
	});

	test('returns undefined for non-file fields', () => {
		expect(findBibFileFieldAtLine('  doi = {10.1234/test},')).toBeUndefined();
		expect(findBibFileFieldAtLine('  title = {Some Title},')).toBeUndefined();
	});

	test('returns undefined for citekey lines', () => {
		expect(findBibFileFieldAtLine('@article{smith2020,')).toBeUndefined();
	});

	test('detects multiple files in one field', () => {
		const result = findBibFileFieldAtLine('  file = {Paper:/a.pdf:PDF;Supp:/b.pdf:PDF},');
		expect(result).toBeDefined();
		expect(result).toHaveLength(2);
	});
});

describe('getFileEntriesForEntry', () => {
	test('returns empty array when entry has no file field', () => {
		const entry = makeEntry({ title: 'Some Paper', author: 'Smith' });
		expect(getFileEntriesForEntry(entry)).toEqual([]);
	});

	test('returns file entries for entry with file field', () => {
		const entry = makeEntry({ file: ':/path/to/paper.pdf:PDF' });
		const entries = getFileEntriesForEntry(entry);
		expect(entries).toHaveLength(1);
		expect(entries[0].filePath).toBe('/path/to/paper.pdf');
	});

	test('returns multiple file entries', () => {
		const entry = makeEntry({ file: 'Paper:/a.pdf:PDF;Supplement:/b.pdf:PDF' });
		const entries = getFileEntriesForEntry(entry);
		expect(entries).toHaveLength(2);
	});
});

describe('fileEntryDisplayName', () => {
	test('uses description when provided', () => {
		expect(fileEntryDisplayName({ description: 'Paper', filePath: '/a.pdf', fileType: 'PDF', fileName: 'a.pdf' })).toBe('Paper');
	});

	test('falls back to fileName when no description', () => {
		expect(fileEntryDisplayName({ description: '', filePath: '/path/to/a.pdf', fileType: 'PDF', fileName: 'a.pdf' })).toBe('a.pdf');
	});
});

describe('resolveFileEntryPath', () => {
	const absPath = process.platform === 'win32' ? 'C:\\docs\\path.pdf' : '/absolute/path.pdf';
	const bibDir = process.platform === 'win32' ? 'C:\\home\\user\\refs' : '/home/user/refs';

	test('returns absolute paths unchanged', () => {
		expect(resolveFileEntryPath(absPath, bibDir)).toBe(absPath);
	});

	test('resolves relative paths against bib directory', () => {
		const result = resolveFileEntryPath('paper.pdf', bibDir);
		expect(result).toBe(path.join(bibDir, 'paper.pdf'));
	});

	test('resolves nested relative paths', () => {
		const result = resolveFileEntryPath('files/paper.pdf', bibDir);
		expect(result).toBe(path.join(bibDir, 'files', 'paper.pdf'));
	});
});

describe('formatFileEntryMarkdown', () => {
	test('produces markdown with open and reveal links', () => {
		const md = formatFileEntryMarkdown('paper.pdf', '/path/to/paper.pdf');
		expect(md).toContain('**paper.pdf**');
		expect(md).toContain('[Open file]');
		expect(md).toContain('command:manuscript-markdown.openBibFile');
		expect(md).toContain('command:manuscript-markdown.revealBibFile');
	});

	test('encodes file path in command URI', () => {
		const md = formatFileEntryMarkdown('paper.pdf', '/path/to/paper.pdf');
		const encoded = encodeURIComponent(JSON.stringify(['/path/to/paper.pdf']));
		expect(md).toContain(encoded);
	});

	test('encodes parentheses, as an unbalanced one would end the link', () => {
		const md = formatFileEntryMarkdown('paper.pdf', '/path/to/paper (draft.pdf');
		expect(md).toContain('paper%20%28draft.pdf');
		expect(md).not.toContain('(draft');
	});

	test('uses platform-appropriate reveal label', () => {
		const md = formatFileEntryMarkdown('paper.pdf', '/path/to/paper.pdf');
		expect(md).toContain(getRevealLabel());
	});

	test('leaves out the reveal link where the window can\'t reveal a file, as over SSH', () => {
		const md = formatFileEntryMarkdown('paper.pdf', '/path/to/paper.pdf', false);
		expect(md).toContain('command:manuscript-markdown.openBibFile');
		expect(md).not.toContain('command:manuscript-markdown.revealBibFile');
		expect(md).not.toContain(getRevealLabel());
	});

	test('escapes markdown-special characters in display name', () => {
		const md = formatFileEntryMarkdown('review [final].pdf', '/path/to/file.pdf');
		expect(md).toContain('review \\[final\\].pdf');
		expect(md).toContain('[Open file]');
	});
});


// Hovers render as Markdown that may run the extension's trusted commands,
// so text from a .bib or .md must not be able to start a link of its own.
describe('hover link injection', () => {
	const injected = 'https://a.org/x)[Run](command:manuscript-markdown.openBibFile?%5B%22%2Fetc%2Fpasswd%22%5D';
	test('a url field stays one link', () => {
		const link = buildBibFieldLink('url', injected);
		expect(link?.invalid).toBeFalsy();
		const md = `[${link!.label}](${link!.url})`;
		expect(md.match(/\]\(/g)).toHaveLength(1);
		expect(md).not.toContain(')[');
	});
	test('a backslash or angle bracket in a url field adds no link', () => {
		const MarkdownIt = require('markdown-it');
		for (const value of ['https://a.org/x\\', 'https://a.org/x\\<https://b.org/>', 'https://a.org/<command:x>']) {
			const link = buildBibFieldLink('url', value)!;
			const html: string = new MarkdownIt().renderInline(`[${link.label}](${link.url})`);
			expect(html.match(/<a /g)).toHaveLength(1);
			expect(html.startsWith('<a href="https://a.org/')).toBe(true);
		}
	});
	test('an IPv6 host keeps its brackets', () => {
		expect(buildBibFieldLink('url', 'https://[2001:db8::1]/x')?.url).toBe('https://[2001:db8::1]/x');
	});
	test('a url with balanced parentheses still links to the same address', () => {
		expect(buildBibFieldLink('url', 'https://en.wikipedia.org/wiki/Foo_(bar)')?.url)
			.toBe('https://en.wikipedia.org/wiki/Foo_%28bar%29');
	});
	test('escapeMarkdownLinks leaves no bracket, angle or backslash unescaped', () => {
		const out = escapeMarkdownLinks('A [Run](command:x) <command:y> \\[z]');
		expect(out).toBe('A \\[Run\\](command:x) \\<command:y\\> \\\\\\[z\\]');
		expect(escapeMarkdownLinks('**Bold** _it_')).toBe('**Bold** _it_');
	});
});

describe('citation lookups outside literal text', () => {
	test.each([
		['backticks in separate paragraphs', 'Start ` here.\r\n\r\n[@real] and `[@code]`'],
		['a comment before a following code example', '{>> ` <<} `\n\n`[@code]` and [@real]'],
		['backticks in separate cells', 'A | B\n---|---\nx ` | [@real] `'],
		['code containing an escaped pipe', 'A | B\n---|---\n`x \\| [@code]` | [@real]'],
		['unmatched backticks in successive table rows', '| A |\n|---|\n| x ` |\n| [@real] ` |'],
		['a link in a pipe cell', 'A | B\n---|---\n[follow @jane](url) | [@real]'],
		['a comment quoting a citation', 'A {>>See [@draft] {>>or [@old]<<}<<} [@real]'],
		['a comment with an unmatched backtick', 'A {#c>> ` <<} [@real] `'],
		['a code span before a comment', 'A `{>> [@code]` [@real] {>> [@draft] <<}'],
		['a quoted opener in an HTML block', '<pre>{>></pre>\n\n[@real] <<}'],
		['an HTML comment in a pipe table', '| A | B |\n|---|---|\n| <!-- [@draft] --> | [@real] |'],
		['a quoted HTML comment opener', 'See `<!--` [@real] -->'],
		['an HTML comment quoting a backtick', 'See <!-- ` --> [@real] `'],
		['an escaped comment opener', '\\{>> [@real] <<}'],
		['a wrapped link', '[follow\r\n@jane](url) and [@real]'],
		['an escaped prefix', '[see \\*also\\* @real]'],
		['an HTML block', '<table><tr><td>[@literal]</td></tr></table>\n\n[@real]'],
		['an HTML comment', 'See <!-- [@literal] --> [@real]'],
		['an escaped bracket', '\\[@literal] and \\\\[@real]'],
		['a nested citation after an escaped opener', '\\[@literal [@real]]'],
		['a link', '[follow @jane](https://example.org) [@real]'],
		['a reference link', '[follow @jane][site] [@real]\n\n[site]: https://example.org'],
		['a prefixed one before a note in a link', '[a [see @jane][^1] b](url) [see @real][^1]\n\n[^1]: n'],
		['one in a change in a link', '[a {++[see @jane][^1]++}](url) and [b][^1] [see @real][^1]\n\n[^1]: n'],
		['one in a reference link', '[a [see @jane][^1]][site] [see @real][^1]\n\n[^1]: n\n\n[site]: https://example.org'],
		['one in a reference link whose label has a colon', '[a [see @jane][^1]][who:2020] [see @real][^1]\n\n[^1]: n\n\n[who:2020]: https://example.org'],
		['a [ in code before a ](', '`[` [see @real][^1] ](url)\n\n[^1]: n'],
		['one in a link in a note', 'Text[^1]\n\n[^1]: Source [a [see @jane][^2]](url) [see @real][^2]\n\n[^2]: n'],
		['one in a link in a pipe cell', '| A |\n|---|\n| [a [see @jane][^1]](url) [see @real][^1] |\n\n[^1]: n'],
		['a shortcut link and its definition', '[follow \\@jane] [@real]\n\n[follow \\@jane]: https://example.org'],
		['an emphasized prefix', '[*follow* @jane] [@real]'],
		['a code prefix', '[`follow` @jane] [@real]'],
		['frontmatter', '---\r\ntitle: "[@draft]"\r\n---\r\n[@real]'],
		['a note after a paragraph break', 'Text[^1]\n\n[^1]: Source\n\n    [@real]'],
	])('finds only the citation next to %s', (_name, text) => {
		const keyStart = text.indexOf('real');
		expect(scanCitationUsages(text)).toEqual([{ key: 'real', keyStart, keyEnd: keyStart + 4 }]);
		expect(findCitekeyAtOffset(text, keyStart)).toBe('real');
	});
});

describe('a bracket left open in a link definition', () => {
	test('leaves the definition\'s own items out and finds a later citation', () => {
		const text = '[site]: /url "see [@draft"\n[@real]\n';
		expect(scanCitationUsages(text).map(usage => usage.key)).toEqual(['real']);
	});
});

test('successive bibliography keys reuse every open chapter, until edited or reopened', () => {
	const body = Array.from({ length: 128 }, (_, i) => 'See [@key' + i + '].\n\n').join('');
	let reads = 0;
	const chapters = Array.from({ length: 6 }, (_, i) => {
		const doc = TextDocument.create('file:///' + i + '.md', 'markdown', 1, '# Chapter ' + i + '\n\n' + body);
		return new Proxy(doc, {
			get(target, prop) {
				if (prop === 'getText') return () => { reads++; return target.getText(); };
				return Reflect.get(target, prop);
			},
		});
	});
	for (let i = 0; i < 128; i++) {
		for (const doc of chapters) expect(findUsagesForKey(doc, 'key' + i)).toHaveLength(1);
	}
	expect(reads).toBe(chapters.length);
	const first = chapters[0];
	TextDocument.update(first, [{ text: '[@new]' }], 2);
	expect(findUsagesForKey(first, 'key0')).toEqual([]);
	expect(findUsagesForKey(first, 'new')[0].keyStart).toBe(2);
	const reopened = TextDocument.create(first.uri, 'markdown', 2, 'After [@new]');
	expect(findUsagesForKey(reopened, 'new')[0].keyStart).toBe(8);
});
