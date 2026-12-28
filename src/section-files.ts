// The files an open paper includes, for the language server and the status
// bar's word count, which put the paper together again after each pause in
// typing. That reads files without a wait (see preprocessEmbeds), so on a slow
// drive, as a network's or one kept in the cloud, each look at each section
// stopped every answer of the server, or every extension, for a second or
// more. Here the disk is asked beforehand, without stopping either, and each
// file's bytes are kept until its time or size changes.
//
// Which files those are only preprocessEmbeds says: it's run with what's here,
// and again once what it asked for is, until it asks for nothing more. So a
// file is looked at only where the paper may show it (see project-files.ts),
// and read only once where it leads is known to be allowed too.

import { promises as fsp } from 'fs';
import { fileIdentityAsync, MAX_EMBED_FILE_BYTES, type EmbedResolver } from './embed-preprocess';
import { readRegularFile } from './regular-file';

interface SectionFile {
	/** Its times and size, or undefined where it isn't there */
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
	/** How many changes it was told of, for a look at the disk to tell whether
	 *  one came meanwhile */
	private changes = 0;

	/** The file at `path`, or that one here links to, changed: read it again,
	 *  even with the same time and size, as some drives keep only seconds */
	changed(path: string): void {
		this.changes++;
		for (const [at, file] of this.kept) if (at === path || file.target === path) this.kept.delete(at);
	}

	/**
	 * What `assemble` gives from the files as they are now, or undefined once
	 * `isStale`. That's its last run's, after which there's no wait, so the
	 * text it takes from open editors is what they still have when the
	 * caller's `await` gives it. The caller takes it to hold until it's next
	 * told of a change, so one told of during a wait counts: its file is no
	 * longer here, and is asked for again.
	 */
	async read<T>(assemble: (files: SectionReader) => T, isStale: () => boolean): Promise<T | undefined> {
		// The last time's first, so that `assemble` mostly runs once
		let wanted = new Map<string, 'target' | 'data'>([...this.kept.keys()].map(path => [path, 'target']));
		/** Those looked at for this */
		const current = new Set<string>();
		for (;;) {
			const queue = [...wanted];
			await Promise.all(Array.from({ length: AT_ONCE }, async () => {
				for (let next = queue.pop(); next && !isStale(); next = queue.pop()) await this.look(...next);
			}));
			if (isStale()) return undefined;
			for (const path of wanted.keys()) current.add(path);
			const missing: typeof wanted = wanted = new Map();
			const asked = new Set<string>();
			let bytes = 0;
			const fileAt = (path: string): SectionFile | undefined => {
				asked.add(path);
				const file = current.has(path) ? this.kept.get(path) : undefined;
				if (!file) missing.set(path, 'target');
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
					if (file && file.data === undefined && (bytes += file.size) <= MAX_EMBED_FILE_BYTES) missing.set(path, 'data');
					return file?.data ?? null;
				},
			});
			if (missing.size) continue;
			for (const path of this.kept.keys()) if (!asked.has(path)) this.kept.delete(path);
			return result;
		}
	}

	/** Asks the disk where the file at `path` leads, unless it hasn't changed
	 *  since it said, or for its bytes */
	private async look(path: string, what: 'target' | 'data'): Promise<void> {
		const { changes } = this;
		const kept = this.kept.get(path);
		if (what === 'data' && kept) {
			kept.data = await readRegularFile(path, MAX_EMBED_FILE_BYTES).catch(() => null);
			return;
		}
		// Its time before the rest, so one that changes meanwhile has another
		// next time. That of its status too, as a copy can keep a file's time.
		const stat = await fsp.stat(path).catch(() => undefined);
		const stamp = stat && [stat.mtimeMs, stat.ctimeMs, stat.size].join(' ');
		// One that couldn't be read may be now
		if (kept && kept.data !== null && kept.stamp === stamp) return;
		const file: SectionFile = stat ? { stamp, size: stat.size, target: await fileIdentityAsync(path) } : { stamp, size: 0, target: undefined, data: null };
		// Nor kept where one changed since, which its time may not show, or
		// another look was quicker. What was here goes too, as it may be from
		// before a change this look saw, and the file is asked for again.
		if (this.changes === changes && this.kept.get(path) === kept) this.kept.set(path, file);
		else this.kept.delete(path);
	}
}
