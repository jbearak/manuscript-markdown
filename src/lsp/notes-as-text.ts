// A note's definition's label, at the start of its line
const NOTE_DEFINITION_RE = /^\[\^[a-zA-Z0-9_-]+\]:/;

/**
 * `text` with each note's definition text, as
 * export reads it (see extractFootnoteDefinitions in md-to-docx.ts): its
 * label, as `[^1]:`, and the note's indent of each line of it that starts
 * a block of it, after a blank line, as no-break spaces, which markdown-it
 * reads as text, not a link's definition or code, after the line's own
 * indent, as code's. Each line keeps its length.
 */
export function notesAsText(text: string): string {
	if (!/^\[\^[a-zA-Z0-9_-]+\]:/m.test(text)) return text;
	// Keep CRLF two characters wide for lookups in the original document.
	const lines = text.replace(/\r(?!\n)/g, '\n').split('\n');
	let inNote = false;
	for (let i = 0; i < lines.length; i++) {
		const definition = NOTE_DEFINITION_RE.exec(lines[i]);
		if (definition) {
			lines[i] = '\u00A0'.repeat(definition[0].length) + lines[i].slice(definition[0].length);
			inNote = true;
			continue;
		}
		if (!inNote) continue;
		const indent = /^(?: {4}|\t)/.exec(lines[i]);
		if (indent) {
			// Its indent past the note's, as code's, then the note's
			if (i > 0 && lines[i - 1].trim() === '') {
				const rest = lines[i].slice(indent[0].length);
				const own = /^[ \t]*/.exec(rest)![0];
				lines[i] = own + '\u00A0'.repeat(indent[0].length) + rest.slice(own.length);
			}
			continue;
		}
		// A blank line goes on in the note where an indented line is next
		if (lines[i].trim() === '') {
			let next = i + 1;
			while (next < lines.length && lines[next].trim() === '') next++;
			if (next < lines.length && /^(?: {4}|\t)/.test(lines[next])) {
				i = next - 1;
				continue;
			}
		}
		inNote = false;
	}
	return lines.join('\n');
}
