import { describe, test, expect } from 'bun:test';
import { getCslCompletionContext, getCslFieldInfo, shouldAutoTriggerSuggestFromChanges } from './csl-language';
import { isCslAvailable } from '../csl-loader';
import { fastestRun } from '../test-timing';

describe('getCslCompletionContext', () => {
	test('keeps CSL offsets across mixed line endings', () => {
		const text = '---\r\ntitle: Test\rcsl: apa\r---\rBody';
		const valueStart = text.indexOf('apa');
		expect(getCslCompletionContext(text, valueStart + 1)).toEqual({ prefix: 'a', valueStart, valueEnd: valueStart + 3 });
	});

	test('ignores a csl example after empty frontmatter', () => {
		const text = '---\n---\nAn example\ncsl: literal\n---\nBody';
		expect(getCslCompletionContext(text, text.indexOf('literal'))).toBeUndefined();
		expect(getCslFieldInfo(text)).toBeUndefined();
	});

	test('keeps CSL offsets after a BOM and blank line', () => {
		const text = '\uFEFF\r\n---\r\ntitle: Draft\r\ncsl: apa\r\n---\r\nBody';
		const valueStart = text.indexOf('apa');
		expect(getCslCompletionContext(text, valueStart + 1)).toEqual({ prefix: 'a', valueStart, valueEnd: valueStart + 3 });
		expect(getCslFieldInfo(text)).toEqual({ value: 'apa', valueStart, valueEnd: valueStart + 3 });
	});

	test('returns context when cursor is after "csl: " in frontmatter', () => {
		const text = '---\ncsl: apa\n---\n\nBody text.';
		const offset = text.indexOf('apa') + 3; // end of "apa"
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('apa');
	});

	test('returns context with empty prefix when cursor is right after "csl: "', () => {
		const text = '---\ncsl: \n---\n\nBody text.';
		const offset = text.indexOf('csl: ') + 5;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('');
	});

	test('returns context when cursor is after "csl:" with no space', () => {
		const text = '---\ncsl:\n---\n\nBody text.';
		const offset = text.indexOf('csl:') + 4;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('');
	});

	test('returns context with partial prefix', () => {
		const text = '---\ncsl: chi\n---\n\nBody text.';
		const offset = text.indexOf('chi') + 3;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('chi');
	});

	test('returns undefined when cursor is outside frontmatter', () => {
		const text = '---\ncsl: apa\n---\n\ncsl: apa';
		const offset = text.lastIndexOf('csl: apa') + 5;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeUndefined();
	});

	test('returns undefined on other YAML keys', () => {
		const text = '---\ntitle: My Paper\ncsl: apa\n---\n';
		const offset = text.indexOf('My Paper') + 3;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeUndefined();
	});
	test('returns undefined when cursor is in the csl key prefix', () => {
		const text = '---\ncsl: apa\n---\n';
		const offset = text.indexOf('csl:') + 2;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeUndefined();
	});

	test('returns undefined when no frontmatter exists', () => {
		const text = 'Just a plain document.\ncsl: apa';
		const ctx = getCslCompletionContext(text, 10);
		expect(ctx).toBeUndefined();
	});

	test('provides correct valueStart and valueEnd', () => {
		const text = '---\ncsl: chicago-author-date\n---\n';
		const valueStartExpected = text.indexOf('chicago-author-date');
		const offset = valueStartExpected + 5;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.valueStart).toBe(valueStartExpected);
	});

	test('works with \\r\\n line endings', () => {
		const text = '---\r\ncsl: apa\r\n---\r\n\r\nBody text.';
		const offset = text.indexOf('apa') + 3;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('apa');
		// valueEnd should not include \r
		expect(text.slice(ctx!.valueStart, ctx!.valueEnd)).toBe('apa');
	});

	test('works with \\r\\n and no value', () => {
		const text = '---\r\ncsl:\r\n---\r\n';
		const offset = text.indexOf('csl:') + 4;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('');
		// valueStart should equal offset (cursor right after colon)
		expect(ctx!.valueStart).toBe(offset);
	});

	test('works with \\r\\n and multiple fields', () => {
		const text = '---\r\ntitle: Paper\r\ncsl: nature\r\n---\r\n';
		const offset = text.indexOf('nature') + 6;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('nature');
	});
	test('excludes surrounding quotes from completion prefix and replacement bounds', () => {
		const text = '---\ncsl: \"chi\"\n---\n';
		const offset = text.indexOf('chi') + 2;
		const ctx = getCslCompletionContext(text, offset);
		expect(ctx).toBeDefined();
		expect(ctx!.prefix).toBe('ch');
		expect(text.slice(ctx!.valueStart, ctx!.valueEnd)).toBe('chi');
		expect(text.charAt(ctx!.valueStart - 1)).toBe('\"');
		expect(text.charAt(ctx!.valueEnd)).toBe('\"');
	});
});

test('checks and completes a quoted style before trailing spaces at its actual offsets', () => {
	const text = '---\r\ncsl: "apa"  \r\n---\r\n';
	const start = text.indexOf('apa');
	const bounds = { valueStart: start, valueEnd: start + 3 };
	expect(getCslFieldInfo(text)).toEqual({ value: 'apa', ...bounds });
	expect(getCslCompletionContext(text, start + 2)).toEqual({ prefix: 'ap', ...bounds });
});

