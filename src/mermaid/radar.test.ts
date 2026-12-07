import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError, mixColor } from './common';
import { renderMermaid } from './index';
import { MAX_AXES, MAX_CURVES, parseRadar } from './radar-parse';
import { renderRadar } from './radar-render';
import { sceneToPng } from './raster';
import { sceneToSvg, type Scene, type Shape } from './scene';
import { linesWidth } from './text-metrics';
import { THEME } from './theme';

const P = THEME.radar;
const parse = (body: string, frontMatter?: string) => parseRadar('radar-beta' + body, 1, frontMatter);
const scene = (body: string, frontMatter?: string) => renderRadar(parse(body, frontMatter));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Text = Extract<Shape, { kind: 'text' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Polygon = Extract<Shape, { kind: 'polygon' }>;
type Path = Extract<Shape, { kind: 'path' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const axisLines = (s: Scene) => s.shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === P.axisColor);
const rings = (s: Scene) => s.shapes.filter((x): x is Ellipse | Polygon => (x.kind === 'ellipse' || x.kind === 'polygon') && x.paint.stroke === P.graticuleColor);
/** The center: where the axis lines start */
const center = (s: Scene) => { const l = axisLines(s)[0]; return { x: l.x1, y: l.y1 }; };
const fillOf = (i: number) => mixColor(THEME.categorical[i], '#ffffff', 1 - P.curveOpacity);
const curveFills = (s: Scene, i: number) => s.shapes.filter(x => (x.kind === 'path' || x.kind === 'polygon') && x.paint.fill === fillOf(i) && !x.paint.stroke);
const curveOutlines = (s: Scene, i: number) => s.shapes.filter((x): x is Path | Polygon => (x.kind === 'path' || x.kind === 'polygon') && x.paint.stroke === THEME.categorical[i] && x.paint.fill === 'none');
const points = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);
/** The box text covers */
const textBox = (t: Text) => {
  const w = linesWidth(t.lines, t.size, t.bold), h = t.lines.length * t.lineHeight;
  const x0 = t.anchor === 'middle' ? t.x - w / 2 : t.anchor === 'end' ? t.x - w : t.x;
  return { x0, x1: x0 + w, y0: t.y - h / 2, y1: t.y + h / 2 };
};
const overlap = (a: { x0: number; x1: number; y0: number; y1: number }, b: { x0: number; x1: number; y0: number; y1: number }) =>
  a.x0 < b.x1 - 0.01 && b.x0 < a.x1 - 0.01 && a.y0 < b.y1 - 0.01 && b.y0 < a.y1 - 0.01;

const GRADES = '\n  axis m["Math"], s["Science"], e["English"]\n  axis h["History"], g["Geography"], a["Art"]\n  curve a["Alice"]{85, 90, 80, 70, 75, 90}\n  curve b["Bob"]{70, 75, 85, 80, 90, 85}\n  max 100\n  min 0';
const RESTAURANTS = '\n  title Restaurant Comparison\n  axis food["Food Quality"], service["Service"], price["Price"]\n  axis ambiance["Ambiance"]\n\n  curve a["Restaurant A"]{4, 3, 2, 4}\n  curve b["Restaurant B"]{3, 4, 3, 3}\n  curve c["Restaurant C"]{2, 3, 4, 2}\n  curve d["Restaurant D"]{2, 2, 4, 3}\n\n  graticule polygon\n  max 5\n';

