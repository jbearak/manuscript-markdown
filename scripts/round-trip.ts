/**
 * Takes papers to Word and back, and shows what comes back otherwise.
 *
 *   bun scripts/round-trip.ts ~/papers                 every .md in a folder
 *   bun scripts/round-trip.ts paper.md other.md
 *   bun scripts/round-trip.ts --random 5000 --seed 3   random papers
 *   bun scripts/round-trip.ts --pairs                  every two kinds of block
 *   bun scripts/round-trip.ts --cases                  each that once came back otherwise
 *   bun scripts/round-trip.ts --to folder ~/papers     their Word files, in a folder
 *   bun scripts/round-trip.ts --from folder ~/papers   back from those
 *
 * A paper no one edits in Word must come back as it was, with each section
 * it includes and its .bib file, to the last byte. It only reads, but for
 * --to, so it can be run on any papers, which shows more than tests can.
 * Between --to and --from, another program can open and save the Word files,
 * as scripts/libreoffice-save.py has LibreOffice do and scripts/word-save.ts
 * Word.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join, relative, resolve } from 'path';
import fc from 'fast-check';
import { blockPairs } from '../test/block-pairs';
import { randomPaper } from '../test/random-paper';
import { casesByTopic, changedFiles } from '../test/round-trip';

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
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).filter(entry => !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .flatMap(entry => entry.isDirectory() ? papersIn(join(path, entry.name)) : entry.isFile() && entry.name.endsWith('.md') ? [resolve(path, entry.name)] : []);
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined => { const at = args.indexOf(name); return at === -1 ? undefined : args.splice(at, 2)[1]; };
const to = option('--to'), from = option('--from');
const random = option('--random'), seed = Number(option('--seed') ?? 1);
const pairs = args.indexOf('--pairs'), cases = args.indexOf('--cases');
const papers: Array<[file: string, text: string]> = pairs !== -1 ? blockPairs(true) : cases !== -1 ? casesByTopic().flatMap(([topic, texts]) => texts.map((text, k): [string, string] => [`${topic}, ${k + 1}`, text])) : random !== undefined
  ? fc.sample(randomPaper, { numRuns: Number(random), seed }).map((text, k) => [`random paper ${k + 1}`, text])
  : args.flatMap(papersIn).map(file => [file, readFileSync(file, 'utf8')]);
if (papers.length === 0) {
  console.error('Usage: bun scripts/round-trip.ts <file or folder>... | --random <papers> [--seed <seed>] | --pairs | --cases, with --to <folder> or --from <folder>');
  process.exit(2);
}
if (to !== undefined) mkdirSync(to, { recursive: true });
/** A paper's Word file in the folder, by its number among the papers */
const wordFile = (folder: string, k: number): string => join(folder, String(k + 1).padStart(5, '0') + '.docx');
let same = 0;
for (const [k, [file, text]] of papers.entries()) {
  let changed: Array<[string, string, string]> | undefined, failure: unknown;
  try {
    changed = await changedFiles(file, text, async docx => {
      if (to !== undefined) writeFileSync(wordFile(to, k), docx);
      return from !== undefined ? new Uint8Array(readFileSync(wordFile(from, k))) : docx;
    }, from && resolve(from));
  } catch (error) { failure = error; }
  if (changed?.length === 0) same++;
  else console.log((random === undefined && pairs === -1 && cases === -1 ? relative(process.cwd(), file) : file) + (failure ? '\n  ' + String(failure) : '\n' + changed!.map(([name, was, came]) => (name === file ? '' : '  ' + name + '\n') + difference(was, came)).join('\n')));
}
console.log(`${same} of ${papers.length} came back as they were.`);
process.exit(same === papers.length ? 0 : 1);
