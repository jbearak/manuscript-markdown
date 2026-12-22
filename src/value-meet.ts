// Where a values file gives the keys earlier ones do, found without a key
// made for each: two JSON files of 100,000 rows' four columns share 400,000
// values' keys, each of which took a string and a look from each file's
// top. Instead a file's nodes, or a table's rows and columns, are gone
// through in its keys' order beside each earlier file's place of the same
// key (see Meeting), one name's step from its parent's. values.ts warns of
// what's found, and marks its conflicts.
import { TAPE_ARRAY, TAPE_OBJECT, READ_MISSING, READ_NUMBER, READ_OTHER, READ_PLAIN_CSV, READ_QUOTED, READ_STRING, type ValueTape } from './value-tape';
import type { TableSource } from './table-meet';
import type { TableView, Value } from './values';
import type { KeyGiven, KeysTwice, NodePlace } from './value-twice';

/** Whether two values are the same: of one kind, with the same text */
export function sameValue(a: Value, b: Value): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'missing') return true;
  // Two cells a format shows alike, as 0.12341 and 0.12449 as 0.12, differ
  // where a style or digits= reads their numbers
  const x = a.kind === 'number' ? a.excel?.raw : undefined;
  const y = b.kind === 'number' ? b.excel?.raw : undefined;
  if (x !== undefined && y !== undefined) return x === y;
  return a.text === (b as { text: string }).text;
}

/** The hash of no characters, FNV-1a's */
export const NO_HASH = 0x811c9dc5;

/** A key's hash, FNV-1a of its characters, so a longer key's goes on from
 *  its start's */
export function keyHash(key: string): number {
  let h = NO_HASH;
  for (let k = 0; k < key.length; k++) h = Math.imul(h ^ key.charCodeAt(k), 0x01000193);
  return h;
}

/** The hash of a text's characters `from` to `to`, as keyHash's, apart, as
 *  bounds given keyHash, which hashes a file's every name, take it a third
 *  longer */
export function rangeHash(text: string, from: number, to: number, h: number = NO_HASH): number {
  for (let k = from; k < to; k++) h = Math.imul(h ^ text.charCodeAt(k), 0x01000193);
  return h;
}

/** Keys' hashes, a bit each, by which a key none has is mostly told so,
 *  and one of them always told as one that may be, in 256 KB */
export class HashFilter {
  private readonly bits = new Int32Array(1 << 16);
  add(hash: number): void { this.bits[hash >>> 5 & 0xffff] |= 1 << (hash & 31); }
  has(hash: number): boolean { return (this.bits[hash >>> 5 & 0xffff] & 1 << (hash & 31)) !== 0; }
}

/** Whether a character is a space, tab or line end of ASCII's, which
 *  trim() takes from a cell's text */
export function isAsciiSpace(code: number): boolean {
  return code === 32 || code >= 9 && code <= 13;
}

/** No place: the file gives neither the key nor one that starts with it
 *  and a dot */
const NONE = -1;
/** The file's prefix= starts with the key and a dot, or no name has been
 *  read yet, so its first name is still to come */
const ABOVE = -2;
/** The key may be read as a file's names in more than one way, as `a.b.c`
 *  as `a` and `b.c` or `a.b` and `c`, so its place, and that of each key
 *  that starts with it, is looked for by the whole key */
const BY_KEY = -3;
/** Whether a row differs from earlier files' (see Meeting.rowDiffers): it
 *  doesn't, or it does from two files' */
export const ROW_SAME = -1;
export const ROW_OF_MANY = -2;
/** A file's whole value, the place of none of its keys */
const ROOT = 0;

/**
 * A file's keys as a tree's places, each a number, of which ROOT is the
 * whole file: a JSON or YAML file's nodes (TapeTree), or a table's rows and
 * cells (TableTree). No two of its places have one key, but where it has
 * `twice`, which tells what one two have gives. A value's or a field's
 * place is told apart as its `leaf`.
 */
export interface KeyTree {
  /** The place of the name `part` in `at`, the whole of one name, or NONE;
   *  `hint`, the name's place among its fellows, where it's most likely,
   *  and `hash`, its keyHash, made once for each file */
  step(at: number, part: string, hint: number, hash: number): number;
  /** Whether a name may have a dot, and whether one starts with `part` and a
   *  dot, wherever it is, or `part` is two places' */
  readonly dots: boolean;
  opens(part: string): boolean;
  /** Its keys given twice (see KeysTwice), whether `part` may name two of
   *  one place's, and whether a place's key is given twice, or its record's
   *  term may give none */
  readonly twice?: KeysTwice;
  twins?(part: string): boolean;
  isTwice?(at: number): boolean;
  /** Whether a name in `at` is `part`'s start before one of its dots */
  starts(at: number, part: string): boolean;
  /** The place of a whole key, or NONE */
  find(key: string): number;
  /** The leaf of a value's key's place, or NONE */
  leaf(at: number): number;
  /** Whether a place's key is a row's, and one of a table's columns', whose
   *  fields are compared with none, or a value's, a list of two's or a
   *  format alias's, before which a later file's row of the key yields */
  isRow(at: number): boolean;
  isColumn(at: number): boolean;
  isEntry(at: number): boolean;
  /** A row's field of a name: its leaf, or its list, or NONE */
  field(at: number, name: string, hint: number): number;
  /** A row's names, in order, how many and each one's name and field */
  names(at: number): number;
  nameAt(at: number, k: number): string;
  fieldAt(at: number, k: number): number;
  /** A list of two's leaf, or NONE where a field isn't a list */
  item(field: number, k: number): number;
  value(leaf: number): Value;
  /** How a leaf's value is read of its text (see READ_OTHER), which `from`
   *  and `to` then bound in `text` */
  reads(leaf: number): number;
  readonly text: string;
  from: number;
  to: number;
  /** A number of a value's or row's key's place that no other key of the
   *  file has, whichever way the key was found, or NONE where it's not told
   *  apart, as a node's in records of records, each found by its term */
  slot(at: number): number;
  /** Whether it gives some key twice, differently, itself, and whether a
   *  place's is one */
  readonly conflicts: boolean;
  conflictAt(at: number): boolean;
  /** A leaf's number where it's shown in Excel's General (see
   *  generalShows) */
  general(leaf: number): number | undefined;
}

/** Whether a number, shown in Excel's General, shows text's characters
 *  `from` to `to`, a plain cell's or scalar's or a number's, where that's
 *  told without the text General gives, else undefined. Not where those
 *  aren't a number, or one not within a ten-thousandth of it, as General
 *  rounds to no fewer than five digits, but one below 0.0001, which SheetJS
 *  may write in two, as -9.95e-10; and so where they're the number as
 *  String writes it in up to nine characters, with no exponent, which
 *  General writes so too */
export function generalShows(shown: number, text: string, from: number, to: number): boolean | undefined {
  const size = Math.abs(shown);
  if (size < 1e-4) return undefined;
  const own = text.slice(from, to), number = Number(own);
  if (number === shown) return size < 1e9 && own.length <= 9 && String(shown) === own || undefined;
  return Math.abs(number - shown) <= 1e-4 * size ? undefined : false;
}

/** Whether two leaves give the same value, as sameValue tells, by their
 *  texts in place where those tell, with neither value made */
