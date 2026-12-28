import { afterAll, afterEach, beforeAll, describe, expect, test, setDefaultTimeout } from 'bun:test';
import { MISSING, writeDta } from '@jbearak/dta-parser';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { resolve } from 'path';
import { lazyValueTable, valueTable } from './dta-parser';
import { formatNumber, formatSections } from './excel-number-format';
import type { ProjectFiles } from './project-files';
import { cellObject, valueCell, valueWorkbook } from './xlsx-parser';
import { parseCsv, scanCsv } from './csv-parser';
import { flattenDta, flattenJson, flattenTable, flattenWorkbook, flattenYaml, hasPlaces, keyName, onEagerRead, readTablesEagerly, readValues, resolveValue, setRecentTermCells, setWorkbookValues, type EagerReason, type FlatValues, type ValueSet } from './values';

// CI takes up to seven times as long as a laptop, past the 5 s a test has
setDefaultTimeout(120_000);

// The lazy reader of plain tables (see lazyTable) against the eager one,
// tableEntries and flattenTree, which it must agree with in every key,
// value, parent, line, row, cell, header and warning, on tables plain and
// not, as the eager reader is the oracle.

afterEach(() => readTablesEagerly(false));

// Each eager read of the lazy readers' tests by its reason, which
// afterAll holds to EAGER_REASONS, so no new way a file is read in full comes
// in unnamed
const eagerReads = new Map<EagerReason, number>();
beforeAll(() => onEagerRead(reason => eagerReads.set(reason, (eagerReads.get(reason) ?? 0) + 1)));

/** A seeded generator, so a failure can be run again */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Puts `list` in a random order: not by sort(), whose calls of its
 *  comparison, and so the numbers drawn, are each platform's own */
function shuffle<T>(list: T[], next: () => number): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const KEYS = ['age', 'sex', 'wt', 'hp', 'x', 'y', 'a.b', 'estimate', 'b', '(Intercept)', 'group 1', 'r1', 'r2', 'r3', 'n', ''];
const NAMES = ['estimate', 'std.error', 'p.value', 'conf.low', 'conf.high', 'n', 'mean', 'sd', 'value', 'c1', 'c2', 'c3', '2019', 'part', 'term', 'statistic', 'ci', 'lo', 'hi', '', 'x:y', 'interval', '95% CI', 'conf', 'period'];
const VALUES = ['1', '0.5', '-2.25', '.497', '-.3', '1e-5', 'abc', '', ' 3 ', '="1,2"', '"a,b"', '"line\nbreak"', 'NA', '0', '1250'];

function table(next: () => number): string {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const columns = 1 + Math.floor(next() * 4);
  // Plain names; and, of those, keys as microdata's, repeated, blank or
  // with a dot, as a number's
  const plain = next() < 0.6;
  const micro = plain && next() < 0.5;
  const names: string[] = [];
  while (names.length < columns) {
    const name = plain ? 'c' + names.length + pick(['', '_v', 'x']) : pick(NAMES);
    if (!plain || !names.includes(name)) names.push(name);
  }
  const lines = [[pick(plain ? ['term', 'id', ''] : ['term', 'id', '', 'part']), ...names].join(',')];
  const rows = 1 + Math.floor(next() * (micro ? 14 : 8));
  const used = new Set<string>();
  for (let r = 0; r < rows; r++) {
    let key = micro ? pick(['f', 'm', '', '1.5', '1', 'f', '2.25', 'a.b', 'a']) : plain ? 'k' + r : pick(KEYS);
    if (plain && !micro && used.has(key)) key += 'z';
    used.add(key);
    // A row short of the header, or past it, as a trailing comma makes one
    const width = columns - (next() < 0.1 ? 1 : 0) + (next() < 0.1 ? 1 + Math.floor(next() * 2) : 0);
    const cells = Array.from({ length: width }, () => pick(VALUES));
    lines.push([key, ...cells].join(',') + (next() < 0.05 ? ',' : ''));
  }
  return lines.join(next() < 0.5 ? '\n' : '\r\n') + (next() < 0.5 ? '\n' : '');
}

const shown = (value: { kind: string; text?: string } | undefined) => value && value.kind + ':' + (value.text ?? '');
/** A field's cells below it, a run of rows with no key, as their values
 *  and their bounds where an interval's heading spans two columns */
const belows = (field: { below?: { value: { kind: string; text?: string }; span?: string; below?: unknown } } | undefined) => {
  const out: unknown[] = [];
  for (let at = field?.below; at; at = at.below as typeof at) out.push(shown(at.value) + (at.span ?? ''));
  return out.join('|');
};

/** Every conflict, in order, as a Map's reads give them, which a lazy
 *  table's are made to: its entries, once the lookups of each and of
 *  `keys`, its size and its other lists are found to agree with them */
function conflictsOf(conflicts: Map<string, string> | undefined, keys: string[]): [string, string][] {
  const entries = [...(conflicts ?? [])];
  if (!conflicts) return entries;
  const byKey = new Map(entries);
  expect(byKey.size).toBe(entries.length);
  expect(conflicts.size).toBe(entries.length);
  expect([...conflicts.keys()]).toEqual([...byKey.keys()]);
  expect([...conflicts.values()]).toEqual([...byKey.values()]);
  const each: [string, string][] = [];
  conflicts.forEach((message, key) => each.push([key, message]));
  expect(each).toEqual(entries);
  // Keys near one it has too, as its row's, or with more after it
  for (const key of new Set([...byKey.keys(), ...keys, '', '.', ...[...byKey.keys()].flatMap(key => [key + '.x', key.replace(/\.[^.]*$/, ''), key.slice(1), 'x.' + key])])) {
    expect([key, conflicts.get(key), conflicts.has(key)]).toEqual([key, byKey.get(key), byKey.has(key)]);
  }
  return entries;
}

function snapshot(flat: FlatValues) {
  return {
    // In their order too, which completions list
    order: [...flat.values.keys()],
    rowOrder: [...flat.rows.keys()],
    values: [...flat.values.entries()].map(([key, field]) => [key, shown(field.value), field.parent ?? '', field.name ?? '', field.line, belows(field), field.span ?? '', field.alias ?? '']).sort(),
    rows: [...flat.rows.entries()].map(([key, row]) => [key, row.line, row.cell ?? '', !!row.column, [...row.fields].map(([name, field]) => [name, shown(field.value), field.line, belows(field), !!field.duplicate, field.span ?? '', field.alias ?? ''])]).sort(),
    cells: [...(flat.cells ?? new Map()).entries()].map(([address, field]) => [address, shown(field.value), field.line, belows(field), field.span ?? '']).sort(),
    lists: [...flat.lists.keys()].sort(),
    headers: (flat.headers ?? []).map(header => JSON.stringify(header)).sort(),
    warnings: flat.warnings,
    conflicts: conflictsOf(flat.conflicts, [...flat.values.keys(), ...flat.rows.keys()]),
  };
}

describe('the lazy reader of a plain table', () => {
  test('agrees with the eager one on 600 random tables, plain and not', () => {
    const next = random(20261221);
    let lazy = 0, none = 0;
    for (let i = 0; i < 600; i++) {
      const text = table(next);
      // header-row= the first row, none (-2, NO_HEADER) or not given
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        if (read.lazy) lazy++;
        if (read.lazy && headerRow === -2) none++;
        expect({ text, headerRow, ...snapshot(read) }).toEqual({ text, headerRow, ...snapshot(eager) });
      }
    }
    // Enough of them plain to test the lazy reader at all
    expect(lazy).toBeGreaterThan(300);
    expect(none).toBeGreaterThan(300);
  }, 120_000);

  test('gives each value one object, as the eager reader does, which formats compare', () => {
    const read = flattenTable('term,estimate,conf.low_\nage,1,0\nsex,2,1\n', ',');
    expect(read.lazy).toBeDefined();
    expect(read.values.get('age.estimate')!.value).toBe(read.rows.get('age')!.fields.get('estimate')!.value);
    expect(read.values.get('age.estimate')).toBe(read.values.get('age.estimate'));
    expect(read.cells!.get('B2')!.value).toBe(read.values.get('age.estimate')!.value);
  });
});

function setSnapshot(set: ValueSet, keys: string[]) {
  return {
    order: [...set.values.keys()],
    rowOrder: [...set.rows.keys()],
    values: [...set.values.entries()].map(([key, value]) => [key, shown(value)]).sort(),
    sources: [...set.sources.entries()].map(([key, source]) => [key, JSON.stringify(source)]).sort(),
    rows: [...set.rows.entries()].map(([key, row]) => [key, row.file, row.line, [...row.fields].map(([name, field]) => [name, shown(field.value)])]).sort(),
    cells: [...set.cells.entries()].map(([key, cell]) => [key, cell.key, shown(cell.value), JSON.stringify(cell.source)]).sort(),
    warnings: set.warnings,
    conflicts: conflictsOf(set.conflicts, [...set.values.keys(), ...set.rows.keys(), ...keys]),
    shadowed: [...set.shadowedRows].sort(),
    resolved: keys.map(key => [key, JSON.stringify(resolveValue(set, key, {})), JSON.stringify(resolveValue(set, key, { format: 'est-ci' })), JSON.stringify(resolveValue(set, key, {}, 'cell'))]),
  };
}

describe('a document\'s values from lazy tables', () => {
  test('agree with the eager reader\'s, across files that give the same keys and rows', () => {
    const next = random(42);
    for (let i = 0; i < 150; i++) {
      const files: Record<string, string> = {
        '/p/a.csv': table(next),
        '/p/b.csv': table(next),
        // A value of a key a later table gives as a row, which shadows it
        '/p/c.json': JSON.stringify({ k0: next() < 0.5 ? 4 : { c0: Math.floor(next() * 3) }, k1: next() < 0.5 ? 5 : { c1_v: 1 }, age: next() < 0.5 ? 1 : { estimate: 2 }, b2: 7 }),
      };
      const order = next() < 0.5 ? '[a.csv, b.csv, c.json]' : '[c.json, a.csv, b.csv prefix=' + (next() < 0.5 ? 'm' : 'a') + ']';
      const markdown = '---\nvalues: ' + order + '\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = ['k0', 'k0.c0', 'k1', 'k1.c1_v', 'k1.c0', 'age', 'age.estimate', 'B2', 'b2', 'm.k0.c0', 'a.B2', 'k2', 'sex.estimate', 'wt'];
      readTablesEagerly(true);
      const eager = setSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const lazy = setSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ files, order, ...lazy }).toEqual({ files, order, ...eager });
    }
  }, 120_000);
});

describe('cell completions from a lazy table', () => {
  test('make only the cells they suggest, with an origin cell too', async () => {
    const { valueCompletions } = await import('./lsp/value-language');
    const rows = ['id,a,b', ...Array.from({ length: 2000 }, (_, r) => 'r' + r + ',' + r + ',' + (r * 2))];
    const files: Record<string, string> = { '/p/t.csv': rows.join('\n') + '\n' };
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
    const set = readValues('---\nvalues: t.csv\n---\n', '/p/complete.md', resolver);
    const made = new Set<string>();
    const get = set.cells.get.bind(set.cells);
    set.cells.get = (key: string) => { made.add(key); return get(key); };
    const items = valueCompletions(set, 'C19', 'cell', { shortcode: 'cell', replaceStart: 0, prefix: 'C19', option: 'level', key: 'B2' }).items;
    expect(items.map(item => item.key)).toContain('C19');
    // The origin's own, and those that start C19: C19, C190 to C199, C1900 to C1999
    expect(made.size).toBeLessThan(150);
  });
});

describe('the lazy reader of a .dta file', () => {
  /** A random data set: its first variable a key, as a results file's
   *  term or microdata's repeated group, the rest numbers in Stata's
   *  formats, labelled or missing, or strings */
  function dataSet(next: () => number): Uint8Array {
    const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
    const rows = Math.floor(next() * 12);
    const keyKind = pick(['term', 'term', 'group', 'number', 'labelled']);
    const keys = keyKind === 'term' ? Array.from({ length: rows }, (_, r) => 'x' + r)
      : keyKind === 'group' ? Array.from({ length: rows }, () => pick(['f', 'm', '', ' f ', '1.5', 'a.b', 'a', 'b', 'Mean']))
        : Array.from({ length: rows }, () => pick([1, 2, 2.5, 3, null, MISSING['.a']]));
    const variables: Parameters<typeof writeDta>[0]['variables'][number][] = [{ name: pick(['term', 'id', 'group', 'parm']), values: keys as never, ...(keyKind === 'labelled' ? { valueLabels: 'keys' } : {}) }];
    const columns = 1 + Math.floor(next() * 4);
    for (let c = 0; c < columns; c++) {
      const kind = pick(['number', 'number', 'string', 'date', 'labelled']);
      const name = pick(['estimate', 'std_error', 'p', 'n', 'c' + c, 'mean', 'min90']) + (c ? '' : '');
      if (variables.some(variable => variable.name === name)) continue;
      if (kind === 'string') variables.push({ name, values: Array.from({ length: rows }, () => pick(['a', ' b ', '', 'NA', '1.5', 'caf\u00e9'])) });
      else variables.push({
        name,
        values: Array.from({ length: rows }, () => pick([0, 1, -2.25, 0.497, 1e-5, 1250, 1250, null, MISSING['.'], MISSING['.b']])) as never,
        format: kind === 'date' ? '%td' : pick(['%9.2f', '%10.0g', '%9.3e', '%9.0fc', '%8.0g']),
        ...(kind === 'labelled' ? { valueLabels: 'vals' } : {}),
      });
    }
    return writeDta({
      variables,
      valueLabels: {
        keys: new Map<number, string>([[1, 'one'], [2, 'two'], [3, 'one']]),
        vals: new Map<number | typeof MISSING['.b'], string>([[1, 'yes'], [0, 'no'], [MISSING['.b'], 'refused']]),
      },
      timestamp: '01 Jan 2026 00:00',
    });
  }

  test('agrees with the eager one on 400 random data sets', () => {
    const next = random(7);
    let lazy = 0;
    for (let i = 0; i < 400; i++) {
      const bytes = dataSet(next);
      for (const headerRow of [undefined, 0]) {
        readTablesEagerly(true);
        const eager = flattenDta(bytes, headerRow);
        readTablesEagerly(false);
        const read = flattenDta(bytes, headerRow);
        if ('error' in eager || 'error' in read) { expect(read).toEqual(eager); continue; }
        if (read.lazy) lazy++;
        expect({ i, headerRow, ...snapshot(read) }).toEqual({ i, headerRow, ...snapshot(eager) });
      }
      // Its cells read by variable, as both readers read them, against
      // its cells read by observation
      const byRow = valueTable(bytes, 1_000_000);
      const byColumn = lazyValueTable(bytes, 1_000_000);
      expect([byColumn.names, byColumn.length, byColumn.truncated]).toEqual([byRow.names, byRow.rows.length, byRow.truncated]);
      expect(byRow.rows.map((row, r) => row.map((_, c) => byColumn.cell(r, c)))).toEqual(byRow.rows);
      expect(byRow.rows.map((row, r) => row.map((_, c) => byColumn.text(r, c)))).toEqual(byRow.rows.map(row => row.map(cell => cell.display)));
    }
    expect(lazy).toBeGreaterThan(150);
  }, 120_000);

  /** A random data set whose first variable is a key as ids are: numbers,
   *  whole, negative, decimal and large, in Stata's formats, labelled or
   *  missing, some of them shown alike, as 2 and 2.4 in %9.0f; or strings
   *  with spaces, cases, dots, repeats and blanks; narrow, one value
   *  column, or wide */
  function keyedDataSet(next: () => number): Uint8Array {
    const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
    const rows = 1 + Math.floor(next() * 24);
    const name = pick(['id', 'term', 'pid']);
    let key: Parameters<typeof writeDta>[0]['variables'][number];
    if (next() < 0.6) {
      const format = pick(['%9.2f', '%10.0g', '%td', '%8.0g', '%9.0g', '%12.0g', '%-9.0g', '%12.3g', '%9.0f', '%9.0fc', '%010.0g', '%9.3e', '%tcHH:MM_DAYNAME', '%tc!<HH!>']);
      const pool = [0, -0, 1, 2, 22, -2, 7, 10, 2.4, 2.000000001, 1.999999999, 1.5, -0.25, 10000, 100000, 1000000, -1000000, 1200000, 12000000,
        12345678, 123456789, 99999999, 1e14, -1e14, 1e15, 1e15 - 1, 2 ** 53, 2 ** 60, -(2 ** 60), 1e20, 1e21, -100000, null, MISSING['.'], MISSING['.a']];
      key = { name, values: Array.from({ length: rows }, () => pick(pool)) as never, format, ...(next() < 0.25 ? { valueLabels: 'ids' } : {}) };
    } else {
      const pool = ['a', 'A', 'a b', ' a', 'a ', 'a.b', '.a', 'a.', '.', '(x)', 'eta2', 'x9_trend', '9trend\u0010', 'se', 'SE', 'b', 'Mean', '', '  ', 'x1', '1', '22', 'r10', 'r1', 'caf\u00e9'];
      key = { name, values: Array.from({ length: rows }, () => pick(pool)) };
    }
    const variables = [key];
    const columns = next() < 0.5 ? 1 : 2 + Math.floor(next() * 7);
    for (let c = 0; c < columns; c++) {
      const values = Array.from({ length: rows }, () => pick([0, 1, -2.25, 0.497, 1e-5, 1250, 7, null, MISSING['.']])) as never;
      variables.push(c % 3 === 2 ? { name: 's' + c, values: Array.from({ length: rows }, () => pick(['a', ' b ', '', '1.5'])) } : { name: c ? 'c' + c : 'value', values, format: pick(['%9.2f', '%10.0g', '%9.3e']) });
    }
    return writeDta({
      variables,
      valueLabels: { ids: new Map<number | typeof MISSING['.a'], string>([[1, 'one'], [2, 'two'], [22, '2'], [1000000, 'a.b'], [MISSING['.a'], 'refused']]) },
      timestamp: '01 Jan 2026 00:00',
    });
  }

  test('shows a cell\'s text as HTML, a %tc mask\'s marks escaped, both ways a cell is read', () => {
    // Each mark alone too, as text with nothing to escape is kept as it is
    const marks = ['!<!&!"!>', '!<', '!&', '!"', '!>', ''];
    const bytes = writeDta({ variables: marks.map((mask, c) => ({ name: 'v' + c, values: [0, 1], format: '%tc' + mask + 'HH' })), timestamp: '01 Jan 2026 00:00' });
    const byColumn = lazyValueTable(bytes, 1_000_000);
    const shownAs = ['&lt;&amp;&quot;&gt;00', '&lt;00', '&amp;00', '&quot;00', '&gt;00', '00'];
    expect(valueTable(bytes, 1_000_000).rows[0].map(cell => cell.display)).toEqual(shownAs);
    expect(marks.map((_, c) => byColumn.text(0, c))).toEqual(shownAs);
    expect(byColumn.whole(0, 0)).toBeUndefined();
  });

  test('tells apart keys whose hashes are the same, an integer\'s and a text\'s, as eager does', () => {
    // 40189 and 797186, -449389 and -1006644, and r66999 and r916676 hash
    // alike (see keyHash); 797186.0000001 shows as 797186 in %10.0g, but
    // isn't an integer, so is read by its text
    const numbers = writeDta({ variables: [{ name: 'id', values: [40189, 797186.0000001, 797186, -449389, -1006644, 40189], format: '%10.0g' }, { name: 'value', values: [1, 2, 3, 4, 5, 1] }], timestamp: '01 Jan 2026 00:00' });
    const strings = writeDta({ variables: [{ name: 'id', values: ['r66999', 'r916676', 'r66999'] }, { name: 'value', values: [1, 2, 3] }], timestamp: '01 Jan 2026 00:00' });
    for (const [bytes, keys] of [[numbers, ['40189', '797186', '-449389', '-1006644']], [strings, ['r66999', 'r916676']]] as const) {
      readTablesEagerly(true);
      const eager = flattenDta(bytes) as FlatValues;
      readTablesEagerly(false);
      const read = flattenDta(bytes) as FlatValues;
      expect(read.lazy).toBeDefined();
      expect(snapshot(read)).toEqual(snapshot(eager));
      expect([...read.rows.keys()]).toEqual(keys);
      expect(keys.map(key => shown(read.values.get(key + '.value')?.value))).toEqual(keys.map(key => shown(eager.values.get(key + '.value')?.value)));
    }
  });

  /** Keys a document may look for, given or not, as an id written another way */
  const SOUGHT = ['02', '2.0', '1e+06', '1000000', '-0', '0', '2', '22', '1', '7', '10', '1.5', '2.4', '-2', '-1e+06', '10000', '100000', '1e+05', '1200000', '1.2e+06',
    '12345678', '1.235e+07', '123456789', '1.23e+08', '1.000e+14', '1e+14', '100000000000000', '1e+15', '999999999999999', String(2 ** 60), String(-(2 ** 60)), '1e+21', 'one', 'two', 'refused', 'a.b',
    'a', 'A', 'a_b', '_a', 'a_', '_', '_x_', 'x9_trend', 'se', 'SE', 'b', 'Mean', 'eta2', 'x1', 'r1', 'r10', 'caf_', '9trend_'];

  test('agrees with the eager one on 600 random key columns, numbers and strings, narrow and wide, and the keys looked for', () => {
    const next = random(20261222);
    let lazy = 0, whole = 0;
    for (let i = 0; i < 600; i++) {
      const bytes = keyedDataSet(next);
      readTablesEagerly(true);
      const eager = flattenDta(bytes);
      readTablesEagerly(false);
      const read = flattenDta(bytes);
      if ('error' in eager || 'error' in read) { expect(read).toEqual(eager); continue; }
      if (read.lazy) lazy++;
      expect({ i, ...snapshot(read) }).toEqual({ i, ...snapshot(eager) });
      // Each key looked for, alone, as a value's and a row's, given or not
      const lookups = (flat: FlatValues) => SOUGHT.flatMap(key => [key, key + '.value', key + '.c1'].map(full => [
        full, flat.values.has(full), shown(flat.values.get(full)?.value), flat.rows.has(full),
        [...flat.rows.get(full)?.fields ?? []].map(([field, value]) => field + '=' + shown(value.value)).join(' '),
      ]));
      expect({ i, lookups: lookups(read) }).toEqual({ i, lookups: lookups(eager) });
      // A number read as an integer's text, without making it, is that text
      const byRow = valueTable(bytes, 1_000_000);
      const byColumn = lazyValueTable(bytes, 1_000_000);
      expect({ i, text: byRow.rows.map((row, r) => row.map((_, c) => byColumn.text(r, c))) }).toEqual({ i, text: byRow.rows.map(row => row.map(cell => cell.display)) });
      for (let r = 0; r < byColumn.length; r++) {
        const number = byColumn.whole(r, 0);
        if (number === undefined) continue;
        whole++;
        expect([i, r, String(number), String(number)]).toEqual([i, r, byColumn.text(r, 0), byRow.rows[r][0].display]);
      }
    }
    expect(lazy).toBeGreaterThan(300);
    expect(whole).toBeGreaterThan(500);
  }, 120_000);
});

describe('a key\'s name', () => {
  /** keyName as it was, by replacing, which a name already a key's skips */
  const replaced = (name: string) => {
    const safe = name.replace(/[^A-Za-z0-9_.-]/g, '_');
    let start = 0, end = safe.length;
    while (start < end && safe[start] === '.') start++;
    while (end > start && safe[end - 1] === '.') end--;
    return '_'.repeat(start) + safe.slice(start, end) + '_'.repeat(safe.length - end) || '_';
  };

  test('is a name\'s characters a key can\'t have as _, whether or not it has any', () => {
    const next = random(11);
    const names = ['', 'a', 'a.b', '.a', 'a.', '.', '..', 'a..b', '-1', '1e+06', 'a b', '(Intercept)', 'caf\u00e9', '_', 'x9_trend'];
    const chars = 'aZ09_.-+ \u00e9';
    for (let i = 0; i < 2000; i++) names.push(Array.from({ length: Math.floor(next() * 6) }, () => chars[Math.floor(next() * chars.length)]).join(''));
    expect(names.map(keyName)).toEqual(names.map(replaced));
  });
});

describe('a document\'s values read again', () => {
  test('are the set read before, from files read again into new arrays, past a read of text with no frontmatter', () => {
    let reads = 0;
    let estimate = '1';
    const resolver = {
      resolveRelative: (_: string, relative: string) => '/p/' + relative,
      // Each read a new array, as a file read from disk again is
      readFile: (file: string) => { reads++; return file === '/p/m.csv' ? new TextEncoder().encode('term,estimate\nage,' + estimate + '\n') : null; },
    };
    const markdown = '---\nvalues: m.csv\n---\n\nAge {{< var age.estimate >}}.\n';
    const first = readValues(markdown, '/p/memo.md', resolver);
    // As export reads a fragment's values, of no document, between a
    // document's two reads
    readValues('No frontmatter here.\n', undefined, resolver);
    const again = readValues(markdown, '/p/memo.md', resolver);
    expect(again).toBe(first);
    expect(reads).toBe(2);
    // The document's own text without values lets the set go, and reads
    // its files again after
    readValues('No values now.\n', '/p/memo.md', resolver);
    expect(readValues(markdown, '/p/memo.md', resolver)).not.toBe(first);
    // A file whose bytes changed is read again, by the same resolver
    const kept = readValues(markdown, '/p/memo.md', resolver);
    expect(readValues(markdown, '/p/memo.md', resolver)).toBe(kept);
    estimate = '2';
    expect(readValues(markdown, '/p/memo.md', resolver)).not.toBe(kept);
    // A file missing from both reads leaves the set kept
    const missing = '---\nvalues: [m.csv, gone.csv]\n---\n';
    const once = readValues(missing, '/p/memo.md', resolver);
    expect(readValues(missing, '/p/memo.md', resolver)).toBe(once);
  });
});

describe('the values of documents open together', () => {
  // As the language server reads them: a file's bytes the same array while
  // it's unchanged, a reader for each document, and the sets read before
  const world = (texts: Record<string, string>, { times = {}, project }: { times?: Record<string, number>; project?: ProjectFiles } = {}) => {
    const bytes: Record<string, Uint8Array> = {}, open: ValueSet[] = [];
    let commits = 0;
    const write = (file: string, text: string) => { bytes['/p/' + file] = new TextEncoder().encode(text); };
    for (const file in texts) write(file, texts[file]);
    const read = (file: string, markdown: string) => {
      const set = readValues(markdown, '/p/' + file, {
        resolveRelative: (from, to) => resolve(from, '..', to), readFile: file => bytes[file] ?? null, modifiedTime: file => times[file.slice(3)],
        committedLater: pairs => { commits++; return pairs.map(() => undefined); }, project,
      }, true, open);
      open.push(set);
      return set;
    };
    return { read, write, times, commits: () => commits };
  };
  const naming = (paper: string) => '---\nvalues: ' + paper + '\n---\n';

  test('are one paper\'s set for its sections, under each one\'s own warnings, till one of its files changes', () => {
    const { read, write } = world({ 'a.md': naming('m.json'), 'b.md': naming('[m.json, n.json]'), 'm.json': '{"age": 1}', 'n.json': '{"sex": 2}' });
    const paper = read('a.md', naming('m.json')), one = read('s1.md', naming('a.md')), other = read('t1.md', naming('b.md'));
    // Read between them, one of another paper with the same file
    const two = read('s2.md', '---\nvalues: a.md\nvalue-digits: 1\n---\n');
    expect(one.values).toBe(paper.values);
    expect(two.values).toBe(paper.values);
    expect(other.values).not.toBe(paper.values);
    expect(read('t2.md', naming('b.md')).values).toBe(other.values);
    expect(one.warnings).toEqual([]);
    expect(two.warnings).toEqual(['value-digits is ignored here, as a.md gives the settings. Set it there.']);
    write('m.json', '{"age": 3}');
    const after = read('s1.md', naming('a.md'));
    expect(after.values.get('age')).toEqual({ kind: 'number', text: '3' });
    expect(one.values.get('age')).toEqual({ kind: 'number', text: '1' });
    expect(read('s2.md', naming('a.md')).values).toBe(after.values);
    // The paper's own settings too
    write('a.md', naming('m.json digits=2'));
    expect(read('s1.md', naming('a.md')).values).not.toBe(after.values);
  });

  test('are each document\'s own where one may not show a file the other may', () => {
    const { read } = world({ 'a.md': naming('m.json'), 'm.json': '{"age": 1}' }, { project: { hint: 'Add it.', has: (path, paper) => !path.endsWith('m.json') || paper === '/p/s1.md' } });
    expect(read('s1.md', naming('a.md')).values.has('age')).toBe(true);
    const kept = read('s2.md', naming('a.md'));
    expect(kept.values.has('age')).toBe(false);
    expect(kept.warnings).toEqual(['In a.md: Values file m.json is outside the project, so it wasn\'t read. Add it.']);
  });

  test('are each document\'s own where git says which of a file and its script is later, as a commit changes no time', () => {
    const paper = naming('m.json from=run.R');
    const { read, times, commits } = world({ 'a.md': paper, 'm.json': '{"age": 1}' }, { times: { 'm.json': 2, 'run.R': 1 } });
    const one = read('s1.md', naming('a.md'));
    expect(read('s2.md', naming('a.md')).values).toBe(one.values);
    expect(commits()).toBe(0);
    times['run.R'] = 3;
    const stale = read('s1.md', naming('a.md'));
    expect([...stale.stale.keys()]).toEqual(['/p/m.json']);
    expect(read('s2.md', naming('a.md')).values).not.toBe(stale.values);
    expect(commits()).toBe(2);
  });

  test('are held by their documents alone, not as the last read', () => {
    const bytes = new TextEncoder().encode('{"age": 1}'), text = naming('m.json');
    const resolver = { resolveRelative: (from: string, to: string) => resolve(from, '..', to), readFile: () => bytes };
    const set = readValues(text, '/p/a.md', resolver, true, []);
    expect(readValues(text, '/p/a.md', resolver, true, [set])).toBe(set);
    expect(readValues(text, '/p/a.md', resolver)).not.toBe(set);
  });

  test('are read of a file listed under several prefixes as of so many files, each with a tree of its own', () => {
    // Whose tree holds what a key given twice was last found to give, which
    // one tree compared with itself lost, and threw
    const text = '{"a.b": 2, "b": 1, "a.b": {"c": 3, "c": 1}}';
    const markdown = (files: string[]) => naming('[' + ['b', '', 'b.a', 'a.b'].map((prefix, i) => files[i] + (prefix && ' prefix=' + prefix)).join(', ') + ']');
    const names = ['m0.json', 'm1.json', 'm2.json', 'm3.json'];
    const one = world({ 'm.json': text }).read('a.md', markdown(names.map(() => 'm.json')));
    const apart = world(Object.fromEntries(names.map(name => [name, text]))).read('a.md', markdown(names));
    expect([...one.values]).toEqual([...apart.values]);
    expect([...one.conflicts.keys()]).toEqual([...apart.conflicts.keys()]);
    expect(one.conflicts.size).toBeGreaterThan(0);
  });

  test('keep a file\'s last two prefixes\' trees, not one for each prefix typed', () => {
    const bytes = new TextEncoder().encode('{"age": 1}'), { decode } = TextDecoder.prototype;
    const resolver = { resolveRelative: (from: string, to: string) => resolve(from, '..', to), readFile: () => bytes };
    let parses = 0;
    TextDecoder.prototype.decode = function (...args) { if (args[0] === bytes) parses++; return decode.apply(this, args); };
    try {
      const after = ['a', 'ab', 'a', 'abc', 'a', 'ab'].map(prefix => {
        expect(readValues(naming('m.json prefix=' + prefix), '/p/a.md', resolver, true, []).values.has(prefix + '.age')).toBe(true);
        return parses;
      });
      expect(after).toEqual([1, 2, 2, 3, 3, 4]);
    } finally {
      TextDecoder.prototype.decode = decode;
    }
  });

  test('look for a missing key among one list of a paper\'s keys', () => {
    const { read } = world({ 'a.md': naming('m.json'), 'm.json': JSON.stringify(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['key' + i, i]))) });
    let listed = 0;
    for (let i = 0; i < 5; i++) {
      const set = read('s' + i + '.md', naming('a.md')), keys = set.values.keys;
      set.values.keys = function () { listed++; return keys.call(this); };
      expect(resolveValue(set, 'kei12', {}).warnings[0]).toContain('Did you mean');
      set.values.keys = keys;
    }
    expect(listed).toBe(1);
  });
});

describe('what a lazy read registers', () => {
  test('a from= script, on a read the last one gives again, past one with no frontmatter', async () => {
    const { readsDependency } = await import('./values');
    const resolver = {
      resolveRelative: (_: string, relative: string) => '/p/' + relative,
      readFile: (file: string) => (file === '/p/m.csv' ? new TextEncoder().encode('term,estimate\nage,1\n') : null),
      modifiedTime: (file: string) => (file === '/p/m.csv' ? 2000 : file === '/p/a.R' ? 1000 : undefined),
    };
    const markdown = '---\nvalues: m.csv from=a.R\n---\n';
    readValues(markdown, '/p/deps.md', resolver);
    expect(readsDependency('/p/a.R')).toBe(true);
    // The document's text without values, then with them again
    readValues('Nothing.\n', '/p/deps.md', resolver);
    expect(readsDependency('/p/a.R')).toBe(false);
    readValues(markdown, '/p/deps.md', resolver);
    expect(readsDependency('/p/a.R')).toBe(true);
  });

  test('no columns of a table no row of which has a key, as the eager reader gives none', () => {
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file === '/p/m.csv' ? new TextEncoder().encode('id,estimate\n,2\n') : null) };
    for (const eager of [true, false]) {
      readTablesEagerly(eager);
      expect(readValues('---\nvalues: m.csv est=estimate\n---\n', '/p/cols' + eager + '.md', resolver).warnings).toContain('m.csv has no field for est=estimate.');
    }
  });
});

describe('values given twice alike, many times', () => {
  test('are warned of each 20 times, then counted, lazily and not, within a file and across two', () => {
    // A panel's rows of one id, its time-invariant column the same in each
    const text = 'id,sex,score\n' + Array.from({ length: 40 }, (_, r) => 'p1,f,' + r).join('\n') + '\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect(read.warnings.filter(warning => warning.endsWith('the first is used.')).length).toBe(20);
    expect(read.warnings.at(-1)).toBe('19 more values are given twice; the first of each is used.');
    const table = 'id,a\n' + Array.from({ length: 30 }, (_, r) => 'r' + r + ',1').join('\n') + '\n';
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file === '/p/x.csv' || file === '/p/y.csv' ? new TextEncoder().encode(table) : null) };
    const set = readValues('---\nvalues: [x.csv, y.csv]\n---\n', '/p/twice.md', resolver);
    expect(set.warnings.filter(warning => warning.includes('is already given by')).length).toBe(20);
    // A one-column table's row gives its value by its key too: 60 in all
    expect(set.warnings).toContain('40 more values in y.csv are already given by an earlier file, which is used. Give one file a prefix= to keep both.');
  });
});

// The lazy reader of JSON (see lazyJson) against jsonTree and flattenTree,
// which it must agree with in every key, value, parent, name, line, row,
// list, warning and conflict, in their order, and in which fields are one
// object, on texts it reads and those it leaves to them.

/** JSON text of random shapes: arrays of records keyed by terms or not,
 *  objects of objects, one-record arrays, lists of two, boxed numbers, and
 *  names and terms that could give one key twice */
function jsonText(next: () => number): string {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  // Mostly names apart, as a file R writes has; else names that meet
  const wild = next() < 0.35;
  const NAMES = wild
    ? ['a', 'a.b', 'b', 'b.c', 'std', 'std.error', 'error', '0', '0.a', '1', 'term', 'conf', 'conf.low', 'x y', 'x_y', '', '.lead', 'lead.', 'a..b', '\\u0061', 'é', '\\u00e9', 'term.x', 'estimate']
    // and, as R's make.unique names a column given twice, estimate.1
    : ['estimate', 'std.error', 'statistic', 'p.value', 'conf.low', 'conf.high', 'n', 'mean', 'sd', '(Intercept)', 'age 18-24', 'é', 'x\\"q', 'tab\t', 'tab\\t', '\\u00e9t\\u00e9', 'estimate.1', 'std.error.1'];
  const NUMBERS = ['0', '-0', '1', '1.50', '-2.25', '0.000123', '1e-5', '-2.5E+10', '3e2', '12345678901234567890', '0.1234567890123456789', '-1.23456789012345e-05'];
  const STRINGS = ['a', '', ' ', 'x y', 'é', '日本', '\\u00e9', '\\ud83d\\ude00', '😀', 'line\\n', 'q\\"', '\\/', '\\\\', 'raw\u0001\t', 'NA', '1.5', 'true'];
  const pretty = next() < 0.5;
  const nl = (depth: number) => pretty ? '\n' + '  '.repeat(depth) : '';
  const leaf = (): string => {
    const r = next();
    if (r < 0.55) return pick(NUMBERS);
    if (r < 0.8) return '"' + pick(STRINGS) + '"';
    if (r < 0.9) return pick(['true', 'false']);
    return 'null';
  };
  const object = (members: [string, string][], depth: number) => members.length
    ? '{' + members.map(([name, value]) => nl(depth + 1) + '"' + name + '":' + (pretty ? ' ' : '') + value).join(',') + nl(depth) + '}'
    : '{}';
  const array = (items: string[], depth: number) => '[' + items.map(item => nl(depth + 1) + item).join(',') + (items.length ? nl(depth) : '') + ']';
  // Names of an object's members, apart unless wild
  const names = (n: number): string[] => {
    const out: string[] = [];
    while (out.length < n) {
      // A large object's apart, so its names' starts are what meet
      const name = pick(NAMES) + (wild && n <= 16 || next() < 0.7 ? '' : String(out.length));
      if (wild && n <= 16 ? next() < 0.15 || !out.includes(name) : !out.includes(name)) out.push(name);
    }
    return out;
  };
  const TERMS = wild ? ['x', 'x.y', 'y', '0', '0.5', '1.a', ' ', '', 'a', 'estimate', 'é', 'x y', 'x_y'] : [];
  // A data frame's records, as jsonlite writes broom::tidy(), some with a
  // field missing, as it writes NA
  const records = (depth: number, one = false): string => {
    const n = one ? 1 : 2 + Math.floor(next() * 5);
    const fields = names(1 + Math.floor(next() * 4));
    const termField = pick(['term', 'term', 'variable', 'parm', '_row', 'rowname', 'id']);
    const items: string[] = [];
    for (let r = 0; r < n; r++) {
      const members: [string, string][] = [];
      const term = wild && next() < 0.5 ? pick(TERMS) : 'x' + r + (next() < 0.1 ? '.v' : '');
      const termValue = next() < 0.05 ? pick(['1', 'true', 'null']) : '"' + term + '"';
      if (next() < 0.95) members.push([termField, termValue]);
      for (const field of fields) if (next() < 0.9) members.push([field, value(depth + 2, true)]);
      if (next() < 0.3) members.reverse();
      items.push(object(members, depth + 1));
    }
    return array(items, depth);
  };
  // A value: mostly a leaf where `flat`, as a record's field
  function value(depth: number, flat = false): string {
    const r = next();
    if (depth > 4 || flat && r < 0.8) return r < 0.1 ? '[' + leaf() + ']' : r < 0.15 ? array([leaf(), leaf()], depth) : leaf();
    if (r < 0.15) return leaf();
    if (r < 0.25) return '[' + leaf() + ']';
    if (r < 0.32) return array([leaf(), leaf()], depth);
    if (r < 0.37) return array(Array.from({ length: Math.floor(next() * 4) }, () => value(depth + 1, true)), depth);
    if (r < 0.55) return records(depth);
    if (r < 0.65) return records(depth, true);
    if (r < 0.7) return '[' + value(depth + 1) + ']';
    // Past 16 members, which an object's names are looked up by
    const members = names(next() < 0.05 ? 17 + Math.floor(next() * 8) : Math.floor(next() * 5));
    return object(members.map(name => [name, value(depth + 1)]), depth);
  }
  const r = next();
  let text = r < 0.35 ? records(0, next() < 0.15)
    // An object of objects, keyed by term, as a named list of a model's rows
    : r < 0.6 ? object(Array.from({ length: next() < 0.15 ? 17 + Math.floor(next() * 20) : 1 + Math.floor(next() * 6) }, (_, i) => [wild ? pick(NAMES) : 'x' + i, value(1)]), 0)
    : r < 0.7 ? object(names(next() < 0.2 ? 17 + Math.floor(next() * 8) : 1 + Math.floor(next() * 6)).map(name => [name, leaf()]), 0)
    : r < 0.75 ? leaf()
    : value(0);
  if (next() < 0.1) text = '\uFEFF' + text;
  if (next() < 0.1) text = text.replace(/\n/g, '\r\n');
  if (next() < 0.1) text += '\n';
  // Texts that aren't valid JSON, or that read past what jsonTree reads
  const broken = next();
  if (broken < 0.03) text = text.slice(0, Math.floor(next() * text.length));
  else if (broken < 0.05) text = text.replace(/"a"/, '"a\nb"');
  else if (broken < 0.06) text = text.replace(/\}$/, ',}');
  else if (broken < 0.07) text = text.replace(/\b1\.50\b/, '1' + '2'.repeat(400));
  else if (broken < 0.08) text = '['.repeat(257) + text + ']'.repeat(257);
  else if (broken < 0.09) text = text.replace(/"a"/, '"a\\x"');
  return text;
}

