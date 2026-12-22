// Reads .rds files' values and tables with the user's own R: finds Rscript, runs
// rds-script.ts, one file at a time, and keeps each file's JSON in a folder.
// Whether it may run at all is rds-values.ts's to say. Loaded the first time
// R is to run (out/rds.js, see esbuild.mjs).
//
// - A file is read once for each version of it, and part (see RdsPart), by
//   its path, size, time and the script's text. One that failed is read again only once it changes,
//   or reset() is called.
// - Rscript is started with its path and arguments as they are, never
//   through a shell, and the file's path is an argument, never R code. The
//   path is absolute, so it can't start with a dash.
// - R's --no-init-file and --no-site-file keep any .Rprofile and
//   Rprofile.site from running, and --no-restore a saved workspace from being
//   loaded. Not --vanilla, which also skips ~/.Renviron, which runs nothing,
//   and where a user or a server names the library that holds jsonlite and
//   broom. R runs in the cache folder, so a project's own .Renviron isn't
//   read in place of the user's.
// - The script opens no .rds file with an R that runs code from one as it's
//   opened (see rds-script.ts).
// - The JSON is written beside its place and renamed there once complete.
import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { RDS_SCRIPT } from './rds-script';
import { rdsStamp, readingRds, type RdsConverter, type RdsPart } from './rds-values';

const TIME_LIMIT_MS = 60_000;
/** The files kept, and their bytes in all, past which the oldest go, but
 *  none used in the last hour, so two windows don't each remove what the
 *  other is showing */
const MAX_KEPT = 100;
const MAX_KEPT_BYTES = 256 * 1_048_576;
const RECENT_MS = 3_600_000;

const digest = (...parts: string[]): string => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 40);
const SCRIPT_VERSION = digest(RDS_SCRIPT);

export interface RdsConverterOptions {
  /** The folder for the JSON, which only this module writes in */
  dir: string;
  /** Rscript's path, as set, or '' to look for it */
  rscript?: () => string;
  /** Told of each file R finished with, read or not */
  onRead?: (file: string, part: RdsPart) => void;
  timeLimitMs?: number;
  /** The most bytes of JSON, a values file's own limit */
  maxBytes: number;
  /** The most cells an embedded table may have */
  maxCells: number;
}

const isFile = (file: string): boolean => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};

/** Where Rscript is: the first on PATH, else in the places R's installers
 *  put it, the newest of Windows' versions. `has` and `list` say what files
 *  there are. */
export function findRscript(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  has: (file: string) => boolean = isFile,
  list: (dir: string) => string[] = dir => { try { return fs.readdirSync(dir); } catch { return []; } },
): string | undefined {
  const windows = platform === 'win32';
  const { join, isAbsolute } = windows ? path.win32 : path.posix;
  const name = windows ? 'Rscript.exe' : 'Rscript';
  const variable = (wanted: string) => env[Object.keys(env).find(key => windows ? key.toLowerCase() === wanted.toLowerCase() : key === wanted) ?? wanted];
  // Not a folder relative to wherever this runs, as . is
  const folders = (variable('PATH') ?? '').split(windows ? ';' : ':').filter(folder => isAbsolute(folder));
  if (windows) {
    const version = (folder: string) => folder.match(/\d+/g)?.map(Number) ?? [];
    const newest = (a: string, b: string) => {
      const [x, y] = [version(a), version(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
      return 0;
    };
    const local = variable('LOCALAPPDATA');
    const roots = [variable('ProgramFiles'), variable('ProgramW6432'), local && join(local, 'Programs')].filter((root): root is string => !!root).map(root => join(root, 'R'));
    const versions = roots.flatMap(root => list(root).filter(folder => /^R-\d/.test(folder)).map(folder => ({ root, folder })))
      .sort((a, b) => newest(a.folder, b.folder));
    for (const { root, folder } of versions) folders.push(join(root, folder, 'bin'));
  } else {
    folders.push('/usr/local/bin', '/opt/homebrew/bin', '/Library/Frameworks/R.framework/Resources/bin', '/usr/bin');
  }
  return folders.map(folder => join(folder, name)).find(has);
}

interface Run { code: number | null; stderr: string; stopped?: 'time' | 'reset' }

/** Runs Rscript and waits for it, at most `timeLimitMs`, or until `signal` */
function run(rscript: string, args: string[], cwd: string, timeLimitMs: number, signal: AbortSignal): Promise<Run> {
  return new Promise(resolve => {
    let stderr = '';
    const child = spawn(rscript, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const end = (code: number | null, stopped?: Run['stopped']) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', reset);
      resolve({ code, stderr, stopped });
    };
    const stop = (why: 'time' | 'reset') => {
      // Windows' Rscript.exe starts R as another process, which outlives it
      if (process.platform === 'win32' && child.pid) spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else child.kill('SIGKILL');
      child.stderr.destroy();
      end(null, why);
    };
    const reset = () => stop('reset');
    const timer = setTimeout(() => stop('time'), timeLimitMs);
    signal.addEventListener('abort', reset, { once: true });
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr = (stderr + text).slice(-2000); });
    child.on('error', error => { stderr = error.message; end(null); });
    child.on('close', code => end(code));
  });
}

