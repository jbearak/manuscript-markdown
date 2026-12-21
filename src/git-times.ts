// -----------------------------------------------------------
// When git last committed a file, for a values file's from= (see
// values.ts): a clone or checkout writes files in any order, so their
// times say nothing of which was written first, but their commits do.
// Asked only where the times say a values file is older than its script,
// and kept by each file's time, so git runs once per change.
// -----------------------------------------------------------

import { execFileSync } from 'child_process';
import * as path from 'path';

const committed = new Map<string, number | undefined>();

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
  if (committed.has(key)) return committed.get(key);
  const dir = path.dirname(file);
  const name = path.basename(file);
  let time: number | undefined;
  // Tracked, as ls-files names it, and unchanged, as status lists nothing
  if (git(dir, ['ls-files', '--error-unmatch', '--', name]) !== undefined && git(dir, ['status', '--porcelain', '--', name]) === '') {
    const seconds = Number(git(dir, ['log', '-1', '--format=%ct', '--', name])?.trim());
    if (seconds > 0) time = seconds * 1000;
  }
  if (committed.size > 1000) committed.clear();
  committed.set(key, time);
  return time;
}
