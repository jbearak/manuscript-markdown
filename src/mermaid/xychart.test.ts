import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { inflateSync } from 'zlib';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { linearScale, niceTicks } from './axis';
import { MermaidError } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import { sceneToSvg, type Scene, type Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';
import { MAX_POINTS, MAX_SERIES, parseXYChart } from './xychart-parse';
import { renderXYChart } from './xychart-render';

const P = THEME.xychart;
const parse = (body: string) => parseXYChart('xychart' + body);
const scene = (body: string) => renderXYChart(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Text = Extract<Shape, { kind: 'text' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Path = Extract<Shape, { kind: 'path' }>;
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const textsOfSize = (s: Scene, size: number) => texts(s).filter(t => t.size === size && !t.bold);
const axisLines = (s: Scene) => s.shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === P.axisColor);
const isTick = (l: Line) => Math.abs(Math.hypot(l.x2 - l.x1, l.y2 - l.y1) - P.tickLength) < 1e-6;
/** The plot's box: where its two axis lines meet and how far they reach */
const plotBox = (s: Scene) => {
  const lines = axisLines(s).filter(l => !isTick(l));
  const vertical = lines.find(l => l.x1 === l.x2)!, horizontal = lines.find(l => l.y1 === l.y2)!;
  return { x0: vertical.x1, x1: horizontal.x2, y0: Math.min(vertical.y1, vertical.y2), y1: Math.max(vertical.y1, vertical.y2), vertical, horizontal };
};
const bars = (s: Scene) => {
  const b = plotBox(s);
  return s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.x < b.x1 - 0.01 && THEME.categorical.includes(x.paint.fill!));
};
const seriesPaths = (s: Scene) => s.shapes.filter((x): x is Path => x.kind === 'path' && THEME.categorical.includes(x.paint.stroke!));
const points = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);

/** The box a text covers, turned with it */
function textBox(t: Text) {
  const w = Math.max(...t.lines.map(l => textWidth(l, t.size, t.bold))), h = t.lines.length * t.lineHeight;
  const x0 = t.anchor === 'start' ? t.x : t.anchor === 'middle' ? t.x - w / 2 : t.x - w;
  const box = { x0, y0: t.y - h / 2, x1: x0 + w, y1: t.y + h / 2 };
  if (!t.rotate) return box;
  // A quarter turn back about (x, y), as rotate(-90 x y) turns it
  if (t.rotate !== -90) throw new Error('only a quarter turn back is measured');
  const turn = (x: number, y: number) => [t.x + (y - t.y), t.y - (x - t.x)] as const;
  const [a, b] = [turn(box.x0, box.y0), turn(box.x1, box.y1)];
  return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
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
    if (x.kind === 'path') for (const p of points(x.d)) inside(...p);
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'line') { inside(x.x1, x.y1); inside(x.x2, x.y2); }
    else if (x.kind === 'text') { const b = textBox(x); inside(b.x0, b.y0); inside(b.x1, b.y1); }
  }
}

const overlaps = (a: { x0: number; y0: number; x1: number; y1: number }, b: typeof a) =>
  Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.5 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.5;

/** No two axis labels of `s` overlapping */
function expectLabelsApart(s: Scene, name = '') {
  const labels = textsOfSize(s, P.labelFontSize).map(textBox);
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    expect(overlaps(labels[i], labels[j]), name + ' ' + i + ' ' + j).toBe(false);
  }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const SALES = '\n  title "Sales Revenue"\n  x-axis [jan, feb, mar, apr, may, jun, jul, aug, sep, oct, nov, dec]\n  y-axis "Revenue (in $)" 4000 --> 11000\n'
  + '  bar [5000, 6000, 7500, 8200, 9500, 10500, 11000, 10200, 9200, 8500, 7000, 6000]\n'
  + '  line [5000, 6000, 7500, 8200, 9500, 10500, 11000, 10200, 9200, 8500, 7000, 6000]';

describe('nice axis ticks', () => {
  it('steps by 1, 2 or 5 times a power of ten, about ten to a range, inside it', () => {
    expect(niceTicks(4000, 11000)).toEqual(Array.from({ length: 15 }, (_, i) => 4000 + 500 * i));
    expect(niceTicks(0, 1)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
    expect(niceTicks(0, 198.2)).toEqual([0, 20, 40, 60, 80, 100, 120, 140, 160, 180]);
    expect(niceTicks(-3.4, 2.4)).toEqual([-3, -2.5, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2]);
    expect(niceTicks(1, 4, 5)).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4]);
  });

  it('gives one tick for a range of one value, ticks down a reversed range, and none for a range past numbers', () => {
    expect(niceTicks(5, 5)).toEqual([5]);
    expect(niceTicks(10, 0, 5)).toEqual([10, 8, 6, 4, 2, 0]);
    expect(niceTicks(-Number.MAX_VALUE, Number.MAX_VALUE)).toEqual([]);
    expect(niceTicks(0, NaN)).toEqual([]);
  });

  it('maps a domain onto a range, the middle where the domain is one value', () => {
    expect(linearScale(0, 10, 100, 200)(2.5)).toBe(125);
    expect(linearScale(10, 0, 100, 200)(2.5)).toBe(175);
    expect(linearScale(3, 3, 100, 200)(3)).toBe(150);
    expect(linearScale(-Number.MAX_VALUE, Number.MAX_VALUE, 0, 100)(0)).toBe(50);
  });
});

