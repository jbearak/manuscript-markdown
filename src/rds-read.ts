// Reads .rds files' values and tables without R, as the JSON that
// rds-script.ts has R write of them: the same names, numbers and text, which
// rds-read.test.ts checks against R's own. Both name what they do alike
// (plain, frame, tableOf), so a change to one is made to the other. It runs
// nothing a file holds. Loaded the first time an .rds file is read
// (out/rds-read.js, see esbuild.mjs).
//
// What only R can show ends in NeedsR: a model or a test, which
// broom::tidy() reads with its package's methods, and a column of a class
// that shows its text its own way, as zoo's months. A file's values are read
// here or by R, all of them, as each is a key. Its tables are each their
// own, so a table is read here though a model is beside it.
import {
  classesOf, formatExponential, formatFixed, formatG, isNA, isVector, NA_INTEGER, numberAt, RDataError, readRData, textAt, vectorLength,
  type RAttributes, type RList, type RNumbers, type RValue, type RVector,
} from '@jbearak/r-data-parser';
import type { RdsColumn, RdsTable } from './rds-tables';

/** The most a file may hold once decompressed, as it's read while the
 *  editor waits: R reads a larger one, in the background. Less where it's
 *  compressed with bzip2 or xz, which take a second for that much. */
const MAX_BYTES = 64 * 1_048_576;
const MAX_SLOW_BYTES = 8 * 1_048_576;
const isSlow = (file: Uint8Array): boolean => file[0] === 0x42 && file[1] === 0x5a || file[0] === 0xfd && file[1] === 0x37;

/** R's to read */
export class NeedsR extends Error {}

/** The most values written out, in all, of vectors that a file holds as a few
 *  numbers however long they are, as 1:n, and in cells of several */
const MAX_WRITTEN_OUT = 8_000_000;
let writtenOut = 0;
/** The characters that cells of several may still have, in the tables that
 *  are shown, and in all of them */
let cellText = 0;
let allCellText = 0;
function writeOut(count: number): void {
  if (writtenOut + count > MAX_WRITTEN_OUT) throw new Error('it holds more than can be shown');
  writtenOut += count;
}
/** The most columns made of all a file's tables, each of which is made though
 *  its table may then be left to R. Their JSON has room for far fewer. */
const MAX_COLUMNS = 2_000_000;
let columnsMade = 0;
/** The length of `value`, counted where it's written out, a text as several,
 *  as it takes that much longer to make and more to hold */
function lengthOf(value: RVector): number {
  const length = vectorLength(value);
  if (value.type === 'sequence') writeOut(length);
  else if (value.type === 'numberText') writeOut((isDouble(value.numbers) ? 5 : 3) * length);
  return length;
}

const attribute = (value: RValue, name: string): RValue | undefined => value.attributes?.get(name);
const inherits = (value: RValue, ...names: string[]): boolean => classesOf(value).some(name => names.includes(name));
/** The text of an attribute, as names, or undefined where it has none */
function texts(value: RValue | undefined): (string | null)[] | undefined {
  if (value?.type !== 'character' && value?.type !== 'numberText') return undefined;
  return Array.from({ length: lengthOf(value) }, (_, i) => textAt(value, i));
}
function numbers(value: RValue | undefined): number[] {
  if (value?.type !== 'integer' && value?.type !== 'double' && value?.type !== 'sequence') return [];
  return Array.from({ length: lengthOf(value) }, (_, i) => numberAt(value, i));
}
/** The most dimensions of an array, whose JSON has as many lists in lists */
const MAX_DIMENSIONS = 32;
/** Its dimensions, or none, whose product is its length */
function dims(value: RValue): number[] {
  if (value.type !== 'list' && !isVector(value)) return [];
  const own = attribute(value, 'dim');
  if (own && isNumbers(own) && vectorLength(own) > MAX_DIMENSIONS) throw new Error('it holds an array of more than ' + MAX_DIMENSIONS + ' dimensions');
  const sizes = numbers(own);
  const length = value.type === 'list' ? value.length : vectorLength(value);
  if (sizes.length && !(sizes.every(size => size >= 0) && sizes.reduce((product, size) => product * size, 1) === length)) throw new Error('it is damaged or incomplete');
  return sizes;
}
const dimnames = (value: RValue): RValue[] => {
  const names = attribute(value, 'dimnames');
  return names?.type === 'list' ? [...names.values] : [];
};
/** A list's names, which are its only dimension's where it has one, as
 *  tapply() and by() give, or undefined */
