// Implementation note — resolution order for isCslAvailable / isCslAvailableAsync:
// bundled style names → bundled directory → cache directories → file path
// (with sourceDir fallback for relative .csl paths). loadStyle/loadStyleAsync
// follow the same cascade but do not accept a sourceDir option.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'fs';
import { LruCache } from './lru-cache';
import { readRegularFileSync } from './regular-file';
import { isForeignNetworkPath } from './network-path';
import { access } from 'fs/promises';
import { join, isAbsolute, dirname } from 'path';

const VALID_STYLE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const VALID_LOCALE_TAG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

function validateStyleName(name: string): void {
  if (!isAbsolute(name) && !name.endsWith('.csl') && !VALID_STYLE_NAME.test(name)) {
    throw new Error(`Invalid CSL style name: ${name}`);
  }
}

function validateLocaleTag(lang: string): void {
  if (!VALID_LOCALE_TAG.test(lang)) {
    throw new Error(`Invalid CSL locale tag: ${lang}`);
  }
}

/**
 * Resolve the bundled CSL directory.  Works both when running from source
 * (`src/csl-loader.ts` → `src/csl-styles/`) and from the compiled output
 * (`out/csl-loader.js` → `out/csl-styles/` via copy-csl script).
 */
function resolveDir(subdir: string): string {
  // When running via bun test, __dirname is the src/ folder
  const fromSrc = join(__dirname, subdir);
  if (existsSync(fromSrc)) return fromSrc;
  // When running compiled (out/csl-loader.js), go up to project root
  const fromOut = join(dirname(__dirname), 'src', subdir);
  if (existsSync(fromOut)) return fromOut;
  return fromSrc; // fallback
}

const BUNDLED_STYLES_DIR = resolveDir('csl-styles');
const BUNDLED_LOCALES_DIR = resolveDir('csl-locales');

const CSL_STYLES_URL = 'https://raw.githubusercontent.com/citation-style-language/styles-distribution/master/';
const CSL_LOCALES_URL = 'https://raw.githubusercontent.com/citation-style-language/locales/master/';

/** The longest a whole download may take. A phone at 50 KB/s and 1 s a round
 *  trip connects in some 5 s and then gets 1.25 MB, five times the largest
 *  bundled style */
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** A download stopped at its deadline. The message is shown to the user. */
export class DownloadTimeoutError extends Error {}

/** The text at `url`. One deadline covers the headers and the body: a
 *  connection that stalls partway, or trickles, would otherwise hold an
 *  export for minutes, or for as long as bytes came. */
async function downloadText(url: string): Promise<string> {
  const deadline = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: deadline });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } catch (e) {
    if (!deadline.aborted) throw e;
    throw new DownloadTimeoutError(`The download took more than ${DOWNLOAD_TIMEOUT_MS / 1000} seconds and was stopped`, { cause: e });
  }
}

/** The most bytes of a style file read: the largest of the styles shipped
 *  is under a megabyte */
export const MAX_STYLE_FILE_BYTES = 8 * 1_048_576;

// Keep the bundled styles, and at most one maximum-size style's worth
// of others. A local file's revision goes with its text on eviction.
const bundledStyles = new Map<string, string>();
const styleCache = new LruCache<string, { xml: string; revision?: string }>(64, style => Buffer.byteLength(style.xml), MAX_STYLE_FILE_BYTES);
const localeCache = new Map<string, string>();

const ZOTERO_STYLE_PREFIX = 'http://www.zotero.org/styles/';

interface BundledStyleEntry {
  name: string;
  label: string;
  fileName?: string;
  zoteroId?: string;
  aliases?: readonly string[];
}

export interface BundledCslAssets {
  styles: ReadonlyMap<string, string>;
  locales: ReadonlyMap<string, string>;
}

let embeddedAssets: BundledCslAssets | undefined;

/** Register assets embedded by the standalone native CLI build. */
export function registerBundledCslAssets(assets: BundledCslAssets | undefined): void {
  embeddedAssets = assets;
  styleCache.clear();
  bundledStyles.clear();
  localeCache.clear();
}

