import { describe, expect, test } from 'bun:test';
import { shouldAutoTriggerLspSuggest, endsWithCitationSeparator } from './auto-suggest';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';

function shouldTrigger(
	text: string,
	offset = text.length,
	changeText = text.slice(-1),
	rangeLength = 0,
): boolean {
	return shouldAutoTriggerLspSuggest({
		enabled: true,
		text,
		offset,
		platform: 'darwin',
		changes: [{ rangeLength, text: changeText }],
	});
}

describe('shouldAutoTriggerLspSuggest frontmatter policy', () => {
	test('reads unfinished settings after a carriage return', () => {
		expect(shouldTrigger('---\rfont: Georgia\rtab')).toBe(true);
		expect(shouldTrigger('---\rProse\rtab')).toBe(false);
	});

	test('triggers on a new blank top-level frontmatter line', () => {
		const text = '---\nfont: Georgia\n\n---\n';
		const offset = text.indexOf('\n\n') + 1;
		expect(shouldTrigger(text, offset, '\n')).toBe(true);
	});

	test('triggers on a blank line before the closing delimiter exists', () => {
		expect(shouldTrigger('---\n', 4, '\n')).toBe(true);
	});

	test('lets an unfinished first-line list filter without retriggering', () => {
		expect(shouldTrigger('---\nt', 5, 't')).toBe(false);
		expect(shouldTrigger('---\ntitl', 8, 'l')).toBe(false);
		expect(shouldTrigger('---\ntable-borders:', 18, ':')).toBe(true);
	});

	test('triggers on CRLF Enter and auto-indented Enter edits', () => {
		const crlf = '---\r\nfont: Georgia\r\n\r\n---\r\n';
		const crlfOffset = crlf.indexOf('\r\n\r\n') + 2;
		expect(shouldTrigger(crlf, crlfOffset, '\r\n')).toBe(true);

		const nested = '---\nstyles:\n  MyQuote:\n    \n---\n';
		const nestedOffset = nested.indexOf('    \n') + 4;
		expect(shouldTrigger(nested, nestedOffset, '\n    ')).toBe(true);
	});

	test('triggers while typing a setting-name prefix', () => {
		const text = '---\ntab\n---\n';
		const offset = text.indexOf('tab') + 3;
		expect(shouldTrigger(text, offset, 'b')).toBe(true);
	});

	test('does not trigger when a key prefix has no available matches', () => {
		const text = '---\nnot-a-manuscript-setting\n---\n';
		const offset = text.indexOf('not-a-manuscript-setting') + 'not-a-manuscript-setting'.length;
		expect(shouldTrigger(text, offset, 'g')).toBe(false);
	});

	test('does not offer a duplicate-only key match', () => {
		const text = '---\ncolors: github\ncolors\n---\n';
		const offset = text.lastIndexOf('colors') + 'colors'.length;
		expect(shouldTrigger(text, offset, 's')).toBe(false);
	});

	test('triggers after a colon when the setting has generated values', () => {
		const text = '---\ntable-borders:\n---\n';
		const offset = text.indexOf(':') + 1;
		expect(shouldTrigger(text, offset, ':')).toBe(true);
	});

	test('keeps triggering while typing an enum value prefix', () => {
		const text = '---\ntable-borders: s\n---\n';
		const offset = text.indexOf(' s') + 2;
		expect(shouldTrigger(text, offset, 's')).toBe(true);
	});

	test('triggers only in the active array item', () => {
		const active = '---\nheader-font-style: [bold, it]\n---\n';
		const activeOffset = active.indexOf('it') + 2;
		expect(shouldTrigger(active, activeOffset, 't')).toBe(true);

		const afterBracket = '---\nheader-font-style: [bold] \n---\n';
		const afterBracketOffset = afterBracket.indexOf(']') + 2;
		expect(shouldTrigger(afterBracket, afterBracketOffset, ' ')).toBe(false);
	});

	test('triggers on backspace when completions remain available', () => {
		const text = '---\nta\n---\n';
		const offset = text.indexOf('ta') + 2;
		expect(shouldTrigger(text, offset, '', 1)).toBe(true);
	});

	test('does not trigger in ordinary Markdown prose', () => {
		expect(shouldTrigger('Ordinary prose')).toBe(false);
		expect(shouldTrigger('---\nOrdinary prose')).toBe(false);
	});

	test('stops unfinished-frontmatter auto-popup after body-like prose', () => {
		for (const text of [
			'---\nA thematic-break document.\n\n',
			'---\n\nBody paragraph.\n\n',
			'---\n# Heading\n\n',
			'---\n    const x = 1;\n\n',
			'---\n  indented prose\n\n',
			'---\n    sample: code\n\n',
		]) {
			expect(shouldTrigger(text, text.length, '\n')).toBe(false);
		}
	});

	test('keeps unfinished-frontmatter popup after comments when a mapping establishes YAML', () => {
		const text = '---\n# Document metadata\ntitle: Draft\n\n';
		expect(shouldTrigger(text, text.length, '\n')).toBe(true);
	});

	test('keeps unfinished-frontmatter popup over a block list\'s unindented items, for the next item and the next key', () => {
		// The second item, after an item that export reads as a value
		expect(shouldTrigger('---\nheader-font:\n- Arial\n- G')).toBe(true);
		expect(shouldTrigger('---\nheader-font:\n- Arial\n  # c\n\n- G')).toBe(true);
		// The next key, and the line Enter opens for it
		expect(shouldTrigger('---\nheader-font:\n- Arial\n- Georgia\nfo')).toBe(true);
		const enter = '---\ntitle:\n- One\n- Two\n';
		expect(shouldTrigger(enter, enter.length, '\n')).toBe(true);
	});

	test('still stops unfinished-frontmatter popup at a - that no list holds', () => {
		for (const text of [
			'---\n- a list item\n\n',
			// After a key with a value, or `styles`, whose mapping holds no list
			'---\ntitle: Draft\n- item\n\n',
			'---\nstyles:\n- item\n\n',
			// After prose that ends the list
			'---\nheader-font:\n- Arial\nProse.\n- item\n\n',
		]) {
			expect(shouldTrigger(text, text.length, '\n')).toBe(false);
		}
	});

	test('reads the block lists of unfinished frontmatter in linear time', () => {
		// Many lists, and many blank lines and comments after a key with none
		const text = '---\n' + Array.from({ length: 4000 }, (_, k) => 'title:\n- T' + k + '\n# c\n\n- U' + k).join('\n')
			+ '\nauthor:\n' + '\n# c\n'.repeat(20000) + 'header-font:\n- Arial\n- G';
		let triggered = false;
		// Quadratic reading took seconds here; linear takes milliseconds
		expect(fastestRun(() => { triggered = shouldTrigger(text); })).toBeLessThan(2000);
		expect(triggered).toBe(true);
	}, 30000);

	test('does not trigger values for unknown or free-text settings', () => {
		for (const text of [
			'---\nunknown:\n---\n',
			'---\ntitle:\n---\n',
		]) {
			const offset = text.indexOf(':') + 1;
			expect(shouldTrigger(text, offset, ':')).toBe(false);
		}
	});

	test('does not trigger for style-name positions', () => {
		for (const { text, offset, changeText } of [
			{
				text: '---\nstyles:\n  MyQuote\n---\n',
				offset: '---\nstyles:\n  MyQuote'.length,
				changeText: 'e',
			},
			{
				text: '---\nstyles:\n  \n---\n',
				offset: '---\nstyles:\n  '.length,
				changeText: '\n  ',
			},
			{
				text: '---\nstyles:\n    \n---\n',
				offset: '---\nstyles:\n    '.length,
				changeText: '\n    ',
			},
			{
				text: '---\nstyles:\n  # Pick a style name\n    \n---\n',
				offset: '---\nstyles:\n  # Pick a style name\n    '.length,
				changeText: '\n    ',
			},
			{
				text: '---\nstyles:\n      \n  FutureStyle:\n---\n',
				offset: '---\nstyles:\n      '.length,
				changeText: '\n      ',
			},
			{
				text: '---\nstyles:\n  MyQuote:\n    font: Georgia\n  \n---\n',
				offset: '---\nstyles:\n  MyQuote:\n    font: Georgia\n  '.length,
				changeText: '\n  ',
			},
			{
				text: '---\r\nstyles:\r\n  \r\n---\r\n',
				offset: '---\r\nstyles:\r\n  '.length,
				changeText: '\r\n  ',
			},
		]) {
			expect(shouldTrigger(text, offset, changeText)).toBe(false);
		}
	});

	test('does not trigger for pasted text or completion-acceptance replacements', () => {
		const text = '---\ntable-borders\n---\n';
		const offset = text.indexOf('table-borders') + 'table-borders'.length;
		expect(shouldTrigger(text, offset, 'table-borders')).toBe(false);
		expect(shouldTrigger(text, offset, 'table-borders', 3)).toBe(false);
		expect(shouldTrigger(text, offset, 'x', 1)).toBe(false);
	});
});

