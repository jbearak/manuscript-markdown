// Citations in the preview, as Word export shows them: the preview reads the
// same .bib file export reads, finds the same CSL style, registers the same
// keys in the same order (citationKeysAsExported), and shows what the
// citation engine makes of each citation and of the bibliography
// (citation-engine.ts), which export writes into Word's fields. This module
// only builds the HTML: what a citation shows is decided by the engine.
//
// Each citation also holds a popup, hidden in the page, which the preview
// script shows on hover (media/manuscript-markdown-preview.js): each key's
// bibliography entry and a link to the key's line in the .bib file, with
// the one-based line in the #L fragment.
//
// HTML export's page is for readers, so its popups have neither keys nor
// files, only each entry with its DOI and URL as links. It runs no script:
// its CSS shows them (html/styles.ts).

import { existsSync, statSync } from 'fs';
import { LruCache } from '../lru-cache';
import { isForeignNetworkPath } from '../network-path';
import { readRegularFileSync } from '../regular-file';
import { dirname, relative, sep } from 'path';
import { isDeepStrictEqual } from 'util';
import { bareDoi, bareUrl, parseBibtexWithRaw, type BibtexEntry } from '../bibtex-parser';
import { bibliographyCandidatePaths, MAX_BIBLIOGRAPHY_BYTES } from '../bibliography-paths';
import {
  bibliographyShown, citationShown, citationShownWithin, citationStyleFiles, citationStyleName, citationStyleRevision, citationTextBudget, createCitationEngineLocal, escapeHtmlText, MAX_DOCUMENT_CITATION_TEXT, missingKeyNote,
  type CitationCluster, type CitationShown, type CitationTextBudget, type CiteprocEngine,
} from '../citation-engine';
import { forgetStyleFiles } from '../csl-loader';
import { decodeHtmlCharacterReferences } from '../html-entities';
import { LinkFinder } from '../markdown/link-finder';
import { parseFrontmatter } from '../frontmatter';
import { escapeRegex } from '../frontmatter-settings';
import { citationKeysAsExported, missingKeyNoteLines } from '../md-to-docx';
import { getOutputBasePath } from '../output-conflicts';
import { fileEntryDisplayName, getAccessLinksForEntry, getFileEntriesForEntry, resolveFileEntryPath } from '../lsp/citekey-language';

/** A .bib file's path and text */
export interface PreviewBibliographyFile {
  path: string;
  text: string;
}

/** The commands a popup offers on the bibliography and attachments, as links
 *  to the extension's URI handler (see bibliographyActionUri): the markdown
 *  preview opens no command: link, and passes vscode: links on to VS Code.
 *  Where the window can't do a command, as reveal a file in the OS of a
 *  remote machine, the extension leaves it out here. The popup offers no
 *  Zotero sync or push: they act on the whole .bib file, which a link
 *  under one citation's entries would belie; the Bibliography menu has them. */
export interface PreviewBibliographyActions {
  /** The extension's URI, as 'vscode://jbearak.manuscript-markdown' */
  uriBase: string;
  /** The reveal command's label on this OS, where the window can reveal a
   *  file, for each file an entry's `file` field attaches */
  revealLabel?: string;
}

/** The URI handler's actions: open the bibliography, open or reveal an attachment */
export type BibliographyAction = 'reveal' | 'open';

/** The link to `action` on the file at `filePath` */
export function bibliographyActionUri(uriBase: string, action: BibliographyAction, filePath: string): string {
  return uriBase + '/bibliography/' + action + '?path=' + encodeURIComponent(filePath);
}

/** What the extension gives the preview to find a document's citations */
export interface PreviewCitationOptions {
  /** Whether the page is for readers, as HTML export's, whose popups show
   *  no keys nor the author's files */
  forReaders?: boolean;
  /** The .bib file's commands each popup offers; none where omitted */
  bibliographyActions?: PreviewBibliographyActions;
  /** Whether an entry's attached file is there, for its popup; by default,
   *  asked of the disk, which the render waits for (see attachment-checks.ts) */
  attachmentThere?: (path: string) => boolean;
  /** Where downloaded CSL styles are kept, which export looks in too */
  cslCacheDir?: string;
  /** The workspace folder a `bibliography:` path may be relative to */
  workspaceRoot?: (docPath: string) => string | undefined;
  /** Reads the .bib file of the document at `docPath`; by default, as
   *  export finds it (see readBibliographyFile) */
  readBibliography?: (docPath: string, bibliography: string | undefined, workspaceRoot: string | undefined) => PreviewBibliographyFile | undefined;
  /** The entries of the .bib file `readBibliography` gives, for a page for
   *  readers, where they've been read already */
  entries?: Map<string, BibtexEntry>;
  /** Whether a note only deleted text refers to cites nothing, for a page
   *  with its changes accepted */
  acceptChanges?: boolean;
  /** Given each .bib and .csl file the citations of the document at
   *  `docPath` may come from, there or not, on each render, so the extension
   *  can tell which changes to files to render again for. Not the files its
   *  entries attach, which attachmentThere is asked of. */
  onFile?: (path: string, docPath: string) => void;
}

