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

/** A file, and its time, in milliseconds */
export interface DatedFile { path: string; modified: number }
type Pair = readonly [DatedFile, DatedFile];

// A commit changes no file's time, so an answer is kept only briefly, by both
// files' times. It's of the pair, as one kept for each file would compare
// what git said at two moments, between which HEAD may have moved
const KEEP_MS = 10_000;
const kept = new Map<string, { later: boolean | undefined; at: number }>();
const keyOf = (pair: Pair) => pair.map(file => file.path + '\0' + file.modified).join('\0');

// The most characters of files' names in one run, as Windows starts none
// with 32,767 or more in all
const MAX_NAMES = 16_000;
// The commits read for each file, which take git no longer than it takes to
// start, so reading them for all at once is no slower than for each alone
const COMMITS_PER_FILE = 100;
// Fewer files than this are asked for their commits one by one
const MIN_TOGETHER = 4;

// git's log, whatever the user's settings add to it or leave out: a check of
// signatures, a file's earlier names, a first commit's files and how a merge
// is compared
const LOG = [...['log.showSignature=false', 'log.follow=false', 'log.showRoot=true', 'log.diffMerges=separate', 'diff.relative=false'].flatMap(setting => ['-c', setting]), 'log'];

// Whether no more is asked for now, as there's no git, or it no longer answers
let isOver = false;

/** git's output for `args`, run in `dir`, or undefined where it fails. One
 *  that takes too long is the last, but not one for `many` files, as one
 *  alone may be quicker, or the first run just slow to start */
function git(dir: string, args: string[], many?: { maxBuffer?: number }): string | undefined {
  if (isOver) return undefined;
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], ...many });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    isOver = code === 'ENOENT' || code === 'ETIMEDOUT' && !many;
    return undefined;
  }
}

/**
 * For each pair of files, whether git committed the second after the first,
 * where it tracks both and neither has changes since; undefined where either
 * isn't in a repository, isn't tracked, or has changes, as an edited script,
 * or git doesn't answer.
 */
export function committedLater(pairs: readonly Pair[]): (boolean | undefined)[] {
  const now = Date.now();
  for (const [key, { at }] of kept) if (now - at >= KEEP_MS) kept.delete(key);
  const due = pairs.filter(pair => !kept.has(keyOf(pair)));
  if (due.length) {
    const later = ask(due);
    for (const [i, pair] of due.entries()) kept.set(keyOf(pair), { later: later[i], at: now });
  }
  return pairs.map(pair => kept.get(keyOf(pair))!.later);
}

function ask(pairs: readonly Pair[]): (boolean | undefined)[] {
  isOver = false;
  const batches = batchesOf(new Set(pairs.flat().map(file => file.path)));
  const unchanged = new Set<string>();
  for (const batch of batches) {
    const names = unchangedNames(batch);
    batch.isSettled = !!names;
    for (const file of batch.files) if (names ? names.has(file.name) : unchangedAlone(file.path)) unchanged.add(file.path);
  }
  // No commits read for a pair whose script, say, is edited
  const wanted = new Set(pairs.filter(pair => pair.every(file => unchanged.has(file.path))).flat().map(file => file.path));
  const times = new Map<string, number>();
  for (const { dir, files, isSettled } of batches) {
    let left = files.filter(file => wanted.has(file.path));
    // Each file still left alone has git read as many commits as were read
    // so far, so that many for each are read for all at once next
    const isTogether = isSettled && left.length >= MIN_TOGETHER && !isPartial(dir);
    for (let most = COMMITS_PER_FILE * left.length; isTogether && left.length >= MIN_TOGETHER; most *= left.length) {
      const read = lastCommits(dir, left, most);
      if (!read) break;
      for (const file of left) if (read.has(file.name)) times.set(file.path, read.get(file.name) || timeAlone(file.path));
      left = left.filter(file => !read.has(file.name));
    }
    for (const file of left) times.set(file.path, timeAlone(file.path));
  }
  return pairs.map(pair => {
    const [first, second] = pair.map(file => times.get(file.path));
    return first && second ? second > first : undefined;
  });
}

