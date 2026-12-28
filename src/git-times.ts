// -----------------------------------------------------------
// Which of two files git committed last, for a values file's from= (see
// values.ts): a clone or checkout writes files in any order, so their
// times say nothing of which was written first, but their commits do.
// Asked only where the times say a values file is older than its script,
// and kept by each file's time for ten seconds, as a commit changes no
// file's time.
//
// Starting git takes longer than most of what it's asked here, and the
// editor waits for it, so all of a paper's files are asked about at once.
// Every answer is the one git gives for that file alone (`unchangedAlone`
// and `timeAlone`), which are still asked for any file the runs for many
// don't settle.
// -----------------------------------------------------------

import { execFileSync } from 'child_process';
import { existsSync, realpathSync, statSync } from 'fs';
import * as path from 'path';

/** A file, and its time, in milliseconds, which keys what git says of it,
 *  so a change to the file asks again */
export interface DatedFile { path: string; modified: number }

// A commit changes no file's time, so an answer is kept only briefly
const KEEP_MS = 10_000;
type Kept<T> = Map<string, { value: T; at: number }>;
const unchanged: Kept<boolean> = new Map();
const committed: Kept<number | undefined> = new Map();

// The most characters of files' names in one run, as Windows starts none
// with 32,767 or more in all
const MAX_NAMES = 16_000;
// The commits read for each file, which take git no longer than it takes to
// start, so reading them for all at once is no slower than for each alone
const COMMITS_PER_FILE = 100;
// Fewer files than this are asked for their commits one by one
const MIN_TOGETHER = 4;
const MAX_LOG_BYTES = 64 * 1_048_576;

// Whether git may answer for a folder by something other than the .git at or
// above it, so each file is asked about alone
const isPlaced = () => ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES'].some(name => process.env[name]);
// git's log, whatever the user's settings add to it or leave out: a check of
// signatures, a file's earlier names, a first commit's files and which of a
// merge's parents it's compared with
const LOG = [...['log.showSignature=false', 'log.follow=false', 'log.showRoot=true', 'log.diffMerges=separate', 'diff.relative=false'].flatMap(setting => ['-c', setting]), 'log'];

/** git's output for `args`, run in `dir`, undefined where it fails, or false
 *  where it takes too long, as on a drive that no longer answers */
function git(dir: string, args: string[], maxBuffer?: number): string | undefined | false {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], ...(maxBuffer ? { maxBuffer } : {}) });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? false : undefined;
  }
}

/**
 * For each pair of files, whether git committed the second after the first,
 * where it tracks both and neither has changes since; undefined where either
 * isn't in a repository, isn't tracked, or has changes, as an edited script.
 */
export function committedLater(pairs: readonly (readonly [DatedFile, DatedFile])[]): (boolean | undefined)[] {
  const now = Date.now();
  const folders = new Map<string, Folder | undefined>();
  const areUnchanged = answers(unchanged, now, pairs.flat(), files => askUnchanged(files, folders));
  // No commits read for a pair whose script, say, is edited
  const times = answers(committed, now, pairs.filter(pair => pair.every(file => areUnchanged.get(keyOf(file)))).flat(), files => askTimes(files, folders));
  return pairs.map(pair => {
    const [first, second] = pair.map(file => times.get(keyOf(file)));
    return first !== undefined && second !== undefined ? second > first : undefined;
  });
}

const keyOf = (file: DatedFile) => file.path + '\0' + file.modified;

/** What's `kept` of each of `files`, by its key, `ask`ing about the rest */
function answers<T>(kept: Kept<T>, now: number, files: readonly DatedFile[], ask: (files: string[]) => Map<string, T>): Map<string, T> {
  const given = new Map<string, T>();
  const due = new Map<string, string>();
  for (const file of files) {
    const key = keyOf(file);
    const had = kept.get(key);
    if (had && now - had.at < KEEP_MS) given.set(key, had.value);
    else due.set(key, file.path);
  }
  if (!due.size) return given;
  const asked = ask([...new Set(due.values())]);
  if (kept.size > 1000) kept.clear();
  for (const [key, file] of due) {
    const value = asked.get(file)!;
    given.set(key, value);
    kept.set(key, { value, at: now });
  }
  return given;
}

