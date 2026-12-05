// Mermaid flowchart source (`graph` / `flowchart`) read into nodes, edges
// and subgraphs. What Mermaid's flowchart grammar has that a manuscript's
// diagram uses: the header and its direction; statements split by newlines
// and semicolons; nodes with an id, a shape and a label; edges of every
// stroke, head and length, with labels, chained (A --> B --> C) and fanned
// (A & B --> C); subgraphs, nested, with titles; classDef, class, :::,
// style and linkStyle. click/callback lines and accessibility lines are
// read and dropped. Anything else is an error, with its line.

import { decodeLabel, MermaidError, parseStyle, type StyleProps } from './common';

export type Direction = 'TB' | 'BT' | 'LR' | 'RL';

export type NodeShape =
  | 'rect' | 'rounded' | 'stadium' | 'subroutine' | 'cylinder' | 'circle' | 'doublecircle'
  | 'diamond' | 'hexagon' | 'flag' | 'lean-right' | 'lean-left' | 'trapezoid' | 'trapezoid-alt';

export interface FlowNode {
  id: string;
  label: string;
  shape: NodeShape;
  classes: string[];
  style: StyleProps;
}

export type EdgeStroke = 'solid' | 'dotted' | 'thick' | 'invisible';
export type EdgeEnd = 'none' | 'arrow' | 'cross' | 'circle';

export interface FlowEdge {
  from: string;
  to: string;
  label: string;
  stroke: EdgeStroke;
  head: EdgeEnd;   // at `to`
  tail: EdgeEnd;   // at `from`
  /** Ranks the edge spans at least: 1, more for a longer arrow (--->) */
  length: number;
  style: StyleProps;
}

export interface FlowSubgraph {
  id: string;
  title: string;
  /** Node ids directly in it (not in a subgraph inside it) */
  nodes: string[];
  /** Subgraph ids directly in it */
  children: string[];
  parent?: string;
  classes: string[];
  style: StyleProps;
}

export interface Flowchart {
  direction: Direction;
  nodes: Map<string, FlowNode>;
  edges: FlowEdge[];
  subgraphs: Map<string, FlowSubgraph>;
  /** Top-level subgraph ids, in order */
  rootSubgraphs: string[];
  classDefs: Map<string, StyleProps>;
}

