import * as fs from 'fs';

// Implementation note: Before writing ${base}.md / ${base}.bib, detect pre-existing
// targets and prompt with overwrite/rename/cancel to prevent silent data loss.
// When the existing file is a symlink, we offer "Replace Target" (write through
// the link) vs "Replace Symlink" (unlink first, then write a regular file).
export type OutputConflictScenario = 'md' | 'bib' | 'both';

export function getOutputConflictScenario(
	mdExists: boolean,
	bibExists: boolean
): OutputConflictScenario | null {
	if (mdExists && bibExists) {
		return 'both';
	}
	if (mdExists) {
		return 'md';
	}
	if (bibExists) {
		return 'bib';
	}
	return null;
}

export function getOutputConflictMessage(
	basePath: string,
	scenario: OutputConflictScenario,
	bibPath?: string,
): string {
	const name = basePath.split(/[/\\]/).pop()!;
	// The .docx's bibliography: can name a .bib other than <name>.bib, even
	// one outside this folder; name that one by its full path, so the user
	// sees which file Replace overwrites.
	if (bibPath !== undefined && bibPath !== basePath + '.bib' && scenario !== 'md') {
		const md = scenario === 'both' ? `"${name}.md" already exists in this folder, and ` : '';
		return `${md}"${bibPath}" already exists. Replace ${scenario === 'both' ? 'them' : 'it'} or save with a new name?`;
	}
	if (scenario === 'both') {
		return `"${name}.md" and "${name}.bib" already exist in this folder. Replace them or save with a new name?`;
	}
	if (scenario === 'md') {
		return `"${name}.md" already exists in this folder. Replace it or save with a new name?`;
	}
	return `"${name}.bib" already exists in this folder. Replace it or save with a new name?`;
}

/** What the dialog adds where the paper's sections are replaced with it */
export function getReplacedSectionsMessage(files: readonly string[]): string {
	if (!files.length) { return ''; }
	const most = 40;
	const names = files.slice(0, most).map(file => '"' + file + '"').join(', ');
	return ' Replacing also overwrites its section' + (files.length === 1 ? ' ' : 's ') + names + (files.length > most ? ' and ' + (files.length - most) + ' more' : '') + '.';
}

export function getOutputBasePath(selectedPath: string): string {
	return selectedPath.replace(/\.md$/i, '');
}

export async function isSymlink(fsPath: string): Promise<boolean> {
	try {
		const stat = await fs.promises.lstat(fsPath);
		return stat.isSymbolicLink();
	} catch {
		return false;
	}
}

export function getSymlinkConflictMessage(
	basePath: string,
	scenario: OutputConflictScenario,
	symlinkFiles: ('md' | 'bib')[],
	bibPath?: string,
): string {
	const name = basePath.split(/[/\\]/).pop()!;
	// A bibliography other than <name>.bib, by its full path (see
	// getOutputConflictMessage)
	const bib = bibPath !== undefined && bibPath !== basePath + '.bib' ? bibPath : name + '.bib';
	const file = (ext: 'md' | 'bib') => '"' + (ext === 'md' ? name + '.md' : bib) + '"';
	const symlinkLabel = symlinkFiles.length === 1
		? file(symlinkFiles[0]) + ' is a symlink'
		: file('md') + ' and ' + file('bib') + ' are symlinks';
	if (scenario === 'both') {
		return file('md') + ' and ' + file('bib') + ' already exist (' + symlinkLabel + '). Replace the symlink target, replace the symlink with a regular file, or save with a new name?';
	}
	return file(scenario) + ' already exists and is a symlink. Replace the symlink target, replace the symlink with a regular file, or save with a new name?';
}

export function getDocxSymlinkConflictMessage(basePath: string, ext: 'docx' | 'pdf' | 'html' = 'docx'): string {
	const name = basePath.split(/[/\\]/).pop()!;
	return '"' + name + '.' + ext + '" already exists and is a symlink. Replace the symlink target, replace the symlink with a regular file, or save with a new name?';
}

/**
 * Whether import may write the paths chosen with New Name. The save dialog
 * asks about the .md alone, so the .bib that goes with it, at the new
 * name or where the bibliography: names it, can be there already: ask
 * `confirm` before replacing it. Neither is written through a symlink,
 * which the dialog's Replace doesn't name: an error to show for one.
 */
export async function checkNewNameTargets(
	mdPath: string,
	bibPath: string | undefined,
	confirm: (message: string) => Promise<boolean>,
): Promise<'write' | 'cancel' | { error: string }> {
	for (const target of bibPath === undefined ? [mdPath] : [mdPath, bibPath]) {
		if (await isSymlink(target)) {
			return { error: 'Cannot write "' + target + '": it is a symlink. Convert again and choose another name.' };
		}
	}
	if (bibPath !== undefined) {
		let exists = false;
		try {
			await fs.promises.lstat(bibPath);
			exists = true;
		} catch {
			// Not there
		}
		if (exists && !await confirm('"' + bibPath + '" already exists. Replace it?')) return 'cancel';
	}
	return 'write';
}
