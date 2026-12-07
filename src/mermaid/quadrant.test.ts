import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
import { MAX_SOURCE_LENGTH, renderMermaid } from './index';
import { MAX_POINTS, parseQuadrantChart } from './quadrant-parse';
import { renderQuadrantChart } from './quadrant-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const P = THEME.quadrant;
const parse = (body: string) => parseQuadrantChart('quadrantChart\n' + body);
const scene = (body: string) => renderQuadrantChart(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Text = Extract<Shape, { kind: 'text' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Box = { x0: number; y0: number; x1: number; y1: number };
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const textOf = (s: Scene, line: string) => texts(s).find(t => t.lines.join(' ') === line)!;
const circles = (s: Scene) => s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse');
/** The four quadrants' rects, in quadrant-1 to quadrant-4's order */
const quadrants = (s: Scene) => P.fills.map(f => s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === f)!);
/** The box the four quadrants make */
const plot = (s: Scene): Box => {
  const q = quadrants(s);
  return { x0: q[1].x, y0: q[1].y, x1: q[0].x + q[0].w, y1: q[3].y + q[3].h };
};

/** The box a text covers, turned with it */
function textBox(t: Text): Box {
  const w = Math.max(...t.lines.map(l => textWidth(l, t.size, t.bold))), h = t.lines.length * t.lineHeight;
  const x0 = t.anchor === 'start' ? t.x : t.anchor === 'middle' ? t.x - w / 2 : t.x - w;
  const box = { x0, y0: t.y - h / 2, x1: x0 + w, y1: t.y + h / 2 };
  if (!t.rotate) return box;
  if (t.rotate !== -90) throw new Error('only a quarter turn back is measured');
  const turn = (x: number, y: number) => [t.x + (y - t.y), t.y - (x - t.x)] as const;
  const [a, b] = [turn(box.x0, box.y0), turn(box.x1, box.y1)];
  return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
}

const overlaps = (a: Box, b: Box) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.5 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.5;
const within = (a: Box, b: Box) => a.x0 >= b.x0 - 0.01 && a.y0 >= b.y0 - 0.01 && a.x1 <= b.x1 + 0.01 && a.y1 <= b.y1 + 0.01;

/** Every shape and text of `s` within its picture */
function expectInside(s: Scene, name = '') {
  const picture = { x0: 0, y0: 0, x1: s.width, y1: s.height };
  for (const x of s.shapes) {
    let b: Box | undefined;
    if (x.kind === 'rect') b = { x0: x.x, y0: x.y, x1: x.x + x.w, y1: x.y + x.h };
    else if (x.kind === 'ellipse') {
      const sw = x.paint.stroke ? (x.paint.strokeWidth ?? 1) / 2 : 0;
      b = { x0: x.cx - x.rx - sw, y0: x.cy - x.ry - sw, x1: x.cx + x.rx + sw, y1: x.cy + x.ry + sw };
    } else if (x.kind === 'line') b = { x0: Math.min(x.x1, x.x2), y0: Math.min(x.y1, x.y2), x1: Math.max(x.x1, x.x2), y1: Math.max(x.y1, x.y2) };
    else if (x.kind === 'text') b = textBox(x);
    if (b) expect(within(b, picture), name + ' ' + JSON.stringify(x)).toBe(true);
  }
}

const DOCS = `  title Reach and engagement of campaigns
  x-axis Low Reach --> High Reach
  y-axis Low Engagement --> High Engagement
  quadrant-1 We should expand
  quadrant-2 Need to promote
  quadrant-3 Re-evaluate
  quadrant-4 May be improved
  Campaign A: [0.3, 0.6]
  Campaign B: [0.45, 0.23]
  Campaign C: [0.57, 0.69]
  Campaign D: [0.78, 0.34]
  Campaign E: [0.40, 0.34]
  Campaign F: [0.35, 0.78]`;

const STYLED = `  Campaign A: [0.9, 0.0] radius: 12
  Campaign B:::class1: [0.8, 0.1] color: #ff3300, radius: 10
  Campaign C: [0.7, 0.2] radius: 25, color: #00ff33, stroke-color: #10f0f0
  Campaign D: [0.6, 0.3] radius: 15, stroke-color: #00ff0f, stroke-width: 5px ,color: #ff33f0
  Campaign E:::class2: [0.5, 0.4]
  Campaign F:::class3: [0.4, 0.5] color: #0000ff
  classDef class1 color: #109060
  classDef class2 color: #908342, radius : 10, stroke-color: #310085, stroke-width: 10px
  classDef class3 color: #f00fff, radius : 10`;

describe('quadrant charts: reading', () => {
  it('reads the docs\' example: a title, both axes, the four quadrants and points in order', () => {
    const c = parse(DOCS);
    expect(c.title).toBe('Reach and engagement of campaigns');
    expect(c.x).toEqual({ left: 'Low Reach', right: 'High Reach' });
    expect(c.y).toEqual({ bottom: 'Low Engagement', top: 'High Engagement' });
    expect(c.quadrants).toEqual(['We should expand', 'Need to promote', 'Re-evaluate', 'May be improved']);
    expect(c.points.map(p => [p.label, p.x, p.y])).toEqual([
      ['Campaign A', 0.3, 0.6], ['Campaign B', 0.45, 0.23], ['Campaign C', 0.57, 0.69],
      ['Campaign D', 0.78, 0.34], ['Campaign E', 0.4, 0.34], ['Campaign F', 0.35, 0.78],
    ]);
  });

  it('reads an axis of one label, and one ending in --> as Mermaid does, with an arrow after it', () => {
    expect(parse('x-axis Urgent\ny-axis Important').x).toEqual({ left: 'Urgent', right: '' });
    expect(parse('x-axis Urgent\ny-axis Important').y).toEqual({ bottom: 'Important', top: '' });
    expect(parse('x-axis Urgent -->').x).toEqual({ left: 'Urgent →', right: '' });
    expect(parse('y-axis "Urgent(* +=[❤"  --> ').y).toEqual({ bottom: 'Urgent(* +=[❤ →', top: '' });
    // Spaces kept inside, trimmed at the ends; any number of dashes
    expect(parse('       x-AxIs         Urgent     ---->        Not Urgent    \n').x).toEqual({ left: 'Urgent', right: 'Not Urgent' });
  });

  it('reads keywords in any case, semicolons, comments and accessibility lines', () => {
    const c = parseQuadrantChart('quadrantChart   \n     QuaDrant-1 Plan    ;quadrant-2 Do %% not this\n%% nor this\n  accTitle: A title\n  accDescr: A line\n  accDescr {\n    Lines\n  }\n  TiTle this Is title    \n  Point1      : [0.1, 0.4]   ');
    expect(c.quadrants).toEqual(['Plan', 'Do', '', '']);
    expect(c.title).toBe('this Is title');
    expect(c.points).toEqual([{ label: 'Point1', x: 0.1, y: 0.4, style: {} }]);
  });

  it('reads quoted and markdown text, entity codes, and text in any script', () => {
    const c = parse('quadrant-1 "Plan(* +=[❤"\nquadrant-2 "`**Do** _now_`"\nquadrant-3 A #quot;quote#quot; #9829;\nquadrant-4 可以改进\n"Point1 : (* +=[❤": [1, 0]\n需要: [0.5, 0.5]');
    expect(c.quadrants).toEqual(['Plan(* +=[❤', 'Do now', 'A "quote" ♥', '可以改进']);
    expect(c.points.map(p => [p.label, p.x, p.y])).toEqual([['Point1 : (* +=[❤', 1, 0], ['需要', 0.5, 0.5]]);
    expect(parse('quadrant-1 "one<br>two"').quadrants[0]).toBe('one\ntwo');
  });

  it('reads point styles inline and from classes, defined before or after, inline ones winning', () => {
    const c = parse(STYLED);
    expect(c.points.map(p => p.style)).toEqual([
      { radius: 12 },
      { color: '#ff3300', radius: 10 },
      { radius: 25, color: '#00ff33', strokeColor: '#10f0f0' },
      { radius: 15, strokeColor: '#00ff0f', strokeWidth: 5, color: '#ff33f0' },
      { color: '#908342', radius: 10, strokeColor: '#310085', strokeWidth: 10 },
      { color: '#0000ff', radius: 10 },
    ]);
    // A class not defined gives nothing; a 3-digit color with no # is read
    expect(parse('A:::nothing: [0.5, 0.5] color: f00').points[0].style).toEqual({ color: '#ff0000' });
    // The last definition of a class is the one used
    expect(parse('classDef c radius: 3\nclassDef c radius: 4\nA:::c: [0.5, 0.5]').points[0].style).toEqual({ radius: 4 });
  });

  it('refuses what Mermaid refuses, on its line', () => {
    expect(error('quadrantChart\n  quadrant-1 a\n  Point1 : [1.2, 0.4]')).toMatch(/\(line 3\)$/);
    for (const bad of [
      'A: [1.0, 0.5]', 'A: [0.5]', 'A: [0.5, 0.5', 'A: [-0.1, 0.5]', 'A: [.5, 0.5]', 'A: [0.5, 0.5] fill: #fff',
      'A: [0.5, 0.5] color: red', 'A: [0.5, 0.5] radius: 1.5', 'A: [0.5, 0.5] stroke-width: 5', 'A: [0.5, 0.5] radius',
      'classDef c fill:#ff0000', 'classDef  c radius: 3', 'x-axis', 'quadrant-1', 'x-axis a --> b --> c', 'quadrant-5 x',
      'Point (A): [0.5, 0.5]', 'quadrant-1 one<br>two', 'x-axis "" --> b', 'quadrant-1 "open', '"a" "b": [0.5, 0.5]', 'A:::: [0.5, 0.5]', 'x-axis -a',
    ]) {
      expect(error('quadrantChart\n  ' + bad + '\n  quadrant-2 b'), bad).toMatch(/\(line 2\)$/);
    }
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nquadrantChart\n  A: [2, 0]')).toMatch(/\(line 6\)$/);
    expect(error('quadrantChart\n  A: [0.5, 0.5] radius: 2px')).toMatch(/radius.*\(line 2\)$/);
  });

  it('draws a hostile chart quickly: a word as long as a source may be, and as many points as it may have', () => {
    const word = 'w'.repeat(MAX_SOURCE_LENGTH - 100);
    const many = Array.from({ length: MAX_POINTS }, (_, i) => '  point number ' + i + ': [0.' + i + ', 0.5]').join('\n');
    for (const source of ['quadrantChart\n  title ' + word, 'quadrantChart\n  quadrant-1 ' + word, 'quadrantChart\n  x-axis ' + word + ' --> b', 'quadrantChart\n  y-axis a --> ' + word, 'quadrantChart\n  ' + word + ': [0.5, 0.5]', 'quadrantChart\n' + many]) {
      const start = performance.now();
      const r = renderMermaid(source);
      expect(r.ok).toBe(true);
      expect(performance.now() - start).toBeLessThan(2000);
      if (!r.ok) continue;
      // A picture of a size its PNG can be drawn at
      expect(r.diagram.width).toBeLessThan(1000);
      expect(r.diagram.height).toBeLessThan(1500);
    }
  });

  it('reads a long line of style text quickly, its last ; dropped in one pass', () => {
    // Mermaid's regex for a style line's ; backtracks on this for seconds
    const start = performance.now();
    const r = renderMermaid('quadrantChart\n  title ' + 'style:'.repeat(2000));
    // About 3 ms here, and some 2.5 times that on a CI runner; the regex took 6 s
    expect(performance.now() - start).toBeLessThan(250);
    expect(r.ok).toBe(true);
    // And the rule is kept: the last ; of a line with style, a colon and a # goes
    expect(parse('title style:#abc; x;').title).toBe('style:#abc; x');
    expect(parse('title style: #abc;').title).toBe('style: #abc;');
  });

  it('reads a long run of blanks in time linear in it', () => {
    // Rules that start with blanks (` *x-axis *`, `\s*:\s*\[`) would each
    // scan the rest of the run from every blank in it
    const time = (n: number) => {
      const start = performance.now();
      const r = renderMermaid('quadrantChart\n  x-axis A' + ' '.repeat(n) + 'B\n  P' + ' \t'.repeat(n / 2) + ': [0.5, 0.5]');
      expect(r.ok).toBe(true);
      return performance.now() - start;
    };
    time(1000);
    // Four times the blanks, about four times the time, not sixteen
    expect(time(24000) / Math.max(1, time(6000))).toBeLessThan(8);
    expect(time(24000)).toBeLessThan(500);
  });

  it('cuts a sixth line of zero-width marks short quickly', () => {
    // A sixth line full of x's ending in a run of combining marks, which
    // the … takes off one by one; where the line ends depends on the
    // widths, so a range of lengths before it
    let slowest = 0;
    for (let k = 120; k <= 170; k++) {
      const source = 'quadrantChart\n  quadrant-1 ' + 'x '.repeat(k) + 'x' + '\u0301'.repeat(48000) + ' x'.repeat(100);
      const start = performance.now();
      const r = renderMermaid(source);
      slowest = Math.max(slowest, performance.now() - start);
      expect(r.ok).toBe(true);
    }
    // About 20 ms here at its slowest, and past 150 ms on a CI runner;
    // remeasuring the line each time took 16 s
    expect(slowest).toBeLessThan(1500);
  });

  // Three large PNGs take longer than bun's 5 s default on a slow CI runner
  it('draws the PNG of the largest points it allows quickly, and refuses points whose circles cover too much', () => {
    const big = (n: number, style: string) => 'quadrantChart\n' + Array.from({ length: n }, (_, i) => '  p' + i + ': [0.' + (i % 10) + ', 0.5] ' + style).join('\n');
    for (const source of [big(MAX_POINTS, ''), big(20, 'radius: 100, stroke-width: 20px'), big(MAX_POINTS, 'radius: 7, stroke-width: 4px')]) {
      const r = renderMermaid(source);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const start = performance.now();
      sceneToPng(r.diagram.scene);
      // Under 2 s here; a CI runner takes some 2.5 times as long, and what
      // this guards against is a picture that freezes the preview
      expect(performance.now() - start).toBeLessThan(8000);
    }
    expect(error(big(100, 'radius: 100'))).toMatch(/^Points too large to draw/);
  }, { timeout: 30000 });

  it('refuses too many points', () => {
    const many = Array.from({ length: MAX_POINTS + 1 }, (_, i) => '  p' + i + ': [0.5, 0.5]').join('\n');
    expect(error('quadrantChart\n' + many)).toBe('Too many points to draw (at most ' + MAX_POINTS + ') (line ' + (MAX_POINTS + 2) + ')');
  });

  it('draws the empty four quadrants of a chart with nothing in it, as Mermaid does', () => {
    for (const source of ['quadrantChart', 'quadrantChart\n  accTitle: nothing\n  accDescr: none\n  classDef c radius: 3']) {
      const r = renderMermaid(source);
      expect(r.ok, source).toBe(true);
      if (!r.ok) continue;
      expect(quadrants(r.diagram.scene).every(Boolean)).toBe(true);
      expect(texts(r.diagram.scene)).toEqual([]);
    }
  });

  it('reads a classDef color ended by a semicolon, as Mermaid does', () => {
    expect(parse('classDef c color:#f00;\nA:::c: [0.5, 0.5]').points[0].style).toEqual({ color: '#ff0000' });
    expect(parse('classDef c color: #00ff00, radius: 3;\nA:::c: [0.5, 0.5]').points[0].style).toEqual({ color: '#00ff00', radius: 3 });
  });

  it('keeps an axis\'s other label where a later line gives one, as Mermaid does', () => {
    expect(parse('x-axis Low --> High\nx-axis Cheap').x).toEqual({ left: 'Cheap', right: 'High' });
    expect(parse('y-axis Low --> High\ny-axis Small -->').y).toEqual({ bottom: 'Small →', top: 'High' });
  });

  it('skips a directive over several lines after the header, its lines still counted', () => {
    const src = 'quadrantChart\n%%{init: {\n  "theme": "forest",\n  "quadrantChart": {"chartWidth": 400}\n}}%%\n  quadrant-1 Plan\n  A: [2, 0]';
    expect(error(src)).toMatch(/\(line 7\)$/);
    expect(parseQuadrantChart(src.replace('  A: [2, 0]', '')).quadrants[0]).toBe('Plan');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('title', 'x-axis', 'y-axis', 'quadrant-1', 'quadrant-4', 'classDef', ':::', ':', '[', ']', ',', '-->', '0.5', '1', '0', '1.5',
      'radius: 3', 'color: #fff', 'stroke-width: 2px', '"a b"', '"`c`"', 'word', '❤', '#quot;', 'accTitle: t', 'accDescr {', '}', ';', '%%', '%%{init: {}}%%', '\n', ' ', '"', '`', '(');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(' '), parts.join(''), noise]) {
        try {
          parseQuadrantChart('quadrantChart\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        const r = renderMermaid('quadrantChart\n' + body);
        if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
        else expectInside(r.diagram.scene, body);
      }
    }), { numRuns: 300 });
  });
});

