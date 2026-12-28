import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { parsed, tables } from '../test/fixtures/rds/same';
import { createEmbedFileCache } from './embed-file-cache';
import { preprocessEmbedsTracked, rdsEmbedsOf } from './embed-preprocess';
import { MAX_EMBED_CELLS } from './html-table-parser';
import { NeedsR, readRds } from './rds-read';
import { MAX_RDS_JSON_BYTES, type RdsPart } from './rds-values';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import { MAX_VALUES_FILE_BYTES, rdsFilesOf, readValues, shownValue } from './values';

// .rds files read without R, against what R wrote of them (see make.R beside
// them, and scripts/rds-parity.ts, which checks any others where there's R).
const fixtures = join(import.meta.dir, '../test/fixtures/rds');
const bytes = (name: string) => fs.readFileSync(join(fixtures, name));
const theirs = (name: string) => fs.readFileSync(join(fixtures, name), 'utf8').trim();
const limits = { maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS };
const paper = join(fixtures, 'paper.md');
/** What asks R, and which files it was asked for */
function asking() {
  const asked: string[] = [];
  const { resolver } = createEmbedFileCache({ rdsJson: (path, part) => { asked.push(part + ' ' + path); return { message: 'asked R' }; } });
  return { asked, resolver };
}
const embed = (option: string, name = 'beside.rds') => {
  const { asked, resolver } = asking();
  return { ...preprocessEmbedsTracked('<!-- embed: ' + name + ' ' + option + ' -->', resolver, paper), asked };
};

