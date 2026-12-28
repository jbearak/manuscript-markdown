import { LruCache } from '../lru-cache';
import { TextDocument } from 'vscode-languageserver-textdocument';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import { fileURLToPath, pathToFileURL } from 'url';
import { bareDoi, bareUrl, BibtexEntry, BibtexSourceRange, delimitedBibtexValue, type ParsedBibtexWithRaw, parseBibtexWithRaw, stripOuterBraces, stripWrappingBraces } from '../bibtex-parser';
import { isCitableKey, isCitationKeyChar, isCrossRefKey, linkTextEnd, readCitationItems } from '../citation-syntax';
import { blankCodeRegions, computeMarkdownRegions, isInsideCodeRegion, regionAt, type CodeRegion } from '../code-regions';
import { commentEnds } from '../markdown/html';
import { citationSpanAt, criticSpanAt } from '../inline-syntax';
import { isEscapedAt } from '../math-delimiters';
import { citationTextParser } from '../md-to-docx-parse';
import { documentCodeRegions, noteLinks, readDocumentParts } from './notes-as-text';
import { Frontmatter, maskFrontmatter, normalizeBibPath, parseFrontmatter } from '../frontmatter';
import { scanCrossRefs } from './crossref-language';
import { isForeignNetworkPath } from '../network-path';

// --- Implementation notes ---
// - BibTeX key offsets: locate keys starting after opening `{`, not first substring match
//   in whole header
// - Bib reverse-map recovery: on .bib create/change, recheck open markdown docs not yet
//   in docToBibMap and backfill

const realpathNativeAsync = promisify(fs.realpath.native);

/** The next match at or after `from` of /\[[^\]]*@[^\]]*]/: an unescaped [, the
 *  first ] after it, and an @ between them, as [start, end) or undefined.
 *  A linear scan, as that regex, tried from each [, took cubic time on a
 *  run of [@ with no ]. Where a [ has no @ before its ], no [ before that ]
 *  has one, so the scan goes on past it. */
function nextCitationSegment(text: string, from: number): [number, number] | undefined {
	let open = text.indexOf('[', from);
	let at = -2;
	while (open !== -1) {
		// CommonMark §2.4. An escaped opener can't claim a later citation.
		if (isEscapedAt(text, open)) {
			open = text.indexOf('[', open + 1);
			continue;
		}
		const close = text.indexOf(']', open + 1);
		if (close === -1) return undefined;
		// The first @ after this [, looked up again only once it's behind
		if (at !== -1 && at <= open) at = text.indexOf('@', open + 1);
		if (at !== -1 && at < close) return [open, close + 1];
		open = text.indexOf('[', close + 1);
	}
	return undefined;
}

/** The start of a citation's text on this line. As in export's
 *  citationEnd, a [ before another [ only opens the citation if an @ or
 *  -@ immediately follows it. Thus [text [@smith] cites smith, while
 *  [@smith, see [@other]] has a [ in the locator. */
function citationStart(line: string, start: number): number {
	let at = start;
	while (!/^-?@/.test(line.slice(at, at + 2))) {
		const next = line.indexOf('[', at);
		if (next === -1) break;
		at = next + 1;
	}
	return at;
}

export { LruCache } from '../lru-cache';

export const canonicalCache = new LruCache<string, string>(256);
let canonicalVersion = 0;


export interface CitekeyUsage {
	key: string;
	keyStart: number;
	keyEnd: number;
}

export interface CompletionContextAtOffset {
	prefix: string;
	replaceStart: number;
	atOffset: number;
}

export interface ParsedBibData {
	filePath: string;
	/** Line offsets for the exact snapshot that supplied the key offsets.
	 * The server resolves the URI for each request separately. An open
	 * file's are its document's, which an edit changes in place, so read
	 * them before waiting for anything else. */
	positions: Pick<TextDocument, 'positionAt' | 'offsetAt'>;
	entries: Map<string, BibtexEntry>;
	/** Every delimited entry occurrence, in source order — see
	 *  `BibtexSourceRange`. Repeated keys appear once per occurrence.
	 *  Navigation deliberately uses all of these, including ones marked
	 *  `trusted: false`: while a user is mid-edit with a brace temporarily
	 *  missing, a best-effort location still beats no location at all. Only
	 *  byte-level mutation needs to filter on `trusted`. */
	ranges: BibtexSourceRange[];
	/** First declaration offset of each citation key, derived from `ranges`. */
	keyOffsets: Map<string, number>;
}

