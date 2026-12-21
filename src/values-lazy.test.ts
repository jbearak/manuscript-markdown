import { afterEach, describe, expect, test } from 'bun:test';
import { flattenTable, readTablesEagerly, readValues, resolveValue, type FlatValues, type ValueSet } from './values';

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
  const plain = next() < 0.6;
  const names: string[] = [];
  while (names.length < columns) {
    const name = plain ? 'c' + names.length + pick(['', '_v', 'x']) : pick(NAMES);
    if (!plain || !names.includes(name)) names.push(name);
  }
  const lines = [[pick(plain ? ['term', 'id', ''] : ['term', 'id', '', 'part']), ...names].join(',')];
  const rows = 1 + Math.floor(next() * 8);
  const used = new Set<string>();
  for (let r = 0; r < rows; r++) {
    let key = plain ? 'k' + r : pick(KEYS);
    if (plain && used.has(key)) key += 'z';
    used.add(key);
    // A row short of the header, or past it, as a trailing comma makes one
    const width = columns - (next() < 0.1 ? 1 : 0) + (next() < 0.1 ? 1 + Math.floor(next() * 2) : 0);
    const cells = Array.from({ length: width }, () => pick(VALUES));
    lines.push([key, ...cells].join(',') + (next() < 0.05 ? ',' : ''));
  }
  return lines.join(next() < 0.5 ? '\n' : '\r\n') + (next() < 0.5 ? '\n' : '');
}

const shown = (value: { kind: string; text?: string } | undefined) => value && value.kind + ':' + (value.text ?? '');

function snapshot(flat: FlatValues) {
  return {
    // In their order too, which completions list
    order: [...flat.values.keys()],
    rowOrder: [...flat.rows.keys()],
    values: [...flat.values.entries()].map(([key, field]) => [key, shown(field.value), field.parent ?? '', field.name ?? '', field.line]).sort(),
    rows: [...flat.rows.entries()].map(([key, row]) => [key, row.line, [...row.fields].map(([name, field]) => [name, shown(field.value), field.line])]).sort(),
    cells: [...(flat.cells ?? new Map()).entries()].map(([address, field]) => [address, shown(field.value), field.line]).sort(),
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