const namesOf = (value: RList): (string | null)[] | undefined => texts(dims(value).length === 1 ? dimnames(value)[0] : attribute(value, 'names'));
const isNumbers = (value: RValue): value is RNumbers => value.type === 'integer' || value.type === 'double' || value.type === 'sequence';
type DataFrame = RList & { readonly attributes: RAttributes };
const isDataFrame = (value: RValue): value is DataFrame => value.type === 'list' && inherits(value, 'data.frame') && value.attributes!.has('row.names');
/** R's is.numeric(), for a vector that isn't text */
const isNumeric = (value: RValue): value is RNumbers => isNumbers(value) && !inherits(value, 'factor', 'Date', 'POSIXct', 'POSIXt', 'difftime');

/** Whether R's is.na() is true of the number at each place */
function missingIn(value: RNumbers): (i: number) => boolean {
  if (inherits(value, 'integer64') && value.type === 'double') return i => integer64(value.values, i) === null;
  return value.type === 'integer' ? i => value.values[i] === NA_INTEGER : i => Number.isNaN(numberAt(value, i));
}
/** Whether it's R's NA, and not NaN */
const isNaIn = (value: RNumbers): (i: number) => boolean => value.type === 'double' ? i => isNA(value.values, i) : missingIn(value);
const isDouble = (value: RNumbers): boolean => (value.type === 'sequence' ? value.of : value.type) === 'double';

/** The digits of bit64's integer at `i`, whose bits are a double's */
function integer64(values: Float64Array, i: number): string | null {
  const integer = new DataView(values.buffer, values.byteOffset).getBigInt64(8 * i, true);
  return integer === -(2n ** 63n) ? null : String(integer);
}

// --- Text as R's format() gives it

/** format()'s text of doubles, all to as many decimals, or all with an
 *  exponent where that's shorter by more than `scipen`, and of `digits`
 *  significant digits at most, without the spaces that line them up */
function formatted(numbers: number[], digits: number, scipen = 0): string[] {
  // Not -0, which format() writes as 0
  const values = numbers.map(value => value + 0);
  let decimals = 0, significant = 1, left = 1, exponent = 1;
  const negative = values.some(value => value < 0) ? 1 : 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    const [mantissa, power] = formatExponential(value, digits - 1).split('e');
    const own = value === 0 ? 1 : mantissa.replace(/^-/, '').replace(/\.?0+$/, '').replace('.', '').length;
    decimals = Math.max(decimals, own - 1 - Number(power));
    significant = Math.max(significant, own);
    left = Math.max(left, (value < 0 ? 1 : 0) + Math.max(1, Number(power) + 1));
    if (Math.abs(Number(power)) >= 100) exponent = 2;
  }
  const fixed = left + decimals + (decimals ? 1 : 0);
  const scientific = negative + (significant > 1 ? significant + 1 : 1) + 3 + exponent;
  return values.map(value => fixed <= scientific + scipen ? formatFixed(value, decimals) : formatExponential(value, significant - 1));
}

/** Text of each number with a value, null of a missing one. A date or time
 *  that's infinite, or NaN and not NA, is its name, and none of `write`'s. */
function present(value: RNumbers, write: (numbers: number[]) => string[], dates = false): (string | null)[] {
  const all = numbers(value);
  const [missing, isNa] = [missingIn(value), isNaIn(value)];
  const other = (i: number) => dates && !Number.isFinite(all[i]) && !isNa(i);
  const written = write(all.filter((_, i) => !missing(i) && !other(i)));
  let next = 0;
  return all.map((one, i) => other(i) ? formatG(one, 1) : missing(i) ? null : written[next++]);
}

/** R's round(), which makes a half even */
const halfToEven = (value: number): number => Math.abs(value % 1) === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);

const two = (part: number): string => String(part).padStart(2, '0');

/** A date's text by its days since 1970. R's own of a year with fewer digits
 *  or more depends on the computer. */
function dateText(days: number): string {
  const date = new Date(Math.floor(days) * 86_400_000);
  const year = date.getUTCFullYear();
  if (!(year >= 1000 && year <= 9999)) throw new NeedsR();
  return date.toISOString().slice(0, 10);
}

/** A zone R and we name alike, as Europe/Paris. R reads another, as CST or
 *  +05:30, as something else than its name says, or by the computer it's on. */
const ZONE = /^[A-Z][A-Za-z]+\/[A-Z]/;

/** Times' text, in their own zone or the computer's, with whole seconds:
 *  without a time of day where none has one, or, `apart`, where it hasn't */
