import { expect, test } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { notesAsText } from './notes-as-text';

test('reads blank lines before a note continuation in linear time', () => {
	const time = (count: number) => {
		const blanks = '\n'.repeat(count);
		const text = '[^a]: note\n' + blanks + '    continued';
		expect(notesAsText(text)).toBe('\u00A0'.repeat(5) + ' note\n' + blanks + '\u00A0'.repeat(4) + 'continued');
		return fastestRun(() => notesAsText(text));
	};
	expect(growthOverSixteenfold(time, 1024)).toBeLessThan(GROWTH_LIMIT);
}, 30000);
