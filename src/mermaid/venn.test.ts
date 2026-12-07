import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { colorAlpha, contrastRatio, darken, MermaidError, composite } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';
import { circleOverlap, intersectionArea, layoutVenn, type Circle } from './venn-layout';
import { MAX_AREAS, MAX_SETS, MAX_TEXTS, parseVenn } from './venn-parse';
import { renderVenn } from './venn-render';

const V = THEME.venn;
const parse = (body: string) => parseVenn('venn-beta\n' + body);
const scene = (body: string) => renderVenn(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Text = Extract<Shape, { kind: 'text' }>;
type Path = Extract<Shape, { kind: 'path' }>;
/** The circles' outlines, in the order drawn */
const outlines = (s: Scene) => s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === 'none');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const text = (s: Scene, line: string) => texts(s).find(t => t.lines.join(' ') === line)!;
const inCircle = (p: { x: number; y: number }, c: Ellipse, slack = 0) => Math.hypot(p.x - c.cx, p.y - c.cy) < c.rx + slack;
const circleOf = (s: Scene, i: number): Circle => { const c = outlines(s)[i]; return { x: c.cx, y: c.cy, radius: c.rx }; };
/** A text's box: its lines' widest width and their height */
const box = (t: Text) => {
  const w = Math.max(...t.lines.map(l => textWidth(l, t.size, t.bold)));
  const h = t.lines.length * t.lineHeight;
  const x0 = t.anchor === 'middle' ? t.x - w / 2 : t.anchor === 'end' ? t.x - w : t.x;
  return { x0, y0: t.y - h / 2, x1: x0 + w, y1: t.y + h / 2 };
};
/** The longest a hostile diagram may take to draw with its PNG: some
 *  eight times the slowest of them takes on a laptop (0.7 s) */
const BOUND_MS = 6000;
const numbers = (d: string) => d.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);

