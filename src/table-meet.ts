// Where a table gives the rows and values earlier tables of its prefix do,
// found in time in the tables' cells, not in their number twice over: a
// survey saved as twelve modules, each of the same 30,000 people and a
// household's id, compared each person's row with every earlier module's
// whole row, each number of it formatted, though only the id could differ
// (see TablesMet). values.ts warns of what's found, and marks its conflicts.
import { isAsciiSpace, rangeHash, sameValue } from './value-meet';
import type { TableGrid, TableView } from './values';

type TextCells = NonNullable<TableGrid['source']>;

/** Whether two CSV cells whose values are plainValue's of their texts as
 *  written (see TableGrid.plain) give the same value: their texts trimmed
 *  the same, compared in place; or undefined where either starts or ends
 *  in a character past ASCII, which may be a space trim() takes */
export function samePlainText(a: TextCells, ra: number, ca: number, b: TextCells, rb: number, cb: number): boolean | undefined {
  const x = a.source, y = b.source;
  let i = a.start(ra, ca), iEnd = a.end(ra, ca), j = b.start(rb, cb), jEnd = b.end(rb, cb);
  while (i < iEnd && isAsciiSpace(x.charCodeAt(i))) i++;
  while (iEnd > i && isAsciiSpace(x.charCodeAt(iEnd - 1))) iEnd--;
  while (j < jEnd && isAsciiSpace(y.charCodeAt(j))) j++;
  while (jEnd > j && isAsciiSpace(y.charCodeAt(jEnd - 1))) jEnd--;
  if (i < iEnd && (x.charCodeAt(i) > 127 || x.charCodeAt(iEnd - 1) > 127)) return undefined;
  if (j < jEnd && (y.charCodeAt(j) > 127 || y.charCodeAt(jEnd - 1) > 127)) return undefined;
  return sameText(x, i, iEnd, y, j, jEnd);
}

function sameText(x: string, i: number, iEnd: number, y: string, j: number, jEnd: number): boolean {
  if (iEnd - i !== jEnd - j) return false;
  for (let k = 0; k < iEnd - i; k++) if (x.charCodeAt(i + k) !== y.charCodeAt(j + k)) return false;
  return true;
}

/** Whether two tables' cells give the same value, as sameValue tells,
 *  but without making either value where their grids can tell: two
 *  numbers compared by their raw values, as a .dta file's, or two plain
 *  CSV cells by their texts */
export function sameCell(a: TableView, ra: number, ca: number, b: TableView, rb: number, cb: number): boolean {
  const x = a.grid.number?.(ra, ca);
  const y = x === undefined ? undefined : b.grid.number?.(rb, cb);
  if (x !== undefined && y !== undefined) return x === y;
  if (a.grid.source && b.grid.source && a.grid.plain?.(ra, ca) && b.grid.plain?.(rb, cb)) {
    const same = samePlainText(a.grid.source, ra, ca, b.grid.source, rb, cb);
    if (same !== undefined) return same;
  }
  return sameValue(a.value(ra, ca), b.value(rb, cb));
}

/** Whether two tables' keyed rows have one key, told in place where both
 *  are integers or both their cells' texts */
function sameKey(a: TableView, ra: number, b: TableView, rb: number): boolean {
  const x = a.grid.whole?.(ra, 0);
  const y = x === undefined ? undefined : b.grid.whole?.(rb, 0);
  if (x !== undefined && y !== undefined) return x === y;
  const s = a.grid.source, t = b.grid.source;
  if (s && t && a.keys.written?.(ra) && b.keys.written?.(rb)) return sameText(s.source, s.start(ra, 0), s.end(ra, 0), t.source, t.start(rb, 0), t.end(rb, 0));
  return a.key(ra) === b.key(rb);
}

/** A page of PlacedNumbers, 128 rows' */
const PAGE_BITS = 7, PAGE_MASK = (1 << PAGE_BITS) - 1;

