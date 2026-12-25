// The files a paper may show: those of its project. A paper's Markdown can
// come from a Word file someone else sent, which can name any file on this
// computer, and export would put what's in it in a document the author sends
// back. So each reader of a file that a paper's text names, as an image, a
// table, a section or values, asks here first, whatever put its path there.
// Not a bibliography or a citation style, which are often kept elsewhere.
import { existsSync, readdirSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, parse, resolve, sep } from 'path';
import { isPathInsideAny } from './bibliography-paths';

export interface ProjectFiles {
  /** Whether the paper at `documentPath` may show the file at `path` */
  has(path: string, documentPath: string): boolean;
  /** How to let it, for a warning */
  hint: string;
}

/** The hint in VS Code, whose language server gives it too */
export const ADD_TO_WORKSPACE = 'To use it, add a folder it is in to the workspace.';

/** Where `path` leads, by the part of it that's there where not all is, and
 *  in the case the disk has it in */
function real(path: string): string {
  try { return realpathSync.native(path); } catch { /* not there, or not all of it */ }
  // A document can name one of any length, but no disk has it
  if (path.length > 4096) return path;
  const { root } = parse(path), names = path.slice(root.length).split(sep);
  let there = root;
  for (const [k, name] of names.entries()) {
    const next = join(there, name);
    if (existsSync(next)) { there = next; continue; }
    try { return join(realpathSync.native(there), ...names.slice(k)); } catch { break; }
  }
  return path;
}

/** Whether `folder` is the home folder or holds it, by any path. Then it's no
 *  project, as of dotfiles, whose papers could show any of the user's files. */
const holdsHome = (folder: string) => isPathInsideAny(real(homedir()), [real(folder)]);

/** Whether `folder` is where a Git, Quarto or RStudio project starts */
function startsProject(folder: string): boolean {
  if (['.git', '_quarto.yml', '_quarto.yaml'].some(name => existsSync(join(folder, name)))) return true;
  try { return readdirSync(folder).some(name => name.endsWith('.Rproj')); } catch { return false; }
}

/** The outermost project `folder` is in, if any, as a paper with a
 *  _quarto.yml of its own can be part of a larger repository */
function projectOf(folder: string): string | undefined {
  let project: string | undefined;
  for (let at = folder; !holdsHome(at); at = dirname(at)) {
    if (startsProject(at)) project = at;
    if (dirname(at) === at) break;
  }
  return project;
}

/** The folder a command runs in, unless that's the home folder or holds it */
export function workingFolder(): string[] {
  return holdsHome(process.cwd()) ? [] : [process.cwd()];
}

/** The paths of VS Code's workspace `folders` that are on this disk. A remote
 *  one's is as if it were, as / for one open at its root, which holds every
 *  file here. */
export function localFolders(folders: readonly { uri: { scheme: string; fsPath: string } }[] | undefined): string[] {
  return (folders ?? []).filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => uri.fsPath);
}

/** The files a paper may show: in its own folder, the project it's in, and
 *  `opened`, the folders the user opened or named, whether by the path as
 *  it's written or where a link on it leads, as a link in the project is the
 *  user's own */
export function projectFiles(opened: () => readonly string[], hint: string): ProjectFiles {
  // Kept for a moment, as the preview asks for each table of a paper on
  // each edit
  const kept = new Map<string, { projects: string[]; until: number }>();
  const projectsOf = (folder: string): string[] => {
    let known = kept.get(folder);
    if (!known || Date.now() > known.until) {
      if (kept.size > 100) kept.clear();
      kept.set(folder, known = { projects: [...new Set([folder, real(folder)])].flatMap(at => projectOf(at) ?? []), until: Date.now() + 1500 });
    }
    return known.projects;
  };
  return {
    hint,
    has(path, documentPath) {
      const file = resolve(path), folder = dirname(resolve(documentPath));
      // Its own folder, but not one above the home folder of a paper that
      // isn't there, as a remote one, whose path is as if on this disk
      const own = isPathInsideAny(homedir(), [folder]) && !isPathInsideAny(folder, [homedir()]) && !existsSync(documentPath) ? [] : [folder];
      let folders = [...own, ...opened()];
      // Most are, with no look at the disk
      if (isPathInsideAny(file, folders)) return true;
      folders = [...folders, ...projectsOf(folder)];
      return isPathInsideAny(file, folders) || isPathInsideAny(real(file), folders.map(real));
    },
  };
}

/** `resolver` for files that one of `papers` shows, whichever file names them:
 *  a section of it, or a paper whose values it takes */
export function inPapers<T extends { project?: ProjectFiles }>(resolver: T, ...papers: string[]): T {
  const { project } = resolver;
  return project ? { ...resolver, project: { ...project, has: path => papers.some(paper => project.has(path, paper)) } } : resolver;
}
