import { join, isAbsolute, dirname, relative, resolve, basename, sep } from 'path';
import { realpath, lstat } from 'fs/promises';
import { normalizeBibPath } from './frontmatter';
import { isForeignNetworkPath } from './network-path';

/** The most bytes of a .bib file read for a document, which names its own:
 *  by the preview and the language server as it's opened, and by export
 *  and import, which refuse a larger one. Parsed, a .bib takes some 40
 *  times its size in memory, and a document names its own. Far more than
 *  a library of tens of thousands of entries has */
export const MAX_BIBLIOGRAPHY_BYTES = 64 * 1_048_576;

/** The text of the .bib file at `path`, of these bytes, which import writes
 *  again, so it stops before it writes anything where the text can't give
 *  the bytes back: in another encoding, or UTF-16, which can read as UTF-8
 *  with a NUL in each character. Its byte order mark is kept. */
export function bibliographyTextToMerge(bytes: Uint8Array, path: string): string {
  let text: string | undefined;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { /* Not UTF-8 */ }
  if (text === undefined || text.includes('\0')) throw new Error(path + ' is not UTF-8, so import can\'t merge into it without damaging its text. Nothing was written. Save it as UTF-8 and import again.');
  return text;
}

export function bibliographyCandidatePaths(
  bibliography: string,
  mdDir: string,
  workspaceRoot?: string,
): string[] {
  const bibFile = normalizeBibPath(bibliography);
  const candidates = isAbsolute(bibFile) ? [bibFile] : [join(mdDir, bibFile)];
  if (!isAbsolute(bibFile) && workspaceRoot) {
    const workspacePath = join(workspaceRoot, bibFile);
    if (!candidates.includes(workspacePath)) candidates.push(workspacePath);
  }
  // None on another machine, which even a check that it exists would
  // connect to (see isForeignNetworkPath), as the preview reads none
  return candidates.filter(c => !isForeignNetworkPath(c, mdDir));
}

export async function resolveExistingBibliographyPath(
  bibliography: string,
  mdDir: string,
  fileExists: (path: string) => Promise<boolean>,
  workspaceRoot?: string,
): Promise<string | undefined> {
  for (const candidate of bibliographyCandidatePaths(bibliography, mdDir, workspaceRoot)) {
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}

export function defaultBibliographyWritePath(
  bibliography: string,
  mdDir: string,
): string {
  const bibFile = normalizeBibPath(bibliography);
  return isAbsolute(bibFile) ? bibFile : join(mdDir, bibFile);
}

export function resolveBibliographyWritePath(
  bibliography: string,
  mdDir: string,
  resolvedExistingPath?: string,
): string {
  return resolvedExistingPath ?? defaultBibliographyWritePath(bibliography, mdDir);
}

export async function resolveBibliographyWritePathForOutput(
  bibliography: string,
  mdDir: string,
  fileExists: (path: string) => Promise<boolean>,
  workspaceRoot?: string,
): Promise<string> {
  const resolvedExistingPath = await resolveExistingBibliographyPath(
    bibliography,
    mdDir,
    fileExists,
    workspaceRoot,
  );
  return resolveBibliographyWritePath(bibliography, mdDir, resolvedExistingPath);
}

/** How `resolveDocumentBibliography` found the file: through the frontmatter
 *  `bibliography:` entry, or through the `<basePath>.bib` fallback.  Callers
 *  that warn when a *configured* bibliography is missing need the
 *  distinction; callers that only need a path can ignore it. */
export interface ResolvedDocumentBibliography {
  readonly path: string;
  readonly source: 'configured' | 'fallback';
}

/** The bibliography file a Markdown document reads from, as export resolves
 *  it: the frontmatter `bibliography:` candidates first (beside the document,
 *  then the workspace root), falling back to `<basePath>.bib`.  Returns the
 *  first path that exists, or undefined with no guessing — callers that
 *  would *create* a bibliography use the write-path helpers instead. */
export async function resolveDocumentBibliography(
  bibliography: string | undefined,
  basePath: string,
  fileExists: (path: string) => Promise<boolean>,
  workspaceRoot?: string,
): Promise<ResolvedDocumentBibliography | undefined> {
  if (bibliography) {
    const configured = await resolveExistingBibliographyPath(
      bibliography,
      dirname(basePath),
      fileExists,
      workspaceRoot,
    );
    if (configured !== undefined) return { path: configured, source: 'configured' };
  }
  const fallback = basePath + '.bib';
  return (await fileExists(fallback)) ? { path: fallback, source: 'fallback' } : undefined;
}

/** `resolveDocumentBibliography` reduced to the path, for callers that do
 *  not distinguish a configured hit from the fallback. */
export async function resolveDocumentBibliographyPath(
  bibliography: string | undefined,
  basePath: string,
  fileExists: (path: string) => Promise<boolean>,
  workspaceRoot?: string,
): Promise<string | undefined> {
  const resolved = await resolveDocumentBibliography(
    bibliography,
    basePath,
    fileExists,
    workspaceRoot,
  );
  return resolved?.path;
}

/** Whether `target` is one of `dirs` or lies under one, by its path as
 *  written (`..` resolved). Conversion writes a bibliography wherever the
 *  .docx's own `bibliography:` says, so it asks before a write that this
 *  says is outside the output folder and the workspace. */
export function isPathInsideAny(target: string, dirs: readonly string[]): boolean {
  const t = resolve(target);
  return dirs.some(dir => {
    const rel = relative(resolve(dir), t);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
  });
}

/** `target` with each symlink in it followed: the real path of its deepest
 *  part that exists, with the rest as written; or undefined when a part is
 *  a symlink to nothing, as where a write through it lands is then unknown.
 *  So a .bib written under a symlinked folder is checked (see
 *  isPathInsideAny) where it lands. */
export async function canonicalPath(target: string): Promise<string | undefined> {
  const full = resolve(target);
  try {
    return await realpath(full);
  } catch {
    if (await lstat(full).then(stat => stat.isSymbolicLink(), () => false)) return undefined;
    const parent = dirname(full);
    if (parent === full) return full;
    const real = await canonicalPath(parent);
    return real === undefined ? undefined : join(real, basename(full));
  }
}

/** Whether import may merge the bibliography it read at `sourcePath` into
 *  the one it writes at `destinationPath`. One read from inside `dirs` (the
 *  document's folder and the workspace) may go anywhere; one read outside
 *  them, through a symlink beside the .docx or a path the .md beside it
 *  names, only into that same file, as written anywhere else (a regular
 *  file in place of the link, which `replacesLink` says, a new name, or
 *  where the .docx puts its bibliography) the merge would copy whatever
 *  that file holds, verbatim, into the folder the documents came in */
export async function mayMergeExistingBibliography(
  sourcePath: string,
  destinationPath: string,
  replacesLink: boolean,
  dirs: readonly string[],
): Promise<boolean> {
  const source = await canonicalPath(sourcePath);
  if (source === undefined) return false;
  const realDirs = (await Promise.all(dirs.map(d => canonicalPath(d)))).filter((d): d is string => d !== undefined);
  if (isPathInsideAny(source, realDirs)) return true;
  return !replacesLink && await canonicalPath(destinationPath) === source;
}
