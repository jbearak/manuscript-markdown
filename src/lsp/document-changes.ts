import { type Position, TextDocument, type TextDocumentContentChangeEvent } from 'vscode-languageserver-textdocument';

/** With fewer changes than about this, the library is faster: it keeps where
 *  the lines start, which has to be found again in a text made anew. */
const MIN_JOINED = 20;

/** TextDocument.update, but for an edit of many places at once, as a Replace
 *  All or typing with many cursors. The library makes the whole text again for
 *  each place: seconds, for thousands of them in a large .bib. This makes it
 *  once, where that gives the same document, and otherwise asks the library. */
export function updateDocument(doc: TextDocument, changes: TextDocumentContentChangeEvent[], version: number): TextDocument {
	const text = changes.length < MIN_JOINED ? undefined : joinedText(doc, changes);
	return TextDocument.update(doc, text === undefined ? changes : [{ text }], version);
}

/** The text after `changes`, if they go from the end of the text to its start,
 *  as VS Code sends them. Each one's positions are those of the text that the
 *  changes made so far leave, which up to there is still `doc`'s own. */
function joinedText(doc: TextDocument, changes: TextDocumentContentChangeEvent[]): string | undefined {
	const text = doc.getText();
	const pieces: string[] = [];
	let start = text.length;
	let lines = doc.lineCount;
	for (const change of changes) {
		if (!('range' in change) || !change.range) return undefined;
		const from = exactOffset(doc, change.range.start);
		const to = exactOffset(doc, change.range.end);
		if (from === undefined || to === undefined || from > to || to > start) return undefined;
		pieces.push(text.slice(to, start), change.text);
		start = from;
		lines += lineCount(change.text) - 1 - (change.range.end.line - change.range.start.line);
	}
	pieces.push(text.slice(0, start));
	const joined = pieces.reverse().join('');
	// Where an edit brings a \r and a \n together, the library goes on counting two
	// line ends, and later positions rest on its count. VS Code never sends such an edit.
	return joined.includes('\r') && lineCount(joined) !== lines ? undefined : joined;
}

/** Where `position` is, unless it's past the end of its line or of the text.
 *  Where such a one leads can change with the text after it. */
function exactOffset(doc: TextDocument, position: Position): number | undefined {
	const offset = doc.offsetAt(position);
	const at = doc.positionAt(offset);
	return at.line === position.line && at.character === position.character ? offset : undefined;
}

const lineCount = (text: string): number => TextDocument.create('', '', 0, text).lineCount;