function timeTexts(value: RNumbers, apart = false): (string | null)[] {
  const zone = texts(attribute(value, 'tzone'))?.[0] || undefined;
  let parts: (seconds: number) => string;
  if (zone === 'UTC' || zone === 'GMT') parts = seconds => dateText(seconds / 86_400) + ' ' + new Date(seconds * 1000).toISOString().slice(11, 19);
  else {
    if (zone && !ZONE.test(zone)) throw new NeedsR();
    let format: Intl.DateTimeFormat;
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      throw new NeedsR();
    }
    parts = seconds => {
      // Before 1902, where zones' own rules differ between R's data and ours
      if (!(seconds > -2_145_916_800 && seconds < 253_370_764_800)) throw new NeedsR();
      const at = Object.fromEntries(format.formatToParts(seconds * 1000).map(({ type, value }) => [type, value]));
      return at.year + '-' + at.month + '-' + at.day + ' ' + at.hour + ':' + at.minute + ':' + at.second;
    };
  }
  return present(value, all => {
    const written = all.map(seconds => parts(Math.floor(seconds)));
    // Less than a second after midnight is a time of day too
    const midnight = written.map((text, i) => text.endsWith(' 00:00:00') && Number.isInteger(all[i]));
    const none = midnight.every(Boolean);
    return written.map((text, i) => (apart ? midnight[i] : none) ? text.slice(0, 10) : text);
  }, true);
}

/** Lengths of time: with their unit, or as hms shows them, 01:02:03 */
function differenceTexts(value: RNumbers): (string | null)[] {
  if (!inherits(value, 'hms')) {
    const unit = texts(attribute(value, 'units'))?.[0];
    if (!unit) throw new NeedsR();
    return present(value, all => (isDouble(value) ? formatted(all, 15) : all.map(String)).map(text => text + ' ' + unit));
  }
  return present(value, all => {
    const micro = all.map(seconds => halfToEven(seconds * 1e6));
    // Less than a millionth of a second, which hms shows in a way of its own
    if (micro.some((ticks, i) => !Number.isSafeInteger(ticks) || ticks % 1e6 === 0 && ticks !== all[i] * 1e6)) throw new NeedsR();
    const fractions = micro.map(ticks => Math.abs(ticks) % 1e6 / 1e6);
    const decimals = Math.min(6, Math.max(0, (formatted(fractions, 7, 100)[0]?.length ?? 0) - 2));
    return micro.map((ticks, i) => {
      const seconds = Math.floor(Math.abs(ticks) / 1e6);
      return (ticks < 0 ? '-' : '') + two(Math.floor(seconds / 3600)) + ':' + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60) + (decimals ? formatFixed(fractions[i], decimals).slice(1) : '');
    });
  });
}

/** What as.character() gives of the script's atom(): text for what isn't a
 *  number or a logical, or undefined for those */
function textOf(value: RVector): (string | null)[] | undefined {
  if (value.type === 'character' || value.type === 'numberText') return texts(value);
  // R's to write, and seldom what a paper shows
  if (value.type === 'complex' || value.type === 'raw') throw new NeedsR();
  if (!isNumbers(value)) return undefined;
  if (inherits(value, 'factor')) {
    const levels = texts(attribute(value, 'levels')) ?? [];
    return numbers(value).map(code => levels[code - 1] ?? null);
  }
  // Which R formats one by one, in a way of its own
  if (inherits(value, 'AsIs') && inherits(value, 'Date', 'POSIXct', 'difftime')) throw new NeedsR();
  if (inherits(value, 'Date')) return present(value, all => all.map(dateText), true);
  if (inherits(value, 'POSIXct')) return timeTexts(value);
  if (inherits(value, 'difftime')) return differenceTexts(value);
  return undefined;
}

// --- The values

/** The names of JSON's keys as jsonlite writes them: a place for a missing
 *  one, and each once */
const keysOf = (names: (string | null)[]): string[] => unique(names.map((name, i) => name || String(i + 1)));

/** Each name once, as R's make.unique() has them, to which a missing one
 *  is a name too */
function unique<T extends string | null>(keys: T[]): (T | string)[] {
  const used = new Set<string | null>(keys);
  if (used.size === keys.length) return keys;
  const met = new Set<T>();
  const next = new Map<T, number>();
  return keys.map(key => {
    if (!met.has(key)) {
      met.add(key);
      return key;
    }
    let count = next.get(key) ?? 1;
    const name = key ?? 'NA';
    while (used.has(name + '.' + count)) count++;
    next.set(key, count + 1);
    used.add(name + '.' + count);
    return name + '.' + count;
  });
}

const array = (items: string[]): string => '[' + items.join(',') + ']';

class ValuesWriter {
  /** How many values were written, and how many objects left out */
  kept = 0;
  left = 0;
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  /** Refuses more than the JSON may have, before it's made */
  private take(count: number): void {
    this.bytes += count;
    if (this.bytes > this.maxBytes) throw this.tooLarge();
  }

  /** Refuses `count` more, as take(), which counts them later */
  private check(count: number): void {
    if (this.bytes + count > this.maxBytes) throw this.tooLarge();
  }

