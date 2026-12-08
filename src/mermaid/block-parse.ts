// A Mermaid block diagram read: its blocks, as a tree of composites each
// holding its cells in order, its edges, and its styles.
//
// Mermaid's grammar for it is token by token, not line by line: blocks may
// share a line or each have one, and only `style`, `class`, `classDef`
// and accessibility lines run to the line's end. Its tokens are read here
// as its lexer reads them, first rule first: a name runs to the first of
// ( [ ) { } < > : = - or whitespace; `block`, `end`, `space` and the other
// keywords are words of their own; a block's label is in quotes. A block is
// placed where it is first named, in a block or an edge; naming it again
// changes its shape and label, not its place. `x` and `o` before a link,
// which Mermaid's lexer reads as names, are names here too, but for the
// link after a label, where they mark its tail; a labeled link takes its
// ends from that link, as Mermaid's does.

import { pushAll } from '../arrays';
import { MAX_EDGES, MermaidError, decodeLabel, parseStyle, type StyleProps, withoutDirectives } from './common';
import { diagramConfig } from './diagram-config';
import type { NodeShape } from './flowchart-parse';
import type { EdgeEnd } from './graph-render';
import { THEME } from './theme';

/** The most cells a diagram may have (blocks' widths and spaces), and
 *  composites nested in each other: past these a diagram would freeze the
 *  preview or overflow the stack */
export const MAX_BLOCK_CELLS = 2000;
export const MAX_BLOCK_DEPTH = 40;

export type ArrowDirection = 'right' | 'left' | 'up' | 'down';

export interface Block {
  id: string;
  label: string;
  /** A shape a flowchart node has, a block arrow, or a composite of blocks */
  kind: 'shape' | 'arrow' | 'composite';
  shape: NodeShape;
  /** A block arrow's directions, in the order right, left, up, down */
  directions: ArrowDirection[];
  /** Columns it spans */
  span: number;
  classes: string[];
  style: StyleProps;
  /** A composite's columns (none: all in one row) and its cells in order,
   *  each a block's id or null for an empty one (space) */
  columns?: number;
  children: Array<string | null>;
}

export interface BlockEdge {
  from: string;
  to: string;
  label: string;
  head: EdgeEnd;
  tail: EdgeEnd;
  stroke: 'solid' | 'dotted' | 'thick';
}

export interface BlockDiagram {
  /** The diagram's own composite, not drawn */
  root: Block;
  blocks: Map<string, Block>;
  edges: BlockEdge[];
  classDefs: Map<string, StyleProps>;
  /** The gap between blocks and around a composite's */
  padding: number;
}

