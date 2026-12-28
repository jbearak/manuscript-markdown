import * as vscode from 'vscode';
import {
	LanguageClient,
	LanguageClientOptions,
	ServerOptions,
	TransportKind,
} from 'vscode-languageclient/node';
import { changeCommands } from './changes';
import { toggleResolved } from './resolve-comment';
import * as formatting from './formatting';
import { formattingCommands } from './formatting-commands';
import * as author from './author';
import { randomBytes } from 'crypto';
import { BUILT_IN_MERMAID, diagramPageHtml, diagramRequestFromContext, diagramRequestOf, previewDrawsAsExported, type DiagramRequest } from './diagram-view';
import { mermaidRenderer } from './mermaid/load';
import { convertMdToHtml } from './html-export';
import { documentPathWithSource, manuscriptMarkdownPlugin, type ManuscriptMarkdownIt, type PreviewMarkup } from './preview/manuscript-markdown-plugin';
import { getRevealLabel } from './lsp/citekey-language';
import { attachmentChecks } from './preview/attachment-checks';
import { previewCitationFileChanged, type BibliographyAction, type PreviewBibliographyActions } from './preview/preview-citations';
import { PREVIEW_MARKUP_VIEWS, parsePreviewMarkup, previewMarkupPickItems } from './preview-markup';
import { WordCountController } from './wordcount';
import { focusGroupCommand, isMarkdownPreviewViewType, isStaticPreviewViewType, labelNamesStaticPreviewFile, pollFor, previewKeepsRefresh, previewLabelNamesFile } from './preview-source';
import { convertDocx, CitationKeyFormat } from './converter';
import { mergeBibtex } from './bibtex-parser';
import type { KeepsPicture } from './imported-pictures';
import { convertMdToDocx, type MdToDocxOptions } from './md-to-docx';
import { staleWarningFor } from './value-staleness';
import { FROM_EXTENSIONS, MAX_VALUES_FILE_BYTES, readsDependency, SCRIPT_GLOB } from './values';
import { paperRdsFiles } from './value-sections';
import { createRdsReader, rdsAccessOf, RDS_READ_NOTIFICATION, RDS_WANTED_NOTIFICATION, rdsStamp, readingRds, type RdsAccess, type RdsConverter, type RdsFile, type RdsRead } from './rds-values';
import * as fs from 'fs';
import * as path from 'path';
import { isForeignNetworkPath } from './network-path';
import { parseFrontmatter, normalizeColorScheme, type ColorScheme } from './frontmatter';
import { MARKDOWN_FILE_RE, markdownSectionsOf, rdsEmbedsOf, type EmbedResolver } from './embed-preprocess';
import { MAX_EMBED_CELLS } from './html-table-parser';
import { createEmbedFileCache } from './embed-file-cache';
import { NamedFiles } from './named-files';
import { ADD_TO_WORKSPACE, localFolders, projectFiles } from './project-files';
import { markdownFileOutput } from './markdown-embed-import';
import { importIntoPaper, linkedBibliographyWarning, readPaperFile, writePaperFiles } from './import-into-paper';
import { committedText } from './git-times';
import { BUNDLED_STYLE_LABELS, DownloadTimeoutError, forgetStyleFiles } from './csl-loader';
import { shouldAutoTriggerLspSuggest, endsWithCitationSeparator } from './lsp/auto-suggest';
import { WORKSPACE_BIB_FILES_CHANGED_NOTIFICATION, WORKSPACE_BIB_FILES_REQUEST } from './lsp/bib-workspace-symbols';
import {
	getOutputBasePath,
	getOutputConflictMessage,
	getOutputConflictScenario,
	isSymlink,
	getSymlinkConflictMessage,
	getDocxSymlinkConflictMessage,
	checkNewNameTargets,
} from './output-conflicts';
import {
	VALID_COLOR_IDS,
	HIGHLIGHT_DECORATION_COLORS,
	CRITIC_COMMENT_DECORATION,
	editorDecorations,
	setDefaultHighlightColor,
	getDefaultHighlightColor,
} from './highlight-colors';
import { SentDecorations } from './sent-decorations';
import { setDefaultColorScheme } from './alert-colors';
import { documentCodeRegions } from './lsp/notes-as-text';
import {
	resolveBibliographyWritePathForOutput,
	resolveDocumentBibliography,
	resolveDocumentBibliographyPath,
	resolveExistingBibliographyPath,
	isPathInsideAny,
	canonicalPath,
	bibliographyTextToMerge,
	mayMergeExistingBibliography,
	MAX_BIBLIOGRAPHY_BYTES,
} from './bibliography-paths';
import { assertNotSpecialFile, readRegularFileSync } from './regular-file';
import { MAX_DOCX_BYTES } from './zip-budget';
import {
	buildEmbedPathTargetUri,
	buildOpenWorksheetCommandUri,
	findAvailableEmbedSheetRanges,
	findEmbedPathRanges,
} from './embed-link-provider';
import {
	FRONTMATTER_MENU_SETTINGS,
	citationStyleEdit,
	frontmatterSettingCommand,
	getFrontmatterSettingEdit,
} from './frontmatter-settings';
import { getPostExportAction } from './post-export-action';
import { isMarkdownLanguageId, markdownLanguageIds } from './markdown-language';
import { createZoteroLinkPlan, type ZoteroLinkPlan } from './zotero-link';
import {
	BIBTEX_ENTRY_TEMPLATES,
	bibtexEntryCommand,
	bibtexEntrySnippet,
	bibtexInsertionPrefix,
} from './bibtex-entry-templates';
import { createZoteroSyncPlan, zoteroSyncKeys } from './zotero-sync';
import {
	applyZoteroPush,
	formatZoteroPushReport,
	formatZoteroPushSummary,
	prepareZoteroPush,
	zoteroPushSucceeded,
	type ZoteroKeyProvider,
	ZOTERO_APP_NAME,
} from './zotero-push-run';
import {
	listZoteroGroups,
	listZoteroCollections,
	authorizeZoteroLocalApi,
	fetchZoteroBibtex,
	fetchZoteroCatalog,
	ZoteroLocalApiError,
	type ZoteroLibraryScope,
} from './zotero-local-api';
import {
	buildUnmatchedBibliography,
	buildZoteroLibraryPickItems,
	describeZoteroLocalApiError,
	formatStaleUnmatchedExportNote,
	formatUnmatchedExportBlockedNote,
	formatUnmatchedExportFailedNote,
	formatUnmatchedExportNote,
	formatZoteroSyncConfirmation,
	formatZoteroSyncNoChanges,
	formatZoteroSyncReport,
	formatZoteroSyncSuccess,
	isUnmatchedExportOurs,
	ZOTERO_REMOTE_WORKSPACE_MESSAGE,
} from './zotero-sync-ui';

// --- Implementation notes ---
// - Editor decorations: use light/dark sub-properties for theme-aware backgrounds
// - DOCX→MD settings parity: keep alwaysUseCommentIds and trackedChangeAttribution wired in both CLI and VS Code paths
// - CSL auto-suggest retriggering: trigger only on single-character typing/backspace,
//   not on completion acceptance
// - Citekey auto-suggest retriggering: same gate; retrigger when cursor stays in [@… context
// - Frontmatter auto-suggest: also allow Enter/auto-indent, but trigger only when
//   the cursor context has actual key or generated-value completion items
// - Citekey delimiter UX: dismiss suggest widget on ; (+ space) in grouped citation context
// - setCitationStyle EOL safety: use TextDocument.eol; don't replace trailing \r on CRLF docs
// - TextMate grammar: multi-line patterns are limited; favor correctness in code over
//   attempting perfect highlighting
// - TextMate comment grammar: {>>…<<} uses begin/end (not single-line match) for multi-line
// - TextMate comment-with-ID grammar: {#id>>…<<} uses begin/end with explicit endCaptures
// - CriticMarkup auto-closing pairs: custom autoClosingPairs in language-configuration.json
//   replace (not merge with) built-in pairs; include single-char { → }

let languageClient: LanguageClient | undefined;
let languageClientDisposables: vscode.Disposable[] = [];
let cslCacheDir: string = '';
let previewMd: ManuscriptMarkdownIt | undefined;

// VS Code's built-in preview follows focus only for standard Markdown
// among our languages. Focusing a Python Markdown editor must not change
// the fallback for a preview still showing a different file with the same text.
function followedByPreview(doc: vscode.TextDocument | undefined): doc is vscode.TextDocument {
	return doc?.languageId === 'markdown';
}

const project = projectFiles(() => localFolders(vscode.workspace.workspaceFolders), ADD_TO_WORKSPACE);

// Embed resolver for reading external files referenced by embed directives.
// Shared by preview and md-to-docx conversion.
// The files previews show are named in one set: tables, sections, values
// files and what their from= names, and the .bib and .csl files of
// citations (see named-files.ts, and fileChanged)
const namedFiles = new NamedFiles();
/** The kinds of file a preview shows, or its values are made from, as a glob lists them */
const SHOWN_KINDS = ['csv', 'tsv', 'xlsx', '[mM][dD]', '[qQ][mM][dD]', 'dta', 'json', 'yaml', 'yml', 'tab', '[rR][dD][sS]', 'bib', 'csl', ...FROM_EXTENSIONS];
/** Those a change to one of the same name elsewhere counts for. Not JSON, YAML
 *  or scripts, whose names, as results.json, many folders share. */
const NAMED_BY_NAME_RE = /\.(?:csv|tsv|xlsx|dta|q?md|bib|csl)$/i;
const CITATION_FILE_RE = /\.(?:bib|csl)$/i;

const openMarkdown = (file: string) => vscode.workspace.textDocuments.find(doc => doc.isDirty && doc.uri.fsPath === file)?.getText();
const embedFiles = createEmbedFileCache({
	named: namedFiles,
	openMarkdown,
	rdsJson: (file, part) => rdsReader.json(file, part),
	project,
});
const embedResolver: EmbedResolver = embedFiles.resolver;

// .rds files, listed for their values or embedded for a table, that only the
// user's own R reads, as those of models, where they allowed that and trust
// the workspace (see rds-values.ts)
let rdsConverter: RdsConverter | undefined;
let rdsDir = '';
/** What the user answered in this workspace: true, false or not yet */
let rdsAnswers: vscode.Memento | undefined;
const RDS_ALLOWED = 'values.rdsAllowed';
/** Whether the question was shown in this window, which isn't shown again
 *  unasked where it's closed with no answer */
let rdsAsked = false;
const rdsSetting = (): unknown => vscode.workspace.getConfiguration('manuscriptMarkdown').get<unknown>('values.readRds');
function rdsAccess(): RdsAccess {
	return rdsAccessOf(rdsSetting(), vscode.workspace.isTrusted, rdsAnswers?.get<boolean>(RDS_ALLOWED));
}
async function allowRds(allowed: boolean): Promise<void> {
	await rdsAnswers?.update(RDS_ALLOWED, allowed);
	rdsSettingsChanged();
}

/** Asks whether R may read those of this workspace's .rds files that need
 *  it, as `name`, in a dialog where an export waits for the answer */
async function askToReadRds(name: string, modal = false): Promise<void> {
	rdsAsked = true;
	const why = 'Only R can read a model, and some other objects, in an .rds file. This runs your own R on the ones this workspace\'s documents use. Opening an .rds file in R can run code it holds, so allow it only if you trust these files.';
	const question = 'Let R read ' + name + '?';
	const [yes, no] = ['Allow in This Workspace', 'Don\'t Allow'];
	const answer = modal
		? await vscode.window.showWarningMessage(question, { modal, detail: why }, yes, no)
		: await vscode.window.showWarningMessage(question + ' ' + why, yes, no);
	if (answer) await allowRds(answer === yes);
}

/** The command that asks again */
async function chooseRdsReading(): Promise<void> {
	const setting = rdsSetting();
	if (setting === 'always' || setting === 'never' || !vscode.workspace.isTrusted) {
		const trusted = vscode.workspace.isTrusted || setting === 'never';
		const open = trusted ? 'Open Settings' : 'Manage Workspace Trust';
		const message = trusted ? 'The setting manuscriptMarkdown.values.readRds is "' + String(setting) + '", for every workspace. Set it to "ask" to choose for each.'
			: 'R doesn\'t run in a workspace you don\'t trust.';
		if (await vscode.window.showInformationMessage(message, open) !== open) return;
		await (trusted ? vscode.commands.executeCommand('workbench.action.openSettings', 'manuscriptMarkdown.values.readRds') : vscode.commands.executeCommand('workbench.trust.manage'));
		return;
	}
	await askToReadRds('this workspace\'s .rds files', true);
}
// What runs R loads the first time it's to run: in the bundle it's
// out/rds.js (see esbuild.mjs)
const rdsReader = createRdsReader(rdsAccess, () => rdsConverter ??= (require('./rds-convert') as typeof import('./rds-convert')).createRdsConverter({
	dir: rdsDir,
	rscript: () => vscode.workspace.getConfiguration('manuscriptMarkdown').get<string>('values.rscriptPath', ''),
	maxBytes: MAX_VALUES_FILE_BYTES,
	maxCells: MAX_EMBED_CELLS,
	onRead: (path, part) => {
		sendRdsRead({ path, part });
		void vscode.commands.executeCommand('markdown.preview.refresh');
	},
}), file => { if (!rdsAsked) void askToReadRds(path.basename(file)); });

/** Tells the language server what R read of the file at `path`, once it
 *  has; or asks the user, where it's to */
function sendRdsRead({ path, part }: RdsFile): void {
	const stamp = rdsStamp(path);
	const json = rdsReader.json(path, part);
	if (!stamp || !json || 'pending' in json || rdsAccess() !== 'on') return;
	if (languageClient?.isRunning()) void languageClient.sendNotification(RDS_READ_NOTIFICATION, { path, part, stamp, json } satisfies RdsRead);
}

/** The setting for .rds files, or for where Rscript is, or trust changed:
 *  what failed may not now, and what R is reading may not be wanted */
function rdsSettingsChanged(): void {
	rdsConverter?.reset();
	sendLspSettings();
	void vscode.commands.executeCommand('markdown.preview.refresh');
}

/** Waits for R to read the .rds files `markdown` lists that need it, and with
 *  `embeds` those it embeds, showing that it does: false where the user cancels */
async function rdsFilesRead(markdown: string, documentPath: string, embeds = false): Promise<boolean> {
	const files: RdsFile[] = [
		...paperRdsFiles({ path: documentPath, text: markdown }, embedResolver).map(path => ({ path, part: 'values' as const })),
		...(embeds ? rdsEmbedsOf(markdown, documentPath, embedResolver) : []).map(path => ({ path, part: 'tables' as const })),
	];
	const there = files.find(file => rdsStamp(file.path));
	if (there && rdsAccess() === 'ask') await askToReadRds(path.basename(there.path), true);
	const waiting = [...new Set(files.filter(file => 'pending' in (rdsReader.json(file.path, file.part) ?? {})).map(file => file.path))];
	if (!waiting.length) return true;
	return vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: waiting.map(file => readingRds(file).message).join(' '),
		cancellable: true,
	}, (_, token) => {
		const stop = new AbortController();
		token.onCancellationRequested(() => stop.abort());
		// All of them, as one read already may be saved while R reads another
		return rdsReader.ready(files, stop.signal);
	});
}
function getConfiguredPreviewMarkup(): PreviewMarkup {
	return parsePreviewMarkup(vscode.workspace.getConfiguration('manuscriptMarkdown').get<string>('previewMarkup'));
}

/** Sets the preview's markup view where the setting is set: the workspace
 *  if it is set there, else the user's settings */
async function setPreviewMarkup(value: PreviewMarkup): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('manuscriptMarkdown');
	const target = cfg.inspect('previewMarkup')?.workspaceValue !== undefined
		? vscode.ConfigurationTarget.Workspace
		: vscode.ConfigurationTarget.Global;
	await cfg.update('previewMarkup', value, target);
}

