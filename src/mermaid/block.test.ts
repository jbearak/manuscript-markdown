import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { maxOf } from '../arrays';
import { MAX_BLOCK_CELLS, MAX_BLOCK_DEPTH, parseBlockDiagram, type BlockDiagram } from './block-parse';
import { renderBlockDiagram } from './block-render';
import { MAX_EDGES } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { linesWidth } from './text-metrics';
import { THEME } from './theme';

const P = THEME.block.padding;
const F = THEME.flowchart;
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
const parse = (source: string): BlockDiagram => parseBlockDiagram(source);
const scene = (source: string) => renderBlockDiagram(parse(source));
type Text = Extract<Shape, { kind: 'text' }>;
type Box = { x0: number; y0: number; x1: number; y1: number };
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const textOf = (s: Scene, label: string) => {
  const t = texts(s).find(x => x.lines.join(' ') === label);
  if (!t) throw new Error('no text ' + label + ' in ' + texts(s).map(x => x.lines.join(' ')).join(' | '));
  return t;
};
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
function boxOfShape(x: Shape): Box | undefined {
  switch (x.kind) {
    case 'rect': return { x0: x.x, y0: x.y, x1: x.x + x.w, y1: x.y + x.h };
    case 'ellipse': return { x0: x.cx - x.rx, y0: x.cy - x.ry, x1: x.cx + x.rx, y1: x.cy + x.ry };
    case 'polygon': {
      const xs = x.points.map(p => p[0]), ys = x.points.map(p => p[1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    case 'path': {
      if (x.paint.fill === 'none') return undefined;
      const n = numbers(x.d), xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    default: return undefined;
  }
}
/** The filled shape a block's label is written in: the smallest around it */
const boxOf = (s: Scene, label: string): Box => {
  const t = textOf(s, label);
  const around = s.shapes.flatMap(x => {
    const b = x.paint && x.kind !== 'line' && x.kind !== 'text' && x.paint.fill !== 'none' ? boxOfShape(x) : undefined;
    return b && t.x >= b.x0 && t.x <= b.x1 && t.y >= b.y0 && t.y <= b.y1 ? [b] : [];
  });
  if (!around.length) throw new Error('no box around ' + label);
  return around.sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
};
const width = (b: Box) => b.x1 - b.x0;
const height = (b: Box) => b.y1 - b.y0;
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 - 0.01 && b.x0 < a.x1 - 0.01 && a.y0 < b.y1 - 0.01 && b.y0 < a.y1 - 0.01;
const inside = (a: Box, b: Box) => a.x0 >= b.x0 - 0.01 && a.x1 <= b.x1 + 0.01 && a.y0 >= b.y0 - 0.01 && a.y1 <= b.y1 + 0.01;
const strokes = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.fill === 'none');
const heads = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon' && x.points.length === 3);

const INTRO = 'block\n  columns 1\n  db(("DB"))\n  blockArrowId6<["&nbsp;&nbsp;&nbsp;"]>(down)\n  block:ID\n    A\n    B["A wide one in the middle"]\n    C\n  end\n  space\n  D\n  ID --> D\n  C --> D\n  style B fill:#969,stroke:#333,stroke-width:4px';
const GROUPS = 'block\n  columns 3\n  a:3\n  block:group1:2\n    columns 2\n    h i j k\n  end\n  g\n  block:group2:3\n    %% columns auto (default)\n    l m n o p q r\n  end';

describe('block diagrams: reading', () => {
  it('reads block-beta and block as the header, and blocks separated by spaces or lines', () => {
    for (const header of ['block-beta', 'block']) {
      const d = parse(header + '\n  a b\n  c');
      expect(d.root.children).toEqual(['a', 'b', 'c']);
      expect(d.blocks.get('a')).toMatchObject({ id: 'a', label: 'a', kind: 'shape', shape: 'rect', span: 1 });
    }
    expect(parse('block-beta a b').root.children).toEqual(['a', 'b']);
  });

  it('reads columns, auto or a number, for the diagram and each composite', () => {
    expect(parse('block\n  columns 3\n  a b c d').root.columns).toBe(3);
    expect(parse('block\n  columns auto\n  a').root.columns).toBeUndefined();
    expect(parse('block\n  a').root.columns).toBeUndefined();
    const d = parse(GROUPS);
    expect(d.root.columns).toBe(3);
    expect(d.blocks.get('group1')).toMatchObject({ kind: 'composite', span: 2, columns: 2, children: ['h', 'i', 'j', 'k'] });
    expect(d.blocks.get('group2')).toMatchObject({ kind: 'composite', span: 3 });
    expect(d.blocks.get('group2')!.columns).toBeUndefined();
    expect(d.root.children).toEqual(['a', 'group1', 'g', 'group2']);
  });

  it('reads a width in columns after a block', () => {
    const d = parse('block\n  columns 3\n  a["A label"] b:2 c:2 d');
    expect(d.blocks.get('a')).toMatchObject({ label: 'A label', span: 1 });
    expect(d.blocks.get('b')!.span).toBe(2);
    expect(d.blocks.get('c')!.span).toBe(2);
  });

  it('reads anonymous composites, with block or block-beta, and labeled ones', () => {
    const d = parse('block\n  block\n    D\n  end\n  A["A: I am a wide one"]\n  block:e["Group"]:2\n    f\n  end');
    const anon = d.root.children[0]!;
    expect(d.blocks.get(anon)).toMatchObject({ kind: 'composite', label: '', children: ['D'] });
    expect(d.blocks.get('e')).toMatchObject({ kind: 'composite', label: 'Group', span: 2, children: ['f'] });
    expect(parse('block-beta\n  block-beta\n    x\n  end').root.children).toHaveLength(1);
  });

  it('reads space and space:n as empty cells', () => {
    expect(parse('block\n  columns 3\n  a space b').root.children).toEqual(['a', null, 'b']);
    expect(parse('block\n  ida space:3 idb idc').root.children).toEqual(['ida', null, null, null, 'idb', 'idc']);
    // A word that starts with space is a block's name
    expect(parse('block\n  spaceship').root.children).toEqual(['spaceship']);
  });

  it('reads every shape Mermaid has for a block', () => {
    const shapes: Array<[string, string]> = [
      ['a["x"]', 'rect'], ['a("x")', 'rounded'], ['a(["x"])', 'stadium'], ['a[["x"]]', 'subroutine'],
      ['a[("x")]', 'cylinder'], ['a(("x"))', 'circle'], ['a((("x")))', 'doublecircle'], ['a>"x"]', 'flag'],
      ['a{"x"}', 'diamond'], ['a{{"x"}}', 'hexagon'], ['a[/"x"/]', 'lean-right'], ['a[\\"x"\\]', 'lean-left'],
      ['a[/"x"\\]', 'trapezoid'], ['a[\\"x"/]', 'trapezoid-alt'],
      // A pair Mermaid has no shape for is a rectangle, as there
      ['a("x"]', 'rect'], ['a(-"x"-)', 'rect'],
    ];
    for (const [src, shape] of shapes) {
      expect(parse('block\n  ' + src).blocks.get('a'), src).toMatchObject({ kind: 'shape', shape, label: 'x' });
    }
    expect(parse('block\n  a ["spaced"]').blocks.get('a')!.label).toBe('spaced');
  });

  it('reads block arrows and their directions, x for left and right and y for up and down', () => {
    const d = parse('block\n  r<["Label"]>(right)\n  l<["L"]>(left)\n  u<["U"]>(up)\n  d<["D"]>(down)\n  x<["X"]>(x)\n  y<["Y"]>(y)\n  xd<["XD"]>(x, down)\n  sp<[" "]>( right , up )');
    expect(d.blocks.get('r')).toMatchObject({ kind: 'arrow', label: 'Label', directions: ['right'] });
    expect(d.blocks.get('l')!.directions).toEqual(['left']);
    expect(d.blocks.get('u')!.directions).toEqual(['up']);
    expect(d.blocks.get('d')!.directions).toEqual(['down']);
    expect(d.blocks.get('x')!.directions).toEqual(['right', 'left']);
    expect(d.blocks.get('y')!.directions).toEqual(['up', 'down']);
    expect(d.blocks.get('xd')!.directions).toEqual(['right', 'left', 'down']);
    expect(d.blocks.get('sp')).toMatchObject({ label: ' ', directions: ['right', 'up'] });
  });

  it('reads labels: entity codes, <br>, markdown strings', () => {
    const d = parse('block\n  a["A #quot;q#quot;<br>two"]\n  b["`**bold** text`"]\n  c<["&nbsp;&nbsp;"]>(down)');
    expect(d.blocks.get('a')!.label).toBe('A "q"\ntwo');
    expect(d.blocks.get('b')!.label).toBe('bold text');
    expect(d.blocks.get('c')!.label).toBe('  ');
  });

  it('reads edges, their arrow ends, thickness, dots and labels', () => {
    const d = parse('block\n  A space B C D E F G H\n  A-->B\n  A-- "X" -->C\n  B==>C\n  C-.->D\n  D---E\n  E<-->F\n  F--xG\n  G--oH\n  H ~~~ A\n  A == "thick" ==> D\n  B -. "dots" .-> E');
    expect(d.edges.map(e => [e.from, e.to, e.label, e.tail, e.head, e.stroke])).toEqual([
      ['A', 'B', '', 'none', 'arrow', 'solid'],
      ['A', 'C', 'X', 'none', 'arrow', 'solid'],
      ['B', 'C', '', 'none', 'arrow', 'thick'],
      ['C', 'D', '', 'none', 'arrow', 'dotted'],
      ['D', 'E', '', 'none', 'none', 'solid'],
      ['E', 'F', '', 'arrow', 'arrow', 'solid'],
      ['F', 'G', '', 'none', 'cross', 'solid'],
      ['G', 'H', '', 'none', 'circle', 'solid'],
      ['H', 'A', '', 'none', 'none', 'solid'],
      ['A', 'D', 'thick', 'none', 'arrow', 'thick'],
      ['B', 'E', 'dots', 'none', 'arrow', 'dotted'],
    ]);
  });

  it('reads x and o at the start of the link after a label as its tail\'s mark, as Mermaid does', () => {
    const d = parse('block\n  A space B C\n  A -- "sync" o--> B\n  B -- "s" x--x C\n  A -- "t" <--> C');
    expect(d.edges.map(e => [e.label, e.tail, e.head])).toEqual([['sync', 'circle', 'arrow'], ['s', 'cross', 'cross'], ['t', 'arrow', 'arrow']]);
  });

  it('places blocks first named in an edge where the edge is, and keeps a block where it was first named', () => {
    const d = parse('block\n  id1 space id2\n  id1("Start")-->id2("Stop")\n  x --> y --> z');
    expect(d.root.children).toEqual(['id1', null, 'id2', 'x', 'y', 'z']);
    expect(d.blocks.get('id1')).toMatchObject({ label: 'Start', shape: 'rounded' });
    expect(d.edges.map(e => e.from + e.to)).toEqual(['id1id2', 'xy', 'yz']);
    // A later mention with no shape keeps the shape and label
    expect(parse('block\n  a(("A"))\n  a').blocks.get('a')).toMatchObject({ label: 'A', shape: 'circle' });
  });

  it('reads style, classDef (with default) and class', () => {
    const d = parse('block\n  A space B C\n  A-->B\n  classDef blue fill:#6e6ce6,stroke:#333,stroke-width:4px;\n  classDef default fill:#ffeeee\n  class A,C blue\n  style B fill:#bbf,stroke:#f66,stroke-width:2px,color:#fff,stroke-dasharray: 5 5');
    expect(d.classDefs.get('blue')).toEqual({ fill: '#6e6ce6', stroke: '#333333', strokeWidth: 4 });
    expect(d.blocks.get('A')!.classes).toEqual(['blue']);
    expect(d.blocks.get('C')!.classes).toEqual(['blue']);
    expect(d.blocks.get('B')!.style).toEqual({ fill: '#bbbbff', stroke: '#ff6666', strokeWidth: 2, color: '#ffffff', dash: [5, 5] });
    // A later style replaces an earlier one, as in Mermaid
    expect(parse('block\n  A\n  style A fill:#f00,stroke:#090\n  style A fill:#00f').blocks.get('A')!.style).toEqual({ fill: '#0000ff' });
    // A style written before its block is read once the block is
    expect(parse('block\n  style a fill:#f00\n  a').blocks.get('a')!.style.fill).toBe('#ff0000');
    // A property without a colon is left out, as Mermaid's CSS would be
    expect(parse('block\n  A\n  style A fill#969;').blocks.get('A')!.style).toEqual({});
  });

  it('ignores comments and accessibility lines', () => {
    const d = parse('block\n  %% a comment\n  accTitle: The title\n  accDescr: A description\n  accDescr {\n    over lines\n  }\n  a');
    expect(d.root.children).toEqual(['a']);
  });

  it('reads the padding from an init directive or flow-style front matter too, as Mermaid does', () => {
    const body = 'block\n  a';
    expect(parseBlockDiagram(body, 1, 'config: {block: {padding: 20}}').padding).toBe(20);
    expect(parseBlockDiagram(body, 1, 'config:\n  block:\n    padding: "20" # quoted').padding).toBe(20);
    expect(parseBlockDiagram(body, 1, undefined, '%%{init: {"block": {"padding": 20}}}%%\n' + body).padding).toBe(20);
    // A directive's setting wins over the front matter's
    expect(parseBlockDiagram(body, 1, 'config:\n  block:\n    padding: 5', '%%{init: {"block": {"padding": 20}}}%%\n' + body).padding).toBe(20);
    const drawn = renderMermaid('%%{init: {"block": {"padding": 30}}}%%\nblock\n  a b'), plain = renderMermaid('block\n  a b');
    expect(drawn.ok && plain.ok && drawn.diagram.svg !== plain.diagram.svg).toBe(true);
  });

  it('drops directives after the header as Mermaid does before reading, lines still counted from the source', () => {
    expect([...parse('block-beta\n%%{init: {"block": {"padding": 20}}}%%\na b').blocks.keys()]).toEqual(['a', 'b']);
    expect([...parse('block-beta\na %%{init: {}}%% b').blocks.keys()]).toEqual(['a', 'b']);
    expect([...parse('block-beta\n  a\n  %%{init: {\n  }}%%\n  b').blocks.keys()]).toEqual(['a', 'b']);
    expect(error('block-beta\n  a\n  %%{init: {\n  }}%%\n  b\n  end')).toBe('end with no block to close (line 6)');
    // Through renderMermaid, its padding read from it
    const drawn = renderMermaid('block-beta\n%%{init: {"block": {"padding": 30}}}%%\na b'), plain = renderMermaid('block-beta\na b');
    expect(drawn.ok && plain.ok && drawn.diagram.width > plain.diagram.width).toBe(true);
  });

  it('counts the line of an error from the source, past a directive over lines in its line', () => {
    expect(error('block\nA %%{init: {\n}}%% -')).toBe('Unexpected "-" (line 3)');
    expect(error('block\nA %%{init: {\n}}%% B\n  end')).toBe('end with no block to close (line 4)');
  });

  it('keeps a composite a composite, its blocks in it, where its name is given a shape later', () => {
    const d = parse('block\n  block:g\n    A\n  end\n  g["Group"]\n  B\n  A --> B\n  A --> A');
    const g = d.blocks.get('g')!;
    expect([g.kind, g.label, g.children]).toEqual(['composite', 'Group', ['A']]);
    expect(renderMermaid('block\n  block:g\n    A\n  end\n  g["Group"]\n  B\n  A --> B\n  A --> A').ok).toBe(true);
  });

  it('reads the padding in the front matter', () => {
    expect(parseBlockDiagram('block\n  a', 1, 'config:\n  block:\n    padding: 20').padding).toBe(20);
    expect(parseBlockDiagram('block\n  a', 1, 'title: x').padding).toBe(P);
    const wide = renderMermaid('---\nconfig:\n  block:\n    padding: 30\n---\nblock\n  a b');
    const narrow = renderMermaid('block\n  a b');
    // The gap between the two blocks; the diagram's own padding is outside what's drawn
    expect(wide.ok && narrow.ok && wide.diagram.width - narrow.diagram.width).toBeCloseTo(30 - P);
  });
});

describe('block diagrams: errors', () => {
  it('names the line of what it cannot read', () => {
    expect(error('block\n  a\n  A - B')).toBe('Unexpected "-" (line 3)');
    expect(error('block\n  a[label]')).toBe('A block\'s label is written in quotes, as a["label"] (line 2)');
    expect(error('block\n  a["x"')).toBe('Expected the end of a\'s shape (line 2)');
    expect(error('block\n  a\n  end')).toBe('end with no block to close (line 3)');
    expect(error('block\n  block:g\n    a')).toBe('Block g is not closed with end (line 2)');
    expect(error('block\n  a<["x"]>(sideways)')).toBe('Expected right, left, up, down, x or y (line 2)');
    expect(error('block\n  style nope fill:#f00\n  a')).toBe('No block nope to style (line 2)');
    expect(error('block\n  a\n  block:a\n  end')).toBe('Block a is already defined (line 3)');
    expect(error('block\n  a -- "x" b')).toBe('Expected an edge after its label (line 2)');
    // A keyword ends no edge
    expect(error('block\n  block:g\n  A -->\n  end')).toBe('Expected a block after the edge, not end (line 4)');
    expect(error('block\n  A --> space')).toBe('Expected a block after the edge, not space (line 2)');
  });

  it('draws nothing for an empty diagram', () => {
    expect(error('block-beta')).toBe('Empty diagram');
    expect(error('block\n  columns 2')).toBe('Empty diagram');
  });

  it('refuses diagrams too large to lay out quickly', () => {
    expect(error('block\n  a space:999999999 b')).toBe('Too many cells to draw (at most ' + MAX_BLOCK_CELLS + ') (line 2)');
    expect(error('block\n  a:999999999')).toBe('Too many cells to draw (at most ' + MAX_BLOCK_CELLS + ') (line 2)');
    expect(error('block\n  columns 999999999\n  a')).toBe('Too many columns (at most ' + MAX_BLOCK_CELLS + ') (line 2)');
    const deep = 'block\n' + 'block\n'.repeat(MAX_BLOCK_DEPTH + 1) + 'a\n' + 'end\n'.repeat(MAX_BLOCK_DEPTH + 1);
    expect(error(deep)).toBe('Composites nested too deep (at most ' + MAX_BLOCK_DEPTH + ') (line ' + (MAX_BLOCK_DEPTH + 2) + ')');
    const edges = 'block\n  a b\n' + Array.from({ length: MAX_EDGES + 1 }, () => '  a --> b').join('\n');
    expect(error(edges)).toBe('Too many edges to draw (at most ' + MAX_EDGES + ') (line ' + (MAX_EDGES + 3) + ')');
    const t = performance.now();
    const big = renderMermaid('block\n' + Array.from({ length: 900 }, (_, i) => 'b' + i).join(' ') + '\n' + Array.from({ length: 400 }, (_, i) => 'b' + i + ' --> b' + (899 - i)).join('\n'));
    const took = performance.now() - t;
    // Drawn, not refused, in that time
    expect(big.ok ? '' : big.error).toBe('');
    expect(took).toBeLessThan(1000);
  });

  it('reads style lines in time that grows with their number, not its square', () => {
    const src = (n: number) => 'block\n' + Array.from({ length: n }, (_, i) => '  b' + i + '\n  style b' + i + ' fill:#f00').join('\n');
    const best = (n: number) => {
      const s = src(n);
      let min = Infinity;
      for (let k = 0; k < 5; k++) { const t = performance.now(); parseBlockDiagram(s); min = Math.min(min, performance.now() - t); }
      return min;
    };
    best(1500);
    // Four times the lines in under eight times the time; the square would be sixteen
    expect(best(1500) / best(375)).toBeLessThan(8);
  });

  it('never throws on any text', () => {
    const piece = fc.constantFrom('block', 'block-beta', 'block:g', 'end', 'columns 2', 'columns auto', 'space', 'space:2', 'a', 'b', ':2',
      '["x"]', '("y")', '(("z"))', '{"d"}', '<["r"]>(right)', '<["xy"]>(x, y)', '-->', '---', '==>', '-.->', '-- "l" -->', '<-->', '~~~',
      'style a fill:#f00', 'classDef c fill:#0f0', 'class a c', 'accTitle: t', 'accDescr {', '}', '%%', '"', '[', '(', '\n', ' ');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 30 }), (parts, noise) => {
      for (const body of [parts.join(' '), parts.join('\n'), parts.join('') + noise]) {
        const r = renderMermaid('block\n' + body);
        if (!r.ok) expect(r.error).not.toContain('could not be drawn');
      }
    }), { numRuns: 300 });
  });
});