/** A JSON file's values as the snapshot of a table's, and their parents,
 *  names, lists, rows' fields, and which of them are one object */
function jsonSnapshot(flat: FlatValues | { error: string }, probes: string[]) {
  if ('error' in flat) return flat;
  const field = (f: { value: { kind: string; text?: string }; line: number; parent?: string; name?: string; list?: { value: { kind: string; text?: string } }[] } | undefined) =>
    f && [shown(f.value), f.line, f.parent ?? '', f.name ?? '', (f.list ?? []).map(item => shown(item.value))];
  return {
    ...snapshot(flat),
    listOrder: [...flat.lists.keys()],
    listFields: [...flat.lists.entries()].map(([key, list]) => [key, field(list)]),
    // But the parent of one given twice in its row, a copy which nothing
    // reads the parent of
    rowFields: [...flat.rows.entries()].map(([key, row]) => [key, [...row.fields].map(([name, f]) => [name, field((f as { duplicate?: true }).duplicate ? { value: f.value, line: f.line, list: f.list } : f),
      // One object with the value of its key, as flattenTree's leaf is
      flat.values.get(key + '.' + name) === f, flat.values.get(key + '.' + name)?.value === f.value])]),
    same: [...flat.values.keys()].every(key => flat.values.get(key) === flat.values.get(key)),
    // Keys it has and doesn't, each asked of each map
    probes: probes.map(key => [key, field(flat.values.get(key)), flat.values.has(key), flat.rows.get(key)?.line ?? -1, flat.rows.has(key), field(flat.lists.get(key)), flat.lists.has(key)]),
  };
}

/** Keys near those a file has: their starts, ends and neighbours */
function probesOf(flat: FlatValues | { error: string }, next: () => number): string[] {
  if ('error' in flat) return [];
  const keys = [...flat.values.keys(), ...flat.rows.keys(), ...flat.lists.keys()];
  const probes = new Set(['', '.', '0', '1', 'x0', 'x', 'a', 'term', '0.term', 'x0.term', 'x.y']);
  for (let i = 0; i < 30 && keys.length; i++) {
    const key = keys[Math.floor(next() * keys.length)];
    const dot = key.lastIndexOf('.');
    for (const probe of [key, key + '.', '.' + key, key + '.x', key + '.0', key.slice(0, -1), key + 'z', dot > 0 ? key.slice(0, dot) : key, dot > 0 ? key.slice(dot + 1) : key, key.replace(/\d/, '9')]) probes.add(probe);
  }
  return [...probes];
}

describe('the lazy reader of JSON', () => {
  test('agrees with the eager one on 3000 random texts, read lazily and not', () => {
    const next = random(20261222);
    let lazy = 0;
    let lazyRecords = 0;
    let meetingNames = 0, meetingTerms = 0;
    for (let i = 0; i < 3000; i++) {
      const text = jsonText(next);
      readTablesEagerly(true);
      const eager = flattenJson(text);
      readTablesEagerly(false);
      const read = flattenJson(text);
      if ('lazy' in read && read.lazy) {
        lazy++;
        if ([...read.values.keys()].some(key => /^x\d/.test(key))) lazyRecords++;
        // A row two of whose fields' names meet, as `x` and `x.1`, or a
        // key a term with a dot gives beside a place's or another term's
        // record, as `0.5` or `x.y`
        if ([...read.rows.values()].some(row => [...row.fields.keys()].some(a => [...row.fields.keys()].some(b => b.startsWith(a + '.'))))) meetingNames++;
        if (/"(?:0\.5|1\.a|x\.y)"/.test(text) && [...read.values.keys()].some(key => /(?:^|\.)(?:0\.5|1\.a|x\.y)\./.test(key))) meetingTerms++;
      }
      const probes = probesOf(eager, next);
      expect({ text, ...jsonSnapshot(read, probes), same: sameObjects(read) }).toEqual({ text, ...jsonSnapshot(eager, probes), same: sameObjects(eager) });
    }
    // Enough of them read lazily, records keyed by term among them, and
    // names and terms that meet, to test the lazy reader at all
    expect(lazy).toBeGreaterThan(1300);
    expect(lazyRecords).toBeGreaterThan(300);
    expect(meetingNames).toBeGreaterThan(70);
    expect(meetingTerms).toBeGreaterThan(45);
  }, 120_000);

  test('gives the eager one\'s error of text that isn\'t JSON, or its values, on 6000 random changes to JSON', () => {
    const next = random(20271277);
    const errors = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      let text = jsonText(next).slice(0, 1500);
      for (let n = 1 + Math.floor(next() * 2); n > 0; n--) {
        const at = Math.floor(next() * (text.length + 1));
        text = text.slice(0, at) + ['', '{', '}', '[', ']', '"', ',', ':', '\\', '\n', '-', '01', '1.', '1e', 'tru', 'x', '\ud83d', '9'.repeat(399) + '.5', '1.' + '2'.repeat(397) + 'e5'][Math.floor(next() * 19)] + text.slice(at + Math.floor(next() * 3));
      }
      readTablesEagerly(true);
      const eager = flattenJson(text);
      readTablesEagerly(false);
      const lazy = flattenJson(text);
      if (!('error' in eager)) expect({ text, ...snapshot(lazy as FlatValues) }).toEqual({ text, ...snapshot(eager) });
      else {
        expect({ text, read: lazy }).toEqual({ text, read: eager });
        const kind = eager.error.replace(/ at line \d+$/, '').replace(/ ".*"$/s, '');
        errors.set(kind, (errors.get(kind) ?? 0) + 1);
      }
    }
    for (const kind of ['Expected a string', 'Unclosed string', 'Bad escape', 'Expected :', 'Expected , or }', 'Expected , or ]', 'Unexpected', 'Unexpected end of file', 'Unexpected text after the value']) expect([kind, (errors.get(kind) ?? 0) > 20]).toEqual([kind, true]);
  }, 120_000);

  test('reads a data frame, an object of objects and a flat object lazily', () => {
    for (const text of [
      '[{"term":"age","estimate":1.5,"conf.low":1},{"term":"(Intercept)","estimate":[2]},{"term":"sex","std.error":0.1}]',
      '{"m1":{"age":[1.2],"n":[3]},"m2":[{"term":"a","estimate":1.5},{"term":"b"}]}',
      '{"a":1,"b.c":"x","d":null,"e":true}',
    ]) {
      const read = flattenJson(text);
      expect('lazy' in read && read.lazy).toBeTruthy();
    }
  });

  test('reads names that give one key lazily, in an object of more than 16 members too', () => {
    const many = (extra: string) => '{' + Array.from({ length: 20 }, (_, i) => '"x' + i + '":{"estimate":' + i + '}').join(',') + extra + '}';
    for (const text of [many(',"conf.low":1,"conf":{"low":2}'), many(',"x3.estimate":4'), many(',"x3":5'), '[{"term":"a","estimate":1},{"term":"a.estimate","b":2}]', '[{"term":"1.x","x":1},{"term":"b","x":2}]']) {
      readTablesEagerly(true);
      const eager = flattenJson(text);
      readTablesEagerly(false);
      const read = flattenJson(text);
      expect('lazy' in read).toBe(true);
      const probes = probesOf(eager, random(1));
      expect(jsonSnapshot(read, probes)).toEqual(jsonSnapshot(eager, probes));
    }
    // And those whose names only look alike, or meet where no key does: a
    // leaf's name another's start, as R's make.unique names a column given
    // twice, or a term a place's start, as Stata's factor terms
    for (const text of [many(',"x3_estimate":4,"x30":{"x":1}'), many(',"y":4,"y.1":{"x":1}'), '[{"term":"0.estimate","x":1},{"term":"b","x":2}]',
      '[{"term":"a","x":1,"x.1":2},{"term":"b","x":3,"x.1":4}]', '[{"term":"1.foreign","x":1},{"term":"2.foreign","x":2}]', '[{"term":"age","x":1},{"term":"age.sq","x":2}]']) {
      readTablesEagerly(true);
      const eager = flattenJson(text);
      readTablesEagerly(false);
      const read = flattenJson(text);
      expect({ text, lazy: 'lazy' in read }).toEqual({ text, lazy: true });
      const probes = probesOf(eager, random(1));
      expect(jsonSnapshot(read, probes)).toEqual(jsonSnapshot(eager, probes));
    }
  });

  test('gives a record\'s value by its term its own parent, and the value by its place to both rows', () => {
    const read = flattenJson('[{"term":"age","estimate":1.5},{"term":"sex","estimate":2}]') as FlatValues;
    expect(read.lazy).toBeDefined();
    const byPlace = read.values.get('0.estimate')!;
    const byTerm = read.values.get('age.estimate')!;
    expect(byPlace.parent).toBe('0');
    expect(byTerm.parent).toBe('age');
    expect(byTerm).not.toBe(byPlace);
    expect(byTerm.value).toBe(byPlace.value);
    expect(read.rows.get('0')!.fields.get('estimate')).toBe(byPlace);
    expect(read.rows.get('age')!.fields.get('estimate')).toBe(byPlace);
  });
});

/** JSON text most of whose names, terms and places give a key twice or
 *  more, a member's of one object given twice too: `depth`, how deep */
function twiceText(next: () => number, depth = 0): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const leaf = () => pick(['1', '1', '2', '"a"', 'null', '1.0']);
  const names = ['a', 'a', 'b', 'a.b', 'b.a', '<6', '>6', '_6', '0', '1', '1.a', 'a.1'];
  const r = next();
  if (depth > 4 || depth && r < 0.35) return leaf();
  if (depth && r < 0.45) return '[' + (next() < 0.5 ? leaf() : twiceText(next, depth + 1)) + ']';
  if (depth && r < 0.55) return '[' + leaf() + ',' + leaf() + ']';
  if (depth && r < 0.6) return '[' + Array.from({ length: Math.floor(next() * 4) }, () => twiceText(next, depth + 1)).join(',') + ']';
  const object = (first: string[] = []) => {
    const members = Array.from({ length: next() < 0.04 ? 17 + Math.floor(next() * 5) : Math.floor(next() * 4) }, () => '"' + pick(names) + '":' + twiceText(next, depth + 1));
    return '{' + (next() < 0.8 ? [...first, ...members] : [...members, ...first]).join(',') + '}';
  };
  if (r < 0.8) {
    // Records by their terms, each its own, but one that's another's start,
    // a place or a field's name
    const terms = shuffle(['a', 'b', 'a.b', '0.a', '1.a', 'b.a', '<6', 'x', 'a.1'], next);
    return '[' + terms.slice(0, pick([1, 1, 2, 2, 3])).map(term => object(['"term":"' + term + '"'])).join(',') + ']';
  }
  return object();
}

/** An object as JSON of `names`, each given `value` */
const jsonOf = (names: string[], value: (i: number) => string) => '{' + names.map((name, i) => JSON.stringify(name) + ':' + value(i)).join(',') + '}';

describe('the lazy reader of JSON that gives a key twice', () => {
  test.each([1, 2, 3])('agrees with the eager one in every value, row, list, warning and conflict, on 2000 random texts (seed %d)', seed => {
    const next = random(20271221 + seed);
    const counts = { lazy: 0, repeats: 0, differs: 0, rows: 0, named: 0, lists: 0, many: 0, wide: 0, twiceInOne: 0 };
    for (let i = 0; i < 2000; i++) {
      const text = twiceText(next);
      const read = () => (i % 4 ? flattenJson(text) : flattenYaml(text)) as FlatValues;
      readTablesEagerly(true);
      const eager = read();
      readTablesEagerly(false);
      const lazy = read();
      const probes = probesOf(eager, next);
      const theirs = jsonSnapshot(eager, probes);
      expect({ text, ...jsonSnapshot(lazy, probes), same: sameObjects(lazy) }).toEqual({ text, ...theirs, same: sameObjects(eager) });
      // Each field of a column its rows give, for a values line's defaults
      if (!lazy.lazy) continue;
      expect({ text, columns: [...lazy.lazy.columns].sort() }).toEqual({ text, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
      counts.lazy++;
      if (lazy.warnings.some(warning => warning.includes('the first is used'))) counts.repeats++;
      const conflicts = [...(lazy.conflicts ?? [])];
      if (conflicts.some(([, message]) => message.startsWith('Value '))) counts.differs++;
      if (conflicts.some(([, message]) => message.startsWith('Row '))) counts.rows++;
      // A record whose term gives keys, some of which the file's own beat
      if (/"term":"a"/.test(text) && !lazy.rows.has('a')) counts.named++;
      if (lazy.lists.size && conflicts.length) counts.lists++;
      if (lazy.warnings.length > 5) counts.many++;
      if ([...lazy.rows.values()].some(row => row.fields.size > 6)) counts.wide++;
      if ([...lazy.rows.values()].some(row => [...row.fields.values()].some(field => field.duplicate))) counts.twiceInOne++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { lazy: 1990, repeats: 380, differs: 420, rows: 170, named: 330, lists: 360, many: 220, wide: 200, twiceInOne: 450 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  // Six times as long on CI, whose machines are about that much slower
  const within = (ms: number) => (process.env.CI ? 6 * ms : ms);
  test.each<[string, string, string]>([
    ['100,000 rows of ages <65 and >65', jsonOf(Array.from({ length: 100_000 }, (_, i) => 'r' + i), i => '{"<65":' + i + ',">65":2}'), 'r5._65'],
    ['20,000 records of ids G1 and G1.1 with fields 1 and 2', '[' + Array.from({ length: 20_000 }, (_, i) => '{"term":"G' + (i >> 1) + (i % 2 ? '.1' : '') + '","1":1,"2":2}').join(',') + ']', 'G5.1'],
    ['100,000 names that are all one key', jsonOf(Array.from({ length: 100_000 }, (_, i) => String.fromCharCode(0x4e00 + i % 20_000)), i => '{"n":' + i + '}'), '_.n'],
    ['20,000 objects of one name, each of names of its own given twice', '{' + Array.from({ length: 20_000 }, (_, i) => '"a":{"k' + i + '":1,"k' + i + '":2}').join(',') + '}', 'a.k5'],
    ['a term of 300,000 dots beside a record it starts with', '[{"term":"a","b":1},{"term":"a.b","c":1},{"term":"' + 'a.'.repeat(300_000) + 'b","v":1}]', 'a.b'],
    ['one name nested 200 deep, and with its start', '{"a":'.repeat(200) + '{"a.a":1,"a":{"a":2}}' + '}'.repeat(200), 'a' + '.a'.repeat(201)],
  ])('is read in time in its length: %s', (_, text, key) => {
    const start = performance.now();
    const read = flattenJson(text) as FlatValues;
    expect(read.values.has(key) || read.rows.has(key)).toBe(true);
    // Each under 0.3 s, where a look among all of a name for each takes minutes
    const took = performance.now() - start;
    expect(took < within(2500) ? 'in time' : took).toBe('in time');
  }, 120_000);
});

/** A document's values from JSON, CSV and both, with each file's options */
describe('a document\'s values from lazy JSON', () => {
  test('agree with the eager reader\'s, across JSON and CSV files that give the same keys and rows', () => {
    const next = random(7);
    let lazy = 0;
    for (let i = 0; i < 300; i++) {
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
      const files: Record<string, string> = {
        '/p/a.json': jsonText(next),
        '/p/b.json': next() < 0.5 ? jsonText(next) : JSON.stringify([{ term: 'x0', estimate: 1, 'conf.low': 0, 'conf.high': 2 }, { term: 'age', estimate: next() < 0.5 ? 2 : 3 }]),
        '/p/c.csv': table(next),
      };
      readTablesEagerly(false);
      if ('lazy' in flattenJson(files['/p/a.json'])) lazy++;
      const option = () => pick(['', '', ' prefix=m', ' prefix=a', ' est=estimate', ' est=estimate lo=conf.low hi=conf.high', ' est=nothing', ' lo=conf.low']);
      const listed = ['a.json' + option(), 'b.json' + option(), 'c.csv' + option()];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = ['x0', 'x0.estimate', 'x1.estimate', '0.estimate', 'age', 'age.estimate', 'k0', 'k0.c0', 'm.x0.estimate', 'a.x0', 'a', 'a.b', 'estimate', 'B2', 'x0.conf.low', '0', 'term'];
      readTablesEagerly(true);
      const eager = setSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const read = setSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ files, markdown, ...read }).toEqual({ files, markdown, ...eager });
    }
    expect(lazy).toBeGreaterThan(120);
  }, 120_000);
});

// The lazy reader of plain YAML (see lazyValues and plainYamlTape) against
// the tree the YAML reader gives and flattenTree, which reads a YAML file's
// leaves as not unique, held to the same keys, values, parents, names,
// lines, rows, lists, warnings and conflicts, in their order, and the same
// fields one object, on texts it reads and those it leaves to them.

/** A YAML node to write: a mapping, by its keys as written, a sequence,
 *  or a scalar as written, none where it's empty, as `n:` */
type YamlNode = { map: [string, YamlNode][] } | { seq: YamlNode[] } | { leaf: string };

/** YAML text of random shapes, as R's yaml package writes a data frame's
 *  records, an object of objects, one-record lists, lists of two, and keys
 *  and terms that could give one key twice, in each style plainYamlTape
 *  reads and now and then one it doesn't */
function yamlText(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  // Mostly keys apart, as a file R writes has; else keys that meet
  const wild = next() < 0.35;
  const NAMES = wild
    ? ['a', 'a.b', 'b', 'b.c', 'std', 'std.error', 'error', '0', '0.a', '1', 'term', 'conf', 'conf.low', 'x y', 'x_y', '\'x y\'', '"a.b"', '\'a\'', '.lead', 'lead.', 'é', 'term.x', 'estimate']
    : ['estimate', 'std.error', 'statistic', 'p.value', 'conf.low', 'conf.high', 'n', 'mean', 'sd', '(Intercept)', 'age 18-24', 'é', '\'q x\'', '"dq"', '\'it\'\'s\''];
  const NUMBERS = ['0', '-0', '1', '1.50', '-2.25', '0.000123', '1e-5', '-2.5E+10', '3e2', '12345678901234567890', '.5', '1.', '+1', '0x1F', '007', '1_000', '.inf', 'NaN', '"1.5"', '\'2\''];
  const MISSING = ['~', 'null', 'Null', 'NULL', '', 'nULL'];
  const STRINGS = ['a', 'x y', 'yes', 'no', 'true', 'é', '日本', '😀 ok', 'NA', '(Intercept)', 'a-b', 'C#', 'a#b', '\'quoted\'', '"dq"', '\'it\'\'s\'', '\'a # b\'', '"x: y"', '\'\'', '""', '50%'];
  const leaf = (): YamlNode => {
    const r = next();
    return { leaf: r < 0.5 ? pick(NUMBERS) : r < 0.65 ? pick(MISSING) : pick(STRINGS) };
  };
  const names = (n: number): string[] => {
    const out: string[] = [];
    while (out.length < n) {
      // A large object's apart, so its names' starts are what meet; a
      // quoted name's number inside its quotes
      const base = pick(NAMES);
      const suffix = wild && n <= 16 || next() < 0.7 ? '' : String(out.length);
      const name = /^['"]/.test(base) ? base.slice(0, -1) + suffix + base.slice(-1) : base + suffix;
      // A name given twice now and then where wild
      if (wild && n <= 16 ? next() < 0.15 || !out.includes(name) : !out.includes(name)) out.push(name);
    }
    return out;
  };
  const TERMS = wild ? ['x', 'x.y', 'y', '0', '0.5', '1.a', '\' \'', '', '~', '1', '\'1\'', 'true', 'a', 'estimate', 'é', 'x y', 'x_y'] : [];
  // A data frame's records, as yaml::write_yaml writes broom::tidy(), some
  // with a field missing, as it writes NA
  const records = (depth: number, one = false): YamlNode => {
    const n = one ? 1 : 2 + Math.floor(next() * 5);
    const fields = names(1 + Math.floor(next() * 4));
    const termField = pick(['term', 'term', 'variable', 'parm', '_row', 'rowname', 'id']);
    const items: YamlNode[] = [];
    for (let r = 0; r < n; r++) {
      const entries: [string, YamlNode][] = [];
      const term = wild && next() < 0.5 ? pick(TERMS) : 'x' + r + (next() < 0.1 ? '.v' : '');
      if (next() < 0.95) entries.push([termField, { leaf: next() < 0.05 ? pick(['1', '~', '\'x0\'']) : term }]);
      for (const field of fields) if (next() < 0.9) entries.push([field, value(depth + 2, true)]);
      if (next() < 0.3) entries.reverse();
      items.push(entries.length ? { map: entries } : leaf());
    }
    return { seq: items };
  };
  // A value: mostly a leaf where `flat`, as a record's field
  function value(depth: number, flat = false): YamlNode {
    const r = next();
    if (depth > 4 || flat && r < 0.8) return r < 0.1 ? { seq: [leaf()] } : r < 0.15 ? { seq: [leaf(), leaf()] } : leaf();
    if (r < 0.15) return leaf();
    if (r < 0.25) return { seq: [leaf()] };
    if (r < 0.32) return { seq: [leaf(), leaf()] };
    if (r < 0.37) return { seq: Array.from({ length: 1 + Math.floor(next() * 4) }, () => value(depth + 1, true)) };
    if (r < 0.55) return records(depth);
    if (r < 0.65) return records(depth, true);
    if (r < 0.7) return { seq: [value(depth + 1)] };
    // Past 16 members, which an object's names are looked up by
    const members = names(next() < 0.05 ? 17 + Math.floor(next() * 8) : 1 + Math.floor(next() * 5));
    return { map: members.map(name => [name, value(depth + 1)]) };
  }
  // Two spaces or four a level, the sequence under a key at its column, as
  // R writes it, or past it, a comment now and then
  const step = next() < 0.8 ? 2 : 4;
  const atColumn = next() < 0.6;
  const comment = () => (next() < 0.05 ? ' # note' : '');
  const write = (node: YamlNode, indent: number): string[] => {
    const pad = ' '.repeat(indent);
    if ('leaf' in node) return [pad + node.leaf + comment()];
    if ('map' in node) {
      const lines: string[] = [];
      for (const [name, item] of node.map) {
        if ('leaf' in item) lines.push(pad + name + ':' + (item.leaf ? ' ' + item.leaf : '') + comment());
        else if ('map' in item) lines.push(pad + name + ':' + comment(), ...write(item, indent + step));
        else lines.push(pad + name + ':', ...write(item, atColumn ? indent : indent + step));
      }
      return lines;
    }
    const lines: string[] = [];
    for (const item of node.seq) {
      if ('leaf' in item) {
        lines.push(pad + '-' + (item.leaf ? ' ' + item.leaf : '') + comment());
        continue;
      }
      // Compact, `- key: value`, or under its dash
      const inner = write(item, indent + 2);
      if (next() < 0.85) lines.push(pad + '- ' + inner[0].slice(indent + 2), ...inner.slice(1));
      else lines.push(pad + '-', ...write(item, indent + step));
    }
    return lines;
  };
  const r = next();
  const top: YamlNode = r < 0.35 ? records(0, next() < 0.15)
    // An object of objects, keyed by term, as a named list of a model's rows
    : r < 0.6 ? { map: Array.from({ length: next() < 0.15 ? 17 + Math.floor(next() * 20) : 1 + Math.floor(next() * 6) }, (_, i): [string, YamlNode] => [wild ? pick(NAMES) : 'x' + i, value(1)]) }
    : r < 0.7 ? { map: names(next() < 0.2 ? 17 + Math.floor(next() * 8) : 1 + Math.floor(next() * 6)).map((name): [string, YamlNode] => [name, leaf()]) }
    : value(0);
  let lines = write(top, 0);
  if (next() < 0.1) lines.unshift('---');
  if (next() < 0.1) lines.unshift('# values');
  if (next() < 0.05) lines.splice(Math.floor(next() * lines.length), 0, '');
  let text = lines.join(next() < 0.1 ? '\r\n' : '\n') + (next() < 0.8 ? '\n' : '');
  // A flow list, a block scalar or an escape, which plainYamlTape reads,
  // in a value of its own; or texts it leaves to the package: an anchor
  // and alias, or that aren't valid YAML
  const rough = next();
  if (rough < 0.05) text = text.replace(/: (\S+)$/m, ': [$1, 2]');
  else if (rough < 0.07) text = text.replace(/: (\S+)$/m, ': &k $1').replace(/: (\S+)\n(?![\s\S]*&k)/, ': *k\n');
  else if (rough < 0.12) text = text.replace(/^( *)(- )?([^\s:-][^:\n]*): (\S+)$/m, (_, indent: string, dash: string | undefined, key: string, value: string) => indent + (dash ?? '') + key + ': ' + (next() < 0.5 ? '|' : '>-') + '\n' + indent + (dash ? '    ' : '  ') + value + '\n\n' + indent + (dash ? '    ' : '  ') + 'more');
  else if (rough < 0.16) text = text.replace(/"dq"/, '"d\\tq\\u00e9"');
  else if (rough < 0.17) text = text.replace(/\n {2}(\S)/, '\n   $1');
  else if (rough < 0.18) text = text.replace(/\n/, '\n\t');
  return text;
}

/** Which of a file's fields, and of their values, are one object: each
 *  field's and value's place among those met first, in its maps' order */
function sameObjects(flat: FlatValues | { error: string }) {
  if ('error' in flat) return flat;
  const fields = new Map<object, number>();
  const values = new Map<object, number>();
  const label = (map: Map<object, number>, object: object) => {
    if (!map.has(object)) map.set(object, map.size);
    return map.get(object)!;
  };
  const field = (f: { value: object; list?: { value: object }[] }): unknown => [label(fields, f), label(values, f.value), (f.list ?? []).map(field)];
  return {
    values: [...flat.values.values()].map(field),
    rows: [...flat.rows.values()].map(row => [...row.fields.values()].map(field)),
    lists: [...flat.lists.values()].map(field),
  };
}

describe('the lazy reader of YAML', () => {
  test('agrees with the eager one on 3000 random texts, read lazily and not', () => {
    const next = random(20261223);
    let lazy = 0;
    let lazyRecords = 0;
    let flows = 0, blocks = 0, escapes = 0;
    for (let i = 0; i < 3000; i++) {
      const text = yamlText(next);
      readTablesEagerly(true);
      const eager = flattenYaml(text);
      readTablesEagerly(false);
      const read = flattenYaml(text);
      if ('lazy' in read && read.lazy) {
        lazy++;
        if ([...read.values.keys()].some(key => /^x\d/.test(key))) lazyRecords++;
        if (/: \[/.test(text)) flows++;
        if (/: (?:\||>-)\n/.test(text)) blocks++;
        if (text.includes('\\u00e9')) escapes++;
      }
      const probes = probesOf(eager, next);
      expect({ text, ...jsonSnapshot(read, probes), same: sameObjects(read) }).toEqual({ text, ...jsonSnapshot(eager, probes), same: sameObjects(eager) });
    }
    // Enough of them read lazily, records keyed by term among them, and
    // flow lists, block scalars and escapes, to test the lazy reader at all
    expect(lazy).toBeGreaterThan(1800);
    expect(lazyRecords).toBeGreaterThan(800);
    expect(flows).toBeGreaterThan(90);
    expect(blocks).toBeGreaterThan(80);
    expect(escapes).toBeGreaterThan(40);
  }, 120_000);

  test('reads a data frame, an object of objects and a flat mapping lazily, and keys that meet', () => {
    for (const text of [
      '- term: age\n  estimate: 1.5\n  conf.low: 1\n- term: (Intercept)\n  estimate:\n  - 2\n- term: sex\n  std.error: 0.1\n',
      'm1:\n  age:\n  - 1.2\n  n: 3\nm2:\n- term: a\n  estimate: 1.5\n- term: b\n',
      'a: 1\nb.c: x\nd: ~\ne: true\n',
    ]) {
      const read = flattenYaml(text);
      expect('lazy' in read && read.lazy).toBeTruthy();
    }
    for (const text of ['conf.low: 1\nconf:\n  low: 2\n', 'a: 1\na: 2\n', '- term: a\n  estimate: 1\n- term: a.estimate\n  b: 2\n']) {
      readTablesEagerly(true);
      const eager = flattenYaml(text);
      readTablesEagerly(false);
      const read = flattenYaml(text);
      expect('lazy' in read).toBe(true);
      expect(jsonSnapshot(read, [])).toEqual(jsonSnapshot(eager, []));
    }
  });

  test('gives a record\'s value by its term its own parent, and the value by its place to both rows', () => {
    const read = flattenYaml('- term: age\n  estimate: 1.5\n- term: sex\n  estimate: 2\n') as FlatValues;
    expect(read.lazy).toBeDefined();
    const byPlace = read.values.get('0.estimate')!;
    const byTerm = read.values.get('age.estimate')!;
    expect([byPlace.parent, byTerm.parent, byPlace.line, byTerm.line]).toEqual(['0', 'age', 1, 1]);
    expect(byTerm).not.toBe(byPlace);
    expect(byTerm.value).toBe(byPlace.value);
    expect(read.rows.get('0')!.fields.get('estimate')).toBe(byPlace);
    expect(read.rows.get('age')!.fields.get('estimate')).toBe(byPlace);
  });

  test('of aliases and merge keys agrees with the eager one, its rows\' fields\' names too, on 3000 random texts', () => {
    const next = random(20271350);
    let merged = 0, conflicts = 0;
    for (let i = 0; i < 3000; i++) {
      const object = () => twiceText(next, 5).startsWith('[') ? '{a: 1}' : jsonOf(['a', 'b', 'x', 'term'].filter(() => next() < 0.6), () => twiceText(next, 3));
      const merge = () => ['<<: *one', '<<: [*one, *two]', '<<: *two', '<<: {q: ' + twiceText(next, 3) + ', a: {own: 1, below: {under: 1}}}', 'k: *one'][Math.floor(next() * 5)];
      const text = 'd1: &one ' + object() + '\nd2: &two ' + object() + '\nm:\n  ' + merge() + '\n  a: ' + twiceText(next, 4) + '\nn: {b: *two, ' + merge() + '}\n' + (next() < 0.5 ? 'm.a: 2\n' : '');
      readTablesEagerly(true);
      const eager = flattenYaml(text) as FlatValues;
      readTablesEagerly(false);
      const lazy = flattenYaml(text) as FlatValues;
      const probes = probesOf(eager, next);
      expect({ text, ...jsonSnapshot(lazy, probes) }).toEqual({ text, ...jsonSnapshot(eager, probes) });
      expect({ text, columns: [...lazy.lazy!.columns].sort() }).toEqual({ text, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
      if (text.includes('<<')) merged++;
      if (lazy.conflicts) conflicts++;
    }
    expect(merged).toBeGreaterThan(2500);
    expect(conflicts).toBeGreaterThan(300);
  }, 120_000);

  test('reads a file of too many values as the eager reader does, with its error', () => {
    const sameShown = (a: { value: unknown; line: number }, b: { value: unknown; line: number }) => a.line === b.line && JSON.stringify(a.value) === JSON.stringify(b.value);
    const text = Array.from({ length: 1_000_001 }, (_, i) => '- ' + i).join('\n');
    // But one of as many as a table may have, as R's yaml::write_yaml of a
    // data frame by column writes them, its two lists not counted
    const frame = 'id:\n' + Array.from({ length: 500_000 }, (_, i) => '- p' + i).join('\n') + '\nscore:\n' + Array.from({ length: 500_000 }, (_, i) => '- ' + i % 100).join('\n') + '\n';
    readTablesEagerly(true);
    const frameEagerly = flattenYaml(frame);
    readTablesEagerly(false);
    const frameLazily = flattenYaml(frame);
    if ('error' in frameLazily || 'error' in frameEagerly) throw new Error('not read');
    expect([...frameLazily.values.keys()]).toEqual([...frameEagerly.values.keys()]);
    expect([...frameLazily.values].every(([key, field]) => sameShown(field, frameEagerly.values.get(key)!))).toBe(true);
    expect(frameLazily.values.get('score.499999')?.value).toEqual({ kind: 'number', text: '99' });
    readTablesEagerly(true);
    const eager = flattenYaml(text);
    readTablesEagerly(false);
    expect(flattenYaml(text)).toEqual(eager);
    expect(eager).toEqual({ error: 'More than 1000000 values, or lists and mappings, counting each use of an alias' });
  });
});

/** A document's values from YAML, JSON and CSV, with each file's options */
describe('a document\'s values from lazy YAML', () => {
  test('agree with the eager reader\'s, across YAML, JSON and CSV files that give the same keys and rows', () => {
    const next = random(8);
    let lazy = 0;
    for (let i = 0; i < 300; i++) {
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
      const files: Record<string, string> = {
        '/p/a.yaml': yamlText(next),
        '/p/b.yml': next() < 0.5 ? yamlText(next) : '- term: x0\n  estimate: 1\n  conf.low: 0\n  conf.high: 2\n- term: age\n  estimate: ' + (next() < 0.5 ? 2 : 3) + '\n',
        '/p/c.json': next() < 0.5 ? jsonText(next) : JSON.stringify({ x0: { estimate: 1 }, age: next() < 0.5 ? 2 : { estimate: 3 } }),
        '/p/d.csv': table(next),
      };
      readTablesEagerly(false);
      if ('lazy' in flattenYaml(files['/p/a.yaml'])) lazy++;
      const option = () => pick(['', '', ' prefix=m', ' prefix=a', ' est=estimate', ' est=estimate lo=conf.low hi=conf.high', ' est=nothing', ' lo=conf.low']);
      const listed = ['a.yaml' + option(), 'b.yml' + option(), 'c.json' + option(), 'd.csv' + option()];
      for (let k = listed.length - 1; k > 0; k--) {
        const j = Math.floor(next() * (k + 1));
        [listed[k], listed[j]] = [listed[j], listed[k]];
      }
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 4)).join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = ['x0', 'x0.estimate', 'x1.estimate', '0.estimate', 'age', 'age.estimate', 'k0', 'k0.c0', 'm.x0.estimate', 'a.x0', 'a', 'a.b', 'estimate', 'B2', 'x0.conf.low', '0', 'term', 'conf.low', 'std.error'];
      readTablesEagerly(true);
      const eager = setSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const read = setSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ files, markdown, ...read }).toEqual({ files, markdown, ...eager });
    }
    expect(lazy).toBeGreaterThan(170);
  }, 120_000);
});

describe('a column named for an interval', () => {
  test.each([
    // A panel's period, a column as any other, read lazily
    ['id,subject,interval,start,stop,estimate\nr0,1,1,0,1,0.5\nr1,1,2,1,2,0.25\n', true],
    // A heading spanning the bounds' two columns, the second named interval
    ['term,95% CI,interval\nage,1,2\nsex,3,4\n', true],
    // Or nameless
    ['term,estimate,conf,\nage,1,0.5,1.5\n', true],
    // Or past the header
    ['term,estimate,95% CI\nage,1,0.5,1.5\n', true],
    // Of a table read by column too, as a Stata matrix's statistics are
    ['parm,b,95% CI,\nb,1,0.5,1.5\nse,0.1,0.2,0.3\n', true],
    // With a key with a dot, which a format alias's may be
    ['term,95% CI\na,1,2\na._C,3\n', false],
  ])('%j is read lazily: %p, as the eager reader reads it', (text: string, lazy: boolean) => {
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(!!read.lazy).toBe(lazy);
    expect(snapshot(read)).toEqual(snapshot(eager));
  });
});

describe('values given twice differently, many times', () => {
  test('are warned of each 20 times, then counted, lazily and not, within a file and across two', () => {
    const text = 'id,score\n' + Array.from({ length: 30 }, (_, r) => 'r' + r + ',1\n' + 'r' + r + ',2').join('\n') + '\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect(read.warnings.at(-1)).toBe('40 more values are given twice, differently, so each shows its shortcode.');
    // Each still shows its shortcode
    expect(read.conflicts?.size).toBeGreaterThanOrEqual(60);
    const one = 'id,a\n' + Array.from({ length: 30 }, (_, r) => 'r' + r + ',1').join('\n') + '\n';
    const two = one.replaceAll(',1', ',2');
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file === '/p/x.csv' ? new TextEncoder().encode(one) : file === '/p/y.csv' ? new TextEncoder().encode(two) : null) };
    const set = readValues('---\nvalues: [x.csv, y.csv]\n---\n', '/p/differ.md', resolver);
    expect(set.warnings).toContain('10 more values in y.csv differ from an earlier file\'s, so each shows its shortcode. Give one file a prefix= to keep both.');
    expect(set.conflicts.size).toBeGreaterThanOrEqual(30);
  });

  test('a missing key\'s nearest is looked for among the set\'s first 50,000 keys', () => {
    const rows = 'id,v\napple,1\n' + Array.from({ length: 60_000 }, (_, r) => 'row' + r + ',1').join('\n') + '\nzebra,1\n';
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file === '/p/big.csv' ? new TextEncoder().encode(rows) : null) };
    const set = readValues('---\nvalues: big.csv\n---\n', '/p/near.md', resolver);
    expect(resolveValue(set, 'applx.v', {}).warnings[0]).toContain('Did you mean `apple.v`?');
    // Past the first 50,000, none is looked for
    expect(resolveValue(set, 'zebrx.v', {}).warnings[0]).not.toContain('Did you mean');
  });
});

