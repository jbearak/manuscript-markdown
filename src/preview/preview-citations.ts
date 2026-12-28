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

import { existsSync, statSync } from 'fs';
import { LruCache } from '../lru-cache';
import { isForeignNetworkPath } from '../network-path';
import { readRegularFileSync } from '../regular-file';
import { dirname, relative, sep } from 'path';
import { parseBibtexWithRaw, type BibtexEntry } from '../bibtex-parser';
import { bibliographyCandidatePaths, MAX_BIBLIOGRAPHY_BYTES } from '../bibliography-paths';
import {
  bibliographyShown, citationShown, citationShownWithin, citationStyleFiles, citationStyleName, citationStyleRevision, citationTextBudget, createCitationEngineLocal, escapeHtmlText, MAX_DOCUMENT_CITATION_TEXT, missingKeyNote,
  type CitationCluster, type CitationShown, type CitationTextBudget, type CiteprocEngine,
} from '../citation-engine';
import { forgetStyleFiles } from '../csl-loader';
import { parseFrontmatter } from '../frontmatter';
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
  /** false for a page with no popups, as HTML export's, which would hold
   *  the paths of the author's files */
  popups?: boolean;
  /** The .bib file's commands each popup offers; none where omitted */
  bibliographyActions?: PreviewBibliographyActions;
  /** Where downloaded CSL styles are kept, which export looks in too */
  cslCacheDir?: string;
  /** The workspace folder a `bibliography:` path may be relative to */
  workspaceRoot?: (docPath: string) => string | undefined;
  /** Reads the .bib file of the document at `docPath`; by default, as
   *  export finds it (see readBibliographyFile) */
  readBibliography?: (docPath: string, bibliography: string | undefined, workspaceRoot: string | undefined) => PreviewBibliographyFile | undefined;
  /** The entries of the .bib file `readBibliography` gives, for a page with no
   *  popups, where they've been read already */
  entries?: Map<string, BibtexEntry>;
  /** Given each .bib and .csl file the citations of the document at
   *  `docPath` may come from, and each file a cited entry attaches, there or
   *  not, on each render, so the extension can tell which changes to files to
   *  render again for */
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
  /** Given each file a cited entry attaches (see PreviewCitationOptions) */
  onFile?: (path: string) => void;
  /** Whether each citation holds a popup */
  popups: boolean;
  /** The .bib file's commands each popup offers */
  actions?: PreviewBibliographyActions;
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

// The last .bib texts read, with their entries and each key's line
const parsedCache = new Map<string, { entries: Map<string, BibtexEntry>; keyLines: Map<string, number> }>();
// The engines made, by the .bib text, the style and the locale. Each render
// registers its keys with one already made, which shows what a new one would
// (see CiteprocEngine), and keeps what it rendered where they're the same.
const engineCache = new Map<string, { engine?: CiteprocEngine }>();

// What each engine last rendered, for the keys registered with it, in their
// order (a numeric style numbers by it, and the set decides what citeproc
// disambiguates): the bibliography and each citation's field, by what the
// citation holds. An edit that changes no citation renders none again; one
// that cites a new key renders all of them, as any may now read differently.
// A popup's links, which look for files, are made on every render.
interface EngineRendered {
  keys: string;
  bibliography?: Array<{ keys: string[]; html: string }>;
  fields: LruCache<string, { field: CitationShown; chars: number }>;
}
const renderedCache = new WeakMap<CiteprocEngine, EngineRendered>();
const MAX_FIELDS = 10_000;

// How many times export's pre-scan has read a document, for tests
let prescans = 0;
export function previewCitationPrescans(): number {
  return prescans;
}

/** What tells one citation's field from another's */
function clusterKey(cluster: CitationCluster): string {
  return JSON.stringify([cluster.keys, cluster.modifiers, !!cluster.afterSpace]);
}

