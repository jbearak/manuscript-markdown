import { describe, expect, test } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { findNoteAt, findNoteReferences, scanNoteDefinitions } from './footnote-language';

const at = (text: string, needle: string, k = 0) => {
	let i = -1;
	for (let n = 0; n <= k; n++) i = text.indexOf(needle, i + 1);
	return i;
};

describe('notes in the LSP', () => {
	const doc = [
		'Text one[^a] and two[^b], again[^a].',
		'',
		'`code [^a]` and $x[^a]$ here.',
		'',
		'```',
		'[^a] in a fence',
		'```',
		'',
		'[^a]: The first note, with {++an addition++}.',
		'',
		'    A second paragraph[^b].',
		'',
		'[^b]: Note b.',
	].join('\n');

	test('a reference goes to its definition', () => {
		const note = findNoteAt(doc, at(doc, '[^a]') + 2)!;
		expect(note).toEqual({ label: 'a', start: at(doc, '[^a]'), end: at(doc, '[^a]') + 4, kind: 'reference' });
		const definition = scanNoteDefinitions(doc).get('a')!;
		expect(doc.slice(definition.start, definition.end)).toBe('[^a]');
		expect(definition.start).toBe(at(doc, '[^a]:'));
	});

	test("a definition's label is the definition", () => {
		const note = findNoteAt(doc, at(doc, '[^b]:') + 1)!;
		expect(note.kind).toBe('definition');
		expect(note.label).toBe('b');
	});

	test('references are those export reads, in notes too, not in code or equations', () => {
		const refsA = findNoteReferences(doc, 'a').map(r => doc.slice(r.start, r.end + 1));
		expect(refsA).toEqual(['[^a] ', '[^a].']);
		const refsB = findNoteReferences(doc, 'b');
		expect(refsB.map(r => r.start)).toEqual([at(doc, '[^b]'), at(doc, '[^b]', 1)]);
		expect(findNoteAt(doc, at(doc, '`code [^a]') + 7)).toBeUndefined();
		expect(findNoteAt(doc, at(doc, '[^a] in a fence') + 1)).toBeUndefined();
	});

	test("a note's text, as export reads it", () => {
		expect(scanNoteDefinitions(doc).get('a')!.body).toBe('The first note, with {++an addition++}.\n\nA second paragraph[^b].');
	});

	test('CRLF line ends keep offsets', () => {
		const crlf = doc.replace(/\n/g, '\r\n');
		const definition = scanNoteDefinitions(crlf).get('b')!;
		expect(crlf.slice(definition.start, definition.end)).toBe('[^b]');
		const refs = findNoteReferences(crlf, 'b');
		expect(refs.map(r => crlf.slice(r.start, r.end))).toEqual(['[^b]', '[^b]']);
		expect(refs[1].start).toBe(at(crlf, '[^b]', 1));
	});

	test('between two references, the one that starts there', () => {
		const text = 'Text[^a][^b].\n\n[^a]: A.\n\n[^b]: B.';
		expect(findNoteAt(text, at(text, '[^b]'))!.label).toBe('b');
		expect(findNoteAt(text, at(text, '[^b]') + 4)!.label).toBe('b');
	});

	test('looks up successive hovers without walking the document for each', () => {
		const time = (count: number) => {
			const lines = Array.from({ length: count }, (_, i) => 'Text[^n' + i + '].');
			const text = lines.join('\n\n') + '\n\n' + lines.map((_, i) => '[^n' + i + ']: Description.').join('\n');
			const offsets = [...text.matchAll(/Text\[/g)].map(match => match.index + 6);
			findNoteAt(text, offsets[0]);
			let found = 0;
			const ms = fastestRun(() => {
				found = 0;
				for (const offset of offsets) if (findNoteAt(text, offset)?.kind === 'reference') found++;
			});
			expect(found).toBe(count);
			return ms;
		};
		expect(growthOverSixteenfold(time, 128)).toBeLessThan(GROWTH_LIMIT);
	});

	test('uses the last duplicate definition and refreshes positions after an edit', () => {
		const text = 'A[^b][^a].\n\n[^b]: Old.\n[^a]: A.\n[^b]: New.';
		expect(findNoteAt(text, text.lastIndexOf('[^b]'))?.kind).toBe('definition');
		expect(findNoteAt(text, text.indexOf('[^a]:'))?.kind).toBe('definition');
		expect(findNoteReferences(text, 'b')).toEqual([{ label: 'b', start: 1, end: 5 }]);
		const edited = 'Edited ' + text;
		expect(findNoteAt(edited, 1)).toBeUndefined();
		expect(findNoteReferences(edited, 'b')).toEqual([{ label: 'b', start: 8, end: 12 }]);
	});

	test('locates only live HTML cell labels, past identical literals and CRLF line ends', () => {
		const text = '<table data-digits="2" title="[^n]">\r\n<tr><td>1</td><td title="> [^n]"><code>[^n]</code>\\[^n]<!-- [^n] -->'
			+ 'A[^n]</td><td>B[^n]</td></tr>\r\n</table>\r\n\r\n[^n]: Note.';
		const starts = [at(text, 'A[^n]') + 1, at(text, 'B[^n]') + 1];
		expect(findNoteReferences(text, 'n').map(ref => ref.start)).toEqual(starts);
		for (const start of starts) {
			const note = findNoteAt(text, start + 2)!;
			expect(note).toEqual({ label: 'n', start, end: start + 4, kind: 'reference' });
			expect(scanNoteDefinitions(text).get(note.label)?.body).toBe('Note.');
		}
		expect(findNoteAt(text, at(text, '[^n]') + 2)).toBeUndefined();
	});

	test('an escaped bracket is no reference', () => {
		const text = 'Not \\[^a] but [^a].\n\n[^a]: Note.';
		expect(findNoteReferences(text, 'a').map(r => r.start)).toEqual([at(text, '[^a].')]);
	});
});

describe('notes in other blocks', () => {
	test('in a link, a quote, a list, a table, CriticMarkup and HTML', () => {
		const text = [
			'[a link[^n] b](u) and ![alt[^n]](i.png)',
			'',
			'> Quoted[^n].',
			'',
			'- Item[^n]',
			'',
			'| A | B |',
			'|---|---|',
			'| x[^n] | y[^n] |',
			'',
			'Added {++text[^n]++} and <span>[^n]</span> and <!-- [^n] -->.',
			'',
			'[^n]: Note.',
		].join('\n');
		const found = findNoteReferences(text, 'n').map(r => r.start);
		const expected = [at(text, '[^n] b'), at(text, '[^n].'), at(text, '[^n]\n'), at(text, '[^n] |'), at(text, '[^n] |', 1), at(text, '[^n]++'), at(text, '[^n]</span>')];
		expect(found).toEqual(expected);
		for (const start of found) expect(text.slice(start, start + 4)).toBe('[^n]');
	});
});

describe('the notes of more than one open document', () => {
	test('are read once each, though lookups alternate between them', () => {
		const a = 'A[^1].\n\n[^1]: First.\n';
		const b = 'B[^2].\n\n[^2]: Second.\n';
		const first = scanNoteDefinitions(a);
		scanNoteDefinitions(b);
		expect(scanNoteDefinitions(a)).toBe(first);
	});
});
