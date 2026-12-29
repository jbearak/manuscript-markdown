import { describe, it, expect, test } from 'bun:test';
import fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	getOutputBasePath,
	getOutputConflictMessage,
	getReplacedSectionsMessage,
	getOutputConflictScenario,
	isSymlink,
	getSymlinkConflictMessage,
	getDocxSymlinkConflictMessage,
	checkNewNameTargets,
} from './output-conflicts';

test('the dialog names the sections that are replaced with the paper', () => {
	expect(getReplacedSectionsMessage([])).toBe('');
	expect(getReplacedSectionsMessage(['intro.md'])).toBe(' Replacing also overwrites its section "intro.md".');
	expect(getReplacedSectionsMessage(['intro.md', 'parts/a.md'])).toBe(' Replacing also overwrites its sections "intro.md", "parts/a.md".');
	expect(getReplacedSectionsMessage(Array.from({ length: 43 }, (_, i) => i + '.md'))).toMatch(/"39\.md" and 3 more\.$/);
});

describe('output conflict helpers', () => {
	it('detects conflict scenario correctly', () => {
		expect(getOutputConflictScenario(false, false)).toBeNull();
		expect(getOutputConflictScenario(true, false)).toBe('md');
		expect(getOutputConflictScenario(false, true)).toBe('bib');
		expect(getOutputConflictScenario(true, true)).toBe('both');
	});

	it('builds a markdown-only conflict message', () => {
		const msg = getOutputConflictMessage('/tmp/article', 'md');
		expect(msg).toContain('"article.md"');
		expect(msg).toContain('already exists in this folder');
		expect(msg).not.toContain('article.bib');
	});

	it('builds a bib-only conflict message', () => {
		const msg = getOutputConflictMessage('/tmp/article', 'bib');
		expect(msg).toContain('"article.bib"');
		expect(msg).toContain('already exists in this folder');
		expect(msg).not.toContain('article.md');
	});

	it('builds a both-files conflict message', () => {
		const msg = getOutputConflictMessage('/tmp/article', 'both');
		expect(msg).toContain('"article.md"');
		expect(msg).toContain('"article.bib"');
		expect(msg).toContain('already exist in this folder');
	});

	it('extracts filename from Windows-style backslash paths', () => {
		const msg = getOutputConflictMessage('C:\\Users\\foo\\article', 'md');
		expect(msg).toContain('"article.md"');
		expect(msg).not.toContain('C:\\');
	});

	it('derives base path from a single selected output name', () => {
		expect(getOutputBasePath('/tmp/new-name.md')).toBe('/tmp/new-name');
		expect(getOutputBasePath('/tmp/new-name')).toBe('/tmp/new-name');
		expect(getOutputBasePath('/tmp/NEW-NAME.MD')).toBe('/tmp/NEW-NAME');
	});

	it('property: (false, false) is always null; any true input is non-null', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), (md, bib) => {
				const result = getOutputConflictScenario(md, bib);
				if (!md && !bib) {
					expect(result).toBeNull();
				} else {
					expect(result).not.toBeNull();
				}
			}),
			{ numRuns: 100 }
		);
	});

	it('property: getOutputBasePath stripping .md is idempotent', () => {
		fc.assert(
			fc.property(fc.string(), (path) => {
				const once = getOutputBasePath(path);
				const twice = getOutputBasePath(once);
				expect(twice).toBe(once);
			}),
			{ numRuns: 200 }
		);
	});
});

describe('isSymlink', () => {
	it('returns false for a regular file', async () => {
		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'symlink-test-'));
		const filePath = path.join(tmpDir, 'regular.txt');
		await fs.promises.writeFile(filePath, 'hello');
		try {
			expect(await isSymlink(filePath)).toBe(false);
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true });
		}
	});

	it('returns true for a symlink', async () => {
		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'symlink-test-'));
		const targetPath = path.join(tmpDir, 'target.txt');
		const linkPath = path.join(tmpDir, 'link.txt');
		await fs.promises.writeFile(targetPath, 'hello');
		await fs.promises.symlink(targetPath, linkPath);
		try {
			expect(await isSymlink(linkPath)).toBe(true);
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true });
		}
	});

	it('returns false for a non-existent path', async () => {
		expect(await isSymlink(path.join(os.tmpdir(), 'nonexistent-path-' + Date.now()))).toBe(false);
	});
});