/** Lets the user choose the preview's markup view, the current one checked */
async function choosePreviewMarkup(): Promise<void> {
	const current = getConfiguredPreviewMarkup();
	const items = previewMarkupPickItems(current);
	const picker = vscode.window.createQuickPick<typeof items[number]>();
	picker.items = items;
	picker.activeItems = items.filter(item => item.value === current);
	picker.placeholder = 'Choose how the preview shows tracked changes';
	const picked = await new Promise<typeof items[number] | undefined>(resolve => {
		picker.onDidAccept(() => resolve(picker.selectedItems[0]));
		picker.onDidHide(() => resolve(undefined));
		picker.show();
	});
	picker.dispose();
	if (picked && picked.value !== current) await setPreviewMarkup(picked.value);
}

function syncPreviewColors(scheme: ColorScheme) {
	if (previewMd) previewMd.manuscriptColors = scheme;
}

/**
 * Three-tier read for .docx files that may be symlinks pointing outside
 * VS Code's sandbox (e.g. OneDrive/SharePoint targets on macOS).
 */
async function readDocxFile(uri: vscode.Uri): Promise<Uint8Array> {
	// Resolve symlinks so we know the real target path
	let realPath: string;
	try {
		realPath = await fs.promises.realpath(uri.fsPath);
	} catch {
		realPath = uri.fsPath;
	}
	const readUri = realPath !== uri.fsPath ? vscode.Uri.file(realPath) : uri;
	// Nor a FIFO or device named .docx, whose read never ends and freezes
	// the extension host (see regular-file.ts). A virtual document has no
	// local path to look at.
	if (uri.scheme === 'file') await assertNotSpecialFile(realPath);
	// Nor one larger than any .docx export can open, read whole first
	await assertDocxSize(readUri);

	// Tier 1: VS Code virtual FS (works for normal files and workspace-accessible paths)
	try {
		return await vscode.workspace.fs.readFile(readUri);
	} catch {
		// Fall through to Tier 2
	}

	// Tier 2: Node fs.promises.readFile (bypasses VS Code's virtual FS layer)
	try {
		const buf = await fs.promises.readFile(realPath);
		// Buffer's backing ArrayBuffer may be larger than the data; create a
		// proper Uint8Array view so downstream consumers get the right slice.
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
	} catch {
		// Fall through to Tier 3
	}

	// Tier 3: Ask the user to grant access via file picker (extends macOS sandbox)
	const message = 'Cannot read "' + path.basename(uri.fsPath) + '" \u2014 the symlink target may be outside VS Code\u2019s sandbox. Grant access by selecting the file.';
	const choice = await vscode.window.showWarningMessage(message, 'Select File', 'Cancel');
	if (choice !== 'Select File') {
		throw new Error('File access denied by user');
	}
	const picks = await vscode.window.showOpenDialog({
		// defaultUri only accepts a directory — showOpenDialog cannot pre-select a
		// file. We can't use a native NSOpenPanel (e.g. via osascript) because only
		// VS Code's own dialog grants the sandbox permission token needed to read.
		defaultUri: vscode.Uri.file(path.dirname(realPath)),
		filters: { 'Word Documents': ['docx'] },
		canSelectMany: false,
		openLabel: 'Grant Access',
	});
	if (!picks || picks.length === 0) {
		throw new Error('No file selected');
	}
	await assertDocxSize(picks[0]);
	return await vscode.workspace.fs.readFile(picks[0]);
}

/** Throws for a .docx at `uri` larger than MAX_DOCX_BYTES, where its size
 *  can be had, from VS Code or, for a local file, Node, which reads it
 *  where VS Code can't */
async function assertDocxSize(uri: vscode.Uri): Promise<void> {
	let size: number;
	try {
		size = (await vscode.workspace.fs.stat(uri)).size;
	} catch {
		if (uri.scheme !== 'file') return;
		try {
			size = (await fs.promises.stat(uri.fsPath)).size;
		} catch {
			return;
		}
	}
	if (size > MAX_DOCX_BYTES) throw new Error('"' + path.basename(uri.fsPath) + '" is larger than ' + MAX_DOCX_BYTES + ' bytes, more than a .docx can hold');
}

/**
 * Three-tier write for files whose symlink targets may be outside
 * VS Code's sandbox (mirrors the read tiers in readDocxFile).
 */
async function writeFileThroughSymlink(symlinkUri: vscode.Uri, data: Uint8Array): Promise<void> {
	let realPath: string;
	try {
		realPath = await fs.promises.realpath(symlinkUri.fsPath);
	} catch {
		realPath = symlinkUri.fsPath;
	}
	// Not through to a device or FIFO, as /dev/null, which takes the bytes
	// and keeps none, so export would say it saved what it didn't
	const target = await fs.promises.stat(realPath).catch(() => undefined);
	if (target && !target.isFile()) {
		throw new Error('"' + path.basename(symlinkUri.fsPath) + '" points to something that is not a regular file: ' + realPath);
	}

	// Tier 1: VS Code virtual FS (works if target is inside the sandbox)
	const realUri = vscode.Uri.file(realPath);
	try {
		await vscode.workspace.fs.writeFile(realUri, data);
		return;
	} catch {
		// Fall through to Tier 2
	}

	// Tier 2: Node fs.promises.writeFile (bypasses VS Code's virtual FS layer)
	try {
		await fs.promises.writeFile(realPath, data);
		return;
	} catch {
		// Fall through to Tier 3
	}

	// Tier 3: Ask the user to grant access via save dialog (extends macOS sandbox)
	const message = 'Cannot write to "' + path.basename(symlinkUri.fsPath) + '" — the symlink target may be outside VS Code\u2019s sandbox. Grant access by choosing a save location.';
	const choice = await vscode.window.showWarningMessage(message, 'Select Location', 'Cancel');
	if (choice !== 'Select Location') {
		throw new Error('File write access denied by user');
	}
	const picked = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(realPath),
	});
	if (!picked) {
		throw new Error('No save location selected');
	}
	const normalizePath = process.platform === 'win32' || process.platform === 'darwin'
		? (p: string) => p.toLowerCase() : (p: string) => p;
	if (normalizePath(picked.fsPath) !== normalizePath(realPath)) {
		throw new Error('Save location must match the symlink target: ' + realPath);
	}
	await vscode.workspace.fs.writeFile(picked, data);
}

