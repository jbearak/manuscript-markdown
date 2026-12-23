import { expect, test } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { readDocumentParts } from './notes-as-text';
import { findRangeTextForId, findCommentIdAtOffset } from './comment-language';
import { getCompletionContextAtOffset, scanCitationUsages } from './citekey-language';
import { getCrossRefCompletionContext, scanCrossRefs, scanNoteReferences } from './crossref-language';

test('reads blank lines before a note continuation in linear time', () => {
	const time = (count: number) => {
		const blanks = '\n'.repeat(count);
		const text = '[^a]: note\n' + blanks + '    continued';
		let note: string | undefined;
		let at: number | undefined;
		const time = fastestRun(() => readDocumentParts(text, (source, offset, inNote) => {
			if (!inNote) return;
			note = source;
			at = offset(source.indexOf('continued'));
		}));
		expect(note).toBe('note\n' + blanks + 'continued');
		expect(at).toBe(text.indexOf('continued'));
		return time;
	};
	expect(growthOverSixteenfold(time, 1024)).toBeLessThan(GROWTH_LIMIT);
}, 30000);

for (const eol of ['\n', '\r\n', '\r']) {
	test('only a note reference in a table cell is live inside a note’s HTML blocks ' + JSON.stringify(eol), () => {
		const source = [
			'Study[^a]', '',
			'[^a]: <pre>', '    [@fake] @fig-fake [^b]', '    </pre>', '',
			'\t<table><tr><td>[@fake] @fig-fake [^b]</td></tr></table>', '',
			'    See [@real] @fig-real [^b].', '', '[^b]: Second.',
		].join(eol);
		expect(scanCitationUsages(source).map(u => u.keyStart)).toEqual([source.indexOf('real')]);
		expect(scanCrossRefs(source).map(u => u.start)).toEqual([source.indexOf('@fig-real')]);
		expect(scanNoteReferences(source).map(u => u.start)).toEqual([source.indexOf('[^a]'), source.indexOf('[^b]</td>'), source.indexOf('[^b].')]);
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

for (const eol of ['\n', '\r\n', '\r']) {
	test('an inline code span cannot run into the next note ' + JSON.stringify(eol), () => {
		const text = [
			'A[^a][^b]', '',
			'[^a]: Use a ` here. [@smith] @fig-map [^c] {#n}text{/n}{#n>>check<<}',
			'[^b]: Use a ` here too. ``[@sample] @fig-code [^d]``',
		].join(eol);
		expect(scanCitationUsages(text).map(u => u.keyStart)).toEqual([text.indexOf('smith')]);
		expect(scanCrossRefs(text).map(u => u.start)).toEqual([text.indexOf('@fig-map')]);
		expect(scanNoteReferences(text).map(u => u.label)).toEqual(['a', 'b', 'c']);
		expect(getCompletionContextAtOffset(text, text.indexOf('smith') + 2)?.prefix).toBe('sm');
		expect(getCompletionContextAtOffset(text, text.indexOf('sample') + 2)).toBeUndefined();
		expect(findCommentIdAtOffset(text, text.indexOf('check'))).toBe('n');
		expect(findRangeTextForId(text, 'n')).toBe('text');
	});

	test('a shortcut link is local to its note, with document definitions as fallback ' + JSON.stringify(eol), () => {
		// An equation past the ] makes each a link's text only where its label
		// is defined (see opensLinkPast). A label with a key defines none.
		const text = [
			'Body [see $a @local]$][l] and [^a][^b]', '', '[g]: https://global.example', '',
			'[^a]: [see $a @local]$][l] and [see $a @global]$][g]. [@one] [see $a @fig-x]$][m]', '',
			'    [l]: https://local.example', '\t[m]: https://local.example/map', '',
			'[^b]: [see $a @local]$][l] and [see $a @global]$][g].', '', '\t[@two]',
		].join(eol);
		expect(scanCrossRefs(text)).toEqual([]);
		expect(scanCitationUsages(text).map(u => [u.key, u.keyStart])).toEqual([
			['local', text.indexOf('local')], ['one', text.indexOf('one')],
			['local', text.lastIndexOf('local')], ['two', text.indexOf('two')],
		]);
	});

	test('references after an indented blank line and in a grid keep their source positions ' + JSON.stringify(eol), () => {
		const text = [
			'A[^a]', '', '[^a]: ~~~', '    @fig-code [^code]', '    ~~~', '    ',
			'    See @fig-good [^good].', '', '    +---------------+---------------+',
			'    | Region        | @fig-map [^c] |',
			'\t| @tbl-x [^b]   | Total         |',
			'    +---------------+---------------+', '', 'After @fig-end.',
		].join(eol);
		expect(scanCrossRefs(text).map(u => u.start)).toEqual(['@fig-good', '@fig-map', '@tbl-x', '@fig-end'].map(s => text.indexOf(s)));
		expect(scanNoteReferences(text).map(u => u.start)).toEqual(['[^a]', '[^good]', '[^c]', '[^b]'].map(s => text.indexOf(s)));
	});
}

test('a code span in the body skips the intervening definition when mapped to the editor', () => {
	const text = 'Text `start\r\n[^a]: See [@real] and `[@example]`\r\nend [@code]`.';
	const complete = (key: string) => getCompletionContextAtOffset(text, text.indexOf(key) + 2)?.prefix;
	expect(complete('real')).toBe('re');
	expect(complete('example')).toBeUndefined();
	expect(complete('code')).toBeUndefined();
});

test('a quote ends before indented code and a fence in HTML leaves later note prose visible', () => {
	const text = [
		'A[^a][^b]', '', '[^a]: > Quote',
		'        [@example] @fig-code {#q}code{/q}{#q>>wrong<<}', '',
		'[^b]: <pre>', '    ~~~', '    </pre>', '    ',
		'    [@real] @fig-real {#q}real{/q}{#q>>right<<}',
	].join('\n');
	expect(scanCitationUsages(text).map(u => u.key)).toEqual(['real']);
	expect(scanCrossRefs(text).map(u => u.key)).toEqual(['fig-real']);
	expect(getCompletionContextAtOffset(text, text.indexOf('example') + 2)).toBeUndefined();
	expect(getCompletionContextAtOffset(text, text.indexOf('real') + 2)?.prefix).toBe('re');
	expect(findRangeTextForId(text, 'q')).toBe('real');
});

test('offers no completion in an indented code block a one-line note\'s list item holds', () => {
	// CommonMark example 273: five spaces after the marker start indented code
	const text = 'Body.[^a]\n\n[^a]: 1.     @fig-code\n';
	expect(getCrossRefCompletionContext(text, text.indexOf('fig-code') + 4)).toBeUndefined();
	const prose = 'Body.[^a]\n\n[^a]: 1. See @fig-real\n';
	expect(getCrossRefCompletionContext(prose, prose.indexOf('fig-real') + 4)?.prefix).toBe('fig-');
});
