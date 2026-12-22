// A values file's nodes as its reader finds them, without an object each,
// which values.ts's lazyValues finds keys in: JSON's, read by scanJson in
// values.ts, and plain YAML's, read by plainYamlTape in yaml-values.ts. A
// module of its own, which both import, so the YAML bundle (out/yaml.js,
// see `lazy` in esbuild.mjs) holds it without values.ts.
import type { Value, ValueTree } from './values';

/** A node's kind: an object, an array, or a leaf, each kind of leaf after
 *  TAPE_ARRAY, which only its reader's `value` reads */
export const TAPE_OBJECT = 0, TAPE_ARRAY = 1;

/** How a leaf's value is read of its text from its `start` to its `first`,
 *  where that tells two leaves' values the same without either made: not
 *  told, as one with an escape; missing; the text a number, or a string; a
 *  YAML plain scalar or a CSV cell, which is any of the three by its text;
 *  or a string in quotes. The first four in this order (see sameLeaf in
 *  value-meet.ts) */
export const READ_OTHER = 0, READ_MISSING = 1, READ_NUMBER = 2, READ_STRING = 3, READ_PLAIN_YAML = 4, READ_PLAIN_CSV = 5, READ_QUOTED = 6;

/**
 * A file's nodes: a node's kind, where it starts in `text`, its line, from
 * 0, and, of an object's member, its name, an index into `raw`, or -1. An
 * object's or array's children are in `children`, from its `first`, their
 * count first; a leaf's `first` is what its reader keeps there, as where
 * it ends. Its first node is the file's whole value.
 */
export interface ValueTape {
  text: string;
  size: number;
  kind: Uint8Array;
  start: Int32Array;
  line: Int32Array;
  name: Int32Array;
  first: Int32Array;
  children: Int32Array;
  /** Each name as it reads, once */
  raw: string[];
  /** By a leaf's kind, how its text is read (see READ_OTHER) */
  reads: Uint8Array;
  /** A leaf's value */
  value(id: number): Value;
}

/** A tape as a reader writes it, its nodes in the order they start, a
 *  node's children closed after they are */
export class TapeWriter {
  size = 0;
  /** Its objects and arrays, the rest of its nodes leaves, counted past
   *  `most` too */
  containers = 0;
  kind = new Uint8Array(1024);
  start = new Int32Array(1024);
  line = new Int32Array(1024);
  name = new Int32Array(1024);
  first = new Int32Array(1024);
  private children = new Int32Array(1024);
  private childrenSize = 0;
  /** The children of the objects and arrays open, the innermost last */
  private stack = new Int32Array(256);
  top = 0;
  readonly raw: string[] = [];
  /** Each name's index, by its text */
  private ids = new Map<string, number>();
  /** Each name as written, which a later one is compared with */
  private written: string[] = [];
  /** The name last at each depth and place, which the next object's is
   *  most likely to be, as a data frame's records repeat them */
  private hints: number[][] = [];

  /** `most`: the nodes it keeps, past which it counts them only, as a
   *  reader that gives an error past that many has no more use for them */
  constructor(readonly text: string, private readonly most = Infinity) {}

  /** A node of `kind` that starts at `from`, on `line` */
  node(kind: number, from: number, line: number): number {
    if (kind === TAPE_OBJECT || kind === TAPE_ARRAY) this.containers++;
    if (this.size >= this.most) return this.size++;
    if (this.size === this.kind.length) {
      const room = this.size * 2;
      this.kind = grown(this.kind, room);
      this.start = grown(this.start, room);
      this.line = grown(this.line, room);
      this.name = grown(this.name, room);
      this.first = grown(this.first, room);
    }
    const id = this.size++;
    this.kind[id] = kind;
    this.start[id] = from;
    this.line[id] = line;
    this.name[id] = -1;
    return id;
  }

  /** A leaf of `kind` from `from` to `to`, which `first` keeps */
  leaf(kind: number, from: number, to: number, line: number): number {
    const id = this.node(kind, from, line);
    this.first[id] = to;
    return id;
  }

  /** A child of the object or array open, the first after `top` was taken */
  push(id: number): void {
    if (this.size > this.most) { this.top++; return; }
    if (this.top === this.stack.length) this.stack = grown(this.stack, this.top * 2);
    this.stack[this.top++] = id;
  }

  /** An object's or array's children, those pushed since `top` was `base` */
  close(id: number, base: number): void {
    if (this.size > this.most) { this.top = base; return; }
    const count = this.top - base;
    const size = this.childrenSize;
    if (size + count + 1 > this.children.length) this.children = grown(this.children, Math.max(this.children.length * 2, size + count + 1));
    this.first[id] = size;
    this.children[size] = count;
    this.children.set(this.stack.subarray(base, this.top), size + 1);
    this.childrenSize = size + count + 1;
    this.top = base;
  }