  tooLarge(): Error {
    return new Error('its values are more than the ' + this.maxBytes / 1_048_576 + ' MB a values file can be, as JSON. Save only what the text needs');
  }

  /** The JSON of each value of a vector, `apart` where each is written with
   *  no thought of the others, as those of a named one are */
  private cells(value: RVector, apart = false): string[] {
    this.take(2 * vectorLength(value));
    // All of these are made at once: each at least "0 days", or "2024-01-01",
    // or with the time of day, where one has seconds
    if (isNumbers(value) && inherits(value, 'Date', 'POSIXct', 'difftime')) {
      const missing = missingIn(value);
      let count = 0, seconds = false;
      for (let i = 0; i < vectorLength(value); i++) {
        const one = numberAt(value, i);
        if (missing(i) || !Number.isFinite(one)) continue;
        count++;
        if (one % 60 !== 0) seconds = true;
      }
      // But the two taken above
      this.check(count * (inherits(value, 'difftime') ? 5 : inherits(value, 'POSIXct') && seconds && !apart ? 20 : 11));
    }
    const text = apart && isNumbers(value) && inherits(value, 'POSIXct') && !inherits(value, 'AsIs') ? timeTexts(value, true) : textOf(value);
    let cells: string[];
    // Counted one by one, as many can be one long text, a factor's level
    if (text) {
      return text.map(one => {
        const cell = one === null ? 'null' : JSON.stringify(one);
        this.take(Buffer.byteLength(cell) - 1);
        return cell;
      });
    }
    if (value.type === 'logical') cells = Array.from(value.values, one => one === NA_INTEGER ? 'null' : one ? 'true' : 'false');
    else {
      const [double, missing] = [isDouble(value as RNumbers), missingIn(value as RNumbers)];
      if (inherits(value, 'integer64')) {
        if (value.type !== 'double' || inherits(value, 'AsIs')) throw new NeedsR();
        cells = Array.from(value.values, (_, i) => integer64(value.values, i) ?? 'null');
      } else {
        return numbers(value).map((one, i) => {
          const cell = missing(i) ? 'null' : Number.isFinite(one) ? double ? formatG(one, 15) : String(one) : one > 0 ? '"Inf"' : '"-Inf"';
          this.take(cell.length - 1);
          return cell;
        });
      }
    }
    this.take(cells.reduce((sum, cell) => sum + cell.length, 0) - cells.length);
    return cells;
  }

  /** A matrix or an array as its rows, from `offset`, whose values are `step` apart */
  private nested(cells: string[], sizes: number[], offset = 0, step = 1): string {
    this.take(2);
    const [size, ...rest] = sizes;
    return array(Array.from({ length: size }, (_, i) => rest.length ? this.nested(cells, rest, offset + i * step, step * size) : cells[offset + i * step]));
  }

  /** Names as JSON's keys, and their bytes */
  private keys(names: (string | null)[]): { keys: string[]; bytes: number } {
    // Before a name given many times is made as many
    let bytes = 0;
    for (const name of names) bytes += name?.length ?? 0;
    if (bytes > this.maxBytes) throw this.tooLarge();
    bytes = 0;
    return { keys: keysOf(names).map(name => {
      const key = JSON.stringify(name) + ':';
      bytes += Buffer.byteLength(key);
      // Once here, as they're written at least that often
      if (bytes > this.maxBytes) throw this.tooLarge();
      return key;
    }), bytes };
  }

  private object({ keys, bytes }: { keys: string[]; bytes: number }, items: string[]): string {
    this.take(bytes);
    return '{' + keys.map((key, i) => key + items[i]).join(',') + '}';
  }

  /** A table()'s counts by their categories, a dimension at a time, whose
   *  names are written again in each category of the ones before */
  private counts(cells: string[], sizes: number[], names: { keys: string[]; bytes: number }[], offset = 0, step = 1): string {
    const [size, ...rest] = sizes;
    return this.object(names[0], Array.from({ length: size }, (_, i) => rest.length ? this.counts(cells, rest, names.slice(1), offset + i * step, step * size) : cells[offset + i * step]));
  }

  private vector(value: RVector): string {
    const sizes = dims(value);
    if (sizes.length) {
      if (sizes.includes(0) || inherits(value, 'integer64', 'Date', 'POSIXct')) throw new NeedsR();
      return this.nested(this.cells(value), sizes);
    }
    const names = texts(attribute(value, 'names'));
    // R counts a missing name as one
    if (names?.some(name => name !== '')) return this.object(this.keys(names), this.cells(value, true));
    const cells = this.cells(value);
    // As R's script writes one that's infinite, which is a list there
    return cells.length === 1 && !(isNumeric(value) && /^"-?Inf"$/.test(cells[0])) ? cells[0] : array(cells);
  }

