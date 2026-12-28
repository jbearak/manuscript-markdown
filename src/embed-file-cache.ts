// The files embeds read in VS Code, cached between renders of a preview and
// export. Apart from extension.ts so its limits can be tested without VS Code.
import * as fs from 'fs';
import * as path from 'path';
import { fileIdentity, MARKDOWN_FILE_RE, type EmbedResolver } from './embed-preprocess';
import type { ProjectFiles } from './project-files';
import type { RdsJson, RdsPart } from './rds-values';
import { readRegularFileSync } from './regular-file';
import { committedLater } from './git-times';
import type { NamedFiles } from './named-files';

const EMBED_STAT_TTL_MS = 1500; // skip re-stat within this window

const tooLarge = (absolutePath: string) => Object.assign(new Error('Embedded file is larger than its limit: ' + absolutePath), { code: 'EFBIG' });

/** The text of the section at `absolutePath` as it is in an open editor, by
 *  that path or where it leads, `target`. Never kept as the file's content,
 *  so discarding the edits reveals the disk copy. */
export function unsavedSection(openMarkdown: (absolutePath: string) => string | undefined, absolutePath: string, maxFileBytes = Infinity, target?: string): Uint8Array | undefined {
	if (!MARKDOWN_FILE_RE.test(absolutePath)) return undefined;
	const text = openMarkdown(absolutePath) ?? (target && target !== absolutePath ? openMarkdown(target) : undefined);
	if (text === undefined) return undefined;
	if (Buffer.byteLength(text) > maxFileBytes) throw tooLarge(absolutePath);
	return Buffer.from(text);
}

interface CachedFile {
	content: Uint8Array;
	mtime: number;
	checkedAt: number;
	/** Where its links lead, and when that was looked at (see tableIdentity) */
	links?: { identity: string; checkedAt: number };
}

export interface EmbedFileCache {
	resolver: EmbedResolver;
	/** Whether a change in an open editor can affect an embedded file. */
	hasRead(absolutePath: string): boolean;
	/** Forget `absolutePath`, as it changed: whether a preview read it, or
	 *  tried to, as an embed, cached or not, as one the cache dropped for room
	 *  is an embed all the same; and any path once it has read more than
	 *  `maxMisses`, which it can't tell from one it never read */
	invalidate(absolutePath: string): boolean;
	/** Look at the disk for `absolutePath` at its next read, as it may have
	 *  changed. A preview that showed it still does, so hasRead stays. */
	forget(absolutePath: string): void;
}

/**
 * An embed resolver that keeps what it reads, at most `maxBytes` of it, the
 * least recently read dropped first, and the paths it couldn't read, at most
 * `maxMisses` of them, which a preview shows once they can be: the files of
 * every document previewed would otherwise stay in memory for the session,
 * as only a change to one removes it.
 */
