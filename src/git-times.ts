// -----------------------------------------------------------
// When git last committed a file, for a values file's from= (see
// values.ts): a clone or checkout writes files in any order, so their
// times say nothing of which was written first, but their commits do.
// Asked only where the times say a values file is older than its script,
// and kept by each file's time for ten seconds, as a commit changes no
// file's time.
// -----------------------------------------------------------

import { execFileSync } from 'child_process';
import * as path from 'path';

// A commit changes no file's time, so an answer is kept only briefly
const KEEP_MS = 10_000;
const committed = new Map<string, { time: number | undefined; at: number }>();

/** git's output for `args`, run in `dir`, or undefined where it fails */
function git(dir: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
}

/**
 * When git last committed `file`, in milliseconds, where git tracks it and
 * it has no changes since; undefined where it isn't in a repository, isn't
 * tracked, or has changes, as an edited script. `modified`, the file's
 * time, keys the answer, which a change to the file makes new.
 */
export function committedTime(file: string, modified: number): number | undefined {
  const key = file + '\0' + modified;
  const now = Date.now();
  const kept = committed.get(key);
  if (kept && now - kept.at < KEEP_MS) return kept.time;
  const dir = path.dirname(file);
  // Literal, as git otherwise reads `b[1].csv` as a pattern
  const spec = ':(literal)' + path.basename(file);
  let time: number | undefined;
  // Tracked, as ls-files names it, and unchanged, as status lists nothing
  if (git(dir, ['ls-files', '--error-unmatch', '--', spec]) !== undefined && git(dir, ['status', '--porcelain', '--', spec]) === '') {
    const seconds = Number(git(dir, ['log', '-1', '--format=%ct', '--', spec])?.trim());
    if (seconds > 0) time = seconds * 1000;
  }
  if (committed.size > 1000) committed.clear();
  committed.set(key, { time, at: now });
  return time;
}