/** A number for each of some rows, by the rows' numbers (see TablesMet), 0
 *  for the rest: in pages, made for the rows that have one, so a column
 *  that two of a hundred files give takes those files' rows', and a file
 *  of rows that none before it has copies none of theirs */
class PlacedNumbers<T extends Int32Array | Uint8Array> {
  private readonly pages = new Map<number, T>();
  /** The page looked in last, as most rows are next to the last one, and
   *  its place, or -1 */
  private at = -1;
  private page: T | undefined;
  constructor(private readonly make: (length: number) => T) {}
  private to(at: number): void {
    this.at = at;
    this.page = this.pages.get(at);
  }
  get(row: number): number {
    const at = row >>> PAGE_BITS;
    if (at !== this.at) this.to(at);
    return this.page ? this.page[row & PAGE_MASK] : 0;
  }
  set(row: number, value: number): void {
    const at = row >>> PAGE_BITS;
    if (at !== this.at) this.to(at);
    if (!this.page) this.pages.set(at, this.page = this.make(1 << PAGE_BITS));
    this.page[row & PAGE_MASK] = value;
  }
}
const givers = () => new PlacedNumbers(length => new Int32Array(length));
const marks = () => new PlacedNumbers(length => new Uint8Array(length));

/** Hashes, but 0, each told exactly, four to eight bytes each */
class HashSet {
  private slots = new Int32Array(64);
  private size = 0;
  add(hash: number): void {
    if (!hash || this.has(hash)) return;
    if (2 * ++this.size > this.slots.length) {
      const { slots } = this;
      this.slots = new Int32Array(2 * slots.length);
      for (const old of slots) if (old) this.put(old);
    }
    this.put(hash);
  }
  has(hash: number): boolean {
    const { slots } = this, mask = slots.length - 1;
    let slot = hash & mask;
    for (; slots[slot]; slot = (slot + 1) & mask) if (slots[slot] === hash) return true;
    return false;
  }
  private put(hash: number): void {
    const { slots } = this, mask = slots.length - 1;
    let slot = hash & mask;
    while (slots[slot]) slot = (slot + 1) & mask;
    slots[slot] = hash;
  }
}

/** One of the tables met: its path and view, and the number of each of its
 *  keys' rows, by its place in the view's order (see TablesMet), where
 *  they've been asked for */
interface Table { file: string; view: TableView; rows?: Int32Array }

/**
 * A column's name, or a one-column table's row's key alone, that tables
 * give: those that do, in order, and in `giver`, by each row's number (see
 * TablesMet), the place, plus one, of the first cell that gives it, its
 * table's start and its row there, of the first `merged` of them; none of
 * the first table's rows where that gives the name, as it's their first. `known`: 1
 * for each row whose value the set has a conflict of. `some`: whether the
 * first table's rows may lack it, so its givers are numbered too.
 */
interface Column { owners: number[]; merged: number; some?: boolean; giver?: PlacedNumbers<Int32Array>; known?: PlacedNumbers<Uint8Array> }

/** A column of the table being met that an earlier one gives too: 0 its
 *  row's key alone; whether by a format alias's name, of a row's field and
 *  no value; and the earlier table whose cell of it was looked at last, and
 *  its column there */
interface Shared { c: number; name: string; alias: boolean; column: Column; from: number; at: number }

/** A file's table and its keys' prefix, with its dot, '' for none: a CSV's
 *  or data set's one, or of a workbook each sheet's, under its name, and its
 *  first's under none too */
export interface TableSource { prefix: string; view: TableView }

/** Whether a table's row lacks a column's field (see TableView.gives) */
function lacks(view: TableView, r: number, { alias, c }: { alias: boolean; c: number }): boolean {
  return (alias || view.ragged) && !view.gives(r, c);
}

/** The hash of a name's last part, past its last dot (see keyHash) */
function tailHash(name: string): number {
  return rangeHash(name, name.lastIndexOf('.') + 1, name.length);
}

/** The hash of the last part of a table's row's key, one with a dot, told
 *  in place where it's its cell's text, or 0 */
