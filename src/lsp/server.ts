import { existsSync, promises as fsp, statSync, type Stats } from 'fs';
import * as path from 'path';
import { extractFootnoteDefinitions } from '../md-to-docx-parse';
import { normalizeNewlines } from '../newlines';
import { scanOrientationDirectives } from '../orientation-scan';
import { isMarkdownLanguageId } from '../markdown-language';
import { documentEmbeds, EMBED_FORMATS, HAS_EMBED, hasNonTableEmbedContent, MARKDOWN_FILE_RE, MAX_EMBED_FILE_BYTES, openWorkbooks, OUTSIDE_PROJECT, preprocessEmbeds, type EmbedResolver, type LineOrigin } from '../embed-preprocess';
import { createEmbedFileCache, unsavedSection } from '../embed-file-cache';
import { SectionFiles } from '../section-files';
import { ADD_TO_WORKSPACE, inPapers, projectFiles } from '../project-files';
import { MAX_DOCUMENT_EMBED_INPUT, TOO_MUCH_EMBED_INPUT } from '../html-table-parser';
import { MAX_BIBLIOGRAPHY_BYTES } from '../bibliography-paths';
import { readRegularFileSync } from '../regular-file';
import {
	CompletionItem,
	CompletionItemKind,
	CompletionList,
	CompletionParams,
	createConnection,
	DefinitionParams,
	Diagnostic,
	DiagnosticSeverity,
	DidChangeWatchedFilesParams,
	DocumentLink,
	DocumentLinkParams,
	DocumentSymbol,
	DocumentSymbolParams,
	FileChangeType,
	Hover,
	HoverParams,
	InitializeParams,
	Location,
	MarkupKind,
	Position,
	ProposedFeatures,
	Range,
	ReferenceParams,
	SymbolInformation,
	SymbolKind,
	TextDocumentSyncKind,
	TextDocuments,
	WorkspaceSymbolParams,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { BibtexEntry, BibtexSourceRange, bibtexEntryWith, bibtexFieldAsPlainText, type BibtexReading, rereadBibtex } from '../bibtex-parser';
import { entryNames } from '../citation-engine';
import { isCitableKey, isCrossRefKey } from '../citation-syntax';
import { crossRefCompletions, documentValues, findCrossRefDefinition, findCrossRefProblems, getCrossRefCompletionContext, scanCrossRefLabels, scanValues } from './crossref-language';
import { findValueProblems, getValueCompletionContext, listsValueFiles, valueCompletions, valueHoverMarkdown, valueUsageAt } from './value-language';
import { rdsTables } from '../rds-tables';
import { isRds, RDS_READ_NOTIFICATION, RDS_WANTED_NOTIFICATION, rdsBlocked, rdsJsonOf, rdsStamp, readingRds, type RdsAccess, type RdsFile, type RdsJson, type RdsPart, type RdsRead } from '../rds-values';
import { FROM_FILE, paperOf, readValues, resolveValue, usesVar, type ValueSet } from '../values';
import { shownIn } from '../value-resolve';
import { sectionConflict } from '../value-sections';
import { frontmatterRange } from '../frontmatter';
import { findNoteAt, findNoteReferences, scanNoteDefinitions } from './footnote-language';

// --- Implementation notes ---
// - References from markdown — intentional asymmetry: return only .bib declaration
//   from .md (VS Code built-in finds @citekey occurrences); return full set from .bib.
//   Do not "fix" this; users can enable manuscriptMarkdown.citekeyReferencesFromMarkdown
// - References dedupe: by canonical filesystem path (realpath + normalized case) plus
//   range, not raw URI
// - References request coalescing: coalesce near-identical back-to-back requests
//   differing only by includeDeclaration
// - Completion triggers: keep LSP triggerCharacters narrow (@). The VS Code
//   client explicitly triggers frontmatter suggestions only where actual items
//   exist, including after :, avoiding duplicate requests and prose popups.

import {
	canonicalizeFsPath,
	canonicalizeFsPathAsync,
	ParsedBibData,
	fileEntryDisplayName,
	findBibFieldLinkAtLine,
	findBibFileFieldAtLine,
	findBibKeyAtOffset,
	findOpenDocumentForPath,
	MAX_LOOKUP_ATTEMPTS,
	type OpenDocumentIndex,
	findCitekeyAtOffset,
	findRepeatedBibFields,
	findUncitableBibKeys,
	findUsagesForKey,
	formatFileEntryMarkdown,
	fsPathToUri,
	getAccessLinksForEntry,
	getFileEntriesForEntry,
	resolveFileEntryPath,
	getCompletionContextAtOffset,
	invalidateCanonicalCache,
	bibDataOf,
	parseBibDataFromText,
	resolveBibliographyPathAsync,
	documentCitations,
	uriToFsPath,
	escapeMarkdownLinks,
	LruCache,
} from './citekey-language';
import { maxOf } from '../arrays';
import {
	findCommentIdAtOffset,
	findRangeTextForId,
	hoverText,
} from './comment-language';
import { type Frontmatter, parseFrontmatter, maskFrontmatter } from '../frontmatter';
import { formatTableNumbers, validateTableNumberFormat } from '../table-number-format';
import { gridTableSourceAt, preprocessGridTablesWithSourceMap } from '../grid-table-preprocess';
import { BUNDLED_STYLE_LABELS, isCslAvailableAsync } from '../csl-loader';
import {
	getFrontmatterLocation,
	getFrontmatterCompletionItems,
	getFrontmatterHover,
	validateFrontmatter as validateFrontmatterFields,
} from './frontmatter-language';
import { toLspFrontmatterCompletionItem } from './frontmatter-completion-adapter';
import { findBibliographyLink } from './bibliography-link';
import { updateDocument } from './document-changes';
import { isForeignNetworkPath } from '../network-path';
import {
	findBibKeyMatches,
	MAX_WORKSPACE_SYMBOLS,
	WORKSPACE_BIB_FILES_CHANGED_NOTIFICATION,
	WORKSPACE_BIB_FILES_REQUEST,
} from './bib-workspace-symbols';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments<TextDocument>({ create: TextDocument.create, update: updateDocument });
let openDocumentVersion = 0;
const openDocuments: OpenDocumentIndex = {
	get membershipVersion() { return openDocumentVersion; },
};

let workspaceRootPaths: string[] = [];
/** The files a paper may show, as the preview and export have it */
const project = projectFiles(() => workspaceRootPaths, ADD_TO_WORKSPACE);

/** Where the file `doc` is, and the open papers it's a section of, whose
 *  project its files can be in too */
function papersOf(doc: TextDocument): string[] {
	const file = uriToFsPath(doc.uri);
	return file ? [file, ...[...papers].flatMap(([paper, { files }]) => files.has(file) ? uriToFsPath(paper.uri) ?? [] : [])] : [];
}

interface CachedBibData extends ParsedBibData {
	mtimeMs: number;
	size: number;
	/** The bytes read, which the cache weighs: more than `size` where the
	 *  file grew after its stat */
	read: number;
}

interface ResolvedSymbol {
	key: string;
	source: 'markdown' | 'bib';
	sourceUri: string;
	bibPath?: string;
}

/** The most bytes of .bib files bibCache holds the parsed data of: each
 *  is at most MAX_BIBLIOGRAPHY_BYTES, but a workspace symbol search reads
 *  every .bib in the workspace, and a workspace can hold hundreds. Parsed,
 *  a .bib takes some 40 times its size, so no more than one of the largest,
 *  as parsing one takes anyway */
const MAX_BIB_CACHE_BYTES = MAX_BIBLIOGRAPHY_BYTES;

// And at most this many, as an empty .bib weighs nothing: a workspace of
// them, each read by a symbol search, was held whole
const MAX_BIB_CACHE_ENTRIES = 256;

const bibCache = new LruCache<string, CachedBibData>(MAX_BIB_CACHE_ENTRIES, data => data.read, MAX_BIB_CACHE_BYTES);

// A bibliography or CSL notification rechecks every manuscript. Reuse
// these checks until the document or one of its sections changes.
const textDiagnostics = new WeakMap<TextDocument, {
	version: number;
	/** Whether they're to be checked again all the same (see OpenPaper) */
	again?: boolean;
	orientation: Diagnostic[];
	tableNumbers: Diagnostic[];
	crossRefs: Diagnostic[];
}>();

/** Per-source diagnostic maps so validators don't overwrite each other. */
const citekeyDiagnostics = new Map<string, Diagnostic[]>();
const frontmatterDiagnostics = new Map<string, Diagnostic[]>();
const embedDiagnostics = new Map<string, Diagnostic[]>();
// Of values' shortcodes and the files frontmatter `values:` lists
const valueDiagnostics = new Map<string, Diagnostic[]>();
// For a .bib document, its keys no citation can cite
const bibKeyDiagnostics = new Map<string, Diagnostic[]>();

const severityMap: Record<string, DiagnosticSeverity> = {
	'error': DiagnosticSeverity.Error,
	'warning': DiagnosticSeverity.Warning,
	'information': DiagnosticSeverity.Information,
};

/** Edits mutate a TextDocument in place. A close and reopen can reuse the
 *  version number. Check both before using offsets from an async lookup. */
function changedSince(doc: TextDocument, version: number): boolean {
	return doc.version !== version || documents.get(doc.uri) !== doc;
}

// Each validator publishes the combined list. Clear the file-dependent
// results on edit. publishDiagnostics checks the version for the others.
function clearMarkdownDiagnostics(uri: string): void {
	citekeyDiagnostics.delete(uri);
	frontmatterDiagnostics.delete(uri);
	embedDiagnostics.delete(uri);
	valueDiagnostics.delete(uri);
}

function publishDiagnostics(uri: string): void {
	const citekey = citekeyDiagnostics.get(uri) ?? [];
	const frontmatter = frontmatterDiagnostics.get(uri) ?? [];
	const doc = documents.get(uri);
	const cached = doc && textDiagnostics.get(doc);
	const current = cached && cached.version === doc?.version ? cached : undefined;
	const orientation = current?.orientation ?? [];
	const embed = embedDiagnostics.get(uri) ?? [];
	const tableNumbers = current?.tableNumbers ?? [];
	const bibKeys = bibKeyDiagnostics.get(uri) ?? [];
	const crossRefs = current?.crossRefs ?? [];
	const values = valueDiagnostics.get(uri) ?? [];
	connection.sendDiagnostics({ uri, diagnostics: [...citekey, ...frontmatter, ...orientation, ...embed, ...tableNumbers, ...bibKeys, ...crossRefs, ...values] });
}

interface LocatedBibData extends ParsedBibData {
	/** Keep the URI with its positions. A second lookup could select another editor. */
	openUri?: string;
}

interface OpenDocBibCache {
	version: number;
	reading: BibtexReading;
	data: LocatedBibData;
}
// The same file can have two open paths with independent unsaved edits
// and identical version numbers. Cache the editor that supplied the text.
// An earlier version's is what the next one is read from (openBibData).
const openDocBibCache = new WeakMap<TextDocument, OpenDocBibCache>();

// canonical bib path → set of markdown doc URIs
const bibReverseMap = new Map<string, Set<string>>();
// markdown doc URI → canonical bib path
const docToBibMap = new Map<string, string>();

// --- Debounced validation infrastructure ---
const validationTimers = new Map<string, ReturnType<typeof setTimeout>>();
const VALIDATION_DEBOUNCE_MS = 300;

function scheduleValidation(uri: string): void {
	const existing = validationTimers.get(uri);
	if (existing) clearTimeout(existing);
	validationTimers.set(uri, setTimeout(() => {
		validationTimers.delete(uri);
		const doc = documents.get(uri);
		if (doc && isBibUri(uri)) {
			validateBibKeys(doc);
		} else if (doc) {
			runValidationPipeline(doc).catch(e =>
				connection.console.error(`Scheduled validation error for ${uri}: ${e instanceof Error ? e.message : String(e)}`)
			);
		}
	}, VALIDATION_DEBOUNCE_MS));
}

/** Run all validation steps with a single shared frontmatter parse. */
async function runValidationPipeline(doc: TextDocument): Promise<void> {
	try {
		const version = doc.version;
		const text = doc.getText();
		const { metadata } = parseFrontmatter(text);
		await updateBibReverseMap(doc, text, metadata);
		if (changedSince(doc, version)) return;
		await validateCitekeys(doc, metadata);
		if (changedSince(doc, version)) return;
		await validateFrontmatterDiags(doc);
		if (changedSince(doc, version)) return;
		const checked = () => {
			const last = textDiagnostics.get(doc);
			return last?.version === version && !last.again;
		};
		const paper = checked() ? undefined : await readPaper(doc, text, checked);
		if (changedSince(doc, version)) return;
		// Another check may have finished meanwhile, which counts, as a
		// change to a section since would have deleted it
		if (!checked()) {
			updatePaperLabels(doc, paper);
			textDiagnostics.set(doc, {
				version,
				again: paper?.again,
				orientation: validateOrientationDirectives(doc),
				tableNumbers: validateTableNumbers(doc),
				crossRefs: validateCrossRefs(doc),
			});
			publishDiagnostics(doc.uri);
			if (paper?.again) scheduleValidation(doc.uri);
		}
		validateValues(doc);
		await validateEmbedDirectives(doc);
	} catch (error) {
		connection.console.error(
			`Validation pipeline error for ${doc.uri}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
		);
	}
}

async function updateBibReverseMap(doc: TextDocument, docText: string, metadata?: Frontmatter): Promise<void> {
	const version = doc.version;
	const docUri = doc.uri;
	try {
		const bibPath = await resolveBibliographyPathAsync(docUri, docText, workspaceRootPaths, metadata);
		const canonical = bibPath ? await canonicalizeFsPathAsync(bibPath) : undefined;
		if (changedSince(doc, version)) return;
		removeBibReverseMapEntry(docUri);
		if (canonical) {
			if (!bibReverseMap.has(canonical)) {
				bibReverseMap.set(canonical, new Set());
			}
			bibReverseMap.get(canonical)!.add(docUri);
			docToBibMap.set(docUri, canonical);
		}
	} catch (error) {
		connection.console.error(
			`Error updating bibliography reverse map for ${docUri}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
		);
	}
}

function removeBibReverseMapEntry(docUri: string): void {
  const canonical = docToBibMap.get(docUri);
  if (!canonical) {
    return;
  }
  docToBibMap.delete(docUri);
  const uris = bibReverseMap.get(canonical);
  if (!uris) {
    return;
  }
  uris.delete(docUri);
  if (uris.size === 0) {
    bibReverseMap.delete(canonical);
  }
}

function getMarkdownUrisForBib(canonicalBibPath: string): Set<string> {
  return bibReverseMap.get(canonicalBibPath) ?? new Set();
}

/** Client-provided settings (see `getLspSettings()` in extension.ts). */
interface LspSettings {
	citekeyReferencesFromMarkdown?: boolean;
	cslCacheDirs?: string[];
	/** Whether the window can reveal a file in the OS; not over SSH, say */
	revealFiles?: boolean;
	/** Whether the extension may run R to read .rds values files */
	readRds?: RdsAccess;
}
let settings: LspSettings = {};

/** Whether the client tells of folders added to the workspace */
let hasWorkspaceFolders = false;

connection.onInitialize((params: InitializeParams) => {
	workspaceRootPaths = extractWorkspaceRoots(params);
	hasWorkspaceFolders = !!params.capabilities.workspace?.workspaceFolders;
	if (params.initializationOptions) {
		settings = params.initializationOptions as LspSettings;
	}

	return {
		capabilities: {
			textDocumentSync: TextDocumentSyncKind.Incremental,
			completionProvider: {
				triggerCharacters: ['@'],
			},
			definitionProvider: true,
			codeActionProvider: { codeActionKinds: ['quickfix'] },
			documentLinkProvider: { resolveProvider: false },
			documentSymbolProvider: true,
			hoverProvider: true,
			referencesProvider: true,
			workspaceSymbolProvider: true,
			workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
		},
	};
});

connection.onInitialized(() => {
	if (!hasWorkspaceFolders) return;
	// Their files are then the project's too, or no longer
	connection.workspace.onDidChangeWorkspaceFolders(({ added, removed }) => {
		const gone = new Set(removed.map(folder => uriToFsPath(folder.uri)));
		workspaceRootPaths = [...new Set([...workspaceRootPaths.filter(root => !gone.has(root)), ...added.flatMap(folder => uriToFsPath(folder.uri) ?? [])])];
		valueSets.clear();
		for (const doc of documents.all()) textDiagnostics.delete(doc);
		validateMarkdown();
	});
});

connection.onDidChangeConfiguration((params) => {
	if (params.settings) {
		settings = params.settings as LspSettings;
		// What R read, or couldn't, may differ with where Rscript is
		rdsRead.clear();
		valueSets.clear();
		validateMarkdown();
	}
});

connection.onNotification(RDS_READ_NOTIFICATION, (read: RdsRead) => {
	rdsRead.set(read.part + ' ' + read.path, read);
	if (read.part === 'tables') validateMarkdown();
	else valuesFileChanged(read.path, false);
});

documents.onDidOpen((event) => {
	openDocumentVersion++;
	const fsPath = uriToFsPath(event.document.uri);
	if (fsPath) invalidateCanonicalCache(fsPath);
	if (isBibUri(event.document.uri)) {
		validateBibKeys(event.document);
	}
	if (isMarkdownUri(event.document.uri, event.document.languageId)) {
		runValidationPipeline(event.document).catch(e =>
			connection.console.error(`Validation error on open for ${event.document.uri}: ${e instanceof Error ? e.message : String(e)}`)
		);
	}
});

documents.onDidChangeContent((event) => {
	if (isBibUri(event.document.uri)) {
		openDocumentVersion++;
		scheduleValidation(event.document.uri);
		invalidateBibCache(event.document.uri);
		const fsPath = uriToFsPath(event.document.uri);
		if (fsPath) {
			invalidateCanonicalCache(fsPath);
			revalidateMarkdownDocsForBib(fsPath).catch(e =>
				connection.console.error(`revalidateMarkdownDocsForBib error: ${e instanceof Error ? e.message : String(e)}`)
			);
		}
	}
	if (isMarkdownUri(event.document.uri, event.document.languageId)) {
		clearMarkdownDiagnostics(event.document.uri);
		sectionChanged(event.document.uri);
		scheduleValidation(event.document.uri);
	}
});

documents.onDidClose((event) => {
	openDocumentVersion++;
	// Both its sets, by whether each looked for _variables.yml (see valuesFor)
	valueSets.delete(event.document.uri);
	valueSets.delete(event.document.uri + '#looks');
	clearTimeout(staleRecheck.get(event.document.uri));
	staleRecheck.delete(event.document.uri);
	staleWait.delete(event.document.uri);
	const fsPath = uriToFsPath(event.document.uri);
	if (fsPath) invalidateCanonicalCache(fsPath);
	if (isBibUri(event.document.uri)) {
		const pending = validationTimers.get(event.document.uri);
		if (pending) {
			clearTimeout(pending);
			validationTimers.delete(event.document.uri);
		}
		bibKeyDiagnostics.delete(event.document.uri);
		connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
		invalidateBibCache(event.document.uri);
		if (fsPath) {
			revalidateMarkdownDocsForBib(fsPath).catch(e =>
				connection.console.error(`revalidateMarkdownDocsForBib error: ${e instanceof Error ? e.message : String(e)}`)
			);
		}
	}
	if (isMarkdownUri(event.document.uri, event.document.languageId)) {
		const pending = validationTimers.get(event.document.uri);
		if (pending) {
			clearTimeout(pending);
			validationTimers.delete(event.document.uri);
		}
		removeBibReverseMapEntry(event.document.uri);
		clearMarkdownDiagnostics(event.document.uri);
		updatePaperLabels(event.document);
		sectionChanged(event.document.uri);
		connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
	}
});

connection.onDidChangeWatchedFiles((params: DidChangeWatchedFilesParams) => {
	let cslChanged = false;
	let bibChanged = false;
	for (const change of params.changes) {
		if (isMarkdownUri(change.uri) || MARKDOWN_FILE_RE.test(change.uri)) sectionChanged(change.uri);
		if (isBibUri(change.uri)) {
			bibChanged = true;
			if (change.type !== FileChangeType.Changed) {
				workspaceBibUris = undefined;
			}
			invalidateBibCache(change.uri);
			const fsPath = uriToFsPath(change.uri);
			// The debounced pass below checks every open manuscript, including
			// those whose bibliography has just appeared. Doing that search
			// here too read each unpaired manuscript once per changed file.
			if (fsPath) invalidateCanonicalCache(fsPath);
		}
		if (change.uri.toLowerCase().endsWith('.csl')) {
			cslChanged = true;
		}
		if (VALUES_FILE_URI.test(change.uri) || SCRIPT_URI.test(change.uri)) valuesFileChanged(uriToFsPath(change.uri), change.type !== FileChangeType.Changed);
		// A paper whose values a section shows (see paperOf)
		else if (MARKDOWN_FILE_RE.test(change.uri)) valuesFileChanged(uriToFsPath(change.uri), false);
	}
	if (bibChanged) openDocumentVersion++;
	// When a CSL or bib file is added/changed, revalidate all open markdown
	// documents to clear stale frontmatter diagnostics (e.g. "Bibliography
	// file not found" or CSL warnings).
	if (cslChanged || bibChanged) {
		for (const doc of documents.all()) {
			if (isMarkdownUri(doc.uri, doc.languageId)) {
				scheduleValidation(doc.uri);
			}
		}
	}
});

connection.onShutdown(() => {
	for (const timer of validationTimers.values()) clearTimeout(timer);
	validationTimers.clear();
	for (const timer of staleRecheck.values()) clearTimeout(timer);
	staleRecheck.clear();
	staleWait.clear();
});

// A parsed bibliography has its own entry map, shared across lookups
// until an edit, close or reopen. Build the prefix index only on demand.
// Locale order can put unrelated keys between two matches, so search in
// lowercase code unit order and sort only the returned items for display.
const completionIndexes = new WeakMap<ParsedBibData['entries'], { lower: string; entry: BibtexEntry }[]>();
const MAX_CITATION_COMPLETIONS = 1000;

function citationCompletions(entries: ParsedBibData['entries'], prefix: string) {
	let index = completionIndexes.get(entries);
	if (!index) {
		index = [];
		for (const entry of entries.values()) {
			if (isCitableKey(entry.key)) index.push({ lower: entry.key.toLowerCase(), entry });
		}
		index.sort((a, b) => a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0);
		completionIndexes.set(entries, index);
	}
	let lo = 0, hi = index.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (index[mid].lower < prefix) lo = mid + 1;
		else hi = mid;
	}
	const matches: BibtexEntry[] = [];
	while (lo < index.length && index[lo].lower.startsWith(prefix) && matches.length < MAX_CITATION_COMPLETIONS) {
		matches.push(index[lo++].entry);
	}
	const more = lo < index.length && index[lo].lower.startsWith(prefix);
	return { matches: matches.sort((a, b) => a.key.localeCompare(b.key)), more };
}

