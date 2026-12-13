import { expect, test } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { notesAsText } from './notes-as-text';
import { findRangeTextForId, findCommentIdAtOffset } from './comment-language';
import { getCompletionContextAtOffset, scanCitationUsages } from './citekey-language';
import { getCrossRefCompletionContext, scanCrossRefs, scanNoteReferences } from './crossref-language';

test('reads blank lines before a note continuation in linear time', () => {
	const time = (count: number) => {
		const blanks = '\n'.repeat(count);
		const text = '[^a]: note\n' + blanks + '    continued';
		expect(notesAsText(text)).toBe('\u00A0'.repeat(5) + ' note\n' + blanks + '\u00A0'.repeat(4) + 'continued');
		return fastestRun(() => notesAsText(text));
	};
	expect(growthOverSixteenfold(time, 1024)).toBeLessThan(GROWTH_LIMIT);
}, 30000);

for (const eol of ['\n', '\r\n', '\r']) {
	test('references inside a note’s HTML blocks are literal ' + JSON.stringify(eol), () => {
		const source = [
			'Study[^a]', '',
			'[^a]: <pre>', '    [@fake] @fig-fake [^b]', '    </pre>', '',
			'\t<table><tr><td>[@fake] @fig-fake [^b]</td></tr></table>', '',
			'    See [@real] @fig-real [^b].', '', '[^b]: Second.',
		].join(eol);
		expect(scanCitationUsages(source).map(u => u.keyStart)).toEqual([source.indexOf('real')]);
		expect(scanCrossRefs(source).map(u => u.start)).toEqual([source.indexOf('@fig-real')]);
		expect(scanNoteReferences(source).map(u => u.start)).toEqual([source.indexOf('[^a]'), source.indexOf('[^b].')]);
	});

	const text = [
		'Study[^a]', '',
		'[^a]: Example', '',
		'    ~~~markdown',
		'    [@fake] @fig-fake [^b] {#x}fake{/x}{#x>>Sample<<}',
		'    ~~~', '',
		'    [@real] @fig-real [^c] {#x}real{/x}{#x>>Check<<}',
	].join(eol);

	test('looks up references and comments in note prose outside a fenced example ' + JSON.stringify(eol), () => {
		expect(scanCitationUsages(text).map(u => u.keyStart)).toEqual([text.indexOf('real')]);
		expect(scanCrossRefs(text).map(u => u.start)).toEqual([text.indexOf('@fig-real')]);
		expect(scanNoteReferences(text).map(u => u.start)).toEqual([text.indexOf('[^a]'), text.indexOf('[^c]')]);
		expect(findRangeTextForId(text, 'x')).toBe('real');
		expect(findCommentIdAtOffset(text, text.indexOf('Sample'))).toBeUndefined();
		expect(findCommentIdAtOffset(text, text.indexOf('Check'))).toBe('x');
	});

	test('completes in a note continuation outside code ' + JSON.stringify(eol), () => {
		expect(getCompletionContextAtOffset(text, text.indexOf('real') + 2)?.prefix).toBe('re');
		expect(getCompletionContextAtOffset(text, text.indexOf('fake') + 2)).toBeUndefined();
		expect(getCrossRefCompletionContext(text, text.indexOf('fig-real') + 4)?.prefix).toBe('fig-');
		expect(getCrossRefCompletionContext(text, text.indexOf('fig-fake') + 4)).toBeUndefined();
	});
}

test('a fence on the definition line ends with its note and an indented example stays code', () => {
	const text = 'A[^a][^b]\n\n[^a]: ~~~\n\t[@example]\n[^b]: [@real]\n\n\t    [@code]\n\n\t[@last]';
	expect(scanCitationUsages(text).map(u => text.slice(u.keyStart, u.keyEnd))).toEqual(['real', 'last']);
});

test('a repeated label leaves the earlier note editable, excluding its code', () => {
	const text = 'A[^a]\n\n[^a]: Example\n\n    ~~~\n    [@example]\n    ~~~\n\n    [@earlier]\n\n[^a]: [@real]';
	expect(scanCitationUsages(text).map(u => u.key)).toEqual(['earlier', 'real']);
});

test('a code fence on the only line of a quoted note can have an info string', () => {
	const text = 'A[^a]\n\n[^a]: > ~~~md [@example]\n\nAfter [@real].';
	expect(scanCitationUsages(text).map(u => u.key)).toEqual(['real']);
});

test('the cursor just past a key still follows an @ inside unfinished code', () => {
	const text = '~~~\n[@sample';
	expect(getCompletionContextAtOffset(text, text.length)).toBeUndefined();
});
