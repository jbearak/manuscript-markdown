import { frontmatterRange } from './frontmatter';

export interface FrontmatterMenuSetting {
	key: string;
	label: string;
	group: 'document' | 'typography' | 'tables' | 'citations' | 'code';
}

export const FRONTMATTER_MENU_SETTINGS: readonly FrontmatterMenuSetting[] = [
	{ key: 'title', label: 'Title', group: 'document' },
	{ key: 'author', label: 'Author', group: 'document' },
	{ key: 'timezone', label: 'Timezone', group: 'document' },
	{ key: 'breaks', label: 'Hard Line Breaks', group: 'document' },
	{ key: 'crossref', label: 'Caption Titles', group: 'document' },
	{ key: 'fig-cap-location', label: 'Figure Caption Location', group: 'document' },
	{ key: 'tbl-cap-location', label: 'Table Caption Location', group: 'document' },
	{ key: 'fig-cap-style', label: 'Figure Caption Style', group: 'document' },
	{ key: 'tbl-cap-style', label: 'Table Caption Style', group: 'document' },
	{ key: 'values', label: 'Values Files', group: 'document' },
	{ key: 'value-digits', label: 'Value Decimal Digits', group: 'document' },
	{ key: 'value-decimal-mark', label: 'Value Decimal Mark', group: 'document' },
	{ key: 'value-digit-grouping', label: 'Value Digit Grouping', group: 'document' },
	{ key: 'value-leading-zero', label: 'Value Leading Zero', group: 'document' },
	{ key: 'value-minus-sign', label: 'Value Minus Sign', group: 'document' },
	{ key: 'value-rounding', label: 'Value Rounding', group: 'document' },
	{ key: 'value-strict', label: 'Stop Export on Value Warnings', group: 'document' },

	{ key: 'font', label: 'Body Font', group: 'typography' },
	{ key: 'font-size', label: 'Body Font Size', group: 'typography' },
	{ key: 'line-spacing', label: 'Line Spacing', group: 'typography' },
	{ key: 'paragraph-indent', label: 'Paragraph Indent', group: 'typography' },
	{ key: 'header-font', label: 'Heading Font', group: 'typography' },
	{ key: 'header-font-size', label: 'Heading Font Size', group: 'typography' },
	{ key: 'header-font-style', label: 'Heading Font Style', group: 'typography' },
	{ key: 'title-font', label: 'Title Font', group: 'typography' },
	{ key: 'title-font-size', label: 'Title Font Size', group: 'typography' },
	{ key: 'title-font-style', label: 'Title Font Style', group: 'typography' },
	{ key: 'blockquote-style', label: 'Blockquote Style', group: 'typography' },
	{ key: 'callout-labels', label: 'Callout Labels', group: 'typography' },
	{ key: 'colors', label: 'Color Scheme', group: 'typography' },
	{ key: 'styles', label: 'Custom Styles', group: 'typography' },
	{ key: 'diagram-font', label: 'Diagram Font', group: 'typography' },

	{ key: 'table-font', label: 'Table Font', group: 'tables' },
	{ key: 'table-font-size', label: 'Table Font Size', group: 'tables' },
	{ key: 'table-col-widths', label: 'Column Widths', group: 'tables' },
	{ key: 'table-borders', label: 'Borders', group: 'tables' },
	{ key: 'table-digits', label: 'Decimal Digits', group: 'tables' },
	{ key: 'table-decimal-mark', label: 'Decimal Mark', group: 'tables' },
	{ key: 'table-digit-grouping', label: 'Digit Grouping', group: 'tables' },
	{ key: 'pipe-table-max-line-width', label: 'Pipe Table Maximum Line Width', group: 'tables' },
	{ key: 'grid-table-max-line-width', label: 'Grid Table Maximum Line Width', group: 'tables' },

	{ key: 'bibliography', label: 'Bibliography File', group: 'citations' },
	{ key: 'csl', label: 'Citation Style', group: 'citations' },
	{ key: 'locale', label: 'Citation Locale', group: 'citations' },
	{ key: 'zotero-notes', label: 'Zotero Citation Placement', group: 'citations' },
	{ key: 'notes', label: 'Footnotes or Endnotes', group: 'citations' },
	{ key: 'bibliography-hanging-indent', label: 'Bibliography Hanging Indent', group: 'citations' },

	{ key: 'code-font', label: 'Code Font', group: 'code' },
	{ key: 'code-font-size', label: 'Code Font Size', group: 'code' },
	{ key: 'code-background-color', label: 'Background Color', group: 'code' },
	{ key: 'code-font-color', label: 'Font Color', group: 'code' },
	{ key: 'code-block-inset', label: 'Block Inset', group: 'code' },
];

