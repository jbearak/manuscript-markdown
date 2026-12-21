// Peak memory and time of reading a large CSV values file, for one lookup
// and for many, against an empty document, and, where R is installed,
// against knitr reading the same file with read.csv, each measured the
// same way: the peak resident size of its process, from Bun.spawnSync.
//
//   bun scripts/values-memory-bench.ts
//
// Writes its files under a temporary folder and prints a table.

import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const cli = resolve(import.meta.dir, '../src/cli.ts');
const dir = mkdtempSync(join(tmpdir(), 'values-bench-'));

/** A CSV of `rows` rows of an id and nine columns of numbers */
function csv(name: string, rows: number): string {
  const lines = ['id,' + Array.from({ length: 9 }, (_, c) => 'c' + c).join(',')];
  let seed = 1;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % 100;
  for (let r = 0; r < rows; r++) lines.push('r' + r + ',' + Array.from({ length: 9 }, next).join(','));
  const path = join(dir, name);
  writeFileSync(path, lines.join('\n') + '\n');
  return path;
}

function markdown(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

/** The peak resident size, in MB, and the seconds a command took */
function measure(command: string[]): { mb: number; seconds: number; ok: boolean } {
  const started = performance.now();
  const run = Bun.spawnSync(command, { cwd: dir, stdout: 'ignore', stderr: 'ignore' });
  const usage = (run as unknown as { resourceUsage?: { maxRSS: number } }).resourceUsage;
  const divisor = process.platform === 'darwin' ? 1048576 : 1024;
  return { mb: usage ? usage.maxRSS / divisor : NaN, seconds: (performance.now() - started) / 1000, ok: run.exitCode === 0 };
}

const rows: [string, string[]][] = [];
const empty = markdown('empty.md', '---\ntitle: x\n---\n\nA.\n');
rows.push(['empty document', ['bun', cli, empty, '--to', 'md', '--force']]);
const hasR = Bun.spawnSync(['Rscript', '-e', 'cat(requireNamespace("knitr", quietly = TRUE))'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().includes('TRUE');
if (hasR) rows.push(['R, empty', ['Rscript', '-e', 'cat(1)']]);
// Rows of ten cells, with the header within the 1,000,000-cell limit
for (const [label, count] of [['100k cells', 10_000], ['1M cells', 99_999]] as const) {
  const file = csv(label.replace(/\W/g, '') + '.csv', count);
  const name = file.split(/[\\/]/).pop()!;
  const last = count - 1;
  const one = markdown(name + '.one.md', '---\nvalues: ' + name + '\n---\n\nResult {{< var r' + last + '.c8 >}}.\n');
  const many = markdown(name + '.many.md', '---\nvalues: ' + name + '\n---\n\n' + Array.from({ length: 200 }, (_, i) => '{{< var r' + Math.floor(i * last / 199) + '.c' + (i % 9) + ' >}}').join(' ') + '\n');
  rows.push([label + ', one lookup', ['bun', cli, one, '--to', 'md', '--force']]);
  rows.push([label + ', 200 lookups', ['bun', cli, many, '--to', 'md', '--force']]);
  if (hasR) rows.push([label + ', knitr read.csv', ['Rscript', '-e', 'cat(knitr::knit(text = "Result `r read.csv(\'' + name + '\')$c8[' + count + ']`", quiet = TRUE))']]);
}

console.log('| Run | Peak RSS | Seconds |\n| --- | --- | --- |');
for (const [label, command] of rows) {
  const { mb, seconds, ok } = measure(command);
  console.log('| ' + label + ' | ' + (ok ? mb.toFixed(0) + ' MB' : 'failed') + ' | ' + seconds.toFixed(2) + ' |');
}