/** Mermaid's shapes by their opening and closing marks */
const SHAPES: Record<string, NodeShape> = {
  '[]': 'rect', '()': 'rounded', '(())': 'circle', '>]': 'flag', '{}': 'diamond', '{{}}': 'hexagon', '([])': 'stadium',
  '[[]]': 'subroutine', '[()]': 'cylinder', '((()))': 'doublecircle', '[//]': 'lean-right', '[\\\\]': 'lean-left',
  '[/\\]': 'trapezoid', '[\\/]': 'trapezoid-alt',
};
// Marks in the order Mermaid's lexer tries them
const OPENERS = ['-)', '(-', '))', ')', '(((', '((', '{{', '{', '>', '([', '(', '[[', '[|', '[(', '[\\', '[/', '['];
const CLOSERS = ['(((', ')))', '))', '}}', '}', '(-', '-)', '((', ']]', '(', '])', '\\]', '/]', ')]', ')', ']>', ']'];
const NAME = /(?!")[^()[\n\-){}\s<>:=]+/y;
const LINK = /<?(?:--+[-xo>]|==+[=xo>]|-?\.+-[xo>]?)|~~~+/y;
const START_LINK = /<?(?:--|==|-\.)\s*/y;
// After a label, where no name can start, x and o mark the tail
const LABEL_END = /\s*[xo<]?(?:--+[-xo>]|==+[=xo>]|-?\.+-[xo>]?)/y;

/** The padding under `config:` → `block:` in the front matter's YAML, or
 *  `block` in the init directives in `whole` (see diagram-config.ts), if
 *  any */
function configPadding(frontMatter: string | undefined, whole: string): number | undefined {
  const value = diagramConfig('block', frontMatter, whole).settings.get('padding')?.trim();
  return value !== undefined && /^\d+(\.\d+)?$/.test(value) ? Math.min(Number(value), 100) : undefined;
}

function edgeEnds(link: string): { head: EdgeEnd; tail: EdgeEnd; stroke: BlockEdge['stroke'] } {
  const t = link.trim();
  const end = (c: string, arrow: string): EdgeEnd => c === 'x' ? 'cross' : c === 'o' ? 'circle' : c === arrow ? 'arrow' : 'none';
  return {
    head: end(t[t.length - 1], '>'), tail: end(t[0], '<'),
    stroke: t.includes('==') ? 'thick' : t.includes('.-') ? 'dotted' : 'solid',
  };
}

/** The block diagram `source` holds, its header on line `firstLine`, with
 *  the front matter's YAML where it has one, and the config of the init
 *  directives in `whole` (the diagram's source, directives before its
 *  header too) */
export function parseBlockDiagram(source: string, firstLine = 1, frontMatter?: string, whole = source): BlockDiagram {
  // Directives, then comment lines, as Mermaid drops them before reading,
  // each line numbered from where it starts in the source
  const { lines, starts } = withoutDirectives(source.replace(/\r\n?/g, '\n'));
  const text = lines.join('\n').replace(/^[ \t]*%%(?!\{).*$/gm, '');
  const root: Block = { id: '', label: '', kind: 'composite', shape: 'rect', directions: [], span: 1, classes: [], style: {}, children: [] };
  const blocks = new Map<string, Block>();
  const edges: BlockEdge[] = [];
  const classDefs = new Map<string, StyleProps>();
  const styles: Array<{ ids: string[]; spec: string; line: number }> = [];
  const classes: Array<{ ids: string[]; names: string[] }> = [];
  let pos = 0, anon = 0, cells = 0;

  // The line of a position, counted on from the last one asked for, as
  // they're asked for in order (from the start again for an earlier one)
  let counted = 0, breaks = 0;
  const lineAt = (at: number) => {
    if (at < counted) { counted = 0; breaks = 0; }
    for (let i = text.indexOf('\n', counted); i >= 0 && i < at; i = text.indexOf('\n', counted)) { breaks++; counted = i + 1; }
    return firstLine + starts[breaks];
  };
  const fail = (message: string, at = pos): never => { throw new MermaidError(message, lineAt(at)); };
  const eat = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = pos;
    const m = re.exec(text);
    if (m) pos += m[0].length;
    return m;
  };
  const skipSpace = () => { eat(/\s+/y); };
  const count = (n: number, at: number) => {
    cells += n;
    if (cells > MAX_BLOCK_CELLS) fail('Too many cells to draw (at most ' + MAX_BLOCK_CELLS + ')', at);
  };

  // The header word
  eat(/\s*block(-beta)?\b/y);

  /** A quoted string's text, at pos: "…" or "`…`" (markdown) */
  function quoted(): string | undefined {
    const md = eat(/"`([^`"]+)`"/y);
    if (md) return decodeLabel('`' + md[1] + '`');
    const m = eat(/"([^"]+)"/y);
    return m ? decodeLabel(m[1]) : undefined;
  }

  /** A block named at pos, with its shape and label where given */
  interface Named { id: string; label?: string; kind: Block['kind']; shape?: NodeShape; directions?: ArrowDirection[]; span?: number; at: number }
  function node(): Named | undefined {
    const at = pos;
    const name = eat(NAME);
    if (!name) return undefined;
    const id = name[0];
    const save = pos;
    skipSpace();
    if (eat(/<\[/y)) {
      const label = quoted();
      if (label === undefined) fail('A block arrow\'s label is written in quotes, as a<["label"]>(right)');
      if (!eat(/\]>\s*\(/y)) fail('Expected ]>( after ' + id + '\'s label');
      const dirs = new Set<ArrowDirection>();
      for (;;) {
        const d = eat(/,?\s*(right|left|up|down|x|y)\s*/y);
        if (!d) break;
        const w = d[1];
        if (w === 'x') { dirs.add('right'); dirs.add('left'); } else if (w === 'y') { dirs.add('up'); dirs.add('down'); } else dirs.add(w as ArrowDirection);
      }
      if (!dirs.size || !eat(/\)/y)) fail('Expected right, left, up, down, x or y');
      const order: ArrowDirection[] = ['right', 'left', 'up', 'down'];
      return { id, label: label!, kind: 'arrow', directions: order.filter(d => dirs.has(d)), at };
    }
    const open = OPENERS.find(o => text.startsWith(o, pos));
    if (!open) { pos = save; return { id, kind: 'shape', at }; }
    pos += open.length;
    const label = quoted();
    if (label === undefined) fail('A block\'s label is written in quotes, as ' + id + '["label"]');
    const close = CLOSERS.find(c => text.startsWith(c, pos));
    if (!close) fail('Expected the end of ' + id + '\'s shape');
    pos += close!.length;
    return { id, label, kind: 'shape', shape: SHAPES[open + close] ?? 'rect', at };
  }

  /** The block `n` names: a new one placed in `into`, or one named before
   *  with the shape and label given here */
  function declare(n: Named, into: Block): Block {
    const old = blocks.get(n.id);
    if (old) {
      if (n.kind === 'composite') fail('Block ' + n.id + ' is already defined', n.at);
      if (n.kind === 'arrow') { old.kind = 'arrow'; old.directions = n.directions!; }
      else if (n.shape) { old.kind = 'shape'; old.shape = n.shape; }
      if (n.label !== undefined) old.label = n.label;
      return old;
    }
    const span = n.span ?? 1;
    count(span, n.at);
    const b: Block = {
      id: n.id, label: n.label ?? (n.kind === 'composite' ? '' : n.id), kind: n.kind, shape: n.shape ?? 'rect',
      directions: n.directions ?? [], span, classes: [], style: {}, children: [],
    };
    blocks.set(n.id, b);
    into.children.push(n.id);
    return b;
  }

  /** A node with its width, at pos */
  function sized(): Named | undefined {
    const n = node();
    if (!n) return undefined;
    const save = pos;
    skipSpace();
    const size = eat(/:(\d+)/y);
    if (size) {
      const span = Number(size[1]);
      if (span > MAX_BLOCK_CELLS) fail('Too many cells to draw (at most ' + MAX_BLOCK_CELLS + ')', n.at);
      n.span = Math.max(1, span);
    } else pos = save;
    return n;
  }

  /** The statements of `into` up to its end, or the diagram's end at depth 0 */
  function document(into: Block, depth: number, openedAt: number): void {
    for (;;) {
      skipSpace();
      if (pos >= text.length) {
        if (depth) fail('Block ' + (into.id.startsWith(':') ? '' : into.id + ' ') + 'is not closed with end', openedAt);
        return;
      }
      const at = pos;
      let m: RegExpExecArray | null;
      if (eat(/end\b\s*/y)) {
        if (!depth) fail('end with no block to close', at);
        return;
      }
      if (eat(/block:/y) || eat(/block(-beta)?\b/y)) {
        if (depth + 1 > MAX_BLOCK_DEPTH) fail('Composites nested too deep (at most ' + MAX_BLOCK_DEPTH + ')', at);
        const named = text[pos - 1] === ':';
        let n: Named;
        if (named) {
          const s = sized();
          if (!s || s.kind === 'arrow') fail('Expected a composite block\'s name after block:', at);
          n = { ...s!, kind: 'composite', shape: undefined };
        } else n = { id: ':' + ++anon, kind: 'composite', at };
        const b = declare(n, into);
        document(b, depth + 1, at);
        continue;
      }
      if ((m = eat(/columns\s+(auto\b|\d+)/y))) {
        if (m[1] === 'auto') into.columns = undefined;
        else {
          const c = Number(m[1]);
          if (c > MAX_BLOCK_CELLS) fail('Too many columns (at most ' + MAX_BLOCK_CELLS + ')', at);
          into.columns = c > 0 ? c : undefined;
        }
        continue;
      }
      if ((m = eat(/space(?::(\d+))?\b/y))) {
        const n = m[1] === undefined ? 1 : Number(m[1]);
        if (n > MAX_BLOCK_CELLS) fail('Too many cells to draw (at most ' + MAX_BLOCK_CELLS + ')', at);
        count(n, at);
        for (let i = 0; i < n; i++) into.children.push(null);
        continue;
      }
      if (eat(/classDef\s+/y)) {
        const id = eat(/(\w+)\s+/y);
        if (!id) fail('Expected a class name and its style after classDef');
        const spec = eat(/[^\n]*/y)![0].trim();
        classDefs.set(id![1], { ...classDefs.get(id![1]), ...parseStyle(spec) });
        continue;
      }
      if ((m = eat(/(class|style)\s+/y))) {
        const ids = eat(/\w+(?:,\s*\w+)*/y);
        if (!ids) fail('Expected a block\'s name after ' + m[1]);
        const rest = eat(/[^\n]*/y)![0].trim();
        const list = ids![0].split(/,\s*/);
        if (m[1] === 'class') classes.push({ ids: list, names: rest.split(/\s+/).filter(Boolean) });
        else styles.push({ ids: list, spec: rest, line: lineAt(at) });
        continue;
      }
      if (eat(/acc(Title|Descr)\s*:[^\n]*/y)) continue;
      if (eat(/accDescr\s*\{[^}]*\}?/y)) continue;
      statement(into, at);
    }
  }

  /** Blocks, joined by edges where there are links between them */
  function statement(into: Block, at: number): void {
    const first = sized();
    if (!first) fail('Unexpected "' + text.slice(pos).split(/\s/)[0] + '"', at);
    let from = declare(first!, into);
    for (;;) {
      const save = pos;
      skipSpace();
      const linkAt = pos;
      let link = eat(LINK)?.[0], label = '';
      if (!link) {
        const start = eat(START_LINK);
        if (start) {
          const l = quoted();
          if (l === undefined) fail('An edge\'s label is written in quotes, as -- "label" -->', linkAt);
          label = l!;
          link = eat(LABEL_END)?.[0];
          if (!link) fail('Expected an edge after its label', linkAt);
        }
      }
      if (!link) { pos = save; return; }
      skipSpace();
      // A keyword is a token of its own in Mermaid's lexer, not a name
      const keyword = /(end|space|block)\b/y;
      keyword.lastIndex = pos;
      const word = keyword.exec(text);
      if (word) fail('Expected a block after the edge, not ' + word[1]);
      const next = sized();
      if (!next) fail('Expected a block after the edge', linkAt);
      const to = declare(next!, into);
      if (edges.length >= MAX_EDGES) fail('Too many edges to draw (at most ' + MAX_EDGES + ')', linkAt);
      edges.push({ from: from.id, to: to.id, label, ...edgeEnds(link!) });
      from = to;
    }
  }

  document(root, 0, 0);

  for (const { ids, names } of classes) {
    for (const id of ids) {
      const b = blocks.get(id);
      if (b) pushAll(b.classes, names);
    }
  }
  for (const { ids, spec, line } of styles) {
    for (const id of ids) {
      const b = blocks.get(id);
      if (!b) throw new MermaidError('No block ' + id + ' to style', line);
      b.style = parseStyle(spec);
    }
  }
  return { root, blocks, edges, classDefs, padding: configPadding(frontMatter, whole) ?? THEME.block.padding };
}