describe('a values file\'s size', () => {
  test('may be 32 MB for a table, as R\'s write.csv of 1M cells is, and 16 MB for JSON', () => {
    const row = ',0.123456789012345'.repeat(9);
    const csv = 'id' + Array.from({ length: 9 }, (_, c) => ',c' + c).join('') + '\n' + Array.from({ length: 99_999 }, (_, r) => '"' + (r + 1) + '"' + row).join('\n') + '\n';
    const json = JSON.stringify({ pad: 'x'.repeat(17 * 1_048_576) });
    const files: Record<string, string> = { '/p/big.csv': csv, '/p/big.json': json };
    const resolver = {
      resolveRelative: (_: string, relative: string) => '/p/' + relative,
      readFile: (file: string, most?: number) => {
        if (!(file in files)) return null;
        if (most !== undefined && files[file].length > most) throw new Error('too large');
        return new TextEncoder().encode(files[file]);
      },
    };
    expect(csv.length).toBeGreaterThan(16 * 1_048_576);
    const set = readValues('---\nvalues: [big.csv, big.json]\n---\n', '/p/size.md', resolver);
    expect(set.warnings).toContain('Values file big.json is larger than 16 MB, so it wasn\'t read.');
    expect(set.warnings.some(warning => warning.includes('big.csv is larger'))).toBe(false);
    expect(set.values.get('99999.c8')).toEqual({ kind: 'number', text: '0.123456789012345' });
  });
});

describe('a table one of whose keys is a statistic\'s name', () => {
  test.each([
    // Unique ids, one of them B, as a trial's arm or a grade
    ['id,c0,c1\nA,1,2\nB,3,4\nC,5,6\n'],
    // A Stata matrix's statistics, b given twice, and a column a key names
    ['parm,b,se,y\nb,1,2,3\nse,0.1,0.2,0.3\nb,9,9,9\nx,7,8,9\n'],
    // A trial's arms, each given again
    ['arm,score,age\nA,1,30\nB,2,40\nA,3,50\nB,2,60\n'],
    // Mean and Median rows, a blank-keyed row among them
    ['stat,age,bmi\nMean,40,25\n,1,2\nMedian,39,24\n'],
  ])('%j is read lazily, by column too, as the eager reader reads it', (text: string) => {
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect([...read.rows.values()].some(row => row.column)).toBe(true);
  });
});

// Documents of files that give the same rows, as two tables of one study's
// participants, whose rows the lazy reader compares without keeping them
// (see rowConflict) and whose values it doesn't look for where no key can
// meet (see keysApart): every value, source, row, warning, conflict and
// shadowed row as the eager reader gives them, in their order.

/** A table of some of ids k0 to k5, of columns from `names`, its cells
 *  from a few values, so two files' rows agree and differ */
function sharedTable(next: () => number, names: string[], dots = 0.04): string {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const rows: string[] = [['id', ...names].join(',')];
  for (let k = 0; k < 6; k++) {
    if (next() < 0.25) continue;
    // A key with a dot, now and then, whose table can't be split
    const key = next() < dots ? 'k' + k + '.v' : 'k' + k;
    rows.push([key, ...names.map(() => pick(['1', '2', '0.5', 'abc', '', '"x,y"', '="1"']))].join(','));
  }
  return rows.join(next() < 0.5 ? '\n' : '\r\n') + '\n';
}

/** Some names of `pool`, one at least, in their order */
function someOf(next: () => number, pool: string[]): string[] {
  const out = pool.filter(() => next() < 0.5);
  return out.length ? out : [pool[Math.floor(next() * pool.length)]];
}

/** A set's values, sources, rows, warnings, conflicts and shadowed rows,
 *  in their order, and whether each of `keys` is a value, source or row */
function orderedSnapshot(set: ValueSet, keys: string[]) {
  return {
    ...setSnapshot(set, keys),
    shadowed: [...set.shadowedRows],
    sourceOrder: [...set.sources.keys()],
    rowFields: [...set.rows.entries()].map(([key, row]) => [key, row.file, row.line, row.cell ?? '', !!row.column, row.level ?? '', JSON.stringify(row.defaults), [...row.fields].map(([name, field]) => [name, shown(field.value), field.line])]),
    has: keys.map(key => [key, set.values.has(key), set.sources.has(key), set.rows.has(key)]),
  };
}

describe('a document\'s values from files that give the same rows', () => {
  test('agree with the eager reader\'s in every value, row, warning and conflict, in order', () => {
    const next = random(20261222);
    const counts = { apart: 0, secondGives: 0, shadowed: 0, oneShadows: 0, conflicts: 0, identical: 0, three: 0 };
    for (let i = 0; i < 700; i++) {
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
      // A first table's columns, and a second's apart from them, the same,
      // or some of each
      const first = someOf(next, ['c0', 'c1', 'c2']);
      const kind = pick(['apart', 'apart', 'overlap', 'same', 'one']);
      const second = kind === 'apart' ? someOf(next, ['d1', 'd2', 'd3']) : kind === 'same' ? first : someOf(next, ['c1', 'c2', 'd1', 'd2']);
      const files: Record<string, string> = {
        // A one-column table, now and then, whose values, as k1.v, shadow
        // a later table's rows of those keys
        '/p/a.csv': kind === 'one' ? sharedTable(next, ['v']) : sharedTable(next, first),
        '/p/b.csv': sharedTable(next, second, kind === 'one' ? 0.4 : 0.04),
        // A third whose columns meet only the second's
        '/p/c.csv': sharedTable(next, [...someOf(next, second), ...someOf(next, ['e1', 'e2'])]),
        // Rows as JSON objects, read eagerly where two of its names give
        // one key, as a.b and a's b do
        // and a value of a key a later table's row has, which shadows it
        '/p/d.json': JSON.stringify({ k1: { c1: pick([1, 2]), d1: pick([1, 2]), e1: 1 }, k2: { c0: 2 }, k3: 4, ...(next() < 0.5 ? { 'z.y': 1, z: { y: 1 } } : {}) }),
      };
      // The same table twice, as two copies of one file
      if (next() < 0.15) { files['/p/b.csv'] = files['/p/a.csv']; counts.identical++; }
      const listing = (name: string) => name + (next() < 0.12 ? pick([' prefix=m', ' prefix=k1', ' prefix=k1.c1']) : '');
      const names = pick([['a.csv', 'b.csv'], ['a.csv', 'b.csv', 'c.csv'], ['a.csv', 'b.csv', 'c.csv'], ['d.json', 'a.csv', 'b.csv'], ['a.csv', 'd.json', 'b.csv', 'c.csv'], ['a.csv', 'b.csv', 'a.csv'], ['b.csv', 'c.csv', 'a.csv']]);
      const order = '[' + names.map(listing).join(', ') + ']';
      if (names.length >= 3 && names.at(-1) === 'c.csv') counts.three++;
      const markdown = '---\nvalues: ' + order + '\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = ['k0', 'k1', 'k2', 'k3', 'k0.c0', 'k1.c1', 'k1.d1', 'k2.d2', 'k3.e1', 'k1.v', 'k0.v', 'm.k1', 'm.k1.c1', 'k1.k1.c1', 'k1.c1.k1', 'z.y', 'B2', 'k4.c2'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const set = readValues(markdown, '/p/lazy' + i + '.md', resolver);
      // has() told without making an entry, as get() finds it
      for (const key of keys) {
        expect(set.rows.has(key)).toBe(set.rows.get(key) !== undefined);
        expect(set.values.has(key)).toBe(set.values.get(key) !== undefined);
      }
      const lazy = orderedSnapshot(set, keys);
      expect({ files, order, ...lazy }).toEqual({ files, order, ...eager });
      if (first.every(name => !second.includes(name)) && kind !== 'one' && !names.includes('d.json')) counts.apart++;
      if (lazy.conflicts.some(([, message]) => message.includes('given by /p/b.csv and c.csv'))) counts.secondGives++;
      if (lazy.shadowed.length) counts.shadowed++;
      if (kind === 'one' && names[0] === 'a.csv' && lazy.shadowed.some(([key]) => key.endsWith('.v'))) counts.oneShadows++;
      if (lazy.conflicts.length) counts.conflicts++;
    }
    // Enough of each kind to test them at all
    expect(counts.apart).toBeGreaterThan(80);
    expect(counts.secondGives).toBeGreaterThan(100);
    expect(counts.shadowed).toBeGreaterThan(100);
    expect(counts.oneShadows).toBeGreaterThan(20);
    expect(counts.conflicts).toBeGreaterThan(100);
    expect(counts.identical).toBeGreaterThan(50);
    expect(counts.three).toBeGreaterThan(150);
  }, 120_000);

  test.each([
    // A file listed again with a prefix, whose row of a key the first
    // listing's gives too isn't compared, as it's the same file's
    { files: { 'd.json': '{"k1": {"x": 1, "k2": {"a": 1}}, "k2": {"a": 2, "b": 5}}', 't.json': '{"k1": {"k2": {"a": 1, "b": 6}}}' }, order: '[d.json, d.json prefix=k1, t.json]', key: 'k1.k2', conflict: false },
    // A column's row, as a Stata matrix's, between two rows of its key,
    // whose fields aren't compared
    { files: { 'a.csv': 'id,y\nc1,1\n', 'b.csv': 'id,c1\nb,5\nx,9\n', 'c.csv': 'id,x,y\nc1,2,1\n' }, order: '[a.csv, b.csv, c.csv]', key: 'c1', conflict: false },
    // First, whose key no later row is compared by
    { files: { 'a.csv': 'id,y\nc1,1\n', 'b.csv': 'id,c1\nb,5\nx,9\n', 'c.csv': 'id,x,y\nc1,2,1\n' }, order: '[b.csv, a.csv, c.csv]', key: 'c1', conflict: false },
    // Last, which isn't compared with the rows before it
    { files: { 'a.csv': 'id,y\nc1,1\n', 'b.csv': 'id,c1\nb,5\nx,9\n', 'c.csv': 'id,x,y\nc1,2,1\n' }, order: '[a.csv, c.csv, b.csv]', key: 'c1', conflict: false },
    // First, a later file's row of its key differing from the file's
    // between them, which isn't the row the set keeps
    { files: { 'a.csv': 'id,y\nc1,1\n', 'b.csv': 'id,c1\nb,5\nx,9\n', 'c.csv': 'id,x,y\nc1,2,3\n' }, order: '[b.csv, a.csv, c.csv]', key: 'c1', conflict: false },
    // A column's row whose key an earlier file gives as a value, which
    // shadows it
    { files: { 'a.csv': 'id,c,d\nk,1,2\n', 'b.csv': 'id,k.c\nb,5\nx,9\n' }, order: '[a.csv, b.csv]', key: 'k.c', conflict: false },
    // One file listed twice, its columns named by another row, whose row
    // differs from its own, which isn't compared
    { files: { 'a.csv': 'id,x,y\nk,y,x\np,1,2\n' }, order: '[a.csv, a.csv header-row=2]', key: 'p', conflict: false },
    // A one-column table's row's key with a dot gives a key a later
    // table's row and column give too, its columns' names apart
    { files: { 'x.csv': 'id,v\nk1.c0,5\nk2,1\n', 'y.csv': 'id,c0,c1\nk1,6,7\n' }, order: '[x.csv, y.csv]', key: 'k1.c0', conflict: true },
    // A table's prefix and keys, which another's row and column, its name
    // with a dot, give too
    { files: { 'a.csv': 'id,c0,c1\nk0,1,3\n', 'b.csv': 'id,k0.c0\nk1,2\n' }, order: '[a.csv prefix=k1, b.csv]', key: 'k1.k0.c0', conflict: true },
    // A table's values given again, alike, after one of a prefix as long
    // as the start of their keys, whose keys it doesn't give
    { files: { 'a.csv': 'id,c0,c1\nk0,1,2\n', 'b.csv': 'id,c0,c1\nm_k0,5,6\n', 'c.csv': 'id,c0,c1\nm_k0,5,6\n' }, order: '[a.csv prefix=m, b.csv, c.csv]', key: 'm_k0.c0', conflict: false },
    // A third file's row that differs only from the second's field
    { files: { 'a.csv': 'id,c0\nk1,1\n', 'b.csv': 'id,d1\nk1,2\n', 'c.csv': 'id,d1,e1\nk1,3,4\n' }, order: '[a.csv, b.csv, c.csv]', key: 'k1', conflict: true },
    // An interval's bound past the header, which the first file's row lacks
    // and the second's gives
    { files: { 'a.csv': 'id,95% CI\nk1,1\nk2,1,2\n', 'b.csv': 'id,95% CI\nk1,1,5\nk2,1,2\n', 'c.csv': 'id,95% CI\nk1,1,6\nk2,1,2\n' }, order: '[a.csv, b.csv, c.csv]', key: 'k1', conflict: true },
    // A row's key with a dot, of which two files' rows differ, that later
    // ones give as a row's column's value, each another
    { files: { 'a.csv': 'id,hh\nk1.1,5\n', 'b.csv': 'id,hh\nk1.1,6\n', 'c.csv': 'id,1\nk1,7\n', 'd.csv': 'id,1\nk1,8\n' }, order: '[a.csv, b.csv, c.csv, d.csv]', key: 'k1.1', conflict: true },
    // A one-column table's row's key with a dot, alone a value, that another
    // gives as a row's column's
    { files: { 'a.csv': 'id,v\nk1.w,5\n', 'b.csv': 'id,w\nk1,6\n', 'c.csv': 'id,v\nk1.w,7\n' }, order: '[a.csv, b.csv, c.csv]', key: 'k1.w', conflict: true },
  ])('in $order agree with the eager reader\'s', ({ files, order, key, conflict }) => {
    const bytes = (file: string) => {
      const name = file.slice(3) as keyof typeof files;
      return file.startsWith('/p/') && files[name] !== undefined ? new TextEncoder().encode(files[name]) : null;
    };
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: bytes };
    const markdown = '---\nvalues: ' + order + '\n---\n';
    const keys = [key, 'c1', 'k1', 'k1.k2', 'k1.c0', 'k1.d1'];
    readTablesEagerly(true);
    const eager = orderedSnapshot(readValues(markdown, '/p/eager.md', resolver), keys);
    readTablesEagerly(false);
    const lazy = orderedSnapshot(readValues(markdown, '/p/lazy.md', resolver), keys);
    expect(lazy).toEqual(eager);
    expect(eager.conflicts.some(([full]) => full === key)).toBe(conflict);
  });

  test('of two tables of one study\'s ids, their columns apart, make no row of either', () => {
    const rows = (names: string[]) => ['id,' + names.join(','), ...Array.from({ length: 50 }, (_, r) => 'r' + r + ',' + names.map((_, c) => r + c).join(','))].join('\n') + '\n';
    const files: Record<string, string> = { '/p/x.csv': rows(['c0', 'c1']), '/p/y.csv': rows(['d1', 'd2']) };
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
    const set = readValues('---\nvalues: [x.csv, y.csv]\n---\n', '/p/apart.md', resolver);
    expect(set.values.get('r49.d2')).toEqual({ kind: 'number', text: '50' });
    expect(set.conflicts.size).toBe(0);
    expect(set.rows.get('r3')!.file).toBe('/p/x.csv');
  });
});

/** A wave of a study's measures, its rows the ids k0 to k5, some missing:
 *  a CSV, its cells plain, quoted, Excel's ="..." or with spaces, or a
 *  .dta file, its numbers in Stata's formats, labelled or missing; a key
 *  with a dot, a key given twice, a heading given twice or an interval's
 *  nameless bound now and then, each of which the merge compares by key */
function wave(next: () => number, names: string[], dta: boolean): string | Uint8Array {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const keys: string[] = [];
  for (let k = 0; k < 6; k++) if (next() < 0.8) keys.push(next() < 0.04 ? 'k' + k + '.v' : 'k' + k);
  if (keys.length && next() < 0.06) keys.push(pick(keys));
  const headings = [...names];
  if (headings.length > 1 && next() < 0.08) headings.push(headings[0]);
  if (dta) {
    const variables: Parameters<typeof writeDta>[0]['variables'][number][] = [{ name: 'id', values: keys }];
    for (const name of new Set(headings)) {
      if (next() < 0.2) variables.push({ name, values: keys.map(() => pick(['1', '2', ' 1', 'abc', ''])) });
      else variables.push({
        name,
        values: keys.map(() => pick([0, 1, 1, 2, -2.25, 1250, null, MISSING['.'], MISSING['.b']])) as never,
        format: pick(['%9.2f', '%10.0g', '%9.0fc', '%8.0g', '%9.0g', '%td']),
        ...(next() < 0.15 ? { valueLabels: 'vals' } : {}),
      });
    }
    return writeDta({ variables, valueLabels: { vals: new Map<number, string>([[1, 'yes'], [0, 'no']]) }, timestamp: '01 Jan 2026 00:00' });
  }
  const interval = next() < 0.06;
  const lines = [['id', ...headings, ...(interval ? ['95% CI', ''] : [])].join(',')];
  for (const key of keys) lines.push([key, ...headings.map(() => pick(['1', '1', '2', '1.0', ' 1 ', '"1"', '="1"', '', 'abc', '"x,y"', '\u00a01', 'caf\u00e9', '"a""b"'])), ...(interval ? ['0.5', '1.5'] : [])].join(','));
  return lines.join('\n') + '\n';
}

describe('a document\'s values from waves of one study, compared by row and column', () => {
  test('agree with the eager reader\'s in every value, row, warning and conflict, in order, by cells and not', () => {
    const next = random(20261225);
    const counts = { sameByCells: 0, differByCells: 0, rowByCells: 0, dtaByCells: 0, mixedByCells: 0, threeByCells: 0, byKey: 0 };
    for (let i = 0; i < 3000; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const n = next() < 0.3 ? 3 : 2;
      const files: Record<string, string | Uint8Array> = {};
      const listed: string[] = [];
      for (let f = 0; f < n; f++) {
        const dta = next() < 0.35;
        const name = 'w' + f + (dta ? '.dta' : '.csv');
        files['/p/' + name] = wave(next, next() < 0.15 ? ['v'] : someOf(next, ['c0', 'c1', 'c2', 'c3']), dta);
        listed.push(name + (next() < 0.06 ? pick([' prefix=m', ' prefix=k1']) : ''));
      }
      // An earlier wave as JSON now and then, whose values aren't compared
      // by cells
      if (next() < 0.06) {
        files['/p/w0.json'] = JSON.stringify({ k1: { c1: pick([1, 2]), c2: 1 }, k2: { c0: 2 } });
        listed[0] = 'w0.json';
      }
      const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => {
        const bytes = files[file];
        return bytes === undefined ? null : typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
      } };
      const keys = ['k0', 'k1', 'k1.v', 'k0.c0', 'k1.c1', 'k2.c2', 'k3.c3', 'k1.v.v', 'm.k1.c1', 'k1.k1.c1', 'B2'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ listed, ...lazy }).toEqual({ listed, ...eager });
      // Whether the last file's values were compared by cells: each file a
      // table none of whose keys has a dot, with no format alias, of one
      // prefix, the last with no conflict of its own
      const reads = listed.map(entry => {
        const [name, prefix] = entry.split(' ');
        const bytes = files['/p/' + name];
        const read = name.endsWith('.json') ? flattenJson(bytes as string) : name.endsWith('.dta') ? flattenDta(bytes as Uint8Array) : flattenTable(bytes as string, ',');
        return { read: 'error' in read ? undefined : read, prefix: prefix ?? '' };
      });
      const byCells = reads.every(({ read, prefix }) => read?.lazy?.view && !read.lazy.view.dotted && !read.lazy.view.aliases.size && prefix === reads[0].prefix) && !reads.at(-1)!.read!.conflicts?.size;
      const given = lazy.warnings.some(warning => / is already given by /.test(warning));
      const differs = lazy.conflicts.some(([, message]) => /^Value .* but .* so it shows/.test(message));
      if (!byCells) {
        if (given || differs) counts.byKey++;
        continue;
      }
      if (given) counts.sameByCells++;
      if (differs) counts.differByCells++;
      if (lazy.conflicts.some(([, message]) => message.startsWith('Row '))) counts.rowByCells++;
      if ((given || differs) && listed.every(name => name.endsWith('.dta'))) counts.dtaByCells++;
      if ((given || differs) && listed.some(name => name.endsWith('.dta')) && listed.some(name => name.endsWith('.csv'))) counts.mixedByCells++;
      if ((given || differs) && n === 3) counts.threeByCells++;
    }
    // Enough of each compared by cells, values the same and not, rows that
    // differ, .dta files, CSV and .dta beside each other, three waves, and
    // of those compared by key, past the bounds of the cells' comparison
    expect(counts.sameByCells).toBeGreaterThan(430);
    expect(counts.differByCells).toBeGreaterThan(850);
    expect(counts.rowByCells).toBeGreaterThan(700);
    expect(counts.dtaByCells).toBeGreaterThan(90);
    expect(counts.mixedByCells).toBeGreaterThan(450);
    expect(counts.threeByCells).toBeGreaterThan(270);
    expect(counts.byKey).toBeGreaterThan(850);
  }, 240_000);
});

// A lazy table's text kept as its cells' places (see scanCsv), against
// parseCsv, the eager reader's, which it must agree with in every cell,
// forced cell, line and row kept, on texts of quoted cells, "" escapes,
// CRLF and lone CR, line ends inside cells, ="..." cells, ragged rows,
// and truncation.

/** Random text of a CSV's or TSV's parts, well formed or not */
function csvText(next: () => number, delimiter: string): string {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const parts = ['a', '1', '0.5', '', ' 3 ', 'é', '"', '""', '"x""y"', '"a' + delimiter + 'b"', '"line\nbreak"', '"cr\r\nlf"', '"lone\rcr"', '="1"', '="0012"x', '=', '"q"tail', '"unterminated\n', delimiter, delimiter, delimiter, '\n', '\n', '\r\n', '\r', ' ', '\t', ','];
  const n = Math.floor(next() * 40);
  let text = '';
  for (let k = 0; k < n; k++) text += pick(parts);
  return text;
}

/** Each row's line as flattenTable counts it of parseCsv's rows */
function linesOf(rows: string[][]): number[] {
  const out: number[] = [];
  for (let r = 0; r < rows.length; r++) out.push(r ? out[r - 1] + 1 + rows[r - 1].reduce((n, cell) => n + (cell.match(/\r\n?|\n/g)?.length ?? 0), 0) : 0);
  return out;
}

describe('a table\'s cells kept as their places in its text', () => {
  test('are parseCsv\'s, with its forced cells, lines and truncation, on 20,000 random texts', () => {
    const next = random(1221);
    const counts = { quoted: 0, escaped: 0, forced: 0, truncated: 0, multiline: 0 };
    for (let i = 0; i < 20_000; i++) {
      const delimiter = next() < 0.7 ? ',' : '\t';
      const text = csvText(next, delimiter);
      const cells = next() < 0.5 ? 1 + Math.floor(next() * 12) : 1_000_000;
      const eagerForced: number[][] = [];
      let truncated = false;
      const rows = parseCsv(text, delimiter, { excelText: (r, c) => eagerForced.push([r, c]), truncate: { cells, truncated: () => { truncated = true; } } });
      const lazyForced: number[][] = [];
      const scanned = scanCsv(text, delimiter, { excelText: (r, c) => lazyForced.push([r, c]), truncate: { cells } });
      const read = Array.from({ length: scanned.length }, (_, r) => Array.from({ length: scanned.width(r) }, (_, c) => scanned.text(r, c)));
      expect({ text, cells, rows: read, forced: lazyForced, lines: [...scanned.lines], truncated: scanned.truncated })
        .toEqual({ text, cells, rows, forced: eagerForced, lines: linesOf(rows), truncated });
      if (rows.some(row => row.some(cell => cell.includes(delimiter) || cell.includes('\n')))) counts.quoted++;
      if (rows.some(row => row.some(cell => cell.includes('"')))) counts.escaped++;
      if (eagerForced.length) counts.forced++;
      if (truncated) counts.truncated++;
      if (linesOf(rows).some((line, r) => line > r)) counts.multiline++;
    }
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(1000);
  });
});

/** A table whose first column's cells are keys of every kind: quoted,
 *  with "" or spaces, ="...", with dots, a statistic's name or not, and
 *  rows ragged, its lines ended by \n, \r\n or \r */
function keyedTable(next: () => number): string {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const KEY_CELLS = ['k1', 'k2', 'k3', 'K1', '"k1"', '"k2"', ' k1 ', '"k 1"', 'k-1', 'k_1', 'k.1', 'k1.c0', ' k1.c0 ', '.k1', 'k1.', '"k""1"', '="k1"', '="007"', 'é', '"a,b"', '"line\nk"', '"cr\r\nk"',
    'b', 'se', 'B', 'eta2', 'Eta2', 'r1trend', 'TREND', 'x-trend', 'x_trend2', '2', '12', '22', 'mean', 'Mean', 'r2', 'id7', '', ' ', 'k1', 'k2'];
  const names = next() < 0.8 ? ['c0', 'c1', 'c2'].slice(0, 1 + Math.floor(next() * 3)) : ['v'];
  const rows = [[pick(['id', '"id"', 'term']), ...names].join(',')];
  const n = 1 + Math.floor(next() * 10);
  for (let r = 0; r < n; r++) {
    const width = names.length - (next() < 0.1 ? 1 : 0) + (next() < 0.1 ? 1 : 0);
    rows.push([pick(KEY_CELLS), ...Array.from({ length: width }, () => pick(['1', '2', '"3"', '="4"', '', 'x', '"a""b"']))].join(','));
  }
  let text = '';
  for (const row of rows) text += row + pick(['\n', '\r\n', '\n', '\r']);
  return text;
}

describe('a lazy table\'s keys found by their places in its text', () => {
  test('agree with the eager reader\'s on 3000 random tables', () => {
    const next = random(122126);
    const counts = { lazy: 0, transposed: 0, repeated: 0, dotted: 0 };
    for (let i = 0; i < 3000; i++) {
      const text = keyedTable(next);
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        expect({ text, headerRow, ...snapshot(read) }).toEqual({ text, headerRow, ...snapshot(eager) });
        if (!read.lazy) continue;
        counts.lazy++;
        if ([...read.rows.values()].some(row => row.column)) counts.transposed++;
        if (read.warnings.some(warning => warning.includes('given twice'))) counts.repeated++;
        if (!read.lazy.split) counts.dotted++;
        // Each key found by itself, and none of a near miss
        for (const key of read.rows.keys()) {
          expect(read.rows.has(key)).toBe(true);
          for (const miss of [key + 'x', key.slice(1), key.toUpperCase() === key ? key.toLowerCase() : key.toUpperCase()]) expect(read.rows.has(miss)).toBe(read.rows.get(miss) !== undefined);
        }
      }
    }
    expect(counts.lazy).toBeGreaterThan(3000);
    expect(counts.transposed).toBeGreaterThan(300);
    expect(counts.repeated).toBeGreaterThan(300);
    expect(counts.dotted).toBeGreaterThan(300);
  }, 120_000);

  test('of a table truncated at 1,000,000 cells agree with the eager reader\'s', () => {
    // A header and 500,000 rows of two cells, the last row past the limit,
    // R's quoted keys and a line end inside a cell among them
    const rows = ['"id","value"'];
    for (let r = 0; r < 500_000; r++) rows.push('"r' + r + '",' + (r === 7 ? '"a\nb"' : r === 9 ? '="0012"' : String(r / 4)));
    const text = rows.join('\r\n') + '\r\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(read.warnings).toEqual(eager.warnings);
    expect(read.warnings[0]).toContain('its first 500000 rows');
    for (const key of ['r0.value', 'r7.value', 'r8.value', 'r9.value', 'r499998.value', 'r499999.value']) {
      const field = (flat: FlatValues) => { const got = flat.values.get(key); return got && [shown(got.value), got.line, got.parent, got.name]; };
      expect(field(read)).toEqual(field(eager));
    }
    expect(read.values.get('r8.value')!.line).toBe(10);
    expect(read.values.get('r499999.value')).toBeUndefined();
    expect([...read.values.keys()].length).toBe([...eager.values.keys()].length);
  }, 120_000);
});

describe('whether a lazy file gives a key', () => {
  test('is told as get() finds it, without making the entry first, of random tables and JSON', () => {
    const next = random(2112);
    let looked = 0;
    for (let i = 0; i < 1500; i++) {
      const csv = i % 2 === 0;
      const text = csv ? table(next) : jsonText(next);
      const read = () => (csv ? flattenTable(text, ',') : flattenJson(text));
      const first = read();
      if ('error' in first || !first.lazy) continue;
      for (const of of ['values', 'rows', 'lists'] as const) {
        const keys = [...first[of].keys()];
        const misses = keys.flatMap(key => [key + '.x', key + 'x', key.slice(0, -1), key.split('.')[0], key.split('.').slice(1).join('.'), key.toUpperCase()]);
        // Asked of a read whose entries none has made yet
        const fresh = read() as FlatValues;
        const has = [...keys, ...misses].map(key => fresh[of].has(key));
        const found = [...keys, ...misses].map(key => first[of].get(key) !== undefined);
        expect({ text, of, has }).toEqual({ text, of, has: found });
        looked += keys.length;
      }
    }
    expect(looked).toBeGreaterThan(5000);
  });
});

describe('a document\'s values read again from another file of the same bytes', () => {
  test('are read again, as Quarto\'s _variables.yml in place of _variables.yaml', () => {
    const files: Record<string, string> = { '/p/_quarto.yml': 'project: {}\n', '/p/_variables.yaml': 'n: 12\n' };
    const resolver = {
      resolveRelative: (_: string, relative: string) => '/p/' + relative,
      readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
    };
    const markdown = 'N {{< var n >}}.\n';
    expect(readValues(markdown, '/p/q.md', resolver).files).toEqual(['/p/_variables.yaml']);
    files['/p/_variables.yml'] = files['/p/_variables.yaml'];
    delete files['/p/_variables.yaml'];
    expect(readValues(markdown, '/p/q.md', resolver).files).toEqual(['/p/_variables.yml']);
  });
});

describe('a transposed table\'s column row compared with another file\'s row', () => {
  test('is compared as a column\'s row only, as the eager reader skips it, making none of its fields', () => {
    const files: Record<string, string> = {
      '/p/t.csv': 'id,c0\nb,1\nr1,2\n',
      // A row of the key c0, the first file's column row's, with a field b,
      // a name of the first file's fields, so the two rows are compared
      '/p/u.csv': 'id,b\nc0,9\n',
    };
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
    const read = (eager: boolean) => {
      readTablesEagerly(eager);
      const set = readValues('---\nvalues: [t.csv, u.csv]\n---\n', '/p/col' + eager + '.md', resolver);
      return { warnings: set.warnings, conflicts: [...set.conflicts], rows: [...set.rows.keys()], c0: set.rows.get('c0')?.column };
    };
    expect(read(false)).toEqual(read(true));
  });
});

// Tables whose interval heading spans its bounds' two columns, as Stata's
// esttab writes `95% CI` over a nameless column, read lazily (see
// lazyTable) as tableEntries reads them: each cell's bound, each nameless
// bound's format alias, as `x1._E`, and the column past the header, held
// to the eager reader in every key, value, row, field, cell, warning and
// conflict, in order, and a document's values without the aliases, which
// entry() and the formats that read the bounds still find.

/** Headings of two columns an interval's bounds', of which the second is
 *  nameless or named interval */
const SPANS = [['95% CI', ''], ['conf', 'interval'], ['ci', ''], ['90% CI', 'interval'], ['lower conf', ''], ['Conf', ''], ['interval', ''], ['95% CI', 'interval']];
/** Headings of a column of its own, some named as an alias or a nameless
 *  column is, as `_D` and `4`, or interval, as a panel's period */
const OWN = ['estimate', 'se', 'p', 'n', 'c1', '_C', '_D', '_E', '_F', '_G', 'interval', 'period', '3', '4', ''];
/** A cell's text, a bound's number most often, or a value of VALUES */
const SPAN_VALUES = ['0.06', '0.14', '-0.32', '1.5', '', ' ', ...VALUES];

function spannedTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const names: string[] = [];
  for (let s = 1 + Math.floor(next() * 4); s > 0; s--) {
    const segment = next() < 0.55 ? pick(SPANS) : [pick(OWN)];
    // Names of their own, mostly, as headings given twice are fuzzed
    // apart (see repeatedTable)
    if (segment.some(name => name && names.includes(name)) && next() < 0.9) continue;
    names.push(...segment);
  }
  if (!names.length) names.push('estimate');
  // The last heading's bounds' second column past the header
  if (next() < 0.4 && !names.includes('95% CI')) names.push(pick(['95% CI', 'conf', 'ci', 'Conf', 'interval']));
  const keyMode = pick(['own', 'own', 'own', 'repeated', 'odd']);
  const lines = [[pick(['term', 'id', '', 'parm']), ...names].join(',')];
  const rows = 1 + Math.floor(next() * 10);
  for (let r = 0; r < rows; r++) {
    const key = keyMode === 'own' ? (next() < 0.1 ? '' : 'x' + r)
      : keyMode === 'repeated' ? pick(['x0', 'x1', 'x2', '', 'x0'])
        : pick(['x0', 'b', 'se', 'Mean', 'a.b', 'a', '', ' x0 ', '(Intercept)', 'x1']);
    // A row short of the header, as long, or past it, as the column past
    // a spanning last heading is
    const width = Math.max(0, names.length + pick([-2, -1, 0, 0, 0, 1, 1, 2]));
    lines.push([key, ...Array.from({ length: width }, () => pick(SPAN_VALUES))].join(','));
  }
  return lines.join(next() < 0.5 ? '\n' : '\r\n') + (next() < 0.5 ? '\n' : '');
}

/** Whether a table read has a cell of a bound */
const hasSpan = (flat: FlatValues) => [...(flat.cells ?? new Map<string, { span?: string }>()).values()].some(field => !!field.span);

/** Each of `keys`, as a value's, row's and cell's, looked for directly,
 *  not by listing: whether it's given, its value, bound, alias and row */
function lookups(flat: FlatValues, keys: string[]) {
  return keys.map(key => {
    const field = flat.values.get(key);
    const row = flat.rows.get(key);
    return [key, flat.values.has(key), shown(field?.value), field?.span ?? '', field?.alias ?? '', field?.parent ?? '', field?.name ?? '',
      flat.rows.has(key), [...row?.fields ?? []].map(([name, at]) => name + '=' + shown(at.value) + (at.span ?? '') + (at.alias ?? '')).join(' ')];
  });
}

/** Keys of the spanning tables, given or not: aliases, bounds by their
 *  columns' numbers and names, a statistic's and a dotted key's */
const SPAN_KEYS = ['x0', 'x1', 'x2', 'b', 'a', 'a.b', '_Intercept_', ...['x0', 'x1', 'x2', 'a', 'b'].flatMap(row => ['_C', '_D', '_E', '_F', '_G', '_H', '2', '3', '4', '5', 'estimate', '95__CI', 'interval', 'conf', 'ci'].map(name => row + '.' + name))];

