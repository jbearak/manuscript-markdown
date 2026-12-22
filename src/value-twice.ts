// A JSON or YAML file two of whose keys are one, as names `<65` and `>65`
// give `_65` each, or a record's term `G1.1` and record `G1`'s name `1`:
// which of a key's places gives its value, list and row, and what's warned
// of, as flattenTree in values.ts finds them, read lazily all the same (see
// lazyValues). Its keys' hashes are gone through once, in the file's order,
// and only the keys of a hash given twice are looked for, each with its
// every place, by flattenTree's rules for one key. What's kept is a few
// bits of each place of those keys, not the keys.
import { TAPE_ARRAY, TAPE_OBJECT } from './value-tape';
import { HashSet, NO_HASH, NodeMarks, sameValue, type TapeTree } from './value-meet';
import type { Field } from './values';

/** A node by one of its keys: `variant`, how the key names it, 0 where no
 *  record's term did (see NodeMarks), and `alias`, the key of the record
 *  whose term or place, `0`, did; the key's parent and the member's name
 *  there, and its own place, `own`, which a record's term doesn't give, and
 *  that one's parent */
export interface NodePlace { id: number; key: string; parent?: string; ownParent?: string; member?: string; own: string; variant: number; alias?: string }

/** What a key gives: the places of its value, its list of two and its row,
 *  and its conflict, two values, or two rows' fields */
export interface KeyGiven {
  value?: NodePlace;
  list?: NodePlace;
  row?: NodePlace;
  differs?: { values: [NodePlace, NodePlace] } | { fields: [Field, Field] };
}

/** Of a place of a key given twice: that it's one; that its key isn't
 *  listed there; that it's listed though the record whose term names it
 *  gives none; that its value or row was never the key's; and that the key
 *  is there given again alike, or first differently, by its value or row */
const FOUND = 1, SILENT = 2, KEPT = 4, LOST = 8, REPEATS = 16, DIFFERS = 32, ROW_DIFFERS = 64;

/** The steps taken to find the places of keys given twice, for each of the
 *  file's keys, past which the file isn't read lazily, as one of 100,000
 *  members of one name, each an object of its own names */
const MOST_STEPS = 16;

/** The hash of a key's start, '' or not, with a next name after it */
function nextHash(hash: number, start: boolean, part: string): number {
  let h: number = start ? NO_HASH : Math.imul(hash ^ 46, 0x01000193);
  for (let k = 0; k < part.length; k++) h = Math.imul(h ^ part.charCodeAt(k), 0x01000193);
  return h;
}

export class KeysTwice {
  /** The hashes two or more of its keys' places have */
  private readonly hashes = new HashSet();
  private readonly marks: NodeMarks;
  /** The records one of whose keys by its term or place met the file's own,
   *  by the record's key so, which give none of them */
  private readonly clashed = new Set<string>();
  /** The place that a leaf not its own key's value was first the value of,
   *  whose parent its field has, as flattenTree's one object does */
  private readonly claims = new Map<number, { parent?: string; member?: string; variant: number }>();
  /** Its values given twice alike and not, and the first `most` of each, in
   *  order */
  repeats = 0;
  differing = 0;
  readonly told: { key: string; same: boolean; places: [NodePlace, NodePlace] }[] = [];
  /** Whether a value's or row's key is given twice differently, and whether
   *  an object may be no row of one of its keys */
  differ = false;
  losesRows = false;
  /** Whether finding a key's places took too many steps (see MOST_STEPS) */
  readonly tooMany: boolean = false;
  /** The nodes one of whose keys is given twice, by whether a record's term
   *  names it, as a TapeTree's places */
  private readonly found: Int32Array;
  private keys = 0;
  private steps = 0;

  /** `fieldsOf`, an object's fields, by their names, the first of a name,
   *  and `disagreement`, the first two rows' fields give differently */
  constructor(private readonly tree: TapeTree, private readonly fieldsOf: (id: number) => Map<string, Field>,
    private readonly disagreement: (a: Map<string, Field>, b: Map<string, Field>) => string | undefined, most: number) {
    this.marks = new NodeMarks(tree.tape.size);
    this.found = new Int32Array((tree.tape.size >> 4) + 1);
    const seen = new HashSet();
    this.walk((_id, _variant, hash) => {
      this.keys++;
      if (!seen.add(hash)) this.hashes.add(hash);
    });
    if (!this.hashes.size) return;
    const path: string[] = [];
    const past = this.keys * MOST_STEPS + 10_000;
    this.walk((id, variant, hash, member) => {
      if (this.steps > past) return;
      if (this.hashes.has(hash)) this.meet(id, variant, path);
      const mark = this.marks.get(id, variant);
      if (tree.isLeafNode(id) && variant && this.marks.get(id, 0) & LOST && !(mark & LOST) && !this.claims.has(id)) {
        this.claims.set(id, { ...(member && path.length > 1 ? { parent: path.slice(0, -1).join('.'), member: path.at(-1)! } : {}), variant });
      }
      if (!(mark & (REPEATS | DIFFERS))) return;
      const same = (mark & REPEATS) !== 0;
      if ((same ? ++this.repeats : ++this.differing) > most) return;
      const key = path.join('.');
      const places = this.placesOf(key);
      this.told.push({ key, same, places: [this.resolve(places, false).value!, places.find(place => place.id === id && place.variant === variant)!] });
    }, path);
    this.tooMany = this.steps > past;
  }