connection.onCompletion(async (params: CompletionParams): Promise<CompletionItem[] | CompletionList> => {
	const doc = await getTextDocument(params.textDocument.uri, 'markdown');
	if (!doc || !isMarkdownUri(doc.uri, doc.languageId)) {
		return [];
	}

	const version = doc.version;
	const text = doc.getText();
	const offset = doc.offsetAt(params.position);
	// A completion can also be requested for a file read from disk.
	const open = documents.get(doc.uri);
	const stale = () => doc.version !== version || documents.get(doc.uri) !== open;

	// Frontmatter completions (keys, values, CSL, styles sub-props)
	const fmLocation = getFrontmatterLocation(text, offset);
	if (fmLocation.inFrontmatter && fmLocation.kind !== 'outside') {
			const cachedCslStyles = await getCachedCslStyleNames();
			if (stale()) return [];
			const fmItems = getFrontmatterCompletionItems(fmLocation, process.platform, cachedCslStyles);
			if (fmItems.length > 0) {
				const isKey = fmLocation.kind === 'key' || fmLocation.kind === 'styles-key' || fmLocation.kind === 'crossref-key';
				const isCsl = fmItems.some(i => i.isIncomplete);
				const replaceStart = isKey ? fmLocation.keyStart : fmLocation.valueStart;
				const defaultReplaceEnd = isKey ? fmLocation.keyEnd : fmLocation.valueEnd;
				const items = fmItems.map(item => {
					const replaceEnd = item.replacementEnd ?? defaultReplaceEnd;
					const replaceRange = Range.create(
						doc.positionAt(replaceStart),
						doc.positionAt(replaceEnd),
					);
					return toLspFrontmatterCompletionItem(item, replaceRange);
				});
				if (isCsl) return { isIncomplete: true, items };
			return items;
		}
		if (fmLocation.frontmatterClosed) return [];
	}

	// A value's key, after `{{< var `, or a cell's, after `{{< cell `, from
	// the files frontmatter lists
	const valueContext = open ? getValueCompletionContext(text, offset) : undefined;
	if (valueContext) {
		const { items, incomplete } = valueCompletions(valuesFor(open!).set, valueContext.prefix, valueContext.shortcode, valueContext);
		// Over the rest of a key the cursor is in, as `m1.|age`
		let replaceEnd = offset;
		while (replaceEnd < text.length && /[A-Za-z0-9_.-]/.test(text.charAt(replaceEnd))) replaceEnd++;
		const range = Range.create(doc.positionAt(valueContext.replaceStart), doc.positionAt(replaceEnd));
		return {
			isIncomplete: incomplete,
			items: items.map(item => ({
				label: item.key,
				kind: CompletionItemKind.Value,
				detail: item.shown,
				documentation: item.where,
				textEdit: { range, newText: item.key },
				filterText: item.key,
			})),
		};
	}

	// The labels of the document's figures and tables, after an @ that
	// can start a cross-reference, with the citation keys where one can
	// start a citation too
	const crossRefContext = getCrossRefCompletionContext(text, offset);
	const labelItems: CompletionItem[] = crossRefContext ? crossRefCompletions(text, crossRefContext, paperLabels(doc)).map(label => ({
		label,
		kind: CompletionItemKind.Reference,
		detail: /^[Ff]/.test(label) ? 'Figure' : 'Table',
		textEdit: { range: Range.create(doc.positionAt(crossRefContext.replaceStart), params.position), newText: label },
		filterText: label,
		sortText: label,
	})) : [];

	const completionContext = getCompletionContextAtOffset(text, offset);
	if (!completionContext) {
		return labelItems;
	}

	const bibPath = await resolveBibliographyPathAsync(doc.uri, text, workspaceRootPaths);
	if (stale()) return [];
	if (!bibPath) {
		return labelItems;
	}

	const bibData = await getBibDataForPath(bibPath);
	if (stale()) return [];
	if (!bibData) {
		return labelItems;
	}

	const prefix = completionContext.prefix.toLowerCase();
	const replaceRange = Range.create(doc.positionAt(completionContext.replaceStart), params.position);
	const { matches, more } = citationCompletions(bibData.entries, prefix);
	const items: CompletionItem[] = labelItems;

	for (const entry of matches) {
		items.push({
			label: entry.key,
			kind: CompletionItemKind.Reference,
			detail: getEntryDetail(entry),
			documentation: getEntryDocumentation(entry),
			textEdit: {
				range: replaceRange,
				newText: entry.key,
			},
			filterText: entry.key,
			sortText: entry.key,
			commitCharacters: [';', ',', ']'],
		});
	}

	// Ask again as the prefix grows, including for keys beyond this list.
	return more ? { isIncomplete: true, items } : items;
});