  /** A data frame's rows, each an object of its columns, or an array where
   *  they have no names */
  private rows(value: RList): string[] {
    const count = rowCount(value);
    let names = texts(attribute(value, 'names'));
    if (!value.values.length || names && names.length !== value.values.length) throw new NeedsR();
    const columns = value.values.map(column => {
      if (isDataFrame(column)) return this.rows(column);
      if (column.type === 'list' && !inherits(column, 'POSIXlt')) return column.values.map(item => this.plain(item));
      if (!isVector(column)) throw new NeedsR();
      const [rows, ...rest] = dims(column);
      if (rest.length && (rest.includes(0) || inherits(column, 'integer64', 'Date', 'POSIXct'))) throw new NeedsR();
      const cells = this.cells(column);
      if (rows === undefined || !rest.length) return cells;
      return Array.from({ length: rows }, (_, i) => this.nested(cells, rest, i, rows));
    });
    if (columns.some(column => column.length !== count)) throw new NeedsR();
    if (!names) return Array.from({ length: count }, (_, i) => array(columns.map(column => column[i])));
    const rowNames = texts(attribute(value, 'row.names'));
    if (rowNames && !rowNames.every(name => /^\d+$/.test(name ?? 'NA'))) {
      const at = names.indexOf('_row');
      const cells = rowNames.map(name => JSON.stringify(name));
      if (at < 0) {
        // As R names a data frame's columns when one is added
        names = [...unique(names), '_row'];
        columns.push(cells);
      } else columns[at] = cells;
    }
    const { keys, bytes } = this.keys(names);
    this.take(count * bytes);
    return Array.from({ length: count }, (_, i) => '{' + keys.map((key, k) => key + columns[k][i]).join(',') + '}');
  }

  plain(value: RValue): string {
    this.take(2);
    if (value.type === 'null') return '{}';
    if (value.type === 'symbol' || value.type === 'other' && ['function', 'environment', 'language', 'pointer'].includes(value.kind)) {
      this.left++;
      return '{}';
    }
    if (isDataFrame(value)) {
      this.kept++;
      return array(this.rows(value));
    }
    if (isVector(value)) {
      this.kept++;
      const sizes = dims(value);
      const names = dimnames(value).map(texts);
      if (inherits(value, 'table') && sizes.length && names.length && names.every(name => name !== undefined)) {
        if (sizes.includes(0)) throw new NeedsR();
        return this.counts(this.cells(value), sizes, names.map(one => this.keys(one!.map(name => name ?? 'NA'))));
      }
      return this.vector(value);
    }
    if (value.type === 'pairlist' && !classesOf(value).length) return this.items(value.values, value.tags.some(tag => tag) ? value.tags.map(tag => tag ?? '') : undefined);
    if (value.type === 'list' && (!classesOf(value).length || inherits(value, 'list'))) return this.items(value.values, namesOf(value));
    throw new NeedsR();
  }

  private items(values: readonly RValue[], names: (string | null)[] | undefined): string {
    const items = values.map(item => this.plain(item));
    return names ? this.object(this.keys(names), items) : array(items);
  }
}

/** The rows R counts by a data frame's row names, which it writes as NA and
 *  their number where they're 1 to that */
function rowCount(frame: RList): number {
  const names = attribute(frame, 'row.names')!;
  if (!isVector(names)) return 0;
  if (names.type === 'integer' && names.values.length === 2 && names.values[0] === NA_INTEGER) return Math.abs(names.values[1]);
  return vectorLength(names);
}

function valuesOf(value: RValue, maxBytes: number): string {
  const writer = new ValuesWriter(maxBytes);
  const json = writer.plain(value);
  if (Buffer.byteLength(json) > maxBytes) throw writer.tooLarge();
  if (!writer.kept) throw new Error(writer.left ? 'it holds nothing but functions, environments, calls or formulas, which aren\'t values' : 'it holds no values');
  return json;
}

// --- The tables an embed can name

// Classes whose numbers or text are shown as those of a column with none, as
// plain_classes in rds-script.ts
const PLAIN_CLASSES = new Set(['AsIs', 'integer', 'double', 'numeric', 'character', 'logical', 'list', 'factor', 'ordered', 'table', 'noquote', 'summaryDefault', 'labelled', 'haven_labelled', 'haven_labelled_spss', 'vctrs_vctr', 'vctrs_list_of', 'integer64', 'Date', 'IDate', 'POSIXct', 'POSIXlt', 'POSIXt', 'difftime', 'hms']);
/** Whether its class may show it as text of its own, which R alone knows */
const hasOwnText = (value: RValue): boolean => classesOf(value).some(name => !PLAIN_CLASSES.has(name));