  /** Each of its keys' places, in flattenTree's order, with the key's hash,
   *  and whether it's an object's member; `path`, the key's names as it's
   *  read */
  private walk(met: (id: number, variant: number, hash: number, member: boolean) => void, path?: string[]): void {
    const { tree } = this, { tape, part, terms } = tree;
    const child = (id: number, name: string, hash: number, top: boolean, variant: number, above: number, member: boolean) => {
      path?.push(name);
      visit(id, nextHash(hash, top, name), false, variant, above, member);
      path?.pop();
    };
    const visit = (id: number, hash: number, top: boolean, variant: number, above: number, member: boolean): void => {
      if (tree.isLeafNode(id)) {
        if (!top) met(id, variant, hash || 1, member);
        return;
      }
      const n = tree.count(id);
      if (tape.kind[id] === TAPE_OBJECT) {
        for (let k = 0; k < n; k++) child(tree.child(id, k), part[tape.name[tree.child(id, k)]], hash, top, variant, above, true);
        if (!top && tree.hasField(id)) met(id, variant, hash || 1, member);
        return;
      }
      const byTerm = variant ? undefined : terms.get(id);
      const past = above + (byTerm ? 1 : 0), named = 1 + 2 * above;
      if (n === 1) {
        const record = tree.child(id, 0);
        visit(record, hash, top, variant, past, member);
        if (byTerm) {
          child(record, '0', hash, top, named, past, false);
          child(record, byTerm.keys().next().value!, hash, top, named + 1, past, false);
        }
        return;
      }
      if (!top && tree.isListNode(id)) met(id, variant, hash || 1, member);
      for (let k = 0; k < n; k++) child(tree.child(id, k), String(k), hash, top, variant, past, false);
      if (byTerm) for (const [term, k] of byTerm) child(tree.child(id, k), term, hash, top, named, past, false);
    };
    visit(0, 0, true, 0, 0, false);
  }

  /** Every place that gives a value, list or row of a key, in
   *  flattenTree's order, as locateFrom in values.ts finds one */
  placesOf(full: string): NodePlace[] {
    const { tree } = this, { tape, part, terms } = tree;
    const out: NodePlace[] = [];
    const join = (key: string, next: string) => (key ? key + '.' + next : next);
    const gather = (id: number, rest: string, key: string, own: string, variant: number, above: number, alias?: string, parent?: string, ownParent?: string, member?: string): void => {
      this.steps++;
      const past = (by: string) => (rest.length === by.length ? '' : rest.slice(by.length + 1));
      const starts = (by: string) => rest.startsWith(by) && (rest.length === by.length || rest.charCodeAt(by.length) === 46);
      const kind = tape.kind[id];
      const byTerm = kind !== TAPE_ARRAY || variant ? undefined : terms.get(id);
      if (kind === TAPE_ARRAY && tree.count(id) === 1) {
        const record = tree.child(id, 0);
        gather(record, rest, key, own, variant, above + (byTerm ? 1 : 0), alias, parent, ownParent, member);
        if (byTerm && rest) for (const [k, by] of ['0', byTerm.keys().next().value!].entries()) {
          if (starts(by)) gather(record, past(by), join(key, by), own, 1 + 2 * above + k, above + 1, join(key, by));
        }
        return;
      }
      if (!rest) {
        if (tree.isLeafNode(id) || (kind === TAPE_OBJECT ? tree.hasField(id) : tree.isListNode(id))) out.push({ id, key, parent, ownParent, member, own, variant, alias });
        return;
      }
      if (kind === TAPE_OBJECT) {
        for (const next of tree.membersAt(id, rest)) {
          const name = part[tape.name[next]];
          gather(next, past(name), join(key, name), join(own, name), variant, above, alias, key || undefined, own || undefined, name);
        }
        return;
      }
      if (kind !== TAPE_ARRAY) return;
      const dot = rest.indexOf('.');
      const place = tree.placeIn(id, dot < 0 ? rest : rest.slice(0, dot));
      if (place >= 0) gather(tree.child(id, place), past(String(place)), join(key, String(place)), join(own, String(place)), variant, above + (byTerm ? 1 : 0), alias);
      if (byTerm) for (const [term, k] of tree.termsAt(byTerm, rest)) gather(tree.child(id, k), past(term), join(key, term), join(own, String(k)), 1 + 2 * above, above + 1, join(key, term));
    };
    if (full && full.charCodeAt(0) !== 46 && full.charCodeAt(full.length - 1) !== 46) gather(0, full, '', '', 0, 0);
    return out;
  }

  /** Marks the places of the key read, whose hash another has, once */
  private meet(id: number, variant: number, path: string[]): void {
    if (this.marks.get(id, variant) & FOUND) return;
    const places = this.placesOf(path.join('.'));
    if (places.length > 1) this.resolve(places, true);
  }