function sameLeaf(a: KeyTree, x: number, b: KeyTree, y: number): boolean {
  const ra = a.reads(x), from = a.from, to = a.to;
  const rb = b.reads(y);
  if (ra === READ_OTHER || rb === READ_OTHER) {
    // An Excel number beside a text's, mostly told with neither made
    const shown = ra === rb ? undefined : ra === READ_OTHER ? a.general(x) : b.general(y);
    if (shown !== undefined) {
      const other = ra === READ_OTHER ? rb : ra;
      if (other === READ_MISSING || other === READ_STRING) return false;
      const same = ra === READ_OTHER ? generalShows(shown, b.text, b.from, b.to) : generalShows(shown, a.text, from, to);
      if (same !== undefined) return same;
    }
    return sameValue(a.value(x), b.value(y));
  }
  if (ra === READ_MISSING || rb === READ_MISSING) {
    if (ra === rb) return true;
    if (ra <= READ_STRING && rb <= READ_STRING) return false;
    return sameValue(a.value(x), b.value(y));
  }
  // A number is its text, and a string is, neither the other; a plain
  // scalar or cell is a number where its text is one as JSON writes it
  if (ra !== rb && ra <= READ_STRING && rb <= READ_STRING) return false;
  let same = to - from === b.to - b.from;
  const s = a.text, t = b.text, shift = b.from - from;
  for (let k = from; same && k < to; k++) same = s.charCodeAt(k) === t.charCodeAt(k + shift);
  if (ra === rb ? same || ra <= READ_STRING : ra === READ_NUMBER || rb === READ_NUMBER) return same;
  // Two plain scalars that differ may both be missing, as `null` and `~`
  return sameValue(a.value(x), b.value(y));
}

/** Whether two fields are the same, a list of two by each of its values */
function sameField(a: KeyTree, x: number, b: KeyTree, y: number): boolean {
  const listed = a.item(x, 0) !== NONE;
  if (listed !== (b.item(y, 0) !== NONE)) return false;
  if (!listed) return sameLeaf(a, x, b, y);
  return sameLeaf(a, a.item(x, 0), b, b.item(y, 0)) && sameLeaf(a, a.item(x, 1), b, b.item(y, 1));
}

/** Each name with a dot, sorted, in which those that start with a name and
 *  a dot are together */
class DottedNames {
  private readonly sorted: string[];
  constructor(names: string[]) { this.sorted = names.sort(); }
  get any(): boolean { return this.sorted.length > 0; }
  opens(part: string): boolean {
    const { sorted } = this;
    const head = part + '.';
    let low = 0, high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid] < head) low = mid + 1;
      else high = mid;
    }
    return low < sorted.length && sorted[low].startsWith(head);
  }
}

/** Whether `head` is `part`'s start before a dot */
function startsPart(part: string, head: string): boolean {
  return part.length > head.length && part.charCodeAt(head.length) === 46 && part.startsWith(head);
}

/** Whether `head` is an array's place, as `3`, of an array of `count` */
export function isPlace(head: string, count: number): boolean {
  return placeOf(head) < count;
}

/** The place in an array a key's part names, as `3`, or Infinity */
function placeOf(part: string): number {
  const n = part.length;
  if (!n || n > 1 && part.charCodeAt(0) === 48) return Infinity;
  let place = 0;
  for (let k = 0; k < n; k++) {
    const digit = part.charCodeAt(k) - 48;
    if (digit < 0 || digit > 9) return Infinity;
    place = place * 10 + digit;
  }
  return place;
}

/** The names an object may have before they're found by their hashes */
const FEW_NAMES = 16;

/**
 * A JSON or YAML file's nodes as keys' places (see KeyTree and lazyValues):
 * a node's twice its id, plus one where a record's term gave its key, whose
 * own records aren't keyed by theirs. A node in arrays of one item has the
 * array's key, whose place is the array's till a step past it.
 */
export class TapeTree implements KeyTree {
  readonly text: string;
  /** Its keys given twice, where it may have any, set once it's made */
  twice: KeysTwice | undefined;
  get conflicts(): boolean { return !!this.twice?.differ; }
  /** Of a place found by its key last, as one of a key given twice is */
  conflictAt(at: number): boolean { return at === this.sought && !!this.given?.differs; }
  /** What the key looked for last gives, and its place: a value's, list's
   *  or row's, or, where those are two places, one past every node's */
  private given: KeyGiven | undefined;
  private sought = NONE;
  private twinNames: Set<string> | undefined;
  general(): undefined { return undefined; }
  from = 0;
  to = 0;
  private dotted: DottedNames | undefined;
  private most = -1;
  /** A large object's members' slots by their names' hashes, by the object,
   *  made the first time one is looked for past its hint: of each slot, a
   *  member's place among them plus one, or 0, then its name's hash, so a
   *  name it lacks is told without a look at another, as many files' are */
  private readonly slots = new Map<number, Int32Array>();
  /** The next of a large object's members of each's name, where one is */
  private readonly again = new Map<number, number>();
  /** Its terms' hashes, made the first time one is looked for so */
  private termHashes: HashSet | undefined;

  /** `part`: each of the tape's names as a key's part, and `terms`, each
   *  array's records' terms (see TapeKeys); `locate`, a key's node, found
   *  from the top */
  constructor(readonly tape: ValueTape, readonly part: string[], readonly terms: Map<number, Map<string, number>>, private readonly locate: (key: string) => { id: number; variant: number } | undefined) {
    this.text = tape.text;
  }

  count(id: number): number { return this.tape.children[this.tape.first[id]]; }
  child(id: number, k: number): number { return this.tape.children[this.tape.first[id] + 1 + k]; }
  /** Past a one-item array, as jsonlite writes a number without auto_unbox */
  unwrapped(id: number): number {
    while (this.tape.kind[id] === TAPE_ARRAY && this.count(id) === 1) id = this.child(id, 0);
    return id;
  }
  isLeafNode(id: number): boolean { return this.tape.kind[id] > TAPE_ARRAY; }
  isListNode(id: number): boolean {
    return this.tape.kind[id] === TAPE_ARRAY && this.count(id) === 2 && this.isLeafNode(this.child(id, 0)) && this.isLeafNode(this.child(id, 1));
  }
  /** Whether an object has a field: a member that's a value or a list of two */
  hasField(id: number): boolean {
    for (let k = 0, n = this.count(id); k < n; k++) if (this.fieldNode(this.child(id, k)) !== NONE) return true;
    return false;
  }
  /** A member's field: its leaf or list of two, past arrays of one item */
  private fieldNode(member: number): number {
    const id = this.unwrapped(member);
    return this.isLeafNode(id) || this.isListNode(id) ? id : NONE;
  }

  /** An object's member of a name, or NONE: `hint`, its place among them
   *  where it's likely, or -1, and `hash`, its name's, where it's known */
  member(id: number, name: string, hint: number, hash?: number): number {
    const { part } = this, names = this.tape.name;
    const n = this.count(id), base = this.tape.first[id] + 1, children = this.tape.children;
    if (hint >= 0 && hint < n && part[names[children[base + hint]]] === name) return children[base + hint];
    if (n <= FEW_NAMES) {
      for (let k = 0; k < n; k++) if (part[names[children[base + k]]] === name) return children[base + k];
      return NONE;
    }
    return this.hashed(id, hash ?? keyHash(name), name, name.length);
  }