export function activate(context: vscode.ExtensionContext) {
	cslCacheDir = path.join(context.globalStorageUri.fsPath, 'csl-styles');
	rdsDir = path.join(context.globalStorageUri.fsPath, 'rds');
	rdsAnswers = context.workspaceState;
	syncLanguageClient(context);
	context.subscriptions.push(
		{ dispose: () => rdsConverter?.reset() },
		vscode.workspace.onDidGrantWorkspaceTrust(rdsSettingsChanged),
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('manuscriptMarkdown.values')) rdsSettingsChanged();
			if (e.affectsConfiguration('manuscriptMarkdown.enableCitekeyLanguageServer')) {
				syncLanguageClient(context);
			}
			if (e.affectsConfiguration('manuscriptMarkdown.citekeyReferencesFromMarkdown')) sendLspSettings();
		})
	);
	context.subscriptions.push({
		dispose: () => {
			void stopLanguageClient();
		},
	});
	const changes = changeCommands(vscode);
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.nextChange', changes.next),
		vscode.commands.registerCommand('manuscript-markdown.prevChange', changes.prev)
	);

	// Preview markup, as Word's views. The preview's title bar shows the
	// current view's button, one command for each view, and each opens the
	// picker. The toggle, from before there were more than two, switches
	// between no markup and all
	for (const view of PREVIEW_MARKUP_VIEWS) {
		context.subscriptions.push(
			vscode.commands.registerCommand('manuscript-markdown.choosePreviewMarkup.' + view.value, choosePreviewMarkup));
	}
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.choosePreviewMarkup', choosePreviewMarkup),
		vscode.commands.registerCommand('manuscript-markdown.chooseRdsReading', chooseRdsReading),
		vscode.commands.registerCommand('manuscript-markdown.togglePreviewMarkup', () =>
			setPreviewMarkup(getConfiguredPreviewMarkup() === 'none' ? 'all' : 'none')),
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('manuscriptMarkdown.previewMarkup') && previewMd) {
				previewMd.manuscriptPreviewMarkup = getConfiguredPreviewMarkup();
				void vscode.commands.executeCommand('markdown.preview.refresh');
			}
			if (e.affectsConfiguration('manuscriptMarkdown.previewDiagrams') && previewMd) {
				setPreviewDiagrams(previewMd, context.extension.id);
				void vscode.commands.executeCommand('markdown.preview.refresh');
			}
		})
		// VS Code's own Mermaid extension enabled or disabled changes the
		// preview's contributions, for which VS Code builds its parser again,
		// calling extendMarkdownIt, which reads it
	);

	// Register embed directive link provider (Cmd+Click on file paths)
	context.subscriptions.push(
		vscode.languages.registerDocumentLinkProvider(
			markdownLanguageIds.map(language => ({ scheme: 'file', language })),
			{
				provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
					const text = document.getText();
					const ranges = findEmbedPathRanges(text);
					const docDir = path.dirname(document.uri.fsPath);
					const tableViewerAvailable = vscode.extensions.getExtension('jbearak.table-viewer') !== undefined;
					const pathLinks = ranges.map((r) => {
						const range = new vscode.Range(r.line, r.startCol, r.line, r.endCol);
						const absPath = path.resolve(docDir, r.path);
						const workbookUri = vscode.Uri.file(absPath);
						const target = buildEmbedPathTargetUri(
							workbookUri.toString(),
							r.path,
							r.sheet,
							tableViewerAvailable,
						);
						const link = new vscode.DocumentLink(range, vscode.Uri.parse(target));
						link.tooltip = r.sheet && target !== workbookUri.toString()
							? absPath + ' — worksheet ' + r.sheet
							: absPath;
						return link;
					});
					const sheetLinks = findAvailableEmbedSheetRanges(text, tableViewerAvailable).map((r) => {
						const range = new vscode.Range(r.line, r.startCol, r.line, r.endCol);
						const workbookUri = vscode.Uri.file(path.resolve(docDir, r.path));
						const target = buildOpenWorksheetCommandUri(workbookUri.toString(), r.sheetName);
						const link = new vscode.DocumentLink(range, vscode.Uri.parse(target));
						link.tooltip = 'Open worksheet ' + r.sheetName;
						return link;
					});
					return [...pathLinks, ...sheetLinks];
				},
			}
		)
	);

	// Register bib file open/reveal commands (used by hover links)
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.openBibFile', async (filePath: string) => {
			if (typeof filePath !== 'string' || !filePath.trim()) {
				vscode.window.showErrorMessage('No file path provided');
				return;
			}
			if (onAnotherMachine(filePath)) {
				vscode.window.showErrorMessage('Not opened, as it is on another machine: ' + filePath);
				return;
			}
			const uri = vscode.Uri.file(filePath);
			try {
				await vscode.workspace.fs.stat(uri);
				await vscode.commands.executeCommand('vscode.open', uri);
			} catch {
				vscode.window.showErrorMessage('File not found: ' + filePath);
			}
		}),
		vscode.commands.registerCommand('manuscript-markdown.revealBibFile', async (filePath: string) => {
			if (typeof filePath !== 'string' || !filePath.trim()) {
				vscode.window.showErrorMessage('No file path provided');
				return;
			}
			if (onAnotherMachine(filePath)) {
				vscode.window.showErrorMessage('Not opened, as it is on another machine: ' + filePath);
				return;
			}
			const uri = vscode.Uri.file(filePath);
			try {
				await vscode.workspace.fs.stat(uri);
				await vscode.commands.executeCommand('revealFileInOS', uri);
			} catch {
				vscode.window.showErrorMessage('File not found: ' + filePath);
			}
		})
	);

	// Register Set Citation Style command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.setCitationStyle', async () => {
			const items = [...BUNDLED_STYLE_LABELS].map(([id, displayName]) => ({
				label: displayName,
				description: id,
			}));
			const picked = await vscode.window.showQuickPick(items, {
				placeHolder: 'Select a citation style',
				matchOnDescription: true,
			});
			if (!picked) return;

			const editor = vscode.window.activeTextEditor;
			if (!editor || !isMarkdownLanguageId(editor.document.languageId)) {
				vscode.window.showErrorMessage('No active Markdown file');
				return;
			}

			const text = editor.document.getText();
			const styleId = picked.description!;
			const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';

			const edit = citationStyleEdit(text, eol, styleId);
			await editor.edit(editBuilder => {
				const range = new vscode.Range(editor.document.positionAt(edit.start), editor.document.positionAt(edit.end));
				editBuilder.replace(range, edit.text);
			});
		})
	);

	// The .bib file's commands a preview's citation popup links to (see
	// PreviewBibliographyActions)
	context.subscriptions.push(
		vscode.window.registerUriHandler({
			handleUri: uri => uri.path === '/diagram' ? openDiagramFromUri(uri) : handleBibliographyActionUri(uri),
		})
	);

	// Open Diagram, from a diagram's right-click menu in the preview (see
	// diagram-view.ts)
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.openDiagram', (arg?: unknown) => {
			const request = diagramRequestFromContext(arg);
			if (request) openDiagram(request);
		})
	);

	// Register Sync Bibliography from Zotero command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.syncBibliographyFromZotero', (uri?: vscode.Uri) =>
			syncBibliographyFromZotero(uri)
		)
	);

	// Register Push Bibliography to Zotero command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.pushBibliographyToZotero', (uri?: vscode.Uri) =>
			pushBibliographyToZotero(context.secrets, uri)
		)
	);

	// Register "Add <entry type>" commands for the .bib toolbar menu
	for (const template of BIBTEX_ENTRY_TEMPLATES) {
		context.subscriptions.push(
			vscode.commands.registerCommand(bibtexEntryCommand(template.type), async (uri?: vscode.Uri) => {
				// From the .bib file's toolbar, its editor; from a preview's,
				// the previewed file's bibliography, opened for the entry
				let editor = vscode.window.activeTextEditor;
				const fromActiveBib = editor !== undefined && isBibtexDocument(editor.document)
					&& (uri === undefined || uri.toString() === editor.document.uri.toString());
				if (!fromActiveBib && (uri !== undefined || previewIsActive())) {
					const bibUri = await resolveCommandBibliography(uri);
					if (!bibUri) return;
					editor = await vscode.window.showTextDocument(bibUri, { preview: false });
				}
				if (!editor || !isBibtexDocument(editor.document)) {
					vscode.window.showErrorMessage('No active .bib file');
					return;
				}
				const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
				const text = editor.document.getText();
				const insertPos = editor.document.positionAt(text.length);
				const snippet = new vscode.SnippetString(
					bibtexInsertionPrefix(text, eol) + bibtexEntrySnippet(template, eol)
				);
				await editor.insertSnippet(snippet, insertPos);
			})
		);
	}

	for (const setting of FRONTMATTER_MENU_SETTINGS) {
		context.subscriptions.push(
			vscode.commands.registerCommand(frontmatterSettingCommand(setting.key), async () => {
				const editor = vscode.window.activeTextEditor;
				if (!editor || !isMarkdownLanguageId(editor.document.languageId)) {
					vscode.window.showErrorMessage('No active Markdown file');
					return;
				}

				const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
				const edit = getFrontmatterSettingEdit(editor.document.getText(), eol, setting.key);
				if (edit.text) {
					const insertPosition = editor.document.positionAt(edit.offset);
					const applied = await editor.edit(editBuilder => {
						editBuilder.insert(insertPosition, edit.text);
					});
					if (!applied) return;
				}

				const start = editor.document.positionAt(edit.selectionStart);
				const end = editor.document.positionAt(edit.selectionEnd);
				editor.selection = new vscode.Selection(start, end);
				editor.revealRange(new vscode.Range(start, end));
				await vscode.commands.executeCommand('editor.action.triggerSuggest');
			})
		);
	}

	const { applyComment, applyCodeBlockFormatting, applyFormatting, applyLineBasedFormatting, applyTableFormatting } = formattingCommands(vscode);

	// Register CriticMarkup annotation commands
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.markAddition', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '{++', '++}'))
		),
		vscode.commands.registerCommand('manuscript-markdown.markDeletion', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '{--', '--}'))
		),
		vscode.commands.registerCommand('manuscript-markdown.markSubstitution', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '{~~', '~>~~}', text.length + 5))
		),
		vscode.commands.registerCommand('manuscript-markdown.comment', () => {
			const authorName = author.getFormattedAuthorName();
			const useIds = vscode.workspace.getConfiguration('manuscriptMarkdown').get<boolean>('alwaysUseCommentIds', false);
			return applyComment(useIds ? formatting.highlightAndCommentWithId : formatting.highlightAndComment, authorName);
		}),
		vscode.commands.registerCommand('manuscript-markdown.substituteAndComment', () => {
			const authorName = author.getFormattedAuthorName();
			return applyComment(formatting.substituteAndComment, authorName);
		}),
		vscode.commands.registerCommand('manuscript-markdown.additionAndComment', () => {
			const authorName = author.getFormattedAuthorName();
			return applyComment(formatting.additionAndComment, authorName);
		}),
		vscode.commands.registerCommand('manuscript-markdown.deletionAndComment', () => {
			const authorName = author.getFormattedAuthorName();
			return applyComment(formatting.deletionAndComment, authorName);
		}),
		vscode.commands.registerCommand('manuscript-markdown.toggleCommentResolved', () => toggleResolved(vscode))
	);

	// Register Markdown formatting commands
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.formatBold', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '**', '**'))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatItalic', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '_', '_'))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatBoldItalic', () => 
			applyFormatting((text) => formatting.formatBoldItalic(text))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatStrikethrough', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '~~', '~~'))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatUnderline', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '<u>', '</u>'))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHighlight', () => 
			applyFormatting((text) => formatting.wrapSelection(text, '==', '=='))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatInlineCode', () => 
			applyFormatting(formatting.wrapInlineCode)
		),
		vscode.commands.registerCommand('manuscript-markdown.formatCodeBlock', () => 
			applyCodeBlockFormatting()
		),
		vscode.commands.registerCommand('manuscript-markdown.formatLink', () => 
			applyFormatting((text) => formatting.formatLink(text))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatBulletedList', () => 
			applyLineBasedFormatting((text) => formatting.wrapLines(text, '- '))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatNumberedList', () => 
			applyLineBasedFormatting((text) => formatting.wrapLinesNumbered(text))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatTaskList', () => 
			applyLineBasedFormatting((text) => formatting.formatTaskList(text))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatQuoteBlock', () => 
			applyLineBasedFormatting((text) => formatting.wrapLines(text, '> ', true))
		)
	);

	// Register table formatting commands
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.reflowTable', () =>
			applyTableFormatting((text, separatorIndex) => formatting.reflowTable(text, separatorIndex))
		),
		vscode.commands.registerCommand('manuscript-markdown.compactTable', () =>
			applyTableFormatting((text, separatorIndex) => formatting.compactTable(text, separatorIndex))
		)
	);

	// Register heading commands (use line-based formatting)
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.formatHeading1', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 1))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHeading2', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 2))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHeading3', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 3))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHeading4', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 4))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHeading5', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 5))
		),
		vscode.commands.registerCommand('manuscript-markdown.formatHeading6', () => 
			applyLineBasedFormatting((text) => formatting.formatHeading(text, 6))
		)
	);

	// Register Open in Word command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.openInWord', async (uri?: vscode.Uri) => {
			try {
				if (!uri) {
					const files = await vscode.window.showOpenDialog({
						filters: { 'Word Documents': ['docx'] },
						canSelectMany: false,
					});
					if (!files || files.length === 0) { return; }
					uri = files[0];
				}
				const opened = await vscode.env.openExternal(uri);
				if (!opened) {
					vscode.window.showErrorMessage('Failed to open file in external application.');
				}
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage(`Failed to open file: ${message}`);
			}
		})
	);

	// Register DOCX converter command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.convertDocx', async (uri?: vscode.Uri) => {
			try {
				if (!uri) {
					const files = await vscode.window.showOpenDialog({
						filters: { 'Word Documents': ['docx'] },
						canSelectMany: false,
					});
					if (!files || files.length === 0) { return; }
					uri = files[0];
				}
				const data = await readDocxFile(uri);
				const config = vscode.workspace.getConfiguration('manuscriptMarkdown');
				const format = config.get<CitationKeyFormat>('citationKeyFormat', 'authorYearTitle');
				const tableIndentSpaces = config.get<number>('tableIndent', 2);
				const alwaysUseCommentIds = config.get<boolean>('alwaysUseCommentIds', false);
				const trackedChangeAttribution = config.get<boolean>('trackedChangeAttribution', false);
				const pipeTableMaxLineWidth = config.get<number>('pipeTableMaxLineWidth', 120);
				const gridTableMaxLineWidth = config.get<number>('gridTableMaxLineWidth', 120);
				const basePath = uri.fsPath.replace(/\.docx$/i, '');
				const existingMdUri = vscode.Uri.file(basePath + '.md');
				let preferredBibliographyPath: string | undefined;
				let existingBibtex: string | undefined;
				// Where existingBibtex was read, for the check before writing
				let existingBibPath: string | undefined;
				// A regular file, as the .md beside a .docx can be a FIFO or
				// /dev/zero, whose read never ends
				if (await regularFileExists(existingMdUri.fsPath)) {
					const existingMarkdown = readDocumentFile(existingMdUri.fsPath, Infinity);
					const { metadata } = parseFrontmatter(existingMarkdown);
					if (metadata.bibliography) {
						const resolved = await readBibliographyFromFrontmatterPath(metadata.bibliography, path.dirname(existingMdUri.fsPath));
						if (resolved !== undefined) {
							preferredBibliographyPath = metadata.bibliography;
							existingBibtex = resolved.text;
							existingBibPath = resolved.path;
						}
					}
				}
				if (!existingBibtex) {
					// Read existing .bib before conversion so Layer 3 can preserve
					// uncited entries and original ordering. This happens before the
					// conflict dialog, but the cost is a single file read and the
					// .bib content is needed to produce the best conversion result.
					const existingBibUri = vscode.Uri.file(basePath + '.bib');
					if (await regularFileExists(existingBibUri.fsPath)) {
						existingBibtex = readBibliographyToMerge(existingBibUri.fsPath);
						existingBibPath = existingBibUri.fsPath;
					}
				}
				let mdUri = existingMdUri;
				let sections = markdownFileOutput(mdUri.fsPath);
				const convert = (bibtex: string | undefined, docx: Uint8Array = data, paper?: { credits: boolean; keepsPicture: KeepsPicture }) => convertDocx(docx, format, {
					markdownFileAvailable: sections.available,
					keepSectionNames: !!paper,
					pictures: keeps => sections.pictures(project, keeps),
					keepsPicture: paper?.keepsPicture,
					tableIndent: ' '.repeat(tableIndentSpaces),
					alwaysUseCommentIds,
					trackedChangeAttribution: trackedChangeAttribution || paper?.credits,
					existingBibtex: bibtex,
					preferredBibliographyPath,
					pipeTableMaxLineWidthDefault: pipeTableMaxLineWidth,
					gridTableMaxLineWidthDefault: gridTableMaxLineWidth,
				});
				let result = await convert(existingBibtex);
				// The paper it was exported from, with the edits made in Word
				let failure: string | undefined;
				let into = result.sources && await importIntoPaper(data, {
					path: existingMdUri.fsPath,
					read: file => hasUnsavedEdits(file) ? undefined : readPaperFile(file),
					committed: id => committedText(path.dirname(existingMdUri.fsPath), id),
					toWord: (paper, texts, bibtex, pictures) => paperToWord(existingMdUri.fsPath, paper, texts, { bibtex, pictures }),
					fromWord: (docx, credits, keepsPicture) => convert(existingBibtex, docx, { credits, keepsPicture }),
					sections: async paper => markdownSectionsOf(paper, existingMdUri.fsPath, embedResolver).sections,
					bibtex: existingBibtex,
					available: sections.available,
				}).catch(error => {
					failure = error instanceof Error ? error.message : String(error);
					return undefined;
				});
				const { metadata: resultMetadata } = parseFrontmatter(result.markdown);
				let bibUri = resultMetadata.bibliography
					? await resolveBibliographyWriteUriForOutput(resultMetadata.bibliography, path.dirname(mdUri.fsPath))
					: vscode.Uri.file(basePath + '.bib');
				// A paper's own is the one it cites from
				const paperBibUri = into && existingBibPath !== undefined ? vscode.Uri.file(existingBibPath) : bibUri;
				if (into) bibUri = paperBibUri;
				if (into?.works !== undefined && await isSymlink(bibUri.fsPath)) {
					into.warnings.push(linkedBibliographyWarning(path.basename(bibUri.fsPath), path.basename(uri.fsPath), into.works));
					into.works = undefined;
				}
				if (into && !into.changed.size && !into.created.size && into.works === undefined && !into.result.images?.size) {
					const doc = await vscode.workspace.openTextDocument(existingMdUri);
					await vscode.window.showTextDocument(doc);
					const warnings = [...into.warnings, ...into.result.warnings];
					if (warnings.length) vscode.window.showWarningMessage(warnings.join(' '));
					if (!into.warnings.length) vscode.window.showInformationMessage('Import found nothing in "' + path.basename(uri.fsPath) + '" to change in the paper.');
					return;
				}
				if (into?.works !== undefined && hasUnsavedEdits(bibUri.fsPath)) {
					vscode.window.showErrorMessage('"' + path.basename(bibUri.fsPath) + '" has unsaved edits, and "' + path.basename(uri.fsPath) + '" cites works it lacks. Save it and import again.');
					return;
				}
				let hasBibtex = into ? into.works !== undefined : Boolean(result.bibtex);
				if (hasBibtex && !await confirmBibliographyTarget(bibUri, mdUri)) { return; }
				const mdExists = await fileExists(mdUri);
				const bibExists = hasBibtex ? await fileExists(bibUri) : false;
				const mdIsSymlink = await isSymlink(mdUri.fsPath);
				const bibIsSymlink = hasBibtex ? await isSymlink(bibUri.fsPath) : false;
				const mdConflict = mdExists || mdIsSymlink;
				const bibConflict = bibExists || bibIsSymlink;
				const conflictScenario = getOutputConflictScenario(mdConflict, bibConflict);

				let unlinkBeforeWrite = false;
				let writeThrough = false;
				if (conflictScenario) {
					const hasSymlink = mdIsSymlink || bibIsSymlink;

					let choice: string | undefined;
					if (failure !== undefined) {
						// Nor may the paper be replaced, with the author's edits since
						choice = await vscode.window.showWarningMessage(
							failure + '\n\nYou can still import "' + path.basename(uri.fsPath) + '" as a new paper, by another name.',
							{ modal: true },
							'New Name'
						);
					} else if (hasSymlink) {
						const symlinkFiles: ('md' | 'bib')[] = [];
						if (mdIsSymlink) symlinkFiles.push('md');
						if (bibIsSymlink) symlinkFiles.push('bib');
						choice = await vscode.window.showWarningMessage(
							getSymlinkConflictMessage(basePath, conflictScenario, symlinkFiles, bibUri.fsPath),
							{ modal: true },
							'Replace Target',
							'Replace Symlink',
							'New Name'
						);
					} else if (into) {
						const files = [...into.changed.keys(), ...into.created.keys(), ...(into.result.images?.keys() ?? []), ...(hasBibtex ? [path.basename(bibUri.fsPath)] : [])];
						choice = await vscode.window.showWarningMessage(
							'Put the edits from "' + path.basename(uri.fsPath) + '" in the paper it was exported from? This writes ' + (files.length > 6 ? files.length + ' files' : files.join(', ')) + '.',
							{ modal: true },
							'Update Paper',
							'New Name'
						);
					} else {
						choice = await vscode.window.showWarningMessage(
							getOutputConflictMessage(basePath, conflictScenario, bibUri.fsPath),
							{ modal: true },
							'Replace',
							'New Name'
						);
					}

					if (!choice) {
						return;
					}

					if (choice === 'New Name') {
						into = undefined;
						hasBibtex = Boolean(result.bibtex);
						const selectedUri = await vscode.window.showSaveDialog({
							defaultUri: failure === undefined ? mdUri : vscode.Uri.file(basePath + '.imported.md'),
							filters: { 'Markdown': ['md'] },
							saveLabel: 'Choose output file name'
						});
						if (!selectedUri) {
							return;
						}

						const selectedBasePath = getOutputBasePath(selectedUri.fsPath);
						mdUri = vscode.Uri.file(selectedBasePath + '.md');
						if (failure !== undefined && await canonicalPath(mdUri.fsPath) === await canonicalPath(existingMdUri.fsPath)) {
							vscode.window.showErrorMessage('Nothing was imported, as "' + path.basename(mdUri.fsPath) + '" is the paper itself. Import again and choose another name.');
							return;
						}
						bibUri = resultMetadata.bibliography
							? await resolveBibliographyWriteUriForOutput(resultMetadata.bibliography, path.dirname(mdUri.fsPath))
							: vscode.Uri.file(selectedBasePath + '.bib');
						if (hasBibtex && !await confirmBibliographyTarget(bibUri, mdUri)) { return; }
						const checked = await checkNewNameTargets(mdUri.fsPath, hasBibtex ? bibUri.fsPath : undefined, async (message) =>
							await vscode.window.showWarningMessage(message, { modal: true }, 'Replace') === 'Replace');
						if (checked === 'cancel') { return; }
						if (checked !== 'write') {
							vscode.window.showErrorMessage(checked.error);
							return;
						}
					} else if (choice === 'Replace Symlink') {
						unlinkBeforeWrite = true;
					} else if (choice === 'Replace Target') {
						writeThrough = true;
					}
				}

				// Nor over a FIFO or a device, whose write waits for a reader, or
				// writes to the device: something there, or a link's target,
				// that isn't a regular file, but a link Replace Symlink replaces.
				// Checked before any link is replaced
				const targets: [vscode.Uri, boolean][] = [[mdUri, mdIsSymlink], ...(hasBibtex ? [[bibUri, bibIsSymlink] as [vscode.Uri, boolean]] : [])];
				for (const [target, isLink] of targets) {
					if (unlinkBeforeWrite && isLink) continue;
					if (await fileExists(target) && !await regularFileExists(target.fsPath)) {
						vscode.window.showErrorMessage('Cannot write ' + target.fsPath + ': it is not a regular file. Convert again and choose New Name.');
						return;
					}
				}

				// A different parent can free a path that forced an inline
				// import, and files may have appeared while the dialog was open.
				sections = markdownFileOutput(mdUri.fsPath);
				if (writeThrough && (result.markdownFiles || result.images)) {
					for (const [target, isLink] of targets) {
						if (isLink) await sections.reserveLinkTarget(target.fsPath);
					}
				}
				// Merged into the file that's written, where the .docx names
				// another than the one read
				const mergesAnother = !into && Boolean(result.bibtex) && await regularFileExists(bibUri.fsPath)
					&& (existingBibPath === undefined || await canonicalPath(existingBibPath) !== await canonicalPath(bibUri.fsPath));
				if (mergesAnother) {
					existingBibPath = bibUri.fsPath;
					existingBibtex = readBibliographyToMerge(existingBibPath);
				}
				// Converted again without the bibliography read, where it came from
				// outside the folder and the workspace and isn't the file written
				if (!into && existingBibPath !== undefined && result.bibtex && !await mayMergeExistingBibliography(
					existingBibPath,
					bibUri.fsPath,
					unlinkBeforeWrite && bibIsSymlink,
					[path.dirname(uri.fsPath), ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)],
				)) {
					result = await convert(undefined);
				} else if (mergesAnother || !into && (mdUri.fsPath !== existingMdUri.fsPath || (conflictScenario && (result.markdownFiles || result.images)))) {
					result = await convert(existingBibtex);
				}

				const { changed } = into ?? {};
				const paperFolder = path.dirname(mdUri.fsPath);
				// Typed since they were read
				const unsaved = into && [...into.changed.keys()].map(file => path.resolve(paperFolder, file)).concat(hasBibtex ? bibUri.fsPath : []).find(hasUnsavedEdits);
				if (unsaved) {
					vscode.window.showErrorMessage('"' + path.basename(unsaved) + '" has unsaved edits, so nothing was imported. Save it and import again.');
					return;
				}
				await sections.write(into ? into.created : result.markdownFiles, (into?.result ?? result).images, async () => {
					if (changed) {
						writePaperFiles(paperFolder, changed);
						return;
					}
					if (unlinkBeforeWrite) {
						// Replace only the links the dialog named. A second
						// conversion may have left no bibliography to write.
						if (mdIsSymlink) { await fs.promises.unlink(mdUri.fsPath); }
						if (bibIsSymlink && result.bibtex) { await fs.promises.unlink(bibUri.fsPath); }
					}

					const mdData = new TextEncoder().encode(result.markdown);
					if (writeThrough) {
						await writeFileThroughSymlink(mdUri, mdData);
					} else {
						await vscode.workspace.fs.writeFile(mdUri, mdData);
					}
				});
				if (into) {
					const own = into.works !== undefined && await regularFileExists(bibUri.fsPath) ? readBibliographyToMerge(bibUri.fsPath) : '';
					result = { ...into.result, bibtex: into.works === undefined ? '' : mergeBibtex(own, into.works), markdown: readPaperFile(mdUri.fsPath) ?? into.result.markdown, warnings: [...into.warnings, ...into.result.warnings] };
				}
				if (result.bibtex) {
					const bibData = new TextEncoder().encode(result.bibtex);
					if (writeThrough) {
						await writeFileThroughSymlink(bibUri, bibData);
					} else {
						await vscode.workspace.fs.writeFile(bibUri, bibData);
					}
				}

				const mdDoc = await vscode.workspace.openTextDocument(mdUri);
				await vscode.window.showTextDocument(mdDoc);
				if (result.bibtex) {
					const bibDoc = await vscode.workspace.openTextDocument(bibUri);
					await vscode.window.showTextDocument(bibDoc, vscode.ViewColumn.Beside);
				}

				// Values the coauthor's copy shows that the analysis has since changed
				const stale = await rdsFilesRead(result.markdown, mdUri.fsPath) && await staleWarningFor(new Uint8Array(data), result.markdown, mdUri.fsPath, embedResolver, path.basename(uri.fsPath)).catch(() => undefined);
				if (stale) result.warnings.push(stale);
				if (result.warnings.length > 0) {
					vscode.window.showWarningMessage(`Exported to Markdown with warnings: ${result.warnings.join('; ')}`);
				} else {
					vscode.window.showInformationMessage('Exported to Markdown successfully');
				}
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage(`DOCX conversion failed: ${message}`);
			}
		})
	);

	// Register Markdown to DOCX export command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.exportToWord', async (uri?: vscode.Uri) => {
			try {
				await exportMdToDocx(uri);
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage('Export to Word failed: ' + message);
			}
		})
	);

	// Register Markdown to DOCX export with template command
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.exportToWordWithTemplate', async (uri?: vscode.Uri) => {
			try {
				// Prompt for template file
				const templateFiles = await vscode.window.showOpenDialog({
					filters: { 'Word Documents': ['docx'] },
					canSelectMany: false,
					openLabel: 'Select template'
				});
				if (!templateFiles || templateFiles.length === 0) return;

				// Read as any .docx is: not a FIFO, nor one past MAX_DOCX_BYTES
				const templateDocx = new Uint8Array(await readDocxFile(templateFiles[0]));
				await exportMdToDocx(uri, templateDocx);
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage('Export to Word failed: ' + message);
			}
		})
	);

	// Register Markdown to PDF export command: the .docx Export to Word
	// writes, laid out as pages (see pdf-export.ts)
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.exportToPdf', async (uri?: vscode.Uri) => {
			try {
				await exportMdToDocx(uri, undefined, 'pdf');
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage('Export to PDF failed: ' + message);
			}
		})
	);

	// Register Markdown to HTML export command: a web page of what the
	// preview shows (see html-export.ts)
	context.subscriptions.push(
		vscode.commands.registerCommand('manuscript-markdown.exportToHtml', async (uri?: vscode.Uri) => {
			try {
				await exportMdToDocx(uri, undefined, 'html');
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				vscode.window.showErrorMessage('Export to HTML failed: ' + message);
			}
		})
	);

	// Create and register word count controller
	const wordCountController = new WordCountController({ project, openMarkdown, forget: embedFiles.forget });
	context.subscriptions.push(wordCountController);

	// --- Highlight decorations ---
	// Read and sync default highlight color setting
	function syncDefaultHighlightColor() {
		const cfg = vscode.workspace.getConfiguration('manuscriptMarkdown');
		setDefaultHighlightColor(cfg.get<string>('defaultHighlightColor', 'yellow'));
	}
	syncDefaultHighlightColor();
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('manuscriptMarkdown.defaultHighlightColor')) {
				syncDefaultHighlightColor();
				if (vscode.window.activeTextEditor) {
					updateHighlightDecorations(vscode.window.activeTextEditor);
				}
			}
		})
	);

	// Read and sync default color scheme setting
	function getConfiguredColorScheme(): ColorScheme {
		const cfg = vscode.workspace.getConfiguration('manuscriptMarkdown');
		return normalizeColorScheme(cfg.get<string>('colors') ?? '') ?? 'guttmacher';
	}
	setDefaultColorScheme(getConfiguredColorScheme());
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('manuscriptMarkdown.colors')) {
				const scheme = getConfiguredColorScheme();
				setDefaultColorScheme(scheme);
				syncPreviewColors(scheme);
				vscode.commands.executeCommand('markdown.preview.refresh');
			}
			if (e.affectsConfiguration('manuscriptMarkdown.embedDtaMaxFileSize')) {
				if (previewMd) {
					const maxDtaFileSize = vscode.workspace
						.getConfiguration('manuscriptMarkdown')
						.get<number>('embedDtaMaxFileSize', 10_485_760);
					previewMd.manuscriptEmbedOptions = { maxDtaFileSize };
					vscode.commands.executeCommand('markdown.preview.refresh');
				}
			}
		})
	);

	// Create decoration types for each color + critic
	const decorationTypes = new Map<string, vscode.TextEditorDecorationType>();
	for (const [colorId, colors] of Object.entries(HIGHLIGHT_DECORATION_COLORS)) {
		const decType = vscode.window.createTextEditorDecorationType({
			light: { backgroundColor: colors.light },
			dark: { backgroundColor: colors.dark },
		});
		decorationTypes.set(colorId, decType);
		context.subscriptions.push(decType);
	}
	const criticDecType = vscode.window.createTextEditorDecorationType({
		light: { backgroundColor: CRITIC_COMMENT_DECORATION.light },
		dark: { backgroundColor: CRITIC_COMMENT_DECORATION.dark },
	});
	decorationTypes.set('critic', criticDecType);
	context.subscriptions.push(criticDecType);

	const commentDecType = vscode.window.createTextEditorDecorationType({
		light: { backgroundColor: CRITIC_COMMENT_DECORATION.light, color: new vscode.ThemeColor('descriptionForeground') },
		dark: { backgroundColor: CRITIC_COMMENT_DECORATION.dark, color: new vscode.ThemeColor('descriptionForeground') },
		fontStyle: 'italic',
	});
	context.subscriptions.push(commentDecType);

	const highlightDelimiterDecType = vscode.window.createTextEditorDecorationType({
		light: { backgroundColor: CRITIC_COMMENT_DECORATION.light },
		dark: { backgroundColor: CRITIC_COMMENT_DECORATION.dark },
	});
	context.subscriptions.push(highlightDelimiterDecType);

	const commentDelimiterDecType = vscode.window.createTextEditorDecorationType({
		light: { backgroundColor: CRITIC_COMMENT_DECORATION.light },
		dark: { backgroundColor: CRITIC_COMMENT_DECORATION.dark },
	});
	context.subscriptions.push(commentDelimiterDecType);

	const additionDelimiterDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.addedResourceForeground'),
	});
	context.subscriptions.push(additionDelimiterDecType);

	const deletionDelimiterDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
	});
	context.subscriptions.push(deletionDelimiterDecType);

	const substitutionDelimiterDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'),
	});
	context.subscriptions.push(substitutionDelimiterDecType);

	const additionDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.addedResourceForeground'),
	});
	context.subscriptions.push(additionDecType);

	const deletionDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
		textDecoration: 'line-through',
	});
	context.subscriptions.push(deletionDecType);

	const substitutionOldDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
		textDecoration: 'line-through',
	});
	context.subscriptions.push(substitutionOldDecType);

	const substitutionNewDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('gitDecoration.addedResourceForeground'),
	});
	context.subscriptions.push(substitutionNewDecType);

	// Who made a change and when reads as a note on it, as a comment does
	const revisionHeaderDecType = vscode.window.createTextEditorDecorationType({
		color: new vscode.ThemeColor('descriptionForeground'),
		fontStyle: 'italic',
	});
	context.subscriptions.push(revisionHeaderDecType);

	const sentDecorations = new SentDecorations<vscode.TextEditor, vscode.TextEditorDecorationType>(
		(editor, type, ranges) => editor.setDecorations(type, ranges.map(r => new vscode.Range(
			editor.document.positionAt(r.start), editor.document.positionAt(r.end)))),
		// VS Code's own, which does nothing: it takes what it's sent in order,
		// so its answer comes once it has the decorations sent before it
		() => vscode.commands.executeCommand('noop'),
	);

	function updateHighlightDecorations(editor: vscode.TextEditor, afterEdit = false) {
		if (!isMarkdownLanguageId(editor.document.languageId)) { return; }
		const text = editor.document.getText();
		const all = editorDecorations(text, getDefaultHighlightColor(), documentCodeRegions(text));
		// Every type, those without ranges too, whose old ones must go
		sentDecorations.update(editor, [
			...Array.from(decorationTypes, ([key, type]) => [type, all.highlights.get(key) ?? []] as const),
			[commentDecType, all.comments],
			[additionDecType, all.additions],
			[deletionDecType, all.deletions],
			[additionDelimiterDecType, all.additionDelimiters],
			[deletionDelimiterDecType, all.deletionDelimiters],
			[substitutionDelimiterDecType, all.substitutionDelimiters],
			[substitutionOldDecType, all.substitutionOld],
			[substitutionNewDecType, all.substitutionNew],
			[revisionHeaderDecType, all.revisionHeaders],
			[highlightDelimiterDecType, all.highlightDelimiters],
			[commentDelimiterDecType, all.commentDelimiters],
		], afterEdit);
	}
	let highlightDecorationUpdateTimer: ReturnType<typeof setTimeout> | undefined;
	let highlightDecorationUpdateEditor: vscode.TextEditor | undefined;
	function scheduleHighlightDecorationsUpdate(editor: vscode.TextEditor) {
		if (highlightDecorationUpdateTimer) {
			clearTimeout(highlightDecorationUpdateTimer);
			// It was for another paper, just left, whose last edit would otherwise stay
			// uncolored. Not for this one in another editor, which would keep the
			// colors of this edit though the next takes them away
			const left = highlightDecorationUpdateEditor;
			if (left && left.document !== editor.document) updateHighlightDecorations(left, true);
		}
		highlightDecorationUpdateEditor = editor;
		highlightDecorationUpdateTimer = setTimeout(() => {
			highlightDecorationUpdateTimer = undefined;
			if (sentDecorations.busy) { scheduleHighlightDecorationsUpdate(editor); return; }
			updateHighlightDecorations(editor, true);
		}, 150);
	}
	function shouldTriggerLspSuggest(editor: vscode.TextEditor, event: vscode.TextDocumentChangeEvent): boolean {
		if (!isMarkdownLanguageId(editor.document.languageId)) {
			return false;
		}
		if (editor.selections.length !== 1 || !editor.selection.isEmpty) {
			return false;
		}
		if (event.contentChanges.length === 0) {
			return false;
		}
		const text = editor.document.getText();
		const offset = editor.document.offsetAt(editor.selection.active);
		return shouldAutoTriggerLspSuggest({
			enabled: languageClient !== undefined,
			text,
			offset,
			platform: process.platform,
			changes: event.contentChanges,
		});
	}
	function shouldHideSuggestOnCitekeySemicolon(
		editor: vscode.TextEditor,
		event: vscode.TextDocumentChangeEvent
	): boolean {
		if (!isMarkdownLanguageId(editor.document.languageId)) {
			return false;
		}
		if (editor.selections.length !== 1 || !editor.selection.isEmpty) {
			return false;
		}
		if (event.contentChanges.length === 0) {
			return false;
		}
		const hasDelimiterChange = event.contentChanges.some(
			change => change.text.includes(';') || change.text === ' '
		);
		if (!hasDelimiterChange) {
			return false;
		}
		const cursor = editor.selection.active;
		const linePrefix = editor.document.lineAt(cursor.line).text.slice(0, cursor.character);
		return endsWithCitationSeparator(linePrefix);
	}
	context.subscriptions.push({
		dispose: () => {
			if (highlightDecorationUpdateTimer) {
				clearTimeout(highlightDecorationUpdateTimer);
				highlightDecorationUpdateTimer = undefined;
			}
		}
	});

	// Trigger on editor change
	if (vscode.window.activeTextEditor) {
		updateHighlightDecorations(vscode.window.activeTextEditor);
	}
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) { updateHighlightDecorations(editor); }
			// Update embed resolver document path for preview preprocessing.
			if (followedByPreview(editor?.document) && previewMd) {
				const hadPath = !!previewMd.manuscriptDocumentPath;
				previewMd.manuscriptDocumentPath = editor.document.uri.fsPath;
				if (!hadPath) {
					vscode.commands.executeCommand('markdown.preview.refresh');
				}
			}
		}),
		vscode.workspace.onDidChangeTextDocument(e => {
			sentDecorations.edited(e.document, e.contentChanges);
			const editor = vscode.window.activeTextEditor;
			if (editor && e.document === editor.document) {
				// Not for a change of the document's state alone, as a save's, which changes no text
				if (e.contentChanges.length > 0) scheduleHighlightDecorationsUpdate(editor);
				if (shouldHideSuggestOnCitekeySemicolon(editor, e)) {
					setTimeout(() => {
						void vscode.commands.executeCommand('hideSuggestWidget');
					}, 10);
					return;
				}
				if (shouldTriggerLspSuggest(editor, e)) {
					void vscode.commands.executeCommand('editor.action.triggerSuggest');
				}
			}
		})
	);

	// Register colored highlight commands
	for (const colorId of VALID_COLOR_IDS) {
		context.subscriptions.push(
			vscode.commands.registerCommand('manuscript-markdown.formatHighlight_' + colorId, () =>
				applyFormatting((text) => formatting.wrapColoredHighlight(text, colorId))
			)
		);
	}

	// A locked preview of the parent should follow edits to an included
	// file even before save. Collapse a burst of keystrokes into one render.
	let sectionRefresh: ReturnType<typeof setTimeout> | undefined;
	const refreshSection = (document: vscode.TextDocument) => {
		wordCountController.sectionChanged(document.uri.fsPath);
		if (!MARKDOWN_FILE_RE.test(document.uri.fsPath) || !embedFiles.hasRead(document.uri.fsPath)) return;
		if (sectionRefresh) clearTimeout(sectionRefresh);
		sectionRefresh = setTimeout(() => {
			sectionRefresh = undefined;
			void vscode.commands.executeCommand('markdown.preview.refresh');
		}, 200);
	};
	context.subscriptions.push(
		// Whose files a paper may then show, or no longer (see project-files.ts)
		vscode.workspace.onDidChangeWorkspaceFolders(() => void vscode.commands.executeCommand('markdown.preview.refresh')),
		vscode.workspace.onDidChangeTextDocument(e => {
			if (e.contentChanges.length) refreshSection(e.document);
		}),
		vscode.workspace.onDidCloseTextDocument(refreshSection),
		{ dispose: () => { if (sectionRefresh) clearTimeout(sectionRefresh); } },
	);

	const attachmentThere = attachmentChecks(() => void vscode.commands.executeCommand('markdown.preview.refresh'));
	// The documents previews show, by their paths: many a folder has a README.md
	const papers = new NamedFiles();
	const keepsRefresh = previewKeepsRefresh(vscode.version);
	// VS Code already refreshes a preview when its own open document changes.
	// Refresh the previews when any other file they may show does, but for no
	// more, as each refresh renders and loads every preview whole, and an
	// analysis or a checkout writes many files. Every watcher asks this, of all
	// that a preview names, as a file of one kind may be named as another: a
	// .bib file by a from=, or a .md file that a .bib file links to.
	const fileChanged = (uri: vscode.Uri, how: 'changed' | 'created' | 'deleted') => {
		const file = uri.fsPath, byName = NAMED_BY_NAME_RE.test(file);
		// Its own preview's, unless it's a section too, which one saved as
		// index.md isn't for including another
		const open = how === 'changed' && MARKDOWN_FILE_RE.test(file) && vscode.workspace.textDocuments.some(doc => doc.uri.fsPath === file);
		const wasRead = embedFiles.invalidate(file);
		wordCountController.sectionChanged(file, true);
		// Export keeps the styles it downloaded, whichever a preview shows
		if (CITATION_FILE_RE.test(file)) forgetStyleFiles();
		// Not named, as looking at where one leads could wait on a drive that's gone
		const attached = attachmentThere.lookAgain(file);
		const shown = keepsRefresh ? namedFiles.like(file, open || !byName) : [];
		const asks = keepsRefresh
			? shown.length > 0 || attached || namedFiles.full || !open && papers.like(file, true).length > 0
				// A preview restored without its document has rendered none
				|| how === 'created' && previewTabNames(uri.path)
			// VS Code may drop this one, and what the change names would be missed,
			// so any table, text or .bib file asks, whether a preview shows it or not
			: wasRead || readsDependency(file) || byName && !open;
		if (!asks) return;
		for (const path of shown) {
			namedFiles.changed(path);
			embedFiles.invalidate(path);
		}
		for (const path of [file, ...shown]) if (CITATION_FILE_RE.test(path)) previewCitationFileChanged(path);
		void vscode.commands.executeCommand('markdown.preview.refresh');
	};
	for (const watcher of [
		vscode.workspace.createFileSystemWatcher('**/*.{' + SHOWN_KINDS.join(',') + '}'),
		// The styles downloaded, which the preview looks for as export does
		vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(cslCacheDir), '*.csl')),
	]) {
		watcher.onDidChange(uri => fileChanged(uri, 'changed'));
		// A file made or deleted may be one no preview could read, or can no more
		watcher.onDidCreate(uri => fileChanged(uri, 'created'));
		watcher.onDidDelete(uri => fileChanged(uri, 'deleted'));
		context.subscriptions.push(watcher);
	}

	// Return markdown-it plugin for preview integration
	return {
		extendMarkdownIt(md: ManuscriptMarkdownIt) {
			previewMd = md;
			md.manuscriptColors = getConfiguredColorScheme();
			md.manuscriptPreviewMarkup = getConfiguredPreviewMarkup();
			md.manuscriptEmbedResolver = embedResolver;
			const maxDtaFileSize = vscode.workspace
				.getConfiguration('manuscriptMarkdown')
				.get<number>('embedDtaMaxFileSize', 10_485_760);
			md.manuscriptEmbedOptions = { maxDtaFileSize };
			setPreviewDiagrams(md, context.extension.id);
			// Citations as export shows them: its .bib file, found as export
			// finds it, and its CSL style, bundled or downloaded
			md.manuscriptCitationOptions = {
				cslCacheDir,
				workspaceRoot: () => workspaceRootPath(),
				bibliographyActions: previewBibliographyActions(context.extension.id),
				onFile: (file, docPath) => namedFiles.add(file, docPath),
				attachmentThere,
			};

			// Set initial document path from active editor
			const activeDoc = vscode.window.activeTextEditor?.document;
			if (followedByPreview(activeDoc)) {
				md.manuscriptDocumentPath = activeDoc.uri.fsPath;
			}
			
			// Inject document path resolver for preview preprocessing.
			// VS Code's markdown preview API does not expose the rendered document URI 
			// directly to plugins during initialization, nor is it available on `env` 
			// during the parse phase. We match the source text against all open documents.
			// Of documents with the same text, the one the preview latched onto.
			// An explicit markdown.showPreview can render either language.
			md.manuscriptGetDocumentPath = (src: string): string | undefined => {
				// The one being rendered is open, if no longer in an editor. It may be
				// a link that leads elsewhere now, as its text is read again.
				for (const { uri } of vscode.workspace.textDocuments) if (MARKDOWN_FILE_RE.test(uri.fsPath)) {
					papers.add(uri.fsPath, uri.fsPath);
					papers.lookAgain(uri.fsPath);
				}
				const active = vscode.window.activeTextEditor?.document;
				const docs = [...(active ? [active] : []), ...vscode.workspace.textDocuments]
					.filter(doc => isMarkdownLanguageId(doc.languageId))
					.map(doc => ({ path: doc.uri.fsPath, text: () => doc.getText() }));
				return documentPathWithSource(src, docs, md.manuscriptDocumentPath);
			};

			// Window-restore race: when VS Code restores both the editor and
			// preview simultaneously, activeTextEditor may not be available
			// when extendMarkdownIt runs, and onDidChangeActiveTextEditor may
			// not fire if the editor is simply restored (not switched).
			// Schedule deferred retries to set the path and refresh.
			if (!md.manuscriptDocumentPath) {
				const tryResolve = () => {
					if (md.manuscriptDocumentPath || previewMd !== md) return;
					const ed = vscode.window.activeTextEditor;
					if (followedByPreview(ed?.document)) {
						md.manuscriptDocumentPath = ed.document.uri.fsPath;
						vscode.commands.executeCommand('markdown.preview.refresh');
					}
				};
				setTimeout(tryResolve, 250);
				setTimeout(tryResolve, 1000);
			}

			return md.use(manuscriptMarkdownPlugin);
		}
	};
}
/**
 * How the preview draws Mermaid diagrams (manuscriptMarkdown.previewDiagrams):
 * as export does, where it hands the plugin a renderer and the Open Diagram
 * link, or by VS Code's own renderer, which draws a fence the plugin leaves
 * to the host's fence rule, in the color theme.
 */
