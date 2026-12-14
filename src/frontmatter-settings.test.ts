import { describe, expect, test } from 'bun:test';
import {
	FRONTMATTER_MENU_SETTINGS,
	citationStyleEdit,
	frontmatterSettingCommand,
	getFrontmatterSettingEdit,
} from './frontmatter-settings';
import { FRONTMATTER_SCHEMA } from './lsp/frontmatter-language';

describe('frontmatter setting menu configuration', () => {
	test('includes every canonical frontmatter setting exactly once', () => {
		const menuKeys = FRONTMATTER_MENU_SETTINGS.map(setting => setting.key);
		const schemaKeys = FRONTMATTER_SCHEMA.map(setting => setting.key);
		expect(new Set(menuKeys).size).toBe(menuKeys.length);
		expect([...menuKeys].sort()).toEqual([...schemaKeys].sort());
	});

	test('derives a stable command ID from each setting key', () => {
		expect(frontmatterSettingCommand('table-borders'))
			.toBe('manuscript-markdown.setFrontmatter.table-borders');
	});
});

describe('getFrontmatterSettingEdit', () => {
	test('creates frontmatter with the selected setting when none exists', () => {
		expect(getFrontmatterSettingEdit('# Title\n', '\n', 'font')).toEqual({
			offset: 0,
			text: '---\nfont: \n---\n',
			selectionStart: 10,
			selectionEnd: 10,
		});
	});

	test('creates frontmatter above a horizontal rule', () => {
		expect(getFrontmatterSettingEdit('---\n\nBody\n\n---\n', '\n', 'font')).toMatchObject({
			offset: 0,
			text: '---\nfont: \n---\n',
		});
	});

	test('inserts a missing setting before the closing delimiter', () => {
		expect(getFrontmatterSettingEdit('---\ntitle: Draft\n---\nBody', '\n', 'font')).toEqual({
			offset: 17,
			text: 'font: \n',
			selectionStart: 23,
			selectionEnd: 23,
		});
	});

	test('uses an existing blank line for a missing setting', () => {
		expect(getFrontmatterSettingEdit('---\r\ntitle: Draft\r\n\r\n---\r\nBody', '\r\n', 'font')).toEqual({
			offset: 19,
			text: 'font: \r\n',
			selectionStart: 25,
			selectionEnd: 25,
		});
	});

	test('selects the value of an existing setting', () => {
		expect(getFrontmatterSettingEdit('---\nfont: Georgia\n---\n', '\n', 'font')).toEqual({
			offset: 10,
			text: '',
			selectionStart: 10,
			selectionEnd: 17,
		});
	});

	test('recognizes an existing alias without rewriting it', () => {
		expect(getFrontmatterSettingEdit('---\nbib: sources.bib\n---\n', '\n', 'bibliography')).toEqual({
			offset: 9,
			text: '',
			selectionStart: 9,
			selectionEnd: 20,
		});
	});

	test('recognizes frontmatter after a UTF-8 BOM', () => {
		expect(getFrontmatterSettingEdit('\uFEFF---\nfont: Georgia\n---\nBody', '\n', 'font')).toEqual({
			offset: 11,
			text: '',
			selectionStart: 11,
			selectionEnd: 18,
		});
	});

	test('recognizes frontmatter after leading blank lines', () => {
		expect(getFrontmatterSettingEdit('\n\n---\ntitle: Draft\n---\nBody', '\n', 'font')).toEqual({
			offset: 19,
			text: 'font: \n',
			selectionStart: 25,
			selectionEnd: 25,
		});
	});

	test('matches parser handling of opening delimiters with trailing whitespace', () => {
		expect(getFrontmatterSettingEdit('---   \nfont: Georgia\n---\nBody', '\n', 'font')).toEqual({
			offset: 13,
			text: '',
			selectionStart: 13,
			selectionEnd: 20,
		});
	});

	test('adds a setting to frontmatter whose closing line has spaces after it', () => {
		expect(getFrontmatterSettingEdit('---\ntitle: T\n---  \nBody', '\n', 'font')).toMatchObject({ offset: 13, text: 'font: \n' });
	});

	test('creates frontmatter above a line of four hyphens', () => {
		// A horizontal rule, as the parser reads it too
		expect(getFrontmatterSettingEdit('----\nfont: Georgia\n---\nBody', '\n', 'font')).toMatchObject({
			offset: 0,
			text: '---\nfont: \n---\n',
		});
	});

	test('creates frontmatter before a leading thematic break', () => {
		expect(getFrontmatterSettingEdit('---\nOpening paragraph.\n', '\n', 'font')).toEqual({
			offset: 0,
			text: '---\nfont: \n---\n',
			selectionStart: 10,
			selectionEnd: 10,
		});
	});

	test('creates closed frontmatter before an unfinished delimiter block', () => {
		expect(getFrontmatterSettingEdit('---\nfont: Georgia', '\n', 'colors')).toEqual({
			offset: 0,
			text: '---\ncolors: \n---\n',
			selectionStart: 12,
			selectionEnd: 12,
		});
	});
});

describe('Set Citation Style', () => {
	function setStyle(text: string) {
		const edit = citationStyleEdit(text, text.includes('\r') ? '\r\n' : '\n', 'nature');
		return text.slice(0, edit.start) + edit.text + text.slice(edit.end);
	}

	test('updates existing metadata after blank lines or a BOM', () => {
		const text = '\uFEFF\r\n---\r\ntitle: Draft\r\ncsl: apa\r\n---\r\nBody';
		expect(setStyle(text)).toBe(text.replace('apa', 'nature'));
	});

	test('keeps a line of the body that looks like a style after empty frontmatter', () => {
		const text = '---\n---\nAn example\ncsl: literal\n---\nBody';
		expect(setStyle(text)).toBe('---\ncsl: nature\n---\nAn example\ncsl: literal\n---\nBody');
	});

	test.each([
		['Body', '---\ncsl: nature\n---\nBody'],
		['---\ncsl:\n---\nBody', '---\ncsl: nature\n---\nBody'],
		['---\ntitle: Draft\n---\nBody', '---\ntitle: Draft\ncsl: nature\n---\nBody'],
	])('writes a missing style in %s', (text, expected) => {
		expect(setStyle(text)).toBe(expected);
	});
});