const count = (number: number): string => number.toLocaleString('en-US');
/** Why a table can't be shown, as R's script says it */
const cannot = (message: string): Error => new Error(message);

/** A column as text, its numbers in full, and those that a label is shown
 *  for in "labels" */
function columnOf(value: RVector, name: string): RdsColumn {
  if (hasOwnText(value)) throw new NeedsR();
  if (inherits(value, 'integer64')) {
    if (value.type !== 'double') throw new NeedsR();
    return { name, type: 'number', values: Array.from(value.values, (_, i) => integer64(value.values, i)) };
  }
  let column: RdsColumn;
  if (isNumeric(value)) {
    const isNa = isNaIn(value);
    column = { name, type: 'number', values: numbers(value).map((one, i) => isNa(i) ? 'NA' : formatG(one, 17)) };
  }
  else if (value.type === 'logical') column = { name, type: 'text', values: Array.from(value.values, one => one === NA_INTEGER ? null : one ? 'TRUE' : 'FALSE') };
  else column = { name, type: 'text', values: textOf(value)! };
  const known = inherits(value, 'haven_labelled') ? attribute(value, 'labels') : undefined;
  // Not an environment, whose own names every column could share
  if (known && !isVector(known)) throw new NeedsR();
  const names = known && texts(attribute(known, 'names'));
  if (known && names) {
    const keys = isNumbers(known) ? numbers(known) : texts(known);
    const own = isNumbers(value) ? numbers(value) : texts(value);
    if (!keys || !own || isNumbers(known) !== isNumbers(value)) throw new NeedsR();
    // The first of two for one value
    const labelOf = new Map<string | number | null, string | null>();
    keys.forEach((key, i) => { if (!labelOf.has(key)) labelOf.set(key, names[i] ?? null); });
    const missing = isNumbers(value) ? missingIn(value) : () => false;
    const labels = own.map((one, i) => one === null || missing(i) ? null : labelOf.get(one) ?? null);
    if (labels.some(label => label !== null)) column.labels = labels;
  }
  return column;
}

/** Numbers in a cell of several, to 7 digits, but never as 1e+05 */
function short(value: RNumbers): string[] {
  const [isNa, double] = [isNaIn(value), isDouble(value)];
  return numbers(value).map((one, i) => {
    if (isNa(i)) return 'NA';
    if (!double) return String(one);
    return formatted([one], 7, Math.abs(one) >= 1e-5 && Math.abs(one) < 1e15 ? 100 : 0)[0];
  });
}

/** A list's items as a column: numbers where each is one, else their text */
function itemsOf(list: RList, name: string): RdsColumn {
  const items = list.values.map(item => item.type === 'null' || item.type === 'list' && !item.values.length || isVector(item) && !vectorLength(item) ? undefined : item);
  const vectors = items.filter(item => item !== undefined);
  if (vectors.some(item => item.type === 'other' && !['function', 'environment', 'language'].includes(item.kind))) throw new NeedsR();
  if (!vectors.every(isVector)) throw cannot('Its column "' + name + '" holds data frames, lists or other objects, which a table can\'t show.');
  if (vectors.every(item => vectorLength(item) === 1 && (isNumbers(item) && !classesOf(item).length || item.type === 'logical' && item.values[0] === NA_INTEGER))) {
    return { name, type: 'number', values: items.map(item => !item || item.type === 'logical' ? 'NA' : columnOf(item as RVector, name).values[0]) };
  }
  return { name, type: 'text', values: items.map(item => {
    const vector = item as RVector | undefined;
    if (!vector) return null;
    if (vectorLength(vector) > 1) writeOut(10 * vectorLength(vector));
    // A time in a list is written otherwise than one in a column
    if (hasOwnText(vector) || inherits(vector, 'POSIXct')) throw new NeedsR();
    const written = isNumeric(vector) && !inherits(vector, 'integer64') ? short(vector) : columnOf(vector, name).values;
    if (written.length === 1 && (written[0] === null || isNumeric(vector) && written[0] === 'NA')) return null;
    // As many can be one long text, a factor's level
    const length = written.reduce((sum, text) => sum + 2 + (text?.length ?? 2), 0);
    if (length > cellText || length > allCellText) throw new Error('it holds more than can be shown');
    cellText -= length;
    allCellText -= length;
    return written.map(text => text ?? 'NA').join(', ');
  }) };
}