function setPreviewDiagrams(md: ManuscriptMarkdownIt, extensionId: string): void {
	const setting = vscode.workspace.getConfiguration('manuscriptMarkdown').get<string>('previewDiagrams');
	if (previewDrawsAsExported(setting, vscode.extensions.getExtension(BUILT_IN_MERMAID) !== undefined)) {
		md.manuscriptDiagramLinkBase = vscode.env.uriScheme + '://' + extensionId;
		md.manuscriptDiagrams = (source, font) => {
			const result = mermaidRenderer().renderMermaid(source, font);
			return result.ok ? { ok: true, svg: result.diagram.svg, kind: result.diagram.kind } : result;
		};
	} else {
		md.manuscriptDiagramLinkBase = undefined;
		md.manuscriptDiagrams = undefined;
	}
}

function syncLanguageClient(context: vscode.ExtensionContext): void {
	if (isLanguageServerEnabled()) {
		startLanguageClient(context);
		return;
	}
	void stopLanguageClient();
}

function isLanguageServerEnabled(): boolean {
	return vscode.workspace
		.getConfiguration('manuscriptMarkdown')
		.get<boolean>('enableCitekeyLanguageServer', true);
}

function startLanguageClient(context: vscode.ExtensionContext): void {
	if (languageClient) {
		return;
	}
	const serverModule = context.asAbsolutePath(path.join('out', 'server.js'));
	const serverOptions: ServerOptions = {
		run: { module: serverModule, transport: TransportKind.ipc },
		debug: {
			module: serverModule,
			transport: TransportKind.ipc,
			options: { execArgv: ['--nolazy', '--inspect=6010'] },
		},
	};

	const markdownWatcher = vscode.workspace.createFileSystemWatcher('**/*.{md,qmd}');
	const bibWatcher = vscode.workspace.createFileSystemWatcher('**/*.bib');
	const cslCacheWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(cslCacheDir), '*.csl'));
	const cslWorkspaceWatcher = vscode.workspace.createFileSystemWatcher('**/*.csl');
	// The files frontmatter `values:` can list, whose keys the server checks
	const valuesWatcher = vscode.workspace.createFileSystemWatcher('**/*.{json,yaml,yml,csv,tsv,tab,xlsx,dta,[rR][dD][sS]}');
	// The analysis scripts a values file's from= names
	const scriptsWatcher = vscode.workspace.createFileSystemWatcher(SCRIPT_GLOB);
	languageClientDisposables = [markdownWatcher, bibWatcher, cslCacheWatcher, cslWorkspaceWatcher, valuesWatcher, scriptsWatcher];

	const clientOptions: LanguageClientOptions = {
		documentSelector: [
			...markdownLanguageIds.map(language => ({ scheme: 'file', language })),
			...markdownLanguageIds.map(language => ({ scheme: 'untitled', language })),
			{ scheme: 'file', language: 'bibtex' },
			{ scheme: 'untitled', language: 'bibtex' },
			{ scheme: 'file', pattern: '**/*.bib' },
		],
		initializationOptions: getLspSettings(),
		synchronize: {
			fileEvents: [markdownWatcher, bibWatcher, cslCacheWatcher, cslWorkspaceWatcher, valuesWatcher, scriptsWatcher],
		},
		markdown: {
			isTrusted: {
				enabledCommands: [
					'manuscript-markdown.openBibFile',
					'manuscript-markdown.revealBibFile',
				],
			},
		},
		middleware: {
			// Only forward documentSymbol requests for .bib files to the LSP server.
			// For Markdown, the server returns null which can interfere with VS Code's
			// built-in Markdown outline/breadcrumb provider.
			provideDocumentSymbols: (document, token, next) => {
				if (isBibtexDocument(document)) {
					return next(document, token);
				}
				return undefined;
			},
		},
	};

	languageClient = new LanguageClient(
		'manuscriptMarkdownCitekeys',
		'Manuscript Markdown Language Server',
		serverOptions,
		clientOptions
	);
	// The server's workspace symbols come from these .bib files; findFiles
	// applies files.exclude, so the server doesn't walk the tree itself
	languageClient.onRequest(WORKSPACE_BIB_FILES_REQUEST, async () =>
		(await vscode.workspace.findFiles('**/*.bib')).map(uri => uri.toString())
	);
	languageClient.onNotification(RDS_WANTED_NOTIFICATION, sendRdsRead);
	const client = languageClient;
	const bibFilesChanged = () => {
		if (client.isRunning()) {
			void client.sendNotification(WORKSPACE_BIB_FILES_CHANGED_NOTIFICATION);
		}
	};
	languageClientDisposables.push(
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('files.exclude')) {
				bibFilesChanged();
			}
		}),
		vscode.workspace.onDidChangeWorkspaceFolders(bibFilesChanged),
	);
	void languageClient.start();
}

