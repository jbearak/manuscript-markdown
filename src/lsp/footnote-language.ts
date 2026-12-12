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

// The texts last read, which the language server asks of again and again,
// a few, as hovers in one open document and then another alternate
interface Notes {
	text: string;
	definitions: Map<string, NoteDefinition>;
	ordered: NoteDefinition[];
	references?: NoteReference[];
	byLabel?: Map<string, NoteReference[]>;
}

const MOST_CACHED_TEXTS = 4;
const cached: Notes[] = [];

/** The document's notes' definitions, by label, the one export keeps of a
 *  label defined more than once */
function notesOf(text: string): Notes {
	const at = cached.findIndex(notes => notes.text === text);
	if (at >= 0) {
		const [notes] = cached.splice(at, 1);
		cached.unshift(notes);
		return notes;
	}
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
	// A later definition of the same label keeps the first one's map slot.
	const ordered = [...definitions.values()].sort((a, b) => a.start - b.start);
	const notes: Notes = { text, definitions, ordered };
	cached.unshift(notes);
	cached.length = Math.min(cached.length, MOST_CACHED_TEXTS);
	return notes;
}

export function scanNoteDefinitions(text: string): Map<string, NoteDefinition> {
	return notesOf(text).definitions;
}

// References need the preview parse. Locate them once, on the first
// lookup outside a definition, and reuse their source order for hovers.
function referencesOf(notes: Notes): NoteReference[] {
	return notes.references ??= scanNoteReferences(notes.text);
}

// Disjoint labels in source order. Between [^a][^b] take the one
// starting there, but include the end of a label elsewhere.
function atOffset(labels: NoteReference[], offset: number): NoteReference | undefined {
	let lo = 0, hi = labels.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (labels[mid].start <= offset) lo = mid + 1;
		else hi = mid;
	}
	const label = labels[lo - 1];
	return label && offset <= label.end ? label : undefined;
}

/** The note whose reference or definition's label is at `offset`, at
 *  either end of it too, or undefined */
export function findNoteAt(text: string, offset: number): NoteAt | undefined {
	const notes = notesOf(text);
	const definition = atOffset(notes.ordered, offset);
	if (definition) return { label: definition.label, start: definition.start, end: definition.end, kind: 'definition' };
	const reference = atOffset(referencesOf(notes), offset);
	return reference && { ...reference, kind: 'reference' };
}

/** The references to the note labelled `label`, in order */
export function findNoteReferences(text: string, label: string): NoteReference[] {
	const notes = notesOf(text);
	if (!notes.byLabel) {
		notes.byLabel = new Map();
		for (const ref of referencesOf(notes)) {
			const group = notes.byLabel.get(ref.label);
			if (group) group.push(ref);
			else notes.byLabel.set(ref.label, [ref]);
		}
	}
	return notes.byLabel.get(label)?.slice() ?? [];
}