/**
 * Single source of truth for bundled CSL styles and their public aliases.
 */
const BUNDLED_STYLE_ENTRIES: ReadonlyArray<BundledStyleEntry> = [
  { name: 'apa', label: 'APA (7th edition)' },
  { name: 'bmj', label: 'BMJ' },
  { name: 'chicago-author-date', label: 'Chicago (Author-Date, 18th edition)' },
  {
    name: 'chicago-notes-bibliography',
    label: 'Chicago (Notes and Bibliography, 18th edition)',
    aliases: ['chicago-fullnote-bibliography'],
  },
  {
    name: 'chicago-shortened-notes-bibliography',
    label: 'Chicago (Shortened Notes and Bibliography, 18th edition)',
    aliases: ['chicago-note-bibliography'],
  },
  { name: 'modern-language-association', label: 'MLA (9th edition)' },
  { name: 'ieee', label: 'IEEE' },
  { name: 'nature', label: 'Nature' },
  { name: 'cell', label: 'Cell' },
  { name: 'science', label: 'Science' },
  { name: 'american-medical-association', label: 'AMA (American Medical Association)' },
  { name: 'american-chemical-society', label: 'ACS (American Chemical Society)' },
  { name: 'american-political-science-association', label: 'APSA (American Political Science Association)' },
  { name: 'american-sociological-association', label: 'ASA (American Sociological Association)' },
  { name: 'vancouver', label: 'Vancouver' },
  {
    name: 'nlm',
    label: 'NLM/Vancouver (Citing Medicine)',
    fileName: 'nlm-citation-sequence',
    zoteroId: ZOTERO_STYLE_PREFIX + 'nlm-citation-sequence',
  },
  {
    name: 'nlm-brackets',
    label: 'NLM/Vancouver (Citing Medicine, brackets)',
    fileName: 'nlm-citation-sequence-brackets',
    zoteroId: ZOTERO_STYLE_PREFIX + 'nlm-citation-sequence-brackets',
  },
  { name: 'harvard-cite-them-right', label: 'Harvard (Cite Them Right)' },
  { name: 'american-physics-society', label: 'APS (American Physical Society)' },
  { name: 'elsevier-vancouver', label: 'Elsevier (Vancouver)' },
  { name: 'journal-of-the-royal-statistical-society', label: 'JRSS (Journal of the Royal Statistical Society)' },
  { name: 'perspectives-on-sexual-and-reproductive-health', label: 'Perspectives on Sexual and Reproductive Health' },
  { name: 'pnas', label: 'PNAS (Proceedings of the National Academy of Sciences)' },
];

const BUNDLED_STYLE_BY_NAME = new Map<string, BundledStyleEntry>();
const BUNDLED_STYLE_BY_ZOTERO_ID = new Map<string, BundledStyleEntry>();
for (const entry of BUNDLED_STYLE_ENTRIES) {
  BUNDLED_STYLE_BY_NAME.set(entry.name, entry);
  BUNDLED_STYLE_BY_ZOTERO_ID.set(entry.zoteroId ?? ZOTERO_STYLE_PREFIX + entry.name, entry);
  for (const alias of entry.aliases ?? []) {
    BUNDLED_STYLE_BY_NAME.set(alias, entry);
    BUNDLED_STYLE_BY_ZOTERO_ID.set(ZOTERO_STYLE_PREFIX + alias, entry);
  }
}

function bundledStyleFileName(name: string): string {
  const entry = BUNDLED_STYLE_BY_NAME.get(name);
  return entry?.fileName ?? entry?.name ?? name;
}

function cacheStyle(name: string, xml: string, revision?: string): void {
  if (BUNDLED_STYLE_BY_NAME.has(name)) bundledStyles.set(bundledStyleFileName(name), xml);
  else styleCache.set(name, { xml, revision });
}

/** Forget local and downloaded styles when a style file changes. */
export function forgetStyleFiles(): void {
  styleCache.clear();
}

/** The revision of the .csl file at `path`, its modification time and
 *  size, or '' where there's none to read */
export function styleFileRevision(path: string): string {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.mtimeMs + ':' + stat.size : '';
  } catch {
    return '';
  }
}