function getLspSettings(): Record<string, unknown> {
	const config = vscode.workspace.getConfiguration('manuscriptMarkdown');
	return {
		citekeyReferencesFromMarkdown: config.get<boolean>('citekeyReferencesFromMarkdown', false),
		cslCacheDirs: [cslCacheDir],
		revealFiles: windowIsLocalDesktop(),
		readRds: rdsAccess(),
	};
}

function sendLspSettings(): void {
	if (languageClient) void languageClient.sendNotification('workspace/didChangeConfiguration', { settings: getLspSettings() });
}

async function stopLanguageClient(): Promise<void> {
	for (const disposable of languageClientDisposables) {
		disposable.dispose();
	}
	languageClientDisposables = [];
	const client = languageClient;
	languageClient = undefined;
	if (client) {
		try {
			await client.stop();
		} catch {
			// no-op
		}
	}
}

interface MdExportInput {
	bibliographyFallback?: string | null;
	markdown: string;
	basePath: string;
	sourceUri: vscode.Uri;
	bibtex?: string;
}

function workspaceRootPath(): string | undefined {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

async function readBibliographyFromFrontmatterPath(bibliography: string, mdDir: string): Promise<{ path: string; text: string } | undefined> {
	const resolved = await resolveExistingBibliographyPath(
		bibliography,
		mdDir,
		async (candidatePath) => regularFileExists(candidatePath),
		workspaceRootPath(),
	);
	if (resolved === undefined) return undefined;
	return { path: resolved, text: readBibliographyToMerge(resolved) };
}

/** Whether the symlink at `linkPath` leads to a file inside `dir` or a
 *  workspace folder, false for one that leads nowhere */
async function symlinkTargetInside(linkPath: string, dir: string): Promise<boolean> {
	const target = await canonicalPath(linkPath);
	return target !== undefined && await insideDocumentFolders(target, dir);
}

/** Whether the canonical path `target` is inside `dir` or a workspace folder */
async function insideDocumentFolders(target: string, dir: string): Promise<boolean> {
	const dirs = (await Promise.all([dir, ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)].map(d => canonicalPath(d))))
		.filter((d): d is string => d !== undefined);
	return isPathInsideAny(target, dirs);
}

/** The .docx being converted chooses where its bibliography is written,
 *  through the bibliography: it carries; before writing it outside the
 *  Markdown's folder and the workspace, ask, naming the full path. */
async function confirmBibliographyTarget(bibUri: vscode.Uri, mdUri: vscode.Uri): Promise<boolean> {
	// Not looked up before asking on another machine, as the lookup would
	// connect to it (see isForeignNetworkPath)
	const target = isForeignNetworkPath(bibUri.fsPath, mdUri.fsPath) ? bibUri.fsPath : await canonicalPath(bibUri.fsPath);
	if (target !== undefined && await insideDocumentFolders(target, path.dirname(mdUri.fsPath))) { return true; }
	const choice = await vscode.window.showWarningMessage(
		target === undefined
			? 'The converted document puts its bibliography at "' + bibUri.fsPath + '", through a symlink to a file that doesn\'t exist. Write it there?'
			: 'The converted document puts its bibliography at "' + target + '", outside this folder and the workspace. Write it there?',
		{ modal: true },
		'Write There',
	);
	return choice === 'Write There';
}

async function resolveBibliographyWriteUriForOutput(bibliography: string, mdDir: string): Promise<vscode.Uri> {
	return vscode.Uri.file(await resolveBibliographyWritePathForOutput(
		bibliography,
		mdDir,
		async (candidatePath) => fileExists(vscode.Uri.file(candidatePath)),
		workspaceRootPath(),
	));
}

function isDynamicPreviewTab(tab: vscode.Tab | undefined): tab is vscode.Tab {
	return tab?.input instanceof vscode.TabInputWebview && isMarkdownPreviewViewType(tab.input.viewType);
}

/** Whether the tab of a preview, dynamic or static, visible or not, names the
 *  file at `uriPath`, as that of one restored before its document is there does */
function previewTabNames(uriPath: string): boolean {
	return vscode.window.tabGroups.all.some(g => g.tabs.some(({ input, label }) => previewLabelNamesFile(label, uriPath)
		&& (input instanceof vscode.TabInputWebview && isMarkdownPreviewViewType(input.viewType)
			|| input instanceof vscode.TabInputCustom && isStaticPreviewViewType(input.viewType))));
}