/** A document's citations as the preview shows them */
export interface PreviewCitations {
  entries: Map<string, BibtexEntry>;
  engine?: CiteprocEngine;
  /** The .bib file, where the document has one */
  bibPath?: string;
  /** Its link, without the line fragment */
  bibHref?: string;
  /** The document's folder, which a link's href is relative to */
  docDir?: string;
  /** Whether the page is for readers (see PreviewCitationOptions) */
  forReaders: boolean;
  /** The .bib file's commands each popup offers */
  actions?: PreviewBibliographyActions;
  /** Whether an entry's attached file is there (see PreviewCitationOptions) */
  attachmentThere?: (path: string) => boolean;
  /** Each key's line in the .bib file, from 1 */
  keyLines: Map<string, number>;
  /** Each registered key's bibliography entry, as HTML (see bibliographyShown) */
  entryHtml: Map<string, string>;
  /** The bibliography's entries, as export writes them, or none. Like
   *  `entryHtml`, made when first read, as citeproc's work is the most of a
   *  parse's and a parse for the editor's outline and folding shows none */
  bibliography: Array<{ keys: string[]; html: string }>;
  /** Whether the document may hold a citation, so the bibliography may show
   *  something: false only where nothing was read (see previewCitations) */
  mayCite: boolean;
  /** Whether export's pre-scan could read the document. Where it couldn't,
   *  the citations show as written, and the bibliography shows nothing. */
  readable: boolean;
  /** The keys export notes as missing after the bibliography, in order:
   *  read when first asked for, as export's pre-scan, which gives them,
   *  parses the whole document, and a parse for the editor's outline and
   *  folding needs none */
  missingKeys: string[];
  /** What the engine shows of `cluster` (see citationShown), kept while the
   *  engine has the same keys registered */
  shown(cluster: CitationCluster): CitationShown;
  /** Whether the bibliography's paragraphs have a hanging indent */
  hangingIndent: boolean;
  /** The lines of the source, from 0, of the missing-key notes export
   *  strips, which the preview shows none of (see missingKeyNoteLines) */
  noteLines: Set<number>;
}

/** Where the .bib file of the document at `docPath` may be, as export looks
 *  for it (see resolveDocumentBibliography): the frontmatter's candidates,
 *  then the file of the document's name */
function bibliographyPaths(docPath: string, bibliography: string | undefined, workspaceRoot: string | undefined): string[] {
  const candidates = bibliography ? bibliographyCandidatePaths(bibliography, dirname(docPath), workspaceRoot) : [];
  return [...candidates, getOutputBasePath(docPath) + '.bib'];
}

/** The .bib file of the document at `docPath`, the first that's there (see
 *  bibliographyPaths), read from disk */
export function readBibliographyFile(docPath: string, bibliography: string | undefined, workspaceRoot: string | undefined): PreviewBibliographyFile | undefined {
  for (const path of bibliographyPaths(docPath, bibliography, workspaceRoot)) {
    // Not one on another machine, whose read would connect to it
    if (isForeignNetworkPath(path, docPath) || !existsSync(path)) continue;
    const text = readCached(path);
    if (text !== undefined) return { path, text };
  }
  return undefined;
}

// How many of each the caches below keep, the last used
const CACHE_SIZE = 4;

// The text of each file read, by its path, while its modification time and size are the same
const fileCache = new Map<string, { mtimeMs: number; size: number; text: string }>();

function readCached(path: string): string | undefined {
  try {
    const stat = statSync(path);
    const cached = fileCache.get(path);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      // Last used last, as remember keeps its caches
      fileCache.delete(path);
      fileCache.set(path, cached);
      return cached.text;
    }
    const text = readRegularFileSync(path, MAX_BIBLIOGRAPHY_BYTES).toString('utf8');
    fileCache.delete(path);
    fileCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, text });
    // As many as the other caches keep, so the text of every .bib file a
    // preview has read isn't kept for the session
    if (fileCache.size > CACHE_SIZE) fileCache.delete(fileCache.keys().next().value!);
    return text;
  } catch {
    return undefined;
  }
}