describe('shouldAutoTriggerLspSuggest existing contexts', () => {
	test('does not trigger when the language server is disabled', () => {
		expect(shouldAutoTriggerLspSuggest({
			enabled: false,
			text: '---\nt',
			offset: 5,
			platform: 'darwin',
			changes: [{ rangeLength: 0, text: 't' }],
		})).toBe(false);
	});

	test('preserves citekey auto-suggest', () => {
		const text = 'See [@s]';
		expect(shouldTrigger(text, text.indexOf('s') + 1, 's')).toBe(true);
	});

	test('preserves CSL value auto-suggest', () => {
		const text = '---\ncsl: ap\n---\n';
		const offset = text.indexOf('ap') + 2;
		expect(shouldTrigger(text, offset, 'p')).toBe(true);
	});
});

describe('hiding suggestions at a citation separator', () => {
	test('looks for the @ inside the open group', () => {
		expect(endsWithCitationSeparator('See [@a;')).toBe(true);
		expect(endsWithCitationSeparator('[see -@a, p. 7; @b;  ')).toBe(true);
		expect(endsWithCitationSeparator('[@a] and [left; ')).toBe(false);
		expect(endsWithCitationSeparator('[@a]; ')).toBe(false);
		expect(endsWithCitationSeparator('[@a; @b')).toBe(false);
	});

	test('checks a space typed after unmatched brackets in linear time', () => {
		const time = (n: number) => {
			const line = '[@a '.repeat(n) + ' '.repeat(n);
			return fastestRun(() => expect(endsWithCitationSeparator(line)).toBe(false));
		};
		expect(growthOverSixteenfold(time, 512)).toBeLessThan(GROWTH_LIMIT);
	}, 20000);

	test('checks a semicolon after unmatched brackets in linear time', () => {
		// Ending in a separator, so the citation scan itself runs
		const time = (n: number) => {
			const line = '[@a '.repeat(n) + '; ';
			return fastestRun(() => expect(endsWithCitationSeparator(line)).toBe(true));
		};
		expect(growthOverSixteenfold(time, 512)).toBeLessThan(GROWTH_LIMIT);
	}, 20000);
});
