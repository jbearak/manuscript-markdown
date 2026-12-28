// The files an open paper includes, for the language server and the status
// bar's word count, which put the paper together again after each pause in
// typing. That reads files without a wait (see preprocessEmbeds), so on a slow
// drive, as a network's or one kept in the cloud, each look at each section
// stopped every answer of the server, or every extension, for a second or
// more. Here the disk is asked beforehand, without stopping either.
// Each check looks at each file again, and a file's bytes are read again
// unless that shows it's the same.
//
// Which files those are only preprocessEmbeds says: it's run with what's here,
// and again once what it asked for is, until it asks for nothing more. So a
// file is read only once where it leads is known to be allowed.

import { promises as fsp } from 'fs';
import { fileIdentityAsync, MAX_EMBED_FILE_BYTES, type EmbedResolver } from './embed-preprocess';
import { readRegularFile } from './regular-file';

interface SectionFile {
	/** Where it leads, its times and its size, or undefined where it isn't
	 *  there, or had just changed (see look) */
	stamp: string | undefined;
	size: number;
	/** Where it leads (see fileIdentity) */
	target: string | undefined;
	/** Its bytes, once asked for, or null where it can't be read */
	data?: Uint8Array | null;
}

/** An embed resolver's reads of the disk */
export type SectionReader = Required<Pick<EmbedResolver, 'identity' | 'readFile'>>;

/** Node asks the disk on four threads. One is left for what the user is
 *  waiting for, as a completion looks at the bibliography. */
const AT_ONCE = 3;

/** One open paper's */
export class SectionFiles {
	private readonly kept = new Map<string, SectionFile>();
	/** The files each look under way was told changed meanwhile */
	private readonly looks = new Set<Set<string>>();
	/** The last read, done or not */
	private last: Promise<unknown> = Promise.resolve();

	/** The file at `path`, or that one here links to, changed: read it again,
	 *  even with the same time and size, as some drives keep only seconds */
	changed(path: string): void {
		for (const told of this.looks) told.add(path);
		for (const [at, file] of this.kept) if (at === path || file.target === path) this.kept.delete(at);
	}

	/**
	 * What `assemble` gives from the files as they are now, or undefined once
	 * `isStale`. That's its last run's, after which there's no wait, so the
	 * text it takes from open editors is what they still have when the
	 * caller's `await` gives it. The caller takes it to hold until it's next
	 * told of a change, so one told of during a wait counts: its file is no
	 * longer here, and is asked for again. `mayLook` is asked before each
	 * look at a file, as what the paper may show can change too. Starts, and
	 * calls `onStart`, once the read before it has ended, whose answer could
	 * come after this one's.
	 */
	read<T>(assemble: (files: SectionReader) => T, mayLook: (path: string) => boolean, isStale: () => boolean, onStart = () => {}): Promise<T | undefined> {
		const result = this.last.then(() => {
			onStart();
			return this.readNow(assemble, mayLook, isStale);
		});
		// The caller takes it first, so the next can be told it's not needed
		this.last = result.catch(() => {}).then(() => new Promise(resolve => setImmediate(resolve)));
		return result;
	}

	private async readNow<T>(assemble: (files: SectionReader) => T, mayLook: (path: string) => boolean, isStale: () => boolean): Promise<T | undefined> {
		if (isStale()) return undefined;
		// Whether for its bytes
		let wanted = new Map<string, boolean>();
		/** Those looked at for this, whose entry here is as they are */
		const current = new Set<string>();
		// `assemble` first runs with what's here of the last time, only to say
		// which files the paper still has, to look at them all at once. One it
		// no longer has may be on a drive that doesn't answer.
		for (let first = true; ; first = false) {
			const queue = [...wanted];
			await Promise.all(Array.from({ length: AT_ONCE }, async () => {
				for (let next = queue.pop(); next && !isStale(); next = queue.pop()) {
					const [path, bytes] = next;
					if (!mayLook(path)) continue;
					await (bytes ? this.load(path) : this.look(path));
					current.add(path);
				}
			}));
			if (isStale()) return undefined;
			const missing: typeof wanted = wanted = new Map();
			const asked = new Set<string>();
			let size = 0;
			const fileAt = (path: string): SectionFile | undefined => {
				asked.add(path);
				const file = first || current.has(path) ? this.kept.get(path) : undefined;
				if (first || !file) missing.set(path, false);
				return file;
			};
			const result = assemble({
				identity: path => fileAt(path)?.target,
				readFile: (path, maxBytes = Infinity) => {
					const file = fileAt(path);
					if (file && (file.data?.byteLength ?? file.size) > maxBytes) throw Object.assign(new Error('Larger than ' + maxBytes + ' bytes: ' + path), { code: 'EFBIG' });
					// A paper's sections have a limit in all too, which
					// `assemble` counts by those it gets, so no more is asked
					// for at once than one may have
					if (!first && file && file.data === undefined && (size += file.size) <= MAX_EMBED_FILE_BYTES) missing.set(path, true);
					return file?.data ?? null;
				},
			});
			if (missing.size) continue;
			for (const path of this.kept.keys()) if (!asked.has(path)) this.kept.delete(path);
			return result;
		}
	}

	/** Keeps what the disk says of the file at `path`, with its bytes only
	 *  where that's the same as before */
	private async look(path: string): Promise<void> {
		const kept = this.kept.get(path), now = Date.now();
		const told = new Set<string>();
		this.looks.add(told);
		const stat = await fsp.stat(path).catch(() => undefined);
		// Each time, as a folder on the way can be a link made to lead elsewhere
		const target = stat && await fileIdentityAsync(path);
		this.looks.delete(told);
		// The time of its status too, as a copy can keep a file's time. None
		// where it just changed, as a drive can keep times to 2 s, so another
		// change could show the same: its bytes are for this read alone.
		const stamp = stat && now - Math.max(stat.mtimeMs, stat.ctimeMs) > 3000 ? [target, stat.mtimeMs, stat.ctimeMs, stat.size].join('\n') : undefined;
		// Changed meanwhile, as one that's there only now: it's asked for again
		if (told.has(path)) this.kept.delete(path);
		else if (!kept?.data || !stamp || kept.stamp !== stamp) this.kept.set(path, { stamp, size: stat?.size ?? 0, target, data: stat ? undefined : null });
	}

	/** Reads the bytes of the file at `path`, after the look that allowed it,
	 *  so one that changes in between shows another time at the next */
	private async load(path: string): Promise<void> {
		const file = this.kept.get(path);
		if (file) file.data = await readRegularFile(path, MAX_EMBED_FILE_BYTES).catch(() => null);
	}
}