connection.onDefinition(async (params: DefinitionParams): Promise<Location | null> => {
	// A cross-reference's figure or table, by its label, in the document
	const doc = documents.get(params.textDocument.uri);
	if (doc && isMarkdownUri(doc.uri, doc.languageId)) {
		const text = doc.getText();
		const definition = findCrossRefDefinition(text, doc.offsetAt(params.position));
		if (definition) return Location.create(doc.uri, Range.create(doc.positionAt(definition.start), doc.positionAt(definition.end)));
		// A note's definition, from a reference to it, or from its own
		// label, which VS Code takes as going to its references
		const note = findNoteAt(text, doc.offsetAt(params.position));
		const noteDefinition = note && scanNoteDefinitions(text).get(note.label);
		if (noteDefinition) return Location.create(doc.uri, Range.create(doc.positionAt(noteDefinition.start), doc.positionAt(noteDefinition.end)));
		// A value's key, in the file and on the line that gives it, but not
		// a workbook's cell or an .rds file, which has no line, and which VS
		// Code would open as text
		const value = valueUsageAt(scanValues(text), doc.offsetAt(params.position));
		const source = value && resolveValue(valuesFor(doc).set, value.key, value.options, value.shortcode).source;
		if (source && source.line >= 0 && !isRds(source.file)) return Location.create(fsPathToUri(source.file), Range.create(source.line, 0, source.line, 0));
	}
	const symbol = await resolveSymbolAtPosition(params.textDocument.uri, params.position);
	if (!symbol || !symbol.bibPath) {
		return null;
	}
	return (await getDefinitionLocationForKey(symbol.key, symbol.bibPath)) ?? null;
});

connection.onCodeAction(params => {
	const uri = params.textDocument.uri;
	const doc = documents.get(uri);
	if (!doc || !isMarkdownUri(uri, doc.languageId)) return [];
	const { set, listed, own } = valuesFor(doc);
	const text = doc.getText();
	const nearMisses = scanValues(text).filter(usage => usage.fix);
	if (!set.issues.some(issue => issue.fix) && !nearMisses.length) return [];
	return findValueProblems(text, set, nearMisses, listed, own).flatMap(problem => {
		if (!problem.fix || problem.end < doc.offsetAt(params.range.start) || problem.start > doc.offsetAt(params.range.end)) return [];
		const range = Range.create(doc.positionAt(problem.start), doc.positionAt(problem.end));
		return [{ title: problem.fixTitle ?? 'Quote the value template', kind: 'quickfix', edit: { changes: { [uri]: [{ range, newText: problem.fix }] } } }];
	});
});

// The bibliography written in a Markdown document's frontmatter, linked to
// its file (see findBibliographyLink). VS Code asks after each edit, so it
// reads only the frontmatter block at the document's start.
connection.onDocumentLinks(async (params: DocumentLinkParams): Promise<DocumentLink[]> => {
	const doc = documents.get(params.textDocument.uri);
	if (!doc || !isMarkdownUri(doc.uri, doc.languageId)) {
		return [];
	}
	const version = doc.version;
	const link = await findBibliographyLink(doc.uri, doc.getText(), workspaceRootPaths);
	if (!link || changedSince(doc, version)) {
		return [];
	}
	return [{
		range: Range.create(doc.positionAt(link.start), doc.positionAt(link.end)),
		target: fsPathToUri(link.path),
		tooltip: link.path,
	}];
});

connection.onReferences(async (params: ReferenceParams): Promise<Location[]> => {
	// A note's references, from one of them or its definition
	const doc = documents.get(params.textDocument.uri);
	if (doc && isMarkdownUri(doc.uri, doc.languageId)) {
		const text = doc.getText();
		const note = findNoteAt(text, doc.offsetAt(params.position));
		if (note) {
			const at = (found: { start: number; end: number }) => Location.create(doc.uri, Range.create(doc.positionAt(found.start), doc.positionAt(found.end)));
			const locations = findNoteReferences(text, note.label).map(at);
			const definition = scanNoteDefinitions(text).get(note.label);
			if (definition && params.context.includeDeclaration) locations.unshift(at(definition));
			return locations;
		}
	}
	const symbol = await resolveSymbolAtPosition(params.textDocument.uri, params.position);
	if (!symbol || !symbol.bibPath) {
		return [];
	}

	if (symbol.source === 'markdown' && !settings.citekeyReferencesFromMarkdown) {
		// From markdown: only return the .bib declaration location.
		//
		// VS Code's built-in "Markdown Language Features" extension already
		// discovers every other `@citekey` occurrence across open workspace
		// markdown files (it treats `@`-prefixed words as word-level symbols
		// and includes them in its own reference results).  Because VS Code
		// merges results from all providers, returning those same markdown
		// locations here would produce duplicates in the "Find All References"
		// panel.  The one thing the built-in extension *cannot* find is the
		// key's declaration inside the .bib file — so that is the only
		// location we contribute from this branch.
		//
		// Users can override this via the
		// manuscriptMarkdown.citekeyReferencesFromMarkdown setting if they
		// prefer our results (e.g. the built-in extension is disabled).
		const declaration = await getDefinitionLocationForKey(symbol.key, symbol.bibPath);
		return declaration ? [declaration] : [];
	}

	// From .bib (or markdown with the override enabled): find paired
	// markdown files and return citation usages.
	const locations = await findReferencesForKey(symbol.key, symbol.bibPath);
	if (params.context.includeDeclaration && symbol.source !== 'bib') {
		const declaration = await getDefinitionLocationForKey(symbol.key, symbol.bibPath);
		if (declaration) {
			locations.unshift(declaration);
		}
	}
	return dedupeLocations(locations);
});