/** The cached style for `name`, unless it was read from a file that has
 *  changed since */
function cachedStyle(name: string): string | undefined {
  if (BUNDLED_STYLE_BY_NAME.has(name)) return bundledStyles.get(bundledStyleFileName(name));
  const cached = styleCache.get(name);
  if (cached?.revision !== undefined && styleFileRevision(name) !== cached.revision) {
    styleCache.delete(name);
    return undefined;
  }
  return cached?.xml;
}

/** The style at the file path `name`, read and cached with its revision.
 *  Only a regular file: the path is the document's to say, and /dev/zero
 *  or a FIFO there would never finish reading */
function readStyleFile(name: string): string {
  const revision = styleFileRevision(name);
  // Nor one larger than any style, as a file of any size could be named
  const xml = readRegularFileSync(name, MAX_STYLE_FILE_BYTES).toString('utf-8');
  cacheStyle(name, xml, revision);
  return xml;
}

export function resolveCslCachePath(cacheDir: string, name: string): string {
  const fileName = name.endsWith('.csl') ? name : bundledStyleFileName(name) + '.csl';
  return join(cacheDir, fileName);
}

export function zoteroStyleIdForName(name: string): string {
  if (name.startsWith('http://') || name.startsWith('https://')) return name;
  const entry = BUNDLED_STYLE_BY_NAME.get(name);
  return entry?.zoteroId ?? ZOTERO_STYLE_PREFIX + (entry?.name ?? name);
}

export function publicStyleNameForZoteroId(styleId: string): string {
  const entry = BUNDLED_STYLE_BY_ZOTERO_ID.get(styleId);
  if (entry) return entry.name;
  if (styleId.startsWith(ZOTERO_STYLE_PREFIX)) return styleId.slice(ZOTERO_STYLE_PREFIX.length);
  return styleId;
}

/**
 * List of bundled CSL style short names.
 */
export const BUNDLED_STYLES: readonly string[] = BUNDLED_STYLE_ENTRIES.map(e => e.name);

/**
 * Human-readable display names for each bundled CSL style.
 */
export const BUNDLED_STYLE_LABELS: ReadonlyMap<string, string> = new Map(
  BUNDLED_STYLE_ENTRIES.map(e => [e.name, e.label] as const)
);

/**
 * Lightweight existence check for a CSL style (no XML parsing).
 * Checks bundled styles list, bundled directory, optional cache directories,
 * and file paths.
 */
export function isCslAvailable(
  name: string,
  options?: { cacheDirs?: string[]; sourceDir?: string }
): boolean {
  if (!name) return false;

  // Fast in-memory check against known bundled style names
  if (BUNDLED_STYLE_BY_NAME.has(name)) {
    return true;
  }

  // Check bundled directory or native-binary embedded assets.
  const fileName = bundledStyleFileName(name);
  if (embeddedAssets?.styles.has(fileName) || existsSync(join(BUNDLED_STYLES_DIR, fileName + '.csl'))) {
    return true;
  }

  // Check cache directories
  if (options?.cacheDirs) {
    for (const dir of options.cacheDirs) {
      if (existsSync(join(dir, bundledStyleFileName(name) + '.csl'))) {
        return true;
      }
    }
  }

  // Check as file path (absolute or relative to sourceDir)
  if (isAbsolute(name) || name.endsWith('.csl')) {
    if (existsSync(name)) return true;
    if (options?.sourceDir && !isAbsolute(name)) {
      if (existsSync(join(options.sourceDir, name))) return true;
    }
  }

  return false;
}

/**
 * Async variant of isCslAvailable that avoids blocking the event loop.
 */