describe('Venn diagrams: reading', () => {
  it('reads sets and unions, with labels, sizes and Mermaid\'s default sizes', () => {
    const chart = parse('  title foo bar\n  set A["Alpha"]:20\n  set B[Beta]\n  set C : 30\n  union B,A["AB"]:5.3\n  union C,A,B');
    expect(chart.title).toBe('foo bar');
    expect(chart.areas).toEqual([
      { sets: ['A'], size: 20, label: 'Alpha' },
      { sets: ['B'], size: 10, label: 'Beta' },
      { sets: ['C'], size: 30 },
      { sets: ['A', 'B'], size: 5.3, label: 'AB' },
      // 10 over the square of its count
      { sets: ['A', 'B', 'C'], size: 10 / 9 },
    ]);
    expect(parse('  set A\n  set B\n  union A,B').areas[2].size).toBe(2.5);
    // Names may hold any character but a quote and a line break
    const odd = scene('  set "A|B"\n  set A\n  set B\n  union A,B["both"]\n  union "A|B",A');
    expect(texts(odd).map(t => t.lines.join(' '))).toEqual(['A|B', 'A', 'B', 'both']);
  });

  it('reads quoted names, keywords in any case and several statements on a line', () => {
    const chart = parse('  SET "Foo Bar"\n  Set Buz Union "Foo Bar",Buz["x"]\n  set Settings %% a set named Settings\n  %% a comment\n');
    expect(chart.areas.map(a => a.sets)).toEqual([['Foo Bar'], ['Buz'], ['Buz', 'Foo Bar'], ['Settings']]);
    expect(chart.areas[2].label).toBe('x');
  });

  it('reads text nodes indented under a set or union, and those naming theirs', () => {
    const chart = parse('  set A["Frontend"]\n    text A1["React"]\n    text "A 2"\n    text 3\n  set B\n  union A,B["Shared"]\n    text AB1["OpenAPI"]\ntext A,B X["Both"]\ntext B Y\ntext A "Z"["zed"]');
    expect(chart.texts).toEqual([
      { sets: ['A'], id: 'A1', label: 'React' },
      { sets: ['A'], id: 'A 2' },
      { sets: ['A'], id: '3' },
      { sets: ['A', 'B'], id: 'AB1', label: 'OpenAPI' },
      { sets: ['A', 'B'], id: 'X', label: 'Both' },
      { sets: ['B'], id: 'Y' },
      { sets: ['A'], id: 'Z', label: 'zed' },
    ]);
  });

  it('ends a set\'s indented text at a line of anything else, as Mermaid does', () => {
    // After a style line, an indented text must name its set
    expect(error('venn-beta\n  set A\n  style A fill:#f00\n    text A1')).toBe('Unexpected end of the diagram after "A1" (line 4)');
    expect(parse('  set A\n  style A fill:#f00\n    text A A1').texts).toEqual([{ sets: ['A'], id: 'A1' }]);
    // A comment or a blank line doesn't end it
    expect(parse('  set A\n\n  %% note\n    text A1').texts).toEqual([{ sets: ['A'], id: 'A1' }]);
  });

  it('reads style statements, merging those for the same names', () => {
    const chart = parse('  set A\n  set B\n  union A,B\n  style A fill:#ff6b6b, color:#333\n  style B,A fill:rgba(255, 0, 128, 0.5), stroke-width: 4px\n  style A stroke:"navy", fill-opacity:0.5\n  style A1 color:red');
    expect(chart.styles.get('A')).toEqual({ fill: '#ff6b6b', color: '#333333', stroke: '#000080', fillOpacity: 0.5 });
    expect(chart.styles.get('A\nB')).toEqual({ fill: '#ff0080', fillAlpha: 0.5, strokeWidth: 4 });
    expect(chart.styles.get('A1')).toEqual({ color: '#ff0000' });
  });

  it('takes the front matter\'s title where the diagram has none', () => {
    const r = renderMermaid('---\ntitle: From the front matter\n---\nvenn-beta\n  set A');
    expect(r.ok && r.diagram.svg).toContain('>From the front matter</text>');
    expect(parseVenn('venn-beta\n  title Own\n  set A', 1, 'title: Other').title).toBe('Own');
    expect(parseVenn('venn-beta\n  set A', 1, 'title: "Quoted # one"').title).toBe('Quoted # one');
    expect(parseVenn('venn-beta\n  set A', 1, 'config:\n  title: nested').title).toBeUndefined();
  });

  it('keeps a title\'s text as written, to a # or ;', () => {
    expect(parse('  title "Team overlap"\n  set A').title).toBe('"Team overlap"');
    expect(error('venn-beta\n  title a; b\n  set A')).toBe('Unexpected ";" (line 2)');
  });

  it('refuses what Mermaid\'s grammar refuses, on its line', () => {
    expect(error('venn-beta\n  set A,B')).toBe('Unexpected "," (line 2)');
    expect(error('venn-beta\n  set A\n  union A')).toBe('A union needs two sets or more (line 3)');
    expect(error('venn-beta\n  set Foo\n  union Foo,Buz')).toBe('The union names "Buz", which no set line before it defines (line 3)');
    expect(error('venn-beta\n  set A\n  union A,A')).toBe('The union names "A" twice (line 3)');
    expect(error('venn-beta\n  set A:-1')).toBe('"A" has a negative size, -1 (line 2)');
    expect(error('venn-beta\n  set A\n  accTitle: x')).toBe('Unexpected "accTitle" (line 3)');
    // Unindented, a text names its set
    expect(error('venn-beta\nset A\ntext A1["x"]')).toBe('Unexpected "["x"]" (line 3)');
    expect(error('venn-beta\n  set A\n  style A fill')).toBe('Expected a colon after "fill" (line 3)');
    expect(error('venn-beta\n  set Café')).toBe('Unexpected "é" (line 2)');
    expect(error('venn-beta\n  set A\n  set')).toBe('Unexpected end of the diagram after "set" (line 3)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nvenn-beta\n  set A,B')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a diagram with no sets, and refuses too many', () => {
    expect(renderMermaid('venn-beta\n  title Nothing yet')).toEqual({ ok: false, error: 'Empty diagram' });
    const sets = Array.from({ length: MAX_SETS + 1 }, (_, i) => '  set S' + i).join('\n');
    expect(error('venn-beta\n' + sets)).toBe('Too many sets to draw (at most ' + MAX_SETS + ') (line ' + (MAX_SETS + 2) + ')');
    expect(error('venn-beta\n' + manyUnions(MAX_AREAS + 1))).toMatch(/^Too many sets and unions to draw \(at most \d+\)/);
    // One written again replaces the first, and counts once
    expect(parse('  set A\n  set B\n' + Array.from({ length: MAX_AREAS }, (_, i) => '  union A,B:' + i).join('\n')).areas).toHaveLength(3);
    const notes = Array.from({ length: MAX_TEXTS + 1 }, (_, i) => '    text t' + i).join('\n');
    expect(error('venn-beta\n  set A\n' + notes)).toMatch(/^Too many text nodes to draw/);
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('set', 'union', 'text', 'style', 'title x', ' A', ' B', '"Q R"', ',', ':', '3', '-1', '["l"]', '[m]', '#f00', 'fill', 'rgb(1,2,3)', '%%', '\n', '\n  ', ' ', '"', '[', ']', ';');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseVenn('venn-beta\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('venn-beta\n' + body)).not.toThrow();
      }
    }), { numRuns: 300 });
  });
});