// The entries of the last .bib files read, and each key's line, by the
// file's path, so a file read again has its old text's entries let go of
const parsedCache = new LruCache<string, { text: string; entries: Map<string, BibtexEntry>; keyLines: Map<string, number> }>(CACHE_SIZE);

/** An engine, kept from one render of a document to the next: one that
 *  registers the same keys shows what the last did, and one that registers
 *  others what a new engine would (see CiteprocEngine). A reference manager
 *  writes a .bib file whole when any entry in it changes, so an engine
 *  outlives the file's text: it's kept while each entry it has read is the
 *  same in the file's new text. */
interface KeptEngine {
  engine: CiteprocEngine;
  /** All it has read of the .bib file: the entry of each key the document has
   *  cited. The engine must read entries from here alone, or it could show
   *  what the file no longer says. They're copies, as an entry's text is a
   *  part of its file's, all of which would stay in memory with it. */
  entries: Map<string, BibtexEntry>;
  /** The file's entries, as last read, that these are the same as. Held
   *  weakly, and not by a WeakRef, which keeps what it's made of until the
   *  code running ends. */
  sameIn: WeakSet<Map<string, BibtexEntry>>;
  rendered: EngineRendered;
}
// The last engines used, by the document, the style and the locale. By the
// document, so that of two papers that share a .bib file, each of whose
// previews renders when it changes, neither registers its keys in place of
// the other's.
const engineCache = new LruCache<string, KeptEngine>(CACHE_SIZE);

// What an engine last rendered, for the keys registered with it, in their
// order (a numeric style numbers by it, and the set decides what citeproc
// disambiguates): the bibliography and each citation's field, by what the
// citation holds. An edit that changes no citation renders none again; one
// that cites a new key renders all of them, as any may now read differently.
// A popup's links, which look for files, are made on every render.
interface EngineRendered {
  /** The keys registered, none before the first render's */
  keys?: string;
  bibliography?: Array<{ keys: string[]; html: string }>;
  fields: LruCache<string, { field: CitationShown; chars: number }>;
}
const MAX_FIELDS = 10_000;

/** Nothing rendered yet, for `keys`. An engine survives edits, so this limits
 *  the text of fields edited away too, as a few long fields can outweigh
 *  thousands of short ones. */
function nothingRendered(keys?: string): EngineRendered {
  return { keys, fields: new LruCache(MAX_FIELDS, entry => entry.chars, MAX_DOCUMENT_CITATION_TEXT) };
}

// How many times export's pre-scan has read a document, for tests
let prescans = 0;
export function previewCitationPrescans(): number {
  return prescans;
}

/** What tells one citation's field from another's, its missing keys too: a
 *  .bib file may gain or lose the entry of one export doesn't register, whose
 *  coming or going changes no key registered */
function clusterKey(cluster: CitationCluster, entries: Map<string, BibtexEntry>): string {
  return JSON.stringify([cluster.keys, cluster.modifiers, !!cluster.afterSpace, cluster.keys?.filter(key => !entries.has(key))]);
}

/** How many .bib files' texts and entries, and engines, the preview keeps, for tests */
export function previewCitationCacheSizes(): { files: number; parsed: number; engines: number } {
  return { files: fileCache.size, parsed: parsedCache.size, engines: engineCache.size };
}

/** Forget what was read and made */
export function clearPreviewCitationCaches(): void {
  fileCache.clear();
  parsedCache.clear();
  engineCache.clear();
  forgetStyleFiles();
}

/** Forget what was read of the file at `path`, a .bib or .csl file that was
 *  changed, made or deleted. An engine checks what it has read of a .bib
 *  file itself (see KeptEngine), but of a .csl file only its time and size,
 *  which a change can leave as they were. */
export function previewCitationFileChanged(path: string): void {
  if (!/\.bib$/i.test(path)) return clearPreviewCitationCaches();
  fileCache.clear();
  parsedCache.clear();
}

