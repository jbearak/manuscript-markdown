// The files embeds read in VS Code, cached between renders of a preview and
// export. Apart from extension.ts so its limits can be tested without VS Code.
import * as fs from 'fs';
import * as path from 'path';
import { MARKDOWN_FILE_RE, type EmbedResolver } from './embed-preprocess';
import type { ProjectFiles } from './project-files';
import type { RdsJson, RdsPart } from './rds-values';
import { readRegularFile, readRegularFileSync } from './regular-file';
import { committedTime } from './git-times';

const EMBED_STAT_TTL_MS = 1500; // skip re-stat within this window

export interface EmbedFileCache {
	resolver: EmbedResolver;
	/** As `resolver.readFile`, without blocking, but the file on disk, whatever
	 *  an editor holds: the same bytes as long as it's unchanged, null where it
	 *  can't be read, or 'large' for one larger than `maxFileBytes`. Never
	 *  rejects. */
	readAhead(absolutePath: string, maxFileBytes: number): Promise<Uint8Array | null | 'large'>;
	/** Whether `resolver.readFile` gives an editor's unsaved text for it */
	isUnsaved(absolutePath: string, target?: string): boolean;
	/** Whether a change in an open editor can affect an embedded file. */
	hasRead(absolutePath: string): boolean;
	/** Forget `absolutePath`, as it changed: whether a preview read it, or
	 *  tried to, as an embed, cached or not, as one the cache dropped for room
	 *  is an embed all the same; and any path once it has read more than
	 *  `maxMisses`, which it can't tell from one it never read */
	invalidate(absolutePath: string): boolean;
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
}: {
	maxBytes?: number;
	maxMisses?: number;
	openMarkdown?: (absolutePath: string) => string | undefined;
	rdsJson?: (absolutePath: string, part?: RdsPart) => RdsJson | undefined;
	project?: ProjectFiles;
} = {}): EmbedFileCache {
	const cache = new Map<string, { content: Uint8Array; mtime: number; checkedAt: number }>();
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
	const keep = (absolutePath: string, entry: { content: Uint8Array; mtime: number; checkedAt: number }): void => {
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
	// Shows once it can be read, or is small enough
	const noteMiss = (absolutePath: string): void => {
		misses.delete(absolutePath);
		misses.add(absolutePath);
		if (misses.size > maxMisses) misses.delete(misses.values().next().value!);
	};
	const unsavedText = (absolutePath: string, target?: string): string | undefined =>
		openMarkdown && MARKDOWN_FILE_RE.test(absolutePath)
			? openMarkdown(absolutePath) ?? (target && target !== absolutePath ? openMarkdown(target) : undefined)
			: undefined;
	// The paths readAhead is reading, but those that changed meanwhile, whose
	// text from before the change must not go in the cache after it
	const reading = new Set<string>();
	const resolver: EmbedResolver = {
		project,
		readFile(absolutePath: string, maxFileBytes = Infinity, target?: string): Uint8Array | null {
			noteRead(absolutePath);
			// Unsaved text belongs to the editor. Never cache it as file
			// content, so discarding the edits reveals the disk copy.
			const text = unsavedText(absolutePath, target);
			if (text !== undefined) {
				if (Buffer.byteLength(text) > maxFileBytes) {
					throw Object.assign(new Error('Embedded file is larger than its limit: ' + absolutePath), { code: 'EFBIG' });
				}
				return Buffer.from(text);
			}
			try {
				const now = Date.now();
				const cached = cache.get(absolutePath);
				// Within the TTL window, return cached content without hitting the filesystem.
				if (cached && (now - cached.checkedAt) < EMBED_STAT_TTL_MS && cached.content.byteLength <= maxFileBytes) {
					keep(absolutePath, cached);
					return cached.content;
				}
				const stat = fs.statSync(absolutePath);
				if (cached && cached.mtime === stat.mtimeMs) {
					cached.checkedAt = now;
					keep(absolutePath, cached);
					if (cached.content.byteLength <= maxFileBytes) return cached.content;
					// Current, but past this read's limit, which a document's
					// remaining budget can make smaller than another's: kept
					throw Object.assign(new Error('Embedded file is larger than its limit: ' + absolutePath), { code: 'EFBIG', kept: true });
				}
				const content = new Uint8Array(readRegularFileSync(absolutePath, maxFileBytes));
				keep(absolutePath, { content, mtime: stat.mtimeMs, checkedAt: now });
				return content;
			} catch (err) {
				noteMiss(absolutePath);
				if ((err as NodeJS.ErrnoException).code === 'EFBIG') {
					if (!(err as { kept?: boolean }).kept) uncache(absolutePath);
					throw err;
				}
				return null;
			}
		},
		resolveRelative(basePath: string, relativePath: string): string {
			return path.resolve(path.dirname(basePath), relativePath);
		},
		modifiedTime(absolutePath: string): number | undefined {
			try { return fs.statSync(absolutePath).mtimeMs; } catch { return undefined; }
		},
		committedTime,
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
		async readAhead(absolutePath: string, maxFileBytes: number): Promise<Uint8Array | null | 'large'> {
			noteRead(absolutePath);
			reading.add(absolutePath);
			const checkedAt = Date.now();
			const cached = cache.get(absolutePath);
			try {
				let entry = cached;
				if (cached) {
					const { mtimeMs, size } = await fs.promises.stat(absolutePath);
					// The size too, as a network drive's times can be to the second
					if (cached.mtime !== mtimeMs || cached.content.byteLength !== size) entry = undefined;
				}
				if (!entry) {
					const { content, mtimeMs } = await readRegularFile(absolutePath, maxFileBytes);
					entry = { content, mtime: mtimeMs, checkedAt };
				}
				// Nor over what the resolver read meanwhile
				if (reading.has(absolutePath) && cache.get(absolutePath) === cached) keep(absolutePath, { ...entry, checkedAt });
				return entry.content.byteLength > maxFileBytes ? 'large' : entry.content;
			} catch (err) {
				noteMiss(absolutePath);
				return (err as NodeJS.ErrnoException).code === 'EFBIG' ? 'large' : null;
			} finally {
				reading.delete(absolutePath);
			}
		},
		isUnsaved: (absolutePath, target) => unsavedText(absolutePath, target) !== undefined,
		hasRead: absolutePath => forgot || read.has(absolutePath),
		invalidate(absolutePath: string): boolean {
			reading.delete(absolutePath);
			const missed = misses.delete(absolutePath);
			const cached = uncache(absolutePath);
			return read.delete(absolutePath) || forgot || cached || missed;
		},
	};
}