/** The text of the file with this ID in the repository `dir` is in, if any,
 *  as any commit has it */
export function committedText(dir: string, id: string): string | undefined {
  isOver = false;
  return git(dir, ['cat-file', 'blob', id], { maxBuffer: 64 * 1024 * 1024 });
}

function unchangedAlone(file: string): boolean {
  const { dir, spec } = alone(file);
  // Tracked, as ls-files names it, and unchanged, as status lists nothing
  return git(dir, ['ls-files', '--error-unmatch', '--', spec]) !== undefined && git(dir, ['status', '--porcelain', '--', spec]) === '';
}

/** The names of those of `batch`'s files that git tracks and that have no
 *  changes, or undefined where it doesn't say, so each is asked alone */
function unchangedNames({ dir, files }: Batch): Set<string> | undefined {
  const listed = git(dir, ['ls-files', '-z', '--full-name', '--', ...files.map(file => file.spec)], {});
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
  const changes = git(dir, ['status', '--porcelain', '-z', '--no-renames', '--', ...files.filter(file => tracked.has(file.name)).map(file => file.spec)], {});
  if (changes === undefined) return undefined;
  // Each after two letters for its change and a space
  for (const change of namesIn(changes)) tracked.delete(change.slice(3));
  return tracked;
}

/** When git last committed `file`, in milliseconds, or 0 where it doesn't say */
function timeAlone(file: string): number {
  const { dir, spec } = alone(file);
  return Number(git(dir, [...LOG, '-1', '--format=%ct', '--', spec])?.trim() ?? 0) * 1000;
}

/** Whether `dir` is in a partial clone. Git fetches what one lacks, commit by
 *  commit, for a log of many files' names: old folders, and before 2.27, old
 *  files' text too. That's longer than for each file alone. */
function isPartial(dir: string): boolean {
  return !!git(dir, ['config', '--get-regexp', 'partialclonefilter$'], {});
}

/**
 * When each of `files`, by its name, was last committed, in milliseconds, as
 * the last `most` commits have it, down the first side of each merge, as git
 * goes for a file alone where that side has the same one; 0 where a merge
 * brought it, whose other sides aren't read, so it's asked alone.
 */
function lastCommits(dir: string, files: readonly BatchFile[], most: number): Map<string, number> | undefined {
  // --sparse, as `most` otherwise counts only the commits that change a file,
  // however many are read for them
  const log = git(dir, [...LOG, '-n' + most, '--first-parent', '-m', '--sparse', '--name-only', '--no-renames', '-z', '--format=%x00%ct %P', '--', ...files.map(file => file.spec)],
    { maxBuffer: 64 * 1_048_576 });
  if (log === undefined) return undefined;
  const times = new Map<string, number>();
  for (const commit of log.slice(1).split('\0\0')) {
    const [about, ...names] = commit.split('\0');
    const [seconds, ...parents] = about.trim().split(' ');
    // The first name is on a line of its own
    for (const [i, given] of names.entries()) {
      const name = gitName(i ? given : given.slice(1));
      if (!times.has(name)) times.set(name, parents.length > 1 ? 0 : Number(seconds) * 1000);
    }
  }
  return times;
}

/** Files git is asked about together, from `dir`, by their `spec`s, and whose
 *  names it gives as `name`, from the top of their repository. `isSettled`
 *  once it has said which are unchanged, by those names */
interface Batch { dir: string; files: BatchFile[]; isSettled?: boolean }
interface BatchFile { path: string; spec: string; name: string }

/** `files` by repository, but those in none */
function batchesOf(files: ReadonlySet<string>): Batch[] {
  const folders = new Map<string, Folder | undefined>();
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

/** A folder's real path, and the folder of its repository, the nearest at or
 *  above it with a .git, and its drive, as git looks for none on another */
interface Folder { real: string; top: string; drive: number }

function folderOf(dir: string): Folder | undefined {
  try {
    const real = realpathSync.native(dir);
    let top = real;
    // Each on its own where git may be told to look elsewhere than there
    const isPlaced = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES'].some(name => process.env[name]);
    while (!isPlaced && !existsSync(path.join(top, '.git'))) {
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