function parsedBibliography({ path, text }: PreviewBibliographyFile): { entries: Map<string, BibtexEntry>; keyLines: Map<string, number> } {
  const cached = parsedCache.get(path);
  if (cached?.text === text) return cached;
  const { parsed, ranges } = parseBibtexWithRaw(text);
  const keyLines = new Map<string, number>();
  let line = 1;
  let at = 0;
  // The ranges are in the text's order, so each line count goes on from the last
  for (const range of [...ranges].sort((a, b) => a.keyStart - b.keyStart)) {
    for (; at < range.keyStart; at++) {
      if (text[at] === '\n' || (text[at] === '\r' && text[at + 1] !== '\n')) line++;
    }
    // The last, whose entry the parser keeps
    keyLines.set(range.key, line);
  }
  const made = { text, entries: parsed, keyLines };
  parsedCache.set(path, made);
  return made;
}

/** The engine kept by `key`, where each entry it has read is the same in
 *  `entries`, the .bib file's, as text, as TeX and as written, or else one
 *  `make` makes of the entries it's given. None where it makes none, as of a
 *  style not found, which the next render looks for again. */
function keptEngine(key: string, entries: Map<string, BibtexEntry>, make: (read: Map<string, BibtexEntry>) => CiteprocEngine | undefined): KeptEngine | undefined {
  const kept = engineCache.get(key);
  if (kept?.sameIn.has(entries)) return kept;
  const sameIn = new WeakSet([entries]);
  if (kept && [...kept.entries].every(([key, entry]) => isDeepStrictEqual(entry, entries.get(key)))) {
    kept.sameIn = sameIn;
    return kept;
  }
  engineCache.delete(key);
  const read = new Map<string, BibtexEntry>();
  const engine = make(read);
  if (!engine) return undefined;
  const made = { engine, entries: read, sameIn, rendered: nothingRendered() };
  engineCache.set(key, made);
  return made;
}

/** Give `kept` the entries of `keys`, before its engine is asked for one */
function readEntries(kept: KeptEngine, keys: string[], entries: Map<string, BibtexEntry>): void {
  for (const key of keys) {
    const entry = kept.entries.has(key) ? undefined : entries.get(key);
    if (entry) kept.entries.set(key, structuredClone(entry));
  }
}

/** `path` as an href from `fromDir`: each segment URI-encoded, joined by / */
function relativeHref(fromDir: string, path: string): string {
  return relative(fromDir, path).split(sep).map(encodeURIComponent).join('/');
}

/**
 * The citations of the document whose source, its line ends as \n, is
 * `source`, at `docPath`, as export shows them. Without a path, as of a
 * document not saved, the document has no .bib file, as export finds none.
 */
