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
import { lstatSync, readlinkSync, realpathSync } from 'fs';
import { basename, dirname, isAbsolute, join, sep } from 'path';
import { isForeignNetworkPath } from './network-path';

/** One spelling for all that a disk that ignores case, or a letter's
 *  Unicode form, takes for the same */
const folded = (path: string): string => path.normalize('NFD').toLowerCase().toUpperCase();

interface Known {
  /** The path, folded */
  path: string;
  /** The names, folded, that a change to what's there may come under: its own
   *  and, for a link, each that it leads to. 'any' for a file with hard
   *  links, whose other names can't be known. */
  names: string[] | 'any';
  /** Whether a link leads there, so a change may come under another path */
  linked: boolean;
}

function look(file: string): Known {
  const path = folded(file), names = [folded(basename(file))];
  let hard = false, linked = true;
  try {
    linked = folded(join(realpathSync.native(dirname(file)), basename(file))) !== path;
    // As many links as systems follow
    for (let at = file; names.length <= 40 && !isForeignNetworkPath(at, file);) {
      const stat = lstatSync(at);
      hard = stat.isFile() && stat.nlink > 1;
      if (!stat.isSymbolicLink()) break;
      linked = true;
      const target = readlinkSync(at);
      // Not joined, which would take out a .. that starts where a linked folder leads
      at = isAbsolute(target) ? target : dirname(at) + sep + target;
      names.push(folded(basename(at)));
    }
  } catch { /* not there, or no more of the links */ }
  return { path, names: hard ? 'any' : names, linked };
}

/** The files documents name, there or not */
export class NamedFiles {
  // What's known of each once a change asks, so a render looks at no disk for it
  private readonly files = new Map<string, Known | undefined>();
  private full = false;

  /** At most `max` of them, after which any change may be to one */
  constructor(private readonly max = 10_000) {}

  /** The document at `namedBy` names the file at `path` */
  add(path: string, namedBy: string): void {
    // One on another machine isn't read, and looking at it would connect to it
    if (this.files.has(path) || isForeignNetworkPath(path, namedBy)) return;
    if (this.files.size < this.max) this.files.set(path, undefined);
    else this.full = true;
  }

  /** `path` was read again, so may lead elsewhere than it did */
  readAgain(path: string): void {
    if (this.files.has(path)) this.files.set(path, undefined);
  }

  /** Those that a change to the file at `changed` may be to; with `byPath`,
   *  not one of its name in another folder, unless a link leads there */
  like(changed: string, byPath = false): string[] {
    const path = folded(changed), name = folded(basename(changed));
    return [...this.files.keys()].filter(file => {
      let known = this.files.get(file);
      if (!known) this.files.set(file, known = look(file));
      return known.path === path || known.names === 'any' || (known.linked || !byPath) && known.names.includes(name);
    });
  }

  /** Whether a change to the file at `changed` may be to one of them (see
   *  `like`), each then forgotten, once `forget` is given its path. The
   *  caller has to render the previews again, which name it again, or they'd
   *  miss the next change. */
  changed(changed: string, byPath = false, forget?: (path: string) => void): boolean {
    const files = this.like(changed, byPath);
    for (const file of files) {
      this.files.delete(file);
      forget?.(file);
    }
    return this.full || files.length > 0;
  }
}
