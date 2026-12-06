// Notes, as `[^1]` and their definitions, `[^1]: text`, as the LSP reads
// them: a reference's definition, a definition's references, and a note's
// text, to hover over. Definitions are read by export's own reader
// (extractFootnoteDefinitions), references by the preview's parser, with
// export's rule (see scanNoteReferences in crossref-language.ts).

import { maskFrontmatter } from '../frontmatter';
import { extractFootnoteDefinitions } from '../md-to-docx-parse';
import { normalizeNewlines } from '../newlines';
import { scanNoteReferences, type NoteReference } from './crossref-language';

/** A note's definition: its label's brackets, `[^1]`, from `start` to
 *  `end`, and its text, as export reads it, the note's indent taken off */
export interface NoteDefinition {
	label: string;
	start: number;
	end: number;
	body: string;
}

/** A note at an offset: a reference to it or its definition's label */
export interface NoteAt {
	label: string;
	start: number;
	end: number;
	kind: 'reference' | 'definition';
}

// The last text read, which the language server asks of again and again
let last: { text: string; definitions: Map<string, NoteDefinition> } | undefined;

/** The document's notes' definitions, by label, the one export keeps of a
 *  label defined more than once */
export function scanNoteDefinitions(text: string): Map<string, NoteDefinition> {
	if (last?.text === text) return last.definitions;
	const definitions = new Map<string, NoteDefinition>();
	if (/^\[\^[a-zA-Z0-9_-]+\]:/m.test(text)) {
		// Its line ends as \n alone, as export has them, whose lines are the
		// text's, at its own offsets
		const extracted = extractFootnoteDefinitions(normalizeNewlines(maskFrontmatter(text)));
		const lineStarts = [0];
		for (const end of text.matchAll(/\r\n?|\n/g)) lineStarts.push(end.index + end[0].length);
		for (const [label, body] of extracted.definitions) {
			const start = lineStarts[extracted.starts.get(label)!];
			if (start === undefined) continue;
			definitions.set(label, { label, start, end: start + label.length + 3, body });
		}
	}
	last = { text, definitions };
	return definitions;
}

/** The note whose reference or definition's label is at `offset`, at
 *  either end of it too, or undefined */
export function findNoteAt(text: string, offset: number): NoteAt | undefined {
	if (!text.includes('[^')) return undefined;
	for (const definition of scanNoteDefinitions(text).values()) {
		if (offset >= definition.start && offset <= definition.end) {
			return { label: definition.label, start: definition.start, end: definition.end, kind: 'definition' };
		}
	}
	// One that starts at `offset` before one that ends there, as of
	// `[^a][^b]` at the second's [
	const references = scanNoteReferences(text);
	const reference = references.find(found => offset >= found.start && offset < found.end) ?? references.find(found => offset === found.end);
	return reference && { ...reference, kind: 'reference' };
}

/** The references to the note labelled `label`, in order */
export function findNoteReferences(text: string, label: string): NoteReference[] {
	return scanNoteReferences(text).filter(reference => reference.label === label);
}