describe('XY charts: reading', () => {
  it('reads the docs\' example: a title, categories, a y-axis title and range, a bar and a line', () => {
    const c = parse(SALES);
    expect(c.title).toBe('Sales Revenue');
    expect(c.horizontal).toBe(false);
    expect(c.x).toEqual({ kind: 'band', title: '', categories: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] });
    expect(c.y).toEqual({ title: 'Revenue (in $)', min: 4000, max: 11000 });
    expect(c.series.map(s => s.type)).toEqual(['bar', 'line']);
    expect(c.series[0].points.slice(0, 3)).toEqual([{ x: 0, value: 5000 }, { x: 1, value: 6000 }, { x: 2, value: 7500 }]);
  });

  it('reads horizontal on the header line, xychart-beta, and every number form', () => {
    const c = parseXYChart('xychart-beta   horizontal  \n  line [+1.3, .6, 2.4, -.34]');
    expect(c.horizontal).toBe(true);
    expect(c.series[0].points.map(p => p.value)).toEqual([1.3, 0.6, 2.4, -0.34]);
    expect(parseXYChart('xychart vertical\n bar [1]').horizontal).toBe(false);
  });

  it('ranges the axes from the data where they aren\'t given, as Mermaid does', () => {
    // x from 1 to the first plot's length; y from the least value to the most, of every plot
    const c = parse('\n  line [+1.3, .6, 2.4, -.34]\n  bar [5, -1]');
    expect(c.x).toEqual({ kind: 'linear', title: '', min: 1, max: 4 });
    expect(c.y).toEqual({ title: '', min: -1, max: 5 });
    expect(c.series[0].points.map(p => p.x)).toEqual([1, 2, 3, 4]);
    // A later plot is spread over the same range
    expect(c.series[1].points.map(p => p.x)).toEqual([1, 4]);
    // A given y range stands, whether before or after the plots
    expect(parse('\n  y-axis 0 --> 10\n  line [20, 30]').y).toEqual({ title: '', min: 0, max: 10 });
    expect(parse('\n  line [20, 30]\n  y-axis 0 --> 10').y).toEqual({ title: '', min: 0, max: 10 });
    // A title alone keeps the range
    expect(parse('\n  line [20, 30]\n  y-axis Things').y).toEqual({ title: 'Things', min: 20, max: 30 });
  });

  it('reads a numeric x range with a title, and its plots spread across it', () => {
    const c = parse('\n  x-axis "Dose (mg)" 45.5 --> .34\n  line [1, 2, 3]');
    expect(c.x).toEqual({ kind: 'linear', title: 'Dose (mg)', min: 45.5, max: 0.34 });
    const step = (0.34 - 45.5) / 2;
    expect(c.series[0].points.map(p => p.x)).toEqual([45.5, 45.5 + step, 45.5 + 2 * step]);
    expect(parse('\n  x-axis 0 --> 10\n  line [7]').series[0].points).toEqual([{ x: 0, value: 7 }]);
  });

  it('places a plot read before an x-axis of the other kind on that axis', () => {
    const banded = parse('\n  bar [1, 2, 3]\n  line [4, 5]\n  x-axis [a, b]');
    expect(banded.series.map(s => [s.on, s.points.map(p => p.x)])).toEqual([['band', [0, 1]], ['band', [0, 1]]]);
    const numeric = parse('\n  x-axis [a, b]\n  bar [1, 2]\n  x-axis 0 --> 10');
    expect(numeric.series.map(s => [s.on, s.points.map(p => p.x)])).toEqual([['linear', [0, 10]]]);
    expect(bars(renderXYChart(banded)).length).toBe(2);
    // A value the band axis cuts off doesn't range y, and a numeric axis after takes them all
    expect(parse('\n  bar [1, 2, 999]\n  x-axis [a, b]').y).toMatchObject({ min: 1, max: 2 });
    const again = parse('\n  x-axis [a, b]\n  bar [1, 2, 3]\n  x-axis 0 --> 10');
    expect(again.series[0].points.map(p => [p.x, p.value])).toEqual([[0, 1], [5, 2], [10, 3]]);
    expect(again.y).toMatchObject({ min: 1, max: 3 });
  });

  it('drops values past the last category, ranging y on those kept', () => {
    const c = parse('\n  x-axis [a, b]\n  line [1, 2, 99]');
    expect(c.series[0].points).toEqual([{ x: 0, value: 1 }, { x: 1, value: 2 }]);
    expect(c.y).toEqual({ title: '', min: 1, max: 2 });
  });

  it('reads quoted and markdown text, and joins unquoted words as Mermaid\'s grammar does', () => {
    const c = parse('\n  title Sales Revenue\n  x-axis "  Month of year " [ "cat1  with space" , cat2 , 1d, "#quot;q#quot;"]\n  y-axis "`**Bold** text`"\n  line [1, 2, 3, 4]');
    expect(c.title).toBe('SalesRevenue');
    expect(c.x).toMatchObject({ title: 'Month of year', categories: ['cat1  with space', 'cat2', '1d', '"q"'] });
    expect(c.y.title).toBe('Bold text');
  });

  it('reads series titles and line point labels, and ignores a bar\'s', () => {
    const c = parse('\n  x-axis [a, b, c]\n  line "My line" [540 "PaLM", 65, 34 " Llama 2 "]\n  bar barTitle [10 "A", 20 "B", 30]');
    expect(c.series[0]).toMatchObject({ type: 'line', title: 'My line' });
    expect(c.series[0].points).toEqual([{ x: 0, value: 540, label: 'PaLM' }, { x: 1, value: 65 }, { x: 2, value: 34, label: 'Llama 2' }]);
    expect(c.series[1]).toMatchObject({ type: 'bar', title: 'barTitle' });
    expect(c.series[1].points.every(p => p.label === undefined)).toBe(true);
  });

  it('reads keywords in any case, semicolons, comments and accessibility lines', () => {
    const c = parse(' HORIZONTAL\n  %% a comment\n  accTitle: Sales\n  accDescr: Revenue by quarter\n  accDescr {\n    on two\n    lines\n  }\n  TITLE "Q" ; X-AXIS [Q1, Q2] %% trailing\n  Line [1, 2]\n  BAR [3, 4];\n\n');
    expect(c.horizontal).toBe(true);
    expect(c.title).toBe('Q');
    expect(c.series.map(s => s.type)).toEqual(['line', 'bar']);
  });

  it('reads an empty accessibility line or an open accDescr block at the end, as Mermaid\'s lexer does', () => {
    for (const end of ['accTitle:', 'accDescr:', 'accTitle:   ', 'accDescr {\n  never closed']) {
      expect(renderMermaid('xychart\n  line [1, 2]\n  ' + end).ok, end).toBe(true);
    }
  });

  it('refuses what Mermaid\'s grammar refuses, on its line', () => {
    expect(error('xychart abc\n  line [1]')).toBe('Unexpected "abc" (line 1)');
    expect(error('xychart\n  y-axis yAxisName [45.3, 33]')).toMatch(/^Unexpected .*\(line 2\)$/);
    for (const bad of ['line []', 'line [1, , 2]', 'line [1, -4aa5]', 'line [1 [2]', 'line [1, 2] 3]', 'line "t"', 'bar [1.]', 'x-axis t aaa --> 33', 'x-axis [a [b]]', 'x-axis', 'title', 'horizontal']) {
      expect(error('xychart\n  ' + bad + '\n  line [1]'), bad).toMatch(/\(line 2\)$/);
    }
    // Categories and values on one line, and strings closed
    expect(error('xychart\n  x-axis [a,\n  b]\n  line [1]')).toMatch(/\(line 2\)$/);
    expect(error('xychart\n  line [1,\n 2]')).toMatch(/\(line 2\)$/);
    expect(error('xychart\n  title "open\n  line [1]')).toMatch(/\(line 2\)$/);
    expect(error('xychart\n  line [1] @')).toBe('Unexpected "@" (line 2)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nxychart\n  line [x]')).toMatch(/\(line 6\)$/);
  });

  it('refuses a number past a number\'s range, and too many plots or values', () => {
    expect(error('xychart\n  line [1' + '0'.repeat(400) + ']')).toMatch(/too large.*\(line 2\)$/);
    const many = Array.from({ length: MAX_SERIES + 1 }, () => '  line [1]').join('\n');
    expect(error('xychart\n' + many)).toBe('Too many plots to draw (at most ' + MAX_SERIES + ') (line ' + (MAX_SERIES + 2) + ')');
    const long = '[' + Array.from({ length: MAX_POINTS + 1 }, () => '1').join(',') + ']';
    expect(error('xychart\n  line ' + long)).toMatch(/^Too many values to draw .*\(line 2\)$/);
    expect(error('xychart\n  x-axis ' + long.replace(/1/g, 'a'))).toMatch(/^Too many categories to draw .*\(line 2\)$/);
  });

  it('draws no picture of a chart with no plots', () => {
    expect(renderMermaid('xychart')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(renderMermaid('xychart-beta\n  title "Nothing yet"\n  x-axis [a, b]')).toEqual({ ok: false, error: 'Empty diagram' });
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('line', 'bar', 'x-axis', 'y-axis', 'title', 'horizontal', '[', ']', ',', '-->', '1', '-2.5', '.5', '"a b"', '"`c`"', 'word', 'accTitle: t', 'accDescr {', '}', ';', '%%', '%%{init: {}}%%', '\n', ' ', '"', '`');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(' '), parts.join(''), noise]) {
        try {
          parseXYChart('xychart' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        const r = renderMermaid('xychart' + body);
        if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
      }
    }), { numRuns: 400 });
  });
});

