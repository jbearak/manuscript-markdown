import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { contrastRatio, MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_ACTORS, MAX_TASKS, parseJourney } from './journey-parse';
import { renderJourney } from './journey-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const J = THEME.journey;
const parse = (body: string) => parseJourney('journey' + body);
const scene = (body: string) => renderJourney(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Path = Extract<Shape, { kind: 'path' }>;
type Line = Extract<Shape, { kind: 'line' }>;
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
/** Task boxes: as tall as a task, in the task row */
const taskBoxes = (s: Scene) => { const r = rects(s); const y = Math.max(...r.map(b => b.y)); return r.filter(b => b.y === y); };
/** Section boxes: the rects above the task row */
const sectionBoxes = (s: Scene) => { const t = taskBoxes(s)[0]; return rects(s).filter(b => b.y + b.h < t.y); };
const faces = (s: Scene) => s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.rx === J.faceRadius);
const dots = (s: Scene) => s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.rx === J.actorRadius);
const mouths = (s: Scene) => s.shapes.filter((x): x is Path => x.kind === 'path' && x.paint.stroke === J.featureColor);
const dashed = (s: Scene) => s.shapes.filter((x): x is Line => x.kind === 'line' && !!x.paint.dash);
const axis = (s: Scene) => s.shapes.find((x): x is Line => x.kind === 'line' && !x.paint.dash)!;
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);

const WORKING_DAY = '\n  title My working day\n  section Go to work\n    Make tea: 5: Me\n    Go upstairs: 3: Me\n    Do work: 1: Me, Cat\n  section Go home\n    Go downstairs: 5: Me\n    Sit down: 5: Me';