/** The start of the text file at `file`, or '' */
function startOf(file: string): string {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(4000);
      return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0)).trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** Removes what's past MAX_KEPT and MAX_KEPT_BYTES in `dir`, the longest
 *  unused first, and any file a run that ended badly left */
function prune(dir: string): void {
  const now = Date.now();
  let count = 0;
  let bytes = 0;
  const files = fs.readdirSync(dir).flatMap(name => {
    const file = path.join(dir, name);
    try { return [{ file, stat: fs.statSync(file) }]; } catch { return []; }
  }).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  for (const { file, stat } of files) {
    const done = file.endsWith('.json');
    if (done) { count++; bytes += stat.size; }
    if (now - stat.mtimeMs < RECENT_MS || done && count <= MAX_KEPT && bytes <= MAX_KEPT_BYTES) continue;
    try { fs.unlinkSync(file); } catch { /* another window's, still open */ }
  }
}

export function createRdsConverter({ dir, rscript = () => '', onRead, timeLimitMs = TIME_LIMIT_MS, maxBytes, maxCells }: RdsConverterOptions): RdsConverter {
  // Each file's last failure, by its part (see idOf) and the version of it that failed
  const failed = new Map<string, { key: string; message: string }>();
  // Those kept that hold a table's error a package may mend (see
  // rds-script.ts), which another session, or reset(), reads again
  const partial = new Map<string, string>();
  const partialAt = (key: string) => path.join(dir, key + '.partial.json');
  // The files R is reading, or will
  const pending = new Map<string, { key: string; stop: AbortController; done: Promise<void> }>();
  let last: Promise<void> = Promise.resolve();

  const idOf = (file: string, part: RdsPart) => part + ' ' + file;
  const keyOf = (file: string, part: RdsPart): string | undefined => {
    const stamp = rdsStamp(file);
    return stamp && digest(SCRIPT_VERSION, part, file, stamp);
  };
  const keptAt = (key: string) => path.join(dir, key + '.json');

  /** Reads `file` into the folder: why it couldn't, or undefined */
  async function convert(file: string, part: RdsPart, key: string, signal: AbortSignal): Promise<string | undefined> {
    // Whatever settings.json has in its place
    const set: unknown = rscript();
    const chosen = typeof set === 'string' ? set.trim() : '';
    const program = chosen || findRscript();
    if (!program) return 'Rscript wasn\'t found. Install R from https://www.r-project.org and run Developer: Reload Window, or set manuscriptMarkdown.values.rscriptPath to where Rscript is. On the command line, put it on your PATH.';
    if (chosen && !(path.isAbsolute(chosen) && isFile(chosen))) return 'manuscriptMarkdown.values.rscriptPath must be the full path of Rscript, and there\'s no file at ' + chosen + '.';
    const base = key + '-' + randomBytes(4).toString('hex');
    // Named from the folder R runs in, as R's own front end splits a
    // script's path at some characters, and written for this run alone
    const script = base + '.R';
    const written = path.join(dir, base + '.tmp');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, script), RDS_SCRIPT);
      const { code, stderr, stopped } = await run(program, ['--no-save', '--no-restore', '--no-init-file', '--no-site-file', script, file, written, String(maxBytes), part, String(maxCells)], dir, timeLimitMs, signal);
      if (stopped === 'time') return 'R was stopped after ' + timeLimitMs / 1000 + ' seconds. Save only what the ' + (part === 'values' ? 'text needs' : 'paper shows') + ', as broom::tidy() of a large model.';
      if (stopped) return undefined;
      // The script's own message
      if (code === 3) return startOf(written) || 'R stopped.';
      if (code !== 0 && code !== 4) return 'Rscript stopped' + (code === null ? '' : ' with status ' + code) + (stderr.trim() ? ': ' + stderr.trim().replace(/\s+/g, ' ') : '.');
      if (!isFile(written)) return 'Rscript ended without writing its ' + part + '.';
      if (fs.statSync(written).size > maxBytes) return 'Its ' + part + ' are more than the ' + maxBytes / 1_048_576 + ' MB ' + (part === 'values' ? 'a values file' : 'they') + ' can be, as JSON.';
      // Of a version since replaced: json() asks for the new one
      if (keyOf(file, part) !== key) return undefined;
      const kept = code === 4 ? partialAt(key) : keptAt(key);
      // Unless another window has just written the same
      try { fs.renameSync(written, kept); } catch (error) { if (!isFile(kept)) throw error; }
      if (code === 4) partial.set(idOf(file, part), key);
      prune(dir);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    } finally {
      for (const name of [script, base + '.tmp']) {
        // Windows' R may hold it a moment after it's stopped; prune takes it later
        try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* still open */ }
      }
    }
  }

  function start(file: string, part: RdsPart, key: string): void {
    const id = idOf(file, part);
    // A version R hadn't finished with, now replaced
    pending.get(id)?.stop.abort();
    const stop = new AbortController();
    const done = last.then(async () => {
      if (stop.signal.aborted) return;
      const message = await convert(file, part, key, stop.signal);
      if (stop.signal.aborted) return;
      if (message !== undefined) failed.set(id, { key, message: (part === 'values' ? 'Values file ' + path.basename(file) : 'it') + ' wasn\'t read with R. ' + message });
      pending.delete(id);
      // A preview that can't refresh doesn't change what R read
      try { onRead?.(file, part); } catch { /* not a reader's to handle */ }
    });
    pending.set(id, { key, stop, done });
    // Whatever goes wrong with one, the next is read
    last = done.catch(() => undefined);
  }

  return {
    json(file, part = 'values') {
      const id = idOf(file, part);
      const key = keyOf(file, part);
      if (!key) return undefined;
      const at = partial.get(id) === key ? partialAt(key) : keptAt(key);
      try {
        const kept = fs.statSync(at);
        // Used, so not among the oldest
        if (Date.now() - kept.mtimeMs > RECENT_MS / 2) fs.utimesSync(at, new Date(), new Date());
        return { file: at };
      } catch { /* not read yet */ }
      const failure = failed.get(id);
      if (failure?.key === key) return { message: failure.message };
      if (pending.get(id)?.key !== key) start(file, part, key);
      return readingRds(file);
    },
    settled: (file, part = 'values') => pending.get(idOf(file, part))?.done ?? Promise.resolve(),
    reset() {
      for (const { stop } of pending.values()) stop.abort();
      pending.clear();
      failed.clear();
      partial.clear();
    },
  };
}