export function uriToFsPath(uri: string): string | undefined {
	if (!uri.startsWith('file://')) {
		return undefined;
	}
	try {
		return fileURLToPath(uri);
	} catch {
		return undefined;
	}
}

export function fsPathToUri(fsPath: string): string {
	return pathToFileURL(fsPath).toString();
}

/** Bound retries when edits keep invalidating a pending editor or disk lookup. */
export const MAX_LOOKUP_ATTEMPTS = 3;

/** Share even the first walk of the open editors across concurrent requests. */
export interface OpenDocumentIndex {
	/** Changes when documents or their paths change, even during a lookup. */
	readonly membershipVersion?: number;
	indexedVersion?: number;
	byPath?: Promise<Map<string, string>>;
}

/** The open document at `fsPath`, by its path and not its URI's text: the
 *  client's URI need not be the one fsPathToUri makes, as VS Code's
 *  `file:///c%3A/…` for `C:\…` on Windows, or `%3A` for a `:` in a name. */
export async function findOpenDocumentForPath<T extends { uri: string }>(
	documents: { get(uri: string): T | undefined; all(): T[] },
	fsPath: string,
	index: OpenDocumentIndex = {},
): Promise<T | undefined> {
	const exactUri = fsPathToUri(fsPath);
	// Keep only URIs. The first alias in editor order wins unless the
	// exact URI is open. Always get the current document from the server.
	async function pathsOf(version: number | undefined) {
		const paths = new Map<string, string>();
		for (const { uri } of documents.all()) {
			const docPath = uriToFsPath(uri);
			if (!docPath) continue;
			const key = await canonicalizeFsPathAsync(docPath);
			if (version !== index.membershipVersion) break;
			if (!paths.has(key)) paths.set(key, uri);
		}
		return paths;
	}
	for (let attempt = 0; attempt < MAX_LOOKUP_ATTEMPTS; attempt++) {
		const version = index.membershipVersion;
		const exact = documents.get(exactUri);
		if (exact) return exact;
		const canonical = await canonicalizeFsPathAsync(fsPath);
		if (version !== index.membershipVersion) continue;
		if (!index.byPath || index.indexedVersion !== version) {
			index.indexedVersion = version;
			index.byPath = pathsOf(version);
		}
		const paths = await index.byPath;
		if (version !== index.membershipVersion) continue;
		const uri = paths.get(canonical);
		if (!uri) return undefined;
		const doc = documents.get(uri);
		if (doc) return doc;
		// A caller without a version can still close the first alias.
		index.byPath = undefined;
	}
	return undefined;
}

export function canonicalizeFsPath(fsPath: string): string {
	let value = path.resolve(fsPath);
	try {
		value = fs.realpathSync.native(value);
	} catch {
		// keep resolved path when realpath cannot be resolved
	}
	value = path.normalize(value);
	if (process.platform === 'win32' || process.platform === 'darwin') {
		value = value.toLowerCase();
	}
	return value;
}

export async function canonicalizeFsPathAsync(fsPath: string): Promise<string> {
	const resolvedPath = path.resolve(fsPath);
	const cached = canonicalCache.get(resolvedPath);
	if (cached !== undefined) return cached;
	const version = canonicalVersion;
	let value = resolvedPath;
	try {
		value = await realpathNativeAsync(value);
	} catch {
		// keep resolved path when realpath cannot be resolved
	}
	value = path.normalize(value);
	if (process.platform === 'win32' || process.platform === 'darwin') {
		value = value.toLowerCase();
	}
	// A watched change during realpath invalidates the open editor index.
	// Its next build must not find the old path in this cache.
	if (version === canonicalVersion) canonicalCache.set(resolvedPath, value);
	return value;
}

export function invalidateCanonicalCache(fsPath: string): void {
	canonicalVersion++;
	canonicalCache.delete(path.resolve(fsPath));
}



export function pathsEqual(a: string, b: string): boolean {
	return canonicalizeFsPath(a) === canonicalizeFsPath(b);
}

/** A citation's brackets with a cross-reference's key in them, which
 *  export reads as text, its keys none, from start to end, in order, as
 *  export reads them, wherever the key is in them, and over lines (see
 *  scanCrossRefs) */
function literalCitations(text: string): Array<[number, number]> {
	return scanCrossRefs(text).flatMap(usage => (usage.form === 'literal' ? [[usage.start, usage.end] as [number, number]] : []));
}