describe('a table whose interval heading spans its bounds\' two columns', () => {
  test('is read lazily as the eager reader reads it, on 3000 random tables', () => {
    const next = random(20261224);
    let lazy = 0, spanned = 0, beyond = 0;
    for (let i = 0; i < 3000; i++) {
      const text = spannedTable(next);
      readTablesEagerly(true);
      const eager = flattenTable(text, ',');
      readTablesEagerly(false);
      const read = flattenTable(text, ',');
      if (read.lazy) lazy++;
      if (read.lazy && hasSpan(read)) spanned++;
      // An alias of the column past the header, as `_D` past three columns
      const headings = text.split(/\r?\n/)[0].split(',').length;
      if (read.lazy && [...read.values.values()].some(field => field.alias && field.name!.charCodeAt(1) - 65 >= headings)) beyond++;
      expect({ text, ...snapshot(read) }).toEqual({ text, ...snapshot(eager) });
      expect({ text, lookups: lookups(read, SPAN_KEYS) }).toEqual({ text, lookups: lookups(eager, SPAN_KEYS) });
      if (read.lazy) expect({ text, columns: [...read.lazy.columns].sort() }).toEqual({ text, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
    }
    // Enough of them read lazily with a bound to test the lazy reader
    expect(lazy).toBeGreaterThan(2000);
    expect(spanned).toBeGreaterThan(1600);
    expect(beyond).toBeGreaterThan(350);
  }, 120_000);

  test('gives a key\'s alias past the header from its first row with something there, listed where that row is, and compares its rows by it', () => {
    const text = 'term,est,95% CI\nk,1,2\nj,1,2\nk,1,2,9\nk,1,2,8\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect([...read.values.keys()]).toEqual(['k.est', 'k.95__CI', 'j.est', 'j.95__CI', 'k._D']);
    expect(read.values.get('k._D')).toMatchObject({ value: { kind: 'number', text: '9' }, span: 'hi', alias: 'format', parent: 'k', line: 3 });
    expect([...read.conflicts!]).toEqual([['k', 'Row `k` is given twice, at lines 4 and 5, with different values, so it shows its shortcode.']]);
  });

  test('of a .dta file, a variable ending in conf or naming an interval and one named interval, is read lazily as the eager reader reads it', () => {
    const next = random(20261225);
    let lazy = 0, spanned = 0;
    for (let i = 0; i < 400; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const rows = Math.floor(next() * 8);
      const keyKind = pick(['term', 'term', 'group', 'number']);
      const keys = keyKind === 'term' ? Array.from({ length: rows }, (_, r) => 'x' + r)
        : keyKind === 'group' ? Array.from({ length: rows }, () => pick(['x0', 'x1', '', 'b', 'se', 'a.b', 'Mean']))
          : Array.from({ length: rows }, () => pick([1, 2, 3, null]));
      const variables: Parameters<typeof writeDta>[0]['variables'][number][] = [{ name: pick(['term', 'id', 'parm']), values: keys as never }];
      const names: string[] = [];
      for (let s = 1 + Math.floor(next() * 3); s > 0; s--) {
        const segment = next() < 0.6 ? pick([['ci', 'interval'], ['conf', 'interval'], ['x_conf', 'interval'], ['ci95', 'interval'], ['ci', 'p']]) : [pick(['estimate', 'se', 'interval', 'n', 'ci'])];
        if (segment.some(name => names.includes(name))) continue;
        names.push(...segment);
      }
      for (const name of names) {
        variables.push(next() < 0.2
          ? { name, values: Array.from({ length: rows }, () => pick(['a', '', ' b ', '1.5'])) }
          : { name, values: Array.from({ length: rows }, () => pick([0.06, 0.14, -2.25, null, MISSING['.']])) as never, format: pick(['%9.2f', '%10.0g']) });
      }
      const bytes = writeDta({ variables, timestamp: '01 Jan 2026 00:00' });
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenDta(bytes, headerRow);
        readTablesEagerly(false);
        const read = flattenDta(bytes, headerRow);
        if ('error' in eager || 'error' in read) { expect(read).toEqual(eager); continue; }
        if (read.lazy) lazy++;
        if (read.lazy && hasSpan(read)) spanned++;
        expect({ i, headerRow, ...snapshot(read) }).toEqual({ i, headerRow, ...snapshot(eager) });
        expect({ i, headerRow, lookups: lookups(read, SPAN_KEYS) }).toEqual({ i, headerRow, lookups: lookups(eager, SPAN_KEYS) });
      }
    }
    expect(lazy).toBeGreaterThan(250);
    expect(spanned).toBeGreaterThan(130);
  }, 120_000);
});

describe('a document\'s values from tables whose interval heading spans two columns', () => {
  /** Whether each key is a set's value, source and entry, looked for
   *  directly, and what each gives, as a format finds a field by entry() */
  function aliasLookups(set: ValueSet, keys: string[]) {
    const peek = (set.values as unknown as { peek?(key: string): { kind: string; text?: string } | undefined }).peek;
    return keys.map(key => {
      const entry = set.entry(key);
      return [key, set.values.has(key), shown(set.values.get(key)), shown(peek?.call(set.values, key)), set.sources.has(key), JSON.stringify(set.sources.get(key)),
        entry ? [shown(entry.field.value), entry.field.span ?? '', entry.field.alias ?? '', entry.parent ?? '', entry.name ?? '', entry.file] : 'none'];
    });
  }
  const BODY = ['x0', 'x1', 'x2', 'm.x0', 'a', 'b'].flatMap(key => ['apa-ci', 'est-ci', 'ci'].map(format => '{{< var ' + key + ' format=' + format + ' >}}'))
    .concat(['{{< var x0._D >}}', '{{< var x0._E >}}', '{{< var x1._F >}}', '{{< var x0.3 >}}', '{{< var x0.95__CI >}}']).join('\n\n');

  test('agree with the eager reader\'s, without the aliases, which entry() and the formats still find', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const next = random(20261226);
    let lazy = 0;
    for (let i = 0; i < 400; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const files: Record<string, string> = {
        '/p/s.csv': spannedTable(next),
        '/p/t.csv': next() < 0.5 ? spannedTable(next) : pick(['id,_D,_E,_F\nx0,1,2,3\nx1,4,5,6\n', 'id,3,estimate\nx0,0.06,1\n', 'term,95% CI,\nx0,0.06,0.14\nx1,1,2\n']),
        // A value of an alias's key, and of a bound's, given eagerly
        '/p/j.json': JSON.stringify(pick([{ x0: { _D: 1, _E: 2 }, x1: { _F: 3 } }, { x0: { 3: 0.06 } }, { x1: 5 }])),
      };
      readTablesEagerly(false);
      if (flattenTable(files['/p/s.csv'], ',').lazy) lazy++;
      const option = () => pick(['', '', ' prefix=m', ' lo=95__CI hi=4', ' est=estimate', ' level=90', ' digits=1']);
      const listed = ['s.csv' + option(), 't.csv' + option(), 'j.json' + option()];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n\n' + BODY + '\n';
      // Each read of a file new bytes, as a file read from disk again is
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = [...SPAN_KEYS, ...SPAN_KEYS.map(key => 'm.' + key)];
      const read = (eager: boolean) => {
        readTablesEagerly(eager);
        const set = readValues(markdown, '/p/' + (eager ? 'eager' : 'lazy') + i + '.md', resolver);
        return { ...orderedSnapshot(set, keys), size: [set.values.size, set.sources.size, set.rows.size], aliases: aliasLookups(set, keys), shown: resolvedMarkdown(markdown, set) };
      };
      const eager = read(true);
      expect({ files, markdown, ...read(false) }).toEqual({ files, markdown, ...eager });
    }
    expect(lazy).toBeGreaterThan(240);
  }, 120_000);

  test('of a results file show a format\'s bounds, as the eager reader\'s do, without its aliases as values', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const files: Record<string, string> = { '/p/r.csv': 'term,estimate,se,95% CI,\nx1,0.1,0.02,0.06,0.14\nx2,0.2,0.05,0.1,0.3\n' };
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
    const markdown = '---\nvalues: r.csv\n---\n\n{{< var x1 format=apa-ci >}} and {{< var x2 format=est-ci >}}\n';
    const read = (eager: boolean) => {
      readTablesEagerly(eager);
      const set = readValues(markdown, '/p/results' + eager + '.md', resolver);
      return { keys: [...set.values.keys()], size: set.values.size, alias: [set.values.has('x1._E'), set.sources.has('x1._E'), set.entry('x1._E')?.field.value], shown: resolvedMarkdown(markdown, set).markdown.split('\n').at(-2) };
    };
    const eager = read(true);
    expect(read(false)).toEqual(eager);
    expect(eager.keys).toEqual(['x1.estimate', 'x1.se', 'x1.95__CI', 'x1.4', 'x2.estimate', 'x2.se', 'x2.95__CI', 'x2.4']);
    expect(eager.alias).toEqual([false, false, { kind: 'number', text: '0.14' }]);
    expect(eager.shown).toBe('0.10, 95% CI \\[0.06, 0.14\\] and 0.2 (0.1 to 0.3)');
  });
});

// Tables whose headings are given twice, as two models' side by side: the
// lazy reader against the eager one, which reads each later column of a
// heading's key as given twice, warns of each such value, the first
// column's used, and marks the first's field of a row given twice. Only a
// CSV's: a .dta file's variables' names are its own, and keys already.

/** A model's headings, some alike only once made keys, as `p value` and
 *  `p_value`, some a number a nameless column is named by, or nameless */
const MODEL = ['b', 'se', 'estimate', 'p value', 'p_value', 'p.value', 'n', '2', '3', '4', '5', '6', '', '', '_E', '_F', 'interval', 'period'];

/** Whether a table's headings give a key twice, as lazyTable names them */
function headingsRepeat(text: string): boolean {
  const header = parseCsv(text.replace(/^\uFEFF/, ''), ',')[0] ?? [];
  const names = header.slice(1).map((cell, i) => keyName(cell.trim() || String(i + 1)));
  return new Set(names).size < names.length;
}

function repeatedTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const segment = () => (next() < 0.4 ? pick(SPANS) : [pick(MODEL)]);
  // A model's headings, given two or three times, with headings of their
  // own between them and after, now and then
  const model: string[] = [];
  for (let s = 1 + Math.floor(next() * 3); s > 0; s--) model.push(...segment());
  const names: string[] = [];
  for (let copies = 2 + (next() < 0.3 ? 1 : 0); copies > 0; copies--) {
    names.push(...model);
    if (next() < 0.35) names.push(...segment());
  }
  // The last heading's bounds' second column past the header
  if (next() < 0.25) names.push(pick(['95% CI', 'conf', 'ci']));
  const keyMode = pick(['own', 'own', 'repeated', 'odd', 'many', 'many groups']);
  const lines = [[pick(['term', 'id', '', 'parm']), ...names].join(',')];
  const rows = keyMode.startsWith('many') ? 8 + Math.floor(next() * 20) : 1 + Math.floor(next() * 10);
  let cells: string[] = [];
  for (let r = 0; r < rows; r++) {
    const key = keyMode === 'own' || keyMode === 'many' ? (next() < 0.1 ? '' : 'x' + r)
      : keyMode === 'repeated' || keyMode === 'many groups' ? pick(['x0', 'x1', 'x2', '', 'x0'])
        : pick(['x0', 'b', 'se', 'Mean', 'a.b', 'a', '', ' x0 ', '(Intercept)', 'x1']);
    if (r && next() < 0.4) {
      // The row before's cells but one, so a row given again differs, if
      // at all, in one field, which may be a later column's of a heading
      cells = [...cells];
      if (cells.length) cells[Math.floor(next() * cells.length)] = pick(SPAN_VALUES);
    } else {
      const width = Math.max(0, names.length + pick([-2, -1, 0, 0, 0, 0, 1, 2]));
      // Two models' cells alike, now and then, as a row given again is
      cells = Array.from({ length: width }, () => pick(next() < 0.3 ? ['1', '0.5'] : SPAN_VALUES));
    }
    lines.push([key, ...cells].join(','));
  }
  return lines.join(next() < 0.5 ? '\n' : '\r\n') + (next() < 0.5 ? '\n' : '');
}

/** Keys of the repeated headings' tables, given or not */
const REPEAT_KEYS = [...SPAN_KEYS, ...['x0', 'x1', 'x2', 'x9', 'a'].flatMap(row => ['b', 'se', 'p_value', 'p.value', 'n', '6', 'period', '_I', '_J'].map(name => row + '.' + name))];

describe('a table whose headings are given twice', () => {
  test('is read lazily as the eager reader reads it, on 3000 random tables', () => {
    const next = random(20261227);
    const counts = { lazy: 0, repeating: 0, capped: 0, conflicts: 0, interleaved: 0, aliasOfRepeat: 0, spanned: 0, transposed: 0 };
    for (let i = 0; i < 3000; i++) {
      const text = repeatedTable(next);
      const repeats = headingsRepeat(text);
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        const probes = [...REPEAT_KEYS, ...eager.values.keys(), ...eager.rows.keys()];
        expect({ text, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ text, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ text, headerRow, lookups: lookups(read, probes) }).toEqual({ text, headerRow, lookups: lookups(eager, probes) });
        if (!read.lazy) continue;
        expect({ text, columns: [...read.lazy.columns].sort() }).toEqual({ text, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
        counts.lazy++;
        if (!repeats) continue;
        // Of a table whose rows' keys are a statistic's, read by column too
        if ([...read.rows.values()].some(row => row.column)) counts.transposed++;
        counts.repeating++;
        if (read.warnings.some(warning => warning.endsWith('more values are given twice; the first of each is used.'))) counts.capped++;
        if (read.conflicts?.size) counts.conflicts++;
        // A later column's warning, its two cells on one line, among a
        // later row's, on two
        const lines = read.warnings.map(warning => /at lines (\d+) and (\d+)/.exec(warning)).filter(match => !!match);
        if (lines.some(match => match[1] === match[2]) && lines.some(match => match[1] !== match[2])) counts.interleaved++;
        if (hasSpan(read)) counts.spanned++;
        // A heading given again whose nameless bound's alias is still given
        if ([...read.rows.values()].some(row => [...row.fields.values()].some(field => field.duplicate)
          && [...row.fields.values()].some(field => field.alias))) counts.aliasOfRepeat++;
      }
    }
    // Enough of each kind read lazily to test the lazy reader at all
    expect(counts.repeating).toBeGreaterThan(4000);
    expect(counts.capped).toBeGreaterThan(1800);
    expect(counts.conflicts).toBeGreaterThan(1300);
    expect(counts.interleaved).toBeGreaterThan(1000);
    expect(counts.aliasOfRepeat).toBeGreaterThan(2400);
    expect(counts.spanned).toBeGreaterThan(3000);
    expect(counts.transposed).toBeGreaterThan(350);
  }, 120_000);

  test('of two models side by side, gives each key the first model\'s, warning of the second\'s, as the eager reader does', () => {
    const text = 'term,b,se,95% CI,,b,se,95% CI,,n\nx1,0.1,0.02,0.06,0.14,0.3,0.05,0.2,0.4,120\nx2,0.2,0.05,0.1,0.3,0.25,0.04,0.17,0.33,120\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect([...read.values.keys()]).toEqual(['x1.b', 'x1.se', 'x1.95__CI', 'x1.4', 'x1._E', 'x1.8', 'x1._I', 'x1.n', 'x2.b', 'x2.se', 'x2.95__CI', 'x2.4', 'x2._E', 'x2.8', 'x2._I', 'x2.n']);
    expect(read.values.get('x1.b')!.value).toEqual({ kind: 'number', text: '0.1' });
    expect(read.warnings[0]).toBe('Value `x1.b` is given twice, at lines 2 and 2; the first is used.');
    expect(read.warnings).toHaveLength(6);
    const row = read.rows.get('x1')!;
    expect([...row.fields.keys()]).toEqual(['b', 'se', '95__CI', '4', '_E', '8', '_I', 'n']);
    expect(row.fields.get('b')).toMatchObject({ value: { kind: 'number', text: '0.1' }, duplicate: true });
    expect(row.fields.get('_I')).toMatchObject({ value: { kind: 'number', text: '0.4' }, alias: 'format', span: 'hi' });
  });

  test('compares a key\'s rows by a later column\'s format alias, as a nameless bound named as an earlier heading is', () => {
    // The bound's column, D, nameless, is named 4, as the first column is
    const text = 'term,4,se,95% CI,\nk,1,2,3,5\nk,1,2,3,6\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
    expect([...read.rows.get('k')!.fields.keys()]).toEqual(['4', 'se', '95__CI', '_E']);
    expect([...read.conflicts!]).toEqual([['k', 'Row `k` is given twice, at lines 2 and 3, with different values, so it shows its shortcode.']]);
  });

  test.each([
    // A Stata matrix's statistics, its columns' headings given twice, and
    // putexcel's equation over its variable, in two header rows
    'parm,x,x,y\nb,1,2,3\nse,0.1,0.2,0.3\n',
    'parm,eq1,eq1,eq2\n,x,y,x\nb,1,2,3\nse,0.1,0.2,0.3\n',
  ])('%j, read by column too, is read lazily as the eager reader reads it', (text: string) => {
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.lazy).toBeDefined();
    expect(snapshot(read)).toEqual(snapshot(eager));
  });
});

/** Whether each key is a set's value, source and entry, looked for
 *  directly, and what each gives, as a format finds a field by entry() */
function entryLookups(set: ValueSet, keys: string[]) {
  return keys.map(key => {
    const entry = set.entry(key);
    return [key, set.values.has(key), shown(set.values.get(key)), set.sources.has(key), JSON.stringify(set.sources.get(key)),
      entry ? [shown(entry.field.value), entry.field.span ?? '', entry.field.alias ?? '', !!entry.field.duplicate, entry.parent ?? '', entry.name ?? '', entry.file] : 'none'];
  });
}

describe('a document\'s values from tables whose headings are given twice', () => {
  test('agree with the eager reader\'s, its rows compared with another file\'s and its formats shown', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const next = random(20261228);
    let lazy = 0;
    const body = ['x0', 'x1', 'x2', 'm.x0'].flatMap(key => ['apa-ci', 'est-ci', 'ci'].map(format => '{{< var ' + key + ' format=' + format + ' >}}'))
      .concat(['{{< var x0.b >}}', '{{< var x0._E >}}', '{{< var x1.se >}}', '{{< var x0.p_value >}}']).join('\n\n');
    for (let i = 0; i < 500; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const files: Record<string, string> = {
        '/p/r.csv': repeatedTable(next),
        // Another file of the same rows, its columns the same, apart or
        // given twice too
        '/p/t.csv': next() < 0.5 ? repeatedTable(next) : pick(['id,b,se\nx0,1,0.5\nx1,1,2\n', 'id,c,d\nx0,1,2\n', 'id,b,b\nx0,1,1\nx2,0.5,1\n']),
        '/p/j.json': JSON.stringify(pick([{ x0: { b: 1, se: 0.5 } }, { x1: 5 }, { x0: { _E: 2 } }])),
      };
      readTablesEagerly(false);
      if (flattenTable(files['/p/r.csv'], ',').lazy && headingsRepeat(files['/p/r.csv'])) lazy++;
      const option = () => pick(['', '', ' prefix=m', ' est=b', ' level=90', ' digits=1']);
      const listed = ['r.csv' + option(), 't.csv' + option(), 'j.json' + option()];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n\n' + body + '\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = [...REPEAT_KEYS, ...REPEAT_KEYS.map(key => 'm.' + key)];
      const read = (eager: boolean) => {
        readTablesEagerly(eager);
        const set = readValues(markdown, '/p/' + (eager ? 'eager' : 'lazy') + i + '.md', resolver);
        return {
          ...orderedSnapshot(set, keys),
          size: [set.values.size, set.sources.size, set.rows.size],
          duplicates: [...set.rows.entries()].map(([key, row]) => [key, [...row.fields].filter(([, field]) => field.duplicate).map(([name]) => name)]),
          entries: entryLookups(set, keys),
          shown: resolvedMarkdown(markdown, set),
        };
      };
      const eager = read(true);
      expect({ files, markdown, ...read(false) }).toEqual({ files, markdown, ...eager });
    }
    expect(lazy).toBeGreaterThan(400);
  }, 120_000);
});

// Tables whose header isn't their first row: a report's title above it,
// which header-row= passes over or the reader finds the header past, or
// a header-row= that names a title, a row of values or no row at all. The
// rows above the header give no keys, but their cells are cells, each
// with the run of cells below it.

/** A title's cells, some a key's or a heading's text, over two lines, or
 *  blank */
const TITLE_CELLS = ['Table 2: Results', 'Model 1', 'x0', 'b', 'k1', 'term', 'f', '95% CI', 'Notes', '"a,b"', '"two\nlines"', ' ', ''];

/** A table's text with zero to three rows above it, each of one to three
 *  cells, mostly one, as a title, of which up to two have something in
 *  them, and how many */
function titled(next: () => number, text: string): { text: string; titles: number } {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const titles = Math.floor(next() * 4);
  const end = text.includes('\r\n') ? '\r\n' : '\n';
  let above = '';
  for (let t = 0; t < titles; t++) {
    const width = pick([1, 1, 1, 2, 3]);
    const cells = Array.from({ length: width }, () => '');
    for (let filled = Math.min(width, pick([0, 1, 1, 1, 2])); filled > 0; filled--) cells[Math.floor(next() * width)] = pick(TITLE_CELLS);
    above += cells.join(',') + end;
  }
  return { text: above + text, titles };
}

/** Keys of the titled tables, given or not, a title's among them */
const TITLE_KEYS = [...new Set([...REPEAT_KEYS, 'k0', 'k1', 'k2', 'k1.c0', 'k1.c1', 'k0.c0_v', 'f', 'm', 'f.c0', 'b.c0', 'term', 'x0.Model_1', 'Table_2__Results', 'A1', 'B1', 'A2', 'B3'])];