/** Visible dynamic previews: each group's active tab that is one. */
function visibleDynamicPreviews(): vscode.Tab[] {
	return vscode.window.tabGroups.all.map(g => g.activeTab).filter(isDynamicPreviewTab);
}

/**
 * Whether a static preview may be open: a custom editor or webview tab of
 * one, or a tab the API can't describe that names a file the static preview
 * opens, as a side-by-side diff of two static previews has no input the API
 * exposes.
 */
function staticPreviewMayBeOpen(): boolean {
	return vscode.window.tabGroups.all.some(g => g.tabs.some(t =>
		t.input instanceof vscode.TabInputCustom || t.input instanceof vscode.TabInputWebview
			? isStaticPreviewViewType(t.input.viewType)
			: t.input === undefined && labelNamesStaticPreviewFile(t.label)));
}

/**
 * The document the dynamic preview in a tab shows, where it is the one
 * preview visible, from markdown.showSource, which answers for the preview
 * the markdown extension holds active and opens its source in an editor.
 * That extension sets its active preview when a dynamic preview is made,
 * visible but perhaps unfocused, as one opened to the side, and on each view
 * state event, which a preview's hiding fires too: to the preview gaining
 * focus, or to none for any other. So it is none or a visible dynamic
 * preview, which is this tab's, except that opening a static preview sets it,
 * focused or not, with no event to clear it: with one open this refuses.
 * Otherwise, with this tab focused, showSource gives its source, or none until
 * the event comes. Each try first checks all of that again, as tabs open
 * while it waits, and a static preview opened during the last one voids it.
 */
async function previewSource(tab: vscode.Tab): Promise<vscode.TextDocument | undefined> {
	const trusted = () => !staticPreviewMayBeOpen()
		&& visibleDynamicPreviews().length === 1 && visibleDynamicPreviews()[0] === tab;
	const ready = () => trusted() && tab.group.isActive && tab.isActive;
	if (!trusted()) return undefined;
	if (!tab.group.isActive) {
		const command = focusGroupCommand(tab.group.viewColumn);
		if (!command) return undefined;
		await vscode.commands.executeCommand(command);
		if (!await pollFor(() => ready() || undefined, 1000)) return undefined;
	}
	let voided = false;
	const editor = await pollFor(async () => {
		if (!ready()) {
			voided = true;
			return null;
		}
		return vscode.commands.executeCommand<vscode.TextEditor | undefined>('markdown.showSource');
	}, 1000);
	if (voided || !editor) return undefined;
	// A preview in its source's column gave way to the source; bring it back
	if (editor.viewColumn === tab.group.viewColumn) {
		await vscode.commands.executeCommand('workbench.action.openPreviousRecentlyUsedEditorInGroup');
	}
	// The source's editor may have hidden the preview, so only a static
	// preview counts here. The markdown extension can still hold another
	// preview a moment after this one shows, as one restored lazily, or a
	// static diff under a title naming no file: the tab's label, which names
	// its file, refuses an answer for a file of another name.
	if (staticPreviewMayBeOpen() || !previewLabelNamesFile(tab.label, editor.document.uri.path)) return undefined;
	return editor.document;
}

/** What previewedOrActiveMarkdown says where it can't tell the document */
interface PreviewDocumentRefusals {
	/** More than one preview is showing */
	several: string;
	/** The preview's source couldn't be told */
	unknown: string;
	/** Neither a preview nor a Markdown editor is active */
	none: string;
}

/**
 * The Markdown document a command run with `uri` means, where `uri` is a
 * webview-panel URI or none: the previewed file, or the active editor's.
 * A title-bar button on the dynamic preview passes a webview-panel URI that
 * names no tab, and clicking it leaves focus where it was (VS Code's
 * editorGroupView skips focusing for clicks on actions), so it can come from
 * any group's preview. The command palette passes nothing, and means the
 * focused preview, if a preview has focus. Either way only one visible
 * preview (its group's active tab) is sure to be it, and only then can
 * showSource be trusted (see previewSource). The static preview (Open With)
 * passes, and its tab holds, the file's URI. Shows the refusal and gives
 * undefined where it can't tell.
 */
async function previewedOrActiveMarkdown(
	uri: vscode.Uri | undefined,
	refusals: PreviewDocumentRefusals,
): Promise<vscode.TextDocument | undefined> {
	const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
	const previews = uri || isDynamicPreviewTab(activeTab) ? visibleDynamicPreviews() : [];
	const input = activeTab?.input;
	const doc = previews.length === 1
		? await previewSource(previews[0])
		: previews.length > 1 || uri
			? undefined
			: input instanceof vscode.TabInputCustom && isStaticPreviewViewType(input.viewType)
				? await vscode.workspace.openTextDocument(input.uri)
				: vscode.window.activeTextEditor?.document;
	if (!doc || !isMarkdownLanguageId(doc.languageId)) {
		vscode.window.showErrorMessage(previews.length > 1
			? refusals.several
			: previews.length === 1 || uri
				? refusals.unknown
				: refusals.none);
		return undefined;
	}
	return doc;
}

async function getMdExportInput(uri?: vscode.Uri): Promise<MdExportInput | undefined> {
	let markdown: string;
	let sourceUri: vscode.Uri;
	if (uri && uri.scheme !== 'webview-panel') {
		sourceUri = uri;
		const openDoc = vscode.workspace.textDocuments.find(
			doc => doc.uri.toString() === uri.toString()
		);
		if (openDoc) {
			markdown = openDoc.getText();
		} else {
			const data = await vscode.workspace.fs.readFile(uri);
			markdown = new TextDecoder().decode(data);
		}
	} else {
		const doc = await previewedOrActiveMarkdown(uri, {
			several: 'Several Markdown previews are showing: close all but the one to export, or export from the Markdown file\'s editor',
			unknown: 'Could not tell which file this preview shows. Close any preview opened with Open With, or export from the Markdown file\'s editor',
			none: 'No active Markdown file',
		});
		if (!doc) return undefined;
		markdown = doc.getText();
		sourceUri = doc.uri;
	}

	const basePath = getOutputBasePath(sourceUri.fsPath);
	return { markdown, basePath, sourceUri, ...await exportBibliography(markdown, basePath) };
}

/** The bibliography export reads for `markdown`, at `basePath` with no .md */
async function exportBibliography(markdown: string, basePath: string): Promise<Pick<MdExportInput, 'bibtex' | 'bibliographyFallback'>> {
	const { metadata } = parseFrontmatter(markdown);
	let bibtex: string | undefined;
	const resolved = await resolveDocumentBibliography(
		metadata.bibliography,
		basePath,
		async candidatePath => regularFileExists(candidatePath),
		workspaceRootPath()
	);
	if (resolved) {
		bibtex = readDocumentFile(resolved.path);
	}
	// Only the assembled manuscript can say whether it cites anything.
	const bibliographyFallback = metadata.bibliography && resolved?.source !== 'configured'
		? (resolved ? path.basename(resolved.path) : null) : undefined;
	return { bibtex, bibliographyFallback };
}

/** Exports the paper at `file`, whose text is `markdown`, with `texts` in
 *  place of its sections', to tell what a coauthor changed (see
 *  import-into-paper.ts). So nothing is asked or downloaded for it. */
async function paperToWord(file: string, markdown: string, texts: ReadonlyMap<string, string>, other: Pick<MdToDocxOptions, 'bibtex' | 'pictures'>): Promise<Uint8Array> {
	if (!await rdsFilesRead(markdown, file, true)) throw new Error('Reading its .rds files was canceled.');
	const { docx } = await convertMdToDocx(markdown, {
		...await exportBibliography(markdown, getOutputBasePath(file)), ...other, strictValues: 'never',
		cslCacheDir, sourceDir: path.dirname(file), documentPath: file,
		maxDtaFileSize: vscode.workspace.getConfiguration('manuscriptMarkdown').get<number>('embedDtaMaxFileSize', 10_485_760),
		embedResolver: { ...embedResolver, readFile: (at, ...limits) => { const text = texts.get(at); return text === undefined ? embedResolver.readFile(at, ...limits) : new TextEncoder().encode(text); } },
	});
	return docx;
}

interface DocxOutputCandidate {
	basePath: string;
	uri: vscode.Uri;
}

interface DocxOutputResolution {
	uri: vscode.Uri;
	unlinkSymlink: boolean;
	writeThrough: boolean;
}

type ExportFormat = 'docx' | 'pdf' | 'html';

const EXPORT_FILTERS: Record<ExportFormat, Record<string, string[]>> = {
	docx: { 'Word Documents': ['docx'] },
	pdf: { 'PDF Documents': ['pdf'] },
	html: { 'HTML Pages': ['html'] },
};

function docxUriForSource(sourceUri: vscode.Uri, format: ExportFormat = 'docx'): vscode.Uri {
	if (sourceUri.scheme === 'file' || sourceUri.scheme === 'vscode-remote') {
		return sourceUri.with({
			path: getOutputBasePath(sourceUri.path) + '.' + format,
			query: '',
			fragment: '',
		});
	}
	return vscode.Uri.file(getOutputBasePath(sourceUri.fsPath) + '.' + format);
}

export async function resolveDocxOutputUri(
	candidate: DocxOutputCandidate,
	format: ExportFormat = 'docx'
): Promise<DocxOutputResolution | undefined> {
	const { basePath } = candidate;
	let docxUri = candidate.uri;
	const docxExists = await fileExists(docxUri);
	const docxIsSymlink = await isSymlink(docxUri.fsPath);
	if (!docxExists && !docxIsSymlink) {
		return { uri: docxUri, unlinkSymlink: false, writeThrough: false };
	}

	// exportToWordExistingFile skips the dialog below: 'replace' writes a
	// symlink's target (Replace Target), 'replaceSymlink' unlinks it first;
	// either overwrites a regular file. A workspace's settings can choose
	// 'replace', so a symlink to a file outside the Markdown's folder and
	// the workspace still asks, as the repository may have put it there.
	const existingFile = vscode.workspace.getConfiguration('manuscriptMarkdown')
		.get<'ask' | 'replace' | 'replaceSymlink'>('exportToWordExistingFile', 'ask');
	if (existingFile === 'replace' && !(docxIsSymlink && !await symlinkTargetInside(docxUri.fsPath, path.dirname(basePath)))) {
		return { uri: docxUri, unlinkSymlink: false, writeThrough: docxIsSymlink };
	}
	if (existingFile === 'replaceSymlink') {
		return { uri: docxUri, unlinkSymlink: docxIsSymlink, writeThrough: false };
	}

	let choice: string | undefined;
	if (docxIsSymlink) {
		choice = await vscode.window.showWarningMessage(
			getDocxSymlinkConflictMessage(basePath, format),
			{ modal: true },
			'Replace Target',
			'Replace Symlink',
			'New Name'
		);
	} else {
		const name = basePath.split(/[/\\]/).pop()!;
		choice = await vscode.window.showWarningMessage(
			'"' + name + '.' + format + '" already exists. Replace it or save with a new name?',
			{ modal: true },
			'Replace',
			'New Name'
		);
	}

	if (!choice) {
		return undefined;
	}

	if (choice === 'New Name') {
		const selectedUri = await vscode.window.showSaveDialog({
			defaultUri: docxUri,
			filters: EXPORT_FILTERS[format],
			saveLabel: 'Choose output file name'
		});
		if (!selectedUri) {
			return undefined;
		}
		docxUri = selectedUri;
		return { uri: docxUri, unlinkSymlink: false, writeThrough: false };
	}

	if (choice === 'Replace Symlink') {
		return { uri: docxUri, unlinkSymlink: true, writeThrough: false };
	}

	if (choice === 'Replace Target') {
		return { uri: docxUri, unlinkSymlink: false, writeThrough: true };
	}

	// 'Replace' (non-symlink case)
	return { uri: docxUri, unlinkSymlink: false, writeThrough: false };
}

async function exportMdToDocx(uri?: vscode.Uri, templateDocx?: Uint8Array, format: ExportFormat = 'docx'): Promise<void> {
	const input = await getMdExportInput(uri);
	if (!input) {
		return;
	}

	const siblingDocxUri = docxUriForSource(input.sourceUri);
	const siblingDocxIsFile = await isRegularFile(siblingDocxUri);

	// Auto-use existing .docx as style template when no explicit template
	// is provided; a PDF reuses it too, so it matches the Word export. Only
	// a regular file: a FIFO there would hold the export forever
	if (!templateDocx && siblingDocxIsFile && format !== 'html') {
		try {
			templateDocx = new Uint8Array(await readDocxFile(siblingDocxUri));
		} catch (err) {
			// Too large to read: said, as the export stops for it (see assertDocxSize)
			if (err instanceof Error && err.message.includes('more than a .docx can hold')) {
				void vscode.window.showErrorMessage('Export failed: ' + err.message);
			}
			// readDocxFile failed (user cancelled the sandbox dialog, or IO error) — abort export
			return;
		}
	}

	// Its values and tables from .rds files that R may still be reading
	if (!await rdsFilesRead(input.markdown, input.sourceUri.fsPath, true)) return;

	const authorName = author.getAuthorName();
	// basePath has .md stripped, but dirname still yields the parent directory
	const sourceDir = path.dirname(input.basePath);
	const config = vscode.workspace.getConfiguration('manuscriptMarkdown');
	const blockquoteStyle = config.get<'Quote' | 'IntenseQuote' | 'GitHub'>('blockquoteStyle', 'GitHub');
	const colors = normalizeColorScheme(config.get<string>('colors') ?? '') ?? 'guttmacher';
	const maxDtaFileSize = config.get<number>('embedDtaMaxFileSize', 10_485_760);
	const result = await convertMdToDocx(input.markdown, {
		bibtex: input.bibtex,
		bibliographyFallback: input.bibliographyFallback,
		authorName: authorName ?? undefined,
		templateDocx,
		cslCacheDir,
		sourceDir,
		blockquoteStyle,
		colors,
		documentPath: input.sourceUri.fsPath,
		embedResolver,
		maxDtaFileSize,
		format,
		onStyleNotFound: async (styleName: string) => {
			const choice = await vscode.window.showWarningMessage(
				`CSL style "${styleName}" is not bundled. Download it from the CSL repository? Without it, citations will use plain-text fallback formatting.`,
				{ modal: true },
				'Download',
				'Skip'
			);
			return choice === 'Download';
		},
		styleDownloadHint: (_styleName, error) => error instanceof DownloadTimeoutError ? error.message : '',
	});

	const docxOutput = await resolveDocxOutputUri({
		basePath: input.basePath,
		uri: format === 'docx' ? siblingDocxUri : docxUriForSource(input.sourceUri, format),
	}, format);
	if (!docxOutput) {
		return;
	}

	// A PDF is the .docx Export to Word writes, laid out as pages. PDF export
	// loads here, not at startup, for those who never export one: in the
	// bundle it's out/pdf.js (see esbuild.mjs).
	const pdf = format === 'pdf' ? await (require('./pdf-export') as typeof import('./pdf-export')).convertDocxToPdf(result.docx, result.latePictures) : undefined;
	// A web page is what the preview shows, made after the .docx, whose export
	// downloads the CSL style, and whose warnings are the page's too
	const page = format === 'html' ? convertMdToHtml(input.markdown, {
		documentPath: input.sourceUri.fsPath,
		bibtex: input.bibtex,
		entries: result.entries,
		cslCacheDir,
		colors,
		embedResolver,
		maxDtaFileSize,
	}) : undefined;
	const output = pdf ? pdf.pdf : page ? new TextEncoder().encode(page.html) : result.docx;
	const warnings = pdf ? [...result.warnings, ...pdf.warnings]
		: page ? [...result.warnings.filter(warning => !result.wordWarnings?.includes(warning)), ...page.warnings]
		: result.warnings;

	if (docxOutput.unlinkSymlink) {
		const stat = await fs.promises.lstat(docxOutput.uri.fsPath);
		if (!stat.isSymbolicLink()) {
			throw new Error('Expected symlink but found regular file: ' + docxOutput.uri.fsPath);
		}
		await fs.promises.unlink(docxOutput.uri.fsPath);
	}

	if (docxOutput.writeThrough) {
		await writeFileThroughSymlink(docxOutput.uri, output);
	} else {
		await vscode.workspace.fs.writeFile(docxOutput.uri, output);
	}
	const docxUri = docxOutput.uri;

	await showPostExportNotification(docxUri, warnings, format);
}

