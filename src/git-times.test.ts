import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as child_process from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { committedLater } from './git-times';

let root = '';
beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-times-'))); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const runGit = child_process.execFileSync;
const git = (dir: string, args: string[], input?: string, at = 100) => runGit('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', '-c', 'protocol.file.allow=always', ...args], {
  encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, GIT_COMMITTER_DATE: at + 1_700_000_000 + ' +0000' },
});

/** A file of a commit: its text, with a last `*` where it can be run */
type Files = Record<string, string>;
interface MadeCommit { at: number; parents: number[]; files: Files }

/** A repository of `commits`, each with its parents, by their places, and
 *  every file it has, the last checked out */
function repository(name: string, commits: MadeCommit[]): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main', '.']);
  const lines: string[] = [];
  for (const [i, { at, parents, files }] of commits.entries()) {
    lines.push('commit refs/heads/main', 'mark :' + (i + 1), 'committer t <t@example.com> ' + (at + 1_700_000_000) + ' +0000', 'data 0');
    lines.push('from ' + (parents.length ? ':' + (parents[0] + 1) : '0'.repeat(40)), ...parents.slice(1).map(parent => 'merge :' + (parent + 1)), 'deleteall');
    for (const [file, text] of Object.entries(files)) lines.push('M ' + (text.endsWith('*') ? '100755' : '100644') + ' inline ' + JSON.stringify(file), 'data ' + text.length, text);
  }
  git(dir, ['fast-import', '--quiet', '--force'], lines.join('\n') + '\n');
  git(dir, ['reset', '-q', '--hard', 'main']);
  return dir;
}

// Each call asks as if long after the last, so nothing it kept is given
let clock = Date.now();
const now = spyOn(Date, 'now');
afterAll(() => now.mockRestore());
/** What committedLater says of every pair of `files`, all asked at once, and
 *  the runs of git it took */
function askAll(files: string[]) {
  now.mockReturnValue(clock += 11_000);
  const dated = files.map(file => ({ path: file, modified: fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0 }));
  const runs = spyOn(child_process, 'execFileSync');
  try {
    const later = committedLater(dated.flatMap(a => dated.map(b => [a, b] as const)));
    return { later, runs: runs.mock.calls.map(call => call[1] as string[]) };
  } finally {
    runs.mockRestore();
  }
}
/** The same, from when each was committed */
const expected = (times: (number | undefined)[]) => times.flatMap(a => times.map(b => (a === undefined || b === undefined ? undefined : b > a)));

afterEach(() => { now.mockReset(); });

