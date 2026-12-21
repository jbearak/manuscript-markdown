// Peak memory and time of reading a large JSON values file, as jsonlite
// writes broom::tidy() of a model of 80,000 terms (an array of records),
// and as an object of objects, keyed by term, each exported to Markdown and
// to Word, and, where R is installed, of knitr reading the same file with
// jsonlite::fromJSON, each measured the same way: the peak resident size
// of its process, from Bun.spawnSync.
//
//   bun scripts/values-json-memory-bench.ts
//
// Writes its files under a temporary folder and prints a table.

import { mkdtempSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const cli = resolve(import.meta.dir, '../src/cli.ts');
const dir = mkdtempSync(join(tmpdir(), 'values-json-bench-'));
const RECORDS = 80_000;

let seed = 1;
/** A number from -1 to 1, drawn with 32-bit arithmetic */
const draw = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x3fffffff) - 1;

/** A number as jsonlite writes one with digits = NA, as C's %.15g does */
function g15(x: number): string {
  const text = x.toPrecision(15);
  const [mantissa, exponent] = text.split('e');
  const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa;
  if (exponent === undefined) return trimmed;
  const power = Number(exponent);
  if (power >= -5 && power < 15) return String(Number(text));
  return trimmed + 'e' + (power < 0 ? '-' : '+') + String(Math.abs(power)).padStart(2, '0');
}

/** A term's statistics, as broom::tidy() names them */
function record(term: string): Record<string, string> {
  const estimate = draw() * 3;
  const se = Math.abs(draw()) / 10 + 0.001;
  const statistic = estimate / se;
  const p = Math.abs(draw()) ** 6;
  return { estimate: g15(estimate), 'std.error': g15(se), statistic: g15(statistic), 'p.value': g15(p), 'conf.low': g15(estimate - 1.96 * se), 'conf.high': g15(estimate + 1.96 * se) };
}

const fields = (r: Record<string, string>) => Object.entries(r).map(([name, value]) => '"' + name + '":' + value).join(',');
const terms = Array.from({ length: RECORDS }, (_, i) => 'x' + i);
const broom = '[' + terms.map(term => '{"term":"' + term + '",' + fields(record(term)) + '}').join(',') + ']';
writeFileSync(join(dir, 'broom.json'), broom);
seed = 1;
const keyed = '{' + terms.map(term => '"' + term + '":{' + fields(record(term)) + '}').join(',') + '}';
writeFileSync(join(dir, 'keyed.json'), keyed);

function markdown(name: string, body: string): string {
  writeFileSync(join(dir, name), body);
  return join(dir, name);
}

const last = 'x' + (RECORDS - 1);
const doc = (file: string, index: boolean) => '---\nvalues: ' + file + '\n---\n\nThe estimate was {{< var ' + last + '.estimate >}} '
  + '({{< var x7.estimate format=est-ci digits=2 >}}), p = {{< var x12.p.value digits=3 >}}'
  + (index ? ', and the first {{< var 0.estimate >}}' : '') + '.\n';
markdown('broom.md', doc('broom.json', true));
markdown('keyed.md', doc('keyed.json', false));
markdown('empty.md', '---\ntitle: x\n---\n\nA.\n');

/** The peak resident size, in MB, and the seconds a command took */
function measure(command: string[]): { mb: number; seconds: number; ok: boolean } {
  const started = performance.now();
  const run = Bun.spawnSync(command, { cwd: dir, stdout: 'ignore', stderr: 'ignore' });
  const usage = (run as unknown as { resourceUsage?: { maxRSS: number } }).resourceUsage;
  const divisor = process.platform === 'darwin' ? 1048576 : 1024;
  return { mb: usage ? usage.maxRSS / divisor : NaN, seconds: (performance.now() - started) / 1000, ok: run.exitCode === 0 };
}

const rows: [string, string[]][] = [];
rows.push(['empty document, md', ['bun', cli, 'empty.md', '--to', 'md', '--force']]);
for (const name of ['broom', 'keyed']) {
  const mb = (statSync(join(dir, name + '.json')).size / 1_048_576).toFixed(1);
  rows.push([name + '.json (' + mb + ' MB), md', ['bun', cli, name + '.md', '--to', 'md', '--force']]);
  rows.push([name + '.json (' + mb + ' MB), docx', ['bun', cli, name + '.md', '--to', 'docx', '--force']]);
}
const hasR = Bun.spawnSync(['Rscript', '-e', 'cat(requireNamespace("knitr", quietly = TRUE) && requireNamespace("jsonlite", quietly = TRUE))'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().includes('TRUE');
if (hasR) {
  rows.push(['R, empty', ['Rscript', '-e', 'cat(1)']]);
  rows.push(['broom.json, knitr + jsonlite::fromJSON', ['Rscript', '-e', 'cat(knitr::knit(text = "Result `r d <- jsonlite::fromJSON(\'broom.json\'); d$estimate[d$term == \'' + last + '\']`", quiet = TRUE))']]);
  rows.push(['keyed.json, knitr + jsonlite::fromJSON', ['Rscript', '-e', 'cat(knitr::knit(text = "Result `r d <- jsonlite::fromJSON(\'keyed.json\'); d$' + last + '$estimate`", quiet = TRUE))']]);
}

console.log('| Run | Peak RSS | Seconds |\n| --- | --- | --- |');
for (const [label, command] of rows) {
  const { mb, seconds, ok } = measure(command);
  console.log('| ' + label + ' | ' + (ok ? mb.toFixed(0) + ' MB' : 'failed') + ' | ' + seconds.toFixed(2) + ' |');
}
console.log('\nFiles in ' + dir);
