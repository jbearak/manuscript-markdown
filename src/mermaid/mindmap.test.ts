import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { legibleText, MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_NODES, parseMindmap, type MindNode } from './mindmap-parse';
import { layoutMindmap, renderMindmap, type PlacedNode } from './mindmap-render';
import { sceneToPng } from './raster';
import type { Shape } from './scene';
import { THEME } from './theme';
import { fastestRun, GROWTH_LIMIT, growthOverSixteenfold } from '../test-timing';

const M = THEME.mindmap;
const parse = (body: string) => parseMindmap('mindmap\n' + body);
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
/** A tree as nested [label, children] for comparing shapes of trees */
type Outline = [string, Outline[]] | string;
const outline = (n: MindNode): Outline => n.children.length ? [n.label, n.children.map(outline)] : n.label;
type Polygon = Extract<Shape, { kind: 'polygon' }>;
type Text = Extract<Shape, { kind: 'text' }>;

const DOC_EXAMPLE = `mindmap
  root((mindmap))
    Origins
      Long history
      ::icon(fa fa-book)
      Popularisation
        British popular psychology author Tony Buzan
    Research
      On effectiveness<br/>and features
      On Automatic creation
        Uses
            Creative techniques
            Strategic planning
            Argument mapping
    Tools
      Pen and paper
      Mermaid
`;