async function showPostExportNotification(docxUri: vscode.Uri, warnings: string[], format: ExportFormat = 'docx'): Promise<void> {
	const filename = path.basename(docxUri.fsPath);
	const postExportAction = getPostExportAction(
		vscode.env.remoteName,
		vscode.workspace.getWorkspaceFolder(docxUri) !== undefined,
		format
	);
	const action = warnings.length > 0
		? await vscode.window.showWarningMessage(
			`Exported to "${filename}" with warnings: ${warnings.join('; ')}`,
			postExportAction.label
		)
		: await vscode.window.showInformationMessage(
			`Exported to "${filename}".`,
			postExportAction.label
		);
	if (action !== postExportAction.label) {
		return;
	}

	switch (postExportAction.kind) {
		case 'revealInExplorer':
			try {
				await vscode.commands.executeCommand('revealInExplorer', docxUri);
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				try {
					await vscode.env.clipboard.writeText(docxUri.fsPath);
					vscode.window.showErrorMessage(
						`Failed to show exported file in Explorer: ${message}. The file path was copied instead.`
					);
				} catch (clipboardErr: unknown) {
					const clipboardMessage = clipboardErr instanceof Error
						? clipboardErr.message
						: String(clipboardErr);
					vscode.window.showErrorMessage(
						`Failed to show exported file in Explorer: ${message}. Failed to copy its path: ${clipboardMessage}`
					);
				}
			}
			return;
		case 'copyPath':
			await vscode.env.clipboard.writeText(docxUri.fsPath);
			return;
		case 'openExternal':
			await vscode.commands.executeCommand('manuscript-markdown.openInWord', docxUri);
			return;
	}
}

export function deactivate(): Thenable<void> | undefined {
	return stopLanguageClient();
}

/** Whether `fsPath` is a regular file, as a bibliography the frontmatter
 *  names must be before it's read: /dev/zero or a FIFO would never finish. */
/** The text of a .bib or .md a document names, or that sits beside it: a
 *  regular file of at most `maxBytes`, else it throws, as a .bib parsed
 *  takes some 40 times its size, and import must not write over entries it
 *  never read */
function readDocumentFile(fsPath: string, maxBytes = MAX_BIBLIOGRAPHY_BYTES): string {
	return new TextDecoder().decode(readRegularFileSync(fsPath, maxBytes));
}

/** The text of a .bib file import merges into */
function readBibliographyToMerge(fsPath: string): string {
	return bibliographyTextToMerge(readRegularFileSync(fsPath, MAX_BIBLIOGRAPHY_BYTES), fsPath);
}

/** Whether an open file has edits that aren't on disk */
function hasUnsavedEdits(fsPath: string): boolean {
	return vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.fsPath === fsPath);
}

async function regularFileExists(fsPath: string): Promise<boolean> {
	try {
		return (await fs.promises.stat(fsPath)).isFile();
	} catch {
		return false;
	}
}

/** Whether `uri` is a file, or a symlink to one, not a FIFO or device */
async function isRegularFile(uri: vscode.Uri): Promise<boolean> {
	try {
		return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.File) !== 0;
	} catch {
		return false;
	}
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

// --- Sync Bibliography from Zotero ---

let zoteroLinkOutputChannel: vscode.OutputChannel | undefined;

function getZoteroLinkOutputChannel(): vscode.OutputChannel {
	zoteroLinkOutputChannel ??= vscode.window.createOutputChannel('Manuscript Markdown: Zotero');
	return zoteroLinkOutputChannel;
}

/** Whether a document is BibTeX: by language id when one is assigned, by
 *  case-insensitive extension otherwise (VS Code has no built-in bibtex
 *  language, so plain .bib files often carry a generic language id). */
function isBibtexDocument(document: vscode.TextDocument): boolean {
	return (
		document.languageId === 'bibtex' || document.uri.fsPath.toLowerCase().endsWith('.bib')
	);
}

/** Whether this window runs on the desktop it shows, so it can reveal a
 *  file in the OS and reach Zotero's local API */
function windowIsLocalDesktop(): boolean {
	return vscode.env.remoteName === undefined && vscode.env.uiKind === vscode.UIKind.Desktop;
}

/** The commands a preview's citation popup can offer here on the bibliography
 *  and attachments: none that this window can't do, as reveal a file on a
 *  remote machine */
function previewBibliographyActions(extensionId: string): PreviewBibliographyActions {
	const local = windowIsLocalDesktop();
	return {
		uriBase: vscode.env.uriScheme + '://' + extensionId,
		// As the editor's hover labels it
		revealLabel: local ? getRevealLabel() : undefined,
	};
}

/** Whether `filePath` is on another machine than every open folder and
 *  document, which a link to open or reveal it, as a vscode: link from a
 *  web page or a .bib file's hover, would connect to (see network-path.ts).
 *  A file on a document's own share is opened, as the preview links it. */
function onAnotherMachine(filePath: string): boolean {
	const local = [
		...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri),
		...vscode.workspace.textDocuments.map(doc => doc.uri),
	].filter(uri => uri.scheme === 'file').map(uri => uri.fsPath);
	return local.length === 0 ? isForeignNetworkPath(filePath, undefined) : local.every(at => isForeignNetworkPath(filePath, at));
}

/** Runs the command a popup links to (see bibliographyActionUri): open or
 *  reveal an existing file. The link may come from
 *  outside the preview, as any vscode: link, which VS Code confirms first;
 *  open and reveal change nothing. */
async function handleBibliographyActionUri(uri: vscode.Uri): Promise<void> {
	const match = /^\/bibliography\/(reveal|open)$/.exec(uri.path);
	// VS Code gives the query decoded, so the path is all that follows
	// path=, & and + as they are
	const filePath = uri.query.startsWith('path=') ? uri.query.slice('path='.length) : '';
	const action = match?.[1] as BibliographyAction | undefined;
	if (!action || !path.isAbsolute(filePath)) {
		vscode.window.showErrorMessage('Not a bibliography link: ' + uri.toString(true));
		return;
	}
	if (onAnotherMachine(filePath)) {
		vscode.window.showErrorMessage('Not opened, as it is on another machine: ' + filePath);
		return;
	}
	const fileUri = vscode.Uri.file(filePath);
	if (!await fileExists(fileUri)) {
		vscode.window.showErrorMessage('File not found: ' + filePath);
		return;
	}
	switch (action) {
		case 'reveal':
			if (!windowIsLocalDesktop()) {
				vscode.window.showErrorMessage('This window can\'t reveal a file on another machine.');
				return;
			}
			await vscode.commands.executeCommand('revealFileInOS', fileUri);
			return;
		case 'open': {
			// Match Markdown's link handling: reuse an open tab before
			// applying the preferred location for new links.
			const group = vscode.window.tabGroups.all.find(g => g.tabs.some(t =>
				t.input instanceof vscode.TabInputText && t.input.uri.fsPath === filePath));
			const beside = vscode.workspace.getConfiguration('markdown', fileUri).get('links.openLocation') === 'beside';
			const viewColumn = group?.viewColumn ?? (beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active);
			const row = Number(/^L([1-9]\d*)$/.exec(uri.fragment)?.[1]) - 1;
			const selection = Number.isSafeInteger(row) ? new vscode.Range(row, 0, row, 0) : undefined;
			await vscode.commands.executeCommand('vscode.open', fileUri, { viewColumn, selection });
			return;
		}
	}
}

/** Opens the diagram a preview's Open Diagram button links to */
function openDiagramFromUri(uri: vscode.Uri): void {
	const request = diagramRequestOf(uri.query);
	if (!request) {
		vscode.window.showErrorMessage('Not a diagram link: ' + uri.toString(true).slice(0, 200));
		return;
	}
	openDiagram(request);
}

/** The tabs Open Diagram opened, by what they draw, so the same diagram
 *  opened again shows its tab */
const diagramPanels = new Map<string, vscode.WebviewPanel>();

/** A diagram in a tab of its own, as export draws it, with zoom and pan,
 *  beside the tabs of the group the preview is in */
function openDiagram(request: DiagramRequest): void {
	const key = JSON.stringify([request.source, request.font ?? '', request.title]);
	const open = diagramPanels.get(key);
	if (open) {
		open.reveal();
		return;
	}
	// Kept while hidden, so its zoom and scroll stay as they were
	const panel = vscode.window.createWebviewPanel('manuscriptMarkdown.diagram', request.title, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
	diagramPanels.set(key, panel);
	panel.onDidDispose(() => diagramPanels.delete(key));
	const result = mermaidRenderer().renderMermaid(request.source, request.font);
	panel.webview.html = diagramPageHtml({
		...(result.ok ? { svg: result.diagram.svg } : { error: result.error }),
		title: request.title,
		nonce: randomBytes(16).toString('base64'),
	});
}

/** Whether the active tab is a Markdown preview, dynamic or static */
function previewIsActive(): boolean {
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	return (input instanceof vscode.TabInputWebview && isMarkdownPreviewViewType(input.viewType))
		|| ((input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputWebview)
			&& isStaticPreviewViewType(input.viewType));
}

/** The bibliography a command run with `uri` operates on: the .bib file it
 *  names or the active one; else the Markdown file's frontmatter
 *  bibliography (falling back to `{basePath}.bib`, mirroring export), where
 *  that file is the one `uri` names, the one a preview shows (as export
 *  finds it), or the active editor's. */
async function resolveCommandBibliography(uri?: vscode.Uri): Promise<vscode.Uri | undefined> {
	if (uri?.scheme === 'file' && uri.fsPath.toLowerCase().endsWith('.bib')) {
		return uri;
	}
	const active = vscode.window.activeTextEditor?.document;
	if (uri === undefined && !previewIsActive()
		&& active !== undefined && active.uri.scheme === 'file' && isBibtexDocument(active)) {
		return active.uri;
	}

	const refusals = {
		several: 'Several Markdown previews are showing: close all but the one whose bibliography to use, or run this command from the Markdown file\'s editor',
		unknown: 'Could not tell which file this preview shows. Close any preview opened with Open With, or run this command from the Markdown file\'s editor',
		none: 'Open the Markdown manuscript or its .bib file, then run this command again.',
	};
	// A preview's button passes a webview-panel URI (or, opened with Open
	// With, the file's); from the palette, a focused preview means its file.
	// Picking any open Markdown file instead could pick another manuscript's.
	let mdDoc: vscode.TextDocument | undefined;
	if (uri?.scheme === 'file') {
		mdDoc = await vscode.workspace.openTextDocument(uri);
		// A .bib toolbar's file, as one in the bibtex language named otherwise
		if (isBibtexDocument(mdDoc)) return uri;
	} else if (uri?.scheme === 'webview-panel' || previewIsActive()) {
		mdDoc = await previewedOrActiveMarkdown(uri, refusals);
		if (!mdDoc) return undefined;
	} else {
		// Same tiers as export had: active editor, any visible Markdown
		// editor, then any open Markdown document.
		mdDoc =
			active !== undefined && isMarkdownLanguageId(active.languageId) && active.uri.scheme === 'file'
				? active
				: (vscode.window.visibleTextEditors.find(
					e => isMarkdownLanguageId(e.document.languageId) && e.document.uri.scheme === 'file'
				)?.document ??
				vscode.workspace.textDocuments.find(
					d => isMarkdownLanguageId(d.languageId) && d.uri.scheme === 'file'
				));
	}
	if (!mdDoc || mdDoc.uri.scheme !== 'file') {
		vscode.window.showErrorMessage(
			'Open the Markdown manuscript or its .bib file, then run this command again.'
		);
		return undefined;
	}

	const basePath = getOutputBasePath(mdDoc.uri.fsPath);
	const { metadata } = parseFrontmatter(mdDoc.getText());
	const resolved = await resolveDocumentBibliographyPath(
		metadata.bibliography,
		basePath,
		async candidatePath => regularFileExists(candidatePath),
		workspaceRootPath()
	);
	if (resolved !== undefined) {
		return vscode.Uri.file(resolved);
	}
	vscode.window.showErrorMessage(
		metadata.bibliography
			? `Bibliography "${metadata.bibliography}" not found`
			: `No bibliography found for "${path.basename(mdDoc.uri.fsPath)}" — add a "bibliography:" entry to its frontmatter or create ${path.basename(basePath)}.bib`
	);
	return undefined;
}

async function syncBibliographyFromZotero(uri?: vscode.Uri): Promise<void> {
	// The extension host runs next to the workspace; in a remote workspace
	// "localhost" is the remote machine, not the desktop running Zotero.
	if (vscode.env.remoteName !== undefined) {
		vscode.window.showErrorMessage(ZOTERO_REMOTE_WORKSPACE_MESSAGE);
		return;
	}

	const bibUri = await resolveCommandBibliography(uri);
	if (!bibUri) {
		return;
	}

	// The plan is computed from the file's bytes and written back as bytes, so
	// unsaved editor changes would be silently reverted by the write.
	const openBibDoc = vscode.workspace.textDocuments.find(
		d => d.uri.toString() === bibUri.toString()
	);
	if (openBibDoc?.isDirty) {
		vscode.window.showErrorMessage(
			`"${path.basename(bibUri.fsPath)}" has unsaved changes. Save it, then run this command again.`
		);
		return;
	}

	try {
		const groups = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Fetching Zotero libraries…',
				cancellable: true,
			},
			async (_progress, token) => {
				const controller = new AbortController();
				token.onCancellationRequested(() => controller.abort());
				return listZoteroGroups({ signal: controller.signal });
			}
		);
		const picked = await vscode.window.showQuickPick(buildZoteroLibraryPickItems(groups), {
			placeHolder: 'Select the Zotero library to sync from',
			title: 'Sync Bibliography from Zotero',
		});
		if (!picked) {
			return;
		}
		await syncBibliographyFromLibrary(bibUri, picked.scope, picked.label);
	} catch (err: unknown) {
		showZoteroLinkError(err);
	}
}

