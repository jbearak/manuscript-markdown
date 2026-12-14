/**
 * Workspace symbols (Go to Symbol in Workspace, `#` in Quick Open) for the
 * citation keys of every `.bib` file in the workspace.
 *
 * The server does not scan the workspace tree itself (see "Bib file pairing"
 * in docs/language-server.md); it asks the client for the workspace's `.bib`
 * files with WORKSPACE_BIB_FILES_REQUEST, which the client answers with
 * `vscode.workspace.findFiles`, so `files.exclude` applies.
 *
 * Kept free of runtime imports from vscode-languageserver: the extension
 * imports the request name from here.
 */

import type { ParsedBibData } from './citekey-language';

/** Client request: returns the URIs of the workspace's `.bib` files. */
export const WORKSPACE_BIB_FILES_REQUEST = 'manuscriptMarkdown/workspaceBibFiles';
/** Client notification: the list WORKSPACE_BIB_FILES_REQUEST returns may
 *  have changed other than by a `.bib` file's creation or deletion, as by
 *  `files.exclude` or the workspace's folders. */
export const WORKSPACE_BIB_FILES_CHANGED_NOTIFICATION = 'manuscriptMarkdown/workspaceBibFilesChanged';

export interface BibKeyMatch {
	key: string;
	keyStart: number;
	keyEnd: number;
}

/**
 * Whether a workspace symbol query matches a key: the query's characters
 * appear in the key in order, ignoring case. VS Code ranks and filters the
 * results again by its own fuzzy score, so this only has to keep every key
 * VS Code could show.
 */
export function matchesWorkspaceSymbolQuery(key: string, query: string): boolean {
	const k = key.toLowerCase();
	let i = 0;
	for (const ch of query.toLowerCase()) {
		if (/\s/.test(ch)) {
			continue;
		}
		i = k.indexOf(ch, i);
		if (i < 0) {
			return false;
		}
		i += ch.length;
	}
	return true;
}

/** The most symbols a workspace symbol request gives, of all `.bib` files:
 *  a 20 MB `.bib` gave 267 MB of them at each keystroke. VS Code filters
 *  them again as the query grows, and asks again. */
export const MAX_WORKSPACE_SYMBOLS = 1000;

/** Each declaration in `bib` whose key matches `query`, in source order, the
 *  first `limit` of them. A key declared twice gives both, as the `.bib`
 *  document's outline does. */
export function findBibKeyMatches(bib: ParsedBibData, query: string, limit = Infinity): BibKeyMatch[] {
	const matches: BibKeyMatch[] = [];
	for (const r of bib.ranges) {
		if (matches.length >= limit) {
			break;
		}
		if (!bib.entries.has(r.key) || !matchesWorkspaceSymbolQuery(r.key, query)) {
			continue;
		}
		matches.push({ key: r.key, keyStart: r.keyStart, keyEnd: r.keyEnd });
	}
	return matches;
}
