// Peak memory and time of reading large values files, of each kind a
// document may list, against an empty document, and, where R is
// installed, against knitr reading the same file with R's own reader:
// read.csv, haven::read_dta, jsonlite::fromJSON or yaml::read_yaml. Each
// is measured the same way: the peak resident size of its process, from
// Bun.spawnSync.
//
//   bun scripts/values-memory-bench.ts [text]
//
// With text, only the runs whose labels have it, as `shared ids`.
//
// Writes its files under a temporary folder and prints a table.

import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { writeDta } from '@jbearak/dta-parser';

const cli = resolve(import.meta.dir, '../src/cli.ts');
const dir = mkdtempSync(join(tmpdir(), 'values-bench-'));

/** Numbers from a seeded generator, so each run writes the same files */
function numbers() {
  let seed = 1;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff);
  return {
    // Two digits, as a count or a percent
    small: () => next() % 100,
    // Twelve digits, about 15 characters, as a 1M-cell table of them fits
    // within the 16 MB a values file may have
    real: () => Number(((next() / 2147483648) * 20 - 10).toPrecision(12)),
  };
}

function write(name: string, text: string | Uint8Array): string {
  writeFileSync(join(dir, name), text);
  return name;
}

/** A table of `rows` rows of a key and nine columns of numbers: keys of
 *  their own, as a results file's terms, or microdata's two groups */
function table(rows: number, keys: 'own' | 'groups', real: boolean): { names: string[]; keys: string[]; columns: number[][] } {
  const draw = numbers();
  const value = real ? draw.real : draw.small;
  return {
    names: ['id', ...Array.from({ length: 9 }, (_, c) => 'c' + c)],
    keys: Array.from({ length: rows }, (_, r) => (keys === 'own' ? 'r' + r : r % 3 ? 'f' : 'm')),
    columns: Array.from({ length: 9 }, () => Array.from({ length: rows }, value)),
  };
}

function csv(name: string, data: ReturnType<typeof table>): string {
  const lines = [data.names.join(',')];
  for (let r = 0; r < data.keys.length; r++) lines.push(data.keys[r] + ',' + data.columns.map(column => column[r]).join(','));
  return write(name, lines.join('\n') + '\n');
}

function dta(name: string, data: ReturnType<typeof table>): string {
  return write(name, writeDta({
    variables: [{ name: 'id', values: data.keys }, ...data.columns.map((values, c) => ({ name: 'c' + c, values, format: '%10.0g' }))],
    timestamp: '01 Jan 2026 00:00',
  }));
}

/** broom::tidy() output of `rows` terms, as jsonlite::write_json writes it */
function tidy(rows: number): Record<string, string | number>[] {
  const draw = numbers();
  return Array.from({ length: rows }, (_, r) => ({
    term: 'x' + r, estimate: draw.real(), 'std.error': Math.abs(draw.real()), statistic: draw.real(),
    'p.value': Math.abs(draw.real()) / 10, 'conf.low': draw.real(), 'conf.high': draw.real(),
  }));
}

function yaml(name: string, records: Record<string, string | number>[]): string {
  return write(name, records.map(record => Object.entries(record).map(([key, value], i) => (i ? '  ' : '- ') + key + ': ' + value).join('\n')).join('\n') + '\n');
}

/** The peak resident size, in MB, and the seconds a command took */
function measure(command: string[]): { mb: number; seconds: number; ok: boolean } {
  const started = performance.now();
  const run = Bun.spawnSync(command, { cwd: dir, stdout: 'ignore', stderr: 'ignore' });
  const usage = (run as unknown as { resourceUsage?: { maxRSS: number } }).resourceUsage;
  const divisor = process.platform === 'darwin' ? 1048576 : 1024;
  return { mb: usage ? usage.maxRSS / divisor : NaN, seconds: (performance.now() - started) / 1000, ok: run.exitCode === 0 };
}