/** `usages`, in order, but those in `literals`, in order */
function outsideLiterals(usages: CitekeyUsage[], literals: Array<[number, number]>): CitekeyUsage[] {
	if (literals.length === 0) return usages;
	let k = 0;
	return usages.filter(usage => {
		while (k < literals.length && literals[k][1] <= usage.keyStart) k++;
		return !(k < literals.length && literals[k][0] < usage.keyStart);
	});
}

export function scanCitationUsages(text: string): CitekeyUsage[] {
	if (!text.includes('@')) return [];
	const usages: CitekeyUsage[] = [];
	let documentLinks: Record<string, unknown> | undefined;
	readDocumentParts(maskFrontmatter(text), (source, offset, inNote) => {
		if (inNote && !source.includes('@')) return;
		const { regions, scanText } = citationRegions(source, inNote);
		if (!inNote) documentLinks = regions.linkDefinitions;
		else regions.linkDefinitions = noteLinks(regions.linkDefinitions, documentLinks);
		for (const { key, keyStart, keyEnd } of scanBlankedCitationUsages(source, regions, scanText)) {
			usages.push({ key, keyStart: offset(keyStart), keyEnd: offset(keyEnd) });
		}
	});
	return outsideLiterals(usages.sort((a, b) => a.keyStart - b.keyStart), literalCitations(text));
}

function citationRegions(source: string, inNote: boolean) {
	// A comment can quote backticks, and code can quote comment openers.
	// Only the first opener counts. Inline HTML comments stop at block
	// boundaries (CommonMark §§4.6, 6.6).
	const comments: CodeRegion[] = [];
	const inline = { src: source, posMax: source.length };
	let ends: Int32Array | undefined;
	const regions = computeMarkdownRegions(source, {
		includeTables: true, inlineBlocks: 'separate', html: 'all', exportQuotes: inNote,
		onInlineMarker(start, block) {
			if (!block) return;
			let end: number;
			if (source[start] === '{') {
				const span = criticSpanAt(inline, start);
				if (span?.kind !== 'comment') return;
				end = span.end;
			} else {
				if (!source.startsWith('<!--', start) || source.startsWith('<!-->', start) || source.startsWith('<!--->', start)) return;
				const close = (ends ??= commentEnds(source))[start + 4];
				if (close < 0 || close + 3 > block.end) return;
				end = close + 3;
			}
			comments.push({ start, end });
			return end;
		},
	});
	const scanText = blankCodeRegions(source, [...regions.codeRegions, ...regions.htmlRegions, ...comments]);
	return { regions, scanText };
}

/**
 * A bracketed segment can span several blocks, even an unfinished citation
 * followed by a heading and another citation. Keep finding keys on each
 * line in that case. Read each line's items as export does, including
 * punctuation and non-ASCII letters, with offsets in the original text.
 */
function scanBlankedCitationUsages(source: string, regions: ReturnType<typeof computeMarkdownRegions>, scanText: string): CitekeyUsage[] {
	const md = citationTextParser();
	const state = new md.inline.State(source, md, { references: regions.linkDefinitions }, []);
	const usages: CitekeyUsage[] = [];
	// Whether `at` is in a link's text in `block`, whose links are found once,
	// in a state of its own that ends where the block does
	let linkTexts: { block: object; ranges: Array<[number, number]> } | undefined;
	const inLinkIn = (block: { start: number; end: number }, at: number): boolean => {
		if (linkTexts?.block !== block) {
			const ranges: Array<[number, number]> = [];
			const inline = new md.inline.State(source, md, state.env, []);
			inline.posMax = block.end;
			for (let k = scanText.indexOf('[', block.start); k !== -1 && k < block.end; k = scanText.indexOf('[', k + 1)) {
				const end = isEscapedAt(source, k) ? -1 : linkTextEnd(inline, k);
				if (end === -1) continue;
				ranges.push([k, end]);
				k = end;
			}
			linkTexts = { block, ranges };
		}
		return linkTexts.ranges.some(([start, end]) => start < at && at < end);
	};
	for (let found = nextCitationSegment(scanText, 0); found; found = nextCitationSegment(scanText, found[1])) {
		const inner = scanText.slice(found[0] + 1, found[1] - 1);
		const open = found[0] + citationStart(inner, 0);
		const block = regionAt(open, regions.inlineBlocks);
		// A link definition has no inline block of its own (CommonMark §4.7),
		// so its own items aren't citations, but a bracket left open in it
		// can run into a later block's: read on line by line, keeping only
		// the items in an inline block.
		// Ask export about a complete prefixed group, using its original
		// text so a code span in the prefix still counts as formatting.
		// Preserve the line-by-line recovery below across block boundaries.
		if (block && found[1] <= block.end) {
			if (isEscapedAt(source, open)) continue;
			if (!/^-?@/.test(source.slice(open + 1, open + 3)) && citationSpanAt(state, open, false, true) !== found[1] - 1) continue;
			// One export reads as text in a link's text alone, before a note's reference
			if (!/^-?@/.test(source.slice(open + 1, open + 3)) && citationSpanAt(state, open, true, true) === -1 && inLinkIn(block, open)) continue;
		}
		let offset = found[0] + 1;
		for (const line of inner.split(/[\r\n]/)) {
			const start = offset;
			offset += line.length + 1;
			if (!line.includes('@')) continue;
			// A continued line can begin with a blockquote's markers.
			const lead = start === found[0] + 1 ? 0 : /^[ \t>]*/.exec(line)![0].length;
			const from = citationStart(line, lead);
			const items = readCitationItems(line.slice(from));
			if (items.some(item => item.markStart !== -1 && isCrossRefKey(item.key))) continue;
			for (const item of items) {
				if (item.markStart === -1 || !item.key) continue;
				const keyStart = start + from + item.itemStart + item.keyStart;
				if (!block && !regionAt(keyStart, regions.inlineBlocks)) continue;
				usages.push({ key: item.key, keyStart, keyEnd: keyStart + item.key.length });
			}
		}
	}
	return usages;
}