describe('Venn diagrams: layout', () => {
  it('sizes circles by their sets and overlaps them by their union\'s size', () => {
    const s = scene('  set A:20\n  set B:12\n  union A,B:3');
    const [a, b] = [circleOf(s, 0), circleOf(s, 1)];
    expect(a.radius / b.radius).toBeCloseTo(Math.sqrt(20 / 12), 3);
    const overlap = circleOverlap(a.radius, b.radius, Math.hypot(a.x - b.x, a.y - b.y));
    expect(overlap / (Math.PI * a.radius * a.radius)).toBeCloseTo(3 / 20, 2);
    // The larger on the left, the other right of it, as venn.js turns them
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.5);
    expect(a.x).toBeLessThan(b.x);
  });

  it('keeps sets with no union apart, and draws one inside another where their union is the smaller', () => {
    const apart = scene('  set A\n  set B\n  set C');
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const [a, b] = [circleOf(apart, i), circleOf(apart, j)];
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.radius + b.radius - 0.01);
    }
    const inside = scene('  set A:20\n  set B:5\n  union A,B:5');
    const [a, b] = [circleOf(inside, 0), circleOf(inside, 1)];
    expect(Math.hypot(a.x - b.x, a.y - b.y) + b.radius).toBeLessThanOrEqual(a.radius + 0.01);
  });

  it('overlaps each pair of a union of three, and labels its middle inside all three', () => {
    const s = scene('  set Desirable\n  set Feasible\n  set Viable\n  union Desirable,Feasible,Viable["Innovation"]');
    const c = [0, 1, 2].map(i => outlines(s)[i]);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      expect(Math.hypot(c[i].cx - c[j].cx, c[i].cy - c[j].cy)).toBeLessThan(c[i].rx + c[j].rx - 1);
    }
    const label = text(s, 'Innovation');
    for (const circle of c) expect(inCircle(label, circle)).toBe(true);
  });

  it('labels a set in its own part, and a union in its overlap', () => {
    const s = scene('  set A["Alpha"]\n  set B["Beta"]\n  union A,B["AB"]');
    const [a, b] = outlines(s);
    const alpha = text(s, 'Alpha'), beta = text(s, 'Beta'), ab = text(s, 'AB');
    expect(inCircle(alpha, a) && !inCircle(alpha, b)).toBe(true);
    expect(inCircle(beta, b) && !inCircle(beta, a)).toBe(true);
    expect(inCircle(ab, a) && inCircle(ab, b)).toBe(true);
    // A set's name where it has no label; a union's nothing
    const plain = scene('  set A\n  set B\n  union A,B');
    expect(texts(plain).map(t => t.lines.join(' '))).toEqual(['A', 'B']);
  });

  it('drops a set of size 0, and the unions and text nodes in it, as venn.js does', () => {
    const s = scene('  set A\n  set B:0\n  union A,B["AB"]\n    text n1');
    expect(outlines(s)).toHaveLength(1);
    expect(texts(s).map(t => t.lines.join(' '))).toEqual(['A']);
    expect(renderMermaid('venn-beta\n  set A:0')).toEqual({ ok: false, error: 'Empty diagram' });
  });

  it('lays out the same each time', () => {
    const areas = [{ sets: ['A'], size: 10 }, { sets: ['B'], size: 8 }, { sets: ['C'], size: 6 }, { sets: ['D'], size: 5 }, { sets: ['A', 'B'], size: 2 }, { sets: ['B', 'C'], size: 1 }, { sets: ['C', 'D'], size: 1 }];
    expect(layoutVenn(areas, 600, 300, 10)).toEqual(layoutVenn(areas, 600, 300, 10));
  });

  it('outlines where three circles meet, two of them one circle, only where all three overlap', () => {
    const s = scene('  set A\n  set B\n  set C\n  union A,B:10\n  union A,C:2.5\n  union B,C:2.5');
    const [a, b, c] = [0, 1, 2].map(i => circleOf(s, i));
    const lens = circleOverlap(a.radius, c.radius, Math.hypot(a.x - c.x, a.y - c.y));
    expect(lens).toBeGreaterThan(1);
    expect(intersectionArea([a, b, c]).area).toBeCloseTo(lens, 3);
    const [ca, cb, cc] = THEME.categorical;
    const three = composite(cc, V.fillOpacity, composite(cb, V.fillOpacity, composite(ca, V.fillOpacity)));
    const path = s.shapes.find((x): x is Path => x.kind === 'path' && x.paint.fill === three)!;
    const n = numbers(path.d);
    // Each curve's end inside both A and C
    for (let i = 0; i < n.length; i += 2) {
      if (i !== 0 && (i - 2) % 6 !== 4) continue;
      const p = { x: n[i], y: n[i + 1] };
      expect(inCircle(p, outlines(s)[0], 0.5) && inCircle(p, outlines(s)[2], 0.5)).toBe(true);
    }
  });

  it('measures the area where circles overlap, and outlines it', () => {
    const circles: Circle[] = [{ x: 0, y: 0, radius: 10 }, { x: 12, y: 0, radius: 8 }, { x: 6, y: 9, radius: 9 }];
    const stats = intersectionArea(circles);
    // Against a count of grid points inside all three
    let inside = 0;
    for (let x = -10; x <= 20; x += 0.05) for (let y = -10; y <= 18; y += 0.05) {
      if (circles.every(c => Math.hypot(x - c.x, y - c.y) < c.radius)) inside++;
    }
    expect(stats.area).toBeCloseTo(inside * 0.0025, 0);
    expect(stats.arcs.length).toBe(3);
    expect(intersectionArea([circles[0], { x: 30, y: 0, radius: 5 }]).area).toBe(0);
    expect(intersectionArea([circles[0], { x: 1, y: 0, radius: 2 }]).area).toBeCloseTo(4 * Math.PI, 6);
  });
});