connection.onHover(async (params: HoverParams): Promise<Hover | null> => {
	// 0. Try frontmatter hover
	if (isMarkdownUri(params.textDocument.uri, documents.get(params.textDocument.uri)?.languageId)) {
		const fmDoc = await getTextDocument(params.textDocument.uri, 'markdown');
		if (fmDoc) {
			const fmText = fmDoc.getText();
			const fmOffset = fmDoc.offsetAt(params.position);
			const fmLocation = getFrontmatterLocation(fmText, fmOffset);
			const fmHover = getFrontmatterHover(fmLocation);
			if (fmHover) {
				return {
					contents: {
						kind: MarkupKind.Markdown,
						value: fmHover.markdown,
					},
				};
			}
		}
	}

	// A value's shortcode: what it shows and where its key comes from
	const valueDoc = documents.get(params.textDocument.uri);
	if (valueDoc && isMarkdownUri(valueDoc.uri, valueDoc.languageId)) {
		const usage = valueUsageAt(scanValues(valueDoc.getText()), valueDoc.offsetAt(params.position));
		if (usage) {
			return {
				contents: { kind: MarkupKind.Markdown, value: valueHoverMarkdown(valuesFor(valueDoc).set, usage) },
				range: Range.create(valueDoc.positionAt(usage.start), valueDoc.positionAt(usage.end)),
			};
		}
	}

	// 1. Try a note's reference: its text
	if (isMarkdownUri(params.textDocument.uri, documents.get(params.textDocument.uri)?.languageId)) {
		const doc = documents.get(params.textDocument.uri);
		if (doc) {
			const text = doc.getText();
			const note = findNoteAt(text, doc.offsetAt(params.position));
			const definition = note?.kind === 'reference' ? scanNoteDefinitions(text).get(note.label) : undefined;
			const body = definition && hoverText(definition.body);
			if (note && body) {
				return {
					contents: { kind: MarkupKind.Markdown, value: escapeMarkdownLinks(body) },
					range: Range.create(doc.positionAt(note.start), doc.positionAt(note.end)),
				};
			}
		}
	}

	// 2. Try citekey hover
	const symbol = await resolveSymbolAtPosition(params.textDocument.uri, params.position);
	if (symbol?.bibPath) {
		const bibData = await getBibDataForPath(symbol.bibPath);
		if (bibData) {
			const entry = bibData.entries.get(symbol.key);
			if (entry) {
				return {
					contents: {
						kind: MarkupKind.Markdown,
						value: formatBibEntryHover(entry, symbol.bibPath),
					},
				};
			}
		}
	}

	// 3. Try DOI/ISBN/ISSN/file field link hover in .bib files
	if (isBibUri(params.textDocument.uri)) {
		const doc = documents.get(params.textDocument.uri);
		if (doc) {
			const line = params.position.line;
			const lineText = doc.getText(Range.create(line, 0, line + 1, 0));
			const link = findBibFieldLinkAtLine(lineText);
			if (link) {
				return {
					contents: {
						kind: MarkupKind.Markdown,
						value: link.invalid ? link.label : `[${link.label}](${link.url})`,
					},
				};
			}

			// Try file field hover
			const fileEntries = findBibFileFieldAtLine(lineText);
			if (fileEntries) {
				const bibFsPath = uriToFsPath(params.textDocument.uri);
				const bibDir = bibFsPath ? path.dirname(bibFsPath) : '';
				const lines = fileEntries.map(f => {
					const absPath = resolveFileEntryPath(f.filePath, bibDir);
					return formatFileEntryMarkdown(fileEntryDisplayName(f), absPath, settings.revealFiles !== false, bibFsPath ?? undefined);
				});
				return {
					contents: {
						kind: MarkupKind.Markdown,
						value: lines.length === 1 ? lines[0] : lines.map(l => '- ' + l).join('\n'),
					},
				};
			}
		}
	}

	// 4. Try comment hover — show associated text for non-inline comments
	if (isMarkdownUri(params.textDocument.uri, documents.get(params.textDocument.uri)?.languageId)) {
		const doc = await getTextDocument(params.textDocument.uri, 'markdown');
		if (doc) {
			const text = doc.getText();
			const offset = doc.offsetAt(params.position);
			const commentId = findCommentIdAtOffset(text, offset);
			if (commentId) {
				const rangeText = findRangeTextForId(text, commentId);
				if (rangeText) {
					const stripped = hoverText(rangeText);
					if (stripped) {
						return {
							contents: {
								kind: MarkupKind.Markdown,
								value: escapeMarkdownLinks(stripped),
							},
						};
					}
				}
			}
		}
	}

	return null;
});

connection.onDocumentSymbol(async (params: DocumentSymbolParams): Promise<DocumentSymbol[] | null> => {
	if (!isBibUri(params.textDocument.uri)) {
		return null;
	}

	const fsPath = uriToFsPath(params.textDocument.uri);
	if (!fsPath) {
		return null;
	}

	const bibData = await getBibDataForPath(fsPath);
	if (!bibData) {
		return [];
	}

	const { ranges, positions: doc } = bibData;
	const symbols: DocumentSymbol[] = [];

	for (const r of ranges) {
		const entry = bibData.entries.get(r.key);
		if (!entry) {
			continue;
		}

		symbols.push(DocumentSymbol.create(
			r.key,
			getEntryDetail(entry),
			SymbolKind.Key,
			Range.create(doc.positionAt(r.start), doc.positionAt(r.end)),
			Range.create(doc.positionAt(r.keyStart), doc.positionAt(r.keyEnd)),
		));
	}

	return symbols;
});

connection.onWorkspaceSymbol(async (params: WorkspaceSymbolParams, token): Promise<SymbolInformation[]> => {
	const symbols: SymbolInformation[] = [];
	for (const bibPath of await getWorkspaceSymbolBibPaths()) {
		if (token.isCancellationRequested || symbols.length >= MAX_WORKSPACE_SYMBOLS) {
			break;
		}
		const bibData = await getBibDataForPath(bibPath);
		if (!bibData) {
			continue;
		}
		const uri = bibData.openUri ?? fsPathToUri(bibPath);
		const doc = bibData.positions;
		for (const match of findBibKeyMatches(bibData, params.query, MAX_WORKSPACE_SYMBOLS - symbols.length)) {
			symbols.push(SymbolInformation.create(
				match.key,
				SymbolKind.Key,
				Range.create(doc.positionAt(match.keyStart), doc.positionAt(match.keyEnd)),
				uri,
				getEntryDetail(bibData.entries.get(match.key)!),
			));
		}
	}
	return symbols;
});

documents.listen(connection);
connection.listen();

async function validateFrontmatterDiags(doc: TextDocument): Promise<void> {
	try {
		const version = doc.version;
		const text = doc.getText();
		const fsPath = uriToFsPath(doc.uri);
		const sourceDir = fsPath ? path.dirname(fsPath) : undefined;

		const maxCslSuggestions = 3;
		const rawDiags = await validateFrontmatterFields(text, {
			// Not a path on another machine, which this checks on open
			fileExists: async (p) => {
				if (isForeignNetworkPath(p, fsPath)) return false;
				try { await fsp.access(p); return true; } catch { return false; }
			},
			isCslAvailable: (name, opts) => isCslAvailableAsync(name, opts),
			cslSuggestions: (prefix) => {
				const lower = prefix.toLowerCase();
				const suggestions: string[] = [];
				if (lower) {
					for (const [id, displayName] of BUNDLED_STYLE_LABELS) {
						if (id.toLowerCase().startsWith(lower) || displayName.toLowerCase().includes(lower)) {
							if (suggestions.length < maxCslSuggestions) suggestions.push(id);
						}
					}
				}
				return suggestions;
			},
			sourceDir,
			cslCacheDirs: settings.cslCacheDirs,
			resolveBibliographyPath: () => resolveBibliographyPathAsync(doc.uri, text, workspaceRootPaths),
		});

		if (changedSince(doc, version)) return;
		frontmatterDiagnostics.set(doc.uri, rawDiags.map(d => ({
			severity: severityMap[d.severity] ?? DiagnosticSeverity.Warning,
			range: Range.create(doc.positionAt(d.start), doc.positionAt(d.end)),
			message: d.message,
			source: 'manuscript-markdown',
		})));
		publishDiagnostics(doc.uri);
	} catch (e) {
		connection.console.error('Frontmatter validation error for ' + doc.uri + ': ' + (e instanceof Error ? e.stack ?? e.message : e));
	}
}

async function getCachedCslStyleNames(): Promise<string[]> {
	const dirs = settings.cslCacheDirs;
	if (!dirs || dirs.length === 0) return [];
	const names: string[] = [];
	for (const dir of dirs) {
		try {
			const entries = await fsp.readdir(dir);
			for (const entry of entries) {
				if (entry.endsWith('.csl')) {
					names.push(entry.slice(0, -4));
				}
			}
		} catch {
			// Directory may not exist yet
		}
	}
	return names;
}

function validateOrientationDirectives(doc: TextDocument): Diagnostic[] {
	const text = maskFrontmatter(doc.getText());
	const findings = scanOrientationDirectives(text);
	const diagnostics: Diagnostic[] = [];

	for (const f of findings) {
		let message: string;
		// One export drops or ignores, with a warning as export's
		let severity: DiagnosticSeverity = DiagnosticSeverity.Error;
		switch (f.kind) {
			case 'nested':
				message = 'Nested <!-- ' + f.directiveName + ' --> \u2014 <!-- ' + (f.relatedName ?? f.directiveName) + ' --> is still active.';
				break;
			case 'crossed':
				message = '<!-- /' + f.directiveName + ' --> does not match the active <!-- ' + f.relatedName + ' --> section.';
				break;
			case 'orphaned':
				message = 'Orphaned <!-- /' + f.directiveName + ' --> \u2014 no matching <!-- ' + f.directiveName + ' --> precedes it.';
				break;
			case 'unclosed':
				message = 'Unclosed <!-- ' + f.directiveName + ' --> \u2014 no matching <!-- /' + f.directiveName + ' --> before end of file.';
				break;
			case 'list-item':
				message = '<!-- ' + (f.close ? '/' : '') + f.directiveName + ' --> inside a list item dropped during conversion (not supported). Move it outside the list for round-trip fidelity.';
				severity = DiagnosticSeverity.Warning;
				break;
			case 'note':
				message = '<!-- ' + (f.close ? '/' : '') + f.directiveName + ' --> inside a note ignored, as a note has no sections (not supported). Move it outside the note for round-trip fidelity.';
				severity = DiagnosticSeverity.Warning;
				break;
		}
		diagnostics.push({
			severity,
			range: Range.create(doc.positionAt(f.start), doc.positionAt(f.end)),
			message,
			source: 'manuscript-markdown',
		});
	}

	return diagnostics;
}

function validateTableNumbers(doc: TextDocument): Diagnostic[] {
	const text = normalizeNewlines(doc.getText());
	const { metadata } = parseFrontmatter(text);
	const masked = maskFrontmatter(text);
	const documentFormat = {
		digits: metadata.tableDigits,
		decimalMark: metadata.tableDecimalMark,
		digitGrouping: metadata.tableDigitGrouping,
	};
	const documentFormatError = validateTableNumberFormat(documentFormat);
	// As on export, a grid ends an adjacent pipe table and each note
	// starts at column zero. Map warnings through both transformations.
	const { cleaned, lines, definitions, starts } = extractFootnoteDefinitions(masked);
	const written = masked.split('\n');
	const diagnostics: Diagnostic[] = [];
	const check = (part: string, original: (line: number) => number, links?: Record<string, unknown>) => {
		const grid = preprocessGridTablesWithSourceMap(part);
		const result = formatTableNumbers(grid.output, documentFormat, undefined, links);
		if (!result.warningDetails.length) return result.linkDefinitions;

		const rows = part.split('\n');
		const source = TextDocument.create(doc.uri, 'markdown', doc.version, part);
		const output = grid.sourceMap.length ? TextDocument.create(doc.uri, 'markdown', doc.version, grid.output) : source;
		const position = (offset: number, inGrid: boolean) => {
			const pos = (inGrid ? source : output).positionAt(offset);
			const row = inGrid ? pos.line : grid.lines[pos.line];
			const line = original(row);
			// Restore the note label or continuation indent on this line.
			return Position.create(line, written[line].length - rows[row].length + pos.character);
		};
		const seen = new Set<string>();
		for (const { message, start, end } of result.warningDetails) {
			if (message === documentFormatError) continue;
			const key = message + '\0' + start + '\0' + end;
			if (seen.has(key)) continue;
			seen.add(key);
			const table = gridTableSourceAt(grid.sourceMap, start, end);
			const range = Range.create(position(table?.sourceStart ?? start, !!table), position(table?.sourceEnd ?? end, !!table));
			diagnostics.push({ severity: DiagnosticSeverity.Warning, range, message, source: 'manuscript-markdown' });
		}
		return result.linkDefinitions;
	};
	const links = check(cleaned, line => lines[line]);
	for (const [label, body] of definitions) {
		if (/[|<]/.test(body)) check(body, line => starts.get(label)! + line, links);
	}
	return diagnostics;
}

/** A file's version, by which what's read of it next is kept: its size and
 *  times, of which its change time tells one written with an older one's
 *  time. Undefined, so it isn't kept, where one written after that read may
 *  have the same: a drive whose times are to the second or two gives whole
 *  seconds, and this one is as recent (as Git's racily clean files are). */
const versionOf = ({ size, mtimeMs, ctimeMs, ino }: Stats): string | undefined =>
	mtimeMs % 1000 === 0 && Date.now() - mtimeMs <= 3000 ? undefined : [size, mtimeMs, ctimeMs, ino].join(' ');

/** What the open documents keep of the file at `file`, by each one's files,
 *  where it's of the version there now */