// Both the citation scanner and the BibTeX reader give disjoint keys in
// source order. Include the cursor just past a key, and its @ in Markdown.
function keyAt(ranges: readonly CitekeyUsage[], offset: number, includeMark: boolean): string | undefined {
	let lo = 0, hi = ranges.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (ranges[mid].keyEnd < offset) lo = mid + 1;
		else hi = mid;
	}
	const range = ranges[lo];
	return range && offset >= range.keyStart - (includeMark ? 1 : 0) ? range.key : undefined;
}

// Share the scan between hovers, definitions and Find References, including
// switches between open manuscripts. An edit changes the key.
interface Citations {
	ordered: CitekeyUsage[];
	byKey?: Map<string, CitekeyUsage[]>;
}

const recentCitations = new LruCache<string, Citations>(4);

// Find References visits every chapter sharing the bibliography in the
// same order on each search. Once that exceeds the recent-text cache,
// every lookup evicts the next one. Keep an open chapter's positions for
// its own lifetime. Reopening the same URI creates a new TextDocument.
const openCitations = new WeakMap<TextDocument, { version: number; citations: Citations }>();

function citationsOf(source: string | TextDocument): Citations {
	if (typeof source !== 'string') {
		const cached = openCitations.get(source);
		if (cached?.version === source.version) return cached.citations;
		const citations = { ordered: scanCitationUsages(source.getText()) };
		openCitations.set(source, { version: source.version, citations });
		return citations;
	}
	let citations = recentCitations.get(source);
	if (!citations) {
		citations = { ordered: scanCitationUsages(source) };
		recentCitations.set(source, citations);
	}
	return citations;
}

export function findCitekeyAtOffset(source: string | TextDocument, offset: number): string | undefined {
	if (offset < 0 || offset >= (typeof source === 'string' ? source : source.getText()).length) return undefined;
	return keyAt(citationsOf(source).ordered, offset, true);
}

/** A bibliography edit changes which keys exist, but the positions to
 * check stay the same until this manuscript changes. */
export function documentCitations(doc: TextDocument): readonly CitekeyUsage[] {
	return citationsOf(doc).ordered;
}

export function findUsagesForKey(source: string | TextDocument, key: string): CitekeyUsage[] {
	const citations = citationsOf(source);
	if (!citations.byKey) {
		citations.byKey = new Map();
		for (const usage of citations.ordered) {
			const group = citations.byKey.get(usage.key);
			if (group) group.push(usage);
			else citations.byKey.set(usage.key, [usage]);
		}
	}
	return citations.byKey.get(key) ?? [];
}

export function getCompletionContextAtOffset(text: string, offset: number): CompletionContextAtOffset | undefined {
	if (offset < 0 || offset > text.length) {
		return undefined;
	}

	let replaceStart = offset;
	while (replaceStart > 0 && isCitationKeyChar(text.charAt(replaceStart - 1))) {
		replaceStart--;
	}

	const atOffset = replaceStart - 1;
	if (atOffset < 0 || text.charAt(atOffset) !== '@') {
		return undefined;
	}
	// After the @, which most offsets have none at: the code regions are
	// read from the whole text, and the editor asks at each character typed
	if (isInsideCodeRegion(atOffset, documentCodeRegions(text))) {
		return undefined;
	}
	if (!isInsideCitationSegmentAtOffset(text, atOffset) && !isBareCitationContext(text, atOffset)) {
		return undefined;
	}

	return {
		prefix: text.slice(replaceStart, offset),
		replaceStart,
		atOffset,
	};
}

