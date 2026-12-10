// Mermaid flowchart source (`graph` / `flowchart`) read into nodes, edges
// and subgraphs. What Mermaid's flowchart grammar has that a manuscript's
// diagram uses: the header and its direction; statements split by newlines
// and semicolons; nodes with an id, a shape and a label; edges of every
// stroke, head and length, with labels, chained (A --> B --> C) and fanned
// (A & B --> C); subgraphs, nested, with titles; classDef, class, :::,
// style and linkStyle; a node's metadata (A@{ shape: doc, label: "…" },
// read by flowchart-metadata.ts) and an edge's id (A e1@--> B) with its own
// metadata (e1@{ curve: linear }). click/callback lines and accessibility
// lines are read and dropped. Anything else is an error, with its line.

import { MAX_EDGES, MermaidError, parseStyle, type StyleProps } from './common';
import { readLayout, type FlowLayout } from './flowchart-layout';
import { readMetadata, shapeDataEnd, shapeNamed, type Metadata, type MetaShape } from './flowchart-metadata';
import { decodeStyledLabel, type LabelSpan, type StyledLabel } from './styled-label';

export type Direction = 'TB' | 'BT' | 'LR' | 'RL';

export type NodeShape =
  | 'rect' | 'rounded' | 'stadium' | 'subroutine' | 'cylinder' | 'circle' | 'doublecircle'
  | 'diamond' | 'hexagon' | 'flag' | 'lean-right' | 'lean-left' | 'trapezoid' | 'trapezoid-alt'
  | MetaShape;

/** What an icon or image node (@{ icon: … } / @{ img: … }) holds: the
 *  box drawn in its place, as neither an icon pack nor a fetched image is
 *  at hand, its size and where its label goes */
export interface FlowAsset {
  kind: 'icon' | 'image';
  /** An icon's background: square, circle or rounded; none where absent */
  form?: string;
  /** The label above the box (t) or below it (b) */
  pos: 't' | 'b';
  width?: number;
  height?: number;
}

export interface FlowNode {
  id: string;
  label: string;
  /** Its label's styled pieces, where some of it is (see styled-label.ts) */
  spans?: LabelSpan[];
  shape: NodeShape;
  classes: string[];
  style: StyleProps;
  asset?: FlowAsset;
}

export type EdgeStroke = 'solid' | 'dotted' | 'thick' | 'invisible';
export type EdgeEnd = 'none' | 'arrow' | 'cross' | 'circle';

export interface FlowEdge {
  from: string;
  to: string;
  label: string;
  labelSpans?: LabelSpan[];
  stroke: EdgeStroke;
  head: EdgeEnd;   // at `to`
  tail: EdgeEnd;   // at `from`
  /** Ranks the edge spans at least: 1, more for a longer arrow (--->) */
  length: number;
  style: StyleProps;
  /** Its id, where the source gives one (A e1@--> B) */
  id?: string;
  /** The curve its metadata names (e1@{ curve: linear }) */
  curve?: string;
}

export interface FlowSubgraph {
  id: string;
  title: string;
  titleSpans?: LabelSpan[];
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
  /** Where its author placed its nodes and edges, where its %% layout
   *  block does (see flowchart-layout.ts) */
  layout?: FlowLayout;
  /** What its layout block couldn't use, each with its line */
  layoutWarnings?: string[];
}

/** The dashes of an animated edge (Mermaid's stroke-dasharray: 9,5) */
const ANIMATED_DASH = [9, 5];
/** The largest an icon's or image's box may be, so a hostile w or h can't
 *  make a picture too big to draw */
const MAX_ASSET_SIZE = 600;
/** Subgraphs nested deepest, as composite states are (see state-parse.ts):
 *  layout walks each subgraph's ancestors for each pair, so a deeper
 *  nesting took time as a power of its depth */
export const MAX_SUBGRAPH_DEPTH = 20;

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
    while (((raw.split('"').length - 1) % 2 === 1 || openMetadata(raw)) && i + 1 < lines.length) raw += '\n' + lines[++i];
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