  /** Every member of an object whose name is `part` or its start before a
   *  dot, in the object's order, as two may have one name */
  membersAt(id: number, part: string): number[] {
    const { tape } = this;
    const n = this.count(id);
    const out: number[] = [];
    if (n <= FEW_NAMES) {
      for (let k = 0; k < n; k++) {
        const name = this.part[tape.name[this.child(id, k)]];
        if (name === part || startsPart(part, name)) out.push(this.child(id, k));
      }
      return out;
    }
    let hash: number = NO_HASH;
    for (let k = 0; k <= part.length; k++) {
      if (k === part.length || part.charCodeAt(k) === 46) {
        const first = this.hashed(id, hash, part, k);
        for (let at = first; at !== NONE; at = this.again.get(at) ?? NONE) out.push(at);
      }
      if (k < part.length) hash = Math.imul(hash ^ part.charCodeAt(k), 0x01000193);
    }
    return out.sort((a, b) => a - b);
  }

  /** Each of an array's records' terms that is `part` or its start before a
   *  dot, with its record's place, in the records' order, told in `part`'s
   *  length, as one may have thousands of dots */
  termsAt(terms: Map<string, number>, part: string): [string, number][] {
    if (!this.termHashes) {
      this.termHashes = new HashSet();
      for (const own of this.terms.values()) for (const term of own.keys()) this.termHashes.add(keyHash(term) || 1);
    }
    const out: [string, number][] = [];
    let hash: number = NO_HASH;
    for (let k = 0; k <= part.length; k++) {
      if (k === part.length || part.charCodeAt(k) === 46) {
        const term = this.termHashes.has(hash || 1) ? part.slice(0, k) : undefined;
        const record = term === undefined ? undefined : terms.get(term);
        if (record !== undefined) out.push([term!, record]);
      }
      if (k < part.length) hash = Math.imul(hash ^ part.charCodeAt(k), 0x01000193);
    }
    return out.sort((a, b) => a[1] - b[1]);
  }

  /** The place in an array a key's part names, or NONE */
  placeIn(id: number, part: string): number {
    const place = placeOf(part);
    return place < this.count(id) ? place : NONE;
  }

  /** A large object's member of the name of `part`'s first `length`
   *  characters, whose hash is `hash`, or NONE */
  private hashed(id: number, hash: number, part: string, length: number): number {
    const names = this.tape.name, children = this.tape.children;
    const n = this.count(id), base = this.tape.first[id] + 1;
    let slots = this.slots.get(id);
    if (!slots) {
      let size = 32;
      while (size < 2 * n) size *= 2;
      slots = new Int32Array(2 * size);
      // From its last, so a name's first member is the one found, the rest
      // after it (see membersAt)
      for (let k = n - 1; k >= 0; k--) {
        const name = this.part[names[children[base + k]]], own = keyHash(name);
        let slot = own & (size - 1);
        while (slots[2 * slot] && !(slots[2 * slot + 1] === own && this.part[names[children[base + slots[2 * slot] - 1]]] === name)) slot = (slot + 1) & (size - 1);
        if (slots[2 * slot]) this.again.set(children[base + k], children[base + slots[2 * slot] - 1]);
        slots[2 * slot] = k + 1;
        slots[2 * slot + 1] = own;
      }
      this.slots.set(id, slots);
    }
    const mask = slots.length / 2 - 1;
    for (let slot = hash & mask; slots[2 * slot]; slot = (slot + 1) & mask) {
      if (slots[2 * slot + 1] !== hash) continue;
      const member = children[base + slots[2 * slot] - 1];
      const name = this.part[names[member]];
      if (name.length === length && part.startsWith(name)) return member;
    }
    return NONE;
  }

  /** An object's members, each of whose names is `part`'s start before one
   *  of its dots, in no more than its length, as one may have thousands */
  *starting(id: number, part: string): Generator<number> {
    const n = this.count(id);
    if (n <= FEW_NAMES) {
      for (let k = 0; k < n; k++) if (startsPart(part, this.part[this.tape.name[this.child(id, k)]])) yield this.child(id, k);
      return;
    }
    let hash: number = NO_HASH;
    for (let k = 0; k < part.length; k++) {
      const c = part.charCodeAt(k);
      const member = c === 46 ? this.hashed(id, hash, part, k) : NONE;
      if (member !== NONE) yield member;
      hash = Math.imul(hash ^ c, 0x01000193);
    }
  }

  // As locateFrom in values.ts tries each start of the rest of a key
  starts(at: number, part: string): boolean {
    const { kind } = this.tape;
    for (let id = at >> 1; ;) {
      if (kind[id] === TAPE_OBJECT) return !this.starting(id, part).next().done;
      if (kind[id] !== TAPE_ARRAY) return false;
      const n = this.count(id);
      const terms = at & 1 ? undefined : this.terms.get(id);
      if (n !== 1) {
        if (isPlace(part.slice(0, part.indexOf('.')), n)) return true;
        for (let dot = terms ? part.indexOf('.') : -1; dot >= 0 && dot <= this.longest; dot = part.indexOf('.', dot + 1)) if (terms!.has(part.slice(0, dot))) return true;
        return false;
      }
      if (terms && (startsPart(part, '0') || startsPart(part, terms.keys().next().value!))) return true;
      id = this.child(id, 0);
    }
  }

  // As locateFrom in values.ts finds the rest of a key, where that's one name
  step(at: number, part: string, hint: number, hash: number): number {
    const { kind } = this.tape;
    const named = at & 1;
    for (let id = at >> 1; ;) {
      const k = kind[id];
      if (k === TAPE_OBJECT) {
        const member = this.member(id, part, hint, hash);
        return member === NONE ? NONE : member * 2 + named;
      }
      if (k !== TAPE_ARRAY) return NONE;
      const n = this.count(id);
      const terms = named ? undefined : this.terms.get(id);
      if (n === 1) {
        id = this.child(id, 0);
        if (terms && (part === '0' || terms.has(part))) return id * 2 + 1;
        continue;
      }
      const place = placeOf(part);
      if (place < n) return this.child(id, place) * 2 + named;
      const record = terms?.get(part);
      return record === undefined ? NONE : this.child(id, record) * 2 + 1;
    }
  }

  opens(part: string): boolean { return this.dottedNames().opens(part); }
  get dots(): boolean { return this.dottedNames().any; }
  private dottedNames(): DottedNames {
    if (!this.dotted) {
      const dotted: string[] = [];
      for (const name of this.part) if (name.includes('.')) dotted.push(name);
      for (const terms of this.terms.values()) for (const term of terms.keys()) if (term.includes('.')) dotted.push(term);
      this.dotted = new DottedNames(dotted);
    }
    return this.dotted;
  }
  /** Its longest term's length, past which none starts a longer key */
  private get longest(): number {
    if (this.most < 0) {
      this.most = 0;
      for (const terms of this.terms.values()) for (const term of terms.keys()) this.most = Math.max(this.most, term.length);
    }
    return this.most;
  }