/**
 * The files the server tries, in order, for the bibliography written in
 * frontmatter, as `bibliography: refs/library`, with `.bib` added where it
 * has none (see normalizeBibPath): a relative path in `markdownDir`, then in
 * each workspace root; a path that starts with `/` in each workspace root,
 * then as written; any other absolute path as written.
 */
export function writtenBibliographyCandidates(
	bibliography: string,
	markdownDir: string,
	workspaceRootPaths: readonly string[],
): string[] {
	const bibFile = normalizeBibPath(bibliography);
	const candidates: string[] = [];
	if (bibFile.startsWith('/')) {
		const rel = bibFile.slice(1);
		for (const workspaceRoot of workspaceRootPaths) {
			candidates.push(path.join(workspaceRoot, rel));
		}
		candidates.push(bibFile);
	} else if (path.isAbsolute(bibFile)) {
		candidates.push(bibFile);
	} else {
		candidates.push(path.join(markdownDir, bibFile));
		for (const workspaceRoot of workspaceRootPaths) {
			candidates.push(path.join(workspaceRoot, bibFile));
		}
	}
	return candidates;
}

/**
 * The files the server tries, in order and each once, for the bibliography
 * of the Markdown file at `markdownPath`: those of the bibliography written
 * in its frontmatter, if any (see writtenBibliographyCandidates), then, with
 * `fallback`, the file of its name with `.bib` for `.md`.
 */
function bibliographyCandidates(
	markdownPath: string,
	bibliography: string | undefined,
	workspaceRootPaths: readonly string[],
	fallback: boolean,
): string[] {
	const basePath = markdownPath.replace(/\.md$/i, '');
	const candidates = bibliography ? writtenBibliographyCandidates(bibliography, path.dirname(basePath), workspaceRootPaths) : [];
	if (fallback) candidates.push(basePath + '.bib');
	// None on another machine: the server reads these on open, before the
	// user does anything (see isForeignNetworkPath)
	return [...new Set(candidates)].filter(c => !isForeignNetworkPath(c, markdownPath));
}

async function firstExistingFileAsync(candidates: readonly string[]): Promise<string | undefined> {
	for (const c of candidates) {
		if (await isExistingFileAsync(c)) return c;
	}
	return undefined;
}

export function resolveBibliographyPath(
	markdownUri: string,
	markdownText: string,
	workspaceRootPaths: string[]
): string | undefined {
	const markdownPath = uriToFsPath(markdownUri);
	if (!markdownPath) {
		return undefined;
	}
	const { metadata } = parseFrontmatter(markdownText);
	return bibliographyCandidates(markdownPath, metadata.bibliography, workspaceRootPaths, true).find(isExistingFile);
}

export async function resolveBibliographyPathAsync(
	markdownUri: string,
	markdownText: string,
	workspaceRootPaths: string[],
	metadata?: Frontmatter
): Promise<string | undefined> {
	const markdownPath = uriToFsPath(markdownUri);
	if (!markdownPath) {
		return undefined;
	}
	const fm = metadata ?? parseFrontmatter(markdownText).metadata;
	return firstExistingFileAsync(bibliographyCandidates(markdownPath, fm.bibliography, workspaceRootPaths, true));
}

/**
 * The file the server resolves for `bibliography` as written in the
 * frontmatter of the Markdown file at `markdownUri`, as
 * resolveBibliographyPathAsync does but without its fallback to the file of
 * the document's name: the first of its candidates that exists, or
 * undefined where none does.
 */
export async function resolveWrittenBibliographyPathAsync(
	markdownUri: string,
	bibliography: string,
	workspaceRootPaths: readonly string[],
): Promise<string | undefined> {
	const markdownPath = uriToFsPath(markdownUri);
	if (!markdownPath) {
		return undefined;
	}
	return firstExistingFileAsync(bibliographyCandidates(markdownPath, bibliography, workspaceRootPaths, false));
}