describe('Venn diagrams: drawing', () => {
  it('draws each set in the palette\'s colors, a light tint inside its colored outline', () => {
    const s = scene('  set A\n  set B\n  set C');
    expect(outlines(s).map(c => c.paint.stroke)).toEqual(THEME.categorical.slice(0, 3));
    const tints = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill !== 'none');
    expect(tints.map(t => t.paint.fill)).toEqual(THEME.categorical.slice(0, 3).map(c => composite(c, V.fillOpacity)));
    // Labels in each set's color, darkened, as Mermaid's are
    expect(['A', 'B', 'C'].map(l => text(s, l).color)).toEqual(THEME.categorical.slice(0, 3).map(c => darken(c, V.labelDarken)));
    for (const t of texts(s)) expect(contrastRatio(t.color, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('fills an overlap with its sets\' tints laid one over another, and draws outlines over every fill', () => {
    const s = scene('  set A\n  set B\n  union A,B');
    const fills = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(fills).toHaveLength(1);
    const [ca, cb] = THEME.categorical;
    expect(fills[0].paint.fill).toBe(composite(cb, V.fillOpacity, composite(ca, V.fillOpacity)));
    expect(fills[0].d).toMatch(/^M[\d. -]+(C[\d. -]+)+Z$/);
    const lastFill = Math.max(...s.shapes.map((x, i) => (x.kind === 'path' || (x.kind === 'ellipse' && x.paint.fill !== 'none')) ? i : -1));
    const firstOutline = s.shapes.findIndex(x => x.kind === 'ellipse' && x.paint.fill === 'none');
    expect(firstOutline).toBeGreaterThan(lastFill);
  });

  it('outlines an overlap where its path\'s corners are the circles\' crossings', () => {
    const s = scene('  set A\n  set B\n  union A,B');
    const [a, b] = [circleOf(s, 0), circleOf(s, 1)];
    const d = s.shapes.find((x): x is Path => x.kind === 'path')!.d;
    const n = numbers(d);
    // Every curve's end on one circle or the other, and two of them, apart,
    // on both: the crossings
    const offA = (p: { x: number; y: number }) => Math.abs(Math.hypot(p.x - a.x, p.y - a.y) - a.radius);
    const offB = (p: { x: number; y: number }) => Math.abs(Math.hypot(p.x - b.x, p.y - b.y) - b.radius);
    const crossings: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < n.length; i += 2) {
      if (i === 0 || (i - 2) % 6 === 4) {
        const p = { x: n[i], y: n[i + 1] };
        expect(Math.min(offA(p), offB(p))).toBeLessThan(0.05);
        if (Math.max(offA(p), offB(p)) < 0.05) crossings.push(p);
      }
    }
    expect(Math.max(...crossings.map(p => Math.hypot(p.x - crossings[0].x, p.y - crossings[0].y)))).toBeGreaterThan(1);
  });

  it('draws a set\'s and a union\'s style, and a text node\'s color', () => {
    const s = scene('  set A["Alpha"]:20\n    text A1["React"]\n  set B:12\n  union A,B["AB"]:3\n  style A fill:#ff6b6b, stroke:#333, stroke-width:4, fill-opacity:0.5\n  style A,B color:#123456, fill:#ffe0a0\n  style A1 color:red\n  style B fill:none');
    const [a, b] = outlines(s);
    expect(a.paint).toEqual({ fill: 'none', stroke: '#333333', strokeWidth: 4 });
    expect(b.paint.stroke).toBe(THEME.categorical[1]);
    const tints = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill !== 'none');
    expect(tints.map(t => t.paint.fill)).toEqual([composite('#ff6b6b', 0.5)]);
    // A union's fill is solid, as Mermaid draws it
    expect(s.shapes.some(x => x.kind === 'path' && x.paint.fill === '#ffe0a0')).toBe(true);
    expect(text(s, 'AB').color).toBe('#123456');
    expect(text(s, 'React').color).toBe('#ff0000');
    expect(text(s, 'Alpha').color).toBe(darken('#ff6b6b', V.labelDarken));
  });

  it('lays a union\'s see-through fill over the paint drawn under it, in the order drawn', () => {
    // B is drawn first, A over it: their overlap shows A's red
    let s = scene('  set B\n  set A\n  union A,B\n  style B fill:#0000ff, fill-opacity:1\n  style A fill:#ff0000, fill-opacity:1\n  style A,B fill:#00000080');
    let paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths[paths.length - 1].paint.fill).toBe(composite('#000000', 128 / 255, '#ff0000'));
    // A, B and C are one circle, and only C has a fill: A∩B shows C's blue
    s = scene('  set A:10\n  set B:10\n  set C:10\n  union A,B:10\n  union A,C:10\n  union B,C:10\n  union A,B,C:10\n  style A fill:none\n  style B fill:none\n  style C fill:#0000ff, fill-opacity:1\n  style A,B fill:#ff000080');
    paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths[paths.length - 1].paint.fill).toBe(composite('#ff0000', 128 / 255, '#0000ff'));
    // C crosses A∩B, and is drawn over it: where it does, A∩B shows C's
    // paint under the union's fill
    s = scene('  set A:10\n  set B:10\n  set C:10\n  union A,B:5\n  union A,C:2\n  union B,C:2\n  style A fill:none\n  style B fill:none\n  style C fill:#0000ff, fill-opacity:1\n  style A,B fill:#ff000080');
    paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths.map(x => x.paint.fill)).toContain(composite('#ff0000', 128 / 255, '#0000ff'));
    // An earlier union's fill is paint under a later one too
    s = scene('  set A:10\n  set B:10\n  set C:10\n  union A,B:10\n  union A,C:10\n  union B,C:10\n  union A,B,C:10\n  style A fill:none\n  style B fill:none\n  style C fill:none\n  style A,B fill:#0000ff\n  style B,C fill:#ff000080');
    paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths[paths.length - 1].paint.fill).toBe(composite('#ff0000', 128 / 255, '#0000ff'));
    // Three opaque circles as one, under two see-through unions: the
    // second is over the first, over blue, however many layers came before
    s = scene('  set A:10\n  set B:10\n  set C:10\n  union A,B:10\n  union A,C:10\n  union B,C:10\n  union A,B,C:10\n' + ['A', 'B', 'C'].map(x => '  style ' + x + ' fill:#0000ff, fill-opacity:1').join('\n') + '\n  style A,B fill:#0000ff80\n  style B,C fill:#ff000080');
    paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths[paths.length - 1].paint.fill).toBe(composite('#ff0000', 128 / 255, '#0000ff'));
    // Over unfilled circles, it's over white
    s = scene('  set A\n  set B\n  union A,B\n  style A fill:none\n  style B fill:none\n  style A,B fill:#ff000080');
    paths = s.shapes.filter((x): x is Path => x.kind === 'path');
    expect(paths.map(x => x.paint.fill)).toEqual([composite('#ff0000', 128 / 255)]);
  });

  it('fills a styled pair that a union of three implies', () => {
    const s = scene('  set A\n  set B\n  set C\n  union A,B,C\n  style A,B fill:#ff0000');
    expect(s.shapes.some(x => x.kind === 'path' && x.paint.fill === '#ff0000')).toBe(true);
  });

  it('keeps the transparency of a fill written with percentages', () => {
    expect(colorAlpha('rgb(100% 0% 0% / 25%)')).toBe(0.25);
    expect(colorAlpha('rgba(50%, 25%, 100%, 0.4)')).toBe(0.4);
    expect(colorAlpha('rgb(50% 25% 100%)')).toBe(1);
    expect(parse('  set A\n  style A fill:"rgb(100% 0% 0% / 25%)"').styles.get('A')).toEqual({ fill: '#ff0000', fillAlpha: 0.25 });
  });

  it('draws a fill\'s own transparency, times its fill-opacity', () => {
    const s = scene('  set A\n  set B\n  style A fill:rgba(255,0,0,0)\n  style B fill:#ff000080, fill-opacity:0.5');
    const tints = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill !== 'none');
    expect(tints.map(t => t.paint.fill)).toEqual([composite('#ff0000', 128 / 255 * 0.5)]);
    expect(outlines(s).map(o => o.paint.stroke)).toEqual(['#ff0000', '#ff0000']);
  });

  it('keeps a fill whose covering overlap is past the budget, and isn\'t drawn', () => {
    const names = Array.from({ length: 10 }, (_, i) => 'S' + i);
    const s = scene(names.map(n => '  set ' + n).concat(names.flatMap((a, i) => names.slice(i + 1).map(b => '  union ' + a + ',' + b + ':8'))).join('\n')
      + '\n  set X\n  set Y:11\n  union X,Y:10\n  style X fill:#ffff00, fill-opacity:1\n  style Y fill:none');
    // X lies inside Y: the X∩Y overlap would cover X's fill, but the
    // overlaps of the ten use up the budget before it
    const x = outlines(s)[10];
    const fills = s.shapes.filter(f => f.kind !== 'text' && f.paint.fill === '#ffff00');
    // X's own tint, and not the X∩Y path that has its color
    expect(fills.map(f => f.kind === 'ellipse' ? [f.cx, f.cy, f.rx] : f.kind)).toEqual([[x.cx, x.cy, x.rx]]);
  });

  it('draws a part a later one covers whole only once', () => {
    const s = scene('  set A\n  set B\n  set C\n  union A,B:10\n  union A,C:2.5\n  union B,C:2.5');
    // A and B are one circle: A∩B is all of it, and A∩C, B∩C and A∩B∩C one lens
    expect(s.shapes.filter(x => x.kind === 'path')).toHaveLength(2);
  });

  it('breaks a text node\'s word too long for its cell, so it keeps clear of the next', () => {
    const s = scene('  set A:20\n    text A1["Supercalifragilisticexpialidocious"]\n    text A2["Antidisestablishmentarianism"]');
    const [a1, a2] = texts(s).filter(t => t.lines.join('').length > 20).map(box);
    expect(a1.x1).toBeLessThanOrEqual(a2.x0);
  });

  it('sets out many text nodes in a small part in as many columns as their letters fit', () => {
    const s = scene('  set A:1\n' + Array.from({ length: 100 }, (_, i) => '    text A' + i + '["W"]').join('\n') + '\n  set B:400');
    const ws = texts(s).filter(t => t.lines.join('') === 'W');
    expect(ws).toHaveLength(100);
    for (const a of ws) for (const b of ws) {
      if (a === b || Math.abs(a.y - b.y) > 0.01) continue;
      const [p, q] = [box(a), box(b)];
      expect(p.x1 <= q.x0 || q.x1 <= p.x0).toBe(true);
    }
  });

  it('places text nodes in their part, below its label, apart from each other', () => {
    const s = scene('  set A["Frontend"]:20\n    text A1["React"]\n    text A2["Design Systems"]\n    text A3["CSS"]\n  set B["Backend"]:12\n    text B1["API"]\n  union A,B["Shared"]:3\n    text AB1["OpenAPI"]');
    const [a, b] = outlines(s);
    for (const name of ['React', 'Design Systems', 'CSS']) {
      const t = text(s, name);
      expect(inCircle(t, a) && !inCircle(t, b)).toBe(true);
      expect(t.y).toBeGreaterThan(text(s, 'Frontend').y);
    }
    expect(inCircle(text(s, 'API'), b) && !inCircle(text(s, 'API'), a)).toBe(true);
    expect(inCircle(text(s, 'OpenAPI'), a) && inCircle(text(s, 'OpenAPI'), b)).toBe(true);
    const boxes = texts(s).map(box);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const p = boxes[i], q = boxes[j];
      const overlap = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 0.5 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.5;
      expect(overlap, texts(s)[i].lines + ' / ' + texts(s)[j].lines).toBe(false);
    }
    expectInside(s);
  });

  it('puts the title above the circles, and everything inside a picture no wider than the column', () => {
    const s = scene('  title What makes a good feature\n  set Desirable\n  set Feasible\n  set Viable\n  union Desirable,Feasible["Buildable"]\n  union Feasible,Viable["Sustainable"]\n  union Desirable,Viable["Marketable"]\n  union Desirable,Feasible,Viable["Ship it"]');
    const title = texts(s).find(t => t.bold)!;
    expect(title.lines).toEqual(['What makes a good feature']);
    expect(title.x).toBeCloseTo(s.width / 2, 5);
    for (const c of outlines(s)) expect(title.y + V.titleLineHeight / 2).toBeLessThanOrEqual(c.cy - c.ry);
    expect(s.width).toBeLessThanOrEqual(V.width);
    expectInside(s);
  });

  it('lays out disjoint groups side by side, inside the picture', () => {
    const s = scene('  set A\n  set B\n  union A,B\n  set C:4\n  set D:30');
    expect(outlines(s)).toHaveLength(4);
    expectInside(s);
  });

  it('draws alike each time, and draws its PNG', () => {
    const src = 'venn-beta\n  title Overlap\n  set A["Alpha"]:20\n  set B["Beta"]:12\n  union A,B["AB"]:3';
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('Venn diagram');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('draws the most sets and unions it reads in good time, PNG and all', () => {
    const names = Array.from({ length: MAX_SETS }, (_, i) => 'S' + i);
    // All in one place; and each overlapping each other a little, on a ring
    const together = names.map(n => '  set ' + n).concat(names.flatMap((a, i) => names.slice(i + 1).map(b => '  union ' + a + ',' + b + ':10')));
    const ring = names.map(n => '  set ' + n).concat(names.flatMap((a, i) => names.slice(i + 1).map(b => '  union ' + a + ',' + b + ':6')));
    for (const source of [manyUnions(MAX_AREAS), together.join('\n'), ring.join('\n')]) {
      const start = performance.now();
      const r = renderMermaid('venn-beta\n' + source);
      expect(r.ok).toBe(true);
      if (r.ok) sceneToPng(r.diagram.scene);
      expect(performance.now() - start).toBeLessThan(BOUND_MS);
    }
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nventt\n```\n'.replace('ventt', 'venn-beta\n  set A\n  set B\n  union A,B["AB"]') + '\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});

/** The source of the most sets, then unions of each two of them, then of
 *  three or more, `count` sets and unions in all */
function manyUnions(count: number): string {
  const names = Array.from({ length: MAX_SETS }, (_, i) => 'S' + i);
  const lines = names.map(n => '  set ' + n);
  for (let i = 0; i < MAX_SETS; i++) for (let j = i + 1; j < MAX_SETS; j++) lines.push('  union ' + names[i] + ',' + names[j] + ':1');
  for (let mask = 7; lines.length < count && mask < 1 << MAX_SETS; mask++) {
    const members = names.filter((_, i) => (mask >> i) & 1);
    if (members.length >= 3) lines.push('  union ' + members.join(',') + ':0.1');
  }
  return lines.slice(0, count).join('\n');
}

/** Every shape and text of `s` within its picture */
function expectInside(s: Scene) {
  const inside = (x: number, y: number) => {
    expect(x).toBeGreaterThanOrEqual(-0.01);
    expect(y).toBeGreaterThanOrEqual(-0.01);
    expect(x).toBeLessThanOrEqual(s.width + 0.01);
    expect(y).toBeLessThanOrEqual(s.height + 0.01);
  };
  for (const x of s.shapes) {
    if (x.kind === 'path') { const n = numbers(x.d); for (let i = 0; i < n.length; i += 2) inside(n[i], n[i + 1]); }
    else if (x.kind === 'ellipse') { inside(x.cx - x.rx, x.cy - x.ry); inside(x.cx + x.rx, x.cy + x.ry); }
    else if (x.kind === 'text') { const b = box(x); inside(b.x0, b.y0); inside(b.x1, b.y1); }
  }
}