export function previewCitations(
  source: string,
  docPath: string | undefined,
  options: PreviewCitationOptions,
): PreviewCitations {
  // Every citation, and every note of a missing key, holds an @: a
  // document with none has nothing to show, and the preview reads it no
  // further. Embedded Markdown is already part of the source.
  const none = (noteLines: Set<number>): PreviewCitations =>
    ({ forReaders: false, entries: new Map(), keyLines: new Map(), entryHtml: new Map(), bibliography: [], mayCite: false, readable: true, missingKeys: [], hangingIndent: true, noteLines, shown: cluster => citationShown(cluster, new Map()) });
  if (!source.includes('@')) return none(new Set());
  const { metadata, body } = parseFrontmatter(source);
  const frontmatterLines = (source.slice(0, source.length - body.length).match(/\n/g) ?? []).length;
  const noteLines = new Set([...missingKeyNoteLines(body) ?? []].map(line => line + frontmatterLines));
  // A citation is in brackets, its @ after the [: a document with none, as
  // one whose only @ is an email address's, has no .bib file to read
  const bracket = source.indexOf('[');
  if (bracket < 0 || source.indexOf('@', bracket) < 0) return none(noteLines);
  const workspaceRoot = docPath ? options.workspaceRoot?.(docPath) : undefined;
  if (docPath && options.onFile) {
    for (const path of bibliographyPaths(docPath, metadata.bibliography, workspaceRoot)) options.onFile(path, docPath);
    // Not of the style where none is named, which is bundled
    if (metadata.csl) for (const path of citationStyleFiles(metadata.csl, { sourceDir: dirname(docPath), cslCacheDir: options.cslCacheDir })) options.onFile(path, docPath);
  }
  const file = docPath ? (options.readBibliography ?? readBibliographyFile)(docPath, metadata.bibliography, workspaceRoot) : undefined;
  // Without each key's line, which only the preview's popups show
  const { entries, keyLines } = file && options.entries ? { entries: options.entries, keyLines: new Map<string, number>() }
    : file ? parsedBibliography(file) : { entries: new Map<string, BibtexEntry>(), keyLines: new Map<string, number>() };
  // As export: a style only where there's a .bib file, APA where the
  // frontmatter names none and it has entries
  const styleName = file ? citationStyleName(metadata.csl, entries) : undefined;
  // Export's pre-scan, made when the bibliography or a citation is first
  // rendered. Where it can't read the document, the citations aren't
  // `readable`: nothing is cited or missing, so the bibliography shows
  // nothing, and each citation shows as written.
  let scanned: { citedKeys: string[]; missingKeys: string[]; readable: boolean } | undefined;
  const scan = () => {
    if (scanned) return scanned;
    prescans++;
    try {
      scanned = { ...citationKeysAsExported(source, entries, options.acceptChanges), readable: true };
    } catch {
      scanned = { citedKeys: [], missingKeys: [], readable: false };
    }
    return scanned;
  };
  // The engine, which reads the style, made when a citation of an entry first
  // needs it: a document that cites none, as one whose only @ is an email
  // address's, makes none
  let engineKey: string | undefined;
  let noEngine = !file || !styleName;
  // Looked for again at each citation, as another render, of a .bib file
  // changed since, may have put another in its place
  const documentEngine = (): KeptEngine | undefined => {
    if (noEngine) return undefined;
    const lookup = { sourceDir: docPath ? dirname(docPath) : undefined, cslCacheDir: options.cslCacheDir };
    // With the style file's revision, as one outside the workspace, which
    // the extension doesn't watch, may change
    engineKey ??= [docPath ?? '', styleName, metadata.locale ?? '', options.cslCacheDir ?? '', citationStyleRevision(styleName!, lookup)].join('\0');
    const kept = keptEngine(engineKey, entries, read => createCitationEngineLocal(read, styleName!, metadata.locale, lookup, []).engine);
    noEngine = !kept;
    return kept;
  };
  // The engine with this document's keys registered: again where the render
  // before had other keys
  let registered: string | undefined;
  const registeredEngine = (): KeptEngine | undefined => {
    const kept = documentEngine();
    if (kept && kept.rendered.keys !== (registered ??= JSON.stringify(scan().citedKeys))) {
      readEntries(kept, scan().citedKeys, entries);
      kept.engine.updateItems(scan().citedKeys);
      kept.rendered = nothingRendered(registered);
    }
    return kept;
  };
  let shown: { bibliography: Array<{ keys: string[]; html: string }>; entryHtml: Map<string, string> } | undefined;
  const bibliographyMade = () => {
    if (shown) return shown;
    const kept = scan().citedKeys.length > 0 ? registeredEngine() : undefined;
    const bibliography = kept
      ? kept.rendered.bibliography ??= bibliographyShown(kept.engine) ?? []
      : [];
    const entryHtml = new Map<string, string>();
    for (const entry of bibliography) for (const key of entry.keys) entryHtml.set(key, entry.html);
    return shown = { bibliography, entryHtml };
  };
  const clusterShown = (cluster: CitationCluster): CitationShown => {
    // The engine only for an entry the .bib file has, as it is made on first use
    const kept = cluster.keys?.some(key => entries.has(key)) ? registeredEngine() : undefined;
    if (!kept) return citationShown(cluster, entries);
    const { rendered } = kept;
    const key = clusterKey(cluster, entries);
    const cached = rendered.fields.get(key);
    if (cached) return cached.field;
    // Its entries too, as export may not have registered them. And the field
    // keeps the entries it's given in memory, so not the file's.
    readEntries(kept, cluster.keys!, entries);
    const field = citationShown(cluster, kept.entries, kept.engine);
    const chars = key.length + (field.fieldHtml?.length ?? 0) + (field.missingText?.length ?? 0);
    if (chars <= MAX_DOCUMENT_CITATION_TEXT) rendered.fields.set(key, { field, chars });
    return field;
  };
  return {
    entries,
    get engine() { return registeredEngine()?.engine; },
    bibPath: file?.path,
    bibHref: file && docPath ? fileHref(dirname(docPath), file.path, options.bibliographyActions) : undefined,
    docDir: docPath ? dirname(docPath) : undefined,
    forReaders: !!options.forReaders,
    actions: options.bibliographyActions,
    attachmentThere: options.attachmentThere,
    keyLines,
    get entryHtml() { return bibliographyMade().entryHtml; },
    get bibliography() { return bibliographyMade().bibliography; },
    mayCite: true,
    get readable() { return scan().readable; },
    get missingKeys() { return scan().missingKeys; },
    hangingIndent: metadata.bibliographyHangingIndent !== false,
    noteLines,
    shown: clusterShown,
  };
}

