import { describe, expect, test } from 'bun:test';
import { readValues } from '../values';
import type { EmbedResolver } from '../embed-preprocess';
import { scanValues } from './crossref-language';
import { shouldAutoTriggerLspSuggest } from './auto-suggest';
import {
	findValueProblems,
	getValueCompletionContext,
	listsValueFiles,
	MAX_VALUE_COMPLETIONS,
	valueCompletions,
	valueHoverMarkdown,
	valueUsageAt,
} from './value-language';

function memoryResolver(files: Record<string, string>): EmbedResolver {
	return {
		readFile: path => (path in files ? new TextEncoder().encode(files[path]) : null),
		resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
	};
}

const DOC = '/paper/paper.md';
const FRONT = '---\nvalues: results.json\n---\n\n';
const resolver = memoryResolver({ '/paper/results.json': '{\n  "m1": {\n    "age": 1.2345,\n    "n": null\n  },\n  "label": "two"\n}' });
const setOf = (text: string) => readValues(text, DOC, resolver);

describe('scanValues', () => {
	test('finds shortcodes where the preview reads them, not in code, comments, alt text or after a backslash', () => {
		const text = FRONT + 'A {{< var m1.age digits=2 >}} and `{{< var code >}}`.\n\n```\n{{< var fence >}}\n```\n\n| {{< var label >}} | b |\n|---|---|\n| c | d |\n\n![{{< var alt >}}](x.png) <!-- {{< var comment >}} --> \\{{< var escaped >}}\n';
		const usages = scanValues(text);
		expect(usages.map(usage => usage.key)).toEqual(['m1.age', 'label']);
		expect(usages.map(usage => text.slice(usage.start, usage.end))).toEqual(['{{< var m1.age digits=2 >}}', '{{< var label >}}']);
		expect(usages[0].options).toEqual({ digits: '2' });
	});

	test('finds one in a note with no cross-reference or note reference in it', () => {
		const text = FRONT + 'Text.[^1]\n\n[^1]: Age was {{< var m1.age >}}.\n';
		expect(scanValues(text).map(usage => text.slice(usage.start, usage.end))).toEqual(['{{< var m1.age >}}']);
	});

	test('finds none in a text without a shortcode', () => {
		expect(scanValues('Plain text.\n')).toEqual([]);
	});
});

describe('getValueCompletionContext', () => {
	test.each([
		['{{< var ', '', 'var'],
		['{{< var m1.', 'm1.', 'var'],
		['A {{<var\tm1.ag', 'm1.ag', 'var'],
		['{{< cell Results.b', 'Results.b', 'cell'],
	])('completes after %p', (before, prefix, shortcode) => {
		const text = before + ' >}}';
		expect(getValueCompletionContext(text, before.length)).toEqual({ shortcode, replaceStart: before.length - prefix.length, prefix });
	});

	test.each(['{{< var m1 ', '{{< meta x', 'var m1', '{{< var\nm1'])('doesn\'t complete after %p', before => {
		expect(getValueCompletionContext(before, before.length)).toBeUndefined();
	});

	test('opens suggestions as a key is typed', () => {
		const text = FRONT + 'A {{< var m';
		expect(shouldAutoTriggerLspSuggest({ enabled: true, text, offset: text.length, platform: 'darwin', changes: [{ rangeLength: 0, text: 'm' }] })).toBe(true);
	});
});

describe('valueCompletions', () => {
	test('lists the keys starting with what\'s typed, with what each shows and where', () => {
		const { items, incomplete } = valueCompletions(setOf(FRONT), 'm1.');
		expect(incomplete).toBe(false);
		expect(items).toEqual([
			{ key: 'm1.age', shown: '1.2345', where: 'results.json:3' },
			{ key: 'm1.n', shown: undefined, where: 'results.json:4' },
		]);
	});

	test('lists at most MAX_VALUE_COMPLETIONS keys, and says there are more', () => {
		const many = Object.fromEntries(Array.from({ length: MAX_VALUE_COMPLETIONS + 5 }, (_, k) => ['k' + k, k]));
		const set = readValues(FRONT, DOC, memoryResolver({ '/paper/results.json': JSON.stringify(many) }));
		const { items, incomplete } = valueCompletions(set, 'k');
		expect(items).toHaveLength(MAX_VALUE_COMPLETIONS);
		expect(incomplete).toBe(true);
	});
});

