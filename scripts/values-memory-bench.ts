// Peak memory and time of reading large values files, of each kind a
// document may list, against an empty document, and, where R is
// installed, against knitr reading the same file with R's own reader:
// read.csv, haven::read_dta, jsonlite::fromJSON or yaml::read_yaml. Each
// is measured the same way: the peak resident size of its process, from
// Bun.spawnSync.
//
//   bun scripts/values-memory-bench.ts [--reasons] [text]
//
// With text, only the runs whose labels have it, as `shared ids` or an
// eager read's reason, as `table-no-header`. With --reasons, why each
// file is read eagerly, if it is, rather than how much it takes.
//
// Writes its files under a temporary folder and prints a table.

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { writeDta } from '@jbearak/dta-parser';
import JSZip from 'jszip';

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

// Only the runs whose label has this text, where one is given
const only = process.argv[2] === '--reasons' ? process.argv[3] : process.argv[2];

const runs: [string, string[]][] = [];
const doc = (name: string, values: string, body: string) => write(name, '---\nvalues: ' + values + '\n---\n\n' + body + '\n');
runs.push(['empty document', ['bun', cli, doc('empty.md', '[]', 'A.'), '--to', 'md', '--force']]);
if (knitr) runs.push(['R, empty', ['Rscript', '-e', 'cat(1)']]);

// Each kind at its limit: 1,000,000 cells of a table, the header within
// it, and 16 MB of JSON or YAML
const cases: { label: string; file: string; listing?: string; key: string; reader?: [string, string, string]; readerLabel?: string; docx?: boolean; shortcode?: 'cell' }[] = [];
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
// R's yaml::write_yaml of a data frame of an id and a score, a million
// values, as many as a file may have: by column, its default, and by row,
// half a million records, whose read R takes minutes over, so it's shown
// beside only the first; and one row more, past the limit, which isn't read
{
  const frame = (rows: number, byColumn: boolean) => {
    const ids = Array.from({ length: rows }, (_, r) => 'p' + (r + 1));
    if (byColumn) return 'id:\n' + ids.map(id => '- ' + id).join('\n') + '\nscore:\n' + ids.map((_, r) => '- ' + (r + 1) % 100 + '.0').join('\n') + '\n';
    return ids.map((id, r) => '- id: ' + id + '\n  score: ' + (r + 1) % 100 + '.0').join('\n') + '\n';
  };
  cases.push({ label: 'YAML, R\'s write_yaml of a data frame of 1M values, by column', file: write('frame-columns.yaml', frame(500_000, true)), key: 'score.1', reader: ['yaml::read_yaml', 'yaml', 'x$score[1]'] });
  cases.push({ label: 'YAML, R\'s write_yaml of a data frame of 1M values, by row', file: write('frame-rows.yaml', frame(500_000, false)), key: '1.score' });
  cases.push({ label: 'YAML, R\'s write_yaml of a data frame of 1M values and one row more, by column, not read', file: write('frame-past.yaml', frame(500_001, true)), key: 'score.1' });
}
// A survey of 50k rows, an id, a score and a note, by R's write_yaml, by
// column, one note of which starts with a space, ends in two line ends,
// holds a line separator, is long with a colon or a tab or is wrapped
// before a quotation mark, which R writes as `|2-`, `|+`, in quotes, in
// single or double quotes over lines and with none
for (const [kind, note] of [['starts with a space', '- |2-\n    indented\n  reply'], ['ends in two line ends', '- |+\n  reply\n'], ['holds a line separator', '- \'see\u2028below\''],
  ['long with a colon, wrapped in quotes', '- \'Note: ' + Array.from({ length: 14 }, () => 'word').join(' ') + '\n  ' + Array.from({ length: 16 }, () => 'word').join(' ') + '\''],
  ['long with a tab, wrapped in double quotes', '- "tab\\there ' + Array.from({ length: 14 }, () => 'word').join(' ') + '\n  ' + Array.from({ length: 16 }, () => 'word').join(' ') + '"'],
  ['wrapped before a quotation mark', '- Patient reported that the pain had been getting worse since the last clinic visit\n  "most days"']]) {
  const notes = Array.from({ length: 50_000 }, (_, r) => (r === 99 ? note : '- ' + ['Agreed.', 'No comment', 'Mostly fine'][r % 3]));
  const text = 'id:\n' + notes.map((_, r) => '- r' + (r + 1)).join('\n') + '\nscore:\n' + notes.map((_, r) => '- ' + (r + 1) % 7).join('\n') + '\nnote:\n' + notes.join('\n') + '\n';
  cases.push({ label: 'YAML, R\'s write_yaml of a 50k-row survey, one note ' + kind, file: write('survey-' + kind.replace(/\W+/g, '-') + '.yaml', text), key: 'score.1', reader: ['yaml::read_yaml', 'yaml', 'x$score[1]'] });
}
// And 50k notes of 10 to 40 words, now and then a quotation mark, a dash or
// an ampersand among them, as R's write_yaml wraps them, and as PyYAML
// does, which escapes what's past ASCII and each line's end
for (const [writer, quoted] of [['R\'s write_yaml', false], ['PyYAML', true]] as const) {
  const { small } = numbers();
  const words = ['pain', 'since', 'the', 'last', 'visit', 'reported', '"most', 'days"', '-', '&', 'worse', quoted ? 'patient\\u2019s' : 'patient’s'];
  const note = () => {
    const lines = ['Patient'];
    for (let n = 10 + small() % 31; n > 0; n--) {
      const word = words[small() % words.length].replaceAll('"', quoted ? '\\"' : '"');
      if (lines.at(-1)!.length > 78) lines.push(word);
      else lines[lines.length - 1] += ' ' + word;
    }
    return quoted ? '"' + lines.join('\\\n  \\ ') + '"' : lines.join('\n  ');
  };
  const rows = Array.from({ length: 50_000 }, (_, r) => r + 1);
  const text = 'score:\n' + rows.map(r => '- ' + r % 7).join('\n') + '\nnote:\n' + rows.map(() => '- ' + note()).join('\n') + '\n';
  cases.push({ label: 'YAML, ' + writer + ' of 50k notes of prose', file: write('prose-' + quoted + '.yaml', text), key: 'score.1', reader: ['yaml::read_yaml', 'yaml', 'x$score[2]'] });
}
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