function keptOf<T extends { version: string }>(files: Iterable<Map<string, T> | undefined>, file: string, version: string | undefined): T | undefined {
	if (version !== undefined) for (const kept of files) {
		const known = kept?.get(file);
		if (known?.version === version) return known;
	}
}

type WorkbookNames = ReturnType<typeof import('../xlsx-parser').workbookNames>;
/** The names of each workbook a document embeds, by its path, and what
 *  reading it was charged, as each pause in typing checks its embeds: let
 *  go with the document, as valueSets' files are */
const workbookNamesOf = new WeakMap<TextDocument, Map<string, { version: string; names: WorkbookNames; input: number }>>();

async function validateEmbedDirectives(doc: TextDocument): Promise<void> {
	const version = doc.version;
	const text = doc.getText();
	const diagnostics: Diagnostic[] = [];
	const docPath = uriToFsPath(doc.uri);
	if (!docPath) return;
	const docDir = path.dirname(docPath);
	const shown = inPapers({ project }, ...papersOf(doc)).project;
	// The bytes this check may read, as the preview's embeds may (see
	// MAX_DOCUMENT_EMBED_INPUT), counted as there. Each workbook is read once
	// here, but one the preview would read again counts again
	const open = openWorkbooks();
	const input = { left: MAX_DOCUMENT_EMBED_INPUT, read: new Set<string>() };
	// What the check uses of each: its sheets' names and its named ranges,
	// or why it couldn't be read, and what reading it was charged
	const workbooks = new Map<string, { names: WorkbookNames | Error; input: number }>();
	let names = workbookNamesOf.get(doc);
	if (!names) workbookNamesOf.set(doc, names = new Map());
	const rdsFiles = new Map<string, { bytes: number; table: ReturnType<typeof rdsTables> }>();

	for (const { directive, line, source, startCol } of documentEmbeds(text)) {
		const range = Range.create(line, startCol, line, startCol + source.length);
		// Validate file exists
		const absPath = path.resolve(docDir, directive.path);
		const ext = directive.path.toLowerCase().replace(/^.*\./, '.');

		if (!EMBED_FORMATS.has(ext)) {
			diagnostics.push({
				severity: DiagnosticSeverity.Error,
				range,
				message: 'Unsupported embed format: ' + ext,
				source: 'manuscript-markdown',
			});
		} else if (isForeignNetworkPath(absPath, docPath)) {
			// Not read on open, as reading it would connect to that machine
			diagnostics.push({
				severity: DiagnosticSeverity.Warning,
				range,
				message: 'Not checked: ' + directive.path + ' is on another machine',
				source: 'manuscript-markdown',
			});
		} else if (!shown.has(absPath, docPath)) {
			diagnostics.push({
				severity: DiagnosticSeverity.Error,
				range,
				message: 'Could not embed ' + directive.path + ' \u2014 ' + OUTSIDE_PROJECT + '. ' + project.hint,
				source: 'manuscript-markdown',
			});
		} else {
			try {
				const stat = await fsp.stat(absPath);
				if (changedSince(doc, version)) return;
				if (!stat.isFile()) throw new Error('not a file');
				// Not read whole at any size, as the preview reads none
				// larger (see MAX_EMBED_FILE_BYTES)
				const readable = stat.size <= MAX_EMBED_FILE_BYTES;

				// For XLSX, validate sheet and range params. One with neither
				// counts all the same
				if (readable && ext === '.xlsx') {
					try {
						const { readWorkbook, workbookNames, sheetIndex } = require('../xlsx-parser') as typeof import('../xlsx-parser');
						let book = workbooks.get(absPath);
						if (book && open.get(absPath)) {
							if (!input.left) throw new Error(TOO_MUCH_EMBED_INPUT);
						} else {
							const now = versionOf(stat);
							const kept = book ? undefined : keptOf(documents.all().map(open => workbookNamesOf.get(open)), absPath, now);
							if (kept) names.set(absPath, book = kept);
							// Unless too little is left to read it, which is then said
							if (book && book.input <= input.left) input.left -= book.input;
							else {
								const { left } = input;
								let read: WorkbookNames | Error;
								try {
									// Read no more than is left, as the file can grow after its stat
									const data = readRegularFileSync(absPath, Math.min(MAX_EMBED_FILE_BYTES, input.left));
									// Its sheets' names and the names it defines, which is all
									// it's checked by, with none of its cells read
									read = workbookNames(readWorkbook(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), input));
									if (now !== undefined) names.set(absPath, { version: now, names: read, input: left - input.left });
								} catch (e) {
									read = e instanceof Error ? e : new Error(String(e));
								}
								book = { names: read, input: left - input.left };
							}
							workbooks.set(absPath, book);
							if (!(book.names instanceof Error)) open.set(absPath, { bytes: book.input });
						}
						const found = book.names;
						if (found instanceof Error) throw found;

						if (directive.sheet) {
							const idx = sheetIndex(directive.sheet);
							if (idx !== undefined) {
								if (idx > found.sheetCount) {
									diagnostics.push({
										severity: DiagnosticSeverity.Error,
										range,
										message: 'Sheet index ' + idx + ' out of range (workbook has ' + found.sheetCount + ' sheets)',
										source: 'manuscript-markdown',
									});
								}
							} else if (!found.hasSheet(directive.sheet)) {
								diagnostics.push({
									severity: DiagnosticSeverity.Error,
									range,
									message: 'Sheet "' + directive.sheet + '" not found in workbook',
									source: 'manuscript-markdown',
								});
							}
						}

						if (directive.range && !/^[A-Z]+\d+:[A-Z]+\d+$/i.test(directive.range.replace(/\$/g, ''))) {
							if (!found.rangeRef(directive.range, directive.sheet)) {
								diagnostics.push({
									severity: DiagnosticSeverity.Error,
									range,
									message: 'Named range "' + directive.range + '" not found in workbook',
									source: 'manuscript-markdown',
								});
							}
						}
					} catch (e) {
						if ((e as NodeJS.ErrnoException).code === 'EFBIG' || (e instanceof Error && e.message === TOO_MUCH_EMBED_INPUT)) {
							diagnostics.push({
								severity: DiagnosticSeverity.Information,
								range,
								message: 'Not checked: ' + TOO_MUCH_EMBED_INPUT,
								source: 'manuscript-markdown',
							});
						} else if (e instanceof Error && (e.message.includes('Sheet') || e.message.includes('range') || e.message.includes('too large'))) {
							diagnostics.push({
								severity: DiagnosticSeverity.Error,
								range,
								message: e.message,
								source: 'manuscript-markdown',
							});
						}
					}
				}

				// Why it can't be read, as the preview shows, or that the
				// table isn't in the file
				if (ext === '.rds') {
					const json = rdsJsonOf(rdsEmbeds.resolver, absPath, 'tables', directive.sheet, input);
					let message = json && 'message' in json ? json.message : undefined;
					if (json && !('message' in json)) {
						try {
							const file = 'file' in json ? json.file : absPath;
							let read = rdsFiles.get(file);
							if (!read) {
								const data = 'data' in json ? json.data : readRegularFileSync(json.file, Math.min(MAX_EMBED_FILE_BYTES, input.left));
								rdsFiles.set(file, read = { bytes: data.byteLength, table: rdsTables(data) });
							}
							// For each table, as the preview's
							if (read.bytes > input.left) throw new Error(TOO_MUCH_EMBED_INPUT);
							input.left -= read.bytes;
							if (!open.get(file)) open.set(file, { bytes: read.bytes });
							read.table(directive);
						} catch (e) {
							// Too large for what's left, or removed since: not checked
							if (!(e as NodeJS.ErrnoException).code) message = e instanceof Error ? e.message : String(e);
						}
					}
					if (message) diagnostics.push({
						severity: json && 'pending' in json ? DiagnosticSeverity.Information : DiagnosticSeverity.Error,
						range,
						message: json && 'pending' in json ? message : 'Could not embed ' + directive.path + ' \u2014 ' + message,
						source: 'manuscript-markdown',
					});
				}

				// Whole sections keep the prose around tables.
				let content: string | undefined;
				if (readable && (ext === '.md' || ext === '.qmd') && directive.tablesOnly && stat.size <= input.left) {
					// Read no further than is left, as the file can grow after its stat
					try {
						const data = readRegularFileSync(absPath, Math.min(MAX_EMBED_FILE_BYTES, input.left));
						input.left -= data.byteLength;
						content = data.toString('utf8');
					} catch (e) {
						if ((e as NodeJS.ErrnoException).code !== 'EFBIG') throw e;
					}
				}
				if (content !== undefined && hasNonTableEmbedContent(content)) {
					diagnostics.push({
						severity: DiagnosticSeverity.Information,
						range,
						message: 'This tables-only embed omits non-table content. Remove tables-only=true to include the whole file.',
						source: 'manuscript-markdown',
					});
				}
			} catch {
				if (changedSince(doc, version)) return;
				diagnostics.push({
					severity: DiagnosticSeverity.Error,
					range,
					message: 'File not found: ' + directive.path,
					source: 'manuscript-markdown',
				});
			}
		}
	}

	if (changedSince(doc, version)) return;
	for (const file of names.keys()) if (!workbooks.has(file)) names.delete(file);
	embedDiagnostics.set(doc.uri, diagnostics);
	publishDiagnostics(doc.uri);
}

function extractWorkspaceRoots(params: InitializeParams): string[] {
	const paths = new Set<string>();
	if (params.workspaceFolders) {
		for (const folder of params.workspaceFolders) {
			const fsPath = uriToFsPath(folder.uri);
			if (fsPath) {
				paths.add(fsPath);
			}
		}
	}
	if (params.rootUri) {
		const rootPath = uriToFsPath(params.rootUri);
		if (rootPath) {
			paths.add(rootPath);
		}
	}
	if (params.rootPath) {
		paths.add(params.rootPath);
	}
	return [...paths];
}

function isMarkdownUri(uri: string, languageId?: string): boolean {
	if (isMarkdownLanguageId(languageId)) {
		return true;
	}
	return uri.toLowerCase().endsWith('.md');
}

function isBibUri(uri: string): boolean {
	return uri.toLowerCase().endsWith('.bib');
}

/** The most of a closed document read, as of a .bib (see bibliography-paths) */
const MAX_CLOSED_DOCUMENT_BYTES = MAX_BIBLIOGRAPHY_BYTES;

async function getTextDocument(uri: string, languageId: string): Promise<TextDocument | undefined> {
	const open = documents.get(uri);
	if (open) {
		return open;
	}

	const fsPath = uriToFsPath(uri);
	if (!fsPath) {
		return undefined;
	}

	try {
		// A regular file, as a .bib's same-named .md can be a FIFO, whose
		// read waits for a writer that never comes, and no larger than a .bib
		const text = readRegularFileSync(fsPath, MAX_CLOSED_DOCUMENT_BYTES).toString('utf8');
		return TextDocument.create(uri, languageId, 0, text);
	} catch {
		return undefined;
	}
}

function invalidateBibCache(uri: string): void {
	const fsPath = uriToFsPath(uri);
	if (fsPath) {
		const key = canonicalizeFsPath(fsPath);
		bibCache.delete(key);
	}
}

/** Report each key of a .bib document that no citation can cite, as one
 *  with a ;, a ] or a backtick (see findUncitableBibKeys), and each whose
 *  entry gives a field more than once (see findRepeatedBibFields) */
