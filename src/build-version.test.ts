import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { build_commit } from '../scripts/build-binary';
import { registerBuildCommit, versionText } from './cli';

const { version } = require('../package.json');

describe('--version', () => {
  afterEach(() => registerBuildCommit(undefined));

  test('is the version, then a build\'s commit where it has one', () => {
    expect(versionText()).toBe(version);
    registerBuildCommit('92d7249a');
    expect(versionText()).toBe(version + ' (92d7249a)');
  });
});

describe('the commit a build is told of by', () => {
  let dir: string;
  const env = { ...process.env };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  beforeEach(() => {
    // A hook or `git rebase -x` names the real repository in these, which
    // git would then change in place of the folder's
    for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-version-'));
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'one');
  });
  afterEach(() => {
    Object.assign(process.env, env);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('is its first eight digits, but a release\'s, tagged with its version, has none', () => {
    const commit = git('rev-parse', 'HEAD').slice(0, 8);
    expect(build_commit(dir, '2.1.0')).toBe(commit);
    git('tag', 'v2.0.0');
    expect(build_commit(dir, '2.1.0')).toBe(commit);
    git('tag', '-a', 'v2.1.0', '-m', 'release');
    expect(build_commit(dir, '2.1.0')).toBeUndefined();
    git('commit', '-q', '--allow-empty', '-m', 'two');
    expect(build_commit(dir, '2.1.0')).toBe(git('rev-parse', 'HEAD').slice(0, 8));
  });

  test('is none without git, or outside a checkout, though a repository holds the folder', () => {
    fs.mkdirSync(path.join(dir, 'archive'));
    expect(build_commit(path.join(dir, 'archive'), '2.1.0')).toBeUndefined();
    process.env.PATH = path.join(dir, 'archive');
    expect(build_commit(dir, '2.1.0')).toBeUndefined();
    process.env.PATH = env.PATH;
    fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
    expect(build_commit(dir, '2.1.0')).toBeUndefined();
  });
});