function rowTailHash(view: TableView, r: number): number {
  const cells = view.grid.source;
  if (!cells || !view.keys.written?.(r)) {
    const key = view.key(r);
    return key.includes('.') ? tailHash(key) : 0;
  }
  const { source } = cells;
  const start = cells.start(r, 0), end = cells.end(r, 0);
  for (let k = end - 1; k >= start; k--) if (source.charCodeAt(k) === 46) return rangeHash(source, k + 1, end);
  return 0;
}

/**
 * The files a document lists, while each is of tables whose keys are each
 * told by a row and a column in one way, whichever file gives it: those of
 * one prefix are met with each other (see TablesMet), and no key of one
 * prefix's is another's.
 */
export class TableFiles {
  private readonly groups = new Map<string, { met: TablesMet; files: number[] }>();
  private length = 0;

  /** The prefixes that each start of one, to one of its dots, starts */
  private readonly longer = new Map<string, string[]>();

  /** Whether a file's tables are so beside those of the files before it */
  takes(sources: readonly TableSource[]): boolean {
    for (const { prefix } of sources) {
      if (this.groups.has(prefix)) continue;
      this.groups.set(prefix, { met: new TablesMet(), files: [] });
      for (const start of startsOf(prefix)) {
        const longer = this.longer.get(start);
        if (longer) longer.push(prefix);
        else this.longer.set(start, [prefix]);
      }
    }
    for (const { prefix, view } of sources) {
      if (!this.groups.get(prefix)!.met.takes(view)) return false;
      // Nor a key of a prefix that this one starts, or that starts this
      // one, as `k1.c0` of none beside prefix=k1's `c0`: a row's, or a
      // column's read as one, whose first part is the rest's
      if (this.longer.get(prefix)?.some(other => view.hasTop(topOf(other, prefix)))) return false;
      for (const start of startsOf(prefix)) if (this.groups.get(start)?.met.hasTop(topOf(prefix, start))) return false;
    }
    return true;
  }

  /** What a file's tables, taken, have of the earlier ones', of each in
   *  turn, `last` where no file is after it; else it's added */
  meet(file: string, sources: readonly TableSource[], last: boolean, foundOf: (source: number) => TablesMetFound): void {
    sources.forEach(({ prefix, view }, i) => {
      const { met, files } = this.groups.get(prefix)!;
      const found = foundOf(i);
      met.meet(file, view, last, { ...found, row: (r, by) => found.row(r, files[by]), same: (r, c, by) => found.same(r, c, files[by]) });
      files.push(this.length);
    });
    this.length++;
  }
}

/** A prefix's starts, '' and each to one of its dots but the last */
function* startsOf(prefix: string): Generator<string> {
  for (let end = 0; end < prefix.length; end = prefix.indexOf('.', end) + 1) yield prefix.slice(0, end);
}

/** The first part of a longer prefix past a shorter one that starts it */
function topOf(longer: string, shorter: string): string {
  return longer.slice(shorter.length, longer.indexOf('.', shorter.length));
}

/** What TablesMet tells of a table's rows and values */
export interface TablesMetFound {
  /** Its row r has a field that table `by` gives with another value */
  row(r: number, by: number): void;
  /** Its row r's column c, 0 its key alone, is table `by`'s value too */
  same(r: number, c: number, by: number): void;
  /** Or isn't; `own`, where its own two rows of the key give two */
  differs(r: number, c: number, own: boolean): void;
}

/**
 * The tables a document lists of one prefix, each met with those before it
 * (see meet), then added to them, where no key of two could be a row and a
 * column of each in two ways (see takes). Each key that any gives has a
 * number: its row in the first table, where that gives it, else one past
 * those, in the order they're found; looked for first as the row after the
 * last one's, as modules of a survey list the same people in one order. So
 * of each column that an earlier table has too, the first to give a row's
 * cell is one look, and a column of its own takes none, however many tables
 * there are.
 */