describe('radar charts: reading', () => {
  it('reads the docs\' example: a title, axes over two lines, curves and options', () => {
    const c = parse(RESTAURANTS);
    expect(c.title).toBe('Restaurant Comparison');
    expect(c.axes).toEqual([
      { name: 'food', label: 'Food Quality' }, { name: 'service', label: 'Service' },
      { name: 'price', label: 'Price' }, { name: 'ambiance', label: 'Ambiance' },
    ]);
    expect(c.curves.map(k => [k.label, k.values])).toEqual([
      ['Restaurant A', [4, 3, 2, 4]], ['Restaurant B', [3, 4, 3, 3]], ['Restaurant C', [2, 3, 4, 2]], ['Restaurant D', [2, 2, 4, 3]],
    ]);
    expect(c.graticule).toBe('polygon');
    expect(c.max).toBe(5);
    expect(c.min).toBe(0);
    expect(c.ticks).toBe(5);
    expect(c.showLegend).toBe(true);
  });

  it('takes the title from the front matter, a title line over it', () => {
    expect(parse(GRADES, 'title: "Grades"').title).toBe('Grades');
    expect(parse('\n  title Marks\n  axis a\n', 'title: Grades').title).toBe('Marks');
    // The last title line wins; spaces run together; a comment is left off
    expect(parse('\n  title One\n  title   Two   words %% note\n  axis a').title).toBe('Two words');
  });

  it('names an axis or curve with no label by its id, and reads labels\' quotes, escapes and entity codes', () => {
    const c = parse('\n  axis my-axis, b [\'Single\'], c["Say \\"hi\\""], d["A #amp; B"]\n  curve x_1{1, 2, 3, 4}');
    expect(c.axes.map(a => a.label)).toEqual(['my-axis', 'Single', 'Say "hi"', 'A & B']);
    expect(c.curves[0].label).toBe('x_1');
  });

  it('reads several curves on a line, and values over several lines', () => {
    const c = parse('\n  axis a, b\n  curve c1{ 1, 2 }, c2{3.5,4}\n  curve c3 {\n    5,\n    6\n  }');
    expect(c.curves.map(k => k.values)).toEqual([[1, 2], [3.5, 4], [5, 6]]);
  });

  it('puts values keyed by axis in the axes\' order, with or without a colon, extra keys ignored', () => {
    const c = parse('\n  axis axis1, axis2, axis3\n  curve id4{ axis3: 30, axis1: 20, axis2 10, other 5 }\n  curve id5{\n    axis2: 1,\n    axis1: 2,\n    axis3: 3\n  }');
    expect(c.curves.map(k => k.values)).toEqual([[20, 10, 30], [2, 1, 3]]);
    // Axes given after the curve count too, as Mermaid reads them all first
    expect(parse('\n  curve c{ b: 1, a: 2 }\n  axis a, b').curves[0].values).toEqual([2, 1]);
  });

  it('refuses keyed values that miss an axis, or have no axes, naming the curve\'s line', () => {
    expect(error('radar-beta\n  axis a, b["Bee"]\n  curve c{ a: 1 }')).toBe('Curve "c" has no value for axis "Bee" (line 3)');
    expect(error('radar-beta\n  curve c{ a: 1 }')).toBe('Curve "c" is keyed by axis, but there are no axes (line 2)');
  });

  it('keeps a curve with the wrong number of values, as Mermaid does, though it isn\'t drawn', () => {
    const c = parse('\n  axis a, b, c\n  curve short{1, 2}\n  curve ok{1, 2, 3}');
    expect(c.curves.map(k => k.values)).toEqual([[1, 2], [1, 2, 3]]);
    const s = renderRadar(c);
    expect(curveOutlines(s, 0)).toEqual([]);
    expect(curveOutlines(s, 1).length).toBe(1);
    // Both in the legend
    expect(texts(s).map(t => t.lines.join(' '))).toEqual(expect.arrayContaining(['short', 'ok']));
  });

  it('reads options, several to a line, the last of each winning; ticks at most 32', () => {
    const c = parse('\n  axis a\n  showLegend false\n  ticks 3, max 50.5\n  min 10 graticule polygon\n  max 60');
    expect([c.showLegend, c.ticks, c.max, c.min, c.graticule]).toEqual([false, 3, 60, 10, 'polygon']);
    expect(parse('\n  axis a\n  ticks 100').ticks).toBe(32);
    expect(parse('\n  axis a').max).toBeUndefined();
  });

  it('reads statements on the header line, radar-beta: and its colon apart', () => {
    expect(parse(' axis a, b curve c{1, 2}').curves[0].values).toEqual([1, 2]);
    expect(parseRadar('radar-beta:\n  axis a').axes.length).toBe(1);
    expect(parseRadar('\n\nradar-beta :\n  axis a').axes.length).toBe(1);
  });

  it('keeps an empty title line from clearing the front matter\'s title, as Mermaid does', () => {
    expect(parse('\n  title\n  axis a', 'title: Grades').title).toBe('Grades');
    expect(parse('\n  title One\n  title\n  axis a', 'title: Grades').title).toBe('Grades');
    expect(parse('\n  title One\n  title\n  axis a').title).toBeUndefined();
  });

  it('drops comments, directives and accessibility lines', () => {
    const c = parse('\n  %% a comment\n  accTitle: Grades\n  accDescr: Two students\n  accDescr {\n    on two\n    lines\n  }\n  %%{init: {"theme": "dark"}}%%\n  axis a, b %% trailing\n  curve c{1, 2} %% more');
    expect(c.axes.length).toBe(2);
    expect(c.curves.length).toBe(1);
  });

  it('drops a directive as Mermaid does before reading, keeping the line break after it', () => {
    const c = parse('\n  title Grades %%{wrap}%%\n  axis a, b, c');
    expect(c.title).toBe('Grades');
    expect(c.axes.length).toBe(3);
    expect(error('radar-beta\n  axis %%{wrap}%%\n  a')).toMatch(/\(line 2\)$/);
    // One over lines keeps the lines after it numbered as written
    expect(error('radar-beta\n  %%{init: {\n  "theme": "dark"}}%%\n  axis a b')).toBe('Unexpected "b" (line 4)');
  });

  it('refuses what Mermaid\'s grammar refuses, naming the line', () => {
    expect(error('radar-beta\n  axis')).toMatch(/\(line 2\)$/);
    expect(error('radar-beta\n  axis a b')).toBe('Unexpected "b" (line 2)');
    expect(error('radar-beta\n  axis a\n  curve c')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a, b\n  curve c{1, a 2}')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a, b\n  curve c{1 2}')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a[Label]')).toMatch(/\(line 2\)$/);
    expect(error('radar-beta\n  axis a\n  max -5')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a\n  showLegend yes')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a\n  graticule square')).toMatch(/\(line 3\)$/);
    expect(error('radar-beta\n  axis a\n\n  bars 3')).toBe('Unexpected "bars 3" (line 4)');
    expect(error('radar-beta\n  axis a\n  curve c{1}\n  title')).toBe('');
    expect(error('radar-beta\n  axis a\n  title x axis b')).toBe('');
  });

  it('is a radar-beta header only, as in Mermaid 12; an empty one draws nothing', () => {
    expect(error('radar\n  axis a')).toBe('Unknown diagram type: radar');
    expect(error('radar-beta')).toBe('Empty diagram');
    expect(error('radar-beta\n  title Only a title')).toBe('Empty diagram');
    expect(renderMermaid('radar-beta\n  axis a, b, c').ok).toBe(true);
  });

  it('reads the drawing\'s config from an init directive or flow-style front matter too, as Mermaid does', () => {
    const body = 'radar-beta\n  axis a, b, c\n  curve x{1, 2, 3}';
    const drawn = (src: string) => { const r = renderMermaid(src); if (!r.ok) throw new Error(r.error); return r.diagram.scene; };
    const block = drawn('---\nconfig:\n  radar:\n    width: 400\n    curveTension: 0.1\n---\n' + body);
    expect(block).not.toEqual(drawn(body));
    expect(drawn('%%{init: {"radar": {"width": 400, "curveTension": 0.1}}}%%\n' + body)).toEqual(block);
    expect(drawn('---\nconfig: {radar: {width: 400, curveTension: 0.1}}\n---\n' + body)).toEqual(block);
    // A directive's setting wins over the front matter's
    expect(drawn('---\nconfig:\n  radar:\n    width: 250\n    curveTension: 0.1\n---\n%%{init: {"radar": {"width": 400}}}%%\n' + body)).toEqual(block);
  });

  it('reads the drawing\'s config from the front matter', () => {
    const c = parse('\n  axis a', 'config:\n  radar:\n    width: 400\n    height: 300\n    marginTop: 40\n    axisScaleFactor: 0.25\n    axisLabelFactor: 1.2\n    curveTension: 0.1\n  theme: base');
    expect(c.config).toEqual({ ...c.config, width: 400, height: 300, marginTop: 40, axisScaleFactor: 0.25, axisLabelFactor: 1.2, curveTension: 0.1 });
    // Defaults, and values out of reason clamped
    const d = parse('\n  axis a');
    expect([d.config.width, d.config.axisScaleFactor, d.config.axisLabelFactor, d.config.curveTension]).toEqual([P.width, 1, 1.05, 0.17]);
    expect(parse('\n  axis a', 'config:\n  radar:\n    width: 1e9\n    height: nope').config.width).toBe(2000);
  });

  it('has a limit on axes and curves, and numbers too large', () => {
    const axes = Array.from({ length: MAX_AXES + 1 }, (_, i) => 'a' + i).join(', ');
    expect(error('radar-beta\n  axis ' + axes)).toBe('Too many axes to draw (at most ' + MAX_AXES + ') (line 2)');
    const curves = Array.from({ length: MAX_CURVES + 1 }, (_, i) => '  curve c' + i + '{1}').join('\n');
    expect(error('radar-beta\n  axis a\n' + curves)).toBe('Too many curves to draw (at most ' + MAX_CURVES + ') (line ' + (MAX_CURVES + 3) + ')');
    expect(error('radar-beta\n  axis a\n  curve c{' + '9'.repeat(400) + '}')).toMatch(/^Value too large to draw.*\(line 3\)$/);
    // Values that fit a number but overflow once multiplied by the radius
    // draw where the radius puts them
    for (const big of ['1' + '0'.repeat(307), '9'.repeat(307), '17' + '0'.repeat(307)]) {
      const r = renderMermaid('radar-beta\n  axis a, b, c\n  curve c{' + [big, big, big].join(', ') + '}\n  max ' + big);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const s = r.diagram.scene;
      expect(Number.isFinite(s.width) && Number.isFinite(s.height)).toBe(true);
      expect(r.diagram.svg).not.toMatch(/NaN|Infinity/);
    }
    const big = '1' + '0'.repeat(307);
    const r = renderMermaid('radar-beta\n  axis a, b, c\n  curve c{' + [big, big, big].join(', ') + '}');
    expect(r.ok && r.diagram.svg).not.toMatch(/NaN|Infinity/);
  });

  it('reads many unclosed directive openings in linear time', () => {
    const time = (n: number) => {
      const t = performance.now();
      error('radar-beta\n  axis a\n' + '%%{\n'.repeat(n) + '  curve c{1}');
      return performance.now() - t;
    };
    time(1000);
    const small = time(3000), large = time(12_000);
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);

  it('reads many unclosed accDescr braces in linear time', () => {
    // The best of five, as each takes some milliseconds at most
    const time = (n: number) => {
      const src = 'radar-beta\n  axis a\n' + 'accDescr {\n'.repeat(n) + '  curve c';
      let best = Infinity;
      for (let k = 0; k < 5; k++) {
        const t = performance.now();
        // No } after any of them. The parser, not renderMermaid, which
        // keeps what it drew
        expect(() => parseRadar(src)).toThrow(MermaidError);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    // Within the 50,000 characters a diagram may have
    time(250);
    const small = time(1000), large = time(4000);
    expect(large).toBeLessThan(8 * small + 5);
  }, 30000);

  it('reads a long run of digits in linear time', () => {
    // Zeros are read one at a time, and a decimal tried from each scanned
    // the rest of the run for its point
    const time = (n: number) => {
      const t = performance.now();
      for (const src of ['radar-beta\n  axis a\n  ticks ' + '0'.repeat(n), 'radar-beta\n  axis a\n  curve c{' + '0'.repeat(n) + '}', 'radar-beta\n  axis a\n  max ' + '0'.repeat(n) + '.']) error(src);
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    // Four times the length: about four times the time where it's linear
    expect(large).toBeLessThan(8 * small + 20);
    // Read as before: a decimal, and a number that a point follows
    expect(parse('\n  axis a\n  curve c{00.5}').curves[0].values).toEqual([0.5]);
    expect(error('radar-beta\n  axis a\n  ticks 12.')).toMatch(/\(line 3\)$/);
  }, 30000);

  it('never throws anything but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('axis', 'curve', 'title', 'max', 'min', 'ticks', 'showLegend', 'graticule', 'true', 'circle', 'polygon', 'a', 'b-c', '[', ']', '{', '}', ',', ':', '1', '2.5', '"x"', '\'y\'', 'accTitle: t', 'accDescr {', '%%', '%%{init: {}}%%', '\n', ' ', '"');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const src of ['radar-beta\n' + parts.join(' '), 'radar-beta ' + noise]) {
        try {
          renderRadar(parseRadar(src));
        } catch (e) {
          if (!(e instanceof MermaidError)) throw e;
        }
        expect(typeof renderMermaid(src).ok).toBe('boolean');
      }
    }), { numRuns: 300 });
  });
});