export function parseBibDataFromText(filePath: string, text: string): ParsedBibData {
	// One scan supplies entries, ranges, and key offsets. Deriving offsets from
	// the parser's ranges (rather than re-scanning for `@type{key,`) keeps them
	// honest: a `@book{ref1,` inside a note field is not a declaration, and an
	// entry whose closing brace is missing has no location worth jumping to.
	// TextDocument builds its line index lazily, on the first position
	// request. Keep it with this parse across symbols, hovers and definitions.
	return bibDataOf(filePath, parseBibtexWithRaw(text), TextDocument.create(fsPathToUri(filePath), 'bibtex', 0, text));
}

/** The data of a .bib file as the parser read it (see parseBibDataFromText) */
export function bibDataOf(
	filePath: string,
	{ parsed, ranges }: Pick<ParsedBibtexWithRaw, 'parsed' | 'ranges'>,
	positions: ParsedBibData['positions'],
): ParsedBibData {
	const keyOffsets = new Map<string, number>();
	for (const range of ranges) {
		// First occurrence wins — that is the declaration a lookup should reach.
		if (!keyOffsets.has(range.key)) keyOffsets.set(range.key, range.keyStart);
	}
	return { filePath, positions, entries: parsed, ranges, keyOffsets };
}

/** The keys of a .bib file's entries, as the parser read them (`ranges`),
 *  that no Markdown citation can cite, as one with a ; or a ], which ends
 *  its item or its citation there, or a backtick (see isCitableKey) */
export function findUncitableBibKeys(ranges: readonly BibtexSourceRange[]): BibtexSourceRange[] {
	return ranges.filter(range => !isCitableKey(range.key));
}

/** The entries of a .bib file, as the parser read them (`ranges`), that give
 *  a field more than once, which BibTeX reads the first of, but biber and
 *  this extension the last (see BibtexSourceRange.repeatedFields) */
export function findRepeatedBibFields(
	ranges: readonly BibtexSourceRange[],
): Array<BibtexSourceRange & { repeatedFields: string[] }> {
	return ranges.filter((range): range is BibtexSourceRange & { repeatedFields: string[] } => range.repeatedFields !== undefined);
}

export function findBibKeyAtOffset(parsedBib: ParsedBibData, offset: number): string | undefined {
	// Every declaration can be hovered. Go to Definition still uses the
	// first occurrence recorded in keyOffsets.
	return keyAt(parsedBib.ranges, offset, false);
}
export function isInsideCitationSegmentAtOffset(text: string, atOffset: number): boolean {
	const openBracket = text.lastIndexOf('[', atOffset);
	if (openBracket === -1) {
		return false;
	}
	const closedBefore = text.lastIndexOf(']', atOffset);
	if (closedBefore > openBracket) {
		return false;
	}
	const lineEnd = text.indexOf('\n', openBracket + 1);
	const sameLineEnd = lineEnd !== -1 ? lineEnd : text.length;
	const closeBracket = text.indexOf(']', openBracket + 1);
	// Only use ] as segment end if it's on the same line as [
	const closeBracketOnSameLine = closeBracket !== -1 && closeBracket < sameLineEnd ? closeBracket : -1;
	const segmentEnd = closeBracketOnSameLine !== -1 ? closeBracketOnSameLine : sameLineEnd;
	if (atOffset > segmentEnd) {
		return false;
	}
	const inside = text.slice(openBracket + 1, segmentEnd);
	return inside.includes('@');
}