describe('a table whose header isn\'t its first row', () => {
  test('is read lazily as the eager reader reads it, header-row= given or the header found, on 4000 random tables', () => {
    const next = random(20261229);
    const counts = { explicit: 0, found: 0, outOfRange: 0, onTitle: 0, titleRuns: 0, twoLines: 0, spanned: 0, repeating: 0, transposed: 0, conflicts: 0, pastEnd: 0, lastRow: 0, oneCell: 0 };
    const kinds = [table, spannedTable, repeatedTable, keyedTable];
    for (let i = 0; i < 4000; i++) {
      const { text, titles } = titled(next, kinds[i % kinds.length](next));
      const rows = parseCsv(text, ',');
      // header-row= past the titles, at one of them or a row of values, or
      // past the table; and none
      const pointed = Math.floor(next() * (rows.length + 2));
      for (const headerRow of [undefined, titles, pointed]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        const probes = [...TITLE_KEYS, ...eager.values.keys(), ...eager.rows.keys()];
        expect({ text, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ text, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ text, headerRow, lookups: lookups(read, probes) }).toEqual({ text, headerRow, lookups: lookups(eager, probes) });
        if (headerRow !== undefined && headerRow >= rows.length) counts.outOfRange++;
        if (!read.lazy) continue;
        if ([...read.rows.values()].some(row => row.column)) counts.transposed++;
        // Past the last row, at it, or at a row of one cell, read lazily too
        if (headerRow !== undefined && headerRow >= rows.length) counts.pastEnd++;
        if (headerRow !== undefined && headerRow === rows.length - 1) counts.lastRow++;
        if (headerRow !== undefined && rows[headerRow]?.length === 1) counts.oneCell++;
        expect({ text, headerRow, columns: [...read.lazy.columns].sort() }).toEqual({ text, headerRow, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
        if (headerRow === undefined) {
          // Past a title, a row of one cell
          if (rows[0].length === 1 && titles) counts.found++;
          continue;
        }
        if (headerRow > 0) counts.explicit++;
        if (headerRow > 0 && headerRow < titles) counts.onTitle++;
        // A row above the header over two lines, so a row's line isn't its number
        if (rows.slice(0, headerRow).some(row => row.some(cell => cell.includes('\n')))) counts.twoLines++;
        // A cell above the header continued by one below it
        for (const [address, field] of read.cells!) if (field.below && Number(/\d+/.exec(address)![0]) <= headerRow) { counts.titleRuns++; break; }
        if (hasSpan(read)) counts.spanned++;
        if (read.warnings.some(warning => warning.includes('given twice'))) counts.repeating++;
        if (read.conflicts?.size) counts.conflicts++;
      }
    }
    // Enough of each kind read lazily to test the lazy reader at all
    expect(counts.explicit).toBeGreaterThan(3500);
    expect(counts.found).toBeGreaterThan(1200);
    expect(counts.outOfRange).toBeGreaterThan(650);
    expect(counts.onTitle).toBeGreaterThan(75);
    expect(counts.titleRuns).toBeGreaterThan(1800);
    expect(counts.twoLines).toBeGreaterThan(650);
    expect(counts.spanned).toBeGreaterThan(1100);
    expect(counts.repeating).toBeGreaterThan(2000);
    expect(counts.conflicts).toBeGreaterThan(1200);
    expect(counts.transposed).toBeGreaterThan(450);
    expect(counts.pastEnd).toBeGreaterThan(750);
    expect(counts.lastRow).toBeGreaterThan(350);
    expect(counts.oneCell).toBeGreaterThan(300);
  }, 120_000);

  test.each([
    // A report's title, then the headings
    ['Differential expression: treated vs control\ngene,baseMean,padj\ng1,10,0.01\ng2,20,0.5\n', 1],
    // A title and a blank line, the header's key column nameless, as R's
    // write.csv writes it, so a title's cell runs on into the header's
    ['Table 2\n\n"",estimate,se\nx1,0.1,0.02\n,0.3\n', 2],
    // A title of two cells, Excel's `Table 1,,`, which is the header
    // where header-row= doesn't say
    ['Table 1,,\nterm,b,se\nx1,1,2\n', 1],
    // A TSV's title
    ['Results\ngene\tb\tse\ng1\t1\t2\ng2\t3\t4\n', 1, '\t'],
  ] as const)('%j, read lazily as the eager reader reads it', (text: string, headerRow: number, delimiter: ',' | '\t' = ',') => {
    for (const row of [undefined, headerRow]) {
      readTablesEagerly(true);
      const eager = flattenTable(text, delimiter, row);
      readTablesEagerly(false);
      const read = flattenTable(text, delimiter, row);
      expect(read.lazy).toBeDefined();
      expect(snapshot(read)).toEqual(snapshot(eager));
    }
  });

  test('gives the cells above the header and their runs below as the eager reader does', () => {
    const text = 'Table 2\n,Model 1\n,b,se\nx1,1,2\n,3,4\n';
    readTablesEagerly(false);
    const read = flattenTable(text, ',', 2);
    expect(read.lazy).toBeDefined();
    expect([...read.values.keys()]).toEqual(['x1.b', 'x1.se']);
    // A1's run goes on past the blank first cells below it to x1's, B2's
    // into the header's, as rows with no key's cell continue a run
    expect(belows(read.cells!.get('A1'))).toBe('missing:|missing:');
    expect(shown(read.cells!.get('B2')!.below?.value)).toBe('string:b');
    expect(read.cells!.get('B2')!.line).toBe(1);
    expect(shown(read.values.get('x1.b')!.below?.value)).toBe('number:3');
    readTablesEagerly(true);
    expect(snapshot(read)).toEqual(snapshot(flattenTable(text, ',', 2)));
  });
});

/** A data set of strings as a report's sheet saved by Stata: titles, an
 *  observation of headings, an interval's over two variables or one given
 *  twice among them, then a key and numbers' texts in each, and the
 *  observation of headings' number, from 0 */
function headedDataSet(next: () => number): { bytes: Uint8Array; header: number } {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const headings: string[] = [];
  for (let s = 1 + Math.floor(next() * 4); s > 0; s--) headings.push(...(next() < 0.4 ? pick(SPANS) : [pick(MODEL)]));
  const titles = Array.from({ length: Math.floor(next() * 3) }, () => [pick(TITLE_CELLS), ...headings.map(() => (next() < 0.2 ? pick(TITLE_CELLS) : ''))]);
  const keyMode = pick(['own', 'repeated', 'odd']);
  const data = Array.from({ length: Math.floor(next() * 8) }, (_, r) => [
    keyMode === 'own' ? (next() < 0.1 ? '' : 'x' + r) : keyMode === 'repeated' ? pick(['x0', 'x1', '', 'x0']) : pick(['x0', 'b', 'se', 'Mean', 'a.b', '', ' x0 ', '1.5']),
    ...headings.map(() => pick(SPAN_VALUES.filter(value => !/["\n]/.test(value)))),
  ]);
  const observations = [...titles, [pick(['term', 'id', '', 'parm']), ...headings], ...data];
  const variables = observations[0].map((_, c) => ({ name: 'v' + c, values: observations.map(row => row[c]) }));
  return { bytes: writeDta({ variables, timestamp: '01 Jan 2026 00:00' }), header: titles.length };
}

describe('a .dta file one of whose observations names its columns', () => {
  test('is read lazily as the eager reader reads it, on 1500 random data sets', () => {
    const next = random(20261230);
    const counts = { lazy: 0, below: 0, outOfRange: 0, spanned: 0, repeating: 0, blankNamed: 0 };
    for (let i = 0; i < 1500; i++) {
      const { bytes, header } = headedDataSet(next);
      const length = lazyValueTable(bytes, 1_000_000).length;
      for (const headerRow of [header, Math.floor(next() * (length + 2))]) {
        readTablesEagerly(true);
        const eager = flattenDta(bytes, headerRow);
        readTablesEagerly(false);
        const read = flattenDta(bytes, headerRow);
        if ('error' in eager || 'error' in read) { expect(read).toEqual(eager); continue; }
        const probes = [...TITLE_KEYS, ...eager.values.keys(), ...eager.rows.keys()];
        expect({ i, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ i, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ i, headerRow, lookups: lookups(read, probes) }).toEqual({ i, headerRow, lookups: lookups(eager, probes) });
        if (headerRow >= length) counts.outOfRange++;
        if (!read.lazy) continue;
        counts.lazy++;
        if ([...read.cells!].some(([address, field]) => field.below && Number(/\d+/.exec(address)![0]) <= headerRow + 1)) counts.below++;
        if (hasSpan(read)) counts.spanned++;
        if (read.warnings.some(warning => warning.includes('given twice'))) counts.repeating++;
        // A column named by its letter, its heading blank
        if ([...read.lazy.columns].some(name => /^[B-Z]$/.test(name))) counts.blankNamed++;
      }
    }
    expect(counts.lazy).toBeGreaterThan(1300);
    expect(counts.below).toBeGreaterThan(500);
    expect(counts.outOfRange).toBeGreaterThan(330);
    expect(counts.spanned).toBeGreaterThan(500);
    expect(counts.repeating).toBeGreaterThan(500);
    expect(counts.blankNamed).toBeGreaterThan(700);
  }, 120_000);

  test('of random data sets, at each observation, agrees with the eager reader', () => {
    // The data sets of numbers, labelled, dates and strings, an
    // observation of which is seldom a header, at each of their first few
    const next = random(20261231);
    let lazy = 0, pastEnd = 0;
    for (let i = 0; i < 400; i++) {
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
      const rows = Math.floor(next() * 12);
      const variables: Parameters<typeof writeDta>[0]['variables'][number][] = [{ name: 'id', values: Array.from({ length: rows }, () => pick(['x0', 'x1', '', 'b', 'a.b', 'Mean', '2'])) }];
      for (let c = 0; c < 1 + Math.floor(next() * 4); c++) {
        variables.push(next() < 0.3
          ? { name: 's' + c, values: Array.from({ length: rows }, () => pick(['a', ' b ', '', 'NA', '1.5', '95% CI'])) }
          : { name: 'n' + c, values: Array.from({ length: rows }, () => pick([0, 1, -2.25, 1250, null, MISSING['.'], MISSING['.b']])) as never, format: pick(['%9.2f', '%10.0g', '%td', '%9.0fc']) });
      }
      const bytes = writeDta({ variables, timestamp: '01 Jan 2026 00:00' });
      for (const headerRow of [0, 1, 2, Math.floor(next() * (rows + 2))]) {
        readTablesEagerly(true);
        const eager = flattenDta(bytes, headerRow);
        readTablesEagerly(false);
        const read = flattenDta(bytes, headerRow);
        if ('error' in eager || 'error' in read) { expect(read).toEqual(eager); continue; }
        if (read.lazy) lazy++;
        if (read.lazy && headerRow >= rows) pastEnd++;
        const probes = [...eager.values.keys(), ...eager.rows.keys(), 'x0.1_250', 'x1.A', 'b.B'];
        expect({ i, headerRow, ...snapshot(read) }).toEqual({ i, headerRow, ...snapshot(eager) });
        expect({ i, headerRow, lookups: lookups(read, probes) }).toEqual({ i, headerRow, lookups: lookups(eager, probes) });
      }
    }
    expect(lazy).toBeGreaterThan(650);
    // Past its last observation too
    expect(pastEnd).toBeGreaterThan(200);
  }, 120_000);
});

describe('a document\'s values from tables whose header isn\'t their first row', () => {
  test('agree with the eager reader\'s, header-row= given or not, its rows compared with another file\'s and its formats shown', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const next = random(20261232);
    let lazy = 0;
    const body = ['x0', 'x1', 'k1', 'm.x0'].flatMap(key => ['apa-ci', 'est-ci'].map(format => '{{< var ' + key + ' format=' + format + ' >}}'))
      .concat(['{{< var x0.b >}}', '{{< var x0._E >}}', '{{< var k1.c0 >}}', '{{< cell A1 >}}', '{{< cell B2 >}}']).join('\n\n');
    for (let i = 0; i < 500; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const kinds = [table, spannedTable, repeatedTable];
      const first = titled(next, pick(kinds)(next));
      const second = titled(next, pick(kinds)(next));
      const files: Record<string, string> = {
        '/p/r.csv': first.text,
        '/p/t.csv': second.text,
        '/p/j.json': JSON.stringify(pick([{ x0: { b: 1, se: 0.5 } }, { x1: 5 }, { k1: { c0: 2 } }])),
      };
      // header-row= past the titles, from 1, at another row, none, or not given
      const header = (titles: number) => pick(['', '', ' header-row=' + (titles + 1), ' header-row=' + (titles + 1), ' header-row=' + (1 + Math.floor(next() * 6)), ' header-row=none']);
      const listing = (name: string, titles: number) => name + header(titles) + pick(['', '', ' prefix=m', ' est=b']);
      readTablesEagerly(false);
      if (flattenTable(first.text, ',', first.titles).lazy) lazy++;
      const listed = [listing('r.csv', first.titles), listing('t.csv', second.titles), 'j.json'];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n\n' + body + '\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = [...TITLE_KEYS, ...TITLE_KEYS.map(key => 'm.' + key)];
      const read = (eager: boolean) => {
        readTablesEagerly(eager);
        const set = readValues(markdown, '/p/' + (eager ? 'eager' : 'lazy') + i + '.md', resolver);
        return { ...orderedSnapshot(set, keys), size: [set.values.size, set.sources.size, set.rows.size], entries: entryLookups(set, keys), shown: resolvedMarkdown(markdown, set) };
      };
      const eager = read(true);
      expect({ files, markdown, ...read(false) }).toEqual({ files, markdown, ...eager });
    }
    expect(lazy).toBeGreaterThan(300);
  }, 120_000);
});

describe('a ragged table of many columns and few cells', () => {
  test.each([[''], ['Table 1\n']])('stops at the most cells a table gives, as the eager reader does (title %j)', (title: string) => {
    // 1,001 rows of a key alone under 1,000 columns' names: the cells counted
    // are the rows by the widest row, so both stop at 999 rows
    const text = title + 'id,' + Array.from({ length: 1000 }, (_, c) => 'c' + c).join(',') + '\n' + Array.from({ length: 1001 }, (_, r) => 'r' + r).join('\n') + '\n';
    readTablesEagerly(true);
    const eager = flattenTable(text, ',');
    readTablesEagerly(false);
    const read = flattenTable(text, ',');
    expect(read.warnings).toEqual(eager.warnings);
    expect(read.warnings.some(warning => warning.includes('cells, so its first 999 rows'))).toBe(true);
    expect(read.values.size).toBe(eager.values.size);
  }, 120_000);
});

/** A table read by column too, as a Stata matrix's statistics' rows are,
 *  or a results table with a term named as one, as t: its headings given
 *  twice, spanning two columns, or each an equation and a variable, as
 *  `eq:x`, and now and then a second header row, as putexcel's */
function statisticTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const colon = next() < 0.35;
  const names: string[] = [];
  for (let s = 1 + Math.floor(next() * 4); s > 0; s--) {
    const segment = next() < 0.3 ? [...pick(SPANS)] : [pick(colon ? ['eq1:x', 'eq1:y', 'eq2:x', 'eq2:x y', 'eq2:x_y', 'eq1:b', ':z', ':b', ''] : MODEL)];
    names.push(...segment);
    // A heading given again, now and then
    if (next() < 0.3) names.push(...segment);
  }
  if (next() < 0.2) names.push(pick(['95% CI', 'conf', 'ci']));
  const lines = [[pick(['parm', 'term', '', 'id']), ...names].join(',')];
  // A second header row: no key, and each column named, or most
  if (next() < 0.3) lines.push(['', ...names.map(() => (next() < 0.9 ? pick(['x', 'y', 'z', 'b']) : ''))].join(','));
  const stata = next() < 0.5;
  const rows = 1 + Math.floor(next() * 8);
  for (let r = 0; r < rows; r++) {
    const key = stata ? pick(['b', 'se', 'z', 'pvalue', 'll', 'ul', 'b', '']) : pick(['x0', 'x1', 't', 'trend', 'Mean', 'a.b', 'a', '', 'b', 'eq1', 'x', 'eq1.x']);
    const width = Math.max(0, names.length + pick([-1, 0, 0, 0, 1]));
    lines.push([key, ...Array.from({ length: width }, () => pick(SPAN_VALUES))].join(','));
  }
  return lines.join('\n') + '\n';
}

describe('a table read by column too', () => {
  test('is read lazily as the eager reader reads it, its headings repeated, spanning or eq:var, on 3000 random tables', () => {
    const next = random(20261230);
    const counts = { lazy: 0, columnRows: 0, repeated: 0, spanned: 0, colon: 0, twoLevels: 0 };
    for (let i = 0; i < 3000; i++) {
      const text = statisticTable(next);
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        const probes = [...eager.values.keys(), ...eager.rows.keys(), 'x', 'y', 'eq1.x', 'eq2.x', 'eq2.x_y', '_C', '_D', '_E', '_F', 'b', '95__CI'];
        expect({ text, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ text, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ text, headerRow, lookups: lookups(read, probes) }).toEqual({ text, headerRow, lookups: lookups(eager, probes) });
        if (!read.lazy) continue;
        expect({ text, headerRow, columns: [...read.lazy.columns].sort() }).toEqual({ text, headerRow, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
        counts.lazy++;
        if (![...read.rows.values()].some(row => row.column)) continue;
        counts.columnRows++;
        if (isMatrix(read)) counts.twoLevels++;
        if (headingsRepeat(text)) counts.repeated++;
        if (hasSpan(read)) counts.spanned++;
        if ([...read.rows.keys()].some(key => /^eq\d\./.test(key) && read.rows.get(key)!.column)) counts.colon++;
      }
    }
    // Enough of each kind, putexcel's among them, to test them
    expect(counts.columnRows).toBeGreaterThan(2500);
    expect(counts.repeated).toBeGreaterThan(800);
    expect(counts.spanned).toBeGreaterThan(800);
    expect(counts.colon).toBeGreaterThan(400);
    expect(counts.twoLevels).toBeGreaterThan(20);
  }, 120_000);
});

/** Row keys with dots, as Stata's factor terms, among those a row and a
 *  column of another give, as `a.b` beside row `a` and column `b.c`, and
 *  a format alias's, as `a._C` */
/** A table of modelsummary's layout: its rows numbered or not, one model or
 *  more, named as terms and statistics are now and then, its terms given in
 *  runs or apart, some twice, or as another's start, its goodness of fit
 *  among them, and rows it doesn't write */
function modelsTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const wild = next() < 0.25;
  const numbered = next() < 0.25;
  const models = Array.from({ length: pick([0, 1, 1, 2, 2, 3, 4, 5]) }, (_, m) => (wild ? pick(['(1)', 'm', 'm', 'estimate', 'term', '95% CI', '', '', 'a.b', '2']) : pick(['(' + (m + 1) + ')', 'OLS' + m, 'm' + m])));
  const terms = someOf(next, wild ? ['x', 'x.m', 'x.estimate', 'x.(1)', '(Intercept)', 'a:b', 'a b', 'estimates', 'gof', '1', 'm', ''] : ['x', 'x.sq', 'age', '(Intercept)', 'factor(cyl)6', 'a:b', '1', 'gof']);
  const statistics = pick([['estimate'], ['estimate', 'std.error'], ['estimate', 'conf.low', 'conf.high'], ['std.error', 'estimate'], ['estimate', '']]);
  const value = () => pick(['1', '0.25', '-2.5', '(0.03)', '(1.5)', '', '***', '1.2***', '("a")', '2019-01-02', '(a)']);
  const rows = terms.flatMap(term => statistics.filter(() => next() < 0.95).map(statistic => ['estimates', term, statistic]));
  if (next() < 0.1) shuffle(rows, next);
  if (next() < 0.15 && rows.length) rows.push(pick(rows));
  for (const term of someOf(next, ['Num.Obs.', 'R2', 'AIC', ...(wild ? ['x', 'R2 '] : [])])) if (next() < 0.7) rows.push(['gof', term, '']);
  if (wild && next() < 0.3) rows.push(pick([['', 'x', 'estimate'], ['notes', 'x', ''], ['']]));
  const lines = [[...(numbered ? [''] : []), 'part', 'term', 'statistic', ...models], ...rows.map((row, r) => [...(numbered ? [String(r + 1)] : []), ...row, ...(row.length < 3 ? [] : models.map(value)), ...(next() < 0.02 ? ['9'] : [])])];
  if (next() < 0.1) lines.unshift(['Table 1']);
  return lines.map(row => row.join(',')).join('\n') + '\n';
}

const MODEL_KEYS = ['x', 'x._', 'x._.estimate', 'x._1_', 'x._1_.estimate', 'x._1_.std.error', 'x.estimate', 'x.m', 'x.m.estimate', 'x.sq', 'x.sq.m0', 'R2', 'R2._1_', 'Num.Obs_', 'Num.Obs_._1_', 'estimates.term', 'estimates', 'gof._1_', '1', '1.term', '_Intercept_', 'a_b', 'x.OLS1', 'm.x._1_', 'age.std.error'];

/** Whether the lazy reader read modelsummary's layout */
const isModels = (flat: FlatValues) => !!flat.lazy?.models;

describe('a table of modelsummary\'s layout', () => {
  afterEach(() => setRecentTermCells());
  test('of many models and a statistic of a long name keeps no name of each of each', () => {
    const text = 'part,term,statistic,' + Array.from({ length: 2000 }, (_, m) => 'M' + m).join(',') + '\nestimates,x,' + 's'.repeat(200_000);
    Bun.gc(true);
    const before = process.memoryUsage().rss;
    const read = flattenTable(text, ',') as FlatValues;
    expect(read.lazy).toBeDefined();
    // A few MB, where a name of each model's statistic took 400
    expect((process.memoryUsage().rss - before) / 2 ** 20).toBeLessThan(150);
  });

  test('of a nameless model past others gives its value, not theirs left out, and of many of one name in time', () => {
    setRecentTermCells(0);
    const big = 'part,term,statistic,a,b,c,\n' + Array.from({ length: 20 }, (_, t) => 'estimates,t' + t + ',estimate,1,2,3,' + t).join('\n') + '\n';
    const set = studyDocument({ '/p/big.csv': big, '/p/small.csv': 'part,term,statistic,,a\nestimates,t7,estimate,7,1\n' }, ['big.csv', 'small.csv'])('/p/nameless.md');
    expect(set.conflicts.has('t7._')).toBe(false);
    expect(resolveValue(set, 't7._', {}).text).toBe('7');
    setRecentTermCells();
    const many = flattenTable('part,term,statistic,' + 'm,'.repeat(80_000) + 'z\nestimates,x,estimate,1\n' + 'gof,y,,1\n'.repeat(12), ',') as FlatValues;
    const start = performance.now();
    expect(many.values.has('x.m')).toBe(true);
    // Under 0.1 s, where each column looked for among those before took 2.5
    expect(performance.now() - start).toBeLessThan(process.env.CI ? 6000 : 1000);
  });

  test('is read lazily as the eager reader reads it, on 5000 random tables', () => {
    const next = random(20271340);
    const counts = { models: 0, one: 0, numbered: 0, dotted: 0, shadowed: 0, parens: 0, twice: 0, eager: 0 };
    for (let i = 0; i < 5000; i++) {
      const text = modelsTable(next);
      const headerRow = next() < 0.2 ? Math.floor(next() * 2) : undefined;
      readTablesEagerly(true);
      const eager = flattenTable(text, ',', headerRow);
      readTablesEagerly(false);
      // Half of them as a table of more cells than are kept is read
      setRecentTermCells(i % 2 ? 0 : undefined);
      const lazy = flattenTable(text, ',', headerRow);
      const keys = [...MODEL_KEYS, ...[...eager.values.keys(), ...eager.rows.keys()].flatMap(key => [key, key + '.x', key.replace(/\.[^.]*$/, '')])];
      const more = (flat: FlatValues) => ({ look: lookups(flat, keys), columns: lazy.lazy && [...lazy.lazy === flat.lazy ? flat.lazy!.columns : new Set([...flat.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
      expect({ text, headerRow, ...snapshot(lazy), ...more(lazy) }).toEqual({ text, headerRow, ...snapshot(eager), ...more(eager) });
      if (!lazy.lazy) counts.eager++;
      if (!isModels(lazy)) continue;
      counts.models++;
      const names = [...lazy.lazy!.models!.keys()];
      // One object each, and a cell's value its key's too
      for (const key of names) expect(lazy.values.get(key)).toBe(lazy.values.get(key));
      if (names.some(key => !key.includes('.'))) counts.one++;
      if (/^(?:Table 1\n)?,part/.test(text)) counts.numbered++;
      if (names.some(key => key.startsWith('x.sq.'))) counts.dotted++;
      if (/estimates,(?:gof|1),/.test(text)) counts.shadowed++;
      if ([...lazy.values].some(([key, field]) => field.alias && /\((?:0\.03|1\.5)\)/.test(text) && key.includes('std.error') && field.value.kind === 'number')) counts.parens++;
      if ([...lazy.rows.values()].some(row => [...row.fields.values()].some(field => field.duplicate))) counts.twice++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { models: 3500, one: 900, numbered: 850, dotted: 1100, shadowed: 2500, parens: 900, twice: 480, eager: 450 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  test('gives a cell\'s value one object, by its address and its keys, as the eager reader does', () => {
    for (const eager of [true, false]) {
      readTablesEagerly(eager);
      const read = flattenTable('part,term,statistic,m,n\nestimates,x,estimate,1,2\nestimates,x,std.error,(0.1),3\n', ',');
      expect(!read.lazy).toBe(eager);
      const value = read.cells!.get('D2')!.value;
      expect([read.values.get('x.m')!.value, read.values.get('x.m.estimate')!.value, read.rows.get('x')!.fields.get('m')!.value].every(own => own === value)).toBe(true);
      expect(read.values.get('x.m.std.error')!.value).toEqual({ kind: 'number', text: '0.1' });
    }
  });

  test('beside other files is the eager reader\'s, on 2500 random sets', () => {
    const next = random(20271341);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { sets: 0, two: 0, differ: 0, rows: 0, shadowed: 0, given: 0, late: 0 };
    for (let i = 0; i < 2500; i++) {
      const files: Record<string, string> = {};
      const listed: string[] = [];
      let was = '', models = 0;
      for (let f = 0, n = 2 + Math.floor(next() * 2); f < n; f++) {
        const kind = pick(['models', 'models', 'csv', 'json']);
        const text = kind === 'json' ? JSON.stringify(pick([{ x: { '(1)': 1, estimate: 2 }, R2: 0.5 }, { x: 3, 'x.(1)': 4, estimates: { term: 'x' } }, { 'x.sq': { m0: 1, OLS1: { estimate: 2 } } }, { x: { m0: { estimate: 5 }, '(1)': { estimate: 1, 'std.error': 0.03 } } }]))
          : kind === 'csv' ? 'id,(1),m0,estimate\n' + ['x', 'x.sq', 'R2', 'age', 'estimates'].filter(() => next() < 0.6).map(id => id + ',1,' + pick(['1', '2']) + ',0.25\n').join('')
          : was && next() < 0.5 ? was.replace(/\b1\b(?=[,\n])/g, digit => (next() < 0.4 ? '7' : digit)) : modelsTable(next);
        if (kind === 'models') was = text;
        const name = 'f' + f + (kind === 'json' ? '.json' : '.csv');
        if (kind === 'models' && isModels(flattenTable(text, ','))) models++;
        files['/p/' + name] = text;
        listed.push(name + (next() < 0.2 ? ' prefix=' + pick(['x', 'm']) : ''));
      }
      const read = studyDocument(files, listed);
      const look = (path: string) => { const set = read(path); return { ...orderedSnapshot(set, MODEL_KEYS), entries: entryLookups(set, [...set.values.keys(), ...MODEL_KEYS]) }; };
      readTablesEagerly(true);
      const eager = look('/p/eager' + i + '.md');
      readTablesEagerly(false);
      setRecentTermCells(i % 2 ? 0 : undefined);
      const lazy = look('/p/lazy' + i + '.md');
      expect({ files, listed, ...lazy }).toEqual({ files, listed, ...eager });
      if (!models) continue;
      counts.sets++;
      if (models > 1) counts.two++;
      if (lazy.conflicts.some(([, message]) => /^Value .* but /.test(message))) counts.differ++;
      if (lazy.conflicts.some(([, message]) => /^Row .* is given by /.test(message))) counts.rows++;
      if (lazy.shadowed.length) counts.shadowed++;
      if (lazy.warnings.some(warning => / is already given by /.test(warning))) counts.given++;
      if (lazy.entries.some(([key, , value, , , entry]) => key === 'x._1_' && Array.isArray(entry) && entry[2] === '' && value === 'number:1')) counts.late++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { sets: 1600, two: 620, differ: 450, rows: 650, shadowed: 200, given: 500, late: 430 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);
});

/** A Stata matrix, as putexcel writes one: equations over their variables in
 *  two header rows, some of each given twice, a variable a heading, an
 *  interval's over two columns, or not quite one, its rows statistics' */
function matrixTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const columns = 2 + Math.floor(next() * 6);
  const colons = next() < 0.1;
  const equations = Array.from({ length: columns }, () => pick(colons ? ['m:1', 'm:1', 'm:2'] : ['eq1', 'eq1', 'eq2', 'eq2', 'x', '1.foreign', 'a b', next() < 0.1 ? '' : 'eq1']));
  const variables = Array.from({ length: columns }, () => pick(['x', 'x', 'y', '1.foreign', '2.foreign', '_cons', 'eq1', 'a b', 'a_b', 'c:d', '95% CI', 'interval', 'conf', next() < 0.05 ? '' : 'z']));
  // A column past the headings, now and then with a variable's name
  const past = next() < 0.25;
  if (past && next() < 0.5) variables[columns - 1] = '95% CI';
  const value = () => pick(['1', '0.5', '-2.25', '.', '', '3', 'abc']);
  const keys = ['b', 'se', 'z', 'pvalue', 'll', 'ul', 'df', 'B', 't', next() < 0.05 ? 'n' : 'crit'];
  const rows = Array.from({ length: 1 + Math.floor(next() * 5) }, () => [next() < 0.1 ? '' : pick(keys), ...Array.from({ length: columns + (past ? 1 : next() < 0.05 ? -1 : 0) }, value)]);
  const lines = [[pick(['', '', 'parm']), ...equations], [next() < 0.04 ? 'k' : '', ...variables, ...(past && next() < 0.5 ? [pick(['', 'x', 'y', 'w'])] : [])], ...rows];
  if (next() < 0.1) lines.unshift(['Table 1']);
  return lines.map(row => row.join(',')).join('\n') + '\n';
}

/** Whether the lazy reader read two header rows */
const isMatrix = (flat: FlatValues) => !!flat.lazy?.valueKeys && [...flat.values].some(([, field]) => field.alias === 'format' && !/^_[A-Z]+$/.test(field.name!));

const MATRIX_KEYS = ['b.x', 'b.y', 'b.1.foreign', 'se.1.foreign', 'b.eq1', 'eq1.x', 'eq1.1.foreign', 'x', 'y', 'b', 'se', 'b._C', 'b.a_b', 'b.c_d', 'll._D', 'b.1', 'eq2._cons'];

describe('a Stata matrix\'s equations and variables in two header rows', () => {
  test('are read lazily as the eager reader reads them, on 5000 random tables', () => {
    const next = random(20271330);
    const counts = { matrix: 0, repeated: 0, sameVariable: 0, heading: 0, beyond: 0, columnRows: 0, conflicts: 0 };
    for (let i = 0; i < 5000; i++) {
      const text = matrixTable(next);
      const headerRow = next() < 0.2 ? Math.floor(next() * 3) : undefined;
      readTablesEagerly(true);
      const eager = flattenTable(text, ',', headerRow);
      readTablesEagerly(false);
      const lazy = flattenTable(text, ',', headerRow);
      const keys = [...MATRIX_KEYS, ...eager.values.keys()];
      expect({ text, headerRow, ...snapshot(lazy), look: lookups(lazy, keys), columns: lazy.lazy && [...lazy.lazy.columns].sort() }).toEqual({ text, headerRow, ...snapshot(eager), look: lookups(eager, keys), columns: lazy.lazy && [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
      if (!isMatrix(lazy)) continue;
      counts.matrix++;
      if (lazy.warnings.some(warning => warning.includes('given twice'))) counts.repeated++;
      const names = [...lazy.values].filter(([, field]) => field.alias).map(([, field]) => field.name!);
      if ([...lazy.rows.values()].some(row => [...row.fields].some(([name, field]) => field.duplicate && names.includes(name)))) counts.sameVariable++;
      if (/^(?:Table 1\n)?[^\n]*\bx\b[^\n]*\n[^\n]*\bx\b/.test(text)) counts.heading++;
      if ([...lazy.cells!.values()].some(field => field.span)) counts.beyond++;
      if ([...lazy.rows].some(([key, row]) => row.column && key.includes('.'))) counts.columnRows++;
      if (lazy.conflicts) counts.conflicts++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { matrix: 2700, repeated: 2700, sameVariable: 1300, heading: 550, beyond: 350, columnRows: 2700, conflicts: 700 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  test('in a workbook and beside other files are the eager reader\'s, on 1500 random sets', () => {
    const next = random(20271331);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { sets: 0, differ: 0, rows: 0, books: 0, shadowed: 0 };
    for (let i = 0; i < 1500; i++) {
      const files: Record<string, Uint8Array> = {};
      const listed: string[] = [];
      let was = '', matrices = 0;
      for (let f = 0, n = 1 + Math.floor(next() * 3); f < n; f++) {
        const kind = pick(['csv', 'csv', 'xlsx', 'json']);
        const text = was && next() < 0.5 ? was.replace(/\b[13]\b(?=[,\n])/g, digit => (next() < 0.3 ? '7' : digit)) : matrixTable(next);
        if (kind !== 'json') was = text;
        const rows = text.trimEnd().split('\n').map(line => line.split(','));
        const bytes = kind === 'csv' ? new TextEncoder().encode(text) : kind === 'json'
          ? new TextEncoder().encode(JSON.stringify(pick([{ b: { x: 1, y: 2, '1': { foreign: 3 } }, eq1: { x: { b: 1 } } }, { 'b.x': 1, 'se.1.foreign': 2 }, { b: { eq1: 1, '1.foreign': 0.5 } }, { b: { '1': { foreign: { v: 1 } } }, se: { x: { v: 1 }, '1': 2 } }])))
          : panelBook(next, next() < 0.7 ? [['S', rows]] : [['S', rows], [pick(['b', 'T']), matrixTable(next).trimEnd().split('\n').map(line => line.split(','))]]);
        const flat = (kind === 'csv' ? flattenTable(text, ',') : kind === 'xlsx' ? flattenWorkbook(bytes.slice()) : { values: new Map() }) as FlatValues;
        if (flat.lazy && isMatrix(flat)) matrices++;
        if (kind === 'xlsx' && flat.lazy && isMatrix(flat)) counts.books++;
        files['/p/f' + f + '.' + kind] = bytes;
        listed.push('f' + f + '.' + kind + (next() < 0.2 ? ' prefix=' + pick(['b', 'eq1', 'm']) : ''));
      }
      const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => files[file]?.slice() ?? null };
      const keys = [...MATRIX_KEYS, 'S.b.x', 'm.b.x', 'b.b.x'];
      const read = (path: string) => { const set = readValues(markdown, path, resolver); return { ...orderedSnapshot(set, keys), entries: entryLookups(set, keys) }; };
      readTablesEagerly(true);
      const eager = read('/p/eager' + i + '.md');
      readTablesEagerly(false);
      const lazy = read('/p/lazy' + i + '.md');
      expect({ markdown, files: Object.values(files).map(bytes => new TextDecoder().decode(bytes).slice(0, 2000)), ...lazy }).toEqual({ markdown, files: Object.values(files).map(bytes => new TextDecoder().decode(bytes).slice(0, 2000)), ...eager });
      if (!matrices) continue;
      counts.sets++;
      if (lazy.conflicts.some(([, message]) => /^Value .* but /.test(message))) counts.differ++;
      if (lazy.conflicts.some(([, message]) => /^Row .* is given by /.test(message))) counts.rows++;
      if (lazy.shadowed.length) counts.shadowed++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { sets: 900, differ: 230, rows: 230, books: 480, shadowed: 15 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);
});

const DOTTED_KEYS = ['1.foreign', '2.foreign', '1', 'foreign', 'a', 'a.b', 'a.b.c', 'b', 'a._C', 'a._D', 'a._E', 'x', 'x.std', 'std', '0.v1', '', 'a.b'];
/** Headings with dots, as broom's, and those a dotted key meets */
const DOTTED_NAMES = ['estimate', 'std.error', 'std', 'error', 'p.value', 'conf.low', 'b', 'c', 'b.c', 'foreign.estimate', 'error.x', '_C', 'b._C', 'b._D', 'b._E', '', 'n'];

function dottedTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const names: string[] = [];
  for (let s = 1 + Math.floor(next() * 3); s > 0; s--) names.push(...(next() < 0.35 ? pick(SPANS) : [pick(DOTTED_NAMES)]));
  if (next() < 0.2) names.push(pick(['95% CI', 'conf']));
  const lines = [[pick(['term', '', 'id']), ...names].join(',')];
  const rows = 1 + Math.floor(next() * 8);
  for (let r = 0; r < rows; r++) {
    const width = Math.max(0, names.length + pick([-1, 0, 0, 0, 1]));
    lines.push([pick(DOTTED_KEYS), ...Array.from({ length: width }, () => pick(SPAN_VALUES))].join(','));
  }
  return lines.join('\n') + '\n';
}

/** Whether a table's warnings tell of a key two rows of different keys
 *  give, as row `a`'s column `b.c` and row `a.b`'s column `c` do */
function collides(text: string, flat: FlatValues): boolean {
  const lines = text.split(/\r?\n/);
  return [...flat.warnings, ...(flat.conflicts ?? new Map()).values()].some(warning => {
    const at = / at lines (\d+) and (\d+)/.exec(warning);
    return !!at && warning.startsWith('Value') && keyName(lines[Number(at[1]) - 1].split(',')[0].trim()) !== keyName(lines[Number(at[2]) - 1].split(',')[0].trim());
  });
}

describe('a table whose keys have dots', () => {
  test('is read lazily as the eager reader reads it, beside a format alias or a heading with a dot, and where two cells give one key, on 4000 random tables', () => {
    const next = random(20261231);
    const counts = { alias: 0, dottedColumns: 0, collide: 0, collideLazily: 0 };
    for (let i = 0; i < 4000; i++) {
      const text = dottedTable(next);
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        const probes = [...eager.values.keys(), ...eager.rows.keys(), ...DOTTED_KEYS.flatMap(row => [row, ...DOTTED_NAMES.map(name => row + '.' + keyName(name)), row + '._C', row + '._D', row + '._E', row + '._F'])];
        expect({ text, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ text, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ text, headerRow, lookups: lookups(read, probes) }).toEqual({ text, headerRow, lookups: lookups(eager, probes) });
        if (!read.lazy) {
          counts.collide++;
          continue;
        }
        if (collides(text, read)) counts.collideLazily++;
        const dotted = [...read.rows.keys()].some(key => key.includes('.'));
        if (dotted && [...read.values.values()].some(field => field.alias)) counts.alias++;
        if (dotted && [...read.lazy.columns].some(name => name.includes('.'))) counts.dottedColumns++;
      }
    }
    // Enough of each read lazily, keys that collide among them, and of keys
    // that collide eagerly, beside a format alias or a key given twice
    expect(counts.alias).toBeGreaterThan(2500);
    expect(counts.dottedColumns).toBeGreaterThan(3500);
    expect(counts.collideLazily).toBeGreaterThan(25);
    expect(counts.collide).toBeGreaterThan(10);
  }, 120_000);
});

/** A table some of whose cells give one key, as row `r0`'s column
 *  `value` and row `r0.value` alone, of one column, or row `a`'s column
 *  `b.c` and row `a.b`'s column `c`; a key given twice at times */
function collidingTable(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const names = next() < 0.4 ? ['value'] : [...new Set([...(next() < 0.7 ? ['b.c', 'c'] : []), ...Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(['b.c', 'c', 'b', 'estimate', 'x.y', 'y', 'c.d', 'b.c.d', 'value']))])];
  // A heading given twice now and then, as two models' side by side
  if (next() < 0.3) names.push(pick(names));
  const lines = [[pick(['id', 'term', '']), ...names].join(',')];
  const pool = ['a', 'a.b', 'a.b.c', 'a.x', 'x', 'r0', 'r0.value', 'r1', 'r1.value', 'k', 'k.b', 'a.value', 'b', ''];
  const keys: string[] = [];
  for (let r = 1 + Math.floor(next() * 6); r > 0; r--) {
    // A key and a key it starts, as `a` and `a.b`, in either order
    if (next() < 0.5) {
      const base = pick(['a', 'r0', 'k', 'a.b']);
      const pair = [base, base + '.' + pick(['b', 'value', 'b.c', 'c', 'x'])];
      keys.push(...(next() < 0.7 ? pair : pair.reverse()));
    } else keys.push(pick(pool));
  }
  // Or a long table's measures, as `bp`, `bp.mean` and `weight`, given
  // again for each participant, every row of them
  const cycle = next() < 0.15;
  if (cycle) {
    const base = pick(['a', 'r0', 'k']);
    keys.splice(0, keys.length, ...Array.from({ length: 2 + Math.floor(next() * 2) }, () => [base, base + '.' + pick(names), pick(['x', 'b', ''])]).flat());
  }
  const used = new Set<string>();
  for (const key of keys) {
    if (cycle) {
      lines.push([key, ...names.map(() => pick(['1', '2', '1']))].join(','));
      continue;
    }
    // A key given twice now and then, as a long table's measure is
    if (used.has(key) && next() < 0.6) continue;
    used.add(key);
    const width = Math.max(0, names.length + pick([-1, 0, 0, 0, 0, 1]));
    lines.push([key, ...Array.from({ length: width }, () => pick(['1', '2', '0.5', 'abc', '', '1', '1']))].join(','));
  }
  return lines.join('\n') + '\n';
}

describe('a table two of whose cells give one key', () => {
  test('is read lazily as the eager reader reads it, the first kept and the rest warned of, on 4000 random tables', () => {
    const next = random(20270203);
    const counts = { lazy: 0, collide: 0, single: 0, differ: 0, repeatedKey: 0, laterRow: 0, repeatedHeading: 0, eager: 0 };
    for (let i = 0; i < 4000; i++) {
      const text = collidingTable(next);
      // Its rows' keys, and its headings, of which one may be given twice
      const rowKeys = text.trimEnd().split('\n').slice(1).map(line => line.split(',')[0].trim()).filter(Boolean).map(keyName);
      const headings = text.split('\n')[0].split(',').slice(1).map(name => keyName(name.trim()));
      for (const headerRow of [undefined, 0, -2]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        const probes = [...eager.values.keys(), ...eager.rows.keys(), 'a.b.c', 'a.b.c.d', 'r0.value', 'r1.value', 'a.value', 'k.b', 'a.b.c.d.x', 'a.x.y', 'r0.value.value'];
        expect({ text, headerRow, ...snapshot(read), sizes: [read.values.size, read.rows.size] }).toEqual({ text, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ text, headerRow, lookups: lookups(read, probes), peeked: probes.map(key => read.lazy?.peekValue?.(key) ?? eager.values.get(key)?.value) })
          .toEqual({ text, headerRow, lookups: lookups(eager, probes), peeked: probes.map(key => eager.values.get(key)?.value) });
        if (!read.lazy) {
          counts.eager++;
          continue;
        }
        counts.lazy++;
        if (!collides(text, read)) continue;
        counts.collide++;
        if (text.startsWith('id,value\n') || /^\w*,value\n/.test(text)) counts.single++;
        if (read.conflicts && [...read.conflicts.values()].some(message => message.startsWith('Value'))) counts.differ++;
        if (headerRow !== -2 && new Set(rowKeys).size < rowKeys.length) counts.repeatedKey++;
        // A key's later row compared with another key's cell, the first of
        // a key they give, as eager compares it, not its own first row's
        const lines = text.split('\n');
        const keyAt = (line: number) => keyName(lines[line - 1].split(',')[0].trim());
        if ([...read.warnings, ...(read.conflicts ?? new Map()).values()].some(warning => {
          const at = / at lines (\d+) and (\d+)/.exec(warning);
          return !!at && keyAt(Number(at[1])) !== keyAt(Number(at[2])) && lines.slice(1, Number(at[2]) - 1).some(line => keyName(line.split(',')[0].trim()) === keyAt(Number(at[2])));
        })) counts.laterRow++;
        if (headerRow !== -2 && new Set(headings).size < headings.length) counts.repeatedHeading++;
      }
    }
    // Enough of them read lazily, one-column tables and others, their
    // values the same and not, a key given twice, as a long table's
    // measure, and a heading given twice, as two models side by side;
    // none eagerly, as no format alias is among them
    expect(counts.collide).toBeGreaterThan(2000);
    expect(counts.single).toBeGreaterThan(800);
    expect(counts.differ).toBeGreaterThan(1500);
    expect(counts.repeatedKey).toBeGreaterThan(900);
    expect(counts.laterRow).toBeGreaterThan(300);
    expect(counts.repeatedHeading).toBeGreaterThan(300);
    expect(counts.eager).toBe(0);
  }, 120_000);
});

describe('a document\'s values from tables read by column too, with dotted keys or with no header', () => {
  test('agree with the eager reader\'s, its rows compared with another file\'s and its formats shown', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const next = random(20270101);
    const counts = { lazy: 0, statistic: 0, dotted: 0, none: 0, colliding: 0 };
    const probeKeys = [...DOTTED_KEYS.flatMap(row => [row, ...DOTTED_NAMES.map(name => row + '.' + keyName(name)), row + '._C', row + '._D', row + '._E', row + '._F', row + '.1', row + '.2']),
      'x', 'y', 'eq1.x', 'eq2.x', 'b', 'se', 'x0', 'x1', 't', 'x0.b', 'b.x0', '1', '2', '_C', '_E', 'r0', 'r0.value', 'r0.value.value', 'k.b', 'k.b.c', 'a.b.c.c', 'a.value', 'a.b.b.c'];
    const body = ['a', 'x0', '1.foreign', 'a.b', 'x', 't'].flatMap(key => ['apa-ci', 'est-ci'].map(format => '{{< var ' + key + ' format=' + format + ' >}}'))
      .concat(['{{< var a._C >}}', '{{< var a.b._C >}}', '{{< var x0.b >}}', '{{< var b.x0 >}}', '{{< var 1.foreign.std_error >}}', '{{< var a.1 >}}', '{{< var r0.value >}}', '{{< var a.b.c >}}', '{{< var k.b.c >}}']).join('\n\n');
    for (let i = 0; i < 800; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const kind = pick(['statistic', 'dotted', 'none', 'colliding'] as const);
      const files: Record<string, string> = {
        '/p/r.csv': kind === 'statistic' ? statisticTable(next) : kind === 'dotted' ? dottedTable(next) : kind === 'colliding' ? collidingTable(next) : table(next),
        // Another file of some of the same rows and columns
        '/p/t.csv': next() < 0.5 ? dottedTable(next) : pick(['id,estimate,std.error\na,1,0.5\n1.foreign,1,2\n', 'id,b,se\nx0,1,2\nt,3,4\n', 'parm,x,y\nb,1,2\nse,3,4\n']),
        '/p/j.json': JSON.stringify(pick([{ a: { estimate: 1, _C: 0.5 } }, { x0: 5 }, [{ term: '1.foreign', estimate: 2 }, { term: 'a', estimate: 3 }]])),
      };
      const header = kind === 'none' ? ' header-row=none' : '';
      readTablesEagerly(false);
      const own = flattenTable(files['/p/r.csv'], ',', kind === 'none' ? -2 : undefined);
      if (own.lazy && (kind !== 'colliding' || collides(files['/p/r.csv'], own))) {
        counts.lazy++;
        counts[kind]++;
      }
      const option = () => pick(['', '', ' prefix=m', ' est=estimate', ' level=90', ' digits=1']);
      const listed = ['r.csv' + header + option(), 't.csv' + option(), 'j.json' + option()];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n\n' + body + '\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
      const keys = [...probeKeys, ...probeKeys.map(key => 'm.' + key)];
      const read = (eager: boolean) => {
        readTablesEagerly(eager);
        const set = readValues(markdown, '/p/' + (eager ? 'eager' : 'lazy') + i + '.md', resolver);
        return {
          ...orderedSnapshot(set, keys),
          size: [set.values.size, set.sources.size, set.rows.size],
          entries: entryLookups(set, keys),
          shown: resolvedMarkdown(markdown, set),
        };
      };
      const eager = read(true);
      expect({ files, markdown, ...read(false) }).toEqual({ files, markdown, ...eager });
    }
    // Enough of each kind read lazily to test it at all
    expect(counts.statistic).toBeGreaterThan(120);
    expect(counts.dotted).toBeGreaterThan(150);
    expect(counts.none).toBeGreaterThan(80);
    expect(counts.colliding).toBeGreaterThan(35);
  }, 120_000);
});

/** Sheets' names, some of which give one key, as `A B` and `A_B`, start
 *  as another's, as `Model` and `Model.1`, or as a key, as `r1` */
const SHEET_NAMES = ['Results', 'Sheet 2', 'A B', 'A_B', 'Model', 'Model.1', 'S', 'r1', 'data'];
/** A workbook cell: a number in a format, as Excel shows it, a date, a
 *  formula's cached value, a string that looks like a number, a boolean */
function workbookCell(next: () => number): XLSX.CellObject | undefined {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const number = pick([1, 0.5, -2.25, 0.497, 1250, 0.03, 12345.678, 3, 0, 1e-5]);
  switch (pick(['number', 'number', 'format', 'date', 'formula', 'text', 'numeric text', 'boolean', 'blank', 'key'])) {
    case 'number': return { t: 'n', v: number };
    case 'format': return { t: 'n', v: number, z: pick(['0.00', '0.0%', '0.00E+00', '"$"#,##0.00', '000', '#,##0', '0.000;(0.000)']) };
    case 'date': return { t: 'n', v: 43862 + Math.floor(next() * 400), z: pick(['m/d/yy', 'yyyy-mm-dd']) };
    case 'formula': return { t: 'n', v: number, f: 'B1*2' };
    case 'text': return { t: 's', v: pick(['abc', 'NA', ' 3 ', '(0.030)', 'a,b', 'x y']) };
    case 'numeric text': return { t: 's', v: pick(['1.50', '0.5', '-2', '1e3']) };
    case 'boolean': return { t: 'b', v: next() < 0.5 };
    case 'key': return { t: 's', v: pick(['f', 'm', 'a.b', 'x']) };
    default: return undefined;
  }
}

/** A random sheet's cells, a table's and any titles above it, its keys in
 *  a column other than A at times, as a table pasted right of a margin,
 *  rows given twice, blank or with dots, and rows with no cell between;
 *  or, `plain`, its keys k0, k1 and on, at times one given again, as a
 *  panel's id, or one with a dot or a statistic's name, as `b`, and its
 *  headings once, but at times an interval's spanning two columns or one
 *  given twice */
function sheetCells(next: () => number, plain = false): Map<string, XLSX.CellObject> {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const cells = new Map<string, XLSX.CellObject>();
  const set = (r: number, c: number, cell: XLSX.CellObject | undefined) => {
    if (cell) cells.set(XLSX.utils.encode_cell({ r, c }), cell);
  };
  if (next() < 0.08) return cells;
  const key = pick([0, 0, 0, 1, 2]);
  let r = 0;
  // A title, in the table's first column or left of it, and a blank row
  // A title, in the table's first column or left of it, a note below it,
  // and blank rows between
  if (next() < 0.3) {
    const at = Math.max(0, key - pick([0, 0, 1]));
    set(r++, at, { t: 's', v: 'Table ' + r });
    if (next() < 0.5) r++;
    if (next() < 0.4) {
      set(r++, at, { t: 's', v: 'Note' });
      if (next() < 0.5) r++;
    }
  }
  // Or a table two of whose cells give one key, as row `r0`'s column
  // `value` and row `r0.value` alone, or row `a`'s column `b.c` and row
  // `a.b`'s column `c`
  const colliding = !plain && next() < 0.25;
  const names = plain ? [...['estimate', 'se', 'n', 'c1', 'c2', 'value', '2019', ''].filter(() => next() < 0.5), ...(next() < 0.1 ? ['95% CI', ''] : []), ...(next() < 0.1 ? ['n'] : [])] : colliding ? pick([['value'], ['b.c', 'c'], ['b.c', 'c', 'n']]) : Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(['estimate', 'se', 'n', 'c1', 'c2', 'value', 'p.value', '95% CI', '', 'x', '2019', 'a.b', 'b', 'b.c', 'c']));
  const columns = names.length;
  const pairs = colliding ? ['r0', 'r0.value', 'a.b', 'a', 'x', 'k.b', 'k'].filter(() => next() < 0.7) : [];
  set(r, key, next() < 0.85 ? { t: 's', v: pick(['term', 'id', 'parm']) } : undefined);
  names.forEach((name, c) => set(r, key + 1 + c, name ? { t: 's', v: name } : undefined));
  r++;
  const rows = colliding ? pairs.length : 1 + Math.floor(next() * 9);
  const micro = next() < 0.3;
  // The keys of a plain sheet other than k0, k1 and on, each given once
  const special = ['b', 'se', 'a.b', 'k.1'];
  for (let i = 0; i < rows; i++) {
    if (next() < 0.1) r++;
    const id = plain ? (next() < 0.1 ? '' : next() < 0.05 && special.length ? special.splice(Math.floor(next() * special.length), 1)[0] : 'k' + (next() < 0.15 ? Math.floor(next() * i) : i)) : colliding ? pairs[i] : micro ? pick(['f', 'm', '', '1', 'a.b', 'a']) : pick(['age', 'sex', 'x', 'r1', 'r2', 'r1.value', 'a.b', 'a', 'a', 'a.b', 'Model', 'Model.k1', 'S.x', '', 'k' + i, 'k' + i, 'k' + i]);
    if (id) set(r, key, next() < 0.15 ? { t: 'n', v: i + 1 } : { t: 's', v: id });
    const width = columns + pick([-1, 0, 0, 0, 1]);
    for (let c = 0; c < width; c++) set(r, key + 1 + c, workbookCell(next));
    r++;
  }
  return cells;
}

function randomWorkbook(next: () => number, plain = false): { bytes: Uint8Array; names: string[] } {
  const book = XLSX.utils.book_new();
  const names: string[] = [];
  for (let s = 1 + Math.floor(next() * 3); s > 0; s--) {
    let name = SHEET_NAMES[Math.floor(next() * SHEET_NAMES.length)];
    while (names.includes(name)) name += '2';
    names.push(name);
    const sheet: XLSX.WorkSheet = {};
    const cells = sheetCells(next, plain);
    let last = { r: 0, c: 0 };
    for (const [address, cell] of cells) {
      sheet[address] = cell;
      const at = XLSX.utils.decode_cell(address);
      last = { r: Math.max(last.r, at.r), c: Math.max(last.c, at.c) };
    }
    if (cells.size) sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: last });
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  return { bytes: new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), names };
}

/** How many of a workbook's warnings tell of a key two rows of different
 *  keys give, by their cells, as `Results!C3` and `Results!D5`: the first
 *  rows of two keys, as a later row of a key gives no row of its own */
function sheetCollisions(flat: FlatValues): number {
  const rowOf = (cell: string) => cell.replace(/[A-Z]+(\d+)$/, '$1');
  // Each row's key by its sheet and row, the first listed of its keys
  const keyAt = new Map<string, string>();
  for (const [key, row] of flat.rows) if (row.cell && !row.column && !keyAt.has(rowOf(row.cell))) keyAt.set(rowOf(row.cell), key);
  let n = 0;
  for (const warning of [...flat.warnings, ...(flat.conflicts ?? new Map()).values()]) {
    const at = /^Value `[^`]*` is given twice, at (\S+) and (\S+?)[,;]/.exec(warning);
    const a = at && keyAt.get(rowOf(at[1])), b = at && keyAt.get(rowOf(at[2]));
    if (a && b && a !== b) n++;
  }
  return n;
}

/** A workbook's values read lazily and eagerly, each from its own bytes,
 *  as each read is cached by them */
function bothWorkbooks(bytes: Uint8Array, headerRow: number | undefined) {
  readTablesEagerly(true);
  const eager = flattenWorkbook(bytes.slice(), headerRow);
  readTablesEagerly(false);
  const lazy = flattenWorkbook(bytes.slice(), headerRow);
  if ('error' in eager || 'error' in lazy) throw new Error('unread');
  return { eager, lazy };
}

/** That a workbook's values read lazily are those read eagerly: its
 *  values, rows, warnings, lookups of keys it has and doesn't, cells, and,
 *  read lazily, its rows' fields' names */
function expectSameWorkbook(eager: FlatValues, lazy: FlatValues, names: string[], headerRow: number | undefined) {
  const probes = [...eager.values.keys(), ...eager.rows.keys(), ...[...eager.values.keys()].map(key => key + '.x'), 'age', 'a.b', 'Model.age', 'r1.c1', '_C', ...names.map(name => keyName(name) + '.k1')];
  const cellProbes = [...(eager.cells ?? new Map()).keys(), 'A1', 'B2', 'C3', 'Z9', ...names.map(name => keyName(name) + '.B2')];
  expect({ names, headerRow, ...snapshot(lazy), sizes: [lazy.values.size, lazy.rows.size] }).toEqual({ names, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
  expect({ names, headerRow, lookups: lookups(lazy, probes) }).toEqual({ names, headerRow, lookups: lookups(eager, probes) });
  const cellsOf = (flat: FlatValues) => cellProbes.map(key => [key, flat.cells!.has(key), JSON.stringify(flat.cells!.get(key) ?? null)]);
  expect({ names, headerRow, cells: cellsOf(lazy), order: [...lazy.cells!.keys()] }).toEqual({ names, headerRow, cells: cellsOf(eager), order: [...eager.cells!.keys()] });
  const rowsOf = (flat: FlatValues) => [...flat.rows].map(([key, row]) => [key, row.cell ?? '', row.line]);
  expect({ names, headerRow, rows: rowsOf(lazy) }).toEqual({ names, headerRow, rows: rowsOf(eager) });
  if (lazy.lazy) expect({ names, headerRow, columns: [...lazy.lazy.columns].sort() }).toEqual({ names, headerRow, columns: [...new Set([...eager.rows.values()].flatMap(row => [...row.fields.keys()]))].sort() });
}

describe('the lazy reader of a workbook', () => {
  test('agrees with the eager one on 2500 random workbooks, of several sheets, keys right of column A, rows given twice and titles', () => {
    const next = random(20270201);
    const counts = { lazy: 0, eager: 0, keyColumn: 0, repeated: 0, sheets: 0, header: 0, meets: 0, collide: 0, collideSheets: 0, alike: 0, across: 0 };
    for (let i = 0; i < 2500; i++) {
      const { bytes, names } = randomWorkbook(next);
      for (const headerRow of [undefined, 0, 1, 2, -2]) {
        const { eager, lazy } = bothWorkbooks(bytes, headerRow);
        expectSameWorkbook(eager, lazy, names, headerRow);
        if (!lazy.lazy) {
          counts.eager++;
          continue;
        }
        counts.lazy++;
        if ([...lazy.rows.values()].some(row => row.cell && !/![A]\d+$/.test(row.cell) && !row.column)) counts.keyColumn++;
        if (lazy.warnings.some(warning => warning.includes('given twice'))) counts.repeated++;
        if (new Set([...lazy.values.keys()].map(key => key.split('.')[0]).filter(top => names.some(name => keyName(name) === top))).size > 1) counts.sheets++;
        if (headerRow !== undefined && headerRow >= 0) counts.header++;
        // A first sheet's row, without its name, that starts as a sheet's
        // name does
        const first = (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(names[0]) ? names[0] : "'" + names[0].replace(/'/g, "''") + "'") + '!';
        if ([...lazy.rows].some(([key, row]) => row.cell?.startsWith(first) && !key.startsWith(keyName(names[0]) + '.') && names.some(name => key.split('.')[0] === keyName(name)))) counts.meets++;
        // A key two rows of different keys give, warned of by its cells
        const collisions = sheetCollisions(lazy);
        if (collisions) counts.collide++;
        if (collisions > 1) counts.collideSheets++;
        // Two sheets' names that start alike, as `Model` and `Model.1`
        if (new Set(names.map(name => keyName(name).split('.')[0])).size < names.length) counts.alike++;
        // A key two sheets give, or the first without its name and a
        // sheet, warned of by their cells
        if ([...lazy.warnings, ...(lazy.conflicts ?? new Map()).values()].some(warning => {
          const at = /given twice, at (\S+)!\S+ and (\S+)!/.exec(warning);
          return at && at[1] !== at[2];
        })) counts.across++;
      }
    }
    // Enough of each kind read lazily to test it at all
    expect(counts.lazy).toBeGreaterThan(9000);
    expect(counts.keyColumn).toBeGreaterThan(500);
    expect(counts.repeated).toBeGreaterThan(500);
    expect(counts.sheets).toBeGreaterThan(1000);
    expect(counts.header).toBeGreaterThan(2000);
    expect(counts.meets).toBeGreaterThan(500);
    // Keys two cells give, warned of by their cells, the first sheet's
    // under its name and without
    expect(counts.collide).toBeGreaterThan(500);
    expect(counts.collideSheets).toBeGreaterThan(400);
    expect(counts.alike).toBeGreaterThan(600);
  }, 240_000);
});

describe('the lazy reader of a workbook two of whose sheets give one key', () => {
  afterEach(() => setWorkbookValues());
  test('agrees with the eager one on 3000 random workbooks of sheets named alike and the first\'s rows named as sheets, some cut short of their values', () => {
    const next = random(20270204);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { lazy: 0, across: 0, differ: 0, rows: 0, three: 0, eager: 0, cut: 0 };
    for (let i = 0; i < 3000; i++) {
      const names: string[] = [];
      for (let n = 2 + Math.floor(next() * 3); n > 0; n--) {
        const name = pick(['S', 'S.2', 'S.2.a', 'M', 'Results']);
        if (!names.includes(name)) names.push(name);
      }
      const json: Record<string, (string | number | null)[][]> = {};
      // A third of them cut short of their values partway through the last
      // sheet, whose keys have no dot, as a table cut short must
      const cut = next() < 0.33;
      let before = 0;
      let last = 0;
      for (const [s, name] of names.entries()) {
        const columns = ['x', 'n', 'value', 'c1'].filter(() => next() < 0.5);
        const plain = cut && s === names.length - 1;
        const keys = (plain ? ['x', 'k1', '2', 'a'] : ['x', 'k1', '2', 'a', 'S.x', 'S.k1', 'S.2.x', 'S.2.a.x', '2.x', '2.a', 'M.k1', 'M.x']).filter(() => next() < 0.4);
        // At times a key given twice or a statistic's, `se`, whose table is
        // read by column too
        if (next() < 0.1 && !plain) keys.push(pick(['se', ...keys]));
        json[name] = [['term', ...columns], ...keys.map(key => [key, ...columns.map(() => pick([1, 2, 2, null]))])];
        if (plain) last = keys.length * columns.length;
        else before += keys.length * columns.length;
      }
      const bytes = workbookOf(JSON.stringify(json));
      setWorkbookValues(cut ? before + Math.floor(next() * last) : undefined);
      const { eager, lazy } = bothWorkbooks(bytes, undefined);
      expectSameWorkbook(eager, lazy, names, undefined);
      if (!lazy.lazy) {
        counts.eager++;
        continue;
      }
      counts.lazy++;
      const told = [...lazy.warnings, ...(lazy.conflicts ?? new Map()).values()].map(warning => /^(Value|Row) `([^`]*)` is given twice, at (\S+)!\S+ and (\S+)!/.exec(warning)).filter(at => at && at[3] !== at[4]);
      if (told.length) counts.across++;
      if (told.some(at => at![0].startsWith('Value') && (lazy.conflicts ?? new Map()).has(at![2]))) counts.differ++;
      if (told.some(at => at![1] === 'Row')) counts.rows++;
      // A key three sources give, as the first sheet's `S.2.x`, sheet S's
      // `2.x` and sheet S.2's `x`
      if (new Set(told.map(at => at![1] + at![2])).size < told.length) counts.three++;
      if (told.length && lazy.warnings.some(warning => warning.includes('values by row and column'))) counts.cut++;
    }
    expect(counts.lazy).toBeGreaterThan(2500);
    expect(counts.across).toBeGreaterThan(500);
    expect(counts.differ).toBeGreaterThan(350);
    expect(counts.rows).toBeGreaterThan(300);
    expect(counts.three).toBeGreaterThan(300);
    // Keys two sources give, warned of, in a workbook cut short
    expect(counts.cut).toBeGreaterThan(80);
  }, 240_000);
});

describe('a workbook whose first sheet has keys of many dots', () => {
  test('is read in time in their length beside a sheet named as their start', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ['r.' + i + '.a'.repeat(16_000), ...Array.from({ length: 10 }, (_, c) => i + c)]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['k', ...Array.from({ length: 10 }, (_, c) => 'c' + c)], ...rows]), 'A');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['k', 'v'], ['x', 1]]), 'r.0');
    const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    const started = performance.now();
    const read = flattenWorkbook(bytes) as FlatValues;
    // Tens of ms, where a look at each of a key's dots takes over 5 s
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(read.lazy).toBeDefined();
    expect(read.values.get('r.0.x.v')?.value).toMatchObject({ text: '1' });
  }, 120_000);
});

describe('the lazy reader of a workbook of more values than are read', () => {
  afterEach(() => setWorkbookValues());
  test('agrees with the eager one on 2000 random workbooks, cut at each place, a row\'s first columns read, the rest of it and later sheets not, keys given again warned of to the cut', () => {
    const next = random(20270203);
    const counts = { cut: 0, partway: 0, later: 0, first: 0, exact: 0, repeated: 0 };
    for (let i = 0; i < 2000; i++) {
      // Most of plain keys, which a cut table must have to be read lazily
      const { bytes, names } = randomWorkbook(next, next() < 0.7);
      for (const headerRow of [undefined, 1, -2]) {
        // Few enough values to cut most workbooks, of up to 45 a sheet
        const most = Math.floor(next() * 40);
        setWorkbookValues(most);
        const { eager, lazy } = bothWorkbooks(bytes, headerRow);
        expectSameWorkbook(eager, lazy, names, headerRow);
        const cut = eager.warnings.includes('The workbook gives more than ' + most + ' values by row and column, so the rest weren\'t read.');
        if (!cut || !lazy.lazy) continue;
        counts.cut++;
        // A row cut short: one whose fields are fewer than another's
        const sizes = [...eager.rows.values()].filter(row => !row.column).map(row => row.fields.size);
        if (sizes.some(size => size < Math.max(...sizes))) counts.partway++;
        // A later sheet with a cell left of its values, none read
        if (names.length > 1 && !names.slice(1).some(name => [...eager.values.keys()].some(key => key.startsWith(keyName(name) + '.')))) counts.later++;
        if (most === 0) counts.first++;
        // A key given again, as a panel's id, warned of to the cut
        if ([...lazy.warnings, ...(lazy.conflicts ?? new Map()).values()].some(warning => warning.includes('given twice'))) counts.repeated++;
      }
      // A budget each sheet's values exactly spend, which isn't over
      setWorkbookValues();
      readTablesEagerly(true);
      const all = flattenWorkbook(bytes.slice());
      readTablesEagerly(false);
      if ('error' in all) continue;
      const total = [...all.rows.values()].filter(row => !row.column).reduce((n, row) => n + row.fields.size, 0);
      setWorkbookValues(total);
      const { eager, lazy } = bothWorkbooks(bytes, undefined);
      expectSameWorkbook(eager, lazy, names, undefined);
      if (lazy.lazy && !eager.warnings.some(warning => warning.includes('values by row and column'))) counts.exact++;
    }
    // Enough of each read lazily to test it at all
    expect(counts.cut).toBeGreaterThan(1500);
    expect(counts.partway).toBeGreaterThan(900);
    expect(counts.later).toBeGreaterThan(600);
    expect(counts.first).toBeGreaterThan(50);
    expect(counts.exact).toBeGreaterThan(1500);
    expect(counts.repeated).toBeGreaterThan(250);
  }, 240_000);
});

/** Sheets named as others' starts and rows, whose keys and headings give one
 *  key in more ways than one: keys with a dot, given again, a statistic's
 *  name, which makes the table one read by column too, or a heading's;
 *  headings with a dot, given twice, or an interval's over two columns, the
 *  second's a format alias; `across`, most of one sheet's keys another's */
function meetingSheets(next: () => number, across = false): Record<string, (string | number | null)[][]> {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const sheets: Record<string, (string | number | null)[][]> = {};
  if (across) {
    const [first, ...others] = pick([['S', 'S.2'], ['S.2', 'S'], ['M', 'S', 'S.2'], ['M', 'S.2', 'S'], ['M', 'a'], ['S', 'S.2', 'S.2.a']]);
    for (const name of [first, ...others]) {
      const start = name === 'M' ? pick(['S.2.', 'S.2.', 'a.']) : name === 'S' ? '2.' : '';
      const names = next() < 0.2 ? ['c'] : [...(next() < 0.25 ? ['95% CI', ''] : []), ...['c', 'b.c', 'n', '2.a', 'S.2.a', 'a'].filter(() => next() < 0.3)];
      if (names.length > 1 && next() < 0.2) names.push(pick(names));
      const keys = Array.from({ length: Math.floor(next() * 6) }, () => (next() < 0.8 ? start : '') + pick(['a', 'a', 'a.b', 'b', 'c', '_C', 'a._C', '2']));
      if (next() < 0.35) keys.splice(Math.floor(next() * keys.length), 0, 'se');
      const width = names.length + (next() < 0.2 ? 1 : 0);
      sheets[name] = [['id', ...names], ...keys.map(key => [key, ...Array.from({ length: width }, () => pick([1, 2, 2, 'abc', null]))])];
    }
    return sheets;
  }
  for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
    const names: string[] = ['c', 'b.c', 'n', 'a.b', 'x'].filter(() => next() < 0.35);
    if (next() < 0.25) names.splice(Math.floor(next() * (names.length + 1)), 0, '95% CI', '');
    if (names.length && next() < 0.25) names.push(pick(names));
    if (next() < 0.12) names.push('95% CI');
    const keys = ['a', 'a.b', 'a.b.c', 'c', 'S.a', '2.a', '2', 'S.2.a', 'p.1', '2.a.b', '2._C'].filter(() => next() < 0.3);
    if (next() < 0.3) keys.splice(Math.floor(next() * keys.length), 0, pick(['b', 'se', 'S.se']));
    for (let again = Math.floor(next() * 3); again > 0 && keys.length; again--) keys.splice(Math.floor(next() * (keys.length + 1)), 0, pick(keys));
    const width = names.length + (next() < 0.3 ? 1 : 0);
    sheets[pick(['S', 'S.2', 'S.2.a', 'M', 'p', 'a'])] = [['id', ...names], ...keys.map(key => [key, ...Array.from({ length: width }, () => pick([1, 2, 2, 'abc', null]))])];
  }
  return sheets;
}

describe('a workbook\'s values, cut at every place', () => {
  afterEach(() => setWorkbookValues());
  test.each([1, 2, 3])('are the eager reader\'s, whatever its keys and headings, on 900 random workbooks (seed %d)', seed => {
    const next = random(20271000 + seed);
    const counts = { cut: 0, whole: 0, dotted: 0, headings: 0, aliases: 0, columns: 0, sheets: 0, partway: 0, across: 0, acrossTwice: 0, columnMeets: 0, rowAfterColumn: 0 };
    for (let i = 0; i < 900; i++) {
      const sheets = meetingSheets(next);
      const bytes = workbookOf(JSON.stringify(sheets));
      const all = Object.values(sheets);
      const total = all.reduce((n, rows) => n + (rows.length - 1) * (rows[0].length - 1), 0);
      for (let most = 0; most <= Math.min(total, 60); most++) {
        // Past a few places, every third, as most are alike
        if (most > 12 && most < total - 1 && (most + i) % 3) continue;
        setWorkbookValues(most);
        const { eager, lazy } = bothWorkbooks(bytes, undefined);
        expect({ sheets, most, ...snapshot(lazy) }).toEqual({ sheets, most, ...snapshot(eager) });
        if (most % 4 === 0) expectSameWorkbook(eager, lazy, Object.keys(sheets), undefined);
        if (!lazy.lazy) continue;
        // A key two sheets give, or a sheet that has more of its own beside it
        const told = [...lazy.warnings, ...(lazy.conflicts ?? new Map()).values()].map(warning => /given twice, at (\S+)!\S+ and (\S+)!/.exec(warning)).filter(at => !!at);
        const across = told.some(at => at[1] !== at[2]);
        if (across) counts.across++;
        if (across && told.some(at => at[1] === at[2])) counts.acrossTwice++;
        const rows = [...lazy.rows.values()];
        if (rows.some(row => row.column) && across) counts.columnMeets++;
        if (most >= total) { counts.whole++; continue; }
        counts.cut++;
        // The sheet it's cut in
        let left = most, at = 0;
        const costOf = (rows: unknown[][]) => (rows.length - 1) * (rows[0].length - 1);
        while (costOf(all[at]) <= left) left -= costOf(all[at++]);
        const [names, ...cells] = all[at] as string[][];
        const width = names.length - 1, read = cells.slice(0, Math.floor(left / width)).map(row => row[0]);
        if (left % width) counts.partway++;
        if (read.some(key => key.includes('.'))) counts.dotted++;
        if (new Set(names.filter(Boolean)).size < names.filter(Boolean).length) counts.headings++;
        if (lazy.lazy.alias && [...lazy.values.keys()].some(key => lazy.lazy!.alias!(key))) counts.aliases++;
        if (rows.some(row => row.column)) counts.columns++;
        if (at > 0) counts.sheets++;
        // A column's row, of a name that a row past the cut has
        if (rows.some(row => row.column) && cells.slice(read.length + (left % width ? 1 : 0)).some(row => names.includes(row[0]) && !read.includes(row[0]))) counts.rowAfterColumn++;
      }
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { cut: 9000, whole: 700, dotted: 5500, headings: 2700, aliases: 3000, columns: 2000, sheets: 2700, partway: 5500, across: 110, acrossTwice: 100, columnMeets: 45, rowAfterColumn: 180 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 240_000);
});

describe('a workbook two of whose sheets give one key, however each does', () => {
  afterEach(() => setWorkbookValues());
  test.each([1, 2, 3])('is read as the eager reader reads it, on 4000 random workbooks, some cut short (seed %d)', seed => {
    const next = random(20271100 + seed);
    const counts = { values: 0, rows: 0, own: 0, three: 0, cut: 0, columnBefore: 0, columnAfter: 0, aliases: 0, aliasFirst: 0, differ: 0 };
    for (let i = 0; i < 4000; i++) {
      const sheets = meetingSheets(next, true);
      const bytes = workbookOf(JSON.stringify(sheets));
      const total = Object.values(sheets).reduce((n, rows) => n + (rows.length - 1) * (rows[0].length - 1), 0);
      setWorkbookValues(next() < 0.3 ? Math.floor(next() * total) : undefined);
      const { eager, lazy } = bothWorkbooks(bytes, undefined);
      expect({ sheets, ...snapshot(lazy) }).toEqual({ sheets, ...snapshot(eager) });
      expectSameWorkbook(eager, lazy, Object.keys(sheets), undefined);
      if (!lazy.lazy) continue;
      const list = [...lazy.lazy.valueKeys!()];
      expect({ sheets, list }).toEqual({ sheets, list: [...eager.values].filter(([, field]) => field.alias !== 'format').map(([key]) => key) });
      const told = [...lazy.warnings, ...(lazy.conflicts ?? new Map()).values()].map(warning => /^(Value|Row) `([^`]*)` is given twice, at (\S+)!\S+ and (\S+)!/.exec(warning)).filter(at => !!at);
      const across = told.filter(at => at[3] !== at[4]);
      if (across.some(at => at[1] === 'Value')) counts.values++;
      if (across.some(at => at[1] === 'Row')) counts.rows++;
      if (across.some(at => lazy.conflicts?.has(at[2]))) counts.differ++;
      // A key that a sheet gives twice itself, and another too
      const both = across.filter(at => told.some(other => other[2] === at[2] && other[3] === other[4]));
      if (both.length) counts.own++;
      if (new Set(across.map(at => at[1] + at[2] + at[4])).size > new Set(across.map(at => at[1] + at[2])).size) counts.three++;
      if (across.length && lazy.warnings.some(warning => warning.includes('values by row and column'))) counts.cut++;
      // Where a sheet's column has a row's key of another's, before it or
      // after, and a format alias a value's key
      const names = Object.keys(sheets), read = names.map(name => {
        const flat = flattenWorkbook(workbookOf(JSON.stringify({ [name]: sheets[name] }))) as FlatValues;
        return flat;
      });
      const kinds = new Map<string, string>();
      for (const [n, flat] of read.entries()) for (const [key, row] of flat.rows) {
        if (!key.startsWith(keyName(names[n]) + '.') && n) continue;
        kinds.set(key, (kinds.get(key) ?? '') + (row.column ? 'c' : 'r'));
      }
      const met = [...kinds].filter(([, kind]) => kind.includes('c') && kind.includes('r'));
      if (met.some(([, kind]) => kind[0] === 'c')) counts.columnBefore++;
      if (met.some(([, kind]) => kind[0] === 'r')) counts.columnAfter++;
      const fields = new Map<string, string>();
      for (const [n, flat] of read.entries()) for (const [key, field] of flat.values) if (!n || key.startsWith(keyName(names[n]) + '.')) fields.set(key, (fields.get(key) ?? '') + (field.alias ? 'a' : 'v'));
      const aliased = [...fields].filter(([, kind]) => kind.length > 1 && kind.includes('a'));
      if (aliased.length) counts.aliases++;
      if (aliased.some(([, kind]) => /^a+v/.test(kind))) counts.aliasFirst++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { values: 550, rows: 250, own: 100, three: 8, cut: 50, columnBefore: 110, columnAfter: 200, aliases: 95, aliasFirst: 25, differ: 450 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 240_000);
});

describe('a workbook\'s cells, as the values reader keeps them', () => {
  test('give what SheetJS\'s own cells give, on 300 random workbooks of numbers in formats, dates, text, booleans and errors', () => {
    const next = random(20270205);
    let cells = 0;
    const types = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const book = XLSX.utils.book_new();
      for (let s = 1 + Math.floor(next() * 3); s > 0; s--) {
        const sheet: XLSX.WorkSheet = {};
        for (const [address, cell] of sheetCells(next)) sheet[address] = cell;
        // An error, as #N/A, which SheetJS gives by its code too
        sheet['F1'] = next() < 0.5 ? { t: 'e', v: 0x2a } : { t: 's', v: 'x' };
        // Text in a format of its own, which SheetJS shows other than it is
        sheet['G1'] = { t: 's', v: 'abc', z: '"n="@' };
        sheet['!ref'] = 'A1:G40';
        XLSX.utils.book_append_sheet(book, sheet, 'S' + s);
      }
      const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
      const own = XLSX.read(bytes, { type: 'array', cellNF: true, cellDates: false, dense: true });
      const kept = valueWorkbook(bytes);
      for (const sheet of kept.sheets) {
        const rows = (own.Sheets[sheet.name] as { '!data': XLSX.CellObject[][] })['!data'];
        for (let k = 0; k < sheet.rowNumbers.length; k++) {
          for (let at = sheet.cellStart[k]; at < sheet.cellStart[k + 1]; at++) {
            const theirs = rows[sheet.rowNumbers[k]][sheet.cols[at]];
            const ours = cellObject(sheet.cells, at);
            // Its error by its name, and its number as our formatter shows it
            const { t, z } = theirs;
            const w = t === 'n' ? formatNumber(formatSections(String(z)), theirs.v as number) : theirs.w;
            const same = { t, v: t === 'e' ? w : theirs.v, w, z };
            expect([ours, valueCell(ours)]).toEqual([same, valueCell(same)]);
            types.add(ours.t);
            cells++;
          }
        }
      }
    }
    expect(cells).toBeGreaterThan(10_000);
    expect([...types].sort()).toEqual(['b', 'e', 'n', 's']);
  });
});

/** A sheet's last row, 1048576, from 0 */
const LAST_SHEET_ROW = 1048575;

/**
 * A random sparse workbook: each sheet's cells as sheetCells makes them,
 * its rows moved down by gaps of one row to a hundred thousand, below
 * empty rows at its top at times, and, at times, a row at the sheet's
 * last, 1048576; with the header rows to read it by, from its first
 * sheet's rows (from 0): its first, one in a gap and the first past it,
 * the last and one past it; and each sheet's cells' addresses, as
 * `B1048576`. Written with its rows together, then moved in its sheets'
 * XML, as SheetJS writes each row of a sheet's range, a million of one of
 * a cell at A1048576.
 */
async function sparseWorkbook(next: () => number): Promise<{ bytes: Uint8Array; names: string[]; written: string[][]; headerRows: (number | undefined)[] }> {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const book = XLSX.utils.book_new();
  const names: string[] = [];
  const written: string[][] = [];
  // Each sheet's rows' rows in the sheet, from 0, by the rows written
  const moves: number[][] = [];
  const far = next() < 0.25;
  for (let s = 1 + Math.floor(next() * 3); s > 0; s--) {
    let name = SHEET_NAMES[Math.floor(next() * SHEET_NAMES.length)];
    while (names.includes(name)) name += '2';
    names.push(name);
    const cells = sheetCells(next);
    // Each row's row in the sheet, past gaps of empty rows, one row's to a
    // hundred thousand's, and empty rows above the first at times
    const moved: number[] = [];
    let at = next() < 0.3 ? pick([1, 2, 40, 70000]) : 0;
    for (let r = 0; r < 40; r++) {
      if (r > 0 && next() < 0.2 && at < 600_000) at += pick([1, 2, 3, 50, 4000, 100000]);
      moved.push(at + r);
    }
    const sheet: XLSX.WorkSheet = {};
    const addresses: string[] = [];
    let last = { r: 0, c: 0 }, left = Infinity;
    for (const [address, cell] of cells) {
      const { r, c } = XLSX.utils.decode_cell(address);
      sheet[address] = cell;
      addresses.push(XLSX.utils.encode_cell({ r: moved[r], c }));
      last = { r: Math.max(last.r, r), c: Math.max(last.c, c) };
      left = Math.min(left, c);
    }
    // A row at the sheet's last, its key in the column of its first cell
    if (far && cells.size && next() < 0.8) {
      const r = last.r + 1;
      moved[r] = LAST_SHEET_ROW;
      sheet[XLSX.utils.encode_cell({ r, c: left })] = { t: 's', v: pick(['far', 'k1', 'a.b', 'age']) };
      addresses.push(XLSX.utils.encode_cell({ r: LAST_SHEET_ROW, c: left }));
      const cell = workbookCell(next);
      if (cell) {
        sheet[XLSX.utils.encode_cell({ r, c: left + 1 })] = cell;
        addresses.push(XLSX.utils.encode_cell({ r: LAST_SHEET_ROW, c: left + 1 }));
      }
      last = { r, c: Math.max(last.c, left + 1) };
    }
    if (addresses.length) sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: last });
    XLSX.utils.book_append_sheet(book, sheet, name);
    written.push(addresses);
    moves.push(moved);
  }
  const bytes = await movedRows(book, moves);
  const firstRows = [...new Set(written[0].map(address => XLSX.utils.decode_cell(address).r))].sort((a, b) => a - b);
  const headerRows = new Set<number | undefined>([undefined, -2]);
  if (firstRows.length) headerRows.add(firstRows[0]);
  const gap = firstRows.findIndex((r, i) => i > 0 && r - firstRows[i - 1] > 1);
  if (gap > 0) headerRows.add(firstRows[gap - 1] + 1).add(firstRows[gap]);
  if (far) headerRows.add(LAST_SHEET_ROW).add(LAST_SHEET_ROW + 1);
  return { bytes, names, written, headerRows: [...headerRows] };
}

/**
 * A workbook written with each sheet's rows moved, `moves[s][r]` the row,
 * from 0, of sheet s's row r, in its XML, as SheetJS writes each row of a
 * sheet's range, a million of one of a cell at A1048576, and this writes
 * only those with a cell
 */
async function movedRows(book: XLSX.WorkBook, moves: number[][]): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  for (const [s, moved] of moves.entries()) {
    const path = 'xl/worksheets/sheet' + (s + 1) + '.xml';
    const xml = await zip.file(path)!.async('string');
    const row = (r: string) => String(moved[Number(r) - 1] + 1);
    zip.file(path, xml
      .replace(/<row r="(\d+)"/g, (_, r: string) => '<row r="' + row(r) + '"')
      .replace(/<c r="([A-Z]+)(\d+)"/g, (_, c: string, r: string) => '<c r="' + c + row(r) + '"')
      .replace(/<dimension ref="([A-Z]+\d+):([A-Z]+)(\d+)"/, (_, from: string, c: string, r: string) => '<dimension ref="' + from + ':' + c + row(r) + '"'));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

/** A sheet's cell's place, as `Results!B2` or `'Sheet 2'!B2` */
const sheetPlace = (name: string, address: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : "'" + name.replace(/'/g, "''") + "'") + '!' + address;

describe('the lazy reader of a sparse workbook', () => {
  test('agrees with the eager one, and with the cells written, on 400 random workbooks of rows far apart, header-row= past a gap and at the last row', async () => {
    const next = random(20261221);
    const counts = { lazy: 0, far: 0, farLazy: 0, gapHeader: 0, afterGap: 0, farHeader: 0, leading: 0 };
    for (let i = 0; i < 400; i++) {
      const { bytes, names, written, headerRows } = await sparseWorkbook(next);
      for (const headerRow of headerRows) {
        const { eager, lazy } = bothWorkbooks(bytes, headerRow);
        const probes = [...eager.values.keys(), ...eager.rows.keys(), 'far', 'k1', 'a.b', 'age', ...names.map(name => keyName(name) + '.far')];
        expect({ names, headerRow, ...snapshot(lazy), sizes: [lazy.values.size, lazy.rows.size] }).toEqual({ names, headerRow, ...snapshot(eager), sizes: [eager.values.size, eager.rows.size] });
        expect({ names, headerRow, lookups: lookups(lazy, probes) }).toEqual({ names, headerRow, lookups: lookups(eager, probes) });
        const placesOf = (flat: FlatValues) => [...flat.values].map(([key, field]) => [key, field.cell ?? '']);
        expect({ names, headerRow, places: placesOf(lazy) }).toEqual({ names, headerRow, places: placesOf(eager) });
        const rowsOf = (flat: FlatValues) => [...flat.rows].map(([key, row]) => [key, row.cell ?? '', row.line]);
        expect({ names, headerRow, rows: rowsOf(lazy) }).toEqual({ names, headerRow, rows: rowsOf(eager) });
        const cellsOf = (flat: FlatValues) => [...flat.cells!].map(([key, field]) => [key, JSON.stringify(field)]);
        expect({ names, headerRow, cells: cellsOf(lazy) }).toEqual({ names, headerRow, cells: cellsOf(eager) });
        // Each sheet's cells by the addresses they were written at, but a
        // sheet's whose name gives an earlier one's keys
        for (const flat of [lazy, eager]) {
          const expected: [string, string][] = [];
          const seen = new Set<string>();
          names.forEach((name, s) => {
            if (seen.has(keyName(name).toLowerCase())) return;
            seen.add(keyName(name).toLowerCase());
            for (const address of written[s]) {
              expected.push([keyName(name) + '.' + address, sheetPlace(name, address)]);
              if (s === 0) expected.push([address, sheetPlace(name, address)]);
            }
          });
          expect({ names, headerRow, cells: [...flat.cells!].map(([key, field]) => [key, field.cell!]).sort() }).toEqual({ names, headerRow, cells: expected.sort() });
          // A row's place, but a column's, a cell written
          const places = new Set(names.flatMap((name, s) => written[s].map(address => sheetPlace(name, address))));
          for (const [key, row] of flat.rows) if (!row.column && row.cell) expect({ key, cell: row.cell, written: places.has(row.cell) }).toEqual({ key, cell: row.cell, written: true });
        }
        const farRow = headerRows.includes(LAST_SHEET_ROW);
        if (farRow) counts.far++;
        if (!lazy.lazy) continue;
        counts.lazy++;
        if (farRow && [...lazy.cells!.keys()].some(key => key.endsWith(String(LAST_SHEET_ROW + 1)))) counts.farLazy++;
        if (written.some(addresses => addresses.length && !addresses.some(address => /^[A-Z]+1$/.test(address)))) counts.leading++;
        const has = (r: number) => written[0].some(address => XLSX.utils.decode_cell(address).r === r);
        if (headerRow === LAST_SHEET_ROW) counts.farHeader++;
        else if (headerRow !== undefined && headerRow >= 0 && !has(headerRow)) counts.gapHeader++;
        else if (headerRow !== undefined && headerRow > 0 && !has(headerRow - 1) && lazy.rows.size) counts.afterGap++;
      }
    }
    // Enough of each kind read lazily to test it at all
    expect(counts.lazy).toBeGreaterThan(1200);
    expect(counts.farLazy).toBeGreaterThan(300);
    expect(counts.leading).toBeGreaterThan(500);
    expect(counts.gapHeader).toBeGreaterThan(200);
    expect(counts.afterGap).toBeGreaterThan(150);
    expect(counts.farHeader).toBeGreaterThan(40);
  }, 240_000);
});

describe('a workbook of 100 sheets, each of a row at A1 and one at A1048576', () => {
  test('is read lazily and eagerly, each sheet\'s far row by its own address', async () => {
    const book = XLSX.utils.book_new();
    for (let s = 1; s <= 100; s++) {
      XLSX.utils.book_append_sheet(book, { A1: { t: 's', v: 'key' }, B1: { t: 's', v: 'value' }, A2: { t: 's', v: 'x' }, B2: { t: 'n', v: s }, '!ref': 'A1:B2' }, 'S' + s);
    }
    const bytes = await movedRows(book, Array.from({ length: 100 }, () => [0, LAST_SHEET_ROW]));
    const { eager, lazy } = bothWorkbooks(bytes, undefined);
    expect(lazy.lazy).toBeDefined();
    for (const flat of [lazy, eager]) {
      expect(flat.warnings).toEqual([]);
      expect(['x', 'S1.x', 'S5.x', 'S100.x'].map(key => [shown(flat.values.get(key)?.value), flat.values.get(key)?.cell])).toEqual([['number:1', 'S1!B1048576'], ['number:1', 'S1!B1048576'], ['number:5', 'S5!B1048576'], ['number:100', 'S100!B1048576']]);
      expect(flat.rows.get('S5.x')?.cell).toBe('S5!A1048576');
      expect(['A1048576', 'S5.B1048576', 'S100.A1', 'S5.B2', 'B2'].map(key => flat.cells!.get(key)?.cell)).toEqual(['S1!A1048576', 'S5!B1048576', 'S100!A1', undefined, undefined]);
      expect([flat.values.size, flat.rows.size, flat.cells!.size]).toEqual([202, 101, 404]);
    }
    // header-row= the far row, which has no row below it, gives no keys
    const far = bothWorkbooks(bytes, LAST_SHEET_ROW);
    expect([far.lazy.values.size, far.eager.values.size, far.lazy.cells!.get('S5.B1048576')?.cell]).toEqual([0, 0, 'S5!B1048576']);
  });
});

describe('a workbook of more cells than are read', () => {
  test('is read lazily as the eager reader reads it, to its 1,000,000th cell', () => {
    // Two sheets of a key and nine numbers a row, the second's last rows
    // past the limit
    const book = XLSX.utils.book_new();
    for (const [name, rows] of [['A', 50_000], ['B', 50_500]] as const) {
      const aoa: (string | number)[][] = [['id', ...Array.from({ length: 9 }, (_, c) => 'c' + c)]];
      for (let r = 0; r < rows; r++) aoa.push(['r' + r, ...Array.from({ length: 9 }, (_, c) => (r + c) % 10)]);
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), name);
    }
    const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
    const { eager, lazy } = bothWorkbooks(bytes, undefined);
    expect(lazy.lazy).toBeDefined();
    expect(lazy.warnings).toEqual(eager.warnings);
    expect(lazy.warnings).toEqual(['The workbook has more than 1000000 cells, so the rest weren\'t read.']);
    const keys = ['r0.c0', 'A.r49999.c8', 'r49999.c8', 'B.r0.c0', 'B.r49997.c8', 'B.r49998.c0', 'B.r50499.c8'];
    const field = (flat: FlatValues, key: string) => { const got = flat.values.get(key); return got && [shown(got.value), got.cell, got.parent, got.name]; };
    expect(keys.map(key => field(lazy, key))).toEqual(keys.map(key => field(eager, key)));
    const cells = ['A.J50001', 'B.A1', 'B.J49999', 'B.A50000', 'B.B50000', 'B.J50501', 'J50001'];
    expect(cells.map(key => JSON.stringify(lazy.cells!.get(key) ?? null))).toEqual(cells.map(key => JSON.stringify(eager.cells!.get(key) ?? null)));
    expect([lazy.values.size, lazy.rows.size, lazy.cells!.size]).toEqual([eager.values.size, eager.rows.size, eager.cells!.size]);
    // The second sheet's last row read whole, the next not at all
    expect(lazy.values.has('B.r49997.c8')).toBe(true);
    expect(lazy.values.has('B.r49998.c0')).toBe(false);
  }, 120_000);
});

describe('a .dta file two of whose cells give one key', () => {
  test('is read lazily as the eager reader reads it, the first kept and the other warned of by its cell', () => {
    for (const values of [[1, 2, 1], [1, 2, 3]]) {
      const bytes = writeDta({ variables: [{ name: 'id', values: ['a', 'b', 'a.value'] }, { name: 'value', values }], timestamp: '01 Jan 2026 00:00' });
      readTablesEagerly(true);
      const eager = flattenDta(bytes.slice()) as FlatValues;
      readTablesEagerly(false);
      const read = flattenDta(bytes.slice()) as FlatValues;
      expect(read.lazy).toBeDefined();
      expect(snapshot(read)).toEqual(snapshot(eager));
      const probes = ['a', 'a.value', 'b', 'a.value.value'];
      expect(lookups(read, probes)).toEqual(lookups(eager, probes));
      expect(read.warnings[0]).toStartWith('Value `a.value` is given twice, at B1 and B3');
    }
  });
});

describe('a document\'s values from lazy workbooks', () => {
  test('agree with the eager reader\'s, beside a table and JSON of the same keys, with prefix=, header-row= and cells', async () => {
    const { resolvedMarkdown } = await import('./value-resolve');
    const next = random(20270202);
    let lazy = 0;
    const probeKeys = ['age', 'sex', 'x', 'r1', 'a.b', 'a', 'k1', 'k2', 'f', 'm', 'Model', '1'].flatMap(row => [row, ...['estimate', 'se', 'n', 'c1', 'value', 'p.value', 'x', '2019', 'B', 'C', 'a.b', '_C'].map(name => row + '.' + name)]);
    const sheetKeys = ['Results', 'Sheet_2', 'A_B', 'Model', 'Model.1', 'S', 'r1', 'data'];
    const cellKeys = ['A1', 'B2', 'C3', 'b2', ...sheetKeys.flatMap(sheet => [sheet + '.B2', sheet.toLowerCase() + '.a1'])];
    const body = ['age', 'Results.age', 'x', 'Model.x'].flatMap(key => ['', ' format=est-ci'].map(format => '{{< var ' + key + format + ' >}}'))
      .concat(['B2', 'Results.B2', 'results.c3', 'S.A1', 'm.B2'].map(key => '{{< cell ' + key + ' >}}')).join('\n\n');
    for (let i = 0; i < 500; i++) {
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const { bytes } = randomWorkbook(next);
      const files: Record<string, string | Uint8Array> = {
        '/p/w.xlsx': bytes,
        '/p/t.csv': pick(['id,estimate,se\nage,1,0.5\nx,2,3\n', 'term,n\nk1,5\nr1,6\n', 'id,c1\nage,1\n']),
        '/p/j.json': JSON.stringify(pick([{ age: { estimate: 1 } }, { Results: { x: { n: 2 } } }, { B2: 3 }])),
      };
      const option = () => pick(['', '', ' prefix=m', ' est=estimate', ' header-row=2', ' header-row=none']);
      const listed = ['w.xlsx' + option(), 't.csv' + pick(['', ' prefix=m']), 'j.json' + pick(['', ' prefix=m'])];
      if (next() < 0.5) listed.reverse();
      const markdown = '---\nvalues: [' + listed.slice(0, 1 + Math.floor(next() * 3)).join(', ') + ']\n---\n\n' + body + '\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => {
        const data = files[file];
        return data === undefined ? null : typeof data === 'string' ? new TextEncoder().encode(data) : data.slice();
      } };
      const keys = [...probeKeys, ...sheetKeys.flatMap(sheet => probeKeys.slice(0, 40).map(key => sheet + '.' + key)), ...probeKeys.map(key => 'm.' + key)];
      const read = (eager: boolean) => {
        readTablesEagerly(eager);
        const set = readValues(markdown, '/p/' + (eager ? 'eager' : 'lazy') + i + '.md', resolver);
        return {
          ...orderedSnapshot(set, keys),
          size: [set.values.size, set.sources.size, set.rows.size, set.cells.size],
          entries: entryLookups(set, keys),
          cells: cellKeys.flatMap(key => [key, 'm.' + key]).map(key => [key, JSON.stringify(set.cells.get(key.toLowerCase()) ?? null)]),
          cellOrder: [...set.cells.keys()],
          shown: resolvedMarkdown(markdown, set),
        };
      };
      const eager = read(true);
      readTablesEagerly(false);
      if (!('error' in flattenWorkbook(bytes.slice())) && (flattenWorkbook(bytes.slice()) as FlatValues).lazy) lazy++;
      expect({ markdown, ...read(false) }).toEqual({ markdown, ...eager });
    }
    // Enough of them read lazily to test the lazy reader at all
    expect(lazy).toBeGreaterThan(350);
  }, 240_000);
});

/**
 * The reasons a values file may still be read eagerly (see EagerReason),
 * each with a file that is, and why it's left so: a table whose terms or
 * cells may give one key by rules the lazy reader doesn't have, which no
 * writer names so; an object of many members of one name, whose keys would
 * each be looked for in all of them; and YAML the package gives an error
 * for, or that no writer of data writes, as a `?` key.
 */
const EAGER_REASONS: [EagerReason, string, (text: string) => unknown][] = [
  ['table-modelsummary', 'part,term,statistic,m\nestimates,x,estimate,1\nestimates,x.m,estimate,2\n', text => flattenTable(text, ',')],
  ['table-keys-collide', 'term,95% CI,,x._C\na,1,2,3\na.x,4,5,6\n', text => flattenTable(text, ',')],
  ['names-meet', '{' + Array.from({ length: 400 }, (_, i) => '"a":{"k' + i + '":1,"k' + i + '":2}').join(',') + '}', flattenJson],
  ['yaml-tab-or-control', 'a:\t1\n', flattenYaml],
  ['yaml-flow-collection', 'a: [b: 1]\n', flattenYaml],
  ['yaml-block-scalar', 'a: >+\n  x\n\nb: 1\n', flattenYaml],
  ['yaml-anchor', 'a: &x\nb: 2\n', flattenYaml],
  ['yaml-alias', 'a: 1\nb: *x\n', flattenYaml],
  ['yaml-tag', 'a: !<x> 1\n', flattenYaml],
  ['yaml-escape', 'a: "x\\qy"\n', flattenYaml],
  ['yaml-multi-line-scalar', 'a: "x\ny"\n', flattenYaml],
  ['yaml-complex-key', '? a\n: 1\n', flattenYaml],
  ['yaml-merge-key', '<<: 1\n', flattenYaml],
  ['yaml-long-key', 'a' + 'x'.repeat(1001) + ': 1\n', flattenYaml],
  ['yaml-documents', 'a: 1\n---\nb: 2\n', flattenYaml],
  ['yaml-empty', '# nothing\n', flattenYaml],
  ['yaml-too-deep', Array.from({ length: 258 }, (_, i) => ' '.repeat(i) + 'k:').join('\n') + ' 1\n', flattenYaml],
  ['yaml-other', 'a: b: c\n', flattenYaml],
];

/** A workbook of sheets given as JSON, each its rows of cells, by name */
function workbookOf(json: string): Uint8Array {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(JSON.parse(json) as Record<string, (string | number | null)[][]>)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
}

// Panels, whose ids are given again each wave, and waves of panels, whose
// conflicts the lazy readers keep as places (see TableRepeats and
// ConflictMarks), against the eager reader's Map of messages.

/** A panel's rows of cells, its first its headings: each of a few ids
 *  given up to four times, in any order, its values the same or not, its
 *  keys with dots, some another's key and a heading, now and then; its
 *  headings one or more, given twice, or an interval's over two columns */
function panelRows(next: () => number, dotted: boolean, layouts = true): string[][] {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const names = next() < 0.2 ? [pick(['c1', 'c2'])] : someOf(next, dotted ? ['c1', 'c2', 'c1.c2', 'c2.c1'] : ['c1', 'c2', 'c3', 'c4']);
  if (layouts && next() < 0.12) names.push(names[0]);
  const spanned = layouts && next() < 0.15;
  if (spanned) names.push('95% CI', ...(next() < 0.5 ? [''] : []));
  const ids = someOf(next, dotted ? ['p', 'p.c1', 'p.c1.c2', 'c1', 'c2'] : ['p1', 'p2', 'p3', 'p4']);
  const rows: string[][] = [];
  // Its first column the same in each wave, or, but for its last cell, all
  const steady = next() < 0.3 ? next() < 0.5 ? 1 : names.length : 0;
  for (const id of ids) {
    for (let wave = 1 + Math.floor(next() * 4); wave > 0; wave--) {
      const row = [id, ...names.map((_, c) => (c < steady ? '1' : pick(['1', '1', '1', '2', '3', 'abc', ''])))];
      // A cell past the heading, the interval's upper bound
      if (spanned && names.at(-1) !== '') row.push(pick(['', '4', '5']));
      rows.splice(Math.floor(next() * (rows.length + 1)), 0, row);
    }
  }
  return [['id', ...names], ...rows];
}

const csvOfRows = (rows: string[][]) => rows.map(row => row.join(',')).join('\n') + '\n';

/** A panel as a data set, its headings Stata's names, its columns numbers
 *  or text */
function panelDta(next: () => number, rows: string[][]): Uint8Array {
  const names = rows[0].map((name, c) => (c ? 'v' + c : 'id'));
  return writeDta({
    variables: names.map((name, c) => {
      const cells = rows.slice(1).map(row => row[c] ?? '');
      return c && next() < 0.6 ? { name, values: cells.map(cell => (cell === '' || cell === 'abc' ? null : Number(cell))), format: '%9.2f' } : { name, values: cells };
    }),
    timestamp: '01 Jan 2026 00:00',
  });
}

/** Sheets of panels as a workbook, a cell that reads as a number one, in
 *  General or a format of its own */
function panelBook(next: () => number, sheets: [string, string[][]][]): Uint8Array {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    const cells = rows.map((row, r) => row.map((cell): XLSX.CellObject | null => {
      if (cell === '') return null;
      if (r === 0 || !/^\d+$/.test(cell)) return { t: 's', v: cell };
      const kind = next();
      // Two numbers one format shows alike, or a date, or its text
      if (kind < 0.15) return { t: 'n', v: Number(cell) + 0.001, z: '0.00' };
      if (kind < 0.22) return { t: 'n', v: Number(cell), z: 'yyyy' };
      // An identifier, two numbers of which show one text
      if (kind < 0.36) return { t: 'n', v: Number(cell) / 10, z: '00' };
      if (kind < 0.42) return { t: 's', v: cell };
      return { t: 'n', v: Number(cell), ...(kind < 0.54 ? { z: '0' } : {}) };
    }));
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(cells as never), name);
  }
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
}

describe('a panel\'s conflicts, kept as places', () => {
  afterEach(() => setWorkbookValues());

  /** A conflict's kinds, counted by its messages */
  const isRow = ([, message]: [string, string]) => message.startsWith('Row ');

  test('of one table are the eager reader\'s, in order, on 8000 random panels, CSV and .dta', () => {
    const next = random(20270301);
    const counts = { values: 0, rows: 0, third: 0, single: 0, dotted: 0, rowIsValue: 0, beyond: 0, headings: 0, none: 0, dta: 0 };
    for (let i = 0; i < 8000; i++) {
      const dotted = next() < 0.4;
      const dta = !dotted && next() < 0.3;
      const rows = panelRows(next, dotted, !dta);
      const bytes = dta ? panelDta(next, rows) : undefined;
      const read = () => (bytes ? flattenDta(bytes) : flattenTable(csvOfRows(rows), ',')) as FlatValues;
      readTablesEagerly(true);
      const eager = read();
      readTablesEagerly(false);
      const lazy = read();
      expect({ rows, ...snapshot(lazy) }).toEqual({ rows, ...snapshot(eager) });
      if (!lazy.lazy) continue;
      const conflicts = [...(lazy.conflicts ?? [])];
      if (!conflicts.length) { counts.none++; continue; }
      if (dta) counts.dta++;
      if (conflicts.some(one => !isRow(one))) counts.values++;
      if (conflicts.some(isRow)) counts.rows++;
      if (rows[0].length === 2) counts.single++;
      if (conflicts.some(([key]) => /^p\.c1/.test(key))) counts.dotted++;
      // A row's key that is another row's column's too, with a conflict
      if (dotted && rows[0].length > 2 && conflicts.some(([key]) => lazy.rows.has(key) && lazy.values.has(key))) counts.rowIsValue++;
      if (new Set(rows[0]).size < rows[0].length) counts.headings++;
      // A row that conflicts though none of its columns does, by its bound
      // past the header
      if (conflicts.some(([key, message]) => isRow([key, message]) && !conflicts.some(([other]) => other.startsWith(key + '.')))) counts.beyond++;
      // Of a value, a row later than its key's second
      const lines = conflicts.map(([key, message]) => [key.split('.')[0], / at lines (\d+) and (\d+)/.exec(message)] as const).filter(([, at]) => at);
      if (!dotted && lines.some(([key, at]) => rows.slice(Number(at![1]), Number(at![2]) - 1).some(row => row[0] === key))) counts.third++;
    }
    expect(counts.values).toBeGreaterThan(4000);
    expect(counts.rows).toBeGreaterThan(2800);
    expect(counts.third).toBeGreaterThan(600);
    expect(counts.single).toBeGreaterThan(1200);
    expect(counts.dotted).toBeGreaterThan(1200);
    expect(counts.rowIsValue).toBeGreaterThan(350);
    expect(counts.beyond).toBeGreaterThan(30);
    expect(counts.headings).toBeGreaterThan(350);
    expect(counts.none).toBeGreaterThan(1500);
    expect(counts.dta).toBeGreaterThan(600);
  }, 120_000);

  test('of a workbook are the eager reader\'s, its sheets\' keys apart or another\'s, cut short or not, on 4000 random workbooks', () => {
    const next = random(20270302);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { lazy: 0, both: 0, cut: 0, taken: 0, dotted: 0 };
    for (let i = 0; i < 4000; i++) {
      const dotted = next() < 0.6;
      const names = pick(dotted ? [['p', 'p.c1'], ['S', 'p'], ['S', 'p'], ['q', 'p', 'p.c1']] : [['S'], ['S', 'T'], ['p1', 'S']]);
      const sheets = names.map(name => [name, panelRows(next, dotted, next() < 0.3)] as [string, string[][]]);
      setWorkbookValues(next() < 0.35 ? Math.floor(next() * 30) : undefined);
      const { eager, lazy } = bothWorkbooks(panelBook(next, sheets), undefined);
      expectSameWorkbook(eager, lazy, names, undefined);
      if (!lazy.lazy || !lazy.conflicts) continue;
      counts.lazy++;
      const conflicts = [...lazy.conflicts];
      // The first sheet's, under its name and without
      if (conflicts.some(([key]) => key.startsWith(names[0] + '.') && lazy.conflicts!.has(key.slice(names[0].length + 1)))) counts.both++;
      if (lazy.warnings.some(warning => warning.includes('values by row and column'))) counts.cut++;
      if (dotted) counts.dotted++;
      // A key a sheet's value has and another's row, both given twice
      // there, whose conflict is the first's
      if (conflicts.some(([key, message]) => {
        const sheet = /, at (\S+)!/.exec(message)?.[1];
        return names.some(name => name !== sheet && key.startsWith(name + '.') && sheets.find(([other]) => other === name)![1].filter(row => row[0] === key.slice(name.length + 1)).length > 1);
      })) counts.taken++;
    }
    expect(counts.lazy).toBeGreaterThan(1500);
    expect(counts.both).toBeGreaterThan(1400);
    expect(counts.cut).toBeGreaterThan(140);
    expect(counts.dotted).toBeGreaterThan(600);
    expect(counts.taken).toBeGreaterThan(30);
  }, 240_000);

  test('of a document\'s files are the eager reader\'s, a file\'s own beside those it has with an earlier one, on 4500 random sets', () => {
    const next = random(20270303);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { own: 0, ownBeside: 0, differ: 0, rows: 0, three: 0, prefixed: 0, book: 0, dta: 0, json: 0, byCells: 0, secondRow: 0 };
    for (let i = 0; i < 4500; i++) {
      const dotted = next() < 0.3;
      const files: Record<string, Uint8Array> = {};
      const listed: string[] = [];
      const kinds: string[] = [];
      const n = next() < 0.35 ? 3 : 2;
      // One prefix for each file, or each its own
      const shared = next() < 0.7 ? pick(['', '', ' prefix=m', ' prefix=a.b']) : undefined;
      for (let f = 0; f < n; f++) {
        const kind = pick(['csv', 'csv', 'csv', 'dta', 'xlsx', 'json'] as const);
        let rows = panelRows(next, dotted, kind === 'csv' && next() < 0.3);
        // No id again, in some, whose values only an earlier file's differ from
        if (next() < 0.4) rows = rows.filter((row, r) => rows.findIndex(other => other[0] === row[0]) === r);
        const bytes = kind === 'dta' ? panelDta(next, rows) : kind === 'xlsx' ? panelBook(next, [['S', rows]])
          : new TextEncoder().encode(kind === 'csv' ? csvOfRows(rows) : JSON.stringify(Object.fromEntries(rows.slice(1).map(row => [row[0], Object.fromEntries(rows[0].slice(1).map((name, c) => [name || '_', row[c + 1] ?? '']))]))));
        files['/p/w' + f + '.' + kind] = bytes;
        kinds.push(kind);
        listed.push('w' + f + '.' + kind + (shared ?? pick(['', ' prefix=m', ' prefix=p', ' prefix=p.c1'])));
      }
      const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => files[file]?.slice() ?? null };
      const keys = ['p1', 'p1.c1', 'm.p2', 'm.p2.c2', 'p.c1', 'p.c1.c2', 'a.b.p1.c1', 'a.b.p.c1', 'S.p1.c1', 'p2.v1'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ listed, ...lazy }).toEqual({ listed, ...eager });
      const messages = lazy.conflicts.map(([, message]) => message);
      if (messages.some(message => message.includes('given twice'))) counts.own++;
      const beside = messages.some(message => message.includes(', and the earlier '));
      if (beside) counts.ownBeside++;
      const differ = messages.some(message => /^Value .* but .* so it shows/.test(message));
      if (differ) counts.differ++;
      if (messages.some(message => message.includes('` is given by '))) counts.rows++;
      if (messages.some(message => message.includes('` is given by /p/w1'))) counts.secondRow++;
      if (!beside && !differ) continue;
      if (n === 3) counts.three++;
      if (listed.every(entry => entry.includes('prefix='))) counts.prefixed++;
      if (kinds.at(-1) === 'xlsx') counts.book++;
      if (kinds.at(-1) === 'dta') counts.dta++;
      if (kinds.at(-1) === 'json') counts.json++;
      if (!dotted && shared !== undefined && kinds.every(kind => kind === 'csv')) counts.byCells++;
    }
    expect(counts.own).toBeGreaterThan(2000);
    expect(counts.ownBeside).toBeGreaterThan(400);
    expect(counts.differ).toBeGreaterThan(750);
    expect(counts.rows).toBeGreaterThan(700);
    expect(counts.three).toBeGreaterThan(500);
    expect(counts.prefixed).toBeGreaterThan(500);
    expect(counts.book).toBeGreaterThan(180);
    expect(counts.dta).toBeGreaterThan(100);
    expect(counts.json).toBeGreaterThan(180);
    expect(counts.byCells).toBeGreaterThan(110);
    expect(counts.secondRow).toBeGreaterThan(110);
  }, 240_000);

  test('of a value and a row of one key, in one table and in two of a workbook\'s, are the first found', () => {
    const table = ['id,b,c', 'a,1,1', 'a.b,1,1', 'a.b,2,1', 'a,2,1'].map(line => line.split(','));
    const both = (read: () => FlatValues) => {
      readTablesEagerly(true);
      const eager = read();
      readTablesEagerly(false);
      const lazy = read();
      expect(lazy.lazy).toBeDefined();
      expect(snapshot(lazy)).toEqual(snapshot(eager));
      return [...lazy.conflicts!];
    };
    const one = both(() => flattenTable(csvOfRows(table), ','));
    expect(one.filter(([key]) => key === 'a.b').map(([, message]) => message.slice(0, 11))).toEqual(['Row `a.b` i']);
    // The first sheet's value `a.b` without its name, and sheet a's row b
    const bytes = panelBook(() => 0.9, [['S', [['id', 'b', 'c'], ['a', '1', '1'], ['a', '2', '1']]], ['a', [['id', 'c', 'd'], ['b', '1', '1'], ['b', '2', '1']]]]);
    const two = both(() => flattenWorkbook(bytes.slice()) as FlatValues);
    expect(two.filter(([key]) => key === 'a.b').map(([, message]) => message.slice(0, 13))).toEqual(['Value `a.b` i']);
  });
});

// A set of two to four files of one study, each its tree with some of it
// changed, in JSON, YAML or CSV, whose keys are found beside each other's
// (see Meeting in value-meet.ts), against the eager reader

/** A values tree: an object's members, an array's items, or a leaf */
type StudyNode = { map: [string, StudyNode][] } | { seq: StudyNode[] } | { leaf: string };

/** Values as JSON writes them, of which YAML writes some otherwise */
const STUDY_VALUES = ['1', '2', '1.0', '-0.5', '"s"', '"1"', '"t\\"q"', '"a b"', '""', 'null', 'true', '"true"', '"null"', '".5"', '"\u00a01"'];
/** Names, some of which split as others do, or read as them */
const STUDY_NAMES = ['est', 'std', 'error', 'std.error', 'conf', 'low', 'conf.low', 'conf.low.x', 'x y', 'x_y', 'm', 'm1', '0', '1', '01', 'n', 'n.1'];

function studyTree(next: () => number): StudyNode {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const leaf = (): StudyNode => ({ leaf: pick(STUDY_VALUES) });
  const names = (n: number, pool = STUDY_NAMES) => {
    const out: string[] = [];
    while (out.length < n) {
      const name = pick(pool);
      if (!out.includes(name)) out.push(name);
    }
    return out;
  };
  // A row's fields: values, numbers in arrays, lists of two, or more below
  const field = (depth: number): StudyNode => {
    const r = next();
    if (r < 0.7) return leaf();
    if (r < 0.78) return { seq: [leaf()] };
    if (r < 0.88) return { seq: [leaf(), leaf()] };
    if (r < 0.92) return { seq: [leaf(), leaf(), leaf()] };
    return depth > 2 ? leaf() : next() < 0.7 ? records(depth + 1) : { map: names(1 + Math.floor(next() * 3)).map(name => [name, field(depth + 1)]) };
  };
  const row = (columns: string[], depth: number): StudyNode => ({ map: columns.filter(() => next() < 0.95).map(name => [name, field(depth)]) });
  // A data frame's records, keyed by their terms too where they've any
  const records = (depth: number): StudyNode => {
    const columns = names(1 + Math.floor(next() * 3)), term = pick(['term', '_row', 'id']);
    return { seq: Array.from({ length: pick([1, 1, 2, 3, 4]) }, (_, i) => {
      const record = row(columns, depth) as { map: [string, StudyNode][] };
      return { map: [[term, { leaf: '"' + pick(['k', 'k', 'k', 'std.']) + i + pick(['', '', '', '.low']) + '"' }] as [string, StudyNode], ...record.map] };
    }) };
  };
  const wide = next() < 0.15;
  const columns = names(1 + Math.floor(next() * 4)), n = wide ? 18 + Math.floor(next() * 6) : 1 + Math.floor(next() * 4);
  const r = next();
  // By row, a named list; records; or by column
  if (r < 0.45) return { map: Array.from({ length: n }, (_, i): [string, StudyNode] => [(next() < 0.1 ? 'k.' : 'k') + i, row(columns, 1)]) };
  if (r < 0.75) return records(1);
  if (r < 0.9) return { map: columns.map(name => [name, { seq: Array.from({ length: n }, leaf) }]) };
  return { map: names(1 + Math.floor(next() * 5)).map(name => [name, field(0)]) };
}

/** Another file's tree of the same study: some of its values changed, its
 *  members left out, moved, put in an array of one, or another's in its
 *  place, a name with a dot split there or joined, or its records a named
 *  list by their terms */
function studyWave(next: () => number, node: StudyNode, much: number): StudyNode {
  if ('leaf' in node) return next() < much ? { leaf: STUDY_VALUES[Math.floor(next() * STUDY_VALUES.length)] } : next() < much / 3 ? { seq: [node] } : node;
  if ('seq' in node && node.seq.length && next() < much) {
    const terms = node.seq.map(item => ('map' in item && item.map.length && 'leaf' in item.map[0][1] ? item.map[0][1].leaf.replaceAll('"', '') : ''));
    if (terms.every(term => term.startsWith('k') || term.startsWith('std'))) return { map: node.seq.map((item, i) => [terms[i], studyWave(next, item, much)]) };
  }
  if ('seq' in node) return { seq: node.seq.filter(() => next() > much / 8).map(item => studyWave(next, item, much)) };
  const map: [string, StudyNode][] = [];
  for (const [name, member] of node.map) {
    if (next() < much / 3) continue;
    const other = studyWave(next, next() < much / 6 ? node.map[Math.floor(next() * node.map.length)][1] : member, much);
    const dot = name.indexOf('.');
    if (dot > 0 && next() < much) map.push([name.slice(0, dot), { map: [[name.slice(dot + 1), other]] }]);
    else if ('map' in other && other.map.length === 1 && next() < much) map.push([name + '.' + other.map[0][0], other.map[0][1]]);
    else map.push([name, other]);
  }
  if (next() < much / 2) map.reverse();
  if (next() < much / 4) map.push([STUDY_NAMES[Math.floor(next() * STUDY_NAMES.length)], { leaf: '7' }]);
  return { map };
}

function studyJson(node: StudyNode): string {
  if ('leaf' in node) return node.leaf;
  return 'seq' in node ? '[' + node.seq.map(studyJson).join(',') + ']' : '{' + node.map.map(([name, member]) => JSON.stringify(name) + ':' + studyJson(member)).join(',') + '}';
}

function studyYaml(next: () => number, node: StudyNode, indent = ''): string {
  const scalar = (text: string) => {
    if (text === 'null') return ['null', '~', '', 'NULL'][Math.floor(next() * 4)];
    // A string plain where it stays one, in quotes of either kind, or none
    return text.startsWith('"') && next() < 0.5 && /^"[^"\\]*"$/.test(text) ? (/^"[a-z]/.test(text) && next() < 0.5 ? text.slice(1, -1) : '\'' + text.slice(1, -1) + '\'') : text;
  };
  if ('leaf' in node) return ' ' + scalar(node.leaf) + '\n';
  const items = 'seq' in node ? node.seq : node.map;
  if (!items.length) return 'seq' in node ? ' []\n' : ' {}\n';
  const lines = 'seq' in node ? node.seq.map(item => '-' + studyYaml(next, item, indent + '  ')) : node.map.map(([name, member]) => '"' + name + '":' + studyYaml(next, member, indent + '  '));
  return '\n' + lines.map(line => indent + line).join('');
}

/** A tree of rows and their fields as a CSV, its values as cells, now and
 *  then with spaces, a row or a heading given again, or a row of a
 *  statistic's name, or, `spans`, a heading over an interval's two columns;
 *  or undefined where it's none */
function studyCsv(next: () => number, node: StudyNode, spans: boolean): string | undefined {
  if (!('map' in node) || !node.map.length || node.map.some(([, member]) => !('map' in member))) return undefined;
  const columns = [...new Set(node.map.flatMap(([, member]) => (member as { map: [string, StudyNode][] }).map.map(([name]) => name)))];
  if (!columns.length) return undefined;
  const cell = (member: StudyNode | undefined) => (next() < 0.1 ? ['\u00a0', ' '][Math.floor(next() * 2)] : '') + (member && 'leaf' in member && member.leaf !== 'null' ? member.leaf.replace(/^"([^"\\]*)"$/, '$1').replaceAll('\\"', '""') : '');
  const rows = node.map.map(([name, member]) => [name, ...columns.map(column => cell((member as { map: [string, StudyNode][] }).map.find(([own]) => own === column)?.[1]))]);
  const header = ['id', ...columns];
  const extra = next();
  if (extra < 0.15) rows.push(rows[0].map((text, c) => (c && next() < 0.5 ? '9' : text)));
  else if (extra < 0.2) { header.push(header[1]); for (const row of rows) row.push('8'); }
  else if (extra < 0.23) rows[0][0] = 'se';
  if (spans) { header.push('95% CI', ''); for (const row of rows) row.push('1', next() < 0.5 ? '2' : '3'); }
  return [header, ...rows].map(row => row.join(',') + '\n').join('');
}

/** A random set's files, in order, each with its prefix= */
function studySet(next: () => number): { files: Record<string, string>; listed: string[] } {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
  const base = studyTree(next), much = pick([0, 0.05, 0.2, 0.5]);
  const spans = next() < 0.1, first = next() < 0.5;
  const files: Record<string, string> = {};
  const listed: string[] = [];
  const prefix = next() < 0.6 ? '' : pick(['m', 'm1', 'm.x', 'k0', 'k', 'conf']);
  // A file's keys under its prefix, or named so in it
  const under = (tree: StudyNode): StudyNode => prefix.split('.').reduceRight<StudyNode>((node, name) => ({ map: [[name, node]] }), tree);
  for (let f = 0, n = next() < 0.03 ? 11 : pick([2, 2, 2, 3, 3, 4]); f < n; f++) {
    const wave = f || first ? studyWave(next, base, much) : base;
    const named = prefix && next() < 0.35;
    const tree = named ? under(wave) : wave;
    const csv = next() < 0.45 ? studyCsv(next, tree, spans) : undefined;
    const yaml = !csv && next() < 0.4;
    const name = 'f' + f + (csv ? '.csv' : yaml ? '.yaml' : '.json');
    files['/p/' + name] = csv ?? (yaml ? studyYaml(next, tree) : studyJson(tree));
    listed.push(name + (prefix && !named && next() < 0.9 ? ' prefix=' + prefix : ''));
  }
  // One of them listed twice, now and then, in one place or two
  if (next() < 0.05) listed.push(next() < 0.5 ? pick(listed) : pick(listed).split(' ')[0] + ' prefix=k0');
  return { files, listed };
}

function studyDocument(files: Record<string, string>, listed: string[]) {
  const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
  const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null) };
  return (path: string) => readValues(markdown, path, resolver);
}

/** An object some of whose names start others before a dot, as `x` and
 *  `x.y`, whose members may give one key, by a field, an object's of its
 *  own, a list's place or a record's term, or not */
function startingNames(next: () => number, depth = 0): unknown {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  if (depth > 2 || next() < 0.15 * depth) return pick([1, 2, 'a', null]);
  const names = ['x', 'x.y', 'x.y.z', 'x.1', 'x.0', 'y', 'z', 'y.z', '1', 'a', 'x.a', ...(next() < 0.05 ? ['x y', 'x_y'] : [])];
  const object = () => Object.fromEntries(names.filter(() => next() < 0.28).map(name => [name, startingNames(next, depth + 1)]));
  const kind = next();
  if (depth && kind < 0.2) return Array.from({ length: 1 + Math.floor(next() * 3) }, () => startingNames(next, depth + 1));
  if (depth && kind < 0.35) return ['a', 'y', 'q'].slice(0, 1 + Math.floor(next() * 3)).map(term => ({ term, ...object() }));
  const own = object();
  // Past the names looked for one by one
  if (next() < 0.15) for (let k = 0; k < 17; k++) own['w' + k] = 1;
  return own;
}

describe('an object whose names start others', () => {
  test('is read as the eager reader reads it, whether or not one gives another\'s key, on 12,000 random JSON and YAML files', () => {
    const next = random(20271300);
    const counts = { objects: 0, lists: 0, wide: 0 };
    for (let i = 0; i < 12_000; i++) {
      const tree = startingNames(next);
      const text = JSON.stringify(tree);
      const read = next() < 0.7 ? () => flattenJson(text) : () => flattenYaml(text);
      readTablesEagerly(true);
      const eager = read() as FlatValues;
      readTablesEagerly(false);
      const lazy = read() as FlatValues;
      expect({ text, ...snapshot(lazy) }).toEqual({ text, ...snapshot(eager) });
      if (!lazy.lazy) continue;
      // A name that's an object's, or a list's, and starts another
      const top = tree as Record<string, unknown>;
      const heads = Object.keys(top).filter(name => top[name] && typeof top[name] === 'object' && Object.keys(top).some(other => other.startsWith(name + '.')));
      if (heads.length) counts.objects++;
      if (heads.some(name => Array.isArray(top[name]))) counts.lists++;
      if (heads.length && Object.keys(top).length > 16) counts.wide++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { objects: 2300, lists: 850, wide: 330 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  test('is read in time in their number and lengths', () => {
    // An object of 30,000 rows that starts 30,000 others, each `x.` and a
    // name it hasn't; and names each the start of the next
    const wide = JSON.stringify({ x: Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => ['k' + i, { v: 1 }])), ...Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => ['x.r' + i, { v: 2 }])) });
    const chain = JSON.stringify(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['a' + '.a'.repeat(i), { v: 1 }])));
    // 48,000 records by their terms, whose array starts as many names; and
    // a name of 600,000 dots an object of many starts, and one within it
    const records = '{"x":' + JSON.stringify(Array.from({ length: 48_000 }, (_, i) => ({ term: i ? 't' + i : 'k5', v: 1 }))) + ',' + Array.from({ length: 48_000 }, (_, i) => '"x.r' + i + '":{"v":2}').join(',') + '}';
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['k' + i, { v: 1 }]));
    const dots = JSON.stringify({ x: many, ['x.' + 'a.'.repeat(600_000) + 'b']: 2 });
    const within = JSON.stringify({ x: { ...many, ['a.'.repeat(600_000) + 'b']: 1 }, 'x.sq': 2 });
    for (const [name, text] of Object.entries({ wide, chain, records, dots, within })) {
      const started = performance.now();
      const read = flattenJson(text) as FlatValues;
      expect([name, read.values.has('x.k5.v') || read.values.has('a.a.v')]).toEqual([name, true]);
      // Each under 0.4 s, where each name looked for in each takes 20
      const took = performance.now() - started;
      expect([name, took < (process.env.CI ? 18_000 : 3000) ? 'in time' : took]).toEqual([name, 'in time']);
    }
  }, 120_000);
});

