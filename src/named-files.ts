// The files previews show, to tell whether a change to a file in the
// workspace may be to one of them, so a preview isn't rendered again for
// each other file an analysis writes.
//
// A document names a file by any path that leads there, and a watcher names
// it by where it is, so the two are compared by the file's name alone: a
// linked folder, a folder moved into another's place and another case all
// keep it. So a file of the same name in another folder counts too. That
// costs a render where comparing paths could miss a change. Where a name is
// common to many files that nothing shows, as README.md and results.json
// are, only one that a link leads to is compared so (see `byPath`).
import { lstatSync, readlinkSync, realpathSync, type Stats } from 'fs';
import { basename, dirname, isAbsolute, join, sep } from 'path';
import { isForeignNetworkPath } from './network-path';

/** One spelling for all that a disk that ignores case, or a letter's
 *  Unicode form, takes for the same */
const folded = (path: string): string => path.normalize('NFD').toLowerCase().toUpperCase();

/** What parts a path's folders */
const SEPARATOR = sep === '/' ? /\// : /[\\/]/;

interface Known {
  /** The path, folded */
  path: string;
  /** The names, folded, that a change to what's there may come under: its
   *  own, those of the folders it's in, as a folder moved or deleted may be
   *  told of alone, and, for a link, each of the path it leads to */
  names: Set<string>;
  /** Whether a link leads there, so a change may come under another path */
  linked: boolean;
  /** What tells a file with hard links, whose other names can't be known, from others */
  id?: string;
}

/** What a file's hard links share, where it has more than one */
function hardLinkId(stat: Stats): string | undefined {
  return stat.isFile() && stat.nlink > 1 ? stat.dev + ':' + stat.ino : undefined;
}

function look(file: string): Known {
  const path = folded(file), names = new Set(path.split(SEPARATOR));
  const leadsTo = (to: string) => folded(to).split(SEPARATOR).forEach(name => names.add(name));
  let id: string | undefined, linked = true;
  try {
    const real = join(realpathSync.native(dirname(file)), basename(file));
    linked = folded(real) !== path;
    leadsTo(real);
    // As many links as systems follow
    for (let at = file, links = 0; links <= 40 && !isForeignNetworkPath(at, file); links++) {
      const stat = lstatSync(at);
      id = hardLinkId(stat);
      if (!stat.isSymbolicLink()) break;
      linked = true;
      const target = readlinkSync(at);
      // Not joined, which would take out a .. that starts where a linked folder leads
      at = isAbsolute(target) ? target : dirname(at) + sep + target;
      leadsTo(at);
    }
  } catch { /* not there, or no more of the links */ }
  return { path, names, linked, id };
}

/** The files documents name, there or not, each kept for the session. One no
 *  longer named costs a render when a file of its name changes. Forgetting
 *  one as it changes, for the render that follows to name again, would miss
 *  every later change where none does: to 1.144, VS Code drops a refresh asked
 *  for while it waits to look at a saved document, which then hasn't changed. */
export class NamedFiles {
  // What's known of each once a change asks, so a render looks at no disk for it
  private readonly files = new Map<string, Known | undefined>();
  /** Whether there were more than are kept, so any change may be to one */
  full = false;

  constructor(private readonly max = 10_000) {}

  /** The document at `namedBy` names the file at `path` */
  add(path: string, namedBy: string): void {
    // One on another machine isn't read, and looking at it would connect to it
    if (this.files.has(path) || isForeignNetworkPath(path, namedBy)) return;
    if (this.files.size < this.max) this.files.set(path, undefined);
    else this.full = true;
  }

  /** The file at `path` was read again or changed, so may lead elsewhere than it did */
  lookAgain(path: string): void {
    if (this.files.has(path)) this.files.set(path, undefined);
  }

  /** Those that a change to the file or folder at `changed` may be to; with
   *  `byPath`, none of its name elsewhere, unless a link leads there */
  like(changed: string, byPath = false): string[] {
    const path = folded(changed), name = folded(basename(changed));
    let id: string | undefined | null = null;
    const changedId = () => {
      if (id === null) try { id = hardLinkId(lstatSync(changed)); } catch { id = undefined; }
      return id;
    };
    return [...this.files.keys()].filter(file => {
      let known = this.files.get(file);
      if (!known) this.files.set(file, known = look(file));
      const itself = known.path === path || known.path.startsWith(path + sep);
      if (!itself && !((known.linked || !byPath) && known.names.has(name)) && !(known.id && known.id === changedId())) return false;
      if (itself || known.linked) this.lookAgain(file);
      return true;
    });
  }
}
