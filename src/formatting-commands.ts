import type * as vscode from 'vscode';
import { documentTables, firstTableInRange, tableSeparatorIndex, wrapCodeBlock, type TextTransformation } from './formatting';
import { MAX_PADDED_TABLE_CHARS } from './converter';

type Formatter = (text: string, range: vscode.Range, document: vscode.TextDocument) => TextTransformation;

interface LineRange { start: number; end: number }

/** Inclusive line ranges. Expand a bare table cursor to the surrounding
 * nonblank lines once per block. Merge overlapping edits before formatting,
 * since several cursors can expand to the same line or table. */
function selectedLines(selections: readonly vscode.Selection[], tableLines?: string[]): LineRange[] {
	const ranges: LineRange[] = [];
	let blockEnd = -1;
	for (const selection of selections.slice().sort((a, b) => a.start.line - b.start.line)) {
		let start = selection.start.line;
		let end = selection.end.line;
		if (end > start && selection.end.character === 0) end--;
		if (tableLines) {
			if (selection.isEmpty) {
				if (start <= blockEnd || !tableLines[start].trim()) continue;
				while (start > 0 && tableLines[start - 1].trim()) start--;
				while (end + 1 < tableLines.length && tableLines[end + 1].trim()) end++;
				blockEnd = end;
			} else {
				// Table formatters trim their input. Keep surrounding blank
				// lines, which separate the table from adjacent prose.
				while (start <= end && !tableLines[start].trim()) start++;
				while (end >= start && !tableLines[end].trim()) end--;
				if (start > end) continue;
			}
		}
		while (ranges.length && ranges[ranges.length - 1].end >= start) {
			const previous = ranges.pop()!;
			start = Math.min(previous.start, start);
			end = Math.max(previous.end, end);
		}
		ranges.push({ start, end });
	}
	return ranges;
}

export function formattingCommands({ window, EndOfLine, Range, Selection }: Pick<typeof vscode, 'window' | 'EndOfLine' | 'Range' | 'Selection'>) {
	async function applyFormatting(formatter: Formatter): Promise<void> {
		const editor = window.activeTextEditor;
		if (!editor) return;
		const doc = editor.document;
		const eol = doc.eol === EndOfLine.CRLF ? '\r\n' : '\n';
		const normalized = (text: string) => text.replace(/\r\n?|\n/g, eol);

		// Edits use the original offsets. Cursors use the edited document,
		// including VS Code's normalization of inserted line breaks.
		const edits = editor.selections.map(selection => {
			const range = selection.isEmpty ? doc.getWordRangeAtPosition(selection.active) ?? selection : selection;
			const text = doc.getText(range);
			const { newText, cursorOffset } = formatter(text, range, doc);
			const cursor = cursorOffset === undefined ? undefined : normalized(newText.slice(0, cursorOffset)).length;
			return { range, start: doc.offsetAt(range.start), length: text.length, replacement: normalized(newText), cursor };
		});
		const success = await editor.edit(builder => {
			for (const edit of edits) builder.replace(edit.range, edit.replacement);
		});
		if (!success) return;

		// The first selection is primary, even when it's the last in the file.
		let delta = 0;
		for (const edit of edits.slice().sort((a, b) => a.start - b.start)) {
			edit.start += delta;
			delta += edit.replacement.length - edit.length;
		}
		editor.selections = edits.map(({ start, cursor, replacement }) => new Selection(
			doc.positionAt(start + (cursor ?? 0)), doc.positionAt(start + (cursor ?? replacement.length))
		));
	}

	function applyComment(format: (text: string, author: string | null, pipeCell: boolean) => TextTransformation, author: string | null) {
		// All selections use the same original document. A comment follows
		// the selection, so its separator goes on the selection's last line.
		let tables: ReturnType<typeof documentTables> | undefined;
		return applyFormatting((text, range, doc) => {
			if (!author) return format(text, author, false);
			if (!tables) {
				const source = doc.getText();
				tables = source.includes('|') ? documentTables(source.split(/\r\n?|\n/)) : [];
			}
			const line = range.end.line;
			const table = firstTableInRange(tables, line, line);
			return format(text, author, !!table && table.separator !== line);
		});
	}

	function applyCodeBlockFormatting(): Promise<void> {
		return applyFormatting((text, range, doc) => {
			// Keep both fences on lines of their own, including when the
			// selection contains the line end before the following paragraph.
			const before = range.start.character > 0 ? '\n' : '';
			const after = range.end.character < doc.lineAt(range.end.line).text.length || text.endsWith('\n') ? '\n' : '';
			return { newText: before + wrapCodeBlock(text.replace(/\r?\n$/, '')).newText + after };
		});
	}

	function formatLines(editor: vscode.TextEditor, formatter: (text: string, range: LineRange) => TextTransformation, tableLines?: string[]) {
		const doc = editor.document;
		return editor.edit(builder => {
			for (const lines of selectedLines(editor.selections, tableLines)) {
				const range = new Range(doc.lineAt(lines.start).range.start, doc.lineAt(lines.end).range.end);
				const text = doc.getText(range);
				const { newText } = formatter(text, lines);
				if (newText !== text) builder.replace(range, newText);
			}
		});
	}

	function applyLineBasedFormatting(formatter: (text: string) => TextTransformation) {
		const editor = window.activeTextEditor;
		if (editor) return formatLines(editor, formatter);
	}

	function applyTableFormatting(formatter: (text: string, separatorIndex: number | undefined) => TextTransformation) {
		const editor = window.activeTextEditor;
		if (!editor) return;
		const lines: string[] = [];
		for (let line = 0; line < editor.document.lineCount; line++) lines.push(editor.document.lineAt(line).text);
		const tables = documentTables(lines);
		return formatLines(editor, (text, { start, end }) => {
			const formatted = formatter(text, tableSeparatorIndex(tables, lines, start, end));
			if (formatted.newText === text || !/^[ \t]/m.test(text)) return formatted;
			// The formatter trims its input. The indentation belongs to the
			// surrounding note or list, and losing it moves the table out.
			// An HTML table can become many rows from just one source line.
			const indent = (line: string) => /^[ \t]*/.exec(line)![0];
			const rows = formatted.newText.split('\n');
			if (lines[start].trimStart().startsWith('<')) {
				const prefix = indent(lines[start]);
				if (prefix.length * rows.length + formatted.newText.length > MAX_PADDED_TABLE_CHARS) return { newText: text };
				return { newText: prefix + rows.join('\n' + prefix) };
			}
			if (rows.length !== end - start + 1) return { newText: text };
			return { newText: rows.map((row, i) => indent(lines[start + i]) + row).join('\n') };
		}, lines);
	}

	return { applyComment, applyFormatting, applyCodeBlockFormatting, applyLineBasedFormatting, applyTableFormatting };
}