describe('quadrant charts: drawing', () => {
  it('draws four quadrants in their places, quadrant-1 top right going round to quadrant-4 bottom right, with borders', () => {
    const s = scene(DOCS);
    expect(s.width).toBe(P.width);
    expect(s.height).toBe(P.height);
    const [q1, q2, q3, q4] = quadrants(s);
    expect(q2.x).toBeLessThan(q1.x);
    expect(q1.y).toBe(q2.y);
    expect(q3.x).toBe(q2.x);
    expect(q3.y).toBeGreaterThan(q2.y);
    expect(q4.x).toBe(q1.x);
    expect(q4.y).toBe(q3.y);
    for (const q of [q2, q3, q4]) { expect(q.w).toBeCloseTo(q1.w, 6); expect(q.h).toBeCloseTo(q1.h, 6); }
    // The outer border round the four, the inner ones through the middle
    const b = plot(s);
    const outer = s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === 'none')!;
    expect(outer).toMatchObject({ x: b.x0, y: b.y0, paint: { stroke: P.borderColor, strokeWidth: P.outerBorderWidth } });
    const inner = s.shapes.filter((x): x is Line => x.kind === 'line' && x.paint.strokeWidth === P.innerBorderWidth);
    expect(inner.length).toBe(2);
    expect(inner.some(l => l.x1 === l.x2 && Math.abs(l.x1 - q1.x) < 1e-9)).toBe(true);
    expect(inner.some(l => l.y1 === l.y2 && Math.abs(l.y1 - q3.y) < 1e-9)).toBe(true);
  });

  it('puts the quadrants\' labels at their tops and the x-axis below where there are points, as Mermaid does', () => {
    const s = scene(DOCS);
    const q = quadrants(s), b = plot(s);
    ['We should expand', 'Need to promote', 'Re-evaluate', 'May be improved'].forEach((label, i) => {
      const t = textOf(s, label), box = textBox(t);
      expect(t.x).toBeCloseTo(q[i].x + q[i].w / 2, 6);
      expect(box.y0).toBeCloseTo(q[i].y + P.quadrantTextPad, 6);
    });
    const left = textBox(textOf(s, 'Low Reach')), right = textBox(textOf(s, 'High Reach'));
    expect(left.y0).toBeGreaterThan(b.y1);
    expect((left.x0 + left.x1) / 2).toBeCloseTo(b.x0 + (b.x1 - b.x0) / 4, 6);
    expect((right.x0 + right.x1) / 2).toBeCloseTo(b.x0 + 3 * (b.x1 - b.x0) / 4, 6);
    // The title above all of it, centered on the picture
    const title = textOf(s, 'Reach and engagement of campaigns');
    expect(title.bold).toBe(true);
    expect(title.x).toBeCloseTo(s.width / 2, 6);
    expect(textBox(title).y1).toBeLessThan(b.y0);
  });

  it('centers the quadrants\' labels and puts the x-axis above where there are no points, as Mermaid does', () => {
    const s = scene('  x-axis Urgent --> Not Urgent\n  y-axis Not Important --> "Important ❤"\n  quadrant-1 Plan\n  quadrant-2 Do\n  quadrant-3 Delegate\n  quadrant-4 Delete');
    const q = quadrants(s), b = plot(s);
    ['Plan', 'Do', 'Delegate', 'Delete'].forEach((label, i) => {
      const t = textOf(s, label);
      expect(t.x).toBeCloseTo(q[i].x + q[i].w / 2, 6);
      expect(t.y).toBeCloseTo(q[i].y + q[i].h / 2, 6);
    });
    expect(textBox(textOf(s, 'Urgent')).y1).toBeLessThan(b.y0);
    expect(textBox(textOf(s, 'Not Urgent')).y1).toBeLessThan(b.y0);
  });

  it('turns the y-axis\'s labels to read upward, left of the quadrants, one in each half', () => {
    const s = scene(DOCS);
    const b = plot(s);
    const bottom = textOf(s, 'Low Engagement'), top = textOf(s, 'High Engagement');
    for (const t of [bottom, top]) {
      expect(t.rotate).toBe(-90);
      expect(textBox(t).x1).toBeLessThan(b.x0);
    }
    expect(bottom.y).toBeCloseTo(b.y1 - (b.y1 - b.y0) / 4, 6);
    expect(top.y).toBeCloseTo(b.y0 + (b.y1 - b.y0) / 4, 6);
  });

  it('starts an axis\'s one label at the quadrants\' start: the left, or the bottom reading up', () => {
    const s = scene('  x-axis Effort\n  y-axis Value\n  A: [0.5, 0.5]');
    const b = plot(s);
    const x = textOf(s, 'Effort'), y = textOf(s, 'Value');
    expect(x).toMatchObject({ anchor: 'start' });
    expect(x.x).toBeCloseTo(b.x0, 6);
    expect(y).toMatchObject({ anchor: 'start', rotate: -90 });
    expect(y.y).toBeCloseTo(b.y1, 6);
  });

  it('draws each point as a circle at its place with its label below, the first written on top, as Mermaid does', () => {
    const s = scene(DOCS);
    const b = plot(s);
    const c = circles(s);
    expect(c.length).toBe(6);
    // Drawn last to first
    const a = c[c.length - 1];
    expect(a.cx).toBeCloseTo(b.x0 + 0.3 * (b.x1 - b.x0), 6);
    expect(a.cy).toBeCloseTo(b.y1 - 0.6 * (b.y1 - b.y0), 6);
    expect(a).toMatchObject({ rx: P.pointRadius, ry: P.pointRadius, paint: { fill: P.pointFill } });
    expect(a.paint.stroke).toBeUndefined();
    const label = textBox(textOf(s, 'Campaign A'));
    expect(label.y0).toBeGreaterThan(a.cy + a.ry);
    expect((label.x0 + label.x1) / 2).toBeCloseTo(a.cx, 6);
    // Each label straight after its circle
    const i = s.shapes.indexOf(a);
    expect(s.shapes[i + 1]).toBe(textOf(s, 'Campaign A'));
  });

  it('draws points\' styles: radius, color and a stroke only where it has a width, a stroke as its disc under the fill\'s', () => {
    const s = scene(STYLED);
    // F, E, D, C, B, A: D's and E's strokes as the disc their outer edge
    // bounds, their fills' inside their inner edge
    expect(circles(s).map(e => [e.rx, e.paint.fill])).toEqual([
      [10, '#0000ff'], [15, '#310085'], [5, '#908342'], [17.5, '#00ff0f'], [12.5, '#ff33f0'], [25, '#00ff33'], [10, '#ff3300'], [12, P.pointFill],
    ]);
    expect(circles(s).every(e => e.rx === e.ry && !e.paint.stroke)).toBe(true);
  });

  it('keeps points at the edges, big circles and their labels inside the picture, a label at the bottom above its point', () => {
    const s = scene('  x-axis Left side\n  y-axis Bottom side\n  Corner: [0, 0] radius: 30, stroke-width: 6px\n  Top: [1, 1]\n  Huge: [0.5, 0.5] radius: 100000, stroke-width: 1000px');
    expectInside(s);
    const b = plot(s);
    const corner = circles(s).find(e => e.rx === 33)!;
    const label = textBox(textOf(s, 'Corner'));
    expect(label.y1).toBeLessThan(corner.cy - corner.ry);
    expect(within(label, b)).toBe(true);
    // A circle past the edge pushes the axis labels out, not over it
    for (const t of ['Left side', 'Bottom side']) {
      expect(overlaps(textBox(textOf(s, t)), { x0: corner.cx - 33, y0: corner.cy - 33, x1: corner.cx + 33, y1: corner.cy + 33 }), t).toBe(false);
    }
    expect(Math.max(...circles(s).map(e => e.rx))).toBe(P.maxRadius + P.maxStrokeWidth / 2);
  });

  it('makes room for a point\'s label above or below its circle, inside the quadrants', () => {
    const long = 'A label a good deal longer than any quadrant is wide, so that it has to wrap onto several lines';
    const s = scene('  title ' + [long, long, long].join(' ') + '\n  x-axis Low --> High\n  "' + long + ' ' + long + '": [0.5, 0.5] radius: 100, stroke-width: 20px');
    expectInside(s);
    const b = plot(s), c = circles(s)[0];
    const label = textBox(texts(s).find(t => t.size === P.pointLabelFontSize)!);
    expect(within(label, b)).toBe(true);
    expect(label.y0 >= c.cy + c.ry - 0.01 || label.y1 <= c.cy - c.ry + 0.01).toBe(true);
  });

  it('draws no circle for a point of radius 0, stroke or not, as Mermaid draws none', () => {
    const s = scene('  A: [0, 0] radius: 0, stroke-width: 6px\n  B: [0.5, 0.5] radius: 0');
    expect(circles(s)).toEqual([]);
    // Nothing reaches past the quadrants, so the picture keeps its size
    expect(s.width).toBe(P.width);
    expect(texts(s).length).toBe(2);
  });

  it('wraps long labels, keeping them inside their quadrant, half or picture, and apart', () => {
    const long = 'A label a good deal longer than any quadrant is wide, so that it has to wrap';
    const s = scene('  title ' + long + ' and more\n  x-axis "' + long + '" --> "' + long + '"\n  y-axis "' + long + '" --> "' + long + '"\n'
      + [1, 2, 3, 4].map(i => '  quadrant-' + i + ' ' + long).join('\n') + '\n  "' + long + '": [0.99, 0.5]');
    expectInside(s);
    const q = quadrants(s);
    const quadrantLabels = texts(s).filter(t => t.size === P.quadrantFontSize && !t.rotate && t.y > plot(s).y0 && t.y < plot(s).y1);
    expect(quadrantLabels.length).toBe(4);
    for (const t of quadrantLabels) expect(q.some(r => within(textBox(t), { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h }))).toBe(true);
    const axis = texts(s).filter(t => t.size === P.axisFontSize && (t.rotate || textBox(t).y0 > plot(s).y1));
    expect(axis.length).toBe(4);
    for (let i = 0; i < axis.length; i++) for (let j = i + 1; j < axis.length; j++) expect(overlaps(textBox(axis[i]), textBox(axis[j]))).toBe(false);
    for (const t of axis) expect(overlaps(textBox(t), plot(s))).toBe(false);
    expect(textOf(s, long + ' and more').lines.length).toBeGreaterThan(1);
  });

  it('draws alike each time, its PNG too', () => {
    const src = 'quadrantChart\n' + DOCS;
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('quadrant chart');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nquadrantChart\n  x-axis Low --> High\n  quadrant-1 Plan\n  A: [0.3, 0.6]\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
