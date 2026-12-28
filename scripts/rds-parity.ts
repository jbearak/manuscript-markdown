// Checks what src/rds-read.ts writes of .rds files against what R does, with
// the script in src/rds-script.ts:
//   bun scripts/rds-parity.ts folder ...
// Each file's values and tables must be the same, or be left to R. With
// --write first, it writes R's beside each file, as for test/fixtures/rds.
// Needs Rscript, with jsonlite and broom. R on a Mac rounds a few numbers of 15
// digits otherwise than R elsewhere, so lengths of time can differ in the last.
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join, resolve } from 'path';
import { isDeepStrictEqual } from 'util';
import { parsed, tables } from '../test/fixtures/rds/same';
import { MAX_EMBED_CELLS } from '../src/html-table-parser';
import { NeedsR, readRds } from '../src/rds-read';
import { RDS_SCRIPT } from '../src/rds-script';
import { MAX_VALUES_FILE_BYTES } from '../src/values';

const write = process.argv[2] === '--write';
const files = process.argv.slice(write ? 3 : 2).flatMap(folder => readdirSync(folder, { recursive: true }).map(String).filter(name => /\.rds$/i.test(name)).map(name => resolve(folder, name)));
const dir = mkdtempSync(join(tmpdir(), 'rds-parity-'));
const PARTS = ['values', 'tables'] as const;
// The script once for each file, in one R: its own arguments, and an end that
// doesn't end R
const LOOP = `
script <- parse(text = readLines("script.R", encoding = "UTF-8"), keep.source = FALSE)
files <- readLines("files.txt", encoding = "UTF-8")
for (i in seq_along(files)) for (part in c("values", "tables")) {
  out <- file.path(part, i)
  env <- new.env(parent = globalenv())
  env$commandArgs <- function(...) c(files[i], out, "${MAX_VALUES_FILE_BYTES}", part, "${MAX_EMBED_CELLS}")
  env$quit <- function(save, status) stop(structure(class = c("ended", "condition"), list(message = "", call = NULL, status = status)))
  status <- tryCatch({ for (one in script) eval(one, env); 0 }, ended = function(e) e$status)
  writeLines(as.character(status), paste0(out, ".status"))
}`;
const counts: Record<string, number> = {};
const count = (what: string) => { counts[what] = (counts[what] ?? 0) + 1; };
let shown = 0;
const differ = (file: string, part: string, ours: unknown, theirs: unknown) => {
  count(part + ' differ');
  if (shown++ < 25) console.log(basename(file), part, difference(ours, theirs));
};
/** Where the two first differ, and what each has there */
function difference(ours: unknown, theirs: unknown, at = ''): string | undefined {
  if (ours && theirs && typeof ours === 'object' && typeof theirs === 'object') {
    for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
      const found = difference((ours as Record<string, unknown>)[key], (theirs as Record<string, unknown>)[key], at + '/' + key);
      if (found) return found;
    }
    if (Array.isArray(ours) === Array.isArray(theirs)) return undefined;
  } else if (ours === theirs) return undefined;
  return (at || '/') + '\n  here: ' + JSON.stringify(ours)?.slice(0, 200) + '\n  R:    ' + JSON.stringify(theirs)?.slice(0, 200);
}
try {
  writeFileSync(join(dir, 'script.R'), RDS_SCRIPT);
  writeFileSync(join(dir, 'files.txt'), files.join('\n') + '\n');
  writeFileSync(join(dir, 'loop.R'), LOOP);
  for (const part of PARTS) mkdirSync(join(dir, part));
  const run = spawnSync('Rscript', ['--no-init-file', 'loop.R'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr.slice(-2000));
  for (const [i, file] of files.entries()) for (const part of PARTS) {
    const at = join(dir, part, String(i + 1));
    const theirs = readFileSync(at, 'utf8');
    const read = readFileSync(at + '.status', 'utf8').trim() !== '3';
    if (write) writeFileSync(file.replace(/\.rds$/i, '.' + part + (read ? '.json' : '.txt')), theirs + '\n');
    let ours: string | undefined, error: string | undefined;
    try {
      ours = readRds(readFileSync(file), part, { maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS });
    } catch (e) {
      if (e instanceof NeedsR) { count(part + ' left to R'); continue; }
      if (!(e instanceof Error)) throw e;
      error = e.message;
    }
    if (ours === undefined || !read) {
      if (ours === undefined && !read) count(part + ' neither reads'); else differ(file, part, ours ?? error, theirs);
    } else if (part === 'values') {
      if (isDeepStrictEqual(parsed(ours), parsed(theirs))) count('values the same'); else differ(file, part, parsed(ours), parsed(theirs));
    } else {
      for (const { ours: mine, theirs: his, same } of tables(ours, theirs)) {
        if (same === true) count('tables the same'); else if (same) count('tables ' + same); else differ(file, part, mine, his);
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(counts);
if (Object.keys(counts).some(what => what.endsWith('differ'))) process.exitCode = 1;