  find(key: string): number {
    const placeOf = (at: { id: number; variant: number }) => at.id * 2 + (at.variant ? 1 : 0);
    if (this.twice) {
      const given = this.given = this.twice.given(key);
      const places = [given?.value, given?.list, given?.row].filter((at): at is NodePlace => !!at);
      return this.sought = !places.length ? NONE : places.every(at => at === places[0]) ? placeOf(places[0]) : 2 * this.tape.size;
    }
    const at = this.locate(key);
    return at ? placeOf(at) : NONE;
  }
  /** The node of a place, or of one of two places, its row's or its value's
   *  or list's, or NONE */
  private nodeAt(at: number, row: boolean): number {
    if (at < 2 * this.tape.size) return this.unwrapped(at >> 1);
    const { value, list, row: own } = this.given!;
    return (row ? own : value ?? list)?.id ?? NONE;
  }
  twins(part: string): boolean {
    if (!this.twinNames) {
      const { kind, name, size } = this.tape;
      this.twinNames = new Set();
      // Each name's part as the first name of the part, and the object each
      // was in last
      const firsts = new Map<string, number>();
      const same = this.part.map((own, k) => {
        if (!firsts.has(own)) firsts.set(own, k);
        return firsts.get(own)!;
      });
      const last = new Int32Array(this.part.length).fill(-1);
      for (let id = 0; id < size; id++) {
        if (kind[id] !== TAPE_OBJECT) continue;
        for (let k = 0, n = this.count(id); k < n; k++) {
          const own = same[name[this.child(id, k)]];
          if (last[own] === id) this.twinNames.add(this.part[own]);
          last[own] = id;
        }
      }
      // A record's of a list of one, whose fields may be named so too
      for (const [id, terms] of this.terms) if (this.count(id) === 1) this.twinNames.add('0').add(terms.keys().next().value!);
    }
    return this.twinNames.has(part);
  }
  isTwice(at: number): boolean {
    return !!this.twice && at < 2 * this.tape.size && ((at & 1) === 1 && this.twice.dropsAny || this.twice.isFound(this.unwrapped(at >> 1) * 2 + (at & 1)));
  }
  slot(at: number): number {
    if (at >= 2 * this.tape.size) {
      const { value, list, row } = this.given!, place = (value ?? list ?? row)!;
      return this.slot(place.id * 2 + (place.variant ? 1 : 0));
    }
    // By one list's records' terms, a node has one key so, and one by its
    // place; by those of lists in lists, or a list of one record, more
    if (at & 1 && (this.terms.size > 1 || this.count(this.terms.keys().next().value!) === 1)) return NONE;
    return this.unwrapped(at >> 1) * 2 + (at & 1);
  }
  leaf(at: number): number {
    const id = this.nodeAt(at, false);
    return id !== NONE && this.isLeafNode(id) ? id : NONE;
  }
  isRow(at: number): boolean {
    const id = this.nodeAt(at, true);
    return id !== NONE && this.tape.kind[id] === TAPE_OBJECT && this.hasField(id);
  }
  isColumn(): boolean { return false; }
  isEntry(at: number): boolean {
    const id = this.nodeAt(at, false);
    return id !== NONE && (this.isLeafNode(id) || this.isListNode(id));
  }
  field(at: number, name: string, hint: number): number {
    const row = this.nodeAt(at, true);
    if (this.twice) {
      // The first of its members of the name with one
      for (const member of this.membersAt(row, name)) if (this.part[this.tape.name[member]] === name && this.fieldNode(member) !== NONE) return this.fieldNode(member);
      return NONE;
    }
    const member = this.member(row, name, hint);
    return member === NONE ? NONE : this.fieldNode(member);
  }
  names(at: number): number { return this.count(this.nodeAt(at, true)); }
  nameAt(at: number, k: number): string { return this.part[this.tape.name[this.child(this.nodeAt(at, true), k)]]; }
  fieldAt(at: number, k: number): number {
    const field = this.fieldNode(this.child(this.nodeAt(at, true), k));
    return field === NONE || this.twice && this.field(at, this.nameAt(at, k), k) !== field ? NONE : field;
  }
  item(field: number, k: number): number { return this.isLeafNode(field) ? NONE : this.child(field, k); }
  value(leaf: number): Value { return this.tape.value(leaf); }
  reads(leaf: number): number {
    const reads = this.tape.reads[this.tape.kind[leaf]];
    const quote = reads === READ_QUOTED ? 1 : 0;
    this.from = this.tape.start[leaf] + quote;
    this.to = this.tape.first[leaf] - quote;
    return quote ? READ_STRING : reads;
  }
}