function remember<T>(cache: Map<string, T>, key: string, make: () => T): T {
  const cached = cache.get(key);
  if (cached !== undefined) {
    // Last used last
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const made = make();
  cache.set(key, made);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return made;
}

/** How many .bib texts and engines the preview keeps, for tests */
export function previewCitationCacheSizes(): { files: number; engines: number } {
  return { files: fileCache.size, engines: engineCache.size };
}

/** Forget what was read and made, as when a .bib or .csl file changes */
export function clearPreviewCitationCaches(): void {
  fileCache.clear();
  parsedCache.clear();
  engineCache.clear();
  forgetStyleFiles();
}

function parsedBibliography(text: string): { entries: Map<string, BibtexEntry>; keyLines: Map<string, number> } {
  return remember(parsedCache, text, () => {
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
    return { entries: parsed, keyLines };
  });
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
    ({ popups: false, entries: new Map(), keyLines: new Map(), entryHtml: new Map(), bibliography: [], mayCite: false, readable: true, missingKeys: [], hangingIndent: true, noteLines, shown: cluster => citationShown(cluster, new Map()) });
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
  // Without each key's line, which only a popup shows
  const { entries, keyLines } = file && options.entries ? { entries: options.entries, keyLines: new Map<string, number>() }
    : file ? parsedBibliography(file.text) : { entries: new Map<string, BibtexEntry>(), keyLines: new Map<string, number>() };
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
      scanned = { ...citationKeysAsExported(source, entries), readable: true };
    } catch {
      scanned = { citedKeys: [], missingKeys: [], readable: false };
    }
    return scanned;
  };
  // The engine, which reads the style, made when a citation of an entry first
  // needs it: a document that cites none, as one whose only @ is an email
  // address's, makes none
  let engine: CiteprocEngine | undefined;
  let engineMade = false;
  const makeEngine = (): CiteprocEngine | undefined => {
    if (engineMade) return engine;
    engineMade = true;
    if (!file || !styleName) return undefined;
    const sourceDir = docPath ? dirname(docPath) : undefined;
    const lookup = { sourceDir, cslCacheDir: options.cslCacheDir };
    // With the style file's revision, as one outside the workspace, which
    // the extension doesn't watch, may change
    const key = [file.text, styleName, metadata.locale ?? '', sourceDir ?? '', options.cslCacheDir ?? '', citationStyleRevision(styleName, lookup)].join('\0');
    engine = remember(engineCache, key,
      () => ({ engine: createCitationEngineLocal(entries, styleName, metadata.locale, lookup, []).engine })).engine;
    // A style not found is looked for again on the next render, as it may be there by then
    if (!engine) engineCache.delete(key);
    return engine;
  };
  // The engine with this document's keys registered: again where it, which
  // may be one made before, or another document's, last had other keys
  let registered: string | undefined;
  const registeredEngine = (): CiteprocEngine | undefined => {
    const made = makeEngine();
    if (made) {
      const keys = registered ??= JSON.stringify(scan().citedKeys);
      if (renderedCache.get(made)?.keys !== keys) {
        made.updateItems(scan().citedKeys);
        // An engine survives edits. Limit the text of fields edited away
        // too, as a few long fields can outweigh thousands of short ones.
        renderedCache.set(made, { keys, fields: new LruCache(MAX_FIELDS, entry => entry.chars, MAX_DOCUMENT_CITATION_TEXT) });
      }
    }
    return made;
  };
  let shown: { bibliography: Array<{ keys: string[]; html: string }>; entryHtml: Map<string, string> } | undefined;
  const bibliographyMade = () => {
    if (shown) return shown;
    const bibliographyEngine = scan().citedKeys.length > 0 ? registeredEngine() : undefined;
    const rendered = bibliographyEngine && renderedCache.get(bibliographyEngine);
    const bibliography = rendered
      ? rendered.bibliography ??= bibliographyShown(bibliographyEngine) ?? []
      : [];
    const entryHtml = new Map<string, string>();
    for (const entry of bibliography) for (const key of entry.keys) entryHtml.set(key, entry.html);
    return shown = { bibliography, entryHtml };
  };
  const clusterShown = (cluster: CitationCluster): CitationShown => {
    // The engine only for an entry the .bib file has, as it is made on first use
    const clusterEngine = cluster.keys?.some(key => entries.has(key)) ? registeredEngine() : undefined;
    const rendered = clusterEngine && renderedCache.get(clusterEngine);
    if (!rendered) return citationShown(cluster, entries, clusterEngine);
    const key = clusterKey(cluster);
    const cached = rendered.fields.get(key);
    if (cached) return cached.field;
    const field = citationShown(cluster, entries, clusterEngine);
    const chars = key.length + (field.fieldHtml?.length ?? 0) + (field.missingText?.length ?? 0);
    if (chars <= MAX_DOCUMENT_CITATION_TEXT) rendered.fields.set(key, { field, chars });
    return field;
  };
  return {
    entries,
    get engine() { return registeredEngine(); },
    bibPath: file?.path,
    bibHref: file && docPath ? fileHref(dirname(docPath), file.path, options.bibliographyActions) : undefined,
    docDir: docPath ? dirname(docPath) : undefined,
    onFile: docPath ? path => options.onFile?.(path, docPath) : undefined,
    popups: options.popups !== false,
    actions: options.bibliographyActions,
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
function recordText(entry: BibtexEntry): string {
  const field = (name: string) => entry.fields.get(name)?.replace(/\s+/g, ' ').trim();
  const who = field('author') ?? field('editor') ?? field('institution');
  const year = field('year') ?? field('date');
  const title = field('title');
  return [who && (year ? who + ' (' + year + ')' : who) || year, title].filter(Boolean).join('. ') || '@' + entry.key;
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
    citations.onFile?.(absPath);
    const reveal = citations.actions?.revealLabel;
    const name = escapeHtmlText(fileEntryDisplayName(file)) + ' — ';
    // Not looked for on another machine, which looking would connect to
    if (isForeignNetworkPath(absPath, citations.bibPath)) return name + 'on another machine';
    // Neither link would work for a file that isn't there
    if (!existsSync(absPath)) return name + 'not found';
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

/** The most characters all of a document's citation popups may take. Each
 *  citation holds a copy of each of its entries, so one long entry (a .bib
 *  may be 64 MB) cited thousands of times would write gigabytes; a citation
 *  past it shows no popup */
export const MAX_DOCUMENT_POPUP_CHARS = 16_000_000;

/** What one render's popups share: each key's item, made once, as each
 *  looks for its entry's attached files, and the characters popups may
 *  still take (MAX_DOCUMENT_POPUP_CHARS) */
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
function popupHtml(keys: string[], citations: PreviewCitations, popups: CitationPopups): string {
  const bibName = citations.bibPath ? citations.bibPath.split(/[\\/]/).pop()! : undefined;
  const item = (key: string): string => {
    let made = popups.items.get(key);
    if (made === undefined) {
      made = itemHtml(key);
      popups.items.set(key, made);
    }
    return made;
  };
  const itemHtml = (key: string): string => {
    const entry = citations.entryHtml.get(key);
    const line = citations.keyLines.get(key);
    const found = citations.entries.has(key);
    const text = entry !== undefined
      ? '<span class="manuscript-markdown-citation-entry">' + inline(entry) + '</span>'
      : found
        // No style, or one that lists no entry: the .bib file's record
        ? '<span class="manuscript-markdown-citation-entry">' + escapeHtmlText(recordText(citations.entries.get(key)!)) + '</span>'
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
  const items = [...new Set(keys)].map(item);
  const open = '<span class="manuscript-markdown-citation-popup" aria-hidden="true">';
  const length = items.reduce((n, html) => n + html.length, open.length + '</span>'.length);
  if (length > popups.left) return '';
  popups.left -= length;
  return open + items.join('') + '</span>';
}

/** A citation's HTML: what the engine shows of it (see citationShown), as
 *  Word shows it, with its popup */
export function citationHtml(cluster: CitationCluster, citations: PreviewCitations, popups: CitationPopups = citationPopups()): string {
  const field = popups.text.left === 0 ? citationShown(cluster, citations.entries, undefined, true) : citations.shown(cluster);
  const shown = citationShownWithin(field, popups.text);
  let html = shown.fieldHtml ?? '';
  // Escaped as the host's text renderer escapes text
  if (shown.missingText !== undefined) html += (html ? ' ' : '') + escapeHtmlAttr(shown.missingText);
  const keys = cluster.keys ?? [];
  if (keys.length === 0) return html;
  return '<span class="manuscript-markdown-citation" data-citekeys="' + escapeHtmlAttr(keys.join(' ')) + '">' + html + (citations.popups ? popupHtml(keys, citations, popups) : '') + '</span>';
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