/** Whether git tracks each of `files` and it has no changes since its commit */
function askUnchanged(files: string[], folders: Map<string, Folder | undefined>): Map<string, boolean> {
  if (isPlaced()) return new Map(files.map(file => [file, unchangedAlone(file)]));
  const answered = new Map<string, boolean>();
  for (const batch of batchesOf(files, folders)) {
    const names = unchangedNames(batch);
    for (const file of batch.files) answered.set(file.path, names ? names.has(file.name) : unchangedAlone(file.path));
  }
  // The rest are in no repository
  for (const file of files) if (!answered.has(file)) answered.set(file, false);
  return answered;
}

function unchangedAlone(file: string): boolean {
  const { dir, spec } = alone(file);
  // Tracked, as ls-files names it, and unchanged, as status lists nothing
  return typeof git(dir, ['ls-files', '--error-unmatch', '--', spec]) === 'string' && git(dir, ['status', '--porcelain', '--', spec]) === '';
}

/** The names of those of `batch`'s files that git tracks and that have no
 *  changes, or undefined where it doesn't say, so each is asked alone */
function unchangedNames({ dir, files }: Batch): Set<string> | undefined {
  const listed = git(dir, ['ls-files', '-z', '--full-name', '--', ...files.map(file => file.spec)]);
  // Not each asked in turn for as long again
  if (listed === false) return new Set();
  if (listed === undefined) return undefined;
  const tracked = new Set(namesIn(listed));
  const asked = new Set(files.map(file => file.name));
  for (const name of tracked) {
    // Git's idea of the repository isn't ours, so its names say nothing here
    if (!asked.has(name)) return undefined;
    // One in a folder that's asked about too, which git tracks by its files
    for (const folder of asked) if (name.startsWith(folder + '/')) return undefined;
  }
  if (!tracked.size) return tracked;
  const changes = git(dir, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--', ...files.filter(file => tracked.has(file.name)).map(file => file.spec)]);
  // Or took too long, as it may to read many large files again, but not one
  if (typeof changes !== 'string') return undefined;
  // Each after two letters for its change and a space
  for (const change of namesIn(changes)) tracked.delete(change.slice(3));
  return tracked;
}

/** When git last committed each of `files`, in milliseconds, all tracked and
 *  unchanged */
function askTimes(files: string[], folders: Map<string, Folder | undefined>): Map<string, number | undefined> {
  if (isPlaced()) return new Map(files.map(file => [file, timeAlone(file)]));
  const answered = new Map<string, number | undefined>();
  for (const { dir, files: batch } of batchesOf(files, folders)) {
    let left = batch;
    // Each file still left alone has git read as many commits as were read
    // so far, so that many for each are read for all at once next
    for (let most = COMMITS_PER_FILE * left.length; left.length >= MIN_TOGETHER; most *= left.length) {
      const commits = readCommits(dir, left, most);
      if (!commits) break;
      for (const file of left) {
        const time = lastChange(commits, file.name);
        if (time) answered.set(file.path, time);
      }
      left = left.filter(file => !answered.has(file.path));
      if (commits.size < most) break;
    }
    for (const file of left) answered.set(file.path, timeAlone(file.path));
  }
  return answered;
}

function timeAlone(file: string): number | undefined {
  const { dir, spec } = alone(file);
  const seconds = Number((git(dir, [...LOG, '-1', '--format=%ct', '--', spec]) || '').trim());
  return seconds > 0 ? seconds * 1000 : undefined;
}

/** A commit: when, its parents, and each file asked about that differs from
 *  any of theirs, as the mode and contents it has in this one */
interface Commit { time: number; parents: string[]; files: Map<string, string> }

/** The last `most` commits, by their ids, the checked-out one first */
function readCommits(dir: string, files: readonly BatchFile[], most: number): Map<string, Commit> | undefined {
  // --full-history and --sparse, so it gives every commit, with its own
  // parents, and reads none past `most`: it otherwise leaves out those that
  // change none of the files, and a side of a merge by all of them together
  const log = git(dir, [...LOG, '-n' + most, '--full-history', '--sparse', '-m', '--raw', '--no-abbrev', '--no-renames', '-z', '--format=%x01%H %P %ct', '--', ...files.map(file => file.spec)], MAX_LOG_BYTES);
  if (typeof log !== 'string') return undefined;
  const commits = new Map<string, Commit>();
  let commit: Commit | undefined;
  const parts = log.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].replace(/^\n+/, '');
    if (part.startsWith('\x01')) {
      const ids = part.slice(1).split(' ').filter(Boolean);
      const time = Number(ids.pop()) * 1000;
      // A merge is given again for each parent it differs from
      commit = commits.get(ids[0]) ?? { time, parents: ids.slice(1), files: new Map() };
      commits.set(ids[0], commit);
    } else if (part.startsWith(':')) {
      // `:mode mode contents contents letter`, before and after, then its name
      const [, mode, , contents] = part.split(' ');
      commit?.files.set(gitName(parts[++i]), mode + ' ' + contents);
    }
  }
  return commits;
}