describe('mind maps: reading', () => {
  it('reads the hierarchy from indentation, compared with the rows before', () => {
    expect(outline(parse('    Root\n        A\n            B\n            C').root!)).toEqual(['Root', [['A', ['B', 'C']]]]);
    // The root may start at the left edge, its children at any deeper indent
    expect(outline(parse('Root\n    A\n      B\n      C').root!)).toEqual(['Root', [['A', ['B', 'C']]]]);
    // Tabs count as one column each, as Mermaid counts them
    expect(outline(parse('\tRoot\n\t\tA\n\t\tB').root!)).toEqual(['Root', ['A', 'B']]);
  });

  it('takes the nearest row above with less indentation as the parent, where the indentation is unclear', () => {
    // C is indented less than B and more than A: A's child, B's sibling
    expect(outline(parse('    Root\n        A\n            B\n          C').root!)).toEqual(['Root', [['A', ['B', 'C']]]]);
    // Back out two levels at once
    expect(outline(parse('R\n  a\n    b\n      c\n  d').root!)).toEqual(['R', [['a', [['b', ['c']]]], 'd']]);
  });

  it('reads each shape, the id before it dropped from what is shown', () => {
    const shapes = parse('  root\n    a[I am a square]\n    b(I am a rounded square)\n    c((I am a circle))\n    d))I am a bang((\n    e)I am a cloud(\n    f{{I am a hexagon}}\n    I am the default shape\n    [no id]').root!.children;
    expect(shapes.map(n => [n.shape, n.label])).toEqual([
      ['rect', 'I am a square'], ['rounded', 'I am a rounded square'], ['circle', 'I am a circle'], ['bang', 'I am a bang'],
      ['cloud', 'I am a cloud'], ['hexagon', 'I am a hexagon'], ['default', 'I am the default shape'], ['rect', 'no id'],
    ]);
    expect(shapes.map(n => n.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'I am the default shape', 'no id']);
  });

  it('gives a shape by its opening and closing marks, as Mermaid does', () => {
    const kinds = parse('  r\n    a(open and cloud((\n    b(-dash start)\n    -)odd(\n    d))bang)').root!.children.map(n => n.shape);
    expect(kinds).toEqual(['cloud', 'default', 'default', 'bang']);
  });

  it('puts ::icon(…) and :::classes on the node before them', () => {
    const root = parse('    Root\n        A\n        ::icon(fa fa-book)\n        B(B)\n        :::urgent large\n        C').root!;
    expect(root.children.map(n => [n.label, n.icon, n.classes])).toEqual([['A', 'fa fa-book', []], ['B', undefined, ['urgent', 'large']], ['C', undefined, []]]);
  });

  it('reads markdown strings, quoted strings, <br>, entity codes and emphasis', () => {
    const root = parse('    id1["`**Root** with\na second line\nUnicode works too: 🤓`"]\n      id2["`The dog in **the** hog... a *very long text* that wraps to a new line`"]\n      id3[Regular labels still works]\n      id4["quoted (with parens)"]\n      On effectiveness<br/>and features\n      I #9829; maps').root!;
    expect(root.label).toBe('Root with\na second line\nUnicode works too: 🤓');
    expect(root.children.map(n => n.label)).toEqual([
      'The dog in the hog... a very long text that wraps to a new line', 'Regular labels still works', 'quoted (with parens)',
      'On effectiveness\nand features', 'I ♥ maps',
    ]);
  });

  it('flattens only real emphasis, keeping other asterisks and underscores', () => {
    const labels = parse('  r\n    a["`x * 3 * y`"]\n    b["`**bold *italic* here**`"]\n    c["`snake_case_name and 2 * 3 * 4`"]\n    d["`_under_ and \\*escaped\\*`"]\n    e[a * b]').root!.children.map(n => n.label);
    expect(labels).toEqual(['x * 3 * y', 'bold italic here', 'snake_case_name and 2 * 3 * 4', 'under and *escaped*', 'a * b']);
    // A symbol beside a marker is the whole character, not half of an
    // astral one: these asterisks stay, as CommonMark keeps them
    const astral = parse('  r\n    a[a*💡*b]\n    b[a*word*b]').root!.children.map(n => n.label);
    expect(astral).toEqual(['a*💡*b', 'awordb']);
  });

  it('keeps an escaped asterisk, whatever the label is wrapped in', () => {
    const labels = parse('  r\n    a["`\\*literal\\*`"]\n    b[`\\*literal\\*`]\n    `\\*literal\\*`').root!.children.map(n => n.label);
    expect(labels).toEqual(['*literal*', '`*literal*`', '`*literal*`']);
  });

  it('reads a long run of unmatched emphasis markers in linear time', () => {
    expect(parse('  n[x* x* ]').root!.label).toBe('x* x*');
    // Each closer searched back over every run before it grew some 250
    // times over sixteen times the runs (16,000 runs, 48,000 characters,
    // within a diagram's limit)
    const time = (n: number) => {
      const source = '  n[' + 'x* '.repeat(n) + ']';
      return fastestRun(() => parse(source));
    };
    expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
  });

  it('reads bare text and shape text with the characters Mermaid allows in them', () => {
    // ] is text outside a shape, [ inside one
    const root = parse('  r\n    Read options]    Write report\n    n[A [B]').root!;
    expect(root.children.map(n => [n.shape, n.label])).toEqual([['default', 'Read options] Write report'], ['rect', 'A [B']]);
  });

  it('reads ::icon( in any case, as Mermaid\'s lexer does', () => {
    const root = parse('  r\n    a\n    ::ICON(fa fa-book)').root!;
    expect(root.children.map(n => [n.label, n.icon])).toEqual([['a', 'fa fa-book']]);
  });

  it('drops comments, blank lines and trailing blanks', () => {
    const root = parse('%% before\n  root[Root]   \n\n    %% a comment\n    a[A] %% after a shape\n    \n    b\n').root!;
    expect(outline(root)).toEqual(['Root', ['A', 'b']]);
  });

  it('reads a node on the header line', () => {
    expect(outline(parseMindmap('mindmap root((R))\n    a').root!)).toEqual(['R', ['a']]);
  });

  it('reads a label that runs over lines, in a string or a shape', () => {
    const root = parse('  r\n    a["one\n    two"]\n    b').root!;
    expect(root.children.map(n => n.label)).toEqual(['one\ntwo', 'b']);
    expect(root.children[1].line).toBe(5);
  });

  it('is empty with no nodes', () => {
    expect(parse('').root).toBeUndefined();
    expect(error('mindmap\n  %% nothing')).toBe('Empty diagram');
  });

  it('names the line of what it cannot read', () => {
    expect(error('mindmap\n  root\n    a\n  second root')).toBe('There can be only one root: "second root" has no parent (line 4)');
    expect(error('mindmap\n  root\n    a[never closed')).toMatch(/never closed.*\(line 3\)$/);
    expect(error('mindmap\n  root\n    a[b] trailing')).toBe('Unexpected "trailing" after a node (line 3)');
    expect(error('mindmap\n  root\n    a[]')).toMatch(/\(line 3\)$/);
    expect(error('mindmap\n  root\n    a{b')).toMatch(/\(line 3\)$/);
    expect(error('mindmap\n  ::icon(fa fa-book)\n  root')).toBe('An icon or class comes after the node it is for (line 2)');
    expect(error('mindmap\n  root\n    ::icon(fa fa-book')).toMatch(/\(line 3\)$/);
    expect(error('mindmap\n  root\n    a["`open markdown`]')).toMatch(/\(line 3\)$/);
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nmindmap\n  root\n  again')).toMatch(/\(line 7\)$/);
  });

  it('refuses a mind map too large to lay out on each keystroke', () => {
    const many = Array.from({ length: MAX_NODES }, (_, i) => '    n' + i).join('\n');
    expect(error('mindmap\n  root\n' + many)).toBe('Too many nodes to draw (at most ' + MAX_NODES + ') (line ' + (MAX_NODES + 2) + ')');
  });

  it('never throws anything but a MermaidError, whatever it reads', () => {
    const pieces = ['root', 'a', 'b c', '[', ']', '(', ')', '((', '))', '{{', '}}', '{', '}', '-)', '(-', '"', '"`', '`"', '`', '::icon(', ':::', '%%',
      '<br>', '#9829;', '**', '\n', '  ', '    ', '\t', 'mindmap'];
    fc.assert(fc.property(fc.array(fc.oneof(fc.constantFrom(...pieces), fc.string({ maxLength: 4 })), { maxLength: 40 }), parts => {
      const src = 'mindmap\n' + parts.join('');
      try {
        const map = parseMindmap(src);
        if (map.root) renderMindmap(map);
      } catch (e) {
        if (!(e instanceof MermaidError)) throw e;
      }
      // Nor does the whole renderer, which shows any error as code
      const r = renderMermaid(src);
      if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
    }), { numRuns: 400 });
  });
});

