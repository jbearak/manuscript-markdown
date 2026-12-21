import { afterEach, describe, expect, test } from 'bun:test';
import { MISSING, writeDta } from '@jbearak/dta-parser';
import { lazyValueTable, valueTable } from './dta-parser';
import { flattenDta, flattenTable, readTablesEagerly, readValues, resolveValue, type FlatValues, type ValueSet } from './values';

// The lazy reader of plain tables (see lazyTable) against the eager one,
// tableEntries and flattenTree, which it must agree with in every key,
// value, parent, line, row, cell, header and warning, on tables plain and
// not, as the eager reader is the oracle.

afterEach(() => readTablesEagerly(false));

/** A seeded generator, so a failure can be run again */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const KEYS = ['age', 'sex', 'wt', 'hp', 'x', 'y', 'a.b', 'estimate', 'b', '(Intercept)', 'group 1', 'r1', 'r2', 'r3', 'n', ''];
const NAMES = ['estimate', 'std.error', 'p.value', 'conf.low', 'conf.high', 'n', 'mean', 'sd', 'value', 'c1', 'c2', 'c3', '2019', 'part', 'term', 'statistic', 'ci', 'lo', 'hi', '', 'x:y'];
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
/** A field's cells below it, a run of rows with no key, as their values */
const belows = (field: { below?: { value: { kind: string; text?: string }; below?: unknown } } | undefined) => {
  const out: unknown[] = [];
  for (let at = field?.below; at; at = at.below as typeof at) out.push(shown(at.value));
  return out.join('|');
};

function snapshot(flat: FlatValues) {
  return {
    // In their order too, which completions list
    order: [...flat.values.keys()],
    rowOrder: [...flat.rows.keys()],
    values: [...flat.values.entries()].map(([key, field]) => [key, shown(field.value), field.parent ?? '', field.name ?? '', field.line, belows(field)]).sort(),
    rows: [...flat.rows.entries()].map(([key, row]) => [key, row.line, [...row.fields].map(([name, field]) => [name, shown(field.value), field.line, belows(field)])]).sort(),
    cells: [...(flat.cells ?? new Map()).entries()].map(([address, field]) => [address, shown(field.value), field.line, belows(field)]).sort(),
    lists: [...flat.lists.keys()].sort(),
    headers: (flat.headers ?? []).map(header => JSON.stringify(header)).sort(),
    warnings: flat.warnings,
    conflicts: [...(flat.conflicts ?? [])].sort(),
  };
}

describe('the lazy reader of a plain table', () => {
  test('agrees with the eager one on 600 random tables, plain and not', () => {
    const next = random(20261221);
    let lazy = 0;
    for (let i = 0; i < 600; i++) {
      const text = table(next);
      for (const headerRow of [undefined, 0]) {
        readTablesEagerly(true);
        const eager = flattenTable(text, ',', headerRow);
        readTablesEagerly(false);
        const read = flattenTable(text, ',', headerRow);
        if (read.lazy) lazy++;
        expect({ text, headerRow, ...snapshot(read) }).toEqual({ text, headerRow, ...snapshot(eager) });
      }
    }
    // Enough of them plain to test the lazy reader at all
    expect(lazy).toBeGreaterThan(300);
  });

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
    conflicts: [...set.conflicts].sort(),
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
  });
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
  });
});

describe('a document\'s values read again', () => {
  test('are the set read before, from files read again into new arrays, past a read of text with no frontmatter', () => {
    let reads = 0;
    const resolver = {
      resolveRelative: (_: string, relative: string) => '/p/' + relative,
      // Each read a new array, as a file read from disk again is
      readFile: (file: string) => { reads++; return file === '/p/m.csv' ? new TextEncoder().encode('term,estimate\nage,1\n') : null; },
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
    // A file whose bytes changed is read again
    const changed = { ...resolver, readFile: (file: string) => (file === '/p/m.csv' ? new TextEncoder().encode('term,estimate\nage,2\n') : null) };
    expect(readValues(markdown, '/p/memo.md', changed)).not.toBe(first);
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
    expect(read.warnings.filter(warning => warning.endsWith('the first is used.')).length).toBe(21);
    expect(read.warnings.at(-1)).toBe('19 more values are given twice, each the same both times; the first is used.');
    const table = 'id,a\n' + Array.from({ length: 30 }, (_, r) => 'r' + r + ',1').join('\n') + '\n';
    const resolver = { resolveRelative: (_: string, relative: string) => '/p/' + relative, readFile: (file: string) => (file === '/p/x.csv' || file === '/p/y.csv' ? new TextEncoder().encode(table) : null) };
    const set = readValues('---\nvalues: [x.csv, y.csv]\n---\n', '/p/twice.md', resolver);
    expect(set.warnings.filter(warning => warning.includes('is already given by')).length).toBe(20);
    // A one-column table's row gives its value by its key too: 60 in all
    expect(set.warnings).toContain('40 more values in y.csv are already given by an earlier file, which is used. Give one file a prefix= to keep both.');
  });
});