/** Text as an HTML attribute's value, in double quotes */
function escapeHtmlAttr(text: string): string {
  return escapeHtmlText(text).split('"').join('&quot;');
}

/** An entry's HTML inline, as in a popup in a paragraph: a div would end
 *  the paragraph. bibliographyEntryAsShown has put a line break or a tab
 *  where each of its divs ended a line. */
function inline(html: string): string {
  return html.replace(/<\/?div\b[^>]*>/gi, '');
}

/** An entry's author, year and title as the .bib file gives them */
function recordText(entry: BibtexEntry): string | undefined {
  const field = (name: string) => entry.fields.get(name)?.replace(/\s+/g, ' ').trim();
  const who = field('author') ?? field('editor') ?? field('institution');
  const year = field('year') ?? field('date');
  const title = field('title');
  return [who && (year ? who + ' (' + year + ')' : who) || year, title].filter(Boolean).join('. ') || undefined;
}

// After an extension host restart an existing preview still intercepts
// relative links, but its openLink messages go unanswered. VS Code routes
// extension URIs directly to the newly registered handler.
function fileHref(fromDir: string, path: string, actions: PreviewBibliographyActions | undefined): string {
  return actions
    ? bibliographyActionUri(actions.uriBase, 'open', path)
    : relativeHref(fromDir, path);
}

/** A link in a popup, as a span the preview script makes a link */
function linkSpan(className: string, href: string, title: string, label: string): string {
  return '<span class="' + className + '" data-href="' + escapeHtmlAttr(href) + '" title="' + escapeHtmlAttr(title) + '">' + escapeHtmlText(label) + '</span>';
}

/** The same links as the editor's hover (server.ts formatBibEntryHover).
 *  Short access links follow the last Open file action and its optional
 *  reveal action. Without an openable file they get a row and full labels. */
function entryLinksHtml(entry: BibtexEntry, citations: PreviewCitations): string {
  let lastOpenable = -1;
  const files = citations.bibPath && citations.docDir !== undefined ? getFileEntriesForEntry(entry).map((file, index) => {
    const absPath = resolveFileEntryPath(file.filePath, dirname(citations.bibPath!));
    const reveal = citations.actions?.revealLabel;
    const name = escapeHtmlText(fileEntryDisplayName(file)) + ' — ';
    // Not looked for on another machine, which looking would connect to
    if (isForeignNetworkPath(absPath, citations.bibPath)) return name + 'on another machine';
    // Neither link would work for a file that isn't there
    if (!(citations.attachmentThere ?? existsSync)(absPath)) return name + 'not found';
    lastOpenable = index;
    return name
      + linkSpan('manuscript-markdown-citation-link', fileHref(citations.docDir!, absPath, citations.actions), 'Open ' + absPath, 'Open file')
      + (reveal ? ' · ' + linkSpan('manuscript-markdown-citation-link',
        bibliographyActionUri(citations.actions!.uriBase, 'reveal', absPath), reveal + ': ' + absPath, reveal) : '');
  }) : [];
  const access = getAccessLinksForEntry(entry).map(link =>
    linkSpan('manuscript-markdown-citation-link', link.url, link.url,
      lastOpenable >= 0 ? link.fieldName.toUpperCase() : link.label)).join(' · ');
  if (!access && files.length === 0) return '';
  if (access && lastOpenable >= 0) files[lastOpenable] += ' · ' + access;
  return '<span class="manuscript-markdown-citation-links">'
    + (access && lastOpenable < 0 ? '<span class="manuscript-markdown-citation-access">' + access + '</span>' : '')
    + files.map(row => '<span class="manuscript-markdown-citation-file">' + row + '</span>').join('') + '</span>';
}

const linkFinder = new LinkFinder();
// What may come before a DOI in an address, its letters in either case, as the DOI's own are not
const DOI_ADDRESS = '(?:(?:https?:\\/\\/)?(?:dx\\.)?doi\\.org\\/)?'.replace(/(?<!\\)[a-z]/g, letter => '[' + letter + letter.toUpperCase() + ']');

/** An entry's HTML for a reader: each DOI and URL in it a link, and, on a line
 *  of its own, each the style leaves out. All as text in a link's text, which
 *  can't hold another. */