describe('radar charts: drawing', () => {
  it('draws an axis line from the center for each axis, clockwise from 12 o\'clock', () => {
    const s = scene(GRADES);
    const lines = axisLines(s);
    expect(lines.length).toBe(6);
    const c = center(s);
    const R = Math.min(P.width, P.height) / 2;
    lines.forEach((l, i) => {
      expect(l.x1).toBeCloseTo(c.x, 6);
      expect(l.y1).toBeCloseTo(c.y, 6);
      const a = 2 * Math.PI * i / 6 - Math.PI / 2;
      expect(l.x2 - c.x).toBeCloseTo(R * Math.cos(a), 1);
      expect(l.y2 - c.y).toBeCloseTo(R * Math.sin(a), 1);
    });
  });

  it('draws circle rings, or polygon rings with a corner on each axis, one per tick', () => {
    const R = Math.min(P.width, P.height) / 2;
    const circles = rings(scene(GRADES));
    expect(circles.length).toBe(5);
    expect(circles.every(r => r.kind === 'ellipse')).toBe(true);
    expect((circles as Ellipse[]).map(r => r.rx).sort((a, b) => a - b).map(r => Math.round(r * 100) / 100))
      .toEqual([1, 2, 3, 4, 5].map(k => Math.round(R * k / 5 * 100) / 100));
    const s = scene(RESTAURANTS);
    const polys = rings(s) as Polygon[];
    expect(polys.length).toBe(5);
    const c = center(s);
    for (const p of polys) {
      expect(p.points.length).toBe(4);
      // The first corner straight up
      expect(p.points[0][0]).toBeCloseTo(c.x, 6);
      expect(p.points[0][1]).toBeLessThan(c.y);
    }
    expect(rings(scene(GRADES + '\n  ticks 3')).length).toBe(3);
    expect(rings(scene(GRADES + '\n  ticks 0')).length).toBe(0);
  });

  it('fills the rings from the outside in, each darker, as Mermaid\'s see-through rings stack', () => {
    const s = scene(GRADES);
    const fills = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && !x.paint.stroke);
    expect(fills.length).toBe(5);
    // Largest first, each next one darker
    for (let i = 1; i < fills.length; i++) {
      expect(fills[i].rx).toBeLessThan(fills[i - 1].rx);
      expect(parseInt(fills[i].paint.fill!.slice(1, 3), 16)).toBeLessThanOrEqual(parseInt(fills[i - 1].paint.fill!.slice(1, 3), 16));
    }
    expect(fills[0].paint.fill).toBe(mixColor('#ffffff', P.graticuleFill, P.graticuleOpacity));
  });

  it('puts each value its share of the way from min to max out along its axis, clipped to them', () => {
    const s = scene('\n  axis a, b, c, d\n  curve x{10, 5, 0, 20}\n  min 0\n  max 10\n  graticule polygon');
    const R = Math.min(P.width, P.height) / 2, c = center(s);
    const outline = curveOutlines(s, 0)[0] as Polygon;
    const dist = outline.points.map(([x, y]) => Math.hypot(x - c.x, y - c.y));
    expect(dist.map(d => Math.round(d * 10) / 10)).toEqual([R, R / 2, 0, R].map(d => Math.round(d * 10) / 10));
    // No max: the largest value of all curves
    const t = scene('\n  axis a, b\n  curve x{2, 1}\n  curve y{4, 4}\n  graticule polygon');
    const first = curveOutlines(t, 0)[0] as Polygon;
    expect(Math.hypot(first.points[0][0] - center(t).x, first.points[0][1] - center(t).y)).toBeCloseTo(R / 2, 1);
    const radii = (u: Scene) => (curveOutlines(u, 0)[0] as Polygon).points.map(([x, y]) => Math.round(Math.hypot(x - center(u).x, y - center(u).y) * 10) / 10);
    // No max, and values all below min: the largest value is the max, and
    // each is clipped to it, at the rim, as in Mermaid
    expect(radii(scene('\n  axis a, b, c\n  curve x{1, 2, 3}\n  min 10\n  graticule polygon'))).toEqual([R, R, R].map(d => Math.round(d * 10) / 10));
    // Values of some 300 digits, max given or not, at the rim
    const big = '9'.repeat(307);
    for (const max of ['', '\n  max ' + big]) {
      expect(radii(scene('\n  axis a, b, c\n  curve x{' + [big, big, big].join(', ') + '}' + max + '\n  graticule polygon'))).toEqual([R, R, R].map(d => Math.round(d * 10) / 10));
    }
  });

  it('draws curves round through their points on circles, straight on polygons, fills under all outlines', () => {
    const s = scene(GRADES);
    for (const i of [0, 1]) {
      expect(curveFills(s, i).length).toBe(1);
      expect(curveOutlines(s, i).length).toBe(1);
      expect((curveOutlines(s, i)[0] as Path).d).toContain('C');
    }
    // Every fill before any outline, so one curve's fill never hides another's line
    const lastFill = Math.max(...[0, 1].map(i => s.shapes.indexOf(curveFills(s, i)[0])));
    const firstOutline = Math.min(...[0, 1].map(i => s.shapes.indexOf(curveOutlines(s, i)[0])));
    expect(lastFill).toBeLessThan(firstOutline);
    const p = scene(RESTAURANTS);
    expect(curveOutlines(p, 3)[0].kind).toBe('polygon');
    expect(curveFills(p, 3)[0].kind).toBe('polygon');
  });

  it('draws a curve with tension 0 as straight-handled Béziers through its points', () => {
    const s = scene('\n  axis a, b, c\n  curve x{1, 1, 1}', 'config:\n  radar:\n    curveTension: 0');
    const pts = points((curveOutlines(s, 0)[0] as Path).d);
    // M p0, then each C's handles at its ends
    expect(pts.length).toBe(1 + 3 * 3);
    expect(pts[1]).toEqual(pts[0]);
    expect(pts[2]).toEqual(pts[3]);
  });

  it('labels each axis beyond its end, anchored away from the center', () => {
    const s = scene('\n  axis top["Top"], right["Right"], bottom["Bottom"], left["Left"]');
    const c = center(s);
    const R = Math.min(P.width, P.height) / 2;
    const byText = (l: string) => texts(s).find(t => t.lines.join(' ') === l)!;
    expect(byText('Top').anchor).toBe('middle');
    expect(textBox(byText('Top')).y1).toBeLessThanOrEqual(c.y - R * 1.05);
    expect(byText('Right').anchor).toBe('start');
    expect(byText('Right').x).toBeGreaterThan(c.x + R);
    expect(byText('Bottom').anchor).toBe('middle');
    expect(textBox(byText('Bottom')).y0).toBeGreaterThanOrEqual(c.y + R * 1.05);
    expect(byText('Left').anchor).toBe('end');
    expect(byText('Left').x).toBeLessThan(c.x - R);
  });

  it('lists the curves top right, beside the chart, each with a square of its color', () => {
    const s = scene(RESTAURANTS);
    const c = center(s);
    const boxes = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.w === P.legendBox);
    expect(boxes.map(b => b.paint.stroke)).toEqual(THEME.categorical.slice(0, 4));
    expect(boxes.map(b => b.paint.fill)).toEqual([0, 1, 2, 3].map(fillOf));
    expect(boxes.every(b => b.x > c.x && b.y < c.y)).toBe(true);
    // In order, down
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y);
    expect(scene(RESTAURANTS + '  showLegend false').shapes.some(x => x.kind === 'rect' && x.w === P.legendBox)).toBe(false);
  });

  it('keeps every text apart from the others and from the chart\'s shapes, all inside the picture', () => {
    const long = '\n  title A title long enough to be wider than the chart is across, by a fair way\n  axis a["Quite a long axis label"], b["Another long label here"], c["C"], d["The fourth axis label"], e["E"]\n  curve x["A curve with a long name"]{1, 2, 3, 4, 5}\n  curve y{5, 4, 3, 2, 1}\n  curve z{3, 3, 3, 3, 3}';
    for (const body of [GRADES, RESTAURANTS, long, long + '\n  graticule polygon']) {
      const s = scene(body);
      const ts = texts(s);
      for (let i = 0; i < ts.length; i++) {
        const b = textBox(ts[i]);
        expect(b.x0).toBeGreaterThanOrEqual(-0.01);
        expect(b.y0).toBeGreaterThanOrEqual(-0.01);
        expect(b.x1).toBeLessThanOrEqual(s.width + 0.01);
        expect(b.y1).toBeLessThanOrEqual(s.height + 0.01);
        for (let j = i + 1; j < ts.length; j++) expect(overlap(b, textBox(ts[j]))).toBe(false);
      }
      // The legend clear of the rings and axes: its boxes outside the largest ring
      const c = center(s);
      const outer = Math.max(...axisLines(s).map(l => Math.hypot(l.x2 - c.x, l.y2 - c.y)));
      for (const r of s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.w === P.legendBox)) {
        const nearestX = Math.max(r.x, Math.min(c.x, r.x + r.w)), nearestY = Math.max(r.y, Math.min(c.y, r.y + r.h));
        expect(Math.hypot(nearestX - c.x, nearestY - c.y)).toBeGreaterThan(outer);
      }
      for (const sh of s.shapes) {
        if (sh.kind === 'line') for (const [x, y] of [[sh.x1, sh.y1], [sh.x2, sh.y2]]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(s.width); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(s.height); }
        if (sh.kind === 'path') for (const [x, y] of points(sh.d)) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(s.width); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(s.height); }
      }
    }
  });

  it('puts the title above everything, centered on the chart', () => {
    const s = scene(RESTAURANTS);
    const title = texts(s).find(t => t.bold)!;
    expect(title.lines).toEqual(['Restaurant Comparison']);
    expect(title.x).toBeCloseTo(center(s).x, 6);
    const top = textBox(title).y1;
    for (const t of texts(s)) if (t !== title) expect(textBox(t).y0).toBeGreaterThanOrEqual(top);
  });

  it('honors width, height, margins, axisScaleFactor and axisLabelFactor', () => {
    const base = scene(GRADES);
    const R0 = Math.min(P.width, P.height) / 2;
    const wide = scene(GRADES, 'config:\n  radar:\n    width: 600\n    height: 400');
    // The radius half the smaller side
    const c = center(wide);
    expect(Math.hypot(axisLines(wide)[0].x2 - c.x, axisLines(wide)[0].y2 - c.y)).toBeCloseTo(200, 1);
    expect(wide.width).toBeGreaterThanOrEqual(600);
    const margined = scene(GRADES, 'config:\n  radar:\n    marginTop: 120\n    marginLeft: 150');
    expect(center(margined).y - center(base).y).toBeGreaterThan(50);
    expect(center(margined).x - center(base).x).toBeGreaterThan(50);
    const short = scene(GRADES, 'config:\n  radar:\n    axisScaleFactor: 0.25\n    axisLabelFactor: 1.3');
    const cs = center(short);
    expect(Math.hypot(axisLines(short)[0].x2 - cs.x, axisLines(short)[0].y2 - cs.y)).toBeCloseTo(R0 / 4, 1);
    const math = texts(short).find(t => t.lines[0] === 'Math')!;
    expect(cs.y - textBox(math).y1).toBeGreaterThanOrEqual(R0 * 1.3);
  });

  it('spaces fractional ticks out to the radius, never past it', () => {
    const R = Math.min(P.width, P.height) / 2;
    const tiny = scene('\n  axis Cost, Quality, Delivery\n  curve Actual{3,4,5}\n  max 5\n  ticks 0.1');
    expect((rings(tiny) as Ellipse[]).map(r => r.rx)).toEqual([R]);
    expect(tiny.width).toBeLessThan(700);
    const radii = (rings(scene(GRADES + '\n  ticks 2.5')) as Ellipse[]).map(r => r.rx);
    expect(radii.length).toBe(3);
    expect(Math.max(...radii)).toBeCloseTo(R, 6);
  });

  it('keeps every axis label apart on a crowded chart', () => {
    const words = ['Engineering documentation', 'Accessibility and inclusive design', 'Performance under load', 'Security review', 'Testing culture', 'Release cadence', 'Code review depth', 'On-call health', 'Observability and alerting', 'Data privacy', 'Developer experience', 'Onboarding new staff', 'Cost control', 'Technical debt', 'API design', 'Mobile support', 'Internationalization', 'Incident response'];
    for (const n of [12, 18, 30]) {
      const axes = Array.from({ length: n }, (_, i) => 'a' + i + '["' + words[i % words.length] + '"]').join(', ');
      const s = scene('\n  axis ' + axes + '\n  curve c{' + Array.from({ length: n }, (_, i) => i % 5 + 1).join(', ') + '}\n  showLegend false');
      const labels = texts(s);
      expect(labels.length).toBe(n);
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) expect(overlap(textBox(labels[i]), textBox(labels[j]))).toBe(false);
    }
  });

  it('is deterministic, and its SVG and PNG are written', () => {
    expect(sceneToSvg(scene(GRADES))).toBe(sceneToSvg(scene(GRADES)));
    const png = sceneToPng(scene(RESTAURANTS), 1);
    expect(png.length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nradar-beta\n  axis a, b, c\n  curve x{1, 2, 3}\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