describe('files asked about at once', () => {
  test('have the commits each has alone, by the side of a merge each came from', () => {
    const base = { first: '0', taken: '0', kept: '0', written: '0', twice: '0', undone: '0', back: '0', mode: '0', again: '0' };
    const { again: _, ...gone } = base;
    const main = { ...base, written: '1', twice: '1', undone: '1' };
    const side = { ...base, taken: '1', kept: '1', written: '2', back: '1' };
    const merged = { ...base, taken: '1', written: '12', twice: '1' };
    const dir = repository('merge', [
      { at: 100, parents: [], files: base },
      { at: 200, parents: [0], files: { ...gone, written: '1', twice: '1', undone: '1' } },
      { at: 300, parents: [0], files: side },
      { at: 400, parents: [1], files: { ...main, undone: '0' } },
      { at: 500, parents: [2], files: { ...side, twice: '1', back: '0' } },
      { at: 600, parents: [3, 4], files: merged },
      { at: 700, parents: [5], files: { ...merged, mode: '0*' } },
    ]);
    const times = {
      first: 100,
      // The side's change, which the merge took, and one it left out
      taken: 300, kept: 100,
      // Neither side's text
      written: 600,
      // The same change on both sides: the first parent's
      twice: 200,
      // Changed and changed back, on the first parent's side and the other's
      undone: 400, back: 100,
      mode: 700,
      // Deleted, and made again with the same text
      again: 400,
    };
    const { later, runs } = askAll(Object.keys(times).map(file => path.join(dir, file)));
    expect(later).toEqual(expected(Object.values(times)));
    // The two the merge brought its first side are asked for alone
    expect(runs.slice(4).map(args => args.at(-1))).toEqual([':(literal)taken', ':(literal)written']);
  });

  test('are one moment\'s, though another paper with the same script was asked about before', () => {
    const files = { 'a.csv': '1', 'b.csv': '1', 's.R': '1' };
    const dir = repository('moved', [{ at: 100, parents: [], files: { 'b.csv': '1', 's.R': '0' } }, { at: 200, parents: [0], files }]);
    const [a, b, script] = Object.keys(files).map(name => ({ path: path.join(dir, name), modified: 1 }));
    now.mockReturnValue(clock += 11_000);
    expect(committedLater([[a, script]])).toEqual([false]);
    // The script's change is no longer committed, which changes no file's time
    git(dir, ['reset', '-q', '--soft', 'HEAD~']);
    expect(committedLater([[b, script]])).toEqual([undefined]);
    // Each pair is kept as it was, for ten seconds
    expect(committedLater([[a, script], [b, script]])).toEqual([false, undefined]);
    now.mockReturnValue(clock += 11_000);
    expect(committedLater([[a, script], [b, script]])).toEqual([undefined, undefined]);
  });

  test('go down the first side of a merge that has the file, though the other has them all', () => {
    const names = ['same', 'b', 'c', 'd'];
    const [main, side] = ['1', '2'].map(text => ({ same: '1', b: text, c: text, d: text }));
    const dir = repository('sides', [
      { at: 100, parents: [], files: { same: '0', b: '0', c: '0', d: '0' } },
      { at: 200, parents: [0], files: main },
      { at: 300, parents: [0], files: side },
      { at: 400, parents: [1, 2], files: side },
    ]);
    expect(askAll(names.map(name => path.join(dir, name))).later).toEqual(expected([200, 300, 300, 300]));
  });

  test('have the commits git log gives for each alone, in histories made at random', () => {
    let seed = 0;
    const random = (n: number) => {
      seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
      return ((seed ^ (seed >>> 13)) >>> 0) % n;
    };
    const names = ['a.csv', 'b[1].csv', '*.csv', 'sp ace/q\'uote.R', 'sp ace/été.R', '-dash.R', ':(top)x.R', 'sp ace/new\nline.R', 'c.csv', 'd.R']
      // Those Windows can have
      .filter(name => process.platform !== 'win32' || !/[*:\n]/.test(name));
    for (let round = 1; round <= 4; round++) {
      seed = round;
      const commits: MadeCommit[] = [];
      for (let i = 0; i < 60; i++) {
        const parents = i ? [i - 1 - random(Math.min(i, 3))] : [];
        if (i && !random(3)) parents.push(...[random(i), random(i)].filter((parent, k, all) => parent !== parents[0] && all.indexOf(parent) === k));
        const files: Files = {};
        for (const name of names) {
          // Few texts, so sides often have the same one by different commits
          const from = parents.length && random(parents.length > 1 ? 9 : 12) ? commits[parents[random(parents.length)]].files[name] : String(random(3)) + (random(4) ? '' : '*');
          if (from !== undefined && (random(30) || i === 59)) files[name] = from;
          else if (i === 59) files[name] = '9';
        }
        // Clocks that aren't in step, but no two commits' the same
        commits.push({ at: 1000 + i * 100 + random(300) * 100 + i, parents, files });
      }
      const dir = repository('random' + round, commits);
      const alone = names.map(name => Number(git(dir, ['log', '-1', '--format=%ct', '--', ':(literal)' + name])));
      expect(askAll(names.map(name => path.join(dir, name))).later).toEqual(expected(alone));
    }
  });

  test('say nothing of one git doesn\'t track, or with changes, or in no repository', () => {
    const files = { 'a.csv': '1', 'b.csv': '1', 'staged.csv': '1', 'edited.csv': '1', 'dropped.csv': '1', 'touched.csv': '1' };
    const dir = repository('states', [{ at: 100, parents: [], files }, { at: 200, parents: [0], files: { ...files, 'b.csv': '2' } }]);
    const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
    write('states/staged.csv', '2');
    git(dir, ['add', 'staged.csv']);
    write('states/edited.csv', '2');
    git(dir, ['rm', '-q', '--cached', 'dropped.csv']);
    fs.utimesSync(path.join(dir, 'touched.csv'), 5, 5);
    write('states/.git/info/exclude', 'ignored.csv\n');
    for (const file of ['states/new.csv', 'states/ignored.csv', 'loose/x.csv', 'loose/y.R']) write(file, '1');
    const inner = repository('states/inner', [{ at: 300, parents: [], files: { 'c.csv': '1' } }]);
    git(dir, ['worktree', 'add', '-q', '--detach', path.join(root, 'tree')]);
    git(dir, ['clone', '-q', '--depth', '1', 'file://' + dir, path.join(root, 'shallow')]);
    const at = (...names: string[]) => names.map(name => path.join(root, name));
    const { later, runs } = askAll([...at('states/a.csv', 'states/b.csv', 'states/touched.csv'), path.join(inner, 'c.csv'), ...at('tree/a.csv', 'tree/b.csv'),
      // A shallow clone's first commit is every file's
      ...at('shallow/a.csv', 'shallow/b.csv'),
      ...at('states/staged.csv', 'states/edited.csv', 'states/dropped.csv', 'states/new.csv', 'states/ignored.csv', 'states/gone.csv', 'loose/x.csv', 'loose/y.R')]);
    expect(later).toEqual(expected([100, 200, 100, 300, 100, 200, 200, 200, ...Array(8).fill(undefined)]));
    // Two runs for each of the four repositories, and one for each file's time,
    // fewer than four of any's
    expect(runs).toHaveLength(16);
    // A folder has the last commit of any file in it
    git(root, ['init', '-q', '-b', 'main', 'folder']);
    write('folder/code/x.R', '1');
    write('folder/m.csv', '1');
    git(path.join(root, 'folder'), ['add', '-A']);
    git(path.join(root, 'folder'), ['commit', '-qm', 'c']);
    write('folder/code/x.R', '2');
    git(path.join(root, 'folder'), ['commit', '-qam', 'c'], undefined, 200);
    expect(askAll(at('folder/code', 'folder/code/x.R', 'folder/m.csv')).later).toEqual(expected([200, 200, 100]));
    // A submodule has changes where it has a file git doesn't track
    git(path.join(root, 'folder'), ['submodule', '-q', 'add', dir, 'sub']);
    git(path.join(root, 'folder'), ['commit', '-qam', 'c'], undefined, 300);
    expect(askAll(at('folder/sub', 'folder/m.csv')).later).toEqual(expected([300, 100]));
    write('folder/sub/new.R', '1');
    expect(askAll(at('folder/sub', 'folder/m.csv')).later).toEqual(expected([undefined, 100]));
  });
});

