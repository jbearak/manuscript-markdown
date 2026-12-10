// The files embeds read in VS Code, cached between renders of a preview and
// export. Apart from extension.ts so its limits can be tested without VS Code.
import * as fs from 'fs';
import * as path from 'path';
import type { EmbedResolver } from './embed-preprocess';
import { readRegularFileSync } from './regular-file';

const EMBED_STAT_TTL_MS = 1500; // skip re-stat within this window

export interface EmbedFileCache {
	resolver: EmbedResolver;
	/** Forget `absolutePath`, as it changed: whether it was cached or missed */
	invalidate(absolutePath: string): boolean;
}

/**
 * An embed resolver that keeps what it reads, at most `maxBytes` of it, the
 * least recently read dropped first, and the paths it couldn't read, at most
 * `maxMisses` of them, which a preview shows once they can be: the files of
 * every document previewed would otherwise stay in memory for the session,
 * as only a change to one removes it.
 */
export function createEmbedFileCache(maxBytes = 256 * 1_048_576, maxMisses = 10_000): EmbedFileCache {
	const cache = new Map<string, { content: Uint8Array; mtime: number; checkedAt: number }>();
	const misses = new Set<string>();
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
	const resolver: EmbedResolver = {
		readFile(absolutePath: string, maxFileBytes = Infinity): Uint8Array | null {
			try {
				const now = Date.now();
				const cached = cache.get(absolutePath);
				// Within the TTL window, return cached content without hitting the filesystem.
				if (cached && (now - cached.checkedAt) < EMBED_STAT_TTL_MS && cached.content.byteLength <= maxFileBytes) {
					keep(absolutePath, cached);
					return cached.content;
				}
				const stat = fs.statSync(absolutePath);
				if (cached && cached.mtime === stat.mtimeMs && cached.content.byteLength <= maxFileBytes) {
					cached.checkedAt = now;
					keep(absolutePath, cached);
					return cached.content;
				}
				const content = new Uint8Array(readRegularFileSync(absolutePath, maxFileBytes));
				keep(absolutePath, { content, mtime: stat.mtimeMs, checkedAt: now });
				return content;
			} catch (err) {
				// Missed too, so the preview shows it once it's small enough
				misses.delete(absolutePath);
				misses.add(absolutePath);
				if (misses.size > maxMisses) misses.delete(misses.values().next().value!);
				if ((err as NodeJS.ErrnoException).code === 'EFBIG') {
					uncache(absolutePath);
					throw err;
				}
				return null;
			}
		},
		resolveRelative(basePath: string, relativePath: string): string {
			return path.resolve(path.dirname(basePath), relativePath);
		},
	};
	return {
		resolver,
		invalidate(absolutePath: string): boolean {
			const missed = misses.delete(absolutePath);
			return uncache(absolutePath) || missed;
		},
	};
}
