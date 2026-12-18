import type * as vscode from 'vscode';
import { documentCodeRegions } from './lsp/notes-as-text';
import { blankCodeRegions, overlapsCodeRegion } from './code-regions';
import { navigationMatches } from './navigation-matches';
import { creditAfterChangeAt, revisionHeaderAt } from './revision-metadata';

/** `text` with the inside of each change's credit, {@...} right after its
 *  closer, as x's, of the same length */
function blankCredits(text: string): string {
	let out = '';
	let from = 0;
	for (let at = text.indexOf('{@'); at !== -1; at = text.indexOf('{@', at + 2)) {
		const end = creditAfterChangeAt(text, at);
		if (end === -1) continue;
		out += text.slice(from, at + 2) + 'x'.repeat(end - at - 3) + '}';
		from = at = end;
		at -= 2;
	}
	return out + text.slice(from);
}

// Combined pattern for all Manuscript Markdown syntax in a single regex
// Using [\s\S]*? to match zero or more characters (including newlines) to support empty patterns
// Colored format highlights ==text=={color} must come before plain ==text== to match greedily
// Keep plain-highlight lookarounds in sync with syntaxes/manuscript-markdown.json
// and highlight-colors.ts (hlRe, isBlockedPredecessor). The test copies of this
// pattern must equal it (see changes.test.ts).
// AGENTS.md invariant: multi-line patterns may start mid-line for navigation;
// preview requires line-start, so navigation intentionally remains more permissive.
// A plain highlight's == opens none after an odd run of backslashes, whose
// last escapes its first =, as export and the preview read it (markdown-it's
// escape rule): \==a== is text, \\==a== a highlight. Its closing == has no
// such check, as export's has none. The lookbehind comes after the ==, so it
// runs only where an == is. The grammar's patterns match the run of
// backslashes instead: Oniguruma's lookbehind of no fixed length steps back to
// the line's start at each == after an even run.
// An == right after a { opens none either, as the preview reads it, but for
// a { that an odd run of backslashes escapes, which is text to export and
// the preview: \{==a==\} is a {, the highlighted a and a }, as import writes
// Word's literal braces around a highlight. The lookbehind for that { comes
// after the == too.
// Nor does an == right after such a { close one, as export, the preview and
// the decorations read it, whether or not a ==} closes its {==: a == b
// {==c==}{>>n<<}, which import writes for Word's a == b before a commented
// c, is a critic highlight on c and its comment, not a highlight of " b {".
// The same lookbehind follows the closing ==, so it runs only where an ==
// ends the highlight's text, and steps back only over the run of
// backslashes before the {. The grammar's patterns read a backslash in the
// text and the character after it as one instead, so a { right before the
// closing == is a {=='s only after an even run.
// A { after an odd run of backslashes, whose last escapes it, opens no
// CriticMarkup, as export and the preview read it (markdown-it's escape
// rule): \{++a++} is text, \\{++a++} an insertion. The openers share one {,
// with the lookbehind after it, so it runs only where a { is. The grammar's
// escaped_brace and extractAllDecorationRanges in highlight-colors.ts read
// the same.
// getAllMatches finds its matches with navigationMatches, which steps past
// an opener with no closer after it, as each searched the rest of the text.
// An alternative added here that starts with a { or a < and runs to the
// first of a closer after it needs a check there.
const combinedPattern = /\{(?<!(?<!\\)(?:\\\\)*\\\{)(?:\+\+([\s\S]*?)\+\+\}|--([\s\S]*?)--\}|\~\~([\s\S]*?)\~\~\}|#[a-zA-Z0-9_-]+>>([\s\S]*?)<<\}|>>([\s\S]*?)<<\}|#(?!(?:fig|tbl)-[a-zA-Z0-9_-])[a-zA-Z0-9_-]+\}|\/[a-zA-Z0-9_-]+\}|==([\s\S]*?)==\})|(?<!=)==(?<!(?<!\\)(?:\\\\)*\\==)(?<!(?<!\\)(?:\\\\)*\{==)([^}=]+)==(?<!(?<!\\)(?:\\\\)*\{==)\{[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\}|(?<!=)==(?<!(?<!\\)(?:\\\\)*\\==)(?<!(?<!\\)(?:\\\\)*\{==)([^}=]+)==(?<!(?<!\\)(?:\\\\)*\{==)(?![}=])|\~\~([\s\S]*?)\~\~|<!--([\s\S]*?)-->/g;

export function changeCommands({ window, Range, Selection }: Pick<typeof vscode, 'window' | 'Range' | 'Selection'>) {
	// Reopening a file can reuse both its URI and its previous version number.
	const cache = new WeakMap<vscode.TextDocument, { version: number; ranges: vscode.Range[] }>();

	function getAllMatches(document: vscode.TextDocument): vscode.Range[] {
		const cached = cache.get(document);
		if (cached?.version === document.version) return cached.ranges;

		const text = document.getText();
		const codeRegions = documentCodeRegions(text);
		// Filtering only after the scan let an opener in a code example
		// consume a real change's closer and hide both from navigation.
		// A change's credit's name, which a hand-typed one can have ~~ or ==
		// in, as letters, which start no match the scan could run on from
		const source = blankCredits(blankCodeRegions(text, codeRegions));
		const ranges: vscode.Range[] = [];
		// navigationMatches resumes at each match's end, so the ranges are
		// disjoint and already sorted by start.
		for (const match of navigationMatches(combinedPattern, source)) {
			const { start } = match;
			// A change's credit after it, {@Name (date)}, goes with it
			const end = /^\{(?:\+\+|--|~~)/.test(source.slice(start, start + 3)) && /(?:\+\+|--|~~)\}$/.test(source.slice(match.end - 3, match.end))
				? revisionHeaderAt(source, match.end)?.end ?? match.end : match.end;
			if (!overlapsCodeRegion(start, end, codeRegions)) {
				ranges.push(new Range(document.positionAt(start), document.positionAt(end)));
			}
		}
		cache.set(document, { version: document.version, ranges });
		return ranges;
	}

	function navigate(forward: boolean) {
		const editor = window.activeTextEditor;
		if (!editor) return;
		const ranges = getAllMatches(editor.document);
		if (!ranges.length) return;

		// With a bare cursor, skip a change starting exactly there. A selected
		// change can touch the next one, as a highlight does its comment.
		const selection = editor.selection;
		const position = forward ? selection.end : selection.start;
		let lo = 0, hi = ranges.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			const order = ranges[mid].start.compareTo(position);
			if (order < 0 || (order === 0 && forward && selection.isEmpty)) lo = mid + 1;
			else hi = mid;
		}
		const range = forward ? ranges[lo] ?? ranges[0] : ranges.at(lo - 1)!;
		editor.selection = new Selection(range.start, range.end);
		editor.revealRange(range);
	}

	function next() { navigate(true); }
	function prev() { navigate(false); }
	return { getAllMatches, next, prev };
}