  /** What a key's places give, by flattenTree's rules, each of which `mark`
   *  marks; but a record's by its term that clashed, which given() leaves
   *  out */
  private resolve(places: NodePlace[], mark: boolean): KeyGiven {
    const { tree } = this;
    const given: KeyGiven = {};
    // Where the key is listed, the first place it had
    const first: { value?: NodePlace; list?: NodePlace; row?: NodePlace } = {};
    let fields: Map<string, Field> | undefined;
    const clash = (place: NodePlace) => {
      this.clashed.add(place.alias!);
      this.losesRows = true;
    };
    // One about to be given, by a record's term or not, beside those that
    // are of any kind
    const meet = (place: NodePlace) => {
      if (place.variant) {
        if ([given.value, given.list, given.row].some(other => other && !other.variant)) clash(place);
      } else {
        const by = [given.value, given.list, given.row].find(other => other?.variant);
        if (by) clash(by);
      }
    };
    const give = (kind: 'value' | 'list' | 'row', place: NodePlace) => {
      given[kind] = place;
      first[kind] ??= place;
    };
    const marks: number[] = [];
    for (const place of places) {
      const { id } = place, named = place.variant !== 0;
      let bits = FOUND;
      if (tree.isLeafNode(id)) {
        meet(place);
        const had = given.value;
        const taken = named && (had ?? (given.list?.variant === 0 ? given.list : undefined));
        if (taken) {
          if (!taken.variant) clash(place);
          bits |= LOST;
        } else {
          if (!named && given.list?.variant) clash(given.list);
          if (had?.variant) clash(had);
          if (!had || had.variant) give('value', place);
          else {
            bits |= LOST;
            if (sameValue(tree.value(had.id), tree.value(id))) bits |= REPEATS;
            else if (!given.differs) {
              given.differs = { values: [had, place] };
              bits |= DIFFERS;
              this.differ = true;
            }
          }
        }
      } else if (tree.tape.kind[id] === TAPE_OBJECT) {
        if (!named) {
          const own = this.fieldsOf(id);
          const by = fields && !given.differs ? this.disagreement(fields, own) : undefined;
          if (by !== undefined) {
            given.differs = { fields: [fields!.get(by)!, own.get(by)!] };
            bits |= ROW_DIFFERS;
            this.differ = true;
          }
          if (!fields) fields = own;
          else for (const [name, field] of own) if (!fields.has(name)) fields.set(name, field);
        }
        meet(place);
        if (!given.row || !named && given.row.variant) give('row', place);
        else {
          bits |= LOST;
          if (!named) this.losesRows = true;
        }
      } else {
        meet(place);
        if (!given.value || !named && given.value.variant) {
          if (!given.list) give('list', place);
          else if (named && !given.list.variant) clash(place);
          else if (!named && given.list.variant) {
            clash(given.list);
            give('list', place);
          }
        }
      }
      marks.push(bits);
    }
    if (mark) places.forEach((place, k) => {
      const at = place.id * 2 + (place.variant ? 1 : 0);
      let bits = marks[k];
      const kinds = [['value', given.value, first.value], ['list', given.list, first.list], ['row', given.row, first.row]] as const;
      const listed = kinds.find(([, , at]) => at === place);
      if (!listed) bits |= SILENT;
      else if (listed[1] !== place) bits |= KEPT;
      this.marks.set(place.id, place.variant, bits);
      this.found[at >> 5] |= 1 << (at & 31);
    });
    return given;
  }

  /** What a key gives */
  given(key: string): KeyGiven | undefined {
    const places = this.placesOf(key);
    if (!places.length) return undefined;
    const given = this.resolve(places, false);
    for (const kind of ['value', 'list', 'row'] as const) if (given[kind]?.alias !== undefined && this.clashed.has(given[kind].alias)) given[kind] = undefined;
    return given;
  }

  /** Whether the record a key names by its term, or its place in a list of
   *  one, gives none of its keys so */
  get dropsAny(): boolean { return this.clashed.size > 0; }
  drops(alias: string): boolean { return this.clashed.has(alias); }

  /** Whether a key is listed at one of its places, in a record `dropped` */
  lists(id: number, variant: number, dropped: boolean): boolean {
    const mark = this.marks.get(id, variant);
    return !(mark & SILENT) && (!dropped || (mark & KEPT) !== 0);
  }
  /** Whether one of the keys of a TapeTree's place is given twice */
  isFound(at: number): boolean { return (this.found[at >> 5] & 1 << (at & 31)) !== 0; }
  /** Whether a key's conflict is found at one of its places */
  differsAt(id: number, variant: number): boolean { return (this.marks.get(id, variant) & (DIFFERS | ROW_DIFFERS)) !== 0; }
  /** The place whose parent a leaf's field has, where it isn't its own: none
   *  where it gives no value */
  claimOf(id: number): { parent?: string; member?: string; variant: number } | undefined {
    return this.marks.get(id, 0) & LOST ? this.claims.get(id) ?? { variant: -1 } : undefined;
  }
}