/** Statements whose text isn't read as nodes and edges: a keyword and a
 *  space (class-doc is a node's id), or accTitle: / accDescr { */
const UNREAD = /^\s*(?:(?:click|callback|href|classDef|class|style|linkStyle|subgraph)(?=\s|$)|acc(?:Title|Descr)\s*[:{])/i;

/** Whether `raw` ends inside a node's @{ … }: one outside quotes, a
 *  node's labels (in its brackets, a flag's >…]), an edge's label (|…|,
 *  -- … -->, == … ==>, -. … .->) and statements whose text isn't read
 *  (click, classDef and the like), each statement after a ; on its own */
function openMetadata(raw: string): boolean {
  let quote = false, inside = false, pipe = false, depth = 0, unread = UNREAD.test(raw);
  /** The closer of the edge label being read, if one is */
  let closer = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') quote = !quote;
    else if (quote) continue;
    else if (inside) inside = c !== '}';
    // A statement ends where statements() splits the line
    else if (c === ';' && !depth && !pipe) { closer = ''; unread = UNREAD.test(raw.slice(i + 1)); }
    else if (c === '|') pipe = !pipe;
    else if (pipe) continue;
    else if ('[({'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    else if (depth || unread) continue;
    else if (closer) { if (raw.startsWith(closer, i)) { closer = ''; i += 1; } }
    // A flag's label opens at a > straight after its id, and closes at ]
    else if (c === '>' && i > 0 && ID_CHAR.test(raw[i - 1])) depth++;
    else if (c === '@' && raw[i + 1] === '{') { inside = true; i++; }
    else if (raw[i - 1] !== c && raw[i - 1] !== '-') {
      // An edge label's opening stroke, as readArrow reads one
      const open = /^(?:(--|==)(?=[^-=.>xo])|-\.(?=[^-=.>]))/.exec(raw.slice(i));
      if (open) { closer = open[1] ?? '.-'; i += open[0].length - 1; }
    }
  }
  return inside;
}

/** A node's label and its styled pieces, set together */
function setLabel(node: FlowNode, label: StyledLabel): void {
  node.label = label.text;
  if (label.spans) node.spans = label.spans; else delete node.spans;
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
function readLabel(r: Reader, closer: string): StyledLabel {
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
    return decodeStyledLabel(text);
  }
  const end = s.indexOf(closer, r.pos);
  if (end < 0) r.fail('Expected ' + closer);
  const text = s.slice(r.pos, end);
  r.pos = end + closer.length;
  return decodeStyledLabel(text.trim());
}

interface NodeRef { id: string; label?: StyledLabel; shape?: NodeShape; classes: string[]; meta?: Metadata }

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
  // Its metadata, after spaces or tabs: A@{ shape: doc }, A[Text] @{ … }
  const meta = /^[ \t]*@\{/.exec(r.rest);
  if (meta) {
    const from = r.pos + meta[0].length;
    const end = shapeDataEnd(r.s, from);
    if (end < 0) r.fail('Expected } to close @{');
    ref.meta = readMetadata(r.s.slice(from, end), r.line);
    r.pos = end + 1;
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

interface Arrow { stroke: EdgeStroke; head: EdgeEnd; tail: EdgeEnd; length: number; label: StyledLabel }

const END: Record<string, EdgeEnd> = { '>': 'arrow', x: 'cross', o: 'circle', '<': 'arrow' };

/** An arrow, at the reader after a node and spaces, or straight after an
 *  edge's id (`afterId`), which ends a word as a space does */
function readArrow(r: Reader, afterId = false): Arrow | undefined {
  const rest = r.rest;
  // A whole arrow: optional start head, a stroke, optional end head, which
  // an x or o is even with the next node's id straight after (A---oB is
  // A ---o B, as Mermaid reads it)
  const whole = /^([<xo]?)(-{2,}|={2,}|-\.+-|~{3,})([>xo]?)/.exec(rest);
  // A label's opening stroke: -- text -->, == text ==>, -. text .->, with
  // or without spaces around the text (A--text-->B). An x or o right after
  // the stroke is the arrow's head, as Mermaid's lexer takes the longest
  // arrow: A--oB is A --o B, and A--option-->B is A --o ption --> B.
  // (A dotted stroke takes a head only after its closing -, so -.o starts
  // a label: A-.option.->B.)
  const open = /^([<xo]?)(?:(--|==)(?=[^-=.>xo])|(-\.)(?=[^-=.>]))/.exec(rest);
  if (open) {
    const kind = open[2] ?? open[3];
    const closer = kind === '--' ? /\s*(-{2,})([>xo]?)/ : kind === '==' ? /\s*(={2,})([>xo]?)/ : /\s*(\.+-)([>xo]?)/;
    const after = rest.slice(open[0].length);
    const m = closer.exec(after);
    if (m && after.slice(0, m.index).trim() !== '') {
      const label = decodeStyledLabel(stripQuotes(after.slice(0, m.index).trim()));
      r.pos += open[0].length + m.index + m[0].length;
      const stroke: EdgeStroke = kind === '--' ? 'solid' : kind === '==' ? 'thick' : 'dotted';
      // -- text --> and -- text --- span one rank; each - (or . or =) more, one more
      const length = stroke === 'dotted' ? m[1].length - 1 : m[2] ? m[1].length - 1 : m[1].length - 2;
      return { stroke, head: END[m[2]] ?? 'none', tail: open[1] ? END[open[1]] : 'none', length: Math.max(1, length), label };
    }
  }
  if (!whole) return undefined;
  const [text, startHead, body, endHead] = whole;
  if ((startHead === 'x' || startHead === 'o') && !afterId && r.pos > 0 && !/\s/.test(r.s[r.pos - 1])) return undefined;
  r.pos += text.length;
  let stroke: EdgeStroke, length: number;
  if (body[0] === '~') { stroke = 'invisible'; length = body.length - 2; }
  else if (body[0] === '=') { stroke = 'thick'; length = endHead ? body.length - 1 : body.length - 2; }
  else if (body.includes('.')) { stroke = 'dotted'; length = body.length - 2; }
  else { stroke = 'solid'; length = endHead ? body.length - 1 : body.length - 2; }
  const arrow: Arrow = { stroke, head: END[endHead] ?? 'none', tail: startHead ? END[startHead] : 'none', length: Math.max(1, length), label: { text: '' } };
  r.skipSpace();
  if (r.s[r.pos] === '|') {
    const end = r.s.indexOf('|', r.pos + 1);
    if (end < 0) r.fail('Unclosed | in an edge label');
    arrow.label = decodeStyledLabel(stripQuotes(r.s.slice(r.pos + 1, end).trim()));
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
  /** Edges by the ids the source gives them, and the metadata of each node
   *  and edge, merged over its statements as Mermaid merges it */
  const edgeIds = new Map<string, FlowEdge>();
  const nodeMeta = new Map<string, Metadata>();
  const edgeMeta = new Map<FlowEdge, Metadata>();
  const edgeClasses = new Map<FlowEdge, string[]>();
  const merge = <K>(into: Map<K, Metadata>, key: K, meta: Metadata) => into.set(key, new Map([...(into.get(key) ?? []), ...meta]));

  const touch = (ref: NodeRef, line: number): void => {
    // Metadata on a subgraph's id is the subgraph's, not a node's
    if (ref.meta && chart.subgraphs.has(ref.id)) {
      if (ref.meta.get('view') === 'collapsed') throw new MermaidError('A collapsed subgraph (view: collapsed) isn\'t drawn yet', line);
      return;
    }
    let node = chart.nodes.get(ref.id);
    if (!node) {
      node = { id: ref.id, label: ref.id, shape: 'rect', classes: [], style: {} };
      chart.nodes.set(ref.id, node);
    }
    if (ref.label !== undefined) setLabel(node, ref.label);
    if (ref.shape) node.shape = ref.shape;
    for (const c of ref.classes) if (!node.classes.includes(c)) node.classes.push(c);
    if (ref.meta) applyNodeMeta(node, ref.meta, line);
    // A node is in the innermost subgraph it is first named in
    const top = stack[stack.length - 1];
    if (top && !nodeOwner.has(ref.id) && !chart.subgraphs.has(ref.id)) nodeOwner.set(ref.id, top);
  };

  // What Mermaid's flowDb.addVertex takes from a node's metadata: its
  // shape, its label (where not empty), and an icon's or image's settings.
  // Other keys (w and h but for an icon or image, constraint, priority,
  // labelType, and row and column, which only a grid layout reads) don't
  // change what is drawn here.
  const applyNodeMeta = (node: FlowNode, meta: Metadata, line: number): void => {
    const shape = meta.get('shape');
    if (shape) node.shape = shapeNamed(String(shape), line);
    const label = meta.get('label');
    // A YAML block's final line break draws no empty line
    if (label) setLabel(node, decodeStyledLabel(String(label).replace(/\n+$/, '')));
    // An icon or image with no label of its own shows none, not its id
    if ((meta.get('icon') || meta.get('img')) && !String(label ?? '').trim() && node.label === node.id) setLabel(node, { text: '' });
    merge(nodeMeta, node.id, meta);
  };

  for (const st of stmts) {
    const t = st.text;
    let m: RegExpExecArray | null;
    if (/^end$/i.test(t)) {
      if (!stack.length) throw new MermaidError('end without a subgraph', st.line);
      stack.pop();
      continue;
    }
    // A title may run over lines, as a quoted or markdown string may
    if ((m = /^subgraph(?:\s+(.*))?$/is.exec(t))) {
      const spec = (m[1] ?? '').trim();
      let id: string;
      const sm = /^([^\s[\]"]+)\s*\[(.*)\]$/s.exec(spec);
      let styled: StyledLabel;
      if (sm) { id = sm[1]; styled = decodeStyledLabel(stripQuotes(sm[2].trim())); }
      else if (/^"[^"]*"$/.test(spec)) { styled = decodeStyledLabel(spec.slice(1, -1)); id = 'subgraph' + (++subgraphCount); }
      else if (spec === '') { id = 'subgraph' + (++subgraphCount); styled = { text: '' }; }
      else { id = /\s/.test(spec) ? 'subgraph' + (++subgraphCount) : spec; styled = decodeStyledLabel(spec); }
      const title = styled.text;
      if (chart.subgraphs.has(id)) throw new MermaidError('Subgraph ' + id + ' is defined twice', st.line);
      if (stack.length >= MAX_SUBGRAPH_DEPTH) throw new MermaidError('Subgraphs nested too deep to draw (at most ' + MAX_SUBGRAPH_DEPTH + ')', st.line);
      const parent = stack[stack.length - 1];
      const sg: FlowSubgraph = { id, title, ...(styled.spans ? { titleSpans: styled.spans } : {}), nodes: [], children: [], parent: parent?.id, classes: [], style: {} };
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
    r.skipSpace();
    // An edge's id alone, or with its metadata (e1@{ curve: linear }),
    // names the edge, not a node
    const edge = r.done && left.length === 1 && left[0].label === undefined && !left[0].shape && !left[0].classes.length ? edgeIds.get(left[0].id) : undefined;
    if (edge) {
      if (left[0].meta) merge(edgeMeta, edge, left[0].meta);
      continue;
    }
    left.forEach(ref => touch(ref, st.line));
    for (;;) {
      r.skipSpace();
      if (r.done) break;
      // An arrow, or an edge's id straight before its arrow: A e1@--> B.
      // An arrow is read first, so A --send@example.com--> B keeps its
      // label whole
      const save = r.pos;
      let arrow = readArrow(r);
      // The id ends at its own @: one later is in the arrow's label
      const idm = arrow ? null : /^([^\s"[\](){}|@]+)@(?=[^{"])/.exec(r.rest);
      if (idm) {
        r.pos += idm[0].length;
        r.skipSpace();
        arrow = readArrow(r, true);
      }
      if (!arrow) {
        r.pos = save;
        r.fail('Expected an arrow or the end of the line, at "' + r.rest.slice(0, 20) + '"');
      }
      const right = readGroup(r);
      if (!right) r.fail('Expected a node after the arrow');
      right.forEach(ref => touch(ref, st.line));
      if (chart.edges.length + left.length * right.length > MAX_EDGES) throw new MermaidError('Too many edges to draw (at most ' + MAX_EDGES + ')', st.line);
      for (const a of left) for (const b of right) {
        const e: FlowEdge = { from: a.id, to: b.id, label: arrow.label.text, ...(arrow.label.spans ? { labelSpans: arrow.label.spans } : {}), stroke: arrow.stroke, head: arrow.head, tail: arrow.tail, length: arrow.length, style: {} };
        // In A & B e1@--> C & D the id is B to C's, as Mermaid has it; an id
        // already taken names no other edge
        if (idm && a === left[left.length - 1] && b === right[0] && !edgeIds.has(idm[1])) {
          e.id = idm[1];
          edgeIds.set(e.id, e);
        }
        chart.edges.push(e);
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
    const edge = edgeIds.get(id);
    if (edge) edgeClasses.set(edge, [...(edgeClasses.get(edge) ?? []), cls]);
  }
  for (const [id, meta] of nodeMeta) {
    const node = chart.nodes.get(id);
    if (!node) continue;
    // An image's box before an icon's, as flowDb's getTypeFromVertex has it
    const kind = meta.get('img') ? 'image' : meta.get('icon') ? 'icon' : undefined;
    if (!kind) continue;
    const size = (key: string): number | undefined => {
      const n = Number(meta.get(key));
      return meta.get(key) && Number.isFinite(n) && n > 0 ? Math.min(n, MAX_ASSET_SIZE) : undefined;
    };
    const form = meta.get('form');
    node.shape = kind;
    node.asset = { kind, pos: meta.get('pos') === 't' ? 't' : 'b', width: size('w'), height: size('h'), ...(kind === 'icon' && form ? { form: String(form) } : {}) };
  }
  // An edge's classes' styles, under its linkStyle's (applied below)
  for (const [edge, classes] of edgeClasses) for (const c of classes) Object.assign(edge.style, chart.classDefs.get(c));
  for (const { id, style, line } of pendingStyles) {
    const target = chart.nodes.get(id) ?? chart.subgraphs.get(id);
    if (!target) throw new MermaidError('style names no node: ' + id, line);
    Object.assign(target.style, style);
  }
  for (const { which, style } of linkStyles) {
    const edges = which === 'default' ? chart.edges : which.map(n => chart.edges[n]).filter(Boolean);
    for (const e of edges) Object.assign(e.style, style);
  }
  for (const [edge, meta] of edgeMeta) {
    const curve = meta.get('curve');
    if (curve) edge.curve = String(curve);
    // An animated edge's dashes, which Mermaid's edge-animation-fast and
    // -slow classes give it over any style of its own (the dashes' motion
    // isn't drawn); another animation names no class Mermaid styles
    const animation = meta.get('animation') ? String(meta.get('animation')) : meta.get('animate') ? 'fast' : '';
    if (animation === 'fast' || animation === 'slow') edge.style.dash = [...ANIMATED_DASH];
  }
  const layoutWarnings: string[] = [];
  const layout = readLayout(lines, firstLine, chart, layoutWarnings);
  if (layout) chart.layout = layout;
  if (layoutWarnings.length) chart.layoutWarnings = layoutWarnings;
  return chart;
}