const FRONTMATTER_ALIASES: Readonly<Record<string, readonly string[]>> = {
	bibliography: ['bib', 'bibtex'],
	'zotero-notes': ['note-type'],
	'code-background-color': ['code-background'],
	'code-font-color': ['code-color'],
};

export function frontmatterSettingCommand(key: string): string {
	return 'manuscript-markdown.setFrontmatter.' + key;
}

export interface FrontmatterSettingEdit {
	offset: number;
	text: string;
	selectionStart: number;
	selectionEnd: number;
}

export function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function newFrontmatterEdit(eol: '\n' | '\r\n', key: string): FrontmatterSettingEdit {
	const prefix = '---' + eol + key + ': ';
	return {
		offset: 0,
		text: prefix + eol + '---' + eol,
		selectionStart: prefix.length,
		selectionEnd: prefix.length,
	};
}

/**
 * Locate an existing setting value or prepare an insertion for a missing one.
 * Existing frontmatter content and key aliases are preserved.
 */
export function getFrontmatterSettingEdit(
	markdown: string,
	eol: '\n' | '\r\n',
	key: string,
): FrontmatterSettingEdit {
	const range = frontmatterRange(markdown);
	if (!range) return newFrontmatterEdit(eol, key);
	const { yamlStart: bodyStart, closingStart: bodyEnd } = range;
	const names = [key, ...(FRONTMATTER_ALIASES[key] ?? [])].map(escapeRegex);
	const settingPattern = new RegExp('^(?:' + names.join('|') + '):([ \\t]*)(.*?)(\\r?)$', 'm');
	const settingMatch = settingPattern.exec(markdown.slice(bodyStart, bodyEnd));

	if (settingMatch) {
		const lineOffset = bodyStart + settingMatch.index;
		const colonOffset = markdown.indexOf(':', lineOffset);
		const selectionStart = colonOffset + 1 + settingMatch[1].length;
		return {
			offset: selectionStart,
			text: '',
			selectionStart,
			selectionEnd: selectionStart + settingMatch[2].length,
		};
	}

	const closingOffset = bodyEnd;
	const hasBlankLine = markdown.slice(0, closingOffset).endsWith(eol + eol);
	const offset = hasBlankLine ? closingOffset - eol.length : closingOffset;
	const text = key + ': ' + eol;
	const cursor = offset + key.length + 2;
	return {
		offset,
		text,
		selectionStart: cursor,
		selectionEnd: cursor,
	};
}

/** Set Citation Style edits the same value that the frontmatter menu
 * selects. An empty block ends at its second delimiter, even when another
 * horizontal rule follows later in the body. */
export function citationStyleEdit(markdown: string, eol: '\n' | '\r\n', style: string) {
	const edit = getFrontmatterSettingEdit(markdown, eol, 'csl');
	if (edit.text) {
		const at = edit.selectionStart - edit.offset;
		return { start: edit.offset, end: edit.offset, text: edit.text.slice(0, at) + style + edit.text.slice(at) };
	}
	const space = markdown[edit.selectionStart - 1] === ':' ? ' ' : '';
	return { start: edit.selectionStart, end: edit.selectionEnd, text: space + style };
}