/** Hashes, but 0, each told exactly, four to eight bytes each */
export class HashSet {
  private slots = new Int32Array(64);
  size = 0;
  /** Whether it hadn't the hash */
  add(hash: number): boolean {
    if (!hash || this.has(hash)) return false;
    if (2 * ++this.size > this.slots.length) {
      const { slots } = this;
      this.slots = new Int32Array(2 * slots.length);
      for (const old of slots) if (old) this.put(old);
    }
    this.put(hash);
    return true;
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

/** Each row of a table whose key is `key`'s start before one of its dots,
 *  with the dot's place, found by the starts' hashes, in no more than the
 *  key's length, as one may have thousands of dots */
function* rowsStarting(view: TableView, key: string): Generator<{ r: number; dot: number }> {
  let hash: number = NO_HASH;
  for (let k = 0; k < key.length; k++) {
    const c = key.charCodeAt(k);
    if (c === 46) {
      const r = view.keys.seek(hash, r => {
        const own = view.key(r);
        return own.length === k && key.startsWith(own);
      });
      if (r >= 0) yield { r, dot: k };
      if (!view.dotted) return;
    }
    hash = Math.imul(hash ^ c, 0x01000193);
  }
}

/** One of a TableTree's tables: its keys' start, a sheet's name, '' for
 *  none; the place of its own top, `base`, past which its rows' and their
 *  cells' are, `width` a row's; its fields' places in a row, by name; and
 *  its columns' rows', past its rows' */
interface TreePart { name: string; view: TableView; base: number; width: number; size: number; field: Map<string, number>; aliases: number[]; columnRows: Map<string, number> }

/**
 * A table's rows and cells as keys' places (see KeyTree), or a workbook's
 * several's, each after its sheet's name, the first's after none too: of
 * each table, a row r's (r + 1) * width past its top, its column c's c past
 * that, which is its value's leaf too, and its format aliases' past its
 * columns'; and its columns' rows', where it's read by column too, after
 * its last row's. Of tables no two of whose cells or rows give one key (see
 * treeOf).
 */
export class TableTree implements KeyTree {
  readonly text: string;
  from = 0;
  to = 0;
  readonly parts: TreePart[] = [];
  /** The table whose keys have no name before them, and the rest by name,
   *  the longest's length */
  private readonly bare: TreePart | undefined;
  private readonly named = new Map<string, TreePart>();
  private longest = 0;
  /** The table a place was in last */
  private last: TreePart;
  /** Its names with a dot, but its rows' keys, the hashes of whose starts
   *  to each of their dots are `rowStarts` */
  private readonly dotted: DottedNames;
  private readonly dottedRows: boolean;
  private rowStarts: HashSet | undefined;
  /** Whether a name may have a dot */
  readonly dots: boolean;
  constructor(sources: readonly TableSource[]) {
    // Of a workbook, one table alone may have a sheet's name before its
    // keys, where the first sheet has none
    const sheets = sources.some(({ prefix }) => prefix);
    // A place of 0 is the whole file's, as it is one table's of no name
    let base = sheets ? 1 : 0;
    const dotted: string[] = [];
    for (const { prefix, view } of sources) {
      const name = prefix.slice(0, -1);
      const aliases = view.fields.filter(({ alias }) => alias);
      const width = view.names.length + 1 + aliases.length;
      const field = new Map<string, number>(view.column);
      aliases.forEach((alias, k) => field.set(alias.name, view.names.length + 1 + k));
      const part: TreePart = { name, view, base, aliases: aliases.map(({ c }) => c), width, size: (view.grid.length + 1 + view.columnRows.size) * width, field,
        columnRows: new Map([...view.columnRows.keys()].map((key, k) => [key, base + (view.grid.length + 1 + k) * width])) };
      this.parts.push(part);
      base += part.size;
      if (name) {
        this.named.set(name, part);
        this.longest = Math.max(this.longest, name.length);
      } else this.bare = part;
      for (const names of [[name], field.keys(), view.columnRows.keys()]) for (const one of names) if (one.includes('.')) dotted.push(one);
    }
    this.last = this.parts[0];
    this.text = this.parts.length === 1 ? this.last.view.grid.source?.source ?? '' : '';
    this.dotted = new DottedNames(dotted);
    this.dottedRows = sources.some(({ view }) => view.dotted);
    this.dots = sheets || this.dotted.any || this.dottedRows;
  }
  get conflicts(): boolean { return this.parts.some(({ view }) => !!view.conflictAt); }
  conflictAt(at: number): boolean {
    const part = this.part(at), r = this.rowOf(part, at), c = this.inRow(part, at);
    return r >= 0 && r < part.view.grid.length && c <= part.view.names.length && !!part.view.conflictAt?.(r, c);
  }
  general(leaf: number): number | undefined {
    const part = this.part(leaf), { grid } = part.view;
    return grid.general?.(this.rowOf(part, leaf), this.columnOf(part, this.inRow(part, leaf)));
  }
  private part(at: number): TreePart {
    const { last } = this;
    if (at >= last.base && at < last.base + last.size) return last;
    let low = 0, high = this.parts.length;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (this.parts[mid].base <= at) low = mid;
      else high = mid;
    }
    return this.last = this.parts[low];
  }
  place(part: TreePart, r: number, c: number): number { return part.base + (r + 1) * part.width + c; }
  /** A place's row, or one past the grid's of a column's, and its place in
   *  the row, 0 the row's own */
  private rowOf(part: TreePart, at: number): number { return Math.floor((at - part.base) / part.width) - 1; }
  private inRow(part: TreePart, at: number): number { return (at - part.base) % part.width; }
  /** The column of a field's place in a row */
  private columnOf({ view, aliases }: TreePart, c: number): number {
    return c <= view.names.length ? c : aliases[c - view.names.length - 1];
  }
  private rowNamed(part: TreePart, key: string): number {
    const r = part.view.row(key);
    return r === undefined ? part.columnRows.get(key) ?? NONE : this.place(part, r, 0);
  }
  private inRowOf(part: TreePart, r: number, name: string): number {
    const c = part.field.get(name);
    if (c === undefined || (part.view.ragged || c > part.view.names.length) && !part.view.gives(r, this.columnOf(part, c))) return NONE;
    return this.place(part, r, c);
  }
  step(at: number, name: string): number {
    if (at === ROOT) {
      const found = this.bare ? this.rowNamed(this.bare, name) : NONE;
      // A sheet's own name is no key, and one with a dot opens
      return found === NONE && !name.includes('.') ? this.named.get(name)?.base ?? NONE : found;
    }
    const part = this.part(at);
    if (at === part.base) return this.rowNamed(part, name);
    const r = this.rowOf(part, at);
    // Nothing is below a cell, nor a column's row, whose cells are its rows'
    return this.inRow(part, at) || r >= part.view.grid.length ? NONE : this.inRowOf(part, r, name);
  }
  opens(name: string): boolean {
    // A name that a sheet's is, or starts, before a dot, as `S.x`, which sheet
    // `S`'s row `x` is too; or a sheet named as a row of the first's
    if (this.named.size) for (let dot = name.indexOf('.'); dot >= 0 && dot <= this.longest; dot = name.indexOf('.', dot + 1)) {
      if (this.named.has(name.slice(0, dot)) || this.named.has(name)) return true;
    }
    if (this.dotted.opens(name) || this.bare && this.named.has(name) && this.rowNamed(this.bare, name) !== NONE) return true;
    if (!this.dottedRows) return false;
    if (!this.rowStarts) {
      this.rowStarts = new HashSet();
      for (const view of new Set(this.parts.map(({ view }) => view))) {
        if (!view.dotted) continue;
        const cells = view.grid.source;
        for (const r of view.order) {
          // Told in place where its key's its cell's text
          const inPlace = cells && view.keys.written?.(r);
          const text = inPlace ? cells.source : view.key(r);
          let hash: number = NO_HASH;
          for (let k = inPlace ? cells.start(r, 0) : 0, end = inPlace ? cells.end(r, 0) : text.length; k < end; k++) {
            const c = text.charCodeAt(k);
            if (c === 46) this.rowStarts.add(hash || 1);
            hash = Math.imul(hash ^ c, 0x01000193);
          }
        }
      }
    }
    return this.rowStarts.has(keyHash(name) || 1);
  }
  starts(at: number, name: string): boolean {
    if (at === ROOT) {
      if (this.bare && !rowsStarting(this.bare.view, name).next().done) return true;
      for (let dot = name.indexOf('.'); dot >= 0 && dot <= this.longest; dot = name.indexOf('.', dot + 1)) if (this.named.has(name.slice(0, dot))) return true;
      return false;
    }
    const part = this.part(at);
    return at === part.base && !rowsStarting(part.view, name).next().done;
  }
  private findIn(part: TreePart, key: string): number {
    const row = this.rowNamed(part, key);
    if (row !== NONE) return row;
    for (const { r, dot } of rowsStarting(part.view, key)) {
      const at = this.inRowOf(part, r, key.slice(dot + 1));
      if (at !== NONE) return at;
    }
    return NONE;
  }
  find(key: string): number {
    const found = this.bare ? this.findIn(this.bare, key) : NONE;
    if (found !== NONE) return found;
    for (let dot = key.indexOf('.'); dot >= 0 && dot <= this.longest; dot = key.indexOf('.', dot + 1)) {
      const part = this.named.get(key.slice(0, dot));
      const at = part ? this.findIn(part, key.slice(dot + 1)) : NONE;
      if (at !== NONE) return at;
    }
    return NONE;
  }
  slot(at: number): number { return at; }
  leaf(at: number): number {
    if (at === ROOT) return NONE;
    const part = this.part(at), c = this.inRow(part, at);
    if (c) return c <= part.view.names.length ? at : NONE;
    return part.view.single && this.isRow(at) && !this.isColumn(at) ? at + 1 : NONE;
  }
  isRow(at: number): boolean {
    const part = this.part(at);
    return at > ROOT && at !== part.base && this.inRow(part, at) === 0;
  }
  isColumn(at: number): boolean {
    const part = this.part(at);
    return this.rowOf(part, at) >= part.view.grid.length;
  }
  isEntry(at: number): boolean { return this.inRow(this.part(at), at) > 0 || this.leaf(at) !== NONE; }
  field(at: number, name: string): number {
    const part = this.part(at);
    return this.inRowOf(part, this.rowOf(part, at), name);
  }
  names(at: number): number { return this.part(at).view.fields.length; }
  nameAt(at: number, k: number): string { return this.part(at).view.fields[k].name; }
  fieldAt(at: number, k: number): number { return this.field(at, this.nameAt(at, k)); }
  item(): number { return NONE; }
  value(leaf: number): Value {
    const part = this.part(leaf);
    return part.view.value(this.rowOf(part, leaf), this.columnOf(part, this.inRow(part, leaf)));
  }
  reads(leaf: number): number {
    const part = this.part(leaf);
    const { grid } = part.view, cells = grid.source;
    if (!cells) return READ_OTHER;
    const r = this.rowOf(part, leaf), c = this.columnOf(part, this.inRow(part, leaf));
    if (!grid.plain?.(r, c)) return READ_OTHER;
    const { text } = this;
    let from = cells.start(r, c), to = cells.end(r, c);
    while (from < to && isAsciiSpace(text.charCodeAt(from))) from++;
    while (to > from && isAsciiSpace(text.charCodeAt(to - 1))) to--;
    if (from === to) return READ_MISSING;
    // A character past ASCII may be a space trim() takes
    if (text.charCodeAt(from) > 127 || text.charCodeAt(to - 1) > 127) return READ_OTHER;
    this.from = from;
    this.to = to;
    return READ_PLAIN_CSV;
  }
}

/** Whether no two of a table's values, format aliases and rows have one key,
 *  but a one-column table's row's key alone, its value's too, and each key
 *  that starts with a row's and a dot is of that row: not where a row's key
 *  with a dot is another's and a field's name, or one's start, as row `a.b`
 *  beside row `a`'s column `b` or `b.c`, nor, of such a table, a name
 *  another's rest, by which two cells may give one; nor a column's row's key
 *  so */
function keysOnce(view: TableView): boolean {
  // Each field's name, and its starts, each to one of its dots
  const names = new Set(view.fields.map(({ name }) => name));
  const starts = new Set(names);
  for (const name of names) for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) starts.add(name.slice(0, dot));
  if (view.dotted) {
    const tails = new HashSet();
    for (const name of names) {
      for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) if (names.has(name.slice(dot + 1))) return false;
    }
    for (const start of starts) tails.add(rangeHash(start, start.lastIndexOf('.') + 1, start.length));
    for (const r of view.order) {
      if (!tails.has(rowTailHash(view, r))) continue;
      const key = view.key(r);
      for (const { dot } of rowsStarting(view, key)) if (starts.has(key.slice(dot + 1))) return false;
    }
  }
  for (const key of view.columnRows.keys()) for (const { dot } of rowsStarting(view, key)) if (starts.has(key.slice(dot + 1))) return false;
  return true;
}

