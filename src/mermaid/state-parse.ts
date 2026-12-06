// Mermaid state diagram source (`stateDiagram` / `stateDiagram-v2`) read
// into states, transitions, composite states and their concurrent regions,
// as Mermaid 12's grammar and its state database read them:
//
// - Statements end at a newline or where the next one starts: `a b` is two
//   states, and `state C { x --> y }` may sit on one line. A `;` is an
//   error, as in Mermaid.
// - A state is named by id; `id : text` and `state "text" as id` give it
//   descriptions, in order (one is shown in place of its id, more as a
//   title over the rest). `state id <<choice>>`, `<<fork>>`, `<<join>>`
//   (or `[[…]]`) give its kind.
// - `[*]` is the start of the scope it is written in where it begins a
//   transition (or stands alone), and its end where it ends one: one start
//   and one end per scope (the diagram, each composite, each region).
// - A state is in the innermost composite (or region) it was last named
//   in, as Mermaid has it; naming it at the top level doesn't move it out.
// - `--` inside a composite splits its body into concurrent regions.
// - classDef, class, ::: and style apply wherever they're written, to
//   states named anywhere in the diagram.
// - Comments (%%, #), accTitle / accDescr, click, scale, hide empty
//   description and floating notes (`note "…" as N`) are read and dropped.
// Anything else is an error, with its line.

import { decodeLabel, MAX_EDGES, MermaidError, parseStyle, type StyleProps } from './common';
import type { Direction } from './graph-render';

/** The most states a diagram may have, start and end states counted: past
 *  these, layout's passes would take too long to run on each keystroke */
export const MAX_STATES = 250;
/** The most composite states one may be nested in */
export const MAX_DEPTH = 20;

export type StateKind = 'state' | 'start' | 'end' | 'choice' | 'fork' | 'join';

export interface StateNode {
  id: string;
  kind: StateKind;
  /** None shows its id; one shows in its place; more, the first as a title
   *  over the rest */
  descriptions: string[];
  /** The composite or region it is in; none at the top level */
  parent?: string;
  classes: string[];
  style: StyleProps;
  /** Its notes, in order, each on the side it names */
  notes: Array<{ side: 'left' | 'right'; text: string }>;
}

export interface Transition { from: string; to: string; label: string }

export interface StateDiagram {
  direction: Direction;
  /** In the order first named; start and end states' ids start with \0 */
  states: Map<string, StateNode>;
  transitions: Transition[];
  /** Composite states, by id: the direction given in their body, and their
   *  concurrent regions, in order (none where there is no `--`) */
  composites: Map<string, { direction?: Direction; regions: string[] }>;
  /** Concurrent regions, by id (\0region:n): the composite each is in */
  regions: Map<string, { id: string; composite: string; direction?: Direction }>;
  classDefs: Map<string, StyleProps>;
}

interface Ref { id: string; classes: string[] }
type Stmt =
  | { t: 'ref'; ref: Ref; descr?: string; line: number }
  | { t: 'rel'; a: Ref; b: Ref; label: string; line: number }
  | { t: 'decl'; id: string; kind: StateKind; descriptions: string[]; classes: string[]; doc?: Stmt[]; line: number }
  | { t: 'note'; id: string; side: 'left' | 'right'; text: string; line: number }
  | { t: 'divider'; line: number }
  | { t: 'dir'; value: Direction };