export class TablesMet {
  private readonly tables: Table[] = [];
  /** Where each table's rows' numbers for a giver start */
  private readonly starts: number[] = [0];
  private placed = 0;
  private readonly names = new Map<string, Column>();
  private readonly alone: Column = { owners: [], merged: 0 };
  /** Those of a format alias's name, of which a row has a field but the
   *  table no value, apart, as none is a column's name too (see takes) */
  private readonly aliases = new Map<string, Column>();
  /** Each key that a table read by column too gives as a column's row,
   *  with the first that does */
  private readonly columnRows = new Map<string, number>();
  /** 1 for each row whose key the set has a conflict of */
  private readonly knownRows = marks();
  /** The keys past the first table's: the first table and row of each, its
   *  hash, and their slots by it */
  private more = 0;
  private moreTable = new Int32Array(0);
  private moreRow = new Int32Array(0);
  private moreHash = new Int32Array(0);
  private slots = new Int32Array(0);
  /** The table found by the last giver, as most are of one */
  private last = 0;

  /** The rows of the first table, past which other keys' numbers are */
  private get first(): number { return this.starts[1]; }

  /** Every dot's rest of each name, and the hash of each one's last part,
   *  and whether one name is another's rest, as `low` is `conf.low`'s */
  private readonly rests = new Set<string>();
  private readonly tails = new Set<number>();
  private nested = false;
  /** Whether a row's key has a dot, and the hashes of those keys' last
   *  parts */
  private dotted = false;
  private rowTails: HashSet | undefined;