/** The hash of the last part of a table's row's key, one with a dot, told
 *  in place where it's its cell's text, or 0 */
export function rowTailHash(view: TableView, r: number): number {
  const cells = view.grid.source;
  if (!cells || !view.keys.written?.(r)) {
    const key = view.key(r);
    return key.includes('.') ? rangeHash(key, key.lastIndexOf('.') + 1, key.length) : 0;
  }
  const { source } = cells;
  const start = cells.start(r, 0), end = cells.end(r, 0);
  for (let k = end - 1; k >= start; k--) if (source.charCodeAt(k) === 46) return rangeHash(source, k + 1, end);
  return 0;
}

/** Tables' keys as places, or undefined where two of one's may be one key
 *  (see keysOnce), or one has no column past its keys' */
export function treeOf(sources: readonly TableSource[]): TableTree | undefined {
  return sources.length && sources.every(({ view }) => view.names.length && keysOnce(view)) ? new TableTree(sources) : undefined;
}

/** An earlier file's keys, its prefix=, '' for none, and its path */
export interface Earlier { tree: KeyTree; prefix: string; file: string }

/** The places of a page of PlaceBits */
const PAGE_PLACES = 1 << 15;

/** Places' slots (see KeyTree.slot), a bit each, in pages of 4 KB, as a
 *  sheet of few cells far right has places in the billions */
export class PlaceBits {
  private readonly pages = new Map<number, Int32Array>();
  has(slot: number): boolean {
    const page = slot < 0 ? undefined : this.pages.get(Math.floor(slot / PAGE_PLACES)), at = slot % PAGE_PLACES;
    return !!page && (page[at >> 5] & 1 << (at & 31)) !== 0;
  }
  add(slot: number): void {
    if (slot < 0) return;
    const number = Math.floor(slot / PAGE_PLACES), at = slot % PAGE_PLACES;
    let page = this.pages.get(number);
    if (!page) this.pages.set(number, page = new Int32Array(PAGE_PLACES / 32));
    page[at >> 5] |= 1 << (at & 31);
  }
}

/**
 * The keys of a file, `mine`, that earlier files give too, in its keys'
 * order. Each name of a key it reads is a depth, at which an earlier file's
 * place is found from its place at the depth above, only as it's asked for,
 * and kept till the next name there, so a file listed after many finds a
 * value in the first that gives it without a look in the rest.
 *
 * A name's step is by the whole name (see KeyTree.step): as no two of a
 * file's places have one key, a place found so holds every key that starts
 * with the name and a dot, unless another name starts so (`opens`), or, of
 * a place not found, a name is the start of this one before a dot. Then
 * the keys from there are each looked for whole, where they're not found by
 * their names. So is one two of a file's places give.
 */
export class Meeting {
  /** The first earlier file that gives the key met, or, of a row, that
   *  gives it as one, or NONE */
  first = NONE;
  /** Whether the value met is the same as the first's */
  same = false;
  /** Where the file's own key is: a node, and how its key names it (see
   *  NodeMarks), or a table's row and column, and of a workbook's which of
   *  its tables, in its sources' order */
  id = 0;
  variant = 0;
  source = 0;
  /** Whether two of its places give the key, and whether they differ */
  twice = false;
  differs = false;
  /** The first's place of it */
  private at = NONE;
  private readonly count: number;
  /** The names of the key read, and of each its index in `mine`'s names,
   *  or -1, its place among its fellows, and whether it's a value's last */
  private readonly path: string[] = [];
  private readonly nameId: number[] = [0];
  private readonly hint: number[] = [0];
  private readonly last: boolean[] = [false];
  private readonly hash: number[] = [0];
  /** By depth, each earlier file's place, and the name it was found for, of
   *  the count of names read */
  private readonly places: Float64Array[];
  private readonly found: Float64Array[];
  /** And whether another of its names may start with one of those to there */
  private readonly doubt: Uint8Array[];
  private readonly serial: number[] = [0];
  private read = 0;
  /** The key met, made as it's asked for */
  private made: string | undefined;
  /** By earlier file, whether each of `mine`'s names opens a longer one of
   *  its: 0 not told yet, 1 no, 2 yes */
  private readonly opening: (Uint8Array | undefined)[] = [];
  /** The row met's place in the first earlier file that gives it as one,
   *  and in `mine` */
  private firstPlace = NONE;
  private place = 0;
  /** By later file, its place of the row met, NONE where it gives none,
   *  as they're looked for, once a row and not once a field */
  private laterPlaces: (number | undefined)[] | undefined;
  /** The earlier files that may give a value's key, or a row's field, that
   *  ends in a name, by the name, so a name of this file alone is looked
   *  for in none */
  private readonly giving = new Map<string, readonly number[]>();
  private readonly every: readonly number[];