export async function isCslAvailableAsync(
  name: string,
  options?: { cacheDirs?: string[]; sourceDir?: string }
): Promise<boolean> {
  if (!name) return false;

  // Fast in-memory check against known bundled style names
  if (BUNDLED_STYLE_BY_NAME.has(name)) {
    return true;
  }

  const fileExists = async (p: string) => {
    try { await access(p); return true; } catch { return false; }
  };

  // Check bundled directory or native-binary embedded assets.
  const fileName = bundledStyleFileName(name);
  if (embeddedAssets?.styles.has(fileName) || await fileExists(join(BUNDLED_STYLES_DIR, fileName + '.csl'))) {
    return true;
  }

  // Check cache directories
  if (options?.cacheDirs) {
    for (const dir of options.cacheDirs) {
      if (await fileExists(join(dir, bundledStyleFileName(name) + '.csl'))) {
        return true;
      }
    }
  }

  // Check as file path (absolute or relative to sourceDir), but not one
  // on another machine, which the language server checks on open
  if (isAbsolute(name) || name.endsWith('.csl')) {
    if (isForeignNetworkPath(name, options?.sourceDir)) return false;
    if (await fileExists(name)) return true;
    if (options?.sourceDir && !isAbsolute(name)) {
      if (await fileExists(join(options.sourceDir, name))) return true;
    }
  }

  return false;
}

/**
 * Load a CSL style XML string by short name or file path (synchronous).
 * - If `name` matches a bundled or previously-downloaded style, loads from disk.
 * - Otherwise, treats `name` as a file path and reads from disk.
 * - Does NOT download. Use `loadStyleAsync` for on-demand downloading.
 */
export function loadStyle(name: string): string {
  validateStyleName(name);
  const cached = cachedStyle(name);
  if (cached) return cached;

  let xml: string;
  // Native binaries use embedded assets; source and extension builds use the bundled directory.
  const fileName = bundledStyleFileName(name);
  const bundledPath = join(BUNDLED_STYLES_DIR, fileName + '.csl');
  const embedded = embeddedAssets?.styles.get(fileName);
  if (embedded) {
    xml = embedded;
  } else if (existsSync(bundledPath)) {
    xml = readRegularFileSync(bundledPath).toString('utf-8');
  } else if (isAbsolute(name) || name.endsWith('.csl')) {
    return readStyleFile(name);
  } else {
    throw new Error(`CSL style not found: ${name}. Use loadStyleAsync() to download from the CSL repository.`);
  }

  cacheStyle(name, xml);
  return xml;
}

/**
 * Load a CSL style XML string by short name or file path.
 * If the style is not bundled, attempts to download it from the
 * CSL styles distribution repository and caches it locally.
 */
export async function loadStyleAsync(name: string, cacheDir?: string): Promise<string> {
  validateStyleName(name);
  // Check memory cache first
  const cached = cachedStyle(name);
  if (cached) return cached;

  // Try loading from disk (bundled or previously-downloaded)
  const fileName = bundledStyleFileName(name);
  const bundledPath = join(BUNDLED_STYLES_DIR, fileName + '.csl');
  const embedded = embeddedAssets?.styles.get(fileName);
  if (embedded) {
    cacheStyle(name, embedded);
    return embedded;
  }
  if (existsSync(bundledPath)) {
    const xml = readRegularFileSync(bundledPath).toString('utf-8');
    cacheStyle(name, xml);
    return xml;
  }

  // If it's an absolute path or .csl file path, read directly
  if (isAbsolute(name) || name.endsWith('.csl')) {
    return readStyleFile(name);
  }

  // One downloaded before, whose memory copy the cache has since let go
  if (cacheDir) {
    const savedPath = join(cacheDir, fileName + '.csl');
    if (existsSync(savedPath)) {
      try {
        const xml = readRegularFileSync(savedPath, MAX_STYLE_FILE_BYTES).toString('utf-8');
        cacheStyle(name, xml);
        return xml;
      } catch {
        // Not a readable style file: download it again
      }
    }
  }

  // Try downloading from the CSL repository
  const url = CSL_STYLES_URL + fileName + '.csl';
  try {
    const xml = await downloadText(url);
    if (!xml.includes('<style') || !xml.includes('xmlns="http://purl.org/net/xbiblio/csl"')) {
      throw new Error('Downloaded content is not a valid CSL style');
    }

    // Cache to writable directory (prefer cacheDir over bundled dir which may be read-only)
    const diskCacheDir = cacheDir ?? BUNDLED_STYLES_DIR;
    try {
      if (!existsSync(diskCacheDir)) {
        mkdirSync(diskCacheDir, { recursive: true });
      }
      writeFileSync(join(diskCacheDir, fileName + '.csl'), xml, 'utf-8');
    } catch {
      // Disk caching is best-effort; memory cache still works
    }

    cacheStyle(name, xml);
    return xml;
  } catch (e) {
    throw new Error(`CSL style "${name}" not found locally and could not be downloaded from ${url}`, { cause: e });
  }
}

