// The files a paper may show: those of its project. A paper's Markdown can
// come from a Word file someone else sent, which can name any file on this
// computer, and export would put what's in it in a document the author sends
// back. So each reader of a file that a paper's text names, as an image, a
// table, a section or values, asks here first, whatever put its path there.
// Not a bibliography or a citation style, which are often kept elsewhere,
// and of which a paper shows only the entries it cites.
import { existsSync, readdirSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { isPathInsideAny } from './bibliography-paths';

export interface ProjectFiles {
  /** Whether the paper at `documentPath` may show the file at `path` */
  has(path: string, documentPath: string): boolean;
  /** How to let it, for a warning */
  hint: string;
}

/** The hint in VS Code, whose language server gives it too */
export const ADD_TO_WORKSPACE = 'To use it, add a folder it is in to the workspace.';

function real(path: string): string {
  try { return realpathSync.native(path); } catch { return path; }
}

/** Whether `folder` is where a Git, Quarto or RStudio project starts */
function startsProject(folder: string): boolean {
  if (['.git', '_quarto.yml', '_quarto.yaml'].some(name => existsSync(join(folder, name)))) return true;
  try { return readdirSync(folder).some(name => name.endsWith('.Rproj')); } catch { return false; }
}

/** The outermost folder above `folder`, or it itself, that's a project's or
 *  is `workingFolder`, as a paper with a _quarto.yml of its own can be part
 *  of a larger repository. Never the home folder or one that holds it, where
 *  a project, as of dotfiles, would let a paper show any of the user's files. */
function projectOf(folder: string, workingFolder: string | undefined): string {
  let project = folder;
  const holdsHome = (at: string) => isPathInsideAny(homedir(), [at]) || isPathInsideAny(real(homedir()), [at]);
  for (let at = folder; !holdsHome(at); at = dirname(at)) {
    if (at === workingFolder || startsProject(at)) project = at;
    if (dirname(at) === at) break;
  }
  return project;
}

/** The files a paper may show: in its own folder, the project it's in, and
 *  `opened`, the folders the user opened or named, whether by the path as
 *  it's written or where a link on it leads, as a link in the project is the
 *  user's own. `workingFolder` is a project's too, where it holds the paper. */
export function projectFiles(opened: () => readonly string[], hint: string, workingFolder?: string): ProjectFiles {
  // The last paper's, for a moment, as the preview asks for each of its
  // tables on each edit
  let kept = { folder: '', projects: [] as string[], until: 0 };
  const projectsOf = (folder: string): string[] => {
    if (kept.folder !== folder || Date.now() > kept.until) {
      kept = { folder, projects: [projectOf(folder, workingFolder), projectOf(real(folder), workingFolder && real(workingFolder))], until: Date.now() + 1500 };
    }
    return kept.projects;
  };
  return {
    hint,
    has(path, documentPath) {
      const file = resolve(path), folder = dirname(resolve(documentPath));
      let folders = [folder, ...opened()];
      // Most are, with no look at the disk
      if (isPathInsideAny(file, folders)) return true;
      folders = [...folders, ...projectsOf(folder)];
      return isPathInsideAny(file, folders) || isPathInsideAny(real(file), folders.map(real));
    },
  };
}