const DIRECTIONS: Record<string, Direction> = { TB: 'TB', TD: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' };

/** Shape openers, longest first, and the closer each takes */
const SHAPES: ReadonlyArray<readonly [string, string, NodeShape]> = [
  ['(((', ')))', 'doublecircle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[[', ']]', 'subroutine'],
  ['[(', ')]', 'cylinder'],
  ['{{', '}}', 'hexagon'],
  ['[/', '/]', 'lean-right'],
  ['[\\', '\\]', 'lean-left'],
  ['[/', '\\]', 'trapezoid'],
  ['[\\', '/]', 'trapezoid-alt'],
  ['[', ']', 'rect'],
  ['(', ')', 'rounded'],
  ['{', '}', 'diamond'],
  ['>', ']', 'flag'],
];

const ID_CHAR = /[\p{L}\p{N}_]/u;

/** A statement's text, its line in the source (1-based) */
interface Statement { text: string; line: number }

/** The source's statements: its lines, a quoted label running over
 *  several as one, split at semicolons outside quotes and labels, without
 *  comments */
function statements(lines: readonly string[], firstLine: number): Statement[] {
  const out: Statement[] = [];
  const logical: Array<{ raw: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*%%/.test(lines[i])) continue;
    let raw = lines[i];
    const line = firstLine + i;
    while ((raw.split('"').length - 1) % 2 === 1 && i + 1 < lines.length) raw += '\n' + lines[++i];
    logical.push({ raw, line });
  }
  logical.forEach(({ raw, line }) => {
    let start = 0, quote = false, depth = 0, pipe = false;
    for (let j = 0; j < raw.length; j++) {
      const c = raw[j];
      if (c === '"') quote = !quote;
      else if (quote) continue;
      else if (c === '|') pipe = !pipe;
      else if ('[({'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
      else if (c === ';' && depth === 0 && !pipe) {
        const t = raw.slice(start, j).trim();
        if (t) out.push({ text: t, line });
        start = j + 1;
      }
    }
    const t = raw.slice(start).trim();
    if (t) out.push({ text: t, line });
  });
  return out;
}

class Reader {
  pos = 0;
  constructor(readonly s: string, readonly line: number) {}
  get rest(): string { return this.s.slice(this.pos); }
  get done(): boolean { return this.pos >= this.s.length; }
  skipSpace(): void { while (this.pos < this.s.length && /\s/.test(this.s[this.pos])) this.pos++; }
  fail(message: string): never { throw new MermaidError(message, this.line); }
}

/** An id at the reader: letters, digits and _, and - or . between them
 *  where they start no arrow */
function readId(r: Reader): string | undefined {
  const s = r.s;
  let i = r.pos;
  if (i >= s.length || !ID_CHAR.test(s[i])) {
    // A surrogate pair's letter (outside the BMP) is one char of the regex's
    const cp = s.codePointAt(i);
    if (cp === undefined || !ID_CHAR.test(String.fromCodePoint(cp))) return undefined;
  }
  while (i < s.length) {
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    if (ID_CHAR.test(ch)) { i += ch.length; continue; }
    if ((ch === '-' || ch === '.') && i + 1 < s.length && ID_CHAR.test(s[i + 1])) { i++; continue; }
    break;
  }
  // An id ending in x or o right before an arrow (A x--x B is spaced, so
  // this is Ax--> B's id, Ax): keep it, as Mermaid does
  const id = s.slice(r.pos, i);
  r.pos = i;
  return id;
}

/** A label up to `closer`, quoted ("…") or not, decoded */
function readLabel(r: Reader, closer: string): string {
  r.skipSpace();
  const s = r.s;
  if (s[r.pos] === '"') {
    const end = s.indexOf('"', r.pos + 1);
    if (end < 0) r.fail('Unclosed quote');
    const text = s.slice(r.pos + 1, end);
    r.pos = end + 1;
    r.skipSpace();
    if (!s.startsWith(closer, r.pos)) r.fail('Expected ' + closer + ' after a quoted label');
    r.pos += closer.length;
    return decodeLabel(text);
  }
  const end = s.indexOf(closer, r.pos);
  if (end < 0) r.fail('Expected ' + closer);
  const text = s.slice(r.pos, end);
  r.pos = end + closer.length;
  return decodeLabel(text.trim());
}

interface NodeRef { id: string; label?: string; shape?: NodeShape; classes: string[] }

function readNode(r: Reader): NodeRef | undefined {
  const id = readId(r);
  if (id === undefined) return undefined;
  const ref: NodeRef = { id, classes: [] };
  for (const [open, close, shape] of SHAPES) {
    if (!r.s.startsWith(open, r.pos)) continue;
    // [/ … /] and [/ … \] share an opener: the closer decides
    const save = r.pos;
    r.pos += open.length;
    const end = findCloser(r.s, r.pos, close);
    if (end < 0) { r.pos = save; continue; }
    if (open === '[/' || open === '[\\') {
      const other = SHAPES.find(([o, c]) => o === open && c !== close)!;
      const otherEnd = findCloser(r.s, r.pos, other[1]);
      if (otherEnd >= 0 && otherEnd < end) { r.pos = save; continue; }
    }
    ref.label = readLabel(r, close);
    ref.shape = shape;
    break;
  }
  while (r.s.startsWith(':::', r.pos)) {
    r.pos += 3;
    const m = /^[\w-]+/.exec(r.rest);
    if (!m) r.fail('Expected a class name after :::');
    ref.classes.push(m[0]);
    r.pos += m[0].length;
  }
  return ref;
}

/** Where `close` first comes at or after `from` outside a quoted label */
function findCloser(s: string, from: number, close: string): number {
  let i = from;
  while (i < s.length) {
    if (s[i] === '"') {
      const q = s.indexOf('"', i + 1);
      if (q < 0) return -1;
      i = q + 1;
      continue;
    }
    if (s.startsWith(close, i)) return i;
    i++;
  }
  return -1;
}

interface Arrow { stroke: EdgeStroke; head: EdgeEnd; tail: EdgeEnd; length: number; label: string }

const END: Record<string, EdgeEnd> = { '>': 'arrow', x: 'cross', o: 'circle', '<': 'arrow' };

/** An arrow, at the reader after a node and spaces */
function readArrow(r: Reader): Arrow | undefined {
  const rest = r.rest;
  // A whole arrow: optional start head, a stroke, optional end head. An x
  // or o head counts at the end only where a space, | or the next node's
  // start doesn't make it an id's first letter (A --oB is A --o B).
  const whole = /^([<xo]?)(-{2,}|={2,}|-\.+-|~{3,})([>xo]?)/.exec(rest);
  // A label's opening stroke: -- text -->, == text ==>, -. text .->, with
  // or without spaces around the text (A--text-->B), unless what follows
  // the stroke is the whole arrow's head (A --x B)
  const open = /^([<xo]?)(--|==|-\.)(?=[^-=.>])/.exec(rest);
  const wholeHead = whole?.[3] && !((whole[3] === 'x' || whole[3] === 'o') && ID_CHAR.test(rest[whole[0].length] ?? ''));
  if (open && !(whole && whole[0].length > open[0].length && wholeHead)) {
    const kind = open[2];
    const closer = kind === '--' ? /\s*(-{2,})([>xo]?)/ : kind === '==' ? /\s*(={2,})([>xo]?)/ : /\s*(\.+-)([>xo]?)/;
    const after = rest.slice(open[0].length);
    const m = closer.exec(after);
    if (m && after.slice(0, m.index).trim() !== '') {
      const label = decodeLabel(stripQuotes(after.slice(0, m.index).trim()));
      r.pos += open[0].length + m.index + m[0].length;
      const stroke: EdgeStroke = kind === '--' ? 'solid' : kind === '==' ? 'thick' : 'dotted';
      // -- text --> and -- text --- span one rank; each - (or . or =) more, one more
      const length = stroke === 'dotted' ? m[1].length - 1 : m[2] ? m[1].length - 1 : m[1].length - 2;
      return { stroke, head: END[m[2]] ?? 'none', tail: open[1] ? END[open[1]] : 'none', length: Math.max(1, length), label };
    }
  }
  if (!whole) return undefined;
  const [, startHead, body] = whole;
  let [text, , , endHead] = whole;
  // `---x`-like endings are a cross head only where no id follows straight on
  if ((endHead === 'x' || endHead === 'o') && ID_CHAR.test(rest[text.length] ?? '')) { text = text.slice(0, -1); endHead = ''; }
  if ((startHead === 'x' || startHead === 'o') && r.pos > 0 && !/\s/.test(r.s[r.pos - 1])) return undefined;
  r.pos += text.length;
  let stroke: EdgeStroke, length: number;
  if (body[0] === '~') { stroke = 'invisible'; length = body.length - 2; }
  else if (body[0] === '=') { stroke = 'thick'; length = endHead ? body.length - 1 : body.length - 2; }
  else if (body.includes('.')) { stroke = 'dotted'; length = body.length - 2; }
  else { stroke = 'solid'; length = endHead ? body.length - 1 : body.length - 2; }
  const arrow: Arrow = { stroke, head: END[endHead] ?? 'none', tail: startHead ? END[startHead] : 'none', length: Math.max(1, length), label: '' };
  r.skipSpace();
  if (r.s[r.pos] === '|') {
    const end = r.s.indexOf('|', r.pos + 1);
    if (end < 0) r.fail('Unclosed | in an edge label');
    arrow.label = decodeLabel(stripQuotes(r.s.slice(r.pos + 1, end).trim()));
    r.pos = end + 1;
  }
  return arrow;
}

function stripQuotes(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

/** Nodes joined by & */
function readGroup(r: Reader): NodeRef[] | undefined {
  const out: NodeRef[] = [];
  for (;;) {
    r.skipSpace();
    const n = readNode(r);
    if (!n) return out.length ? r.fail('Expected a node after &') : undefined;
    out.push(n);
    r.skipSpace();
    if (r.s[r.pos] !== '&') return out;
    r.pos++;
  }
}

/** The flowchart in `source`, whose first statement is its header */
export function parseFlowchart(source: string, firstLine = 1): Flowchart {
  const lines = source.split('\n');
  const stmts = statements(lines, firstLine);
  const header = stmts.shift();
  const hm = header && /^(graph|flowchart(?:-elk)?)\b\s*(\w+)?\s*$/i.exec(header.text);
  if (!header || !hm) throw new MermaidError('Expected graph or flowchart', header?.line ?? firstLine);
  const direction = hm[2] ? DIRECTIONS[hm[2].toUpperCase()] : 'TB';
  if (!direction) throw new MermaidError('Unknown direction ' + hm[2], header.line);

  const chart: Flowchart = { direction, nodes: new Map(), edges: [], subgraphs: new Map(), rootSubgraphs: [], classDefs: new Map() };
  const stack: FlowSubgraph[] = [];
  const nodeOwner = new Map<string, FlowSubgraph>();
  const pendingClasses: Array<{ ids: string[]; cls: string }> = [];
  const pendingStyles: Array<{ id: string; style: StyleProps; line: number }> = [];
  const linkStyles: Array<{ which: number[] | 'default'; style: StyleProps }> = [];
  let subgraphCount = 0;

  const touch = (ref: NodeRef): void => {
    let node = chart.nodes.get(ref.id);
    if (!node) {
      node = { id: ref.id, label: ref.id, shape: 'rect', classes: [], style: {} };
      chart.nodes.set(ref.id, node);
    }
    if (ref.label !== undefined) node.label = ref.label;
    if (ref.shape) node.shape = ref.shape;
    for (const c of ref.classes) if (!node.classes.includes(c)) node.classes.push(c);
    // A node is in the innermost subgraph it is first named in
    const top = stack[stack.length - 1];
    if (top && !nodeOwner.has(ref.id) && !chart.subgraphs.has(ref.id)) nodeOwner.set(ref.id, top);
  };

  for (const st of stmts) {
    const t = st.text;
    let m: RegExpExecArray | null;
    if (/^end$/i.test(t)) {
      if (!stack.length) throw new MermaidError('end without a subgraph', st.line);
      stack.pop();
      continue;
    }
    if ((m = /^subgraph(?:\s+(.*))?$/i.exec(t))) {
      const spec = (m[1] ?? '').trim();
      let id: string, title: string;
      const sm = /^([^\s[\]"]+)\s*\[(.*)\]$/.exec(spec);
      if (sm) { id = sm[1]; title = decodeLabel(stripQuotes(sm[2].trim())); }
      else if (/^"[^"]*"$/.test(spec)) { title = decodeLabel(spec.slice(1, -1)); id = 'subgraph' + (++subgraphCount); }
      else if (spec === '') { id = 'subgraph' + (++subgraphCount); title = ''; }
      else { id = /\s/.test(spec) ? 'subgraph' + (++subgraphCount) : spec; title = decodeLabel(spec); }
      if (chart.subgraphs.has(id)) throw new MermaidError('Subgraph ' + id + ' is defined twice', st.line);
      const parent = stack[stack.length - 1];
      const sg: FlowSubgraph = { id, title, nodes: [], children: [], parent: parent?.id, classes: [], style: {} };
      chart.subgraphs.set(id, sg);
      if (parent) parent.children.push(id); else chart.rootSubgraphs.push(id);
      stack.push(sg);
      continue;
    }
    if (/^direction\s+\w+$/i.test(t)) continue;   // a subgraph's own direction: not drawn
    if ((m = /^classDef\s+(\S+)\s+(.*)$/i.exec(t))) {
      const style = parseStyle(m[2]);
      for (const name of m[1].split(',')) chart.classDefs.set(name.trim(), style);
      continue;
    }
    if ((m = /^class\s+(\S+)\s+([\w-]+)$/i.exec(t))) {
      pendingClasses.push({ ids: m[1].split(',').map(s => s.trim()), cls: m[2] });
      continue;
    }
    if ((m = /^style\s+(\S+)\s+(.*)$/i.exec(t))) {
      pendingStyles.push({ id: m[1], style: parseStyle(m[2]), line: st.line });
      continue;
    }
    if ((m = /^linkStyle\s+(\S+)\s+(.*)$/i.exec(t))) {
      const which = m[1].toLowerCase() === 'default' ? 'default' as const : m[1].split(',').map(n => Number(n));
      if (which !== 'default' && which.some(n => !Number.isInteger(n) || n < 0)) throw new MermaidError('linkStyle takes edge numbers or default', st.line);
      linkStyles.push({ which, style: parseStyle(m[2]) });
      continue;
    }
    if (/^(click|callback|href|accTitle|accDescr)\b/i.test(t)) continue;

    // A chain: group (arrow group)*
    const r: Reader = new Reader(t, st.line);
    let left = readGroup(r);
    if (!left) r.fail('Expected a node');
    left.forEach(touch);
    for (;;) {
      r.skipSpace();
      if (r.done) break;
      const arrow = readArrow(r);
      if (!arrow) r.fail('Expected an arrow or the end of the line, at "' + r.rest.slice(0, 20) + '"');
      const right = readGroup(r);
      if (!right) r.fail('Expected a node after the arrow');
      right.forEach(touch);
      for (const a of left) for (const b of right) {
        chart.edges.push({ from: a.id, to: b.id, label: arrow.label, stroke: arrow.stroke, head: arrow.head, tail: arrow.tail, length: arrow.length, style: {} });
      }
      left = right;
    }
  }
  if (stack.length) throw new MermaidError('subgraph ' + stack[stack.length - 1].id + ' has no end', firstLine + lines.length - 1);

  // An edge may name a subgraph, and a node named only by a subgraph's id is
  // the subgraph, not a node
  for (const id of chart.subgraphs.keys()) chart.nodes.delete(id);
  for (const [id, sg] of nodeOwner) if (chart.nodes.has(id)) sg.nodes.push(id);

  for (const { ids, cls } of pendingClasses) for (const id of ids) {
    const target = chart.nodes.get(id) ?? chart.subgraphs.get(id);
    if (target && !target.classes.includes(cls)) target.classes.push(cls);
  }
  for (const { id, style, line } of pendingStyles) {
    const target = chart.nodes.get(id) ?? chart.subgraphs.get(id);
    if (!target) throw new MermaidError('style names no node: ' + id, line);
    Object.assign(target.style, style);
  }
  for (const { which, style } of linkStyles) {
    const edges = which === 'default' ? chart.edges : which.map(n => chart.edges[n]).filter(Boolean);
    for (const e of edges) Object.assign(e.style, style);
  }
  return chart;
}