describe('the runs of git', () => {
  const count = 30;
  const pairs = Array.from({ length: count }, (_, i) => ['results/r' + i + '.json', 'code/s' + i + '.R']);
  const files = Object.fromEntries(pairs.flat().map(name => [name, '1']));

  test('are as few for many files as for one', () => {
    const dir = repository('many', [{ at: 100, parents: [], files }, { at: 200, parents: [0], files: { ...files, 'code/s3.R': '2' } }]);
    const ask = () => {
      now.mockReturnValue(clock += 11_000);
      const runs = spyOn(child_process, 'execFileSync');
      const dated = pairs.map(pair => pair.map(name => ({ path: path.join(dir, name), modified: fs.statSync(path.join(dir, name)).mtimeMs })) as [{ path: string; modified: number }, { path: string; modified: number }]);
      const later = committedLater(dated);
      const first = runs.mock.calls.length;
      // Kept ten seconds, and by each file's time
      now.mockReturnValue(clock + 9_000);
      expect(committedLater(dated)).toEqual(later);
      expect(runs.mock.calls).toHaveLength(first);
      runs.mockRestore();
      return { later, runs: first };
    };
    // Its files, their changes, whether the clone is partial, and their commits
    expect(ask()).toEqual({ later: pairs.map((_, i) => i === 3), runs: 4 });
    // No commits are read where every script is edited, as each warning stands
    for (const [, script] of pairs) fs.writeFileSync(path.join(dir, script), '3');
    expect(ask()).toEqual({ later: pairs.map(() => undefined), runs: 2 });
  });

  test('are none in no repository, and one where git tracks none of them', () => {
    const loose = path.join(root, 'none');
    fs.mkdirSync(loose);
    const names = ['a.csv', 'b.R', 'c.csv', 'd.R'].map(name => path.join(loose, name));
    for (const name of names) fs.writeFileSync(name, '1');
    expect(askAll(names)).toMatchObject({ later: expected(Array(4).fill(undefined)), runs: [] });
    git(loose, ['init', '-q', '.']);
    expect(askAll(names).runs).toHaveLength(1);
  });

  test('read only as many commits as each file alone would', () => {
    // Five files, of which three haven't changed in 3,000 commits
    const old = { 'a.csv': '1', 'b.csv': '1', 'c.csv': '1', 'd.csv': '1', 'e.csv': '1' };
    const commits: MadeCommit[] = [{ at: 0, parents: [], files: old }, { at: 1, parents: [0], files: { ...old, 'c.csv': '2' } }];
    for (let i = 2; i < 3000; i++) commits.push({ at: i, parents: [i - 1], files: { ...commits[i - 1].files, log: String(i) } });
    for (const [k, name] of ['d.csv', 'e.csv'].entries()) commits.push({ at: 3000 + k, parents: [2999 + k], files: { ...commits[2999 + k].files, [name]: '2' } });
    const dir = repository('long', commits);
    const { later, runs } = askAll(Object.keys(old).map(name => path.join(dir, name)));
    expect(later).toEqual(expected([0, 0, 1, 3000, 3001]));
    // The last 500 for all five, then those three alone
    expect(runs.map(args => args.filter(arg => /^-n?\d/.test(arg)).join())).toEqual(['', '', '', '-n500', '-1', '-1', '-1']);
  });

  test('have no more names each than Windows starts one with', () => {
    const long = Array.from({ length: 250 }, (_, i) => 'r'.repeat(150) + i + '.csv');
    const dir = repository('names', [{ at: 100, parents: [], files: Object.fromEntries(long.map(name => [name, '1'])) }]);
    const { later, runs } = askAll(long.map(name => path.join(dir, name)));
    expect(later.every(answer => answer === false)).toBe(true);
    expect(runs).toHaveLength(12);
    for (const args of runs) expect(args.join(' ').length).toBeLessThan(20_000);
  });

  test('stop where there\'s no git, or it no longer answers', () => {
    const dir = repository('dead', [{ at: 100, parents: [], files }]);
    const dated = pairs.map(pair => pair.map(name => ({ path: path.join(dir, name), modified: 1 })) as [{ path: string; modified: number }, { path: string; modified: number }]);
    /** What's asked where every run of the command `failing` ends in `code` */
    const askWith = (failing: string, code: string) => {
      const run = spyOn(child_process, 'execFileSync').mockImplementation(((command: string, args: string[], options: object) => {
        if (args.includes(failing)) throw Object.assign(new Error(code), { code });
        return runGit(command, args, options);
      }) as typeof runGit);
      try {
        now.mockReturnValue(clock += 11_000);
        const later = committedLater(dated);
        for (const [, , options] of run.mock.calls) expect(options).toMatchObject({ timeout: 3000 });
        return { answered: later.filter(answer => answer !== undefined).length, runs: run.mock.calls.map(call => (call[1] as string[]).find(arg => /^(?:ls-files|status|config|log)$/.test(arg))) };
      } finally {
        run.mockRestore();
      }
    };
    expect(askWith('ls-files', 'ENOENT')).toEqual({ answered: 0, runs: ['ls-files'] });
    // One for many files may take too long where one alone doesn't, so the
    // first alone is asked for too
    expect(askWith('ls-files', 'ETIMEDOUT')).toEqual({ answered: 0, runs: ['ls-files', 'ls-files'] });
    expect(askWith('status', 'ETIMEDOUT')).toEqual({ answered: 0, runs: ['ls-files', 'status', 'ls-files', 'status'] });
    expect(askWith('log', 'ETIMEDOUT')).toEqual({ answered: 0, runs: ['ls-files', 'status', 'config', 'log', 'log'] });
    expect(askWith('-n6000', 'ETIMEDOUT')).toEqual({ answered: 30, runs: ['ls-files', 'status', 'config', ...Array(61).fill('log')] });
  });

  // As git before 2.45 can't be told to fetch nothing
  test('ask each file alone in a partial clone', () => {
    const files = { 'a.csv': '1', 'b.csv': '1', 'a.R': '1', 'b.R': '1' };
    const from = repository('whole', [{ at: 100, parents: [], files }, { at: 200, parents: [0], files: { ...files, log: '1' } }, { at: 300, parents: [1], files: { ...files, log: '2', 'a.R': '2' } }]);
    git(from, ['config', 'uploadpack.allowFilter', 'true']);
    git(from, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
    for (const filter of ['tree:0', 'blob:none']) {
      const dir = path.join(root, filter.replace(':', '-'));
      git(from, ['clone', '-q', '--filter=' + filter, 'file://' + from, dir]);
      // A worktree's settings are in the clone's folder, not in its own
      git(dir, ['worktree', 'add', '-q', '-b', 'other', dir + '-worktree']);
      for (const at of [dir, dir + '-worktree']) {
        const { later, runs } = askAll(Object.keys(files).map(name => path.join(at, name)));
        expect(later).toEqual(expected([100, 100, 300, 100]));
        expect(runs.flatMap(args => args.filter(arg => /^-n?\d/.test(arg)))).toEqual(['-1', '-1', '-1', '-1']);
      }
    }
  });
});