function readerEntryHtml(html: string, entry: BibtexEntry, inLink: boolean): string {
  // The links it has, in lower case, as a DOI is the same in any
  const has = new Set<string>();
  const link = (href: string, text: string) => {
    has.add(href.toLowerCase());
    return inLink ? escapeHtmlText(text) : '<a href="' + escapeHtmlAttr(href) + '">' + escapeHtmlText(text) + '</a>';
  };
  const doi = bareDoi(entry.fields.get('doi'));
  const url = getAccessLinksForEntry(entry).some(({ fieldName }) => fieldName === 'url') ? bareUrl(entry.fields.get('url')) : undefined;
  const isDoiUrl = !!doi && !!url && decodeURIComponentSafe(url).toLowerCase().endsWith('doi.org/' + doi.toLowerCase());
  // As a style writes a DOI's, without encoding again what the .bib file has so
  const doiHref = doi && 'https://doi.org/' + doi.split(/(%[0-9A-Fa-f]{2})/).map((part, i) => i % 2 ? part : encodeURI(part).replace(/[?#]/g, encodeURIComponent)).join('');
  const known = [
    ...doi ? [{ text: doi, href: doiHref!, shown: 'https://doi.org/' + doi }] : [],
    ...url && !isDoiUrl ? [{ text: url, href: url, shown: url }] : [],
  ];
  // Any other URL in the entry, as in its title
  const otherLinks = (text: string): string => {
    let out = '';
    let at = 0;
    for (const found of linkFinder.match(text) ?? []) {
      if (!/^https?:$/.test(found.schema)) continue;
      out += escapeHtmlText(text.slice(at, found.index)) + link(found.url, found.raw);
      at = found.lastIndex;
    }
    return out + escapeHtmlText(text.slice(at));
  };
  // Its own before any other, as a DOI may hold what ends a URL in text, as a
  // <, and the longest first, as a URL may hold the DOI
  const own = [...known].sort((a, b) => b.text.length - a.text.length);
  const ownRe = own.length ? new RegExp(own.map(({ text }) => (text === doi ? DOI_ADDRESS : '') + escapeRegex(text)).join('|'), 'g') : undefined;
  const linked = (text: string): string => {
    let out = '';
    let at = 0;
    for (const found of ownRe ? text.matchAll(ownRe) : []) {
      const { href } = own.find(({ text }) => found[0].endsWith(text))!;
      out += otherLinks(text.slice(at, found.index)) + link(href, found[0]);
      at = found.index + found[0].length;
    }
    return out + otherLinks(text.slice(at));
  };
  const entryHtml = html.split(/(<[^>]*>)/).map(part => part.startsWith('<') ? part : linked(decodeHtmlCharacterReferences(part))).join('');
  const rest = known.filter(({ href }) => !has.has(href.toLowerCase()));
  return '<span class="manuscript-markdown-citation-entry">' + entryHtml + '</span>'
    + rest.map(({ href, shown }) => '<span class="manuscript-markdown-citation-access">' + link(href, shown) + '</span>').join('');
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The most characters all of a document's citation popups may take. Each
 *  citation holds a copy of each of its entries, so one long entry (a .bib
 *  may be 64 MB) cited thousands of times would write gigabytes; a citation
 *  past it shows no popup */
export const MAX_DOCUMENT_POPUP_CHARS = 16_000_000;

/** What one render's popups share: each key's item, made once, as each
 *  looks for its entry's attached files, apart for a link's text, and the
 *  characters popups may still take (MAX_DOCUMENT_POPUP_CHARS) */
export interface CitationPopups {
  items: Map<string, string>;
  left: number;
  /** The citation text they may still show, as export's (see MAX_DOCUMENT_CITATION_TEXT) */
  text: CitationTextBudget;
}

export function citationPopups(): CitationPopups {
  return { items: new Map(), left: MAX_DOCUMENT_POPUP_CHARS, text: citationTextBudget() };
}

/** The popup of a citation of `keys` (see the module's comment), or none
 *  where it would take more than `popups` has left */
function popupHtml(keys: string[], citations: PreviewCitations, popups: CitationPopups, inLink: boolean): string {
  const bibName = citations.bibPath ? citations.bibPath.split(/[\\/]/).pop()! : undefined;
  const item = (key: string): string => {
    const kept = (citations.forReaders && inLink ? '\0' : '') + key;
    let made = popups.items.get(kept);
    if (made === undefined) {
      made = citations.forReaders ? readerItemHtml(key) : itemHtml(key);
      popups.items.set(kept, made);
    }
    return made;
  };
  // Nothing of a missing one, whose key the text shows
  const readerItemHtml = (key: string): string => {
    const entry = citations.entries.get(key);
    const html = entry && (citations.entryHtml.get(key) ?? escapeHtmlText(recordText(entry) ?? ''));
    return html ? '<span class="manuscript-markdown-citation-item">' + readerEntryHtml(inline(html), entry, inLink) + '</span>' : '';
  };
  const itemHtml = (key: string): string => {
    const entry = citations.entryHtml.get(key);
    const line = citations.keyLines.get(key);
    const found = citations.entries.has(key);
    const text = entry !== undefined
      ? '<span class="manuscript-markdown-citation-entry">' + inline(entry) + '</span>'
      : found
        // No style, or one that lists no entry: the .bib file's record
        ? '<span class="manuscript-markdown-citation-entry">' + escapeHtmlText(recordText(citations.entries.get(key)!) ?? '@' + key) + '</span>'
        : '<span class="manuscript-markdown-citation-entry manuscript-markdown-citation-entry-missing">' + escapeHtmlText(missingKeyNote(key)) + '</span>';
    const source = found && citations.bibHref && line !== undefined
      // A span, not a link, where the citation is, which may be in a link's
      // text, where a link would end that link; the preview script makes
      // it a link in the popup it shows, outside the text
      ? '<span class="manuscript-markdown-citation-source" data-href="' + escapeHtmlAttr(citations.bibHref + '#L' + line) + '" title="'
        + escapeHtmlAttr('Open ' + citations.bibPath + ' at line ' + line) + '">@' + escapeHtmlText(key) + ' — ' + escapeHtmlText(bibName + ':' + line) + '</span>'
      : '';
    const links = found ? entryLinksHtml(citations.entries.get(key)!, citations) : '';
    return '<span class="manuscript-markdown-citation-item">' + text + source + links + '</span>';
  };
  const items = [...new Set(keys)].map(item).filter(Boolean);
  if (!items.length) return '';
  // Hidden by its attribute in a page for readers, for one that drops its CSS
  const open = '<span class="manuscript-markdown-citation-popup" ' + (citations.forReaders ? 'hidden' : 'aria-hidden="true"') + '>';
  const length = items.reduce((n, html) => n + html.length, open.length + '</span>'.length);
  if (length > popups.left) return '';
  popups.left -= length;
  return open + items.join('') + '</span>';
}

/** A citation's HTML: what the engine shows of it (see citationShown), as
 *  Word shows it, with its popup. `inLink` is whether it's in a link's text. */
export function citationHtml(cluster: CitationCluster, citations: PreviewCitations, popups: CitationPopups = citationPopups(), inLink = false): string {
  const field = popups.text.left === 0 ? citationShown(cluster, citations.entries, undefined, true) : citations.shown(cluster);
  const shown = citationShownWithin(field, popups.text);
  let html = shown.fieldHtml ?? '';
  // Escaped as the host's text renderer escapes text
  if (shown.missingText !== undefined) html += (html ? ' ' : '') + escapeHtmlAttr(shown.missingText);
  const keys = cluster.keys ?? [];
  if (keys.length === 0) return html;
  const popup = popupHtml(keys, citations, popups, inLink);
  // Within reach of the keyboard and a touch, where no script shows the popup
  const focus = citations.forReaders && popup && !inLink ? ' tabindex="0"' : '';
  return '<span class="manuscript-markdown-citation" data-citekeys="' + escapeHtmlAttr(keys.join(' ')) + '"' + focus + '>' + html + popup + '</span>';
}

/** The bibliography's HTML, as export writes it: its entries, where the
 *  engine registered keys, then a note of each missing key. Empty where it
 *  shows nothing. */
export function bibliographyHtml(citations: PreviewCitations): string {
  if (citations.bibliography.length === 0 && citations.missingKeys.length === 0) return '';
  const entries = citations.bibliography.map(entry =>
    '<div class="csl-entry manuscript-markdown-bibliography-entry" data-citekeys="' + escapeHtmlAttr(entry.keys.join(' ')) + '">' + inline(entry.html) + '</div>\n');
  const notes = citations.missingKeys.map(key => '<p class="manuscript-markdown-missing-citation">' + escapeHtmlText(missingKeyNote(key)) + '</p>\n');
  return '<div class="manuscript-markdown-bibliography' + (citations.hangingIndent ? ' manuscript-markdown-bibliography-hanging' : '') + '">\n'
    + entries.join('') + notes.join('') + '</div>\n';
}