  /** A copy of a node and all below it, no deeper than `depth` below it,
   *  as an alias's is of its anchor's, each leaf of which `copied` is told,
   *  or -1 where it's deeper; none past the nodes it keeps, which it stops
   *  counting too */
  copy(from: number, depth: number, copied: (from: number, to: number) => void): number {
    if (depth < 0) return -1;
    if (this.size >= this.most) return this.node(this.kind[from], 0, 0);
    const kind = this.kind[from];
    const id = this.node(kind, this.start[from], this.line[from]);
    this.name[id] = this.name[from];
    if (kind !== TAPE_OBJECT && kind !== TAPE_ARRAY) {
      this.first[id] = this.first[from];
      copied(from, id);
      return id;
    }
    const base = this.top, at = this.first[from];
    for (let k = 0, n = this.children[at]; k < n; k++) {
      const child = this.copy(this.children[at + 1 + k], depth - 1, copied);
      if (child < 0) return -1;
      this.push(child);
    }
    this.close(id, base);
    return id;
  }

  /** The names of the members of the object open since `base` */
  namesSince(base: number): Set<number> {
    const names = new Set<number>();
    for (let k = base; k < this.top; k++) names.add(this.name[this.stack[k]]);
    return names;
  }

  /** Adds the members of a mapping, or of each of a list of them, to the
   *  object open, but those of a name `given`, which are the object's own
   *  and each source's before, and then this one's too; the source, and
   *  what's left out, made leaves of kind `none`, in no node; or false
   *  where it's no mapping */
  merge(source: number, given: Set<number>, none: number): boolean {
    if (this.size > this.most) return true;
    const at = this.first[source], n = this.children[at];
    if (this.kind[source] === TAPE_ARRAY) {
      for (let k = 0; k < n; k++) if (this.kind[this.children[at + 1 + k]] !== TAPE_OBJECT || !this.merge(this.children[at + 1 + k], given, none)) return false;
      this.kind[source] = none;
      return true;
    }
    if (this.kind[source] !== TAPE_OBJECT) return false;
    this.kind[source] = none;
    // Told as given once the source is read, so a name it gives twice is
    // twice the object's
    const added: number[] = [];
    for (let k = 0; k < n; k++) {
      const member = this.children[at + 1 + k];
      if (given.has(this.name[member])) this.drop(member, none);
      else {
        this.push(member);
        added.push(this.name[member]);
      }
    }
    for (const name of added) given.add(name);
    return true;
  }

  /** Makes a node and all below it leaves of kind `none` */
  private drop(id: number, none: number): void {
    if (this.kind[id] === TAPE_OBJECT || this.kind[id] === TAPE_ARRAY) for (let k = 0, at = this.first[id]; k < this.children[at]; k++) this.drop(this.children[at + 1 + k], none);
    this.kind[id] = none;
  }

  /** An object's line, where it's one it keeps */
  setLine(id: number, line: number): void { if (id < this.kind.length && this.kind[id] === TAPE_OBJECT) this.line[id] = line; }

  /** The index of the name written from `from` to `to`, at `place` among an
   *  object's members at `depth`, which reads as `reads` where that isn't
   *  as written, as a name with an escape or in quotes */
  nameOf(depth: number, place: number, from: number, to: number, reads?: string): number {
    // None past the nodes it keeps, which only count
    if (this.size >= this.most) return -1;
    const hint = this.hints[depth]?.[place];
    if (hint !== undefined && this.written[hint].length === to - from && this.text.startsWith(this.written[hint], from)) return hint;
    const asWritten = this.text.slice(from, to);
    const text = reads ?? asWritten;
    let id = this.ids.get(text);
    if (id === undefined) {
      id = this.raw.length;
      this.raw.push(text);
      this.written.push(asWritten);
      this.ids.set(text, id);
    }
    (this.hints[depth] ??= [])[place] = id;
    return id;
  }

  /** The tape written, each leaf's value as `value` reads it from the
   *  tape, which holds none of the writer's room to grow, and how each kind
   *  of leaf's text is read */
  finish(value: (tape: ValueTape, id: number) => Value, reads: readonly number[]): ValueTape {
    const size = this.size;
    const tape: ValueTape = {
      text: this.text, size, kind: this.kind.slice(0, size), start: this.start.slice(0, size), line: this.line.slice(0, size),
      name: this.name.slice(0, size), first: this.first.slice(0, size), children: this.children.slice(0, this.childrenSize),
      raw: this.raw, reads: Uint8Array.from(reads), value: id => value(tape, id),
    };
    return tape;
  }
}

function grown<T extends Uint8Array | Int32Array>(array: T, to: number): T {
  const bigger = new (array.constructor as new (n: number) => T)(to);
  bigger.set(array);
  return bigger;
}

/** A tape's tree, as its reader would have made it, an object's line its
 *  node's */
export function tapeTree(tape: ValueTape): ValueTree {
  const { kind, line, name, first, children, raw } = tape;
  const visit = (id: number): ValueTree => {
    const k = kind[id];
    if (k > TAPE_ARRAY) return { kind: 'leaf', value: tape.value(id), line: line[id] };
    const items = children.subarray(first[id] + 1, first[id] + 1 + children[first[id]]);
    if (k === TAPE_ARRAY) return { kind: 'array', items: Array.from(items, visit) };
    return { kind: 'object', entries: Array.from(items, (child): [string, ValueTree] => [raw[name[child]], visit(child)]), line: line[id] };
  };
  return visit(0);
}