/**
 * When `name` was last committed, as `git log -1` has it for a file alone:
 * from the checked-out commit back, each time to the first parent with the
 * same file, till a commit none of whose parents has it. So a merge that
 * keeps one side's file is passed by, down that side, and one that writes
 * another is the answer. undefined where `commits` don't go back that far.
 */
function lastChange(commits: Map<string, Commit>, name: string): number | undefined {
  let commit = commits.values().next().value;
  while (commit) {
    const file = commit.files.get(name);
    const { parents }: Commit = commit;
    // As in all its parents
    if (file === undefined) commit = commits.get(parents[0]);
    // Since replaced by a folder, whose files these don't tell of
    else if (file.startsWith('000000')) return undefined;
    else {
      let same: Commit | undefined;
      // One parent's differs, or it wouldn't be listed
      if (parents.length > 1) for (const parent of parents) {
        const had = fileIn(commits, parent, name);
        if (had === undefined) return undefined;
        if (had === file) { same = commits.get(parent); break; }
      }
      if (!same) return commit.time;
      commit = same;
    }
  }
  return undefined;
}

/** `name`'s mode and contents in the commit `id`, '' where it has no such
 *  file, or undefined where `commits` don't go back far enough to tell */
function fileIn(commits: Map<string, Commit>, id: string, name: string): string | undefined {
  for (let commit = commits.get(id); commit; commit = commits.get(commit.parents[0])) {
    const file = commit.files.get(name);
    if (file !== undefined) return file;
    if (!commit.parents.length) return '';
  }
  return undefined;
}

/** A folder's real path, and the folder of its repository, the nearest at or
 *  above it with a .git, and its drive, as git looks for none on another */
interface Folder { real: string; top: string; drive: number }
/** Files git is asked about together, from `dir`, by their `spec`s, and whose
 *  names it gives as `name`, from the top of their repository */
interface Batch { dir: string; files: BatchFile[] }
interface BatchFile { path: string; spec: string; name: string }

/** `files` by repository, but those in none */
function batchesOf(files: readonly string[], folders: Map<string, Folder | undefined>): Batch[] {
  const batches: Batch[] = [];
  const open = new Map<string, Batch & { from: string; length: number }>();
  for (const file of files) {
    const dir = path.dirname(file);
    if (!folders.has(dir)) folders.set(dir, folderOf(dir));
    const folder = folders.get(dir);
    if (!folder) continue;
    const place = folder.top + '\0' + folder.drive;
    const real = path.join(folder.real, path.basename(file));
    let batch = open.get(place);
    const specFrom = (from: string) => literal(slashed(path.relative(from, real)));
    // Its quotes and the space before it too
    if (!batch || batch.length + specFrom(batch.from).length + 3 > MAX_NAMES) {
      batch = { dir, files: [], from: folder.real, length: 0 };
      open.set(place, batch);
      batches.push(batch);
    }
    const spec = specFrom(batch.from);
    batch.files.push({ path: file, spec, name: gitName(slashed(path.relative(folder.top, real))) });
    batch.length += spec.length + 3;
  }
  return batches;
}

function folderOf(dir: string): Folder | undefined {
  try {
    const real = realpathSync.native(dir);
    let top = real;
    while (!existsSync(path.join(top, '.git'))) {
      const above = path.dirname(top);
      if (above === top) return undefined;
      top = above;
    }
    return { real, top, drive: statSync(real).dev };
  } catch {
    return undefined;
  }
}

const alone = (file: string) => ({ dir: path.dirname(file), spec: literal(path.basename(file)) });
// Literal, as git otherwise reads `b[1].csv` as a pattern
const literal = (name: string) => ':(literal)' + name;
const slashed = (name: string) => name.split(path.sep).join('/');
const namesIn = (output: string) => output.split('\0').filter(Boolean).map(gitName);
// macOS may give `é` as two characters where git, there, gives one
const gitName = (name: string) => process.platform === 'darwin' ? name.normalize('NFC') : name;