test('an object\'s names that share a hash are each told as a start of another', () => {
  // `costarring` and `liquid` have one hash (see keyHash)
  for (const pair of [['costarring', 'liquid'], ['liquid', 'costarring']]) {
    for (const start of pair) {
      const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['k' + i, { v: 1 }]));
      const object = { ...many, [pair[0]]: { v: 1 }, [pair[1]]: { v: 1 }, [start + '.v']: 2 };
      for (const text of [JSON.stringify(object), JSON.stringify({ x: object, ['x.' + start + '.v']: 3 })]) {
        readTablesEagerly(true);
        const eager = snapshot(flattenJson(text) as FlatValues);
        readTablesEagerly(false);
        expect(snapshot(flattenJson(text) as FlatValues)).toEqual(eager);
        expect([...eager.warnings, ...eager.conflicts].join()).toContain(start + '.v');
      }
    }
  }
});

describe('a document\'s values from files that give a key twice, each on its own', () => {
  test.each([1, 2, 3])('agree with the eager reader\'s in every value, row, warning and conflict, in order, on 1200 random sets (seed %d)', seed => {
    const next = random(20271250 + seed);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const counts = { own: 0, ownBeside: 0, differ: 0, given: 0, rows: 0, tables: 0, three: 0, prefixes: 0, shadowed: 0, lists: 0, terms: 0 };
    for (let i = 0; i < 1200; i++) {
      const files: Record<string, string> = {};
      const listed: string[] = [];
      let was = '';
      for (let f = 0, n = pick([2, 2, 2, 3, 4]); f < n; f++) {
        // Of the file before's keys, some values changed, or a table's
        const text = was && next() < 0.45 ? was.replace(/\b[12]\b(?=[,}\]])/g, digit => (next() < 0.3 ? '3' : digit)) : twiceText(next, next() < 0.3 ? 1 : 0);
        const csv = next() < 0.2;
        const name = 'f' + f + (csv ? '.csv' : '.json');
        files['/p/' + name] = csv ? 'id,' + pick(['a,b', 'a,_6', 'b', '1,a.b', 'a,a']) + '\n' + ['a', 'b', 'a.b', '1', '0', '_6'].filter(() => next() < 0.6).map(id => id + ',1,' + pick(['1', '2']) + '\n').join('') : was = text;
        listed.push(name + (next() < 0.25 ? ' prefix=' + pick(['a', 'b', 'a.b', '_6', '0']) : ''));
      }
      const read = studyDocument(files, listed);
      const keys = ['a', 'b', 'a.b', '_6', '0', '1.a', 'a.0', 'a.a', 'a._6', 'a.1.a'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(read('/p/eager' + i + '.md'), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(read('/p/lazy' + i + '.md'), keys);
      expect({ files, listed, ...lazy }).toEqual({ files, listed, ...eager });
      const own = lazy.warnings.some(warning => / is given twice, at .*; the first is used/.test(warning));
      const differ = lazy.conflicts.some(([, message]) => /^Value .* but .* so it shows/.test(message));
      if (own) counts.own++;
      if (own && differ) counts.ownBeside++;
      if (differ) counts.differ++;
      if (lazy.warnings.some(warning => / is already given by /.test(warning))) counts.given++;
      if (lazy.conflicts.some(([, message]) => /^Row .* is given by /.test(message))) counts.rows++;
      if (differ && listed.some(line => line.includes('.csv'))) counts.tables++;
      if (listed.length > 2) counts.three++;
      if (differ && listed.some(line => line.includes('prefix='))) counts.prefixes++;
      if (lazy.shadowed.length) counts.shadowed++;
      if (/ in f\d\.json, and the earlier /.test(lazy.conflicts.map(([, message]) => message).join())) counts.lists++;
      if (differ && Object.values(files).filter(text => text.includes('"term"')).length > 1) counts.terms++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { own: 380, ownBeside: 150, differ: 300, given: 320, rows: 260, tables: 115, three: 420, prefixes: 115, shadowed: 170, lists: 20, terms: 250 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);
});

describe('a document\'s values from files of one study, JSON, YAML and CSV, their keys found beside each other\'s', () => {
  test.each([1, 2, 3, 4])('agree with the eager reader\'s in every value, row, warning and conflict, in order, on 3000 random sets (seed %d)', seed => {
    const next = random(20261223 + seed);
    const counts = { met: 0, three: 0, tableFirst: 0, tableLater: 0, yamlJson: 0, given: 0, differ: 0, rows: 0, laterGives: 0, shadowed: 0, terms: 0, nestedTerms: 0, lists: 0, split: 0, prefixes: 0, named: 0, wide: 0, missing: 0, many: 0 };
    for (let i = 0; i < 3000; i++) {
      const { files, listed } = studySet(next);
      const read = studyDocument(files, listed);
      readTablesEagerly(false);
      // Each read lazily, its keys as places, so found so
      const kinds = listed.map(line => {
        const text = files['/p/' + line.split(' ')[0]];
        const flat = line.includes('.csv') ? flattenTable(text, ',') : line.includes('.yaml') ? flattenYaml(text) : flattenJson(text);
        if ('error' in flat) throw new Error(flat.error);
        return { places: hasPlaces(flat), wide: !!flat.lazy?.tree && [...flat.rows.keys()].length > 16, table: line.includes('.csv'), yaml: line.includes('.yaml') };
      });
      const set = read('/p/lazy' + i + '.md');
      const keys = [...set.values.keys()].slice(0, 6).concat(['k0', 'k1.est', 'm.k0.est', 'm1', 'conf.low', 'std', '0', '0.est']);
      const lazy = orderedSnapshot(set, keys);
      readTablesEagerly(true);
      const eager = orderedSnapshot(read('/p/eager' + i + '.md'), keys);
      expect({ files, listed, ...lazy }).toEqual({ files, listed, ...eager });
      if (!kinds.every(kind => kind.places) || kinds.every(kind => kind.table)) continue;
      const given = lazy.warnings.some(warning => / is already given by /.test(warning));
      const differ = lazy.conflicts.filter(([, message]) => /^Value .* but .* so it shows/.test(message));
      const rows = lazy.conflicts.filter(([, message]) => /^Row .* is given by /.test(message));
      if (!given && !differ.length && !lazy.shadowed.length) continue;
      const both = [...differ, ...rows].map(([key]) => key);
      counts.met++;
      if (listed.length > 2) counts.three++;
      if (kinds[0].table) counts.tableFirst++;
      if (kinds.at(-1)!.table) counts.tableLater++;
      if (kinds.some(kind => kind.yaml) && kinds.some(kind => !kind.yaml && !kind.table)) counts.yamlJson++;
      if (given) counts.given++;
      if (differ.length) counts.differ++;
      if (rows.length) counts.rows++;
      if (rows.some(([, message]) => !message.includes('given by /p/f0'))) counts.laterGives++;
      if (lazy.shadowed.length) counts.shadowed++;
      if (both.some(key => /(?:^|\.)k\d\./.test(key)) && Object.values(files).some(text => /"?(?:term|_row)"?:/.test(text))) counts.terms++;
      if (both.some(key => /k\d\..*(?:^|\.)k\d\./.test(key))) counts.nestedTerms++;
      if (rows.some(([key]) => set.rows.get(key) && [...set.rows.get(key)!.fields.values()].some(field => field.list))) counts.lists++;
      if (Object.values(files).some(text => /conf\.low/.test(text)) && Object.values(files).some(text => /"conf"/.test(text)) && both.some(key => key.includes('conf.low'))) counts.split++;
      if (listed.every(line => line.includes(' prefix='))) counts.prefixes++;
      if (listed.some(line => line.includes(' prefix=')) && listed.some(line => !line.includes(' prefix='))) counts.named++;
      if (kinds.filter(kind => kind.wide).length > 1) counts.wide++;
      if (listed.length > 9) counts.many++;
      if (/(?:null|~)/.test(Object.values(files).join(''))) counts.missing++;
    }
    // Enough of each kind to test them at all
    const floors: typeof counts = { met: 1500, three: 800, tableFirst: 170, tableLater: 160, yamlJson: 750, given: 1400, differ: 900, rows: 600, laterGives: 50, shadowed: 50, terms: 170, nestedTerms: 8, lists: 160, split: 70, prefixes: 120, named: 350, wide: 30, missing: 800, many: 25 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  // Documents the random ones seldom are, each with what its warnings or
  // conflicts have
  const wideOf = (more: string) => '{' + Array.from({ length: 20 }, (_, i) => '"n' + i + '":{"v":1}').join(',') + ',' + more + '}';
  test.each<[string, [string, string][], string]>([
    ['a file listed again with a prefix, whose own rows differ', [['a.json', '{"k0":{"v":1},"m":{"k0":{"v":2}}}'], ['a.json prefix=m', '']], 'Value `m.k0.v` is `2`'],
    ['a file listed twice, a third\'s row giving a field only the second\'s does', [['a.json', '{"k0":{"v":1,"w":5},"m":{"k0":{"v":2}}}'], ['a.json prefix=m', ''], ['b.json prefix=m', '{"k0":{"w":6}}']], 'Value `m.k0.w` is `5`'],
    ['a row whose later field another file gives', [['a.json', '{"k0":{"v":1}}'], ['b.json', '{"k0":{"w":1}}'], ['c.json', '{"k0":{"v":1,"w":2}}']], 'Row `k0` is given by /p/b.json and c.json'],
    ['a row both of whose fields differ, of two files', [['a.json', '{"k0":{"v":1}}'], ['b.json', '{"k0":{"w":1}}'], ['c.json', '{"k0":{"w":2,"v":2}}']], 'Row `k0` is given by'],
    ['a record\'s term in the one record of another list', [['a.json', '[{"term":"k0","x":[{"term":"k1","y":1}]}]'], ['b.json', '[{"term":"k0","x":[{"term":"k1","y":2}]}]']], 'Value `x.k1.y` is `1`'],
    ['a row beside a table\'s column\'s row, whose fields are compared with none', [['a.json', '{"hh":{"v":1},"a":{"v":1}}'], ['b.csv', 'id,w,hh\nse,1,2\na,3,4\n'], ['c.json', '{"hh":{"w":5},"a":{"w":9}}']], 'Value `a.w` is `3`'],
    ['a row of a nameless bound\'s key', [['a.csv', 'id,v,95% CI,\nk0.1,1,2,3\n'], ['b.json', '{"k0.1":{"v":2,"_D":{"x":1}}}']], 'Value `k0.1.v` is `1`'],
    ['a row whose key another\'s, and a heading\'s start, give too', [['a.csv', 'id,v,foreign.est\n1,2,3\n1.foreign,4,5\n'], ['b.json', '{"1.foreign":{"est":1,"w":1}}']], 'Value `1.foreign.est` is `3`'],
    ['a row of a variable\'s name two equations have, split at its dot', [['a.csv', ',eq1,eq1,eq2\n,1.foreign,y,1.foreign\nb,1,2,3\n'], ['b.json', '{"b":{"1":{"foreign":{"v":1}}}}']], 'Value `b.eq1` is given twice'],
    ['a row beside a table\'s nameless bound\'s', [['a.csv', 'id,v,95% CI,\nk0,1,2,3\n'], ['b.json', '{"k0":{"v":1,"_D":4}}']], 'Row `k0` is given by'],
    ['true and "true", and 1 and "1"', [['a.json', '{"k0":{"v":true,"w":1}}'], ['b.json', '{"k0":{"v":"true","w":"1"}}']], 'Value `k0.w` is `1`'],
    ['names of one hash, in objects of many', [['a.json', wideOf('"costarring":{"v":1},"declinate":{"v":1}')], ['b.json', wideOf('"liquid":{"v":2},"declinate":{"v":3}')]], 'Value `declinate.v` is `1`'],
    ['a row an earlier value shadows, given again', [['a.json', '{"k0":1}'], ['b.json', '{"k0":{"v":1}}'], ['c.json', '{"k0":{"v":2}}']], 'Value `k0.v` is `1`'],
    ['a name with a dot beside a list\'s place', [['a.json', '{"x":[{"v":1},{"v":2}]}'], ['b.json', '{"x":{"1.v":3}}']], 'Value `x.1.v` is `2`'],
    ['a name with a dot beside a record\'s term', [['a.json', '{"x":[{"term":"k1","v":1},{"term":"k2","v":1}]}'], ['b.json', '{"x":{"k2.v":2}}']], 'Value `x.k2.v` is `1`'],
    ['a name with a dot beside the one record\'s term', [['a.json', '{"x":[{"term":"k1","v":1}]}'], ['b.json', '{"x":{"k1.v":2}}']], 'Value `x.k1.v` is `1`'],
    ['a name with a dot beside the one record\'s place', [['a.json', '{"x":[{"term":"k1","v":1}]}'], ['b.json', '{"x":{"0.v":2}}']], 'Value `x.0.v` is `1`'],
    ['the one record of a file by its place', [['a.json', '[{"term":"k1","v":1}]'], ['b.json', '{"0":{"v":2}}']], 'Value `0.v` is `1`'],
    ['a list, and a row, of one key', [['a.json', '{"k0":[1,2]}'], ['b.json', '{"k0":{"0":1,"1":3}}']], 'Value `k0.1` is `2`'],
    ['a name with a dot that\'s two of another\'s, below a prefix', [['a.json prefix=m.x', '{"conf":{"low":1}}'], ['b.json', '{"m":{"x":{"conf.low":2}}}']], 'Value `m.x.conf.low` is `1`'],
  ])('agree on %s', (_, listing, has) => {
    const files = Object.fromEntries(listing.filter(([, text]) => text).map(([name, text]) => ['/p/' + name.split(' ')[0], text]));
    const read = studyDocument(files, listing.map(([name]) => name));
    const keys = ['b.1.foreign', 'k0', 'k0.v', 'k0.w', 'm.k0', 'x.k1.y', 'costarring.v', 'liquid.v'];
    readTablesEagerly(true);
    const eager = orderedSnapshot(read('/p/eager.md'), keys);
    readTablesEagerly(false);
    const lazy = orderedSnapshot(read('/p/lazy.md'), keys);
    expect(lazy).toEqual(eager);
    expect([...lazy.warnings, ...lazy.conflicts.map(([, message]) => message)].join('\n')).toContain(has);
  });

  test('is read in time in its files\' number and its names\' lengths', () => {
    const name = (i: number, f: number) => 'a' + i + '.' + 'b.'.repeat(4000) + i + 'f' + f;
    const long = Array.from({ length: 2 }, (_, f) => JSON.stringify(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [name(i % 7, f) + i, { v: 1 }]))));
    // 1000 files of the same rows, the last's values changed, and 400 of
    // rows apart
    const same = Array.from({ length: 1000 }, (_, f) => JSON.stringify(Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['k' + i, { v: i, w: f < 999 ? 1 : 2 }]))));
    const apart = Array.from({ length: 400 }, (_, f) => JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['k' + f + '_' + i, { v: i }]))));
    // A row of 200,000 fields, none in the first file's, and the second's of
    // as many that are rows of their own
    const many = (letter: string, value: string) => Array.from({ length: 200_000 }, (_, i) => '"' + letter + i + '":' + value).join(',');
    const wide = ['{"r":{"a":1}}', '{"r":{' + many('x', '{}') + ',"z":1}}', '{"r":{' + many('y', '1') + '}}'];
    for (const [name, texts] of Object.entries({ long, same, apart, wide })) {
      const files = Object.fromEntries(texts.map((text, f) => ['/p/' + name + f + '.json', text]));
      const start = performance.now();
      const set = studyDocument(files, texts.map((_, f) => name + f + '.json'))('/p/' + name + '.md');
      // Under 0.3 s, where a look in each file for each key takes 9 for `same`
      expect([name, performance.now() - start < 6000]).toEqual([name, true]);
      expect(set.conflicts.has('k3.w')).toBe(name === 'same');
    }
  }, 120_000);

  test('keeps nothing of each of its files for each other once read', () => {
    // 1000 files of one name nested 60 deep, 370 KB, and 200 tables of the
    // same 1000 ids
    const nested = Array.from({ length: 1000 }, (_, f) => '{"a":'.repeat(60) + '{"m' + f + '":1}' + '}'.repeat(60));
    const tables = Array.from({ length: 200 }, (_, f) => 'id,v\n' + Array.from({ length: 1000 }, (_, i) => 'r' + i + ',' + f).join('\n') + '\n');
    const held = () => {
      Bun.gc(true);
      const { heapUsed, external } = process.memoryUsage();
      return (heapUsed + external) / 2 ** 20;
    };
    // MB: 8 and 29, where a table of each file by each other held 611 and 107
    for (const [name, ending, texts, most] of [['nested', 'json', nested, 60], ['waves', 'csv', tables, 60]] as const) {
      const files = Object.fromEntries(texts.map((text, f) => ['/p/' + name + f + '.' + ending, text]));
      const read = studyDocument(files, texts.map((_, f) => name + f + '.' + ending));
      const before = held();
      const set = read('/p/kept.' + name + '.md');
      const kept = held() - before;
      expect([name, set.files.length, kept < most ? 'little' : kept]).toEqual([name, texts.length, 'little']);
    }
  }, 120_000);
});