  /** `among`, those files of a name, in order, a superset, or undefined for
   *  all of them; `tops`, of a file of no prefix, the hashes of every
   *  earlier file's keys' first parts, where they're many, by which a row
   *  of this file's own is looked for in none */
  constructor(private readonly mine: TapeTree | TableTree, private readonly prefix: string, private readonly earlier: Earlier[], private readonly among?: (name: string) => readonly number[], private readonly tops?: HashFilter) {
    this.every = earlier.map((_, i) => i);
    this.count = earlier.length;
    this.places = [Float64Array.from(earlier, ({ tree, prefix: theirs }) => {
      const at = theirs ? ABOVE : ROOT;
      return prefix ? this.next(tree, theirs, at, prefix, -1, keyHash(prefix), this.doubts(tree, at, prefix, false, tree.opens(prefix))) : at;
    })];
    this.doubt = [Uint8Array.from(earlier, ({ tree, prefix: theirs }) => (prefix && this.doubts(tree, theirs ? ABOVE : ROOT, prefix, false, tree.opens(prefix)) ? 1 : 0))];
    this.found = [new Float64Array(this.count)];
  }

  private givingOf(name: string): readonly number[] {
    if (!this.among) return this.every;
    let files = this.giving.get(name);
    if (!files) this.giving.set(name, files = this.among(name));
    return files;
  }

  /** Whether an earlier file gives the key met twice, differently, itself */
  conflictsIn(i: number): boolean {
    const at = this.met(i);
    return at !== NONE && this.earlier[i].tree.conflictAt(at);
  }

  /** The slot of the first's place of the key met (see KeyTree.slot) */
  get slot(): number { return this.earlier[this.first].tree.slot(this.at); }

  /** The key met, its prefix with it */
  get key(): string {
    return this.made ??= (this.prefix ? this.prefix + '.' : '') + this.path.join('.');
  }

  /** Whether another place than a name's in `at` may give its key, or one
   *  that starts with it */
  private doubts(tree: KeyTree, at: number, part: string, last: boolean, opens: boolean): boolean {
    return at !== ABOVE && (!last && opens || !!tree.twice && (tree.twins!(part) || part.includes('.') && tree.starts(at, part)));
  }
  private next(tree: KeyTree, prefix: string, at: number, part: string, hint: number, hash: number, doubt: boolean): number {
    if (at < ROOT) {
      if (at !== ABOVE) return at;
      // A value of that key, ROOT's, is none the file gives
      if (part === prefix) return ROOT;
      return prefix.startsWith(part + '.') || part.startsWith(prefix + '.') ? BY_KEY : NONE;
    }
    const to = tree.step(at, part, hint, hash);
    return to === NONE && (doubt || part.includes('.') && tree.starts(at, part)) ? BY_KEY : to;
  }
  /** An earlier file's place at a depth, or NONE or BY_KEY */
  private placeAt(depth: number, i: number): number {
    const places = this.places[depth];
    if (this.found[depth][i] === this.serial[depth]) return places[i];
    this.found[depth][i] = this.serial[depth];
    const at = this.placeAt(depth - 1, i);
    if (at === NONE || at === BY_KEY) return places[i] = at;
    const { tree, prefix } = this.earlier[i];
    const part = this.path[depth - 1], last = this.last[depth];
    const doubt = this.doubt[depth - 1][i] === 1 || this.doubts(tree, at, part, last, !last && at !== ABOVE && tree.dots && this.isOpen(i, part, this.nameId[depth]));
    this.doubt[depth][i] = doubt ? 1 : 0;
    return places[i] = this.next(tree, prefix, at, part, this.hint[depth], this.hash[depth], doubt);
  }

  private isOpen(i: number, part: string, name: number): boolean {
    const { tree } = this.earlier[i];
    if (name < 0) return tree.opens(part);
    const opening = this.opening[i] ??= new Uint8Array(this.mine instanceof TapeTree ? this.mine.part.length : 0);
    if (!opening[name]) opening[name] = tree.opens(part) ? 2 : 1;
    return opening[name] === 2;
  }

  /** An earlier file's place of the key met, looked for whole where it must
   *  be, or NONE where it gives none */
  private met(i: number): number {
    const depth = this.path.length;
    const at = this.placeAt(depth, i);
    const { tree, prefix } = this.earlier[i];
    if (at > ROOT) {
      if (!tree.isTwice?.(at) && (!this.doubt[depth][i] || tree.isRow(at) || tree.isEntry(at))) return at;
    } else if (at !== BY_KEY) return NONE;
    if (!prefix) return tree.find(this.key);
    return this.key.startsWith(prefix + '.') ? tree.find(this.key.slice(prefix.length + 1)) : NONE;
  }

  /** Down to a name, and whether an earlier file may give a key there */
  private down(part: string, name: number, hint: number, last: boolean): boolean {
    this.path.push(part);
    const depth = this.path.length;
    if (depth === this.places.length) {
      this.places.push(new Float64Array(this.count));
      this.found.push(new Float64Array(this.count));
      this.doubt.push(new Uint8Array(this.count));
    }
    this.nameId[depth] = name;
    this.hint[depth] = hint;
    this.last[depth] = last;
    this.hash[depth] = keyHash(part);
    this.serial[depth] = ++this.read;
    if (depth === 1 && this.tops && !this.tops.has(this.hash[1]) && !part.includes('.')) return false;
    if (last) return true;
    for (let i = 0; i < this.count; i++) if (this.placeAt(depth, i) !== NONE) return true;
    return false;
  }

  /** Each of the file's values an earlier file gives, `first` that file and
   *  `same` whether it gives it alike. `met` is given this, so what holds
   *  it need not hold a Meeting too, which is as large as there are files */
  values(met: (meeting: Meeting) => void): void { this.walk(false, () => met(this)); }

  /** Each of the file's rows whose key an earlier file gives, `first` the
   *  first that gives it as a row, or NONE where none does */
  rows(met: (meeting: Meeting) => void): void { this.walk(true, () => met(this)); }

  private walk(rows: boolean, met: () => void): void {
    const { mine } = this;
    if (mine instanceof TapeTree) {
      this.node(mine, 0, 0, 0, rows, met);
      return;
    }
    for (const [i, part] of mine.parts.entries()) {
      this.source = i;
      if (!part.name) this.table(mine, part, rows, met);
      else {
        if (this.down(part.name, -1, -1, false)) this.table(mine, part, rows, met);
        this.path.pop();
      }
    }
  }

  /** A table's rows' keys, or its values', but its format aliases' */
  private table(mine: TableTree, part: TableTree['parts'][number], rows: boolean, met: () => void): void {
    const { view } = part;
    for (const r of view.order) {
      if (this.down(view.key(r), -1, -1, false)) {
        if (rows) this.row(mine.place(part, r, 0), r, 0, met);
        else {
          if (view.single) this.value(mine.place(part, r, 1), r, 0, met);
          for (let c = 1; c <= view.names.length; c++) {
            if (view.firstCol[c] !== c || view.ragged && !view.gives(r, c)) continue;
            this.down(view.names[c - 1], -1, c - 1, true);
            this.value(mine.place(part, r, c), r, c, met);
            this.path.pop();
          }
        }
      }
      this.path.pop();
    }
    if (rows) for (const [key, at] of part.columnRows) {
      if (this.down(key, -1, -1, false)) this.row(at, -1, 0, met);
      this.path.pop();
    }
  }

