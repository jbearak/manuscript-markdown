// How long the language server takes over a values file of 1M cells: the
// document's values read, a `var` completion as a key is typed, and a
// diagnostics pass, each the first time and again, as on a keystroke.
//
//   bun scripts/values-lsp-timing.ts [root] [--eager]
//
// With root, the checkout whose src/ is timed, as main's in a temporary
// folder (git archive main | tar -x -C folder), to compare with this one.
// With --eager, every table read eagerly (see readTablesEagerly), where
// root has it.

import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const root = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? resolve(import.meta.dir, '..'));
const eager = process.argv.includes('--eager');
const values = await import(join(root, 'src/values.ts'));
const language = await import(join(root, 'src/lsp/value-language.ts'));
const { scanValues } = await import(join(root, 'src/lsp/crossref-language.ts'));
const { createEmbedFileCache } = await import(join(root, 'src/embed-file-cache.ts'));
if (eager) values.readTablesEagerly(true);

const dir = mkdtempSync(join(tmpdir(), 'values-lsp-'));
// 100k rows of a key and nine numbers of 15 characters
let seed = 1;
const real = () => Number(((((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff)) / 2147483648) * 20 - 10).toPrecision(12));
const lines = ['id,' + Array.from({ length: 9 }, (_, c) => 'c' + c).join(',')];
for (let r = 0; r < 99_999; r++) lines.push('r' + r + ',' + Array.from({ length: 9 }, real).join(','));
writeFileSync(join(dir, 'results.csv'), lines.join('\n') + '\n');
// A paper with 200 shortcodes, of which 20 name keys the file lacks
const body = Array.from({ length: 200 }, (_, i) => 'Result ' + i + ' is {{< var ' + (i % 10 === 9 ? 'r' + (i * 400) + '.c99' : 'r' + (i * 400) + '.c' + (i % 9)) + ' >}}.').join('\n\n');
const text = '---\nvalues: results.csv\n---\n\n' + body + '\n';
const path = join(dir, 'paper.md');
writeFileSync(path, text);

const time = <T>(run: () => T): { ms: number; result: T } => {
  const started = performance.now();
  const result = run();
  return { ms: performance.now() - started, result };
};
const rows: [string, number][] = [];
const read = time(() => values.readValues(text, path, createEmbedFileCache().resolver));
rows.push(['readValues, the first time', read.ms]);
const set = read.result;
for (const [label, prefix] of [['a key typed to r9999', 'r9999'], ['nothing typed', ''], ['a prefix no key has, zz', 'zz']] as const) {
  for (const when of ['first', 'again']) {
    const done = time(() => language.valueCompletions(set, prefix, 'var'));
    rows.push(['var completion, ' + label + ', ' + when + ' (' + done.result.items.length + ' items)', done.ms]);
  }
}
for (const when of ['first', 'again']) {
  const done = time(() => language.findValueProblems(text, set, scanValues(text), true));
  rows.push(['diagnostics pass, ' + when + ' (' + done.result.length + ' problems)', done.ms]);
}
console.log('| ' + root + (eager ? ' (eager)' : '') + ' | ms |\n| --- | --- |');
for (const [label, ms] of rows) console.log('| ' + label + ' | ' + ms.toFixed(1) + ' |');