describe('hover', () => {
	const text = FRONT + 'A {{< var m1.age digits=2 >}}, {{< var m1.n >}} and {{< var nope >}}.\n';
	const usages = scanValues(text);
	const set = setOf(text);

	test('finds the shortcode at an offset, from its first { to its last }', () => {
		expect(valueUsageAt(usages, usages[0].start)?.key).toBe('m1.age');
		expect(valueUsageAt(usages, usages[0].end)?.key).toBe('m1.age');
		expect(valueUsageAt(usages, usages[0].end + 1)).toBeUndefined();
	});

	test('of two shortcodes side by side, finds the one that starts at an offset', () => {
		const adjacent = scanValues(FRONT + '{{< var m1.age >}}{{< var label >}}\n');
		expect(valueUsageAt(adjacent, adjacent[1].start)?.key).toBe('label');
		expect(valueUsageAt(adjacent, adjacent[1].end)?.key).toBe('label');
	});

	test('shows what a value shows and where its key comes from', () => {
		expect(valueHoverMarkdown(set, usages[0])).toBe('**1\\.23**\n\n`m1.age` from results\\.json:3');
	});

	test('says why a value shows its shortcode', () => {
		expect(valueHoverMarkdown(set, usages[1])).toBe('Value `m1.n` is empty in its file.\n\n`m1.n` from results\\.json:4');
		expect(valueHoverMarkdown(set, usages[2])).toBe('Value `nope` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.');
	});
});

describe('findValueProblems', () => {
	test('warns of a key no file gives, one given as empty, and an option that doesn\'t apply', () => {
		const text = FRONT + 'A {{< var nope >}}, {{< var m1.n >}}, {{< var label digits=2 >}} and {{< var m1.age >}}.\n';
		const problems = findValueProblems(text, setOf(text), scanValues(text), true);
		expect(problems.map(problem => [text.slice(problem.start, problem.end), problem.message])).toEqual([
			['{{< var nope >}}', 'Value `nope` isn\'t in any file frontmatter `values:` lists, so it shows its shortcode.'],
			['{{< var m1.n >}}', 'Value `m1.n` is empty in its file.'],
			['{{< var label digits=2 >}}', '`label` is text, so `digits=2` doesn\'t apply.'],
		]);
	});

	test('gives one problem for the keys that may be in a file that couldn\'t be read', () => {
		const text = FRONT.replace(/^values: .*$/m, 'values: [results.json, gone.json]') + 'A {{< var x.a >}}, {{< var x.b >}} and {{< var m1.age >}}.\n';
		const problems = findValueProblems(text, setOf(text), scanValues(text), true);
		expect(problems.map(problem => [text.slice(problem.start, problem.end), problem.message])).toEqual([
			['{{< var x.a >}}', '2 values may be in gone.json, so they show their shortcodes.'],
			['values', 'Values file gone.json couldn\'t be read.'],
		]);
		expect(valueHoverMarkdown(setOf(text), scanValues(text)[0])).toBe('Value `x.a` isn\'t in a values file that could be read, so it shows its shortcode.');
	});

	test('shows a file\'s problems at frontmatter\'s values: key', () => {
		const text = '---\ntitle: x\nvalues: missing.json\n---\n\nA.\n';
		const problems = findValueProblems(text, setOf(text), [], true);
		expect(problems).toHaveLength(1);
		expect(text.slice(problems[0].start, problems[0].end)).toBe('values');
		expect(problems[0].message).toContain('missing.json');
	});

	test('leaves a decimal mark not known to frontmatter\'s own checks', () => {
		const text = FRONT.replace('---\n\n', 'value-decimal-mark: bogus\n---\n\n');
		expect(findValueProblems(text, setOf(text), [], true)).toEqual([]);
	});

	test('checks no key where the document lists no files, as a section\'s parent may', () => {
		const text = 'A {{< var nope >}}.\n';
		expect(listsValueFiles(text)).toBe(false);
		expect(findValueProblems(text, setOf(text), scanValues(text), false)).toEqual([]);
		expect(listsValueFiles(FRONT)).toBe(true);
	});
});

test('a missing formatted key keeps Markdown code spans in hover', () => {
	const usage = scanValues('{{< var missing_key format=est-ci >}}')[0];
	const hover = valueHoverMarkdown(setOf(FRONT), usage);
	expect(hover).toContain('`missing_key`');
	expect(hover).toContain('`values:`');
});