const DIRECTIONS: Record<string, Direction> = { TB: 'TB', TD: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' };

/** The source's statements, as a tree of composites' bodies */
class Reader {
  pos = 0;
  readonly classDefs = new Map<string, StyleProps>();
  readonly classes: Array<{ ids: string[]; cls: string }> = [];
  readonly styles: Array<{ ids: string[]; style: StyleProps }> = [];
  private readonly lineStarts: number[] = [0];

  constructor(readonly s: string, readonly firstLine: number) {
    for (let i = 0; i < s.length; i++) if (s[i] === '\n') this.lineStarts.push(i + 1);
  }

  lineAt(pos: number): number {
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return this.firstLine + lo;
  }

  fail(message: string, pos = this.pos): never { throw new MermaidError(message, this.lineAt(pos)); }

  /** What is left of the current line */
  get line(): string {
    const end = this.s.indexOf('\n', this.pos);
    return this.s.slice(this.pos, end < 0 ? this.s.length : end);
  }

  skipLine(): void { this.pos += this.line.length; }

  /** What is left of the current line, up to a `}` that closes the
   *  composite `open` where that was opened on this line */
  lineIn(open?: { brace: number }): string {
    if (!open || this.lineAt(open.brace) !== this.lineAt(this.pos)) return this.line;
    return this.upToBrace();
  }

  /** What is left of the current line, up to a `}` before any %% comment
   *  (one in the comment closes nothing) */
  upToBrace(): string {
    const line = this.line;
    const close = line.indexOf('}'), comment = line.indexOf('%%');
    return close < 0 || (comment >= 0 && comment < close) ? line : line.slice(0, close);
  }

  skipInline(): void { while (this.pos < this.s.length && (this.s[this.pos] === ' ' || this.s[this.pos] === '\t' || this.s[this.pos] === '\r')) this.pos++; }

  /** Takes `re` (anchored with ^) at the reader, or nothing */
  take(re: RegExp): RegExpExecArray | null {
    const m = re.exec(this.s.slice(this.pos, this.pos + 4096));
    if (m) this.pos += m[0].length;
    return m;
  }

  unexpected(): never { this.fail('Unexpected "' + this.line.trim().slice(0, 30) + '"'); }

  /** A body's statements, up to its closing } (or the end, at the top) */
  doc(depth: number, open?: { id: string; pos: number; brace: number }): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      while (this.pos < this.s.length && /\s/.test(this.s[this.pos])) this.pos++;
      if (this.pos >= this.s.length) {
        if (open) this.fail(open.id + ' has no closing }', open.pos);
        return out;
      }
      const c = this.s[this.pos];
      const start = this.pos;
      const line = this.lineAt(start);
      if (c === '}') {
        if (!open) this.fail('} without a composite state');
        this.pos++;
        return out;
      }
      if (this.s.startsWith('%%', this.pos) || c === '#') { this.skipLine(); continue; }
      if (c === ';') this.fail('Unexpected ";": a state diagram\'s statements end at a line\'s end');
      let m: RegExpExecArray | null;
      if (this.take(/^click\b/i)) { this.skipLine(); continue; }
      if ((m = this.take(/^direction\s+(\w+)/i))) {
        const value = DIRECTIONS[m[1].toUpperCase()];
        if (!value) this.fail('Unknown direction ' + m[1]);
        out.push({ t: 'dir', value });
        // Up to the line's end or the composite's }
        if (open) this.pos += this.upToBrace().length;
        else this.skipLine();
        continue;
      }
      if ((m = this.take(/^classDef\s+(\w+)[ \t]*/i))) {
        // A class defined again takes the new properties over its old ones
        this.classDefs.set(m[1], { ...this.classDefs.get(m[1]), ...parseStyle(this.line.trim()) });
        this.skipLine();
        continue;
      }
      if ((m = this.take(/^class\s+(\w+(?:\s*,\s*\w+)*)[ \t]*/i))) {
        const cls = this.line.split('%%')[0].trim();
        if (!/^[\w-]+$/.test(cls)) this.fail('Expected a class name after class ' + m[1]);
        this.classes.push({ ids: m[1].split(',').map(x => x.trim()), cls });
        this.skipLine();
        continue;
      }
      if ((m = this.take(/^style\s+([\w,]+)[ \t]+/i))) {
        this.styles.push({ ids: m[1].split(',').map(x => x.trim()).filter(Boolean), style: parseStyle(this.line.trim()) });
        this.skipLine();
        continue;
      }
      if (this.take(/^(scale\s+\d+\s+width|hide empty description|acc(Title|Descr)\s*:)/i)) { this.skipLine(); continue; }
      if (this.take(/^accDescr\s*\{/i)) {
        const end = this.s.indexOf('}', this.pos);
        if (end < 0) this.fail('accDescr { has no closing }', start);
        this.pos = end + 1;
        continue;
      }
      if (this.take(/^state\s+/i)) { out.push(this.state(depth, line, start)); continue; }
      if (this.take(/^note\s+/i)) {
        const note = this.note(line, start);
        if (note) out.push(note);
        continue;
      }
      if (this.s.startsWith('--', this.pos) && !this.s.startsWith('-->', this.pos)) {
        if (!open) this.fail('-- splits a composite state into concurrent regions; it can only be inside one');
        this.pos += 2;
        out.push({ t: 'divider', line });
        continue;
      }
      const a = this.ref();
      this.skipInline();
      if (this.s.startsWith('-->', this.pos)) {
        this.pos += 3;
        this.skipInline();
        if (!this.line.trim()) this.fail('Expected a state after -->');
        const b = this.ref();
        out.push({ t: 'rel', a, b, label: this.descr(open) ?? '', line });
        continue;
      }
      out.push({ t: 'ref', ref: a, descr: this.descr(open), line });
    }
  }

  /** A state's id ([*] or a word), with a class after ::: */
  ref(): Ref {
    let id: string;
    if (this.s.startsWith('[*]', this.pos)) { id = '[*]'; this.pos += 3; }
    else {
      const m = /^[^:\s\-{};%"]+(?:%(?!%)[^:\s\-{};%]*)*/.exec(this.line);
      if (!m) this.unexpected();
      id = m[0];
      this.pos += id.length;
    }
    const classes: string[] = [];
    // Spaces may stand round the :::
    const before = this.pos;
    this.skipInline();
    if (!this.s.startsWith(':::', this.pos)) this.pos = before;
    else {
      this.pos += 3;
      this.skipInline();
      const m = /^[\w-]+/.exec(this.line);
      if (!m) this.fail('Expected a class name after :::');
      classes.push(m[0]);
      this.pos += m[0].length;
    }
    return { id, classes };
  }

  /** A description after a colon, to the line's end (or the } of a
   *  composite opened on the line) */
  descr(open?: { brace: number }): string | undefined {
    this.skipInline();
    if (this.s[this.pos] !== ':' || this.s.startsWith(':::', this.pos)) return undefined;
    const rest = this.lineIn(open);
    this.pos += rest.length;
    return rest.slice(1).trim();
  }

  /** What follows `state `: a described state, a kind, or a composite */
  state(depth: number, line: number, start: number): Stmt {
    let id: string;
    let kind: StateKind = 'state';
    const descriptions: string[] = [], classes: string[] = [];
    // A class after the id: `A:::hot`, `"T" as A ::: hot`
    const classAfter = () => {
      const m = this.take(/^[ \t]*:::[ \t]*([\w-]+)/);
      if (m) classes.push(m[1]);
    };
    if (this.s[this.pos] === '"') {
      const end = this.s.indexOf('"', this.pos + 1);
      if (end < 0) this.fail('Unclosed quote');
      const text = this.s.slice(this.pos + 1, end).trim();
      this.pos = end + 1;
      if (!this.take(/^\s*as\s+/i)) this.fail('Expected as and an id after "' + text + '"');
      const m = /^(?:(?!:::)[^\n{:%])*(?:%(?!%)(?:(?!:::)[^\n{:%])*)*/.exec(this.line)!;
      id = m[0].trim();
      this.pos += m[0].length;
      if (!id) this.fail('Expected an id after as');
      // Decoded where they're given to the state
      descriptions.push(text);
      classAfter();
      // `"Title" as id:Body`: a second description
      if (this.s[this.pos] === ':' && !this.s.startsWith(':::', this.pos)) {
        const body = /^:([^\n{]*)/.exec(this.line)![1].split('%%')[0];
        this.pos += 1 + body.length;
        if (body.trim()) descriptions.push(body.trim());
      }
    } else {
      const words = /^\w+\s+\w+.*?(?=\{)/.exec(this.line);
      if (words) this.fail('A state\'s name is one word: "' + words[0].trim() + '"');
      const m = /^(?:(?!<<|\[\[|:::)[^\s{])+/.exec(this.line);
      if (!m) this.unexpected();
      id = m[0];
      this.pos += id.length;
      classAfter();
      // A kind right after the id
      const k = this.take(/^[ \t]*(?:<<|\[\[)(fork|join|choice)(?:>>|\]\])/i);
      if (k) kind = k[1].toLowerCase() as StateKind;
    }
    this.skipInline();
    if (kind !== 'state' || this.s[this.pos] !== '{') return { t: 'decl', id, kind, descriptions, classes, line };
    if (depth >= MAX_DEPTH) this.fail('Composite states nested too deep to draw (at most ' + MAX_DEPTH + ')');
    this.pos++;
    const doc = this.doc(depth + 1, { id, pos: start, brace: this.pos - 1 });
    return { t: 'decl', id, kind: 'state', descriptions, classes, doc, line };
  }

  /** What follows `note `: a note beside a state, or a floating one (none) */
  note(line: number, start: number): Stmt | undefined {
    const side = this.take(/^(left|right)\s+of\s+/i);
    if (!side) {
      if (this.take(/^"[^"]*"\s*as\s*\S+/)) { this.skipLine(); return undefined; }
      this.fail('Expected left of, right of or a quoted note after note');
    }
    const m = /^[^:\s\-]+/.exec(this.line);
    if (!m) this.fail('Expected a state after note ' + side[1] + ' of');
    const id = m[0].split('%%')[0];
    this.pos += m[0].length;
    this.skipInline();
    let text: string;
    if (this.s[this.pos] === ':') {
      text = this.line.slice(1).trim();
      if (!text) this.fail('Expected the note\'s text after the colon');
      this.skipLine();
    } else {
      const end = /\n[ \t]*end note(?=\s|$)/i.exec(this.s.slice(this.pos));
      if (!end) this.fail('note ' + side[1] + ' of ' + id + ' has no end note', start);
      text = this.s.slice(this.pos, this.pos + end.index).split('\n').map(l => l.trim()).join('\n').trim();
      this.pos += end.index + end[0].length;
    }
    return { t: 'note', id, side: side[1].toLowerCase() as 'left' | 'right', text: decodeLabel(text).replace(/\\n/g, '\n'), line };
  }
}

/** The state diagram in `source`, whose first line is its header */
export function parseState(source: string, firstLine = 1): StateDiagram {
  const header = /^\s*stateDiagram(-v2)?(?=\s|$)/.exec(source);
  if (!header) throw new MermaidError('Expected stateDiagram or stateDiagram-v2', firstLine);
  // The header's line is kept, so lines count from it
  const r = new Reader(header[0].replace(/[^\n]/g, ' ') + source.slice(header[0].length), firstLine);
  const root = r.doc(0);

  const d: StateDiagram = { direction: lastDirection(root) ?? 'TB', states: new Map(), transitions: [], composites: new Map(), regions: new Map(), classDefs: r.classDefs };
  /** The line of each state's second description, which a composite can't have */
  const secondDescription = new Map<string, number>();

  /** The container a container is in */
  const up = (c: string): string | undefined => d.regions.get(c)?.composite ?? d.states.get(c)?.parent;
  const touch = (id: string, scope: string | undefined, kind: StateKind, line: number): StateNode => {
    let s = d.states.get(id);
    if (!s) {
      if (d.states.size >= MAX_STATES) throw new MermaidError('Too many states to draw (at most ' + MAX_STATES + ')', line);
      s = { id, kind, descriptions: [], classes: [], style: {}, notes: [] };
      d.states.set(id, s);
    }
    // In the scope it's named in, unless that is inside it
    if (scope !== undefined) {
      let c: string | undefined = scope;
      while (c !== undefined && c !== id) c = up(c);
      if (c === undefined) s.parent = scope;
    }
    return s;
  };
  const named = (ref: Ref, scope: string | undefined, end: 'start' | 'end', line: number): StateNode => {
    const s = ref.id === '[*]' ? touch('\u0000' + end + ':' + (scope ?? ''), scope, end, line) : touch(ref.id, scope, 'state', line);
    for (const c of ref.classes) if (!s.classes.includes(c)) s.classes.push(c);
    return s;
  };
  const describe = (s: StateNode, text: string, line: number) => {
    s.descriptions.push(decodeLabel(text));
    if (s.descriptions.length === 2) secondDescription.set(s.id, line);
  };

  let regionCount = 0;
  const walk = (doc: Stmt[], scope: string | undefined) => {
    // A composite's body split at -- into regions, where it has two or more
    // that hold something
    const segments: Stmt[][] = [[]];
    for (const st of doc) {
      if (st.t === 'divider') segments.push([]);
      else segments[segments.length - 1].push(st);
    }
    const parts = segments.filter(s => s.length > 0);
    if (scope !== undefined && parts.length > 1) {
      for (const part of parts) {
        const id = '\u0000region:' + (++regionCount);
        d.regions.set(id, { id, composite: scope, direction: lastDirection(part) });
        d.composites.get(scope)!.regions.push(id);
        statements(part, id);
      }
    } else statements(parts.flat(), scope);
  };
  const statements = (doc: Stmt[], scope: string | undefined) => {
    for (const st of doc) {
      switch (st.t) {
        case 'ref': {
          const s = named(st.ref, scope, 'start', st.line);
          if (st.descr) describe(s, st.descr, st.line);
          break;
        }
        case 'rel': {
          const a = named(st.a, scope, 'start', st.line), b = named(st.b, scope, 'end', st.line);
          if (d.transitions.length >= MAX_EDGES) throw new MermaidError('Too many transitions to draw (at most ' + MAX_EDGES + ')', st.line);
          d.transitions.push({ from: a.id, to: b.id, label: st.label ? decodeLabel(st.label) : '' });
          break;
        }
        case 'decl': {
          const s = touch(st.id, scope, 'state', st.line);
          if (st.kind !== 'state') s.kind = st.kind;
          for (const c of st.classes) if (!s.classes.includes(c)) s.classes.push(c);
          for (const text of st.descriptions) describe(s, text, st.line);
          if (st.doc) {
            const c = d.composites.get(st.id) ?? { regions: [] };
            c.direction = lastDirection(st.doc) ?? c.direction;
            d.composites.set(st.id, c);
            walk(st.doc, st.id);
          }
          break;
        }
        case 'note':
          touch(st.id, scope, 'state', st.line).notes.push({ side: st.side, text: st.text });
          break;
      }
    }
  };
  walk(root, undefined);

  for (const id of d.composites.keys()) {
    const s = d.states.get(id)!;
    s.kind = 'state';
    if (s.descriptions.length > 1) throw new MermaidError('Composite state ' + id + ' takes one description, its title', secondDescription.get(id));
  }
  for (const { ids, cls } of r.classes) for (const id of ids) {
    const s = d.states.get(id);
    if (s && !s.classes.includes(cls)) s.classes.push(cls);
  }
  for (const { ids, style } of r.styles) for (const id of ids) {
    const s = d.states.get(id);
    if (s) Object.assign(s.style, style);
  }
  return d;
}

/** The last direction a body gives, outside the composites in it */
function lastDirection(doc: Stmt[]): Direction | undefined {
  let dir: Direction | undefined;
  for (const st of doc) if (st.t === 'dir') dir = st.value;
  return dir;
}