describe('XY charts: drawing', () => {
  it('draws the plot with its axes, the y-axis\'s ticks at nice values from the bottom up', () => {
    const s = scene(SALES);
    const b = plotBox(s);
    expect(s.width).toBe(P.width);
    expect(s.height).toBe(P.height);
    // The y-axis line on the plot's left, the x-axis line along its bottom, meeting at the corner
    expect(b.horizontal.x1).toBeCloseTo(b.x0, 5);
    expect(b.horizontal.y1).toBeCloseTo(b.y1, 5);
    const labels = textsOfSize(s, P.labelFontSize);
    const yLabels = labels.filter(t => t.anchor === 'end');
    expect(yLabels.map(t => t.lines[0])).toEqual(niceTicks(4000, 11000).map(String));
    // Lower values lower down, each right of its tick, left of the axis
    for (let i = 1; i < yLabels.length; i++) expect(yLabels[i].y).toBeLessThan(yLabels[i - 1].y);
    for (const t of yLabels) expect(t.x).toBeLessThan(b.x0);
    expect(axisLines(s).filter(isTick)).toHaveLength(15 + 12);
    // Categories below the axis, left to right
    const xLabels = labels.filter(t => t.anchor === 'middle');
    expect(xLabels.map(t => t.lines.join(' '))).toEqual(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
    for (let i = 1; i < xLabels.length; i++) expect(xLabels[i].x).toBeGreaterThan(xLabels[i - 1].x);
    for (const t of xLabels) expect(t.y).toBeGreaterThan(b.y1);
    expectInside(s);
  });

  it('draws bars up from the plot\'s bottom and a line through the same values, colored by plot', () => {
    const s = scene(SALES);
    const b = plotBox(s);
    const [line] = seriesPaths(s);
    const rects = bars(s);
    expect(rects).toHaveLength(12);
    expect(rects.every(r => r.paint.fill === THEME.categorical[0])).toBe(true);
    expect(line.paint.stroke).toBe(THEME.categorical[1]);
    expect(line.paint.strokeWidth).toBe(P.lineWidth);
    const pts = points(line.d);
    expect(pts).toHaveLength(12);
    rects.forEach((r, i) => {
      expect(r.y + r.h).toBeCloseTo(b.y1, 5);
      // The line's point on its bar's top, at its middle
      expect(pts[i][0]).toBeCloseTo(r.x + r.w / 2, 1);
      expect(pts[i][1]).toBeCloseTo(r.y, 1);
    });
    // The 11000 bar up to the top tick
    const top = textsOfSize(s, P.labelFontSize).find(t => t.lines[0] === '11000')!;
    expect(rects[6].y).toBeCloseTo(top.y, 1);
  });

  it('draws bars of several plots in the same place in each category, later ones over earlier ones, as Mermaid does', () => {
    const s = scene('\n  x-axis [a, b, c]\n  bar [3, 5, 2]\n  line [1, 1, 1]\n  bar [4, 1, 6]');
    const rects = bars(s);
    expect(rects).toHaveLength(6);
    expect(rects.slice(0, 3).every(r => r.paint.fill === THEME.categorical[0])).toBe(true);
    // The third plot takes the third color though the second is a line
    expect(rects.slice(3).every(r => r.paint.fill === THEME.categorical[2])).toBe(true);
    // Each category's bars the same width, centered on its label
    const labels = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle');
    for (let k = 0; k < 3; k++) {
      const [first, later] = [rects[k], rects[3 + k]];
      expect(later.x).toBe(first.x);
      expect(later.w).toBe(first.w);
      expect(first.x + first.w / 2).toBeCloseTo(labels[k].x, 5);
    }
    // Drawn in the order written: the first plot's bars, the line, then the third plot's bars over both
    const order = s.shapes.filter(x => (x.kind === 'rect' && rects.includes(x)) || seriesPaths(s).includes(x as Path));
    expect(order.map(x => x.kind)).toEqual(['rect', 'rect', 'rect', 'path', 'rect', 'rect', 'rect']);
  });

  it('turns the y-axis title a quarter turn left of the axis, and centers the x-axis title below', () => {
    const s = scene('\n  x-axis "Month of the year" [a, b]\n  y-axis "Revenue in dollars"\n  line [1, 2]');
    const b = plotBox(s);
    const titles = textsOfSize(s, P.axisTitleFontSize);
    const y = titles.find(t => t.lines.join(' ') === 'Revenue in dollars')!;
    const x = titles.find(t => t.lines.join(' ') === 'Month of the year')!;
    expect(y.rotate).toBe(-90);
    expect(y.y).toBeCloseTo((b.y0 + b.y1) / 2, 5);
    expect(textBox(y).x1).toBeLessThan(Math.min(...textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'end').map(t => textBox(t).x0)));
    expect(x.rotate).toBeUndefined();
    expect(x.x).toBeCloseTo((b.x0 + b.x1) / 2, 5);
    expect(textBox(x).y0).toBeGreaterThan(Math.max(...textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle').map(t => textBox(t).y1)));
    expect(sceneToSvg(s)).toMatch(/<text x="[\d.]+" y="[\d.]+" font-size="14" text-anchor="middle" fill="#[0-9a-f]{6}" transform="rotate\(-90 [\d.]+ [\d.]+\)">Revenue in dollars<\/text>/);
  });

  it('draws a horizontal chart with categories down the left and bars out from it, values along the top', () => {
    const s = renderXYChart(parseXYChart('xychart horizontal\n  title "Sideways"\n  x-axis "Fruit" [apple, banana, cherry]\n  y-axis "Count" 0 --> 10\n  bar [2, 8, 5]\n  line [3, 6, 9]'));
    const b = plotBox(s);
    // The value axis along the plot's top
    expect(b.horizontal.y1).toBeCloseTo(b.y0, 5);
    const rects = bars(s);
    rects.forEach(r => expect(r.x).toBeCloseTo(b.x0, 5));
    expect(rects[1].w).toBeGreaterThan(rects[2].w);
    expect(rects[2].w).toBeGreaterThan(rects[0].w);
    // Categories top to bottom, right-aligned left of the axis
    const cats = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'end');
    expect(cats.map(t => t.lines[0])).toEqual(['apple', 'banana', 'cherry']);
    for (let i = 1; i < 3; i++) expect(cats[i].y).toBeGreaterThan(cats[i - 1].y);
    rects.forEach((r, i) => expect(r.y + r.h / 2).toBeCloseTo(cats[i].y, 5));
    // Values above the plot, left to right
    const values = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle');
    expect(values.map(t => t.lines[0])).toEqual(niceTicks(0, 10).map(String));
    for (const t of values) expect(t.y).toBeLessThan(b.y0);
    // The line runs down the categories, at their values
    const pts = points(seriesPaths(s)[0].d);
    expect(pts.map(p => p[1])).toEqual(rects.map(r => r.y + r.h / 2).map(v => Math.round(v * 100) / 100));
    expect(pts[2][0]).toBeGreaterThan(pts[1][0]);
    // The category axis's title turned, at the left
    expect(textsOfSize(s, P.axisTitleFontSize).find(t => t.lines[0] === 'Fruit')!.rotate).toBe(-90);
    expectInside(s);
  });

  it('puts a numeric x-axis\'s ticks at nice values, its plots spread across it', () => {
    const s = scene('\n  x-axis "Year" 2000 --> 2010\n  line [1, 4, 2, 8, 5, 7]');
    const xLabels = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle');
    expect(xLabels.map(t => t.lines[0])).toEqual(niceTicks(2000, 2010).map(String));
    const pts = points(seriesPaths(s)[0].d);
    expect(pts[0][0]).toBeCloseTo(xLabels[0].x, 1);
    expect(pts[5][0]).toBeCloseTo(xLabels[xLabels.length - 1].x, 1);
  });

  it('shows a legend of the plots with titles only, right of the plot, each with its plot\'s color', () => {
    const s = scene('\n  x-axis [a, b]\n  line "avg" [1, 2]\n  line [2, 3]\n  bar "count" [3, 1]');
    const b = plotBox(s);
    const legend = textsOfSize(s, P.legendFontSize);
    expect(legend.map(t => t.lines[0])).toEqual(['avg', 'count']);
    for (const t of legend) expect(t.x).toBeGreaterThan(b.x1);
    const markers = s.shapes.filter(x => (x.kind === 'line' || x.kind === 'rect') && x.paint !== undefined && (x.kind === 'line' ? x.x1 : x.x) > b.x1);
    expect(markers.map(m => m.kind === 'line' ? m.paint.stroke : m.paint.fill)).toEqual([THEME.categorical[0], THEME.categorical[2]]);
    expect(scene('\n  line [1, 2]').shapes.some(x => x.kind === 'text' && x.size === P.legendFontSize)).toBe(false);
  });

  it('labels a line\'s points above them, inside the plot', () => {
    const s = scene('\n  x-axis [Q1, Q2, Q3, Q4]\n  y-axis "Revenue" 0 --> 100\n  line [25, 45 "Launch", 72, 90 "A very long label for the target that was hit"]');
    const pts = points(seriesPaths(s)[0].d);
    const labels = textsOfSize(s, P.pointLabelFontSize);
    expect(labels.map(t => t.lines[0])).toEqual(['Launch', 'A very long label for the target that was hit']);
    expect(labels[0].x).toBeCloseTo(pts[1][0], 1);
    expect(labels[0].y).toBeCloseTo(pts[1][1] - P.pointLabelOffset, 1);
    const b = plotBox(s);
    for (const t of labels) { const box = textBox(t); expect(box.x0).toBeGreaterThanOrEqual(b.x0 - 0.01); expect(box.x1).toBeLessThanOrEqual(b.x1 + 0.01); }
  });

  it('keeps a label on a point at the plot\'s top inside the plot', () => {
    const s = scene('\n  x-axis [a, b]\n  y-axis 0 --> 10\n  line [10 "High", 0]');
    const [label] = textsOfSize(s, P.pointLabelFontSize);
    expect(label.lines).toEqual(['High']);
    expect(textBox(label).y0).toBeGreaterThanOrEqual(plotBox(s).y0 - 0.01);
    // One too wide for either side of its point, still inside
    const long = 'A label far too long to stand on either side of its point at the top of the plot';
    for (const values of ['[10 "' + long + '", 0, 0]', '[0, 10 "' + long + '", 0]', '[0, 0, 10 "' + long + '"]']) {
      const t = scene('\n  x-axis [a, b, c]\n  y-axis 0 --> 10\n  line ' + values);
      const b = plotBox(t), box = textBox(textsOfSize(t, P.pointLabelFontSize)[0]);
      expect(box.x0).toBeGreaterThanOrEqual(b.x0 - 0.01); expect(box.x1).toBeLessThanOrEqual(b.x1 + 0.01);
      expect(box.y0).toBeGreaterThanOrEqual(b.y0 - 0.01);
    }
    // And in a horizontal chart, where labels stand beside their points
    const h = scene(' horizontal\n  x-axis [a, b, c]\n  y-axis 0 --> 10\n  line [5 "' + long + '", 0, 0]');
    const hb = plotBox(h), hbox = textBox(textsOfSize(h, P.pointLabelFontSize)[0]);
    expect(hbox.x0).toBeGreaterThanOrEqual(hb.x0 - 0.01); expect(hbox.x1).toBeLessThanOrEqual(hb.x1 + 0.01);
  });

  it('leaves out bars whose place is outside a numeric x-axis given after them, either way', () => {
    for (const head of ['', ' horizontal']) {
      const s = scene(head + '\n  bar [1, 2, 6]\n  x-axis 2 --> 10');
      const b = plotBox(s);
      const drawnBars = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === THEME.categorical[0]);
      for (const r of drawnBars) {
        expect(r.x).toBeGreaterThanOrEqual(b.x0 - 0.01); expect(r.x + r.w).toBeLessThanOrEqual(b.x1 + 0.01);
        expect(r.y).toBeGreaterThanOrEqual(b.y0 - 0.01); expect(r.y + r.h).toBeLessThanOrEqual(b.y1 + 0.01);
      }
      expect(drawnBars.length).toBeGreaterThan(0);
    }
  });

  it('keeps values past a given range inside the plot', () => {
    const s = scene('\n  x-axis [a, b, c]\n  y-axis 0 --> 10\n  bar [-5, 5, 50]\n  line [-5, 20, 5]');
    const b = plotBox(s);
    for (const r of bars(s)) { expect(r.y).toBeGreaterThanOrEqual(b.y0 - 0.01); expect(r.y + r.h).toBeLessThanOrEqual(b.y1 + 0.01); }
    for (const [x, y] of points(seriesPaths(s)[0].d)) {
      expect(x).toBeGreaterThanOrEqual(b.x0 - 0.01); expect(x).toBeLessThanOrEqual(b.x1 + 0.01);
      expect(y).toBeGreaterThanOrEqual(b.y0 - 0.01); expect(y).toBeLessThanOrEqual(b.y1 + 0.01);
    }
    expectInside(s);
  });

  it('wraps long category labels to their slot, and keeps them apart', () => {
    const s = scene('\n  x-axis [' + Array.from({ length: 8 }, (_, i) => '"A rather long category name ' + i + '"').join(', ') + ']\n  bar [' + Array.from({ length: 8 }, (_, i) => i + 1).join(', ') + ']');
    const labels = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle');
    expect(labels.some(t => t.lines.length > 1)).toBe(true);
    for (let i = 1; i < labels.length; i++) expect(overlaps(textBox(labels[i - 1]), textBox(labels[i]))).toBe(false);
    expectInside(s);
  });

  it('turns category labels that can\'t fit side by side a quarter turn, and keeps them apart', () => {
    const s = scene('\n  title "Revenue"\n  x-axis [' + MONTHS.join(', ') + ']\n  bar "Monthly revenue" [' + MONTHS.map((_, i) => 5000 + 500 * i).join(', ') + ']');
    const cats = textsOfSize(s, P.labelFontSize).filter(t => MONTHS.includes(t.lines.join(' ')));
    expect(cats).toHaveLength(12);
    for (const t of cats) expect(t.rotate).toBe(-90);
    // Each hangs down from below its tick, ending there
    const b = plotBox(s);
    for (const t of cats) expect(textBox(t).y0).toBeGreaterThanOrEqual(b.y1 + P.tickLength);
    expectLabelsApart(s);
    expectInside(s);
    // Where they fit, they stay level
    expect(textsOfSize(scene(SALES), P.labelFontSize).some(t => t.rotate)).toBe(false);
  });

  it('takes fewer ticks where a value axis\'s labels wouldn\'t fit', () => {
    const s = scene(' horizontal\n  x-axis [a, b, c]\n  y-axis 4000000 --> 11000000\n  bar [5000000, 9000000, 7000000]');
    const values = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle');
    expect(values.length).toBeGreaterThan(2);
    expect(values.length).toBeLessThan(niceTicks(4000000, 11000000).length);
    // Nice values still: those of a smaller count
    const shown = values.map(t => Number(t.lines[0]));
    expect(Array.from({ length: 9 }, (_, c) => niceTicks(4000000, 11000000, c + 1)).some(t => JSON.stringify(t) === JSON.stringify(shown))).toBe(true);
    expectLabelsApart(s);
  });

  it('sizes bars on a numeric x-axis by Mermaid\'s ticks, not by the fewer it labels, and keeps them apart', () => {
    const box = (r: Rect) => ({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h });
    for (const body of [
      '\n  x-axis 4000000000 --> 11000000000\n  bar [1, 2, 3, 4, 5, 6, 7, 8]',
      ' horizontal\n  x-axis 4000000000 --> 11000000000\n  bar [1, 2, 3, 4, 5, 6, 7, 8]',
      '\n  x-axis 0 --> 10\n  bar [' + Array.from({ length: 30 }, (_, i) => i + 1).join(', ') + ']',
    ]) {
      const s = scene(body);
      const rects = bars(s);
      for (let i = 1; i < rects.length; i++) expect(overlaps(box(rects[i - 1]), box(rects[i])), body + ' ' + i).toBe(false);
      expectLabelsApart(s, body);
    }
    // Labelled with fewer ticks than Mermaid's, the bars as wide as Mermaid's ten-tick axis makes them
    const s = scene('\n  x-axis 4000000000 --> 11000000000\n  bar [1, 2, 3, 4, 5, 6, 7, 8]');
    const b = plotBox(s);
    const labelled = textsOfSize(s, P.labelFontSize).filter(t => t.anchor === 'middle').length;
    const all = niceTicks(4000000000, 11000000000).length;
    expect(labelled).toBeLessThan(all);
    expect(bars(s)[0].w).toBeLessThan((b.x1 - b.x0) / all);
  });

  it('wraps the y-axis title to the plot\'s height once its labels are turned, and keeps it inside', () => {
    const cats = [...MONTHS.slice(0, 8), 'SeptemberInternational', ...MONTHS.slice(9)];
    const s = scene('\n  x-axis [' + cats.join(', ') + ']\n  y-axis "Total Monthly Bookings in the Northeastern United States"\n  bar "Bookings" [' + cats.map((_, i) => i + 1).join(', ') + ']');
    const b = plotBox(s);
    const yTitle = textsOfSize(s, P.axisTitleFontSize).find(t => t.rotate)!;
    expect(textBox(yTitle).y1 - textBox(yTitle).y0).toBeLessThanOrEqual(b.y1 - b.y0 + 0.01);
    expect(yTitle.lines.length).toBe(2);
    // Wrapped, not grown: the picture keeps its size
    expect(s.height).toBe(P.height);
    expectInside(s);
    // A title of one word longer than the plot is high: the plot grows to hold it
    const long = scene('\n  y-axis "' + 'W'.repeat(60) + '"\n  line [1, 2]');
    expectInside(long);
    const sideways = scene(' horizontal\n  x-axis "' + 'W'.repeat(60) + '" [a, b]\n  bar [1, 2]');
    expectInside(sideways);
  });

  it('keeps every axis\'s labels apart', () => {
    const sources: Record<string, string> = {
      sales: SALES,
      months: '\n  x-axis [' + MONTHS.join(', ') + ']\n  line "Monthly revenue" [' + MONTHS.map((_, i) => i).join(', ') + ']\n  bar "Costs" [' + MONTHS.map((_, i) => 12 - i).join(', ') + ']',
      monthsSideways: ' horizontal\n  x-axis [' + MONTHS.join(', ') + ']\n  bar [' + MONTHS.map((_, i) => i * 1000000).join(', ') + ']',
      bigX: '\n  x-axis 4000000 --> 11000000\n  line [1, 5, 3, 8]',
      bigXSideways: ' horizontal\n  x-axis 4000000 --> 11000000\n  bar [1, 5, 3, 8]',
      decimals: '\n  y-axis 0.0001 --> 0.0009\n  x-axis 0.123456 --> 0.987654\n  line [1, 2]',
      manyBars: ' horizontal\n  x-axis [' + Array.from({ length: 40 }, (_, i) => 'Category ' + i).join(', ') + ']\n  bar [' + Array.from({ length: 40 }, (_, i) => i).join(', ') + ']',
      manyCats: '\n  x-axis [' + Array.from({ length: 120 }, (_, i) => 'c' + i).join(', ') + ']\n  bar "a long legend entry" [' + Array.from({ length: 120 }, (_, i) => i).join(', ') + ']',
      longWords: '\n  x-axis ["Supercalifragilisticexpialidocious", "Antidisestablishmentarianism", "Pneumonoultramicroscopic"]\n  bar "Words" [1, 2, 3]',
    };
    for (const [name, body] of Object.entries(sources)) {
      const s = scene(body);
      expectLabelsApart(s, name);
      expectInside(s);
    }
  });

  it('keeps a chart of one value, of equal values, and of many plots inside its picture', () => {
    for (const body of [
      '\n  line [5]', '\n  bar [3, 3, 3]', '\n  x-axis [only]\n  bar [1]', '\n  y-axis 10 --> 0\n  bar [2, 8]',
      ' horizontal\n  line "a" [1, 2]\n  bar "b" [2, 1]\n  line [3 "x", 4 "y"]',
      '\n  title "A title that is a good deal longer than the picture is wide, so that it has to go somewhere"\n  line [1, 2]',
      '\n' + Array.from({ length: 20 }, (_, i) => '  bar "Series number ' + i + '" [' + i + ', 2]').join('\n'),
      ' horizontal\n  x-axis "A very long axis title for a short chart that goes on and on" [' + Array.from({ length: 30 }, (_, i) => 'c' + i).join(',') + ']\n  bar [' + Array.from({ length: 30 }, (_, i) => i).join(',') + ']',
    ]) expectInside(scene(body));
  });

  it('draws alike each time, and draws its PNG with the turned title', () => {
    const src = 'xychart\n  title "Sales"\n  x-axis [a, b, c]\n  y-axis "Revenue"\n  bar [1, 3, 2]\n  line [2, 1, 3]';
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('XY chart');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('draws turned text turned in the PNG', () => {
    const base = { width: 60, height: 200, background: '#ffffff' };
    const text: Text = { kind: 'text', x: 30, y: 100, lines: ['A long turned title'], size: 14, lineHeight: 18, anchor: 'middle', color: '#000000' };
    const flat = inkBox(sceneToPng({ ...base, shapes: [text] }, 1));
    const turned = inkBox(sceneToPng({ ...base, shapes: [{ ...text, rotate: -90 }] }, 1))!;
    // Ink in a box taller than wide, about the text's length tall, around its middle
    expect(turned.h).toBeGreaterThan(3 * turned.w);
    expect(turned.h).toBeGreaterThan(0.8 * textWidth('A long turned title', 14));
    expect(Math.abs(turned.y + turned.h / 2 - 100)).toBeLessThan(3);
    // Unturned it's wider than tall, and cut off by the narrow picture
    expect(flat!.w).toBeGreaterThan(flat!.h);
    // A shape with no turn is written as before
    expect(sceneToSvg({ ...base, shapes: [text] })).not.toContain('transform');
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nxychart\n  title "Sales"\n  x-axis [a, b]\n  y-axis "Revenue"\n  bar [1, 2]\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    // A drawing, its picture an SVG
    const zip = await JSZip.loadAsync(docx);
    const blip = (await zip.file('word/document.xml')!.async('string')).match(/<asvg:svgBlip [^>]*r:embed="(rId\d+)"/);
    expect(blip).not.toBeNull();
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const target = rels.match(new RegExp('<Relationship [^>]*Id="' + blip![1] + '"[^>]*Target="([^"]+)"'))?.[1] ?? rels.match(new RegExp('<Relationship [^>]*Target="([^"]+)"[^>]*Id="' + blip![1] + '"'))?.[1];
    expect(target).toMatch(/\.svg$/);
    expect(zip.file('word/' + target)).not.toBeNull();
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});

/** The box of a PNG's pixels that aren't white, as raster.ts writes it: one IDAT, RGBA, no filter */
function inkBox(png: Uint8Array): { x: number; y: number; w: number; h: number } | undefined {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  let at = 8, data: Uint8Array | undefined;
  while (at < png.length) {
    const length = view.getUint32(at), type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (type === 'IDAT') data = png.subarray(at + 8, at + 8 + length);
    at += 12 + length;
  }
  const raw = inflateSync(data!);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = y * (width * 4 + 1) + 1 + x * 4;
    if (raw[o] < 200 || raw[o + 1] < 200 || raw[o + 2] < 200) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : undefined;
}

describe('XY charts: a numeric x-axis of one value', () => {
  it('still draws bars that share a place, either way', () => {
    for (const head of ['', ' horizontal']) {
      const s = renderXYChart(parseXYChart('xychart' + head + '\n  x-axis 5 --> 5\n  bar [1, 2]'));
      const b = bars(s);
      expect(b.length).toBe(2);
      for (const r of b) expect(Math.min(r.w, r.h)).toBeGreaterThan(1);
    }
  });
});