function validateBibKeys(doc: TextDocument): void {
	const { ranges } = openBibData(doc);
	const atKey = (range: BibtexSourceRange, message: string): Diagnostic => ({
		severity: DiagnosticSeverity.Warning,
		range: Range.create(doc.positionAt(range.keyStart), doc.positionAt(range.keyEnd)),
		message,
		source: 'manuscript-markdown',
	});
	const diagnostics: Diagnostic[] = findUncitableBibKeys(ranges).map(range => atKey(range, isCrossRefKey(range.key)
		? 'Citation key "' + range.key + '" can\'t be cited from Markdown: @' + range.key + ' is a cross-reference to a figure or a table.'
		: 'Citation key "' + range.key + '" can\'t be cited from Markdown: a citation doesn\'t read a key with a ;, a ] or a backtick whole.'));
	for (const range of findRepeatedBibFields(ranges)) {
		const names = range.repeatedFields.map(name => '"' + name + '"').join(', ');
		const fields = range.repeatedFields.length === 1 ? 'field ' + names : 'fields ' + names;
		diagnostics.push(atKey(range,
			'Entry "' + range.key + '" gives the ' + fields + ' more than once: BibTeX reads the first, but biber and this extension read the last.'));
	}
	bibKeyDiagnostics.set(doc.uri, diagnostics);
	publishDiagnostics(doc.uri);
}

// Values (see value-language.ts). A document's values are read from the
// files its frontmatter lists, or its parent's, for a section a parent
// open in the editor includes, as export reads a section's values from its
// parent's. Kept per open document whose frontmatter lists them until that
// frontmatter or one of its files changes, since a file can be large: a
// change the client's watcher reports, or one to a file it doesn't watch,
// as one outside the workspace, which its time of change shows. Each read
// is of the files as they are on disk now, through a reader of its own,
// as a shared one keeps a file's bytes for a time without checking; but
// one an open document's set was read from, and that hasn't changed since,
// gives its bytes again (see readValuesFile), by which what's made of them
// is shared too, as a paper's sections would each keep its results
// otherwise. All that's shared is held by valueSets alone, so it goes with
// the last document that uses it.
/** The documents showing a stale value, each with its next check (see
 *  valuesFor), cancelled when it closes or the server stops */
const staleRecheck = new Map<string, ReturnType<typeof setTimeout>>();
/** Each such document's next wait, from 30 s, doubled to 5 min while the
 *  warning stays, as a large file is read again each time */
const staleWait = new Map<string, number>();
const valueSets = new Map<string, { frontmatter: string; looks: boolean; set: ValueSet; changed: number[]; at: number; files: ReadFiles }>();
/** The files a set was read from, by their paths, each as it was then */
type ReadFiles = Map<string, { version: string; bytes: Uint8Array }>;

/** Reads a values file for a set, noting it in `files`: by `readFile`, or as
 *  an open document's set has it. Not Markdown, whose text may be an editor's. */
function readValuesFile(readFile: EmbedResolver['readFile'], files: ReadFiles, file: string, maxBytes = Infinity, target?: string): Uint8Array | null {
	let version: string | undefined;
	// Before it's read, so one that changes as it's read is read again
	if (!MARKDOWN_FILE_RE.test(file)) try { version = versionOf(statSync(file)); } catch { /* as readFile finds */ }
	const kept = keptOf([files, ...[...valueSets.values()].map(entry => entry.files)], file, version);
	// One larger than this read may be is refused by readFile
	if (kept && kept.bytes.byteLength <= maxBytes) {
		files.set(file, kept);
		return kept.bytes;
	}
	const bytes = readFile(file, maxBytes, target);
	// Not where readFile gives what it read before, as it does for a second
	// and a half, as the file may be another by now, whose version this is
	if (bytes && !bytesRead.has(bytes)) {
		bytesRead.add(bytes);
		if (version !== undefined) files.set(file, { version, bytes });
	}
	return bytes;
}
/** What readFile gave of any file, each time it read one */
const bytesRead = new WeakSet<Uint8Array>();

/** Each file's time of change, as asked since the server last waited: an edit
 *  to a section checks the values of every open section of its paper at once,
 *  which share their files, and each look at a slow drive stops the server */
const timesNow = new Map<string, number>();

/** When each of `files` last changed, or -1 for one that can't be read,
 *  and for one on another machine's share than the document's, which the
 *  reader doesn't read (see isForeignNetworkPath) and so isn't asked of */
function changeTimes(files: readonly string[], documentPath: string | undefined): number[] {
	return files.map(file => {
		if (isForeignNetworkPath(file, documentPath)) return -1;
		let time = timesNow.get(file);
		if (time === undefined) {
			try { time = statSync(file).mtimeMs; } catch { time = -1; }
			if (!timesNow.size) setImmediate(() => timesNow.clear());
			timesNow.set(file, time);
		}
		return time;
	});
}
const VALUES_FILE_URI = /\.(?:json|ya?ml|csv|tsv|tab|xlsx|dta|rds)$/i;
// The analysis scripts and data a values file's from= may name (see SCRIPT_GLOB)
const SCRIPT_URI = FROM_FILE;

/** Each .rds file's values or tables that the extension has read with R, or
 *  couldn't, as R never runs from here, by the part and the path */
const rdsRead = new Map<string, RdsRead>();
/** The embedded .rds files checked, kept as each edit checks them again:
 *  all that one document may read, so none is read again for its next table */
const rdsEmbeds = createEmbedFileCache({ maxBytes: MAX_DOCUMENT_EMBED_INPUT, rdsJson });

/** The JSON of an .rds file that only R can read, as EmbedResolver.rdsJson
 *  gives it, from what the extension read of the file as it is now, else
 *  asked of it */
function rdsJson(path: string, part: RdsPart = 'values'): RdsJson | undefined {
	const ask = () => void connection.sendNotification(RDS_WANTED_NOTIFICATION, { path, part } satisfies RdsFile);
	const access = settings.readRds ?? 'off';
	const stamp = rdsStamp(path);
	// The extension asks the user, where they haven't said
	if (access === 'ask' && stamp) ask();
	if (access !== 'on') return rdsBlocked(access, path, part);
	if (!stamp) return undefined;
	const read = rdsRead.get(part + ' ' + path);
	// Not one since removed from the extension's folder for room
	if (read?.stamp === stamp && (!('file' in read.json) || existsSync(read.json.file))) return read.json;
	ask();
	return readingRds(path);
}

/** A commit makes no file event, so while `uri` shows a stale warning
 *  from `set`, it's checked again, one check pending at a time, less often
 *  the longer it stays, from a read cached or not; this ends when the
 *  warning does, the document closes or the server stops */
function recheckStale(uri: string, set: ValueSet): void {
	if (!set.stale.size) {
		clearTimeout(staleRecheck.get(uri));
		staleRecheck.delete(uri);
		staleWait.delete(uri);
		return;
	}
	if (staleRecheck.has(uri)) return;
	const wait = staleWait.get(uri) ?? 30_000;
	staleWait.set(uri, Math.min(wait * 2, 300_000));
	const timer = setTimeout(() => {
		staleRecheck.delete(uri);
		if (documents.get(uri)) scheduleValidation(uri);
	}, wait);
	timer.unref?.();
	staleRecheck.set(uri, timer);
}

/** The values `doc`'s shortcodes show, whether it, or the parent it's a
 *  section of, lists files, without which no key is checked, and whether
 *  they're its own rather than that parent's */
function valuesFor(doc: TextDocument): { set: ValueSet; listed: boolean; own: boolean } {
	const text = doc.getText();
	let owner: TextDocument | undefined = listsValueFiles(text) ? doc : undefined;
	// A section's parent listing none, whose _variables.yml export reads
	let including: TextDocument | undefined;
	if (!owner) {
		const file = uriToFsPath(doc.uri);
		for (const [parent, paper] of openPapers()) {
			if (!file || !paper.files.has(file)) continue;
			if (listsValueFiles(parent.getText())) { owner = parent; break; }
			including ??= parent;
		}
	}
	// None listing files: the paper, or the document itself, for a Quarto
	// project's _variables.yml, which it lists if it finds one (see
	// quartoVariables), as a var in this section or the paper may use
	const discovering = !owner;
	owner ??= including ?? doc;
	const ownerText = owner === doc ? text : owner.getText();
	const ownerPath = uriToFsPath(owner.uri) ?? undefined;
	const range = frontmatterRange(ownerText);
	const reader = createEmbedFileCache({ rdsJson, project, openMarkdown: file => documents.get(fsPathToUri(file))?.getText() }).resolver;
	const files: ReadFiles = new Map();
	const resolver = inPapers({ ...reader, readFile: (...file: Parameters<typeof reader.readFile>) => readValuesFile(reader.readFile, files, ...file) }, ...papersOf(owner));
	// With the frontmatter of the paper it names, if any, whose unsaved
	// edits count
	const naming = ownerPath ? paperOf(ownerText, ownerPath, resolver) : undefined;
	const named = naming?.text ?? '';
	const namedRange = frontmatterRange(named);
	const frontmatter = (range ? ownerText.slice(range.start, range.end) : '') + (namedRange ? named.slice(namedRange.start, namedRange.end) : '');
	// A first var shortcode starts the look for _variables.yml
	// (its sections' too, of a paper), for a section that names its paper
	// too, whose _variables.yml it may use
	const looks = (discovering || !!naming) && (usesVar(ownerText) || owner !== doc && usesVar(text) || usesVar(papers.get(owner)?.assembled ?? ''));
	// Kept apart by whether it looks, as a paper and its section may
	// differ, so neither displaces the other's
	const cacheKey = owner.uri + (looks ? '#looks' : '');
	const cached = valueSets.get(cacheKey);
	// Not a set with a stale file, which a commit, changing no time, may
	// have made current, after as long as git's answers are kept
	if (cached && cached.frontmatter === frontmatter && cached.looks === looks && (!cached.set.stale.size || Date.now() - cached.at < 10_000)) {
		const changed = changeTimes([...cached.set.files, ...cached.set.dependencies], ownerPath);
		if (changed.every((time, k) => time === cached.changed[k])) {
			recheckStale(doc.uri, cached.set);
			return { set: cached.set, listed: !discovering || cached.set.files.length > 0, own: owner === doc };
		}
	}
	const set = readValues(ownerText, ownerPath, ownerPath ? resolver : undefined, looks || usesVar(ownerText), [...valueSets.values()].map(entry => entry.set));
	valueSets.set(cacheKey, { frontmatter, looks, set, changed: changeTimes([...set.files, ...set.dependencies], ownerPath), at: Date.now(), files });
	recheckStale(doc.uri, set);
	return { set, listed: !discovering || set.files.length > 0, own: owner === doc };
}

/** A values file changed, was made (`added`) or deleted: read it again
 *  where a document lists it, and check those documents again */
function valuesFileChanged(file: string | null | undefined, addedOrDeleted: boolean): void {
	if (!file) return;
	// Or one a document embeds
	let dropped = rdsEmbeds.invalidate(file);
	// Whatever its times say, as a drive can keep them to the second
	for (const doc of documents.all()) workbookNamesOf.get(doc)?.delete(file);
	for (const [owner, entry] of valueSets) {
		// One made or deleted may be one a document couldn't find, or can no more
		if (!addedOrDeleted && !entry.set.files.includes(file) && !entry.set.dependencies.includes(file)) continue;
		valueSets.delete(owner);
		dropped = true;
	}
	if (dropped) validateMarkdown();
}

/** Checks each open Markdown document again */
function validateMarkdown(): void {
	for (const doc of documents.all()) {
		if (isMarkdownUri(doc.uri, doc.languageId)) scheduleValidation(doc.uri);
	}
}