const hasR = (pkg: string) => Bun.spawnSync(['Rscript', '-e', 'cat(requireNamespace("' + pkg + '", quietly = TRUE))'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().includes('TRUE');
const knitr = hasR('knitr');
/** knitr reading `file` with `reader` and showing one value of it */
const r = (reader: string, file: string, value: string) => ['Rscript', '-e', 'x <- ' + reader + '("' + file + '"); cat(knitr::knit(text = "Result `r ' + value + '`", quiet = TRUE))'];

const runs: [string, string[]][] = [];
const doc = (name: string, values: string, body: string) => write(name, '---\nvalues: ' + values + '\n---\n\n' + body + '\n');
runs.push(['empty document', ['bun', cli, doc('empty.md', '[]', 'A.'), '--to', 'md', '--force']]);
if (knitr) runs.push(['R, empty', ['Rscript', '-e', 'cat(1)']]);

// Each kind at its limit: 1,000,000 cells of a table, the header within
// it, and 16 MB of JSON or YAML
const cases: { label: string; file: string; listing?: string; key: string; reader?: [string, string, string]; readerLabel?: string; docx?: boolean }[] = [];
for (const [label, rows, real] of [['CSV, 100k cells', 9_999, false], ['CSV, 1M cells', 99_999, false], ['CSV, 1M cells of 15-character numbers', 99_999, true]] as const) {
  const file = csv(label.replace(/\W+/g, '-') + '.csv', table(rows, 'own', real));
  cases.push({ label, file, key: 'r' + (rows - 1) + '.c8', reader: ['read.csv', 'utils', 'tail(x$c8, 1)'], docx: real });
}
{
  // Keys of their own, one of them B, as a trial's arm, which a Stata
  // matrix's statistic's name is too
  const data = table(99_999, 'own', true);
  data.keys[100] = 'B';
  cases.push({ label: 'CSV, 1M cells, one key B', file: csv('one-b.csv', data), key: 'r0.c8', reader: ['read.csv', 'utils', 'x$c8[1]'] });
}
cases.push({ label: 'CSV microdata, 1M cells, repeated keys', file: csv('micro.csv', table(99_999, 'groups', true)), key: 'f.c8', reader: ['read.csv', 'utils', 'x$c8[1]'] });
// A survival panel's rows, a subject's nine periods, its column named
// interval a period's number, not an interval's heading
{
  const draw = numbers();
  const lines = ['id,subject,interval,start,stop,event,arm,age,estimate,se'];
  for (let r = 0; r < 99_999; r++) {
    const period = r % 9;
    lines.push(['r' + r, Math.floor(r / 9) + 1, period + 1, period, period + 1, draw.small() < 1 ? 1 : 0, draw.small() % 2, 20 + draw.small() % 61, Math.abs(draw.real()) / 10, Math.abs(draw.real()) / 10].join(','));
  }
  cases.push({ label: 'CSV panel, 1M cells, a column named interval', file: write('panel.csv', lines.join('\n') + '\n'), key: 'r99998.estimate', reader: ['read.csv', 'utils', 'tail(x$estimate, 1)'] });
}
// A results file of 200k terms, an estimate, its standard error and its
// 95% CI, the interval's heading spanning its bounds' two columns, the
// second nameless, as Stata's esttab writes it
{
  const draw = numbers();
  const lines = ['term,estimate,se,95% CI,'];
  for (let r = 0; r < 199_999; r++) {
    const estimate = draw.real(), se = Math.abs(draw.real()) / 10;
    lines.push(['x' + r, estimate, se, Number((estimate - 1.96 * se).toPrecision(12)), Number((estimate + 1.96 * se).toPrecision(12))].join(','));
  }
  cases.push({ label: 'CSV results, 1M cells, an interval\'s heading spanning two columns', file: write('spanned.csv', lines.join('\n') + '\n'), key: 'x199998 format=apa-ci', reader: ['read.csv', 'utils', 'tail(x$estimate, 1)'] });
}
// Two models side by side, 100k terms, each an estimate, its standard
// error and its 95% CI over two columns, then a count: the headings given
// twice, as R's write.csv of two tidy outputs bound by column writes them,
// or Stata's esttab of two models
{
  const draw = numbers();
  const lines = ['term,b,se,95% CI,,b,se,95% CI,,n'];
  const model = () => {
    const estimate = draw.real(), se = Math.abs(draw.real()) / 10;
    return [estimate, se, Number((estimate - 1.96 * se).toPrecision(12)), Number((estimate + 1.96 * se).toPrecision(12))];
  };
  for (let r = 0; r < 99_999; r++) lines.push(['x' + r, ...model(), ...model(), 100 + draw.small()].join(','));
  cases.push({ label: 'CSV results, 1M cells, two models side by side, their headings repeated', file: write('two-models.csv', lines.join('\n') + '\n'), key: 'x99998.b', reader: ['read.csv', 'utils', 'tail(x$b, 1)'] });
}
// A results file of 100k genes and nine numbers each, its first row a
// report's title and its second the headings, as a pipeline writes it:
// listed with header-row=2, and without, its header found past the title
{
  const draw = numbers();
  const lines = ['Differential expression: treated vs control', 'gene,baseMean,log2FoldChange,lfcSE,stat,pvalue,padj,meanA,meanB,n'];
  for (let r = 0; r < 99_998; r++) lines.push(['g' + r, ...Array.from({ length: 8 }, draw.real), 10 + draw.small()].join(','));
  const file = write('genes.csv', lines.join('\n') + '\n');
  const reader: [string, string, string] = ['(function(f) read.csv(f, skip = 1))', 'utils', 'tail(x$padj, 1)'];
  cases.push({ label: 'CSV results, 1M cells, a title above the headings, header-row=2', file, listing: file + ' header-row=2', key: 'g99997.padj', reader, readerLabel: 'read.csv(skip=1)' });
  cases.push({ label: 'CSV results, 1M cells, a title above the headings, its header found', file, key: 'g99997.padj' });
}
cases.push({ label: '.dta, 1M cells', file: dta('plain.dta', table(99_999, 'own', true)), key: 'r99998.c8', reader: ['haven::read_dta', 'haven', 'tail(x$c8, 1)'], docx: true });
cases.push({ label: '.dta microdata, 1M cells, repeated keys', file: dta('micro.dta', table(99_999, 'groups', true)), key: 'f.c8', reader: ['haven::read_dta', 'haven', 'x$c8[1]'] });
const records = tidy(80_000);
cases.push({ label: 'JSON, broom::tidy() of 80k terms', file: write('tidy.json', JSON.stringify(records)), key: 'x79999.estimate', reader: ['jsonlite::fromJSON', 'jsonlite', 'tail(x$estimate, 1)'], docx: true });
cases.push({ label: 'YAML, the same records', file: yaml('tidy.yaml', records.slice(0, 60_000)), key: 'x59999.estimate', reader: ['yaml::read_yaml', 'yaml', 'x[[length(x)]]$estimate'], docx: true });

// Five tables of 220k cells each, a model's each, under its own prefix=
{
  const files = [1, 2, 3, 4, 5].map(i => csv('model' + i + '.csv', table(19_999, 'own', true)));
  const listed = '\n' + files.map((file, i) => '  - ' + file + ' prefix=m' + (i + 1)).join('\n');
  runs.push(['CSV, five tables of 220k cells, each its own prefix=', ['bun', cli, doc('five.md', listed, 'Result {{< var m5.r19998.c8 >}}.'), '--to', 'md', '--force']]);
  if (knitr) runs.push(['CSV, five tables of 220k cells, knitr read.csv', ['Rscript', '-e', 'x <- lapply(c(' + files.map(file => '"' + file + '"').join(', ') + '), read.csv); cat(knitr::knit(text = "Result `r tail(x[[5]]$c8, 1)`", quiet = TRUE))']]);
}

// Two tables of one study's participants, 1M cells each, separate
// measurements of the same ids, so their rows share keys: their columns
// named apart, as a baseline's and a follow-up's, or the same file twice
{
  const first = table(99_999, 'own', true);
  const second = table(99_999, 'own', true);
  second.names = ['id', ...Array.from({ length: 9 }, (_, c) => 'd' + (c + 1))];
  const files = [csv('baseline.csv', first), csv('follow-up.csv', second)];
  runs.push(['CSV, two tables of 1M cells, shared ids, columns apart', ['bun', cli, doc('shared.md', '[' + files.join(', ') + ']', 'Result {{< var r99998.d9 >}}.'), '--to', 'md', '--force']]);
  if (knitr) runs.push(['CSV, two tables of 1M cells, shared ids, columns apart, knitr read.csv', ['Rscript', '-e', 'x <- lapply(c("' + files.join('", "') + '"), read.csv); cat(knitr::knit(text = "Result `r tail(x[[2]]$d9, 1)`", quiet = TRUE))']]);
  runs.push(['CSV, two identical tables of 1M cells', ['bun', cli, doc('twice.md', '[' + files[0] + ', ' + csv('baseline-copy.csv', first) + ']', 'Result {{< var r99998.c8 >}}.'), '--to', 'md', '--force']]);
}
// A narrow table, an id and one value, of 500k rows, as a lookup of each
// participant's score
{
  const draw = numbers();
  const lines = ['id,value'];
  for (let r = 0; r < 499_999; r++) lines.push('r' + r + ',' + draw.real());
  const file = write('narrow.csv', lines.join('\n') + '\n');
  cases.push({ label: 'CSV, 500k rows of two columns', file, key: 'r499998.value', reader: ['read.csv', 'utils', 'tail(x$value, 1)'] });
}
// The same as a data set: an id, a number or its text, and a score
{
  const ids = Array.from({ length: 499_999 }, (_, i) => i);
  const scores = ids.map(i => i / 7);
  cases.push({ label: '.dta, 500k rows of two columns, numeric ids', file: write('narrow.dta', writeDta({ variables: [{ name: 'id', values: ids }, { name: 'value', values: scores }], timestamp: '01 Jan 2026 00:00' })), key: '499998.value', reader: ['haven::read_dta', 'haven', 'tail(x$value, 1)'], docx: true });
  cases.push({ label: '.dta, 500k rows of two columns, string ids', file: write('narrow-strings.dta', writeDta({ variables: [{ name: 'id', values: ids.map(String) }, { name: 'value', values: scores }], timestamp: '01 Jan 2026 00:00' })), key: '499998.value', reader: ['haven::read_dta', 'haven', 'tail(x$value, 1)'], docx: true });
}

for (const { label, file, listing, key, reader, readerLabel, docx } of cases) {
  const one = doc(file + (listing ? '.listed' : '') + '.md', listing ?? file, 'Result {{< var ' + key + ' >}}.');
  runs.push([label, ['bun', cli, one, '--to', 'md', '--force']]);
  if (docx) runs.push([label + ', Word export', ['bun', cli, one, '--to', 'docx', '--force']]);
  if (knitr && reader && hasR(reader[1])) runs.push([label + ', knitr ' + (readerLabel ?? reader[0]), r(reader[0], file, reader[2])]);
}

// Only the runs whose label has this text, where one is given
const only = process.argv[2];
console.log('| Run | Peak RSS | Seconds |\n| --- | --- | --- |');
for (const [label, command] of runs) {
  if (only && !label.includes(only)) continue;
  const { mb, seconds, ok } = measure(command);
  console.log('| ' + label + ' | ' + (ok ? mb.toFixed(0) + ' MB' : 'failed') + ' | ' + seconds.toFixed(2) + ' |');
}