/** One of several modules of a survey, waves of it or a contrast: its rows
 *  a few of the same ids, some with a dot, its columns some shared, some its
 *  own, its cells mostly its study's own values, some changed */
interface ModuleOf { rows: string[][]; kind: 'csv' | 'dta' | 'json' | 'yaml' | 'xlsx' }

function moduleFile(next: () => number, { rows, kind }: ModuleOf, cover = false): string | Uint8Array {
  const quoted = (text: string) => (/^\d+$/.test(text) ? text : JSON.stringify(text));
  const objects = () => rows.slice(1).map(row => [row[0], rows[0].slice(1).flatMap((name, c) => (row[c + 1] ? [[name || '_', quoted(row[c + 1])]] : []))] as const);
  if (kind === 'csv') return csvOfRows(rows);
  // Stata's names have no dot; its numbers in a format, its ids numbers or not
  if (kind === 'dta') return writeDta({
    variables: [...new Set(rows[0])].map(name => {
      const c = rows[0].indexOf(name);
      const cells = rows.slice(1).map(row => row[c] ?? '');
      const numbers = cells.every(cell => cell === '' || /^\d+$/.test(cell));
      return { name: name.replace(/\W|^(?=\d)/g, '_') || 'blank', ...(numbers ? { values: cells.map(cell => (cell === '' ? null : Number(cell))), format: next() < 0.8 ? '%10.0g' : '%9.2f' } : { values: cells }) };
    }),
    timestamp: '01 Jan 2026 00:00',
  });
  if (kind === 'xlsx') {
    const book = XLSX.utils.book_new();
    if (cover) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), 'Cover');
    const cells = rows.map((row, r) => row.map((cell): XLSX.CellObject | null => (cell === '' ? null : r && /^\d+$/.test(cell) ? { t: 'n', v: Number(cell), ...(next() < 0.2 ? { z: '0.00' } : {}) } : { t: 's', v: cell })));
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(cells as never), 'S');
    // A second sheet, now and then named as a row of the first's
    if (next() < 0.3) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['id', 'hh'], ['p1', 1 + Math.floor(next() * 2)]]), next() < 0.7 ? 'T' : rows[1]?.[0] || 'T');
    return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  }
  if (kind === 'json') {
    if (next() < 0.3) return '[' + objects().map(([id, fields]) => '{"term":' + JSON.stringify(id) + fields.map(([name, value]) => ',' + JSON.stringify(name) + ':' + value).join('') + '}').join(',') + ']';
    return '{' + objects().map(([id, fields]) => JSON.stringify(id) + ':{' + fields.map(([name, value]) => JSON.stringify(name) + ':' + value).join(',') + '}').join(',') + '}';
  }
  return objects().map(([id, fields]) => '"' + id + '":' + (fields.length ? '\n' + fields.map(([name, value]) => '  "' + name + '": ' + value + '\n').join('') : ' {}\n')).join('');
}