describe('an .rds file read without R', () => {
  test('gives the values R does', () => {
    for (const name of ['columns', 'lists', 'own_ways']) {
      expect(parsed(readRds(bytes(name + '.rds'), 'values', limits))).toEqual(parsed(theirs(name + '.values.json')));
    }
    expect(() => readRds(bytes('function.rds'), 'values', limits)).toThrow('it holds nothing but functions');
    expect(theirs('function.values.txt')).toStartWith('It holds nothing but functions');
  });

  test('gives the tables R does, but for a model', () => {
    for (const [name, left] of [['columns', 0], ['lists', 0], ['own_ways', 0], ['by', 0], ['zones', 2], ['function', 0], ['beside', 1], ['model', 1]] as const) {
      const all = tables(readRds(bytes(name + '.rds'), 'tables', limits), theirs(name + '.tables.json'));
      expect(all.length).toBeGreaterThan(0);
      for (const { ours, theirs, same } of all) if (!same) expect(ours).toEqual(theirs);
      expect(all.filter(({ same }) => same === 'left to R')).toHaveLength(left);
    }
  });

  test('shows no value or table larger than it may be, whatever its file\'s size, but those beside it', () => {
    expect(bytes('vast.rds').length).toBeLessThan(1000);
    expect(() => readRds(bytes('vast.rds'), 'values', limits)).toThrow('its values are more than the 16 MB a values file can be, as JSON');
    const { tables } = JSON.parse(readRds(bytes('vast.rds'), 'tables', limits)) as { tables: { name: string; error?: string; rows?: number }[] };
    expect(tables.map(({ name, error, rows }) => [name, error ?? rows])).toEqual([
      ['wide', 'It has 300,000,000 cells, and an embedded table can have up to 100,000. Save only the rows and columns the paper shows.'],
      ['none', 'It has 300,000,000 columns, more than a table can show.'],
      ['cell', 'it holds more than can be shown'],
      ['cars', 2],
    ]);
  });

  // Each a small file that would take gigabytes, or minutes, to write out
  for (const [name, values, tables] of [
    ['level', 'its values are more than the 16 MB', 'its tables are more than the 16 MB'],
    ['names', 'its values are more than the 16 MB', undefined],
    ['columns', undefined, 'its tables are more than the 16 MB'],
    ['dims', 'it holds an array of more than 32 dimensions', 'it holds an array of more than 32 dimensions'],
    ['numbers', 'its values are more than the 16 MB', undefined],
    ['tags', 'its values are more than the 16 MB', 'its tables are more than the 16 MB'],
    ['cell', 'its values are more than the 16 MB', undefined],
    ['depth', 'its values are more than the 16 MB', undefined],
  ] as const) {
    test('stops writing one of vast ' + name + ' at what it may hold', () => {
      expect(bytes('vast_' + name + '.rds').length).toBeLessThan(100_000);
      for (const [part, why] of [['values', values], ['tables', tables]] as const) {
        const write = () => readRds(bytes('vast_' + name + '.rds'), part, limits);
        if (why) expect(write).toThrow(why); else expect(write().length).toBeLessThanOrEqual(limits.maxBytes);
      }
    });
  }

  test('makes no more columns than can be shown, of tables left to R', () => {
    const { tables } = JSON.parse(readRds(bytes('vast_left.rds'), 'tables', limits)) as { tables: { needsR?: boolean; error?: string }[] };
    expect(tables).toHaveLength(30);
    expect([tables[0].needsR, tables.at(-1)!.error]).toEqual([true, 'it holds more than can be shown']);
  });

  test('shows a table after one that holds too much', () => {
    const { tables } = JSON.parse(readRds(bytes('sibling.rds'), 'tables', limits)) as { tables: { error?: string; columns?: { values: string[] }[] }[] };
    expect(tables.map(({ error, columns }) => error ?? columns![0].values)).toEqual(['it holds more than can be shown', ['a, b']]);
  });

  // An environment is stored once, and each use of it as four bytes
  test('doesn\'t read an environment\'s many names, or classes, at each use of it', () => {
    const words = (...numbers: number[]) => { const all = Buffer.alloc(4 * numbers.length); numbers.forEach((one, i) => all.writeInt32BE(one, 4 * i)); return all; };
    const text = (value: string) => Buffer.concat([words(262_153, value.length), Buffer.from(value)]);
    const [one, environment] = [words(525, 1, 7), words(1 << 8 | 255)];
    // `uses` of an environment whose attribute `name` is `length` texts
    const file = (name: string, length: number, uses: number, use: (pairs: (values: Record<string, Buffer>) => Buffer) => Buffer) => {
      // Attributes, each name written in full once: `used` are those so far, after the environment
      const used = [''];
      const pairs = (values: Record<string, Buffer>) => Buffer.concat([...Object.entries(values).flatMap(([name, value]) => {
        const at = used.indexOf(name) + 1;
        if (!at) used.push(name);
        return [words(1026), at ? words(at << 8 | 255) : Buffer.concat([words(1), text(name)]), value];
      }), words(254)]);
      const many = Buffer.concat([words(16, length), Buffer.alloc(9 * length, text('a'))]);
      const list = [words(4, 0, 242, 254, 254), pairs({ [name]: many }), ...Array.from({ length: uses }, () => use(pairs))];
      return Buffer.concat([Buffer.from('X\n'), words(3, 0x40300, 0x30500, 5), Buffer.from('UTF-8'), words(19, uses + 1), ...list]);
    };
    const [square, texts] = [words(13, 2, 1, 1), (value: string) => Buffer.concat([words(16, 1), text(value)])];
    // A data frame whose one column is `column`
    const frame = (pairs: (values: Record<string, Buffer>) => Buffer, ...column: Buffer[]) => Buffer.concat([words(787, 1), ...column, pairs({ names: texts('x'), 'row.names': words(13, 1, 1), class: texts('data.frame') })]);
    for (const [name, use, shown] of [
      ['class', () => environment, 'needsR'],
      ['names', pairs => Buffer.concat([one, pairs({ dim: square, dimnames: environment })]), 'columns'],
      ['names', pairs => frame(pairs, one, pairs({ labels: environment })), 'columns'],
      ['names', pairs => frame(pairs, one, pairs({ labels: environment, class: texts('haven_labelled') })), 'needsR'],
    ] as [string, Parameters<typeof file>[3], string][]) {
      const { tables } = JSON.parse(readRds(file(name, 3, 2, use), 'tables', limits)) as { tables: object[] };
      expect(tables).toHaveLength(3);
      expect(tables[2]).toHaveProperty(shown);
      expect(growthOverSixteenfold(n => { const given = file(name, 40 * n, n, use); return fastestRun(() => readRds(given, 'tables', limits)); }, 100)).toBeLessThan(GROWTH_LIMIT);
    }
  }, 60_000);

  test('writes a long run of times, or of numbers', () => {
    expect((JSON.parse(readRds(bytes('many_numbers.rds'), 'values', limits)) as number[]).at(-1)).toBe(500_000);
    expect((JSON.parse(readRds(bytes('many_times.rds'), 'values', limits)) as string[]).at(-1)).toBe('1970-01-09 02:26:40');
    expect((JSON.parse(readRds(bytes('many_missing.rds'), 'values', limits)) as unknown[]).slice(-2)).toEqual([null, '1970-01-01']);
  });

  for (const [what, name] of [['', 'beside_raw.rds'], [' that need R', 'model_raw.rds']]) test('reads no more files' + what + ' than a document may', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'rds-many-'));
    try {
      // A table or a model, and 50 MB beside it: the same with b = raw(5e7), as it's stored
      const small = gunzipSync(bytes(name));
      const raw = small.lastIndexOf(Buffer.from([0, 0, 0, 24, 0, 0, 0, 1]));
      const big = Buffer.concat([small.subarray(0, raw + 4), Buffer.from([2, 250, 240, 128]), Buffer.alloc(50_000_000), small.subarray(raw + 9)]);
      const names = ['a', 'b', 'c', 'd'].map(name => name + '.rds');
      for (const name of names) fs.writeFileSync(join(dir, name), big);
      const read: string[] = [];
      const { resolver } = createEmbedFileCache({ rdsJson: () => ({ file: join(fixtures, 'columns.tables.json') }) });
      const counted = { ...resolver, readFile: (path: string, maxBytes?: number) => { const got = resolver.readFile(path, maxBytes); if (got && path.endsWith('.rds')) read.push(path); return got; } };
      const { output } = preprocessEmbedsTracked(names.flatMap(name => ['<!-- embed: ' + name + ' -->', '', '<!-- embed: ' + name + ' sheet=1 -->', '']).join('\n'), counted, join(dir, 'paper.md'));
      expect(output.match(/<table/g)).toHaveLength(4);
      expect(output.match(/would read more than 128 MB/g)).toHaveLength(4);
      expect(new Set(read)).toEqual(new Set(names.slice(0, 2).map(name => join(dir, name))));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('shows its values, and its tables, with R never asked for', () => {
    const { asked, resolver } = asking();
    const set = readValues('---\nvalues: lists.rds\n---\n', paper, resolver);
    expect(set.warnings).toEqual([]);
    expect(['age.estimate', 'coef.wt', 'counts.y.f', 'n', 'who'].map(key => shownValue(set, key, {}).text)).toEqual(['41.237', '-5.25', '1', '1250', 'é "q" ']);
    // As one with no R at all does
    expect(readValues('---\nvalues: lists.rds\n---\n', paper, createEmbedFileCache().resolver).values.size).toBe(set.values.size);
    const { output, warnings } = preprocessEmbedsTracked('<!-- embed: lists.rds sheet=grid -->\n\n<!-- embed: lists.rds sheet=cars -->', resolver, paper);
    expect(warnings).toEqual([]);
    expect(output).toContain('Datsun 710');
    expect(output).toContain('<span class="mm-missing-value">NA</span>');
    expect(asked).toEqual([]);
    expect(rdsFilesOf('---\nvalues: lists.rds\n---\n', paper, resolver)).toEqual([]);
  });

  test('leaves a model\'s values to R, with all of its file\'s', () => {
    const { asked, resolver } = asking();
    expect(() => readRds(bytes('beside.rds'), 'values', limits)).toThrow(NeedsR);
    expect(readValues('---\nvalues: beside.rds\n---\n', paper, resolver).warnings).toEqual(['asked R']);
    expect(asked).toEqual(['values ' + join(fixtures, 'beside.rds')]);
    expect(rdsFilesOf('---\nvalues: [beside.rds, lists.rds, gone.rds]\n---\n', paper, resolver)).toEqual([join(fixtures, 'beside.rds')]);
    expect(readValues('---\nvalues: beside.rds\n---\n', paper, createEmbedFileCache().resolver).warnings[0]).toContain('it holds a model, or something else that only R can read, and running R is off');
  });

  test('leaves only a model\'s table to R, and shows the others beside it', () => {
    for (const option of ['', 'sheet=cars', 'sheet=1', 'sheet=CARS']) {
      const { output, asked } = embed(option);
      expect(output).toContain('Mazda RX4');
      expect(asked).toEqual([]);
    }
    expect(embed('sheet=none').output).toContain('it has no table &quot;none&quot;. Its tables: cars, fit');
    expect(embed('sheet=n').output).toContain('It isn\'t a data frame, a matrix or a model.');
    for (const option of ['sheet=fit', 'sheet=2']) expect(embed(option)).toMatchObject({ output: expect.stringContaining('asked R'), asked: ['tables ' + join(fixtures, 'beside.rds')] });
    const { resolver } = asking();
    expect(rdsEmbedsOf('<!-- embed: lists.rds sheet=cars -->\n\n<!-- embed: beside.rds sheet=cars -->', paper, resolver)).toEqual([]);
    expect(rdsEmbedsOf('<!-- embed: beside.rds sheet=cars -->\n\n<!-- embed: beside.rds sheet=fit -->', paper, resolver)).toEqual([join(fixtures, 'beside.rds')]);
  });

  describe('that can\'t be', () => {
    let dir: string;
    beforeAll(() => { dir = fs.mkdtempSync(join(tmpdir(), 'rds-read-')); });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
    const shown = (file: Uint8Array, part: RdsPart) => {
      const { asked, resolver } = asking();
      fs.writeFileSync(join(dir, 'a.rds'), file);
      const text = part === 'values' ? readValues('---\nvalues: a.rds\n---\n', join(dir, 'paper.md'), resolver).warnings.join() : preprocessEmbedsTracked('<!-- embed: a.rds -->', resolver, join(dir, 'paper.md')).output;
      return { text, asked: asked.length };
    };

    test('says why, asking R nothing, where the file is damaged or isn\'t R\'s', () => {
      for (const [file, why] of [
        [Buffer.from('text'), 'it is not a file saveRDS() or save() wrote'],
        [bytes('lists.rds').subarray(0, 300), 'its compressed data is damaged or incomplete'],
        [gzipSync(gunzipSync(bytes('lists.rds')).subarray(0, 900)), 'it is damaged or incomplete'],
      ] as const) {
        expect(shown(file, 'values')).toEqual({ text: 'Values file a.rds wasn\'t read: ' + why + '.', asked: 0 });
        expect(shown(file, 'tables')).toEqual({ text: '<p><strong>Error: could not embed a.rds — ' + why + '</strong></p>', asked: 0 });
      }
    });

    test('leaves one that\'s too large to R', () => {
      // 65 MB of one number, decompressed
      const header = gunzipSync(bytes('function.rds')).subarray(0, 23);
      const count = Buffer.from([0, 0, 0, 14, 0, 0, 0, 0]);
      count.writeInt32BE(65 * 131_072, 4);
      expect(shown(gzipSync(Buffer.concat([header, count, Buffer.alloc(65 * 1_048_576)])), 'values')).toEqual({ text: 'asked R', asked: 1 });
    }, 20_000);
  });

  test('gives no more JSON than a values file can hold, from a file of any size', () => {
    expect(MAX_RDS_JSON_BYTES).toBe(MAX_VALUES_FILE_BYTES);
    // 1:1000000000, which R stores as three numbers
    const whole = gunzipSync(bytes('columns.rds'));
    expect(whole.length).toBeGreaterThan(0);
    const text = (name: string) => [Buffer.from([0, 0, 0, 1, 0, 4, 0, 9]), Buffer.from([0, 0, 0, name.length]), Buffer.from(name)];
    const int = (value: number) => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b; };
    const double = (value: number) => { const b = Buffer.alloc(8); b.writeDoubleBE(value); return b; };
    const sequence = Buffer.concat([
      whole.subarray(0, 23), int(238), int(2), ...text('compact_intseq'), int(2), ...text('base'), int(2), int(13), int(1), int(13), int(254),
      int(14), int(3), double(1e9), double(1), double(1), int(254),
    ]);
    expect(() => readRds(sequence, 'values', limits)).toThrow('its values are more than the 16 MB a values file can be, as JSON');
  });
});
