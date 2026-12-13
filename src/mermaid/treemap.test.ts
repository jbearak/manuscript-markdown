import { describe, expect, it } from 'bun:test';
import { growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { contrastRatio, MermaidError } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';
import { MAX_TREEMAP_NODES, parseTreemap, type TreemapNode } from './treemap-parse';
import { layoutTreemap, renderTreemap, type PlacedNode } from './treemap-render';

const T = THEME.treemap;
const parse = (body: string, frontMatter?: string) => parseTreemap('treemap-beta\n' + body, 1, frontMatter);
const scene = (body: string, frontMatter?: string) => renderTreemap(parse(body, frontMatter));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const text = (s: Scene, line: string) => texts(s).find(t => t.lines.join(' ') === line);
/** A node as names and values, for comparing trees */
const shape = (n: TreemapNode): unknown => n.children ? { [n.name]: n.children.map(shape) } : { [n.name]: n.value };

const BASIC = '"Category A"\n    "Item A1": 10\n    "Item A2": 20\n"Category B"\n    "Item B1": 15\n    "Item B2": 25';
const HIERARCHY = '"Products"\n    "Electronics"\n        "Phones": 50\n        "Computers": 30\n        "Accessories": 20\n    "Clothing"\n        "Men\'s": 40\n        "Women\'s": 40';

describe('treemaps: reading', () => {
  it('nests sections and leaves by their indentation, as the docs\' syntax example has them', () => {
    const chart = parse('"Section 1"\n    "Leaf 1.1": 12\n    "Section 1.2"\n      "Leaf 1.2.1": 12\n"Section 2"\n    "Leaf 2.1": 20\n    "Leaf 2.2": 25');
    expect(chart.nodes.map(shape)).toEqual([
      { 'Section 1': [{ 'Leaf 1.1': 12 }, { 'Section 1.2': [{ 'Leaf 1.2.1': 12 }] }] },
      { 'Section 2': [{ 'Leaf 2.1': 20 }, { 'Leaf 2.2': 25 }] },
    ]);
    expect(chart.title).toBeUndefined();
  });

  it('reads `treemap` as well, tabs as indentation, and a line indented less as a sibling of what is above it at that depth', () => {
    const chart = parseTreemap('treemap\n"A"\n\t"a1": 1\n\t"B"\n\t\t"b1": 2\n\t"a2": 3\n"C": 4');
    expect(chart.nodes.map(shape)).toEqual([{ A: [{ a1: 1 }, { B: [{ b1: 2 }] }, { a2: 3 }] }, { C: 4 }]);
    // A row under a leaf belongs to the leaf's section, as Mermaid builds the tree
    expect(parse('"A"\n  "a": 1\n    "b": 2').nodes.map(shape)).toEqual([{ A: [{ a: 1 }, { b: 2 }] }]);
  });

  it('reads a title, accessibility lines, comments, blank lines, single quotes, a comma and spaces around the separator', () => {
    const chart = parse('title Budget  2025 %% a note\naccTitle: Budget\naccDescr: Where it goes\naccDescr {\n  over two\n  lines\n}\n%% a comment\n%%{init: {"theme": "dark"}}%%\n\n\'Ops\'\n    "Pay" : 1,200.5\n    "Kit",30   %% trailing\n    "Rent" :7');
    expect(chart.title).toBe('Budget  2025');
    expect(chart.nodes.map(shape)).toEqual([{ Ops: [{ Pay: 1200.5 }, { Kit: 30 }, { Rent: 7 }] }]);
  });

  it('reads classDef and :::, on sections and leaves, a classDef after its use and one written twice', () => {
    const chart = parse('"Section 1":::hot\n    "Leaf 1.1": 12:::cool\n    "Leaf 1.2": 3:::nothing\nclassDef hot fill:red,color:blue,stroke:#FFD600;\nclassDef cool fill:#f96\n  classDef cool stroke-width:2px; %% merged');
    const [section] = chart.nodes;
    expect(section.style).toEqual({ fill: '#ff0000', color: '#0000ff', stroke: '#ffd600' });
    expect(section.children![0].style).toEqual({ fill: '#ff9966', strokeWidth: 2 });
    // A class never defined adds nothing
    expect(section.children![1].style).toEqual({});
  });

  it('reads entity codes and line breaks in a name as one line of text', () => {
    expect(parse('"A #amp; B<br>C": 1').nodes[0].name).toBe('A & B C');
    expect(parse('"": 1').nodes[0].name).toBe('');
  });

  it('reads the settings that change the drawing from the front matter, and its title where the chart has none', () => {
    const fm = 'title: From front matter\nconfig:\n  theme: forest\n  treemap:\n    padding: 4\n    diagramPadding: 20\n    showValues: false\n    nodeWidth: 50\n    nodeHeight: 30\n    valueFormat: \'$0,0\'';
    const chart = parse('"A": 1', fm);
    expect(chart).toMatchObject({ title: 'From front matter', padding: 4, diagramPadding: 20, showValues: false, nodeWidth: 50, nodeHeight: 30, valueFormat: '$0,0' });
    expect(parse('title Own\n"A": 1', fm).title).toBe('Own');
    // Mermaid's defaults where none is given, or one can't be read
    expect(parse('"A": 1', 'config:\n  treemap:\n    padding: lots\n    showValues: maybe')).toMatchObject({ padding: 10, diagramPadding: 8, showValues: true, nodeWidth: 100, nodeHeight: 40, valueFormat: ',' });
  });

  it('reads a valueFormat that YAML reads as a number or a boolean as none, as Mermaid does', () => {
    const fm = (v: string) => 'config:\n  treemap:\n    valueFormat: ' + v;
    expect(parse('"A": 1', fm('1000000')).valueFormat).toBe(',');
    expect(parse('"A": 1', fm('1000000000000')).valueFormat).toBe(',');
    expect(parse('"A": 1', fm('true')).valueFormat).toBe(',');
    expect(parse('"A": 1', fm('.5e3')).valueFormat).toBe(',');
    // Quoted, it's a specifier, its width capped where it's written
    expect(parse('"A": 1', fm("'1000000'")).valueFormat).toBe('1000000');
    expect(parse('"A": 1', fm('.1f')).valueFormat).toBe('.1f');
    const r = renderMermaid('---\n' + fm("'1000000000000'") + '\n---\ntreemap-beta\n"A": 1');
    expect(r.ok).toBe(true);
  });

  it('reads its settings from an init directive or flow-style front matter too, as Mermaid does', () => {
    const chart = (src: string) => parseTreemap(src.slice(src.indexOf('treemap-beta')), 1, /^---\n([\s\S]*?)\n---/.exec(src)?.[1], src);
    const body = 'treemap-beta\n"A": 1';
    const want = { padding: 4, showValues: false, valueFormat: '$0,0' };
    expect(chart('---\nconfig: {treemap: {padding: 4, showValues: false, valueFormat: \'$0,0\'}}\n---\n' + body)).toMatchObject(want);
    expect(chart('%%{init: {"treemap": {"padding": 4, "showValues": false, "valueFormat": "$0,0"}}}%%\n' + body)).toMatchObject(want);
    // A directive's setting wins over the front matter's, and a number in
    // one is no valueFormat, as in YAML
    expect(chart('---\nconfig:\n  treemap:\n    padding: 9\n    valueFormat: \'.1f\'\n---\n%%{init: {"treemap": {"padding": 4, "valueFormat": 5}}}%%\n' + body)).toMatchObject({ padding: 4, valueFormat: ',' });
    expect(chart('---\nconfig: {treemap: {valueFormat: 1000}}\n---\n' + body).valueFormat).toBe(',');
    expect(chart('---\nconfig: {treemap: {valueFormat: "1000"}}\n---\n' + body).valueFormat).toBe('1000');
    // Drawn so through renderMermaid too
    const drawn = renderMermaid('%%{init: {"treemap": {"showValues": false}}}%%\n' + body);
    const plain = renderMermaid(body);
    expect(drawn.ok && plain.ok && drawn.diagram.svg !== plain.diagram.svg).toBe(true);
  });

  it('reads showValues as Mermaid does: hidden only by a boolean false', () => {
    const chart = (src: string) => parseTreemap(src.slice(src.indexOf('treemap-beta')), 1, /^---\n([\s\S]*?)\n---/.exec(src)?.[1], src);
    const body = 'treemap-beta\n"A": 1234';
    expect(chart('---\nconfig:\n  treemap:\n    showValues: False\n---\n' + body).showValues).toBe(false);
    expect(chart('---\nconfig:\n  treemap:\n    showValues: FALSE\n---\n' + body).showValues).toBe(false);
    expect(chart('---\nconfig:\n  treemap:\n    showValues: "false"\n---\n' + body).showValues).toBe(true);
    expect(chart('%%{init: {"treemap": {"showValues": "false"}}}%%\n' + body).showValues).toBe(true);
    expect(chart('%%{init: {"treemap": {"showValues": false}}}%%\n' + body).showValues).toBe(false);
  });

  it('drops a front-matter setting a lone directive makes null, as Mermaid merges them', () => {
    const chart = (src: string) => parseTreemap(src.slice(src.indexOf('treemap-beta')), 1, /^---\n([\s\S]*?)\n---/.exec(src)?.[1], src);
    const fm = '---\nconfig:\n  treemap:\n    valueFormat: .1f\n---\n';
    const body = 'treemap-beta\n"A": 1234';
    expect(chart(fm + '%%{init: {"treemap": {"valueFormat": null}}}%%\n' + body).valueFormat).toBe(',');
    // Several directives skip a null, as Mermaid's assignWithDepth does
    expect(chart(fm + '%%{init: {"treemap": {"valueFormat": null}}}%%\n%%{init: {}}%%\n' + body).valueFormat).toBe('.1f');
  });

  it('drops a directive over lines after a leaf, as Mermaid does before parsing', () => {
    const r = renderMermaid('treemap-beta\n"A": 1234 %%{init: {\n"treemap": {"showValues": false}\n}}%%\n"B": 1');
    expect(r.ok).toBe(true);
    expect(parseTreemap('treemap-beta\n"A": 1234 %%{init: {\n"treemap": {"showValues": false}\n}}%%\n"B": 1').nodes.map(n => n.name)).toEqual(['A', 'B']);
    // Errors still counted from the source's own lines
    expect(error('treemap-beta\n"A": 1 %%{init: {\n}}%%\n"B" x')).toBe('Unexpected "x" (line 4)');
  });

  it('refuses values whose total is too large to lay out, rather than drawing an infinite picture', () => {
    expect(error('treemap-beta\n"A": 1' + '0'.repeat(306))).toBe('The treemap\'s values are too large to draw');
  });

  it('reads long styles and names, and cuts long section names short, in linear time', () => {
    const growth = (make: (n: number) => string, run: (src: string) => void) => {
      const time = (n: number) => {
        const src = make(n);
        let best = Infinity;
        for (let k = 0; k < 3; k++) {
          const t = performance.now();
          run(src);
          best = Math.min(best, performance.now() - t);
        }
        return best;
      };
      return growthOverSixteenfold(time, 1000);
    };
    // Within the 50,000 characters a diagram may have
    for (const [make, run] of [
      [(n: number) => 'treemap-beta\nclassDef red fill:red,' + ','.repeat(n) + '\n"A": 1:::red', (src: string) => parseTreemap(src)],
      [(n: number) => 'treemap-beta\nclassDef red fill:red' + ' '.repeat(n) + 'x\n"A": 1:::red', (src: string) => parseTreemap(src)],
      [(n: number) => 'treemap-beta\n"A' + ' '.repeat(n) + 'B": 1', (src: string) => parseTreemap(src)],
      [(n: number) => 'treemap-beta\n"' + 'A'.repeat(n) + '"\n  "B": 1', (src: string) => renderTreemap(parseTreemap(src))],
    ] as const) {
      expect(growth(make, run)).toBeLessThan(GROWTH_LIMIT);
    }
  }, 60000);

  it('refuses an accDescr { with no closing }, on its line', () => {
    expect(error('treemap-beta\n"A"\n  "R&D": 10\naccDescr {\n  "Sales": 7')).toBe('accDescr { has no closing } (line 4)');
  });

  it('refuses what Mermaid\'s grammar has no place for, on its line', () => {
    expect(error('treemap-beta\n"A"\n  "b": x')).toBe('Expected a number after "b": (line 3)');
    expect(error('treemap-beta\n"A"\n  "b": -1')).toBe('Expected a number after "b": (line 3)');
    expect(error('treemap-beta\n"A"\n  "b": .')).toBe('"b" has a value that isn\'t a number, "." (line 3)');
    expect(error('treemap-beta\n"A"\n  b: 1')).toBe('Unexpected "b: 1" (line 3)');
    expect(error('treemap-beta\n"A"\n  "b: 1')).toBe('Unexpected ""b: 1" (line 3)');
    expect(error('treemap-beta\n"A" 5')).toBe('Unexpected "5" (line 2)');
    expect(error('treemap-beta\n"A": 5 6')).toBe('Unexpected "6" (line 2)');
    expect(error('treemap-beta\n"A":::')).toBe('Expected a class name after ::: (line 2)');
    expect(error('treemap-beta\nclassDef\n"A": 1')).toBe('Expected a class name after classDef (line 2)');
    expect(error('treemap-betax\n"A": 1')).toBe('Unexpected "x" (line 1)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\ntreemap-beta\n  "a": nope')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a treemap with nothing in it, or nothing above 0, and refuses too many nodes', () => {
    expect(renderMermaid('treemap-beta\ntitle Nothing yet')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(renderMermaid('treemap-beta\n"A"\n  "b": 0')).toEqual({ ok: false, error: 'Empty diagram' });
    const many = Array.from({ length: MAX_TREEMAP_NODES + 1 }, (_, i) => '  "n' + i + '": 1').join('\n');
    expect(error('treemap-beta\n' + many)).toBe('Too many sections and leaves to draw (at most ' + MAX_TREEMAP_NODES + ') (line ' + (MAX_TREEMAP_NODES + 2) + ')');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('"a"', "'b'", ':', ': ', ',', ':::', 'hot', '1', '2.5', '1,000', '.', '-3', 'title x', 'accTitle: t', 'accDescr {', '}', 'classDef hot fill:red', 'classDef', '%%', '\n', '\n  ', '\n\t', ' ', '"');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseTreemap('treemap-beta\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('treemap-beta\n' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

/** The placed nodes of a chart, laid out as it's drawn */
const placed = (body: string, frontMatter?: string) => layoutTreemap(parse(body, frontMatter));
const area = (p: PlacedNode) => (p.x1 - p.x0) * (p.y1 - p.y0);
const overlaps = (a: PlacedNode, b: PlacedNode) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe('treemaps: layout', () => {
  it('gives each leaf an area in proportion to its value, larger first', () => {
    const { nodes } = placed('"S"\n  "a": 10\n  "b": 40\n  "c": 20\n  "d": 30');
    const leaves = nodes.filter(p => !p.node.children);
    expect(leaves.map(p => p.node.name)).toEqual(['b', 'd', 'c', 'a']);
    const total = leaves.reduce((s, p) => s + area(p), 0);
    // Rounded to whole pixels, as Mermaid's are
    for (const p of leaves) expect(area(p) / total).toBeCloseTo(p.node.value! / 100, 1);
    for (const p of nodes) for (const v of [p.x0, p.y0, p.x1, p.y1]) expect(Number.isInteger(v)).toBe(true);
  });

  it('keeps siblings apart by the padding, and children inside their section, below its header band', () => {
    for (const padding of [10, 3]) {
      const { nodes } = placed(HIERARCHY, 'config:\n  treemap:\n    padding: ' + padding);
      for (const p of nodes) {
        const parent = p.parent;
        if (parent && parent.depth > 0) {
          expect(p.x0).toBeGreaterThanOrEqual(parent.x0 + T.sectionPad);
          expect(p.x1).toBeLessThanOrEqual(parent.x1 - T.sectionPad);
          expect(p.y0).toBeGreaterThanOrEqual(parent.y0 + T.headerHeight + T.sectionPad);
          expect(p.y1).toBeLessThanOrEqual(parent.y1 - T.sectionPad);
        }
        for (const q of nodes) {
          if (q === p || q.parent !== p.parent) continue;
          expect(overlaps(p, q)).toBe(false);
          // At least the padding between them, give or take rounding
          const gap = Math.max(q.x0 - p.x1, p.x0 - q.x1, q.y0 - p.y1, p.y0 - q.y1);
          expect(gap).toBeGreaterThanOrEqual(padding - 1);
        }
      }
    }
  });

  it('lays out on Mermaid\'s canvas, nodeWidth by nodeHeight tens of px, scaled to fit a 6.5-inch column', () => {
    const wide = renderTreemap(parse(BASIC));
    expect(wide.width).toBeLessThanOrEqual(T.fitWidth + 2 * 8 + 1);
    const ratio = (s: Scene) => s.width / s.height;
    const tall = renderTreemap(parse(BASIC, 'config:\n  treemap:\n    nodeWidth: 50\n    nodeHeight: 50'));
    expect(ratio(tall)).toBeLessThan(ratio(wide));
    expect(tall.width).toBeLessThan(wide.width);
  });
});

describe('treemaps: drawing', () => {
  it('refuses values whose total is too small to lay out, rather than drawing an infinite picture', () => {
    const tiny = '0.' + '0'.repeat(310) + '1';
    expect(error('treemap-beta\n"A": ' + tiny + '\n"B": ' + tiny)).toBe('The treemap\'s values are too small to draw');
    // Zero is still drawn as nothing
    expect(error('treemap-beta\n"A": 0')).not.toMatch(/too small/);
  });

  it('lays out tiny values beside ordinary ones with every box finite', () => {
    const tiny = '0.' + '0'.repeat(310) + '1';
    for (const body of [
      '"A": 1\n"S"\n  "t1": ' + tiny + '\n  "t2": ' + tiny,
      '"S"\n  "big": 1\n  "small": ' + tiny,
      '"A": 1\n"B": ' + tiny,
    ]) {
      const layout = layoutTreemap(parse(body));
      for (const p of layout.nodes) for (const v of [p.x0, p.y0, p.x1, p.y1]) expect(Number.isFinite(v)).toBe(true);
      expect(Number.isFinite(layout.width) && Number.isFinite(layout.height)).toBe(true);
      expect(renderMermaid('treemap-beta\n' + body).ok).toBe(true);
    }
  });

  it('keeps a section\'s leaves inside it where its header leaves no room below', () => {
    const chart = parse('"S"\n  "L": 1', 'config:\n  treemap:\n    nodeHeight: 6');
    const { nodes } = layoutTreemap(chart);
    const section = nodes.find(p => p.node.name === 'S')!, leaf = nodes.find(p => p.node.name === 'L')!;
    expect(leaf.y0 >= section.y0 && leaf.y1 <= section.y1 && leaf.x0 >= section.x0 && leaf.x1 <= section.x1).toBe(true);
  });

  it('breaks a title word wider than the map rather than widening the picture', () => {
    const plain = layoutTreemap(parse('"A": 1'));
    const long = layoutTreemap(parse('title https://example.org/' + 'a'.repeat(300) + '\n"A": 1'));
    expect(long.width).toBe(plain.width);
    expect(long.titleLines.length).toBeGreaterThan(1);
    // With no padding round the map too, the title's margin within it
    for (const title of ['x'.repeat(200), 'word '.repeat(60)]) {
      const fm = 'config:\n  treemap:\n    diagramPadding: 0';
      const bare = layoutTreemap(parse('"A": 1', fm)), titled = layoutTreemap(parse('title ' + title + '\n"A": 1', fm));
      expect(titled.width).toBe(bare.width);
    }
  });

  it('draws each section with its name at the left of its header band and its total at the right', () => {
    const s = scene(BASIC);
    const { nodes, dx, dy, scale } = layoutTreemap(parse(BASIC));
    for (const name of ['Category A', 'Category B']) {
      const p = nodes.find(n => n.node.name === name)!;
      const label = text(s, name)!;
      expect(label.bold).toBe(true);
      expect(label.anchor).toBe('start');
      expect(label.x).toBeGreaterThan(dx + p.x0 * scale);
      expect(label.y - label.size / 2).toBeGreaterThan(dy + p.y0 * scale);
      expect(label.y + label.size / 2).toBeLessThan(dy + (p.y0 + T.headerHeight) * scale);
      const value = text(s, name === 'Category A' ? '30' : '40')!;
      expect(value.anchor).toBe('end');
      expect(value.italic).toBe(true);
      expect(Math.abs(value.y - label.y)).toBeLessThan(1);
    }
  });

  it('keeps a section\'s header band tall enough for its name, its rows below it, however far the canvas is scaled', () => {
    const body = '"Shipping"\n  "Freight": 250\n  "Parcels"\n    "Local": 30\n    "Abroad": 20\n"Other": 40';
    for (const [w, h] of [[300, 40], [500, 40], [300, 80], [100, 40]]) {
      const fm = 'config:\n  treemap:\n    nodeWidth: ' + w + '\n    nodeHeight: ' + h;
      const s = scene(body, fm);
      const { nodes, dx, dy, scale } = layoutTreemap(parse(body, fm));
      for (const p of nodes.filter(n => n.children.length)) {
        const top = dy + p.y0 * scale, bottom = dy + p.y1 * scale;
        const label = texts(s).filter(t => t.bold && t.anchor === 'start' && Math.abs(t.x - (dx + (p.x0 + T.sectionLabelX) * scale)) < 0.01 && t.y > top && t.y < bottom)
          .sort((a, b) => a.y - b.y)[0];
        if (p.node.name === 'Shipping') expect(label, w + 'x' + h).toBeDefined();
        if (!label) continue;
        for (const c of p.children) expect(label.y + label.size / 2, w + 'x' + h + ' ' + p.node.name).toBeLessThanOrEqual(dy + c.y0 * scale);
      }
    }
  });

  it('labels each leaf with its name and value, centered, fitted to its box', () => {
    const s = scene(HIERARCHY);
    for (const [name, value] of [['Phones', '50'], ['Computers', '30'], ["Men's", '40']]) {
      const label = text(s, name)!, val = text(s, value)!;
      expect(label.anchor).toBe('middle');
      expect(val.y).toBeGreaterThan(label.y);
      expect(val.size).toBeLessThan(label.size);
    }
    // No leaf's text is wider or taller than its box
    const { nodes, dx, dy, scale } = layoutTreemap(parse(HIERARCHY));
    for (const p of nodes.filter(n => !n.node.children)) {
      const [x0, y0, x1, y1] = [dx + p.x0 * scale, dy + p.y0 * scale, dx + p.x1 * scale, dy + p.y1 * scale];
      for (const t of texts(s).filter(t => t.anchor === 'middle' && Math.abs(t.x - (x0 + x1) / 2) < 0.01 && t.y > y0 && t.y < y1)) {
        expect(textWidth(t.lines[0], t.size, t.bold)).toBeLessThanOrEqual(x1 - x0);
        expect(t.y - t.size / 2).toBeGreaterThanOrEqual(y0);
        expect(t.y + t.size / 2).toBeLessThanOrEqual(y1);
      }
    }
  });

  it('shrinks a long leaf name to fit, and leaves the name out of a box too small for it', () => {
    const s = scene('"S"\n  "A very long leaf name that will not fit at the largest size": 50\n  "other": 50\n  "tiny": 0.2');
    const long = texts(s).find(t => t.lines[0].startsWith('A very long'));
    expect(long).toBeDefined();
    expect(long!.size).toBeLessThan(T.leafFontSize);
    expect(text(s, 'tiny')).toBeUndefined();
  });

  it('gives sections the palette\'s colors in turn, the larger first, a section of a name used before its color, and leaves their section\'s', () => {
    const { nodes } = layoutTreemap(parse(BASIC));
    // Category B (40) is larger, so it comes first
    expect(nodes.find(n => n.node.name === 'Category B')!.color).toBe(THEME.categorical[0]);
    expect(nodes.find(n => n.node.name === 'Category A')!.color).toBe(THEME.categorical[1]);
    for (const p of nodes.filter(n => !n.node.children)) expect(p.color).toBe(p.parent!.color);
    const twice = layoutTreemap(parse('"X"\n  "Same"\n    "a": 1\n"Same"\n  "b": 2'));
    const same = twice.nodes.filter(n => n.node.name === 'Same');
    expect(same).toHaveLength(2);
    expect(same[0].color).toBe(same[1].color);
  });

  it('writes each label in a color legible on its box, or the class\'s color', () => {
    const s = scene(HIERARCHY + '\n"Lots"\n' + THEME.categorical.map((_, i) => '  "S' + i + '"\n    "l' + i + '": ' + (i + 1)).join('\n'));
    const fills = rects(s).map(r => r.paint.fill!);
    for (const t of texts(s)) {
      // On the box most nearly behind it: the last drawn that holds its middle
      const behind = rects(s).filter(r => t.x >= r.x - 0.01 && t.x <= r.x + r.w + 0.01 && t.y >= r.y && t.y <= r.y + r.h).pop();
      if (!behind) continue;
      expect(contrastRatio(behind.paint.fill!, t.color), t.lines[0] + ' on ' + behind.paint.fill).toBeGreaterThanOrEqual(4.5);
    }
    expect(fills.length).toBeGreaterThan(0);
    const styled = scene('"S"\n  "a": 1:::blue\nclassDef blue color:#0000ff');
    expect(text(styled, 'a')!.color).toBe('#0000ff');
  });

  it('draws a class\'s fill, stroke and stroke width over the palette\'s', () => {
    const plain = scene('"S"\n  "a": 1\n  "b": 2');
    const styled = scene('"S":::sec\n  "a": 1:::leaf\n  "b": 2\nclassDef leaf fill:#ff0000,stroke:#00ff00,stroke-width:5px\nclassDef sec fill:#0000ff');
    const leafA = (s: Scene) => rects(s)[rects(s).length - 1];
    expect(leafA(styled).paint.fill).not.toBe(leafA(plain).paint.fill);
    // Its stroke width in px of Mermaid's canvas, scaled with the boxes
    expect(leafA(styled).paint).toMatchObject({ stroke: '#00ff00', strokeWidth: 5 * T.fitWidth / 1000 });
    // Its dashes too, with the outline
    const dashed = scene('"S"\n  "a": 1:::dash\nclassDef dash stroke-dasharray:10 5');
    expect(leafA(dashed).paint.dash).toEqual([10 * T.fitWidth / 1000, 5 * T.fitWidth / 1000]);
    // Tinted, as Mermaid draws a leaf at 30% over its section and a section at 60%
    expect(leafA(styled).paint.fill).toMatch(/^#[0-9a-f]{6}$/);
    const section = (s: Scene) => rects(s)[0];
    expect(section(styled).paint.fill).not.toBe(section(plain).paint.fill);
  });

  it('draws a class\'s fill with its alpha, as well as the leaf\'s opacity, over what is behind it', () => {
    const fill = (spec: string) => rects(scene('"hot": 1:::hot\nclassDef hot fill:' + spec + ';'))[0].paint.fill;
    expect(fill('#ff000033')).toBe('#fff0f0');
    expect(fill('rgba(255, 0, 0, 0.2)')).toBe('#fff0f0');
    expect(fill('#f003')).toBe('#fff0f0');
    // Its commas escaped, as Mermaid writes them in a classDef
    expect(fill('rgba(255\\, 0\\, 0\\, 0.2)')).toBe('#fff0f0');
    expect(fill('#ff0000')).toBe('#ffb3b3');
    // A later fill, its alpha with it, over an earlier one
    expect(rects(scene('"hot": 1:::hot\nclassDef hot fill:#ff000033\nclassDef hot fill:#ff0000'))[0].paint.fill).toBe('#ffb3b3');
  });

  it('lays out on Mermaid\'s canvas with its paddings, then scales the picture, so a small leaf keeps its tile', () => {
    const { nodes, scale } = layoutTreemap(parse('"Budget"\n  "Payroll": 98500\n  "Supplies": 1500'));
    const supplies = nodes.find(n => n.node.name === 'Supplies')!;
    // d3's tile at Mermaid's 1000 by 400
    expect([supplies.x1 - supplies.x0, supplies.y1 - supplies.y0]).toEqual([5, 310]);
    expect(scale).toBeCloseTo(T.fitWidth / 1000, 6);
    expect(rects(scene('"Budget"\n  "Payroll": 98500\n  "Supplies": 1500'))).toHaveLength(3);
  });

  it('draws every section and leaf with a value above 0, as a hairline at least', () => {
    // A leaf too small to round to a pixel, and a section the padding closes up
    expect(rects(scene('"S"\n  "big": 1000000\n  "tiny": 0.001'))).toHaveLength(3);
    expect(rects(scene('"Big": 1000000\n"S"\n  "a": 0.001\n  "b": 0.002'))).toHaveLength(4);
    const leaf = fc.integer({ min: 1, max: 1_000_000 });
    fc.assert(fc.property(fc.array(fc.array(leaf, { minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 5 }), groups => {
      const body = groups.map((g, i) => '"S' + i + '"\n' + g.map((v, j) => '  "l' + j + '": ' + v).join('\n')).join('\n');
      const drawn = rects(scene(body));
      expect(drawn).toHaveLength(groups.length + groups.flat().length);
      for (const r of drawn) expect(Math.min(r.w, r.h)).toBeGreaterThan(0);
    }), { numRuns: 100 });
  });

  it('formats values with valueFormat, and hides them with showValues: false', () => {
    const budget = '"Budget"\n  "Salaries": 700000\n  "Supplies": 100000';
    expect(text(scene(budget, 'config:\n  treemap:\n    valueFormat: \'$0,0\''), '$800,000')).toBeDefined();
    expect(text(scene(budget, 'config:\n  treemap:\n    valueFormat: "$,.2f"'), '$700,000.00')).toBeDefined();
    expect(text(scene('"Share"\n  "A": 0.35\n  "B": 0.65', 'config:\n  treemap:\n    valueFormat: \'$.1%\''), '$35.0%')).toBeDefined();
    // The default groups thousands; one d3 can't read falls back to it, as Mermaid's does
    expect(text(scene(budget), '700,000')).toBeDefined();
    expect(text(scene(budget, 'config:\n  treemap:\n    valueFormat: nonsense'), '700,000')).toBeDefined();
    const hidden = scene(budget, 'config:\n  treemap:\n    showValues: false');
    expect(texts(hidden).map(t => t.lines[0]).sort()).toEqual(['Budget', 'Salaries', 'Supplies']);
  });

  it('puts the title above and keeps diagramPadding round the treemap', () => {
    const s = scene('title Where the money goes\n' + BASIC);
    const title = text(s, 'Where the money goes')!;
    const { nodes, dy, scale } = layoutTreemap(parse('title Where the money goes\n' + BASIC));
    const top = Math.min(...nodes.filter(n => n.depth === 1).map(n => n.y0)) * scale + dy;
    expect(title.y).toBeLessThan(s.height / 2);
    expect(top).toBeGreaterThanOrEqual(title.y + T.titleLineHeight / 2 + T.titleGap);
    expect(rects(s).every(r => r.y >= top)).toBe(true);
    const padded = scene(BASIC, 'config:\n  treemap:\n    diagramPadding: 50');
    const near = scene(BASIC);
    expect(padded.width - near.width).toBeCloseTo(2 * (50 - 8), 0);
    const first = (s: Scene) => rects(s)[0];
    expect(first(padded).x).toBeCloseTo(50, 0);
  });

  it('draws leaves at the top level, outside any section, in a plain color', () => {
    const s = scene('"Alone": 3\n"S"\n  "a": 1');
    const { nodes } = layoutTreemap(parse('"Alone": 3\n"S"\n  "a": 1'));
    expect(nodes.find(n => n.node.name === 'Alone')!.color).toBe(T.plainColor);
    expect(text(s, 'Alone')).toBeDefined();
    expectInside(s);
  });

  it('keeps every shape and label inside the picture, and draws alike each time, with a PNG', () => {
    for (const body of [BASIC, HIERARCHY, 'title A title much wider than the treemap itself would be at its narrowest\n"A": 1', '"S"\n' + Array.from({ length: 40 }, (_, i) => '  "leaf ' + i + '": ' + (i % 7 + 1)).join('\n')]) {
      expectInside(scene(body));
      expectInside(scene(body, 'config:\n  treemap:\n    nodeWidth: 30\n    nodeHeight: 60\n    diagramPadding: 0'));
    }
    const src = 'treemap-beta\ntitle Pets\n' + BASIC;
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('treemap');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\ntreemap-beta\n' + BASIC + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});

/** Every shape and text of `s` within its picture */
function expectInside(s: Scene) {
  const inside = (x: number, y: number) => {
    expect(x).toBeGreaterThanOrEqual(-0.01);
    expect(y).toBeGreaterThanOrEqual(-0.01);
    expect(x).toBeLessThanOrEqual(s.width + 0.01);
    expect(y).toBeLessThanOrEqual(s.height + 0.01);
  };
  for (const x of s.shapes) {
    if (x.kind === 'rect') {
      const half = x.paint.stroke && x.paint.stroke !== 'none' ? (x.paint.strokeWidth ?? 1) / 2 : 0;
      inside(x.x - half, x.y - half);
      inside(x.x + x.w + half, x.y + x.h + half);
    } else if (x.kind === 'text') {
      const w = Math.max(...x.lines.map(l => textWidth(l, x.size, x.bold)));
      const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
      inside(left, x.y - x.lines.length * x.lineHeight / 2);
      inside(left + w, x.y + x.lines.length * x.lineHeight / 2);
    }
  }
}