  /**
   * Whether each key a table beside these gives is one row's and one
   * column's, or a row's alone, in one way: as `a.b.c` is row `a`'s column
   * `b.c` or row `a.b`'s `c`, not where a row's key has a dot and a column's
   * name is the rest of another's past a dot, or the last part of a row's
   * key a name's, as the row, or a one-column table's row's key alone, could
   * be a value; nor where a format alias's name is a column's, whose field
   * is a value too. The table's names and rows are then these ones' too.
   */
  takes(view: TableView): boolean {
    for (const { name, alias } of view.fields) {
      const own = alias ? this.aliases : this.names;
      if ((alias ? this.names : this.aliases).has(name)) return false;
      if (own.has(name)) continue;
      own.set(name, { owners: [], merged: 0 });
      this.nested ||= this.rests.has(name);
      for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
        const rest = name.slice(dot + 1);
        this.nested ||= this.names.has(rest);
        this.rests.add(rest);
      }
      const tail = tailHash(name);
      if (this.tails.has(tail)) continue;
      this.tails.add(tail);
      if (this.rowTails?.has(tail)) return false;
    }
    if (view.dotted) {
      this.dotted = true;
      this.rowTails ??= new HashSet();
      for (const r of view.order) {
        const tail = rowTailHash(view, r);
        if (!tail) continue;
        if (this.tails.has(tail)) return false;
        this.rowTails.add(tail);
      }
    }
    return !this.dotted || !this.nested;
  }

  /** Whether a key of one's has the first part `top` */
  hasTop(top: string): boolean { return this.tables.some(({ view }) => view.hasTop(top)); }

  /** A table met with those before it, kept for a later one */
  private add(file: string, view: TableView): void {
    const at = this.tables.length;
    this.tables.push({ file, view });
    this.starts.push(this.starts[at] + view.grid.length);
    for (const { name, alias } of view.fields) (alias ? this.aliases : this.names).get(name)!.owners.push(at);
    if (view.single) this.alone.owners.push(at);
    for (const key of view.columnRows.keys()) if (!this.columnRows.has(key)) this.columnRows.set(key, at);
  }

  /**
   * What a table's rows, then its values, have of the earlier ones', in its
   * keys' order: each row that differs from theirs, as rowConflict in
   * values.ts finds it by the key, and each value they give too. `last`,
   * where none is met after it, so nothing is kept for one; else it's added.
   */
  meet(file: string, view: TableView, last: boolean, found: TablesMetFound): void {
    const shared: Shared[] = [];
    if (view.single && this.alone.owners.length) shared.push({ c: 0, name: '', alias: false, column: this.alone, from: -1, at: 1 });
    for (const { name, c, alias } of view.fields) {
      const column = (alias ? this.aliases : this.names).get(name);
      if (column?.owners.length) shared.push({ c, name, alias, column, from: -1, at: 0 });
    }
    if (shared.length) {
      for (; this.placed < this.tables.length; this.placed++) {
        const table = this.tables[this.placed];
        this.placeRows(table, this.placed, true);
        this.keepTwice(table.view, table.rows!);
      }
      const mine: Table = { file, view };
      this.placeRows(mine, this.tables.length, !last);
      const numbers = this.first + this.more;
      for (const one of shared) this.merge(one, numbers);
      this.meetRows(mine, shared[0].c ? shared : shared.slice(1), found);
      this.meetValues(mine, shared.filter(({ alias }) => !alias), last, found);
      if (!last) {
        this.add(file, view);
        // Its rows' numbers kept
        this.tables[this.placed++].rows = mine.rows;
        this.keepTwice(view, mine.rows!);
      }
    } else if (!last) this.add(file, view);
  }

  private meetRows(mine: Table, shared: Shared[], found: TablesMetFound): void {
    if (!shared.length) return;
    const { view, file } = mine, rows = mine.rows!;
    const { order } = view;
    // The first table that gives each of its rows' keys as a column's row,
    // whose row no other is compared with
    let asColumn: Map<number, number> | undefined;
    for (const [key, table] of this.columnRows) {
      const r = view.row(key);
      if (r !== undefined) (asColumn ??= new Map()).set(r, table);
    }
    for (let n = 0; n < order.length; n++) {
      const row = rows[n];
      if (row < 0 || this.knownRows.get(row)) continue;
      const first = this.firstTable(row);
      const r = order[n];
      // None where that's a key only this one gives, or the same file's
      if (first === this.tables.length || this.tables[first].file === file || asColumn && (asColumn.get(r) ?? first) < first) continue;
      let by = -1, many = false;
      for (const one of shared) {
        if (lacks(view, r, one)) continue;
        const place = this.rowGiver(one, row, first, view, r);
        if (place < 0 || this.sameAs(one, place, view, r)) continue;
        if (by < 0) by = this.last;
        else if (by !== this.last) {
          many = true;
          break;
        }
      }
      if (by < 0) continue;
      this.knownRows.set(row, 1);
      found.row(r, many ? this.namedBy(shared, row, first, view, r) : by);
    }
  }

  /** Of a row two or more tables give with fields that differ, the one
   *  that gives the first of them, as disagreement in values.ts reads them:
   *  by the fields of every earlier table's row together, where they're no
   *  more than this one's, else by this one's */
  private namedBy(shared: Shared[], row: number, first: number, view: TableView, r: number): number {
    const by = new Map<string, number>();
    for (const one of shared) {
      const place = lacks(view, r, one) ? -1 : this.rowGiver(one, row, first, view, r);
      if (place >= 0 && !this.sameAs(one, place, view, r)) by.set(one.name, this.last);
    }
    const all = new Set<string>();
    const key = view.key(r);
    let own = 0;
    for (const field of view.fields) if (!lacks(view, r, field)) own++;
    for (let i = first; i < this.tables.length && all.size <= own; i++) {
      const { file, view: theirs } = this.tables[i];
      if (i > first && file === this.tables[first].file) continue;
      const at = theirs.row(key);
      if (at !== undefined) for (const field of theirs.fields) if (!lacks(theirs, at, field)) all.add(field.name);
    }
    if (all.size <= own) for (const name of all) if (by.has(name)) return by.get(name)!;
    return by.values().next().value!;
  }

  private meetValues(mine: Table, shared: Shared[], last: boolean, found: TablesMetFound): void {
    const { view } = mine, rows = mine.rows!;
    const { order } = view;
    for (let n = 0; n < order.length; n++) {
      const row = rows[n];
      if (row < 0) continue;
      const r = order[n];
      for (const one of shared) {
        const { c, column } = one;
        if (c && lacks(view, r, one)) continue;
        const place = this.giver(column, row);
        if (place < 0) continue;
        // This table's own two values, one the same as the earlier one's
        const known = c ? column.known?.get(row) : this.knownRows.get(row);
        const own = !known && !!view.conflictAt?.(r, c);
        if (!own && this.sameAs(one, place, view, r)) found.same(r, c, this.last);
        else if (!known) {
          if (c === 0) this.knownRows.set(row, 1);
          else if (!last) (column.known ??= marks()).set(row, 1);
          found.differs(r, c, own);
        }
      }
    }
  }

  /** A table's rows' keys it gives twice itself, differently, whose
   *  conflicts the set has past it */
  private keepTwice(view: TableView, rows: Int32Array): void {
    if (!view.conflictAt) return;
    for (let n = 0; n < rows.length; n++) if (view.conflictAt(view.order[n], 0)) this.knownRows.set(rows[n], 1);
  }

  /** Whether the cell `place` tells, of the table it leaves as `last`, is
   *  the same as a table's row r's */
  private sameAs(one: Shared, place: number, view: TableView, r: number): boolean {
    const table = this.tableOf(place);
    const theirs = this.tables[table].view;
    if (one.from !== table) {
      one.from = table;
      one.at = this.columnOf(one, table);
    }
    return sameCell(theirs, place - this.starts[table], one.at, view, r, one.c || 1);
  }

  /** A table's column of a name */
  private columnOf({ c, name, alias }: Shared, table: number): number {
    const { view } = this.tables[table];
    return alias ? view.fields.find(field => field.alias && field.name === name)!.c : c ? view.column.get(name)! : 1;
  }

  /** The table a place is in, kept as `last` */
  private tableOf(place: number): number {
    const { starts } = this;
    if (place < starts[this.last] || place >= starts[this.last + 1]) {
      let low = 0, high = this.tables.length;
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (starts[mid] <= place) low = mid;
        else high = mid;
      }
      this.last = low;
    }
    return this.last;
  }

  /** The place of the first cell of a column that an earlier table gives a
   *  row, its table's start and its row there, or -1 */
  private giver(column: Column, row: number): number {
    if (row < this.first && column.owners[0] === 0 && !column.some) return row;
    return column.giver ? column.giver.get(row) - 1 : -1;
  }

  /** The place of the first that a row's fields are compared by: not one of
   *  a later listing of the file whose table, `first`, gives the row first,
   *  whose fields aren't read (see rowConflict in values.ts) */
  private rowGiver(one: Shared, row: number, first: number, view: TableView, r: number): number {
    const place = this.giver(one.column, row);
    if (place < 0) return place;
    const table = this.tableOf(place);
    const { file } = this.tables[first];
    if (table === first || this.tables[table].file !== file) return place;
    for (const i of one.column.owners) {
      if (i <= table || this.tables[i].file === file) continue;
      const theirs = this.tables[i].view.row(view.key(r));
      if (theirs !== undefined && !lacks(this.tables[i].view, theirs, { alias: one.alias, c: this.columnOf(one, i) })) return this.starts[i] + theirs;
    }
    return -1;
  }

  /** The first table that gives a row */
  private firstTable(row: number): number {
    return row < this.first ? 0 : this.moreTable[row - this.first];
  }

  /** A column's givers of its every table so far (see Column), and their
   *  own conflicts of it */
  private merge(one: Shared, numbers: number): void {
    const { name, column, alias } = one;
    const { owners } = column;
    // An alias's column past the header is some rows' alone, as is one a
    // table's cut short before
    column.some ||= alias || this.tables[0].view.ragged;
    const implied = owners[0] === 0 && !column.some ? this.first : 0;
    for (; column.merged < owners.length; column.merged++) {
      const at = owners[column.merged];
      const { rows, view } = this.tables[at];
      // A row's key's alone with its row's (see keepTwice)
      if (view.conflictAt && column !== this.alone && !alias) {
        const c = view.column.get(name)!;
        const known = column.known ??= marks();
        for (let n = 0; n < rows!.length; n++) if (view.conflictAt(view.order[n], c)) known.set(rows![n], 1);
      }
      if (at === 0 && !column.some || implied === numbers) continue;
      const giver = column.giver ??= givers();
      const start = this.starts[at] + 1;
      const field = { alias, c: alias || view.ragged ? this.columnOf(one, at) : 0 };
      for (let n = 0; n < rows!.length; n++) {
        const row = rows![n];
        if (lacks(view, view.order[n], field)) continue;
        if (row >= implied && !giver.get(row)) giver.set(row, start + view.order[n]);
      }
    }
  }

  /** The number of each of a table's rows' keys, the table the `at`th, by
   *  their places in its order, a key none before it gives numbered, where
   *  `add`, or -1 */
  private placeRows(table: Table, at: number, add: boolean): void {
    const { view } = table;
    const { order } = view;
    if (at === 0) {
      table.rows = order;
      return;
    }
    const rows = table.rows = new Int32Array(order.length);
    const own = this.tables[0].view;
    const { first } = this;
    // The last row, and its key's number
    let row = -1, was = 0;
    // A closure made once, not for each row
    let r = 0;
    const isIt = (theirs: number) => sameKey(own, theirs, view, r);
    for (let n = 0; n < order.length; n++) {
      r = order[n];
      // As far past the last one's as it is past the last, or the next key
      // past the first table's
      const guess = row < first ? row + r - was : row + 1;
      was = r;
      if (guess >= 0 && (guess < first ? !own.keys.repeated && own.keys.keyed(guess) && isIt(guess) : guess < first + this.more && this.isMore(guess - first, view, r))) {
        rows[n] = row = guess;
        continue;
      }
      const hash = view.keys.hash(r);
      let found = own.keys.seek(hash, isIt);
      if (found < 0) found = this.findMore(hash, view, r, add ? at : -1);
      rows[n] = found;
      if (found >= 0) row = found;
    }
  }
  private isMore(k: number, view: TableView, r: number): boolean {
    return sameKey(this.tables[this.moreTable[k]]?.view ?? view, this.moreRow[k], view, r);
  }
  /** The number of a key past the first table's, `at` the table it's
   *  added of where none has it, or -1 */
  private findMore(hash: number, view: TableView, r: number, at: number): number {
    if (at >= 0 && 2 * (this.more + 1) > this.slots.length) this.growSlots();
    const mask = this.slots.length - 1;
    if (mask < 0) return -1;
    let slot = hash & mask;
    for (; this.slots[slot]; slot = (slot + 1) & mask) {
      const k = this.slots[slot] - 1;
      if (this.moreHash[k] === hash && this.isMore(k, view, r)) return this.first + k;
    }
    if (at < 0) return -1;
    const k = this.more++;
    this.slots[slot] = k + 1;
    this.moreTable[k] = at;
    this.moreRow[k] = r;
    this.moreHash[k] = hash;
    return this.first + k;
  }
  private growSlots(): void {
    const size = Math.max(64, this.slots.length * 2);
    this.moreTable = grown(this.moreTable, size / 2);
    this.moreRow = grown(this.moreRow, size / 2);
    this.moreHash = grown(this.moreHash, size / 2);
    this.slots = new Int32Array(size);
    for (let k = 0; k < this.more; k++) {
      let slot = this.moreHash[k] & (size - 1);
      while (this.slots[slot]) slot = (slot + 1) & (size - 1);
      this.slots[slot] = k + 1;
    }
  }
}

/** A longer array of the same numbers */
function grown(from: Int32Array, length: number): Int32Array<ArrayBuffer> {
  const to = new Int32Array(length);
  to.set(from);
  return to;
}