// Waves of one study in JSON, YAML and CSV, 100,000 ids' three columns, a
// seventh of one column's values changed in each later wave, by row as R
// writes a named list, by record, as jsonlite writes a data frame, with its
// row names or without, and by column
{
  const n = 100_000;
  const wave = (w: number) => Array.from({ length: n }, (_, i) => ({ id: 'p' + (i + 1), a: w && i % 7 === w - 1 ? 1000 * w : i % 97, b: i % 89, c: i % 83 }));
  type Wave = ReturnType<typeof wave>;
  const rowsOf = (data: Wave, line: (row: Wave[number]) => string) => data.map(line);
  const layouts: Record<string, [string, (data: Wave) => string]> = {
    'JSON named lists': ['json', data => '{' + rowsOf(data, ({ id, a, b, c }) => `"${id}":{"a":${a},"b":${b},"c":${c}}`).join(',') + '}'],
    'JSON records': ['json', data => JSON.stringify(data)],
    'JSON records with row names': ['json', data => '[' + rowsOf(data, ({ id, a, b, c }) => `{"a":${a},"b":${b},"c":${c},"_row":"${id}"}`).join(',') + ']'],
    'JSON columns': ['json', data => JSON.stringify(Object.fromEntries((['id', 'a', 'b', 'c'] as const).map(name => [name, data.map(row => row[name])])))],
    'YAML named lists': ['yaml', data => rowsOf(data, ({ id, a, b, c }) => `${id}:\n  a: ${a}\n  b: ${b}\n  c: ${c}\n`).join('')],
    'YAML records': ['yaml', data => rowsOf(data, ({ id, a, b, c }) => `- id: ${id}\n  a: ${a}\n  b: ${b}\n  c: ${c}\n`).join('')],
    'YAML columns': ['yaml', data => (['id', 'a', 'b', 'c'] as const).map(name => name + ':\n' + data.map(row => '- ' + row[name] + '\n').join('')).join('')],
    CSV: ['csv', data => 'id,a,b,c\n' + rowsOf(data, ({ id, a, b, c }) => `${id},${a},${b},${c}\n`).join('')],
  };
  const reader = (file: string) => (file.endsWith('.csv') ? 'read.csv' : file.endsWith('.yaml') ? 'yaml::read_yaml' : 'jsonlite::fromJSON') + '("' + file + '")';
  const waves = [0, 1, 2].map(wave);
  const sets: [string, string[], string, string?][] = [
    ...['JSON named lists', 'YAML named lists', 'JSON records with row names'].map((layout): [string, string[], string] => [layout, [layout, layout], 'p5.b']),
    ...['JSON records', 'YAML records'].map((layout): [string, string[], string] => [layout, [layout, layout], '5.b']),
    ...['JSON columns', 'YAML columns'].map((layout): [string, string[], string] => [layout, [layout, layout], 'b.5']),
    ['three JSON named lists', ['JSON named lists', 'JSON named lists', 'JSON named lists'], 'p5.b'],
    ['JSON and YAML named lists', ['JSON named lists', 'YAML named lists'], 'p5.b'],
    ['a CSV and a JSON named list', ['CSV', 'JSON named lists'], 'p5.b'],
    ['a JSON named list and a CSV', ['JSON named lists', 'CSV'], 'p5.b'],
    ['JSON named lists of one prefix=', ['JSON named lists', 'JSON named lists'], 'm.p5.b', ' prefix=m'],
    ['one JSON named list', ['JSON named lists'], 'p5.b'],
    ['one YAML named list', ['YAML named lists'], 'p5.b'],
  ];
  const written = new Map<string, string>();
  sets.forEach(([label, which, key, prefix = ''], s) => {
    const files = which.map((layout, w) => {
      const name = 'study-' + layout.replace(/\W+/g, '-') + w + '.' + layouts[layout][0];
      if (!written.has(name)) written.set(name, write(name, layouts[layout][1](waves[w])));
      return name;
    });
    const title = 'waves of 100,000 ids, ' + label;
    runs.push([title, ['bun', cli, doc('study' + s + '.md', '[' + files.map(file => file + prefix).join(', ') + ']', 'Result {{< var ' + key + ' >}}.'), '--to', 'md', '--force']]);
    // Not of YAML by row, which R's yaml::read_yaml takes a minute or more
    // to read, a named list four times as long for twice the names
    if (knitr && !which.some(layout => /^YAML (?:named|records)/.test(layout))) runs.push([title + ', knitr', ['Rscript', '-e', 'x <- list(' + files.map(reader).join(', ') + '); cat(knitr::knit(text = "Result `r length(x)`", quiet = TRUE))']]);
  });
}
// A panel, as write.csv and haven::write_dta write a data frame of each
// id's two waves: an id, the wave and 50 numbers of three decimals a row,
// 9,000 ids, whose second wave's values differ from their first's, so
// nearly each of 936,000 values shows its shortcode, as does a workbook's
// below; two panels of the same ids, listed together; and one whose ids
// have a dot, a site's and a participant's
{
  const draw = numbers();
  const panel = (id: (n: number) => string) => {
    const rows = Array.from({ length: 18_000 }, (_, r) => [id(1 + (r >> 1)), 1 + (r & 1), ...Array.from({ length: 50 }, () => Math.round(draw.real() * 1000) / 1000)] as [string, ...number[]]);
    return { names: ['id', 'wave', ...Array.from({ length: 50 }, (_, c) => 'x_' + (c + 1))], keys: rows.map(row => row[0]), columns: Array.from({ length: 51 }, (_, c) => rows.map(row => row[c + 1] as number)) };
  };
  const first = panel(String);
  const file = csv('ids-twice.csv', first);
  const key = '9000.wave';
  cases.push({ label: 'CSV, a panel of 9,000 ids in two waves, 936,000 cells', file, key, reader: ['read.csv', 'utils', 'tail(x$x_50, 1)'] });
  cases.push({ label: '.dta, a panel of 9,000 ids in two waves, 936,000 cells', file: write('ids-twice.dta', writeDta({ variables: [{ name: 'id', values: first.keys.map(Number) }, ...first.columns.map((values, c) => ({ name: first.names[c + 1], values, format: '%9.0g' }))], timestamp: '01 Jan 2026 00:00' })), key, reader: ['haven::read_dta', 'haven', 'tail(x$x_50, 1)'] });
  cases.push({ label: 'CSV, a panel of 9,000 ids with a dot in two waves, 936,000 cells', file: csv('ids-dotted.csv', panel(n => 's' + n % 50 + '.' + n)), key: 's0.9000.wave', reader: ['read.csv', 'utils', 'tail(x$x_50, 1)'] });
  const later = csv('ids-twice-later.csv', panel(String));
  runs.push(['CSV, two panels of the same 9,000 ids, 936,000 cells each', ['bun', cli, doc('two-panels.md', '[' + file + ', ' + later + ']', 'Result {{< var ' + key + ' >}}.'), '--to', 'md', '--force']]);
  if (knitr) runs.push(['CSV, two panels of the same 9,000 ids, 936,000 cells each, knitr read.csv', ['Rscript', '-e', 'x <- lapply(c("' + file + '", "' + later + '"), read.csv); cat(knitr::knit(text = "Result `r tail(x[[2]]$x_50, 1)`", quiet = TRUE))']]);
}
// Two waves of one study, 100k ids and nine measures each, eight of them
// named alike, as a baseline's and a follow-up's: listed together, their
// values the same or a seventh of them changed, or the second with
// prefix=w2, as CSV and as data sets
{
  const ids = Array.from({ length: 100_000 }, (_, r) => 'p' + (r + 1));
  const names = ['X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7', 'X8'];
  const wave = (last: string, changed: boolean) => ({ names: ['id', ...names, last], keys: ids, columns: [...names, last].map((_, c) => ids.map((_, r) => (r + 1) % 100 + (changed && c < 3 && r % 7 === 6 ? 1 : 0))) });
  const asDta = (name: string, data: ReturnType<typeof wave>) => write(name, writeDta({ variables: [{ name: 'id', values: data.keys }, ...data.columns.map((values, c) => ({ name: data.names[c + 1], values, format: '%10.0g' }))], timestamp: '01 Jan 2026 00:00' }));
  for (const kind of ['csv', 'dta'] as const) {
    const [pre, post, changed] = kind === 'csv'
      ? [csv('pre.csv', wave('pre', false)), csv('post.csv', wave('post', false)), csv('post-changed.csv', wave('post', true))]
      : [asDta('pre.dta', wave('pre', false)), asDta('post.dta', wave('post', false)), asDta('post-changed.dta', wave('post', true))];
    const label = (kind === 'csv' ? 'CSV' : '.dta') + ', two waves of 100k ids, eight measures named alike';
    const reader = kind === 'csv' ? 'read.csv' : 'haven::read_dta';
    for (const [suffix, second, listed, key] of [['', post, post, 'p99999.post'], [', a seventh of three changed', changed, changed, 'p99999.post'], [', the second prefix=w2', post, post + ' prefix=w2', 'w2.p99999.post']]) {
      runs.push([label + suffix, ['bun', cli, doc('waves-' + kind + suffix.replace(/\W+/g, '-') + '.md', '[' + pre + ', ' + listed + ']', 'Result {{< var ' + key + ' >}}.'), '--to', 'md', '--force']]);
      if (knitr) runs.push([label + suffix + ', knitr ' + reader, ['Rscript', '-e', 'x <- lapply(c("' + pre + '", "' + second + '"), ' + reader + '); cat(knitr::knit(text = "Result `r tail(x[[2]]$post, 1)`", quiet = TRUE))']]);
    }
  }
}
// A survey saved as modules, each a file of the same 30,000 people: an id,
// a household's id, the same in each, and eight variables of its own,
// listed with no prefix=, 4 to 20 of them; 20 contrasts of one experiment,
// each of the same 22,000 genes and six statistics, no two alike; 300 sites of
// 1,000 people each; 12 waves of 90,000 people, each its own prefix=; and
// 12 modules of 10,000 people of each other kind. Written only where they're
// run, as they're many
{
  const draw = numbers();
  const own = (m: number) => Array.from({ length: 8 }, (_, q) => 'm' + m + '_q' + (q + 1));
  const module = (m: number, rows: number, id: (r: number) => string) => ({ names: ['pid', 'hhid', ...own(m)], keys: Array.from({ length: rows }, (_, r) => id(r)), columns: [Array.from({ length: rows }, (_, r) => r >> 2), ...own(m).map(() => Array.from({ length: rows }, () => 20 + draw.small() / 2))] });
  const contrast = (_: number, rows: number, id: (r: number) => string) => ({ names: ['gene', 'baseMean', 'log2FoldChange', 'lfcSE', 'stat', 'pvalue', 'padj'], keys: Array.from({ length: rows }, (_, r) => id(r)), columns: Array.from({ length: 6 }, () => Array.from({ length: rows }, draw.real)) });
  type Module = ReturnType<typeof module>;
  const records = (data: Module) => Object.fromEntries(data.keys.map((key, r) => [key, Object.fromEntries(data.columns.map((column, c) => [data.names[c + 1], column[r]]))]));
  const pid = (r: number) => 'p' + (r + 1);
  const writers: Record<string, (name: string, data: Module) => string | Promise<string>> = {
    csv,
    dta: (name, data) => write(name, writeDta({ variables: [{ name: data.names[0], values: data.keys.map(key => Number(key.slice(1))) }, ...data.columns.map((values, c) => ({ name: data.names[c + 1], values, format: '%10.0g' }))], timestamp: '01 Jan 2026 00:00' })),
    json: (name, data) => write(name, JSON.stringify(records(data))),
    yaml: (name, data) => write(name, Object.entries(records(data)).map(([key, row]) => key + ':\n' + Object.entries(row).map(([name, value]) => '  ' + name + ': ' + value + '\n').join('')).join('')),
    xlsx: async (name, data) => {
      const XLSX = await import('@e965/xlsx');
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([data.names, ...data.keys.map((key, r) => [key, ...data.columns.map(column => column[r])])]), 'Sheet1');
      return write(name, new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })));
    },
  };
  const readers: Record<string, string> = { csv: 'read.csv', dta: 'haven::read_dta', xlsx: 'readxl::read_excel' };
  const sets: { label: string; kinds: string[]; counts: number[]; make: (m: number) => Module; key: (m: number) => string; prefix?: boolean }[] = [
    ...['dta', 'csv'].map(kind => ({ label: 'modules of 30,000 people, ' + (kind === 'csv' ? 'CSV' : '.dta'), kinds: [kind], counts: [4, 8, 12, 20], make: (m: number) => module(m, 30_000, pid), key: (m: number) => (kind === 'dta' ? '' : 'p') + '30000.m' + m + '_q8' })),
    { label: 'contrasts of 22,000 genes, CSV', kinds: ['csv'], counts: [20], make: m => contrast(m, 22_000, r => 'ENSG' + (100_000 + r)), key: () => 'ENSG100005.padj' },
    { label: 'contrasts of 22,000 genes, their ids with versions, CSV', kinds: ['csv'], counts: [20], make: m => contrast(m, 22_000, r => 'ENSG' + (100_000 + r) + '.' + r % 19), key: () => 'ENSG100005.5.padj' },
    { label: 'sites of 1,000 people of their own each, six measures named alike, CSV', kinds: ['csv'], counts: [300], make: m => contrast(m, 1000, r => 's' + m + '_' + r), key: m => 's' + m + '_999.padj' },
    { label: 'waves of 90,000 people, each its own prefix=, .dta', kinds: ['dta'], counts: [12], make: m => module(m, 90_000, pid), key: m => 'w' + m + '.90000.m' + m + '_q8', prefix: true },
    ...[['xlsx'], ['json'], ['yaml'], ['json', 'xlsx']].map(kinds => ({ label: 'modules of 10,000 people, ' + kinds.join(' and ') + (kinds.length > 1 ? ' in turn' : ''), kinds, counts: [12], make: (m: number) => module(m, 10_000, pid), key: (m: number) => 'p10000.m' + m + '_q8' })),
  ];
  for (const [i, { label, kinds, counts, make, key, prefix }] of sets.entries()) {
    const labels = counts.map(count => count + ' ' + label);
    if (only && !labels.some(label => (label + ', knitr ' + (kinds.length === 1 ? readers[kinds[0]] ?? '' : '')).includes(only))) continue;
    const files: string[] = [];
    for (let m = 1; m <= Math.max(...counts); m++) {
      const kind = kinds[m % kinds.length];
      files.push(await writers[kind]('set' + i + '-' + m + '.' + kind, make(m)));
    }
    for (const [c, count] of counts.entries()) {
      const listed = files.slice(0, count);
      runs.push([labels[c], ['bun', cli, doc('set' + i + '-' + count + '.md', prefix ? '\n' + listed.map((file, f) => '  - ' + file + ' prefix=w' + (f + 1)).join('\n') : '[' + listed.join(', ') + ']', 'Result {{< var ' + key(count) + ' >}}.'), '--to', 'md', '--force']]);
      const reader = kinds.length === 1 ? readers[kinds[0]] : undefined;
      if (knitr && reader && (!reader.includes('::') || hasR(reader.split('::')[0]))) runs.push([labels[c] + ', knitr ' + reader, ['Rscript', '-e', 'x <- lapply(c(' + listed.map(file => '"' + file + '"').join(', ') + '), ' + reader + '); cat(knitr::knit(text = "Result `r tail(x[[' + count + ']][[7]], 1)`", quiet = TRUE))']]);
    }
  }
}
// Contrasts of 20,000 genes, their ids with versions: three CSV files,
// three JSON files and three workbooks listed together, the JSON files'
// records keyed by their places, as write_json(d) writes a data frame, or
// by the genes' ids, as the tables' are
for (const keyed of [false, true]) {
  const label = '3 CSV, 3 JSON and 3 .xlsx files of 20,000 versioned genes' + (keyed ? ', all keyed by gene' : '');
  if (only && !(label + ', knitr').includes(only)) continue;
  const XLSX = await import('@e965/xlsx');
  const draw = numbers();
  const names = ['gene', 'log2FoldChange', 'lfcSE', 'padj'];
  const files = ['csv', 'json', 'xlsx'].flatMap(kind => [1, 2, 3].map(m => {
    const rows = Array.from({ length: 20_000 }, (_, r): (string | number)[] => ['ENSG' + String(r + 1).padStart(11, '0') + '.' + (1 + r % 15), draw.real(), Math.abs(draw.real()) / 10, Math.abs(draw.real()) / 10]);
    const name = 'genes' + (keyed ? '-keyed' : '') + m + '.' + kind;
    if (kind === 'csv') return write(name, [names, ...rows].map(row => row.join(',')).join('\n') + '\n');
    if (kind === 'json') return write(name, JSON.stringify(keyed ? Object.fromEntries(rows.map(([id, ...own]) => [id, Object.fromEntries(own.map((value, c) => [names[c + 1], value]))])) : rows.map(row => Object.fromEntries(row.map((value, c) => [names[c], value])))));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([names, ...rows]), 'Sheet1');
    return write(name, new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true })));
  }));
  runs.push([label, ['bun', cli, doc('genes' + (keyed ? '-keyed' : '') + '.md', '[' + files.join(', ') + ']', 'Result {{< var ENSG00000000005.5.padj >}}.'), '--to', 'md', '--force']]);
  const lapply = (kind: string, reader: string) => 'lapply(c(' + files.filter(file => file.endsWith(kind)).map(file => '"' + file + '"').join(', ') + '), ' + reader + ')';
  if (knitr && hasR('readxl') && hasR('jsonlite')) runs.push([label + ', knitr of each reader', ['Rscript', '-e', 'x <- c(' + [lapply('.csv', 'read.csv'), lapply('.json', 'jsonlite::fromJSON'), lapply('.xlsx', 'readxl::read_excel')].join(', ') + '); cat(knitr::knit(text = "Result `r x[[1]]$padj[5]`", quiet = TRUE))']]);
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