/** `length` values of a matrix from `start`, of its class, as a column */
function slice(value: RVector, start: number, length: number): RVector {
  const kept = attribute(value, 'class');
  const attributes = kept && !inherits(value, 'table') && !hasOwnText(value) ? new Map([['class', kept]]) : undefined;
  switch (value.type) {
    case 'character': return { type: 'character', values: value.values.slice(start, start + length), attributes };
    case 'numberText': return { type: 'character', values: Array.from({ length }, (_, i) => textAt(value, start + i)), attributes };
    case 'logical': return { type: 'logical', values: value.values.slice(start, start + length), attributes };
    case 'integer': return { type: 'integer', values: value.values.slice(start, start + length), attributes };
    case 'double': return { type: 'double', values: value.values.slice(start, start + length), attributes };
    case 'sequence': return { ...value, start: numberAt(value, start), length, attributes };
    default: throw new NeedsR();
  }
}

/** The columns of a data frame or a matrix, and of any that is itself a
 *  column, by both names */
function columnsOf(value: RList | RVector, within?: string): { name: string; value: RList | RVector }[] {
  const named = (name: string | null | undefined, i: number) => (within === undefined ? '' : within + '.') + (name === undefined ? String(i + 1) : name ?? 'NA');
  const sizes = dims(value);
  if (sizes.length > 2) throw cannot('Its column "' + within + '" is an array of ' + sizes.length + ' dimensions, which a table can\'t show.');
  if (isDataFrame(value)) {
    const names = texts(attribute(value, 'names'));
    return value.values.flatMap((column, i) => {
      const name = named(names?.[i], i);
      if (column.type !== 'list' && !isVector(column)) throw new NeedsR();
      if (!isDataFrame(column) && dims(column).length < 2) return [{ name, value: column }];
      // One text a row, as survival shows its times
      if (!isDataFrame(column) && hasOwnText(column)) throw new NeedsR();
      return columnsOf(column, name);
    });
  }
  if (value.type === 'list') throw new NeedsR();
  const [rows, count] = sizes;
  // Which leaves out the units
  if (inherits(value, 'difftime')) throw new NeedsR();
  const factor = inherits(value, 'factor') ? textOf(value) : undefined;
  const all: RVector = factor ? { type: 'character', values: factor } : value;
  const names = texts(dimnames(value)[1]);
  return Array.from({ length: count }, (_, j) => ({ name: named(names?.[j], j), value: slice(all, j * rows, rows) }));
}

/** How many columns columnsOf gives, counted before they're made, as a few
 *  numbers can be a matrix of any size */
function columnCount(value: RList | RVector): number {
  if (isDataFrame(value)) return value.values.reduce((sum, column) => sum + (isDataFrame(column) || isVector(column) && dims(column).length === 2 ? columnCount(column) : 1), 0);
  return dims(value)[1] ?? 1;
}

function tableOf(value: RList | RVector, maxCells: number): { header: boolean; rows: number; columns: RdsColumn[] } {
  let header = true, corner = '';
  let names: (string | null)[] | undefined;
  let columns: { name: string; value: RList | RVector }[];
  const rows = isDataFrame(value) ? rowCount(value) : dims(value)[0];
  const check = () => {
    const total = columnCount(value);
    const size = rows * (total + (names ? 1 : 0));
    if (size > maxCells) throw cannot('It has ' + count(size) + ' cells, and an embedded table can have up to ' + count(maxCells) + '. Save only the rows and columns the paper shows.');
    if (total > maxCells) throw cannot('It has ' + count(total) + ' columns, more than a table can show.');
    if ((columnsMade += total) > MAX_COLUMNS) throw new Error('it holds more than can be shown');
  };
  if (isDataFrame(value)) {
    names = texts(attribute(value, 'row.names'));
    // Not those R numbers itself
    if (names?.every((name, i) => name === String(i + 1))) names = undefined;
    check();
    columns = columnsOf(value);
  } else {
    if (value.type === 'list' || inherits(value, 'ftable')) throw new NeedsR();
    const all = dimnames(value);
    names = texts(all[0]);
    // Not the names of an environment, which every table could share
    const own = attribute(value, 'dimnames') ?? value;
    corner = own.type === 'list' || isVector(own) ? texts(attribute(own, 'names'))?.[0] ?? '' : '';
    check();
    const second = dims(value)[1];
    // A table() of one variable, as as.data.frame() has it
    if (second === undefined) columns = [{ name: 'Freq', value: slice(value, 0, rows) }];
    else {
      header = texts(all[1]) !== undefined;
      columns = columnsOf(value);
    }
  }
  if (!columns.length) throw cannot('It has no columns.');
  // Damaged, or of a class that isn't what it says
  if (columns.some(({ value: column }) => (column.type === 'list' ? column.values.length : vectorLength(column)) !== rows)) throw new NeedsR();
  const shown = columns.map(({ name, value: column }) => {
    if (column.type !== 'list') return columnOf(column, name);
    if (hasOwnText(column) || inherits(column, 'POSIXlt')) throw new NeedsR();
    return itemsOf(column, name);
  });
  return { header, rows, columns: names ? [{ name: corner, type: 'text', values: names }, ...shown] : shown };
}