describe('block diagrams: layout', () => {
  it('lays blocks out in a row where no columns are given', () => {
    const s = scene('block\n  a b c');
    const [a, b, c] = ['a', 'b', 'c'].map(l => boxOf(s, l));
    expect(a.y0).toBeCloseTo(b.y0);
    expect(b.y0).toBeCloseTo(c.y0);
    expect(b.x0 - a.x1).toBeCloseTo(P);
    expect(c.x0 - b.x1).toBeCloseTo(P);
  });

  it('wraps blocks into rows of the columns given, all cells as wide as the widest and as tall as the tallest', () => {
    const s = scene('block\n  columns 3\n  a b["A much longer label"] c\n  d e(("E"))');
    const [a, b, c, d] = ['a', 'A much longer label', 'c', 'd'].map(l => boxOf(s, l));
    expect(d.x0).toBeCloseTo(a.x0);
    expect(d.y0).toBeCloseTo(a.y1 + P);
    expect(width(a)).toBeCloseTo(width(b));
    expect(width(c)).toBeCloseTo(width(b));
    // A circle keeps its own size, centered in its cell
    const e = boxOf(s, 'E');
    expect(width(e)).toBeCloseTo(height(e));
    expect((e.x0 + e.x1) / 2).toBeCloseTo(d.x1 + P + width(d) / 2);
  });

  it('makes a row as tall as its tallest block', () => {
    const s = scene('block\n  a b["one<br>two<br>three"]');
    expect(height(boxOf(s, 'a'))).toBeCloseTo(height(boxOf(s, 'one two three')));
    expect(height(boxOf(s, 'a'))).toBeGreaterThan(3 * F.lineHeight);
  });

  it('spans a block over the columns it asks for, wrapping it to the next row where the row is full', () => {
    const s = scene('block\n  columns 3\n  a["A label"] b:2 c:2 d');
    const [a, b, c, d] = ['A label', 'b', 'c', 'd'].map(l => boxOf(s, l));
    expect(width(b)).toBeCloseTo(2 * width(a) + P);
    expect(c.x0).toBeCloseTo(a.x0);
    expect(c.y0).toBeCloseTo(a.y1 + P);
    expect(width(c)).toBeCloseTo(width(b));
    expect(d.x0).toBeCloseTo(c.x1 + P);
  });

  it('leaves space blocks empty', () => {
    const s = scene('block\n  columns 3\n  a space b\n  c d e');
    const [a, b, d] = ['a', 'b', 'd'].map(l => boxOf(s, l));
    expect(b.x0).toBeCloseTo(d.x1 + P);
    expect(b.x0 - a.x1).toBeCloseTo(width(a) + 2 * P);
  });

  it('draws composites as boxes around their blocks, in their own columns, stretched to their cells', () => {
    const s = scene(GROUPS);
    const a = boxOf(s, 'a'), g = boxOf(s, 'g');
    const [h, i, j, k] = ['h', 'i', 'j', 'k'].map(l => boxOf(s, l));
    expect(j.x0).toBeCloseTo(h.x0);
    expect(i.y0).toBeCloseTo(h.y0);
    expect(j.y0).toBeGreaterThan(h.y1);
    // group1 spans two of the three columns, g the third
    const group1 = { x0: h.x0 - P, y0: h.y0 - P, x1: i.x1 + P, y1: k.y1 + P };
    const box = s.shapes.find(x => x.kind === 'rect' && Math.abs(x.x - group1.x0) < 0.01 && Math.abs(x.y - group1.y0) < 0.01);
    expect(box).toBeDefined();
    expect(g.x0).toBeCloseTo(group1.x1 + P);
    expect(a.x1 - a.x0).toBeCloseTo(group1.x1 - group1.x0 + P + width(g));
    // group2's seven blocks in one row, across all three columns
    const row = ['l', 'm', 'n', 'o', 'p', 'q', 'r'].map(l => boxOf(s, l));
    for (const b of row) expect(b.y0).toBeCloseTo(row[0].y0);
    expect(row[6].x1 - row[0].x0).toBeCloseTo(width(a) - 2 * P);
  });

  it('makes each row of composites as tall as its own, not stretching their blocks', () => {
    const s = scene('block\n  columns 1\n  block:short\n    a\n  end\n  block:tall\n    columns 1\n    b c\n  end');
    const [a, b, c] = ['a', 'b', 'c'].map(l => boxOf(s, l));
    const leaf = height(boxOf(scene('block\n  a'), 'a'));
    for (const x of [a, b, c]) expect(height(x)).toBeCloseTo(leaf);
    const frames = s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.paint.fill === F.clusterFill);
    expect(frames.map(f => f.h)).toEqual([leaf + 2 * P, 2 * leaf + 3 * P]);
    expect(frames[1].y - (frames[0].y + frames[0].h)).toBeCloseTo(P);
  });

  it('puts a composite\'s label in a band above its blocks', () => {
    const s = scene('block\n  block:e["Group title"]\n    f g\n  end');
    const title = textOf(s, 'Group title'), f = boxOf(s, 'f');
    expect(title.y + F.lineHeight / 2).toBeLessThanOrEqual(f.y0);
    const e = boxOf(s, 'Group title');
    expect(inside(f, e)).toBe(true);
  });

  it('keeps every block inside its composite and apart from the others, all inside the picture', () => {
    for (const src of [INTRO, GROUPS, 'block\n  columns 3\n  a:3\n  block:b:2\n    columns 1\n    c d\n  end\n  e\n  f g h']) {
      const s = scene(src);
      const leaves = texts(s).filter(t => t.lines.join('').trim()).map(t => boxOf(s, t.lines.join(' ')));
      const all = s.shapes.flatMap(x => boxOfShape(x) ?? []);
      for (const b of all) expect(inside(b, { x0: 0, y0: 0, x1: s.width, y1: s.height })).toBe(true);
      const blocks = leaves.filter((b, i) => !leaves.some((o, k) => k !== i && inside(o, b) && !inside(b, o)));
      for (let i = 0; i < blocks.length; i++) for (let k = i + 1; k < blocks.length; k++) expect(overlaps(blocks[i], blocks[k])).toBe(false);
    }
  });

  it('keeps a slanted shape\'s sides apart in a cell taller than it is', () => {
    const s = scene('block\n  T[/"T"\\] L[/"L"/] H{{"H"}} F>"F"] Tall["one<br>two<br>three<br>four<br>five<br>six"]');
    const polys = s.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon');
    expect(polys).toHaveLength(4);
    for (const p of polys) {
      const b = boxOfShape(p)!;
      // Its top edge runs left to right: no corners crossed
      const top = p.points.filter(q => Math.abs(q[1] - b.y0) < 0.01).map(q => q[0]);
      expect(top.length).toBeGreaterThanOrEqual(1);
      const bottom = p.points.filter(q => Math.abs(q[1] - b.y1) < 0.01).map(q => q[0]);
      expect(Math.min(...top)).toBeGreaterThanOrEqual(b.x0 - 0.01);
      if (top.length === 2) expect(top[1]).toBeGreaterThan(top[0]);
      if (bottom.length === 2) expect(Math.abs(bottom[1] - bottom[0])).toBeGreaterThan(0);
      // Every inset less than half its width
      expect(height(b)).toBeCloseTo(height(boxOf(s, 'one two three four five six')));
      const xs = [...top, ...bottom];
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(width(b) / 2);
    }
  });

  it('draws block arrows pointing the way they say, their labels on their shafts', () => {
    const s = scene('block\n  r<["Right"]>(right) l<["Left"]>(left) u<["Up"]>(up) d<["Down"]>(down)');
    const tip = (label: string) => {
      const t = textOf(s, label);
      const poly = s.shapes.find((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon' && boxOfShape(x)!.x0 <= t.x && boxOfShape(x)!.x1 >= t.x)!;
      return { t, b: boxOfShape(poly)!, poly };
    };
    const r = tip('Right'), l = tip('Left'), u = tip('Up'), d = tip('Down');
    // The point farthest along the way it points is on its middle line
    const farthest = (poly: Extract<Shape, { kind: 'polygon' }>, f: (p: readonly [number, number]) => number) => poly.points.reduce((a, p) => f(p) > f(a) ? p : a);
    expect(farthest(r.poly, p => p[0])[1]).toBeCloseTo((r.b.y0 + r.b.y1) / 2);
    expect(farthest(l.poly, p => -p[0])[1]).toBeCloseTo((l.b.y0 + l.b.y1) / 2);
    expect(farthest(u.poly, p => -p[1])[0]).toBeCloseTo((u.b.x0 + u.b.x1) / 2);
    expect(farthest(d.poly, p => p[1])[0]).toBeCloseTo((d.b.x0 + d.b.x1) / 2);
    for (const a of [r, l, u, d]) expect(inside({ x0: a.t.x - 1, y0: a.t.y - 1, x1: a.t.x + 1, y1: a.t.y + 1 }, a.b)).toBe(true);
  });

  it('sizes a block arrow by its whole outline, tips and all, so neighbors never overlap', () => {
    for (const dirs of ['x,y', 'right', 'left', 'x', 'x, down']) {
      const s = scene('block\n  columns 2\n  a<["Move"]>(' + dirs + ') b<["Move"]>(' + dirs + ')\n  c d');
      const [a, b] = s.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon').map(x => boxOfShape(x)!);
      expect(b.x0 - a.x1, dirs).toBeGreaterThanOrEqual(P - 0.01);
      expect(boxOf(s, 'c').y0 - a.y1, dirs).toBeGreaterThanOrEqual(P - 0.01);
    }
  });

  it('draws edges straight between block centers, ending at their outlines, with a label at the middle', () => {
    const s = scene('block\n  A space:2 B\n  A-- "X" -->B');
    const a = boxOf(s, 'A'), b = boxOf(s, 'B');
    const [line] = strokes(s);
    const n = numbers(line.d);
    expect(n[0]).toBeCloseTo(a.x1, 0);
    expect(n[1]).toBeCloseTo((a.y0 + a.y1) / 2);
    expect(n[n.length - 1]).toBeCloseTo((a.y0 + a.y1) / 2);
    const [head] = heads(s);
    expect(Math.max(...head.points.map(p => p[0]))).toBeCloseTo(b.x0, 1);
    const label = textOf(s, 'X');
    expect(label.x).toBeCloseTo((a.x0 + a.x1 + b.x0 + b.x1) / 4);
  });

  it('keeps an edge and its heads in the gap between blocks next to each other', () => {
    // x and o before a link are marks only after a label (before one they're names)
    for (const link of ['==>', '<-->', '-->', '<==>', '--o', '==x', '-- "l" o--o', '-- "l" x--x', '== "l" x==>']) {
      const s = scene('block\n  A B\n  A ' + link + ' B');
      const a = boxOf(s, 'A'), b = boxOf(s, 'B');
      const [line] = strokes(s);
      const n = numbers(line.d);
      expect(n[2], link).toBeGreaterThanOrEqual(n[0]);
      for (const x of s.shapes.filter(x => x.kind !== 'text' && x !== line && !(x.kind === 'rect' && (x.paint.fill === F.nodeFill || x.paint.fill === F.labelFill)))) {
        const bx = x.kind === 'line' ? { x0: Math.min(x.x1, x.x2), x1: Math.max(x.x1, x.x2) } : boxOfShape(x)!;
        expect(bx.x0, link).toBeGreaterThanOrEqual(a.x1 - 0.01);
        expect(bx.x1, link).toBeLessThanOrEqual(b.x0 + 0.01);
      }
    }
  });

  it('keeps an edge\'s label off a composite\'s caption', () => {
    const s = scene('block\n  columns 1\n  A["Start"]\n  block:g["Import pipeline"]\n    columns 1\n    space\n    B["Process"]\n  end\n  A -- "begin processing" --> B');
    const t = textOf(s, 'Import pipeline'), w = linesWidth(t.lines, t.size, t.bold);
    const caption = { x0: t.x - w / 2, y0: t.y - t.lineHeight / 2, x1: t.x + w / 2, y1: t.y + t.lineHeight / 2 };
    const labelBox = boxOfShape(s.shapes.find(x => x.kind === 'rect' && x.paint.fill === F.labelFill)!)!;
    expect(overlaps(labelBox, caption)).toBe(false);
  });

  it('moves an edge\'s label off the line where it would cover a block or an arrowhead', () => {
    const sources = [
      ['block\n  A B\n  A -- "go" --> B', ['A', 'B']],
      ['block\n  A["Importer"] B["Database"]\n  A -- "a much longer label for the edge" --> B', ['Importer', 'Database']],
      ['block\n  columns 1\n  A\n  B\n  A -- "down here" --> B', ['A', 'B']],
      ['block\n  columns 3\n  A space B\n  C D E\n  A -- "over D" --> E\n  C -- "two" --> B', ['A', 'B', 'C', 'D', 'E']],
    ] as const;
    for (const [src, blocks] of sources) {
      const s = scene(src);
      const labelBoxes = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === F.labelFill).map(x => boxOfShape(x)!);
      expect(labelBoxes.length, src).toBeGreaterThan(0);
      const obstacles = [...blocks.map(b => boxOf(s, b)), ...heads(s).map(h => boxOfShape(h)!)];
      for (const l of labelBoxes) for (const o of obstacles) expect(overlaps(l, o), src).toBe(false);
      for (let i = 0; i < labelBoxes.length; i++) for (let k = i + 1; k < labelBoxes.length; k++) expect(overlaps(labelBoxes[i], labelBoxes[k]), src).toBe(false);
    }
  });

  it('draws an edge between a block and its composite from the block to the composite\'s inside, either way', () => {
    for (const [edge, toFrame] of [['A --> g', true], ['g --> A', false]] as const) {
      const s = scene('block\n  block:g\n    A B\n  end\n  ' + edge);
      const a = boxOf(s, 'A');
      const frame = s.shapes.find((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.paint.fill === F.clusterFill)!;
      const [line] = strokes(s);
      expect(line, edge).toBeDefined();
      const n = numbers(line.d);
      // A is left of g's middle: the edge runs between A's left side and g's
      const [x0, x1] = toFrame ? [n[0], n[2]] : [n[2], n[0]];
      expect(x0, edge).toBeLessThanOrEqual(a.x0 + 0.01);
      expect(x1, edge).toBeGreaterThanOrEqual(frame.x - 0.01);
      const [head] = heads(s);
      const hb = boxOfShape(head)!;
      expect(hb.x0, edge).toBeGreaterThanOrEqual(frame.x - 0.01);
      expect(hb.x1, edge).toBeLessThanOrEqual(a.x0 + 0.01);
      // Its head at its end: g's side for A --> g, A's for g --> A
      const tip = toFrame ? -maxOf(head.points.map(p => -p[0])) : maxOf(head.points.map(p => p[0]));
      expect(tip, edge).toBeCloseTo(toFrame ? frame.x : a.x0, 0);
    }
  });

  it('draws an edge from a block to itself as a loop beside it, with its label', () => {
    // Out of its right side where nothing is there
    const s = scene('block\n  A\n  A -- "again" --> A\n  A --> A');
    const a = boxOf(s, 'A'), label = textOf(s, 'again');
    const loops = strokes(s).filter(x => x.d.includes('C'));
    expect(loops).toHaveLength(2);
    for (const l of loops) {
      const n = numbers(l.d);
      expect(n[0]).toBeCloseTo(a.x1);
      expect(n[n.length - 2]).toBeGreaterThanOrEqual(a.x1 - 0.01);
    }
    expect(label.x).toBeGreaterThan(a.x1);
    expect(heads(s)).toHaveLength(2);
  });

  it('puts a loop on a side of its block with room for it and its label, widening the grid where none has', () => {
    /** Points along a path's cubics */
    const curve = (d: string) => {
      const n = numbers(d), out: Array<[number, number]> = [];
      for (let i = 2; i + 5 < n.length; i += 6) {
        const [x0, y0] = [n[i - 2], n[i - 1]], [c1x, c1y, c2x, c2y, x3, y3] = n.slice(i, i + 6);
        for (let t = 0; t <= 1; t += 0.05) {
          const u = 1 - t;
          out.push([u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y3]);
        }
      }
      return out;
    };
    const sources = [
      ['block\n  A B\n  A -- "again" --> A', 'A', ['B']],
      ['block\n  B A\n  A -- "again" --> A', 'A', ['B']],
      ['block\n  columns 3\n  a b c\n  d X e\n  f g h\n  X -- "self" --> X\n  X --> X', 'X', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']],
    ] as const;
    for (const [src, own, others] of sources) {
      const s = scene(src);
      const loops = strokes(s).filter(x => x.d.includes('C'));
      expect(loops.length, src).toBeGreaterThan(0);
      const boxes = others.map(o => boxOf(s, o));
      for (const l of loops) for (const [x, y] of curve(l.d)) for (const b of boxes) expect(inside({ x0: x, y0: y, x1: x, y1: y }, { x0: b.x0 + 0.5, y0: b.y0 + 0.5, x1: b.x1 - 0.5, y1: b.y1 - 0.5 }), src).toBe(false);
      const labelBoxes = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === F.labelFill).map(x => boxOfShape(x)!);
      for (const l of labelBoxes) for (const b of [...boxes, boxOf(s, own)]) expect(overlaps(l, b), src).toBe(false);
    }
  });

  it('reserves room for a loop as far as its marks move its ends out, widening a composite whose side is in the way', () => {
    // A thick two-headed loop with room for a plain one; a loop in a
    // composite of one column, whose side, not a gap, is in the way
    for (const [src, fm] of [
      ['block\n  block:g\n    A\n  end\n  A <==> A', 'config:\n  block:\n    padding: 34'],
      ['block\n  block:g\n    A\n  end\n  A --> A', undefined],
      // A composite stretched by a wider block in its column, its circle centered
      ['block\n  columns 1\n  block:g\n    A(("A"))\n  end\n  h["xxxxxxxxxxx"]\n  A <==> A', 'config:\n  block:\n    padding: 4'],
      ['block\n  columns 1\n  block:g\n    A(["A"])\n  end\n  h["xxxxxxxxxxxxx"]\n  A <==> A', 'config:\n  block:\n    padding: 4'],
    ] as const) {
      const s = renderBlockDiagram(parseBlockDiagram(src, 1, fm));
      const a = boxOf(s, 'A');
      const frame = s.shapes.filter(x => x.kind === 'rect').map(x => boxOfShape(x)!).find(b => b.x0 < a.x0 - 1 && b.x1 > a.x1 + 1)!;
      const loop = strokes(s).find(x => x.d.includes('C'))!;
      // The curve's farthest reach: its ends', and the middle of its cubic
      const [x0, , c1x, , c2x, , x3] = numbers(loop.d);
      const mid = 0.125 * x0 + 0.375 * c1x + 0.375 * c2x + 0.125 * x3;
      expect(Math.max(x0, x3, mid), src).toBeLessThanOrEqual(frame.x1);
      expect(Math.min(x0, x3, mid), src).toBeGreaterThanOrEqual(frame.x0);
    }
  });

  it('keeps a loop and its label out of the room an earlier loop took', () => {
    const s = scene('block\n  A["Worker"] space B["Cache"] C["Store"]\n  A -- "retry" --> A\n  B -- "again" --> B');
    const [l1, l2] = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === F.labelFill).map(x => boxOfShape(x)!);
    const apart = Math.max(l2.x0 - l1.x1, l1.x0 - l2.x1, l2.y0 - l1.y1, l1.y0 - l2.y1);
    expect(apart).toBeGreaterThanOrEqual(4);
    for (const l of [l1, l2]) for (const b of ['Worker', 'Cache', 'Store']) expect(overlaps(l, boxOf(s, b)), b).toBe(false);
  });

  it('finds room for a loop\'s label as wide as it is, not as its block', () => {
    const s = scene('block\n  columns 3\n  A["Input"] space B["Cache"]\n  C X["Retry"] D\n  X -- "Retry after a temporary network failure" --> X');
    const label = boxOfShape(s.shapes.find(x => x.kind === 'rect' && x.paint.fill === F.labelFill)!)!;
    for (const b of ['Input', 'Cache', 'C', 'Retry', 'D']) expect(overlaps(label, boxOf(s, b)), b).toBe(false);
  });

  it('keeps a loop inside its composite where an empty cell there has room', () => {
    const s = scene('block\n  block:g\n    space A["Worker"]\n  end\n  A --> A');
    const frame = s.shapes.find((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.paint.fill === F.clusterFill)!;
    const a = boxOf(s, 'Worker');
    const n = numbers(strokes(s).find(x => x.d.includes('C'))!.d);
    expect(n[0]).toBeCloseTo(a.x0);
    for (let i = 0; i < n.length; i += 2) {
      expect(n[i]).toBeGreaterThanOrEqual(frame.x);
      expect(n[i]).toBeLessThanOrEqual(frame.x + frame.w);
    }
  });

  it('starts and ends a loop on its block\'s outline, not its box', () => {
    const s = scene('block\n  A(("Retry"))\n  A --> A');
    const circle = s.shapes.find((x): x is Extract<Shape, { kind: 'ellipse' }> => x.kind === 'ellipse')!;
    const onCircle = (x: number, y: number) => Math.hypot(x - circle.cx, y - circle.cy);
    const n = numbers(strokes(s)[0].d);
    expect(onCircle(n[0], n[1])).toBeCloseTo(circle.rx, 0);
    const [head] = heads(s);
    // Its tip, the point nearest the circle's center
    const tip = head.points.reduce((a, p) => onCircle(p[0], p[1]) < onCircle(a[0], a[1]) ? p : a);
    expect(onCircle(tip[0], tip[1])).toBeCloseTo(circle.rx, 0);
  });

  it('draws thick, dotted and headless edges as flowcharts do', () => {
    const s = scene('block\n  A space B space C space D\n  A==>B\n  B-.->C\n  C---D');
    const [thick, dotted, plain] = strokes(s);
    expect(thick.paint.strokeWidth).toBe(F.thickWidth);
    expect(dotted.paint.dash).toEqual(F.dottedDash);
    expect(plain.paint.strokeWidth).toBe(F.edgeWidth);
    expect(heads(s)).toHaveLength(2);
  });

  it('paints blocks with their class, the default class, and their style', () => {
    const s = scene('block\n  A space B C\n  classDef blue fill:#6e6ce6,stroke:#333,stroke-width:4px;\n  classDef default fill:#ffeeee\n  class A blue\n  style B fill:#bbf,color:#fff');
    const fillOf = (label: string) => {
      const b = boxOf(s, label);
      return s.shapes.find(x => x.kind === 'rect' && Math.abs(x.x - b.x0) < 0.01 && Math.abs(x.y - b.y0) < 0.01)!.paint;
    };
    expect(fillOf('A')).toMatchObject({ fill: '#6e6ce6', stroke: '#333333', strokeWidth: 4 });
    expect(fillOf('B').fill).toBe('#bbbbff');
    expect(textOf(s, 'B').color).toBe('#ffffff');
    expect(fillOf('C').fill).toBe('#ffeeee');
  });

  it('draws the same picture each time, and a PNG of it', () => {
    const one = renderMermaid(INTRO), two = renderMermaid(INTRO + '\n');
    expect(one.ok && two.ok && one.diagram.svg === two.diagram.svg).toBe(true);
    if (one.ok) expect(Buffer.from(sceneToPng(one.diagram.scene).subarray(1, 4)).toString()).toBe('PNG');
  });
});
