/**
 * Takes papers to Word and back, and shows what comes back otherwise.
 *
 *   bun scripts/round-trip.ts ~/papers                 every .md in a folder
 *   bun scripts/round-trip.ts paper.md other.md
 *   bun scripts/round-trip.ts --random 5000 --seed 3   random papers
 *   bun scripts/round-trip.ts --pairs                  every two kinds of block
 *
 * A paper no one edits in Word must come back as it was, with each section
 * it includes and its .bib file, to the last byte. It only reads: nothing is
 * written, so it can be run on any papers, which shows more than tests can.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import fc from 'fast-check';
import { blockPairs } from '../test/block-pairs';
import { randomPaper } from '../test/random-paper';
import { changedFiles } from '../test/round-trip';

/** The first lines that differ */
function difference(was: string, came: string): string {
  const before = was.split('\n'), after = came.split('\n');
  let k = 0;
  while (before[k] === after[k]) k++;
  const line = (lines: string[]) => k < lines.length ? JSON.stringify(lines[k]).slice(0, 200) : '(the end)';
  return `  line ${k + 1}\n    - ${line(before)}\n    + ${line(after)}`;
}

function papersIn(path: string): string[] {
  if (!statSync(path).isDirectory()) return [resolve(path)];
  return readdirSync(path, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .flatMap(entry => entry.isDirectory() ? papersIn(join(path, entry.name)) : entry.isFile() && entry.name.endsWith('.md') ? [resolve(path, entry.name)] : []);
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined => { const at = args.indexOf(name); return at === -1 ? undefined : args.splice(at, 2)[1]; };
const random = option('--random'), seed = Number(option('--seed') ?? 1);
const pairs = args.indexOf('--pairs');
const papers: Array<[file: string, text: string]> = pairs !== -1 ? blockPairs(true) : random !== undefined
  ? fc.sample(randomPaper, { numRuns: Number(random), seed }).map((text, k) => [`random paper ${k + 1}`, text])
  : args.flatMap(papersIn).map(file => [file, readFileSync(file, 'utf8')]);
if (papers.length === 0) {
  console.error('Usage: bun scripts/round-trip.ts <file or folder>... | --random <papers> [--seed <seed>] | --pairs');
  process.exit(2);
}
let same = 0;
for (const [file, text] of papers) {
  let changed: Array<[string, string, string]> | undefined, failure: unknown;
  try { changed = await changedFiles(file, text); } catch (error) { failure = error; }
  if (changed?.length === 0) same++;
  else console.log((random === undefined && pairs === -1 ? relative(process.cwd(), file) : file) + (failure ? '\n  ' + String(failure) : '\n' + changed!.map(([name, was, came]) => (name === file ? '' : '  ' + name + '\n') + difference(was, came)).join('\n')));
}
console.log(`${same} of ${papers.length} came back as they were.`);
process.exit(same === papers.length ? 0 : 1);