describe('symlink conflict messages', () => {
	it('builds symlink message for md-only conflict', () => {
		const msg = getSymlinkConflictMessage('/tmp/article', 'md', ['md']);
		expect(msg).toContain('"article.md"');
		expect(msg).toContain('is a symlink');
		expect(msg).toContain('Replace the symlink target');
	});

	it('builds symlink message for bib-only conflict', () => {
		const msg = getSymlinkConflictMessage('/tmp/article', 'bib', ['bib']);
		expect(msg).toContain('"article.bib"');
		expect(msg).toContain('is a symlink');
	});

	it('builds symlink message for both-files conflict with both symlinks', () => {
		const msg = getSymlinkConflictMessage('/tmp/article', 'both', ['md', 'bib']);
		expect(msg).toContain('"article.md"');
		expect(msg).toContain('"article.bib"');
		expect(msg).toContain('are symlinks');
	});

	it('builds symlink message for both-files conflict with only md symlink', () => {
		const msg = getSymlinkConflictMessage('/tmp/article', 'both', ['md']);
		expect(msg).toContain('"article.md" is a symlink');
	});

	it('builds docx symlink conflict message', () => {
		const msg = getDocxSymlinkConflictMessage('/tmp/article');
		expect(msg).toContain('"article.docx"');
		expect(msg).toContain('is a symlink');
		expect(msg).toContain('Replace the symlink target');
	});

	it('extracts filename from Windows-style paths in symlink messages', () => {
		const msg = getDocxSymlinkConflictMessage('C:\\Users\\foo\\article');
		expect(msg).toContain('"article.docx"');
		expect(msg).not.toContain('C:\\');
	});
	it('names a bibliography that lies elsewhere by its full path', () => {
		const msg = getOutputConflictMessage('/tmp/article', 'bib', '/home/u/thesis.bib');
		expect(msg).toContain('/home/u/thesis.bib');
		expect(msg).not.toContain('article.bib');
		const both = getOutputConflictMessage('/tmp/article', 'both', '/home/u/thesis.bib');
		expect(both).toContain('article.md');
		expect(both).toContain('/home/u/thesis.bib');
	});

	it('names the usual bibliography by its file name', () => {
		expect(getOutputConflictMessage('/tmp/article', 'bib', '/tmp/article.bib')).toContain('"article.bib" already exists in this folder');
	});
	it('names a symlinked bibliography that lies elsewhere by its full path', () => {
		const msg = getSymlinkConflictMessage('/tmp/article', 'both', ['bib'], '/home/u/thesis.bib');
		expect(msg).toContain('/home/u/thesis.bib');
		expect(msg).not.toContain('article.bib');
	});
});

describe('checkNewNameTargets', () => {
	// The save dialog behind New Name asks about the .md alone
	const inTmp = async (run: (dir: string) => Promise<void>) => {
		const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'new-name-test-'));
		try { await run(dir); } finally { await fs.promises.rm(dir, { recursive: true }); }
	};

	it('asks before replacing a .bib already at the new name, and writes nothing if declined', async () => {
		await inTmp(async (dir) => {
			const bib = path.join(dir, 'new.bib');
			await fs.promises.writeFile(bib, '@book{kept, title={Kept}}');
			const asked: string[] = [];
			const ask = (answer: boolean) => async (message: string) => { asked.push(message); return answer; };
			expect(await checkNewNameTargets(path.join(dir, 'new.md'), bib, ask(false))).toBe('cancel');
			expect(asked).toEqual(['"' + bib + '" already exists. Replace it?']);
			expect(await checkNewNameTargets(path.join(dir, 'new.md'), bib, ask(true))).toBe('write');
		});
	});

	it('writes without asking where nothing is there', async () => {
		await inTmp(async (dir) => {
			let asked = false;
			const ask = async () => { asked = true; return false; };
			expect(await checkNewNameTargets(path.join(dir, 'new.md'), path.join(dir, 'new.bib'), ask)).toBe('write');
			expect(await checkNewNameTargets(path.join(dir, 'new.md'), undefined, ask)).toBe('write');
			expect(asked).toBe(false);
		});
	});

	it('writes through no symlink at either new path', async () => {
		await inTmp(async (dir) => {
			const elsewhere = path.join(dir, 'elsewhere.txt');
			await fs.promises.writeFile(elsewhere, 'keep');
			await fs.promises.symlink(elsewhere, path.join(dir, 'new.bib'));
			await fs.promises.symlink(path.join(dir, 'missing'), path.join(dir, 'other.md'));
			const yes = async () => true;
			expect(await checkNewNameTargets(path.join(dir, 'new.md'), path.join(dir, 'new.bib'), yes)).toEqual({ error: expect.stringContaining('new.bib') });
			expect(await checkNewNameTargets(path.join(dir, 'other.md'), undefined, yes)).toEqual({ error: expect.stringContaining('other.md') });
		});
	});
});