// Each reason a values file was read eagerly, at the limit of its kind,
// labeled with that reason, as `table-no-header`, so its runs are found by
// it: those EagerReason in values.ts still lists, and those the lazy
// readers now read, which --reasons tells apart
{
  const draw = numbers();
  const est = () => {
    const estimate = draw.real(), se = Math.abs(draw.real()) / 10;
    return [estimate, se, Number((estimate - 1.96 * se).toPrecision(12)), Number((estimate + 1.96 * se).toPrecision(12))];
  };
  const csvOf = (name: string, lines: string[]) => write(name, lines.join('\n') + '\n');
  const readCsv: [string, string, string] = ['read.csv', 'utils', 'nrow(x)'];
  // A narrow table of 500k rows with no row of names, as a Stata loop's
  // file write of key,value lines, listed with header-row=none
  {
    const lines: string[] = [];
    for (let r = 0; r < 499_999; r++) lines.push('r' + r + ',' + draw.real());
    const file = csvOf('no-header.csv', lines);
    cases.push({ label: 'table-no-header: CSV, 500k rows of two columns, header-row=none', file, listing: file + ' header-row=none', key: 'r499998', reader: ['(function(f) read.csv(f, header = FALSE))', 'utils', 'tail(x$V2, 1)'], readerLabel: 'read.csv(header=FALSE)' });
  }
  // A 1M-cell table whose header-row= is past its last row, or its last
  const wide = csv('wide.csv', table(99_999, 'own', true));
  cases.push({ label: 'table-header-past-end: CSV, 1M cells, header-row=200000', file: wide, listing: wide + ' header-row=200000', key: 'J100000', reader: readCsv, shortcode: 'cell' });
  cases.push({ label: 'table-no-rows: CSV, 1M cells, header-row= its last row', file: wide, listing: wide + ' header-row=100000', key: 'J100000', reader: readCsv, shortcode: 'cell' });
  // One column of 1M ids, as a list of participants
  {
    const lines = ['id'];
    for (let r = 0; r < 999_998; r++) lines.push('p' + r);
    cases.push({ label: 'table-one-cell-header: CSV, 1M rows of one column', file: csvOf('one-column.csv', lines), key: 'A999999', reader: readCsv, shortcode: 'cell' });
  }
  // Stata's equation:variable headings over 100k terms' rows
  {
    const lines = ['term,' + Array.from({ length: 9 }, (_, c) => 'eq' + (c % 3) + ':c' + c).join(',')];
    for (let r = 0; r < 99_999; r++) lines.push(['r' + r, ...Array.from({ length: 9 }, draw.real)].join(','));
    cases.push({ label: 'table-colon-headings: CSV, 1M cells, eq:var headings', file: csvOf('colon.csv', lines), key: 'r99998.eq2_c8', reader: readCsv });
  }
  // modelsummary's CSV of ten models, 1,000 terms' estimates and errors, as
  // of fixed effects shown, and of five, 62k terms'
  {
    const own = ['part,term,statistic,' + Array.from({ length: 10 }, (_, m) => '(' + (m + 1) + ')').join(',')];
    for (let t = 0; t < 1000; t++) for (const statistic of ['estimate', 'std.error']) own.push(['estimates', 'x' + t, statistic, ...Array.from({ length: 10 }, () => (statistic === 'estimate' ? draw.real().toFixed(3) : '(' + Math.abs(draw.real()).toFixed(3) + ')'))].join(','));
    cases.push({ label: 'table-modelsummary: CSV, 1,000 terms of ten models', file: csvOf('modelsummary-small.csv', own), key: 'x999._10_', reader: readCsv });
    const lines = ['part,term,statistic,(1),(2),(3),(4),(5)'];
    for (let t = 0; t < 62_499; t++) {
      lines.push(['estimates', 'x' + t, 'estimate', ...Array.from({ length: 5 }, draw.real)].join(','));
      lines.push(['estimates', 'x' + t, 'std.error', ...Array.from({ length: 5 }, () => '(' + Math.abs(draw.real()) + ')')].join(','));
    }
    cases.push({ label: 'table-modelsummary: CSV, 1M cells, five models', file: csvOf('modelsummary.csv', lines), key: 'x62498._5_', reader: readCsv });
  }
  // esttab's results of 200k terms with a 95% CI over two columns, one
  // term t, as a time trend, which names a statistic
  {
    const lines = ['term,estimate,se,95% CI,'];
    for (let r = 0; r < 199_999; r++) lines.push([r === 100 ? 't' : 'x' + r, ...est()].join(','));
    cases.push({ label: 'table-statistic-span: CSV, 1M cells, a 95% CI over two columns, one term t', file: csvOf('statistic-span.csv', lines), key: 'x199998 format=apa-ci', reader: readCsv });
  }
  // Two models side by side, their headings repeated, one term t
  {
    const lines = ['term,b,se,lo,hi,b,se,lo,hi,n'];
    for (let r = 0; r < 99_999; r++) lines.push([r === 100 ? 't' : 'x' + r, ...est(), ...est(), 100 + draw.small()].join(','));
    cases.push({ label: 'table-statistic-repeated-headings: CSV, 1M cells, two models side by side, one term t', file: csvOf('statistic-repeated.csv', lines), key: 'x99998.b', reader: readCsv });
  }
  // A Stata matrix's r(table), as putexcel writes it: equations over
  // variables in two header rows, nine statistics' rows, 60k columns
  {
    const columns = 60_000;
    const lines = [',' + Array.from({ length: columns }, (_, c) => 'eq' + (c % 2)).join(','), ',' + Array.from({ length: columns }, (_, c) => 'v' + c).join(',')];
    for (const stat of ['b', 'se', 'z', 'pvalue', 'll', 'ul', 'df', 'crit', 'eform']) lines.push(stat + ',' + Array.from({ length: columns }, draw.real).join(','));
    cases.push({ label: 'table-two-level-header: CSV, a Stata matrix of 540k cells, putexcel\'s two header rows', file: csvOf('putexcel.csv', lines), key: 'b.eq0', reader: readCsv });
  }
  // esttab's results of 200k factor terms, as Stata's 1.foreign, with a
  // 95% CI over two columns
  {
    const lines = ['term,estimate,se,95% CI,'];
    for (let r = 0; r < 199_999; r++) lines.push([(r % 5) + '.v' + r, ...est()].join(','));
    cases.push({ label: 'table-dotted-alias: CSV, 1M cells, factor terms as 1.foreign, a 95% CI over two columns', file: csvOf('dotted-alias.csv', lines), key: '3.v199998 format=apa-ci', reader: readCsv });
  }
  // broom::tidy() of 140k factor terms, its headings std.error and conf.low
  {
    const lines = ['term,estimate,std.error,statistic,p.value,conf.low,conf.high'];
    for (let r = 0; r < 142_856; r++) lines.push([(r % 5) + '.v' + r, ...Array.from({ length: 6 }, draw.real)].join(','));
    cases.push({ label: 'table-dotted-columns: CSV, 1M cells, factor terms as 1.foreign, broom\'s headings', file: csvOf('dotted-columns.csv', lines), key: '0.v142855.std.error', reader: readCsv });
  }
  // A narrow table of 500k rows, of which some keys are another's and its
  // one column's name, as `r1` and `r1.value`
  {
    const lines = ['id,value'];
    for (let r = 0; r < 499_999; r++) lines.push((r % 1000 === 1 ? 'r' + (r - 1) + '.value' : 'r' + r) + ',' + draw.real());
    cases.push({ label: 'table-keys-collide: CSV, 500k rows of two columns, keys as r0 and r0.value', file: csvOf('collide.csv', lines), key: 'r499998', reader: readCsv });
  }
  // A long table of 500k rows, a measure's name and its value, as
  // tidyr::pivot_longer writes each participant's, its measures bp,
  // bp.mean and weight given again for each: a key and one it starts,
  // each given again, as CSV and as a data set
  {
    const measures = ['bp', 'bp.mean', 'weight'];
    const lines = ['measure,mean'];
    for (let r = 0; r < 499_999; r++) lines.push(measures[r % 3] + ',' + (r + 1));
    cases.push({ label: 'table-keys-collide: CSV, 500k rows of a long table\'s measures bp, bp.mean and weight, each given again', file: csvOf('long-measures.csv', lines), key: 'weight', reader: ['read.csv', 'utils', 'tail(x$mean, 1)'] });
    const values = Array.from({ length: 499_999 }, (_, r) => r + 1);
    cases.push({ label: 'table-keys-collide: .dta, 500k rows of a long table\'s measures bp, bp.mean and weight, each given again', file: write('long-measures.dta', writeDta({ variables: [{ name: 'measure', values: values.map(r => measures[(r - 1) % 3]) }, { name: 'mean', values }], timestamp: '01 Jan 2026 00:00' })), key: 'weight', reader: ['haven::read_dta', 'haven', 'tail(x$mean, 1)'] });
  }
  // Paired summaries of 100k rows, keys age and age.baseline among them,
  // headings mean, baseline.mean, sd and n given twice, as R's write.csv
  // of two summaries bound by column writes them
  {
    const lines = ['id,mean,baseline.mean,sd,n,mean,baseline.mean,sd,n,p'];
    for (let r = 0; r < 99_999; r++) lines.push([r === 0 ? 'age' : r === 1 ? 'age.baseline' : 'p' + (r + 1), ...Array.from({ length: 9 }, () => (r + 1) % 100)].join(','));
    cases.push({ label: 'table-keys-collide: CSV, 1M cells of paired summaries, keys age and age.baseline, headings given twice', file: csvOf('paired.csv', lines), key: 'p99999.p', reader: ['read.csv', 'utils', 'tail(x$p, 1)'] });
  }
  // JSON of broom::tidy()'s 80k terms, cut short, so it isn't JSON
  {
    const text = JSON.stringify(tidy(80_000));
    cases.push({ label: 'json-not-scanned: JSON, 16 MB, cut short', file: write('cut.json', text.slice(0, -2)), key: 'x0.estimate', reader: ['(function(f) tryCatch(jsonlite::fromJSON(f), error = function(e) list()))', 'jsonlite', 'length(x)'], readerLabel: 'jsonlite::fromJSON' });
  }
  // 140k rows of ages <65 and >65, each `_65`, so a key given twice, and
  // 100k records of ids G1 and G1.1 beside names 1 and 2, so G1.1 is a
  // record's and a value's key
  {
    const ages = Object.fromEntries(Array.from({ length: 140_000 }, (_, r) => ['r' + r, { '<65': draw.real(), '>65': draw.real(), '18-64': draw.real(), n: draw.small() }]));
    cases.push({ label: 'names-meet: JSON, 140k rows of names <65 and >65', file: write('names-twice.json', JSON.stringify(ages)), key: 'r139999.n', reader: ['jsonlite::fromJSON', 'jsonlite', 'length(x)'] });
    const versions = Array.from({ length: 100_000 }, (_, r) => ({ term: 'G' + (r >> 1) + (r % 2 ? '.1' : ''), 1: draw.real(), 2: draw.real(), 3: draw.real(), n: draw.real() }));
    cases.push({ label: 'terms-meet: JSON, 100k records of ids G1 and G1.1 with fields 1 and 2', file: write('terms-twice.json', JSON.stringify(versions)), key: 'G49999.n', reader: ['jsonlite::fromJSON', 'jsonlite', 'length(x$n)'] });
  }
  // A data frame of 80k rows with columns x and x.1, as R's make.unique
  // names a name given twice, written by jsonlite
  {
    const rows = tidy(80_000).map(record => ({ term: record.term, x: record.estimate, 'x.1': record['std.error'], statistic: record.statistic, 'p.value': record['p.value'], 'conf.low': record['conf.low'], 'conf.high': record['conf.high'] }));
    cases.push({ label: 'names-meet: JSON, 80k records with fields x and x.1', file: write('names-meet.json', JSON.stringify(rows)), key: 'x79999.p.value', reader: ['jsonlite::fromJSON', 'jsonlite', 'tail(x$x, 1)'] });
  }
  // broom::tidy() of 80k factor terms, as Stata's 1.foreign, or terms one
  // of which starts with another, as age and age.sq
  {
    const factors = tidy(80_000).map((record, r) => ({ ...record, term: (r % 5) + '.v' + r }));
    cases.push({ label: 'terms-meet: JSON, broom::tidy() of 80k factor terms as 1.foreign', file: write('terms-places.json', JSON.stringify(factors)), key: '3.v79998.estimate', reader: ['jsonlite::fromJSON', 'jsonlite', 'tail(x$estimate, 1)'] });
    const squares = tidy(80_000).map((record, r) => ({ ...record, term: r % 2 ? 'x' + (r - 1) + '.sq' : 'x' + r }));
    cases.push({ label: 'terms-meet: JSON, broom::tidy() of 80k terms as age and age.sq', file: write('terms-prefix.json', JSON.stringify(squares)), key: 'x79998.estimate', reader: ['jsonlite::fromJSON', 'jsonlite', 'tail(x$estimate, 1)'] });
  }
  // The YAML records, one of them with a note in a block scalar, a flow
  // list, an anchor, a tag, an escape, a value over two lines or a tab
  {
    const plain = yaml('plain.yaml', tidy(60_000));
    const text = (insert: string) => {
      const base = String(readFileSync(join(dir, plain)));
      const at = base.indexOf('\n- ', 1);
      return base.slice(0, at) + '\n' + insert + base.slice(at);
    };
    const yamlReader: [string, string, string] = ['yaml::read_yaml', 'yaml', 'x[[length(x)]]$estimate'];
    // Each record a flow mapping, over lines past 80 columns, as PyYAML's
    // default_flow_style=None writes them, or with an alias to its model's
    // mapping, as PyYAML writes one object used in many
    const each = Object.entries(tidy(60_000)).map(([, record]) => Object.entries(record).map(([name, value]) => name + ': ' + value));
    cases.push({ label: 'yaml-flow-collection: YAML, 60k records, each a flow mapping', file: write('flow.yaml', each.map(pairs => {
      let line = '- {';
      const lines: string[] = [];
      for (const [i, pair] of pairs.entries()) {
        const text = pair + (i < pairs.length - 1 ? ',' : '}');
        if (i && line.length + 1 + text.length > 80) { lines.push(line); line = '  ' + text; }
        else line += (i ? ' ' : '') + text;
      }
      return lines.concat(line).join('\n');
    }).join('\n') + '\n'), key: 'x59999.estimate', reader: yamlReader });
    cases.push({ label: 'yaml-alias: YAML, 55k records, each with an alias to its model\'s mapping', file: write('alias.yaml', each.slice(0, 55_000).map((pairs, r) => {
      const id = 'id' + String(1 + Math.floor(r / 100)).padStart(3, '0');
      return '- ' + pairs.join('\n  ') + '\n  model: ' + (r % 100 ? '*' + id : '&' + id + '\n    formula: y ~ x\n    n: 100');
    }).join('\n') + '\n'), key: 'x54999.estimate', reader: yamlReader });
    for (const [reason, insert] of [
      ['yaml-block-scalar', '  note: |\n    Estimated by OLS.\n    Robust errors.'],
      ['yaml-flow-collection', '  ci: [-1.5, 2.25]'],
      ['yaml-anchor', '  model: &ols OLS'],
      ['yaml-tag', '  model: !!str OLS'],
      ['yaml-escape', '  note: "Estimated\\nby OLS"'],
      ['yaml-multi-line-scalar', '  note: Estimated\n    by OLS'],
      ['yaml-tab-or-control', '  note: "Estimated\tby OLS"'],
    ]) cases.push({ label: reason + ': YAML, 60k records, one with ' + reason.slice(5).replace(/-/g, ' '), file: write(reason + '.yaml', text(insert)), key: 'x59999.estimate', reader: yamlReader });
  }
  // A workbook of one sheet just under the 32 MB its XML may inflate to:
  // a key and nine numbers a row
  {
    const XLSX = require('@e965/xlsx') as typeof import('@e965/xlsx');
    const data = table(72_000, 'own', true);
    const aoa: (string | number | null)[][] = [data.names];
    for (let r = 0; r < data.keys.length; r++) aoa.push([data.keys[r], ...data.columns.map(column => column[r])]);
    const workbook = (name: string, sheets: [string, (string | number | null)[][]][]) => {
      const book = XLSX.utils.book_new();
      for (const [sheet, rows] of sheets) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
      return write(name, XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }) as Uint8Array);
    };
    const readxl: [string, string, string] = ['readxl::read_excel', 'readxl', 'tail(x$c8, 1)'];
    cases.push({ label: 'xlsx: Excel, 720k cells, its XML just under 32 MB', file: workbook('book.xlsx', [['Results', aoa]]), key: 'r71999.c8', reader: readxl });
    // The same cells over three sheets, each's table from column B under a
    // title in B1, read lazily too
    const third = Math.ceil(data.keys.length / 3);
    const titled = (from: number) => [[null, 'Table ' + (from / third + 1)], [], [null, ...data.names], ...aoa.slice(1 + from, 1 + from + third).map(row => [null, ...row])];
    cases.push({ label: 'xlsx: Excel, 720k cells over three sheets, keys in column B under a title', file: workbook('sheets.xlsx', [['M1', titled(0)], ['M2', titled(third)], ['M3', titled(2 * third)]]), key: 'M3.r71999.c8', reader: ['(function(f) lapply(1:3, function(s) readxl::read_excel(f, sheet = s, skip = 2)))', 'readxl', 'tail(x[[3]]$c8, 1)'], readerLabel: 'readxl::read_excel of each sheet, skip=2' });
    // A title in A1 over a table from B3
    cases.push({ label: 'xlsx: Excel, 720k cells, a title in A1 over a table from column B', file: workbook('left.xlsx', [['Results', [['Table 1'], [], ...aoa.map(row => [null, ...row])]]]), key: 'r71999.c8', reader: ['(function(f) readxl::read_excel(f, skip = 2))', 'readxl', 'tail(x$c8, 1)'], readerLabel: 'readxl::read_excel(skip=2)' });
    // A first sheet's row named as the second sheet is, of none of its keys
    cases.push({ label: 'xlsx: Excel, 720k cells, a row Notes beside a sheet Notes', file: workbook('notes.xlsx', [['Results', [...aoa.slice(0, -1), ['Notes', ...aoa.at(-1)!.slice(1)]]], ['Notes', [['term', 'note'], ['source', 'survey']]]]), key: 'r71998.c8', reader: ['readxl::read_excel', 'readxl', 'tail(x$c8, 2)[1]'] });
    // And one that gives a key of the sheet's, as row Notes.source's c0
    // and sheet Notes' row source's, read lazily, the first's value kept;
    // and so where the first sheet gives its row twice, which it warns of
    // itself
    cases.push({ label: 'xlsx: Excel, 720k cells, a row Notes.source beside a sheet Notes\'s row source', file: workbook('meet.xlsx', [['Results', [...aoa.slice(0, -1), ['Notes.source', ...aoa.at(-1)!.slice(1)]]], ['Notes', [['term', 'c0'], ['source', 1]]]]), key: 'r71998.c8', reader: ['readxl::read_excel', 'readxl', 'tail(x$c8, 2)[1]'] });
    cases.push({ label: 'xlsx: Excel, 720k cells, a row Notes.source given twice beside a sheet Notes\'s row source', file: workbook('meet-twice.xlsx', [['Results', [...aoa.slice(0, -2), ['Notes.source', ...aoa.at(-2)!.slice(1)], ['Notes.source', ...aoa.at(-1)!.slice(1)]]], ['Notes', [['term', 'c0'], ['source', 1]]]]), key: 'r71997.c8', reader: ['readxl::read_excel', 'readxl', 'tail(x$c8, 3)[1]'] });
    // 1,000 rows under 1,001 headings, a million values of few cells, the
    // last row's first value the millionth
    const wide: (string | number | null)[][] = [['term', ...Array.from({ length: 1001 }, (_, c) => 'c' + c)]];
    for (let r = 0; r < 1000; r++) wide.push(['r' + r, draw.real()]);
    cases.push({ label: 'xlsx: Excel, 1,000 rows under 1,001 headings, past 1,000,000 values', file: workbook('wide.xlsx', [['Results', wide]]), key: 'r999.c0', reader: ['readxl::read_excel', 'readxl', 'tail(x$c0, 1)'] });
    // Sheets an id and a two-digit score a row, as openxlsx::write.xlsx
    // writes a list of data frames: Trial and Trial.2, whose names start
    // alike, and ten of 25,000 rows, Site1 to Site10, each read lazily
    const scores = (rows: number) => [['id', 'score'], ...Array.from({ length: rows }, (_, r) => ['p' + (r + 1), (r + 1) % 100])];
    const eachSheet = (pick: string): [string, string, string] => ['(function(f) lapply(readxl::excel_sheets(f), function(s) readxl::read_excel(f, sheet = s)))', 'readxl', pick];
    const eachLabel = 'readxl::read_excel of each sheet';
    cases.push({ label: 'xlsx: Excel, sheets Trial and Trial.2 of 25,000 rows each, names that start alike', file: workbook('trial.xlsx', [['Trial', scores(25_000)], ['Trial.2', scores(25_000)]]), key: 'Trial.2.p25000.score', reader: eachSheet('x[[2]]$score[25000]'), readerLabel: eachLabel });
    cases.push({ label: 'xlsx: Excel, ten sheets of 25,000 rows each', file: workbook('sites.xlsx', Array.from({ length: 10 }, (_, s) => ['Site' + (s + 1), scores(25_000)] as [string, (string | number | null)[][]])), key: 'Site10.p25000.score', reader: eachSheet('x[[10]]$score[25000]'), readerLabel: eachLabel });
    // Two sheets of 200,000 rows, past what an embed may inflate to, 32 MiB,
    // within a values file's 48
    cases.push({ label: 'xlsx: Excel, two sheets of 200,000 rows each, over 32 MiB decompressed', file: workbook('two-sheets.xlsx', [['A', scores(200_000)], ['B', scores(200_000)]]), key: 'B.p200000.score', reader: eachSheet('x[[2]]$score[200000]'), readerLabel: eachLabel });
    // 11,000 rows of an id and 100 columns, X1 the row's number and the
    // rest 91% blank, as R's matrix of NA and 1 to 9 is, 1.1 million values
    // of 200,000 cells, read to the millionth, partway through a row; read
    // so too where an id is given twice, which the eager reader warns of
    // only where it's read, and where one has a dot
    const sparseRows = (last: string) => {
      const rows: (string | number | null)[][] = [['id', ...Array.from({ length: 100 }, (_, c) => 'X' + (c + 1))]];
      for (let r = 0; r < 11_000; r++) rows.push([r === 10_999 ? last : 'p' + (r + 1), r + 1, ...Array.from({ length: 99 }, () => (draw.small() < 91 ? null : 1 + draw.small() % 9))]);
      return rows;
    };
    cases.push({ label: 'xlsx: Excel, 11,000 rows under 101 headings, most cells blank, past 1,000,000 values', file: workbook('blank.xlsx', [['Sheet1', sparseRows('p11000')]]), key: 'p9000.X1', reader: ['readxl::read_excel', 'readxl', 'x$X1[9000]'] });
    cases.push({ label: 'xlsx: Excel, 11,000 rows under 101 headings, most cells blank, past 1,000,000 values, an id given twice', file: workbook('blank-twice.xlsx', [['Sheet1', sparseRows('p1')]]), key: 'p9000.X1', reader: ['readxl::read_excel', 'readxl', 'x$X1[9000]'] });
    cases.push({ label: 'xlsx: Excel, 11,000 rows under 101 headings, most cells blank, past 1,000,000 values, an id with a dot', file: workbook('blank-dot.xlsx', [['Sheet1', sparseRows('p1.a')]]), key: 'p9000.X1', reader: ['readxl::read_excel', 'readxl', 'x$X1[9000]'] });
    // A survey of 12,000 people at 20 sites, each `site01.00001`, asked 100
    // questions, each a tenth of them, 1.2 million values of 120,000 cells
    const survey: (string | number | null)[][] = [['id', ...Array.from({ length: 100 }, (_, c) => 'X' + (c + 1))]];
    for (let r = 0; r < 12_000; r++) survey.push(['site' + String(1 + Math.floor(r / 600)).padStart(2, '0') + '.' + String(r + 1).padStart(5, '0'), ...Array.from({ length: 100 }, (_, c) => (Math.floor(c / 10) === r % 10 ? 1 + draw.small() % 5 : null))]);
    cases.push({ label: 'xlsx: Excel, a survey of 12,000 people, ids site.person, 100 questions, 90% blank', file: workbook('survey.xlsx', [['Sheet1', survey]]), key: 'site01.00001.X1', reader: ['readxl::read_excel', 'readxl', 'x$X1[1]'] });
    // DESeq2's results of 60,000 genes, their ids with versions, a gene of no
    // counts' all missing but its mean, in three contrasts, a sheet each, and
    // in four side by side, 1.08 and 1.44 million values of six digits, each
    // file within the 16 MB a values file may have
    const statistics = ['baseMean', 'log2FoldChange', 'lfcSE', 'stat', 'pvalue', 'padj'];
    const genes = Array.from({ length: 60_000 }, (_, r) => ({ id: 'ENSG' + String(r + 1).padStart(11, '0') + '.' + (1 + r % 15), none: draw.small() < 40, low: draw.small() < 30 }));
    const results = ({ none, low }: (typeof genes)[number]) => statistics.map((_, c) => (none ? (c ? null : 0) : low && c === 5 ? null : Number(draw.real().toPrecision(6))));
    const deseq = [['gene_id', ...statistics] as (string | number | null)[]];
    cases.push({ label: 'xlsx: Excel, DESeq2 results of 60,000 versioned genes, 3 contrasts, a sheet each', file: workbook('contrasts.xlsx', ['A', 'B', 'C'].map(name => [name, deseq.concat(genes.map(gene => [gene.id, ...results(gene)]))])), key: 'B.ENSG00000000005.5.baseMean', reader: eachSheet('x[[2]]$baseMean[5]'), readerLabel: eachLabel });
    cases.push({ label: 'xlsx: Excel, DESeq2 results of 60,000 versioned genes, 4 contrasts side by side', file: workbook('contrasts-wide.xlsx', [['Sheet1', [['gene_id', ...['A', 'B', 'C', 'D'].flatMap(name => statistics.map(statistic => statistic + '_' + name))], ...genes.map(gene => [gene.id, ...results(gene), ...results(gene), ...results(gene), ...results(gene)])]]]), key: 'ENSG00000000005.5.baseMean_B', reader: ['readxl::read_excel', 'readxl', 'x$baseMean_B[5]'] });
    // A panel, as openxlsx writes a data frame of each id's two waves: an
    // id, the wave and 50 numbers of three decimals a row, as round(x, 3)
    // gives, 10,000 ids, 1,020,000 values, each
    // id's second wave's values differing from its first's, so each shows
    // its shortcode, as a key given twice differently does
    const panel: (string | number | null)[][] = [['id', 'wave', ...Array.from({ length: 50 }, (_, c) => 'x.' + (c + 1))]];
    for (let r = 0; r < 20_000; r++) panel.push([1 + (r >> 1), 1 + (r & 1), ...Array.from({ length: 50 }, () => Math.round(draw.real() * 1000) / 1000)]);
    cases.push({ label: 'xlsx: Excel, a panel of 10,000 ids in two waves, 1,020,000 values', file: workbook('panel.xlsx', [['Sheet1', panel]]), key: '9000.wave', reader: ['readxl::read_excel', 'readxl', 'x$wave[17999]'] });
    // 100 sheets of 4 cells each, two in row 1 and two in row 1048576, as
    // the reader keeps only rows with a cell, not each row to the last;
    // written in rows 1 and 2, then row 2 moved in each sheet's XML, as
    // SheetJS writes each row of a sheet's range, a million a sheet
    const sparse = XLSX.utils.book_new();
    for (let s = 1; s <= 100; s++) XLSX.utils.book_append_sheet(sparse, { A1: { t: 's', v: 'key' }, B1: { t: 's', v: 'value' }, A2: { t: 's', v: 'x' }, B2: { t: 'n', v: s }, '!ref': 'A1:B2' }, 'S' + s);
    const zip = await JSZip.loadAsync(XLSX.write(sparse, { type: 'array', bookType: 'xlsx' }));
    for (let s = 1; s <= 100; s++) {
      const path = 'xl/worksheets/sheet' + s + '.xml';
      zip.file(path, (await zip.file(path)!.async('string')).replace(/<row r="2"/, '<row r="1048576"').replace(/<c r="([AB])2"/g, (_, c: string) => '<c r="' + c + '1048576"').replace('ref="A1:B2"', 'ref="A1:B1048576"'));
    }
    cases.push({ label: 'xlsx: Excel, 100 sheets of 4 cells, each\'s last in row 1048576', file: write('sparse.xlsx', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })), key: 'S5.x' });
  }
}