/** The diagnostics of the document's values (see findValueProblems) */
function validateValues(doc: TextDocument): void {
	const text = doc.getText();
	const { set, listed, own } = valuesFor(doc);
	const usages = documentValues(doc);
	const problems = findValueProblems(text, set, listed ? usages : usages.filter(usage => usage.problem), listed, own);
	const path = uriToFsPath(doc.uri);
	// Its conflict with each open paper that includes it, which export warns of
	if (path && listsValueFiles(text)) for (const [parent, paper] of openPapers()) {
		const parentPath = parent !== doc && paper.files.has(path) && uriToFsPath(parent.uri);
		// Not a section that includes it in turn, whose paper's settings are used
		if (!parentPath || [...papers].some(([other, { files }]) => other !== parent && files.has(parentPath) && valuesFor(other).listed)) continue;
		const { resolver } = createEmbedFileCache({ rdsJson, project, openMarkdown: file => documents.get(fsPathToUri(file))?.getText() });
		const conflict = sectionConflict({ path, text }, { path: parentPath, text: parent.getText() }, valuesFor(parent).set, resolver, shownIn(paper), set);
		if (conflict) problems.push({ start: conflict.offset, end: conflict.offset + 'values'.length, message: conflict.message, severity: 'warning' });
	}
	valueDiagnostics.set(doc.uri, problems.map(problem => ({
		severity: problem.severity === 'warning' ? DiagnosticSeverity.Warning : DiagnosticSeverity.Information,
		range: Range.create(doc.positionAt(problem.start), doc.positionAt(problem.end)),
		message: problem.message,
		source: 'manuscript-markdown',
	})));
	publishDiagnostics(doc.uri);
}

// A paper is in scope while its parent is open. Share the label names,
// but keep diagnostics and completion edits in each file's own offsets.
const papers = new Map<TextDocument, OpenPaper>();
interface OpenPaper {
	files: Set<string>;
	labels: Set<string>;
	assembled: string;
	origins: LineOrigin[];
	/** Whether one of its files changed as they were read, so that it can have
	 *  one as it was before with another as it is after */
	again: boolean;
}
/** The Markdown files that changed during each read of a paper under way */
const changedMeanwhile = new Set<Set<string>>();
/** What each open paper's sections are read from */
const sectionFiles = new WeakMap<TextDocument, SectionFiles>();

/** `doc`, whose text is `text`, with its sections in place, each as it is in
 *  the editor or on disk now, or undefined where it has none, or has changed,
 *  or once `checked` */
async function readPaper(doc: TextDocument, text: string, checked: () => boolean): Promise<Omit<OpenPaper, 'labels'> | undefined> {
	const file = uriToFsPath(doc.uri);
	if (!file || !HAS_EMBED.test(text)) {
		sectionFiles.delete(doc);
		return undefined;
	}
	const version = doc.version;
	let sections = sectionFiles.get(doc);
	if (!sections) sectionFiles.set(doc, sections = new SectionFiles());
	const changed = new Set<string>();
	return sections.read(disk => {
		const files = new Set<string>();
		const unsaved = (path: string) => {
			files.add(path);
			return documents.get(fsPathToUri(path))?.getText();
		};
		const origins: LineOrigin[] = [];
		const assembled = preprocessEmbeds(text, {
			project,
			resolveRelative: (from, to) => path.resolve(path.dirname(from), to),
			identity: disk.identity,
			readFile: (at, maxBytes, target) => unsavedSection(unsaved, at, maxBytes, target) ?? disk.readFile(at, maxBytes),
		}, file, { markdownOnly: true, origins });
		return { files, assembled, origins, again: [...changed].some(at => files.has(at)) };
	}, at => at === file || project.has(at, file), () => changedSince(doc, version) || checked(),
	// Not while it waits for the last, or each would be followed by another
	() => changedMeanwhile.add(changed)).finally(() => changedMeanwhile.delete(changed));
}

/** The open papers in the order they were opened, not that their checks
 *  finish in, as a section of two shows the values of the first */
const openPapers = () => papers.size < 2 ? papers : documents.all().flatMap(doc => {
	const paper = papers.get(doc);
	return paper ? [[doc, paper] as const] : [];
});

function paperLabels(doc: TextDocument): Set<string> | undefined {
	const file = uriToFsPath(doc.uri);
	let labels: Set<string> | undefined;
	for (const [parent, paper] of papers) {
		if (parent !== doc && (!file || !paper.files.has(file))) continue;
		labels = labels ? new Set([...labels, ...paper.labels]) : paper.labels;
	}
	return labels;
}

function sectionChanged(uri: string): void {
	const file = uriToFsPath(uri);
	if (!file) return;
	// On disk, or closed, whose text is then the disk's: not an open one's,
	// which is the editor's
	if (!documents.get(uri)) for (const doc of documents.all()) sectionFiles.get(doc)?.changed(file);
	for (const changed of changedMeanwhile) changed.add(file);
	for (const [parent, paper] of papers) {
		if (!paper.files.has(file)) continue;
		textDiagnostics.delete(parent);
		scheduleValidation(parent.uri);
	}
}