async function syncBibliographyFromLibrary(
	bibUri: vscode.Uri,
	scope: ZoteroLibraryScope,
	libraryLabel: string
): Promise<void> {
	const bibName = path.basename(bibUri.fsPath);
	const bibBytes = await vscode.workspace.fs.readFile(bibUri);
	const bibText = new TextDecoder().decode(bibBytes);
	// The whole file is decoded, planned over, and re-encoded, so the write is
	// byte-surgical only if decode∘encode is the identity on this file.  A BOM
	// or a non-UTF-8 byte breaks that — the decoder strips or replaces it, and
	// the write would silently rewrite bytes far from any added field.
	if (!bytesEqual(new TextEncoder().encode(bibText), bibBytes)) {
		vscode.window.showErrorMessage(
			`"${bibName}" is not plain UTF-8 (it has a byte-order mark or bytes in another encoding), ` +
			'so this command cannot edit it without changing unrelated bytes. Nothing was changed.'
		);
		return;
	}

	// One cancellable progress covers both round trips to Zotero: the catalog
	// (to decide which item each entry is) and the matched items' BibTeX (to
	// pull their current metadata).  The link plan runs in between because it
	// determines which keys the second fetch needs.  Undefined means the
	// bibliography could not be parsed safely.
	const plan = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Fetching "${libraryLabel}" from Zotero…`,
			cancellable: true,
		},
		async (_progress, token) => {
			const controller = new AbortController();
			token.onCancellationRequested(() => controller.abort());
			const catalog = await fetchZoteroCatalog(scope, { signal: controller.signal });
			const linkPlan = createZoteroLinkPlan(bibText, catalog);
			if (linkPlan.blocked !== undefined) {
				return undefined;
			}
			const bibtexByKey = await fetchZoteroBibtex(
				scope,
				zoteroSyncKeys(linkPlan.decisions, catalog),
				{ signal: controller.signal }
			);
			return createZoteroSyncPlan(bibText, linkPlan.decisions, catalog, bibtexByKey);
		}
	);

	if (plan === undefined) {
		vscode.window.showErrorMessage(
			`Could not safely parse "${bibName}", so nothing was changed. ` +
			'Check the file for unbalanced braces or a stray @.'
		);
		return;
	}

	// The plan's byte offsets are only valid against the exact text it saw,
	// and both the .bib write and the unmatched export are derived from that
	// snapshot — so every path that writes anything rechecks the file first.
	// A write beneath a dirty buffer would also be undone by its next save.
	const bibliographyChanged = async (): Promise<boolean> => {
		const openBibDoc = vscode.workspace.textDocuments.find(
			d => d.uri.toString() === bibUri.toString()
		);
		const currentBytes = await vscode.workspace.fs.readFile(bibUri);
		return openBibDoc?.isDirty === true || !bytesEqual(currentBytes, bibBytes);
	};

	// The completion postlude, shared by the no-changes and written branches.
	// The report is written to the channel only once the run's outcome is
	// known: its header says "linked N", which must not outlive a cancelled
	// confirmation or a failed write as a false record of success.  The
	// unmatched export is best-effort: by this point any links are already
	// committed, so its failures become notes, never a command failure.
	const summary = plan.summary;
	const finish = async (message: string): Promise<void> => {
		const channel = getZoteroLinkOutputChannel();
		channel.appendLine(formatZoteroSyncReport(plan.decisions, plan.metadata, libraryLabel));
		channel.appendLine('');
		const exported = await writeUnmatchedBibliography(bibUri, bibText, plan.decisions, libraryLabel);
		let note: string;
		switch (exported.kind) {
			case 'none':
				note = '';
				break;
			case 'written':
				note = formatUnmatchedExportNote(summary.link.unmatched, path.basename(exported.uri.fsPath));
				break;
			case 'blocked':
				note = formatUnmatchedExportBlockedNote(summary.link.unmatched, exported.filename);
				break;
			case 'write-failed':
				note = formatUnmatchedExportFailedNote(summary.link.unmatched, exported.filename);
				break;
			case 'stale-left':
				note = formatStaleUnmatchedExportNote(exported.filename);
				break;
		}
		await showZoteroLinkResult(
			message + note,
			exported.kind === 'written' ? exported.uri : undefined
		);
	};

	if (!plan.changed) {
		if (await bibliographyChanged()) {
			vscode.window.showErrorMessage(
				`"${bibName}" changed while the command was running, so nothing was written. Run it again.`
			);
			return;
		}
		await finish(formatZoteroSyncNoChanges(summary, bibName));
		return;
	}

	const confirmation = formatZoteroSyncConfirmation(summary, scope);
	const choice = await vscode.window.showInformationMessage(
		confirmation.message,
		{ modal: true, detail: confirmation.detail },
		'Update'
	);
	if (choice !== 'Update') {
		return;
	}

	if (await bibliographyChanged()) {
		vscode.window.showErrorMessage(
			`"${bibName}" changed while the command was running, so nothing was written. Run it again.`
		);
		return;
	}
	// The .bib may be a symlink whose target sits outside VS Code's sandbox;
	// use the same tiered write as export so the link is written through, not
	// replaced by a regular file.
	await writeFileThroughSymlink(bibUri, new TextEncoder().encode(plan.updatedText));

	await finish(formatZoteroSyncSuccess(summary, bibName));
}

/** What became of the unmatched export beside the bibliography. */
type UnmatchedExportOutcome =
	| { readonly kind: 'none' }
	| { readonly kind: 'written'; readonly uri: vscode.Uri }
	| { readonly kind: 'blocked'; readonly filename: string }
	| { readonly kind: 'write-failed'; readonly filename: string }
	| { readonly kind: 'stale-left'; readonly filename: string };

/** Write `<name>-unmatched.bib` beside the bibliography so the user can
 *  import the leftover entries into Zotero and run the command again.  The
 *  file is regenerated on every run and removed once nothing is unmatched,
 *  so a stale copy never misleads a second round trip.
 *
 *  The sidecar's path is predictable, so a file already sitting there is
 *  replaced or deleted only when its generated-content checksum still matches
 *  and it has no unsaved edits.  Anything else is the user's file — left
 *  untouched and reported as `blocked` (or silently kept when there is nothing
 *  to export). */
async function writeUnmatchedBibliography(
	bibUri: vscode.Uri,
	bibText: string,
	decisions: ZoteroLinkPlan['decisions'],
	libraryLabel: string
): Promise<UnmatchedExportOutcome> {
	const unmatchedUri = vscode.Uri.file(
		bibUri.fsPath.replace(/\.bib$/i, '') + '-unmatched.bib'
	);
	const filename = path.basename(unmatchedUri.fsPath);
	const content = buildUnmatchedBibliography(bibText, decisions, libraryLabel);

	const openDoc = vscode.workspace.textDocuments.find(
		d => d.uri.toString() === unmatchedUri.toString()
	);
	let existing: 'absent' | 'ours' | 'foreign';
	// A link there is never ours, though what it points to may be another
	// bibliography's export, which a write through it would replace; nor is
	// a file larger than any bibliography read whole to find out
	const entry = await fs.promises.lstat(unmatchedUri.fsPath).catch(() => undefined);
	if (entry && (entry.isSymbolicLink() || !entry.isFile() || entry.size > MAX_BIBLIOGRAPHY_BYTES)) {
		existing = 'foreign';
	} else {
		try {
			const bytes = await vscode.workspace.fs.readFile(unmatchedUri);
			const isOurs = isUnmatchedExportOurs(bytes);
			existing = isOurs && openDoc?.isDirty !== true ? 'ours' : 'foreign';
		} catch {
			// Unreadable is not the same as absent: a file that exists but cannot
			// be read cannot be proven ours, so it must not be overwritten.
			existing = (await fileExists(unmatchedUri)) ? 'foreign' : 'absent';
		}
	}

	if (content === undefined) {
		if (existing === 'ours') {
			try {
				await vscode.workspace.fs.delete(unmatchedUri);
			} catch {
				// The stale export could not be removed; without a note it
				// would read as this run's current output.
				return { kind: 'stale-left', filename };
			}
		}
		// 'foreign' here is the user's own file (or one they edited), not
		// stale output — leave it alone without comment.
		return { kind: 'none' };
	}

	if (existing === 'foreign') {
		return { kind: 'blocked', filename };
	}
	try {
		// Same tiered write as the bibliography itself: the sidecar may sit
		// beside a symlinked .bib whose directory is outside the sandbox.
		await writeFileThroughSymlink(unmatchedUri, new TextEncoder().encode(content));
	} catch {
		return { kind: 'write-failed', filename };
	}
	return { kind: 'written', uri: unmatchedUri };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/** A completion notification with a "Show Details" action that opens the
 *  per-entry report in the output channel, plus an "Open Unmatched" action
 *  when an unmatched export was written. */
async function showZoteroLinkResult(message: string, unmatchedUri?: vscode.Uri): Promise<void> {
	const actions = unmatchedUri ? ['Open Unmatched', 'Show Details'] : ['Show Details'];
	const action = await vscode.window.showInformationMessage(message, ...actions);
	if (action === 'Show Details') {
		getZoteroLinkOutputChannel().show();
	} else if (action === 'Open Unmatched' && unmatchedUri) {
		await vscode.commands.executeCommand('vscode.open', unmatchedUri);
	}
}

// --- Push Bibliography to Zotero ---

/** Where a remembered write key for one Zotero instance is kept. */
function zoteroKeySecret(serverId: string): string {
	return 'manuscript-markdown.zotero-local-api-key.' + serverId;
}

/** Write keys from VS Code's secret storage, asking Zotero for one when
 *  there is none.  A key granted with Allow rather than Always Allow is good
 *  for one write request, so it is used once and never stored. */
function extensionKeyProvider(secrets: vscode.SecretStorage, serverId: string): ZoteroKeyProvider {
	return {
		async get() {
			const stored = await secrets.get(zoteroKeySecret(serverId));
			if (stored) {
				return stored;
			}
			const granted = await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: 'Allow Manuscript Markdown to edit your library in the Zotero window (choose "Always Allow" to not be asked again)…',
					cancellable: true,
				},
				async (_progress, token) => {
					const controller = new AbortController();
					token.onCancellationRequested(() => controller.abort());
					return authorizeZoteroLocalApi(ZOTERO_APP_NAME, serverId, { signal: controller.signal });
				}
			);
			if (granted.remember) {
				await secrets.store(zoteroKeySecret(serverId), granted.key);
			}
			return granted.key;
		},
		async invalidate() {
			await secrets.delete(zoteroKeySecret(serverId));
		},
	};
}

async function pushBibliographyToZotero(secrets: vscode.SecretStorage, uri?: vscode.Uri): Promise<void> {
	// As for the pull: "localhost" in a remote workspace is not the desktop.
	if (vscode.env.remoteName !== undefined) {
		vscode.window.showErrorMessage(
			'Push Bibliography to Zotero needs Zotero running on the same machine as this window. ' +
			'Open the bibliography in a local window to push it.'
		);
		return;
	}
	const bibUri = await resolveCommandBibliography(uri);
	if (!bibUri) {
		return;
	}
	const bibName = path.basename(bibUri.fsPath);
	// The push reads the file on disk, so unsaved edits would be left out.
	if (vscode.workspace.textDocuments.find(d => d.uri.toString() === bibUri.toString())?.isDirty) {
		vscode.window.showErrorMessage(`"${bibName}" has unsaved changes. Save it, then run this command again.`);
		return;
	}

	const mode = await vscode.window.showQuickPick(
		[
			{
				label: 'Add',
				description: 'Put every entry in the collection',
				detail: 'Entries Zotero has elsewhere are added to the collection; the rest are created there. No existing item is edited.',
				mode: 'add' as const,
			},
			{
				label: 'Add and Update',
				description: 'Also make matched items say what the bibliography says',
				detail: 'Fields that differ in Zotero are replaced with the bibliography\'s. Fields the bibliography lacks are left alone.',
				mode: 'update' as const,
			},
		],
		{ title: 'Push Bibliography to Zotero', placeHolder: 'What should the push do?' }
	);
	if (!mode) {
		return;
	}

	try {
		const groups = await listZoteroGroups();
		const library = await vscode.window.showQuickPick(buildZoteroLibraryPickItems(groups), {
			title: 'Push Bibliography to Zotero',
			placeHolder: 'Select the Zotero library to push to',
		});
		if (!library) {
			return;
		}
		const collections = await listZoteroCollections(library.scope);
		if (collections.length === 0) {
			vscode.window.showErrorMessage(`"${library.label}" has no collections. Create one in Zotero, then run this command again.`);
			return;
		}
		const collection = await vscode.window.showQuickPick(
			collections.map(c => ({ label: c.path, description: c.key, collection: c })),
			{ title: 'Push Bibliography to Zotero', placeHolder: 'Select the collection to push to', matchOnDescription: true }
		);
		if (!collection) {
			return;
		}

		const bibBytes = await vscode.workspace.fs.readFile(bibUri);
		const bibText = new TextDecoder().decode(bibBytes);
		// A byte the decoder can't read becomes U+FFFD, which would be pushed
		// into Zotero as text.
		if (!bytesEqual(new TextEncoder().encode(bibText), bibBytes)) {
			vscode.window.showErrorMessage(
				`"${bibName}" is not plain UTF-8 (it has a byte-order mark or bytes in another encoding), so nothing was pushed.`
			);
			return;
		}
		// The pickers above wait on the user, who may have edited the file
		// meanwhile; this checks it before planning, and again before writing.
		const bibliographyChanged = async (): Promise<boolean> => {
			const current = await vscode.workspace.fs.readFile(bibUri);
			// The dirty flag is read after the file, with no wait between it
			// and the answer.
			const dirty = vscode.workspace.textDocuments.find(d => d.uri.toString() === bibUri.toString())?.isDirty === true;
			return dirty || !bytesEqual(current, bibBytes);
		};
		if (await bibliographyChanged()) {
			vscode.window.showErrorMessage(`"${bibName}" has unsaved changes. Save it, then run this command again.`);
			return;
		}
		const prepared = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Reading "${library.label}" from Zotero…`,
				cancellable: true,
			},
			async (_progress, token) => {
				const controller = new AbortController();
				token.onCancellationRequested(() => controller.abort());
				return prepareZoteroPush(library.scope, bibText, collection.collection, mode.mode, { signal: controller.signal });
			}
		);
		if (prepared === undefined) {
			vscode.window.showErrorMessage(
				`Could not safely parse "${bibName}", so nothing was pushed. Check the file for unbalanced braces or a stray @.`
			);
			return;
		}
		const channel = getZoteroLinkOutputChannel();
		const label = collection.collection.path;
		if (!prepared.plan.changed) {
			channel.appendLine(formatZoteroPushReport(prepared.plan, label));
			channel.appendLine('');
			await showZoteroLinkResult('Nothing to push. ' + formatZoteroPushSummary(prepared.plan, label));
			return;
		}

		const report = formatZoteroPushReport(prepared.plan, label);
		const detailLines = report.split('\n').slice(1);
		// The whole plan, for a push too long for the modal.
		channel.appendLine('Planned push:');
		channel.appendLine(report);
		channel.appendLine('');
		const choice = await vscode.window.showWarningMessage(
			'Push to Zotero? ' + formatZoteroPushSummary(prepared.plan, label),
			{
				modal: true,
				detail:
					(detailLines.length > 40 ? [...detailLines.slice(0, 40), `… and ${detailLines.length - 40} more lines in the output channel.`] : detailLines).join('\n') +
					'\n\nZotero keeps no undo for these changes.',
			},
			'Push'
		);
		if (choice !== 'Push') {
			return;
		}
		if (await bibliographyChanged()) {
			vscode.window.showErrorMessage(`"${bibName}" changed while the command was running, so nothing was pushed. Run it again.`);
			return;
		}

		const result = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: 'Pushing to Zotero…' },
			() => applyZoteroPush(library.scope, prepared, extensionKeyProvider(secrets, prepared.serverId))
		);
		channel.appendLine(formatZoteroPushReport(prepared.plan, label, result));
		channel.appendLine('');
		if (zoteroPushSucceeded(result)) {
			await showZoteroLinkResult('Pushed to Zotero. ' + formatZoteroPushSummary(prepared.plan, label));
		} else {
			const why = result.error
				? ' ' + describeZoteroLocalApiErrorOrMessage(result.error) + ' The output channel says what was written.'
				: '';
			const action = await vscode.window.showErrorMessage(
				'Some changes were not pushed to Zotero.' + why,
				'Show Details'
			);
			if (action === 'Show Details') {
				channel.show();
			}
		}
	} catch (err: unknown) {
		showZoteroLinkError(err);
	}
}

function describeZoteroLocalApiErrorOrMessage(err: ZoteroLocalApiError): string {
	return err.kind === 'aborted' || err.kind === 'request-failed' ? err.message : describeZoteroLocalApiError(err.kind);
}

function showZoteroLinkError(err: unknown): void {
	if (err instanceof ZoteroLocalApiError) {
		if (err.kind === 'aborted') {
			// The user pressed Cancel on the progress notification.
			return;
		}
		if (err.kind === 'request-failed') {
			getZoteroLinkOutputChannel().appendLine('Zotero request failed: ' + err.message);
		}
		vscode.window.showErrorMessage(describeZoteroLocalApiError(err.kind));
		return;
	}
	const message = err instanceof Error ? err.message : String(err);
	vscode.window.showErrorMessage('Sync Bibliography from Zotero failed: ' + message);
}