/** Each table in the file, by its names in lists, joined with dots, and its
 *  place in the file's own list, from 1 */
function tablesOf(value: RValue, maxBytes: number, maxCells: number): string {
  const found: string[] = [];
  let bytes = '{"tables":[]}'.length;
  const take = (more: number) => {
    bytes += more;
    if (bytes > maxBytes) throw new Error('its tables are more than the ' + maxBytes / 1_048_576 + ' MB they can be, as JSON. Save only those the paper shows');
  };
  const add = (at: (string | number)[], place: number, numbered: boolean, make: () => ReturnType<typeof tableOf>, other = false) => {
    let made: object;
    const before = cellText;
    try {
      made = make();
    } catch (error) {
      if (error instanceof RangeError) throw error;
      // What the others may have, with none of it shown
      cellText = before;
      made = error instanceof NeedsR ? { needsR: true } : { error: (error as Error).message };
    }
    const table = { name: at.join('.'), ...(at.length < 2 ? { place } : {}), ...(numbered ? { numbered: true } : {}), ...(other ? { other: true } : {}), ...made } as RdsTable;
    // Before it's written, as many cells can be one long text, a factor's level
    let cells = 0;
    if ('columns' in table) for (const { name, values, labels } of table.columns) for (const texts of [[name], values, labels ?? []]) for (const text of texts) cells += text?.length ?? 0;
    if (bytes + cells > maxBytes) take(cells);
    const json = JSON.stringify(table);
    take(Buffer.byteLength(json) + (found.length ? 1 : 0));
    found.push(json);
  };
  const walk = (one: RValue, at: (string | number)[], place: number, numbered = false): void => {
    const sizes = dims(one);
    if (isDataFrame(one) || (one.type === 'list' || isVector(one)) && (sizes.length === 2 || inherits(one, 'table') && sizes.length === 1)) {
      add(at, place, numbered, () => tableOf(one as RList | RVector, maxCells));
    } else if ((one.type === 'list' && !inherits(one, 'gt_tbl') || one.type === 'pairlist') && (!classesOf(one).length || inherits(one, 'list', 'by'))) {
      const names = one.type === 'list' ? namesOf(one) : one.tags;
      one.values.forEach((item, i) => walk(item, [...at, names?.[i] || i + 1], i + 1, numbered || !names?.[i]));
    } else if (isVector(one) || one.type === 'null' || one.type === 'symbol' || one.type === 'other' && (['function', 'language', 'pointer'].includes(one.kind) || one.kind === 'environment' && !classesOf(one).length)) {
      add(at, place, numbered, () => { throw cannot('It isn\'t a data frame, a matrix or a model.'); }, true);
    } else {
      add(at, place, numbered, () => {
        if (inherits(one, 'gt_tbl')) throw cannot('It is a gt table. Save the data frame it\'s made from instead, or gt::extract_body() of it.');
        throw new NeedsR();
      });
    }
  };
  walk(value, [], 1);
  return '{"tables":[' + found.join(',') + ']}';
}

/** The JSON of the values, or the tables, of the .rds file whose bytes are
 *  `file`. Throws NeedsR where R alone can read it, and otherwise why it
 *  can't be read. */
export function readRds(file: Uint8Array, part: 'values' | 'tables', { maxBytes, maxCells }: { maxBytes: number; maxCells: number }): string {
  writtenOut = columnsMade = 0;
  cellText = maxBytes;
  allCellText = 8 * maxBytes;
  let read: ReturnType<typeof readRData>;
  try {
    read = readRData(file, { maxBytes: isSlow(file) ? MAX_SLOW_BYTES : MAX_BYTES });
  } catch (error) {
    // What R may still read, or has the memory for
    if (error instanceof RDataError && (error.code === 'too-large' || error.code === 'unsupported')) throw new NeedsR();
    throw error;
  }
  if (read.format === 'rda') throw new Error('it\'s an .rda file, as save() writes, not one of saveRDS()');
  // Text in an encoding R may know
  if (read.unknownEncoding !== undefined) throw new NeedsR();
  const [{ value }] = read.objects;
  try {
    return part === 'values' ? valuesOf(value, maxBytes) : tablesOf(value, maxBytes, maxCells);
  } catch (error) {
    if (error instanceof RangeError) throw new Error(/stack/i.test(error.message) ? 'its lists are nested too deeply' : 'it holds more than can be shown', { cause: error });
    throw error;
  }
}