export function createEmbedFileCache({
	maxBytes = 256 * 1_048_576,
	maxMisses = 10_000,
	openMarkdown,
	rdsJson,
	project,
	named,
}: {
	maxBytes?: number;
	maxMisses?: number;
	openMarkdown?: (absolutePath: string) => string | undefined;
	rdsJson?: (absolutePath: string, part?: RdsPart) => RdsJson | undefined;
	project?: ProjectFiles;
	/** Given each file a document names */
	named?: NamedFiles;
} = {}): EmbedFileCache {
	const cache = new Map<string, CachedFile>();
	const misses = new Set<string>();
	// The paths read, in the order last read, at most maxMisses of them, and
	// whether one was ever dropped, after which any path may be an embed
	const read = new Set<string>();
	let forgot = false;
	let bytes = 0;
	const uncache = (absolutePath: string): boolean => {
		const e = cache.get(absolutePath);
		if (e) bytes -= e.content.byteLength;
		return cache.delete(absolutePath);
	};
	// Whether its content is given without hitting the filesystem
	const isFresh = (entry: CachedFile | undefined, now: number): entry is CachedFile => !!entry && now - entry.checkedAt < EMBED_STAT_TTL_MS;
	const keep = (absolutePath: string, entry: CachedFile): void => {
		uncache(absolutePath);
		// Not one larger than all of it, as a .dta setting allows
		if (entry.content.byteLength > maxBytes) return;
		cache.set(absolutePath, entry);
		bytes += entry.content.byteLength;
		// The least recently read first
		for (const key of cache.keys()) {
			if (bytes <= maxBytes) break;
			uncache(key);
		}
	};
	const noteRead = (absolutePath: string): void => {
		read.delete(absolutePath);
		read.add(absolutePath);
		if (read.size > maxMisses) {
			read.delete(read.values().next().value!);
			forgot = true;
		}
	};
	const resolver: EmbedResolver = {
		project,
		readFile(absolutePath: string, maxFileBytes = Infinity, target?: string): Uint8Array | null {
			noteRead(absolutePath);
			const unsaved = openMarkdown && unsavedSection(openMarkdown, absolutePath, maxFileBytes, target);
			if (unsaved) return unsaved;
			try {
				const now = Date.now();
				const cached = cache.get(absolutePath);
				// One too large for this read too: on disk, its links may lead
				// elsewhere than tableIdentity just said
				const fresh = isFresh(cached, now);
				const mtime = fresh ? cached.mtime : fs.statSync(absolutePath).mtimeMs;
				if (cached && cached.mtime === mtime) {
					cached.checkedAt = fresh ? cached.checkedAt : now;
					keep(absolutePath, cached);
					if (cached.content.byteLength <= maxFileBytes) return cached.content;
					// Current, but past this read's limit, which a document's
					// remaining budget can make smaller than another's: kept
					throw Object.assign(tooLarge(absolutePath), { kept: true });
				}
				const content = new Uint8Array(readRegularFileSync(absolutePath, maxFileBytes));
				keep(absolutePath, { content, mtime, checkedAt: now });
				named?.lookAgain(absolutePath);
				return content;
			} catch (err) {
				// Missed too, so the preview shows it once it's small enough
				misses.delete(absolutePath);
				misses.add(absolutePath);
				if (misses.size > maxMisses) misses.delete(misses.values().next().value!);
				if ((err as NodeJS.ErrnoException).code === 'EFBIG') {
					if (!(err as { kept?: boolean }).kept) uncache(absolutePath);
					throw err;
				}
				return null;
			}
		},
		resolveRelative(basePath: string, relativePath: string): string {
			// Every file a document names is resolved here on each render,
			// before anything decides whether to read it
			const absolutePath = path.resolve(path.dirname(basePath), relativePath);
			named?.add(absolutePath, basePath);
			return absolutePath;
		},
		// On a network drive each look is a wait, at each table of each render.
		// Kept with the content, so no link is followed to a file that wasn't
		// checked: once readFile looks at the disk, so does this. By a time of
		// its own too, as readFile alone may go on looking, for another paper.
		tableIdentity(absolutePath: string): string | undefined {
			const now = Date.now(), cached = cache.get(absolutePath), links = cached?.links;
			if (isFresh(cached, now) && links && now - links.checkedAt < EMBED_STAT_TTL_MS) return links.identity;
			const identity = fileIdentity(absolutePath);
			if (cached) cached.links = identity === undefined ? undefined : { identity, checkedAt: now };
			return identity;
		},
		modifiedTime(absolutePath: string): number | undefined {
			try { return fs.statSync(absolutePath).mtimeMs; } catch { return undefined; }
		},
		committedLater,
		...(rdsJson ? {
			// Read, so a change to the .rds file itself refreshes the preview
			rdsJson(absolutePath: string, part?: RdsPart): RdsJson | undefined {
				noteRead(absolutePath);
				return rdsJson(absolutePath, part);
			},
		} : {}),
	};
	return {
		resolver,
		hasRead: absolutePath => forgot || read.has(absolutePath),
		invalidate(absolutePath: string): boolean {
			const missed = misses.delete(absolutePath);
			const cached = uncache(absolutePath);
			return read.delete(absolutePath) || forgot || cached || missed;
		},
		forget(absolutePath: string): void { uncache(absolutePath); },
	};
}