describe('user journeys: reading', () => {
  it('reads the title, sections, and each task\'s score and actors, as Mermaid\'s example has them', () => {
    const chart = parse(WORKING_DAY);
    expect(chart.title).toBe('My working day');
    expect(chart.tasks.map(t => [t.section, t.name, t.score, t.actors])).toEqual([
      ['Go to work', 'Make tea', 5, ['Me']],
      ['Go to work', 'Go upstairs', 3, ['Me']],
      ['Go to work', 'Do work', 1, ['Me', 'Cat']],
      ['Go home', 'Go downstairs', 5, ['Me']],
      ['Go home', 'Sit down', 5, ['Me']],
    ]);
    // Each once, sorted, as Mermaid's legend lists them
    expect(chart.actors).toEqual(['Cat', 'Me']);
  });

  it('reads accessibility lines, comments, entity codes, line breaks and keywords in any case', () => {
    const chart = parse([
      '', '  %% a comment', '  accTitle: Shopping', '  accDescr: A trip', '  accDescr {', '    over', '    lines', '  }',
      '  TITLE Family #amp; friends # a comment', '  Section Shop #quot;A#quot;', '    Pick<br>items: 4: Mum, Dad # note',
      '    Pay: 2 %% no actors', '    Leave: 3: Kid: what follows a second colon is dropped',
    ].join('\n'));
    expect(chart.title).toBe('Family & friends');
    expect(chart.tasks.map(t => [t.section, t.name, t.score, t.actors])).toEqual([
      ['Shop "A"', 'Pick\nitems', 4, ['Mum', 'Dad']],
      ['Shop "A"', 'Pay', 2, []],
      ['Shop "A"', 'Leave', 3, ['Kid']],
    ]);
    expect(chart.actors).toEqual(['Dad', 'Kid', 'Mum']);
  });

  it('reads a statement on the header line, tasks before any section, and empty actor names as none', () => {
    const chart = parseJourney('journey title Short\n  Wake: 2: Me, , Me\n  section Day\n  Work: 4:');
    expect(chart.title).toBe('Short');
    expect(chart.tasks.map(t => [t.section, t.name, t.actors])).toEqual([[undefined, 'Wake', ['Me', 'Me']], ['Day', 'Work', []]]);
    expect(chart.actors).toEqual(['Me']);
  });

  it('reads a task whose name starts with a longer word than journey, and any blank after title or section', () => {
    expect(parse('\n  Journeys: 4: Me\n  journeyman: 3: Me').tasks.map(t => t.name)).toEqual(['Journeys', 'journeyman']);
    const d = parse('\n  title\u00a0My day\n  section\u00a0Checkout\n    Pay: 3: Me');
    expect(d.title).toBe('My day');
    expect(d.tasks.map(t => t.section)).toEqual(['Checkout']);
  });

  it('reads a line starting with title as the title, as Mermaid\'s lexer does', () => {
    expect(parse('\n  Title page: 5: Me').title).toBe('page: 5: Me');
  });

  it('says what it can\'t read, and on which line', () => {
    expect(error('journey\n  section A\n  Make tea')).toBe('Expected a colon and a score after "Make tea" (line 3)');
    expect(error('journey\n  Make tea: soon: Me')).toBe('"Make tea" has the score "soon"; a score is a number from 1 to 5 (line 2)');
    expect(error('journey\n  Make tea: : Me')).toBe('"Make tea" has the score ""; a score is a number from 1 to 5 (line 2)');
    expect(error('journey\n  Make tea: 5; Rest: 3')).toBe('Unexpected "; Rest: 3" (line 2)');
    expect(error('journey\n  section A: 5')).toBe('Unexpected ": 5" (line 2)');
    expect(error('journey\n  : 5: Me')).toBe('Unexpected ": 5: Me" (line 2)');
    expect(error('journey\n  section\n  A: 5')).toBe('Expected a colon and a score after "section" (line 2)');
    expect(error('journey\n  Journey begins: 5')).toBe('Unexpected "Journey begins: 5" (line 2)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\njourney\n  a: x')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a journey with no tasks, and refuses too many tasks or actors', () => {
    expect(renderMermaid('journey\n  title Nothing yet\n  section Empty')).toEqual({ ok: false, error: 'Empty diagram' });
    const many = Array.from({ length: MAX_TASKS + 1 }, (_, i) => '  t' + i + ': 3').join('\n');
    expect(error('journey\n' + many)).toBe('Too many tasks to draw (at most ' + MAX_TASKS + ') (line ' + (MAX_TASKS + 2) + ')');
    const crowd = Array.from({ length: MAX_ACTORS + 1 }, (_, i) => 'a' + i).join(', ');
    expect(error('journey\n  t: 3: ' + crowd)).toBe('Too many actors to draw (at most ' + MAX_ACTORS + ') (line 2)');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('journey', 'title x', 'section s', 'Task', ':', ' : ', '1', '5', 'x', ',', 'Me', '#', '#amp;', ';', '<br>', 'accTitle: t', 'accDescr {', '}', '%%', '%%{init: {}}%%', '\n', ' ', '\\', '"');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseJourney('journey' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('journey' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

describe('user journeys: drawing', () => {
  it('draws tasks left to right in one row, each section a box over its tasks in its own color', () => {
    const s = scene(WORKING_DAY);
    const tasks = taskBoxes(s), sections = sectionBoxes(s);
    expect(tasks).toHaveLength(5);
    expect(sections).toHaveLength(2);
    for (let i = 1; i < tasks.length; i++) expect(tasks[i].x).toBeGreaterThan(tasks[i - 1].x + tasks[i - 1].w);
    // A section spans its tasks exactly
    expect(sections[0].x).toBeCloseTo(tasks[0].x, 5);
    expect(sections[0].x + sections[0].w).toBeCloseTo(tasks[2].x + tasks[2].w, 5);
    expect(sections[1].x).toBeCloseTo(tasks[3].x, 5);
    expect(sections[1].x + sections[1].w).toBeCloseTo(tasks[4].x + tasks[4].w, 5);
    expect(sections.map(b => b.paint.fill)).toEqual(THEME.categorical.slice(0, 2));
    expect(tasks.map(b => b.paint.fill)).toEqual([0, 0, 0, 1, 1].map(i => THEME.categorical[i]));
    const t = texts(s).flatMap(x => x.lines);
    for (const name of ['My working day', 'Go to work', 'Go home', 'Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down', 'Me', 'Cat']) expect(t).toContain(name);
  });

  it('writes each section\'s and task\'s text in a color legible on it, inside its box', () => {
    const s = scene('\n' + THEME.categorical.map((_, i) => '  section S' + i + '\n  A task with a rather long name to wrap ' + i + ': 3').join('\n'));
    for (const box of [...taskBoxes(s), ...sectionBoxes(s)]) {
      const label = texts(s).find(t => t.x > box.x && t.x < box.x + box.w && t.y > box.y && t.y < box.y + box.h)!;
      expect(contrastRatio(box.paint.fill!, label.color)).toBeGreaterThanOrEqual(4.5);
      expect(Math.max(...label.lines.map(l => textWidth(l, label.size)))).toBeLessThanOrEqual(box.w - 2 * J.padX + 0.01);
      expect(label.lines.length * label.lineHeight).toBeLessThanOrEqual(box.h);
    }
  });

  it('merges a section written twice in a row, starts colors over past the palette\'s end, and leaves tasks before any section bare', () => {
    const s = scene('\n  Early: 3\n  section A\n  a: 3\n  section A\n  b: 3\n  section B\n  c: 3');
    expect(sectionBoxes(s)).toHaveLength(2);
    expect(taskBoxes(s).map(b => b.paint.fill)).toEqual([J.plainFill, THEME.categorical[0], THEME.categorical[0], THEME.categorical[1]]);
    const n = THEME.categorical.length + 1;
    const wrap = scene('\n' + Array.from({ length: n }, (_, i) => '  section s' + i + '\n  t' + i + ': 3').join('\n'));
    expect(sectionBoxes(wrap).map(b => b.paint.fill)).toEqual(Array.from({ length: n }, (_, i) => THEME.categorical[i % THEME.categorical.length]));
  });

  it('widens every task to its longest word', () => {
    const s = scene('\n  Pneumonoultramicroscopicsilicovolcanoconiosis: 3\n  b: 3');
    const w = textWidth('Pneumonoultramicroscopicsilicovolcanoconiosis', J.fontSize) + 2 * J.padX;
    expect(taskBoxes(s).map(b => b.w)).toEqual([w, w]);
  });

  it('sizes tasks by the words wrapping breaks between, keeping non-breaking spaces whole', () => {
    const s = scene('\n  section Check#nbsp;out#nbsp;and#nbsp;leave\n  Verify#nbsp;identity#nbsp;and#nbsp;payment: 5\n  b: 3');
    const label = 'Verify\u00a0identity\u00a0and\u00a0payment';
    const w = textWidth(label, J.fontSize) + 2 * J.padX;
    expect(taskBoxes(s).map(b => b.w)).toEqual([w, w]);
    expect(texts(s).find(t => t.lines[0] === label)!.lines).toEqual([label]);
    expectInside(s);
  });

  it('places each task\'s face under it, higher the better its score, with a smile, a straight mouth or a frown', () => {
    const s = scene('\n  a: 1\n  b: 2\n  c: 3\n  d: 4\n  e: 5\n  f: 9\n  g: 0');
    const tasks = taskBoxes(s), f = faces(s);
    expect(f).toHaveLength(7);
    f.forEach((face, i) => expect(face.cx).toBeCloseTo(tasks[i].x + tasks[i].w / 2, 5));
    for (let i = 1; i < 5; i++) expect(f[i - 1].cy - f[i].cy).toBeCloseTo(J.faceStep, 5);
    // A score past 1 to 5 is drawn at its end
    expect(f[5].cy).toBe(f[4].cy);
    expect(f[6].cy).toBe(f[0].cy);
    // Faces below the axis, which is below the tasks
    const a = axis(s);
    expect(a.y1).toBeGreaterThan(tasks[0].y + tasks[0].h);
    for (const face of f) expect(face.cy - face.rx).toBeGreaterThan(a.y1);
    // Mouths: a curve down (a smile) for 4 and 5, up (a frown) for 1 and 2,
    // as cubic Béziers; a straight line for 3
    const m = mouths(s);
    const bend = (p: Path) => { const n = numbers(p.d); return n[7] - n[1]; };
    expect(m.map(p => p.d)).toEqual(m.map(p => expect.stringMatching(/^M[\d. -]+(C[\d. -]+)+$/)));
    const [m1, m2, m4, m5, m9, m0] = m;
    for (const p of [m4, m5, m9]) expect(bend(p)).toBeGreaterThan(0);
    for (const p of [m1, m2, m0]) expect(bend(p)).toBeLessThan(0);
    expect(m).toHaveLength(6);
    expect(s.shapes.filter(x => x.kind === 'line' && x.paint.stroke === J.featureColor)).toHaveLength(1);
  });

  it('runs a dashed line down from each task past its face', () => {
    const s = scene(WORKING_DAY);
    const tasks = taskBoxes(s), lines = dashed(s), f = faces(s);
    expect(lines).toHaveLength(5);
    lines.forEach((l, i) => {
      expect(l.x1).toBeCloseTo(tasks[i].x + tasks[i].w / 2, 5);
      expect(l.y1).toBeCloseTo(tasks[i].y + tasks[i].h, 5);
      expect(l.y2).toBeGreaterThan(f[i].cy + f[i].rx);
    });
  });

  it('draws the axis across under the tasks, its arrowhead at the right', () => {
    const s = scene(WORKING_DAY);
    const tasks = taskBoxes(s), a = axis(s);
    expect(a.y1).toBe(a.y2);
    expect(a.x1).toBeCloseTo(tasks[0].x, 5);
    const last = tasks[tasks.length - 1];
    const head = s.shapes.find((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon')!;
    const tip = Math.max(...head.points.map(p => p[0]));
    expect(tip).toBeGreaterThan(last.x + last.w);
    expect(Math.min(...head.points.map(p => p[0]))).toBeCloseTo(a.x2, 5);
  });

  it('puts a dot for each actor on a task, in the actor\'s legend color, inside the task\'s box', () => {
    const s = scene('\n  section S\n  a: 3: Zed, Amy\n  b: 4: Amy\n  c: 5: ' + Array.from({ length: 20 }, () => 'Zed').join(', '));
    const tasks = taskBoxes(s), d = dots(s);
    // Legend first: one dot each, sorted, from the palette's end
    const legend = d.filter(x => x.cx < tasks[0].x);
    const amy = THEME.categorical[THEME.categorical.length - 1], zed = THEME.categorical[THEME.categorical.length - 2];
    expect(legend.map(x => x.paint.fill)).toEqual([amy, zed]);
    const on = (t: Rect) => d.filter(x => x.cx >= t.x && x.cx <= t.x + t.w);
    expect(on(tasks[0]).map(x => x.paint.fill)).toEqual([zed, amy]);
    expect(on(tasks[1]).map(x => x.paint.fill)).toEqual([amy]);
    expect(on(tasks[2])).toHaveLength(20);
    for (const t of tasks) for (const x of on(t)) {
      expect(x.cy).toBeCloseTo(t.y, 5);
      expect(x.cx - x.rx).toBeGreaterThanOrEqual(t.x);
      expect(x.cx + x.rx).toBeLessThanOrEqual(t.x + t.w);
    }
    const names = texts(s).filter(t => t.x < tasks[0].x).map(t => t.lines[0]);
    expect(names).toEqual(['Amy', 'Zed']);
  });

  it('keeps everything inside the picture, and the legend, title, sections and tasks apart', () => {
    for (const body of [WORKING_DAY, '\n  title A title much wider than its one small task, which is short\n  a: 3: An actor with a long name that has to wrap over lines, Bo', '\n  a: 3: ' + Array.from({ length: 30 }, (_, i) => 'p' + i).join(', ')]) {
      const s = scene(body);
      expectInside(s);
      const boxes = [...taskBoxes(s), ...sectionBoxes(s)];
      const legend = texts(s).filter(t => t.anchor === 'start' && !t.bold);
      const title = texts(s).find(t => t.bold);
      for (const t of legend) {
        const w = Math.max(...t.lines.map(l => textWidth(l, t.size)));
        expect(w).toBeLessThanOrEqual(J.legendWrap + 0.01);
        for (const b of boxes) expect(t.x + w).toBeLessThan(b.x);
      }
      if (title) for (const b of boxes) expect(title.y + title.lineHeight / 2).toBeLessThanOrEqual(b.y);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        expect(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) <= 0 || Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) <= 0).toBe(true);
      }
    }
  });

  it('draws alike each time, and draws its PNG', () => {
    const src = 'journey' + WORKING_DAY;
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('user journey');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\njourney' + WORKING_DAY + '\n```\n\nAfter.\n';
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
    if (x.kind === 'path') { const n = numbers(x.d); inside(n[0], n[1]); inside(n[n.length - 2], n[n.length - 1]); }
    else if (x.kind === 'ellipse') { inside(x.cx - x.rx, x.cy - x.ry); inside(x.cx + x.rx, x.cy + x.ry); }
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'line') { inside(x.x1, x.y1); inside(x.x2, x.y2); }
    else if (x.kind === 'polygon') for (const p of x.points) inside(p[0], p[1]);
    else if (x.kind === 'text') {
      const w = Math.max(...x.lines.map(l => textWidth(l, x.size, x.bold)));
      const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
      inside(left, x.y - x.lines.length * x.lineHeight / 2);
      inside(left + w, x.y + x.lines.length * x.lineHeight / 2);
    }
  }
}