/** Takes `paper`, as readPaper gives it, for `doc`'s, or that it has none */
function updatePaperLabels(doc: TextDocument, paper?: Omit<OpenPaper, 'labels'>): void {
	const old = papers.get(doc);
	papers.delete(doc);
	const parent = uriToFsPath(doc.uri);
	const files = paper?.files ?? new Set<string>();
	if (paper && files.size) papers.set(doc, { ...paper, labels: new Set(scanCrossRefLabels(paper.assembled).map(d => d.label)) });
	// Those that name this paper for their values, though it doesn't include
	// them, and the sections of those, by its text as it is in the editor
	const naming = new Set<TextDocument>();
	if (parent) for (const [key, { set }] of valueSets) {
		if (!set.dependencies.includes(parent)) continue;
		const child = documents.get(key.replace(/#looks$/, ''));
		const path = child && uriToFsPath(child.uri);
		if (child && child !== doc && !(path && files.has(path))) naming.add(child);
	}
	for (const child of naming) validateValues(child);
	for (const child of naming.size ? documents.all() : []) {
		const path = uriToFsPath(child.uri);
		if (child !== doc && !naming.has(child) && path && !files.has(path) && [...naming].some(paper => papers.get(paper)?.files.has(path))) validateValues(child);
	}
	// A sibling's label can change, or the parent can stop including this
	// section. Refresh open sections without scheduling another tree read.
	if (!old && !files.size) return;
	for (const child of documents.all()) {
		const path = uriToFsPath(child.uri);
		if (!path || !(old?.files.has(path) || files.has(path))) continue;
		// Its files can be in the parent's project, or no longer
		if (child !== doc && !!old?.files.has(path) !== files.has(path)) {
			valueSets.delete(child.uri);
			valueSets.delete(child.uri + '#looks');
			scheduleValidation(child.uri);
		}
		const cached = textDiagnostics.get(child);
		if (cached?.version !== child.version) continue;
		cached.crossRefs = validateCrossRefs(child);
		// Its values too, which a parent's `values:` can give (see valuesFor)
		if (child !== doc) validateValues(child);
		publishDiagnostics(child.uri);
	}
}

/** The diagnostics of the document's cross-references (see findCrossRefProblems) */
function validateCrossRefs(doc: TextDocument): Diagnostic[] {
	return findCrossRefProblems(doc, paperLabels(doc)).map(problem => ({
		severity: DiagnosticSeverity.Warning,
		range: Range.create(doc.positionAt(problem.start), doc.positionAt(problem.end)),
		message: problem.message,
		source: 'manuscript-markdown',
	}));
}

async function validateCitekeys(doc: TextDocument, metadata?: Frontmatter): Promise<void> {
	const version = doc.version;
	const text = doc.getText();
	const bibPath = await resolveBibliographyPathAsync(doc.uri, text, workspaceRootPaths, metadata);
	if (changedSince(doc, version)) return;
	const bibData = bibPath && await getBibDataForPath(bibPath);
	if (changedSince(doc, version)) return;
	if (!bibData) {
		citekeyDiagnostics.set(doc.uri, []);
		publishDiagnostics(doc.uri);
		return;
	}

	const diagnostics: Diagnostic[] = [];
	for (const usage of documentCitations(doc)) {
		if (!bibData.entries.has(usage.key)) {
			diagnostics.push({
				severity: DiagnosticSeverity.Warning,
				range: Range.create(doc.positionAt(usage.keyStart - 1), doc.positionAt(usage.keyEnd)),
				message: `Citation key "@${usage.key}" not found in bibliography.`,
				source: 'manuscript-markdown',
			});
		}
	}

	citekeyDiagnostics.set(doc.uri, diagnostics);
	publishDiagnostics(doc.uri);
}

async function revalidateMarkdownDocsForBib(changedBibPath: string): Promise<void> {
	const changedCanonical = await canonicalizeFsPathAsync(changedBibPath);
	const trackedUris = new Set(getMarkdownUrisForBib(changedCanonical));

	for (const docUri of trackedUris) {
		const doc = documents.get(docUri);
		if (doc) {
			const { metadata } = parseFrontmatter(doc.getText());
			await validateCitekeys(doc, metadata);
		}
	}

	// Recover markdown docs that were open before their referenced .bib file existed.
	for (const doc of documents.all()) {
		if (!isMarkdownUri(doc.uri, doc.languageId)) {
			continue;
		}
		if (trackedUris.has(doc.uri) || docToBibMap.has(doc.uri)) {
			continue;
		}
		try {
			const version = doc.version;
			const docText = doc.getText();
			const { metadata } = parseFrontmatter(docText);
			const bibPath = await resolveBibliographyPathAsync(doc.uri, docText, workspaceRootPaths, metadata);
			if (!bibPath || await canonicalizeFsPathAsync(bibPath) !== changedCanonical) {
				continue;
			}
			if (changedSince(doc, version)) continue;
			await updateBibReverseMap(doc, docText, metadata);
			if (changedSince(doc, version)) continue;
			await validateCitekeys(doc, metadata);
		} catch (error) {
			connection.console.error(
				`Error revalidating markdown doc ${doc.uri} for bibliography ${changedBibPath}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
			);
		}
	}
}

/** An open .bib's data. Everything that needs it asks here, at each edit
 *  and again once its checks run, so each version is read once, and after an
 *  edit only the entries it changed (see rereadBibtex). */
function openBibData(doc: TextDocument): LocatedBibData {
	const last = openDocBibCache.get(doc);
	if (last?.version === doc.version) return last.data;
	const reading = rereadBibtex(doc.getText(), last?.reading);
	const data = { ...bibDataOf(uriToFsPath(doc.uri) ?? doc.uri, reading, doc), openUri: doc.uri };
	openDocBibCache.set(doc, { version: doc.version, reading, data });
	return data;
}

async function getBibDataForPath(bibPath: string): Promise<LocatedBibData | undefined> {
	for (let attempt = 0; attempt < MAX_LOOKUP_ATTEMPTS; attempt++) {
		const version = openDocumentVersion;
		const cacheKey = await canonicalizeFsPathAsync(bibPath);
		const openDoc = await findOpenDocumentForPath(documents, bibPath, openDocuments);
		if (version !== openDocumentVersion) continue;
		if (openDoc) return openBibData(openDoc);

		try {
			const stat = await fsp.stat(bibPath);
			// An editor opened during stat takes precedence over the disk.
			if (version !== openDocumentVersion) continue;
			// A frontmatter path can name /dev/zero or a FIFO, whose read never ends
			if (!stat.isFile() || stat.size > MAX_BIBLIOGRAPHY_BYTES) return undefined;
			const cached = bibCache.get(cacheKey);
			if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
				return cached;
			}
			// Read no further than the cap, as the file can grow after its stat
			const bytes = readRegularFileSync(bibPath, MAX_BIBLIOGRAPHY_BYTES);
			const parsed = parseBibDataFromText(bibPath, bytes.toString('utf8'));
			bibCache.set(cacheKey, { ...parsed, mtimeMs: stat.mtimeMs, size: stat.size, read: bytes.length });
			return parsed;
		} catch {
			if (version !== openDocumentVersion) continue;
			return undefined;
		}
	}
	// No stable snapshot. A stale result could point into the wrong editor.
	return undefined;
}

async function resolveSymbolAtPosition(uri: string, position: Position): Promise<ResolvedSymbol | undefined> {
	if (isMarkdownUri(uri, documents.get(uri)?.languageId)) {
		const doc = await getTextDocument(uri, 'markdown');
		if (!doc) {
			return undefined;
		}
		const text = doc.getText();
		const key = findCitekeyAtOffset(doc, doc.offsetAt(position));
		if (!key) {
			return undefined;
		}
		const bibPath = await resolveBibliographyPathAsync(doc.uri, text, workspaceRootPaths);
		return {
			key,
			source: 'markdown',
			sourceUri: uri,
			bibPath,
		};
	}

	if (isBibUri(uri)) {
		const bibPath = uriToFsPath(uri);
		if (!bibPath) {
			return undefined;
		}
		const bibData = await getBibDataForPath(bibPath);
		if (!bibData) {
			return undefined;
		}
		const bibDoc = bibData.positions;
		const key = findBibKeyAtOffset(bibData, bibDoc.offsetAt(position));
		if (!key) {
			return undefined;
		}
		return {
			key,
			source: 'bib',
			sourceUri: uri,
			bibPath,
		};
	}

	return undefined;
}

// The client's list of the workspace's .bib files, fetched on the first
// workspace symbol request and dropped when one is created or deleted, or
// when the client says the list may have changed (files.exclude, folders)
let workspaceBibUris: Promise<string[]> | undefined;

connection.onNotification(WORKSPACE_BIB_FILES_CHANGED_NOTIFICATION, () => {
	workspaceBibUris = undefined;
});

/** The .bib files workspace symbols come from: the workspace's, any open
 *  in an editor, and any an open markdown document pairs with, which can be
 *  outside the workspace. One path per file. */
async function getWorkspaceSymbolBibPaths(): Promise<string[]> {
	if (!workspaceBibUris) {
		const request = connection.sendRequest<string[]>(WORKSPACE_BIB_FILES_REQUEST);
		workspaceBibUris = request;
		request.catch(() => {
			if (workspaceBibUris === request) {
				workspaceBibUris = undefined;
			}
		});
	}
	let uris: string[] = [];
	try {
		uris = await workspaceBibUris;
	} catch (error) {
		connection.console.error(`Error listing workspace .bib files: ${error instanceof Error ? error.message : String(error)}`);
	}
	const candidates: string[] = [];
	for (const uri of [...uris, ...documents.all().map(doc => doc.uri)]) {
		const fsPath = isBibUri(uri) ? uriToFsPath(uri) : undefined;
		if (fsPath) {
			candidates.push(fsPath);
		}
	}
	// Not bibReverseMap's keys: on macOS and Windows those are lowercased.
	// Nor gated on docToBibMap, which misses a .bib outside the workspace
	// created after its document was last validated (no watcher sees it)
	for (const doc of documents.all()) {
		if (isMarkdownUri(doc.uri, doc.languageId)) {
			const bibPath = await resolveBibliographyPathAsync(doc.uri, doc.getText(), workspaceRootPaths);
			if (bibPath) {
				candidates.push(bibPath);
			}
		}
	}

	const byCanonicalPath = new Map<string, string>();
	for (const fsPath of candidates) {
		const canonical = await canonicalizeFsPathAsync(fsPath);
		if (!byCanonicalPath.has(canonical)) {
			byCanonicalPath.set(canonical, fsPath);
		}
	}
	return [...byCanonicalPath.values()];
}

async function getDefinitionLocationForKey(key: string, bibPath: string): Promise<Location | undefined> {
	const bibData = await getBibDataForPath(bibPath);
	if (!bibData) {
		return undefined;
	}
	const startOffset = bibData.keyOffsets.get(key);
	if (startOffset === undefined) {
		return undefined;
	}
	const bibUri = bibData.openUri ?? fsPathToUri(bibPath);
	const bibDoc = bibData.positions;
	const start = bibDoc.positionAt(startOffset);
	const end = bibDoc.positionAt(startOffset + key.length);
	return Location.create(bibUri, Range.create(start, end));
}

async function findReferencesForKey(key: string, targetBibPath: string): Promise<Location[]> {
	// The same-named manuscript is a candidate even when closed. Prefer the
	// editor's copy, including an unsaved edit or a differently encoded URI.
	const sameBase = targetBibPath.replace(/\.bib$/i, '.md');
	const openSame = await findOpenDocumentForPath(documents, sameBase, openDocuments);
	const same = openSame ?? await getTextDocument(fsPathToUri(sameBase), 'markdown');
	const fromDisk = !openSame && same && !documents.get(same.uri) ? same : undefined;
	const candidates = new Set<TextDocument>();
	if (same) candidates.add(same);
	const target = await canonicalizeFsPathAsync(targetBibPath);
	for (const uri of getMarkdownUrisForBib(target)) {
		const doc = documents.get(uri);
		if (doc) candidates.add(doc);
	}
	// A change of bibliography can precede the debounced reverse-map update.
	for (const uri of validationTimers.keys()) {
		const doc = documents.get(uri);
		if (doc && isMarkdownUri(uri, doc.languageId)) candidates.add(doc);
	}

	const locations: Location[] = [];
	for (const doc of candidates) {
		// An edit while pairing awaits changes the document in place, so its
		// offsets would be the old text's: read it again, a few times at most
		for (let attempt = 0; attempt < 3; attempt++) {
			const version = doc.version;
			const text = doc.getText();
			// Use the same pairing as Go to Definition. An explicit bibliography
			// that resolves wins over a same-name file even if both have this key.
			const paired = await resolveBibliographyPathAsync(doc.uri, text, workspaceRootPaths);
			const pairs = !!paired && await canonicalizeFsPathAsync(paired) === target;
			if (documents.get(doc.uri) !== (doc === fromDisk ? undefined : doc)) break;
			if (doc.version !== version) continue;
			if (pairs) {
				for (const usage of findUsagesForKey(doc === fromDisk ? text : doc, key)) {
					locations.push(Location.create(doc.uri, Range.create(doc.positionAt(usage.keyStart), doc.positionAt(usage.keyEnd))));
				}
			}
			break;
		}
	}
	return locations;
}

function dedupeLocations(locations: Location[]): Location[] {
	const seen = new Set<string>();
	const deduped: Location[] = [];
	for (const location of locations) {
		const locationPathKey = getLocationPathKey(location.uri);
		const key = [
			locationPathKey,
			location.range.start.line,
			location.range.start.character,
			location.range.end.line,
			location.range.end.character,
		].join(':');
		if (!seen.has(key)) {
			seen.add(key);
			deduped.push(location);
		}
	}
	return deduped;
}
function getLocationPathKey(uri: string): string {
	const fsPath = uriToFsPath(uri);
	if (!fsPath) {
		return uri;
	}
	return canonicalizeFsPath(fsPath);
}

// Outlines, workspace symbols and completions all show the same credit.
// An entry never changes, and one an edit leaves alone is the next
// reading's too (see rereadBibtex), with its credit.
const entryDetails = new WeakMap<BibtexEntry, string>();

function getEntryDetail(entry: BibtexEntry): string | undefined {
	const cached = entryDetails.get(entry);
	if (cached !== undefined) return cached || undefined;
	// An outline shows every entry's, so not their abstracts read too
	const credit = bibtexEntryWith(entry, ['author', 'institution', 'year']);
	const names = credit.fields.get('author') && joinAuthorNames(parseBibAuthorNames(credit));
	const displayName = names || bibtexFieldAsPlainText(credit, 'institution');
	const year = credit.fields.get('year');
	const detail = displayName && year ? displayName + ' (' + year + ')' : displayName || year;
	// None too, as an entry given many times has its last one's fields read for each
	entryDetails.set(entry, detail ?? '');
	return detail || undefined;
}

function getEntryDocumentation(entry: BibtexEntry): string | undefined {
	const title = bibtexFieldAsPlainText(entry, 'title');
	if (!title) {
		return undefined;
	}
	const parts = [`\u201C${title}\u201D`];
	const venue = bibtexFieldAsPlainText(entry, 'journal') ?? bibtexFieldAsPlainText(entry, 'booktitle');
	if (venue) {
		parts.push(venue);
	}
	return parts.join('\n\n');
}

// The same names as Word and preview. A comma inside a group is part of
// the name, and in “Family, Jr., Given” the given name follows the suffix.
function parseBibAuthorNames(entry: BibtexEntry): string[] {
	return entryNames(entry, 'author').map(name => {
		if (name.literal !== undefined) return name.literal;
		const full = [name.given, name['dropping-particle'], name.family].filter(Boolean).join(' ');
		return name.suffix ? full + ', ' + name.suffix : full;
	});
}

function joinAuthorNames(names: string[]): string {
	if (names.length <= 1) return names[0] ?? '';
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/** Markdown author string with first author bold, for hover. */
function formatBibAuthors(entry: BibtexEntry): string {
	const names = parseBibAuthorNames(entry).map(escapeMarkdownLinks);
	if (names.length === 0) return '';
	names[0] = `**${names[0]}**`;
	return joinAuthorNames(names);
}

function formatBibEntryHover(entry: BibtexEntry, bibPath?: string): string {
	const lines: string[] = [];

	const author = entry.fields.get('author');
	// Each field is .bib text in a hover that may run trusted commands
	// (see escapeMarkdownLinks)
	const institutionText = bibtexFieldAsPlainText(entry, 'institution');
	const institution = institutionText && escapeMarkdownLinks(institutionText);
	const yearText = entry.fields.get('year');
	const year = yearText && escapeMarkdownLinks(yearText);
	const formattedAuthors = author ? formatBibAuthors(entry) : undefined;
	const displayName = formattedAuthors || institution;
	if (displayName && year) {
		lines.push(`${displayName} (${year})`);
	} else if (displayName) {
		lines.push(displayName);
	} else if (year) {
		lines.push(`(${year})`);
	}

	const title = bibtexFieldAsPlainText(entry, 'title');
	if (title) {
		lines.push(`**\u201C${escapeMarkdownLinks(title)}\u201D**`);
	}

	const venue = bibtexFieldAsPlainText(entry, 'journal') ?? bibtexFieldAsPlainText(entry, 'booktitle');
	if (venue) {
		lines.push(`*${escapeMarkdownLinks(venue)}*`);
	}

	if (lines.length === 0) {
		// A code span longer than any run of backticks in the key, which
		// the key can't close to add a link (see escapeMarkdownLinks)
		const fence = '`'.repeat(maxOf((entry.key.match(/`+/g) ?? []).map(run => run.length), 0) + 1);
		lines.push(`${fence} ${entry.key} ${fence}`);
	}

	// Access links (DOI, ISBN, ISSN, URL)
	const allLinks: string[] = [];
	const accessLinks = getAccessLinksForEntry(entry);
	for (const link of accessLinks) {
		allLinks.push(`[${link.label}](${link.url})`);
	}

	// File links
	if (bibPath) {
		const bibDir = path.dirname(bibPath);
		const fileEntries = getFileEntriesForEntry(entry);
		for (const f of fileEntries) {
			const absPath = resolveFileEntryPath(f.filePath, bibDir);
			allLinks.push(formatFileEntryMarkdown(fileEntryDisplayName(f), absPath, settings.revealFiles !== false, bibPath));
		}
	}

	if (allLinks.length === 1) {
		lines.push(allLinks[0]);
	} else if (allLinks.length > 1) {
		lines.push(allLinks.map(l => '- ' + l).join('\n'));
	}

	return lines.join('\n\n');
}

export {
	updateBibReverseMap as _updateBibReverseMap,
	removeBibReverseMapEntry as _removeBibReverseMapEntry,
	getMarkdownUrisForBib as _getMarkdownUrisForBib,
	bibReverseMap as _bibReverseMap,
	scheduleValidation as _scheduleValidation,
	VALIDATION_DEBOUNCE_MS as _VALIDATION_DEBOUNCE_MS,
	validationTimers as _validationTimers,
	runValidationPipeline as _runValidationPipeline,
};