/** Placed nodes' boxes */
const box = (p: PlacedNode) => ({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, y0: p.y - p.h / 2, y1: p.y + p.h / 2 });
const overlaps = (a: PlacedNode, b: PlacedNode) => {
  const p = box(a), q = box(b);
  return Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 0.5 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.5;
};

/** A random mind map's source: each row at most one level deeper than the one before */
const treeSource = fc.array(fc.tuple(fc.nat(4), fc.constantFrom('a', 'Bb', 'ccc ddd', 'A rather longer label that wraps', 'x[Square]', 'y((Circle))', 'z))Bang((', 'w)Cloud(', 'v{{Hex}}', 'u(Rounded)')), { minLength: 1, maxLength: 40 })
  .map(rows => {
    let depth = 0;
    const lines = ['mindmap', '  root((Root))'];
    for (const [d, label] of rows) {
      depth = Math.min(d, depth + 1);
      lines.push('    ' + '  '.repeat(depth) + label);
    }
    return lines.join('\n');
  });

describe('mind maps: layout', () => {
  it('puts the root in the middle with branches on both sides of it', () => {
    const l = layoutMindmap(parseMindmap(DOC_EXAMPLE));
    const root = l.nodes.find(p => p.depth === 0)!;
    const branches = l.nodes.filter(p => p.depth === 1);
    expect(branches.some(p => p.x < root.x)).toBe(true);
    expect(branches.some(p => p.x > root.x)).toBe(true);
    // Each subtree on its own branch's side, further out the deeper it is
    for (const p of l.nodes) {
      if (p.depth < 2) continue;
      const parent = l.nodes.find(q => q.node.children.includes(p.node))!;
      expect(Math.sign(p.x - root.x)).toBe(Math.sign(parent.x - root.x));
      expect(Math.abs(p.x - root.x)).toBeGreaterThan(Math.abs(parent.x - root.x));
      // Next to its parent: its inner side a gap from the parent's outer side
      const gap = Math.abs(p.x - parent.x) - p.w / 2 - parent.w / 2;
      expect(gap).toBeCloseTo(M.levelGap, 5);
    }
  });

  it('lays the branches out clockwise from the top right, in the order written', () => {
    const l = layoutMindmap(parse('  root\n    one\n    two\n    three\n    four'));
    const root = l.nodes.find(p => p.depth === 0)!;
    const [one, two, three, four] = l.nodes.filter(p => p.depth === 1);
    expect(one.x > root.x && two.x > root.x).toBe(true);
    expect(one.y).toBeLessThan(two.y);
    expect(three.x < root.x && four.x < root.x).toBe(true);
    expect(three.y).toBeGreaterThan(four.y);
  });

  it('never overlaps two nodes, and keeps each inside the picture', () => {
    fc.assert(fc.property(treeSource, src => {
      const l = layoutMindmap(parseMindmap(src));
      for (let i = 0; i < l.nodes.length; i++) {
        const b = box(l.nodes[i]);
        expect(b.x0).toBeGreaterThanOrEqual(-0.01);
        expect(b.y0).toBeGreaterThanOrEqual(-0.01);
        expect(b.x1).toBeLessThanOrEqual(l.width + 0.01);
        expect(b.y1).toBeLessThanOrEqual(l.height + 0.01);
        for (let j = i + 1; j < l.nodes.length; j++) expect(overlaps(l.nodes[i], l.nodes[j])).toBe(false);
      }
    }), { numRuns: 200 });
  });

  it('wraps labels narrower where that makes the map fit a 6.5-inch column', () => {
    const src = '  r\n    a\n      A long label that goes on for quite a while here\n    c\n      Another long label that goes on for quite a while';
    const l = layoutMindmap(parse(src));
    expect(l.wrap).toBeLessThan(M.wrapWidths[0]);
    expect(l.width).toBeLessThanOrEqual(M.width * 1.02 + 0.01);
    // The widest wrap that fits, though a wider one comes within 2%
    const near = layoutMindmap(parse('  r\n    a\n      alpha beta gamma delta\n    b\n      alpha beta gamma delta epsilon'));
    expect(near.width).toBeLessThanOrEqual(M.width);
    expect(near.wrap).toBe(M.wrapWidths[1]);
    // A short one keeps Mermaid's 200 px labels
    expect(layoutMindmap(parse('  r\n    a\n    b')).wrap).toBe(M.wrapWidths[0]);
    // One too deep for any to fit is drawn at the wrap that makes it narrowest
    const doc = layoutMindmap(parseMindmap(DOC_EXAMPLE));
    expect(doc.width).toBeGreaterThan(M.width);
    expect(doc.wrap).toBe(M.wrapWidths[M.wrapWidths.length - 1]);
  });

  it('is the same every time', () => {
    const a = renderMermaid(DOC_EXAMPLE), b = renderMermaid(DOC_EXAMPLE + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
  });
});

describe('mind maps: drawing', () => {
  it('colors each top-level branch its own color, its descendants and edges alike', () => {
    const l = layoutMindmap(parseMindmap(DOC_EXAMPLE));
    const root = l.nodes.find(p => p.depth === 0)!;
    expect(root.fill).toBe(M.rootFill);
    l.nodes.filter(p => p.depth === 1).forEach((p, i) => expect(p.fill).toBe(THEME.categorical[i]));
    for (const p of l.nodes.filter(q => q.depth > 1)) {
      const parent = l.nodes.find(q => q.node.children.includes(p.node))!;
      expect(p.fill).toBe(parent.fill);
    }
    // An edge is its child's color
    const s = renderMindmap(parseMindmap(DOC_EXAMPLE));
    const edges = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.points.length > 8);
    expect(edges.length).toBe(l.nodes.length - 1);
    expect(new Set(edges.map(e => e.paint.fill))).toEqual(new Set(THEME.categorical.slice(0, 3)));
  });

  it('writes each label in the color that reads best on its fill', () => {
    const s = renderMindmap(parseMindmap(DOC_EXAMPLE));
    const l = layoutMindmap(parseMindmap(DOC_EXAMPLE));
    for (const p of l.nodes) {
      const t = s.shapes.find((x): x is Text => x.kind === 'text' && x.lines.join('\n') === p.lines.join('\n'))!;
      expect(t.color).toBe(legibleText(p.fill, M.textColor, M.lightText));
    }
  });

  it('draws edges under the nodes, tapering from the root out', () => {
    const s = renderMindmap(parse('  root\n    a\n      b\n        c'));
    const edges = s.shapes.map((x, i) => [x, i] as const).filter(([x]) => x.kind === 'polygon' && x.points.length > 8);
    const firstNode = s.shapes.findIndex(x => x.kind === 'rect');
    expect(edges.every(([, i]) => i < firstNode)).toBe(true);
    // Width across each end: where it leaves its parent, where it meets its child
    const ends = edges.map(([e]) => {
      const pts = (e as Polygon).points, n = pts.length / 2;
      const across = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      return [across(pts[0], pts[pts.length - 1]), across(pts[n - 1], pts[n])];
    });
    for (const [start, end] of ends) expect(start).toBeGreaterThan(end);
    for (let i = 1; i < ends.length; i++) expect(ends[i][0]).toBeLessThan(ends[i - 1][0]);
  });

  it('draws each shape as its kind', () => {
    const s = renderMindmap(parse('  root\n    a[Square]\n    b(Rounded)\n    c((Circle))\n    d))Bang((\n    e)Cloud(\n    f{{Hexagon}}\n    Default'));
    const l = layoutMindmap(parse('  root\n    a[Square]\n    b(Rounded)\n    c((Circle))\n    d))Bang((\n    e)Cloud(\n    f{{Hexagon}}\n    Default'));
    const at = (label: string) => l.nodes.find(p => p.node.label === label)!;
    const under = (label: string) => s.shapes.filter(x => x.kind !== 'text' && !(x.kind === 'polygon' && x.points.length > 8) && 'paint' in x && x.paint.fill === at(label).fill
      && (x.kind === 'line' || x.kind === 'path' || x.kind === 'polygon' || x.kind === 'rect' || x.kind === 'ellipse'))
      .filter(x => {
        const p = at(label);
        if (x.kind === 'rect') return Math.abs(x.x + x.w / 2 - p.x) < 0.01 && Math.abs(x.y + x.h / 2 - p.y) < 0.01;
        if (x.kind === 'ellipse') return Math.abs(x.cx - p.x) < 0.01 && Math.abs(x.cy - p.y) < 0.01;
        if (x.kind === 'polygon') return Math.abs(x.points.reduce((a, q) => a + q[0], 0) / x.points.length - p.x) < 0.01;
        if (x.kind === 'path') return true;
        return false;
      });
    const square = under('Square')[0];
    expect(square.kind === 'rect' && !square.r).toBe(true);
    const rounded = under('Rounded')[0];
    expect(rounded.kind === 'rect' && rounded.r! >= 8).toBe(true);
    const circle = under('Circle')[0];
    expect(circle.kind === 'ellipse' && circle.rx === circle.ry).toBe(true);
    const hex = under('Hexagon')[0];
    expect(hex.kind === 'polygon' && hex.points.length === 6).toBe(true);
    expect(under('Bang').some(x => x.kind === 'path')).toBe(true);
    expect(under('Cloud').some(x => x.kind === 'path')).toBe(true);
    // The default shape: a box with a darker line along its bottom
    const def = s.shapes.filter(x => x.kind === 'line');
    expect(def.length).toBe(2); // root and Default
  });

  it('draws nothing for an icon nor a class', () => {
    const plain = renderMindmap(parse('  Root\n    A\n    B(B)'));
    const decorated = renderMindmap(parse('  Root\n    A\n    ::icon(fa fa-book)\n    B(B)\n    :::urgent large'));
    expect(decorated).toEqual(plain);
  });

  it('fits each label inside its shape', () => {
    const l = layoutMindmap(parseMindmap(DOC_EXAMPLE));
    for (const p of l.nodes) {
      expect(p.textWidth).toBeLessThanOrEqual(p.w);
      expect(p.lines.length * M.lineHeight).toBeLessThanOrEqual(p.h);
    }
  });

  it('draws as PNG too', () => {
    const r = renderMermaid(DOC_EXAMPLE);
    expect(r.ok).toBe(true);
    if (r.ok) expect(sceneToPng(r.diagram.scene, 1).length).toBeGreaterThan(0);
  });
});