  /** A node's keys, as lazyValues' walk gives them: by a record's term
   *  (`variant`, see NodeMarks) or not, past `above` arrays keyed by them,
   *  and `dropped` where that record gives none (see KeysTwice.drops) */
  private node(mine: TapeTree, id: number, variant: number, above: number, rows: boolean, met: () => void, dropped = false): void {
    const { tape, part, terms, twice } = mine;
    if (mine.isLeafNode(id)) {
      if (!rows && this.path.length) this.own(mine, id, variant, rows, met, dropped);
      return;
    }
    const n = mine.count(id);
    if (tape.kind[id] === TAPE_OBJECT) {
      for (let k = 0; k < n; k++) {
        const child = mine.child(id, k), name = tape.name[child];
        this.child(mine, child, part[name], name, k, variant, above, rows, met, dropped);
      }
      if (rows && this.path.length && mine.hasField(id)) this.own(mine, id, variant, rows, met, dropped);
      return;
    }
    const byTerm = variant ? undefined : terms.get(id);
    const past = above + (byTerm ? 1 : 0);
    const named = 1 + 2 * above;
    const drops = (term: string) => !!twice?.drops([...this.path, term].join('.'));
    if (n === 1) {
      const record = mine.child(id, 0);
      this.node(mine, record, variant, past, rows, met, dropped);
      if (byTerm) {
        const term = byTerm.keys().next().value!;
        this.child(mine, record, '0', -1, 0, named, past, rows, met, drops('0'));
        this.child(mine, record, term, -1, 0, named + 1, past, rows, met, drops(term));
      }
      return;
    }
    for (let k = 0; k < n; k++) this.child(mine, mine.child(id, k), String(k), -1, k, variant, past, rows, met, dropped);
    if (byTerm) for (const [term, k] of byTerm) this.child(mine, mine.child(id, k), term, -1, k, named, past, rows, met, drops(term));
  }

  /** The keys of a node's child, past its name, the `k`th */
  private child(mine: TapeTree, id: number, name: string, nameId: number, k: number, variant: number, above: number, rows: boolean, met: () => void, dropped: boolean): void {
    const last = mine.isLeafNode(mine.unwrapped(id));
    // A value gives no row
    if (rows && last) return;
    if (this.down(name, nameId, k, last)) this.node(mine, id, variant, above, rows, met, dropped);
    this.path.pop();
  }

  /** A node's value or row, or, where another gives its key too, that of
   *  the one the file keeps, at the place it lists it */
  private own(mine: TapeTree, id: number, variant: number, rows: boolean, met: () => void, dropped: boolean): void {
    const { twice } = mine;
    this.twice = this.differs = false;
    if (twice) {
      if (!twice.lists(id, variant, dropped)) return;
      if (twice.isFound(id * 2 + (variant ? 1 : 0))) {
        const given = twice.given(this.path.join('.'))!;
        ({ id, variant } = (rows ? given.row : given.value)!);
        this.twice = true;
        this.differs = !!given.differs;
      }
    }
    if (rows) this.row(id * 2, id, variant, met);
    else this.value(id, id, variant, met);
  }

  private value(leaf: number, id: number, variant: number, met: () => void): void {
    this.made = undefined;
    // The files a name is known to be of, or, till one of its keys isn't the
    // first file's, that file alone, as waves' names all are its
    const name = this.among && this.path.length ? this.path[this.path.length - 1] : undefined;
    let files = name === undefined ? undefined : this.giving.get(name);
    if (name !== undefined && !files) {
      if (this.valueOf(0, leaf, id, variant, met)) return;
      files = this.givingOf(name);
    }
    if (files) {
      for (let k = 0; k < files.length; k++) if (this.valueOf(files[k], leaf, id, variant, met)) return;
    } else for (let i = 0; i < this.count; i++) if (this.valueOf(i, leaf, id, variant, met)) return;
  }

  /** Whether an earlier file gives the value met */
  private valueOf(i: number, leaf: number, id: number, variant: number, met: () => void): boolean {
    const at = this.met(i);
    if (at === NONE) return false;
    const { tree } = this.earlier[i];
    const theirs = tree.leaf(at);
    if (theirs === NONE) return false;
    this.first = i;
    this.at = at;
    this.id = id;
    this.variant = variant;
    this.same = sameLeaf(tree, theirs, this.mine, leaf);
    met();
    return true;
  }

  private row(place: number, id: number, variant: number, met: () => void): void {
    this.made = undefined;
    this.first = NONE;
    let given = false;
    for (let i = 0; i < this.count && this.first === NONE; i++) {
      const at = this.met(i);
      if (at === NONE) continue;
      const { tree } = this.earlier[i];
      if (tree.isRow(at)) {
        this.first = i;
        this.at = this.firstPlace = at;
      } else given ||= tree.isEntry(at);
    }
    if (!given && this.first === NONE) return;
    this.id = id;
    this.variant = variant;
    this.place = place;
    met();
  }

  /**
   * The earlier file that gave a field of the row met with another value,
   * as rowConflict in values.ts finds it: the first that gives the row, or,
   * of a field the first's row hasn't, the next one that has it, but one of
   * the first's path, or whose row is a column's; or ROW_SAME where none differs, or ROW_OF_MANY where
   * two files' do, whose first field rowConflict tells.
   */
  rowDiffers(): number {
    const { mine, place, first } = this;
    let by = ROW_SAME;
    this.laterPlaces = undefined;
    const { tree } = this.earlier[first];
    if (mine.isColumn(place) || tree.isColumn(this.firstPlace)) return ROW_SAME;
    for (let k = 0, n = mine.names(place); k < n; k++) {
      const own = mine.fieldAt(place, k);
      if (own === NONE) continue;
      const name = mine.nameAt(place, k);
      const theirs = tree.field(this.firstPlace, name, k);
      const from = theirs === NONE ? this.laterDiffers(name, k, own) : sameField(tree, theirs, mine, own) ? ROW_SAME : first;
      if (from === ROW_SAME || from === by) continue;
      if (by !== ROW_SAME) return ROW_OF_MANY;
      by = from;
    }
    return by;
  }

  /** The first file after the first to give the row met a field of a name,
   *  where it gives it another value than `mine`'s, or ROW_SAME */
  private laterDiffers(name: string, hint: number, own: number): number {
    const places = this.laterPlaces ??= [];
    for (const i of this.givingOf(name)) {
      if (i <= this.first || this.earlier[i].file === this.earlier[this.first].file) continue;
      const { tree } = this.earlier[i];
      let at = places[i];
      if (at === undefined) {
        at = this.met(i);
        places[i] = at = at !== NONE && tree.isRow(at) && !tree.isColumn(at) ? at : NONE;
      }
      const theirs = at === NONE ? NONE : tree.field(at, name, hint);
      if (theirs !== NONE) return sameField(tree, theirs, this.mine, own) ? ROW_SAME : i;
    }
    return ROW_SAME;
  }
}

/**
 * A number for some of a JSON or YAML file's keys (see KeyMarks), by their
 * nodes and how each key names its node: 0 where none of its names is a
 * record's term, else 1 or 2 more than twice the arrays keyed by terms
 * above that record's, the 2 where the array is of one record, whose keys
 * are by its place, `0`, and its term both. In pages, so a few keys take
 * little and all of them four bytes each.
 */
export class NodeMarks {
  private readonly pages = new Map<number, Int32Array>();
  constructor(private readonly size: number) {}
  get(id: number, variant: number): number {
    const at = variant * this.size + id;
    return this.pages.get(Math.floor(at / 256))?.[at % 256] ?? 0;
  }
  set(id: number, variant: number, mark: number): void {
    const at = variant * this.size + id, page = Math.floor(at / 256);
    let marks = this.pages.get(page);
    if (!marks) this.pages.set(page, marks = new Int32Array(256));
    marks[at % 256] = mark;
  }
}