/** Bare/inline citation: @key outside brackets (valid Pandoc syntax). */
function isBareCitationContext(text: string, atOffset: number): boolean {
	if (atOffset > 0 && /[A-Za-z0-9._\-\/+=`]/.test(text.charAt(atOffset - 1))) {
		return false;
	}
	return true;
}

function isExistingFile(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

async function isExistingFileAsync(filePath: string): Promise<boolean> {
	try {
		return (await fsp.stat(filePath)).isFile();
	} catch {
		return false;
	}
}

export interface BibFieldLinkValid {
	fieldName: string;
	value: string;
	url: string;
	label: string;
	invalid?: false;
}

export interface BibFieldLinkInvalid {
	fieldName: string;
	value: string;
	url?: undefined;
	label: string;
	invalid: true;
}

export type BibFieldLink = BibFieldLinkValid | BibFieldLinkInvalid;

// Only locate the opener here. The bibliography reader pairs it with
// its own closer, past quotes in titles and braces in paths.
const BIB_FIELD_LINK_RE = /^\s*(doi|isbn|issn|url)\s*=\s*[{"]/i;

// DOIs: digits, letters, dots, slashes, hyphens, underscores, colons, semicolons, parens
const VALID_DOI_RE = /^10\.\d{4,}[/.][A-Za-z0-9./_\-:;()]+$/;
// ISBNs: digits and hyphens (ISBN-10 or ISBN-13), check digit may be X
const VALID_ISBN_RE = /^[\d-]{9,17}[\dXx]$/;
// ISSNs: 4 digits, hyphen, 3 digits, check digit (digit or X)
const VALID_ISSN_RE = /^\d{4}-?\d{3}[\dXx]$/;

const VALID_URL_RE = /^https?:\/\/\S+$/i;

/** Text from a .bib or .md, escaped for a hover: the hover's Markdown may
 *  run the extension's trusted commands (openBibFile, revealBibFile), so
 *  such text must not open a link, autolink or HTML tag of its own. Bold
 *  and italics still render. */
export function escapeMarkdownLinks(text: string): string {
	return text.replace(/[\\[\]<>]/g, '\\$&');
}

export function buildBibFieldLink(fieldName: string, rawValue: string): BibFieldLink | undefined {
	const name = fieldName.toLowerCase();
	const trimmed = rawValue.trim();
	const value = trimmed.startsWith('{') ? stripWrappingBraces(trimmed) : trimmed;
	if (!value) return undefined;

	switch (name) {
		case 'doi': {
			const doi = bareDoi(value) ?? value;
			if (!VALID_DOI_RE.test(doi)) {
				return { fieldName: name, value, label: `Invalid DOI: ${escapeMarkdownLinks(value)}`, invalid: true };
			}
			return { fieldName: name, value, url: 'https://doi.org/' + doi.replace(/[()]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()), label: 'Access via DOI' };
		}
		case 'isbn':
			if (!VALID_ISBN_RE.test(value)) {
				return { fieldName: name, value, label: `Invalid ISBN: ${escapeMarkdownLinks(value)}`, invalid: true };
			}
			return { fieldName: name, value, url: 'https://search.worldcat.org/isbn/' + value, label: 'Look up ISBN' };
		case 'issn':
			if (!VALID_ISSN_RE.test(value)) {
				return { fieldName: name, value, label: `Invalid ISSN: ${escapeMarkdownLinks(value)}`, invalid: true };
			}
			return { fieldName: name, value, url: 'https://portal.issn.org/resource/ISSN/' + value, label: 'Look up ISSN' };
		case 'url': {
			const url = bareUrl(value);
			if (!VALID_URL_RE.test(url)) {
				return { fieldName: name, value, label: `Invalid URL: ${escapeMarkdownLinks(value)}`, invalid: true };
			}
			// The url is a hover link's destination, which a parenthesis or a
			// backslash escaping one can end, and after which an angle bracket
			// can start an autolink of the hover's own, as to a trusted command
			// (white space, which also ends it, VALID_URL_RE rules out); so
			// encode those. Brackets stay, as an IPv6 host needs them.
			return { fieldName: name, value, url: url.replace(/[()\\<>]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()), label: 'Access via URL' };
		}
		default:
			return undefined;
	}
}

export function getAccessLinksForEntry(entry: BibtexEntry): BibFieldLinkValid[] {
	const links: BibFieldLinkValid[] = [];
	for (const field of ['doi', 'isbn', 'issn', 'url'] as const) {
		const value = entry.fields.get(field);
		if (value) {
			const link = buildBibFieldLink(field, value);
			if (link && !link.invalid) {
				links.push(link);
			}
		}
	}
	return links;
}

export function findBibFieldLinkAtLine(lineText: string): BibFieldLink | undefined {
	const match = BIB_FIELD_LINK_RE.exec(lineText);
	if (!match) return undefined;

	const fieldName = match[1].toLowerCase();
	const value = delimitedBibtexValue(lineText, match[0].length - 1);
	if (!value) return undefined;

	return buildBibFieldLink(fieldName, value);
}

// --- File field support ---

export interface BibFileEntry {
	description: string;
	filePath: string;
	fileType: string;
	fileName: string; // basename for display
}

const BIB_FILE_FIELD_RE = /^\s*file\s*=\s*[{"]/i;

/**
 * Split a string on unescaped occurrences of `sep`.
 * Backslash-escaped separators (`\:`, `\;`) are treated as literal characters.
 */
function splitOnUnescaped(str: string, sep: string): string[] {
	const parts: string[] = [];
	let current = '';
	for (let i = 0; i < str.length; i++) {
		if (str[i] === '\\' && i + 1 < str.length && str[i + 1] === sep) {
			current += sep;
			i++;
		} else if (str[i] === sep) {
			parts.push(current);
			current = '';
		} else {
			current += str[i];
		}
	}
	parts.push(current);
	return parts;
}

/**
 * Parse a BibTeX file field value into individual file entries.
 * Format: `Description:Path:Type` with entries separated by `;`.
 * Colons and semicolons in paths can be escaped with backslash.
 */
export function parseFileFieldValue(rawValue: string): BibFileEntry[] {
	const value = stripOuterBraces(rawValue.trim()).trim();
	if (!value) return [];

	const entries: BibFileEntry[] = [];
	for (const segment of splitOnUnescaped(value, ';')) {
		const trimmed = segment.trim();
		if (!trimmed) continue;

		const parts = splitOnUnescaped(trimmed, ':');
		let description = '';
		let filePath: string;
		let fileType = '';

		const first = parts[0].trim();
		// A drive's colon belongs to the path with or without a trailing
		// file type. splitOnUnescaped has already decoded any escaped colon.
		const drive = parts.length >= 2 && /^[A-Za-z]$/.test(first) && /^[/\\]/.test(parts[1]);
		if (parts.length === 1 || (drive && parts.length === 2)) {
			filePath = parts.join(':').trim();
		} else if (parts.length >= 3) {
			// Standard format: Description:Path:Type
			// Path may contain colons (e.g. Windows drive letter), so join middle parts
			fileType = parts[parts.length - 1].trim();
			if (drive) {
				// No description — first part is the drive letter
				filePath = parts.slice(0, -1).join(':').trim();
			} else {
				description = first;
				filePath = parts.slice(1, -1).join(':').trim();
			}
		} else {
			// Two parts: treat as Path:Type
			filePath = first;
			fileType = parts[1].trim();
		}

		if (!filePath) continue;

		const fileName = path.basename(filePath);
		entries.push({ description, filePath, fileType, fileName });
	}

	return entries;
}

/** Check whether a .bib line is a file field and return parsed file entries. */
export function findBibFileFieldAtLine(lineText: string): BibFileEntry[] | undefined {
	const match = BIB_FILE_FIELD_RE.exec(lineText);
	if (!match) return undefined;
	const value = delimitedBibtexValue(lineText, match[0].length - 1);
	if (!value) return undefined;
	const entries = parseFileFieldValue(value);
	return entries.length > 0 ? entries : undefined;
}

/** Extract file entries from a BibtexEntry's file field. */
export function getFileEntriesForEntry(entry: BibtexEntry): BibFileEntry[] {
	const fileValue = entry.fields.get('file');
	if (!fileValue) return [];
	return parseFileFieldValue(fileValue);
}

/**
 * Build a display name for a file entry.
 * Uses the description if provided, otherwise the filename.
 */
export function fileEntryDisplayName(file: BibFileEntry): string {
	return file.description || file.fileName;
}

/** Platform-specific label for the "reveal in file manager" action. */
export function getRevealLabel(): string {
	return process.platform === 'darwin' ? 'Show in Finder'
		: process.platform === 'win32' ? 'Show in Explorer'
		: 'Show in File Manager';
}

/** A command URI's query passing `path`, with its parentheses encoded too,
 *  as an unbalanced one would end the markdown link early */
function commandArgs(path: string): string {
	return encodeURIComponent(JSON.stringify([path])).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * Format a single file entry as markdown with command URIs.
 * `absolutePath` must already be resolved. `reveal` is false where the
 * window can't reveal a file in the OS, as one over SSH: the link is left out.
 */
export function formatFileEntryMarkdown(displayName: string, absolutePath: string, reveal = true, bibPath?: string): string {
	const args = commandArgs(absolutePath);
	const escapedName = displayName.replace(/[[\]\\*_`<>]/g, '\\$&');
	// No link to a file on another machine than the .bib's, which opening
	// or revealing would connect to, as the preview's popup gives none
	if (isForeignNetworkPath(absolutePath, bibPath)) return `**${escapedName}** \u2014 on another machine`;
	const openLink = `[Open file](command:manuscript-markdown.openBibFile?${args})`;
	if (!reveal) return `**${escapedName}** \u2014 ${openLink}`;
	const revealLink = `[${getRevealLabel()}](command:manuscript-markdown.revealBibFile?${args})`;
	return `**${escapedName}** \u2014 ${openLink} \u00B7 ${revealLink}`;
}

/**
 * Resolve a file entry's path relative to a bib file directory.
 */
export function resolveFileEntryPath(filePath: string, bibDir: string): string {
	return path.isAbsolute(filePath) ? filePath : path.resolve(bibDir, filePath);
}