describe('getCslFieldInfo', () => {
	// /\s*$/ from each character of a run of spaces inside the value, on
	// each edit, took 2.5 s on 80,000
	test('reads a value with a long run of spaces inside in linear time', () => {
		const text = '---\ncsl: a' + ' '.repeat(200000) + 'b \n---\n';
		let info: ReturnType<typeof getCslFieldInfo>;
		expect(fastestRun(() => { info = getCslFieldInfo(text); }, 1)).toBeLessThan(1000);
		expect(info!.valueEnd - info!.valueStart).toBe(200002);
		expect(info!.value.length).toBe(200002);
	}, 60000);

	test('extracts style name and range from frontmatter', () => {
		const text = '---\ncsl: apa\n---\n\nBody.';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('apa');
		expect(text.slice(info!.valueStart, info!.valueEnd)).toBe('apa');
	});

	test('returns undefined when no frontmatter exists', () => {
		const text = 'Just a plain document.';
		expect(getCslFieldInfo(text)).toBeUndefined();
	});

	test('finds the csl line where the closing line has spaces after it', () => {
		expect(getCslFieldInfo('---\ncsl: apa\n---\t\nBody.')).toBeDefined();
	});

	test('returns undefined before a longer rule', () => {
		expect(getCslFieldInfo('---\ncsl: apa\n----\nBody.')).toBeUndefined();
	});

	test('returns undefined between horizontal rules', () => {
		expect(getCslFieldInfo('---\n\ncsl: apa\n\n---\n\nBody.')).toBeUndefined();
	});

	test('returns undefined when frontmatter has no csl field', () => {
		const text = '---\ntitle: My Paper\n---\n\nBody.';
		expect(getCslFieldInfo(text)).toBeUndefined();
	});

	test('handles empty csl value', () => {
		const text = '---\ncsl:\n---\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('');
	});

	test('handles quoted values (double quotes)', () => {
		const text = '---\ncsl: "apa"\n---\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('apa');
	});

	test('handles quoted values (single quotes)', () => {
		const text = "---\ncsl: 'apa'\n---\n";
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('apa');
	});

	test('handles csl field among other fields', () => {
		const text = '---\ntitle: Paper\ncsl: nature\nbibliography: refs.bib\n---\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('nature');
	});

	test('works with \\r\\n line endings', () => {
		const text = '---\r\ncsl: apa\r\n---\r\n\r\nBody.';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('apa');
		expect(text.slice(info!.valueStart, info!.valueEnd)).toBe('apa');
	});

	test('works with \\r\\n and multiple fields', () => {
		const text = '---\r\ntitle: Paper\r\ncsl: nature\r\nbibliography: refs.bib\r\n---\r\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('nature');
		expect(text.slice(info!.valueStart, info!.valueEnd)).toBe('nature');
	});

	test('works with \\r\\n and empty value', () => {
		const text = '---\r\ncsl:\r\n---\r\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('');
	});
	test('returns offsets aligned to the trimmed value', () => {
		const text = '---\ncsl:   apa  \n---\n';
		const info = getCslFieldInfo(text);
		expect(info).toBeDefined();
		expect(info!.value).toBe('apa');
		expect(text.slice(info!.valueStart, info!.valueEnd)).toBe('apa');
	});
});

describe('isCslAvailable', () => {
	test('returns true for bundled style names', () => {
		expect(isCslAvailable('apa')).toBe(true);
		expect(isCslAvailable('chicago-author-date')).toBe(true);
		expect(isCslAvailable('nature')).toBe(true);
	});

	test('returns false for non-existent style names', () => {
		expect(isCslAvailable('nonexistent-style')).toBe(false);
		expect(isCslAvailable('apa-nonexistent')).toBe(false);
	});

	test('returns false for empty string', () => {
		expect(isCslAvailable('')).toBe(false);
	});
});

describe('shouldAutoTriggerSuggestFromChanges', () => {
	test('returns true for single-character insertion', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 0, text: 'a' },
		])).toBe(true);
	});
	test('returns true for LF, CRLF, and auto-indented Enter insertions', () => {
		for (const text of ['\n', '\r\n', '\n  ', '\r\n\t']) {
			expect(shouldAutoTriggerSuggestFromChanges([
				{ rangeLength: 0, text },
			])).toBe(true);
		}
	});
	test('returns true for single-character backspace', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 1, text: '' },
		])).toBe(true);
	});
	test('returns false for completion acceptance replacement edit', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 3, text: 'apa' },
		])).toBe(false);
	});
	test('returns false for multi-character paste', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 0, text: 'apa' },
		])).toBe(false);
	});
	test('returns false for a line break followed by non-indentation text', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 0, text: '\ntext' },
		])).toBe(false);
	});
	test('returns false for empty changes', () => {
		expect(shouldAutoTriggerSuggestFromChanges([])).toBe(false);
	});
	test('returns false for single-character replacement', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 1, text: 'a' },
		])).toBe(false);
	});
	test('returns true for mixed valid changes (multiple single-char inserts)', () => {
		expect(shouldAutoTriggerSuggestFromChanges([
			{ rangeLength: 0, text: 'a' },
			{ rangeLength: 0, text: 'b' },
		])).toBe(true);
	});
});