/** A random set of 3 to 6 modules, now and then 10; with `cover`, each
 *  workbook's first sheet empty, so its keys are only after a sheet's name,
 *  as most other files' are too */
function moduleSet(next: () => number, cover = false) {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const dots = next() < 0.35, only = !cover && next() < 0.6 ? pick(['csv', 'csv', 'dta', 'xlsx', 'json', 'yaml'] as const) : undefined;
  // Whether each is a table, read by row and column whichever it is
  const tables = next() < 0.5;
  const ids = dots ? ['p1', 'p1.1', 'p1.2', 'q.1', 'p2'] : next() < 0.3 ? ['1', '2', '30', '4', '5'] : ['p1', 'p2', 'p3', 'p4', 'p5'];
  // A name the rest of another past a dot, or a row's last part, now and
  // then, by which a key could be two rows' and columns', or a format
  // alias's
  const shared = next() < (dots ? 0.35 : 0.12) ? pick([['low', 'conf.low', 'hh'], ['1', 'hh', 'est'], ['_D', 'hh', 'est']]) : pick([['hh'], ['hh', 'wave'], ['est', 'se', 'p'], ['hh', 'conf.low']]);
  const changed = pick([0, 0.03, 0.2, 0.8]);
  const lacking = pick([0, 0.15, 0.5]);
  const files: Record<string, string | Uint8Array> = {};
  const listed: string[] = [];
  const kinds: string[] = [];
  const n = next() < 0.04 ? 10 : 3 + Math.floor(next() * 4);
  const prefix = next() < 0.7 ? '' : pick([' prefix=m', ' prefix=p1', ' prefix=a.b']);
  for (let f = 0; f < n; f++) {
    const kind = only ?? pick(tables ? ['csv', 'dta', 'xlsx'] as const : ['csv', 'csv', 'dta', 'json', 'yaml', 'xlsx'] as const);
    // Of one column, or some shared, in any order, and its own
    const names = next() < 0.06 ? [pick(shared)] : [...shared.filter(() => next() < 0.75), ...Array.from({ length: Math.floor(next() * 3) }, (_, q) => 'm' + f + '_' + q)];
    if (!names.length) names.push('m' + f);
    if (next() < 0.3) names.reverse();
    const spans = kind === 'csv' && next() < 0.12;
    if (spans) names.push('95% CI', '');
    if (kind === 'csv' && next() < 0.04) names.push(names[0]);
    let own = ids.filter(() => next() >= lacking);
    if (next() < 0.2) own.reverse();
    if (next() < 0.1) own = own.map(id => (next() < 0.3 ? id + 'x' : id));
    // An id given again, a later row of it another's values
    if (own.length && next() < 0.12) own.push(pick(own));
    // A statistic's name, which makes a table read by column too, of whose
    // columns' rows one may be a row of another's
    if (next() < 0.06) own[0] = 'se';
    if (next() < 0.04) own.push('hh');
    const rows = [['id', ...names], ...own.map(id => [id, ...names.map((name, c) => (next() < changed ? pick(['7', '8', 'abc', '']) : String((ids.indexOf(id) + 2) * (shared.indexOf(name) + 3) + (shared.includes(name) ? 0 : c))))])];
    const name = 'f' + f + '.' + kind;
    files['/p/' + name] = moduleFile(next, { rows, kind }, cover);
    kinds.push(kind);
    if (cover) {
      listed.push(name + (kind === 'xlsx' || next() < 0.2 ? '' : ' prefix=S'));
      continue;
    }
    listed.push(name + (next() < 0.06 ? pick(['', ' prefix=m', ' prefix=S']) : prefix));
  }
  // A file listed again, in any place, now and then with its columns named
  // by another row
  if (next() < 0.15) listed.splice(Math.floor(next() * listed.length), 0, pick(listed).split(' header')[0] + (next() < 0.2 ? ' header-row=2' : ''));
  return { files, listed, kinds, dots };
}

describe('a document\'s values from several modules of one study, some of whose columns are shared', () => {
  test.each([1, 2, 3])('agree with the eager reader\'s where the workbooks\' first sheets are empty, on 700 random sets (seed %d)', seed => {
    const next = random(20271600 + seed);
    const counts = { given: 0, differ: 0, rows: 0, lazy: 0 };
    for (let i = 0; i < 700; i++) {
      const { files, listed, kinds } = moduleSet(next, true);
      if (!kinds.includes('xlsx') || kinds.every(kind => kind === 'xlsx')) continue;
      const read = (as: string) => readValues('---\nvalues: [' + listed.join(', ') + ']\n---\n', '/p/cover' + as + i + '.md', { resolveRelative: (_, relative) => '/p/' + relative, readFile: file => {
        const bytes = files[file];
        return bytes === undefined ? null : typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes.slice();
      } });
      const keys = ['S.p1', 'S.p1.hh', 'S.p1.1.hh', 'S.1.hh', 'S.q.1.est', 'p1.hh', 'T.p1.hh', 'S', 'S.hh'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(read('eager'), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(read('lazy'), keys);
      expect({ files, listed, ...lazy }).toEqual({ files, listed, ...eager });
      const messages = lazy.conflicts.map(([, message]) => message);
      if (lazy.warnings.some(warning => / is already given by /.test(warning))) counts.given++;
      if (messages.some(message => /^Value .* but .* so it shows/.test(message))) counts.differ++;
      if (messages.some(message => /^Row .* is given by /.test(message))) counts.rows++;
      counts.lazy++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { given: 200, differ: 200, rows: 100, lazy: 300 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  test.each([1, 2, 3])('agree with the eager reader\'s in every value, row, warning and conflict, in order, on 2500 random sets (seed %d)', seed => {
    const next = random(20270900 + seed);
    const counts = { csv: 0, dta: 0, json: 0, yaml: 0, xlsx: 0, mixed: 0, tables: 0, dots: 0, spans: 0, twice: 0, many: 0, given: 0, differ: 0, rows: 0, laterGives: 0, own: 0, columns: 0, shadowed: 0, prefixed: 0, alone: 0 };
    for (let i = 0; i < 2500; i++) {
      const { files, listed, kinds, dots } = moduleSet(next);
      const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => {
        const bytes = files[file];
        return bytes === undefined ? null : typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes.slice();
      } };
      const keys = ['p1', 'p1.hh', 'p1.1.hh', 'p1.1', '1.hh', 'q.1.est', 'm.p1.hh', 'S.p1.hh', 'p2.m1_0', 'se', 'hh', 'hh.p1'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ files, listed, ...lazy }).toEqual({ files, listed, ...eager });
      const messages = lazy.conflicts.map(([, message]) => message);
      const given = lazy.warnings.some(warning => / is already given by /.test(warning));
      const differ = messages.some(message => /^Value .* but .* so it shows/.test(message));
      const rows = messages.filter(message => /^Row .* is given by /.test(message));
      if (!given && !differ && !rows.length) continue;
      const one = new Set(kinds).size === 1;
      if (one) counts[kinds[0] as 'csv']++;
      else {
        counts.mixed++;
        if (!kinds.some(kind => kind === 'json' || kind === 'yaml')) counts.tables++;
      }
      if (dots && !kinds.some(kind => kind === 'json' || kind === 'yaml')) counts.dots++;
      if (kinds.every(kind => kind === 'csv') && Object.values(files).filter(text => typeof text === 'string' && text.includes('95% CI')).length > 1) counts.spans++;
      if (new Set(listed.map(line => line.split(' ')[0])).size < listed.length) counts.twice++;
      if (kinds.length > 9) counts.many++;
      if (given) counts.given++;
      if (differ) counts.differ++;
      if (rows.length) counts.rows++;
      // A row that differs from a file's past the first's, which gives none
      // of the fields that do
      if (rows.some(message => !message.includes('given by /p/' + listed[0].split(' ')[0]))) counts.laterGives++;
      if (messages.some(message => message.includes(', and the earlier '))) counts.own++;
      if (lazy.rowFields.some(row => row[4])) counts.columns++;
      if (lazy.shadowed.length) counts.shadowed++;
      if (listed.every(line => line.includes(' prefix='))) counts.prefixed++;
      if (messages.some(message => /^Value `[^.`]+` is /.test(message))) counts.alone++;
    }
    // Enough of each kind to test them at all
    const floors: typeof counts = { csv: 300, dta: 150, json: 150, yaml: 140, xlsx: 150, mixed: 600, tables: 330, dots: 330, spans: 35, twice: 220, many: 50, given: 1500, differ: 1100, rows: 1000, laterGives: 500, own: 90, columns: 270, shadowed: 3, prefixed: 400, alone: 90 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);
});

/** A random set of 2 to 5 files of different kinds, of the same few ids,
 *  most with a dot, some of which start others or end in a heading, as
 *  `p1.1.hh`: JSON and YAML files keyed by the id, the id's parts nested, or
 *  each value's whole key; tables of one sheet or more, with an interval's
 *  heading over two columns, a statistic's name for an id, an id given twice
 *  or none; some workbooks cut short */
function mixedSet(next: () => number) {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const plain = next() < 0.2, tricky = next() < 0.25;
  const ids = plain ? ['p1', 'p2', 'p3', '4'] : ['p1.1', 'p1.2', 'q.1', 'p2.10', '1.foreign', '2.5', ...(tricky ? ['p1', 'p1.1.hh', 'hh', 'S.p1.1', 'q', '1', 'x', 'x.2'] : [])];
  const columns = ['hh', 'est', 'se.x', 'conf.low', ...(tricky ? ['1', '1.hh', 'low', '_C', 'foreign.hh', 'foreign', '1.foreign.hh'] : [])];
  const spans = next() < 0.3, statistics = next() < 0.2;
  const changed = pick([0, 0.1, 0.4]);
  const prefix = next() < 0.75 ? '' : pick([' prefix=m', ' prefix=p1', ' prefix=S']);
  const files: Record<string, string | Uint8Array> = {}, listed: string[] = [], kinds: string[] = [];
  const cell = (id: string, name: string) => (next() < changed ? pick(['7', 'abc', '']) : String((ids.indexOf(id) + 2) * (columns.indexOf(name) + 3)));
  const rowsOf = (table: boolean) => {
    const names = columns.filter(() => next() < 0.55);
    if (!names.length) names.push('hh');
    if (table && spans && next() < 0.7) names.splice(next() < 0.7 ? 0 : names.length, 0, '95% CI', '');
    const own = ids.filter(() => next() < 0.7);
    if (table && statistics && next() < 0.6) own.splice(Math.floor(next() * own.length), 0, 'se');
    if (table && own.length && next() < 0.12) own.push(pick(own));
    if (table && next() < 0.08) own.push('hh', 'est');
    return [['id', ...names], ...own.map(id => [id, ...names.map(name => cell(id, name))])];
  };
  const n = pick([2, 2, 3, 3, 4, 5]);
  for (let f = 0; f < n; f++) {
    const kind = f === 0 ? pick(['csv', 'xlsx', 'json', 'yaml'] as const) : pick(['csv', 'xlsx', 'xlsx', 'json', 'yaml'] as const);
    const rows = rowsOf(kind === 'csv' || kind === 'xlsx');
    let bytes: string | Uint8Array;
    if (kind === 'json' || kind === 'yaml') {
      const shape = next();
      const object: Record<string, unknown> = {};
      const under = (parts: string[], value: unknown) => {
        let at = object;
        for (const part of parts.slice(0, -1)) at = (at[part] && typeof at[part] === 'object' ? at[part] : at[part] = {}) as Record<string, unknown>;
        if (!at[parts.at(-1)!]) at[parts.at(-1)!] = value;
      };
      for (const [id, ...values] of rows.slice(1)) {
        for (const [c, text] of values.entries()) {
          const name = rows[0][c + 1], value = /^\d+$/.test(text) ? Number(text) : text || null;
          under(shape < 0.5 ? [id, name] : shape < 0.65 ? [id + '.' + name] : shape < 0.85 ? [...id.split('.'), name] : ['S', id, name], value);
        }
      }
      if (next() < 0.05) object[pick(ids)] = 5;
      bytes = kind === 'json' ? next() < 0.15 ? JSON.stringify(rows.slice(1).map(([id, ...values]) => ({ term: id, ...Object.fromEntries(values.map((text, c) => [rows[0][c + 1], text])) }))) : JSON.stringify(object) : yamlOf(object, '');
    } else if (kind === 'csv') bytes = csvOfRows(rows);
    else {
      const sheets: Record<string, (string | number | null)[][]> = {};
      const names = pick([['S'], ['S'], ['T', 'S'], ['S', 'S.x'], ['p1', 'S'], ['T', 'q']]);
      for (const [s, name] of names.entries()) sheets[name] = (s ? rowsOf(true) : rows).map(row => row.map(text => (text === '' ? null : /^\d+$/.test(text) ? Number(text) : text)));
      bytes = workbookOf(JSON.stringify(sheets));
    }
    const name = 'f' + f + '.' + kind;
    files['/p/' + name] = bytes;
    kinds.push(kind);
    listed.push(name + (next() < 0.1 ? pick([' prefix=T', ' prefix=S', '']) : prefix));
  }
  if (next() < 0.05) listed.push(pick(listed));
  return { files, listed, kinds, most: next() < 0.12 ? 1 + Math.floor(next() * 25) : undefined };
}

/** An object as a YAML file, its names and text in quotes */
function yamlOf(object: Record<string, unknown>, indent: string): string {
  return Object.entries(object).map(([name, value]) => indent + JSON.stringify(name) + ':' + (value && typeof value === 'object' ? '\n' + yamlOf(value as Record<string, unknown>, indent + '  ') : ' ' + JSON.stringify(value) + '\n')).join('') || (indent ? '' : '{}\n');
}

describe('a document\'s values from files of different kinds, whose ids have dots', () => {
  afterEach(() => setWorkbookValues());
  test.each([1, 2, 3])('agree with the eager reader\'s in every value, row, warning and conflict, in order, on 3000 random sets (seed %d)', seed => {
    const next = random(20271200 + seed);
    const counts = { met: 0, csv: 0, book: 0, sheets: 0, sheetPrefixed: 0, dotted: 0, columns: 0, aliases: 0, twice: 0, cut: 0, tablesApart: 0, given: 0, differ: 0, rows: 0, laterGives: 0, shadowed: 0 };
    for (let i = 0; i < 3000; i++) {
      const { files, listed, kinds, most } = mixedSet(next);
      setWorkbookValues(most);
      const markdown = '---\nvalues: [' + listed.join(', ') + ']\n---\n';
      const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => {
        const bytes = files[file];
        return bytes === undefined ? null : typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes.slice();
      } };
      const keys = ['p1.1', 'p1.1.hh', '1.foreign.hh', 'S.x.hh', 'p1', 'p1.hh', 'S.p1.1.hh', 'q.1.est', '1.foreign.conf.low', 'm.p2.10.hh', 'se', 'hh', 'hh.p1.1', 'p1.1._C', 'T.q.1'];
      readTablesEagerly(true);
      const eager = orderedSnapshot(readValues(markdown, '/p/eager' + i + '.md', resolver), keys);
      readTablesEagerly(false);
      const lazy = orderedSnapshot(readValues(markdown, '/p/lazy' + i + '.md', resolver), keys);
      expect({ files, listed, most, ...lazy }).toEqual({ files, listed, most, ...eager });
      const tables = kinds.filter(kind => kind === 'csv' || kind === 'xlsx').length;
      if (!tables || tables === kinds.length) continue;
      const messages = lazy.conflicts.map(([, message]) => message);
      const given = lazy.warnings.some(warning => / is already given by /.test(warning));
      const differ = messages.some(message => /^Value .* but .* so it shows/.test(message));
      const rows = messages.filter(message => /^Row .* is given by /.test(message));
      if (!given && !differ && !rows.length && !lazy.shadowed.length) continue;
      const flats = kinds.map((kind, f) => {
        const bytes = files['/p/f' + f + '.' + kind];
        return (kind === 'xlsx' ? flattenWorkbook(bytes as Uint8Array) : kind === 'csv' ? flattenTable(bytes as string, ',') : kind === 'json' ? flattenJson(bytes as string) : flattenYaml(bytes as string)) as FlatValues;
      });
      if (!flats.every(hasPlaces)) continue;
      // Found by places, if any of its files may give another kind's keys
      counts.met++;
      const views = flats.map(({ lazy }) => lazy!.sources?.map(({ view }) => view) ?? (lazy!.view ? [lazy!.view] : []));
      if (kinds.includes('csv')) counts.csv++;
      if (kinds.includes('xlsx')) counts.book++;
      if (views.some(own => own.length > 2)) counts.sheets++;
      if (lazy.conflicts.some(([key]) => /^[ST]\./.test(key))) counts.sheetPrefixed++;
      if (views.flat().some(view => view.dotted)) counts.dotted++;
      if (views.flat().some(view => view.columnRows.size)) counts.columns++;
      if (views.flat().some(view => view.aliases.size)) counts.aliases++;
      if (views.flat().some(view => view.keys.repeated)) counts.twice++;
      if (lazy.warnings.some(warning => warning.includes('values by row and column'))) counts.cut++;
      if (tables > 1 && kinds.length > 3) counts.tablesApart++;
      if (given) counts.given++;
      if (differ) counts.differ++;
      if (rows.length) counts.rows++;
      if (rows.some(message => !message.includes('given by /p/' + listed[0].split(' ')[0]))) counts.laterGives++;
      if (lazy.shadowed.length) counts.shadowed++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify(counts));
    const floors: typeof counts = { met: 750, csv: 430, book: 530, sheets: 310, sheetPrefixed: 145, dotted: 530, columns: 195, aliases: 170, twice: 175, cut: 40, tablesApart: 250, given: 700, differ: 450, rows: 410, laterGives: 195, shadowed: 15 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);
});

test('a workbook\'s first sheet\'s row beside another sheet, whose name and row start with it, is met by each of their keys', () => {
  // Row `S.x` of the first, and sheet `S`'s row `x.b`, of `S.x.b.v`
  const book = workbookOf('{"T":[["id","c"],["S.x",1]],"S":[["id","v","w"],["x.b",2,3]]}');
  const files: Record<string, Uint8Array> = { '/p/a.xlsx': book, '/p/b.json': new TextEncoder().encode('{"S.x":{"b":{"v":9},"c":1}}') };
  const read = (eager: boolean) => {
    readTablesEagerly(eager);
    return orderedSnapshot(readValues('---\nvalues: [a.xlsx, b.json]\n---\n', '/p/' + eager + '.md', { resolveRelative: (_, relative) => '/p/' + relative, readFile: file => files[file]?.slice() ?? null }), ['S.x', 'S.x.b', 'S.x.b.v']);
  };
  const eager = read(true), lazy = read(false);
  expect(lazy).toEqual(eager);
  expect(hasPlaces(flattenWorkbook(book) as FlatValues)).toBe(true);
  expect(lazy.conflicts.map(([key]) => key)).toEqual(['S.x.b', 'S.x.b.v']);
});

describe('a document\'s values from many files that share rows and a column', () => {
  const rowsOf = (n: number, id: (r: number) => string | number, names: string[], cell: (r: number, c: number) => number) => [['id', ...names], ...Array.from({ length: n }, (_, r) => [id(r), ...names.map((_, c) => cell(r, c))])];
  const text = (rows: (string | number)[][]) => rows.map(row => row.join(',')).join('\n') + '\n';
  const own = (f: number, count: number) => Array.from({ length: count }, (_, c) => 'm' + f + '_' + c);
  const stats = ['base', 'lfc', 'se', 'stat', 'p', 'padj'];
  const many = (count: number, make: (f: number) => string | Uint8Array) => Array.from({ length: count }, (_, f) => make(f));
  const module = (f: number, n: number, id: (r: number) => string | number = r => 100_001 + r) => rowsOf(n, id, ['hhid', ...own(f, 8)], (r, c) => (c ? (r * (c + f)) % 100 / 10 : r >> 2));
  const contrast = (f: number, n: number, id: (r: number) => string) => rowsOf(n, id, stats, (r, c) => (r * 7 + c * 3 + f * 11) % 1000 / 8);
  const json = (rows: (string | number)[][]) => JSON.stringify(Object.fromEntries(rows.slice(1).map(row => [row[0], Object.fromEntries(rows[0].slice(1).map((name, c) => [name, row[c + 1]]))])));
  const xlsx = (rows: (string | number)[][]) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'S');
    return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  };
  // Six times as long on CI, whose machines are about that much slower
  const within = (ms: number) => (process.env.CI ? 6 * ms : ms);
  // Each under 0.5 s, where every earlier file's whole row made for each
  // row, or a look in each file for each key, took 3 or more
  test.each<[string, string, () => (string | Uint8Array)[]]>([
    ['20 .dta modules of 5000 people', 'dta', () => many(20, f => {
      const rows = module(f, 5000);
      return writeDta({ variables: rows[0].map((name, c) => ({ name: String(name), values: rows.slice(1).map(row => Number(row[c])), format: '%10.0g' })), timestamp: '01 Jan 2026 00:00' });
    })],
    ['20 CSV modules of 20,000 people', 'csv', () => many(20, f => text(module(f, 20_000)))],
    ['20 CSV modules of 10,000 people whose ids have dots', 'csv', () => many(20, f => text(module(f, 10_000, r => 's' + r % 50 + '.' + r)))],
    ['20 CSV modules of 10,000 people beside an interval\'s two columns', 'csv', () => many(20, f => text(module(f, 10_000)).split('\n').map((line, i) => line && line + (i ? ',1,2' : ',95% CI,')).join('\n'))],
    ['12 workbooks of 2000 people', 'xlsx', () => many(12, f => xlsx(module(f, 2000)))],
    ['20 CSV contrasts of 22,000 genes', 'csv', () => many(20, f => text(contrast(f, 22_000, r => 'ENSG' + r + '.' + r % 9)))],
    ['40 JSON modules of 5000 people', 'json', () => many(40, f => json(module(f, 5000)))],
    ['24 modules, JSON and a table read by column in turn', 'csv', () => many(24, f => (f % 2 ? text(module(f, 5000, r => (r ? r : 'se'))) : json(module(f, 5000, r => r || 'se'))))],
    ['300,000 rows whose ids have dots, then 100 files of columns of their own', 'csv', () => many(101, f => (f ? text(rowsOf(5, r => 's.' + r, own(f, 50).concat('hh'), (r, c) => r * c)) : 'id,hh\n' + Array.from({ length: 300_000 }, (_, r) => 's.' + r + ',' + r % 7).join('\n') + '\n'))],
    ['3 CSV files, 3 JSON files and 3 workbooks of 8000 genes whose ids have dots, keyed by them in each', 'csv', () => many(9, f => {
      const rows = contrast(f, 8000, r => 'ENSG' + r + '.' + r % 9);
      return f < 3 ? text(rows) : f < 6 ? json(rows) : xlsx(rows);
    })],
    ['60 JSON files and tables in turn, of 1500 ids of their own, whose ids have dots', 'csv', () => many(60, f => (f % 2 ? text : json)(contrast(f, 1500, r => 's' + (f >> 1) + '.' + r)))],
    ['a workbook of 300 sheets, a row named as each, then 5 JSON files of their keys', 'xlsx', () => many(6, f => {
      if (f) return JSON.stringify(Object.fromEntries(Array.from({ length: 300 }, (_, s) => ['S' + s, { ['p.' + f]: { v: s, w: 1 }, 'p.1': { v: s } }])));
      const book = XLSX.utils.book_new();
      for (let s = 0; s < 300; s++) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['id', 'v', 'w'], ...(s ? [1, 2, 3, 4].map(r => ['p.' + r, r, s]) : Array.from({ length: 300 }, (_, r) => ['S' + r, r, r]))]), 'S' + s);
      return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
    })],
    ['a table and 5 JSON files of 40 ids of 4000 dots', 'csv', () => many(6, f => (f ? json : text)(rowsOf(40, r => 'a' + r % 5 + '.b'.repeat(4000) + r, ['v', 'w'], (r, c) => (c ? r * f : r))))],
    ['2 Stata matrices of 40,000 columns under two header rows', 'csv', () => many(2, f => [Array.from({ length: 40_001 }, (_, c) => (c ? 'eq' + c % 2 : '')), Array.from({ length: 40_001 }, (_, c) => (c ? 'v' + c : '')), ...['b', 'se', 'z'].map((key, r) => [key, ...Array.from({ length: 40_000 }, (_, c) => (c * 7 + r * f) % 100)])].map(row => row.join(',')).join('\n') + '\n')],
    // Its keys one of each term in turn, each term's of 500 models
    ['a modelsummary table of 500 models and a JSON file by model', 'csv', () => [
      'part,term,statistic,' + Array.from({ length: 500 }, (_, m) => 'm' + m).join(',') + '\n' + Array.from({ length: 20 }, (_, t) => 'estimates,t' + t + ',estimate,' + Array.from({ length: 500 }, (_, m) => t + m).join(',')).join('\n') + '\n',
      // Twice, as a model's value gives way to another file's unwarned of
      ...many(2, () => JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, m) => Array.from({ length: 20 }, (_, t) => ['t' + t + '.m' + m, -1])).flat()))),
    ]],
    ['4 modelsummary tables of 3000 terms', 'csv', () => many(4, f => 'part,term,statistic,(1),(2)\n' + Array.from({ length: 6000 }, (_, r) => ['estimates', 'x' + (r >> 1) + (r % 6 < 2 ? '.sq' : ''), r % 2 ? 'std.error' : 'estimate', r % 7 ? r : r + f, r].join(',')).join('\n') + '\n')],
    ['40 JSON files of 1500 rows of names <65 and >65', 'json', () => many(40, f => JSON.stringify(Object.fromEntries(Array.from({ length: 1500 }, (_, r) => ['r' + r, { '<65': r, '>65': r + 1, n: r % 7 ? r : r + f }]))))],
    ['600 small CSV files of the same rows', 'csv', () => many(600, f => text(rowsOf(100, r => 'r' + r, ['v', 'w'], (r, c) => (c && f === 599 ? -1 : r))))],
  ])('is read in time in their number: %s', (_, ending, make) => {
    const texts = make();
    const names = texts.map((text, f) => 'f' + f + '.' + (typeof text !== 'string' ? (ending === 'dta' ? ending : 'xlsx') : text.startsWith('{') ? 'json' : ending));
    const files = Object.fromEntries(texts.map((text, f) => ['/p/' + names[f], typeof text === 'string' ? new TextEncoder().encode(text) : text]));
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => files[file] ?? null };
    const start = performance.now();
    const set = readValues('---\nvalues: [' + names.join(', ') + ']\n---\n', '/p/many.md', resolver);
    const took = performance.now() - start;
    expect(set.unread).toEqual([]);
    expect(set.warnings.length + set.conflicts.size).toBeGreaterThan(20);
    expect(took < within(1500) ? 'in time' : took).toBe('in time');
  }, 120_000);

  test('lists its values, as a completion does, in time in their number', () => {
    const files = Object.fromEntries(Array.from({ length: 200 }, (_, f) => ['/p/l' + f + '.csv', new TextEncoder().encode(text(rowsOf(1000, r => 'r' + r, ['hh', 'v' + f, 'w' + f], (r, c) => (c ? r * f : r))))]));
    const set = readValues('---\nvalues: [' + Array.from({ length: 200 }, (_, f) => 'l' + f + '.csv').join(', ') + ']\n---\n', '/p/listed.md', { resolveRelative: (_, relative) => '/p/' + relative, readFile: file => files[file] ?? null });
    const start = performance.now();
    expect(set.values.size).toBe(401_000);
    // Under 0.2 s, where a look in each earlier file for each key took 7
    const took = performance.now() - start;
    expect(took < within(2000) ? 'in time' : took).toBe('in time');
  }, 120_000);
});

describe('a values file read eagerly', () => {
  test.each(EAGER_REASONS)('for %s, as of %j, is told why', (reason, text, read) => {
    const reasons: EagerReason[] = [];
    onEagerRead(why => reasons.push(why));
    try {
      read(text);
    } finally {
      onEagerRead(why => eagerReads.set(why, (eagerReads.get(why) ?? 0) + 1));
    }
    expect(reasons).toEqual([reason]);
  });
});

// After whichever tests ran, as CI runs this file in parts (scripts/test-shard.ts)
afterAll(() => {
  const allowed = new Set(EAGER_REASONS.map(([reason]) => reason));
  const unlisted = [...eagerReads.keys()].filter(reason => !allowed.has(reason));
  expect(unlisted).toEqual([]);
});