/** The short name safe to put in a download URL, cache filename or CLI
 *  command. A path like "../x.csl" would write outside the cache. */
export function cslDownloadName(name: string): string | undefined {
  const stem = name.endsWith('.csl') ? name.slice(0, -4) : name;
  return VALID_STYLE_NAME.test(stem) ? stem : undefined;
}

/**
 * Download a CSL style from the repository and save it to `targetDir`.
 * Returns the XML string on success, or throws on failure.
 */
export async function downloadStyle(name: string, targetDir: string, options?: { overwrite?: boolean }): Promise<string> {
  const stem = cslDownloadName(name);
  if (!stem) {
    throw new Error(`Invalid CSL style name: ${name}`);
  }
  const fileName = bundledStyleFileName(stem);
  const url = CSL_STYLES_URL + fileName + '.csl';
  const xml = await downloadText(url);
  if (!xml.includes('<style') || !xml.includes('xmlns="http://purl.org/net/xbiblio/csl"')) {
    throw new Error('Downloaded content is not a valid CSL style');
  }

  // Save to target directory
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }
  writeFileSync(join(targetDir, fileName + '.csl'), xml, { flag: options?.overwrite === false ? 'wx' : 'w' });

  // Also cache in memory
  cacheStyle(name, xml);
  return xml;
}

/**
 * Load a CSL locale XML string by language tag (e.g., "en-US").
 * Falls back to en-US if the requested locale is not available.
 */
export function loadLocale(lang: string): string {
  validateLocaleTag(lang);
  const cached = localeCache.get(lang);
  if (cached) return cached;

  const filename = `locales-${lang}.xml`;
  const localePath = join(BUNDLED_LOCALES_DIR, filename);
  const embedded = embeddedAssets?.locales.get(lang);
  if (embedded) {
    localeCache.set(lang, embedded);
    return embedded;
  }
  if (existsSync(localePath)) {
    const xml = readFileSync(localePath, 'utf-8');
    localeCache.set(lang, xml);
    return xml;
  }

  // Fall back to en-US
  if (lang !== 'en-US') {
    return loadLocale('en-US');
  }
  throw new Error(`CSL locale not found: ${lang}`);
}

/**
 * Load a CSL locale, downloading if not available locally.
 */
export async function loadLocaleAsync(lang: string): Promise<string> {
  validateLocaleTag(lang);
  const cached = localeCache.get(lang);
  if (cached) return cached;

  const filename = `locales-${lang}.xml`;
  const localePath = join(BUNDLED_LOCALES_DIR, filename);
  const embedded = embeddedAssets?.locales.get(lang);
  if (embedded) {
    localeCache.set(lang, embedded);
    return embedded;
  }
  if (existsSync(localePath)) {
    const xml = readFileSync(localePath, 'utf-8');
    localeCache.set(lang, xml);
    return xml;
  }

  // Try downloading
  const url = CSL_LOCALES_URL + filename;
  try {
    const xml = await downloadText(url);
    if (!xml.includes('xmlns="http://purl.org/net/xbiblio/csl"')) {
      throw new Error('Downloaded content is not a valid CSL locale');
    }

    // Cache to disk
    try {
      if (!existsSync(BUNDLED_LOCALES_DIR)) {
        mkdirSync(BUNDLED_LOCALES_DIR, { recursive: true });
      }
      writeFileSync(localePath, xml, 'utf-8');
    } catch { /* best-effort */ }

    localeCache.set(lang, xml);
    return xml;
  } catch {
    // Fall back to en-US
    if (lang !== 'en-US') {
      return loadLocaleAsync('en-US');
    }
    throw new Error(`CSL locale not found and could not be downloaded: ${lang}`);
  }
}