for (const [index, { label, file, listing, key, reader, readerLabel, docx, shortcode }] of cases.entries()) {
  // Its own document, as two cases may read one file listed alike
  const one = doc(index + '-' + file + (listing ? '.listed' : '') + (shortcode ? '.' + shortcode : '') + '.md', listing ?? file, 'Result {{< ' + (shortcode ?? 'var') + ' ' + key + ' >}}.');
  runs.push([label, ['bun', cli, one, '--to', 'md', '--force']]);
  if (docx) runs.push([label + ', Word export', ['bun', cli, one, '--to', 'docx', '--force']]);
  if (knitr && reader && hasR(reader[1])) runs.push([label + ', knitr ' + (readerLabel ?? reader[0]), r(reader[0], file, reader[2])]);
}

// With --reasons, why each case's file is read eagerly, if it is, read here
if (process.argv[2] === '--reasons') {
  const values = await import('../src/values');
  for (const { label, file, listing } of cases) {
    if (only && !label.includes(only)) continue;
    const reasons: string[] = [];
    values.onEagerRead(reason => reasons.push(reason));
    const header = / header-row=(\S+)/.exec(listing ?? '')?.[1];
    const headerRow = header === undefined ? undefined : header === 'none' ? -2 : Number(header) - 1;
    const bytes = new Uint8Array(readFileSync(join(dir, file)));
    const text = () => new TextDecoder().decode(bytes);
    if (file.endsWith('.csv')) values.flattenTable(text(), ',', headerRow);
    else if (file.endsWith('.dta')) values.flattenDta(bytes, headerRow);
    else if (file.endsWith('.json')) values.flattenJson(text());
    else if (file.endsWith('.yaml')) values.flattenYaml(text());
    else if (file.endsWith('.xlsx')) values.flattenWorkbook(bytes, headerRow);
    console.log(label + ' => ' + (reasons.join(', ') || 'lazy'));
  }
  process.exit(0);
}
console.log('| Run | Peak RSS | Seconds |\n| --- | --- | --- |');
for (const [label, command] of runs) {
  if (only && !label.includes(only)) continue;
  const { mb, seconds, ok } = measure(command);
  // Of an export to Markdown, whether it shows its value, as a key it
  // misses takes another path, the missing key's hint
  const md = command[0] === 'bun' && command.at(-2) === 'md' ? join(dir, command[2].replace(/\.md$/, '.resolved.md')) : undefined;
  const missed = md && existsSync(md) && readFileSync(md, 'utf8').includes('{{<') ? ' (shows its shortcode)' : '';
  console.log('| ' + label + missed + ' | ' + (ok ? mb.toFixed(0) + ' MB' : 'failed') + ' | ' + seconds.toFixed(2) + ' |');
}
