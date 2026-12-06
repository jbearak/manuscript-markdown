import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { contrastRatio, legibleText, MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_SLICES, parsePie } from './pie-parse';
import { renderPie } from './pie-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const P = THEME.pie;
const parse = (body: string) => parsePie('pie' + body);
const scene = (body: string) => renderPie(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Path = Extract<Shape, { kind: 'path' }>;
type Text = Extract<Shape, { kind: 'text' }>;
const slices = (s: Scene) => s.shapes.filter((x): x is Path => x.kind === 'path');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const ring = (s: Scene) => s.shapes.find((x): x is Extract<Shape, { kind: 'ellipse' }> => x.kind === 'ellipse')!;
const points = (d: string) => {
  const n = d.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
  return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]] as const);
};
/** A point's angle, clockwise from 12 o'clock, around the circle's center */
const angleOf = (s: Scene, [x, y]: readonly [number, number]) => {
  const c = ring(s);
  const a = Math.atan2(x - c.cx, -(y - c.cy));
  return a < -1e-6 ? a + 2 * Math.PI : Math.max(0, a);
};

describe('pie charts: reading', () => {
  it('reads each slice in order, with decimals, a title on the header line and showData', () => {
    const chart = parsePie('pie showData title Key elements in Product X\n  "Calcium" : 42.96\n  "Potassium" : 50.05\n  "Iron" :  5');
    expect(chart).toEqual({
      title: 'Key elements in Product X', showData: true,
      slices: [{ label: 'Calcium', value: 42.96 }, { label: 'Potassium', value: 50.05 }, { label: 'Iron', value: 5 }],
    });
  });

  it('reads a title on its own line, accessibility lines, comments and single quotes', () => {
    const chart = parse('\n  %% a comment\n  title  Pets   adopted %% trailing\n  accTitle: Pets\n  accDescr: Most are dogs\n  accDescr {\n    on two\n    lines\n  }\n  \'Dogs\' : 386 %% most\n\n  "Cats": 85\n');
    expect(chart.title).toBe('Pets adopted');
    expect(chart.showData).toBe(false);
    expect(chart.slices).toEqual([{ label: 'Dogs', value: 386 }, { label: 'Cats', value: 85 }]);
  });

  it('reads escapes and entity codes in a label', () => {
    expect(parse('\n  "Say \\"hi\\"" : 1\n  "A #amp; B" : 2').slices.map(s => s.label)).toEqual(['Say "hi"', 'A & B']);
  });

  it('keeps a repeated label\'s first value, and a zero, as Mermaid does', () => {
    expect(parse('\n  "a" : 1\n  "b" : 0\n  "a" : 5').slices).toEqual([{ label: 'a', value: 1 }, { label: 'b', value: 0 }]);
    // Labels that are an object's own names are labels too
    expect(parse('\n  "__proto__" : 1\n  "constructor" : 2').slices.map(s => s.label)).toEqual(['__proto__', 'constructor']);
    // Labels told apart as written, though drawn alike
    expect(parse('\n  "A<br>B" : 3\n  "A B" : 2').slices).toEqual([{ label: 'A B', value: 3 }, { label: 'A B', value: 2 }]);
  });

  it('refuses a negative value, and a number Mermaid doesn\'t read, on its line', () => {
    expect(error('pie\n  "dogs" : 3\n  "cats" : -60.67')).toBe('"cats" has a negative value, -60.67; a slice\'s value must be 0 or more (line 3)');
    for (const bad of ['1.', '.5', '1e3', '007', '+1', '1.2.3', 'x']) {
      expect(error('pie\n  "a" : ' + bad), bad).toMatch(/\(line 2\)$/);
    }
  });

  it('refuses what Mermaid\'s grammar has no place for, on its line', () => {
    expect(error('pie\n  "a" : 1 "b" : 2')).toBe('Unexpected ""b" : 2" (line 2)');
    expect(error('pie\n  a : 1')).toBe('Unexpected "a : 1" (line 2)');
    expect(error('pie\n  "a" 1')).toBe('Expected a colon and a value after "a" (line 2)');
    expect(error('pie\n  "a" :')).toBe('Expected a value after "a" : (line 2)');
    expect(error('pie\n  "a : 1')).toBe('Unexpected ""a : 1" (line 2)');
    // showData only on the header line, and keywords as whole words
    expect(error('pie\n  showData\n  "a" : 1')).toBe('Unexpected "showData" (line 2)');
    expect(error('pie showDatas\n  "a" : 1')).toBe('Unexpected "showDatas" (line 1)');
    expect(error('pie;\n  "a" : 1')).toBe('Unexpected "pie;" (line 1)');
    expect(error('pieChart\n  "a" : 1')).toBe('Unknown diagram type: pieChart');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\npie\n  "a" : -1')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a pie with no slices, and refuses too many', () => {
    expect(renderMermaid('pie title Nothing yet')).toEqual({ ok: false, error: 'Empty diagram' });
    const many = Array.from({ length: MAX_SLICES + 1 }, (_, i) => '  "s' + i + '" : 1').join('\n');
    expect(error('pie\n' + many)).toBe('Too many slices to draw (at most ' + MAX_SLICES + ') (line ' + (MAX_SLICES + 2) + ')');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('"a"', "'b'", ':', ' : ', '1', '-2', '3.5', '.', 'title x', 'accTitle: t', 'accDescr {', '}', 'showData', 'pie', '%%', '%%{init: {}}%%', '\n', ' ', '\\', '"');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parsePie('pie' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('pie' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

describe('pie charts: drawing', () => {
  it('draws each slice clockwise from 12 o\'clock in the order written, its share of the circle', () => {
    const s = scene('\n  "a" : 50\n  "b" : 25\n  "c" : 25');
    const [a, b, c] = slices(s).map(p => points(p.d));
    const { cx, cy } = ring(s);
    // Each from the center, out to where the one before it ended
    for (const p of [a, b, c]) expect(p[0]).toEqual([cx, cy]);
    expect(angleOf(s, a[1])).toBeCloseTo(0, 2);
    expect(angleOf(s, b[1])).toBeCloseTo(Math.PI, 2);
    expect(angleOf(s, c[1])).toBeCloseTo(1.5 * Math.PI, 2);
    expect(angleOf(s, c[c.length - 1])).toBeCloseTo(0, 2);
    // Arcs as cubic Béziers, which the PNG and PDF drawers read
    for (const p of slices(s)) expect(p.d).toMatch(/^M[\d. -]+L[\d. -]+(C[\d. -]+)+Z$/);
  });

  it('labels each slice with its percentage, three quarters of the way out on its middle', () => {
    const s = scene('\n  "a" : 2\n  "b" : 1');
    const labels = texts(s).filter(t => /%$/.test(t.lines[0]));
    expect(labels.map(t => t.lines[0])).toEqual(['67%', '33%']);
    const { cx, cy, rx } = ring(s);
    const radius = rx - P.ringWidth / 2;
    for (const [t, mid] of [[labels[0], (2 / 3) * Math.PI], [labels[1], (5 / 3) * Math.PI]] as const) {
      expect(Math.hypot(t.x - cx, t.y - cy)).toBeCloseTo(radius * P.textPosition, 1);
      expect(angleOf(s, [t.x, t.y])).toBeCloseTo(mid, 2);
    }
  });

  it('draws a slice under 1% in the legend only, the others filling the circle', () => {
    const s = scene('\n  "big" : 995\n  "tiny" : 5\n  "none" : 0');
    expect(slices(s)).toHaveLength(1);
    // A whole circle: no line in from the center
    expect(slices(s)[0].d).not.toContain('L');
    const legend = texts(s).map(t => t.lines[0]);
    expect(legend).toEqual(expect.arrayContaining(['big', 'tiny', 'none']));
    expect(legend.filter(l => /%$/.test(l))).toEqual(['100%']);
    const two = scene('\n  "a" : 980\n  "b" : 10\n  "c" : 10');
    expect(slices(two)).toHaveLength(3);
    expect(texts(two).map(t => t.lines[0]).filter(l => /%$/.test(l))).toEqual(['98%', '1%', '1%']);
    // Exactly 1% each, though their sum in floating point is a little over 30
    const hundred = scene(Array.from({ length: 100 }, (_, i) => '\n  "s' + i + '" : 0.3').join(''));
    expect(slices(hundred)).toHaveLength(100);
  });

  it('draws one slice as a whole circle', () => {
    const s = scene('\n  "all" : 7');
    const d = slices(s)[0].d;
    expect(d).not.toContain('L');
    const pts = points(d);
    const { cx, cy, rx } = ring(s);
    for (const p of [pts[0], pts[pts.length - 1]]) expect(Math.hypot(p[0] - cx, p[1] - cy)).toBeCloseTo(rx - P.ringWidth / 2, 1);
  });

  it('draws a legend of every slice, in the slice\'s color, with values where showData', () => {
    const s = renderPie(parsePie('pie showData\n  "Dogs" : 386\n  "Cats" : 85.5\n  "Rats" : 0'));
    expect(texts(s).map(t => t.lines[0])).toEqual(expect.arrayContaining(['Dogs [386]', 'Cats [85.5]', 'Rats [0]']));
    const squares = s.shapes.filter(x => x.kind === 'rect' && x.w === P.legendSquare);
    expect(squares.map(x => x.paint.fill)).toEqual(THEME.categorical.slice(0, 3));
    expect(slices(s).map(x => x.paint.fill)).toEqual(THEME.categorical.slice(0, 2));
  });

  it('colors slices in the palette\'s order, by their place in the source, starting over past its end', () => {
    const n = THEME.categorical.length + 2;
    const s = scene('\n' + Array.from({ length: n }, (_, i) => '  "s' + i + '" : 1').join('\n'));
    expect(slices(s).map(x => x.paint.fill)).toEqual(Array.from({ length: n }, (_, i) => THEME.categorical[i % THEME.categorical.length]));
    // A dropped slice keeps its color in the legend, and the next its own
    const dropped = scene('\n  "a" : 1000\n  "b" : 1\n  "c" : 1000');
    expect(slices(dropped).map(x => x.paint.fill)).toEqual([THEME.categorical[0], THEME.categorical[2]]);
  });

  it('writes a slice\'s percentage in a color legible on it', () => {
    const s = scene('\n' + THEME.categorical.map((_, i) => '  "s' + i + '" : 1').join('\n'));
    const labels = texts(s).filter(t => /%$/.test(t.lines[0]));
    expect(labels).toHaveLength(THEME.categorical.length);
    labels.forEach((t, i) => expect(contrastRatio(THEME.categorical[i], t.color), t.color).toBeGreaterThanOrEqual(4.5));
    expect(legibleText('#ffff00', '#1b2430', '#ffffff')).toBe('#1b2430');
    expect(legibleText('#000080', '#1b2430', '#ffffff')).toBe('#ffffff');
  });

  it('puts the title above the circle and the legend right of it, inside the picture', () => {
    const s = scene(' title A rather long title that is wider than the pie and its legend together\n  "a" : 1\n  "b" : 2');
    const title = texts(s).find(t => t.bold)!;
    const { cx, cy, rx } = ring(s);
    expect(title.x).toBeCloseTo(cx, 5);
    expect(title.y + P.titleLineHeight / 2).toBeLessThanOrEqual(cy - rx);
    const legend = texts(s).filter(t => !t.bold && !/%$/.test(t.lines[0]));
    for (const t of legend) expect(t.x).toBeGreaterThan(cx + rx);
    expectInside(s);
  });

  it('makes room for a legend taller than the circle', () => {
    const s = scene('\n' + Array.from({ length: 30 }, (_, i) => '  "s' + i + '" : 1').join('\n'));
    expect(s.height).toBeGreaterThan(30 * P.legendRow);
    expectInside(s);
  });

  it('draws alike each time, and draws its PNG', () => {
    const src = 'pie showData title Pets\n  "Dogs" : 386\n  "Cats" : 85\n  "Rats" : 15';
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('pie chart');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\npie title Pets\n  "Dogs" : 386\n  "Cats" : 85\n```\n\nAfter.\n';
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
    // A curve's ends, not its handles, which lie outside it
    if (x.kind === 'path') for (const seg of x.d.split(/(?=[MLC])/)) { const p = points(seg); inside(...p[p.length - 1]); }
    else if (x.kind === 'ellipse') { inside(x.cx - x.rx, x.cy - x.ry); inside(x.cx + x.rx, x.cy + x.ry); }
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'text') {
      const w = Math.max(...x.lines.map(l => textWidth(l, x.size, x.bold)));
      const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
      inside(left, x.y - x.lines.length * x.lineHeight / 2);
      inside(left + w, x.y + x.lines.length * x.lineHeight / 2);
    }
  }
}
